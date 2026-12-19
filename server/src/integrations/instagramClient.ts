import { config } from '../config/env';

export interface InstagramTokenResult {
  accessToken: string;
  tokenType: string;
  expiresInSeconds?: number;
  userId?: string;
  permissions?: string[];
}

export interface InstagramProfileInfo {
  id: string;
  userId: string;
  username: string;
  name?: string;
  accountType?: string;
  profilePictureUrl?: string;
  followersCount?: number;
  followsCount?: number;
  mediaCount?: number;
}

export interface InstagramApiError {
  code?: number;
  subcode?: number;
  type?: string;
  message: string;
  statusCode?: number;
}

export interface InstagramMessagePayload {
  text?: string;
  quick_replies?: Array<{
    content_type: 'text';
    title: string;
    payload: string;
  }>;
  attachment?: {
    type: 'image' | 'video' | 'template';
    payload: Record<string, unknown>;
  };
}

export interface InstagramSendResult {
  ok: boolean;
  messageId?: string;
  recipientId?: string;
  uncertain?: boolean;
  error?: InstagramApiError;
}

export interface InstagramClient {
  buildAuthorizeUrl(params: {
    clientId: string;
    redirectUri: string;
    state: string;
    scopes: string[];
    codeChallenge?: string;
  }): string;

  exchangeCodeForShortLivedToken(params: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    code: string;
    codeVerifier?: string;
  }): Promise<InstagramTokenResult>;

  exchangeShortForLongLivedToken(params: {
    clientSecret: string;
    shortLivedToken: string;
  }): Promise<InstagramTokenResult>;

  refreshLongLivedToken(accessToken: string): Promise<InstagramTokenResult>;

  getMe(accessToken: string): Promise<InstagramProfileInfo>;

  subscribeWebhooks(
    igUserId: string,
    accessToken: string,
    fields: string[]
  ): Promise<{ ok: boolean; subscribedFields: string[]; error?: string }>;

  createMediaContainer(
    igUserId: string,
    accessToken: string,
    params: { mediaType: 'REELS' | 'VIDEO'; videoUrl: string; caption?: string }
  ): Promise<{ ok: boolean; containerId?: string; error?: InstagramApiError }>;

  getContainerStatus(
    containerId: string,
    accessToken: string
  ): Promise<{
    ok: boolean;
    statusCode?: 'IN_PROGRESS' | 'FINISHED' | 'ERROR' | 'EXPIRED' | 'PUBLISHED' | string;
    status?: string;
    error?: InstagramApiError;
  }>;

  publishContainer(
    igUserId: string,
    accessToken: string,
    containerId: string
  ): Promise<{ ok: boolean; mediaId?: string; uncertain?: boolean; error?: InstagramApiError }>;

  getMediaDetails(
    mediaId: string,
    accessToken: string
  ): Promise<{ ok: boolean; id?: string; permalink?: string; mediaType?: string; timestamp?: string }>;

  listRecentMedia(
    igUserId: string,
    accessToken: string,
    limit?: number
  ): Promise<Array<{ id: string; caption?: string; media_type?: string; permalink?: string; timestamp?: string; thumbnail_url?: string }>>;

  getMediaInsights(
    mediaId: string,
    accessToken: string
  ): Promise<{
    ok: boolean;
    views?: number;
    reach?: number;
    likes?: number;
    comments?: number;
    shares?: number;
    saved?: number;
    error?: string;
  }>;

  sendPrivateReply(
    igUserId: string,
    accessToken: string,
    commentId: string,
    message: InstagramMessagePayload
  ): Promise<InstagramSendResult>;

  sendDirectMessage(
    igUserId: string,
    accessToken: string,
    recipientIgsid: string,
    message: InstagramMessagePayload,
    tag?: 'HUMAN_AGENT'
  ): Promise<InstagramSendResult>;

  replyToComment(
    commentId: string,
    accessToken: string,
    text: string
  ): Promise<{ ok: boolean; replyId?: string; error?: InstagramApiError }>;

  getScopedUserProfile(
    igScopedUserId: string,
    accessToken: string
  ): Promise<{ username?: string; name?: string; profilePic?: string }>;
}

async function parseJsonSafe(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function extractIgError(data: Record<string, unknown>, statusCode: number): InstagramApiError {
  const err = (data.error || {}) as Record<string, unknown>;
  return {
    code: typeof err.code === 'number' ? err.code : undefined,
    subcode: typeof err.error_subcode === 'number' ? err.error_subcode : undefined,
    type: typeof err.type === 'string' ? err.type : undefined,
    message:
      (typeof err.message === 'string' && err.message) ||
      (typeof data.error_message === 'string' && data.error_message) ||
      `Instagram API error (HTTP ${statusCode})`,
    statusCode,
  };
}

export class LiveInstagramClient implements InstagramClient {
  private readonly graphBase: string;

  constructor(graphVersion = config.instagram.graphVersion) {
    this.graphBase = `https://graph.instagram.com/${graphVersion}`;
  }

  buildAuthorizeUrl(params: {
    clientId: string;
    redirectUri: string;
    state: string;
    scopes: string[];
    codeChallenge?: string;
  }): string {
    const url = new URL('https://www.instagram.com/oauth/authorize');
    url.searchParams.set('enable_fb_login', '0');
    url.searchParams.set('force_authentication', '1');
    url.searchParams.set('client_id', params.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', params.scopes.join(','));
    url.searchParams.set('state', params.state);
    if (params.codeChallenge) {
      url.searchParams.set('code_challenge', params.codeChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
    }
    return url.toString();
  }

  async exchangeCodeForShortLivedToken(params: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    code: string;
    codeVerifier?: string;
  }): Promise<InstagramTokenResult> {
    const cleanCode = params.code.replace(/#_$/, '');
    const body = new URLSearchParams();
    body.set('client_id', params.clientId);
    body.set('client_secret', params.clientSecret);
    body.set('grant_type', 'authorization_code');
    body.set('redirect_uri', params.redirectUri);
    body.set('code', cleanCode);
    if (params.codeVerifier) {
      body.set('code_verifier', params.codeVerifier);
    }

    const res = await fetch('https://api.instagram.com/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const data = await parseJsonSafe(res);
    // Instagram may wrap data in data[] or return flat object
    const item = Array.isArray(data.data)
      ? ((data.data[0] || {}) as Record<string, unknown>)
      : data;

    if (!res.ok || !item.access_token) {
      const err = extractIgError(data, res.status);
      throw new Error(err.message);
    }

    return {
      accessToken: String(item.access_token),
      tokenType: 'bearer',
      userId: item.user_id ? String(item.user_id) : undefined,
      permissions: Array.isArray(item.permissions)
        ? (item.permissions as string[])
        : typeof item.permissions === 'string'
        ? item.permissions.split(',').map((s) => s.trim())
        : undefined,
    };
  }

  async exchangeShortForLongLivedToken(params: {
    clientSecret: string;
    shortLivedToken: string;
  }): Promise<InstagramTokenResult> {
    const url = new URL('https://graph.instagram.com/access_token');
    url.searchParams.set('grant_type', 'ig_exchange_token');
    url.searchParams.set('client_secret', params.clientSecret);
    url.searchParams.set('access_token', params.shortLivedToken);

    const res = await fetch(url.toString());
    const data = await parseJsonSafe(res);
    if (!res.ok || !data.access_token) {
      const err = extractIgError(data, res.status);
      throw new Error(err.message);
    }

    return {
      accessToken: String(data.access_token),
      tokenType: String(data.token_type || 'bearer'),
      expiresInSeconds:
        typeof data.expires_in === 'number' ? data.expires_in : 5_184_000,
    };
  }

  async refreshLongLivedToken(accessToken: string): Promise<InstagramTokenResult> {
    const url = new URL('https://graph.instagram.com/refresh_access_token');
    url.searchParams.set('grant_type', 'ig_refresh_token');
    url.searchParams.set('access_token', accessToken);

    const res = await fetch(url.toString());
    const data = await parseJsonSafe(res);
    if (!res.ok || !data.access_token) {
      const err = extractIgError(data, res.status);
      const e = new Error(err.message) as Error & { igError?: InstagramApiError };
      e.igError = err;
      throw e;
    }

    return {
      accessToken: String(data.access_token),
      tokenType: String(data.token_type || 'bearer'),
      expiresInSeconds:
        typeof data.expires_in === 'number' ? data.expires_in : 5_184_000,
    };
  }

  async getMe(accessToken: string): Promise<InstagramProfileInfo> {
    const url = new URL(`${this.graphBase}/me`);
    url.searchParams.set(
      'fields',
      'id,user_id,username,name,account_type,profile_picture_url,followers_count,follows_count,media_count'
    );
    url.searchParams.set('access_token', accessToken);

    const res = await fetch(url.toString());
    const data = await parseJsonSafe(res);
    if (!res.ok || (!data.id && !data.user_id)) {
      const err = extractIgError(data, res.status);
      const e = new Error(err.message) as Error & { igError?: InstagramApiError };
      e.igError = err;
      throw e;
    }

    return {
      id: String(data.id || data.user_id),
      userId: String(data.user_id || data.id),
      username: String(data.username || ''),
      name: data.name ? String(data.name) : undefined,
      accountType: data.account_type ? String(data.account_type) : undefined,
      profilePictureUrl: data.profile_picture_url
        ? String(data.profile_picture_url)
        : undefined,
      followersCount:
        typeof data.followers_count === 'number' ? data.followers_count : undefined,
      followsCount:
        typeof data.follows_count === 'number' ? data.follows_count : undefined,
      mediaCount:
        typeof data.media_count === 'number' ? data.media_count : undefined,
    };
  }

  async subscribeWebhooks(
    igUserId: string,
    accessToken: string,
    fields: string[]
  ): Promise<{ ok: boolean; subscribedFields: string[]; error?: string }> {
    const url = new URL(`${this.graphBase}/${igUserId}/subscribed_apps`);
    url.searchParams.set('subscribed_fields', fields.join(','));
    url.searchParams.set('access_token', accessToken);

    const res = await fetch(url.toString(), { method: 'POST' });
    const data = await parseJsonSafe(res);
    if (!res.ok || data.success === false) {
      return {
        ok: false,
        subscribedFields: [],
        error: extractIgError(data, res.status).message,
      };
    }
    return { ok: true, subscribedFields: fields };
  }

  async createMediaContainer(
    igUserId: string,
    accessToken: string,
    params: { mediaType: 'REELS' | 'VIDEO'; videoUrl: string; caption?: string }
  ): Promise<{ ok: boolean; containerId?: string; error?: InstagramApiError }> {
    try {
      const body = new URLSearchParams();
      body.set('media_type', params.mediaType);
      body.set('video_url', params.videoUrl);
      if (params.caption) body.set('caption', params.caption);
      body.set('access_token', accessToken);

      const res = await fetch(`${this.graphBase}/${igUserId}/media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const data = await parseJsonSafe(res);
      if (!res.ok || !data.id) {
        return { ok: false, error: extractIgError(data, res.status) };
      }
      return { ok: true, containerId: String(data.id) };
    } catch (err) {
      return {
        ok: false,
        error: { message: `Network error creating container: ${(err as Error).message}` },
      };
    }
  }

  async getContainerStatus(
    containerId: string,
    accessToken: string
  ): Promise<{
    ok: boolean;
    statusCode?: string;
    status?: string;
    error?: InstagramApiError;
  }> {
    try {
      const url = new URL(`${this.graphBase}/${containerId}`);
      url.searchParams.set('fields', 'status_code,status');
      url.searchParams.set('access_token', accessToken);
      const res = await fetch(url.toString());
      const data = await parseJsonSafe(res);
      if (!res.ok) {
        return { ok: false, error: extractIgError(data, res.status) };
      }
      return {
        ok: true,
        statusCode: data.status_code ? String(data.status_code) : undefined,
        status: data.status ? String(data.status) : undefined,
      };
    } catch (err) {
      return {
        ok: false,
        error: { message: `Container status network error: ${(err as Error).message}` },
      };
    }
  }

  async publishContainer(
    igUserId: string,
    accessToken: string,
    containerId: string
  ): Promise<{ ok: boolean; mediaId?: string; uncertain?: boolean; error?: InstagramApiError }> {
    try {
      const body = new URLSearchParams();
      body.set('creation_id', containerId);
      body.set('access_token', accessToken);
      const res = await fetch(`${this.graphBase}/${igUserId}/media_publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const data = await parseJsonSafe(res);
      if (data.id) {
        return { ok: true, mediaId: String(data.id) };
      }
      const err = extractIgError(data, res.status);
      // 5xx or timeout-like HTTP errors may have actually published on IG side -> mark uncertain
      const uncertain = res.status >= 500 || res.status === 408;
      return { ok: false, uncertain, error: err };
    } catch (err) {
      return {
        ok: false,
        uncertain: true,
        error: { message: `Network error publishing container: ${(err as Error).message}` },
      };
    }
  }

  async getMediaDetails(
    mediaId: string,
    accessToken: string
  ): Promise<{ ok: boolean; id?: string; permalink?: string; mediaType?: string; timestamp?: string }> {
    try {
      const url = new URL(`${this.graphBase}/${mediaId}`);
      url.searchParams.set('fields', 'id,permalink,media_type,timestamp');
      url.searchParams.set('access_token', accessToken);
      const res = await fetch(url.toString());
      const data = await parseJsonSafe(res);
      if (!res.ok || !data.id) return { ok: false };
      return {
        ok: true,
        id: String(data.id),
        permalink: data.permalink ? String(data.permalink) : undefined,
        mediaType: data.media_type ? String(data.media_type) : undefined,
        timestamp: data.timestamp ? String(data.timestamp) : undefined,
      };
    } catch {
      return { ok: false };
    }
  }

  async listRecentMedia(
    igUserId: string,
    accessToken: string,
    limit = 25
  ): Promise<Array<{ id: string; caption?: string; media_type?: string; permalink?: string; timestamp?: string; thumbnail_url?: string }>> {
    try {
      const url = new URL(`${this.graphBase}/${igUserId}/media`);
      url.searchParams.set(
        'fields',
        'id,caption,media_type,permalink,timestamp,thumbnail_url'
      );
      url.searchParams.set('limit', String(limit));
      url.searchParams.set('access_token', accessToken);
      const res = await fetch(url.toString());
      const data = await parseJsonSafe(res);
      if (!res.ok || !Array.isArray(data.data)) return [];
      return data.data as Array<{
        id: string;
        caption?: string;
        media_type?: string;
        permalink?: string;
        timestamp?: string;
        thumbnail_url?: string;
      }>;
    } catch {
      return [];
    }
  }

  async getMediaInsights(
    mediaId: string,
    accessToken: string
  ): Promise<{
    ok: boolean;
    views?: number;
    reach?: number;
    likes?: number;
    comments?: number;
    shares?: number;
    saved?: number;
    error?: string;
  }> {
    try {
      const url = new URL(`${this.graphBase}/${mediaId}/insights`);
      url.searchParams.set('metric', 'views,reach,likes,comments,shares,saved');
      url.searchParams.set('access_token', accessToken);
      const res = await fetch(url.toString());
      const data = await parseJsonSafe(res);
      if (!res.ok || !Array.isArray(data.data)) {
        return { ok: false, error: extractIgError(data, res.status).message };
      }
      const metrics: Record<string, number> = {};
      for (const entry of data.data as Array<{ name: string; values?: Array<{ value: number }> }>) {
        if (entry.name && Array.isArray(entry.values) && entry.values[0]) {
          metrics[entry.name] = Number(entry.values[0].value || 0);
        }
      }
      return {
        ok: true,
        views: metrics.views,
        reach: metrics.reach,
        likes: metrics.likes,
        comments: metrics.comments,
        shares: metrics.shares,
        saved: metrics.saved,
      };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  async sendPrivateReply(
    igUserId: string,
    accessToken: string,
    commentId: string,
    message: InstagramMessagePayload
  ): Promise<InstagramSendResult> {
    return this.sendMessageRequest(igUserId, accessToken, {
      recipient: { comment_id: commentId },
      message,
    });
  }

  async sendDirectMessage(
    igUserId: string,
    accessToken: string,
    recipientIgsid: string,
    message: InstagramMessagePayload,
    tag?: 'HUMAN_AGENT'
  ): Promise<InstagramSendResult> {
    const payload: Record<string, unknown> = {
      recipient: { id: recipientIgsid },
      message,
    };
    if (tag === 'HUMAN_AGENT') {
      payload.messaging_type = 'MESSAGE_TAG';
      payload.tag = 'HUMAN_AGENT';
    } else {
      payload.messaging_type = 'RESPONSE';
    }
    return this.sendMessageRequest(igUserId, accessToken, payload);
  }

  private async sendMessageRequest(
    igUserId: string,
    accessToken: string,
    payload: Record<string, unknown>
  ): Promise<InstagramSendResult> {
    try {
      const res = await fetch(`${this.graphBase}/${igUserId}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await parseJsonSafe(res);
      if (res.ok && data.message_id) {
        return {
          ok: true,
          messageId: String(data.message_id),
          recipientId: data.recipient_id ? String(data.recipient_id) : undefined,
        };
      }
      const err = extractIgError(data, res.status);
      return {
        ok: false,
        uncertain: res.status >= 500 || res.status === 408,
        error: err,
      };
    } catch (err) {
      return {
        ok: false,
        uncertain: true,
        error: { message: `Network error sending message: ${(err as Error).message}` },
      };
    }
  }

  async replyToComment(
    commentId: string,
    accessToken: string,
    text: string
  ): Promise<{ ok: boolean; replyId?: string; error?: InstagramApiError }> {
    try {
      const body = new URLSearchParams();
      body.set('message', text);
      body.set('access_token', accessToken);
      const res = await fetch(`${this.graphBase}/${commentId}/replies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const data = await parseJsonSafe(res);
      if (res.ok && data.id) {
        return { ok: true, replyId: String(data.id) };
      }
      return { ok: false, error: extractIgError(data, res.status) };
    } catch (err) {
      return {
        ok: false,
        error: { message: `Network error replying to comment: ${(err as Error).message}` },
      };
    }
  }

  async getScopedUserProfile(
    igScopedUserId: string,
    accessToken: string
  ): Promise<{ username?: string; name?: string; profilePic?: string }> {
    try {
      const url = new URL(`${this.graphBase}/${igScopedUserId}`);
      url.searchParams.set('fields', 'name,username,profile_pic');
      url.searchParams.set('access_token', accessToken);
      const res = await fetch(url.toString());
      const data = await parseJsonSafe(res);
      if (!res.ok) return {};
      return {
        username: data.username ? String(data.username) : undefined,
        name: data.name ? String(data.name) : undefined,
        profilePic: data.profile_pic ? String(data.profile_pic) : undefined,
      };
    } catch {
      return {};
    }
  }
}

let activeInstagramClient: InstagramClient = new LiveInstagramClient();

export function getInstagramClient(): InstagramClient {
  return activeInstagramClient;
}

export function setInstagramClient(client: InstagramClient): void {
  activeInstagramClient = client;
}

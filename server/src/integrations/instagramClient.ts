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
  pageId?: string;
  pageAccessToken?: string;
}

export interface TokenDebugInfo {
  isValid: boolean;
  type?: string;
  expiresAt?: number; // unix seconds (0 = never)
  dataAccessExpiresAt?: number;
  scopes?: string[];
  errorMessage?: string;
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
  buildUnifiedAuthorizeUrl(params: {
    clientId: string;
    configId: string;
    redirectUri: string;
    state: string;
  }): string;

  exchangeUnifiedCodeForToken(params: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    code: string;
  }): Promise<InstagramTokenResult>;

  exchangeForLongLivedFbToken(params: {
    clientId: string;
    clientSecret: string;
    shortLivedToken: string;
  }): Promise<InstagramTokenResult>;

  debugToken(params: {
    inputToken: string;
    appId: string;
    appSecret: string;
  }): Promise<TokenDebugInfo>;

  getGrantedPermissions(accessToken: string): Promise<string[]>;

  discoverUnifiedInstagramAccounts(accessToken: string): Promise<InstagramProfileInfo[]>;

  getInstagramAccountNode(
    igUserId: string,
    accessToken: string
  ): Promise<InstagramProfileInfo>;

  refreshLongLivedToken(accessToken: string): Promise<InstagramTokenResult>;

  getMe(accessToken: string): Promise<InstagramProfileInfo>;

  subscribeWebhooks(
    igUserId: string,
    accessToken: string,
    fields: string[],
    pageId?: string | null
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
  ): Promise<
    Array<{
      id: string;
      caption?: string;
      media_type?: string;
      permalink?: string;
      timestamp?: string;
      thumbnail_url?: string;
    }>
  >;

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
      `Meta Graph API error (HTTP ${statusCode})`,
    statusCode,
  };
}

export class LiveInstagramClient implements InstagramClient {
  private readonly graphVersion: string;
  private readonly fbGraphBase: string;
  private readonly igGraphBase: string;

  constructor(graphVersion = config.instagram.graphVersion) {
    this.graphVersion = graphVersion;
    this.fbGraphBase = `https://graph.facebook.com/${graphVersion}`;
    this.igGraphBase = `https://graph.instagram.com/${graphVersion}`;
  }

  private baseForToken(token: string): string {
    return token.startsWith('IG') ? this.igGraphBase : this.fbGraphBase;
  }

  /**
   * Builds the official Meta Unified Login (Facebook Login for Business) authorization URL.
   * Uses https://www.facebook.com/{version}/dialog/oauth with config_id and response_type=code.
   */
  buildUnifiedAuthorizeUrl(params: {
    clientId: string;
    configId: string;
    redirectUri: string;
    state: string;
  }): string {
    const url = new URL(`https://www.facebook.com/${this.graphVersion}/dialog/oauth`);
    url.searchParams.set('client_id', params.clientId);
    url.searchParams.set('config_id', params.configId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('override_default_response_type', 'true');
    url.searchParams.set('state', params.state);
    return url.toString();
  }

  /**
   * Exchanges the authorization code from Unified Login callback for a Business Integration
   * System User Access Token (or user token) via graph.facebook.com/{version}/oauth/access_token.
   */
  async exchangeUnifiedCodeForToken(params: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    code: string;
  }): Promise<InstagramTokenResult> {
    const cleanCode = params.code.replace(/#_$/, '');
    const url = new URL(`${this.fbGraphBase}/oauth/access_token`);
    url.searchParams.set('client_id', params.clientId);
    url.searchParams.set('client_secret', params.clientSecret);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('code', cleanCode);

    const res = await fetch(url.toString(), { method: 'GET' });
    const data = await parseJsonSafe(res);
    if (!res.ok || !data.access_token) {
      const err = extractIgError(data, res.status);
      throw new Error(err.message);
    }

    return {
      accessToken: String(data.access_token),
      tokenType: String(data.token_type || 'bearer'),
      expiresInSeconds:
        typeof data.expires_in === 'number' ? data.expires_in : undefined,
    };
  }

  async exchangeForLongLivedFbToken(params: {
    clientId: string;
    clientSecret: string;
    shortLivedToken: string;
  }): Promise<InstagramTokenResult> {
    const url = new URL(`${this.fbGraphBase}/oauth/access_token`);
    url.searchParams.set('grant_type', 'fb_exchange_token');
    url.searchParams.set('client_id', params.clientId);
    url.searchParams.set('client_secret', params.clientSecret);
    url.searchParams.set('fb_exchange_token', params.shortLivedToken);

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

  async debugToken(params: {
    inputToken: string;
    appId: string;
    appSecret: string;
  }): Promise<TokenDebugInfo> {
    try {
      const url = new URL(`${this.fbGraphBase}/debug_token`);
      url.searchParams.set('input_token', params.inputToken);
      url.searchParams.set('access_token', `${params.appId}|${params.appSecret}`);
      const res = await fetch(url.toString());
      const json = await parseJsonSafe(res);
      const data = (json.data || {}) as Record<string, unknown>;
      if (!res.ok || !data) {
        return { isValid: false, errorMessage: extractIgError(json, res.status).message };
      }
      const errObj = data.error as Record<string, unknown> | undefined;
      return {
        isValid: Boolean(data.is_valid),
        type: typeof data.type === 'string' ? data.type : undefined,
        expiresAt: typeof data.expires_at === 'number' ? data.expires_at : undefined,
        dataAccessExpiresAt:
          typeof data.data_access_expires_at === 'number'
            ? data.data_access_expires_at
            : undefined,
        scopes: Array.isArray(data.scopes) ? (data.scopes as string[]) : undefined,
        errorMessage: typeof errObj?.message === 'string' ? errObj.message : undefined,
      };
    } catch (err) {
      return { isValid: false, errorMessage: (err as Error).message };
    }
  }

  async getGrantedPermissions(accessToken: string): Promise<string[]> {
    try {
      const url = new URL(`${this.fbGraphBase}/me/permissions`);
      url.searchParams.set('access_token', accessToken);
      const res = await fetch(url.toString());
      const data = await parseJsonSafe(res);
      if (!res.ok || !Array.isArray(data.data)) return [];
      return (data.data as Array<{ permission?: string; status?: string }>)
        .filter((p) => p.status === 'granted' && p.permission)
        .map((p) => String(p.permission));
    } catch {
      return [];
    }
  }

  /**
   * Discovers Instagram Professional accounts authorized via Unified Login.
   * Checks /me/assigned_instagram_accounts first (Business Portfolio assignment),
   * and also checks /me/accounts?fields=instagram_business_account{...} for Page-linked assets.
   */
  async discoverUnifiedInstagramAccounts(
    accessToken: string
  ): Promise<InstagramProfileInfo[]> {
    const found = new Map<string, InstagramProfileInfo>();

    // 1. Direct assigned Instagram accounts (Unified Login / Business Integration SUAT)
    try {
      const url = new URL(`${this.fbGraphBase}/me/assigned_instagram_accounts`);
      url.searchParams.set(
        'fields',
        'id,username,name,profile_picture_url,followers_count,follows_count,media_count'
      );
      url.searchParams.set('access_token', accessToken);
      const res = await fetch(url.toString());
      const data = await parseJsonSafe(res);
      if (res.ok && Array.isArray(data.data)) {
        for (const item of data.data as Array<Record<string, unknown>>) {
          if (!item.id) continue;
          const id = String(item.id);
          found.set(id, {
            id,
            userId: id,
            username: String(item.username || ''),
            name: item.name ? String(item.name) : undefined,
            accountType: 'BUSINESS',
            profilePictureUrl: item.profile_picture_url
              ? String(item.profile_picture_url)
              : undefined,
            followersCount:
              typeof item.followers_count === 'number' ? item.followers_count : undefined,
            followsCount:
              typeof item.follows_count === 'number' ? item.follows_count : undefined,
            mediaCount:
              typeof item.media_count === 'number' ? item.media_count : undefined,
          });
        }
      }
    } catch {
      // fall through to /me/accounts check
    }

    // 2. Fallback / supplement: Facebook Pages with linked instagram_business_account
    try {
      const url = new URL(`${this.fbGraphBase}/me/accounts`);
      url.searchParams.set(
        'fields',
        'id,name,access_token,instagram_business_account{id,username,name,profile_picture_url,followers_count,follows_count,media_count}'
      );
      url.searchParams.set('access_token', accessToken);
      const res = await fetch(url.toString());
      const data = await parseJsonSafe(res);
      if (res.ok && Array.isArray(data.data)) {
        for (const page of data.data as Array<Record<string, unknown>>) {
          const igAcc = page.instagram_business_account as
            | Record<string, unknown>
            | undefined;
          if (!igAcc?.id) continue;
          const id = String(igAcc.id);
          if (!found.has(id)) {
            found.set(id, {
              id,
              userId: id,
              username: String(igAcc.username || ''),
              name: igAcc.name
                ? String(igAcc.name)
                : page.name
                ? String(page.name)
                : undefined,
              accountType: 'BUSINESS',
              profilePictureUrl: igAcc.profile_picture_url
                ? String(igAcc.profile_picture_url)
                : undefined,
              followersCount:
                typeof igAcc.followers_count === 'number'
                  ? igAcc.followers_count
                  : undefined,
              followsCount:
                typeof igAcc.follows_count === 'number'
                  ? igAcc.follows_count
                  : undefined,
              mediaCount:
                typeof igAcc.media_count === 'number' ? igAcc.media_count : undefined,
              pageId: page.id ? String(page.id) : undefined,
              pageAccessToken: page.access_token
                ? String(page.access_token)
                : undefined,
            });
          } else {
            const existing = found.get(id)!;
            if (page.id) existing.pageId = String(page.id);
          }
        }
      }
    } catch {
      // ignore fallback errors if primary succeeded
    }

    return Array.from(found.values());
  }

  async getInstagramAccountNode(
    igUserId: string,
    accessToken: string
  ): Promise<InstagramProfileInfo> {
    const base = this.baseForToken(accessToken);
    const url = new URL(`${base}/${igUserId}`);
    url.searchParams.set(
      'fields',
      'id,username,name,profile_picture_url,followers_count,follows_count,media_count'
    );
    url.searchParams.set('access_token', accessToken);

    const res = await fetch(url.toString());
    const data = await parseJsonSafe(res);
    if (!res.ok || !data.id) {
      const err = extractIgError(data, res.status);
      const e = new Error(err.message) as Error & { igError?: InstagramApiError };
      e.igError = err;
      throw e;
    }

    return {
      id: String(data.id),
      userId: String(data.id),
      username: String(data.username || ''),
      name: data.name ? String(data.name) : undefined,
      accountType: 'BUSINESS',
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
    const url = new URL(`${this.igGraphBase}/me`);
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
    fields: string[],
    pageId?: string | null
  ): Promise<{ ok: boolean; subscribedFields: string[]; error?: string }> {
    const base = this.baseForToken(accessToken);
    const targetId = pageId && !accessToken.startsWith('IG') ? pageId : igUserId;
    const url = new URL(`${base}/${targetId}/subscribed_apps`);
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
      const base = this.baseForToken(accessToken);
      const body = new URLSearchParams();
      body.set('media_type', params.mediaType);
      body.set('video_url', params.videoUrl);
      if (params.caption) body.set('caption', params.caption);
      body.set('access_token', accessToken);

      const res = await fetch(`${base}/${igUserId}/media`, {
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
      const base = this.baseForToken(accessToken);
      const url = new URL(`${base}/${containerId}`);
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
      const base = this.baseForToken(accessToken);
      const body = new URLSearchParams();
      body.set('creation_id', containerId);
      body.set('access_token', accessToken);
      const res = await fetch(`${base}/${igUserId}/media_publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const data = await parseJsonSafe(res);
      if (data.id) {
        return { ok: true, mediaId: String(data.id) };
      }
      const err = extractIgError(data, res.status);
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
      const base = this.baseForToken(accessToken);
      const url = new URL(`${base}/${mediaId}`);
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
  ): Promise<
    Array<{
      id: string;
      caption?: string;
      media_type?: string;
      permalink?: string;
      timestamp?: string;
      thumbnail_url?: string;
    }>
  > {
    try {
      const base = this.baseForToken(accessToken);
      const url = new URL(`${base}/${igUserId}/media`);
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
      const base = this.baseForToken(accessToken);
      const url = new URL(`${base}/${mediaId}/insights`);
      url.searchParams.set('metric', 'views,reach,likes,comments,shares,saved');
      url.searchParams.set('access_token', accessToken);
      const res = await fetch(url.toString());
      const data = await parseJsonSafe(res);
      if (!res.ok || !Array.isArray(data.data)) {
        return { ok: false, error: extractIgError(data, res.status).message };
      }
      const metrics: Record<string, number> = {};
      for (const entry of data.data as Array<{
        name: string;
        values?: Array<{ value: number }>;
      }>) {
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
      const base = this.baseForToken(accessToken);
      const res = await fetch(`${base}/${igUserId}/messages`, {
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
      const base = this.baseForToken(accessToken);
      const body = new URLSearchParams();
      body.set('message', text);
      body.set('access_token', accessToken);
      const res = await fetch(`${base}/${commentId}/replies`, {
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
      const base = this.baseForToken(accessToken);
      const url = new URL(`${base}/${igScopedUserId}`);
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

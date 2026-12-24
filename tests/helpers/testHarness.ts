import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { openDatabase, DbContext } from '../../server/src/db/database';
import { runMigrations } from '../../server/src/db/migrate';
import { createApp, AppServices } from '../../server/src/app';
import {
  InstagramApiError,
  InstagramClient,
  InstagramMessagePayload,
  InstagramProfileInfo,
  InstagramSendResult,
  InstagramTokenResult,
  LiveInstagramClient,
  TokenDebugInfo,
  setInstagramClient,
} from '../../server/src/integrations/instagramClient';
import {
  CloudinaryClient,
  CloudinaryUploadResult,
  setCloudinaryClient,
} from '../../server/src/integrations/cloudinaryClient';
import type express from 'express';

export interface SentMessageRecord {
  kind: 'private_reply' | 'direct_message' | 'comment_reply';
  igUserId?: string;
  recipient?: string;
  payload?: InstagramMessagePayload;
  text?: string;
  tag?: string;
}

export class MockInstagramClient implements InstagramClient {
  public sentMessages: SentMessageRecord[] = [];
  public publishedContainers: string[] = [];
  public containerStatuses = new Map<string, string>();
  public nextPublishError: { error?: InstagramApiError; uncertain?: boolean } | null = null;
  public nextPrivateReplyError: { error?: InstagramApiError; uncertain?: boolean } | null = null;
  public nextDirectMessageError: { error?: InstagramApiError; uncertain?: boolean } | null = null;
  public nextOAuthProfile: Partial<InstagramProfileInfo> = {};
  public nextDiscoveredAccounts: InstagramProfileInfo[] | null = null;
  public nextTokenExchangeError: string | null = null;
  public nextTokenExpiresIn: number | undefined = undefined;
  public nextRefreshError: { message: string; code?: number } | null = null;
  public subscribeShouldFail = false;

  buildUnifiedAuthorizeUrl(params: {
    clientId: string;
    configId: string;
    redirectUri: string;
    state: string;
  }): string {
    return new LiveInstagramClient('v26.0').buildUnifiedAuthorizeUrl(params);
  }

  async exchangeUnifiedCodeForToken(): Promise<InstagramTokenResult> {
    if (this.nextTokenExchangeError) {
      throw new Error(this.nextTokenExchangeError);
    }
    return {
      accessToken: 'EAA_mock_unified_token_' + crypto.randomBytes(6).toString('hex'),
      tokenType: 'bearer',
      expiresInSeconds: this.nextTokenExpiresIn,
    };
  }

  async exchangeForLongLivedFbToken(): Promise<InstagramTokenResult> {
    if (this.nextRefreshError) {
      const e = new Error(this.nextRefreshError.message) as Error & {
        igError?: InstagramApiError;
      };
      e.igError = {
        message: this.nextRefreshError.message,
        code: this.nextRefreshError.code,
      };
      throw e;
    }
    return {
      accessToken: 'EAA_mock_refreshed_token_' + crypto.randomBytes(6).toString('hex'),
      tokenType: 'bearer',
      expiresInSeconds: 5_184_000,
    };
  }

  async debugToken(): Promise<TokenDebugInfo> {
    return {
      isValid: !this.nextRefreshError,
      type: 'SYSTEM_USER',
      expiresAt: this.nextTokenExpiresIn
        ? Math.floor(Date.now() / 1000) + this.nextTokenExpiresIn
        : 0,
      scopes: [
        'instagram_basic',
        'instagram_manage_messages',
        'instagram_manage_comments',
        'instagram_content_publish',
        'instagram_manage_insights',
      ],
    };
  }

  async getGrantedPermissions(): Promise<string[]> {
    return [
      'instagram_basic',
      'instagram_manage_messages',
      'instagram_manage_comments',
      'instagram_content_publish',
      'instagram_manage_insights',
    ];
  }

  async discoverUnifiedInstagramAccounts(): Promise<InstagramProfileInfo[]> {
    if (this.nextDiscoveredAccounts) {
      return this.nextDiscoveredAccounts;
    }
    return [
      {
        id: this.nextOAuthProfile.id || '17841400000012345',
        userId: this.nextOAuthProfile.userId || '17841400000012345',
        username: this.nextOAuthProfile.username || 'myskinvilena',
        name: this.nextOAuthProfile.name || 'Vilena',
        accountType: this.nextOAuthProfile.accountType || 'BUSINESS',
        profilePictureUrl: 'https://example.com/avatar.jpg',
      },
    ];
  }

  async getInstagramAccountNode(igUserId: string): Promise<InstagramProfileInfo> {
    if (this.nextRefreshError) {
      const e = new Error(this.nextRefreshError.message) as Error & {
        igError?: InstagramApiError;
      };
      e.igError = {
        message: this.nextRefreshError.message,
        code: this.nextRefreshError.code,
      };
      throw e;
    }
    return {
      id: igUserId,
      userId: igUserId,
      username: this.nextOAuthProfile.username || 'myskinvilena',
      name: this.nextOAuthProfile.name || 'Vilena',
      accountType: this.nextOAuthProfile.accountType || 'BUSINESS',
      profilePictureUrl: 'https://example.com/avatar.jpg',
    };
  }

  async refreshLongLivedToken(): Promise<InstagramTokenResult> {
    if (this.nextRefreshError) {
      const e = new Error(this.nextRefreshError.message) as Error & {
        igError?: InstagramApiError;
      };
      e.igError = {
        message: this.nextRefreshError.message,
        code: this.nextRefreshError.code,
      };
      throw e;
    }
    return {
      accessToken: 'mock_refreshed_token_' + crypto.randomBytes(6).toString('hex'),
      tokenType: 'bearer',
      expiresInSeconds: 5_184_000,
    };
  }

  async getMe(): Promise<InstagramProfileInfo> {
    if (this.nextRefreshError) {
      const e = new Error(this.nextRefreshError.message) as Error & {
        igError?: InstagramApiError;
      };
      e.igError = {
        message: this.nextRefreshError.message,
        code: this.nextRefreshError.code,
      };
      throw e;
    }
    return {
      id: this.nextOAuthProfile.id || '17841400000012345',
      userId: this.nextOAuthProfile.userId || '17841400000012345',
      username: this.nextOAuthProfile.username || 'myskinvilena',
      name: this.nextOAuthProfile.name || 'Vilena',
      accountType: this.nextOAuthProfile.accountType || 'BUSINESS',
      profilePictureUrl: 'https://example.com/avatar.jpg',
    };
  }

  async subscribeWebhooks(
    _igUserId: string,
    _accessToken: string,
    fields: string[]
  ): Promise<{ ok: boolean; subscribedFields: string[]; error?: string }> {
    if (this.subscribeShouldFail) {
      return { ok: false, subscribedFields: [], error: 'Mock webhook subscribe failure' };
    }
    return { ok: true, subscribedFields: fields };
  }

  async createMediaContainer(): Promise<{ ok: boolean; containerId?: string; error?: InstagramApiError }> {
    const id = 'container_' + crypto.randomBytes(4).toString('hex');
    this.containerStatuses.set(id, 'FINISHED');
    return { ok: true, containerId: id };
  }

  async getContainerStatus(
    containerId: string
  ): Promise<{ ok: boolean; statusCode?: string; status?: string }> {
    return {
      ok: true,
      statusCode: this.containerStatuses.get(containerId) || 'FINISHED',
    };
  }

  async publishContainer(
    _igUserId: string,
    _accessToken: string,
    containerId: string
  ): Promise<{ ok: boolean; mediaId?: string; uncertain?: boolean; error?: InstagramApiError }> {
    if (this.nextPublishError) {
      const err = this.nextPublishError;
      this.nextPublishError = null;
      return { ok: false, uncertain: err.uncertain, error: err.error };
    }
    this.publishedContainers.push(containerId);
    this.containerStatuses.set(containerId, 'PUBLISHED');
    return { ok: true, mediaId: 'ig_media_' + crypto.randomBytes(4).toString('hex') };
  }

  async getMediaDetails(mediaId: string) {
    return {
      ok: true,
      id: mediaId,
      permalink: `https://www.instagram.com/reel/${mediaId}/`,
      mediaType: 'REELS',
    };
  }

  async listRecentMedia() {
    return [];
  }

  async getMediaInsights() {
    return { ok: true, views: 1200, reach: 950, likes: 110, comments: 18, shares: 9, saved: 24 };
  }

  async sendPrivateReply(
    igUserId: string,
    _accessToken: string,
    commentId: string,
    message: InstagramMessagePayload
  ): Promise<InstagramSendResult> {
    if (this.nextPrivateReplyError) {
      const err = this.nextPrivateReplyError;
      this.nextPrivateReplyError = null;
      return {
        ok: false,
        uncertain: err.uncertain,
        error: err.error || { message: 'Private reply failed' },
      };
    }
    this.sentMessages.push({
      kind: 'private_reply',
      igUserId,
      recipient: commentId,
      payload: message,
    });
    return { ok: true, messageId: 'msg_' + crypto.randomBytes(4).toString('hex') };
  }

  async sendDirectMessage(
    igUserId: string,
    _accessToken: string,
    recipientIgsid: string,
    message: InstagramMessagePayload,
    tag?: 'HUMAN_AGENT'
  ): Promise<InstagramSendResult> {
    if (this.nextDirectMessageError) {
      const err = this.nextDirectMessageError;
      this.nextDirectMessageError = null;
      return {
        ok: false,
        uncertain: err.uncertain,
        error: err.error || { message: 'Direct message failed' },
      };
    }
    this.sentMessages.push({
      kind: 'direct_message',
      igUserId,
      recipient: recipientIgsid,
      payload: message,
      tag,
    });
    return { ok: true, messageId: 'dm_' + crypto.randomBytes(4).toString('hex') };
  }

  async replyToComment(
    commentId: string,
    _accessToken: string,
    text: string
  ): Promise<{ ok: boolean; replyId?: string }> {
    this.sentMessages.push({
      kind: 'comment_reply',
      recipient: commentId,
      text,
    });
    return { ok: true, replyId: 'rep_' + crypto.randomBytes(4).toString('hex') };
  }

  async getScopedUserProfile(igScopedUserId: string) {
    return { username: `user_${igScopedUserId.slice(-4)}`, name: 'Test Customer' };
  }
}

export class MockCloudinaryClient implements CloudinaryClient {
  isConfigured(): boolean {
    return true;
  }
  async uploadVideo(_filePath: string, originalName: string): Promise<CloudinaryUploadResult> {
    return {
      secureUrl: `https://res.cloudinary.com/mock/video/upload/${encodeURIComponent(originalName)}.mp4`,
      publicId: `postqueue/mock_${Date.now()}`,
      thumbnailUrl: 'https://res.cloudinary.com/mock/video/upload/thumb.jpg',
      duration: 15.2,
      width: 1080,
      height: 1920,
      bytes: 1_500_000,
    };
  }
  async deleteAsset(): Promise<boolean> {
    return true;
  }
}

export interface TestEnv {
  dir: string;
  dbCtx: DbContext;
  app: express.Express;
  services: AppServices;
  mockIg: MockInstagramClient;
  cleanup: () => void;
}

export async function createTestEnv(): Promise<TestEnv> {
  process.env.NODE_ENV = 'test';
  process.env.VITEST = '1';
  process.env.META_APP_ID = 'mock_meta_app_id';
  process.env.META_APP_SECRET = 'mock_meta_secret';
  process.env.META_LOGIN_CONFIG_ID = '123456789012345';
  process.env.INSTAGRAM_REDIRECT_URI =
    'https://postqueue-v3-production.up.railway.app/api/oauth/instagram/callback';
  process.env.INSTAGRAM_APP_ID = 'mock_meta_app_id';
  process.env.INSTAGRAM_APP_SECRET = 'mock_meta_secret';

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pq-v3-test-'));
  const dbPath = path.join(dir, 'postqueue.db');
  const backupDir = path.join(dir, 'backups');
  const tmpDir = path.join(dir, 'tmp');

  const dbCtx = openDatabase(dbPath, backupDir);
  await runMigrations(dbCtx.raw, backupDir, {
    encryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    defaultAdminUsername: 'admin',
    defaultAdminPassword: 'password123',
    defaultTimezone: 'Asia/Kolkata',
  });

  const mockIg = new MockInstagramClient();
  setInstagramClient(mockIg);
  setCloudinaryClient(new MockCloudinaryClient());

  const { app, services } = createApp(dbCtx.raw, { backupDir, tmpDir });
  // Speed up polling in unit tests
  (services.publishing as unknown as { pollSchedule: number[] }).pollSchedule = [1];

  return {
    dir,
    dbCtx,
    app,
    services,
    mockIg,
    cleanup: () => {
      dbCtx.close();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };
}

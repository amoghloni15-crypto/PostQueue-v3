import path from 'path';
import dotenv from 'dotenv';

dotenv.config();

export type OverduePostPolicy =
  | 'publish_immediately'
  | 'reschedule_spaced'
  | 'skip'
  | 'needs_review';

export interface AppConfig {
  nodeEnv: string;
  isProd: boolean;
  isTest: boolean;
  port: number;
  appUrl: string;
  dataDir: string;
  dbPath: string;
  backupDir: string;
  tmpDir: string;
  logDir: string;
  jwtSecret: string;
  tokenEncryptionKey: string;
  cookieSecret: string;
  adminUsername: string;
  adminPassword: string;
  cloudinary: {
    cloudName: string;
    apiKey: string;
    apiSecret: string;
    uploadPreset: string;
  };
  instagram: {
    appId: string;
    appSecret: string;
    metaAppId: string;
    metaAppSecret: string;
    loginConfigId: string;
    redirectUri: string;
    webhookVerifyToken: string;
    graphVersion: string;
  };
  shopify: {
    shopDomain: string;
    accessToken: string;
    webhookSecret: string;
  };
  notifications: {
    telegramBotToken: string;
    telegramChatId: string;
    discordWebhookUrl: string;
  };
  defaultTimezone: string;
  overduePostPolicy: OverduePostPolicy;
  overdueGraceMinutes: number;
}

export function loadConfig(overrides: Partial<NodeJS.ProcessEnv> = {}): AppConfig {
  const env = { ...process.env, ...overrides };
  const nodeEnv = env.NODE_ENV || 'development';
  const isProd = nodeEnv === 'production';
  const isTest = nodeEnv === 'test' || Boolean(env.VITEST);

  const rootDir = path.resolve(__dirname, '../../..');
  const dataDir = path.resolve(env.DATA_DIR || path.join(rootDir, 'data'));

  const jwtSecret =
    env.JWT_SECRET ||
    (isProd
      ? ''
      : 'dev_only_jwt_secret_change_in_production_64_chars_minimum_length_1234');
  const tokenEncryptionKey =
    env.TOKEN_ENCRYPTION_KEY ||
    (isProd
      ? ''
      : '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');

  if (isProd && (!jwtSecret || jwtSecret.length < 32)) {
    throw new Error('JWT_SECRET must be at least 32 characters in production');
  }
  if (isProd && (!tokenEncryptionKey || tokenEncryptionKey.length < 16)) {
    throw new Error('TOKEN_ENCRYPTION_KEY must be set in production');
  }

  const appUrl = (env.APP_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, '');
  const metaAppId = env.META_APP_ID || env.FB_APP_ID || env.INSTAGRAM_APP_ID || '';
  const metaAppSecret =
    env.META_APP_SECRET || env.FB_APP_SECRET || env.INSTAGRAM_APP_SECRET || '';

  return {
    nodeEnv,
    isProd,
    isTest,
    port: parseInt(env.PORT || '3000', 10),
    appUrl,
    dataDir,
    dbPath: path.join(dataDir, 'postqueue.db'),
    backupDir: path.join(dataDir, 'backups'),
    tmpDir: path.join(dataDir, 'tmp'),
    logDir: path.join(dataDir, 'logs'),
    jwtSecret,
    tokenEncryptionKey,
    cookieSecret: env.COOKIE_SECRET || jwtSecret.slice(0, 32),
    adminUsername: env.ADMIN_USERNAME || 'admin',
    adminPassword: env.ADMIN_PASSWORD || 'postqueue2024',
    cloudinary: {
      cloudName: env.CLOUDINARY_CLOUD_NAME || '',
      apiKey: env.CLOUDINARY_API_KEY || '',
      apiSecret: env.CLOUDINARY_API_SECRET || '',
      uploadPreset: env.CLOUDINARY_UPLOAD_PRESET || '',
    },
    instagram: {
      appId: env.INSTAGRAM_APP_ID || metaAppId,
      appSecret: env.INSTAGRAM_APP_SECRET || metaAppSecret,
      metaAppId,
      metaAppSecret,
      loginConfigId: env.META_LOGIN_CONFIG_ID || '',
      redirectUri:
        env.META_REDIRECT_URI ||
        env.INSTAGRAM_REDIRECT_URI ||
        `${appUrl}/api/oauth/instagram/callback`,
      webhookVerifyToken:
        env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN || 'postqueue_dev_verify_token',
      graphVersion: env.INSTAGRAM_GRAPH_VERSION || 'v26.0',
    },
    shopify: {
      shopDomain: env.SHOPIFY_SHOP_DOMAIN || 'vilena.store',
      accessToken: env.SHOPIFY_ACCESS_TOKEN || '',
      webhookSecret: env.SHOPIFY_WEBHOOK_SECRET || '',
    },
    notifications: {
      telegramBotToken: env.TELEGRAM_BOT_TOKEN || '',
      telegramChatId: env.TELEGRAM_CHAT_ID || '',
      discordWebhookUrl: env.DISCORD_WEBHOOK_URL || '',
    },
    defaultTimezone: env.DEFAULT_TIMEZONE || 'Asia/Kolkata',
    overduePostPolicy:
      (env.OVERDUE_POST_POLICY as OverduePostPolicy) || 'reschedule_spaced',
    overdueGraceMinutes: parseInt(env.OVERDUE_GRACE_MINUTES || '30', 10),
  };
}

export const config = loadConfig();

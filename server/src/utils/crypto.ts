import crypto from 'crypto';

export interface EncryptedPayload {
  enc: string;
  iv: string;
  tag: string;
}

export function deriveAesKey(rawKey: string): Buffer {
  if (!rawKey || rawKey.length < 16) {
    throw new Error('TOKEN_ENCRYPTION_KEY is missing or too short (min 16 chars)');
  }
  if (/^[0-9a-fA-F]{64}$/.test(rawKey)) {
    return Buffer.from(rawKey, 'hex');
  }
  return crypto.createHash('sha256').update(rawKey).digest();
}

export function encryptSecret(plaintext: string, rawKey: string): EncryptedPayload {
  const key = deriveAesKey(rawKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    enc: enc.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
  };
}

export function decryptSecret(
  encB64: string,
  ivB64: string,
  tagB64: string,
  rawKey: string
): string {
  const key = deriveAesKey(rawKey);
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64')
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(encB64, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

export function generateRandomState(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function generatePkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function verifyHmacSha256Signature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string,
  prefix = 'sha256='
): boolean {
  if (!signatureHeader || !secret) return false;
  const provided = signatureHeader.startsWith(prefix)
    ? signatureHeader.slice(prefix.length)
    : signatureHeader;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');

  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyShopifyHmac(
  rawBody: Buffer | string,
  hmacHeader: string | undefined,
  secret: string
): boolean {
  if (!hmacHeader || !secret) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('base64');
  const a = Buffer.from(hmacHeader, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function hashIdentifier(value: string, salt = ''): string {
  return crypto.createHash('sha256').update(`${salt}:${value}`).digest('hex').slice(0, 24);
}

export function redactSecrets(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(
      /(access_token|fb_exchange_token|client_secret|token|password|api_secret|code)=([^&\s]+)/gi,
      '$1=[REDACTED]'
    )
    .replace(/\b(EAA[A-Za-z0-9]{10,}|IGAA[A-Za-z0-9_\-]{10,}|IGQ[A-Za-z0-9_\-]{10,})/g, '[REDACTED_TOKEN]');
}

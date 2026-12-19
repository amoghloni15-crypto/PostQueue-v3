import { SqliteDatabase } from '../../db/sqliteCompat';
import crypto from 'crypto';
import { hashIdentifier } from '../../utils/crypto';

const BOT_UA_PATTERN =
  /facebookexternalhit|facebot|instagram|twitterbot|slackbot|whatsapp|discordbot|telegrambot|linkedinbot|bingpreview|googlebot|crawler|spider|headless|curl|wget|python-requests/i;

export function isValidHttpUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function buildDestinationWithUtm(link: {
  destination_url: string;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_content?: string | null;
}): string {
  const url = new URL(link.destination_url);
  if (link.utm_source) url.searchParams.set('utm_source', link.utm_source);
  if (link.utm_medium) url.searchParams.set('utm_medium', link.utm_medium);
  if (link.utm_campaign) url.searchParams.set('utm_campaign', link.utm_campaign);
  if (link.utm_content) url.searchParams.set('utm_content', link.utm_content);
  return url.toString();
}

export class ProductService {
  constructor(private readonly db: SqliteDatabase) {}

  listProducts(accountId?: number | null): Array<Record<string, unknown>> {
    const rows = accountId
      ? this.db
          .prepare(
            'SELECT * FROM products WHERE account_id = ? OR account_id IS NULL ORDER BY updated_at DESC'
          )
          .all(accountId)
      : this.db.prepare('SELECT * FROM products ORDER BY updated_at DESC').all();
    return (rows as Array<Record<string, unknown>>).map((p) => ({
      ...p,
      sizes: safeParse(p.sizes_json as string, []),
      colors: safeParse(p.colors_json as string, []),
      faq: safeParse(p.faq_json as string, []),
    }));
  }

  createProduct(input: {
    accountId?: number | null;
    shopifyProductId?: string | null;
    name: string;
    description?: string;
    shortDescription?: string;
    imageUrl?: string | null;
    price?: number | null;
    currency?: string;
    shopifyUrl: string;
    sizes?: string[];
    colors?: string[];
    shippingInfo?: string;
    faq?: Array<{ question: string; answer: string }>;
    discountCode?: string;
    defaultKeyword?: string;
    defaultAutomationId?: number | null;
  }): Record<string, unknown> {
    if (!isValidHttpUrl(input.shopifyUrl)) {
      throw new Error('shopifyUrl must be a valid http/https URL');
    }
    const res = this.db
      .prepare(
        `INSERT INTO products
          (workspace_id, account_id, shopify_product_id, name, description, short_description,
           image_url, price, currency, shopify_url, sizes_json, colors_json, shipping_info,
           faq_json, discount_code, default_keyword, default_automation_id)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.accountId ?? null,
        input.shopifyProductId ?? null,
        input.name.trim(),
        input.description || '',
        input.shortDescription || '',
        input.imageUrl ?? null,
        input.price ?? null,
        input.currency || 'USD',
        input.shopifyUrl.trim(),
        JSON.stringify(input.sizes || []),
        JSON.stringify(input.colors || []),
        input.shippingInfo || '',
        JSON.stringify(input.faq || []),
        input.discountCode || '',
        (input.defaultKeyword || '').toUpperCase(),
        input.defaultAutomationId ?? null
      );
    const id = Number(res.lastInsertRowid);
    return this.getProduct(id)!;
  }

  getProduct(id: number): Record<string, unknown> | null {
    const p = this.db.prepare('SELECT * FROM products WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!p) return null;
    return {
      ...p,
      sizes: safeParse(p.sizes_json as string, []),
      colors: safeParse(p.colors_json as string, []),
      faq: safeParse(p.faq_json as string, []),
    };
  }

  updateProduct(id: number, patch: Record<string, unknown>): Record<string, unknown> | null {
    const existing = this.db.prepare('SELECT * FROM products WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) return null;
    if (patch.shopifyUrl && !isValidHttpUrl(String(patch.shopifyUrl))) {
      throw new Error('shopifyUrl must be a valid http/https URL');
    }

    this.db
      .prepare(
        `UPDATE products SET
          account_id = COALESCE(?, account_id),
          name = COALESCE(?, name),
          description = COALESCE(?, description),
          short_description = COALESCE(?, short_description),
          image_url = COALESCE(?, image_url),
          price = COALESCE(?, price),
          currency = COALESCE(?, currency),
          shopify_url = COALESCE(?, shopify_url),
          sizes_json = COALESCE(?, sizes_json),
          colors_json = COALESCE(?, colors_json),
          shipping_info = COALESCE(?, shipping_info),
          faq_json = COALESCE(?, faq_json),
          discount_code = COALESCE(?, discount_code),
          default_keyword = COALESCE(?, default_keyword),
          default_automation_id = ?,
          updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(
        patch.accountId ?? null,
        patch.name ?? null,
        patch.description ?? null,
        patch.shortDescription ?? null,
        patch.imageUrl ?? null,
        patch.price ?? null,
        patch.currency ?? null,
        patch.shopifyUrl ?? null,
        patch.sizes ? JSON.stringify(patch.sizes) : null,
        patch.colors ? JSON.stringify(patch.colors) : null,
        patch.shippingInfo ?? null,
        patch.faq ? JSON.stringify(patch.faq) : null,
        patch.discountCode ?? null,
        patch.defaultKeyword ? String(patch.defaultKeyword).toUpperCase() : null,
        patch.defaultAutomationId !== undefined
          ? patch.defaultAutomationId
          : existing.default_automation_id,
        id
      );

    return this.getProduct(id);
  }

  deleteProduct(id: number): boolean {
    return this.db.prepare('DELETE FROM products WHERE id = ?').run(id).changes > 0;
  }

  // ── Links & Tracking ────────────────────────────────────────────────────────

  listLinks(accountId?: number | null): Array<Record<string, unknown>> {
    const cond = accountId ? 'WHERE (l.account_id = ? OR l.account_id IS NULL)' : '';
    const sql = `SELECT l.*, p.name as product_name, a.name as automation_name,
      (SELECT COUNT(*) FROM link_clicks lc WHERE lc.link_id = l.id AND lc.is_bot_suspected = 0) as human_clicks,
      (SELECT COUNT(DISTINCT lc.ip_hash) FROM link_clicks lc WHERE lc.link_id = l.id AND lc.is_bot_suspected = 0) as unique_clicks,
      (SELECT COUNT(*) FROM link_clicks lc WHERE lc.link_id = l.id AND lc.is_bot_suspected = 1) as bot_clicks
      FROM product_links l
      LEFT JOIN products p ON p.id = l.product_id
      LEFT JOIN automations a ON a.id = l.automation_id
      ${cond}
      ORDER BY l.updated_at DESC, l.id DESC`;
    return (accountId
      ? this.db.prepare(sql).all(accountId)
      : this.db.prepare(sql).all()) as Array<Record<string, unknown>>;
  }

  createLink(input: {
    accountId?: number | null;
    productId?: number | null;
    automationId?: number | null;
    slug?: string;
    name: string;
    destinationUrl: string;
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
    utmContent?: string;
    expiresAt?: string | null;
  }): Record<string, unknown> {
    if (!isValidHttpUrl(input.destinationUrl)) {
      throw new Error('destinationUrl must be a valid http/https URL');
    }
    const slug = (
      input.slug ||
      `${input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 20)}-${crypto.randomBytes(3).toString('hex')}`
    ).replace(/^-+|-+$/g, '');

    const res = this.db
      .prepare(
        `INSERT INTO product_links
          (workspace_id, product_id, account_id, automation_id, slug, name, destination_url,
           utm_source, utm_medium, utm_campaign, utm_content, expires_at, is_active)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .run(
        input.productId ?? null,
        input.accountId ?? null,
        input.automationId ?? null,
        slug,
        input.name.trim(),
        input.destinationUrl.trim(),
        input.utmSource ?? 'instagram',
        input.utmMedium ?? 'dm',
        input.utmCampaign ?? '',
        input.utmContent ?? '',
        input.expiresAt ?? null
      );

    return this.db
      .prepare('SELECT * FROM product_links WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as Record<string, unknown>;
  }

  updateLink(
    id: number,
    patch: {
      name?: string;
      destinationUrl?: string;
      utmSource?: string;
      utmMedium?: string;
      utmCampaign?: string;
      utmContent?: string;
      expiresAt?: string | null;
      isActive?: boolean;
    }
  ): Record<string, unknown> | null {
    if (patch.destinationUrl && !isValidHttpUrl(patch.destinationUrl)) {
      throw new Error('destinationUrl must be a valid http/https URL');
    }
    const res = this.db
      .prepare(
        `UPDATE product_links SET
          name = COALESCE(?, name),
          destination_url = COALESCE(?, destination_url),
          utm_source = COALESCE(?, utm_source),
          utm_medium = COALESCE(?, utm_medium),
          utm_campaign = COALESCE(?, utm_campaign),
          utm_content = COALESCE(?, utm_content),
          expires_at = ?,
          is_active = COALESCE(?, is_active),
          updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(
        patch.name ?? null,
        patch.destinationUrl ?? null,
        patch.utmSource ?? null,
        patch.utmMedium ?? null,
        patch.utmCampaign ?? null,
        patch.utmContent ?? null,
        patch.expiresAt !== undefined ? patch.expiresAt : null,
        patch.isActive !== undefined ? (patch.isActive ? 1 : 0) : null,
        id
      );
    if (!res.changes) return null;
    return this.db.prepare('SELECT * FROM product_links WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
  }

  deleteLink(id: number): boolean {
    return this.db.prepare('DELETE FROM product_links WHERE id = ?').run(id).changes > 0;
  }

  /**
   * Resolves `/r/:slug` safely without exposing any customer identifiers in URLs
   * and without allowing arbitrary open redirects.
   */
  resolveRedirectAndTrack(
    slug: string,
    meta: { userAgent?: string; ip?: string; referrer?: string }
  ): { ok: boolean; redirectUrl?: string; status?: number; error?: string } {
    const link = this.db
      .prepare('SELECT * FROM product_links WHERE slug = ?')
      .get(slug) as
      | {
          id: number;
          product_id: number | null;
          account_id: number | null;
          automation_id: number | null;
          destination_url: string;
          utm_source: string | null;
          utm_medium: string | null;
          utm_campaign: string | null;
          utm_content: string | null;
          expires_at: string | null;
          is_active: number;
        }
      | undefined;

    if (!link || !link.is_active) {
      return { ok: false, status: 404, error: 'Link not found or inactive' };
    }
    if (link.expires_at && new Date(link.expires_at).getTime() <= Date.now()) {
      return { ok: false, status: 410, error: 'Link has expired' };
    }
    if (!isValidHttpUrl(link.destination_url)) {
      return { ok: false, status: 400, error: 'Invalid stored destination URL' };
    }

    const ua = meta.userAgent || '';
    const isBot = BOT_UA_PATTERN.test(ua) ? 1 : 0;

    this.db
      .prepare(
        `INSERT INTO link_clicks
          (link_id, product_id, account_id, automation_id, is_bot_suspected, referrer, user_agent_hash, ip_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        link.id,
        link.product_id,
        link.account_id,
        link.automation_id,
        isBot,
        meta.referrer ? meta.referrer.slice(0, 255) : null,
        ua ? hashIdentifier(ua, 'ua') : null,
        meta.ip ? hashIdentifier(meta.ip, 'ip') : null
      );

    if (!isBot && link.automation_id) {
      this.db
        .prepare('UPDATE automations SET stats_clicks = stats_clicks + 1 WHERE id = ?')
        .run(link.automation_id);
    }

    return {
      ok: true,
      redirectUrl: buildDestinationWithUtm(link),
    };
  }
}

function safeParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

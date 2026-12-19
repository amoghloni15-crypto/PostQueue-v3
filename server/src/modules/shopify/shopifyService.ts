import { SqliteDatabase } from '../../db/sqliteCompat';
import { config } from '../../config/env';
import { verifyShopifyHmac } from '../../utils/crypto';
import { ProductService } from '../products/productService';

export class ShopifyService {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly products: ProductService
  ) {}

  isConfigured(): boolean {
    return Boolean(config.shopify.shopDomain && config.shopify.accessToken);
  }

  getStatus(): Record<string, unknown> {
    const orders = this.db
      .prepare(
        'SELECT COUNT(*) as count, COALESCE(SUM(total_price), 0) as revenue FROM shopify_orders'
      )
      .get() as { count: number; revenue: number };
    return {
      configured: this.isConfigured(),
      shopDomain: config.shopify.shopDomain,
      syncedOrdersCount: orders.count,
      attributedRevenue: orders.revenue,
    };
  }

  async syncProducts(): Promise<{ ok: boolean; synced: number; error?: string }> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        synced: 0,
        error: 'Shopify integration is optional and not yet configured (SHOPIFY_ACCESS_TOKEN missing).',
      };
    }

    try {
      const res = await fetch(
        `https://${config.shopify.shopDomain}/admin/api/2025-01/products.json?limit=50`,
        {
          headers: {
            'X-Shopify-Access-Token': config.shopify.accessToken,
            'Content-Type': 'application/json',
          },
        }
      );
      if (!res.ok) {
        return { ok: false, synced: 0, error: `Shopify API HTTP ${res.status}` };
      }
      const data = (await res.json()) as {
        products?: Array<{
          id: number;
          title: string;
          body_html?: string;
          handle: string;
          image?: { src?: string };
          variants?: Array<{ price?: string }>;
        }>;
      };

      let synced = 0;
      for (const sp of data.products || []) {
        const existing = this.db
          .prepare('SELECT id FROM products WHERE shopify_product_id = ?')
          .get(String(sp.id)) as { id: number } | undefined;

        const price = sp.variants?.[0]?.price ? parseFloat(sp.variants[0].price) : null;
        const url = `https://${config.shopify.shopDomain}/products/${sp.handle}`;
        const cleanDesc = (sp.body_html || '').replace(/<[^>]+>/g, ' ').trim();

        if (existing) {
          this.products.updateProduct(existing.id, {
            name: sp.title,
            description: cleanDesc,
            imageUrl: sp.image?.src || null,
            price,
            shopifyUrl: url,
          });
        } else {
          this.products.createProduct({
            shopifyProductId: String(sp.id),
            name: sp.title,
            description: cleanDesc,
            imageUrl: sp.image?.src || null,
            price,
            shopifyUrl: url,
          });
        }
        synced++;
      }
      return { ok: true, synced };
    } catch (err) {
      return { ok: false, synced: 0, error: (err as Error).message };
    }
  }

  verifyOrderWebhook(rawBody: Buffer, hmacHeader: string | undefined): boolean {
    const secret = process.env.SHOPIFY_WEBHOOK_SECRET || config.shopify.webhookSecret;
    if (!secret) return config.isTest;
    return verifyShopifyHmac(rawBody, hmacHeader, secret);
  }

  ingestOrderWebhook(order: Record<string, unknown>): {
    recorded: boolean;
    attributed: boolean;
  } {
    const orderId = String(order.id || '');
    if (!orderId) return { recorded: false, attributed: false };

    let utmCampaign = '';
    let utmContent = '';
    const landing = String(order.landing_site || order.referring_site || '');
    if (landing) {
      try {
        const u = new URL(
          landing.startsWith('http') ? landing : `https://${config.shopify.shopDomain}${landing}`
        );
        utmCampaign = u.searchParams.get('utm_campaign') || '';
        utmContent = u.searchParams.get('utm_content') || '';
      } catch {
        // ignore invalid landing URL
      }
    }

    // Transparent attribution: only attribute when utm_campaign matches a tracked link
    let attributedLinkId: number | null = null;
    let attributedAutomationId: number | null = null;
    if (utmCampaign) {
      const link = this.db
        .prepare(
          'SELECT id, automation_id FROM product_links WHERE utm_campaign = ? LIMIT 1'
        )
        .get(utmCampaign) as { id: number; automation_id: number | null } | undefined;
      if (link) {
        attributedLinkId = link.id;
        attributedAutomationId = link.automation_id;
      }
    }

    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO shopify_orders
          (workspace_id, shopify_order_id, order_number, total_price, currency,
           utm_campaign, utm_content, attributed_link_id, attributed_automation_id, raw_summary_json)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        orderId,
        order.order_number ? String(order.order_number) : null,
        parseFloat(String(order.total_price || '0')) || 0,
        String(order.currency || 'USD'),
        utmCampaign || null,
        utmContent || null,
        attributedLinkId,
        attributedAutomationId,
        JSON.stringify({ financial_status: order.financial_status })
      );

    return {
      recorded: res.changes > 0,
      attributed: Boolean(attributedLinkId),
    };
  }
}

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, ShoppingBag, Link2, Copy, Trash2, RefreshCw, ExternalLink } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../lib/api';
import { Badge, Button, Card, EmptyState, Input, Modal, Textarea } from '../components/ui/Primitives';

export const ProductsPage: React.FC = () => {
  const { resolvedAccountId, toast } = useApp();
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);

  const [name, setName] = useState('Vilena SkinLuxe Bikini Trimmer');
  const [price, setPrice] = useState('45.95');
  const [currency, setCurrency] = useState('USD');
  const [shopifyUrl, setShopifyUrl] = useState('https://vilena.store/products/skinluxe-bikini-trimmer');
  const [discountCode, setDiscountCode] = useState('VILENA10');
  const [defaultKeyword, setDefaultKeyword] = useState('TRIM');
  const [shippingInfo, setShippingInfo] = useState('Free shipping on orders over $40.');
  const [shortDesc, setShortDesc] = useState('');

  const productsQuery = useQuery({
    queryKey: ['products'],
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/products'),
  });

  const shopifyQuery = useQuery({
    queryKey: ['shopify-status'],
    queryFn: () => api.get<{ configured: boolean; shopDomain: string }>('/api/shopify/status'),
  });

  const createProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/products', {
        accountId: resolvedAccountId,
        name,
        price: parseFloat(price) || null,
        currency,
        shopifyUrl,
        discountCode,
        defaultKeyword,
        shippingInfo,
        shortDescription: shortDesc,
      });
      toast('Product saved', 'success');
      setCreateOpen(false);
      void qc.invalidateQueries({ queryKey: ['products'] });
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const syncShopify = async () => {
    try {
      const res = await api.post<{ ok: boolean; synced: number; error?: string }>(
        '/api/shopify/sync-products'
      );
      toast(res.ok ? `Synced ${res.synced} Shopify product(s)` : res.error || 'Sync unavailable', res.ok ? 'success' : 'error');
      void qc.invalidateQueries({ queryKey: ['products'] });
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const items = productsQuery.data || [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[20px] font-semibold text-text">Product Library</h2>
          <p className="text-[13px] text-text2">
            Centralized Shopify products, pricing, FAQs, and default automation keywords.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={() => void syncShopify()}>
            <RefreshCw className="h-4 w-4" />
            Sync Shopify ({shopifyQuery.data?.shopDomain || 'vilena.store'})
          </Button>
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            Add Product
          </Button>
        </div>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<ShoppingBag className="h-5 w-5" />}
          title="No products added yet"
          description="Add the Vilena SkinLuxe Bikini Trimmer or sync from Shopify to reuse product links and FAQs across automations."
          action={
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              Add Product
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map((p) => (
            <Card key={String(p.id)} className="p-5 flex flex-col justify-between space-y-3">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="text-[15px] font-semibold text-text">{String(p.name)}</div>
                  {Boolean(p.default_keyword) && (
                    <Badge tone="accent">{String(p.default_keyword)}</Badge>
                  )}
                </div>
                {p.price !== null && p.price !== undefined && (
                  <div className="mt-1 text-[14px] font-medium text-accent tabular-nums">
                    {String(p.currency)} {String(p.price)}
                  </div>
                )}
                {Boolean(p.short_description) && (
                  <p className="mt-2 text-[12px] text-text2">{String(p.short_description)}</p>
                )}
                {Boolean(p.discount_code) && (
                  <div className="mt-2 text-[11px] text-muted">
                    Code: <span className="font-mono text-text">{String(p.discount_code)}</span>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between border-t border-border pt-3">
                <a
                  href={String(p.shopify_url)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline"
                >
                  Open Shopify Page <ExternalLink className="h-3 w-3" />
                </a>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    void api
                      .delete(`/api/products/${p.id}`)
                      .then(() => void qc.invalidateQueries({ queryKey: ['products'] }));
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal open={createOpen} onOpenChange={setCreateOpen} title="Add Product">
        <form onSubmit={createProduct} className="space-y-3">
          <div>
            <label className="mb-1 block text-[12px] text-text2">Product Name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[12px] text-text2">Price</label>
              <Input value={price} onChange={(e) => setPrice(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-[12px] text-text2">Currency</label>
              <Input value={currency} onChange={(e) => setCurrency(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[12px] text-text2">Shopify URL</label>
            <Input value={shopifyUrl} onChange={(e) => setShopifyUrl(e.target.value)} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[12px] text-text2">Default Keyword</label>
              <Input value={defaultKeyword} onChange={(e) => setDefaultKeyword(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-[12px] text-text2">Discount Code</label>
              <Input value={discountCode} onChange={(e) => setDiscountCode(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[12px] text-text2">Short Description</label>
            <Textarea rows={2} value={shortDesc} onChange={(e) => setShortDesc(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-[12px] text-text2">Shipping Info</label>
            <Input value={shippingInfo} onChange={(e) => setShippingInfo(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Save Product
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

export const LinksPage: React.FC = () => {
  const { resolvedAccountId, toast } = useApp();
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('SkinLuxe TRIM Link');
  const [destinationUrl, setDestinationUrl] = useState('https://vilena.store/products/skinluxe-bikini-trimmer');
  const [utmCampaign, setUtmCampaign] = useState('skinluxe_trim');

  const linksQuery = useQuery({
    queryKey: ['links'],
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/links'),
  });

  const createLink = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/links', {
        accountId: resolvedAccountId,
        name,
        destinationUrl,
        utmSource: 'instagram',
        utmMedium: 'dm',
        utmCampaign,
      });
      toast('Tracked link created', 'success');
      setCreateOpen(false);
      void qc.invalidateQueries({ queryKey: ['links'] });
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const items = linksQuery.data || [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[20px] font-semibold text-text">Tracked Product Links</h2>
          <p className="text-[13px] text-text2">
            Privacy-safe UTM tracking links with automatic preview-bot filtering and central destination editing.
          </p>
        </div>
        <Button variant="primary" onClick={() => setCreateOpen(true)}>
          <Plus className="h-4 w-4" />
          Create Tracking Link
        </Button>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<Link2 className="h-5 w-5" />}
          title="No tracked links yet"
          description="Create a tracked link to monitor unique human clicks and UTM attribution from Instagram DMs."
          action={
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              Create Tracking Link
            </Button>
          }
        />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-border bg-surface2/60 text-[11px] uppercase text-muted">
              <tr>
                <th className="p-3">Link Name</th>
                <th className="p-3">Short Tracking URL</th>
                <th className="p-3">Destination</th>
                <th className="p-3">Human Clicks</th>
                <th className="p-3">Unique Clicks</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((l) => {
                const trackUrl = `${window.location.origin}/r/${String(l.slug)}`;
                return (
                  <tr key={String(l.id)}>
                    <td className="p-3 font-medium text-text">{String(l.name)}</td>
                    <td className="p-3 font-mono text-[12px] text-accent">
                      /r/{String(l.slug)}
                    </td>
                    <td className="p-3 max-w-[240px] truncate text-[12px] text-text2">
                      {String(l.destination_url)}
                    </td>
                    <td className="p-3 tabular-nums font-semibold text-text">
                      {String(l.human_clicks || 0)}
                    </td>
                    <td className="p-3 tabular-nums font-semibold text-text">
                      {String(l.unique_clicks || 0)}
                    </td>
                    <td className="p-3 text-right">
                      <div className="inline-flex gap-1">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            void navigator.clipboard.writeText(trackUrl);
                            toast('Tracking URL copied', 'success');
                          }}
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => {
                            void api
                              .delete(`/api/links/${l.id}`)
                              .then(() => void qc.invalidateQueries({ queryKey: ['links'] }));
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}

      <Modal open={createOpen} onOpenChange={setCreateOpen} title="Create Tracking Link">
        <form onSubmit={createLink} className="space-y-3">
          <div>
            <label className="mb-1 block text-[12px] text-text2">Link Name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div>
            <label className="mb-1 block text-[12px] text-text2">Destination Shopify URL</label>
            <Input value={destinationUrl} onChange={(e) => setDestinationUrl(e.target.value)} required />
          </div>
          <div>
            <label className="mb-1 block text-[12px] text-text2">utm_campaign</label>
            <Input value={utmCampaign} onChange={(e) => setUtmCampaign(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Create Link
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

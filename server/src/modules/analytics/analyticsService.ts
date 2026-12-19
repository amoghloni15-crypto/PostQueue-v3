import { SqliteDatabase } from '../../db/sqliteCompat';
import { AccountService } from '../accounts/accountService';
import { getInstagramClient } from '../../integrations/instagramClient';

export class AnalyticsService {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly accounts: AccountService
  ) {}

  getOverview(
    accountId: number | 'all',
    range: { startDate?: string; endDate?: string; days?: number } = {}
  ): Record<string, unknown> {
    const days = range.days || 30;
    const endDate = range.endDate || new Date().toISOString().slice(0, 10);
    const startDate =
      range.startDate ||
      new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

    const accWhere = accountId === 'all' ? '' : 'AND account_id = @accountId';
    const rangeParams: Record<string, unknown> = {
      start: `${startDate}T00:00:00`,
      end: `${endDate}T23:59:59`,
    };
    const accParams: Record<string, unknown> =
      accountId !== 'all' ? { accountId } : {};
    const params: Record<string, unknown> = {
      ...rangeParams,
      ...accParams,
    };

    const pubStats = this.db
      .prepare(
        `SELECT
          SUM(CASE WHEN status = 'scheduled' THEN 1 ELSE 0 END) as scheduled,
          SUM(CASE WHEN status = 'posted' THEN 1 ELSE 0 END) as posted,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed,
          SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) as paused,
          SUM(CASE WHEN status = 'needs_review' THEN 1 ELSE 0 END) as needs_review,
          AVG(CASE WHEN status = 'posted' AND posted_at IS NOT NULL AND scheduled_at_utc IS NOT NULL
              THEN (julianday(posted_at) - julianday(scheduled_at_utc)) * 86400 ELSE NULL END) as avg_delay_sec
         FROM scheduled_posts
         WHERE created_at BETWEEN @start AND @end ${accWhere}`
      )
      .get(params) as Record<string, number | null>;

    const mediaRow = this.db
      .prepare(
        `SELECT COUNT(*) as total_videos
         FROM media_assets
         WHERE 1=1 ${accWhere}`
      )
      .get(accParams) as { total_videos: number };

    const insightsAgg = this.db
      .prepare(
        `SELECT
          COUNT(*) as media_count,
          SUM(views_count) as views,
          SUM(reach_count) as reach,
          SUM(likes_count) as likes,
          SUM(comments_count) as comments,
          SUM(shares_count) as shares,
          SUM(saves_count) as saves
         FROM published_media
         WHERE published_at BETWEEN @start AND @end ${accWhere}`
      )
      .get(params) as Record<string, number | null>;

    const autoStats = this.db
      .prepare(
        `SELECT
          COUNT(*) as trigger_events,
          COUNT(DISTINCT contact_id) as unique_triggering_users
         FROM automation_executions
         WHERE started_at BETWEEN @start AND @end ${accWhere}`
      )
      .get(params) as { trigger_events: number; unique_triggering_users: number };

    const actionStats = this.db
      .prepare(
        `SELECT
          SUM(CASE WHEN action_type = 'public_comment_reply' AND status = 'executed' THEN 1 ELSE 0 END) as public_replies_accepted,
          SUM(CASE WHEN action_type = 'private_reply' AND status = 'executed' THEN 1 ELSE 0 END) as opening_dms_accepted,
          SUM(CASE WHEN action_type = 'direct_message' AND status = 'executed' THEN 1 ELSE 0 END) as dms_sent,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed_actions,
          SUM(CASE WHEN status = 'suppressed' THEN 1 ELSE 0 END) as suppressed_actions
         FROM automation_actions
         WHERE created_at BETWEEN @start AND @end ${accWhere}`
      )
      .get(params) as Record<string, number | null>;

    const clickStats = this.db
      .prepare(
        `SELECT
          COUNT(*) as total_human_clicks,
          COUNT(DISTINCT ip_hash) as unique_clicks
         FROM link_clicks
         WHERE is_bot_suspected = 0 AND clicked_at BETWEEN @start AND @end ${accWhere}`
      )
      .get(params) as { total_human_clicks: number; unique_clicks: number };

    const optOuts = this.db
      .prepare(
        `SELECT COUNT(*) as n FROM contacts WHERE opted_out = 1 ${accWhere}`
      )
      .get(accParams) as { n: number };

    const handoffs = this.db
      .prepare(
        `SELECT COUNT(*) as n FROM conversations WHERE human_takeover = 1 ${accWhere}`
      )
      .get(accParams) as { n: number };

    const posted = pubStats.posted || 0;
    const failed = pubStats.failed || 0;
    const denom = posted + failed;
    const publishSuccessRate =
      denom > 0 ? { value: Number(((posted / denom) * 100).toFixed(1)), numerator: posted, denominator: denom } : null;

    const linksSent = (actionStats.dms_sent || 0) + (actionStats.opening_dms_accepted || 0);
    const clickRate =
      linksSent > 0
        ? {
            value: Number(((clickStats.unique_clicks / linksSent) * 100).toFixed(1)),
            numerator: clickStats.unique_clicks,
            denominator: linksSent,
          }
        : null;

    // Daily chart series
    const series = this.db
      .prepare(
        `SELECT substr(created_at, 1, 10) as day,
                SUM(CASE WHEN status = 'posted' THEN 1 ELSE 0 END) as posted,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed
         FROM scheduled_posts
         WHERE created_at BETWEEN @start AND @end ${accWhere}
         GROUP BY substr(created_at, 1, 10)
         ORDER BY day ASC`
      )
      .all(params) as Array<{ day: string; posted: number; failed: number }>;

    const clickSeries = this.db
      .prepare(
        `SELECT substr(clicked_at, 1, 10) as day, COUNT(*) as clicks
         FROM link_clicks
         WHERE is_bot_suspected = 0 AND clicked_at BETWEEN @start AND @end ${accWhere}
         GROUP BY substr(clicked_at, 1, 10)
         ORDER BY day ASC`
      )
      .all(params) as Array<{ day: string; clicks: number }>;

    const shopifyOrders = this.db
      .prepare(
        `SELECT COUNT(*) as orders_count, COALESCE(SUM(total_price), 0) as revenue
         FROM shopify_orders
         WHERE created_at BETWEEN @start AND @end`
      )
      .get({ start: `${startDate}T00:00:00`, end: `${endDate}T23:59:59` }) as {
      orders_count: number;
      revenue: number;
    };

    const funnel = [
      {
        stage: 'Content Views',
        count: insightsAgg.views ?? null,
        note: insightsAgg.views == null ? 'Unavailable until IG Insights syncs' : 'IG Views',
      },
      {
        stage: 'Trigger Events',
        count: autoStats.trigger_events,
        note: 'Matched comments/DMs/story replies',
      },
      {
        stage: 'Opening DMs Accepted',
        count: actionStats.opening_dms_accepted || 0,
        note: 'Private replies accepted by Meta API',
      },
      {
        stage: 'Follow-up DMs & Links Sent',
        count: actionStats.dms_sent || 0,
        note: 'Outbound messages within 24h window',
      },
      {
        stage: 'Unique Link Clicks',
        count: clickStats.unique_clicks,
        note: 'Bot previews excluded',
      },
      {
        stage: 'Attributed Orders',
        count: shopifyOrders.orders_count,
        note: 'Shopify orders with matching UTM attribution',
      },
    ];

    const campaigns = this.db
      .prepare(
        `SELECT a.id, a.name, a.status, a.trigger_type, a.stats_triggers, a.stats_sent, a.stats_clicks,
                acc.username as account_username
         FROM automations a
         JOIN instagram_accounts acc ON acc.id = a.account_id
         WHERE 1=1 ${accountId === 'all' ? '' : 'AND a.account_id = @accountId'}
         ORDER BY a.stats_clicks DESC, a.stats_triggers DESC
         LIMIT 25`
      )
      .all(accountId === 'all' ? {} : { accountId });

    const topContent = this.db
      .prepare(
        `SELECT pm.*, acc.username as account_username
         FROM published_media pm
         JOIN instagram_accounts acc ON acc.id = pm.account_id
         WHERE 1=1 ${accountId === 'all' ? '' : 'AND pm.account_id = @accountId'}
         ORDER BY COALESCE(pm.views_count, 0) DESC, pm.published_at DESC
         LIMIT 12`
      )
      .all(accountId === 'all' ? {} : { accountId });

    return {
      range: { startDate, endDate, days },
      publishing: {
        totalVideos: mediaRow.total_videos,
        scheduled: pubStats.scheduled || 0,
        posted,
        failed,
        paused: pubStats.paused || 0,
        needsReview: pubStats.needs_review || 0,
        avgDelaySeconds:
          pubStats.avg_delay_sec !== null && pubStats.avg_delay_sec !== undefined
            ? Math.round(pubStats.avg_delay_sec)
            : null,
        successRate: publishSuccessRate,
      },
      engagement: {
        trackedMediaCount: insightsAgg.media_count || 0,
        views: insightsAgg.views ?? null,
        reach: insightsAgg.reach ?? null,
        likes: insightsAgg.likes ?? null,
        comments: insightsAgg.comments ?? null,
        shares: insightsAgg.shares ?? null,
        saves: insightsAgg.saves ?? null,
      },
      automation: {
        triggerEvents: autoStats.trigger_events,
        uniqueTriggeringUsers: autoStats.unique_triggering_users,
        publicRepliesAccepted: actionStats.public_replies_accepted || 0,
        openingDmsAccepted: actionStats.opening_dms_accepted || 0,
        dmsSent: actionStats.dms_sent || 0,
        failedActions: actionStats.failed_actions || 0,
        suppressedActions: actionStats.suppressed_actions || 0,
        uniqueLinkClicks: clickStats.unique_clicks,
        totalLinkClicks: clickStats.total_human_clicks,
        clickThroughRate: clickRate,
        optOuts: optOuts.n,
        humanHandoffs: handoffs.n,
      },
      shopify: shopifyOrders,
      funnel,
      series,
      clickSeries,
      campaigns,
      topContent,
    };
  }

  async syncInsightsForAccount(accountId: number): Promise<{ synced: number }> {
    const token = this.accounts.getDecryptedToken(accountId);
    if (!token) return { synced: 0 };
    const ig = getInstagramClient();

    const rows = this.db
      .prepare(
        `SELECT id, ig_media_id FROM published_media
         WHERE account_id = ?
         ORDER BY published_at DESC LIMIT 30`
      )
      .all(accountId) as Array<{ id: number; ig_media_id: string }>;

    let synced = 0;
    for (const r of rows) {
      const ins = await ig.getMediaInsights(r.ig_media_id, token);
      if (ins.ok) {
        this.db
          .prepare(
            `UPDATE published_media
             SET views_count = ?, reach_count = ?, likes_count = ?,
                 comments_count = ?, shares_count = ?, saves_count = ?,
                 insights_synced_at = datetime('now')
             WHERE id = ?`
          )
          .run(
            ins.views ?? null,
            ins.reach ?? null,
            ins.likes ?? null,
            ins.comments ?? null,
            ins.shares ?? null,
            ins.saved ?? null,
            r.id
          );
        synced++;
      }
    }
    return { synced };
  }
}

# Database Schema & Migration Design — PostQueue V3

**Database Engine:** SQLite (`better-sqlite3`, WAL mode, `foreign_keys = ON`, `busy_timeout = 5000`)  
**Backward Compatibility:** Seamlessly upgrades existing PostQueue v1/v2 `postqueue.db` files (`profiles`, `queue`, `folders`, `folder_videos`, `logs`, `settings`) after a verified `db.backup()` snapshot.

---

## 1. Core Identity, Auth & Accounts

| Table | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `users` | `id PK`, `username UNIQUE`, `email`, `password_hash`, `totp_secret_enc`, `totp_enabled`, `role`, `created_at`, `updated_at` | Application authentication (separate from Instagram OAuth) |
| `workspaces` | `id PK`, `name`, `default_timezone DEFAULT 'Asia/Kolkata'`, `created_at` | Top-level workspace settings |
| `workspace_members` | `id PK`, `workspace_id FK`, `user_id FK`, `role`, `UNIQUE(workspace_id, user_id)` | Workspace membership & permissions |
| `instagram_accounts` | `id PK`, `workspace_id FK`, `name`, `username`, `ig_user_id UNIQUE`, `ig_graph_id`, `account_type`, `avatar_url`, `timezone DEFAULT 'Asia/Kolkata'`, `connection_status`, `publishing_paused`, `automations_paused`, `is_active`, `daily_publish_limit`, `last_synced_at`, `webhook_subscribed`, `webhook_fields_json`, `created_at`, `updated_at` | Multi-account registry (replaces & extends v2 `profiles`, keeping existing IDs!) |
| `account_credentials` | `id PK`, `account_id FK UNIQUE`, `access_token_enc`, `token_iv`, `token_tag`, `token_type`, `created_at`, `expires_at`, `last_refreshed_at`, `refresh_attempts`, `last_refresh_error`, `auth_method` | Encrypted AES-256-GCM OAuth tokens & refresh lifecycle state |
| `oauth_sessions` | `id PK`, `state UNIQUE`, `code_verifier`, `workspace_id FK`, `reconnect_account_id`, `redirect_uri`, `scopes`, `expires_at`, `used_at`, `created_at` | Single-use OAuth state & PKCE verification |
| `account_permissions` | `id PK`, `account_id FK`, `scope`, `granted`, `checked_at`, `UNIQUE(account_id, scope)` | Tracks granted Meta scopes per connected account |

---

## 2. Media, Products & Captions

| Table | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `media_folders` | `id PK`, `account_id FK`, `parent_id FK`, `name`, `color`, `product_id FK`, `default_automation_id FK`, `created_at`, `UNIQUE(account_id, name)` | Hierarchical/scoped folders (migrated from v2 `folders`) |
| `media_assets` | `id PK`, `account_id FK`, `folder_id FK`, `product_id FK`, `name`, `cloudinary_url`, `cloudinary_public_id`, `thumbnail_url`, `file_size`, `duration_sec`, `width`, `height`, `content_hash`, `is_favorite`, `tags_json`, `notes`, `usage_count`, `last_used_at`, `created_at`, `updated_at` | Rich media library (migrated from v2 `folder_videos` + `queue` uploads) |
| `media_usage` | `id PK`, `media_id FK`, `account_id FK`, `scheduled_post_id FK`, `ig_media_id`, `used_at`, `outcome` | Persistent cross-schedule & cross-block usage history |
| `products` | `id PK`, `workspace_id FK`, `account_id FK`, `folder_id FK`, `shopify_product_id`, `name`, `description`, `short_description`, `image_url`, `price`, `currency`, `shopify_url`, `sizes_json`, `colors_json`, `shipping_info`, `faq_json`, `discount_code`, `default_keyword`, `default_automation_id FK`, `created_at`, `updated_at` | Centralized Product Library (e.g., Vilena SkinLuxe Trimmer) |
| `product_links` | `id PK`, `workspace_id FK`, `product_id FK`, `account_id FK`, `automation_id FK`, `slug UNIQUE`, `name`, `destination_url`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `expires_at`, `is_active`, `created_at`, `updated_at` | Trackable product & campaign links (`/r/:slug`) |
| `caption_pools` | `id PK`, `account_id FK`, `product_id FK`, `automation_id FK`, `name`, `folder_name`, `rotation_mode`, `created_at`, `updated_at` | Named caption collections |
| `captions` | `id PK`, `pool_id FK`, `account_id FK`, `body`, `hashtags`, `is_favorite`, `usage_count`, `last_used_at`, `created_at` | Individual captions with usage tracking & template variable support |

---

## 3. Scheduling & Publishing

| Table | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `schedule_templates` | `id PK`, `account_id FK`, `name`, `timezone`, `config_json`, `created_at`, `updated_at` | Reusable Smart Schedule presets (e.g., 5:30 AM + 10:30 PM 30-day block) |
| `schedule_batches` | `id PK`, `account_id FK`, `idempotency_key UNIQUE`, `template_id FK`, `automation_id FK`, `selection_mode`, `cooldown_days`, `total_requested`, `total_created`, `status`, `summary_json`, `created_at` | Transactional batch tracking, undo, & duplicate-submission guard |
| `scheduled_posts` | `id PK`, `account_id FK`, `batch_id FK`, `media_id FK`, `automation_id FK`, `product_id FK`, `name`, `file_size`, `cloudinary_url`, `caption`, `hashtags`, `scheduled_date`, `scheduled_time`, `timezone`, `scheduled_at_utc`, `post_type`, `status`, `retry_count`, `retry_after_utc`, `publishing_started_at`, `ig_container_id`, `ig_post_id`, `ig_permalink`, `error`, `failure_type`, `lease_owner`, `lease_expires_at`, `posted_at`, `created_at`, `updated_at` | Replaces/extends v2 `queue` with UTC timestamps, atomic leasing, & automation attachment |
| `publishing_attempts` | `id PK`, `scheduled_post_id FK`, `account_id FK`, `attempt_no`, `ig_container_id`, `started_at`, `finished_at`, `status`, `error_code`, `error_message`, `raw_response_json` | Immutable attempt audit & container reconciliation log |
| `published_media` | `id PK`, `account_id FK`, `scheduled_post_id FK`, `media_asset_id FK`, `ig_media_id UNIQUE`, `permalink`, `media_type`, `caption`, `published_at`, `views_count`, `reach_count`, `likes_count`, `comments_count`, `shares_count`, `saves_count`, `insights_synced_at` | Published Instagram Reels/posts & Insights cache |

---

## 4. Manychat-Style Automation Engine

| Table | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `automations` | `id PK`, `account_id FK`, `product_id FK`, `name`, `description`, `trigger_type`, `status`, `priority`, `active_version_id`, `draft_graph_json`, `stats_triggers`, `stats_sent`, `stats_clicks`, `last_executed_at`, `created_at`, `updated_at` | Automation definitions (`draft`, `active`, `paused`, `archived`, `requires_attention`) |
| `automation_versions` | `id PK`, `automation_id FK`, `version_number`, `graph_json`, `triggers_json`, `is_published`, `created_at`, `UNIQUE(automation_id, version_number)` | Immutable published snapshots so edits don't break live sessions |
| `automation_triggers` | `id PK`, `automation_id FK`, `version_id FK`, `account_id FK`, `trigger_type`, `target_scope`, `keywords_json`, `match_mode`, `excluded_keywords_json`, `case_sensitive`, `normalize_punctuation`, `priority` | Indexed trigger match rules |
| `automation_nodes` | `id PK`, `version_id FK`, `node_key`, `node_type`, `category`, `label`, `position_x`, `position_y`, `config_json` | Visual flow nodes |
| `automation_edges` | `id PK`, `version_id FK`, `edge_key`, `source_node_key`, `target_node_key`, `source_handle`, `condition_label` | Visual flow transitions |
| `automation_media_assignments` | `id PK`, `automation_id FK`, `account_id FK`, `ig_media_id`, `scheduled_post_id FK`, `source`, `created_at`, `UNIQUE(automation_id, ig_media_id)` | Binds automations to specific Reels or published schedules |
| `automation_sessions` | `id PK`, `automation_id FK`, `version_id FK`, `account_id FK`, `contact_id FK`, `conversation_id FK`, `current_node_key`, `status`, `trigger_event_id`, `trigger_comment_id`, `trigger_ig_media_id`, `context_json`, `wait_until_utc`, `timeout_at_utc`, `started_at`, `updated_at`, `completed_at` | Persistent flow execution cursor surviving server restarts |
| `automation_executions` | `id PK`, `session_id FK`, `automation_id FK`, `account_id FK`, `contact_id FK`, `trigger_type`, `status`, `error`, `started_at`, `finished_at` | Per-run summary & analytics |
| `automation_actions` | `id PK`, `execution_id FK`, `session_id FK`, `account_id FK`, `contact_id FK`, `node_key`, `action_type`, `idempotency_key UNIQUE`, `eligibility_result`, `status`, `external_message_id`, `payload_json`, `response_json`, `error`, `created_at` | Deduplicated outbound actions & audit trail |

---

## 5. Webhooks, Inbox, CRM & Tracking

| Table | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `webhook_events` | `id PK`, `event_key UNIQUE`, `provider`, `account_id FK`, `ig_user_id`, `field`, `payload_json`, `status`, `attempts`, `error`, `received_at`, `processed_at` | Raw Meta/Shopify webhook log, deduplication, & DLQ/replay |
| `contacts` | `id PK`, `account_id FK`, `ig_scoped_user_id`, `username`, `display_name`, `avatar_url`, `first_interaction_at`, `last_interaction_at`, `source_ig_media_id`, `source_campaign_id`, `source_keyword`, `conversation_status`, `messaging_window_expires_at`, `opted_out`, `opted_out_at`, `automation_paused`, `notes`, `created_at`, `updated_at`, `UNIQUE(account_id, ig_scoped_user_id)` | Strictly account-scoped Instagram CRM |
| `contact_tags` | `id PK`, `account_id FK`, `contact_id FK`, `tag`, `created_at`, `UNIQUE(contact_id, tag)` | Contact segmentation tags |
| `custom_fields` | `id PK`, `account_id FK`, `key`, `label`, `field_type`, `UNIQUE(account_id, key)` | Custom CRM field definitions |
| `contact_custom_values` | `id PK`, `contact_id FK`, `field_id FK`, `value`, `updated_at`, `UNIQUE(contact_id, field_id)` | Per-contact custom attributes |
| `contact_consents` | `id PK`, `contact_id FK`, `account_id FK`, `consent_type`, `granted`, `source`, `recorded_at` | Opt-in & STOP opt-out audit trail |
| `conversations` | `id PK`, `account_id FK`, `contact_id FK UNIQUE`, `status`, `unread_count`, `assigned_to_user_id FK`, `human_takeover`, `automation_paused`, `last_message_preview`, `last_message_at`, `window_expires_at`, `updated_at` | Unified 3-column inbox threads |
| `messages` | `id PK`, `conversation_id FK`, `account_id FK`, `contact_id FK`, `direction`, `sender_type`, `message_type`, `body`, `attachments_json`, `external_id`, `idempotency_key UNIQUE`, `status`, `metadata_json`, `sent_at`, `created_at` | Full DM & private-reply message history |
| `message_templates` | `id PK`, `account_id FK`, `name`, `category`, `body`, `quick_replies_json`, `buttons_json`, `created_at`, `updated_at` | Saved responses & reusable DM templates |
| `link_clicks` | `id PK`, `link_id FK`, `product_id FK`, `account_id FK`, `automation_id FK`, `is_bot_suspected`, `referrer`, `user_agent_hash`, `ip_hash`, `clicked_at` | Privacy-safe click analytics (never exposes customer IDs in tracking URLs) |
| `shopify_orders` | `id PK`, `workspace_id FK`, `shopify_order_id UNIQUE`, `order_number`, `total_price`, `currency`, `utm_campaign`, `utm_content`, `attributed_link_id FK`, `attributed_automation_id FK`, `created_at` | Optional Shopify order attribution |

---

## 6. Operations, Jobs, Notifications & Audits

| Table | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `analytics_snapshots` | `id PK`, `account_id FK`, `snapshot_date`, `metrics_json`, `created_at`, `UNIQUE(account_id, snapshot_date)` | Daily rolled-up metrics |
| `notifications` | `id PK`, `workspace_id FK`, `account_id FK`, `category`, `severity`, `title`, `body`, `group_key`, `is_read`, `action_url`, `created_at` | Grouped in-app notification center |
| `background_jobs` | `id PK`, `job_type`, `account_id FK`, `payload_json`, `status`, `run_at_utc`, `attempts`, `max_attempts`, `lease_owner`, `lease_expires_at`, `last_error`, `idempotency_key UNIQUE`, `created_at`, `updated_at` | Durable job queue for delays, webhook processing, token refresh, insights sync |
| `audit_logs` | `id PK`, `user_id FK`, `account_id FK`, `action`, `resource_type`, `resource_id`, `details_json`, `ip_address`, `created_at` | Security & admin audit log (redacted) |
| `activity_logs` | `id PK`, `level`, `message`, `item_id`, `meta`, `account_id`, `created_at` | Operational logs (migrated from v2 `logs`) |
| `application_settings` | `key PK`, `value` | Global settings (migrated from v2 `settings`) |

---

## 7. Migration Strategy from PostQueue v2

1. Detect existing v1/v2 schema (`profiles`, `queue`, `folders`, `folder_videos`, `logs`, `settings`).
2. **Pre-migration verified backup**: `await db.backup(premigrationBackupPath)` + read-only verification query (`COUNT(*)` across existing tables). Abort immediately on backup failure.
3. **Record pre-migration counts** (`profiles`, `queue`, `folders`, `folder_videos`, `logs`).
4. **Atomic SQLite transaction**:
   - Create V3 tables.
   - Copy `profiles` → `instagram_accounts` + `account_credentials` preserving exact `id` values and encrypted tokens (`access_token_enc`, `token_iv`, `token_tag`).
   - Copy `folders` → `media_folders`, `folder_videos` → `media_assets`.
   - Copy `queue` → `scheduled_posts` with proper UTC `scheduled_at_utc` computed via `luxon` from `(date, time, timezone)`.
   - Copy `settings` → `application_settings` + seed `users` from `admin_username` / `admin_password_hash` and `caption_pools` / `captions` from `caption_pool_{profileId}`.
   - Copy `logs` → `activity_logs`.
5. **Post-migration verification**: Assert row counts match, tokens decrypt without error (never logged), and timestamps match expected IST→UTC conversions. Retain original v2 tables untouched as read-only archive or in verified pre-migration backup for 1-step rollback.

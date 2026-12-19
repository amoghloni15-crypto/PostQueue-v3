export const V3_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version     TEXT PRIMARY KEY,
  applied_at  TEXT NOT NULL DEFAULT (datetime('now')),
  notes       TEXT
);

CREATE TABLE IF NOT EXISTS application_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  username        TEXT NOT NULL UNIQUE,
  email           TEXT,
  password_hash   TEXT NOT NULL,
  totp_secret_enc TEXT,
  totp_iv         TEXT,
  totp_tag        TEXT,
  totp_enabled    INTEGER NOT NULL DEFAULT 0,
  role            TEXT NOT NULL DEFAULT 'owner',
  last_login_at   TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS workspaces (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL,
  default_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS workspace_members (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL DEFAULT 'owner',
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(workspace_id, user_id)
);

CREATE TABLE IF NOT EXISTS instagram_accounts (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id         INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL,
  username             TEXT NOT NULL,
  ig_user_id           TEXT NOT NULL,
  ig_graph_id          TEXT,
  account_type         TEXT NOT NULL DEFAULT 'BUSINESS',
  avatar_url           TEXT,
  timezone             TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  connection_status    TEXT NOT NULL DEFAULT 'connected'
                       CHECK(connection_status IN ('connected','needs_reconnect','expired','revoked','disconnected','placeholder')),
  publishing_paused    INTEGER NOT NULL DEFAULT 0,
  automations_paused   INTEGER NOT NULL DEFAULT 0,
  is_active            INTEGER NOT NULL DEFAULT 1,
  daily_publish_limit  INTEGER NOT NULL DEFAULT 25,
  webhook_subscribed   INTEGER NOT NULL DEFAULT 0,
  webhook_fields_json  TEXT NOT NULL DEFAULT '[]',
  last_synced_at       TEXT,
  last_error           TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ig_accounts_workspace ON instagram_accounts(workspace_id);
CREATE INDEX IF NOT EXISTS idx_ig_accounts_ig_user_id ON instagram_accounts(ig_user_id);

CREATE TABLE IF NOT EXISTS account_credentials (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id         INTEGER NOT NULL UNIQUE REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  access_token_enc   TEXT NOT NULL,
  token_iv           TEXT NOT NULL,
  token_tag          TEXT NOT NULL,
  token_type         TEXT NOT NULL DEFAULT 'bearer',
  auth_method        TEXT NOT NULL DEFAULT 'instagram_login',
  token_created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at         TEXT,
  last_refreshed_at  TEXT,
  refresh_attempts   INTEGER NOT NULL DEFAULT 0,
  last_refresh_error TEXT,
  updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS oauth_sessions (
  id                   TEXT PRIMARY KEY,
  state                TEXT NOT NULL UNIQUE,
  code_verifier        TEXT NOT NULL,
  workspace_id         INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
  reconnect_account_id INTEGER REFERENCES instagram_accounts(id) ON DELETE SET NULL,
  redirect_uri         TEXT NOT NULL,
  scopes               TEXT NOT NULL,
  expires_at           TEXT NOT NULL,
  used_at              TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_oauth_state ON oauth_sessions(state);

CREATE TABLE IF NOT EXISTS account_permissions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  scope      TEXT NOT NULL,
  granted    INTEGER NOT NULL DEFAULT 1,
  checked_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(account_id, scope)
);

CREATE TABLE IF NOT EXISTS products (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id          INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
  account_id            INTEGER REFERENCES instagram_accounts(id) ON DELETE SET NULL,
  shopify_product_id    TEXT,
  name                  TEXT NOT NULL,
  description           TEXT NOT NULL DEFAULT '',
  short_description     TEXT NOT NULL DEFAULT '',
  image_url             TEXT,
  price                 REAL,
  currency              TEXT NOT NULL DEFAULT 'USD',
  shopify_url           TEXT NOT NULL,
  sizes_json            TEXT NOT NULL DEFAULT '[]',
  colors_json           TEXT NOT NULL DEFAULT '[]',
  shipping_info         TEXT NOT NULL DEFAULT '',
  faq_json              TEXT NOT NULL DEFAULT '[]',
  discount_code         TEXT NOT NULL DEFAULT '',
  default_keyword       TEXT NOT NULL DEFAULT '',
  default_automation_id INTEGER,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_products_account ON products(account_id);

CREATE TABLE IF NOT EXISTS media_folders (
  id                    TEXT PRIMARY KEY,
  account_id            INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  parent_id             TEXT REFERENCES media_folders(id) ON DELETE SET NULL,
  name                  TEXT NOT NULL,
  color                 TEXT NOT NULL DEFAULT '#174C3C',
  product_id            INTEGER REFERENCES products(id) ON DELETE SET NULL,
  default_automation_id INTEGER,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(account_id, name)
);

CREATE INDEX IF NOT EXISTS idx_media_folders_account ON media_folders(account_id);

CREATE TABLE IF NOT EXISTS media_assets (
  id                   TEXT PRIMARY KEY,
  account_id           INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  folder_id            TEXT REFERENCES media_folders(id) ON DELETE SET NULL,
  product_id           INTEGER REFERENCES products(id) ON DELETE SET NULL,
  name                 TEXT NOT NULL,
  cloudinary_url       TEXT NOT NULL,
  cloudinary_public_id TEXT,
  thumbnail_url        TEXT,
  file_size            INTEGER,
  duration_sec         REAL,
  width                INTEGER,
  height               INTEGER,
  content_hash         TEXT,
  is_favorite          INTEGER NOT NULL DEFAULT 0,
  tags_json            TEXT NOT NULL DEFAULT '[]',
  notes                TEXT NOT NULL DEFAULT '',
  usage_count          INTEGER NOT NULL DEFAULT 0,
  last_used_at         TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_media_assets_account ON media_assets(account_id);
CREATE INDEX IF NOT EXISTS idx_media_assets_folder  ON media_assets(folder_id);
CREATE INDEX IF NOT EXISTS idx_media_assets_hash    ON media_assets(account_id, content_hash);

CREATE TABLE IF NOT EXISTS media_usage (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  media_id          TEXT NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
  account_id        INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  scheduled_post_id TEXT,
  ig_media_id       TEXT,
  outcome           TEXT NOT NULL DEFAULT 'scheduled'
                    CHECK(outcome IN ('scheduled','published','failed','cancelled')),
  used_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_media_usage_media   ON media_usage(media_id);
CREATE INDEX IF NOT EXISTS idx_media_usage_account ON media_usage(account_id, used_at);

CREATE TABLE IF NOT EXISTS automations (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id        INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  product_id        INTEGER REFERENCES products(id) ON DELETE SET NULL,
  name              TEXT NOT NULL,
  description       TEXT NOT NULL DEFAULT '',
  trigger_type      TEXT NOT NULL DEFAULT 'comment'
                    CHECK(trigger_type IN ('comment','dm','story_reply','story_mention','live_comment','referral','blank')),
  status            TEXT NOT NULL DEFAULT 'draft'
                    CHECK(status IN ('draft','active','paused','archived','requires_attention')),
  priority          INTEGER NOT NULL DEFAULT 100,
  active_version_id INTEGER,
  draft_graph_json  TEXT NOT NULL DEFAULT '{}',
  stats_triggers    INTEGER NOT NULL DEFAULT 0,
  stats_sent        INTEGER NOT NULL DEFAULT 0,
  stats_clicks      INTEGER NOT NULL DEFAULT 0,
  last_executed_at  TEXT,
  last_error        TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_automations_account_status ON automations(account_id, status);

CREATE TABLE IF NOT EXISTS automation_versions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  automation_id  INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  graph_json     TEXT NOT NULL,
  triggers_json  TEXT NOT NULL DEFAULT '[]',
  is_published   INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(automation_id, version_number)
);

CREATE TABLE IF NOT EXISTS automation_triggers (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  automation_id          INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  version_id             INTEGER NOT NULL REFERENCES automation_versions(id) ON DELETE CASCADE,
  account_id             INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  trigger_type           TEXT NOT NULL,
  target_scope           TEXT NOT NULL DEFAULT 'all_posts'
                         CHECK(target_scope IN ('all_posts','all_reels','specific_posts','next_post','future_posts','schedule_batch','product','campaign','live')),
  target_media_ids_json  TEXT NOT NULL DEFAULT '[]',
  keywords_json          TEXT NOT NULL DEFAULT '[]',
  match_mode             TEXT NOT NULL DEFAULT 'contains'
                         CHECK(match_mode IN ('exact','contains','whole_word','starts_with','ends_with','all_keywords','any_comment')),
  excluded_keywords_json TEXT NOT NULL DEFAULT '[]',
  case_sensitive         INTEGER NOT NULL DEFAULT 0,
  normalize_punctuation  INTEGER NOT NULL DEFAULT 1,
  priority               INTEGER NOT NULL DEFAULT 100
);

CREATE INDEX IF NOT EXISTS idx_auto_triggers_lookup ON automation_triggers(account_id, trigger_type);

CREATE TABLE IF NOT EXISTS automation_nodes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id  INTEGER NOT NULL REFERENCES automation_versions(id) ON DELETE CASCADE,
  node_key    TEXT NOT NULL,
  node_type   TEXT NOT NULL,
  category    TEXT NOT NULL,
  label       TEXT NOT NULL DEFAULT '',
  position_x  REAL NOT NULL DEFAULT 0,
  position_y  REAL NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE(version_id, node_key)
);

CREATE TABLE IF NOT EXISTS automation_edges (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id      INTEGER NOT NULL REFERENCES automation_versions(id) ON DELETE CASCADE,
  edge_key        TEXT NOT NULL,
  source_node_key TEXT NOT NULL,
  target_node_key TEXT NOT NULL,
  source_handle   TEXT NOT NULL DEFAULT 'default',
  condition_label TEXT NOT NULL DEFAULT '',
  UNIQUE(version_id, edge_key)
);

CREATE TABLE IF NOT EXISTS product_links (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id    INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
  product_id      INTEGER REFERENCES products(id) ON DELETE SET NULL,
  account_id      INTEGER REFERENCES instagram_accounts(id) ON DELETE SET NULL,
  automation_id   INTEGER REFERENCES automations(id) ON DELETE SET NULL,
  slug            TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  destination_url TEXT NOT NULL,
  utm_source      TEXT NOT NULL DEFAULT 'instagram',
  utm_medium      TEXT NOT NULL DEFAULT 'dm',
  utm_campaign    TEXT NOT NULL DEFAULT '',
  utm_content     TEXT NOT NULL DEFAULT '',
  expires_at      TEXT,
  is_active       INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_product_links_slug ON product_links(slug);

CREATE TABLE IF NOT EXISTS caption_pools (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id    INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  product_id    INTEGER REFERENCES products(id) ON DELETE SET NULL,
  automation_id INTEGER REFERENCES automations(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  folder_name   TEXT NOT NULL DEFAULT 'General',
  rotation_mode TEXT NOT NULL DEFAULT 'sequential'
                CHECK(rotation_mode IN ('sequential','random','avoid_recent')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS captions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  pool_id      INTEGER NOT NULL REFERENCES caption_pools(id) ON DELETE CASCADE,
  account_id   INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  body         TEXT NOT NULL,
  hashtags     TEXT NOT NULL DEFAULT '',
  is_favorite  INTEGER NOT NULL DEFAULT 0,
  usage_count  INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_captions_pool ON captions(pool_id);

CREATE TABLE IF NOT EXISTS schedule_templates (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id  INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  timezone    TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  config_json TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS schedule_batches (
  id              TEXT PRIMARY KEY,
  account_id      INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  idempotency_key TEXT UNIQUE,
  template_id     INTEGER REFERENCES schedule_templates(id) ON DELETE SET NULL,
  automation_id   INTEGER REFERENCES automations(id) ON DELETE SET NULL,
  selection_mode  TEXT NOT NULL DEFAULT 'once_before_repeat',
  cooldown_days   INTEGER NOT NULL DEFAULT 0,
  total_requested INTEGER NOT NULL,
  total_created   INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','cancelled')),
  summary_json    TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS scheduled_posts (
  id                    TEXT PRIMARY KEY,
  account_id            INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  batch_id              TEXT REFERENCES schedule_batches(id) ON DELETE SET NULL,
  media_id              TEXT REFERENCES media_assets(id) ON DELETE SET NULL,
  automation_id         INTEGER REFERENCES automations(id) ON DELETE SET NULL,
  product_id            INTEGER REFERENCES products(id) ON DELETE SET NULL,
  name                  TEXT NOT NULL,
  file_size             INTEGER,
  cloudinary_url        TEXT,
  caption               TEXT NOT NULL DEFAULT '',
  hashtags              TEXT NOT NULL DEFAULT '',
  scheduled_date        TEXT,
  scheduled_time        TEXT NOT NULL DEFAULT '09:00',
  timezone              TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  scheduled_at_utc      TEXT,
  post_type             TEXT NOT NULL DEFAULT 'reel' CHECK(post_type IN ('reel','feed')),
  status                TEXT NOT NULL DEFAULT 'pending'
                        CHECK(status IN ('uploading','pending','scheduled','publishing','posted','failed','paused','skipped','needs_review')),
  retry_count           INTEGER NOT NULL DEFAULT 0,
  retry_after_utc       TEXT,
  publishing_started_at TEXT,
  ig_container_id       TEXT,
  ig_post_id            TEXT,
  ig_permalink          TEXT,
  error                 TEXT,
  failure_type          TEXT CHECK(failure_type IN ('auth','rate_limit','transient','permanent','uncertain',NULL)),
  lease_owner           TEXT,
  lease_expires_at      TEXT,
  posted_at             TEXT,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sp_due        ON scheduled_posts(status, scheduled_at_utc, retry_after_utc);
CREATE INDEX IF NOT EXISTS idx_sp_account    ON scheduled_posts(account_id, status);
CREATE INDEX IF NOT EXISTS idx_sp_batch      ON scheduled_posts(batch_id);
CREATE INDEX IF NOT EXISTS idx_sp_media      ON scheduled_posts(media_id);

CREATE TABLE IF NOT EXISTS publishing_attempts (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  scheduled_post_id TEXT NOT NULL REFERENCES scheduled_posts(id) ON DELETE CASCADE,
  account_id        INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  attempt_no        INTEGER NOT NULL,
  ig_container_id   TEXT,
  started_at        TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at       TEXT,
  status            TEXT NOT NULL,
  error_code        TEXT,
  error_message     TEXT,
  raw_response_json TEXT
);

CREATE TABLE IF NOT EXISTS published_media (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id         INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  scheduled_post_id  TEXT REFERENCES scheduled_posts(id) ON DELETE SET NULL,
  media_asset_id     TEXT REFERENCES media_assets(id) ON DELETE SET NULL,
  ig_media_id        TEXT NOT NULL,
  permalink          TEXT,
  media_type         TEXT NOT NULL DEFAULT 'REELS',
  caption            TEXT NOT NULL DEFAULT '',
  published_at       TEXT NOT NULL DEFAULT (datetime('now')),
  views_count        INTEGER,
  reach_count        INTEGER,
  likes_count        INTEGER,
  comments_count     INTEGER,
  shares_count       INTEGER,
  saves_count        INTEGER,
  insights_synced_at TEXT,
  UNIQUE(account_id, ig_media_id)
);

CREATE TABLE IF NOT EXISTS automation_media_assignments (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  automation_id     INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  account_id        INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  ig_media_id       TEXT NOT NULL,
  scheduled_post_id TEXT REFERENCES scheduled_posts(id) ON DELETE SET NULL,
  source            TEXT NOT NULL DEFAULT 'manual',
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(automation_id, ig_media_id)
);

CREATE INDEX IF NOT EXISTS idx_ama_media ON automation_media_assignments(account_id, ig_media_id);

CREATE TABLE IF NOT EXISTS contacts (
  id                           INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id                   INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  ig_scoped_user_id            TEXT NOT NULL,
  username                     TEXT,
  display_name                 TEXT,
  avatar_url                   TEXT,
  first_interaction_at         TEXT NOT NULL DEFAULT (datetime('now')),
  last_interaction_at          TEXT NOT NULL DEFAULT (datetime('now')),
  source_ig_media_id           TEXT,
  source_campaign_id           INTEGER REFERENCES automations(id) ON DELETE SET NULL,
  source_keyword               TEXT,
  conversation_status          TEXT NOT NULL DEFAULT 'open' CHECK(conversation_status IN ('open','pending','resolved')),
  messaging_window_expires_at  TEXT,
  opted_out                    INTEGER NOT NULL DEFAULT 0,
  opted_out_at                 TEXT,
  automation_paused            INTEGER NOT NULL DEFAULT 0,
  notes                        TEXT NOT NULL DEFAULT '',
  created_at                   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at                   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(account_id, ig_scoped_user_id)
);

CREATE INDEX IF NOT EXISTS idx_contacts_account ON contacts(account_id, last_interaction_at);

CREATE TABLE IF NOT EXISTS contact_tags (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  tag        TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(contact_id, tag)
);

CREATE TABLE IF NOT EXISTS custom_fields (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  label      TEXT NOT NULL,
  field_type TEXT NOT NULL DEFAULT 'text',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(account_id, key)
);

CREATE TABLE IF NOT EXISTS contact_custom_values (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  field_id   INTEGER NOT NULL REFERENCES custom_fields(id) ON DELETE CASCADE,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(contact_id, field_id)
);

CREATE TABLE IF NOT EXISTS contact_consents (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id   INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  account_id   INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  consent_type TEXT NOT NULL,
  granted      INTEGER NOT NULL,
  source       TEXT NOT NULL,
  recorded_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS conversations (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id           INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  contact_id           INTEGER NOT NULL UNIQUE REFERENCES contacts(id) ON DELETE CASCADE,
  status               TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','pending','resolved')),
  unread_count         INTEGER NOT NULL DEFAULT 0,
  assigned_to_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  human_takeover       INTEGER NOT NULL DEFAULT 0,
  automation_paused    INTEGER NOT NULL DEFAULT 0,
  last_message_preview TEXT NOT NULL DEFAULT '',
  last_message_at      TEXT NOT NULL DEFAULT (datetime('now')),
  window_expires_at    TEXT,
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_conversations_account ON conversations(account_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id  INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  account_id       INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  contact_id       INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  direction        TEXT NOT NULL CHECK(direction IN ('inbound','outbound')),
  sender_type      TEXT NOT NULL CHECK(sender_type IN ('customer','automation','human','system')),
  message_type     TEXT NOT NULL DEFAULT 'text',
  body             TEXT NOT NULL DEFAULT '',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  external_id      TEXT,
  idempotency_key  TEXT UNIQUE,
  status           TEXT NOT NULL DEFAULT 'accepted' CHECK(status IN ('pending','accepted','failed','suppressed','uncertain')),
  metadata_json    TEXT NOT NULL DEFAULT '{}',
  sent_at          TEXT NOT NULL DEFAULT (datetime('now')),
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS message_templates (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id         INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  category           TEXT NOT NULL DEFAULT 'general',
  body               TEXT NOT NULL,
  quick_replies_json TEXT NOT NULL DEFAULT '[]',
  buttons_json       TEXT NOT NULL DEFAULT '[]',
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS automation_sessions (
  id                   TEXT PRIMARY KEY,
  automation_id        INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  version_id           INTEGER NOT NULL REFERENCES automation_versions(id) ON DELETE CASCADE,
  account_id           INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  contact_id           INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  conversation_id      INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
  current_node_key     TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'active'
                       CHECK(status IN ('active','waiting_reply','waiting_delay','completed','failed','paused','cancelled')),
  trigger_event_id     TEXT,
  trigger_comment_id   TEXT,
  trigger_ig_media_id  TEXT,
  context_json         TEXT NOT NULL DEFAULT '{}',
  wait_until_utc       TEXT,
  timeout_at_utc       TEXT,
  started_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at         TEXT
);

CREATE INDEX IF NOT EXISTS idx_auto_sessions_contact ON automation_sessions(account_id, contact_id, status);
CREATE INDEX IF NOT EXISTS idx_auto_sessions_comment ON automation_sessions(account_id, trigger_comment_id);

CREATE TABLE IF NOT EXISTS automation_executions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    TEXT NOT NULL REFERENCES automation_sessions(id) ON DELETE CASCADE,
  automation_id INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  account_id    INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  contact_id    INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  trigger_type  TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'running',
  error         TEXT,
  started_at    TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at   TEXT
);

CREATE TABLE IF NOT EXISTS automation_actions (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  execution_id        INTEGER NOT NULL REFERENCES automation_executions(id) ON DELETE CASCADE,
  session_id          TEXT NOT NULL REFERENCES automation_sessions(id) ON DELETE CASCADE,
  account_id          INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  contact_id          INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  node_key            TEXT NOT NULL,
  action_type         TEXT NOT NULL,
  idempotency_key     TEXT UNIQUE,
  eligibility_result  TEXT NOT NULL,
  status              TEXT NOT NULL CHECK(status IN ('executed','suppressed','failed','uncertain')),
  external_message_id TEXT,
  payload_json        TEXT NOT NULL DEFAULT '{}',
  response_json       TEXT NOT NULL DEFAULT '{}',
  error               TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key    TEXT NOT NULL UNIQUE,
  provider     TEXT NOT NULL DEFAULT 'instagram',
  account_id   INTEGER REFERENCES instagram_accounts(id) ON DELETE SET NULL,
  ig_user_id   TEXT,
  field        TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','processed','failed','dead_letter','ignored')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  error        TEXT,
  received_at  TEXT NOT NULL DEFAULT (datetime('now')),
  processed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_webhook_status ON webhook_events(status, received_at);

CREATE TABLE IF NOT EXISTS link_clicks (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id          INTEGER NOT NULL REFERENCES product_links(id) ON DELETE CASCADE,
  product_id       INTEGER REFERENCES products(id) ON DELETE SET NULL,
  account_id       INTEGER REFERENCES instagram_accounts(id) ON DELETE SET NULL,
  automation_id    INTEGER REFERENCES automations(id) ON DELETE SET NULL,
  is_bot_suspected INTEGER NOT NULL DEFAULT 0,
  referrer         TEXT,
  user_agent_hash  TEXT,
  ip_hash          TEXT,
  clicked_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_link_clicks_link ON link_clicks(link_id, clicked_at);

CREATE TABLE IF NOT EXISTS shopify_orders (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id             INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
  shopify_order_id         TEXT NOT NULL UNIQUE,
  order_number             TEXT,
  total_price              REAL NOT NULL DEFAULT 0,
  currency                 TEXT NOT NULL DEFAULT 'USD',
  utm_campaign             TEXT,
  utm_content              TEXT,
  attributed_link_id       INTEGER REFERENCES product_links(id) ON DELETE SET NULL,
  attributed_automation_id INTEGER REFERENCES automations(id) ON DELETE SET NULL,
  raw_summary_json         TEXT NOT NULL DEFAULT '{}',
  created_at               TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS analytics_snapshots (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id    INTEGER NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  snapshot_date TEXT NOT NULL,
  metrics_json  TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(account_id, snapshot_date)
);

CREATE TABLE IF NOT EXISTS notifications (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
  account_id   INTEGER REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  category     TEXT NOT NULL,
  severity     TEXT NOT NULL DEFAULT 'info' CHECK(severity IN ('info','warning','error','success')),
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  group_key    TEXT,
  is_read      INTEGER NOT NULL DEFAULT 0,
  action_url   TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS background_jobs (
  id               TEXT PRIMARY KEY,
  job_type         TEXT NOT NULL,
  account_id       INTEGER REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  payload_json     TEXT NOT NULL DEFAULT '{}',
  status           TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','completed','failed','dead_letter','cancelled')),
  run_at_utc       TEXT NOT NULL,
  attempts         INTEGER NOT NULL DEFAULT 0,
  max_attempts     INTEGER NOT NULL DEFAULT 3,
  lease_owner      TEXT,
  lease_expires_at TEXT,
  last_error       TEXT,
  idempotency_key  TEXT UNIQUE,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bg_jobs_due ON background_jobs(status, run_at_utc);

CREATE TABLE IF NOT EXISTS audit_logs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  account_id    INTEGER REFERENCES instagram_accounts(id) ON DELETE SET NULL,
  action        TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id   TEXT,
  details_json  TEXT NOT NULL DEFAULT '{}',
  ip_address    TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  level      TEXT NOT NULL,
  message    TEXT NOT NULL,
  item_id    TEXT,
  meta       TEXT,
  account_id INTEGER REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_activity_logs_account ON activity_logs(account_id, created_at DESC);
`;

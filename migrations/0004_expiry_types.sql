-- SQLite cannot ALTER a CHECK constraint in place: rebuild monitors with the
-- two expiry types allowed. Data, indexes and column defaults are preserved.
CREATE TABLE monitors_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('http','keyword','tcp','dns','heartbeat','domain_expiry','ssl_expiry')),
  target TEXT NOT NULL DEFAULT '',
  interval_seconds INTEGER NOT NULL DEFAULT 300 CHECK (interval_seconds >= 60),
  timeout_seconds INTEGER NOT NULL DEFAULT 10 CHECK (timeout_seconds BETWEEN 1 AND 30),
  is_paused INTEGER NOT NULL DEFAULT 0,
  http_method TEXT NOT NULL DEFAULT 'GET',
  headers_json TEXT NOT NULL DEFAULT '{}',
  body_text TEXT,
  expected_status_min INTEGER NOT NULL DEFAULT 200,
  expected_status_max INTEGER NOT NULL DEFAULT 399,
  keyword TEXT,
  keyword_negated INTEGER NOT NULL DEFAULT 0,
  keyword_case_sensitive INTEGER NOT NULL DEFAULT 0,
  port INTEGER,
  dns_record_type TEXT NOT NULL DEFAULT 'A',
  heartbeat_period_seconds INTEGER NOT NULL DEFAULT 300,
  heartbeat_grace_seconds INTEGER NOT NULL DEFAULT 60,
  heartbeat_token TEXT NOT NULL UNIQUE,
  failure_threshold INTEGER NOT NULL DEFAULT 1 CHECK (failure_threshold >= 1),
  failure_count INTEGER NOT NULL DEFAULT 0,
  is_down INTEGER NOT NULL DEFAULT 0,
  down_since INTEGER,
  last_status INTEGER,
  last_response_time_ms INTEGER,
  last_status_code INTEGER,
  last_error TEXT,
  last_checked_at INTEGER,
  next_check_at INTEGER,
  last_heartbeat_at INTEGER,
  public_token TEXT NOT NULL UNIQUE,
  alert_enabled INTEGER NOT NULL DEFAULT 1,
  alert_email TEXT,
  slack_webhook_url TEXT,
  discord_webhook_url TEXT,
  telegram_chat_id TEXT,
  webhook_url TEXT,
  webhook_headers_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expiry_threshold_days INTEGER NOT NULL DEFAULT 30
);
INSERT INTO monitors_new SELECT * FROM monitors;
DROP TABLE monitors;
ALTER TABLE monitors_new RENAME TO monitors;
CREATE INDEX idx_monitors_user ON monitors(user_id, created_at);
CREATE INDEX idx_monitors_project ON monitors(project_id);
CREATE INDEX idx_monitors_due ON monitors(next_check_at) WHERE is_paused = 0 AND type != 'heartbeat';
CREATE INDEX idx_monitors_heartbeat ON monitors(type) WHERE is_paused = 0;

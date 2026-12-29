-- Pingtron initial schema (D1 / SQLite)
-- Timestamps are epoch milliseconds. Booleans are 0/1 integers.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,               -- pbkdf2$<iterations>$<salt>$<hash>
  api_key_hash TEXT UNIQUE,                  -- sha256 hex of the personal API key
  api_key_prefix TEXT,                       -- first chars, shown in UI (not secret)
  created_at INTEGER NOT NULL
);

CREATE TABLE refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,           -- sha256 hex; raw token only lives in the cookie
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX idx_refresh_user ON refresh_tokens(user_id);
CREATE INDEX idx_refresh_hash ON refresh_tokens(token_hash);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  slug TEXT NOT NULL,
  public_token TEXT NOT NULL UNIQUE,
  is_public INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, slug)
);
CREATE INDEX idx_projects_user ON projects(user_id);

CREATE TABLE monitors (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('http','keyword','tcp','dns','heartbeat')),
  target TEXT NOT NULL DEFAULT '',           -- url (http/keyword) | host:port (tcp) | hostname (dns) | -- (heartbeat)
  interval_seconds INTEGER NOT NULL DEFAULT 300 CHECK (interval_seconds >= 60),
  timeout_seconds INTEGER NOT NULL DEFAULT 10 CHECK (timeout_seconds BETWEEN 1 AND 30),
  is_paused INTEGER NOT NULL DEFAULT 0,
  -- http / keyword
  http_method TEXT NOT NULL DEFAULT 'GET',
  headers_json TEXT NOT NULL DEFAULT '{}',
  body_text TEXT,
  expected_status_min INTEGER NOT NULL DEFAULT 200,
  expected_status_max INTEGER NOT NULL DEFAULT 399,
  keyword TEXT,
  keyword_negated INTEGER NOT NULL DEFAULT 0,
  keyword_case_sensitive INTEGER NOT NULL DEFAULT 0,
  -- tcp
  port INTEGER,
  -- dns
  dns_record_type TEXT NOT NULL DEFAULT 'A',
  -- heartbeat (push / cron-job monitoring)
  heartbeat_period_seconds INTEGER NOT NULL DEFAULT 300,
  heartbeat_grace_seconds INTEGER NOT NULL DEFAULT 60,
  heartbeat_token TEXT NOT NULL UNIQUE,
  -- state machine
  failure_threshold INTEGER NOT NULL DEFAULT 1 CHECK (failure_threshold >= 1),
  failure_count INTEGER NOT NULL DEFAULT 0,
  is_down INTEGER NOT NULL DEFAULT 0,
  down_since INTEGER,
  last_status INTEGER,                       -- 1 up, 0 down, NULL never checked
  last_response_time_ms INTEGER,
  last_status_code INTEGER,
  last_error TEXT,
  last_checked_at INTEGER,
  next_check_at INTEGER,
  last_heartbeat_at INTEGER,
  public_token TEXT NOT NULL UNIQUE,
  -- alerts (webhook URLs are secrets: write-only via API, never returned)
  alert_enabled INTEGER NOT NULL DEFAULT 1,
  alert_email TEXT,
  slack_webhook_url TEXT,
  discord_webhook_url TEXT,
  telegram_chat_id TEXT,
  webhook_url TEXT,
  webhook_headers_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_monitors_user ON monitors(user_id, created_at);
CREATE INDEX idx_monitors_project ON monitors(project_id);
CREATE INDEX idx_monitors_due ON monitors(next_check_at) WHERE is_paused = 0 AND type != 'heartbeat';
CREATE INDEX idx_monitors_heartbeat ON monitors(type) WHERE type = 'heartbeat' AND is_paused = 0;

CREATE TABLE checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  status INTEGER NOT NULL,                   -- 1 up, 0 down
  response_time_ms INTEGER,
  status_code INTEGER,
  error TEXT,
  checked_at INTEGER NOT NULL
);
CREATE INDEX idx_checks_monitor_time ON checks(monitor_id, checked_at DESC);
CREATE INDEX idx_checks_checked_at ON checks(checked_at);

CREATE TABLE incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  resolved INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX idx_incidents_monitor ON incidents(monitor_id, started_at DESC);

CREATE TABLE maintenance_windows (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  monitor_id TEXT REFERENCES monitors(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL CHECK (ends_at > starts_at),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_maintenance_user ON maintenance_windows(user_id, starts_at);

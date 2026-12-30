-- Alert delivery log + retry queue (one row per channel per alert event).
-- status: pending (awaiting first/next attempt) | sent | failed (exhausted).
-- attempt_count counts attempts made; next_attempt_at schedules the retry
-- via the every-minute cron. payload_json holds the channel payload so a
-- retry never needs the monitor row. Channel secrets are never stored here.
CREATE TABLE alert_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('slack','discord','telegram','webhook','email')),
  event TEXT NOT NULL CHECK (event IN ('down','recovered')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  sent_at INTEGER,
  payload_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_alert_retry ON alert_deliveries(status, next_attempt_at);
CREATE INDEX idx_alert_monitor_time ON alert_deliveries(monitor_id, created_at DESC);
CREATE INDEX idx_alert_created ON alert_deliveries(created_at);

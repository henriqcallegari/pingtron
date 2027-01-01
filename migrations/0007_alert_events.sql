-- Expand alert_deliveries.event CHECK for smart alerts
-- (slow / slow_recovered / reminder). SQLite cannot alter a CHECK in place,
-- so rebuild the table preserving rows and indexes.
CREATE TABLE alert_deliveries_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('slack','discord','telegram','webhook','email')),
  event TEXT NOT NULL CHECK (event IN ('down','recovered','slow','slow_recovered','reminder')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  sent_at INTEGER,
  payload_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT INTO alert_deliveries_new (id, monitor_id, user_id, channel, event, status, attempt_count, next_attempt_at, last_error, sent_at, payload_json, created_at, updated_at)
SELECT id, monitor_id, user_id, channel, event, status, attempt_count, next_attempt_at, last_error, sent_at, payload_json, created_at, updated_at FROM alert_deliveries;
DROP TABLE alert_deliveries;
ALTER TABLE alert_deliveries_new RENAME TO alert_deliveries;
CREATE INDEX idx_alert_retry ON alert_deliveries(status, next_attempt_at);
CREATE INDEX idx_alert_monitor_time ON alert_deliveries(monitor_id, created_at DESC);
CREATE INDEX idx_alert_created ON alert_deliveries(created_at);

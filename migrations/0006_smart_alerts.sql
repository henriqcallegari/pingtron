-- Smart alerts: slow-response threshold + persistent-down reminder.
-- response_threshold_ms: alert when a successful check exceeds this latency
--   (NULL = disabled). slow_since marks the slow state (edge-triggered).
-- reminder_minutes: re-alert while down at this cadence (0 = disabled);
--   last_reminder_at tracks the last reminder sent.
ALTER TABLE monitors ADD COLUMN response_threshold_ms INTEGER;
ALTER TABLE monitors ADD COLUMN slow_since INTEGER;
ALTER TABLE monitors ADD COLUMN reminder_minutes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE monitors ADD COLUMN last_reminder_at INTEGER;

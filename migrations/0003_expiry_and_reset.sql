-- Expiry monitors + password-reset tokens.
-- Alert threshold for domain_expiry/ssl_expiry lives in monitors.failure_threshold
-- (reused as "days before expiry to alert"); the state machine stays untouched.
ALTER TABLE monitors ADD COLUMN expiry_threshold_days INTEGER NOT NULL DEFAULT 30;

-- One row per reset request (hashed token at rest, single use, 1h TTL).
CREATE TABLE password_resets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_pwreset_user ON password_resets(user_id);
CREATE INDEX idx_pwreset_hash ON password_resets(token_hash);
CREATE INDEX idx_pwreset_expires ON password_resets(expires_at);

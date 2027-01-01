-- TOTP two-factor auth. totp_secret is AES-GCM encrypted at rest
-- (key derived from JWT_SECRET); totp_enabled_at NULL = not enabled
-- (a pending secret may exist before confirmation). Backup codes are
-- stored SHA-256 hashed, single use.
ALTER TABLE users ADD COLUMN totp_secret TEXT;
ALTER TABLE users ADD COLUMN totp_enabled_at INTEGER;
CREATE TABLE totp_backup_codes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);

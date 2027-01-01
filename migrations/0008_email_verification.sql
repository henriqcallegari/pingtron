-- Email confirmation: users.email_verified_at set when the confirmation
-- token is consumed. One pending token per user (PK user_id), hashed at rest.
ALTER TABLE users ADD COLUMN email_verified_at INTEGER;
CREATE TABLE email_verifications (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- Email change requests: one pending change per user; the raw token is
-- only sent to the NEW address (proves control of the new mailbox).
CREATE TABLE email_changes (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  new_email TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

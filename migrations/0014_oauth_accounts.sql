-- OAuth identity links (Google/GitHub). One identity per provider per user;
-- users created via OAuth have password_hash = 'oauth-no-password'
-- (verifyPassword returns false for non-pbkdf2 hashes), so password login
-- stays disabled until they set a password via POST /me/set-password.
CREATE TABLE oauth_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('google','github')),
  provider_sub TEXT NOT NULL,
  email TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (provider, provider_sub),
  UNIQUE (user_id, provider)
);
CREATE INDEX idx_oauth_user ON oauth_accounts(user_id);

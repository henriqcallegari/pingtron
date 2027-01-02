-- Security hardening:
-- * last_totp_counter: replay protection (a TOTP code/counter can be used once)
-- * auth_rate_limits: persistent (D1) rate limiting for auth endpoints,
--   replacing the previous in-isolate in-memory limiter that reset whenever
--   the isolate was recycled.
ALTER TABLE users ADD COLUMN last_totp_counter INTEGER;
CREATE TABLE auth_rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

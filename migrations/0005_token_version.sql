-- JWT invalidation on password change/reset: access tokens carry `tv`
-- (token_version at issue time); authenticate() rejects mismatches, so
-- changing the password kills already-issued access tokens immediately
-- (previously they stayed valid until their 15-minute expiry).
ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;

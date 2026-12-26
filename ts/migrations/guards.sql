-- Tables for @adrianmross/appkit/server. Copy this file into the app's own D1 migrations.

-- One row per Idempotency-Key. The key is stored as a hash, and body is
-- encrypted with the key itself, because an answer can carry a private key.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  scope TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL, -- unix seconds
  PRIMARY KEY (scope, key_hash)
);
CREATE INDEX IF NOT EXISTS idempotency_keys_created_idx ON idempotency_keys(created_at);

-- Fixed-window counters. key is a hash of the rule, the subject and the window.
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  expires_at INTEGER NOT NULL -- unix seconds
);
CREATE INDEX IF NOT EXISTS rate_limits_expires_idx ON rate_limits(expires_at);

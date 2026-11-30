CREATE TABLE IF NOT EXISTS crypto_phone_nonces (
  nonce TEXT PRIMARY KEY,
  accepted_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS crypto_phone_nonces_expiry_idx
  ON crypto_phone_nonces(expires_at);

CREATE TABLE IF NOT EXISTS crypto_phone_status (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  status_json TEXT NOT NULL,
  source_timestamp INTEGER NOT NULL,
  received_at INTEGER NOT NULL
);

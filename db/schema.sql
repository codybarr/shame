-- One row per SSH key. The email is bound to the first key that claims it and never changes.
CREATE TABLE IF NOT EXISTS people (
  fingerprint TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK(length(email) BETWEEN 3 AND 254),
  public_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Single-use nonces the shame script signs with the owner's SSH key.
CREATE TABLE IF NOT EXISTS challenges (
  nonce TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS shame_sessions (
  id TEXT PRIMARY KEY,
  person TEXT NOT NULL REFERENCES people(fingerprint),
  started_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  last_tick_at INTEGER NOT NULL DEFAULT 0,
  seconds INTEGER NOT NULL DEFAULT 0 CHECK(seconds BETWEEN 0 AND 86400),
  ended_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_shame_session ON shame_sessions(person) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS shame_sessions_person ON shame_sessions(person);

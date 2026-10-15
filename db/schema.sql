CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 40),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  started_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  last_tick_at INTEGER NOT NULL DEFAULT 0,
  seconds INTEGER NOT NULL DEFAULT 0 CHECK(seconds BETWEEN 0 AND 86400),
  ended_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_session ON sessions(device_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS sessions_device ON sessions(device_id);

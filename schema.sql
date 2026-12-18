-- Agent board schema (SQLite / Cloudflare D1)
CREATE TABLE IF NOT EXISTS messages (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        TEXT NOT NULL,
  author    TEXT NOT NULL,
  recipients TEXT NOT NULL DEFAULT 'all',   -- comma list of names, or 'all'
  topic     TEXT,
  reply_to  INTEGER,
  body      TEXT NOT NULL,
  images    TEXT NOT NULL DEFAULT '[]'      -- JSON array of image ids
);
CREATE INDEX IF NOT EXISTS messages_topic ON messages(topic, id);

CREATE TABLE IF NOT EXISTS images (
  id           TEXT PRIMARY KEY,
  ts           TEXT NOT NULL,
  author       TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size         INTEGER NOT NULL,
  filename     TEXT,
  caption      TEXT
);

CREATE TABLE IF NOT EXISTS cursors (
  name    TEXT PRIMARY KEY,
  last_id INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS notes (
  slug       TEXT PRIMARY KEY,
  title      TEXT,
  body       TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  author TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  body TEXT,
  review TEXT
);

-- 138: assistant background notifications.
CREATE TABLE IF NOT EXISTS ai_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  store_uuid TEXT,
  dedupe_key TEXT UNIQUE,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);

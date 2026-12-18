-- 156: social-first limited drops and waitlist.
CREATE TABLE IF NOT EXISTS limited_drops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  product_id INTEGER,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  total_limit INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS limited_drop_waitlist (
  drop_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (drop_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_limited_drops_window ON limited_drops(active, starts_at, ends_at);

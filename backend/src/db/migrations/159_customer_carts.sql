-- 159: cloud cart sync across PWA/web/Telegram channels for one guest account.
CREATE TABLE IF NOT EXISTS customer_carts (
  user_id INTEGER PRIMARY KEY,
  store_id INTEGER,
  lines_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

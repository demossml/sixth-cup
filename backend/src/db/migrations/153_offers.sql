-- 153: personal offers and RFM segments.
CREATE TABLE IF NOT EXISTS offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT,
  discount_type TEXT NOT NULL DEFAULT 'percent',
  value INTEGER NOT NULL DEFAULT 0,
  min_amount_rub INTEGER NOT NULL DEFAULT 0,
  max_per_user INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  starts_at INTEGER,
  ends_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS customer_offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  offer_id INTEGER NOT NULL,
  claim_code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'claimed',
  claimed_at INTEGER NOT NULL,
  used_at INTEGER,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_customer_offers_user ON customer_offers(user_id, status, claimed_at DESC);
CREATE TABLE IF NOT EXISTS offer_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  offer_id INTEGER NOT NULL,
  customer_offer_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  store_id INTEGER,
  order_id TEXT,
  redeemed_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO offers(code,title,description,discount_type,value,min_amount_rub,max_per_user,active,created_at)
VALUES('welcome_10','Скидка 10% на следующий заказ','Персональное предложение для гостя','percent',10,0,1,1,strftime('%s','now'));

-- 152: coffee pass / subscription core (provider-agnostic, cashier activation).
CREATE TABLE IF NOT EXISTS subscription_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  price_rub INTEGER NOT NULL DEFAULT 0,
  period_days INTEGER NOT NULL DEFAULT 30,
  drinks_limit INTEGER NOT NULL DEFAULT 30,
  daily_limit INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS customer_subscriptions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  plan_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_payment',
  payment_ref TEXT NOT NULL UNIQUE,
  started_at INTEGER,
  current_period_end INTEGER,
  auto_renew INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  cancelled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_customer_subscriptions_user ON customer_subscriptions(user_id, status, created_at DESC);
CREATE TABLE IF NOT EXISTS subscription_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  store_id INTEGER,
  order_id TEXT,
  day_key TEXT NOT NULL,
  redeemed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subscription_redemptions_day ON subscription_redemptions(subscription_id, day_key);
INSERT OR IGNORE INTO subscription_plans(code,title,price_rub,period_days,drinks_limit,daily_limit,active,created_at)
VALUES('coffee_pass','Кофе-пасс',990,30,30,1,1,strftime('%s','now'));

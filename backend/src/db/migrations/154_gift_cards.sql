-- 154: gift certificates (provider-agnostic cashier activation).
CREATE TABLE IF NOT EXISTS gift_cards (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  sender_user_id INTEGER NOT NULL,
  amount_rub INTEGER NOT NULL,
  message TEXT,
  status TEXT NOT NULL DEFAULT 'pending_payment',
  created_at INTEGER NOT NULL,
  activated_at INTEGER,
  redeemed_at INTEGER,
  redeemed_by INTEGER,
  store_id INTEGER,
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gift_cards_sender ON gift_cards(sender_user_id, created_at DESC);

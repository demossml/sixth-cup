-- 151: combined QR payment + loyalty sessions.
CREATE TABLE IF NOT EXISTS qr_payment_sessions (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL,
  card_id TEXT,
  store_id INTEGER NOT NULL,
  amount_rub INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  paid_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_qr_payment_sessions_user ON qr_payment_sessions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_qr_payment_sessions_token ON qr_payment_sessions(token);

CREATE TABLE IF NOT EXISTS price_import_previews (
  token TEXT PRIMARY KEY,
  actor TEXT,
  expires_at INTEGER NOT NULL,
  rows_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_price_import_previews_exp ON price_import_previews(expires_at);

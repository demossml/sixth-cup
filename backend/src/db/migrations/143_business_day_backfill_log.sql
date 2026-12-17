-- 143: business-day audit log and legacy norm classification.
CREATE TABLE IF NOT EXISTS voucher_expiry_backfill_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  voucher_id INTEGER NOT NULL,
  old_expires_at INTEGER,
  new_expires_at INTEGER,
  reason TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_voucher_backfill_voucher ON voucher_expiry_backfill_log(voucher_id, applied_at);
-- Legacy rows with unknown source are not silently treated as definitely manual.
UPDATE product_stock_norms SET source='legacy_unknown' WHERE source IS NULL;
UPDATE product_recipe_modes SET source='legacy_unknown' WHERE source='legacy' OR source IS NULL;

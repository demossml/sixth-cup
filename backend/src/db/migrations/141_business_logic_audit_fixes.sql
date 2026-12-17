-- 141: business logic audit fixes (recipe source/backup, voucher local-day expiry).
ALTER TABLE product_recipe_modes ADD COLUMN source TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE product_recipe_modes ADD COLUMN card_id INTEGER;

CREATE TABLE IF NOT EXISTS product_recipe_manual_backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL,
  mode TEXT NOT NULL,
  norms_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  restored_at INTEGER NULL,
  card_id INTEGER NULL
);
CREATE INDEX IF NOT EXISTS idx_recipe_backups_product ON product_recipe_manual_backups(product_id, restored_at, id);

ALTER TABLE vouchers ADD COLUMN expires_at INTEGER;
UPDATE vouchers SET expires_at = (expires_day + 1) * 86400000 WHERE expires_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_vouchers_expires_at ON vouchers(expires_at);

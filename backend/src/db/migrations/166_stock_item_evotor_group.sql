-- 166: link stock items to existing Evotor product groups (products.is_group=1).
ALTER TABLE stock_items ADD COLUMN group_id INTEGER REFERENCES products(id);
CREATE INDEX IF NOT EXISTS idx_stock_items_group ON stock_items(group_id);

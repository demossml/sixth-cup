-- 169: explicit product cost source: auto (legacy), tech_card or purchase (full product).
CREATE TABLE IF NOT EXISTS product_cost_settings (
  product_id INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  cost_mode TEXT NOT NULL DEFAULT 'auto' CHECK (cost_mode IN ('auto', 'tech_card', 'purchase')),
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_product_cost_settings_mode ON product_cost_settings(cost_mode);

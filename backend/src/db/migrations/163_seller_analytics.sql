-- 163: seller analytics: explicit dessert flag and loyalty card issuance attribution.
ALTER TABLE products ADD COLUMN is_dessert INTEGER NOT NULL DEFAULT 0;
UPDATE products
SET is_dessert = 1
WHERE category_id IN (
  SELECT id FROM categories
  WHERE name IN ('Десерты', 'Выпечка', 'Сладкое', 'Десерт', 'Кондитерские изделия')
)
OR name LIKE '%десерт%' OR name LIKE '%чизкейк%' OR name LIKE '%круассан%'
OR name LIKE '%маффин%' OR name LIKE '%брауни%' OR name LIKE '%эклер%'
OR name LIKE '%торт%' OR name LIKE '%пирож%' OR name LIKE '%печень%' OR name LIKE '%вафл%';

CREATE TABLE IF NOT EXISTS card_issuances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  card_id TEXT,
  created_at INTEGER NOT NULL,
  store_uuid TEXT,
  employee_uuid TEXT,
  staff_id INTEGER,
  device_uuid TEXT,
  source TEXT NOT NULL DEFAULT 'unknown',
  is_guest_card INTEGER NOT NULL DEFAULT 0,
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_card_issuances_time ON card_issuances(created_at);
CREATE INDEX IF NOT EXISTS idx_card_issuances_store_time ON card_issuances(store_uuid, created_at);
CREATE INDEX IF NOT EXISTS idx_card_issuances_seller ON card_issuances(employee_uuid, created_at);

-- Связь «товар ↔ дополнительные группы». Группа не копируется в товар:
-- товар ссылается на существующую группу, поэтому правка состава группы сразу
-- видна во всех товарах, где она отмечена.
CREATE TABLE IF NOT EXISTS product_addon_groups (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  group_key TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, group_key)
);

CREATE INDEX IF NOT EXISTS idx_product_addon_groups_key ON product_addon_groups(group_key);

-- Переносим уже сохранённые галки из JSON (`visible_addon_groups`), кроме служебного «milk»:
-- молоко — отдельная схема, его галка управляет блоком молока, а не группой добавок.
INSERT OR IGNORE INTO product_addon_groups(product_id, group_key, sort_order, created_at)
SELECT p.id, j.value, 0, CAST(strftime('%s','now') AS INTEGER) * 1000
  FROM products p, json_each(p.visible_addon_groups) j
 WHERE p.visible_addon_groups IS NOT NULL
   AND json_valid(p.visible_addon_groups)
   AND j.value <> 'milk'
   AND EXISTS (SELECT 1 FROM addon_groups g WHERE g.key = j.value);

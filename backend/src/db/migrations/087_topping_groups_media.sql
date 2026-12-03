-- Drinkit: фото топпингов и управляемые группы добавок.
-- Существующие group_key (syrup/sugar/extra) остаются рабочими.

ALTER TABLE modifiers ADD COLUMN image_url TEXT;

CREATE TABLE IF NOT EXISTS addon_groups (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

INSERT OR IGNORE INTO addon_groups(key, label, sort_order) VALUES
  ('sprinkle', 'Посыпки', 10),
  ('foam', 'Пенки и муссы', 20),
  ('protein_milk', 'Молоко протеиновое', 30),
  ('butter', 'Масло', 40),
  ('syrup', 'Сиропы', 50),
  ('sugar', 'Сахар', 60),
  ('extra', 'Добавки', 70);

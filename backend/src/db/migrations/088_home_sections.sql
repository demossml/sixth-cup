-- Drinkit: секции главного экрана и их состав. Порядок и контент — из админки.
-- kind: rail (горизонтальные карточки), combo, folk, promo.

CREATE TABLE IF NOT EXISTS home_sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT,
  kind TEXT NOT NULL DEFAULT 'rail',
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_home_sections_key ON home_sections(key);

CREATE TABLE IF NOT EXISTS home_section_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  section_id INTEGER NOT NULL REFERENCES home_sections(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  image_url TEXT,
  title TEXT,
  subtitle TEXT,
  price_override INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_home_section_items ON home_section_items(section_id, sort_order, id);

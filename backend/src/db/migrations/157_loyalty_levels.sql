-- 157: transparent loyalty levels/progress (read-only thresholds).
CREATE TABLE IF NOT EXISTS loyalty_levels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  min_cups INTEGER NOT NULL,
  perks TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO loyalty_levels(code,title,min_cups,perks,sort_order) VALUES
 ('novice','Новичок',0,'Старт программы',0),
 ('regular','Постоянный',10,'Приоритет в листе ожидания',1),
 ('legend','Легенда',30,'Ранний доступ к дропам',2);

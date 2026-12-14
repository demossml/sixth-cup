-- Фото сезонных напитков конструктора «Меню и Ценники».
-- Бинарники лежат в uploads; здесь только метаданные и варианты.
CREATE TABLE IF NOT EXISTS poster_media (
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL UNIQUE,
  original_key TEXT NOT NULL,
  preview_key TEXT NOT NULL,
  print_key TEXT NOT NULL,
  thumb_key TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  background TEXT NOT NULL DEFAULT '#fff',
  crop_json TEXT NOT NULL DEFAULT '{}',
  warnings_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_poster_media_created ON poster_media(created_at);

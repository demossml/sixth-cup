-- Фото сезонных напитков v2: координаты source/trim для WYSIWYG-кадрирования.
ALTER TABLE poster_media ADD COLUMN source_width INTEGER NOT NULL DEFAULT 0;
ALTER TABLE poster_media ADD COLUMN source_height INTEGER NOT NULL DEFAULT 0;
ALTER TABLE poster_media ADD COLUMN trim_box_json TEXT NOT NULL DEFAULT '{}';

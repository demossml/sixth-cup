-- 101: milk scheme required flag. The file is kept for production history:
-- this migration was applied in production before being removed upstream.
ALTER TABLE milk_schemes ADD COLUMN required INTEGER NOT NULL DEFAULT 1;

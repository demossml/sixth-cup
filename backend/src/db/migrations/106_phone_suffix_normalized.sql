-- Поиск по последним 4 цифрам должен работать и на грязных легаси-строках:
-- `+7 (916) 123-45-67`, `8-916-123-45-67`, `+7.916.123.45.67`.
-- Заменяем простой `substr(phone,-4)` (миграция 105) на индекс по цифрам.
DROP INDEX IF EXISTS idx_users_phone_suffix;

CREATE INDEX IF NOT EXISTS idx_users_phone_suffix ON users(
  substr(replace(replace(replace(replace(replace(replace(phone,' ',''),'-',''),'(',''),')',''),'+',''),'.',''), -4)
);

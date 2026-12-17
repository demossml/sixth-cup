-- Telegram Mini App: привязка учётной записи app_users к Telegram user id.
-- NULL = вход через Telegram для этого пользователя запрещён.
ALTER TABLE app_users ADD COLUMN telegram_id TEXT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_users_telegram
  ON app_users(telegram_id)
  WHERE telegram_id IS NOT NULL;

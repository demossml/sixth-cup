-- Поиск клиента по последним 4 цифрам телефона с кассы.
-- Хвост строки, а не позиция: работает и для 7XXXXXXXXXX, и для легаси 10-значных.
CREATE INDEX IF NOT EXISTS idx_users_phone_suffix ON users(substr(phone, -4));

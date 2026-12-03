-- Drinkit: выбранный способ оплаты (карта / СБП). Реальные шлюзы не подключаются.

ALTER TABLE preorders ADD COLUMN payment_channel TEXT;

INSERT OR IGNORE INTO app_settings(key, value, updated_at)
VALUES ('payment_methods', '{"card":true,"sbp":true}', CAST(strftime('%s','now') AS INTEGER) * 1000);

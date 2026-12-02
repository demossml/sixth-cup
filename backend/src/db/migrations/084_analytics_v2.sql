-- 084: слой фактов продаж для аналитики v2 (аддитивно; старые таблицы и читатели не меняются).
--
-- * stores.timezone — часовой пояс точки (по умолчанию Москва, ниже ставим Калининград).
-- * sales_receipts — один факт на чек SELL/PAYBACK (возврат = отрицательные суммы).
-- * sales_lines — расширяем уже существующую таблицу (010): цена за единицу, скидка, локальный день.
-- * analytics_settings — простые настройки (граница дня, цели).

ALTER TABLE stores ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Europe/Moscow';

CREATE TABLE IF NOT EXISTS sales_receipts (
  store_uuid   TEXT    NOT NULL,
  doc_id       TEXT    NOT NULL,
  type         TEXT    NOT NULL CHECK (type IN ('SELL','PAYBACK')),
  sign         INTEGER NOT NULL CHECK (sign IN (1,-1)),
  closed_at    INTEGER NOT NULL,
  local_day    TEXT    NOT NULL,
  local_hour   INTEGER NOT NULL,
  local_dow    INTEGER NOT NULL,
  net_kop      INTEGER NOT NULL,
  discount_kop INTEGER NOT NULL DEFAULT 0,
  qty          REAL    NOT NULL DEFAULT 0,
  cups         REAL    NOT NULL DEFAULT 0,
  lines        INTEGER NOT NULL DEFAULT 0,
  device_uuid  TEXT,
  session_id   TEXT,
  card_id      TEXT,
  base_doc_id  TEXT,
  channel      TEXT    NOT NULL DEFAULT 'kassa',
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (store_uuid, doc_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_sales_receipts_closed ON sales_receipts(closed_at);
CREATE INDEX IF NOT EXISTS idx_sales_receipts_day ON sales_receipts(local_day, store_uuid);
CREATE INDEX IF NOT EXISTS idx_sales_receipts_store_closed ON sales_receipts(store_uuid, closed_at);
-- покрывающий индекс: агрегаты отчётов читаются только из него
CREATE INDEX IF NOT EXISTS idx_sales_receipts_cover ON sales_receipts(closed_at, store_uuid, type, net_kop, qty, cups, discount_kop);
CREATE INDEX IF NOT EXISTS idx_sales_receipts_card ON sales_receipts(card_id) WHERE card_id IS NOT NULL;

ALTER TABLE sales_lines ADD COLUMN unit_price_kop INTEGER;
ALTER TABLE sales_lines ADD COLUMN discount_kop INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sales_lines ADD COLUMN local_day TEXT;
CREATE INDEX IF NOT EXISTS idx_sales_lines_doc ON sales_lines(store_uuid, doc_id);
CREATE INDEX IF NOT EXISTS idx_sales_lines_day ON sales_lines(local_day, product_id);

CREATE TABLE IF NOT EXISTS analytics_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- A2: наши точки в Калининграде (UTC+2). Дефолт Europe/Moscow сдвигал бы
-- каждый чек после 23:00 на следующий день и теплокарту на час.
UPDATE stores SET timezone = 'Europe/Kaliningrad' WHERE timezone = 'Europe/Moscow';

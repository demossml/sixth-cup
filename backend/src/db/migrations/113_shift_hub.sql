-- 113: экран «Смена»: журнал внесений/изъятий и полноценный учёт перерывов.
-- Фискальные документы создаёт только Эвотор SDK; здесь только журнал/аналитика.

CREATE TABLE IF NOT EXISTS shift_ops_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  device_uuid TEXT,
  staff_id INTEGER,
  session_number TEXT,
  type TEXT NOT NULL CHECK (type IN ('in','out','collection')),
  sum_kopecks INTEGER NOT NULL CHECK (sum_kopecks > 0),
  comment TEXT,
  client_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shift_ops_client
  ON shift_ops_log(client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_shift_ops_store_time
  ON shift_ops_log(store_uuid, created_at);

ALTER TABLE staff_breaks ADD COLUMN session_number TEXT;
ALTER TABLE staff_breaks ADD COLUMN rec_generated_at INTEGER;
ALTER TABLE staff_breaks ADD COLUMN actual_start_at INTEGER;
ALTER TABLE staff_breaks ADD COLUMN actual_end_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_staff_breaks_staff_day
  ON staff_breaks(staff_id, day);

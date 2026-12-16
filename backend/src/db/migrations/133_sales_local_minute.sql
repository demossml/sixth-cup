-- 133: 30-minute sales peaks (local minute in store timezone).
ALTER TABLE sales_receipts ADD COLUMN local_minute INTEGER NOT NULL DEFAULT 0;

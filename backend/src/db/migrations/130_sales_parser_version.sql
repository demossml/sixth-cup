-- 130: track parser version to auto-repair rows created before money/position fixes.
ALTER TABLE sales_receipts ADD COLUMN parser_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cash_operations ADD COLUMN parser_version INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_sales_receipts_parser_version ON sales_receipts(parser_version, store_uuid);
CREATE INDEX IF NOT EXISTS idx_cash_operations_parser_version ON cash_operations(parser_version, store_uuid);

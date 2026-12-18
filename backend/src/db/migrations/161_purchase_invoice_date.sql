-- 161: invoice_date column/backfill/index is ensured idempotently in stock module
-- because SQLite has no ADD COLUMN IF NOT EXISTS and migration must be re-runnable.
SELECT 1;

-- 161: mandatory purchase invoice document date, editable only while draft.
ALTER TABLE purchase_invoices ADD COLUMN invoice_date TEXT;
UPDATE purchase_invoices
SET invoice_date = COALESCE(invoice_date, date(created_at / 1000, 'unixepoch', '+3 hours'))
WHERE invoice_date IS NULL OR invoice_date = '';
CREATE INDEX IF NOT EXISTS idx_invoices_date ON purchase_invoices(invoice_date);

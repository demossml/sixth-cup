-- F-XX (глубокий аудит): номер ФД уникален в пределах точки, а не всей сети.
DROP INDEX IF EXISTS idx_preorders_fiscal;
CREATE UNIQUE INDEX IF NOT EXISTS idx_preorders_fiscal_store
  ON preorders(store_id, fiscal_document_number) WHERE fiscal_document_number IS NOT NULL;

-- 114: Evotor employees can belong to multiple stores; keep access role and position separate.
CREATE TABLE IF NOT EXISTS staff_store_links (
  staff_id INTEGER NOT NULL REFERENCES staff_members(id) ON DELETE CASCADE,
  store_uuid TEXT NOT NULL,
  evotor_employee_uuid TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(staff_id, store_uuid)
);
CREATE INDEX IF NOT EXISTS idx_staff_store_links_store ON staff_store_links(store_uuid, staff_id);
CREATE INDEX IF NOT EXISTS idx_staff_store_links_evotor ON staff_store_links(evotor_employee_uuid);

ALTER TABLE staff_members ADD COLUMN evotor_role TEXT;
ALTER TABLE staff_members ADD COLUMN position TEXT;

ALTER TABLE evotor_employees ADD COLUMN position TEXT;
ALTER TABLE evotor_employees ADD COLUMN evotor_role TEXT;
ALTER TABLE evotor_employees ADD COLUMN stores_json TEXT;

INSERT OR IGNORE INTO staff_store_links(staff_id, store_uuid, evotor_employee_uuid, created_at)
SELECT id, store_uuid, evotor_employee_uuid, COALESCE(created_at, CAST(strftime('%s','now') AS INTEGER) * 1000)
FROM staff_members
WHERE store_uuid IS NOT NULL AND store_uuid <> '';

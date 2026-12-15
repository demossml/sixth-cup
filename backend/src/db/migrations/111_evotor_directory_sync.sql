-- 111: Evotor Cloud directory mirror (stores/devices/employees) and staff linkage.
-- No registration/enrollment: these tables are read-only mirror/cache of Evotor Cloud data.
ALTER TABLE evotor_devices ADD COLUMN evotor_user_id TEXT;
ALTER TABLE evotor_devices ADD COLUMN device_model TEXT;
ALTER TABLE evotor_devices ADD COLUMN serial_number TEXT;
ALTER TABLE evotor_devices ADD COLUMN timezone_offset INTEGER;
ALTER TABLE evotor_devices ADD COLUMN lat REAL;
ALTER TABLE evotor_devices ADD COLUMN lng REAL;
ALTER TABLE evotor_devices ADD COLUMN first_seen_at INTEGER;
ALTER TABLE evotor_devices ADD COLUMN last_seen_at INTEGER;
ALTER TABLE evotor_devices ADD COLUMN synced_at INTEGER;
ALTER TABLE evotor_devices ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0;

ALTER TABLE evotor_employees ADD COLUMN evotor_user_id TEXT;

ALTER TABLE staff_members ADD COLUMN evotor_employee_uuid TEXT;
ALTER TABLE staff_members ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_evotor_employee
  ON staff_members(evotor_employee_uuid) WHERE evotor_employee_uuid IS NOT NULL;

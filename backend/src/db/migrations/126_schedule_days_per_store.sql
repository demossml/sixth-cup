-- 126: plans belong to a store; one employee can have different plans per store.
CREATE TABLE staff_schedule_days_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER NOT NULL REFERENCES staff_members(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'work',
  start_hm TEXT,
  end_hm TEXT,
  label TEXT,
  store_uuid TEXT NOT NULL DEFAULT '',
  updated_by TEXT,
  updated_at INTEGER,
  source TEXT NOT NULL DEFAULT 'admin',
  version INTEGER NOT NULL DEFAULT 1,
  template_id INTEGER,
  template_version INTEGER,
  schedule_mode TEXT,
  schedule_tag TEXT,
  UNIQUE(store_uuid, staff_id, day)
);

INSERT INTO staff_schedule_days_new(
  id, staff_id, day, status, start_hm, end_hm, label, store_uuid, updated_by, updated_at,
  source, version, template_id, template_version, schedule_mode, schedule_tag
)
SELECT
  sd.id, sd.staff_id, sd.day, sd.status, sd.start_hm, sd.end_hm, sd.label,
  COALESCE(NULLIF(sd.store_uuid, ''), (SELECT sm.store_uuid FROM staff_members sm WHERE sm.id=sd.staff_id), ''),
  sd.updated_by, sd.updated_at, sd.source, sd.version, sd.template_id, sd.template_version,
  sd.schedule_mode, sd.schedule_tag
FROM staff_schedule_days sd;

DROP TABLE staff_schedule_days;
ALTER TABLE staff_schedule_days_new RENAME TO staff_schedule_days;
CREATE INDEX IF NOT EXISTS idx_schedule_day ON staff_schedule_days(day);
CREATE INDEX IF NOT EXISTS idx_schedule_store_day ON staff_schedule_days(store_uuid, day);

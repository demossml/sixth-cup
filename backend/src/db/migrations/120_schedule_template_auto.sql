-- 120: weekly schedule template metadata, applications, manual source metadata.
ALTER TABLE staff_schedule_templates ADD COLUMN workday_start_hm TEXT NOT NULL DEFAULT '09:00';
ALTER TABLE staff_schedule_templates ADD COLUMN workday_end_hm TEXT NOT NULL DEFAULT '18:00';
ALTER TABLE staff_schedule_templates ADD COLUMN auto_apply INTEGER NOT NULL DEFAULT 1;
ALTER TABLE staff_schedule_templates ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE staff_schedule_days ADD COLUMN template_id INTEGER;
ALTER TABLE staff_schedule_days ADD COLUMN template_version INTEGER;

CREATE TABLE IF NOT EXISTS staff_schedule_template_applications (
  store_uuid TEXT NOT NULL,
  month TEXT NOT NULL,
  template_id INTEGER NOT NULL,
  mode TEXT NOT NULL,
  applied_at INTEGER NOT NULL,
  applied_by TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  skipped_locked INTEGER NOT NULL DEFAULT 0,
  skipped_manual INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (store_uuid, month, template_id)
);
CREATE INDEX IF NOT EXISTS idx_tpl_app_store_month ON staff_schedule_template_applications(store_uuid, month);

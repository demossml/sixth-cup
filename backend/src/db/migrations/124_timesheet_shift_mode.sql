-- 124: persist shift mode/tag and store peak-hour defaults.
ALTER TABLE staff_schedule_days ADD COLUMN schedule_mode TEXT;
ALTER TABLE staff_schedule_days ADD COLUMN schedule_tag TEXT;
CREATE TABLE IF NOT EXISTS store_timesheet_shift_defaults (
  store_uuid TEXT PRIMARY KEY,
  peak_start_hm TEXT NOT NULL DEFAULT '12:00',
  peak_end_hm TEXT NOT NULL DEFAULT '16:00',
  updated_at INTEGER NOT NULL
);

-- 122: structured reason for actual worker replacement.
ALTER TABLE timesheet_actual_overrides ADD COLUMN reason_code TEXT;
ALTER TABLE timesheet_actual_overrides ADD COLUMN reason_detail TEXT;

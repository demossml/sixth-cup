-- 121: separate first/last name for compact timesheet/calendar display.
ALTER TABLE evotor_employees ADD COLUMN first_name TEXT;
ALTER TABLE evotor_employees ADD COLUMN last_name TEXT;
ALTER TABLE staff_members ADD COLUMN first_name TEXT;
ALTER TABLE staff_members ADD COLUMN last_name TEXT;

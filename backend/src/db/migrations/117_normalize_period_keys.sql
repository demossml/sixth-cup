-- 117: normalise legacy monthly payroll_periods keys (YYYY-MM-all -> YYYY-MM).
UPDATE timesheet_periods
SET period_key = substr(period_key, 1, 7)
WHERE period_key LIKE '%-all'
  AND NOT EXISTS (
    SELECT 1 FROM timesheet_periods t2
    WHERE t2.store_uuid = timesheet_periods.store_uuid
      AND t2.period_key = substr(timesheet_periods.period_key, 1, 7)
  );

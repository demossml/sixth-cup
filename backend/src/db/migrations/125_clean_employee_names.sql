-- 125: remove numeric Evotor card/phone-like prefixes from employee names.
UPDATE staff_members
SET name = substr(name, instr(name, ' ') + 1)
WHERE instr(name, ' ') > 0
  AND substr(name, 1, instr(name, ' ') - 1) NOT GLOB '*[^0-9]*'
  AND length(substr(name, instr(name, ' ') + 1)) > 0;

UPDATE evotor_employees
SET name = substr(name, instr(name, ' ') + 1)
WHERE instr(name, ' ') > 0
  AND substr(name, 1, instr(name, ' ') - 1) NOT GLOB '*[^0-9]*'
  AND length(substr(name, instr(name, ' ') + 1)) > 0;

UPDATE staff_members
SET last_name = NULL
WHERE last_name IS NOT NULL AND length(last_name) > 0 AND last_name NOT GLOB '*[^0-9]*';

UPDATE evotor_employees
SET last_name = NULL
WHERE last_name IS NOT NULL AND length(last_name) > 0 AND last_name NOT GLOB '*[^0-9]*';

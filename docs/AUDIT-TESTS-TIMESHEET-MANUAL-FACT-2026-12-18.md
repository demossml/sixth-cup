# Список тестов аудита: ручной факт в табеле не сохраняется

Дата: 2026-12-18
Статус: список тестов для диагностики; тесты ещё не запускались.

## 0. Цель

Выяснить, почему в табеле нельзя вручную поставить фактическое время работы **до закрытия периода**:
- день с планом сотрудника;
- в интерфейсе написано «факт не задан» / «факта нет»;
- сотрудник выбран правильно;
- часы введены;
- нажатие «Сохранить часы» (ShiftDrawer) или «Добавить факт» (DayPanel) не даёт результата.

Нужно разделить три слоя:
```text
A. UI: кнопка не отправляет запрос / отправляет не то / состояние сбрасывается
B. API: запрос приходит, но 400/403/423/500 или не тот payload
C. Данные/чтение: запись в БД есть, но buildTimesheet/actualsForCell её не видит
```

## 1. Подготовка данных для теста

Зафиксировать для проблемного дня:
```text
storeUuid
month
day
staffId
evotorEmployeeUuid сотрудника
period: status half_1 / half_2 / month
row timesheet_periods
row staff_schedule_days (план)
rows timesheet_actual_overrides на этот день
rows staff_members по выбранному сотруднику
сырой ответ GET /api/admin/timesheet?...&month=...
сырой запрос/ответ POST /api/admin/timesheet/actual/override
```

## 2. Тесты backend/API

### T01. Прямой вызов API в открытом периоде (минимальный)
**Precondition:** draft/reopened период, нет закрытых половин.
**Action:**
```text
POST /api/admin/timesheet/actual/override
{
  storeUuid, day,
  sourceKind: "manual_fact",
  sourceRef: null,
  effectiveStaffId: staffId,
  minutesOverride: 480,
  reason: "Фактическое время в табеле",
  reasonCode: "other",
  reasonDetail: "Фактическое время в табеле",
  payrollInclude: true
}
```
**Ожидание:** `200`; в `timesheet_actual_overrides` появилась active-строка `source_kind=manual_fact`, `minutes_override=480`.
**Если 400/403/423:** зафиксировать точный `error` и проверить T02–T04.

### T02. День с планом того же сотрудника
**Precondition:** на `day` есть `staff_schedule_days` с `staff_id=staffId`, статус `work`.
**Action:** повторить T01.
**Ожидание:** `200`; `GET /timesheet` содержит факт `manual_fact`, минуты 480, план не заменяет факт.
**Проверить:** `planDefaultCells` не перетирает manual fact.

### T03. Период действительно открыт
**Precondition:** пользователь думает, что открыт; проверить:
```sql
SELECT period_key, kind, status, revision
FROM timesheet_periods
WHERE store_uuid=? AND period_key IN (?, ?, ?)
```
**Варианты:**
- `month=draft`, `half_1/half_2=draft/reopened` -> T01 должен пройти;
- `month=reopened`, `half=closed/posted` -> проверить T04 (stale state);
- `month=closed/posted` -> ожидаемо 423, это не баг.

### T04. Stale reopening state
**Precondition:** `month=reopened`, но `half_1`/`half_2=closed/posted`.
**Action:**
```text
GET /timesheet -> проверить periods.half_*.locked
POST /timesheet/actual/override (T01)
```
**Ожидание:** половины не должны блокировать дни при открытом месяце; POST -> `200`.
**Проверить:** `findLockingPeriod` / `assertWritable` / `approvedForDaySync` не возвращают 423.

### T05. Проверка `sourceKind`
Сравнить:
- `manual_fact` (должен работать);
- `plan` (старый путь ShiftDrawer);
- `manual`;
- `hours`.
Зафиксировать, какой `sourceKind` реально отправляет UI и какой handler принимает.

### T06. Identity сотрудника
Проверить оба варианта:
- `evotorEmployeeUuid` заполнен;
- `evotorEmployeeUuid = NULL` -> identity `staff:<id>`.
**Action:** T01 для каждого случая.
**Ожидание:** в `timesheet_actual_overrides.effective_employee_uuid` то же значение, что `employeeIdentity` в UI; `GET /timesheet` возвращает факт в `actual` для выбранного `staffId`.

### T07. Дубли/предыдущие overrides
**Precondition:** на день уже есть active `plan`, `manual`, `hours`, `manual_fact` для этого сотрудника.
**Action:** сохранить manual_fact через T01.
**Ожидание:** старые `manual_fact`/`plan` помечены `reverted`, новая active-строка ровно одна; факт в `GET /timesheet` один, с новыми минутами.

### T08. Роль пользователя
Проверить T01 от:
- owner;
- manager;
- accountant;
- viewer.
**Ожидание:** owner/manager -> 200; accountant/viewer -> 403.

### T09. День вне плана / без плана
**Action:** T01 на день без `staff_schedule_days`.
**Ожидание:** `200`; факт появляется как внеплановый/ручной.

### T10. Сотрудник только в `staff_members`, не в плане
**Action:** выбрать сотрудника из `ts.employees`, но без schedule row; T01.
**Ожидание:** `200` и факт в `actual`.

### T11. Границы дат
Проверить на:
- первый/последний день месяца;
- 15/16 число (граница half_1/half_2);
- `dayStartHour` 0 и 4;
- таймзона точки.
**Ожидание:** запись попадает в тот же `business_day`, что и `day`.

### T12. Проверка чтения после записи
Сразу после T01:
```text
GET /timesheet?storeUuid=...&month=...
```
Проверить:
- `actual` содержит запись `day/staffId/sourceKind=manual_fact/minutes`;
- `reconciliation` для дня/сотрудника изменился с `plan_only`/`absent` на факт;
- `fromSnapshot=false`.

## 3. Тесты frontend/UI

### T13. ShiftDrawer: «Сохранить часы»
**Precondition:** draft период, день с планом, ShiftDrawer открыт.
**Воспроизведение:**
1. Изменить часы/минуты.
2. Нажать «Сохранить часы».
3. Зафиксировать Network request body/response.
4. Открыть заново.
**Ожидание:**
- запрос `POST /timesheet/actual/override` ушёл;
- `sourceKind === 'manual_fact'`;
- `effectiveStaffId === selected.staffId`;
- `minutesOverride === введённые минуты`;
- ответ 200;
- после reload в ShiftDrawer «В табеле» новые минуты и «ручной факт», а не «факта нет».

### T14. ShiftDrawer: кнопка disabled
Проверить причины disabled:
```text
locked === true
!durationValid
busy === 'override'
```
Зафиксировать, какое условие сработало. Если `locked === true` при draft-периоде — искать причину в `selectedLocked`/`lockedDays`.

### T15. ShiftDrawer: перезапись state после save
Проверить, что `useEffect` не сбрасывает введённые часы до/после отправки:
- до нажатия кнопки;
- после ответа 200;
- после `reloadAll`.
Зафиксировать, что кнопка действительно вызывает `onSaveOverride`.

### T16. DayPanel: «Добавить факт (ручной)»
**Precondition:** draft период.
**Действия:**
1. Открыть день (не карточку сотрудника).
2. Выбрать сотрудника.
3. Ввести часы/минуты.
4. Нажать «Добавить факт».
**Ожидание:** тот же POST, `200`, факт в табеле; кнопка не disabled из-за `locked`/`factStaffId`/`factValid`.

### T17. DayPanel: подсказка блокировки
Проверить, что при `locked=true`:
- показана причина;
- есть кнопка «Открыть период»;
- после открытия периода поля разблокированы без перезагрузки страницы.

### T18. UI-состояние «факт не задан»
После успешного T13/T16:
- исчезает ли «факт не задан»/«факта нет»;
- появляется ли строка `manual_fact`;
- обновляется ли ячейка календаря/таблицы;
- обновляется ли зарплата.

## 4. Тесты расчётов/побочных эффектов

### T19. Зарплата
После manual_fact:
```text
GET /api/admin/payroll?storeUuid=...&month=...&period=...
```
Ожидание: минуты/часы сотрудника учитывают `manual_fact`, `payroll_include=1`.

### T20. Несколько сотрудников в один день
Добавить manual_fact двум сотрудникам; оба должны сохраниться и отображаться отдельно.

### T21. Замена/approval
Проверить, что manual_fact не ломает существующие replacement approvals и не создаёт ложную замену.

## 5. Что фиксировать при провале (диагностический пакет)

Если тест падает, приложить:
```text
1. Точный URL и HTTP method.
2. Request body (без токенов).
3. Response status + body.
4. Значения:
   - period.status (half_1/half_2/month),
   - periods.*.locked,
   - locked/lockedDays/selectedLocked (UI),
   - selected.staffId и evotorEmployeeUuid,
   - sourceKind/minutesOverride.
5. Строку SQL:
   SELECT id, business_day, source_kind, effective_employee_uuid,
          minutes_override, status, reason
   FROM timesheet_actual_overrides
   WHERE store_uuid=? AND business_day=?;
6. Ответ GET /timesheet: actual/reconciliation/periods по этому дню.
7. Console/network screenshot или текст ошибки toast.
```

## 6. Порядок запуска

```text
1. T01 (прямой API) — отделить backend от UI.
2. T02 (с планом) — проверить главный сценарий пользователя.
3. T03/T04 — проверить статусы периодов и stale halves.
4. T05/T06 — sourceKind и identity.
5. T13/T14/T16 — UI-пути ShiftDrawer и DayPanel.
6. T12/T19 — чтение и зарплата.
```

Главный критерий: если T01/T02 проходят, а T13/T16 не проходят — ошибка в UI-состоянии/отправке запроса. Если T01/T02 падают — ошибка в backend-валидации/блокировке/данных.

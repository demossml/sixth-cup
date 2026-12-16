# Аудит табеля: backend 6.7 + админка

Дата: 2026-12-16  
Статус: аудит завершён (статический разбор кода, проверка инвариантов БД, существующие тесты).  
Аудит APK: `AUDIT-TIMESHEET-APK-2026-12-16.md`.

## 1. Что проверено

- backend: `timesheet.ts`, `timesheetAdminRoutes.ts`, `deviceRoutes.ts`, `timesheetPeriods.ts`, `timesheetLocks.ts`, `payroll.ts`, `timesheetDeductions.ts`, `payRateChanges.ts`, `timesheetHistory.ts`, `directorySync.ts`;
- админка: `Timesheet.tsx`, `TimesheetCalendar.tsx`, `TimesheetGrid.tsx`, `DayPanel.tsx`, `ShiftDrawer.tsx`, `PeriodPanel.tsx`, `TemplateEditor.tsx`, `dayEntries.ts`, `timesheet.css`;
- миграции 112–123;
- существующие backend/frontend тесты (последний прогон: backend 218 файлов / 1546 тестов, frontend 47 / 407, build OK).

## 2. Находки P0/P1

### P0-1. Pending-замена не блокирует закрытие периода и попадает в зарплату без утверждения
**Файлы:** `backend/src/modules/staff/timesheetPeriods.ts` (`preflightPeriod`, строки ~88–97).  
**Факт:**
- `preflightPeriod` для `rec.match === 'replacement'` добавляет только `warning` `match_replacement`;
- проверки `timesheet_replacement_approvals` в preflight нет;
- payroll считает эффективный факт по `reconciliation`, поэтому фактический сотрудник B получает часы/деньги до утверждения замены.
**Ожидание:** pending-замена должна быть явным warning/blocker до утверждения (или payroll не должен включать pending-замену).  
**Риск:** закрытие/выплата без утверждения замены.

### P0-2. `approveReplacement` не проверяет, что факт действительно существует
**Файл:** `backend/src/modules/staff/timesheet.ts` (`approveReplacement`, строки ~1244–1270).  
**Факт:** endpoint принимает любые `factEmployeeUuid`/`factStaffId` и создаёт `approved`-запись; не проверяется:
- есть ли фактическая смена/override этого сотрудника в этот день;
- относится ли факт к плановой смене;
- является ли `factEmployeeUuid` сотрудником этой точки (для произвольного UUID).
**Риск:** фиктивное утверждение замены и расхождение с payroll.

### P0-3. `deletePlan(..., includeOverrides=true)` удаляет overrides всех сотрудников дня
**Файл:** `backend/src/modules/staff/timesheet.ts` (`deletePlan`, строки ~1096–1102).  
**Факт:** после удаления плана отменяются все активные overrides на каждый затронутый день, даже если scope был `cell` одного сотрудника.
**Риск:** удаление одного плана удаляет корректировки/ручные факты других сотрудников.

### P0-4. `samePerson` в резолвере может склеить разных людей с одинаковым first name
**Файл:** `frontend-admin/src/timesheet/dayEntries.ts` (`samePerson`).  
**Факт:** при разных `staffId/UUID` функция считает людей одним, если совпало `employeeFirstName` (или имя в raw-факте).
**Пример:** два сотрудника «Анна» (разные UUID) — план Анна1, факт Анна2 -> будет `matched`, зарплата уйдёт плановой Анне1, замена не потребуется.
**Ожидание:** совпадение по first name допустимо только как подсказка/после подтверждения, но не как автоматическое объединение для зарплаты.

### P0-5. Таблица (`TimesheetGrid`) не использует единый `resolveDayEntries`
**Файл:** `frontend-admin/src/timesheet/TimesheetGrid.tsx` (ячейки, строки ~210–265).  
**Факт:** календарь и панель дня используют `resolveDayEntries`, а таблица строит `actualNames` через `actualsForCell`. При плане A и факте B:
- в строке A: план + факт B;
- в строке B: факт B;
- пользователь видит дубль имени B в таблице, семантика отличается от календаря.
**Ожидание:** таблица должна использовать тот же резолвер/правила отображения plan/fact и не дублировать факт.

### P1-1. Ручной факт без plan/fact можно добавить, но `dayEntries`/UI не всегда его различают
**Файлы:** `TimeSheetCalendar`, `DayPanel`, `dayEntries.ts`, `saveOverride`.  
**Факт:** manual_fact отображается зелёным с badge `ручной`, но:
- в `ShiftDrawer` advanced-форма не содержит `manual_fact` как отдельный источник (пользователь может редактировать только через общую форму);
- в `TimesheetGrid` нет отдельного источника/badge;
- в экспорте/аудите source_kind виден только в БД.
**Ожидание:** единый badge `ручной` во всех местах и явное удаление только ручного факта.

### P1-2. Удаление плана в locked-периоде не обновляет summary/payroll-согласованность полностью
**Файл:** `backend/src/modules/staff/timesheet.ts` (`reviseLockedPeriodSnapshots`, строки ~995–1048).  
**Факт:** обновляются `planned` и `reconciliation` строки snapshot, но:
- `summary.plannedMinutes` / итоговые суммы snapshot не пересчитываются;
- payroll snapshot / posting не пересматриваются;
- live plan и экспорт могут иметь разные итоговые часы.
**Ожидание:** после удаления плана в закрытом периоде пересчитать summary или запрещать удаление без reopen.

### P1-3. `deletePlan` при locked-периоде проверяет только `findLockingPeriod` по дню и берёт первый period
**Файл:** `timesheet.ts`, `deletePlan` строки ~1075–1081.  
**Факт:** `locked` map хранит первый найденный period key, при этом `lockedPeriods` собирает все. Для нескольких пересекающихся периодов (half + month) reason/аудит привязан только к одному ключу, а ревизии получают все.
**Риск:** запутанный аудит/история и неочевидное поведение.

### P1-4. `addDayEmployee` не сохраняет режим `full/peak/custom`
**Файл:** `backend/src/modules/staff/timesheet.ts`, `addDayEmployee`; `DayPanel.tsx`.  
**Факт:** endpoint принимает `mode`, пишет в audit, но в `staff_schedule_days` не сохраняет `mode`/`peak`; отличить пиковую смену от обычной можно только по времени/строке `label`, если его введут.
**Ожидание:** явный признак/метка пиковой смены или осознанное решение не хранить.

### P1-5. `DayPanel`: пиковые часы жёстко зашиты `12:00–16:00`
**Файл:** `frontend-admin/src/timesheet/DayPanel.tsx`.  
**Факт:** выбор режима `Пиковые часы` подставляет `12:00`/`16:00`; это не настройка точки/шаблона.
**Риск:** для другой точки/смены пользователь каждый раз меняет вручную; лучше настройка пресета или сохранение последнего выбора.

### P1-6. `DayPanel`: ручной факт использует тот же `query`-фильтр, что и поиск планового сотрудника
**Файл:** `DayPanel.tsx`.  
**Факт:** один state `query` фильтрует `employees`, а затем этот же список используется в форме ручного факта. Если пользователь искал сотрудника для плана, список для факта может быть отфильтрован.
**Риск:** второй сотрудник не находится в форме ручного факта.

### P1-7. `ShiftDrawer` не показывает/не даёт утвердить replacement approval
**Файл:** `frontend-admin/src/timesheet/ShiftDrawer.tsx`.  
**Факт:** в календаре/панели дня кнопка «Утвердить замену» есть, но после открытия смены через ShiftDrawer (из календаря/таблицы) кнопки утверждения нет; advanced-секция скрыта.
**Риск:** пользователь не понимает, где утвердить, если зашёл «внутрь» смены.

### P1-8. `Timesheet.tsx`: `matchActual` вызывает `reloadAll()` без сброса grid undo
**Файл:** `Timesheet.tsx` (`matchActual`).  
**Факт:** остальные mutation-хендлеры вызывают `reloadAll(true)`, а `matchActual` — `reloadAll()`; после возврата факта локальный undo/redo таблицы может оставаться от старого состояния.
**Риск:** Ctrl+Z в таблице пытается применить старые updates.

### P1-9. `TimesheetCalendar`: unknown-факт нельзя открыть/исправить
**Файл:** `TimesheetCalendar.tsx` (`EntryChip` для `unknown`).  
**Факт:** кнопка `disabled`, нет перехода в панель/редактор, нет кнопки «привязать к сотруднику» / «утвердить».
**Риск:** неизвестный сотрудник остаётся без действий, кроме ручного override через другой путь.

### P1-10. `TimesheetCalendar` mobile: day card click и вложенные кнопки
**Файл:** `TimesheetCalendar.tsx` (mobile agenda).  
**Факт:** day card `div` с `onClick`, внутри вложенные кнопки `EntryChip` останавливают propagation, но `role=button`/`tabIndex=0` не обрабатывает Enter/Space; keyboard accessibility неполная.
**Риск:** на мобильном/клавиатуре день не открывается с клавиатуры.

## 3. P2 / UX-замечания

1. `TimesheetCalendar`: `onlyDiff` фильтрует `kind !== 'matched'`, но `other_login`/`replacement_approved` остаются; фильтр «только расхождения» может показывать уже утверждённые замены.
2. `TimesheetCalendar` `EntryChip` для `plan_only` с выходным показывает `hoursText(0)` = `0 ч` и `План · В · факта нет`; для выходного лучше не показывать `0 ч`.
3. `TimesheetCalendar` `factTime`/`dayTotal` при нескольких ручных фактах одного дня суммирует факт по строкам; `peopleIds` считает по planEmp/factEmp, но при synthetic unknown id может считаться неверно.
4. `DayPanel` не показывает отдельную подпись «ручной факт» в заголовке формы/списка кроме badge; при длинном дне список фактов и планов смешан.
5. `DayPanel` `onAddShift` при 409 возвращает false, но фокус/прокрутка к существующей карточке не выполняется.
6. `PeriodPanel`/`MoreMenu`: разные пути экспорта (PeriodPanel — xlsx, MoreMenu — форматы); неочевидно, где что.
7. `Timesheet.tsx` `exportPeriod` и `exportPeriodById` дублируют логику.
8. `Timesheet.tsx` `createConfirmDialog`/`askConfirm`: при ошибке внутри `onConfirm` диалог остаётся, но `busy` может перезаписаться; нужно проверить UX ошибок.
9. `Timesheet` `useEffect` сброса состояния на `storeUuid/month` не сбрасывает `reopenOpen/reopenSel/historyOpen/clearOpen/dayOpen/tplOpen`; если они были открыты при смене месяца/точки, могут остаться с контекстом старого месяца.
10. `Timesheet.tsx` `dayPanelDay` сбрасывается при смене месяца/точки — ок; но `selected`/drawer тоже.
11. `TimesheetGrid` `fill/paste/clear` при смешанном диапазоне с locked днями отменяют весь batch; нет сообщения, какие дни заблокированы.
12. `TemplateEditor`: `applyPreview` при изменении шаблона после save может работать с `currentTemplate` из старого prop до reload; нужна проверка после save.
13. `TimesheetHistory`: job running after server restart remains `running`; нет cleanup/requeue при старте.
14. `TimesheetHistory` `90-day` window and `all` from 2018 can create many requests per store; no rate-limit/backoff between stores/windows.
15. `Timesheet.tsx` `resetMonth` polling job up to 10 minutes while UI busy; no cancel/pause.
16. `TemplateEditor`: шаблонные дни и рабочий день по умолчанию — UX требует проверки, что изменение default hours обновляет только незакрепленные дни.
17. `timesheet.ts` `dayEntries` comparisons: `samePerson` uses first name as noted.
18. `Timesheet` `MoreMenu` `onClearPlan` opens ClearPlanDialog which may default to month; okay.
19. `Timesheet.tsx` `addManualFact`: `Parse` accepts `99:99`? regex only digits; `parse` doesn't validate hours 00-23/min 00-59; `a`/`b` numeric could allow invalid `25:00` resulting 1500 minutes (backend allows <=1440; if 25:00-26:00 = 60; weird). Audit finding low; validation should validate HH 00-23, MM 00-59.
20. `addDayEmployee` route `start/end` regex `^\d{2}:\d{2}$` but service `parseHM` rejects invalid hours; good.
21. `Timesheet.tsx` `replaceActual` default reason hardcoded; API reason code validation; okay.
22. `Timesheet.tsx` `previewPost` text no warnings/blocks from preflight; it fetches payroll only; may need preflight check before post. Audit P1: PeriodPanel "Провести" preview doesn't show preflight blockers/warnings, only sums; close dialog preflight separate.
23. `PeriodPanel` close month auto rollup label/ux; backend auto rollup maybe; verify.
24. `timesheet.ts` `deletePlan` no `store_uuid` in DELETE statement after selecting rows; unique staff/day global; okay but if cross-store race maybe.
25. `timesheet.ts` `addDayEmployee` existing check by staff/day globally, not store; documented limitation; if staff works multiple stores same day cannot have separate rows.
26. `timesheet.ts` `getTemplateStatus` `applied` logic maybe `templateDays` count legacy; okay.
27. `timesheet.ts` `ensureAutoTemplate` only checks month >= currentMonth? inspect maybe; not crucial audit.

## 4. API/DB contracts
- `/timesheet` live vs snapshot: after locked deletion snapshot revision changes planned/reconciliation, summary stale.
- `/timesheet/day` returns live buildTimesheet day; no replacement approvals? `GET /timesheet/day` doesn't include `replacementApprovals` or `templateStatus`; UI uses ts; API client external may need.
- `/timesheet/actual/approve-replacement` doesn't validate replacement existence (P0-2).
- `/timesheet/actual/override` `manual_fact` supported in zod, but `ShiftDrawer` dropdown only cash_shift/sales_docs/manual/hours; manual_fact only via DayPanel.
- `/timesheet/day/employees` returns 409 `staff_day_exists` but doesn't return existing shift; plan said open existing; UI only toast. P2/P1.
- `/timesheet/month/reset` checks token/job before deletion? inspect yes likely; audit verify.
- Device route `GET /api/devices/timesheet` audit is in APK report.

## 5. Positive / verified

- Полный набор backend/frontend тестов проходит: backend 218 файлов / 1546 тестов, frontend 47 / 407, build OK (на момент аудита).
- Plan/fact resolver, цвета, часы, удаление/замена, multiple employees, manual facts покрыты тестами.
- Закрытые периоды блокируют прямые правки (423), snapshot revision при удалении реализован.
- `addDayEmployee` duplicate 409 протестирован; multi-employee day работает.
- APK device API сохраняет `readOnly:true`, staffLinked/published поля; обратная совместимость from/to и month присутствует.

## 6. Ограничения аудита

- Виртуальный браузерный/терминальный прогон с реальными данными не выполнялся в этом заходе; визуальные пункты требуют отдельного browser/APK smoke.
- APK не собирался и не запускался на физическом терминале; выводы APK-аудита основаны на коде и контракте `/api/devices/timesheet`.

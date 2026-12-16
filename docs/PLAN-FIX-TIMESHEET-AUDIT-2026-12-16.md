# Подробный план исправления всех ошибок аудита табеля

Дата: 2026-12-16  
Основание:
- `AUDIT-TIMESHEET-ADMIN-2026-12-16.md`
- `AUDIT-TIMESHEET-APK-2026-12-16.md`
- `MATRIX-TIMESHEET-AUDIT-2026-12-16.md`

Порядок: сначала P0 backend/админка, затем P1, затем P2 и APK.  
Все изменения backend `/api/devices/timesheet` - только аддитивные.

---

# 1. P0 - критические исправления

## P0-1. Pending-замена должна блокировать закрытие/проведение периода

**Где:**
- `backend/src/modules/staff/timesheetPeriods.ts` (`preflightPeriod`, `closePeriod`, `postPeriod`)
- `backend/src/modules/staff/timesheet.ts` (`listReplacementApprovals`)
- `frontend-admin/src/timesheet/PeriodCloseDialog.tsx`, `PeriodPanel.tsx`

**Что сделать:**
1. В `preflightPeriod`:
   - для каждого `rec` с `match='replacement'` в диапазоне периода проверять наличие approved-записи:
     `SELECT id FROM timesheet_replacement_approvals WHERE store_uuid=? AND day=? AND plan_staff_id=? AND status='approved'`
   - если записи нет — добавлять **blocker** `replacement_pending` с `day`, `staffId`, `employeeName`.
2. В `postPeriod`:
   - повторить проверку перед созданием posting;
   - при pending вернуть `409 replacement_pending`, чтобы обойти UI было нельзя.
3. В payroll-предпросмотре:
   - показывать предупреждение `Есть неутверждённые замены` для affected rows;
   - выплата не создаётся до approve (за счёт блокировки close/post).
4. В UI:
   - `PeriodPanel` и `PeriodCloseDialog` явно показывают blocker «Есть неутверждённая замена: день / Владислав → Иван»;
   - кнопка «Провести»/«Закрыть» недоступна до утверждения.

**Тесты:**
- pending replacement -> close 409, post 409;
- approve -> close/post 200;
- payroll не проводит pending;
- блокировка снимается после approve.

---

## P0-2. Валидировать `approveReplacement`

**Где:** `backend/src/modules/staff/timesheet.ts` (`approveReplacement`), `timesheetAdminRoutes.ts`.

**Что сделать:**
1. Проверять:
   - `planStaffId` существует, active и принадлежит точке (`activeStoreStaff`);
   - на `day` есть плановая строка (`staff_schedule_days`) этого сотрудника;
   - на `day` существует фактическая запись/строка, соответствующая `factStaffId`/`factEmployeeUuid` (из `buildTimesheet` `actual`/`rawActual`/`reconciliation`), иначе `409 replacement_not_found`;
   - `factEmployeeUuid` неизвестного типа допустим только если реально присутствует в факте дня;
   - повторное утверждение идемпотентно (upsert), но с проверкой существования.
2. Аудит: писать `replacement.approve` с фактом, планом, reasonCode, by.
3. В API возвращать `factEmployeeUuid`, `planStaffId`, `status`, `approvedAt`.

**Тесты:**
- несуществующий факт/чужой сотрудник -> 409;
- правильная замена -> 200;
- повтор -> 200 без дубля;
- закрытый день -> 423.

---

## P0-3. `deletePlan(includeOverrides=true)` не должен удалять чужие overrides

**Где:** `backend/src/modules/staff/timesheet.ts` (`deletePlan`), `frontend-admin/src/timesheet/ClearPlanDialog.tsx`.

**Что сделать:**
1. Определить точный scope overrides:
   - `cell`: only active overrides на `day`, относящиеся к удаляемому сотруднику (`effective_employee_uuid` или `original_employee_uuid` = identity staff);
   - `employee_month`: overrides этого сотрудника за месяц;
   - `day`/`month`: явно все active overrides за выбранные дни/месяц, с показом количества в UI.
2. Не удалять overrides, если их scope не совпадает.
3. В `deletePlan` возвращать `overridesReverted` и список `overrideIds`.
4. В UI `ClearPlanDialog` показывать: «Будет отменено N корректировок только выбранного сотрудника/дня».
5. Аудит каждой отменённой записи с reason/scope.

**Тесты:**
- plan A + manual fact B same day; delete plan cell A without includeOverrides -> факт B жив;
- includeOverrides on cell A -> overrides A отменены, B жив;
- includeOverrides on day/month -> отменяются все overrides соответствующих дней/месяца.

---

## P0-4. `samePerson` не должен склеивать разных сотрудников по first name

**Где:** `frontend-admin/src/timesheet/dayEntries.ts` (`samePerson`).

**Что сделать:**
1. Автоматически считать одним человеком только:
   - совпадение `staffId/employeeIdentity`; или
   - точное совпадение нормализованного полного ФИО (`name`).
2. Совпадение только `firstName`:
   - НЕ объединять автоматически;
   - возвращать `kind: 'replacement'` + `sameNameHint: true` / `candidateEmployee`;
   - в UI показывать подсказку «Похоже, это тоже Анна?» с кнопкой «Считать тем же сотрудником» (создаёт override `worked_under_other_login`).
3. Зарплата всегда привязана к `salaryEmp` из подтверждённого факта; при разных UUID без approve зарплата не должна уходить плановому сотруднику автоматически.

**Тесты (`dayEntries.test.ts`):**
- разные Ивановы с одинаковым first name `Анна` -> replacement, не matched;
- одинаковое полное ФИО + разные UUID -> требуется подтверждение (не тихое объединение);
- один UUID -> matched;
- после `other_login` -> one matched.

---

## P0-5. Таблица должна использовать единый `resolveDayEntries`

**Где:** `frontend-admin/src/timesheet/TimesheetGrid.tsx`.

**Что сделать:**
1. Убрать независимое вычисление `actualNames` в ячейках.
2. Для каждого дня/сотрудника брать `resolveDayEntries(ts, day)` и сопоставлять:
   - matched/other_login -> одна строка plan+fact;
   - replacement -> две подписи plan/fact (без дубля B в строке A и B);
   - fact_only -> отдельная строка/пометка;
   - unknown -> отдельная строка.
3. Цвета и часы брать из тех же полей (`planMinutes`, `factMinutes`, `hoursText`).
4. `onlyDiff` применять через тот же `kind`.

**Тесты:**
- `plan A / fact B` — в таблице нет двух одинаковых имён B в разных местах без смысла;
- grid и calendar показывают одинаковые plan/fact/часы;
- browser smoke: сравнить календарь и таблицу по одному дню.

---

# 2. P1 - backend/админка

## P1-1. Ручной факт: единый badge/source во всех экранах
- `ShiftDrawer`: показывать `manual_fact` badge, разрешить удаление/редактирование только ручного факта; advanced-форма не должна подменять sourceKind на manual без явного действия.
- `TimesheetGrid`: badge `ручной` и источник.
- `DayPanel`: отдельный state поиска для формы «Добавить факт» (не общий `query` с формой плана).
- backend `saveOverride`/`revertOverride` аудит sourceKind и reason.

**Тесты:** UI-подпись `ручной`, удаление ручного факта не трогает кассовый/план.

## P1-2. Согласованность snapshot после удаления в locked-периоде
- В `reviseLockedPeriodSnapshots` пересчитывать `summary.plannedMinutes` (и day-totals) после удаления plan rows.
- Если payroll/snapshot зависят от плана — пересчитывать или запретить удаление без reopen.
- Добавить тест: delete locked -> snapshot summary/export совпадают с live.

## P1-3. `deletePlan` locked periods: аудит всех периодов
- Возвращать/писать в audit `period_keys: [...]`, а не один `period_key`.
- В UI показывать: «будут затронуты half_1 + month».

## P1-4. Сохранять режим смены `full/peak/custom`
- Миграция `124_timesheet_shift_mode.sql`:
  - `ALTER TABLE staff_schedule_days ADD COLUMN schedule_mode TEXT;`
  - `ALTER TABLE staff_schedule_days ADD COLUMN schedule_tag TEXT;`
  - таблица `store_timesheet_shift_defaults(store_uuid PRIMARY KEY, peak_start_hm TEXT DEFAULT '12:00', peak_end_hm TEXT DEFAULT '16:00', updated_at INTEGER)`.
- `addDayEmployee` сохраняет `schedule_mode`, `label/tag`.
- `DayPanel` берёт peak preset из настроек точки, а не hardcode 12–16.
- Календарь/панель показывают badge `пик` для peak.

## P1-5. `ShiftDrawer`: утверждение замены
- Передавать в `ShiftDrawer` `DayEntry`/approvalStatus.
- В блоке «Фактически работал» показывать статус `pending/approved` и кнопку «Утвердить замену» (плюс «Считать другим логином»).
- После approve обновить через `reloadAll(true)`.

## P1-6. `matchActual` и grid undo
- Заменить `reloadAll()` на `reloadAll(true)` в `matchActual`.
- Проверить все mutation-хендлеры на `reloadAll(true)`.

## P1-7. Unknown-факт: действия
- В `TimesheetCalendar` и `DayPanel` для `kind='unknown'`:
  - кнопка «Привязать к сотруднику» (выбор сотрудника -> `replaceDayActual`/approval);
  - кнопка «Открыть ручную корректировку».
- Не оставлять `disabled` карточку без действий.

## P1-8. PeriodPanel: preflight и проведение
- Перед `postPeriod` получать `preflightPeriod`.
- Показывать blockers/warnings, суммы payroll.
- При blockers проводить нельзя.
- Pending replacement -> blocker.

## P1-9. Сброс всех открытых диалогов при смене точки/месяца
- В `Timesheet.tsx` effect `[storeUuid, month]`:
  - сбрасывать `reopenOpen`, `reopenSel`, `historyOpen`, `clearOpen`, `dayOpen`, `tplOpen`, `periodOpen`, `historyId`, `confirmRequest`.
- Проверить browser-тестом переключение месяца при открытой панели дня.

## P1-10. Валидация времени ручного факта
- `addManualFact`:
  - regex `^(?:[01]\d|2[0-3]):[0-5]\d$`;
  - `end > start`;
  - ошибка понятным текстом.

## P1-11. P2-ошибки админки (закрыть в том же цикле)
1. `onlyDiff`: исключать/корректно обрабатывать approved replacements; не показывать «расхождение» как проблему.
2. `plan_only` для выходных: не показывать `0 ч`, показывать `В/ОТ/Б`.
3. `peopleIds`/day total: единый подсчёт уникальных сотрудников plan/fact.
4. `DayPanel`: после дубликата 409 прокрутить/открыть существующую карточку сотрудника.
5. Унифицировать экспорт: одна функция `exportPeriod` для PeriodPanel/MoreMenu; форматы и подписи согласованы.
6. `ConfirmDialog`: не терять ошибку при `onConfirm`; корректный loading/error.
7. `TimesheetGrid`: при paste/fill/clear по диапазону с locked днями показывать, какие дни пропущены, либо отменять с понятным сообщением.
8. `TemplateEditor`: после save использовать returned `id`/template, не старый `templates` prop; сбрасывать preview.
9. `TimesheetHistory`: при старте backend помечать зависшие `running` jobs как `failed/interrupted` или возобновлять; backoff между окнами/точками.
10. `resetMonth`: прогресс-бар и cancel/понятный таймаут вместо одного `busy`.
11. `TimesheetCalendar` mobile: keyboard activation (Enter/Space) для day card (`onKeyDown`).
12. `TemplateEditor`: проверить, что смена default hours не перезаписывает вручную изменённые дни.
13. `PeriodPanel`/`MoreMenu`: подписи экспорта и статусов без технических терминов.
14. `Timesheet.tsx`: убрать дублирующие `exportPeriod`/`exportPeriodById` (оставить один helper).

---

# 3. APK Эвотор

## APK-1. Часы и минуты в `dayText`
- `MainActivity.dayText`:
  - если минуты `:00` -> `09–18`;
  - иначе `09:30–18:45`;
  - показывать `9 ч` / `8,5 ч` в ячейке/дне.
- `ShiftApi.TsDay` уже хранит from/to; форматировать.

## APK-2. Plan/fact names, colors, legend, approval
- После additive DTO:
  - `storeName` в `TimesheetPage`;
  - `employeeName` вывести в шапке;
  - day fields: `approvalStatus`/`replacementPending`, `sourceKind`, `overrideReason`;
  - APK показывает:
    - план/факт разными цветами/подписями;
    - при замене: `План: Владислав` / `Факт: Иван` + статус `Требует утверждения`/`Утверждена`;
    - ручной факт badge;
    - легенда цветов;
    - часы в едином формате.

## APK-3. Device DTO и фильтры
- `GET /api/devices/timesheet`:
  - фильтровать reconciliation-дни по `fromQ/toQ` (сейчас нет);
  - исправить `scheduleStatus` по явной карте:
    - есть `preliminary/draft` -> preliminary;
    - `work/off/approved/vacation/sick` -> approved/complete;
  - добавить поля additive:
    - `storeName` (уже есть в корне; добавить в `TimesheetPage`/парсинг);
    - `days[].approvalStatus`, `replacementPending`;
    - `days[].actual[].sourceKind` уже есть - парсить в APK;
    - `days[].actual[].overrideReason` уже есть - парсить.
- Проверить старый APK: поля не удалять/не переименовывать.

## APK-4. Совместимость и проверка на терминале
- Backend выкладывается первым, только additive.
- Собрать новый APK versionCode; установить вместе со старым APK на тестовом терминале.
- Проверить:
  - from/to и month;
  - published/unpublished;
  - staffLinked=false;
  - длинные имена и минуты;
  - замену pending/approved;
  - ручной факт;
  - offline/500/retry;
  - отсутствие цветов/полей в старом APK без падения.
- Если терминала нет — эмулятор/логи + скриншоты.

---

# 4. Фазы внедрения

## Фаза 0. Защитные тесты (до изменений)
- Добавить падающие тесты-репродукции:
  - pending replacement close/post;
  - approve arbitrary fact;
  - deletePlan includeOverrides scope;
  - two namesakes first name;
  - grid duplicate plan/fact;
  - from/to reconciliation leak;
  - APK `dayText` minutes;
  - APK parse source/approval.
- Зафиксировать baseline.

## Фаза 1. P0 backend
- `approveReplacement` validation.
- preflight/post replacement blocker.
- deletePlan override scope + snapshot summary.
- миграция/функции только необходимые.

## Фаза 2. P0 frontend
- `dayEntries.samePerson` + candidate confirmation UI.
- `TimesheetGrid` unified resolver.
- UI блока pending replacement в PeriodPanel/Dialog/ShiftDrawer.

## Фаза 3. P1 backend/frontend
- manual_fact badge/поиск/ShiftDrawer approval.
- snapshot audit/periodKeys.
- schedule_mode/peak settings (миграция 124).
- matchActual reset, unknown actions, PeriodPanel preflight, dialogs reset, time validation.
- P2-список админки.

## Фаза 4. Device API + APK
- additive DTO + filters/status.
- APK `ShiftApi`/`MainActivity`.
- unit tests парсинга/форматирования + terminal smoke.
- деплой backend -> APK.

## Фаза 5. Финальный регресс
- Все P0 закрыты.
- P1/P2 закрыты или явно приняты.
- Backend/frontend/APK tests + browser + terminal.
- Обновить `AUDIT-FIX-REPORT-2026-12-16.md`.

---

# 5. Обязательные тесты

### Backend
- Approval/pending/period lock/post/preflight.
- deletePlan scopes and overrides.
- snapshot summary after locked delete.
- addDayEmployee mode persistence.
- manual_fact multiple/delete.
- device from/to reconciliation filter and scheduleStatus.
- additive JSON contract old fields.

### Frontend
- `dayEntries.test.ts`: namesakes, matched, replacement, approval, other_login, fact_only.
- Grid/Calendar same resolved entries.
- DayPanel modes peak/full/custom, duplicate employee message.
- ShiftDrawer approval.
- PeriodPanel preflight blockers.
- Time validation.
- Browser smoke at 1440/1280/1024/375.

### APK
- `parseTimesheet` fields + nullable/new fields;
- `dayText` minutes (`09:30–18:45`);
- `dayLong` plan/fact/approval/manual/hours;
- `from/to` filter backend test;
- old APK fixture JSON parse.

---

# 6. Критерии приёмки

1. Pendings не закрывают/не проводят период и не платятся без approve.
2. Approve принимает только реальный факт.
3. Удаление плана не задевает чужие overrides.
4. Два разных сотрудника с одинаковым first name не склеиваются.
5. Календарь, панель дня, таблица и APK показывают одинаковые plan/fact/часы/имена.
6. Ручной факт, касса, замены и other-login различаются source/badge.
7. Snapshot/экспорт/payroll согласованы после locked-операций.
8. APK не теряет минуты, показывает часы/имена/статус, не ломает старый APK.
9. Все тесты/сборки/browser/terminal проверки зелёные.

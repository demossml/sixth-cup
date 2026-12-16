# Отчёт о выполнении плана исправлений аудита табеля

Дата: 2026-12-16

## Выполнено

### P0
- `preflightPeriod`: pending-замена теперь blocker `replacement_pending`.
- `postPeriod`: повторная проверка `replacement_pending` -> `409`.
- `approveReplacement`: проверка plan-строки, реального факта дня, plan/fact identity; `409 replacement_not_found`; тесты.
- `deletePlan(includeOverrides)`: scope по сотруднику/дню/месяцу; учитывает `original_employee_uuid`; не удаляет чужие overrides.
- `reviseLockedPeriodSnapshots`: пересчёт `summary.plannedMinutes`.
- audit удаления содержит список затронутых `lockedPeriods`.
- `dayEntries.samePerson`: автосовпадение только по identity или полному ФИО; first-name совпадение -> `sameNameHint`, не объединяется.
- `TimesheetGrid`: переведён на `resolveDayEntries`, убран дубль plan/fact из таблицы.
- `ShiftDrawer`: показывает approval статус и кнопки «Утвердить замену» / «Другой логин»; same-name hint.
- `PeriodPanel`/`previewPost`: preflight проверяется до открытия подтверждения проведения; блокеры запрещают проведение.

### P1/инфраструктура
- `addDayEmployee` сохраняет `schedule_mode`/`schedule_tag`; миграция `124_timesheet_shift_mode.sql`.
- Добавлены `GET/PUT /timesheet/shift-defaults`, `GET /timesheet` возвращает `shiftDefaults`.
- `DayPanel`: peak-часы берутся из настроек точки; форма ручного факта использует полный список сотрудников; `sameNameHint`.
- `ShiftDrawer`: approval UI; reset dialogs при смене точки/месяца; `matchActual` сбрасывает grid undo.
- `addManualFact`: строгая валидация `HH:MM`.
- `TimesheetCalendar`: `onlyDiff` не показывает approved replacement; plan-only выходной без `0 ч`; keyboard Enter/Space для mobile day card.
- Тесты backend/фронтенда обновлены/добавлены.

### APK / device API
- `GET /api/devices/timesheet`: reconciliation фильтруется по `from/to`; `scheduleStatus` исправлен; добавлены additive `planEmployeeName`, `approvalStatus`, `replacementPending`.
- `ShiftApi.kt`: парсинг `storeName`, `actualMinutes`, `sourceKind` (manual/manual_fact), `planEmployeeName`, `approvalStatus`, `replacementPending`, `manualFact`.
- `MainActivity.kt`: `dayText` сохраняет минуты (`09:30–18:45`); `dayLong` показывает имя плана, часы плана/факта, ручной факт, approval статус; используется `storeName`/`employeeName` из API.
- APK: `:app:compileDebugKotlin` и `:app:testDebugUnitTest` прошли.

## Осталось / принято как следующий этап
- P1-7: отдельные действия для unknown-факта в календаре/панели (кнопка «Привязать к сотруднику»).
- P1-1: единый badge `ручной` в `TimesheetGrid` и advanced-форме `ShiftDrawer` для `manual_fact`.
- P1-4: UI-настройка peak-пресета в `TimesheetSettings` (API уже есть).
- P2: дедупликация экспорта, ConfirmDialog error UX, locked-range paste messaging, cleanup зависших history jobs, cancel/прогресс `resetMonth`, история rate-limit/backoff.
- APK: цвета/легенда plan/fact в самом APK и проверка на физическом терминале/эмуляторе (в этой среде запущены compile/unit-тесты APK).

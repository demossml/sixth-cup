# Исследование ошибок бизнес-логики табеля и календаря

Дата: 2026-12-15
Статус: исследование завершено; production-код не изменялся.

## 1. Что исследовалось

Проверена вся цепочка:
`Timesheet UI / Calendar / Grid / ShiftDrawer / QuickReplaceBar / ClearPlanDialog`
→ админские API `/timesheet/*`
→ `timesheet.ts` (`buildTimesheet`, `applyOverrides`, `saveOverride`, `replaceDayActual`, `deletePlan`)
→ `staff_schedule_days`, `timesheet_actual_overrides`, `cash_shifts`, `cash_operations`, `timesheet_periods`, `timesheet_period_snapshots`.

Воспроизведение выполнялось на изолированной временной SQLite-БД с сотрудниками A (Анна), B (Борис), C (Виктор), сырыми сменами Эвотора и плановыми сменами. После каждого действия проверялись API, строки БД, `buildTimesheet` (`planned`, `rawActual`, `actual`, `reconciliation`) и код отображения календаря/таблицы.

## 2. Подтверждённые ошибки

### P0-1. Повторная замена без сырого факта накапливает несколько active manual-override

**Файлы:**
- `backend/src/modules/staff/timesheet.ts`: `saveOverride` (~735-741), `applyOverrides` (~269-349)

**Воспроизведение:**
1. День без сырого факта, план на A.
2. Заменить фактического сотрудника A → B (создаётся `manual` override).
3. Заменить B → C.

**Фактический результат:**
- в `timesheet_actual_overrides` две активные записи:
  - `Борис`, 540 минут, `status='active'`;
  - `Виктор`, 540 минут, `status='active'`.
- `buildTimesheet.actual` содержит **обе** строки:
  - Борис 540 минут;
  - Виктор 540 минут.
- `reconciliation` содержит двух разных сотрудников с `match='unscheduled'`, у обоих `actualMinutes=540`.

**Причина:**
- `saveOverride` отменяет предыдущие active-overrides только при `sourceKind !== 'manual' && sourceKind !== 'hours'`. Для `manual`/`hours` старая запись остаётся active.
- `applyOverrides` добавляет **все** active manual/hours-overrides отдельными строками, без дедупликации по дню/сотруднику.

**Влияние:** двойной/тройной фактический факт, неверные часы, неверная зарплата, старые имена в интерфейсе. Это подтверждает симптом «меняю, но старые данные остаются».

### P0-2. После замены фактического работника план и факт показываются как два разных сотрудника

**Файлы:**
- `backend/src/modules/staff/timesheet.ts`: `buildTimesheet` reconciliation (~458-529), `applyOverrides` (~269-349)
- `frontend-admin/src/timesheet/QuickReplaceBar.tsx` (~31-47, 60-77)
- `frontend-admin/src/timesheet/ShiftDrawer.tsx` (~30-70, 110-155)
- `frontend-admin/src/timesheet/TimesheetCalendar.tsx` (~46-59, 97-125)

**Воспроизведение:**
1. План: A (Анна), сырой факт Эвотора: A.
2. Заменить фактического работника A → B (Борис).

**Фактический результат в `buildTimesheet`:**
- строка A:
  - `planStatus='work'`;
  - `match='replacement'`;
  - `actual=[]`;
  - `rawActual=['Анна']`;
  - `overrideMinutes=-540`.
- строка B:
  - `planStatus=null`;
  - `match='unscheduled'`;
  - `actual=['Борис']`;
  - `actualMinutes=540`.

**Что видит UI:**
- в календаре:
  - чип A с плановым временем `09–18` и значком замены;
  - отдельный чип B с пустым временем и точкой факта;
- в `QuickReplaceBar` для выбранной строки A:
  - `effActual = recA.actual` пустой;
  - fallback идёт на `rawActual` дня (`Анна`) - показывается `Факт: Анна`;
  - select «Кто фактически работал» может остаться на A;
- в `ShiftDrawer` для выбранной строки A:
  - «Эффективный факт: нет»;
  - fallback `rawRows` показывает сырой факт `Анна`;
  - `quickStaffId` берётся из `rec.actual[0] ?? rec.rawActual[0]` → снова A.

**Причина:**
- effective-факт переносится на B, а план A остаётся отдельной строкой;
- UI ищет факт в `rec` выбранного сотрудника, а не в эффективных фактах дня;
- для строки плана A эффективный факт пустой, хотя фактически на смене был B.

**Влияние:** пользователь выбирает фактического работника, но в ячейке/редакторе продолжает видеть старого A и отдельный «непонятный» чип B. Это второй прямой источник симптома «кто работал, тот должен работать».

### P0-3. Режим `all_day` заменяет сессии всех сотрудников дня, а не выбранного сотрудника

**Файл:**
- `backend/src/modules/staff/timesheet.ts`: `replaceDayActual` (~1020-1067)

**Воспроизведение:**
1. В один день есть две сырые сессии:
   - A `sess-a2` 14:00-18:00;
   - B `sess-b` 09:00-13:00.
2. Выбрать A и заменить на C с `mode='all_day'`.

**Фактический результат:**
- созданы два active-override:
  - `sess-b` → C;
  - `sess-a2` → C;
- `effective` содержит две строки C: 240 и 240 минут;
- факт B пропал.

**Причина:**
- `raw = ts.rawActual.filter(r => r.day === input.day && ...)`; при `all_day` фильтр по `staffId`/исходному сотруднику не применяется;
- заменяются все сессии дня, даже если пользователь выбрал конкретного сотрудника/строку.

**Влияние:** случайное затирание факта другого сотрудника в день с несколькими работниками; неверный расчёт часов.

### P0-4. `deletePlan` удаляет только план; старые override/факт остаются

**Файлы:**
- `backend/src/modules/staff/timesheet.ts`: `deletePlan` (~944-987)
- `frontend-admin/src/timesheet/ClearPlanDialog.tsx` (~47)
- `frontend-admin/src/pages/Timesheet.tsx`: `deleteSelectedPlan` (~140-152)

**Воспроизведение:**
1. План A на день.
2. Ручная замена A → B (manual override).
3. Удалить план A за этот день через `/timesheet/plan/delete` (`scope='cell'`).

**Фактический результат:**
- ответ: `deleted:1`, `lockedDays:[]`;
- `planned` по дню пустой;
- `actual` по дню всё ещё содержит B, 540 минут, `sourceKind='manual'`;
- `reconciliation` содержит B с `match='unscheduled'`, `actualMinutes:540`.

**Причина:**
- `deletePlan` удаляет только `staff_schedule_days`;
- UI в `ClearPlanDialog` прямо сообщает «Факт Эвотора, override-корректировки и проводки не удаляются»;
- отдельного очевидного действия «удалить override / вернуть факт Эвотора» в этом сценарии нет, кроме ручного «Вернуть» в списке корректировок.

**Влияние:** после «удаления» пользователь продолжает видеть старого фактического работника/старые часы. Семантика «удалить план» и «удалить факт/override» не разделена в UI.

### P0-5. Удаление плана в закрытом/проведённом периоде с причиной меняет live-план, но не обновляет snapshot/проводки

**Файлы:**
- `backend/src/modules/staff/timesheet.ts`: `deletePlan` (~965-986)
- `backend/src/modules/staff/timesheetPeriods.ts`: snapshot/posting логика
- `backend/src/modules/staff/timesheetAdminRoutes.ts`: GET `/timesheet` (live-ответ)

**Воспроизведение:**
1. Создать план A на `2027-01-10`.
2. Закрыть `half_1` (`status='closed'`, snapshot создан).
3. Удалить план A с причиной «ошибочно заполнено».

**Фактический результат:**
- `deletePlan` возвращает `ok:true`, `lockedDays:['2027-01-10']`, `requiresReason:true`;
- `buildTimesheet` (live) после удаления: `planned=[]`;
- в `timesheet_period_snapshots` snapshot **по-прежнему содержит** A `work 09:00-18:00`;
- экспорт/зарплата/история периода продолжают работать со старым snapshot;
- меняется только живая таблица/календарь.

**Причина:**
- `deletePlan` не переводит период в reopened и не создаёт новую ревизию snapshot;
- при этом GET `/timesheet` показывает live-план, а экспорт/зарплата - snapshot.

**Влияние:** расхождение live-табеля и закрытого документа; после «удаления» в закрытом периоде данные в разных местах разные.

### P1-6. `deletePlan` для `scope='cell'` удаляет строку без фильтра по точке

**Файл:**
- `backend/src/modules/staff/timesheet.ts`: `deletePlan` (~950-955)

**Воспроизведение:**
1. Сотрудник A привязан к STORE1 и STORE2.
2. Плановая строка A на день лежит в STORE1.
3. Вызвать `/timesheet/plan/delete` с `storeUuid=STORE2`, `scope='cell'`, `staffId=A`, тем же днём.

**Фактический результат:** строка STORE1 удалена (`deleted:1`), хотя запрос был якобы для STORE2.

**Причина:**
- SQL для `cell`: `WHERE sd.staff_id=? AND sd.day=?` без `store_uuid`;
- для `day`/`month` фильтр включает всех сотрудников, привязанных к точке, независимо от `sd.store_uuid`;
- нет проверки, что сотрудник принадлежит запрошенной точке.

**Влияние:** multi-store сотрудник может быть удалён из чужой точки.

### P1-7. Клавиша Delete и drag-and-drop оставляют старую строку как `off`

**Файлы:**
- `frontend-admin/src/timesheet/TimesheetGrid.tsx`: `clear` (~143-150), обработка `Delete/Backspace` (~164)
- `frontend-admin/src/pages/Timesheet.tsx`: `dragMove` (~154-165)
- `frontend-admin/src/timesheet/TimesheetCalendar.tsx`: `entriesFor` (~46-59) - показывает и `off`-планы

**Фактическое поведение:**
- Delete/Backspace в таблице не удаляет строку, а сохраняет `status='off'`;
- drag смены с дня на день ставит исходному дню `status='off'`, а не удаляет строку;
- календарь включает `plan` в `entriesFor` независимо от статуса и рисует чип `В` для старого сотрудника.

**Влияние:** «удалённая» или перенесённая смена остаётся в плане и в календаре как выходной/старая запись.

### P1-8. Локальный undo/redo таблицы не сбрасывается после внешнего удаления/очистки

**Файл:**
- `frontend-admin/src/timesheet/TimesheetGrid.tsx`: состояние `undo`/`redo` (~27-28), `commit`/`applyUndo`/`applyRedo` (~59-80)

**Проблема:**
- после удаления плана через `ClearPlanDialog` или `deleteSelectedPlan` / после замены факта и `reloadAll` локальный стек `undo` остаётся;
- Ctrl+Z может отправить старые `before`-значения и восстановить удалённые строки.

**Влияние:** удалённые/изменённые данные возвращаются после Ctrl+Z; пользователь видит «старые данные остаются».

### P1-9. «Вернуть как в Эвоторе» отменяет все active-overrides дня, а не выбранную замену

**Файл:**
- `backend/src/modules/staff/timesheet.ts`: `matchDayActual` (~1072-1082)
- `frontend-admin/src/timesheet/QuickReplaceBar.tsx` / `ShiftDrawer.tsx` - кнопка вызывает `/timesheet/actual/match` по дню

**Проблема:**
- `UPDATE ... WHERE store_uuid=? AND business_day=? AND status='active'` без `sourceRef`/`effectiveStaffId`/override id;
- если в день было несколько корректировок, одна кнопка отменяет все.

### P1-10. `cash_shift`-override без `source_ref` и `manual`-override при наличии сырого факта могут не примениться или создать двойной факт

**Файлы:**
- `backend/src/modules/staff/timesheet.ts`: `applyOverrides` (~280-288, 292-331, 333-348)
- `frontend-admin/src/timesheet/ShiftDrawer.tsx`: выбор `Источник` / `Source ref` (~130-150)

**Проблема:**
- `applyOverrides` учитывает `cash_shift` только если `source_ref` не пуст;
- если в advanced-форме выбрать `sourceKind='cash_shift'` с пустым `sourceRef`, override сохранится в БД, но не попадёт в effective-факт;
- `manual`-override при существующем сыром факте не заменяет сырой факт, а добавляется к нему: в effective будут и raw A, и manual B.

### P1-11. Неизвестный/несопоставленный фактический сотрудник не отображается в календаре

**Файлы:**
- `backend/src/modules/staff/timesheet.ts`: `buildTimesheet` (~532-545) - `staffId:null`
- `frontend-admin/src/timesheet/TimesheetCalendar.tsx`: `entriesFor` (~46-59) - обход только `ts.employees`, ключ `${staffId}|${day}`

**Проблема:**
- `reconciliation` для неизвестного сотрудника имеет `staffId:null`;
- календарь строит `recMap` по `staffId` и перебирает только `ts.employees`, поэтому такой факт не попадает в чипы и панель дня;
- он остаётся только в summary/предупреждениях, но не виден как смена.

### P2-12. Отрицательный `overrideMinutes` у плановой строки после замены raw-факта

**Файл:**
- `backend/src/modules/staff/timesheet.ts`: `buildTimesheet` (~462-466)

**Факт из воспроизведения:**
- план A, raw A заменён на B;
- строка A: `actualMinutes=0`, `rawMinutes=540`, `overrideMinutes=-540`.

**Проблема:** в таблице/ответе появляется отрицательная корректировка `-540`, хотя это не ручное изменение часов, а перенос факта на другого сотрудника. Это путает пользователя и может влиять на отображение/аналитику.

### P2-13. Day drawer календаря не сбрасывает выбранный день при смене месяца/точки

**Файл:**
- `frontend-admin/src/timesheet/TimesheetCalendar.tsx`: `dayOpen` state (~34)

**Проблема:** `dayOpen` хранит строку дня; при смене месяца/точки component не сбрасывает состояние, панель может остаться открытой со старым днём/пустым списком. Нужно проверить также `selected` в родителе при смене месяца/точки.

### P2-14. Смешение live-плана и snapshot при просмотре закрытого периода

**Файлы:**
- `backend/src/modules/staff/timesheetAdminRoutes.ts` GET `/timesheet` (live-ответ)
- `timesheetPeriods.ts` snapshots/export

**Проблема:** после перехода GET `/timesheet` на live-ответ закрытый период показывает живой план, а экспорт/зарплата/история - snapshot. Любое изменение плана с причиной (P0-5) сразу создаёт расхождение.

## 3. Подтверждённые факты по данным

Из воспроизведения на временной БД:

- raw A → B:
  - active override: `source_kind='cash_shift'`, `source_ref='sess-a'`, `effective_employee_name='Борис'`;
  - reconciliation A: `match='replacement'`, `actual=[]`, `raw=['Анна']`, `overrideMinutes=-540`;
  - reconciliation B: `match='unscheduled'`, `actual=['Борис']`, `actualMinutes=540`.
- manual A → B → C:
  - active overrides: Борис (540) + Виктор (540);
  - effective: Борис 540 + Виктор 540;
  - reconciliation: два сотрудника с `unscheduled`, `actualMinutes=540`.
- delete plan after manual B:
  - `deleted:1`;
  - `planned=[]`, но `actual` B 540 и `reconciliation` B `unscheduled` остаются.
- delete cell from STORE2 for row in STORE1:
  - `deleted:1`, строка STORE1 удалена.
- all_day replacement on day with A and B sessions:
  - созданы override для `sess-b` → C и `sess-a2` → C;
  - effective: C 240 + C 240;
  - B-факт исчез.
- closed half_1 + delete with reason:
  - live planned: до `[A work 09:00-18:00]`, после `[]`;
  - snapshot: `[A work 09:00-18:00]` остаётся.

## 4. Приоритетный план исправлений

### P0 — сначала
1. **Инвариант active-overrides**:
   - для `manual`/`hours` при новой замене отменять предыдущие active-overrides по тому же дню/сотруднику/источнику;
   - запретить несколько active manual-записей на один день/сессию;
   - добавить тест на A→B→C: effective содержит только C, часы не дублируются.
2. **Модель план/факт при замене**:
   - определить контракт: замена факта не меняет план, но UI обязан показывать эффективного фактического работника в строке дня;
   - `QuickReplaceBar`, `ShiftDrawer`, `TimesheetCalendar`, `TimesheetGrid` должны брать effective-факт дня/сотрудника, а не fallback `rawActual` выбранной строки;
   - убрать отображение A как «Фактически работал», если effective worker — B;
   - после A→B→C показывать только C.
3. **`replaceDayActual` scope**:
   - `all_day` не должен молча менять сессии других сотрудников;
   - либо заменять только сессии выбранного `staffId`, либо явно требовать подтверждение «заменить все смены дня»;
   - сохранить возможность замены конкретной сессии (`session`/`sourceRef`).
4. **Разделить удаление плана и удаление факта/override**:
   - действия в UI: «Удалить смену (план)», «Удалить корректировку / вернуть факт Эвотора», «Очистить план и корректировки»;
   - `deletePlan` должен явно принимать `includeOverrides`/`mode` или иметь отдельный endpoint;
   - после удаления плана показывать пользователю, что факт/override остался, и давать кнопку вернуть/удалить.
5. **Закрытые периоды**:
   - удаление плана в closed/posted либо блокировать до reopen, либо выполнять через `reopenPeriod`/новую ревизию snapshot и проводить перерасчёт;
   - запретить ситуацию, когда live-план изменён, а snapshot/проводка нет.
6. **Store-scope удаления**:
   - все `scope` в `deletePlan` фильтровать по `store_uuid` строки и проверять принадлежность staff точке;
   - тест multi-store: удаление в STORE2 не трогает STORE1.

### P1 — затем
7. **Delete/Backspace и drag**:
   - Delete в таблице должен вызывать `deletePlan` (или явно подписанное «Сделать выходным»), а не молча оставлять `off`;
   - drag-перенос должен удалять исходную строку/день (если это перенос) либо явно показывать, что исходный день стал выходным.
8. **Undo/redo**:
   - сбрасывать локальные `undo`/`redo` при изменении `ts`/месяца/точки/после внешней мутации;
   - либо хранить mutation id и инвалидировать стек.
9. **matchDayActual**:
   - отменять конкретный override/сессию (`overrideId`/`sourceRef`), а не все active-overrides дня;
   - кнопка «Вернуть как в Эвоторе» должна возвращать только выбранную замену.
10. **Валидация sourceKind/sourceRef**:
    - `cash_shift` без `sourceRef` не сохранять как «молча неработающий» override;
    - `manual` при существующем сыром факте либо заменять его по явному правилу, либо явно предупреждать о двойном факте.
11. **Неизвестный фактический сотрудник**:
    - показывать в календаре/таблице отдельным блоком/строкой «Факт: неизвестный сотрудник» с возможностью назначить сотрудника.
12. **`overrideMinutes`**:
    - не показывать отрицательную корректировку как ручное изменение; хранить/показывать `raw → effective` отдельно.

### P2
13. `dayOpen`/`selected` сбрасывать при смене месяца/точки.
14. Показывать в UI, что шаблон остаётся применённым после очистки плана, или явно сбрасывать application при действии «очистить месяц» (по выбранному сценарию).
15. Проверить одинаковые first name в календаре и добавить различение (инициал/цвет/полное имя в tooltip).

## 5. Тесты-регрессии, которые нужно закрепить

Backend:
- manual A→B→C: одна active-запись, effective только C, payroll не дублирует 540+540;
- raw A→B: reconciliation/эффективный факт B, UI-контракт дня;
- `all_day` с двумя сотрудниками: B не затирается без явного подтверждения;
- deletePlan cell/day/employee_month/month: store isolation;
- deletePlan open/closed/posted: snapshot/live consistency;
- deletePlan + override: явный результат по выбранному режиму;
- matchDayActual: отменяет только выбранную сессию/override;
- sourceKind cash_shift без sourceRef / manual при raw.

Frontend:
- `QuickReplaceBar`/`ShiftDrawer` после raw A→B показывают effective B, а не raw A;
- `TimesheetCalendar` после A→B не рисует старый A как «Фактически работал» без пометки плана;
- Delete в grid вызывает удаление, а не `off`;
- undo stack не восстанавливает удалённое после reload;
- day drawer unknown employee;
- browser-проверка календаря и карточки дня на 1280/1440/mobile.

## 6. Вывод

Подтверждены критические ошибки в ядре:
- manual-overrides накапливаются и дублируют факт/часы;
- после замены raw A→B UI строки плана A продолжает показывать старого A/raw, а B уходит в отдельную unscheduled-строку;
- `all_day` заменяет факты других сотрудников;
- удаление плана не удаляет override/факт и при закрытом периоде расходится со snapshot;
- удаление cell не изолировано по точке;
- Delete/drag оставляют `off`-строки, а локальный undo может вернуть старые данные.

До исправления этих P0-ошибок дальнейшие изменения календаря/шаблонов будут накладываться на нестабильную модель план/факт.

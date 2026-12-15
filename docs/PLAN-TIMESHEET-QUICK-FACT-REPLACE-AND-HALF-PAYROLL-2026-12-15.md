# План: быстрая замена факта в таблице + закрытие/проводка по половинам месяца

Дата: 2026-12-15  
Основание: текущая реализация табеля (`timesheetPeriods.ts`, `timesheet.ts`, `Timesheet.tsx`, `TimesheetGrid.tsx`, `Payroll.tsx`) и требования:
1. В таблице табеля должна быть **лёгкая замена фактически работавшего** (план vs факт) без обязательного захода в глубокий Drawer.
2. Зарплата выплачивается **два раза в месяц**: отдельно 1–15 и 16–конец месяца. Нужно уметь закрывать/проводить половины, а месяц закрывать итоговым документом **без изменений и без повторной выплаты**.

Статус: план реализации, код ещё не менялся.

---

# Часть 1. Быстрая замена фактически работавшего в таблице

## 1.1. Что уже есть

- `TimesheetGrid` показывает строки сотрудников и колонки дней; в ячейках отображаются план и факт.
- Детальное редактирование уже есть в `ShiftDrawer`:
  - план: статус/время/заметка;
  - сырой факт Эвотора;
  - эффективный факт;
  - `timesheet_actual_overrides` (переназначение сотрудника, ручные минуты, причина).
- Backend endpoints:
  - `GET /api/admin/timesheet` — `planned`, `actual`, `rawActual`, `reconciliation`;
  - `POST /api/admin/timesheet/actual/override`;
  - `PATCH /api/admin/timesheet/actual/override/:id`;
  - `POST /api/admin/timesheet/actual/override/:id/revert`.

Проблема: чтобы поменять «кто фактически работал» в таблице, нужно открыть drawer, найти форму override, выбрать источник/сессию, минуты, причину. Для частой операции «бариста вышел под чужим логином» это слишком много действий.

## 1.2. Целевой UX в таблице

### Ячейка таблицы

В каждой ячейке `сотрудник × день` показываем компактно:

```text
План: 09:00–18:00
Факт: 09:04–18:02 · Анна
```

- если факт совпадает с планом - обычный вид;
- если факт другого сотрудника - янтарный badge `замена`;
- если факта нет - `не вышел`;
- если есть ручная корректировка - значок `✎` и подсказка «изменено вручную».

Клик по факту/бейджу открывает **быстрый inline-попап прямо над ячейкой** (не Drawer):

1. Заголовок: `План: Анна · Факт: Пётр`.
2. Поле **«Фактически работал»** - searchable select только из сотрудников Эвотора этой точки:
   - текущий effective сотрудник выбран по умолчанию;
   - список с поиском по имени;
   - опция `Вернуть как в Эвоторе` (если есть override).
3. Поле **«Часы»**:
   - по умолчанию подставлены эффективные минуты / интервал факта;
   - можно изменить число часов/минут или время начала/конца;
   - ручное значение сохраняется как `minutes_override`.
4. Поле **«Причина»**:
   - для быстрой замены по умолчанию подставляется `Замена фактического сотрудника` (можно изменить);
   - обязательна для аудита и корректного отображения в истории.
5. Кнопки:
   - `Сохранить` (primary; Enter);
   - `Отмена` (Esc);
   - `Вернуть как в Эвоторе` (secondary, если есть override).

После сохранения:
- ячейка сразу обновляется optimistic-состоянием;
- снизу появляется toast `Факт заменён: Анна → Пётр · Вернуть` с кнопкой undo;
- в `ShiftDrawer` остаётся полная история/сырой факт/сессии - для сложных случаев.

### Несколько смен/сессий в одном дне

Если у сотрудника/дня несколько сырых сессий Эвотора:

- попап показывает список сессий с временем и сотрудником;
- переключатель `Заменить все смены дня` (по умолчанию включён, если сессии короткие и относятся к одному дню);
- можно заменить одну конкретную сессию;
- при замене всех создаётся override на каждую сессию; в ячейке показывается один итоговый effective-сотрудник.

### Если факта нет вообще

В ячейке с планом и без факта:

- быстрый попап `Кто фактически работал?`:
  - `Никто не работал` (оставить `absent`, без override);
  - выбрать сотрудника Эвотора + часы;
  - создать `manual` override;
- это не меняет сырой факт Эвотора, только effective-факт для табеля/зарплаты.

### Где ещё доступно

- В `TimesheetCalendar` можно добавить тот же попап по клику на чип смены (единый компонент `ActualQuickPopover`).
- `TimesheetGrid` - основной сценарий.
- `ShiftDrawer` остаётся для детального разбора и истории.

## 1.3. Backend для быстрой замены

### Новый endpoint (удобный, атомарный)

`POST /api/admin/timesheet/actual/replace`

```json
{
  "storeUuid": "...",
  "staffId": 12,
  "day": "2026-12-15",
  "effectiveStaffId": 18,
  "minutesOverride": 480,
  "mode": "all_day",
  "reason": "Замена фактического сотрудника"
}
```

Поведение:
- проверяет `day` и права owner/manager;
- проверяет, что `effectiveStaffId` - активный сотрудник этой точки (из Эвотора/`staff_store_links`);
- проверяет, что день не входит в `closed`/`posted` период (`423 period_locked`);
- находит сырые сессии `cash_shifts`/`cash_operations` за этот день; если `mode=all_day`, создаёт/обновляет active override на каждую сессию дня;
- если сырых сессий нет - создаёт `manual` override с `effectiveStaffId` и `minutesOverride`;
- если `minutesOverride` не передан - сохраняет исходные минуты сессии (или 0 для sales-only);
- закрывает предыдущие active overrides по этим источникам (пишет историю, не удаляет);
- возвращает обновлённый день:
```json
{
  "ok": true,
  "day": "2026-12-15",
  "effective": [{ "staffId": 18, "staffName": "Пётр", "minutes": 480, "sourceKind": "cash_shift", "sourceRef": "s-1" }],
  "raw": [{ "staffId": 12, "staffName": "Анна", "minutes": 480, "sourceRef": "s-1" }]
}
```
- audit: `actual.replace` с before/after, reason, actor, role;
- повторный вызов с теми же данными идемпотентен (не создаёт дубликаты).

### Точечная замена

`POST /api/admin/timesheet/actual/replace` с `mode: "session"` и `sourceRef` - заменяет одну сессию.

### Undo

Для кнопки toast «Вернуть»:
- `POST /api/admin/timesheet/actual/match` — вернуть дню сырой факт Эвотора (revert всех active override на день или на конкретный `sourceRef`);
- либо UI отправляет `revertOverride` по id созданного override.

### Валидации

- нельзя выбирать архивного/неактивного/чужого сотрудника;
- нельзя менять закрытый/проведённый день;
- нельзя вводить отрицательные часы / >24 ч в день без подтверждения;
- при `minutesOverride` меньше 1 мин - 0/ошибка;
- без `reason` (кроме автогенерируемого UI) - 400;
- при наличии late-fact alert на дне - предупреждение в ответе.

## 1.4. Frontend-компоненты и файлы

Новые/изменяемые:
- `frontend-admin/src/timesheet/ActualQuickPopover.tsx` - попап выбора сотрудника/часов/причины;
- `frontend-admin/src/timesheet/TimesheetGrid.tsx` - inline-открытие попапа, отображение plan/fact/mismatch;
- `frontend-admin/src/timesheet/TimesheetCalendar.tsx` - опционально тот же попап;
- `frontend-admin/src/pages/Timesheet.tsx` - обработчик `replaceActual`, optimistic reload, undo-toast;
- `frontend-admin/src/timesheet/ShiftDrawer.tsx` - оставить полный редактор как fallback;
- backend:
  - `backend/src/modules/staff/timesheet.ts` - helper `replaceDayActual`;
  - `backend/src/modules/staff/timesheetAdminRoutes.ts` - endpoint `/timesheet/actual/replace` и `/timesheet/actual/match`;
  - тесты.

## 1.5. Тесты части 1

- замена сотрудника в дне с одной сессией: создаётся override, raw не меняется, effective меняется, payroll пересчитывается;
- замена при нескольких сессиях: `all_day` заменяет все, `session` - одну;
- день без сырого факта -> manual override;
- возврат как в Эвоторе -> override снят, факт вернулся к raw;
- закрытый/проведённый день -> `423`;
- чужой/архивный сотрудник -> `400`;
- причина/минуты/аудит;
- повторный запрос идемпотентен;
- UI: inline-попап открывается из таблицы, сохранение обновляет ячейку без Drawer;
- браузерный smoke-тест с mock API.

---

# Часть 2. Закрытие и проводка по половинам месяца

## 2.1. Что уже есть и где разрывы

Уже есть:
- `timesheet_periods.kind`: `half_1`, `half_2`, `month`;
- ключи: `YYYY-MM-1`, `YYYY-MM-2`, `YYYY-MM`;
- `periodBoundsFor`:
  - `half_1` = 01–15,
  - `half_2` = 16–конец,
  - `month` = весь месяц;
- `Payroll.tsx` умеет выбирать период `1`, `2`, `all`;
- `postPeriod` создаёт `payroll_postings`;
- `reopenPeriod` умеет открывать период;
- `findLockingPeriod` блокирует запись в дне, если день входит в `closed`/`posted` период.

Разрывы:
1. `Timesheet.tsx` сейчас получает только `kind=month`; `locked` = статус месяца. Если закрыт только 1–15, UI выглядит как незакрытый, редактирование падает в `423` только по факту. Нет day-level lock-подсказок.
2. `postPeriod` не различает **выплату** и **итоговый документ месяца**. Если уже проведены две половины, можно провести месяц и получить повторную выплату/дубль.
3. Нет таблицы оплаченных дней / защиты от двойной проводки одного дня.
4. `month` сейчас считается как самостоятельный период с живым расчётом, а не как итог по уже закрытым половинам «без изменений».
5. Reopen половины после закрытого/проведённого месяца не инвалидирует итоговый месячный snapshot.
6. В Payroll UI нет явного сценария «1–15 → 16–конец → месяц без изменений» и предупреждения о двойной выплате.

## 2.2. Целевая модель периодов

### Два уровня

| Уровень | Ключ | Дни | Назначение |
|---|---|---|---|
| `half_1` | `YYYY-MM-1` | 01–15 | Закрытие/выплата первой половины |
| `half_2` | `YYYY-MM-2` | 16–последний день | Закрытие/выплата второй половины |
| `month` | `YYYY-MM` | 01–последний день | Итоговый документ месяца; **не третья выплата** |

### Виды проводок (`payroll_postings.kind`)

- `half_payment` - денежная выплата за 1–15 или 16–конец; `payment_amount_kop = net`;
- `month_payment` - денежная выплата за весь месяц (только если ни одна половина не выплачена);
- `month_summary` - итоговая проводка месяца по уже закрытым половинам:
  - `payment_amount_kop = 0`;
  - `summary_amount_kop = сумма net/gross/deductions`;
  - ссылается на snapshot-id половин;
  - **не создаёт новую выплату**.

### Stato-машина

#### Половина `half_1` / `half_2`

```text
draft -> closed -> posted
           ^          |
           |          v
         reopened <---+
```

- `draft`: редактирование дней этой половины разрешено.
- `closed`: snapshot создан, правки дней этой половины запрещены (`423`); выплата ещё не отмечена.
- `posted`: создана `half_payment`-проводка; дни добавлены в `payroll_paid_days`; повторная проводка невозможна.
- `reopened`: owner/manager с причиной/подтверждением; старый snapshot сохраняется, создаётся новая ревизия; если была `posted`-проводка - сначала reversal/отмена paid days по правилам reopen.
- Вторая половина при этом остаётся независимо редактируемой, если не закрыта.

#### Месяц `month`

```text
draft -> closed (rollup) -> posted (month_summary)
  |          ^
  |          |
  +-- (опционально) month_payment, если половины не выплачивались
```

- **`Закрыть месяц без изменений`**:
  - доступно, когда обе половины уже `closed` или `posted` (имеют snapshot);
  - не пересчитывает ставки/часы/удержания заново;
  - собирает итоговый snapshot месяца из snapshot-половин:
    - общие суммы = сумма половин;
    - employees/plan/fact = объединение (без повторного расчёта);
    - `rollupOf = [half_1_snapshot_id, half_2_snapshot_id]`;
  - ставит `month.status='closed'`, ревизию, hash;
  - при проведении создаёт `month_summary`-проводку `payment_amount_kop=0`, `summary_amount_kop=итог`;
  - дни уже заблокированы половинами; month summary дополнительно блокирует все дни.
- Если обе половины уже `posted`:
  - месяц можно закрыть/провести только как `month_summary`;
  - новая выплата не создаётся.
- Если ни одна половина не выплачена: 
  - можно либо закрыть половины по отдельности, либо **если разрешен режим одной выплаты** провести `month_payment` за весь месяц;
  - после `month_payment` половины становятся `covered_by_month`/недоступны для отдельной проводки (paid days уже заняты).
- Если одна половина уже `posted`, вторая нет:
  - `month_payment` запрещён;
  - можно только закрыть/провести вторую половину, затем `month_summary`.

### Защита от двойной выплаты

Новая таблица `payroll_paid_days`:
```sql
CREATE TABLE payroll_paid_days (
  store_uuid TEXT NOT NULL,
  day TEXT NOT NULL,
  period_id INTEGER NOT NULL,
  posting_id INTEGER NOT NULL,
  PRIMARY KEY (store_uuid, day)
);
```
- `postPeriod` для `half_payment`/`month_payment` в одной транзакции:
  - проверяет, что ни один день диапазона ещё не в `payroll_paid_days`;
  - вставляет все дни диапазона;
  - создаёт posting.
- Конфликт -> `409 days_already_paid` с перечнем период/дней.
- `month_summary` проверяет, что дни уже покрыты половинами (или разрешает summary только после paid halves) и **не вставляет** новые paid days.
- Reopen выплаченной половины:
  - по умолчанию требует owner + reason + подтверждение;
  - создаёт reversing posting / помечает paid days как released (удаляет/переносит в историю) в той же транзакции;
  - если существует `month_summary`, он становится `invalidated` и требует повторного закрытия месяца.

## 2.3. Миграции

### `119_timesheet_half_payroll.sql`

```sql
ALTER TABLE payroll_postings ADD COLUMN posting_kind TEXT NOT NULL DEFAULT 'half_payment';
ALTER TABLE payroll_postings ADD COLUMN payment_amount_kop INTEGER;
ALTER TABLE payroll_postings ADD COLUMN summary_amount_kop INTEGER;
ALTER TABLE payroll_postings ADD COLUMN rollup_of_json TEXT;
ALTER TABLE payroll_postings ADD COLUMN reversed_posting_id INTEGER;

CREATE TABLE IF NOT EXISTS payroll_paid_days (
  store_uuid TEXT NOT NULL,
  day TEXT NOT NULL,
  period_id INTEGER NOT NULL,
  posting_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (store_uuid, day)
);
CREATE INDEX IF NOT EXISTS idx_paid_days_period ON payroll_paid_days(period_id);
```
- старые проводки получают `posting_kind='half_payment'` (или `month_payment` по `period_key`, если нужно);
- `amount_kop` оставить как gross для совместимости (уже исправлено), `payment_amount_kop` = выплата net;
- существующие `timesheet_periods` продолжают работать без переписывания.

## 2.4. Backend-логика

### `timesheetPeriods.ts`

- `preflightPeriod`:
  - для половины проверяет только дни этой половины;
  - для month-rollup проверяет, что обе половины имеют snapshot;
  - предупреждения/блокеры по непокрытым дням, открытым сменам, ставкам, удержаниям.
- `closePeriod`:
  - для `half_1`/`half_2` как сейчас;
  - для `month` добавить режим `rollup: true`:
    - проверить `half_1` и `half_2` `closed/posted` и snapshot;
    - собрать `PeriodSnapshotPayload` из `payload.timesheet/payroll` половин (без live-пересчёта);
    - записать snapshot с `rollupOf`;
    - `month.status='closed'`.
- `postPeriod`:
  - `body.kind` или автоопределение по `period.kind`:
    - half -> `half_payment`;
    - month + `rollup` -> `month_summary`;
    - month + direct -> `month_payment`;
  - paid-days guard;
  - amount fields:
    - `amount_kop = gross` (совместимость);
    - `payment_amount_kop = net` для payment;
    - `summary_amount_kop = net` для summary;
    - `payment_amount_kop=0` для month_summary;
  - audit `period.post` with posting kind.
- `reopenPeriod`:
  - half reopen: if month summary/posted exists -> require `invalidateMonth=true` (owner/reason) or block with explicit error;
  - reversal posting for paid half; release paid days in transaction;
  - month reopen: block if any half paid? or reopen month summary only; if month payment paid, owner + reversal.
- `getPeriodStatus`/`GET /timesheet`:
  - возвращать `periods` или `lockedDays` по половинам, чтобы UI знал, какие дни заблокированы даже если месяц ещё draft.
- `GET /timesheet?storeUuid&month`:
  - добавить `periods: { half1, half2, month }` и `lockedDays`/`periodLocks` (range/status);
  - `period` для выбранного kind или month;
  - при month rollup snapshot возвращать объединённый snapshot.
- `GET /payroll`:
  - для `period=1/2/all` сохранить расчёт; для `all` показывать итог месяца;
  - добавить `payment`/`summary` статус/проводку.

### `Postings` API

- `POST /api/admin/timesheet/periods/:id/post` body `{ format, kind?: 'payment'|'summary' }`:
  - для half `kind=payment`;
  - для month `kind=summary` (rollup) или `payment` (только если дни не оплачены);
  - вернуть posting + period.
- `POST /api/admin/timesheet/periods/close-month` (или `POST /close` с `kind:'month', mode:'rollup'`):
  - закрыть месяц из двух закрытых snapshot-ов без пересчёта;
  - тело `{storeUuid, month, acceptWarnings?}`.
- `POST /api/admin/timesheet/periods/:id/reopen` body расширить `invalidateMonth?: boolean`.
- `GET /api/admin/timesheet/periods?storeUuid&year`:
  - вернуть `kind`, `status`, `paymentKop`, `summaryKop`, `postingKind`, `coveredDays`.

## 2.5. UI

### Timesheet

- Вверху полоса периодов:
  - `1–15` · статус · сумма к выплате;
  - `16–конец` · статус · сумма;
  - `Месяц` · итог · статус;
  - кнопки действий по выбранному периоду:
    - `Закрыть 1–15…` / `Провести выплату 1–15`;
    - `Закрыть 16–конец…` / `Провести выплату 16–конец`;
    - `Закрыть месяц без изменений…` (только после обеих половин);
    - `Провести итог месяца` (month_summary, без выплаты).
- Day-level lock:
  - календарь/таблица получают `lockedRanges` (01–15, 16–end, month);
  - закрытая половина отображается замком и не редактируется; вторая половина остаётся активной;
  - баннер: `1–15 закрыт · 16–конец можно редактировать`.
- В `ShiftDrawer` показывать статус периода дня и блокировать сохранение при locked.
- В `Payroll`:
  - период `1–15`, `16–конец`, `Весь месяц`;
  - для каждой половины явно: `Закрыть период` -> `Провести выплату`;
  - для месяца: `Закрыть месяц без изменений` (rollup) -> `Провести итог месяца`, подпись «выплата не создаётся, обе половины уже выплачены»;
  - запрет кнопки `Провести выплату месяцем`, если половины уже выплачены; объяснение причины;
  - история/чеки/экспорт для каждой половины и итогового месяца.
- В диалогах закрытия/проведения показывать:
  - диапазон дней;
  - gross/deductions/net;
  - предупреждение «Это выплата за 1–15»;
  - для month_summary: «Итоговая проводка без выплаты. Уже выплачено по половинам: X ₽».
- Toast/история: после проводки показывать `Проведено 1–15 · выплата 100 000 ₽`.

## 2.6. Тесты

Backend:
- half1 close/post:
  - locked days only 01–15; days 16+ редактируются;
  - paid days inserted only 01–15;
  - post half1 twice -> 409;
- half2 close/post:
  - независимо после half1;
  - month summary after both: `payment_amount_kop=0`, `summary_amount_kop=sum`, no new paid days;
- double payment protection:
  - half1 + half2 posted then attempt month payment -> `409 days_already_paid`;
  - month payment posted then attempt half payment -> `409`;
  - month summary after half payments -> 200;
- month rollup:
  - cannot close month if half not closed -> 409;
  - snapshot totals = sum of halves; rates/deductions not recalculated;
  - reopen half invalidates month summary / requires owner reason;
- reopen half after payment releases paid days/reversal; subsequent re-post allowed;
- preflight checks range-specific; late facts alerts;
- audit/export: half export, month summary export, posting kind fields; permissions.
- Regression: existing periods/rates/deductions/payroll tests updated.

Frontend:
- period status bar and buttons by state;
- day-level lock rendering in grid/calendar;
- inline quick actual replace in table (from Part 1);
- Payroll workflow for half1/half2/month summary;
- browser smoke: close 1–15 -> 16-end editable -> close 16-end -> close month unchanged.

## 2.7. Порядок реализации

1. **Backend-схема**: миграция 119, `payroll_paid_days`, posting kinds, snapshot rollup; unit tests на защиту от двойной выплаты.
2. **Backend periods**: `closePeriod`/`postPeriod`/`reopenPeriod` для половины/месяца; `/close-month`; `GET /timesheet` locks/periods; тесты.
3. **Backend quick replace**: endpoint `/timesheet/actual/replace` + match/undo; тесты.
4. **Frontend**: `ActualQuickPopover` + inline в таблице; затем period bar/locks; Payroll workflow; тесты/typecheck/build.
5. **Проверка**: полный backend/frontend набор, браузерный сценарий, ручной сценарий на тестовой точке.

## 2.8. Критерии готовности

- В таблице можно заменить фактически работавшего за 1–2 действия: клик по факту → выбор сотрудника → сохранить; сырой факт Эвотора не меняется; изменение в аудите; можно вернуть.
- Половины месяца закрываются и проводятся независимо.
- Закрытая половина блокирует только свои дни; вторая половина остаётся доступной.
- После двух выплаченных половин месяц закрывается «без изменений» итоговым snapshot/проводкой без новой выплаты.
- Один день невозможно оплатить дважды; API возвращает понятный `409`.
- Reopen/исправления после выплаты требуют прав/причины/подтверждения и корректно инвалидируют месяц/проводку.
- Все тесты зелёные; UI не позволяет обойти lock и показывает, что именно закрыто.

---

# Часть 3. Единый шаблон недели и автоматическое расписание магазина

## 3.1. Требование

Нужно, чтобы магазин работал по **одному шаблону недели**, который заполняется один раз, а затем повторяется от недели к неделе:

- по умолчанию у сотрудника/магазина стоит **целый рабочий день** (единый интервал рабочего дня, например `09:00–18:00`, настраивается один раз);
- в шаблоне настраиваются 7 дней недели: рабочий/выходной и часы;
- **один шаблон недели применяется ко всем сотрудникам точки** (сотрудники берутся из Эвотора, не создаются вручную);
- если нужно исключение - администратор меняет конкретный день/часы руками:
  - например, два сотрудника в один день: один `09:00–13:00`, второй `13:00–18:00` (не совместно);
  - например, конкретный день декабря - сокращённый или выходной;
- **ручные изменения не должны молча затираться шаблоном**;
- в самом шаблоне должна быть кнопка **«Применить к месяцу»**: администратор выбирает месяц, к которому применить шаблон, и шаблон применяется ко всем сотрудникам точки;
- если шаблон ещё не применён к месяцу - это должно быть видно, и применение должно быть доступно в один-два клика;
- закрытые/проведённые половины месяца шаблон не перезаписывает.

## 3.2. Что уже есть и что меняем

### Уже есть
- `staff_schedule_templates` и `staff_schedule_template_days`: шаблон на точку, 7 дней, `is_default`, часы по дням.
- `TemplateEditor.tsx`: редактор 7 дней, `work/off`, время, сохранение, `overwrite: false|true`, кнопка применения к текущему месяцу.
- `applyTemplate` в `timesheet.ts`: применяет шаблон к `listStoreEmployees` точки, умеет `overwrite` только `empty`/`all`, учитывает `upsertTimesheet` и lock периодов.

### Меняем
1. Шаблон становится **одним активным шаблоном по умолчанию** на точку; при отсутствии шаблона создаётся дефолтный «рабочий день» (7 дней / единый интервал, настраивается).
2. Применение шаблона:
   - в самом редакторе шаблона выбирается **месяц** (`month` picker) и нажимается `Применить к выбранному месяцу`;
   - по умолчанию применяется **ко всем активным сотрудникам точки из Эвотора**;
   - режимы применения:
     - `Заполнить пустые` - не трогает уже заполненные дни;
     - `Заменить шаблонные дни` - перезаписывает только строки, созданные шаблоном/автозаполнением, но сохраняет `manual`/`manual_day` (рекомендуемый по умолчанию);
     - `Заменить всё` - перезаписывает и ручные правки, только после предпросмотра и подтверждения;
   - закрытые/проведённые дни пропускаются с отчётом.
3. Автоповтор:
   - новый/пустой открытый месяц автоматически получает дни из default-шаблона для всех синхронизированных сотрудников;
   - уже заполненный месяц автоматически не перезаписывается;
   - ручные правки помечаются `source='manual'`/`manual_day` и сохраняются при `replace template`/`empty`;
   - новые сотрудники, появившиеся из Эвотора, получают шаблон в пустых днях открытого/будущего месяца автоматически;
   - исторические месяцы автоматически не заполняются - для них используется явная кнопка «Применить к выбранному месяцу».
4. Ручные исключения:
   - меняем часы/статус конкретного сотрудника в конкретный день через таблицу/календарь - строка становится `manual`;
   - добавляется быстрое действие на день: `Сделать выходной для всех` / `Сократить день для всех` - создаёт `manual_day` строки для всех сотрудников точки, чтобы не редактировать 10 человек по одному;
   - шаблон при последующем применении в режиме `Заменить шаблонные дни` не затирает `manual`/`manual_day`.
5. Показать состояние шаблона в интерфейсе:
   - в шаблоне: «Шаблон сохранён · применён к декабрю 2026» / «К выбранному месяцу ещё не применён»;
   - в «Табеле»: badge/подсказка «Шаблон недели не применён к этому месяцу» с кнопкой открыть шаблон/применить;
   - если шаблона нет - кнопка «Создать шаблон недели» с дефолтным полным рабочим днём.

## 3.3. Модель данных

### Расширение существующих таблиц (миграция 120)

`staff_schedule_templates`:
- `is_default` - единственный default на точку;
- `auto_apply INTEGER NOT NULL DEFAULT 1` - применять к новым пустым месяцам;
- `workday_start_hm TEXT` / `workday_end_hm TEXT` - единый «рабочий день по умолчанию» (для новых/пустых дней; начальное значение например `09:00`/`18:00`);
- `version INTEGER NOT NULL DEFAULT 1` - версия шаблона для отчёта применений.

`staff_schedule_template_days`:
- уже есть `weekday`, `status`, `start_hm`, `end_hm`;
- если у дня не заданы часы - берутся `workday_start_hm`/`workday_end_hm`.

`staff_schedule_days`:
- добавить `template_id INTEGER` и `template_version INTEGER` (опционально для аудита);
- использовать `source`:
  - `auto_template` - автоматически создано при открытии пустого месяца;
  - `template_apply` - применено кнопкой;
  - `manual` - ручная правка сотрудника/дня;
  - `manual_day` - ручное исключение дня для всех;
  - `admin` - legacy.

### Правила выбора строки при применении

```text
empty:   вставить только если строки staff_id+day нет
template: перезаписать auto_template/template_apply/admin; НЕ трогать manual/manual_day
all:     перезаписать всё, кроме closed/posted дней; требует confirm=true
```

- `closed/posted` день никогда не перезаписывается (`423`/skip + отчёт).
- Изменения шаблона сами по себе не меняют уже сохранённый месяц: только явное «Применить к месяцу» или авто-заполнение пустого месяца.

## 3.4. Backend API и сервис

### Новые/изменяемые endpoints

- `GET /api/admin/timesheet/templates?storeUuid=`
  - вернуть шаблоны, `isDefault`, `autoApply`, `workdayStart/End`, список применений по месяцам (последний примененный month).
- `POST /api/admin/timesheet/templates` / `PUT /api/admin/timesheet/templates/:id`
  - сохранить шаблон; `isDefault` единственный; валидация `HH:MM`, start<end.
- `GET /api/admin/timesheet/templates/status?storeUuid=&month=`
  - `{ hasTemplate, isDefaultApplied, appliedAt, appliedBy, manualDays, lockedDays }`.
- `POST /api/admin/timesheet/templates/:id/apply-preview`
  - `{ storeUuid, month, mode: 'empty'|'template'|'all' }`
  - возвращает: количество сотрудников (из Эвотора), количество дней к созданию/обновлению/пропуску, список закрытых дней, список `manual` дней, которые сохранятся/будут перезаписаны.
- `POST /api/admin/timesheet/templates/:id/apply`
  - `{ storeUuid, month, mode, confirm?: boolean }`
  - применяет ко **всем активным сотрудникам точки**;
  - возвращает `{ count, skippedLocked, skippedManual, employees, month, templateVersion }`;
  - пишет audit `schedule.template.apply`.
- `POST /api/admin/timesheet/day-override`
  - `{ storeUuid, month, day, mode: 'off'|'short'|'work', start?, end?, reason? }`
  - быстрое исключение дня для всех сотрудников точки (`source='manual_day'`), проверяет lock дня;
  - audit `schedule.day_override`.
- Изменение `applyTemplate` в `timesheet.ts`:
  - принимает `mode` вместо только `overwrite` (старый `overwrite` маппить: `true -> all`, `false -> empty`);
  - не перезаписывает `manual`/`manual_day` в режиме `template`;
  - считает skippedLocked/skippedManual/created/updated;
  - вызывается из авто-заполнения и из API.
- Автозаполнение:
  - `ensureAutoTemplate(db, { storeUuid, month })`:
    - если у точки нет default-шаблона - не создаёт данные молча (или создаёт default template по настройке, но не применяет без явного действия);
    - если месяц пустой (0 строк плана за месяц) и не закрыт - применяет default-шаблон ко всем активным сотрудникам точки, `source='auto_template'`;
    - вызывается в `GET /timesheet` при открытии месяца и после синхронизации новых сотрудников (только для пустых дней);
    - не выполняется для исторических/закрытых месяцев без явного apply.
  - Новый сотрудник: при `GET /timesheet` для открытого месяца, если у сотрудника нет ни одной строки плана за этот месяц - применить default-шаблон ко всем дням месяца; если строки уже есть - не трогать (админ может нажать «Применить к месяцу»).

### Права и аудит

- owner/manager - редактировать шаблон, применять, day override;
- viewer/accountant - просмотр/экспорт;
- каждое применение/изменение - `timesheet_audit_log` (`schedule.template.save`, `schedule.template.apply`, `schedule.day_override`), с before/after и month.

## 3.5. Frontend UI

### Шаблон недели (`TemplateEditor.tsx` / `ScheduleTemplatePanel`)

- Вкладка/редактор **«Шаблон недели»**:
  - один активный шаблон по умолчанию;
  - 7 строк Пн–Вс: `Рабочий/Выходной`, `Начало`, `Конец`;
  - поле/строка «Рабочий день по умолчанию» - единый полный рабочий день, который подставляется новым/пустым дням;
  - подсказка: «Заполните неделю один раз - она повторяется для всех сотрудников. Ручные изменения сохраняются при повторном применении в режиме „Заменить шаблонные дни“»;
  - `Сохранить шаблон`.
- Блок **«Применить к месяцу»** прямо в шаблоне:
  - выбор месяца `<input type="month">` (по умолчанию текущий открытый месяц, можно выбрать любой);
  - показывает: `Сотрудников из Эвотора: N`, `Будет создано/обновлено дней: X`, `Закрытых дней: Y`, `Ручных дней сохранится: Z`;
  - выбор режима: `Заполнить пустые` / `Заменить шаблонные дни (сохранить ручные)` / `Заменить всё` (с подтверждением);
  - кнопка `Применить к выбранному месяцу`;
  - после применения: тост/результат «Применено к декабрю 2026: N сотрудников, X дней; пропущено закрытых Y, сохранено ручных Z»;
  - если шаблон не применён к месяцу - баннер `К выбранному месяцу шаблон ещё не применён`.
- Удалить зависимость от текущего месяца родителя: выбор месяца находится внутри самого шаблона (как просил пользователь).

### Табель

- В шапке — индикатор «Шаблон недели: применён / не применён к месяцу», ссылка/кнопка `Открыть шаблон`.
- Ручные правки:
  - редактирование ячейки/дня делает строку `manual`;
  - в действиях дня — `Сделать выходной для всех`, `Сократить день для всех` (с предпросмотром количества сотрудников);
  - шаблон не затирает manual при `template/empty` режимах.
- При разделении сотрудников (один до обеда, второй после):
  - A: `09:00–13:00` вручную;
  - B: `13:00–18:00` вручную;
  - оба остаются `manual`, повторное применение шаблона в режиме `Заменить шаблонные дни` их не меняет.
- В календаре/таблице видно, какие дни пришли из шаблона, а какие изменены вручную (иконка/бейдж).

## 3.6. Тесты

Backend:
- создание/обновление default-шаблона, единственность `isDefault`, `workdayStart/End`;
- apply:
  - `empty` не перезаписывает существующие дни;
  - `template` перезаписывает auto/template, но сохраняет `manual`/`manual_day`;
  - `all` перезаписывает всё, кроме closed/posted;
  - применяется ко всем активным сотрудникам точки из Эвотора (не только выбранному);
  - выбираемый month (любой, не только текущий);
  - закрытые/проведённые дни пропускаются и попадают в skippedLocked;
- авто-заполнение:
  - пустой открытый месяц получает default-шаблон;
  - уже заполненный месяц не перезаписывается;
  - новые сотрудники из Эвотора получают шаблон в пустых днях;
  - исторический/закрытый месяц авто не заполняется;
- manual split: два сотрудника с разными часами в один день, повторное apply template сохраняет;
- day override off/short для всех;
- audit/права/конфликты.

Frontend:
- TemplateEditor: month picker, режимы, preview, применение ко всем;
- статус «не применён к месяцу»;
- manual правки + повторное применение;
- browser smoke: создать шаблон → применить к месяцу → изменить день → применить снова с сохранением ручных.

## 3.7. Порядок внедрения части 3

1. Миграция 120 (template metadata/workday/version, source/template_id).
2. Backend `applyTemplate` modes + preview/status + auto-ensure + day override + audit; тесты.
3. `TemplateEditor` с выбором месяца, preview и режимами; статус в `Timesheet`.
4. Ручные исключения/индикаторы, интеграция с half-period locks.
5. Browser/E2E проверка.

### Критерии готовности части 3

- Один раз заполненный шаблон недели автоматически повторяется для новых пустых месяцев и всех сотрудников Эвотора.
- В шаблоне есть выбор месяца и кнопка «Применить к выбранному месяцу», которая применяет шаблон ко всем сотрудникам точки.
- Если шаблон не был применён к месяцу - это явно видно, применение в один клик.
- Ручные изменения (два сотрудника в один день с разными часами, выходной/сокращённый день декабря) сохраняются и не затираются шаблоном в безопасном режиме.
- Закрытые/проведённые половины не перезаписываются.
- Все изменения шаблонов/применений/ручных дней пишутся в аудит; UI показывает результат применения.

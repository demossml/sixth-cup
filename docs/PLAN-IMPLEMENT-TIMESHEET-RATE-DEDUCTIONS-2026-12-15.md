# План внедрения: ставка за час, изменение ставки и взыскания

Дата: 2026-12-15  
Основание: `RESEARCH-TIMESHEET-RATE-DEDUCTIONS-2026-12-15.md`, `PLAN-IMPLEMENT-TIMESHEET-FULL-2026-12-15.md`, текущий код 6.7.  
Статус: план реализации, production-код ещё не менялся.

## 0. Решения, зафиксированные в плане

| Вопрос | Решение |
|---|---|
| Где задаётся стоимость часа | Новый раздел «Настройки табеля» → вкладка «Ставки», доступный из «Табеля» и «Зарплаты»; маршрут `/timesheet/settings`. |
| У кого задаётся ставка | У сотрудника из Эвтора в разрезе точки (`store_uuid + staff_id`). Дополнительно опциональная ставка по умолчанию для точки - только как подсказка при вводе, не как скрытая замена индивидуальной ставки. |
| Единица ставки | Рубли/копейки за час, хранится в копейках (`hourly_rate_kop`). |
| Действие новой ставки | По **бизнес-дню** точки: новый день с `effective_from` включительно целиком считается по новой ставке; день не делится по часам. |
| Изменение «сегодня» | Если `effective_from = сегодня`, весь сегодняшний бизнес-день идёт по новой ставке. |
| Варианты даты изменения | 1) `from_date` - с выбранной даты; 2) `from_period_start` - с начала открытого периода оплаты/месяца, только если в этом диапазоне нет закрытых/проведённых периодов. |
| Закрытый период | Ретроактивное изменение, попадающее в `closed`/`posted`, запрещено (`423`); UI показывает blocker и предлагает дату после закрытого периода/следующий открытый период/корректировку. |
| Подтверждение ретроактивного изменения | Обязательный preview-impact + явное подтверждение (`confirm`) для `from_period_start` и для даты в прошлом. |
| Взыскания | Отдельная сущность `timesheet_deductions`; типы `fine`, `depremirovanie`, `material_damage`, `other`; сумма в копейках; причина и основание. |
| Правовой режим | Интерфейс предупреждает: дисциплинарного штрафа как удержания из зарплаты в ТК РФ нет; лимит удержаний по инициативе работодателя - 20% выплаты (исключения 50/70%). Система не называет любую сумму юридически безупречным штрафом; фиксирует тип/основание/подтверждение. |
| Расчёт | `Начислено (gross)` = часы × ставка; `Удержания` = активные взыскания целевого периода; `К выплате (net)` = gross - deductions. Налоги/взносы в 6.7 пока не считаются; это явно указывается. |
| Где действуют взыскания | Привязаны к конкретному payroll-периоду (`YYYY-MM-1`, `YYYY-MM-2` или `YYYY-MM`); в закрытом/проведённом периоде не меняются. |
| Роли | owner/manager - создание/изменение/отмена; accountant/viewer - чтение/экспорт только; APK - ничего из ставок/взысканий не видит. |
| Технологии | Backend Hono/zod/better-sqlite3 + уже установленный `xlsx`; frontend-admin React + существующие UI-компоненты; новых зависимостей нет. |

## 0.1. Автоматическая синхронизация сотрудников из Эвтора

Чтобы экран «Табель» и «Настройки табеля» не показывали «Сотрудники ещё не синхронизированы», синхронизация справочника запускается **автоматически**, без ручных действий:

- при сохранении/изменении токена Эвтора (`POST/PUT /api/admin/evotor/tokens`) уже вызывается `syncEvotorDirectory`;
- при старте backend, если токен Эвтора настроен, выполняется первичная синхронизация;
- `ensureEvotorDirectoryFresh(db)` вызывается автоматически в:
  - `GET /api/admin/timesheet`;
  - `GET /api/admin/pay-settings`;
  - `GET /api/admin/evotor/stores`;
  - `GET /api/admin/evotor/devices`;
- TTL успешной синхронизации - 5 минут; если сотрудников 0, прошлая синхронизация не удалась или истёк TTL - синхронизация выполняется повторно;
- параллельные запросы объединяются (in-flight promise), чтобы не делать несколько одинаковых запросов к Эвтору;
- результат пишется в `evotor_directory_sync_state` (last_synced_at, last_ok, last_error, stores/devices/employees);
- в тестах автоматический sync отключён по умолчанию (`VITEST`) и включается явно; production всегда синхронизирует;
- если у точки ещё нет сотрудников, UI показывает не только текст, но и кнопку «Повторить синхронизацию» как fallback; в обычном сценарии никаких действий не требуется - сотрудники появляются автоматически.

## 1. Что уже есть и что меняем

### Есть
- `staff_pay_rates` (`store_uuid`, `staff_id`, `hourly_rate_kop`, `effective_from`, `effective_to`, `created_by`, `created_at`, `updated_at`) - история ставок.
- `computePayroll` уже выбирает ставку по каждому дню (`effective_from <= day <= effective_to`), то есть день фактически не делится по часам.
- `savePayRate` закрывает предыдущую открытую ставку за день до новой даты и проверяет `timesheet_periods` на `closed/posted`.
- `timesheet_periods` / `snapshots` / `postings` / `audit` уже реализованы.
- В `Payroll.tsx` есть простая форма ставки и таблица расчёта.
- `Timesheet.tsx` и `frontend-admin/src/timesheet/*` - календарь, таблица, закрытие/проведение/reopen.

### Меняем
1. Добавить раздел настроек «Ставки и взыскания».
2. Добавить preview изменения ставки и выбор режима `from_date` / `from_period_start`.
3. Уточнить серверную логику закрытых периодов и будущих ставок.
4. Добавить `timesheet_deductions`, расчёт `gross/deductions/net`, отмену и аудит.
5. Расширить Payroll UI и XLSX/CSV/JSON/Т-13.
6. Добавить права/предупреждения/тесты.

---

## 2. Миграция 116

Файл: `backend/src/db/migrations/116_timesheet_deductions.sql`.

```sql
ALTER TABLE staff_pay_rates ADD COLUMN change_mode TEXT NOT NULL DEFAULT 'from_date';
ALTER TABLE staff_pay_rates ADD COLUMN reason TEXT;
ALTER TABLE staff_pay_rates ADD COLUMN source_doc TEXT;

CREATE TABLE IF NOT EXISTS store_pay_settings (
  store_uuid TEXT PRIMARY KEY,
  default_hourly_rate_kop INTEGER CHECK(default_hourly_rate_kop IS NULL OR default_hourly_rate_kop > 0),
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS timesheet_deductions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  staff_id INTEGER NOT NULL REFERENCES staff_members(id) ON DELETE CASCADE,
  evotor_employee_uuid TEXT,
  amount_kop INTEGER NOT NULL CHECK(amount_kop > 0),
  kind TEXT NOT NULL CHECK(kind IN ('fine','depremirovanie','material_damage','other')),
  reason TEXT NOT NULL,
  basis_doc TEXT,
  business_date TEXT NOT NULL,
  target_period_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','cancelled')),
  employee_ack_at INTEGER,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER,
  cancelled_by TEXT,
  cancelled_at INTEGER,
  cancel_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_deductions_store_period
  ON timesheet_deductions(store_uuid, target_period_key, status);
CREATE INDEX IF NOT EXISTS idx_deductions_staff
  ON timesheet_deductions(store_uuid, staff_id, business_date);
```

Правила миграции:
- существующие ставки получают `change_mode='from_date'`;
- существующие данные не переписываются;
- новые поля nullable/default, миграция безопасна для production;
- добавить `updated_at`/`created_at` индексы при необходимости.

---

## 3. Backend: ставки и preview

### 3.1. Новый/изменяемый код

| Файл | Изменение |
|---|---|
| `backend/src/modules/staff/payroll.ts` | rate lookup по дням оставить; добавить `listPayRates` c историей/current; `previewPayRateChange`; обновить `savePayRate`; добавить расчёт deductions/gross/net. |
| `backend/src/modules/staff/payRateChanges.ts` (новый) | `resolveRateChange`, `previewRateChange`, `applyRateChange`, проверки overlap/closed, impact-расчёт, аудит. |
| `backend/src/modules/staff/timesheetDeductions.ts` (новый) | CRUD/отмена, валидация периода, предупреждения, список, audit. |
| `backend/src/modules/staff/timesheetPeriods.ts` | snapshot/preflight: включить deductions/gross/net и warnings по взысканиям. |
| `backend/src/modules/staff/timesheetExport.ts` | колонки gross/deductions/net, лист «Взыскания». |
| `backend/src/modules/staff/timesheetAdminRoutes.ts` | новые endpoints ставок/взысканий, preview, права. |
| `backend/src/config.ts` | опциональный `TIMESHEET_DEDUCTION_STRICT=0|1` (по умолчанию 0 - предупреждать, не блокировать; 1 - блокировать превышение/без основания при закрытии). |
| `backend/src/modules/admin/routes.ts` | permissions `timesheet.rates`, `timesheet.deductions` в `/me`; manager/accountant доступы. |

### 3.2. Термины и правила расчёта

- **Бизнес-день** = локальная дата точки (timezone + dayStartHour, как в `timesheet.ts`).
- **Ставка дня** = последняя активная запись `staff_pay_rates`, где `effective_from <= day` и (`effective_to IS NULL` или `effective_to >= day`). Пересечения запрещены.
- **День не делится по часам**: если ставка действует с даты `D`, все минуты бизнес-дня `D` считаются по новой ставке.
- **Старые дни не меняются**, если выбран режим `from_date` и дата в будущем/сегодня.
- **`from_period_start`**:
  - вычисляет начало открытого периода:
    * если месячный период (`YYYY-MM`) открыт (`draft/reopened`) и нет закрытых/проведённых периодов, пересекающих `[monthStart .. today/selected]` → `effective_from = monthStart`;
    * если месяц закрыт/есть закрытый полумесяц → вариант блокируется с `blocker: period_locked`; UI предлагает `from_date` или начало открытого полумесяца (`16-е`, если 1–15 закрыт) отдельным вариантом `from_open_payroll_start`;
  - для `from_open_payroll_start`: вычисляется начало полумесяца (`YYYY-MM-01` или `YYYY-MM-16`), в котором лежит дата, при условии что этот полумесяц не `closed/posted` и нет закрытого периода с `period_end >= effective_from`? Проверка: закрытый период, который заканчивается раньше `effective_from`, не мешает; закрытый период, начинающийся/заканчивающийся после effectiveFrom, блокирует, если ставка изменит его дни.
  - В API явно вернуть `effectiveFrom`, `allowed`, `blockers`, `affectedPeriods`, `days`.
- **Проверка lock**:
  ```ts
  // если новая ставка действует с D и существует closed/posted период,
  // чьи дни имеют day >= D, причём эти дни попадают под действие новой ставки
  // (для from_date это дни периода с day >= D; для from_period_start — весь период)
  ```
  Проще и безопаснее: для любого `closed/posted` периода, пересекающегося с диапазоном, где ставка будет применяться, вернуть `423 period_locked`; не позволять менять ставку «в прошлое» через закрытый период. Для будущей даты `D > period_end` закрытый период не пересекается и разрешён.
- **Будущие ставки**:
  - если уже есть будущая ставка `effective_from > D`, новая ставка получает `effective_to = next.effective_from - 1`;
  - если есть будущая ставка с `effective_from = D`, заменить/отклонить по правилам (`409 rate_exists`);
  - нельзя иметь две открытые ставки.
- **Причина**: поле `reason` обязательно для ретроактивного изменения (`mode=from_period_start` или дата в прошлом) и рекомендуется для всех изменений.

### 3.3. API ставок

#### `GET /api/admin/pay-settings?storeUuid=`
Возвращает настройки точки и сотрудников для страницы «Настройки табеля»:
```json
{
  "ok": true,
  "storeUuid": "...",
  "defaultHourlyRateKop": null,
  "employees": [
    {
      "staffId": 12,
      "name": "Анна Иванова",
      "position": "Бариста",
      "evotorEmployeeUuid": "...",
      "currentRate": { "hourlyRateKop": 30000, "effectiveFrom": "2026-12-01" },
      "nextRate": null,
      "history": [
        { "id": 1, "hourlyRateKop": 28000, "effectiveFrom": "2026-11-01", "effectiveTo": "2026-11-30", "changeMode": "from_date", "reason": "..." }
      ]
    }
  ]
}
```
- сотрудники только `staff_store_links`/Evotor, без ручного создания;
- manager может читать даже если `/staff` закрыт.

#### `PUT /api/admin/pay-settings/default-rate`
`{storeUuid, defaultHourlyRateKop|null}` - owner/manager; только подсказка для формы, не меняет существующие ставки; audit.

#### `POST /api/admin/pay-rates/preview-change`
Request:
```json
{
  "storeUuid": "...",
  "staffId": 12,
  "hourlyRateKop": 32000,
  "effectiveDate": "2026-12-15",
  "mode": "from_date",
  "periodStartKind": "month"
}
```
`mode`: `from_date` | `from_period_start` | `from_open_payroll_start`; `periodStartKind` optional (`month` default; `half_1`/`half_2` derived).
Response:
```json
{
  "ok": true,
  "allowed": true,
  "mode": "from_date",
  "effectiveFrom": "2026-12-15",
  "currentRate": {"hourlyRateKop": 30000, "effectiveFrom": "2026-11-01"},
  "newRate": {"hourlyRateKop": 32000},
  "requiresConfirmation": false,
  "blockers": [],
  "warnings": [],
  "affectedPeriods": [
    {"periodKey":"2026-12-2","status":"draft","from":"2026-12-16","to":"2026-12-31","amountDeltaKop": 12000}
  ],
  "days": [
    {"day":"2026-12-15","minutes":540,"oldRateKop":30000,"newRateKop":32000,"oldAmountKop":270000,"newAmountKop":288000,"deltaKop":18000}
  ],
  "summary": {"oldGrossKop": ..., "newGrossKop": ..., "deltaKop": ...}
}
```
- считается по текущему `buildTimesheet` + эффективным минутам;
- `allowed=false` при `period_locked`, `overlap`, `invalid_rate`, `invalid_date`;
- `requiresConfirmation=true` для ретроактивного режима (`from_period_start`, `from_open_payroll_start`, дата < сегодня, либо если меняется уже рассчитанный открытый период);
- preview **не меняет БД**.

#### `PUT /api/admin/staff/:id/pay-rate`
Request:
```json
{
  "storeUuid": "...",
  "hourlyRateKop": 32000,
  "effectiveDate": "2026-12-15",
  "mode": "from_date",
  "periodStartKind": "month",
  "confirm": false,
  "reason": "Повышение ставки"
}
```
(старое поле `effectiveFrom` поддерживать как alias `effectiveDate` для обратной совместимости).
- owner/manager;
- вызывает `previewRateChange`; если blockers → `423` (period_locked) / `400` / `409`;
- если `requiresConfirmation && !confirm` → `409 { code:'confirmation_required', preview }`;
- при успехе:
  - закрывает предыдущую ставку `effective_to = effectiveFrom - 1` (если есть);
  - если есть будущая ставка, ограничивает `effective_to` днём перед ней;
  - вставляет новую ставку с `change_mode`, `reason`, `created_by`;
  - audit `rate.create` с before/after снимком, mode, reason, расчётом delta;
  - возвращает `{ ok:true, rate, preview }`.
- Особый случай «сегодня»:
  - UI default ставит `effectiveDate = today` и `mode=from_date`;
  - backend применяет ставку к сегодняшнему бизнес-дню целиком; отдельного дробления по часам нет.
- Отмена/удаление ставки: не удалять физически; для истории можно добавить `void` только на будущую/неиспользованную ставку (фаза 2; в MVP замена через новую ставку с датой).

### 3.4. Аудит ставок
В `timesheet_audit_log`:
- `entity_type='rate'`, `action='rate.create'`, `entity_id=staffId`;
- `before_json` - прежняя ставка/interval;
- `after_json` - новая ставка + mode + effectiveFrom/To + preview.summ; `reason`.
- UI «История ставок» берёт историю из `pay-settings` + audit.

---

## 4. Backend: взыскания и расчёт net

### 4.1. Сервис `timesheetDeductions.ts`

Функции:
- `listDeductions(db, {storeUuid, month, staffId, status})`;
- `createDeduction(db, input)`:
  - `staffId` существует, active, принадлежит точке;
  - `amountKop` integer > 0, разумный верхний предел (например 100 000 000 копеек);
  - `kind` из enum;
  - `reason` min 3 символа;
  - `businessDate` valid YYYY-MM-DD;
  - `targetPeriodKey`: если не передан, вычислить:
    * день 1..15 → `YYYY-MM-1`;
    * день 16..end → `YYYY-MM-2`;
    * если передан `all`/`month` → `YYYY-MM`;
  - проверить, что целевой период существует/создан и не `closed/posted`; если `closed/posted` → `423 period_locked`; если его нет - создать draft через `ensurePeriodRow`? Не создавать период при простом вводе, а валидировать: целевой период должен быть открыт или создан draft (ensurePeriodRow для соответствующего kind); для месяца `${month}` kind month;
  - `fine`: не блокировать, но вернуть `warnings: ['fine_legal_warning', ...]` + требовать `basisDoc` непустой? В MVP `basisDoc` настоятельно рекомендуется; при `strict=1` требовать; предупреждение о ТК;
  - audit `deduction.create`.
- `updateDeduction(db, id, patch)`:
  - только `status='active'`, целевой период не locked; менять amount/reason/basis/businessDate/targetPeriodKey (с проверкой нового периода);
  - audit before/after.
- `cancelDeduction(db, id, reason, actor)`:
  - reason обязателен;
  - only active; closed/posted period → `423`;
  - `status='cancelled'`, `cancel_reason`, audit; не удалять.
- `deductionsForPeriod(db, storeUuid, periodKey)` - active, target key;
- `deductionWarnings(row, grossAmountKop, strict)`:
  - `fine_without_basis`;
  - `fine_legal_warning` (если kind fine);
  - `deductions_exceed_20_percent` (сравнение с gross; в UI прямо указать «ориентир 20% от начисленной суммы; НДФЛ не рассчитывается»);
  - `deductions_exceed_gross` (net < 0);
  - `no_basis` для material_damage/other;
  - при `strict=1` эти warnings становятся blockers на close/preflight (или запрет create? план: предупреждение при вводе, блокировка close).

### 4.2. Расчёт `computePayroll`

Для каждой строки сотрудника:
- `grossAmountKop` — текущая сумма `amountKop` (часы × ставка по сегментам);
- `deductions`: `deductionsForPeriod` для `periodKey` (для `period='all'` включать целевые `YYYY-MM`, `YYYY-MM-1`, `YYYY-MM-2` без двойного вычитания; для half — только конкретный half);
- `deductionsKop = sum(active amount)`;
- `netAmountKop = grossAmountKop == null ? null : grossAmountKop - deductionsKop`;
- `warnings`: warning по каждому взысканию + лимит/отсутствие основания;
- в `rows` вернуть массив `deductions` (id, kind, amountKop, reason, basisDoc, businessDate, targetPeriodKey, status, warnings);
- `totals`: `grossAmountKop`, `deductionsKop`, `netAmountKop` (null если неполный расчёт);
- `status/revision/fromSnapshot` сохранить.
- Для `period=all`: чтобы не было двойного списания, вернуть `deductions` по всем half/month ключам месяца, но `targetPeriodKey` каждого виден; при закрытии monthly snapshot фиксируется общая сумма. В UI предупредить, что месячный расчёт включает удержания обоих полумесяцев; если полумесяцы уже выплачены, для следующей выплаты использовать новый период/корректировку, а не повторное списание (см. phase 2).
- `closePeriod` snapshot включает весь payroll (gross/deductions/net) и deduction list; после close/post любые изменения deduction → `423`/требуют reopen.
- `postPeriod` export sums net/gross/deductions; posting amount: **`netAmountKop`**? Важно: ранее posting amount = payroll total amountKop (gross). План: в `payroll_postings.amount_kop` хранить `netAmountKop` (к выплате) и добавить? В таблице сейчас одно amount; для совместимости добавить `gross_amount_kop`, `deductions_kop`? Миграция: add columns to `payroll_postings` or store in snapshot/export; plan add `gross_amount_kop`, `deductions_kop`, `net_amount_kop`; `amount_kop` оставить как net alias или gross? For compatibility, set `amount_kop = netAmountKop`? Existing code/tests expect amountKop = gross maybe; plan specify new columns and define `amount_kop` = net for payout? Research: postings should show net payout; better add columns and set `amount_kop` to net? To avoid breaking existing views, plan explicitly: `amount_kop` = `netAmountKop` (к выплате), `gross_amount_kop`, `deductions_kop`; update tests/UI. Include in migration 116 maybe `ALTER TABLE payroll_postings ADD COLUMN gross_amount_kop INTEGER; ...`.
- `GET /api/admin/payroll` includes `rows` net fields; `Payroll.tsx` update.

### 4.3. API взысканий

- `GET /api/admin/timesheet/deductions?storeUuid=&month=YYYY-MM&staffId=&status=active|cancelled`
  - возвращает список + totals active; доступ viewer/accountant read.
- `POST /api/admin/timesheet/deductions`
```json
{
  "storeUuid":"...",
  "staffId": 12,
  "amountKopecks": 50000,
  "kind": "fine",
  "reason": "Опоздание 15.12",
  "basisDoc": "Акт №12 от 15.12.2026",
  "businessDate": "2026-12-15",
  "targetPeriodKey": "2026-12-2",
  "employeeAckAt": null
}
```
→ `{ok:true, deduction, warnings:[]}`; при locked `423`.
- `PATCH /api/admin/timesheet/deductions/:id` (active, open target; fields amount/kind/reason/basisDoc/businessDate/targetPeriodKey/employeeAckAt) → updated + warnings; audit.
- `POST /api/admin/timesheet/deductions/:id/cancel` `{reason}` → cancelled + audit; locked `423`.
- `DELETE` не использовать (только cancel); UI без физического удаления.
- `GET /api/admin/timesheet/periods/preflight` добавить `deductionWarnings`; при `TIMESHEET_DEDUCTION_STRICT=1` warnings с code `deduction_*` становятся blockers; иначе warnings требуют `acceptWarnings`.
- `GET /api/admin/payroll` содержит deductions.

### 4.4. Аудит и права
- `timesheet_audit_log`: `entity_type='deduction'`, `action=deduction.create/update/cancel`; `before_json/after_json`, `reason`, actor/role, revision.
- `/api/admin/me`: permissions:
  - owner/manager: `timesheet.rates`, `timesheet.deductions`, `payroll.read`;
  - accountant: `payroll.read`, `timesheet.export` (без write);
  - viewer: read/export.
- Middleware уже блокирует запись accountant/viewer; route проверяет role для операций чувствительных? owner/manager.
- Strict-mode env `TIMESHEET_DEDUCTION_STRICT=1` documented in `.env.example` (default 0).

---

## 5. Frontend-admin: настройки, ставки, взыскания

### 5.1. Маршрут и навигация
- Новый компонент `frontend-admin/src/pages/TimesheetSettings.tsx`.
- Route `timesheet/settings` в `frontend-admin/src/App.tsx` (lazy) и заголовок в `Shell.tsx` (`'/timesheet/settings': 'Настройки табеля'`).
- Кнопка «Настройки табеля» в шапке `Timesheet.tsx` и ссылка/кнопка в `Payroll.tsx` (`navigate('/timesheet/settings')`), без необходимости искать в меню.
- Вкладки:
  - «Ставки»;
  - «Взыскания».
- Точка берётся из `localStorage`/текущего выбора; сотрудники приходят из Эвотора (`/pay-settings`), не создаются вручную.

### 5.2. Вкладка «Ставки»
Компоненты:
```text
frontend-admin/src/timesheet/RateSettingsPanel.tsx
frontend-admin/src/timesheet/RateChangeDialog.tsx
frontend-admin/src/timesheet/RateHistoryDrawer.tsx
```
- Таблица сотрудников:
  - аватар/цвет, ФИО, должность (`position` из Эвотора), текущая ставка ₽/час, дата начала, `nextRate` (если запланирована будущая), кнопка «Изменить ставку», «История».
  - если ставка не задана - badge «Ставка не задана» и кнопка «Задать ставку».
- `RateChangeDialog`:
  - employee read-only from Evotor;
  - current rate;
  - new rate input ₽/час (парсинг `,`/`.`; перевод в копейки; >0; подсказка «ставка хранится в копейках»);
  - effective date default **сегодня** (локальная дата; `YYYY-MM-DD`);
  - mode selector:
    1) `С даты изменения` (по умолчанию): caption «Весь день с выбранной даты — по новой ставке. Если дата сегодня, весь сегодняшний день считается по новой ставке»;
    2) `С начала открытого периода` / `С начала месяца`: доступность запрашивается preview; caption «Пересчитает дни открытого периода с начала; закрытые периоды изменить нельзя»;
  - reason input (required for retroactive/from_period_start; optional/recommended for from_date);
  - live preview `POST /pay-rates/preview-change` on blur/change (debounce 250мс):
    * current -> new rate, effectiveFrom;
    * affected periods and days; delta; warnings/blockers;
    * if blockers: red list, apply disabled;
    * if requiresConfirmation: checkbox «Понимаю, будут пересчитаны открытые дни»;
  - buttons Отмена / Применить;
  - after save: toast, reload settings/payroll/timesheet, close.
  - no manual save without confirmation for retroactive.
- `RateHistoryDrawer`:
  - список ставок с effective_from/to, rate, change_mode, reason, created_by/at; audit entries; close.
- Default rate for store (optional): небольшая карточка «Ставка по умолчанию для подсказки»; не применяется к существующим сотрудникам без явного действия; owner/manager edit.

### 5.3. Вкладка «Взыскания»
Компоненты:
```text
frontend-admin/src/timesheet/DeductionsPanel.tsx
frontend-admin/src/timesheet/DeductionForm.tsx
```
- Фильтры: месяц, сотрудник, статус (`active/cancelled`), тип.
- Список: дата, сотрудник, тип, сумма, причина/основание, период, статус, автор, действия (редактировать/отменить для active в открытом периоде; просмотр для cancelled).
- Форма добавления/редактирования:
  - сотрудник (Evotor select)
  - сумма ₽ (parse → копейки)
  - тип: `Штраф` (`fine`, с предупреждением), `Депремирование`, `Материальный ущерб`, `Иное удержание`
  - дата события (`businessDate`, default сегодня)
  - период удержания: default текущий открытый payroll-период по дате; select `1–15`, `16–конец`, `месяц`; disabled/blocked если выбранный закрыт/проведён;
  - причина (required min 3), основание/документ (required для material_damage/other; рекомендуется для fine);
  - опционально `employeeAckAt` checkbox/date;
  - предупреждения live:
    * `fine`: «По ТК РФ дисциплинарный штраф не входит в перечень удержаний из зарплаты. Проверьте основание/оформление; программа не заменяет юридическую проверку»;
    * отсутствие основания;
    * превышение 20% (spinner/подсказка: рассчитывается от gross; НДФЛ в 6.7 не рассчитывается);
  - buttons Сохранить / Отмена;
- при попытке изменить в закрытом/проведённом периоде: объяснение и ссылка «Открыть период» (если есть право) / только просмотр;
- отмена active: обязательное reason, подтверждение, audit; запись остаётся в списке cancelled.
- Суммы: ввод рублей с копейками; хранить в `amountKopecks`; UI formatting `1 000,00 ₽`.

### 5.4. Payroll.tsx и Timesheet.tsx
- `Payroll.tsx`:
  - колонки: `Сотрудник | План | Факт Эвотор | Корректировка | В расчёте | Ставка | Начислено | Удержания | К выплате | Предупреждения`;
  - суммы `grossAmountKop`, `deductionsKop`, `netAmountKop`; для старых ответов fallback `amountKop` = gross;
  - раскрытие строки/модалка «Удержания сотрудника» со списком reason/basis/kind;
  - предупреждения по удержаниям и `fine` подсвечивать;
  - кнопка «Настройки табеля» / «Ставки и взыскания»;
  - при snapshot/closed/posted - read-only.
- `Timesheet.tsx`:
  - кнопка «Настройки табеля» в шапке;
  - если есть активные взыскания в открытом периоде - badge «Взыскания: N»/сумма (ссылка на настройки);
  - закрытие периода preflight уже показывает warnings по взысканиям (backend).
- Экспорт:
  - XLSX: колонки `Начислено`, `Удержания`, `К выплате`; новый лист `Взыскания` (Сотрудник, Дата, Тип, Сумма, Причина, Основание, Период, Статус, Автор, Дата создания);
  - CSV/JSON/T-13: добавить колонки/JSON `grossAmountKop, deductionsKop, netAmountKop, deductions[]`; Т-13 лист остаётся табелем, зарплата/взыскания отдельными листами.
- CSS: стили для settings tabs/form/warnings в `timesheet/timesheet.css`, существующие классы kit.

---

## 6. Закрытие, snapshot, reopen, права

- `closePeriod`:
  - payload `payroll` уже содержит новые поля; `deductions` сохраняются в snapshot;
  - preflight:
    - blockers: при `TIMESHEET_DEDUCTION_STRICT=1` - `deduction_limit_exceeded`/`deduction_no_basis`/`fine_without_basis`;
    - warnings: `fine_legal_warning`, `deduction_without_basis`, `deduction_exceeds_20_percent`, `deduction_exceeds_gross`;
  - warnings требуют accept; blockers блокируют close.
- `postPeriod`:
  - `payroll_postings` добавить `gross_amount_kop`, `deductions_kop`, `net_amount_kop`; `amount_kop` синхронизировать с net (для выплаты); обновить UI/export/тесты;
  - snapshot hash включает deductions;
  - повторный post идемпотентен.
- `reopen`:
  - старое snapshot с deductions сохраняется; после reopen можно менять ставки/удержания в открытом периоде; новое close создаёт новую ревизию;
  - posted reopen reversing создаёт обратную запись с net/gross/deductions.
- locked period:
  - `savePayRate`, `create/update/cancelDeduction`, `close/post` проверяют `timesheet_periods`;
  - UI `423` показывает понятное сообщение, не теряет введённые значения.
- Права:
  - `owner/manager` - edit rates/deductions; manager exceptions в `MANAGER_BLOCKED` для `/pay-settings`, `/pay-rates`, `/timesheet/deductions` (как уже сделано для `/staff/:id/pay-rate`);
  - `accountant` - GET + export; не может менять;
  - `viewer` - read/export;
  - APK - не получает ставки/удержания (endpoint `/api/devices/timesheet` не меняется; admin endpoints недоступны).

---

## 7. Тесты

### Backend
Новые/обновлённые:
- `pay-rate-change.test.ts`:
  - `from_date = today`: сегодняшний день целиком new rate; вчера old;
  - `from_date = 20` в открытом месяце: дни 1–19 old, 20–end new; нет деления по часам;
  - `from_period_start` в открытом периоде: все дни периода new; preview delta = фактическое изменение суммы;
  - `from_period_start` при закрытом half1/месяце: `423`, blockers в preview;
  - `from_date` внутрь закрытого периода: `423`;
  - `requiresConfirmation`: без `confirm` → `409`, с `confirm` → 200;
  - будущая ставка: не влияет на текущий расчёт до даты; следующая ставка ограничивает `effective_to`;
  - пересечения/невалидные ставки/дата → 400/409;
  - multi-store: ставка в store A не меняет расчёт store B;
  - audit before/after/reason; история содержит все записи.
- `timesheet-deductions.test.ts`:
  - создание/список/редактирование/отмена active; нельзя edit/cancel в closed/posted → 423;
  - target period default по дате (1–15/16–end) и явный month; несколько взысканий;
  - payroll rows gross/deductions/net; totals; period 1/2/all; snapshot;
  - `fine` без basis/превышение 20%/net<0 → warnings; strict mode blockers/close rejection;
  - отмена с причиной + audit; cancelled не учитывается в расчёте;
  - reopen периода -> снова можно менять; новое close snapshot ревизии;
  - export XLSX содержит лист «Взыскания» и колонки gross/deductions/net (через SheetJS).
- `timesheet-periods.test.ts` обновить под новые поля postings/amount; `staff-admin`, `contract-admin-routes` (новые endpoints) и др.
- Проверить права owner/manager/accountant/viewer.

### Frontend-admin
- Pure helpers/tests (`vitest`):
  - `rateUtils.ts` (parse rub→kopecks, format, `resolveRateModeLabel`, preview formatting, validation);
  - `deductionUtils.ts` (kind labels/warnings, limit 20% check, period default);
  - component/view smoke tests where feasible; `npm run typecheck`, `npm test`, `npm run build`.
- Browser smoke with mocked API:
  - settings page renders employees/rates; rate dialog preview/disabled blockers; deductions form/list; Payroll columns; no runtime errors.
- Ручной сценарий:
  1. задать ставку сегодня -> весь сегодняшний день new; payroll.
  2. изменить ставку с даты 20 -> дни 1–19 old, 20+ new.
  3. изменить с начала открытого месяца -> preview delta, подтвердить; проверить сумму/аудит.
  4. закрыть half1; попробовать изменить с начала месяца -> блок; изменить с 16-го -> разрешено.
  5. добавить взыскание; проверить gross/deductions/net; добавить `fine` без основания/превышение 20% -> предупреждение; закрыть период; попробовать изменить -> 423; reopen -> изменение -> новая ревизия.
  6. экспорт XLSX/CSV: лист «Взыскания», колонки net; snapshot совпадает.
  7. accountant/viewer read-only.

---

## 8. Порядок выполнения

### Этап 0. Подготовка
- Согласовать открытые вопросы §9 (можно принять рекомендации по умолчанию).
- Backup БД; проверить миграции 114/115; прогон текущих тестов.

### Этап 1. Backend: ставки и preview
- Миграция 116 (поля ставок, `store_pay_settings`).
- `payRateChanges.ts`: `resolve`, `preview`, `apply`; интеграция с `payroll.ts`/locks/audit.
- Endpoints `/pay-settings`, `/pay-rates/preview-change`, обновлённый `PUT /staff/:id/pay-rate`.
- Тесты ставок; typecheck.

### Этап 2. Backend: взыскания и расчёт net
- `timesheet_deductions` (migration 116), `timesheetDeductions.ts`, endpoints.
- `computePayroll` gross/deductions/net; snapshot/export; preflight warnings/strict.
- `payroll_postings`/snapshot fields; тесты взысканий и экспорта.

### Этап 3. Frontend: настройки, ставки, взыскания
- `TimesheetSettings.tsx` + route `/timesheet/settings` + ссылки в `Timesheet`/`Payroll`.
- `RateSettingsPanel`, `RateChangeDialog`, `RateHistoryDrawer`.
- `DeductionsPanel`, `DeductionForm`, warnings/legal labels.
- обновить `Payroll.tsx` (gross/deductions/net, раскрытие), `Timesheet.tsx` (кнопка/badge).
- CSS, typecheck, tests, mocked-browser smoke.

### Этап 4. Проверка и выкладка
- Full backend tests; frontend-admin typecheck/test/build.
- Backup БД; миграция 116; деплой backend; пересборка frontend-admin; проверить production `/health`, `/me` permissions, preview/save ставки и взыскания на тестовой точке.
- APK не меняется; новая версия APK не требуется (ставки/удержания только админка).

### Этап 5 (фаза 2, после согласования)
- Рассрочки/частичные удержания с переносом остатка.
- Налоговый модуль/НДФЛ для расчёта 20% от суммы после НДФЛ.
- Отмена/сторно будущих ставок; массовое изменение ставок; уведомления сотрудникам; экспорт в 1С.
- Расширенные типы удержаний/исполнительные документы (50/70%).
- История изменений ставок в отдельном журнале с diff.

---

## 9. Открытые решения

1. **Ставка по умолчанию для точки**: включаем в MVP (`store_pay_settings`) как подсказку или оставляем только индивидуальную ставку? Рекомендация: включаем подсказку, но не подменяем индивидуальную.
2. **Тип `fine`**: оставляем как внутренний тип с юридическим предупреждением (рекомендация) или убираем «штраф» и оставляем только «депремирование/материальный ущерб/иное удержание»?
3. **Лимит 20%**: предупреждение + подтверждение owner (по умолчанию) или жёсткая блокировка? Рекомендация: `TIMESHEET_DEDUCTION_STRICT=0` по умолчанию, можно включить 1.
4. **НДФЛ**: в 6.7 налогов нет; 20% пока считаем от gross с подписью-предупреждением. Нужен ли налоговый расчёт для точного лимита?
5. **При закрытом 1–15 и смене «с начала месяца»**: блокировать месяц; предлагать «с начала открытого полумесяца» (`16-е`) или дату (рекомендация).
6. **Период удержания по умолчанию**: по дате (1–15/16–end) или всегда текущий открытый период? Рекомендация: по дате, с возможностью выбрать период и блокировкой закрытых.
7. **Кто вводит/отменяет взыскания**: owner/manager (рекомендация) или только owner?
8. **Рассрочка/частичное удержание**: вне MVP, фаза 2.
9. **Нужно ли отдельное уведомление/ознакомление сотрудника с взысканием** (`employeeAckAt`)? В MVP поле есть, но необязательное; в фазе 2 — уведомления/подпись.

## 10. Критерии приёмки

- В `/timesheet/settings` видны сотрудники из Эвотора с текущей ставкой/историей; ручное создание сотрудников отсутствует.
- Изменение ставки с сегодняшней даты применяет новую ставку ко всему сегодняшнему дню; с середины периода делит **по дням**, не по часам.
- При изменении с начала открытого периода показывается preview и требуется подтверждение; при наличии закрытого периода в диапазоне изменение блокируется (`423`) с понятным объяснением и альтернативами.
- Preview совпадает с фактическим пересчётом; история/аудит сохраняются.
- Взыскания можно добавлять/редактировать/отменять с причиной/основанием; в закрытом периоде нельзя; отмена сохраняет историю.
- Payroll показывает `Начислено / Удержания / К выплате`; snapshot/export включают взыскания и итоги; `fine`/лимит/без основания дают предупреждения (или блокировку в strict).
- Роли и права соблюдены; APK не изменился и не раскрывает ставки/удержания.
- Все тесты backend/frontend зелёные; production migration 116 выполняется на backup-копии; ручной чек-лист пройден.

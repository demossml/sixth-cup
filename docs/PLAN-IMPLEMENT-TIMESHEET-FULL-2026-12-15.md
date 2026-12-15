# Подробный план внедрения табеля 6.7

Дата: 2026-12-15  
Основание: `TIMESHEET-RESEARCH-RESULTS.md`, `TIMESHEET-EVOTOR-DATA-MAP.md`, `RESEARCH-TIMESHEET-UX.md`, `TIMESHEET-UX-SPEC.md`, `TIMESHEET-CLOSE-POSTING-SPEC.md`, `TIMESHEET-PROTOTYPE.html` и текущий код `sixth-cup` / `evotor-app`.  
Статус: план реализации; производственный код ещё не менялся.  

В плане зафиксированы рекомендуемые решения из исследования. Реализация должна следовать им; если владелец изменит решение (например, проводка только в 1С), меняется только соответствующий раздел, остальная архитектура сохраняется.

## 0. Зафиксированные решения

| Вопрос | Решение для реализации |
|---|---|
| Источник сотрудников/точек/касс/адресов | Только Эвотор Cloud. Ручное создание/регистрация/дублирование сотрудников и касс в 6.7 запрещены. |
| Факт работы | Из документов Эвотор (`cash_shifts`/`cash_operations`/`sales_receipts`), с эффективной корректировкой администратора поверх неизменяемого сырого факта. |
| Плановый график | Единственный локальный слой 6.7: шаблоны недели, копирование, пожелания/принятые дни, ручная правка плана. Сотрудники берутся только из Эвтора. |
| Сотрудник в нескольких точках | Отдельная связь `staff_store_links`; не один `store_uuid` в `staff_members`. |
| Роль vs должность | `evotor_role` (`ADMIN/CASHIER/MANUAL`) и `position` («Бариста»/«Кассир») хранятся раздельно; в UI показывается должность/имя, права — отдельно. |
| Интерфейс | Два синхронных режима: календарь как Apple Calendar и таблица как Excel. |
| Лишние действия | При открытии сразу текущая точка/месяц/сотрудники/факт; без мастера настройки, без «создать сотрудника», без обязательного импорта. |
| Закрытие периода | `draft -> closed -> posted`, `reopened`, `reversed`. Полумесяцы `1–15`, `16–конец` + месячный финальный close. |
| «Проводка» | Внутренний ledger `payroll_postings` + XLSX/CSV/Т-13-совместимый экспорт. Прямой коннектор 1С — отдельным этапом после согласования формата. |
| Reopen | `closed`: право reopen + причина + подтверждение/2FA + новая ревизия. `posted`: по умолчанию корректировка следующего периода; исключение — owner-only reopen с reversing-проводкой. |
| Роли админки | `owner`, `manager`, `accountant`, `viewer`; права `approve/close/post/reopen/payroll` раздельные. |
| APK | Табель только read-only, без пожеланий/записи; факт и план из backend. |
| Технологии | Backend: Hono + zod + better-sqlite3 + уже установленный `xlsx` (SheetJS 0.20.3). Admin: React + `@dnd-kit/core` (уже установлен) + собственная Excel-сетка; новых тяжёлых зависимостей не добавлять. |

## 1. Текущее состояние и что нужно изменить

### Уже есть
- `staff_members` синхронизируется из `evotor_employees` (`evotor_employee_uuid`, `source`), `evotor_stores`, `evotor_devices`; `directorySync.ts` умеет `getStores/getDevices/getEmployees`.
- `timesheet.ts`: план/факт, корректировки `timesheet_actual_overrides`, шаблоны, шаблоны недели, публикация, копирование месяца, сверка план/факт, `staff_pay_rates`, расчёт `payroll.ts` за 1–15/16–конец/all.
- `payroll_periods` (draft/approved), `payroll_snapshots` (payload JSON).
- Админка: `/timesheet` (базовая таблица + Drawer + шаблон + override + CSV) и `/payroll` (таблица + ставки + approve/reopen).
- APK: `GET /api/devices/timesheet` read-only, `ShiftApi.timesheetPage`, `staffLinked`; запись пожеланий отключена (`410`).
- Evotor middleware `evotorIdentity`: `Authorization` + `X-Evotor-Store-Uuid` + `X-Evotor-Device-UUID` + `X-Evotor-User-Id`.

### Чего не хватает (полный объём работ)
1. `staff_store_links`: сотрудник может работать в нескольких точках, сейчас хранится один `store_uuid`.
2. Роли/должности Эвтора: сейчас `role` смешивает должность и системную роль; в API Эвтора есть `role` (ADMIN/CASHIER/MANUAL) и `position`; нужно разделить.
3. Ручное создание/изменение сотрудников в API `POST /admin/staff` ещё существует; по требованиям владельца оно должно быть отключено для Evotor-сотрудников.
4. Календарного режима как Apple Calendar нет.
5. Excel-режима нет: только базовая таблица с кликом, без клавиатуры/выделения/copy/paste/fill/undo/закрепления/фильтров.
6. Нет периода как документа: close snapshot / lock / posting / audit / reopen / revision / reversing.
7. Нет XLSX/Т-13 выгрузки; есть только CSV.
8. Нет полноценного управления шаблонами недели в UI (есть минимальный редактор).
9. Нет ролей `accountant` и раздельных прав `approve/close/post/reopen/payroll`; есть только owner/manager/viewer.
10. Нет уведомления о поздних фактах Эвтора после закрытия периода.
11. Нет фоновых/автоматических подсказок при открытии табеля и проверки синхронизации (sync status).
12. Нет тестов на закрытие/проводку/reopen/экспорт/многоточечность/клавиатурную сетку.

---

## 2. Миграции БД

### Миграция 114: сотрудники Эвотора и связи с точками

Файл: `backend/src/db/migrations/114_timesheet_evotor_links.sql`.

```sql
-- Связь сотрудника Эвтора с несколькими точками
CREATE TABLE IF NOT EXISTS staff_store_links (
  staff_id INTEGER NOT NULL REFERENCES staff_members(id) ON DELETE CASCADE,
  store_uuid TEXT NOT NULL,
  evotor_employee_uuid TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(staff_id, store_uuid)
);
CREATE INDEX IF NOT EXISTS idx_staff_store_links_store ON staff_store_links(store_uuid, staff_id);
CREATE INDEX IF NOT EXISTS idx_staff_store_links_evotor ON staff_store_links(evotor_employee_uuid);

ALTER TABLE staff_members ADD COLUMN evotor_role TEXT;
ALTER TABLE staff_members ADD COLUMN position TEXT;
ALTER TABLE evotor_employees ADD COLUMN position TEXT;
ALTER TABLE evotor_employees ADD COLUMN evotor_role TEXT;
ALTER TABLE evotor_employees ADD COLUMN stores_json TEXT;

-- Backfill: существующий store_uuid -> links
INSERT OR IGNORE INTO staff_store_links(staff_id, store_uuid, evotor_employee_uuid, created_at)
SELECT id, store_uuid, evotor_employee_uuid, COALESCE(created_at, CAST(strftime('%s','now') AS INTEGER)*1000)
FROM staff_members
WHERE store_uuid IS NOT NULL AND store_uuid <> '';
```

Правила:
- `directorySync.ts` при синхронизации сотрудника пишет `stores_json` и все элементы `stores[]` в `staff_store_links`; удаляет/помечает отсутствующие связи только после успешного полного синка (не при частичной ошибке).
- `evotor_role = o.role`; `position = o.position ?? o.role ?? 'Сотрудник'`; в `staff_members.role` продолжаем хранить отображаемую должность для обратной совместимости, `evotor_role` — системная роль.
- `listStoreEmployees`/`buildTimesheet` используют `staff_store_links JOIN staff_store_links` (для legacy — fallback на `staff_members.store_uuid`, если links пусты).
- `POST/PUT/DELETE /api/admin/staff` для Evotor-сотрудников: `POST` ручного создания вернуть `410 manual_staff_disabled`; `PATCH` разрешить только локальные поля (например, `active`? нет — активность тоже из Эвотора; разрешить только локальные `positionOverride`/`active`? По требованию — нет ручного ведения; оставить только служебные локальные поля, не имя/роль/точку). Для legacy manual-сотрудников, если они есть, оставить read-only или миграционно пометить `source='manual'` и скрыть из списка после перехода. Тесты `staff-admin.test.ts` переписать под новые правила.

### Миграция 115: периоды, снимки, проводки, аудит, поздние факты

Файл: `backend/src/db/migrations/115_timesheet_periods_audit.sql`.

```sql
CREATE TABLE IF NOT EXISTS timesheet_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  period_key TEXT NOT NULL,          -- 2026-12-1 | 2026-12-2 | 2026-12
  kind TEXT NOT NULL,                -- half_1 | half_2 | month
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', -- draft | closed | posted | reopened | reversed
  revision INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER,
  closed_by TEXT,
  posted_at INTEGER,
  posted_by TEXT,
  current_snapshot_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(store_uuid, period_key)
);
CREATE INDEX IF NOT EXISTS idx_timesheet_periods_store ON timesheet_periods(store_uuid, period_start, period_end);

CREATE TABLE IF NOT EXISTS timesheet_period_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_id INTEGER NOT NULL REFERENCES timesheet_periods(id),
  revision INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  UNIQUE(period_id, revision)
);

CREATE TABLE IF NOT EXISTS payroll_postings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_id INTEGER NOT NULL REFERENCES timesheet_periods(id),
  snapshot_id INTEGER NOT NULL REFERENCES timesheet_period_snapshots(id),
  store_uuid TEXT NOT NULL,
  period_key TEXT NOT NULL,
  amount_kop INTEGER,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | posted | failed | reversed
  export_format TEXT,                  -- xlsx | csv | json | t13
  export_path TEXT,
  external_ref TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  posted_at INTEGER,
  reversed_by INTEGER
);

CREATE TABLE IF NOT EXISTS timesheet_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  period_key TEXT,
  entity_type TEXT NOT NULL,           -- schedule | override | rate | template | period | posting | sync
  entity_id TEXT,
  action TEXT NOT NULL,                -- create | update | delete | close | post | reopen | reverse | acknowledge_warning
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  actor TEXT NOT NULL,
  actor_role TEXT,
  revision INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_timesheet_audit_store ON timesheet_audit_log(store_uuid, period_key, created_at);

CREATE TABLE IF NOT EXISTS timesheet_period_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_id INTEGER NOT NULL REFERENCES timesheet_periods(id),
  store_uuid TEXT NOT NULL,
  kind TEXT NOT NULL,                  -- late_fact | open_shift | rate_missing | mismatch_unresolved
  day TEXT,
  employee_uuid TEXT,
  source_kind TEXT,
  source_ref TEXT,
  minutes INTEGER,
  payload_json TEXT,
  detected_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT
);
```

Миграция существующих `payroll_periods`:
- применить в `115` или отдельным шагом в backend `migrateLegacyPayrollPeriods()`: для каждой строки `payroll_periods` создать `timesheet_periods` с `kind = half_1|half_2|month` (`all` -> `month`), `period_start/end` по датам; `approved` маппить в `closed`; `payroll_snapshots` перенести в `timesheet_period_snapshots` с revision=1 и hash; после этого старые таблицы оставить read-only на один релиз (drop — в следующей миграции).
- `payroll.ts` и `timesheetAdminRoutes.ts` переключаются на новые таблицы; старые `payroll_periods` больше не используются для записи.

### Миграция 116 (фаза 2, опционально): производственный календарь и Т-13

- `work_calendar(store_uuid, day, kind: work|weekend|holiday|shortened, holiday_name, hours_norm)` — заполняется автоматически по РФ/региону; ручная правка owner.
- `timesheet_export_presets` — сохранённые настройки выгрузки Т-13/1С.
- Это не блокер MVP; поля и статусы под ночные/праздничные/переработки резервируются в `staff_schedule_days` и snapshot, чтобы не ломать модель позже.

---

## 3. Backend: структура и сервисы

### 3.1 Новые/изменяемые файлы

| Файл | Назначение |
|---|---|
| `backend/src/integrations/evotor/directorySync.ts` | синхронизация multi-store `staff_store_links`, `evotor_role`, `position`, `stores_json`; не затирать при частичной ошибке |
| `backend/src/modules/staff/timesheet.ts` | `buildTimesheet`, plan/actual, overrides, шаблоны, проверка multi-store, lock-aware мутации, audit |
| `backend/src/modules/staff/payroll.ts` | периоды/ставки/расчёт; перевести на `timesheet_periods`; snapshot/hash; preflight-данные |
| `backend/src/modules/staff/timesheetPeriods.ts` (новый) | state machine `draft/closed/posted/reopened/reversed`, preflight, close, post, reopen, reverse, late-facts, snapshot, revision |
| `backend/src/modules/staff/timesheetExport.ts` (новый) | XLSX (SheetJS `xlsx`), CSV, JSON ledger, Т-13-совместимый лист, экспорт аудита |
| `backend/src/modules/staff/timesheetAudit.ts` (новый) | append-only `timesheet_audit_log`, `before/after`, actor/role/reason |
| `backend/src/modules/staff/timesheetPermissions.ts` (новый) | проверка прав/ролей, `assertWritable`, `assertCanReopen`, `/me` capabilities |
| `backend/src/modules/staff/timesheetAdminRoutes.ts` | все новые admin endpoints, zod-схемы, коды ошибок |
| `backend/src/modules/staff/deviceRoutes.ts` | read-only `/timesheet` для APK: только опубликованный план + effective fact; `staffLinked`; записи 410 |
| `backend/src/modules/staff/adminRoutes.ts` | запрет ручного создания Evotor-сотрудников; список сотрудников из связей/точек |
| `backend/src/modules/admin/routes.ts` | роли `accountant`, `adminAuth`, `/me` permissions; блокировка manager/accountant на опасных путях |
| `backend/src/config.ts` | опциональный `ADMIN_ACCOUNTANT_TOKEN`, feature flags `TIMESHEET_V2`, `TIMESHEET_PERIOD_LOCK` |
| `backend/src/__tests__/...` | новые/обновлённые тесты |

### 3.2 Права доступа

Роли:
- `owner` — все действия, включая `post`, `reopen_posted`, `reverse`, управление ролями/ставками.
- `manager` — просмотр/редактирование draft, `close`, `post` (если разрешено), нельзя reopen posted/reverse; в `/me` `permissions` содержит `timesheet.write`, `timesheet.close`, `timesheet.post`.
- `accountant` — только GET/export/история/аудит; не может менять draft, close, reopen, post; `permissions: ['read','timesheet.read','payroll.read','timesheet.export']`.
- `viewer` — только просмотр табеля/зарплаты (без экспорта секретов/аудита? экспорт разрешить read-only CSV/XLSX).
- `barista` (APK) — только read-only `/api/devices/timesheet`; никаких `/api/admin/*`.

Реализация:
- `AdminRole = 'owner'|'manager'|'accountant'|'viewer'`; токены из `config` (`ADMIN_TOKEN`, `ADMIN_MARKETER_TOKEN`, `ADMIN_ACCOUNTANT_TOKEN`, `ADMIN_VIEWER_TOKEN`).
- `/api/admin/me` возвращает `role`, `permissions[]`, `canWrite`, `canTimesheetWrite`, `canClose`, `canPost`, `canReopen`, `canReopenPosted`, `canPayroll`, `canExport`.
- Middleware `adminAuth` оставляет `viewer/accountant` только GET/HEAD/OPTIONS; мутирующие пути табеля дополнительно проверяют capability в route handler (owner/manager; close/post по правам; reopen only owner/manager по флагу; posted reopen — owner).
- При `403`/`423` frontend показывает человекочитаемый текст и не теряет введённые draft-данные.
- При закрытом периоде **backend** проверяет `assertWritable(storeUuid, day)` в каждом сервисе: `upsertTimesheet`, `saveOverride`, `saveTemplate/applyTemplate`, `copyMonth`, `savePayRate` (если effective date попадает в закрытый период), `setBreak`? (перерывы — отдельный факт, не блокируем, но payroll-период не меняется), `savePayRate`.

### 3.3 State machine периода (`timesheetPeriods.ts`)

Типы:
```ts
type PeriodKind = 'half_1' | 'half_2' | 'month'
type PeriodStatus = 'draft' | 'closed' | 'posted' | 'reopened' | 'reversed'
```
Функции:
- `resolvePeriod(storeUuid, month, kind)` — создать draft-строку при необходимости, вернуть `period_key` (`YYYY-MM-1`, `YYYY-MM-2`, `YYYY-MM`), start/end, status/revision/snapshot.
- `preflight(storeUuid, periodId)` — собрать `blockers[]` и `warnings[]`:
  - blockers:
    - `rate_missing` — есть effective minutes > 0, нет ставки;
    - `invalid_cell` — время/статус/длительность вне правил;
    - `open_shift` — открытая смена Эвтора на завершённом дне, не решённая override/manual;
    - `unresolved_required_mismatch` — если настройка требует комментарий/решение (по умолчанию: required для `absent` и `replacement` без комментария? Сделать настраиваемо; для MVP блокеры: только missing rate/invalid/open shift; mismatches — warnings);
    - `period_already_closed`.
  - warnings:
    - `absent`, `replacement`, `unscheduled`, `off_but_worked`, `partial`, `late/early`, `unknown_employee`, `open_shift`, `manual_override`, `rate_change_in_period`, `employee_archived`, `late_fact_after_close`.
  - return items with `day`, `staffId`, `employeeName`, `code`, `message`, `entityRef` (для перехода в ячейку), `blocksClose`.
- `closePeriod({storeUuid, periodKey, kind, acceptWarnings, actor, role})`:
  1. проверить статус `draft/reopened`; preflight;
  2. если blockers -> `409 { code:'preflight_blocked', blockers, warnings }`;
  3. warnings без `acceptWarnings` -> `409 { code:'warnings_require_confirmation', warnings }` (UI показывает чекбокс);
  4. собрать `payload`:
     - `store`, `periodKey`, `kind`, `start/end`, `timezone`;
     - `employees` (id, evotor uuid, name, position, role, stores);
     - `days` по каждому сотруднику/дню: plan (status/from/to/note/source), rawActual rows (sourceRef/minutes/receipts/revenue), effectiveActual rows (override included), match, warnings;
     - `payroll` по сотрудникам за период (plan minutes, raw/effective minutes, rate segments, amountKopecks, warnings);
     - `preflight` + `acceptedWarnings` + `generatedAt` + `revision`.
  5. `sha256(JSON.stringify(payload))`; вставить `timesheet_period_snapshots` (revision = current+1); обновить `timesheet_periods` `status='closed'`, `revision`, `closed_at/by`, `current_snapshot_id`;
  6. audit `period.close`; вернуть period + snapshot summary/hash.
- `postPeriod({periodId, actor, role, format})`:
  - требует `status='closed'` (или `draft`? только closed);
  - создаёт `payroll_postings` pending -> generates export (XLSX/CSV/JSON) в `uploads/timesheet-exports/` или `data/exports`; статус `posted`; период `posted`; audit `period.post`;
  - idempotency: если уже `posted` с тем же snapshot — вернуть существующую проводку (200) / `409` с ссылкой.
- `reopenPeriod({periodId, reason, confirmation, actor, role, otp?})`:
  - разрешено owner (posted) / owner+manager (closed);
  - reason >= 10 chars, confirmation == 'ЗАКРЫТЬ' (UI/API), OTP если включён TOTP/пароль? Для MVP: `confirmation` + header/password `X-Admin-Reopen-Password`? Проще в API `confirmation` string + `reopenSecret` (env `TIMESHEET_REOPEN_SECRET`), сравнение constant-time; UI запрашивает повторный ввод пароля/секрета. Если не задан секрет в dev — только confirmation+reason; в production требовать `reopenSecret`.
  - `closed`: status `draft`/`reopened`, revision+1, новый snapshot только при следующем close; audit `period.reopen`.
  - `posted`: создать `payroll_postings` запись `reversed` (reversal) со ссылкой на оригинал; период `reopened/draft`, revision+1; audit `period.reopen_posted` + `posting.reverse`.
  - вернуть новый draft.
- `reversePosting` / `createAdjustment` (фаза после MVP): корректирующий документ следующего периода, ссылается на original posting; не меняет posted snapshot.
- `lateFacts`: если после close приходит новый Evotor raw fact в закрытом периоде — **не менять snapshot**; добавить в `timesheet_period_alerts` (`kind='late_fact'`), показать баннер в UI и warning; owner решает reopen/adjustment.
- `assertWritable(storeUuid, day)`:
  - ищет `timesheet_periods` со `status IN ('closed','posted')` и `period_start <= day <= period_end`; если найдено -> `bad('period_locked', 423, {periodKey,status,revision})` (нужно расширить `bad`/ошибку для деталей или отдельный `HttpError`).
  - вызывать во всех мутациях; `close/post/reopen` сами проверяют status.
- `periodHistory(periodId)` -> snapshots list + audit + postings + alerts; diff `before/after` для UI.
- `computeSnapshotHash` — stable stringify (сортировка ключей) + SHA-256.

### 3.4 API контракт (admin)

Все ответы — JSON; ошибки `{ok:false,error,message,details?}`. Новые/изменённые ручки:

#### Табель
- `GET /api/admin/timesheet?storeUuid=&month=YYYY-MM`
  - ответ:
```json
{
  "ok": true,
  "storeUuid": "...",
  "month": "2026-12",
  "timezone": "Europe/Moscow",
  "period": {"key":"2026-12","status":"draft","revision":0,"locked":false,"isPublished":true},
  "sync": {"lastSyncedAt": 173..., "employees": 4, "devices": 2},
  "employees": [{"id":1,"evotorEmployeeUuid":"...","name":"Анна Иванова","position":"Бариста","evotorRole":"CASHIER","stores":["..."],"archived":false,"hourlyRateKopecks":null}],
  "days": [{"date":"2026-12-01","day":1,"weekday":0}],
  "planned": [{"staffId":1,"day":"2026-12-01","status":"work","from":"09:00","to":"18:00","note":"","source":"admin","version":3,"updatedAt":173...}],
  "actualRaw": [...],
  "actual": [...],
  "reconciliation": [{"staffId":1,"day":"2026-12-01","planStatus":"work","match":"ok","plannedMinutes":540,"rawActualMinutes":539,"effectiveMinutes":540,"warnings":[],"actual":[...]}],
  "summary": {"plannedMinutes":..., "rawActualMinutes":..., "effectiveMinutes":..., "correctedCount":..., "absentCount":..., "replacementCount":...},
  "publication": {"publishedAt":..., "publishedBy":"..."},
  "alerts": [...]
}
```
  - в `employees` только активные сотрудники точки через `staff_store_links`; `archived` сотрудники — отдельной группой/фильтром, не исчезают из истории.
- `GET /api/admin/timesheet/day?storeUuid=&day=YYYY-MM-DD` — детали дня: все сотрудники, план/факт/override, raw/effective, alerts.
- `PUT /api/admin/timesheet`
  - body:
```json
{ "storeUuid": "...", "clientMutationId": "uuid", "updates": [
  {"staffId": 1, "day": "2026-12-01", "status": "work", "start": "09:00", "end": "18:00", "note": ""}
] }
```
  - валидация: статус `work|off|vacation|sick|draft|preliminary`; для work — `HH:MM` и start<end (или ночная смена только через явный флаг/фазу 2); дата существует; staff принадлежит store; если период locked -> `423`.
  - upsert батчем в транзакции; `source='admin'`, `updated_by`, `updated_at`, `version=version+1`; audit one row per changed cell or aggregated before/after; idempotency по `clientMutationId` (таблица/лог или memory? plan: `timesheet_audit_log.entity_id` + `clientMutationId` optional; для MVP можно без idempotency table, но предусмотреть).
  - ответ `{ok:true, count, updated:[...], warnings:[]}`.
- `POST /api/admin/timesheet/copy` `{storeUuid, fromMonth, toMonth, overwrite?: false, staffIds?: []}`:
  - копирует по номеру дня/неделе (по умолчанию same day-of-month, пресеты: `same_day` / `same_weekday_shift`); сохраняет `note`; не перезаписывает закрытые даты; возвращает `count, skippedLocked, skippedExisting`.
- `POST /api/admin/timesheet/apply-template` `{storeUuid, templateId, month, staffIds?: [], overwrite?: 'none'|'empty'|'all'}`:
  - генерирует план по weekday; `preview:true` — возвращает count/конфликты без записи; `overwrite='all'` требует подтверждение; locked даты skip/409.
- `GET/POST/PUT /api/admin/timesheet/templates` `{storeUuid}` / `{name, days:[{weekday,status,start,end}], isDefault}`; `weekday 0=Mon..6=Sun`.
- `POST /api/admin/timesheet/publish` / `unpublish` — публикация плана для APK; ответ version/at; `publish` не влияет на lock.
- `GET /api/admin/timesheet/actual?storeUuid=&month=` — raw/effective/overrides/alerts.
- `POST /api/admin/timesheet/actual/override` body:
```json
{"storeUuid":"...","day":"2026-12-01","sourceKind":"cash_shift","sourceRef":"session-uuid","originalEmployeeUuid":"...","effectiveEmployeeUuid":"...","minutesOverride":540,"startedAt":...,"endedAt":...,"payrollInclude":true,"reason":"работал под логином Анны"}
```
  - одна активная override на source; старые -> `reverted`/`superseded_by`; audit before/after; locked -> 423; staff resolution to evotor uuid or `staff:<id>`; `PATCH /:id`/`POST /:id/revert`.
- `PUT /api/admin/staff/:id/pay-rate` `{storeUuid, hourlyRateKopecks, effectiveFrom}`; `GET /api/admin/pay-rates?storeUuid=`.
  - валидация >0, дата, пересечение периодов; эффективная история; нельзя менять ставку внутри closed/posted периода (будущая дата разрешена); audit.

#### Периоды / зарплата / проводка
- `GET /api/admin/timesheet/periods?storeUuid=&year=2026` — список полумесяцев/месяца со статусами/revision/предупреждениями.
- `POST /api/admin/timesheet/periods/close` body `{storeUuid, periodKey, kind, acceptWarnings?: string[]}` -> 200 `{period, snapshot:{id,revision,hash}, warnings}` или 409 с blockers/warnings. `role` owner/manager (+ capability `timesheet.close`).
- `POST /api/admin/timesheet/periods/post` `{periodId, format:'xlsx'|'csv'|'json'|'t13'}` -> создаёт posting/export, статус posted; 409 если не closed; idempotent.
- `POST /api/admin/timesheet/periods/reopen` `{periodId, reason, confirmation, reopenSecret}` -> owner/manager (closed) / owner (posted); 403; audit; returns draft + reversal info.
- `GET /api/admin/timesheet/periods/:id` — period, snapshot meta, postings, alerts.
- `GET /api/admin/timesheet/periods/:id/history` — audit + snapshots + posting history; `GET /api/admin/timesheet/periods/:id/diff?from=&to=`.
- `GET /api/admin/timesheet/periods/:id/export?format=xlsx|csv|t13|json` — Content-Disposition; only closed/posted; audit export access.
- `GET /api/admin/payroll?storeUuid=&month=&period=1|2|all` — расчёт; если период closed/posted и snapshot есть -> вернуть snapshot (read-only `fromSnapshot:true`); `draft` -> расчёт live.
- `POST /api/admin/payroll/approve` — deprecated alias к close (не создавать второй статус); `POST /api/admin/payroll/reopen` — alias к reopen с проверками. В UI перейти на period endpoints.
- `GET /api/admin/timesheet/audit?storeUuid=&periodKey=&limit=&before=` — audit feed.

#### Export XLSX/CSV (`timesheetExport.ts`)
Использовать `xlsx` (SheetJS) на backend:
- XLSX `Табель`:
  - заголовок: точка, месяц/период, статус, ревизия, дата/автор;
  - строки: сотрудник (имя, должность, Evotor UUID), 1..31 колонки с кодом/часами: план (`09-18`) + факт/корректировка в соседней строке или компактной ячейке; итоги по дням/сотруднику;
  - коды: `work` -> `Я`/`01` (настройка), `off` -> `В`/`26`, `vacation` -> `ОТ`/`09`, `sick` -> `Б`/`19`, `preliminary`/`draft` -> `—`; для экспорта Т-13 использовать отдельный лист.
- Лист `План-факт`: day, staff, plan, raw, override, effective, match, warnings, comment.
- Лист `Зарплата`: employee, period, planned minutes, raw/effective minutes, hourly rates/segments, amountKopecks, warnings.
- Лист `История`: audit/close/reopen/postings (для posted).
- CSV — плоский `План-факт` + `Зарплата`; JSON ledger — для интеграции.
- Печатный CSS/PDF (optional, `pdfkit` уже есть) — фаза 2.

### 3.5 Evotor sync and no-registration

- `directorySync.ts`:
  - `getStores`, `getDevices`, `getEmployees` (уже есть) + пагинация; upsert `evotor_stores`, `evotor_devices`, `evotor_employees`.
  - новые поля `position`, `evotor_role`, `stores_json`, все `stores[]` -> `staff_store_links`; upsert `staff_members` только по `evotor_employee_uuid`, никогда не создавать дубли; если сотрудник пропал из Эвотора — `active=0` только после полного успешного синка и постановки всех; сохранять историю.
  - `syncStatus` в БД/ответе: `lastSyncedAt`, `stores`, `devices`, `employees`, `errors`; `GET /api/admin/evotor/sync/status` (или в `/evotor/stores`).
- `POST /api/admin/staff` — 410 для ручного создания; `DELETE` не удалять Evotor-сотрудников (только `active=0` из синка); при необходимости локальные поля `payRate` через отдельный endpoint.
- APK:
  - `GET /api/devices/timesheet?month=YYYY-MM` — отдаёт **published** план (если опубликован; иначе draft? Решение: если публикации нет — `published:false` + план для просмотра с пометкой; лучше APK показывает только published или явное «не опубликовано»; план: default показывать published, иначе последний сохранённый с `published:false` и текстом) + effective факт и match; `staffLinked`, `employeeName`, `readOnly:true`; `PUT/POST /timesheet/wishes` 410; APK `MainActivity` показывает «касса не привязана» при `staffLinked:false`, не показывает ставки/зарплату/overrides.
  - `staffForDevice` без fallback на первого сотрудника; использует `evotor_employees.user_id`/`staff_device_link`; для multi-store — проверяет storeUuid.
- Settings/roles:
  - `ADMIN_ACCOUNTANT_TOKEN` optional; if not set accountant unavailable but tests can set; update docs `.env.example`; `config.ts`; `/me` permissions.
  - `EVOTOR_SYNC` auto on token save (already) + periodic sync (например `setInterval` в PollService или admin open); don't block UI if network slow; show sync status.

---

## 4. Frontend-admin: компоненты и UX

### 4.1 Структура файлов

```
frontend-admin/src/pages/Timesheet.tsx          # страница-оркестратор
frontend-admin/src/timesheet/
  TimesheetCalendar.tsx                         # Apple-like month/week calendar
  TimesheetGrid.tsx                             # Excel-like grid
  ShiftDrawer.tsx                               # редактор план/факт/override
  PeriodBar.tsx                                 # статус, revision, close/post/reopen
  PeriodCloseDialog.tsx
  ReopenDialog.tsx
  PeriodHistory.tsx
  TemplateEditor.tsx
  ExportMenu.tsx
  useTimesheet.ts                               # fetch/state/mutations/undo
  gridOps.ts                                    # selection/paste/fill/keyboard pure funcs
  calendarOps.ts                                # drag/drop/date helpers pure funcs
  timesheet.css
  timesheet.test.ts
frontend-admin/src/pages/Payroll.tsx             # период, расчёт, ставки, экспорт
```
Использовать существующие `useApi`, `api`, `download`, `Drawer`, `Button`, `Select`, `Input`, `PageHeader`, `useToast`; `@dnd-kit/core` для drag-and-drop; никаких новых тяжёлых зависимостей.

### 4.2 Загрузка и zero-actions

- Страница `/timesheet`:
  - при входе: выбрать store из последнего выбора (`localStorage`) или первый из `/evotor/stores`; месяц — текущий; сразу загрузить `/timesheet`.
  - Нет мастера настройки/кнопок «создать сотрудника». Если сотрудники ещё не синхронизированы — empty state: «Сотрудники появятся после синхронизации с Эвотор» + ссылка на «Кассы/токены»; не предлагать ручное создание.
  - Шапка: store select, месяц (стрелки/выбор), «Сегодня», переключатель `Календарь | Таблица`, статус `Черновик/Закрыт/Проведён · рев. N`, sync indicator `Синхронизировано из Эвтора: N сотрудников`.
  - toolbar: `Шаблон недели`, `Копировать прошлый месяц`, `Экспорт`, `История`, `Проверить обновления` (перезагрузка данных); `Закрыть период…` / `Провести` / `Открыть…` по статусу/правам.
- По умолчанию **календарь** (месяц). Сохранённый выбор view/point в localStorage; переключение не сбрасывает selected cell.
- Все поля/подписи на русском; русские форматы дат/времени; aria-labels; focus rings; reduced motion.

### 4.3 Календарь (`TimesheetCalendar.tsx`)

- Месячная сетка Пн–Вс; сегодня подсвечен; выходные мягко; сотрудники цветами (палитра из детерминированного цвета по Evotor UUID/имени).
- В дне: чипы смен `Имя · 09:00–18:00`, иконка/точка факта, бейдж расхождения (`!`, `⇄`, `вне графика`); если >3 чипов — `+N` поповер.
- Клик `+` на дне — быстрый редактор:
  - дефолт: последний выбранный сотрудник или единственный сотрудник store; время из шаблона недели / последней смены; Enter — сохранить; Esc — отмена; если сотрудников несколько — выпадающий список сотрудников Эвтора, но не «создать».
  - запись `PUT /timesheet` (один update), optimistic UI, toast «Сохранено» / ошибка с retry.
- Drag (`@dnd-kit`): перенос чипа на другой день (меняет plan day; сохраняет время/статус), drop на пустой день — создаёт копию смены? По умолчанию **перенос**, копирование через Alt/кнопку в редакторе; при drop на занятый день — конфликт: показать «В этот день уже есть смена» и выбор «Заменить/Оставить обе»; locked — запрет drag и toast.
- Resize (край чипа) — фаза 2: недельный/дневной вид с временной осью; в месячном виде resize отключён, чтобы не ловить случайные жесты; открыть `ShiftDrawer` с временем.
- Клик по чипу — `ShiftDrawer` с планом/фактом/override; клавиатура: стрелки перемещают фокус по дням, Enter открывает день, Esc закрывает.
- Недельный/дневной вид (фаза 2): временная ось, drag to move/resize; используется для точной настройки смен и отображения факта/перерывов; сохраняет тот же state/API.
- Фильтр: «Все / Расхождения / Без факта / Сотрудники»; поиск по сотруднику; легенда.
- Мобильный вид: вертикальный список дней/смен или компактный календарь с tap; swipe не обязателен; touch-target ≥44px; drag на мобильном заменён кнопкой «Перенести»/выбором даты.

### 4.4 Таблица (`TimesheetGrid.tsx`)

- Сетка: закреплённая колонка «Сотрудник» (имя, должность, цвет, Evotor UUID в tooltip) + дни месяца + итог «Часы».
- Cells: компактный план/факт/бейджи; в активном/выделенном — редактор (`input type=time`/select/textarea) или inline contenteditable; после Enter — `PUT` bulk.
- Selection:
  - клик выбирает ячейку; `Shift+click` / `Shift+стрелки` — прямоугольный диапазон; `Cmd/Ctrl+A` (в grid) — все ячейки периода; `Tab/Shift+Tab`, `Enter`, `Esc`, `F2`, type-to-replace (work/off/vacation/sick/09:00-18:00).
  - выделенная область visually obvious; в статус-баре «Выбрано: 12 ячеек».
- Clipboard:
  - `Cmd/Ctrl+C` — TSV из выделенных ячеек (план+факт? копируется план в формате, совместимом с Excel; опционально копировать значения fact).
  - `Cmd/Ctrl+V` — parse TSV/CSV из буфера (Excel/Google Sheets), применить к диапазону с валидацией; если вставляют `09:00\t18:00` — распознавать; если просто `Я`/`В` — статус; ошибки показывать списком и не применять частично? Лучше применить валидные и отчёт об ошибках; locked — 423.
  - `Delete/Backspace` — очистить/поставить off с подтверждением (в draft); `Cmd/Ctrl+Z` / `Shift+Z` — undo/redo локального стека (для bulk операций инвалидировать/откатывать через inverse PUT; или хранить server audit + snapshot? Для MVP — локальный undo стек команд с inverse API; max 50; после close/post очистить).
- Fill:
  - `Cmd/Ctrl+D` — заполнить вниз по выделению; `Cmd/Ctrl+R` — вправо; `Alt/Option` + drag fill handle (фаза 2); фильтр/итоги.
- Валидация inline: красная рамка, tooltip; не даёт сохранить некорректное; предупреждения (fact mismatch) не блокируют draft.
- Sticky header/column; горизонтальный scroll; синхронизировать выбранную ячейку с календарём; `today` подсвечен; выходные/праздники фоном.
- Bulk toolbar: «Поставить выходной», «Применить шаблон к выделению», «Очистить», «Перенести время…».
- Excel-подобные детали: строка формул/подсказка выбранной ячейки (план/факт/источник), контекстное меню right-click, копирование/вставка через `navigator.clipboard` с fallback textarea.
- Производительность: 40 сотрудников × 31 = 1240 cells; не перерисовывать всё на каждое движение — memo cells, `requestAnimationFrame`/state per cell; цель <100ms на ввод; 100k? not needed.

### 4.5 `ShiftDrawer.tsx` / редактор фактического работника

- Показывает:
  - сотрудник (только synced Evotor, аватар/цвет, должность, UUID);
  - план: статус, время, заметка;
  - raw fact: источник (`cash_shift`/`sales_docs`/`manual`), sessionId/docId, время, исходный сотрудник (Эвотор), минуты, чеки/выручка (если есть);
  - effective fact: сотрудник/минуты, пометка «ручная корректировка»;
  - override: выбрать сотрудника из синхронизированных Evotor (select/search), `minutesOverride`/время, `payrollInclude`, обязательная причина, кнопка «Применить»; кнопка «Вернуть как в Эвоторе» для активных overrides; список overrides дня.
- Валидации и запрет при locked; изменение создаёт audit; после сохранения query reload; toast.
- Если сотрудник из raw факта не найден в Evotor/архивный — отдельная строка «Сотрудник не определён/Архивный», не угадывать.

### 4.6 Шаблоны недели (`TemplateEditor.tsx`)

- Таблица 7 дней (Пн–Вс): checkbox/статус work/off/vacation/sick, start/end; default name «Основной»; `isDefault`; валидация.
- Действия: сохранить, сделать default, применить к месяцу:
  - выбор сотрудников (все/выбранные); режим `только пустые / перезаписать`; preview count и список конфликтов/закрытых дат; confirm; `POST /apply-template`.
- Копирование прошлого месяца: диалог выбора источника (предыдущий месяц/любой), режим overwrite; preview.
- Плановые «пожелания»: если у сотрудника есть принятые пожелания за месяц, показывать как рекомендации/источник; не обязательный шаг.

### 4.7 Закрытие / проводка / reopen UI

- `PeriodBar.tsx`: статус pill + revision + lock icon; кнопки по capabilities.
- `PeriodCloseDialog`:
  - выбор периода: 1–15, 16–конец, месяц (если доступно); показывает даты, статус, часы/сумму;
  - preflight-список: блокеры (красные, с ссылками на ячейки/дни), предупреждения (жёлтые, с чекбоксом «Понимаю, подтвердить предупреждения»); если есть блокеры — кнопка Close disabled;
  - подтверждение: «Закрыть период»; после успеха закрыть диалог, reload, статус closed, UI lock, toast + hash/ревизия; ошибки показывать.
- `Post` dialog: период/snapshot/сумма/формат (xlsx/csv/json/t13); кнопка «Провести»; создаёт posting/экспорт, скачивание/ссылка; статус posted.
- `ReopenDialog`:
  - closed: reason textarea (>=10), checkbox, confirmation `ЗАКРЫТЬ`, reopenSecret/password input (если настроен); owner/manager; после reopen status draft, revision+1, alert.
  - posted: красный warning, только owner; причина/подтверждение/secret; предупреждение о reversing; после reopen posting reversed, revision+1.
- `PeriodHistory.tsx`: список snapshot/revision, postings, audit with before/after diff, alerts/late facts; export audit.
- Locked UI: поля disabled, drag disabled, `+`/paste/delete disabled, banner «Период закрыт · рев. N · снимок ...»; кнопка «Открыть…» только с правом; при 423 показывать понятное сообщение и reload.

### 4.8 Payroll page (`Payroll.tsx`)

- Месяц/период (1-15 / 16-конец / весь месяц), точка; статус периода/revision.
- Таблица: сотрудник, план минут, raw факт, override, effective, ставка (сегменты), сумма, предупреждения; если closed/posted — read-only snapshot (`fromSnapshot`), кнопка «История/Экспорт»; если draft — live + кнопки `Закрыть период`/`Провести` (если права).
- Панель ставок: сотрудник из Evotor, текущая ставка/история, новая ставка с датой действия; валидация; no rate -> подсказка, не 0.
- Экспорт XLSX/CSV/JSON/T-13; ссылка на периоды.
- Удалить двойной статус `approved`: использовать `timesheet_periods`; старые `/payroll/approve` оставить alias.

### 4.9 Frontend permissions/UX

- `GET /admin/me` -> `permissions`; контекст/хук `useAdminMe`; кнопки/меню hide/disabled; viewer/accountant не видят edit/close/reopen; owner-only reopen posted; manager limited per config.
- Ошибки API человекочитаемые (`errorText` уже есть), 423 -> «Период закрыт. Откройте для исправления (owner)…»; 409 preflight -> открыть диалог с blockers.
- Autosave draft: debounce 500ms per edit? Для grid/paste лучше явный bulk save после Enter/blur + статус «Сохранение…/Сохранено»; черновик хранить локально только на время ошибки (не терять введённое). Undo локально.
- Accessibility: labels, keyboard focus, roles, aria, screen-reader names, no color-only status (иконки/текст), high contrast.

---

## 5. APK (касса) — read-only

- `ShiftApi.kt`:
  - `timesheetPage(from,to)` уже; обновить/проверить поля: `staffLinked`, `employeeName`, `published`, `days[].actual`, `actualMinutes`, `match`, `warnings`, `readOnly`.
  - не вызывать `sendWishes`/`wishes` (удалить/не использовать); 410.
- `MainActivity.kt`:
  - Табель: read-only месяц; показывать план и effective факт/статусы; если `staffLinked:false` — явное «Касса не привязана к сотруднику» (не пустой месяц).
  - Никаких кнопок/жестов редактирования; сверка `match` подсветка; «просмотрено»/обновить.
  - Ставки/зарплата/override/закрытие на кассе не показываются.
- APK не требует изменений, если backend контракт совместим; но после изменения `GET /api/devices/timesheet` добавить поля в парсер/тест `ShiftApiParseTest`; версия APK — только если меняется UI/парсер.
- Поддержка multi-store: `staffForDevice` учитывает store через заголовок Эвтор; APK не отправляет собственные `X-Evotor-*`.

---

## 6. Тестирование

### 6.1 Backend

Новые тесты:
- `directory-sync-multistore.test.ts`: employees `stores[]` -> links; partial sync не удаляет связи; `role` vs `position`; manual POST staff 410.
- `timesheet-periods.test.ts`:
  - preflight blockers/warnings; close без acceptWarnings -> 409; accept -> snapshot/hash/revision; повторный close -> 409/200 idempotent;
  - lock: PUT schedule/copy/template/override/rate rate effective inside period -> 423; direct API bypass rejected;
  - post: создаёт posting/export; файл XLSX читается SheetJS и содержит листы/итоги; posted snapshot не меняется;
  - reopen closed: неверная причина/secret/роль -> 400/403; успех -> revision+1, audit; правки снова разрешены;
  - reopen posted: reversal posting, owner-only; старые snapshots сохранены;
  - late fact: вставка raw fact после close -> snapshot не изменён, alert создан; reopen/adjustment flow;
  - audit: before/after/actor/reason/revision.
- `timesheet-lock.test.ts`: закрытый 1–15 не блокирует 16–31; месяц блокирует всё; второй период после первого.
- `timesheet-export.test.ts`: XLSX/CSV/T-13/JSON соответствуют snapshot; коды/итоги/ставки; export closed only.
- `timesheet-payroll-v2.test.ts`: half1/half2/all; change rate mid-period; override reassign worker; no rate warning; closed snapshot read-only; rounding.
- `timesheet-permissions.test.ts`: owner/manager/accountant/viewer/barista matrix; `/me` capabilities; manager forbidden dangerous paths.
- `devices-timesheet-readonly.test.ts`: APK GET staffLinked/published/actual; PUT/POST wishes 410; no fallback first employee.
- Обновить существующие: `timesheet-payroll.test.ts`, `staff-admin.test.ts`, `devices-admin.test.ts`, `contract-admin-routes.test.ts` (MOUNTS нов. файла), `shift-hub` if staff changes.
- Цели: все тесты зелёные; новые тесты на каждый бизнес-инвариант; запрет тихих изменений периода.

### 6.2 Frontend-admin

Pure helper tests (`vitest`):
- `gridOps.test.ts`: selection/clipboard TSV parse/serialize, copy/paste validation, fill down/right, keyboard transitions, undo/redo stack, locked state.
- `calendarOps.test.ts`: month/day generation, drag move replace/copy/conflict, quick-create defaults, weekday template apply/overwrite/closed skip.
- `periodState.test.ts`: status labels/permissions/buttons, close/post/reopen flow expectations, error mapping 423/409.
- `timesheetFormat.test.ts`: time/minutes, rate/amount rounding, T-13 code mapping, date/timezone.
- Maybe component tests with `@testing-library/react` (root dependency already present) for `PeriodCloseDialog`/`ReopenDialog` validation; if not configured in frontend-admin, use pure tests + manual E2E.
- `npm run typecheck`, `npm test`, `npm run build`; no regressions 397 tests.

### 6.3 E2E / manual checklist

1. Fresh token sync: сотрудники/точки/кассы/адреса появились без ручного создания; `/timesheet` открывается на текущем месяце без мастера.
2. Calendar: `+`, drag move, conflict, locked drag, quick editor, fact/mismatch badges, month nav, today.
3. Grid: arrows, Shift range, copy from Excel/paste TSV, fill down/right, undo/redo, delete, notes, filters, totals, sticky, mobile scroll.
4. Override: reassign employee/hours, reason required, revert; payroll moves hours; audit.
5. Template: edit weekdays, preview apply, overwrite vs empty, copy month; locked period prevents.
6. Close: blockers stop; warnings require checkbox; snapshot/hash; lock UI+API; reopen closed reason/secret; revision/audit; posted reversal owner-only.
7. Payroll: 1–15 and 16–end; rate change; rate missing; snapshot read-only; XLSX opens in Excel and matches snapshot; T-13 sheet.
8. APK: read-only plan/fact/staffLinked; no edit buttons; 410 writes; multi-store.
9. Performance: 40 employees × 31 days, paste 100 cells, close/export <2s (target), no UI freeze.
10. Backup/rollback: DB backup before migration; feature flags/legacy pages.

---

## 7. Порядок выполнения (work packages)

### Этап 0. Подготовка
- Зафиксировать решения §0; проверить production `.env`: `EVOTOR_API_TOKEN`, `EVOTOR_PROXY_TOKEN`, опционально `ADMIN_ACCOUNTANT_TOKEN`, `TIMESHEET_REOPEN_SECRET`.
- Сделать backup БД; проверить текущие миграции 112–113; прогнать текущие тесты backend/admin.
- Убедиться, что в админке убраны ручные Evotor-сотрудники (текущий `Staff.tsx` только список/prime).

### Этап 1. Данные и backend-периоды
- Миграции 114/115; `directorySync` multi-store/position; `staff_store_links`; запрет manual staff.
- `timesheetPeriods.ts` + `timesheetAudit.ts` + `timesheetPermissions.ts`; перевести `payroll.ts` на `timesheet_periods`; мигрировать старые `payroll_periods`.
- `assertWritable` во всех мутациях; preflight/close/post/reopen/reverse/late facts.
- API endpoints §3.4; `/me` permissions; accountant token.
- Backend tests этапа; `npm run typecheck`; full backend tests.

### Этап 2. Export и payroll
- `timesheetExport.ts`: XLSX (SheetJS), CSV, JSON, T-13-совместимый лист; audit export; postings.
- Payroll UI API snapshot; ставки; периодные статусы; тесты.
- Backend tests экспорта/payroll; контрактные тесты.

### Этап 3. Admin UX: каркас и календарь
- Разбить текущий `Timesheet.tsx` на компоненты §4; `useTimesheet`, `gridOps`, `calendarOps`, `timesheet.css`.
- Календарь месяц (чипы, `+`, drag/drop, редактор, фильтр, легенда, zero-actions, sync status).
- `ShiftDrawer` с overrides; `TemplateEditor`; copy month; publish.
- Тесты pure helpers; typecheck/build; скриншот/браузерная проверка.

### Этап 4. Admin UX: Excel-сетка
- `TimesheetGrid`: sticky, selection, keyboard, copy/paste TSV, fill, undo/redo, validation, totals, filters, context menu, bulk toolbar, mobile.
- Синхронизация selected cell/calendar; locked state.
- Performance-проход; тесты helper; проверка с реальными 30+ сотрудниками.

### Этап 5. Закрытие/проводка UI и Payroll
- `PeriodBar`, `PeriodCloseDialog`, `ReopenDialog`, `PeriodHistory`, `ExportMenu`.
- Payroll page: snapshot/read-only, rates history, period actions; capabilities UI.
- Проверить 423/409/403 flows, блокировки, ошибки, восстановление ввода.

### Этап 6. APK и интеграция
- `GET /devices/timesheet` published/read-only/fact/staffLinked; APK parse/UI; убрать legacy wishes; обновить `ShiftApiParseTest`; при изменении UI — bump version/rebuild APK.
- Проверить через `evotorIdentity`: multi-store, no fallback, Authorization headers.

### Этап 7. Проверка, выкладка, фаза 2
- Full backend/admin/APK tests; ручной чек-лист §6.3 на тестовой точке Эвтор.
- Backup; миграции 114/115; деплой backend; пересборка frontend-admin; APK при необходимости; проверить `/health`, sync status, закрыть/провести тестовый период.
- Фаза 2 (после согласования): недельный/дневной вид с resize, T-13/производственный календарь/нормы, ночные/праздничные/переработки, прямая интеграция 1С, PDF-печать, дополнительные корректировки/докрутки.

---

## 8. Критерии приёмки

- Все сотрудники/точки/кассы/адреса только из Эвтора; в UI нет ручного создания Evotor-сотрудников; multi-store работает.
- Календарь и таблица синхронизированы; работают drag, quick create, keyboard, copy/paste из Excel, fill, undo/redo, фильтры, итоги, шаблоны, копирование месяца, overrides с причиной и revert.
- Закрытый период невозможно изменить ни в UI, ни через API (423); preflight блокирует при блокерах, требует подтверждения предупреждений.
- Close создаёт snapshot+hash+revision; post создаёт posting/export; posted read-only; reopen closed/posted требует прав/причины/подтверждения (и secret/2FA); старые версии и аудит сохранены; поздние факты не меняют снимок.
- XLSX/CSV/JSON/T-13 экспортют closed/posted период и совпадают со snapshot.
- Роли owner/manager/accountant/viewer разделены; APK только read-only, без пожеланий/зарплат/override.
- Все тесты backend/frontend-admin/APK зелёные; ручной чек-лист на тестовой точке пройден; production backup/rollback выполним.

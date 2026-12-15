# План внедрения: Today + единая Аналитика + кассовая дисциплина + графики

Дата: 2026-12-15  
Основание: `docs/RESEARCH-ADMIN-TODAY-ANALYTICS-2026-12-15.md` (разделы 1–12).  
Цель: выполнить внедрение без дополнительных архитектурных догадок: каждый шаг содержит файл, API, схему данных, UI, тест и критерий приёмки.  
Границы: `frontend-admin`, `backend`; `frontend` (PWA), `frontend-barista`, APK и Evotor Cloud API не меняются, кроме чтения документов Evotor в backend.

---

## 0. Стек и библиотеки (решение зафиксировано)

### Уже установлено — используем, новых пакетов не добавляем

| Слой | Библиотека/версия | Как используем |
|---|---|---|
| Frontend | React `^18.3.1`, ReactDOM, `react-router-dom ^6.27.0` | существующие хуки, HashRouter; без новых state-менеджеров |
| Charts | **ECharts `6.1.0`** (`echarts/core`, `echarts/charts`, `echarts/components`, `echarts/renderers`) | все графики; tree-shaking уже настроен в `analytics2/EChart.tsx`. Новые модули: `ScatterChart`, `MarkLineComponent`, `MarkAreaComponent`, `AriaComponent` (проверить экспорт при реализации; fallback — `aria-label` на контейнере) |
| Icons | `lucide-react ^0.460.0` | иконки toolbar/навигации |
| UI | `frontend-admin/src/ui/kit.tsx` (`Button`, `Card`, `Tabs`, `DataTable`, `Drawer`, `ErrorBox`, `EmptyState`, `useToast`) | не создавать второй UI-kit; новые `ChartFrame`, `BottomSheet` класть рядом/в `ui/kit.tsx` |
| Date/number | `Intl.DateTimeFormat`, `Intl.NumberFormat('ru-RU')`, существующие `lib/format.ts`, `lib/csv.ts` | никаких dayjs/date-fns/number-to-words |
| Backend | Hono `4.6`, `@hono/zod-validator`, `better-sqlite3`, TypeScript | существующий стиль routes/query/validation |
| Auth/roles | существующий admin middleware (`X-Admin-Token`: owner/manager/viewer) | cash-детали и ручные пометки — по ролям |
| Tests | Vitest `2.1.9` | backend — API/parser tests; frontend-admin — pure builder/reducer tests. Новых `@playwright`, `storybook`, `recharts`, `chart.js`, `mapbox` не добавлять |
| Build | Vite 5, TypeScript 5.6, Tailwind/PostCSS + `styles/coffee.css` | новые стили — в `styles/coffee.css` или отдельном `styles/analytics.css`, импорт в `main.tsx` |

### Зафиксированные архитектурные решения

1. **Один экран «Аналитика»**: `/analytics` рендерит новую аналитику; `/analytics-v2` — только redirect на `/analytics` с сохранением query/hash; старый `pages/Analytics.tsx` и `pages/Compare.tsx` удаляются из навигации и кода; `/compare` — redirect на `/analytics?compare=prev_period` (с сохранением store/period, если они есть).
2. **Today = оперативный экран за текущий бизнес-день** (`preset=today`, время точки/`dayStartHour`), без переключателей 7/30 дней. Today использует `sales_receipts`/`sales_lines`, а не `loyalty_ops` для денег/чеков.
3. **Аналитика = исторические решения**: вкладки `Обзор`, `Меню и маржа`, `Гости`, `Точки и смены`, `Касса и дисциплина`, `Склад и себестоимость`, `Качество данных`.
4. **Все деньги в API — копейки (`...Kop`/`...Kopecks`)**, рубли только на отображении через `fmtKop`/`fmtRub`; не смешивать `number` рублей и копеек в новых ответах.
5. **Все временные разрезы — локальный день/час точки** (`analyticsV2/time.ts`, `local_day`, `local_hour`, `dayStartHour`); compare для `today` — **same-time** (тот же час/столько же прошедших часов), а не полный прошлый день.
6. **Cash-документы Эвотор — отдельный слой фактов**, не смешиваются с `loyalty_ops`/`sales_receipts`; `evotor_docs` остаётся журналом обработки/ошибок.
7. **Никаких поддельных нулей**: отсутствие разбивки оплаты → `unknown`; отсутствие себестоимости → `null` + «нет техкарты»; отсутствие смены/данных → пустое состояние с причиной.

---

## 1. Порядок работ (обязательная последовательность)

Каждый пакет завершается зелёными тестами и коммитом; не начинать следующий до проверки зависимостей.

- **WP0. Подготовка и фиксация контрактов** — 0.5 дня.
- **WP1. Backend: cash-схема, парсер, ingest, backfill** — 1.5–2 дня.
- **WP2. Backend: аналитические API `hourly`, `live`, `menu/matrix`, `products/:id/hourly`, `staffing`, cash API** — 2 дня.
- **WP3. Frontend: chart-инфраструктура, responsive ECharts, ChartFrame, BottomSheet, breakpoints, styles** — 1.5 дня.
- **WP4. Frontend: удаление дублей маршрутов/навигации, новая оболочка единой Аналитики, FilterBar** — 1 день.
- **WP5. Frontend: новый Today (KPI, hourly vs usual, peak/idle, alerts, cash block, deep links)** — 1.5 дня.
- **WP6. Frontend: вкладки Аналитики (Обзор, Меню+маржа, Гости, Точки+смены, Касса, Склад, Качество) и drinks charts** — 2.5 дня.
- **WP7. Mobile polish, accessibility, visual matrix 360/768/1440, tests, docs, rollout** — 1–1.5 дня.

---

## 2. WP0 — подготовка и контракты

### 2.1. Файлы, которые нужно прочитать/сохранить перед изменениями
- `frontend-admin/src/App.tsx`, `layout/Shell.tsx`, `pages/Today.tsx`, `pages/Analytics.tsx`, `pages/Compare.tsx`, `pages/Help.tsx`
- `frontend-admin/src/analytics2/{Analytics2.tsx,EChart.tsx,charts.ts,types.ts,useReport.ts,FilterBar.tsx,KpiCard.tsx,ReceiptsPanel.tsx}`
- `frontend-admin/src/ui/kit.tsx`, `lib/{format.ts,csv.ts,query.ts,featureFlags.ts}`, `styles/coffee.css`
- `backend/src/modules/admin/analyticsV2/{routes.ts,query.ts,reports.ts,margin.ts,customers.ts,alerts.ts,receipts.ts,settings.ts,time.ts,views.ts}`
- `backend/src/integrations/evotor/{db.ts,sync/PollService.ts,processing/SellHandler.ts,client/EvotorClient.ts,tokenStore.ts}`
- `backend/src/modules/admin/{routes.ts,console.ts,evotorCatalog.ts,audit.ts}`
- `backend/src/__tests__/{analytics-v2-api.test.ts,analytics-v2-ingest.test.ts,admin-console.test.ts,sales-lines-live.test.ts}`
- `docs/RESEARCH-ADMIN-TODAY-ANALYTICS-2026-12-15.md`

### 2.2. Контрактные решения (не менять по ходу)
- `/analytics` — единственный URL аналитики; hash-навигация `#/analytics?preset=...&tab=...&stores=...&compare=...&metric=...&day=...&hour=...`.
- `tab` допустимые значения: `overview`, `menu`, `guests`, `stores`, `cash`, `stock`, `quality`; алиасы при чтении: `pulse → overview`, `margin → menu`, `customers → guests`.
- `/analytics-v2` → `<Navigate>`/replace на `/analytics` с переносом hash-query и `tab` (если есть). `/compare` → `/analytics?compare=prev_period` с переносом stores/preset.
- `today` в Today: `preset=today`; в API `live` — `now`, `timezone`, `dayStartHour`, `asOf`; никаких `24h`.
- Cash endpoint names и response shape фиксируются в WP1/WP2 ниже; frontend использует только их.

### 2.3. Команды проверки после каждого WP

```bash
cd /Users/dmitrijsuvalov/Downloads/sixth-cup
npm run typecheck -w backend
npm test -w backend -- src/__tests__/analytics-v2-api.test.ts src/__tests__/evotor-*.test.ts
npm typecheck -w frontend-admin
npm test -w frontend-admin
npm run build
```

После успешных пакетов — полный `npm test -w backend` и `npm test -w frontend-admin` перед финальным релизом.

---

## 3. WP1 — Backend: кассовая дисциплина (миграция, парсер, ingest, backfill)

### 3.1. Миграция `backend/src/db/migrations/110_cash_discipline.sql`

Создать файл (следующий номер после 109):

```sql
-- 110: кассовая дисциплина (отдельно от loyalty_ops/sales_receipts).
-- Факты из Evotor Cloud documents: OPEN/CLOSE_SESSION, CASH_INCOME/OUTCOME, PAYMENT-транзакции SELL/PAYBACK.
CREATE TABLE IF NOT EXISTS cash_shifts (
  store_uuid TEXT NOT NULL,
  session_id TEXT NOT NULL,
  session_number TEXT,
  device_uuid TEXT,
  opened_at INTEGER,
  opened_by_uuid TEXT,
  opened_by_code INTEGER,
  opened_by_name TEXT,
  closed_at INTEGER,
  closed_by_uuid TEXT,
  closed_by_code INTEGER,
  closed_by_name TEXT,
  revenue_kop INTEGER,
  cash_close_kop INTEGER,
  opening_float_kop INTEGER,
  status TEXT NOT NULL DEFAULT 'UNKNOWN',
  source TEXT NOT NULL DEFAULT 'poll',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (store_uuid, session_id)
);
CREATE INDEX IF NOT EXISTS idx_cash_shifts_store_time ON cash_shifts(store_uuid, opened_at);
CREATE INDEX IF NOT EXISTS idx_cash_shifts_status ON cash_shifts(store_uuid, status);

CREATE TABLE IF NOT EXISTS cash_operations (
  store_uuid TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  session_id TEXT,
  session_number TEXT,
  device_uuid TEXT,
  type TEXT NOT NULL, -- SELL, PAYBACK, CASH_INCOME, CASH_OUTCOME, OPEN_SESSION, CLOSE_SESSION
  occurred_at INTEGER NOT NULL,
  local_day TEXT NOT NULL,
  local_hour INTEGER NOT NULL,
  employee_uuid TEXT,
  employee_code INTEGER,
  employee_name_snapshot TEXT,
  total_kop INTEGER NOT NULL DEFAULT 0,
  cash_kop INTEGER NOT NULL DEFAULT 0,
  card_kop INTEGER NOT NULL DEFAULT 0,
  other_kop INTEGER NOT NULL DEFAULT 0,
  unknown_kop INTEGER NOT NULL DEFAULT 0,
  category_id INTEGER,
  category_name TEXT,
  receiver TEXT,
  fiscal_document_number TEXT,
  base_doc_id TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (store_uuid, doc_id)
);
CREATE INDEX IF NOT EXISTS idx_cash_ops_store_time ON cash_operations(store_uuid, occurred_at);
CREATE INDEX IF NOT EXISTS idx_cash_ops_session ON cash_operations(store_uuid, session_id);
CREATE INDEX IF NOT EXISTS idx_cash_ops_type ON cash_operations(store_uuid, type, occurred_at);

CREATE TABLE IF NOT EXISTS cash_payments (
  store_uuid TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  line_no INTEGER NOT NULL,
  method TEXT NOT NULL, -- cash | card | sbp | other | unknown
  system_code TEXT,
  system_name TEXT,
  amount_kop INTEGER NOT NULL,
  PRIMARY KEY (store_uuid, doc_id, line_no)
);
CREATE INDEX IF NOT EXISTS idx_cash_payments_doc ON cash_payments(store_uuid, doc_id);

CREATE TABLE IF NOT EXISTS cash_manual_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  receiver TEXT,
  category_id INTEGER,
  category_name TEXT,
  comment TEXT,
  author TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cash_notes_doc ON cash_manual_notes(store_uuid, doc_id);

CREATE TABLE IF NOT EXISTS cash_backfill_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  from_day TEXT NOT NULL,
  to_day TEXT NOT NULL,
  docs_seen INTEGER NOT NULL DEFAULT 0,
  docs_ingested INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  actor TEXT
);
CREATE INDEX IF NOT EXISTS idx_cash_backfill_store ON cash_backfill_runs(store_uuid, started_at);
```

Не добавлять `FOREIGN KEY` на `evotor_stores`, чтобы старые/тестовые базы не падали при порядке миграций; ссылочность проверяется в коде. Не удалять старые таблицы.

### 3.2. Модуль парсинга `backend/src/integrations/evotor/cash/cashParser.ts`

Создать чистые функции (без БД/HTTP, покрываются unit-тестами):

```ts
export const CASH_DOC_TYPES = ['OPEN_SESSION','CLOSE_SESSION','CASH_INCOME','CASH_OUTCOME'] as const
export const BUSINESS_CASH_TYPES = ['SELL','PAYBACK'] as const

export type CashPayment = {
  lineNo: number
  method: 'cash' | 'card' | 'sbp' | 'other' | 'unknown'
  systemCode: string | null
  systemName: string | null
  amountKop: number
}
export type ParsedCashOp = {
  docId: string
  sessionId: string | null
  sessionNumber: string | null
  deviceUuid: string | null
  type: 'SELL'|'PAYBACK'|'CASH_INCOME'|'CASH_OUTCOME'|'OPEN_SESSION'|'CLOSE_SESSION'
  occurredAt: number
  localDay: string
  localHour: number
  employeeUuid: string | null
  employeeCode: number | null
  totalKop: number
  payments: CashPayment[]
  categoryId: number | null
  categoryName: string | null
  receiver: string | null
  fiscalDocumentNumber: string | null
  baseDocId: string | null
  shiftPatch?: { openedAt?: number; closedAt?: number; ...; revenueKop?: number; cashCloseKop?: number; status?: 'OPEN'|'CLOSED'|'UNKNOWN'; ... }
}
```

Требования к парсеру:
- **ID**: `doc.uuid ?? doc.id ?? doc.docId`; `sessionId = doc.sessionUUID ?? doc.sessionId ?? doc.session_id`; `sessionNumber = String(doc.sessionNumber ?? doc.session_number ?? '') || null`; `deviceUuid = doc.deviceUuid ?? doc.deviceId ?? doc.device_id`.
- **Время**: `occurredAt` из `closeDate`/`close_date` (уже есть `closeDateMs` логика PollService); `OPEN_SESSION` при отсутствии `closeDate` — `openDate`; формат ISO с `+0000` парсить как текущий `closeDateMs`; локальные `day/hour` через `localParts(occurredAt, tz, dayStartHour)` из `analyticsV2/time.ts`.
- **Деньги**: масштаб брать из `moneyScaleForStore(db, storeUuid)` (можно передавать `scale` в чистую функцию); для v1/v2 `closeResultSum`/`body.sum`/PAYMENT.sum` приводить к копейкам. Правило: `rub → *100`, `kopecks → as is`, `auto` — детект по позициям/суммам (как `docUsesKopecks`/`SellHandler`), если масштаб неопределим — считать значение как есть и помечать `unknown` при подозрении (не угадывать).
- **PAYMENT**: для SELL/PAYBACK искать `transactions[]` с `type === 'PAYMENT'` (в v1 — `transaction.type === 'PAYMENT'`). Сумма — `sum`/`amount`/`resultSum`; классификация:
  - `paymentSource` / `paymentType` / `paymentSystem` / `paymentCategory` / `systemName` / `name` → lowercase;
  - `cash`, `pay_cash`, `pay_cashback`, `наличн` → `cash`;
  - `card`, `pay_card`, `acquiring`, `эквайр`, `банковская` → `card`;
  - `sbp`, `сбп`, `qr` → `sbp` (если явно есть; иначе `other`);
  - всё неизвестное → `other`/`unknown` (никогда не `cash`).
  - Если PAYMENT-транзакций нет: `payments = [{lineNo:0, method:'unknown', amountKop: abs(total), ...}]`; UI показывает «нет разбивки».
  - Смешанная оплата: несколько PAYMENT-строк с `lineNo` по порядку; `cashKop/cardKop/otherKop/unknownKop` — суммы по строкам; для PAYBACK все суммы отрицательные (`sign=-1`).
- **CASH_INCOME / CASH_OUTCOME**: сумма из `body.sum ?? doc.sum ?? closeResultSum`; для `CASH_OUTCOME`:
  - `categoryName` из `body.paymentCategoryName ?? doc.paymentCategoryName`;
  - `categoryId` из `body.paymentCategoryId ?? doc.paymentCategoryId`;
  - `receiver` из `body.receiver ?? doc.receiver ?? null` (пустое → null, не выдумывать);
  - `fiscalDocumentNumber` из `body.fiscalDocumentNumber ?? doc.fiscalDocumentNumber ?? null`.
  - `CASH_INCOME` пишется как положительное движение наличных, `CASH_OUTCOME` — отрицательное/выплата (знак определяется типом, `totalKop` хранить положительную сумму + тип; в агрегатах `cash_kop` учитывать знак по типу).
- **OPEN_SESSION / CLOSE_SESSION**:
  - `OPEN_SESSION`: `openedAt`, `openedByUuid = openUserUuid ?? openUserId`, `openedByCode = openUserCode`, `status='OPEN'`;
  - `CLOSE_SESSION`: `closedAt`, `closedByUuid = closeUserUuid ?? closeUserId`, `closedByCode = closeUserCode`, `revenueKop = body.revenue`, `cashCloseKop = body.total`, `status='CLOSED'`;
  - поддержать v1 aliases `openUserUuid/closeUserUuid`, v2 `openUserId/closeUserId`; если поле отсутствует — `null`.
- **Сотрудники**: `employeeUuid` для SELL/PAYBACK — `closeUserUuid ?? closeUserId ?? openUserUuid`; `employeeCode = closeUserCode ?? openUserCode`; имя искать в `evotor_employees` (`employee_uuid`) и сохранять `employee_name_snapshot`; если не найдено — `null` (UI покажет UUID/код).
- **Возвраты**: `PAYBACK` `sign=-1`, `totalKop` отрицательный, `baseDocId = baseDocumentUUID/base_document_uuid/baseDocumentId`; `RETURN` не включать в `cash_operations` (это поставщик), `WRITE_OFF`/`ACCEPT`/`INVENTORY`/`REVALUATION` не включать.
- **Защита от мусора**: если `docId` пустой или `type` не в списке — `null`; если `sum` NaN/отрицательная — `0` и `parseError` в результате (логировать, не падать).

### 3.3. Ingest `backend/src/integrations/evotor/cash/cashIngest.ts`

- `ingestCashDocument(db, storeUuid, doc, opts: { now?: number; source?: 'poll'|'backfill'; timezone?: string; dayStartHour?: number }): { ok: boolean; reason?: string }`.
- Найти `employee` по `employee_uuid` в `evotor_employees` (snapshot name).
- В одной SQLite-транзакции:
  1. `INSERT INTO cash_operations ... ON CONFLICT(store_uuid,doc_id) DO UPDATE SET ...` (все поля, кроме `created_at` сохранять; `updated_at=now`).
  2. `DELETE FROM cash_payments WHERE store_uuid=? AND doc_id=?`; вставить все `payments` (line_no).
  3. Для `OPEN_SESSION`/`CLOSE_SESSION`: upsert `cash_shifts` по `(store_uuid, session_id)`; если `session_id` null — не создавать смену, писать warning (или synthetic key `docId`? по ТЗ `sessionId` в документах есть; если нет — `session_id = '__no_session__'`? Решение: `session_id` обязателен; если null — cash_operations пишется, cash_shifts не создаётся и возвращается `ok:false, reason:'missing_session'` для лога, но факт операции не терять).
     - `cash_shifts` insert: `session_number`, `device_uuid`, opened/closed поля, revenue/cashClose; `status` по типу; `opening_float_kop` не трогать (NULL/manual).
     - `ON CONFLICT` обновлять только непустые поля (COALESCE), чтобы `CLOSE_SESSION` не затёр `opened_at`, а `OPEN_SESSION` не затёр `closed_at`.
  4. Для SELL/PAYBACK в `cash_operations` пишутся `cash_kop/card_kop/sbp?` — в схеме отдельной колонки `sbp_kop` нет; решение: **`other_kop` включает `sbp`/прочие, а `cash_payments.method='sbp'` хранит детали**; в API можно отдавать `sbpKop` через агрегацию `cash_payments`. Не менять схему под sbp, чтобы не плодить колонки.
  5. `CASH_OUTCOME`/`CASH_INCOME`: `cash_kop = sign * sum` (out — минус) и `total_kop` по знаку; `cash_payments` — одна строка method `cash` (или не создавать, если это движение наличных; решение: создавать для единообразия `method='cash'`, `systemCode='CASH_MOVEMENT'`, `amountKop=sign*sum`).
  6. `OPEN/CLOSE_SESSION`: `total_kop=0`, `payments=[]`.
- Ошибки ingest: не валить polling; логировать `log.error('cash ingest failed...')`; для `poll` документ считается необработанным (см. 3.4); для `backfill` увеличивать `errors`.

### 3.4. `PollService` изменения (`backend/src/integrations/evotor/sync/PollService.ts`)

- Добавить `const CASH_TYPES = new Set(['OPEN_SESSION','CLOSE_SESSION','CASH_INCOME','CASH_OUTCOME'])`.
- В `pollStore` после получения документа:
  - для `SELL`/`PAYBACK` (и `CORRECTION`? только SELL/PAYBACK) вызывать `ingestCashDocument` после/рядом с `processDocument` (try/catch; логировать ошибку, не менять статус лояльности/склада);
  - для `CASH_TYPES`: **сначала** `ingestCashDocument`; если `ok` — вставить/обновить `evotor_docs` с `status='IGNORED'` (или `RECEIVED`? решение: `IGNORED`, чтобы существующий `queryOperations` не смешивал кассовые документы с чеками; `type` сохраняется); если ingest бросил исключение — не вставлять `evotor_docs` как обработанный (пусть следующий poll повторит); записать `log.warn`, в `evotor_sync_state.last_error`? не перезаписывать глобальную ошибку; достаточно retry на следующем poll.
  - `business` логика (`SELL/PAYBACK/CORRECTION`) остаётся прежней; не менять `evotor_docs.status` для cash types.
- Не сохранять полный `raw_json` кассовых документов (минимизация); хранить только нормализованные `cash_*`.

### 3.5. Backfill `backend/src/integrations/evotor/cash/cashBackfill.ts`

- `backfillCashDocuments(db, storeUuid, fromIso, toIso, client, opts): Promise<{ seen, ingested, errors, runs }>`.
- Использовать `EvotorClient.getDocuments(storeUuid, from, to, types, cursor)` (последовательные страницы до 100, как PollService); типы: `OPEN_SESSION, CLOSE_SESSION, CASH_INCOME, CASH_OUTCOME, SELL, PAYBACK`.
- Для каждого документа: `ingestCashDocument(..., source:'backfill')`; идемпотентно (повторный backfill не дублирует).
- Записать `cash_backfill_runs` (started/finished/errors/actor).
- API `POST /api/admin/analytics/v2/cash/backfill`:
  - body `{ storeUuid: string, from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }`;
  - только owner/manager (viewer 403 — существующий middleware); ограничение диапазона ≤ 90 дней; `clientForStore`; ответ `{ ok, seen, ingested, errors, runId }`; при отсутствии токена — 503; при ошибке списка — 502.
- CLI (optional, same function) `backend/scripts/cash-backfill.ts`; не обязателен, если endpoint есть.

### 3.6. Тесты WP1

Создать:
- `backend/src/__tests__/cash-parser.test.ts`:
  - SELL cash, card, mixed cash+card, no PAYMENT → `unknown`;
  - PAYBACK cash/card, `baseDocumentUUID`, sign -1;
  - CASH_INCOME/CASH_OUTCOME: `sum`, category id/name, receiver, fiscal fields;
  - OPEN_SESSION/CLOSE_SESSION v1 (`openUserUuid`/`closeUserUuid`) и v2 (`openUserId`/`closeUserId`), `body.revenue`/`body.total`;
  - money scales `rub`/`kopecks`/`auto`;
  - unknown/malformed doc, missing id/session.
- `backend/src/__tests__/cash-ingest.test.ts` (in-memory/DB schema from migration):
  - upsert same doc twice → одна `cash_operations`, payments не дублируются;
  - SELL → CLOSE_SESSION с тем же session id (out-of-order) → shift обновлена, opened_at не затёрт;
  - CASH_OUTCOME → receiver/category сохранены; без receiver → null;
  - employees snapshot;
  - `sales_receipts`/`loyalty_ops` не меняются.
- `backend/src/__tests__/cash-backfill.test.ts`: mock client pagination/cursor; повторный backfill; errors count; permission/limits API (если route covered in `cash-api.test.ts`).
- Обновить `analytics-v2-ingest.test.ts` только если он проверяет `OPEN_SESSION` как non-business (он должен оставаться `ok:false` для `ingestSalesDocument`; cash ingest отдельный).

---

## 4. WP2 — Backend: аналитические API

### 4.1. Новые/расширенные файлы

- `backend/src/modules/admin/analyticsV2/hourly.ts` — `hourlyDemand(db, ctx, opts)` + peak/idle/openHours/compare/staff.
- `backend/src/modules/admin/analyticsV2/live.ts` — `liveToday(db, ctx)` (Today).
- `backend/src/modules/admin/analyticsV2/menuMatrix.ts` — `menuMatrix(db, ctx)`.
- `backend/src/modules/admin/analyticsV2/productHourly.ts` — `productHourly(db, ctx, productKey)`.
- `backend/src/modules/admin/analyticsV2/staffing.ts` — `staffing(db, ctx)` + capacity settings.
- `backend/src/modules/admin/analyticsV2/cash.ts` — `cashLive`, `cashSummary`, `cashShifts`, `cashOps`, `cashPayouts`, `cashReturns`, `cashAlerts`, `cashNote`.
- Расширить `backend/src/modules/admin/analyticsV2/routes.ts` (все роуты под `/analytics/v2/*`; auth уже admin middleware).
- Расширить `backend/src/modules/admin/analyticsV2/settings.ts`:
  - `getStaffCapacity(db): number` (default 15),
  - `setStaffCapacity(db, v)` (1..100),
  - `getMinStaffOpen(db)` (default 1).
  Хранение — `app_settings` keys `analytics_staff_capacity`, `analytics_min_staff_open` (рядом с существующим `analytics_day_start_hour`; проверить точный ключ в `settings.ts` и сохранить стиль).

### 4.2. Точные endpoint-контракты (Zod params → JSON)

Все ответы включают `meta` из существующей `meta(ctx)` (или для `/live` — аналогичный `meta`) и деньги в копейках.

#### `GET /analytics/v2/hourly`
Query: `preset`, `from`, `to`, `stores`, `compare`, `metric=revenue|checks|cups|avg_check` (default `revenue`), `limit`.
Response:
```ts
{
  meta: Meta,
  metric: 'revenue'|'checks'|'cups'|'avg_check',
  hours: Array<{
    hour: number,
    revenueKop: number,
    checks: number,
    cups: number,
    avgCheckKop: number,
    value: number // значение выбранной метрики (revenueKop? определяется типом)
  }>,
  compareHours: Array<{ hour: number; revenueKop: number; checks: number; cups: number; avgCheckKop: number }> | null,
  compareMode: 'none'|'prev_period'|'prev_year'|'same_weekday_avg4',
  compareLabel: string | null, // "вчера", "среднее 4 недель" и т.п.
  peakHours: number[],
  idleHours: number[],
  openHours: number[],
  closedHours: number[],
  openHoursSource: 'store_hours'|'observed'|'unknown',
  coverageDays: number,
  coverageReceipts: number,
  staffing: {
    capacityPerHour: number,
    minStaffOpen: number,
    scheduledByHour: number[] | null,
    recommendedByHour: number[] | null,
    scheduleAvailable: boolean
  } | null
}
```
Алгоритм:
- SQL-группировка `sales_receipts` по `local_hour` в `ctx.range` и compareRanges (для `same_weekday_avg4` — среднее по 4 окнам; при неполном today сравнивать только часы `0..currentHour` или same-time по окнам; `compare` для не-today — those windows).
- `openHours`: если `stores.length===1` — из `stores.hours_json`/`open_time`/`close_time` (JS parse JSON; fallback `open_time`/`close_time` по local day); если `openHours` не задано → `0..23` и `openHoursSource='observed'`; если `stores.length!==1` — union/0..23 с `openHoursSource='unknown'` и подписью.
- `peakHours`: среди открытых часов с `coverageDays>=?` (даже при малой выборке считать, но в ответе `coverageDays`): сортировка по значению метрики desc, top-3 с value>0 и value >= 1.5×avgOpen (или просто top-3; зафиксировать: **top-3 ненулевых открытых часов**, дополнительно `peakThreshold` = avgOpen*1.5 в ответе); `idleHours`: открытые часы с value==0 или value <= avgOpen*0.5, bottom-3.
- `staffing`: если таблица `staff_schedule_days` есть и есть данные для store/range: для каждого дня диапазона и каждого `start_hm..end_hm` посчитать `scheduledByHour` (среднее/сумма по дням? Для карточки периода — **среднее число сотрудников в час по дням периода**; для Today — на сегодня; зафиксировать: `scheduledByHour` = avg staff on shift per day; для `preset=today`/`days=1` — фактические/плановые на сегодня); `recommendedByHour = open ? max(minStaffOpen, ceil(demandChecksPerHour / capacity)) : 0`; если `checks`/chats нет — `0` вне open. `scheduleAvailable=false` если нет данных; не подставлять 0 как «по графику 0» при отсутствии данных (use null).
- `coverageDays`: число уникальных `local_day` с чеками в основном range.

#### `GET /analytics/v2/live`
Query: `store` (один UUID, optional — все/один), `preset` не нужен (всегда `today`; поддержать `?store=` как алиас `stores=`).
Response:
```ts
{
  meta: Meta,
  store: { uuid: string | null; name: string | null } | null,
  today: {
    revenueKop: number,
    compareRevenueKop: number | null,
    compareLabel: string | null,
    checks: number,
    avgCheckKop: number,
    items: number,
    cups: number,
    discountKop: number,
    refundsKop: number,
    prevChecks: number | null
  },
  goal: { dayRevenueKop: number | null; progressPct: number | null },
  hourly: HourlyResp, // тот же shape, preset=today, metric=revenue, compare=same_weekday_avg4 по умолчанию
  alerts: Alert[], // из alerts() + cash/stock alerts
  topProducts: Array<{ key:string; name:string; qty:number; revenueKop:number; marginPct:number|null }>,
  cash: CashLiveBlock, // см. 4.3
  stock: { low: number; negative: number; expiring: number; writeoffFailed: number } | null,
  queue: { activePreorders: number; activeKitchen: number; overdue: number; avgWaitMin: number|null } | null,
  lastOps: CashOperationPreview[] // 10 последних SELL/PAYBACK/CASH_* из cash_operations
}
```
- Сегодня: `sales_receipts` по `range` (`preset=today`), `net_kop`; `compare` по `same_weekday_avg4`/`prev_period` (same time) — использовать `sameWeekdayRanges`/`compareRanges`.
- `stock`: использовать `stockSignals`/`stockExceptions` где возможно; если данных нет — `null`.
- `queue`: `preorders` active statuses + `kitchen_orders` active; overdue: `eta_at < now` и status active/ready? Зафиксировать: preorder `eta_at` просрочен при `status IN ('accepted','cooking') AND eta_at < now`; kitchen overdue `status IN ('new','seen','in_progress') AND created_at < now - 15min`.
- `lastOps`: `cash_operations ORDER BY occurred_at DESC LIMIT 10`.

#### `GET /analytics/v2/products/ranking`
Query: `metric=revenue|qty|margin|share` (default revenue), `sort=desc|asc`, `limit` 5..200 (default 20), обычные фильтры `preset/from/to/stores`.
Response `{ meta, metric, rows: ProductRankRow[] }`, `ProductRankRow = { key, name, category, qty, revenueKop, costKop, profitKop, marginPct, sharePct, abc, prev... }`; `rowsWithoutCost` отдельно.

#### `GET /analytics/v2/products/:id/hourly`
Query: обычные фильтры + `compare`; `:id` — `productId` (`sales_lines.product_id`) или fallback `evotor_product_uuid` (route param `productKey`). Response `{ meta, product: {id,name}, hours: [...], compareHours, totalQty, totalRevenueKop, peakHours, idleHours }`; по `sales_lines` join `sales_receipts`; `PAYBACK` sign negative.

#### `GET /analytics/v2/menu/matrix`
Query: обычные фильтры. Response:
```ts
{
 meta,
 thresholds: { qtyMedian:number; marginMedian:number; revenueMedian:number },
 rows: Array<{
   key:string; name:string; category:string; qty:number; revenueKop:number;
   costKop:number|null; profitKop:number|null; marginPct:number|null;
   popularityPct:number; // qty / total qty
   quadrant: 'star'|'plowhorse'|'puzzle'|'dog'|null
 }>,
 rowsWithoutCost: Array<...>
}
```
Квадранты: считать по median `qty` (или popularity) и median `marginPct` только по строкам с cost; `null` cost → quadrant null + rowsWithoutCost; не считать маржу 0.

#### `GET /analytics/v2/staffing`
Query: обычные фильтры, optional `capacity` (1..100, default setting). Response `{ meta, capacityPerHour, minStaffOpen, coverageDays, scheduleAvailable, hours: [{hour, checks, cups, revenueKop, scheduled, recommended, gap}], warnings: string[] }`. Если `staff_schedule_days` нет/пусто → `scheduleAvailable:false, scheduled:null`, не показывать 0.

#### Cash API (детали в WP2.3)
- `GET /analytics/v2/cash/live?store=...` — текущая смена + сегодня.
- `GET /analytics/v2/cash/summary?preset=...&stores=...` — суммы/доли/возвраты/выплаты/смены.
- `GET /analytics/v2/cash/shifts?...` — список смен с пагинацией/фильтрами.
- `GET /analytics/v2/cash/shifts/:sessionId?store=...` — смена + операции.
- `GET /analytics/v2/cash/ops?...` — журнал `cash_operations` (`type`, `employeeUuid`, `sessionId`, `from/to`, `limit`, `cursor`).
- `GET /analytics/v2/cash/payouts?...` — `type='CASH_OUTCOME'`, фильтры `categoryId`, `receiver`.
- `GET /analytics/v2/cash/returns?...` — `type='PAYBACK'`, фильтры.
- `GET /analytics/v2/cash/alerts?...` — дисциплинарные алерты.
- `PATCH /analytics/v2/cash/ops/:docId/note` — body `{ storeUuid, receiver?, categoryId?, categoryName?, comment? }`; запись в `cash_manual_notes`; audit middleware пишет в `admin_audit`; viewer 403; не менять `cash_operations` денежные поля.

#### `GET/PUT /analytics/v2/staffing/settings`
`GET` → `{ capacityPerHour, minStaffOpen }`; `PUT { capacityPerHour, minStaffOpen }` (Zod ints, owner/manager; viewer 403); audit auto.

### 4.3. Cash calculations/API точные правила

- `cashLive`:
  - определить активную смену: `cash_shifts` с `status='OPEN'` по store (если `status` еще `UNKNOWN`, но есть `OPEN_SESSION` без `CLOSE_SESSION` — считать OPEN по времени/наличию; правило: `status='OPEN'` или (`opened_at IS NOT NULL AND closed_at IS NULL`)); если несколько – последняя по `opened_at`, warning.
  - today aggregates по `cash_operations` `local_day = today` (локальный бизнес-день): `cash_sales` (SELL cash), `card_sales`, `other_sales`, `unknown_sales`, `cash_refunds` (PAYBACK cash, отрицательные), `card_refunds`, `cash_in`, `cash_out` (абсолютная сумма выплат), `payoutsCount`, `shifts`.
  - `net_cash = cash_sales + cash_refunds + cash_in - cash_out` (returns already negative); `expected_cash_close = opening_float + net_cash` if opening_float not null else null; `cash_close` from shift; `discrepancy` if both.
  - `lastPayouts`: 5 последних `CASH_OUTCOME` с receiver/category.
  - `alerts`: open shift >12h, no close, payout no receiver/category, unknown payment share > threshold, close revenue mismatch (compare shift `revenue_kop` with `SUM(sales_receipts.net_kop)` by session_id; tolerance 1 kopeck).
- `cashSummary`: aggregate by `cash_operations` and `cash_shifts`; `paymentMix` from `cash_payments` (group method; `unknown` separate); returns; payouts by category; `shiftCount`; `openShiftCount`; time series by day for charts (`cash`/`card`/`other`/returns/payouts).
- `cashShifts`: join/aggregate: `store_uuid/name`, `session_id/number`, device, open/close time/user, durationMin, revenueKop (from `CLOSE_SESSION` or sales sum fallback with flag), cash/card/other/unknown sales, returns, cashIn, cashOut, payouts count/sum, cashCloseKop, spending, discrepancy, status.
- `cashOps`: include `type`, `occurredAt`, `localDay`, `localHour`, `employeeName`, `amount`, `cash/card/other/unknown`, `category`, `receiver`, `fiscal`, `note`; list limit 50 default, cursor `(occurred_at,doc_id)`; CSV export via frontend `downloadCsv` from loaded rows or server `?format=csv` (решение: server `?format=csv` для больших выборок; frontend `downloadCsv` для текущих страниц; в плане реализовать `?format=csv` в cash/payouts/returns/ops).
- `cashPayouts`: type `CASH_OUTCOME`, amounts positive for display but `cash_kop` negative in aggregate; display sum positive; include manual note if exists (COALESCE receiver/category).
- `cashReturns`: `PAYBACK`, amount positive for display, `paymentMix` from `cash_payments`; `baseDocId`.
- `cashAlerts`: explicit codes: `open_shift_too_long`, `shift_without_close`, `payout_no_receiver`, `payout_no_category`, `unknown_payment_method`, `revenue_mismatch`, `cash_discrepancy`, `returns_high`; return `{code, level, title, detail, storeUuid, docId?, sessionId?, tab:'cash'}`.

### 4.4. Backend tests WP2

- `analytics-v2-hourly.test.ts`: seeded receipts over days/hours, open hours, peak/idle, same-weekday compare, closed hours vs zero, low coverage, metric switching, multiple stores.
- `analytics-v2-live.test.ts`: today only, same-time compare, goal, lastOps, cash block; no data → empty/zero safe; `sales_receipts` source not `loyalty_ops`.
- `analytics-v2-menu-matrix.test.ts`: threshold, quadrants, rowsWithoutCost, no false 0 margin.
- `analytics-v2-product-hourly.test.ts`: product hours, PAYBACK negative, compare.
- `analytics-v2-staffing.test.ts`: schedule present/absent, capacity formula, min staff, open hours.
- `cash-api.test.ts`: role viewer/manager/owner, payout filters, shifts, returns, notes audit, CSV, no token 503 (if relevant), backfill limits.
- Update existing `analytics-v2-api.test.ts` only if route list/metadata changed; all existing tests must stay green.

---

## 5. WP3 — Frontend: chart-инфраструктура

### 5.1. `EChart.tsx` изменения
- Register modules:
```ts
import { BarChart, HeatmapChart, LineChart, ScatterChart } from 'echarts/charts'
import { AriaComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, VisualMapComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
```
Проверить сборку ECharts 6.1; если `AriaComponent`/`MarkAreaComponent` недоступны в текущем экспорте — убрать импорт и заменить на `aria-label`/дополнительные line series; не оставлять неразрешённые импорты.
- `EChart` props:
```ts
type EChartProps = {
  option: Record<string, unknown>
  height?: number
  ariaLabel: string
  className?: string
  onPointClick?: (params: { name?: string; dataIndex?: number; value?: unknown }) => void
}
```
- `init` с `{ renderer: 'canvas' }`; `chart.resize()` через `ResizeObserver`; cleanup `on('click')`/dispose; `setOption(option, true)`; `height` обязательно передавать из `ChartFrame`/breakpoint; `minWidth:0`, `overflow:hidden`; `role="img"` + `aria-label`.

### 5.2. `frontend-admin/src/analytics2/charts/` (новая папка)
Создать:
- `theme.ts`: `chartTokens()` (читает `--c-blue`, `--c-fg-ink`, `--c-fg-secondary`, `--c-fg-muted`, `--c-green-dark`, `--c-red`, `--c-amber` с fallback), `fmtAxisMoney`, `fmtAxisNum`, `DOW`, `axisLabelInterval(pointCount, isMobile)`.
- `responsive.ts`: `BREAKPOINTS = { phone: 600, tablet: 1024 }`, `ChartSize = 'sm'|'md'|'lg'`, `chartHeight(size, isMobile)` (sm 220/200, md 280/240, lg 340/280), `useBreakpoint()` (matchMedia; SSR guard; listener cleanup), `isCompact(width)`.
- `options/hourly.ts`: `hourlyOption(resp, { metric, compare, isMobile, openHours })`:
  - x: `String(hour).padStart(2,'0')` (only 0..23 or min..max open range with ±1); y: value (revenue in rubles = `revenueKop/100`, checks/cups as number);
  - series: bars main, color: peak `--c-blue`, idle `--c-fg-muted` opacity .35, normal `--c-blue`; `barMaxWidth: isMobile ? 10 : 18`; `showBackground:false`;
  - compare line: dashed, width 1.5, `showSymbol:false`, color `--c-fg-secondary`; goal/current? For hourly today, add current-hour markLine series or `markLine` (xAxis current hour) with label "сейчас"; use `MarkLineComponent`;
  - `tooltip: { trigger:'axis', confine:true, formatter: custom with hour + chosen metric + compare + checks }`;
  - `xAxis.axisLabel.interval` for mobile: function index/hide unless `hour % 3 === 0 || hour === 23`; `hideOverlap:true`; `grid: {containLabel:true, left: isMobile?4:12, right: isMobile?8:16, top: 24, bottom: 8}`;
  - `legend` only when compare/current; top 0, itemWidth 10, textStyle 11; no `rotate`;
  - `animation:false`; `aria.enabled` if aria component present.
- `options/days.ts`: `dayCompareOption(series)`:
  - line/bar by grain; compare dashed; no rotate; date labels interval computed; `grid.containLabel`; tooltip money/checks; mobile no dataZoom; for >31 points aggregator handled server or chart show weekly.
- `options/heatmap.ts`: `heatmapOption(resp, { compact, metric, isMobile })`:
  - x labels `0..23` every 3 hours on mobile / every hour desktop; y DOW; cell gap 1; `visualMap` horizontal at bottom, `calculable:false`, hidden on compact? keep small with `itemWidth:8,itemHeight:80`; `grid.left: isMobile?4:12`, `containLabel`;
  - tooltip item with day/hour/value; click callback.
- `options/ranking.ts`: `drinkRankingOption(rows, { metric, limit, isMobile })` horizontal bars:
  - top `limit` (`isMobile ? 5 : 10`), sorted; `yAxis` category names `axisLabel.width` 110 mobile/180 desktop, `overflow:'truncate'`, no rotate; x value numeric/money; `barMaxWidth: 18`; `grid.containLabel:true`; tooltip; labels at right via `series.label.show` for desktop only; never use Pareto rotated bars for mobile.
- `options/matrix.ts`: `menuMatrixOption(rows, { isMobile })`:
  - desktop scatter: x `qty`/popularity, y `marginPct`, symbolSize `sqrt(revenueKop/ max)*...`; 4 series by quadrant or one series with color mapping; reference lines median via `MarkLineComponent`; tooltip product/quadrant/metrics; `grid.containLabel`;
  - mobile: do not render scatter; return `menuQuadrantCards(rows)` in component; option only used desktop/tablet ≥600.
- `options/mix.ts`: `paymentMixOption` for cash tab: stacked horizontal/vertical bars by day (cash/card/other/unknown), not pie; legend chips.
- `options/staffing.ts`: `staffingIntervalOption` (scheduled bars + recommended line, gap highlighting; open hours); table fallback.
- Unit tests for every pure option builder (see WP7).

### 5.3. `frontend-admin/src/analytics2/ChartFrame.tsx` (или `charts/ChartFrame.tsx`)
Props:
```ts
type ChartFrameProps = {
  title: string
  subtitle?: React.ReactNode
  ariaLabel: string
  size?: 'sm'|'md'|'lg'
  onExpand?: () => void
  table?: React.ReactNode | (() => React.ReactNode)
  csv?: { filename: string; headers: string[]; rows: (string|number)[][] }
  actions?: React.ReactNode
  loading?: boolean
  error?: string
  empty?: boolean
  emptyText?: string
  onRetry?: () => void
  children: (ctx: { isMobile: boolean; height: number; tableMode: boolean }) => React.ReactNode
}
```
- Внутри: header (title/subtitle), toolbar (`Button` with `Table`/`Chart` toggle, `Сравнить` if `actions`, `CSV` via `downloadCsv`, `Expand`), body:
  - loading → `Skeleton` height;
  - error → `ErrorBox`;
  - empty → `EmptyState`;
  - `tableMode` → `table` node (DataTable or custom) / fallback message;
  - else children with `useBreakpoint` height; card class `chart-card`.
- `ChartFrame` не импортирует ECharts; компонент-график передаёт функцию.
- `useBreakpoint`/matchMedia polyfill в тестах: не вызывать window при SSR.

### 5.4. `BottomSheet` + `ChartLegendChips`
- В `ui/kit.tsx` добавить `BottomSheet({open, title, onClose, children})`: fixed backdrop, panel bottom, `role="dialog" aria-modal`, close button 44px, max-height 85dvh, overflow auto, focus close button on open (simple); на десктопе можно использовать существующий `Drawer`/тот же компонент (CSS).
- `ChartLegendChips` component: toggles series visibility; color swatch + label; min 44px touch; state in parent; not in ECharts legend (avoid clutter).
- `DataTable` already has `hideOnPhone`; for chart table use `DataTable` or simple cards; ensure no horizontal page scroll.

### 5.5. CSS `frontend-admin/src/styles/analytics.css`
Импортировать в `main.tsx` после `coffee.css`. Классы:
```css
.an2-page { display:grid; gap:12px; min-width:0; }
.an2-filterbar { position: sticky; top: 0; z-index: 20; background: var(--c-bg); padding: 8px 0; }
.an2-filterbar__mobile-toggle { display:none; }
@media (max-width:599px) {
  .an2-filterbar { padding: 4px 0; }
  .an2-filterbar__mobile-toggle { display:inline-flex; min-height:44px; }
  .an2-filterbar__fields { display:none; }
  .an2-filterbar__fields.is-open { display:grid; grid-template-columns:1fr; gap:8px; }
  .an2-field { width:100%; min-width:0; max-width:none; }
}
.chart-card { display:grid; gap:8px; min-width:0; }
.chart-frame__head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; flex-wrap:wrap; }
.chart-toolbar { display:flex; gap:6px; flex-wrap:wrap; }
.chart-toolbar__btn { min-height:40px; min-width:40px; } /* 44px on touch */
.chart-frame__body { min-width:0; overflow:hidden; }
.chart-table--mobile { display:grid; gap:6px; }
.chart-table-card { display:grid; grid-template-columns: minmax(0,1fr) auto; gap:4px 10px; padding:8px 0; border-top:1px solid var(--line); }
.chart-peak-strip { display:flex; gap:8px; flex-wrap:wrap; }
.chart-peak-chip { min-height:36px; padding:4px 10px; border:0; background:var(--c-sunk); }
.chart-bottom-sheet { position:fixed; inset:0; z-index:50; display:grid; align-items:end; background:rgb(0 0 0 / .35); }
.chart-bottom-sheet__panel { max-height:85dvh; overflow:auto; border-radius:12px 12px 0 0; background:var(--c-bg); padding:16px 16px calc(16px + env(safe-area-inset-bottom)); }
@media (min-width:1024px) { .chart-bottom-sheet { align-items:center; justify-items:center; } .chart-bottom-sheet__panel { width:min(720px,90vw); border-radius:12px; } }
@media (prefers-reduced-motion: reduce) { .chart-card *, .chart-bottom-sheet * { transition:none!important; animation:none!important; } }
```
(Точные CSS-переменные — из `@sixth-cup/ui-tokens/tokens.css`, `coffee.css`; не хардкодить цвета.)

---

## 6. WP4 — Удаление дублей, маршруты, единая оболочка Аналитики

### 6.1. `App.tsx` и `Shell.tsx`
- `App.tsx`: удалить lazy import `Analytics` и `Compare`; оставить `Analytics2` (переименовать в `Analytics` при желании — проще import `./analytics2/Analytics2` как `Analytics`):
```tsx
<Route path="analytics" element={<Analytics2 />} />
<Route path="analytics-v2" element={<LegacyAnalyticsRedirect />} />
<Route path="compare" element={<LegacyCompareRedirect />} />
```
- `LegacyAnalyticsRedirect`: компонент в `frontend-admin/src/analytics2/LegacyAnalyticsRedirect.tsx`: взять `window.location.hash` (или `useLocation().search/hash`), заменить `#/analytics-v2?` на `#/analytics?`, сохранить query; `return <Navigate to={`/analytics${qs}`} replace />` с `qs` из `filtersFromSearch`; важно не потерять `tab`/preset.
- `LegacyCompareRedirect`: `<Navigate to={`/analytics?compare=prev_period${...}`} replace />`; сохранить `stores/preset` из текущего hash, если есть.
- `Shell.tsx`:
  - `ANALYTICS` = только `{ to: '/analytics', label: 'Аналитика', icon: <LineChart/> }`, затем `События`, `Помощник` (убрать `/analytics-v2` и `/compare`).
  - `MOBILE_GROUPS` использует тот же массив — автоматически одна аналитика.
  - `TITLES` удалить `/compare`, оставить `/analytics: 'Аналитика'`, добавить `/analytics-v2` не нужен.
- `Help.tsx`: заменить ссылки/описания старой аналитики/Compare на одну «Аналитика»; обновить список разделов, если есть карта.
- Удалить файлы `frontend-admin/src/pages/Analytics.tsx`, `frontend-admin/src/pages/Compare.tsx` после удаления импортов; поиск `rg 'pages/Analytics|pages/Compare|/analytics-v2|/compare'` должен вернуть только redirect-компоненты/тесты.

### 6.2. `FilterBar.tsx` рефакторинг
- Добавить `tab` в состояние URL? `Analytics2` хранит `tab` в hash query: `panelTab` parameter; `filtersToQuery` расширить `tab`, `metric`, `day`, `hour`, `sort` (или `extra` уже поддерживает; использовать `extra` в `filtersToQuery`).
- Mobile:
  - кнопка `Фильтры` с `aria-expanded` слева; при нажатии раскрывает `.an2-filterbar__fields.is-open` (grid), на десктопе поля всегда видны;
  - активные фильтры — чипы (period/compare/store) под/рядом; сброс фильтра;
  - сохранить `Сохранить представление`, `Мои представления`, `Удалить`, `Ссылка`; `share` URL заменить `#/analytics?` (не `/analytics-v2`);
  - `compare` селект: для `today`/`yesterday`/`custom` доступен `same_weekday_avg4`; для остальных — disabled как сейчас;
  - `stores` select (один) + «Все точки»; не ломать multiple.
- `useReport` keepPrevious remains; for `/live` add `refreshMs` (30s/60s) optional in `useReport` or use `useApi`; Today uses `useApi` with `refreshMs: 60_000` existing pattern.

### 6.3. `Analytics2.tsx` shell
- Tabs type:
```ts
type Tab = 'overview'|'menu'|'guests'|'stores'|'cash'|'stock'|'quality'
```
- labels: `Обзор`, `Меню и маржа`, `Гости`, `Точки и смены`, `Касса и дисциплина`, `Склад и себестоимость`, `Качество данных`.
- initial tab from hash query (`tab`), aliases `pulse→overview`, `margin→menu`, `customers→guests`; default `overview`.
- URL `#/analytics?${filtersToQuery(f, { tab, ... })}`; replaceState; read initial from hash query. Restore state on `hashchange`? optional; at least initial + share.
- `PageHeader title="Аналитика" subtitle="Данные из чеков кассы, время по часам точки"`.
- `FilterBar` and tabs; content per tab split into files:
  - `analytics2/tabs/OverviewTab.tsx` (Pulse existing + hourly chart + peak/idle + day compare)
  - `analytics2/tabs/MenuTab.tsx` (merge Menu + Margin; ranking, matrix, ABC/Pareto desktop, table/CSV, rowsWithoutCost)
  - `analytics2/tabs/GuestsTab.tsx` (existing CustomersTab + retention/cohorts later)
  - `analytics2/tabs/StoresTab.tsx` (existing StoresTab + staffing/busy hours link)
  - `analytics2/tabs/CashTab.tsx` (new)
  - `analytics2/tabs/StockTab.tsx` (new stock/cost summary; if API not ready, render existing links/data)
  - `analytics2/tabs/QualityTab.tsx` (existing QualityTab).
- `OverviewTab` uses existing `/summary`, `/timeseries`, `/heatmap`, `/alerts`, `/goals` + new `/hourly`; replace `heatmapOption` with responsive `heatmapOption(resp,{...})`; chart card with table/CSV; remove old fixed `height={340}` and use ChartFrame.
- `MenuTab` uses `/products`, `/margin`, `/menu/matrix`, `/products/ranking` (or derive ranking from `/products`/margin if endpoint; plan required endpoint); merge old `margin` tab content (`totals`, cost coverage banner, `rowsWithoutCost` table) into one tab; remove separate `margin` tab.
- `StoresTab` existing rows + link to hourly/analytics for selected store; if staffing endpoint returns schedule, show table.
- `CashTab` separate detailed WP below.
- `StockTab`: reuse existing admin endpoints `/stock/items`? DataTables? Plan specify use new `/analytics/v2/stock/summary` if we add? We did not define; report says stock/cost; need include backend endpoint in plan or reuse `/analytics/v2/margin` + `/stock/items`/`stockExceptions`. To be implementable, define new `GET /analytics/v2/stock/summary` in WP2? Add to WP2: `stockSummary` returns stock value, low/negative/expiry/writeoffs; use existing tables; if missing return null. Include exact API shape. Need update plan WP2 with stock summary maybe. Let's include in plan text now? We can add a subsection; we're writing plan file, can include. We'll incorporate when writing.
  - `GET /analytics/v2/stock/summary` query `stores`; response `{ meta, totals:{stockValueKop, lowCount, negativeCount, expiringCount, writeoffKop}, categories/low/expiring samples }`; use `stock_items`, `stock_batches`, `stock_movements`, `stock_writeoff_failed` disputes; if tables missing -> null.
- `QualityTab` existing `/quality`.

### 6.4. Tests WP4
- `frontend-admin` tests: `analytics2/routes.test.ts` pure function for legacy redirect query mapping; update any existing tests referencing routes? Run `npm test -w frontend-admin`.
- Backend old analytics routes: после переноса Today/Compare удалить/перестать использовать старые `/analytics/series` etc; проверить `rg` callers (`Today.tsx`, `Compare.tsx`, maybe `Help.tsx`, tests). Решение: удалить старые обработчики из `backend/src/modules/admin/analytics.ts`/`studio.ts` только после удаления всех вызовов; если внешние API возможны — оставить deprecated на один релиз? План: **сначала** перевести все callers (WP4/WP5); затем удалить старые обработчики и их тесты; проверить `npm test -w backend`.

---

## 7. WP5 — Новый Today

### 7.1. `pages/Today.tsx` новая структура
Заменить файл на композицию (можно новые файлы `pages/today/...`):
```tsx
export default function Today() {
  const [store, setStore] = useState('')
  const live = useApi<LiveResp>(`/analytics/v2/live${qs({ store })}`, { refreshMs: 60_000 })
  // failed drawer: useApi('/evotor/failed-docs...' only when open)
  return (
    <section className="view is-active today-page">
      <TodayHeader store={store} onStore={setStore} data={live.data} onPoll={...} onRefresh={live.reload} />
      {live.error && <ErrorBox ... />}
      {live.loading && !live.data ? <TodaySkeleton/> : live.data && (
        <>
          <TodayKpis data={live.data} />
          <TodayHourlyChart data={live.data.hourly} store={store} />
          <TodayAttention data={live.data} />
          <TodayCash data={live.data.cash} store={store} />
          <TodayColumns data={live.data} />
        </>
      )}
    </section>
  )
}
```
- **Убрать** `period` state, `series` `/analytics/series`, `SimpleBarChart` in Today, старые KPI `ops.sells/cups/free/cashback` как главные.
- **TodayHeader**: store select (syncStores), date/time local from `meta.timezone`, last sync (`meta.asOf` formatted), buttons `Обновить`, `Опросить кассу` (`POST /evotor/poll`), `Открыть аналитику` `nav('/analytics?preset=today&stores=...&tab=overview')`; if no store -> all stores.
- **TodayKpis** (6 cards in `.an2-kpi`/existing `.kpi-grid`):
  1. Выручка NET: `fmtKop(today.revenueKop)` + `progressPct` goal bar + delta `%` vs `compareRevenueKop` + label `same-time`; click `/analytics?preset=today&tab=overview`.
  2. Чеки / средний чек: `checks`, `avgCheckKop`, `items`, `cups`.
  3. Валовая прибыль / маржа: `margin`? live response should include `grossProfitKop`, `marginPct`, `costCoveragePct` — add to `/live` contract (`today.grossProfitKop`, `today.marginPct`, `today.costCoveragePct`, `today.costRowsWithoutCost`); if coverage < 90 show `маржа по X% выручки`, click `tab=menu`.
  4. Гости/карта: `receiptsWithCard`, `identifiedPct`, `newCards` — add to live; click `tab=guests`.
  5. Очередь/предзаказы: `queue` fields; click `/preorders` or `/barista`.
  6. Касса: `cash.cardKop/cash.cashKop` etc + shift status; click `tab=cash`.
- **TodayHourlyChart**:
  - `useReport<HourlyResp>('/analytics/v2/hourly?preset=today&compare=same_weekday_avg4&metric=revenue&stores=...')` or from `live.hourly` (already included; use live.hourly to avoid duplicate; if user switches metric, request `/hourly`).
  - `<ChartFrame title="Сегодня по часам" subtitle="... vs среднее 4 ..." ariaLabel=... table=... csv=...>`; metric segmented `Выручка/Чеки/Чашки/Средний чек`.
  - `PeakIdleStrip`: clickable chips from `peakHours/idleHours` and `coverageDays`; click hour → BottomSheet `HourDetailSheet` (values, delta, top products from `/receipts?day=today&hour=N` or `/hourly`/new endpoint; simplest: call `/analytics/v2/receipts?preset=today&hour=N` and show list; then link to `/analytics?preset=today&tab=overview&hour=N`).
  - On mobile `EChart` height ~240; desktop ~300.
- **TodayAttention**: use `live.alerts` + `data.health`? `/live` alerts should include `failed docs`, `no card`, `cash`, `stock`, `queue`; map `Alert.tab` to routes/drilldowns; keep failed-docs drawer button. If `live` lacks health, include health via `/evotor/health` separately (`useApi` existing) or add `health` to live; plan: include `health` (failed count/outbox/status) in `/live`.
- **TodayCash**: component `TodayCashBlock` shows shift open/closed, opened by, duration, cash/card/other, returns, cashIn/out, payouts, expected/actual cash, discrepancy; last 3 payouts; button link `/analytics?preset=today&tab=cash&stores=...`.
- **TodayColumns**: last ops from `live.lastOps`, top-5 products, stock signals from `live.stock`; existing stores health/catalog quality/katalogs maybe move to collapsed "Система" or keep bottom; do not dominate.
- Deep links: all `nav` calls include `preset=today`, `stores`, `tab`, optional `hour`; when store empty omit stores.

### 7.2. Today tests
- Backend `/live` tests cover response.
- Frontend: pure formatter/helper tests (deep-link builder, KPI delta formatting, alert mapping, peak/idle chip); manual 360/768/1440 browser check. No new deps.
- Remove `import SimpleBarChart` from Today; if `SimpleChart.tsx` unused after migration (rg), delete file; if used elsewhere keep.

---

## 8. WP6 — Вкладки Аналитики, графики, касса, склад

### 8.1. OverviewTab
- Composes existing summary/timeseries/heatmap/alerts/goals + new `hourly`.
- Replace `EChart` fixed heights and charts.ts calls with `ChartFrame` + responsive options:
  - revenue trend: `ChartFrame` title `Выручка`, `size='lg'`, `dayCompareOption(timeseries)`; goal line via option; compare dashed; table/CSV; mobile height 260.
  - hourly peak/idle card: `hourlyOption(hourly.data,{metric,compare})` + peak/idle strip + metric segmented + staff overlay if present; click hour bottom sheet / navigate to receipts.
  - heatmap: `heatmapOption(heat,{compact:isMobile, metric})`; on mobile switch metric and compact grid; table/CSV.
  - alerts: existing Banner rows; link to tabs.
  - receipts panel existing unchanged except mobile styling.
- `withGoalLine` adapt to new options; update `charts.ts` to re-export or remove; all usages moved.

### 8.2. MenuTab (merge `Menu` + `Margin`)
- Data: `/products?limit=200`, `/margin?limit=200`, `/menu/matrix`, `/products/ranking?limit=...`.
- Sections:
  1. KPI margin (existing 4 cards) + coverage banner + rowsWithoutCost table.
  2. **Drink ranking** `ChartFrame title="Топ напитков"` with metric segmented `Выручка/Количество/Маржа/Доля`, `drinkRankingOption`; mobile top-5 + «Все» (state shows full DataTable); CSV.
  3. **Menu matrix** `ChartFrame` desktop scatter / mobile 4 quadrant cards; legend/explanation; `rowsWithoutCost` excluded and noted; table/CSV.
  4. **ABC/Pareto** on desktop `paretoOption` improved (no rotated labels: use horizontal bars top 10 + cumulative share table/line or vertical top 10 with short labels); on mobile show ABC cards/table; CSV.
  5. **Product detail hourly** when clicking a product: `ProductHourlySheet` (bottom sheet/drawer) fetch `/products/:id/hourly`; chart + table; compare; close resets.
  6. **Product compare** multi-select max 3: local state chosen product keys; fetch per product or one `/products/:ids/hourly` (plan specify endpoint `GET /analytics/v2/products/compare?ids=...&preset=...` or loop; choose new endpoint? Simpler backend `/analytics/v2/products/compare?ids=...` returns series; add to WP2 contract: `GET /products/compare?ids=id1,id2,id3&metric=qty|revenue`; use max 3). Need include in plan; implement.
- Remove old `MenuTab`/`MarginTab` separate from Analytics2; old `paretoOption` no longer used or refactor.
- Mobile labels: no rotate; horizontal bars.

### 8.3. GuestsTab
- Keep existing RFM cards/charts using `ChartFrame`/`hBarOption` responsive.
- Add cohort/retention only if backend endpoint exists; report says P2; for MVP plan includes existing endpoints and mobile charts; define optional `cohorts` endpoint later; keep plan scope P1 uses existing.
- Ensure mobile `hBarOption` labels not truncated incorrectly; responsive width.

### 8.4. StoresTab
- Existing stores table + `ChartFrame` bar/ranking of stores by revenue/avg check; add links to `/analytics?stores=<uuid>&tab=overview` and `tab=stores`; include staffing summary if `/staffing` available; mobile cards/table hideOnPhone.

### 8.5. CashTab (`analytics2/tabs/CashTab.tsx`)
- APIs: `/cash/summary`, `/cash/shifts`, `/cash/ops`, `/cash/payouts`, `/cash/returns`, `/cash/alerts`.
- Layout:
  1. KPI row: наличные, безналичные, прочие/unknown, возвраты, выплаты, доля наличных (from cash summary; `fmtKop`).
  2. `PaymentMixChart` stacked bars by day (ChartFrame, cash/card/other/unknown), table/CSV.
  3. Tabs/subtabs inside Cash: `Смены`, `Выплаты`, `Возвраты`, `Операции`.
     - Shifts table: columns from `cashShifts`; mobile cards with key fields; click shift opens detail sheet/drawer with ops and alerts.
     - Payouts table: filters category select (1..6), receiver search; mark `не указано`; button `Уточнить` opens note editor (receiver/category/comment) → PATCH note; audit; update row.
     - Returns table: PAYBACK only; amount/payment/base/employee; CSV.
     - Ops journal: filters type/employee/session/date; table/cards; CSV.
  4. Alerts section (cash alerts) with links to shift/doc.
- Empty states: `нет кассовых документов`, `нужен backfill за период`, `нет разбивки оплаты`.
- Role viewer: hide note edit; server 403.
- This is component-heavy; split into `CashTab.tsx`, `CashShiftTable.tsx`, `CashPayouts.tsx`, `CashReturns.tsx`, `CashOps.tsx` in `analytics2/cash/`.

### 8.6. StockTab & Cost
- Add backend `GET /analytics/v2/stock/summary` in WP2 as above; `StockTab` shows stock value/low/negative/expiring/writeoff failed + links to `/stock`, `/purchases`, `/cost`; if endpoint null -> EmptyState.
- Could share margin data from MenuTab; don't duplicate full margin table, just links.

### 8.7. QualityTab
- Existing `/quality`, keep table; update mobile; include `dayStartHour` setting edit moved here or existing; link to backfill `/cash/backfill` if allowed.

### 8.8. Analytics2 route/tab tests
- `analytics2/legacyRoute.test.ts`: redirect mapping `/analytics-v2?preset=...&tab=pulse` -> `/analytics?...&tab=overview`, preserves stores/compare.
- `charts/*.test.ts` as WP7.
- `analytics2/Analytics2` can be tested via pure state helpers; no React Testing Library dependency required.

---

## 9. WP7 — Mobile polish, accessibility, тесты, rollout

### 9.1. Обязательные визуальные размеры
Проверить в браузере (Chrome DevTools/реальный телефон) на `360×800`, `390×844`, `768×1024`, `1024×768`, `1440×900`:
- нет горизонтального скролла `document.documentElement.scrollWidth <= innerWidth` на всех экранах;
- Today: первый экран показывает выручку/цель, чеки, один график часов, блок «Касса сейчас»/алерты; кнопки ≥44 px;
- Analytics: tab bar горизонтально скроллится только внутри `.an2-tabs`; фильтры на телефоне — кнопка «Фильтры» + sheet; графики не выходят за карточку;
- ECharts: `resize()` при повороте/изменении ширины; tooltip `confine:true`; на телефоне нижний sheet вместо hover-tooltip; таблица доступна по кнопке.
- Проверить, что `ChartFrame` `table` render not triggered until toggled (performance).

### 9.2. Accessibility checklist
- `role="img"` + осмысленный `aria-label` у каждого графика; кнопки toolbar `aria-label`; `BottomSheet` `role="dialog" aria-modal="true"` + закрытие Escape/backdrop; фокус на кнопке закрытия; контраст текста/цветов; `prefers-reduced-motion`; таблица как альтернатива графику; цвета не единственный носитель (peak/idle подписи, dashed compare).
- `FilterBar`: labels/aria для select/input; `aria-expanded` mobile toggle.

### 9.3. Tests (обязательный список)
Backend:
- `cash-parser.test.ts` (п. 3.6), `cash-ingest.test.ts`, `cash-backfill.test.ts`.
- `analytics-v2-hourly.test.ts` (peak/idle/open/closed/compare/coverage/metric).
- `analytics-v2-live.test.ts` (today, same-time, goal, margin, cash, stock/queue null-safe).
- `analytics-v2-menu-matrix.test.ts` (quadrants/threshold/unknown cost).
- `analytics-v2-product-hourly.test.ts` & compare endpoint.
- `analytics-v2-staffing.test.ts` (schedule/no schedule/capacity/min staff).
- `cash-api.test.ts` (roles, filters, notes, CSV, backfill limit, 503 no token).
- Existing tests update for routes/nav if needed.

Frontend-admin (Vitest pure):
- `analytics2/charts/hourly.test.ts`: mobile/desktop labels interval, peak/idle colors, compare series, no rotate.
- `analytics2/charts/heatmap.test.ts`: compact vs desktop, tooltip/visualMap.
- `analytics2/charts/ranking.test.ts`: horizontal bars, top limit, no rotate, metric sort.
- `analytics2/charts/matrix.test.ts`: quadrants, mobile cards selection, no cost.
- `analytics2/legacyRoute.test.ts`: redirect query preservation, tab aliases.
- `analytics2/liveToday.test.ts`: deep-link builders, KPI format, alert mapping.
- `frontend-admin/src/lib/menuMatrix.test.ts` (if pure helper new in lib).

### 9.4. Commands и критерии финальной приёмки
```bash
cd /Users/dmitrijsuvalov/Downloads/sixth-cup
npm run typecheck -w backend
npm test -w backend
npm run typecheck -w frontend-admin
npm test -w frontend-admin
npm run build
```
- Все существующие тесты + новые зелёные.
- В `frontend-admin` не осталось импортов `pages/Analytics`, `pages/Compare`, `/analytics-v2` (кроме redirect component), `/compare` (кроме redirect), старых `SimpleBarChart` в Today.
- `rg '/analytics/(series|by-store|overview|heatmap)' frontend-admin backend/src` пусто (или только deprecated-тесты, если принято решение временно оставить).
- Ручной чек-лист WP7 пройден; скриншоты 360/768/1440 приложены к PR (если процесс позволяет).
- Backend deploys first (additive migration 110 + APIs), then `frontend-admin` build; rollback: frontend route can be reverted to old page until deletes; backend tables additive no data loss.

---

## 10. Точные файлы/модули (карта изменений)

### Backend новые
- `backend/src/db/migrations/110_cash_discipline.sql`
- `backend/src/integrations/evotor/cash/cashParser.ts`
- `backend/src/integrations/evotor/cash/cashIngest.ts`
- `backend/src/integrations/evotor/cash/cashBackfill.ts`
- `backend/src/modules/admin/analyticsV2/{hourly.ts,live.ts,menuMatrix.ts,productHourly.ts,staffing.ts,cash.ts,stockSummary.ts}`
- `backend/src/__tests__/{cash-parser,cash-ingest,cash-backfill,cash-api,analytics-v2-hourly,analytics-v2-live,analytics-v2-menu-matrix,analytics-v2-product-hourly,analytics-v2-staffing}.test.ts`

### Backend изменяемые
- `backend/src/integrations/evotor/sync/PollService.ts`
- `backend/src/modules/admin/analyticsV2/routes.ts`
- `backend/src/modules/admin/analyticsV2/settings.ts`
- `backend/src/modules/admin/analyticsV2/query.ts` (только если нужны новые query-параметры `metric`/`id`)
- `backend/src/modules/admin/analyticsV2/reports.ts` (только если расширяются `products`/`stores`; иначе новые модули)
- `backend/src/modules/admin/routes.ts` (если монтируется отдельный cash router; иначе analyticsV2 routes)
- `backend/src/modules/admin/console.ts` (если `/live` берет health; или в `live.ts`)
- `backend/src/modules/admin/audit.ts` (не менять; использовать `c.set('audit', ...)` в PATCH note)

### Frontend-admin новые
- `frontend-admin/src/analytics2/ChartFrame.tsx`
- `frontend-admin/src/analytics2/charts/{theme.ts,responsive.ts,options/hourly.ts,options/days.ts,options/heatmap.ts,options/ranking.ts,options/matrix.ts,options/mix.ts,options/staffing.ts}`
- `frontend-admin/src/analytics2/components/{PeakIdleStrip.tsx,ChartLegendChips.tsx,ChartDataTable.tsx,HourDetailSheet.tsx,ProductHourlySheet.tsx}`
- `frontend-admin/src/analytics2/tabs/{OverviewTab.tsx,MenuTab.tsx,GuestsTab.tsx,StoresTab.tsx,CashTab.tsx,StockTab.tsx,QualityTab.tsx}`
- `frontend-admin/src/analytics2/cash/{CashShiftTable.tsx,CashPayouts.tsx,CashReturns.tsx,CashOps.tsx}`
- `frontend-admin/src/analytics2/LegacyAnalyticsRedirect.tsx`
- `frontend-admin/src/pages/today/{TodayHeader.tsx,TodayKpis.tsx,TodayHourlyChart.tsx,TodayAttention.tsx,TodayCash.tsx,TodayColumns.tsx}`
- `frontend-admin/src/styles/analytics.css`

### Frontend-admin изменяемые/удаляемые
- `frontend-admin/src/App.tsx`, `layout/Shell.tsx`, `pages/Help.tsx`
- `frontend-admin/src/pages/Today.tsx`
- `frontend-admin/src/analytics2/{Analytics2.tsx,EChart.tsx,FilterBar.tsx,types.ts,charts.ts,useReport.ts}`
- `frontend-admin/src/ui/kit.tsx` (добавить `BottomSheet`/при необходимости `Segmented`)
- `frontend-admin/src/main.tsx` (импорт `styles/analytics.css`)
- удалить `frontend-admin/src/pages/Analytics.tsx`, `frontend-admin/src/pages/Compare.tsx`; удалить `SimpleChart.tsx` если нет других импортов (проверить `rg SimpleBarChart`)
- `frontend-admin/src/analytics2/*.test.ts` новые/обновлённые.

---

## 11. Definition of Done

1. **Навигация:** ровно одна «Аналитика»; `/analytics` новая; `/analytics-v2` и `/compare` редиректят; старые дублирующие страницы удалены; Help/TITLES обновлены.
2. **Today:** живой экран текущего дня (локальный TZ/dayStartHour), деньги/чеки/средний чек/маржа/гости/очередь/касса; hourly vs usual, peak/idle, drilldown, cash block, deep links; никаких 7/30д и `loyalty_ops` в качестве выручки.
3. **Analytics:** вкладки Обзор / Меню и маржа / Гости / Точки и смены / Касса и дисциплина / Склад и себестоимость / Качество; общий FilterBar; таблица/CSV у каждого графика; мобильная навигация.
4. **Графики:** responsive 360/768/1440; нет horizontal page scroll; ECharts options без фиксированных margins/rotated labels; bottom sheet/touch; peak/idle алгоритм с open hours/coverage; сравнение same-time; drinks ranking/matrix/product hourly; staffing recommendation.
5. **Касса:** миграция 110, парсер/ingest/backfill, Cash API, Today cash block, вкладка Cash; наличные/безнал/прочие/unknown, смены, выплаты с получателем/категорией, возвраты PAYBACK, журнал, алерты, ручные пометки с audit; повторный poll/backfill идемпотентен; старые данные без разбивки → unknown.
6. **Безопасность/роли:** viewer не мутирует; manager/owner — note/backfill/settings; no PII/secrets in logs; no new runtime deps.
7. **Проверки:** `npm run typecheck -w backend`, `npm test -w backend`, `npm run typecheck -w frontend-admin`, `npm test -w frontend-admin`, `npm run build` — зелёные; ручной чек-лист 360/768/1440 выполнен.
8. **Выкладка:** backend с миграцией 110 → пересборка `frontend-admin` → проверка `/health`/`/analytics/v2/live`/`/analytics/v2/cash/live` → canary на админке; APK/PWA не требуют изменений.

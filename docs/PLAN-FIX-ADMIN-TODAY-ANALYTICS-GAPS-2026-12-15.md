# План исправления несоответствий: Today + Аналитика + касса + графики

Дата: 2026-12-15  
Основание:
- `docs/RESEARCH-ADMIN-TODAY-ANALYTICS-2026-12-15.md`;
- `docs/PLAN-IMPLEMENTATION-ADMIN-TODAY-ANALYTICS-2026-12-15.md`;
- проверка реализации после коммита `b305a28` (WP0–WP7).

Цель: закрыть все расхождения между исследованием, планом и фактической реализацией без новых runtime-зависимостей и без поломки уже работающих API/UI.

Границы: `frontend-admin` и `backend` в `sixth-cup`. APK/PWA/barista не меняются.

---

## 0. Приоритеты и общий порядок

### P0 — исправить до следующего релиза

| ID | Проблема | Где | Результат |
|---|---|---|---|
| P0-01 | `cashSummary.shifts` считает смены без фильтра периода | `backend/src/modules/admin/analyticsV2/cash.ts` | смены строго за выбранный период |
| P0-02 | `/compare` redirect теряет query/stores/preset | `frontend-admin/src/App.tsx` | redirect сохраняет фильтры и ставит `compare=prev_period` |
| P0-03 | Cash API: нет CSV, нет операций в detail смены, нет `cash_discrepancy`/`returns_high`, backfill отдаёт 502 вместо 503 | `analyticsV2/routes.ts`, `cash.ts`, `cashBackfill.ts` | полный cash API по плану |
| P0-04 | Today не использует `goal.progressPct`, локальную дату точки, failed-docs drawer, правильные цели алертов, metric switch, expected/actual cash, CSV | `frontend-admin/src/pages/Today.tsx` | Today соответствует WP5 |
| P0-05 | Analytics CashTab неполный: нет payment mix/series, журнала операций, detail смены, фильтров, полного редактора заметок, backfill UI, CSV | `frontend-admin/src/analytics2/Analytics2.tsx` | полноценная вкладка «Касса и дисциплина» |
| P0-06 | Analytics Menu: не используется `/products/ranking`, нет ProductHourlySheet, сравнения напитков, матрицы с `revenueMedian`, таблиц/CSV | `Analytics2.tsx`, `charts.ts` | меню-аналитика соответствует WP6 |
| P0-07 | Backend-контракты: `idleHours`, `revenueMedian`, `staffing.cups/capacity`, ranking `prev`, cash outcome sign/missing_session, `live` stock shape | backend analyticsV2 | единый контракт + тесты |
| P0-08 | Обязательные тесты из WP7 отсутствуют или объединены в один файл | `backend/src/__tests__`, `frontend-admin/src` | тесты из плана существуют и зелёные |

### P1 — качество и мобильность

| ID | Проблема | Где | Результат |
|---|---|---|---|
| P1-01 | FilterBar не имеет мобильного toggle/чипов/sheet | `frontend-admin/src/analytics2/FilterBar.tsx` | мобильный UX по WP4/WP7 |
| P1-02 | `ChartFrame` не соответствует контракту WP3 | `frontend-admin/src/analytics2/ChartFrame.tsx` | aria/size/loading/error/empty/table/csv/expand |
| P1-03 | Нет `BottomSheet`, `ChartLegendChips`, нет `prefers-reduced-motion`, touch-target 32px < 44px | `ui/kit.tsx`, `styles/coffee.css` | доступность и мобильные размеры |
| P1-04 | Не все графики в ChartFrame, нет table/CSV/aria: Overview revenue/heatmap, Margin, Guests, Menu ranking/matrix | `Analytics2.tsx`, `charts.ts` | все графики через ChartFrame |
| P1-05 | Stores/Shifts, Stock/Cost, Guests — неполные вкладки | `Analytics2.tsx`, backend analyticsV2 | вкладки соответствуют WP6 |
| P1-06 | Старые `/analytics/series|by-store|overview|heatmap` и `SimpleChart.tsx` остались | backend modules, frontend components | удалены/явно deprecated, callers переведены |
| P1-07 | Визуальная матрица 360/768/1440 не проверена | — | чек-лист и скриншоты/ручной отчёт |
| P1-08 | Нет плановых frontend-тестов redirect/helper/option builders | `frontend-admin` | тесты из WP7 |

### P2 — структурная чистота и глубина

| ID | Проблема | Где | Результат |
|---|---|---|---|
| P2-01 | Монолитные `Today.tsx`/`Analytics2.tsx`, нет папок `tabs/`, `cash/`, `today/`, `charts/` из карты плана | frontend-admin | структура WP10 |
| P2-02 | Нет когорт/retention гостей, складской оборачиваемости/долга поставщиков | backend + Guests/Stock | расширение после P0/P1 |
| P2-03 | `cash_outcome`/`cash_income` знак и `cashSummary` shape не синхронизированы с планом | docs + backend | единый документированный контракт |
| P2-04 | Нет Help-обновления и финального rg-контроля старых маршрутов | Help.tsx, docs | чистая навигация/документация |

---

## 1. P0-01. Исправить период смен в `cashSummary`

### Файлы
- `backend/src/modules/admin/analyticsV2/cash.ts`
- `backend/src/__tests__/cash-api.test.ts` (новый, см. P0-08)

### Изменения
1. Вынести общий helper фильтра смен по периоду:
```ts
function shiftPeriodWhere(ctx: CashRangeCtx, alias = 'cash_shifts') {
  const sc = storeClause({ stores: ctx.stores } as Ctx, `${alias}.store_uuid`)
  return {
    sql: `(${alias}.opened_at IS NOT NULL AND ${alias}.opened_at<=? AND (${alias}.closed_at IS NULL OR ${alias}.closed_at>=?))
          OR (${alias}.opened_at IS NULL AND ${alias}.updated_at>=?) ${sc.sql}`,
    args: [ctx.range.toMs, ctx.range.fromMs, ctx.range.fromMs, ...sc.args],
  }
}
```
2. Использовать helper в `cashSummary` вместо `SELECT status, COUNT(*) FROM cash_shifts WHERE 1=1 ${sc.sql}`. Считать `open/closed` только для смен, попавших в период (та же семантика, что у `cashShifts`).
3. Если смена пересекает границу периода — она входит в период (открыта до конца или закрыта после начала); не дублировать.
4. `cashSummary` дополнительно вернуть алиасы для совместимости с планом:
```ts
shiftCount: shiftsTotal,
openShiftCount: shiftsOpen,
```
не удаляя существующий `shifts: { total, open, closed }`.

### Тесты
- Смена вне периода не попадает в `cash/summary`.
- Открытая смена, начавшаяся до периода и не закрытая — попадает.
- Закрытая смена, закрытая внутри периода — попадает.
- `cash/summary?preset=today` не показывает смену недельной давности.
- `shiftCount/openShiftCount` равны `shifts.total/open`.

### Критерий
`cash/summary` и `cash/shifts` дают согласованные количества смен для одного периода.

---

## 2. P0-02. `/compare` redirect с сохранением фильтров

### Файлы
- `frontend-admin/src/App.tsx`
- `frontend-admin/src/analytics2/LegacyCompareRedirect.tsx` (новый)
- `frontend-admin/src/analytics2/LegacyAnalyticsRedirect.tsx` (новый, вынести из App)
- `frontend-admin/src/analytics2/types.ts` (`parseLegacyQuery` helper)

### Изменения
1. `LegacyAnalyticsRedirect`:
   - взять `window.location.hash` (или `useLocation().search/hash`);
   - заменить prefix `#/analytics-v2?` на `#/analytics?`;
   - сохранить все query-параметры (`preset`, `from`, `to`, `compare`, `stores`, `tab`, `metric`, `hour`), алиасы `tab`: `pulse→overview`, `margin→menu`, `customers→guests`;
   - вернуть `<Navigate to={`/analytics?${normalized}`} replace />` без потери параметров.
2. `LegacyCompareRedirect`:
   - читать текущий hash query;
   - сохранить `preset/from/to/stores`;
   - установить `compare=prev_period` (если уже был compare иной — заменить на `prev_period` по смыслу «Сравнение»);
   - `tab=overview`;
   - `replace`.
3. `App.tsx`:
```tsx
<Route path="analytics" element={<Analytics2 />} />
<Route path="analytics-v2" element={<LegacyAnalyticsRedirect />} />
<Route path="compare" element={<LegacyCompareRedirect />} />
```
4. Убедиться, что `Analytics2` при монтировании не затирает пришедший `tab` первым `useEffect` (читать `tab` из hash до первого replace).

### Тесты
- `legacyRoute.test.ts`:
  - `#/analytics-v2?preset=today&stores=A&tab=pulse` → `/analytics?preset=today&stores=A&tab=overview`;
  - `#/analytics-v2?preset=7d&compare=prev_year` сохраняет `prev_year`;
  - `#/compare?preset=30d&stores=A` → `/analytics?preset=30d&stores=A&compare=prev_period&tab=overview`;
  - пустой `/compare` → `/analytics?compare=prev_period`.
- Ручная проверка: переход по старой ссылке с фильтрами не сбрасывает период/точку.

### Критерий
Старые ссылки открывают единую аналитику с теми же фильтрами; `Compare` больше не отдельная страница.

---

## 3. P0-03. Cash API: CSV, detail смены, алерты, backfill 503

### Файлы
- `backend/src/modules/admin/analyticsV2/routes.ts`
- `backend/src/modules/admin/analyticsV2/cash.ts`
- `backend/src/integrations/evotor/cash/cashBackfill.ts`
- `backend/src/integrations/evotor/cash/cashIngest.ts`
- `backend/src/__tests__/cash-api.test.ts`

### 3.1. CSV для cash-выборок
Добавить в `cash/ops`, `cash/payouts`, `cash/returns` поддержку `?format=csv`:
- проверка роли: только owner/manager? CSV это read — viewer разрешён;
- content-type `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="cash-ops-YYYYMMDD.csv"`;
- UTF-8 BOM (`\uFEFF`) для Excel;
- экранирование `;`/`"`/переносов; суммы в рублях (`kop/100` с запятой) или колонка `amount_kop` + `amount_rub`; зафиксировать: **в CSV — рубли с 2 знаками и отдельная колонка kopecks не нужна**;
- лимит строк 5000; если больше — `truncated=true` в header или отдельная строка (зафиксировать: лимит 5000, заголовок `X-Result-Truncated`);
- тест: `GET /cash/payouts?format=csv` возвращает `text/csv`, BOM, заголовки, строку выплаты.

### 3.2. `GET /cash/shifts/:sessionId`
Расширить ответ:
```json
{
  "meta": {},
  "shift": { "...CashShiftRow": true },
  "ops": [ "...CashOpRow" ],
  "alerts": []
}
```
- `ops`: `cashOps(db, ctx, { sessionId, limit: 200 })` (включая `payments` из `cash_payments`);
- `alerts`: `cashAlerts(db, ctx).filter(a => a.sessionId === sessionId || a.docId...)`;
- если смена не найдена — 404;
- тест: detail смены содержит `CASH_OUTCOME`/`SELL`/`PAYBACK` и `payments`.

### 3.3. Новые алерты
В `cashAlerts` добавить:
- `cash_discrepancy`: для закрытых смен, где `expectedCashKop != null` и `discrepancyKop != null` и `abs(discrepancyKop) > threshold` (порог из `cash_discrepancy_threshold_kop` или 100 руб. по умолчанию; вынести в настройки/константу с комментарием). Если `opening_float_kop == null` — не создавать ложный алерт, только общий `cash_without_opening_float` (warning) при необходимости.
- `returns_high`: `PAYBACK` сумма > 5% от `SELL` выручки при `SELL` выручке > 0; порог вынести в настройку `cash_returns_alert_pct` (по умолчанию 5). Уровень `warn`, при >10% `bad`.
- Добавить тесты на оба кода.

### 3.4. Backfill 503/actor
- В `POST /cash/backfill`:
  - `clientForStore` вызывать **вне** общего `catch`, если токен не настроен — возвращать `bad('...TOKEN...', 503)` (или пробросить `HTTPException` с 503), а `502` оставить только для ошибки Evotor API;
  - `const actor = String((c as unknown as { get?: (k: string) => unknown }).get?.('adminRole') ?? 'admin')` передать в `backfillCashDocuments` как `{ actor }`;
  - ответ `{ ok, runId, seen, ingested, errors, reason? }` (можно сохранить текущий + `ok`);
  - viewer/manager/owner: viewer должен получить 403 через middleware; проверить тестом.
- В `cashBackfill.ts`:
  - `cash_backfill_runs.actor` сохранять;
  - `errors` считать только реальные ошибки ingest/API, не `unsupported_or_invalid_document`;
  - при повторном запуске идемпотентность через `ingestCashDocument`.

### 3.5. `cashIngest` missing session
- В `upsertShift`/`ingestCashDocument`: если `sessionId` отсутствует, факт операции всё равно писать в `cash_operations`/`cash_payments`, но возвращать `{ ok: true, warning: 'missing_session' }`; `PollService` пишет warning, не повторяет бесконечно; `cash_backfill_runs` не считает это ошибкой.
- Если операция невалидна (нет `docId`/неизвестный тип/NaN) — `ok:false, reason:'unsupported_or_invalid_document'`, документ не считается обработанным.
- `cashOutcome`: зафиксировать внутренний знак: `cash_operations.total_kop` и `cash_kop` для `CASH_OUTCOME` отрицательные, для `CASH_INCOME` положительные; API отдаёт `cashOutcomeKop` положительным (`Math.abs`). Обновить комментарий в `cashParser.ts` и `PLAN/RESEARCH`, чтобы не было двух трактовок.

### Тесты
`backend/src/__tests__/cash-api.test.ts`:
- CSV payouts/returns/ops;
- shift detail ops/payments/alerts;
- alerts `cash_discrepancy`/`returns_high`;
- backfill token missing → 503; bad upstream → 502; viewer → 403; owner/manager → 200; run.actor сохранён;
- `cashIngest` missing session: операция есть, ok true + warning;
- `cashSummary` period test (см. P0-01).

---

## 4. P0-04. Today: закрыть WP5

### Файлы
- `frontend-admin/src/pages/Today.tsx` (или разбить на `pages/today/*`)
- `frontend-admin/src/analytics2/types.ts`
- `frontend-admin/src/analytics2/charts.ts`
- `frontend-admin/src/__tests`/`analytics2/liveToday.test.ts`

### 4.1. Дата/время точки
- `todayLabel(meta)`:
```ts
new Intl.DateTimeFormat('ru-RU', {
  timeZone: meta.timezone, weekday: 'long', day: 'numeric', month: 'long',
}).format(new Date(meta.asOf))
```
- В шапке показывать: дату точки, `meta.timezone`, `dayStartHour:00`, время последнего обновления `meta.asOf`.
- Не использовать `new Date()` браузера для заголовка бизнес-дня.

### 4.2. Goal progress
- В карточке «Выручка сегодня»:
  - если `goal.dayRevenueKop > 0`: показать progress bar/процент `goal.progressPct`, остаток до цели `goal.dayRevenueKop - today.revenueKop` (может быть отрицательным — показать `перевыполнено на ...`).
  - если goal null: «цель не задана» + ссылка/кнопка к настройке цели (в Analytics overview, где уже есть input goals).
- Добавить helper `goalProgressText(goal, revenueKop)` и unit-тест.

### 4.3. Failed-docs drawer
- Добавить state `failedOpen`, `useApi<{docs: FailedDoc[]}>` с URL `/evotor/failed-docs?limit=50&store=...` только при открытии.
- Баннер/кнопка `Ошибки документов: N` открывает `Drawer` со списком: store, type, at, error, ссылка на `/operations`.
- Если failed=0 — баннер не показывать.

### 4.4. Alert routing
- Создать `alertRoute(alert, store)`:
  - `tab === 'cash'` → `/analytics?preset=today&tab=cash&stores=...`;
  - `tab === 'stock'` → `/stock`;
  - `code`/`tab` queue/preorder/kitchen → `/preorders` (или `/barista` для kitchen, если выбранный маршрут есть);
  - `tab === 'quality'`/`catalog` → `/menu` или `/analytics?tab=quality`;
  - failed docs → `/operations`;
  - default → `/analytics?preset=today&tab=overview&stores=...`.
- Все алерты в Today использовать `alertRoute`; не отправлять `stock/cash` в Analytics, если есть рабочий экран.
- Unit-тест mapping.

### 4.5. Metric switch и график
- Добавить state `metric: 'revenue'|'checks'|'cups'|'avg_check'`.
- Для `revenue` можно использовать `live.hourly`; при смене metric запрашивать `/analytics/v2/hourly?preset=today&compare=same_weekday_avg4&stores=...&metric=...` через `useApi`/`useReport`, показывать loading/error.
- В `hourlyOption` добавить:
  - `markLine` на текущем часе (из `new Date(meta.asOf)` в TZ/Moscow? лучше `nowHour = localHourOf(meta)` на сервере? добавить в `HourlyResp` поле `nowHour` или вычислять по `meta.timezone`; зафиксировать: backend `hourly` возвращает `nowHour` (0..23 в TZ точки), и использовать его);
  - единый labels/tooltips.
- Добавить в ChartFrame `csv` для Today-графика: filename `today-hourly-YYYY-MM-DD.csv`, headers `Час;Выручка ₽;Чеки;Чашки;Средний чек ₽;Сравнение`.
- Drawer часа:
  - запросить `/analytics/v2/receipts?preset=today&stores=...&hour=N` (если endpoint не поддерживает `hour` — добавить query-фильтр в `receipts.ts` и тест);
  - показать количество чеков, сумму, средний чек, список последних 10 чеков/топ-позиций, ссылку `/analytics?preset=today&tab=overview&hour=N`.

### 4.6. Cash block Today
- Использовать поля `cash.shift`:
  - openedAt/openedByName/status/durationMin;
  - `expectedCashKop`, `cashCloseKop`, `discrepancyKop` (добавить в `CashLiveResp` и backend `cashLive`/`cashShifts` уже считает expected/discrepancy);
  - если `opening_float_kop == null` — текст «остаток на начало смены не передан Эвотором, расхождение не рассчитывается»;
  - последние 3 выплаты из `cash.payouts` (добавить в `CashLiveResp` поле `payouts` уже есть; отобразить).
- Кнопка «Касса →» ведёт на `/analytics?preset=today&tab=cash&stores=...`.

### 4.7. Today tests
- `analytics2/liveToday.test.ts`:
  - `todayLabel` с разными TZ (Europe/Moscow, Europe/Kaliningrad) не зависит от TZ браузера;
  - `goalProgressText` для null/0/50%/перевыполнения;
  - `alertRoute` для cash/stock/queue/quality/failed;
  - `hourlyOption` с `nowHour` содержит markLine и мобильный interval;
  - CSV-формирование заголовков (pure helper).

---

## 5. P0-05. CashTab: полная вкладка «Касса и дисциплина»

### Файлы
- Разбить на:
  - `frontend-admin/src/analytics2/tabs/CashTab.tsx`
  - `frontend-admin/src/analytics2/cash/CashPaymentMix.tsx`
  - `frontend-admin/src/analytics2/cash/CashShifts.tsx`
  - `frontend-admin/src/analytics2/cash/CashPayouts.tsx`
  - `frontend-admin/src/analytics2/cash/CashReturns.tsx`
  - `frontend-admin/src/analytics2/cash/CashOps.tsx`
  - `frontend-admin/src/analytics2/cash/CashBackfillPanel.tsx`
- `frontend-admin/src/analytics2/types.ts`
- CSS `styles/coffee.css`/`styles/analytics.css`.

### 5.1. Summary / PaymentMix
- Использовать `cash/summary`: KPI:
  - наличные (`sales.cashKop`),
  - безнал (`sales.cardKop`),
  - прочее/СБП (`sales.otherKop`),
  - unknown (`sales.unknownKop`, процент `unknownSharePct`),
  - возвраты (`refunds.totalKop`),
  - выплаты (`cashOutcomeKop`, `payoutsCount`),
  - внесения (`cashIncomeKop`),
  - смены (`shifts.total/open/closed`).
- Добавить `paymentMixOption` (stacked bars по дням из `series`: cashSalesKop/cardSalesKop/otherSalesKop/unknownSalesKop; линии/столбцы cashIncome/cashOutcome) в `charts.ts`; `ChartFrame` с table/CSV.
- Показать `paymentMix` (методы) отдельным горизонтальным баром/легендой, не pie.

### 5.2. Subtabs
Внутри CashTab использовать `Tabs`:
- `Смены`: таблица `cash/shifts` (мобильные карточки, hideOnPhone/primary); колонки: смена/точка, открыта/закрыта, сотрудники, выручка, наличные, карта, возвраты, внесения, выплаты, закрытие, расхождение, статус. Клик → `Drawer` с `/cash/shifts/:sessionId?${q}` (detail + ops + alerts).
- `Выплаты`: фильтры category (select 1..6: Инкассация/Поставщик/Услуги/Аренда/Зарплата/Прочее), receiver search; таблица; `не указан` для null; кнопка «Уточнить» → `Drawer` с полями receiver, categoryId/categoryName, comment → `PATCH /cash/ops/:docId/note`; после успеха reload и toast. Для viewer кнопка скрыта.
- `Возвраты`: `cash/returns`, колонки дата, смена, сотрудник, сумма, baseDocId, способы оплаты (`payments`), CSV.
- `Операции`: `cash/ops`, фильтры type (`SELL/PAYBACK/CASH_INCOME/CASH_OUTCOME/OPEN_SESSION/CLOSE_SESSION`), sessionId, employeeUuid, limit/cursor; таблица/карточки; CSV.
- `Backfill`: `CashBackfillPanel` с `from`/`to` date inputs, кнопка «Загрузить историю» (owner/manager), вызов `POST /cash/backfill`, вывод `{seen, ingested, errors, runId}`; проверка диапазона ≤90 дней; для viewer disabled/скрыт.

### 5.3. Empty/error/loading
- Нет кассовых документов → `EmptyState` «Нет кассовых операций за период» + подсказка про backfill.
- Нет разбивки оплаты (`unknownSharePct>0`) → баннер.
- Ошибка API → `ErrorBox` с retry.
- `backfill` 503 → сообщение «не настроен токен Эвотор», 502 → «ошибка Evotor Cloud».

### 5.4. Tests
- Pure helper tests для фильтров/CSV/форматирования.
- Optional component tests без новых зависимостей (если Vitest+DOM не подключён — проверять pure builders).
- Ручной сценарий: смена с cash+card, возврат, выплата без получателя → заметка → отображается receiver/category; detail смены содержит операции.

---

## 6. P0-06. MenuTab: ranking, product detail, compare, matrix

### Файлы
- `frontend-admin/src/analytics2/Analytics2.tsx` → вынести `MenuTab.tsx`
- `frontend-admin/src/analytics2/components/ProductHourlySheet.tsx`
- `frontend-admin/src/analytics2/charts.ts` (ranking/matrix)
- `frontend-admin/src/analytics2/types.ts`
- backend `routes.ts`, `menuMatrix.ts`, `productHourly.ts`, tests.

### 6.1. Ranking
- Использовать `GET /products/ranking?${q}&metric=${metric}&sort=${sort}&limit=...`.
- Metric segmented: Выручка / Количество / Маржа / Доля; sort toggle; `drinkRankingOption(rows, {metric, limit: mobile?5:10, isMobile})`.
- Таблица/CSV: `Чарт` + `DataTable` (top 50), CSV headers `Позиция;Группа;Шт;Выручка ₽;Себестоимость ₽;Прибыль ₽;Маржа %;Доля %;ABC`.
- Если `marginPct==null` — «нет техкарты», не 0.

### 6.2. Matrix
- `thresholds.revenueMedian` добавить в backend `menuMatrix`:
  - считать медиану `revenue` по строкам с известной себестоимостью (или по всем? зафиксировать: **по строкам с cost**; строки без cost не участвуют в порогах);
  - тест.
- Desktop: scatter matrix (`menuMatrixOption`), tooltip quadrant; reference lines; legend/explanation.
- Mobile: 4 quadrant cards (`Звёзды/Лошадки/Загадки/Собаки`) + количество/топ-5; не рендерить scatter.
- Table/CSV: все строки с `quadrant`, `popularityPct`; строки без cost отдельным списком.

### 6.3. ProductHourlySheet
- Клик по строке/точке рейтинга/матрицы открывает `Drawer`:
  - fetch `/products/:id/hourly?${q}&metric=${metric}`;
  - график часов (reuse hourlyOption or product option) + table/CSV; `peakHours`, `idleHours` (добавить в backend);
  - compare series.
- Ошибка/пусто — ErrorBox/EmptyState.

### 6.4. Product compare
- Multi-select до 3 позиций из таблицы/рейтинга (`chosen` state, чипы с удалением).
- Fetch `/products/compare?${q}&ids=...&metric=qty|revenue`.
- Line chart (normalized or absolute switch), table/CSV; mobile height.
- Backend `productsCompare`: добавить `product` meta/`total` maybe; тесты.

### 6.5. Pareto/ABC
- Desktop: текущий Pareto, но без rotated labels; mobile: ABC cards/table.
- Table/CSV; explanation of ABC thresholds.

---

## 7. P0-07. Backend contract fixes

### 7.1. `menuMatrix.ts`
- `thresholds: { qtyMedian, marginMedian, revenueMedian }`; `revenueMedian` считать по `withCost`.
- Тест: известные 4 товара → корректные пороги/квадранты; товар без cost не попадает в пороги и `quadrant=null`.

### 7.2. `productHourly.ts`
- Добавить `idleHours`:
  - для продукта считать по тем же правилам, что `hourlyDemand`: открытые часы, value==0 или <= avg*0.5, bottom-3;
  - вынести общий helper `classifyPeakIdle(hours, openSet, metric)` в `hourly.ts` и использовать в обоих модулях;
  - тест: product с нулями в открытые часы → idleHours; закрытые часы не попадают.
- `productsCompare`: добавить `hours` с `value` и `checks/qty/revenue` при необходимости; tests.

### 7.3. `staffing.ts` / routes
- `hourlyDemand` уже содержит `cups`; `staffing` `hours` добавить `cups: h.cups`.
- `GET /analytics/v2/staffing`:
  - принять `capacity` query (Zod int 1..100), если передан — использовать override в `recommended` без записи в настройки;
  - `capacityPerHour` в ответе = override или настройка;
  - 400 на невалидный `capacity`.
- `GET/PUT /staffing/settings`:
  - добавить frontend controls (в `HourlySection` или `StoresTab`) с полями capacity/minStaff, сохранение через PUT, тост, reload;
  - viewer не видит/не может сохранить (middleware 403).
- Тесты: schedule present/absent, capacity override, minStaff, cups, warnings.

### 7.4. Ranking / live contract
- `products/ranking`: добавить `prevRevenue`, `deltaPct` (если compare задан), `sharePct` уже есть; `rowsWithoutCost`; тест.
- Зафиксировать `live.stock` как **канонический текущий shape** (`StockSummaryResp`: `stockValueKop, lowCount, negativeCount, expiringCount, writeoffFailed24h, lowItems, negativeItems, expiring`); обновить `PLAN`/`RESEARCH`/`types.ts`/тесты, чтобы не было двух контрактов.
- `live` добавить `nowHour` (для Today-маркера) и `cash.shift.expectedCashKop/discrepancyKop`/`cash.payouts` (если ещё нет) — проверить `cashLive`/`CashLiveResp`; тест.
- `cashSummary` добавить `shiftCount`/`openShiftCount` (см. P0-01); сохранить `shifts`.
- `cashAlerts` коды и CSV/backfill см. P0-03.

### 7.5. `staffing.capacity` query + tests
- `routes.ts` `/staffing` parse `capacity` and pass to `staffing(db, ctx, capacity)`; update `staffing` signature.
- `staffing.ts` `recommended` использует override.
- Test: settings capacity=10 vs query capacity=20 gives different recommended.

---

## 8. P0-08 / P1-08. Обязательные тесты

### Backend
Создать/дополнить:
- `cash-parser.test.ts` (уже есть; добавить missing_id/negative/NaN, scale auto);
- `cash-ingest.test.ts`:
  - повторный ingest не дублирует operations/payments;
  - out-of-order OPEN/SELL/CLOSE не затирает opened_at;
  - missing_session warning;
  - employee snapshot;
  - `sales_receipts`/`loyalty_ops` не меняются.
- `cash-backfill.test.ts`: pagination cursor, повторный backfill, errors, actor, range;
- `cash-api.test.ts`: roles, period shifts, filters, CSV, shift detail ops, alerts, notes/audit, backfill 503/limit;
- `analytics-v2-hourly.test.ts`: open/closed hours, peak/idle, compare same weekday, coverage, metric switching, multiple stores;
- `analytics-v2-live.test.ts`: today only, same-time compare, goal, cash/stock/queue null-safe;
- `analytics-v2-menu-matrix.test.ts`: revenueMedian, quadrants, no-cost;
- `analytics-v2-product-hourly.test.ts`: product hours, PAYBACK negative, idle/peak, compare;
- `analytics-v2-staffing.test.ts`: schedule present/absent, capacity override, minStaff, cups;
- update `analytics-v2-api.test.ts` for new fields.

### Frontend-admin (Vitest pure)
- `analytics2/charts/hourly.test.ts` (mobile/desktop interval, peak/idle colors, compare, nowHour markLine, no rotate);
- `heatmap.test.ts` (compact/desktop visualMap/labels);
- `ranking.test.ts` (top-5 mobile, horizontal labels, metric sort);
- `matrix.test.ts` (quadrant mapping, no-cost, mobile cards helper);
- `legacyRoute.test.ts` (redirect/query/tab aliases);
- `liveToday.test.ts` (todayLabel TZ, goal text, alertRoute, deep-link builder, CSV headers);
- `cashHelpers.test.ts` (category names, CSV escaping, note payload).
- существующие тесты не ломать.

---

## 9. P1-01. FilterBar mobile: toggle, chips, sheet

### Файл
- `frontend-admin/src/analytics2/FilterBar.tsx`
- CSS `styles/coffee.css`/`styles/analytics.css`
- tests pure helper `filtersSummary`.

### Изменения
- Состояние `open` (mobile):
  - кнопка `Фильтры` с `aria-expanded={open}`, `aria-controls="an2-filter-fields"`, min-height 44px;
  - на desktop `.an2-filterbar__fields` всегда видно; на mobile скрыто до toggle; при open — grid 1 колонка (`.is-open`).
- Активные чипы под/рядом: `Период: Сегодня`, `Сравнение: ...`, `Точка: ...` с кнопкой сброса `×`; чип min-height 36/44 touch; `Все точки` chip.
- Сохранить `Сохранить представление`, `Мои представления`, `Удалить`, `Ссылка`.
- URL share: `#/analytics?${filtersToQuery(value, { tab })}` — передавать текущую вкладку, если она есть; либо `FilterBar` получает `tab` prop.
- `filtersToQuery` в `types.ts`: поддержать `extra` (уже есть) для `tab/metric/day/hour/sort`; `filtersFromSearch` не должен терять tab (tab читается отдельно в Analytics2).
- Mobile CSS: `.an2-filters` заменён/дополнен `.an2-filterbar`, `.an2-filterbar__mobile-toggle`, `.an2-filterbar__fields`, `.an2-filter-chips`; кнопки min-height 44; no horizontal page overflow.

### Тесты
- `filtersSummary` pure: активные фильтры и query; `legacyRoute` share URL.
- Manual 360/390 check.

---

## 10. P1-02/03/04. ChartFrame, EChart, BottomSheet, ChartLegendChips, доступность

### 10.1. ChartFrame
Расширить `ChartFrame` до контракта WP3:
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
- `ariaLabel` прокидывается в `EChart` (или wrapper `role="img" aria-label`); `ariaLabel` обязателен.
- loading → `Skeleton`, error → `ErrorBox`, empty → `EmptyState`; table fallback message; CSV через `downloadCsv`.
- `height` через `size`/breakpoint: sm 200/220, md 240/280, lg 280/340.
- `table`/`csv` лениво, только после переключения; не монтировать таблицу до `tableMode`.
- `onExpand` открывает Drawer/fullscreen (если передан).
- toolbar buttons `aria-label`, min-height 44 mobile.

### 10.2. EChart
- `ariaLabel` required; `option.aria.enabled = true` (AriaComponent уже зарегистрирован).
- `onPointClick` handler cleanup: сохранять handler и `off('click')` в cleanup.
- `height` передаётся из ChartFrame; no fixed margins in options; `confine` tooltip.

### 10.3. BottomSheet / ChartLegendChips
- Добавить `BottomSheet` в `ui/kit.tsx` (або отдельный `ui/BottomSheet.tsx`): backdrop, panel bottom, `role="dialog" aria-modal="true"`, Escape/backdrop close, focus close button, max-height 85dvh, safe-area padding; на desktop centered/width 720.
- Использовать в Today HourDetail и Analytics hour/day/product detail (вместо/в дополнение к правому Drawer на мобильном; `Drawer` остаётся для форм/больших таблиц).
- `ChartLegendChips`: props `{items:{key,label,color,active}[], onToggle}`; min 44px; `aria-pressed`; used for compare/series chart; ECharts legend можно скрыть/упростить.

### 10.4. CSS/accessibility
- `prefers-reduced-motion: reduce` для `.chart-card *`, `.chart-bottom-sheet *`, `.chart-card__actions .btn`.
- touch targets: `.chart-card__actions .btn` min-height 44 on `<600px`; `.an2-tabs button` min-height 44; `.chart-legend-chip` min-height 44.
- `aria-label` на всех `EChart` (Pulse, Margin, Guests, Today, Hourly, Staffing, Matrix, Ranking).
- table/CSV:
  - Overview revenue chart → ChartFrame + table/CSV;
  - heatmap → ChartFrame + table/CSV;
  - MarginTab/GuestsTab → ChartFrame + table/CSV;
  - Menu ranking/matrix → ChartFrame + table/CSV;
  - Today hourly → ChartFrame + CSV;
  - Staffing → ChartFrame + table/CSV.
- Remove fixed `height={...}` raw EChart cards where possible; use ChartFrame sizing.

---

## 11. P1-05. Analytics tabs: Stores, Stock/Cost, Guests

### 11.1. Stores и смены
- Переименовать tab label `Точки и смены`.
- `StoresTab`: существующая таблица + ChartFrame ranking по выручке/среднему чеку (hBarOption/vertical bars), ссылки на store filter; подключить `/staffing?${q}`: таблица/график scheduled/recommended by store if scheduleAvailable; если нет — подпись.
- На мобильном hideOnPhone/карточки.

### 11.2. Stock и себестоимость
- Backend `stockSummary` расширить totals:
  - `costCoveragePct`, `grossProfitKop`, `revenuePricedKop` или передавать margin totals в `/stock/summary` (использовать `margin(db,ctx)` внутри `stockSummary.ts`; не дублировать SQL);
  - `writeoffKop` (сумма `stock_movements` списаний за период, если таблица есть), `purchasesDebtKop` (если есть `suppliers`/`purchases`).
  - null-safe: если таблиц нет — поля null/0 с `note`.
- `StockTab`: KPI stock value/дефицит/отрицательные/истекающие/списания/долг; блок «Себестоимость и маржа» (gross profit/margin/coverage) + ссылки `/stock`, `/purchases`, `/cost`; ChartFrame по категориям/дням если данные есть; иначе EmptyState.
- Тесты backend `stockSummary` (таблицы есть/нет, cost coverage).

### 11.3. Guests
- Для P1 сохранить RFM/сегменты/визиты; обернуть графики в ChartFrame с table/CSV; responsive hBar.
- Для P2 (после P1): backend `analyticsV2/customers.ts` добавить коогорты:
  - `cohorts`: месяц первого визита → retention по месяцам (месяц 0..12), new/returning, revenue;
  - `endpoint GET /analytics/v2/cohorts?stores&preset`; UI `GuestsTab` таблица/heatmap.
  - Если данных мало/нет карт — пустое состояние; не выдавать ложные проценты.

---

## 12. P1-06. Удаление старых endpoints и SimpleChart

### Backend
- После проверки `rg '/analytics/(series|by-store|overview|heatmap)'`:
  - удалить обработчики из `backend/src/modules/admin/analytics.ts` и `studio.ts` (секции `/analytics/series|by-store|overview|heatmap`), обновить/удалить `analytics-period-alignment.test.ts` и contract tests, которые их перечисляют;
  - если нужен переходный период — оставить **deprecated** роуты только с комментарием и отдельным `deprecated` тестом; лучше удалить, т.к. frontend callers удалены.
  - `frontend-admin/src/lib/analyticsQuery.ts` удалить; `analyticsQuery.test.ts` удалить/обновить, если `analyticsPath` больше не нужен.
- Backend `Today`/`Compare` больше не вызывают старые endpoints; `rg` должен быть пуст.

### Frontend
- Удалить `frontend-admin/src/components/SimpleChart.tsx`, если `rg SimpleBarChart` пуст (сейчас импорт только в самом файле).
- Проверить `Help.tsx` и `TITLES` на отсутствие старых ссылок; если ссылок нет — добавить короткий раздел о новых вкладках/ссылках (опционально, но план WP4 просит Help).

---

## 13. P2-01. Рефакторинг структуры файлов (после P0/P1)

Разложить по карте WP10, не меняя контракты:
- `frontend-admin/src/analytics2/charts/{theme.ts,responsive.ts,options/hourly.ts,options/days.ts,options/heatmap.ts,options/ranking.ts,options/matrix.ts,options/mix.ts,options/staffing.ts}`;
- `frontend-admin/src/analytics2/components/{PeakIdleStrip.tsx,ChartLegendChips.tsx,ChartDataTable.tsx,HourDetailSheet.tsx,ProductHourlySheet.tsx}`;
- `frontend-admin/src/analytics2/tabs/{OverviewTab.tsx,MenuTab.tsx,GuestsTab.tsx,StoresTab.tsx,CashTab.tsx,StockTab.tsx,QualityTab.tsx}`;
- `frontend-admin/src/analytics2/cash/{CashShiftTable.tsx,CashPayouts.tsx,CashReturns.tsx,CashOps.tsx,CashBackfillPanel.tsx}`;
- `frontend-admin/src/pages/today/{TodayHeader.tsx,TodayKpis.tsx,TodayHourlyChart.tsx,TodayAttention.tsx,TodayCash.tsx,TodayColumns.tsx}`;
- `frontend-admin/src/styles/analytics.css` (импорт в `main.tsx` после `coffee.css`), при желании оставить coffee.css только для старых стилей.
- `Analytics2.tsx`/`Today.tsx` оставить только композиционными.
- Удалить старые `charts.ts` экспорты/дублирование после переноса; обновить импорты.

Критерий: поведение и тесты не меняются, но соответствие WP10 и поддерживаемость.

---

## 14. P2-02. Глубина данных (после P0/P1)

- **Guests cohorts/retention**:
  - backend `GET /analytics/v2/cohorts` (по `sales_receipts.card_id`/`sales_lines`): когорта по первому посещению, retention по месяцам, revenue per cohort; пустое состояние при отсутствии карт.
  - UI `GuestsTab`: heatmap/таблица когорт, CSV.
- **Stock depth**:
  - оборачиваемость/дни запаса (`stock_movements`/продажи), списания по причинам/суммам, сроки годности, долг поставщикам (`purchases`/`suppliers`), закупки; backend `stockSummary` + endpoints; UI StockTab.
- **Shifts/labor**:
  - если `staff_schedule_days` + sales → продуктивность по сотрудникам/сменам (часы, выручка/час, если payroll недоступен — не выдумывать labor cost; показывать «нет данных о ФОТ»).
- **Data quality**:
  - `costCoveragePct`, `receiptsWithoutLines`, `cardShare`, `stock norms coverage` — уже есть частично; добавить в QualityTab ссылки/бэкфилл.

---

## 15. Проверка, приёмка, выкладка

### Команды после каждого WP
```bash
cd /Users/dmitrijsuvalov/Downloads/sixth-cup
npm run typecheck -w backend
npm test -w backend
npm run typecheck -w frontend-admin
npm test -w frontend-admin
npm run build
```

### Ручная матрица
- 360×800, 390×844, 768×1024, 1024×768, 1440×900;
- Today: KPI + цель, график по часам с метрикой/сравнением, drawer часа, failed docs drawer, cash block expected/discrepancy, ссылки алертов;
- Analytics: FilterBar toggle/chips на телефоне, все вкладки, CashTab subtabs/CSV/backfill/note, Menu ranking/matrix/product detail/compare, Overview ChartFrame table/CSV, Stores/Shifts, Stock/Cost;
- нет `document.documentElement.scrollWidth > innerWidth`;
- консоль без ошибок ECharts/React; ECharts resize при повороте.

### Definition of Done (дополнительно к исходному)
1. P0-01…P0-08 закрыты тестами и ручной проверкой.
2. Все графики — через ChartFrame с aria/table/CSV; нет raw EChart Card без aria (кроме допустимых micro-charts, если явно указано).
3. CashTab содержит payment mix, series, смены + detail, выплаты с фильтрами и заметкой, возвраты, журнал, CSV, backfill.
4. Today соответствует исследованию 5.1–5.6 + 11.4 + 12.3.
5. `rg '/analytics/(series|by-store|overview|heatmap)' frontend-admin backend/src` пуст (или только явно deprecated с отдельным тестом).
6. Все тесты WP7 существуют и зелёные.
7. Ручной визуальный чек-лист пройден; скриншоты/отчёт сохранены.
8. Backend с миграцией 110 и API выкладывается первым, затем `frontend-admin`; старые APK/PWA не затронуты.

### Риски/откат
- Миграция 110 уже аддитивная; новые изменения cash API additive; откат frontend — вернуть route `/analytics` на предыдущую сборку до удаления старых endpoint-ов.
- Не менять `total_kop`/`cash_kop` знак без миграции существующих данных; при смене контракта — только через версионированный API.
- Backfill истории выполнять после выкладки backend, диапазон ≤ 90 дней; перед массовыми операциями — бэкап БД.

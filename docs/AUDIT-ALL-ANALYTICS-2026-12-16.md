# Полный аудит аналитики 6.7 (backend + админка)

Дата: 2026-12-16
Статус: аудит завершён, production-код не менялся. План исправлений: `PLAN-FIX-ALL-ANALYTICS-2026-12-16.md`.

## 1. Ответ на вопрос «уже всё исправил?»

Нет. В предыдущем исправлении был закрыт только ingestion продаж для вкладки «Сегодня»: `body.positions/body.payments/result_sum`, `POS_OPEN_SESSION`, `CORRECTION`, `REFUND`, snake_case-поля и `includeSales` в backfill. Полный аудит аналитики показал, что в самой аналитике остаются отдельные ошибки контрактов, фильтров, расчётов и UI. Ниже — полный список, он не исправлялся в этом заходе.

## 2. Что проверялось

- Backend:
  - `backend/src/modules/admin/analyticsV2/*`: `reports.ts`, `hourly.ts`, `cash.ts`, `live.ts`, `margin.ts`, `customers.ts`, `receipts.ts`, `alerts.ts`, `menuMatrix.ts`, `productHourly.ts`, `stockSummary.ts`, `views.ts`, `routes.ts`, `time.ts`, `query.ts`, `ingest.ts`, `backfill.ts`;
  - `backend/src/modules/admin/analytics.ts` (legacy endpoints);
  - связанные `costTechCards.ts`, `evotor` ingestion/cash.
- Frontend:
  - `frontend-admin/src/pages/Today.tsx`;
  - `frontend-admin/src/analytics2/Analytics2.tsx`, `FilterBar.tsx`, `types.ts`, `tabs/CashTab.tsx`, `ReceiptsPanel.tsx`, `charts.ts`;
  - helpers `pages/todayHelpers.ts`.
- Проверялись: фильтры периода/точек, сравнения, метрики, суммы, разрезы, пагинация, CSV, живые сигналы, пустые состояния, контракты API ↔ UI, multi-store, timezone/day-start-hour, производительность запросов.

## 3. Находки

### P0 — ломает экран или искажает ключевые цифры

| ID | Где | Проблема | Доказательство / эффект |
|---|---|---|---|
| A-01 | `stockSummary.ts` + `routes.ts` + `Analytics2.tsx:StockTab` | Контракт `/analytics/v2/stock/summary` не совпадает с UI. Backend возвращает `{ totals: { stockValueKop, lowCount, negativeCount, expiringCount, writeoffFailed }, lowItems, negativeItems, expiring }`. Frontend `StockTab` читает `d.stockValueKop`, `d.lowCount`, `d.negativeCount`, `d.expiringCount`, `d.writeoffFailed24h`, `d.lowItems`, `d.margin` с верхнего уровня. | При непустом ответе `d.lowItems === undefined`; `DataTable rows={d.lowItems}` читает `rows.length` и падает. KPI склада показывают пустые/неверные значения. Блок «Себестоимость и маржа» не отображается, потому что `margin` backend не отдаёт. Фолбэк в `routes.ts` использует плоские ключи только когда `stockSummary()` вернул `null` — то есть маскирует ошибку только при сбое. |
| A-02 | `cash.ts:cashAlerts` | SQL-запрос сверки `CLOSE_SESSION.revenue` с `sales_receipts` содержит два `WHERE`: `FROM cash_shifts cs WHERE ... ${storeClause} WHERE ABS(...) > 1`. | `safeAll` молча ловит SQL-ошибку и возвращает `[]`. Сигнал `revenue_mismatch` не появляется никогда. |
| A-03 | `reports.ts:stores` | `stores()` не применяет `storeClause(ctx)`. | При выбранной точке `GET /analytics/v2/stores?stores=S1` возвращает продажи всех точек. Вкладка «Точки» и список точек в фильтре не соответствуют фильтру. |
| A-04 | `Analytics2.tsx:StockTab` + `stockSummary.ts` | `writeoffFailed` считается без фильтра по точке (`disputes` без `ctx.stores`), а `expiringCount = expiring.length` после `LIMIT 20`. | Число ошибок списания на точке включает чужие точки; `expiringCount` врёт при >20 партиях. |

### P1 — неверные расчёты, фильтры или потерянные данные

| ID | Где | Проблема | Доказательство / эффект |
|---|---|---|---|
| A-05 | `routes.ts:products/ranking` + `reports.ts:products` | Рейтинг сортируется после `limit`: `products(db,{...ctx,limit})` сначала берёт top-N по выручке, а затем route сортирует эти N по `qty/margin/share`. | При выборе «Количество»/«Маржа»/«Доля» в топ не попадают товары с низкой выручкой, но высокой штучностью/маржой. На мобильном `limit=30` теряет ещё больше позиций. Сортировка должна происходить по всем строкам, лимит — после неё. |
| A-06 | `cash.ts:cashPayouts` | Фильтр `categoryId`/`receiver` применяется после `cashOps(..., limit)`. | `LIMIT 100` сначала обрезает список, потом фильтруется; выплаты с нужным получателем/категорией могут не попасть в результат. CSV/UI показывают неполный список. |
| A-07 | `cash.ts:cashOps` + `routes.ts:cash/ops` + `CashTab.tsx` | Реальный лимит API — `Math.min(200, ...)`, а UI делает CSV `limit=5000`; курсор `next` возвращается API, но UI его не использует. | CSV операций содержит максимум 200 строк, а вкладка «Операции» — только первые 100; обещают «все документы за период». |
| A-08 | `Analytics2.tsx:HourlySection` | При метрике `avg_check` таблица часов показывает `r.revenueKop`, а не `r.avgCheckKop`. | В таблице «Средний чек» фактически отображается общая выручка за час. |
| A-09 | `hourly.ts:openHoursFor`, `scheduleByHour`, `staffing.ts` | Для нескольких точек: `openHoursFor` возвращает все 24 часа как `unknown`, `scheduleByHour` не фильтрует `sd.store_uuid` (после миграции 126) и не учитывает `staff_store_links`; при одной точке фильтр по `sm.store_uuid` может игнорировать связь сотрудника с точкой. | Пики/простои и `recommendedByHour` считаются по сумме всех точек/дней без корректной нормы. График «Загрузка и рекомендация» в multi-store вводит в заблуждение. |
| A-10 | `routes.ts:cash/shifts/:sessionId` | Фильтр алертов смены: `a.sessionId === sessionId || a.docId != null`. | В детали смены попадают все алерты с любым `docId` (выплаты других смен/дней), а не только алерты этой смены. |
| A-11 | `cash.ts:cashAlerts` | Проверки `payout_no_receiver` и `payout_no_category` смотрят только сырые `cash_operations.receiver/category_*`, не учитывая `cash_manual_notes`. | После заполнения получателя/категории во вкладке «Выплаты» сигнал «Выплата без получателя/категории» остаётся. `payoutsByCategory` в `cashTotals` тоже не учитывает ручные пометки. |
| A-12 | `customers.ts:rfmSegment` | В `rfmSegment` передаётся глобальный средний чек `sellNoCard.rev / sellNoCard.n`, хотя в строке уже есть чек клиента `checks = revenue / visits`. Условие `revenue > avgCheck * 3` сравнивает суммарную выручку клиента с чужим средним чеком. | Сегмент «Крупные чеки» определяется неверно; карта клиента может попасть в него или не попасть по случайной причине. |
| A-13 | `reports.ts:quality` | `sourceDocs` считает только `type IN ('SELL','PAYBACK')`, а `sales_receipts` после исправления ingestion содержит `CORRECTION` с effective-типом `SELL/PAYBACK`. | Покрытие может быть >100%, `missingReceipts` не отражает реальные пропуски; алерт качества данных искажается. |
| A-14 | `productHourly.ts:productRows` | Ключ товара из `products()` может быть `COALESCE(CAST(product_id AS TEXT), name_snapshot, evotor_product_uuid)`. `productRows` ищет только по `CAST(sl.product_id AS TEXT)=? OR sl.evotor_product_uuid=?`. | Для строк без `product_id`, где ключом стал `name_snapshot`, страница «по часам» возвращает пустые часы/нули. |
| A-15 | `margin.ts:margin` | `cardUnitCosts()` берёт все техкарты глобально, без контекста выбранной точки. | При разных техкартах/себестоимости по точкам маржа выбранной точки может считаться по чужой себестоимости. |
| A-16 | `live.ts:healthSummary` | `failedDocs`, `outboxPending`, `stores` считаются глобально, без `ctx.stores`. | На «Сегодня» с выбранной точкой показываются ошибки/очередь всех точек. |
| A-17 | `live.ts:cashLive` + `Today.tsx` | `cashLive` возвращает только одну активную смену (`shifts.find(...)`). | При «Все точки» или нескольких открытых сменах «Касса сейчас» показывает одну случайную/последнюю смену, скрывая остальные; KPI суммируют все точки. |
| A-18 | `Analytics2.tsx:FilterBar` + `time.ts` | `same_weekday_avg4` разрешён для `custom` с произвольным диапазоном, но backend строит compare только если `range.days === 1`. | Для custom-диапазона >1 дня UI показывает выбранное сравнение, backend молча возвращает `compare=none`; график/подписи врут. |
| A-19 | `Analytics2.tsx:Analytics2` | Список точек для фильтра берётся из `/analytics/v2/stores` за выбранный период. | Точка без продаж за период не появляется в выпадающем списке, выбрать её нельзя. Плюс сам `/stores` игнорирует фильтр (A-03). |

### P2 — заметные UX/логические дефекты

| ID | Где | Проблема | Эффект |
|---|---|---|---|
| A-20 | `CashTab.tsx:runBackfill` | Даты по умолчанию строятся через `new Date().toISOString()` (UTC), а не в таймзоне точки; при нескольких выбранных точках молча берётся первая; нет проверки `from <= to`. | Ночью около полуночи период может сдвинуться на день; backfill уйдёт не в ту точку. |
| A-21 | `CashTab.tsx:ops` | API возвращает `next`, но UI рисует только `ops.data.rows` без кнопки/загрузки следующей страницы. | Пользователь видит только первые 100 операций, думая что это все. |
| A-22 | `cash.ts:cashOps` | Курсор сортирует по `occurred_at, doc_id` без `store_uuid`. | При одинаковых времени/идентификаторе между точками возможны пропуски/дубли на границе страницы. |
| A-23 | `Today.tsx` | `openAnalytics('overview', 'hour=...')` передаёт `hour` в URL, но `Analytics2`/`FilterBar` не читают `hour`. | Кнопка «Открыть в аналитике» из детали часа открывает общий обзор без выбранного часа. |
| A-24 | `live.ts` | `buildAlerts` даёт `refund_share`, а `cashAlerts` даёт `returns_high` по одному и тому же условию (`>=5%` возвратов). | В «Сегодня» два почти одинаковых сигнала о возвратах. |
| A-25 | `live.ts` | `queue.avgWaitMin` всегда `null`; поле отдаётся, но не рассчитывается. | Мёртвое поле / неполная метрика ожидания. |
| A-26 | `reports.ts:products` / `menuMatrix.ts` | `products(limit)` и `margin(limit)` обрезают списки до 500, а `menuMatrix` строит матрицу/медианы по обрезанным данным. | При большом меню пороги и квадранты считаются не по всем позициям. |
| A-27 | `stockSummary.ts` | `stockItems` — общий список, `LEFT JOIN stock_batches ... AND store_uuid` при выбранной точке может дать `qty=0` для позиций без партий этой точки; `lowCount`/`negativeCount` считаются по всем активным позициям. | Ложный дефицит/отрицательные остатки в multi-store. |
| A-28 | `CashTab.tsx` / `routes.ts` | `cash/shifts/:sessionId` не проверяет, что смена относится к выбранной точке/периоду (`cashShifts(...rows.find)`); доступ по id возможен вне контекста. | Можно открыть карточку смены, не входящую в текущий фильтр; меньше контроля данных. |
| A-29 | `cash.ts:cashAlerts` / `cashSummary` | `cashTotals.payoutsByCategory` и алерты не учитывают `cash_manual_notes` (см. A-11). | Ручная классификация выплат не влияет на сводку и алерты. |
| A-30 | `quality` / `meta()` | `meta(ctx)` вызывает `quality()` (тяжёлые запросы по `sales_receipts`, `evotor_docs`, `sales_lines`, `loyalty_ops`) почти для каждого эндпоинта аналитики, включая `timeseries`, `heatmap`, `hourly`. | Лишняя нагрузка на БД и latency; при больших данных каждый график платит за coverage. |
| A-31 | `analytics.ts` (legacy `/analytics/series`, `/analytics/by-store`) | Legacy-эндпоинты считают `sellDocs` по `evotor_docs.received_at` без учёта `status`, а `loyalty_ops` по `created_at`, не совпадая с v2. | Старые ссылки/интеграции получают другие цифры, чем новая аналитика. |
| A-32 | `Analytics2.tsx:Pulse` / `MenuTab` | Некоторые CSV/таблицы используют разные наборы колонок и не используют `meta.definitions`; определения метрик видны не на всех экранах. | Пользователь может сравнивать цифры с разной семантикой. |

## 4. Что уже работает

- `Today` ingestion после последнего исправления: v1/v2 формы `SELL/PAYBACK/CORRECTION`, `POS_OPEN_SESSION`, `body.positions/payments/result_sum`, `REFUND`, snake_case-поля, backfill `includeSales`.
- Основные KPI `summary` считаются из `sales_receipts` в копейках; сравнения периодов и гранулярность покрыты тестами.
- `sales_receipts`/`sales_lines` идемпотентны по `(store_uuid, doc_id)`, есть тесты ingestion.
- `cash` API базово покрывает смены, выплаты, возвраты, операции, ручные пометки; `cash/shifts` считает ожидаемый остаток и расхождения.
- Есть `analytics-v2-*` тесты; общий backend suite зелёный (проверено в предыдущем прогоне: 219 файлов / 1551 тест).
- `Today` и `Analytics2` имеют responsive-разметку, CSV-выгрузки, empty/error states.

## 5. Итог

Аналитика не «сломана целиком», но есть:
- один контрактный дефект, ломающий вкладку «Склад» и карточку склада на «Сегодня» (A-01);
- один никогда не срабатывающий SQL-алерт (A-02);
- несколько фильтров, которые не фильтруют (A-03, A-06, A-09, A-16, A-18);
- несколько метрик/рейтингов, считающихся не по тем данным (A-05, A-08, A-12, A-13, A-15);
- потери данных в пагинации/CSV/детализации (A-07, A-10, A-14, A-21).

План исправлений — отдельным документом `PLAN-FIX-ALL-ANALYTICS-2026-12-16.md`.

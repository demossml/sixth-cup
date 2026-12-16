# План исправления всех найденных ошибок аналитики 6.7

Дата: 2026-12-16
Основание: `AUDIT-ALL-ANALYTICS-2026-12-16.md`.
Статус: план; production-код не менялся.

## 1. Принципы

1. Сначала контракт API ↔ UI и расчётные инварианты, потом косметика.
2. Один источник истины для метрик: `sales_receipts` / `sales_lines` (продажи), `cash_*` (касса), `loyalty_ops` (лояльность), `stock_*` + техкарты (склад/маржа).
3. Любой фильтр `stores`, `period`, `compare`, `grain` обязан применяться на backend и проверяться тестом с двумя точками.
4. Все денежные суммы в копейках, все даты — по timezone точки и `dayStartHour`.
5. `meta()/quality()` не должен выполняться на каждом эндпоинте без необходимости.
6. Каждое исправление закрывается тестом-регрессией (backend unit/integration, frontend/component) и ручным сценарием.

## 2. Этап 0. Контракты и тестовая база (перед изменениями)

- Зафиксировать контракты ответов:
  - `GET /analytics/v2/stock/summary`: плоский объект `{stockValueKop, lowCount, negativeCount, expiringCount, writeoffFailed24h, lowItems, negativeItems, expiring, margin?}` ИЛИ строго вложенный `totals`; выбрать один и обновить `frontend-admin/src/analytics2/types.ts` + `StockTab` + `Today`. Рекомендуется плоский формат, совпадающий с текущим UI и fallback в `routes.ts`.
  - `GET /analytics/v2/stores`: всегда возвращает все активные точки (или все точки из справочника), отдельно `stats` только для точек с продажами? Не смешивать список фильтра и отчёт.
- Добавить контрактные тесты:
  - `stock/summary` с непустыми складскими данными и с пустым складом;
  - `stores` с двумя точками и `stores=S1`;
  - `products/ranking` при `metric=qty/margin/share` с `limit`;
  - `cash/payouts` с фильтром и более чем 100 строками;
  - `cash/alerts` с расхождением CLOSE_SESSION и sales_receipts;
  - `hourly/staffing` с двумя точками и табелем разных точек.
- Зафиксировать baseline: полный backend/frontend suite, скриншоты текущих вкладок «Сегодня», «Аналитика», «Склад», «Касса».

## 3. Этап 1. P0 — склад и касса

### A-01 / A-04. Контракт склада и падение вкладки «Склад»
Файлы:
- `backend/src/modules/admin/analyticsV2/stockSummary.ts`
- `backend/src/modules/admin/analyticsV2/routes.ts`
- `frontend-admin/src/analytics2/Analytics2.tsx` (`StockTab`)
- `frontend-admin/src/analytics2/types.ts`
- `frontend-admin/src/pages/Today.tsx` (карточка склада)

Действия:
1. В `stockSummary()` вернуть единый плоский контракт:
   - `stockValueKop`, `lowCount`, `negativeCount`, `expiringCount`, `writeoffFailed24h`, `lowItems`, `negativeItems`, `expiring`.
   - `writeoffFailed` запрос дополнительно фильтровать по `store_uuid` из `ctx.stores`.
   - `expiringCount` считать отдельным `COUNT(*)`, а не `expiring.length` после `LIMIT 20`; `expiring` оставить как preview-список.
2. Убрать расхождение `lowCount/negativeItems` для multi-store:
   - считать только позиции, у которых есть партии/остатки в выбранной точке, либо явно описать контракт `stock_items` как глобальный справочник.
   - Для выбранной точки: `qty = SUM(b.qty_left)` только по её партиям; позиции без партий не считать отрицательными/дефицитными, если они не участвуют в точке.
3. Добавить в `/stock/summary` блок `margin`:
   - переиспользовать `margin(db, ctx)` и вернуть `revenuePricedKop`, `grossProfitKop`, `marginPct`, `costCoveragePct`.
   - Либо явно удалить ожидание `margin` из `StockTab`, если он не нужен, но лучше связать со складом/маржой.
4. Обновить `StockTab` на строгий тип; не читать `undefined`-поля; при пустом складе показывать корректные нули и empty state.
5. Обновить `Today.tsx`: `d.stock` использует тот же плоский контракт; убрать `writeoffFailed24h` mismatch.
6. Тесты:
   - backend: два товара/партии, одна точка, проверка всех полей; пустой склад; >20 истекающих партий; две точки;
   - frontend: рендер `StockTab` с реальным ответом API-формы; `Today` с `stock` без падения.

Критерий готовности: вкладка «Склад» и карточка склада на «Сегодня» не падают, KPI и списки совпадают с backend, тест на контракт зелёный.

### A-02. Никогда не срабатывающий SQL-алерт `revenue_mismatch`
Файл: `backend/src/modules/admin/analyticsV2/cash.ts` (`cashAlerts`).

Действия:
1. Исправить SQL: один `WHERE`:
   `WHERE cs.revenue_kop IS NOT NULL AND cs.closed_at>=? AND cs.closed_at<? ${storeClause...} AND ABS(...) > 1 LIMIT 10`.
2. Убрать беззвучное проглатывание SQL-ошибок в этом конкретном запросе или логировать `safeAll` ошибку в `logBuffer`/audit (для миграции диагностики).
3. Учесть `CORRECTION`/effective-типы в `sales_receipts` при сверке (сейчас `sales_receipts` уже хранит effective `SELL/PAYBACK`).
4. Тест: создать `cash_shift` с `revenue_kop` и `sales_receipts` с расхождением > 1 копейки; ожидается `revenue_mismatch` в `/cash/alerts`; при совпадении — нет.

### A-06 / A-07 / A-10 / A-11 / A-21 / A-22. Пагинация, фильтры и алерты кассы
Файлы:
- `cash.ts` (`cashOps`, `cashPayouts`, `cashAlerts`, `cashTotals`)
- `routes.ts` (`cash/ops`, `cash/payouts`, `cash/shifts/:sessionId`)
- `frontend-admin/src/analytics2/tabs/CashTab.tsx`

Действия:
1. `cashPayouts`: вынести фильтры `categoryId`/`receiver` в SQL `WHERE` до `LIMIT`; поддержать `cursor`/`next`; для ручных пометок использовать `cash_manual_notes` через `COALESCE` уже на этапе фильтра/группировки.
2. `cashOps`:
   - увеличить/снять жёсткий лимит 200 для CSV через отдельный `limit`/`export` (или подтверждённый предел с явной ошибкой);
   - курсор включить `store_uuid` в ORDER BY/tie-breaker и в `next`;
   - отдавать `next` во всех фильтрах.
3. `CashTab`:
   - использовать `next` (кнопка «Загрузить ещё»);
   - CSV операций либо реально отдаёт все строки (через итерацию cursor), либо явно пишет лимит 200;
   - `ops` список не обещает «все» при 100 строках.
4. `cash/shifts/:sessionId`: фильтровать алерты только по `sessionId` этой смены и/или `docId`, принадлежащему смене; не включать любой `docId`.
5. `cashAlerts` и `cashTotals.payoutsByCategory`: учитывать `cash_manual_notes` для `receiver`, `category_id/name`; после ручной пометки `payout_no_receiver`/`payout_no_category` исчезает.
6. Тесты:
   - 150+ выплат, фильтр по получателю/категории находит записи за пределами первых 100;
   - cursor по двум точкам без потерь/дублей;
   - CSV операций покрывает >200;
   - detail смены не показывает алерты другой смены;
   - после `PATCH note` алерт исчезает, `payoutsByCategory` меняется.

## 4. Этап 2. P1 — фильтры и метрики

### A-03 / A-19. Фильтр точек и список точек в фильтре
Файлы:
- `backend/src/modules/admin/analyticsV2/reports.ts` (`stores`)
- `frontend-admin/src/analytics2/Analytics2.tsx`
- `frontend-admin/src/analytics2/FilterBar.tsx`
- `frontend-admin/src/api/useStores.ts` (или отдельный endpoint)

Действия:
1. В `stores()` применить `storeClause(ctx)` к `sales_receipts` (и к `stores`-списку, если он формируется из продаж).
2. Разделить:
   - список точек для фильтра: справочник `useSyncStores()` / `/sync/stores` (все точки, включая без продаж);
   - отчёт `stores` по продажам за период.
3. Проверить, что при выборе `stores=S1` вкладка «Точки» показывает только S1, а «Все точки» — все.
4. Тест: две точки, продажи в S1; `stores=S1` возвращает 1 строку; filter dropdown содержит обе точки даже при нулевых продажах.

### A-05. Рейтинг товаров: сортировка после лимита
Файлы:
- `backend/src/modules/admin/analyticsV2/routes.ts` (`products/ranking`)
- `reports.ts` (`products`)
- `frontend-admin/src/analytics2/Analytics2.tsx` (`MenuTab`)

Действия:
1. В `products()` разделить:
   - `limit`/`slice` после сортировки;
   - для ranking передавать `sortBy` (revenue/qty/margin/share) и сортировать SQL/JS по всем строкам, затем применять `limit`.
2. Учесть `marginPct` при сортировке `metric=margin`: строки без себестоимости должны идти в конец/null, а не как `-Infinity` в произвольном порядке.
3. Убедиться, что share/ABC считаются по полному набору, а не по top-N.
4. Тест: 3 товара, у одного высокая qty и низкая revenue; `metric=qty&limit=1` возвращает его; `metric=margin&limit=...` сортирует по марже.

### A-08. Таблица часов: `avg_check` показывает выручку
Файл: `frontend-admin/src/analytics2/Analytics2.tsx` (`HourlySection`).

Действия:
1. Для колонки «Значение»:
   - `revenue` -> `fmtKop(r.revenueKop)`;
   - `avg_check` -> `fmtKop(r.avgCheckKop)`;
   - `checks`/`cups` -> `fmtNum(...)`.
2. Проверить CSV/подписи chart `hourlyOption` и `Today` для `avg_check`.
3. Тест: таблица при `metric=avg_check` показывает `avgCheckKop`.

### A-09. Часы работы и рекомендации по сотрудникам в multi-store
Файлы:
- `backend/src/modules/admin/analyticsV2/hourly.ts`
- `backend/src/modules/admin/analyticsV2/staffing.ts`
- `frontend-admin/src/analytics2/Analytics2.tsx`
- `frontend-admin/src/pages/Today.tsx` (если staffing там)

Действия:
1. `scheduleByHour`:
   - фильтровать по `sd.store_uuid` и/или `staff_store_links` для выбранных `ctx.stores`;
   - для нескольких точек считать расписание по каждой точке отдельно или явно вернуть `scheduledByHour` как сумму с подписью «суммарно по выбранным точкам»;
   - не использовать `sm.store_uuid` как единственный критерий.
2. `openHoursFor`:
   - для multi-store вычислять объединение часов работы выбранных точек (по `stores.hours_json`/`open_time`/`close_time`) или явно возвращать `unknown` и не строить «простои» по всем 24 часам без пометки;
   - в UI показывать источник часов и пояснение.
3. `staffing.recommended`: определить, рекомендация на точку или суммарно; вернуть `scope: 'store'|'aggregate'` и считать согласованно; иначе для multi-store не показывать одну цифру без подписи.
4. Тесты: две точки с разными часами работы/расписанием; проверка `scheduledByHour`, `recommendedByHour`, `openHoursSource`.

### A-12 / A-13 / A-14 / A-15 / A-16 / A-17. Ошибки метрик гостей, качества, товара, маржи
Файлы:
- `customers.ts` (`rfmSegment`)
- `reports.ts` (`quality`)
- `productHourly.ts` (`productRows`, `productMeta`)
- `margin.ts` (`cardUnitCosts` / store scope)
- `live.ts` (`healthSummary`, `cashLive`)

Действия:
1. `rfmSegment`: использовать `checks` (средний чек клиента), а не глобальный `avgCheck`; добавить тест на клиента с несколькими чеками.
2. `quality`: `sourceDocs` учитывать effective-типы и `CORRECTION` (если он становится `SELL/PAYBACK`) или считать покрытие по `doc_id` без двойного счёта; тест с CORRECTION.
3. `productHourly`:
   - если `productKey` не числовой ID и не evotor UUID, искать строку по `name_snapshot` / `LOWER(name)`; иначе не пустой график;
   - `productMeta` использовать тот же поиск.
4. `margin`: передать выбранную точку/точки в расчёт себестоимости; если техкарты глобальные — явно зафиксировать это в документе и UI; при per-store техкартах фильтровать.
5. `healthSummary`: применить `ctx.stores` к `evotor_docs`, `evotor_outbox`, `evotor_stores`; тест с двумя точками.
6. `cashLive`: возвращать `openShifts` (список) и выбирать текущую смену по выбранной точке; в `Today` показывать несколько смен/точку или явно ограничить фильтром одной точки.

## 5. Этап 3. P2 — консистентность UI, CSV, backfill

1. `FilterBar`:
   - `same_weekday_avg4` разрешать только для однодневного периода (preset today/yesterday/custom from=to) или backend поддержит multi-day;
   - хранить сравнение в URL и не показывать активным при backend `compare=none`.
2. `Today`:
   - `openAnalytics` hour-параметр либо читать в `Analytics2` (открывать обзор с фильтром часа/подсветкой), либо убрать из URL;
   - объединить/развести `refund_share` и `returns_high` (не дублировать);
   - `avgWaitMin` либо рассчитать, либо убрать из контракта.
3. `CashTab`:
   - даты backfill по таймзоне выбранной точки/текущего store; проверять `from <= to`;
   - при multi-store не выбирать первую точку молча: блокировать backfill с понятным сообщением;
   - использовать cursor/пагинацию операций.
4. `Analytics2`:
   - показывать `meta.definitions` (или tooltip) на карточках/таблицах, чтобы метрики читались одинаково;
   - `MenuTab`/`ProductsResp` не дублировать сортировку после backend или синхронизировать;
   - `menuMatrix` медианы/пороги считать по полному набору (или явно указать `top500`).
5. `stockSummary`: `expiringCount` отдельным count; `lowCount/negativeCount` scoped по точке; `writeoffFailed24h` naming.
6. `meta()`: вынести `quality()` из `meta` или кешировать в пределах запроса; не делать 4 тяжёлых запроса для `timeseries/hourly/heatmap`.
7. Legacy `/analytics/series` и `/analytics/by-store`: либо пометить deprecated и отдавать редирект/ссылку на v2, либо привести к тем же формулам; не оставлять разные цифры в живом API.

## 6. Порядок внедрения

### Фаза 0 — контрактные тесты и фиксация форм
- Контрактные тесты на `stock/summary`, `stores`, `products/ranking`, `cash/*`, `hourly/staffing`.
- Обновить `types.ts` и типы ответов.
- Выход: тесты падают на текущих дефектах (red tests).

### Фаза 1 — P0 склад/касса
- A-01, A-02, A-04, A-06, A-07, A-10, A-11.
- Выход: вкладка «Склад» не падает, алерты `revenue_mismatch` работают, фильтры выплат/пагинация корректны.

### Фаза 2 — P1 фильтры и метрики
- A-03, A-05, A-08, A-09, A-12, A-13, A-14, A-15, A-16, A-17, A-19.
- Выход: один фильтр точек применяется везде; рейтинги/маржа/гости/часы/рекламации считаются по правильным данным.

### Фаза 3 — P2 UI/CSV/backfill/performance
- A-18, A-20..A-32.
- Выход: единые определения, корректные CSV/пагинация, multi-store backfill, без дублирующих запросов/алертов.

### Фаза 4 — регрессия и выкладка
- Backend typecheck + full tests.
- Frontend typecheck + tests + build.
- Browser-проверка:
  - «Сегодня» с одной точкой и «Все точки»;
  - «Аналитика»: Обзор, Меню, Гости, Точки, Касса, Склад, Качество;
  - фильтр точки, кастомный период, все метрики часов;
  - CSV каждой вкладки;
  - mobile 375 и desktop 1440.
- Проверить данные после backfill и повторного poll.
- Деплой: backend → frontend-admin; APK не затрагивается (если не меняем device API).

## 7. Критерии приёмки

- `GET /stock/summary` совпадает с UI-типом; `StockTab` и `Today` не падают ни при пустом, ни при непустом складе.
- Ни один SQL-запрос аналитики не содержит двух `WHERE` и не проглатывает ошибку молча.
- `stores=...` фильтрует все отчёты; список точек фильтра содержит все точки, включая точки без продаж.
- `products/ranking` при любом `metric` сортирует полный набор до `limit`.
- `avg_check` в таблице часов показывает средний чек, а не выручку.
- `cash/payouts` фильтрует до `limit`; `cash/ops` отдаёт все строки через cursor/CSV; detail смены показывает только свои алерты.
- Ручные пометки выплат влияют на алерты и сводку.
- `rfmSegment` использует средний чек клиента; `quality` корректен с `CORRECTION`; `productHourly` работает для name-key; `margin` учитывает точку.
- `hourly/staffing` корректен для multi-store и разных расписаний.
- Все тесты и сборки зелёные; в отчёте `AUDIT-FIX-REPORT` перечислены все A-ID и статус.

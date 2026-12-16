# Аудит себестоимости и валовой прибыли — 2026-12-16

Статус: аудит начат, первичные подтверждённые находки. Production-код не менялся.

Правило владельца зафиксировано в `docs/PLAN-AUDIT-COST-GROSS-PROFIT-2026-12-16.md`:
1. техническая карта;
2. если техкарты нет — накладные/закупочные цены;
3. если нет ни того, ни другого — `missing`, подсветка и ручной ввод;
4. явный ручной override — только по решению владельца;
5. валовая прибыль должна быть полной и честной: missing не равен 0.

## 1. Что проверено

- Документация Evotor:
  - `rest_api_scheme_documents.html` — схемы `SELL`, `PAYBACK`, `CORRECTION`, `ACCEPT`, `RETURN`, `REVALUATION`, `WRITE_OFF`, `INVENTORY`, поля `price`, `result_price`, `result_sum`, `sum`, `cost_price`, `quantity`, `measure_name`, налоги, скидки;
  - `rest_api_get_store_documents.html`, `rest_api_get_store_products.html`, `rest_api_get_schemas_products.html`;
  - зафиксированные интерфейсы `docs/EVOTOR-CLOUD-V2-INTERFACES.ts`, `docs/EVOTOR-LEGACY-V1-INTERFACES.ts`.
- Документация нашего приложения:
  - `docs/IMPLEMENTATION-COST-TECHCARDS-V2.md`;
  - `docs/PLAN-COST-TECHCARDS.md`;
  - `docs/RESEARCH-COST-TECHCARDS-2026-11-11.md`;
  - `docs/IMPLEMENTATION-ANALYTICS-V2.md`;
  - `docs/PLAN-FIX-EVOTOR-SALES-PARSING-2026-12-16.md`.
- Код:
  - `backend/src/modules/admin/analyticsV2/margin.ts`;
  - `backend/src/modules/admin/costTechCards.ts`;
  - `backend/src/modules/admin/costCalc.ts`;
  - `backend/src/modules/admin/costRecalc.ts`;
  - `backend/src/modules/admin/itemCost.ts`;
  - `backend/src/modules/admin/stockFefo.ts`, `stockWriteOff.ts`;
  - `backend/src/modules/admin/analyticsV2/live.ts`, `menuMatrix.ts`, `reports.ts`;
  - `backend/src/integrations/evotor/processing/SellHandler.ts`, `StockHandler.ts`;
  - `backend/src/modules/admin/analyticsV2/ingest.ts`, `salesLines.ts`.

Для проверки поведения была запущена временная тестовая БД (в репозиторий не добавлена): товар A с техкартой, товар B без техкарты но с накладной, товар C без техкарты/накладной, но с ручной `products.cost_price_kopecks`.

## 2. Подтверждённые находки

### C-01 — P0: нет fallback с техкарты на накладные

Правило владельца: если техкарты нет, а накладные есть — себестоимость должна браться из накладных.

Факт в коде:
- `cardUnitCosts()` (`backend/src/modules/admin/costTechCards.ts:2713-2730`) обходит только `tech_cards`;
- `margin()` (`backend/src/modules/admin/analyticsV2/margin.ts:31-59`) берёт себестоимость только из `cardUnitCosts()`, без запроса к накладным, партиям или `stock_items`.

Временный тест:
- B не имеет техкарты;
- у B есть проведённая накладная на 2000 копеек/ед.;
- `margin()` вернул для B `cost: null`, B попал в `rowsWithoutCost`.

Итог: **нарушено правило приоритета №2**. Товар без техкарты, но с закупочной ценой, не участвует в валовой прибыли.

### C-02 — P0: ручная себестоимость товара не участвует в марже

Правило владельца: если нет ни техкарты, ни накладных — позиция подсвечивается, владелец вводит стоимость вручную.

Факт:
- у товара есть поле `products.cost_price_kopecks`;
- `margin()` его не читает;
- `cardUnitCosts()` строится только по `tech_cards`;
- `costRecalc()` (`costRecalc.ts:53-76, 112-127`) считает стоимость только по `product_stock_norms` и пропускает товары без норм (`skippedNoNorms`).

Временный тест:
- у C выставлено `products.cost_price_kopecks = 3000`;
- `margin()` всё равно вернул `cost: null`, C попал в `rowsWithoutCost`.

UI в `Analytics2.tsx` для `rowsWithoutCost` показывает только сообщение «Добавьте техкарту в разделе Себестоимость», без кнопки ручного ввода стоимости товара.

Итог: **нарушено правило приоритета №3/4**. Ручной ввод в товар не влияет на валовую прибыль.

### C-03 — P0: неполная валовая прибыль показывается как полноценный процент

Факт в коде:
- `margin.ts`:
  - `pricedRevenue` = выручка только строк с известной себестоимостью;
  - `grossProfit = pricedRevenue - totalCost`;
  - `marginPct = grossProfit / pricedRevenue`;
  - `costCoveragePct = pricedRevenue / totalRevenue`.
- `Today.tsx` показывает «Валовая прибыль» и `margin %`, при этом `tone` ставит `ok`, если `marginPct != null`, даже когда coverage маленький.

Временный тест:
- общая выручка: 600 000 копеек;
- с себестоимостью: 100 000 копеек (16,7%);
- результат `margin`: `grossProfit = 97 000`, `marginPct = 97%`, `costCoveragePct = 16.7%`;
- 500 000 копеек выручки (83,3%) без себестоимости.

Итог: **цифра «валовая прибыль 970 ₽ / маржа 97%» выглядит как итог по всему бизнесу, хотя покрытие 16,7%**. Нужно разделять:
- прибыль по известной части;
- выручку без себестоимости;
- явный флаг «неполная валовая прибыль»;
- не считать общий gross margin%, пока покрытие не 100%.

### C-04 — P1: историческая себестоимость не фиксируется на дату продажи

Факт в коде:
- `cardUnitCosts()` вызывает `unitCostMap()` без даты (`costTechCards.ts:2713-2715`);
- `unitCostMap(at = now())` умеет принимать дату, но `cardUnitCosts` всегда использует `now`;
- `activeVersion(cardId, at = now())` умеет искать версию на дату, но `cardUnitCosts` вызывает `cardCostKop`, где версия берётся на `now`;
- `margin()` считает прошлый период по **текущей** техкарте и текущим ценам.

Итог: изменение техкарты или цены поставки задним числом меняет уже прошлую валовую прибыль. Для корректного gross profit по периоду нужна себестоимость на дату продажи или сохранённый снимок COGS.

### C-05 — P1: будущие накладные влияют на прошлую себестоимость

Факт в коде:
- `itemCostKop()` (`itemCost.ts`) и `unitCostMap()` (`costTechCards.ts`) выбирают накладные по условию `posted_at >= since`, но **без `posted_at <= at`**;
- `weightedCostKop` получает уже отфильтрованный список и не проверяет верхнюю границу.

Временный тест:
- накладная проведена в будущем (`now + 100000`);
- запрос `itemCostKop(at = now)` вернул цену из этой будущей накладной (`2000`).

Итог: исторический расчёт и расчёт на дату продажи могут использовать документы из будущего.

### C-06 — P1: два разных COGS — техкарты и FEFO-партии

Факт в коде:
- `margin()` использует `cardUnitCosts()` — средневзвешенную цену из накладных/техкарт;
- `stockFefo.ts` при списании пишет в `stock_movements.unit_cost_kop` и `cogs_kop` стоимость конкретной партии по FEFO;
- `margin()` не читает `stock_movements.cogs_kop`;
- `costTechCards` и `stock` могут иметь разные цены на одну и ту же позицию (средневзвешенная vs партии).

Итог: валовая прибыль по техкартам может не совпадать с фактическим складским COGS. Нужно определить единый источник COGS для gross profit и сверять оба показателя.

### C-07 — P1: ручная цена упаковки по-разному считается в складе и техкартах

Факт:
- `itemCostKop()` (`itemCost.ts:59-77`) читает `manual_cost_kop` и `price_mode`;
- `unitCostMap()` (`costTechCards.ts:270-284`) при `price_mode='manual'` использует `package_price_kop / package_qty`, если упаковка задана, и только потом `manual_cost_kop`.

Временный тест:
- `manual_cost_kop = 1000`, `package_qty = 2`, `package_price_kop = 5000`, `price_mode='manual'`;
- `itemCostKop()` вернул `1000`;
- `unitCostMap()` вернул `2500`.

Итог: одна и та же позиция имеет разную себестоимость в складских операциях и в техкартах/марже.

### C-08 — P1: нулевая себестоимость отбрасывается как отсутствие

Факт:
```ts
if (cost == null || !(cost > 0)) continue
```
в `cardUnitCosts()` (`costTechCards.ts:2724`).

Если техкарта валидно стоит 0 (например, вода/подарок/бесплатная позиция), она не попадает в `byProduct`/`byName` и выглядит как `rowsWithoutCost`, а не как товар с нулевой себестоимостью. Нужно отличать `null` (нет данных) от `0` (известно, что 0).

### C-09 — P1: связь продажи с техкартой зависит от product_id/точного имени

Факт:
- `margin.ts` группирует продажи по `COALESCE(CAST(product_id AS TEXT), name_snapshot, evotor_product_uuid)` и ищет стоимость по `product_id` или `name`;
- если `sales_lines.product_id` пустой (нет `evotor_products`/`product_store_links`), а имя в чеке отличается от имени карты, техкарта не будет найдена;
- `cardUnitCosts.byName` хранит одно значение на нормализованное имя; дубли имён карт перезаписывают друг друга.

Итог: товар с существующей техкартой может попасть в `rowsWithoutCost` из-за отсутствия связи/разного названия.

### C-10 — P1: себестоимость и маржа не разделены по точкам

Факт:
- `cardUnitCosts()` не принимает `storeUuid`/`ctx` и использует глобальный `unitCostMap()`;
- `margin()` фильтрует продажи по точке, но себестоимость берёт одну общую;
- в `docs/IMPLEMENTATION-COST-TECHCARDS-V2.md` зафиксировано ограничение: «FIFO и цены по точкам — выбран средневзвешенный учёт и одна база».

Итог: при разных закупочных ценах/техкартах на точках валовая прибыль выбранной точки может быть неверной.

### C-11 — P1: `cost_price_kopecks` и пересчёт не имеют fallback на накладные

Факт:
- `costRecalc.ts` `costFromNorms()` берёт только `product_stock_norms` (т.е. опубликованные техкарты);
- если техкарты нет, товар пропускается (`skippedNoNorms`);
- ручная стоимость товара не участвует в пересчёте;
- `products.cost_price_kopecks` обновляется только при публикации карты/пересчёте по нормам, а не по накладным.

Итог: пользовательское правило «нет техкарты → накладные → ручной ввод» не реализовано ни в марже, ни в пересчёте/выгрузке `cost_price`.

### C-12 — P1/P2: смешение gross margin и full cost

Факт:
- `margin.ts` использует raw cost (`cardUnitCosts`), без постоянных расходов;
- `menuEngineering()` (`costTechCards.ts:2930`) при `overhead.enabled` использует `fullCostPerUnitRub` (сырьё + постоянные расходы);
- `Today`/`Analytics2` показывают `marginPct` без постоянных расходов, а UI-подписи/Today могут выглядеть как общая прибыль.

Итог: нужно явно разделить:
- **gross profit** = revenue − COGS (без постоянных расходов);
- **net contribution** = gross profit − постоянные расходы;
- и не смешивать full cost с gross margin в одном показателе.

### C-13 — P2: `cost_price` из Evotor и `cost_price_kopecks` не сверяются

Факт:
- в Evotor `SELL` позиции есть `cost_price` (по схеме), но в живых V1-документах мы уже видели `cost_price: 0`;
- наш `ingest` не сохраняет `cost_price` в `sales_lines`;
- `ProductPushService` отправляет `cost_price` из `products.cost_price_kopecks`, но нет аудита, возвращает ли Evotor это поле и совпадает ли оно с нашей техкартой;
- при этом по документации товарный `GET /products` не содержит `cost_price` в явном списке параметров, поэтому нужно проверить контракт и фактический ответ.

Итог: считаем себестоимость по техкартам/накладным (по правилу владельца), но `cost_price` Evotor нельзя использовать как источник без проверки.

### C-14 — P2: расхождение суммы строк и чека при скидках/позициях

Факт:
- `margin.ts` revenue = `SUM(sales_lines.sum_kopecks)`;
- `sales_receipts.net_kop` считается от `closeResultSum`;
- при распределённых скидках/налогах/нестандартных позициях сумма строк может не совпадать с `net_kop`;
- `sales_lines` после исправления `POSITION_TAX` должен сходиться с чеком, но это нужно проверять отдельным SQL-инвариантом на живых данных.

## 3. Сводная таблица находок

| ID | Severity | Тема | Статус |
|---|---|---|---|
| C-01 | P0 | Нет fallback с техкарты на накладные | подтверждено кодом и временным тестом |
| C-02 | P0 | Ручная стоимость товара не участвует в марже | подтверждено кодом и временным тестом |
| C-03 | P0 | Неполная валовая прибыль показывается как обычный процент | подтверждено кодом и временным тестом |
| C-04 | P1 | Историческая себестоимость берётся на сейчас, а не на дату продажи | подтверждено кодом |
| C-05 | P1 | Будущие накладные попадают в прошлую цену | подтверждено временным тестом |
| C-06 | P1 | Техкарточный COGS ≠ FEFO `cogs_kop` | подтверждено кодом |
| C-07 | P1 | `itemCostKop` ≠ `unitCostMap` для ручной упаковки | подтверждено временным тестом |
| C-08 | P1 | Валидная нулевая себестоимость превращается в missing | подтверждено кодом |
| C-09 | P1 | Потеря связи продажи с техкартой по product_id/имени | подтверждено кодом |
| C-10 | P1 | Себестоимость не разделена по точкам | подтверждено кодом/докой |
| C-11 | P1 | `costRecalc`/`cost_price_kopecks` не имеют fallback на накладные | подтверждено кодом |
| C-12 | P1/P2 | Gross profit и full cost смешаны в разных экранах | подтверждено кодом |
| C-13 | P2 | `cost_price` Evotor не сверяется с нашими картами | требует живой проверки |
| C-14 | P2 | Возможное расхождение `sales_lines` и `sales_receipts` при скидках | требует проверки на данных |

## 4. Что ещё нужно проверить перед финальным отчётом

1. Технические карты и версии:
   - проверить `valid_from`/версии на дату продажи;
   - проверить, что в `margin` можно передать `asOf`/`storeUuid`;
   - проверить нулевую и дробную себестоимость.
2. Накладные/склад:
   - проверить верхнюю границу `posted_at <= at` во всех выборках;
   - проверить `purchase_invoice_lines` с НДС, возвратами, упаковкой и разными единицами;
   - проверить, как `stock_batches.unit_cost_kop` формируется из накладных и совпадает ли с `itemCostKop`.
3. Продажи:
   - проверить `sales_receipts.net_kop` против `SUM(sales_lines.sum_kopecks)` на живых данных;
   - проверить возвраты `PAYBACK`, `CORRECTION`, скидки;
   - проверить связь `sales_lines.product_id` через `evotor_products`/`product_store_links`.
4. UI:
   - проверить, где именно владелец может ввести ручную стоимость товара без техкарты;
   - проверить, что missing-позиции видны в Today/Margin/Menu Engineering/Cost Signals;
   - проверить, что неполная валовая прибыль явно помечена.
5. Живой токен Evotor:
   - проверить `cost_price` в `SELL`/`ACCEPT`/`RETURN` документах;
   - проверить, приходит ли `cost_price` в товарах;
   - не использовать токен в отчёте/репозитории.

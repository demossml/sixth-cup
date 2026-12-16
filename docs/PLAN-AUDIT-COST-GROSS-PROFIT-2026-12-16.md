# План полного аудита себестоимости и валовой прибыли

Дата: 2026-12-16
Статус: план аудита; код не менялся.

## 0. Правило владельца: приоритет источников себестоимости

Себестоимость считается строго по приоритету:

| Приоритет | Источник | Когда применяется | Что делать |
|---|---|---|---|
| **1** | **Техническая карта** | Есть активная техкарта товара на дату продажи/расчёта, все обязательные ингредиенты имеют цену | Берём себестоимость из техкарты: состав, нормы, выход, потери, единицы, заготовки, версия карты |
| **2** | **Накладные / закупочные цены** | Техкарты нет (или товар продаётся без техкарты), но есть проведённые накладные/партии склада | Берём цену из накладных: средневзвешенная/последняя проведённая цена по позиции, с датой и источником |
| **3** | **Ручной ввод** | Нет ни техкарты, ни накладных/цен | Себестоимость = `missing` (не 0!), позиция обязательно подсвечивается в отчётах; владелец вводит стоимость вручную |
| **4** | **Явный ручной override** | Владелец сам переключил позицию в ручной режим | Ручная цена имеет приоритет только по явному решению; в отчёте показывается источник `manual` |

Обязательные требования к отчёту:
- у каждой строки себестоимости должен быть виден источник: `tech_card`, `invoice`, `manual`, `missing`;
- `missing` нельзя молча заменять нулём;
- если есть `missing`, валовая прибыль помечается как **неполная**; отдельно показываются:
  - выручка с известной себестоимостью;
  - выручка без себестоимости;
  - прибыль по известной части;
  - список позиций, требующих ручного ввода;
- ручной ввод должен быть доступен прямо из списка проблемных позиций и сохраняться так, чтобы его видела и маржа, и выгрузка в Эвотор;
- при появлении накладной/техкарты правило приоритета должно быть явным: техкарта → накладная → ручной fallback, если владелец не включил ручной override.

## 0.1. Цель аудита

Проверить всю цепочку:

```text
Evotor Cloud (документы и товары)
  -> наши продажи (sales_receipts / sales_lines)
  -> закупки и склад (purchase_invoices / stock_batches / stock_movements)
  -> техкарты и цены (tech_cards / стоимость ингредиентов)
  -> себестоимость товара (products.cost_price_kopecks)
  -> валовая прибыль и маржа в админке
```

Нужно получить доказуемый ответ:

1. Правильно ли считается себестоимость ингредиента, порции, полуфабриката, модификатора и товара.
2. Правильно ли считается COGS по фактическим продажам.
3. Правильно ли считается валовая прибыль и маржа в каждом экране/отчёте.
4. Совпадают ли цифры между Evotor, нашей БД, API и UI.
5. Где расходятся источники и какие исправления нужны.

## 1. Источники, на которые опираемся

### 1.1. Документация и API Evotor

- `https://developer.evotor.ru/docs/rest_api_scheme_documents.html` - схемы документов:
  - `SELL`, `PAYBACK`, `CORRECTION`;
  - `ACCEPT`, `RETURN`, `REVALUATION`, `WRITE_OFF`, `INVENTORY`;
  - поля позиций: `quantity`, `price`, `result_price`, `sum`, `result_sum`, `cost_price`, `measure_name`, `product_id`, `product_name`, `tax`, скидки.
- `https://developer.evotor.ru/docs/rest_api_get_store_documents.html` - `GET /stores/{store-id}/documents`: фильтры `since/until`, `type`, `cursor`, ответ `{items, paging}`.
- `https://developer.evotor.ru/docs/rest_api_get_store_products.html` - товары магазина: `id`, `parent_id`, `price`, `measure_name`, `tax`, `type`, `allow_to_sell`, `barcodes`.
- `https://developer.evotor.ru/docs/rest_api_get_schemas_products.html` - типы товаров и дополнительные поля товаров.
- `https://developer.evotor.ru/docs/rest_api_get_store_product_groups.html` - группы товаров и групп модификаций.
- `https://developer.evotor.ru/docs/rest_api_get_store_documents.html` и `rest_api_store_documents_get_document.html` - точечное получение документа по `id`.

Наши зафиксированные интерфейсы:
- `docs/EVOTOR-CLOUD-V2-INTERFACES.ts` - актуальный V2;
- `docs/EVOTOR-LEGACY-V1-INTERFACES.ts` - тот V1-формат, который фактически используем для чтения;
- `docs/EVOTOR-INTERFACE-COMPARISON-2026-12-16.md` - расхождения V1/V2.

Важно: продажи и склад у нас читаются преимущественно из **V1 inventories API**. В V1 позиции документа лежат в `transactions[]` (`REGISTER_POSITION`, `PAYMENT`, ...), а в V2 - в `body.positions`/`body.payments`. Аудит обязан проверять оба формата, не смешивая поля.

### 1.2. Документация нашего приложения

- `docs/PLAN-COST-TECHCARDS.md` - исходная модель, решения D1-D6, фазы F1-F8.
- `docs/RESEARCH-COST-TECHCARDS-2026-11-11.md` - исследование моделей себестоимости, ограничения, источники.
- `docs/IMPLEMENTATION-COST-TECHCARDS-V2.md` - что реально внедрено:
  - F2: `costCalc.ts`;
  - F4: средневзвешенная цена из накладных, окно последней инвентаризации/90 дней, fallback;
  - F7: публикация техкарты в склад и `products.cost_price_kopecks` -> Evotor;
  - F11: постоянные расходы и полная себестоимость;
  - F12: меню-инжиниринг по фактическим чекам;
  - ограничения: FIFO и цены по точкам не реализованы, выбран средневзвешенный учёт и одна база.
- `docs/IMPLEMENTATION-ANALYTICS-V2.md` - откуда берутся продажи, `sales_receipts`, `sales_lines`, отчёты.
- `docs/PLAN-FIX-EVOTOR-SALES-PARSING-2026-12-16.md` - последние исправления:
  - масштаб денег на точку;
  - исключение `POSITION_TAX` из товарных позиций.
- `docs/AUDIT-ALL-ANALYTICS-2026-12-16.md` - уже найденные ограничения аналитики, связанные с маржой:
  - глобальные техкарты без привязки к точке;
  - текущая себестоимость вместо исторической;
  - неполное покрытие себестоимостью.

### 1.3. Код и данные нашего приложения

Основные файлы:
- `backend/src/integrations/evotor/processing/SellHandler.ts` - разбор продаж, `positionsOf`, суммы.
- `backend/src/integrations/evotor/processing/StockHandler.ts` - складская обработка SELL/PAYBACK.
- `backend/src/modules/admin/analyticsV2/ingest.ts` - запись `sales_receipts`/`sales_lines`.
- `backend/src/modules/admin/analyticsV2/margin.ts` - маржа/валовая прибыль по продажам.
- `backend/src/modules/admin/salesLines.ts` - строки продаж.
- `backend/src/modules/admin/costCalc.ts` - чистые формулы.
- `backend/src/modules/admin/costTechCards.ts` - техкарты, цены, публикация, расходы, sales plan, menu engineering.
- `backend/src/modules/admin/itemCost.ts` - учётная цена позиции склада.
- `backend/src/modules/admin/stock.ts`, `stockFefo.ts`, `stockWriteOff.ts` - партии, FEFO, движения, `cogs_kop`.
- `backend/src/modules/admin/costRecalc.ts` - пересчёт и выгрузка `cost_price` в Evotor.
- `backend/src/integrations/evotor/sync/ProductPushService.ts` - передача `cost_price_kopecks` в товар Evotor.
- `backend/src/modules/admin/analyticsV2/reports.ts`, `products`/`menuMatrix.ts`/`live.ts` - отчёты, где участвует маржа.
- `backend/src/__tests__/costCalc.test.ts`, `techcard*`, `stock-*`, `margin`/`analytics-v2-*` - существующие проверки.

Таблицы/сущности для трассировки:
- `sales_receipts`, `sales_lines`;
- `purchase_invoices`, `purchase_invoice_lines`;
- `stock_items`, `stock_batches`, `stock_movements`, `stock_item_cost_history`;
- `tech_cards`, `tech_card_versions`, `tech_card_lines`, `tech_card_overheads`/`cost_overheads`, `cost_settings`;
- `products` (`price`, `cost_price_kopecks`, `counts_as_cup`, связи);
- `product_store_links`, `evotor_products`;
- `inventory_docs`, `inventory_lines` (если используются в цене);
- `cash_operations`/`cash_payments` - только для сверки оплат, не для COGS.

## 2. Матрица «откуда что берём»

| Показатель | Источник Evotor | Наша таблица / код | Формула / правило, которое проверяем |
|---|---|---|---|
| Выручка по чеку | `SELL`/`PAYBACK`/`CORRECTION`: `closeResultSum`, `body.result_sum`, `positions[].result_sum` | `sales_receipts.net_kop`, `sales_lines.sum_kopecks`, `ingest.ts` | `net_kop = sign * amount`; `PAYBACK` отрицательный; `CORRECTION` по effective-типу |
| Количество товара | `REGISTER_POSITION`/`body.positions[].quantity` | `sales_lines.qty` | знак для `PAYBACK`; `POSITION_TAX` не позиция |
| Цена продажи | `price`, `result_price` | `sales_lines.unit_price_kop` | рубли -> копейки по масштабу точки |
| Скидка | `sum - result_sum`, `doc_discounts` | `sales_lines.discount_kop`, `sales_receipts.discount_kop` | не уменьшает COGS, только revenue |
| Себестоимость единицы из Evotor | `cost_price` в позиции документа (если приходит) | пока не сохраняется отдельным полем | проверить, можно ли использовать как контроль/снимок |
| Закупочная цена ингредиента | `ACCEPT`/`RETURN` документы (если используем) + наши накладные | `purchase_invoice_lines.unit_cost_kop`, `stock_batches.unit_cost_kop`, `stock_item_cost_history` | средневзвешенная в окне; fallback: история -> ручная -> null |
| Остаток и списание | `SELL`/`PAYBACK`, складские документы | `stock_batches`, `stock_movements`, `consumeFefo` | FEFO, `cogs_kop` по партии; минус остатка виден как долг/нехватка |
| Норма закладки | нет в Evotor (наша техкарта) | `tech_card_lines` / `product_stock_norms` | брутто/нетто/выход, потери, конверсия единиц |
| Себестоимость порции | нет | `costCalc.resolveLine`, `cardTotals`, `costPerUnitKop` | сумма строк / outputQty; отсутствие цены => null, не 0 |
| Полная себестоимость | нет | `overheadPerUnit`, `allocateOverheads`, `cost_overheads` | постоянные расходы распределяются на порции; не путать с gross profit |
| Валовая прибыль | нет | `analyticsV2/margin.ts`, `cardUnitCosts()` | `grossProfit = pricedRevenue - totalCost`; проверить, должна ли себестоимость быть на дату продажи и по точке |
| Маржа меню | нет | `menuEngineering` | использует full cost или raw cost по флагу; проверить пороги и ABC |

## 3. Алгоритм аудита по фазам

### Фаза 0. Заморозить эталон и границы

1. Зафиксировать дату/период аудита и список точек.
2. Зафиксировать, что считается:
   - **gross profit** = выручка от продаж (net) − себестоимость проданных товаров (COGS);
   - постоянные расходы (зарплата, аренда, электричество, налоги) в gross profit **не входят** и показываются отдельно как full cost/net margin;
   - возвраты уменьшают выручку и сторнируют COGS;
   - скидки уменьшают выручку, но не меняют стоимость сырья.
3. Если владелец хочет другую трактовку (например, gross profit после постоянных расходов) - зафиксировать это отдельным решением до выводов.

### Фаза 1. Сверка с документацией Evotor

1. Выписать из `rest_api_scheme_documents` все поля, влияющие на cost:
   - `cost_price`, `price`, `result_price`, `result_sum`, `sum`, `quantity`, `measure_name`, `tax`, скидки;
   - какие поля обязательны для `SELL`, `PAYBACK`, `CORRECTION`, `ACCEPT`, `RETURN`, `REVALUATION`, `WRITE_OFF`, `INVENTORY`.
2. Проверить, какие из этих полей реально приходят в V1 `/api/v1/inventories/.../documents`:
   - на живом токене сделать read-only выборку за день/неделю;
   - сравнить с V2-схемой;
   - проверить `cost_price` в `SELL`/`PAYBACK` и в складских документах;
   - проверить, что `POSITION_TAX` не попадает в позиции (уже исправлено, но проверить на живом примере).
3. Сверить `GET /products` Evotor:
   - есть ли `cost_price` в карточке товара на самом деле;
   - как связаны product UUID, `id`, `parent_id`, группы и модификации.
4. Зафиксировать вывод: какие поля Evotor являются источником факта, а какие - только справочные.

### Фаза 2. Трассировка данных внутри нашего приложения

Для каждой цепочки построить схему и SQL-проверки:

1. **Закупка -> склад**
   - `purchase_invoices` (posted, дата, валюта, НДС) -> `purchase_invoice_lines` (`stock_item_id`, `qty`, `unit_cost_kop`);
   - `stock_batches` (`qty_in`, `qty_left`, `unit_cost_kop`, `expires_at`, `store_uuid`);
   - `stock_movements` (`qty`, `unit_cost_kop`, `cogs_kop`, `kind`, `doc_type`, `doc_id`).
   - Проверить: каждая ли проведённая закупка создаёт партию/историю цены; как считается `unit_cost_kop` при упаковке/НДС/возврате; что с нулевыми и отрицательными количествами.

2. **Цена ингредиента**
   - `unitCostMap` и `itemCostKop`:
     - окно `max(90 дней, последняя полная инвентаризация)`;
     - средневзвешенная по проведённым накладным;
     - fallback: последняя не-ручная история -> ручная цена -> `null`;
     - ручной режим `price_mode='manual'`;
     - упаковка `package_qty/package_price_kop`.
   - Проверить одинаковость `unitCostMap` и `itemCostKop` на одних и тех же данных.
   - Проверить, что `null` не превращается в 0 в UI/отчётах.

3. **Техкарта -> себестоимость порции**
   - `tech_cards`, версии, `tech_card_lines`;
   - `resolveYield`: брутто, потери холодные/горячие, нетто, выход, отрицательные потери;
   - `resolveLine`: единицы `kg/l/g/ml/pcs`, плотность/вес штуки, дочерние заготовки, `proportional`/`whole_batch`, `optional`;
   - `cardTotals`: optional-строки, missing-строки;
   - `costPerUnitKop = totalKop / outputQty`;
   - публикация карты -> `product_stock_norms` и `products.cost_price_kopecks`.
   - Проверить, что склад и себестоимость читают один и тот же набор норм.

4. **Складской COGS vs техкарточный COGS**
   - при `SELL` `StockHandler`/`writeOffSellByNorms` списывает нормы из `product_stock_norms` через FEFO;
   - `stock_movements.cogs_kop` берётся из цены партии;
   - `analyticsV2/margin` берёт `cardUnitCosts()` (средневзвешенная цена из техкарт), а не `cogs_kop` партий.
   - **Ключевая проверка:** сравнить на одном периоде:
     - сумму `sales_lines.qty * unit_cost_from_techcard`;
     - сумму `stock_movements.cogs_kop` по `doc_type='evotor_sell'`;
     - сумму `sales_lines` × `cost_price` из документа Evotor, если поле есть.
     - объяснить и устранить расхождения (FEFO vs средневзвешенная vs текущая цена).

5. **PUSH себестоимости в Эвотор**
   - `products.cost_price_kopecks` -> `ProductPushService` -> Evotor product;
   - проверить единицы (копейки vs рубли), округление, версию карты, дату применения;
   - проверить, не перезаписывается ли `cost_price` устаревшей картой/старой ценой.

### Фаза 3. Аудит формул валовая прибыль/маржа

Проверить отдельно каждый экран/эндпоинт:

1. `analyticsV2/margin.ts`:
   - `revenue = SUM(sales_lines.sum_kopecks)` - учитывает ли `PAYBACK` отрицательный qty/sum;
   - `cost = cardUnitCosts() * qty` - берётся ли **текущая** себестоимость на дату отчёта, а не на дату продажи;
   - fallback по имени `name_snapshot` - не склеивает ли разные товары с одинаковым названием;
   - `pricedRevenue` и `grossProfit` - что происходит с товарами без себестоимости;
   - проценты и округление;
   - multi-store: `cardUnitCosts()` глобальный, не per-store;
   - исторические периоды: изменение цены поставки/техкарты задним числом меняет прошлую маржу.

2. `costTechCards` / `costCalc`:
   - `foodCostPct = cost / retail * 100`;
   - `marginKop = retail - cost`;
   - `retailFromMarkup`;
   - `overheadPerUnit`: база распределения, деление на продажи/план, `units` vs `revenue`;
   - `menuEngineering`: raw cost vs full cost; порог популярности/маржи; ABC по выручке и ABC по прибыли;
   - `salesByCard`: связь продаж с картой по `product_id`/названию.

3. `reports.ts` / Today / Products:
   - `grossProfitKop`, `marginPct`, `costCoveragePct`, `rowsWithoutCost`;
   - если `pricedRevenue` не включает товары без себестоимости, не выдаётся ли валовая прибыль как «полная» без пометки;
   - отчёт по товарам: сумма `sales_lines` vs `sales_receipts` (после исправления `POSITION_TAX` должна совпадать).

4. `stock`:
   - `stockValueKop`, `cogs_kop`, движения FEFO;
   - отрицательные остатки/нехватка без цены не должны давать 0 в profit без предупреждения.

5. Сверка с Evotor `cost_price`:
   - если в `SELL` документе есть `cost_price`, сравнить с нашей себестоимостью на дату продажи;
   - расхождения классифицировать: устаревшая техкарта, разная единица, цена поставки, ручной override, округление, отсутствие карты.

### Фаза 4. Тестовые данные и независимый расчёт

Подготовить 6 эталонных сценариев с ручным расчётом (в рублях и копейках):

1. **Простая карта**: кофе 18 г × 2000 ₽/кг -> 36 ₽; продажа 144 ₽ -> food cost 25%, margin 108 ₽.
2. **Потери и выход**: брутто/нетто/холодные/горячие потери; проверить, что себестоимость считается по брутто и выход не теряется.
3. **Единицы и упаковка**: кг/г/л/мл/шт, вес штуки, плотность, упаковка 1 л / цена за упаковку.
4. **Заготовка/полуфабрикат**: `proportional` и `whole_batch`, цикл, вложенная карта.
5. **Изменение цены**: накладная 100 ₽ -> 150 ₽; окно 90 дней; последняя инвентаризация; ручная цена; отсутствие цены -> `null`.
6. **Продажи/возвраты/скидки**:
   - SELL 2 шт по 100 ₽, cost 30 ₽;
   - PAYBACK 1 шт;
   - скидка 10 ₽;
   - `CORRECTION` target SELL/возврат;
   - `POSITION_TAX` в документе не должен менять COGS;
   - две точки с разной ценой/разной техкартой.

Для каждого сценария:
- зафиксировать вручную ожидаемую сумму (до копейки);
- прогнать через API/БД;
- сравнить `sales_receipts`, `sales_lines`, `cardUnitCosts`, `margin`, `menuEngineering`, `stock_movements.cogs_kop`, UI.

### Фаза 5. Живые данные Evotor (без записи в прод)

1. Использовать только read-only GET к Evotor Cloud с токеном из окружения; токен не писать в отчёт/репозиторий.
2. Выбрать одну точку и период (например, 1 день с продажами + складскими документами, если есть).
3. Сохранить обезличенную выборку:
   - типы документов и их количество;
   - `SELL`/`PAYBACK`/`CORRECTION` позиции с `price`, `result_sum`, `cost_price`;
   - `ACCEPT`/`RETURN`/`REVALUATION`/`WRITE_OFF`, если есть;
   - товары с `cost_price`/`price`.
4. Пересчитать ожидаемую выручку/COGS/маржу независимым скриптом-калькулятором (не через `costCalc.ts`) и сравнить с нашими отчётами.
5. Зафиксировать расхождения с указанием:
   - документ/позиция;
   - наша цифра;
   - ожидаемая цифра;
   - причина;
   - файл/строка кода.

### Фаза 6. Проверки на существующих тестах и регрессия

Запустить и разобрать:
- `backend/src/modules/admin/costCalc.test.ts`;
- тесты `costTechCards`/импорта техкарт;
- `stock-*`, `stock-writeoff*`, `stock-fefo*` (если есть);
- `sales-lines*`, `analytics-v2-*`, `analytics-v2-live-cash`;
- `money-scale.test.ts`, `evotor-position-fields.test.ts`, `evotor-sales-regression.test.ts`.

Дополнительно проверить, что после недавнего исправления позиций (`POSITION_TAX` исключён) и масштаба денег:
- `sales_lines.sum_kopecks = sales_receipts.net_kop` для чеков без распределённых скидок;
- `margin` по периоду совпадает с суммой строк;
- возвраты не увеличивают прибыль;
- товары без себестоимости не считаются как нулевая себестоимость.

## 4. Что будет в итоговом отчёте

Файл: `docs/AUDIT-COST-GROSS-PROFIT-2026-12-16.md`.

Разделы:
1. Карта источников и формул (Evotor + наша БД + код).
2. Подтверждённые расхождения между Evotor, БД, API и UI.
3. Ошибки алгоритмов:
   - единицы/выход/потери;
   - средневзвешенная цена и окно;
   - FEFO/COGS;
   - техкарты/версии/публикация;
   - постоянные расходы;
   - расчёт gross profit, margin %, returns, discounts;
   - multi-store и историческая себестоимость.
4. Таблица находок:
   - ID, severity P0/P1/P2/P3;
   - что неверно;
   - файл/функция/таблица;
   - пример расчёта;
   - влияние на прибыль;
   - как воспроизвести.
5. Проверенные тесты и живые данные.
6. Рекомендации по исправлению и отдельный план внедрения (после утверждения аудита).

## 5. Критерий завершения аудита

- Для каждого отчёта о прибыли/марже есть письменная формула и источник всех входных данных.
- На 6 эталонных сценариях ручной расчёт совпадает с системой до копейки.
- На живом дне Evotor известны:
  - выручка;
  - COGS по каждому источнику (техкарта, FEFO/партии, `cost_price` Evotor);
  - валовая прибыль;
  - покрытие себестоимостью;
  - все расхождения объяснены.
- Нет необъяснённых расхождений между `sales_receipts`, `sales_lines`, `stock_movements`, `costTechCards` и экранами Cost/Margin/Menu Engineering.

## 6. Ограничения текущего этапа

- Аудит не меняет production-код и данные.
- Для живого прогона используется отдельная временная БД; production-таблицы не изменяются.
- Если на точке нет закупочных накладных или техкарт, это фиксируется как отсутствие исходных данных, а не как ошибка расчёта.
- Токен Evotor и любые персональные данные не попадают в отчёт и репозиторий.

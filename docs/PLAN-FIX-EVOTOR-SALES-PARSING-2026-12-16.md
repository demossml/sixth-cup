# План: исправить разбор продаж Evotor и сверку отчётов на 10/10

Дата: 2026-12-16
Статус: план; код пока не менялся.

## 1. Факт, который подтвердили живыми данными

По токену Evotor за 16.12.2026 по точке **Багратиона**:

- 21 чек `SELL`;
- 0 `PAYBACK`, 0 `CORRECTION`;
- 9 177,00 ₽;
- 33 позиции;
- все 21 оплата - `CARD` на 9 177,00 ₽;
- средний чек 437,00 ₽;
- товар «Натти 1000г(tasty)»: 1 шт × 2 800 ₽.

Наш backend после Cloud backfill во временную БД выдал:

- 21 чек - верно;
- 33 позиции - верно;
- 6 405,00 ₽ вместо 9 177,00 ₽;
- средний чек 305,00 ₽ вместо 437,00 ₽;
- `CARD` 6 405,00 ₽ вместо 9 177,00 ₽;
- выручка по товарам примерно ×2;
- «Натти 1000г(tasty)» пропал из топа: 28 ₽ вместо 2 800 ₽.

## 2. Две подтверждённые причины

### P0-1. Масштаб денег определяется по одной позиции чека

В `SellHandler.ts`:

```ts
unitPrices.some((p) => p >= 1000) ? 1 : 100
```

В том же месте в `cashParser.ts` есть такой же `moneyFactor` с порогом `>= 1000`.

Из-за этого чек, где есть товар за 2 800 ₽, целиком считается «в копейках»:

- `closeResultSum = "2800.00"` превращается в `2800` копеек = **28 ₽**;
- остальные нормальные чеки считаются в рублях;
- итог: `9177 - 2800 + 28 = 6405 ₽`.

Это не проблема Evotor: в реальных V1-документах Багратиона деньги приходят в рублях, `closeResultSum` - десятичная строка `"319.00"`, `price: 180`, `resultSum: 180`.

### P0-2. `POSITION_TAX` попадает в список товарных позиций

В `SellHandler.ts`:

```ts
positionsOf(txs) {
  return txs.filter((tx) =>
    t === 'REGISTER_POSITION' ||
    t === 'POSITION' ||
    productUuid(tx) != null
  )
}
```

В реальном V1-документе Evotor есть:

- `REGISTER_POSITION` - сама позиция;
- `POSITION_TAX` - налоговая часть **той же** позиции, с тем же `commodityUuid`.

Так как у `POSITION_TAX` тоже есть `commodityUuid`, условие `productUuid(tx) != null` включает его в продажи. В результате `sales_lines` и отчёт по товарам складывают сумму позиции дважды: `REGISTER_POSITION + POSITION_TAX`.

Отсюда:

- «Капучино 300 мл»: 1 470 ₽ в Evotor → 2 940 ₽ в нашем отчёте;
- «Капучино 200 мл»: 720 ₽ → 1 440 ₽;
- «Грушевый пряник 300 мл»: 600 ₽ → 1 200 ₽.

Общая сумма чека при этом берётся из `closeResultSum`, поэтому общая выручка удваивается не из-за этой ошибки - она ломается отдельно из-за масштаба денег. Но отчёт по товарам ломается именно из-за `POSITION_TAX`.

## 3. Целевые правила

### 3.1. Один масштаб денег на точку, а не на чек

Ввести единый контракт:

- `store.money_scale` - единственный источник истины для точки:
  - `'rub'` - значения в рублях, переводить в копейки `Math.round(value * 100)`;
  - `'kopecks'` - значения уже в копейках;
  - `'auto'` больше **не** определяет масштаб по одной позиции;
- для новых/обычных V1-V2 интеграций Evotor значения считаются рублями (`rub`);
- если на точке реально legacy-копейки, владелец явно выставляет `money_scale = 'kopecks'`;
- `auto` должен резолвиться один раз на точку и сохраняться/кэшироваться, а не пересчитываться на каждый документ;
- проверка `price >= 1000` удаляется из всех парсеров.

Для единообразия ввести helper в одном месте, например `money.ts`:

```ts
type MoneyScale = 'rub' | 'kopecks'
function resolveMoneyScale(db, storeUuid): MoneyScale
function toKopecks(value: number | string | null, scale: MoneyScale): number
function unitPriceKopecks(value, scale): number
```

Все места должны использовать только его:
- `SellHandler.amountKopecks`;
- `SellHandler.positionSumKopecks`;
- `SellHandler.handleSell/handlePayback`;
- `ingestSalesDocument`;
- `salesLinesFromDocument`;
- `cashParser`;
- `cashIngest`.

### 3.2. Строгий фильтр позиций

`positionsOf()` должен включать:

- V1: `type === 'REGISTER_POSITION' || type === 'POSITION'`;
- V2: только элементы `body.positions` без `type`, у которых есть товарные признаки (`product_id`/`product_name`/`quantity`/`price`/`result_sum`).

`positionsOf()` **не должен** включать:

- `POSITION_TAX`;
- `DISCOUNT_POSITION`;
- `DOCUMENT_OPEN` / `DOCUMENT_CLOSE`;
- `DOCUMENT_CLOSE_FPRINT`;
- `PAYMENT`;
- любые другие сервисные транзакции с `commodityUuid` или `code`.

Один и тот же фильтр должен использоваться в:
- `ingestSalesDocument` - `sales_receipts`/`sales_lines`;
- `salesLinesFromDocument` - бэкфилл строк;
- `cashParser` - суммы/позиции;
- лояльности и складе - чтобы не изменить их поведение неожиданно.

## 4. Конкретные изменения по файлам

### `backend/src/integrations/evotor/processing/SellHandler.ts`

1. Переписать `moneyScaleForStore` и убрать порог `>= 1000`.
2. Ввести/использовать `toKopecks(value, scale)`.
3. `positionsOf` - строгий фильтр по типу; отдельно поддержать V2 typeless `body.positions`.
4. `amountKopecks`:
   - брать `closeResultSum` / `result_sum` / `body.result_sum` в правильном порядке;
   - переводить в копейки через `resolveMoneyScale`, а не через `docUsesKopecks`.
5. `positionSumKopecks` и расчёт скидки/цены - тем же `toKopecks`.
6. Не считать `POSITION_TAX` в `byProduct`, `qty`, `cups`, `stock`.
7. Сохранить экспорт `sellInternals` для существующих вызовов; `docUsesKopecks` либо удалить, либо оставить deprecated-обёрткой без эвристики.

### `backend/src/modules/admin/analyticsV2/ingest.ts`

1. Считать `net_kop`, `discount_kop`, `qty`, `unit_price_kop`, `sales_lines.sum_kopecks` от одного `MoneyScale`.
2. Убедиться, что `sales_receipts.net_kop` = сумме `sales_lines.sum_kopecks` (с учётом распределённых скидок/налогов) или явно зафиксировать допустимое расхождение.
3. Для `PAYBACK` инвертировать все суммы и количества один раз.
4. Убрать локальный `unitPrices.some(p >= 1000)`.

### `backend/src/modules/admin/salesLines.ts`

1. `salesLinesFromDocument` использовать новый `positionsOf` и единый `toKopecks`.
2. Убрать `docUsesKopecks`/старый масштаб.
3. Проверить, что бэкфилл строк даёт те же суммы, что `ingestSalesDocument`.

### `backend/src/integrations/evotor/cash/cashParser.ts` и `cashIngest.ts`

1. Удалить `moneyFactor` с порогом `>= 1000`.
2. Передавать в парсер явный `MoneyScale` точки.
3. `CASH_INCOME`, `CASH_OUTCOME`, `CLOSE_SESSION`, `SELL`, `PAYBACK`, `CORRECTION` переводить одним `toKopecks`.
4. Исключить `POSITION_TAX`/`DISCOUNT_POSITION` из позиционного fallback.
5. Проверить, что `cash_operations.total_kop` и `cash_payments` совпадают с `sales_receipts.net_kop` для SELL/PAYBACK.

### `backend/src/modules/admin/routes.ts` и настройки точки

1. Проверить существующее поле `stores.money_scale`.
2. Для всех действующих точек после аудита выставить:
   - `rub` - подтверждённые рубли (Багратиона, по живым данным);
   - `kopecks` - только если реально подтверждены старые копейки.
3. Для `auto` описать безопасное поведение: default `rub` для V1/V2 Evotor; ручной override в админке.

## 5. Исправление уже испорченных данных

После исправления парсера старые `sales_receipts`, `sales_lines`, `cash_operations`, `cash_payments` останутся неверными. Нужно:

1. Выложить backend с исправленным парсером.
2. Для затронутых точек и периодов запустить Cloud backfill:
   - `Аналитика -> Касса -> Загрузить историю`;
   - или `POST /api/admin/analytics/v2/cash/backfill` по точке и периоду до 90 дней.
3. Убедиться, что backfill идемпотентно перезаписывает:
   - `sales_receipts`;
   - `sales_lines`;
   - `cash_operations`;
   - `cash_payments`.
4. Для старых периодов без возможности Cloud backfill - отдельный rebuild из `evotor_docs.raw_json`, если raw сохранён; иначе пометить как непересчитанные, не смешивать с корректными.

## 6. Тесты

### 6.1. Обязательные unit-тесты

1. **Реальные рубли с дорогим товаром**
   - чек: `Капучино 180 ₽ + Натти 2800 ₽`, `closeResultSum: "2980.00"`;
   - ожидание: 298 000 копеек, а не 29 800/2 980.
2. **`POSITION_TAX` не позиция**
   - документ с `REGISTER_POSITION` + `POSITION_TAX` с одинаковым `commodityUuid`;
   - ожидание: одна строка товара, сумма не удвоена, qty не удвоено.
3. **Сервисные транзакции**
   - `DISCOUNT_POSITION`, `DOCUMENT_OPEN`, `DOCUMENT_CLOSE`, `DOCUMENT_CLOSE_FPRINT`, `PAYMENT` не попадают в `positionsOf`.
4. **V2**
   - `body.positions` без `type` читаются;
   - `body.result_sum: 2123.12` → 212 312 копеек;
   - `body.payments[].payment` читаются без двойного счёта.
5. **PAYBACK/CORRECTION**
   - возврат инвертирует сумму/количество;
   - `CORRECTION` с `target: SELL` не дублируется;
   - `CORRECTION` с целевым возвратом даёт отрицательный итог.
6. **Масштаб точки**
   - `rub`, `kopecks`, `auto` (поведение по новому контракту);
   - чек с товаром 2800 не меняет масштаб всего чека.
7. **Согласованность отчётов**
   - `sales_receipts.net_kop == SUM(sales_lines.sum_kopecks)`;
   - `cash_operations.total_kop == sales_receipts.net_kop` для SELL/PAYBACK;
   - сумма `cash_payments` = оплатам документа.

### 6.2. Regression с реальным набором

Сделать обезличенную фикстуру из 21 документа Багратиона за 16.12.2026 (без токена и персональных данных) и проверять:

- чеков = 21;
- `sales_receipts` выручка = 917 700 копеек;
- средний чек = 43 700 копеек;
- `sales_lines` сумма = 917 700 копеек;
- `CARD` = 917 700 копеек, 21 платёж;
- «Натти 1000г(tasty)» = 280 000 копеек, 1 шт;
- «Капучино 300 мл» = 147 000 копеек, 7 шт;
- нет дублей `POSITION_TAX`.

### 6.3. Обновить существующий тест

`backend/src/__tests__/money-scale.test.ts` сейчас закрепляет старую эвристику `auto: price >= 1000`. Его нужно переписать под новый контракт, иначе тест будет требовать неверное поведение.

## 7. Проверка на живом токене

После исправления повторить тот же прогон, что сейчас:

1. Временная БД.
2. `backfillCashDocuments` по точке Багратиона за 16.12.2026 с `includeSales: true`.
3. Вызвать:
   - `/api/admin/analytics/v2/live?preset=today&stores=...`;
   - `/analytics/v2/summary?preset=today&stores=...`;
   - `/analytics/v2/products?preset=today&stores=...`;
   - `/analytics/v2/quality?preset=today&stores=...`.
4. Сравнить с Evotor API напрямую:
   - чеки: 21 = 21;
   - выручка: 9 177,00 ₽ = 9 177,00 ₽;
   - средний чек: 437,00 ₽ = 437,00 ₽;
   - позиции: 33 = 33;
   - `CARD`: 9 177,00 ₽ = 9 177,00 ₽;
   - топ товаров и суммы строк: точное совпадение до копейки;
   - coverage: 21/21 = 100%.
5. Отдельно проверить точку «Строителей»: 402 `not_installed` - это инфраструктурная ошибка точки/приложения, а не ошибка парсера; в отчёте она должна быть видна как ошибка синхронизации, а не как 0 продаж без предупреждения.

## 8. Порядок выката

1. Исправить `MoneyScale` + `positionsOf` + все потребители.
2. Обновить и добавить тесты; прогнать backend/frontend тесты и build.
3. Выложить backend.
4. Проверить/выставить `money_scale = rub` для действующих точек.
5. Запустить Cloud backfill за затронутые периоды.
6. Сверить живые цифры в админке с Evotor Cloud.
7. Только после совпадения считать отчёты исправленными.

## 9. Критерий «10 из 10»

- Ни один чек не меняет денежный масштаб из-за дорогого товара.
- `POSITION_TAX` и другие сервисные транзакции никогда не попадают в товарные позиции.
- Все отчётные consumers используют один парсер позиций и один масштаб точки.
- Живой прогон 16.12.2026 по Багратиона даёт точное совпадение:
  **21 чек, 9 177,00 ₽, 33 позиции, 437,00 ₽ средний чек, 100% CARD**.
- Старые неверные данные пересчитаны backfill-ом, а не просто оставлены с новой логикой.

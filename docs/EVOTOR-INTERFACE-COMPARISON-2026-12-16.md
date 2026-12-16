# Сверка интерфейсов Evotor с документацией

Дата: 2026-12-16

Проверялись:
- `GET /employees`: https://developer.evotor.ru/docs/rest_employees.html
- `GET /stores`: https://developer.evotor.ru/docs/rest_stores.html
- `GET /stores/{store-id}/products`: https://developer.evotor.ru/docs/rest_api_get_store_products.html
- `GET /stores/{store-id}/documents`: https://developer.evotor.ru/docs/rest_api_get_store_documents.html
- Схемы документов: https://developer.evotor.ru/docs/rest_api_scheme_documents.html
- Старые типы: https://github.com/demossml/evoWorkNew/blob/main/packages/backend/src/evotor/types.ts

Записаны файлы:
- `docs/EVOTOR-CLOUD-V2-INTERFACES.ts` - проверенные интерфейсы текущего Cloud API V2.
- `docs/EVOTOR-LEGACY-V1-INTERFACES.ts` - исправленные legacy V1-интерфейсы в старом camelCase/transactions-формате.

## Главный вывод

Присланный интерфейс - это **старый V1/inventories-формат**:
- `transactions` на верхнем уровне документа;
- `closeDate`, `storeUuid`, `openUserUuid`, `shop_id`;
- `Transaction` с `PAYMENT`, `REFUND`, `REGISTER_POSITION`.

Текущая официальная документация Evotor Cloud - это **V2**:
- документ использует `id`, `close_date`, `store_id`, `close_user_id`, `time_zone_offset`;
- позиции, оплаты, скидки и фискальные данные находятся внутри `body`;
- верхнеуровневого `transactions` нет;
- `payments` в `SELL/PAYBACK` лежат как `[{ payment: {...} }]`;
- типов документов официально 18, а не тот список, который был в присланном интерфейсе.

Поэтому нельзя просто заменить V1-интерфейс на V2 без адаптера: текущий backend пока читает оба формата.

## Расхождения по интерфейсам

| Интерфейс | Что в присланном | Что в документации | Что сделано в проверенных файлах |
|---|---|---|---|
| `Employee` | `lastName`, `uuid`; нет `position` | `id`, `name`, `last_name?`, `patronymic_name?`, `position?` (есть в примере), `phone?`, `stores`, `role`, `role_id`, `user_id`, `created_at`, `updated_at`; `lastName`/`uuid` не указаны | В V2-файле добавлены `position?`, `id`; `lastName`/`uuid` помечены как legacy в V1-файле |
| `Document.type` | 14 уникальных значений; есть `PAYMENT`, дубль `CASH_INCOME`; нет 5 типов | 18 значений: `OPEN_SESSION`, `POS_OPEN_SESSION`, `CLOSE_SESSION`, `CASH_INCOME`, `CASH_OUTCOME`, `INVENTORY`, `ACCEPT`, `REVALUATION`, `WRITE_OFF`, `RETURN`, `OPEN_TARE`, `SELL`, `PAYBACK`, `BUY`, `BUYBACK`, `X_REPORT`, `Z_REPORT`, `CORRECTION` | Добавлены недостающие `POS_OPEN_SESSION`, `INVENTORY`, `REVALUATION`, `WRITE_OFF`, `OPEN_TARE`; `PAYMENT` убран из типов документа; `FPRINT` оставлен только как legacy |
| `Document` поля | `shop_id`, `storeUuid`, `closeDate`, `openUserUuid`, `transactions` | `id`, `close_date`, `store_id`, `close_user_id`, `time_zone_offset`, `session_id`, `session_number`, `device_id`, `user_id`, `version`, `body` | V2-интерфейс приведён к `close_date`/`store_id`/`body`; старые поля оставлены в legacy-файле с пометкой |
| `Document.body` | только `positions` | `body` зависит от типа: `OPEN_SESSION` пустой, `POS_OPEN_SESSION` (`session_number`, `receipt_number`, `document_number`), `CLOSE_SESSION` (`revenue`, `total`), `CASH_INCOME`/`CASH_OUTCOME`, `SELL`/`PAYBACK` (`positions`, `payments`, `result_sum`, `doc_discounts`), `CORRECTION` (`target`, `settlement_type`, `payments`, `positions`, ...) | Добавлены отдельные типы `body` для основных типов документов |
| `Payment` / `PaymentType` | `Transaction` с `paymentType`; `PaymentType` содержит `CARD` | V2 способ оплаты: `UNKNOWN`, `CASH`, `ELECTRON`, `ADVANCE`, `CREDIT`, `COUNTEROFFER`; `CARD` в V2 не указан | В V2-файле добавлен `Payment`/`PaymentEnvelope`; `CARD` оставлен только в legacy `PaymentTypeLegacy` |
| `Position` | `quantity`, `initial_quantity`, `sum`, `measure_name`, `product_name`, `product_id`, `price`, `tare_volume`, `alcohol_*`, `extra_keys` | V2 добавляет `parent_id`, `product_type`, `mark`, `result_price`, `result_sum`, `cost_price`, `tax`, `doc_distributed_discount`, `position_discount`, `attributes_choices`, `settlement_method`, `sub_positions`, `extra_keys[{extra_key:{...}}]` | Добавлен полный V2 `Position`; legacy `PositionLegacy` оставлен для старого формата |
| `ExtraKey` | плоский `{ identity, description, app_id }` | В V2 позиция использует `extra_keys: [{ extra_key: { identity, app_id, description } }]` | Добавлен `ExtraKeyEnvelope`; плоский вариант оставлен как legacy |
| `Counterparty` | нет `index`; `id`/`full_name` обязательные | `index` обязателен; `id?`, `full_name?`, `inn?`, `kpp?`, `phones?`, `addresses?`, `role`, `role_properties?` | Добавлен `index`; `id`/`full_name` сделаны optional |
| `Shop` | есть `uuid` | `id`, `name`, `address?`, `user_id`, `created_at`, `updated_at`; `uuid` в ответе `/stores` нет | `uuid` оставлен только как legacy |
| `ShopsResponse` | `extends Array<Shop>` + `paging` + `items` | Объект `{ items, paging }` | Исправлено на объект `{ items, paging }` |
| `Paging` | `next_cursor: string` | На последней странице `paging` пустой; `next_cursor` может отсутствовать | `next_cursor?` сделан optional |
| `Product` | `parentUuid`, `uuid`, `group`; нет `barcodes` | Есть `parent_id`, `barcodes?`; `uuid`/`group` в текущей схеме нет | Добавлены `parent_id`, `barcodes?`; `parentUuid`/`uuid`/`group` оставлены legacy |
| `ProductsResponse` | `paging` + `items` | Объект `{ items, paging }` | Проверено, совпадает по структуре |
| `SalesData`, `SalesInfo`, `SalesSummary`, `ShopQuery`, `SalesStats`, `IndexDocument` | Есть в старом файле | Не являются публичными схемами ответов Evotor Cloud; это внутренние DTO старого проекта | Оставлены как app-level/legacy DTO с пометкой |
| `Transaction` | Верхнеуровневый массив с `PAYMENT`, `REFUND`, `REGISTER_POSITION` | В V2 нет верхнеуровневого `transactions`; есть `body.positions`, `body.payments` | `TransactionLegacy` оставлен для V1; в V2 используются `Position` и `Payment` |

## Что важно для текущего приложения

- `backend/src/integrations/evotor/cash/cashParser.ts` уже поддерживает оба варианта:
  - V1 `transactions`;
  - V2 `body.positions` + `body.payments` + `result_sum` + `result_price`.
- `sales_receipts`/`sales_lines` считают продажами:
  - `SELL`;
  - `PAYBACK`;
  - `CORRECTION`, если `target` или `settlement_type` указывает на продажу/возврат.
- `BUY`, `BUYBACK`, `RETURN`, `INVENTORY`, `ACCEPT`, `REVALUATION`, `WRITE_OFF`, `OPEN_TARE`, `X_REPORT`, `Z_REPORT` не являются продажами в текущей аналитике.
- При следующем рефакторинге типов лучше переходить на `EVOTOR-CLOUD-V2-INTERFACES.ts`, а для старого `/api/v1/inventories` оставить отдельный legacy-адаптер.

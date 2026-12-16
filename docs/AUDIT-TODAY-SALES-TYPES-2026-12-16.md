# Аудит вкладки «Сегодня»: почему не все продажи подтягивались

Дата: 2026-12-16
Основание: жалоба на неполные продажи на «Сегодня»; проверка старых типов `evoWorkNew` и официальной документации Evotor.

## Проверка источников

- Официальная схема документов Эвотор:
  `https://developer.evotor.ru/docs/rest_api_scheme_documents.html`
  Подтверждённые типы:
  `OPEN_SESSION`, `POS_OPEN_SESSION`, `CLOSE_SESSION`, `CASH_INCOME`, `CASH_OUTCOME`,
  `INVENTORY`, `ACCEPT`, `REVALUATION`, `WRITE_OFF`, `RETURN`, `OPEN_TARE`,
  `SELL`, `PAYBACK`, `BUY`, `BUYBACK`, `X_REPORT`, `Z_REPORT`, `CORRECTION`.
  Тип `FPRINT` есть в старых типах `evoWorkNew`, но отсутствует в актуальном списке схемы документов — оставлен как legacy.
- Старые типы:
  `https://github.com/demossml/evoWorkNew/tree/main/packages/backend/src/evotor`
  Проверены `Document`, `DocumentBody`, `Transaction`, `EvotorDocumentType`:
  - старый v1-документ использует `transactions` и `body.positions`;
  - поля могут быть `close_user_id`, `openUserUuid`, `session_id`, `session_number`;
  - `Transaction.type`: `PAYMENT`, `REFUND`, `REGISTER_POSITION`, `CASH_INCOME`, `CASH_OUTCOME`, `FPRINT_Z_REPORT`;
  - официальная v2-схема документов использует `body.positions`, `body.payments`, `body.result_sum`, `body.target` для `CORRECTION`.

## Найденные причины

### 1. Поддержка только v1-поля `transactions`
`cashParser`, `analytics/v2/ingest` и `SellHandler` ожидали в основном `doc.transactions`.
Документ в формате официальной схемы с `body.positions` / `body.payments` / `body.result_sum`:
- не давал разбивку оплаты в `cash_operations` (cash/card = 0);
- мог дать 0 позиций в `sales_lines` из-за фильтра по `tx.type`;
- не учитывал `result_sum`/`result_price` и `product_name`.

### 2. `POS_OPEN_SESSION` не входил в обрабатываемые кассовые типы
В `CASH_DOC_TYPES` и `cashBackfill` не было `POS_OPEN_SESSION` — открытие смены в ККТ терялось, смена могла оставаться без `opened_at`.

### 3. `CORRECTION` (чек коррекции) не обрабатывался
`PollService` помечал `CORRECTION` как business-документ, но `processDocument` сразу выходил:
`if (type !== 'SELL' && type !== 'PAYBACK') return`.
В результате чек коррекции с `target: SELL/PAYBACK` не попадал в `sales_receipts` и `cash_operations` и мог зависать в `evotor_docs` со статусом `RECEIVED`.

### 4. `REFUND`-транзакции и старые snake_case-поля
- PAYMENT-фильтр не принимал `REFUND`;
- не читались `close_user_id`, `open_user_uuid`, `base_document_id` и `product_name`.

### 5. Исторический backfill не дозаполнял продажи
`POST /analytics/v2/cash/backfill` вызывал `backfillCashDocuments` без `includeSales: true`.
Даже после загрузки кассовой истории `sales_receipts` оставались неполными.
Также фильтр типов backfill не включал `POS_OPEN_SESSION` и `CORRECTION`.

## Что исправлено

- Добавлен `backend/src/integrations/evotor/documentTypes.ts`:
  - полный список типов документов;
  - `effectiveSalesType(doc)` для `SELL`, `PAYBACK` и `CORRECTION` по `body.target`/`settlement_type`;
  - нормализация `POS_OPEN_SESSION` как открытия смены.
- `cashParser`:
  - читает `body.positions`, `body.payments`, `body.result_sum`, `result_sum`, `result_price`;
  - поддерживает `PAYMENT`, `REFUND`, `REGISTER_BILLS` и v2 `body.payment` (`CASH`, `CARD`, `ELECTRON`, `SBP`);
  - читает `close_user_id`, `open_user_uuid`, `base_document_id`, `product_name`;
  - `session_number` теперь принимает число из `body.session_number`;
  - `POS_OPEN_SESSION` создаёт смену `OPEN_SESSION`;
  - `CORRECTION` с target `SELL`/`PAYBACK` обрабатывается как продажа/возврат.
- `analyticsV2/ingest`:
  - тип продажи определяется через `effectiveSalesType`;
  - позиции берутся через `positionsOf(txs)` (включая `body.positions`);
  - учитываются `result_sum`, `result_price`, `product_name`.
- `SellHandler`:
  - fallback на `body.positions`, если `transactions` отсутствует или пуст;
  - добавлены `product_name`, `body.result_sum`, `body.base_document_id`.
- `PollService`:
  - `CORRECTION` нормализуется и проходит loyalty/stock/sales/cash-путь с effective-типом.
- `cashBackfill`:
  - типы `POS_OPEN_SESSION` и `CORRECTION`;
  - sales-документы дозаполняются при `includeSales`.
- `POST /analytics/v2/cash/backfill`:
  - теперь передаёт `includeSales: true`, чтобы исторический backfill заполнял и `sales_receipts`.
- `analyticsV2/backfill`:
  - raw-backfill включает `CORRECTION`.

## Проверка

Добавлен `backend/src/__tests__/today-sales-types.test.ts`:
- v2 `body.positions` + `body.payments` + `body.result_sum` → продажа, строки, cash/card разбивка;
- `PAYBACK` с `REFUND` и `base_document_id`;
- `POS_OPEN_SESSION` → открытая смена и номер смены;
- `CORRECTION` с `target: SELL` → продажа.

Результаты:
- Backend typecheck OK.
- Backend tests: **219 файлов, 1551 тест, 0 падений**.
- Frontend в этом исправлении не менялся.

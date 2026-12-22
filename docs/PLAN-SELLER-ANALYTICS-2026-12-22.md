# План отчёта по продавцам в аналитике

Дата: 2026-12-22

Основание: запрос владельца добавить в аналитику отчёт по продавцам с метриками:
- количество позиций;
- количество позиций с десертами;
- количество новых карт;
- и дополнительными стандартными метриками.

Статус: план; код и миграции ещё не менялись.

## 1. Что уже есть

- `backend/src/modules/agent/salesSellers.ts` - уже считает рейтинг продавцов для Agent API:
  - выручка/возвраты/средний чек;
  - количество чеков;
  - десерты по регулярному выражению по названию категории/товара;
  - продажи с картой лояльности и оплата банковской картой;
  - `unattributed` и `attributionCoveragePct`.
- `GET /api/agent/v1/sales/sellers` - Agent API.
- `GET /api/external/v1/sales/sellers` - внешний API для агента-секретаря.
- `backend/src/modules/admin/analyticsV2/` - отдельный слой аналитики для админки.
- `frontend-admin/src/analytics2/` - вкладки аналитики (`PeaksTab`, `CashTab` и т.п.).
- `sales_receipts`, `sales_lines`, `cash_operations`, `cash_shifts`, `staff_device_link`, `staff_members` уже используются для атрибуции продавца.
- Есть тест `backend/src/__tests__/agent-sales-sellers.test.ts`.

Важно: текущий рейтинг **не считает количество позиций** (только `salesCount` = чеки), не содержит `позиции с десертами` как отдельную метрику и **не может считать новые карты по продавцу**, потому что при регистрации карты не сохраняется продавец/точка/канал.

## 2. Определения метрик

Перед реализацией нужно зафиксировать единые определения, чтобы цифры не расходились между API и UI.

### Основные (запрос владельца)
| Метрика | Код поля | Определение |
|---|---|---|
| Количество позиций | `itemsQty` | Сумма `sales_lines.qty` по чекам `SELL` минус возвраты `PAYBACK` (net units). Для gross отдельно `itemsQtyGross` |
| Количество строк-позиций | `positionsCount` | Количество строк `sales_lines` (без учёта qty). Нужно, если под «позициями» понимаются строки чека |
| Позиции с десертами | `dessertQty` | Сумма `qty` по строкам, у которых товар/категория помечены как десерт |
| Строки с десертами | `dessertPositionsCount` | Количество строк с десертами |
| Новые карты | `newCardsCount` | Количество карт, созданных за период (не повторная регистрация существующего телефона) |
| Новые карты продавца | `newCardsAttributedCount` | Новые карты, где при регистрации сохранён продавец/точка/канал |
| Новые карты без атрибуции | `newCardsUnattributedCount` | Новые карты без продавца (PWA/самостоятельная регистрация/старые данные) |

### Дополнительные стандартные метрики продавца
| Метрика | Код | Формула / смысл |
|---|---|---|
| Количество чеков | `salesCount` | `SELL`-чеки |
| Выручка | `sellRevenueKop` | Сумма `net_kop` по `SELL` |
| Возвраты | `refundKop` | Сумма возвратов |
| Итоговая выручка | `totalSalesKop` | SELL минус PAYBACK |
| Средний чек | `avgCheckKop` | `sellRevenueKop / salesCount` |
| Позиций на чек | `itemsPerCheck` | `itemsQty / salesCount` |
| Чеков с десертом | `checksWithDessert` | Число чеков, где есть хотя бы 1 десерт |
| Доля чеков с десертом | `dessertAttachPct` | `checksWithDessert / salesCount` |
| Доля десертов в позициях | `dessertQtySharePct` | `dessertQty / itemsQty` |
| Выручка десертов | `dessertSalesKop` | Сумма по строкам десертов |
| Доля десертов в выручке | `dessertRevenueSharePct` | `dessertSalesKop / totalSalesKop` |
| Чеков с картой лояльности | `cardSalesCount` | Чеки с `sales_receipts.card_id` |
| Доля чеков с картой | `cardSalesSharePct` | `cardSalesCount / salesCount` |
| Выручка с картой | `cardSalesKop` | Сумма чеков с картой |
| Наличные | `cashSalesKop` | `cash_operations.cash_kop` |
| Банковская карта | `bankCardSalesKop` | `cash_operations.card_kop` |
| СБП/QR | `qrSalesKop` | по каналу оплаты, если данные доступны |
| Новые карты на 100 чеков | `newCardsPer100Checks` | `newCardsAttributedCount / salesCount * 100` |
| Конверсия новых карт в первую покупку | `newCardFirstPurchasePct` | карты с первым чеком в периоде / новые карты |
| Чашки/напитки | `cupsQty` | `sales_receipts.cups` / `sales_lines` по drink-флагам |
| Доля возвратов | `refundRatePct` | `refundKop / sellRevenueKop` |
| Скидки | `discountKop` | `sales_receipts.discount_kop` |
| Доля скидочных чеков | `discountChecksPct` | чеки с `discount_kop > 0` / `salesCount` |
| Часы смены | `shiftHours` | по `cash_shifts` / табелю |
| Выручка в час | `revenuePerHour` | `totalSalesKop / shiftHours` |
| Чеков в час | `checksPerHour` | `salesCount / shiftHours` |
| Топ-товар | `topProduct` | максимальная выручка/количество по строкам |
| Топ-категория | `topCategory` | аналогично |
| UPT / допродажа | `itemsPerCheck`, `addonAttachPct` | по строкам и модификаторам, если есть |
| Атрибуция | `attributionCoveragePct` | доля выручки с известным продавцом |
| Доля неизвестного продавца | `unattributedSalesKop`, `unattributedPct` | не терять продажи без продавца |

## 3. Главный разрыв: новые карты сейчас не атрибутируются

Сейчас:
- карта создаётся при `ensureCard()` / `registerByPhone()` / guest-регистрации;
- `users` хранит `created_at`, `card_id`, `phone`, `pd_consent_*`;
- **нет полей**: кто создал карту, на какой точке, с какого устройства/канала.

Поэтому «новые карты по продавцу» нельзя честно посчитать из существующей БД.

### Что добавить
Новая миграция (следующий номер после `162_external_api`, ориентир `163_card_issuances`):

```text
card_issuances
  id
  user_id
  card_id
  created_at
  store_uuid
  employee_uuid
  staff_id
  device_uuid
  source          -- kassa_apk | pwa | telegram | vk | admin | import
  is_guest_card   -- auto-created card without phone/consent
  created_by      -- external_key_id / admin user id, nullable
```

Либо, если не хотим отдельную таблицу:
```text
users.card_created_at
users.card_source
users.card_store_uuid
users.card_employee_uuid
users.card_staff_id
users.card_device_uuid
```
Но отдельная таблица лучше: одна карта может быть перевыпущена/перепривязана, история не теряется.

### Где записывать
- `POST /api/loyalty/customers/register` / `registerByPhone`:
  - принимать `storeUuid`, `employeeUuid`, `deviceUuid`, `source`;
  - при `created=true` писать `card_issuances`;
  - при повторной регистрации существующего телефона новую карту не считать.
- APK/касса: при регистрации нового гостя по телефону передавать продавца/точку/устройство.
- PWA/Telegram/VK: писать `source`, `storeUuid` (если известна), продавец = null.
- Admin/manual: писать `created_by`.
- Гостевые авто-карты `ensureGuest()`:
  - писать с `is_guest_card=1`;
  - в отчёт по продавцам **не включать** в «новые карты» по умолчанию или показывать отдельной метрикой `newGuestCards`.

### Исторические данные
- для старых карт нет продавца и точки;
- можно заполнить только `created_at` из `users.created_at`;
- `store_uuid` можно предположить по первому чеку `sales_receipts.card_id`, но это не продавец;
- в API и UI явно показывать:
```text
Новые карты: 12 (атрибутировано 3, без продавца 9)
```
Нельзя задним числом приписывать старые карты продавцу.

## 4. Десерты: убрать зависимость от регулярного выражения

Сейчас `DESSERT_RE` ищет слова в `category_name + product_name`.
Риски:
- ложные срабатывания: «сладкий» в названии напитка, «десертный» сироп;
- не попадут десерты с нестандартным названием;
- нельзя управлять в админке.

### Что сделать
1. Добавить явный признак:
```text
products.is_dessert INTEGER NOT NULL DEFAULT 0
```
или `product_kind` (`drink | food | dessert | retail | other`).
2. В админке товара добавить чекбокс «Десерт».
3. Для старых данных:
- первичный бэкфилл по категориям `Десерты`, `Выпечка`, `Сладкое`;
- fallback по `DESSERT_RE` только как временный;
- в отчёте показывать `dessertSource`/`dessertCoveragePct`.
4. Считать десерты по `sales_lines` только для основных товаров, не для модификаторов/добавок.

## 5. API

### 5.1. Админский отчёт
Добавить в `backend/src/modules/admin/analyticsV2/`:
```text
GET /api/admin/analytics/v2/sellers
```
Параметры:
```text
storeUuid       обязателен или список
from / to       период (ISO/local day)
month           совместимый alias (YYYY-MM)
sellerKey       фильтр по продавцу
categoryId      опционально
granularity     day | week | month
```
Ответ:
```json
{
  "ok": true,
  "storeUuid": "...",
  "from": "2026-12-01",
  "to": "2026-12-31",
  "timezone": "Europe/Moscow",
  "definitions": { ... },
  "totals": { ... },
  "sellers": [
    {
      "rank": 1,
      "sellerKey": "emp-1",
      "sellerName": "Иван",
      "salesCount": 120,
      "sellRevenueKop": 4500000,
      "sellRevenueRub": 45000,
      "refundKop": 120000,
      "totalSalesKop": 4380000,
      "avgCheckKop": 37500,
      "itemsQty": 340,
      "positionsCount": 310,
      "itemsPerCheck": 2.83,
      "dessertQty": 42,
      "dessertPositionsCount": 40,
      "dessertSalesKop": 890000,
      "dessertQtySharePct": 12.4,
      "dessertAttachPct": 28.3,
      "cardSalesCount": 70,
      "cardSalesSharePct": 58.3,
      "cardSalesKop": 2600000,
      "bankCardSalesKop": 1700000,
      "cashSalesKop": 1500000,
      "newCardsCount": 8,
      "newCardsAttributedCount": 5,
      "newCardsUnattributedCount": 3,
      "newCardsPer100Checks": 4.2,
      "attributionCoveragePct": 96.0
    }
  ],
  "unattributed": { ... },
  "coverage": {
    "attributionCoveragePct": 96.0,
    "newCardsAttributionCoveragePct": 62.5
  }
}
```

### 5.2. Уже существующие endpoints
- `GET /api/agent/v1/sales/sellers` - расширить теми же полями;
- `GET /api/external/v1/sales/sellers` - автоматически получит новые поля, если он вызывает тот же `sellerSalesRating`;
- scope: `analytics:read` (и/или `sales:read` для agent API);
- `storeUuid` обязателен и ограничен `storeUuids` ключа.

### 5.3. Дополнительно
- `GET /api/admin/analytics/v2/sellers/:sellerKey` - детализация по дням/категориям/топ-товарам;
- `GET /api/admin/analytics/v2/sellers/export?format=csv` - выгрузка;
- `GET /api/external/v1/...` - через существующий шлюз, без обхода scopes.

## 6. UI в админке

В `frontend-admin/src/analytics2/`:
- новая вкладка `SellersTab` в `Analytics2.tsx`;
- фильтры: точка, период (`from/to` или месяц), продавец;
- KPI сверху:
  - продажи/выручка;
  - позиции;
  - десерты (шт/доля);
  - новые карты (всего/атрибутировано);
  - покрытие атрибуции.
- таблица:
```text
# | Продавец | Чеков | Позиций | Поз/чек | Десерты шт | Десерты % | Новые карты | Карты % | Выручка | Средний чек | Возвраты | Наличные | Карта | Банк.карта
```
- сортировка по колонкам;
- раскрытие строки: топ-товары, десерты, новые карты, временной график;
- строка «Без продавца» отдельно, чтобы не терять данные;
- на мобильном - карточки продавцов;
- пустое состояние: «За период нет продаж»;
- предупреждение, если `newCardsUnattributedCount > 0`: «Часть карт создана без продавца (PWA/старая регистрация)».

## 7. Источники данных и SQL

Использовать существующие таблицы:
- `sales_receipts` - чеки, возвраты, `net_kop`, `card_id`, `closed_at`, `device_uuid`, `session_id`;
- `sales_lines` - `qty`, `sum_kopecks`, `product_id`, `name_snapshot`;
- `cash_operations` - `employee_uuid`, `employee_name_snapshot`, `cash_kop`, `card_kop`;
- `cash_shifts`, `staff_device_link`, `staff_members`, `evotor_employees` - fallback атрибуции;
- `products` + `categories` - `is_dessert`, категория, название;
- `users` - `created_at`, `card_id`;
- новая `card_issuances` - новые карты по продавцу/точке/каналу;
- `staff_members` - справочник продавцов.

Правила:
- `SELL` и `PAYBACK` учитывать в net-метриках;
- gross-метрики (`itemsQtyGross`, `salesCountGross`) - отдельно, если нужны;
- товар без продавца не выбрасывать: складывать в `unattributed`;
- метрики по позициям считать через `sales_lines`, привязанные к `sales_receipts`;
- не дублировать строки при join: сначала агрегировать чеки, отдельно строки, отдельно карты, потом складывать по `sellerKey`.

## 8. Тесты и приёмка

### Backend
- `agent-sales-sellers.test.ts` расширить:
  - `itemsQty`, `positionsCount`, `itemsPerCheck`;
  - десерты: qty/строки/выручка/attach%;
  - возвраты уменьшают qty/выручку;
  - `newCardsCount`, атрибутированные/неатрибутированные;
  - повторная регистрация телефона не создаёт новую карту;
  - `unattributed` не теряет продажи;
  - месяц/таймзона/границы периода;
  - seller fallback по `staff_device_link`;
  - чужая точка и чужой seller -> пусто/403;
  - scope `analytics:read` / `sales:read`.
- миграция `card_issuances`: обратная совместимость, старые карты не ломают;
- тест на `is_dessert` и fallback;
- тест внешнего API `/api/external/v1/sales/sellers`.

### Frontend-admin
- `SellersTab` рендер, сортировка, пустое состояние, mobile;
- `newCardsUnattributed` предупреждение;
- ошибка API/повтор;
- экспорт CSV.

### Приёмочные критерии
- В админке есть отчёт по продавцам за выбранный период и точку.
- Для каждого продавца видны:
  - количество позиций;
  - количество позиций/строк с десертами;
  - новые карты (всего и атрибутированные);
  - выручка, чеки, средний чек, стоимость/доля десертов, карты, возвраты.
- Продажи без продавца видны отдельной строкой.
- Новые карты по продавцу считаются только после появления `card_issuances`; старые данные помечены как без атрибуции.
- Старые отчёты, API и APK не сломаны.

## 9. Этапы реализации

1. **Решения владельца**
   - «количество позиций» = `qty` или число строк? Рекомендую показывать обе метрики.
   - считать ли гостевые авто-карты новыми картами? Рекомендую `newCards` = только карты после регистрации/согласия, гостевые отдельно.
   - обязателен ли `is_dessert` или пока regex fallback?
2. **Миграция `163_card_issuances`** + запись `card_issuances` в `customers.ts`/`devices/routes.ts` + проброс `storeUuid/employeeUuid/deviceUuid/source` из APK/PWA.
3. **Продуктовый флаг `is_dessert`** + бэкфилл категорий.
4. **Backend** `salesSellers.ts`: новые агрегаты, новый admin endpoint, расширение agent/external.
5. **Frontend-admin** `SellersTab`.
6. **Тесты, миграции, сборка, деплой backend → frontend-admin**.
7. **Проверка на проде** на текущем месяце + сверка с ручной выборкой по одному продавцу.

## 10. Риски

- Исторические новые карты нельзя корректно распределить по продавцам - только показать отдельно.
- Десерты по regex могут давать ложные срабатывания - нужен явный `is_dessert`.
- Продажи без `employee_uuid` могут иметь fallback по смене/устройству; качество зависит от заполнения справочников.
- Нельзя смешивать `salesCount` (чеки) и `itemsQty` (позиции) - в UI и API подписать явно.
- `PAYBACK` должен уменьшать net-метрики, но gross-продажи/возвраты лучше показывать отдельно.
- Любые изменения APK/кассы для передачи продавца при создании карты - отдельный релиз APK.

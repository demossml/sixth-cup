# PHASE 0 — baseline перед правилами групп (касса-safe)

Дата: 2026-12-04. HEAD: `34b80da` (`main`). Серия: `PROMPTS-GROUP-RULES-CASHIER-SAFE-SEQUENTIAL`.

Дерево: грязное только посторонними файлами — удалённый `IMPLEMENTATION-BARISTA-BACKEND-PWA-REPORT.md`,
неотслеживаемые `AUDIT_6_7_COFFEE.zip` и `AUDIT_6_7_COFFEE/`. Кода серии ещё нет.

Метод: read-only. Касса-эндпоинты публичные (`/catalog`, `/products/:id/configuration`), поэтому снимались
и с dev-копии БД (локальный сервер), и с прода (`https://app.67coffee.ru`) обычным GET.

## 1. Что реально читает APK

Исходников APK в этом репозитории нет (в `~/Downloads` только сборки, последняя —
`evotor-app-5.3.3-preorder-queue-v162.apk`). Контракт берём из документов:

- `ANDROID_INTEGRATION_CONTRACT.md:138` — каталог: `products[].toppings[].evotorUuid` (ключ есть всегда,
  может быть `null`), `toppings[].available`, `toppings[].groupKey`, `products[].isModifier`, `products[].hideFromMenu`;
- `ANDROID_INTEGRATION_CONTRACT.md:156-164` — `milk` = `null` или `{required, byProductId}`;
  `additions` = `null` или `{required, byProductId}`; «в `additions` не бывает `groupKey='milk'`»;
- `docs/DEVICES-PRODUCT-CONFIGURATION.md` §3 — форма ответа `/configuration`;
- `docs/DEVICE-CATALOG-API.md` — описание toppings каталога.

### Замороженный набор ключей (contract freeze set)

`GET /api/devices/catalog` → `products[]`:

```
articleNumber, categoryId, categoryName, choiceSchemeId, config, countsAsCup, description,
evotorUuid, featured, freeEligible, groupId, hideFromMenu, id, imageUrl, isGroup, isModifier,
milk, milkSchemeId, name, notReadyReason, parentProductId, price, priceRub, productId, recipe,
recipeText, sellable, sizeUnit, sizeValue, sortOrder, toppings, upsell, variantLabel,
variantSort, volumeSchemeId, volumes
```

`products[].toppings[]`:

```
id, productId, name, price, priceRub, groupKey, evotorUuid, required, maxCount,
isDefault, zeroOption, available, notReadyReason
```

`products[].volumes[]` (SKU-путь): `itemId, productId, label, sizeValue, sizeUnit, price, isDefault, sortOrder`.
Каталог кладёт объёмы через `volumesForCard` — при отсутствии SKU это объёмы схемы (`itemId` = id позиции схемы).

`GET /api/devices/products/:id/configuration`:

```
ok, schemaVersion(=1), storeUuid, [storeUuidResolved], productId, generatedAt,
volumes, milk, choices, additions, configErrors
```

- `volumes[]`: `productId, evotorUuid, name, label, sizeValue, sizeUnit, priceRub, available`
- `milk`: `{ required, byProductId: { "<skuId>": { schemeId, options[] } } }`,
  option: `id, productId, label, evotorUuid, isDefault, isFree, sendToReceipt, sortOrder, available, notReadyReason`
- `choices`: `{ required, byProductId: { "<skuId>": { schemeId, title, options: [{ id, label, isDefault }] } } }`
- `additions`: `{ required, byProductId: { "<skuId>": { schemeId, options[] } } }`,
  option: `id, productId, name, groupKey, evotorUuid, priceRub, required, maxCount, isDefault, zeroOption, available, sendToReceipt`

Разница каталог↔configuration, которую нельзя терять: в каталоге у опции есть `price` и `notReadyReason`,
но нет `sendToReceipt`; в configuration есть `sendToReceipt`, но нет `price`/`notReadyReason`.

## 2. Runtime-снимки

### 2.1 dev, товар 185 «Капучино» (схема 27, молоко 1, объёмы 2)

Локальный сервер на копии `data/sixth-cup.db` + одна тестовая точка (`store-base-1`) со связями
`product_store_links` (в исходной dev-БД связей и точек нет — 0 строк).

`/catalog` → `toppings` (3 шт., легаси-путь схемы):

```json
{"id":49,"productId":182,"name":"Корица-…","price":20,"priceRub":20,"groupKey":"sprinkle",
 "evotorUuid":"u-182","required":false,"maxCount":1,"isDefault":false,"zeroOption":false,"available":true}
```

`/configuration` → `additions.byProductId["185"].schemeId = 27`, 3 options с теми же полями
(+`sendToReceipt:true`), `additions.required = false`; `milk.required = true` (3 варианта, «Обычное молоко»
`isFree` + `isDefault`); `choices: null`; `configErrors: []`.

### 2.2 dev, тот же товар с галкой группы (категория 4) — новая модель

Добавлена одна связь `product_addon_categories(185, 4)` в копии БД (в рабочей dev-БД связей 0):

- `/catalog` → 6 toppings, `groupKey:"4"`, `id: -3000042…-3000047`, `required:false`, `maxCount:1`,
  `isDefault:false`, `zeroOption:false`;
- `/configuration` → те же 6 опций, **но `schemeId` остался `27`** (поле не обнуляется, когда работает
  категорийный путь) — это надо учитывать в contract-тестах.

### 2.3 прод (реальные данные, без изменений)

`GET https://app.67coffee.ru/api/devices/catalog`:

- `products`: 97, из них с непустыми `toppings` — **19**, с `milk` — **3**;
- пример (`products[0]`, «Американо 200 мл»): 29 toppings, `groupKey` ∈ `{"12","2","3"}`,
  `id` отрицательные (`-3000120`), `evotorUuid` реальные uuid точки → **категорийный путь уже в проде**;
- `addonCategoryIds: [3]`, `features: {"serverCatalog": false}`.

`GET /api/devices/products/1/configuration?storeUuid=2026`:

- `volumes`: 3 (200/300/400 мл, `label` заполнен, uuid на месте) — SKU-путь живой;
- `additions`: `required:false`, `byProductId` для **1, 2, 3** (все SKU карточки), по 29 options,
  `schemeId: null` → галки групп размножены на размеры, как и задумано;
- `milk: null`; `configErrors: []`;
- `choices`: `{required:true, byProductId:{… "schemeId":2, "title":"Сахар", options:["С сахаром","Без сахара"]}}`
  → **обязательный одиночный выбор уже реализован отдельной сущностью `choice_schemes`**.

## 3. Counts

| Метрика | dev | прод |
|---|---|---|
| products | 15 | 97 в `/catalog` (в БД больше: часть скрыта/пауза) |
| products c `modifier_scheme_id` | 2 (185, 186) | 40 (замер до серии, SQL недоступен с этой машины) |
| products c `milk_scheme_id` | 2 | 3 карточки отдают `milk` в `/catalog` |
| products c `volume_scheme_id` | 3 (45, 185, 186) | 6 (замер до серии) |
| строк `product_addon_categories` | 0 | ≥ 19 карточек с допами (по `/catalog`), точное число строк неизвестно |
| строк `product_addon_groups` | 0 | неизвестно |
| `addon_groups` | 4 | — |
| `categories` | 5 | — |

Прод-SQL с этой машины недоступен (прод — отдельный сервер Mini, ssh-доступа в окружении нет),
поэтому прод-числа — из публичного API. Точные SQL-counts до/после будут сняты на проде агентом Mini.

## 4. Что УЖЕ есть из требуемого серией (важно, чтобы не дублировать)

1. `addon_groups` **уже имеет** `selection_mode`, `min_select`, `max_select`, `zero_label`
   (миграции `addon_groups`: `selection_mode TEXT DEFAULT 'multiple'`, `min_select INTEGER DEFAULT 0`,
   `max_select INTEGER DEFAULT 1`, `zero_label TEXT`).
2. Эти правила применяются **только** в легаси-пути групп: `src/modules/catalog/groupOptions.ts:78-92`
   (`maxCount = max_select`, `required = min_select > 0`, `zero-option` по `zero_label`).
3. Категорийный путь (`src/modules/catalog/categoryAddons.ts` → `categoryAddonToppings`) правил **не знает**:
   в снимке 2.2 `required:false`, `maxCount:1`, `isDefault:false`, `zeroOption:false` для всех опций.
4. Обязательность «1 из 1» в проде закрыта `choice_schemes` (сахар на Американо), а не допами.
5. Валидация заказа уже учитывает `maxCount` и «single» группы: `src/modules/orders/pricing.ts:245-258`.
6. `categories` полей правил не имеет: `id, name, sort_order, available, created_at, updated_at, parent_id, decaf_filter`.

## 5. Наблюдения, влияющие на дизайн следующих фаз (без правок в PHASE 0)

1. Где хранить `min/max/mode`: либо `ALTER TABLE categories` (additive), либо `category_option_rules`.
   Решение — в PHASE 1; оба варианта не трогают `addon_groups`.
2. В `configuration.additions` поле `schemeId` остаётся от легаси-поля даже при категорийном пути —
   менять нельзя (APK читает), но в contract-тест это надо внести как «как есть».
3. Объёмы: `/catalog` умеет фолбэк на схему, `/configuration` — только SKU. На dev 185 из-за этого
   каталог показывает 3 объёма, конфигурация — 1 базовый. Это существующее расхождение, не регресс.
4. `milk` в `/catalog` — массив вариантов, в `/configuration` — объект `{required, byProductId}`.
   Обе формы читаются APK; менять нельзя.
5. Отдельной ручки «принять выбор кассы» (min/max) в devices нет: ограничения — только в `/configuration`
   и в `orders/pricing` (не в APK-эндпоинте). Значит PHASE 3 = флаги + admin-валидация + серверный clamp.

## 6. HOW TO REPRODUCE

```bash
cd backend
cp data/sixth-cup.db /tmp/base67.db
sqlite3 /tmp/base67.db "INSERT OR IGNORE INTO evotor_stores(store_uuid,name,sync_enabled) VALUES('store-base-1','Точка baseline',1);
  INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid,enabled) VALUES (185,'store-base-1','u-185',1),(182,'store-base-1','u-182',1);"
DB_PATH=/tmp/base67.db PORT=4599 npx tsx src/index.ts
curl -s "http://localhost:4599/api/devices/catalog?storeUuid=store-base-1"
curl -s "http://localhost:4599/api/devices/products/185/configuration?storeUuid=store-base-1"
curl -s "https://app.67coffee.ru/api/devices/catalog"
curl -s "https://app.67coffee.ru/api/devices/products/1/configuration?storeUuid=2026"
```

## 7. WHAT I DID NOT DO

- Не менял код, миграции, данные, `.env`.
- Не писал в прод и не делал POST на dev.
- Не трогал loyalty/poll/фискализацию, не дропал таблицы.
- Деплой и push не выполнял.

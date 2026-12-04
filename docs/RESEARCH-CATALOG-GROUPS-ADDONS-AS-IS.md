# RESEARCH: каталог / группы / добавки — as-is

HEAD: `2493248` · Дата: 2026-12-04 · Режим: только чтение (исходники, миграции, SELECT по dev-БД).
Код не менялся, миграции не писались, БД не изменялась, деплой/push не выполнялись.
Dev-сервер не поднимался намеренно: его старт применяет миграции, то есть меняет БД.

## 0. Executive summary

Каталог устроен на двух независимых «группах»: (1) **каталоговая группа/папка** — `products` с `is_group=1` и
`parent_product_id`, которая уезжает в Эвотор как папка с `parentUuid` на точке; (2) **группа добавок** — строка
`addon_groups` с текстовым ключом, которая задаёт секцию опций в карточке/на кассе.

Галка группы на товаре сегодня — это **две сущности**: JSON `products.visible_addon_groups` (легаси-фильтр) и
таблица связей `product_addon_groups` (появилась в коммите `2493248`). При чтении опций работает
`addonOptionsForProduct()`: **если у товара есть связи — опции собираются из состава групп** (`modifiers.group_key`);
**если связей нет — из легаси-схемы** (`modifier_schemes` / `modifier_scheme_options`, иначе `modifier_scheme_items`).

Прямой ответ на вопрос владельца: **в текущем HEAD галка «Сиропы» подтягивает все товары группы**, а не только
фильтрует опции схемы — но **только если галка сохранена через `POST /products/:id/option-groups`** (кнопка
«Сохранить группы» в карточке). Если галку писать старым путём (`POST /products` с `visibleAddonGroups`, или через
`POST /product-groups`), создаётся только JSON-фильтр: состав продолжает браться из схемы, и при пустой схеме
секция окажется пустой.

Состав группы = `modifiers` с тем же `lower(group_key)`; цена = цена товара-зеркала в категории «Добавки»,
uuid — из `product_store_links` на конкретной точке.

## 1. Карта таблиц

Поля — из `PRAGMA table_info` живой dev-БД (`backend/data/sixth-cup.db`). UUID-колонок у групп добавок нет.

| Таблица | Ключевые колонки (факт) | UUID / parent | Кто пишет | Кто читает |
|---|---|---|---|---|
| `categories` | `id` PK, `name`, `parent_id`, `sort_order`, `available`, `decaf_filter` | — / `parent_id` (локальный) | admin `/categories` | directory, каталог, `resolveAddonsCategoryIds` |
| `products` | `id` PK, `name`, `price`, `available`, `evotor_uuid`, `category_id`, `is_group`, `parent_product_id`, `group_id`, `modifier_scheme_id`, `milk_scheme_id`, `volume_scheme_id`, `choice_scheme_id`, `visible_addon_groups` | `evotor_uuid` (легаси) / `parent_product_id` | admin `/products`, `/product-groups` | catalog, configuration, PWA, orders |
| `product_groups` | `id` PK, `name`, `modifier_scheme_id`, `visible_addon_groups`, `category_id` | — | admin `/product-groups` | `effectiveSchemeId`, `effectiveVisibleGroups` |
| `product_store_links` | `product_id`, `store_uuid`, `evotor_uuid`, `enabled` | **UUID на точке** | синк Эвотра, admin stores | каталог (`uuidByProduct`), `parentUuidFor`, PWA `sellableProducts` |
| `evotor_products` | `product_id`, `store_uuid`, `evotor_uuid`, `raw_json` | UUID + зеркало облака | `ProductPushService` | синк/диагностика |
| `product_store_availability` | `product_id`, `store_uuid`, `available` | — | admin availability | **только PWA** (`guestMenuConfig`, `directory`) |
| `addon_groups` | `key` TEXT PK, `label`, `sort_order`, `active`, `selection_mode`, `icon_key`, `zero_label`, `is_addon`, `min_select`, `max_select` | **нет UUID** | admin `/addon-groups*`, `ensureAddonGroup`, миграции | admin, `optionsFromGroups`, `loadGroupMeta`, `filterToppings` |
| `modifiers` | `id` PK, `name`, `price`, `group_key` TEXT, `available`, `linked_product_id` → `products.id`, `sort_order` | — | admin `/modifiers` | `modifiersOfGroup`, `buildCatalogToppingsRaw` |
| `modifier_schemes` | `id`, `name` | — | admin `/modifier-schemes` | `effectiveSchemeId`, билдеры |
| `modifier_scheme_options` | `id`, `scheme_id`, `kind`(product/zero/modifier), `product_id`, `modifier_id`, `group_key`, `required`, `max_count`, `price_override` | — | admin `/modifier-schemes`, `replaceSchemeOptions` | `buildCatalogToppingsRaw` (канон) |
| `modifier_scheme_items` | те же + `zero_option`, `name_override` | — | только легаси/тесты | `loadSchemeItems` — читается, если options пуст |
| `product_addon_groups` | `product_id` → `products.id` ON DELETE CASCADE, `group_key` TEXT, `sort_order` | — | `POST /products/:id/option-groups`, `POST /products` (синк) | `addonGroupKeysForProduct` |
| `milk_schemes` / `milk_scheme_variants` | `id`, `name`, `active` / `scheme_id`, `product_id`, `label`, `is_free`, `send_to_receipt` | — | admin `/milk-schemes` | configuration, каталог, PWA |
| `volume_schemes` / `volume_scheme_items` / `product_volume_prices` | `id`, `label`, `size_value/value`, `active` / `product_id`, `item_id`, `price` | — | admin `/volume-schemes` | `volumesForCard` (легаси-фолбэк) |

Фрагменты DDL (актуальные после 092/093/095/096):

```sql
-- migrations/092 + 096
CREATE TABLE product_addon_groups (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  group_key TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, group_key)
);

-- migrations/087 + 091 + 093 + 095
CREATE TABLE addon_groups (
  key TEXT PRIMARY KEY, label TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, selection_mode TEXT NOT NULL DEFAULT 'multiple',
  icon_key TEXT NOT NULL DEFAULT 'Coffee', zero_label TEXT,
  is_addon INTEGER NOT NULL DEFAULT 1, min_select INTEGER NOT NULL DEFAULT 0,
  max_select INTEGER NOT NULL DEFAULT 1
);
```

## 2. Два типа «групп»

| | Каталоговая группа / папка Эвотра | Группа добавок (секция) |
|---|---|---|
| Где | `products` (`is_group=1`, `parent_product_id`), `product_store_links.evotor_uuid` | `addon_groups.key`; опции — `modifiers.group_key` |
| Идентификатор | `products.id`, UUID на точке | TEXT-ключ (`syrup`, …) |
| parent | `parent_product_id` → `parentUuid` (`parentUuidFor`) | нет |
| UI | «Каталог → Группы» (категории) и папки-товары | «Каталог → Добавки → Группы добавок» |
| Уходит на кассу | как `group`-товар в номенклатуре | как `groupKey` опций в `toppings` / `config.addons` |

Связи между этими двумя мирами **в схеме нет**: `addon_groups` не ссылается на папку-товар; папка ищется по
**имени**:

`backend/src/modules/catalog/addonScheme.ts:301-308`
```ts
export function groupNameForKey(groupKey: unknown): string {
  const k = normName(groupKey)
  if (k === 'milk' || k === 'молоко') return 'Молоко'
  if (k === 'syrup' || k === 'сироп') return 'Сиропы'
  if (k === 'sugar' || k === 'сахар') return 'Сахар'
  return 'Добавки'
}
```

`backend/src/modules/catalog/addonScheme.ts:310-331` — создание/поиск папки по этому имени:
```ts
export function ensureAddonGroupProduct(db, groupKey): number {
  const name = groupNameForKey(groupKey)
  const existing = db.prepare(`SELECT id FROM products WHERE is_group=1 AND name=? ORDER BY id LIMIT 1`).get(name)
  if (existing) return existing.id
  ...INSERT INTO products(... is_group) VALUES(...,1)
}
```

## 3. Карточка товара (admin UI + API)

### 3.1 Что реально шлёт «Сохранить» товара
`frontend-admin/src/pages/MenuProducts.tsx:263-264` — обычный `POST /products` с полями схем/объёмов/молока.
`visibleAddonGroups` карточка **не отправляет** (убрано), поэтому галки не затираются случайно.
При этом сам эндпоинт умеет синхронизировать связи, если поле пришло: `admin/routes.ts:1275-1278`
(`setAddonGroupKeys`). Но без поля связей не появляется — их пишет только отдельная кнопка/эндпоинт.

### 3.2 Галки групп — отдельная кнопка
`frontend-admin/src/components/CardOptions.tsx:63` — блок «Дополнительные группы для этого товара»;
`:47` — сохранение:

```ts
const res = await api(`/products/${productId}/option-groups`, { method: 'POST', body: { groups: picked } })
```

`backend/src/modules/admin/routes.ts:1837-1877`:
```ts
.post('/products/:id/option-groups', zValidator('json', z.object({
  groups: z.array(z.string().min(1).max(32)).max(20), ...
...
const keys = setAddonGroupKeys(db, productId, groups)      // ← связи product_addon_groups
optionsCount = optionsFromGroups(db, keys).length          // ← «состав группы сейчас»
db.prepare('UPDATE products SET visible_addon_groups=?, updated_at=? WHERE id=?')
  .run(JSON.stringify(keys), Date.now(), productId)        // ← JSON для старых сборок
```
Валидация: ключ нормализуется, неизвестный → 400; группа с `is_addon=0` → 400.

`backend/src/modules/catalog/productAddons.ts:39-66` — `setAddonGroupKeys()` пишет связи на **все размеры карточки**
(`cardProductIds`), заменяя прежние.

### 3.3 Состав добавок «вручную» (легаси-редактор)
`POST /api/admin/products/:id/addons` (`admin/routes.ts:1783`) — пишет опции в схему товара,
`privateAddonSchemeFor()` клонирует общую схему (copy-on-write). В UI этот редактор больше не показывается:
в карточке остался только `<details>` «Легаси: назначить готовую схему добавок».

### 3.4 Молоко
`POST /api/admin/products/:id/milk` (`admin/routes.ts:1879`) — `privateMilkSchemeFor()` (клон при общей схеме) +
`saveMilkScheme()`; блок в карточке — `MilkEditor` (`CardOptions.tsx`).

### 3.5 Размеры (объёмы)
`POST /api/admin/product-groups` (`admin/routes.ts:~1330+`) — создаёт/обновляет SKU-строки (`products.group_id`,
`variant_label`, `variant_sort`, `size_value`), цены — в `products.price`; объёмы читаются `volumesForCard()`
(`volumeScheme.ts:277`), схема объёмов — легаси-фолбэк.

## 4. Runtime: от галки до экрана кассы

```
Админка: «Сохранить группы»
  → product_addon_groups(product_id, group_keys)  +  products.visible_addon_groups = JSON этих ключей
GET /api/devices/catalog
  → products SELECT (basket of fields)                             devices/routes.ts:~600-700
  → schemeId = effectiveSchemeId(p.modifier_scheme_id, g.modifier_scheme_id)   addonScheme.ts:480-489
  → toppings = filterToppings(addonOptionsForProduct(db, id, schemeId, uuidByProduct),
                              { channel:'devices', visible, uuidByProduct })   devices/routes.ts:776
  → volumes = volumesForCard(...)                                  devices/routes.ts:806
  → config = { volumes, milk, addons }, sellable/notReadyReason    devices/routes.ts:~810-880
GET /api/devices/products/:id/configuration
  → buildProductConfiguration()                                    productConfig.ts:210
  → additions = filterToppings(addonOptionsForProduct(db, sku.id, schemeId, uuidByProduct), {...})
                                                                   productConfig.ts:305-312
GET /api/directory/config/:id (PWA)
  → guestMenuConfig() → buildAddons(productId, schemeId, sellable, uuidByProduct, visible)
                                                                   guestMenuConfig.ts:352-362
```

Ключевой резолвер (единственный вход опций):

`backend/src/modules/catalog/productAddons.ts:70-84`
```ts
export function addonOptionsForProduct(db, productId, schemeId, uuidByProduct = new Map(), availableProductIds?) {
  const keys = addonGroupKeysForProduct(db, productId)
  if (keys.length) return groupCatalogToppings(db, keys, uuidByProduct, availableProductIds)  // галки
  if (schemeId == null) return []
  return buildCatalogToppings(db, schemeId, uuidByProduct, undefined, availableProductIds)     // легаси
}
```

Состав группы: `backend/src/modules/catalog/groupOptions.ts:34-51` — `modifiersOfGroup()` = `SELECT … FROM modifiers
WHERE lower(group_key)=? ORDER BY sort_order,id`, `optionsFromGroups()` (`:56`) добавляет zero-option из
`addon_groups.zero_label`, фильтрует `is_addon`, сортирует секции по `sort_order` группы, `groupCatalogToppings()`
(`:112`) превращает в опции каталога (id = отрицательные детерминированные, цена — из товара-зеркала, uuid — из
`uuidByProduct`).

Фильтр видимости: `visibleAddonGroups.ts:171-186`:
```ts
export function isToppingVisible(t, ctx) {
  if (!isGroupVisible(ctx.visible, t.groupKey)) return false   // галка/JSON
  if (t.zeroOption) return true
  if (ctx.channel === 'devices') return t.available !== false  // uuid уже учтён билдером
  ...
}
```

`effectiveVisibleGroups` / `effectiveSchemeId` работают как фолбэк «SKU → карточка»:
`visibleAddonGroups.ts:119-131`, `addonScheme.ts:480-489`.

Схема (легаси-путь) собирается `buildCatalogToppingsRaw` (`addonScheme.ts:623`), канон — `modifier_scheme_options`,
иначе `modifier_scheme_items`; zero «Без сиропа» добавляется автоматически (`withZeroDefaults`, `:587`).

## 5. Связь с Эвотором (папки, parentUuid)

`backend/src/integrations/evotor/sync/ProductPushService.ts:113-120`:
```ts
export function parentUuidFor(db, product, storeUuid) {
  if (product.parent_product_id == null) return null
  const row = db.prepare(`SELECT evotor_uuid FROM product_store_links
                           WHERE product_id=? AND store_uuid=? AND evotor_uuid IS NOT NULL`)
                 .get(product.parent_product_id, storeUuid)
  return row?.evotor_uuid ?? null
}
```
`toEvotorGroup()` (`:106-110`) отправляет `{ name, parent_id }`. Папки пушатся первыми
(`ORDER BY COALESCE(is_group,0) DESC, id`, `:226-238`).

**Разрыв:** группа добавок (`addon_groups`) не связана с папкой-товаром; папка создаётся по захардкоженному
имени (`groupNameForKey`), а не по `addon_groups.label`. Переименование группы в админке папку не переименует.

Живые данные dev: `products.is_group=1` → 3 папки (`Сиропы`, `Добавки`, `Молоко`), `product_store_links` пуст (точек нет).
Живые данные прода (GET `/api/devices/catalog`, ранее в этой сессии): `parentProductId` = `{None: 71, 73: 24, 74: 2}`,
у добавок есть `evotorUuid` — иерархия папок работает.

## 6. Молоко vs добавки

Молоко — **отдельная сущность**: `milk_schemes` + `milk_scheme_variants` (своя цена/чек/бесплатность), блок
`milk` в configuration и в карточке (`MilkEditor`). Из схем добавок молочные строки отбрасываются
(`isLegacyMilkGroup`, `addonScheme.ts:95`); миграция `094` перенесла молочные `modifiers` в варианты схем молока.
Галка `milk` в `visible_addon_groups` управляет **видимостью блока молока** (`filterMilkOptions`,
`visibleAddonGroups.ts:190-196`), а не группой добавок. Это выражается строкой `'milk'` (спецкейс по имени).

## 7. Ответы на 5 вопросов владельца

1. **Подтягивает ли галка «Сиропы» все сиропы?**
   Да, но только при сохранении через `POST /products/:id/option-groups`: `addonOptionsForProduct` увидит связи в
   `product_addon_groups` и соберёт опции из `modifiers.group_key`. Если галку записать иначе
   (`POST /products` → `visibleAddonGroups`, `POST /product-groups`), создастся **только фильтр** (`visible`),
   а состав продолжит браться из схемы.
2. **Откуда состав секции?**
   `modifiersOfGroup()`: `SELECT … FROM modifiers WHERE lower(group_key)=?` (`groupOptions.ts:34`); цена —
   `products.price` связанного товара-зеркала (`linked_product_id`), uuid — `product_store_links` точки.
   Легаси-путь: `modifier_scheme_options` / `modifier_scheme_items`.
3. **Галка включена, `modifier_scheme_options` пуст?**
   Если галка сохранена через `option-groups` — состав берётся из группы, схема не важна, секция будет.
   Если галка только в JSON — состав из схемы пуст ⇒ секции нет (`additions: { options: [] }`, `addons: null`).
4. **Несовпадение `group_key` опции и ключа галки?**
   `filterToppings` отбросит опцию: `isGroupVisible(visible, t.groupKey)` = false (`visibleAddonGroups.ts:172-173`).
   Неизвестный ключ в настройках нормализуется в `extra` (`normalizeAddonGroupKey`, `addonScheme.ts:142`).
5. **Роль uuid на точке?**
   Платная опция без `evotor_uuid` на точке получает `available:false` в билдере и **не отдаётся кассе**
   (`filterToppings`, channel `devices`); для PWA платная опция показывается, только если товар продаётся на точке
   (`sellable`). Бесплатная zero-option проходит всегда.

## 8. Дыры относительно цели «галка = все сиропы группы»

- Галка живёт в **двух местах** (`product_addon_groups` и JSON `visible_addon_groups`), и записать её можно двумя
  путями с разным эффектом: «связи+состав» против «только фильтр».
- Основная кнопка «Сохранить» в карточке **не отправляет галки** (`visibleAddonGroups`), поэтому связи создаёт
  только отдельная кнопка «Сохранить группы» → `POST /products/:id/option-groups`.
- `addon_groups` не связана с папкой Эвотра: `groupNameForKey` захардкожен, папка ищется по имени — нет `group_product_id`/UUID.
- Состав группы = `modifiers.group_key`; если владелец завёл позиции только как товары категории «Добавки»
  (без `modifiers`), в группу они не попадут.
- Молоко — спецкейс по строке `'milk'` в миграции `096`, `MILK_GROUP_KEY`, `isLegacyMilkGroup` и фильтрах.
- `visible_addon_groups = NULL` исторически означает «все группы» для схемного пути, но для связей — «секций нет».
  Одно и то же поле означает разное в зависимости от того, есть ли записи в `product_addon_groups`.
- Zero-option «Без сиропа» для схемного пути добавляется автоматически (`withZeroDefaults`) с захардкоженным
  ключом `syrup`; для группового — берётся из `addon_groups.zero_label`.

## 9. WHAT I DID NOT DO

- Не менял код, миграции, БД, не пушил и не деплоил.
- Не поднимал dev-сервер (старт применяет миграции → изменение БД).
- Не вызывал POST-эндпоинты; runtime-факты — только `SELECT` по dev-БД и ранее полученные GET-ответы каталога прода.
- Не трогал loyalty, poll, очередь бариста, APK-репозиторий и фискальный контур.

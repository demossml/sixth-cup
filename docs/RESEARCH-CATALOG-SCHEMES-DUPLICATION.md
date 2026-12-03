# RESEARCH: задвоение логики каталога и схем

Дата: 2026-12-03 · Режим: только чтение (код + БД SELECT + dev-стенд + живой проход по админке).
Изменений в коде, миграций, деплоя — не было.

## 0. Executive summary

Одно и то же решение владельцу приходится принимать в 2–3 разных местах, и ни одно из них не является «главным»:

1. **Состав секций** («какие группы на карточке») задаётся дважды: галками `products.visible_addon_groups` в карточке товара и `group_key` у каждой опции в «Схеме добавок». Это два независимых источника истины, и они молча конфликтуют: снятая галка скрывает опцию, даже если она есть в схеме; пустая схема обнуляет отмеченную группу.
2. **Справочник групп** редактируется в двух экранах: «Каталог → Группы → Группы топпингов» (`MenuGroups.tsx:81`) и «Схемы добавок → Группы в карточке товара» (`AddonSchemes.tsx:102`). Наборы полей разные, подписи дублируются.
3. **Ключи групп жёстко зашиты в код** (`ADDON_GROUP_KEYS`, `backend/src/modules/catalog/addonScheme.ts:44`), любой незнакомый ключ нормализуется в `extra` (`normalizeAddonGroupKey`, стр. 105). Владелец физически не может завести свою группу: `POST /modifiers` принимает `groupKey` только из 9 значений (`admin/routes.ts:1549`), а схема — через `addonGroupKeySchema` (стр. 126) с ошибкой «Неизвестная группа добавки».
4. **«Рандомные группы» возвращаются через fallback**: `ADDON_GROUPS_FALLBACK` (`frontend-admin/src/lib/addonScheme.ts:18`) подставляется в двух местах (`AddonSchemes.tsx:23`, `MenuGroups.tsx:125`), когда API вернул пустой справочник. Это и есть источник «групп, которых я не создавал».
5. **Объёмы задаются тремя путями**: SKU-варианты (`products.group_id` + `variant_label`/`size_value`), схема объёмов (`volume_schemes` + `product_volume_prices`), и просто поля `size_value`/`size_unit` на карточке. При этом контракт кассы `configuration` объёмы из схемы **не читает вообще** — только SKU.
6. **Добавка живёт в двух таблицах**: справочник `modifiers` и зеркальный товар категории «Добавки» (`modifiers.linked_product_id`, создаётся `syncModifierProduct`). Цена берётся из `modifiers.price` для `kind='modifier'` и из `products.price` для `kind='product'` — один и тот же топпинг может стоить по-разному в зависимости от того, как его положили в схему.
7. **Касса и PWA расходятся по факту**, а не в теории: на dev-данных Капучино отдаёт гостю 3 объёма, 2 вида молока и 2 группы добавок, а кассе — те же 3 объёма, 1 вид молока и 0 добавок.

Рекомендуемая целевая модель (5 пунктов):

- **Справочник групп — единственный**, ключи произвольные (`addon_groups.key`), без enum и без fallback в UI; создание/удаление групп — в админке.
- **Секции на карточке — одно место**: галки групп в «Схеме добавок»; карточка товара только назначает схему (и схему молока).
- **Состав секции — одно место**: `modifier_scheme_options` (канон); `modifier_scheme_items` — только чтение для легаси.
- **Добавка — один товар** категории «Добавки»; `modifiers` — легаси-вид, не второй источник цены.
- **Размеры — один способ** (рекомендация: схема объёмов), SKU-варианты — deprecated; «в продаже на точке» — одна функция для всех контрактов.

## 1. Карта сущностей (as-is)

### 1.1 Таблицы

| Таблица | Ключевые поля | Зачем задумано | Где реально используется |
|---|---|---|---|
| `products` | `category_id`, `available`, `evotor_uuid`, `group_id`, `variant_label`, `variant_sort`, `size_value`, `size_unit`, `modifier_scheme_id`, `milk_scheme_id`, `volume_scheme_id`, `choice_scheme_id`, `visible_addon_groups`, `is_group`, `parent_product_id` | Товар и его SKU-варианты | каталог кассы, конфигурация, PWA, pricing (`orders/pricing.ts`) |
| `product_groups` | `modifier_scheme_id`, `visible_addon_groups`, `category_id` | «Карточка» с размерами: наследование схем для всех SKU | `effectiveSchemeId` (fallback), `effectiveVisibleGroups` (fallback), `buildProductConfiguration` |
| `modifier_schemes` | `id`, `name` | Набор добавок | `GET/POST /admin/modifier-schemes` |
| `modifier_scheme_options` | `scheme_id`, `kind`(product/zero/modifier), `product_id`, `modifier_id`, `name`, `group_key`, `is_default`, `required`, `max_count`, `price_override` | **Канон**: состав секции | `buildCatalogToppingsRaw` (`addonScheme.ts:562`), `replaceSchemeOptions` |
| `modifier_scheme_items` | те же + `zero_option`, `name_override` | Легаси-формат, помечен `@deprecated` (`addonScheme.ts:748`), маршруты админки больше не пишут | только чтение (`loadSchemeItems`) |
| `addon_groups` | `key` PK, `label`, `sort_order`, `active`, `selection_mode`, `icon_key` | Справочник «рубрик» | подписи/порядок в PWA (`loadGroupMeta`), фильтр галок |
| `modifiers` | `name`, `price`, `group_key`, `available`, `linked_product_id`, `image_url` | Старый справочник добавок (Drinkit) | схема `kind='modifier'`, «Каталог → Добавки» |
| `milk_schemes` / `milk_scheme_variants` | `product_id`, `label`, `is_default`, `is_free`, `send_to_receipt`, `active` | Блок молока | конфигурация, каталог, PWA |
| `volume_schemes` / `volume_scheme_items` | `label`, `size_value`, `size_unit`, `active` | Шаблон объёмов | каталог кассы, PWA |
| `product_volume_prices` | `product_id`, `item_id`, `price` | Цена объёма на конкретном товаре | каталог, PWA |
| `choice_schemes` / `choice_scheme_options` | `title`, `label`, `is_default` | Обязательный выбор без цены | конфигурация, PWA |
| `product_store_links` | `store_uuid`, `evotor_uuid`, `enabled` | Номенклатура точки | касса (uuid), PWA (`sellableProducts`) |
| `product_store_availability` | `store_uuid`, `available` | Продаётся ли на точке | **только PWA** (`directory/routes.ts:103`, `guestMenuConfig.ts:162`); касса её не читает |

### 1.2 Админ-экраны и что они реально меняют

| Экран | Файл | Что правит |
|---|---|---|
| Каталог → Товары | `frontend-admin/src/pages/MenuProducts.tsx` | карточка товара: цена, группа, схемы (объёмов/добавок/молока/выбора), цены объёмов, КБЖУ, медиа, галки `visibleAddonGroups` (стр. ~500) |
| Каталог → Группы | `MenuGroups.tsx` (`Groups`) | категории товаров (`categories`) |
| Каталог → Добавки | `MenuGroups.tsx` (`Modifiers`) + `ToppingGroups` | справочник `modifiers` **и** подписи `addon_groups` |
| Схемы добавок | `AddonSchemes.tsx` | схемы + **подписи/порядок/режим/иконки `addon_groups`** (стр. 102) + состав опций с `group_key` |
| Схемы объёмов / молока / Обязательный выбор | `VolumeSchemes.tsx`, `MilkSchemes.tsx`, `ChoiceSchemes.tsx` | соответствующие справочники |
| Готовность кассы | `CatalogReadiness.tsx` ← `catalog/readiness.ts` | отчёт «что не продастся на точке» |

### 1.3 API

**Админ:** `GET/POST /api/admin/products` (`routes.ts:1087`, принимает `modifierSchemeId`, `milkSchemeId`, `volumeSchemeId`, `choiceSchemeId`, `visibleAddonGroups`, `volumePrices`), `POST /product-groups` (1327), `GET/POST /modifiers` (1545; `groupKey` — enum из 9 значений), `GET/PATCH /addon-groups` (1616/1636 — **создания и удаления нет**), `GET/POST /modifier-schemes` (1673/1715), `/volume-schemes` (962), `/milk-schemes` (810), `/choice-schemes` (872), `/products/:id/store-availability` (1871).

**Касса:** `GET /api/devices/catalog` (без токена, `devices/routes.ts:550`) — отдаёт `toppings[]`, `volumes[]`, `milk[]`, `config{volumes,milk,addons}`, `sellable`, `notReadyReason`; `GET /api/devices/products/:id/configuration?storeUuid=` (`devices/routes.ts:480`) → `buildProductConfiguration` (`productConfig.ts:209`) — `volumes` из **SKU**, `milk`, `choices`, `additions`, `configErrors`.

**PWA:** `GET /api/directory` (`directory/routes.ts:40`, витрина) и `GET /api/directory/config/:productId` (стр. 440) → `guestMenuConfig` (`guestMenuConfig.ts:419`) — `volumes`, `milk`, `choice`, `addons` (по группам).

**Заказы:** `orders/pricing.ts:118 allowedOptions` → `buildCatalogToppings(db, schemeId, new Map())` — намеренно без uuid-фильтра и без галок.

## 2. Runtime: как собирается карточка

### 2.1 Каталог кассы `GET /api/devices/catalog`

```
products (SELECT …)
  ├─ schemeId = effectiveSchemeId(p.modifier_scheme_id, g.modifier_scheme_id)   # addonScheme.ts:421
  │     правило: схема SKU, если в ней есть опции → иначе схема группы → иначе как задано
  ├─ toppings = filterToppings(buildCatalogToppings(schemeId, uuidByProduct), {channel:'devices', visible})
  │     buildCatalogToppingsRaw: options → product/modifier/zero; available=false при отсутствии uuid у платной
  ├─ milk = filterMilkOptions(milkForProduct(milk_scheme_id, uuidByProduct), {visible})
  ├─ volumes = volumesForProduct(volume_scheme_id, productId, price)            # volumeScheme.ts:207
  ├─ config = { volumes, milk, addons }                                         # единый контракт (devices/routes.ts:810)
  └─ sellable = !isModifier && !isGroup && available && evotorUuid != null
visible = visibleGroupsFromRow(products.visible_addon_groups)
```

### 2.2 Конфигурация кассы `GET /api/devices/products/:id/configuration`

```
buildProductConfiguration (productConfig.ts:209)
  ├─ skus = products WHERE group_id = ?  (SKU-варианты)
  ├─ volumes = skus.map(...)             ← схема объёмов НЕ используется
  ├─ milk    = milkForProduct(sku.milk_scheme_id)               (только SKU, наследства от группы нет)
  ├─ choices = choiceForProduct(sku.choice_scheme_id)
  ├─ additions = filterToppings(buildCatalogToppings(effectiveSchemeId(...)), {channel:'devices', visible})
  └─ configErrors: 'links' | 'milk_scheme_empty' | 'choice_scheme_invalid'
```

### 2.3 Витрина PWA

```
publicDirectory()  → категории (без «Добавки»), товары (без добавок и is_group), soldOut по product_store_availability
guestMenuConfig(productId, storeUuid)
  ├─ volumes: SKU-варианты (>1) → иначе схема объёмов (>1) → иначе базовая цена (guestMenuConfig.ts:184)
  ├─ milk:   milk_scheme_variants, платные — только sellable на точке (стр. 264)
  └─ addons: buildCatalogToppings(effectiveSchemeId(...)) → filterToppings(visible, sellable) → группировка по groupKey
```

### 2.4 Вывод по runtime

- Четыре разных фильтра доступности: `available` (глобально), `product_store_links.enabled`+uuid (касса и `sellableProducts`), `product_store_availability` (**только** витрина), `sellable` в PWA-конфиге.
- `volumes` собираются **двумя разными функциями** (`volumesForProduct` и SKU-выборка), и один контракт (configuration) схему объёмов игнорирует.
- `toppings`/`addons`/`additions` — три имени одного и того же списка опций в трёх ответах.

## 3. Проход по админке (клики)

Стенд: dev (`localhost:3000` backend, `localhost:5174` админка), данные — dev-база (15 товаров, Капучино id 185).

| # | Сценарий | Что сделано | Результат / ответ API |
|---|---|---|---|
| 1 | Простой товар | «Каталог → Товары → Изменить: Капучино» | Диалог «Товар»: `Название`, `Цена`, `Группа`, `В продаже`, `Схема объёмов` (`Объёмы-1796301936528`), `Цены объёмов` (200/300/400 → 285/340/395), `Схема добавок` (`Добавки-1796301936528`), `Схема молока` (`Молоко-1796301936528`), `Обязательный выбор` (пусто), **`Группы в карточке` (8 галок)**, `Вес или объём`, КБЖУ, Кофеин (`172`), Декаф, Бейдж, «Популярное», Медиа, «Дополнительно», «Списание со склада» |
| 2 | Галки групп | Снял «Сиропы» → `Сохранить` | `POST /api/admin/products` → в БД `visible_addon_groups = ["milk","sprinkle","foam","protein_milk","butter","sugar","extra"]`; переоткрытие карточки показало галку снятой (`GET /products` отдал массив) |
| 3 | Возврат «как было» | Вернул галку → `Сохранить` | `visible_addon_groups = NULL` («все группы») |
| 4 | Каталог кассы | `GET /api/devices/catalog` | Капучино: `volumes` = 200/300/400 мл; `milk` = `["Обычное молоко"]`; `toppings` = **`[]`**; `config.addons = null` (все платные добавки без `evotor_uuid` на точке) |
| 5 | Витрина PWA | `GET /api/directory/config/185` (без `storeId`) | `volumes` 3 шт с ценами; `milk` = `["Обычное молоко","Кокосовое молоко"]`; `addons` = `sprinkle [Корица, Какао]`, `foam [Взбитые сливки]` |
| 6 | Схема добавок | «Схемы добавок → Просмотр: Добавки-1796301936528» | В схеме 3 опции `kind=product`: `productId` 182/183 (`sprinkle`), 184 (`foam`); товары-владельцы схемы: 185 Капучино, 186 Латте |
| 7 | Пустая схема | Список схем | «Кофе стандарт» — бейдж «Пусто — на кассе группы не будет», 0 позиций, 0 товаров |
| 8 | Группы добавок | Блок «Схемы добавок → Группы в карточке товара» | 7 кнопок-групп: Посыпки, Пенки и муссы, Молоко протеиновое, Масло, Сиропы, Сахар, Добавки — редактируют **те же** `addon_groups`, что и «Каталог → Добавки → Группы топпингов» |
| 9 | Объёмы | Схемы объёмов | 2 схемы: «Объёмы 6.7» (250/350/450 мл), «Объёмы-1796301936528» (200/300/400 мл); цены живут в карточке (`product_volume_prices`) |
| 10 | Молоко | Схема `Молоко-1796301936528` | `Обычное молоко` (is_free=1, send_to_receipt=0), `Кокосовое молоко` (product_id=181, send_to_receipt=1) |

Факты из БД, подтверждающие задвоение:

- `addon_groups`: ровно 7 записей, **все засеяны миграцией** `087_topping_groups_media.sql`; ни одна не создана владельцем (API создания нет).
- `modifiers`: 6 строк, среди них `group_key='topping'` (Корица, Взбитые сливки) и `group_key='milk'` (Овсяное молоко) — оба ключа **не существуют** в `addon_groups`; в схеме нормализуются в `extra`, а `milk` вообще отбрасывается (`isLegacyMilkGroup`).
- Зеркальные товары 42–47 (категория «Добавки») с `parent_product_id` → папки `is_group=1`: 48 «Сиропы», 49 «Добавки», 50 «Молоко».
- SKU-вариантов (`group_id IS NOT NULL`) нет ни одного; `product_groups` пуста. То есть путь «размеры через варианты» в проде не работает, а код его поддерживает.

## 4. Матрица задвоений

| Тема | Способ A | Способ B | Способ C | Конфликт / кто побеждает в runtime | Нужно ли оба |
|---|---|---|---|---|---|
| Объёмы / размеры | SKU-варианты: `products.group_id` + `variant_label`, `size_value` | Схема объёмов: `volume_schemes` + `product_volume_prices` | Поля карточки `size_value`/`size_unit` («Вес или объём») | PWA: A (если >1 SKU) → B (если >1 объём) → C. Каталог кассы: B. **Configuration: только A** | Нет. Оставить один (рекомендация — B + C как подпись) |
| Секции на карточке | `products.visible_addon_groups` (галки в карточке) | `modifier_scheme_options.group_key` (что реально есть в схеме) | `product_groups.visible_addon_groups` (наследование) | Пересечение: снятая галка скрывает опцию из схемы; пустая схема даёт пустой блок при отмеченной галке. Галка «Молоко» управляет блоком milk | Нет. Один источник |
| Справочник групп | `addon_groups` (БД) | `ADDON_GROUP_KEYS` + `ADDON_GROUPS` (enum в коде) | `ADDON_GROUPS_FALLBACK` (UI) | Любой ключ вне enum → `extra`; пустой API → UI показывает 7 выдуманных групп | Нет. Только БД |
| Редактирование групп | «Каталог → Добавки → Группы топпингов» (label, sort) | «Схемы добавок → Группы в карточке товара» (label, sort, selectionMode, icon, active) | PATCH `/addon-groups/:key` | Оба экрана пишут в одну таблицу, но с разным набором полей: владелец не понимает, где «настоящее» место | Нет. Один экран |
| Добавка как сущность | `modifiers` (справочник) | `products` категории «Добавки» (зеркало через `linked_product_id`) | `evotor_products` (облако) | В схеме `kind='modifier'` цена из `modifiers.price`; `kind='product'` — из `products.price`. Правка цены товара не меняет `modifiers` | Нет. Один источник цены |
| Молоко | `milk_schemes` + `milk_scheme_variants` | `group_key='milk'` в схеме добавок | `modifiers.group_key='milk'` (Овсяное молоко) | B отбрасывается (`isLegacyMilkGroup`), C — «мертвая» строка в «Добавках» | Нет. Только A |
| Назначение на product vs product_group | `products.modifier_scheme_id` | `product_groups.modifier_scheme_id` | — | `effectiveSchemeId`: схема SKU, если непустая; иначе схема группы; иначе SKU-значение | Оставить как fallback, но без «пустой схемы-победителя» |
| Контракты одной карточки | `GET /devices/catalog` (`toppings`, `volumes`, `milk`, `config`) | `GET /devices/products/:id/configuration` (`additions`, `volumes`, `milk`, `choices`) | `GET /directory/config/:id` (`addons`, `volumes`, `milk`, `choice`) | Разные фильтры доступности и разные наборы объёмов → APK-клиенты видят разное | Свести к одному билдеру |
| «В продаже на точке» | `products.available` | `product_store_links` (+`enabled`, `evotor_uuid`) | `product_store_availability.available` | Касса: B (uuid обязателен). PWA: C (soldOut) + B (`sellable`). При отсутствии store в PWA — только A | Нет. Одна функция |

## 5. Противоречия и баги логики (не UI-косметика)

1. **Свои группы завести нельзя.** `resolveAddonGroupKey` возвращает `null` для неизвестного ключа → `addonGroupKeySchema` (`admin/routes.ts:126`) отвечает 400 «Неизвестная группа добавки», а `normalizeAddonGroupKey` молча превращает её в `extra`. Следствие: любая «своя» группа либо не сохраняется, либо схлопывается в «Добавки».
2. **Fallback возвращает удалённые группы.** `ADDON_GROUPS_FALLBACK` подставляется в `AddonSchemes.tsx:23` и `MenuGroups.tsx:125`. Если владелец вычистит справочник, в селекте схемы снова появятся 7 старых ключей. Следствие: ощущение «рандомные группы вернулись».
3. **`visible_addon_groups = NULL` означает «все группы».** После чистки справочника это исторически включает всё; в новой модели «ноль галок» должно означать «нет секций». Следствие: скрыть добавки можно только явным массивом.
4. **Один и тот же справочник правится в двух экранах** (`MenuGroups.tsx:81` и `AddonSchemes.tsx:102`), причём второй умеет `selection_mode`/`icon_key`/`active`, а первый — нет.
5. **Схема объёмов не доходит до карточки на кассе.** `devices/routes.ts:803` отдаёт `volumes` из схемы, но `buildProductConfiguration` (`productConfig.ts:209`) строит `volumes` только из SKU. APK, который ходит в `/configuration`, объёмов схемы не увидит.
6. **Три пути объёмов.** `guestMenuConfig.ts:184`: SKU > схема > базовая цена; `devices/routes.ts:803`: только схема; `productConfig`: только SKU; `size_value/size_unit` — четвёртое поле «только показать».
7. **Цена добавки зависит от формы в схеме.** В `buildCatalogToppingsRaw` для `kind='modifier'` берётся `modifiers.price`, для `kind='product'` — `products.price`; правка цены в каталоге не синхронизируется в `modifiers`, а `POST /modifiers` перезаписывает `products.price` через `syncModifierProduct`. Следствие: расхождение цены на кассе и в PWA при разных способах заведения.
8. **Мёртвые данные молока.** `modifiers` содержит `milk`-строку (Овсяное молоко, id 6) и `products` зеркало; одновременно есть `milk_schemes`. `isLegacyMilkGroup` отбрасывает такие опции из схем, но касса видит товар в «Добавках» как модификатор.
9. **Групповые папки — товары.** `ensureAddonGroupProduct` создаёт `is_group=1` записи в `products` (Молоко/Сиропы/Сахар/Добавки). Они скрыты (`hideFromMenu`), но участвуют в выборках, линковке к Эвотору и «Готовности кассы».
10. **Касса и PWA расходятся.** При отсутствии `storeUuid` PWA отдаёт платные опции и молоко (проверка только по `p.available`), касса — нет (нужен uuid). Гость собирает заказ, который касса не сможет пробить, если точка не определена.
11. **`product_store_availability` — только для витрины.** Касса её не читает: «выключил на точке» в PWA скрывает, на кассе (при наличии uuid) — нет.
12. **Четыре формы одного ответа.** `toppings` (денормализованный) + `config.addons` в каталоге, `additions` в configuration, `addons` в витрине. Любой новый фильтр нужно повторить 4 раза — источник будущих регрессов.

## 6. Целевая модель (to-be)

1. **Справочник групп = `addon_groups`, и только он.**
   - `key` — произвольный slug, уникальный; `label`, `sort_order`, `active`, `selection_mode`, `icon_key`.
   - Удалить `ADDON_GROUP_KEYS`-валидацию по списку: допустим любой `key`, существующий в таблице.
   - Удалить `ADDON_GROUPS_FALLBACK` из UI (оставить пустое состояние с призывом создать группу).
   - Добавить `POST /addon-groups` и `DELETE /addon-groups/:key` (удаление — только пустой группы либо с явным переносом опций).

2. **Один способ задать секции — «Схема добавок».**
   - Галки групп живут на схеме: `modifier_schemes.visible_addon_groups` (JSON, `NULL` = все группы схемы — легаси).
   - Карточка товара назначает только схему; блок «Группы в карточке» из карточки убирается.
   - `products.visible_addon_groups` / `product_groups.visible_addon_groups` — read-only легаси (или игнор после миграции).

3. **Один способ задать состав — `modifier_scheme_options`.**
   - `modifier_scheme_items` — только чтение, затем удалить.
   - Добавка = товар категории «Добавки»; `modifiers` — легаси-вид (читать `price` оттуда только для `kind='modifier'`, пока такие строки есть), новые схемы пишут `kind='product'`.

4. **Один способ задать размеры.**
   - Рекомендация: схема объёмов + `product_volume_prices`, `size_value/size_unit` — только подпись.
   - SKU-варианты (`product_groups`) — deprecated: `effectiveSchemeId`/`effectiveVisibleGroups` остаются как fallback на время миграции, затем убираются.
   - `buildProductConfiguration` обязан читать те же `volumesForProduct`, что каталог и PWA.

5. **Один способ «в продаже на точке» и один билдер карточки.**
   - Одна функция `optionVisibleForChannel(option, {channel, storeUuid, uuidMap, sellable, activeGroups})` — вызывается из трёх маршрутов.
   - Касса: `product_store_links.enabled` + uuid; PWA: `product_store_availability` + тот же uuid-набор; `products.available` — общий предохранитель.

## 7. План схлопывания (без реализации)

**P0 — правда в UI и документации (1 итерация, без миграций)**
- Убрать `ADDON_GROUPS_FALLBACK` из `AddonSchemes.tsx` и `MenuGroups.tsx`; пустое состояние — «групп нет, создайте в разделе Группы».
- Убрать второй редактор групп (блок в «Схемах добавок») либо оставить там только `selection_mode`/`icon_key`, подписав «подписи и порядок — в разделе Группы».
- В карточке товара пометить «Группы в карточке» как временные (или сразу скрыть, если принимается P2).
- Написать `docs/OPTION-GROUPS-VISIBILITY.md`-раздел «где единственное место настройки».

**P1 — схлопывание управления (без изменения данных)**
- `POST/DELETE /addon-groups` + снятие enum-валидации в `addonSchema`/`POST /modifiers` (разрешить ключ из справочника).
- Галки групп переносятся на схему (`modifier_schemes.visible_addon_groups`), карточка перестаёт их показывать; чтение: схема → легаси-карточка → группа.
- `buildProductConfiguration` переводится на `volumesForProduct` — один источник объёмов.
- Дубликаты экранов: «Добавки» и «Схемы добавок» перестают пересекаться по полям.

**P2 — унификация данных**
- Миграция: `addon_groups` — только группы владельца; пустые засеянные группы удаляются (5 из 7), непустые (Посыпки/Пенки) — на усмотрение владельца.
- `products.visible_addon_groups = NULL` сбрасывается (значение переезжает на схему) — иначе после смены семантики что-то скроется/покажется неожиданно.
- Зеркалирование `modifiers` → `products` замораживается; `modifier_scheme_items` перестаёт читаться; SKU-варианты помечаются deprecated.

## 8. Открытые вопросы владельцу

1. **Размеры:** оставляем схему объёмов (шаблон 200/300/400 + цены в карточке) или SKU-варианты (отдельные карточки на каждый объём)? Сейчас в проде работает только схема.
2. **Галки групп:** ставим их в «Схему добавок» (одна схема = все товары с этой схемой) — или нужна возможность у двух товаров с одной схемой показывать разные группы?
3. **Молоко:** остаётся отдельной схемой (как сейчас) или должно стать обычной группой в общем списке галок?
4. **Добавки:** единый источник — товар категории «Добавки», а `modifiers` уходит в легаси? Или наоборот?
5. **Удаление непустой группы** (в ней есть добавки): запрещать, переносить добавки в другую группу или удалять вместе с добавками?
6. **PWA без выбранной точки:** показывать платные опции (как сейчас) или скрывать всё, что нельзя пробить на точке?
7. **`product_store_availability`:** должна ли касса учитывать «выключено на точке» так же, как PWA?

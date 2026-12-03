# RESEARCH-OPTION-GROUPS-VISIBILITY-AND-AVAILABILITY.md

Исследование кодовой базы `sixth-cup` (backend + frontend-admin + PWA). Код, миграции и деплой
не менялись — только чтение. Терминал APK (Эвотор-касса) в этом репозитории отсутствует,
поэтому его внутреннее поведение помечено «**не найдено в коде**»; контракт для него описан
в `docs/ADDONS-CASHIER-CONTRACT.md` и `docs/DEVICES-PRODUCT-CONFIGURATION.md`.

## 0. Executive summary

1. **Проблема №1 — фильтра нет, есть только флаг.** Все три «витрины» (`/api/devices/catalog`,
   `/api/devices/products/:id/configuration`, `/api/directory/config/:id`) **отдают недоступные опции**
   с `available: false`. PWA рисует их серыми (`ProductOptions.tsx`, класс `is-unavailable`),
   касса — по контракту `docs/ADDONS-CASHIER-CONTRACT.md` «Paid without evotorUuid → disabled».
   Никто их не скрывает. Значит требование «не показывать вообще» = **новый серверный фильтр**,
   а не правка клиентов.
2. **Проблема №2 — групп на товар нет.** `addon_groups` (`087_topping_groups_media.sql`) — это
   **глобальный** справочник (key/label/sort/active/selection_mode/icon_key). Ни `products`,
   ни `product_groups` не хранят «какие группы показывать» (`PRAGMA table_info(products)` — поля нет).
   Товар связан со схемой целиком (`modifier_scheme_id`), а не с набором групп.
3. **Расхождение касса ↔ PWA уже есть.** PWA уважает `addon_groups.active`
   (`guestMenuConfig.ts → buildAddons`) и `product_store_availability`
   (`sellableProducts`), а касса не читает `addon_groups` вообще и не учитывает
   доступность по точке для добавок (`buildProductConfiguration`, `/catalog`).
   Поэтому единый фильтр на сервере — не «оптимизация», а устранение текущей разницы.
4. **Точка невозврата — валидация заказа.** `orders/pricing.ts → allowedOptions` вызывает
   `buildCatalogToppings(db, schemeId, new Map())` с **пустой** картой UUID. Если встроить
   фильтр «paid без uuid → выкинуть» внутрь `buildCatalogToppings`, сервер начнёт отклонять
   **легитимные** заказы с платными добавками (`modifier_not_allowed`). Фильтр обязан жить
   в презентационных мапперах, а не в билдере схемы.
5. **Рекомендуемая модель галочек** — «белый список групп на карточке», `NULL = все группы`
   (легаси-поведение сохраняется без бэкфилла): новое поле на `products` (+ фолбэк на
   `product_groups`), читаемое одним хелпером `effectiveVisibleGroups()` по аналогии с уже
   существующим `effectiveSchemeId()`.
6. **Контракт:** ничего не «дизейблим», а **не отдаём**. Клиенты не знают о скрытых опциях;
   старые APK совместимы, потому что формат ответа не меняется — меняется только состав массивов.
7. **Zero-option защищён:** `withZeroDefaults()` добавляет «Без сиропа» в группу `syrup`,
   если в ней есть обычные опции и нет своего zero-option;
   бесплатное молоко (`isFree && !sendToReceipt`) не требует uuid. Их нельзя выкидывать
   фильтром — иначе касса останется без обязательного выбора.
8. **Склад на доступность не влияет вообще** (ни `stock_items`, ни `product_stock_norms`
   не читаются в `modules/catalog` и `modules/devices`) — «нет остатка → скрыть» сейчас
   технически отсутствует, это отдельное решение владельца (см. §8).

## 1. As-is: данные и API

### 1.1 Где хранятся группы опций

| Сущность | Где | Поля |
|---|---|---|
| Справочник групп добавок | `addon_groups` (`backend/src/db/migrations/087_topping_groups_media.sql`, `091_addon_group_presentation.sql`) | `key` PK, `label`, `sort_order`, `active`, `selection_mode` (`single`\|`multiple`), `icon_key` |
| Канонический словарь в коде | `backend/src/modules/catalog/addonScheme.ts` → `ADDON_GROUP_KEYS`, `ADDON_GROUPS`, `resolveAddonGroupKey`, `normalizeAddonGroupKey` | `syrup`, `sugar`, `extra`, `sprinkle`, `foam`, `protein_milk`, `butter` |
| Легаси-ключ молока в схемах добавок | `addonScheme.ts` → `LEGACY_MILK_GROUP_KEY`, `isLegacyMilkGroup` | строки `milk`/`молоко` пропускаются, переносятся миграцией `milkFromAddons.ts` |
| Молоко | `milk_schemes`, `milk_scheme_variants` (`milkScheme.ts → ensureMilkSchemeSchema`) | `product_id`, `label`, `is_default`, `is_free`, `send_to_receipt`, `sort_order`, `active` |
| Обязательный выбор без цены | `choice_schemes` / `choice_scheme_options` (`choiceScheme.ts`) | цена не участвует |
| Схемы добавок | `modifier_schemes`, `modifier_scheme_options` (канон), `modifier_scheme_items` (легаси) | `group_key`, `kind` (`product`\|`modifier`\|`zero`), `product_id`, `modifier_id`, `price_override`, `max_count`, `required`, `is_default` |

**Вывод:** «Молоко» — не `groupKey`, а отдельная схема. Любой UI галочек должен оперировать
двумя разными наборами: `milk` (блок схемы молока) + ключи из `addon_groups`.

### 1.2 Как товар связан со схемами

| Поле | Таблица | Смысл |
|---|---|---|
| `modifier_scheme_id` | `products` и `product_groups` | схема добавок; у SKU приоритет над группой — `addonScheme.ts → effectiveSchemeId()`, в заказе — `orders/pricing.ts → addonSchemeForProduct()` |
| `milk_scheme_id` | `products` | только у SKU, наследования от группы **нет** (`docs/DEVICES-PRODUCT-CONFIGURATION.md` §9) |
| `choice_scheme_id` | `products` | только у SKU |
| `volume_scheme_id` | `products` | шаблон объёмов (цены — `product_volume_prices`) |
| `group_id` / `variant_label` / `is_group` | `products` | карточка с размерами; `is_group=1` — папка каталога |
| `modifier_scheme_id` | `product_groups` | фолбэк схемы добавок для всей карточки |

Админка пишет назначения на «карточку» и раскладывает по всем размерам:
`backend/src/modules/admin/routes.ts` → `POST /product-groups` (UPDATE/INSERT каждого варианта,
`milk_scheme_id=CASE WHEN ?=1 THEN ? …`), `POST /products` — для одиночного товара.

### 1.3 Как формируются опции в трёх ответах

| Ответ | Точка входа | Сборка | Файл/символ |
|---|---|---|---|
| `GET /api/devices/catalog` → `products[].toppings[]` и `products[].config.addons.options` | `backend/src/modules/devices/routes.ts:560+` | `effectiveSchemeId()` → `buildCatalogToppings(db, schemeId, uuidByProduct, toppingsCache)`; молоко — `milkForProduct()`, объёмы — `volumesForProduct()` | `routes.ts` ~747–813 |
| `GET /api/devices/products/:id/configuration` → `milk/byProductId`, `additions/byProductId` | `devices/routes.ts:479` | `buildProductConfiguration()` | `backend/src/modules/catalog/productConfig.ts` |
| `GET /api/directory/config/:id` (PWA) → `milk.options`, `addons[].options` | `backend/src/modules/directory/routes.ts:444` | `guestMenuConfig()` → `buildMilk()`, `buildAddons()` | `backend/src/modules/catalog/guestMenuConfig.ts` |
| `GET /api/directory` (PWA-меню) | `directory/routes.ts → publicDirectory()` | категории-«Добавки» и товары-добавки вырезаются (`resolveAddonsCategoryIds`, `listAddonProductIds`), непродаваемое при известной точке вырезается (`sellableIds`) | `directory/routes.ts:66,137–171` |

Ключевая деталь: **все три пути используют один и тот же `buildCatalogToppings()`**, а
`effectiveSchemeId()` уже разрешает «SKU важнее группы, если не пусто». Это готовая точка
внедрения общего фильтра.

### 1.4 Что уже означает «не в продаже»

| Признак | Где проверяется | Что делает |
|---|---|---|
| `products.available = 0` | `buildCatalogToppings` (`p.available === 0` → `modAvailable=false`), `milkForProduct` нет, `/catalog` `sellable` | опция отдаётся с `available:false` |
| `product_store_availability.available = 0` | `directory/routes.ts:103` (`soldOut`), `guestMenuConfig.sellableProducts` | PWA: товар исключается; **касса: для добавок и молока не учитывается** |
| Нет строки `product_store_links` на точке | `/catalog` (`linkedToStore`, `notReadyReason='no_store_link'`), `guestMenuConfig.sellableProducts` | uuid = null → платная опция недоступна |
| `evotor_uuid = ''` или `NULL` | `uuidMapForStore()` (`productConfig.ts`), `/catalog` `uuidByProduct` | платная опция `available:false`, `notReadyReason='no_evotor_uuid'` |
| `product_store_links.enabled = 0` | `uuidMapForStore()` (`AND COALESCE(enabled,1)=1`) | uuid не выдаётся |
| `milk_scheme_variants.active = 0`, `milk_schemes.active = 0` | `milkForProduct()` | вариант не отдаётся (единственное **реальное** скрытие сегодня) |
| `addon_groups.active = 0` | **только** `guestMenuConfig.buildAddons` (`meta.get(key)?.active !== false`) | PWA скрывает группу; касса — **нет** (`grep addon_groups` в `devices/` пуст) |
| `products.is_group = 1`, категория «Добавки» | `/catalog` (`hideFromMenu`), `directory` | убирает из меню, но оставляет плиткой-добавкой |
| Склад | — | **не найдено в коде**: `modules/catalog/*` и `modules/devices/*` не читают `stock_items`, `stock_batches`, `product_stock_norms` |

### 1.5 Per-product галочки «какие группы показывать»

**Не найдено в коде.** Ни колонки, ни таблицы, ни API. Ближайшее по смыслу:
`addon_groups.active` (глобально), `product_store_availability` (per-store «в продаже»),
`modifier_scheme_options` (какие опции входят в схему).

## 2. Определение «в продаже»

### 2.1 Предлагаемое правило (одно для кассы и PWA)

Опция попадает в ответ **только если** все пункты истинны:

1. **группа включена** для этой карточки/размера: `milk` либо `group_key ∈ visibleGroups(product)`
   (при `visibleGroups IS NULL` — все группы, легаси);
2. **схема активна**: `milk_schemes.active=1` / вариант `active=1` (уже реализовано);
3. **опция доступна**:
   - `zeroOption` → **всегда** доступна (без товара, без uuid, без цены);
   - бесплатное молоко (`isFree=1`, `sendToReceipt=0`) → **всегда** доступно;
   - платная опция → `products.available=1` **И** `product_store_availability≠0` **И**
     есть `product_store_links.evotor_uuid` на **этой** точке;
4. **не служебная плитка**: `isModifier`/`hideFromMenu`/`is_group` не влияют на попадание в
   toppings-массивы (товар-добавка остаётся опцией, но не плиткой меню) — это уже так;
5. **склад не учитывается** (в коде его нет; включать только по отдельному решению, §8).

Разница клиентов, которую нужно **убрать**:

| | Сейчас PWA | Сейчас касса | Должно быть |
|---|---|---|---|
| `product_store_availability` для добавок | учитывается | **нет** | учитывается (единый сервер) |
| `addon_groups.active` | уважается | **нет** | уважается |
| Платная опция без uuid | показывается серой | показывается disabled | **не отдаётся** |
| Молоко без uuid (`sendToReceipt=1`) | серая | `available:false` + `configErrors:['links']` | **не отдаётся** |

### 2.2 Что уже есть в коде под это правило

- `addonScheme.ts → buildCatalogToppingsRaw`: для `kind==='product'` —
  `modAvailable = p.available!==0`; для канона —
  `available = zero ? true : modAvailable && (paid ? uuid != null : true)`.
  То есть **логика уже посчитана**, не хватает только отбрасывания.
- `milkForProduct()`: `available = needsUuid ? uuid!=null : true` — то же самое.
- `guestMenuConfig.buildAddons()`: умеет учитывать `sellable` (точка) — самый полный вариант,
  его и надо взять за образец.
- `readiness.ts → cardReadiness()`: уже классифицирует `no_store_link` / `no_evotor_uuid`
  по добавкам и молоку — источник для предупреждений в админке, а не для рендера.

## 3. Модель «группы, включённые для товара»

### 3.1 Где хранить

Рекомендация — **белый список на карточке, `NULL` = все группы**:

```
products.visible_addon_groups    TEXT NULL   -- JSON-массив ключей, напр. ["milk","syrup","sprinkle"]
product_groups.visible_addon_groups TEXT NULL -- фолбэк для карточки с размерами
```

Почему так, а не отдельная таблица:

- `NULL` = «не настроено» → **0 изменений поведения** для существующих товаров (нет бэкфилла,
  нет риска «внезапно пропало молоко у всех»);
- все три маппера уже читают строку `products` целиком (`SKU_COLUMNS` в `productConfig.ts`,
  `SELECT …` в `guestMenuConfig.ts`, `products.map` в `devices/routes.ts`) — добавляется
  одно поле в SELECT и один хелпер, без JOIN-ов и N+1;
- разрешение значения — по образцу `effectiveSchemeId()`:
  `effectiveVisibleGroups(skuJson, groupJson)` → `sku ?? group ?? null`; если массив пустой `[]` —
  значит «показывать нечего» (осознанное решение владельца), это отличается от `NULL`.

Альтернатива (таблица `product_addon_groups(product_id, group_key)`) даёт SQL-выборку
«где используется группа», но требует JOIN в трёх местах и бэкфилла-семантики «нет строк = все».
Для текущего объёма (единицы групп) JSON проще и дешевле.

### 3.2 Уровень привязки

| Уровень | Кому принадлежит | Почему |
|---|---|---|
| **SKU (`products`)** | одиночный товар и каждый размер карточки | совпадает с тем, как уже живут `milk_scheme_id`/`choice_scheme_id` — касса запрашивает конфигурацию **по SKU** |
| **`product_groups`** | карточка с размерами | фолбэк: снял галку на карточке — применилось ко всем размерам, даже если у размера нет своего значения (как `modifier_scheme_id`) |
| **схема (`modifier_schemes`)** | — | **не** годится: одна схема «Сиропы+Посыпки» переиспользуется разными напитками, галка на схеме задела бы все |

Запись: админка, как и сейчас, отправляет значение на «карточку» (`POST /product-groups`
и `POST/PATCH /products`) и раскладывает его по всем вариантам — ровно как с `milk_scheme_id`.

### 3.3 Синхрон касса ↔ PWA

Один хелпер в `modules/catalog` (например `visibleAddonGroups.ts`):

```
loadVisibleGroups(row)              // JSON → Set<string> | null
effectiveVisibleGroups(sku, group)  // sku ?? group ?? null
isGroupVisible(set, key)            // null → true
filterToppings(list, set)           // zeroOption всегда остаётся
```

Вызывается **только** в трёх презентационных сборках:
`buildProductConfiguration`, `guestMenuConfig.buildAddons` (+ `buildMilk` для `milk`),
`/catalog` handler. `orders/pricing.ts → allowedOptions` **не** использует фильтр групп:
заказ, собранный секунду назад, должен приниматься, даже если владелец успел снять галку
(иначе получаем `modifier_not_allowed` на легитимной корзине).

## 4. Контракт ответа API

Предпочтительная стратегия: **не отдавать** лишнее. Формат не меняется — меняется состав массивов.

| Блок | Что перестаём отдавать | Что добавляем |
|---|---|---|
| `catalog.products[].toppings[]` | опции с `available=false` и группы вне белого списка | — |
| `catalog.products[].config.addons` | `null`, если после фильтра пусто | — |
| `catalog.products[].milk` | платные варианты без uuid; блок → `null`, если не осталось вариантов | — |
| `configuration.milk.byProductId[id].options` | то же | — |
| `configuration.additions.byProductId[id]` | `{schemeId:null, options:[]}` при пустом результате | — |
| `directory/config.addons` | недоступные/скрытые группы | — |
| `directory/config.milk` | недоступные варианты (`null`, если пусто) | — |

Дополнительно (аддитивно, только для админки и диагностики, **не** для APK/PWA):

- `GET /api/admin/catalog/product/:id/card?storeUuid=` уже показывает «как увидит касса»
  (`docs/DEVICES-PRODUCT-CONFIGURATION.md` §6) — сюда полезно добавить список скрытых опций
  и причину, чтобы владелец понимал, «куда пропало овсяное молоко».

Почему не `visibleGroupKeys[]` в гостовых ответах: клиенты (APK, PWA в кэше) начнут
рисовать пустые заголовки групп или, хуже, оставят старый кэш. Отсутствие данных —
единственный вариант, который одинаково понимают все версии.

## 5. Админка: куда галочки

Место — **существующая карточка товара** `frontend-admin/src/pages/MenuProducts.tsx`,
рядом с «Схема добавок» (строки ~440) и «Схема молока» (~465). Новый раздел не нужен.

UI:

```
Схема добавок   [Посыпки+сиропы ▾]
  Показывать на карточке:
  [x] Молоко            (блок схемы молока)
  [x] Сиропы            syrup
  [ ] Сахар             sugar
  [x] Посыпки           sprinkle
  [ ] Пенки и муссы     foam
  [ ] Молоко протеиновое protein_milk
  [ ] Масло             butter
  [ ] Добавки           extra
  Найдено в схеме: Сиропы 4, Посыпки 2. Скрыто как «нет в продаже» на этой точке: 1 (овсяное молоко).
```

Источник списка — `GET /api/admin/addon-groups/all` (уже есть, отдаёт `label`, `sortOrder`,
`active`, `selectionMode`, `iconKey`) + синтетический пункт `milk`. Группы с `active=0`
показывать выключенными с пометкой «группа выключена в разделе Группы», но не удалять из списка.

Поведение при снятии галки:

| Сняли | Результат |
|---|---|
| `milk` | `configuration.milk = null` (у всех SKU карточки), PWA `milk = null`; обязательность выбора молока снимается; схема `milk_scheme_id` **остаётся** в БД |
| `syrup` | в `toppings/additions/addons` нет опций `groupKey='syrup'`, включая «Без сиропа» (`withZeroDefaults` добавляет его только если группа не скрыта — порядок фильтра важен) |
| любая | `configErrors`/`readiness` не считает скрытую группу ошибкой (иначе экран «Готовность» начнёт ругаться на то, что владелец осознанно выключил) |

Также стоит дописать подсказку: «Галочки — это что видит гость и кассир. Доступность
конкретных опций (uuid на точке, остатки) настраивается в схеме и в блоке “Доступность по точкам”».

## 6. Регресс-матрица

| # | Риск | Файл / сценарий | Как проверить |
|---|---|---|---|
| 1 | Пропадает zero-option «Обычное молоко» / «Без сиропа» → нельзя продать | `withZeroDefaults()` (`addonScheme.ts:528`), `milkForProduct()` для `isFree`; фильтр должен пропускать `zeroOption` и бесплатное молоко **первыми** | `backend/src/__tests__/addons-e2e.test.ts`, `milk-scheme.test.ts`; curl конфигурации эспрессо: в `milk.options` есть бесплатный вариант |
| 2 | Добавки снова плитками в меню кассы/PWA | `listAddonProductIds()`, `/catalog` `hideFromMenu`, `directory` фильтр категории «Добавки» | `addons-catalog-regressions.test.ts`, `addons-category-dedupe.test.ts`, `catalog-visibility.test.ts` |
| 3 | Размеры капучино разъедутся по toppings (`effectiveSchemeId` + новый фолбэк групп) | `effectiveSchemeId()`, `productConfig.buildProductConfiguration` (`addonsBySku`), `/catalog` `config.addons` | `product-config-groups.test.ts`, `menu-layout-volumes.test.ts`; curl `configuration` для карточки 250/350/400 |
| 4 | Сломается `configErrors:['links']` / `sellable` | `productConfig.ts` (коды), `/catalog` `sellable/notReadyReason` | `product-configuration-fixture.test.ts`, `catalog-readiness.test.ts`, `frontend-admin/src/lib/readiness.test.ts` |
| 5 | PWA снова покажет категорию «Добавки» | `directory/routes.ts:66,113`, `resolveAddonsCategoryIds`, `dedupeCategoriesByName` | `directory-menu.test.ts`, `directory-extras.test.ts` |
| 6 | Старые APK без `configuration` ломаются: `toppings[]` стал короче | `docs/ADDONS-CASHIER-CONTRACT.md` («Paid without evotorUuid → disabled»), кэш ответа 24 ч на терминале | `server-catalog.test.ts`, `device-catalog.test.ts`; curl `/api/devices/catalog` без `storeUuid` |
| 7 | Фискализация: платная опция без uuid не попадёт в чек | `productConfig` `sendToReceipt`, `orders/service.ts` (`preorder_item_modifiers.evotor_uuid`), `sales` | `device-sales`-тесты, `yookassa`/`orders-*`; отчёт «Готовность кассы» |
| 8 | Заказ отклоняется после снятия галки/скрытия опции | `orders/pricing.ts → allowedOptions` (`buildCatalogToppings` с пустым uuid-map) — **фильтр сюда не ставим** | `preorder-service.test.ts`, `choice-pricing.test.ts`; e2e: положить в корзину, затем скрыть опцию, оформить |
| 9 | Гость не может заказать: молоко обязательное, но список пуст → `validateSelection` «Выберите молоко» | `frontend/src/lib/menuConfig.ts` (`initialSelection`, `validateSelection`), `milk.required` | `frontend/src/lib/menuConfig.test.ts`; вручную: схема только из платных вариантов на точке без uuid |

## 7. План фаз

### Фаза 0 — исследование (этот документ)
Ничего не меняется. Артефакт: этот файл.

### Фаза 1 — модель «включённые группы» + admin API
- Миграция `backend/src/db/migrations/092_product_visible_addon_groups.sql`:
  `ALTER TABLE products ADD COLUMN visible_addon_groups TEXT` + то же для `product_groups`.
  Семантика `NULL = все` (бэкфилл не нужен).
- `backend/src/modules/catalog/visibleAddonGroups.ts`: `loadVisibleGroups`, `effectiveVisibleGroups`,
  `isGroupVisible`, `filterToppings` (zero-option/бесплатное молоко — неприкосновенны).
- Admin: `POST /api/admin/products` и `POST /api/admin/product-groups` — приём/сохранение/
  раскладка по вариантам; `GET /api/admin/products` — отдача поля.
  Валидация: только ключи из `ADDON_GROUP_KEYS` + `'milk'`.
- Тесты: `backend/src/__tests__/visible-addon-groups.test.ts` (новый),
  плюс правка `contract-admin-routes.test.ts` на новое поле.

### Фаза 2 — серверный фильтр «в продаже» (только чтение)
- `buildProductConfiguration` (`productConfig.ts`): фильтр групп + отбрасывание недоступного;
  `milk.required` считать **после** фильтра.
- `guestMenuConfig` (`buildAddons`, `buildMilk`): тот же фильтр + убрать двойную логику
  `notReadyReason === 'no_evotor_uuid'` (fallback без точки — оставить только когда `storeUuid=null`).
- `/catalog` handler (`devices/routes.ts`): фильтр групп применяется до `config.addons`;
  `availableProductIds` для добавок = `sellable`-набор точки (устранить расхождение с PWA).
- `readiness.ts`: скрытые группы/опции не попадают в `notReady[]`; скрытые владельцем — отдельный
  счётчик «скрыто настройкой».
- В `orders/pricing.ts → allowedOptions` — **без изменений**.
- Тесты: `addons-e2e`, `product-configuration-fixture`, `device-catalog`, `server-catalog`,
  `directory-store-parity`, `catalog-visibility` + новые кейсы «paid без uuid не отдаётся».

### Фаза 3 — UI админки
- `frontend-admin/src/pages/MenuProducts.tsx`: блок галочек (источник — `/addon-groups/all`),
  предупреждение «в схеме есть X опций скрытой группы», счётчик скрытого фильтром.
- `frontend-admin/src/lib/` — хелпер нормализации выбранных групп + тест.
- `MenuGroups.tsx` — пометка «группа выключена глобально» (не удалять).

### Фаза 4 — проверка кассы и PWA без обновления APK
- APK ничего не меняет: он рисует то, что пришло (`docs/ADDONS-CASHIER-CONTRACT.md` §Rules).
  После деплоя нужно **очистить кэш APK** (ответ конфигурации кэшируется 24 ч, §7 документа) —
  иначе терминал покажет старый набор до истечения кэша.
- Проверки: `/api/devices/catalog?storeUuid=…` (toppings без недоступных), 
  `/api/devices/products/{id}/configuration` (milk/additions), `/api/directory/config/{id}?storeId=…`.
- Если хотите «горячее» применение на кассе — отдельная задача по `Cache-Control`/версии кэша
  в APK, в этом репозитории её нет.

## 8. Открытые вопросы владельцу

1. **Сиропы без склада** — считать всегда «в продаже» (сейчас так) или скрывать по остатку?
   В коде связи «остаток → доступность» **нет**; её надо создавать (какие таблицы:
   `stock_items`/`product_stock_norms`, какая гранулярность — товар-добавка?).
2. **Что делать, если после фильтра в группе не осталось ни одной опции**:
   скрывать блок целиком (гость/кассир выбирает «как есть») или оставлять ошибку
   `milk_scheme_empty` / `configErrors:['links']`, чтобы касса не продавала напиток?
   Это влияет на `milk.required`.
3. **Снятие галки «Молоко» у эспрессо** — это про UI или ещё и про фискализацию
   (например, совсем не пушить молоко в Эвотор)?
4. **Нужна ли галка на уровне схемы** («эта схема всегда показывает только сиропы»)
   в дополнение к галочкам на товаре? Сейчас предлагается только товар/карточка.
5. **Овсяное/кокосовое молоко**: владелец хочет скрывать его полностью или показывать с
   пометкой «нет в наличии» (Drinkit-паттерн)? Требование «не показывать вообще» конфликтует
   с текущим контрактом «disabled» — нужно подтверждение.
6. **Точки**: разные наборы групп на разных точках (например, в одной кофейне нет посыпок) —
   это задача `product_store_availability` (уже есть) или нужен отдельный per-store флаг группы?

# IMPLEMENTATION-OPTION-GROUPS-VISIBILITY-REPORT.md

Реализация: группы опций на товаре (галки) + «только то, что в продаже» + один источник правды
на backend. Кассовый APK не менялся.

## 1. Модель данных

Миграция `backend/src/db/migrations/092_visible_addon_groups.sql`:

```sql
ALTER TABLE products ADD COLUMN visible_addon_groups TEXT;
ALTER TABLE product_groups ADD COLUMN visible_addon_groups TEXT;
```

- `NULL` = «не настроено» → показываем все группы схемы (**легаси, бэкфилла нет**).
- JSON-массив ключей (`["milk","syrup"]`) — только эти группы. `[]` — не показывать ничего.
- Ключ `milk` — блок схемы молока; остальные — `addon_groups.key`
  (`syrup`, `sugar`, `extra`, `sprinkle`, `foam`, `protein_milk`, `butter`).

Хелпер `backend/src/modules/catalog/visibleAddonGroups.ts`:

| Функция | Назначение |
|---|---|
| `normalizeVisibleGroups` / `serializeVisibleGroups` | валидация и запись (неизвестные ключи отбрасываются) |
| `parseStoredVisibleGroups` / `visibleGroupsFromRow` | чтение JSON из БД/строки выборки |
| `effectiveVisibleGroups(db, productId)` | SKU → карточка → все (по образцу `effectiveSchemeId`) |
| `isGroupVisible` | проверка ключа (включая `milk`) |
| `isToppingVisible` / `filterToppings` | «в продаже» для добавок по каналу (`devices`/`directory`) |
| `filterMilkOptions` | молоко: только `available` (бесплатное без uuid остаётся) |

## 2. Где применён фильтр

| Ответ | Файл | Что сделано |
|---|---|---|
| `GET /api/devices/catalog` | `modules/devices/routes.ts` | в SELECT добавлены `visible_addon_groups` SKU и группы; `filterToppings` для `toppings` и `config.addons`; `filterMilkOptions` для `milk`; кэш молока теперь учитывает галки (`schemeId + группы`) |
| `GET /api/devices/products/:id/configuration` | `modules/catalog/productConfig.ts` | молоко: снятая галка → `{schemeId:null, options:[]}` и выбор не обязателен; опции без uuid отбрасываются. Добавки: `filterToppings({channel:'devices'})` |
| `GET /api/directory/config/:id` | `modules/catalog/guestMenuConfig.ts` | `buildAddons` и `buildMilk` фильтруют по галкам и по продаваемости на точке; у оставшихся `available: true` |
| «Готовность кассы» | `modules/catalog/readiness.ts` | скрытые галкой группы не попадают в `notReady[]`; проблемы продажи (нет uuid / нет связи) по-прежнему видны |
| Admin API | `modules/admin/routes.ts` | `POST /products`, `POST /product-groups` принимают `visibleAddonGroups` (`undefined` — не трогать, `null` — все); `GET /products` и `GET /product-groups` отдают значение + фолбэк карточки |

**Не тронуто намеренно:** `modules/orders/pricing.ts → allowedOptions`
(`buildCatalogToppings` с пустой uuid-map). Валидация заказа работает по полной схеме —
корзина, собранная до снятия галки, принимается (проверено тестом).

**Не тронуто намеренно:** `integrations/evotor/sync/ProductPushService.ts` (legacy-зеркало
`productExtra.toppings`). Правка меняет `syncHash` и вызывает массовый перепуш каталога;
APK читает `/catalog`.

## 3. Админка

`frontend-admin/src/pages/MenuProducts.tsx` — в карточке товара блок **«Группы в карточке»**
(после «Обязательный выбор»):

- галки: Молоко + все группы из `GET /admin/addon-groups/all` (fallback — константы);
- выключенная в разделе «Группы» группа помечена «(группа выключена в разделе «Группы»)»;
- подпись: «В меню и на кассе будут только отмеченные группы; внутри — только позиции,
  которые продаются на выбранной точке»;
- если отмечены не все — «Показаны N из M» и кнопка «Показать все» (возвращает `null`);
- сохранение вместе с остальными полями: для одиночного товара — `/products`,
  для карточки с размерами — `/product-groups` (значение раскладывается на все размеры).

Помощники и тест: `frontend-admin/src/lib/visibleGroups.ts` (+ `visibleGroups.test.ts`).
Типы: `Product.visibleAddonGroups`, `ProductGroup.visibleAddonGroups` в `api/types.ts`.

## 4. Проверка curl (локальный стенд, dev-база)

Капучино `id=185` (молоко: обычное/кокосовое; добавки: посыпки/пенки), точка с uuid.

```bash
STORE=dev-store-...
# все группы (NULL)
curl -s "http://127.0.0.1:3000/api/devices/catalog?storeUuid=$STORE"
#   toppings: Корица(sprinkle), Взбитые сливки(foam); milk: Обычное + Кокосовое

# галки ["milk","sprinkle"]
curl -s -X POST http://127.0.0.1:3000/api/admin/products -H 'X-Admin-Token: dev-admin' \
  -H 'content-type: application/json' \
  -d '{"id":185,"name":"Капучино","price":285,"icon":"Coffee","available":true,"milkSchemeId":1,"modifierSchemeId":27,"visibleAddonGroups":["milk","sprinkle"]}'
#   toppings: только Корица; молоко на месте; группы foam нет

# галка "milk" снята
-d '... "visibleAddonGroups":["sprinkle"]'
curl -s "http://127.0.0.1:3000/api/devices/products/185/configuration?storeUuid=$STORE"
#   "milk": null, additions: только sprinkle

# точка без uuid у «Взбитых сливок»
#   topping с этим товаром исчезает из ответа (не disabled)
```

PWA (`/api/directory/config/185`) на тех же настройках отдаёт только отмеченные группы.
Тестовые связи и настройки после проверки удалены из dev-базы.

## 5. Регресс-матрица (из research)

| # | Риск | Статус | Чем проверено |
|---|---|---|---|
| 1 | Пропадают zero-option | ✅ держится | `server-catalog` («zeroOption не требует uuid»), `addon-single-entry` («zero есть»), `visible-addon-groups` («zero остаётся») |
| 2 | Добавки снова плитками в меню | ✅ не затронуто | `addons-catalog-regressions`, `addons-category-dedupe`, `catalog-visibility` |
| 3 | Разъезжаются размеры по toppings | ✅ | `product-config-groups`, `menu-layout-volumes`, `visible-addon-groups` (фолбэк карточки) |
| 4 | Ломается `configErrors: links` / `sellable` | ✅ | `product-configuration-fixture`, `catalog-readiness`, `server-catalog` |
| 5 | PWA показывает категорию «Добавки» | ✅ | `directory-menu`, `directory-extras` |
| 6 | Старые APK без configuration | ✅ (формат не менялся) | `device-catalog`, `server-catalog` |
| 7 | Фискализация uuid платных опций | ✅ (без изменений) | `product-configuration-proxy` (uuid только своей точки), `device-sales` |
| 8 | Заказ отклоняется после скрытия опции | ✅ | `visible-addon-groups` → `resolveItemModifiers` принимает скрытую опцию |
| 9 | Молоко обязательно, а список пуст | ✅ осознанно | снятая галка → `milk: null` (выбор не нужен); вариант без uuid → `empty_scheme` + `milk_scheme_empty` |

Обновлены тесты, которые фиксировали **старый** контракт «недоступное отдаётся серым»:
`addon-single-entry`, `addons-catalog-regressions`, `menu-showcase`, `milk-scheme`,
`product-configuration-proxy`, `server-catalog`.

## 6. Прогоны (STEP-5)

| Команда | Результат |
|---|---|
| `npm run typecheck -w backend` | ✅ |
| `npm run typecheck -w frontend-admin` | ✅ |
| `npm run typecheck -w frontend` | ✅ |
| `backend: npx vitest run` | ✅ 178 файлов, 1368 тестов |
| `frontend-admin: npx vitest run` | ✅ 43 файла, 383 теста |
| `frontend: npm run test` | ✅ 166 тестов |
| `npm run build -w frontend-admin` | ✅ |
| `git diff --check` | ✅ |

## 7. Кассовый APK

Обновление **не требуется**: формат ответов не менялся, изменился только состав массивов.
На кассе вручную проверить:

- очистить кэш APK (конфигурация кэшируется до 24 ч) — иначе останется старый набор опций;
- Капучино с галками «Молоко + Сиропы»: секций «Посыпки»/«Пенки» нет;
- Американо без галки «Молоко»: секции нет, продажа проходит без обязательного выбора;
- платная опция без uuid на точке не появляется в шторке (и не висит disabled);
- чек: платные опции с uuid уходят отдельными позициями (без изменений).

## 8. Self-check

- [x] Галочки на товаре в админке работают (round-trip save/load + фолбэк карточки)
- [x] Неотмеченная группа не приходит ни в `catalog`, ни в `configuration`, ни в `directory`
- [x] Нет в продаже → нет в JSON (серых/disabled опций в ответах не осталось)
- [x] Zero-option жив («Без сиропа», бесплатное молоко)
- [x] `pricing`/`orders` не сломан (валидация по полной схеме)
- [x] `hideFromMenu` плиток не сломан
- [x] Касса и PWA опираются на один backend-фильтр

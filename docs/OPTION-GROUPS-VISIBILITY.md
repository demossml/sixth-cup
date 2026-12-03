# Группы опций в карточке и «только то, что в продаже»

Правила, по которым backend решает, **какие группы** опций видит гость и кассир и **какие
позиции внутри** группы. Клиенты (APK и PWA) ничего не фильтруют — они рисуют ответ как есть.

## 1. Настройка: галки на карточке

Админка → **Каталог и касса** → карточка товара → блок **«Группы в карточке»**.

Список галок = **весь справочник групп владельца** из `GET /api/admin/addon-groups/all`
плюс служебная галка «Молоко (схема молока)». Подписи переименовываются в разделе «Группы».
Fallback-константы в UI запрещены: если справочник пуст — «Сначала создайте группы
в разделе «Группы»». Рядом с галкой показываем подсказку, почему включение ничего не даст:
«в схеме нет опций этой группы» (группы нет в `modifier_scheme_options` товара) или
«схема молока не назначена». Ключи, которых нет в справочнике, POST отклоняет с 400.

- ключ `milk` — блок схемы молока (`products.milk_scheme_id`);
- остальные ключи — `addon_groups.key` (`syrup`, `sugar`, `extra`, `sprinkle`, `foam`,
  `protein_milk`, `butter`).

Хранение:

| Таблица | Поле | Смысл |
|---|---|---|
| `products` | `visible_addon_groups` | JSON-массив ключей у конкретного SKU |
| `product_groups` | `visible_addon_groups` | фолбэк для карточки с размерами (если у SKU пусто) |

`NULL` = «не настроено» → **все группы** (легаси-поведение, бэкфилл не нужен).
В JSON допустимы только `milk` и реальные `addon_groups.key` (синонимы вроде «сироп» приводятся
к каноническому ключу; неизвестный ключ — ошибка 400 при сохранении).
`[]` = не показывать ни одной группы (осознанное решение владельца).

Действующее значение: `products.visible_addon_groups` → иначе
`product_groups.visible_addon_groups` → иначе все
(`backend/src/modules/catalog/visibleAddonGroups.ts → effectiveVisibleGroups`).

## 2. Что попадает в ответ

Опция отдаётся, только если:

1. её группа отмечена галкой (молоко — отдельный ключ `milk`);
2. товар-опция не выключен глобально (`products.available`);
3. для точки запроса:
   - на кассе (`/api/devices/*`) платная опция требует непустой `evotor_uuid`
     из `product_store_links` этой точки; бесплатное молоко и `zeroOption` — без uuid;
   - в PWA (`/api/directory/*`) платная опция требует, чтобы товар продавался на точке
     (`product_store_availability` + `enabled` + uuid);
4. `zeroOption` («Без сиропа») в отмеченной группе остаётся **всегда**;
5. склад не учитывается — связь «остаток → доступность» в коде отсутствует.

Недоступное **не отдаётся**. Поле `available` у оставшихся опций всегда `true`
(серых/disabled опций в ответах больше нет).

## 3. Где фильтр

| Ответ | Файл | Функция |
|---|---|---|
| `GET /api/devices/catalog` | `backend/src/modules/devices/routes.ts` | `filterToppings`, `filterMilkOptions` |
| `GET /api/devices/products/:id/configuration` | `backend/src/modules/catalog/productConfig.ts` | `buildProductConfiguration` |
| `GET /api/directory/config/:id` | `backend/src/modules/catalog/guestMenuConfig.ts` | `buildAddons`, `buildMilk` |
| Админка «Готовность кассы» | `backend/src/modules/catalog/readiness.ts` | скрытые галкой группы не считаются проблемой |

**Не фильтруется** `backend/src/modules/orders/pricing.ts → allowedOptions`: валидация заказа
работает по полной схеме (`buildCatalogToppings` с пустой uuid-map). Корзина, собранная до
снятия галки, должна приниматься — иначе `modifier_not_allowed` на легитимном заказе.

## 4. Примеры JSON

Было (до): недоступное отдавалось с флагом.

```json
"toppings": [
  { "name": "Сироп ваниль", "groupKey": "syrup", "evotorUuid": null, "available": false, "notReadyReason": "no_evotor_uuid" },
  { "name": "Посыпка орех", "groupKey": "sprinkle", "evotorUuid": "spr-1", "available": true }
],
"milk": [
  { "label": "Обычное молоко", "isFree": true, "available": true },
  { "label": "Овсяное", "sendToReceipt": true, "evotorUuid": null, "available": false }
]
```

Стало: галки `["milk","syrup"]`, точка без uuid сиропа.

```json
"toppings": [
  { "name": "Без сиропа", "groupKey": "syrup", "zeroOption": true, "evotorUuid": null, "available": true }
],
"milk": [
  { "label": "Обычное молоко", "isFree": true, "available": true }
]
```

Снятая галка `milk`:

```json
"milk": null
```

## 5. Что проверить на кассе вручную

- Очистить кэш APK (конфигурация кэшируется на терминале до 24 ч), иначе останется старый набор.
- Капучино с галками «Молоко + Сиропы»: других секций нет.
- Американо без галки «Молоко»: секции молока нет, продажа проходит без выбора.
- Платная опция без `evotor_uuid` на точке не появляется в шторке (не disabled).
- Чек: платные опции с uuid пробиваются отдельными позициями (без изменений).

## 6. Совместимость

- Формат ответов не меняется — только состав массивов, поэтому APK обновлять не нужно.
- `hideFromMenu` / `isModifier` / папки-группы не затронуты.
- Legacy-зеркало `productExtra.toppings` (выгрузка в облако Эвотор,
  `ProductPushService`) намеренно не менялось: правка меняет `syncHash` и вызывает
  массовый перепуш всего каталога.

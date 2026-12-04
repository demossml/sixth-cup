# Модель каталога в админке: группы, допы, объёмы, молоко

Документ фиксирует единственный поддерживаемый путь — то, что реально работает в коде
после PHASE 1–5 серии `PROMPTS-CLEAN-LEGACY-SCHEMES-SEQUENTIAL`.

## 1. Группы

| Понятие | Где живёт | Заметки |
|---|---|---|
| Группа товаров (UI «Каталог → Группы») | `categories` | название, порядок, доступность |
| Товар в группе | `products.category_id` | одна категория на товар |
| Группа размеров (карточка с SKU) | `products.group_id` → `product_groups` | **не** UI-группа, это размеры одного товара |
| Папка Эвотра | `products.is_group = 1` + `parent_product_id` | UUID каждой точки — в `product_store_links` |

## 2. Допы (добавки к напитку)

Приоритет источников — `addonOptionsForProduct()` (`backend/src/modules/catalog/productAddons.ts`):

```
Допы:
  1) product_addon_categories → товары отмеченных групп каталога   ← канон
  2) legacy product_addon_groups (старые связи по справочнику addon_groups)
  3) modifier_schemes (легаси-схемы; только пока count scheme > 0)
```

- Галки в карточке: `CategoryPicker` (`frontend-admin/src/components/CardOptions.tsx`),
  API `GET/POST /products/:id/addon-categories`, поле `addonCategoryIds` в `POST /products`
  и `POST /product-groups`.
- Состав секции на кассе = товары категории (`is_group = 0`, доступные, с UUID точки).
- `groupKey` опции = id категории.
- Запись схем объёмов/добавок из админки закрыта: UI удалён, API отвечает 410 в production
  (`assertLegacySchemeWritable`).
- Молоко в допы не попадает: ключ `milk` отфильтровывается при записи связей и при миграции.

## 3. Объёмы

```
Объёмы:
  1) размеры карточки (products.group_id + variant_label + price)   ← канон
  2) volume_schemes + product_volume_prices (только если у карточки нет SKU)
```

`volumesForCard()` (`backend/src/modules/catalog/volumeScheme.ts`) и витрина
(`guestMenuConfig.ts`) применяют именно этот порядок. Контракт `volumes` не менялся.

## 4. Молоко

- Сущность `milk_schemes` / `milk_scheme_variants`, в UI — раздел «Молоко».
- Исторически молоко лежало в `modifier_schemes` под `group_key = 'milk'`;
  такие строки переносит `migrateMilkFromAddonSchemes()` (`milkFromAddons.ts`).
- В `product_addon_categories` молоко не пишется; ключ `milk` отклоняется API.

## 5. Обязательный выбор

`choice-schemes` — отдельная сущность, в этой серии не менялась.

## 6. Что осталось легаси (runtime читает, UI не пишет)

| Легаси | Почему остаётся |
|---|---|
| `volume_schemes` | у части карточек ещё нет размеров-SKU (dev: 3, прод: 6) |
| `modifier_schemes` | карточки, чьи опции не смапились на категорию (у товара-опции нет `category_id`) |
| `addon_groups` + `product_addon_groups` | старые связи; новые галки идут в `product_addon_categories` |

Таблицы не удаляются: DROP — отдельная команда владельца (`docs/PLAN-DROP-SCHEME-TABLES.md`).

# Допы из «настоящих» групп: одна модель (группа → галки → допы)

Дата: 2026-12-04 · HEAD до правок: `468dc0f`

## STEP 0 — что такое «группа»

| Вопрос | Ответ (факт из кода/БД) |
|---|---|
| Где в админке «Группы» | `frontend-admin/src/pages/MenuGroups.tsx:22` → `GET /api/admin/categories` |
| Таблица групп | **`categories`** (`id` PK, `name`, `parent_id`, `sort_order`, `available`) |
| Товар лежит в группе через | **`products.category_id`** (в dev: 12 товаров, у 7 задан `category_id`) |
| `product_groups` | это НЕ группы меню — это карточка с размерами (SKU), к фиче не относится |
| `parent_product_id` / `is_group` | иерархия папок **ЭвотОтора** (parentUuid), не UI-группы |

Итог: **группа = `categories`, товар в группе = `products.category_id`**.

## STEP 1 — связь товар → чужие группы

Новая таблица (миграция `097_product_addon_categories.sql`) — ссылка на **ту же** сущность:

```sql
CREATE TABLE product_addon_categories (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, category_id)
);
```

- `setAddonCategoryIds()` (`catalog/categoryAddons.ts`) пишет связи **на все размеры карточки** (`cardProductIds`).
- Старая `product_addon_groups` не удалена и работает как совместимость (см. STEP 3), но в UI больше не используется.

## STEP 2 — UI карточки

Новый блок **«Допы: группы товаров»** (`components/CardOptions.tsx`, `CategoryPicker`):

- список групп из `GET /products/:id/addon-categories`; **своя группа товара исключена** на сервере и в UI;
- под галкой — число товаров («6 тов.») и кнопка «состав» (превью имён);
- сохранение двумя равнозначными путями: кнопка **«Сохранить допы»** (`POST /products/:id/addon-categories`) или **основная «Сохранить»** карточки (поле `addonCategoryIds` в `POST /products` / `POST /product-groups`);
- никакого «второго скрытого смысла»: и там, и там пишется один и тот же набор связей.

## STEP 3 — runtime

`catalog/productAddons.ts:70` — приоритет источников:

```
1) product_addon_categories  → categoryAddonToppings(): товары групп (is_group=0, available)
2) product_addon_groups      → совместимость со старыми галками справочника добавок
3) modifier_scheme_id        → легаси-схемы старых карточек (не удалены)
```

Опции из групп каталога: `id = -(3_000_000 + productId)`, `groupKey = String(categoryId)`,
`priceRub` = цена товара, `evotorUuid` = uuid точки, `available` = есть uuid (для платных).
Используется одним входом в каталоге кассы, `configuration`, PWA и валидации заказа.
PWA подписывает секции именем группы (`loadCategoryMeta`), касса получает `groupKey = id`.

Контракт APK не менялся: `name`, `priceRub`, `evotorUuid`, `groupKey`, `available`.

## STEP 4 — тесты

Новый файл `backend/src/__tests__/category-addons.test.ts` (6 кейсов):

1. своя группа не предлагается, чужая — с составом (count + goodsList);
2. галка «Сиропы» (2 товара) → `configuration.additions` ≥ 2, `groupKey` = id группы;
3. каталог кассы и PWA отдают те же допы (PWA подписывает секцию именем группы);
4. снятая галка → `additions: null`;
5. свою группу назначить нельзя (400);
6. основная кнопка «Сохранить» (`addonCategoryIds`) сразу даёт допы.

Прогон: **backend 1394** (было 1388), **admin 388**, `tsc --noEmit` и `vite build` — зелёные.

Живая проверка (dev, затем данные убраны): Капучино → галка группы «Добавки»
→ `configuration.additions` = 6 позиций, `groupKey: "4"`.

## STEP 5 — что осталось легаси

- `modifier_schemes` / `modifier_scheme_options` — читаются только у карточек без галок; UI больше не требует.
- `addon_groups` + `modifiers` — старый справочник; используется, если у товара есть старые галки, и разделом «Схемы добавок» (легаси-инструмент). Новые допы его не требуют.
- `product_addon_groups` — совместимость со старыми галками.
- `groupNameForKey` (захардкоженные «Молоко/Сиропы/Сахар/Добавки») остался только в пути синхронизации папок Эвотра для старого справочника; для новой модели не вызывается.
- `milk_schemes` не тронуты: молоко остаётся отдельным блоком, в группу допов его никто не кладёт автоматически.

## WHAT NOT TOUCHED

Лояльность, poll, очередь бариста, фискализация/чеки, предзаказы, склад, техкарты,
контракты кассы и PWA, схемы молока, размеры/объёмы. STEP-9 / DROP не выполнялся.

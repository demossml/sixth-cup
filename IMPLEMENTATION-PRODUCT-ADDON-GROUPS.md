# Реализация: универсальные группы и дополнительные опции

Дата: 2026-12-04 · План: [docs/PLAN-PRODUCT-ADDON-GROUPS.md](./docs/PLAN-PRODUCT-ADDON-GROUPS.md)

## Изучено до кода (ТЗ §9)

- Группы каталога — `categories` (админка «Каталог → Группы»); товары — `products`.
- «Группы добавок» — `addon_groups` (с миграции 095: `is_addon`, `min_select`, `max_select`, `zero_label`, `sort_order`).
- Позиции группы — `modifiers` (справочник добавок) с `group_key`; товар-зеркало в категории «Добавки» даёт uuid Эвотра.
- Легаси-схемы `modifier_schemes` / `modifier_scheme_options` — старый способ, оставлен.
- Поток данных: `GET /api/devices/catalog` (касса), `GET /api/devices/products/:id/configuration`,
  `GET /api/directory` + `/config/:id` (PWA), `orders/pricing.ts` (заказ).

## Что изменено

### База
`096_product_addon_groups.sql` — таблица связей `product_addon_groups(product_id, group_key, sort_order)`.
Backfill из JSON `visible_addon_groups` (кроме служебного `milk`).

### Backend
| Файл | Роль |
|---|---|
| `catalog/productAddons.ts` | новый: `addonGroupKeysForProduct`, `setAddonGroupKeys`, `hasAddonGroups`, `addonOptionsForProduct` |
| `catalog/groupOptions.ts` | `groupCatalogToppings()` — опции групп с детерминированными id (корзина/чек) |
| `devices/routes.ts`, `catalog/productConfig.ts`, `catalog/guestMenuConfig.ts`, `catalog/readiness.ts`, `orders/pricing.ts` | все читают опции через `addonOptionsForProduct` — один источник |
| `admin/routes.ts` | `POST /products/:id/option-groups` сохраняет **только связи** (без копирования в схему); новый `GET /products/:id/addon-groups` |

### Админка
Карточка товара: блок **«Дополнительные группы для этого товара»** — чекбоксы групп
(только с признаком «используется как добавка»), количество реальных позиций, подписи
«обязательно», «до N», «zero: «Без сиропа»». Кнопка «Сохранить группы».

## Проверка критерия готовности (ТЗ §9, dev)

```
POST /addon-groups {"label":"Молоко","key":"milk_test","zeroLabel":"Обычное молоко"}
  → группа создана
POST /modifiers {"name":"Кокосовое-тест","groupKey":"milk_test"} ×2
POST /products/185/option-groups {"groups":["milk_test"]}
  → {"groups":["milk_test"],"options":3,"goods":{"milk_test":2}}

GET /api/directory/config/185 → [("milk_test","Молоко",["Обычное молоко","Кокосовое-тест","Овсяное-тест"])]
GET /api/devices/catalog       → те же 4 опции (Обычное + 3 молока)
GET /api/devices/products/185/configuration → те же 4 опции

# добавили третье молоко в группу, карточку НЕ сохраняли:
GET /api/directory/config/185 → [..., "Миндальное-тест"]   ← подхватилось сразу
```

Тестовые данные после проверки удалены, dev-справочник вернулся в прежнее состояние.

## Тесты

`backend/src/__tests__/card-only-options.test.ts` (+3 кейса):
1. новая позиция в группе сразу видна товару без повторного сохранения карточки (и исчезает при выключении);
2. выключенная группа убирает секцию, удалённая из справочника — не ломает карточку;
3. заказ принимает опцию группы и считает её цену (200 + 55 = 255).

Итого: **backend 1384 зелёных**, admin **388**, typecheck/build ok.

## Не трогали

- Фискализация, лояльность, очередь бариста, предзаказы, техкарты, склады.
- Легаси-схемы, milk-схемы, размеры (объёмы) — работают как раньше.
- Демо-группы и демо-товары не создавались (ТЗ §10): в коде нет ни одного названия группы/товара.

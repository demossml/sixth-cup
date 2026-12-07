# Комбо

Комбо — **одна** продаваемая позиция кассы: в чек уходит uuid самого комбо, состав не разбирается
(`sellAs = single_product`).

## Модель данных

| Где | Что |
|---|---|
| `products.is_combo = 1` | признак комбо (обычный товар, плитка видна на кассе) |
| `products.combo_auto_apply` | применять автоматически, когда все компоненты в корзине (по умолчанию 1) |
| `combo_components` | состав: `combo_product_id`, `component_product_id`, `qty`, `sort_order` |

Инварианты: компонент не может быть комбо, `qty ≥ 1`, при сохранении состава — минимум 2 товара.
Товары-компоненты здесь **не создаются** — только выбираются из существующих.

## Admin API

| Method | Path | Тело / query | Ответ |
|---|---|---|---|
| GET | `/api/admin/combos` | `?storeUuid=` | `{ ok, combos }` |
| GET | `/api/admin/combos/:productId` | `?storeUuid=` | `{ ok, combo }` или 404 |
| POST | `/api/admin/combos` | `{ name, priceRub, categoryId?, imageUrl?, autoApply?, items[] }` | `{ ok, combo }` |
| PUT | `/api/admin/combos/:productId` | `{ name?, priceRub?, categoryId?, imageUrl?, autoApply?, available? }` | `{ ok, combo }` |
| PUT | `/api/admin/combos/:productId/components` | `{ items: [{ productId, qty, sortOrder? }] }` | `{ ok, combo }` |
| DELETE | `/api/admin/combos/:productId` | — | `{ ok }` — мягкое: `available=0` |

Сохранение ставит товар в тот же outbox `PRODUCT`, что и обычный товар (`enqueueProductSync`).

## Каталог кассы

`GET /api/devices/catalog` → аддитивный ключ `combos` и `features.combos`:

```json
{
  "combos": [{
    "id": 120,
    "name": "Комбо: капучино + круассан",
    "priceRub": 350,
    "imageUrl": null,
    "autoApply": true,
    "evotorUuid": "c4582341-…",
    "sellAs": "single_product",
    "components": [{ "productId": 4, "qty": 1, "name": "Капучино 300", "evotorUuid": "…" }]
  }]
}
```

`evotorUuid` комбо и компонентов — **только для запрошенной точки** (как у `toppings`).

## Готовность (админка)

`GET /api/admin/products` для комбо отдаёт `evotorReady` / `evotorReadyReason`:

| Причина | Что значит |
|---|---|
| `combo_no_components` | состав пуст |
| `combo_component_not_ready` | компонент не выгружен на точку |

## Экран

«Комбо» в сайдбаре (рядом с «Каталог и касса»): список с готовностью, состав и автосборка;
в форме — только существующие обычные товары (не комбо, не служебные, не группы).

**Группа обязательна на практике.** Касса строит чипы и плитки по группам каталога: комбо без
`categoryId` попадает в `products[]`, но не появляется ни в одной категории. В форме есть выбор
группы; если оставить пусто, в списке комбо будет «не задана».

## Как создать комбо

1. Сайдбар → «Комбо» → «Новое комбо».
2. Название, цена, **группа**, автосборка.
3. Добавить **минимум два** товара в состав, указать количество.
4. Сохранить → товар с `is_combo=1` уходит в выгрузку тем же outbox, что обычный товар.

Готовность в списке: нужен uuid самого комбо **и** каждого компонента на точке.

`autoApply` пока справочное поле — автосборку выполняет касса, APK про него ещё не знает.

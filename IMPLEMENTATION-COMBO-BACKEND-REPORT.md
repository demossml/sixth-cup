# ИТОГ: Combo (отдельная позиция Эвотор) — backend + admin

Дата: 2026-12-07. Режим зафиксирован: комбо = **одна** продаваемая позиция (`sellAs = single_product`),
состав в чеке не разбирается.

## HEAD / version

| | |
|---|---|
| HEAD на входе | `8fe31aa` |
| HEAD после серии | см. `git rev-parse --short HEAD` после коммита |
| Миграция | **104_combos** (номер = последняя 103 + 1; 101 исторически пропущен) |

## STEPs B0–B6: PASS/FAIL

| STEP | Что | Тесты | Статус |
|---|---|---|---|
| B0 | baseline (HEAD, миграции, точки расширения) | не запускались | **PASS** |
| B1 | миграция + схема | `combo-schema.test.ts` (2) | **PASS** |
| B2 | доменный модуль `catalog/combo.ts` | `combo-domain.test.ts` (5) | **PASS** |
| B3 | admin API | `combo-admin.test.ts` (5) | **PASS** |
| B4 | devices catalog | `combo-catalog.test.ts` (4) + GUARD `device-catalog`, `addons-*` | **PASS** |
| B5 | admin UI «Комбо» | `tsc -b`, `vitest` (388), `build` | **PASS** |
| B6 | push/readiness/docs | `combo-readiness.test.ts` (2), `docs/COMBOS.md` | **PASS** |
| B7 | self-check | typecheck 5/5, backend **1483 passed** | **PASS** |

Полный прогон backend: **1483 passed** (было 1465 до серии, +18 новых).

## Migration number

`backend/src/db/migrations/104_combos.sql`:

- `products.is_combo INTEGER NOT NULL DEFAULT 0`
- `products.combo_auto_apply INTEGER NOT NULL DEFAULT 1`
- таблица `combo_components(combo_product_id, component_product_id, qty, sort_order)` + 2 индекса

Применена на dev-БД и записана в `schema_migrations`; на чистой БД проверена тестом.

## API paths live

| Method | Path |
|---|---|
| GET | `/api/admin/combos?storeUuid=` |
| GET | `/api/admin/combos/:productId?storeUuid=` |
| POST | `/api/admin/combos` |
| PUT | `/api/admin/combos/:productId` |
| PUT | `/api/admin/combos/:productId/components` |
| DELETE | `/api/admin/combos/:productId` (мягкое: `available=0`) |

Каталог: `GET /api/devices/catalog` → `combos[]` + `features.combos`.

## Catalog sample (один объект)

```json
{
  "id": 120,
  "name": "Комбо: капучино + круассан",
  "priceRub": 350,
  "imageUrl": null,
  "autoApply": true,
  "evotorUuid": "c4582341-…",
  "sellAs": "single_product",
  "components": [
    { "productId": 4, "qty": 1, "name": "Капучино 300", "evotorUuid": "…" }
  ]
}
```

На dev-smoke: `combos: []`, `features: {serverCatalog:false, combos:false}` — аддитивно, старые
сборки APK ничего не замечают.

## What NOT changed

- loyalty resolve/poll, wipe-catalog, PWA guest game — не тронуты.
- Отдельный Evotor-клиент не писался: выгрузка через общий `enqueueProductSync` (тот же outbox `PRODUCT`).
- Компоненты **не создаются** автоматически.
- `sellAs=discount_components` не реализовывался.
- Name-match toppings path не удалялся.
- Stock/inventory логика не менялась.

Изменения вне новых файлов (осознанные, минимальные):

1. `backend/src/modules/admin/routes.ts` — блок `/combos*`, поля `isCombo`/`comboAutoApply` и
   готовность комбо в `GET /products`.
2. `backend/src/modules/devices/routes.ts` — ключ `combos` + `features.combos`.
3. `backend/src/__tests__/server-catalog.test.ts` — `features` проверяется через `toMatchObject`
   (появился аддитивный `features.combos`).
4. `frontend-admin`: страница `Combos.tsx`, роут `/combos`, пункт меню, типы `Product`.

## Residual risks

1. **autoApply** в v1 хранится и отдаётся, но автосборку выполняет касса — APK её пока не знает;
   до релиза APK это поле справочное.
2. **Состав в чеке не разбирается** — списание идёт по нормам самого комбо-товара; если у комбо нет
   техкарты, склад по нему не спишется (та же ситуация, что у обычного товара). Отчёт «Покрытие техкарт»
   это показывает.
3. **DELETE мягкое**: комбо остаётся в номенклатуре точки с `available=0` — на кассе не продаётся,
   история и uuid сохраняются.
4. `combo_components` не связан с `evotor_uuid` — uuid берутся из `product_store_links` точки.

## Push

Не пушил: по правилам серии push — только по отдельной команде владельца.

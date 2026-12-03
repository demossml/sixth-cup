# STEP-0 — видимость групп опций: baseline (только чтение)

Дата: 2026-12-03. HEAD: `d04cc94`. Код не менялся.

## 1. Схема БД

- Последняя миграция: `backend/src/db/migrations/091_addon_group_presentation.sql`.
- `PRAGMA table_info(products)` — поля `visible_addon_groups` **нет**.
- `PRAGMA table_info(product_groups)` — поля `visible_addon_groups` **нет**.
- Значит модель «включённые группы» создаётся с нуля миграцией `092`.

## 2. Call-sites сборки опций

| # | Файл:строка | Роль | Можно ли фильтровать |
|---|---|---|---|
| 1 | `backend/src/modules/devices/routes.ts:766` | касса: `/api/devices/catalog` → `toppings[]`, `config.addons` | **да** (презентация) |
| 2 | `backend/src/modules/catalog/productConfig.ts:301` | касса: `/api/devices/products/:id/configuration` → `milk`, `additions` | **да** (презентация) |
| 3 | `backend/src/modules/catalog/guestMenuConfig.ts:355` | PWA: `/api/directory/config/:id` → `addons`, `milk` | **да** (презентация) |
| 4 | `backend/src/modules/catalog/readiness.ts:240` | админка: «Готовность кассы» | да, чтобы не ругаться на скрытое владельцем |
| 5 | `backend/src/modules/orders/pricing.ts:126` | **валидация заказа** (`allowedOptions`, пустая uuid-map) | **НЕТ — не менять** |
| 6 | `backend/src/integrations/evotor/sync/ProductPushService.ts:306` | legacy-зеркало `productExtra.toppings` в облако Эвотор | **не трогаем** в этой серии: изменение меняет `syncHash` и вызовет массовый перепуш; APK читает `/catalog` |

## 3. Ловушка pricing (подтверждена)

`orders/pricing.ts:126`:
```ts
for (const t of buildCatalogToppings(db as Database.Database, schemeId, new Map())) addons.set(Number(t.id), t)
```
Пустая карта UUID ⇒ у платных опций `available:false`. `allowedOptions()` не фильтрует по `available`,
поэтому заказ принимается. Если встроить отбрасывание внутрь `buildCatalogToppings`, платные добавки
исчезнут из `allowedOptions` → `ModifierError('modifier_not_allowed')` на легитимных заказах.

**Вывод:** фильтр видимости — только в call-sites 1–4.

## 4. Текущая семантика «не в продаже»

- `products.available=0` → `available:false` (отдаётся);
- нет `evotor_uuid` на точке → платная опция `available:false` (отдаётся);
- `product_store_availability=0` → учитывается в PWA (`guestMenuConfig.sellableProducts`), **не учитывается** на кассе;
- `addon_groups.active=0` → учитывается в PWA (`buildAddons`), **не учитывается** на кассе;
- склад — **не читается** ни в `modules/catalog`, ни в `modules/devices`.

## 5. Тесты рядом (для регресса)

`addons-e2e.test.ts`, `addons-milk-scheme.test.ts`, `addons-catalog-regressions.test.ts`,
`addons-category-dedupe.test.ts`, `device-catalog.test.ts`, `server-catalog.test.ts`,
`product-configuration-fixture.test.ts`, `product-config-groups.test.ts`,
`catalog-readiness.test.ts`, `directory-menu.test.ts`, `directory-store-parity.test.ts`,
`catalog-visibility.test.ts`, `preorder-service.test.ts`, `choice-pricing.test.ts`,
`contract-admin-routes.test.ts`.

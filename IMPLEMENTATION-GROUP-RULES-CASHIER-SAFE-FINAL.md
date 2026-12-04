# ИТОГ: правила групп, дефолты и лимиты — касса-safe

Дата: 2026-12-04. HEAD: `4c9bcab`. База серии: `aabfbd1^` (после прошлой серии чисток).

## Коммиты серии

| PHASE | Коммит | Что |
|---|---|---|
| 0 | `aabfbd1` | Baseline: снимки `/catalog` и `/configuration` (dev-копия + прод), замороженный набор ключей, counts |
| 1 | `60a45bd` | Правила группы (`selection_mode/min_select/max_select/zero_label`) на `categories`, миграция 099, админка, `additionGroups`/`addonGroups` |
| 2 | `7e34b0c` | `default_product_id` на связи (миграция 100), дефолт 0 ₽ → `isDefault + zeroOption` без uuid, выбор дефолта в карточке |
| 3 | `ec08166` | Секционный `max_select` в валидации заказа, `additions.required` от `min_select`, `docs/CASHIER-GROUP-RULES-CONTRACT.md` |
| 4 | `8b39df2` | Молоко не дублируется в допах (по данным молочной схемы, без имён групп) |
| 5 | `4c9bcab` | Схемы → галки групп: приоритеты, counts, проверка scheme-only и покрытого случая |

## Чек-лист «касса в проде»

- [x] **Капучино: volumes ≥ 1** — dev 185/186: 1 (SKU нет, схема-фолбэк), прод: 3 размера-SKU
- [x] **toppings/additions не пустеют на точке с uuid** — dev 185: 3 опции, prod-подобная выборка: 29 опций на 3 SKU
- [x] **zero default не требует uuid** — тест `category-addon-default`: `available:true`, `sendToReceipt:false` без `product_store_links`
- [x] **scheme-only SKU ещё отдают options** — dev 185/186: `schemeId 27`, 3 опции, `configErrors: []`
- [x] **milk block форма как в baseline** — ключи и количество вариантов совпали (3 → 3), `required:true`
- [x] **Contract freeze**: ключи baseline ⊂ новые; добавлены только `additionGroups` (configuration) и `addonGroups` (catalog)

### Автоматическая сверка baseline ↔ HEAD (реальный runtime, dev-копия)

```
cfg 185: missing keys: none | added: ['additionGroups']
  additions[185] schemeId 27 -> 27, options 3 -> 3
  milk options: 3 -> 3 ; configErrors: [] -> []
catalog: products 15 -> 15, toppings count same for all, product keys missing: none, added: ['addonGroups']
topping keys missing: none
```

## Проверки

| Проверка | Результат |
|---|---|
| backend полный `vitest run` | **1418 passed** |
| backend targeted (device-catalog, product-configuration, category-addons, addons-e2e, guest-menu, новые файлы) | 9 файлов, 68 тестов passed |
| backend `tsc --noEmit` / `npm run build` | ok / build success |
| admin `vitest run` | 388 passed |
| admin `tsc -b --noEmit` / `npm run build` | ok / ok |
| WHAT NOT TOUCHED | loyalty, poll, SellHandler, APK-репозиторий, wipe/purge Evotor, DROP таблиц — не тронуты |

## Что теперь умеет админка (по требованию владельца)

- «Каталог → Группы»: режим (один/несколько), минимум, максимум, подпись «без добавки»;
- карточка товара: галки групп + выбор дефолтной опции из товаров этой группы;
- молоко — отдельный блок, в допы не попадает даже если отмечена группа с молочными товарами.

## Что осталось (осознанно)

1. **Жёсткая блокировка минимума на кассе** — сейчас `min_select` даёт `required:true` и
   предупреждение `group_min_not_met:<key>` в расчёте, но не отказ: текущий APK может не присылать
   обязательный выбор. Включается после релиза APK, читающего `additionGroups`.
2. **Домиграция схем** — 2 карточки на dev (185/186) и часть из 40 на проде живут на легаси-схеме,
   пока у товаров-опций нет `category_id`. Список — в `PHASE-5-MIGRATE-SCHEME-TO-GROUPS.md`.
3. **Объёмы** — 3 карточки dev / 6 прод на `volume_scheme_id`: нужны размеры-SKU, чтобы уйти со схемы.
4. **DROP таблиц схем** — только по отдельной команде владельца.
5. **Push/deploy** — по команде владельца. После деплоя на проде проверить:
   `/api/devices/products/1/configuration` (29 опций, `schemeId: null`), `additionGroups` в ответе,
   админка «Группы» сохраняет правила, карточка сохраняет дефолт.

# ИТОГ: убрали схемы объёмов и добавок из админки и операторского пути

Дата: 2026-05-21. HEAD: `dd3d8d9`. База серии: `4afa8a4^`.

## Коммиты серии

| PHASE | Коммит | Что |
|---|---|---|
| 1 | `4afa8a4` | UI: убраны разделы «Схемы объёмов»/«Схемы добавок», легаси-блоки в карточке, из payload убраны `modifierSchemeId`/`volumeSchemeId` |
| 2 | `26c075d` | API: запись в `/volume-schemes` и `/modifier-schemes` → 410 в production; GET остаётся |
| 3 | `c671220` | Данные: миграция 098 переводит схемы в галки групп каталога, идемпотентно |
| 4 | `55d79f7` | Объёмы: зафиксирован приоритет SKU, схема только фолбэк |
| 5 | `dd3d8d9` | Один путь: удалены мёртвые страницы и остатки схемы объёмов в карточке, `docs/ADMIN-CATALOG-MODEL.md` |

## Чеклист 10/10

- [x] В Shell нет «Схемы объёмов» / «Схемы добавок»
- [x] В карточке нет legacy UI схем объёмов и добавок (нет ни `<details>`, ни Select, ни запроса `/volume-schemes`)
- [x] CategoryPicker («Допы: группы товаров») на месте, галки сохраняются в `product_addon_categories`
- [x] Молоко (`/milk-schemes`) и обязательный выбор (`/choice-schemes`) остались в меню и работают
- [x] POST/DELETE volume/modifier schemes → 410 в production (тест `legacy-scheme-write-guard`)
- [x] Перенос схем в галки работает и идемпотентен (тест `scheme-to-category-migration`, 4 кейса)
- [x] Объёмы из SKU; фолбэк на схему только без размеров (комментарий + `volumesForCard`)
- [x] WHAT NOT TOUCHED соблюдён: loyalty, poll, SellHandler, APK, milk/choice — не менялись
- [x] Нет секретов в диффе серии (`grep` по добавленным строкам)
- [x] Отчёты по фазам + этот финальный отчёт

## Прогоны

| Проверка | Результат |
|---|---|
| backend `vitest run` | **1402 passed** |
| admin `vitest run` | **388 passed** |
| admin `tsc -b --noEmit` | ok |
| admin `npm run build` | ok |

## Counts до / после

| Метрика | dev до | dev после | прод до |
|---|---|---|---|
| products | 15 | 15 | 146 |
| products с `modifier_scheme_id` | 2 | 2 (не смапились: у товаров-опций нет категории) | 40 |
| products с `volume_scheme_id` | 3 | 3 (нет размеров-SKU) | 6 |
| `product_addon_categories` | 0 | 0 (на dev нечего мапить) | 0 |

Миграция 098 на проде смапит опции, у которых есть категория (сиропы — категория 12, 24 позиции),
и снимет `modifier_scheme_id` только у тех карточек, где галки появились. Карточки с опциями
без категории остаются на легаси-схеме — это ожидаемо и отражено в PHASE-3.

## Что осталось (осознанно)

1. **Объёмы на схеме**: dev 3 карточки (45, 185, 186), прод 6 — у них нет размеров-SKU.
   Нужно завести размеры в карточке; после этого объёмы пойдут из SKU, схему можно обнулить.
2. **Схемы добавок с опциями без категории**: перенос невозможен без категории у товара-опции.
   Варианты: проставить категорию товару, либо отметить галки групп вручную.
3. **DROP таблиц** `volume_schemes*`, `modifier_schemes*`, `addon_groups` — только по отдельной
   команде владельца; план лежит в `docs/PLAN-DROP-SCHEME-TABLES.md`, SQL не исполнялся.
4. **Push/деплой** — по команде владельца. После деплоя проверить на проде: бандл админки без
   разделов схем, `GET /products/:id/addon-categories`, состав групп в `/api/devices/catalog`
   и `/configuration`.

## Команды проверки

```bash
cd backend && npx vitest run
cd frontend-admin && npm run vitest 2>/dev/null || npx vitest run
cd frontend-admin && npx tsc -b --noEmit && npm run build
grep -rn "Схемы объёмов\|Схемы добавок" frontend-admin/src   # пусто
```

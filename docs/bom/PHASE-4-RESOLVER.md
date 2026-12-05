# ФАЗА 4 — единый резолвер молока

Дата: 2026-12-05. HEAD на входе: `bc8602b` (фаза 3a).

## Зачем

До фазы молоко собиралось в **шести местах** шестью разными SQL-запросами. Любая новая логика
(база из техкарты, группа вместо схемы) расползлась бы по ним по-разному. Теперь есть одна функция
и один запрос вариантов.

## Что сделано

Новый модуль `backend/src/modules/catalog/milkResolver.ts`:

| Функция | Что делает |
|---|---|
| `milkSchemeVariants(db, schemeId)` | единственный SQL по вариантам схемы: активность варианта и схемы, цена и доступность товара |
| `activeMilkVariants(db)` | все варианты всех активных схем одним запросом (постер, отчёты) |
| `resolveMilkForSku(db, skuId, ctx)` | «какое молоко предлагать»: `source: 'scheme' \| 'group' \| 'none'`, `required`, готовые к выдаче опции |

`source='group'` пока возвращает `none` — ветка появится в фазе 6 и включится флагом.

## Кто переведён (все шесть)

| Потребитель | Было | Стало |
|---|---|---|
| `catalog/productConfig.ts` (configuration) | `isGroupVisible` + `filterMilkOptions(milkForProduct(...))` + `milkSchemeRequired` | `resolveMilkForSku` |
| `devices/routes.ts` (каталог) | то же, свой кэш по `schemeId+visible` | `resolveMilkForSku` + кэш опций и обязательности |
| `catalog/guestMenuConfig.ts` (PWA) | свой SQL + своя доступность по `sellable` | `resolveMilkForSku` (channel `directory`) |
| `orders/pricing.ts` (цена/валидация) | `getMilkScheme` (варианты из `listMilkSchemes`) | `milkSchemeVariants` |
| `catalog/readiness.ts` (готовность) | свой SQL с подзапросом `schemeActive` | `milkSchemeVariants` |
| `admin/posterCatalog.ts` (постер) | свой SQL | `activeMilkVariants` |

Записывающие пути (`admin/routes.ts`, `privateScheme.ts`, `milkFromAddons.ts`) намеренно остались
своими — это CRUD и миграция, а не выдача.

## Диагностика

`GET /api/admin/reports/milk-resolver-diff?storeUuid=…` — независимо пересобирает `configuration`
для каждой карточки со схемой и сравнивает набор опций с резолвером. Расхождение = баг в одном из путей.

Проверка на dev-копии (точка `store-res`, карточки 185/186):

```
checked: 2 · mismatches: 0
185 Капучино  resolver [1,2,11] · cfg [1,2,11] · required true/true
186 Латте     resolver [1,2,11] · cfg [1,2,11] · required true/true
```

Ответ `configuration` до/после: те же ключи, тот же `milk` (включая `notReadyReason` и `required`).

## Проверки

| Проверка | Результат |
|---|---|
| backend `vitest run` | **1444 passed** (новый `milk-resolver.test.ts`, 5 кейсов) |
| golden-фикстуры фазы 0 | зелёные без пересоздания |
| admin | не менялся в этой фазе (388 passed из фазы 2) |

Тесты: резолвер отдаёт ровно то же, что прежний путь (сверка с `milkForProduct`); снятая галка
«молоко» убирает блок; варианты читаются с ценой товара; diff-эндпоинт = 0 расхождений;
без `storeUuid` — 400.

## Gate

- [x] Ответ кассы идентичен (golden + diff = 0).
- [x] Все шесть читающих мест используют одну функцию.
- Дальше: фаза 5 — предложение «молоко входит / за доплату» по техкарте (только показывает).

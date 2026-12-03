# IMPLEMENTATION: карточка как единственное место настройки

Дата: 2026-12-03 · Ветка: `main` · Базовый HEAD: `ca69171` (fix(admin): показать в карточке все группы из справочника)

Решения владельца, зафиксированные до начала работ:
**объёмы = SKU карточки**, **молоко — отдельный блок в карточке**, **общая схема клонируется при правке** (copy-on-write).

STEP-9 (DROP легаси-таблиц) **не выполнялся** — по условию требуется отдельная команда.

## 0. Baseline

- `HEAD = ca69171`, рабочее дерево чистое (кроме посторонних `AUDIT_6_7_COFFEE*` и удалённого `IMPLEMENTATION-BARISTA-BACKEND-PWA-REPORT.md`, которые не трогались).
- Миграций не добавлялось: все нужные колонки уже есть (`products.visible_addon_groups`, `modifier_schemes`, `milk_schemes`, `volume_schemes`, `product_groups`, `product_volume_prices`).
- Точки сборки опций зафиксированы заранее: `devices/routes.ts:773` (catalog), `productConfig.ts:304` (configuration), `guestMenuConfig.ts:438` (directory), `orders/pricing.ts:126` (заказ — **не менялся**).

## 1. Diff по шагам

### STEP-1. Объёмы: единственный источник — размеры карточки

| Файл | Что сделано |
|---|---|
| `backend/src/modules/catalog/volumeScheme.ts` | новый `volumesForCard()`: если у карточки >1 SKU — объёмы из `products.group_id`, иначе прежняя схема объёмов. В `ResolvedVolume` добавлено необязательное `productId` (контракт не переименован) |
| `backend/src/modules/devices/routes.ts:803` | `volumesForProduct` → `volumesForCard` (каталог кассы теперь видит размеры) |
| `frontend-admin/src/pages/MenuProducts.tsx` | блоки «Схема объёмов» и «Цены объёмов» убраны в `<details>` «Легаси: схема объёмов (не используется)»; размеры редактируются на месте («Добавить размеры») |
| `docs/VOLUMES-SINGLE-SOURCE.md` | новый документ |

### STEP-2. Добавки и молоко — из карточки, общая схема клонируется

| Файл | Что сделано |
|---|---|
| `backend/src/modules/catalog/privateScheme.ts` | **новый модуль**: `modifierSchemeUsage`, `milkSchemeUsage`, `cloneModifierScheme`, `cloneMilkScheme`, `privateAddonSchemeFor`, `privateMilkSchemeFor`, `milkVariantsOf`. Схема находится на уровне карточки (размеры + сама карточка), при общей схеме — клон и переназначение **всем размерам карточки** |
| `backend/src/modules/admin/routes.ts` | `POST /api/admin/products/:id/addons` и `POST /api/admin/products/:id/milk` → `{ schemeId, cloned }` |
| `frontend-admin/src/components/CardOptions.tsx` | **новый**: `AddonsEditor` (позиции + группы + zero-option + обязательность + лимит) и `MilkEditor` (бесплатное/платное молоко, товар Эвотра, «по умолчанию») |
| `frontend-admin/src/pages/MenuProducts.tsx` | редакторы встроены в карточку; прежние селекты схем спрятаны в «Легаси: назначить готовую схему …» |

### STEP-3. Группы добавок — справочник владельца, без хардкода

| Файл | Что сделано |
|---|---|
| `backend/src/modules/catalog/addonScheme.ts` | `normalizeAddonGroupKey` пропускает любой slug (`/^[a-z0-9_]{1,32}$/`), а не сваливает в `extra`; добавлен `slugifyGroupLabel` (транслит «Пенки» → `penki`) и `resolveGroupSlug` |
| `backend/src/modules/catalog/visibleAddonGroups.ts` | произвольные ключи групп в галках |
| `backend/src/modules/admin/routes.ts` | `POST /addon-groups` (ключ из названия или явный, дубль → 409), `DELETE /addon-groups/:key` (непустая группа → 409 с объяснением); `addonGroupKeySchema` и `POST /modifiers` больше не ограничены списком из 9 ключей; **`GET /addon-groups/all` больше не подставляет константы, когда справочник пуст** |
| `frontend-admin/src/pages/MenuGroups.tsx` | блок «Группы добавок»: «Новая группа», удаление, пустое состояние; `ADDON_GROUPS_FALLBACK` **удалён** |
| `frontend-admin/src/pages/AddonSchemes.tsx` | `ADDON_GROUPS_FALLBACK` **удалён**, пустое состояние «Групп нет — создайте…» |
| `frontend-admin/src/lib/addonScheme.ts` | `normalizeGroupKey` сохраняет ключи владельца, легаси `topping/other/milk` по-прежнему схлопываются |

### STEP-4. Синхронизация касса ↔ PWA

- Добавки: один билдер (`buildCatalogToppings`) + один фильтр (`filterToppings`) для `devices` и `directory`; галки — из карточки, «в продаже» — по точке.
- Объёмы: `catalog` и `configuration` теперь отвечают одинаково (см. STEP-1 и обновлённый тест `product-configuration-proxy`).
- `orders/pricing.ts` **не трогался**: заказ по-прежнему валидируется по полной схеме.

### STEP-5…8. Проверки и артефакты

- Guard: `tsc --noEmit` (backend + admin), `vitest` backend полный, `vitest` admin, `vite build` admin, `git diff --check`.
- Документы: `docs/VOLUMES-SINGLE-SOURCE.md`, `docs/CARD-ONLY.md`, этот отчёт.

## 2. curl evidence (dev, backend на :3000)

**1) Карточка с 3 SKU + молоко + 2 группы добавок**

```
POST /api/admin/product-groups {"variants":[200 мл / 300 мл / 400 мл]} → groupId=10
POST /api/admin/products/190/addons {"options":[{syrup},{foam}]} → {"ok":true,"schemeId":28,"cloned":false}
POST /api/admin/products/190/milk   {"variants":[Обычное(isFree), Овсяное(sendToReceipt)]}
→ схема молока 2, варианты созданы
POST /api/admin/products/191/addons → {"schemeId":28,"cloned":false}   # та же карточка, та же схема
sqlite: 190/191/192 → modifier_scheme_id=28, milk_scheme_id=2          # настройка разошлась на все размеры
```

**2) configuration: объёмы, молоко, добавки, без ложных `links`**

```
GET /api/devices/products/190/configuration?storeUuid=store-curl-67
volumes:   [('200 мл',200,True),('300 мл',260,True),('400 мл',320,True)]
milk:      [('Обычное молоко',free,True),('Овсяное',paid,True)]
additions: [('Без сиропа','syrup',0),('Сироп-curl','syrup',50),('Пенка-curl','foam',40)] — все available
configErrors: []          ← uuids есть, ложного 'links' нет
```

**3) catalog: размеры совпадают с configuration, добавки скрыты из меню**

```
GET /api/devices/catalog?storeUuid=store-curl-67
190/191/192: volumes [('200 мл',200,productId=190),('300 мл',260,191),('400 мл',320,192)], sellable=true
hideFromMenu: 42..47 (Ваниль, Карамель, Лесной орех, Корица, Взбитые сливки, Овсяное молоко) — 'hidden_modifier'
```

**4) Снятая галка группы убирает секцию**

```
visible_addon_groups = ["foam"]  →  additions: [('Пенка-curl','foam')]   # сиропы исчезли полностью
(молоко тоже исчезло — галки 'milk' в списке не было: поведение описано в docs/OPTION-GROUPS-VISIBILITY.md)
```

**5) Товар без схем и размеров**

```
GET /api/devices/products/<esp>/configuration → volumes [('(base)',150,True)], milk=null, additions=null, configErrors=[]
GET /api/devices/catalog → sellable=true, volumes=[], toppings=[]
```

Данные после проверки удалены, dev-база вернулась к 15 товарам, схемы 1 и 27 на месте.

## 3. Тесты

| Набор | Было | Стало |
|---|---|---|
| Backend (полный) | 1370 / 178 файлов | **1377 / 179 файлов, всё зелёное** |
| Admin (vitest) | 388 | **388, всё зелёное** |
| Admin typecheck + build | — | ok |
| Backend typecheck | ok | ok |

Новый файл `backend/src/__tests__/card-only-options.test.ts` — 7 тестов:

1. добавки из карточки создают схему и доезжают до кассы;
2. общая схема добавок клонируется, сосед не меняется (`cloned=true`, у A остаётся сироп, у B — пенка);
3. молоко из карточки: создание + клонирование при общей схеме (2 варианта у первого, 3 у второго);
4. группа, созданная владельцем (`Топпинги` → slug), принимается в опциях и видна в PWA;
5. удаление непустой группы → 409, пустой → 200;
6. пустой справочник отдаёт `{ groups: [] }` (констант больше нет);
7. касса берёт объёмы из размеров (`productId` у каждого объёма).

Обновлены 2 существующих теста, которые фиксировали **старое** расхождение: фикстура APK (`addons-catalog-fixture.json` — у размеченной карточки появились `volumes`) и `product-configuration-proxy` (каталог больше не отдаёт цены схемы объёмов 240/330 вместо SKU 250/300).

## 4. Что НЕ трогали (WHAT NOT TOUCHED)

- `orders/pricing.ts`, фискализация, loyalty, poll, очередь бариста.
- Контракты APK: поля `toppings`, `volumes`, `milk`, `config`, `additions`, `sellable`, `notFoundReason` не переименованы; каталог только получил заполненный `volumes` для карточек с размерами и `productId` внутри объёма.
- Кассовый APK не пересобирался.
- Легаси-таблицы (`modifier_scheme_items`, `volume_schemes`, `product_volume_prices`, `modifiers`) и их чтение оставлены до STEP-9.
- Посторонние файлы дерева (`AUDIT_6_7_COFFEE*`, удалённый отчёт по баристе) не коммитились.

## 5. Остаточные риски

1. **Карточки без размеров** продолжают показывать объёмы из схемы (легаси-фолбэк). Пока владелец не добавит размеры, цены 240/330 из схемы остаются в каталоге — это осознанно, чтобы не обнулить меню на проде. Перенос данных — отдельной миграцией.
2. **Галка «Молоко»** по-прежнему управляет блоком молока: снятие галки убирает молоко на кассе и в PWA. В карточке это теперь два разных блока («Молоко в карточке» и галки групп) — стоит объединить в следующей итерации.
3. **Схемы-клоны накапливаются**: каждая правка общей схемы оставляет «… (копия)». В разделе «Схемы добавок» они видны; автоочистки нет.
4. **`modifiers` vs товары «Добавки»**: цена по-прежнему берётся из `modifiers.price` для `kind='modifier'`. Новые схемы пишут только `kind='product'`, но старые строки остаются.
5. **Легаси `group_key='milk'`** в `modifiers` (Овсяное молоко) — мёртвая строка, исчезнет при STEP-9.
6. **`visibleAddonGroups = NULL` = «все группы»**. После изменения справочника это может внезапно включить новую группу у старых карточек.
7. **PWA без выбранной точки** показывает платные опции, касса — нет (нужен uuid). Расхождение остаётся продуктовым вопросом.

## 6. Дальше (STEP-9, только по команде)

1. Перенести остатки схем объёмов в размеры (миграция данных + отчёт по карточкам).
2. Убрать из API админки эндпоинты схем (`/volume-schemes`, `/modifier-schemes`, `/milk-schemes`) и скрыть разделы в меню.
3. После проверки в проде — `DROP` легаси-таблиц.

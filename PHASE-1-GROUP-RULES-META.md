# PHASE 1 — правила выбора на группе допов (категории), касса-safe

HEAD на входе: `aabfbd1` (PHASE 0). Решения владельца: правила — **колонками в `categories`**,
обязательный сахар остаётся в `choice_schemes`, дефолт опции — на связи (PHASE 2).

## 1.1 Данные

`backend/src/db/migrations/099_category_option_rules.sql` (additive, идемпотентно по `schema_migrations`):

```sql
ALTER TABLE categories ADD COLUMN selection_mode TEXT NOT NULL DEFAULT 'multiple';
ALTER TABLE categories ADD COLUMN min_select INTEGER NOT NULL DEFAULT 0;
ALTER TABLE categories ADD COLUMN max_select INTEGER NOT NULL DEFAULT 1;
ALTER TABLE categories ADD COLUMN zero_label TEXT;
```

Почему на `categories`: группа допов = категория каталога (`product_addon_categories.category_id`),
а `addon_groups` — легаси-справочник, у которого эти поля уже были (`095_group_addon_params.sql`).
Значения по умолчанию (`multiple / 0 / 1`) **совпадают с текущей выдачей**, поэтому прод-касса
после миграции получает байт-в-байт прежние `required:false` и `maxCount:1`.

`zero_label` хранится, но в выдачу пока не влияет — «без сахара» появляется в PHASE 2 (товар 0 ₽ + default).

## 1.2 Админка

«Каталог → Группы» ([MenuGroups.tsx](../../frontend-admin/src/pages/MenuGroups.tsx)):

- в карточке группы — блок «Если группа выбрана как допы»: режим (`Только один` / `Несколько вариантов`),
  минимум, максимум (для `single` поле заблокировано и равно 1), подпись «без добавки»;
- в списке — колонка «Если допы» с человекочитаемым правилом («один, обязательный» / «до 2»);
- подсказка: «Товары группы = опции; цена 0 ₽ — без доплаты».

API (`backend/src/modules/admin/routes.ts`):

- `GET /categories`, `GET /categories/:id` отдают `selectionMode/minSelect/maxSelect/zeroLabel`;
- `POST/PATCH /categories` принимают их, `categoryRulesOrThrow()` нормализует: `single → max=1`,
  `max ≥ min ≥ 0`, иначе 400 «Минимум не может быть больше максимума»;
- PATCH считает правила всегда (иначе у `single` мог бы остаться `max=5` из старого значения).

## 1.3 Выдача кассе и PWA

Правила применяются там же, где собираются опции из категорий:

- `backend/src/modules/catalog/categoryAddons.ts` — `categoryOptionRules()` читает правила (с фолбэком
  на БД без колонок) и `categoryAddonToppings()` ставит `required` и `maxCount` опциям;
- `backend/src/modules/catalog/productConfig.ts` — в ответ `/configuration` добавлен **аддитивный**
  ключ верхнего уровня `additionGroups: [{key,label,selectionMode,minSelect,maxSelect,required}]`;
- `backend/src/modules/devices/routes.ts` — в `/catalog` у товара добавлен аддитивный `addonGroups`
  (тот же формат, кэшируется по набору галок);
- `backend/src/modules/catalog/guestMenuConfig.ts` — PWA-секции групп получают `minSelect/maxSelect`
  из категории (и из `addon_groups` в легаси-пути).

Формы не менялись: `toppings` остаётся массивом, `additions.byProductId` — прежним, `groupKey` и
`milk` не переименованы. Новые ключи — только добавленные.

## 1.4 Проверки

| Проверка | Результат |
|---|---|
| backend `vitest run` | **1408 passed** (новый файл `category-group-rules.test.ts`, 6 кейсов) |
| admin `vitest run` | 388 passed |
| admin `tsc -b --noEmit` / `npm run build` | ok |
| фикстуры контракта | обновлены **только добавлением** ключей: `addonGroups: []`, `additionGroups: []` |

Runtime-проверка на копии dev-БД (`store-r1`, у категории 4 «Добавки» выставлено `max_select=2`):

```json
additionGroups: [{"key":"4","label":"Добавки","selectionMode":"multiple","minSelect":0,"maxSelect":2,"required":false}]
opts: 3, maxCount: {2}, required: {false}
top keys: additionGroups, additions, choices, configErrors, generatedAt, milk, ok, productId, schemaVersion, storeUuid, volumes
```

`/catalog` для того же товара: `addonGroups` с теми же значениями, `toppings` с `maxCount:2`,
ключи `price`/`notReadyReason` на месте.

## 1.5 Тест-контракт (что зафиксировано)

`category-group-rules.test.ts`:

1. `single + min_select=1` → все опции `required:true`, `maxCount:1`, даже если в POST пришёл `maxSelect:5`;
2. `multiple + max_select=2` → `maxCount:2`, `required:false`, `additionGroups` с `maxSelect:2`;
3. каталог отдаёт тот же `addonGroups` и не теряет `toppings`;
4. `min > max` → 400;
5. «ключи контракта кассы не сузились»: 11 ключей ответа configuration, 12 ключей опции, 13 ключей topping;
6. карточка со схемой без галок → прежний путь, `additionGroups: []`.

## 1.6 Что осталось на следующие фазы

- PHASE 2: `default_product_id` на `product_addon_categories` + zero-товар/zero-подпись, `isDefault`/`zeroOption`.
- PHASE 3: серверный clamp по `min/max` в `orders/pricing` для категорийных секций и документ
  `docs/CASHIER-GROUP-RULES-CONTRACT.md`.
- PHASE 4: молоко — форма `milk` не менялась, но группа «Молоко» в `categories` пока в допы не ходит
  (в dev это отдельная категория без галок).
- PHASE 5: домиграция схем без категорий (dev 185/186 — опции без `category_id`).

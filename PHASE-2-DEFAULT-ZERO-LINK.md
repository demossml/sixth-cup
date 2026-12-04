# PHASE 2 — дефолтная опция и «без цены» на связи товар ↔ группа

HEAD на входе: `60a45bd` (PHASE 1).

## 2.1 Данные

`backend/src/db/migrations/100_addon_category_default.sql`:

```sql
ALTER TABLE product_addon_categories ADD COLUMN default_product_id INTEGER REFERENCES products(id) ON DELETE SET NULL;
```

Одна колонка на связь — «какая опция этой группы выбрана при открытии». Валидация в админ-API:
товар-дефолт обязан лежать **в этой же** группе (`products.category_id`), иначе 400.

`setAddonCategoryIds(db, productId, ids, defaults)` теперь несёт `Map<categoryId, number | null>`:
наличие ключа = «задано явно» (`null` — снять), отсутствие = «оставить как было».
Иначе обычное сохранение карточки (`POST /products` с `addonCategoryIds`) стирало бы дефолты —
это отдельный регресс-тест.

## 2.2 Семантика

В `categoryAddonToppings()` (`backend/src/modules/catalog/categoryAddons.ts`):

```ts
const isDefault = defaults.get(Number(p.categoryId)) === id
const zeroOption = isDefault && price === 0
```

- **дефолт 0 ₽** → `isDefault: true`, `zeroOption: true`, `available: true` **без uuid** (бесплатная
  опция не требует `product_store_links`), в configuration `sendToReceipt: false` — в чек не идёт;
- **дефолт с ценой > 0** → обычная опция: `isDefault: true`, `zeroOption: false`, без uuid на точке
  в кассу не уходит (как и любая платная опция), проверено тестом;
- **обычный товар группы за 0 ₽, но не дефолт** → остаётся обычной опцией (не получает `zeroOption`,
  чтобы бесплатная позиция не «оживала» на точке, где она недоступна);
- смена дефолта не трогает uuid и другие группы — перезаписывается только `default_product_id`.

## 2.3 Админка (карточка товара)

`CategoryPicker` (`frontend-admin/src/components/CardOptions.tsx`):

- у каждой отмеченной группы — выпадающий список «без выбора / товар группы · цена»;
- список строится из `goods` (id, имя, цена), которые отдаёт `GET /products/:id/addon-categories`
  (аддитивные поля `goods` и `defaults`);
- выбор уходит в `POST /products/:id/addon-categories` (`defaults: [{categoryId, productId|null}]`)
  вместе с галками;
- снятие галки сбрасывает дефолт этой группы.

## 2.4 Выдача кассе

Формы не менялись: `toppings` / `additions.byProductId` — те же массивы, добавлены только значения
`isDefault` / `zeroOption` (поля существовали с самого начала контракта, ранее всегда `false`).

PWA тоже получает `isDefault`/`zeroOption` (через тот же `addonOptionsForProduct`).

## 2.5 Проверки

| Проверка | Результат |
|---|---|
| backend `vitest run` | **1413 passed** (новый `category-addon-default.test.ts`, 5 кейсов) |
| admin `vitest run` | 388 passed |
| admin `tsc -b --noEmit` / `npm run build` | ok |
| миграция на копии dev-БД | `applied 100`, колонка `default_product_id` появилась |
| админ-ответ на dev-копии | `keys: categories, defaults, ownCategoryId, selected`, `goods` с id/price |

Тесты PHASE 2:

1. дефолт 0 ₽ без uuid → `isDefault + zeroOption + available + sendToReceipt:false`, `configErrors: []`;
2. платный дефолт без uuid — опции в конфигурации нет (касса её не пробьёт); после привязки uuid —
   `isDefault: true`, `sendToReceipt: true`;
3. дефолт из чужой группы → 400;
4. явное снятие (`productId: null`) убирает `isDefault`;
5. `POST /products` без блока `defaults` сохраняет ранее выбранный дефолт.

## 2.6 Что осталось

- PHASE 3: `required`/лимиты на сервере (сейчас `min_select` доезжает как `required` опций,
  но `orders/pricing` для категорийных секций считает лимит по `maxCount` опции; секционный
  `max_select` там ещё не проверяется — это и есть работа PHASE 3).
- `zero_label` категории пока в выдачу не влияет: «без сахара» = реальный товар 0 ₽, отмеченный дефолтом
  (подпись-заглушка без товара — легаси-механизм `addon_groups.zero_label`).

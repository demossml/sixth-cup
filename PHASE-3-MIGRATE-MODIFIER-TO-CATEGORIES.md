# PHASE 3 — миграция схем добавок на галки групп каталога

HEAD на входе: `26c075d` (PHASE 2).
Миграция: `backend/src/db/migrations/098_migrate_schemes_to_category_addons.sql`.
Тесты: `backend/src/__tests__/scheme-to-category-migration.test.ts` (4 кейса).

## 3.1 Counts до записи

| Метрика | dev | прод (замер до серии) |
|---|---|---|
| products | 15 | 146 |
| products c `modifier_scheme_id` | 2 | 40 |
| product_groups c `modifier_scheme_id` | 0 | 0 |
| products c `volume_scheme_id` | 3 | 6 |
| строк `product_addon_categories` | 0 | 0 |

## 3.2 Что делает миграция

1. `_scheme_targets` — карточки, у которых состав допов задавала схема: товары с `modifier_scheme_id` + размеры SKU, унаследовавшие схему от `product_groups`.
2. `_scheme_categories` — какие **категории** даёт схема: опции-товары (`modifier_scheme_options` ∪ легаси `modifier_scheme_items`) → `products.category_id`; для опций-модификаторов — через `modifiers.linked_product_id`.
   - собственная категория напитка исключается (`category_id <> own category`);
   - строки с легаси-ключом молока (`milk` / `молоко` — `LEGACY_MILK_GROUP_KEY`) не переносятся: молоко живёт в `milk_schemes`, его переносит `migrateMilkFromAddonSchemes`.
3. `INSERT OR IGNORE` в `product_addon_categories` — товар получает галку группы.
4. Связи копируются на все SKU карточки (`products.group_id`).
5. 3b: `modifier_scheme_id = NULL` **только** там, где галки уже появились (у товара или у всех SKU карточки).

Таблицы `modifier_schemes*` не дропаются, legacy-fallback в runtime остаётся для карточек без галок.

## 3.3 Проверка

Dry-run на копии dev-БД (`sqlite3 /tmp/dev-copy.db < 098…sql`):

```
links|0
with_modifier_scheme|2
```

Причина: опции схемы 27 ссылаются на товары 182–184, у которых `category_id IS NULL` — группу для них определить нечем. Это ожидаемое поведение: **схема не теряется**, карточка продолжает работать через legacy fallback. Владельцу нужно либо проставить категорию этим товарам, либо вручную отметить галки в карточке.

Проверка на копии, где товарам 182–184 проставлена категория:

| | до | после | повторный прогон |
|---|---|---|---|
| `product_addon_categories` | 0 | 4 (182–184 + SKU-копии) | без изменений |
| products со схемой | 2 | 0 | 0 |

То есть при наличии категорий перенос состоялся и схема снята; повторный запуск идемпотентен.

Тесты (новый файл, 4 кейса):

| кейс | результат |
|---|---|
| схема → галка категории, `modifier_scheme_id` снят | ok |
| повторный прогон не дублирует связи | ok |
| схема без категорий у опций: связи нет, схема сохранена | ok |
| молоко из схемы (`group_key='milk'`) не становится группой допов | ok |

Полный backend: **1402 теста зелёные**.

## 3.4 Риски и что осталось

- Товары-опции без категории переносить некуда — список таких на проде формируется запросом:

```sql
SELECT DISTINCT o.scheme_id, p.id, p.name
  FROM modifier_scheme_options o
  JOIN products p ON p.id = o.product_id
 WHERE p.category_id IS NULL;
```

- На проде опции ссылаются на товары категорий 12 (сиропы, 24 позиции) и 3 (4 позиции). Категория 12 станет галкой «сиропы» — это ровно целевая модель.
- Массовое обнуление `modifier_scheme_id` на проде выполняется только самой миграцией и только при наличии галок; отдельных update-скриптов в этом шаге нет.

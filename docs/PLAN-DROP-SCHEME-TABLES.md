# PLAN: удаление легаси-таблиц схем (не выполнять без команды владельца)

Статус: **план**. SQL здесь не исполняется. PHASE-DROP в серии запрещён.

## Что предлагается дропнуть

| Таблица | Кто ещё читает | Условие безопасности |
|---|---|---|
| `modifier_schemes` | `addonOptionsForProduct` (шаг 3), `readiness` | count товаров с `modifier_scheme_id` = 0 и нет строк в `modifier_scheme_options` |
| `modifier_scheme_options`, `modifier_scheme_items` | те же | 0 строк |
| `volume_schemes`, `volume_scheme_items`, `product_volume_prices` | `volumesForCard`, витрина (фолбэк) | у всех карточек с `volume_scheme_id` есть ≥2 SKU, затем колонка обнулена |
| `addon_groups`, `product_addon_groups` | шаг 2 приоритета допов, синхронизация папок Эвотра | 0 строк в `product_addon_groups` |

## Порядок, когда условия выполнены

1. Снять фикстуры тестов, которые создают схемы (иначе тесты упадут честно).
2. Удалить чтение легаси-шагов из `addonOptionsForProduct` / `volumesForCard` (код, не БД).
3. Прогнать полный backend + admin, проверить кассу на точке.
4. Бэкап БД.
5. Только после этого — `DROP TABLE` в миграции, отдельным коммитом.

## Чего делать нельзя

- Дропать молочные и choice-схемы — они рабочие.
- Обнулять `modifier_scheme_id` массово без бэкапа прод-БД.

# Правила групп на кассе: что читает APK сейчас и что придёт в следующей версии

Документ фиксирует границу «старый APK продолжает продавать». Основание — снимки из
[PHASE-0-GROUP-RULES-CASHIER-BASELINE.md](./PHASE-0-GROUP-RULES-CASHIER-BASELINE.md).

## 1. Что APK читает уже сейчас (не менялось)

| Поле | Где | Смысл |
|---|---|---|
| `toppings[]` | `/catalog` | опции; ключи не переименованы |
| `toppings[].required` | `/catalog` | опция обязательна |
| `toppings[].maxCount` | `/catalog` | сколько раз можно взять одну опцию |
| `toppings[].isDefault` | `/catalog`, `configuration` | выбрано при открытии |
| `toppings[].zeroOption` | `/catalog`, `configuration` | бесплатно и без чека |
| `toppings[].available` / `evotorUuid` | `/catalog` | можно ли пробить на этой точке |
| `additions.required` | `configuration` | есть обязательная секция |
| `additions.byProductId[sku].options[]` | `configuration` | опции с теми же полями + `sendToReceipt` |
| `milk` / `choices` | `configuration`, `/catalog` | отдельные блоки, форма не менялась |

С PHASE 1–3 значения этих полей **наполняются** правилами группы (`categories.selection_mode`,
`min_select`, `max_select`) и дефолтом связи (`product_addon_categories.default_product_id`):

- `min_select > 0` → `required: true` у каждой опции секции и `additions.required: true`;
- `max_select` → `maxCount` опции;
- `selection_mode = 'single'` → `maxCount = 1`;
- дефолт за 0 ₽ → `isDefault + zeroOption`, без требования uuid;
- дефолт с ценой → `isDefault`, обычные требования по uuid.

## 2. Что добавлено аддитивно (старые сборки игнорируют)

| Поле | Где | Зачем |
|---|---|---|
| `additionGroups[]` | `configuration` (верхний уровень) | `{key, label, selectionMode, minSelect, maxSelect, required}` — правила секции целиком |
| `addonGroups[]` | `/catalog`, у товара | то же для каталога |
| `defaults`, `goods[]` | admin `GET /products/:id/addon-categories` | выбор дефолта в карточке |

Правило: новые ключи только добавляются, существующие не переименовываются и не удаляются.
Это закреплено тестом «ключи контракта кассы не сузились» и фикстурами
`addons-catalog-fixture.json` / `product-configuration-fixture.json` (изменения — только `+` строки).

## 3. Что сервер проверяет сам (без релиза APK)

| Правило | Поведение сейчас | Где |
|---|---|---|
| `max_select` | жёсткий отказ `modifier_limit`, если выбрано больше разных опций секции | `backend/src/modules/orders/pricing.ts` |
| `maxCount` одной опции | жёсткий отказ (было и раньше) | там же |
| `selection_mode = 'single'` | второй вариант секции → отказ | там же |
| `min_select > 0` | **предупреждение** `group_min_not_met:<key>` в расчёте, заказ не блокируется | там же |
| admin | группа с `max < min` не сохраняется (400), `single` принудительно `max = 1` | `backend/src/modules/admin/routes.ts` |

Почему минимум пока не блокирует: текущий APK может не присылать обязательный выбор, и жёсткий
отказ остановил бы продажи. После релиза APK с поддержкой `additionGroups` минимум можно включить
в блокировку одной строкой (условие уже подготовлено).

## 4. Что начнёт читать следующая версия APK

1. `additionGroups[]` / `addonGroups[]` — чтобы рисовать секции с «выберите от 0 до 2» и блокировать
   кнопку «Оплатить», пока не выполнен `minSelect`.
2. `isDefault` для предвыбора (уже приходит, но старая сборка ставит свой первый вариант).
3. `zeroOption` как признак «не в чек» (сейчас работает через `sendToReceipt`).

Никаких новых URL, обязательных заголовков или удалённых полей в этой версии нет.

## 5. Проверка совместимости

```bash
cd backend && npx vitest run src/__tests__/category-group-rules.test.ts \
  src/__tests__/category-addon-default.test.ts \
  src/__tests__/group-rules-order-validation.test.ts \
  src/__tests__/addons-e2e.test.ts src/__tests__/product-configuration-fixture.test.ts
```

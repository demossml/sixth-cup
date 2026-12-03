# IMPLEMENTATION-REAL-ADDON-GROUPS-REPORT.md

Фикс: в блоке «Группы в карточке» больше нет выдуманных групп — только записи справочника
`addon_groups` из API плюс отдельная галка молока. Ключи вне справочника не сохраняются (400).

## 1. Где был fallback (STEP-0)

`frontend-admin/src/pages/MenuProducts.tsx:53`:

```ts
const optionGroups = optionGroupsApi.data?.groups?.length ? optionGroupsApi.data.groups : ADDON_GROUPS_FALLBACK
```

`ADDON_GROUPS_FALLBACK` (`lib/addonScheme.ts:18`) — 7 захардкоженных ключей
(`sprinkle`, `foam`, `protein_milk`, `butter`, `syrup`, `sugar`, `extra`). При пустом ответе API
владелец видел их как «свои» группы. Подробности — `STEP-0-REAL-ADDON-GROUPS.md`.

## 2. Что изменено

### UI (`frontend-admin`)

- `lib/visibleGroups.ts`: `buildGroupChoices(groups, {includeMilk})` — **без fallback**;
  служебная галка молока с подписью **«Молоко (схема молока)»**, дубли ключей и пустые строки
  отбрасываются; `MILK_LABEL` вынесен в константу.
- `MenuProducts.tsx`: `optionGroups = optionGroupsApi.data?.groups ?? []`; импорт
  `ADDON_GROUPS_FALLBACK` из этого файла убран; блок галок собирается через
  `buildGroupChoices`. Добавлены состояния:
  - **загрузка**: «Загружаем группы…»;
  - **ошибка**: «Не удалось загрузить группы: …»;
  - **пусто**: «Групп добавок в справочнике нет — галок нет. Сначала создайте группы
    в разделе «Группы»» (галка молока остаётся — это отдельная схема).

### Backend (`visibleAddonGroups.ts`, `admin/routes.ts`)

- `knownAddonGroupKeys(db)` — ключи из `addon_groups`; `null`, если справочник недоступен
  (старая БД без миграции) — тогда валидация не блокирует сохранение.
- `validateVisibleGroups(db, input)` — строгая проверка: допустимы только `milk`
  и существующие ключи справочника; синонимы («сироп») приводятся к каноническому ключу;
  неизвестные собираются в `unknown`.
- `POST /products` и `POST /product-groups`: при непустом `unknown` → **400**
  «Неизвестные группы опций: … Сначала заведите их в разделе «Группы».»
  Прежнее значение в БД при этом не меняется.

## 3. Что видит владелец

| Справочник | Блок «Группы в карточке» |
|---|---|
| пуст (`groups: []`) | только «Молоко (схема молока)» + текст «Сначала создайте группы в разделе «Группы»» |
| свои группы (напр. «Пенки») | «Молоко (схема молока)» + ровно эти группы, в порядке `sort_order` |
| группа выключена (`active=0`) | галка есть, помечена «(группа выключена в разделе «Группы»)» |
| в JSON остался ключ удалённой группы | в списке его нет; при первом переключении галок ключ вычищается из сохранения |

Проверено в браузере: при реальном API — 7 групп справочника + молоко; при подмене ответа
на `{groups: []}` — ни одной выдуманной галки (только молоко и подсказка).

## 4. Что НЕ трогалось

- `filterToppings` / `filterMilkOptions` и «в продаже» в catalog, configuration, directory.
- `orders/pricing.ts` (валидация заказа) — без изменений.
- APK, loyalty, poll, wipe-catalog, `ProductPushService`.
- Справочник групп: ключи не переименовывались, `POST /addon-groups` не добавлялся,
  данные `addon_groups` не мигрировались.
- `MenuGroups.tsx` / `AddonSchemes.tsx` — их собственный fallback вне scope этой задачи.

## 5. Проверки (STEP-4)

| Команда | Результат |
|---|---|
| `npm run typecheck -w backend` | ✅ |
| `npm run typecheck -w frontend-admin` | ✅ |
| backend targeted (`visible-addon-groups`, `product-configuration-proxy`, `server-catalog`, `milk-scheme`, `addons-catalog-regressions`, `contract-admin-routes`) | ✅ 90 тестов |
| backend полный | ✅ 178 файлов, 1370 тестов |
| frontend-admin | ✅ 43 файла, 386 тестов |
| `npm run build -w frontend-admin` | ✅ |
| curl: `POST /products` с `["no_such_group"]` | 400 + текст ошибки, значение в БД не затёрто |
| curl: `POST /products` с `["milk","foam"]` | 200, сохранено `["milk","foam"]` |
| UI: API `{groups: []}` | только молоко + подсказка, без fallback-пунктов |

Новые тесты: `frontend-admin/src/lib/visibleGroups.test.ts` (+3 кейса),
`backend/src/__tests__/visible-addon-groups.test.ts` (+2 кейса: 400 на товаре и на карточке,
канонизация синонимов).

## 6. Доки

`docs/OPTION-GROUPS-VISIBILITY.md`: добавлено, что список галок = `addon_groups` из API,
fallback в UI запрещён, а неизвестный ключ при сохранении даёт 400.

## 7. Догон: галки = группы схемы товара (после скриншота владельца)

Справочник `addon_groups` заполнен миграциями (7 строк), поэтому после предыдущего шага
в карточке всё равно показывались все семь групп («Молоко протеиновое», «Масло», «Сахар»…),
которых у конкретного напитка нет. Теперь:

- список галок = **ключи, реально присутствующие в схеме добавок товара**
  (`modifier_scheme_options.group_key`, легаси-`items` как фолбэк) — `collectSchemeGroupKeys()`;
- подписи по-прежнему из `addon_groups` (`/addon-groups/all`), без fallback;
- галка «Молоко (схема молока)» показывается только если у карточки есть `milk_scheme_id`
  (или ключ `milk` уже сохранён в `visible_addon_groups`);
- если в схеме групп нет — блок с подсказкой «В схеме добавок этого товара пока нет групп —
  галок нет. Добавьте опции в «Схемы добавок»»;
- уже сохранённые ключи, которых сейчас нет в схеме, остаются видимыми (не теряются из UI),
  но новых «справочных» галок не появляется.

Проверено в браузере: Капучино (схема «посыпки + пенки», молоко назначено) → ровно три галки
«Молоко (схема молока)», «Посыпки», «Пенки и муссы»; товар без схем добавок → галок нет,
только подсказка. Сохранение round-trip: снял «Посыпки» → в БД `["milk","foam"]` (после проверки
значение возвращено в `null`).

Тесты: `frontend-admin/src/lib/visibleGroups.test.ts` (+3 кейса на `collectSchemeGroupKeys`
и фильтр `onlyKeys`). Typecheck admin ✅, admin-тесты ✅, build ✅.

## 8. Важно про пустой JSON

`visible_addon_groups = []` (сняты все галки) означает «не показывать ни одной группы».
UI не даёт сохранить пустой список: при снятии последней галки массив становится пустым —
это допустимо и осознанно (владелец выключил все секции для товара).

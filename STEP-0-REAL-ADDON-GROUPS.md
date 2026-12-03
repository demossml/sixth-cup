# STEP-0 — галки групп только из `addon_groups` (только чтение)

Дата: 2026-12-03. HEAD: `5ec5e89`. Код не менялся.

## 1. Справочник групп

| Что | Где |
|---|---|
| Таблица | `addon_groups(key PK, label, sort_order, active, selection_mode, icon_key)` — миграции `087_topping_groups_media.sql`, `091_addon_group_presentation.sql` |
| Чтение для админки | `GET /api/admin/addon-groups/all` → `[{key,label,sortOrder,active,selectionMode,iconKey}]` (`admin/routes.ts:1605`); при пустой таблице/ошибке отдаёт **константы** `ADDON_GROUPS` из `addonScheme.ts` |
| Легаси-контракт | `GET /api/admin/addon-groups` → ровно 3 ключа (`syrup`,`sugar`,`extra`) — используется старыми сборками |
| Запись | только `PATCH /api/admin/addon-groups/:key` (label, sortOrder, active, selectionMode, iconKey). **`POST` нет** — новые ключи появляются только миграцией |
| UI справочника | `frontend-admin/src/pages/MenuGroups.tsx` (вкладка «Группы»), `AddonSchemes.tsx` (тип опции в схеме) |

Текущее содержимое dev-базы: `sprinkle, foam, protein_milk, butter, syrup, sugar, extra` (все `active=1`).

## 2. UI галок в карточке товара

`frontend-admin/src/pages/MenuProducts.tsx`:

- строка 52: `useApi<{groups: AddonGroup[]}>('/addon-groups/all')`;
- строка 53: `optionGroups = data.groups.length ? data.groups : ADDON_GROUPS_FALLBACK` — **вот источник «выдуманных» групп**;
- строка 57–64: `groupChoices = [{key:'milk',label:'Молоко'}, ...optionGroups]`, `allGroupKeys`;
- учёт: галки строятся по `groupChoices`, счётчик «Показаны N из M» — тоже.

`ADDON_GROUPS_FALLBACK` (`frontend-admin/src/lib/addonScheme.ts:18`) — 7 захардкоженных ключей; используется ещё в `MenuGroups.tsx:125` и `AddonSchemes.tsx:23` (вне scope этой задачи).

`MILK_GROUP='milk'` (`lib/visibleGroups.ts`) — синтетическая строка «Молоко»; в `addon_groups` её нет и быть не должно (молоко — отдельная схема `milk_schemes`).

## 3. Связь со схемами

- `modifier_scheme_options.group_key` должен совпадать с `addon_groups.key`; при сохранении схемы админка подставляет key из справочника (`AddonSchemes.tsx` → `groups`).
- `normalizeAddonGroupKey()` (backend) приводит неизвестное к `extra` — поэтому «мусорный» key в схеме не падает, а попадает в «Добавки».
- Молоко — `milk_schemes` / `products.milk_scheme_id`, в `visible_addon_groups` участвует отдельным зарезервированным ключом `milk`.

## 4. Где ещё есть fallback

| Место | Поведение |
|---|---|
| `admin/routes.ts:1605` (`/addon-groups/all`) | при исключении/пустой таблице отдаёт константы `ADDON_GROUPS` |
| `MenuGroups.tsx`, `AddonSchemes.tsx` | подставляют `ADDON_GROUPS_FALLBACK` |
| `MenuProducts.tsx` | подставляет `ADDON_GROUPS_FALLBACK` в блок галок (**чиним**) |
| `guestMenuConfig.buildAddons` | группы берёт из `addon_groups`, при отсутствии записи — подпись `fallback` из кода, но это только подпись уже существующей опции |
| docs (`OPTION-GROUPS-VISIBILITY.md`) | описывает «Молоко + addon_groups», про fallback не сказано — дополним |

## 5. Валидация

`serializeVisibleGroups()` → `normalizeVisibleGroups()` **молча отбрасывает** неизвестные ключи
(`visibleAddonGroups.ts`): POST с `["no_such_group"]` вернёт 200 и сохранит `[]`.
Требуется явная ошибка 400 с перечислением неизвестных ключей.

## Вывод

Единственный допустимый список галок (кроме зарезервированного `milk`) —
**записи `addon_groups` из `GET /api/admin/addon-groups/all`, без fallback**;
ключи вне справочника при сохранении отклоняются (400).

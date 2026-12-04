# Финал: галки групп = состав из группы (один save, preview, предупреждения)

HEAD до правок: `2493248` · Дата: 2026-12-04
Основание: [RESEARCH-CATALOG-GROUPS-ADDONS-AS-IS.md](./docs/RESEARCH-CATALOG-GROUPS-ADDONS-AS-IS.md)

## Что исправлено по чеклисту

| Требование | Как сделано |
|---|---|
| Один понятный save групп с эффектом «состав из группы» | Основная кнопка «Сохранить» в карточке теперь отправляет галки (`visibleAddonGroups`) вместе с товаром; `POST /products` синхронизирует связи `product_addon_groups`. Отдельная кнопка «Сохранить группы» осталась как быстрый путь. Отправляем **только если галки меняли** — иначе настройка не затирается |
| Preview состава в карточке | `GET /api/admin/addon-groups/all` отдаёт `goodsList` (имена доступных позиций, до 40); в карточке у группы — кнопка «состав» / «скрыть» |
| Нет silent empty | Ответ `POST /products/:id/option-groups` содержит `warnings` («В группе «X» нет доступных добавок — секция будет пустой»); карточка показывает предупреждение и для случая «во всех отмеченных группах 0 позиций» |
| Ключи только из справочника | неизвестный ключ → 400 (`validateVisibleGroups` / `knownAddonGroupKeys`), `is_addon=0` → 400 |
| configuration/catalog group path | один резолвер `addonOptionsForProduct()` (связи → состав групп, иначе схема) |
| scheme path для старых карточек | без связей работает как раньше (`buildCatalogToppings`) |
| Молоко не через addon groups | `POST /products/:id/option-groups` с `milk` → 400 «Молоко настраивается схемой молока»; в `POST /products` ключ `milk` отфильтровывается из связей |
| Тесты зелёные | backend **1388**, admin **388**, typecheck + build ok |

## Изменения кода

**Backend**
- `admin/routes.ts`
  - `GET /addon-groups/all`: + `goodsList` (превью состава);
  - `POST /products/:id/option-groups`: guard на `milk`, + `warnings` о пустых группах;
  - `POST /products`: синхронизация связей при наличии `visibleAddonGroups` (было, используется основной кнопкой).
- `catalog/productAddons.ts`, `catalog/groupOptions.ts` — без изменений в этой итерации (резолвер уже единый).

**Admin**
- `components/CardOptions.tsx`: превью состава, предупреждения, `onChange` — родитель держит те же галки.
- `pages/MenuProducts.tsx`: основная «Сохранить» отправляет галки, если их меняли (и для товара, и для карточки с размерами).

## curl/dev — чеклист сценариев

```
# 1) группа syrup + 2 добавки с uuid на точке store-fix-67
POST /api/admin/modifiers {name:'Сироп-фикс-1', groupKey:'syrup', price:40}  → productId 197
POST /api/admin/modifiers {name:'Сироп-фикс-2', groupKey:'syrup', price:45}  → productId 198
+ product_store_links(product_id, store-fix-67, uuid-fix-*)

# 2) Капучино: только галки → «Сохранить группы»
POST /api/admin/products/185/option-groups {"groups":["syrup"]}
→ {"groups":["syrup"],"options":6,"goods":{"syrup":5},"warnings":[]}

GET /api/devices/products/185/configuration?storeUuid=store-fix-67
→ additions: [('Без сиропа','syrup',0), ('Сироп-фикс-1','syrup',40), ('Сироп-фикс-2','syrup',45)]
   все groupKey = syrup  ✔

# 3) снимаем галку
POST /api/admin/products/185/option-groups {"groups":[]} → additions: null  ✔

# 4) легаси-схема (Латте 186, без связей) — после выдачи uuid опциям схемы
GET /api/devices/products/186/configuration
→ additions: [('Корица','sprinkle',20), ('Какао','sprinkle',25), ('Взбитые сливки','foam',50)]  ✔
   (PWA: те же группы через directory/config)

# 5) товар без схем и без связей (id 199)
GET /api/devices/products/199/configuration
→ additions: null, milk: null, volumes: [('(base)',120,true)]
GET /api/devices/catalog → sellable: true, toppings: [], volumes: []  ✔
```

Тестовые данные после прогона удалены: `addon_groups` 4, `modifiers` 5, `product_addon_groups` 0, `products` 15 — как было.

## Тесты

- `backend/src/__tests__/card-only-options.test.ts` +4 кейса:
  1. «одна кнопка Сохранить» с галками создаёт связи, состав берётся из группы;
  2. `milk` как группа → 400;
  3. пустая группа → `warnings` с понятным текстом;
  4. справочник отдаёт `goodsList` (превью состава).
- Полный прогон: **backend 1388 / 179 файлов**, **admin 388**, `tsc --noEmit` и `vite build` — зелёные.

## WHAT NOT TOUCHED

- Фискализация, чеки, лояльность, poll, очередь бариста, предзаказы, склад, техкарты.
- Контракты кассы/PWA: `toppings`, `additions`, `addons`, `volumes`, `milk`, `config` — поля и смысл не менялись.
- Легаси-схемы добавок, схемы молока, размеры (объёмы), `visible_addon_groups` как JSON для старых сборок.
- APK-репозиторий; `DROP` легаси-таблиц (STEP-9) не выполнялся — отдельная команда владельца.

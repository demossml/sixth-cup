# Перенос Drinkit в «6.7 Coffee»: аудит, модель данных и план фаз

Источники: `~/drinkit-research/DRINKIT-SPEC.md`, `~/drinkit-research/TASK-FOR-AGENT.md`,
скриншоты `~/drinkit-research/screens/01…12`.

Статус: **план, без кода**. Реализация — после утверждения и ответов на раздел 9.

---

## 1. Что уже есть в проекте (шаг 1)

| Слой | Стек | Где |
| --- | --- | --- |
| PWA гостя | React 18 + Vite + Tailwind + react-router | `frontend/` |
| API | Hono + better-sqlite3 + Zod | `backend/` |
| Админка | React + Vite + собственный UI-kit | `frontend-admin/` |
| Палитра/токены | CSS-переменные + Tailwind-маппинг | `packages/ui-tokens/`, `frontend/tailwind.config.js` |
| Каталог | products / categories / modifier schemes / volume schemes / choice schemes | `backend/src/db/migrations/002…041` |
| Витрина | популярное, бейджи, КБЖУ, часы точки, hero | миграция `044`, `docs` |
| Заказы | preorder + ETA + онлайн-оплата ЮKassa | `backend/src/modules/orders`, `payments` |
| Апселл | рекомендации для кассы (по товару и по умолчанию) | `GET/PUT /api/admin/cashier/upsell` |

Ключевые экраны сейчас:

- `/` — карта лояльности (титульный экран), `frontend/src/pages/CardPage.tsx`;
- `/menu` — меню: шапка точки, hero, «Популярное», чипы категорий, сетка 4:5;
- `/menu/:productId` — лист товара: объём, молоко, добавки, количество, «В заказ»;
- `/cart` — корзина: «Оплатить онлайн» (ЮKassa) или «Оплатить на кассе»;
- нижняя навигация: **Карта · Меню · Ещё** (3 вкладки).

---

## 2. Таблица «требование спеки → есть / частично / нет»

### 2.1. Каркас, тема, навигация

| Требование | Статус | Где сейчас | Что делать |
| --- | --- | --- | --- |
| Единый файл токенов, фон `#F2F7F8`, карточки `#FFFFFF` | частично | `packages/ui-tokens/tokens.css`: фон листа `#F4F4F6`, карточки `#FFF` | добавить токены `--c-bg-page`, `--c-card`, `--c-ink`, применить в `shell.css` и хвосте Tailwind |
| Сине-индиговые акценты Drinkit → бренд 6.7 | нет | акцент Steel `#2A55D8` | ввести `--c-cta`, `--c-cta-pressed`, `--c-accent`, `--c-active`, `--c-nav-active`; HEX — из ответа заказчика (TODO) |
| Нижняя панель 4–5 вкладок, активный маркер | частично | `.nav-pill`: 3 вкладки (Карта, Меню, Ещё) | 4 вкладки: Главная/Меню, Корзина, Профиль (+ Карта по решению заказчика) |
| Полное меню свайпом вверх (bottom sheet, slide-up, drag-handle) | нет | — | новый `MenuSheet` + жест (зона — по ответу заказчика) |

### 2.2. Главный экран

| Требование | Статус | Где сейчас | Что делать |
| --- | --- | --- | --- |
| Шапка: локация + «до 22:00» | есть | `components/menu/MenuHeader.tsx`, `storeHours()` | оставить, привести типографику к спеке |
| Hero-баннер «Сбудется» | есть | `SeasonHero` + `promos.menu_hero` | перекрасить, оставить CMS-управление |
| Чипы категорий | есть | `CategoryChips` | оставить, добавить переход в экран категории |
| Секция «китбокс» | нет | — | новая секция главной |
| Промо «Закажи на 300 ₽ и получи подарок» | нет | `promos` умеет произвольный контент, но плейсмента нет | новый placement/секция `menu_promo` |
| Секция «популярные напитки» | частично | блок «Популярное» — сетка 2 колонки | сделать горизонтальный рейл как на скриншоте 09 |
| Секция «комбо» | нет | — | новая секция + товары-наборы |
| Секция «народное творчество» | нет | — | новая секция + авторские миксы |
| Карточка товара: фото, название, «• 4 мин», цена | частично | `ProductCard.tsx`: фото, название, цена; время не выводится | добавить prep-time на карточку |

### 2.3. Экран категории

| Требование | Статус | Где сейчас | Что делать |
| --- | --- | --- | --- |
| Отдельный экран категории | нет | фильтр категории живёт прямо в `/menu` | маршрут `/menu/category/:id` |
| Чипы подкатегорий | нет | у `categories` нет `parent_id` | миграция `categories.parent_id` + чипы |
| Фильтр «без кофеина» | нет | признака нет | миграция `products.is_decaf` + переключатель |
| Сетка товаров 2 колонки | есть | `MenuPage` grid-cols-2 | переиспользовать |

### 2.4. Карточка товара

| Требование | Статус | Где сейчас | Что делать |
| --- | --- | --- | --- |
| Фото, объём, название, цена | есть | `ProductPage.tsx`, `cfg.volumes` | оставить |
| Степпер количества `− 1 +` | частично | выбор 1…8 кнопками | заменить на степпер → сумма и БЖУ пересчитываются |
| «приготовим за 4 мин» | нет в API гостя | `products.recipe_seconds` есть, в гостевой конфиг не отдаётся | отдавать `prepMinutes`, вывести на карточке |
| БЖУ: кофеин, ккал, белки, жиры, углеводы | частично | ккал/белки/жиры/углеводы есть (`020`, `044`); кофеина нет | миграция `products.caffeine_mg`, вывод всех 5 значений |
| БЖУ × количество | нет | значения статичны | чистый расчёт `totalsFor(quantity)` |
| «вместе вкуснее» + кнопка «+» | нет на витрине | настройка апселла есть только для кассы | отдавать апселл в гостевой API, UI-рейл |
| Кофепасс «10 напитков / 3 690 ₽ / Добавить» | нет | — | новая сущность оффера + строка заказа |
| Футер «Способ оплаты / Итого / Оплатить» | нет | кнопка «В заказ» | новый футер + модалка оплаты |
| С модификаторами: базовая опция | частично | `choice` (без цены), молоко, объёмы | переиспользовать `choice` как базовую опцию |
| Группы добавок: посыпки / пенки и муссы / молоко протеиновое / масло | нет | группы только `syrup`, `sugar`, `extra` | расширить группы + подписи из админки |
| Размер с доплатой («350 мл + 470 ₽») | частично | объёмы показывают абсолютную цену | вывести доплату к базовой цене |
| Сетка топпингов: фото + название + цена | нет | добавки — список со степперами; у `modifiers` нет фото | миграция `modifiers.image_url` + сетка-шиты |
| Мультивыбор топпингов | неясно | механика `maxCount` уже это умеет | подтвердить у заказчика (раздел 9) |

### 2.5. Оплата

| Требование | Статус | Где сейчас | Что делать |
| --- | --- | --- | --- |
| Модалка «Способ оплаты»: Новая карта / СБП | нет | в корзине две кнопки: ЮKassa / на кассе | новая модалка на карточке товара |
| Кнопка меняет текст: «Оплатить с СБП» / «Оплатить картой» | нет | — | состояние + подпись кнопки |
| Платёж — заглушка / наш бэкенд, без реальных шлюзов | есть частично | ЮKassa-интеграция существует | не подключать новые шлюзы; способ хранить в заказе |

### 2.6. Бэкенд и админка

| Требование | Статус | Где | Что делать |
| --- | --- | --- | --- |
| Кофеин в товаре | нет | `products` | миграция `caffeine_mg` |
| Время приготовления в гостевом API | частично | `products.recipe_seconds` | отдать `prepMinutes` (без новой колонки) |
| Подкатегории | нет | `categories` | `parent_id` |
| Признак «без кофеина» | нет | `products` | `is_decaf` |
| Топпинги: группы, фото | частично | `modifiers.group_key`, `image_url` нет | новые ключи групп + `image_url` |
| Размеры: объём + доплата | есть | `volume_schemes`, `product_volume_prices` | доплата вычисляется на клиенте |
| Секции главной и порядок | нет | — | `home_sections`, `home_section_items` |
| Hero и промо-карточка | частично | `promos` + `placement` | добавить плейсмент промо-карточки |
| Кофепасс (цена, число напитков) | нет | — | `coffee_pass_offers` + скрытый SKU |
| Способы оплаты (карта / СБП) | нет | `app_settings` | настройка + `preorders.payment_channel` |
| Апселл на витрине | частично | `cashier/upsell` (касса) | гостевой read-only эндпоинт |
| Админка: всё перечисленное | частично | `MenuProducts`, `MenuGroups`, `Marketing` | новые поля и 3 новые страницы |

---

## 3. Архитектурные решения

1. **Без регресса.** Существующие маршруты и тела запросов не меняются. Новые поля —
   только аддитивные (`caffeineMg`, `isDecaf`, `prepMinutes`, `homeSections`, `coffeePass`,
   `upsell`, `paymentChannel`). Старые клиенты (APK, бариста) продолжают работать.
2. **Один каталог — два потребителя.** Витрина и касса читают одни таблицы. Новые поля
   добавляются в `GET /api/directory` и `GET /api/directory/config/:id` как расширение JSON,
   без новых обязательных параметров.
3. **Секции главной — данные, не код.** `home_sections` + `home_section_items`; заголовки,
   порядок и состав меняются в админке. Hero и промо остаются в `promos` (уже есть CMS).
4. **Кофепасс — товар-услуга.** Оффер ссылается на скрытый SKU в `products`
   (`counts_as_cup = 0`, `available = 1`), поэтому проходит обычный путь заказа и не ломает
   `preorder_items.product_id`. Цена и число напитков — в `coffee_pass_offers`.
5. **Оплата — только выбор способа.** Реальные шлюзы не подключаются. `payment_channel`
   (`card` / `sbp`) пишется в заказ; кнопка — заглушка, ведущая на существующий
   безопасный экран статуса заказа.
6. **Бренд-палитра — токены.** Ни один HEX не хардкодится в компонентах. До ответа
   заказчика значения помечены `TODO(brand)`.

---

## 4. Модель данных (новые миграции, аддитивно)

Нумерация продолжает `084`.

### `085_drinkit_product_fields.sql`

```sql
ALTER TABLE products ADD COLUMN caffeine_mg REAL;
ALTER TABLE products ADD COLUMN is_decaf INTEGER NOT NULL DEFAULT 0;
```

Время приготовления не дублируем: источник — существующий `products.recipe_seconds`.

### `086_catalog_facets.sql`

```sql
ALTER TABLE categories ADD COLUMN parent_id INTEGER REFERENCES categories(id);
CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id, sort_order);
```

### `087_topping_groups_media.sql`

```sql
ALTER TABLE modifiers ADD COLUMN image_url TEXT;
CREATE TABLE IF NOT EXISTS addon_groups (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
```

Сид: `sprinkle` «Посыпки», `foam` «Пенки и муссы», `protein_milk` «Молоко протеиновое»,
`butter` «Масло» + существующие `syrup`, `sugar`, `extra`. Фолбэк — текущие константы.

### `088_home_sections.sql`

```sql
CREATE TABLE IF NOT EXISTS home_sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT,
  kind TEXT NOT NULL,          -- rail | combo | promo | folk
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS home_section_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  section_id INTEGER NOT NULL REFERENCES home_sections(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  image_url TEXT,
  title TEXT,
  subtitle TEXT,
  price_override INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0
);
```

### `089_coffee_pass.sql`

```sql
CREATE TABLE IF NOT EXISTS coffee_pass_offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  subtitle TEXT,
  price INTEGER NOT NULL,
  drinks_count INTEGER NOT NULL,
  product_id INTEGER REFERENCES products(id),
  store_id INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

### `090_payment_channel.sql`

```sql
ALTER TABLE preorders ADD COLUMN payment_channel TEXT; -- 'card' | 'sbp' | NULL
```

Плюс ключи `app_settings`: `payment_methods` = `{"card":true,"sbp":true}`.

### `091_home_placement.sql`

Расширение допустимых `promos.placement` значениями `menu_promo`, `menu_kitbox`
(без изменения существующих значений — только CHECK/валидация в админке).

---

## 5. API: что добавляем (старое не трогаем)

| Метод | Изменение | Совместимость |
| --- | --- | --- |
| `GET /api/directory` | + `caffeineMg`, `isDecaf`, `prepMinutes`, `categoryParentId`, `homeSections`, `coffeePass`, `upsell`, `toppings[]` | аддитивно |
| `GET /api/directory/config/:id` | + `caffeineMg`, `prepMinutes`, `volumes[].surchargeRub`, `addons[].imageUrl`, `upsell`, `coffeePass` | аддитивно |
| `POST /api/orders` | + необязательный `paymentChannel: 'card' \| 'sbp'` | старые тела валидны |
| `GET /api/admin/products` | + `caffeineMg`, `isDecaf` | аддитивно |
| `POST/PATCH /api/admin/products` | + необязательные поля | старые тела валидны |
| `POST/PATCH /api/admin/categories` | + `parentId` | аддитивно |
| `POST/PATCH /api/admin/modifiers` | + `imageUrl`, новые `groupKey` | аддитивно |
| `GET/POST/PATCH/DELETE /api/admin/home-sections` | новый ресурс | новый |
| `GET/POST/PATCH/DELETE /api/admin/coffee-pass` | новый ресурс | новый |
| `GET/PUT /api/admin/payment-methods` | новый ресурс | новый |

Контрактный тест `backend/src/__tests__/contract-admin-routes.test.ts` фиксирует, что старые
поля и коды ответов не изменились.

---

## 6. Токены и перекраска

| Drinkit | Назначение | Новый токен | Значение |
| --- | --- | --- | --- |
| `#F2F7F8` | фон приложения | `--c-bg-page` | `#F2F7F8` |
| `#FFFFFF` | карточки | `--c-card` | `#FFFFFF` |
| `#121924` | основной текст | `--c-fg-ink` | `#121924` |
| `#48426A` | CTA «Оплатить» | `--c-cta` | `#2A55D8` (текущий Steel) |
| `#1E1446` | CTA pressed | `--c-cta-pressed` | `#1E3EA8` |
| `#2742E5` | вторичная кнопка «Добавить» | `--c-accent` | `#2A55D8` |
| `#3955FF` | активный размер | `--c-active` | `#3955FF` |
| `#B09879` | активная вкладка | `--c-nav-active` | `#2A55D8` |

Нейтральные оставляем, тёплые цвета фотографий не трогаем. Шрифт — системный SF Pro
(на Apple-устройствах), Inter остаётся фолбэком.

---

## 7. Порядок фаз

Каждая фаза: реализация → тесты → коммит. Миграции, нужные фазе, входят в неё.

### Фаза 1. Токены и тема — `feat: brand tokens for 6.7 Coffee`

- `packages/ui-tokens/tokens.css`: новые переменные, маппинг старых имён.
- `frontend/tailwind.config.js`: `brand` → `--c-cta`, `ink` → `--c-fg-ink`, `page` → `--c-bg-page`.
- `frontend/src/styles/shell.css`: фон `#F2F7F8`, карточки `#FFFFFF`.
- Тесты: `frontend/src/lib/ui.test.ts` (контраст/наличие токенов).
- Регресс: визуальная проверка карты, меню, корзины; все unit-тесты зелёные.

### Фаза 2. Навигация + нижняя панель + свайп-меню — `feat: bottom navigation and catalog sheet`

- 4 вкладки в `App.tsx` (`NAV`), активный маркер `--c-nav-active`.
- `components/menu/MenuSheet.tsx`: портал, drag-handle, slide-up, закрытие свайпом вниз.
- `lib/useSwipeUp.ts`: порог и зона жеста из ответа заказчика.
- Доступность: фокус-ловушка, `aria-modal`, `prefers-reduced-motion`.
- Тесты: `useSwipeUp.test.ts` (порог, инерция, отмена), `MenuSheet` — клавиатура/Escape.

### Фаза 3. Главный экран — `feat: Drinkit home layout`

- Миграции `088`, `091` + админ-данные.
- `MenuPage`: шапка, hero, чипы, секции из `homeSections`, промо-карточка, горизонтальные карточки.
- `components/menu/ProductRail.tsx`, `SectionHeader.tsx`, `PromoCard.tsx`.
- Время приготовления на карточке (`prepMinutes`).
- Тесты: `homeSections` в `/api/directory`, рендер секций и пустых состояний.

### Фаза 4. Экран категории — `feat: category screen with subcategories and decaf`

- Миграции `085` (часть `is_decaf`), `086`.
- Маршрут `/menu/category/:id`, чипы подкатегорий, переключатель «без кофеина», сетка.
- Тесты: фильтрация по подкатегории и декафу; пустое состояние.

### Фаза 5. Карточка товара без модификаторов — `feat: product card with totals, upsell and coffee pass`

- Использует `085` (`caffeine_mg` из той же миграции) и `089`.
- `lib/productTotals.ts`: цена × qty, БЖУ × qty (чистые функции).
- `ProductPage`: степпер, БЖУ (5 показателей), «вместе вкуснее», Кофепасс, футер.
- Тесты: 2 шт → цена и БЖУ ×2; апселл добавляет строку; Кофепасс добавляет SKU.

### Фаза 6. Модификаторы и сетка топпингов — `feat: modifier groups and toppings grid`

- Миграция `087`; `lib/toppings.ts` (группы, доплата, мультивыбор).
- `ProductPage`: группы-чипы, размер с доплатой, `ToppingsSheet` (сетка фото+название+цена).
- Тесты: топпинг +25 ₽ → итог +25 ₽; доплата размера; сброс группы.

### Фаза 7. Модалка оплаты — `feat: payment method modal`

- Миграция `090`; `components/order/PaymentMethodSheet.tsx`.
- Подпись кнопки зависит от способа; `paymentChannel` уходит в заказ.
- Тесты: переключение текста, сохранение способа, отсутствие реального шлюза.

### Фаза 8. Бэкенд-доделки — `feat: guest showcase API for Drinkit screens`

- Гостевой апселл (`GET /api/directory/upsell` или поле в `/api/directory`).
- Публичные `homeSections`, `coffeePass`; админские CRUD.
- Контрактные тесты старых маршрутов; прогон всех backend-тестов.

### Фаза 9. Админка — `feat: admin for Drinkit content`

- `MenuProducts`: кофеин, «без кофеина», время приготовления (уже есть), апселл-подсказка.
- `MenuGroups`: подкатегории (`parentId`), фильтр декафа.
- `Добавки`: фото, новые группы, порядок.
- Новые страницы: «Секции главной», «Кофепасс», «Способы оплаты».
- `Marketing`: плейсменты `menu_promo`, `menu_kitbox`.
- Тесты: CRUD + отдача в гостевой API.

---

## 8. Проверки Definition of Done

- Все 12 скриншотов сопоставлены с экранами; отличия — только палитра и шрифт.
- 2 шт → цена и БЖУ ×2; топпинг +25 ₽ → итог +25 ₽ (unit + e2e-сценарий).
- `npm test -w backend`, `npm test -w frontend`, `npm test -w frontend-admin` — зелёные.
- Старые запросы: контрактные тесты + ручной прогон APK-совместимого `/api/directory`.
- Админка управляет всеми сущностями из раздела 2.6.

---

## 9. Решения заказчика (получены)

1. **Палитра** — оставляем текущую палитру Steel: основной `#2A55D8`, pressed `#1E3EA8`,
   активный размер `#3955FF`; нейтральные `#F2F7F8` / `#FFFFFF`.
2. **Навигация** — главная = меню Drinkit; карта лояльности переехала на `/card` и доступна
   из профиля. Вкладки: Главная · Меню · Корзина · Профиль.
3. **Жест «меню свайпом вверх»** — от нижнего края экрана; дополнительно вкладка «Меню».
4. **Топпинги** — мультивыбор нескольких топпингов в группе.
5. **Шрифт** — системный SF Pro на Apple-устройствах, Inter — фолбэк.

Статус реализации: все 9 фаз выполнены, см. `docs/DRINKIT-MIGRATION-REPORT.md`.

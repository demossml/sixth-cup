# План внедрения Telegram Mini App для 6.7 Coffee

Дата: 2026-12-17  
Статус: план реализации (код ещё не менялся)  
Целевой репозиторий: `sixth-cup` (`backend/`, `frontend-admin/`)  
Бот-отправитель: тот же бот, чей `TELEGRAM_BOT_TOKEN` проверит Mini App (Griha или отдельный бот 6.7 — зафиксировать до старта).

## 0. Цель и границы

### Что делаем

Telegram Mini App — тонкий «лаунчер» поверх существующего веб-приложения 6.7 Coffee:

```text
Бот (кнопка в личке / ссылка в группе)
        ↓
https://mini.67coffee.ru  (HTTPS, поддомен)
        ↓
Mini App shell: Telegram.WebApp → initData → /api/mini/auth
        ↓
Существующий frontend-admin (HashRouter) + существующий Hono backend
        ↓
SQLite (app_users, timesheet, analytics, ...)
```

Mini App не становится отдельным продуктом со своим меню и дизайном. Задача — открывать **наши существующие веб-страницы** внутри Telegram, с нормальным входом по Telegram и без admin-токена в браузере.

### Что НЕ делаем в этой итерации

- не переписываем дизайн и не копируем Tailwind/Radix/shadcn из `evoWorkNew`;
- не переносим Evotor-синхронизацию, D1, AI-провайдеры и отчёты из `evoWorkNew`;
- не делаем отдельный клиентский PWA (`frontend/dist`) частью Mini App без отдельной задачи;
- не отключаем существующую админку по `X-Admin-Token` — она продолжает работать параллельно;
- не храним `ADMIN_TOKEN` в localStorage Mini App;
- не используем `telegram-id` header как способ входа.

### Что берём из `demossml/evoWorkNew`

Только начинку Telegram Mini App:

- подключение `telegram-web-app.js` и `isTelegramMiniApp()`;
- работу с `Telegram.WebApp.initData`;
- проверку подписи `initData` на backend (алгоритм `isValidSign`);
- `useTelegramFullscreenLayout` (viewport/safe-area CSS-переменные);
- `useTheme` (тема Telegram);
- `BackButton`, `expand`, haptics;
- общую схему «Caddy → Hono backend → SPA».
- **Не берём** его меню (оно нам не нужно), Evotor-роуты, PWA/push, хардкод `SUPERADMIN_IDS`, `telegram-id` и `handle_path` в Caddy.

---

## 1. Ключевые решения

1. **Один origin.** Mini App и API живут на одном поддомене (`mini.*`), поэтому cookie работают без CORS.
2. **Один бот на поддомен.** `initData` подписан токеном конкретного бота. Если кнопку Mini App отправляет Griha, то `TELEGRAM_BOT_TOKEN` в backend Mini App = токен Griha. Если 6.7-бот — токен 6.7-бота. Смешивать нельзя.
3. **Auth через HttpOnly cookie.** `/api/mini/auth` проверяет `initData`, находит пользователя по Telegram ID, ставит подписанную HttpOnly/Secure/SameSite=Lax cookie. В localStorage не хранится ничего чувствительного.
4. **Telegram ID привязывается к `app_users`.** Владелец/админ в существующей админке указывает Telegram ID для учетной записи. Неизвестный Telegram ID получает `403` с понятным текстом.
5. **Роль Mini App → роль admin backend:**
   - `app_users.role = 'owner'` → `adminRole = 'owner'`;
   - `app_users.role = 'admin'` → `adminRole = 'manager'` (или `owner` по решению владельца; по умолчанию безопаснее `manager`);
   - `app_users.role = 'barista'` → admin-страницы запрещены; доступен только `/barista` через staff JWT;
   - отдельные admin-токены (`viewer/accountant`) остаются только для старой админки по `X-Admin-Token`.
6. **Все существующие страницы доступны через один frontend-admin.** Используем текущий `HashRouter` (`/#/timesheet`, `/#/payroll`, `/#/analytics`, ...), а не создаём новые страницы с нуля.
7. **`web_app`-кнопка Telegram — только в личке.** Для групп отправляем URL-кнопку на `https://t.me/<bot>/<app>?startapp=<code>` или обычную ссылку. Это ограничение Bot API, не наше.

---

## 2. Архитектура

### 2.1. Компоненты

- **`frontend-admin`** — существующий React 18 + Vite + HashRouter. Добавляем Mini App bootstrap:
  - `mini/telegram.ts` — SDK, `isTelegramMiniApp`, safe-area/theme/BackButton;
  - `mini/bootstrap.ts` — обмен `initData` на сессию;
  - `mini/routeMap.ts` — allowlist `startapp` → hash-маршрут;
  - адаптация `App.tsx`, `api/client.ts`, `main.tsx`, `barista/BaristaAdmin.tsx`.
- **Backend `backend/`** — существующий Hono:
  - `src/lib/telegramInitData.ts` — проверка подписи;
  - `src/modules/mini/routes.ts` — `/api/mini/auth`, `/me`, `/bootstrap`, `/logout`;
  - `src/middleware/miniAuth.ts` — проверка mini-cookie/JWT;
  - `adminAuth` принимает mini-сессию как альтернативу `X-Admin-Token`;
  - `app.ts` — монтирование `/api/mini`, `MINI_HOST` в static host logic;
  - миграция `app_users.telegram_id`.
- **Caddy / reverse proxy** — TLS + proxy на Hono backend; раздача admin SPA для mini-хоста.
- **Бот** — отправка кнопок/ссылок и настройка menu button.
- **Telegram BotFather** — регистрация Mini App (short name/URL) для direct-link `t.me/<bot>/<app>`.

### 2.2. Поток открытия

1. Пользователь нажимает `web_app`-кнопку в личке или ссылку `t.me/.../app?startapp=timesheet` в группе.
2. Telegram открывает `https://mini.67coffee.ru/` с `telegram-web-app.js`, `initData` и `initDataUnsafe.start_param`.
3. Frontend делает `POST /api/mini/auth` с `initData`.
4. Backend проверяет HMAC, `auth_date`, наличие `app_users.telegram_id = user.id`, активность; выдаёт cookie `sixth_mini_session` (HttpOnly, Secure, SameSite=Lax, Path=/, TTL 8 часов).
5. Frontend получает `/api/mini/me`, вычисляет стартовый маршрут из `start_param`/`tgWebAppStartParam`/URL и переходит в `HashRouter` (`/#/timesheet?...`).
6. Все запросы `/api/admin/*` и `/api/*` идут с cookie; `adminAuth` подставляет роль из mini-сессии.
7. При следующих открытиях Telegram присылает свежий `initData`; сессия переиспользуется до истечения TTL/выхода/деактивации пользователя.

---

## 3. Backend: авторизация Telegram Mini App

### 3.1. Модуль проверки `initData`

Новый файл: `backend/src/lib/telegramInitData.ts`.

Требования к функции `verifyTelegramInitData(initData, botToken, opts)`:

- `initData` разбирается как `URLSearchParams`;
- обязательные поля: `hash`, `auth_date`, `user`;
- исключить `hash`, остальные ключи отсортировать, собрать `key=value` через `\n`;
- `secret = HMAC_SHA256(key = "WebAppData", data = botToken)`;
- `expected = HMAC_SHA256(key = secret, data = dataCheckString)`;
- сравнение `expected` и `hash` — `crypto.timingSafeEqual` (constant-time);
- `auth_date` — Unix seconds:
  - не старше `MINI_INITDATA_MAX_AGE_SEC` (по умолчанию 300 секунд);
  - не больше чем на 60 секунд в будущем;
- `user` — JSON-объект, `user.id` — число;
- вернуть `{ user, authDate, queryId, startParam, raw }` или выбросить типизированную ошибку `MINI_AUTH_INVALID`;
- **никогда** не логировать `initData`, `hash`, `botToken`.

Пример сигнатуры:

```ts
export type TelegramInitData = {
  user: { id: number; first_name?: string; last_name?: string; username?: string; language_code?: string };
  authDate: number;
  queryId?: string;
  startParam?: string;
};

export function verifyTelegramInitData(
  initData: string,
  botToken: string,
  opts?: { maxAgeSec?: number; now?: number },
): TelegramInitData;
```

### 3.2. Миграция `app_users`

Новая миграция (следующий номер после существующих):

```sql
ALTER TABLE app_users ADD COLUMN telegram_id TEXT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_users_telegram
  ON app_users(telegram_id)
  WHERE telegram_id IS NOT NULL;
```

- `telegram_id` — строка с числовым Telegram user id; `NULL` = вход по Telegram не разрешён.
- Валидация: `/^\d{5,20}$/`.
- Обновить:
  - `backend/src/modules/staff/appUsers.ts`: тип `AppUserRow`, `PublicAppUser`, create/update/findByTelegramId;
  - `backend/src/modules/staff/appUsersAdmin.ts` (CRUD `/api/admin/app-users`): принимать `telegramId`;
  - UI `frontend-admin/src/pages/AppUsers.tsx`: поле «Telegram ID» с подсказкой «ID пользователя из Telegram; узнать через @userinfobot / бота».

### 3.3. Сессия Mini App

Вариант A (рекомендуемый): короткий JWT + HttpOnly cookie.

- Секрет: `MINI_SESSION_SECRET` (если пуст — `JWT_SECRET`).
- Payload:
  ```json
  {
    "typ": "mini",
    "sub": 12,
    "role": "owner",
    "store": null,
    "ver": 0,
    "iat": 1790000000,
    "exp": 1790028800
  }
  ```
- `ver` — `app_users.token_version`; при сбросе пароля/деактивации/смене роли старая сессия становится невалидной (проверять текущего пользователя в БД).
- Cookie:
  - name: `sixth_mini_session`;
  - `HttpOnly`, `Secure` (в prod), `SameSite=Lax`, `Path=/`;
  - `Max-Age=28800` (8 часов; настраиваемо `MINI_SESSION_TTL_SEC`).
- `POST /api/mini/logout` — очищает cookie.

### 3.4. Эндпоинты `/api/mini`

Создать `backend/src/modules/mini/routes.ts`, смонтировать в `app.ts`:

```ts
.route('/api/mini', miniRoutes)
```

Endpoints:

| Метод | Путь | Назначение |
|---|---|---|
| `POST` | `/api/mini/auth` | body `{ initData, startParam? }`; проверка подписи, поиск `app_users` по `telegram_id`, активность; выставить cookie; вернуть пользователя и стартовый маршрут |
| `GET` | `/api/mini/me` | текущий пользователь, `adminRole`, `permissions`, `startRoute`, `mode` (`admin` / `barista`) |
| `POST` | `/api/mini/logout` | удалить cookie |
| `GET` | `/api/mini/bootstrap?startapp=...` | (опционально) серверный allowlist-резолвер `startapp` → hash-маршрут и права |
| `GET` | `/api/mini/health` | проверка доступности (без секретов) |

Ответ `/api/mini/auth`:

```json
{
  "ok": true,
  "user": {
    "id": 12,
    "login": "owner",
    "displayName": "Владелец",
    "role": "owner",
    "adminRole": "owner",
    "storeUuid": null
  },
  "mode": "admin",
  "startRoute": "/timesheet"
}
```

Правила:

- неверная/просроченная подпись → `401 { error: "mini_auth_invalid" }`;
- `telegram_id` не найден или `active=0` → `403 { error: "mini_no_access" }`;
- rate limit по IP: например, 20 попыток / 15 минут (использовать существующий `rate_limits`/`allowRequest`);
- аудит: `log.info('mini auth', { appUserId, role, action: 'login' })` без `initData` и токена;
- `owner`/`admin`:
  - `owner` → `adminRole = 'owner'`;
  - `admin` → `adminRole = 'manager'` (по умолчанию; можно сделать `admin` → `manager`, чтобы не давать сброс/очистку);
- `barista`:
  - admin-страницы запрещены (403 на `/api/admin/*`);
  - выдаётся `staffToken` (см. 3.6) или отдельный режим `/barista`.

### 3.5. Интеграция с существующим `adminAuth`

В `backend/src/modules/admin/routes.ts` middleware `adminAuth` сейчас читает только `X-Admin-Token`.

Изменение:

1. Сначала попробовать `X-Admin-Token` (старая админка/скрипты) — без изменений.
2. Если токена нет — проверить cookie `sixth_mini_session`:
   - верифицировать JWT;
   - проверить `typ === 'mini'`;
   - загрузить `app_users` по `sub`; проверить `active=1`, `token_version` совпадает;
   - получить `miniAdminRole`:
     - `owner` → `owner`;
     - `admin` → `manager`;
     - `barista` → `null` (403);
   - `c.set('adminRole', miniAdminRole)`.
3. Дальше существующие проверки `viewer/accountant/manager` работают как раньше.
4. Важно: для `viewer`/`accountant` проверка методов `GET/HEAD/OPTIONS` сохраняется; для `manager` — `MANAGER_BLOCKED` / `MANAGER_READ_BLOCKED`.
5. Все изменения в `adminAuth` не должны ломать существующие тесты `X-Admin-Token`.

Дополнительно проверить middleware `auditMiddleware`: actor = `owner`/`manager`; при желании добавить `mini` в audit context.

### 3.6. Staff/barista

`/api/staff/login` и `requireStaff` продолжают работать для логина по паролю.

Для Mini App:

- `POST /api/mini/auth` при `role === 'barista'` возвращает `staffToken` (JWT `typ: 'staff'`), фронт сохраняет его в `sessionStorage`/`localStorage` под ключом `barista_staff_token` и переходит на `/#/barista`/`/barista/`.
- Альтернатива на следующий этап: `requireStaff` принимает `sixth_mini_session` cookie и сам выставляет staff-контекст по `app_users.role = barista`, `store_uuid`.
- `/barista/*` в `app.ts`: сейчас доступен только на admin-хосте; `MINI_HOST` должен тоже считаться admin-хостом (см. 5.2).

---

## 4. Frontend: Mini App bootstrap в `frontend-admin`

### 4.1. Telegram SDK

1. В `frontend-admin/index.html`:

```html
<script src="https://telegram.org/js/telegram-web-app.js"></script>
```

или локальная pinned-копия в `frontend-admin/public/telegram-web-app.js`. Рекомендуется локальная копия, чтобы не зависеть от сети при открытии.

2. Не использовать старую копию из `evoWorkNew` без проверки версии.

### 4.2. Новые модули

Создать:

- `frontend-admin/src/mini/telegram.ts`:
  - `telegram = window.Telegram?.WebApp`;
  - `isTelegramMiniApp()`: `initData` не пуст и `initDataUnsafe?.user?.id` есть;
  - `tgReady()`, `tgExpand()`, `tgClose()`, `tgHaptic()`;
- `frontend-admin/src/mini/bootstrap.ts`:
  - `authenticateMini()`: берёт `initData`; `POST /api/mini/auth` с `credentials: 'include'`;
  - обрабатывает `401/403`, возвращает `{ user, mode, startRoute }` или ошибку;
  - `applyTelegramChrome()`: `ready()`, `expand()`, `setHeaderColor`/`setBackgroundColor`, тема, safe-area CSS-переменные;
- `frontend-admin/src/mini/routeMap.ts`:
  - allowlist `startapp` → hash-маршрут;
  - обратная функция `routeFromLocation()` для URL;
  - список разрешённых маршрутов и требуемые роли.

Пример:

```ts
export const MINI_START_ROUTES = {
  today: "/",
  timesheet: "/timesheet",
  timesheet_settings: "/timesheet/settings",
  payroll: "/payroll",
  analytics: "/analytics",
  operations: "/operations",
  customers: "/customers",
  menu: "/menu",
  cash: "/cash",
  stock: "/stock",
  cost: "/cost",
  purchases: "/purchases",
  inventory: "/inventory",
  preorders: "/preorders",
  staff: "/staff",
  app_users: "/app-users",
  combos: "/combos",
  menu_layouts: "/menu-layouts",
  assistant: "/assistant",
  system: "/system",
  help: "/help",
  barista: "/barista",
} as const;

export function resolveStartRoute(startParam?: string | null): string {
  if (!startParam) return "/";
  return MINI_START_ROUTES[startParam as keyof typeof MINI_START_ROUTES] ?? "/";
}
```

Для параметров (месяц, точка) в личке можно передавать прямой URL:

```text
https://mini.67coffee.ru/#/timesheet?month=2026-12&store=<uuid>
```

Для `startapp` (только `[A-Za-z0-9_-]`, до 512 символов) — короткие коды; детальные параметры пользователь выбирает уже внутри страницы.

### 4.3. Изменения `main.tsx`

Сейчас:

- `/barista/*` → `BaristaAdmin`;
- остальное → `HashRouter` + `App`.

Добавить:

- если `isTelegramMiniApp()`:
  - установить Telegram layout/theme;
  - прочитать `initData`/`start_param`/`tgWebAppStartParam`;
  - выполнить bootstrap auth до рендера `App`;
  - при успехе — применить стартовый hash-маршрут;
  - при ошибке — показать экран «Нет доступа / Откройте через Telegram» с кнопкой `Закрыть` (`WebApp.close()`).

Важно: не создавать новый роутер; `HashRouter` уже покрывает все текущие страницы.

### 4.4. Изменения `App.tsx`

Сейчас `App`:

- `tokenStore.get()` → `checking` → `/api/admin/meta` → `in`;
- иначе `out` → форма `Login`.

Добавить состояние `mode: 'web' | 'mini'`:

- в `mini` режиме:
  - `Login` не показывается;
  - `/meta` вызывается с cookie (через fetch с `credentials: 'include'`);
  - `logout` вызывает `POST /api/mini/logout`, затем `Telegram.WebApp.close()` (или показывает экран «Сессия завершена»);
- в `web` режиме — поведение не меняется (админ-токен).

### 4.5. API-клиент

`frontend-admin/src/api/client.ts`:

- добавить `credentials: 'include'` во все `fetch` (same-origin cookie);
- если Mini App:
  - не отправлять `X-Admin-Token` (или не устанавливать `tokenStore` в mini-режиме);
  - при `401` показывать экран повторного входа/ошибки, а не форму пароля;
  - `uploadFile`/`download` — тоже с cookie;
- вне Telegram — оставить текущее поведение.

### 4.6. Telegram UI-обвязка

- **Safe-area:** перенести логику `useTelegramFullscreenLayout` из `evoWorkNew`:
  - `--tg-safe-top`, `--tg-safe-bottom`, `--tg-viewport-height`, `--tg-app-top-offset`;
  - применить к `body`/`#root`/верхнему отступу layout;
  - обработать `viewportChanged`, `safeAreaChanged`, `contentSafeAreaChanged`, `visualViewport`.
- **Тема:** `WebApp.colorScheme`, `themeChanged` → синхронизировать с текущей темой 6.7 (или `setHeaderColor`/`setBackgroundColor`).
- **BackButton:**
  - показывать, когда `location.hash` не `#/` (или открыт sheet в Shell);
  - клик → `history.back()`, на корне → `WebApp.close()`;
  - при `/barista` — назад/закрыть.
- **Haptics:** на нажатия основных кнопок навигации/табов (опционально, не ломать десктоп).
- **Expand:** при старте `WebApp.expand()`; кнопка «Развернуть» не нужна, если всегда раскрываем.
- **Closing confirmation:** не включать без необходимости; если включать — только при несохранённых данных.

### 4.7. Mobile-меню

Существующий `frontend-admin/src/layout/Shell.tsx` уже имеет:
- `MOBILE_PRIMARY`: Сегодня, Касса, Заказы;
- `MOBILE_GROUPS`: Смена / Управление / Аналитика / Система;
- mobile bottom nav и sheet «Ещё».

Для Mini App меню не переписываем: оно уже есть и является нашим дизайном. Нужно только:
- учесть safe-area;
- проверить, что все нужные разделы доступны на узком экране;
- при необходимости скрыть пункты, недоступные по роли (сейчас Shell показывает почти всё; в Mini App роль менеджера/владельца ограничит backend).

### 4.8. `BaristaAdmin`

- при `mode === 'barista'` bootstrap пишет `staffToken` в `localStorage['barista_staff_token']` и рендерит `BaristaAdmin`;
- `BaristaAdmin` уже работает с этим токеном;
- после `logout` очищать токен.

---

## 5. Bot integration

### 5.1. Контракт бота

Бот-отправитель — тот же, чей токен используется в `TELEGRAM_BOT_TOKEN` на backend Mini App.

Нужны:

- `MINI_APP_URL=https://mini.67coffee.ru`
- `TELEGRAM_BOT_USERNAME=...`
- `MINI_APP_SHORT_NAME=app` (имя из BotFather `/newapp`)

Формирование кнопки:

**Личный чат:**
```json
{
  "text": "Открыть табель",
  "web_app": {
    "url": "https://mini.67coffee.ru/#/timesheet?month=2026-12"
  }
}
```
> Inline `web_app`-кнопки Bot API разрешены только в private chat. В группах и business/ephemeral сообщениях их использовать нельзя.

**Группа / универсальная ссылка:**
```json
{
  "text": "Открыть в приложении",
  "url": "https://t.me/<bot_username>/<app_short_name>?startapp=timesheet"
}
```
Или обычная текстовая ссылка на тот же `t.me` URL. Пользователь нажимает — Telegram открывает Mini App.

**Меню бота:**
```http
POST https://api.telegram.org/bot<TOKEN>/setChatMenuButton
{
  "menu_button": {
    "type": "web_app",
    "text": "6.7 Coffee",
    "web_app": { "url": "https://mini.67coffee.ru" }
  }
}
```
Меню бота тоже настраивается для личного чата; в группах отправляем URL-кнопку.

### 5.2. Где менять бота

Если бот — Griha (`grihaAi`):
- добавить helper/инструмент `buildMiniAppButton(page, params)` в Telegram-слое (`apps/agent/.pi/extensions/telegram-bot/` или соответствующий сервис);
- при ответе с табелем/отчётом добавлять кнопку:
  - в личке — `web_app`;
  - в группе — `url` на `t.me/.../app?startapp=...`;
- команда `/app` или `/mini` — отправляет ссылку/кнопку;
- не логировать initData/токены.

Если бот отдельный (6.7):
- тот же контракт в его коде; `TELEGRAM_BOT_TOKEN` должен быть его токеном.

### 5.3. `startapp` и прямые URL

| Сценарий | Формат |
|---|---|
| Личка, конкретная страница + параметры | `https://mini.67coffee.ru/#/timesheet?month=2026-12&store=<uuid>` в `web_app.url` |
| Группа, короткий код | `https://t.me/<bot>/<app>?startapp=timesheet` |
| Меню бота | `https://mini.67coffee.ru` |
| Внутренняя навигация | hash-маршруты frontend-admin |

На frontend:
- `startParam` искать в `Telegram.WebApp.initDataUnsafe.start_param`, `URLSearchParams(initData).get('start_param')`, query `tgWebAppStartParam`/`startapp`;
- валидировать по `MINI_START_ROUTES`;
- неизвестное значение → `/`.

---

## 6. Deployment: поддомен, Caddy, static routing

### 6.1. Выбор поддомена

Рекомендуется `mini.67coffee.ru` (или `mini.<ваш-домен>`).
Инструкция по DNS/регистратору будет отдельным шагом; здесь фиксируем технические требования:

- A-запись `mini.<domain>` → IP сервера;
- порты 80/443 открыты;
- TLS-сертификат (Caddy/Let's Encrypt или nginx/certbot);
- backend слушает localhost:3000 (или текущий порт);
- Caddy/nginx проксирует `/api/*`, `/uploads/*`, `/health` и SPA.

### 6.2. Static routing в backend

Сейчас `backend/src/app.ts` в production:
- `isAdminHost(host)` определяет, отдавать `frontend-admin/dist` или `frontend/dist`;
- распознаёт `admin.*` и `ADMIN_HOST`;
- `/barista/*` разрешён только на admin-хосте.

Нужно:

1. Добавить env `MINI_HOST=mini.67coffee.ru` (и/или `isMiniHost`).
2. Считать `MINI_HOST` admin-хостом для выдачи `frontend-admin/dist` и разрешить `/barista/*`.
3. Убедиться, что `mini.*` не отдаёт customer `frontend/dist`.
4. Если предпочтительно отдавать статику Caddy напрямую — тогда backend не трогаем в static-части, но Caddy должен отдавать именно `frontend-admin/dist`; при этом `/api/*` проксируется на backend.

Рекомендуемый минимальный путь: **backend сам отдаёт `frontend-admin/dist` для `MINI_HOST`**, Caddy только проксирует всё на backend — меньше расхождений с текущим `app.ts`.

### 6.3. Caddy (важно)

В `evoWorkNew` был пример:

```caddyfile
handle_path /api/* { ... }   # ⚠️ срезает /api — не копировать буквально
```

Для нас правильно:

```caddyfile
mini.67coffee.ru {
    encode gzip
    reverse_proxy 127.0.0.1:3000
}
```

Если разделяем статику и API:

```caddyfile
mini.67coffee.ru {
    encode gzip
    handle /api/* {
        reverse_proxy 127.0.0.1:3000
    }
    handle /uploads/* {
        reverse_proxy 127.0.0.1:3000
    }
    handle /health {
        reverse_proxy 127.0.0.1:3000
    }
    handle {
        root * /opt/sixth-cup/frontend-admin/dist
        try_files {path} /index.html
        file_server
    }
}
```

Не использовать `handle_path` для `/api` и `/health`, если backend ожидает полный путь.

### 6.4. Env backend

Добавить в `.env` (вне репозитория):

```bash
# Mini App
TELEGRAM_BOT_TOKEN=...          # токен бота, который открывает Mini App
TELEGRAM_BOT_USERNAME=...
MINI_APP_URL=https://mini.67coffee.ru
MINI_HOST=mini.67coffee.ru
MINI_SESSION_SECRET=...         # >= 32 случайных байт; можно JWT_SECRET, но лучше отдельный
MINI_SESSION_TTL_SEC=28800
MINI_INITDATA_MAX_AGE_SEC=300
MINI_ENABLED=1
```

Учесть существующий `CRITICAL_PROD_ENV` в `backend/src/config.ts`: добавить проверку `TELEGRAM_BOT_TOKEN`, `MINI_HOST`, `MINI_APP_URL` при `MINI_ENABLED=1`, но не ломать запуск, если Mini App выключен.

### 6.5. BotFather / Telegram

1. У бота открыть `/myapps` (или BotFather → Mini Apps) → создать/добавить Mini App:
   - URL: `https://mini.67coffee.ru`;
   - short name: например `app`;
   - title/description/photo — наши.
2. Настроить menu button через `setChatMenuButton` (см. 5.1) на `https://mini.67coffee.ru`.
3. Проверить direct link:
   `https://t.me/<bot_username>/app?startapp=timesheet`.

---

## 7. Полный охват страниц

Цель — «100% приложения в Telegram»: все существующие маршруты `frontend-admin` доступны через Mini App, если у роли есть права.

### 7.1. Маршруты и стартовые коды

| Раздел | Hash-маршрут | `startapp` код | Роли |
|---|---|---|---|
| Сегодня | `#/` | `today` | owner, admin |
| Операции | `#/operations` | `operations` | owner, admin |
| Клиенты | `#/customers` | `customers` | owner, admin |
| Клиент | `#/customers/:id` | — (внутри) | owner, admin |
| Каталог и касса | `#/menu` | `menu` | owner, admin |
| Предзаказы | `#/preorders` | `preorders` | owner, admin |
| Касса | `#/cash` | `cash` | owner, admin |
| Склад | `#/stock` | `stock` | owner, admin |
| Себестоимость | `#/cost` | `cost` | owner, admin |
| Закупки | `#/purchases` | `purchases` | owner, admin |
| Инвентаризация | `#/inventory` | `inventory` | owner, admin |
| Табель | `#/timesheet` | `timesheet` | owner, admin |
| Настройки табеля | `#/timesheet/settings` | `timesheet_settings` | owner, admin |
| Зарплата | `#/payroll` | `payroll` | owner, admin, accountant (если роль) |
| Аналитика | `#/analytics` | `analytics` | owner, admin |
| События | `#/events` | `events` | owner, admin |
| Помощник | `#/assistant` | `assistant` | owner, admin |
| Сотрудники | `#/staff` | `staff` | owner (admin — по правилам backend) |
| Логины | `#/app-users` | `app_users` | owner |
| Комбо | `#/combos` | `combos` | owner, admin |
| Лист меню | `#/menu-layouts` | `menu_layouts` | owner, admin |
| Редактор листа | `#/menu-layouts/:id` | — (внутри) | owner, admin |
| Контент | `#/marketing` | `marketing` | owner, admin |
| Секции главной | `#/home-sections` | `home_sections` | owner, admin |
| Кофепасс | `#/coffee-pass` | `coffee_pass` | owner, admin |
| Способы оплаты | `#/payment-methods` | `payment_methods` | owner, admin |
| Рефералка | `#/referrals` | `referrals` | owner, admin |
| Бонусы | `#/loyalty` | `loyalty` | owner, admin |
| Система | `#/system` | `system` | owner |
| Справка | `#/help` | `help` | owner, admin |
| Бариста | `/barista/` | `barista` | barista, owner, admin |
| Печать техкарты | `#/cost/card/:id/print` | — (внутри) | owner, admin |
| Публичный макет | `/share/:token` | — (вне Mini App) | публично |

Примечания:
- `frontend-admin` использует `HashRouter`; `#/...` — правильный формат.
- `poster.html` («Меню и Ценники») — отдельная страница; если она нужна в Mini App, добавить отдельный `startapp=poster` → `/poster.html` после проверки, что дизайн/размеры подходят для WebView. На первом этапе можно оставить ссылкой «открыть в браузере».
- Клиентский PWA `frontend/dist` — отдельное приложение; в этот Mini App не входит, если не будет отдельного решения.

### 7.2. Роли и права

- Backend остаётся источником истины: `adminAuth` + `MANAGER_BLOCKED` + `MANAGER_READ_BLOCKED`.
- Frontend скрывает/ограничивает пункты по `me.permissions`, но не заменяет backend-проверку.
- Для `barista` — `/barista/` и только своя точка (`store_uuid`), admin-эндпоинты недоступны.
- Для `app_users` (`owner`/`admin`) — Telegram ID задаётся владельцем; без него вход запрещён.
- Если Telegram пользователь — не сотрудник, показываем понятный экран «Нет доступа. Обратитесь к администратору» с кнопкой закрыть; без утечки списка сотрудников.

---

## 8. Безопасность

Обязательные правила:

1. **Никаких секретов в URL:** `initData` передаётся только в POST body; `BOT_TOKEN`/`ADMIN_TOKEN` не попадают в frontend.
2. **Проверка подписи `initData` на каждом входе:** HMAC, constant-time, `auth_date` ≤ 5 минут.
3. **Cookie:** `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`; на logout очищать; `token_version` для отзыва.
4. **Same-origin:** Mini App и API на `mini.*`; проверить `Origin`/`Referer` для мутаций (CSRF-защита), при необходимости CSRF-токен.
5. **Rate limit:** `/api/mini/auth` по IP; логировать только факт отказа, не сами данные.
6. **Allowlist:** `startapp`/route map; никаких открытых редиректов.
7. **Роли:** mini-сессия не даёт больше прав, чем `app_users.role`; `barista` не может вызвать `/api/admin/*`.
8. **Заголовки:** CSP, `X-Frame-Options`/`frame-ancestors`? Telegram WebView открывает страницу как top-level; можно ограничить `frame-ancestors 'self'`. `Referrer-Policy: no-referrer` для мини-страниц.
9. **Аудит:** записывать `mini.auth.ok`, `mini.auth.denied` (без initData), `mini.logout`, действия пользователя — через существующий audit/logBuffer.
10. **Отзыв доступа:** деактивация `app_users` или смена `telegram_id` сразу инвалидирует сессию (проверка `active` и `token_version` на каждом запросе).

---

## 9. Тестирование и приёмка

### 9.1. Backend tests (Vitest)

Создать:

- `backend/src/__tests__/telegram-init-data.test.ts`:
  - корректная подпись проходит;
  - изменённое поле `user`/`auth_date` → ошибка;
  - просроченный `auth_date` → ошибка;
  - `auth_date` из будущего → ошибка;
  - отсутствующий `hash`/`user` → ошибка;
  - `verifyTelegramInitData` не мутирует вход.
- `backend/src/__tests__/mini-auth.test.ts`:
  - `/api/mini/auth` с валидным initData и привязанным Telegram ID → 200 + Set-Cookie (HttpOnly, SameSite=Lax), пользователь/роль;
  - неизвестный Telegram ID → 403 `mini_no_access`;
  - неактивный пользователь → 403;
  - неверная подпись → 401;
  - `/api/mini/me` без cookie → 401;
  - `/api/mini/me` с cookie → 200;
  - `/api/admin/meta` с mini-cookie (owner) → 200; (admin → manager) допустимые операции; (barista) → 403;
  - `X-Admin-Token` по-прежнему работает;
  - logout очищает cookie;
  - rate limit `auth`.
- `backend/src/__tests__/mini-routes-map.test.ts` (если логика на сервере):
  - `startapp` allowlist; неизвестный → fallback.

Существующие тесты backend должны остаться зелёными (`npm test` / `vitest run` в `backend`).

### 9.2. Frontend tests

- `frontend-admin` unit tests (Vitest):
  - `resolveStartRoute` для всех кодов;
  - `isTelegramMiniApp` с моками `window.Telegram`;
  - bootstrap: 401/403 → экран ошибки, успех → `startRoute`;
  - `getAuthHeaders`/api client в mini-режиме не отправляет `X-Admin-Token`.

### 9.3. Ручной smoke в Telegram

1. Личка: бот → кнопка «Открыть табель» → Mini App открывается, `/timesheet` показывает данные.
2. Релоуд/повторное открытие: сессия жива, `initData` обновлён; данные загружаются.
3. Группа: ссылка `t.me/<bot>/app?startapp=timesheet` → Mini App открывается; кнопка URL-типа работает.
4. Неизвестный Telegram ID → понятный экран отказа; после привязки ID в `AppUsers` вход работает.
5. Роли:
   - owner — все пункты;
   - admin/manager — без `app-users`, `staff` управления и опасных операций;
   - barista — `/barista/` только своя точка.
6. Телефон/десктоп: safe-area, тема, BackButton, `WebApp.close()`, узкий экран.
7. `https://mini.67coffee.ru/health` → `ok`; без cookie `/api/admin/meta` → 403/401; с cookie → 200.
8. Проверить, что остарые admin-ссылки с `X-Admin-Token` не изменились.

### 9.4. Критерии готовности (Definition of Done)

- [ ] Mini App открывается из лички и из группы.
- [ ] Все маршруты из таблицы 7.1 доступны через Mini App согласно ролям.
- [ ] `initData` проверяется на backend; неверная/просроченная подпись → 401.
- [ ] Неизвестный Telegram ID не получает доступ.
- [ ] `ADMIN_TOKEN` не хранится в localStorage Mini App.
- [ ] `MINI_HOST` отдаёт `frontend-admin` (или Caddy отдаёт его), `/barista` доступен.
- [ ] Cookie HttpOnly/Secure/SameSite=Lax; logout работает.
- [ ] `X-Admin-Token`-админка продолжает работать.
- [ ] Backend/frontend тесты зелёные.
- [ ] Инструкция по диагностике (лог входа, `curl /api/mini/me`, проверка cookie) добавлена в docs.
- [ ] Rollback: `MINI_ENABLED=0` + убрать кнопку/меню; существующий вход не затронут.

---

## 10. Этапы работ (порядок)

| Этап | Что делаем | Результат |
|---|---|---|
| 0 | Зафиксировать бота, поддомен, роли; подготовить env-контракт | согласованы `MINI_HOST`, `MINI_APP_URL`, `TELEGRAM_BOT_TOKEN` |
| 1 | Backend: миграция `telegram_id`, `verifyTelegramInitData`, `/api/mini/auth|me|logout`, cookie/JWT, rate limit | можно получить mini-сессию curl-ом |
| 2 | Backend: `adminAuth` принимает mini-cookie, `MINI_HOST` / static host, `/barista` | существующие `/api/admin/*` работают с cookie |
| 3 | Frontend: Telegram SDK, bootstrap, mini-mode в `App.tsx`, `api/client.ts` credentials, logout | Mini App открывает `/#/` и любую страницу под owner |
| 4 | Frontend: safe-area, theme, BackButton, `startapp` route map, `/barista` token | mobile/Telegram UX и переходы по страницам |
| 5 | Бот: `web_app` кнопка в личке, URL-кнопка/ссылка в группе, `setChatMenuButton`, `/app` | кнопки ведут в Mini App |
| 6 | Деплой: поддомен, DNS, TLS/Caddy, BotFather Mini App, проверка | рабочий `https://mini.67coffee.ru` |
| 7 | Тесты/аудит/документация/rollback | приёмка и передача |

---

## 11. Ожидаемые изменения по файлам

### Backend

- `backend/src/db/migrations/1xx_app_users_telegram.sql` — новая миграция
- `backend/src/lib/telegramInitData.ts` — новый
- `backend/src/modules/mini/routes.ts` — новый
- `backend/src/middleware/miniAuth.ts` — новый (если вынести проверку cookie)
- `backend/src/modules/staff/appUsers.ts` — `telegram_id`
- `backend/src/modules/staff/appUsersAdmin.ts` — CRUD telegramId
- `backend/src/modules/admin/routes.ts` — `adminAuth` + cookie
- `backend/src/modules/staff/authRoutes.ts` / `middleware/staffAuth.ts` — barista mini flow (опционально на этапе 4)
- `backend/src/app.ts` — mount `/api/mini`, `MINI_HOST`, static
- `backend/src/config.ts` — env Mini App
- `backend/src/__tests__/telegram-init-data.test.ts`, `mini-auth.test.ts`

### Frontend

- `frontend-admin/index.html` — SDK
- `frontend-admin/public/telegram-web-app.js` — pinned SDK (если локально)
- `frontend-admin/src/mini/telegram.ts` — новый
- `frontend-admin/src/mini/bootstrap.ts` — новый
- `frontend-admin/src/mini/routeMap.ts` — новый
- `frontend-admin/src/mini/telegramLayout.ts` / `useTelegramLayout.ts` — новый
- `frontend-admin/src/main.tsx` — bootstrap
- `frontend-admin/src/App.tsx` — mini mode / skip login / startapp / logout
- `frontend-admin/src/api/client.ts` — credentials/cookie
- `frontend-admin/src/barista/BaristaAdmin.tsx` — mini token
- `frontend-admin/src/styles.css` — safe-area
- `frontend-admin/src/pages/AppUsers.tsx` — Telegram ID field
- unit tests `frontend-admin/src/mini/*.test.ts`

### Bot / docs / deploy

- В бот-репозитории (Griha или 6.7): helper кнопок Mini App, 1–2 интеграционные точки
- `docs/TELEGRAM-MINI-APP.md` — инструкция эксплуатации
- `docs/CADDY-MINI.md` / `.env.example` — примеры (без секретов)
- `Caddyfile`/deploy-конфиг — vhost для `mini.*`

---

## 12. Риски и меры

| Риск | Мера |
|---|---|
| Бот, который открывает Mini App, не совпадает с `TELEGRAM_BOT_TOKEN` → все `initData` невалидны | зафиксировать одного бота; отдельный env/поддомен для второго бота |
| `web_app` кнопка не работает в группе (ограничение Bot API) | в группе использовать `url`-кнопку на `t.me/<bot>/<app>?startapp=...` или ссылку |
| `MINI_HOST` отдаёт customer SPA вместо admin | явно добавить `MINI_HOST` в admin host logic; проверить `/`, `/timesheet`, `/barista` после деплоя |
| Caddy `handle_path` срезает `/api` → 404 | использовать `handle /api/*` или `reverse_proxy` без срезания |
| Потеря сессии при перезапуске backend | JWT cookie валидна без состояния; после смены `MINI_SESSION_SECRET` пользователи переавторизуются |
| Утечка доступа через admin API | mini-cookie маппится только в разрешённые роли; `barista` не получает adminAuth; аудит и rate limit |
| Старый `admin_token` в localStorage остаётся на устройстве | mini-mode не читает и не пишет `admin_token`; отдельный ключ сессии отсутствует |
| Долгий первый запуск/тяжёлый SPA | lazy routes уже есть; проверить размер сборки и кэш; при необходимости отдельный mini entry позже |

---

## 13. Что будет сделано отдельным шагом — домен

Настройка домена/поддомена будет отдельной инструкцией после утверждения плана. Понадобится:

- имя поддомена (например `mini.67coffee.ru`);
- IP сервера и порт backend;
- текущий reverse proxy/хостинг основного домена;
- доступ к DNS-панели;
- токен бота и его username.

После этого будет инструкция: A-запись, Caddy/nginx vhost, TLS, проверка `curl` и открытие Mini App в Telegram.

---

## 14. Definition of Done для «100% приложения в Telegram»

- Каждая страница из таблицы 7.1 открывается в Mini App из Telegram (личка/ссылка/группа).
- Роли и права backend соблюдаются; owner получает полный доступ, admin/manager — по правилам `MANAGER_BLOCKED`, barista — только свою очередь.
- Вход в Mini App работает без `ADMIN_TOKEN`; Telegram ID управляется через `AppUsers`.
- `startapp` и прямые hash-ссылки ведут на нужные страницы; неизвестные значения не ломают приложение.
- Работают safe-area, тема, BackButton, close, повторное открытие, выход.
- Поддомен `mini.*` обслуживается TLS, SPA и API на одном origin; основная админка и PWA не сломаны.
- Есть тесты backend/frontend, ручной smoke-лист, инструкция по настройке и rollback.

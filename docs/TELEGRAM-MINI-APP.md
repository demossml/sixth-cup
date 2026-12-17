# Telegram Mini App для 6.7 Coffee

Mini App открывает существующую админку 6.7 Coffee (`frontend-admin`) внутри Telegram WebView
с входом по `initData` и без `ADMIN_TOKEN` в браузере.

## Как это работает

1. Пользователь открывает Mini App из `web_app`-кнопки в личке или по ссылке
   `https://t.me/<bot>/<app>?startapp=<code>`.
2. `frontend-admin` загружает `telegram-web-app.js`, шлёт `POST /api/mini/auth` с `initData`.
3. Backend проверяет HMAC-подпись, `auth_date` (≤ `MINI_INITDATA_MAX_AGE_SEC`), находит
   `app_users.telegram_id` и ставит HttpOnly cookie `sixth_mini_session`.
4. Роли: `app_users.role = owner → adminRole owner`, `admin → manager`, `barista → только /barista`
   (admin API закрыт). `X-Admin-Token` продолжает работать параллельно.

## Переменные окружения

```bash
MINI_ENABLED=1
TELEGRAM_BOT_TOKEN=...          # тот же бот, что присылает кнопку Mini App
TELEGRAM_BOT_USERNAME=...
MINI_APP_URL=https://mini.67coffee.ru
MINI_HOST=mini.67coffee.ru
MINI_APP_SHORT_NAME=app
MINI_SESSION_SECRET=...         # ≥32 случайных символов; пусто → JWT_SECRET
MINI_SESSION_TTL_SEC=28800
MINI_INITDATA_MAX_AGE_SEC=300
```

При `MINI_ENABLED=1` production-старт требует `TELEGRAM_BOT_TOKEN`, `MINI_HOST`, `MINI_APP_URL`
(см. `productionConfigIssues` в `backend/src/config.ts`).

## Привязка сотрудников

1. Откройте «Логины» (`/#/app-users`) в админке.
2. Укажите «Telegram ID» (через `@userinfobot` или бота) при создании/редактировании.
3. Неизвестный Telegram ID получает `403 mini_no_access`; сменить/снять ID можно там же.

## Поддомен и TLS (Caddy)

```caddyfile
mini.67coffee.ru {
    encode gzip
    reverse_proxy 127.0.0.1:3000
}
```

Backend сам отдаёт `frontend-admin/dist` для `MINI_HOST`. Не используйте `handle_path /api/*`:
он срезает `/api` и ломает API.

## BotFather

1. `/myapps` → New Mini App → URL `https://mini.67coffee.ru`, short name `app`.
2. Меню бота можно настроить через `setChatMenuButton`:
   ```json
   {
     "menu_button": {
       "type": "web_app",
       "text": "6.7 Coffee",
       "web_app": { "url": "https://mini.67coffee.ru/" }
     }
   }
   ```
3. В личке кнопка `web_app`; в группах Bot API её запрещает — используйте URL-кнопку
   `https://t.me/<bot>/app?startapp=timesheet`.

### Готовый helper для бота

`backend/src/modules/mini/botLinks.ts`:

- `buildMiniAppButton({ text, route, chatType: 'private' })` → `web_app` на нужную страницу;
- `buildMiniAppButton({ text, route, chatType: 'group' })` → URL на `t.me/.../app?startapp=...`;
- `buildMiniAppUrl('/timesheet', { month: '2026-12' })` → прямая hash-ссылка;
- `buildChatMenuButtonPayload()` → payload для `setChatMenuButton`.

## Коды `startapp`

`today, timesheet, timesheet_settings, payroll, analytics, operations, customers, menu,
milk_schemes, choice_schemes, cash, stock, cost, techcard_coverage, milk_proposals, purchases,
inventory, preorders, staff, app_users, combos, menu_layouts, marketing, home_sections,
coffee_pass, payment_methods, referrals, loyalty, events, assistant, system, help, barista, griha`.

Неизвестный код всегда открывает `/`.

## Диагностика

```bash
curl -fsS https://mini.67coffee.ru/health
curl -fsS https://mini.67coffee.ru/api/mini/health
# без cookie должен быть 401/403:
curl -i https://mini.67coffee.ru/api/mini/me
# с cookie (достать из браузера/Telegram WebView):
curl -i -H 'Cookie: sixth_mini_session=...' https://mini.67coffee.ru/api/mini/me
```

В логах ищите `mini auth` (login/logout) и `mini auth denied` (reason: `invalid_init_data`,
`unknown_telegram_id`, `inactive`, `rate_limit`). `initData`, `hash`, `botToken` не логируются.

## Rollback

- Убрать кнопку/меню бота и `MINI_ENABLED=0`; legacy `X-Admin-Token`-вход не затронут.
- Ошибки входа: удалить/сменить `telegram_id` в «Логинах» или деактивировать пользователя —
  сессии отзываются сразу (`token_version`/`active`).


## Пульт Гриши (`/#/griha`)

Mini App умеет открывать owner-панель Гриши (`startapp=griha` или пункт «Пульт Гриши» в меню).

Переменные backend 6.7 Coffee:

```dotenv
GRIHA_API_URL=http://127.0.0.1:8787
GRIHA_API_KEY=<adminApiKey из ~/.grish-ai/config.json>
```

- `GRIHA_API_URL` — control API Гриши (`apps/api`); `GRIHA_API_KEY` остаётся только на сервере.
- Доступ к BFF (`/api/admin/griha/*`) имеют только `owner`; `manager` получает 403.
- Пульт читает и меняет `~/.grish-ai/config.json`: стиль ответов, ACL/владелец,
  провайдер/модель (с перезапуском), документы; показывает группы, память, диагностику,
  расход и журнал изменений.
- Секреты (API-ключ, токен бота) в ответах не возвращаются; ключ провайдера можно заменить
  write-only полем.
- Изменения стиля/ACL применяются к агенту сразу, смена провайдера/модели — после перезапуска Гриши.

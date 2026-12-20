# Развёртывание 6.7 Coffee (два поддомена)

## Поддомены

| Host | Назначение |
|------|------------|
| `app.example.com` | Клиент PWA (карта, меню, профиль, /cashier) |
| `admin.example.com` | Только кабинет владельца |
| `admin.example.com/barista/` | Экран бариста (очередь заказов), часть админской сборки |
| API | тот же origin `/api` на обоих (один backend) |

Админ-код **не** входит в клиентский бандл.

## Сборка

```bash
npm install
npm run build
# собирает backend + frontend (клиент) + frontend-admin + frontend-barista
```

Артефакты:

- `frontend/dist` — клиент  
- `frontend-admin/dist` — админ  
- `frontend-barista/dist` — legacy/отдельная dev-сборка; production экран бариста отдаётся из `frontend-admin/dist` по `/barista/`
- `backend/dist` — API  

## Env

Полный список с комментариями — `.env.example` в корне репозитория. Скопируй его в `.env`
и заполни значения.

### Критические переменные (P0-01 / P0-04)

При `NODE_ENV=production` backend **падает на старте**, если не задана хотя бы одна
из этих переменных (проверка `productionConfigIssues` в `backend/src/config.ts`):

| Переменная | Зачем | Что будет без неё |
|---|---|---|
| `JWT_SECRET` | подпись гостевых JWT и админ-сессий | старт запрещён; дефолт `dev-secret-change-me` в проде не принимается |
| `ADMIN_TOKEN` | доступ к админке (`X-Admin-Token`) | старт запрещён; дефолт `dev-admin` в проде не принимается |
| `EVOTOR_PROXY_TOKEN` | общий секрет кассовых API | старт запрещён. Раньше отсутствие токена **отключало** проверку и касса была открыта (P0-01), теперь без токена кассовые ручки отвечают `503 proxy_not_configured` |
| `PUBLIC_BASE_URL` | публичный адрес PWA для QR/ссылок | старт запрещён; нужен полный `https://…` |
| `TRUST_PROXY_HEADERS` | доверять ли `X-Forwarded-For` | старт запрещён; принимаются только `0` или `1`. `1` — только если перед Node реально стоит прокси (Caddy/nginx), иначе IP подделывается и IP-лимиты бесполезны |

Итого минимальный прод-конфиг:

```bash
NODE_ENV=production
PORT=3000
JWT_SECRET=...
ADMIN_TOKEN=...
EVOTOR_PROXY_TOKEN=...
PUBLIC_BASE_URL=https://app.example.com
TRUST_PROXY_HEADERS=1
DB_PATH=./data/sixth-cup.db
UPLOADS_DIR=./data/uploads
# опционально точный host админки:
ADMIN_HOST=admin.example.com
# сброс данных из админки: в production по умолчанию ВЫКЛЮЧЕН; включать только осознанно
# ADMIN_ALLOW_RESET=1
# пороги статуса кассы, минуты с последнего успешного опроса (по умолчанию 5 / 30)
# EVOTOR_HEALTH_WARN_MIN=5
# EVOTOR_HEALTH_CRIT_MIN=30
```

`ORDER_QR_SECRET` не обязателен: без него QR предзаказа подписывается `JWT_SECRET`.
Отдельный секрет позволяет отзывать коды заказов, не ломая сессии гостей.

### Онлайн-оплата предзаказа (ЮKassa, MVP)

| Переменная | Зачем | Что будет без неё |
|---|---|---|
| `YOOKASSA_SHOP_ID` | shopId магазина из личного кабинета ЮKassa | онлайн-оплата выключена: `POST /api/orders/:id/pay` → `503 payments_disabled`, в PWA нет кнопки «Оплатить онлайн» |
| `YOOKASSA_SECRET_KEY` | секретный ключ для Basic-авторизации в API ЮKassa | то же |
| `YOOKASSA_WEBHOOK_IPS` | необязательный allowlist IP/CIDR для webhook | webhook принимается с любого IP, но статус всё равно перепроверяется запросом `GET /v3/payments/{id}` |

```bash
YOOKASSA_SHOP_ID=123456
YOOKASSA_SECRET_KEY=live_...
# опционально: YOOKASSA_WEBHOOK_IPS=185.71.76.0/27,185.71.77.0/27
```

В личном кабинете ЮKassa укажите URL уведомлений:

```
https://admin.67coffee.ru/api/payments/yookassa/webhook
```

Требования к контуру:

- `PUBLIC_BASE_URL` должен быть публичным `https://…`: из него строится `return_url`
  (`https://app.67coffee.ru/cart?order=<id>&paid=1`), относительный адрес ЮKassa не примет;
- ключи хранятся только в env backend (никогда — в PWA/админке/репозитории);
- webhook не подписан: подлинность подтверждается повторным чтением платежа из API,
  поэтому backend должен иметь исходящий доступ к `api.yookassa.ru`;
- миграции не нужны: таблица `preorder_payments` и колонки `preorders.payment_*`
  создаются на первом запросе (`ensurePaymentTables`), данные не переписываются.

### Ваучеры на кассе (`VOUCHERS_IN_RESOLVE`)

| Переменная | Зачем | Что будет без неё |
|---|---|---|
| `VOUCHERS_IN_RESOLVE` | `1` — касса получает ваучеры гостя в `POST /api/devices/loyalty/resolve` (по QR и по телефону) | ваучеры не показываются на кассе и не гасятся: `resolve` всегда возвращает `vouchers: []` |

```bash
# включить отдачу ваучеров кассе (нужен перезапуск backend)
VOUCHERS_IN_RESOLVE=1
```

Проверка: после скана QR/телефона гостя с активным ваучером в логе backend строка
`loyalty resolve ok` содержит `vouchers: N` (`N > 0`); в админке → Система → Логи.
Откат: `VOUCHERS_IN_RESOLVE=0` (или убрать строку) и перезапустить backend.

Контракт и правила гашения — [`docs/CONTRACT-VOUCHERS-CASHIER.md`](docs/CONTRACT-VOUCHERS-CASHIER.md):
по телефону (`phone` / `suffix` / `suffix/select`) resolve отдаёт ваучеры и резерв, но `kind` в ответе
остаётся `code` (проводной контракт); по ручному номеру карты ваучеры не отдаются и не гасятся.

### Проверка перед выкладкой

```bash
# приложение должно упасть с понятным списком, если чего-то не хватает
NODE_ENV=production node -e "import('./backend/dist/index.js')" || true
# и стартовать, когда всё задано
curl -fsS http://127.0.0.1:3000/health
```

Backend по заголовку `Host`:

- начинается с `admin.` **или** равен `ADMIN_HOST` (или `MINI_HOST`) → `frontend-admin/dist`  
- иначе → `frontend/dist`

Telegram Mini App (вход по `initData`, cookie, `MINI_HOST` и helper кнопок бота) описан в
[`docs/TELEGRAM-MINI-APP.md`](docs/TELEGRAM-MINI-APP.md).

## Кэш статики PWA (обновление после деплоя)

Заголовки ставит **сам backend** (`backend/src/lib/staticCache.ts`, раздача `dist` в `app.ts`),
Caddy их не переписывает. Правило специально для того, чтобы после выкладки гость получал новый
интерфейс **без** «очистить кэш»:

| Путь | `Cache-Control` | Почему |
|---|---|---|
| `/sw.js`, `/push-sw.js`, `/workbox-*.js` | `no-cache` | через них приходит обновление: с `max-age=86400` новый service worker не подхватывался сутки |
| `/index.html`, SPA-маршруты | `no-cache` | оболочка ссылается на новые хэши ассетов |
| `/assets/*`, любые файлы с хэшем в имени | `public, max-age=31536000, immutable` | имя меняется вместе с содержимым |
| `/manifest.webmanifest` | `public, max-age=3600` | меняется редко, но и сутки ждать не нужно |
| `/uploads/*` (имя `<время>-<random>-<hash>.<ext>`) | `public, max-age=31536000, immutable` | новое фото = новое имя |
| остальные файлы в корне (`icon-192.png` и т.п.) | `public, max-age=86400` | без хэша в имени |

Проверка после деплоя:

```bash
curl -sI https://app.67coffee.ru/sw.js | grep -i cache-control      # no-cache
curl -sI https://app.67coffee.ru/ | grep -i cache-control           # no-cache
curl -sI "https://app.67coffee.ru/assets/$(ls frontend/dist/assets | grep '^index-.*\.js$' | head -1)" \
  | grep -i cache-control                                            # … immutable
```

Если когда-нибудь статика будет отдаваться напрямую Caddy, эквивалент:

```caddyfile
app.example.com {
  encode zstd gzip
  @sw path /sw.js /push-sw.js /workbox-*.js
  header @sw Cache-Control "no-cache"
  @imm path /assets/* /uploads/*
  header @imm Cache-Control "public, max-age=31536000, immutable"
  reverse_proxy 127.0.0.1:3000
}
```

## Caddy

```text
app.example.com {
  encode zstd gzip
  reverse_proxy 127.0.0.1:3000
}

admin.example.com {
  encode zstd gzip
  reverse_proxy 127.0.0.1:3000
}
```

Оба указывают на один Node-процесс.

Сжатие на Caddy закрывает JSON API и HTML. Hashed `/assets/*` кэшируются
заголовками backend (`Cache-Control: immutable`, см. p0-step04). `index.html` —
`no-cache`, чтобы обновления доезжали.

## Dev

```bash
npm run dev
# backend   :3000
# клиент    :5173
# админ     :5174  (http://localhost:5174, там же http://localhost:5174/barista/)
```

## Бариста (очередь заказов)

- Production URL: `https://admin.example.com/barista/` на том же админском поддомене/сертификате,
  не на гостевом PWA и не в общей Wi-Fi сети.
- Вход — либо логин/пароль сотрудника на экране админки или `/barista/`.
  Создать пользователя можно только
  с ролью `barista` и обязательной точкой; `owner`/`admin` видят все точки.
- Пароли хранятся как scrypt-хэш (`node:crypto`), сброс пароля отзывает выданные токены.
- Касса создаёт заказ сама после ухода продажи: `POST /api/devices/kitchen/orders` (прокси-токен Эвотора,
  идемпотентность по `clientOrderId`).
- `ADMIN_TOKEN` остаётся аварийным входом в админку и не используется экраном бариста.
- Полный контракт и статусы — [docs/BARISTA-QUEUE.md](./docs/BARISTA-QUEUE.md).

## Рекомендации на кассе (upsell)

- Настройка **на точку**: Касса → карточка точки → «Рекомендации на кассе».
- По умолчанию **выключено**: каталог отдаёт пустые `upsell` / `upsellDefault`, блок на кассе не показывается.
- Хранение — `app_settings.cashier_upsell:<storeUuid>`; миграция не нужна.
- После сохранения на терминале обновить каталог (потянуть список или подождать до ~60 с).
- Не влияет на молоко, сиропы, схемы добавок и «Фокус». Подробнее — [docs/CASHIER-UPSELL.md](./docs/CASHIER-UPSELL.md).

## Важно

- Клиент **не** видит `/admin` и ссылки на админку.  
- Владелец открывает только `https://admin.example.com`.  
- Секрет: `ADMIN_TOKEN`, не «скрытие кнопки».

> HISTORICAL: SMS authentication is not used by the current anonymous loyalty flow. Do not configure SMS for the current product.

## Legacy SMS (not used)

В `backend/.env` на Mac mini (значения не в git):

```env
SMS_PROVIDER=smsaero
SMS_AERO_EMAIL=...
SMS_AERO_API_KEY=...
SMS_AERO_SENDER=...
```

Подробнее: `docs/SMS.md`.

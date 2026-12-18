# Аудит клиентской части приложения (PWA 6.7 Coffee)

Дата: 2026-12-18

Область: `frontend/` (гостевое PWA), его бизнес-логика, код, зависимости, UI/UX, PWA, безопасность и совместимость с backend.

Статус: аудит выполнен по статическому анализу, сборке и автотестам. Код в рамках аудита не менялся.

## 1. Выполненные проверки

### TypeScript
```bash
cd frontend
npm run typecheck
```
Результат: без ошибок.

### Unit-тесты
```bash
npm test
```
Результат: **16 файлов, 166 тестов, 0 падений**.

### Production build
```bash
npm run build
```
Результат: сборка успешна, PWA service worker сгенерирован.

Основные чанки:
```text
index-CLfnrhzY.js     454.80 kB / gzip 145.09 kB
GamePage-Bsr1PuC0.js  1 520.12 kB / gzip 356.64 kB
ScanModal-BKOYwgEg.js 132.53 kB / gzip 48.54 kB
index CSS              72.77 kB / gzip 14.91 kB
PWA precache           29 entries / 2043.56 KiB
```

### Аудит зависимостей
```bash
npm audit --omit=dev
```
Результат: **8 уязвимостей** (4 high, 4 moderate), включая:
- `react-router-dom` / `react-router` - high/moderate (open redirect / ReDoS);
- `hono` / `@hono/node-server` - moderate;
- `zod` - high;
- `sharp` - high;
- `semver` - moderate.

Часть записей приходит из workspace-зависимости `@sixth-cup/backend`; но `react-router-dom` является прямым клиентским dependency и требует отдельного решения.

## 2. Что работает хорошо

### 2.1 Сессия и гостевой поток
- `RequireSession` корректно разделяет онбординг и создание гостевой карты.
- Есть обработка первичного офлайна и rate limit при создании гостя.
- Есть повторная синхронизация после появления JWT.
- Онбординг не создаёт «брошенные» карты до ввода приглашения.

### 2.2 Меню и конфигурация
- Есть типизированный клиент Hono RPC (`hc<AppType>`) с `X-Contract-Version: 2`.
- Каталог/модель меню и конфигурация товара покрыты unit-тестами.
- Есть fallback для старых корзин (`choices` vs `modifiers`).
- Есть кэш каталога в IndexedDB и версия/обновление каталога.

### 2.3 PWA
- `vite-plugin-pwa` настроен с `skipWaiting`, `clientsClaim`, `cleanupOutdatedCaches`, `navigateFallbackDenylist` для `/api/*` и `/barista/*`.
- `pwaUpdate.ts` учитывает iOS/foreground/visibility/online, guard от повторного reload, `/version.json`, блокировку обновления при активном заказе/корзине.
- `/uploads/*` кэшируются отдельно, API намеренно не кэшируется.
- `version.json` генерируется при сборке.

### 2.4 Безопасность QR/чеков
- Проверка подписи QR через Ed25519 (`@noble/curves`).
- Проверка `kind`, `kid`, `exp`, привязки чека к `me.id`.
- Клиентские логи не отправляют query/hash и пытаются редактировать чувствительные данные.

## 3. Найденные проблемы

### P1. `api.ts`: `timedFetch` перетирает `init.signal`
Файл: `frontend/src/api.ts`.

```ts
const timedFetch: typeof fetch = (input, init) => {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 8000)
  return fetch(input, { ...init, signal: ctl.signal }).finally(() => clearTimeout(timer))
}
```
Проблема:
- если вызывающий код передаёт свой `AbortSignal` (например, `useApi` при размонтировании/смене path), он заменяется на `ctl.signal`;
- запрос не отменяется при уходе со страницы;
- старый запрос может завершиться после нового и перезаписать состояние;
- таймаут и внешняя отмена не объединяются.

Нужно:
- объединять сигналы (`AbortSignal.any` или ручная связка);
- обязательно очищать оба listener/timer.

### P1. JWT в `localStorage` и небезопасный доступ к storage
Файлы: `frontend/src/api.ts`, `frontend/src/App.tsx`, `frontend/src/lib/app.tsx`, `frontend/src/lib/preorderApi.ts`.

```ts
export const getJwt = () => localStorage.getItem('sc-jwt')
```
Риски:
- JWT доступен любому XSS-скрипту;
- прямой доступ к `localStorage` без `try/catch` может бросать исключение в restricted/private storage;
- при истёкшем JWT нет глобального обработчика 401: приложение может остаться на экране с ошибками API вместо мягкого возврата на онбординг;
- `setJwt(null)` не очищает связанные пользовательские данные автоматически.

Нужно:
- проверить CSP/заголовки безопасности;
- обернуть storage-доступ в безопасный helper;
- добавить глобальную обработку 401/истёкшей сессии;
- оценить переход на httpOnly cookie или хотя бы минимизировать XSS-поверхность.

### P1. Нет React Error Boundary
Файлы: `frontend/src/main.tsx`, `frontend/src/App.tsx`.

`installClientLog()` ловит `window.error`/`unhandledrejection`, но:
- ошибка рендера React без Error Boundary размонтирует дерево и даст белый экран;
- recover UI отсутствует;
- пользователь не видит понятного сообщения и кнопки «Перезагрузить».

Нужно:
- добавить Error Boundary на уровне приложения;
- показывать экран ошибки с reload/retry;
- логировать `componentStack` без PII.

### P1. `preorderApi.jsonFetch` без timeout/abort
Файл: `frontend/src/lib/preorderApi.ts`.

```ts
async function jsonFetch(path: string, init?: RequestInit) {
  const res = await fetch(`${base()}${path}`, { credentials: 'include', ...init, ... })
```
Проблема:
- отдельный fetch-слой не использует timeout/abort из `api.ts`;
- запросы создания заказа/оплаты/активного заказа могут зависать;
- `useActiveOrder.refresh` может запускаться повторно каждые 20 секунд при зависшем предыдущем запросе (нет in-flight guard);
- двойное нажатие «Оплатить/Создать заказ» не защищено idempotency-ключом на клиентском уровне.

Нужно:
- единый API-клиент с timeout/abort;
- in-flight guard для polling;
- idempotency-key для create/pay;
- проверка состояния после таймаута (не считать платёж проваленным).

### P1. `saveCart` может бросить исключение
Файл: `frontend/src/lib/preorderApi.ts`.

```ts
export function saveCart(lines: CartLine[]) {
  sessionStorage.setItem(CART_KEY, JSON.stringify(lines))
  notifyCartChanged()
}
```
`loadCart` обёрнут в `try/catch`, но `saveCart`/`clearCart` - нет. В private mode/переполнении квоты/Safari ограничениях добавление товара может упасть исключением и сломать сценарий корзины.

Нужно:
- try/catch + fallback в память/IndexedDB;
- уведомление пользователя о невозможности сохранить корзину;
- не терять текущую корзину при ошибке storage.

### P1. Зависимости с high/moderate уязвимостями
`npm audit --omit=dev` показывает:
- `react-router`/`react-router-dom` - open redirect/ReDoS;
- `zod` - memory exhaustion на больших коллекциях;
- `sharp` - libvips/libheif уязвимости;
- `hono`/`@hono/node-server` - path/static bypass issues.

Нужно:
- разделить аудит direct client deps и backend workspace deps;
- обновить `react-router-dom` до исправленной версии или оценить риск;
- обновить `zod`/`sharp`/`hono` в backend;
- добавить `npm audit` в CI с allowlist только для подтверждённых исключений.

### P2. Нет e2e/component/a11y/performance-тестов
Есть 166 unit-тестов, но нет:
- e2e критических сценариев (онбординг -> меню -> корзина -> заказ -> оплата -> статус);
- React component-тестов для PaymentMethodSheet/PayConfirmSheet/ScanModal/ProductOptions;
- тестов PWA-обновления на iOS/Android;
- axe/accessibility;
- visual regression;
- Lighthouse/Web Vitals budgets;
- проверки offline/3G/timeout/429.

Это подтверждается тем, что сборка/типы зелёные, но реальные UX/интеграционные дефекты не ловятся unit-тестами.

### P2. Тяжёлые чанки и PWA precache
Факты сборки:
- `GamePage` - 1.52 MB / gzip 356 KB;
- `index` - 455 KB / gzip 145 KB;
- `PWA precache` - 29 entries / 2043 KiB.

Игра уже lazy-загружается и исключена из precache (`globIgnores`), это правильно. Но:
- initial bundle всё равно крупный;
- `ScanModal` 132 KB;
- нужно проверить, какие изображения/логотипы попадают в precache;
- `qrcode` одновременно импортируется статически и динамически (`vite` warning): динамический импорт не выносит модуль в отдельный chunk.

Нужно:
- `qrcode` импортировать через один lazy-путь или убрать лишний dynamic import;
- проверить `manualChunks` для Phaser/игры/сканера;
- бюджет initial JS и precache;
- preload только LCP-ресурсов, остальное lazy.

### P2. `index.html`: отключён zoom
```html
<meta name="viewport" content="... maximum-scale=1, minimum-scale=1, user-scalable=no ...">
```
Это ухудшает доступность для слабовидящих и может нарушать WCAG. Нужно разрешить масштабирование или обосновать исключение.

### P2. Обработка IndexedDB/офлайна неполная
Файл: `frontend/src/lib/db.ts`.

- `openDB` без обработки ошибок/quota/private mode;
- `kvGet`/`kvSet` вызываются без fallback во многих местах;
- `clearUserData` не очищает store `seen` (нужно проверить сценарий logout/смены пользователя);
- при ошибке IDB `AppProvider.reload()` может дать unhandled rejection.

Нужно:
- единый безопасный storage layer;
- fallback на память/localStorage при недоступности IDB;
- обработка quota/blocked;
- явная очистка всех пользовательских данных при logout/смене аккаунта.

### P2. Нет глобальной обработки 401/сессии
`RequireSession` проверяет наличие JWT только на старте. Если сессия истекла во время работы:
- `syncCustomer` возвращает `auth`;
- `api`-запросы получают 401;
- приложение не выполняет единый logout/редирект;
- пользователь может видеть ошибки вместо мягкого возврата на онбординг.

Нужно:
- централизованный перехват 401;
- очистка пользовательских данных/токена;
- redirect на onboarding с сохранением корзины/приглашения;
- тест истечения JWT.

### P2. `useActiveOrder` polling без in-flight защиты
Файл: `frontend/src/lib/useActiveOrder.ts`.

`setInterval` каждые 20 секунд вызывает `refresh()` даже если предыдущий запрос ещё не завершён. При зависшем/медленном fetch возможны накопление запросов и гонки state updates.

Нужно:
- `inFlight` ref;
- abort предыдущего запроса;
- backoff при ошибках сети;
- не опрашивать при offline/hidden (частично уже есть).

### P2. UI/UX и доступность
Не проверено/не покрыто:
- focus trap и возврат фокуса в ProductOptions/ScanModal/PaymentMethodSheet/PayConfirmSheet;
- Escape/back button для bottom sheets;
- touch targets и safe-area на iPhone SE/Pro Max;
- контраст и reduced-motion;
- корректность клавиатуры на iOS;
- состояния «пусто/ошибка/офлайн/повтор» на всех экранах;
- понятность текстов оплаты и статусов заказа.

## 4. Приоритеты

### P1 - исправить до дальнейших крупных изменений
1. `timedFetch` + объединение AbortSignal.
2. Единый безопасный storage helper и обработка 401.
3. Error Boundary.
4. Единый API-слой для `preorderApi` с timeout/abort/idempotency.
5. Безопасный `saveCart`/`clearCart`.
6. Разобраться с уязвимыми зависимостями (react-router-dom и workspace deps).

### P2 - следующий цикл
1. E2E/component/a11y/performance тесты.
2. Оптимизация чанков/qrcode/precache.
3. Убрать `user-scalable=no`.
4. Безопасный IndexedDB fallback и очистка данных.
5. In-flight guard для `useActiveOrder`.
6. UI-аудит шторок/фокуса/контраста/safe-area.
7. Проверка PWA-обновления на реальных iOS/Android.

## 5. Ограничения аудита

- Не проводился реальный e2e-прогон на физических устройствах и Safari iOS PWA.
- Не проверялись реальные production-данные пользователей (PII).
- `npm audit` в workspace включает зависимости backend; нужен отдельный разбор direct client deps.
- Не проверялись серверные CSP/security headers и реальные payment-webhooks.
- Не проверялся визуальный дизайн по макетам и полный контраст всех экранов.

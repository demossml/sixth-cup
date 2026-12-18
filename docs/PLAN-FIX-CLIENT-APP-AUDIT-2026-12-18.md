# План исправления находок аудита клиентской части

Дата: 2026-12-18

Основание: `AUDIT-CLIENT-APP-2026-12-18.md` и `PLAN-AUDIT-CLIENT-APP-2026-12-18.md`.

Статус: план исправлений; код пока не менялся.

## 0. Область и исключения

### Входит в работы
- Все P1/P2 находки аудита клиента (`frontend/`).
- Безопасность хранения сессии и обработка 401.
- Единый API-слой, timeout/abort/idempotency.
- Error Boundary и устойчивость UI.
- Безопасная работа с корзиной и IndexedDB.
- PWA: обновление, precache, чанки, офлайн-поведение.
- Зависимости и их уязвимости.
- Тесты: unit, component, e2e, a11y, performance.
- UI/UX: фокус, шторки, safe-area, контраст, reduced-motion, состояния загрузки/ошибок.

### Не входит / сознательно не меняем
- **Не убираем `user-scalable=no` / `maximum-scale=1`**: приложение должно сохранять ощущение нативного standalone-приложения на домашнем экране. Это осознанное исключение из a11y-замечания.
- Вместо отключения zoom усиливаем мобильный standalone-режим:
  - `viewport-fit=cover`;
  - `env(safe-area-inset-*)`;
  - `100dvh` и `visualViewport`;
  - `display-mode: standalone`;
  - аккуратные модалки/шторки и фиксированные панели;
  - без случайного зума от double-tap на интерфейсных элементах.
- Не меняем backend-контракты `/api/devices/*`, `/api/orders/*`, `/api/sync/*` ломающим образом.
- Не переписываем дизайн с нуля и не заменяем стек без необходимости.

## 1. Цели

1. Убрать P1-проблемы, которые могут ломать сессию, корзину, заказ или давать белый экран.
2. Сделать сетевой слой предсказуемым: timeout, отмена, 401, ошибки, idempotency.
3. Сделать хранение данных безопасным и устойчивым в private mode/ограниченном storage.
4. Снизить риск XSS/утечки JWT и PII.
5. Уменьшить вес initial bundle и PWA precache без потери функциональности.
6. Закрыть тестовые пробелы: e2e, component, a11y, performance, PWA-обновление.
7. Сохранить нативный вид PWA на домашнем экране, не включая браузерный zoom.
8. Не сломать существующие сценарии и старые совместимые контракты.

## 2. Приоритеты и пакеты работ

### Пакет A. Безопасный сетевой слой и timeout/abort

**Файлы:**
- `frontend/src/api.ts`
- `frontend/src/lib/preorderApi.ts`
- `frontend/src/lib/useApi.ts`
- `frontend/src/lib/useActiveOrder.ts`
- новый `frontend/src/lib/http.ts` (общий fetch-слой)

**Задачи:**
1. Объединить внешний `AbortSignal` и timeout:
```ts
// концептуально
const timeout = AbortSignal.timeout(8000)
const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout
```
Для старых Safari предусмотреть fallback с ручным `AbortController` и очисткой listeners.
2. Убрать перетирание `init.signal` в `timedFetch`.
3. Централизовать:
- базовый URL;
- `Authorization: Bearer`;
- `X-Contract-Version: 2`;
- JSON parse;
- нормализацию ошибок (`ApiError` со `status`, `code`, `message`);
- таймауты для JSON и для `preorderApi`.
4. Перевести `preorderApi.jsonFetch` на общий слой или на `fetchWithTimeout`.
5. Добавить idempotency:
- `createOrder` / `payPreorder` получают `Idempotency-Key` (uuid/`crypto.randomUUID`);
- повторная отправка после timeout не создаёт новый заказ/платёж;
- ключ живёт до подтверждённого ответа/отмены.
6. `useActiveOrder`:
- `inFlight` ref;
- abort предыдущего запроса;
- backoff при ошибках (20s -> 40s -> 80s, max 2-3 мин);
- не опрашивать в hidden/offline;
- не перетирать последний успешный статус при ошибке.
7. Тесты:
- aborted caller signal отменяет запрос;
- timeout;
- 401/403/429/500;
- двойной вызов create/pay;
- polling не накапливает запросы.

**Критерий готовности:** нет независимых fetch-путей без timeout/abort; e2e сценарий двойного клика не создаёт дубль.

### Пакет B. Безопасное хранилище, JWT и обработка 401

**Файлы:**
- `frontend/src/api.ts`
- `frontend/src/lib/storage.ts` (новый)
- `frontend/src/lib/db.ts`
- `frontend/src/lib/app.tsx`
- `frontend/src/App.tsx`
- `frontend/src/lib/ensureGuest.ts`
- `frontend/src/lib/preorderApi.ts`
- `frontend/src/lib/customer.ts`

**Задачи:**
1. Создать `storage.ts`:
- безопасные `getItem/setItem/removeItem` с try/catch;
- fallback на память при недоступном `localStorage/sessionStorage`;
- единый префикс `sc-`;
- методы для JWT, onboarding, lastSync, orderRef.
2. Заменить прямые `localStorage`/`sessionStorage` в критичных местах.
3. Добавить глобальную обработку 401:
- единый callback/событие `auth:expired`;
- очистка JWT и связанных пользовательских данных;
- редирект на `/onboarding`;
- сохранение корзины/приглашения;
- без бесконечного цикла редиректов.
4. Проверить logout/смену пользователя:
- `clearUserData` очищает `kv`, `receipts`, `seen`;
- `sc-last-sync`, `sc_order_current`, `ts_*`/локальные ключи пользователя;
- не удалять `sc-cart` без явного решения.
5. Оценить безопасность хранения JWT:
- краткосрочно: CSP и аудит XSS-поверхности;
- отдельным решением: httpOnly cookie или короткий access token + refresh;
- не менять схему auth без согласования с backend.
6. Тесты:
- private mode / storage throws;
- истёкший JWT;
- logout;
- смена пользователя;
- редирект без цикла;
- сохранение корзины при 401.

**Критерий готовности:** приложение не падает при недоступном storage; истёкшая сессия ведёт на понятный экран; logout очищает пользовательские данные.

### Пакет C. Error Boundary и устойчивость UI

**Файлы:**
- `frontend/src/components/ErrorBoundary.tsx` (новый)
- `frontend/src/main.tsx`
- `frontend/src/App.tsx`

**Задачи:**
1. Добавить class ErrorBoundary вокруг приложения/роутов.
2. Fallback-экран:
- понятный текст;
- кнопка «Перезагрузить»;
- опционально «На главную»;
- без утечки stack trace пользователю.
3. Логировать `componentStack` через `clientLog` без PII.
4. Проверить ошибки в lazy-чанках (`GamePage`) и route-level fallback.
5. Тесты:
- ошибка рендера не даёт белый экран;
- fallback отображается;
- reload работает.

### Пакет D. Корзина и заказы

**Файлы:**
- `frontend/src/lib/preorderApi.ts`
- `frontend/src/pages/CartPage.tsx`
- `frontend/src/components/order/*`
- `frontend/src/lib/useActiveOrder.ts`

**Задачи:**
1. `saveCart`/`clearCart`:
- try/catch;
- fallback в память;
- уведомление, если корзина не сохранилась;
- не терять текущую корзину при ошибке.
2. Проверить private mode/Safari quota.
3. Защитить создание/оплату:
- disabled/loading state;
- idempotency-key;
- блокировка повторного клика;
- отдельные состояния `pending/unknown/failed`.
4. После timeout платежа не показывать «не оплачено» без проверки:
- запросить статус заказа/платежа;
- показать «проверяем статус…».
5. `useActiveOrder`:
- in-flight guard;
- backoff;
- offline stale state.
6. Тесты:
- двойной клик;
- timeout оплаты;
- reconnect;
- quota storage;
- восстановление активного заказа после reload.

### Пакет E. IndexedDB и офлайн-данные

**Файлы:**
- `frontend/src/lib/db.ts`
- `frontend/src/lib/customer.ts`
- `frontend/src/lib/directory.ts`
- `frontend/src/lib/app.tsx`

**Задачи:**
1. Безопасное открытие IDB:
- обработка `onblocked`, `onerror`, quota;
- fallback на память/localStorage;
- таймаут открытия.
2. Обёрнуть `kvGet/kvSet/putReceipt/allReceipts` в безопасные helper-ы.
3. Исправить очистку:
- `clearUserData` очищает `seen`;
- проверить все ключи пользователя;
- смена пользователя не показывает чужие чеки/карту.
4. Версионирование схемы:
- миграция `oldVersion` без потери данных;
- тест обновления с v1 на текущую версию.
5. Тесты:
- private mode;
- blocked IDB;
- quota;
- clearUserData;
- повторный вход другим пользователем.

### Пакет F. Зависимости и безопасность

**Файлы:**
- `frontend/package.json`
- `frontend/package-lock.json` (root lockfile)
- `backend/package.json` (для workspace-аудита)
- CI workflow

**Задачи:**
1. Разделить `npm audit`:
- direct frontend dependencies;
- backend/workspace dependencies.
2. Обновить `react-router-dom` до исправленной версии:
- проверить changelog/breaking changes;
- если v7 требует миграции - отдельный PR;
- прогнать маршруты, deep links, redirects, вложенные route-элементы.
3. Обновить `zod`/`hono`/`sharp`/`semver` в соответствующих пакетах.
4. Проверить CSP/заголовки безопасности на сервере:
- `script-src`, `connect-src`, `img-src`, `style-src`;
- без поломки PWA/SW/push.
5. Добавить CI:
- `npm audit --omit=dev` с allowlist;
- проверка, что новая high/critical уязвимость не проходит молча.
6. Тесты:
- маршруты/редиректы;
- сборка;
- smoke PWA.

**Критерий готовности:** нет неподтверждённых high/critical в direct client deps; обновления не ломают маршруты/сборку.

### Пакет G. PWA, чанки и производительность

**Файлы:**
- `frontend/vite.config.ts`
- `frontend/src/pages/ProfilePage.tsx`
- `frontend/src/components/Qr.tsx`
- `frontend/src/lib/pwaUpdate.ts`
- `frontend/src/App.tsx`
- `frontend/index.html`

**Задачи:**
1. Убрать `qrcode` двойной импорт:
- оставить один lazy-путь или статический импорт в отдельном чанке;
- убрать предупреждение Vite.
2. Проверить чанки:
- `GamePage` 1.52 MB - lazy (уже), не precache;
- `ScanModal` 132 KB - lazy/по требованию;
- initial index 455 KB - разбить/вынести тяжёлое;
- `manualChunks` для Phaser/игрового/сканера при необходимости.
3. PWA precache:
- проверить 29 entries / 2043 KiB;
- исключить крупные логотипы/изображения, не нужные офлайн;
- runtime caching для uploads/логотипов;
- проверить, что `/version.json` не precached.
4. PWA update:
- проверить `pwaUpdate.ts` на iOS standalone;
- тест: новая версия доступна, баннер появляется, активный заказ блокирует auto-reload;
- проверить `skipWaiting` + `clientsClaim` и guard.
5. Performance budgets:
- initial JS <= 300-350 KB gzip;
- Game chunk не на главной;
- LCP/CLS/INP цели;
- Lighthouse CI.
6. `index.html`:
- **не меняем `user-scalable=no`**;
- сохранить standalone-вид;
- проверить safe-area/100dvh/standalone CSS;
- проверить, что zoom не мешает нативной PWA-оболочке.
7. Тесты:
- bundle size;
- lazy loading;
- offline cold start;
- iOS PWA update;
- precache list.

### Пакет H. UI/UX, шторки и доступность

**Файлы:**
- `frontend/src/components/menu/ProductOptions.tsx`
- `frontend/src/components/ScanModal.tsx`
- `frontend/src/components/order/PaymentMethodSheet.tsx`
- `frontend/src/components/order/PayConfirmSheet.tsx`
- `frontend/src/components/menu/MenuSheet.tsx`
- `frontend/src/components/menu/SheetShell.tsx`
- `frontend/src/styles.css`, `styles/shell.css`
- страницы меню/корзины/оплаты

**Задачи:**
1. Шторки/модалки:
- focus trap;
- Escape;
- возврат фокуса;
- `aria-modal`, `aria-labelledby`;
- блокировка body scroll;
- корректный back button на Android.
2. Мобильный standalone:
- safe-area для nav/bottom sheets;
- `100dvh`;
- visualViewport при клавиатуре;
- touch-targets >= 44px;
- `overscroll-behavior`;
- без случайного выделения/зума на кнопках (не трогая общий viewport).
3. Состояния:
- loading/skeleton/empty/error/offline/retry на всех ключевых экранах;
- понятные тексты ошибок оплаты/заказа/QR;
- disabled/loading на повторных действиях.
4. Доступность без изменения zoom:
- контраст;
- aria-label;
- role;
- reduced-motion;
- screen-reader hints.
5. Визуальные проверки:
- iPhone SE/Pro Max;
- Android 360/412;
- standalone PWA;
- dark OS (color-scheme light зафиксирован).
6. Тесты:
- axe;
- keyboard navigation;
- visual regression ключевых экранов.

### Пакет I. Тестовая инфраструктура

**Задачи:**
1. Component tests (Testing Library) для:
- ProductOptions;
- ScanModal;
- PaymentMethodSheet/PayConfirmSheet;
- CartPage;
- RequireSession/ErrorBoundary.
2. E2E (Playwright) для:
- онбординг -> меню -> товар -> корзина -> заказ -> оплата -> статус;
- 401/истёкшая сессия;
- offline -> reconnect;
- двойной клик оплаты;
- PWA update;
- deep link/back.
3. MSW/моки API для интеграционных тестов (добавить только при необходимости).
4. Accessibility:
- axe-core для ключевых страниц;
- ручная проверка VoiceOver/TalkBack (без zoom-изменений).
5. Performance:
- Lighthouse CI budgets;
- bundle size check;
- cold start на throttled 3G/4G.
6. CI:
- typecheck;
- unit;
- component;
- e2e smoke;
- build;
- audit;
- bundle budget.

## 3. Порядок реализации

### Этап 0. Подготовка
- зафиксировать baseline тестов/сборки/audit;
- создать issue/чеклист по каждому пакету;
- договориться о performance budgets и правилах совместимости.

### Этап 1. P1 безопасность и сеть (A, B, C)
1. `http.ts` + `api.ts` + `preorderApi.ts`.
2. storage helper + 401.
3. Error Boundary.
4. Тесты A/B/C.
5. Деплой на staging, smoke.

### Этап 2. Данные и заказы (D, E)
1. saveCart/clearCart.
2. idempotency и состояния оплаты.
3. IndexedDB fallback и очистка.
4. Тесты D/E.
5. Staging + проверка на iOS Safari/PWA.

### Этап 3. Зависимости (F)
1. Обновить direct frontend dependencies.
2. Отдельно backend deps.
3. CSP/headers.
4. Полный прогон тестов/сборки.

### Этап 4. Производительность и PWA (G)
1. qrcode/chunks/manualChunks.
2. precache/assets.
3. PWA update на iOS/Android.
4. Lighthouse/bundle budgets.

### Этап 5. UI/UX и тесты (H, I)
1. Шторки/focus/safe-area.
2. Состояния ошибок/офлайна.
3. Component/E2E/a11y/performance тесты.
4. Финальный аудит и отчёт.

## 4. Проверки и критерии приёмки

### Обязательные команды
```bash
cd frontend
npm run typecheck
npm test
npm run build
npm run audit:client   # добавить скрипт/CI-шаг
```

### Критерии готовности
- `timedFetch` объединяет внешний signal и timeout, внешняя отмена работает.
- Нет прямых критичных обращений к `localStorage/sessionStorage` без helper.
- Истёкший JWT ведёт на понятный onboarding flow, данные очищаются.
- Есть Error Boundary с рабочим fallback.
- `preorderApi` использует timeout/abort/idempotency.
- `saveCart` не падает в private mode.
- `useActiveOrder` не накапливает запросы.
- IndexedDB/private mode не ломает приложение.
- Нет неподтверждённых high/critical в direct client deps.
- PWA precache/initial bundle в бюджете; Game/Scan не грузят главную.
- Шторки проходят keyboard/focus/axe.
- `user-scalable=no` сохранён осознанно; standalone-вид проверен на iOS/Android.
- Все новые сценарии покрыты тестами.
- Старые сценарии онбординга/меню/корзины/оплаты/PWA не сломаны.

## 5. Риски и меры

1. **Обновление React Router/зависимостей**:
   - риск breaking changes;
   - мера: отдельный PR, полный e2e/маршруты, возможность отката.
2. **Переход на единый fetch-слой**:
   - риск отличий ошибок/заголовков;
   - мера: контрактные тесты, постепенный перевод.
3. **Idempotency для заказов/оплаты**:
   - требует поддержки на backend;
   - мера: сначала клиентский ключ + проверка контракта, затем backend-дедупликация.
4. **IndexedDB fallback**:
   - риск расхождения кэша;
   - мера: версия схемы, тесты миграций, явные source-of-truth правила.
5. **PWA-обновление**:
   - риск reload во время оплаты;
   - мера: blockedReasons/guard, тест на активном заказе.
6. **Zoom exception**:
   - риск a11y-замечаний;
   - мера: зафиксировать как продуктовое решение; компенсировать контраст/размеры/фокус/safe-area.

## 6. Что можно применить из технологий

- `AbortSignal.any` (с fallback для старых Safari) для объединения сигналов.
- Нативный `fetch` + небольшой собственный `http.ts` вместо новой тяжёлой библиотеки.
- React class Error Boundary (без внешней зависимости).
- `idb` уже есть: использовать версионирование и fallback.
- Testing Library + Vitest (уже в workspace).
- Playwright для e2e/PWA/offline.
- `axe-core` для accessibility.
- Lighthouse CI / bundle budget для performance.
- Workbox/vite-plugin-pwa (уже есть) для precache/runtime cache.
- CSS `env(safe-area-inset-*)`, `100dvh`, `display-mode: standalone`, `overscroll-behavior` для нативного PWA-вида без изменения zoom.
- CSP/security headers на backend/static server.

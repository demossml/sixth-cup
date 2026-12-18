# План оставшихся работ по клиентскому приложению

Дата: 2026-12-18

Основание: `AUDIT-CLIENT-APP-2026-12-18.md`, `PLAN-FIX-CLIENT-APP-AUDIT-2026-12-18.md`, уже выполненные коммиты `2794ad8`, `8daa037`, `82a0067`.

Статус: план; код в рамках этого документа не менялся.

## 0. Уже выполнено

- `http.ts`: timeout + внешний `AbortSignal`.
- `api.ts`: убрано перетирание `init.signal`.
- `storage.ts`: безопасный доступ к localStorage/sessionStorage.
- Обработка 401 -> `sc-auth-expired` -> onboarding.
- `ErrorBoundary`.
- Безопасные `saveCart/clearCart`.
- IndexedDB fallback + очистка `seen`.
- `useActiveOrder` in-flight guard.
- `Idempotency-Key` на клиенте для create/pay.
- Убран двойной импорт `qrcode`.
- Новый `http.test.ts`.

## 1. Оставшиеся блоки

### Блок 1. Полная замена прямых storage-вызовов

Файлы:
- `frontend/src/pages/SearchPage.tsx`
- `frontend/src/pages/HistoryPage.tsx`
- `frontend/src/pages/ProfilePage.tsx`
- `frontend/src/pages/CardPage.tsx`
- `frontend/src/pages/CartPage.tsx`
- `frontend/src/pages/MenuPage.tsx`
- `frontend/src/pages/StorePickerPage.tsx`
- `frontend/src/lib/menuConfig.ts`
- `frontend/src/lib/haptics.ts`
- `frontend/src/lib/mapLinks.ts`
- `frontend/src/lib/runnerQueue.ts`
- `frontend/src/lib/pwaUpdate.ts` (sessionStorage)
- `frontend/src/lib/invite.ts` (проверить существующий helper)

Действия:
1. Заменить прямые `localStorage.*` / `sessionStorage.*` на `getStored/setStored/removeStored` или `getJson/setJson`.
2. Для больших списков/очередей (`SearchPage`, `HistoryPage`, `runnerQueue`) добавить fallback в память и лимиты размера.
3. Для `ProfilePage`/`CardPage`/`MenuPage`/`StorePickerPage` убрать небезопасный доступ к `sc_store_id`, `sc-saved`, `sc-favorite-drink`.
4. Для `pwaUpdate.ts` оставить безопасный guard-доступ к `sessionStorage`.
5. Добавить unit-тесты со stub storage, который бросает исключение.
6. Проверить сценарии private mode/запрещённый storage: приложение не падает, ключевые экраны открываются.

Критерий:
- в `frontend/src` нет критичных прямых обращений к storage без helper;
- тесты private mode зелёные.

### Блок 2. Idempotency-Key на backend

Файлы:
- `backend/src/modules/orders/routes.ts`
- `backend/src/modules/orders/service.ts`
- `backend/src/modules/payments/routes.ts` (если оплата там)
- новая миграция `backend/src/db/migrations/149_idempotency_keys.sql`
- `frontend/src/lib/preorderApi.ts` (уже отправляет header)

Действия:
1. Добавить таблицу/хранилище ключей:
```text
idempotency_keys(key, scope, user_id, request_hash, response_json, status, created_at, expires_at)
```
или колонки в существующих таблицах заказов/платежей, если проще и безопаснее.
2. Для `POST /api/orders`:
- читать `Idempotency-Key`;
- если ключ уже обработан этим пользователем - вернуть сохранённый ответ;
- если запрос с тем же ключом, но другим body - `409`;
- ключ привязать к пользователю/карте;
- TTL cleanup.
3. Для `POST /api/orders/:id/pay`:
- тот же механизм;
- повторный вызов возвращает существующий платёж/ссылку, не создаёт второй.
4. Добавить audit/логирование, но без токенов/платёжных данных.
5. Тесты:
- двойной POST с одним ключом -> один заказ;
- разные body с одним ключом -> 409;
- повтор pay -> один платёж;
- разные пользователи с одинаковым ключом изолированы;
- TTL/cleanup.
6. Проверить, что старые клиенты без header работают как раньше.

Критерий:
- двойной клик/retry не создаёт дубль заказа или платежа;
- контракт старых клиентов не сломан.

### Блок 3. Обновление зависимостей и безопасность

Файлы:
- `frontend/package.json`
- root `package-lock.json`
- `backend/package.json`
- `.github/workflows/*`
- server security headers/CSP

Действия:
1. Разделить аудит:
```bash
npm audit --omit=dev --workspace @sixth-cup/frontend
npm audit --omit=dev --workspace @sixth-cup/backend
```
2. Обновить direct frontend:
- `react-router-dom` до исправленной версии;
- проверить breaking changes (особенно если переход на v7);
- прогнать все маршруты, deep links, Navigate/redirect, lazy routes.
3. Обновить backend/workspace:
- `hono`, `zod`, `sharp`, `semver` - по отдельности;
- после каждого обновления backend typecheck/tests/build.
4. CSP/security headers:
- проверить текущие заголовки на проде;
- добавить/уточнить `Content-Security-Policy`, `Referrer-Policy`, `X-Content-Type-Options`, `Permissions-Policy`;
- не сломать service worker, push, inline styles/шрифты, `/api`.
5. CI:
- шаг `npm audit` с allowlist;
- запрет новых high/critical без явного исключения;
- фиксация причины каждого исключения.

Критерий:
- direct frontend deps без неподтверждённых high/critical;
- CSP проверен на реальном PWA;
- CI ловит новые уязвимости.

### Блок 4. PWA, чанки и производительность

Файлы:
- `frontend/vite.config.ts`
- `frontend/index.html`
- `frontend/src/App.tsx`
- `frontend/src/pages/GamePage.tsx`
- `frontend/src/components/ScanModal.tsx`
- `frontend/src/components/Qr.tsx`

Действия:
1. Зафиксировать текущие метрики:
- initial JS 457 KB / gzip 146 KB;
- GamePage 1.52 MB / gzip 357 KB (lazy);
- ScanModal 132 KB;
- PWA precache 29 entries / ~2 MB.
2. Проверить содержимое precache:
- какие картинки/логотипы попали;
- исключить крупные необязательные ассеты;
- оставить runtime cache для uploads/логотипов.
3. Оптимизировать чанки:
- проверить `manualChunks` для Phaser/игры/сканера;
- убедиться, что GamePage не грузится на главной;
- проверить, что `qrcode` не дублируется;
- при необходимости вынести тяжёлые зависимости.
4. Бюджеты:
- initial JS <= 350 KB gzip;
- precache <= 1.5 MB (если возможно);
- LCP/CLS/INP цели;
- проверка на throttled 3G/4G.
5. PWA update:
- тест на iOS Safari standalone и Android Chrome;
- баннер обновления;
- блокировка auto-reload при активной корзине/заказе;
- `version.json` не в precache;
- `skipWaiting/clientsClaim` без потери данных.
6. `index.html`:
- `user-scalable=no` не менять (продуктовое решение);
- проверить safe-area/standalone CSS.

Критерий:
- главная не тянет Game/Phaser;
- initial/precache в бюджете;
- обновление PWA проверено на реальных устройствах.

### Блок 5. UI/UX: шторки, фокус, safe-area

Файлы:
- `frontend/src/components/menu/ProductOptions.tsx`
- `frontend/src/components/menu/MenuSheet.tsx`
- `frontend/src/components/menu/SheetShell.tsx`
- `frontend/src/components/ScanModal.tsx`
- `frontend/src/components/order/PaymentMethodSheet.tsx`
- `frontend/src/components/order/PayConfirmSheet.tsx`
- `frontend/src/styles.css`, `frontend/src/styles/shell.css`

Действия:
1. SheetShell/модалки:
- focus trap;
- Escape;
- возврат фокуса на триггер;
- `aria-modal`, `aria-labelledby`, `role="dialog"`;
- блокировка background scroll;
- корректный back button на Android;
- закрытие по overlay без потери введённых данных (где нужно).
2. Мобильный standalone:
- `env(safe-area-inset-*)`;
- `100dvh`/`visualViewport` при клавиатуре;
- touch targets >= 44px;
- `overscroll-behavior`;
- без случайного зума на кнопках (viewport не менять).
3. Состояния:
- loading/skeleton/empty/error/offline/retry на ключевых экранах;
- понятные ошибки оплаты/заказа/QR;
- disabled/loading на повторных действиях.
4. Доступность без изменения zoom:
- контраст;
- aria-label;
- reduced-motion;
- screen reader hints.
5. Визуальная проверка:
- iPhone SE/Pro Max;
- Android 360/412;
- standalone PWA;
- светлая тема ОС.

Критерий:
- шторки проходят keyboard/axe;
- нет обрезаний safe-area;
- повторные действия защищены.

### Блок 6. Тестовая инфраструктура

Действия:
1. Component tests (Testing Library):
- ProductOptions;
- ScanModal;
- PaymentMethodSheet/PayConfirmSheet;
- CartPage;
- RequireSession/ErrorBoundary.
2. E2E (Playwright):
- онбординг -> меню -> товар -> корзина -> заказ -> оплата -> статус;
- 401/истёкшая сессия;
- offline -> reconnect;
- двойной клик create/pay;
- PWA update;
- deep link/back.
3. Accessibility:
- axe-core для ключевых страниц;
- ручная проверка VoiceOver/TalkBack (без zoom).
4. Performance:
- Lighthouse CI бюджеты;
- bundle size check;
- cold start на throttled 3G/4G.
5. CI:
- typecheck;
- unit;
- component;
- e2e smoke;
- build;
- audit;
- bundle budget.

Критерий:
- критические сценарии покрыты e2e/component;
- есть автоматические a11y и performance гейты.

## 2. Порядок выполнения

```text
1. Storage sweep (Блок 1)
2. Backend Idempotency-Key (Блок 2)
3. Dependencies/CSP/CI audit (Блок 3)
4. PWA/perf/chunks (Блок 4)
5. UI/UX sheet/safe-area (Блок 5)
6. Tests: component/e2e/a11y/perf (Блок 6)
7. Финальный прогон + деплой + проверка на устройствах
```

## 3. Проверки перед завершением

```bash
cd frontend
npm run typecheck
npm test
npm run build
npm audit --omit=dev

cd ../backend
npm run typecheck
npm test
npm run build
npm audit --omit=dev
```

Плюс:
- e2e smoke;
- Lighthouse CI;
- axe;
- ручной smoke на iOS/Android PWA;
- проверка `/health` и основных API после деплоя.

## 4. Критерии готовности

- Нет критичных прямых storage-вызовов без безопасного helper.
- Idempotency работает на backend для заказов и оплаты.
- Зависимости с high/critical закрыты или явно allowlisted в CI.
- PWA/initial bundle в бюджете.
- Шторки/фокус/safe-area/состояния ошибок исправлены.
- Есть component/e2e/a11y/performance тесты.
- `user-scalable=no` сохранён осознанно.
- Старые сценарии онбординга/меню/корзины/оплаты/PWA не сломаны.

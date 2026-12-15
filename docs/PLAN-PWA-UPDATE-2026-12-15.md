# Аудит и план: автообновление PWA на iPhone / Android

Дата: 2026-12-15  
Основание: `frontend/vite.config.ts`, `frontend/src/main.tsx`, `frontend/public/push-sw.js`, `backend/src/lib/staticCache.ts`, `docs/PWA-CACHE-AUTOUPDATE.md`, `DEPLOYMENT.md`; публичные заголовки production проверены через `curl`.

---

## 1. Короткий вывод

**Механизмы автообновления уже есть, но они реализованы не полностью и не покрывают главный сценарий iOS Home Screen PWA.**

Сейчас есть:
- `vite-plugin-pwa` с `registerType: 'autoUpdate'`;
- `skipWaiting: true`, `clientsClaim: true`, `cleanupOutdatedCaches: true`;
- `registerSW({ immediate: true })` в `frontend/src/main.tsx`;
- проверка `registration.update()` раз в 30 минут, при `online` и при `visibilitychange` (когда вкладка снова видима);
- серверные заголовки: `/sw.js` и `/` - `no-cache`, `/assets/*` - `immutable`, `/manifest.webmanifest` - `max-age=3600`; на production это подтверждено `curl`.

Чего не хватает для стабильного обновления установленного на iPhone приложения:
1. `registration.update()` **не вызывается сразу при старте** приложения. На iOS установленная PWA часто возобновляется из фона, а не делает новую навигацию. Если событие `visibilitychange` не пришло или таймер был заморожен iOS, приложение может неделями не проверять новый `sw.js`.
2. Нет триггеров `pageshow`, `focus`, повторного `pageshow` при возврате из фона; нет единого менеджера проверки с защитой от параллельных запросов и частых вызовов.
3. При `autoUpdate` старый JS/HTML может работать уже с новым service worker: `skipWaiting` активирует новый воркер, `cleanupOutdatedCaches` удаляет старые precache-файлы, а страница всё ещё исполняет старый бандл. Аварийный reload зависит от события Workbox `activated`; на iOS нет второго канала/страховки в виде `controllerchange` + версии сборки.
4. Нет пользовательского сценария обновления: нельзя увидеть «доступна новая версия», нажать «Обновить», проверить обновление вручную. В standalone на iOS нет кнопки браузера «Обновить».
5. `__APP_BUILD__` - только дата `YYYY-MM-DD`. Несколько деплоев в один день неразличимы; по экрану «О приложении» нельзя понять, старая ли у гостя сборка.
6. Нет `onRegisterError`/логирования ошибок регистрации и проверки обновлений, нет тестов на update-flow.
7. Нет страховочной проверки `version.json` / build id: если SW-обновление не сработало, приложение не узнает, что сервер уже отдаёт другой билд.

---

## 2. Что именно работает сейчас

| Компонент | Факт | Оценка |
|---|---|---|
| `frontend/vite.config.ts` | `registerType: 'autoUpdate'`, `skipWaiting: true`, `clientsClaim: true`, `cleanupOutdatedCaches: true` | База есть |
| `dist/sw.js` | содержит `self.skipWaiting()`, `clientsClaim()`, precache с ревизиями | ОК |
| Клиент `virtual:pwa-register` | в `autoUpdate` слушает Workbox `activated` и вызывает `window.location.reload()` при `isUpdate/isExternal` | Работает не на всех сценариях iOS |
| `frontend/src/main.tsx` | `registerSW({ immediate: true })`; в `onRegisteredSW` - интервал 30 мин, `online`, `visibilitychange` | Нет стартовой проверки, `pageshow`, `focus`, ошибок |
| `frontend/src/pages/AboutPage.tsx` | показывает версию и `__APP_BUILD__` (дата) | Нет build id и кнопки проверки |
| `backend/src/lib/staticCache.ts` | `/sw.js`, `/push-sw.js`, `workbox-*.js`, HTML - `no-cache`; assets - immutable | Production проверен, ОК |
| `frontend/public/push-sw.js` | push/notification handlers | Обновление не инициирует |
| `docs/PWA-CACHE-AUTOUPDATE.md` §4 | уже зафиксировано ограничение: «уже открытая вкладка сама не перерисуется мгновенно» | Подтверждает проблему |

Проверка production 2026-12-15:
```
/sw.js               cache-control: no-cache
/                    cache-control: no-cache
/manifest.webmanifest cache-control: public, max-age=3600
/assets/index-*.js   cache-control: public, max-age=31536000, immutable
```

---

## 3. Особенности iOS Home Screen PWA

По актуальному руководству по iOS web apps и lifecycle:

- Home Screen web app запускается по `start_url` при холодном старте; если приложение было в фоне, iOS **возобновляет** его, а не делает новую навигацию.
- В фоне таймеры, анимации и сетевые запросы замораживаются; нельзя рассчитывать на `setInterval(30 минут)` как на основной механизм.
- Установленный PWA может быть убит системой; `beforeunload`/`unload` не гарантируются.
- Service worker на iOS работает, пока страница в foreground, либо во время push-события. Проверка `registration.update()` должна запускаться при открытии/возврате приложения.
- В standalone нет кнопки «Обновить» браузера; нужен собственный понятный путь обновления/перезагрузки.
- Изменения manifest (имя, иконка, `start_url`) на iOS не применяются к уже установленному приложению автоматически - помогает только переустановка. Это **не** механизм обновления JS-кода, но важно для релизов иконок/названия.
- Хранилище Home Screen PWA изолировано от Safari: обновление/настройки нужно проверять именно в установленном приложении, а не во вкладке Safari.

Практический вывод: для iPhone нужен **явный foreground-триггер** проверки + **страховка по версии сборки** + управляемая перезагрузка/баннер, а не только `visibilitychange` + `setInterval`.

---

## 4. Что говорят лучшие практики

### 4.1 Жизненный цикл service worker
- Браузер проверяет `sw.js` при навигации, функциональных событиях (`push`/`sync`), если с последней проверки прошло >24 часов, и при `registration.update()`.
- `updateViaCache` по умолчанию `imports`: основной `sw.js` всегда ревалидируется с сервером, а импортируемые скрипты могут браться из HTTP-кэша. Поэтому `sw.js`, `push-sw.js` и stable-URL imports должны отдаваться с `no-cache`; hashed assets - `immutable`.
- `skipWaiting()` меняет контроль над открытой страницей, но не перезагружает саму страницу. Он создаёт **version skew**: старый HTML/JS общается с новым worker; `cleanupOutdatedCaches` может удалить старые чанки.
- `controllerchange` - правильная точка для перезагрузки, но только с guard:
  - не перезагружать первую установку (если не было controller на старте);
  - не перезагружать дважды;
  - хранить метку в `sessionStorage` на случай цикла;
  - не перезагружать пользователя посреди формы/оплаты.

### 4.2 Паттерны обновления

| Паттерн | Когда применять | Риск |
|---|---|---|
| Default wait | Контентные сайты | Пользователь может долго оставаться на старой версии |
| `skipWaiting()` сразу | Kiosk, dashboard без пользовательского ввода | Version skew, потеря состояния |
| Prompt user («Обновить») | Приложения с формами, заказами, оплатой | Нужен UI и обработка SKIP_WAITING |
| `skipWaiting()` + auto-reload | Автоматические экраны/киоски | Reload может прервать ввод; нужен reload guard |
| Activate on next navigation | Простые SPA без критичного состояния | Не работает для установленной PWA без навигаций |

Официальный Vite PWA guide:
- `registerType: 'prompt'` - рекомендуемый default для приложений с пользовательским вводом;
- `autoUpdate` сам включает `skipWaiting`/`clientsClaim` только при `injectRegister: auto|null`;
- переезд уже установленной базы с `autoUpdate` на `prompt` сложен: старый воркер продолжает вызывать `skipWaiting()` и старые вкладки не имеют prompt UI. Это надо учитывать до миграции.

### 4.3 Проверка обновлений для долгоживущих SPA
Рекомендуемый цикл:
- проверять сразу после первой отрисовки (не блокируя рендер);
- по `visibilitychange` (`visible`), `pageshow`, `focus`, `online` и по таймеру (например, 15-30 минут, пока документ видим);
- не проверять, если офлайн, уже идёт установка (`registration.installing`) или недавно была проверка;
- перед `registration.update()` можно сделать `fetch(swUrl, { cache: 'no-store' })`, чтобы ошибка сервера не выглядела как неудачное обновление;
- логировать ошибки (без спама в UI);
- не делать `registration.update()` на каждый чих: это лишний conditional request.

### 4.4 Почему нельзя просто добавить `location.reload()` в `controllerchange`
- первая установка с `clientsClaim()` тоже вызывает `controllerchange`;
- DevTools «Update on reload» может провоцировать бесконечный цикл;
- два слушателя (наш + Workbox autoUpdate) дадут двойную перезагрузку;
- несколько вкладок могут одновременно принять обновление.

Нужен единый центр управления обновлением и guard по `sessionStorage`/in-memory.

---

## 5. Рекомендуемая стратегия для 6.7 Coffee

### Решение
**Оставить auto-update для установленной базы, но заменить «слепой» autoUpdate-клиент на управляемый update manager с foreground-проверками, версией сборки, guard от циклов и безопасным обновлением в критичных экранах.**

Причина: у уже установленных iPhone-приложений активен старый service worker с `skipWaiting: true`. Переключение сразу на `registerType: 'prompt'` оставит таких пользователей без prompt UI и может «подвесить» ожидающий воркер. Поэтому переход на prompt, если он когда-то понадобится, требует отдельного двухэтапного плана; сейчас безопаснее сохранить автоактивацию, но сделать её предсказуемой и безопасной.

### 5.1. Единый `PwaUpdateManager` (`frontend/src/lib/pwaUpdate.ts`)

Ответственность:
- регистрация `/sw.js` один раз;
- стартовая проверка `registration.update()` сразу после первого рендера/`requestIdleCallback`;
- проверки: `visibilitychange` (visible), `pageshow`, `focus`, `online`, таймер 15 или 30 минут только при видимом документе;
- `minGapMs` 30-60 секунд, `inFlight`, пропуск при офлайне и при `registration.installing`;
- `fetch('/sw.js', { cache: 'no-store', headers: { 'cache-control': 'no-cache' } })` перед `registration.update()` как health-probe;
- отслеживание `updatefound`, `installing.statechange`, `registration.waiting`, `controllerchange`;
- состояние: `idle | checking | available | applying | error`, `lastCheckedAt`, `waitingBuildId`;
- `hadControllerAtLoad`; `reloadOnce()` с `sessionStorage['sc-pwa-reload-at']` guard (окно 10-60 секунд);
- если `hadControllerAtLoad === false` - это первая установка, не перезагружать;
- если открыт критичный экран (см. 5.4) - не перезагружать принудительно, показать баннер «Доступно обновление»;
- иначе после активации нового SW перезагрузить один раз.

Технически:
- `frontend/vite.config.ts`: `injectRegister: false` и явные `workbox.skipWaiting: true`, `clientsClaim: true`, `cleanupOutdatedCaches: true` (сохраняем совместимость с установленной базой); либо оставить `registerType: 'autoUpdate'` и проверить, что virtual module не дублирует слушатели. Предпочтительно **убрать `registerSW` из `main.tsx` и регистрировать SW самим менеджером**, иначе Workbox autoUpdate и наш менеджер будут делать два reload.
- **Перед изменением** проверить в собранном `dist/sw.js`, что `SKIP_WAITING`/`skipWaiting` и precache остаются корректными; добавить тест сборки, что в `sw.js` есть `skipWaiting`/`clientsClaim` и нет дублирования message listener.
- Если `vite-plugin-pwa` не позволяет одновременно `injectRegister:false` и autoUpdate-флаги без сюрпризов - оставить virtual `registerSW`, но использовать `onNeedReload` только после обновления `vite-plugin-pwa` до версии, где он есть; без обновления не добавлять второй reload-слушатель. Это отдельная проверка в реализации.

### 5.2. Уникальная версия сборки
Сейчас `__APP_BUILD__` - дата. Заменить/дополнить:
- `package.json` version + build metadata:
  - `__APP_BUILD_ID__`: git short SHA + UTC timestamp или `VERSION` из CI;
  - `public/version.json` или ответ `GET /version.json`: `{ version, buildId, builtAt }`;
  - `staticCache.ts`: `/version.json` - `no-cache`;
- `PwaUpdateManager` при foreground-проверке запрашивает `/version.json` с `cache: 'no-store'` (не блокируя UI) и сравнивает `buildId` с `__APP_BUILD_ID__`;
- если версии разные:
  - сначала пытаться получить/активировать SW (`registration.update()`);
  - если SW обновление не сработало/недоступно - показать баннер «Доступна новая версия» и перезагрузить после подтверждения/на безопасном экране;
  - не перезагружать, если `navigator.onLine === false`.
- AboutPage показывает `buildId` (короткий SHA/дата) и кнопку «Проверить обновления» с состоянием `Проверяем… / Версия актуальна / Доступно обновление / Ошибка`.

### 5.3. Что считать «критичным экраном»
Не применять авто-reload, если:
- открыт `CartPage` с активной формой/отправкой заказа;
- `PaymentMethodSheet`/`PayConfirmSheet`/онлайн-оплата;
- `OrderQrScreen` с активным заказом/QR;
- `activeOrder != null` (заказ в процессе);
- открыт sheet/модалка с незавершённым вводом (по возможности).
В этих состояниях только показывать неблокирующий баннер; после завершения заказа/закрытия sheet применить обновление или предложить «Обновить сейчас».
Состояние корзины/заказа уже хранится в IndexedDB/локально; перед reload всё равно вызывать сохранение `pagehide`/`visibilitychange` при необходимости.

### 5.4. UI обновления
Компонент `PwaUpdateBanner` в `frontend/src/components/PwaUpdateBanner.tsx`:
- mounted один раз в `Layout` (и/или на уровне `App` для onboarding-экрана);
- текст: «Доступна новая версия приложения»;
- кнопки: «Обновить» (вызывает `applyUpdate` / reload) и «Позже» (скрыть на сессию; не отменять ожидающий SW навсегда);
- для установленной iOS PWA это единственная понятная кнопка обновления;
- в About/More: «Проверить обновления» + build id + последняя проверка;
- accessibility: `role="status"`, `aria-live="polite"`, safe-area, не перекрывает `nav-pill` и checkout-кнопки.

### 5.5. Push-событие
`push-sw.js` при push может вызвать `self.registration.update().catch(() => {})` (не блокируя показ уведомления), чтобы push wake-up на iOS также инициировал проверку нового SW. Страница всё равно применит обновление при следующем foreground/resume; это дополнительный, не основной механизм.

---

## 6. Что менять по файлам

| Файл | Изменение |
|---|---|
| `frontend/vite.config.ts` | `define` с `__APP_BUILD_ID__`; `injectRegister:false` + явные workbox flags (после проверки сборочного SW); генерация `version.json`/buildId; оставить no-cache headers на backend |
| `frontend/src/main.tsx` | убрать слепой `registerSW` или заменить на `initPwaUpdate()`; вызывать после рендера/`requestIdleCallback`, не блокировать первый экран |
| `frontend/src/lib/pwaUpdate.ts` | новый manager: register, checks, lifecycle listeners, controllerchange/updatefound, reload guard, version compare, state |
| `frontend/src/components/PwaUpdateBanner.tsx` | новый баннер «Доступна новая версия» |
| `frontend/src/pages/AboutPage.tsx` | build id + ручная проверка обновлений + статус |
| `frontend/src/App.tsx` / `Layout` | смонтировать баннер один раз; передать признак критичного экрана |
| `frontend/src/lib/useActiveOrder.ts`, `CartPage`, `PaymentMethodSheet` | exposed `isUpdateUnsafe`/safe-to-reload signal (или общий `updateGuard`) |
| `frontend/public/push-sw.js` | опционально `self.registration.update()` при push |
| `backend/src/lib/staticCache.ts` | `/version.json` - `no-cache`; тест |
| `backend/src/__tests__/static-cache.test.ts` | тест `/version.json`, sw/imports |
| `docs/PWA-CACHE-AUTOUPDATE.md` / `DEPLOYMENT.md` | обновить раздел про auto-update, iOS lifecycle, `version.json`, ручную проверку |

---

## 7. Порядок реализации

### Этап P0 - быстрый и обязательный фикс
1. В `main.tsx`/новом менеджере **немедленно после `onRegisteredSW`** вызвать `registration.update()` (после первого рендера, не блокируя UI).
2. Добавить слушатели `pageshow`, `focus`, `online`, `visibilitychange` (visible), таймер 15-30 минут; debounce/minGap/inFlight; не проверять офлайн/при `registration.installing`.
3. Добавить `onRegisterError` и логирование `[pwa]`, не ронять приложение.
4. Ввести `__APP_BUILD_ID__` и `/version.json` + отображение в AboutPage + кнопку «Проверить обновления».
5. Проверить production заголовки ещё раз; держать `/sw.js`, `/push-sw.js`, `/workbox-*.js`, `/`, `/index.html`, `/version.json` no-cache.
6. Добавить reload guard на `controllerchange`/`activated` (не перезагружать первую установку; один раз; `sessionStorage` guard).
7. Ручной тест на iPhone Home Screen PWA: изменить buildId, свернуть/развернуть приложение, убить/открыть заново, проверить, что баннер/обновление появляется.

### Этап P1 - управляемый и безопасный update-flow
8. Вынести `PwaUpdateManager` из `main.tsx`; убрать двойной reload (virtual autoUpdate + собственный controllerchange не должны сосуществовать).
9. Добавить `PwaUpdateBanner`, `isUpdateUnsafe` для корзины/оплаты/активного заказа; не перезагружать посреди оплаты.
10. Добавить `updateState` (idle/checking/available/applying/error), `lastCheckedAt`, показ в About/More; кнопка «Обновить» -> `reloadOnce`.
11. Добавить тесты pure-логики: `shouldCheck` (visible/online/installing/minGap), `reloadGuard`, `buildIdChanged`, `isCriticalScreen`.
12. Проверить работу на Android Chrome (DevTools Application → SW), Safari iOS Home Screen (Web Inspector), offline, медленная сеть, две вкладки.

### Этап P2 - расширение/наблюдаемость
13. Push-триггер `registration.update()` и, при необходимости, уведомление/баннер на следующем открытии.
14. Аналитика/логи: `pwa_update_available`, `pwa_update_applied`, `pwa_update_failed`, `pwa_update_reload_guarded`.
15. Оценить переход на `prompt` для будущих установок; **не переключать существующую базу слепо** из-за старого `skipWaiting` на iOS; при необходимости сделать отдельную миграционную схему (bridge release + проверка waiting/BRIDGE-message).
16. Kill-switch/rollback документация: как откатить плохой SW (selfDestroying/удаление регистрации) и как проверить в iOS Web Inspector.

---

## 8. Тесты и критерии приёмки

### Обязательные сценарии
- [ ] Холодный запуск установленной iPhone PWA после деплоя -> приложение видит новый build/SW и предлагает/применяет обновление; один reload, без цикла.
- [ ] PWA в фоне -> возврат -> `visibilitychange`/`focus`/`pageshow` инициируют проверку; обновление применяется.
- [ ] PWA убито iOS -> повторный запуск -> проверка идёт; старая версия не остаётся навсегда.
- [ ] Долгий foreground >15 минут -> плановая проверка, но не чаще minGap и без зависаний UI.
- [ ] Offline/ошибка сети -> приложение работает, проверка тихо повторяется позже.
- [ ] Активный заказ/оплата -> reload не происходит; показывается баннер; после завершения можно обновить.
- [ ] Две вкладки/окна -> нет двойного reload, нет reload loop; вторая вкладка получает баннер.
- [ ] Первая установка -> `controllerchange` от `clientsClaim` не вызывает reload.
- [ ] AboutPage показывает актуальный build id; ручная проверка показывает состояние и не ломает приложение.
- [ ] Production `curl`:
  - `/sw.js` - `no-cache`;
  - `/` и `/index.html` - `no-cache`;
  - `/version.json` - `no-cache`;
  - `/assets/*` - `immutable`;
  - `/manifest.webmanifest` - `max-age=3600`.
- [ ] Автотесты `frontend`: `typecheck`, `vitest`, `build`; backend `static-cache.test.ts` зелёный.

### Наблюдаемость
Логи с префиксом `[pwa]`:
- `check_start`, `check_result{changed|unchanged|error}`, `update_available`, `apply_update`, `reload_guarded`, `version_mismatch`.
Не логировать токены/персональные данные.

---

## 9. Риски и как их закрыть

| Риск | Мера |
|---|---|
| Reload во время оплаты/заказа | `isUpdateUnsafe` + баннер, не reload; обновление после завершения/на следующем запуске |
| Reload loop | `hadControllerAtLoad`, `reloading`, `sessionStorage`-guard, не слушать первую установку |
| Старый SW ждёт из-за перехода на prompt | Не переключать существующую базу на prompt без bridge-плана; сохранить autoUpdate-совместимость |
| Version skew после skipWaiting | Оставить старые hashed assets на сервере (immutable) и/или обрабатывать `ChunkLoadError`/stale chunk; не удалять старые cache слишком агрессивно без проверки |
| Сервер/CDN кэширует sw.js | `no-cache` в backend + проверка `curl` после каждого инфраструктурного изменения; `updateViaCache` проверить отдельно |
| iOS не получил manifest-обновление | Документировать: имя/иконка/start_url требуют переустановки; для JS/HTML обновление работает независимо |
| Отсутствие видимого обновления | `PwaUpdateBanner` + ручная кнопка в About/More + build id |
| Ошибка SW ломает регистрацию | `onRegisterError`, не блокировать UI, логировать; оставить старое приложение работоспособным |

---

## 10. Источники

- web.dev, «Updating a PWA» — https://web.dev/learn/pwa/update
- web.dev, «The service worker lifecycle» — https://web.dev/articles/service-worker-lifecycle
- ProgressiveWebApps.com, «Updating Service Workers: Algorithm and Patterns» — https://progressivewebapps.com/service-workers/updating
- ProgressiveWebApps.com, «vite-plugin-pwa: The Complete Guide» — https://progressivewebapps.com/tooling/vite-pwa
- ProgressiveWebApps.com, «PWAs on iOS & iPadOS: Home Screen Web Apps Guide» — https://progressivewebapps.com/platforms/ios-safari
- MDN, `ServiceWorkerRegistration.updateViaCache` — https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerRegistration/updateViaCache
- Внутренние: `docs/PWA-CACHE-AUTOUPDATE.md`, `DEPLOYMENT.md`, `backend/src/lib/staticCache.ts`, `frontend/vite.config.ts`, `frontend/src/main.tsx`.

# PWA: кэш по умолчанию + автообновление после деплоя

**Задача:** после выкладки нового билда гость получает новый интерфейс **сам**, без «очистить кэш»;
при этом повторные заходы не перекачивают те же ассеты и картинки.

---

## 1. Что было (проверено на проде и в коде)

| Что | Состояние до |
|---|---|
| `/index.html`, SPA-маршруты | `no-cache` ✅ |
| `/assets/*` с хэшем | `public, max-age=31536000, immutable` ✅ |
| **`/sw.js`, `/workbox-*.js`, `/push-sw.js`** | **`public, max-age=86400`** ❌ — браузер мог сутки не замечать новый service worker, отсюда «после деплоя нужно чистить кэш» |
| `/uploads/*` | `public, max-age=86400`, без `immutable` ❌ — хотя имя файла уникально |
| `manifest.webmanifest` | сутки (не критично, но иконки менялись бы с задержкой) |
| `vite.config.ts` | `registerType: 'autoUpdate'`, `cleanupOutdatedCaches: true`; **не было** явных `skipWaiting`/`clientsClaim` и **никакого** `runtimeCaching` |
| Регистрация SW | `registerSW({ immediate: true })` без проверки обновлений на «возврате» в приложение |
| Данные меню | уже cache-first: `loadDirectory()` → UI, затем `sync()`/`refreshDirectory()` в фоне, перерисовка только при смене `generatedAt` ✅ |

Заголовки ставит **сам backend** (`app.ts` раздаёт `dist`), Caddy только проксирует — значит
исправление живёт в Node, без правки инфраструктуры.

---

## 2. Что сделали

### 2.1 Заголовки — единое правило (`backend/src/lib/staticCache.ts`)

Вынесено в чистый модуль, чтобы правило было одно на PWA, админку и бариста, и чтобы его можно было тестировать:

| Путь | `Cache-Control` |
|---|---|
| `sw.js`, `push-sw.js`, `workbox-*.js` | `no-cache` |
| `*.html` (оболочка) | `no-cache` |
| `assets/*`, любой файл с хэшем в имени | `public, max-age=31536000, immutable` |
| `manifest.webmanifest` | `public, max-age=3600` |
| остальное в корне (`icon-192.png` и т.п.) | `public, max-age=86400` |
| `/uploads/<время>-<random>-<hash>.<ext>` | `public, max-age=31536000, immutable` |
| `/uploads/<без хэша>` (старые файлы) | `public, max-age=86400` |

Функции: `cacheControlForFile(rel)`, `cacheControlForUpload(file)`, `isServiceWorkerFile`, `isHashedAsset`.
Использованы в `app.ts` — и в раздаче `dist`, и в обработчике `/uploads/:file` (включая Range-ответы).

### 2.2 Service worker (`frontend/vite.config.ts`)

```ts
registerType: 'autoUpdate',
workbox: {
  skipWaiting: true,          // новый воркер активируется сразу
  clientsClaim: true,         // и сразу забирает открытые вкладки
  cleanupOutdatedCaches: true,
  runtimeCaching: [{
    urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/uploads/'),
    handler: 'CacheFirst',
    options: { cacheName: 'uploads-v1', expiration: { maxEntries: 500, maxAgeSeconds: 30 дней } },
  }],
}
```

Проверено в собранном `dist/sw.js`: присутствуют `skipWaiting()`, `clientsClaim()`, `CacheFirst`, `uploads-v1`.

**`/api/*` в service worker не кэшируется вообще** (в `sw.js` нет ни одного `api/`): каталог меню живёт
в IndexedDB приложения (`directory:v2:<storeId>`), заказы/оплата — только сеть. Два кэша не разъедутся.

### 2.3 Регистрация (`frontend/src/main.tsx`)

Кнопки «обновить» нет и не появляется: `autoUpdate` сам активирует новый воркер и перезагружает страницу.
Добавлена только **проверка обновлений**, когда вкладка живёт долго:

- `registration.update()` при возврате в приложение (`visibilitychange`), при `online` и раз в 30 минут;
- ошибки (офлайн) молча игнорируются — следующая попытка позже.

Это важно для установленной PWA: обычная проверка бывает только при навигации, а установленное
приложение может неделями не «навигироваться».

### 2.4 Данные меню — не менялись

Требование «сначала кэш, сеть в фоне» уже выполнено в `lib/app.tsx` + `lib/directory.ts`:
`reload()` (из кэша) → `sync()` (сеть) → перерисовка только если `generatedAt` изменился.
Ключ `directory:v2:<storeId>` не трогали.

### 2.5 Картинки

Имя загрузки генерируется как `${Date.now()}-${randomBytes(8).hex}-…` (`backend/src/modules/upload/routes.ts:94`),
то есть **новое фото = новый URL**, а старое имя навсегда указывает на то же содержимое. Поэтому
`/uploads/*` можно кэшировать как immutable. Query-bust (`?t=Date.now()`) не вводили — он бы убил кэш.

---

## 3. Как проверить вручную

1. Открыть `app.67coffee.ru` → DevTools → **Application → Service Workers**: статус `activated and is running`,
   Cache Storage: `precache`, `workbox-precache-…`, `uploads-v1`.
2. Задеплоить любую правку фронта. Не закрывая вкладку, вернуться в неё (или подождать до 30 минут) →
   в Application появится «waiting → activated», страница перезагрузится сама.
3. Холодный заход после деплоя: Network → `sw.js` идёт из сети (`200`, `Cache-Control: no-cache`),
   `assets/index-<новый хэш>.js` грузится один раз, при повторном заходе — `from ServiceWorker`/disk cache.
4. Картинка меню: первый заход — из сети, повторный — `from ServiceWorker` (кэш `uploads-v1`).
5. Заменить фото товара в админке → в приложении новый URL, один сетевой запрос, дальше кэш.
6. Регресс: меню по точке (`storeId`) фильтруется как раньше, офлайн-витрина открывается, онлайн-оплата
   (`/api/orders/:id/pay`) уходит в сеть и не кэшируется.

Заголовки на проде:

```bash
curl -sI https://app.67coffee.ru/sw.js | grep -i cache-control   # no-cache
curl -sI https://app.67coffee.ru/ | grep -i cache-control        # no-cache
curl -sI https://app.67coffee.ru/assets/index-<hash>.js | grep -i cache-control  # immutable
```

---

## 4. Ограничения (честно)

- **Уже открытая вкладка сама не перерисуется мгновенно**: новый воркер активируется сразу (skipWaiting),
  но перезагрузку делает клиент `autoUpdate`; если вкладка висит на форме, обновление применится
  при следующем переходе/возврате в приложение. Realtime-пуша «вышел новый билд» нет.
- **`sw.js` без `no-cache` у прокси быть не должно**: если на сервере появится CDN/прокси, который
  перезапишет `Cache-Control`, поведение сломается — проверка из § 3 обязательна после смены инфраструктуры.
- **Range-запросы видео** (`/uploads/*.mp4`) идут в сеть: cache-first совпадает только с полным ответом.
- **Старые файлы загрузок без хэша** в имени кэшируются на сутки — это осознанный компромисс (их немного).
- **Кэш картинок ограничен**: 500 записей / 30 дней; при вытеснении картинка перезагрузится один раз.
- Кэш `/api/*` в SW не появился — офлайн-режим меню остаётся за `directory.ts` (IndexedDB), как и было.

---

## Управляемое обновление (2026-12-15)

После проверки установленной PWA на iOS выяснилось: заголовки уже корректные, но `autoUpdate`-клиент
недостаточен для приложения, которое живёт из Home Screen и подолгу не делает навигаций.

Что изменено:
- регистрация переведена с `virtual:pwa-register` на `frontend/src/lib/pwaUpdate.ts`;
- `VitePWA` оставляет `workbox.skipWaiting/clientsClaim` (совместимость с уже установленными клиентами),
  но `injectRegister: false`: регистрируем `/sw.js` сами с `updateViaCache: 'none'`;
- проверка `registration.update()` идёт сразу после первой отрисовки, а также на
  `visibilitychange`/`pageshow`/`focus`/`online` и раз в 15 минут в foreground;
- `/version.json` (генерируется при сборке, `no-cache`) сравнивается с `__APP_BUILD_ID__` как страховка;
- `controllerchange` перезагружает страницу **один раз** с 20-секундным guard от циклов;
- на корзине и экране QR/заказа (`usePwaUpdateBlock`) молчаливая перезагрузка запрещена: показывается
  плашка «Доступна новая версия» с кнопкой «Обновить»;
- в «О приложении» показывается уникальная сборка, статус проверки и кнопка «Проверить обновления».

Проверка: собрать `frontend` (`npm run build -w frontend`), запустить `vite preview` (порт 4174),
убедиться, что `/version.json` отдаётся, SW активен, `controllerchange` перезагружает страницу один раз.

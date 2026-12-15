/**
 * Cache-Control для статики PWA (отдаёт сам backend — см. `app.ts`).
 *
 * Почему отдельным модулем: это единственное место, где решается «обновится ли приложение
 * само». Ошибка в одном пути = либо гости сутками видят старый UI (`sw.js` с `max-age=86400`),
 * либо браузер перекачивает ассеты без нужды.
 *
 * Правила:
 *  • `sw.js`, воркбокс-рантайм и `push-sw.js` — `no-cache`: браузер обязан спросить сервер,
 *    иначе новый service worker не подхватится (именно это требовало «почистить кэш»);
 *  • файлы с хэшем в имени (`assets/index-<hash>.js`, `workbox-<hash>.js`) и загруженные
 *    картинки/видео (`uploads/<время>-<random>-<hash>…`) — `immutable` на год;
 *  • `index.html` и SPA-оболочка — `no-cache`;
 *  • манифест — час: меняется редко, но и ждать сутки при смене иконки не нужно.
 */

const IMMUTABLE = 'public, max-age=31536000, immutable'
const NO_CACHE = 'no-cache'
const MANIFEST = 'public, max-age=3600'

/** Файлы, которые обязаны перечитываться: через них приходит обновление приложения. */
export function isServiceWorkerFile(file: string): boolean {
  const base = file.split('/').pop() ?? ''
  return base === 'sw.js' || base === 'push-sw.js' || /^workbox-[\w.-]+\.js$/i.test(base)
}

/** Имя файла содержит хэш сборки (Vite: `index-C4I4rm0P.js`) — содержимое не меняется никогда. */
export function isHashedAsset(file: string): boolean {
  const base = file.split('/').pop() ?? ''
  return /-[a-zA-Z0-9_-]{8,}\.[a-z0-9]+$/i.test(base)
}

/**
 * Заголовок для любого файла из `dist` (PWA, админка, бариста).
 * `rel` — путь относительно корня сборки, например `assets/index-abc12345.js`.
 */
export function cacheControlForFile(rel: string): string {
  const path = rel.replace(/^\/+/, '')
  const ext = (path.split('.').pop() ?? '').toLowerCase()
  if (ext === 'html') return NO_CACHE
  if (path === 'version.json') return NO_CACHE
  if (isServiceWorkerFile(path)) return NO_CACHE
  if (ext === 'webmanifest') return MANIFEST
  // Hashed assets: и `assets/*`, и любые файлы с хэшем в имени (шрифты, картинки сборки).
  if (path.startsWith('assets/') || isHashedAsset(path)) return IMMUTABLE
  return 'public, max-age=86400'
}

/**
 * Заголовок для `/uploads/<file>`. Имя генерируется при загрузке
 * (`<время>-<random>-<hash>.<ext>`, см. `modules/upload/routes.ts`), поэтому файл неизменяем:
 * новое фото = новое имя. Старые записи без хэша в имени кэшируем как раньше (сутки).
 */
export function cacheControlForUpload(file: string): string {
  const base = file.split('/').pop() ?? ''
  const hashed = /-[a-f0-9]{8,}\.[a-z0-9]+$/i.test(base) || /^\d{10,}-[a-f0-9]{8,}/i.test(base)
  return hashed ? IMMUTABLE : 'public, max-age=86400'
}

/**
 * Заголовки кэша статики: именно от них зависит «обновится ли приложение само».
 *
 * Главный регресс, который здесь ловится: `sw.js` с `max-age=86400` — браузер сутки не видит
 * новый service worker и владельцу приходится чистить кэш вручную.
 */
import { describe, expect, it } from 'vitest'
import {
  cacheControlForFile,
  cacheControlForUpload,
  isHashedAsset,
  isServiceWorkerFile,
} from '../lib/staticCache'

const IMMUTABLE = 'public, max-age=31536000, immutable'

describe('service worker и оболочка', () => {
  it('sw.js и push-sw.js нельзя кэшировать надолго', () => {
    expect(cacheControlForFile('sw.js')).toBe('no-cache')
    expect(cacheControlForFile('/sw.js')).toBe('no-cache')
    expect(cacheControlForFile('push-sw.js')).toBe('no-cache')
    expect(isServiceWorkerFile('push-sw.js')).toBe(true)
  })

  it('воркбокс-рантайм — no-cache (имя меняется, но проверяем явно)', () => {
    expect(cacheControlForFile('workbox-9c191d2f.js')).toBe('no-cache')
    expect(isServiceWorkerFile('workbox-9c191d2f.js')).toBe(true)
  })

  it('index.html и SPA-оболочка — no-cache', () => {
    expect(cacheControlForFile('index.html')).toBe('no-cache')
  })

  it('version.json — no-cache: страховочная проверка версии', () => {
    expect(cacheControlForFile('version.json')).toBe('no-cache')
    expect(cacheControlForFile('/version.json')).toBe('no-cache')
  })

  it('манифест — час, не сутки', () => {
    expect(cacheControlForFile('manifest.webmanifest')).toBe('public, max-age=3600')
  })
})

describe('ассеты с хэшем', () => {
  it('assets/* — immutable на год', () => {
    expect(cacheControlForFile('assets/index-C4I4rm0P.js')).toBe(IMMUTABLE)
    expect(cacheControlForFile('/assets/index-C4I4rm0P.css')).toBe(IMMUTABLE)
  })

  it('шрифты и картинки сборки с хэшем в имени — immutable', () => {
    expect(cacheControlForFile('assets/golos-cyr-mKek_fSS.woff2')).toBe(IMMUTABLE)
    expect(cacheControlForFile('finish-EBUbhTU7.png')).toBe(IMMUTABLE)
    expect(isHashedAsset('finish-EBUbhTU7.png')).toBe(true)
  })

  it('файлы без хэша (иконки в корне) — прежние сутки', () => {
    expect(cacheControlForFile('icon-192.png')).toBe('public, max-age=86400')
    expect(isHashedAsset('icon-192.png')).toBe(false)
  })
})

describe('загруженные картинки и видео', () => {
  it('уникальное имя загрузки — immutable (новое фото = новое имя)', () => {
    expect(cacheControlForUpload('1792679625097-408b17826305d0aa-480.webp')).toBe(IMMUTABLE)
    expect(cacheControlForUpload('1792679625097-9f0c1d2e3b4a5c6d.webm')).toBe(IMMUTABLE)
  })

  it('старое имя без хэша — сутки, как раньше', () => {
    expect(cacheControlForUpload('photo.jpg')).toBe('public, max-age=86400')
  })
})

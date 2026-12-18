import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import pkg from './package.json'

const BUILD_AT = new Date().toISOString()
const BUILD_ID = process.env.VITE_BUILD_ID || `${pkg.version}-${process.env.GITHUB_SHA?.slice(0, 8) || 'local'}-${Date.now().toString(36)}`

/** Публичный /version.json: страховочная проверка версии помимо service worker. */
const versionJsonPlugin: Plugin = {
  name: 'sixth-cup-version-json',
  writeBundle(options) {
    const dir = resolve(options.dir ?? 'dist')
    writeFileSync(resolve(dir, 'version.json'), JSON.stringify({ version: pkg.version, buildId: BUILD_ID, builtAt: BUILD_AT }, null, 2) + '\n')
  },
}

export default defineConfig({
  // Версия и дата сборки вшиваются в бандл: экран «О приложении» обещал версию,
  // но показывать было нечего (аудит PWA 15.11.2026).
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_BUILD__: JSON.stringify(BUILD_AT.slice(0, 10)),
    __APP_BUILD_ID__: JSON.stringify(BUILD_ID),
    __APP_BUILD_AT__: JSON.stringify(BUILD_AT),
  },
  optimizeDeps: { include: ['phaser'] },
  plugins: [
    react(),
    versionJsonPlugin,
    VitePWA({
      registerType: 'autoUpdate',
      // Регистрацию делает наш управляемый клиент (lib/pwaUpdate.ts): проверка сразу при старте,
      // iOS-события foreground/pageshow/focus, guard на controllerchange и баннер обновления.
      injectRegister: false,
      devOptions: { enabled: true },
      manifest: {
        name: '6.7 Coffee',
        short_name: '6.7 Coffee',
        lang: 'ru',
        display: 'standalone',
        display_override: ['standalone', 'fullscreen', 'minimal-ui'],
        orientation: 'portrait',
        start_url: '/',
        background_color: '#F2F7F8',
        theme_color: '#F2F7F8',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          // maskable: тот же маскот с безопасным отступом (80% вписан в квадрат)
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,ico,woff2}'],
        globIgnores: ['**/GamePage*.js', '**/phaser*.js', '**/alpaca/**/*.js', '**/logo-full.png'],
        // Новые иконки/лого: старые записи precache удаляем при обновлении SW.
        cleanupOutdatedCaches: true,
        // Новый воркер активируется сразу и забирает открытые вкладки: иначе обновление ждёт,
        // пока гость закроет все окна, и «после деплоя нужно чистить кэш».
        skipWaiting: true,
        clientsClaim: true,
        navigateFallback: '/index.html',
        // /barista/* — отдельное приложение (интерфейс бариста). Без этого service worker гостевой
        // PWA подменял бы экран очереди гостевым index.html у тех, кто установил PWA.
        navigateFallbackDenylist: [/^\/api\//, /^\/barista(\/|$)/],
        // Обработчик push живёт отдельным файлом: подписка и показ уведомления «заказ готов».
        importScripts: ['push-sw.js'],
        /**
         * Картинки и видео из `/uploads`: имя файла уникально при загрузке (время + random + хэш),
         * поэтому содержимое по одному URL не меняется — берём из кэша, в сеть не ходим.
         *
         * `/api/*` намеренно НЕ кэшируем в service worker: каталог меню живёт в IndexedDB
         * (`directory:v2:<storeId>`), заказы/оплата — только сеть. Два кэша разъехались бы.
         */
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }: { url: URL; sameOrigin: boolean }) =>
              sameOrigin && url.pathname.startsWith('/uploads/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'uploads-v1',
              expiration: { maxEntries: 500, maxAgeSeconds: 30 * 24 * 60 * 60 },
              // Range-запросы видео иначе не совпадают с кэшем — это ожидаемо, они пойдут в сеть.
              matchOptions: { ignoreSearch: true },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
      '/uploads': 'http://localhost:3000',
    },
  },
  // `vite preview` — прод-сборка с настоящим SW: так проверяем офлайн и кеш,
  // которых в dev нет. Прокси тот же, что у dev, чтобы API работал.
  preview: {
    port: 4174,
    proxy: {
      '/api': 'http://localhost:3000',
      '/uploads': 'http://localhost:3000',
    },
  },
})

import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { cpSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createRequire } from 'node:module'

function copyPiperAssets() {
  return {
    name: 'copy-piper-assets',
    apply: 'build' as const,
    writeBundle() {
      try {
        const req = createRequire(import.meta.url)
        const pkg = req.resolve('piper-tts-web/package.json')
        const base = dirname(pkg)
        for (const dir of ['onnx', 'piper']) {
          const src = resolve(base, 'dist', dir)
          if (existsSync(src)) cpSync(src, resolve('dist', dir), { recursive: true })
        }
      } catch { /* assets copy must not fail build */ }
    },
  }
}

export default defineConfig({
  plugins: [react(), copyPiperAssets()],
  // «@/…» — импорты конструктора «Меню и Ценники» (src/poster), перенесённого из Next-приложения.
  resolve: { alias: { '@': fileURLToPath(new URL('./src/poster', import.meta.url)) } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: { input: { main: 'index.html', poster: 'poster.html' } },
  },
  server: {
    port: 5174,
    proxy: {
      '/api': 'http://localhost:3000',
      '/uploads': 'http://localhost:3000',
    },
  },
})

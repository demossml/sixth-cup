#!/usr/bin/env node
/** F-006: verify initial JS/CSS budgets and that heavy lazy chunks are not loaded on first paint. */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

const budgets = {
  frontend: { initialKb: 250, precacheKb: 1800 },
  'frontend-admin': { initialKb: 150, precacheKb: 0 },
}

function fail(msg) { console.error(`bundle budget failed: ${msg}`); process.exitCode = 1 }

function initialAssets(htmlFile) {
  const html = readFileSync(htmlFile, 'utf8')
  const refs = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1])
  return [...new Set(refs)].map((r) => resolve(htmlFile, '..', r.slice(1)))
}

for (const [name, budget] of Object.entries(budgets)) {
  const dir = resolve(name, 'dist')
  const index = resolve(dir, 'index.html')
  if (!existsSync(index)) { fail(`${name}: ${index} missing`); continue }
  let total = 0
  const assets = initialAssets(index)
  for (const file of assets) {
    if (!existsSync(file)) { fail(`${name}: referenced asset missing ${file}`); continue }
    const gz = gzipSync(readFileSync(file)).length
    total += gz
    const rel = file.slice(dir.length + 1)
    if (/piper|onnx|poster-/i.test(rel)) fail(`${name}: heavy asset in initial load: ${rel}`)
    console.log(`${name} initial ${rel}: ${(gz / 1024).toFixed(1)} KB gz`)
  }
  const initialKb = total / 1024
  console.log(`${name} initial total: ${initialKb.toFixed(1)} KB gz (budget ${budget.initialKb})`)
  if (initialKb > budget.initialKb) fail(`${name}: initial ${initialKb.toFixed(1)} KB > ${budget.initialKb} KB`)
  if (budget.precacheKb > 0) {
    const sw = resolve(dir, 'sw.js')
    if (existsSync(sw)) {
      const swText = readFileSync(sw, 'utf8')
      const files = [...swText.matchAll(/url:"([^"]+)"/g)].map((m) => m[1])
      let precache = 0
      for (const url of files) {
        if (url.includes('GamePage') || url.includes('phaser')) continue
        const file = resolve(dir, url.replace(/^\//, ''))
        if (existsSync(file)) precache += statSync(file).size
      }
      const precacheKb = precache / 1024
      console.log(`${name} precache raw total: ${precacheKb.toFixed(1)} KB (budget ${budget.precacheKb})`)
      if (precacheKb > budget.precacheKb) fail(`${name}: precache ${precacheKb.toFixed(1)} KB > ${budget.precacheKb} KB`)
    }
  }
}
if (!process.exitCode) console.log('bundle budgets OK')

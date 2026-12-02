#!/usr/bin/env node
/**
 * design-audit — статический аудит соответствия Steel.
 *
 * Правила (docs/RESEARCH-STEEL-CONFORMANCE.md §9, гейт G2):
 *   1. hex вне палитры токенов;
 *   2. кегль ниже 12px или не из шкалы;
 *   3. радиус вне семейства 8/12/16/24/28/40/999/50%;
 *   4. `!important`;
 *   5. анимация/переход длиннее 620ms;
 *   6. `text-transform: uppercase` (handoff §14 — подписи без CAPS).
 *
 * Замороженные поверхности (handoff §9 / DESIGN-STEEL-DESKTOP §9) не проверяются.
 *
 * Запуск:  node scripts/design-audit.mjs [--json] [--max <n>]
 * Выход:   0 — в пределах порога, 1 — превышен (для CI).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, extname } from 'node:path'

const ROOT = process.cwd()
const args = process.argv.slice(2)
const asJson = args.includes('--json')
const maxArg = args.indexOf('--max')
const MAX = maxArg >= 0 ? Number(args[maxArg + 1]) : Infinity

// Замороженные поверхности: печать, постеры, канвас, игра.
const FROZEN = [
  'frontend/src/game/',
  'frontend/src/pages/GamePage.tsx',
  'frontend/src/components/game/',
  'frontend-admin/src/poster/',
  'frontend-admin/src/pages/MenuLayoutEditor.tsx',
  'frontend-admin/src/components/menuLayout/',
  'frontend-admin/src/styles/menuLayout.css',
  'frontend-admin/src/lib/menuLayout.ts',
  'frontend-admin/src/styles/techcardPrint.css',
  'frontend-admin/src/pages/CostCardPrint.tsx',
  // парсер цвета для редактора макета: строки `#abc` — это данные, не стили
  'frontend-admin/src/lib/color.ts',
]

const SCAN_DIRS = ['frontend/src', 'frontend-admin/src', 'packages/ui-tokens']
const SCAN_EXT = new Set(['.tsx', '.jsx', '.ts', '.css'])
const SKIP_NAME = /\.(test|spec)\.(ts|tsx)$/

// Палитра: значения, разрешённые в коде приложений.
const TOKENS_CSS = readFileSync(join(ROOT, 'packages/ui-tokens/tokens.css'), 'utf8')
const PALETTE = new Set(
  [...TOKENS_CSS.matchAll(/#([0-9a-fA-F]{3,8})\b/g)].map((m) => m[1].toLowerCase()),
)
// Разрешённое «техническое»: белый/чёрный и полупрозрачные слои.
const HEX_OK = new Set([...PALETTE, 'fff', 'ffffff', '000', '000000'])

const FS_OK = new Set([12, 13, 14, 15, 17, 19, 21, 24, 28, 32, 33, 34, 36, 40, 44, 48, 62])
const RAD_OK = new Set([0, 8, 12, 16, 24, 28, 40, 999])

const isFrozen = (rel) => FROZEN.some((f) => rel.startsWith(f))

/** Строка внутри `@media (prefers-reduced-motion: reduce) { ... }`. */
function inReducedMotion(lines, index) {
  let depth = 0
  for (let i = index; i >= 0; i -= 1) {
    const line = lines[i]
    depth += (line.match(/}/g) ?? []).length
    depth -= (line.match(/{/g) ?? []).length
    if (/prefers-reduced-motion/.test(line) && depth <= 0) return true
    if (depth < 0) return false
  }
  return false
}

function walk(dir, out = []) {
  let entries
  try {
    entries = readdirSync(join(ROOT, dir))
  } catch {
    return out
  }
  for (const name of entries) {
    const rel = `${dir}/${name}`
    const abs = join(ROOT, rel)
    const st = statSync(abs)
    if (st.isDirectory()) walk(rel, out)
    else if (SCAN_EXT.has(extname(name)) && !SKIP_NAME.test(name)) out.push(rel)
  }
  return out
}

const violations = []
const add = (file, rule, detail) => violations.push({ file, rule, detail })

for (const file of SCAN_DIRS.flatMap((d) => walk(d))) {
  if (isFrozen(file)) continue
  if (file.startsWith('packages/ui-tokens/')) continue // сам источник токенов
  const src = readFileSync(join(ROOT, file), 'utf8')
  const lines = src.split('\n')

  lines.forEach((line, i) => {
    const at = `${i + 1}`

    for (const m of line.matchAll(/#([0-9a-fA-F]{3,8})\b/g)) {
      if (!HEX_OK.has(m[1].toLowerCase())) add(file, 'palette', `${at}: ${m[0]}`)
    }

    for (const m of line.matchAll(/(?:text-\[|font-size:\s*)(\d+(?:\.\d+)?)px/g)) {
      const v = Number(m[1])
      if (v < 12) add(file, 'font-too-small', `${at}: ${v}px`)
      else if (!FS_OK.has(v)) add(file, 'font-off-scale', `${at}: ${v}px`)
    }

    for (const m of line.matchAll(/(?:rounded-\[|border-radius:\s*)(\d+(?:\.\d+)?)px/g)) {
      const v = Number(m[1])
      if (!RAD_OK.has(v) && v < 100) add(file, 'radius-off-family', `${at}: ${v}px`)
    }

    // `!important` допустим только в блоках reduced-motion и для [hidden]
    if (/!important/.test(line) && !/\[hidden\]/.test(line) && !inReducedMotion(lines, i)) {
      add(file, 'important', `${at}`)
    }
    if (/text-transform:\s*uppercase/.test(line)) add(file, 'uppercase-label', `${at}`)

    for (const m of line.matchAll(/(?:transition|animation)(?:-duration)?:[^;]*?(\d{3,4})ms/g)) {
      if (Number(m[1]) > 620) add(file, 'slow-motion', `${at}: ${m[1]}ms`)
    }
  })
}

const byRule = {}
const byFile = {}
for (const v of violations) {
  byRule[v.rule] = (byRule[v.rule] ?? 0) + 1
  byFile[v.file] = (byFile[v.file] ?? 0) + 1
}

if (asJson) {
  console.log(JSON.stringify({ total: violations.length, byRule, byFile, violations }, null, 2))
} else {
  const top = Object.entries(byFile).sort((a, b) => b[1] - a[1]).slice(0, 15)
  console.log(`design-audit: ${violations.length} нарушений в ${Object.keys(byFile).length} файлах`)
  console.log('\nпо правилам:')
  for (const [rule, n] of Object.entries(byRule).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${rule.padEnd(20)} ${n}`)
  }
  console.log('\nтоп файлов:')
  for (const [file, n] of top) console.log(`  ${String(n).padStart(4)}  ${relative(ROOT, join(ROOT, file))}`)
}

process.exit(violations.length > MAX ? 1 : 0)

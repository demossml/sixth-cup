/**
 * Аудит телефонов перед включением поиска по последним 4 цифрам.
 *
 * Проверяет три вещи, которые ломают suffix-поиск и регистрацию:
 *  1) формат хранения (`7XXXXXXXXXX` vs `+7…`/разделители/10 цифр);
 *  2) хвост из 4 символов — цифры ли это (`+7 (916) 123-45-67` даёт `5-67`);
 *  3) дубли после нормализации (`+7900…` и `7900…` — один человек).
 *
 * Запуск: DB_PATH=/path/to/app.db npm run phones:audit -w backend
 * Телефоны не печатаются — только счётчики и последние 4 цифры.
 */
import { db } from '../src/db'

type Row = { phone: string | null }

function canonicalOf(phone: string): string | null {
  if (phone.startsWith('guest:')) return null
  let d = phone.replace(/\D+/g, '')
  if (!d) return null
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 10 && d.startsWith('9')) d = `7${d}`
  else if (d.length === 11 && (d.startsWith('8') || d.startsWith('7'))) d = `7${d.slice(1)}`
  if (d.length !== 11 || !d.startsWith('7')) return null
  // Код оператора/города не начинается с 0/1 — как в normalizePhoneRu.
  if (/^[01]/.test(d.slice(1, 4))) return null
  return d
}

const rows = db.prepare('SELECT phone FROM users').all() as Row[]

let total = 0
let guest = 0
let canonical = 0
let dirty = 0
let junk = 0
let badTail = 0
const byCanonical = new Map<string, number>()

for (const row of rows) {
  total++
  const phone = String(row.phone ?? '')
  if (phone.startsWith('guest:')) {
    guest++
    continue
  }
  if (!/^\d{4}$/.test(phone.slice(-4))) badTail++
  const norm = canonicalOf(phone)
  if (!norm) {
    junk++
    continue
  }
  if (norm === phone) canonical++
  else dirty++
  byCanonical.set(norm, (byCanonical.get(norm) ?? 0) + 1)
}

const duplicates = [...byCanonical.entries()].filter(([, n]) => n > 1)

console.log(
  JSON.stringify(
    {
      total,
      canonical11: canonical,
      dirtyFormat: dirty,
      junk,
      guest,
      // Сырой substr(phone,-4) не равен последним цифрам — такие строки ловит normalize в SQL.
      badTail,
      suffixIndexCovers: canonical + dirty,
      duplicateNumbers: duplicates.length,
      duplicateRows: duplicates.reduce((s, [, n]) => s + n, 0),
      duplicateSamples: duplicates.slice(0, 5).map(([n, c]) => `…${n.slice(-4)} ×${c}`),
      verdict:
        dirty + junk === 0
          ? 'ok: все телефоны в каноне 7XXXXXXXXXX'
          : badTail > 0 || duplicates.length > 0
            ? 'attention: есть грязный формат и/или дубли после нормализации — нужен бэкфилл'
            : 'attention: есть не-канонические телефоны; suffix-поиск их находит, бэкфилл желателен',
    },
    null,
    2,
  ),
)

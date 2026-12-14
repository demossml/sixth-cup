/**
 * Кассовый API: поиск клиента по последним 4 цифрам и выбор из найденных.
 *
 * Проверяем: маску без полного номера/карты, порядок, `truncated`, легаси 10-значные,
 * повторную проверку суффикса при выборе и обычный телефонный resolve на выбранного.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-cust-suffix-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'

// Import must happen after env is set — app/db read config at module load.
const { app } = await import('../app')
const { db } = await import('../db')

type SuffixMatch = { userId: number; phoneHint: string; nickname?: string; registeredAt?: number }
type SuffixBody = { ok?: boolean; found?: boolean; truncated?: boolean; matches: SuffixMatch[] }
type RegisterBody = { ok: boolean; userId: number; cardCode: string; created: boolean }
type ProfileBody = { userId: number; cardCode: string }
type SelectBody = {
  ok: boolean
  profile: ProfileBody
  loyalty: {
    ok: boolean
    kind: string
    canRedeem: boolean
    cardCode: string
    reservationId: string | null
  }
}
type ErrorBody = { ok?: boolean; error?: string }

const headers = (dev = 'dev-suffix') => ({
  'Content-Type': 'application/json',
  Authorization: 'proxy-secret',
  'X-Evotor-Store-Uuid': 'store-1',
  'X-Evotor-Device-UUID': dev,
})

const post = async <T>(path: string, body: unknown, dev?: string): Promise<{ status: number; body: T }> => {
  const r = await app.request(`/api/devices${path}`, { method: 'POST', headers: headers(dev), body: JSON.stringify(body) })
  return { status: r.status, body: (await r.json()) as T }
}

const register = (phone: string, dev?: string) =>
  post<RegisterBody>('/customers/register', { phone, pdConsent: true, pdConsentVersion: 'v1' }, dev)

describe('POST /api/devices/customers/suffix', () => {
  it('без proxy-токена — 403', async () => {
    const r = await app.request('/api/devices/customers/suffix', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suffix: '1234' }),
    })
    expect(r.status).toBe(403)
  })

  it('не 4 цифры — 400', async () => {
    for (const suffix of ['123', '12345', '12a4', '']) {
      const r = await post<ErrorBody>('/customers/suffix', { suffix })
      expect(r.status).toBe(400)
    }
  })

  it('несколько клиентов: маска с оператором, без полного номера и карты', async () => {
    const phones = ['79990004821', '79991114821', '79992224821']
    const ids: number[] = []
    for (const phone of phones) {
      const r = await register(phone)
      expect(r.status).toBe(200)
      ids.push(r.body.userId)
    }

    const r = await post<SuffixBody>('/customers/suffix', { suffix: '4821' })
    expect(r.status).toBe(200)
    expect(r.body.ok).toBe(true)
    expect(r.body.found).toBe(true)
    expect(r.body.truncated).toBe(false)
    expect(r.body.matches.map((m) => m.userId).sort()).toEqual([...ids].sort())

    const json = JSON.stringify(r.body)
    for (const phone of phones) expect(json).not.toContain(phone)
    expect(json).not.toContain('cardCode')
    expect(json).not.toContain('balanceKopecks')
    for (const m of r.body.matches) {
      // Все матчи имеют один хвост, поэтому различает код оператора.
      expect(m.phoneHint).toMatch(/^\+7 \d{3} ••• 48 21$/)
      expect(m).not.toHaveProperty('nickname')
      expect(m).not.toHaveProperty('registeredAt')
    }
    // Новые клиенты выше старых.
    expect(r.body.matches[0].userId).toBe(ids[2])
  })

  it('гостевые псевдо-телефоны не попадают в выдачу', async () => {
    db.prepare('INSERT INTO users(phone,nickname,invite_code,created_at) VALUES(?,?,?,?)').run(
      'guest:ffff4821',
      'Гость',
      'GUEST4821',
      Date.now(),
    )
    const r = await post<SuffixBody>('/customers/suffix', { suffix: '4821' })
    expect(r.status).toBe(200)
    expect(r.body.matches).toHaveLength(3)
  })

  it('легаси 10-значный и +7-телефон находятся по хвосту', async () => {
    db.prepare('INSERT INTO users(phone,nickname,invite_code,created_at) VALUES(?,?,?,?)').run(
      '9990006402',
      'Легаси',
      'LEGACY6402',
      Date.now(),
    )
    db.prepare('INSERT INTO users(phone,nickname,invite_code,created_at) VALUES(?,?,?,?)').run(
      '+79990007512',
      'Плюс',
      'PLUS7512',
      Date.now(),
    )
    const ten = await post<SuffixBody>('/customers/suffix', { suffix: '6402' })
    expect(ten.status).toBe(200)
    expect(ten.body.found).toBe(true)
    expect(ten.body.matches).toHaveLength(1)
    expect(ten.body.matches[0].phoneHint).toBe('+7 999 ••• 64 02')

    const plus = await post<SuffixBody>('/customers/suffix', { suffix: '7512' })
    expect(plus.status).toBe(200)
    expect(plus.body.matches).toHaveLength(1)
    expect(plus.body.matches[0].phoneHint).toBe('+7 999 ••• 75 12')

    const picked = await post<SelectBody>('/customers/suffix/select', {
      suffix: '7512',
      userId: plus.body.matches[0].userId,
    })
    expect(picked.status).toBe(200)
    expect(picked.body.loyalty.ok).toBe(true)
  })

  it('телефон с разделителями находится по цифрам, а не по хвосту строки', async () => {
    db.prepare('INSERT INTO users(phone,nickname,invite_code,created_at) VALUES(?,?,?,?)').run(
      '+7 (916) 123-45-67',
      'Формат',
      'FORMAT4567',
      Date.now(),
    )
    const r = await post<SuffixBody>('/customers/suffix', { suffix: '4567' })
    expect(r.status).toBe(200)
    expect(r.body.matches).toHaveLength(1)
    expect(r.body.matches[0].phoneHint).toBe('+7 916 ••• 45 67')
  })

  it('больше 20 совпадений → 20 и truncated', async () => {
    for (let i = 1000; i <= 1020; i++) {
      const r = await register(`799${i}5555`, 'dev-trunc')
      expect(r.status).toBe(200)
    }
    const r = await post<SuffixBody>('/customers/suffix', { suffix: '5555' }, 'dev-trunc')
    expect(r.status).toBe(200)
    expect(r.body.truncated).toBe(true)
    expect(r.body.matches).toHaveLength(20)
  })
})

describe('POST /api/devices/customers/suffix/select', () => {
  it('единственное совпадение выбирается и даёт рабочий resolve', async () => {
    const reg = await register('79995557319')
    expect(reg.status).toBe(200)

    const list = await post<SuffixBody>('/customers/suffix', { suffix: '7319' })
    expect(list.body.matches).toHaveLength(1)
    const match = list.body.matches[0]
    expect(match.userId).toBe(reg.body.userId)

    const picked = await post<SelectBody>('/customers/suffix/select', { suffix: '7319', userId: match.userId })
    expect(picked.status).toBe(200)
    expect(picked.body.ok).toBe(true)
    expect(picked.body.profile.userId).toBe(reg.body.userId)
    expect(picked.body.profile.cardCode).toBe(reg.body.cardCode)
    expect(JSON.stringify(picked.body.profile)).not.toContain('79995557319')
    expect(picked.body.loyalty.ok).toBe(true)
    expect(picked.body.loyalty.kind).toBe('code')
    expect(picked.body.loyalty.canRedeem).toBe(true)
    expect(picked.body.loyalty.cardCode).toBe(reg.body.cardCode)
    expect(picked.body.loyalty.reservationId).toBeTruthy()
  })

  it('чужой суффикс и неизвестный клиент — 404', async () => {
    const reg = await register('79996667319')
    const wrong = await post<ErrorBody>('/customers/suffix/select', { suffix: '0000', userId: reg.body.userId })
    expect(wrong.status).toBe(404)
    expect(wrong.body.error).toBe('customer_not_found')

    const missing = await post<ErrorBody>('/customers/suffix/select', { suffix: '7319', userId: 999999 })
    expect(missing.status).toBe(404)
  })

  it('регистрация не создаёт дубль легаси-формата и приводит номер к канону', async () => {
    db.prepare('INSERT INTO users(phone,nickname,invite_code,created_at) VALUES(?,?,?,?)').run(
      '+79990008888',
      'Старый',
      'PLUS8888',
      Date.now(),
    )
    const r = await register('79990008888')
    expect(r.status).toBe(200)
    expect(r.body.created).toBe(false)
    const rows = db.prepare("SELECT phone FROM users WHERE phone LIKE '%8888'").all() as { phone: string }[]
    expect(rows).toHaveLength(1)
    expect(rows[0].phone).toBe('79990008888')
  })

  it('старый lookup по полному номеру не изменился', async () => {
    const reg = await register('79997777319')
    const found = await post<{ found: boolean; userId: number }>('/customers/lookup', { phone: '79997777319' })
    expect(found.status).toBe(200)
    expect(found.body.found).toBe(true)
    expect(found.body.userId).toBe(reg.body.userId)
  })
})

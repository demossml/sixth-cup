import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

/**
 * Ваучеры по телефону: касса идентифицирует гостя телефоном (phone / suffix / suffix/select) —
 * resolve отдаёт ваучеры и серверный резерв, а SellHandler гасит ваучер при числовом `c`
 * (kind: 'code' в проводном контракте) и валидном `op`. Ручной номер карты без резерва
 * по-прежнему ничего не гасит.
 */

const dir = mkdtempSync(join(tmpdir(), 'sc-vch-phone-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.LOYALTY_BONUS_MODE = '1'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'

const { app } = await import('../app')
const { db } = await import('../db')
const { handleSell } = await import('../integrations/evotor/processing/SellHandler')
const { config } = await import('../config')
const { todayDay } = await import('../modules/vouchers/service')

const STORE = 'store-1'
const proxy = (dev: string) => ({
  'Content-Type': 'application/json',
  Authorization: 'proxy-secret',
  'X-Evotor-Store-Uuid': STORE,
  'X-Evotor-Device-UUID': dev,
})

db.prepare("INSERT OR IGNORE INTO stores(id,name,address) VALUES(1,'Точка теста','адрес')").run()
db.prepare("INSERT OR REPLACE INTO products(id,name,price,counts_as_cup) VALUES(981,'Latte phone',200,1)").run()
db.prepare('INSERT OR IGNORE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(981,?,?)')
  .run(STORE, 'p-phone-latte')
db.prepare(
  "INSERT OR IGNORE INTO voucher_templates(code,title,kind,value,valid_days) VALUES('PHONE10','Скидка по телефону 10%','percent',10,30)",
).run()

let seq = 0
const uniq = (p: string) => `${p}-${++seq}-${Date.now()}`

async function guest(): Promise<{ jwt: string; card: { card: string; cardCode: string } }> {
  const r = await app.request('/api/auth/guest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  const { token } = (await r.json()) as { token: string }
  const c = await app.request('/api/loyalty/card', { headers: { Authorization: `Bearer ${token}` } })
  return { jwt: token, card: (await c.json()) as { card: string; cardCode: string } }
}

const userIdOf = (cardCode: string): number =>
  (db.prepare('SELECT id FROM users WHERE card_code=?').get(cardCode) as { id: number }).id

/** Привязывает нормализованный РФ-телефон к гостю (11 цифр, `7XXXXXXXXXX`). */
let phoneSeq = 0
function bindPhone(userId: number): string {
  const phone = `79${String(100000000 + ++phoneSeq).slice(0, 9)}`
  db.prepare('UPDATE users SET phone=?, phone_bound_at=? WHERE id=?').run(phone, Date.now(), userId)
  return phone
}

function give(userId: number): number {
  const tplId = (db.prepare("SELECT id FROM voucher_templates WHERE code='PHONE10'").get() as { id: number }).id
  const info = db
    .prepare('INSERT INTO vouchers(user_id,template_id,title,kind,value,expires_day) VALUES(?,?,?,?,?,?)')
    .run(userId, tplId, 'Скидка по телефону 10%', 'percent', 10, todayDay() + 10)
  return Number(info.lastInsertRowid)
}

const resolvePhone = async (dev: string, phone: string) => {
  const r = await app.request('/api/devices/loyalty/resolve', {
    method: 'POST',
    headers: proxy(dev),
    body: JSON.stringify({ phone }),
  })
  return { status: r.status, data: (await r.json()) as any }
}

const sell = (docId: string, code: string, sc: Record<string, unknown> = {}) => ({
  uuid: docId,
  type: 'SELL',
  closeDate: new Date().toISOString(),
  extras: { sc: { v: 2, c: code, kind: 'code', op: undefined, free: 0, cb: 0, ts: 1, ...sc } },
  transactions: [{ type: 'REGISTER_POSITION', commodityUuid: 'p-phone-latte', quantity: 1, price: 200 }],
  closeSum: '200.00',
})

const voucherRow = (id: number) =>
  db.prepare('SELECT used_at AS usedAt, receipt_id AS receiptId FROM vouchers WHERE id=?')
    .get(id) as { usedAt: number | null; receiptId: string | null }
const opsRow = (docId: string) =>
  db.prepare('SELECT voucher FROM loyalty_ops WHERE doc_id=?').get(docId) as { voucher: string | null }
const disputes = (docId: string) =>
  db.prepare('SELECT kind, details FROM disputes WHERE receipt_id=?').all(docId) as { kind: string; details: string }[]

beforeEach(() => {
  config.vouchersInResolve = true
})

describe('ваучеры по телефонной идентификации', () => {
  it('resolve по телефону отдаёт ваучеры, canRedeem и резерв (kind: code — проводной контракт)', async () => {
    const g = await guest()
    const uid = userIdOf(g.card.cardCode)
    const id = give(uid)
    const phone = bindPhone(uid)

    const r = await resolvePhone('dev-P', phone)
    expect(r.status).toBe(200)
    expect(r.data.ok).toBe(true)
    expect(r.data.kind).toBe('code')
    expect(r.data.canRedeem).toBe(true)
    expect(r.data.reservationId).toBeTruthy()
    expect(r.data.vouchers.map((v: any) => v.id)).toEqual([id])
  })

  it('продажа по телефону (числовой c + резерв) гасит ваучер без споров', async () => {
    const g = await guest()
    const uid = userIdOf(g.card.cardCode)
    const id = give(uid)
    const phone = bindPhone(uid)
    const r = await resolvePhone('dev-P', phone)

    const docId = uniq('sell')
    const res = handleSell(db as any, STORE, sell(docId, g.card.cardCode, { op: r.data.reservationId, voucherId: id }))
    expect(res.processed).toBe(true)
    expect(voucherRow(id).usedAt).not.toBeNull()
    expect(voucherRow(id).receiptId).toBe(docId)
    expect(opsRow(docId).voucher).toBe(String(id))
    expect(disputes(docId)).toHaveLength(0)
  })

  it('ручной номер карты без резерва по-прежнему ничего не гасит (numeric_code)', async () => {
    const g = await guest()
    const id = give(userIdOf(g.card.cardCode))

    const docId = uniq('sell')
    handleSell(db as any, STORE, sell(docId, g.card.cardCode, { voucherId: id }))
    const d = disputes(docId)
    expect(d.map((x) => x.kind)).toEqual(['voucher_invalid'])
    expect(JSON.parse(d[0].details).reason).toBe('numeric_code')
    expect(voucherRow(id).usedAt).toBeNull()
  })

  it('ваучер вне резерва по телефону → voucher_invalid/not_in_reservation', async () => {
    const g = await guest()
    const uid = userIdOf(g.card.cardCode)
    const id1 = give(uid)
    const id2 = give(uid)
    const phone = bindPhone(uid)
    const r = await resolvePhone('dev-P', phone)
    db.prepare('UPDATE loyalty_reservations SET benefit_voucher_ids=? WHERE id=?')
      .run(JSON.stringify([id1]), r.data.reservationId)

    const docId = uniq('sell')
    handleSell(db as any, STORE, sell(docId, g.card.cardCode, { op: r.data.reservationId, voucherId: id2 }))
    const d = disputes(docId)
    expect(d.map((x) => x.kind)).toEqual(['voucher_invalid'])
    expect(JSON.parse(d[0].details).reason).toBe('not_in_reservation')
    expect(voucherRow(id2).usedAt).toBeNull()
  })
})

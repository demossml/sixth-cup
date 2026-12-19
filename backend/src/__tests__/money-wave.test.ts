import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const dir = mkdtempSync(join(tmpdir(), 'sc-money-wave-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
const { app } = await import('../app')
const { db } = await import('../db')
const { setFeatureFlag } = await import('../lib/featureFlags')
const { lockPeriod } = await import('../modules/admin/periodLocks')
const { ensureOffersTables, redeemOffer, claimOffer } = await import('../modules/payments/offers')
const { ensureSubscriptionTables, redeemSubscription } = await import('../modules/payments/subscriptions')
const { ensureGiftCardTable, redeemGiftCard } = await import('../modules/payments/giftCards')
const { benefitInternals, parseBenefit } = await import('../modules/orders/benefit')
const { ensurePreorderTables } = await import('../modules/orders/service')
const { ensurePaymentTables, applyPaymentResult } = await import('../modules/payments/service')

const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const call = async (m: string, p: string, b?: unknown) => {
  const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b === undefined ? undefined : JSON.stringify(b) })
  return { s: r.status, j: await r.json().catch(() => ({})) as any }
}
const S = '11111111-1111-4111-8111-111111111111'
const now = () => Math.floor(Date.now() / 1000)

describe('money/stock wave', () => {
  it('rejects acceptance of posted invoice (BIZ-003)', async () => {
    setFeatureFlag(db, 'FEATURE_PROCUREMENT_PARTIAL_RECEIPT', true, 'test')
    db.prepare(`INSERT OR IGNORE INTO evotor_stores(store_uuid,name,address,local_store_id,updated_at) VALUES(?,?,?,?,?)`).run(S, 'S', 'a', 1, Date.now())
    const sup = (await call('POST', '/suppliers', { name: 'Поставщик' })).j.id
    const item = (await call('POST', '/stock/items', { name: 'Мука', kind: 'raw', unit: 'kg' })).j.id
    const inv = await call('POST', '/purchases/invoices', { supplierId: sup, storeUuid: S, lines: [{ stockItemId: item, qty: 5, unitCostKop: 100 }] })
    expect(inv.s).toBe(201)
    const lineId = Number((db.prepare('SELECT id FROM purchase_invoice_lines WHERE invoice_id=?').get(inv.j.id) as { id: number }).id)
    expect((await call('POST', `/purchases/invoices/${inv.j.id}/post`)).s).toBe(200)
    expect((await call('POST', `/purchases/invoices/${inv.j.id}/acceptances`, { lines: [{ invoiceLineId: lineId, qty: 1 }] })).s).toBe(409)
  })

  it('forbids deleting an invoice with acceptances (BIZ-004)', async () => {
    setFeatureFlag(db, 'FEATURE_PROCUREMENT_PARTIAL_RECEIPT', true, 'test')
    const sup = (await call('POST', '/suppliers', { name: 'Поставщик-2' })).j.id
    const item = (await call('POST', '/stock/items', { name: 'Сахар', kind: 'raw', unit: 'kg' })).j.id
    const inv = await call('POST', '/purchases/invoices', { supplierId: sup, storeUuid: S, lines: [{ stockItemId: item, qty: 5, unitCostKop: 100 }] })
    const lineId = Number((db.prepare('SELECT id FROM purchase_invoice_lines WHERE invoice_id=?').get(inv.j.id) as { id: number }).id)
    expect((await call('POST', `/purchases/invoices/${inv.j.id}/acceptances`, { lines: [{ invoiceLineId: lineId, qty: 1 }] })).s).toBe(201)
    expect((await call('DELETE', `/purchases/invoices/${inv.j.id}`)).s).toBe(409)
  })

  it('checks invoice date against locked period on acceptance (BIZ-014)', async () => {
    setFeatureFlag(db, 'FEATURE_PROCUREMENT_PARTIAL_RECEIPT', true, 'test')
    setFeatureFlag(db, 'FEATURE_PERIOD_LOCKS', true, 'test')
    const sup = (await call('POST', '/suppliers', { name: 'Поставщик-3' })).j.id
    const item = (await call('POST', '/stock/items', { name: 'Сливки', kind: 'raw', unit: 'l' })).j.id
    const inv = await call('POST', '/purchases/invoices', { supplierId: sup, storeUuid: S, invoiceDate: '2026-11-15', lines: [{ stockItemId: item, qty: 2, unitCostKop: 100 }] })
    expect(inv.s).toBe(201)
    const lineId = Number((db.prepare('SELECT id FROM purchase_invoice_lines WHERE invoice_id=?').get(inv.j.id) as { id: number }).id)
    lockPeriod(db as never, { storeUuid: S, dateFrom: '2026-11-01', dateTo: '2026-11-30', reason: 'test', by: 'test' })
    expect((await call('POST', `/purchases/invoices/${inv.j.id}/acceptances`, { lines: [{ invoiceLineId: lineId, qty: 1 }] })).s).toBe(423)
    setFeatureFlag(db, 'FEATURE_PERIOD_LOCKS', false, 'test')
  })

  it('handles expired offers, expired passes and duplicate redemptions', async () => {
    ensureOffersTables(db as never)
    ensureSubscriptionTables(db as never)
    ensureGiftCardTable(db as never)
    const t = now()
    const uid = 990001
    db.prepare(`INSERT INTO offers(id,code,title,discount_type,value,min_amount_rub,max_per_user,active,created_at) VALUES(?,?,?,?,?,?,?,1,?)`)
      .run(9901, 'exp-9901', 'Истёкший', 'percent', 10, 0, 1, t)
    db.prepare(`INSERT INTO customer_offers(user_id,offer_id,claim_code,status,claimed_at,expires_at) VALUES(?,?,?,'claimed',?,?)`)
      .run(uid, 9901, 'off_expired_9901', t, t - 10)
    expect(redeemOffer(db as never, 'off_expired_9901', null, null)).toEqual({ ok: false, error: 'expired' })
    db.prepare(`INSERT INTO offers(id,code,title,discount_type,value,min_amount_rub,max_per_user,active,created_at) VALUES(?,?,?,?,?,?,?,1,?)`)
      .run(9902, 'ok-9902', 'Активный', 'percent', 10, 0, 1, t)
    db.prepare(`INSERT INTO customer_offers(user_id,offer_id,claim_code,status,claimed_at,expires_at) VALUES(?,?,?,'claimed',?,?)`)
      .run(uid, 9902, 'off_ok_9902', t, t + 3600)
    expect(redeemOffer(db as never, 'off_ok_9902', null, null).ok).toBe(true)
    expect(redeemOffer(db as never, 'off_ok_9902', null, null)).toEqual({ ok: false, error: 'already_used' })

    db.prepare(`INSERT INTO subscription_plans(id,code,title,price_rub,period_days,drinks_limit,daily_limit,active,created_at) VALUES(?,?,?,?,?,?,?,1,?)`)
      .run(9903, 'exp-pass-9903', 'Пасс', 0, 30, 2, 1, t)
    db.prepare(`INSERT INTO customer_subscriptions(id,user_id,plan_id,status,payment_ref,started_at,current_period_end,auto_renew,created_at,updated_at) VALUES(?,?,?,'active',?,?,?,1,?,?)`)
      .run('sub-exp-9903', uid, 9903, 'pass_expired_9903', t - 100, t - 10, t - 100, t)
    expect(redeemSubscription(db as never, 'pass_expired_9903', null, null)).toEqual({ ok: false, error: 'expired' })
    db.prepare(`INSERT INTO customer_subscriptions(id,user_id,plan_id,status,payment_ref,started_at,current_period_end,auto_renew,created_at,updated_at) VALUES(?,?,?,'active',?,?,?,1,?,?)`)
      .run('sub-ok-9904', uid, 9903, 'pass_ok_9904', t, t + 3600, t, t)
    expect(redeemSubscription(db as never, 'pass_ok_9904', null, null).ok).toBe(true)
    expect(redeemSubscription(db as never, 'pass_ok_9904', null, null)).toEqual({ ok: false, error: 'daily_limit' })

    db.prepare(`INSERT INTO gift_cards(id,code,sender_user_id,amount_rub,status,created_at,expires_at,updated_at) VALUES(?,?,?,?,'active',?,?,?)`)
      .run('gift-exp', 'gift_exp_9905', uid, 500, t - 100, t - 10, t)
    expect(redeemGiftCard(db as never, 'gift_exp_9905', null, null)).toEqual({ ok: false, error: 'expired' })
    db.prepare(`INSERT INTO gift_cards(id,code,sender_user_id,amount_rub,status,created_at,expires_at,updated_at) VALUES(?,?,?,?,'active',?,?,?)`)
      .run('gift-ok', 'gift_ok_9906', uid, 500, t, t + 3600, t)
    expect(redeemGiftCard(db as never, 'gift_ok_9906', null, null).ok).toBe(true)
    expect(redeemGiftCard(db as never, 'gift_ok_9906', null, null)).toEqual({ ok: false, error: 'already_redeemed' })
  })

  it('selects the best offer and normalizes auto-benefit kinds (BIZ-010/017)', async () => {
    ensureOffersTables(db as never)
    const t = now()
    const uid = 990002
    for (const [id, code, value] of [[9911, 'small-9911', 5], [9912, 'big-9912', 25]] as const) {
      db.prepare(`INSERT INTO offers(id,code,title,discount_type,value,min_amount_rub,max_per_user,active,created_at) VALUES(?,?,?,?,?,?,?,1,?)`)
        .run(id, code, code, 'percent', value, 0, 1, t)
      db.prepare(`INSERT INTO customer_offers(user_id,offer_id,claim_code,status,claimed_at) VALUES(?,?,?,'claimed',?)`)
        .run(uid, id, `off_${code}`, t)
    }
    const best = benefitInternals.autoBenefitFor(db as never, uid, [], 1000)
    expect(best?.kind).toBe('offer')
    expect(best?.amountRub).toBe(250)
    expect(parseBenefit(JSON.stringify({ kind: 'pass', title: 'Пасс', amountRub: 100 }))?.kind).toBe('gift')
    expect(parseBenefit(JSON.stringify({ kind: 'offer', title: 'Оффер', amountRub: 100 }))?.kind).toBe('voucher')
  })

  it('marks a second successful payment as refund_needed (BIZ-009)', async () => {
    ensurePreorderTables(db as never)
    ensurePaymentTables(db as never)
    const t = now()
    const orderId = 'order-dup-9907'
    db.prepare(`INSERT INTO preorders(id, short_code, store_id, status, guest_user_id, estimate_total, currency, expires_at, created_at, updated_at, payment_method, payment_status, payment_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(orderId, 'DUP99', 1, 'accepted', 990003, 250, 'RUB', t + 3600, t, t, 'online', 'paid', 'yk-primary')
    db.prepare(`INSERT INTO preorder_payments(payment_id,order_id,status,amount,paid_amount,confirmation_url,idempotence_key,raw,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run('yk-primary', orderId, 'succeeded', 250, 250, null, 'k1', null, t, t)
    db.prepare(`INSERT INTO preorder_payments(payment_id,order_id,status,amount,paid_amount,confirmation_url,idempotence_key,raw,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run('yk-second', orderId, 'pending', 250, null, 'https://pay', 'k2', null, t, t)
    const payment = { id: 'yk-second', status: 'succeeded', paid: true, amount: { value: '250.00', currency: 'RUB' }, metadata: { orderId } } as never
    const res = applyPaymentResult(db as never, payment)
    expect(res).toEqual({ orderId, outcome: 'failed', reason: 'duplicate_payment' })
    expect((db.prepare('SELECT status FROM preorder_payments WHERE payment_id=?').get('yk-second') as { status: string }).status).toBe('refund_needed')
    expect((db.prepare('SELECT payment_status FROM preorders WHERE id=?').get(orderId) as { payment_status: string }).payment_status).toBe('paid')
  })
})

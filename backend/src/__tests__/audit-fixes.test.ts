import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
const dir = mkdtempSync(join(tmpdir(), 'sc-audit-fixes-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.LOYALTY_BONUS_MODE = '1'
const { app } = await import('../app')
const { db } = await import('../db')
const { wishRuleFor, storeIdForUuid } = await import('../modules/staff/service')
const { benefitAvailable } = await import('../modules/orders/benefit')
const { ensureCard } = await import('../modules/loyalty/proof')
const { parseAmountRub } = await import('../modules/payments/yookassa')

describe('audit fixes 2026-12-14', () => {
  it('F-06/F-17: wish rule scoped by store; unknown uuid does not fallback to first store', () => {
    const a = Number(db.prepare("INSERT INTO stores(name,address) VALUES('A','x')").run().lastInsertRowid)
    const b = Number(db.prepare("INSERT INTO stores(name,address) VALUES('B','y')").run().lastInsertRowid)
    db.prepare("INSERT INTO staff_wish_rules(store_id,store_uuid,target_month,period_label,closes_label,limit_days,can_edit) VALUES(NULL,'store-a','2026-12','Период','Закрытие',5,1)").run()
    db.prepare("INSERT INTO staff_wish_rules(store_id,store_uuid,target_month,period_label,closes_label,limit_days,can_edit) VALUES(?,?, '2026-12','Период B','Закрытие B',3,0)").run(b, 'store-b')
    db.prepare("INSERT INTO staff_wish_rules(store_id,store_uuid,target_month,period_label,closes_label,limit_days,can_edit) VALUES(?,NULL, '2026-12','Период A2','Закрытие A2',2,1)").run(a)
    expect(wishRuleFor('store-a', a, '2026-12')?.limitDays).toBe(5)
    expect(wishRuleFor('store-b', b, '2026-12')?.limitDays).toBe(3)
    expect(wishRuleFor('store-a-missing', a, '2026-12')?.limitDays).toBe(2)
    expect(wishRuleFor('store-c', null, '2026-12')).toBeUndefined()
    expect(storeIdForUuid('unknown-store')).toBeNull()
  })

  it('F-08: bonus mode hides gift', () => {
    const id = Number(db.prepare("INSERT INTO users(nickname,phone,invite_code,created_at) VALUES('b','+70000000001','BONUS1',1)").run().lastInsertRowid)
    ensureCard(id)
    db.prepare('UPDATE cards SET paid_total=5 WHERE user_id=?').run(id)
    expect(benefitAvailable(db as never, id).gift).toBe(false)
  })

  it('F-24: reserveForOrder replaces orphan active reservation without unique crash', async () => {
    const { reserveForOrder } = await import('../modules/orders/benefit')
    const id = Number(db.prepare("INSERT INTO users(nickname,phone,invite_code,created_at) VALUES('r','+70000000002','RES1',1)").run().lastInsertRowid)
    ensureCard(id)
    const first = reserveForOrder(db as never, { userId: id, storeId: 1, benefit: { kind: 'cashback', title: 'Кэшбэк', amountRub: 100 }, total: 100 })
    expect(first).toBeTruthy()
    const second = reserveForOrder(db as never, { userId: id, storeId: 1, benefit: { kind: 'cashback', title: 'Кэшбэк', amountRub: 50 }, total: 50 })
    expect(second).toBeTruthy()
    expect(second).not.toBe(first)
  })

  it('F-12: unreadable/empty amount is null, not zero', () => {
    expect(parseAmountRub('')).toBeNull()
    expect(parseAmountRub('abc')).toBeNull()
    expect(parseAmountRub('-1')).toBeNull()
    expect(parseAmountRub('300.00')).toBe(300)
  })

  it('F-22: fake JPEG is rejected by signature check', async () => {
    const fd = new FormData()
    fd.append('file', new File([new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')], 'fake.jpg', { type: 'image/jpeg' }))
    const res = await app.request('/api/admin/upload', {
      method: 'POST',
      headers: { 'X-Admin-Token': 'test-admin' },
      body: fd,
    })
    expect(res.status).toBe(400)
  })
})

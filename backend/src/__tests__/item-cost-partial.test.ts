import { describe, expect, it } from 'vitest'
import { db } from '../db'
import { itemCostKop } from '../modules/admin/itemCost'

describe('itemCostKop uses actual purchase_in movements', () => {
  it('weights partial receipts and does not double count posted invoices', () => {
    const t = Date.now()
    const id = Number(db.prepare(`INSERT INTO stock_items(name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,?,?,?)`).run(`Частичная цена ${t}`, 'raw', 'kg', 1, t, t).lastInsertRowid)
    const ins = db.prepare(`INSERT INTO stock_movements(stock_item_id, store_uuid, qty, kind, doc_type, doc_id, unit_cost_kop, cogs_kop, created_at) VALUES(?,?,?,?,?,?,?,?,?)`)
    ins.run(id, 'store-cost', 4, 'purchase_in', 'purchase_acceptance', 'a-'+t, 10000, 40000, t - 2000)
    ins.run(id, 'store-cost', 6, 'purchase_in', 'purchase_acceptance', 'b-'+t, 20000, 120000, t - 1000)
    const cost = itemCostKop(db, id, { at: t, storeUuid: 'store-cost' })
    expect(cost.source).toBe('invoice')
    expect(cost.costKop).toBe(16000)
  })
})

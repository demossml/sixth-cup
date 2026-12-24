import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db'
import { setFeatureFlag } from '../lib/featureFlags'
import { applyStockForDocument } from '../integrations/evotor/processing/StockHandler'
import { admin, createItem, createSupplier, paybackDoc, productWithNorm, receive, sellDoc } from './wh-helpers'

const STORE = 'watch-wave-store-1'
const STORE2 = 'watch-wave-store-2'

function store(uuid: string, name: string) {
  db.prepare(`INSERT INTO evotor_stores(store_uuid, name, updated_at) VALUES(?,?,?) ON CONFLICT(store_uuid) DO NOTHING`).run(uuid, name, Date.now())
}

beforeEach(() => {
  store(STORE, 'Wave store 1')
  store(STORE2, 'Wave store 2')
  setFeatureFlag(db, 'FEATURE_STOCK_TRANSFERS', true, 'test')
  setFeatureFlag(db, 'FEATURE_STOCK_WRITEOFF_ACTS', true, 'test')
})

describe('stock math audit regressions', () => {
  it('stock items store filter does not mix another store', async () => {
    const item = await createItem('Wave item ' + Date.now(), 'g')
    await receive(await createSupplier('Wave supplier a'), [{ stockItemId: item, qty: 10, unitCostKop: 100 }], { storeUuid: STORE })
    await receive(await createSupplier('Wave supplier b'), [{ stockItemId: item, qty: 5, unitCostKop: 100 }], { storeUuid: STORE2 })
    const r = await admin('GET', `/stock/items?storeUuid=${STORE}`)
    const row = r.json.items.find((x: { id: number }) => x.id === item)
    expect(row.expectedQty).toBe(10)
    expect(row.batchQtyLeft).toBe(10)
  })

  it('transfer preserves expiry, lot and source cost per batch', async () => {
    const item = await createItem('Wave transfer item ' + Date.now(), 'g')
    const exp = Date.now() + 86_400_000
    await receive(await createSupplier('Wave transfer supplier'), [{ stockItemId: item, qty: 10, unitCostKop: 1234 }], { storeUuid: STORE, expiresAt: exp })
    db.prepare(`UPDATE stock_batches SET lot_code='LOT-WAVE' WHERE stock_item_id=? AND store_uuid=?`).run(item, STORE)
    const draft = await admin('POST', '/stock/transfers', { fromStoreUuid: STORE, toStoreUuid: STORE2, lines: [{ stockItemId: item, qty: 4 }] })
    expect(draft.status).toBe(201)
    const posted = await admin('POST', `/stock/transfers/${draft.json.transferId}/post`)
    expect(posted.status).toBe(200)
    const dst = db.prepare(`SELECT expires_at AS expiresAt, lot_code AS lotCode, unit_cost_kop AS unitCostKop FROM stock_batches WHERE stock_item_id=? AND store_uuid=?`).get(item, STORE2) as { expiresAt: number | null; lotCode: string | null; unitCostKop: number }
    expect(dst.expiresAt).toBe(exp)
    expect(dst.lotCode).toBe('LOT-WAVE')
    expect(dst.unitCostKop).toBe(1234)
  })

  it('draft writeoff post rejects shortage instead of creating negative stock', async () => {
    const item = await createItem('Wave shortage item ' + Date.now(), 'g')
    const draft = await admin('POST', '/stock/writeoffs/draft', { storeUuid: STORE, reason: 'spoilage', lines: [{ stockItemId: item, qty: 5 }] })
    expect(draft.status).toBe(201)
    const posted = await admin('POST', `/stock/writeoffs/${draft.json.writeoffId}/post`)
    expect(posted.status).toBe(400)
    const row = db.prepare(`SELECT COUNT(*) AS n FROM stock_movements WHERE stock_item_id=?`).get(item) as { n: number }
    expect(row.n).toBe(0)
  })

  it('PAYBACK stores unit cost and cogs on sale_back movement', async () => {
    const item = await createItem('Wave payback item ' + Date.now(), 'g')
    await receive(await createSupplier('Wave payback supplier'), [{ stockItemId: item, qty: 100, unitCostKop: 1000 }], { storeUuid: STORE })
    const commodity = 'wave-commodity-' + Date.now()
    await productWithNorm(99001, commodity, STORE, item, 10)
    const sell = sellDoc('wave-sell-' + Date.now(), [{ commodityUuid: commodity, qty: 1 }])
    const sellId = String(sell.uuid)
    applyStockForDocument(db, STORE, sell)
    const payback = paybackDoc('wave-payback-' + Date.now(), sellId, [{ commodityUuid: commodity, qty: 1 }])
    applyStockForDocument(db, STORE, payback)
    const row = db.prepare(`SELECT unit_cost_kop AS unitCostKop, cogs_kop AS cogsKop FROM stock_movements WHERE stock_item_id=? AND kind='sale_back' ORDER BY id DESC LIMIT 1`).get(item) as { unitCostKop: number | null; cogsKop: number | null }
    expect(row.unitCostKop).toBe(1000)
    expect(row.cogsKop).toBe(10000)
  })
})

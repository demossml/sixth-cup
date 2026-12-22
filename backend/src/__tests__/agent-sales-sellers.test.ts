import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-agent-sales-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
const { app } = await import('../app')
const { db } = await import('../db')

const STORE = 'store-sales-1'
const now = Date.now()
const closedAt = Date.parse('2026-12-17T10:00:00Z')
const prevMonth = Date.parse('2026-11-17T10:00:00Z')
db.prepare(`INSERT INTO stores(id, name, address, timezone) VALUES(1, 'Продажи', 'addr', 'Europe/Moscow')`).run()
db.prepare(`INSERT INTO evotor_stores(store_uuid, name, address, local_store_id, updated_at) VALUES(?,?,?,?,?)`).run(STORE, 'Продажи', 'addr', 1, now)

const ivanId = Number(db.prepare(`INSERT INTO staff_members(name, role, active, store_uuid, evotor_employee_uuid, created_at) VALUES('Иван','Бариста',1,?,?,?)`).run(STORE, 'emp-1', now).lastInsertRowid)
const mariaId = Number(db.prepare(`INSERT INTO staff_members(name, role, active, store_uuid, evotor_employee_uuid, created_at) VALUES('Мария','Бариста',1,?,?,?)`).run(STORE, 'emp-2', now).lastInsertRowid)
const olegId = Number(db.prepare(`INSERT INTO staff_members(name, role, active, store_uuid, created_at) VALUES('Олег','Бариста',1,?,?)`).run(STORE, now).lastInsertRowid)
db.prepare(`INSERT INTO staff_device_link(device_uuid, staff_id, updated_at) VALUES('dev-oleg', ?, ?)`).run(olegId, now)

const desserts = Number(db.prepare(`INSERT INTO categories(name, created_at, updated_at) VALUES('Десерты', ?, ?)`).run(now, now).lastInsertRowid)
const pastries = Number(db.prepare(`INSERT INTO categories(name, created_at, updated_at) VALUES('Выпечка', ?, ?)`).run(now, now).lastInsertRowid)
const drinks = Number(db.prepare(`INSERT INTO categories(name, created_at, updated_at) VALUES('Напитки', ?, ?)`).run(now, now).lastInsertRowid)
const cheesecake = Number(db.prepare(`INSERT INTO products(name, price, category_id) VALUES('Чизкейк', 300, ?)`).run(desserts).lastInsertRowid)
const croissant = Number(db.prepare(`INSERT INTO products(name, price, category_id) VALUES('Круассан', 500, ?)`).run(pastries).lastInsertRowid)
const cappuccino = Number(db.prepare(`INSERT INTO products(name, price, category_id) VALUES('Капучино', 400, ?)`).run(drinks).lastInsertRowid)

const insReceipt = db.prepare(`INSERT INTO sales_receipts(store_uuid,doc_id,type,sign,closed_at,local_day,local_hour,local_dow,net_kop,discount_kop,qty,cups,lines,device_uuid,session_id,card_id,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,0,?,?,1,?,?,?,?)`)
const receipt = (docId: string, type: 'SELL' | 'PAYBACK', netKop: number, opts: { cardId?: string | null; device?: string | null; session?: string | null; at?: number; day?: string } = {}) => {
  const at = opts.at ?? closedAt
  const day = opts.day ?? '2026-12-17'
  insReceipt.run(STORE, docId, type, type === 'SELL' ? 1 : -1, at, day, 13, 4, netKop, 1, 1, opts.device ?? null, opts.session ?? null, opts.cardId ?? null, now)
}
const insOp = db.prepare(`INSERT INTO cash_operations(store_uuid,doc_id,session_id,type,occurred_at,local_day,local_hour,employee_uuid,employee_name_snapshot,total_kop,cash_kop,card_kop,other_kop,unknown_kop,created_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,0,?,?)`)
const operation = (docId: string, type: 'SELL' | 'PAYBACK', employeeUuid: string | null, employeeName: string | null, total: number, cash: number, card: number, opts: { session?: string; day?: string; at?: number } = {}) => {
  insOp.run(STORE, docId, opts.session ?? null, type, opts.at ?? closedAt, opts.day ?? '2026-12-17', 13, employeeUuid, employeeName, total, cash, card, now, now)
}
const insLine = db.prepare(`INSERT INTO sales_lines(store_uuid,doc_id,product_id,evotor_product_uuid,name_snapshot,qty,sum_kopecks,closed_at,unit_price_kop,discount_kop,local_day)
  VALUES(?,?,?,?,?,?,?,?,?,0,?)`)
const line = (docId: string, productId: number, evotorUuid: string, name: string, qty: number, sumKop: number) => {
  insLine.run(STORE, docId, productId, evotorUuid, name, qty, sumKop, closedAt, Math.abs(sumKop), '2026-12-17')
}

// Иван: продажа 1000 ₽ с картой лояльности, оплата картой 700 ₽ + наличные 300 ₽; возврат 200 ₽ по карте.
receipt('sale-1', 'SELL', 100000, { cardId: 'card-1', session: 'sess-1' })
operation('sale-1', 'SELL', 'emp-1', 'Иван', 100000, 30000, 70000, { session: 'sess-1' })
line('sale-1', cheesecake, 'p-cheesecake', 'Чизкейк', 2, 60000)
line('sale-1', cappuccino, 'p-cappuccino', 'Капучино', 1, 40000)
receipt('refund-1', 'PAYBACK', -20000, { cardId: 'card-1', session: 'sess-1' })
operation('refund-1', 'PAYBACK', 'emp-1', 'Иван', -20000, 0, -20000, { session: 'sess-1' })
line('refund-1', cheesecake, 'p-cheesecake', 'Чизкейк', -1, -20000)

// Мария: продажа 500 ₽ без карты лояльности, наличные.
receipt('sale-2', 'SELL', 50000, { session: 'sess-1' })
operation('sale-2', 'SELL', 'emp-2', 'Мария', 50000, 50000, 0, { session: 'sess-1' })
line('sale-2', croissant, 'p-croissant', 'Круассан', 1, 50000)

// Олег: нет employee_uuid в кассовом документе, определяется по привязке кассы к сотруднику.
receipt('sale-3', 'SELL', 30000, { device: 'dev-oleg' })
line('sale-3', cappuccino, 'p-cappuccino', 'Капучино', 1, 30000)

// Без продавца: должен попасть в unattributed, а не в рейтинг.
receipt('sale-4', 'SELL', 10000)
line('sale-4', cappuccino, 'p-cappuccino', 'Капучино', 1, 10000)

// Новые карты: Иван выдал 2, Мария 1, одна карта без продавца (PWA).
const insCard = db.prepare(`INSERT INTO card_issuances(user_id, card_id, created_at, store_uuid, employee_uuid, staff_id, device_uuid, source, is_guest_card)
  VALUES(?,?,?,?,?,?,?,?,0)`)
insCard.run(1001, 'card-1', closedAt, STORE, 'emp-1', ivanId, 'dev-1', 'kassa_apk')
insCard.run(1002, 'card-2', closedAt, STORE, 'emp-1', ivanId, 'dev-1', 'kassa_apk')
insCard.run(1003, 'card-3', closedAt, STORE, 'emp-2', mariaId, 'dev-2', 'kassa_apk')
insCard.run(1004, 'card-4', closedAt, STORE, null, null, null, 'pwa')
// Повторная запись той же карты и карта, выданная до периода, не должны увеличивать новые карты.
insCard.run(1001, 'card-1', closedAt, STORE, 'emp-1', ivanId, 'dev-1', 'kassa_apk')
const oldUser = Number(db.prepare(`INSERT INTO users(phone, nickname, invite_code, created_at) VALUES(?,?,?,?)`).run('+79990000000', 'Старый гость', 'OLD-1', closedAt - 86_400_000 * 40).lastInsertRowid)
insCard.run(oldUser, 'card-old', closedAt - 86_400_000 * 40, STORE, 'emp-1', ivanId, 'dev-1', 'kassa_apk')
const oldUser2 = Number(db.prepare(`INSERT INTO users(phone, nickname, invite_code, created_at) VALUES(?,?,?,?)`).run('+79990000001', 'Старый гость 2', 'OLD-2', closedAt - 86_400_000 * 40).lastInsertRowid)
insCard.run(oldUser2, 'card-old-2', closedAt, STORE, 'emp-1', ivanId, 'dev-1', 'kassa_apk')

// Другой месяц — не должен попасть в декабрьский отчёт.
receipt('sale-nov', 'SELL', 99900, { at: prevMonth, day: '2026-11-17' })
operation('sale-nov', 'SELL', 'emp-1', 'Иван', 99900, 99900, 0, { at: prevMonth, day: '2026-11-17' })

type SellerRow = {
  rank?: number
  sellerKey: string
  sellerName: string
  salesCount: number
  shiftsCount?: number
  itemsQtyPerShift?: number
  dessertQtyPerShift?: number
  newCardsPerShift?: number
  sellRevenuePerShiftRub?: number
  totalSalesKop: number
  totalSalesRub: number
  dessertQty: number
  dessertSalesKop: number
  cardSalesCount: number
  cardSalesKop: number
  bankCardSalesKop: number
  cashSalesKop: number
  refundKop: number
  avgCheckKop: number
  itemsQty?: number
  positionsCount?: number
  itemsPerCheck?: number
  dessertPositionsCount?: number
  checksWithDessert?: number
  newCardsAttributedCount?: number
  newCardsUnattributedCount?: number
}
type SalesResponse = {
  storeUuid: string
  month: string
  sellers: SellerRow[]
  unattributed: SellerRow | null
  totals: SellerRow
  attributionCoveragePct: number
  newCardsAttributedCount?: number
  newCardsUnattributedCount?: number
}
type TokenResponse = { token: string }
type CallResult<T> = { status: number; body: T }
const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const call = async <T = Record<string, unknown>>(method: string, path: string, body: unknown, headers: Record<string, string> = H): Promise<CallResult<T>> => {
  const r = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as T }
}

describe('agent sales sellers rating', () => {
  it('builds seller rating with total, dessert, loyalty-card and bank-card sales', async () => {
    const tok = await call<TokenResponse>('POST', '/api/admin/agent/tokens', { name: 'Sales агент', storeUuids: [STORE], scopes: ['sales:read', 'stores:read'] })
    expect(tok.status).toBe(201)
    const AH = { Authorization: `Bearer ${tok.body.token}`, 'content-type': 'application/json' }

    const res = await call<SalesResponse>('GET', `/api/agent/v1/sales/sellers?storeUuid=${STORE}&month=2026-12`, undefined, AH)
    expect(res.status).toBe(200)
    expect(res.body.storeUuid).toBe(STORE)
    expect(res.body.month).toBe('2026-12')
    expect(res.body.sellers.map((s) => s.sellerName)).toEqual(['Иван', 'Мария', 'Олег'])
    expect(res.body.sellers.map((s) => s.rank)).toEqual([1, 2, 3])

    const ivan = res.body.sellers[0]
    expect(ivan.salesCount).toBe(1)
    expect(ivan.totalSalesKop).toBe(80000)
    expect(ivan.totalSalesRub).toBe(800)
    expect(ivan.dessertQty).toBe(1)
    expect(ivan.dessertSalesKop).toBe(40000)
    expect(ivan.cardSalesCount).toBe(1)
    expect(ivan.cardSalesKop).toBe(80000)
    expect(ivan.bankCardSalesKop).toBe(50000)
    expect(ivan.cashSalesKop).toBe(30000)
    expect(ivan.refundKop).toBe(20000)
    expect(ivan.avgCheckKop).toBe(100000)
    expect(ivan.itemsQty).toBe(2)
    expect(ivan.positionsCount).toBe(1)
    expect(ivan.itemsPerCheck).toBe(2)
    expect(ivan.dessertQty).toBe(1)
    expect(ivan.dessertPositionsCount).toBe(0)
    expect(ivan.checksWithDessert).toBe(1)
    expect(ivan.newCardsAttributedCount).toBe(2)
    expect(ivan.shiftsCount).toBe(1)
    expect(ivan.dessertQtyPerShift).toBe(1)
    expect(ivan.newCardsPerShift).toBe(2)
    expect(ivan.sellRevenuePerShiftRub).toBe(1000)

    const maria = res.body.sellers[1]
    expect(maria.totalSalesKop).toBe(50000)
    expect(maria.dessertQty).toBe(1)
    expect(maria.dessertSalesKop).toBe(50000)
    expect(maria.cardSalesKop).toBe(0)
    expect(maria.itemsQty).toBe(1)
    expect(maria.newCardsAttributedCount).toBe(1)
    expect(maria.shiftsCount).toBe(1)
    expect(maria.dessertQtyPerShift).toBe(1)

    const oleg = res.body.sellers[2]
    expect(oleg.sellerKey).toBe(`staff:${olegId}`)
    expect(oleg.totalSalesKop).toBe(30000)
    expect(oleg.dessertSalesKop).toBe(0)

    expect(res.body.unattributed?.totalSalesKop).toBe(10000)
    expect(res.body.totals.totalSalesKop).toBe(170000)
    expect(res.body.totals.salesCount).toBe(4)
    expect(res.body.totals.dessertSalesKop).toBe(90000)
    expect(res.body.totals.cardSalesKop).toBe(80000)
    expect(res.body.totals.bankCardSalesKop).toBe(50000)
    expect(res.body.totals.itemsQty).toBe(5)
    expect(res.body.totals.dessertQty).toBe(2)
    expect(res.body.newCardsAttributedCount).toBe(3)
    expect(res.body.newCardsUnattributedCount).toBe(1)
    expect(res.body.attributionCoveragePct).toBeCloseTo(94.1, 1)
    expect(ivan.sellerKey).not.toBe(`staff:${ivanId}`)
    expect(maria.sellerKey).not.toBe(`staff:${mariaId}`)
  })

  it('rejects a token without sales/timesheet scope and a foreign store', async () => {
    const weak = await call<TokenResponse>('POST', '/api/admin/agent/tokens', { name: 'Только stores', storeUuids: [STORE], scopes: ['stores:read'] })
    expect(weak.status).toBe(201)
    const weakRes = await call('GET', `/api/agent/v1/sales/sellers?storeUuid=${STORE}`, undefined, { Authorization: `Bearer ${weak.body.token}` })
    expect(weakRes.status).toBe(403)

    const tok = await call<TokenResponse>('POST', '/api/admin/agent/tokens', { name: 'Sales агент 2', storeUuids: [STORE], scopes: ['sales:read'] })
    const foreign = await call('GET', `/api/agent/v1/sales/sellers?storeUuid=other`, undefined, { Authorization: `Bearer ${tok.body.token}` })
    expect(foreign.status).toBe(403)
  })

  it('serves admin sellers report and PDF exports', async () => {
    const adminRes = await call<SalesResponse>('GET', `/api/admin/analytics/v2/sellers?storeUuid=${STORE}&from=2026-12-01&to=2026-12-31`, undefined, H)
    expect(adminRes.status).toBe(200)
    expect(adminRes.body.sellers[0].newCardsAttributedCount).toBe(2)

    const csv = await app.request(`/api/admin/analytics/v2/sellers/export?storeUuid=${STORE}&from=2026-12-01&to=2026-12-31&format=csv`, { headers: H })
    expect(csv.status).toBe(200)
    expect(await csv.text()).toContain('Продавец')

    const pdf = await app.request(`/api/admin/analytics/v2/sellers/export?storeUuid=${STORE}&from=2026-12-01&to=2026-12-31&format=pdf`, { headers: H })
    expect(pdf.status).toBe(200)
    expect(pdf.headers.get('content-type')).toContain('application/pdf')
    const pdfBytes = new Uint8Array(await pdf.arrayBuffer())
    expect(String.fromCharCode(...pdfBytes.slice(0, 4))).toBe('%PDF')

    for (const tab of ['overview', 'peaks', 'menu', 'guests', 'stores', 'cash', 'stock', 'quality', 'sellers']) {
      const allPdf = await app.request(`/api/admin/analytics/v2/export/pdf?tab=${tab}&stores=${STORE}&preset=7d`, { headers: H })
      expect(allPdf.status, tab).toBe(200)
      expect(allPdf.headers.get('content-type'), tab).toContain('application/pdf')
    }
  })
})

/**
 * Аналитика v2, серия «A»: маржа, гости, чеки, сохранённые представления, цели и сигналы.
 * Проверяем не только 200, но и цифры: маржу считаем от себестоимости техкарты.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db'
import { ingestSalesDocument } from '../modules/admin/analyticsV2/ingest'
import { admin } from './wh-helpers'

const now = Date.now()
const HOUR = 3_600_000

async function createItem(name: string, costKop: number) {
  const r = await admin('POST', '/stock/items', { name, kind: 'raw', unit: 'g' })
  const id = Number(r.json.item?.id ?? r.json.id)
  await admin('PUT', `/cost/items/${id}`, { manualCostRub: costKop / 100 })
  return id
}

async function createCard(name: string, lineCostKop: number) {
  const item = await createItem(`Сырьё ${name}`, lineCostKop)
  const t = Date.now()
  const productId = Number(
    db
      .prepare(`INSERT INTO products(name, price, available, created_at, updated_at) VALUES(?,?,1,?,?)`)
      .run(`${name} (товар)`, 0, t, t).lastInsertRowid,
  )
  const r = await admin('POST', '/cost/tech-cards', {
    name,
    kind: 'dish',
    outputQty: 1,
    productId,
    retailPriceRub: 300,
    lines: [{ stockItemId: item, qtyBrutto: 1 }],
  })
  expect(r.status).toBe(200)
  const id = r.json.card.id as number
  db.prepare(`UPDATE tech_cards SET status='active' WHERE id=?`).run(id)
  return id
}

const sell = (
  id: string,
  opts: { type?: 'SELL' | 'PAYBACK'; qty?: number; price?: number; at?: number; card?: string; name?: string } = {},
) => {
  const qty = opts.qty ?? 1
  const price = opts.price ?? 150
  const sum = qty * price
  return {
    uuid: id,
    type: opts.type ?? 'SELL',
    closeDate: opts.at ?? now - HOUR,
    closeSum: `${sum}.00`,
    transactions: [
      {
        type: 'REGISTER_POSITION',
        commodityUuid: 'p-margin',
        commodityName: opts.name ?? 'Маржа тест',
        quantity: qty,
        price,
        sum,
        resultSum: sum,
      },
    ],
    ...(opts.card ? { extras: { sc: { v: 2, c: opts.card } } } : {}),
  }
}

beforeEach(() => {
  db.prepare(`DELETE FROM sales_lines`).run()
  db.prepare(`DELETE FROM sales_receipts`).run()
  db.prepare(`DELETE FROM analytics_settings`).run()
})

describe('A1: маржа по позициям', () => {
  it('себестоимость берётся из техкарты, выручка — из фактов чеков', async () => {
    await createCard('Маржа тест', 1000) // 10 ₽ себестоимость единицы
    ingestSalesDocument(db, 'S1', sell('m1', { qty: 2, price: 300 }))
    const r = await admin('GET', '/analytics/v2/margin?preset=7d&limit=50')
    expect(r.status).toBe(200)
    const row = r.json.rows.find((x: any) => x.name === 'Маржа тест')
    expect(row).toBeTruthy()
    expect(row.revenue).toBe(60000) // 2 × 300 ₽
    expect(row.cost).toBe(2000) // 2 × 10 ₽
    expect(row.profit).toBe(58000)
    expect(row.marginPct).toBe(96.7)
    expect(r.json.totals.costCoveragePct).toBe(100)
  })

  it('позиции без техкарты не выдумывают себестоимость — они в отдельном списке', async () => {
    ingestSalesDocument(db, 'S1', sell('m2', { name: 'Без карты' }))
    const r = await admin('GET', '/analytics/v2/margin?preset=7d')
    expect(r.json.totals.costCoveragePct).toBe(0)
    expect(r.json.totals.cost).toBe(0)
    expect(r.json.rowsWithoutCost.some((x: any) => x.name === 'Без карты')).toBe(true)
  })
})

describe('A2: гости', () => {
  it('считает карты, новых и вернувшихся, долю чеков с картой', async () => {
    ingestSalesDocument(db, 'S1', sell('c1', { card: 'CARD-0001', at: now - 3 * HOUR }))
    ingestSalesDocument(db, 'S1', sell('c2', { card: 'CARD-0001', at: now - 2 * HOUR }))
    ingestSalesDocument(db, 'S1', sell('c3', { card: 'CARD-0002', at: now - 1 * HOUR }))
    ingestSalesDocument(db, 'S1', sell('c4', { at: now - 1 * HOUR }))
    const r = await admin('GET', '/analytics/v2/customers?preset=7d')
    expect(r.status).toBe(200)
    expect(r.json.totals.receipts).toBe(4)
    expect(r.json.totals.receiptsWithCard).toBe(3)
    expect(r.json.totals.cards).toBe(2)
    expect(r.json.totals.newCards).toBe(2)
    expect(r.json.totals.repeatPct).toBe(50)
    expect(r.json.totals.identifiedPct).toBe(75)
    expect(r.json.byVisits.find((b: any) => b.label === '2 чека').value).toBe(1)
    // Карта в списке не раскрывается целиком.
    expect(r.json.top[0].cardMasked).toBe('•••• 0001')
  })
})

describe('A3: чеки', () => {
  it('список фильтруется по часу, карточка чека отдаёт позиции', async () => {
    const at = new Date(now).setHours(new Date(now).getHours() - 1, 0, 0, 0)
    ingestSalesDocument(db, 'S1', sell('r1', { qty: 2, price: 200, at, name: 'Латте чек' }))
    // Фильтр receipts работает по local_hour точки (бизнес-таймзона), а не по TZ сервера.
    const hour = Number((db.prepare(`SELECT local_hour AS h FROM sales_receipts WHERE doc_id=?`).get('r1') as { h: number }).h)
    const list = await admin('GET', `/analytics/v2/receipts?preset=today&hour=${hour}`)
    expect(list.status).toBe(200)
    expect(list.json.rows.length).toBeGreaterThan(0)
    const doc = list.json.rows[0]
    const one = await admin('GET', `/analytics/v2/receipt/${doc.storeUuid}/${doc.docId}`)
    expect(one.status).toBe(200)
    expect(one.json.lines[0].name).toBe('Латте чек')
    expect(one.json.lines[0].qty).toBe(2)
    expect(one.json.receipt.netKop).toBe(40000)
  })

  it('неизвестный чек — 404', async () => {
    expect((await admin('GET', '/analytics/v2/receipt/S1/nope')).status).toBe(404)
  })
})

describe('A5: представления и цели', () => {
  it('сохраняет, перезаписывает по имени, удаляет', async () => {
    await admin('PUT', '/analytics/v2/views', { name: 'Утро', query: 'preset=today&stores=S1' })
    await admin('PUT', '/analytics/v2/views', { name: 'Утро', query: 'preset=yesterday' })
    let r = await admin('GET', '/analytics/v2/views')
    expect(r.json.rows).toHaveLength(1)
    expect(r.json.rows[0].query).toBe('preset=yesterday')
    r = await admin('DELETE', '/analytics/v2/views?name=Утро')
    expect(r.json.rows).toHaveLength(0)
  })

  it('цели по выручке сохраняются в копейках, 0 снимает цель', async () => {
    expect((await admin('PUT', '/analytics/v2/goals', { dayRevenueKop: 5_000_00 })).json.dayRevenueKop).toBe(500000)
    expect((await admin('GET', '/analytics/v2/goals')).json.dayRevenueKop).toBe(500000)
    expect((await admin('PUT', '/analytics/v2/goals', { dayRevenueKop: 0 })).json.dayRevenueKop).toBe(null)
  })
})

describe('A6: сигналы', () => {
  it('возвраты больше 5% выручки — предупреждение', async () => {
    ingestSalesDocument(db, 'S1', sell('s1', { qty: 1, price: 1000 }))
    ingestSalesDocument(db, 'S1', sell('s2', { type: 'PAYBACK', qty: 1, price: 200 }))
    const r = await admin('GET', '/analytics/v2/alerts?preset=today')
    expect(r.status).toBe(200)
    const codes = r.json.rows.map((x: any) => x.code)
    expect(codes).toContain('refund_share')
    expect(r.json.rows.find((x: any) => x.code === 'refund_share').tab).toBe('pulse')
  })

  it('незакрытый сегодняшний день не даёт ложного «провала по дню»', async () => {
    // Четыре прошлых дня с тем же днём недели и большой выручкой, сегодня — мало.
    for (let w = 1; w <= 4; w++) {
      ingestSalesDocument(db, 'S1', sell(`w${w}`, { qty: 1, price: 1000, at: now - w * 7 * 86_400_000 }))
    }
    ingestSalesDocument(db, 'S1', sell('today-low', { qty: 1, price: 100 }))
    const r = await admin('GET', '/analytics/v2/alerts?preset=30d')
    expect(r.json.rows.map((x: any) => x.code)).not.toContain('day_drop')
  })

  it('без данных сигналов нет', async () => {
    const r = await admin('GET', '/analytics/v2/alerts?preset=today')
    expect(r.json.rows).toEqual([])
  })
})

/**
 * Рейтинг продавцов по продажам для Agent API.
 *
 * Источник: sales_receipts (факт чека), sales_lines + products/categories
 * (десерты), cash_operations (продавец и оплата банковской картой),
 * cash_shifts / staff_device_link / staff_members (fallback атрибуции).
 *
 * Важно: продажа с картой = карта лояльности 6.7 (sales_receipts.card_id).
 * Оплата банковской картой считается отдельно (bankCardSalesKop).
 */
import type Database from 'better-sqlite3'
import { getDayStartHour } from '../admin/analyticsV2/settings'
import { addDays, dayStartMs, localParts } from '../admin/analyticsV2/time'

const DESSERT_RE = /(десерт|выпеч|сладк|пирож|круассан|маффин|кекс|торт|эклер|брауни|чизкейк|печень|вафл|синнабон|dessert|pastry|bakery|croissant|muffin|cake|brownie|cheesecake|cookie|waffle)/i

type SellerAgg = {
  sellerKey: string
  sellerUuid: string | null
  sellerName: string
  salesCount: number
  totalSalesKop: number
  sellRevenueKop: number
  refundKop: number
  dessertQty: number
  dessertSalesKop: number
  cardSalesCount: number
  cardSalesKop: number
  bankCardSalesKop: number
  cashSalesKop: number
}

type ReceiptRow = {
  seller_key: string
  seller_name: string | null
  sales_count: number
  total_sales_kop: number
  sell_revenue_kop: number
  refund_kop: number
  card_sales_count: number
  card_sales_kop: number
  bank_card_sales_kop: number
  cash_sales_kop: number
}

type DessertRow = {
  seller_key: string
  category_name: string | null
  product_name: string | null
  qty: number
  revenue_kop: number
}

const SELLER_KEY_SQL = `
  COALESCE(
    NULLIF(TRIM(co.employee_uuid), ''),
    NULLIF(TRIM(sm.evotor_employee_uuid), ''),
    NULLIF(TRIM(cs.opened_by_uuid), ''),
    CASE WHEN sm.id IS NOT NULL THEN 'staff:' || sm.id END,
    CASE WHEN TRIM(COALESCE(cs.opened_by_name, '')) <> '' THEN 'name:' || TRIM(cs.opened_by_name) END,
    'unknown'
  )`

const SELLER_NAME_SQL = `
  COALESCE(
    NULLIF(TRIM(co.employee_name_snapshot), ''),
    NULLIF(TRIM(ee.name), ''),
    NULLIF(TRIM(sm.name), ''),
    NULLIF(TRIM(cs.opened_by_name), ''),
    NULLIF(TRIM(co.employee_uuid), ''),
    NULLIF(TRIM(sm.evotor_employee_uuid), ''),
    NULLIF(TRIM(cs.opened_by_uuid), ''),
    'Не определён'
  )`

const ATTRIBUTION_JOINS = `
  LEFT JOIN cash_operations co
    ON co.store_uuid=sr.store_uuid AND co.doc_id=sr.doc_id AND co.type IN ('SELL','PAYBACK')
  LEFT JOIN cash_shifts cs
    ON cs.store_uuid=sr.store_uuid AND cs.session_id=sr.session_id
  LEFT JOIN staff_device_link sdl
    ON sdl.device_uuid=sr.device_uuid
  LEFT JOIN staff_members sm
    ON sm.id=sdl.staff_id
  LEFT JOIN evotor_employees ee
    ON ee.employee_uuid=COALESCE(
      NULLIF(TRIM(co.employee_uuid),''),
      NULLIF(TRIM(sm.evotor_employee_uuid),''),
      NULLIF(TRIM(cs.opened_by_uuid),'')
    )`

const roundKop = (value: number): number => Math.round(Number(value) || 0)
const rub = (kop: number): number => Math.round(roundKop(kop)) / 100
const pct = (part: number, total: number): number => (total === 0 ? 0 : Math.round((part / total) * 1000) / 10)

function monthRange(month: string, tz: string, dayStartHour: number) {
  const [year, monthNum] = month.split('-').map(Number)
  const fromDay = `${month}-01`
  const nextMonth = monthNum === 12 ? `${year + 1}-01-01` : `${year}-${String(monthNum + 1).padStart(2, '0')}-01`
  const toDay = addDays(nextMonth, -1)
  const fromMs = dayStartMs(fromDay, tz, dayStartHour)
  const toMs = dayStartMs(nextMonth, tz, dayStartHour)
  return { fromDay, toDay, fromMs, toMs }
}

function emptyAgg(sellerKey: string, sellerName: string): SellerAgg {
  return {
    sellerKey,
    sellerUuid: sellerKey === 'unknown' ? null : sellerKey,
    sellerName,
    salesCount: 0,
    totalSalesKop: 0,
    sellRevenueKop: 0,
    refundKop: 0,
    dessertQty: 0,
    dessertSalesKop: 0,
    cardSalesCount: 0,
    cardSalesKop: 0,
    bankCardSalesKop: 0,
    cashSalesKop: 0,
  }
}

function mapSeller(agg: SellerAgg, rank: number | null, totals: SellerAgg) {
  const avgCheckKop = agg.salesCount > 0 ? Math.round(agg.sellRevenueKop / agg.salesCount) : 0
  return {
    ...(rank == null ? {} : { rank }),
    sellerKey: agg.sellerKey,
    sellerUuid: agg.sellerUuid,
    sellerName: agg.sellerName,
    salesCount: agg.salesCount,
    totalSalesKop: roundKop(agg.totalSalesKop),
    totalSalesRub: rub(agg.totalSalesKop),
    sellRevenueKop: roundKop(agg.sellRevenueKop),
    sellRevenueRub: rub(agg.sellRevenueKop),
    refundKop: roundKop(agg.refundKop),
    avgCheckKop,
    avgCheckRub: rub(avgCheckKop),
    dessertQty: Math.round(agg.dessertQty * 1000) / 1000,
    dessertSalesKop: roundKop(agg.dessertSalesKop),
    dessertSalesRub: rub(agg.dessertSalesKop),
    cardSalesCount: agg.cardSalesCount,
    cardSalesKop: roundKop(agg.cardSalesKop),
    cardSalesRub: rub(agg.cardSalesKop),
    cardSalesSharePct: pct(agg.cardSalesKop, agg.totalSalesKop),
    bankCardSalesKop: roundKop(agg.bankCardSalesKop),
    bankCardSalesRub: rub(agg.bankCardSalesKop),
    cashSalesKop: roundKop(agg.cashSalesKop),
    cashSalesRub: rub(agg.cashSalesKop),
    sharePct: pct(agg.totalSalesKop, totals.totalSalesKop),
    dessertSharePct: pct(agg.dessertSalesKop, totals.dessertSalesKop),
  }
}

export function sellerSalesRating(db: Database.Database, input: {
  storeUuid: string
  month?: string
  now?: number
}) {
  const storeRow = db
    .prepare(
      `SELECT COALESCE(s.name, e.name, e.store_uuid) AS name, COALESCE(s.timezone, 'Europe/Moscow') AS timezone
         FROM evotor_stores e LEFT JOIN stores s ON s.id=e.local_store_id
        WHERE e.store_uuid=?`,
    )
    .get(input.storeUuid) as { name: string; timezone: string } | undefined
  const timezone = storeRow?.timezone || 'Europe/Moscow'
  const dayStartHour = getDayStartHour(db)
  const now = input.now ?? Date.now()
  const month = input.month || localParts(now, timezone, dayStartHour).day.slice(0, 7)
  const range = monthRange(month, timezone, dayStartHour)

  const receiptRows = db
    .prepare(
      `SELECT seller_key,
              MAX(seller_name) AS seller_name,
              COALESCE(SUM(CASE WHEN type='SELL' THEN 1 ELSE 0 END),0) AS sales_count,
              COALESCE(SUM(net_kop),0) AS total_sales_kop,
              COALESCE(SUM(CASE WHEN type='SELL' THEN net_kop ELSE 0 END),0) AS sell_revenue_kop,
              COALESCE(SUM(CASE WHEN type='PAYBACK' THEN -net_kop ELSE 0 END),0) AS refund_kop,
              COALESCE(SUM(CASE WHEN type='SELL' AND has_card=1 THEN 1 ELSE 0 END),0) AS card_sales_count,
              COALESCE(SUM(CASE WHEN has_card=1 THEN net_kop ELSE 0 END),0) AS card_sales_kop,
              COALESCE(SUM(bank_card_kop),0) AS bank_card_sales_kop,
              COALESCE(SUM(cash_kop),0) AS cash_sales_kop
         FROM (
           SELECT sr.type,
                  sr.net_kop,
                  CASE WHEN sr.card_id IS NOT NULL AND TRIM(sr.card_id) <> '' THEN 1 ELSE 0 END AS has_card,
                  COALESCE(co.card_kop, 0) AS bank_card_kop,
                  COALESCE(co.cash_kop, 0) AS cash_kop,
                  ${SELLER_KEY_SQL} AS seller_key,
                  ${SELLER_NAME_SQL} AS seller_name
             FROM sales_receipts sr
             ${ATTRIBUTION_JOINS}
            WHERE sr.store_uuid=? AND sr.closed_at>=? AND sr.closed_at<? AND sr.type IN ('SELL','PAYBACK')
         )
        GROUP BY seller_key`,
    )
    .all(input.storeUuid, range.fromMs, range.toMs) as ReceiptRow[]

  const dessertRows = db
    .prepare(
      `SELECT seller_key, category_name, product_name,
              COALESCE(SUM(qty),0) AS qty,
              COALESCE(SUM(revenue_kop),0) AS revenue_kop
         FROM (
           SELECT ${SELLER_KEY_SQL} AS seller_key,
                  COALESCE(c.name, '') AS category_name,
                  COALESCE(p.name, sl.name_snapshot, '') AS product_name,
                  sl.qty AS qty,
                  sl.sum_kopecks AS revenue_kop
             FROM sales_lines sl
             JOIN sales_receipts sr ON sr.store_uuid=sl.store_uuid AND sr.doc_id=sl.doc_id
             LEFT JOIN products p ON p.id=sl.product_id
             LEFT JOIN categories c ON c.id=p.category_id
             ${ATTRIBUTION_JOINS}
            WHERE sl.store_uuid=? AND sr.closed_at>=? AND sr.closed_at<? AND sr.type IN ('SELL','PAYBACK')
         )
        GROUP BY seller_key, category_name, product_name`,
    )
    .all(input.storeUuid, range.fromMs, range.toMs) as DessertRow[]

  const byKey = new Map<string, SellerAgg>()
  for (const row of receiptRows) {
    const agg = emptyAgg(row.seller_key, row.seller_name || 'Не определён')
    agg.salesCount = Number(row.sales_count) || 0
    agg.totalSalesKop = Number(row.total_sales_kop) || 0
    agg.sellRevenueKop = Number(row.sell_revenue_kop) || 0
    agg.refundKop = Number(row.refund_kop) || 0
    agg.cardSalesCount = Number(row.card_sales_count) || 0
    agg.cardSalesKop = Number(row.card_sales_kop) || 0
    agg.bankCardSalesKop = Number(row.bank_card_sales_kop) || 0
    agg.cashSalesKop = Number(row.cash_sales_kop) || 0
    byKey.set(row.seller_key, agg)
  }
  for (const row of dessertRows) {
    if (!DESSERT_RE.test(`${row.category_name ?? ''} ${row.product_name ?? ''}`)) continue
    const agg = byKey.get(row.seller_key) ?? emptyAgg(row.seller_key, 'Не определён')
    agg.dessertQty += Number(row.qty) || 0
    agg.dessertSalesKop += Number(row.revenue_kop) || 0
    byKey.set(row.seller_key, agg)
  }

  const totals = emptyAgg('totals', 'Итого')
  for (const agg of byKey.values()) {
    totals.salesCount += agg.salesCount
    totals.totalSalesKop += agg.totalSalesKop
    totals.sellRevenueKop += agg.sellRevenueKop
    totals.refundKop += agg.refundKop
    totals.dessertQty += agg.dessertQty
    totals.dessertSalesKop += agg.dessertSalesKop
    totals.cardSalesCount += agg.cardSalesCount
    totals.cardSalesKop += agg.cardSalesKop
    totals.bankCardSalesKop += agg.bankCardSalesKop
    totals.cashSalesKop += agg.cashSalesKop
  }

  const attributed = [...byKey.values()]
    .filter((agg) => agg.sellerKey !== 'unknown')
    .sort((a, b) => b.totalSalesKop - a.totalSalesKop || b.cardSalesKop - a.cardSalesKop || b.salesCount - a.salesCount || a.sellerName.localeCompare(b.sellerName, 'ru'))
  const unknown = byKey.get('unknown')

  return {
    ok: true,
    schemaVersion: 1,
    storeUuid: input.storeUuid,
    storeName: storeRow?.name ?? input.storeUuid,
    month,
    from: range.fromDay,
    to: range.toDay,
    timezone,
    dayStartHour,
    generatedAt: new Date(now).toISOString(),
    definitions: {
      totalSales: 'Общая продажа = сумма net_kop по чекам SELL минус возвраты PAYBACK.',
      salesCount: 'Продажи = количество чеков SELL.',
      avgCheck: 'Средний чек = выручка SELL / количество чеков SELL.',
      dessertSales: 'Десерты = строки sales_lines, у которых категория или товар содержит признаки десерта/выпечки/сладкого (десерт, выпечка, круассан, торт, чизкейк и т.п.).',
      cardSales: 'Продажа с картой = сумма чеков с картой лояльности 6.7 (sales_receipts.card_id заполнен).',
      bankCardSales: 'Оплата банковской картой = cash_operations.card_kop (эквайринг), отдельно от карты лояльности.',
      attribution: 'Продавец определяется по employee_uuid из кассового документа (cash_operations), иначе по cash_shifts.opened_by_uuid, иначе по привязке кассы к сотруднику (staff_device_link).',
    },
    totals: mapSeller(totals, null, totals),
    sellers: attributed.map((agg, index) => mapSeller(agg, index + 1, totals)),
    unattributed: unknown ? mapSeller(unknown, null, totals) : null,
    attributionCoveragePct: totals.totalSalesKop === 0 ? 100 : pct(totals.totalSalesKop - (unknown?.totalSalesKop ?? 0), totals.totalSalesKop),
  }
}

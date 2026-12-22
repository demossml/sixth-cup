/**
 * Рейтинг продавцов по продажам для Agent/Admin/External API.
 *
 * Источник: sales_receipts + sales_lines (позиции/десерты), cash_operations
 * (продавец и оплата банковской картой), cash_shifts / staff_device_link /
 * staff_members, products/categories (is_dessert + fallback), card_issuances
 * (новые карты лояльности, привязанные к продавцу при регистрации).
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
  shiftsCount: number
  totalSalesKop: number
  sellRevenueKop: number
  refundKop: number
  itemsQty: number
  positionsCount: number
  checksWithDessert: number
  dessertQty: number
  dessertPositionsCount: number
  dessertSalesKop: number
  cardSalesCount: number
  cardSalesKop: number
  bankCardSalesKop: number
  cashSalesKop: number
  newCardsCount: number
  newGuestCardsCount: number
}

type ReceiptRow = {
  seller_key: string
  seller_name: string | null
  sales_count: number
  shifts_count: number
  total_sales_kop: number
  sell_revenue_kop: number
  refund_kop: number
  card_sales_count: number
  card_sales_kop: number
  bank_card_sales_kop: number
  cash_sales_kop: number
}

type LineRow = {
  seller_key: string
  doc_id: string
  type: string
  qty: number
  revenue_kop: number
  is_dessert: number
  category_name: string | null
  product_name: string | null
}

type CardRow = {
  seller_key: string
  seller_name: string | null
  new_cards_count: number
  guest_cards_count: number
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
const ratio = (part: number, total: number): number => (total === 0 ? 0 : Math.round((part / total) * 100) / 100)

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
    shiftsCount: 0,
    totalSalesKop: 0,
    sellRevenueKop: 0,
    refundKop: 0,
    itemsQty: 0,
    positionsCount: 0,
    checksWithDessert: 0,
    dessertQty: 0,
    dessertPositionsCount: 0,
    dessertSalesKop: 0,
    cardSalesCount: 0,
    cardSalesKop: 0,
    bankCardSalesKop: 0,
    cashSalesKop: 0,
    newCardsCount: 0,
    newGuestCardsCount: 0,
  }
}

function mapSeller(agg: SellerAgg, rank: number | null, totals: SellerAgg, unknownNewCards = 0) {
  const avgCheckKop = agg.salesCount > 0 ? Math.round(agg.sellRevenueKop / agg.salesCount) : 0
  const attributedNewCards = agg.sellerKey === 'totals'
    ? Math.max(0, agg.newCardsCount - unknownNewCards)
    : agg.sellerKey === 'unknown' ? 0 : agg.newCardsCount
  const unattributedNewCards = agg.sellerKey === 'totals'
    ? unknownNewCards
    : agg.sellerKey === 'unknown' ? agg.newCardsCount : 0
  const perShift = (value: number, digits = 2): number => {
    if (agg.shiftsCount <= 0) return 0
    const factor = 10 ** digits
    return Math.round((value / agg.shiftsCount) * factor) / factor
  }
  return {
    ...(rank == null ? {} : { rank }),
    sellerKey: agg.sellerKey,
    sellerUuid: agg.sellerUuid,
    sellerName: agg.sellerName,
    salesCount: agg.salesCount,
    shiftsCount: agg.shiftsCount,
    itemsQtyPerShift: perShift(agg.itemsQty),
    positionsPerShift: perShift(agg.positionsCount),
    salesCountPerShift: perShift(agg.salesCount),
    dessertQtyPerShift: perShift(agg.dessertQty),
    newCardsPerShift: perShift(attributedNewCards),
    sellRevenuePerShiftRub: perShift(agg.sellRevenueKop / 100),
    totalSalesKop: roundKop(agg.totalSalesKop),
    totalSalesRub: rub(agg.totalSalesKop),
    sellRevenueKop: roundKop(agg.sellRevenueKop),
    sellRevenueRub: rub(agg.sellRevenueKop),
    refundKop: roundKop(agg.refundKop),
    refundRatePct: pct(agg.refundKop, agg.sellRevenueKop),
    avgCheckKop,
    avgCheckRub: rub(avgCheckKop),
    itemsQty: Math.round(agg.itemsQty * 1000) / 1000,
    positionsCount: agg.positionsCount,
    itemsPerCheck: ratio(agg.itemsQty, agg.salesCount),
    checksWithDessert: agg.checksWithDessert,
    dessertQty: Math.round(agg.dessertQty * 1000) / 1000,
    dessertPositionsCount: agg.dessertPositionsCount,
    dessertSalesKop: roundKop(agg.dessertSalesKop),
    dessertSalesRub: rub(agg.dessertSalesKop),
    dessertAttachPct: pct(agg.checksWithDessert, agg.salesCount),
    dessertQtySharePct: pct(agg.dessertQty, agg.itemsQty),
    dessertRevenueSharePct: pct(agg.dessertSalesKop, agg.sellRevenueKop),
    cardSalesCount: agg.cardSalesCount,
    cardSalesSharePct: pct(agg.cardSalesCount, agg.salesCount),
    cardSalesKop: roundKop(agg.cardSalesKop),
    cardSalesRub: rub(agg.cardSalesKop),
    cardSalesShareOfRevenuePct: pct(agg.cardSalesKop, agg.totalSalesKop),
    bankCardSalesKop: roundKop(agg.bankCardSalesKop),
    bankCardSalesRub: rub(agg.bankCardSalesKop),
    cashSalesKop: roundKop(agg.cashSalesKop),
    cashSalesRub: rub(agg.cashSalesKop),
    newCardsCount: agg.newCardsCount,
    newGuestCardsCount: agg.newGuestCardsCount,
    newCardsAttributedCount: attributedNewCards,
    newCardsUnattributedCount: unattributedNewCards,
    newCardsPer100Checks: agg.salesCount > 0 ? Math.round((attributedNewCards / agg.salesCount) * 1000) / 10 : 0,
    sharePct: pct(agg.totalSalesKop, totals.totalSalesKop),
    dessertSharePct: pct(agg.dessertSalesKop, totals.dessertSalesKop),
  }
}

export function sellerSalesRating(db: Database.Database, input: {
  storeUuid: string
  month?: string
  fromDay?: string
  toDay?: string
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
  const range = input.fromDay || input.toDay
    ? (() => {
        const fromDay = input.fromDay || input.toDay || month + '-01'
        const toDay = input.toDay || input.fromDay || fromDay
        return {
          fromDay, toDay,
          fromMs: dayStartMs(fromDay, timezone, dayStartHour),
          toMs: dayStartMs(addDays(toDay, 1), timezone, dayStartHour),
        }
      })()
    : monthRange(month, timezone, dayStartHour)

  const receiptRows = db
    .prepare(
      `SELECT seller_key,
              MAX(seller_name) AS seller_name,
              COALESCE(SUM(CASE WHEN type='SELL' THEN 1 ELSE 0 END),0) AS sales_count,
              COUNT(DISTINCT COALESCE(NULLIF(TRIM(session_id),''), 'day:'||COALESCE(local_day,''))) AS shifts_count,
              COALESCE(SUM(net_kop),0) AS total_sales_kop,
              COALESCE(SUM(CASE WHEN type='SELL' THEN net_kop ELSE 0 END),0) AS sell_revenue_kop,
              COALESCE(SUM(CASE WHEN type='PAYBACK' THEN -net_kop ELSE 0 END),0) AS refund_kop,
              COALESCE(SUM(CASE WHEN type='SELL' AND has_card=1 THEN 1 ELSE 0 END),0) AS card_sales_count,
              COALESCE(SUM(CASE WHEN has_card=1 THEN net_kop ELSE 0 END),0) AS card_sales_kop,
              COALESCE(SUM(bank_card_kop),0) AS bank_card_sales_kop,
              COALESCE(SUM(cash_kop),0) AS cash_sales_kop
         FROM (
           SELECT sr.type,
                  sr.session_id,
                  sr.local_day,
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

  const lineRows = db
    .prepare(
      `SELECT seller_key, doc_id, type, qty, revenue_kop, is_dessert, category_name, product_name
         FROM (
           SELECT ${SELLER_KEY_SQL} AS seller_key,
                  sr.doc_id AS doc_id,
                  sr.type AS type,
                  sl.qty AS qty,
                  sl.sum_kopecks AS revenue_kop,
                  COALESCE(p.is_dessert, 0) AS is_dessert,
                  COALESCE(c.name, '') AS category_name,
                  COALESCE(p.name, sl.name_snapshot, '') AS product_name
             FROM sales_lines sl
             JOIN sales_receipts sr ON sr.store_uuid=sl.store_uuid AND sr.doc_id=sl.doc_id
             LEFT JOIN products p ON p.id=sl.product_id
             LEFT JOIN categories c ON c.id=p.category_id
             ${ATTRIBUTION_JOINS}
            WHERE sl.store_uuid=? AND sr.closed_at>=? AND sr.closed_at<? AND sr.type IN ('SELL','PAYBACK')
         )`,
    )
    .all(input.storeUuid, range.fromMs, range.toMs) as LineRow[]

  const byKey = new Map<string, SellerAgg>()
  for (const row of receiptRows) {
    const agg = emptyAgg(row.seller_key, row.seller_name || 'Не определён')
    agg.salesCount = Number(row.sales_count) || 0
    agg.shiftsCount = Number(row.shifts_count) || 0
    agg.totalSalesKop = Number(row.total_sales_kop) || 0
    agg.sellRevenueKop = Number(row.sell_revenue_kop) || 0
    agg.refundKop = Number(row.refund_kop) || 0
    agg.cardSalesCount = Number(row.card_sales_count) || 0
    agg.cardSalesKop = Number(row.card_sales_kop) || 0
    agg.bankCardSalesKop = Number(row.bank_card_sales_kop) || 0
    agg.cashSalesKop = Number(row.cash_sales_kop) || 0
    byKey.set(row.seller_key, agg)
  }

  const dessertDocs = new Map<string, Set<string>>()
  for (const row of lineRows) {
    const agg = byKey.get(row.seller_key) ?? emptyAgg(row.seller_key, 'Не определён')
    const qty = Number(row.qty) || 0
    agg.itemsQty += qty
    if (qty !== 0) agg.positionsCount += qty < 0 ? -1 : 1
    const isDessert = Number(row.is_dessert) === 1 || DESSERT_RE.test(`${row.category_name ?? ''} ${row.product_name ?? ''}`)
    if (isDessert) {
      agg.dessertQty += qty
      agg.dessertSalesKop += Number(row.revenue_kop) || 0
      if (qty !== 0) agg.dessertPositionsCount += qty < 0 ? -1 : 1
      if (row.type === 'SELL' && qty > 0) {
        const set = dessertDocs.get(row.seller_key) ?? new Set<string>()
        set.add(row.doc_id)
        dessertDocs.set(row.seller_key, set)
      }
    }
    byKey.set(row.seller_key, agg)
  }
  for (const [sellerKey, docs] of dessertDocs) {
    const agg = byKey.get(sellerKey)
    if (agg) agg.checksWithDessert = docs.size
  }

  // Новые карты: только не гостевые, с привязкой к точке и (если есть) продавцу.
  let cardRows: CardRow[] = []
  try {
    cardRows = db
      .prepare(
        `SELECT COALESCE(
                  NULLIF(TRIM(ci.employee_uuid), ''),
                  CASE WHEN ci.staff_id IS NOT NULL THEN 'staff:' || ci.staff_id END,
                  CASE WHEN sdl2.staff_id IS NOT NULL THEN 'staff:' || sdl2.staff_id END,
                  'unknown'
                ) AS seller_key,
                COALESCE(MAX(NULLIF(TRIM(ee.name), '')), MAX(NULLIF(TRIM(sm.name), '')), MAX(NULLIF(TRIM(sm2.name), '')), 'Не определён') AS seller_name,
                COUNT(DISTINCT CASE
                  WHEN ci.is_guest_card=0
                   AND NOT EXISTS (
                     SELECT 1 FROM users u
                      WHERE u.id=ci.user_id AND u.created_at<?
                   )
                   AND NOT EXISTS (
                     SELECT 1 FROM card_issuances prev
                      WHERE prev.user_id=ci.user_id
                        AND prev.is_guest_card=0
                        AND (prev.created_at<ci.created_at OR (prev.created_at=ci.created_at AND prev.id<ci.id))
                   )
                  THEN ci.user_id
                END) AS new_cards_count,
                COUNT(DISTINCT CASE
                  WHEN ci.is_guest_card=1
                   AND NOT EXISTS (
                     SELECT 1 FROM card_issuances prev
                      WHERE prev.user_id=ci.user_id
                        AND prev.is_guest_card=1
                        AND (prev.created_at<ci.created_at OR (prev.created_at=ci.created_at AND prev.id<ci.id))
                   )
                  THEN ci.user_id
                END) AS guest_cards_count
           FROM card_issuances ci
           LEFT JOIN staff_members sm ON sm.id=ci.staff_id
           LEFT JOIN staff_device_link sdl2 ON sdl2.device_uuid=ci.device_uuid
           LEFT JOIN staff_members sm2 ON sm2.id=sdl2.staff_id
           LEFT JOIN evotor_employees ee ON ee.employee_uuid=ci.employee_uuid
          WHERE ci.store_uuid=? AND ci.created_at>=? AND ci.created_at<?
          GROUP BY seller_key`,
      )
      .all(range.fromMs, input.storeUuid, range.fromMs, range.toMs) as CardRow[]
  } catch { /* table may be missing on legacy DB */ }
  for (const row of cardRows) {
    const agg = byKey.get(row.seller_key) ?? emptyAgg(row.seller_key, row.seller_name || 'Не определён')
    agg.newCardsCount += Number(row.new_cards_count) || 0
    agg.newGuestCardsCount += Number(row.guest_cards_count) || 0
    byKey.set(row.seller_key, agg)
  }

  const totals = emptyAgg('totals', 'Итого')
  for (const agg of byKey.values()) {
    totals.salesCount += agg.salesCount
    totals.shiftsCount += agg.shiftsCount
    totals.totalSalesKop += agg.totalSalesKop
    totals.sellRevenueKop += agg.sellRevenueKop
    totals.refundKop += agg.refundKop
    totals.itemsQty += agg.itemsQty
    totals.positionsCount += agg.positionsCount
    totals.checksWithDessert += agg.checksWithDessert
    totals.dessertQty += agg.dessertQty
    totals.dessertPositionsCount += agg.dessertPositionsCount
    totals.dessertSalesKop += agg.dessertSalesKop
    totals.cardSalesCount += agg.cardSalesCount
    totals.cardSalesKop += agg.cardSalesKop
    totals.bankCardSalesKop += agg.bankCardSalesKop
    totals.cashSalesKop += agg.cashSalesKop
    totals.newCardsCount += agg.newCardsCount
    totals.newGuestCardsCount += agg.newGuestCardsCount
  }

  const attributed = [...byKey.values()]
    .filter((agg) => agg.sellerKey !== 'unknown')
    .sort((a, b) => b.totalSalesKop - a.totalSalesKop || b.cardSalesKop - a.cardSalesKop || b.salesCount - a.salesCount || a.sellerName.localeCompare(b.sellerName, 'ru'))
  const unknown = byKey.get('unknown')
  const unknownNewCards = unknown?.newCardsCount ?? 0
  const totalNewCards = totals.newCardsCount
  const attributedNewCards = Math.max(0, totalNewCards - unknownNewCards)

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
      itemsQty: 'Количество позиций = сумма qty по sales_lines (SELL минус PAYBACK).',
      positionsCount: 'Количество строк-позиций в чеках (с учётом возвратов).',
      itemsPerCheck: 'Позиций на чек = itemsQty / количество чеков SELL.',
      shiftsCount: 'Смены = количество уникальных смен (session_id) с продажами; если session_id нет - уникальные дни.',
      perShift: 'На смену = показатель / shiftsCount. Это честное сравнение продавцов с разным числом смен.',
      dessertSales: 'Десерты = строки с products.is_dessert=1 или резервным совпадением по категории/названию.',
      dessertQty: 'Количество проданных единиц десертов (с учётом возвратов).',
      dessertAttachPct: 'Доля чеков с хотя бы одним десертом.',
      newCards: 'Новые карты = уникальные первые выдачи card_issuances с is_guest_card=0 за период; повторная выдача/регистрация существующей карты не считается.',
      cardSales: 'Продажа с картой = сумма чеков с картой лояльности 6.7 (sales_receipts.card_id заполнен).',
      bankCardSales: 'Оплата банковской картой = cash_operations.card_kop (эквайринг), отдельно от карты лояльности.',
      attribution: 'Продавец определяется по employee_uuid из кассового документа (cash_operations), иначе по cash_shifts.opened_by_uuid, иначе по привязке кассы к сотруднику (staff_device_link).',
    },
    totals: mapSeller(totals, null, totals, unknownNewCards),
    sellers: attributed.map((agg, index) => mapSeller(agg, index + 1, totals, unknownNewCards)),
    unattributed: unknown ? mapSeller(unknown, null, totals, unknownNewCards) : null,
    attributionCoveragePct: totals.totalSalesKop === 0 ? 100 : pct(totals.totalSalesKop - (unknown?.totalSalesKop ?? 0), totals.totalSalesKop),
    newCardsAttributedCount: attributedNewCards,
    newCardsUnattributedCount: unknownNewCards,
    newCardsAttributionCoveragePct: totalNewCards === 0 ? 100 : pct(attributedNewCards, totalNewCards),
  }
}

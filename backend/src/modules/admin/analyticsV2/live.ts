/** Оперативный live-ответ для экрана «Сегодня». */
import type Database from 'better-sqlite3'
import { alerts as buildAlerts } from './alerts'
import { cashLive, cashOps } from './cash'
import { customers } from './customers'
import { hourlyDemand } from './hourly'
import { margin } from './margin'
import { products, totals, compareTotals } from './reports'
import { stockSummary } from './stockSummary'
import { storeClause, type Ctx } from './query'
import { getGoals } from './views'

function queueSummary(db: Database.Database, ctx: Ctx) {
  try {
    const sc = storeClause(ctx, 'store_uuid')
    const pre = db.prepare(
      `SELECT COUNT(*) AS active,
              COALESCE(SUM(CASE WHEN status IN ('accepted','cooking') AND eta_at IS NOT NULL AND eta_at < ? THEN 1 ELSE 0 END),0) AS overdue
         FROM preorders WHERE status IN ('accepted','cooking','ready') ${sc.sql}`,
    ).get(ctx.now, ...sc.args) as { active: number; overdue: number } | undefined
    const kitchen = db.prepare(
      `SELECT COUNT(*) AS active,
              COALESCE(SUM(CASE WHEN created_at < ? THEN 1 ELSE 0 END),0) AS overdue
         FROM kitchen_orders WHERE status IN ('new','seen','in_progress') ${sc.sql}`,
    ).get(ctx.now - 15 * 60_000, ...sc.args) as { active: number; overdue: number } | undefined
    return {
      activePreorders: Number(pre?.active ?? 0),
      activeKitchen: Number(kitchen?.active ?? 0),
      overdue: Number(pre?.overdue ?? 0) + Number(kitchen?.overdue ?? 0),
      avgWaitMin: null,
    }
  } catch {
    return null
  }
}

function healthSummary(db: Database.Database, ctx: Ctx) {
  try {
    const dsc = storeClause(ctx, 'store_uuid')
    const failedDocs = Number((db.prepare(`SELECT COUNT(*) AS n FROM evotor_docs WHERE status='FAILED' ${dsc.sql}`).get(...dsc.args) as { n: number }).n) || 0
    const osc = storeClause(ctx, 'store_uuid')
    const outboxPending = Number((db.prepare(`SELECT COUNT(*) AS n FROM evotor_outbox WHERE status='PENDING' ${osc.sql}`).get(...osc.args) as { n: number }).n) || 0
    const stores = Number((db.prepare(`SELECT COUNT(*) AS n FROM evotor_stores WHERE COALESCE(sync_enabled,0)=1 ${dsc.sql}`).get(...dsc.args) as { n: number }).n) || 0
    return { failedDocs, outboxPending, stores }
  } catch {
    return { failedDocs: 0, outboxPending: 0, stores: 0 }
  }
}

export function liveToday(db: Database.Database, ctx: Ctx) {
  const cur = totals(db, ctx, ctx.range)
  const prev = compareTotals(db, ctx)
  const h = hourlyDemand(db, ctx, 'revenue')
  const m = margin(db, ctx)
  const marginByKey = new Map(m.rows.map((r) => [r.key, r]))
  const productRows = products(db, { ...ctx, limit: 200 }).rows
  const topRows = productRows.slice(0, 5).map((r) => ({
    key: r.key, name: r.name, qty: r.qty, revenueKop: r.revenue,
    marginPct: marginByKey.get(r.key)?.marginPct ?? null,
  }))
  const bottomRows = [...productRows].filter((r) => r.qty > 0).sort((a, b) => a.revenue - b.revenue).slice(0, 5).map((r) => ({
    key: r.key, name: r.name, qty: r.qty, revenueKop: r.revenue,
    marginPct: marginByKey.get(r.key)?.marginPct ?? null,
  }))
  const cust = customers(db, { ...ctx, limit: 1 })
  const goals = getGoals(db)
  const cash = cashLive(db, ctx)
  const lastOps = cashOps(db, ctx, { limit: 10 }).rows
  const cashAlerts = cash.alerts
  const stockData = stockSummary(db, ctx)
  const extraAlerts = [...buildAlerts(db, ctx).rows, ...cashAlerts]
  if (m.totals.rowsWithoutCost > 0) extraAlerts.push({
    code: 'cost_missing', level: 'warn', title: 'Есть товары без себестоимости',
    detail: `Без себестоимости ${m.totals.rowsWithoutCost} поз., неоценённая выручка ${(Math.round(m.totals.unpricedRevenue ?? 0) / 100).toLocaleString('ru-RU')} ₽.`,
    action: 'Заполните себестоимость или техкарту в «Меню и маржа».',
    tab: 'menu',
  } as any)
  if (stockData) {
    if (stockData.negativeCount > 0) extraAlerts.push({
      code: 'stock_negative', level: 'bad', title: 'Отрицательные остатки на складе',
      detail: `Отрицательных остатков: ${stockData.negativeCount}. Проверьте списания и приёмки.`,
      action: 'Проверьте приёмки, списания и инвентаризацию.',
      tab: 'stock',
    } as any)
    if (stockData.lowCount > 0) extraAlerts.push({
      code: 'stock_low', level: 'warn', title: 'Низкие остатки',
      detail: `Позиций ниже минимума: ${stockData.lowCount}.`,
      action: 'Сформируйте закупку или проверьте остатки.',
      tab: 'stock',
    } as any)
  }
  const allAlerts = extraAlerts.filter((a, i, arr) => !(a.code === 'returns_high' && arr.some((x) => x.code === 'refund_share')))
  const storeName = ctx.stores.length === 1
    ? (() => {
        try {
          const r = db.prepare(`SELECT COALESCE(s.name,e.store_uuid) AS name FROM evotor_stores e LEFT JOIN stores s ON s.id=e.local_store_id WHERE e.store_uuid=?`).get(ctx.stores[0]) as { name: string } | undefined
          return r?.name ?? ctx.stores[0]
        } catch { return ctx.stores[0] }
      })()
    : null
  return {
    store: ctx.stores.length === 1 ? { uuid: ctx.stores[0], name: storeName } : null,
    today: {
      revenueKop: cur.revenue,
      compareRevenueKop: prev?.revenue ?? null,
      compareLabel: ctx.compareMode === 'same_weekday_avg4' ? 'среднее 4 недель' : prev ? 'прошлый период' : null,
      checks: cur.checks,
      prevChecks: prev?.checks ?? null,
      avgCheckKop: cur.checks > 0 ? Math.round(cur.sellRevenue / cur.checks) : 0,
      items: cur.items,
      cups: cur.cups,
      discountKop: cur.discount,
      refundsKop: cur.refundKop,
      grossProfitKop: m.totals.grossProfit,
      marginPct: m.totals.marginPct,
      costCoveragePct: m.totals.costCoveragePct,
      costRowsWithoutCost: m.totals.rowsWithoutCost,
      marginComplete: m.totals.complete,
      marginUnpricedRevenueKop: m.totals.unpricedRevenue,
    },
    goal: {
      dayRevenueKop: goals.dayRevenueKop,
      progressPct: goals.dayRevenueKop && goals.dayRevenueKop > 0 ? Math.round((cur.revenue / goals.dayRevenueKop) * 1000) / 10 : null,
    },
    hourly: h,
    alerts: allAlerts,
    topProducts: topRows,
    bottomProducts: bottomRows,
    cash,
    stock: stockData,
    queue: queueSummary(db, ctx),
    health: healthSummary(db, ctx),
    guests: {
      receiptsWithCard: cust.totals.receiptsWithCard,
      receipts: cust.totals.receipts,
      identifiedPct: cust.totals.identifiedPct,
      newCards: cust.totals.newCards,
      returningCards: cust.totals.returningCards,
    },
    lastOps,
  }
}

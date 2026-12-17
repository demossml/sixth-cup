/** Отчёты аналитики v2: только чтение из sales_receipts / sales_lines. Деньги — в копейках. */
import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'
import { bucketKeys, bucketOfDay, type Grain, type Range } from './time'

type Totals = { revenue: number; checks: number; sellRevenue: number; refunds: number; refundKop: number; items: number; cups: number; discount: number }

export function totals(db: Database.Database, ctx: Ctx, r: Range): Totals {
  const sc = storeClause(ctx)
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(net_kop),0) revenue,
              COALESCE(SUM(CASE WHEN type='SELL' THEN 1 ELSE 0 END),0) checks,
              COALESCE(SUM(CASE WHEN type='SELL' THEN net_kop ELSE 0 END),0) sellRevenue,
              COALESCE(SUM(CASE WHEN type='PAYBACK' THEN 1 ELSE 0 END),0) refunds,
              COALESCE(SUM(CASE WHEN type='PAYBACK' THEN -net_kop ELSE 0 END),0) refundKop,
              COALESCE(SUM(qty),0) items, COALESCE(SUM(cups),0) cups, COALESCE(SUM(discount_kop),0) discount
         FROM sales_receipts WHERE closed_at>=? AND closed_at<? ${sc.sql}`,
    )
    .get(r.fromMs, r.toMs, ...sc.args) as Totals
  return row
}

const avg = (t: Totals) => (t.checks > 0 ? Math.round(t.sellRevenue / t.checks) : 0)

function sumTotals(list: Totals[]): Totals {
  const z: Totals = { revenue: 0, checks: 0, sellRevenue: 0, refunds: 0, refundKop: 0, items: 0, cups: 0, discount: 0 }
  for (const t of list) for (const k of Object.keys(z) as (keyof Totals)[]) z[k] += t[k]
  return z
}

function scale(t: Totals, k: number): Totals {
  const o = { ...t }
  for (const key of Object.keys(o) as (keyof Totals)[]) o[key] = Math.round(o[key] * k)
  return o
}

export function compareTotals(db: Database.Database, ctx: Ctx): Totals | null {
  if (!ctx.compareRanges.length) return null
  const list = ctx.compareRanges.map((r) => totals(db, ctx, r))
  return ctx.compareMode === 'same_weekday_avg4' ? scale(sumTotals(list), 1 / list.length) : list[0]
}

const delta = (cur: number, prev: number | null) =>
  prev == null ? null : { abs: cur - prev, pct: prev === 0 ? null : Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10 }

export function summary(db: Database.Database, ctx: Ctx) {
  const cur = totals(db, ctx, ctx.range)
  const prev = compareTotals(db, ctx)
  const kpi = (key: string, value: number, pv: number | null) => ({ key, value, prev: pv, delta: delta(value, pv) })
  return {
    kpis: [
      kpi('revenue', cur.revenue, prev?.revenue ?? null),
      kpi('checks', cur.checks, prev?.checks ?? null),
      kpi('avg_check', avg(cur), prev ? avg(prev) : null),
      kpi('items', Math.round(cur.items * 100) / 100, prev ? Math.round(prev.items * 100) / 100 : null),
      kpi('cups', Math.round(cur.cups), prev ? Math.round(prev.cups) : null),
      kpi('discount', cur.discount, prev?.discount ?? null),
      kpi('refunds', cur.refundKop, prev?.refundKop ?? null),
    ],
    refundsCount: cur.refunds,
  }
}

type Bucket = { revenue: number; checks: number }

function seriesFor(db: Database.Database, ctx: Ctx, r: Range, grain: Grain): Map<string, Bucket> {
  const sc = storeClause(ctx)
  const keyExpr = grain === 'hour' ? `local_day || ' ' || printf('%02d', local_hour)` : 'local_day'
  const rows = db
    .prepare(
      `SELECT ${keyExpr} k, SUM(net_kop) revenue, SUM(CASE WHEN type='SELL' THEN 1 ELSE 0 END) checks
         FROM sales_receipts WHERE closed_at>=? AND closed_at<? ${sc.sql} GROUP BY k`,
    )
    .all(r.fromMs, r.toMs, ...sc.args) as { k: string; revenue: number; checks: number }[]
  const out = new Map<string, Bucket>()
  for (const row of rows) {
    const key = grain === 'hour' || grain === 'day' ? row.k : bucketOfDay(row.k, grain)
    const b = out.get(key) ?? { revenue: 0, checks: 0 }
    b.revenue += row.revenue
    b.checks += row.checks
    out.set(key, b)
  }
  return out
}

export function timeseries(db: Database.Database, ctx: Ctx) {
  const keys = bucketKeys(ctx.range, ctx.grain)
  const cur = seriesFor(db, ctx, ctx.range, ctx.grain)
  const points = keys.map((k) => ({ t: k, revenue: cur.get(k)?.revenue ?? 0, checks: cur.get(k)?.checks ?? 0 }))
  let compare: { t: string; revenue: number; checks: number }[] | null = null
  if (ctx.compareRanges.length) {
    const maps = ctx.compareRanges.map((r) => ({ r, keys: bucketKeys(r, ctx.grain), m: seriesFor(db, ctx, r, ctx.grain) }))
    compare = keys.map((k, i) => {
      let rev = 0
      let chk = 0
      for (const x of maps) {
        const kk = x.keys[i]
        rev += x.m.get(kk)?.revenue ?? 0
        chk += x.m.get(kk)?.checks ?? 0
      }
      return { t: k, revenue: Math.round(rev / maps.length), checks: Math.round(chk / maps.length) }
    })
  }
  return { grain: ctx.grain, points, compare }
}

export function heatmap(db: Database.Database, ctx: Ctx) {
  const sc = storeClause(ctx)
  const rows = db
    .prepare(
      `SELECT local_dow d, local_hour h, SUM(net_kop) revenue, SUM(CASE WHEN type='SELL' THEN 1 ELSE 0 END) checks
         FROM sales_receipts WHERE closed_at>=? AND closed_at<? ${sc.sql} GROUP BY d,h`,
    )
    .all(ctx.range.fromMs, ctx.range.toMs, ...sc.args) as { d: number; h: number; revenue: number; checks: number }[]
  return { cells: rows }
}

export function products(db: Database.Database, ctx: Ctx) {
  const sc = storeClause(ctx, 'sl.store_uuid')
  const q = (r: Range) =>
    db
      .prepare(
        `SELECT COALESCE(CAST(sl.product_id AS TEXT), sl.name_snapshot, sl.evotor_product_uuid) key,
                COALESCE(MAX(p.name), MAX(sl.name_snapshot), '—') name,
                COALESCE(MAX(c.name), 'Без группы') category,
                SUM(sl.qty) qty, SUM(sl.sum_kopecks) revenue, SUM(sl.discount_kop) discount
           FROM sales_lines sl
           LEFT JOIN products p ON p.id=sl.product_id
           LEFT JOIN categories c ON c.id=p.category_id
          WHERE sl.closed_at>=? AND sl.closed_at<? ${sc.sql}
          GROUP BY key ORDER BY revenue DESC`,
      )
      .all(r.fromMs, r.toMs, ...sc.args) as { key: string; name: string; category: string; qty: number; revenue: number; discount: number }[]
  const cur = q(ctx.range)
  const total = cur.reduce((s, x) => s + x.revenue, 0)
  const prevMap = new Map<string, number>()
  if (ctx.compareRanges.length) {
    for (const r of ctx.compareRanges) for (const x of q(r)) prevMap.set(x.key, (prevMap.get(x.key) ?? 0) + x.revenue / ctx.compareRanges.length)
  }
  let cum = 0
  const rows = cur.map((x) => {
    cum += x.revenue
    const pv = ctx.compareRanges.length ? Math.round(prevMap.get(x.key) ?? 0) : null
    return {
      ...x,
      share: total > 0 ? Math.round((x.revenue / total) * 1000) / 10 : 0,
      cumShare: total > 0 ? Math.round((cum / total) * 1000) / 10 : 0,
      abc: total > 0 ? (cum - x.revenue < total * 0.8 ? 'A' : cum - x.revenue < total * 0.95 ? 'B' : 'C') : 'C',
      prevRevenue: pv,
      delta: delta(x.revenue, pv),
    }
  })
  return { total, rows: rows.slice(0, ctx.limit), count: rows.length, limit: ctx.limit, returned: Math.min(rows.length, ctx.limit), truncated: rows.length > ctx.limit }
}

export function stores(db: Database.Database, ctx: Ctx) {
  const sc = storeClause(ctx, 'r.store_uuid')
  const rows = db
    .prepare(
      `SELECT r.store_uuid uuid, COALESCE(s.name, r.store_uuid) name,
              SUM(r.net_kop) revenue,
              SUM(CASE WHEN r.type='SELL' THEN 1 ELSE 0 END) checks,
              SUM(CASE WHEN r.type='SELL' THEN r.net_kop ELSE 0 END) sellRevenue,
              SUM(r.cups) cups
         FROM sales_receipts r
         LEFT JOIN evotor_stores e ON e.store_uuid=r.store_uuid
         LEFT JOIN stores s ON s.id=e.local_store_id
        WHERE r.closed_at>=? AND r.closed_at<? ${sc.sql}
        GROUP BY r.store_uuid ORDER BY revenue DESC`,
    )
    .all(ctx.range.fromMs, ctx.range.toMs, ...sc.args) as { uuid: string; name: string; revenue: number; checks: number; sellRevenue: number; cups: number }[]
  return { rows: rows.map((x) => ({ ...x, avgCheck: x.checks ? Math.round(x.sellRevenue / x.checks) : 0 })) }
}

export function quality(db: Database.Database, ctx: Ctx) {
  const sc = storeClause(ctx)
  const r = ctx.range
  const rec = db
    .prepare(`SELECT COUNT(*) n, MIN(closed_at) first, MAX(closed_at) last FROM sales_receipts WHERE closed_at>=? AND closed_at<? ${sc.sql}`)
    .get(r.fromMs, r.toMs, ...sc.args) as { n: number; first: number | null; last: number | null }
  const docs = db
    .prepare(`SELECT COUNT(*) n FROM evotor_docs WHERE type IN ('SELL','PAYBACK','CORRECTION') AND close_date_ms>=? AND close_date_ms<? ${sc.sql}`)
    .get(r.fromMs, r.toMs, ...sc.args) as { n: number }
  const noLines = db
    .prepare(
      `SELECT COUNT(*) n FROM sales_receipts s WHERE s.closed_at>=? AND s.closed_at<? ${sc.sql.replace(/store_uuid/g, 's.store_uuid')}
         AND NOT EXISTS (SELECT 1 FROM sales_lines l WHERE l.store_uuid=s.store_uuid AND l.doc_id=s.doc_id)`,
    )
    .get(r.fromMs, r.toMs, ...sc.args) as { n: number }
  const loy = db
    .prepare(
      `SELECT COALESCE(SUM(result_rub),0) rub FROM loyalty_ops WHERE kind='SELL' AND created_at>=? AND created_at<? ${storeClause(ctx, 'doc_store').sql}`,
    )
    .get(r.fromMs, r.toMs, ...storeClause(ctx, 'doc_store').args) as { rub: number }
  const rev = totals(db, ctx, r)
  const cardKop = Math.round(Number(loy.rub) * 100)
  return {
    receipts: rec.n,
    sourceDocs: docs.n,
    coveragePct: docs.n > 0 ? Math.round((rec.n / docs.n) * 1000) / 10 : null,
    missingReceipts: Math.max(0, docs.n - rec.n),
    receiptsWithoutLines: noLines.n,
    firstAt: rec.first,
    lastAt: rec.last,
    cardRevenueKop: cardKop,
    totalSellRevenueKop: rev.sellRevenue,
    cardSharePct: rev.sellRevenue > 0 ? Math.round((cardKop / rev.sellRevenue) * 1000) / 10 : null,
    cardExceedsTotal: cardKop > rev.sellRevenue + 100,
  }
}

export const DEFINITIONS = {
  revenue: 'Выручка = сумма чеков продажи минус сумма чеков возврата (в копейках), по времени закрытия чека.',
  checks: 'Чеки = количество чеков продажи (возвраты не считаются).',
  avg_check: 'Средний чек = выручка по чекам продажи / количество чеков продажи.',
  items: 'Позиции = штуки по строкам чеков (возвраты вычитаются).',
  cups: 'Чашки = позиции с признаком «считается чашкой».',
  discount: 'Скидки = сумма разницы между суммой позиции и суммой после скидки.',
  refunds: 'Возвраты = сумма чеков возврата.',
}

import type Database from 'better-sqlite3'

type Db = Database.Database
export type TimeseriesBucket = 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month'
export type TimeseriesMetric = 'checks' | 'revenueRub' | 'positions' | 'desserts' | 'newCards' | 'refundRub'

const BUCKET_MS: Record<Exclude<TimeseriesBucket, 'month'>, number> = {
  second: 1000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
}
const MAX_BUCKETS: Record<TimeseriesBucket, number> = {
  second: 86_400,
  minute: 44_640,
  hour: 8_760,
  day: 3_660,
  week: 520,
  month: 120,
}
const METRICS = new Set<TimeseriesMetric>(['checks', 'revenueRub', 'positions', 'desserts', 'newCards', 'refundRub'])
const DESSERT_RE = /(десерт|выпеч|сладк|пирож|круассан|маффин|кекс|торт|эклер|брауни|чизкейк|печень|вафл|синнабон|dessert|pastry|bakery|croissant|muffin|cake|brownie|cheesecake|cookie|waffle)/i

export function parseTimeBoundary(raw: string | null | undefined, fallback: number): number {
  if (!raw) return fallback
  if (/^\d{10,16}$/.test(raw.trim())) {
    const n = Number(raw.trim())
    return n < 1e11 ? n * 1000 : n
  }
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) throw new Error('invalid_time_boundary')
  return ms
}

export function bucketStart(ms: number, bucket: TimeseriesBucket): number {
  if (bucket === 'month') {
    const d = new Date(ms)
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
  }
  const size = BUCKET_MS[bucket]
  return Math.floor(ms / size) * size
}

function nextBucket(start: number, bucket: TimeseriesBucket): number {
  if (bucket === 'month') {
    const d = new Date(start)
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
  }
  return start + BUCKET_MS[bucket]
}

function emptyMetrics(metrics: TimeseriesMetric[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const m of metrics) out[m] = 0
  return out
}

type Point = { bucketStart: number; group: Record<string, string | null>; values: Record<string, number> }
const groupKey = (group: Record<string, string | null>) => Object.entries(group).map(([k, v]) => `${k}:${v ?? ''}`).join('|')

export function fetchTimeseries(db: Db, input: {
  from: string
  to: string
  bucket?: string
  metrics?: string
  groupBy?: string
  storeUuids?: string[]
  sellerId?: string | null
  limit?: number
}) {
  const from = parseTimeBoundary(input.from, Date.now() - 86_400_000)
  const to = parseTimeBoundary(input.to, Date.now())
  if (!(to > from)) throw new Error('invalid_range')
  const bucket = (input.bucket || 'hour') as TimeseriesBucket
  if (!['second', 'minute', 'hour', 'day', 'week', 'month'].includes(bucket)) throw new Error('invalid_bucket')
  const groupBy = (input.groupBy || 'none') as 'none' | 'store' | 'product' | 'seller'
  if (!['none', 'store', 'product', 'seller'].includes(groupBy)) throw new Error('invalid_group_by')
  const metrics = [...new Set((input.metrics || 'checks,revenueRub,positions,desserts,newCards').split(',').map((s) => s.trim()).filter(Boolean))] as TimeseriesMetric[]
  if (!metrics.length) throw new Error('metrics_required')
  for (const m of metrics) if (!METRICS.has(m)) throw new Error(`unknown_metric:${m}`)

  const first = bucketStart(from, bucket)
  const last = bucketStart(to, bucket)
  let count = 0
  for (let t = first; t <= last && count <= MAX_BUCKETS[bucket]; t = nextBucket(t, bucket)) count++
  if (count > MAX_BUCKETS[bucket]) throw new Error('range_too_large')

  const stores = (input.storeUuids ?? []).filter(Boolean)
  const storeSql = stores.length ? `AND store_uuid IN (${stores.map(() => '?').join(',')})` : ''
  const storeSqlSl = stores.length ? `AND sl.store_uuid IN (${stores.map(() => '?').join(',')})` : ''
  const storeSqlCi = stores.length ? `AND (store_uuid IS NULL OR store_uuid IN (${stores.map(() => '?').join(',')}))` : ''

  const points = new Map<string, Point>()
  const ensurePoint = (ms: number, group: Record<string, string | null>) => {
    const bs = bucketStart(ms, bucket)
    const k = `${bs}|${groupKey(group)}`
    let p = points.get(k)
    if (!p) {
      p = { bucketStart: bs, group, values: emptyMetrics(metrics) }
      points.set(k, p)
    }
    return p
  }
  const add = (p: Point, metric: TimeseriesMetric, value: number) => {
    if (metrics.includes(metric)) p.values[metric] += value
  }

  if (groupBy === 'seller') {
    try {
      const rows = db.prepare(`SELECT co.employee_name_snapshot AS seller, COALESCE(co.employee_uuid, co.employee_name_snapshot, 'unknown') AS sellerKey,
        co.occurred_at AS at, co.type, co.total_kop AS totalKop, co.doc_id AS docId, sl.qty, sl.sum_kopecks, p.is_dessert, sl.name_snapshot, p.name, c.name AS category
        FROM cash_operations co
        LEFT JOIN sales_lines sl ON sl.store_uuid=co.store_uuid AND sl.doc_id=co.doc_id
        LEFT JOIN products p ON p.id=sl.product_id
        LEFT JOIN categories c ON c.id=p.category_id
        WHERE co.occurred_at>=? AND co.occurred_at<=? AND co.type IN ('SELL','PAYBACK') ${stores.length ? `AND co.store_uuid IN (${stores.map(() => '?').join(',')})` : ''}`).all(from, to, ...stores) as Array<Record<string, unknown>>
      for (const r of rows) {
        const group = { sellerKey: String(r.sellerKey ?? 'unknown'), sellerName: r.seller ? String(r.seller) : null, sellerId: input.sellerId ?? null }
        if (input.sellerId && group.sellerKey !== input.sellerId) continue
        const p = ensurePoint(Number(r.at), group)
        add(p, 'revenueRub', Number(r.totalKop ?? 0) / 100)
        if (r.type === 'SELL') add(p, 'checks', 1)
        else add(p, 'refundRub', Math.abs(Number(r.totalKop ?? 0)) / 100)
        if (r.qty != null) add(p, 'positions', Number(r.qty))
        if (Number(r.is_dessert) === 1 || DESSERT_RE.test(`${r.category ?? ''} ${r.name ?? r.name_snapshot ?? ''}`)) add(p, 'desserts', Number(r.qty ?? 0))
      }
    } catch { /* old DB */ }
  } else if (groupBy === 'product') {
    try {
      const rows = db.prepare(`SELECT sl.closed_at AS at, sl.store_uuid AS storeUuid, COALESCE(CAST(sl.product_id AS TEXT), sl.name_snapshot, sl.evotor_product_uuid, 'unknown') AS productKey,
        COALESCE(p.name, sl.name_snapshot, '—') AS productName, sl.qty, sl.sum_kopecks, p.is_dessert, c.name AS category
        FROM sales_lines sl LEFT JOIN products p ON p.id=sl.product_id LEFT JOIN categories c ON c.id=p.category_id
        WHERE sl.closed_at>=? AND sl.closed_at<=? ${storeSqlSl}`).all(from, to, ...stores) as Array<Record<string, unknown>>
      for (const r of rows) {
        const p = ensurePoint(Number(r.at), { productKey: String(r.productKey), productName: String(r.productName), storeUuid: r.storeUuid ? String(r.storeUuid) : null })
        add(p, 'positions', Number(r.qty ?? 0))
        add(p, 'revenueRub', Number(r.sum_kopecks ?? 0) / 100)
        if (Number(r.is_dessert) === 1 || DESSERT_RE.test(`${r.category ?? ''} ${r.productName ?? ''}`)) add(p, 'desserts', Number(r.qty ?? 0))
      }
    } catch { /* old DB */ }
  } else {
    try {
      const rows = db.prepare(`SELECT store_uuid AS storeUuid, closed_at AS at, type, net_kop AS netKop FROM sales_receipts WHERE closed_at>=? AND closed_at<=? ${storeSql}`).all(from, to, ...stores) as Array<Record<string, unknown>>
      for (const r of rows) {
        const group: Record<string, string | null> = groupBy === 'store' ? { storeUuid: String(r.storeUuid ?? '') } : {}
        const p = ensurePoint(Number(r.at), group)
        if (r.type === 'SELL') { add(p, 'checks', 1); add(p, 'revenueRub', Number(r.netKop ?? 0) / 100) }
        else add(p, 'refundRub', Math.abs(Number(r.netKop ?? 0)) / 100)
      }
    } catch { /* old DB */ }
    try {
      const rows = db.prepare(`SELECT sl.store_uuid AS storeUuid, sl.closed_at AS at, sl.qty, p.is_dessert, sl.name_snapshot, p.name, c.name AS category
        FROM sales_lines sl LEFT JOIN products p ON p.id=sl.product_id LEFT JOIN categories c ON c.id=p.category_id
        WHERE sl.closed_at>=? AND sl.closed_at<=? ${storeSqlSl}`).all(from, to, ...stores) as Array<Record<string, unknown>>
      for (const r of rows) {
        const p = ensurePoint(Number(r.at), groupBy === 'store' ? { storeUuid: String(r.storeUuid ?? '') } : {})
        add(p, 'positions', Number(r.qty ?? 0))
        if (Number(r.is_dessert) === 1 || DESSERT_RE.test(`${r.category ?? ''} ${r.name ?? r.name_snapshot ?? ''}`)) add(p, 'desserts', Number(r.qty ?? 0))
      }
    } catch { /* old DB */ }
  }

  if (metrics.includes('newCards')) {
    try {
      const rows = db.prepare(`SELECT user_id AS userId, created_at AS at, store_uuid AS storeUuid, COALESCE(employee_uuid, 'unknown') AS sellerKey
        FROM card_issuances WHERE created_at>=? AND created_at<=? AND COALESCE(is_guest_card,0)=0 ${storeSqlCi}`).all(from, to, ...stores) as Array<Record<string, unknown>>
      const seen = new Set<number>()
      for (const r of rows) {
        const uid = Number(r.userId)
        if (seen.has(uid)) continue
        seen.add(uid)
        const group: Record<string, string | null> = groupBy === 'store' ? { storeUuid: String(r.storeUuid ?? '') } : groupBy === 'seller' ? { sellerKey: String(r.sellerKey ?? 'unknown'), sellerName: null, sellerId: input.sellerId ?? null } : {}
        if (groupBy === 'seller' && input.sellerId && group.sellerKey !== input.sellerId) continue
        const p = ensurePoint(Number(r.at), group)
        add(p, 'newCards', 1)
      }
    } catch { /* old DB */ }
  }

  const series = [...points.values()].sort((a, b) => a.bucketStart - b.bucketStart || groupKey(a.group).localeCompare(groupKey(b.group)))
  const limited = Math.max(1, Math.min(10000, input.limit ?? 5000))
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    bucket,
    groupBy,
    metrics,
    points: series.length,
    series: series.slice(0, limited).map((p) => ({ bucketStart: new Date(p.bucketStart).toISOString(), group: p.group, metrics: p.values })),
    truncated: series.length > limited,
  }
}

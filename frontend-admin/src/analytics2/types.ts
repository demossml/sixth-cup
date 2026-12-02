export type Delta = { abs: number; pct: number | null } | null
export type Kpi = { key: string; value: number; prev: number | null; delta: Delta }
export type Meta = {
  asOf: number
  timezone: string
  dayStartHour: number
  range: { from: string; to: string; fromMs: number; toMs: number; days: number }
  compare: { mode: string; windows: { from: string; to: string }[] } | null
  grain: 'hour' | 'day' | 'week' | 'month'
  coverage: { receipts: number; sourceDocs: number; coveragePct: number | null }
  definitions: Record<string, string>
}
export type SummaryResp = { meta: Meta; kpis: Kpi[]; refundsCount: number }
export type Point = { t: string; revenue: number; checks: number }
export type SeriesResp = { meta: Meta; grain: string; points: Point[]; compare: Point[] | null }
export type HeatResp = { meta: Meta; cells: { d: number; h: number; revenue: number; checks: number }[] }
export type ProductRow = {
  key: string; name: string; category: string; qty: number; revenue: number; discount: number
  share: number; cumShare: number; abc: 'A' | 'B' | 'C'; prevRevenue: number | null; delta: Delta
}
export type ProductsResp = { meta: Meta; total: number; count: number; rows: ProductRow[] }
export type StoreRow = { uuid: string; name: string; revenue: number; checks: number; sellRevenue: number; cups: number; avgCheck: number }
export type StoresResp = { meta: Meta; rows: StoreRow[] }
export type QualityResp = {
  meta: Meta; receipts: number; sourceDocs: number; coveragePct: number | null; missingReceipts: number
  receiptsWithoutLines: number; firstAt: number | null; lastAt: number | null
  cardRevenueKop: number; totalSellRevenueKop: number; cardSharePct: number | null; cardExceedsTotal: boolean
  dayStartHour: number
}

export type Filters = {
  preset: string
  from: string
  to: string
  compare: 'none' | 'prev_period' | 'prev_year' | 'same_weekday_avg4'
  stores: string[]
}
export const DEFAULT_FILTERS: Filters = { preset: '7d', from: '', to: '', compare: 'prev_period', stores: [] }

export function filtersToQuery(f: Filters, extra: Record<string, string | number> = {}): string {
  const p = new URLSearchParams()
  p.set('preset', f.preset)
  if (f.preset === 'custom') {
    if (f.from) p.set('from', f.from)
    if (f.to) p.set('to', f.to)
  }
  if (f.compare !== 'none') p.set('compare', f.compare)
  if (f.stores.length) p.set('stores', f.stores.join(','))
  for (const [k, v] of Object.entries(extra)) p.set(k, String(v))
  return p.toString()
}

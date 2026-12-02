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

export type MarginRow = {
  key: string; name: string; category: string; qty: number; revenue: number
  cost: number | null; profit: number | null; marginPct: number | null; markupPct: number | null; share: number
}
export type MarginResp = {
  meta: Meta
  totals: {
    revenue: number; pricedRevenue: number; cost: number; grossProfit: number
    marginPct: number | null; costCoveragePct: number | null; rows: number; rowsWithoutCost: number
  }
  rows: MarginRow[]
  rowsWithoutCost: MarginRow[]
}
export type CustomerTop = {
  cardId: string; cardMasked: string; visits: number; revenue: number; avgCheck: number
  lastAt: number; recencyDays: number; isNew: boolean; segment: string
}
export type CustomersResp = {
  meta: Meta
  totals: {
    receipts: number; revenue: number; receiptsWithCard: number; identifiedPct: number | null
    cards: number; newCards: number; returningCards: number; repeatPct: number | null
    cardRevenue: number; cardRevenueSharePct: number | null; avgVisits: number | null; avgCardCheck: number | null
  }
  byVisits: { label: string; value: number }[]
  byRecency: { label: string; value: number }[]
  segments: { name: string; cards: number; revenue: number; sharePct: number }[]
  top: CustomerTop[]
}
export type Alert = { code: string; level: 'bad' | 'warn' | 'info'; title: string; detail: string; tab?: string }
export type AlertsResp = { meta: Meta; rows: Alert[] }
export type ReceiptRow = {
  storeUuid: string; storeName: string; docId: string; type: string; closedAt: number
  netKop: number; discountKop: number; qty: number; lines: number; cardId: string | null
  localHour: number; localDay: string
}
export type ReceiptsResp = { meta: Meta; rows: ReceiptRow[] }
export type ReceiptResp = {
  receipt: ReceiptRow & { baseDocId: string | null; deviceUuid: string | null }
  lines: { productUuid: string; name: string; qty: number; sumKop: number; unitPriceKop: number | null; discountKop: number }[]
}
export type SavedView = { name: string; query: string; createdAt: number }
export type ViewsResp = { rows: SavedView[] }
export type Goals = { dayRevenueKop: number | null; monthRevenueKop: number | null }

/** Фильтры из строки запроса: ссылку можно сохранить как представление и открыть снова. */
export function filtersFromSearch(search: string): Filters {
  const p = new URLSearchParams(search.replace(/^\?/, ''))
  const preset = p.get('preset') ?? DEFAULT_FILTERS.preset
  const compare = (p.get('compare') ?? 'none') as Filters['compare']
  return {
    preset,
    from: p.get('from') ?? '',
    to: p.get('to') ?? '',
    compare: ['none', 'prev_period', 'prev_year', 'same_weekday_avg4'].includes(compare) ? compare : 'none',
    stores: (p.get('stores') ?? '').split(',').filter(Boolean),
  }
}

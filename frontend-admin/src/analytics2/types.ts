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
export type ProductsResp = { meta: Meta; total: number; count: number; rows: ProductRow[]; limit?: number; returned?: number; truncated?: boolean }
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
  key: string; productId?: number | null; name: string; category: string; qty: number; revenue: number
  unitCost?: number | null; avgSalePrice?: number
  cost: number | null; profit: number | null; marginPct: number | null; markupPct: number | null; share: number
  costSource?: 'tech_card' | 'invoice' | 'manual' | 'missing' | 'mixed'
  missing?: boolean
}
export type MarginResp = {
  meta: Meta
  totals: {
    revenue: number; pricedRevenue: number; unpricedRevenue?: number; cost: number; grossProfit: number
    marginPct: number | null; knownMarginPct?: number | null; costCoveragePct: number | null; complete?: boolean; rows: number; rowsWithoutCost: number
  }
  rows: MarginRow[]
  rowsWithoutCost: MarginRow[]
}

export type PeaksCell = {
  dow: number; slot: number; hour: number; minute: number; label: string; open: boolean; closed?: boolean
  revenue: number; checks: number; cups: number; cost: number; profit: number | null; marginPct: number | null
  costMissing: boolean; avgRevenue: number; avgChecks: number; avgCheck: number; occurrences: number
  receiptsWithCard: number; repeatReceipts: number; repeatPct: number | null
  peakRank: number | null; isPeak: boolean; isLow: boolean
  scheduledStaffAvg: number; scheduledStaffSum: number; scheduledStaff: number
  recommendedStaff: number; staffGap: number; staffStatus: 'ok' | 'shortage' | 'surplus'
}
export type PeakDate = { date: string; dow: number; open?: boolean; revenue: number; checks: number; cups: number; avgCheck: number; peakSlot: number | null; deviationPct: number | null; repeatReceipts?: number; receiptsWithCard?: number }
export type PeakLowWindow = { startSlot: number; endSlot: number; startLabel: string; endLabel: string; minutes: number; avgRevenue: number; staffAvailable: number; requiresCover: boolean; reason: string }
export type PeakForecastRow = { dow: number; slot: number; label: string; revenueKop: number; checks: number; cups: number; weeksUsed: number; confidence: 'low' | 'medium' | 'high' }
export type PeaksResp = {
  meta: Meta; grain: 'hour' | '30m'; mode: 'avg' | 'sum'; slots: number; slotMinutes: number; breakMinutes: number
  occurrencesBasis: 'store_hours' | 'open_time' | 'unknown'; smallSample: boolean; coverageDays: number
  periodTotals: { revenueKop: number; checks: number; cups: number; grossProfitKop: number | null; costMissing: boolean; avgCheckKop: number; receiptsWithCard: number; repeatReceipts: number; repeatPct: number | null }
  totals: { revenue: number; checks: number; cups: number; avgCheck: number }
  occurrences: Record<string, number>
  cells: PeaksCell[]
  weekdays: { dow: number; label: string; occurrences: number; totalRevenueKop: number; totalChecks: number; avgRevenue: number; avgChecks: number; avgCheck: number; peakSlots: number[]; lowWindows: PeakLowWindow[]; recommendedBreaks: PeakLowWindow[]; shortageSlots: number[]; dates: PeakDate[] }[]
  forecast: PeakForecastRow[]
}
export type PeakDayResp = { meta: Meta; peaks: PeaksResp; topProducts: { name: string; qty: number; revenue: number }[] }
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
export type Alert = { code: string; level: 'bad' | 'warn' | 'info'; title: string; detail: string; action?: string; tab?: string }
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

/* ───────── Новые контракты 2026-12-15 ───────── */
export type HourlyPoint = {
  hour: number; value: number; open?: boolean; revenueKop: number; sellRevenueKop?: number;
  checks: number; cups: number; avgCheckKop: number
}
export type HourlyResp = {
  meta?: Meta
  metric: 'revenue' | 'checks' | 'cups' | 'avg_check'
  nowHour?: number
  compareMode?: string
  compareLabel?: string | null
  hours: HourlyPoint[]
  compareHours: HourlyPoint[] | null
  peakHours: number[]
  idleHours: number[]
  openHours: number[]
  closedHours: number[]
  openHoursSource: string
  coverageDays: number
  coverageReceipts: number
  staffing: {
    scheduledByHour: (number | null)[]
    recommendedByHour: (number | null)[]
    scheduleAvailable: boolean
  } | null
}
export type RankingResp = {
  meta: Meta
  metric: string
  rows: { key: string; name: string; category: string; qty: number; revenueKop: number; costKop: number | null; profitKop: number | null; marginPct: number | null; sharePct?: number; abc?: string; prevRevenue?: number | null; deltaPct?: number | null }[]
  rowsWithoutCost?: { key: string; name: string; category: string; qty: number; revenueKop: number }[]
}
export type MenuMatrixRow = {
  key: string; name: string; category: string; qty: number; revenueKop: number;
  costKop: number | null; profitKop: number | null; marginPct: number | null; share: number; quadrant: string
}
export type MenuMatrixResp = {
  meta: Meta
  thresholds: { qtyMedian: number; marginMedian: number; revenueMedian?: number }
  rows: MenuMatrixRow[]
  rowsWithoutCost: { key: string; name: string; category: string; qty: number; revenueKop: number }[]
}
export type StaffingResp = {
  meta: Meta
  capacityPerHour: number
  minStaffOpen: number
  coverageDays: number
  scheduleAvailable: boolean
  openHoursSource: string
  hours: { hour: number; checks: number; cups?: number; revenueKop: number; scheduled: number | null; recommended: number | null; gap: number | null }[]
  warnings: string[]
}
export type LiveResp = {
  meta: Meta
  store: { uuid: string; name: string | null } | null
  today: {
    revenueKop: number; compareRevenueKop: number | null; compareLabel: string | null;
    checks: number; prevChecks: number | null; avgCheckKop: number; items: number; cups: number;
    discountKop: number; refundsKop: number; grossProfitKop: number; marginPct: number | null;
    costCoveragePct: number | null; costRowsWithoutCost: number; marginComplete?: boolean; marginUnpricedRevenueKop?: number
  }
  goal: { dayRevenueKop: number | null; progressPct: number | null }
  hourly: HourlyResp
  alerts: Alert[]
  topProducts: { key: string; name: string; qty: number; revenueKop: number; marginPct: number | null }[]
  bottomProducts?: { key: string; name: string; qty: number; revenueKop: number; marginPct: number | null }[]
  cash: CashLiveResp
  stock: { stockValueKop: number; lowCount: number; negativeCount: number; expiringCount: number; writeoffFailed24h: number; lowItems: any[]; negativeItems: any[]; expiring: any[] } | null
  queue: { activePreorders: number; activeKitchen: number; overdue: number; avgWaitMin: number | null } | null
  health: { failedDocs: number; outboxPending: number; stores: number }
  guests: { receiptsWithCard: number; receipts: number; identifiedPct: number | null; newCards: number; returningCards: number }
  lastOps: CashOpRow[]
}
export type CashPaymentMix = { cashKop: number; cardKop: number; otherKop: number; unknownKop: number; totalKop: number }
export type CashDayRow = {
  day: string; cashSalesKop: number; cardSalesKop: number; otherSalesKop: number; unknownSalesKop: number;
  cashRefundsKop: number; cardRefundsKop: number; cashIncomeKop: number; cashOutcomeKop: number
}
export type CashShiftRow = {
  storeUuid: string; storeName: string; sessionId: string; sessionNumber: string | null; deviceUuid: string | null;
  openedAt: number | null; openedByUuid: string | null; openedByName: string | null;
  closedAt: number | null; closedByUuid: string | null; closedByName: string | null;
  status: string; durationMin: number | null; revenueKop: number | null; cashCloseKop: number | null; openingFloatKop: number | null;
  openingFloatSource: string | null; salesNetKop: number; cashSalesKop: number; cardSalesKop: number; otherSalesKop: number; unknownSalesKop: number;
  cashRefundsKop: number; cashIncomeKop: number; cashOutcomeKop: number; expectedCashKop: number | null; discrepancyKop: number | null;
  payoutsCount: number
}
export type CashSummaryResp = {
  meta: Meta
  sales: CashPaymentMix; refunds: CashPaymentMix; paymentMix: { method: string; amountKop: number }[];
  cashIncomeKop: number; cashOutcomeKop: number; payoutsCount: number; netCashKop: number; netCardKop: number; shiftCount?: number; openShiftCount?: number;
  unknownSharePct: number; payoutsByCategory: { categoryId: number | null; categoryName: string; count: number; amountKop: number }[];
  shifts: { total: number; open: number; closed: number };
  series: CashDayRow[]
}
export type CashOpRow = {
  storeUuid: string; docId: string; type: string; sessionId: string | null; sessionNumber: string | null;
  deviceUuid: string | null; occurredAt: number; localDay: string; localHour: number;
  employeeUuid: string | null; employeeCode: number | null; employeeName: string | null;
  totalKop: number; cashKop: number; cardKop: number; otherKop: number; unknownKop: number;
  categoryId: number | null; categoryName: string | null; receiver: string | null; note: string | null;
  fiscalDocumentNumber: string | null; baseDocId: string | null; payments?: { lineNo: number; method: string; amountKop: number; systemCode: string | null; systemName: string | null }[]
}
export type CashAlertsResp = { meta: Meta; rows: { code: string; level: 'bad' | 'warn' | 'info'; title: string; detail: string; storeUuid?: string; sessionId?: string | null; tab?: string }[] }
export type CashLiveResp = Omit<CashSummaryResp, 'meta'> & { openShifts?: CashShiftRow[];
  shift: {
    storeUuid: string; storeName: string; sessionId: string; sessionNumber: string | null; status: string;
    openedAt: number | null; openedByUuid: string | null; openedByName: string | null;
    closedAt: number | null; closedByUuid: string | null; closedByName: string | null;
    durationMin: number | null; revenueKop: number | null; cashCloseKop: number | null; openingFloatKop: number | null;
    expectedCashKop?: number | null; discrepancyKop?: number | null;
  } | null
  payouts: CashOpRow[]
  lastOps: CashOpRow[]
  alerts: { code: string; level: 'bad' | 'warn' | 'info'; title: string; detail: string; tab?: string }[]
}

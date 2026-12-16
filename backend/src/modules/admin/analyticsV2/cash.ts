/** Кассовая дисциплина: чтение cash_* и расчёт денежных потоков/смен. Только чтение + ручные пометки. */
import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'
import { addDays } from './time'

function shiftPeriodWhere(ctx: CashRangeCtx, alias = 'cash_shifts') {
  const sc = storeClause({ stores: ctx.stores } as Ctx, `${alias}.store_uuid`)
  return {
    sql: `((${alias}.opened_at IS NOT NULL AND ${alias}.opened_at<=? AND (${alias}.closed_at IS NULL OR ${alias}.closed_at>=?))
           OR (${alias}.opened_at IS NULL AND ${alias}.updated_at>=?)) ${sc.sql}`,
    args: [ctx.range.toMs, ctx.range.fromMs, ctx.range.fromMs, ...sc.args],
  }
}

export type CashRangeCtx = Pick<Ctx, 'stores' | 'range' | 'now' | 'tz' | 'dayStartHour'>

type ShiftRow = {
  store_uuid: string; session_id: string; session_number: string | null; device_uuid: string | null
  opened_at: number | null; opened_by_uuid: string | null; opened_by_code: number | null; opened_by_name: string | null
  closed_at: number | null; closed_by_uuid: string | null; closed_by_code: number | null; closed_by_name: string | null
  revenue_kop: number | null; cash_close_kop: number | null; opening_float_kop: number | null
  status: string; source: string; updated_at: number
}

type OpRow = Record<string, unknown> & { total_kop: number; cash_kop: number; card_kop: number; other_kop: number; unknown_kop: number }

function storeName(db: Database.Database, storeUuid: string): string {
  try {
    const r = db.prepare(`SELECT COALESCE(s.name, e.store_uuid) AS name FROM evotor_stores e LEFT JOIN stores s ON s.id=e.local_store_id WHERE e.store_uuid=?`).get(storeUuid) as { name: string } | undefined
    return r?.name ?? storeUuid
  } catch { return storeUuid }
}

function safeAll<T>(db: Database.Database, sql: string, ...args: unknown[]): T[] {
  try { return db.prepare(sql).all(...args) as T[] } catch { return [] }
}

function safeGet<T>(db: Database.Database, sql: string, ...args: unknown[]): T | undefined {
  try { return db.prepare(sql).get(...args) as T | undefined } catch { return undefined }
}

function cashTotals(db: Database.Database, ctx: CashRangeCtx, range?: { fromDay: string; toDay: string }) {
  const sc = storeClause({ stores: ctx.stores } as Ctx, 'store_uuid')
  const from = range?.fromDay ?? ctx.range.fromDay
  const to = range?.toDay ?? ctx.range.toDay
  const rows = safeAll<Record<string, number | string>>(
    db,
    `SELECT type,
            COALESCE(SUM(total_kop),0) total, COALESCE(SUM(cash_kop),0) cash,
            COALESCE(SUM(card_kop),0) card, COALESCE(SUM(other_kop),0) other,
            COALESCE(SUM(unknown_kop),0) unknown, COUNT(*) n
       FROM cash_operations WHERE local_day>=? AND local_day<=? ${sc.sql} GROUP BY type`,
    from, to, ...sc.args,
  )
  const by = new Map(rows.map((r) => [String(r.type), r]))
  const pick = (type: string) => by.get(type) ?? { total: 0, cash: 0, card: 0, other: 0, unknown: 0, n: 0 }
  const sell = pick('SELL')
  const payback = pick('PAYBACK')
  const income = pick('CASH_INCOME')
  const outcome = pick('CASH_OUTCOME')
  const refund = {
    cashKop: Math.abs(Number(payback.cash) || 0),
    cardKop: Math.abs(Number(payback.card) || 0),
    otherKop: Math.abs(Number(payback.other) || 0),
    unknownKop: Math.abs(Number(payback.unknown) || 0),
    totalKop: Math.abs(Number(payback.total) || 0),
    count: Number(payback.n) || 0,
  }
  const cashSales = Number(sell.cash) || 0
  const cardSales = Number(sell.card) || 0
  const otherSales = Number(sell.other) || 0
  const unknownSales = Number(sell.unknown) || 0
  const cashIncome = Math.abs(Number(income.total) || 0)
  const cashOutcome = Math.abs(Number(outcome.total) || 0)
  const payoutsRows = safeAll<{ category_id: number | null; category_name: string | null; n: number; amount: number }>(
    db,
    `SELECT COALESCE(m.category_id, c.category_id) AS category_id,
            COALESCE(m.category_name, c.category_name) AS category_name,
            COUNT(*) n, COALESCE(SUM(-c.total_kop),0) amount
       FROM cash_operations c
       LEFT JOIN cash_manual_notes m ON m.id=(
         SELECT id FROM cash_manual_notes WHERE store_uuid=c.store_uuid AND doc_id=c.doc_id ORDER BY id DESC LIMIT 1
       )
      WHERE c.type='CASH_OUTCOME' AND c.local_day>=? AND c.local_day<=? ${storeClause({ stores: ctx.stores } as Ctx, 'c.store_uuid').sql}
      GROUP BY 1, 2 ORDER BY amount DESC`,
    from, to, ...storeClause({ stores: ctx.stores } as Ctx, 'c.store_uuid').args,
  )
  return {
    sales: { cashKop: cashSales, cardKop: cardSales, otherKop: otherSales, unknownKop: unknownSales, totalKop: Number(sell.total) || 0, count: Number(sell.n) || 0 },
    refunds: refund,
    cashIncomeKop: cashIncome,
    cashOutcomeKop: cashOutcome,
    payoutsCount: Number(outcome.n) || 0,
    netCashKop: cashSales - refund.cashKop + cashIncome - cashOutcome,
    netCardKop: cardSales - refund.cardKop,
    unknownSharePct: (() => {
      const base = Math.abs(Number(sell.total) || 0) + refund.totalKop
      return base > 0 ? Math.round((Math.abs(unknownSales + refund.unknownKop) / base) * 1000) / 10 : 0
    })(),
    payoutsByCategory: payoutsRows.map((r) => ({
      categoryId: r.category_id, categoryName: r.category_name ?? 'Не указана', count: r.n, amountKop: Number(r.amount) || 0,
    })),
  }
}

function paymentMix(db: Database.Database, ctx: CashRangeCtx, range?: { fromDay: string; toDay: string }) {
  const sc = storeClause({ stores: ctx.stores } as Ctx, 'c.store_uuid')
  const from = range?.fromDay ?? ctx.range.fromDay
  const to = range?.toDay ?? ctx.range.toDay
  return safeAll<{ method: string; amountKop: number }>(
    db,
    `SELECT p.method, COALESCE(SUM(p.amount_kop),0) AS amountKop
       FROM cash_payments p JOIN cash_operations c ON c.store_uuid=p.store_uuid AND c.doc_id=p.doc_id
      WHERE c.type IN ('SELL','PAYBACK') AND c.local_day>=? AND c.local_day<=? ${sc.sql}
      GROUP BY p.method ORDER BY ABS(amountKop) DESC`,
    from, to, ...sc.args,
  ).map((r) => ({ method: r.method, amountKop: Number(r.amountKop) || 0 }))
}

function cashSeries(db: Database.Database, ctx: CashRangeCtx) {
  const sc = storeClause({ stores: ctx.stores } as Ctx, 'store_uuid')
  const rows = safeAll<Record<string, number | string>>(
    db,
    `SELECT local_day day,
            COALESCE(SUM(CASE WHEN type='SELL' THEN cash_kop ELSE 0 END),0) cashSales,
            COALESCE(SUM(CASE WHEN type='SELL' THEN card_kop ELSE 0 END),0) cardSales,
            COALESCE(SUM(CASE WHEN type='SELL' THEN other_kop ELSE 0 END),0) otherSales,
            COALESCE(SUM(CASE WHEN type='SELL' THEN unknown_kop ELSE 0 END),0) unknownSales,
            COALESCE(SUM(CASE WHEN type='PAYBACK' THEN -cash_kop ELSE 0 END),0) cashRefunds,
            COALESCE(SUM(CASE WHEN type='PAYBACK' THEN -card_kop ELSE 0 END),0) cardRefunds,
            COALESCE(SUM(CASE WHEN type='CASH_INCOME' THEN total_kop ELSE 0 END),0) cashIncome,
            COALESCE(SUM(CASE WHEN type='CASH_OUTCOME' THEN -total_kop ELSE 0 END),0) cashOutcome
       FROM cash_operations WHERE local_day>=? AND local_day<=? ${sc.sql} GROUP BY local_day ORDER BY local_day`,
    ctx.range.fromDay, ctx.range.toDay, ...sc.args,
  )
  const map = new Map(rows.map((r) => [String(r.day), r]))
  const out: Record<string, unknown>[] = []
  for (let d = ctx.range.fromDay; d <= ctx.range.toDay; d = addDays(d, 1)) {
    const r = map.get(d)
    out.push({
      day: d,
      cashSalesKop: Number(r?.cashSales ?? 0), cardSalesKop: Number(r?.cardSales ?? 0),
      otherSalesKop: Number(r?.otherSales ?? 0), unknownSalesKop: Number(r?.unknownSales ?? 0),
      cashRefundsKop: Number(r?.cashRefunds ?? 0), cardRefundsKop: Number(r?.cardRefunds ?? 0),
      cashIncomeKop: Number(r?.cashIncome ?? 0), cashOutcomeKop: Number(r?.cashOutcome ?? 0),
    })
  }
  return out
}

function shiftAggregates(db: Database.Database, ctx: CashRangeCtx, sessionId: string): {
  salesNetKop: number; cashSalesKop: number; cardSalesKop: number; otherSalesKop: number; unknownSalesKop: number
  cashRefundsKop: number; cashIncomeKop: number; cashOutcomeKop: number; payoutsCount: number
} {
  const sc = storeClause({ stores: ctx.stores } as Ctx, 'store_uuid')
  const r = safeGet<Record<string, number>>(
    db,
    `SELECT
       COALESCE(SUM(CASE WHEN type='SELL' THEN total_kop WHEN type='PAYBACK' THEN total_kop ELSE 0 END),0) salesNetKop,
       COALESCE(SUM(CASE WHEN type='SELL' THEN cash_kop ELSE 0 END),0) cashSalesKop,
       COALESCE(SUM(CASE WHEN type='SELL' THEN card_kop ELSE 0 END),0) cardSalesKop,
       COALESCE(SUM(CASE WHEN type='SELL' THEN other_kop ELSE 0 END),0) otherSalesKop,
       COALESCE(SUM(CASE WHEN type='SELL' THEN unknown_kop ELSE 0 END),0) unknownSalesKop,
       COALESCE(SUM(CASE WHEN type='PAYBACK' THEN -cash_kop ELSE 0 END),0) cashRefundsKop,
       COALESCE(SUM(CASE WHEN type='CASH_INCOME' THEN total_kop ELSE 0 END),0) cashIncomeKop,
       COALESCE(SUM(CASE WHEN type='CASH_OUTCOME' THEN -total_kop ELSE 0 END),0) cashOutcomeKop,
       COALESCE(SUM(CASE WHEN type='CASH_OUTCOME' THEN 1 ELSE 0 END),0) payoutsCount
     FROM cash_operations WHERE session_id=? ${sc.sql}`,
    sessionId, ...sc.args,
  )
  return {
    salesNetKop: Number(r?.salesNetKop ?? 0), cashSalesKop: Number(r?.cashSalesKop ?? 0),
    cardSalesKop: Number(r?.cardSalesKop ?? 0), otherSalesKop: Number(r?.otherSalesKop ?? 0),
    unknownSalesKop: Number(r?.unknownSalesKop ?? 0), cashRefundsKop: Number(r?.cashRefundsKop ?? 0),
    cashIncomeKop: Number(r?.cashIncomeKop ?? 0), cashOutcomeKop: Number(r?.cashOutcomeKop ?? 0),
    payoutsCount: Number(r?.payoutsCount ?? 0),
  }
}

export function cashSummary(db: Database.Database, ctx: CashRangeCtx) {
  const sw = shiftPeriodWhere(ctx)
  const shifts = safeAll<{ status: string; n: number }>(
    db,
    `SELECT status, COUNT(*) n FROM cash_shifts WHERE ${sw.sql} GROUP BY status`,
    ...sw.args,
  )
  const totals = cashTotals(db, ctx)
  const total = shifts.reduce((s, r) => s + r.n, 0)
  const open = shifts.filter((r) => r.status === 'OPEN').reduce((s, r) => s + r.n, 0)
  return {
    ...totals,
    paymentMix: paymentMix(db, ctx),
    series: cashSeries(db, ctx),
    shiftCount: total,
    openShiftCount: open,
    shifts: {
      total,
      open,
      closed: shifts.filter((r) => r.status === 'CLOSED').reduce((s, r) => s + r.n, 0),
    },
  }
}

function mapOpRow(r: Record<string, unknown>) {
  return {
    storeUuid: String(r.store_uuid), docId: String(r.doc_id), sessionId: r.session_id ? String(r.session_id) : null,
    sessionNumber: r.session_number ? String(r.session_number) : null, deviceUuid: r.device_uuid ? String(r.device_uuid) : null,
    type: String(r.type), occurredAt: Number(r.occurred_at ?? 0), localDay: String(r.local_day ?? ''), localHour: Number(r.local_hour ?? 0),
    employeeUuid: r.employee_uuid ? String(r.employee_uuid) : null, employeeCode: r.employee_code == null ? null : Number(r.employee_code),
    employeeName: r.employee_name_snapshot ? String(r.employee_name_snapshot) : null,
    totalKop: Number(r.total_kop ?? 0), cashKop: Number(r.cash_kop ?? 0), cardKop: Number(r.card_kop ?? 0),
    otherKop: Number(r.other_kop ?? 0), unknownKop: Number(r.unknown_kop ?? 0),
    categoryId: r.category_id == null ? null : Number(r.category_id), categoryName: r.category_name ? String(r.category_name) : null,
    receiver: r.receiver ? String(r.receiver) : null, fiscalDocumentNumber: r.fiscal_document_number ? String(r.fiscal_document_number) : null,
    baseDocId: r.base_doc_id ? String(r.base_doc_id) : null, note: r.note ? String(r.note) : null,
  }
}

export function cashShifts(db: Database.Database, ctx: CashRangeCtx) {
  const sc = storeClause({ stores: ctx.stores } as Ctx, 'store_uuid')
  const shifts = safeAll<ShiftRow>(
    db,
    `SELECT * FROM cash_shifts WHERE 1=1 ${sc.sql}
       AND ((opened_at IS NOT NULL AND opened_at<=? AND (closed_at IS NULL OR closed_at>=?))
         OR (opened_at IS NULL AND updated_at>=?))
     ORDER BY COALESCE(opened_at, closed_at, updated_at) DESC LIMIT 500`,
    ...sc.args, ctx.range.toMs, ctx.range.fromMs, ctx.range.fromMs,
  )
  return {
    rows: shifts.map((s) => {
      const a = shiftAggregates(db, ctx, s.session_id)
      const expected = s.opening_float_kop == null ? null : s.opening_float_kop + a.cashSalesKop - a.cashRefundsKop + a.cashIncomeKop - a.cashOutcomeKop
      const discrepancy = expected == null || s.cash_close_kop == null ? null : s.cash_close_kop - expected
      return {
        storeUuid: s.store_uuid, storeName: storeName(db, s.store_uuid), sessionId: s.session_id,
        sessionNumber: s.session_number, deviceUuid: s.device_uuid,
        openedAt: s.opened_at, openedByUuid: s.opened_by_uuid, openedByCode: s.opened_by_code, openedByName: s.opened_by_name,
        closedAt: s.closed_at, closedByUuid: s.closed_by_uuid, closedByCode: s.closed_by_code, closedByName: s.closed_by_name,
        durationMin: s.opened_at && s.closed_at ? Math.max(0, Math.round((s.closed_at - s.opened_at) / 60_000)) : null,
        revenueKop: s.revenue_kop, cashCloseKop: s.cash_close_kop, openingFloatKop: s.opening_float_kop,
        expectedCashKop: expected, discrepancyKop: discrepancy, status: s.status,
        ...a,
      }
    }),
  }
}

export function cashLive(db: Database.Database, ctx: CashRangeCtx) {
  const summary = cashSummary(db, ctx)
  const payouts = safeAll<Record<string, unknown>>(
    db,
    `SELECT * FROM cash_operations WHERE type='CASH_OUTCOME' AND local_day>=? AND local_day<=? ${storeClause({ stores: ctx.stores } as Ctx, 'store_uuid').sql}
      ORDER BY occurred_at DESC LIMIT 5`,
    ctx.range.fromDay, ctx.range.toDay, ...storeClause({ stores: ctx.stores } as Ctx, 'store_uuid').args,
  ).map(mapOpRow)
  const lastOps = safeAll<Record<string, unknown>>(
    db,
    `SELECT * FROM cash_operations WHERE local_day>=? AND local_day<=? ${storeClause({ stores: ctx.stores } as Ctx, 'store_uuid').sql}
      ORDER BY occurred_at DESC LIMIT 10`,
    ctx.range.fromDay, ctx.range.toDay, ...storeClause({ stores: ctx.stores } as Ctx, 'store_uuid').args,
  ).map(mapOpRow)
  const toInfo = (r: ReturnType<typeof cashShifts>['rows'][number]) => ({
    storeUuid: r.storeUuid, storeName: r.storeName, sessionId: r.sessionId, sessionNumber: r.sessionNumber,
    deviceUuid: r.deviceUuid, openedAt: r.openedAt, openedByName: r.openedByName, openedByCode: r.openedByCode,
    closedAt: r.closedAt, closedByName: r.closedByName, status: r.status,
    durationMin: r.openedAt ? Math.max(0, Math.round((ctx.now - r.openedAt) / 60_000)) : null,
    revenueKop: r.revenueKop, cashCloseKop: r.cashCloseKop, openingFloatKop: r.openingFloatKop,
    expectedCashKop: r.expectedCashKop, discrepancyKop: r.discrepancyKop,
  })
  const openShifts = cashShifts(db, ctx).rows
    .filter((r) => r.status === 'OPEN' || (r.openedAt != null && r.closedAt == null))
    .map(toInfo)
  return { shift: openShifts[0] ?? null, openShifts, ...summary, payouts, lastOps, alerts: cashAlerts(db, ctx) }
}

export function cashOps(
  db: Database.Database,
  ctx: CashRangeCtx,
  q: { type?: string; employeeUuid?: string; sessionId?: string; limit?: number; cursor?: string; storeUuid?: string; categoryId?: number; receiver?: string; export?: boolean } = {},
) {
  const sc = storeClause({ stores: ctx.stores } as Ctx, 'c.store_uuid')
  const where: string[] = ['c.local_day>=?', 'c.local_day<=?']
  if (sc.sql) where.push(sc.sql.replace(/^\s*AND\s+/i, ''))
  const args: unknown[] = [ctx.range.fromDay, ctx.range.toDay, ...sc.args]
  if (q.type) { where.push('c.type=?'); args.push(q.type) }
  if (q.employeeUuid) { where.push('c.employee_uuid=?'); args.push(q.employeeUuid) }
  if (q.sessionId) { where.push('c.session_id=?'); args.push(q.sessionId) }
  if (q.storeUuid) { where.push('c.store_uuid=?'); args.push(q.storeUuid) }
  if (q.categoryId != null) { where.push('COALESCE(m.category_id, c.category_id)=?'); args.push(q.categoryId) }
  if (q.receiver?.trim()) { where.push("LOWER(COALESCE(m.receiver, c.receiver, '')) LIKE ?"); args.push(`%${q.receiver.trim().toLowerCase()}%`) }
  if (q.cursor) {
    const parts = q.cursor.split('|')
    const [t, docId, st] = parts.length >= 3 ? [parts[0], parts[2], parts[1]] : [parts[0], parts[1], '']
    if (t && docId && Number.isFinite(Number(t))) {
      where.push('(c.occurred_at < ? OR (c.occurred_at = ? AND (c.doc_id < ? OR (c.doc_id = ? AND c.store_uuid < ?))))')
      args.push(Number(t), Number(t), docId, docId, st)
    }
  }
  const maxLimit = q.export ? 5000 : 200
  const limit = Math.min(maxLimit, Math.max(1, q.limit ?? 50))
  const sql = `SELECT c.*, m.receiver AS manual_receiver, m.category_id AS manual_category_id,
                      m.category_name AS manual_category_name, m.comment AS manual_comment
                 FROM cash_operations c
                 LEFT JOIN cash_manual_notes m ON m.id=(
                   SELECT id FROM cash_manual_notes WHERE store_uuid=c.store_uuid AND doc_id=c.doc_id ORDER BY id DESC LIMIT 1
                 )
                WHERE ${where.join(' AND ')} ORDER BY c.occurred_at DESC, c.doc_id DESC, c.store_uuid DESC LIMIT ?`
  const rows = safeAll<Record<string, unknown>>(db, sql, ...args, limit + 1)
  const more = rows.length > limit
  const page = rows.slice(0, limit).map((r) => ({
    ...mapOpRow({
      ...r,
      receiver: r.manual_receiver ?? r.receiver,
      category_id: r.manual_category_id ?? r.category_id,
      category_name: r.manual_category_name ?? r.category_name,
      note: r.manual_comment ?? r.note,
    }),
  }))
  if (page.length) {
    const keys = page.map((r) => `${r.storeUuid}|${r.docId}`)
    const pr = safeAll<Record<string, unknown>>(
      db,
      `SELECT store_uuid, doc_id, line_no, method, system_code, system_name, amount_kop
         FROM cash_payments WHERE (store_uuid || '|' || doc_id) IN (${keys.map(() => '?').join(',')})
        ORDER BY store_uuid, doc_id, line_no`,
      ...keys,
    )
    const byKey = new Map<string, { lineNo: number; method: string; amountKop: number; systemCode: string | null; systemName: string | null }[]>()
    for (const p of pr) {
      const k = `${p.store_uuid}|${p.doc_id}`
      const list = byKey.get(k) ?? []
      list.push({ lineNo: Number(p.line_no), method: String(p.method), amountKop: Number(p.amount_kop), systemCode: p.system_code ? String(p.system_code) : null, systemName: p.system_name ? String(p.system_name) : null })
      byKey.set(k, list)
    }
    for (const r of page) (r as { payments?: unknown }).payments = byKey.get(`${r.storeUuid}|${r.docId}`) ?? []
  }
  const last = page[page.length - 1]
  return { rows: page, next: more && last ? `${last.occurredAt}|${last.storeUuid}|${last.docId}` : null }
}

export function cashPayouts(db: Database.Database, ctx: CashRangeCtx, q: { categoryId?: number; receiver?: string; limit?: number; export?: boolean } = {}) {
  const res = cashOps(db, ctx, { type: 'CASH_OUTCOME', limit: q.limit ?? 100, categoryId: q.categoryId, receiver: q.receiver, export: q.export })
  return { ...res, rows: res.rows.map((r) => ({ ...r, amountKop: Math.abs(r.totalKop) })) }
}

export function cashReturns(db: Database.Database, ctx: CashRangeCtx, q: { limit?: number } = {}) {
  const res = cashOps(db, ctx, { type: 'PAYBACK', limit: q.limit ?? 100 })
  return { ...res, rows: res.rows.map((r) => ({ ...r, amountKop: Math.abs(r.totalKop), cashKop: Math.abs(r.cashKop), cardKop: Math.abs(r.cardKop) })) }
}

export function cashAlerts(db: Database.Database, ctx: CashRangeCtx) {
  const sc = storeClause({ stores: ctx.stores } as Ctx, 'store_uuid')
  const rows: { code: string; level: 'bad' | 'warn' | 'info'; title: string; detail: string; storeUuid?: string; docId?: string; sessionId?: string; tab: string }[] = []
  const openShifts = safeAll<ShiftRow>(db, `SELECT * FROM cash_shifts WHERE status='OPEN' ${sc.sql}`, ...sc.args)
  for (const s of openShifts) {
    const dur = s.opened_at ? Math.round((ctx.now - s.opened_at) / 3_600_000) : null
    if (dur != null && dur >= 12) rows.push({ code: 'open_shift_too_long', level: dur >= 24 ? 'bad' : 'warn', title: 'Смена открыта слишком долго', detail: `${storeName(db, s.store_uuid)}: смена ${s.session_number ?? '—'} открыта ${dur} ч.`, storeUuid: s.store_uuid, sessionId: s.session_id, tab: 'cash' })
  }
  const noClose = safeAll<ShiftRow>(db, `SELECT * FROM cash_shifts WHERE status='UNKNOWN' ${sc.sql} LIMIT 20`, ...sc.args)
  for (const s of noClose) {
    rows.push({ code: 'shift_without_close', level: 'warn', title: 'Нет закрытия смены', detail: `${storeName(db, s.store_uuid)}: смена ${s.session_number ?? s.session_id.slice(0, 8)} без OPEN/CLOSE.`, storeUuid: s.store_uuid, sessionId: s.session_id, tab: 'cash' })
  }
  const noReceiver = safeAll<Record<string, unknown>>(
    db,
    `SELECT c.* FROM cash_operations c
       LEFT JOIN cash_manual_notes m ON m.id=(SELECT id FROM cash_manual_notes WHERE store_uuid=c.store_uuid AND doc_id=c.doc_id ORDER BY id DESC LIMIT 1)
      WHERE c.type='CASH_OUTCOME' AND c.local_day>=? AND c.local_day<=?
        AND (COALESCE(m.receiver, c.receiver) IS NULL OR TRIM(COALESCE(m.receiver, c.receiver))='') ${storeClause({ stores: ctx.stores } as Ctx, 'c.store_uuid').sql} LIMIT 10`,
    ctx.range.fromDay, ctx.range.toDay, ...storeClause({ stores: ctx.stores } as Ctx, 'c.store_uuid').args,
  )
  for (const r of noReceiver) {
    rows.push({ code: 'payout_no_receiver', level: 'warn', title: 'Выплата без получателя', detail: `Документ ${String(r.doc_id).slice(0, 8)}: сумма ${Math.abs(Number(r.total_kop) || 0) / 100} ₽, получатель не указан.`, storeUuid: String(r.store_uuid), docId: String(r.doc_id), tab: 'cash' })
  }
  const noCat = safeAll<Record<string, unknown>>(
    db,
    `SELECT c.* FROM cash_operations c
       LEFT JOIN cash_manual_notes m ON m.id=(SELECT id FROM cash_manual_notes WHERE store_uuid=c.store_uuid AND doc_id=c.doc_id ORDER BY id DESC LIMIT 1)
      WHERE c.type='CASH_OUTCOME' AND c.local_day>=? AND c.local_day<=?
        AND (COALESCE(m.category_id, c.category_id) IS NULL AND COALESCE(NULLIF(TRIM(m.category_name), ''), NULLIF(TRIM(c.category_name), '')) IS NULL) ${storeClause({ stores: ctx.stores } as Ctx, 'c.store_uuid').sql} LIMIT 10`,
    ctx.range.fromDay, ctx.range.toDay, ...storeClause({ stores: ctx.stores } as Ctx, 'c.store_uuid').args,
  )
  for (const r of noCat) {
    rows.push({ code: 'payout_no_category', level: 'warn', title: 'Выплата без категории', detail: `Документ ${String(r.doc_id).slice(0, 8)}: категория не указана.`, storeUuid: String(r.store_uuid), docId: String(r.doc_id), tab: 'cash' })
  }
  const totals = cashTotals(db, ctx)
  if (totals.unknownSharePct >= 5) {
    rows.push({ code: 'unknown_payment_method', level: 'warn', title: 'Нет разбивки по способу оплаты', detail: `${totals.unknownSharePct}% продаж/возвратов без распознанного способа оплаты - проверьте PAYMENT-транзакции.`, tab: 'cash' })
  }
  // Сверка CLOSE_SESSION.revenue с sales_receipts по session_id.
  const mismatches = safeAll<{ store_uuid: string; session_id: string; revenue_kop: number; sales: number }>(
    db,
    `SELECT cs.store_uuid, cs.session_id, cs.revenue_kop,
            COALESCE((SELECT SUM(sr.net_kop) FROM sales_receipts sr WHERE sr.store_uuid=cs.store_uuid AND sr.session_id=cs.session_id),0) AS sales
       FROM cash_shifts cs WHERE cs.revenue_kop IS NOT NULL AND cs.closed_at>=? AND cs.closed_at<? ${storeClause({ stores: ctx.stores } as Ctx, 'cs.store_uuid').sql}
        AND ABS(cs.revenue_kop - COALESCE((SELECT SUM(sr.net_kop) FROM sales_receipts sr WHERE sr.store_uuid=cs.store_uuid AND sr.session_id=cs.session_id),0)) > 1 LIMIT 10`,
    ctx.range.fromMs, ctx.range.toMs, ...storeClause({ stores: ctx.stores } as Ctx, 'cs.store_uuid').args,
  )
  for (const m of mismatches) {
    rows.push({ code: 'revenue_mismatch', level: 'bad', title: 'Выручка смены не совпадает с чеками', detail: `${storeName(db, m.store_uuid)}: смена ${m.session_id.slice(0, 8)}: CLOSE_SESSION ${m.revenue_kop / 100} ₽, sales_receipts ${m.sales / 100} ₽.`, storeUuid: m.store_uuid, sessionId: m.session_id, tab: 'cash' })
  }
  const shiftRows = cashShifts(db, ctx).rows
  for (const sh of shiftRows) {
    if (sh.discrepancyKop != null && Math.abs(sh.discrepancyKop) >= 10000) {
      rows.push({
        code: 'cash_discrepancy', level: Math.abs(sh.discrepancyKop) >= 50000 ? 'bad' : 'warn',
        title: 'Расхождение по кассе', detail: `${sh.storeName}: смена ${sh.sessionNumber ?? sh.sessionId.slice(0, 8)}: расхождение ${sh.discrepancyKop / 100} ₽.`,
        storeUuid: sh.storeUuid, sessionId: sh.sessionId, tab: 'cash',
      })
    }
    if (sh.openingFloatKop == null && sh.status === 'CLOSED') {
      rows.push({
        code: 'cash_without_opening_float', level: 'info', title: 'Остаток на начало смены не передан',
        detail: `${sh.storeName}: смена ${sh.sessionNumber ?? sh.sessionId.slice(0, 8)} — расхождение не рассчитывается без остатка на начало.`,
        storeUuid: sh.storeUuid, sessionId: sh.sessionId, tab: 'cash',
      })
    }
  }
  const sellTotal = Number(totals.sales.totalKop) || 0
  const refundTotal = Number(totals.refunds.totalKop) || 0
  if (sellTotal > 0 && (refundTotal / sellTotal) * 100 >= 5) {
    const pct = Math.round((refundTotal / sellTotal) * 1000) / 10
    rows.push({ code: 'returns_high', level: pct >= 10 ? 'bad' : 'warn', title: 'Высокая доля возвратов', detail: `Возвраты ${pct}% от продаж за период.`, tab: 'cash' })
  }
  return rows
}

export function addCashNote(
  db: Database.Database,
  input: { storeUuid: string; docId: string; receiver?: string | null; categoryId?: number | null; categoryName?: string | null; comment?: string | null; author: string },
) {
  const exists = db.prepare(`SELECT 1 FROM cash_operations WHERE store_uuid=? AND doc_id=?`).get(input.storeUuid, input.docId)
  if (!exists) return null
  const r = db.prepare(
    `INSERT INTO cash_manual_notes(store_uuid,doc_id,receiver,category_id,category_name,comment,author,created_at) VALUES(?,?,?,?,?,?,?,?)`,
  ).run(
    input.storeUuid, input.docId,
    input.receiver?.trim() || null, input.categoryId ?? null, input.categoryName?.trim() || null,
    input.comment?.trim() || null, input.author, Date.now(),
  )
  return { id: Number(r.lastInsertRowid), ...input }
}

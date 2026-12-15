/**
 * «Смена»: текущая смена, команда, перерывы, журнал операций.
 * Фискальные документы не создаются здесь: всё это только отчётность/состояние.
 */
import type Database from 'better-sqlite3'
import { bad } from '../../lib/errors'
import { buildTimesheet } from './timesheet'
import { dayKey, localTimeParts, timeZoneForStore } from './service'

type ShiftRow = {
  store_uuid: string
  session_id: string
  session_number: string | null
  device_uuid: string | null
  opened_at: number | null
  opened_by_name: string | null
  closed_at: number | null
  closed_by_name: string | null
  opening_float_kop: number | null
  status: string
}

type Staff = { id: number; name: string; role: string }

function toMs(v: number | null | undefined): number | null {
  if (v == null) return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  return n < 1e12 ? n * 1000 : n
}

function hm(ms: number, tz?: string): string {
  try {
    const p = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ms))
    const h = p.find((x) => x.type === 'hour')?.value ?? '00'
    const m = p.find((x) => x.type === 'minute')?.value ?? '00'
    return `${h}:${m}`
  } catch {
    const d = new Date(ms)
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
}

function localHour(ms: number, tz?: string): number {
  return Number(hm(ms, tz).slice(0, 2))
}

function openShiftFor(db: Database.Database, storeUuid: string, sessionNumber?: string | null): ShiftRow | undefined {
  const all = db.prepare(`
    SELECT store_uuid, session_id, session_number, device_uuid, opened_at, opened_by_name,
           closed_at, closed_by_name, opening_float_kop, status
    FROM cash_shifts
    WHERE store_uuid=? AND closed_at IS NULL
    ORDER BY (session_number=?) DESC, COALESCE(opened_at, updated_at) DESC
    LIMIT 10
  `).all(storeUuid, sessionNumber ?? '') as ShiftRow[]
  if (sessionNumber) {
    return all.find((s) => String(s.session_number ?? '') === String(sessionNumber))
  }
  return all[0]
}

export function getShiftSummary(db: Database.Database, opts: {
  storeUuid: string | null
  sessionNumber?: string | null
  staff?: Staff | null
}) {
  const storeUuid = opts.storeUuid
  const now = Date.now()
  if (!storeUuid) {
    return {
      ok: true, source: 'none', sessionFound: false, shift: null,
      receipts: 0, revenueRub: 0, avgReceiptRub: 0, hourly: [], top: [],
      sessionId: null, openedAt: null, status: 'unknown',
    }
  }
  const shift = openShiftFor(db, storeUuid, opts.sessionNumber)
  if (!shift) {
    return {
      ok: true,
      source: 'none',
      sessionFound: false,
      status: 'closed',
      sessionId: null,
      openedAt: null,
      shift: null,
      receipts: 0,
      receiptsCount: 0,
      revenueRub: 0,
      revenueKopecks: 0,
      avgReceiptRub: 0,
      avgCheckKopecks: 0,
      cashKopecks: 0,
      cardKopecks: 0,
      cashBalanceKopecks: null,
      hourly: [],
      top: [],
      employeeName: opts.staff?.name ?? null,
      role: opts.staff?.role ?? null,
      generatedAt: Math.floor(now / 1000),
    }
  }
  const tz = timeZoneForStore(storeUuid)
  const sessionId = shift.session_id
  // Продажи текущей смены: sales_receipts.session_id, иначе cash_operations по session_id.
  const rec = db.prepare(`
    SELECT COUNT(DISTINCT doc_id) AS receipts, COALESCE(SUM(net_kop), 0) AS revenue
    FROM sales_receipts
    WHERE store_uuid=? AND session_id=? AND type IN ('SELL','PAYBACK')
  `).get(storeUuid, sessionId) as { receipts: number; revenue: number } | undefined
  let receipts = Number(rec?.receipts ?? 0)
  let revenueKopecks = Number(rec?.revenue ?? 0)
  if (!receipts) {
    const alt = db.prepare(`
      SELECT COUNT(DISTINCT doc_id) AS receipts, COALESCE(SUM(total_kop), 0) AS revenue
      FROM cash_operations
      WHERE store_uuid=? AND session_id=? AND type IN ('SELL','PAYBACK')
    `).get(storeUuid, sessionId) as { receipts: number; revenue: number } | undefined
    receipts = Number(alt?.receipts ?? 0)
    revenueKopecks = Number(alt?.revenue ?? 0)
  }
  const payments = db.prepare(`
    SELECT cp.method AS method, COALESCE(SUM(cp.amount_kop), 0) AS sum
    FROM cash_payments cp
    JOIN cash_operations co ON co.store_uuid=cp.store_uuid AND co.doc_id=cp.doc_id
    WHERE co.store_uuid=? AND co.session_id=? AND co.type IN ('SELL','PAYBACK')
    GROUP BY cp.method
  `).all(storeUuid, sessionId) as { method: string; sum: number }[]
  let cashKopecks = 0
  let cardKopecks = 0
  if (payments.length) {
    for (const p of payments) {
      if (p.method === 'cash') cashKopecks += Number(p.sum || 0)
      else if (p.method === 'card' || p.method === 'sbp' || p.method === 'other') cardKopecks += Number(p.sum || 0)
    }
  } else {
    const ops = db.prepare(`
      SELECT COALESCE(SUM(cash_kop),0) AS cash, COALESCE(SUM(card_kop),0) AS card,
             COALESCE(SUM(other_kop),0) AS other
      FROM cash_operations WHERE store_uuid=? AND session_id=? AND type IN ('SELL','PAYBACK')
    `).get(storeUuid, sessionId) as { cash: number; card: number; other: number } | undefined
    cashKopecks = Number(ops?.cash ?? 0)
    cardKopecks = Number(ops?.card ?? 0) + Number(ops?.other ?? 0)
  }
  const cashOps = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN type='CASH_INCOME' THEN total_kop ELSE 0 END), 0) AS inc,
      COALESCE(SUM(CASE WHEN type='CASH_OUTCOME' THEN total_kop ELSE 0 END), 0) AS out
    FROM cash_operations WHERE store_uuid=? AND session_id=?
  `).get(storeUuid, sessionId) as { inc: number; out: number } | undefined
  const cashInKopecks = Number(cashOps?.inc ?? 0)
  const cashOutKopecks = Number(cashOps?.out ?? 0)
  const openingFloat = shift.opening_float_kop == null ? null : Number(shift.opening_float_kop)
  const cashBalanceKopecks = openingFloat == null ? null : openingFloat + cashKopecks + cashInKopecks - cashOutKopecks

  const hourlyRows = db.prepare(`
    SELECT local_hour AS hour, COALESCE(SUM(net_kop),0) AS revenue
    FROM sales_receipts WHERE store_uuid=? AND session_id=? AND type IN ('SELL','PAYBACK')
    GROUP BY local_hour ORDER BY local_hour
  `).all(storeUuid, sessionId) as { hour: number; revenue: number }[]
  const hourly = hourlyRows.length
    ? hourlyRows.map((h) => ({
      hour: Number(h.hour),
      revenueKopecks: Number(h.revenue || 0),
      revenueRub: Math.round(Number(h.revenue || 0) / 100),
    }))
    : (db.prepare(`
        SELECT local_hour AS hour, COALESCE(SUM(total_kop),0) AS revenue
        FROM cash_operations WHERE store_uuid=? AND session_id=? AND type IN ('SELL','PAYBACK')
        GROUP BY local_hour ORDER BY local_hour
      `).all(storeUuid, sessionId) as { hour: number; revenue: number }[]).map((h) => ({
        hour: Number(h.hour),
        revenueKopecks: Number(h.revenue || 0),
        revenueRub: Math.round(Number(h.revenue || 0) / 100),
      }))
  const topRows = db.prepare(`
    SELECT COALESCE(sl.name_snapshot,'(без названия)') AS name, SUM(sl.qty) AS qty
    FROM sales_lines sl
    JOIN sales_receipts sr ON sr.store_uuid=sl.store_uuid AND sr.doc_id=sl.doc_id
    WHERE sl.store_uuid=? AND sr.session_id=? AND sr.type IN ('SELL','PAYBACK')
    GROUP BY name ORDER BY qty DESC LIMIT 5
  `).all(storeUuid, sessionId) as { name: string; qty: number }[]
  const top = topRows.map((r) => ({ name: r.name, qty: Math.round(Number(r.qty || 0)) }))
  const avg = receipts > 0 ? Math.round(revenueKopecks / receipts) : 0
  const openedMs = toMs(shift.opened_at)
  return {
    ok: true,
    source: 'evotor_session',
    sessionFound: true,
    status: 'open',
    sessionId,
    sessionNumber: shift.session_number,
    openedAt: openedMs != null ? Math.floor(openedMs / 1000) : null,
    shift: {
      status: 'open',
      sessionId,
      sessionNumber: shift.session_number,
      openedAt: openedMs != null ? Math.floor(openedMs / 1000) : null,
      closedAt: null,
      deviceUuid: shift.device_uuid,
      openedByName: shift.opened_by_name,
    },
    employeeName: opts.staff?.name ?? null,
    role: opts.staff?.role ?? null,
    receiptsCount: receipts,
    revenueKopecks,
    avgCheckKopecks: avg,
    cashKopecks,
    cardKopecks,
    cashInKopecks,
    cashOutKopecks,
    cashBalanceKopecks,
    drinksSharePct: null,
    foodSharePct: null,
    hourly,
    top,
    // aliases для APK 4.9.8 и старых клиентов
    receipts,
    revenueRub: Math.round(revenueKopecks / 100),
    avgReceiptRub: Math.round(avg / 100),
    generatedAt: Math.floor(now / 1000),
    timezone: tz ?? null,
  }
}

export function getShiftTeam(db: Database.Database, opts: { storeUuid: string | null; sessionNumber?: string | null }) {
  const storeUuid = opts.storeUuid
  if (!storeUuid) return { ok: true, shiftOpen: false, sessionId: null, members: [], people: [] }
  const summary = getShiftSummary(db, opts) as ReturnType<typeof getShiftSummary> & { sessionId?: string | null; sessionFound?: boolean }
  const tz = timeZoneForStore(storeUuid)
  const today = dayKey(new Date(), tz)
  let ts: ReturnType<typeof buildTimesheet> | null = null
  try { ts = buildTimesheet(db, { storeUuid, month: today.slice(0, 7) }) } catch { ts = null }
  if (!ts) return { ok: true, shiftOpen: false, sessionId: null, members: [], people: [] }
  const empById = new Map(ts.employees.map((e) => [e.id, e]))
  const sessionId = summary.sessionId ?? null
  const members: Array<{ id: string; name: string; role: string; status: string; receiptsCount: number | null; revenueKopecks: number | null }> = []
  for (const r of ts.reconciliation.filter((x) => x.day === today && x.staffId != null)) {
    const sessionRows = sessionId
      ? r.actual.filter((a) => a.sourceRef === sessionId && a.sourceKind === 'cash_shift')
      : []
    const actualRows = sessionRows.length ? sessionRows : []
    const minutes = actualRows.reduce((s, a) => s + (a.minutes || 0), 0)
    const receipts = actualRows.reduce((s, a) => s + (a.receiptsCount ?? 0), 0)
    const revenue = actualRows.reduce((s, a) => s + (a.revenueKop ?? 0), 0)
    const planWork = r.planStatus === 'work' || r.planStatus === 'approved'
    const status = actualRows.length > 0 ? 'on_shift' : planWork ? 'planned' : 'off'
    members.push({
      id: String(r.staffId),
      name: r.employeeName,
      role: empById.get(r.staffId!)?.role ?? '',
      status,
      receiptsCount: receipts || null,
      revenueKopecks: revenue || null,
    })
  }
  const people = members.map((m) => ({
    id: m.id, name: m.name, role: m.role, status: m.status,
    receipts: m.receiptsCount, revenueRub: m.revenueKopecks != null ? Math.round(m.revenueKopecks / 100) : null,
  }))
  return { ok: true, shiftOpen: Boolean(summary.sessionFound), sessionId, members, people }
}

type BreakRow = {
  status: string
  rec_start: string | null
  rec_end: string | null
  rec_hint: string | null
  rec_generated_at: number | null
  actual_start: string | null
  actual_end: string | null
  actual_minutes: number | null
  actual_start_at: number | null
  actual_end_at: number | null
  session_number: string | null
}

function breakRow(db: Database.Database, staffId: number, day: string): BreakRow | undefined {
  return db.prepare(`
    SELECT status, rec_start, rec_end, rec_hint, rec_generated_at,
           actual_start, actual_end, actual_minutes, actual_start_at, actual_end_at, session_number
    FROM staff_breaks WHERE staff_id=? AND day=?
  `).get(staffId, day) as BreakRow | undefined
}

export function getBreakState(db: Database.Database, opts: {
  storeUuid: string | null; staff: Staff | null; now?: number
}) {
  const now = opts.now ?? Date.now()
  const tz = timeZoneForStore(opts.storeUuid)
  const parts = localTimeParts(new Date(now), tz)
  const day = parts.day
  if (!opts.staff) {
    return { ok: true, staffLinked: false, status: 'none', recommendation: null, active: null, actual: null, from: null, to: null, reason: null }
  }
  let row = breakRow(db, opts.staff.id, day)
  if (row?.status === 'active' && (row.actual_start || row.actual_start_at)) {
    return {
      ok: true, staffLinked: true, status: 'active',
      recommendation: null,
      active: { start: row.actual_start, startedAt: row.actual_start_at },
      actual: { start: row.actual_start, end: null, minutes: null },
      from: null, to: null, reason: null,
    }
  }
  // Рекомендация уже сохранена сегодня - возвращаем её.
  if (!row?.rec_start && opts.storeUuid) {
    const shift = openShiftFor(db, opts.storeUuid, null)
    if (shift) {
      const startMs = toMs(shift.opened_at)
      const workedMs = startMs != null ? now - startMs : 0
      const sales = db.prepare(`
        SELECT local_hour AS hour, COUNT(DISTINCT doc_id) AS n
        FROM cash_operations
        WHERE store_uuid=? AND session_id=? AND type IN ('SELL','PAYBACK')
        GROUP BY local_hour
      `).all(opts.storeUuid, shift.session_id) as { hour: number; n: number }[]
      if (workedMs >= 90 * 60_000 && sales.length > 0) {
        const counts = new Map<number, number>()
        for (const s of sales) counts.set(Number(s.hour), Number(s.n || 0))
        const curHour = localHour(now, tz)
        const curMinute = Number(hm(now, tz).slice(3, 5))
        let bestHour = curHour
        let bestCount = counts.get(curHour) ?? 0
        for (let h = 1; h <= 3; h++) {
          const hh = (curHour + h) % 24
          const c = counts.get(hh) ?? 0
          if (c < bestCount) { bestCount = c; bestHour = hh }
        }
        let startMin = bestHour * 60
        if (bestHour === curHour) {
          startMin = Math.ceil((curHour * 60 + curMinute + 5) / 5) * 5
        }
        // Если текущее окно уже поздно, берём следующий спокойный час.
        if (bestHour === curHour && startMin >= curHour * 60 + 55) startMin = (curHour + 1) * 60
        const from = `${String(Math.floor((startMin % 1440) / 60)).padStart(2, '0')}:${String(startMin % 60).padStart(2, '0')}`
        const endMin = startMin + 20
        const to = `${String(Math.floor((endMin % 1440) / 60)).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`
        const reason = `спокойное окно: ${bestCount} ${bestCount === 1 ? 'чек' : 'чеков'} в этот час`
        db.prepare(`
          INSERT INTO staff_breaks(staff_id, day, status, rec_start, rec_end, rec_hint, rec_generated_at, updated_at)
          VALUES(?, ?, 'recommended', ?, ?, ?, ?, ?)
          ON CONFLICT(staff_id, day) DO UPDATE SET
            status=CASE WHEN staff_breaks.status='active' THEN staff_breaks.status ELSE 'recommended' END,
            rec_start=excluded.rec_start, rec_end=excluded.rec_end, rec_hint=excluded.rec_hint,
            rec_generated_at=excluded.rec_generated_at, updated_at=excluded.updated_at
        `).run(opts.staff.id, day, from, to, reason, now, now)
        row = breakRow(db, opts.staff.id, day)
      }
    }
  }
  const rec = row?.rec_start
    ? { from: row.rec_start, to: row.rec_end, reason: row.rec_hint, start: row.rec_start, end: row.rec_end, hint: row.rec_hint }
    : null
  const active = row?.status === 'active' && (row.actual_start || row.actual_start_at)
    ? { start: row.actual_start, startedAt: row.actual_start_at } : null
  const actual = row && (row.actual_start || row.actual_start_at)
    ? { start: row.actual_start, end: row.actual_end, minutes: row.actual_minutes } : null
  return {
    ok: true, staffLinked: true, status: row?.status ?? 'none',
    recommendation: rec,
    active,
    actual,
    from: rec?.from ?? null, to: rec?.to ?? null, reason: rec?.reason ?? null,
  }
}

export function startBreak(db: Database.Database, staff: Staff, storeUuid: string | null, now = Date.now()) {
  const tz = timeZoneForStore(storeUuid)
  const parts = localTimeParts(new Date(now), tz)
  const day = parts.day
  const row = breakRow(db, staff.id, day)
  if (row?.status === 'active' && (row.actual_start || row.actual_start_at)) {
    throw bad('Перерыв уже идёт', 409)
  }
  const shift = storeUuid ? openShiftFor(db, storeUuid, null) : null
  db.prepare(`
    INSERT INTO staff_breaks(staff_id, day, status, actual_start, actual_start_at, session_number, updated_at)
    VALUES(?, ?, 'active', ?, ?, ?, ?)
    ON CONFLICT(staff_id, day) DO UPDATE SET
      status='active', actual_start=excluded.actual_start, actual_start_at=excluded.actual_start_at,
      actual_end=NULL, actual_end_at=NULL, actual_minutes=NULL,
      session_number=COALESCE(excluded.session_number, staff_breaks.session_number), updated_at=excluded.updated_at
  `).run(staff.id, day, parts.hm, now, shift?.session_number ?? null, now)
  return getBreakState(db, { storeUuid, staff, now })
}

export function endBreak(db: Database.Database, staff: Staff, storeUuid: string | null, now = Date.now()) {
  const tz = timeZoneForStore(storeUuid)
  const parts = localTimeParts(new Date(now), tz)
  const day = parts.day
  const row = breakRow(db, staff.id, day)
  if (!row || row.status !== 'active' || (!row.actual_start_at && !row.actual_start)) {
    throw bad('Перерыв не был начат', 409)
  }
  let minutes: number
  if (row.actual_start_at) minutes = Math.max(0, Math.round((now - row.actual_start_at) / 60_000))
  else {
    const [sh, sm] = (row.actual_start ?? '0:0').split(':').map(Number)
    minutes = Math.max(0, parts.minutes - ((sh || 0) * 60 + (sm || 0)))
  }
  db.prepare(`
    UPDATE staff_breaks SET status='done', actual_end=?, actual_end_at=?, actual_minutes=?, updated_at=?
    WHERE staff_id=? AND day=?
  `).run(parts.hm, now, minutes, now, staff.id, day)
  return getBreakState(db, { storeUuid, staff, now })
}

export function logShiftOp(db: Database.Database, input: {
  storeUuid: string; deviceUuid: string | null; staffId: number | null; sessionNumber: string | null;
  type: 'in' | 'out' | 'collection'; sumKopecks: number; comment: string | null; clientId: string | null; now?: number
}) {
  if (!['in', 'out', 'collection'].includes(input.type)) throw bad('invalid_operation_type', 400)
  if (!Number.isInteger(input.sumKopecks) || input.sumKopecks <= 0) throw bad('invalid_amount', 400)
  if (input.clientId) {
    const exists = db.prepare(`SELECT id FROM shift_ops_log WHERE client_id=?`).get(input.clientId) as { id: number } | undefined
    if (exists) return { ok: true, id: exists.id, duplicated: true }
  }
  const now = input.now ?? Date.now()
  const r = db.prepare(`
    INSERT INTO shift_ops_log(store_uuid, device_uuid, staff_id, session_number, type, sum_kopecks, comment, client_id, created_at)
    VALUES(?,?,?,?,?,?,?,?,?)
  `).run(input.storeUuid, input.deviceUuid, input.staffId, input.sessionNumber, input.type, input.sumKopecks, input.comment, input.clientId, now)
  return { ok: true, id: Number(r.lastInsertRowid), duplicated: false }
}

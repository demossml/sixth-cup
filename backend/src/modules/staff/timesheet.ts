/**
 * Табель: план, факт Эвотор, ручные корректировки факта, шаблоны, ставки и зарплата.
 * Сырые факты cash_shifts/cash_operations не изменяются; overrides применяются поверх.
 */
import type Database from 'better-sqlite3'
import { addDays, dayStartMs, diffDays, dowOfDay, localParts } from '../admin/analyticsV2/time'
import { getDayStartHour } from '../admin/analyticsV2/settings'
import { bad } from '../../lib/errors'
import { assertWritable, findLockingPeriod } from './timesheetLocks'
import { auditTimesheet } from './timesheetAudit'

export type TimesheetMatch =
  | 'ok' | 'expected' | 'absent' | 'late' | 'early' | 'partial'
  | 'replacement' | 'unscheduled' | 'off_but_worked' | 'open_shift'
  | 'unknown_employee' | 'no_plan' | 'off'

type Row = Record<string, unknown>

function pad(n: number, w = 2) { return String(n).padStart(w, '0') }

export function validDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const [y, m, d] = day.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export function validMonth(month: string): boolean {
  if (!/^\d{4}-\d{2}$/.test(month)) return false
  const m = Number(month.slice(5, 7))
  return m >= 1 && m <= 12
}

export function monthBounds(month: string): { start: string; end: string; days: number } {
  if (!validMonth(month)) throw bad('month must be YYYY-MM', 400)
  const y = Number(month.slice(0, 4))
  const m = Number(month.slice(5, 7))
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return { start: `${month}-01`, end: `${month}-${pad(days)}`, days }
}

export function monthDays(month: string): string[] {
  const b = monthBounds(month)
  return Array.from({ length: b.days }, (_, i) => `${month}-${pad(i + 1)}`)
}

export function parseHM(hm: string | null | undefined): number | null {
  if (!hm || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hm)) return null
  const [h, m] = hm.split(':').map(Number)
  return h * 60 + m
}

function fmtHM(ms: number | null, tz: string): string | null {
  if (ms == null) return null
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms))
    const o = Object.fromEntries(parts.map((p) => [p.type, p.value]))
    return `${o.hour}:${o.minute}`
  } catch { return null }
}

function storeTimezone(db: Database.Database, storeUuid: string): string {
  try {
    const r = db.prepare(`SELECT s.timezone AS tz FROM stores s JOIN evotor_stores e ON e.local_store_id=s.id WHERE e.store_uuid=? LIMIT 1`)
      .get(storeUuid) as { tz: string | null } | undefined
    if (r?.tz) {
      try { new Intl.DateTimeFormat('en-CA', { timeZone: r.tz }).format(new Date()); return r.tz } catch { /* */ }
    }
  } catch { /* */ }
  return 'Europe/Moscow'
}

function storeDayInfo(db: Database.Database, storeUuid: string) {
  try {
    const r = db.prepare(`SELECT s.name, s.timezone AS tz FROM stores s JOIN evotor_stores e ON e.local_store_id=s.id WHERE e.store_uuid=? LIMIT 1`)
      .get(storeUuid) as { name: string | null; tz: string | null } | undefined
    const tz = r?.tz || storeTimezone(db, storeUuid)
    return { tz, dayStartHour: getDayStartHour(db), storeName: r?.name ?? null }
  } catch {
    return { tz: storeTimezone(db, storeUuid), dayStartHour: 0, storeName: null }
  }
}

function employeeName(db: Database.Database, uuid: string | null | undefined, fallback?: string | null): string | null {
  if (!uuid && !fallback) return null
  if (uuid) {
    try {
      const r = db.prepare(`SELECT name FROM evotor_employees WHERE employee_uuid=?`).get(uuid) as { name: string | null } | undefined
      if (r?.name) return r.name
      const s = db.prepare(`SELECT name FROM staff_members WHERE evotor_employee_uuid=? LIMIT 1`).get(uuid) as { name: string | null } | undefined
      if (s?.name) return s.name
    } catch { /* */ }
  }
  return fallback || null
}

function employeeIdentity(staffId: number, evotorUuid: string | null | undefined): string {
  return evotorUuid || `staff:${staffId}`
}

export function listStoreEmployees(db: Database.Database, storeUuid: string) {
  type Emp = { id: number; name: string; role: string; position?: string | null; evotorRole?: string | null; storeUuid: string | null; evotorEmployeeUuid: string | null; stores?: string[] }
  const load = (strict: boolean) => {
    const rows = db.prepare(`
      SELECT sm.id, sm.name, sm.role, sm.position, sm.evotor_role AS evotorRole,
             sm.store_uuid AS storeUuid, sm.evotor_employee_uuid AS evotorEmployeeUuid
      FROM staff_members sm
      WHERE sm.active=1
        ${strict ? "AND (sm.store_uuid=? OR EXISTS(SELECT 1 FROM staff_store_links l WHERE l.staff_id=sm.id AND l.store_uuid=?))" : "AND (sm.store_uuid=? OR sm.store_uuid IS NULL OR sm.store_uuid='')"}
      ORDER BY sm.name, sm.id
    `).all(...(strict ? [storeUuid, storeUuid] : [storeUuid])) as Emp[]
    for (const e of rows) {
      try {
        e.stores = (db.prepare(`SELECT store_uuid FROM staff_store_links WHERE staff_id=? ORDER BY store_uuid`).all(e.id) as Array<{ store_uuid: string }>).map((x) => x.store_uuid)
      } catch { e.stores = e.storeUuid ? [e.storeUuid] : [] }
    }
    return rows
  }
  try {
    const strict = load(true)
    if (strict.length) return strict
    return load(false)
  } catch {
    return []
  }
}

function planMinutes(status: string, start: string | null, end: string | null): number {
  if (!(status === 'work' || status === 'approved')) return 0
  const a = parseHM(start), b = parseHM(end)
  return a != null && b != null && b > a ? b - a : 0
}

function approvedForDaySync(db: Database.Database, storeUuid: string, day: string): boolean {
  try { return Boolean(findLockingPeriod(db, storeUuid, day)) } catch { return false }
}

type RawActual = {
  storeUuid: string
  day: string
  employeeUuid: string | null
  employeeName: string | null
  sourceKind: string
  sourceRef: string | null
  startedAt: number | null
  endedAt: number | null
  minutes: number
  openUuid?: string | null
  closeUuid?: string | null
  openName?: string | null
  closeName?: string | null
  receiptsCount?: number | null
  revenueKop?: number | null
  secondary?: boolean
  payrollInclude?: boolean
  overrideId?: number | null
  rawEmployeeUuid?: string | null
  rawEmployeeName?: string | null
  overrideReason?: string | null
  corrected?: boolean
}

type OverrideRow = {
  id: number
  store_uuid: string
  business_day: string
  source_kind: string
  source_ref: string | null
  original_employee_uuid: string | null
  effective_employee_uuid: string | null
  effective_employee_name: string | null
  minutes_override: number | null
  started_at: number | null
  ended_at: number | null
  payroll_include: number
  reason: string
  created_by: string
  created_at: number
  updated_at: number
  status: string
}

function actualRawForRange(
  db: Database.Database,
  storeUuid: string,
  fromDay: string,
  toDay: string,
  tz: string,
  dayStartHour: number,
): RawActual[] {
  const rows: RawActual[] = []
  const fromMs = dayStartMs(fromDay, tz, dayStartHour)
  const toMs = dayStartMs(addDays(toDay, 1), tz, dayStartHour)
  let shifts: Row[] = []
  try {
    shifts = db.prepare(`SELECT * FROM cash_shifts WHERE store_uuid=? AND COALESCE(opened_at, closed_at, updated_at)>=? AND COALESCE(opened_at, closed_at, updated_at)<? ORDER BY COALESCE(opened_at, closed_at, updated_at)`).all(storeUuid, fromMs, toMs) as Row[]
  } catch { /* таблица может отсутствовать */ }
  const sessionAgg = new Map<string, { count: number; revenue: number }>()
  try {
    const agg = db.prepare(`SELECT session_id, COUNT(*) AS n, COALESCE(SUM(total_kop),0) AS revenue FROM cash_operations WHERE store_uuid=? AND session_id IS NOT NULL AND occurred_at>=? AND occurred_at<? AND type IN ('SELL','PAYBACK') GROUP BY session_id`).all(storeUuid, fromMs, toMs) as { session_id: string; n: number; revenue: number }[]
    for (const a of agg) sessionAgg.set(a.session_id, { count: Number(a.n) || 0, revenue: Number(a.revenue) || 0 })
  } catch { /* */ }
  const covered = new Set<string>()
  for (const s of shifts) {
    const at = Number(s.opened_at ?? s.closed_at ?? s.updated_at ?? 0)
    if (!at) continue
    const day = localParts(at, tz, dayStartHour).day
    if (day < fromDay || day > toDay) continue
    const sessionId = String(s.session_id ?? '')
    const openUuid = (s.opened_by_uuid as string | null) ?? null
    const closeUuid = (s.closed_by_uuid as string | null) ?? null
    const openName = employeeName(db, openUuid, s.opened_by_name as string | null)
    const closeName = employeeName(db, closeUuid, s.closed_by_name as string | null)
    const primary = closeUuid || openUuid
    const primaryName = closeUuid ? closeName : openName
    const opened = s.opened_at != null ? Number(s.opened_at) : null
    const closed = s.closed_at != null ? Number(s.closed_at) : null
    const minutes = opened != null && closed != null && closed > opened ? Math.round((closed - opened) / 60000) : 0
    const agg = sessionId ? sessionAgg.get(sessionId) : undefined
    rows.push({
      storeUuid, day, employeeUuid: primary, employeeName: primaryName,
      sourceKind: 'cash_shift', sourceRef: sessionId || null,
      startedAt: opened, endedAt: closed, minutes,
      openUuid, closeUuid, openName, closeName,
      receiptsCount: agg?.count ?? 0, revenueKop: agg?.revenue ?? 0,
      payrollInclude: true,
    })
    if (primary) covered.add(`${day}|${primary}`)
    if (openUuid && closeUuid && openUuid !== closeUuid) {
      rows.push({
        storeUuid, day, employeeUuid: openUuid, employeeName: openName,
        sourceKind: 'cash_shift', sourceRef: sessionId || null,
        startedAt: opened, endedAt: closed, minutes: 0,
        openUuid, closeUuid, openName, closeName,
        receiptsCount: 0, revenueKop: 0, secondary: true, payrollInclude: true,
      })
      covered.add(`${day}|${openUuid}`)
    }
  }
  // Fallback: если по дню/сотруднику нет cash_shifts, но есть продажи с employee_uuid.
  try {
    const sales = db.prepare(`
      SELECT local_day AS day, employee_uuid AS employeeUuid, COUNT(*) AS n,
             COALESCE(SUM(total_kop),0) AS revenue, MIN(occurred_at) AS firstAt, MAX(occurred_at) AS lastAt,
             MAX(employee_name_snapshot) AS name
      FROM cash_operations
      WHERE store_uuid=? AND type IN ('SELL','PAYBACK') AND occurred_at>=? AND occurred_at<?
      GROUP BY local_day, employee_uuid
    `).all(storeUuid, fromMs, toMs) as Row[]
    for (const x of sales) {
      const day = String(x.day || '')
      if (day < fromDay || day > toDay) continue
      const uuid = (x.employeeUuid as string | null) ?? null
      if (uuid && covered.has(`${day}|${uuid}`)) continue
      rows.push({
        storeUuid, day, employeeUuid: uuid,
        employeeName: employeeName(db, uuid, (x.name as string | null) ?? null),
        sourceKind: 'sales_docs', sourceRef: null,
        startedAt: x.firstAt != null ? Number(x.firstAt) : null,
        endedAt: x.lastAt != null ? Number(x.lastAt) : null,
        minutes: 0, receiptsCount: Number(x.n) || 0, revenueKop: Number(x.revenue) || 0,
        payrollInclude: true,
      })
    }
  } catch { /* */ }
  return rows
}

function applyOverrides(
  db: Database.Database,
  storeUuid: string,
  raw: RawActual[],
  fromDay: string,
  toDay: string,
): RawActual[] {
  let overrides: OverrideRow[] = []
  try {
    overrides = db.prepare(`SELECT * FROM timesheet_actual_overrides WHERE store_uuid=? AND business_day>=? AND business_day<=? AND status='active' ORDER BY id`).all(storeUuid, fromDay, toDay) as OverrideRow[]
  } catch { return raw }
  const bySession = new Map<string, OverrideRow>()
  const bySalesDay = new Map<string, OverrideRow>()
  const manual: OverrideRow[] = []
  for (const o of overrides) {
    if (o.source_kind === 'cash_shift' && o.source_ref) bySession.set(o.source_ref, o)
    else if (o.source_kind === 'sales_docs' && o.source_ref) bySession.set(`sales:${o.source_ref}`, o)
    else if (o.source_kind === 'sales_docs' && !o.source_ref) bySalesDay.set(o.business_day, o)
    else if (o.source_kind === 'manual' || o.source_kind === 'hours') manual.push(o)
  }
  const out: RawActual[] = []
  const handledSession = new Set<string>()
  const handledSalesDay = new Set<string>()
  for (const r of raw) {
    if (r.sourceKind === 'cash_shift' && r.sourceRef && bySession.has(r.sourceRef)) {
      if (handledSession.has(r.sourceRef)) continue
      handledSession.add(r.sourceRef)
      const o = bySession.get(r.sourceRef)!
      const sessionRows = raw.filter((x) => x.sourceKind === 'cash_shift' && x.sourceRef === r.sourceRef && !x.secondary)
      const base = sessionRows[0] ?? r
      const uuid = o.effective_employee_uuid || base.employeeUuid
      const minutes = o.minutes_override != null ? Math.max(0, Number(o.minutes_override) || 0)
        : Math.max(...sessionRows.map((x) => x.secondary ? 0 : x.minutes), 0)
      out.push({
        ...base, employeeUuid: uuid,
        employeeName: employeeName(db, uuid, o.effective_employee_name ?? base.employeeName),
        sourceKind: 'cash_shift', startedAt: o.started_at ?? base.startedAt, endedAt: o.ended_at ?? base.endedAt,
        minutes, payrollInclude: o.payroll_include !== 0, overrideId: o.id,
        rawEmployeeUuid: base.employeeUuid, rawEmployeeName: base.employeeName,
        overrideReason: o.reason, corrected: true,
      })
      continue
    }
    if (r.sourceKind === 'sales_docs' && bySalesDay.has(r.day)) {
      if (handledSalesDay.has(r.day)) continue
      handledSalesDay.add(r.day)
      const o = bySalesDay.get(r.day)!
      const dayRows = raw.filter((x) => x.sourceKind === 'sales_docs' && x.day === r.day)
      const uuid = o.effective_employee_uuid || r.employeeUuid
      const minutes = o.minutes_override != null ? Math.max(0, Number(o.minutes_override) || 0) : 0
      out.push({
        ...r, employeeUuid: uuid,
        employeeName: employeeName(db, uuid, o.effective_employee_name ?? r.employeeName),
        sourceKind: 'sales_docs', startedAt: o.started_at ?? r.startedAt, endedAt: o.ended_at ?? r.endedAt,
        minutes, receiptsCount: dayRows.reduce((s, x) => s + (x.receiptsCount ?? 0), 0),
        revenueKop: dayRows.reduce((s, x) => s + (x.revenueKop ?? 0), 0),
        payrollInclude: o.payroll_include !== 0, overrideId: o.id,
        rawEmployeeUuid: r.employeeUuid, rawEmployeeName: r.employeeName,
        overrideReason: o.reason, corrected: true,
      })
      continue
    }
    out.push({ ...r, payrollInclude: r.payrollInclude !== false, corrected: false })
  }
  for (const o of manual) {
    if (handledSession.has(`manual:${o.id}`)) continue
    const started = o.started_at ?? null
    const ended = o.ended_at ?? null
    const minutes = o.minutes_override != null
      ? Math.max(0, Number(o.minutes_override) || 0)
      : started != null && ended != null && ended > started ? Math.round((ended - started) / 60000) : 0
    out.push({
      storeUuid, day: o.business_day, employeeUuid: o.effective_employee_uuid,
      employeeName: employeeName(db, o.effective_employee_uuid, o.effective_employee_name),
      sourceKind: 'manual', sourceRef: null, startedAt: started, endedAt: ended, minutes,
      payrollInclude: o.payroll_include !== 0, overrideId: o.id,
      rawEmployeeUuid: o.original_employee_uuid, rawEmployeeName: null,
      overrideReason: o.reason, corrected: true,
    })
  }
  return out
}

export function buildTimesheet(
  db: Database.Database,
  input: { storeUuid: string; month: string; staffId?: number | null; now?: number },
) {
  const { storeUuid, month } = input
  const b = monthBounds(month)
  const { tz, dayStartHour, storeName } = storeDayInfo(db, storeUuid)
  const now = input.now ?? Date.now()
  const employeesRaw = listStoreEmployees(db, storeUuid)
  let employees = employeesRaw
  if (input.staffId) employees = employees.filter((e) => e.id === input.staffId)
  const employeesById = new Map(employees.map((e) => [e.id, e]))
  const employeesByUuid = new Map<string, typeof employees[number]>()
  for (const e of employees) employeesByUuid.set(employeeIdentity(e.id, e.evotorEmployeeUuid), e)
  const rawActual = actualRawForRange(db, storeUuid, b.start, b.end, tz, dayStartHour)
  const effectiveAll = applyOverrides(db, storeUuid, rawActual, b.start, b.end)
  const rawFiltered = input.staffId
    ? rawActual.filter((r) => { const e = r.employeeUuid ? employeesByUuid.get(r.employeeUuid) : null; return e?.id === input.staffId || (!r.employeeUuid && false) })
    : rawActual
  const effective = input.staffId
    ? effectiveAll.filter((r) => { const e = r.employeeUuid ? employeesByUuid.get(r.employeeUuid) : null; return e?.id === input.staffId })
    : effectiveAll
  let plannedRows: Row[] = []
  try {
    plannedRows = db.prepare(`
      SELECT sd.id, sd.staff_id AS staffId, sd.day, sd.status, sd.start_hm AS start, sd.end_hm AS end,
             sd.label, sd.source, sd.updated_at AS updatedAt, sd.version,
             sm.name, sm.role, sm.evotor_employee_uuid AS evotorEmployeeUuid
      FROM staff_schedule_days sd
      JOIN staff_members sm ON sm.id=sd.staff_id
      WHERE sd.day>=? AND sd.day<=?
        AND (sd.store_uuid=? OR sm.store_uuid=? OR EXISTS(SELECT 1 FROM staff_store_links l WHERE l.staff_id=sm.id AND l.store_uuid=?) OR (sd.store_uuid IS NULL AND (sm.store_uuid IS NULL OR sm.store_uuid='')))
        ${input.staffId ? 'AND sd.staff_id=?' : ''}
      ORDER BY sd.day, sm.name, sd.id
    `).all(...(input.staffId ? [b.start, b.end, storeUuid, storeUuid, storeUuid, input.staffId] : [b.start, b.end, storeUuid, storeUuid, storeUuid])) as Row[]
  } catch { /* таблицы может не быть */ }
  const planned = plannedRows.map((r) => ({
    staffId: Number(r.staffId), evotorEmployeeUuid: (r.evotorEmployeeUuid as string | null) ?? null,
    employeeName: String(r.name ?? ''), day: String(r.day), status: String(r.status ?? 'work'),
    start: (r.start as string | null) ?? null, end: (r.end as string | null) ?? null,
    label: (r.label as string | null) ?? null, source: (r.source as string | null) ?? 'admin',
    version: Number(r.version) || 1, updatedAt: r.updatedAt != null ? Number(r.updatedAt) : null,
  }))
  type PlanCell = typeof planned[number]
  const planMap = new Map<string, PlanCell>()
  for (const p of planned) planMap.set(`${p.staffId}|${p.day}`, p)
  const effByKey = new Map<string, RawActual[]>()
  for (const a of effective) {
    const e = a.employeeUuid ? employeesByUuid.get(a.employeeUuid) : undefined
    if (!e) continue
    const key = `${e.id}|${a.day}`
    const arr = effByKey.get(key) ?? []
    arr.push(a)
    effByKey.set(key, arr)
  }
  const rawByKey = new Map<string, RawActual[]>()
  for (const a of rawFiltered) {
    const e = a.employeeUuid ? employeesByUuid.get(a.employeeUuid) : undefined
    if (!e) continue
    const key = `${e.id}|${a.day}`
    const arr = rawByKey.get(key) ?? []
    arr.push(a)
    rawByKey.set(key, arr)
  }
  const today = localParts(now, tz, dayStartHour).day
  const nowHM = (() => {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(now))
      const [h, m] = parts.split(':').map(Number)
      return h * 60 + m
    } catch { return 0 }
  })()
  const reconciliation: Array<{
    staffId: number | null; evotorEmployeeUuid: string | null; employeeName: string; day: string;
    planStatus: string | null; match: TimesheetMatch; plannedMinutes: number; rawMinutes: number;
    actualMinutes: number; overrideMinutes: number; payrollInclude: boolean;
    plannedStart?: string | null; plannedEnd?: string | null; actual: RawActual[];
    rawActual: RawActual[]; overrides: number[]; warnings: string[];
  }> = []
  const daysForEmp = new Map<string, Set<string>>()
  for (const p of planned) {
    const set = daysForEmp.get(String(p.staffId)) ?? new Set<string>()
    set.add(p.day); daysForEmp.set(String(p.staffId), set)
  }
  const actualStaffByDay = new Map<string, Set<number>>()
  const plannedWorkByDay = new Map<string, Set<number>>()
  for (const p of planned) {
    if (p.status === 'work' || p.status === 'approved') {
      const set = plannedWorkByDay.get(p.day) ?? new Set<number>()
      set.add(p.staffId); plannedWorkByDay.set(p.day, set)
    }
  }
  for (const a of effective) {
    const e = a.employeeUuid ? employeesByUuid.get(a.employeeUuid) : undefined
    if (!e) continue
    const set = actualStaffByDay.get(a.day) ?? new Set<number>()
    set.add(e.id); actualStaffByDay.set(a.day, set)
  }
  for (const e of employees) {
    for (const d of monthDays(month)) {
      if (effByKey.has(`${e.id}|${d}`) || rawByKey.has(`${e.id}|${d}`)) {
        const set = daysForEmp.get(String(e.id)) ?? new Set<string>()
        set.add(d); daysForEmp.set(String(e.id), set)
      }
    }
  }
  for (const e of employees) {
    const daysSorted = [...(daysForEmp.get(String(e.id)) ?? new Set<string>())].sort()
    for (const day of daysSorted) {
      const plan = planMap.get(`${e.id}|${day}`) ?? null
      const eff = effByKey.get(`${e.id}|${day}`) ?? []
      const rawRows = rawByKey.get(`${e.id}|${day}`) ?? []
      const actualMinutes = eff.reduce((s, r) => s + (r.minutes || 0), 0)
      const rawMinutes = rawRows.reduce((s, r) => s + (r.minutes || 0), 0)
      const overrideMinutes = actualMinutes - rawMinutes
      const payrollInclude = eff.some((r) => r.payrollInclude !== false)
      const planStatus = plan?.status ?? null
      const plannedMin = plan ? planMinutes(plan.status, plan.start, plan.end) : 0
      const planWork = planStatus === 'work' || planStatus === 'approved'
      const planOff = planStatus === 'off' || planStatus === 'vacation' || planStatus === 'sick'
      let match: TimesheetMatch = 'no_plan'
      const warnings: string[] = []
      if (planWork) {
        if (!eff.length) {
          const endMin = parseHM(plan?.end)
          const isFuture = day > today || (day === today && endMin != null && nowHM <= endMin)
          const dayPlanned = plannedWorkByDay.get(day) ?? new Set<number>()
          const hasOtherActual = [...(actualStaffByDay.get(day) ?? new Set<number>())].some((id) => !dayPlanned.has(id))
          match = isFuture ? 'expected' : hasOtherActual ? 'replacement' : 'absent'
        } else {
          const effCorrected = eff.some((r) => r.corrected)
          if (effCorrected) match = 'ok'
          else if (plan?.start && plan?.end) {
            const pStart = parseHM(plan.start)!
            const pEnd = parseHM(plan.end)!
            const firstStart = Math.min(...eff.filter((r) => r.startedAt != null).map((r) => {
              const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(r.startedAt!))
              const o = Object.fromEntries(parts.map((p) => [p.type, p.value]))
              return Number(o.hour) * 60 + Number(o.minute)
            }))
            const lastEnd = Math.max(...eff.filter((r) => r.endedAt != null).map((r) => {
              const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(r.endedAt!))
              const o = Object.fromEntries(parts.map((p) => [p.type, p.value]))
              return Number(o.hour) * 60 + Number(o.minute)
            }))
            const starts = eff.filter((r) => r.startedAt != null).map((r) => {
              const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(r.startedAt!))
              const o = Object.fromEntries(parts.map((p) => [p.type, p.value]))
              return Number(o.hour) * 60 + Number(o.minute)
            })
            const ends = eff.filter((r) => r.endedAt != null).map((r) => {
              const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(r.endedAt!))
              const o = Object.fromEntries(parts.map((p) => [p.type, p.value]))
              return Number(o.hour) * 60 + Number(o.minute)
            })
            if (starts.length && Math.min(...starts) > pStart + 15) match = 'late'
            else if (ends.length && Math.max(...ends) < pEnd - 15) match = 'early'
            else match = 'ok'
            void firstStart; void lastEnd
          } else match = 'ok'
          if (eff.some((r) => r.endedAt == null && r.startedAt != null)) {
            if (day === today) { match = 'open_shift'; warnings.push('Смена ещё не закрыта') }
            else { warnings.push('Смена без закрытия') }
          }
          if (eff.some((r) => r.sourceKind === 'sales_docs')) warnings.push('Факт только по чекам, без интервала смены')
        }
      } else if (planOff) {
        match = eff.length ? 'off_but_worked' : 'off'
      } else {
        match = eff.length ? 'unscheduled' : 'no_plan'
      }
      reconciliation.push({
        staffId: e.id, evotorEmployeeUuid: e.evotorEmployeeUuid, employeeName: e.name, day,
        planStatus, match, plannedMinutes: plannedMin, rawMinutes, actualMinutes, overrideMinutes,
        payrollInclude, plannedStart: plan?.start ?? null, plannedEnd: plan?.end ?? null,
        actual: eff, rawActual: rawRows, overrides: eff.map((r) => r.overrideId).filter((x): x is number => x != null),
        warnings,
      })
    }
  }
  // Факт с неизвестным/ненайденным сотрудником - отдельно, не теряем.
  for (const a of effective) {
    const e = a.employeeUuid ? employeesByUuid.get(a.employeeUuid) : undefined
    if (e) continue
    if (input.staffId) continue
    reconciliation.push({
      staffId: null, evotorEmployeeUuid: a.employeeUuid, employeeName: a.employeeName || 'Сотрудник не определён',
      day: a.day, planStatus: null, match: 'unknown_employee', plannedMinutes: 0,
      rawMinutes: a.minutes, actualMinutes: a.minutes, overrideMinutes: 0,
      payrollInclude: a.payrollInclude !== false, actual: [a],
      rawActual: rawActual.filter((r) => r.day === a.day && r.employeeUuid === a.employeeUuid && r.sourceRef === a.sourceRef),
      overrides: a.overrideId ? [a.overrideId] : [], warnings: ['Сотрудник не сопоставлен с Эвотор'],
    })
  }
  let publication: Row | undefined
  try {
    publication = db.prepare(`SELECT published_at AS publishedAt, published_by AS publishedBy, version FROM staff_schedule_publications WHERE store_uuid=? AND month=?`).get(storeUuid, month) as Row | undefined
  } catch { /* */ }
  const totalPlan = reconciliation.reduce((s, r) => s + r.plannedMinutes, 0)
  const totalActual = reconciliation.reduce((s, r) => s + (r.payrollInclude ? r.actualMinutes : 0), 0)
  const totalRaw = reconciliation.reduce((s, r) => s + r.rawMinutes, 0)
  const mismatches = reconciliation.filter((r) => ['absent', 'replacement', 'unscheduled', 'off_but_worked', 'unknown_employee'].includes(r.match))
  return {
    month, storeUuid, storeName, timezone: tz, dayStartHour,
    employees,
    days: monthDays(month),
    planned,
    rawActual: rawFiltered,
    actual: effective,
    reconciliation,
    mismatches,
    published: publication ? {
      publishedAt: publication.publishedAt != null ? Number(publication.publishedAt) : null,
      publishedBy: (publication.publishedBy as string | null) ?? null,
      version: Number(publication.version) || 1,
    } : null,
    summary: {
      plannedMinutes: totalPlan, rawActualMinutes: totalRaw, effectiveMinutes: totalActual,
      absent: reconciliation.filter((r) => r.match === 'absent').length,
      unscheduled: reconciliation.filter((r) => r.match === 'unscheduled').length,
      replacement: reconciliation.filter((r) => r.match === 'replacement').length,
      offButWorked: reconciliation.filter((r) => r.match === 'off_but_worked').length,
      corrected: reconciliation.filter((r) => r.overrides.length > 0).length,
      unknownEmployee: reconciliation.filter((r) => r.match === 'unknown_employee').length,
    },
  }
}

// ---------- Schedule editing ----------

const ALLOWED_STATUSES = new Set(['work', 'off', 'vacation', 'sick', 'draft', 'preliminary', 'approved'])

export function upsertTimesheet(
  db: Database.Database,
  input: {
    storeUuid: string
    updates: Array<{ staffId: number; day: string; status: string; start?: string | null; end?: string | null; label?: string | null }>
    updatedBy: string
  },
) {
  if (!input.storeUuid) throw bad('storeUuid required', 400)
  for (const u of input.updates) {
    if (!validDay(u.day)) throw bad(`invalid day: ${u.day}`, 400)
    if (!ALLOWED_STATUSES.has(u.status)) throw bad(`invalid status: ${u.status}`, 400)
    if (!db.prepare(`SELECT id FROM staff_members WHERE id=?`).get(u.staffId)) throw bad(`staff not found: ${u.staffId}`, 404)
    if (u.status === 'work') {
      const a = parseHM(u.start), b = parseHM(u.end)
      if (a == null || b == null) throw bad('work day requires HH:MM start and end', 400)
      if (a >= b) throw bad('start must be before end', 400)
    }
    assertWritable(db, input.storeUuid, u.day)
    if (approvedForDaySync(db, input.storeUuid, u.day)) throw bad('period_locked', 423)
  }
  const upsert = db.prepare(`
    INSERT INTO staff_schedule_days(staff_id, day, status, start_hm, end_hm, label, store_uuid, updated_by, updated_at, source, version)
    VALUES(?,?,?,?,?,?,?,?,?, 'admin', 1)
    ON CONFLICT(staff_id, day) DO UPDATE SET
      status=excluded.status,
      start_hm=excluded.start_hm,
      end_hm=excluded.end_hm,
      label=excluded.label,
      store_uuid=COALESCE(excluded.store_uuid, staff_schedule_days.store_uuid),
      updated_by=excluded.updated_by,
      updated_at=excluded.updated_at,
      source='admin',
      version=staff_schedule_days.version + 1
  `)
  const now = Date.now()
  const prevStmt = db.prepare(`SELECT status, start_hm AS start, end_hm AS end, label FROM staff_schedule_days WHERE staff_id=? AND day=?`)
  const auditTx = db.transaction(() => {
    for (const u of input.updates) {
      const isWork = u.status === 'work'
      const before = prevStmt.get(u.staffId, u.day) as Record<string, unknown> | undefined
      upsert.run(u.staffId, u.day, u.status, isWork ? u.start ?? null : null, isWork ? u.end ?? null : null, u.label ?? null, input.storeUuid, input.updatedBy, now)
      auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'schedule', entityId: `${u.staffId}|${u.day}`, action: 'schedule.update', before, after: { status: u.status, start: isWork ? u.start ?? null : null, end: isWork ? u.end ?? null : null, label: u.label ?? null }, actor: input.updatedBy, at: now })
    }
  })
  auditTx()
  return { ok: true, count: input.updates.length }
}

export function publishMonth(db: Database.Database, storeUuid: string, month: string, by: string) {
  monthBounds(month)
  const now = Date.now()
  db.prepare(`
    INSERT INTO staff_schedule_publications(store_uuid, month, published_at, published_by, version)
    VALUES(?,?,?,?,1)
    ON CONFLICT(store_uuid, month) DO UPDATE SET
      published_at=excluded.published_at, published_by=excluded.published_by, version=staff_schedule_publications.version + 1
  `).run(storeUuid, month, now, by)
  return { ok: true, storeUuid, month, publishedAt: now, publishedBy: by }
}

export function unpublishMonth(db: Database.Database, storeUuid: string, month: string) {
  db.prepare(`UPDATE staff_schedule_publications SET published_at=NULL, published_by=NULL WHERE store_uuid=? AND month=?`).run(storeUuid, month)
  return { ok: true }
}

export function copyMonth(db: Database.Database, input: { storeUuid: string; fromMonth: string; toMonth: string; by: string; overwrite?: boolean }) {
  const from = monthBounds(input.fromMonth), to = monthBounds(input.toMonth)
  const rows = db.prepare(`
    SELECT sd.staff_id AS staffId, sd.day, sd.status, sd.start_hm AS start, sd.end_hm AS end, sd.label, sm.evotor_employee_uuid AS evotorUuid
    FROM staff_schedule_days sd JOIN staff_members sm ON sm.id=sd.staff_id
    WHERE sd.day>=? AND sd.day<=? AND (sd.store_uuid=? OR sm.store_uuid=? OR EXISTS(SELECT 1 FROM staff_store_links l WHERE l.staff_id=sm.id AND l.store_uuid=?))
  `).all(from.start, from.end, input.storeUuid, input.storeUuid, input.storeUuid) as Row[]
  const updates: { staffId: number; day: string; status: string; start?: string | null; end?: string | null; label?: string | null }[] = []
  const existingStmt = db.prepare(`SELECT 1 FROM staff_schedule_days WHERE staff_id=? AND day=?`)
  let skippedLocked = 0, skippedExisting = 0
  for (const r of rows) {
    const dayNum = Number(String(r.day).slice(8, 10))
    if (dayNum > to.days) continue
    const day = `${input.toMonth}-${pad(dayNum)}`
    if (findLockingPeriod(db, input.storeUuid, day)) { skippedLocked++; continue }
    if (input.overwrite === false && existingStmt.get(Number(r.staffId), day)) { skippedExisting++; continue }
    updates.push({
      staffId: Number(r.staffId), day, status: String(r.status),
      start: (r.start as string | null) ?? null, end: (r.end as string | null) ?? null, label: (r.label as string | null) ?? null,
    })
  }
  if (updates.length) upsertTimesheet(db, { storeUuid: input.storeUuid, updates, updatedBy: input.by })
  return { ok: true, count: updates.length, skippedLocked, skippedExisting }
}

// ---------- Actual overrides ----------

export function listOverrides(db: Database.Database, storeUuid: string, fromDay?: string, toDay?: string) {
  const start = fromDay && validDay(fromDay) ? fromDay : '0000-01-01'
  const end = toDay && validDay(toDay) ? toDay : '9999-12-31'
  return db.prepare(`SELECT * FROM timesheet_actual_overrides WHERE store_uuid=? AND business_day>=? AND business_day<=? ORDER BY business_day, id DESC LIMIT 1000`).all(storeUuid, start, end) as OverrideRow[]
}

export function saveOverride(
  db: Database.Database,
  input: {
    storeUuid: string; day: string; sourceKind: string; sourceRef?: string | null;
    effectiveStaffId?: number | null; effectiveEmployeeUuid?: string | null; effectiveEmployeeName?: string | null;
    minutesOverride?: number | null; startedAt?: number | null; endedAt?: number | null;
    payrollInclude?: boolean; reason: string; createdBy: string;
  },
) {
  if (!input.storeUuid || !validDay(input.day)) throw bad('storeUuid/day required', 400)
  if (!input.reason || !input.reason.trim()) throw bad('reason required', 400)
  assertWritable(db, input.storeUuid, input.day)
  if (approvedForDaySync(db, input.storeUuid, input.day)) throw bad('period_locked', 423)
  let uuid = input.effectiveEmployeeUuid?.trim() || null
  let name = input.effectiveEmployeeName?.trim() || null
  if (input.effectiveStaffId != null) {
    const s = db.prepare(`SELECT id, name, evotor_employee_uuid AS uuid FROM staff_members WHERE id=?`).get(input.effectiveStaffId) as { id: number; name: string; uuid: string | null } | undefined
    if (!s) throw bad('staff not found', 404)
    uuid = employeeIdentity(s.id, s.uuid)
    name = s.name
  }
  if (!uuid) throw bad('effective employee required', 400)
  if (!name) name = employeeName(db, uuid, null) ?? 'Сотрудник'
  if (input.minutesOverride != null && (!Number.isFinite(Number(input.minutesOverride)) || Number(input.minutesOverride) < 0 || Number(input.minutesOverride) > 1440)) throw bad('minutesOverride must be 0..1440', 400)
  const now = Date.now()
  const sourceKind = input.sourceKind || (input.sourceRef ? 'cash_shift' : 'manual')
  const tx = db.transaction(() => {
    if (sourceKind !== 'manual' && sourceKind !== 'hours') {
      try {
        db.prepare(`UPDATE timesheet_actual_overrides SET status='reverted', updated_at=? WHERE store_uuid=? AND business_day=? AND source_kind=? AND COALESCE(source_ref,'')=COALESCE(?,'') AND status='active'`)
          .run(now, input.storeUuid, input.day, sourceKind, input.sourceRef ?? null)
      } catch { /* */ }
    }
    const r = db.prepare(`
      INSERT INTO timesheet_actual_overrides(store_uuid, business_day, source_kind, source_ref, original_employee_uuid,
        effective_employee_uuid, effective_employee_name, minutes_override, started_at, ended_at, payroll_include,
        reason, created_by, created_at, updated_at, status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'active')
    `).run(
      input.storeUuid, input.day, sourceKind, input.sourceRef ?? null, null,
      uuid, name, input.minutesOverride != null ? Math.round(Number(input.minutesOverride)) : null,
      input.startedAt ?? null, input.endedAt ?? null, input.payrollInclude === false ? 0 : 1,
      input.reason.trim().slice(0, 300), input.createdBy, now, now,
    )
    return Number(r.lastInsertRowid)
  })
  const id = tx()
  const row = db.prepare(`SELECT * FROM timesheet_actual_overrides WHERE id=?`).get(id) as OverrideRow
  auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'override', entityId: id, action: 'override.create', after: row, reason: input.reason, actor: input.createdBy, at: now })
  return { ok: true, override: row }
}

export function revertOverride(db: Database.Database, id: number, by: string) {
  const cur = db.prepare(`SELECT * FROM timesheet_actual_overrides WHERE id=?`).get(id) as OverrideRow | undefined
  if (!cur) throw bad('override not found', 404)
  assertWritable(db, cur.store_uuid, cur.business_day)
  if (approvedForDaySync(db, cur.store_uuid, cur.business_day)) throw bad('period_locked', 423)
  db.prepare(`UPDATE timesheet_actual_overrides SET status='reverted', updated_at=?, created_by=COALESCE(created_by,?) WHERE id=?`).run(Date.now(), by, id)
  auditTimesheet(db, { storeUuid: cur.store_uuid, entityType: 'override', entityId: id, action: 'override.revert', before: cur, actor: by })
  return { ok: true }
}

// ---------- Templates ----------

export function listTemplates(db: Database.Database, storeUuid: string): Array<{ id: number; storeUuid: string; name: string; isDefault: number; createdAt: number; updatedAt: number; days: unknown[] }> {
  const templates = db.prepare(`SELECT id, store_uuid AS storeUuid, name, is_default AS isDefault, created_at AS createdAt, updated_at AS updatedAt FROM staff_schedule_templates WHERE store_uuid=? ORDER BY is_default DESC, name`).all(storeUuid) as Array<{ id: number; storeUuid: string; name: string; isDefault: number; createdAt: number; updatedAt: number }>
  const daysStmt = db.prepare(`SELECT weekday, status, start_hm AS start, end_hm AS end FROM staff_schedule_template_days WHERE template_id=? ORDER BY weekday`)
  return templates.map((t) => ({ ...t, days: daysStmt.all(Number(t.id)) }))
}

export function saveTemplate(
  db: Database.Database,
  input: { id?: number; storeUuid: string; name: string; isDefault?: boolean; days: Array<{ weekday: number; status: string; start?: string | null; end?: string | null }> },
) {
  if (!input.storeUuid || !input.name?.trim()) throw bad('storeUuid and name required', 400)
  if (approvedForDaySync(db, input.storeUuid, `${new Date().toISOString().slice(0, 10)}`)) { /* approval of today does not forbid template edit */ }
  for (const d of input.days) {
    if (!Number.isInteger(d.weekday) || d.weekday < 0 || d.weekday > 6) throw bad('weekday must be 0..6', 400)
    if (!['work', 'off'].includes(d.status)) throw bad('template status must be work or off', 400)
    if (d.status === 'work') {
      const a = parseHM(d.start), b = parseHM(d.end)
      if (a == null || b == null || a >= b) throw bad('template work requires HH:MM start < end', 400)
    }
  }
  const now = Date.now()
  const tx = db.transaction(() => {
    let id = input.id ?? 0
    if (id) {
      const cur = db.prepare(`SELECT id FROM staff_schedule_templates WHERE id=? AND store_uuid=?`).get(id, input.storeUuid)
      if (!cur) throw bad('template not found', 404)
      db.prepare(`UPDATE staff_schedule_templates SET name=?, is_default=?, updated_at=? WHERE id=?`).run(input.name.trim(), input.isDefault ? 1 : 0, now, id)
      db.prepare(`DELETE FROM staff_schedule_template_days WHERE template_id=?`).run(id)
    } else {
      const r = db.prepare(`INSERT INTO staff_schedule_templates(store_uuid, name, is_default, created_at, updated_at) VALUES(?,?,?,?,?)`).run(input.storeUuid, input.name.trim(), input.isDefault ? 1 : 0, now, now)
      id = Number(r.lastInsertRowid)
    }
    if (input.isDefault) db.prepare(`UPDATE staff_schedule_templates SET is_default=0 WHERE store_uuid=? AND id<>?`).run(input.storeUuid, id)
    const ins = db.prepare(`INSERT INTO staff_schedule_template_days(template_id, weekday, status, start_hm, end_hm) VALUES(?,?,?,?,?)`)
    for (const d of input.days) ins.run(id, d.weekday, d.status, d.status === 'work' ? d.start ?? null : null, d.status === 'work' ? d.end ?? null : null)
    return id
  })
  const id = tx()
  return { ok: true, id, template: listTemplates(db, input.storeUuid).find((t) => Number(t.id) === id) ?? null }
}

export function applyTemplate(
  db: Database.Database,
  input: { storeUuid: string; month: string; templateId: number; staffIds?: number[]; overwrite?: boolean; by: string },
) {
  const b = monthBounds(input.month)
  const tmpl = db.prepare(`SELECT id FROM staff_schedule_templates WHERE id=? AND store_uuid=?`).get(input.templateId, input.storeUuid)
  if (!tmpl) throw bad('template not found', 404)
  const tDays = db.prepare(`SELECT weekday, status, start_hm AS start, end_hm AS end FROM staff_schedule_template_days WHERE template_id=?`).all(input.templateId) as { weekday: number; status: string; start: string | null; end: string | null }[]
  const byDow = new Map(tDays.map((d) => [d.weekday, d]))
  const employees = listStoreEmployees(db, input.storeUuid)
  const target = input.staffIds?.length ? employees.filter((e) => input.staffIds!.includes(e.id)) : employees
  const existing = db.prepare(`SELECT staff_id AS staffId, day FROM staff_schedule_days WHERE day>=? AND day<=? AND (store_uuid=? OR staff_id IN (SELECT id FROM staff_members WHERE store_uuid=?))`).all(b.start, b.end, input.storeUuid, input.storeUuid) as { staffId: number; day: string }[]
  const has = new Set(existing.map((e) => `${e.staffId}|${e.day}`))
  const updates: Array<{ staffId: number; day: string; status: string; start?: string | null; end?: string | null; label?: string | null }> = []
  for (const day of monthDays(input.month)) {
    const dow = dowOfDay(day)
    const td = byDow.get(dow)
    if (!td) continue
    for (const e of target) {
      if (!input.overwrite && has.has(`${e.id}|${day}`)) continue
      updates.push({ staffId: e.id, day, status: td.status, start: td.status === 'work' ? td.start : null, end: td.status === 'work' ? td.end : null, label: null })
    }
  }
  if (updates.length) upsertTimesheet(db, { storeUuid: input.storeUuid, updates, updatedBy: input.by })
  return { ok: true, count: updates.length, employees: target.length }
}

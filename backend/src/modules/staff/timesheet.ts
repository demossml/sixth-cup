/**
 * Табель: план, факт Эвотор, ручные корректировки факта, шаблоны, ставки и зарплата.
 * Сырые факты cash_shifts/cash_operations не изменяются; overrides применяются поверх.
 */
import { createHash } from 'node:crypto'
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
  type Emp = { id: number; name: string; firstName?: string | null; lastName?: string | null; role: string; position?: string | null; evotorRole?: string | null; storeUuid: string | null; evotorEmployeeUuid: string | null; stores?: string[] }
  const load = (strict: boolean) => {
    const rows = db.prepare(`
      SELECT sm.id, sm.name, sm.first_name AS firstName, sm.last_name AS lastName, sm.role, sm.position, sm.evotor_role AS evotorRole,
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
  const manualByDay = new Map<string, OverrideRow>()
  const manualFactByEmp = new Map<string, OverrideRow>()
  const planByEmp = new Map<string, OverrideRow>()
  for (const o of overrides) {
    if (o.source_kind === 'cash_shift' && o.source_ref) bySession.set(o.source_ref, o)
    else if (o.source_kind === 'sales_docs' && o.source_ref) bySession.set(`sales:${o.source_ref}`, o)
    else if (o.source_kind === 'sales_docs' && !o.source_ref) bySalesDay.set(o.business_day, o)
    else if (o.source_kind === 'manual_fact') manualFactByEmp.set(`${o.business_day}|${o.effective_employee_uuid ?? ''}`, o)
    else if (o.source_kind === 'plan') planByEmp.set(`${o.business_day}|${o.effective_employee_uuid ?? ''}`, o)
    else if (o.source_kind === 'manual' || o.source_kind === 'hours') manualByDay.set(o.business_day, o)
  }
  const manual = [...manualByDay.values(), ...manualFactByEmp.values(), ...planByEmp.values()]
  const manualDays = new Set(manualByDay.keys())
  const manualFactKeys = new Set(manualFactByEmp.keys())
  const planKeys = new Set(planByEmp.keys())
  const out: RawActual[] = []
  const handledSession = new Set<string>()
  const handledSalesDay = new Set<string>()
  for (const r of raw) {
    if (manualDays.has(r.day)) continue
    if (manualFactKeys.has(`${r.day}|${r.employeeUuid ?? ''}`)) continue
    if (planKeys.has(`${r.day}|${r.employeeUuid ?? ''}`)) continue
    if (r.sourceKind === 'cash_shift' && r.sourceRef && bySession.has(r.sourceRef)) {
      if (handledSession.has(r.sourceRef)) continue
      handledSession.add(r.sourceRef)
      const o = bySession.get(r.sourceRef)!
      const sessionRows = raw.filter((x) => x.sourceKind === 'cash_shift' && x.sourceRef === r.sourceRef && !x.secondary)
      const base = sessionRows[0] ?? r
      const uuid = o.effective_employee_uuid || base.employeeUuid
      if (planKeys.has(`${r.day}|${uuid ?? ''}`)) continue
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
      sourceKind: o.source_kind === 'manual_fact' ? 'manual_fact' : o.source_kind === 'plan' ? 'plan' : 'manual', sourceRef: null, startedAt: started, endedAt: ended, minutes,
      payrollInclude: o.payroll_include !== 0, overrideId: o.id,
      rawEmployeeUuid: o.original_employee_uuid, rawEmployeeName: null,
      overrideReason: o.reason, corrected: true,
    })
  }
  return out
}

function minutesTextLabel(m: number): string {
  const total = Math.max(0, Math.round(Number(m) || 0))
  const h = Math.floor(total / 60)
  const mm = total % 60
  return mm ? `${h} ч ${mm} мин` : `${h} ч`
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
  const excludedKeys = new Set<string>()
  try {
    const rows = db.prepare(`SELECT day, employee_uuid AS employeeUuid FROM timesheet_fact_deletions WHERE store_uuid=? AND day>=? AND day<=?`).all(storeUuid, b.start, b.end) as Array<{ day: string; employeeUuid: string }>
    for (const r of rows) excludedKeys.add(`${r.day}|${r.employeeUuid}`)
    // Явный активный override (ручной факт/замена) новее старой отметки удаления:
    // после deleteActualShift пользователь может снова ввести факт за тот же день.
    const activeOverrides = db.prepare(`SELECT business_day AS day, effective_employee_uuid AS employeeUuid FROM timesheet_actual_overrides WHERE store_uuid=? AND business_day>=? AND business_day<=? AND status='active'`).all(storeUuid, b.start, b.end) as Array<{ day: string; employeeUuid: string | null }>
    for (const o of activeOverrides) {
      if (o.employeeUuid) excludedKeys.delete(`${o.day}|${o.employeeUuid}`)
    }
  } catch { /* table may be absent on old DB before migration */ }
  const notExcluded = (r: RawActual) => !(r.employeeUuid && excludedKeys.has(`${r.day}|${r.employeeUuid}`))
  const rawActual = actualRawForRange(db, storeUuid, b.start, b.end, tz, dayStartHour).filter(notExcluded)
  let effectiveAll = applyOverrides(db, storeUuid, rawActual, b.start, b.end).filter(notExcluded)
  const rawFiltered = input.staffId
    ? rawActual.filter((r) => { const e = r.employeeUuid ? employeesByUuid.get(r.employeeUuid) : null; return e?.id === input.staffId || (!r.employeeUuid && false) })
    : rawActual
  let effective = input.staffId
    ? effectiveAll.filter((r) => { const e = r.employeeUuid ? employeesByUuid.get(r.employeeUuid) : null; return e?.id === input.staffId })
    : effectiveAll
  let plannedRows: Row[] = []
  try {
    plannedRows = db.prepare(`
      SELECT sd.id, sd.staff_id AS staffId, sd.day, sd.status, sd.start_hm AS start, sd.end_hm AS end,
             sd.label, sd.source, sd.updated_at AS updatedAt, sd.version,
             sd.schedule_mode AS mode, sd.schedule_tag AS tag,
             sm.name, sm.role, sm.evotor_employee_uuid AS evotorEmployeeUuid
      FROM staff_schedule_days sd
      JOIN staff_members sm ON sm.id=sd.staff_id
      WHERE sd.day>=? AND sd.day<=?
        AND (sd.store_uuid=? OR (sd.store_uuid='' AND (sm.store_uuid=? OR EXISTS(SELECT 1 FROM staff_store_links l WHERE l.staff_id=sm.id AND l.store_uuid=?))))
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
    mode: (r.mode as string | null) ?? null, tag: (r.tag as string | null) ?? null,
  }))
  type PlanCell = typeof planned[number]
  const planMap = new Map<string, PlanCell>()
  for (const p of planned) planMap.set(`${p.staffId}|${p.day}`, p)
  // План - значение по умолчанию для табеля. Касса остаётся в rawActual справочно.
  const plannedIdentityByDay = new Map<string, Set<string>>()
  for (const p of planned) {
    if (p.status !== 'work' && p.status !== 'approved') continue
    const e = employeesById.get(p.staffId)
    if (!e) continue
    const identity = employeeIdentity(e.id, e.evotorEmployeeUuid)
    const set = plannedIdentityByDay.get(p.day) ?? new Set<string>()
    set.add(identity); plannedIdentityByDay.set(p.day, set)
  }
  const manualOverrideDays = new Set<string>()
  const planOverrideKeys = new Set<string>()
  try {
    const ovRows = db.prepare(`SELECT business_day, source_kind, effective_employee_uuid FROM timesheet_actual_overrides WHERE store_uuid=? AND business_day>=? AND business_day<=? AND status='active'`).all(storeUuid, b.start, b.end) as Array<{ business_day: string; source_kind: string; effective_employee_uuid: string | null }>
    for (const o of ovRows) {
      if (o.source_kind === 'manual' || o.source_kind === 'hours') manualOverrideDays.add(o.business_day)
      if (o.source_kind === 'plan') planOverrideKeys.add(`${o.business_day}|${o.effective_employee_uuid ?? ''}`)
    }
  } catch { /* */ }
  const planDefaultCells = new Map<string, RawActual>()
  for (const p of planned) {
    if (p.status !== 'work' && p.status !== 'approved') continue
    const e = employeesById.get(p.staffId)
    if (!e) continue
    const planMin = planMinutes(p.status, p.start, p.end)
    if (planMin <= 0) continue
    const identity = employeeIdentity(e.id, e.evotorEmployeeUuid)
    if (excludedKeys.has(`${p.day}|${identity}`)) continue
    const effRows = effectiveAll.filter((r) => r.day === p.day && r.employeeUuid === identity)
    const rawRows = rawActual.filter((r) => r.day === p.day && r.employeeUuid === identity)
    if (manualOverrideDays.has(p.day)) continue
    if (planOverrideKeys.has(`${p.day}|${identity}`)) continue
    if (effRows.some((r) => r.overrideId != null || r.sourceKind === 'manual' || r.sourceKind === 'manual_fact' || r.sourceKind === 'hours')) continue
    if (!effRows.length && rawRows.length) continue
    if (!effRows.length && !rawRows.length) {
      const plannedIds = plannedIdentityByDay.get(p.day) ?? new Set<string>()
      const hasUnplannedCash = rawActual.some((a) => a.day === p.day && a.employeeUuid && !plannedIds.has(a.employeeUuid))
      if (hasUnplannedCash) continue
    }
    planDefaultCells.set(`${e.id}|${p.day}`, {
      storeUuid, day: p.day, employeeUuid: identity, employeeName: e.name, sourceKind: 'plan', sourceRef: null,
      startedAt: null, endedAt: null, minutes: planMin, payrollInclude: true, overrideId: null,
      rawEmployeeUuid: null, rawEmployeeName: null, corrected: false,
    })
  }
  if (planDefaultCells.size) {
    const replaceCells = new Set(planDefaultCells.keys())
    effectiveAll = effectiveAll.filter((r) => {
      const e = r.employeeUuid ? employeesByUuid.get(r.employeeUuid) : undefined
      if (!e) return true
      return !replaceCells.has(`${e.id}|${r.day}`)
    })
    effectiveAll = [...effectiveAll, ...planDefaultCells.values()]
    effective = input.staffId
      ? effectiveAll.filter((r) => { const e = r.employeeUuid ? employeesByUuid.get(r.employeeUuid) : null; return e?.id === input.staffId })
      : effectiveAll
  }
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
    factSource: string; cashMinutes: number;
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
    const eIdentity = employeeIdentity(e.id, e.evotorEmployeeUuid)
    for (const day of daysSorted) {
      if (excludedKeys.has(`${day}|${eIdentity}`)) continue
      const plan = planMap.get(`${e.id}|${day}`) ?? null
      const eff = effByKey.get(`${e.id}|${day}`) ?? []
      const rawRows = rawByKey.get(`${e.id}|${day}`) ?? []
      const actualMinutes = eff.reduce((s, r) => s + (r.minutes || 0), 0)
      const rawMinutes = rawRows.reduce((s, r) => s + (r.minutes || 0), 0)
      const planDefault = eff.length > 0 && eff.every((r) => r.sourceKind === 'plan' && r.overrideId == null)
      const overrideMinutes = planDefault ? 0 : (eff.length ? actualMinutes - rawMinutes : 0)
      const payrollInclude = eff.some((r) => r.payrollInclude !== false)
      const planStatus = plan?.status ?? null
      const plannedMin = plan ? planMinutes(plan.status, plan.start, plan.end) : 0
      const planWork = planStatus === 'work' || planStatus === 'approved'
      const planOff = planStatus === 'off' || planStatus === 'vacation' || planStatus === 'sick'
      const matchRows = planDefault ? rawRows : eff
      let match: TimesheetMatch = 'no_plan'
      const warnings: string[] = []
      if (planDefault && rawRows.length && rawMinutes !== actualMinutes) warnings.push(`Касса: ${minutesTextLabel(rawMinutes)} · в табеле по плану ${minutesTextLabel(actualMinutes)}`)
      if (planDefault && !rawRows.length) warnings.push('Касса: смена не найдена, часы взяты из плана')
      if (planWork) {
        if (!eff.length || (planDefault && !rawRows.length)) {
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
            const firstStart = Math.min(...matchRows.filter((r) => r.startedAt != null).map((r) => {
              const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(r.startedAt!))
              const o = Object.fromEntries(parts.map((p) => [p.type, p.value]))
              return Number(o.hour) * 60 + Number(o.minute)
            }))
            const lastEnd = Math.max(...matchRows.filter((r) => r.endedAt != null).map((r) => {
              const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(r.endedAt!))
              const o = Object.fromEntries(parts.map((p) => [p.type, p.value]))
              return Number(o.hour) * 60 + Number(o.minute)
            }))
            const starts = matchRows.filter((r) => r.startedAt != null).map((r) => {
              const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(r.startedAt!))
              const o = Object.fromEntries(parts.map((p) => [p.type, p.value]))
              return Number(o.hour) * 60 + Number(o.minute)
            })
            const ends = matchRows.filter((r) => r.endedAt != null).map((r) => {
              const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(r.endedAt!))
              const o = Object.fromEntries(parts.map((p) => [p.type, p.value]))
              return Number(o.hour) * 60 + Number(o.minute)
            })
            if (starts.length && Math.min(...starts) > pStart + 15) match = 'late'
            else if (ends.length && Math.max(...ends) < pEnd - 15) match = 'early'
            else match = 'ok'
            void firstStart; void lastEnd
          } else match = 'ok'
          if (matchRows.some((r) => r.endedAt == null && r.startedAt != null)) {
            if (day === today) { match = 'open_shift'; warnings.push('Смена ещё не закрыта') }
            else { warnings.push('Смена без закрытия') }
          }
          if (matchRows.some((r) => r.sourceKind === 'sales_docs')) warnings.push('Факт только по чекам, без интервала смены')
        }
      } else if (planOff) {
        match = eff.length ? 'off_but_worked' : 'off'
      } else {
        match = eff.length ? 'unscheduled' : 'no_plan'
      }
      reconciliation.push({
        staffId: e.id, evotorEmployeeUuid: e.evotorEmployeeUuid, employeeName: e.name, day,
        planStatus, match, plannedMinutes: plannedMin, rawMinutes, actualMinutes, overrideMinutes,
        payrollInclude, factSource: planDefault ? 'plan' : eff.some((r) => r.overrideId != null) ? (eff.some((r) => r.sourceKind === 'manual_fact') ? 'manual_fact' : planWork ? 'plan_override' : 'cash') : eff.length ? 'cash' : 'empty', cashMinutes: rawMinutes,
        plannedStart: plan?.start ?? null, plannedEnd: plan?.end ?? null,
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
      payrollInclude: a.payrollInclude !== false, factSource: 'cash', cashMinutes: a.minutes, actual: [a],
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

function templateDefaultHours(db: Database.Database, storeUuid: string, day: string): { start: string; end: string } {
  try {
    const t = db.prepare(`SELECT id, workday_start_hm AS ws, workday_end_hm AS we FROM staff_schedule_templates WHERE store_uuid=? AND is_default=1 ORDER BY id DESC LIMIT 1`).get(storeUuid) as { id: number; ws?: string | null; we?: string | null } | undefined
    if (!t) return { start: '09:00', end: '18:00' }
    const td = db.prepare(`SELECT status, start_hm AS s, end_hm AS e FROM staff_schedule_template_days WHERE template_id=? AND weekday=?`).get(t.id, dowOfDay(day)) as { status?: string; s?: string | null; e?: string | null } | undefined
    if (td?.status === 'work' && td.s && td.e) return { start: td.s, end: td.e }
    return { start: t.ws || '09:00', end: t.we || '18:00' }
  } catch { return { start: '09:00', end: '18:00' } }
}

export function upsertTimesheet(
  db: Database.Database,
  input: {
    storeUuid: string
    updates: Array<{ staffId: number; day: string; status: string; start?: string | null; end?: string | null; label?: string | null; source?: string; templateId?: number | null; templateVersion?: number | null; mode?: string | null; tag?: string | null }>
    updatedBy: string
  },
) {
  if (!input.storeUuid) throw bad('storeUuid required', 400)
  const normalized = input.updates.map((u) => {
    if (u.status !== 'work' || (u.start && u.end)) return u
    const def = templateDefaultHours(db, input.storeUuid, u.day)
    return { ...u, start: u.start || def.start, end: u.end || def.end }
  })
  for (const u of normalized) {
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
    INSERT INTO staff_schedule_days(staff_id, day, status, start_hm, end_hm, label, store_uuid, updated_by, updated_at, source, version, template_id, template_version, schedule_mode, schedule_tag)
    VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)
    ON CONFLICT(store_uuid, staff_id, day) DO UPDATE SET
      status=excluded.status,
      start_hm=excluded.start_hm,
      end_hm=excluded.end_hm,
      label=excluded.label,
      store_uuid=COALESCE(excluded.store_uuid, staff_schedule_days.store_uuid),
      updated_by=excluded.updated_by,
      updated_at=excluded.updated_at,
      source=excluded.source,
      template_id=excluded.template_id,
      template_version=excluded.template_version,
      schedule_mode=excluded.schedule_mode,
      schedule_tag=excluded.schedule_tag,
      version=staff_schedule_days.version + 1
  `)
  const now = Date.now()
  const prevStmt = db.prepare(`SELECT status, start_hm AS start, end_hm AS end, label FROM staff_schedule_days WHERE store_uuid=? AND staff_id=? AND day=?`)
  const auditTx = db.transaction(() => {
    for (const u of normalized) {
      const isWork = u.status === 'work'
      const before = prevStmt.get(input.storeUuid, u.staffId, u.day) as Record<string, unknown> | undefined
      const source = u.source || 'manual'
      upsert.run(u.staffId, u.day, u.status, isWork ? u.start ?? null : null, isWork ? u.end ?? null : null, u.label ?? null, input.storeUuid, input.updatedBy, now, source, u.templateId ?? null, u.templateVersion ?? null, u.mode ?? null, u.tag ?? null)
      auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'schedule', entityId: `${u.staffId}|${u.day}`, action: 'schedule.update', before, after: { status: u.status, start: isWork ? u.start ?? null : null, end: isWork ? u.end ?? null : null, label: u.label ?? null }, actor: input.updatedBy, at: now })
    }
  })
  auditTx()
  return { ok: true, count: input.updates.length }
}

export function addDayEmployee(
  db: Database.Database,
  input: { storeUuid: string; day: string; staffId: number; start: string; end: string; label?: string | null; mode?: string | null; tag?: string | null; by: string },
) {
  if (!input.storeUuid || !validDay(input.day)) throw bad('storeUuid/day required', 400)
  const staff = activeStoreStaff(db, input.storeUuid, input.staffId)
  const a = parseHM(input.start), b = parseHM(input.end)
  if (a == null || b == null) throw bad('work day requires HH:MM start and end', 400)
  if (a >= b) throw bad('start must be before end', 400)
  assertWritable(db, input.storeUuid, input.day)
  if (approvedForDaySync(db, input.storeUuid, input.day)) throw bad('period_locked', 423)
  const existing = db.prepare(`SELECT id, status, start_hm AS start, end_hm AS end FROM staff_schedule_days WHERE store_uuid=? AND staff_id=? AND day=?`).get(input.storeUuid, staff.id, input.day) as
    { id: number; status: string; start: string | null; end: string | null } | undefined
  if (existing) {
    return { ok: false as const, error: 'staff_day_exists' as const, status: 409, existing }
  }
  const label = input.label?.trim() || null
  upsertTimesheet(db, {
    storeUuid: input.storeUuid,
    updates: [{ staffId: staff.id, day: input.day, status: 'work', start: input.start, end: input.end, label, mode: input.mode ?? 'custom', tag: input.tag ?? null }],
    updatedBy: input.by,
  })
  auditTimesheet(db, {
    storeUuid: input.storeUuid, entityType: 'schedule', entityId: `${staff.id}|${input.day}`, action: 'schedule.add',
    after: { staffId: staff.id, day: input.day, status: 'work', start: input.start, end: input.end, label, mode: input.mode ?? null, tag: input.tag ?? null },
    actor: input.by, at: Date.now(),
  })
  return { ok: true as const, shift: { staffId: staff.id, day: input.day, status: 'work', start: input.start, end: input.end, label, mode: input.mode ?? 'custom', tag: input.tag ?? null } }
}

export function getShiftDefaults(db: Database.Database, storeUuid: string) {
  try {
    const row = db.prepare(`SELECT peak_start_hm AS peakStart, peak_end_hm AS peakEnd FROM store_timesheet_shift_defaults WHERE store_uuid=?`).get(storeUuid) as { peakStart: string; peakEnd: string } | undefined
    return row ? { peakStart: row.peakStart || '12:00', peakEnd: row.peakEnd || '16:00' } : { peakStart: '12:00', peakEnd: '16:00' }
  } catch { return { peakStart: '12:00', peakEnd: '16:00' } }
}
export function setShiftDefaults(db: Database.Database, storeUuid: string, input: { peakStart: string; peakEnd: string }) {
  const a = parseHM(input.peakStart), b = parseHM(input.peakEnd)
  if (a == null || b == null || a >= b) throw bad('invalid peak time range', 400)
  const now = Date.now()
  db.prepare(`INSERT INTO store_timesheet_shift_defaults(store_uuid, peak_start_hm, peak_end_hm, updated_at) VALUES(?,?,?,?)
    ON CONFLICT(store_uuid) DO UPDATE SET peak_start_hm=excluded.peak_start_hm, peak_end_hm=excluded.peak_end_hm, updated_at=excluded.updated_at`).run(storeUuid, input.peakStart, input.peakEnd, now)
  return { ok: true, ...getShiftDefaults(db, storeUuid) }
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
    SELECT sd.staff_id AS staffId, sd.day, sd.status, sd.start_hm AS start, sd.end_hm AS end, sd.label, sd.schedule_mode AS mode, sd.schedule_tag AS tag, sm.evotor_employee_uuid AS evotorUuid
    FROM staff_schedule_days sd JOIN staff_members sm ON sm.id=sd.staff_id
    WHERE sd.day>=? AND sd.day<=? AND sd.store_uuid=?
  `).all(from.start, from.end, input.storeUuid) as Row[]
  const updates: { staffId: number; day: string; status: string; start?: string | null; end?: string | null; label?: string | null }[] = []
  const existingStmt = db.prepare(`SELECT 1 FROM staff_schedule_days WHERE store_uuid=? AND staff_id=? AND day=?`)
  let skippedLocked = 0, skippedExisting = 0
  for (const r of rows) {
    const dayNum = Number(String(r.day).slice(8, 10))
    if (dayNum > to.days) continue
    const day = `${input.toMonth}-${pad(dayNum)}`
    if (findLockingPeriod(db, input.storeUuid, day)) { skippedLocked++; continue }
    if (input.overwrite === false && existingStmt.get(input.storeUuid, Number(r.staffId), day)) { skippedExisting++; continue }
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
    originalEmployeeUuid?: string | null;
    effectiveStaffId?: number | null; effectiveEmployeeUuid?: string | null; effectiveEmployeeName?: string | null;
    minutesOverride?: number | null; startedAt?: number | null; endedAt?: number | null;
    payrollInclude?: boolean; reason?: string | null; reasonCode?: string | null; reasonDetail?: string | null; createdBy: string;
  },
) {
  if (!input.storeUuid || !validDay(input.day)) throw bad('storeUuid/day required', 400)
  const code = input.reasonCode?.trim() || null
  if (code && !['worked_under_other_login', 'employee_replacement', 'other'].includes(code)) throw bad('invalid reasonCode', 400)
  const detail = input.reasonDetail?.trim() || null
  if (code === 'other' && !detail) throw bad('reason_detail_required', 400)
  const automaticReason = code === 'worked_under_other_login' ? 'Работал не под своим паролем'
    : code === 'employee_replacement' ? (detail ? `Менял сотрудника: ${detail}` : 'Менял сотрудника')
    : null
  const reasonText = (automaticReason ?? input.reason?.trim() ?? '').slice(0, 300)
  if (!reasonText) throw bad('reason required', 400)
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
  if ((sourceKind === 'cash_shift' || sourceKind === 'sales_docs') && !String(input.sourceRef ?? '').trim()) {
    throw bad(`sourceRef required for ${sourceKind}`, 400)
  }
  const tx = db.transaction(() => {
    try {
      db.prepare(`DELETE FROM timesheet_fact_deletions WHERE store_uuid=? AND day=? AND employee_uuid=?`).run(input.storeUuid, input.day, uuid ?? '')
    } catch { /* table may be absent on old DB */ }
    if (sourceKind === 'manual_fact' || sourceKind === 'plan') {
      try {
        db.prepare(`UPDATE timesheet_actual_overrides SET status='reverted', updated_at=? WHERE store_uuid=? AND business_day=? AND COALESCE(effective_employee_uuid,'')=? AND source_kind IN ('manual_fact','plan') AND status='active'`)
          .run(now, input.storeUuid, input.day, uuid ?? '')
        if (sourceKind === 'plan') {
          db.prepare(`UPDATE timesheet_actual_overrides SET status='reverted', updated_at=? WHERE store_uuid=? AND business_day=? AND COALESCE(effective_employee_uuid,'')=? AND source_kind IN ('manual','hours') AND status='active'`)
            .run(now, input.storeUuid, input.day, uuid ?? '')
        }
      } catch { /* */ }
    } else if (sourceKind === 'manual' || sourceKind === 'hours') {
      try {
        db.prepare(`UPDATE timesheet_actual_overrides SET status='reverted', updated_at=? WHERE store_uuid=? AND business_day=? AND source_kind IN ('manual','hours') AND status='active'`)
          .run(now, input.storeUuid, input.day)
      } catch { /* */ }
    } else {
      try {
        db.prepare(`UPDATE timesheet_actual_overrides SET status='reverted', updated_at=? WHERE store_uuid=? AND business_day=? AND source_kind=? AND COALESCE(source_ref,'')=COALESCE(?,'') AND status='active'`)
          .run(now, input.storeUuid, input.day, sourceKind, input.sourceRef ?? null)
      } catch { /* */ }
    }
    const r = db.prepare(`
      INSERT INTO timesheet_actual_overrides(store_uuid, business_day, source_kind, source_ref, original_employee_uuid,
        effective_employee_uuid, effective_employee_name, minutes_override, started_at, ended_at, payroll_include,
        reason, reason_code, reason_detail, created_by, created_at, updated_at, status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'active')
    `).run(
      input.storeUuid, input.day, sourceKind, input.sourceRef ?? null, input.originalEmployeeUuid ?? null,
      uuid, name, input.minutesOverride != null ? Math.round(Number(input.minutesOverride)) : null,
      input.startedAt ?? null, input.endedAt ?? null, input.payrollInclude === false ? 0 : 1,
      reasonText, code, detail, input.createdBy, now, now,
    )
    return Number(r.lastInsertRowid)
  })
  const id = tx()
  const row = db.prepare(`SELECT * FROM timesheet_actual_overrides WHERE id=?`).get(id) as OverrideRow
  auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'override', entityId: id, action: 'override.create', after: row, reason: reasonText, actor: input.createdBy, at: now })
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

export function listTemplates(db: Database.Database, storeUuid: string): Array<{ id: number; storeUuid: string; name: string; isDefault: number; createdAt: number; updatedAt: number; workdayStart?: string; workdayEnd?: string; autoApply?: number; version?: number; days: unknown[] }> {
  let templates: Array<Record<string, unknown>>
  try {
    templates = db.prepare(`SELECT id, store_uuid AS storeUuid, name, is_default AS isDefault, created_at AS createdAt, updated_at AS updatedAt, workday_start_hm AS workdayStart, workday_end_hm AS workdayEnd, auto_apply AS autoApply, version FROM staff_schedule_templates WHERE store_uuid=? ORDER BY is_default DESC, name`).all(storeUuid) as Array<Record<string, unknown>>
  } catch {
    templates = db.prepare(`SELECT id, store_uuid AS storeUuid, name, is_default AS isDefault, created_at AS createdAt, updated_at AS updatedAt FROM staff_schedule_templates WHERE store_uuid=? ORDER BY is_default DESC, name`).all(storeUuid) as Array<Record<string, unknown>>
  }
  const daysStmt = db.prepare(`SELECT weekday, status, start_hm AS start, end_hm AS end FROM staff_schedule_template_days WHERE template_id=? ORDER BY weekday`)
  return templates.map((t) => ({ ...t, id: Number(t.id), isDefault: Number(t.isDefault), createdAt: Number(t.createdAt), updatedAt: Number(t.updatedAt), days: daysStmt.all(Number(t.id)) })) as any
}

export function saveTemplate(
  db: Database.Database,
  input: { id?: number; storeUuid: string; name: string; isDefault?: boolean; workdayStart?: string | null; workdayEnd?: string | null; autoApply?: boolean; days: Array<{ weekday: number; status: string; start?: string | null; end?: string | null }> },
) {
  if (!input.storeUuid || !input.name?.trim()) throw bad('storeUuid and name required', 400)
  if (approvedForDaySync(db, input.storeUuid, `${new Date().toISOString().slice(0, 10)}`)) { /* approval of today does not forbid template edit */ }
  const now = Date.now()
  const wStart = input.workdayStart?.trim() || '09:00'
  const wEnd = input.workdayEnd?.trim() || '18:00'
  for (const d of input.days) {
    if (!Number.isInteger(d.weekday) || d.weekday < 0 || d.weekday > 6) throw bad('weekday must be 0..6', 400)
    if (!['work', 'off'].includes(d.status)) throw bad('template status must be work or off', 400)
    if (d.status === 'work') {
      const a = parseHM(d.start ?? wStart), b = parseHM(d.end ?? wEnd)
      if (a == null || b == null || a >= b) throw bad('template work requires HH:MM start < end', 400)
    }
  }
  if (parseHM(wStart) == null || parseHM(wEnd) == null || parseHM(wStart)! >= parseHM(wEnd)!) throw bad('workdayStart/workdayEnd must be HH:MM, start < end', 400)
  const tx = db.transaction(() => {
    let id = input.id ?? 0
    if (id) {
      const cur = db.prepare(`SELECT id, version FROM staff_schedule_templates WHERE id=? AND store_uuid=?`).get(id, input.storeUuid) as { id: number; version?: number } | undefined
      if (!cur) throw bad('template not found', 404)
      db.prepare(`UPDATE staff_schedule_templates SET name=?, is_default=?, workday_start_hm=?, workday_end_hm=?, auto_apply=?, version=COALESCE(version,1)+1, updated_at=? WHERE id=?`)
        .run(input.name.trim(), input.isDefault ? 1 : 0, wStart, wEnd, input.autoApply === false ? 0 : 1, now, id)
      db.prepare(`DELETE FROM staff_schedule_template_days WHERE template_id=?`).run(id)
    } else {
      const r = db.prepare(`INSERT INTO staff_schedule_templates(store_uuid, name, is_default, created_at, updated_at, workday_start_hm, workday_end_hm, auto_apply, version) VALUES(?,?,?,?,?,?,?,?,1)`)
        .run(input.storeUuid, input.name.trim(), input.isDefault ? 1 : 0, now, now, wStart, wEnd, input.autoApply === false ? 0 : 1)
      id = Number(r.lastInsertRowid)
    }
    if (input.isDefault) db.prepare(`UPDATE staff_schedule_templates SET is_default=0 WHERE store_uuid=? AND id<>?`).run(input.storeUuid, id)
    const ins = db.prepare(`INSERT INTO staff_schedule_template_days(template_id, weekday, status, start_hm, end_hm) VALUES(?,?,?,?,?)`)
    for (const d of input.days) ins.run(id, d.weekday, d.status, d.status === 'work' ? (d.start ?? wStart) : null, d.status === 'work' ? (d.end ?? wEnd) : null)
    return id
  })
  const id = tx()
  return { ok: true, id, template: listTemplates(db, input.storeUuid).find((t) => Number(t.id) === id) ?? null }
}

export type TemplateApplyMode = 'empty' | 'template' | 'all'

function loadDefaultTemplate(db: Database.Database, storeUuid: string) {
  let t: any
  try {
    t = db.prepare(`SELECT id, name, is_default AS isDefault, workday_start_hm AS workdayStart, workday_end_hm AS workdayEnd, auto_apply AS autoApply, version FROM staff_schedule_templates WHERE store_uuid=? ORDER BY is_default DESC, id ASC LIMIT 1`).get(storeUuid)
  } catch { t = db.prepare(`SELECT id, name, is_default AS isDefault FROM staff_schedule_templates WHERE store_uuid=? ORDER BY is_default DESC, id ASC LIMIT 1`).get(storeUuid) }
  if (!t) return null
  const days = db.prepare(`SELECT weekday, status, start_hm AS start, end_hm AS end FROM staff_schedule_template_days WHERE template_id=? ORDER BY weekday`).all(Number(t.id))
  return { id: Number(t.id), name: String(t.name), isDefault: Number(t.isDefault), workdayStart: String(t.workdayStart || '09:00'), workdayEnd: String(t.workdayEnd || '18:00'), autoApply: t.autoApply !== 0, version: Number(t.version) || 1, days: days as Array<{ weekday: number; status: string; start: string | null; end: string | null }> }
}

export function previewApplyTemplate(
  db: Database.Database,
  input: { storeUuid: string; month: string; templateId: number; staffIds?: number[]; overwrite?: boolean; mode?: TemplateApplyMode },
) {
  monthBounds(input.month)
  const tmpl = loadDefaultTemplate(db, input.storeUuid)
  if (!tmpl || tmpl.id !== input.templateId) {
    const exists = db.prepare(`SELECT id FROM staff_schedule_templates WHERE id=? AND store_uuid=?`).get(input.templateId, input.storeUuid)
    if (!exists) throw bad('template not found', 404)
  }
  const workingDays = Number(tmpl?.days?.filter((d) => d.status === 'work').length ?? 0)
  return { ok: true, month: input.month, templateId: input.templateId, mode: input.mode ?? 'empty', employees: listStoreEmployees(db, input.storeUuid).length, workingDays, count: 0, created: 0, updated: 0, skippedExisting: 0, skippedManual: 0, skippedLocked: 0, manualOnly: true }
}

export function applyTemplate(
  db: Database.Database,
  input: { storeUuid: string; month: string; templateId: number; staffIds?: number[]; overwrite?: boolean; mode?: TemplateApplyMode; source?: string; by: string },
) {
  monthBounds(input.month)
  const row = db.prepare(`SELECT id FROM staff_schedule_templates WHERE id=? AND store_uuid=?`).get(input.templateId, input.storeUuid)
  if (!row) throw bad('template not found', 404)
  const tmpl = loadDefaultTemplate(db, input.storeUuid)
  const now = Date.now()
  try {
    db.prepare(`
      INSERT INTO staff_schedule_template_applications(store_uuid, month, template_id, mode, applied_at, applied_by, count, skipped_locked, skipped_manual)
      VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(store_uuid, month, template_id) DO UPDATE SET mode=excluded.mode, applied_at=excluded.applied_at, applied_by=excluded.applied_by, count=excluded.count, skipped_locked=excluded.skipped_locked, skipped_manual=excluded.skipped_manual
    `).run(input.storeUuid, input.month, input.templateId, input.source === 'auto_template' ? 'auto' : (input.mode ?? 'manual'), now, input.by, 0, 0, 0)
  } catch { /* optional table */ }
  auditTimesheet(db, { storeUuid: input.storeUuid, periodKey: input.month, entityType: 'template', entityId: input.templateId, action: 'template.apply', after: { month: input.month, templateId: input.templateId, mode: input.mode ?? 'manual', manualOnly: true }, actor: input.by, at: now })
  return { ok: true, applied: true, manualOnly: true, month: input.month, templateId: input.templateId, mode: input.mode ?? 'manual', employees: listStoreEmployees(db, input.storeUuid).length, workingDays: Number(tmpl?.days?.filter((d) => d.status === 'work').length ?? 0), count: 0, created: 0, updated: 0, skippedExisting: 0, skippedManual: 0, skippedLocked: 0 }
}

export function getTemplateStatus(db: Database.Database, storeUuid: string, month: string) {
  monthBounds(month)
  const template = loadDefaultTemplate(db, storeUuid)
  if (!template) return { hasTemplate: false, applied: false, template: null, employees: listStoreEmployees(db, storeUuid).length, workingDays: 0, manualDays: 0, templateDays: 0, lockedDays: 0, application: null }
  let application: unknown = null
  try {
    application = db.prepare(`SELECT * FROM staff_schedule_template_applications WHERE store_uuid=? AND month=? AND template_id=?`).get(storeUuid, month, template.id) ?? null
  } catch { /* ignore */ }
  const b = monthBounds(month)
  const lockedDays = monthDays(month).filter((d) => Boolean(findLockingPeriod(db, storeUuid, d))).length
  let manualDays = 0, templateDays = 0
  try {
    const rows = db.prepare(`
      SELECT sd.source FROM staff_schedule_days sd
      WHERE sd.day>=? AND sd.day<=? AND (sd.store_uuid=? OR (sd.store_uuid='' AND sd.staff_id IN (
        SELECT id FROM staff_members WHERE store_uuid=? OR id IN (SELECT staff_id FROM staff_store_links WHERE store_uuid=?)
      )))
    `).all(b.start, b.end, storeUuid, storeUuid, storeUuid) as Array<{ source: string | null }>
    for (const r of rows) {
      if (r.source === 'manual' || r.source === 'manual_day') manualDays++
      else if (r.source === 'template_apply' || r.source === 'auto_template' || r.source === 'template') templateDays++
    }
  } catch { /* ignore */ }
  return {
    hasTemplate: true,
    applied: Boolean(application) || templateDays > 0,
    template: { id: template.id, name: template.name, isDefault: template.isDefault, workdayStart: template.workdayStart, workdayEnd: template.workdayEnd, autoApply: template.autoApply, version: template.version, days: template.days },
    employees: listStoreEmployees(db, storeUuid).length,
    workingDays: template.days.filter((d) => d.status === 'work').length,
    manualDays, templateDays, lockedDays, application,
  }
}

export function ensureAutoTemplate(db: Database.Database, input: { storeUuid: string; month: string; by?: string }) {
  monthBounds(input.month)
  const currentMonth = new Date().toISOString().slice(0, 7)
  if (input.month < currentMonth) return null
  const template = loadDefaultTemplate(db, input.storeUuid)
  if (!template || !template.isDefault || template.autoApply === false) return null
  try {
    const existing = db.prepare(`SELECT 1 FROM staff_schedule_template_applications WHERE store_uuid=? AND month=? AND template_id=?`).get(input.storeUuid, input.month, template.id)
    if (existing) return null
    const locked = db.prepare(`SELECT status FROM timesheet_periods WHERE store_uuid=? AND period_key=?`).get(input.storeUuid, input.month) as { status?: string } | undefined
    if (locked && ['closed', 'posted'].includes(String(locked.status))) return null
  } catch { /* ignore */ }
  return applyTemplate(db, { storeUuid: input.storeUuid, month: input.month, templateId: template.id, mode: 'empty', source: 'auto_template', by: input.by || 'auto' })
}

export function overrideDay(
  db: Database.Database,
  input: { storeUuid: string; month: string; day: string; mode: 'off' | 'short' | 'work'; start?: string | null; end?: string | null; reason?: string; by: string },
) {
  monthBounds(input.month)
  if (!validDay(input.day) || !input.day.startsWith(`${input.month}-`)) throw bad('day must belong to month', 400)
  assertWritable(db, input.storeUuid, input.day)
  let status = 'off', start: string | null = null, end: string | null = null
  if (input.mode !== 'off') {
    start = input.start ?? null; end = input.end ?? null
    const a = parseHM(start), b = parseHM(end)
    if (a == null || b == null || a >= b) throw bad('start/end HH:MM required for work/short day', 400)
    status = 'work'
  }
  const existing = db.prepare(`
    SELECT sd.staff_id AS staffId FROM staff_schedule_days sd
    WHERE sd.day=? AND (sd.store_uuid=? OR (sd.store_uuid='' AND sd.staff_id IN (
      SELECT id FROM staff_members WHERE store_uuid=? OR id IN (SELECT staff_id FROM staff_store_links WHERE store_uuid=?)
    )))
  `).all(input.day, input.storeUuid, input.storeUuid, input.storeUuid) as Array<{ staffId: number }>
  if (!existing.length) return { ok: true, day: input.day, mode: input.mode, count: 0, employees: 0, skippedNoExisting: true }
  const updates = existing.map((e) => ({ staffId: Number(e.staffId), day: input.day, status, start, end, label: input.reason?.trim() ? `День: ${input.reason.trim()}` : null, source: 'manual_day' }))
  upsertTimesheet(db, { storeUuid: input.storeUuid, updates, updatedBy: input.by })
  return { ok: true, day: input.day, mode: input.mode, count: updates.length, employees: existing.length }
}

function reviseLockedPeriodSnapshots(
  db: Database.Database,
  storeUuid: string,
  periods: Array<Record<string, unknown>>,
  deleted: Array<{ staffId: number; day: string }>,
  reason: string,
  actor: string,
) {
  const deletedKeys = new Set(deleted.map((d) => `${Number(d.staffId)}|${d.day}`))
  for (const period of periods) {
    const periodId = Number(period.id)
    const snapId = period.current_snapshot_id != null ? Number(period.current_snapshot_id) : null
    if (!snapId) continue
    const snap = db.prepare(`SELECT payload_json FROM timesheet_period_snapshots WHERE id=?`).get(snapId) as { payload_json: string } | undefined
    if (!snap) continue
    let payload: Record<string, any>
    try { payload = JSON.parse(snap.payload_json) } catch { continue }
    const planned = Array.isArray(payload?.timesheet?.planned) ? payload.timesheet.planned : []
    if (!planned.length) continue
    const nextPlanned = planned.filter((p: any) => !deletedKeys.has(`${Number(p.staffId)}|${String(p.day)}`))
    if (nextPlanned.length === planned.length) continue
    payload.timesheet.planned = nextPlanned
    if (payload.timesheet.summary) {
      const plannedMinutes = nextPlanned.reduce((sum: number, p: any) => {
        if (p.status !== 'work' && p.status !== 'approved') return sum
        const a = parseHM(p.start), b = parseHM(p.end)
        return a != null && b != null && b > a ? sum + (b - a) : sum
      }, 0)
      payload.timesheet.summary.plannedMinutes = plannedMinutes
    }
    if (Array.isArray(payload.timesheet.reconciliation)) {
      payload.timesheet.reconciliation = payload.timesheet.reconciliation.map((r: any) => {
        if (!deletedKeys.has(`${Number(r.staffId)}|${String(r.day)}`)) return r
        return { ...r, planStatus: null, plannedStart: null, plannedEnd: null, plannedMinutes: 0, match: r.actualMinutes > 0 ? 'unscheduled' : 'no_plan' }
      })
    }
    const json = JSON.stringify(payload)
    const hash = createHash('sha256').update(json).digest('hex')
    const prevRev = Number(period.revision) || 0
    const nextRev = prevRev + 1
    const now = Date.now()
    const tx = db.transaction(() => {
      let newId: number
      const exists = db.prepare(`SELECT id FROM timesheet_period_snapshots WHERE period_id=? AND revision=?`).get(periodId, nextRev) as { id: number } | undefined
      if (exists) {
        db.prepare(`UPDATE timesheet_period_snapshots SET payload_json=?, payload_hash=?, created_at=?, created_by=? WHERE id=?`).run(json, hash, now, actor, exists.id)
        newId = exists.id
      } else {
        const ins = db.prepare(`INSERT INTO timesheet_period_snapshots(period_id, revision, payload_json, payload_hash, created_at, created_by) VALUES(?,?,?,?,?,?)`).run(periodId, nextRev, json, hash, now, actor)
        newId = Number(ins.lastInsertRowid)
      }
      db.prepare(`UPDATE timesheet_periods SET revision=?, current_snapshot_id=?, updated_at=? WHERE id=?`).run(nextRev, newId, now, periodId)
      auditTimesheet(db, {
        storeUuid, periodKey: String(period.period_key ?? ''), entityType: 'period', entityId: periodId,
        action: 'period.snapshot_revise', reason: reason || null, actor,
        before: { snapshotId: snapId, revision: prevRev }, after: { snapshotId: newId, revision: nextRev, deletedPlan: deleted },
        at: now,
      })
    })
    tx()
  }
}

export function deletePlan(
  db: Database.Database,
  input: { storeUuid: string; month: string; scope: 'cell' | 'day' | 'employee_month' | 'month'; staffId?: number | null; day?: string | null; reason?: string | null; includeOverrides?: boolean; by: string },
) {
  if (!input.storeUuid || !validMonth(input.month)) throw bad('storeUuid/month required', 400)
  const b = monthBounds(input.month)
  const storeScope = `(sd.store_uuid=? OR (sd.store_uuid='' AND sd.staff_id IN (SELECT id FROM staff_members WHERE store_uuid=? OR id IN (SELECT staff_id FROM staff_store_links WHERE store_uuid=?))))`
  let rows: Array<{ id: number; staff_id: number; day: string; status: string; start_hm: string | null; end_hm: string | null; label: string | null; source: string | null }> = []
  if (input.scope === 'cell') {
    if (!input.staffId || !input.day || !validDay(input.day)) throw bad('staffId/day required', 400)
    activeStoreStaff(db, input.storeUuid, input.staffId)
    rows = db.prepare(`SELECT sd.id, sd.staff_id, sd.day, sd.status, sd.start_hm, sd.end_hm, sd.label, sd.source FROM staff_schedule_days sd WHERE sd.staff_id=? AND sd.day=? AND ${storeScope}`).all(input.staffId, input.day, input.storeUuid, input.storeUuid, input.storeUuid) as any
  } else if (input.scope === 'day') {
    if (!input.day || !validDay(input.day)) throw bad('day required', 400)
    rows = db.prepare(`SELECT sd.id, sd.staff_id, sd.day, sd.status, sd.start_hm, sd.end_hm, sd.label, sd.source FROM staff_schedule_days sd WHERE sd.day=? AND ${storeScope}`).all(input.day, input.storeUuid, input.storeUuid, input.storeUuid) as any
  } else if (input.scope === 'employee_month') {
    if (!input.staffId) throw bad('staffId required', 400)
    activeStoreStaff(db, input.storeUuid, input.staffId)
    rows = db.prepare(`SELECT sd.id, sd.staff_id, sd.day, sd.status, sd.start_hm, sd.end_hm, sd.label, sd.source FROM staff_schedule_days sd WHERE sd.staff_id=? AND sd.day>=? AND sd.day<=? AND ${storeScope}`).all(input.staffId, b.start, b.end, input.storeUuid, input.storeUuid, input.storeUuid) as any
  } else {
    rows = db.prepare(`SELECT sd.id, sd.staff_id, sd.day, sd.status, sd.start_hm, sd.end_hm, sd.label, sd.source FROM staff_schedule_days sd WHERE sd.day>=? AND sd.day<=? AND ${storeScope}`).all(b.start, b.end, input.storeUuid, input.storeUuid, input.storeUuid) as any
  }
  if (!rows.length) return { ok: true, deleted: 0, lockedDays: [], requiresReason: false }
  const locked = new Map<string, string>()
  const lockedPeriods = new Map<number, Record<string, unknown>>()
  for (const day of [...new Set(rows.map((r) => String(r.day)))]) {
    const periodRows = db.prepare(`SELECT * FROM timesheet_periods WHERE store_uuid=? AND period_start<=? AND period_end>=? AND status IN ('closed','posted')`).all(input.storeUuid, day, day) as Array<Record<string, unknown>>
    if (periodRows.length) locked.set(day, String(periodRows[0].period_key ?? ''))
    for (const pr of periodRows) lockedPeriods.set(Number(pr.id), pr)
  }
  const reason = (input.reason || '').trim()
  if (locked.size > 0 && reason.length < 3) throw bad('deletion_requires_reason', 400)
  const now = Date.now()
  const del = db.prepare(`DELETE FROM staff_schedule_days WHERE id=?`)
  const tx = db.transaction(() => {
    for (const r of rows) {
      del.run(r.id)
      auditTimesheet(db, {
        storeUuid: input.storeUuid, entityType: 'schedule', entityId: `${r.staff_id}|${r.day}`,
        action: locked.has(String(r.day)) ? 'schedule.delete_locked' : 'schedule.delete',
        before: r, reason: reason || null, actor: input.by,
        after: { deleted: true, lockedPeriod: locked.get(String(r.day)) ?? null, lockedPeriods: [...lockedPeriods.values()].map((p: any) => String(p.period_key ?? '')) }, at: now,
      })
    }
  })
  tx()
  if (input.includeOverrides) {
    const days = [...new Set(rows.map((r) => String(r.day)))]
    const scopeAll = input.scope === 'day' || input.scope === 'month'
    const staffIds = [...new Set(rows.map((r) => Number(r.staff_id)))]
    const identities = new Set<string>()
    for (const sid of staffIds) {
      const sm = db.prepare(`SELECT evotor_employee_uuid AS uuid FROM staff_members WHERE id=?`).get(sid) as { uuid: string | null } | undefined
      identities.add(`staff:${sid}`)
      if (sm?.uuid) identities.add(sm.uuid)
    }
    const selectOverrides = db.prepare(`SELECT id FROM timesheet_actual_overrides WHERE store_uuid=? AND business_day=? AND status='active'`)
    const revertOne = db.prepare(`UPDATE timesheet_actual_overrides SET status='reverted', updated_at=? WHERE id=? AND status='active'`)
    for (const day of days) {
      const candidates = selectOverrides.all(input.storeUuid, day) as Array<{ id: number }>
      const ids = scopeAll
        ? candidates.map((x) => x.id)
        : candidates.filter((x) => {
            const o = db.prepare(`SELECT effective_employee_uuid, original_employee_uuid FROM timesheet_actual_overrides WHERE id=?`).get(x.id) as { effective_employee_uuid: string | null; original_employee_uuid: string | null } | undefined
            return Boolean(o && ((o.effective_employee_uuid && identities.has(o.effective_employee_uuid)) || (o.original_employee_uuid && identities.has(o.original_employee_uuid))))
          }).map((x) => x.id)
      let changed = 0
      for (const id of ids) changed += Number(revertOne.run(now, id).changes)
      if (changed > 0) auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'override', entityId: day, action: 'override.delete_for_plan_delete', after: { day, reverted: changed, overrideIds: ids }, reason: reason || null, actor: input.by, at: now })
    }
  }
  if (lockedPeriods.size) {
    reviseLockedPeriodSnapshots(db, input.storeUuid, [...lockedPeriods.values()], rows.map((r) => ({ staffId: Number(r.staff_id), day: String(r.day) })), reason, input.by)
  }
  return { ok: true, deleted: rows.length, lockedDays: [...locked.keys()], requiresReason: locked.size > 0 }
}

/** Удаляет фактическую смену (кассу/override/план-по-умолчанию) из табеля и расчёта. */
export function deleteActualShift(
  db: Database.Database,
  input: { storeUuid: string; day: string; staffId?: number | null; employeeUuid?: string | null; alsoPlan?: boolean; reason?: string | null; by: string },
) {
  if (!input.storeUuid || !validDay(input.day)) throw bad('storeUuid/day required', 400)
  assertWritable(db, input.storeUuid, input.day)
  if (approvedForDaySync(db, input.storeUuid, input.day)) throw bad('period_locked', 423)
  const now = Date.now()
  const identities = new Map<string, string | null>()
  if (input.staffId != null) {
    const s = activeStoreStaff(db, input.storeUuid, input.staffId)
    const id = employeeIdentity(s.id, s.uuid)
    identities.set(id, s.name)
  }
  if (input.employeeUuid) {
    const uuid = input.employeeUuid.trim()
    if (uuid) {
      const emp = employeesByUuidForStore(db, input.storeUuid, uuid)
      identities.set(uuid, emp?.name ?? identities.get(uuid) ?? null)
    }
  }
  if (!identities.size) throw bad('staffId or employeeUuid required', 400)
  const reason = (input.reason || '').trim() || 'Удаление фактической смены'
  const tx = db.transaction(() => {
    for (const [identity, name] of identities) {
      db.prepare(`
        INSERT INTO timesheet_fact_deletions(store_uuid, day, employee_uuid, employee_name, reason, deleted_by, created_at, updated_at)
        VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(store_uuid, day, employee_uuid) DO UPDATE SET
          employee_name=COALESCE(excluded.employee_name, timesheet_fact_deletions.employee_name),
          reason=excluded.reason, deleted_by=excluded.deleted_by, updated_at=excluded.updated_at
      `).run(input.storeUuid, input.day, identity, name, reason, input.by, now, now)
      try {
        db.prepare(`UPDATE timesheet_actual_overrides SET status='reverted', updated_at=? WHERE store_uuid=? AND business_day=? AND status='active' AND (effective_employee_uuid=? OR original_employee_uuid=?)`).run(now, input.storeUuid, input.day, identity, identity)
      } catch { /* */ }
    }
    let deletedPlan = 0
    if (input.alsoPlan && input.staffId != null) {
      const rows = db.prepare(`SELECT id FROM staff_schedule_days WHERE staff_id=? AND day=? AND (store_uuid=? OR store_uuid='')`).all(input.staffId, input.day, input.storeUuid) as Array<{ id: number }>
      const del = db.prepare(`DELETE FROM staff_schedule_days WHERE id=?`)
      for (const r of rows) deletedPlan += Number(del.run(r.id).changes)
    }
    auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'actual', entityId: `${input.day}|${[...identities.keys()].join(',')}`, action: 'actual.delete', before: { day: input.day, identities: [...identities.keys()], staffId: input.staffId ?? null }, after: { excluded: true, alsoPlan: Boolean(input.alsoPlan), deletedPlan }, reason, actor: input.by, at: now })
    return deletedPlan
  })
  const deletedPlan = tx()
  return { ok: true, excluded: [...identities.keys()], deletedPlan }
}

function employeesByUuidForStore(db: Database.Database, storeUuid: string, uuid: string): { id: number; name: string } | null {
  try {
    const row = db.prepare(`SELECT id, name FROM staff_members WHERE active=1 AND (evotor_employee_uuid=? OR ('staff:' || id)=?) AND (store_uuid=? OR id IN (SELECT staff_id FROM staff_store_links WHERE store_uuid=?))`).get(uuid, uuid, storeUuid, storeUuid) as { id: number; name: string } | undefined
    return row ?? null
  } catch { return null }
}

// ---------- Quick day-level replacement in the grid ----------

function activeStoreStaff(db: Database.Database, storeUuid: string, staffId: number) {
  const s = db.prepare(`SELECT id, name, evotor_employee_uuid AS uuid, store_uuid AS storeUuid, active FROM staff_members WHERE id=?`).get(staffId) as
    { id: number; name: string; uuid: string | null; storeUuid: string | null; active: number } | undefined
  if (!s || !s.active) throw bad('staff not found', 404)
  if (s.storeUuid && s.storeUuid !== storeUuid) {
    const linked = db.prepare(`SELECT 1 FROM staff_store_links WHERE staff_id=? AND store_uuid=?`).get(staffId, storeUuid)
    if (!linked) throw bad('staff belongs to another store', 400)
  }
  return s
}

export function replaceDayActual(
  db: Database.Database,
  input: {
    storeUuid: string; day: string; staffId: number; effectiveStaffId: number;
    minutesOverride?: number | null; mode?: 'all_day' | 'session'; sourceRef?: string | null; reason?: string | null; reasonCode?: string | null; reasonDetail?: string | null; createdBy: string
  },
) {
  if (!validDay(input.day)) throw bad('day must be YYYY-MM-DD', 400)
  assertWritable(db, input.storeUuid, input.day)
  if (approvedForDaySync(db, input.storeUuid, input.day)) throw bad('period_locked', 423)
  const selected = activeStoreStaff(db, input.storeUuid, input.staffId)
  const eff = activeStoreStaff(db, input.storeUuid, input.effectiveStaffId)
  const selectedIdentity = employeeIdentity(selected.id, selected.uuid)
  const mode = input.mode === 'session' ? 'session' : 'all_day'
  if (input.minutesOverride != null && (!Number.isFinite(Number(input.minutesOverride)) || Number(input.minutesOverride) < 0 || Number(input.minutesOverride) > 1440)) {
    throw bad('minutesOverride must be 0..1440', 400)
  }
  const reason = (input.reason?.trim() || (input.reasonCode === 'worked_under_other_login' ? 'Работал не под своим паролем' : input.reasonCode === 'employee_replacement' ? 'Менял сотрудника' : input.reasonCode === 'other' && input.reasonDetail?.trim() ? input.reasonDetail.trim() : 'Замена фактического сотрудника')).slice(0, 300)
  const month = input.day.slice(0, 7)
  const ts = buildTimesheet(db, { storeUuid: input.storeUuid, month })
  const dayRaw = ts.rawActual.filter((r) => r.day === input.day)
  const raw = mode === 'session'
    ? dayRaw.filter((r) => input.sourceRef && String(r.sourceRef ?? '') === String(input.sourceRef))
    : dayRaw.filter((r) => r.employeeUuid === selectedIdentity || r.rawEmployeeUuid === selectedIdentity || r.openUuid === selectedIdentity || r.closeUuid === selectedIdentity)
  const groups = new Map<string, { sourceKind: string; sourceRef: string | null; rawMinutes: number }>()
  for (const r of raw) {
    const key = `${r.sourceKind}|${r.sourceRef ?? ''}`
    const cur = groups.get(key) ?? { sourceKind: r.sourceKind, sourceRef: r.sourceRef ?? null, rawMinutes: 0 }
    cur.rawMinutes += Math.max(0, Number(r.minutes) || 0)
    groups.set(key, cur)
  }
  const created: number[] = []
  if (!groups.size) {
    if (mode === 'session' && input.sourceRef) throw bad('source session not found', 404)
    // No Evotor fact: manual effective fact. If hours are not provided, derive from the planned day.
    let minutes = input.minutesOverride != null ? Math.round(Number(input.minutesOverride)) : null
    if (minutes == null) {
      const p = ts.planned.find((x) => x.staffId === input.staffId && x.day === input.day)
      const a = p?.start ? parseHM(p.start) : null
      const b = p?.end ? parseHM(p.end) : null
      minutes = a != null && b != null && b > a ? b - a : 0
    }
    const r = saveOverride(db, {
      storeUuid: input.storeUuid, day: input.day, sourceKind: 'manual', sourceRef: null,
      originalEmployeeUuid: selectedIdentity, effectiveStaffId: eff.id, effectiveEmployeeUuid: employeeIdentity(eff.id, eff.uuid), effectiveEmployeeName: eff.name,
      minutesOverride: minutes, reason, reasonCode: input.reasonCode ?? null, reasonDetail: input.reasonDetail ?? null, createdBy: input.createdBy,
    })
    created.push(Number(r.override.id))
  } else {
    const list = [...groups.values()]
    const totalRaw = list.reduce((s, g) => s + g.rawMinutes, 0)
    let remaining = input.minutesOverride != null ? Math.round(Number(input.minutesOverride)) : null
    for (let i = 0; i < list.length; i++) {
      const g = list[i]
      let minutes: number | null = null
      if (remaining != null) {
        if (i === list.length - 1) minutes = Math.max(0, remaining)
        else {
          const share = totalRaw > 0 ? Math.round(Number(input.minutesOverride) * g.rawMinutes / totalRaw) : Math.round(Number(input.minutesOverride) / list.length)
          minutes = Math.min(Math.max(0, share), Math.max(0, remaining))
          remaining -= minutes
        }
      }
      const r = saveOverride(db, {
        storeUuid: input.storeUuid, day: input.day, sourceKind: g.sourceKind, sourceRef: g.sourceRef,
        originalEmployeeUuid: selectedIdentity, effectiveStaffId: eff.id, effectiveEmployeeUuid: employeeIdentity(eff.id, eff.uuid), effectiveEmployeeName: eff.name,
        minutesOverride: minutes, reason, reasonCode: input.reasonCode ?? null, reasonDetail: input.reasonDetail ?? null, createdBy: input.createdBy,
      })
      created.push(Number(r.override.id))
    }
  }
  return { ok: true, day: input.day, count: created.length, overrides: created }
}

export function matchDayActual(db: Database.Database, input: { storeUuid: string; day: string; sourceRef?: string | null; overrideId?: number | null; overrideIds?: number[] | null; by: string }) {
  if (!validDay(input.day)) throw bad('day must be YYYY-MM-DD', 400)
  assertWritable(db, input.storeUuid, input.day)
  if (approvedForDaySync(db, input.storeUuid, input.day)) throw bad('period_locked', 423)
  const now = Date.now()
  const params: unknown[] = [input.storeUuid, input.day]
  let where = `store_uuid=? AND business_day=? AND status='active'`
  const ids = (input.overrideIds ?? []).map(Number).filter((x) => Number.isInteger(x) && x > 0)
  if (ids.length) { where += ` AND id IN (${ids.map(() => '?').join(',')})`; params.push(...ids) }
  else if (input.overrideId) { where += ` AND id=?`; params.push(Number(input.overrideId)) }
  else if (input.sourceRef) { where += ` AND source_ref=?`; params.push(input.sourceRef) }
  const r = db.prepare(`UPDATE timesheet_actual_overrides SET status='reverted', updated_at=? WHERE ${where}`).run(now, ...params)
  auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'override', entityId: `${input.day}`, action: 'override.match', after: { day: input.day, count: Number(r.changes), sourceRef: input.sourceRef ?? null }, actor: input.by, at: now })
  return { ok: true, reverted: Number(r.changes) }
}

// ---------- Replacement approvals ----------

export type ReplacementApproval = {
  id: number
  day: string
  planStaffId: number
  factEmployeeUuid: string
  factEmployeeName: string | null
  status: string
  reasonCode: string | null
  reasonDetail: string | null
  approvedBy: string
  approvedAt: number
}

export function listReplacementApprovals(db: Database.Database, storeUuid: string, month: string) {
  const b = monthBounds(month)
  try {
    return (db.prepare(`
      SELECT id, day, plan_staff_id AS planStaffId, fact_employee_uuid AS factEmployeeUuid,
             fact_employee_name AS factEmployeeName, status, reason_code AS reasonCode,
             reason_detail AS reasonDetail, approved_by AS approvedBy, approved_at AS approvedAt
      FROM timesheet_replacement_approvals
      WHERE store_uuid=? AND day>=? AND day<=?
      ORDER BY day, id
    `).all(storeUuid, b.start, b.end) as ReplacementApproval[])
  } catch {
    return []
  }
}

export function approveReplacement(
  db: Database.Database,
  input: {
    storeUuid: string; day: string; planStaffId: number; factStaffId?: number | null
    factEmployeeUuid?: string | null; factEmployeeName?: string | null
    reasonCode?: string | null; reasonDetail?: string | null; by: string; now?: number
  },
) {
  if (!validDay(input.day)) throw bad('day must be YYYY-MM-DD', 400)
  const plan = activeStoreStaff(db, input.storeUuid, input.planStaffId)
  assertWritable(db, input.storeUuid, input.day)
  let factUuid = (input.factEmployeeUuid || '').trim()
  let factName = input.factEmployeeName?.trim() || null
  if (input.factStaffId) {
    const fact = activeStoreStaff(db, input.storeUuid, input.factStaffId)
    factUuid = employeeIdentity(fact.id, fact.uuid)
    factName = fact.name
  }
  if (!factUuid) throw bad('factEmployeeUuid or factStaffId required', 400)
  const planRow = db.prepare(`SELECT id FROM staff_schedule_days WHERE store_uuid=? AND staff_id=? AND day=?`).get(input.storeUuid, plan.id, input.day)
  if (!planRow) throw bad('plan_not_found', 404)
  const planIdentity = employeeIdentity(plan.id, plan.uuid)
  if (factUuid === planIdentity) throw bad('replacement_not_needed', 400)
  const month = input.day.slice(0, 7)
  const tsNow = buildTimesheet(db, { storeUuid: input.storeUuid, month })
  const candidate = tsNow.actual.find((a) => a.day === input.day && (a.employeeUuid === factUuid || a.rawEmployeeUuid === factUuid))
  const candidateRaw = tsNow.rawActual.find((a) => a.day === input.day && (a.employeeUuid === factUuid || a.rawEmployeeUuid === factUuid))
  if (!candidate && !candidateRaw) throw bad('replacement_not_found', 409)
  const now = input.now ?? Date.now()
  db.prepare(`
    INSERT INTO timesheet_replacement_approvals(
      store_uuid, day, plan_staff_id, fact_employee_uuid, fact_employee_name, status,
      reason_code, reason_detail, approved_by, approved_at, created_at, updated_at
    ) VALUES(?,?,?,?,?, 'approved', ?,?,?,?,?,?)
    ON CONFLICT(store_uuid, day, plan_staff_id, fact_employee_uuid) DO UPDATE SET
      fact_employee_name=excluded.fact_employee_name,
      status='approved',
      reason_code=excluded.reason_code,
      reason_detail=excluded.reason_detail,
      approved_by=excluded.approved_by,
      approved_at=excluded.approved_at,
      updated_at=excluded.updated_at
  `).run(
    input.storeUuid, input.day, plan.id, factUuid, factName,
    input.reasonCode ?? 'employee_replacement', input.reasonDetail ?? null,
    input.by, now, now, now,
  )
  auditTimesheet(db, {
    storeUuid: input.storeUuid, entityType: 'replacement_approval', entityId: `${input.day}|${plan.id}|${factUuid}`,
    action: 'replacement.approve', after: { day: input.day, planStaffId: plan.id, factEmployeeUuid: factUuid, factEmployeeName: factName },
    reason: input.reasonDetail ?? input.reasonCode ?? 'employee_replacement', actor: input.by, at: now,
  })
  return { ok: true, day: input.day, planStaffId: plan.id, factEmployeeUuid: factUuid, status: 'approved' }
}

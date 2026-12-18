import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { ensureEvotorDirectoryFresh } from '../../integrations/evotor/directorySync'
import { bad } from '../../lib/errors'
import {
  addDayEmployee, applyTemplate, approveReplacement, buildTimesheet, copyMonth, getShiftDefaults, setShiftDefaults, ensureAutoTemplate, getTemplateStatus, listOverrides, listReplacementApprovals, listTemplates, matchDayActual, monthBounds,
  deleteActualShift, deletePlan, overrideDay, previewApplyTemplate, publishMonth, replaceDayActual, revertOverride, saveOverride, saveTemplate, unpublishMonth, upsertTimesheet, validDay, validMonth,
} from './timesheet'
import {
  computePayroll, getPayroll, listPayRates, type PayrollPeriod,
} from './payroll'
import { applyPayRateChange, listPaySettings, previewPayRateChange, setDefaultPayRate } from './payRateChanges'
import {
  cancelDeduction, createDeduction, DEDUCTION_KINDS, listDeductions, updateDeduction,
} from './timesheetDeductions'
import { ensurePeriodRow, periodBoundsFor, periodKindFromPayroll } from './timesheetLocks'
import {
  closeMonthRollup, closePeriod, getPeriodById, listPeriods, periodExport, periodHistory, postPeriod, preflightPeriod, reopenPeriod,
} from './timesheetPeriods'
import { getHistoryJob, listHistoryJobs, runHistoryJob, startTimesheetHistoryJob } from './timesheetHistory'
import { auditTimesheet } from './timesheetAudit'
import { listActivePlainTokens } from '../../integrations/evotor/tokenStore'

function roleOf(c: unknown): string {
  return ((c as { get?: (k: string) => string }).get?.('adminRole') || 'owner')
}
function requireStore(storeUuid: string | undefined): string {
  const s = (storeUuid || '').trim()
  if (!s) throw bad('storeUuid required', 400)
  return s
}
function csvCell(v: unknown): string {
  const s = v == null ? '' : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
function csvResponse(filename: string, headers: string[], rows: unknown[][]): Response {
  const text = '\uFEFF' + [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
  return new Response(text, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`,
    },
  })
}

const updateSchema = z.object({
  staffId: z.number().int(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.string().min(1).max(32),
  start: z.string().max(8).nullable().optional(),
  end: z.string().max(8).nullable().optional(),
  label: z.string().max(120).nullable().optional(),
})
const templateDaySchema = z.object({
  weekday: z.number().int().min(0).max(6),
  status: z.enum(['work', 'off']),
  start: z.string().max(8).nullable().optional(),
  end: z.string().max(8).nullable().optional(),
})

function applyClosedPeriodNames(target: any, old: any) {
  const byId = new Map<string, string>()
  const byUuid = new Map<string, string>()
  for (const e of (old?.employees ?? [])) {
    if (e?.name) {
      if (e.id != null) byId.set(String(e.id), String(e.name))
      if (e.evotorEmployeeUuid) byUuid.set(String(e.evotorEmployeeUuid), String(e.name))
    }
  }
  const nameFor = (staffId: unknown, uuid: unknown): string | undefined => {
    if (staffId != null && byId.has(String(staffId))) return byId.get(String(staffId))
    if (uuid) return byUuid.get(String(uuid))
    return undefined
  }
  if (Array.isArray(target.employees)) target.employees = target.employees.map((e: any) => ({ ...e, name: nameFor(e.id, e.evotorEmployeeUuid) ?? e.name }))
  if (Array.isArray(target.planned)) target.planned = target.planned.map((p: any) => ({ ...p, employeeName: nameFor(p.staffId, p.evotorEmployeeUuid) ?? p.employeeName }))
  if (Array.isArray(target.reconciliation)) target.reconciliation = target.reconciliation.map((r: any) => ({ ...r, employeeName: nameFor(r.staffId, r.evotorEmployeeUuid) ?? r.employeeName }))
  for (const key of ['actual', 'rawActual']) {
    if (Array.isArray(target[key])) target[key] = target[key].map((a: any) => ({ ...a, employeeName: nameFor(null, a.employeeUuid) ?? a.employeeName }))
  }
}

type DurationInput = { minutesOverride?: number | null; hours?: number | null; minutes?: number | null }
function durationMinutesOf(p: DurationInput): number | null | undefined {
  if (p.minutesOverride !== undefined) return p.minutesOverride
  if (p.hours !== undefined || p.minutes !== undefined) return (Number(p.hours ?? 0) * 60) + Number(p.minutes ?? 0)
  return undefined
}

export const staffTimesheetAdminRoutes = new Hono()
  .get('/timesheet', async (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    await ensureEvotorDirectoryFresh(db).catch(() => null)
    const month = c.req.query('month') || ''
    if (!validMonth(month)) throw bad('month must be YYYY-MM', 400)
    const staffIdRaw = Number(c.req.query('staffId') || 0)
    const kindRaw = c.req.query('kind') || 'month'
    const kind = kindRaw === 'half_1' || kindRaw === 'half_2' ? kindRaw : 'month'
    try { ensureAutoTemplate(db, { storeUuid, month }) } catch { /* auto apply must not break GET */ }
    const period = ensurePeriodRow(db, storeUuid, month, kind)
    const p1 = ensurePeriodRow(db, storeUuid, month, 'half_1')
    const p2 = ensurePeriodRow(db, storeUuid, month, 'half_2')
    const pm = ensurePeriodRow(db, storeUuid, month, 'month')
    const monthReopened = pm.status === 'reopened'
    const halfLocked = (p: { status: string }) => !monthReopened && ['closed', 'posted'].includes(p.status)
    const live = buildTimesheet(db, { storeUuid, month, staffId: staffIdRaw > 0 ? staffIdRaw : null })
    const ts: any = live
    let fromSnapshot = false
    if (['closed', 'posted'].includes(period.status) && period.current_snapshot_id) {
      const snap = db.prepare(`SELECT payload_json FROM timesheet_period_snapshots WHERE id=?`).get(period.current_snapshot_id) as { payload_json: string } | undefined
      if (snap) {
        try {
          const parsed = JSON.parse(snap.payload_json) as { timesheet?: any }
          if (parsed.timesheet) { applyClosedPeriodNames(ts, parsed.timesheet); fromSnapshot = true }
        } catch { /* ignore malformed old snapshot */ }
      }
    }
    let sync = { lastSyncedAt: null as number | null, employees: 0, devices: 0 }
    try {
      const e = db.prepare(`SELECT COUNT(*) AS n, MAX(updated_at) AS at FROM evotor_employees`).get() as { n: number; at: number | null }
      const d = db.prepare(`SELECT COUNT(*) AS n FROM evotor_devices`).get() as { n: number }
      sync = { lastSyncedAt: e.at, employees: Number(e.n), devices: Number(d.n) }
    } catch { /* optional */ }
    let alerts: unknown[] = []
    try { alerts = db.prepare(`SELECT * FROM timesheet_period_alerts WHERE period_id=? AND resolved_at IS NULL ORDER BY detected_at DESC`).all(period.id) }
    catch { /* optional */ }
    return c.json({
      ok: true, ...ts, fromSnapshot, sync, alerts, replacementApprovals: listReplacementApprovals(db, storeUuid, month), shiftDefaults: getShiftDefaults(db, storeUuid),
      templateStatus: getTemplateStatus(db, storeUuid, month),
      periods: {
        half_1: { id: p1.id, key: p1.period_key, kind: p1.kind, start: p1.period_start, end: p1.period_end, status: p1.status, revision: p1.revision, locked: halfLocked(p1) },
        half_2: { id: p2.id, key: p2.period_key, kind: p2.kind, start: p2.period_start, end: p2.period_end, status: p2.status, revision: p2.revision, locked: halfLocked(p2) },
        month: { id: pm.id, key: pm.period_key, kind: pm.kind, start: pm.period_start, end: pm.period_end, status: pm.status, revision: pm.revision, locked: ['closed', 'posted'].includes(pm.status) },
      },
      period: {
        id: period.id, key: period.period_key, kind: period.kind, start: period.period_start, end: period.period_end,
        status: period.status, revision: period.revision, locked: ['closed', 'posted'].includes(period.status),
        closedAt: period.closed_at, postedAt: period.posted_at, currentSnapshotId: period.current_snapshot_id,
      },
    })
  })
  .post('/timesheet/plan/delete',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/),
      scope: z.enum(['cell', 'day', 'employee_month', 'month']),
      staffId: z.number().int().nullable().optional(), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      reason: z.string().max(500).nullable().optional(),
      includeOverrides: z.boolean().optional(),
    })),
    (c) => c.json(deletePlan(db, { ...c.req.valid('json'), by: roleOf(c) })))
  .get('/timesheet/day', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    const day = c.req.query('day') || ''
    if (!validDay(day)) throw bad('day must be YYYY-MM-DD', 400)
    const ts = buildTimesheet(db, { storeUuid, month: day.slice(0, 7) })
    const reconciliation = ts.reconciliation.filter((r) => r.day === day)
    return c.json({ ok: true, day, storeUuid, timezone: ts.timezone, reconciliation, actual: ts.actual.filter((a) => a.day === day), rawActual: ts.rawActual.filter((a) => a.day === day) })
  })
  .put('/timesheet',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80),
      updates: z.array(updateSchema).min(1).max(500),
      updatedBy: z.string().max(80).optional(),
    })),
    (c) => {
      const p = c.req.valid('json')
      const by = p.updatedBy || roleOf(c)
      const r = upsertTimesheet(db, { storeUuid: p.storeUuid, updates: p.updates, updatedBy: by })
      return c.json(r)
    })
  .post('/timesheet/publish',
    zValidator('json', z.object({ storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/) })),
    (c) => {
      const p = c.req.valid('json')
      return c.json(publishMonth(db, p.storeUuid, p.month, roleOf(c)))
    })
  .post('/timesheet/unpublish',
    zValidator('json', z.object({ storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/) })),
    (c) => {
      const p = c.req.valid('json')
      return c.json(unpublishMonth(db, p.storeUuid, p.month))
    })
  .post('/timesheet/copy',
    zValidator('json', z.object({ storeUuid: z.string().min(1).max(80), fromMonth: z.string().regex(/^\d{4}-\d{2}$/), toMonth: z.string().regex(/^\d{4}-\d{2}$/) })),
    (c) => {
      const p = c.req.valid('json')
      return c.json(copyMonth(db, { ...p, by: roleOf(c) }))
    })
  .get('/timesheet/actual', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    const month = c.req.query('month') || ''
    if (!validMonth(month)) throw bad('month must be YYYY-MM', 400)
    const b = monthBounds(month)
    const ts = buildTimesheet(db, { storeUuid, month })
    return c.json({
      ok: true, month, storeUuid,
      overrides: listOverrides(db, storeUuid, b.start, b.end),
      rawActual: ts.rawActual, actual: ts.actual,
    })
  })
  .get('/timesheet/export', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    const month = c.req.query('month') || ''
    if (!validMonth(month)) throw bad('month must be YYYY-MM', 400)
    const ts = buildTimesheet(db, { storeUuid, month })
    if (c.req.query('format') === 'csv') {
      const rows = ts.reconciliation.map((r) => [
        r.day, r.employeeName, r.planStatus ?? '', r.plannedStart ?? '', r.plannedEnd ?? '',
        r.match, r.plannedMinutes, r.rawMinutes, r.actualMinutes, r.overrideMinutes,
        r.warnings.join('; '),
      ])
      return csvResponse(`timesheet-${storeUuid}-${month}.csv`, [
        'День', 'Сотрудник', 'План', 'Начало плана', 'Конец плана', 'Статус', 'План мин',
        'Факт Эвотор мин', 'В расчёте мин', 'Корректировка мин', 'Предупреждения',
      ], rows)
    }
    return c.json({ ok: true, ...ts })
  })
  .post('/timesheet/actual/delete',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80),
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      staffId: z.number().int().nullable().optional(),
      employeeUuid: z.string().max(120).nullable().optional(),
      alsoPlan: z.boolean().optional(),
      reason: z.string().max(300).nullable().optional(),
    })),
    (c) => c.json(deleteActualShift(db, { ...c.req.valid('json'), by: roleOf(c) })))
  .post('/timesheet/actual/override',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80),
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      sourceKind: z.enum(['cash_shift', 'sales_docs', 'manual', 'hours', 'manual_fact', 'plan']).default('manual'),
      sourceRef: z.string().max(160).nullable().optional(),
      effectiveStaffId: z.number().int().nullable().optional(),
      effectiveEmployeeUuid: z.string().max(120).nullable().optional(),
      effectiveEmployeeName: z.string().max(160).nullable().optional(),
      minutesOverride: z.number().int().min(0).max(1440).nullable().optional(),
      hours: z.number().int().min(0).max(24).optional(),
      minutes: z.number().int().min(0).max(59).optional(),
      startedAt: z.number().int().nullable().optional(),
      endedAt: z.number().int().nullable().optional(),
      payrollInclude: z.boolean().optional(),
      reason: z.string().max(300).optional(),
      reasonCode: z.enum(['worked_under_other_login', 'employee_replacement', 'other']).nullable().optional(),
      reasonDetail: z.string().max(300).nullable().optional(),
    })),
    (c) => {
      const p = c.req.valid('json')
      const r = saveOverride(db, { ...p, minutesOverride: durationMinutesOf(p), createdBy: roleOf(c) })
      return c.json(r)
    })
  .patch('/timesheet/actual/override/:id',
    zValidator('json', z.object({
      effectiveStaffId: z.number().int().nullable().optional(),
      effectiveEmployeeUuid: z.string().max(120).nullable().optional(),
      minutesOverride: z.number().int().min(0).max(1440).nullable().optional(),
      hours: z.number().int().min(0).max(24).optional(),
      minutes: z.number().int().min(0).max(59).optional(),
      startedAt: z.number().int().nullable().optional(),
      endedAt: z.number().int().nullable().optional(),
      payrollInclude: z.boolean().optional(),
      reason: z.string().max(300).optional(),
      reasonCode: z.enum(['worked_under_other_login', 'employee_replacement', 'other']).nullable().optional(),
      reasonDetail: z.string().max(300).nullable().optional(),
    })),
    (c) => {
      const id = Number(c.req.param('id'))
      const cur = db.prepare(`SELECT * FROM timesheet_actual_overrides WHERE id=?`).get(id) as Record<string, unknown> | undefined
      if (!cur) throw bad('override not found', 404)
      const p = c.req.valid('json')
      const r = saveOverride(db, {
        storeUuid: String(cur.store_uuid), day: String(cur.business_day),
        sourceKind: String(cur.source_kind), sourceRef: (cur.source_ref as string | null) ?? null,
        effectiveStaffId: p.effectiveStaffId ?? null,
        effectiveEmployeeUuid: p.effectiveEmployeeUuid ?? (cur.effective_employee_uuid as string | null),
        effectiveEmployeeName: (cur.effective_employee_name as string | null),
        minutesOverride: p.minutesOverride !== undefined || p.hours !== undefined || p.minutes !== undefined ? durationMinutesOf(p) : (cur.minutes_override as number | null),
        startedAt: p.startedAt !== undefined ? p.startedAt : (cur.started_at as number | null),
        endedAt: p.endedAt !== undefined ? p.endedAt : (cur.ended_at as number | null),
        payrollInclude: p.payrollInclude !== undefined ? p.payrollInclude : Number(cur.payroll_include) !== 0,
        reason: p.reason ?? String(cur.reason ?? ''),
        reasonCode: p.reasonCode ?? null,
        reasonDetail: p.reasonDetail ?? null,
        createdBy: roleOf(c),
      })
      return c.json(r)
    })
  .post('/timesheet/actual/override/:id/revert', (c) => {
    const id = Number(c.req.param('id'))
    const cur = db.prepare(`SELECT store_uuid, business_day FROM timesheet_actual_overrides WHERE id=?`).get(id) as { store_uuid: string; business_day: string } | undefined
    if (!cur) throw bad('override not found', 404)
    return c.json(revertOverride(db, id, roleOf(c)))
  })
  .get('/timesheet/templates', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    return c.json({ templates: listTemplates(db, storeUuid) })
  })
  .post('/timesheet/templates',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), name: z.string().min(1).max(120),
      isDefault: z.boolean().optional(), workdayStart: z.string().max(5).nullable().optional(), workdayEnd: z.string().max(5).nullable().optional(),
      autoApply: z.boolean().optional(), days: z.array(templateDaySchema).max(7),
    })),
    (c) => {
      const p = c.req.valid('json')
      return c.json(saveTemplate(db, p))
    })
  .put('/timesheet/templates/:id',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), name: z.string().min(1).max(120),
      isDefault: z.boolean().optional(), workdayStart: z.string().max(5).nullable().optional(), workdayEnd: z.string().max(5).nullable().optional(),
      autoApply: z.boolean().optional(), days: z.array(templateDaySchema).max(7),
    })),
    (c) => c.json(saveTemplate(db, { ...c.req.valid('json'), id: Number(c.req.param('id')) })))
  .post('/timesheet/apply-template',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/),
      templateId: z.number().int(), staffIds: z.array(z.number().int()).optional(), overwrite: z.boolean().optional(),
      mode: z.enum(['empty', 'template', 'all']).optional(),
    })),
    (c) => {
      const p = c.req.valid('json')
      return c.json(applyTemplate(db, { ...p, by: roleOf(c) }))
    })
  .get('/timesheet/templates/status', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    const month = c.req.query('month') || ''
    if (!validMonth(month)) throw bad('month must be YYYY-MM', 400)
    return c.json({ ok: true, ...getTemplateStatus(db, storeUuid, month) })
  })
  .post('/timesheet/templates/:id/apply-preview',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/),
      mode: z.enum(['empty', 'template', 'all']).optional(), staffIds: z.array(z.number().int()).optional(),
    })),
    (c) => c.json(previewApplyTemplate(db, { ...c.req.valid('json'), templateId: Number(c.req.param('id')) })))
  .post('/timesheet/templates/:id/apply',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/),
      mode: z.enum(['empty', 'template', 'all']).optional(), staffIds: z.array(z.number().int()).optional(),
    })),
    (c) => c.json(applyTemplate(db, { ...c.req.valid('json'), templateId: Number(c.req.param('id')), by: roleOf(c) })))
  .post('/timesheet/day-override',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/),
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      mode: z.enum(['off', 'short', 'work']),
      start: z.string().max(5).nullable().optional(), end: z.string().max(5).nullable().optional(),
      reason: z.string().max(300).optional(),
    })),
    (c) => c.json(overrideDay(db, { ...c.req.valid('json'), by: roleOf(c) })))
  .get('/pay-rates', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    const staffId = Number(c.req.query('staffId') || 0)
    return c.json({ rates: listPayRates(db, storeUuid, staffId > 0 ? staffId : null) })
  })
  .put('/staff/:id/pay-rate',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), hourlyRateKop: z.number().int().min(1).max(100_000_000),
      effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      mode: z.enum(['from_date', 'from_period_start', 'from_open_payroll_start']).optional(),
      periodStartKind: z.string().max(20).optional(),
      confirm: z.boolean().optional(),
      reason: z.string().max(500).optional(),
    })),
    (c) => {
      const p = c.req.valid('json')
      const effectiveDate = p.effectiveDate || p.effectiveFrom || ''
      if (!validDay(effectiveDate)) throw bad('effectiveDate must be YYYY-MM-DD', 400)
      return c.json(applyPayRateChange(db, {
        storeUuid: p.storeUuid, staffId: Number(c.req.param('id')), hourlyRateKop: p.hourlyRateKop,
        effectiveDate, mode: p.mode, periodStartKind: p.periodStartKind, confirm: p.confirm, reason: p.reason, by: roleOf(c),
      }))
    })
  .get('/payroll', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    const month = c.req.query('month') || ''
    if (!validMonth(month)) throw bad('month must be YYYY-MM', 400)
    const period = (c.req.query('period') || '1') as PayrollPeriod
    const data = getPayroll(db, { storeUuid, month, period })
    if (c.req.query('format') === 'csv') {
      const payrollRows = data.rows as Array<{
        employeeName: string; plannedMinutes: number; rawActualMinutes: number; overrideMinutes: number;
        effectiveMinutes: number; hourlyRateKop: number | null; amountKop: number | null;
        grossAmountKop?: number | null; deductionsKop?: number; netAmountKop?: number | null; warnings: string[];
      }>
      const rows = payrollRows.map((r) => [
        r.employeeName, r.plannedMinutes, r.rawActualMinutes, r.overrideMinutes, r.effectiveMinutes,
        r.hourlyRateKop ?? '', r.grossAmountKop ?? r.amountKop ?? '', r.deductionsKop ?? 0,
        r.netAmountKop ?? r.amountKop ?? '', r.warnings.join('; '),
      ])
      return csvResponse(`payroll-${storeUuid}-${data.periodKey}.csv`, [
        'Сотрудник', 'План мин', 'Факт Эвотор мин', 'Корректировка мин', 'В расчёте мин',
        'Ставка коп/час', 'Начислено коп', 'Удержания коп', 'К выплате коп', 'Предупреждения',
      ], rows)
    }
    return c.json({ ok: true, ...data })
  })
  .post('/payroll/approve',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/),
      period: z.enum(['1', '2', 'all']).default('1'), acceptWarnings: z.array(z.string()).optional(),
    })),
    (c) => {
      const p = c.req.valid('json')
      const kind = periodKindFromPayroll(p.period)
      return c.json({ ...closePeriod(db, {
        storeUuid: p.storeUuid, month: p.month, kind, actor: roleOf(c), actorRole: roleOf(c), acceptWarnings: p.acceptWarnings,
      }) })
    })
  .post('/payroll/reopen',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/), period: z.enum(['1', '2', 'all']).default('1'),
      reason: z.string().max(500).optional(), confirmation: z.string().max(32).optional(), reopenSecret: z.string().optional(),
    })),
    (c) => {
      const p = c.req.valid('json')
      const kind = periodKindFromPayroll(p.period)
      const key = periodBoundsFor(p.month, kind).key
      const row = db.prepare(`SELECT id FROM timesheet_periods WHERE store_uuid=? AND period_key=?`).get(p.storeUuid, key) as { id: number } | undefined
      if (!row) throw bad(`period_not_found:${key}`, 404)
      return c.json({ ...reopenPeriod(db, {
        periodId: row.id, reason: p.reason, confirmation: p.confirmation, reopenSecret: p.reopenSecret,
        actor: roleOf(c), actorRole: roleOf(c),
      }) })
    })

  .get('/timesheet/periods', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    const year = Number(c.req.query('year') || new Date().getFullYear())
    return c.json({ ok: true, periods: listPeriods(db, storeUuid, year) })
  })
  .get('/timesheet/periods/preflight', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    const month = c.req.query('month') || ''
    if (!validMonth(month)) throw bad('month must be YYYY-MM', 400)
    const kindRaw = c.req.query('kind') || 'month'
    const kind = kindRaw === 'half_1' || kindRaw === 'half_2' ? kindRaw : 'month'
    const period = ensurePeriodRow(db, storeUuid, month, kind)
    return c.json({ ok: true, period, ...preflightPeriod(db, period) })
  })
  .post('/timesheet/periods/close-month',
    zValidator('json', z.object({ storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/) })),
    (c) => {
      const p = c.req.valid('json')
      const role = roleOf(c)
      return c.json(closeMonthRollup(db, { storeUuid: p.storeUuid, month: p.month, actor: role, actorRole: role }))
    })
  .post('/timesheet/periods/close',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/),
      kind: z.enum(['half_1', 'half_2', 'month']).default('month'), acceptWarnings: z.array(z.string()).optional(),
    })),
    (c) => {
      const role = roleOf(c)
      if (!['owner', 'manager'].includes(role)) throw bad('Insufficient role', 403)
      const p = c.req.valid('json')
      return c.json(closePeriod(db, { storeUuid: p.storeUuid, month: p.month, kind: p.kind, actor: role, actorRole: role, acceptWarnings: p.acceptWarnings }))
    })
  .get('/timesheet/periods/:id', (c) => {
    const id = Number(c.req.param('id'))
    const p = getPeriodById(db, id)
    if (!p) throw bad('period not found', 404)
    return c.json({ ok: true, period: p, history: periodHistory(db, id) })
  })
  .get('/timesheet/periods/:id/history', (c) => {
    const id = Number(c.req.param('id'))
    return c.json({ ok: true, ...periodHistory(db, id) })
  })
  .post('/timesheet/periods/:id/post',
    zValidator('json', z.object({ format: z.enum(['xlsx', 'csv', 'json', 't13']).default('xlsx') })),
    (c) => {
      const role = roleOf(c)
      if (!['owner', 'manager'].includes(role)) throw bad('Insufficient role', 403)
      const id = Number(c.req.param('id'))
      return c.json(postPeriod(db, { periodId: id, actor: role, actorRole: role, format: c.req.valid('json').format }))
    })
  .post('/timesheet/periods/:id/reopen',
    zValidator('json', z.object({
      reason: z.string().max(500).optional(), confirmation: z.string().max(32).optional(), reopenSecret: z.string().max(200).optional(),
    }).optional()),
    (c) => {
      const role = roleOf(c)
      const p = c.req.valid('json')
      return c.json(reopenPeriod(db, { periodId: Number(c.req.param('id')), reason: p?.reason, confirmation: p?.confirmation, actor: role, actorRole: role }))
    })
  .get('/timesheet/periods/:id/export', (c) => {
    const id = Number(c.req.param('id'))
    const raw = (c.req.query('format') || 'xlsx') as 'xlsx' | 'csv' | 'json' | 't13'
    const format = ['xlsx', 'csv', 'json', 't13'].includes(raw) ? raw : 'xlsx'
    const out = periodExport(db, id, format)
    return new Response(out.buffer as BodyInit, {
      status: 200,
      headers: {
        'Content-Type': out.contentType,
        'Content-Disposition': `attachment; filename="${out.filename.replace(/[^\w.-]/g, '_')}"`,
      },
    })
  })
  .get('/timesheet/audit', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    const periodKey = c.req.query('periodKey') || null
    const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') || 100)))
    const rows = db.prepare(`SELECT * FROM timesheet_audit_log WHERE store_uuid=? ${periodKey ? 'AND period_key=?' : ''} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(...(periodKey ? [storeUuid, periodKey, limit] : [storeUuid, limit]))
    return c.json({ ok: true, audit: rows })
  })
  .get('/pay-settings', async (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    await ensureEvotorDirectoryFresh(db).catch(() => null)
    return c.json({ ok: true, ...listPaySettings(db, storeUuid) })
  })
  .put('/pay-settings/default-rate',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80),
      defaultHourlyRateKop: z.number().int().min(1).max(100_000_000).nullable(),
    })),
    (c) => {
      const p = c.req.valid('json')
      return c.json(setDefaultPayRate(db, { ...p, by: roleOf(c) }))
    })
  .post('/pay-rates/preview-change',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), staffId: z.number().int(),
      hourlyRateKop: z.number().int().min(1).max(100_000_000),
      effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      mode: z.enum(['from_date', 'from_period_start', 'from_open_payroll_start']).default('from_date'),
      periodStartKind: z.string().max(20).optional(),
    })),
    (c) => c.json(previewPayRateChange(db, c.req.valid('json'))))
  .get('/timesheet/deductions', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    const month = (c.req.query('month') || '').trim() || null
    const staffId = Number(c.req.query('staffId') || 0)
    const status = (c.req.query('status') || '').trim() || null
    return c.json({ ok: true, ...listDeductions(db, { storeUuid, month, staffId: staffId > 0 ? staffId : null, status }) })
  })
  .post('/timesheet/deductions',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), staffId: z.number().int(),
      amountKopecks: z.number().int().min(1).max(100_000_000).optional(),
      amountKop: z.number().int().min(1).max(100_000_000).optional(),
      kind: z.enum(['fine', 'depremirovanie', 'material_damage', 'other']),
      reason: z.string().min(3).max(500), basisDoc: z.string().max(300).nullable().optional(),
      businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      targetPeriodKey: z.string().max(20).nullable().optional(),
      employeeAckAt: z.number().int().nullable().optional(),
    })),
    (c) => {
      const p = c.req.valid('json')
      const amountKop = p.amountKopecks ?? p.amountKop
      if (!amountKop) throw bad('amountKopecks required', 400)
      return c.json(createDeduction(db, { ...p, amountKop, by: roleOf(c) }))
    })
  .patch('/timesheet/deductions/:id',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80),
      amountKopecks: z.number().int().min(1).max(100_000_000).optional(),
      amountKop: z.number().int().min(1).max(100_000_000).optional(),
      kind: z.enum(['fine', 'depremirovanie', 'material_damage', 'other']).optional(),
      reason: z.string().min(3).max(500).optional(), basisDoc: z.string().max(300).nullable().optional(),
      businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      targetPeriodKey: z.string().max(20).nullable().optional(),
      employeeAckAt: z.number().int().nullable().optional(),
    })),
    (c) => {
      const p = c.req.valid('json')
      const patch = {
        ...p,
        amountKop: p.amountKopecks ?? p.amountKop,
        by: roleOf(c),
      }
      return c.json(updateDeduction(db, Number(c.req.param('id')), patch))
    })
  .post('/timesheet/deductions/:id/cancel',
    zValidator('json', z.object({ storeUuid: z.string().min(1).max(80), reason: z.string().min(3).max(500) })),
    (c) => {
      const p = c.req.valid('json')
      return c.json(cancelDeduction(db, Number(c.req.param('id')), { ...p, by: roleOf(c) }))
    })
  .post('/timesheet/day/employees',
 zValidator('json', z.object({
   storeUuid: z.string().min(1).max(80),
   day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
   staffId: z.number().int(),
   start: z.string().regex(/^\d{2}:\d{2}$/),
   end: z.string().regex(/^\d{2}:\d{2}$/),
   label: z.string().max(120).nullable().optional(),
   tag: z.string().max(120).nullable().optional(),
   mode: z.enum(['full', 'peak', 'custom']).optional(),
 })),
 (c) => {
   const p = c.req.valid('json')
   const r = addDayEmployee(db, { ...p, by: roleOf(c) })
   if (!r.ok) throw bad('staff_day_exists', 409)
   return c.json(r)
 })
 .get('/timesheet/shift-defaults', (c) => c.json({ ok: true, ...getShiftDefaults(db, requireStore(c.req.query('storeUuid'))) }))
 .put('/timesheet/shift-defaults', zValidator('json', z.object({ storeUuid: z.string().min(1).max(80), peakStart: z.string().regex(/^\d{2}:\d{2}$/), peakEnd: z.string().regex(/^\d{2}:\d{2}$/) })), (c) => c.json(setShiftDefaults(db, c.req.valid('json').storeUuid, c.req.valid('json'))))
 .post('/timesheet/actual/approve-replacement',
 zValidator('json', z.object({
   storeUuid: z.string().min(1).max(80),
   day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
   planStaffId: z.number().int(),
   factStaffId: z.number().int().nullable().optional(),
   factEmployeeUuid: z.string().max(160).nullable().optional(),
   factEmployeeName: z.string().max(160).nullable().optional(),
   reasonCode: z.string().max(64).nullable().optional(),
   reasonDetail: z.string().max(300).nullable().optional(),
 })),
 (c) => c.json(approveReplacement(db, { ...c.req.valid('json'), by: roleOf(c) })))
 .post('/timesheet/month/reset',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80),
      month: z.string().regex(/^\d{4}-\d{2}$/),
      reason: z.string().max(500).nullable().optional(),
    })),
    (c) => {
      const p = c.req.valid('json')
      const period = db.prepare(`SELECT status FROM timesheet_periods WHERE store_uuid=? AND period_key=?`).get(p.storeUuid, p.month) as { status?: string } | undefined
      if (period?.status === 'posted') throw bad('month_posted', 409)
      if (period?.status === 'closed' && (!p.reason || p.reason.trim().length < 3)) throw bad('deletion_requires_reason', 400)
      if (!listActivePlainTokens(db).length) throw bad('evotor_token_not_configured', 503)
      const running = db.prepare(`SELECT id FROM timesheet_history_jobs WHERE status IN ('queued','running') AND (store_uuid=? OR store_uuid IS NULL) LIMIT 1`).get(p.storeUuid)
      if (running) throw bad('history_job_running', 409)
      const b = monthBounds(p.month)
      const del = deletePlan(db, { storeUuid: p.storeUuid, month: p.month, scope: 'month', reason: p.reason ?? null, includeOverrides: false, by: roleOf(c) })
      const now = Date.now()
      const rev = db.prepare(`UPDATE timesheet_actual_overrides SET status='reverted', updated_at=? WHERE store_uuid=? AND business_day>=? AND business_day<=? AND status='active'`)
        .run(now, p.storeUuid, b.start, b.end)
      const overridesCleared = Number(rev.changes)
      let deletionsCleared = 0
      try { deletionsCleared = Number(db.prepare(`DELETE FROM timesheet_fact_deletions WHERE store_uuid=? AND day>=? AND day<=?`).run(p.storeUuid, b.start, b.end).changes) } catch { /* */ }
      if (overridesCleared > 0) auditTimesheet(db, { storeUuid: p.storeUuid, entityType: 'override', entityId: p.month, action: 'override.month_reset', after: { month: p.month, reverted: overridesCleared }, reason: p.reason ?? null, actor: roleOf(c), at: now })
      const job = startTimesheetHistoryJob(db, { storeUuid: p.storeUuid, all: false, from: b.start, to: b.end, actor: roleOf(c) })
      void runHistoryJob(db, job.id).catch(() => {
        try {
          db.prepare(`UPDATE timesheet_history_jobs SET status='failed', error_text=?, finished_at=?, updated_at=? WHERE id=?`)
            .run('history job failed', Date.now(), Date.now(), job.id)
        } catch { /* ignore */ }
      })
      return c.json({ ok: true, deleted: del.deleted, overridesCleared, deletionsCleared, job })
    })
  .post('/timesheet/history/refresh',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80).nullable().optional(),
      all: z.boolean().optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    })),
    (c) => {
      const p = c.req.valid('json')
      const job = startTimesheetHistoryJob(db, {
        storeUuid: p.storeUuid ?? null, all: p.all === true, from: p.from ?? null, to: p.to ?? null, actor: roleOf(c),
      })
      void runHistoryJob(db, job.id).catch(() => {
        try {
          db.prepare(`UPDATE timesheet_history_jobs SET status='failed', error_text=?, finished_at=?, updated_at=? WHERE id=?`)
            .run('history job failed', Date.now(), Date.now(), job.id)
        } catch { /* ignore */ }
      })
      return c.json({ ok: true, job })
    })
  .get('/timesheet/history/jobs', (c) => {
    const limit = Math.min(50, Math.max(1, Number(c.req.query('limit') || 20)))
    return c.json({ ok: true, jobs: listHistoryJobs(db, limit) })
  })
  .get('/timesheet/history/jobs/:id', (c) => {
    const job = getHistoryJob(db, Number(c.req.param('id')))
    if (!job) throw bad('history job not found', 404)
    return c.json({ ok: true, job })
  })
  .post('/timesheet/actual/replace',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80),
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      staffId: z.number().int(), effectiveStaffId: z.number().int(),
      minutesOverride: z.number().int().min(0).max(1440).nullable().optional(),
      hours: z.number().int().min(0).max(24).optional(),
      minutes: z.number().int().min(0).max(59).optional(),
      mode: z.enum(['all_day', 'session']).optional(),
      sourceRef: z.string().max(200).nullable().optional(),
      reason: z.string().max(300).optional(),
      reasonCode: z.enum(['worked_under_other_login', 'employee_replacement', 'other']).nullable().optional(),
      reasonDetail: z.string().max(300).nullable().optional(),
    })),
    (c) => { const p = c.req.valid('json'); return c.json(replaceDayActual(db, { ...p, minutesOverride: durationMinutesOf(p), createdBy: roleOf(c) })) })
  .post('/timesheet/actual/match',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      sourceRef: z.string().max(200).nullable().optional(),
      overrideId: z.number().int().positive().nullable().optional(),
      overrideIds: z.array(z.number().int().positive()).max(100).nullable().optional(),
    })),
    (c) => c.json(matchDayActual(db, { ...c.req.valid('json'), by: roleOf(c) })))

import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import {
  applyTemplate, buildTimesheet, copyMonth, listOverrides, listTemplates, monthBounds,
  publishMonth, revertOverride, saveOverride, saveTemplate, unpublishMonth, upsertTimesheet, validDay, validMonth,
} from './timesheet'
import {
  approvePayroll, computePayroll, getPayroll, listPayRates, reopenPayroll, savePayRate, type PayrollPeriod,
} from './payroll'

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

export const staffTimesheetAdminRoutes = new Hono()
  .get('/timesheet', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    const month = c.req.query('month') || ''
    if (!validMonth(month)) throw bad('month must be YYYY-MM', 400)
    const staffIdRaw = Number(c.req.query('staffId') || 0)
    return c.json({ ok: true, ...buildTimesheet(db, { storeUuid, month, staffId: staffIdRaw > 0 ? staffIdRaw : null }) })
  })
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
  .post('/timesheet/actual/override',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80),
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      sourceKind: z.enum(['cash_shift', 'sales_docs', 'manual', 'hours']).default('manual'),
      sourceRef: z.string().max(160).nullable().optional(),
      effectiveStaffId: z.number().int().nullable().optional(),
      effectiveEmployeeUuid: z.string().max(120).nullable().optional(),
      effectiveEmployeeName: z.string().max(160).nullable().optional(),
      minutesOverride: z.number().int().min(0).max(1440).nullable().optional(),
      startedAt: z.number().int().nullable().optional(),
      endedAt: z.number().int().nullable().optional(),
      payrollInclude: z.boolean().optional(),
      reason: z.string().min(1).max(300),
    })),
    (c) => {
      const p = c.req.valid('json')
      const r = saveOverride(db, { ...p, createdBy: roleOf(c) })
      return c.json(r)
    })
  .patch('/timesheet/actual/override/:id',
    zValidator('json', z.object({
      effectiveStaffId: z.number().int().nullable().optional(),
      effectiveEmployeeUuid: z.string().max(120).nullable().optional(),
      minutesOverride: z.number().int().min(0).max(1440).nullable().optional(),
      startedAt: z.number().int().nullable().optional(),
      endedAt: z.number().int().nullable().optional(),
      payrollInclude: z.boolean().optional(),
      reason: z.string().min(1).max(300).optional(),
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
        minutesOverride: p.minutesOverride !== undefined ? p.minutesOverride : (cur.minutes_override as number | null),
        startedAt: p.startedAt !== undefined ? p.startedAt : (cur.started_at as number | null),
        endedAt: p.endedAt !== undefined ? p.endedAt : (cur.ended_at as number | null),
        payrollInclude: p.payrollInclude !== undefined ? p.payrollInclude : Number(cur.payroll_include) !== 0,
        reason: p.reason ?? String(cur.reason ?? ''),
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
      isDefault: z.boolean().optional(), days: z.array(templateDaySchema).max(7),
    })),
    (c) => {
      const p = c.req.valid('json')
      return c.json(saveTemplate(db, p))
    })
  .put('/timesheet/templates/:id',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), name: z.string().min(1).max(120),
      isDefault: z.boolean().optional(), days: z.array(templateDaySchema).max(7),
    })),
    (c) => c.json(saveTemplate(db, { ...c.req.valid('json'), id: Number(c.req.param('id')) })))
  .post('/timesheet/apply-template',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/),
      templateId: z.number().int(), staffIds: z.array(z.number().int()).optional(), overwrite: z.boolean().optional(),
    })),
    (c) => {
      const p = c.req.valid('json')
      return c.json(applyTemplate(db, { ...p, by: roleOf(c) }))
    })
  .get('/pay-rates', (c) => {
    const storeUuid = requireStore(c.req.query('storeUuid'))
    const staffId = Number(c.req.query('staffId') || 0)
    return c.json({ rates: listPayRates(db, storeUuid, staffId > 0 ? staffId : null) })
  })
  .put('/staff/:id/pay-rate',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(80), hourlyRateKop: z.number().int().min(1).max(100_000_000),
      effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    })),
    (c) => {
      const p = c.req.valid('json')
      return c.json(savePayRate(db, { ...p, staffId: Number(c.req.param('id')), by: roleOf(c) }))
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
        effectiveMinutes: number; hourlyRateKop: number | null; amountKop: number | null; warnings: string[];
      }>
      const rows = payrollRows.map((r) => [
        r.employeeName, r.plannedMinutes, r.rawActualMinutes, r.overrideMinutes, r.effectiveMinutes,
        r.hourlyRateKop ?? '', r.amountKop ?? '', r.warnings.join('; '),
      ])
      return csvResponse(`payroll-${storeUuid}-${data.periodKey}.csv`, [
        'Сотрудник', 'План мин', 'Факт Эвотор мин', 'Корректировка мин', 'В расчёте мин',
        'Ставка коп/час', 'Сумма коп', 'Предупреждения',
      ], rows)
    }
    return c.json({ ok: true, ...data })
  })
  .post('/payroll/approve',
    zValidator('json', z.object({ storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/), period: z.enum(['1', '2', 'all']).default('1') })),
    (c) => {
      const p = c.req.valid('json')
      return c.json({ ok: true, ...approvePayroll(db, { ...p, by: roleOf(c) }) })
    })
  .post('/payroll/reopen',
    zValidator('json', z.object({ storeUuid: z.string().min(1).max(80), month: z.string().regex(/^\d{4}-\d{2}$/), period: z.enum(['1', '2', 'all']).default('1') })),
    (c) => {
      if (roleOf(c) !== 'owner') throw bad('Only owner can reopen payroll period', 403)
      const p = c.req.valid('json')
      return c.json({ ok: true, ...reopenPayroll(db, { ...p, by: roleOf(c) }) })
    })

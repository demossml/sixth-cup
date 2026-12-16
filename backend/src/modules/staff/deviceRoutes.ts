import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { evotorIdentity } from '../../middleware/evotorIdentity'
import {
  dayKey, deviceUuidFrom, hourlySales, listStaff, localTimeParts, monthPrefix,
  evotorUserIdFromReq, salesSummary, staffForDevice, storeIdForUuid, storeUuidFrom, timeZoneForStore, topProducts, wishRuleFor,
} from './service'
import { buildTimesheet, listReplacementApprovals } from './timesheet'
import { endBreak, getBreakState, getShiftSummary, getShiftTeam, logShiftOp, startBreak } from './shiftReports'

function parseJsonArr(s: string | null | undefined): unknown[] {
  try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}

export const staffDeviceRoutes = new Hono()
  // P0-01: смена/таймшит — кассовые данные. Раньше здесь стоял мягкий
  // `evotorProxy`, который без `EVOTOR_PROXY_TOKEN` пропускал всё подряд.
  // Теперь без токена — 503, с неверным токеном — 403.
  // Пути перечислены явно: `.use('*')` на под-приложении, смонтированном в `/api/devices`,
  // перехватывал бы и другие маршруты (заказы, каталог), зарегистрированные позже.
  .use('/shift/*', evotorIdentity)
  .use('/shift/breaks', evotorIdentity)
  .use('/timesheet', evotorIdentity)
  .use('/timesheet/*', evotorIdentity)
  .use('/breaks/*', evotorIdentity)
  .get('/shift/summary', (c) => {
    const storeUuid = storeUuidFrom(c)
    const storeId = storeIdForUuid(storeUuid)
    const sessionNumber = (c.req.query('sessionNumber') || '').trim() || null
    const staff = staffForDevice(deviceUuidFrom(c), storeUuid, storeId, evotorUserIdFromReq(c))
    return c.json(getShiftSummary(db, { storeUuid, sessionNumber, staff }))
  })

  .get('/shift/team', (c) => {
    const storeUuid = storeUuidFrom(c)
    const sessionNumber = (c.req.query('sessionNumber') || '').trim() || null
    return c.json(getShiftTeam(db, { storeUuid, sessionNumber }))
  })

  .get('/timesheet', (c) => {
    // APK 4.9.8 sends from/to (yyyy-MM-dd); admin/docs use month=YYYY-MM
    const fromQ = (c.req.query('from') || '').trim()
    const toQ = (c.req.query('to') || '').trim()
    const storeUuid = storeUuidFrom(c)
    const storeId = storeIdForUuid(storeUuid)
    const tz = timeZoneForStore(storeUuid)
    const monthRaw = c.req.query('month') || (fromQ.length >= 7 ? fromQ.slice(0, 7) : dayKey(new Date(), tz).slice(0, 7))
    const month = monthPrefix(monthRaw)
    const staff = staffForDevice(deviceUuidFrom(c), storeUuid, storeId, evotorUserIdFromReq(c))
    let days: { day: number; status: string; start: string | null; end: string | null; label: string | null }[] = []
    let scheduleStatus: 'empty' | 'approved' | 'preliminary' = 'empty'
    if (staff) {
      try {
        const rows = db.prepare(`
          SELECT day, status, start_hm AS start, end_hm AS end, label
          FROM staff_schedule_days WHERE store_uuid=? AND staff_id=? AND day LIKE ?
          ORDER BY day
        `).all(storeUuid, staff.id, `${month}-%`) as { day: string; status: string; start: string | null; end: string | null; label: string | null }[]
        days = rows.map((r) => ({
          day: Number(r.day.slice(8, 10)),
          status: r.status,
          start: r.start,
          end: r.end,
          label: r.label,
        }))
        if (days.length) {
          const known = new Set(['work', 'off', 'approved', 'vacation', 'sick'])
          scheduleStatus = days.some((d) => d.status === 'preliminary' || d.status === 'draft') ? 'preliminary'
            : days.every((d) => known.has(d.status)) ? 'approved'
            : 'preliminary'
        }
      } catch { /* table missing */ }
    }
    let storeName = '6.7 Coffee'
    try {
      const s = storeId != null
        ? db.prepare(`SELECT name FROM stores WHERE id=?`).get(storeId) as { name: string } | undefined
        : undefined
      if (s?.name) storeName = s.name
    } catch { /* */ }
    // Dual shape: backend day:int + APK date/from/to/note
    const daysOut = days.map((d) => {
      const date = `${month}-${String(d.day).padStart(2, '0')}`
      return {
        day: d.day,
        status: d.status,
        start: d.start,
        end: d.end,
        label: d.label,
        date,
        from: d.start,
        to: d.end,
        note: d.label,
      }
    }).filter((d) => {
      if (fromQ && d.date < fromQ) return false
      if (toQ && d.date > toQ) return false
      return true
    })
    let enriched: Array<Record<string, unknown>> = daysOut as unknown as Array<Record<string, unknown>>
    let actualDays: unknown[] = []
    if (staff && storeUuid) {
      try {
        const ts = buildTimesheet(db, { storeUuid, month, staffId: staff.id })
        const recByDay = new Map(ts.reconciliation.map((r) => [r.day, r]))
        let approvedReplacement = new Set<string>()
        try {
          approvedReplacement = new Set(
            listReplacementApprovals(db, storeUuid, month)
              .filter((a) => Number(a.planStaffId) === staff.id && a.status === 'approved')
              .map((a) => a.day),
          )
        } catch { /* approvals optional */ }
        enriched = daysOut.map((d) => {
          const rec = recByDay.get(d.date)
          const isReplacement = rec?.match === 'replacement'
          const approvalStatus = isReplacement ? (approvedReplacement.has(d.date) ? 'approved' : 'pending') : rec?.match ?? null
          return {
            ...d,
            planEmployeeName: staff.name,
            actual: (rec?.actual ?? []).map((a) => ({
              employeeUuid: a.employeeUuid, employeeName: a.employeeName,
              minutes: a.minutes, startedAt: a.startedAt, endedAt: a.endedAt,
              sourceKind: a.sourceKind, corrected: Boolean(a.corrected), overrideReason: a.overrideReason ?? null,
            })),
            actualMinutes: rec?.actualMinutes ?? 0,
            effectiveMinutes: rec?.actualMinutes ?? 0,
            plannedMinutes: rec?.plannedMinutes ?? 0,
            cashMinutes: rec?.cashMinutes ?? rec?.rawMinutes ?? 0,
            factSource: rec?.factSource ?? null,
            rawMinutes: rec?.rawMinutes ?? 0,
            match: rec?.match ?? null,
            approvalStatus,
            replacementPending: Boolean(isReplacement && !approvedReplacement.has(d.date)),
            warnings: rec?.warnings ?? [],
          }
        })
        for (const rec of ts.reconciliation) {
          if (fromQ && rec.day < fromQ) continue
          if (toQ && rec.day > toQ) continue
          if (enriched.some((d) => d.date === rec.day)) continue
          const isReplacement = rec.match === 'replacement'
          enriched.push({
            day: Number(rec.day.slice(8, 10)), date: rec.day, status: rec.planStatus ?? '',
            start: null, end: null, label: null, from: null, to: null, note: null,
            planEmployeeName: staff.name,
            actual: rec.actual.map((a) => ({ employeeUuid: a.employeeUuid, employeeName: a.employeeName, minutes: a.minutes, startedAt: a.startedAt, endedAt: a.endedAt, sourceKind: a.sourceKind, corrected: Boolean(a.corrected), overrideReason: a.overrideReason ?? null })),
            actualMinutes: rec.actualMinutes, rawMinutes: rec.rawMinutes, match: rec.match,
            approvalStatus: isReplacement ? (approvedReplacement.has(rec.day) ? 'approved' : 'pending') : rec.match ?? null,
            replacementPending: Boolean(isReplacement && !approvedReplacement.has(rec.day)),
            warnings: rec.warnings,
          })
        }
        actualDays = ts.actual
        enriched.sort((a, b) => String(a.date).localeCompare(String(b.date)))
      } catch { /* факты могут отсутствовать - план остаётся доступен */ }
    }
    let published = false
    try {
      const pub = db.prepare(`SELECT published_at FROM staff_schedule_publications WHERE store_uuid=? AND month=?`).get(storeUuid, month) as { published_at: number | null } | undefined
      published = Boolean(pub?.published_at)
    } catch { /* */ }
    return c.json({
      ok: true,
      month,
      storeName,
      staffLinked: Boolean(staff),
      employeeName: staff?.name ?? null,
      readOnly: true,
      editable: false,
      published,
      scheduleStatus,
      days: enriched,
      actual: actualDays,
    })
  })

  .get('/timesheet/wishes', (c) => {
    const storeUuid = storeUuidFrom(c)
    const storeId = storeIdForUuid(storeUuid)
    const tz = timeZoneForStore(storeUuid)
    const month = monthPrefix(c.req.query('month') || (() => {
      const d = new Date(); d.setMonth(d.getMonth() + 1); return dayKey(d, tz).slice(0, 7)
    })())
    const staff = staffForDevice(deviceUuidFrom(c), storeUuid, storeId, evotorUserIdFromReq(c))

    let rules = { limit: 3, periodLabel: null as string | null, closesLabel: null as string | null, canEdit: true }
    try {
      const r = wishRuleFor(storeUuid, storeId, month)
      if (r) {
        rules = {
          limit: r.limitDays,
          periodLabel: r.periodLabel,
          closesLabel: r.closesLabel,
          canEdit: r.canEdit === 1,
        }
      } else {
        // no rules configured
        return c.json({
          ok: true,
          month,
          status: staff ? 'no_rules' : 'no_staff',
          staffLinked: Boolean(staff),
          canEdit: false,
          editable: false,
          limit: null,
          periodLabel: null,
          closesLabel: null,
          deadline: null,
          selected: [],
          days: [] as string[],
          accepted: [],
          declined: [],
        })
      }
    } catch {
      return c.json({
        ok: true, month, status: staff ? 'no_rules' : 'no_staff', staffLinked: Boolean(staff), canEdit: false, editable: false,
        limit: null, periodLabel: null, closesLabel: null, deadline: null,
        selected: [], days: [] as string[], accepted: [], declined: [],
      })
    }

    if (!staff) {
      return c.json({
        ok: true, month, status: 'no_staff', staffLinked: false, canEdit: false, editable: false,
        limit: rules.limit, periodLabel: rules.periodLabel, closesLabel: rules.closesLabel,
        deadline: rules.closesLabel, selected: [], days: [] as string[], accepted: [], declined: [],
      })
    }

    let status = 'open'
    let selected: number[] = []
    let accepted: number[] = []
    let declined: { day: number; reason: string }[] = []
    try {
      const w = db.prepare(`
        SELECT status, selected_json, accepted_json, declined_json
        FROM staff_wishes WHERE staff_id=? AND target_month=?
      `).get(staff.id, month) as {
        status: string; selected_json: string; accepted_json: string; declined_json: string
      } | undefined
      if (w) {
        status = w.status
        selected = parseJsonArr(w.selected_json).map(Number).filter((n) => n > 0)
        accepted = parseJsonArr(w.accepted_json).map(Number).filter((n) => n > 0)
        declined = parseJsonArr(w.declined_json).map((x) => {
          if (typeof x === 'number') return { day: x, reason: '' }
          const o = x as { day?: number; reason?: string }
          return { day: Number(o.day) || 0, reason: String(o.reason || '') }
        }).filter((x) => x.day > 0)
      }
    } catch { /* */ }

    const canEditNow = rules.canEdit && (status === 'open' || status === 'draft')
    // Android 4.9.8: days as strings, editable, deadline
    const daysStr = selected.map((n) => String(n))
    return c.json({
      ok: true,
      month,
      status,
      staffLinked: true,
      canEdit: false,
      editable: false,
      readOnly: true,
      limit: rules.limit,
      periodLabel: rules.periodLabel,
      closesLabel: rules.closesLabel,
      deadline: rules.closesLabel,
      selected,
      days: daysStr,
      accepted,
      declined,
    })
  })

  .put('/timesheet/wishes', evotorIdentity, (c) => {
    throw bad('timesheet_write_disabled', 410)
  })

  .post('/timesheet/wishes', evotorIdentity, (c) => {
    throw bad('timesheet_write_disabled', 410)
  })

  .get('/shift/breaks', (c) => {
    const storeUuid = storeUuidFrom(c)
    const storeId = storeIdForUuid(storeUuid)
    const staff = staffForDevice(deviceUuidFrom(c), storeUuid, storeId, evotorUserIdFromReq(c))
    const day = localTimeParts(new Date(), timeZoneForStore(storeUuid)).day
    if (!staff) {
      return c.json({ ok: true, status: 'none', recommendation: null, actual: null })
    }
    try {
      const row = db.prepare(`
        SELECT status, rec_start, rec_end, rec_hint, actual_start, actual_end, actual_minutes
        FROM staff_breaks WHERE staff_id=? AND day=?
      `).get(staff.id, day) as {
        status: string; rec_start: string | null; rec_end: string | null; rec_hint: string | null
        actual_start: string | null; actual_end: string | null; actual_minutes: number | null
      } | undefined
      if (!row) return c.json({ ok: true, status: 'none', recommendation: null, actual: null })
      const recommendation = row.rec_start
        ? {
            start: row.rec_start,
            end: row.rec_end,
            hint: row.rec_hint,
            // Android 4.9.8 aliases
            from: row.rec_start,
            to: row.rec_end,
            reason: row.rec_hint,
          }
        : null
      return c.json({
        ok: true,
        status: row.status,
        recommendation,
        actual: row.actual_start
          ? { start: row.actual_start, end: row.actual_end, minutes: row.actual_minutes }
          : null,
      })
    } catch {
      return c.json({ ok: true, status: 'none', recommendation: null, actual: null })
    }
  })


  .get('/breaks/recommendation', (c) => {
    const storeUuid = storeUuidFrom(c)
    const storeId = storeIdForUuid(storeUuid)
    const staff = staffForDevice(deviceUuidFrom(c), storeUuid, storeId, evotorUserIdFromReq(c))
    return c.json(getBreakState(db, { storeUuid, staff }))
  })

  .post('/shift/breaks/start', evotorIdentity, (c) => {
    const storeUuid = storeUuidFrom(c)
    const storeId = storeIdForUuid(storeUuid)
    const staff = staffForDevice(deviceUuidFrom(c), storeUuid, storeId, evotorUserIdFromReq(c))
    if (!staff) throw bad('Staff not linked', 400)
    return c.json(startBreak(db, staff, storeUuid))
  })

  .post('/shift/breaks/end', evotorIdentity, (c) => {
    const storeUuid = storeUuidFrom(c)
    const storeId = storeIdForUuid(storeUuid)
    const staff = staffForDevice(deviceUuidFrom(c), storeUuid, storeId, evotorUserIdFromReq(c))
    if (!staff) throw bad('Staff not linked', 400)
    return c.json(endBreak(db, staff, storeUuid))
  })

  .post('/shift/ops-log', evotorIdentity, zValidator('json', z.object({
    type: z.enum(['in', 'out', 'collection']),
    sumKopecks: z.number().int().positive().optional(),
    sumRub: z.number().positive().optional(),
    comment: z.string().max(200).optional(),
    sessionNumber: z.union([z.string(), z.number()]).optional(),
    at: z.number().optional(),
    clientId: z.string().max(120).optional(),
  })), (c) => {
    const storeUuid = storeUuidFrom(c)
    if (!storeUuid) throw bad('store_required', 400)
    const storeId = storeIdForUuid(storeUuid)
    const staff = staffForDevice(deviceUuidFrom(c), storeUuid, storeId, evotorUserIdFromReq(c))
    const p = c.req.valid('json')
    const sumKopecks = p.sumKopecks ?? (p.sumRub != null ? Math.round(p.sumRub * 100) : 0)
    return c.json(logShiftOp(db, {
      storeUuid,
      deviceUuid: deviceUuidFrom(c),
      staffId: staff?.id ?? null,
      sessionNumber: p.sessionNumber != null ? String(p.sessionNumber) : null,
      type: p.type,
      sumKopecks,
      comment: p.comment?.trim() || null,
      clientId: p.clientId?.trim() || null,
      now: p.at ? (p.at < 1e12 ? p.at * 1000 : p.at) : Date.now(),
    }))
  })

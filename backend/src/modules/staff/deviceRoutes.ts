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
import { buildTimesheet } from './timesheet'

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
    const deviceUuid = deviceUuidFrom(c)
    const staff = staffForDevice(deviceUuid, storeUuid, storeId, evotorUserIdFromReq(c))
    const start = new Date(); start.setHours(0, 0, 0, 0)
    const since = start.getTime()
    const sales = salesSummary(storeUuid, since)
    const avg = sales.receiptsCount > 0 ? Math.round(sales.revenueKopecks / sales.receiptsCount) : 0
    const hourly = hourlySales(storeUuid, since).map((h) => ({
      hour: h.hour,
      revenueKopecks: h.revenueKopecks,
      // Android 4.9.8 ShiftApi expects revenueRub
      revenueRub: Math.round((h.revenueKopecks || 0) / 100),
    }))
    const top = topProducts(storeUuid, since, 3)
    return c.json({
      ok: true,
      status: 'open',
      employeeName: staff?.name ?? null,
      role: staff?.role ?? null,
      openedAt: null,
      plannedEndAt: null,
      receiptsCount: sales.receiptsCount,
      revenueKopecks: sales.revenueKopecks,
      avgCheckKopecks: avg,
      cashKopecks: null,
      cardKopecks: null,
      drinksSharePct: null,
      foodSharePct: null,
      hourly,
      top,
      // --- aliases for cashier APK 4.9.8 (BACKEND-API.md) ---
      receipts: sales.receiptsCount,
      revenueRub: Math.round((sales.revenueKopecks || 0) / 100),
      avgReceiptRub: Math.round((avg || 0) / 100),
    })
  })

  .get('/shift/team', (c) => {
    const storeUuid = storeUuidFrom(c)
    const storeId = storeIdForUuid(storeUuid)
    let members: Array<{ id: string; name: string; role: string; status: string; receiptsCount: number | null; revenueKopecks: number | null }> = []
    if (storeUuid) {
      try {
        const tz = timeZoneForStore(storeUuid)
        const today = dayKey(new Date(), tz)
        const ts = buildTimesheet(db, { storeUuid, month: today.slice(0, 7) })
        const empById = new Map(ts.employees.map((e) => [e.id, e]))
        for (const r of ts.reconciliation.filter((x) => x.day === today && x.staffId != null)) {
          const actualRows = r.actual
          const receipts = actualRows.reduce((s, a) => s + (a.receiptsCount ?? 0), 0)
          const revenue = actualRows.reduce((s, a) => s + (a.revenueKop ?? 0), 0)
          const status = r.match === 'open_shift' || r.actualMinutes > 0 ? 'on_shift'
            : r.planStatus === 'work' || r.planStatus === 'approved' ? 'planned' : 'off'
          members.push({
            id: String(r.staffId), name: r.employeeName, role: r.staffId != null ? (empById.get(r.staffId)?.role ?? '') : '',
            status, receiptsCount: receipts || null, revenueKopecks: revenue || null,
          })
        }
      } catch { /* fallback ниже */ }
    }
    if (!members.length) {
      members = listStaff(storeUuid, storeId).map((s) => ({
        id: String(s.id), name: s.name, role: s.role, status: 'off' as const,
        receiptsCount: null as number | null, revenueKopecks: null as number | null,
      }))
    }
    // Android 4.9.8: people[] + receipts + revenueRub
    const people = members.map((m) => ({
      id: m.id,
      name: m.name,
      role: m.role,
      status: m.status,
      receipts: m.receiptsCount,
      revenueRub: m.revenueKopecks != null ? Math.round(m.revenueKopecks / 100) : null,
    }))
    return c.json({
      ok: true,
      shiftLabel: null,
      members,
      people,
    })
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
          FROM staff_schedule_days WHERE staff_id=? AND day LIKE ?
          ORDER BY day
        `).all(staff.id, `${month}-%`) as { day: string; status: string; start: string | null; end: string | null; label: string | null }[]
        days = rows.map((r) => ({
          day: Number(r.day.slice(8, 10)),
          status: r.status,
          start: r.start,
          end: r.end,
          label: r.label,
        }))
        if (days.length) {
          scheduleStatus = days.every((d) => d.status === 'work' || d.status === 'off' || d.status === 'approved')
            ? 'approved'
            : days.some((d) => d.status === 'preliminary') ? 'preliminary' : 'approved'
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
        enriched = daysOut.map((d) => {
          const rec = recByDay.get(d.date)
          return {
            ...d,
            actual: (rec?.actual ?? []).map((a) => ({
              employeeUuid: a.employeeUuid, employeeName: a.employeeName,
              minutes: a.minutes, startedAt: a.startedAt, endedAt: a.endedAt,
              sourceKind: a.sourceKind, corrected: Boolean(a.corrected), overrideReason: a.overrideReason ?? null,
            })),
            actualMinutes: rec?.actualMinutes ?? 0,
            rawMinutes: rec?.rawMinutes ?? 0,
            match: rec?.match ?? null,
            warnings: rec?.warnings ?? [],
          }
        })
        for (const rec of ts.reconciliation) {
          if (enriched.some((d) => d.date === rec.day)) continue
          enriched.push({
            day: Number(rec.day.slice(8, 10)), date: rec.day, status: rec.planStatus ?? '',
            start: null, end: null, label: null, from: null, to: null, note: null,
            actual: rec.actual.map((a) => ({ employeeUuid: a.employeeUuid, employeeName: a.employeeName, minutes: a.minutes, startedAt: a.startedAt, endedAt: a.endedAt, sourceKind: a.sourceKind, corrected: Boolean(a.corrected), overrideReason: a.overrideReason ?? null })),
            actualMinutes: rec.actualMinutes, rawMinutes: rec.rawMinutes, match: rec.match, warnings: rec.warnings,
          })
        }
        actualDays = ts.actual
        enriched.sort((a, b) => String(a.date).localeCompare(String(b.date)))
      } catch { /* факты могут отсутствовать - план остаётся доступен */ }
    }
    return c.json({
      ok: true,
      month,
      storeName,
      staffLinked: Boolean(staff),
      employeeName: staff?.name ?? null,
      readOnly: true,
      editable: false,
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


  /** Android 4.9.8 path; same data as GET /shift/breaks.recommendation */
  .get('/breaks/recommendation', (c) => {
    const storeUuid = storeUuidFrom(c)
    const storeId = storeIdForUuid(storeUuid)
    const staff = staffForDevice(deviceUuidFrom(c), storeUuid, storeId, evotorUserIdFromReq(c))
    const day = localTimeParts(new Date(), timeZoneForStore(storeUuid)).day
    if (!staff) {
      return c.json({ ok: true, from: null, to: null, reason: null, status: 'none' })
    }
    try {
      const row = db.prepare(`
        SELECT status, rec_start, rec_end, rec_hint
        FROM staff_breaks WHERE staff_id=? AND day=?
      `).get(staff.id, day) as {
        status: string; rec_start: string | null; rec_end: string | null; rec_hint: string | null
      } | undefined
      if (!row?.rec_start) {
        return c.json({ ok: true, from: null, to: null, reason: null, status: row?.status ?? 'none' })
      }
      return c.json({
        ok: true,
        from: row.rec_start,
        to: row.rec_end,
        reason: row.rec_hint,
        status: row.status,
        recommendation: {
          start: row.rec_start, end: row.rec_end, hint: row.rec_hint,
          from: row.rec_start, to: row.rec_end, reason: row.rec_hint,
        },
      })
    } catch {
      return c.json({ ok: true, from: null, to: null, reason: null, status: 'none' })
    }
  })

  .post('/shift/breaks/start', evotorIdentity, (c) => {
    const storeUuid = storeUuidFrom(c)
    const storeId = storeIdForUuid(storeUuid)
    const staff = staffForDevice(deviceUuidFrom(c), storeUuid, storeId, evotorUserIdFromReq(c))
    if (!staff) throw bad('Staff not linked', 400)
    const parts = localTimeParts(new Date(), timeZoneForStore(storeUuid))
    const day = parts.day
    const hm = parts.hm
    const ts = Date.now()
    db.prepare(`
      INSERT INTO staff_breaks(staff_id, day, status, actual_start, updated_at)
      VALUES(?,?, 'active', ?, ?)
      ON CONFLICT(staff_id, day) DO UPDATE SET status='active', actual_start=excluded.actual_start, actual_end=NULL, actual_minutes=NULL, updated_at=excluded.updated_at
    `).run(staff.id, day, hm, ts)
    return c.json({
      ok: true,
      status: 'active',
      recommendation: null,
      actual: { start: hm, end: null, minutes: null },
    })
  })

  .post('/shift/breaks/end', evotorIdentity, (c) => {
    const storeUuid = storeUuidFrom(c)
    const storeId = storeIdForUuid(storeUuid)
    const staff = staffForDevice(deviceUuidFrom(c), storeUuid, storeId, evotorUserIdFromReq(c))
    if (!staff) throw bad('Staff not linked', 400)
    const parts = localTimeParts(new Date(), timeZoneForStore(storeUuid))
    const day = parts.day
    const hm = parts.hm
    const row = db.prepare(`SELECT actual_start FROM staff_breaks WHERE staff_id=? AND day=?`).get(staff.id, day) as { actual_start: string | null } | undefined
    let minutes: number | null = null
    if (row?.actual_start) {
      const [sh, sm] = row.actual_start.split(':').map(Number)
      minutes = Math.max(0, parts.minutes - (sh * 60 + sm))
    }
    db.prepare(`
      UPDATE staff_breaks SET status='done', actual_end=?, actual_minutes=?, updated_at=?
      WHERE staff_id=? AND day=?
    `).run(hm, minutes, Date.now(), staff.id, day)
    return c.json({
      ok: true,
      status: 'done',
      recommendation: null,
      actual: { start: row?.actual_start ?? null, end: hm, minutes },
    })
  })

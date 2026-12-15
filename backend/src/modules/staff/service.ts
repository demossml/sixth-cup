/**
 * Staff / timesheet / wishes / breaks — shared queries for device + admin APIs.
 * No demo rows: empty DB ⇒ empty honest responses.
 */
import { db } from '../../db'
import { evotorStoreUuidFrom, evotorDeviceUuidFrom, evotorUserIdFrom } from '../../middleware/evotorIdentity'

export function storeUuidFrom(c: { req: { header: (n: string) => string | undefined; query: (n: string) => string | undefined } }) {
  return evotorStoreUuidFrom(c)
}

export function deviceUuidFrom(c: { req: { header: (n: string) => string | undefined; query?: (n: string) => string | undefined } }) {
  return evotorDeviceUuidFrom(c as never)
}

export function evotorUserIdFromReq(c: { req: { header: (n: string) => string | undefined } }) {
  return evotorUserIdFrom(c as never)
}

/** Resolve internal store id from Evotor store uuid if present. */
export function storeIdForUuid(storeUuid: string | null): number | null {
  if (!storeUuid) return null
  try {
    const row = db.prepare(`SELECT id FROM stores WHERE evotor_uuid=? OR uuid=? LIMIT 1`).get(storeUuid, storeUuid) as { id: number } | undefined
    if (row) return row.id
  } catch { /* columns may differ */ }
  try {
    // Fallback only for a truly single-store installation; unknown UUID in a
    // multi-store network must never silently map to the first store (F-17).
    const count = db.prepare('SELECT COUNT(*) AS n FROM stores').get() as { n: number } | undefined
    if ((count?.n ?? 0) === 1) {
      const only = db.prepare('SELECT id FROM stores LIMIT 1').get() as { id: number } | undefined
      return only?.id ?? null
    }
    return null
  } catch {
    return null
  }
}

export type WishRule = {
  limitDays: number
  canEdit: number
  periodLabel: string | null
  closesLabel: string | null
}

/** Одно правило пожеланий для точки: GET и PUT/POST обязаны видеть одно и то же (F-06). */
export function wishRuleFor(storeUuid: string | null, storeId: number | null, month: string): WishRule | undefined {
  try {
    if (storeUuid || storeId != null) {
      // Одна выборка для обоих ключей: старые правила могли быть заведены только по store_id.
      return db.prepare(`
        SELECT limit_days AS limitDays, can_edit AS canEdit, period_label AS periodLabel, closes_label AS closesLabel
        FROM staff_wish_rules
        WHERE target_month=? AND (
          (store_uuid IS NOT NULL AND store_uuid != '' AND store_uuid = ?)
          OR ((store_uuid IS NULL OR store_uuid = '') AND store_id = ?)
          OR (store_uuid IS NULL AND store_id IS NULL)
        )
        ORDER BY CASE
          WHEN store_uuid = ? THEN 0
          WHEN store_id = ? THEN 1
          ELSE 2
        END, id DESC LIMIT 1
      `).get(month, storeUuid ?? '', storeId ?? -1, storeUuid ?? '', storeId ?? -1) as WishRule | undefined
    }
    return db.prepare(`
      SELECT limit_days AS limitDays, can_edit AS canEdit, period_label AS periodLabel, closes_label AS closesLabel
      FROM staff_wish_rules
      WHERE target_month=? AND store_uuid IS NULL AND store_id IS NULL
      ORDER BY id DESC LIMIT 1
    `).get(month) as WishRule | undefined
  } catch {
    return undefined
  }
}

export function listStaff(storeUuid: string | null, storeId: number | null) {
  try {
    if (storeUuid) {
      return db.prepare(
        `SELECT id, name, role, active, store_uuid AS storeUuid FROM staff_members WHERE active=1 AND (store_uuid=? OR store_uuid IS NULL OR store_uuid='') ORDER BY id`,
      ).all(storeUuid) as { id: number; name: string; role: string; active: number; storeUuid: string | null }[]
    }
    if (storeId != null) {
      return db.prepare(
        `SELECT id, name, role, active, store_uuid AS storeUuid FROM staff_members WHERE active=1 AND (store_id=? OR store_id IS NULL) ORDER BY id`,
      ).all(storeId) as { id: number; name: string; role: string; active: number; storeUuid: string | null }[]
    }
    return db.prepare(
      `SELECT id, name, role, active, store_uuid AS storeUuid FROM staff_members WHERE active=1 ORDER BY id`,
    ).all() as { id: number; name: string; role: string; active: number; storeUuid: string | null }[]
  } catch {
    return []
  }
}

export function staffForDevice(
  deviceUuid: string | null,
  storeUuid: string | null,
  storeId: number | null,
  evotorUserId?: string | null,
) {
  // 1. Evotor Cloud user_id -> синхронизированный сотрудник Эвотора (без ручной привязки).
  if (evotorUserId) {
    try {
      const s = db.prepare(`
        SELECT sm.id, sm.name, sm.role
        FROM evotor_employees e
        JOIN staff_members sm ON sm.evotor_employee_uuid = e.employee_uuid
        WHERE e.evotor_user_id=? AND sm.active=1
        LIMIT 1
      `).get(evotorUserId) as { id: number; name: string; role: string } | undefined
      if (s) return s
    } catch { /* кэш Эвотора может быть ещё не синхронизирован */ }
  }
  // 2. Явная привязка администратором из списка синхронизированных устройств.
  if (deviceUuid) {
    try {
      const link = db.prepare(`SELECT staff_id AS id FROM staff_device_link WHERE device_uuid=?`).get(deviceUuid) as { id: number } | undefined
      if (link) {
        const s = db.prepare(`SELECT id, name, role FROM staff_members WHERE id=? AND active=1`).get(link.id) as { id: number; name: string; role: string } | undefined
        if (s) return s
      }
    } catch { /* no table yet mid-migrate */ }
  }
  // Никакого fallback на «первого сотрудника»: чужая касса/кассир — это ошибка привязки.
  return null
}

export function timeZoneForStore(storeUuid: string | null | undefined): string | undefined {
  if (!storeUuid) return undefined
  try {
    const row = db.prepare(
      `SELECT s.timezone AS tz FROM stores s JOIN evotor_stores e ON e.local_store_id=s.id WHERE e.store_uuid=? LIMIT 1`,
    ).get(storeUuid) as { tz: string | null } | undefined
    const tz = String(row?.tz ?? '').trim()
    if (!tz) return undefined
    Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date())
    return tz
  } catch {
    return undefined
  }
}

export function dayKey(d = new Date(), timeZone?: string) {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(d)
      const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
      if (get('year') && get('month') && get('day')) return `${get('year')}-${get('month')}-${get('day')}`
    } catch { /* fallback */ }
  }
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function monthPrefix(month: string) {
  // YYYY-MM
  return month.slice(0, 7)
}

export function localTimeParts(now = new Date(), timeZone?: string): { day: string; hm: string; minutes: number } {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(now)
      const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
      const y = get('year'), m = get('month'), d = get('day'), h = Number(get('hour')), min = Number(get('minute'))
      if (y && m && d && Number.isFinite(h) && Number.isFinite(min)) {
        return { day: `${y}-${m}-${d}`, hm: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`, minutes: h * 60 + min }
      }
    } catch { /* fallback */ }
  }
  const y = now.getFullYear(), m = String(now.getMonth() + 1).padStart(2, '0'), d = String(now.getDate()).padStart(2, '0')
  const h = now.getHours(), min = now.getMinutes()
  return { day: `${y}-${m}-${d}`, hm: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`, minutes: h * 60 + min }
}

export function salesSummary(storeUuid: string | null, sinceMs: number) {
  try {
    if (storeUuid) {
      const r = db.prepare(`
        SELECT COUNT(DISTINCT doc_id) AS receipts,
               COALESCE(SUM(sum_kopecks),0) AS revenue
        FROM sales_lines
        WHERE store_uuid=? AND closed_at IS NOT NULL AND closed_at>=?
      `).get(storeUuid, sinceMs) as { receipts: number; revenue: number }
      return { receiptsCount: r.receipts || 0, revenueKopecks: r.revenue || 0 }
    }
    const r = db.prepare(`
      SELECT COUNT(DISTINCT doc_id) AS receipts,
             COALESCE(SUM(sum_kopecks),0) AS revenue
      FROM sales_lines
      WHERE closed_at IS NOT NULL AND closed_at>=?
    `).get(sinceMs) as { receipts: number; revenue: number }
    return { receiptsCount: r.receipts || 0, revenueKopecks: r.revenue || 0 }
  } catch {
    return { receiptsCount: 0, revenueKopecks: 0 }
  }
}

export function hourlySales(storeUuid: string | null, sinceMs: number) {
  try {
    // Группируем в SQLite по UTC-часу (не более 24*days строк), затем переводим час в TZ точки.
    const rows = (storeUuid
      ? db.prepare(`SELECT strftime('%Y-%m-%dT%H', closed_at/1000, 'unixepoch') AS bucket,
                           COALESCE(SUM(sum_kopecks),0) AS sumKopecks
                    FROM sales_lines WHERE store_uuid=? AND closed_at>=? AND closed_at IS NOT NULL
                    GROUP BY bucket`).all(storeUuid, sinceMs)
      : db.prepare(`SELECT strftime('%Y-%m-%dT%H', closed_at/1000, 'unixepoch') AS bucket,
                           COALESCE(SUM(sum_kopecks),0) AS sumKopecks
                    FROM sales_lines WHERE closed_at>=? AND closed_at IS NOT NULL
                    GROUP BY bucket`).all(sinceMs)) as { bucket: string; sumKopecks: number }[]
    const tz = timeZoneForStore(storeUuid)
    const buckets = new Map<number, number>()
    for (const r of rows) {
      const utc = new Date(`${r.bucket}:00:00Z`)
      if (Number.isNaN(utc.getTime())) continue
      let hour = utc.getHours()
      if (tz) {
        try {
          const h = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(utc)
          hour = Number(h) || 0
        } catch { /* fallback local */ }
      }
      buckets.set(hour, (buckets.get(hour) ?? 0) + Number(r.sumKopecks || 0))
    }
    return [...buckets.entries()].map(([hour, revenueKopecks]) => ({ hour, revenueKopecks })).sort((a, b) => a.hour - b.hour)
  } catch {
    return []
  }
}

export function topProducts(storeUuid: string | null, sinceMs: number, limit = 3) {
  try {
    const rows = storeUuid
      ? db.prepare(`
          SELECT COALESCE(name_snapshot,'(без названия)') AS name, SUM(qty) AS qty
          FROM sales_lines
          WHERE store_uuid=? AND closed_at>=? AND closed_at IS NOT NULL
          GROUP BY name ORDER BY qty DESC LIMIT ?
        `).all(storeUuid, sinceMs, limit)
      : db.prepare(`
          SELECT COALESCE(name_snapshot,'(без названия)') AS name, SUM(qty) AS qty
          FROM sales_lines
          WHERE closed_at>=? AND closed_at IS NOT NULL
          GROUP BY name ORDER BY qty DESC LIMIT ?
        `).all(sinceMs, limit)
    return (rows as { name: string; qty: number }[]).map((r) => ({ name: r.name, qty: Math.round(r.qty) }))
  } catch {
    return []
  }
}

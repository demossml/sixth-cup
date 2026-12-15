import type Database from 'better-sqlite3'
import { hourlyDemand } from './hourly'
import type { Ctx } from './query'
import { getMinStaffOpen, getStaffCapacity } from './settings'

export function staffing(db: Database.Database, ctx: Ctx, capacityOverride?: number) {
  const h = hourlyDemand(db, ctx, 'checks')
  const capacity = capacityOverride ?? getStaffCapacity(db)
  const minStaff = getMinStaffOpen(db)
  const hours = h.hours.map((x, i) => {
    const scheduled = h.staffing.scheduledByHour?.[i] ?? null
    const recommended = (x as { open?: boolean }).open === false
      ? 0
      : Math.max(minStaff, Math.ceil((x.checks / Math.max(1, h.coverageDays)) / Math.max(1, capacity)))
    return {
      hour: x.hour, checks: x.checks, cups: x.cups, revenueKop: x.revenueKop,
      scheduled, recommended,
      gap: scheduled == null || recommended == null ? null : recommended - scheduled,
    }
  })
  const warnings: string[] = []
  if (!h.staffing.scheduleAvailable) warnings.push('Нет данных табеля/графика смен за период')
  if (h.coverageDays < 7) warnings.push(`Малая выборка: ${h.coverageDays} дн. с продажами - рекомендация ориентировочная`)
  return {
    capacityPerHour: capacity,
    minStaffOpen: minStaff,
    coverageDays: h.coverageDays,
    scheduleAvailable: h.staffing.scheduleAvailable,
    openHoursSource: h.openHoursSource,
    hours,
    warnings,
  }
}

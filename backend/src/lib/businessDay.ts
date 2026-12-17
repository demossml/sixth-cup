import { db } from '../db'
import { getDayStartHour } from '../modules/admin/analyticsV2/settings'
import { addDays, dayStartMs, localParts } from '../modules/admin/analyticsV2/time'

/** Общая таймзона бизнес-дня (можно переопределить через окружение). */
export const BUSINESS_TZ = process.env.BUSINESS_TZ || 'Europe/Moscow'

export type BusinessDaySettings = { tz: string; dayStartHour: number }

export function getBusinessDaySettings(): BusinessDaySettings {
  return { tz: BUSINESS_TZ, dayStartHour: getDayStartHour(db) }
}

export function dayNumber(day: string): number {
  const [y, m, d] = day.split('-').map(Number)
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000)
}

export function dayStringFromNumber(n: number): string {
  return new Date(n * 86_400_000).toISOString().slice(0, 10)
}

export function localDayString(now = Date.now(), s = getBusinessDaySettings()): string {
  return localParts(now, s.tz, s.dayStartHour).day
}

export function todayDay(now = Date.now(), s = getBusinessDaySettings()): number {
  return dayNumber(localDayString(now, s))
}

export function expiresAtForDay(day: number, s = getBusinessDaySettings()): number {
  return dayStartMs(addDays(dayStringFromNumber(day), 1), s.tz, s.dayStartHour) - 1
}

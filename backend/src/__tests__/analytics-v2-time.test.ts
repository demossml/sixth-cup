import { describe, expect, it } from 'vitest'
import { addDays, bucketKeys, compareRange, dayStartMs, localParts, resolveRange, sameWeekdayRanges } from '../modules/admin/analyticsV2/time'

const TZ = 'Europe/Moscow'
const ms = (iso: string) => Date.parse(iso)

describe('analytics v2 time', () => {
  it('локальные день/час в поясе точки (23:30 UTC = 02:30 следующего дня в Москве)', () => {
    const p = localParts(ms('2026-03-10T23:30:00Z'), TZ)
    expect(p).toEqual({ day: '2026-03-11', hour: 2, dow: 2 })
  })
  it('граница дня 4:00 переносит ночные чеки на прошлый день', () => {
    expect(localParts(ms('2026-03-10T23:30:00Z'), TZ, 4).day).toBe('2026-03-10')
    expect(localParts(ms('2026-03-11T01:30:00Z'), TZ, 4).day).toBe('2026-03-11')
  })
  it('dayStartMs: начало дня в Москве = 21:00 UTC предыдущего', () => {
    expect(dayStartMs('2026-03-11', TZ)).toBe(ms('2026-03-10T21:00:00Z'))
  })
  it('пресеты: today / week / month / last_month', () => {
    const now = ms('2026-03-11T09:00:00Z') // среда
    const t = resolveRange({ preset: 'today', now, tz: TZ })
    expect(t.fromDay).toBe('2026-03-11'); expect(t.toMs).toBe(now)
    const w = resolveRange({ preset: 'week', now, tz: TZ })
    expect(w.fromDay).toBe('2026-03-09'); expect(w.days).toBe(3)
    const m = resolveRange({ preset: 'last_month', now, tz: TZ })
    expect(m.fromDay).toBe('2026-02-01'); expect(m.toDay).toBe('2026-02-28'); expect(m.days).toBe(28)
  })
  it('сравнение: равная длина, prev_year сохраняет день недели', () => {
    const now = ms('2026-03-11T09:00:00Z')
    const r = resolveRange({ preset: 'week', now, tz: TZ })
    const c = compareRange(r, 'prev_period', TZ, 0, 'week')
    expect(c.toMs - c.fromMs).toBe(r.toMs - r.fromMs)
    expect(c.fromDay).toBe('2026-03-02')
    const y = compareRange(r, 'prev_year', TZ, 0, 'week')
    expect(y.toMs - y.fromMs).toBe(r.toMs - r.fromMs)
    expect(localParts(y.fromMs, TZ).dow).toBe(localParts(r.fromMs, TZ).dow)
  })
  it('same weekday: 4 окна', () => {
    const r = resolveRange({ preset: 'yesterday', now: ms('2026-03-11T09:00:00Z'), tz: TZ })
    const w = sameWeekdayRanges(r, TZ)
    expect(w.map((x) => x.fromDay)).toEqual(['2026-03-03', '2026-02-24', '2026-02-17', '2026-02-10'])
  })
  it('bucketKeys непрерывны', () => {
    const r = resolveRange({ preset: '7d', now: ms('2026-03-11T09:00:00Z'), tz: TZ })
    expect(bucketKeys(r, 'day')).toHaveLength(7)
    expect(bucketKeys(r, 'hour')).toHaveLength(168)
    expect(bucketKeys(r, 'week')).toEqual(['2026-03-02', '2026-03-09'])
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })
})

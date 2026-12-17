import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-business-day-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.BUSINESS_TZ = 'Europe/Moscow'

const { db } = await import('../db')
const { setDayStartHour } = await import('../modules/admin/analyticsV2/settings')
const { todayDay, expiresAtForDay, dayNumber } = await import('../lib/businessDay')
const { backfillVoucherExpiry } = await import('../modules/vouchers/service')

describe('AF2: бизнес-день и backfill ваучеров', () => {
  it('dayStartHour=4 сдвигает бизнес-дату и конец дня', () => {
    setDayStartHour(db, 4)
    expect(todayDay(Date.parse('2026-12-17T00:30:00Z'))).toBe(dayNumber('2026-12-16'))
    expect(todayDay(Date.parse('2026-12-17T01:30:00Z'))).toBe(dayNumber('2026-12-17'))
    const end = expiresAtForDay(dayNumber('2026-12-17'))
    expect(new Date(end).toISOString()).toBe('2026-12-18T00:59:59.999Z')
  })

  it('backfill идемпотентен и обновляет legacy UTC срок', () => {
    setDayStartHour(db, 4)
    const expiresDay = dayNumber('2026-12-17')
    const legacy = (expiresDay + 1) * 86_400_000
    db.pragma('foreign_keys = OFF')
    db.prepare(`INSERT INTO vouchers(user_id,template_id,title,kind,value,expires_day,expires_at) VALUES(1,1,'Test','fixed',1000,?,?)`).run(expiresDay, legacy)
    const first = backfillVoucherExpiry()
    expect(first.updated).toBe(1)
    const again = backfillVoucherExpiry()
    expect(again.updated).toBe(0)
    const row = db.prepare(`SELECT expires_at AS expiresAt FROM vouchers ORDER BY id DESC LIMIT 1`).get() as { expiresAt: number }
    expect(row.expiresAt).toBe(expiresAtForDay(expiresDay))
  })
})

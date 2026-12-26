import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-stage0-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
delete process.env.FEATURE_NEW_READ_MODELS

const { app } = await import('../app')
const { db } = await import('../db')
const { getMigrationStatus, runMigrations } = await import('../db/migrate')
const { setFeatureFlag, listFeatureFlags } = await import('../lib/featureFlags')

const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }

describe('этап 0: migration pipeline, health и feature flags', () => {
  it('миграции применены, checksum записан, повторный запуск идемпотентен', () => {
    const st = getMigrationStatus()
    expect(st.migrationsOk).toBe(true)
    expect(st.schemaVersion).toBe('170_unified_groups')
    expect(st.pendingMigrations).toBe(0)
    const row = db.prepare('SELECT checksum FROM schema_migrations WHERE id=?').get('170_unified_groups') as { checksum: string } | undefined
    expect(row?.checksum).toMatch(/^[a-f0-9]{64}$/)
    const again = runMigrations(db)
    expect(again.pendingMigrations).toBe(0)
    expect(again.migrationsOk).toBe(true)
  })

  it('/health отдаёт schema status', async () => {
    const r = await app.request('/health')
    expect(r.status).toBe(200)
    const body = await r.json() as Record<string, unknown>
    expect(body.ok).toBe(true)
    expect(body.schemaVersion).toBe('170_unified_groups')
    expect(body.migrationsOk).toBe(true)
    expect(body.pendingMigrations).toBe(0)
  })

  it('feature flags по умолчанию выключены, меняются только owner и пишут событие', async () => {
    const initial = listFeatureFlags(db).find((f) => f.key === 'FEATURE_NEW_READ_MODELS')
    expect(initial?.enabled).toBe(false)
    setFeatureFlag(db, 'FEATURE_NEW_READ_MODELS', true, 'test')
    expect(listFeatureFlags(db).find((f) => f.key === 'FEATURE_NEW_READ_MODELS')?.enabled).toBe(true)
    const ev = db.prepare('SELECT * FROM feature_flag_events ORDER BY id DESC LIMIT 1').get() as { key: string; new_enabled: number }
    expect(ev).toMatchObject({ key: 'FEATURE_NEW_READ_MODELS', new_enabled: 1 })
    const r = await app.request('/api/admin/system/migrations', { headers: H })
    expect(r.status).toBe(200)
    const body = await r.json() as { status: { schemaVersion: string }; events: unknown[] }
    expect(body.status.schemaVersion).toBe('170_unified_groups')
    expect(Array.isArray(body.events)).toBe(true)
    const saved = await app.request('/api/admin/system/feature-flags/FEATURE_NEW_READ_MODELS', {
      method: 'PUT', headers: H, body: JSON.stringify({ enabled: false }),
    })
    expect(saved.status).toBe(200)
    expect(listFeatureFlags(db).find((f) => f.key === 'FEATURE_NEW_READ_MODELS')?.enabled).toBe(false)
    const denied = await app.request('/api/admin/system/feature-flags/FEATURE_NEW_READ_MODELS', {
      method: 'PUT', headers: { ...H, 'X-Admin-Token': 'bad' }, body: JSON.stringify({ enabled: true }),
    })
    expect(denied.status).toBe(403)
  })
  it('/health отдаёт enforcing CSP по умолчанию', async () => {
    const r = await app.request('/health')
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")
    expect(r.headers.get('content-security-policy-report-only')).toBeNull()
  })

  it('cogs-shadow отдаёт сравнение техкарточного и FEFO COGS', async () => {
    const r = await app.request('/api/admin/analytics/v2/cogs-shadow?preset=7d', { headers: H })
    expect(r.status).toBe(200)
    const body = await r.json() as {
      cogsBasis?: string
      authoritative?: { source?: string }
      techcard?: { diagnostic?: boolean }
      fefo?: { available?: boolean; authoritative?: boolean }
    }
    expect(body.techcard).toBeTruthy()
    expect(body.techcard?.diagnostic).toBe(true)
    expect(body.cogsBasis).toBe('fefo')
    expect(body.authoritative?.source).toBe('fefo')
    expect(body.fefo?.authoritative).toBe(true)
    expect(typeof body.fefo?.available).toBe('boolean')
  })

  it('core-readiness и period-locks отвечают', async () => {
    const r = await app.request('/api/admin/system/core-readiness', { headers: H })
    expect(r.status).toBe(200)
    const body = await r.json() as { checks?: { outboxPending?: number }; ready?: boolean }
    expect(typeof body.checks?.outboxPending).toBe('number')
    const outbox = await app.request('/api/admin/system/outbox', { headers: H })
    expect(outbox.status).toBe(200)
    expect(typeof (await outbox.json() as { pending?: number }).pending).toBe('number')
    const lock = await app.request('/api/admin/system/period-locks', {
      method: 'POST', headers: H, body: JSON.stringify({ storeUuid: 'S1', dateFrom: '2026-12-01', dateTo: '2026-12-31', reason: 'test' }),
    })
    expect(lock.status).toBe(200)
    const lockBody = await lock.json() as { lock: { id: number } }
    const list = await app.request('/api/admin/system/period-locks?storeUuid=S1', { headers: H })
    expect((await list.json() as { locks: unknown[] }).locks.length).toBeGreaterThan(0)
    const un = await app.request(`/api/admin/system/period-locks/${lockBody.lock.id}/unlock`, { method: 'POST', headers: H })
    expect(un.status).toBe(200)
  })

  it('feature bundle stage2_pilot включает только безопасный набор и выключается одной кнопкой', async () => {
    const on = await app.request('/api/admin/system/feature-flags/bundle', { method: 'PUT', headers: H, body: JSON.stringify({ bundle: 'stage2_pilot', enabled: true }) })
    expect(on.status).toBe(200)
    const body = await on.json() as { flags: { key: string; enabled: boolean }[] }
    expect(new Set(body.flags.map((f) => f.key)).size).toBe(body.flags.length)
    const by = new Map(body.flags.map((f) => [f.key, f.enabled]))
    expect(by.get('FEATURE_PROCUREMENT_PRICE_LISTS')).toBe(true)
    expect(by.get('FEATURE_INVOICE_OCR')).toBe(true)
    expect(by.get('FEATURE_STOP_LIST_SYNC')).toBe(false)
    expect(by.get('FEATURE_PERIOD_LOCKS')).toBe(false)
    const off = await app.request('/api/admin/system/feature-flags/bundle', { method: 'PUT', headers: H, body: JSON.stringify({ bundle: 'stage2_pilot', enabled: false }) })
    expect(off.status).toBe(200)
  })

})

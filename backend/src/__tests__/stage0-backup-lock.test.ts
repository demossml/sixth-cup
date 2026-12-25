import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-stage0-bak-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'migration.lock'), JSON.stringify({ pid: 9999999, startedAt: Date.now() - 3600_000 }))

const { db } = await import('../db')
const { runMigrations } = await import('../db/migrate')

describe('этап 0: stale lock и backup перед миграцией', () => {
  it('удаляет stale lock и применяет миграции', () => {
    expect(existsSync(join(dir, 'migration.lock'))).toBe(false)
    const last = db.prepare('SELECT id FROM schema_migrations ORDER BY applied_at DESC, id DESC LIMIT 1').get() as { id: string }
    expect(last.id).toBe('170_unified_groups')
  })

  it('создаёт проверенный backup при pending миграции на существующей БД', () => {
    db.prepare('DELETE FROM schema_migrations WHERE id=?').run('162_external_api')
    runMigrations(db)
    const backups = readdirSync(join(dir, 'backups')).filter((f) => f.startsWith('pre-migrate-'))
    expect(backups.length).toBeGreaterThan(0)
    const ev = db.prepare(`SELECT * FROM migration_events WHERE event='backup_created' ORDER BY id DESC LIMIT 1`).get() as { backup_path: string }
    expect(ev.backup_path).toContain('pre-migrate-')
  })
  it('170_unified_groups остаётся идемпотентной, если колонка уже создана runtime-кодом', () => {
    db.prepare('DELETE FROM schema_migrations WHERE id=?').run('170_unified_groups')
    expect(() => runMigrations(db)).not.toThrow()
    const row = db.prepare('SELECT id FROM schema_migrations WHERE id=?').get('170_unified_groups') as { id: string } | undefined
    expect(row?.id).toBe('170_unified_groups')
  })

  it('legacy applied migration without file не роняет запуск', () => {
    db.prepare(`INSERT INTO schema_migrations(id, applied_at, checksum) VALUES('999_legacy_missing', 0, NULL)`).run()
    expect(() => runMigrations(db)).not.toThrow()
    const ev = db.prepare(`SELECT * FROM migration_events WHERE migration_id='999_legacy_missing' AND event='applied_file_missing'`).get() as { event: string } | undefined
    expect(ev?.event).toBe('applied_file_missing')
  })

})

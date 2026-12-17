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
    expect(last.id).toBe('144_stage0_feature_flags')
  })

  it('создаёт проверенный backup при pending миграции на существующей БД', () => {
    db.prepare('DELETE FROM schema_migrations WHERE id=?').run('144_stage0_feature_flags')
    runMigrations(db)
    const backups = readdirSync(join(dir, 'backups')).filter((f) => f.startsWith('pre-migrate-'))
    expect(backups.length).toBeGreaterThan(0)
    const ev = db.prepare(`SELECT * FROM migration_events WHERE event='backup_created' ORDER BY id DESC LIMIT 1`).get() as { backup_path: string }
    expect(ev.backup_path).toContain('pre-migrate-')
  })
})

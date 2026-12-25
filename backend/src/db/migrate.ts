import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { config } from '../config'

const __dirname = dirname(fileURLToPath(import.meta.url))
const LOCK_STALE_MS = 10 * 60_000
const LOCK_WAIT_MS = 30_000
const BACKUP_KEEP = Number(process.env.MIGRATION_BACKUP_KEEP ?? 10)

export type MigrationStatus = {
  schemaVersion: string | null
  migrationsOk: boolean
  pendingMigrations: number
  lastMigrationAt: number | null
  migrationState: 'idle' | 'running' | 'failed'
  lastError: string | null
}

let status: MigrationStatus = {
  schemaVersion: null,
  migrationsOk: false,
  pendingMigrations: 0,
  lastMigrationAt: null,
  migrationState: 'idle',
  lastError: null,
}

export function getMigrationStatus(): MigrationStatus {
  return { ...status }
}

function sleepSync(ms: number) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch { /* ignore */ }
}

function resolveMigrationsDir(): string {
  const candidates = [
    join(__dirname, 'migrations'),
    join(__dirname, 'db', 'migrations'),
    join(__dirname, '..', 'src', 'db', 'migrations'),
    join(__dirname, '..', '..', 'src', 'db', 'migrations'),
    join(process.cwd(), 'src', 'db', 'migrations'),
    join(process.cwd(), 'backend', 'src', 'db', 'migrations'),
  ]
  for (const candidate of candidates) {
    try {
      if (readdirSync(candidate).some((f) => f.endsWith('.sql'))) return candidate
    } catch { /* next */ }
  }
  throw new Error(`Не найден каталог миграций (искали: ${candidates.join(', ')})`)
}

function ensureMetaSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS migration_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      migration_id TEXT,
      event TEXT NOT NULL,
      started_at INTEGER,
      finished_at INTEGER,
      duration_ms INTEGER,
      error TEXT,
      backup_path TEXT
    );
  `)
  const cols = new Set(
    (db.prepare('PRAGMA table_info(schema_migrations)').all() as { name: string }[]).map((c) => c.name),
  )
  if (!cols.has('checksum')) db.exec('ALTER TABLE schema_migrations ADD COLUMN checksum TEXT')
  if (!cols.has('execution_ms')) db.exec('ALTER TABLE schema_migrations ADD COLUMN execution_ms INTEGER')
  if (!cols.has('applied_by')) db.exec('ALTER TABLE schema_migrations ADD COLUMN applied_by TEXT')
}

function event(db: Database.Database, migrationId: string | null, kind: string, extra: { startedAt?: number; durationMs?: number; error?: string; backupPath?: string } = {}) {
  try {
    db.prepare(`INSERT INTO migration_events(migration_id,event,started_at,finished_at,duration_ms,error,backup_path) VALUES(?,?,?,?,?,?,?)`).run(
      migrationId, kind, extra.startedAt ?? Date.now(), Date.now(), extra.durationMs ?? null, extra.error?.slice(0, 1000) ?? null, extra.backupPath ?? null,
    )
  } catch { /* metadata must never hide migration errors */ }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

function acquireLock(): () => void {
  const dir = dirname(config.dbPath)
  mkdirSync(dir, { recursive: true })
  const lockPath = join(dir, 'migration.lock')
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      const fd = openSync(lockPath, 'wx')
      writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now(), db: config.dbPath }))
      closeSync(fd)
      return () => { try { unlinkSync(lockPath) } catch { /* already gone */ } }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      let stale = false
      try {
        const raw = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: number; startedAt?: number }
        stale = !isProcessAlive(Number(raw.pid ?? 0)) || !raw.startedAt
      } catch {
        stale = true
      }
      if (stale) { try { unlinkSync(lockPath) } catch { /* race */ } continue }
      if (Date.now() >= deadline) throw new Error(`migration lock is held by another process (${lockPath})`)
      const wait = Math.min(100, Math.max(1, deadline - Date.now()))
      sleepSync(wait)
    }
  }
}

export function withMigrationLock<T>(fn: () => T): T {
  const release = acquireLock()
  try { return fn() } finally { release() }
}

function backupPathForMigration() {
  const dir = join(dirname(config.dbPath), 'backups')
  mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return { dir, path: join(dir, `pre-migrate-${stamp}-${process.pid}.db`) }
}

function createVerifiedBackup(db: Database.Database): string {
  const dbSize = existsSync(config.dbPath) ? statSync(config.dbPath).size : 0
  try {
    const st = statfsSync(dirname(config.dbPath))
    const free = Number(st.bavail) * Number(st.bsize)
    if (free > 0 && free < dbSize * 2 + 10 * 1024 * 1024) {
      throw new Error(`Недостаточно места для backup БД: свободно ${free}, нужно минимум ${dbSize * 2 + 10 * 1024 * 1024}`)
    }
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('Недостаточно места')) throw e
  }
  const { dir, path } = backupPathForMigration()
  const escaped = path.replace(/'/g, "''")
  db.exec(`VACUUM INTO '${escaped}'`)
  const check = new Database(path, { readonly: true })
  try {
    const r = check.prepare('PRAGMA quick_check').get() as Record<string, string> | undefined
    const value = r ? Object.values(r)[0] : ''
    if (String(value).toLowerCase() !== 'ok') throw new Error(`backup integrity_check failed: ${String(value)}`)
  } finally {
    check.close()
  }
  // retention: keep newest BACKUP_KEEP files
  try {
    const files = readdirSync(dir).filter((f) => f.startsWith('pre-migrate-') && f.endsWith('.db')).sort()
    for (const f of files.slice(0, Math.max(0, files.length - Math.max(1, BACKUP_KEEP)))) {
      try { unlinkSync(join(dir, f)) } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return path
}

/**
 * Sequential SQL migrations with checksum, lock, backup, events and status.
 * Base tables are still created via SCHEMA (CREATE IF NOT EXISTS); migrations are additive.
 */
export function runMigrations(db: Database.Database, opts: { lockHeld?: boolean } = {}): MigrationStatus {
  const release = opts.lockHeld ? null : acquireLock()
  status = { ...status, migrationState: 'running', migrationsOk: false, lastError: null }
  try {
    ensureMetaSchema(db)
    const dir = resolveMigrationsDir()
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    const byId = new Map(files.map((f) => [f.replace(/\.sql$/, ''), join(dir, f)]))
    const hashes = new Map<string, string>()
    for (const [id, file] of byId) hashes.set(id, createHash('sha256').update(readFileSync(file, 'utf8')).digest('hex'))

    const appliedRows = db.prepare('SELECT id, checksum, applied_at FROM schema_migrations').all() as { id: string; checksum: string | null; applied_at: number }[]
    const applied = new Map(appliedRows.map((r) => [r.id, r]))
    for (const row of appliedRows) {
      const hash = hashes.get(row.id)
      if (!hash) {
        // Legacy production DB may contain applied migrations whose files were
        // removed upstream before checksums existed. Do not crash-loop on those:
        // a recorded checksum with a missing file is still an integrity error.
        if (row.checksum) throw new Error(`Применённая миграция ${row.id} отсутствует в каталоге migrations`)
        event(db, row.id, 'applied_file_missing', { error: 'applied legacy migration file is not present; checksum unavailable' })
        continue
      }
      if (row.checksum && row.checksum !== hash) {
        event(db, row.id, 'checksum_mismatch', { error: `expected ${row.checksum}, got ${hash}` })
        throw new Error(`Миграция ${row.id} изменена после применения (checksum mismatch)`)
      }
      if (!row.checksum) {
        db.prepare('UPDATE schema_migrations SET checksum=? WHERE id=?').run(hash, row.id)
        applied.set(row.id, { ...row, checksum: hash })
      }
    }

    const pending = [...byId.entries()].filter(([id]) => !applied.has(id))
    status.pendingMigrations = pending.length
    if (!pending.length) {
      const last = db.prepare('SELECT id, applied_at FROM schema_migrations ORDER BY applied_at DESC, id DESC LIMIT 1').get() as { id: string; applied_at: number } | undefined
      status = { schemaVersion: last?.id ?? null, migrationsOk: true, pendingMigrations: 0, lastMigrationAt: last?.applied_at ?? null, migrationState: 'idle', lastError: null }
      return getMigrationStatus()
    }

    let backupPath: string | null = null
    if (pending.length > 0) {
      backupPath = createVerifiedBackup(db)
      event(db, null, 'backup_created', { backupPath })
      console.log(`[migrate] backup created: ${backupPath}`)
    }

    for (const [id, file] of pending) {
      const sql = readFileSync(file, 'utf8')
      const started = Date.now()
      event(db, id, 'started', { startedAt: started })
      try {
        db.transaction(() => {
          try {
            db.exec(sql)
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e)
            // Existing prod deployments may already have this column from the
            // legacy runtime bootstrap; record the migration as applied.
            if (!(id === '170_unified_groups' && /duplicate column name/i.test(msg))) throw e
          }
          db.prepare('INSERT INTO schema_migrations(id, applied_at, checksum, execution_ms, applied_by) VALUES(?,?,?,?,?)').run(
            id, Date.now(), hashes.get(id)!, Date.now() - started, `pid:${process.pid}`,
          )
        })()
        const duration = Date.now() - started
        event(db, id, 'applied', { startedAt: started, durationMs: duration, backupPath: backupPath ?? undefined })
        console.log(`[migrate] applied ${id} (${duration}ms)`)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        event(db, id, 'failed', { startedAt: started, durationMs: Date.now() - started, error: msg, backupPath: backupPath ?? undefined })
        status = { ...status, migrationsOk: false, migrationState: 'failed', lastError: msg, pendingMigrations: pending.length }
        throw e
      }
    }

    const lastRow = db.prepare('SELECT id, applied_at FROM schema_migrations ORDER BY applied_at DESC, id DESC LIMIT 1').get() as { id: string; applied_at: number } | undefined
    status = {
      schemaVersion: lastRow?.id ?? null,
      migrationsOk: true,
      pendingMigrations: 0,
      lastMigrationAt: lastRow?.applied_at ?? null,
      migrationState: 'idle',
      lastError: null,
    }
    return getMigrationStatus()
  } catch (e) {
    status = { ...status, migrationsOk: false, migrationState: 'failed', lastError: e instanceof Error ? e.message : String(e) }
    throw e
  } finally {
    release?.()
  }
}

export function listMigrationEvents(db: Database.Database, limit = 100) {
  try {
    return db.prepare('SELECT * FROM migration_events ORDER BY id DESC LIMIT ?').all(limit) as Record<string, unknown>[]
  } catch { return [] }
}

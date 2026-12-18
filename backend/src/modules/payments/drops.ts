import type Database from 'better-sqlite3'

export type DropRow = { id: number; title: string; description: string | null; productId: number | null; startsAt: number; endsAt: number; totalLimit: number | null; waitlisted: number; joined: boolean }

export function listDrops(db: Database.Database, userId: number): DropRow[] {
  const now = Date.now()
  const rows = db.prepare(`SELECT id, title, description, product_id AS productId, starts_at AS startsAt, ends_at AS endsAt, total_limit AS totalLimit FROM limited_drops WHERE active=1 AND ends_at >= ? ORDER BY starts_at ASC, id DESC LIMIT 50`).all(now) as Array<Omit<DropRow, 'waitlisted' | 'joined'>>
  return rows.map((r) => ({
    ...r,
    waitlisted: Number((db.prepare('SELECT COUNT(*) AS n FROM limited_drop_waitlist WHERE drop_id=?').get(r.id) as { n: number }).n),
    joined: Boolean(db.prepare('SELECT 1 FROM limited_drop_waitlist WHERE drop_id=? AND user_id=?').get(r.id, userId)),
  }))
}

export function joinDrop(db: Database.Database, dropId: number, userId: number) {
  const now = Date.now()
  const drop = db.prepare('SELECT id, ends_at AS endsAt, starts_at AS startsAt, active FROM limited_drops WHERE id=?').get(dropId) as { id: number; endsAt: number; startsAt: number; active: number } | undefined
  if (!drop || !drop.active) throw Object.assign(new Error('drop_not_found'), { code: 'drop_not_found' })
  if (drop.endsAt < now) throw Object.assign(new Error('drop_ended'), { code: 'drop_ended' })
  db.prepare('INSERT OR IGNORE INTO limited_drop_waitlist(drop_id, user_id, created_at) VALUES(?,?,?)').run(dropId, userId, now)
  const waitlisted = Number((db.prepare('SELECT COUNT(*) AS n FROM limited_drop_waitlist WHERE drop_id=?').get(dropId) as { n: number }).n)
  return { ok: true, dropId, joined: true, waitlisted }
}

import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { bad } from '../../lib/errors'

function hash(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) }
  return Math.abs(h)
}

export function experimentsForUser(userId: number): Record<string, string> {
  const rows = db.prepare('SELECT key, variants_json AS variants_json FROM experiments WHERE active=1 ORDER BY key').all() as Array<{ key: string; variants_json: string }>
  const out: Record<string, string> = {}
  const now = Date.now()
  for (const row of rows) {
    let variants: string[] = []
    try { variants = JSON.parse(row.variants_json) as string[] } catch { /* ignore */ }
    if (!Array.isArray(variants) || !variants.length) continue
    const existing = db.prepare('SELECT variant FROM experiment_assignments WHERE experiment_key=? AND user_id=?').get(row.key, userId) as { variant: string } | undefined
    const variant = existing?.variant && variants.includes(existing.variant) ? existing.variant : variants[hash(`${userId}:${row.key}`) % variants.length]
    if (!existing) db.prepare('INSERT OR IGNORE INTO experiment_assignments(experiment_key,user_id,variant,assigned_at) VALUES(?,?,?,?)').run(row.key, userId, variant, now)
    out[row.key] = variant
  }
  return out
}

export const adminExperiments = new Hono()
  .get('/analytics/v2/experiments', (c) => {
    const rows = db.prepare(`SELECT e.key, e.name, e.variants_json AS variantsJson, e.active, e.created_at AS createdAt,
      (SELECT COUNT(*) FROM experiment_assignments a WHERE a.experiment_key=e.key) AS assigned
      FROM experiments e ORDER BY e.key`).all() as Array<Record<string, unknown>>
    return c.json({ ok: true, experiments: rows.map((r) => ({ ...r, variants: JSON.parse(String(r.variantsJson || '[]')) })) })
  })
  .post('/analytics/v2/experiments', zValidator('json', z.object({
    key: z.string().min(2).max(64).regex(/^[a-z0-9_-]+$/),
    name: z.string().min(1).max(120),
    variants: z.array(z.string().min(1).max(64)).min(2).max(10),
    active: z.boolean().optional(),
  })), (c) => {
    const b = c.req.valid('json')
    const now = Date.now()
    db.prepare(`INSERT INTO experiments(key,name,variants_json,active,created_at,updated_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(key) DO UPDATE SET name=excluded.name, variants_json=excluded.variants_json, active=excluded.active, updated_at=excluded.updated_at`)
      .run(b.key, b.name, JSON.stringify(b.variants), b.active ? 1 : 0, now, now)
    return c.json({ ok: true, key: b.key })
  })

import type Database from 'better-sqlite3'
import { buildCtx } from '../admin/analyticsV2/query'
import { summary } from '../admin/analyticsV2/reports'
import { log } from '../../lib/logBuffer'

function dayKey(d = new Date()): string { return d.toISOString().slice(0, 10) }

export function runDailyBrief(db: Database.Database, now = Date.now()): number {
  const date = dayKey(new Date(now))
  const stores = db.prepare(`SELECT e.store_uuid uuid, COALESCE(s.name,e.name,e.store_uuid) name FROM evotor_stores e LEFT JOIN stores s ON s.id=e.local_store_id`).all() as Array<{ uuid: string; name: string }>
  let created = 0
  for (const st of stores) {
    try {
      const ctx = buildCtx(db, { preset: 'yesterday', stores: st.uuid, compare: 'none' })
      const r = summary(db, ctx)
      const kpis = (r as any).kpis as Array<{ key: string; value: number }>
      const rev = kpis.find((k) => k.key === 'revenue')?.value ?? 0
      const checks = kpis.find((k) => k.key === 'checks')?.value ?? 0
      const title = `Сводка за ${ctx.range.fromDay}: ${st.name}`
      const body = `Выручка ${Math.round(Number(rev) / 100)} ₽, чеков ${Number(checks)}. Откройте аналитику для деталей.`
      const info = db.prepare(`INSERT OR IGNORE INTO ai_notifications(kind, title, body, store_uuid, dedupe_key, created_at) VALUES('daily_brief',?,?,?,?,?)`).run(title, body, st.uuid, `daily:${date}:${st.uuid}`, now)
      created += info.changes
    } catch (e) {
      log.warn('ai daily brief failed', { store: st.uuid, error: String(e).slice(0, 160) })
    }
  }
  return created
}

export function startAiBackgroundJobs(db: Database.Database): () => void {
  if (process.env.AI_BACKGROUND_JOBS === '0') return () => undefined
  const tick = () => { try { const n = runDailyBrief(db); if (n) log.info('ai daily briefs created', { count: n }) } catch (e) { log.warn('ai background failed', { error: String(e).slice(0, 160) }) } }
  const timer = setInterval(tick, 60 * 60_000)
  timer.unref?.()
  setTimeout(tick, 5000).unref?.()
  return () => clearInterval(timer)
}

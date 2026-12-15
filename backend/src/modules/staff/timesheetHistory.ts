/** Background historical Evotor documents load into timesheet/cash/sales facts. */
import type Database from 'better-sqlite3'
import { bad } from '../../lib/errors'
import { clientForStore, listActivePlainTokens } from '../../integrations/evotor/tokenStore'
import { backfillCashDocuments } from '../../integrations/evotor/cash/cashBackfill'
import { formatDateWithTime } from '../../integrations/evotor/client/EvotorClient'
import { validDay, validMonth } from './timesheet'

type Row = Record<string, any>

export type HistoryClient = {
  isConfigured?: boolean
  getDocuments: (storeId: string, since: string, until: string, types?: string, cursor?: string) => Promise<unknown>
}

export type HistoryJob = {
  id: number
  storeUuid: string | null
  fromDay: string
  toDay: string
  mode: string
  status: string
  totalStores: number
  totalWindows: number
  doneWindows: number
  seen: number
  ingested: number
  errors: number
  errorText: string | null
  result: unknown | null
  createdBy: string
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  updatedAt: number
}

function mapJob(r: Row): HistoryJob {
  let result: unknown | null = null
  if (r.result_json) { try { result = JSON.parse(r.result_json) } catch { /* ignore */ } }
  return {
    id: Number(r.id), storeUuid: r.store_uuid ?? null, fromDay: r.from_day, toDay: r.to_day, mode: r.mode, status: r.status,
    totalStores: Number(r.total_stores), totalWindows: Number(r.total_windows), doneWindows: Number(r.done_windows),
    seen: Number(r.seen), ingested: Number(r.ingested), errors: Number(r.errors), errorText: r.error_text ?? null,
    result, createdBy: r.created_by, createdAt: Number(r.created_at), startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null, updatedAt: Number(r.updated_at),
  }
}

function todayDay(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function addDaysStr(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + n))
  const p = (v: number) => String(v).padStart(2, '0')
  return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())}`
}

function daysBetween(a: string, b: string): number {
  const [y1, m1, d1] = a.split('-').map(Number)
  const [y2, m2, d2] = b.split('-').map(Number)
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000)
}

function windows(from: string, to: string): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = []
  let cur = from
  while (cur <= to) {
    const end = addDaysStr(cur, 89) // <= 90 day diff for existing Evotor backfill safeguard
    const wTo = end < to ? end : to
    out.push({ from: cur, to: wTo })
    if (wTo >= to) break
    cur = addDaysStr(wTo, 1)
  }
  return out
}

function storeList(db: Database.Database, storeUuid?: string | null): string[] {
  if (storeUuid) {
    const row = db.prepare(`SELECT store_uuid FROM evotor_stores WHERE store_uuid=?`).get(storeUuid) as { store_uuid: string } | undefined
    if (!row) throw bad('Store not found in Evotor stores', 404)
    return [row.store_uuid]
  }
  const rows = db.prepare(`SELECT store_uuid FROM evotor_stores ORDER BY store_uuid`).all() as Array<{ store_uuid: string }>
  if (!rows.length) throw bad('Точки Эвотора ещё не синхронизированы', 409)
  return rows.map((r) => r.store_uuid)
}

export function getHistoryJob(db: Database.Database, id: number): HistoryJob | null {
  const r = db.prepare(`SELECT * FROM timesheet_history_jobs WHERE id=?`).get(id) as Row | undefined
  return r ? mapJob(r) : null
}

export function listHistoryJobs(db: Database.Database, limit = 20): HistoryJob[] {
  return (db.prepare(`SELECT * FROM timesheet_history_jobs ORDER BY id DESC LIMIT ?`).all(limit) as Row[]).map(mapJob)
}

export function startTimesheetHistoryJob(
  db: Database.Database,
  input: { storeUuid?: string | null; from?: string | null; to?: string | null; all?: boolean; actor: string; now?: number },
  opts: { clientFactory?: (storeUuid: string) => HistoryClient } = {},
) {
  const now = input.now ?? Date.now()
  const to = (input.to || todayDay()).trim()
  if (!validDay(to)) throw bad('to must be YYYY-MM-DD', 400)
  let from = (input.from || '').trim()
  if (input.all) {
    from = from || (process.env.EVOTOR_HISTORY_START_DAY || '2018-01-01').trim()
    if (!validDay(from)) throw bad('EVOTOR_HISTORY_START_DAY must be YYYY-MM-DD', 400)
  } else {
    if (!from) throw bad('from required for period refresh', 400)
    if (!validDay(from)) throw bad('from must be YYYY-MM-DD', 400)
  }
  if (from > to) throw bad('from must be <= to', 400)
  // Basic sanity limit (protect from accidental 100-year range).
  if (daysBetween(from, to) > 365 * 12) throw bad('Диапазон истории слишком большой (максимум 12 лет)', 400)
  const stores = storeList(db, input.storeUuid)
  const tokenCount = listActivePlainTokens(db).length
  if (!tokenCount) throw bad('Токен Эвотор не настроен', 503)
  const win = windows(from, to)
  const running = db.prepare(`SELECT id FROM timesheet_history_jobs WHERE status IN ('queued','running') AND (store_uuid=? OR ? IS NULL OR store_uuid IS NULL) LIMIT 1`)
    .get(input.storeUuid ?? null, input.storeUuid ?? null) as { id: number } | undefined
  if (running) throw bad(`history_job_running:${running.id}`, 409)
  const totalWindows = stores.length * win.length
  const r = db.prepare(`
    INSERT INTO timesheet_history_jobs(store_uuid,from_day,to_day,mode,status,total_stores,total_windows,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)
  `).run(input.storeUuid ?? null, from, to, input.all ? 'all' : 'period', 'queued', stores.length, totalWindows, input.actor, now, now)
  const id = Number(r.lastInsertRowid)
  void opts.clientFactory
  return getHistoryJob(db, id)!
}

export async function runHistoryJob(
  db: Database.Database,
  jobId: number,
  opts: { clientFactory?: (storeUuid: string) => HistoryClient; now?: () => number } = {},
): Promise<HistoryJob> {
  const job = getHistoryJob(db, jobId)
  if (!job) throw bad('history job not found', 404)
  if (job.status === 'done' || job.status === 'failed') return job
  const started = opts.now?.() ?? Date.now()
  db.prepare(`UPDATE timesheet_history_jobs SET status='running', started_at=COALESCE(started_at,?), updated_at=? WHERE id=?`)
    .run(started, started, jobId)
  const stores = storeList(db, job.storeUuid)
  const win = windows(job.fromDay, job.toDay)
  let done = 0, seen = 0, ingested = 0, errors = 0
  const errorList: string[] = []
  try {
    for (const storeUuid of stores) {
      for (const w of win) {
        const client = opts.clientFactory ? opts.clientFactory(storeUuid) : clientForStore(db, storeUuid)
        if (!client || client.isConfigured === false) {
          errors++
          errorList.push(`${storeUuid}: токен Эвотор не настроен`)
        } else {
          try {
            const fromIso = formatDateWithTime(new Date(`${w.from}T00:00:00`), false)
            const toIso = formatDateWithTime(new Date(`${w.to}T23:59:59`), true)
            const r = await backfillCashDocuments(db, storeUuid, fromIso, toIso, client, { actor: job.createdBy, includeSales: true })
            seen += r.seen; ingested += r.ingested; errors += r.errors
            if (!r.ok) errorList.push(`${storeUuid} ${w.from}..${w.to}: ${r.reason ?? 'ошибки импорта'}`)
          } catch (e) {
            errors++
            errorList.push(`${storeUuid} ${w.from}..${w.to}: ${String(e).slice(0, 160)}`)
          }
        }
        done++
        const now = opts.now?.() ?? Date.now()
        db.prepare(`UPDATE timesheet_history_jobs SET status='running', done_windows=?, seen=?, ingested=?, errors=?, error_text=?, updated_at=? WHERE id=?`)
          .run(done, seen, ingested, errors, errorList.slice(0, 5).join('; ') || null, now, jobId)
      }
    }
    const now = opts.now?.() ?? Date.now()
    const result = { stores: stores.length, windows: win.length, from: job.fromDay, to: job.toDay, seen, ingested, errors, errorList: errorList.slice(0, 20) }
    db.prepare(`UPDATE timesheet_history_jobs SET status='done', done_windows=?, seen=?, ingested=?, errors=?, error_text=?, result_json=?, finished_at=?, updated_at=? WHERE id=?`)
      .run(done, seen, ingested, errors, errorList.slice(0, 5).join('; ') || null, JSON.stringify(result), now, now, jobId)
  } catch (e) {
    const now = opts.now?.() ?? Date.now()
    const msg = String(e).slice(0, 500)
    db.prepare(`UPDATE timesheet_history_jobs SET status='failed', done_windows=?, seen=?, ingested=?, errors=?, error_text=?, finished_at=?, updated_at=? WHERE id=?`)
      .run(done, seen, ingested, errors, msg, now, now, jobId)
  }
  return getHistoryJob(db, jobId)!
}

export { validMonth }

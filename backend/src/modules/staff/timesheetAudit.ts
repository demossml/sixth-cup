/** Append-only audit for timesheet plan/fact/rate/period/postings. */
import type Database from 'better-sqlite3'

export type TimesheetAuditInput = {
  storeUuid: string
  periodKey?: string | null
  entityType: string
  entityId?: string | number | null
  action: string
  before?: unknown
  after?: unknown
  reason?: string | null
  actor: string
  actorRole?: string | null
  revision?: number | null
  at?: number
}

export function auditTimesheet(db: Database.Database, input: TimesheetAuditInput): void {
  try {
    db.prepare(`
      INSERT INTO timesheet_audit_log(store_uuid, period_key, entity_type, entity_id, action, before_json, after_json, reason, actor, actor_role, revision, created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      input.storeUuid,
      input.periodKey ?? null,
      input.entityType,
      input.entityId != null ? String(input.entityId) : null,
      input.action,
      input.before !== undefined ? JSON.stringify(input.before) : null,
      input.after !== undefined ? JSON.stringify(input.after) : null,
      input.reason ?? null,
      input.actor,
      input.actorRole ?? null,
      input.revision ?? null,
      input.at ?? Date.now(),
    )
  } catch {
    /* audit must not break a business operation */
  }
}

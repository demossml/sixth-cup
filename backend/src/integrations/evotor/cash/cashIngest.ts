import type Database from 'better-sqlite3'
import { log, shortId } from '../../../lib/logBuffer'
import { getDayStartHour } from '../../../modules/admin/analyticsV2/settings'
import { tzForEvotorStore } from '../../../modules/admin/analyticsV2/settings'
import { moneyScaleForStore, sellInternals } from '../processing/SellHandler'
import { parseCashDocument, type ParsedCashOperation } from './cashParser'
import { emitEvent } from '../../../modules/external/webhooks'

type Obj = Record<string, unknown>

function employeeName(db: Database.Database, uuid: string | null | undefined): string | null {
  if (!uuid) return null
  try {
    const row = db.prepare(`SELECT name FROM evotor_employees WHERE employee_uuid=?`).get(uuid) as { name: string | null } | undefined
    return row?.name?.trim() || null
  } catch {
    return null
  }
}

function ensureShiftPlaceholder(db: Database.Database, storeUuid: string, op: ParsedCashOperation, now: number): void {
  if (!op.sessionId) return
  db.prepare(`
    INSERT OR IGNORE INTO cash_shifts(store_uuid,session_id,session_number,device_uuid,status,source,updated_at)
    VALUES(?,?,?,?,'UNKNOWN','poll',?)
  `).run(storeUuid, op.sessionId, op.sessionNumber, op.deviceUuid, now)
  if (op.sessionNumber || op.deviceUuid) {
    db.prepare(`
      UPDATE cash_shifts SET
        session_number=COALESCE(cash_shifts.session_number, ?),
        device_uuid=COALESCE(cash_shifts.device_uuid, ?),
        updated_at=?
      WHERE store_uuid=? AND session_id=?
    `).run(op.sessionNumber, op.deviceUuid, now, storeUuid, op.sessionId)
  }
}

function upsertShift(db: Database.Database, storeUuid: string, op: ParsedCashOperation, now: number): void {
  if (!op.sessionId) return
  const sh = op.shift
  if (!sh) {
    ensureShiftPlaceholder(db, storeUuid, op, now)
    return
  }
  const openName = employeeName(db, sh.openedByUuid)
  const closeName = employeeName(db, sh.closedByUuid)
  db.prepare(`
    INSERT INTO cash_shifts(
      store_uuid,session_id,session_number,device_uuid,opened_at,opened_by_uuid,opened_by_code,opened_by_name,
      closed_at,closed_by_uuid,closed_by_code,closed_by_name,revenue_kop,cash_close_kop,status,source,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(store_uuid,session_id) DO UPDATE SET
      session_number=COALESCE(cash_shifts.session_number, excluded.session_number),
      device_uuid=COALESCE(cash_shifts.device_uuid, excluded.device_uuid),
      opened_at=COALESCE(cash_shifts.opened_at, excluded.opened_at),
      opened_by_uuid=COALESCE(cash_shifts.opened_by_uuid, excluded.opened_by_uuid),
      opened_by_code=COALESCE(cash_shifts.opened_by_code, excluded.opened_by_code),
      opened_by_name=COALESCE(cash_shifts.opened_by_name, excluded.opened_by_name),
      closed_at=COALESCE(cash_shifts.closed_at, excluded.closed_at),
      closed_by_uuid=COALESCE(cash_shifts.closed_by_uuid, excluded.closed_by_uuid),
      closed_by_code=COALESCE(cash_shifts.closed_by_code, excluded.closed_by_code),
      closed_by_name=COALESCE(cash_shifts.closed_by_name, excluded.closed_by_name),
      revenue_kop=COALESCE(excluded.revenue_kop, cash_shifts.revenue_kop),
      cash_close_kop=COALESCE(excluded.cash_close_kop, cash_shifts.cash_close_kop),
      status=CASE
        WHEN cash_shifts.status='CLOSED' THEN 'CLOSED'
        WHEN excluded.status='CLOSED' THEN 'CLOSED'
        WHEN excluded.status<>'UNKNOWN' THEN excluded.status
        ELSE cash_shifts.status
      END,
      updated_at=excluded.updated_at
  `).run(
    storeUuid, op.sessionId, op.sessionNumber, op.deviceUuid, sh.openedAt ?? null,
    sh.openedByUuid ?? null, sh.openedByCode ?? null, openName,
    sh.closedAt ?? null, sh.closedByUuid ?? null, sh.closedByCode ?? null, closeName,
    sh.revenueKop ?? null, sh.cashCloseKop ?? null, sh.status ?? 'UNKNOWN',
    'poll', now,
  )
}

export const CASH_PARSER_VERSION = 2

export function ingestCashDocument(
  db: Database.Database,
  storeUuid: string,
  doc: Obj,
  opts: { now?: number; source?: 'poll' | 'backfill'; timezone?: string; dayStartHour?: number } = {},
): { ok: boolean; reason?: string; docId?: string; warning?: string } {
  const scale = moneyScaleForStore(db, storeUuid)
  const parsed = parseCashDocument(doc, {
    timezone: opts.timezone ?? tzForEvotorStore(db, storeUuid),
    dayStartHour: opts.dayStartHour ?? getDayStartHour(db),
    scale,
    now: opts.now,
  })
  if (!parsed) return { ok: false, reason: 'unsupported_or_invalid_document' }

  const now = opts.now ?? Date.now()
  const empName = employeeName(db, parsed.employeeUuid)
  try {
    db.transaction(() => {
      db.prepare(`
        INSERT INTO cash_operations(
          store_uuid,doc_id,session_id,session_number,device_uuid,type,occurred_at,local_day,local_hour,
          employee_uuid,employee_code,employee_name_snapshot,total_kop,cash_kop,card_kop,other_kop,unknown_kop,
          category_id,category_name,receiver,fiscal_document_number,base_doc_id,note,created_at,updated_at,parser_version
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(store_uuid,doc_id) DO UPDATE SET
          session_id=excluded.session_id, session_number=excluded.session_number, device_uuid=excluded.device_uuid,
          type=excluded.type, occurred_at=excluded.occurred_at, local_day=excluded.local_day, local_hour=excluded.local_hour,
          employee_uuid=excluded.employee_uuid, employee_code=excluded.employee_code,
          employee_name_snapshot=excluded.employee_name_snapshot,
          total_kop=excluded.total_kop, cash_kop=excluded.cash_kop, card_kop=excluded.card_kop,
          other_kop=excluded.other_kop, unknown_kop=excluded.unknown_kop,
          category_id=excluded.category_id, category_name=excluded.category_name, receiver=excluded.receiver,
          fiscal_document_number=excluded.fiscal_document_number, base_doc_id=excluded.base_doc_id,
          updated_at=excluded.updated_at, parser_version=excluded.parser_version
      `).run(
        storeUuid, parsed.docId, parsed.sessionId, parsed.sessionNumber, parsed.deviceUuid, parsed.type,
        parsed.occurredAt, parsed.localDay, parsed.localHour,
        parsed.employeeUuid, parsed.employeeCode, empName,
        parsed.totalKop, parsed.cashKop, parsed.cardKop, parsed.otherKop, parsed.unknownKop,
        parsed.categoryId, parsed.categoryName, parsed.receiver, parsed.fiscalDocumentNumber, parsed.baseDocId,
        null, now, now, CASH_PARSER_VERSION,
      )
      db.prepare(`DELETE FROM cash_payments WHERE store_uuid=? AND doc_id=?`).run(storeUuid, parsed.docId)
      const insPay = db.prepare(`
        INSERT INTO cash_payments(store_uuid,doc_id,line_no,method,system_code,system_name,amount_kop)
        VALUES(?,?,?,?,?,?,?)
      `)
      for (const p of parsed.payments) {
        insPay.run(storeUuid, parsed.docId, p.lineNo, p.method, p.systemCode, p.systemName, p.amountKop)
      }
      upsertShift(db, storeUuid, parsed, now)
    })()
    if (!parsed.sessionId) return { ok: true, docId: parsed.docId, warning: 'missing_session' }
    if (parsed.type === 'OPEN_SESSION' || parsed.type === 'CLOSE_SESSION') {
      try { emitEvent(db, { type: parsed.type === 'OPEN_SESSION' ? 'shift.opened' : 'shift.closed', storeUuid, data: { docId: parsed.docId, sessionId: parsed.sessionId, type: parsed.type, employeeUuid: parsed.employeeUuid }, actor: { type: 'system' } }) } catch { /* ignore */ }
    }
    return { ok: true, docId: parsed.docId }
  } catch (e) {
    log.error('cash ingest failed', {
      doc: shortId(parsed.docId, 8),
      store: shortId(storeUuid),
      error: String(e).slice(0, 240),
    })
    return { ok: false, reason: String(e) }
  }
}

/** Для тестов парсера/ингеста: прочитать cash_payments суммы по методам. */
export function sumCashPayments(db: Database.Database, storeUuid: string, docId: string): Record<string, number> {
  const rows = db.prepare(`SELECT method, amount_kop AS amount FROM cash_payments WHERE store_uuid=? AND doc_id=?`).all(storeUuid, docId) as { method: string; amount: number }[]
  const out: Record<string, number> = {}
  for (const r of rows) out[r.method] = (out[r.method] ?? 0) + r.amount
  return out
}

/**
 * История выдачи карт лояльности: кто, где и по какому каналу создал карту.
 *
 * Нужна для отчёта по продавцам. Гостевые авто-карты пишутся с is_guest_card=1
 * и по умолчанию не считаются «новыми картами продавца».
 */
import type Database from 'better-sqlite3'

export type CardIssuanceInput = {
  userId: number
  cardId: string | null
  storeUuid?: string | null
  employeeUuid?: string | null
  staffId?: number | null
  deviceUuid?: string | null
  source?: string | null
  isGuestCard?: boolean
  createdBy?: string | null
  createdAt?: number
}

export function ensureCardIssuancesTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS card_issuances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    card_id TEXT,
    created_at INTEGER NOT NULL,
    store_uuid TEXT,
    employee_uuid TEXT,
    staff_id INTEGER,
    device_uuid TEXT,
    source TEXT NOT NULL DEFAULT 'unknown',
    is_guest_card INTEGER NOT NULL DEFAULT 0,
    created_by TEXT
  )`)
}

export function recordCardIssuance(db: Database.Database, input: CardIssuanceInput): void {
  try {
    ensureCardIssuancesTable(db)
    const clean = (v: string | null | undefined) => {
      const s = String(v ?? '').trim()
      return s ? s.slice(0, 120) : null
    }
    db.prepare(
      `INSERT INTO card_issuances(user_id, card_id, created_at, store_uuid, employee_uuid, staff_id, device_uuid, source, is_guest_card, created_by)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      input.userId,
      clean(input.cardId),
      input.createdAt ?? Date.now(),
      clean(input.storeUuid),
      clean(input.employeeUuid),
      input.staffId ?? null,
      clean(input.deviceUuid),
      clean(input.source) ?? 'unknown',
      input.isGuestCard ? 1 : 0,
      clean(input.createdBy),
    )
  } catch {
    // Отчёт не должен ломать регистрацию карты: таблица может отсутствовать на старой БД.
  }
}

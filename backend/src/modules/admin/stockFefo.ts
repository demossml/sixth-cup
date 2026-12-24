/**
 * Единый помощник списания по FEFO (Q-08, Q-09).
 *
 * D-20: подходят партии своей точки и «общего склада» (NULL), чужая точка — никогда.
 * Порядок: ближайший срок годности, партии без срока в конце, затем id.
 *
 * Любое списание (продажа, инвентаризация, возврат поставщику, ручное списание) идёт через
 * эту функцию, поэтому `Σ stock_movements.qty` и `Σ stock_batches.qty_left` не расходятся.
 */
import type Database from 'better-sqlite3'

/**
 * P08: есть ли в `stock_movements` колонки стоимости (миграция 081).
 * Старые/тестовые базы их не знают — тогда пишем движения как раньше, без цены.
 * Кэш на соединение, чтобы не читать PRAGMA на каждое движение.
 */
const costColumns = new WeakMap<object, boolean>()

export function hasMovementCostColumns(db: Database.Database): boolean {
  const key = db as unknown as object
  const cached = costColumns.get(key)
  if (cached != null) return cached
  let ok = false
  try {
    ok = (db.prepare('PRAGMA table_info(stock_movements)').all() as { name: string }[]).some(
      (c) => c.name === 'cogs_kop',
    )
  } catch {
    ok = false
  }
  costColumns.set(key, ok)
  return ok
}

export type ConsumeFefoInput = {
  stockItemId: number
  /** Сколько нужно списать (положительное число в единице позиции). */
  need: number
  /** `null` — списываем с общего склада с любых партий. */
  storeUuid: string | null
  kind: 'sale_out' | 'inventory_adj' | 'return' | 'write_off' | 'sale_back' | 'transfer_out'
  docType: string
  docId: string | number
  note: string
  noBatchNote: string
  now: number
  refDocId?: string | null
}

/** Возвращает величину нехватки (0 — партий хватило). */
export function consumeFefo(db: Database.Database, o: ConsumeFefoInput): number {
  const batches = db
    .prepare(
      `SELECT id, qty_left AS qtyLeft, unit_cost_kop AS unitCostKop FROM stock_batches
       WHERE stock_item_id=? AND qty_left>0 AND (? IS NULL OR store_uuid=? OR store_uuid IS NULL)
       ORDER BY CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END, expires_at ASC, id ASC`,
    )
    .all(o.stockItemId, o.storeUuid, o.storeUuid) as { id: number; qtyLeft: number; unitCostKop: number | null }[]

  const take = db.prepare(`UPDATE stock_batches SET qty_left = qty_left - ? WHERE id=?`)
  // P08: цена и стоимость пишутся, только если колонки есть (миграция 081).
  // Prepare — ленивый: better-sqlite3 проверяет имена колонок уже на prepare, поэтому
  // на базе без миграции SQL с новыми колонками готовить нельзя.
  const withCost = hasMovementCostColumns(db)
  type InsertStmt = { run: (...args: unknown[]) => unknown }
  let insWith: InsertStmt | null = null
  let insPlain: InsertStmt | null = null
  /** Стоимость движения: знак как у qty (см. комментарий миграции 081). */
  const insert = (batchId: number | null, qty: number, note: string, unitCostKop: number | null) => {
    const unit = unitCostKop != null && Number.isFinite(Number(unitCostKop)) ? Math.round(Number(unitCostKop)) : null
    if (!withCost) {
      insPlain ??= db.prepare(
        `INSERT INTO stock_movements(stock_item_id, batch_id, store_uuid, qty, kind, doc_type, doc_id, ref_doc_id, note, created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ) as never
      insPlain.run(o.stockItemId, batchId, o.storeUuid, qty, o.kind, o.docType, o.docId, o.refDocId ?? null, note, o.now)
      return
    }
    insWith ??= db.prepare(
      `INSERT INTO stock_movements(stock_item_id, batch_id, store_uuid, qty, kind, doc_type, doc_id, ref_doc_id, note, created_at, unit_cost_kop, cogs_kop)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    ) as never
    const cogs = unit == null ? null : Math.round(unit * qty)
    insWith.run(o.stockItemId, batchId, o.storeUuid, qty, o.kind, o.docType, o.docId, o.refDocId ?? null, note, o.now, unit, cogs)
  }

  let left = o.need
  for (const b of batches) {
    if (left <= 1e-9) break
    const part = Math.min(b.qtyLeft, left)
    if (!(part > 0)) continue
    take.run(part, b.id)
    insert(b.id, -part, o.note, b.unitCostKop)
    left -= part
  }
  if (left > 1e-9) {
    // Нехватка (D-21): доводим движение без партии, чтобы остаток ушёл в минус и был виден.
    // Цены у такой строки нет — стоимость неизвестна (не выдумываем ноль).
    insert(null, -left, o.noBatchNote, null)
    // Keep shortage observable for every FEFO consumer (sales, writeoff, inventory).
    // Minimal unit-test DBs may not have migration 168 yet; exception recording is best-effort.
    try {
      db.prepare(
        `INSERT INTO stock_exceptions(code, doc_type, doc_id, store_uuid, stock_item_id, details_json, status, created_at)
         VALUES('negative_stock', ?, ?, ?, ?, ?, 'open', ?)`,
      ).run(
        o.docType,
        String(o.docId),
        o.storeUuid,
        o.stockItemId,
        JSON.stringify({ shortage: left, kind: o.kind }),
        o.now,
      )
    } catch { /* stock_exceptions table is optional in old/minimal DBs */ }
  }
  return Math.max(0, left)
}

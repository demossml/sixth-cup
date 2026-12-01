/**
 * Запись строк продаж в `sales_lines` — факты чеков для отчётов маржи/ABC.
 *
 * Зачем: таблицу читают «Прибыльность», ABC, «продано за 30 дней», аналитика и статистика
 * персонала, но писателя в коде не было — отчёты считались по пустоте.
 *
 * Правила этого модуля (P01 серии admin-ops):
 *  • только запись в отчётную таблицу; склад, нормы, себестоимость и касса не затрагиваются;
 *  • идемпотентность на существующем UNIQUE(store_uuid, doc_id, evotor_product_uuid):
 *    повторный разбор того же чека не создаёт дублей;
 *  • позиция без `evotor_product_uuid` получает синтетический ключ `noid:<индекс>`:
 *    иначе в SQLite несколько NULL не конфликтуют и повторный разбор удвоил бы выручку;
 *  • NULL-поля `sales_lines` не «изобретаем»: `closed_at` — миллисекунды, как у
 *    `evotor_docs.close_date_ms` (читатели сравнивают с `Date.now()`).
 *
 * Вызовов из hot path (PollService/StockHandler/routes) на этом шаге нет — это отдельные промпты.
 */

import { moneyScaleForStore, sellInternals } from '../../integrations/evotor/processing/SellHandler'

type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => Record<string, unknown> | undefined
    all: (...args: unknown[]) => Record<string, unknown>[]
    run: (...args: unknown[]) => { changes: number }
  }
  exec: (sql: string) => void
  transaction?: <T>(fn: () => T) => () => T
}

function tx<T>(db: Db, fn: () => T): T {
  const runner = (db as unknown as { transaction?: (f: () => T) => () => T }).transaction
  if (typeof runner !== 'function') return fn()
  return runner.call(db, fn)()
}

/** Схема 1:1 с миграцией `010_admin_assignments_sales.sql` (только IF NOT EXISTS). */
const SALES_LINES_DDL = `
CREATE TABLE IF NOT EXISTS sales_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  product_id INTEGER,
  evotor_product_uuid TEXT,
  name_snapshot TEXT,
  qty REAL NOT NULL DEFAULT 1,
  sum_kopecks INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER,
  UNIQUE(store_uuid, doc_id, evotor_product_uuid)
);
CREATE INDEX IF NOT EXISTS idx_sales_lines_closed ON sales_lines(closed_at);
CREATE INDEX IF NOT EXISTS idx_sales_lines_store ON sales_lines(store_uuid);
`

/** No-op на проде (таблица есть с миграции 010); нужен тестам и новым базам. */
export function ensureSalesLinesTable(db: Db): void {
  db.exec(SALES_LINES_DDL)
}

export type SalesLineRow = {
  storeUuid: string
  docId: string
  /** UUID позиции в Эвоторе. null → синтетический ключ `noid:<index>` (см. ниже). */
  evotorProductUuid: string | null
  /** Локальный товар каталога, если связь с точкой известна. */
  productId?: number | null
  nameSnapshot?: string | null
  /** Количество, шт. (дробное для весового товара). */
  qty: number
  /** Сумма позиции, копейки. */
  sumKopecks: number
  /** Время закрытия чека, мс (`evotor_docs.close_date_ms`). */
  closedAt?: number | null
  /** Индекс позиции в чеке — только для синтетического ключа при пустом uuid. */
  positionIndex?: number
}

/**
 * Одна строка продажи. `INSERT OR IGNORE` по UNIQUE-ключу:
 * повторный разбор того же чека не дублирует и не перезаписывает уже сохранённую строку
 * (правки задним числом в отчётной таблице не нужны).
 */
export function upsertSalesLine(db: Db, row: SalesLineRow): boolean {
  const storeUuid = String(row.storeUuid ?? '').trim()
  const docId = String(row.docId ?? '').trim()
  if (!storeUuid || !docId) return false
  const uuid = String(row.evotorProductUuid ?? '').trim() || syntheticKey(row.positionIndex)
  const res = db
    .prepare(
      `INSERT OR IGNORE INTO sales_lines
         (store_uuid, doc_id, product_id, evotor_product_uuid, name_snapshot, qty, sum_kopecks, closed_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    )
    .run(
      storeUuid,
      docId,
      row.productId == null ? null : Number(row.productId),
      uuid,
      row.nameSnapshot == null ? null : String(row.nameSnapshot),
      Number(row.qty) || 0,
      Math.round(Number(row.sumKopecks) || 0),
      row.closedAt == null ? null : Number(row.closedAt),
    )
  return res.changes > 0
}

/** Ключ для позиции без uuid Эвотора: детерминированный по номеру позиции в чеке. */
function syntheticKey(positionIndex: number | undefined): string {
  const idx = Number.isInteger(positionIndex) && Number(positionIndex) >= 0 ? Number(positionIndex) : 0
  return `noid:${idx}`
}

export type SellDocLine = {
  evotorProductUuid: string | null
  qty: number
  sumKopecks: number
  nameSnapshot?: string | null
}

export type UpsertDocResult = {
  /** Сколько строк реально добавлено. */
  inserted: number
  /** Сколько позиций уже было (повторный разбор) или отброшено как пустые. */
  skipped: number
  /** Сколько позиций пришло на вход. */
  total: number
}

/**
 * Записать все позиции чека. Позиции уже распарсены вызывающим кодом
 * (бэкфилл из `evotor_docs.wl_json` и live-запись из StockHandler — отдельные шаги).
 *
 * `product_id` подтягиваем одним запросом по `product_store_links`
 * (в Эвотор один и тот же uuid может встречаться у разных точек, поэтому берём первый
 * по возрастанию id — этого достаточно для отчётов и не создаёт новых таблиц).
 */
export function upsertSalesLinesFromSellDoc(
  db: Db,
  args: { storeUuid: string; docId: string; closedAt?: number | null; lines: SellDocLine[] },
): UpsertDocResult {
  const storeUuid = String(args.storeUuid ?? '').trim()
  const docId = String(args.docId ?? '').trim()
  const total = Array.isArray(args.lines) ? args.lines.length : 0
  if (!storeUuid || !docId || total === 0) return { inserted: 0, skipped: 0, total }

  const uuids = [...new Set(
    args.lines.map((l) => String(l?.evotorProductUuid ?? '').trim()).filter((u) => u !== ''),
  )]
  const productIdByUuid = new Map<string, number>()
  if (uuids.length) {
    const placeholders = uuids.map(() => '?').join(',')
    const rows = db
      .prepare(
        `SELECT evotor_uuid AS uuid, product_id AS productId
           FROM product_store_links
          WHERE evotor_uuid IN (${placeholders})
          ORDER BY product_id`,
      )
      .all(...uuids) as { uuid: string; productId: number }[]
    for (const r of rows) {
      const key = String(r.uuid)
      if (!productIdByUuid.has(key)) productIdByUuid.set(key, Number(r.productId))
    }
  }

  return tx(db, () => {
    let inserted = 0
    let skipped = 0
    args.lines.forEach((line, index) => {
      const qty = Number(line?.qty) || 0
      // Нулевое количество — не продажа (позиция удалена/возврат уже учтён отдельным чеком).
      if (!(qty > 0)) {
        skipped += 1
        return
      }
      const uuid = String(line?.evotorProductUuid ?? '').trim() || null
      const added = upsertSalesLine(db, {
        storeUuid,
        docId,
        evotorProductUuid: uuid,
        // Синтетический ключ не должен попадать в product_id: там нет связи с каталогом.
        productId: uuid ? productIdByUuid.get(uuid) ?? null : null,
        nameSnapshot: line?.nameSnapshot ?? null,
        qty,
        sumKopecks: line?.sumKopecks ?? 0,
        closedAt: args.closedAt ?? null,
        positionIndex: index,
      })
      if (added) inserted += 1
      else skipped += 1
    })
    return { inserted, skipped, total }
  })
}

/* ─────────────── P02: разбор документа и бэкфилл ─────────────── */

export type ParsedDocLines = {
  docId: string | null
  /** Позиции в том виде, в котором их ждёт `upsertSalesLinesFromSellDoc`. */
  lines: SellDocLine[]
}

/**
 * Позиции чека для отчётных продаж — **тем же** разбором, что у лояльности и склада:
 * `sellInternals` (фильтр позиций, uuid, количество, название) + масштаб денег точки
 * (`moneyScaleForStore` / `docUsesKopecks`). Второго парсера здесь нет намеренно.
 */
export function salesLinesFromDocument(
  db: Db,
  storeUuid: string,
  doc: Record<string, unknown>,
): ParsedDocLines {
  const txs = sellInternals.transactions(doc)
  const positions = sellInternals.positionsOf(txs)
  const alreadyKopecks = sellInternals.docUsesKopecks(positions, moneyScaleForStore(db as never, storeUuid))
  const lines = positions
    .map((tx) => ({
      evotorProductUuid: sellInternals.productUuid(tx),
      qty: sellInternals.qty(tx),
      sumKopecks: sellInternals.positionSumKopecks(tx, alreadyKopecks),
      nameSnapshot: sellInternals.positionName(tx),
    }))
    // Позиции без количества — не продажа (нулевая строка/удалённая позиция).
    .filter((l) => l.qty > 0)
  return { docId: sellInternals.documentIdOf(doc), lines }
}

/**
 * Время закрытия чека для `sales_lines.closed_at` (мс, как `evotor_docs.close_date_ms`):
 * сначала сохранённый документ в БД (он пишется раньше обработки), затем поле самого
 * документа по тем же правилам, что `PollService.closeDateMs`, в крайнем случае «сейчас».
 */
function closedAtOf(db: Db, storeUuid: string, docId: string, doc: Record<string, unknown>): number {
  try {
    const row = db
      .prepare('SELECT close_date_ms AS closeMs FROM evotor_docs WHERE store_uuid=? AND doc_id=?')
      .get(storeUuid, docId) as { closeMs: number | null } | undefined
    if (row?.closeMs != null && Number(row.closeMs) > 0) return Number(row.closeMs)
  } catch {
    /* таблицы нет (юнит-контекст) — падать не из-за отчётности */
  }
  const raw = doc.closeDate ?? doc.close_date
  if (typeof raw === 'number') return raw > 1e12 ? raw : raw * 1000
  if (typeof raw === 'string') {
    const t = Date.parse(raw.replace(' ', 'T'))
    if (!Number.isNaN(t)) return t
  }
  return Date.now()
}

export type RecordSalesResult = UpsertDocResult & { docId: string | null }

/**
 * P03: запись продаж из обработки чека (вызывается из `StockHandler` в изоляции).
 * Возвращает статистику; сам не бросает — вызывающий всё равно оборачивает в try/catch.
 */
export function recordSalesForDocument(
  db: Db,
  storeUuid: string,
  doc: Record<string, unknown>,
): RecordSalesResult {
  ensureSalesLinesTable(db)
  const docId = sellInternals.documentIdOf(doc)
  if (!docId) return { docId: null, inserted: 0, skipped: 0, total: 0 }
  const parsed = salesLinesFromDocument(db, storeUuid, doc)
  if (!parsed.lines.length) return { docId, inserted: 0, skipped: 0, total: 0 }
  const applied = upsertSalesLinesFromSellDoc(db, {
    storeUuid,
    docId,
    closedAt: closedAtOf(db, storeUuid, docId, doc),
    lines: parsed.lines,
  })
  return { docId, ...applied }
}

export type BackfillError = { docId: string; error: string }

export type BackfillResult = {
  dryRun: boolean
  docsScanned: number
  docsSkipped: number
  linesUpserted: number
  linesSkipped: number
  errors: BackfillError[]
}

/** Сколько ошибок хранить в ответе: остальные попадают только в счётчик. */
const MAX_REPORTED_ERRORS = 10

/**
 * Бэкфилл `sales_lines` из уже сохранённых чеков (`evotor_docs.wl_json`).
 *
 * Идемпотентен: повторный прогон не создаёт дублей (UNIQUE + `INSERT OR IGNORE`).
 * `dryRun: true` — считает, что было бы записано, ничего не меняя.
 * Ошибка разбора одного документа не останавливает остальные: она попадает в `errors`.
 *
 * Вызывается только вручную (админ-эндпоинт), из hot path не вызывается.
 */
export function backfillSalesLines(
  db: Db,
  opts: { fromMs?: number | null; toMs?: number | null; dryRun?: boolean; limit?: number } = {},
): BackfillResult {
  ensureSalesLinesTable(db)
  const dryRun = opts.dryRun !== false // безопасное поведение по умолчанию
  const limit = Math.min(50_000, Math.max(1, Number(opts.limit) || 5_000))
  const where: string[] = [`type='SELL'`, `status='PROCESSED'`, `wl_json IS NOT NULL`]
  const args: unknown[] = []
  if (opts.fromMs != null && Number.isFinite(Number(opts.fromMs))) {
    where.push('close_date_ms >= ?')
    args.push(Number(opts.fromMs))
  }
  if (opts.toMs != null && Number.isFinite(Number(opts.toMs))) {
    where.push('close_date_ms <= ?')
    args.push(Number(opts.toMs))
  }
  const docs = db
    .prepare(
      `SELECT store_uuid AS storeUuid, doc_id AS docId, close_date_ms AS closeMs, wl_json AS wlJson
         FROM evotor_docs
        WHERE ${where.join(' AND ')}
        ORDER BY close_date_ms ASC
        LIMIT ?`,
    )
    .all(...args, limit) as { storeUuid: string; docId: string; closeMs: number | null; wlJson: string }[]

  const result: BackfillResult = {
    dryRun,
    docsScanned: docs.length,
    docsSkipped: 0,
    linesUpserted: 0,
    linesSkipped: 0,
    errors: [],
  }
  const existsStmt = db.prepare(
    `SELECT 1 AS x FROM sales_lines WHERE store_uuid=? AND doc_id=? AND evotor_product_uuid=? LIMIT 1`,
  )

  for (const row of docs) {
    let parsed: unknown
    try {
      parsed = JSON.parse(String(row.wlJson))
    } catch {
      result.docsSkipped += 1
      if (result.errors.length < MAX_REPORTED_ERRORS) {
        result.errors.push({ docId: String(row.docId), error: 'bad_json' })
      }
      continue
    }
    if (!parsed || typeof parsed !== 'object') {
      result.docsSkipped += 1
      if (result.errors.length < MAX_REPORTED_ERRORS) {
        result.errors.push({ docId: String(row.docId), error: 'not_an_object' })
      }
      continue
    }
    try {
      const storeUuid = String(row.storeUuid)
      const { lines } = salesLinesFromDocument(db, storeUuid, parsed as Record<string, unknown>)
      if (!lines.length) {
        result.docsSkipped += 1
        continue
      }
      if (dryRun) {
        lines.forEach((line, index) => {
          const key = String(line.evotorProductUuid ?? '').trim() || `noid:${index}`
          const already = existsStmt.get(storeUuid, String(row.docId), key)
          if (already) result.linesSkipped += 1
          else result.linesUpserted += 1
        })
        continue
      }
      const applied = upsertSalesLinesFromSellDoc(db, {
        storeUuid,
        docId: String(row.docId),
        closedAt: row.closeMs == null ? null : Number(row.closeMs),
        lines,
      })
      result.linesUpserted += applied.inserted
      result.linesSkipped += applied.skipped
    } catch (e) {
      result.docsSkipped += 1
      if (result.errors.length < MAX_REPORTED_ERRORS) {
        result.errors.push({ docId: String(row.docId), error: String((e as Error)?.message ?? e).slice(0, 200) })
      }
    }
  }
  return result
}

/**
 * Учётная цена ОДНОЙ позиции склада — без новой модели себестоимости.
 *
 * Зачем отдельный модуль: инвентаризация (излишек) и склад должны брать цену из того же
 * расчёта, что «Себестоимость» и техкарты (`weightedCostKop` + окно `priceWindowStart`
 * от последней полной инвентаризации). Импортировать `costTechCards` из `stock.ts` нельзя —
 * там встречный импорт (`stockItemLinks`), получился бы цикл модулей; поэтому общий расчёт
 * для одной позиции живёт здесь и используется обеими сторонами.
 *
 * Значения возвращаются как есть: `costKop: null` означает «цены нет» (нет накладных,
 * нет истории, ручная цена не задана). Ноль вместо null не подставляем — это разные вещи.
 */
import type Database from 'better-sqlite3'
import { priceWindowStart, weightedCostKop } from './costCalc'
import type { PricePoint, PurchasePoint, UnitCost } from './costCalc'

const DAY_MS = 24 * 3600_000

/** Дата последней ПОЛНОЙ проведённой инвентаризации (тот же критерий, что в costTechCards). */
export function lastFullInventoryAt(db: Database.Database, storeUuid = ''): number | null {
  try {
    const row = db
      .prepare(`SELECT MAX(posted_at) AS at FROM inventory_docs WHERE status='posted' AND kind='full' ${storeUuid ? `AND (store_uuid=? OR store_uuid IS NULL OR store_uuid='')` : ''}`)
      .get(...(storeUuid ? [storeUuid] : [])) as { at: number | null } | undefined
    return row?.at ?? null
  } catch {
    return null
  }
}

/**
 * Учётная цена позиции (копейки за базовую единицу).
 * `windowDays` — как у `unitCostMap` в техкартах: 90 дней или с последней полной инвентаризации.
 */
export function itemCostKop(
  db: Database.Database,
  stockItemId: number,
  opts: { at?: number; windowDays?: number; storeUuid?: string } = {},
): UnitCost {
  const at = Number(opts.at ?? Date.now())
  const windowDays = Number(opts.windowDays ?? 90)
  const since = priceWindowStart(at, lastFullInventoryAt(db, opts.storeUuid ?? ''), windowDays)

  let purchases: PurchasePoint[] = []
  try {
    // Фактические поступления: частичные приёмки и полные накладные попадают сюда
    // через stock_movements purchase_in, поэтому средняя не зависит от статуса шапки.
    purchases = (
      db
        .prepare(
          `SELECT created_at AS at, qty, unit_cost_kop AS unitCostKop
             FROM stock_movements
            WHERE kind='purchase_in' AND qty > 0 AND unit_cost_kop IS NOT NULL
              AND created_at >= ? AND created_at <= ? AND stock_item_id = ?
              ${opts.storeUuid ? `AND (store_uuid=? OR store_uuid IS NULL OR store_uuid='')` : ''}`,
        )
        .all(since, at, stockItemId, ...(opts.storeUuid ? [opts.storeUuid] : [])) as PurchasePoint[]
    ).map((p) => ({ at: Number(p.at), qty: Number(p.qty), unitCostKop: Number(p.unitCostKop) }))
  } catch {
    purchases = []
  }
  if (!purchases.length) {
    try {
      purchases = (
        db
          .prepare(
            `SELECT i.posted_at AS at, l.qty, l.unit_cost_kop AS unitCostKop
               FROM purchase_invoice_lines l
               JOIN purchase_invoices i ON i.id = l.invoice_id
              WHERE i.status = 'posted' AND i.posted_at >= ? AND i.posted_at <= ? AND l.stock_item_id = ?
                ${opts.storeUuid ? `AND (i.store_uuid=? OR i.store_uuid IS NULL OR i.store_uuid='')` : ''}`,
          )
          .all(since, at, stockItemId, ...(opts.storeUuid ? [opts.storeUuid] : [])) as PurchasePoint[]
      ).map((p) => ({ at: Number(p.at), qty: Number(p.qty), unitCostKop: Number(p.unitCostKop) }))
    } catch {
      purchases = []
    }
  }

  let history: PricePoint[] = []
  let manualKop: number | null = null
  let priceMode: 'auto' | 'manual' = 'auto'
  try {
    history = (
      db
        .prepare('SELECT at, cost_kop AS costKop, source FROM stock_item_cost_history WHERE stock_item_id = ?')
        .all(stockItemId) as PricePoint[]
    ).filter((p) => p.source !== 'manual' && Number(p.at) <= at)
    const item = db
      .prepare('SELECT manual_cost_kop AS manualCostKop, package_qty AS packageQty, package_price_kop AS packagePriceKop, price_mode AS priceMode FROM stock_items WHERE id = ?')
      .get(stockItemId) as { manualCostKop: number | null; packageQty: number | null; packagePriceKop: number | null; priceMode: 'auto' | 'manual' } | undefined
    priceMode = item?.priceMode === 'manual' ? 'manual' : 'auto'
    manualKop = priceMode === 'manual'
      ? item?.packagePriceKop != null && item?.packageQty != null && item.packageQty > 0
        ? Number(item.packagePriceKop) / Number(item.packageQty)
        : item?.manualCostKop == null ? null : Number(item.manualCostKop)
      : null
  } catch {
    /* старые базы без истории цен — считаем по накладным */
  }

  return weightedCostKop(purchases, { since, history, manualKop, priceMode })
}

export const itemCostInternals = { DAY_MS }

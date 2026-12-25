/**
 * Списание сырья на складе по нормам `product_stock_norms` на каждый чек кассы (Q-01).
 *
 * Вызывается из `PollService` (а не из `handleSell`), чтобы склад работал и на чеках
 * без карты лояльности. Ошибки не глотаются: их обрабатывает вызывающий код (Q-05).
 *
 * D-05: весь чек списывается одной транзакцией — либо все строки, либо ни одной.
 * D-06: идемпотентность по `doc_type='evotor_sell' AND doc_id=<uuid чека>`.
 */
import type Database from 'better-sqlite3'
import { milkCategoryIds } from './techcardCoverage'
import { milkNettingMode, planMilkNetting } from './milkNetting'
import { consumeFefo, hasMovementCostColumns } from './stockFefo'

export type WriteOffResult = {
  /** Движения по этому чеку уже есть — повторная обработка ничего не пишет. */
  duplicate: boolean
  /** Сколько строк норм реально списано. */
  written: number
  /** Позиции чека без связи с товаром меню. */
  skippedNoProduct: number
  /** Товар найден, но норм у него нет. */
  skippedNoNorms: number
  /** P11: позиции, у которых режим `none` — списание пропущено (только при включённом флаге). */
  skippedModeNone: number
  /** direct-рецептура должна иметь ровно одну норму; старые multi-нормы не списываем вслепую. */
  skippedDirectInvalid: number
  invalidDirectProductIds: number[]
}

/**
 * P11: учитывать ли режим списания товара (`product_recipe_modes.mode`).
 *
 * Бизнес-правило: `none` всегда означает «не списывать». Флаг
 * `STOCK_RESPECT_WRITE_OFF_MODE=0` оставлен только как deprecated аварийный legacy-режим.
 * Реализовано для `none`; `raw`, `direct`, `piece` списывают по нормам (для `direct`
 * допускается ровно одна норма, иначе списание пропускается и сигнализируется).
 */
export function respectsWriteOffMode(): boolean {
  // Режим списания уважаем по умолчанию: none = не списывать, direct/raw/piece = списывать по нормам.
  // Явное отключение оставлено для обратной совместимости: STOCK_RESPECT_WRITE_OFF_MODE=0.
  return process.env.STOCK_RESPECT_WRITE_OFF_MODE !== '0'
}

/** Списание по нормам для одного документа продажи. Бросает ошибки — их ловит вызывающий. */
export function writeOffSellByNorms(
  db: Database.Database,
  storeUuid: string,
  docId: string,
  positions: { productUuid: string | null; qty: number }[],
): WriteOffResult {
  const res: WriteOffResult = { duplicate: false, written: 0, skippedNoProduct: 0, skippedNoNorms: 0, skippedModeNone: 0, skippedDirectInvalid: 0, invalidDirectProductIds: [] }
  if (!positions.length) return res
  const netMode = milkNettingMode()
  // P11: режим читается только при флаге; без флага — прежнее поведение байт-в-байт.
  const respectMode = respectsWriteOffMode()

  const findProduct = db.prepare(
    `SELECT p.id FROM products p
     JOIN product_store_links l ON l.product_id = p.id
     WHERE l.evotor_uuid = ? AND l.store_uuid = ? LIMIT 1`,
  )
  const findProductByAny = db.prepare(
    `SELECT product_id AS id FROM product_store_links WHERE evotor_uuid=? AND store_uuid=? LIMIT 1`,
  )
  const normsFor = db.prepare(
    `SELECT stock_item_id AS stockItemId, qty FROM product_stock_norms WHERE product_id=?`,
  )
  // Ленивый prepare: на базе без таблицы режимов (старая схема/юнит-фикстуры) без флага
  // этот запрос вообще не нужен, а преждевременный prepare упал бы.
  type GetStmt = { get: (...args: unknown[]) => unknown }
  let modeOf: GetStmt | null = null

  db.transaction(() => {
    const exists = db
      .prepare(`SELECT 1 FROM stock_movements WHERE doc_type='evotor_sell' AND doc_id=? LIMIT 1`)
      .get(docId)
    if (exists) {
      res.duplicate = true
      return
    }

    // Нетто-списание молока: сначала сопоставляем позиции с нашими товарами.
    const matched: { productId: number; qty: number }[] = []
    for (const pos of positions) {
      if (!pos.productUuid || !(pos.qty > 0)) continue
      const prod = (findProduct.get(pos.productUuid, storeUuid) ?? findProductByAny.get(pos.productUuid, storeUuid)) as { id: number } | undefined
      if (prod) matched.push({ productId: Number(prod.id), qty: Number(pos.qty) })
    }
    let reduce: Map<number, number> = new Map()
    if (netMode !== 'off' && matched.length) {
      const plan = planMilkNetting(db, matched, new Set(milkCategoryIds(db).keys()))
      if (plan.replacements) {
        if (netMode === 'shadow') {
          // Теневой режим: только наблюдаем, списание не меняем.
          console.log('[stock] milk-netting shadow', JSON.stringify({
            docId,
            replacements: plan.replacements,
            ambiguous: plan.ambiguous,
            wouldReduce: [...plan.reduce.entries()],
          }))
        } else {
          reduce = plan.reduce
        }
      }
    }

    const now = Date.now()
    for (const pos of positions) {
      if (!pos.productUuid || !(pos.qty > 0)) continue
      let prod = findProduct.get(pos.productUuid, storeUuid) as { id: number } | undefined
      if (!prod) prod = findProductByAny.get(pos.productUuid, storeUuid) as { id: number } | undefined
      if (!prod) {
        res.skippedNoProduct++
        continue
      }
      let mode: string | undefined
      try {
        modeOf ??= db.prepare(`SELECT mode FROM product_recipe_modes WHERE product_id=?`) as never
        mode = (modeOf.get(prod.id) as { mode: string } | undefined)?.mode
      } catch (e) {
        if (e instanceof Error && /no such table:\s*product_recipe_modes/i.test(e.message)) {
          mode = undefined
        } else {
          throw e
        }
      }
      // none = не списывать (флаг оставлен только как deprecated legacy-переключатель).
      if (respectMode && mode === 'none') {
        res.skippedModeNone++
        continue
      }
      const norms = normsFor.all(prod.id) as { stockItemId: number; qty: number }[]
      let directItemId: number | null = null
      if (!norms.length) {
        try {
          const direct = db.prepare(
            `SELECT p.stock_item_id AS id FROM products p
               JOIN product_cost_settings s ON s.product_id=p.id AND s.cost_mode='purchase'
              WHERE p.id=? AND p.stock_item_id IS NOT NULL`,
          ).get(prod.id) as { id: number } | undefined
          directItemId = direct?.id != null ? Number(direct.id) : null
        } catch { /* legacy/minimal DB */ }
      }
      if (!norms.length && directItemId == null) {
        res.skippedNoNorms++
        continue
      }
      const effectiveNorms = norms.length ? norms : [{ stockItemId: directItemId!, qty: 1 }]
      if (mode === 'direct' && effectiveNorms.length !== 1) {
        res.skippedDirectInvalid++
        res.invalidDirectProductIds.push(prod.id)
        continue
      }
      for (const n of effectiveNorms) {
        let need = n.qty * pos.qty
        // Уменьшаем ровно на посчитанное базовое молоко этого документа.
        const cut = reduce.get(Number(n.stockItemId)) ?? 0
        if (cut > 0) {
          const used = Math.min(cut, need)
          reduce.set(Number(n.stockItemId), cut - used)
          need -= used
        }
        if (!(need > 0)) continue
        consumeFefo(db, {
          stockItemId: n.stockItemId,
          need,
          storeUuid,
          kind: 'sale_out',
          docType: 'evotor_sell',
          docId,
          note: 'Списание по продаже (норма)',
          noBatchNote: 'Списание без партии (недостаток)',
          now,
        })
        res.written++
      }
    }
  })()

  return res
}

export type RestoreResult = {
  /** Возврат по этому документу уже обработан. */
  duplicate: boolean
  /** Сколько строк позиций склада получило движение возврата. */
  restoredItems: number
  /** Почему ничего не вернули (нет прошлого списания по базовому чеку). */
  reason?: 'no_prior_sale_out'
}

type SaleOutRow = { id: number; stock_item_id: number; batch_id: number | null; qty: number }

/**
 * Возврат сырья при PAYBACK (Q-02). Возвращаем только то, что реально было списано
 * по базовому чеку (D-07), не больше `списано − уже возвращено` (D-08),
 * в те же партии LIFO с капом по `qty_in` (D-09).
 */
export function restoreByPayback(
  db: Database.Database,
  storeUuid: string,
  paybackId: string,
  baseId: string,
  positions: { productUuid: string | null; qty: number }[],
): RestoreResult {
  const res: RestoreResult = { duplicate: false, restoredItems: 0 }

  const findProduct = db.prepare(
    `SELECT p.id FROM products p
     JOIN product_store_links l ON l.product_id = p.id
     WHERE l.evotor_uuid = ? AND l.store_uuid = ? LIMIT 1`,
  )
  const findProductByAny = db.prepare(`SELECT product_id AS id FROM product_store_links WHERE evotor_uuid=? AND store_uuid=? LIMIT 1`)
  const normsFor = db.prepare(`SELECT stock_item_id AS stockItemId, qty FROM product_stock_norms WHERE product_id=?`)

  db.transaction(() => {
    const done = db
      .prepare(`SELECT 1 FROM stock_movements WHERE doc_type='evotor_payback' AND doc_id=? LIMIT 1`)
      .get(paybackId)
    if (done) {
      res.duplicate = true
      return
    }

    const orig = db
      .prepare(
        `SELECT id, stock_item_id, batch_id, qty FROM stock_movements
         WHERE doc_type='evotor_sell' AND doc_id=? AND store_uuid=? AND kind='sale_out'
         ORDER BY id DESC`,
      )
      .all(baseId, storeUuid) as SaleOutRow[]
    if (!orig.length) {
      res.reason = 'no_prior_sale_out'
      return
    }

    const soldByItem = new Map<number, number>()
    for (const r of orig) soldByItem.set(r.stock_item_id, (soldByItem.get(r.stock_item_id) ?? 0) - r.qty)

    const backRows = db
      .prepare(
        `SELECT stock_item_id, COALESCE(SUM(qty),0) AS q FROM stock_movements
         WHERE doc_type='evotor_payback' AND ref_doc_id=? AND store_uuid=?
         GROUP BY stock_item_id`,
      )
      .all(baseId, storeUuid) as { stock_item_id: number; q: number }[]
    const backByItem = new Map(backRows.map((r) => [r.stock_item_id, r.q]))

    // Сколько вернуть по каждой позиции склада: по нормам возвращаемых товаров, но не больше остатка.
    const target = new Map<number, number>()
    if (positions.length) {
      for (const pos of positions) {
        if (!pos.productUuid || !(pos.qty > 0)) continue
        let prod = findProduct.get(pos.productUuid, storeUuid) as { id: number } | undefined
        if (!prod) prod = findProductByAny.get(pos.productUuid, storeUuid) as { id: number } | undefined
        if (!prod) continue
        const norms = normsFor.all(prod.id) as { stockItemId: number; qty: number }[]
        if (norms.length) {
          for (const n of norms) {
            const need = n.qty * pos.qty
            if (!(need > 0)) continue
            target.set(n.stockItemId, (target.get(n.stockItemId) ?? 0) + need)
          }
        } else {
          try {
            const direct = db.prepare(
              `SELECT p.stock_item_id AS id FROM products p
                 JOIN product_cost_settings s ON s.product_id=p.id AND s.cost_mode='purchase'
                WHERE p.id=? AND p.stock_item_id IS NOT NULL`,
            ).get(prod.id) as { id: number } | undefined
            if (direct?.id != null) target.set(Number(direct.id), (target.get(Number(direct.id)) ?? 0) + pos.qty)
          } catch { /* legacy/minimal DB */ }
        }
      }
    }
    if (!target.size) {
      // Нераспознанные позиции возврата — возвращаем весь остаток списанного (D-08).
      for (const [itemId, sold] of soldByItem) target.set(itemId, sold)
    }

    const now = Date.now()
    const withCost = hasMovementCostColumns(db)
    const batchState = db.prepare(`SELECT qty_in AS qtyIn, qty_left AS qtyLeft, unit_cost_kop AS unitCostKop FROM stock_batches WHERE id=?`)
    const addToBatch = db.prepare(`UPDATE stock_batches SET qty_left = qty_left + ? WHERE id=?`)
    const insPlain = db.prepare(
      `INSERT INTO stock_movements(stock_item_id, batch_id, store_uuid, qty, kind, doc_type, doc_id, ref_doc_id, note, created_at)
       VALUES(?,?,?,?,'sale_back','evotor_payback',?,?,?,?)`,
    )
    const insWith = db.prepare(
      `INSERT INTO stock_movements(stock_item_id, batch_id, store_uuid, qty, kind, doc_type, doc_id, ref_doc_id, note, created_at, unit_cost_kop, cogs_kop)
       VALUES(?,?,?,?,'sale_back','evotor_payback',?,?,?,?,?,?)`,
    )
    const insertBack = (itemId: number, batchId: number | null, storeUuidValue: string, qty: number, docId: string, refId: string, note: string, unitCostKop: number | null) => {
      if (!withCost) {
        insPlain.run(itemId, batchId, storeUuidValue, qty, docId, refId, note, now)
        return
      }
      const unit = unitCostKop != null && Number.isFinite(Number(unitCostKop)) ? Math.round(Number(unitCostKop)) : null
      insWith.run(itemId, batchId, storeUuidValue, qty, docId, refId, note, now, unit, unit == null ? null : Math.round(unit * qty))
    }

    for (const [itemId, want] of target) {
      const sold = soldByItem.get(itemId) ?? 0
      const remaining = Math.max(0, sold - (backByItem.get(itemId) ?? 0))
      let left = Math.min(want, remaining)
      if (left <= 1e-9) continue
      for (const row of orig) {
        if (left <= 1e-9) break
        if (row.stock_item_id !== itemId) continue
        let take = Math.min(-row.qty, left)
        if (!(take > 0)) continue
        // D-09: партия не наполняется выше qty_in. Возвращаем ровно столько, сколько влезает,
        // остаток переносим на следующую строку — иначе движение и qty_left разойдутся.
        let unitCostKop: number | null = null
        if (row.batch_id != null) {
          const b = batchState.get(row.batch_id) as { qtyIn: number; qtyLeft: number; unitCostKop: number | null } | undefined
          const room = b ? Math.max(0, Number(b.qtyIn) - Number(b.qtyLeft)) : 0
          take = Math.min(take, room)
          if (!(take > 1e-9)) continue
          addToBatch.run(take, row.batch_id)
          unitCostKop = b?.unitCostKop ?? null
        }
        insertBack(itemId, row.batch_id, storeUuid, take, paybackId, baseId, 'Возврат чека (сырьё)', unitCostKop)
        left -= take
      }
      if (left > 1e-9) {
        // Возвращать некуда (партии заполнены) — пишем движение без партии, чтобы учёт остался честным.
        insertBack(itemId, null, storeUuid, left, paybackId, baseId, 'Возврат чека без партии', null)
      }
      res.restoredItems++
    }
  })()

  return res
}

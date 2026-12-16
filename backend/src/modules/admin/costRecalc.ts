/**
 * P12: пакетный пересчёт `products.cost_price_kopecks` — с отчётом и за флагом.
 *
 * Зачем: `cost_price_kopecks` (уходит в Эвотор как `cost_price`) обновляется только при публикации
 * техкарты, то есть после новой приёмки цифра стареет. Автоматически пересчитывать нельзя —
 * это изменило бы карточки товара и (при следующем синке) каталог на кассе. Поэтому:
 *
 *  • `dryRun: true` (по умолчанию) — только отчёт «что изменится», без записи;
 *  • запись — только при `STOCK_APPLY_COST_PRICE=1` и явном `dryRun: false`;
 *  • пуш в Эвотор отсюда **не** вызывается: после пересчёта каталог обновится лишь при
 *    ручной синхронизации (как и раньше).
 *
 * Цена берётся из **существующего** расчёта `unitCostMap()` (тот же, что в техкартах), а стоимость
 * порции — из тех же норм, которые проецирует `projectCard` (`product_stock_norms`). Нормы не
 * пересобираем: `projectCard` в этом шаге не вызывается.
 */
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { log } from '../../lib/logBuffer'
import { unitCostMap } from './costTechCards'
import { resolveProductUnitCost } from './productCost'

/** Запись разрешена только явным флагом окружения: без него эндпоинт работает как dry-run. */
export function costPriceApplyEnabled(): boolean {
  return process.env.STOCK_APPLY_COST_PRICE === '1'
}

type ProductCostRow = {
  productId: number
  name: string
  oldKop: number | null
  newKop: number | null
  /** Изменение в процентах (null — старой цены не было или она была нулевой). */
  deltaPct: number | null
  /** Позиции норм без известной цены — расчёт неполный, предупреждаем. */
  missingPrices: number
}

type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => Record<string, unknown> | undefined
    all: (...args: unknown[]) => Record<string, unknown>[]
    run: (...args: unknown[]) => { changes: number }
  }
}

/**
 * Новая стоимость единицы товара из его норм и текущих учётных цен.
 * `null` — считать нечем (нет норм или ни у одной нормы нет цены).
 */
function costFromNorms(
  database: Db,
  costs: Map<number, { costKop: number | null }>,
  productId: number,
): { newKop: number | null; missingPrices: number } {
  const norms = database
    .prepare('SELECT stock_item_id AS itemId, qty FROM product_stock_norms WHERE product_id=?')
    .all(productId) as { itemId: number; qty: number }[]
  if (!norms.length) return { newKop: null, missingPrices: 0 }
  let total = 0
  let priced = 0
  let missing = 0
  for (const n of norms) {
    const unit = costs.get(Number(n.itemId))?.costKop
    if (unit == null || !Number.isFinite(unit)) {
      missing += 1
      continue
    }
    priced += 1
    total += Number(n.qty) * Number(unit)
  }
  if (!priced) return { newKop: null, missingPrices: missing }
  return { newKop: Math.round(total), missingPrices: missing }
}

export type RecalcResult = {
  dryRun: boolean
  applied: boolean
  scanned: number
  changed: ProductCostRow[]
  unchanged: number
  skippedNoNorms: number
}

/**
 * Пересчёт стоимости товаров. Чистая функция по отношению к БД, если `apply = false`.
 */
export function recalculateProductCosts(
  database: Db,
  opts: { productIds?: number[] | null; apply?: boolean } = {},
): RecalcResult {
  const costs = unitCostMap()
  const ids = opts.productIds?.length ? opts.productIds.map(Number).filter((n) => Number.isInteger(n) && n > 0) : null
  const products = (
    ids
      ? database
          .prepare(
            `SELECT id, name, cost_price_kopecks AS costKop FROM products
              WHERE id IN (${ids.map(() => '?').join(',')})`,
          )
          .all(...ids)
      : database.prepare('SELECT id, name, cost_price_kopecks AS costKop FROM products').all()
  ) as { id: number; name: string; costKop: number | null }[]

  const apply = opts.apply === true
  const changed: ProductCostRow[] = []
  let unchanged = 0
  let skippedNoNorms = 0

  for (const p of products) {
    let { newKop, missingPrices } = costFromNorms(database, costs, Number(p.id))
    if (newKop == null && missingPrices === 0) {
      const resolved = resolveProductUnitCost(database as never, { productId: Number(p.id) })
      if (resolved.unitCostKop != null) newKop = resolved.unitCostKop
    }
    if (newKop == null) {
      skippedNoNorms += 1
      continue
    }
    const oldKop = p.costKop == null ? null : Number(p.costKop)
    if (oldKop === newKop) {
      unchanged += 1
      continue
    }
    const deltaPct = oldKop && oldKop > 0 ? Math.round(((newKop - oldKop) / oldKop) * 1000) / 10 : null
    changed.push({ productId: Number(p.id), name: String(p.name), oldKop, newKop, deltaPct, missingPrices })
    if (apply) {
      database.prepare('UPDATE products SET cost_price_kopecks=?, updated_at=? WHERE id=?').run(newKop, Date.now(), Number(p.id))
    }
  }

  return { dryRun: !apply, applied: apply, scanned: products.length, changed, unchanged, skippedNoNorms }
}

const bodySchema = z
  .object({
    dryRun: z.boolean().optional(),
    productIds: z.array(z.number().int().positive()).max(2000).nullish(),
    reason: z.string().max(200).optional(),
  })
  .passthrough()

export const adminCostRecalc = new Hono().post(
  '/cost/recalculate-product-costs',
  zValidator('json', bodySchema),
  (c) => {
    const role = ((c as { get: (k: string) => unknown }).get('adminRole' as never) as string) || 'owner'
    if (role === 'viewer') throw bad('Read-only admin token', 403)
    const p = c.req.valid('json') as { dryRun?: boolean; productIds?: number[] | null; reason?: string }

    // Без явного dryRun:false — только отчёт. Запись требует и флага окружения.
    const wantsApply = p.dryRun === false
    if (wantsApply && !costPriceApplyEnabled()) {
      return c.json(
        {
          ok: false,
          error: 'apply_disabled',
          message: 'Запись стоимости выключена: включите STOCK_APPLY_COST_PRICE=1 или запустите dryRun.',
          dryRun: true,
          hint: recalculateProductCosts(db as never, { productIds: p.productIds ?? null, apply: false }),
        },
        403,
      )
    }

    const result = recalculateProductCosts(db as never, { productIds: p.productIds ?? null, apply: wantsApply })
    if (wantsApply) {
      // Только лог: пуш каталога в Эвотор отсюда не запускается.
      log.info('admin cost_price recalculated', {
        reason: p.reason ?? null,
        changed: result.changed.length,
        scanned: result.scanned,
      })
    }
    return c.json({ ok: true, reason: p.reason ?? null, ...result })
  },
)

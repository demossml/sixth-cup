/**
 * P06: складские сигналы для дашборда «Сегодня».
 *
 * Только чтение и только дешёвые запросы; каждый сигнал считается отдельно и в своём
 * `try/catch`, чтобы отсутствующая таблица (старая база, тестовый контекст) не ломала дашборд.
 *
 * Сигналы (не больше трёх):
 *  1. позиции с отрицательным остатком — Σ движений < 0 (значит, списывали больше, чем принимали);
 *  2. споры `stock_writeoff_failed` за 24 часа — склад не смог списать по чеку;
 *  3. товары без нормы, но с продажами за 30 дней — показываем **только** когда `sales_lines`
 *     реально наполнена, иначе сигнал был бы всегда нулевым (или, хуже, врал бы «всё чисто»).
 */

type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => Record<string, unknown> | undefined
    all: (...args: unknown[]) => Record<string, unknown>[]
    run: (...args: unknown[]) => { changes: number }
  }
}

export type StockSignal = {
  id: string
  level: 'bad' | 'warn'
  title: string
  href: string
  count: number
}

const DAY_MS = 24 * 3600_000

/** 1. Отрицательный остаток по позициям учёта (Σ движений ушло в минус). */
export function negativeBalanceSignal(db: Db): StockSignal | null {
  try {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM (
           SELECT stock_item_id FROM stock_movements
            GROUP BY stock_item_id
           HAVING SUM(qty) < -0.000001
         )`,
      )
      .get() as { n: number } | undefined
    const n = Number(row?.n ?? 0)
    if (!(n > 0)) return null
    return {
      id: 'stock_negative',
      level: 'bad',
      title: 'Позиции в минусе на складе',
      href: '/stock',
      count: n,
    }
  } catch {
    return null
  }
}

/** 2. Споры по неудавшемуся списанию за 24 часа (склад не смог обработать чек). */
export function writeoffDisputeSignal(db: Db, now: number = Date.now()): StockSignal | null {
  try {
    const row = db
      .prepare(`SELECT COUNT(*) AS n FROM disputes WHERE kind='stock_writeoff_failed' AND created_at >= ?`)
      .get(now - DAY_MS) as { n: number } | undefined
    const n = Number(row?.n ?? 0)
    if (!(n > 0)) return null
    return {
      id: 'stock_writeoff_failed',
      level: 'bad',
      title: 'Списание склада по чекам не удалось',
      href: '/operations?view=errors',
      count: n,
    }
  } catch {
    return null
  }
}

/** Есть ли вообще данные продаж — без них третий сигнал бессмыслен. */
function salesDataPresent(db: Db, since: number): boolean {
  const row = db.prepare('SELECT 1 AS x FROM sales_lines WHERE closed_at >= ? LIMIT 1').get(since) as
    | { x: number }
    | undefined
  return Boolean(row)
}

/** 3. Товары без норм, которые уже продавались: склад по ним не списывается. */
export function productsWithoutNormsSignal(db: Db, now: number = Date.now()): StockSignal | null {
  try {
    const since = now - 30 * DAY_MS
    if (!salesDataPresent(db, since)) return null
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM products p
          WHERE p.available = 1
            AND NOT EXISTS (SELECT 1 FROM product_stock_norms n WHERE n.product_id = p.id)
            AND EXISTS (SELECT 1 FROM sales_lines s WHERE s.product_id = p.id AND s.closed_at >= ?)`,
      )
      .get(since) as { n: number } | undefined
    const n = Number(row?.n ?? 0)
    if (!(n > 0)) return null
    return {
      id: 'stock_without_norms',
      level: 'warn',
      title: 'Продаются товары без нормы списания',
      href: '/stock',
      count: n,
    }
  } catch {
    return null
  }
}


/** 4. direct-рецептуры с некорректным количеством норм (должна быть ровно одна). */
export function invalidDirectRecipeSignal(db: Db): StockSignal | null {
  try {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM products p
           JOIN product_recipe_modes m ON m.product_id=p.id AND m.mode='direct'
          WHERE (SELECT COUNT(*) FROM product_stock_norms n WHERE n.product_id=p.id) <> 1`,
      )
      .get() as { n: number } | undefined
    const n = Number(row?.n ?? 0)
    if (!(n > 0)) return null
    return { id: 'stock_direct_invalid', level: 'bad', title: 'Некорректные рецептуры «Цельный продукт»', href: '/stock?tab=recipes', count: n }
  } catch {
    return null
  }
}

/** Все складские сигналы для `exceptions[]` дашборда (пустой массив — блок не показывается). */
export function stockExceptions(db: Db, now: number = Date.now()): StockSignal[] {
  return [
    negativeBalanceSignal(db),
    writeoffDisputeSignal(db, now),
    productsWithoutNormsSignal(db, now),
    invalidDirectRecipeSignal(db),
  ].filter((s): s is StockSignal => s != null)
}

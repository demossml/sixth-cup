import type Database from 'better-sqlite3'

export type MoneyScale = 'rub' | 'kopecks'

/**
 * Единый масштаб денег для точки Evotor.
 *
 * `auto` намеренно трактуется как рубли для V1/V2 Cloud API:
 * живой V1 отдаёт `closeResultSum: "319.00"` и `price: 180` в рублях,
 * V2 отдаёт decimal-рубли в `body.result_sum`. Масштаб нельзя определять
 * по одной позиции чека: товар за 2800 ₽ ломал весь чек.
 * Для legacy-точек с целыми копейками владелец явно ставит money_scale='kopecks'.
 */
export function moneyScaleForStore(db: Database.Database, storeUuid: string): MoneyScale {
  try {
    const row = db
      .prepare(
        `SELECT s.money_scale AS scale
           FROM evotor_stores e JOIN stores s ON s.id = e.local_store_id
          WHERE e.store_uuid = ?`,
      )
      .get(storeUuid) as { scale: string | null } | undefined
    return String(row?.scale ?? '').toLowerCase() === 'kopecks' ? 'kopecks' : 'rub'
  } catch {
    return 'rub'
  }
}

export function toKopecks(value: unknown, scale: MoneyScale): number {
  let n: number
  if (typeof value === 'number') n = value
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value.trim().replace(',', '.'))
  else return 0
  if (!Number.isFinite(n)) return 0
  return Math.round(scale === 'kopecks' ? n : n * 100)
}

/**
 * Комбо — одна продаваемая позиция Эвотор (`sellAs = single_product`).
 *
 * Модель: комбо это обычный товар (`products.is_combo = 1`), состав — строки
 * `combo_components`. На кассу уходит **uuid самого комбо**, состав в чеке не разбирается.
 *
 * Инварианты (проверяются здесь, а не только в API):
 *  • компонент не может быть комбо (вложенность запрещена);
 *  • `qty >= 1`;
 *  • при непустой замене состава — минимум 2 компонента.
 */
import type Database from 'better-sqlite3'

export type ComboComponent = {
  productId: number
  qty: number
  sortOrder: number
  /** Заполняется при чтении join-ом. */
  name?: string
  evotorUuid?: string | null
}

export type ComboCard = {
  productId: number
  name: string
  priceRub: number
  /** Группа каталога: без неё касса не покажет плитку (чипы строятся по группам). */
  categoryId: number | null
  categoryName: string | null
  imageUrl: string | null
  active: boolean
  autoApply: boolean
  components: ComboComponent[]
  /** uuid комбо на запрошенной точке; `null` — нет связи. */
  evotorUuid: string | null
  /** Все компоненты и само комбо имеют uuid на точке. */
  ready: boolean
  notReadyReason: string | null
}

export class ComboError extends Error {}

type ComboRow = {
  id: number
  name: string
  price: number
  categoryId: number | null
  categoryName: string | null
  imageUrl: string | null
  available: number
  autoApply: number
}

type ComponentRow = {
  id: number
  name: string
  qty: number
  sortOrder: number
}

const COMBO_SELECT = `SELECT p.id, p.name, p.price, p.category_id AS categoryId, c.name AS categoryName,
                    p.image_url AS imageUrl, COALESCE(p.available,1) AS available,
                    COALESCE(p.combo_auto_apply,1) AS autoApply
               FROM products p LEFT JOIN categories c ON c.id = p.category_id`

/** uuid товаров на точке: `productId → evotorUuid`. */
function uuidMapForStore(db: Database.Database, storeUuid: string): Map<number, string> {
  const rows = db
    .prepare('SELECT product_id AS productId, evotor_uuid AS evotorUuid FROM product_store_links WHERE store_uuid=?')
    .all(storeUuid) as { productId: number; evotorUuid: string | null }[]
  const out = new Map<number, string>()
  for (const r of rows) {
    const uuid = String(r.evotorUuid ?? '').trim()
    if (uuid) out.set(Number(r.productId), uuid)
  }
  return out
}

function componentsOf(db: Database.Database, comboProductId: number, uuidByProduct?: Map<number, string>): ComboComponent[] {
  const rows = db
    .prepare(
      `SELECT c.component_product_id AS id, p.name AS name, c.qty AS qty, c.sort_order AS sortOrder
         FROM combo_components c
         JOIN products p ON p.id = c.component_product_id
        WHERE c.combo_product_id = ?
        ORDER BY c.sort_order, p.id`,
    )
    .all(comboProductId) as ComponentRow[]
  return rows.map((r) => ({
    productId: Number(r.id),
    qty: Number(r.qty) || 1,
    sortOrder: Number(r.sortOrder) || 0,
    name: String(r.name),
    evotorUuid: uuidByProduct ? uuidByProduct.get(Number(r.id)) ?? null : null,
  }))
}

/** Собрать карточку из строки products + состава. */
function toCard(db: Database.Database, row: ComboRow, uuidByProduct?: Map<number, string>): ComboCard {
  const components = componentsOf(db, Number(row.id), uuidByProduct)
  let ready = true
  let notReadyReason: string | null = null
  if (!components.length) {
    ready = false
    notReadyReason = 'no_components'
  } else if (uuidByProduct) {
    const own = uuidByProduct.get(Number(row.id))
    if (!own) {
      ready = false
      notReadyReason = 'no_evotor_uuid'
    } else {
      const missing = components.filter((c) => !c.evotorUuid)
      if (missing.length) {
        ready = false
        notReadyReason = 'component_no_evotor_uuid'
      }
    }
  }
  return {
    productId: Number(row.id),
    name: String(row.name),
    priceRub: Number(row.price) || 0,
    categoryId: row.categoryId != null ? Number(row.categoryId) : null,
    categoryName: row.categoryName != null ? String(row.categoryName) : null,
    imageUrl: row.imageUrl != null ? String(row.imageUrl) : null,
    active: Number(row.available) !== 0,
    autoApply: Number(row.autoApply) !== 0,
    components,
    evotorUuid: uuidByProduct ? uuidByProduct.get(Number(row.id)) ?? null : null,
    ready,
    notReadyReason,
  }
}

/** Все комбо. Без `storeUuid` — без uuid и без оценки готовности по точке. */
export function listCombos(db: Database.Database, storeUuid?: string | null): ComboCard[] {
  const rows = db
    .prepare(`${COMBO_SELECT} WHERE p.is_combo=1 ORDER BY p.name, p.id`)
    .all() as ComboRow[]
  const uuidByProduct = storeUuid ? uuidMapForStore(db, storeUuid) : undefined
  return rows.map((r) => toCard(db, r, uuidByProduct))
}

/** Одно комбо или `null`. */
export function getCombo(db: Database.Database, productId: number, storeUuid?: string | null): ComboCard | null {
  const row = db
    .prepare(`${COMBO_SELECT} WHERE p.id=? AND p.is_combo=1`)
    .get(Number(productId)) as ComboRow | undefined
  if (!row) return null
  const uuidByProduct = storeUuid ? uuidMapForStore(db, storeUuid) : undefined
  return toCard(db, row, uuidByProduct)
}

export type ComboComponentInput = { productId: number; qty: number; sortOrder?: number }

/**
 * Проверить, что решение по составу допустимо.
 * `comboProductId` может быть `null` при создании (товар ещё не вставлен) — вложенность
 * в этом случае проверить нечего, но компоненты обязаны существовать и не быть комбо.
 */
export function assertComponentsValid(
  db: Database.Database,
  comboProductId: number | null,
  items: ComboComponentInput[],
): void {
  if (!items.length) throw new ComboError('Добавьте хотя бы два товара в комбо')
  if (items.length < 2) throw new ComboError('Комбо должно содержать минимум два товара')
  const seen = new Set<number>()
  for (const item of items) {
    const id = Number(item.productId)
    if (!Number.isInteger(id) || id <= 0) throw new ComboError('Некорректный товар в составе')
    if (seen.has(id)) throw new ComboError(`Товар #${id} указан в комбо дважды`)
    seen.add(id)
    if (!(Number(item.qty) >= 1)) throw new ComboError('Количество компонента должно быть не меньше 1')
    const row = db.prepare('SELECT id, is_combo AS isCombo FROM products WHERE id=?').get(id) as
      | { id: number; isCombo: number }
      | undefined
    if (!row) throw new ComboError(`Товар #${id} не найден`)
    if (Number(row.isCombo) === 1) throw new ComboError('Комбо не может состоять из другого комбо')
    if (comboProductId != null && id === Number(comboProductId)) {
      throw new ComboError('Комбо не может включать само себя')
    }
  }
}

/** Заменить состав целиком (в транзакции). Пустой список допустим только для очистки. */
export function replaceComponents(
  db: Database.Database,
  comboProductId: number,
  items: ComboComponentInput[],
): void {
  if (items.length) assertComponentsValid(db, comboProductId, items)
  db.transaction(() => {
    db.prepare('DELETE FROM combo_components WHERE combo_product_id=?').run(Number(comboProductId))
    const ins = db.prepare(
      'INSERT INTO combo_components(combo_product_id, component_product_id, qty, sort_order) VALUES(?,?,?,?)',
    )
    items.forEach((item, i) => {
      ins.run(Number(comboProductId), Number(item.productId), Math.max(1, Math.trunc(Number(item.qty) || 1)),
        Number.isFinite(item.sortOrder as number) ? Number(item.sortOrder) : i)
    })
  })()
}

/** Инварианты существующего комбо: минимум 2 компонента, без вложенности. */
export function assertComboInvariants(db: Database.Database, comboProductId: number): void {
  const row = db.prepare('SELECT id FROM products WHERE id=? AND is_combo=1').get(Number(comboProductId))
  if (!row) throw new ComboError('Комбо не найдено')
  const items = componentsOf(db, Number(comboProductId)).map((c) => ({ productId: c.productId, qty: c.qty }))
  assertComponentsValid(db, Number(comboProductId), items)
}

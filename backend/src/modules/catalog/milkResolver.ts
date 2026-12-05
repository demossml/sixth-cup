/**
 * Единая точка правды: «какое молоко предлагать этому SKU».
 *
 * До этой фазы молоко собиралось в шести местах шестью разными SQL-запросами, и любая
 * новая логика расползлась бы по ним по-разному. Здесь живёт:
 *  • единственный запрос вариантов схемы (`milkSchemeVariants`) — им пользуются все потребители;
 *  • решение «откуда молоко» (`source`), обязательность (`required`) и готовность опции к продаже
 *    на конкретной точке (`available`, `notReadyReason`).
 *
 * Формы ответов кассы не меняются: потребители по-прежнему сами раскладывают данные в свои поля
 * (`options` в configuration, массив в каталоге, `priceRub` в PWA и т. д.).
 *
 * Приоритет источников: `scheme` → `group` → `none`.
 * `group` (молочная группа каталога + `base_pricing`) появится в фазе 6 и включается флагом;
 * до неё ветка возвращает `none`, чтобы поведение осталось прежним.
 */
import type Database from 'better-sqlite3'
import { isGroupVisible, MILK_GROUP_KEY } from './visibleAddonGroups'
import { milkSchemeRequired } from './milkScheme'

export type MilkSource = 'scheme' | 'group' | 'none'

export type MilkChannel = 'devices' | 'directory'

/** Вариант молока как он лежит в схеме (уже с ценой и доступностью товара). */
export type MilkVariantRow = {
  id: number
  schemeId: number
  productId: number | null
  label: string
  isDefault: boolean
  isFree: boolean
  sendToReceipt: boolean
  sortOrder: number
  active: boolean
  /** Цена привязанного товара, ₽ (0 у бесплатного варианта без товара). */
  productPrice: number
  /** Глобальная доступность товара (`products.available`), не путать с готовностью на точке. */
  productAvailable: boolean
  /** Схема активна (`milk_schemes.active`). Неактивная схема = молока нет. */
  schemeActive: boolean
}

/** Вариант, готовый к выдаче: те же поля + uuid точки и признак доступности. */
export type ResolvedMilkOption = {
  id: number
  productId: number | null
  label: string
  evotorUuid: string | null
  isDefault: boolean
  isFree: boolean
  sendToReceipt: boolean
  sortOrder: number
  active: boolean
  available: boolean
  notReadyReason: 'no_evotor_uuid' | null
}

export type MilkResolution = {
  source: MilkSource
  /** Схема, которая реально участвует в выдаче (`null` — молока нет). */
  schemeId: number | null
  required: boolean
  options: ResolvedMilkOption[]
}

type RawRow = {
  id: number
  schemeId: number
  productId: number | null
  label: string
  isDefault: number
  isFree: number
  sendToReceipt: number
  sortOrder: number
  active: number
  productPrice: number
  productAvailable: number
  schemeActive: number
}

const SELECT_VARIANTS = `
  SELECT v.id, v.scheme_id AS schemeId, v.product_id AS productId, v.label,
         v.is_default AS isDefault, v.is_free AS isFree, v.send_to_receipt AS sendToReceipt,
         v.sort_order AS sortOrder, v.active,
         COALESCE(p.price, 0) AS productPrice, COALESCE(p.available, 1) AS productAvailable,
         COALESCE(s.active, 0) AS schemeActive
    FROM milk_scheme_variants v
    JOIN milk_schemes s ON s.id = v.scheme_id
    LEFT JOIN products p ON p.id = v.product_id
`

const toRow = (r: RawRow): MilkVariantRow => ({
  id: Number(r.id),
  schemeId: Number(r.schemeId),
  productId: r.productId != null ? Number(r.productId) : null,
  label: String(r.label),
  isDefault: Number(r.isDefault) === 1,
  isFree: Number(r.isFree) === 1,
  sendToReceipt: Number(r.sendToReceipt) === 1,
  sortOrder: Number(r.sortOrder) || 0,
  active: Number(r.active) === 1,
  productPrice: Number(r.productPrice) || 0,
  productAvailable: Number(r.productAvailable) !== 0,
  schemeActive: Number(r.schemeActive) === 1,
})

/** Варианты одной схемы (включая выключенные варианты — фильтр на вызывающем). */
export function milkSchemeVariants(db: Database.Database, schemeId: number): MilkVariantRow[] {
  const rows = db
    .prepare(`${SELECT_VARIANTS} WHERE v.scheme_id=? ORDER BY v.sort_order, v.id`)
    .all(schemeId) as RawRow[]
  return rows.map(toRow)
}

/** Варианты всех активных схем сразу — для отчётов и постера (один запрос вместо N). */
export function activeMilkVariants(db: Database.Database): MilkVariantRow[] {
  const rows = db
    .prepare(`${SELECT_VARIANTS} WHERE s.active=1 AND v.active=1 ORDER BY v.scheme_id, v.sort_order, v.id`)
    .all() as RawRow[]
  return rows.map(toRow)
}

const empty = (source: MilkSource, schemeId: number | null, required = false): MilkResolution => ({
  source,
  schemeId,
  required,
  options: [],
})

/**
 * Разрешить молоко для SKU.
 *
 * `visible` — галки групп карточки (`null` = все). Снятая галка «молоко» убирает блок целиком.
 * `uuidByProduct` — uuid товаров на точке (канал `devices`).
 * `sellable` — товары, реально продаваемые на точке (канал `directory`/PWA).
 */
export function resolveMilkForSku(
  db: Database.Database,
  skuId: number,
  ctx: {
    schemeId: number | null
    visible: Set<string> | null
    channel: MilkChannel
    uuidByProduct?: Map<number, string>
    sellable?: Set<number> | null
  },
): MilkResolution {
  void skuId
  if (!isGroupVisible(ctx.visible, MILK_GROUP_KEY)) return empty('none', null)

  // 1) Схема молока — единственный источник, работающий сегодня.
  if (ctx.schemeId != null) {
    const variants = milkSchemeVariants(db, Number(ctx.schemeId)).filter((v) => v.active && v.schemeActive)
    if (!variants.length) {
      return empty('scheme', Number(ctx.schemeId), milkSchemeRequired(db, Number(ctx.schemeId)))
    }
    const required = milkSchemeRequired(db, Number(ctx.schemeId))
    const options = variants.map((v) => resolveOption(v, ctx))
    // Опции, которые нельзя продать на точке, касса не рисует (как и раньше).
    return { source: 'scheme', schemeId: Number(ctx.schemeId), required, options: options.filter((o) => o.available) }
  }

  // 2) Молочная группа каталога — фаза 6, включается флагом. Сейчас ветки нет.
  return empty('none', null)
}

function resolveOption(
  v: MilkVariantRow,
  ctx: { channel: MilkChannel; uuidByProduct?: Map<number, string>; sellable?: Set<number> | null },
): ResolvedMilkOption {
  const uuid = v.productId != null ? ctx.uuidByProduct?.get(Number(v.productId)) ?? null : null
  /**
   * Касса: uuid нужен только тому варианту, который уходит в чек (`sendToReceipt`).
   * Витрина: правило по бесплатности и продаваемости товара на точке — как в `buildMilk`.
   */
  const available = ctx.channel === 'devices'
    ? (v.sendToReceipt ? uuid != null : true)
    : v.isFree
      ? true
      : v.productId == null
        ? true
        : ctx.sellable
          ? ctx.sellable.has(Number(v.productId))
          : v.productAvailable
  return {
    id: v.id,
    productId: v.productId,
    label: v.label,
    evotorUuid: uuid,
    isDefault: v.isDefault,
    isFree: v.isFree,
    sendToReceipt: v.sendToReceipt,
    sortOrder: v.sortOrder,
    active: true,
    available,
    notReadyReason: available ? null : 'no_evotor_uuid',
  }
}

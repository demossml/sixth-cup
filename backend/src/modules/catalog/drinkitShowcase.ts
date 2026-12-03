/**
 * Витрина Drinkit: секции главной, Кофепасс и апселл «вместе вкуснее».
 *
 * Всё читается из админских таблиц и существующей настройки кассы (`cashier_upsell`),
 * поэтому отдельного источника данных у гостя нет. Ответы только аддитивные:
 * старые поля `/api/directory` не меняются.
 */
import { db as defaultDb } from '../../db'
import type Database from 'better-sqlite3'
import { config } from '../../config'
import { getCashierUpsell } from '../../lib/cashierUpsell'

type Db = Database.Database

function absUrl(url: string | null | undefined): string | null {
  if (!url) return null
  if (/^https?:\/\//i.test(url)) return url
  const base = (config.publicBaseUrl || '').replace(/\/+$/, '')
  if (!base) return url
  return url.startsWith('/') ? `${base}${url}` : `${base}/${url}`
}

export type HomeSectionItem = {
  id: number
  productId: number | null
  title: string | null
  subtitle: string | null
  imageUrl: string | null
  priceOverride: number | null
  sortOrder: number
}

export type HomeSection = {
  id: number
  key: string
  title: string
  subtitle: string | null
  kind: string
  sortOrder: number
  items: HomeSectionItem[]
}

export function listHomeSections(db: Db = defaultDb): HomeSection[] {
  let sections: Omit<HomeSection, 'items'>[] = []
  try {
    sections = db.prepare(`
      SELECT id, key, title, subtitle, kind, sort_order AS sortOrder
      FROM home_sections WHERE active=1 ORDER BY sort_order, id
    `).all() as Omit<HomeSection, 'items'>[]
  } catch {
    return []
  }
  if (!sections.length) return []

  const items = db.prepare(`
    SELECT id, section_id AS sectionId, product_id AS productId,
           title, subtitle, image_url AS imageUrl, price_override AS priceOverride,
           sort_order AS sortOrder
    FROM home_section_items ORDER BY section_id, sort_order, id
  `).all() as (HomeSectionItem & { sectionId: number })[]

  const bySection = new Map<number, HomeSectionItem[]>()
  for (const row of items) {
    const list = bySection.get(row.sectionId) ?? []
    list.push({
      id: row.id,
      productId: row.productId,
      title: row.title,
      subtitle: row.subtitle,
      imageUrl: absUrl(row.imageUrl),
      priceOverride: row.priceOverride,
      sortOrder: row.sortOrder,
    })
    bySection.set(row.sectionId, list)
  }
  return sections.map((s) => ({ ...s, items: bySection.get(s.id) ?? [] }))
}

export type CoffeePassOffer = {
  id: number
  title: string
  subtitle: string | null
  price: number
  drinksCount: number
  productId: number | null
  sortOrder: number
}

/** Локальная точка PWA по uuid Эвотора — чтобы отдать офферы конкретной кофейни. */
function localStoreId(db: Db, storeUuid?: string | null): number | null {
  if (!storeUuid) return null
  try {
    const row = db.prepare('SELECT local_store_id AS id FROM evotor_stores WHERE store_uuid=? LIMIT 1').get(storeUuid) as
      | { id: number | null }
      | undefined
    return row?.id != null ? Number(row.id) : null
  } catch {
    return null
  }
}

export function listCoffeePassOffers(storeUuid?: string | null, db: Db = defaultDb): CoffeePassOffer[] {
  const storeId = localStoreId(db, storeUuid)
  try {
    return db.prepare(`
      SELECT id, title, subtitle, price, drinks_count AS drinksCount,
             product_id AS productId, sort_order AS sortOrder
      FROM coffee_pass_offers
      WHERE active=1 AND (store_id IS NULL OR store_id=?)
      ORDER BY sort_order, id
    `).all(storeId ?? -1) as CoffeePassOffer[]
  } catch {
    return []
  }
}

export type GuestUpsell = {
  default: number[]
  byProductId: Record<string, number[]>
}

/**
 * «Вместе вкуснее» на витрине — та же настройка, что у кассы.
 * Пока владелец не включил апселл, гость ничего не видит (null).
 */
export type PaymentMethods = { card: boolean; sbp: boolean }

/** Способы оплаты из админки (`app_settings.payment_methods`); по умолчанию включены оба. */
export function paymentMethods(db: Db = defaultDb): PaymentMethods {
  try {
    const row = db.prepare("SELECT value FROM app_settings WHERE key='payment_methods'").get() as { value: string } | undefined
    if (!row?.value) return { card: true, sbp: true }
    const parsed = JSON.parse(row.value) as Partial<PaymentMethods>
    return { card: parsed.card !== false, sbp: parsed.sbp !== false }
  } catch {
    return { card: true, sbp: true }
  }
}

export function guestUpsell(storeUuid?: string | null): GuestUpsell | null {
  const cfg = getCashierUpsell(storeUuid)
  if (!cfg.enabled) return null
  const clean = Object.fromEntries(
    Object.entries(cfg.byProductId).filter(([, ids]) => Array.isArray(ids) && ids.length > 0),
  )
  return { default: cfg.defaultProductIds, byProductId: clean }
}

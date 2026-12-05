/**
 * Сверка «резолвер ↔ configuration» (только чтение).
 *
 * Резолвер — единственный источник молока для каталога, витрины, заказа и отчётов.
 * Эта проверка независимо пересобирает `configuration` для каждой карточки и сравнивает
 * набор молочных опций с тем, что даёт резолвер. Расхождение = баг в одном из путей.
 */
import type Database from 'better-sqlite3'
import { buildProductConfiguration, uuidMapForStore } from '../catalog/productConfig'
import { resolveMilkForSku } from '../catalog/milkResolver'
import { effectiveVisibleGroups } from '../catalog/visibleAddonGroups'

export type MilkDiffRow = {
  productId: number
  name: string
  schemeId: number | null
  resolverRequired: boolean
  configRequired: boolean | null
  resolverIds: number[]
  configIds: number[]
  /** Опции, которые есть в конфигурации, но не в резолвере (и наоборот). */
  onlyInConfig: number[]
  onlyInResolver: number[]
  same: boolean
}

export type MilkDiffReport = {
  storeUuid: string
  checked: number
  mismatches: number
  rows: MilkDiffRow[]
}

export function milkResolverDiff(db: Database.Database, storeUuid: string): MilkDiffReport {
  const products = db
    .prepare(
      `SELECT p.id, p.name, p.milk_scheme_id AS milkSchemeId
         FROM products p
        WHERE p.milk_scheme_id IS NOT NULL AND COALESCE(p.is_group,0)=0
        ORDER BY p.name, p.id`,
    )
    .all() as { id: number; name: string; milkSchemeId: number }[]

  const uuidByProduct = uuidMapForStore(db, storeUuid)
  const rows: MilkDiffRow[] = []

  for (const p of products) {
    const productId = Number(p.id)
    const resolver = resolveMilkForSku(db, productId, {
      schemeId: Number(p.milkSchemeId),
      visible: effectiveVisibleGroups(db, productId),
      channel: 'devices',
      uuidByProduct,
    })
    const resolverIds = resolver.options.map((o) => Number(o.id)).sort((a, b) => a - b)

    const cfg = buildProductConfiguration(db, productId, storeUuid)
    const block = cfg?.milk?.byProductId?.[String(productId)]
    const configIds = (block?.options ?? []).map((o) => Number(o.id)).sort((a, b) => a - b)
    const configRequired = cfg?.milk ? cfg.milk.required : null

    const onlyInConfig = configIds.filter((id) => !resolverIds.includes(id))
    const onlyInResolver = resolverIds.filter((id) => !configIds.includes(id))
    rows.push({
      productId,
      name: String(p.name),
      schemeId: p.milkSchemeId != null ? Number(p.milkSchemeId) : null,
      resolverRequired: resolver.required,
      configRequired,
      resolverIds,
      configIds,
      onlyInConfig,
      onlyInResolver,
      same: !onlyInConfig.length && !onlyInResolver.length
        && (configRequired == null || configRequired === resolver.required),
    })
  }

  return {
    storeUuid,
    checked: rows.length,
    mismatches: rows.filter((r) => !r.same).length,
    rows,
  }
}

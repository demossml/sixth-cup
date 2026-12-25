/**
 * F3–F7: себестоимость v2 — техкарты на складе.
 *
 * Правила расчёта живут в `costCalc.ts` (чистые функции + тесты), здесь только БД и HTTP.
 * Старый модуль `cost.ts` не тронут: его эндпоинты продолжают работать, чтобы не было
 * регресса у ПВА/каталога и текущего UI.
 */
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { stockItemLinks } from './stock'
import { deleteProductManualCost, getProductCostSettings, saveProductCostSettings, saveProductManualCost } from './productCost'
import {
  parseTechcardBuffer,
  parseTechcardText,
  parseTechcardWorkbook,
  spreadsheetToText,
  type ParsedRecipe,
} from './techcardImport'
import { parseIngredientImport, type IngredientImportCandidate } from './ingredientImport'
import { autoMapTechcardWorkbook } from './techcardAutoMapping'
import {
  allocateOverheads,
  cardInsights,
  cardTotals,
  costPerUnitKop,
  findCycle,
  foodCostPct,
  marginKop,
  menuEngineering,
  overheadPerUnit,
  priceWindowStart,
  retailFromMarkup,
  unitsFromWeights,
  weightedCostKop,
  type LineInput,
  type PricePoint,
  type PurchasePoint,
  type Unit,
} from './costCalc'

type Role = 'owner' | 'manager' | 'viewer'
/** Как задаётся цена продажи: из меню, своя цена карты или наценка от себестоимости. */
type RetailMode = 'catalog' | 'manual' | 'markup'
function roleOf(c: { get: (k: string) => unknown }): Role {
  return (c.get('adminRole' as never) as Role) || 'owner'
}
function requireWrite(c: { get: (k: string) => unknown }) {
  if (roleOf(c) === 'viewer') throw bad('Read-only admin token', 403)
}

const now = () => Date.now()
const DAY_MS = 24 * 60 * 60 * 1000
const kop = (rub: number | null | undefined) => (rub == null ? null : Math.round(Number(rub) * 100))
const rub = (k: number | null | undefined) => (k == null || !Number.isFinite(k) ? null : k / 100)

function normalizeIngredientName(name: string): string {
  const normalized = name
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]+/gi, ' ')
    .trim()
    .replace(/\s+/g, ' ')
  return normalized === 'эспрессо' ? 'espresso' : normalized
}

function isEspressoName(name: string): boolean {
  return normalizeIngredientName(name) === 'espresso'
}

function referencesEspressoName(name: string): boolean {
  return normalizeIngredientName(name).split(' ').some((token) => token === 'espresso' || token === 'эспрессо')
}

function canBeChildCard(card: { kind: string; name: string }): boolean {
  return card.kind === 'semi' || isEspressoName(card.name)
}

function ingredientNameSimilarity(a: string, b: string): number {
  const left = new Set(normalizeIngredientName(a).split(' ').filter(Boolean))
  const right = new Set(normalizeIngredientName(b).split(' ').filter(Boolean))
  if (!left.size || !right.size) return 0
  const shared = [...left].filter((token) => right.has(token)).length
  return shared / new Set([...left, ...right]).size
}

type ImportMatch = {
  id: number
  name: string
  unit: Unit
  packageQty: number | null
  packagePriceRub: number | null
  hasCost: boolean
  exact: boolean
  score: number
}

function findIngredientMatches(name: string, stockItems: {
  id: number
  name: string
  unit: Unit
  packageQty: number | null
  packagePriceKop: number | null
  hasCost?: boolean
}[]): ImportMatch[] {
  const key = normalizeIngredientName(name)
  return stockItems
    .map((item) => {
      const exact = normalizeIngredientName(item.name) === key
      return {
        id: item.id,
        name: item.name,
        unit: item.unit,
        packageQty: item.packageQty,
        packagePriceRub: rub(item.packagePriceKop),
        hasCost: item.hasCost ?? false,
        exact,
        score: exact ? 1 : ingredientNameSimilarity(name, item.name),
      }
    })
    .filter((match) => match.score >= 0.35)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'ru'))
    .slice(0, 5)
}

/** «Американо 200 мл» и товар «Американо» — одна позиция: объём в карте не делает новый товар. */
function productNameKey(raw: string): string {
  return normalizeName(raw).replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim()
}

function findProductMatches(name: string, products: { id: number; name: string }[]) {
  const exactKey = normalizeName(name)
  const looseKey = productNameKey(name)
  return products
    .map((product) => {
      const exact = normalizeName(product.name) === exactKey
      const sameWithoutVolume = looseKey.length >= 3 && productNameKey(product.name) === looseKey
      return {
        ...product,
        exact: exact || sameWithoutVolume,
        score: exact || sameWithoutVolume ? 1 : ingredientNameSimilarity(name, product.name),
      }
    })
    .filter((match) => match.score >= 0.3)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'ru'))
    .slice(0, 5)
}

function findNameMatches<T extends { id: number; name: string }>(name: string, choices: T[]) {
  const key = normalizeName(name)
  return choices
    .map((choice) => {
      const exact = normalizeName(choice.name) === key
      return { ...choice, exact, score: exact ? 1 : ingredientNameSimilarity(name, choice.name) }
    })
    .filter((match) => match.score >= 0.3)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'ru'))
    .slice(0, 5)
}

function decodeImportText(data: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    return new TextDecoder('windows-1251').decode(data)
  }
}

/* ─────────────────────────── цены ─────────────────────────── */

type ItemRow = {
  id: number
  name: string
  unit: Unit
  kind: string
  active: number
  weightPerPcKg: number | null
  densityKgL: number | null
  manualCostKop: number | null
  packageQty: number | null
  packagePriceKop: number | null
  priceMode: 'auto' | 'manual'
  notes: string | null
}

function itemById(id: number): ItemRow | undefined {
  return db
    .prepare(
      `SELECT id, name, unit, kind, active, weight_per_pc_kg AS weightPerPcKg,
              density_kg_l AS densityKgL, manual_cost_kop AS manualCostKop,
              package_qty AS packageQty, package_price_kop AS packagePriceKop,
              price_mode AS priceMode, notes
         FROM stock_items WHERE id=?`,
    )
    .get(id) as ItemRow | undefined
}

export function lastInventoryAt(storeUuid = '', at?: number): number | null {
  const cutoff = at == null ? null : Number(at)
  const row = db
    .prepare(
      `SELECT MAX(posted_at) AS at FROM inventory_docs WHERE status='posted' AND kind='full'
       ${cutoff != null ? 'AND posted_at <= ?' : ''}
       ${storeUuid ? `AND (store_uuid=? OR store_uuid IS NULL OR store_uuid='')` : ''}`,
    )
    .get(...((cutoff != null ? [cutoff] : []) as unknown[]).concat(storeUuid ? [storeUuid] : [])) as { at: number | null } | undefined
  return row?.at ?? null
}

/**
 * Товар каталога, к которому привязана карта.
 *
 * Цена продажи для фудкоста берётся отсюда, а не из снимка карты: в аудите
 * 14.11.2026 у КАПУЧИНО 250 в карте стояло 250 ₽ при цене товара 190 ₽, и
 * маржа считалась по цифре, которой в меню нет.
 */
function productOf(id: number | null | undefined): { id: number; name: string; priceRub: number } | null {
  if (!id) return null
  const row = db.prepare(`SELECT id, name, price FROM products WHERE id=?`).get(id) as
    | { id: number; name: string; price: number | null }
    | undefined
  if (!row) return null
  return { id: row.id, name: row.name, priceRub: Number(row.price) || 0 }
}

/**
 * Средневзвешенная цена всех активных позиций: одно окно на весь справочник.
 * Возвращает карту «позиция → копейки за её базовую единицу».
 */
export function unitCostMap(at = now(), windowDays = 90, storeUuid = ''): Map<number, { costKop: number | null; source: string }> {
  const since = priceWindowStart(at, lastInventoryAt(storeUuid, at), windowDays)

  const purchases = db
    .prepare(
      `SELECT l.stock_item_id AS itemId, i.posted_at AS at, l.qty, l.unit_cost_kop AS unitCostKop
         FROM purchase_invoice_lines l
         JOIN purchase_invoices i ON i.id = l.invoice_id
        WHERE i.status = 'posted' AND i.posted_at >= ? AND i.posted_at <= ?
          ${storeUuid ? `AND (i.store_uuid=? OR i.store_uuid IS NULL OR i.store_uuid='')` : ''}`,
    )
    .all(since, at, ...(storeUuid ? [storeUuid] : [])) as { itemId: number; at: number; qty: number; unitCostKop: number }[]

  const history = db
    .prepare(`SELECT stock_item_id AS itemId, at, cost_kop AS costKop, source FROM stock_item_cost_history WHERE at <= ?`)
    .all(at) as { itemId: number; at: number; costKop: number; source: 'invoice' | 'inventory' | 'manual' | 'backfill' }[]

  const items = db
    .prepare(
      `SELECT id, manual_cost_kop AS manualCostKop, package_qty AS packageQty,
              package_price_kop AS packagePriceKop, price_mode AS priceMode
         FROM stock_items WHERE active=1`,
    )
    .all() as {
      id: number
      manualCostKop: number | null
      packageQty: number | null
      packagePriceKop: number | null
      priceMode: 'auto' | 'manual'
    }[]

  const byItem = new Map<number, PurchasePoint[]>()
  for (const p of purchases) {
    if (!byItem.has(p.itemId)) byItem.set(p.itemId, [])
    byItem.get(p.itemId)!.push({ at: p.at, qty: p.qty, unitCostKop: p.unitCostKop })
  }
  const histByItem = new Map<number, PricePoint[]>()
  for (const h of history) {
    if (!histByItem.has(h.itemId)) histByItem.set(h.itemId, [])
    histByItem.get(h.itemId)!.push({ at: h.at, costKop: h.costKop, source: h.source })
  }

  const out = new Map<number, { costKop: number | null; source: string }>()
  for (const it of items) {
    out.set(
      it.id,
      weightedCostKop(byItem.get(it.id) ?? [], {
        since,
        history: (histByItem.get(it.id) ?? []).filter((p) => p.source !== 'manual' && p.at <= at),
        manualKop:
          it.priceMode === 'manual'
            ? it.packagePriceKop != null && it.packageQty != null && it.packageQty > 0
              ? it.packagePriceKop / it.packageQty
              : it.manualCostKop
            : null,
        priceMode: it.priceMode,
      }),
    )
  }
  return out
}

/* ─────────────────────── карты: чтение и расчёт ─────────────────────── */

type CardRow = {
  id: number
  name: string
  kind: 'dish' | 'semi' | 'modifier'
  outputQty: number
  outputUnit: Unit
  portionMode: 'proportional' | 'whole_batch'
  productId: number | null
  categoryId: number | null
  methodText: string | null
  status: 'draft' | 'active' | 'archived'
  writeOffMode: 'ingredients' | 'semi' | 'semi_then_ingredients' | 'none'
  retailPriceKop: number | null
  markupPct: number
  retailMode: RetailMode
  createdAt: number
  updatedAt: number
}

function cardRow(id: number): CardRow | undefined {
  return db
    .prepare(
      `SELECT id, name, kind, output_qty AS outputQty, output_unit AS outputUnit,
              portion_mode AS portionMode, product_id AS productId,
              category_id AS categoryId, method_text AS methodText, status,
              write_off_mode AS writeOffMode, retail_price_kop AS retailPriceKop, markup_pct AS markupPct,
              retail_mode AS retailMode, created_at AS createdAt, updated_at AS updatedAt
         FROM tech_cards WHERE id=?`,
    )
    .get(id) as CardRow | undefined
}

type VersionRow = { id: number; cardId: number; validFrom: number; note: string | null; methodText: string | null; createdAt: number }
type LineRow = {
  id: number
  versionId: number
  sortOrder: number
  stockItemId: number | null
  childCardId: number | null
  qtyBrutto: number
  lossColdPct: number
  lossHotPct: number
  qtyNetto: number | null
  qtyYield: number | null
  lineRole: 'base' | 'optional'
  priceMode: 'auto' | 'manual'
  manualUnitCostKop: number | null
}

function versionsOf(cardId: number): VersionRow[] {
  return db
    .prepare(
      `SELECT id, card_id AS cardId, valid_from AS validFrom, note, method_text AS methodText, created_at AS createdAt
         FROM tech_card_versions WHERE card_id=? ORDER BY valid_from DESC, id DESC`,
    )
    .all(cardId) as VersionRow[]
}

/** Активная версия на дату: последняя с `valid_from <= at`. */
function activeVersion(cardId: number, at = now()): VersionRow | undefined {
  return db
    .prepare(
      `SELECT id, card_id AS cardId, valid_from AS validFrom, note, method_text AS methodText, created_at AS createdAt
         FROM tech_card_versions WHERE card_id=? AND valid_from<=?
         ORDER BY valid_from DESC, id DESC LIMIT 1`,
    )
    .get(cardId, at) as VersionRow | undefined
}

function linesOf(versionId: number): LineRow[] {
  return db
    .prepare(
      `SELECT id, version_id AS versionId, sort_order AS sortOrder, stock_item_id AS stockItemId,
              child_card_id AS childCardId, qty_brutto AS qtyBrutto,
              loss_cold_pct AS lossColdPct, loss_hot_pct AS lossHotPct,
              qty_netto AS qtyNetto, qty_yield AS qtyYield, line_role AS lineRole,
              price_mode AS priceMode, manual_unit_cost_kop AS manualUnitCostKop
         FROM tech_card_lines WHERE version_id=? ORDER BY sort_order, id`,
    )
    .all(versionId) as LineRow[]
}

/**
 * Полная себестоимость карты-заготовки (не единицы): строка блюда берёт её и делит
 * на норму закладки заготовки. Циклы отсекаются `seen`, результаты — в `memo`.
 */
function totalCostOf(
  cardId: number,
  costs: Map<number, { costKop: number | null; source: string }>,
  memo: Map<number, number | null>,
  seen: Set<number>,
  at = now(),
): number | null {
  if (memo.has(cardId)) return memo.get(cardId)!
  if (seen.has(cardId)) return null // цикл: цены нет, отдельная проверка цикла покажет ошибку
  const card = cardRow(cardId)
  if (!card) return null
  seen.add(cardId)
  const version = activeVersion(cardId, at)
  const total = version ? computeTotals(linesOf(version.id), costs, memo, seen, at) : { costKop: null }
  seen.delete(cardId)
  memo.set(cardId, total.costKop)
  return total.costKop
}

function computeTotals(
  lines: LineRow[],
  costs: Map<number, { costKop: number | null; source: string }>,
  memo: Map<number, number | null>,
  seen: Set<number>,
  at = now(),
): { costKop: number | null; optionalKop: number | null; missing: boolean; inputs: LineInput[] } {
  const inputs: LineInput[] = lines.map((l) => {
    if (l.childCardId) {
      const child = cardRow(l.childCardId)
      return {
        qtyBrutto: l.qtyBrutto,
        lossColdPct: l.lossColdPct,
        lossHotPct: l.lossHotPct,
        qtyNetto: l.qtyNetto,
        qtyYield: l.qtyYield,
        lineRole: l.lineRole,
        child: child
          ? {
              // Стоимость ВСЕЙ карты-заготовки: строка «150 мл» возьмёт долю 150/900.
              costKop: totalCostOf(l.childCardId, costs, memo, seen, at),
              outputQty: child.outputQty,
              outputUnit: child.outputUnit,
              portionMode: child.portionMode,
            }
          : null,
      }
    }
    const item = l.stockItemId ? itemById(l.stockItemId) : undefined
    const manualLine = l.priceMode === 'manual' && l.manualUnitCostKop != null
    return {
      qtyBrutto: l.qtyBrutto,
      lossColdPct: l.lossColdPct,
      lossHotPct: l.lossHotPct,
      qtyNetto: l.qtyNetto,
      qtyYield: l.qtyYield,
      lineRole: l.lineRole,
      unitCostKop: manualLine ? l.manualUnitCostKop : l.stockItemId ? costs.get(l.stockItemId)?.costKop ?? null : null,
      fromUnit: item?.unit,
      toUnit: item?.unit,
      meta: item ? { unit: item.unit, weightPerPcKg: item.weightPerPcKg, densityKgL: item.densityKgL } : undefined,
    }
  })
  const totals = cardTotals(inputs)
  return { costKop: totals.costKop, optionalKop: totals.optionalKop, missing: totals.missing, inputs }
}

export function serializeCard(id: number, opts: { versionId?: number } = {}) {
  const overhead = overheadContext()
  const card = cardRow(id)
  if (!card) return null
  const costs = unitCostMap()
  const memo = new Map<number, number | null>()
  const versions = versionsOf(id)
  const version = opts.versionId ? versions.find((v) => v.id === opts.versionId) : activeVersion(id)
  const lines = version ? linesOf(version.id) : []
  const totals = computeTotals(lines, costs, memo, new Set([id]))

  const costPerUnit = costPerUnitKop(totals.costKop, card.outputQty)
  // Цена продажи: сначала товар каталога (источник истины), потом снимок карты,
  // и только затем расчёт от наценки. Так фудкост и маржа не расходятся с меню.
  const product = productOf(card.productId)
  const catalogRetail = product && product.priceRub > 0 ? product.priceRub : null
  // Дальше `retail` везде в копейках — как retailPriceKop и marginKop.
  // Режим задаёт владелец: «своя цена» и «наценка» важнее цены меню, иначе правка
  // цены в редакторе не влияла бы на маржу (аудит 24.11.2026).
  const manualRetail = card.retailPriceKop
  const markupRetail = retailFromMarkup(costPerUnit, card.markupPct)
  const catalogKop = catalogRetail != null ? catalogRetail * 100 : null
  const retail =
    card.retailMode === 'manual'
      ? manualRetail ?? catalogKop ?? markupRetail
      : card.retailMode === 'markup'
        ? markupRetail ?? manualRetail ?? catalogKop
        : catalogKop ?? manualRetail ?? markupRetail
  const retailSource: 'catalog' | 'card' | 'markup' =
    card.retailMode === 'manual'
      ? 'card'
      : card.retailMode === 'markup'
        ? 'markup'
        : catalogKop != null ? 'catalog' : manualRetail != null ? 'card' : 'markup'
  const fc = foodCostPct(costPerUnit, retail)
  // Полная себестоимость = сырьё + доля постоянных расходов (если владелец включил флаг).
  const overheadPerUnit = overheadForCard(overhead, card.id, retail)
  const fullCostPerUnit = costPerUnit != null && overheadPerUnit != null ? costPerUnit + overheadPerUnit : costPerUnit
  const fullFc = foodCostPct(fullCostPerUnit, retail)
  const priceIssueRows = lines.map((l) => {
    const manualLine = l.priceMode === 'manual' && l.manualUnitCostKop != null
    const item = l.stockItemId ? itemById(l.stockItemId) : undefined
    const effective = manualLine ? l.manualUnitCostKop : l.stockItemId ? costs.get(l.stockItemId)?.costKop ?? null : null
    const childCost = l.childCardId ? totalCostOf(l.childCardId, costs, memo, new Set([id])) : null
    const status: 'ok' | 'missing' | 'zero' = l.childCardId ? (childCost == null ? 'missing' : childCost <= 0 ? 'zero' : 'ok') : effective == null ? 'missing' : effective <= 0 ? 'zero' : 'ok'
    return status === 'ok' ? null : { lineId: l.id, status, name: item?.name ?? (l.childCardId ? `Заготовка #${l.childCardId}` : '—') }
  }).filter((x): x is { lineId: number; status: 'missing' | 'zero'; name: string } => x !== null)
  const costIncomplete = totals.missing || priceIssueRows.length > 0

  return {
    id: card.id,
    name: card.name,
    kind: card.kind,
    outputQty: card.outputQty,
    outputUnit: card.outputUnit,
    portionMode: card.portionMode,
    productId: card.productId,
    /** Название товара каталога: без него карта в списке выглядит «ничьей». */
    productName: product?.name ?? null,
    /** Цена товара из меню — именно она идёт в фудкост и маржу. */
    catalogPriceRub: catalogRetail,
    /** Откуда взята цена продажи: каталог, снимок карты или наценка. */
    retailSource,
    status: card.status,
    writeOffMode: card.writeOffMode,
    retailPriceRub: rub(card.retailPriceKop),
    markupPct: card.markupPct,
    retailMode: card.retailMode,
    methodText: card.methodText,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    importReviewCount: (db
      .prepare(`SELECT COUNT(*) AS count FROM tech_card_import_markers WHERE card_id=? AND reviewed_at IS NULL`)
      .get(card.id) as { count: number }).count,
    version: version ? { id: version.id, validFrom: version.validFrom, note: version.note, methodText: version.methodText } : null,
    versions: versions.map((v) => ({ id: v.id, validFrom: v.validFrom, note: v.note, methodText: v.methodText, active: v.id === version?.id })),
    costRub: rub(totals.costKop),
    costPerUnitRub: rub(costPerUnit),
    optionalRub: rub(totals.optionalKop ?? null),
    retailRub: rub(retail),
    retailCalcRub: rub(retailFromMarkup(costPerUnit, card.markupPct)),
    foodCostPct: fc,
    marginRub: rub(marginKop(costPerUnit, retail)),
    overheadEnabled: overhead.enabled,
    overheadPerUnitRub: rub(overheadPerUnit),
    fullCostPerUnitRub: rub(fullCostPerUnit),
    fullFoodCostPct: fullFc,
    fullMarginRub: rub(marginKop(fullCostPerUnit, retail)),
    /** Доля позиции в структуре продаж, % — видно, почему расходов именно столько. */
    overheadSharePct: overhead.allocationByCard.get(card.id)?.sharePct ?? null,
    /** Из чего складываются постоянные в этой порции: аренда, зарплата, электричество, налоги. */
    overheadBreakdownRub: (overhead.allocationByCard.get(card.id)?.breakdown ?? []).map((b) => ({
      kind: b.kind,
      perUnitRub: rub(b.perUnitKop),
    })),
    missingPrices: totals.missing,
    costIncomplete,
    priceIssues: priceIssueRows,
    insights: [
      // Блюдо без товара каталога — главная дыра аудита 14.11.2026: карта считается,
      // но ни к кассе, ни к цене меню не привязана. Заготовка может быть без товара.
      ...(card.kind !== 'semi' && !card.productId
        ? [{ code: 'no_product', text: 'не привязана к товару каталога', tone: 'warn' as const }]
        : []),
      ...cardInsights({
        costKop: costPerUnit,
        retailKop: retail,
        missingPrices: totals.missing,
        foodCostPct: fc,
      }),
    ],
    lines: lines.map((l, i) => {
      const input = totals.inputs[i]!
      const resolved = cardTotals([input]).lines[0]!
      const item = l.stockItemId ? itemById(l.stockItemId) : undefined
      const child = l.childCardId ? cardRow(l.childCardId) : undefined
      const manualLine = l.priceMode === 'manual' && l.manualUnitCostKop != null
      const effectiveCost = manualLine ? l.manualUnitCostKop : l.stockItemId ? costs.get(l.stockItemId)?.costKop ?? null : null
      const priceStatus: 'ok' | 'missing' | 'zero' = l.childCardId ? (resolved.costKop == null ? 'missing' : resolved.costKop <= 0 ? 'zero' : 'ok') : effectiveCost == null ? 'missing' : effectiveCost <= 0 ? 'zero' : 'ok'
      return {
        id: l.id,
        stockItemId: l.stockItemId,
        stockItemName: item?.name ?? null,
        itemUnit: item?.unit ?? null,
        childCardId: l.childCardId,
        childCardName: child?.name ?? null,
        // Единица заготовки нужна печатной ТТК: иначе в карточке нечего писать в графе «ед. изм.».
        childOutputUnit: child?.outputUnit ?? null,
        qtyBrutto: l.qtyBrutto,
        lossColdPct: l.lossColdPct,
        lossHotPct: l.lossHotPct,
        qtyNetto: resolved.yield.netto,
        qtyYield: resolved.yield.yieldQty,
        computed: resolved.yield.computed,
        warnings: resolved.yield.warnings,
        lineRole: l.lineRole,
        unitCostRub: rub(effectiveCost),
        costSource: manualLine ? 'manual' : l.stockItemId ? costs.get(l.stockItemId)?.source ?? 'none' : 'card',
        lineCostRub: rub(resolved.costKop),
        priceMode: l.priceMode ?? 'auto',
        manualUnitCostKop: l.manualUnitCostKop ?? null,
        priceStatus,
      }
    }),
  }
}

/* ─────────────────────────── схемы тела ─────────────────────────── */

const lineZ = z.object({
  stockItemId: z.number().int().positive().nullable().optional(),
  childCardId: z.number().int().positive().nullable().optional(),
  qtyBrutto: z.number().positive(),
  lossColdPct: z.number().min(-500).max(100).optional(),
  lossHotPct: z.number().min(-500).max(100).optional(),
  qtyNetto: z.number().nonnegative().nullable().optional(),
  qtyYield: z.number().nonnegative().nullable().optional(),
  lineRole: z.enum(['base', 'optional']).optional(),
  priceMode: z.enum(['auto', 'manual']).optional(),
  manualUnitCostKop: z.number().int().nonnegative().nullable().optional(),
})

const cardZ = z.object({
  name: z.string().trim().min(1).max(160),
  kind: z.enum(['dish', 'semi', 'modifier']).optional(),
  outputQty: z.number().positive().optional(),
  outputUnit: z.enum(['kg', 'l', 'pcs', 'g', 'ml']).optional(),
  portionMode: z.enum(['proportional', 'whole_batch']).optional(),
  productId: z.number().int().positive().nullable().optional(),
  categoryId: z.number().int().positive().nullable().optional(),
  methodText: z.string().max(8000).nullable().optional(),
  writeOffMode: z.enum(['ingredients', 'semi', 'semi_then_ingredients', 'none']).optional(),
  retailPriceRub: z.number().nonnegative().nullable().optional(),
  markupPct: z.number().min(0).max(10000).optional(),
  retailMode: z.enum(['catalog', 'manual', 'markup']).optional(),
  lines: z.array(lineZ).optional(),
})

const techCardWorkbookLineZ = z.object({
  stockItemId: z.number().int().positive().nullable(),
  childCardId: z.number().int().positive().nullable(),
  name: z.string().trim().min(1).max(120),
  unit: z.enum(['kg', 'l', 'g', 'ml', 'pcs']),
  qty: z.number().positive().max(10_000_000),
  lineRole: z.enum(['base', 'optional']),
  newItemPackageQty: z.number().positive().max(10_000_000).nullable().optional(),
  newItemPackagePriceRub: z.number().nonnegative().max(10_000_000).nullable().optional(),
}).refine((line) => !(line.stockItemId && line.childCardId), {
  message: 'Строка не может ссылаться одновременно на ингредиент и заготовку',
}).superRefine((line, ctx) => {
  if (
    line.stockItemId == null &&
    line.childCardId == null &&
    line.newItemPackagePriceRub != null &&
    line.newItemPackageQty == null
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['newItemPackageQty'],
      message: 'Для указанной цены упаковки задайте её количество',
    })
  }
})

const techCardWorkbookExistingLineZ = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('keep'),
    lineId: z.number().int().positive(),
  }),
  z.object({
    action: z.literal('delete'),
    lineId: z.number().int().positive(),
  }),
  z.object({
    action: z.literal('edit'),
    lineId: z.number().int().positive(),
    stockItemId: z.number().int().positive().nullable(),
    childCardId: z.number().int().positive().nullable(),
    name: z.string().trim().min(1).max(120),
    unit: z.enum(['kg', 'l', 'g', 'ml', 'pcs']),
    qtyBrutto: z.number().positive().max(10_000_000),
    lineRole: z.enum(['base', 'optional']),
  }),
]).superRefine((line, ctx) => {
  if (line.action === 'edit' && Boolean(line.stockItemId) === Boolean(line.childCardId)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Для изменяемой строки выберите ингредиент или заготовку' })
  }
})

const techCardWorkbookRecipeZ = z.object({
  name: z.string().trim().min(2).max(160),
  sourceSheet: z.string().trim().min(1).max(100),
  sourceRow: z.number().int().positive(),
  targetCardId: z.number().int().positive().nullable(),
  expectedVersionId: z.number().int().positive().nullable().optional(),
  newCardKind: z.enum(['dish', 'semi', 'modifier']).nullable(),
  productId: z.number().int().positive().nullable(),
  outputQty: z.number().positive().nullable(),
  outputUnit: z.enum(['kg', 'l', 'pcs', 'g', 'ml']).nullable(),
  methodText: z.string().max(8000).nullable(),
  lines: z.array(techCardWorkbookLineZ).min(1).max(200),
  existingLines: z.array(techCardWorkbookExistingLineZ).max(200).default([]),
}).superRefine((recipe, ctx) => {
  if (recipe.targetCardId == null && recipe.newCardKind == null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['newCardKind'], message: 'Выберите существующую карту или тип новой' })
  }
  if (recipe.targetCardId == null && (recipe.outputQty == null || recipe.outputUnit == null)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['outputQty'], message: 'Для новой карты укажите выход и единицу измерения' })
  }
  if (recipe.targetCardId != null && recipe.newCardKind != null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['newCardKind'], message: 'Для существующей карты тип задавать не нужно' })
  }
  if (recipe.targetCardId == null && recipe.expectedVersionId != null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['expectedVersionId'], message: 'Для новой карты не может быть версии существующей карты' })
  }
  if (recipe.targetCardId == null && recipe.existingLines.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['existingLines'], message: 'Существующие строки можно менять только у выбранной карты' })
  }
  const existingLineIds = recipe.existingLines.map((line) => line.lineId)
  if (new Set(existingLineIds).size !== existingLineIds.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['existingLines'], message: 'Строка карты указана несколько раз' })
  }
})

const techCardWorkbookConfirmZ = z.object({
  sourceName: z.string().trim().min(1).max(200),
  recipes: z.array(techCardWorkbookRecipeZ).min(1).max(500),
}).superRefine(({ recipes }, ctx) => {
  const targets = recipes.flatMap((recipe) => recipe.targetCardId == null ? [] : [recipe.targetCardId])
  if (new Set(targets).size !== targets.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['recipes'], message: 'Нельзя импортировать несколько строк файла в одну карту за один раз' })
  }
})

/**
 * Блюдо и модификатор обязаны ссылаться на товар каталога: иначе маржа считается
 * по цене-снимку и не связана ни с кассой, ни с меню (аудит 14.11.2026).
 * Заготовка (`semi`) живёт только внутри себестоимости и товара не требует.
 * Импорт техкарт (`/cost/import/*`) пишет в БД напрямую и сюда не попадает.
 */
function requireProductFor(kind: string, productId: number | null | undefined) {
  if (kind === 'semi') return
  if (!productId) throw bad('Выберите товар каталога: без него техкарта не связана с меню и кассой', 400)
  if (!productOf(productId)) throw bad(`Товар #${productId} не найден в каталоге`, 400)
}

function replaceLines(versionId: number, lines: z.infer<typeof lineZ>[]) {
  db.prepare(`DELETE FROM tech_card_lines WHERE version_id=?`).run(versionId)
  const ins = db.prepare(
    `INSERT INTO tech_card_lines(version_id, sort_order, stock_item_id, child_card_id, qty_brutto,
                                 loss_cold_pct, loss_hot_pct, qty_netto, qty_yield, line_role, price_mode, manual_unit_cost_kop)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  )
  lines.forEach((l, i) => {
    if (!l.stockItemId && !l.childCardId) throw bad('Строка без ингредиента и без заготовки', 400)
    if (l.stockItemId && l.childCardId) throw bad('Строка не может быть сразу ингредиентом и заготовкой', 400)
    ins.run(
      versionId,
      i,
      l.stockItemId ?? null,
      l.childCardId ?? null,
      l.qtyBrutto,
      l.lossColdPct ?? 0,
      l.lossHotPct ?? 0,
      l.qtyNetto ?? null,
      l.qtyYield ?? null,
      l.lineRole ?? 'base',
      l.priceMode ?? 'auto',
      l.manualUnitCostKop ?? null,
    )
  })
}

/** Граф «карта → вложенные карты» для проверки циклов. */
function cardGraph(): Record<number, number[]> {
  const rows = db
    .prepare(
      `SELECT DISTINCT v.card_id AS cardId, l.child_card_id AS childId
         FROM tech_card_lines l JOIN tech_card_versions v ON v.id = l.version_id
        WHERE l.child_card_id IS NOT NULL`,
    )
    .all() as { cardId: number; childId: number }[]
  const g: Record<number, number[]> = {}
  for (const r of rows) {
    g[r.cardId] = g[r.cardId] ?? []
    g[r.cardId]!.push(r.childId)
  }
  return g
}

/** Проекция карты на склад: нормы списания + режим + себестоимость товара для кассы. */
export function projectCard(cardId: number, opts: { confirmOverwriteManual?: boolean } = {}): { norms: number; costKop: number | null } {
  const card = cardRow(cardId)
  if (!card) return { norms: 0, costKop: null }
  const version = activeVersion(cardId)
  if (!version) return { norms: 0, costKop: null }
  const lines = linesOf(version.id)
  const totals = computeTotals(lines, unitCostMap(), new Map(), new Set([cardId]))
  const costPerUnit = costPerUnitKop(totals.costKop, card.outputQty)

  const stockUsage = new Map<number, number>()
  const addStock = (itemId: number, qty: number) => stockUsage.set(itemId, (stockUsage.get(itemId) ?? 0) + qty)
  for (const line of lines) {
    if (line.stockItemId) addStock(line.stockItemId, line.qtyBrutto)
  }
  const addBatchIngredients = (childCardId: number, requestedQty: number, seen: Set<number>) => {
    if (seen.has(childCardId)) return
    const child = cardRow(childCardId)
    if (!child || child.portionMode !== 'whole_batch' || !(child.outputQty > 0)) return
    const childVersion = activeVersion(childCardId)
    if (!childVersion) return
    seen.add(childCardId)
    const batches = Math.ceil(requestedQty / child.outputQty)
    for (const childLine of linesOf(childVersion.id)) {
      if (childLine.stockItemId) addStock(childLine.stockItemId, childLine.qtyBrutto * batches)
      else if (childLine.childCardId) addBatchIngredients(childLine.childCardId, childLine.qtyBrutto * batches, seen)
    }
    seen.delete(childCardId)
  }
  for (const line of lines) {
    if (line.childCardId) addBatchIngredients(line.childCardId, line.qtyBrutto, new Set([cardId]))
  }
  db.transaction(() => {
    if (card.productId) {
      const manualNorms = db.prepare(`SELECT stock_item_id AS stockItemId, qty FROM product_stock_norms WHERE product_id=? AND (source='manual' OR source='legacy_unknown' OR source IS NULL)`).all(card.productId) as { stockItemId: number; qty: number }[]
      const oldMode = db.prepare(`SELECT mode, source FROM product_recipe_modes WHERE product_id=?`).get(card.productId) as { mode: string; source: string } | undefined
      const hasManual = manualNorms.length > 0 || oldMode?.source === 'manual'
      if (hasManual && !opts.confirmOverwriteManual) {
        throw bad('У товара есть ручная или legacy-рецептура. Подтвердите замену техкартой', 409)
      }
      if (hasManual) {
        db.prepare(
          `INSERT INTO product_recipe_manual_backups(product_id, mode, norms_json, created_at, card_id) VALUES(?,?,?,?,?)`,
        ).run(card.productId, oldMode?.mode ?? 'raw', JSON.stringify(manualNorms), now(), cardId)
      }
      db.prepare(`DELETE FROM product_stock_norms WHERE product_id=?`).run(card.productId)
      const ins = db.prepare(
        `INSERT OR REPLACE INTO product_stock_norms(product_id, stock_item_id, qty, source) VALUES(?,?,?,'techcard')`,
      )
      for (const [itemId, qty] of stockUsage) ins.run(card.productId, itemId, qty)
      const mode = card.writeOffMode === 'ingredients' ? 'raw' : card.writeOffMode === 'none' ? 'none' : 'piece'
      db.prepare(
        `INSERT INTO product_recipe_modes(product_id, mode, source, card_id, updated_at) VALUES(?,?, 'techcard', ?, ?)
         ON CONFLICT(product_id) DO UPDATE SET mode=excluded.mode, source='techcard', card_id=excluded.card_id, updated_at=excluded.updated_at`,
      ).run(card.productId, mode, cardId, now())
      if (costPerUnit != null) {
        db.prepare(`UPDATE products SET cost_price_kopecks=?, updated_at=? WHERE id=?`).run(Math.round(costPerUnit), now(), card.productId)
      }
    }
  })()
  return { norms: stockUsage.size, costKop: costPerUnit }
}

/* ─────────────────────────── маршруты ─────────────────────────── */

/**
 * Нормализация имени для сопоставления «КАПУЧИНО 250» ↔ «Капучино 250 мл».
 * Регистр, ё/е, пунктуация, «мл»/«г»/«шт» и лишние пробелы не должны мешать.
 */
function normalizeName(raw: string): string {
  // `\b` в JS считается по ASCII, поэтому единицы выкидываем как токены, а не регэкспом.
  const units = new Set(['мл', 'л', 'г', 'гр', 'кг', 'шт'])
  const normalized = raw
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]+/gi, ' ')
    .split(' ')
    .filter((t) => t && !units.has(t))
    .join(' ')
  return normalized === 'эспрессо' ? 'espresso' : normalized
}

/**
 * Best-effort связка «карта → товар каталога» по имени.
 *
 * Нужна, потому что на проде все 12 карт были без productId. Связываем только
 * однозначные совпадения; спорные (0 или 2+ товара) остаются человеку — гадать
 * за владельца нельзя, иначе маржа поедет по чужому товару.
 */
function planProductLinks(): {
  matched: { cardId: number; cardName: string; productId: number; productName: string }[]
  unresolved: { cardId: number; cardName: string; reason: string }[]
} {
  const cards = db
    .prepare(`SELECT id, name, kind, product_id AS productId FROM tech_cards WHERE product_id IS NULL`)
    .all() as { id: number; name: string; kind: string; productId: number | null }[]
  const products = db.prepare(`SELECT id, name FROM products`).all() as { id: number; name: string }[]
  const byName = new Map<string, { id: number; name: string }[]>()
  for (const p of products) {
    const key = normalizeName(p.name)
    if (!key) continue
    const list = byName.get(key) ?? []
    list.push(p)
    byName.set(key, list)
  }
  const matched: { cardId: number; cardName: string; productId: number; productName: string }[] = []
  const unresolved: { cardId: number; cardName: string; reason: string }[] = []
  for (const card of cards) {
    if (card.kind === 'semi') continue // заготовке товар не нужен
    const key = normalizeName(card.name)
    const hits = key ? byName.get(key) ?? [] : []
    if (hits.length === 1) {
      matched.push({ cardId: card.id, cardName: card.name, productId: hits[0]!.id, productName: hits[0]!.name })
    } else {
      unresolved.push({
        cardId: card.id,
        cardName: card.name,
        reason: hits.length === 0 ? 'нет товара с таким названием' : `подходят ${hits.length} товара`,
      })
    }
  }
  return { matched, unresolved }
}

export const adminCostTechCards = new Hono()

  /** Предпросмотр/применение связки карт с товарами по названию. */
  .post('/cost/tech-cards/link-products', (c) => {
    requireWrite(c)
    const dry = c.req.query('dry') !== '0'
    const plan = planProductLinks()
    if (!dry && plan.matched.length) {
      const upd = db.prepare(`UPDATE tech_cards SET product_id=?, updated_at=? WHERE id=?`)
      db.transaction(() => {
        for (const m of plan.matched) upd.run(m.productId, now(), m.cardId)
      })()
    }
    return c.json({ applied: !dry ? plan.matched.length : 0, ...plan })
  })

  .get('/cost/tech-cards', (c) => {
    const q = (c.req.query('q') || '').trim().toLowerCase()
    const kind = c.req.query('kind')
    const onlyProblems = c.req.query('problems') === '1'
    const unlinkedOnly = c.req.query('unlinked') === '1'
    const where: string[] = []
    const args: unknown[] = []
    if (kind) { where.push('kind = ?'); args.push(kind) }
    if (unlinkedOnly) where.push('product_id IS NULL')
    const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const rows = db
      .prepare(
        `SELECT id, name, kind, status, product_id AS productId FROM tech_cards
          ${sqlWhere} ORDER BY name COLLATE NOCASE`,
      )
      .all(...args) as { id: number; name: string; kind: string; status: string; productId: number | null }[]

    const cards = rows
      .filter((r) => !q || r.name.toLowerCase().includes(q))
      .map((r) => serializeCard(r.id))
      .filter(Boolean)
    const filtered = onlyProblems ? cards.filter((c) => c!.insights.length > 0) : cards
    return c.json({
      cards: filtered.map((c) => ({
        id: c!.id,
        name: c!.name,
        kind: c!.kind,
        status: c!.status,
        productId: c!.productId,
        productName: c!.productName,
        catalogPriceRub: c!.catalogPriceRub,
        retailSource: c!.retailSource,
        outputQty: c!.outputQty,
        outputUnit: c!.outputUnit,
        portionMode: c!.portionMode,
        costRub: c!.costRub,
        costPerUnitRub: c!.costPerUnitRub,
        retailRub: c!.retailRub,
        foodCostPct: c!.foodCostPct,
        marginRub: c!.marginRub,
        overheadPerUnitRub: c!.overheadPerUnitRub,
        fullCostPerUnitRub: c!.fullCostPerUnitRub,
        fullFoodCostPct: c!.fullFoodCostPct,
        linesCount: c!.lines.length,
        importReviewCount: c!.importReviewCount,
        version: c!.version ? { id: c!.version.id, validFrom: c!.version.validFrom } : null,
        insights: c!.insights,
      })),
      totals: {
        cards: filtered.length,
        problems: cards.filter((c) => c!.insights.length > 0).length,
        /** Сколько блюд и модификаторов не привязано к товару каталога — видно в шапке. */
        withoutProduct: cards.filter((c) => c!.kind !== 'semi' && !c!.productId).length,
      },
    })
  })

  .get('/cost/tech-cards/:id', (c) => {    const id = Number(c.req.param('id'))
    const versionId = c.req.query('versionId') ? Number(c.req.query('versionId')) : undefined
    const card = serializeCard(id, { versionId })
    if (!card) throw bad('Техкарта не найдена', 404)
    return c.json({ card })
  })

  .post('/cost/tech-cards', zValidator('json', cardZ), (c) => {
    requireWrite(c)
    const p = c.req.valid('json')
    if (p.portionMode === 'whole_batch' && (p.kind ?? 'dish') !== 'semi') {
      throw bad('Расход целыми партиями можно задать только для заготовки', 400)
    }
    requireProductFor(p.kind ?? 'dish', p.productId)
    const t = now()
    const id = db.transaction(() => {
      const info = db
        .prepare(
          `INSERT INTO tech_cards(name, kind, output_qty, output_unit, portion_mode, product_id, category_id, method_text,
                                  status, write_off_mode, retail_price_kop, markup_pct, retail_mode, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?,?,'draft',?,?,?,?,?,?)`,
        )
        .run(
          p.name,
          p.kind ?? 'dish',
          p.outputQty ?? 1,
          p.outputUnit ?? 'pcs',
          p.portionMode ?? 'proportional',
          p.productId ?? null,
          p.categoryId ?? null,
          p.methodText ?? null,
          p.writeOffMode ?? 'ingredients',
          kop(p.retailPriceRub),
          p.markupPct ?? 300,
          p.retailMode ?? 'catalog',
          t,
          t,
        )
      const cardId = Number(info.lastInsertRowid)
      const v = db
        .prepare(`INSERT INTO tech_card_versions(card_id, valid_from, note, method_text, created_at) VALUES(?,?,?,?,?)`)
        .run(cardId, t, 'создание', p.methodText ?? null, t)
      replaceLines(Number(v.lastInsertRowid), p.lines ?? [])
      return cardId
    })()
    return c.json({ ok: true, card: serializeCard(id) })
  })

  .put('/cost/tech-cards/:id', zValidator('json', cardZ.partial()), (c) => {
    requireWrite(c)
    const id = Number(c.req.param('id'))
    const cur = cardRow(id)
    if (!cur) throw bad('Техкарта не найдена', 404)
    const p = c.req.valid('json')
    if ((p.portionMode ?? cur.portionMode) === 'whole_batch' && (p.kind ?? cur.kind) !== 'semi') {
      throw bad('Расход целыми партиями можно задать только для заготовки', 400)
    }
    // Правка без привязки к товару не проходит — иначе карта снова «ничья».
    requireProductFor(
      p.kind ?? cur.kind,
      p.productId !== undefined ? p.productId : cur.productId,
    )
    const t = now()
    db.transaction(() => {
      db.prepare(
        `UPDATE tech_cards SET name=?, kind=?, output_qty=?, output_unit=?, portion_mode=?, product_id=?, category_id=?,
                               method_text=?, write_off_mode=?, retail_price_kop=?, markup_pct=?, retail_mode=?, updated_at=?
          WHERE id=?`,
      ).run(
        p.name ?? cur.name,
        p.kind ?? cur.kind,
        p.outputQty ?? cur.outputQty,
        p.outputUnit ?? cur.outputUnit,
        p.portionMode ?? cur.portionMode,
        p.productId !== undefined ? p.productId : cur.productId,
        p.categoryId !== undefined ? p.categoryId : cur.categoryId,
        p.methodText !== undefined ? p.methodText : cur.methodText,
        p.writeOffMode ?? cur.writeOffMode,
        p.retailPriceRub !== undefined ? kop(p.retailPriceRub) : cur.retailPriceKop,
        p.markupPct ?? cur.markupPct,
        p.retailMode ?? cur.retailMode,
        t,
        id,
      )
      if (p.methodText !== undefined) {
        const v = activeVersion(id)
        if (v) db.prepare(`UPDATE tech_card_versions SET method_text=? WHERE id=?`).run(p.methodText, v.id)
      }
      if (p.lines) {
        const wantVersion = c.req.query('versionId')
        const v = wantVersion
          ? versionsOf(id).find((x) => x.id === Number(wantVersion)) ?? null
          : activeVersion(id)
        if (!v) throw bad('У карты нет версии', 400)
        replaceLines(v.id, p.lines)
        db.prepare(`UPDATE tech_card_versions SET note=?, method_text=COALESCE(?, method_text) WHERE id=?`).run(v.note ?? 'правка', p.methodText !== undefined ? p.methodText : null, v.id)
      }
      // Циклы проверяем после записи: граф должен быть актуальным.
      const cycle = findCycle(cardGraph(), id)
      if (cycle) throw bad(`Заготовка входит сама в себя: ${cycle.join(' → ')}`, 400)
    })()
    return c.json({ ok: true, card: serializeCard(id) })
  })

  .delete('/cost/tech-cards/:id', (c) => {
    requireWrite(c)
    const id = Number(c.req.param('id'))
    const used = db
      .prepare(
        `SELECT DISTINCT v.card_id AS cardId FROM tech_card_lines l JOIN tech_card_versions v ON v.id=l.version_id
          WHERE l.child_card_id=?`,
      )
      .all(id) as { cardId: number }[]
    if (used.length) {
      const names = used.map((u) => cardRow(u.cardId)?.name ?? `#${u.cardId}`)
      throw bad(`Нельзя удалить: заготовка входит в карты: ${names.join(', ')}`, 409)
    }
    const card = cardRow(id)
    const r = db.prepare(`DELETE FROM tech_cards WHERE id=?`).run(id)
    if (!r.changes) throw bad('Техкарта не найдена', 404)
    if (card?.productId) db.prepare(`DELETE FROM product_stock_norms WHERE product_id=?`).run(card.productId)
    return c.json({ ok: true })
  })

  /** Новая версия: копия активной на дату вступления (D3 — версия только при смене состава). */
  .post(
    '/cost/tech-cards/:id/versions',
    zValidator(
      'json',
      z.object({ validFrom: z.number().int().positive().optional(), note: z.string().max(300).optional() }),
    ),
    (c) => {
      requireWrite(c)
      const id = Number(c.req.param('id'))
      const currentCard = cardRow(id)
      if (!currentCard) throw bad('Техкарта не найдена', 404)
      const p = c.req.valid('json')
      const from = p.validFrom ?? now()
      const base = activeVersion(id, from)
      const versionId = db.transaction(() => {
        const info = db
          .prepare(`INSERT INTO tech_card_versions(card_id, valid_from, note, method_text, created_at) VALUES(?,?,?,?,?)`)
          .run(id, from, p.note ?? null, base?.methodText ?? currentCard.methodText, now())
        const vid = Number(info.lastInsertRowid)
        if (base) {
          const lines = linesOf(base.id)
          const ins = db.prepare(
            `INSERT INTO tech_card_lines(version_id, sort_order, stock_item_id, child_card_id, qty_brutto,
                                         loss_cold_pct, loss_hot_pct, qty_netto, qty_yield, line_role, price_mode, manual_unit_cost_kop)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          for (const l of lines) {
            ins.run(
              vid,
              l.sortOrder,
              l.stockItemId,
              l.childCardId,
              l.qtyBrutto,
              l.lossColdPct,
              l.lossHotPct,
              l.qtyNetto,
              l.qtyYield,
              l.lineRole,
              l.priceMode ?? 'auto',
              l.manualUnitCostKop ?? null,
            )
          }
        }
        return vid
      })()
      return c.json({ ok: true, versionId, card: serializeCard(id, { versionId }) })
    },
  )

  .post('/cost/tech-cards/:id/publish', async (c) => {
    requireWrite(c)
    const id = Number(c.req.param('id'))
    const card = cardRow(id)
    if (!card) throw bad('Техкарта не найдена', 404)
    const cycle = findCycle(cardGraph(), id)
    if (cycle) throw bad(`Заготовка входит сама в себя: ${cycle.join(' → ')}`, 400)
    const body = await c.req.json().catch(() => ({})) as { confirmOverwriteManual?: boolean }
    const projection = db.transaction(() => {
      db.prepare(`UPDATE tech_cards SET status='active', updated_at=? WHERE id=?`).run(now(), id)
      return projectCard(id, { confirmOverwriteManual: body?.confirmOverwriteManual === true })
    })()
    return c.json({ ok: true, projection, card: serializeCard(id) })
  })

  .get('/cost/tech-cards/:id/usage', (c) => {
    const id = Number(c.req.param('id'))
    const rows = db
      .prepare(
        `SELECT DISTINCT v.card_id AS cardId, l.qty_brutto AS qty
           FROM tech_card_lines l JOIN tech_card_versions v ON v.id = l.version_id
          WHERE l.child_card_id=?`,
      )
      .all(id) as { cardId: number; qty: number }[]
    const usage = rows.map((r) => {
      const parent = serializeCard(r.cardId)
      return {
        cardId: r.cardId,
        name: parent?.name ?? `#${r.cardId}`,
        kind: parent?.kind ?? 'dish',
        qty: r.qty,
        costPerUnitRub: parent?.costPerUnitRub ?? null,
      }
    })
    const itemRows = db
      .prepare(
        `SELECT DISTINCT v.card_id AS cardId FROM tech_card_lines l JOIN tech_card_versions v ON v.id=l.version_id
          WHERE l.child_card_id=?`,
      )
      .all(id)
    return c.json({ usage, parents: itemRows.length })
  })

  .post('/cost/tech-cards/:id/import-reviewed', (c) => {
    requireWrite(c)
    const id = Number(c.req.param('id'))
    if (!cardRow(id)) throw bad('Техкарта не найдена', 404)
    const result = db
      .prepare(`UPDATE tech_card_import_markers SET reviewed_at=? WHERE card_id=? AND reviewed_at IS NULL`)
      .run(now(), id)
    return c.json({ reviewed: result.changes })
  })

  .post('/cost/tech-cards/import/preview', async (c) => {
    requireWrite(c)
    const body = await c.req.parseBody()
    const file = body.file
    if (!file || typeof file === 'string') throw bad('Выберите Excel-файл', 400)
    if (file.size > 15 * 1024 * 1024) throw bad('Файл больше 15 МБ', 400)
    if (!/\.xlsx?$/i.test(file.name)) throw bad('Поддерживаются только файлы XLSX и XLS', 400)

    let parsed: ReturnType<typeof parseTechcardWorkbook>
    try {
      parsed = parseTechcardWorkbook(await file.arrayBuffer())
    } catch (error) {
      throw bad(`Не удалось разобрать Excel: ${error instanceof Error ? error.message : 'неизвестная ошибка'}`, 400)
    }
    if (!parsed.recipes.length) throw bad('В книге не найдены техкарты', 400)

    const stockItemCosts = unitCostMap()
    const stockItems = db
      .prepare(
        `SELECT id, name, unit, package_qty AS packageQty, package_price_kop AS packagePriceKop
           FROM stock_items WHERE active=1 ORDER BY name COLLATE NOCASE`,
      )
      .all() as {
      id: number
      name: string
      unit: Unit
      packageQty: number | null
      packagePriceKop: number | null
    }[]
    const stockItemsForMatching = stockItems.map((item) => ({
      ...item,
      hasCost: stockItemCosts.get(item.id)?.costKop != null,
    }))
    const cards = db
      .prepare(`SELECT id, name, kind, product_id AS productId, output_unit AS outputUnit
                  FROM tech_cards WHERE status<>'archived' ORDER BY name COLLATE NOCASE`)
      .all() as {
      id: number
      name: string
      kind: 'dish' | 'semi' | 'modifier'
      productId: number | null
      outputUnit: Unit
    }[]
    const products = db
      .prepare(`SELECT id, name FROM products ORDER BY name COLLATE NOCASE`)
      .all() as { id: number; name: string }[]

    const recipes = parsed.recipes.map((recipe) => ({
      ...recipe,
      cardMatches: findNameMatches(recipe.name, cards.filter((card) => card.kind === recipe.kind)).map((match) => {
        const version = activeVersion(match.id)
        const currentLines = version ? linesOf(version.id).map((line) => {
          const item = line.stockItemId ? itemById(line.stockItemId) : undefined
          const child = line.childCardId ? cardRow(line.childCardId) : undefined
          return {
            lineId: line.id,
            stockItemId: line.stockItemId,
            childCardId: line.childCardId,
            name: item?.name ?? child?.name ?? 'Неизвестный ингредиент',
            unit: item?.unit ?? child?.outputUnit ?? null,
            qtyBrutto: line.qtyBrutto,
            lossColdPct: line.lossColdPct,
            lossHotPct: line.lossHotPct,
            qtyNetto: line.qtyNetto,
            qtyYield: line.qtyYield,
            lineRole: line.lineRole,
          }
        }) : []
        return { ...match, currentVersionId: version?.id ?? null, currentLines }
      }),
      productMatches: findProductMatches(recipe.name, products),
      lines: recipe.lines.map((line) => ({
        ...line,
        matches: findIngredientMatches(line.ingredientName, stockItemsForMatching),
        semiMatches: findNameMatches(line.ingredientName, cards.filter(canBeChildCard)),
      })),
    }))
    const mappingInputs = recipes.map((recipe) => ({
      key: recipe.key,
      name: recipe.name,
      cards: recipe.cardMatches.map(({ id, name, score }) => ({ id, name, score })),
      products: recipe.productMatches.map(({ id, name, score }) => ({ id, name, score })),
      lines: recipe.lines.map((line, lineIndex) => {
        const isEspresso = referencesEspressoName(line.ingredientName)
        const stockMatches = isEspresso ? [] : line.matches
          .filter((match) => match.unit === line.unit)
          .map(({ id, name, score }) => ({ id, name, score }))
        const childCards = line.semiMatches
          .filter((match) => {
            const card = cards.find((candidate) => candidate.id === match.id)
            return card != null &&
              canBeChildCard(card) &&
              card.outputUnit === line.unit &&
              (!isEspresso || isEspressoName(card.name))
          })
          .map(({ id, name, score }) => ({ id, name, score }))
        return {
          recipeKey: recipe.key,
          lineIndex,
          name: line.ingredientName,
          unit: line.unit,
          isEspresso,
          stockItems: stockMatches,
          childCards,
        }
      }),
    }))
    const autoMatches = await autoMapTechcardWorkbook(mappingInputs)
    return c.json({
      sourceName: file.name,
      recipes,
      warnings: parsed.warnings,
      autoMatches,
      stockItems: stockItemsForMatching.map(({ id, name, unit, packageQty, packagePriceKop, hasCost }) => ({
        id,
        name,
        unit,
        packageQty,
        packagePriceRub: rub(packagePriceKop),
        hasCost,
      })),
      cards: cards.map((card) => ({ ...card, canBeChild: canBeChildCard(card) })),
      products,
    })
  })

  .post(
    '/cost/tech-cards/import/confirm',
    zValidator('json', techCardWorkbookConfirmZ),
    (c) => {
      requireWrite(c)
      const { sourceName, recipes } = c.req.valid('json')
      const affected: { id: number; name: string; changeKind: 'created' | 'updated' }[] = []
      const createdProductsByName = new Map<string, number>()
      let productsCreated = 0
      const createItem = db.prepare(
        `INSERT INTO stock_items(name, kind, unit, min_qty, multiplicity, notes,
                                 package_qty, package_price_kop, manual_cost_kop, price_mode,
                                 active, created_at, updated_at)
         VALUES(?, 'raw', ?, 0, 1, ?, ?, ?, NULL, 'manual', 1, ?, ?)`,
      )
      const addCreatedItemHistory = db.prepare(
        `INSERT INTO stock_item_cost_history(stock_item_id, at, cost_kop, source) VALUES(?,?,?,'manual')`,
      )
      const createMarker = db.prepare(
        `INSERT INTO tech_card_import_markers(card_id, source_name, source_sheet, source_row, change_kind, created_at)
         VALUES(?,?,?,?,?,?)`,
      )
      const createdStockItems = new Map<string, {
        id: number
        packageQty: number | null
        packagePriceKop: number | null
      }>()
      const createMissingProduct = (recipeName: string) => {
        // Объём в названии карты — это размер порции, а не отдельный товар меню.
        const withoutVolume = recipeName
          .replace(/\s*[,(]?\s*\d+(?:[.,]\d+)?\s*(?:мл|ml|г|гр|g|л|l|шт\.?)\s*\)?\s*$/i, '')
          .replace(/\s+\d{2,3}\s*$/, '')
          .trim()
        const productName = (withoutVolume || recipeName.trim()).slice(0, 60).trim()
        const key = normalizeName(productName)
        // «КАПУЧИНО 300 мл» и товар «Капучино» — одна позиция: цифры в названии карты это объём.
        const looseKey = key.replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim()
        const created = createdProductsByName.get(key) ?? createdProductsByName.get(looseKey)
        if (created) return created
        const existing = (db.prepare(`SELECT id, name FROM products`).all() as { id: number; name: string }[])
          .find((product) => {
            const productKey = normalizeName(product.name)
            if (productKey === key) return true
            return looseKey.length >= 3 &&
              productKey.replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim() === looseKey
          })
        if (existing) return existing.id
        const at = now()
        const sortOrder = ((db.prepare(`SELECT COALESCE(MAX(sort_order), -1) AS max FROM products`).get() as { max: number }).max) + 1
        const inserted = db.prepare(
          `INSERT INTO products(name, price, icon, available, description, sort_order, created_at, updated_at,
                                counts_as_cup, free_eligible, tax, measure, cost_price_kopecks, catalog_source)
           VALUES(?, 0, 'Coffee', 0, ?, ?, ?, ?, 0, 0, 'NO_VAT', 'шт', 0, 'SIXTH_CUP')`,
        ).run(productName, 'Создано при импорте техкарты; укажите цену и проверьте перед публикацией.', sortOrder, at, at)
        const id = Number(inserted.lastInsertRowid)
        createdProductsByName.set(key, id)
        if (looseKey) createdProductsByName.set(looseKey, id)
        productsCreated++
        return id
      }

      db.transaction(() => {
        recipes.forEach((recipe, index) => {
          let cardId: number
          let changeKind: 'created' | 'updated'
          let kind: 'dish' | 'semi' | 'modifier'
          let preservedLines: z.infer<typeof lineZ>[] = []

          if (recipe.targetCardId != null) {
            const existing = cardRow(recipe.targetCardId)
            if (!existing) throw bad(`Техкарта #${recipe.targetCardId} больше не найдена`, 409)
            if (existing.status === 'archived') throw bad(`Техкарта «${existing.name}» архивирована`, 409)
            cardId = existing.id
            kind = existing.kind
            const currentVersion = activeVersion(cardId)
            if (recipe.expectedVersionId !== undefined && (currentVersion?.id ?? null) !== recipe.expectedVersionId) {
              throw bad(`Техкарта «${existing.name}» изменилась после предпросмотра. Повторите импорт`, 409)
            }
            const currentLines = currentVersion ? linesOf(currentVersion.id) : []
            const currentLinesById = new Map(currentLines.map((line) => [line.id, line]))
            const consumedLineIds = new Set<number>()
            for (const importedLine of recipe.lines) {
              if (importedLine.stockItemId == null && importedLine.childCardId == null) continue
              const matched = currentLines.find((line) =>
                !consumedLineIds.has(line.id) &&
                line.stockItemId === importedLine.stockItemId &&
                line.childCardId === importedLine.childCardId,
              )
              if (matched) consumedLineIds.add(matched.id)
            }
            const unmatchedCurrentLines = currentLines.filter((line) => !consumedLineIds.has(line.id))
            const unmatchedLineIds = new Set(unmatchedCurrentLines.map((line) => line.id))
            const decisionsByLineId = new Map(recipe.existingLines.map((decision) => [decision.lineId, decision]))
            for (const decision of recipe.existingLines) {
              if (!currentLinesById.has(decision.lineId)) {
                throw bad(`Строка техкарты #${decision.lineId} изменилась после предпросмотра. Повторите импорт`, 409)
              }
              if (!unmatchedLineIds.has(decision.lineId)) {
                throw bad(`Строка техкарты #${decision.lineId} уже сопоставлена с Excel`, 409)
              }
            }
            preservedLines = unmatchedCurrentLines.flatMap((previous) => {
              const decision = decisionsByLineId.get(previous.id)
              if (!decision || decision.action === 'keep') {
                return [{
                  stockItemId: previous.stockItemId,
                  childCardId: previous.childCardId,
                  qtyBrutto: previous.qtyBrutto,
                  lossColdPct: previous.lossColdPct,
                  lossHotPct: previous.lossHotPct,
                  qtyNetto: previous.qtyNetto,
                  qtyYield: previous.qtyYield,
                  lineRole: previous.lineRole,
                }]
              }
              if (decision.action === 'delete') return []

              if (referencesEspressoName(decision.name) && decision.childCardId == null) {
                throw bad('Эспрессо должно ссылаться на существующую техкарту Espresso', 400)
              }
              if (decision.stockItemId != null) {
                const stockItem = db
                  .prepare(`SELECT unit FROM stock_items WHERE id=? AND active=1`)
                  .get(decision.stockItemId) as { unit: Unit } | undefined
                if (!stockItem) throw bad(`Ингредиент #${decision.stockItemId} не найден или выключен`, 409)
                if (stockItem.unit !== decision.unit) {
                  throw bad(`Единица ингредиента «${decision.name}» не совпадает с «${decision.unit}»`, 409)
                }
              } else {
                const child = decision.childCardId == null ? undefined : cardRow(decision.childCardId)
                if (!child || !canBeChildCard(child)) throw bad(`Техкарта-компонент #${decision.childCardId} не найдена`, 409)
                if (referencesEspressoName(decision.name) && !isEspressoName(child.name)) {
                  throw bad('Строка Espresso должна ссылаться на техкарту Espresso', 400)
                }
                if (child.outputUnit !== decision.unit) {
                  throw bad(`Единица техкарты «${child.name}» не совпадает с «${decision.unit}»`, 409)
                }
              }

              const sameIngredient =
                previous.stockItemId === decision.stockItemId && previous.childCardId === decision.childCardId
              return [{
                stockItemId: decision.stockItemId,
                childCardId: decision.childCardId,
                qtyBrutto: decision.qtyBrutto,
                lossColdPct: sameIngredient ? previous.lossColdPct : 0,
                lossHotPct: sameIngredient ? previous.lossHotPct : 0,
                qtyNetto: null,
                qtyYield: null,
                lineRole: decision.lineRole,
              }]
            })
            const productId = kind === 'semi'
              ? null
              : recipe.productId ?? existing.productId ?? createMissingProduct(recipe.name)
            requireProductFor(kind, productId)
            if (productId !== existing.productId) {
              db.prepare(`UPDATE tech_cards SET product_id=?, updated_at=? WHERE id=?`).run(productId, now(), cardId)
            }
            if (recipe.methodText) {
              db.prepare(`UPDATE tech_cards SET method_text=?, updated_at=? WHERE id=?`).run(recipe.methodText, now(), cardId)
            }
            changeKind = 'updated'
          } else {
            kind = recipe.newCardKind!
            const productId = kind === 'semi' ? null : recipe.productId ?? createMissingProduct(recipe.name)
            requireProductFor(kind, productId)
            const createdAt = now() + index
            const inserted = db.prepare(
              `INSERT INTO tech_cards(name, kind, output_qty, output_unit, product_id, method_text,
                                      status, write_off_mode, created_at, updated_at)
               VALUES(?,?,?,?,?,?,'draft','ingredients',?,?)`,
            ).run(recipe.name, kind, recipe.outputQty, recipe.outputUnit, productId, recipe.methodText, createdAt, createdAt)
            cardId = Number(inserted.lastInsertRowid)
            changeKind = 'created'
          }

          // Версия должна быть активной сразу: `activeVersion` берёт valid_from<=now(), а порядок
          // при равном времени задаёт id — иначе карта на миг остаётся без состава.
          const versionTime = now()
          const versionMethodText = recipe.methodText ?? cardRow(cardId)?.methodText ?? null
          const version = db.prepare(
            `INSERT INTO tech_card_versions(card_id, valid_from, note, method_text, created_at) VALUES(?,?,?,?,?)`,
          ).run(cardId, versionTime, `Импорт из ${sourceName} · ${recipe.sourceSheet}:${recipe.sourceRow}`, versionMethodText, versionTime)
          const versionId = Number(version.lastInsertRowid)
          const lines: z.infer<typeof lineZ>[] = recipe.lines.map((line) => {
            let stockItemId = line.stockItemId
            if (referencesEspressoName(line.name) && line.childCardId == null) {
              throw bad('Эспрессо должно ссылаться на существующую техкарту Espresso', 400)
            }
            if (stockItemId != null) {
              const stockItem = db
                .prepare(`SELECT unit FROM stock_items WHERE id=? AND active=1`)
                .get(stockItemId) as { unit: Unit } | undefined
              if (!stockItem) throw bad(`Ингредиент #${stockItemId} не найден или выключен`, 409)
              if (stockItem.unit !== line.unit) {
                throw bad(`Единица «${line.name}» изменилась: выберите позицию с единицей ${line.unit}`, 409)
              }
            } else if (line.childCardId != null) {
              const child = cardRow(line.childCardId)
              if (!child || !canBeChildCard(child)) throw bad(`Техкарта-компонент #${line.childCardId} не найдена`, 409)
              if (referencesEspressoName(line.name) && !isEspressoName(child.name)) {
                throw bad('Строка Espresso должна ссылаться на техкарту Espresso', 400)
              }
              if (child.outputUnit !== line.unit) {
                throw bad(`Единица техкарты «${child.name}» не совпадает с «${line.unit}»`, 409)
              }
            } else {
              const normalized = `${line.unit}:${normalizeIngredientName(line.name)}`
              const createdInBatch = createdStockItems.get(normalized)
              if (createdInBatch) {
                const packageQty = line.newItemPackageQty
                const packagePriceKop = line.newItemPackagePriceRub == null
                  ? null
                  : Math.round(line.newItemPackagePriceRub * 100)
                if (packageQty !== createdInBatch.packageQty || packagePriceKop !== createdInBatch.packagePriceKop) {
                  throw bad(`Для повторяющейся позиции «${line.name}» укажите одинаковые размер и цену упаковки`, 400)
                }
                stockItemId = createdInBatch.id
              } else {
                const exact = (db
                  .prepare(`SELECT id, name, unit FROM stock_items WHERE active=1`)
                  .all() as { id: number; name: string; unit: Unit }[])
                  .find((item) => item.unit === line.unit && normalizeIngredientName(item.name) === normalizeIngredientName(line.name))
                if (exact) {
                  stockItemId = exact.id
                } else {
                  const createdAt = now()
                  const packagePriceKop = line.newItemPackagePriceRub == null
                    ? null
                    : Math.round(line.newItemPackagePriceRub * 100)
                  const notes = packagePriceKop == null
                    ? `Импорт ТТК: ${sourceName} · цена не указана`
                    : `Импорт ТТК: ${sourceName}`
                  stockItemId = Number(createItem.run(
                    line.name,
                    line.unit,
                    notes,
                    line.newItemPackageQty,
                    packagePriceKop,
                    createdAt,
                    createdAt,
                  ).lastInsertRowid)
                  if (packagePriceKop != null && line.newItemPackageQty != null) {
                    addCreatedItemHistory.run(stockItemId, createdAt, packagePriceKop / line.newItemPackageQty)
                  }
                  createdStockItems.set(normalized, {
                    id: stockItemId,
                    packageQty: line.newItemPackageQty ?? null,
                    packagePriceKop,
                  })
                }
              }
            }
            return {
              stockItemId,
              childCardId: line.childCardId,
              qtyBrutto: line.qty,
              lossColdPct: 0,
              lossHotPct: 0,
              lineRole: line.lineRole,
            }
          })
          replaceLines(versionId, [...lines, ...preservedLines])
          const cycle = findCycle(cardGraph(), cardId)
          if (cycle) throw bad(`Заготовка входит сама в себя: ${cycle.join(' → ')}`, 400)
          createMarker.run(cardId, sourceName, recipe.sourceSheet, recipe.sourceRow, changeKind, versionTime)
          const card = cardRow(cardId)
          if (card) affected.push({ id: cardId, name: card.name, changeKind })
        })
      })()
      return c.json({ applied: affected.length, productsCreated, cards: affected })
    },
  )

  .post('/cost/items/import/preview', async (c) => {
    requireWrite(c)
    const contentType = c.req.header('content-type') ?? ''
    let text: string
    let sourceName: string | null = null

    if (contentType.includes('multipart/form-data')) {
      const body = await c.req.parseBody()
      const file = body.file
      if (!file || typeof file === 'string') throw bad('Выберите файл для разбора', 400)
      if (file.size > 15 * 1024 * 1024) throw bad('Файл больше 15 МБ', 400)
      sourceName = file.name
      const lower = file.name.toLowerCase()
      const buffer = await file.arrayBuffer()
      if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
        text = decodeImportText(buffer)
      } else if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
        try {
          text = spreadsheetToText(buffer)
        } catch (error) {
          throw bad(`Не удалось прочитать таблицу: ${error instanceof Error ? error.message : 'неизвестная ошибка'}`, 400)
        }
      } else {
        throw bad('Поддерживаются Excel, CSV, TSV и TXT. PDF передаётся после локального извлечения текста.', 400)
      }
    } else {
      let raw: unknown
      try {
        raw = await c.req.json()
      } catch {
        throw bad('Ожидался JSON с текстом документа', 400)
      }
      const parsed = z.object({
        text: z.string().trim().min(1).max(100_000),
        sourceName: z.string().max(200).nullable().optional(),
      }).safeParse(raw)
      if (!parsed.success) throw bad(parsed.error.issues[0]?.message ?? 'Некорректный текст', 400)
      text = parsed.data.text
      sourceName = parsed.data.sourceName ?? null
    }

    if (!text.trim()) throw bad('В файле не найден текст для разбора', 400)
    if (text.length > 100_000) throw bad('Извлечённый текст больше 100 000 символов', 400)

    let parsed: Awaited<ReturnType<typeof parseIngredientImport>>
    try {
      parsed = await parseIngredientImport(text)
    } catch (error) {
      throw bad(`Не удалось разобрать позиции: ${error instanceof Error ? error.message : 'ошибка AI'}`, 502)
    }

    const stockItems = db
      .prepare(
        `SELECT id, name, unit, package_qty AS packageQty, package_price_kop AS packagePriceKop
           FROM stock_items WHERE active=1 ORDER BY name COLLATE NOCASE`,
      )
      .all() as {
      id: number
      name: string
      unit: Unit
      packageQty: number | null
      packagePriceKop: number | null
    }[]
    const items = parsed.items.map((item: IngredientImportCandidate) => ({
      ...item,
      matches: findIngredientMatches(item.name, stockItems),
    }))
    const sourceLines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    const parsedSource = new Set(items.map((item) => item.sourceLine.trim().toLowerCase()))
    const unparsedLines = sourceLines.filter(
      (line) =>
        /(?:₽|руб\.?)/i.test(line) &&
        !parsedSource.has(line.toLowerCase()) &&
        !items.some((item) => item.sourceLine.trim().toLowerCase() === line.toLowerCase()),
    )
    return c.json({ items, provider: parsed.provider, sourceName, unparsedLines })
  })

  .post(
    '/cost/items/import/confirm',
    zValidator(
      'json',
      z.object({
        items: z.array(
          z.discriminatedUnion('action', [
            z.object({ action: z.literal('skip') }),
            z.object({
              action: z.literal('create'),
              name: z.string().trim().min(2).max(120),
              unit: z.enum(['g', 'ml', 'pcs']),
              packageQty: z.number().positive().max(10_000_000),
              packagePriceRub: z.number().nonnegative().max(10_000_000),
            }),
            z.object({
              action: z.literal('update'),
              stockItemId: z.number().int().positive(),
              name: z.string().trim().min(2).max(120),
              unit: z.enum(['g', 'ml', 'pcs']),
              packageQty: z.number().positive().max(10_000_000),
              packagePriceRub: z.number().nonnegative().max(10_000_000),
            }),
          ]),
        ).min(1).max(500),
      }),
    ),
    (c) => {
      requireWrite(c)
      const { items } = c.req.valid('json')
      let created = 0
      let updated = 0
      let skipped = 0
      const at = now()
      const insert = db.prepare(
        `INSERT INTO stock_items(name, kind, unit, min_qty, multiplicity, notes,
                                 package_qty, package_price_kop, manual_cost_kop, price_mode,
                                 active, created_at, updated_at)
         VALUES(?, 'raw', ?, 0, 1, 'Импорт ингредиентов', ?, ?, NULL, 'manual', 1, ?, ?)`,
      )
      const update = db.prepare(
        `UPDATE stock_items SET name=?, package_qty=?, package_price_kop=?, manual_cost_kop=NULL,
                                price_mode='manual', updated_at=? WHERE id=? AND active=1`,
      )
      const addHistory = db.prepare(
        `INSERT INTO stock_item_cost_history(stock_item_id, at, cost_kop, source) VALUES(?,?,?,'manual')`,
      )

      db.transaction(() => {
        for (const item of items) {
          if (item.action === 'skip') {
            skipped++
            continue
          }
          const packagePriceKop = Math.round(item.packagePriceRub * 100)
          let stockItemId: number
          if (item.action === 'create') {
            const result = insert.run(item.name, item.unit, item.packageQty, packagePriceKop, at, at)
            stockItemId = Number(result.lastInsertRowid)
            created++
          } else {
            const existing = db
              .prepare(`SELECT id, unit FROM stock_items WHERE id=? AND active=1`)
              .get(item.stockItemId) as { id: number; unit: Unit } | undefined
            if (!existing) throw bad(`Позиция для обновления ${item.stockItemId} не найдена`, 404)
            if (existing.unit !== item.unit) {
              throw bad(`Единицу позиции нельзя изменить при импорте: ${item.name}`, 400)
            }
            update.run(item.name, item.packageQty, packagePriceKop, at, item.stockItemId)
            db.prepare(`DELETE FROM cost_price_migration_conflicts WHERE stock_item_id=?`).run(item.stockItemId)
            stockItemId = item.stockItemId
            updated++
          }
          addHistory.run(stockItemId, at, packagePriceKop / item.packageQty)
        }
      })()
      return c.json({ created, updated, skipped })
    },
  )

  /** Ингредиенты = позиции склада + цена и её источник. */
  .post(
    '/cost/items',
    zValidator(
      'json',
      z.object({
        name: z.string().trim().min(2).max(120),
        unit: z.enum(['g', 'ml', 'pcs']),
        packageQty: z.number().positive().max(10_000_000),
        packagePriceRub: z.number().nonnegative().max(10_000_000),
      }),
    ),
    (c) => {
      requireWrite(c)
      const { name, unit, packageQty, packagePriceRub } = c.req.valid('json')
      if (referencesEspressoName(name)) {
        throw bad('Строку Espresso нужно сопоставить с существующей техкартой Espresso', 400)
      }
      const key = normalizeIngredientName(name)
      const at = now()
      const packagePriceKop = kop(packagePriceRub)!
      const create = db.transaction(() => {
        const existing = (db
          .prepare(`SELECT id, name FROM stock_items WHERE active=1 AND unit=?`)
          .all(unit) as { id: number; name: string }[])
          .find((item) => normalizeIngredientName(item.name) === key)
        if (existing) {
          throw bad(`Ингредиент «${existing.name}» уже существует — выберите его вместо создания дубля`, 409)
        }
        const id = Number(db.prepare(
          `INSERT INTO stock_items(name, kind, unit, min_qty, multiplicity, notes,
                                   package_qty, package_price_kop, manual_cost_kop, price_mode,
                                   active, created_at, updated_at)
           VALUES(?, 'raw', ?, 0, 1, 'Создано при импорте техкарт', ?, ?, NULL, 'manual', 1, ?, ?)`,
        ).run(name, unit, packageQty, packagePriceKop, at, at).lastInsertRowid)
        db.prepare(
          `INSERT INTO stock_item_cost_history(stock_item_id, at, cost_kop, source) VALUES(?,?,?,'manual')`,
        ).run(id, at, packagePriceKop / packageQty)
        return id
      })
      return c.json({ id: create() }, 201)
    },
  )

  .get('/cost/items', (c) => {
    const q = (c.req.query('q') || '').trim().toLowerCase()
    const onlyProblems = c.req.query('problems') === '1'
    const costs = unitCostMap()
    const rows = db
      .prepare(
        `SELECT id, name, unit, kind, active, weight_per_pc_kg AS weightPerPcKg, density_kg_l AS densityKgL,
                manual_cost_kop AS manualCostKop, package_qty AS packageQty,
                package_price_kop AS packagePriceKop, price_mode AS priceMode, notes
           FROM stock_items WHERE active=1 ORDER BY name COLLATE NOCASE`,
      )
      .all() as ItemRow[]
    const used = new Map(
      (
        db
          .prepare(
            `SELECT l.stock_item_id AS itemId, COUNT(DISTINCT v.card_id) AS n
               FROM tech_card_lines l JOIN tech_card_versions v ON v.id=l.version_id
              GROUP BY l.stock_item_id`,
          )
          .all() as { itemId: number; n: number }[]
      ).map((r) => [r.itemId, r.n]),
    )
    const items = rows
      .filter((r) => !q || r.name.toLowerCase().includes(q))
      .map((r) => {
        const cost = costs.get(r.id) ?? { costKop: null, source: 'none' }
        return {
          id: r.id,
          name: r.name,
          unit: r.unit,
          kind: r.kind,
          weightPerPcKg: r.weightPerPcKg,
          densityKgL: r.densityKgL,
          manualCostRub: rub(r.manualCostKop),
          packageQty: r.packageQty,
          packagePriceRub: rub(r.packagePriceKop),
          priceMode: r.priceMode,
          costRub: rub(cost.costKop),
          costSource: cost.source,
          cards: used.get(r.id) ?? 0,
          notes: r.notes,
          problems: cost.costKop == null ? ['нет цены'] : r.unit === 'pcs' && !r.weightPerPcKg ? ['не задан вес штуки'] : [],
        }
      })
    return c.json({ items: onlyProblems ? items.filter((i) => i.problems.length) : items })
  })

  .put(
    '/cost/items/:id',
    zValidator(
      'json',
      z.object({
        name: z.string().trim().min(1).max(200).optional(),
        unit: z.enum(['kg', 'l', 'pcs', 'g', 'ml']).optional(),
        manualCostRub: z.number().nonnegative().nullable().optional(),
        packageQty: z.number().positive().nullable().optional(),
        packagePriceRub: z.number().nonnegative().nullable().optional(),
        priceMode: z.enum(['auto', 'manual']).optional(),
        weightPerPcKg: z.number().positive().nullable().optional(),
        densityKgL: z.number().positive().nullable().optional(),
        notes: z.string().max(300).nullable().optional(),
      }),
    ),
    (c) => {
      requireWrite(c)
      const id = Number(c.req.param('id'))
      const cur = itemById(id)
      if (!cur) throw bad('Позиция не найдена', 404)
      const p = c.req.valid('json')
      if (p.unit !== undefined && p.unit !== cur.unit) {
        const { blocking } = stockItemLinks(id)
        if (blocking.length) {
          throw bad(`Единицу нельзя менять: позиция используется (${blocking.join(', ')})`, 400)
        }
      }

      const manual = p.manualCostRub !== undefined ? kop(p.manualCostRub) : cur.manualCostKop
      const packageQty = p.packageQty !== undefined ? p.packageQty : cur.packageQty
      const packagePriceKop =
        p.packagePriceRub !== undefined ? kop(p.packagePriceRub) : cur.packagePriceKop
      if (packagePriceKop != null && (packageQty == null || packageQty <= 0)) {
        throw bad('Укажите количество в упаковке вместе с её ценой', 400)
      }
      const priceMode =
        p.priceMode ??
        (p.manualCostRub !== undefined || p.packageQty !== undefined || p.packagePriceRub !== undefined
          ? 'manual'
          : cur.priceMode)
      const manualUnitCost =
        packagePriceKop != null && packageQty != null ? packagePriceKop / packageQty : manual
      db.transaction(() => {
        db.prepare(
          `UPDATE stock_items SET name=?, unit=?, manual_cost_kop=?, package_qty=?, package_price_kop=?,
                                  price_mode=?, weight_per_pc_kg=?, density_kg_l=?, notes=?, updated_at=?
            WHERE id=?`,
        ).run(
          p.name ?? cur.name,
          p.unit ?? cur.unit,
          manual,
          packageQty,
          packagePriceKop,
          priceMode,
          p.weightPerPcKg !== undefined ? p.weightPerPcKg : cur.weightPerPcKg,
          p.densityKgL !== undefined ? p.densityKgL : cur.densityKgL,
          p.notes !== undefined ? p.notes : cur.notes,
          now(),
          id,
        )
        const priceChanged =
          p.manualCostRub !== undefined ||
          p.packageQty !== undefined ||
          p.packagePriceRub !== undefined ||
          (p.priceMode !== undefined && p.priceMode !== cur.priceMode)
        if (priceChanged && priceMode === 'manual' && manualUnitCost != null) {
          db.prepare(
            `INSERT INTO stock_item_cost_history(stock_item_id, at, cost_kop, source) VALUES(?,?,?,'manual')`,
          ).run(id, now(), manualUnitCost)
        }
        if (
          (p.packageQty !== undefined || p.packagePriceRub !== undefined) &&
          packageQty != null &&
          packagePriceKop != null
        ) {
          db.prepare(`DELETE FROM cost_price_migration_conflicts WHERE stock_item_id=?`).run(id)
        }
      })()
      return c.json({ ok: true })
    },
  )

  .get('/cost/items/:id/price-history', (c) => {
    const id = Number(c.req.param('id'))
    if (!itemById(id)) throw bad('Позиция не найдена', 404)
    const history = db
      .prepare(
        `SELECT at, cost_kop AS costKop, source FROM stock_item_cost_history WHERE stock_item_id=? ORDER BY at`,
      )
      .all(id) as { at: number; costKop: number; source: string }[]
    const invoices = db
      .prepare(
        `SELECT i.posted_at AS at, l.qty, l.unit_cost_kop AS unitCostKop, i.number
           FROM purchase_invoice_lines l JOIN purchase_invoices i ON i.id=l.invoice_id
          WHERE l.stock_item_id=? AND i.status='posted' ORDER BY i.posted_at`,
      )
      .all(id) as { at: number; qty: number; unitCostKop: number; number: string | null }[]
    return c.json({
      history: history.map((h) => ({ at: h.at, costRub: rub(h.costKop), source: h.source })),
      purchases: invoices.map((i) => ({ at: i.at, qty: i.qty, unitCostRub: rub(i.unitCostKop), number: i.number })),
    })
  })

  .get('/cost/migration-conflicts', (c) => {
    const rows = db
      .prepare(
        `SELECT c.id, c.cost_ingredient_id AS costIngredientId, c.stock_item_id AS stockItemId,
                  ci.name AS ingredientName, ci.unit, c.old_pack_qty AS oldPackQty,
                  c.old_pack_price_kop AS oldPackPriceKop,
                  c.existing_manual_cost_kop AS existingManualCostKop, c.reason
             FROM cost_price_migration_conflicts c
             JOIN cost_ingredients ci ON ci.id=c.cost_ingredient_id
            ORDER BY ci.name COLLATE NOCASE, c.id`,
      )
      .all() as {
      id: number
      costIngredientId: number
      stockItemId: number
      ingredientName: string
      unit: Unit
      oldPackQty: number
      oldPackPriceKop: number
      existingManualCostKop: number | null
      reason: string
    }[]
    return c.json({
      conflicts: rows.map((row) => ({
        ...row,
        oldPackPriceRub: rub(row.oldPackPriceKop),
        existingManualCostRub: rub(row.existingManualCostKop),
      })),
    })
  })

  /** Сводка проблем по всем картам: то, что владелец должен увидеть сам. */
  .get('/cost/insights', (c) => {
    const ids = (db.prepare(`SELECT id FROM tech_cards ORDER BY name`).all() as { id: number }[]).map((r) => r.id)
    const cards = ids.map((id) => serializeCard(id)).filter(Boolean)
    const rows = cards.flatMap((card) =>
      card!.insights.map((i) => ({ cardId: card!.id, name: card!.name, code: i.code, text: i.text, tone: i.tone })),
    )
    const byCode = new Map<string, number>()
    for (const r of rows) byCode.set(r.code, (byCode.get(r.code) ?? 0) + 1)
    return c.json({ rows, summary: [...byCode.entries()].map(([code, count]) => ({ code, count })) })
  })

  /** Массовая замена ингредиента во всех картах (или в выбранных) с коэффициентом. */
  .post(
    '/cost/bulk/replace-ingredient',
    zValidator(
      'json',
      z.object({
        fromStockItemId: z.number().int().positive(),
        toStockItemId: z.number().int().positive(),
        factor: z.number().positive().max(1000).optional(),
        cardIds: z.array(z.number().int().positive()).optional(),
        confirmOverwriteManual: z.boolean().optional(),
      }),
    ),
    (c) => {
      requireWrite(c)
      const p = c.req.valid('json')
      if (!itemById(p.fromStockItemId) || !itemById(p.toStockItemId)) throw bad('Позиция склада не найдена', 404)
      const factor = p.factor ?? 1
      const result = db.transaction(() => {
        const affected = db
          .prepare(
            `SELECT DISTINCT v.card_id AS cardId FROM tech_card_lines l
               JOIN tech_card_versions v ON v.id=l.version_id
              WHERE l.stock_item_id=?`,
          )
          .all(p.fromStockItemId) as { cardId: number }[]
        const ids = p.cardIds ? affected.filter((a) => p.cardIds!.includes(a.cardId)) : affected
        let lines = 0
        for (const { cardId } of ids) {
          const v = activeVersion(cardId)
          if (!v) continue
          const r = db
            .prepare(
              `UPDATE tech_card_lines SET stock_item_id=?, qty_brutto=ROUND(qty_brutto*?, 3)
                WHERE version_id=? AND stock_item_id=?`,
            )
            .run(p.toStockItemId, factor, v.id, p.fromStockItemId)
          lines += r.changes
          projectCard(cardId, { confirmOverwriteManual: p.confirmOverwriteManual === true })
        }
        return { cards: ids.length, lines }
      })()
      return c.json({ ok: true, ...result })
    },
  )

  /** Массовая правка потерь по выбранным картам. */
  .post(
    '/cost/bulk/loss-pct',
    zValidator(
      'json',
      z.object({
        cardIds: z.array(z.number().int().positive()).min(1),
        stockItemId: z.number().int().positive().optional(),
        lossColdPct: z.number().min(-500).max(100),
        lossHotPct: z.number().min(-500).max(100).optional(),
        confirmOverwriteManual: z.boolean().optional(),
      }),
    ),
    (c) => {
      requireWrite(c)
      const p = c.req.valid('json')
      let lines = 0
      db.transaction(() => {
        for (const cardId of p.cardIds) {
          const v = activeVersion(cardId)
          if (!v) continue
          const r = p.stockItemId
            ? db
                .prepare(
                  `UPDATE tech_card_lines SET loss_cold_pct=?, loss_hot_pct=COALESCE(?, loss_hot_pct)
                    WHERE version_id=? AND stock_item_id=?`,
                )
                .run(p.lossColdPct, p.lossHotPct ?? null, v.id, p.stockItemId)
            : db
                .prepare(
                  `UPDATE tech_card_lines SET loss_cold_pct=?, loss_hot_pct=COALESCE(?, loss_hot_pct)
                    WHERE version_id=? AND child_card_id IS NULL`,
                )
                .run(p.lossColdPct, p.lossHotPct ?? null, v.id)
          lines += r.changes
          projectCard(cardId, { confirmOverwriteManual: p.confirmOverwriteManual === true })
        }
      })()
      return c.json({ ok: true, lines })
    },
  )

  /** Сводка v2: карты, фудкост, маржа, проблемы — вместо старого /cost/summary. */
  .get('/cost/overview', (c) => {
    const overhead = overheadContext()
    const ids = (db.prepare(`SELECT id FROM tech_cards ORDER BY name`).all() as { id: number }[]).map((r) => r.id)
    const cards = ids
      .map((id) => serializeCard(id))
      .filter((c): c is NonNullable<ReturnType<typeof serializeCard>> => c !== null)
    const withCost = cards.filter((c) => c.costPerUnitRub != null && c.retailRub != null)
    const avgFoodCost =
      withCost.length > 0
        ? Math.round((withCost.reduce((s, c) => s + (c.foodCostPct ?? 0), 0) / withCost.length) * 10) / 10
        : null
    const avgFullFoodCost =
      withCost.length > 0
        ? Math.round((withCost.reduce((s, c) => s + (c.fullFoodCostPct ?? c.foodCostPct ?? 0), 0) / withCost.length) * 10) / 10
        : null
    return c.json({
      cards: cards.map((c) => ({
        id: c.id,
        name: c.name,
        kind: c.kind,
        status: c.status,
        costPerUnitRub: c.costPerUnitRub,
        retailRub: c.retailRub,
        foodCostPct: c.foodCostPct,
        marginRub: c.marginRub,
        fullCostPerUnitRub: c.fullCostPerUnitRub,
        fullFoodCostPct: c.fullFoodCostPct,
        fullMarginRub: c.fullMarginRub,
        insights: c.insights,
      })),
      avgFoodCostPct: avgFoodCost,
      avgFullFoodCostPct: avgFullFoodCost,
      overheadEnabled: overhead.enabled,
      // Блок «Постоянные расходы» на сводке: владелец должен видеть, заполнены ли аренда,
      // зарплата, электричество и налоги, и куда их вписать.
      overhead: {
        totalRub: overhead.totalRub,
        perUnitRub: rub(overhead.perUnitKop),
        appliedPerUnitRub: rub(overhead.appliedKop),
        basisLabel: overhead.basisLabel,
        enabled: overhead.enabled,
        filled: overhead.totalKop > 0,
      },
      problems: cards.filter((c) => c.insights.length > 0).length,
      cardsTotal: cards.length,
    })
  })

/* ───────────────────── F9: импорт прямо в модель v2 ───────────────────── */

/**
 * Импорт техкарт больше не пишет в старые cost_*: он создаёт позиции склада и карты v2.
 * Так у раздела остаётся один источник правды — `stock_items` + `tech_cards`.
 */
export function importParsedV2(parsed: ParsedRecipe[]): {
  cardsCreated: number
  cardsUpdated: number
  linesAdded: number
  itemsCreated: number
  itemsWithoutPrice: string[]
} {
  const result = { cardsCreated: 0, cardsUpdated: 0, linesAdded: 0, itemsCreated: 0, itemsWithoutPrice: [] as string[] }
  const t = now()

  const ensureItem = (name: string, unit: Unit, costPerBaseKop: number | null): number => {
    const found = db
      .prepare(`SELECT id FROM stock_items WHERE lower(name)=lower(?) AND unit=? AND active=1 ORDER BY id LIMIT 1`)
      .get(name, unit) as { id: number } | undefined
    if (found) {
      if (costPerBaseKop != null) {
        db.prepare(`UPDATE stock_items SET manual_cost_kop=?, updated_at=? WHERE id=?`).run(costPerBaseKop, t, found.id)
      }
      return found.id
    }
    const info = db
      .prepare(
        `INSERT INTO stock_items(name, kind, unit, min_qty, multiplicity, notes, manual_cost_kop, active, created_at, updated_at)
         VALUES(?, 'raw', ?, 0, 1, 'импорт техкарты', ?, 1, ?, ?)`,
      )
      .run(name, unit, costPerBaseKop, t, t)
    result.itemsCreated++
    if (costPerBaseKop == null) result.itemsWithoutPrice.push(name)
    return Number(info.lastInsertRowid)
  }

  db.transaction(() => {
    for (const rec of parsed) {
      const card = db
        .prepare(`SELECT id FROM tech_cards WHERE lower(name)=lower(?) ORDER BY id LIMIT 1`)
        .get(rec.name) as { id: number } | undefined
      let cardId: number
      if (card) {
        cardId = card.id
        result.cardsUpdated++
      } else {
        const info = db
          .prepare(
            `INSERT INTO tech_cards(name, kind, output_qty, output_unit, method_text, status, write_off_mode, created_at, updated_at)
             VALUES(?,?,?,?,?,'draft','ingredients',?,?)`,
          )
          .run(rec.name, 'dish', 1, 'pcs', rec.methodText, t, t)
        cardId = Number(info.lastInsertRowid)
        result.cardsCreated++
      }
      const version = activeVersion(cardId) ?? (() => {
        const info = db
          .prepare(`INSERT INTO tech_card_versions(card_id, valid_from, note, method_text, created_at) VALUES(?,?,?,?,?)`)
          .run(cardId, t, 'импорт', rec.methodText ?? null, t)
        return { id: Number(info.lastInsertRowid), cardId, validFrom: t, note: 'импорт', methodText: rec.methodText ?? null, createdAt: t }
      })()
      const lines: z.infer<typeof lineZ>[] = rec.lines.map((l) => ({
        stockItemId: ensureItem(l.ingredientName, l.unit, null),
        qtyBrutto: l.qty,
        lossColdPct: 0,
        lossHotPct: 0,
        lineRole: l.lineRole,
      }))
      replaceLines(version.id, lines)
      result.linesAdded += lines.length
    }
  })()

  return result
}

adminCostTechCards
  .post(
    '/cost/import/techcards-text',
    zValidator('json', z.object({ text: z.string().min(1).max(500_000) })),
    (c) => {
      requireWrite(c)
      const parsed = parseTechcardText(c.req.valid('json').text)
      if (!parsed.length) throw bad('Не удалось разобрать техкарту — проверьте формат', 400)
      return c.json({ ok: true, parsed: parsed.length, ...importParsedV2(parsed) })
    },
  )
  .post('/cost/import/techcards-file', async (c) => {
    requireWrite(c)
    const body = await c.req.parseBody()
    const file = body['file']
    if (!file || typeof file === 'string') throw bad('Нужен файл file (xlsx/csv)', 400)
    const f = file as File
    if (f.size > 5 * 1024 * 1024) throw bad('Файл больше 5 МБ — сохраните техкарту отдельно', 400)
    let parsed
    try {
      parsed = parseTechcardBuffer(await f.arrayBuffer(), f.name || 'techcard.xlsx')
    } catch (e) {
      throw bad(e instanceof Error ? e.message : 'Не удалось прочитать файл', 400)
    }
    if (!parsed.length) throw bad('В файле не найдено рецептов с составом', 400)
    return c.json({ ok: true, file: f.name, parsed: parsed.length, ...importParsedV2(parsed) })
  })
  /** Массовое добавление ингредиентов (ИИ-прайс): только позиции склада, без карт. */
  .post(
    '/cost/import/items-bulk',
    zValidator(
      'json',
      z.object({
        items: z.array(
          z.object({
            name: z.string().trim().min(1).max(120),
            unit: z.enum(['g', 'ml', 'pcs']),
            packQty: z.number().positive(),
            packPriceRub: z.number().nonnegative().nullable().optional(),
          }),
        ),
      }),
    ),
    (c) => {
      requireWrite(c)
      const { items } = c.req.valid('json')
      const t = now()
      let created = 0
      db.transaction(() => {
        for (const it of items) {
          const packagePriceKop = it.packPriceRub == null ? null : Math.round(it.packPriceRub * 100)
          const costKop = packagePriceKop == null ? null : packagePriceKop / it.packQty
          const found = db
            .prepare(`SELECT id FROM stock_items WHERE lower(name)=lower(?) AND unit=? AND active=1 LIMIT 1`)
            .get(it.name, it.unit) as { id: number } | undefined
          if (found) {
            if (costKop != null) {
              db.prepare(
                `UPDATE stock_items SET manual_cost_kop=NULL, package_qty=?, package_price_kop=?,
                                        price_mode='manual', updated_at=? WHERE id=?`,
              ).run(it.packQty, packagePriceKop, t, found.id)
              db.prepare(
                `INSERT INTO stock_item_cost_history(stock_item_id, at, cost_kop, source) VALUES(?,?,?,'manual')`,
              ).run(found.id, t, costKop)
            } else {
              db.prepare(
                `UPDATE stock_items SET package_qty=COALESCE(package_qty, ?), updated_at=? WHERE id=?`,
              ).run(it.packQty, t, found.id)
            }
            continue
          }
          const createdItem = db.prepare(
            `INSERT INTO stock_items(name, kind, unit, min_qty, multiplicity, notes,
                                     package_qty, package_price_kop, price_mode, active, created_at, updated_at)
             VALUES(?, 'raw', ?, 0, 1, 'ИИ-прайс', ?, ?, ?, 1, ?, ?)`,
          ).run(it.name, it.unit, it.packQty, packagePriceKop, costKop == null ? 'auto' : 'manual', t, t)
          const itemId = Number(createdItem.lastInsertRowid)
          if (costKop != null) {
            db.prepare(
              `INSERT INTO stock_item_cost_history(stock_item_id, at, cost_kop, source) VALUES(?,?,?,'manual')`,
            ).run(itemId, t, costKop)
          }
          created++
        }
      })()
      return c.json({ ok: true, created })
    },
  )

/* ───────────────── F10: склейка дублей позиций склада ───────────────── */

/**
 * Дубли появляются естественно: импорт принёс «Молоко», руками завели «молоко».
 * Склейка переносит ВСЕ ссылки на одну позицию (карты, нормы, документы, историю),
 * чтобы средневзвешенная цена считалась по всем поставкам, и убирает лишние строки.
 */
export function mergeStockItems(keepId: number, rawMergeIds: number[]): {
  merged: number
  moved: Record<string, number>
} {
  const keep = itemById(keepId)
  if (!keep) throw bad('Позиция, которую оставляем, не найдена', 404)
  const ids = [...new Set(rawMergeIds)].filter((id) => id !== keepId)
  if (!ids.length) throw bad('Нечего склеивать', 400)

  const norm = (s: string) => s.trim().toLowerCase()
  for (const id of ids) {
    const other = itemById(id)
    if (!other) throw bad(`Позиция ${id} не найдена`, 404)
    if (other.unit !== keep.unit) {
      throw bad(`Нельзя склеить «${other.name}» (${other.unit}) и «${keep.name}» (${keep.unit}): разные единицы`, 400)
    }
    if (norm(other.name) !== norm(keep.name)) {
      throw bad(`Нельзя склеить разные позиции: «${other.name}» и «${keep.name}»`, 400)
    }
  }

  const placeholders = ids.map(() => '?').join(',')
  const moved: Record<string, number> = {}

  db.transaction(() => {
    moved.lines = db
      .prepare(`UPDATE tech_card_lines SET stock_item_id=? WHERE stock_item_id IN (${placeholders})`)
      .run(keepId, ...ids).changes
    // Нормы склада: сначала переносим (UNIQUE(product_id, stock_item_id)), потом убираем старые.
    db.prepare(
      `INSERT OR REPLACE INTO product_stock_norms(product_id, stock_item_id, qty, source)
       SELECT product_id, ?, qty, source FROM product_stock_norms WHERE stock_item_id IN (${placeholders})`,
    ).run(keepId, ...ids)
    db.prepare(`DELETE FROM product_stock_norms WHERE stock_item_id IN (${placeholders})`).run(...ids)
    // Документы тоже переводим на оставшуюся позицию: иначе DELETE упрётся в FK,
    // а средневзвешенная не увидит поставки склеенной позиции.
    const repoint = (table: string) =>
      db.prepare(`UPDATE ${table} SET stock_item_id=? WHERE stock_item_id IN (${placeholders})`).run(keepId, ...ids).changes
    moved.invoices = repoint('purchase_invoice_lines')
    moved.orderLines = repoint('purchase_order_lines')
    moved.returnLines = repoint('supplier_return_lines')
    moved.inventoryLines = repoint('inventory_lines')
    moved.writeoffLines = repoint('stock_writeoff_lines')
    moved.batches = db
      .prepare(`UPDATE stock_batches SET stock_item_id=? WHERE stock_item_id IN (${placeholders})`)
      .run(keepId, ...ids).changes
    moved.movements = db
      .prepare(`UPDATE stock_movements SET stock_item_id=? WHERE stock_item_id IN (${placeholders})`)
      .run(keepId, ...ids).changes
    moved.history = db
      .prepare(`UPDATE stock_item_cost_history SET stock_item_id=? WHERE stock_item_id IN (${placeholders})`)
      .run(keepId, ...ids).changes
    // Ручную цену берём, если у основной её нет.
    if (keep.manualCostKop == null) {
      const donor = db
        .prepare(
          `SELECT manual_cost_kop AS v FROM stock_items WHERE id IN (${placeholders}) AND manual_cost_kop IS NOT NULL ORDER BY id LIMIT 1`,
        )
        .get(...ids) as { v: number } | undefined
      if (donor) db.prepare(`UPDATE stock_items SET manual_cost_kop=?, updated_at=? WHERE id=?`).run(donor.v, now(), keepId)
    }
    db.prepare(`DELETE FROM stock_items WHERE id IN (${placeholders})`).run(...ids)
  })()

  return { merged: ids.length, moved }
}

adminCostTechCards
  /** Группы дублей: одинаковые имя (без регистра) и единица. */
  .get('/cost/items/duplicates', (c) => {
    const rows = db
      .prepare(
        `SELECT id, name, unit, manual_cost_kop AS manualCostKop
           FROM stock_items WHERE active=1 ORDER BY lower(trim(name)), unit, id`,
      )
      .all() as { id: number; name: string; unit: Unit; manualCostKop: number | null }[]
    const costs = unitCostMap()
    const used = new Map(
      (
        db
          .prepare(
            `SELECT l.stock_item_id AS itemId, COUNT(DISTINCT v.card_id) AS n
               FROM tech_card_lines l JOIN tech_card_versions v ON v.id=l.version_id
              GROUP BY l.stock_item_id`,
          )
          .all() as { itemId: number; n: number }[]
      ).map((r) => [r.itemId, r.n]),
    )
    const groups = new Map<string, typeof rows>()
    for (const r of rows) {
      const key = `${r.name.trim().toLowerCase()}|${r.unit}`
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(r)
    }
    const duplicates = [...groups.values()]
      .filter((g) => g.length > 1)
      .map((g) => ({
        key: `${g[0]!.name.trim().toLowerCase()}|${g[0]!.unit}`,
        name: g[0]!.name,
        unit: g[0]!.unit,
        items: g.map((i) => ({
          id: i.id,
          name: i.name,
          costRub: rub(costs.get(i.id)?.costKop ?? null),
          costSource: costs.get(i.id)?.source ?? 'none',
          cards: used.get(i.id) ?? 0,
        })),
        // Рекомендация: та, у которой больше карт, затем с ценой из накладных, затем меньший id.
        suggestedKeepId:
          [...g].sort((a, b) => {
            const ca = used.get(a.id) ?? 0
            const cb = used.get(b.id) ?? 0
            if (ca !== cb) return cb - ca
            const sa = costs.get(a.id)?.source === 'invoice' ? 1 : 0
            const sb = costs.get(b.id)?.source === 'invoice' ? 1 : 0
            if (sa !== sb) return sb - sa
            return a.id - b.id
          })[0]!.id,
      }))
    return c.json({ groups: duplicates, total: duplicates.reduce((s, g) => s + g.items.length - 1, 0) })
  })

  .post(
    '/cost/items/merge',
    zValidator(
      'json',
      z.object({
        keepId: z.number().int().positive(),
        mergeIds: z.array(z.number().int().positive()).min(1),
      }),
    ),
    (c) => {
      requireWrite(c)
      const p = c.req.valid('json')
      const r = mergeStockItems(p.keepId, p.mergeIds)
      return c.json({ ok: true, ...r })
    },
  )

/* ─────────── F11: постоянные расходы и полная себестоимость ─────────── */

type OverheadRow = { id: number; name: string; kind: string; amountKop: number; period: string; active: number; sortOrder: number }

function settingValue(key: string, fallback: string): string {
  const row = db.prepare(`SELECT value FROM cost_settings WHERE key=?`).get(key) as { value: string } | undefined
  return row?.value ?? fallback
}

function setSettingValue(key: string, value: string) {
  db.prepare(
    `INSERT INTO cost_settings(key, value) VALUES(?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
  ).run(key, value)
}

export function overheadRows(): OverheadRow[] {
  return db
    .prepare(
      `SELECT id, name, kind, amount_kop AS amountKop, period, active, sort_order AS sortOrder
         FROM cost_overheads ORDER BY sort_order, id`,
    )
    .all() as OverheadRow[]
}

/**
 * Веса популярности по позициям: «насколько эта позиция продаётся чаще других».
 * Штуки из них считаются от общего плана: units = план × вес / сумма весов.
 */
export function planRows(): Map<number, number> {
  const rows = db.prepare(`SELECT card_id AS cardId, weight FROM cost_sales_plan`).all() as {
    cardId: number
    weight: number
  }[]
  return new Map(rows.map((r) => [r.cardId, Number(r.weight) || 0]))
}



/**
 * Факт продаж по картам за окно: сначала привязка к товару кассы, если её нет — по имени.
 *
 * ВАЖНО: `LOWER()` в SQLite не трогает кириллицу, поэтому имена нормализуем в JS —
 * иначе «Латте» из чека никогда не совпадёт с «латте» из карты.
 */
export function salesByCard(days: number, store?: string | null): Map<number, { qty: number; revenue: number }> {
  const since = now() - days * DAY_MS
  const storeSql = store ? 'AND store_uuid = ?' : ''
  const args = store ? [since, store] : [since]

  const byProduct = new Map<number, { qty: number; revenue: number }>()
  const productRows = db
    .prepare(
      `SELECT product_id AS productId, COALESCE(SUM(qty),0) AS qty, COALESCE(SUM(sum_kopecks),0) AS revenue
         FROM sales_lines
        WHERE closed_at >= ? AND product_id IS NOT NULL ${storeSql}
        GROUP BY product_id`,
    )
    .all(...args) as { productId: number; qty: number; revenue: number }[]
  for (const r of productRows) byProduct.set(r.productId, { qty: Number(r.qty) || 0, revenue: Number(r.revenue) || 0 })

  const byName = new Map<string, { qty: number; revenue: number }>()
  const nameRows = db
    .prepare(
      `SELECT COALESCE(name_snapshot,'') AS name, COALESCE(SUM(qty),0) AS qty, COALESCE(SUM(sum_kopecks),0) AS revenue
         FROM sales_lines
        WHERE closed_at >= ? AND COALESCE(TRIM(name_snapshot),'') <> '' ${storeSql}
        GROUP BY 1`,
    )
    .all(...args) as { name: string; qty: number; revenue: number }[]
  for (const r of nameRows) {
    const key = r.name.trim().toLowerCase()
    if (!key) continue
    const cur = byName.get(key) ?? { qty: 0, revenue: 0 }
    cur.qty += Number(r.qty) || 0
    cur.revenue += Number(r.revenue) || 0
    byName.set(key, cur)
  }

  const cards = db.prepare(`SELECT id, name, product_id AS productId FROM tech_cards`).all() as {
    id: number
    name: string
    productId: number | null
  }[]
  const out = new Map<number, { qty: number; revenue: number }>()
  for (const card of cards) {
    const hit =
      (card.productId != null ? byProduct.get(card.productId) : undefined) ??
      byName.get(card.name.trim().toLowerCase())
    if (hit && hit.qty > 0) out.set(card.id, hit)
  }
  return out
}

/**
 * Контекст распределения: сумма постоянных за месяц, база (продажи/план) и цена одной единицы.
 * Считается один раз на запрос — карт может быть сотня, а база у них общая.
 */
export function overheadContext() {
  const enabled = settingValue('overhead_enabled', '1') !== '0'
  const rows = overheadRows().filter((r) => r.active)
  const perMonth = (r: OverheadRow) => (r.period === 'quarter' ? r.amountKop / 3 : r.period === 'year' ? r.amountKop / 12 : r.amountKop)
  const totalKop = rows.reduce((s, r) => s + perMonth(r), 0)
  const mode = (settingValue('overhead_allocation', 'units') === 'revenue' ? 'revenue' : 'units') as 'units' | 'revenue'
  const planned = Number(settingValue('planned_units_per_month', '0')) || 0
  const days = Number(settingValue('overhead_window_days', '30')) || 30

  const sales = db
    .prepare(
      `SELECT COALESCE(SUM(qty),0) AS units, COALESCE(SUM(sum_kopecks),0) AS revenue
         FROM sales_lines WHERE closed_at >= ?`,
    )
    .get(now() - days * 24 * 60 * 60 * 1000) as { units: number; revenue: number }

  // База считается всегда: даже с выключенным флагом полезно видеть, сколько вышло бы на порцию.
  // Флаг влияет только на «применяется сейчас» и на попадание в себестоимость карт.
  const base = overheadPerUnit({
    totalKop,
    mode: 'units',
    soldUnits: sales.units,
    revenueKop: sales.revenue,
    plannedUnits: planned,
  })

  // ── структура продаж по позициям: факт чеков важнее плана, план важнее «поровну» ──
  const cards = db
    .prepare(
      `SELECT id, name, retail_price_kop AS retailKop, markup_pct AS markupPct FROM tech_cards ORDER BY name COLLATE NOCASE`,
    )
    .all() as { id: number; name: string; retailKop: number | null; markupPct: number }[]
  const plan = planRows()
  const sold = salesByCard(days)
  const useSales = [...sold.values()].some((v) => v.qty > 0)

  const plannedUnitsById = unitsFromWeights(
    plan,
    planned,
    cards.map((c) => c.id),
  )
  const mix = cards.map((c) => {
    const fact = sold.get(c.id)
    const plannedUnits = plannedUnitsById.get(c.id) ?? 0
    const priceKop = c.retailKop ?? 0
    if (useSales) return { cardId: c.id, units: fact?.qty ?? 0, revenueKop: fact?.revenue ?? 0 }
    return { cardId: c.id, units: plannedUnits, revenueKop: plannedUnits * priceKop }
  })
  const mixUnits = mix.reduce((s, m) => s + m.units, 0)

  const allocation = allocateOverheads({
    articles: rows.map((r) => ({ kind: r.kind as 'other', amountKop: perMonth(r) })),
    mode,
    mix,
  })
  const byCard = new Map(allocation.rows.map((r) => [r.cardId, r]))
  // Ни факта, ни плана по позициям — старое «всё на общий объём», чтобы цифры не пропадали.
  const uniformKop = !useSales && mixUnits <= 0 ? base.perUnitKop : null

  return {
    enabled,
    rows,
    totalKop,
    totalRub: rub(totalKop),
    mode,
    plannedUnitsPerMonth: planned,
    windowDays: days,
    soldUnits: Number(sales.units) || 0,
    revenueKop: Number(sales.revenue) || 0,
    basis: base.basis,
    /** Подпись в UI: откуда база — из чеков, из плана по позициям или её нет. */
    basisLabel:
      allocation.basis !== 'none'
        ? useSales
          ? `по продажам за ${days} дн.: ${Math.round(allocation.totalUnits)} шт`
          : `по плану позиций: ${Math.round(allocation.totalUnits)} шт/мес`
        : base.basis === 'planned'
          ? `по плану: ${Math.round(planned)} шт/мес`
          : 'нужен объём продаж или план по позициям',
    /** Включён ли учёт в себестоимости (флаг владельца). */
    appliedKop: enabled ? base.perUnitKop : null,
    perUnitKop: base.perUnitKop,
    /** Распределение по позициям: у каждой карты своя доля расходов. */
    allocation,
    allocationByCard: byCard,
    /** Куда падать, когда плана по позициям нет. */
    uniformKop,
    mixSource: (useSales ? 'sales' : mixUnits > 0 ? 'plan' : 'none') as 'sales' | 'plan' | 'none',
    planRows: plan,
  }
}

/**
 * Постоянные расходы на одну единицу карты.
 *
 * Если есть структура продаж (чеки или план по позициям) — берём долю именно этой карты:
 * у капучино с 70 % продаж аренды в чашке больше, чем у редкого эспрессо.
 * Если структуры нет — прежний расчёт «на общий объём», чтобы цифры не пропадали.
 */
function overheadForCard(
  ctx: ReturnType<typeof overheadContext>,
  cardId: number,
  priceKop: number | null,
): number | null {
  if (!ctx.enabled || ctx.totalKop <= 0) return null
  const own = ctx.allocationByCard.get(cardId)
  if (own && own.units > 0) return own.perUnitKop
  if (ctx.uniformKop != null) return ctx.uniformKop
  // Позиции нет в структуре продаж (ещё не продаётся/не в плане) — оцениваем её так, как если бы
  // она встала в ту же структуру: по своей цене (режим «по выручке») или по среднему объёму.
  if (ctx.mode === 'revenue' && priceKop != null && priceKop > 0 && ctx.allocation.basis === 'revenue') {
    if (ctx.allocation.totalRevenueKop > 0) return (ctx.totalKop * priceKop) / ctx.allocation.totalRevenueKop
  }
  if (ctx.allocation.basis === 'units' && ctx.allocation.totalUnits > 0) {
    return ctx.totalKop / ctx.allocation.totalUnits
  }
  if (ctx.mode === 'revenue' && priceKop != null && priceKop > 0 && ctx.allocation.basis === 'none') {
    return overheadPerUnit({
      totalKop: ctx.totalKop,
      mode: 'revenue',
      soldUnits: ctx.soldUnits,
      revenueKop: ctx.revenueKop,
      priceKop,
      plannedUnits: ctx.plannedUnitsPerMonth,
    }).perUnitKop
  }
  return null
}

const OVERHEAD_KIND_LABEL: Record<string, string> = {
  electricity: 'Электричество',
  salary: 'Зарплата',
  rent: 'Аренда',
  tax: 'Налоги',
  other: 'Другое',
}

/**
 * План продаж по позициям: у каждой карты видно свой план, факт и сколько постоянных
 * расходов в ней «сидит» — с разбивкой по статьям.
 */
export function salesPlanState() {
  const ctx = overheadContext()
  const cards = db
    .prepare(
      `SELECT id, name, kind, retail_price_kop AS retailKop, markup_pct AS markupPct
         FROM tech_cards ORDER BY name COLLATE NOCASE`,
    )
    .all() as { id: number; name: string; kind: string; retailKop: number | null; markupPct: number }[]
  const sold = salesByCard(ctx.windowDays)
  const prices = unitCostMap()

  const plannedUnitsById = unitsFromWeights(
    ctx.planRows,
    ctx.plannedUnitsPerMonth,
    cards.map((c) => c.id),
  )
  const rows = cards.map((c) => {
    const alloc = ctx.allocationByCard.get(c.id)
    const weight = ctx.planRows.get(c.id) ?? 0
    const plannedUnits = plannedUnitsById.get(c.id) ?? 0
    const actualUnits = sold.get(c.id)?.qty ?? 0
    const priceKop = c.retailKop ?? retailFromMarkup(cardCostKop(c.id, prices), c.markupPct)
    return {
      cardId: c.id,
      name: c.name,
      kind: c.kind,
      retailRub: rub(priceKop),
      /** Вес популярности из ползунка (0 — не продаётся). */
      weight,
      plannedUnits,
      actualUnits,
      unitsUsed: alloc?.units ?? 0,
      sharePct: alloc?.sharePct ?? 0,
      planRevenueRub: rub(plannedUnits * (priceKop ?? 0)),
      overheadPerUnitRub: rub(alloc?.perUnitKop ?? null),
      breakdownRub: (alloc?.breakdown ?? []).map((b) => ({
        kind: b.kind,
        name: OVERHEAD_KIND_LABEL[b.kind] ?? b.kind,
        perUnitRub: rub(b.perUnitKop),
      })),
    }
  })

  return {
    mode: ctx.mode,
    enabled: ctx.enabled,
    windowDays: ctx.windowDays,
    /** Откуда взята структура продаж: чеки, план по позициям или ничего. */
    source: ctx.mixSource,
    basisLabel: ctx.basisLabel,
    totalRub: ctx.totalRub,
    totalUnits: ctx.allocation.totalUnits,
    totalRevenueRub: rub(ctx.allocation.totalRevenueKop),
    rows,
    totals: {
      plannedUnits: Math.round(rows.reduce((s, r) => s + r.plannedUnits, 0)),
      actualUnits: Math.round(rows.reduce((s, r) => s + r.actualUnits, 0)),
      unitsUsed: Math.round(rows.reduce((s, r) => s + r.unitsUsed, 0)),
    },
  }
}

/** Себестоимость единицы карты для расчёта цены по наценке (когда цена не задана). */
function cardCostKop(cardId: number, costs: Map<number, { costKop: number | null }>): number | null {
  const card = cardRow(cardId)
  const version = activeVersion(cardId)
  if (!card || !version) return null
  const totals = computeTotals(linesOf(version.id), costs as never, new Map(), new Set([cardId]))
  return costPerUnitKop(totals.costKop, card.outputQty)
}

/**
 * Себестоимость единицы по картам для отчётов (маржа в аналитике): один проход по unitCostMap,
 * без записи в БД. Ключи — id товара Эвотора и нормализованное имя карты.
 */

/* ───────── пропорциональная техкарта для другого объёма ───────── */

type SizeValue = { dimension: 'ml' | 'g'; amount: number }

function parseProductSize(value: unknown, unit: unknown, label: string | null | undefined): SizeValue | null {
  const n = Number(value)
  const u = String(unit ?? '').toLowerCase()
  if (Number.isFinite(n) && n > 0) {
    if (u === 'ml' || u === 'мл') return { dimension: 'ml', amount: n }
    if (u === 'l' || u === 'л') return { dimension: 'ml', amount: n * 1000 }
    if (u === 'g' || u === 'г') return { dimension: 'g', amount: n }
    if (u === 'kg' || u === 'кг') return { dimension: 'g', amount: n * 1000 }
  }
  const text = String(label ?? '')
  const m = text.match(/(\d+(?:[.,]\d+)?)\s*(мл|ml|л|l|г|g|кг|kg)/i)
  if (!m) return null
  const amount = Number(m[1].replace(',', '.'))
  if (!Number.isFinite(amount) || amount <= 0) return null
  const rawUnit = m[2].toLowerCase()
  if (rawUnit === 'мл' || rawUnit === 'ml') return { dimension: 'ml', amount }
  if (rawUnit === 'л' || rawUnit === 'l') return { dimension: 'ml', amount: amount * 1000 }
  if (rawUnit === 'г' || rawUnit === 'g') return { dimension: 'g', amount }
  if (rawUnit === 'кг' || rawUnit === 'kg') return { dimension: 'g', amount: amount * 1000 }
  return null
}

export type ProportionalCreateResult = {
  cardId: number
  scaledFrom?: { cardId: number; cardName: string; sourceSize: number; targetSize: number; factor: number }
}

/** Создаёт черновик техкарты для товара. Если у соседнего размера той же карточки есть техкарта, копирует состав пропорционально объёму. */
export function createTechCardForProduct(input: { targetProductId: number; name?: string }): ProportionalCreateResult {
  const target = db
    .prepare(`SELECT id, name, size_value AS sizeValue, size_unit AS sizeUnit, variant_label AS variantLabel, group_id AS groupId FROM products WHERE id=?`)
    .get(input.targetProductId) as { id: number; name: string; sizeValue: number | null; sizeUnit: string | null; variantLabel: string | null; groupId: number | null } | undefined
  if (!target) throw bad('Товар не найден', 404)

  const targetSize = parseProductSize(target.sizeValue, target.sizeUnit, target.variantLabel || target.name)
  let chosen: {
    cardId: number; cardName: string; sourceSize: SizeValue; factor: number
    kind: string; outputQty: number; outputUnit: string; portionMode: string; categoryId: number | null
    methodText: string | null; writeOffMode: string; retailPriceKop: number | null; markupPct: number; retailMode: string
  } | null = null

  if (target.groupId != null && targetSize) {
    const candidates = db.prepare(
      `SELECT p.id AS productId, p.name AS productName, p.size_value AS sizeValue, p.size_unit AS sizeUnit, p.variant_label AS variantLabel,
              tc.id AS cardId, tc.name AS cardName, tc.kind, tc.output_qty AS outputQty, tc.output_unit AS outputUnit,
              tc.portion_mode AS portionMode, tc.category_id AS categoryId, tc.method_text AS methodText,
              tc.write_off_mode AS writeOffMode, tc.retail_price_kop AS retailPriceKop, tc.markup_pct AS markupPct, tc.retail_mode AS retailMode
         FROM products p JOIN tech_cards tc ON tc.product_id=p.id
        WHERE p.group_id=? AND p.id<>? AND tc.status<>'archived'
        ORDER BY CASE WHEN tc.status='active' THEN 0 ELSE 1 END, tc.updated_at DESC, tc.id DESC`,
    ).all(target.groupId, target.id) as Array<Record<string, unknown>>
    for (const c of candidates) {
      const sourceSize = parseProductSize(c.sizeValue, c.sizeUnit, (c.variantLabel as string | null) || (c.productName as string | null) || '')
      if (!sourceSize || sourceSize.dimension !== targetSize.dimension || sourceSize.amount <= 0) continue
      const factor = targetSize.amount / sourceSize.amount
      if (!Number.isFinite(factor) || factor <= 0) continue
      chosen = {
        cardId: Number(c.cardId), cardName: String(c.cardName), sourceSize, factor,
        kind: String(c.kind || 'dish'), outputQty: Number(c.outputQty) || 1, outputUnit: String(c.outputUnit || 'pcs'),
        portionMode: String(c.portionMode || 'proportional'), categoryId: c.categoryId == null ? null : Number(c.categoryId),
        methodText: c.methodText == null ? null : String(c.methodText), writeOffMode: String(c.writeOffMode || 'ingredients'),
        retailPriceKop: c.retailPriceKop == null ? null : Number(c.retailPriceKop), markupPct: Number(c.markupPct ?? 300),
        retailMode: String(c.retailMode || 'catalog'),
      }
      break
    }
  }

  const t = Date.now()
  const name = (input.name || target.name).trim().slice(0, 160) || target.name
  const result = db.transaction(() => {
    const info = db.prepare(
      `INSERT INTO tech_cards(name, kind, output_qty, output_unit, portion_mode, product_id, category_id, method_text,
                              status, write_off_mode, retail_price_kop, markup_pct, retail_mode, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?, 'draft',?,?,?,?,?,?)`,
    ).run(
      name, chosen?.kind ?? 'dish', chosen?.outputQty ?? 1, chosen?.outputUnit ?? 'pcs', chosen?.portionMode ?? 'proportional',
      target.id, chosen?.categoryId ?? null, chosen?.methodText ?? null, chosen?.writeOffMode ?? 'ingredients',
      chosen?.retailPriceKop ?? null, chosen?.markupPct ?? 300, chosen?.retailMode ?? 'catalog', t, t,
    )
    const cardId = Number(info.lastInsertRowid)
    let methodText = chosen?.methodText ?? null
    let sourceLines: LineRow[] = []
    if (chosen) {
      const version = db.prepare(
        `SELECT id, method_text AS methodText FROM tech_card_versions WHERE card_id=? ORDER BY CASE WHEN valid_from<=? THEN 0 ELSE 1 END, valid_from DESC, id DESC LIMIT 1`,
      ).get(chosen.cardId, t) as { id: number; methodText: string | null } | undefined
      if (version) {
        methodText = version.methodText ?? methodText
        sourceLines = linesOf(version.id)
      }
    }
    const ver = db.prepare(
      `INSERT INTO tech_card_versions(card_id, valid_from, note, method_text, created_at) VALUES(?,?,?,?,?)`,
    ).run(
      cardId, t,
      chosen ? `Пропорционально от «${chosen.cardName}» (${chosen.sourceSize.amount} → ${targetSize!.amount})` : 'создание из карточки товара',
      methodText, t,
    )
    const versionId = Number(ver.lastInsertRowid)
    if (chosen && sourceLines.length) {
      const ins = db.prepare(
        `INSERT INTO tech_card_lines(version_id, sort_order, stock_item_id, child_card_id, qty_brutto,
                                     loss_cold_pct, loss_hot_pct, qty_netto, qty_yield, line_role, price_mode, manual_unit_cost_kop)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      sourceLines.forEach((l, i) => {
        ins.run(
          versionId, i, l.stockItemId, l.childCardId, l.qtyBrutto * chosen!.factor,
          l.lossColdPct, l.lossHotPct,
          l.qtyNetto == null ? null : l.qtyNetto * chosen!.factor,
          l.qtyYield == null ? null : l.qtyYield * chosen!.factor,
          l.lineRole, l.priceMode, l.manualUnitCostKop,
        )
      })
    }
    return {
      cardId,
      scaledFrom: chosen
        ? { cardId: chosen.cardId, cardName: chosen.cardName, sourceSize: chosen.sourceSize.amount, targetSize: targetSize!.amount, factor: chosen.factor }
        : undefined,
    }
  })()
  return result
}

export function productTechCardCostKop(
  productId: number,
  at = now(),
  storeUuid = '',
): { unitCostKop: number | null; cardId: number; versionId: number; incomplete: boolean } | null {
  const cards = db
    .prepare(`SELECT id FROM tech_cards WHERE product_id=? AND status='active' ORDER BY id`)
    .all(productId) as { id: number }[]
  if (!cards.length) return null
  const costs = unitCostMap(at, 90, storeUuid)
  let incomplete: { unitCostKop: null; cardId: number; versionId: number; incomplete: true } | null = null
  for (const row of cards) {
    const card = cardRow(row.id)
    const version = activeVersion(row.id, at)
    if (!card || !version) continue
    const versionLines = linesOf(version.id)
    const totals = computeTotals(versionLines, costs, new Map(), new Set([row.id]), at)
    const unit = costPerUnitKop(totals.costKop, card.outputQty)
    const hasZeroOrMissing = versionLines.some((l) => {
      if (l.childCardId) return totalCostOf(l.childCardId, costs, new Map(), new Set([row.id]), at) == null
      if (l.lineRole === 'optional') return false
      const manual = l.priceMode === 'manual' && l.manualUnitCostKop != null
      const c = manual ? l.manualUnitCostKop : l.stockItemId ? costs.get(l.stockItemId)?.costKop ?? null : null
      return c == null || c <= 0
    })
    if (unit == null || unit < 0 || hasZeroOrMissing || totals.missing) {
      if (!incomplete) incomplete = { unitCostKop: null, cardId: row.id, versionId: version.id, incomplete: true }
      continue
    }
    return { unitCostKop: Math.round(unit), cardId: row.id, versionId: version.id, incomplete: false }
  }
  return incomplete
}

export function cardUnitCosts(): { byProduct: Map<number, number>; byName: Map<string, number> } {
  const costs = unitCostMap()
  const cards = db.prepare(`SELECT id, name, product_id AS productId FROM tech_cards`).all() as {
    id: number
    name: string
    productId: number | null
  }[]
  const byProduct = new Map<number, number>()
  const byName = new Map<string, number>()
  for (const card of cards) {
    const cost = cardCostKop(card.id, costs)
    if (cost == null) continue
    if (card.productId != null) byProduct.set(card.productId, cost)
    const key = card.name.trim().toLowerCase()
    if (key) byName.set(key, cost)
  }
  return { byProduct, byName }
}

/** Состояние раздела «Расходы» — один формат для чтения и для мутаций, чтобы UI не «терял» цифры. */
export function overheadsState() {
  const ctx = overheadContext()
  return {
    rows: ctx.rows.map((r) => ({ ...r, amountRub: rub(r.amountKop) })),
    totalRub: ctx.totalRub,
    allocation: ctx.mode,
    plannedUnitsPerMonth: ctx.plannedUnitsPerMonth,
    windowDays: ctx.windowDays,
    soldUnits: ctx.soldUnits,
    revenueRub: rub(ctx.revenueKop),
    basisLabel: ctx.basisLabel,
    enabled: ctx.enabled,
    perUnitRub: rub(ctx.perUnitKop),
    appliedPerUnitRub: rub(ctx.appliedKop),
  }
}

adminCostTechCards
  .get('/cost/sales-plan', (c) => c.json(salesPlanState()))
  .put(
    '/cost/sales-plan',
    zValidator(
      'json',
      z.object({
        rows: z.array(
          z.object({
            cardId: z.number().int().positive(),
            /** Вес популярности (ползунок). `unitsPerMonth` — старый формат, трактуем как вес. */
            weight: z.number().nonnegative().optional(),
            unitsPerMonth: z.number().nonnegative().optional(),
          }),
        ),
      }),
    ),
    (c) => {
      requireWrite(c)
      const p = c.req.valid('json')
      const t = now()
      const up = db.prepare(
        `INSERT INTO cost_sales_plan(card_id, weight, units_per_month, updated_at) VALUES(?,?,?,?)
         ON CONFLICT(card_id) DO UPDATE SET weight=excluded.weight, updated_at=excluded.updated_at`,
      )
      db.transaction(() => {
        for (const r of p.rows) {
          const weight = r.weight ?? r.unitsPerMonth ?? 0
          up.run(r.cardId, weight, 0, t)
        }
      })()
      // Общий план не переписываем: штуки теперь считаются из весов и общего плана.
      return c.json(salesPlanState())
    },
  )

  .get('/cost/overheads', (c) => c.json(overheadsState()))
  .post(
    '/cost/overheads',
    zValidator(
      'json',
      z.object({
        name: z.string().trim().min(1).max(80),
        kind: z.enum(['electricity', 'salary', 'rent', 'tax', 'other']).optional(),
        amountRub: z.number().nonnegative().optional(),
        period: z.enum(['month', 'quarter', 'year']).optional(),
      }),
    ),
    (c) => {
      requireWrite(c)
      const p = c.req.valid('json')
      const t = now()
      const max = (db.prepare(`SELECT COALESCE(MAX(sort_order),0) AS m FROM cost_overheads`).get() as { m: number }).m
      const info = db
        .prepare(
          `INSERT INTO cost_overheads(name, kind, amount_kop, period, active, sort_order, created_at, updated_at)
           VALUES(?,?,?,?,1,?,?,?)`,
        )
        .run(p.name, p.kind ?? 'other', kop(p.amountRub) ?? 0, p.period ?? 'month', max + 10, t, t)
      return c.json({ ok: true, id: Number(info.lastInsertRowid), overheads: overheadsState() })
    },
  )
  .put(
    '/cost/overheads/:id',
    zValidator(
      'json',
      z.object({
        name: z.string().trim().min(1).max(80).optional(),
        kind: z.enum(['electricity', 'salary', 'rent', 'tax', 'other']).optional(),
        amountRub: z.number().nonnegative().nullable().optional(),
        period: z.enum(['month', 'quarter', 'year']).optional(),
        active: z.boolean().optional(),
      }),
    ),
    (c) => {
      requireWrite(c)
      const id = Number(c.req.param('id'))
      const cur = db.prepare(`SELECT * FROM cost_overheads WHERE id=?`).get(id) as
        | { name: string; kind: string; amount_kop: number; period: string; active: number }
        | undefined
      if (!cur) throw bad('Статья расходов не найдена', 404)
      const p = c.req.valid('json')
      db.prepare(
        `UPDATE cost_overheads SET name=?, kind=?, amount_kop=?, period=?, active=?, updated_at=? WHERE id=?`,
      ).run(
        p.name ?? cur.name,
        p.kind ?? cur.kind,
        p.amountRub !== undefined ? kop(p.amountRub) ?? 0 : cur.amount_kop,
        p.period ?? cur.period,
        p.active !== undefined ? (p.active ? 1 : 0) : cur.active,
        now(),
        id,
      )
      return c.json({ ok: true, overheads: overheadsState() })
    },
  )
  .delete('/cost/overheads/:id', (c) => {
    requireWrite(c)
    const id = Number(c.req.param('id'))
    const r = db.prepare(`DELETE FROM cost_overheads WHERE id=?`).run(id)
    if (!r.changes) throw bad('Статья расходов не найдена', 404)
    return c.json({ ok: true, overheads: overheadsState() })
  })
  .put(
    '/cost/settings',
    zValidator(
      'json',
      z.object({
        allocation: z.enum(['units', 'revenue']).optional(),
        plannedUnitsPerMonth: z.number().nonnegative().optional(),
        enabled: z.boolean().optional(),
      }),
    ),
    (c) => {
      requireWrite(c)
      const p = c.req.valid('json')
      if (p.allocation) setSettingValue('overhead_allocation', p.allocation)
      if (p.plannedUnitsPerMonth !== undefined) setSettingValue('planned_units_per_month', String(p.plannedUnitsPerMonth))
      if (p.enabled !== undefined) setSettingValue('overhead_enabled', p.enabled ? '1' : '0')
      return c.json({ ok: true, overheads: overheadsState() })
    },
  )

  /**
   * F12: меню-инжиниринг — продажи × маржа.
   *
   * Продажи берём из `sales_lines` (чеки Эвотора): сначала привязка по `product_id`,
   * если у карты нет товара кассы — по имени (`name_snapshot`). Окно задаётся `days`.
   * Себестоимость — та же, что в картах: полная, если владелец включил постоянные расходы.
   */
  .get('/cost/menu-engineering', (c) => {
    const days = Math.min(365, Math.max(1, Number(c.req.query('days')) || 30))
    const store = (c.req.query('storeUuid') || '').trim() || null
    const since = now() - days * DAY_MS
    const storeSql = store ? 'AND store_uuid = ?' : ''
    const args = store ? [since, store] : [since]

    const byProduct = new Map<number, { qty: number; revenue: number }>()
    const productRows = db
      .prepare(
        `SELECT product_id AS productId, COALESCE(SUM(qty),0) AS qty, COALESCE(SUM(sum_kopecks),0) AS revenue
           FROM sales_lines
          WHERE closed_at >= ? AND product_id IS NOT NULL ${storeSql}
          GROUP BY product_id`,
      )
      .all(...args) as { productId: number; qty: number; revenue: number }[]
    for (const r of productRows) byProduct.set(r.productId, { qty: Number(r.qty) || 0, revenue: Number(r.revenue) || 0 })

    // Fallback по имени: у старых чеков `product_id` может быть пустым.
    // ВАЖНО: `LOWER()` в SQLite не трогает кириллицу, поэтому нормализуем имена в JS —
    // иначе «Латте» из чека никогда не совпадёт с «латте» из карты.
    const byName = new Map<string, { qty: number; revenue: number }>()
    const nameRows = db
      .prepare(
        `SELECT COALESCE(name_snapshot,'') AS name, COALESCE(SUM(qty),0) AS qty, COALESCE(SUM(sum_kopecks),0) AS revenue
           FROM sales_lines
          WHERE closed_at >= ? AND COALESCE(TRIM(name_snapshot),'') <> '' ${storeSql}
          GROUP BY 1`,
      )
      .all(...args) as { name: string; qty: number; revenue: number }[]
    for (const r of nameRows) {
      const key = r.name.trim().toLowerCase()
      if (!key) continue
      const cur = byName.get(key) ?? { qty: 0, revenue: 0 }
      cur.qty += Number(r.qty) || 0
      cur.revenue += Number(r.revenue) || 0
      byName.set(key, cur)
    }

    const overhead = overheadContext()
    const cards = db
      .prepare(`SELECT id FROM tech_cards ORDER BY name COLLATE NOCASE`)
      .all() as { id: number }[]

    const input = cards
      .map((row) => serializeCard(row.id))
      .filter((card): card is NonNullable<typeof card> => card != null)
      .map((card) => {
        const nameKey = card.name.trim().toLowerCase()
        const sales = (card.productId != null ? byProduct.get(card.productId) : undefined) ?? byName.get(nameKey)
        const costRub = overhead.enabled ? card.fullCostPerUnitRub : card.costPerUnitRub
        const priceRub = card.retailRub ?? card.retailCalcRub
        return {
          cardId: card.id,
          name: card.name,
          kind: card.kind,
          qtySold: sales?.qty ?? 0,
          revenueKop: sales?.revenue ?? 0,
          costPerUnitKop: costRub == null ? null : Math.round(costRub * 100),
          priceKop: priceRub == null ? null : Math.round(priceRub * 100),
        }
      })

    const result = menuEngineering(input)
    return c.json({
      window: { days, since },
      storeUuid: store,
      overheadEnabled: overhead.enabled,
      costBasis: overhead.enabled ? 'full' : 'raw',
      thresholds: {
        popularityQty: result.thresholds.popularityQty,
        marginPerUnitRub: rub(result.thresholds.marginPerUnitKop),
        popularityFactor: result.thresholds.popularityFactor,
      },
      totals: {
        cards: result.totals.cards,
        counted: result.totals.counted,
        qtySold: result.totals.qtySold,
        revenueRub: rub(result.totals.revenueKop),
        costRub: rub(result.totals.costKop),
        profitRub: rub(result.totals.profitKop),
        marginPct: result.totals.marginPct,
        noSales: result.totals.noSales,
        noCost: result.totals.noCost,
      },
      rows: result.rows.map((r) => ({
        cardId: r.cardId,
        name: r.name,
        kind: r.kind,
        qtySold: r.qtySold,
        revenueRub: rub(r.revenueKop),
        avgPriceRub: rub(r.avgPriceKop),
        costPerUnitRub: rub(r.costPerUnitKop),
        profitRub: rub(r.profitKop),
        marginPerUnitRub: rub(r.marginPerUnitKop),
        marginPct: r.marginPct,
        shareRevenuePct: r.shareRevenuePct,
        shareProfitPct: r.shareProfitPct,
        abcRevenue: r.abcRevenue,
        abcProfit: r.abcProfit,
        category: r.category,
        advice: r.advice,
        reason: r.reason,
      })),
      note:
        result.totals.counted === 0
          ? 'За период нет чеков по позициям меню — анализ появится после первых продаж.'
          : 'Категории: порог популярности — 70 % от среднего объёма продаж; маржа — прибыль на порцию.',
    })
  })
adminCostTechCards
  .put(
    '/cost/products/:productId/manual-cost',
    zValidator(
      'json',
      z.object({
        costRub: z.number().finite().nonnegative().max(1_000_000_000),
        storeUuid: z.string().max(80).optional(),
        reason: z.string().max(300).nullable().optional(),
      }),
    ),
    (c) => {
      requireWrite(c)
      const productId = Number(c.req.param('productId'))
      if (!Number.isInteger(productId) || productId <= 0) throw bad('invalid productId', 400)
      const p = c.req.valid('json')
      try {
        const res = saveProductManualCost(db, {
          productId,
          costKop: Math.round(p.costRub * 100),
          storeUuid: p.storeUuid ?? '',
          reason: p.reason ?? null,
          by: roleOf(c),
        })
        return c.json({ ok: true, ...res })
      } catch (e) {
        throw bad(e instanceof Error ? e.message : 'manual_cost_error', 400)
      }
    },
  )
  .delete('/cost/products/:productId/manual-cost', (c) => {
    requireWrite(c)
    const productId = Number(c.req.param('productId'))
    if (!Number.isInteger(productId) || productId <= 0) throw bad('invalid productId', 400)
    const removed = deleteProductManualCost(db, { productId, storeUuid: c.req.query('storeUuid') ?? '', by: roleOf(c) })
    return c.json({ ok: true, removed })
  })
  .get('/cost/products/:productId/cost-settings', (c) => {
    const productId = Number(c.req.param('productId'))
    if (!Number.isInteger(productId) || productId <= 0) throw bad('invalid productId', 400)
    const storeUuid = c.req.query('storeUuid') ?? ''
    try {
      return c.json({ ok: true, ...getProductCostSettings(db, { productId, storeUuid, at: Date.now() }) })
    } catch (e) {
      throw bad(e instanceof Error ? e.message : 'cost_settings_error', 400)
    }
  })
  .put(
    '/cost/products/:productId/cost-settings',
    zValidator(
      'json',
      z.object({
        costMode: z.enum(['auto', 'tech_card', 'purchase']),
        stockItemId: z.number().int().positive().nullable().optional(),
        normQty: z.number().finite().positive().max(1_000_000).nullable().optional(),
        storeUuid: z.string().max(80).optional(),
      }),
    ),
    (c) => {
      requireWrite(c)
      const productId = Number(c.req.param('productId'))
      if (!Number.isInteger(productId) || productId <= 0) throw bad('invalid productId', 400)
      const p = c.req.valid('json')
      try {
        const settings = saveProductCostSettings(db, {
          productId,
          costMode: p.costMode,
          stockItemId: p.stockItemId ?? null,
          normQty: p.normQty ?? null,
          storeUuid: p.storeUuid ?? '',
          by: roleOf(c),
        })
        if (settings.resolved.unitCostKop != null) {
          db.prepare(`UPDATE products SET cost_price_kopecks=?, updated_at=? WHERE id=?`).run(
            Math.round(settings.resolved.unitCostKop),
            Date.now(),
            productId,
          )
        }
        return c.json({ ok: true, ...settings })
      } catch (e) {
        throw bad(e instanceof Error ? e.message : 'cost_settings_error', 400)
      }
    },
  )

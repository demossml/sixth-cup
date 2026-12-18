import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { featureFlagEnabled } from '../../lib/featureFlags'
import { resolveProductUnitCost } from './productCost'
import { createPriceBatch, getPriceBatch, listPriceHistory, recordPriceChanges, rollbackPriceBatch } from './priceHistory'
import { unitCostMap } from './costTechCards'
import { enqueueProductSync } from './enqueue'

const now = () => Date.now()
const requireFlag = (key: Parameters<typeof featureFlagEnabled>[1]) => { if (!featureFlagEnabled(db, key)) throw bad(`feature disabled: ${key}`, 403) }
const strip = <T extends Record<string, unknown>>(r: T) => { const o: Record<string, unknown> = {}; for (const [k, v] of Object.entries(r)) o[k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = v; return o }

function parseCatalogCsv(text: string) {
  const rows: { line: number; name: string; price: number; volume: string; productId: number | null; matchedName: string | null; status: string }[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim(); if (!raw) continue
    const parts = raw.split(/[;\t,]/).map((x) => x.trim())
    if (i === 0 && /назван|name|товар|цена|price/i.test(raw)) continue
    const name = parts[0] ?? '', rawPrice = parts[1] ?? '', volume = parts[2] ?? ''
    const price = Number(rawPrice.replace(',', '.').replace(/[^\d.-]/g, ''))
    let productId: number | null = null; let matchedName: string | null = null; let status = 'ok'; let error: string | null = null
    if (!name) error = 'нет названия'
    else if (!Number.isFinite(price) || price < 0) error = 'некорректная цена'
    if (!error) {
      const byId = /^\d+$/.test(name) ? db.prepare(`SELECT id, name, variant_label AS variantLabel FROM products WHERE id=?`).get(Number(name)) as { id: number; name: string; variantLabel: string | null } | undefined : undefined
      const candidates = byId ? [byId] : db.prepare(`SELECT id, name, variant_label AS variantLabel FROM products WHERE name=? COLLATE NOCASE`).all(name) as { id: number; name: string; variantLabel: string | null }[]
      const filtered = volume ? candidates.filter((p) => String(p.variantLabel ?? '').toLowerCase().includes(volume.toLowerCase())) : candidates
      if (filtered.length === 1) { productId = filtered[0]!.id; matchedName = filtered[0]!.name }
      else if (filtered.length > 1) { status = 'needs_review'; error = 'несколько товаров' }
      else { status = 'needs_review'; error = 'товар не найден' }
    } else status = 'error'
    rows.push({ line: i + 1, name, price: Number.isFinite(price) ? Math.max(0, Math.round(price)) : 0, volume, productId, matchedName, status: error ? status : 'ok' })
  }
  return rows
}

export const adminStage3Routes = new Hono()
  .get('/products/:id/price-history', zValidator('query', z.object({ limit: z.coerce.number().int().min(1).max(500).optional() })), (c) => {
    requireFlag('FEATURE_PRICE_HISTORY_UI')
    const id = Number(c.req.param('id'))
    return c.json({ ok: true, rows: listPriceHistory(db, id, c.req.valid('query').limit ?? 100) })
  })
  .get('/products/price-batches/:batchId', (c) => {
    const b = getPriceBatch(db, Number(c.req.param('batchId')))
    if (!b) throw bad('Batch не найден', 404)
    return c.json({ ok: true, ...b })
  })
  .post('/products/price-batches/:batchId/rollback', async (c) => {
    requireFlag('FEATURE_PRICE_ROLLBACK')
    const role = c.get('adminRole' as never) as string | undefined
    if (role !== 'owner' && role !== 'manager') throw bad('Недостаточно прав', 403)
    const body = await c.req.json().catch(() => ({})) as { reason?: string } | null
    try {
      const res = rollbackPriceBatch(db, Number(c.req.param('batchId')), role, body?.reason)
      if (!res) throw bad('Batch не найден', 404)
      return c.json({ ok: true, ...res })
    } catch (e) {
      if (e instanceof Error && /rolled_back|Откат|уже откатан/.test(e.message)) throw bad(e.message, 400)
      throw e
    }
  })
  .post('/products/price-import/preview', zValidator('json', z.object({ text: z.string().min(1).max(200_000) })), (c) => {
    requireFlag('FEATURE_PRICE_IMPORT_CATALOG')
    return c.json({ ok: true, rows: parseCatalogCsv(c.req.valid('json').text) })
  })
  .post('/products/price-import/apply', zValidator('json', z.object({
    reason: z.string().max(300).nullable().optional(),
    items: z.array(z.object({ productId: z.number().int().positive(), newPrice: z.number().int().min(0) })).min(1).max(2000),
  })), async (c) => {
    requireFlag('FEATURE_PRICE_IMPORT_CATALOG')
    const role = c.get('adminRole' as never) as string | undefined ?? 'admin'
    const p = c.req.valid('json'); const t = now(); const changes: { productId: number; oldPrice: number | null; newPrice: number }[] = []
    for (const it of p.items) {
      const cur = db.prepare(`SELECT id, price FROM products WHERE id=?`).get(it.productId) as { id: number; price: number } | undefined
      if (!cur) throw bad(`Товар ${it.productId} не найден`, 404)
      if (cur.price !== it.newPrice) changes.push({ productId: it.productId, oldPrice: cur.price, newPrice: it.newPrice })
    }
    if (!changes.length) return c.json({ ok: true, batchId: null, changed: 0 })
    const res = db.transaction(() => {
      const batchId = createPriceBatch(db, { source: 'import', actor: role, reason: p.reason ?? 'Импорт прайса в каталог' })
      const upd = db.prepare(`UPDATE products SET price=?, updated_at=?, catalog_source='SIXTH_CUP' WHERE id=?`)
      for (const ch of changes) upd.run(ch.newPrice, t, ch.productId)
      recordPriceChanges(db, batchId, changes)
      enqueueProductSync(changes.map((c) => c.productId))
      return getPriceBatch(db, batchId)
    })()
    return c.json({ ok: true, ...res, changed: changes.length })
  })
  .get('/pricing/health', (c) => {
    requireFlag('FEATURE_PRICING_HEALTH')
    const zeroPrice = db.prepare(`SELECT id, name, price FROM products WHERE available=1 AND COALESCE(price,0)<=0 LIMIT 200`).all() as Record<string, unknown>[]
    let missingCost = 0
    const prods = db.prepare(`SELECT id FROM products WHERE available=1 LIMIT 5000`).all() as { id: number }[]
    for (const p of prods) { try { if (resolveProductUnitCost(db, { productId: p.id, storeUuid: '', at: now() }).unitCostKop == null) missingCost++ } catch { /* */ } }
    const dualCards = db.prepare(`SELECT product_id AS productId, COUNT(*) AS n FROM tech_cards WHERE status='active' AND product_id IS NOT NULL GROUP BY product_id HAVING n>1`).all() as Record<string, unknown>[]
    const legacyNorms = db.prepare(`SELECT COUNT(*) AS n FROM product_stock_norms WHERE source IS NULL OR source='legacy_unknown'`).get() as { n: number }
    return c.json({ ok: true, zeroPrice: zeroPrice.map(strip), missingCost, dualCards, legacyNorms: Number(legacyNorms.n ?? 0), checkedProducts: prods.length })
  })
  .get('/products/:id/passport', (c) => {
    requireFlag('FEATURE_PRODUCT_PASSPORT')
    const id = Number(c.req.param('id')); const storeUuid = c.req.query('storeUuid') ?? ''; const t = now()
    const p = db.prepare(`SELECT p.id, p.name, p.price, p.available, p.group_id AS groupId, p.variant_label AS variantLabel, p.size_value AS sizeValue, p.size_unit AS sizeUnit, p.stock_item_id AS stockItemId, g.name AS groupName FROM products p LEFT JOIN product_groups g ON g.id=p.group_id WHERE p.id=?`).get(id) as Record<string, unknown> | undefined
    if (!p) throw bad('Товар не найден', 404)
    const cards = db.prepare(`SELECT id, name, status FROM tech_cards WHERE product_id=? AND status<>'archived' ORDER BY id`).all(id) as { id: number; name: string; status: string }[]
    const mode = db.prepare(`SELECT mode, source, card_id AS cardId FROM product_recipe_modes WHERE product_id=?`).get(id) as { mode: string; source: string; cardId: number | null } | undefined
    const norms = db.prepare(`SELECT n.stock_item_id AS stockItemId, n.qty, n.source, si.name AS itemName, si.unit FROM product_stock_norms n JOIN stock_items si ON si.id=n.stock_item_id WHERE n.product_id=?`).all(id) as Record<string, unknown>[]
    let cost: { unitCostKop: number | null; source: string; details?: unknown } = { unitCostKop: null, source: 'missing' }
    try { cost = resolveProductUnitCost(db, { productId: id, storeUuid, at: t }) } catch { /* */ }
    const sales = db.prepare(`SELECT COALESCE(SUM(s.qty),0) AS qty, COALESCE(SUM(COALESCE(s.sum_kopecks,0)),0) AS revenueKop FROM sales_lines s WHERE s.product_id=? AND s.closed_at>=?`).get(id, t - 30 * 86_400_000) as { qty: number; revenueKop: number }
    const stop = db.prepare(`SELECT id, reason, active_to AS activeTo FROM product_stop_list WHERE product_id=? AND cancelled_at IS NULL AND active_from<=? AND (active_to IS NULL OR active_to>?) ORDER BY id DESC LIMIT 1`).get(id, t, t)
    const links = db.prepare(`SELECT store_uuid AS storeUuid, evotor_uuid AS evotorUuid, COALESCE(enabled,1) AS enabled FROM product_store_links WHERE product_id=?`).all(id)
    const supplierPrice = p.stockItemId != null ? db.prepare(`SELECT i.price_kop AS priceKop, h.created_at AS createdAt, s.name AS supplierName FROM supplier_price_items i JOIN supplier_price_lists h ON h.id=i.price_list_id LEFT JOIN suppliers s ON s.id=h.supplier_id WHERE i.stock_item_id=? ORDER BY i.id DESC LIMIT 1`).get(p.stockItemId) : null
    const warnings: string[] = []
    if (!cards.some((x) => x.status === 'active') && mode?.mode !== 'direct' && mode?.mode !== 'none') warnings.push('no_techcard')
    if (cost.unitCostKop == null) warnings.push('no_cost')
    if (!Number(p.price)) warnings.push('zero_price')
    if (cards.filter((x) => x.status === 'active').length > 1) warnings.push('dual_active_techcards')
    if (norms.some((n) => n.source === 'legacy_unknown' || n.source == null)) warnings.push('legacy_norms')
    return c.json({ ok: true, product: strip(p), source: { mode: mode?.mode ?? 'unset', modeSource: mode?.source ?? null, norms: norms.map(strip), activeTechCards: cards.filter((x) => x.status === 'active'), techCards: cards }, cost, price: { priceRub: Number(p.price), marginKop: cost.unitCostKop == null ? null : Number(p.price) * 100 - cost.unitCostKop }, sales30d: sales, stopList: stop ? strip(stop as Record<string, unknown>) : null, links, supplierPrice, warnings })
  })
  // Techcard versions diff / rollback / export
  .get('/cost/tech-cards/:id/versions/:a/diff/:b', (c) => {
    requireFlag('FEATURE_TECHCARD_VERSION_DIFF')
    const id = Number(c.req.param('id')); const a = Number(c.req.param('a')); const b = Number(c.req.param('b'))
    const lines = (vid: number) => db.prepare(`SELECT l.stock_item_id AS stockItemId, l.child_card_id AS childCardId, COALESCE(si.name, tc.name, '#' || COALESCE(l.stock_item_id,l.child_card_id)) AS name, si.unit, l.qty_brutto AS qtyBrutto, l.loss_cold_pct AS lossColdPct, l.loss_hot_pct AS lossHotPct, l.line_role AS lineRole, l.price_mode AS priceMode, l.manual_unit_cost_kop AS manualUnitCostKop FROM tech_card_lines l LEFT JOIN stock_items si ON si.id=l.stock_item_id LEFT JOIN tech_cards tc ON tc.id=l.child_card_id WHERE l.version_id=? ORDER BY l.sort_order, l.id`).all(vid) as Record<string, unknown>[]
    const keyOf = (r: Record<string, unknown>) => `${r.stockItemId ?? ''}|${r.childCardId ?? ''}|${r.lineRole ?? 'base'}`
    const lv = db.prepare(`SELECT id FROM tech_card_versions WHERE id=? AND card_id=?`).get(a, id); const rv = db.prepare(`SELECT id FROM tech_card_versions WHERE id=? AND card_id=?`).get(b, id)
    if (!lv || !rv) throw bad('Версия не найдена', 404)
    const ma = new Map(lines(a).map((r) => [keyOf(r), r])); const mb = new Map(lines(b).map((r) => [keyOf(r), r]))
    const changes: Record<string, unknown>[] = []
    for (const [k, row] of ma) { const nr = mb.get(k); if (!nr) changes.push({ kind: 'removed', name: row.name, before: row, after: null }); else if (JSON.stringify(row) !== JSON.stringify(nr)) changes.push({ kind: 'changed', name: nr.name ?? row.name, before: row, after: nr }) }
    for (const [k, row] of mb) if (!ma.has(k)) changes.push({ kind: 'added', name: row.name, before: null, after: row })
    const costs = unitCostMap(now()); const sumCost = (rows: Record<string, unknown>[]) => rows.reduce((s, r) => s + Number(r.qtyBrutto ?? 0) * (r.priceMode === 'manual' && r.manualUnitCostKop != null ? Number(r.manualUnitCostKop) : (r.stockItemId != null ? Number(costs.get(Number(r.stockItemId))?.costKop ?? 0) : 0)), 0)
    const ca = sumCost([...ma.values()]), cb = sumCost([...mb.values()])
    return c.json({ ok: true, cardId: id, fromVersionId: a, toVersionId: b, changes, costKop: { from: Math.round(ca), to: Math.round(cb), delta: Math.round(cb - ca) } })
  })
  .post('/cost/tech-cards/:id/versions/:versionId/rollback', (c) => {
    requireFlag('FEATURE_TECHCARD_VERSION_DIFF')
    const id = Number(c.req.param('id')); const vid = Number(c.req.param('versionId')); const t = now()
    const src = db.prepare(`SELECT v.id, v.method_text AS methodText FROM tech_card_versions v JOIN tech_cards c ON c.id=v.card_id WHERE v.id=? AND c.id=?`).get(vid, id) as { id: number; methodText: string | null } | undefined
    if (!src) throw bad('Версия не найдена', 404)
    const newVid = db.transaction(() => {
      const info = db.prepare(`INSERT INTO tech_card_versions(card_id, valid_from, note, method_text, created_at) VALUES(?,?,?,?,?)`).run(id, t, `Откат к версии #${vid}`, src.methodText, t)
      const nid = Number(info.lastInsertRowid)
      const rows = db.prepare(`SELECT sort_order, stock_item_id, child_card_id, qty_brutto, loss_cold_pct, loss_hot_pct, qty_netto, qty_yield, line_role, price_mode, manual_unit_cost_kop FROM tech_card_lines WHERE version_id=? ORDER BY sort_order, id`).all(vid) as Record<string, unknown>[]
      const ins = db.prepare(`INSERT INTO tech_card_lines(version_id,sort_order,stock_item_id,child_card_id,qty_brutto,loss_cold_pct,loss_hot_pct,qty_netto,qty_yield,line_role,price_mode,manual_unit_cost_kop) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      for (const r of rows) ins.run(nid, r.sort_order, r.stock_item_id, r.child_card_id, r.qty_brutto, r.loss_cold_pct, r.loss_hot_pct, r.qty_netto, r.qty_yield, r.line_role, r.price_mode, r.manual_unit_cost_kop)
      return nid
    })()
    return c.json({ ok: true, versionId: newVid, note: `Откат к версии #${vid}` })
  })
  .get('/cost/tech-cards/:id/export', (c) => {
    requireFlag('FEATURE_TECHCARD_EXPORT')
    const id = Number(c.req.param('id')); const vid = c.req.query('versionId') ? Number(c.req.query('versionId')) : null
    const version = vid ? db.prepare(`SELECT id FROM tech_card_versions WHERE id=? AND card_id=?`).get(vid, id) : db.prepare(`SELECT id FROM tech_card_versions WHERE card_id=? AND valid_from<=? ORDER BY valid_from DESC,id DESC LIMIT 1`).get(id, now())
    if (!version) throw bad('Версия не найдена', 404)
    const rows = db.prepare(`SELECT COALESCE(si.name, tc.name, '') AS name, COALESCE(si.unit,'') AS unit, l.qty_brutto AS qty, l.loss_cold_pct AS cold, l.loss_hot_pct AS hot, l.line_role AS role, l.price_mode AS priceMode, l.manual_unit_cost_kop AS manualCost FROM tech_card_lines l LEFT JOIN stock_items si ON si.id=l.stock_item_id LEFT JOIN tech_cards tc ON tc.id=l.child_card_id WHERE l.version_id=? ORDER BY l.sort_order,l.id`).all((version as { id: number }).id) as Record<string, unknown>[]
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const csv = ['name,unit,qty,loss_cold,loss_hot,role,price_mode,manual_cost_kop', ...rows.map((r) => [r.name, r.unit, r.qty, r.cold, r.hot, r.role, r.priceMode, r.manualCost].map(esc).join(','))].join('\n')
    return new Response(csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="techcard-${id}.csv"` } })
  })

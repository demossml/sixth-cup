import { db } from '../../../db'
import { bad } from '../../../lib/errors'
import { buildCtx } from '../../admin/analyticsV2/query'
import { summary, quality } from '../../admin/analyticsV2/reports'
import { margin } from '../../admin/analyticsV2/margin'
import { buildPeaks } from '../../admin/analyticsV2/peaks'
import { buildTimesheet } from '../../staff/timesheet'
import { createProposal } from '../../agent/proposals'
import { createAiProposal } from '../proposals'
import { registerAiTool, type AiToolContext } from './registry'

function allowedStores(ctx: AiToolContext, requested?: unknown): string[] {
  const req = Array.isArray(requested) ? requested.map(String) : typeof requested === 'string' && requested ? requested.split(',') : []
  if (!ctx.storeUuids.length) return req
  if (!req.length) return ctx.storeUuids
  const denied = req.filter((s) => !ctx.storeUuids.includes(s))
  if (denied.length) throw bad('store is not allowed for this token', 403)
  return req
}
function rawQuery(args: Record<string, unknown>, ctx: AiToolContext): Record<string, string> {
  const stores = allowedStores(ctx, args.stores)
  const raw: Record<string, string> = {
    preset: typeof args.preset === 'string' ? args.preset : '7d',
    compare: 'none',
  }
  if (typeof args.from === 'string' && args.from) raw.from = args.from
  if (typeof args.to === 'string' && args.to) raw.to = args.to
  if (stores.length) raw.stores = stores.join(',')
  return raw
}
function ctxFor(args: Record<string, unknown>, ctx: AiToolContext, preset = '7d') {
  return buildCtx(ctx.db, rawQuery({ preset, ...args }, ctx))
}

registerAiTool({
  name: 'stores.list', mode: 'read', description: 'Список точек 6.7 Coffee (uuid, name, address).',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  execute: (_args, ctx) => {
    const rows = ctx.db.prepare(`SELECT e.store_uuid uuid, COALESCE(s.name, e.name, e.store_uuid) name, COALESCE(s.address, e.address, '') address, s.timezone FROM evotor_stores e LEFT JOIN stores s ON s.id=e.local_store_id ORDER BY name`).all() as Array<Record<string, unknown>>
    return ctx.storeUuids.length ? rows.filter((r) => ctx.storeUuids.includes(String(r.uuid))) : rows
  },
})
registerAiTool({
  name: 'analytics.summary', mode: 'read', description: 'Ключевые показатели за период: выручка, чеки, средний чек, чашки, скидки, возвраты.',
  inputSchema: { type: 'object', properties: { preset: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, stores: { type: 'array', items: { type: 'string' } } } },
  execute: (args, ctx) => { const c = ctxFor(args, ctx); return { period: { from: c.range.fromDay, to: c.range.toDay }, ...summary(ctx.db, c) } },
})
registerAiTool({
  name: 'analytics.quality', mode: 'read', description: 'Качество данных аналитики: покрытие документов, чеки без строк, карты.',
  inputSchema: { type: 'object', properties: { preset: { type: 'string' } } },
  execute: (args, ctx) => quality(ctx.db, ctxFor(args, ctx)),
})
registerAiTool({
  name: 'analytics.peaks', mode: 'read', description: 'Пики продаж по дням недели и часам: средние, открытые дни, лучшие слоты, окна спада.',
  inputSchema: { type: 'object', properties: { preset: { type: 'string' }, grain: { type: 'string' }, mode: { type: 'string' }, stores: { type: 'array', items: { type: 'string' } } } },
  execute: (args, ctx) => {
    const c = ctxFor(args, ctx)
    const p = buildPeaks(ctx.db, c, { grain: args.grain === '30m' ? '30m' : 'hour', mode: args.mode === 'sum' ? 'sum' : 'avg' })
    return { period: { from: c.range.fromDay, to: c.range.toDay }, grain: p.grain, mode: p.mode, periodTotals: p.periodTotals, occurrences: p.occurrences, occurrencesBasis: p.occurrencesBasis, smallSample: p.smallSample, weekdays: p.weekdays.map((w) => ({ dow: w.dow, label: w.label, occurrences: w.occurrences, avgRevenue: w.avgRevenue, avgCheck: w.avgCheck, peakSlots: w.peakSlots, lowWindows: w.lowWindows, recommendedBreaks: w.recommendedBreaks, shortageSlots: w.shortageSlots })) }
  },
})
registerAiTool({
  name: 'analytics.margin', mode: 'read', description: 'Маржа и валовая прибыль по товарам, себестоимость, позиции без себестоимости.',
  inputSchema: { type: 'object', properties: { preset: { type: 'string' }, stores: { type: 'array', items: { type: 'string' } } } },
  execute: (args, ctx) => {
    const m = margin(ctx.db, ctxFor(args, ctx))
    return { totals: m.totals, rows: m.rows.slice(0, 30), rowsWithoutCost: m.rowsWithoutCost.slice(0, 30) }
  },
})
registerAiTool({
  name: 'catalog.products', mode: 'read', description: 'Товары каталога 6.7 Coffee: id, название, цена, категория, доступность.',
  inputSchema: { type: 'object', properties: { search: { type: 'string' }, limit: { type: 'number' } } },
  execute: (args, ctx) => {
    const search = typeof args.search === 'string' ? args.search.trim() : ''
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 50))
    const sf = ctx.storeUuids.length ? `AND EXISTS (SELECT 1 FROM product_store_links l WHERE l.product_id=p.id AND l.store_uuid IN (${ctx.storeUuids.map(() => '?').join(',')}))` : ''
    const sfArgs = ctx.storeUuids
    const rows = search
      ? ctx.db.prepare(`SELECT p.id, p.name, p.price, p.available, c.name category FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE lower(p.name) LIKE ? ${sf} ORDER BY p.name LIMIT ?`).all(`%${search.toLowerCase()}%`, ...sfArgs, limit)
      : ctx.db.prepare(`SELECT p.id, p.name, p.price, p.available, c.name category FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE 1=1 ${sf} ORDER BY p.name LIMIT ?`).all(...sfArgs, limit)
    return rows
  },
})
registerAiTool({
  name: 'cost.missing', mode: 'read', description: 'Товары без себестоимости и техкарты без привязки к товару.',
  inputSchema: { type: 'object', properties: { preset: { type: 'string' } } },
  execute: (args, ctx) => {
    const m = margin(ctx.db, ctxFor({ preset: args.preset ?? '30d' }, ctx))
    const noProduct = ctx.db.prepare(`SELECT id, name, status FROM tech_cards WHERE product_id IS NULL AND kind <> 'semi' ORDER BY name LIMIT 50`).all()
    return { rowsWithoutCost: m.rowsWithoutCost.slice(0, 50), techCardsWithoutProduct: noProduct }
  },
})
registerAiTool({
  name: 'stock.balances', mode: 'read', description: 'Остатки складских позиций по партиям.',
  inputSchema: { type: 'object', properties: { limit: { type: 'number' } } },
  execute: (args, ctx) => {
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 50))
    if (!ctx.storeUuids.length) {
      return ctx.db.prepare(`SELECT si.id, si.name, si.unit, ROUND(COALESCE(SUM(b.qty_left),0),3) qty, si.manual_cost_kop FROM stock_items si LEFT JOIN stock_batches b ON b.stock_item_id=si.id WHERE si.active=1 GROUP BY si.id ORDER BY si.name LIMIT ?`).all(limit)
    }
    return ctx.db.prepare(`SELECT si.id, si.name, si.unit, ROUND(COALESCE(SUM(CASE WHEN m.store_uuid IN (${ctx.storeUuids.map(() => '?').join(',')}) THEN m.qty ELSE 0 END),0),3) qty, si.manual_cost_kop FROM stock_items si LEFT JOIN stock_movements m ON m.stock_item_id=si.id WHERE si.active=1 GROUP BY si.id ORDER BY si.name LIMIT ?`).all(...ctx.storeUuids, limit)
  },
})
registerAiTool({
  name: 'purchases.invoices', mode: 'read', description: 'Накладные закупки: номер, поставщик, статус, сумма, дата.',
  inputSchema: { type: 'object', properties: { status: { type: 'string' }, limit: { type: 'number' } } },
  execute: (args, ctx) => {
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 30))
    const status = typeof args.status === 'string' ? args.status : ''
    const where: string[] = []
    const params: unknown[] = []
    if (status) { where.push('i.status=?'); params.push(status) }
    if (ctx.storeUuids.length) { where.push(`i.store_uuid IN (${ctx.storeUuids.map(() => '?').join(',')})`); params.push(...ctx.storeUuids) }
    const sql = `SELECT i.id, i.number, COALESCE(s.name,'—') supplier, i.status, i.total_kop, i.posted_at FROM purchase_invoices i LEFT JOIN suppliers s ON s.id=i.supplier_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY i.created_at DESC LIMIT ?`
    return ctx.db.prepare(sql).all(...params, limit)
  },
})
registerAiTool({
  name: 'timesheet.get', mode: 'read', description: 'Табель точки за месяц: план, факт, корректировки, сотрудники.',
  inputSchema: { type: 'object', properties: { storeUuid: { type: 'string' }, month: { type: 'string' }, staffId: { type: 'number' } }, required: ['storeUuid', 'month'] },
  execute: (args, ctx) => {
    const storeUuid = String(args.storeUuid ?? '')
    const month = String(args.month ?? '')
    if (!storeUuid || !/^\d{4}-\d{2}$/.test(month)) throw bad('storeUuid and month YYYY-MM required', 400)
    allowedStores(ctx, [storeUuid])
    const ts = buildTimesheet(ctx.db, { storeUuid, month, staffId: args.staffId != null ? Number(args.staffId) : null })
    return { month, planned: ts.planned, actual: ts.actual, reconciliation: ts.reconciliation, employees: ts.employees.map((e: any) => ({ id: e.id, name: e.name, evotorEmployeeUuid: e.evotorEmployeeUuid })) }
  },
})
registerAiTool({
  name: 'timesheet.propose_change', mode: 'propose', description: 'Создать предложение изменения табеля (не применяет сразу).',
  inputSchema: { type: 'object', properties: { storeUuid: { type: 'string' }, month: { type: 'string' }, title: { type: 'string' }, summary: { type: 'string' }, reason: { type: 'string' }, changes: { type: 'array', items: { type: 'object' } } }, required: ['storeUuid', 'month', 'changes'] },
  execute: (args, ctx) => {
    const storeUuid = String(args.storeUuid ?? '')
    const month = String(args.month ?? '')
    if (!storeUuid || !/^\d{4}-\d{2}$/.test(month)) throw bad('storeUuid and month YYYY-MM required', 400)
    if (!Array.isArray(args.changes) || !args.changes.length) throw bad('changes required', 400)
    allowedStores(ctx, [storeUuid])
    const p = createProposal(ctx.db, { tokenId: ctx.tokenId ?? 0, storeUuid, month, title: String(args.title ?? 'Предложение помощника').slice(0, 200), summary: args.summary != null ? String(args.summary).slice(0, 500) : null, reason: args.reason != null ? String(args.reason).slice(0, 500) : null, changes: args.changes as any })
    return { proposalId: p.id, status: p.status, storeUuid, month, diff: p.diff, baseStateHash: p.baseStateHash, expiresAt: p.expiresAt }
  },
})

registerAiTool({
  name: 'documents.propose_purchase_invoice', mode: 'propose', description: 'Создать предложение черновика накладной закупки из извлечённых строк (не проводится автоматически).',
  inputSchema: { type: 'object', properties: { storeUuid: { type: 'string' }, supplierId: { type: 'number' }, number: { type: 'string' }, notes: { type: 'string' }, lines: { type: 'array', items: { type: 'object' } } }, required: ['supplierId', 'lines'] },
  execute: (args, ctx) => {
    const supplierId = Number(args.supplierId)
    if (!Number.isInteger(supplierId)) throw bad('supplierId required', 400)
    if (args.storeUuid) allowedStores(ctx, [String(args.storeUuid)])
    if (!Array.isArray(args.lines) || !args.lines.length) throw bad('lines required', 400)
    const lines = (args.lines as Array<Record<string, unknown>>).map((l) => ({
      stockItemId: Number(l.stockItemId),
      qty: Number(l.qty),
      unitCostKop: Math.round(Number(l.unitCostKop ?? (l.unitCostRub != null ? Number(l.unitCostRub) * 100 : NaN))),
      expiresAt: l.expiresAt != null ? Number(l.expiresAt) : null,
      lotCode: l.lotCode != null ? String(l.lotCode) : null,
    }))
    const p = createAiProposal(ctx.db, { kind: 'purchase_invoice_draft', storeUuid: args.storeUuid ? String(args.storeUuid) : null, title: String(args.title ?? `Черновик накладной от поставщика #${supplierId}`), summary: `Позиций: ${lines.length}`, reason: args.notes != null ? String(args.notes) : null, payload: { storeUuid: args.storeUuid ? String(args.storeUuid) : null, supplierId, number: args.number != null ? String(args.number) : null, notes: args.notes != null ? String(args.notes) : null, lines }, createdBy: ctx.source })
    return p
  },
})

registerAiTool({
  name: 'documents.list', mode: 'read', description: 'Список документов закупок/накладных по статусам (черновики, проведённые).',
  inputSchema: { type: 'object', properties: { status: { type: 'string' }, limit: { type: 'number' } } },
  execute: (args, ctx) => {
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 30))
    const where: string[] = []
    const params: unknown[] = []
    if (typeof args.status === 'string' && args.status) { where.push('status=?'); params.push(args.status) }
    if (ctx.storeUuids.length) { where.push(`store_uuid IN (${ctx.storeUuids.map(() => '?').join(',')})`); params.push(...ctx.storeUuids) }
    return ctx.db.prepare(`SELECT status, COUNT(*) n, COALESCE(SUM(total_kop),0) total_kop FROM purchase_invoices ${where.length ? 'WHERE ' + where.join(' AND ') : ''} GROUP BY status ORDER BY status LIMIT ?`).all(...params, limit)
  },
})


function parseCsvLine(line: string): string[] {
  const out: string[] = []; let cur = ''; let q = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++ } else q = !q }
    else if (ch === ';' && !q) { out.push(cur.trim()); cur = '' }
    else cur += ch
  }
  out.push(cur.trim())
  return out
}
registerAiTool({
  name: 'documents.import_purchase_csv', mode: 'propose',
  description: 'Разобрать CSV накладной (name;qty;unit_cost_rub) и создать предложение черновика накладной. Не проводит документ.',
  inputSchema: { type: 'object', properties: { storeUuid: { type: 'string' }, supplierId: { type: 'number' }, number: { type: 'string' }, csv: { type: 'string' } }, required: ['supplierId', 'csv'] },
  execute: (args, ctx) => {
    const supplierId = Number(args.supplierId)
    if (!Number.isInteger(supplierId)) throw bad('supplierId required', 400)
    if (args.storeUuid) allowedStores(ctx, [String(args.storeUuid)])
    const lines = String(args.csv ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    if (lines.length < 2) throw bad('csv must contain header and at least one line', 400)
    const parsed = lines.slice(1).map((line) => {
      const parts = parseCsvLine(line)
      const name = parts[0] ?? ''
      const qty = Number((parts[1] ?? '').replace(',', '.'))
      const rub = Number((parts[2] ?? '').replace(',', '.'))
      if (!name || !(qty > 0) || !Number.isFinite(rub) || rub < 0) throw bad(`invalid csv row: ${line}`, 400)
      const item = ctx.db.prepare(`SELECT id FROM stock_items WHERE lower(trim(name))=lower(trim(?)) AND active=1 LIMIT 1`).get(name) as { id: number } | undefined
      if (!item) throw bad(`stock item not found: ${name}`, 404)
      return { stockItemId: item.id, qty, unitCostKop: Math.round(rub * 100), expiresAt: null, lotCode: null }
    })
    const p = createAiProposal(ctx.db, { kind: 'purchase_invoice_draft', storeUuid: args.storeUuid ? String(args.storeUuid) : null, title: String(args.title ?? `Черновик накладной из CSV #${supplierId}`), summary: `Строк из CSV: ${parsed.length}`, payload: { storeUuid: args.storeUuid ? String(args.storeUuid) : null, supplierId, number: args.number != null ? String(args.number) : null, notes: 'Создано из CSV', lines: parsed }, createdBy: ctx.source })
    return p
  },
})
registerAiTool({
  name: 'catalog.propose_product_update', mode: 'propose',
  description: 'Создать предложение изменения товара каталога: название, цена, доступность, категория. Не применяет сразу.',
  inputSchema: { type: 'object', properties: { productId: { type: 'number' }, name: { type: 'string' }, price: { type: 'number' }, available: { type: 'boolean' }, categoryId: { type: 'number' } }, required: ['productId'] },
  execute: (args, ctx) => {
    const productId = Number(args.productId)
    if (!Number.isInteger(productId) || productId <= 0) throw bad('productId required', 400)
    const patch: Record<string, unknown> = {}
    if (args.name !== undefined) patch.name = String(args.name).trim().slice(0, 200)
    if (args.price !== undefined) { const n = Number(args.price); if (!Number.isInteger(n) || n < 0) throw bad('price must be integer rubles >= 0', 400); patch.price = n }
    if (args.available !== undefined) patch.available = args.available ? 1 : 0
    if (args.categoryId !== undefined) patch.categoryId = Number(args.categoryId)
    if (!Object.keys(patch).length) throw bad('no changes', 400)
    return createAiProposal(ctx.db, { kind: 'product_update', storeUuid: null, title: `Изменение товара #${productId}`, summary: JSON.stringify(patch).slice(0, 500), payload: { productId, patch }, createdBy: ctx.source })
  },
})


registerAiTool({
  name: 'memory.search', mode: 'read', description: 'Поиск сохранённых заметок/правил помощника по тексту.',
  inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } } },
  execute: (args, ctx) => {
    const q = typeof args.query === 'string' ? args.query.trim() : ''
    const limit = Math.max(1, Math.min(50, Number(args.limit) || 10))
    const storeFilter = ctx.storeUuids.length ? `AND (m.store_uuid IN (${ctx.storeUuids.map(() => '?').join(',')}) OR m.store_uuid IS NULL)` : ''
    const argsSql = ctx.storeUuids.length ? [...ctx.storeUuids] : []
    if (!q) return ctx.db.prepare(`SELECT m.id, m.store_uuid storeUuid, m.kind, m.content, m.created_at createdAt FROM ai_memories m WHERE 1=1 ${storeFilter} ORDER BY m.id DESC LIMIT ?`).all(...argsSql, limit)
    return ctx.db.prepare(`SELECT m.id, m.store_uuid storeUuid, m.kind, m.content, m.created_at createdAt FROM ai_memories m WHERE lower(m.content) LIKE ? ${storeFilter} ORDER BY m.id DESC LIMIT ?`).all(`%${q.toLowerCase()}%`, ...argsSql, limit)
  },
})
registerAiTool({
  name: 'memory.save', mode: 'propose', description: 'Предложить сохранить заметку/правило помощника (создаёт proposal, не пишет напрямую).',
  inputSchema: { type: 'object', properties: { content: { type: 'string' }, kind: { type: 'string' }, storeUuid: { type: 'string' } }, required: ['content'] },
  execute: (args, ctx) => {
    const content = String(args.content ?? '').trim()
    if (!content) throw bad('content required', 400)
    if (args.storeUuid) allowedStores(ctx, [String(args.storeUuid)])
    return createAiProposal(ctx.db, { kind: 'memory_note', storeUuid: args.storeUuid ? String(args.storeUuid) : null, title: 'Заметка Гриши', summary: content.slice(0, 500), payload: { content: content.slice(0, 4000), kind: String(args.kind ?? 'note').slice(0, 40), storeUuid: args.storeUuid ? String(args.storeUuid) : null }, createdBy: ctx.source })
  },
})


registerAiTool({
  name: 'techcards.list', mode: 'read', description: 'Список техкарт: id, название, тип, статус, выход, привязка к товару, технология.',
  inputSchema: { type: 'object', properties: { limit: { type: 'number' } } },
  execute: (args, ctx) => {
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 50))
    return ctx.db.prepare(`SELECT t.id, t.name, t.kind, t.status, t.product_id productId, t.output_qty outputQty, t.output_unit outputUnit, substr(COALESCE(t.method_text,''),1,500) methodText FROM tech_cards t ORDER BY t.name LIMIT ?`).all(limit)
  },
})
registerAiTool({
  name: 'menu.categories', mode: 'read', description: 'Категории меню/каталога: id, название, сортировка.',
  inputSchema: { type: 'object', properties: {} },
  execute: (_args, ctx) => ctx.db.prepare(`SELECT id, name, sort_order sortOrder FROM categories ORDER BY sort_order, name LIMIT 200`).all(),
})

export const GLOSSARY = {
  revenue: 'Выручка = сумма net_kop чеков SELL минус PAYBACK, по времени закрытия чека.',
  grossProfit: 'Валовая прибыль = выручка минус себестоимость проданных товаров; постоянные расходы не входят.',
  costPriority: 'Себестоимость: техкарта -> накладные/склад -> ручная цена товара -> missing.',
  missing: 'missing нельзя заменять нулём: позиция подсвечивается, нужен ручной ввод.',
}
export function aiToolContext(ctx: { db?: typeof db; storeUuids?: string[]; tokenId?: number | null; source?: 'assistant' }): AiToolContext {
  return { db: ctx.db ?? db, storeUuids: ctx.storeUuids ?? [], tokenId: ctx.tokenId ?? null, source: ctx.source ?? 'assistant' }
}

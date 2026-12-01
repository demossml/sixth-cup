/**
 * P07: карточка позиции учёта — чистые помощники для UI (без React).
 *
 * Всё считается из уже полученных ответов API; никаких запросов и никакой бизнес-логики.
 */

export type StockMovementRow = {
  id: number
  at: number
  qty: number
  kind: string
  docType: string | null
  docId: string | null
  note: string | null
  storeUuid: string | null
}

export type StockUsageRow = {
  cardId: number
  cardName: string
  cardKind: string
  productId: number | null
  productName: string | null
  qtyBrutto: number
  outputQty: number
  outputUnit: string | null
}

export type SnapshotStore = { uuid: string; name: string }
export type SnapshotBatch = {
  id: number
  lotCode: string | null
  qtyLeft: number
  unitCostKop: number | null
  expiresAt: number | null
  storeUuid: string | null
}
export type SnapshotItem = {
  id: number
  name: string
  unit: string
  total: number
  byStore?: Record<string, number>
  consumed24?: Record<string, number>
  batches?: SnapshotBatch[]
  avgCostKop?: number | null
}

/** Человеческие названия типов движений (ключи — `stock_movements.kind`). */
const KIND_LABEL: Record<string, string> = {
  purchase_in: 'Приход',
  sale_out: 'Продажа',
  sale_back: 'Возврат по чеку',
  inventory_adj: 'Инвентаризация',
  write_off: 'Списание',
  return: 'Возврат поставщику',
}

export function movementKindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind
}

/** Итог по движениям: сумма и число приходов/расходов — для подписи под списком. */
export function movementSummary(rows: StockMovementRow[]): { count: number; inQty: number; outQty: number } {
  let inQty = 0
  let outQty = 0
  for (const r of rows) {
    const q = Number(r.qty) || 0
    if (q > 0) inQty += q
    else outQty += -q
  }
  return { count: rows.length, inQty: Math.round(inQty * 1000) / 1000, outQty: Math.round(outQty * 1000) / 1000 }
}

/** Знак и цвет движения: приход — плюс, расход — минус. */
export function movementSign(qty: number): '+' | '−' | '' {
  if (qty > 0) return '+'
  if (qty < 0) return '−'
  return ''
}

/** Остаток по точке: неизвестная точка → «—», а не 0 (иначе выглядит как «пусто». */
export function storeBalance(item: SnapshotItem | null | undefined, storeUuid: string): number | null {
  if (!item?.byStore) return null
  const v = item.byStore[storeUuid]
  return v == null || !Number.isFinite(Number(v)) ? null : Number(v)
}

/** Партии с остатком: отсортированы по сроку (без срока — в конце), как в API. */
export function sortedBatches(item: SnapshotItem | null | undefined): SnapshotBatch[] {
  const rows = (item?.batches ?? []).filter((b) => Number(b.qtyLeft) > 0)
  return rows.slice().sort((a, b) => {
    const ax = a.expiresAt ?? Number.MAX_SAFE_INTEGER
    const bx = b.expiresAt ?? Number.MAX_SAFE_INTEGER
    return ax - bx || a.id - b.id
  })
}

/** Строка «сколько на 1 единицу карты»: 0.2 л на 1 стакан. */
export function usagePerUnit(row: StockUsageRow): string {
  const out = Number(row.outputQty) > 0 ? Number(row.outputQty) : 1
  const per = row.qtyBrutto / out
  const text = Math.round(per * 1000) / 1000
  return String(text).replace('.', ',')
}

/* ─────────── P10: источник нормы списания ─────────── */

export type NormSource = 'techcard' | 'manual' | null

export type NormSourceBadge = {
  label: string
  title: string
  tone: 'neutral' | 'brand' | 'warn'
}

/**
 * Бейдж «откуда норма». `techCardName` — имя карты товара из API: если оно есть,
 * ручную норму перезапишет ближайшая публикация карты.
 */
export function normSourceBadge(source: NormSource, techCardName?: string | null): NormSourceBadge {
  if (source === 'techcard') {
    return {
      label: 'из техкарты',
      title: techCardName ? `Норма спроецирована техкартой «${techCardName}»` : 'Норма спроецирована техкартой',
      tone: 'brand',
    }
  }
  if (source === 'manual') {
    return {
      label: 'ручная',
      title: techCardName
        ? `Ручная норма. При публикации карты «${techCardName}» будет перезаписана`
        : 'Ручная норма',
      tone: 'neutral',
    }
  }
  return {
    label: 'источник неизвестен',
    title: 'Норма создана до появления метки источника',
    tone: 'neutral',
  }
}

/** Предупреждение при ручной правке: показываем только если у товара есть техкарта. */
export function manualNormWarning(techCardName?: string | null): string | null {
  const name = String(techCardName ?? '').trim()
  if (!name) return null
  return `У товара есть техкарта «${name}»: ручная правка будет перезаписана при публикации карты.`
}

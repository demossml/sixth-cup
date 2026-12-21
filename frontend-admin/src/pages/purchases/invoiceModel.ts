export type InvoiceDetail = {
  id: number; supplierId: number; supplierName: string; storeUuid: string | null; storeName?: string | null
  number: string | null; invoiceDate?: string | null; status: string; totalKop: number; paidKop: number; debtKop?: number
  dueAt: number | null; postedAt: number | null; notes: string | null; acceptancesCount?: number; canEditDraft?: boolean
  createdAt: number; updatedAt: number; linesCount?: number; totalQty?: number
}
export type InvoiceLine = {
  id: number; stockItemId: number; itemName: string; unit: string
  qty: number; unitCostKop: number; lineTotalKop?: number
  expiresAt: number | null; lotCode: string | null; batchId: number | null
}
export type StockItemOption = { id: number; name: string; unit: string; packageQty?: number | null }
export type StoreOption = { uuid: string; name: string }
export type RowDraft = { key: string; lineId?: number; stockItemId: string; qty: string; costRub: string; expiresDate: string; lotCode: string }
export type PickerOption = { id: number; label: string; unit: string; inactive?: boolean }

export const money = (kop: number) => new Intl.NumberFormat('ru-RU').format(Math.round((Number(kop) || 0) / 100)) + ' ₽'
export const localDate = (ms: number | null | undefined) => ms == null ? '' : new Date(ms).toLocaleDateString('sv-SE')
export const emptyRow = (): RowDraft => ({ key: String(Date.now()) + Math.random().toString(36).slice(2), stockItemId: '', qty: '1', costRub: '0', expiresDate: '', lotCode: '' })

export function rowSumKop(r: RowDraft): number {
  const qty = Number(String(r.qty).replace(',', '.'))
  const price = Number(String(r.costRub).replace(',', '.'))
  if (!Number.isFinite(qty) || !Number.isFinite(price)) return 0
  return Math.round(qty * Math.round(price * 100))
}

export function rowsTotalKop(rows: RowDraft[]): number {
  return rows.reduce((sum, r) => sum + rowSumKop(r), 0)
}

export function rowsQty(rows: RowDraft[]): number {
  return rows.reduce((sum, r) => sum + (Number(String(r.qty).replace(',', '.')) || 0), 0)
}

export function rowError(r: RowDraft): string {
  if (!(Number(r.stockItemId) > 0)) return 'Выберите товар'
  const qty = Number(String(r.qty).replace(',', '.'))
  if (!Number.isFinite(qty) || qty <= 0) return 'Количество должно быть больше 0'
  const cost = Number(String(r.costRub).replace(',', '.'))
  if (!Number.isFinite(cost) || cost < 0) return 'Цена должна быть не отрицательной'
  return ''
}

export function validateRows(rows: RowDraft[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const r of rows) {
    const e = rowError(r)
    if (e) out[r.key] = e
  }
  return out
}

export function rowsDirtySignature(rows: RowDraft[]): string {
  return JSON.stringify(rows.map((r) => [r.lineId ?? null, r.stockItemId, r.qty, r.costRub, r.expiresDate, r.lotCode]))
}

export function linesToRows(lines: InvoiceLine[]): RowDraft[] {
  return lines.map((l) => ({
    key: `l-${l.id}`, lineId: l.id, stockItemId: String(l.stockItemId), qty: String(l.qty),
    costRub: String(Number(l.unitCostKop || 0) / 100), expiresDate: localDate(l.expiresAt), lotCode: l.lotCode || '',
  }))
}

export function linesDirtySignature(lines: InvoiceLine[]): string {
  return rowsDirtySignature(linesToRows(lines))
}

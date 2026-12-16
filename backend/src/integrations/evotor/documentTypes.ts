/**
 * Verified Evotor Cloud document types (developer.evotor.ru/docs/rest_api_scheme_documents.html)
 * plus legacy FPRINT from the old inventory schema.
 */
export const EVOTOR_DOCUMENT_TYPES = [
  'OPEN_SESSION', 'POS_OPEN_SESSION', 'CLOSE_SESSION',
  'CASH_INCOME', 'CASH_OUTCOME', 'INVENTORY', 'ACCEPT',
  'REVALUATION', 'WRITE_OFF', 'RETURN', 'OPEN_TARE',
  'SELL', 'PAYBACK', 'BUY', 'BUYBACK', 'X_REPORT', 'Z_REPORT',
  'CORRECTION', 'FPRINT',
] as const
export type EvotorDocumentType = typeof EVOTOR_DOCUMENT_TYPES[number]
export type SalesDocumentType = 'SELL' | 'PAYBACK'
type Obj = Record<string, unknown>
function obj(value: unknown): Obj | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : null
}
function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}
export function rawDocumentType(doc: Obj): string {
  return String(doc.type ?? '').trim().toUpperCase()
}
export function isOpenSessionType(value: unknown): boolean {
  const t = String(value ?? '').trim().toUpperCase()
  return t === 'OPEN_SESSION' || t === 'POS_OPEN_SESSION'
}
/** Effective sale type for SELL/PAYBACK and CORRECTION targeting a sale/refund. */
export function effectiveSalesType(doc: Obj): SalesDocumentType | null {
  const raw = rawDocumentType(doc)
  if (raw === 'SELL' || raw === 'PAYBACK') return raw
  if (raw !== 'CORRECTION') return null
  const body = obj(doc.body)
  const target = (str(body?.target) ?? str(doc.target) ?? '').toUpperCase()
  if (target === 'SELL' || target === 'PAYBACK') return target
  const settlement = (str(body?.settlement_type) ?? str(doc.settlement_type) ?? '').toUpperCase()
  if (settlement.includes('RETURN') || settlement.includes('OUTCOME')) return 'PAYBACK'
  if (settlement.includes('INCOME')) return 'SELL'
  return null
}

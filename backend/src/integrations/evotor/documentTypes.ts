import { DOCUMENT_TYPES, type DocumentType } from './contracts/documentTypes'

/**
 * Official Evotor Cloud document types.
 * Source: https://developer.evotor.ru/docs/rest_api_scheme_documents.html
 * FPRINT is not part of the current official Cloud document list; keep any legacy
 * handling outside this canonical enum.
 */
export const EVOTOR_DOCUMENT_TYPES = DOCUMENT_TYPES
export type EvotorDocumentType = DocumentType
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

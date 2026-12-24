import { z } from 'zod'

/**
 * Official Evotor Cloud document types.
 * Source: https://developer.evotor.ru/docs/rest_api_scheme_documents.html
 *
 * FPRINT is intentionally not part of this canonical Cloud contract: it is not present
 * in the current official document type list. If another API/SDK uses it, keep a
 * separate versioned contract for that source.
 */
export const DOCUMENT_TYPES = [
  'OPEN_SESSION',
  'POS_OPEN_SESSION',
  'CLOSE_SESSION',
  'CASH_INCOME',
  'CASH_OUTCOME',
  'INVENTORY',
  'ACCEPT',
  'REVALUATION',
  'WRITE_OFF',
  'RETURN',
  'OPEN_TARE',
  'SELL',
  'PAYBACK',
  'BUY',
  'BUYBACK',
  'X_REPORT',
  'Z_REPORT',
  'CORRECTION',
] as const

export type DocumentType = (typeof DOCUMENT_TYPES)[number]
export const documentTypeSchema = z.enum(DOCUMENT_TYPES)

import { z } from 'zod'
import { DOCUMENT_TYPES, documentTypeSchema, type DocumentType } from './documentTypes'

/**
 * Evotor Cloud document contract.
 * Sources:
 * - https://developer.evotor.ru/docs/rest_api_scheme_documents.html
 * - https://developer.evotor.ru/docs/rest_api_get_store_documents.html
 *
 * Field names intentionally match the official API (`close_date`, `store_id`,
 * `extra_keys[].extra_key`, `cost_price`, ...). Do not add camelCase aliases here.
 */
export const extraKeySchema = z.object({
  identity: z.string(),
  description: z.string().optional(),
  app_id: z.string().optional(),
}).passthrough()
export type ExtraKey = z.infer<typeof extraKeySchema>

export const extraKeyRefSchema = z.object({
  extra_key: extraKeySchema,
}).passthrough()

export const positionSchema = z.object({
  product_id: z.string(),
  product_name: z.string().nullable().optional(),
  product_type: z.string().optional(),
  code: z.string().optional(),
  bar_code: z.string().nullable().optional(),
  mark: z.string().nullable().optional(),
  quantity: z.number().finite(),
  initial_quantity: z.number().finite(),
  measure_name: z.string().nullable().optional(),
  price: z.number().finite().optional(),
  cost_price: z.number().finite().optional(),
  sum: z.number().finite().optional(),
  result_price: z.number().finite().optional(),
  discount_price: z.number().finite().optional(),
  quantityInPackage: z.number().finite().optional(),
  alcohol_product_kind_code: z.number().optional(),
  alcohol_by_volume: z.number().finite().optional(),
  tare_volume: z.number().finite().optional(),
  id: z.union([z.string(), z.number()]).optional(),
  uuid: z.string().nullable().optional(),
  extra_keys: z.array(extraKeyRefSchema).optional(),
}).passthrough()
export type Position = z.infer<typeof positionSchema>

const paymentSchema = z.object({
  payment_type: z.string(),
  sum: z.number().finite(),
}).passthrough()

const acceptBodySchema = z.object({
  positions: z.array(positionSchema),
  supplier_id: z.string().optional(),
  sum: z.number().finite().optional(),
}).passthrough()

const returnBodySchema = z.object({
  positions: z.array(positionSchema),
  result_sum: z.number().finite().optional(),
}).passthrough()

const sellBodySchema = z.object({
  positions: z.array(positionSchema),
  payments: z.array(paymentSchema).optional(),
  payment_type: z.string().optional(),
  print_groups: z.array(z.unknown()).optional(),
  discount_price: z.number().finite().optional(),
  result_price: z.number().finite().optional(),
}).passthrough()

const inventoryBodySchema = z.object({
  positions: z.array(positionSchema),
}).passthrough()

const zReportBodySchema = z.object({
  cash_out_quantity: z.number().optional(),
  cash_in_quantity: z.number().optional(),
  quantity_sales: z.record(z.string(), z.number()).optional(),
  quantity_purchases: z.record(z.string(), z.number()).optional(),
}).passthrough()

const genericBodySchema = z.record(z.string(), z.unknown())

/**
 * Body is a discriminated union by Document.type. We keep the schemas in a map
 * because the Cloud DTO has no `type` inside `body` itself.
 */
export const BODY_SCHEMAS: Record<DocumentType, z.ZodType<unknown>> = {
  OPEN_SESSION: genericBodySchema,
  POS_OPEN_SESSION: genericBodySchema,
  CLOSE_SESSION: genericBodySchema,
  CASH_INCOME: genericBodySchema,
  CASH_OUTCOME: genericBodySchema,
  INVENTORY: inventoryBodySchema,
  ACCEPT: acceptBodySchema,
  REVALUATION: genericBodySchema,
  WRITE_OFF: inventoryBodySchema,
  RETURN: returnBodySchema,
  OPEN_TARE: inventoryBodySchema,
  SELL: sellBodySchema,
  PAYBACK: sellBodySchema,
  BUY: returnBodySchema,
  BUYBACK: sellBodySchema,
  X_REPORT: genericBodySchema,
  Z_REPORT: zReportBodySchema,
  CORRECTION: genericBodySchema,
}

export const documentSchema = z.object({
  type: documentTypeSchema,
  id: z.string(),
  extras: z.record(z.string(), z.unknown()).optional(),
  number: z.number().optional(),
  close_date: z.string(),
  time_zone_offset: z.number(),
  session_id: z.string().optional(),
  session_number: z.number().optional(),
  close_user_id: z.string().optional(),
  device_id: z.string().optional(),
  store_id: z.string(),
  user_id: z.string().optional(),
  version: z.string().optional(),
  body: z.unknown(),
}).passthrough().superRefine((doc, ctx) => {
  const bodySchema = BODY_SCHEMAS[doc.type]
  if (bodySchema) {
    const parsed = bodySchema.safeParse(doc.body)
    if (!parsed.success) {
      ctx.addIssue({ code: 'custom', path: ['body'], message: parsed.error.issues[0]?.message ?? 'invalid document body' })
    }
  }
})
export type Document = z.infer<typeof documentSchema>

export const pagingSchema = z.object({
  next_cursor: z.string().optional(),
}).passthrough()
export type Paging = z.infer<typeof pagingSchema>

export const documentsResponseSchema = z.object({
  items: z.array(documentSchema),
  paging: pagingSchema.optional(),
}).passthrough()
export type DocumentsResponse = z.infer<typeof documentsResponseSchema>

export { DOCUMENT_TYPES, documentTypeSchema, type DocumentType }

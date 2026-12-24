import { z } from 'zod'
import { pagingSchema } from './documents'

/**
 * Evotor Cloud catalog contracts.
 * Sources:
 * - https://developer.evotor.ru/docs/rest_api_get_store_products.html
 * - https://developer.evotor.ru/docs/rest_api_get_store_product_groups.html
 * - https://developer.evotor.ru/docs/rest_api_get_schemas_products.html
 *
 * Cloud API uses `id` and `parent_id` here. `uuid`/`parentUuid` belong to a different
 * endpoint/version and must not be mixed into this contract.
 */
export const productSchema = z.object({
  parent_id: z.string().optional(),
  name: z.string(),
  is_excisable: z.boolean().optional(),
  is_age_limited: z.boolean().optional(),
  measure_name: z.string(),
  tax: z.string().optional(),
  allow_to_sell: z.boolean().optional(),
  price: z.number().finite(),
  description: z.string().optional(),
  article_number: z.string().optional(),
  code: z.string().optional(),
  barcodes: z.array(z.string()).optional(),
  type: z.string(),
  id: z.string(),
  store_id: z.string(),
  user_id: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
}).passthrough()
export type Product = z.infer<typeof productSchema>

export const productsResponseSchema = z.object({
  items: z.array(productSchema),
  paging: pagingSchema.optional(),
}).passthrough()
export type ProductsResponse = z.infer<typeof productsResponseSchema>

export const productGroupChoiceSchema = z.object({
  id: z.string(),
  name: z.string(),
}).passthrough()

export const productGroupAttributeSchema = z.object({
  id: z.string(),
  name: z.string(),
  choices: z.array(productGroupChoiceSchema).optional(),
}).passthrough()

export const productGroupSchema = z.object({
  id: z.string(),
  parent_id: z.string().optional(),
  name: z.string(),
  store_id: z.string(),
  user_id: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  barcodes: z.array(z.string()).optional(),
  attributes: z.array(productGroupAttributeSchema).optional(),
}).passthrough()
export type ProductGroup = z.infer<typeof productGroupSchema>

export const productGroupsResponseSchema = z.object({
  items: z.array(productGroupSchema),
  paging: pagingSchema.optional(),
}).passthrough()
export type ProductGroupsResponse = z.infer<typeof productGroupsResponseSchema>

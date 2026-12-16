/**
 * Legacy / V1 Evotor interfaces used by the old evoWorkNew code.
 *
 * Source for comparison:
 * - old file: https://github.com/demossml/evoWorkNew/blob/main/packages/backend/src/evotor/types.ts
 * - current official V2 schema: https://developer.evotor.ru/docs/rest_api_scheme_documents.html
 *
 * Use EVOTOR-CLOUD-V2-INTERFACES.ts for new integrations with current Cloud API.
 * This file keeps the old camelCase/transactions shape, but fixes fields and
 * document-type gaps found during the documentation comparison.
 */

/**
 * Official current document types plus legacy FPRINT from old integrations.
 * PAYMENT is NOT a document type: it is a transaction/payment operation.
 * CASH_INCOME is listed once.
 */
export type LegacyDocumentType =
  | 'OPEN_SESSION'
  | 'POS_OPEN_SESSION'
  | 'CLOSE_SESSION'
  | 'CASH_INCOME'
  | 'CASH_OUTCOME'
  | 'INVENTORY'
  | 'ACCEPT'
  | 'REVALUATION'
  | 'WRITE_OFF'
  | 'RETURN'
  | 'OPEN_TARE'
  | 'SELL'
  | 'PAYBACK'
  | 'BUY'
  | 'BUYBACK'
  | 'X_REPORT'
  | 'Z_REPORT'
  | 'CORRECTION'
  /** Legacy type from old inventory integrations; absent in current official document list. */
  | 'FPRINT'

export interface EmployeeLegacy {
  /** Unique employee id in Evotor Cloud (documented). */
  id: string
  /** Legacy alias present in some old payloads; not documented in current GET /employees. */
  uuid?: string
  name: string
  /** Legacy alias; documented field is `last_name`. */
  lastName?: string
  last_name?: string
  patronymic_name?: string
  /** Present in docs example ("Кассир"), not always in schema tables. */
  position?: string
  phone?: number
  stores: string[]
  role: 'ADMIN' | 'CASHIER' | 'MANUAL'
  role_id: string
  user_id: string
  created_at: string
  updated_at: string
}

export interface PagingLegacy {
  next_cursor?: string
}

export interface ShopsResponseLegacy {
  items: ShopLegacy[]
  paging: PagingLegacy
}

export interface ShopLegacy {
  id: string
  /** Legacy alias; current GET /stores example has no `uuid`. */
  uuid?: string
  name: string
  address?: string
  user_id: string
  created_at: string
  updated_at: string
}

export interface ProductsResponseLegacy {
  items: ProductLegacy[]
  paging: PagingLegacy
}

export interface ProductLegacy {
  type: string
  name: string
  code?: string
  price: number
  measure_name: string
  is_excisable?: boolean
  is_age_limited?: boolean
  tax: string
  allow_to_sell: boolean
  description?: string
  article_number?: string
  /** Documented field in current API. */
  parent_id?: string
  /** Legacy alias from old payloads. */
  parentUuid?: string
  /** Present in GET /products example. */
  barcodes?: string[]
  id: string
  store_id: string
  user_id: string
  created_at: string
  updated_at: string
  /** Legacy old-field; not documented in current GET /products schema. */
  uuid?: string
  /** Legacy old-field; not documented in current GET /products schema. */
  group?: boolean
}

export interface CounterpartyLegacy {
  id?: string
  /** Required by current document schema. */
  index: number
  full_name?: string
  inn?: string
  kpp?: string
  phones?: string[]
  addresses?: string[]
  role: 'AGENT' | 'SUBAGENT' | 'PRINCIPAL' | 'TRANSACTION_OPERATOR'
  role_properties?: RoleProperties
}

export interface RoleProperties {
  agent_type?:
    | 'AGENT'
    | 'COMMISSIONER'
    | 'ATTORNEY_IN_FACT'
    | 'PAYMENT_AGENT'
    | 'BANK_PAYMENT_AGENT'
  subagentType?: 'PAYMENT_SUBAGENT' | 'BANK_PAYMENT_SUBAGENT'
  short_name?: string
  type?: 'LEGAL_ENTITY' | 'INDIVIDUAL_ENTREPRENEUR' | 'GOVERNMENT_AGENCY'
}

/** Legacy flat extra key shape. Current V2 wraps it in `{ extra_key: { ... } }`. */
export interface ExtraKey {
  identity: string
  description: string
  app_id: string
}

export interface ExtraKeyEnvelope {
  extra_key: ExtraKey
}

/** Legacy V1 position; current V2 has additional result/tax/discount fields (see V2 file). */
export interface PositionLegacy {
  quantity: number
  initial_quantity?: number
  sum: number
  result_sum?: number
  measure_name: string
  product_name: string
  product_id?: string
  price: number
  result_price?: number
  cost_price?: number
  tare_volume?: number
  alcohol_product_kind_code?: number
  alcohol_by_volume?: number
  extra_keys?: Array<ExtraKey | ExtraKeyEnvelope>
}

export interface DocumentBodyLegacy {
  positions?: PositionLegacy[]
  [key: string]: unknown
}

/**
 * Legacy document shape. Note that current official V2 uses:
 * - `id` instead of `uuid`
 * - `close_date` instead of `closeDate`
 * - `store_id` instead of `shop_id`/`storeUuid`
 * - positions/payments inside `body` instead of top-level `transactions`
 * - no `openUserUuid`
 * Kept here for parsing old V1/inventories responses.
 */
export interface DocumentLegacy {
  id: string
  uuid?: string
  shop_id?: string
  store_id?: string
  storeUuid?: string
  type: LegacyDocumentType
  extras?: Record<string, unknown>
  number: number
  closeDate: string
  close_date?: string
  time_zone_offset?: number
  session_id: string
  session_number: number
  close_user_id: string
  /** Not documented in current V2; legacy only. */
  openUserUuid?: string
  device_id: string
  user_id: string
  version?: string
  counterparties?: CounterpartyLegacy[]
  body: DocumentBodyLegacy
  transactions: TransactionLegacy[]
}

/** Legacy V1 transaction. Not present in current V2 document schema. */
export interface TransactionLegacy {
  total: number
  userUuid: string
  type:
    | 'PAYMENT'
    | 'REFUND'
    | 'REGISTER_POSITION'
    | 'CASH_OUTCOME'
    | 'FPRINT_Z_REPORT'
    | 'CASH_INCOME'
  paymentType: string
  sum: number
  commodityUuid: string
  paymentCategoryId: number
  price: number
  costPrice: number
  quantity: number
  commodityName: string
  cash: number
  closeDate: string
  creationDate: string
}

export interface SalesData {
  transactions: TransactionLegacy[]
}

export interface PaymentTypeLegacy {
  CARD?: string
  ADVANCE: string
  CASH: string
  COUNTEROFFER: string
  CREDIT: string
  ELECTRON: string
  UNKNOWN: string
}

export interface ShopUuidName {
  uuid: string
  name: string
}

/** App-level DTOs, not official Evotor API response schemas. */
export interface PaymentInfo {
  paymentType: string
  sum: number
}

export interface TransactionSale {
  productName: string
  quantity: number
  price: number
  costPrice: number
  sum: number
}

export interface SalesInfo {
  type: 'SALE' | 'PAYBACK'
  shopName: string
  closeDate: string
  employeeName: string
  paymentData: PaymentInfo[]
  transactions: TransactionSale[]
}

export interface IndexDocument {
  closeDate: string
  number: number
  openUserUuid: string
  shop_id: string
  type: LegacyDocumentType
  transactions: TransactionLegacy[]
}

export interface ShopQuery {
  shopId: string
  since: string
  until: string
}

export interface SalesSummary {
  [productUuid: string]: number
}

export interface SalesStats {
  totalSum: number
  quantityByProduct: Record<string, number>
}

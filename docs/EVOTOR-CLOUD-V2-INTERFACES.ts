/**
 * Evotor Cloud API — verified interfaces against official documentation.
 *
 * Sources checked:
 * - GET /employees: https://developer.evotor.ru/docs/rest_employees.html
 * - GET /stores: https://developer.evotor.ru/docs/rest_stores.html
 * - GET /stores/{store-id}/products: https://developer.evotor.ru/docs/rest_api_get_store_products.html
 * - GET /stores/{store-id}/documents: https://developer.evotor.ru/docs/rest_api_get_store_documents.html
 * - Document schemas: https://developer.evotor.ru/docs/rest_api_scheme_documents.html
 *
 * Important: current Cloud API is V2. It uses snake_case for document fields
 * (close_date, store_id, close_user_id, time_zone_offset) and puts positions,
 * payments, discounts and fiscal data inside `body`, NOT top-level `transactions`.
 * Old camelCase `transactions`-shape belongs to the legacy V1/inventories API.
 */

export type EvotorRole = 'ADMIN' | 'CASHIER' | 'MANUAL'

export interface Paging {
  /** Absent/empty object on the last page. */
  next_cursor?: string
}

export interface Employee {
  id: string
  name: string
  last_name?: string
  patronymic_name?: string
  /** Present in GET /employees example ("Кассир"), although omitted from the field list in the docs. */
  position?: string
  phone?: number
  stores: string[]
  role: EvotorRole
  role_id: string
  user_id: string
  created_at: string
  updated_at: string
}

export interface EmployeesResponse {
  items: Employee[]
  paging: Paging
}

export interface Shop {
  id: string
  name: string
  address?: string
  user_id: string
  created_at: string
  updated_at: string
}

export interface ShopsResponse {
  items: Shop[]
  paging: Paging
}

export type EvotorTax =
  | 'NO_VAT'
  | 'VAT_0'
  | 'VAT_10'
  | 'VAT_10_110'
  | 'VAT_18'
  | 'VAT_18_118'
  | 'VAT_5'
  | 'VAT_5_105'
  | 'VAT_7'
  | 'VAT_7_107'
  | 'VAT_22'
  | 'VAT_22_122'

export interface Product {
  type: string
  name: string
  code?: string
  price: number
  measure_name: string
  is_excisable?: boolean
  is_age_limited?: boolean
  tax: EvotorTax | string
  allow_to_sell: boolean
  description?: string
  article_number?: string
  parent_id?: string
  /** Present in GET /products response example. */
  barcodes?: string[]
  id: string
  store_id: string
  user_id: string
  created_at: string
  updated_at: string
}

export interface ProductsResponse {
  items: Product[]
  paging: Paging
}

/** Official document type union from the current documentation. */
export type EvotorDocumentType =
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

export type EvotorPaymentType =
  | 'UNKNOWN'
  | 'CASH'
  | 'ELECTRON'
  | 'ADVANCE'
  | 'CREDIT'
  | 'COUNTEROFFER'

export interface CounterpartyRoleProperties {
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

export interface Counterparty {
  id?: string
  /** Required by the document schema. */
  index: number
  full_name?: string
  inn?: string
  kpp?: string
  phones?: string[]
  addresses?: string[]
  role: 'AGENT' | 'SUBAGENT' | 'PRINCIPAL' | 'TRANSACTION_OPERATOR'
  role_properties?: CounterpartyRoleProperties
}

export interface ExtraKey {
  identity: string
  app_id: string
  description: string
}

/** V2 document positions wrap each extra key in `extra_key`. */
export interface ExtraKeyEnvelope {
  extra_key: ExtraKey
}

export interface TaxAmount {
  type: EvotorTax | string
  sum?: number
  result_sum?: number
}

export interface Discount {
  discount_type: 'SUM' | 'PERC'
  discount_sum: number
  discount_percent?: number
  discount_price?: number
  coupon?: string
}

export interface AttributesChoice {
  attribute_id: string
  attribute_name: string
  choice_id: string
  choice_value: string
}

export interface SettlementMethod {
  type: string
}

export interface PaymentPart {
  print_group_id?: string
  part_sum: number
  change?: number
}

export interface Payment {
  id: string
  type: EvotorPaymentType | string
  sum: number
  driver_info?: {
    app_id?: string
    name?: string
  }
  cashless_info?: {
    method?: string
    description?: string
    uuid?: string
    app_info?: {
      name?: string
    }
  }
  app_payment?: {
    app_id?: string
    name?: string
  }
  merchant_info?: {
    number?: string
    english_name?: string
    category_code?: string
  }
  bank_info?: {
    name?: string
  }
  app_info?: {
    name?: string
  }
  parts?: PaymentPart[]
}

/** In SELL/PAYBACK body.payments items are wrapped as `{ payment: Payment }`. */
export interface PaymentEnvelope {
  payment: Payment
}

export interface Position {
  product_id?: string
  parent_id?: string
  product_name?: string | null
  product_type?: string
  measure_name?: string | null
  quantity: number
  initial_quantity?: number
  quantityInPackage?: number
  mark?: string | null
  alcohol_by_volume?: number
  alcohol_product_kind_code?: number
  tare_volume?: number
  settlement_method?: SettlementMethod
  code?: string
  id?: number
  uuid?: string
  price: number
  cost_price?: number
  result_price?: number
  sum?: number
  result_sum: number
  tax?: TaxAmount
  doc_distributed_discount?: Discount
  position_discount?: Discount
  extra_keys?: ExtraKeyEnvelope[]
  attributes_choices?: AttributesChoice[]
  agent_requisites?: {
    counterparty_indexes?: number[]
    operation_description?: string
  }
  print_group_id?: string
  splitted_positions?: unknown[]
  sub_positions?: Position[]
}

export interface DocumentDiscountEnvelope {
  doc_discount: Discount
}

export interface PrintGroup {
  id: string
  type?: string
  org_name?: string
  org_inn?: string
  org_address?: string
  taxation_system?: string
}

export interface PrintGroupEnvelope {
  print_group: PrintGroup
}

export interface ReceiptPositionResult {
  receipt_number?: number
  document_number?: number
  session_number?: number
  receipt_date?: string
  fiscal_sign_doc_number?: string
  fiscal_document_number?: number | null
  fn_serial_number?: string | null
  kkt_serial_number?: string
  kkt_reg_number?: string
  print_group_id?: string
  check_sum?: number
}

export interface OpenSessionBody {}

export interface PosOpenSessionBody {
  session_number: number
  receipt_number: number
  document_number: number
}

export interface CloseSessionBody {
  revenue: number
  total: number
}

export interface CashIncomeBody {
  session_number: number
  document_number: number
  receipt_number: number
  receipt_date: string
  fiscal_document_number?: number | null
  kkt_reg_number?: string
  kkt_serial_number?: string
  fiscal_sign_doc_number?: string | null
  fn_serial_number?: string | null
  description?: string | null
  sum: number
  contributor?: string
}

export interface CashOutcomeBody {
  session_number: number
  document_number: number
  receipt_number: number
  receipt_date: string
  fiscal_document_number?: number | null
  kkt_reg_number?: string
  kkt_serial_number?: string
  fiscal_sign_doc_number?: string | null
  fn_serial_number?: string | null
  description?: string | null
  sum: number
  payment_category_name?: string | null
  payment_category_id?: number | null
  receiver?: string | null
}

export interface SellBody {
  positions: Position[]
  payments: PaymentEnvelope[]
  result_sum: number
  sum?: number
  doc_discounts?: DocumentDiscountEnvelope[]
  receiptFromInternet?: boolean
  print_groups?: PrintGroupEnvelope[]
  customer_email?: string
  customer_phone?: number
  pos_print_results?: ReceiptPositionResult[]
  settlement_type?: string
}

export interface PaybackBody extends SellBody {
  base_document_id?: string
  base_document_number?: number
}

export interface CorrectionBody {
  positions: Position[]
  /** CORRECTION example uses direct Payment objects (not wrapped in `payment`). */
  payments: Array<Payment | PaymentEnvelope>
  result_sum: number
  sum?: number
  doc_discounts?: Array<DocumentDiscountEnvelope | Discount>
  print_groups?: PrintGroup[]
  pos_print_results?: ReceiptPositionResult[]
  reason?: string
  type?: 'INDEPENDENT' | 'REQUIREMENT' | string
  target?: 'SELL' | 'BUY' | 'RETURN' | string
  taxation_system?: string
  payment_type?: 'CASH' | 'ELECTRON' | string
  tax_type?: EvotorTax | string
  settlement_type?:
    | 'CORRECTION_INCOME'
    | 'CORRECTION_OUTCOME'
    | 'CORRECTION_RETURN_INCOME'
    | 'CORRECTION_RETURN_OUTCOME'
    | string
  document_timestamp?: number
  document_number?: string
}

/** Inventory document body; fields differ per document type. */
export interface InventoryBody {
  positions?: Position[]
  [key: string]: unknown
}

export type DocumentBody =
  | OpenSessionBody
  | PosOpenSessionBody
  | CloseSessionBody
  | CashIncomeBody
  | CashOutcomeBody
  | SellBody
  | PaybackBody
  | CorrectionBody
  | InventoryBody
  | Record<string, unknown>

/**
 * Cloud API V2 document.
 * Note: V2 has `id`, not `uuid`; date is `close_date`, not `closeDate`;
 * `store_id` is the V2 store identifier; positions/payments live in `body`.
 */
export interface Document {
  type: EvotorDocumentType
  id: string
  extras?: Record<string, unknown>
  number: number
  close_date: string
  time_zone_offset: number
  session_id: string
  session_number: number
  close_user_id: string
  device_id: string
  store_id: string
  user_id: string
  version?: 'V2' | string
  counterparties?: Counterparty[]
  body: DocumentBody
}

export interface DocumentsResponse {
  items: Document[]
  paging: Paging
}

/** Internal/app-level DTOs from the old codebase; they are not Evotor API schemas. */
export interface PaymentInfo {
  paymentType: EvotorPaymentType | string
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

export interface SalesSummary {
  [productUuid: string]: number
}

export interface ShopQuery {
  shopId: string
  since: string
  until: string
}

export interface SalesStats {
  totalSum: number
  quantityByProduct: Record<string, number>
}

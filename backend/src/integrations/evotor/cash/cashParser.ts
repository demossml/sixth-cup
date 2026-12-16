/**
 * Нормализация кассовых документов Evotor Cloud (v1/v2) в cash_* модель.
 * Чистый модуль: не читает БД и не делает сетевых вызовов.
 */
import { localParts } from '../../../modules/admin/analyticsV2/time'
import { effectiveSalesType, isOpenSessionType, rawDocumentType } from '../documentTypes'

export const CASH_DOC_TYPES = new Set(['OPEN_SESSION', 'POS_OPEN_SESSION', 'CLOSE_SESSION', 'CASH_INCOME', 'CASH_OUTCOME'])
export const BUSINESS_CASH_TYPES = new Set(['SELL', 'PAYBACK'])

export type PaymentMethod = 'cash' | 'card' | 'sbp' | 'other' | 'unknown'
export type CashDocType = 'SELL' | 'PAYBACK' | 'CASH_INCOME' | 'CASH_OUTCOME' | 'OPEN_SESSION' | 'CLOSE_SESSION'

export type CashPayment = {
  lineNo: number
  method: PaymentMethod
  systemCode: string | null
  systemName: string | null
  amountKop: number
}

export type ParsedShiftPatch = {
  openedAt?: number
  openedByUuid?: string | null
  openedByCode?: number | null
  closedAt?: number
  closedByUuid?: string | null
  closedByCode?: number | null
  revenueKop?: number
  cashCloseKop?: number
  status?: 'OPEN' | 'CLOSED'
}

export type ParsedCashOperation = {
  docId: string
  type: CashDocType
  sessionId: string | null
  sessionNumber: string | null
  deviceUuid: string | null
  occurredAt: number
  localDay: string
  localHour: number
  employeeUuid: string | null
  employeeCode: number | null
  totalKop: number
  cashKop: number
  cardKop: number
  otherKop: number
  unknownKop: number
  payments: CashPayment[]
  categoryId: number | null
  categoryName: string | null
  receiver: string | null
  fiscalDocumentNumber: string | null
  baseDocId: string | null
  shift?: ParsedShiftPatch
}

export type ParseOptions = {
  timezone: string
  dayStartHour?: number
  scale?: 'rub' | 'kopecks' | 'auto'
  now?: number
}

type Obj = Record<string, unknown>

function obj(value: unknown): Obj | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : null
}

function str(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const v = value.trim()
  return v ? v : null
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.replace(',', '.'))
    return Number.isFinite(n) ? n : null
  }
  return null
}

function int(value: unknown): number | null {
  const n = num(value)
  return n == null ? null : Math.trunc(n)
}

function dateMs(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 1e12 ? value : value * 1000
  if (typeof value === 'string' && value.trim()) {
    const normalized = value.trim().replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
    const t = Date.parse(normalized)
    if (Number.isFinite(t)) return t
  }
  return fallback
}

function txList(doc: Obj): Obj[] {
  const raw = doc.transactions ?? doc.transaction
  let list: Obj[] = []
  if (Array.isArray(raw)) list = raw.map(obj).filter((x): x is Obj => !!x)
  else if (raw && typeof raw === 'object') list = [raw as Obj]
  if (!list.length) {
    const body = obj(doc.body)
    const positions = body?.positions
    if (Array.isArray(positions)) list = positions.map(obj).filter((x): x is Obj => !!x)
    else if (Array.isArray(doc.items)) list = doc.items.map(obj).filter((x): x is Obj => !!x)
  }
  return list
}
function paymentTxList(doc: Obj): Obj[] {
  const direct = txList(doc).filter((tx) => ['PAYMENT', 'REFUND', 'REGISTER_BILLS'].includes(String(tx.type ?? tx.transactionType ?? '').toUpperCase()))
  if (direct.length) return direct
  const body = obj(doc.body)
  const raw = body?.payments
  if (!Array.isArray(raw)) return []
  return raw.map((x) => {
    const row = obj(x)
    return obj(row?.payment) ?? row
  }).filter((x): x is Obj => !!x)
}

function moneyFactor(scale: ParseOptions['scale'], txs: Obj[]): number {
  if (scale === 'kopecks') return 1
  if (scale === 'rub') return 100
  for (const tx of txs) {
    const hasProduct = tx.commodityUuid != null || tx.productUuid != null || tx.product_id != null || tx.productId != null
    const t = String(tx.type ?? '').toUpperCase()
    if (t !== 'REGISTER_POSITION' && t !== 'POSITION' && !hasProduct) continue
    const p = num(tx.price ?? tx.resultPrice ?? tx.result_price) ?? 0
    if (p >= 1000) return 1
  }
  // Cloud v1 documents без позиций обычно в рублях; явный store.money_scale главнее.
  return 100
}

function kop(value: number | null, factor: number): number {
  return value == null ? 0 : Math.round(value * factor)
}

/** Нормализация способа оплаты: неизвестное никогда не считаем наличными. */
export function normalizePaymentMethod(tx: Obj): PaymentMethod {
  const parts = [
    tx.paymentSource, tx.payment_source, tx.paymentType, tx.payment_type,
    tx.paymentMethod, tx.payment_method, tx.paymentSystem, tx.payment_system,
    tx.paymentCategory, tx.payment_category, tx.systemCode, tx.system_code,
    tx.systemName, tx.system_name, tx.name, tx.description, tx.type, tx.typeName, tx.type_name,
  ].map((x) => String(x ?? '').toLowerCase()).join(' ')
  if (/(pay_cash|налич|^cash\b|\bcash\b)/i.test(parts) && !/(cashback|кэшбэк)/i.test(parts)) return 'cash'
  if (/(pay_card|card|карт|acquiring|эквайр|банков|electron)/i.test(parts)) return 'card'
  if (/(sbp|сбп|\bqr\b)/i.test(parts)) return 'sbp'
  if (/(pay_cashback|кэшбэк)/i.test(parts)) return 'cash'
  return parts.trim() ? 'other' : 'unknown'
}

function paymentSystem(tx: Obj): { code: string | null; name: string | null } {
  const code = str(tx.paymentSystem ?? tx.payment_system ?? tx.systemCode ?? tx.system_code ?? tx.paymentType ?? tx.payment_type ?? tx.paymentSource ?? tx.type)
  const name = str(tx.systemName ?? tx.system_name ?? tx.paymentCategory ?? tx.payment_category ?? tx.name)
  return { code, name: name ?? code }
}

function addUnknownPayment(payments: CashPayment[], amountKop: number, existingLine: number): void {
  if (amountKop === 0) return
  payments.push({ lineNo: existingLine, method: 'unknown', systemCode: null, systemName: null, amountKop })
}

export function parseCashDocument(doc: Obj, opts: ParseOptions): ParsedCashOperation | null {
  const docId = str(doc.uuid ?? doc.id ?? doc.docId)
  const typeRaw = rawDocumentType(doc)
  if (!docId || !typeRaw) return null
  const saleType = effectiveSalesType(doc)
  if (!CASH_DOC_TYPES.has(typeRaw) && !BUSINESS_CASH_TYPES.has(typeRaw) && !saleType) return null
  const type: CashDocType = isOpenSessionType(typeRaw) ? 'OPEN_SESSION' : (saleType ?? typeRaw as CashDocType)
  const body = obj(doc.body) ?? {}
  const now = opts.now ?? Date.now()
  const occurredAt = type === 'OPEN_SESSION'
    ? dateMs(doc.openDate ?? doc.open_date ?? doc.closeDate ?? doc.close_date, now)
    : dateMs(doc.closeDate ?? doc.close_date ?? doc.closeDate ?? doc.close_date ?? doc.openDate ?? doc.open_date, now)
  const lp = localParts(occurredAt, opts.timezone || 'Europe/Moscow', opts.dayStartHour ?? 0)
  const sessionId = str(doc.sessionUUID ?? doc.sessionId ?? doc.session_id)
  const sessionNoRaw = doc.sessionNumber ?? doc.session_number ?? body?.session_number
  const sessionNumber = str(sessionNoRaw) ?? (num(sessionNoRaw) != null ? String(Math.trunc(num(sessionNoRaw)!)) : null)
  const deviceUuid = str(doc.deviceUuid ?? doc.deviceId ?? doc.device_id)

  const txs = txList(doc)
  const factor = moneyFactor(opts.scale, txs)

  if (type === 'OPEN_SESSION' || type === 'CLOSE_SESSION') {
    const openUuid = str(doc.openUserUuid ?? doc.openUserUUID ?? doc.openUserId ?? doc.open_user_uuid ?? doc.open_user_id)
    const closeUuid = str(doc.closeUserUuid ?? doc.closeUserUUID ?? doc.closeUserId ?? doc.close_user_uuid ?? doc.close_user_id)
    const openCode = int(doc.openUserCode ?? doc.open_user_code)
    const closeCode = int(doc.closeUserCode ?? doc.close_user_code)
    const revenue = num(body.revenue ?? doc.revenue)
    const total = num(body.total ?? doc.total ?? body.cash ?? doc.cash)
    const shift: ParsedShiftPatch = type === 'OPEN_SESSION'
      ? { openedAt: occurredAt, openedByUuid: openUuid, openedByCode: openCode, status: 'OPEN' }
      : {
          closedAt: occurredAt, closedByUuid: closeUuid, closedByCode: closeCode, status: 'CLOSED',
          revenueKop: kop(revenue, factor), cashCloseKop: kop(total, factor),
        }
    return {
      docId, type, sessionId, sessionNumber, deviceUuid, occurredAt,
      localDay: lp.day, localHour: lp.hour,
      employeeUuid: type === 'OPEN_SESSION' ? openUuid : closeUuid,
      employeeCode: type === 'OPEN_SESSION' ? openCode : closeCode,
      totalKop: 0, cashKop: 0, cardKop: 0, otherKop: 0, unknownKop: 0,
      payments: [], categoryId: null, categoryName: null, receiver: null,
      fiscalDocumentNumber: str(body.fiscalDocumentNumber ?? doc.fiscalDocumentNumber) ?? null,
      baseDocId: null, shift,
    }
  }

  if (type === 'CASH_INCOME' || type === 'CASH_OUTCOME') {
    const raw = num(body.sum ?? doc.sum ?? doc.closeResultSum) ?? 0
    const sign = type === 'CASH_OUTCOME' ? -1 : 1
    const amount = sign * Math.abs(kop(raw, factor))
    const categoryName = str(body.paymentCategoryName ?? doc.paymentCategoryName)
    const categoryId = int(body.paymentCategoryId ?? doc.paymentCategoryId)
    const receiver = str(body.receiver ?? doc.receiver)
    const fiscal = str(body.fiscalDocumentNumber ?? doc.fiscalDocumentNumber)
    const payments: CashPayment[] = amount === 0 ? [] : [{
      lineNo: 0, method: 'cash', systemCode: 'CASH_MOVEMENT', systemName: categoryName ?? 'Движение наличных', amountKop: amount,
    }]
    return {
      docId, type, sessionId, sessionNumber, deviceUuid, occurredAt,
      localDay: lp.day, localHour: lp.hour,
      employeeUuid: str(doc.closeUserUuid ?? doc.closeUserId ?? doc.openUserUuid ?? doc.openUserId),
      employeeCode: int(doc.closeUserCode ?? doc.openUserCode),
      totalKop: amount, cashKop: amount, cardKop: 0, otherKop: 0, unknownKop: 0,
      payments, categoryId, categoryName, receiver,
      fiscalDocumentNumber: fiscal, baseDocId: null,
    }
  }

  // SELL / PAYBACK: cash_operations + cash_payments.
  const sign = type === 'PAYBACK' ? -1 : 1
  const explicitTotal = num(
    doc.closeResultSum ?? doc.close_result_sum ?? doc.result_sum ?? doc.resultSum ??
    body.result_sum ?? body.resultSum ?? doc.closeSum ?? doc.close_sum ?? body.closeSum ?? body.sum ?? doc.sum,
  )
  const totalRaw = explicitTotal ?? 0
  const totalKop = sign * Math.abs(kop(totalRaw, factor))
  const payments: CashPayment[] = []
  let line = 0
  for (const tx of paymentTxList(doc)) {
    const t = String(tx.type ?? tx.transactionType ?? '').toUpperCase()
    if (t === 'REGISTER_POSITION' || t === 'POSITION') continue
    const amount = Math.abs(kop(num(tx.sum ?? tx.amount ?? tx.resultSum ?? tx.result_sum ?? tx.closeSum) ?? 0, factor))
    if (amount === 0) continue
    const sys = paymentSystem(tx)
    payments.push({
      lineNo: line++, method: normalizePaymentMethod(tx),
      systemCode: sys.code, systemName: sys.name,
      amountKop: sign * amount,
    })
  }
  if (!payments.length) {
    addUnknownPayment(payments, totalKop, 0)
  } else {
    const known = payments.reduce((s, p) => s + p.amountKop, 0)
    if (Math.abs(totalKop - known) > 0) addUnknownPayment(payments, totalKop - known, line)
  }
  const sumBy = (m: PaymentMethod) => payments.filter((p) => p.method === m).reduce((s, p) => s + p.amountKop, 0)
  const known = sumBy('cash') + sumBy('card') + sumBy('other')
  const unknown = sumBy('unknown') + (totalKop - known - sumBy('unknown'))
  const fiscal = str(doc.fiscalDocumentNumber ?? body.fiscalDocumentNumber)
  const baseDocId = str(
    doc.baseDocumentUUID ?? doc.baseDocumentUuid ?? doc.baseDocumentId ?? doc.base_document_uuid ??
    body.baseDocumentUUID ?? body.baseDocumentUuid ?? body.baseDocumentId ?? body.base_document_id,
  )
  const employeeUuid = str(doc.closeUserUuid ?? doc.closeUserId ?? doc.close_user_id ?? doc.openUserUuid ?? doc.openUserId ?? doc.open_user_uuid ?? doc.open_user_id)
  const employeeCode = int(doc.closeUserCode ?? doc.close_user_code ?? doc.openUserCode ?? doc.open_user_code)
  return {
    docId, type, sessionId, sessionNumber, deviceUuid, occurredAt,
    localDay: lp.day, localHour: lp.hour,
    employeeUuid, employeeCode,
    totalKop,
    cashKop: sumBy('cash'),
    cardKop: sumBy('card'),
    otherKop: sumBy('other') + sumBy('sbp'),
    unknownKop: unknown,
    payments, categoryId: null, categoryName: null, receiver: null,
    fiscalDocumentNumber: fiscal, baseDocId,
  }
}

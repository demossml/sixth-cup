import type Database from 'better-sqlite3'
import { verifyServerToken } from '../../../lib/crypto'
import { normalizeCardCode } from '../../../modules/loyalty/proof'
import { cashbackOf, freeEarned } from '../../../modules/loyalty/rules'
import { earnKopecks, effectiveEarnBps } from '../../../modules/loyalty/settings'
import { config } from '../../../config'
import { consumeReservation } from '../../../modules/loyalty/reservations'
import { bindQueueNumber } from '../../../modules/queue/numbers'
import { extractScRaw } from '../loyaltyExtras'
import { grantVoucherOnce, todayDay } from '../../../modules/vouchers/service'
import { log } from '../../../lib/logBuffer'

type Tx = Record<string, unknown>

type ScClaim = {
  v: number
  c?: string
  q?: number
  op?: string
  free?: number
  cb?: number
  ts?: number
  kind?: 'token' | 'code'
  /** order_id из queue_numbers: канонический ключ связи чека с публичным номером (НЕ id предзаказа). */
  ord?: string
  /** id предзаказа (uuid) — канон для льгот предзаказа. Пишет актуальная касса. */
  preorder?: string
  /** public_order_number строкой — только для логов, не источник истины. */
  qn?: string
  /** id ваучера из таблицы vouchers, который касса применяет к чеку. */
  voucherId?: number
}

function obj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function number(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.replace(',', '.').trim())
    return Number.isFinite(n) ? n : 0
  }
  return 0
}

function transactions(doc: Record<string, unknown>): Tx[] {
  const tx = doc.transactions
  if (Array.isArray(tx) && tx.length) return tx.filter((x): x is Tx => Boolean(obj(x)))
  const body = obj(doc.body)
  const positions = body?.positions
  if (Array.isArray(positions) && positions.length) return positions.filter((x): x is Tx => Boolean(obj(x)))
  if (Array.isArray(tx)) return tx.filter((x): x is Tx => Boolean(obj(x)))
  return []
}

function productUuid(tx: Tx): string | null {
  // Evotor Cloud V1 REGISTER_POSITION: commodityUuid (confirmed on live API 2026-10-09).
  const value =
    tx.commodityUuid ??
    tx.commodity_uuid ??
    tx.productUuid ??
    tx.product_uuid ??
    tx.productId ??
    tx.product_id ??
    tx.code
  return typeof value === 'string' && value ? value : null
}

function qty(tx: Tx): number {
  return Math.max(0, number(tx.quantity ?? tx.qty ?? 0))
}

/** Явный масштаб денег точки (P1-5): `rub` / `kopecks` / `auto` (эвристика). */
export function moneyScaleForStore(db: Database.Database, storeUuid: string): 'rub' | 'kopecks' | 'auto' {
  try {
    const row = db
      .prepare(
        `SELECT s.money_scale AS scale
           FROM evotor_stores e JOIN stores s ON s.id = e.local_store_id
          WHERE e.store_uuid = ?`,
      )
      .get(storeUuid) as { scale: string | null } | undefined
    const v = String(row?.scale ?? 'auto')
    return v === 'rub' || v === 'kopecks' ? v : 'auto'
  } catch {
    return 'auto'
  }
}

/**
 * Позиции продажи в чеке. Один фильтр на весь контур (лояльность, склад, отчётные продажи):
 * если он изменится, суммы и списание поменяются синхронно.
 */
export function positionsOf(txs: Tx[]): Tx[] {
  return txs.filter((tx) => {
    const t = String(tx.type ?? '')
    return t === 'REGISTER_POSITION' || t === 'POSITION' || productUuid(tx) != null
  })
}

/**
 * Деньги документа уже в копейках?
 *
 * Evotor money scale is store-dependent:
 * - cloud / some stores: price=15000 for 150.00 RUB (already kopecks)
 * - some physical stores: price=150 for 150 RUB (rubles)
 * Detect by REGISTER_POSITION unit price: >= 1000 ⇒ already kopecks.
 * Явная настройка точки (`moneyScaleForStore`) главнее эвристики.
 */
export function docUsesKopecks(positions: Tx[], scale: 'rub' | 'kopecks' | 'auto' = 'auto'): boolean {
  if (scale === 'kopecks') return true
  if (scale === 'rub') return false
  const unitPrices = positions.map((tx) => number(tx.price ?? tx.resultPrice ?? tx.result_price)).filter((p) => p > 0)
  return unitPrices.some((p) => p >= 1000)
}

/**
 * Сумма одной позиции в копейках тем же масштабом, что и весь чек.
 * Нужна отчётам продаж (`sales_lines`): считать масштаб по-своему нельзя — получится «выручка ×100».
 */
export function positionSumKopecks(tx: Tx, alreadyKopecks: boolean): number {
  const raw = number(tx.resultSum ?? tx.result_sum ?? tx.sum ?? 0)
  const sum = raw > 0
    ? raw
    : number(tx.price ?? tx.resultPrice ?? tx.result_price) * number(tx.quantity ?? tx.qty ?? 0)
  return Math.round(alreadyKopecks ? sum : sum * 100)
}

/** Название позиции для снимка `sales_lines.name_snapshot`. */
export function positionName(tx: Tx): string | null {
  const value = tx.commodityName ?? tx.commodity_name ?? tx.productName ?? tx.product_name ?? tx.name
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function amountKopecks(doc: Record<string, unknown>, txs: Tx[], scale: 'rub' | 'kopecks' | 'auto' = 'auto'): number {
  const positions = positionsOf(txs)
  const alreadyKopecks = docUsesKopecks(positions, scale)

  const body = obj(doc.body)
  const candidates = [
    doc.closeResultSum, doc.close_result_sum, doc.result_sum, doc.resultSum,
    doc.closeSum, doc.close_sum, body?.closeResultSum, body?.closeSum,
    body?.result_sum, body?.resultSum, body?.sum, doc.sum,
  ]
  for (const value of candidates) {
    const n = number(value)
    if (n > 0) return Math.round(alreadyKopecks ? n : n * 100)
  }
  const posSum = positions.reduce(
    (sum, tx) => sum + number(tx.resultSum ?? tx.result_sum ?? tx.sum ?? 0),
    0,
  )
  if (posSum > 0) return Math.round(alreadyKopecks ? posSum : posSum * 100)
  return 0
}


/** Evotor Cloud documents use `uuid`; some payloads use `id`. */
function documentIdOf(doc: Record<string, unknown>): string | null {
  const id = doc.uuid ?? doc.id
  return typeof id === 'string' && id ? id : null
}

/** Базовый чек для PAYBACK: инвойс Эвотора кладёт его в разных формах (см. облачный API). */
function baseDocumentIdOf(doc: Record<string, unknown>): string {
  const body = obj(doc.body)
  return String(
    doc.baseDocumentUUID ?? doc.base_document_uuid ?? body?.baseDocumentUUID ?? body?.base_document_uuid ?? body?.base_document_id ?? body?.baseDocumentId ?? doc.baseDocumentId ?? '',
  ).trim()
}

/**
 * `ord`/`qn` — необязательная связка с публичным номером заказа (см. modules/queue/numbers.ts).
 * Старые чеки без этих полей обрабатываются как раньше: отсутствие — не ошибка.
 */
function queueRefOf(sc: Record<string, unknown>): { ord?: string; qn?: string } {
  const ord = typeof sc.ord === 'string' ? sc.ord.trim().slice(0, 64) : ''
  const qn = typeof sc.qn === 'string' ? sc.qn.trim().slice(0, 8) : ''
  return { ...(ord ? { ord } : {}), ...(qn ? { qn } : {}) }
}

function getSc(doc: Record<string, unknown>): ScClaim | null {
  const raw = extractScRaw(doc.extras)
  const sc = typeof raw === 'string' ? (() => { try { return JSON.parse(raw) } catch { return null } })() : obj(raw)
  const hasCard = typeof sc?.c === 'string' && sc.c.trim().length > 0
  const hasPreorder = typeof sc?.preorder === 'string' && sc.preorder.trim().length > 0
  if (!sc || typeof sc.v !== 'number' || sc.v < 2 || (!hasCard && !hasPreorder)) return null
  // Trim/normalize: пустые значения отбрасываем совсем, чтобы не тащить мусор в логи.
  const out = { ...(sc as unknown as ScClaim) }
  const ref = queueRefOf(sc)
  if (ref.ord) out.ord = ref.ord
  else delete out.ord
  if (ref.qn) out.qn = ref.qn
  else delete out.qn
  // Ваучер: только положительный целый id, иначе считаем, что его нет.
  const vid = Number(sc.voucherId)
  if (Number.isInteger(vid) && vid > 0) out.voucherId = vid
  else delete out.voucherId
  return out
}

/** Похоже ли значение на uuid заказа: 8-4-4-4-12 (или любой длинный uuid-подобный id). */
export function looksLikeOrderId(value: unknown): boolean {
  const s = String(value ?? '').trim()
  if (s.length < 16 || s.length > 64) return false
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
}

/**
 * id предзаказа из `sc`: канон — `preorder` (так пишет актуальная касса).
 *
 * `ord` — это id очереди (`queue_numbers`), а не заказ: раньше сервер искал льготу по нему
 * и мог списать чужой бонус. Поэтому fallback на `ord` только если значение похоже на uuid
 * И такой заказ реально существует; в этом случае пишем предупреждение об устаревшем поле.
 */
function localStoreIdForEvotor(db: Database.Database, storeUuid?: string | null): number | null {
  if (!storeUuid) return null
  try {
    const row = db.prepare('SELECT local_store_id AS id FROM evotor_stores WHERE store_uuid=? LIMIT 1').get(storeUuid) as { id: number } | undefined
    return row?.id ?? null
  } catch {
    return null
  }
}

export function resolvePreorderId(
  db: Database.Database,
  sc: { preorder?: unknown; ord?: unknown },
  storeUuid?: string | null,
): { orderId: string | null; legacy: boolean } {
  const canon = typeof sc.preorder === 'string' ? sc.preorder.trim() : ''
  const localStoreId = localStoreIdForEvotor(db, storeUuid)
  const valid = (id: string): boolean => {
    try {
      const row = db.prepare('SELECT store_id, status FROM preorders WHERE id=?').get(id) as { store_id: number; status: string } | undefined
      if (!row) return false
      if (storeUuid) {
        if (localStoreId == null || Number(row.store_id) !== localStoreId) {
          log.warn('sc.preorder: store mismatch', { preorder: id.slice(0, 12) })
          return false
        }
      }
      return ['accepted', 'cooking', 'ready'].includes(String(row.status))
    } catch {
      return false
    }
  }
  if (canon && valid(canon)) return { orderId: canon, legacy: false }
  if (canon) {
    log.warn('sc.preorder: order not found or invalid', { preorder: canon.slice(0, 12) })
    return { orderId: null, legacy: false }
  }
  const ord = typeof sc.ord === 'string' ? sc.ord.trim() : ''
  if (ord && looksLikeOrderId(ord) && valid(ord)) {
    log.warn('sc.ord with preorder id: legacy field, касса должна писать sc.preorder', { ord: ord.slice(0, 12) })
    return { orderId: ord, legacy: true }
  }
  return { orderId: null, legacy: false }
}

/**
 * Льготы предзаказа по id заказа (`sc.preorder`): касса не считает скидку сама, она берёт готовый набор из заказа.
 * `null` — заказа нет/бонуса не было → поведение прежнее (claims из sc, op из sc.op).
 */
function preorderBenefitOf(
  db: Database.Database,
  orderId: string | null | undefined,
  storeUuid?: string | null,
): { reservationId: string; free: number; cb: number; voucherId: number } | null {
  if (!orderId) return null
  try {
    const row = db
      .prepare('SELECT reservation_id, benefit_json, store_id, status FROM preorders WHERE id=?')
      .get(String(orderId)) as { reservation_id: string | null; benefit_json: string | null; store_id: number; status: string } | undefined
    if (!row?.reservation_id) return null
    if (!['accepted', 'cooking', 'ready'].includes(String(row.status))) return null
    const localStoreId = localStoreIdForEvotor(db, storeUuid)
    if (storeUuid && (localStoreId == null || Number(row.store_id) !== localStoreId)) return null
    let kind = ''
    let amountRub = 0
    let voucherId = 0
    try {
      const b = JSON.parse(String(row.benefit_json ?? '{}')) as { kind?: string; amountRub?: number; voucherId?: number }
      kind = String(b.kind ?? '')
      amountRub = Number(b.amountRub) || 0
      voucherId = Number(b.voucherId) || 0
    } catch { /* битый json — считаем, что бонуса нет */ }
    return {
      reservationId: String(row.reservation_id),
      free: kind === 'gift' ? 1 : 0,
      cb: kind === 'cashback' ? Math.round(amountRub * 100) : 0,
      voucherId: kind === 'voucher' ? voucherId : 0,
    }
  } catch {
    // Таблицы preorders может не быть в очень старых базах — не ломаем SELL.
    return null
  }
}

function cupsForDocument(db: Database.Database, storeUuid: string, txs: Tx[]): number {
  let cups = 0
  const byEvotor = db.prepare(`
    SELECT p.counts_as_cup AS countsAsCup
    FROM evotor_products ep JOIN products p ON p.id=ep.product_id
    WHERE ep.store_uuid=? AND ep.evotor_uuid=?
  `)
  const byLink = db.prepare(`
    SELECT p.counts_as_cup AS countsAsCup
    FROM product_store_links l JOIN products p ON p.id=l.product_id
    WHERE l.store_uuid=? AND l.evotor_uuid=?
  `)
  for (const tx of txs) {
    const t = String(tx.type ?? '')
    if (t && t !== 'REGISTER_POSITION' && t !== 'POSITION') continue
    const uuid = productUuid(tx)
    if (!uuid) continue
    const row = (byEvotor.get(storeUuid, uuid) as { countsAsCup: number } | undefined)
      ?? (byLink.get(storeUuid, uuid) as { countsAsCup: number } | undefined)
    if (row?.countsAsCup) cups += Math.max(0, Math.floor(qty(tx)))
  }
  return cups
}

/** Pure helpers, exported so tests exercise the real code (not copies). */
export const sellInternals = {
  documentIdOf, productUuid, number, amountKopecks, transactions, getSc, cupsForDocument, qty, baseDocumentIdOf,
  // P02: тот же разбор позиций и денег для отчётных продаж (sales_lines).
  positionsOf, docUsesKopecks, positionSumKopecks, positionName,
}

export function handleSell(db: Database.Database, storeUuid: string, doc: Record<string, unknown>): { processed: boolean; reason?: string } {
  const docId = documentIdOf(doc)
  if (!docId) return { processed: false, reason: 'missing document id' }
  const sc = getSc(doc)
  if (!sc) return { processed: false, reason: 'no loyalty extra' }

  // Номер очереди привязываем до проверки карты: связь чека с номером не должна зависеть
  // от того, распознана карта или нет (ошибка bind влияет только на лог).
  bindQueueRef(sc, doc, docId)
  const preorderRef = resolvePreorderId(db, sc, storeUuid)

  const rawCard = typeof sc.c === 'string' ? sc.c.trim() : ''
  let user: { id: number; card_id: string; card_code: string; cashback_balance: number; invited_by: number | null } | undefined

  // F-01: предзаказ без карты. Сервер сам находит владельца заказа по card_id/guest_user_id,
  // поэтому связь/льгота не теряется, если касса не сканировала карту.
  if (!rawCard) {
    if (!preorderRef.orderId) {
      db.prepare(`INSERT INTO disputes(kind,details,created_at) VALUES(?,?,?)`)
        .run('preorder_invalid', `SELL ${docId}: sc without card and without valid preorder`, Date.now())
      return { processed: false, reason: 'preorder required' }
    }
    const pre = db.prepare('SELECT card_id, guest_user_id FROM preorders WHERE id=?').get(preorderRef.orderId) as
      | { card_id: string | null; guest_user_id: number | null }
      | undefined
    if (pre?.card_id) {
      user = db.prepare('SELECT id, card_id, card_code, cashback_balance, invited_by FROM users WHERE card_id=?').get(pre.card_id) as typeof user
    } else if (pre?.guest_user_id != null) {
      user = db.prepare('SELECT id, card_id, card_code, cashback_balance, invited_by FROM users WHERE id=?').get(pre.guest_user_id) as typeof user
    }
    if (!user) {
      log.info('preorder only without loyalty user', { preorder: preorderRef.orderId.slice(0, 12), doc: docId.slice(0, 8) })
      return { processed: true, reason: 'preorder_only' }
    }
  } else if (rawCard.includes('.')) {
    const card = verifyServerToken(rawCard)
    if (!card || card.t !== 'c' || card.ver !== 2 || typeof card.id !== 'string') {
      db.prepare(`INSERT INTO disputes(kind,details,created_at) VALUES(?,?,?)`)
        .run('bad_card_token', `SELL ${docId}: invalid signed card token`, Date.now())
      return { processed: false, reason: 'invalid signed card token' }
    }
    user = db.prepare('SELECT id, card_id, card_code, cashback_balance, invited_by FROM users WHERE card_id=?')
      .get(card.id) as typeof user
    if (!user) {
      db.prepare(`INSERT INTO disputes(kind,details,created_at) VALUES(?,?,?)`)
        .run('card_not_found', `SELL ${docId}: signed card id not found`, Date.now())
      return { processed: false, reason: 'card not found' }
    }
  } else {
    // Fallback path: human-entered/scanned numeric short code. Leading zeroes are ignored.
    const code = normalizeCardCode(rawCard)
    if (!code) {
      db.prepare(`INSERT INTO disputes(kind,details,created_at) VALUES(?,?,?)`)
        .run('bad_card_code', `SELL ${docId}: card code must contain digits only`, Date.now())
      return { processed: false, reason: 'invalid card code' }
    }
    user = db.prepare(`
      SELECT id, card_id, card_code, cashback_balance, invited_by
      FROM users
      WHERE card_code=? OR CAST(card_code AS INTEGER)=CAST(? AS INTEGER)
      LIMIT 1
    `).get(code, code) as typeof user
    if (!user) {
      db.prepare(`INSERT INTO disputes(kind,details,created_at) VALUES(?,?,?)`)
        .run('card_code_not_found', `SELL ${docId}: unknown card code ${code}`, Date.now())
      return { processed: false, reason: 'card code not found' }
    }
  }

  if (!user) return { processed: false, reason: 'card not found' }

  // 3.6: стоп-лист проверяем и здесь — resolve можно обойти прямым запросом к API.
  if (
    db.prepare('SELECT 1 FROM card_denylist WHERE card_id=? AND released_at IS NULL').get(user.card_id)
  ) {
    db.prepare(`INSERT INTO disputes(kind,details,created_at) VALUES(?,?,?)`)
      .run('card_blocked', `SELL ${docId}: card ${user.card_id} is blocked`, Date.now())
    return { processed: false, reason: 'card blocked' }
  }

  const existing = db.prepare('SELECT 1 FROM loyalty_ops WHERE doc_store=? AND doc_id=?').get(storeUuid, docId)
  if (existing) return { processed: true, reason: 'duplicate' }

  const txs = transactions(doc)
  const cups = cupsForDocument(db, storeUuid, txs)
  const before = db.prepare('SELECT paid_total, free_used, seq FROM cards WHERE user_id=?').get(user.id) as {
    paid_total: number; free_used: number; seq: number
  } | undefined
  if (!before) db.prepare('INSERT OR IGNORE INTO cards(user_id,updated_at) VALUES(?,?)').run(user.id, Date.now())
  const state = (before ?? db.prepare('SELECT paid_total, free_used, seq FROM cards WHERE user_id=?').get(user.id)) as {
    paid_total: number; free_used: number; seq: number
  }
  const freeAvail = Math.max(0, freeEarned(state.paid_total) - state.free_used)
  const amount = amountKopecks(doc, txs, moneyScaleForStore(db, storeUuid))
  const isToken = rawCard.includes('.')
  // Предзаказ: бонус выбран гостем в PWA, резерв уже создан сервером и привязан к заказу.
  // Касса передаёт id заказа в sc.preorder (канон). `sc.ord` — id очереди, не заказ.
  const orderBenefit = preorderBenefitOf(db, preorderRef.orderId, storeUuid)
  const bonusMode = config.loyaltyBonusMode
  // F-08: в bonus-режиме бесплатные чашки отключены на всех слоях.
  let claimedFree = bonusMode ? 0 : (orderBenefit ? orderBenefit.free : Math.max(0, Math.floor(number(sc.free))))
  let claimedCb = orderBenefit ? orderBenefit.cb : Math.max(0, Math.floor(number(sc.cb)))
  // Benefits are only honoured for a signed QR with a server-issued reservation (sc.op or заказ).
  const claimedQ = typeof sc.q === 'number' && Number.isInteger(sc.q) ? sc.q : null
  const sequenceMatches = claimedQ == null || claimedQ > Number(state.seq || 0)
  const reservationOp = orderBenefit?.reservationId ?? sc.op
  const trustedReservation = sequenceMatches && (isToken || Boolean(orderBenefit?.reservationId))
  const reserved = trustedReservation
    ? consumeReservation(db, reservationOp, user.card_id, storeUuid, docId)
    : { free: 0, cb: 0, voucherIds: [] as number[] }
  let appliedFree = Math.min(reserved.free, claimedFree, freeAvail, cups)
  // F-15: конфликт free+cb решаем только если подарок реально применяется; иначе cb не теряем.
  const freeCbConflict = appliedFree > 0 && claimedCb > 0
  if (freeCbConflict) claimedCb = 0
  /**
   * BONUS-LOYALTY (вариант B):
   *  • BONUS_SPEND — кэшбэк можно списать после успешной идентификации (QR, код или телефон),
   *    потолок — баланс гостя и вся сумма чека (до 100 %), не меньше;
   *  • в старом контуре (флаг выключен) — только по резерву подписанного QR, как раньше.
   * Дальше касса не может повлиять на сумму: всё режется здесь.
   */
  const spendCapKopecks = bonusMode
    ? Math.min(user.cashback_balance, amount)
    : Math.min(reserved.cb, user.cashback_balance, amount)
  let appliedCb = Math.min(claimedCb, spendCapKopecks)
  // Процент начисления: individual → global. База — деньги, реально оплаченные после бонусов.
  const earnBps = effectiveEarnBps(db, user.id)
  /**
   * FIX 16.11.2026 (правило владельца): бонусы начисляются **только за чек, оплаченный
   * деньгами целиком**. Как только гость списал часть бонусами (`appliedCb > 0`) —
   * начисления за этот чек нет вообще, а не «с остатка». Иначе процент превращался
   * в скидку поверх скидки: списал 100 % и получил процент с нуля, списал 90 % —
   * получил процент почти со всей суммы заново.
   */
  const earn = bonusMode && appliedCb === 0 ? earnKopecks(amount, earnBps) : 0
  const paidCups = Math.max(0, cups - appliedFree)
  const now = Date.now()
  const cardId = user.card_id
  const opClaimed = reservationOp ?? null
  const claimedVoucher = orderBenefit ? orderBenefit.voucherId : Math.max(0, Math.floor(number(sc.voucherId)))

  const vDispute = (kind: string, details: unknown) =>
    db.prepare(`INSERT INTO disputes(kind,user_id,receipt_id,details,created_at) VALUES(?,?,?,?,?)`)
      .run(kind, user.id, docId, JSON.stringify(details), now)
  if (!sequenceMatches) {
    vDispute('stale_receipt_sequence', { claimed: claimedQ, current: state.seq })
    appliedFree = 0
    appliedCb = 0
  }
  if (freeCbConflict) vDispute('benefit_conflict', { claimedFree, claimedCb, reason: 'free_and_cashback' })
  let redeemedVoucher: number | null = null

  db.transaction(() => {
    // D-11: ваучер гасится только по подписанному QR и только если его действительно выдавали кассе.
    if (claimedVoucher > 0) {
      if ((!isToken && !orderBenefit) || !reserved.voucherIds.includes(claimedVoucher)) {
        vDispute('voucher_invalid', { voucherId: claimedVoucher, reason: isToken ? 'not_in_reservation' : 'numeric_code' })
      } else {
        const r = db.prepare(
          `UPDATE vouchers SET used_at=?, receipt_id=? WHERE id=? AND user_id=? AND used_at IS NULL AND expires_day>=?`,
        ).run(now, docId, claimedVoucher, user.id, todayDay())
        if (r.changes === 1) {
          redeemedVoucher = claimedVoucher
          log.info('voucher redeemed', { voucher: claimedVoucher, doc: docId.slice(0, 8) })
        } else {
          const row = db.prepare('SELECT user_id, used_at FROM vouchers WHERE id=?').get(claimedVoucher) as
            { user_id: number; used_at: number | null } | undefined
          if (row && row.user_id === user.id && row.used_at != null) {
            vDispute('voucher_double_use', { voucherId: claimedVoucher })
          } else {
            vDispute('voucher_invalid', {
              voucherId: claimedVoucher,
              reason: !row ? 'missing' : row.user_id !== user.id ? 'foreign' : 'expired',
            })
          }
        }
      }
    }
    db.prepare(`INSERT INTO loyalty_ops(doc_store,doc_id,kind,card_id,op_claimed,q_claimed,free,cb,voucher,disc_claimed,result_rub,cups_counted,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      storeUuid, docId, 'SELL', cardId, opClaimed, typeof sc.q === 'number' ? sc.q : null,
      appliedFree, appliedCb, redeemedVoucher != null ? String(redeemedVoucher) : null, null, amount / 100, cups, now,
    )
    // В bonus mode чашки-подарки не копятся: seq двигаем (защита от повторного чека),
    // paid_total/free_used не трогаем. В старом контуре — как раньше.
    if (bonusMode) {
      db.prepare('UPDATE cards SET seq=seq+1, updated_at=? WHERE user_id=?').run(now, user.id)
    } else {
      db.prepare(`UPDATE cards SET paid_total=paid_total+?, free_used=free_used+?, seq=seq+1, updated_at=? WHERE user_id=?`)
        .run(paidCups, appliedFree, now, user.id)
    }
    // L-09: приветственный ваучер выдаётся на первой платной чашке в ЛЮБОМ канале.
    // grantVoucherOnce идемпотентен, отсутствие шаблона не должно ронять продажу.
    if (paidCups > 0 && state.paid_total <= 0) {
      try { grantVoucherOnce(user.id, 'WELCOME') } catch { /* шаблона может не быть */ }
    }
    if (appliedCb > 0) {
      db.prepare('UPDATE users SET cashback_balance=cashback_balance-? WHERE id=?').run(appliedCb, user.id)
    }
    if (bonusMode) {
      // Раздельные строки журнала: списание и начисление — разные операции.
      if (appliedCb > 0) {
        db.prepare(`INSERT INTO loyalty_ledger(card_id,operation,cups_delta,free_delta,cashback_delta,source_type,source_id,created_at)
          VALUES(?,?,?,?,?,?,?,?)`).run(cardId, 'SPEND', 0, 0, -appliedCb, 'EVOTOR_SELL', docId, now)
      }
      if (earn > 0) {
        db.prepare('UPDATE users SET cashback_balance=cashback_balance+? WHERE id=?').run(earn, user.id)
        db.prepare(`INSERT INTO loyalty_ledger(card_id,operation,cups_delta,free_delta,cashback_delta,source_type,source_id,created_at)
          VALUES(?,?,?,?,?,?,?,?)`).run(cardId, 'EARN', 0, 0, earn, 'EVOTOR_BONUS_EARN', docId, now)
      }
    } else if (paidCups || appliedFree || appliedCb) {
      db.prepare(`INSERT INTO loyalty_ledger(card_id,operation,cups_delta,free_delta,cashback_delta,source_type,source_id,created_at)
        VALUES(?,?,?,?,?,?,?,?)`).run(cardId, 'EARN', paidCups, appliedFree, -appliedCb, 'EVOTOR_SELL', docId, now)
    }
    if (amount > 0 && user.invited_by) {
      const bonus = cashbackOf(Math.max(0, amount - appliedCb))
      if (bonus > 0) {
        const beneficiary = db.prepare('SELECT card_id FROM users WHERE id=?').get(user.invited_by) as { card_id: string | null } | undefined
        db.prepare('UPDATE users SET cashback_balance=cashback_balance+? WHERE id=?').run(bonus, user.invited_by)
        db.prepare(`INSERT INTO cashback_ledger(beneficiary_id,from_user_id,receipt_id,amount,created_at) VALUES(?,?,?,?,?)`)
          .run(user.invited_by, user.id, docId, bonus, now)
        if (beneficiary?.card_id) {
          db.prepare(`INSERT INTO loyalty_ledger(card_id,operation,cups_delta,free_delta,cashback_delta,source_type,source_id,created_at)
            VALUES(?,?,?,?,?,?,?,?)`).run(beneficiary.card_id, 'EARN', 0, 0, bonus, 'REFERRAL', docId, now)
        }
      }
    }
    // D-06: касса прислала ваучер вместе с подарком/кэшбэком. Применяем по резерву, оставляем след.
    if (claimedVoucher > 0 && (claimedFree > 0 || claimedCb > 0)) {
      vDispute('benefit_conflict', {
        voucherId: claimedVoucher, redeemed: redeemedVoucher, claimedFree, appliedFree, claimedCb, appliedCb,
      })
    }
    if (appliedFree !== claimedFree || appliedCb !== claimedCb) {
      // B2: причины урезания должны читаться из спора без похода в код.
      db.prepare(`INSERT INTO disputes(kind,user_id,receipt_id,details,created_at) VALUES(?,?,?,?,?)`)
        .run(
          'loyalty_claim_clamped',
          user.id,
          docId,
          JSON.stringify({
            claimedFree,
            appliedFree,
            claimedCb,
            appliedCb,
            freeAvail,
            cups,
            hadReservation: Boolean(reserved.free || reserved.cb),
            reservationId: sc.op ?? null,
            sequenceMatches,
            claimedSeq: sc.q,
            currentSeq: state.seq,
          }),
          now,
        )
    }
  })()

  return { processed: true }
}

/**
 * Связать публичный номер заказа с документом Эвотора. Никогда не влияет на лояльность:
 * любая ошибка здесь только логируется (номер мог быть уже связан, отменён или не выдавался).
 */
function bindQueueRef(sc: ScClaim, doc: Record<string, unknown>, docId: string) {
  const orderId = sc.ord?.trim()
  if (!orderId) return
  try {
    const fiscal = doc.fiscalDocumentNumber ?? doc.fiscal_document_number ?? (obj(doc.body)?.fiscalDocumentNumber as unknown)
    const bound = bindQueueNumber(orderId, {
      evotorDocumentUuid: docId,
      fiscalDocumentNumber: typeof fiscal === 'string' || typeof fiscal === 'number' ? String(fiscal) : null,
    })
    if (bound) log.info('queue number bound', { orderId, qn: sc.qn ?? null, doc: docId.slice(0, 8) })
    else log.info('queue number bind skipped', { orderId })
  } catch (e) {
    log.warn('queue number bind failed', { orderId, error: String(e).slice(0, 160) })
  }
}

export function handlePayback(db: Database.Database, storeUuid: string, doc: Record<string, unknown>): { processed: boolean; reason?: string } {
  const docId = documentIdOf(doc)
  if (!docId) return { processed: false, reason: 'missing document id' }
  if (db.prepare('SELECT 1 FROM loyalty_ops WHERE doc_store=? AND doc_id=?').get(storeUuid, docId)) return { processed: true, reason: 'duplicate' }
  const baseId = baseDocumentIdOf(doc)
  if (!baseId) return { processed: false, reason: 'missing baseDocumentUUID' }
  const original = db.prepare(`SELECT * FROM loyalty_ops WHERE doc_store=? AND doc_id=? AND kind='SELL'`).get(storeUuid, baseId) as Record<string, unknown> | undefined
  if (!original || typeof original.card_id !== 'string') return { processed: false, reason: 'base SELL not found' }
  const user = db.prepare('SELECT id, cashback_balance, card_id FROM users WHERE card_id=?').get(original.card_id) as {
    id: number; cashback_balance: number; card_id: string
  } | undefined
  if (!user) return { processed: false, reason: 'card not found' }
  const now = Date.now()

  // Proportional reversal: share of the original sale refunded by this PAYBACK, capped by what is not yet reversed.
  const origRub = Math.max(0, Number(original.result_rub ?? 0))
  const paybackRub = amountKopecks(doc, transactions(doc), moneyScaleForStore(db, storeUuid)) / 100
  const prev = db.prepare(`SELECT COALESCE(SUM(result_rub),0) AS rub, COALESCE(SUM(cups_counted),0) AS cups, COALESCE(SUM(free),0) AS free, COALESCE(SUM(cb),0) AS cb
    FROM loyalty_ops WHERE doc_store=? AND kind='PAYBACK' AND op_claimed=?`).get(storeUuid, baseId) as { rub: number; cups: number; free: number; cb: number }
  const remaining = Math.max(0, origRub - prev.rub)
  const thisRub = origRub > 0 && paybackRub > 0 ? Math.min(paybackRub, remaining) : remaining
  const cumFrac = origRub > 0 ? Math.min(1, (prev.rub + thisRub) / origRub) : 1
  const full = cumFrac >= 0.999999
  const origCups = Math.max(0, Number(original.cups_counted ?? 0))
  const origFree = Math.max(0, Number(original.free ?? 0))
  const origCb = Math.max(0, Number(original.cb ?? 0))
  const cups = Math.max(0, (full ? origCups : Math.floor(origCups * cumFrac)) - prev.cups)
  const free = Math.max(0, (full ? origFree : Math.floor(origFree * cumFrac)) - prev.free)
  const cb = Math.max(0, (full ? origCb : Math.floor(origCb * cumFrac)) - prev.cb)
  const fracDelta = origRub > 0 ? thisRub / origRub : 1
  db.transaction(() => {
    db.prepare(`INSERT INTO loyalty_ops(doc_store,doc_id,kind,card_id,op_claimed,q_claimed,free,cb,disc_claimed,result_rub,cups_counted,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(storeUuid, docId, 'PAYBACK', user.card_id, baseId, null, free, cb, null, thisRub, cups, now)
    db.prepare(`UPDATE cards SET paid_total=MAX(0,paid_total-?), free_used=MAX(0,free_used-?), seq=seq+1, updated_at=? WHERE user_id=?`)
      .run(Math.max(0, cups - free), free, now, user.id)
    if (cb > 0) db.prepare('UPDATE users SET cashback_balance=cashback_balance+? WHERE id=?').run(cb, user.id)
    db.prepare(`INSERT INTO loyalty_ledger(card_id,operation,cups_delta,free_delta,cashback_delta,source_type,source_id,created_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(user.card_id, 'REVERSAL', -Math.max(0, cups - free), -free, cb, 'EVOTOR_PAYBACK', docId, now)
    // BONUS-LOYALTY: возврат пропорционально снимает и начисленный процент.
    // Считаем «сколько процента уже сторнировано по этому SELL» по PAYBACK-документам
    // (loyalty_ops.op_claimed = baseId → ledger.source_id = paybackId).
    if (config.loyaltyBonusMode) {
      const earned = db
        .prepare(
          `SELECT COALESCE(SUM(cashback_delta),0) AS sum FROM loyalty_ledger
            WHERE card_id=? AND source_type='EVOTOR_BONUS_EARN' AND source_id=? AND cashback_delta>0`,
        )
        .get(user.card_id, baseId) as { sum: number }
      const alreadyReversed = db
        .prepare(
          `SELECT COALESCE(SUM(-l.cashback_delta),0) AS sum
             FROM loyalty_ledger l
             JOIN loyalty_ops o ON o.doc_store=? AND o.doc_id=l.source_id AND o.kind='PAYBACK'
            WHERE l.card_id=? AND l.source_type='EVOTOR_BONUS_EARN' AND l.cashback_delta<0 AND o.op_claimed=?`,
        )
        .get(storeUuid, user.card_id, baseId) as { sum: number }
      const target = Math.floor(Math.max(0, Number(earned.sum) || 0) * cumFrac)
      const delta = Math.max(0, target - Math.max(0, Number(alreadyReversed.sum) || 0))
      if (delta > 0) {
        const balanceNow = Number(
          (db.prepare('SELECT cashback_balance FROM users WHERE id=?').get(user.id) as { cashback_balance: number }).cashback_balance ?? 0,
        )
        const actual = Math.min(delta, Math.max(0, balanceNow))
        if (actual < delta) {
          db.prepare(`INSERT INTO disputes(kind,user_id,receipt_id,details,created_at) VALUES(?,?,?,?,?)`).run(
            'bonus_earn_reversal_shortfall',
            user.id,
            baseId,
            JSON.stringify({ requested: delta, actual, balance: balanceNow, payback: docId }),
            now,
          )
        }
        if (actual > 0) {
          db.prepare('UPDATE users SET cashback_balance=cashback_balance-? WHERE id=?').run(actual, user.id)
          db.prepare(`INSERT INTO loyalty_ledger(card_id,operation,cups_delta,free_delta,cashback_delta,source_type,source_id,created_at)
            VALUES(?,?,?,?,?,?,?,?)`).run(user.card_id, 'REVERSAL', 0, 0, -actual, 'EVOTOR_BONUS_EARN', docId, now)
        }
      }
    }
    const refs = db.prepare('SELECT beneficiary_id, amount FROM cashback_ledger WHERE receipt_id=? AND amount>0').all(baseId) as { beneficiary_id: number; amount: number }[]
    // L-01: в ledger пишем фактически снятую сумму, а не «идеальную». Иначе Σ ledger
    // расходится с балансом, когда пригласивший уже потратил бонус. Недобор фиксируем спором.
    for (const ref of refs) {
      const requested = full && prev.rub === 0 ? ref.amount : Math.floor(ref.amount * fracDelta)
      if (requested <= 0) continue
      const balance = Number(
        (db.prepare('SELECT cashback_balance FROM users WHERE id=?').get(ref.beneficiary_id) as
          | { cashback_balance: number }
          | undefined)?.cashback_balance ?? 0,
      )
      const actual = Math.min(requested, Math.max(0, balance))
      if (actual < requested) {
        db.prepare(`INSERT INTO disputes(kind,user_id,receipt_id,details,created_at) VALUES(?,?,?,?,?)`)
          .run(
            'referral_reversal_shortfall',
            ref.beneficiary_id,
            baseId,
            JSON.stringify({ requested, actual, balance, payback: docId }),
            now,
          )
      }
      if (actual <= 0) continue
      db.prepare('UPDATE users SET cashback_balance=cashback_balance-? WHERE id=?').run(actual, ref.beneficiary_id)
      db.prepare(`INSERT INTO cashback_ledger(beneficiary_id,from_user_id,receipt_id,amount,created_at) VALUES(?,?,?,?,?)`)
        .run(ref.beneficiary_id, user.id, baseId, -actual, now)
      const beneficiary = db.prepare('SELECT card_id FROM users WHERE id=?').get(ref.beneficiary_id) as { card_id: string | null } | undefined
      if (beneficiary?.card_id) {
        db.prepare(`INSERT INTO loyalty_ledger(card_id,operation,cups_delta,free_delta,cashback_delta,source_type,source_id,created_at)
          VALUES(?,?,?,?,?,?,?,?)`).run(beneficiary.card_id, 'REVERSAL', 0, 0, -actual, 'EVOTOR_PAYBACK_REFERRAL', docId, now)
      }
    }
  })()
  return { processed: true }
}

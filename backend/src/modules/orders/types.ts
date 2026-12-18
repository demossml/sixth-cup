/** Pre-order API types (PWA guest + Evotor device). Money: integer rubles. */

export type PreorderStatus =
  | 'draft'
  | 'accepted'
  | 'cooking'
  | 'ready'
  | 'paid'
  | 'cancelled'
  | 'rejected'
  | 'expired'

export type ModifierIn = {
  groupKey: string
  modifierId: string
  /** Локальный товар модификатора (если клиент знает) — нужен для UUID на точке. */
  productId?: number | null
  /** Подпись для чека/кассы («Кокосовое молоко»). */
  name?: string | null
  /** Справочная цена; финальную считает касса. */
  priceRub?: number | null
}

export type ItemIn = {
  productId: string
  quantity: number
  volumeId?: string | null
  modifiers?: ModifierIn[]
  /** Обязательный выбор без цены (корица): отдельно от платных добавок. */
  choices?: Array<{ schemeId?: number | null; optionId: string | number }>
}

export type CreateOrderBody = {
  storeId: number | string
  cardId?: string | null
  items: ItemIn[]
  /** Способ оплаты на карточке товара: карта или СБП (платёж — заглушка). */
  paymentChannel?: 'card' | 'sbp' | null
}

export type ModifierOut = {
  group: string
  id: string
  name: string
  priceEstimate: number
  sendToReceipt: boolean
  /** UUID товара-модификатора на точке (null — нет связи, касса добавит вручную). */
  evotorUuid: string | null
  /** Почему касса не добавит добавку сама: `no_evotor_uuid` — нет связи товара с точкой. */
  warning?: 'no_evotor_uuid' | null
}

export type ItemOut = {
  lineId: string
  productId: string
  evotorProductUuid: string | null
  name: string
  quantity: number
  volumeLabel: string | null
  configText: string
  unitPriceEstimate: number
  modifiers: ModifierOut[]
}

export type OrderOut = {
  id: string
  shortCode: string
  storeId: number
  status: PreorderStatus
  createdAt: string
  expiresAt: string
  /** Когда заказ будет готов (null — ETA ещё не назначен). */
  etaReadyAt: string | null
  /** Сколько минут осталось до готовности на момент ответа (null — неизвестно). */
  etaMinutes: number | null
  /** Серверное «сейчас»: клиент считает обратный отсчёт от него, а не от часов телефона. */
  serverNow: string
  /** Когда гость забрал заказ (только для paid). */
  pickedUpAt: string | null
  /** Когда гость нажал «Я подхожу». */
  arrivingAt?: string | null
  /** Кто перевёл в «готов»: авто по ETA или кассир. */
  readyBy: 'auto' | 'cashier' | null
  estimateTotal: number
  /** Итог с учётом бонуса гостя (null — бонуса не было). */
  quoteTotal?: number | null
  /** Выбранный бонус: подарок / ваучер / кэшбэк. Касса сама скидку не считает. */
  benefit?: { kind: 'gift' | 'voucher' | 'cashback'; title: string; amountRub: number; voucherId?: number | null } | null
  /** Как платит гость: на кассе (`cash`, по умолчанию) или онлайн (`online`, ЮKassa). */
  paymentMethod?: 'cash' | 'online' | null
  /** Выбранный на витрине способ (карта / СБП) — независимо от статуса оплаты. */
  paymentChannel?: 'card' | 'sbp' | null
  /** Статус онлайн-оплаты: pending → paid, либо failed/refund_needed (ручной разбор). */
  paymentStatus?: 'pending' | 'paid' | 'failed' | 'refund_needed' | null
  /** Момент подтверждённой онлайн-оплаты. */
  paidAt?: string | null
  currency: string
  cardId: string | null
  items: ItemOut[]
  warnings: string[]
}

export const ACTIVE_STATUSES: PreorderStatus[] = ['draft', 'accepted', 'cooking', 'ready']

export const ALLOWED_TRANSITIONS: Record<string, PreorderStatus[]> = {
  draft: ['accepted'],
  // Кассир может сразу подтвердить готовность: ETA — прогноз, а не запрет.
  accepted: ['cooking', 'ready'],
  cooking: ['ready'],
}

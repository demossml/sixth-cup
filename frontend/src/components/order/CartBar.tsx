import { Clock } from 'lucide-react'
import { hapticSyncOk } from '../../lib/haptics'
import { formatPrice } from '../../lib/menuModel'
import type { CartLine } from '../../lib/preorderApi'

type Props = {
  lines: CartLine[]
  total: number
  /** Самое долгое время приготовления в заказе — как «4 мин» в эталоне. */
  prepMinutes?: number | null
  onOpen: () => void
}

/** Знак оплаты СБП: четыре цветных сегмента, как на витрине эталона. */
function SbpMark() {
  return (
    <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true">
      <g fill="none" strokeWidth="4.2" strokeLinecap="round">
        <path d="M16 3.6a12.4 12.4 0 0 1 12.4 12.4" stroke="#5B57A2" />
        <path d="M28.4 16A12.4 12.4 0 0 1 16 28.4" stroke="#00A651" />
        <path d="M16 28.4A12.4 12.4 0 0 1 3.6 16" stroke="#F26522" />
        <path d="M3.6 16A12.4 12.4 0 0 1 16 3.6" stroke="#0072BC" />
      </g>
    </svg>
  )
}

/**
 * Плавающая полоса заказа (эталон §7.1): способ оплаты СБП, время приготовления,
 * сумма и миниатюры последних позиций. Тап ведёт на экран оплаты.
 */
export default function CartBar({ lines, total, prepMinutes, onOpen }: Props) {
  const count = lines.reduce((s, l) => s + l.quantity, 0)
  const thumbs = lines.slice(-3).reverse()
  const eta = prepMinutes && prepMinutes > 0 ? `${prepMinutes} мин` : null

  return (
    <div
      className="fixed left-0 right-0 mx-auto z-40"
      style={{
        bottom: 'calc(84px + env(safe-area-inset-bottom, 0px))',
        maxWidth: 520,
        padding: '0 8px',
      }}
    >
      <button
        type="button"
        onClick={() => {
          hapticSyncOk()
          onOpen()
        }}
        aria-label={`Перейти к оплате: ${count === 1 ? '1 позиция' : `${count} позиции`} на ${formatPrice(total)}${eta ? `, приготовим за ${eta}` : ''}`}
        className="cart-bar"
      >
        <span className="cart-bar__sbp">
          <SbpMark />
        </span>
        <span className="cart-bar__info">
          {eta ? (
            <span className="cart-bar__eta">
              <Clock size={13} strokeWidth={2} aria-hidden="true" />
              {eta}
            </span>
          ) : null}
          <span className="cart-bar__total num">{formatPrice(total)}</span>
        </span>
        <span className="cart-bar__thumbs" aria-hidden="true">
          {thumbs.map((l, i) => (
            <span
              key={l.key}
              className="cart-bar__thumb num"
              style={{ marginLeft: i === 0 ? 0 : -10, zIndex: thumbs.length - i }}
            >
              {l.quantity > 1 ? `${l.quantity}×` : l.name.slice(0, 1).toUpperCase()}
            </span>
          ))}
        </span>
      </button>
    </div>
  )
}

import { hapticSyncOk } from '../../lib/haptics'
import { formatPrice } from '../../lib/menuModel'
import type { CartLine } from '../../lib/preorderApi'

type Props = {
  lines: CartLine[]
  total: number
  onOpen: () => void
}

/**
 * Полоса корзины (handoff §7.1, §8.9): 74,7 px, нижние углы 70,
 * «бумага», миниатюры-плитки 50,7 с наложением и «денежная» пилюля итога.
 * Появляется только когда в корзине что-то есть — как в эталоне.
 */
export default function CartBar({ lines, total, onOpen }: Props) {
  const count = lines.reduce((s, l) => s + l.quantity, 0)
  const thumbs = lines.slice(0, 3)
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
        aria-label={`Корзина: ${count} позиций на ${formatPrice(total)}`}
        className="w-full flex items-center gap-2 active:scale-[0.99]"
        style={{
          height: 74.7,
          padding: 12,
          background: 'var(--c-paper)',
          borderRadius: `0 0 calc(var(--r-outer) * var(--sq-k)) calc(var(--r-outer) * var(--sq-k))`,
          boxShadow: 'var(--shadow-sheet)',
          transition: 'transform var(--t-tap) var(--ease-out)',
        }}
      >
        <span className="flex items-center" aria-hidden="true">
          {thumbs.map((l, i) => (
            <span
              key={l.key}
              className="grid place-items-center num"
              style={{
                width: 50.7,
                height: 50.7,
                marginLeft: i === 0 ? 0 : -8,
                borderRadius: 28,
                background: '#fff',
                boxShadow: 'var(--shadow-card)',
                font: '500 19px/1 var(--font-ui)',
                color: 'var(--c-fg-ink)',
                zIndex: thumbs.length - i,
              }}
            >
              {l.quantity > 1 ? `${l.quantity}×` : l.name.slice(0, 1).toUpperCase()}
            </span>
          ))}
        </span>
        <span className="flex-1 text-left truncate" style={{ font: '400 17px/20px var(--font-ui)', color: 'var(--c-fg-secondary)' }}>
          {count === 1 ? '1 позиция' : `${count} позиции`}
        </span>
        <span
          className="num shrink-0"
          style={{
            height: 50.7,
            padding: '0 22px',
            display: 'inline-flex',
            alignItems: 'center',
            borderRadius: 'var(--r-pill)',
            background: 'var(--c-pink)',
            color: '#fff',
            font: '500 clamp(18px, 5.4vw, 21px)/1 var(--font-ui)',
          }}
        >
          {formatPrice(total)}
        </span>
      </button>
    </div>
  )
}

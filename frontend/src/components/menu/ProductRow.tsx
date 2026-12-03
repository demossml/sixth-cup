import { memo } from 'react'
import { formatKcal, formatPrep, formatPrice, formatSize, isOrderable, type MenuItem } from '../../lib/menuModel'
import ProductPhoto from './ProductPhoto'

type Props = {
  item: MenuItem
  onSelect: (item: MenuItem) => void
  eager?: boolean
}

/**
 * Строка списка (handoff §8.4, §13.3): 74 px, картинка 72, название 19/24,
 * метаданные 17/20, цена 19/24 · 500 справа. Разделитель — врезная линия
 * 1 px с отступом 64 px, а не рамка вокруг каждой строки.
 */
function ProductRow({ item, onSelect, eager = false }: Props) {
  const { product: p } = item
  const soldOut = !isOrderable(item)
  const size = formatSize(p)
  const kcal = formatKcal(p)
  const prep = formatPrep(p)
  const meta = [size, kcal, prep].filter(Boolean).join(' · ')

  return (
    <button
      type="button"
      onClick={() => onSelect(item)}
      aria-disabled={soldOut}
      className={`st-row${soldOut ? ' is-unavailable' : ''}`}
    >
      <span className="st-row__img">
        <ProductPhoto
          name={p.name}
          icon={p.icon}
          imageUrl={p.imageUrl}
          mediaType={p.mediaType ?? null}
          videoUrl={p.videoUrl ?? null}
          posterUrl={p.posterUrl ?? null}
          ratio="square"
          eager={eager}
        />
      </span>
      <span className="min-w-0">
        <span className="st-row__name block truncate">{p.name}</span>
        {meta ? <span className="st-row__meta block truncate">{meta}</span> : null}
      </span>
      <span className="st-row__price">{formatPrice(p.price)}</span>
    </button>
  )
}

export default memo(ProductRow)

import { formatPrep, formatPrice, type MenuItem } from '../../lib/menuModel'
import ProductPhoto from './ProductPhoto'

type Props = {
  title: string
  subtitle?: string | null
  items: MenuItem[]
  onSelect: (item: MenuItem) => void
}

/** Горизонтальный рейл Drinkit: фото, название, «• 4 мин», цена. */
export default function ProductRail({ title, subtitle, items, onSelect }: Props) {
  if (!items.length) return null
  return (
    <section className="mb-5" aria-label={title}>
      <div className="px-4 mb-2 flex items-end justify-between gap-3">
        <h2 className="st-section m-0">{title}</h2>
        {subtitle ? <span className="text-[12px] leading-4 text-ink-secondary text-right">{subtitle}</span> : null}
      </div>
      <div className="flex gap-2.5 overflow-x-auto scrollbar-none px-4 pb-1">
        {items.map((it) => {
          const p = it.product
          const prep = formatPrep(p)
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onSelect(it)}
              className="w-[152px] shrink-0 rounded-2xl bg-white border border-line overflow-hidden text-left active:scale-[0.98] transition-transform"
            >
              <span className="block aspect-[4/3] bg-[color:var(--c-soft)]">
                <ProductPhoto
                  name={p.name}
                  icon={p.icon}
                  imageUrl={p.imageUrl}
                  mediaType={p.mediaType ?? null}
                  videoUrl={p.videoUrl ?? null}
                  posterUrl={p.posterUrl ?? null}
                  ratio="wide"
                />
              </span>
              <span className="block px-2.5 py-2">
                <span className="block text-[15px] leading-[19px] font-medium text-ink line-clamp-2 min-h-[38px]">{p.name}</span>
                <span className="mt-0.5 block text-[12px] leading-4 text-ink-secondary num">
                  {prep ? `• ${prep}` : '\u00A0'}
                </span>
                <span className="mt-1 block text-[17px] leading-5 font-semibold num">{formatPrice(p.price)}</span>
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

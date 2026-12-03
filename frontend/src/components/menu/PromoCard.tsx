import type { HomeSection } from '../../lib/types'

type Props = {
  section: HomeSection
  onOpen?: () => void
}

/** Промо-карточка главной: «Закажи на 300 ₽ и получи подарок». */
export default function PromoCard({ section, onOpen }: Props) {
  const item = section.items[0] ?? null
  const image = item?.imageUrl ?? null
  const title = item?.title || section.title
  const subtitle = item?.subtitle || section.subtitle
  const cta = section.key === 'promo' ? 'Подробнее' : null
  return (
    <section className="px-4 mb-5" aria-label={section.title}>
      <button
        type="button"
        onClick={onOpen}
        disabled={!onOpen}
        className="w-full rounded-2xl overflow-hidden bg-white border border-line text-left disabled:cursor-default"
      >
        <span className="block relative">
          {image ? (
            <img src={image} alt="" className="w-full aspect-[16/7] object-cover" loading="lazy" />
          ) : (
            <span className="block w-full aspect-[16/7] bg-[color:var(--c-soft)]" aria-hidden="true" />
          )}
          <span className="absolute inset-0 bg-gradient-to-t from-black/45 to-transparent" aria-hidden="true" />
          <span className="absolute inset-x-3 bottom-2.5 text-white">
            <span className="block text-[19px] leading-6 font-semibold">{title}</span>
            {subtitle ? <span className="mt-0.5 block text-[13px] leading-4 text-white/90">{subtitle}</span> : null}
          </span>
        </span>
        {cta ? (
          <span className="flex items-center justify-between px-3.5 py-2.5 text-[14px] leading-5">
            <span className="text-ink-secondary">Условия акции</span>
            <span className="font-medium text-brand">{cta} →</span>
          </span>
        ) : null}
      </button>
    </section>
  )
}

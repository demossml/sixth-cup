import { useEffect } from 'react'
import { CreditCard, Smartphone, X } from 'lucide-react'

export type PaymentChannel = 'card' | 'sbp'

type Props = {
  open: boolean
  value: PaymentChannel
  methods: { card: boolean; sbp: boolean }
  totalLabel?: string
  onSelect: (channel: PaymentChannel) => void
  onClose: () => void
  onPay: (channel: PaymentChannel) => void
}

/** Модалка Drinkit «Способ оплаты»: Новая карта / СБП, кнопка повторяет выбор. */
export default function PaymentMethodSheet({ open, value, methods, totalLabel, onSelect, onClose, onPay }: Props) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    const old = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = old }
  }, [open, onClose])
  if (!open) return null
  const all: Array<{ key: PaymentChannel; title: string; hint: string; Icon: typeof CreditCard }> = [
    { key: 'card', title: 'Новая карта', hint: 'Оплата банковской картой', Icon: CreditCard },
    { key: 'sbp', title: 'СБП', hint: 'Система быстрых платежей', Icon: Smartphone },
  ]
  const options = all.filter((o) => methods[o.key])

  const selected = options.some((o) => o.key === value) ? value : options[0]?.key ?? 'sbp'

  return (
    <div className="fixed inset-0 z-[70] flex items-end bg-ink/40" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Способ оплаты"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[520px] mx-auto bg-white rounded-t-[28px] px-4 pt-3 pb-4"
        style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))', animation: 'menu-sheet-in var(--t-sheet) var(--ease-ios)' }}
      >
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-[color:var(--c-line-strong)]" aria-hidden="true" />
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[24px] leading-7 font-semibold text-ink">Способ оплаты</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="w-11 h-11 rounded-full bg-page border border-line flex items-center justify-center text-ink"
          >
            <X size={20} strokeWidth={1.75} />
          </button>
        </div>

        <div className="mt-3 space-y-2">
          {options.map(({ key, title, hint, Icon }) => {
            const active = selected === key
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => onSelect(key)}
                className={`w-full flex items-center gap-3 rounded-2xl border-2 px-3.5 py-3 text-left transition-colors ${
                  active ? 'border-brand bg-brand-tint' : 'border-line bg-white'
                }`}
              >
                <span className={`w-10 h-10 rounded-xl flex items-center justify-center ${active ? 'bg-brand text-white' : 'bg-page text-ink'}`}>
                  <Icon size={20} strokeWidth={1.75} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[17px] leading-[22px] font-semibold text-ink">{title}</span>
                  <span className="block text-[13px] leading-4 text-ink-secondary">{hint}</span>
                </span>
                <span className={`w-5 h-5 rounded-full border-2 ${active ? 'border-brand bg-brand' : 'border-line-strong'}`} aria-hidden="true" />
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={() => onPay(selected)}
          disabled={!options.length}
          className="mt-4 w-full rounded-full text-white disabled:opacity-50"
          style={{ height: 60, background: 'var(--c-cta)', font: '500 19px/24px var(--font-ui)' }}
        >
          {selected === 'sbp' ? 'Оплатить с СБП' : 'Оплатить картой'}
          {totalLabel ? ` · ${totalLabel}` : ''}
        </button>
        <p className="mt-2 text-center text-[12px] leading-4 text-ink-secondary">
          Платёж — демонстрационный: заказ создаётся без списания денег.
        </p>
      </div>
    </div>
  )
}

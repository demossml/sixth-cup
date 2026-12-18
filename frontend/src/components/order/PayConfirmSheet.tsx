import { useEffect } from 'react'
import { Clock, CreditCard, MapPin, Smartphone, X } from 'lucide-react'
import type { PaymentChannel } from './PaymentMethodSheet'

type Props = {
  open: boolean
  storeName: string | null
  storeAddress: string | null
  prepMinutes: number | null
  itemCount: number
  totalLabel: string
  channel: PaymentChannel
  methods: { card: boolean; sbp: boolean }
  busy: boolean
  onChangeChannel: (channel: PaymentChannel) => void
  onClose: () => void
  onConfirm: () => void
}

/**
 * Подтверждение перед оплатой: гость видит, в какой кофейне и по какому адресу
 * приготовят заказ, сколько это займёт и каким способом он платит.
 */
export default function PayConfirmSheet({
  open,
  storeName,
  storeAddress,
  prepMinutes,
  itemCount,
  totalLabel,
  channel,
  methods,
  busy,
  onChangeChannel,
  onClose,
  onConfirm,
}: Props) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    const old = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = old }
  }, [open, onClose])
  if (!open) return null
  const options: Array<{ key: PaymentChannel; title: string; Icon: typeof CreditCard }> = [
    { key: 'card' as const, title: 'Картой', Icon: CreditCard },
    { key: 'sbp' as const, title: 'СБП', Icon: Smartphone },
  ].filter((o) => (o.key === 'sbp' ? methods.sbp : methods.card))
  const selected = options.some((o) => o.key === channel) ? channel : options[0]?.key ?? 'sbp'

  return (
    <div className="fixed inset-0 z-[70] flex items-end bg-ink/40" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Подтверждение заказа"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[520px] mx-auto bg-white rounded-t-[28px] px-4 pt-3 pb-4"
        style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))', animation: 'menu-sheet-in var(--t-sheet) var(--ease-ios)' }}
      >
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-[color:var(--c-line-strong)]" aria-hidden="true" />
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[24px] leading-7 font-semibold text-ink">Оплата заказа</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="w-11 h-11 rounded-full bg-page border border-line flex items-center justify-center text-ink"
          >
            <X size={20} strokeWidth={1.75} />
          </button>
        </div>

        <div className="mt-3 rounded-2xl bg-brand-tint px-3.5 py-3">
          <div className="flex items-start gap-3">
            <span className="w-10 h-10 shrink-0 rounded-full bg-white text-brand flex items-center justify-center" aria-hidden="true">
              <MapPin size={19} strokeWidth={2} />
            </span>
            <div className="min-w-0">
              <p className="text-[12px] leading-4 font-medium text-ink-secondary">Заказ приготовят здесь</p>
              <p className="text-[17px] leading-[22px] font-semibold text-ink">{storeName ?? 'Кофейня не выбрана'}</p>
              {storeAddress ? (
                <p className="text-[13px] leading-[18px] text-ink-secondary">{storeAddress}</p>
              ) : null}
            </div>
          </div>
          {prepMinutes && prepMinutes > 0 ? (
            <p className="mt-2.5 inline-flex items-center gap-1.5 text-[13px] leading-[18px] font-medium text-ink">
              <Clock size={15} strokeWidth={2} aria-hidden="true" />
              Приготовим за {prepMinutes} мин
            </p>
          ) : null}
        </div>

        <div className="mt-2 flex items-center justify-between rounded-2xl border border-line px-3.5 py-2.5">
          <span className="text-[14px] leading-5 text-ink-secondary">
            {itemCount === 1 ? '1 позиция' : `${itemCount} позиции`}
          </span>
          <span className="num text-[19px] leading-6 font-semibold text-ink">{totalLabel}</span>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2" role="group" aria-label="Способ оплаты">
          {options.map(({ key, title, Icon }) => {
            const active = selected === key
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => onChangeChannel(key)}
                className={`flex items-center justify-center gap-2 rounded-2xl border-2 px-3 py-2.5 text-[15px] font-semibold transition-colors ${
                  active ? 'border-brand bg-brand-tint text-ink' : 'border-line bg-white text-ink-secondary'
                }`}
              >
                <Icon size={18} strokeWidth={1.9} aria-hidden="true" />
                {title}
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={onConfirm}
          disabled={busy || !options.length}
          className="mt-3 w-full rounded-full text-white disabled:opacity-60"
          style={{ height: 60, background: 'var(--c-cta)', font: '500 19px/24px var(--font-ui)' }}
        >
          {busy ? 'Создаём заказ…' : `${selected === 'sbp' ? 'Оплатить с СБП' : 'Оплатить картой'} · ${totalLabel}`}
        </button>
        <p className="mt-2 text-center text-[12px] leading-4 text-ink-secondary">
          Демонстрационная оплата: после подтверждения заказ сразу уйдёт в кофейню.
        </p>
      </div>
    </div>
  )
}

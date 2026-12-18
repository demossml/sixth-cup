import { useEffect, useState } from 'react'
import Qr from './Qr'
import { cancelSubscription, createSubscription, getActiveSubscription, listSubscriptionPlans, type CustomerSubscription, type SubscriptionPlan } from '../lib/preorderApi'
import { formatPrice } from '../lib/menuModel'

export default function CoffeePassCard() {
  const [plans, setPlans] = useState<SubscriptionPlan[]>([])
  const [sub, setSub] = useState<CustomerSubscription | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  useEffect(() => {
    let alive = true
    void Promise.all([listSubscriptionPlans(), getActiveSubscription()]).then(([ps, s]) => { if (alive) { setPlans(ps); setSub(s) } }).catch(() => {})
    return () => { alive = false }
  }, [])
  const buy = async (code: string) => {
    setBusy(true); setNote('')
    const s = await createSubscription(code)
    setBusy(false)
    if (s) { setSub(s); setNote('Покажите QR/код на кассе для оплаты и активации') } else setNote('Не удалось оформить пасс')
  }
  const cancel = async () => {
    if (!sub) return
    setBusy(true)
    const s = await cancelSubscription(sub.id)
    setBusy(false)
    if (s) setSub(s)
  }
  if (!plans.length && !sub) return null
  return (
    <section className="card !mb-0 space-y-2">
      <h2 className="text-base font-semibold text-ink">Кофе-пасс</h2>
      {sub && (
        <div className="rounded-xl border border-line p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold text-ink">{sub.status === 'active' ? 'Пасс активен' : sub.status === 'pending_payment' ? 'Ожидает оплаты на кассе' : sub.status}</div>
            {sub.status !== 'cancelled' && <button type="button" onClick={() => void cancel()} disabled={busy} className="text-[12px] text-ink-secondary underline">Отменить</button>}
          </div>
          {sub.status === 'pending_payment' && <><div className="mt-2"><Qr value={sub.qrPayload} size={220} alt="QR кофе-пасса" /></div><div className="mt-1 text-center text-[12px] text-ink-secondary">{sub.paymentRef}</div></>}
          {sub.status === 'active' && sub.currentPeriodEnd && <div className="mt-1 text-[12px] text-ink-secondary">Действует до {new Date(sub.currentPeriodEnd * 1000).toLocaleDateString('ru-RU')}</div>}
          {sub.status === 'active' && <div className="mt-1 text-[12px] text-ink-secondary">Осталось сегодня: {sub.remainingToday ?? '—'} · за период: {sub.remainingPeriod ?? '—'}</div>}
        </div>
      )}
      {!sub && plans.map((p) => (
        <div key={p.id} className="flex items-center justify-between gap-2 rounded-xl border border-line px-3 py-2">
          <div>
            <div className="text-sm font-semibold text-ink">{p.title}</div>
            <div className="text-[12px] text-ink-secondary">{formatPrice(p.priceRub)} · {p.drinksLimit} напитков / {p.periodDays} дней</div>
          </div>
          <button type="button" disabled={busy} onClick={() => void buy(p.code)} className="text-[13px] font-semibold text-brand underline">Оформить</button>
        </div>
      ))}
      {note && <p className="text-xs text-ink-secondary">{note}</p>}
    </section>
  )
}

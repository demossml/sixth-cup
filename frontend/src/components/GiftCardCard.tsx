import { useEffect, useState } from 'react'
import Qr from './Qr'
import { cancelGiftCard, createGiftCard, listGiftCards, type GiftCard } from '../lib/preorderApi'
import { formatPrice } from '../lib/menuModel'

export default function GiftCardCard() {
  const [cards, setCards] = useState<GiftCard[]>([])
  const [amount, setAmount] = useState('500')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  useEffect(() => { let alive = true; void listGiftCards().then((g) => { if (alive) setCards(g) }).catch(() => {}); return () => { alive = false } }, [])
  const create = async () => {
    const rub = Math.max(100, Math.min(50000, Math.round(Number(amount) || 0)))
    setBusy(true); setNote('')
    const g = await createGiftCard(rub)
    setBusy(false)
    if (g) { setCards((p) => [g, ...p]); setNote('Покажите QR/код на кассе для оплаты и активации') } else setNote('Не удалось создать сертификат')
  }
  return (
    <section className="card !mb-0 space-y-2">
      <h2 className="text-base font-semibold text-ink">Подарочный сертификат</h2>
      <p className="text-[12px] text-ink-secondary">Купите кофе/сертификат в подарок — активируется на кассе.</p>
      <div className="flex gap-2">
        <input className="input min-w-0 flex-1" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Сумма сертификата" />
        <button type="button" disabled={busy} onClick={() => void create()} className="btn min-h-11 px-4">Создать</button>
      </div>
      {note && <p className="text-xs text-ink-secondary">{note}</p>}
      {cards.slice(0, 3).map((g) => (
        <div key={g.id} className="rounded-xl border border-line p-3 text-center">
          <div className="text-sm font-semibold text-ink">{formatPrice(g.amountRub)} · {g.status === 'active' ? 'активен' : g.status === 'redeemed' ? 'использован' : 'ожидает оплаты'}</div>
          {g.status === 'pending_payment' && <><div className="mt-2"><Qr value={g.qrPayload} size={200} alt="QR подарочного сертификата" /></div><button type="button" className="mt-2 text-[12px] text-ink-secondary underline" onClick={() => void cancelGiftCard(g.code).then((n) => { if (n) setCards((p) => p.map((x) => x.id === g.id ? n : x)) })}>Отменить</button></>}
          <div className="mt-1 text-[12px] break-all text-ink-secondary">{g.code}</div>
        </div>
      ))}
    </section>
  )
}

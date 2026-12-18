import { useEffect, useState } from 'react'
import { claimOffer, listOffers, type PersonalOffer, type RfmInfo } from '../lib/preorderApi'
import Qr from './Qr'

const SEG: Record<string, string> = { new: 'Новый гость', active: 'Активный гость', vip: 'VIP', at_risk: 'Спящий гость' }

export default function OffersCard() {
  const [offers, setOffers] = useState<PersonalOffer[]>([])
  const [rfm, setRfm] = useState<RfmInfo | null>(null)
  const [claimed, setClaimed] = useState<{ code: string; title?: string } | null>(null)
  const [claimedIds, setClaimedIds] = useState<number[]>([])
  const [note, setNote] = useState('')
  useEffect(() => {
    let alive = true
    void listOffers().then((res) => { if (alive && res) { setOffers(res.offers); setRfm(res.rfm) } }).catch(() => {})
    return () => { alive = false }
  }, [])
  const claim = async (o: PersonalOffer) => {
    const r = await claimOffer(o.id)
    if (r) { setClaimed({ code: r.claimCode, title: r.title ?? o.title }); setClaimedIds((p) => [...p, o.id]); setNote('Покажите QR на кассе') } else setNote('Оффер уже использован или лимит исчерпан')
  }
  if (!offers.length && !rfm) return null
  return (
    <section className="card !mb-0 space-y-2">
      <h2 className="text-base font-semibold text-ink">Персональные предложения</h2>
      {rfm && <p className="text-[12px] text-ink-secondary">Сегмент: {SEG[rfm.segment] ?? rfm.segment} · заказов: {rfm.orders}</p>}
      {offers.map((o) => (
        <div key={o.id} className="flex items-start justify-between gap-2 rounded-xl border border-line px-3 py-2">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-ink">{o.title}</div>
            <div className="text-[12px] text-ink-secondary">{o.discountType === 'percent' ? `${o.value}%` : `${o.value} ₽`}</div>
          </div>
          {claimedIds.includes(o.id) ? <span className="text-[12px] text-ok font-semibold">Получен</span> : <button type="button" onClick={() => void claim(o)} className="shrink-0 text-[13px] font-semibold text-brand underline">Получить</button>}
        </div>
      ))}
      {claimed && (
        <div className="rounded-xl border border-brand/30 bg-brand-tint p-3 text-center">
          <div className="text-sm font-semibold text-ink">{claimed.title}</div>
          <div className="mt-2"><Qr value={`scoffer:${claimed.code}`} size={200} alt="QR оффера" /></div>
          <div className="mt-1 text-[12px] text-ink-secondary">{claimed.code}</div>
        </div>
      )}
      {note && <p className="text-xs text-ink-secondary">{note}</p>}
    </section>
  )
}

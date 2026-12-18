import { useEffect, useState } from 'react'
import { getLoyaltyProgress, type LoyaltyProgress } from '../lib/preorderApi'
export default function LoyaltyProgressCard() {
  const [p, setP] = useState<LoyaltyProgress | null>(null)
  useEffect(() => { void getLoyaltyProgress().then(setP) }, [])
  if (!p || !p.current) return null
  return (
    <section className="card space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink">Уровень: {p.current.title}</h2>
          <p className="text-sm text-ink-secondary">{p.current.perks || 'Участник программы'}</p>
        </div>
        <span className="text-[13px] text-ink-secondary">{p.cups} чашек</span>
      </div>
      <div className="h-2 rounded-full bg-line overflow-hidden"><div className="h-full bg-brand" style={{ width: `${Math.round(p.progress * 100)}%` }} /></div>
      {p.next ? (
        <p className="text-[13px] text-ink-secondary">До уровня «{p.next.title}»: <b className="text-ink">{p.cupsToNext}</b> чашек · {p.next.perks || ''}</p>
      ) : (
        <p className="text-[13px] text-ok font-semibold">Максимальный уровень достигнут</p>
      )}
    </section>
  )
}

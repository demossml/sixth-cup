import { useEffect, useState } from 'react'
import { joinDrop, listDrops, type LimitedDrop } from '../lib/preorderApi'
const fmt = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
export default function DropsCard() {
  const [drops, setDrops] = useState<LimitedDrop[]>([])
  const [msg, setMsg] = useState('')
  useEffect(() => { void listDrops().then(setDrops) }, [])
  if (!drops.length) return null
  return (
    <section className="card space-y-3">
      <h2 className="text-base font-semibold text-ink">Лимитированные дропы</h2>
      {drops.map((d) => (
        <div key={d.id} className="rounded-2xl border border-line p-3 space-y-1.5">
          <div className="font-semibold text-ink">{d.title}</div>
          {d.description && <p className="text-sm text-ink-secondary">{d.description}</p>}
          <p className="text-[12px] text-ink-tertiary">{d.startsAt > Date.now() ? `Старт: ${fmt(d.startsAt)}` : `До: ${fmt(d.endsAt)}`} · в листе ожидания: {d.waitlisted}</p>
          {!d.joined ? <button type="button" className="btn min-h-10 w-full" onClick={async () => { const r = await joinDrop(d.id); if (r.ok) { setDrops((x) => x.map((v) => v.id === d.id ? { ...v, joined: true, waitlisted: r.waitlisted ?? v.waitlisted } : v)) } else setMsg('Не удалось записаться') }}>Записаться в лист ожидания</button> : <p className="text-sm text-ok font-semibold">Вы в листе ожидания</p>}
        </div>
      ))}
      {msg && <p className="text-sm text-bad">{msg}</p>}
    </section>
  )
}

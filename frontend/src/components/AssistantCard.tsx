import { useState } from 'react'
import { askAssistant, type AssistantReply } from '../lib/preorderApi'
export default function AssistantCard() {
  const [q, setQ] = useState('')
  const [reply, setReply] = useState<AssistantReply | null>(null)
  const [busy, setBusy] = useState(false)
  const ask = async (text = q) => {
    if (!text.trim() || busy) return
    setBusy(true)
    const r = await askAssistant(text.trim())
    setReply(r)
    setBusy(false)
  }
  return (
    <section className="card space-y-3">
      <h2 className="text-base font-semibold text-ink">Помощник 6.7</h2>
      <p className="text-sm text-ink-secondary">Спросите про заказ, любимый напиток или что выбрать.</p>
      <div className="flex gap-2">
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void ask() }} placeholder="Например: что посоветуешь?" />
        <button type="button" className="btn" disabled={busy || !q.trim()} onClick={() => void ask()}>{busy ? '…' : 'Спросить'}</button>
      </div>
      {reply && (
        <div className="rounded-2xl bg-brand-tint px-3.5 py-3 text-[14px] leading-5 text-ink">
          <p>{reply.reply}</p>
          {reply.suggestions?.length ? <div className="mt-2 flex flex-wrap gap-2">{reply.suggestions.map((s) => <button key={s} type="button" className="rounded-full bg-white px-3 py-1.5 text-[12px] border border-line" onClick={() => { setQ(s); void ask(s) }}>{s}</button>)}</div> : null}
        </div>
      )}
    </section>
  )
}

import { useState } from 'react'
import { askAssistant, type AssistantReply } from '../lib/preorderApi'
export default function AssistantCard() {
  const [q, setQ] = useState('')
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string; suggestions?: string[] }>>([])
  const [busy, setBusy] = useState(false)
  const ask = async (text = q) => {
    if (!text.trim() || busy) return
    setBusy(true)
    setMessages((prev) => [...prev, { role: 'user', text: text.trim() }])
    const r: AssistantReply | null = await askAssistant(text.trim())
    if (r) setMessages((prev) => [...prev, { role: 'assistant', text: r.reply, suggestions: r.suggestions }])
    setQ('')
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
      {messages.length > 0 && (
        <div className="max-h-72 space-y-2 overflow-y-auto">
          {messages.map((m, i) => (
            <div key={i} className={m.role === 'user' ? 'ml-auto max-w-[85%] rounded-2xl bg-brand px-3 py-2 text-[13px] text-white' : 'mr-auto max-w-[90%] rounded-2xl bg-brand-tint px-3.5 py-3 text-[14px] leading-5 text-ink'}>
              <p>{m.text}</p>
              {m.suggestions?.length ? <div className="mt-2 flex flex-wrap gap-2">{m.suggestions.map((s) => <button key={s} type="button" className="rounded-full bg-white px-3 py-1.5 text-[12px] border border-line text-ink" onClick={() => void ask(s)}>{s}</button>)}</div> : null}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

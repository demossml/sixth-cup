import { useState } from 'react'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import { Badge, Button, Card, ErrorBox, Spinner, useToast } from '../ui/kit'

type Proposal = {
  id: number
  storeUuid: string
  month: string
  title: string
  summary: string | null
  reason: string | null
  status: string
  createdAt: number
  diff: Array<{ type: string; day: string; employeeName: string | null; before: unknown; after: unknown }>
  decisionNote?: string | null
}

export default function AgentProposalsTab({ onChanged }: { storeUuid: string; month: string; onChanged?: () => void }) {
  const list = useApi<{ ok: boolean; proposals: Proposal[] }>('/timesheet/proposals?status=pending&limit=100')
  const { push } = useToast()
  const [busy, setBusy] = useState<number | null>(null)
  const act = async (p: Proposal, action: 'approve' | 'reject') => {
    let note: string | null = null
    if (action === 'reject') {
      note = window.prompt('Причина отклонения предложения агента') ?? null
      if (note === null) return
    }
    setBusy(p.id)
    try {
      const endpoint = action === 'approve' ? `/timesheet/proposals/${p.id}/approve` : `/timesheet/proposals/${p.id}/reject`
      await api(endpoint, { method: 'POST', body: action === 'reject' ? { note } : {} })
      push(action === 'approve' ? 'Предложение применено' : 'Предложение отклонено')
      list.reload()
      onChanged?.()
    } catch (e) {
      push(e instanceof Error ? e.message : 'Ошибка обработки предложения', 'bad')
    } finally { setBusy(null) }
  }
  if (list.error) return <ErrorBox message={list.error} onRetry={list.reload} />
  if (!list.data) return <Spinner />
  const rows = list.data.proposals
  if (!rows.length) return <Card><div className="muted">Нет предложений агента, ожидающих решения.</div></Card>
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {rows.map((p) => (
        <Card key={p.id}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 600 }}>#{p.id} · {p.title}</div>
              <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Точка {p.storeUuid} · месяц {p.month} · {new Date(p.createdAt).toLocaleString('ru-RU')}</div>
            </div>
            <Badge tone="warn">Ожидает решения</Badge>
          </div>
          {p.summary && <div style={{ marginTop: 8 }}>{p.summary}</div>}
          {p.reason && <div style={{ marginTop: 4, fontSize: 12, color: 'var(--c-fg-muted)' }}>Причина: {p.reason}</div>}
          <div style={{ marginTop: 10, display: 'grid', gap: 6 }}>
            {p.diff.map((d, i) => (
              <div key={i} style={{ border: '1px solid #e3e5ea', borderRadius: 8, padding: 8, fontSize: 12 }}>
                <b>{d.type}</b> · {d.day} · {d.employeeName ?? '—'}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 4 }}>
                  <div><span style={{ color: 'var(--c-fg-muted)' }}>Было:</span><pre style={{ margin: '4px 0', whiteSpace: 'pre-wrap' }}>{JSON.stringify(d.before, null, 2)}</pre></div>
                  <div><span style={{ color: 'var(--c-fg-muted)' }}>Станет:</span><pre style={{ margin: '4px 0', whiteSpace: 'pre-wrap' }}>{JSON.stringify(d.after, null, 2)}</pre></div>
                </div>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
            <Button size="sm" loading={busy === p.id} onClick={() => void act(p, 'approve')}>Применить</Button>
            <Button size="sm" variant="secondary" disabled={busy === p.id} onClick={() => void act(p, 'reject')}>Отклонить</Button>
          </div>
        </Card>
      ))}
    </div>
  )
}

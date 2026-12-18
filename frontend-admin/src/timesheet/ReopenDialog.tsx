import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { Button, Field, Input } from '../ui/kit'

export default function ReopenDialog({
  open, periodId, periodKey, posted, onClose, onDone,
}: {
  open: boolean; periodId: number | null; periodKey: string; posted: boolean; onClose: () => void; onDone: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => { if (open) { setErr('') } }, [open, periodId])
  if (!open || !periodId) return null
  const submit = async () => {
    setBusy(true); setErr('')
    try {
      await api(`/timesheet/periods/${periodId}/reopen`, { method: 'POST', body: { reason: 'Открытие периода для исправления', confirmation: 'ОТКРЫТЬ' } })
      onDone(); onClose()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Не удалось открыть период') } finally { setBusy(false) }
  }
  return (
    <div className="st-confirm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Открыть период" className="st-confirm" style={{ maxWidth: 560, width: 'calc(100vw - 24px)' }}>
        <h2 className="st-confirm__title">{posted ? 'Открыть проведённый период' : 'Открыть закрытый период'} · {periodKey}</h2>
        <div style={{ fontSize: 12, color: '#667085', marginBottom: 8 }}>
          {posted ? 'Будет создана обратная проводка и новая ревизия. Доступно только владельцу.' : 'Предыдущий снимок сохранится, ревизия увеличится.'} Все действия попадут в аудит.
        </div>
        {err && <div style={{ color: '#b04a4a', fontSize: 12, marginTop: 8 }}>{err}</div>}
        <div className="st-confirm__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>Отмена</Button>
          <Button variant="danger" onClick={() => void submit()} loading={busy}>Открыть для исправления</Button>
        </div>
      </div>
    </div>
  )
}

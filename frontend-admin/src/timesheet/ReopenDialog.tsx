import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { Button, Field, Input } from '../ui/kit'

export default function ReopenDialog({
  open, periodId, periodKey, posted, onClose, onDone,
}: {
  open: boolean; periodId: number | null; periodKey: string; posted: boolean; onClose: () => void; onDone: () => void
}) {
  const [reason, setReason] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [secret, setSecret] = useState('')
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => { if (open) { setReason(''); setConfirmation(''); setSecret(''); setAck(false); setErr('') } }, [open, periodId])
  if (!open || !periodId) return null
  const submit = async () => {
    if (reason.trim().length < 10) { setErr('Причина должна быть не короче 10 символов'); return }
    if (confirmation.trim().toUpperCase() !== 'ЗАКРЫТЬ') { setErr('Для подтверждения введите слово ЗАКРЫТЬ'); return }
    if (!ack) { setErr('Подтвердите, что изменение будет зафиксировано в истории'); return }
    setBusy(true); setErr('')
    try {
      await api(`/timesheet/periods/${periodId}/reopen`, { method: 'POST', body: { reason: reason.trim(), confirmation: confirmation.trim(), reopenSecret: secret.trim() || undefined } })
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
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, margin: '8px 0' }}>
          <input id="ts-reopen-ack" type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          <label htmlFor="ts-reopen-ack">Я понимаю последствия и подтверждаю изменение периода</label>
        </div>
        <Field label="Причина (обязательно, минимум 10 символов)">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Например: ошибка корректировки сотрудника, согласовано с бухгалтером" />
        </Field>
        <Field label="Подтверждение: введите ЗАКРЫТЬ">
          <Input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} autoComplete="off" />
        </Field>
        <Field label="Секрет / пароль повторного открытия (если настроен)">
          <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
        </Field>
        {err && <div style={{ color: '#b04a4a', fontSize: 12, marginTop: 8 }}>{err}</div>}
        <div className="st-confirm__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>Отмена</Button>
          <Button variant="danger" onClick={() => void submit()} loading={busy}>Открыть для исправления</Button>
        </div>
      </div>
    </div>
  )
}

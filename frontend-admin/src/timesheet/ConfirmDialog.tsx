import { useEffect, useState } from 'react'
import { Button, Drawer, Field, Input } from '../ui/kit'

export default function ConfirmDialog({
  open, title, text, confirmLabel = 'Подтвердить', danger = false, reasonRequired = false, reasonLabel = 'Причина', reasonPlaceholder, busy = false, onClose, onConfirm,
}: {
  open: boolean
  title: string
  text: string
  confirmLabel?: string
  danger?: boolean
  reasonRequired?: boolean
  reasonLabel?: string
  reasonPlaceholder?: string
  busy?: boolean
  onClose: () => void
  onConfirm: (reason: string) => void | Promise<void>
}) {
  const [reason, setReason] = useState('')
  const [err, setErr] = useState('')
  useEffect(() => { if (open) { setReason(''); setErr('') } }, [open])
  const confirm = async () => {
    if (reasonRequired && !reason.trim()) { setErr('Укажите причину'); return }
    setErr('')
    try { await onConfirm(reason.trim()) } catch (e) { setErr(e instanceof Error ? e.message : 'Ошибка') }
  }
  return (
    <Drawer open={open} onClose={onClose} title={title}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 13, lineHeight: 1.45 }}>{text}</div>
        {(reasonRequired || reasonLabel) && (
          <Field label={`${reasonLabel}${reasonRequired ? ' (обязательно)' : ' (необязательно)'}`}>
            <Input value={reason} onChange={(e) => { setReason(e.target.value); setErr('') }} placeholder={reasonPlaceholder || 'Коротко опишите причину'} disabled={busy} />
          </Field>
        )}
        {err && <div style={{ color: '#b04a4a', fontSize: 12 }}>{err}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Отмена</Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={() => void confirm()} loading={busy} disabled={reasonRequired && !reason.trim()}>{confirmLabel}</Button>
        </div>
      </div>
    </Drawer>
  )
}

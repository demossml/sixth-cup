import { useEffect, useState } from 'react'
import { Button, Drawer, Field, Input, Select } from '../ui/kit'

export type ReplaceReasonKind = 'other_login' | 'replacement' | 'other'

export default function ReplaceReasonDialog({
  open, toName, previousName, onClose, onConfirm,
}: {
  open: boolean
  toName: string
  previousName?: string
  onClose: () => void
  onConfirm: (reason: string) => void | Promise<void>
}) {
  const [kind, setKind] = useState<ReplaceReasonKind>('other_login')
  const [detail, setDetail] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => { if (open) { setKind('other_login'); setDetail(''); setErr(''); setBusy(false) } }, [open])
  const confirm = async () => {
    if (kind === 'other' && !detail.trim()) { setErr('Для пункта «Прочее» напишите, что сделали'); return }
    const reason = kind === 'other_login'
      ? 'Работал не под своим логином'
      : kind === 'replacement'
        ? (detail.trim() ? `Замена сотрудника: ${detail.trim()}` : 'Замена сотрудника')
        : detail.trim()
    setBusy(true); setErr('')
    try { await onConfirm(reason); onClose() }
    catch (e) { setErr(e instanceof Error ? e.message : 'Ошибка сохранения причины') }
    finally { setBusy(false) }
  }
  return (
    <Drawer open={open} onClose={onClose} title="Причина замены фактического работника">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 12, color: '#667085' }}>
          Фактически работал: <b style={{ color: '#1c1f24' }}>{previousName || 'не указан'}</b><br />
          Выбранный сотрудник: <b style={{ color: '#1c1f24' }}>{toName}</b>
        </div>
        <Field label="Причина">
          <Select value={kind} onChange={(e) => { setKind(e.target.value as ReplaceReasonKind); setErr('') }}>
            <option value="other_login">Работал не под своим логином</option>
            <option value="replacement">Замена сотрудника в связи с...</option>
            <option value="other">Прочее</option>
          </Select>
        </Field>
        {kind === 'replacement' && (
          <Field label="В связи с чем (необязательно)">
            <Input value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Например: замена заболевшего сотрудника" />
          </Field>
        )}
        {kind === 'other' && (
          <Field label="Что сделали / причина (обязательно)">
            <Input value={detail} onChange={(e) => { setDetail(e.target.value); setErr('') }} placeholder="Опишите, что произошло" />
          </Field>
        )}
        {err && <div style={{ color: '#b04a4a', fontSize: 12 }}>{err}</div>}
        <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Отмена</Button>
          <Button onClick={() => void confirm()} loading={busy} disabled={kind === 'other' && !detail.trim()}>Применить замену</Button>
        </div>
      </div>
    </Drawer>
  )
}

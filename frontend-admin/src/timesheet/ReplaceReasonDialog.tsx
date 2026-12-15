import { useEffect, useState } from 'react'
import { Button, Drawer, Field, Input, Select } from '../ui/kit'

export type ReplaceReasonCode = 'worked_under_other_login' | 'employee_replacement' | 'other'
export type ReplaceReasonPayload = { reasonCode: ReplaceReasonCode; reasonDetail: string | null; reason: string }

export function makeReplaceReason(code: ReplaceReasonCode, detailRaw: string): ReplaceReasonPayload {
  const detail = detailRaw.trim()
  if (code === 'worked_under_other_login') return { reasonCode: code, reasonDetail: null, reason: 'Работал не под своим паролем' }
  if (code === 'employee_replacement') return { reasonCode: code, reasonDetail: detail || null, reason: detail ? `Менял сотрудника: ${detail}` : 'Менял сотрудника' }
  return { reasonCode: code, reasonDetail: detail || null, reason: detail || 'Прочее' }
}

export default function ReplaceReasonDialog({
  open, toName, previousName, onClose, onConfirm,
}: {
  open: boolean
  toName: string
  previousName?: string
  onClose: () => void
  onConfirm: (payload: ReplaceReasonPayload) => void | Promise<void>
}) {
  const [kind, setKind] = useState<ReplaceReasonCode>('worked_under_other_login')
  const [detail, setDetail] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => { if (open) { setKind('worked_under_other_login'); setDetail(''); setErr(''); setBusy(false) } }, [open])
  const confirm = async () => {
    if (kind === 'other' && !detail.trim()) { setErr('Для пункта «Прочее» напишите, что сделали'); return }
    setBusy(true); setErr('')
    try { await onConfirm(makeReplaceReason(kind, detail)); onClose() }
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
          <Select value={kind} onChange={(e) => { setKind(e.target.value as ReplaceReasonCode); setErr('') }}>
            <option value="worked_under_other_login">Работал не под своим паролем</option>
            <option value="employee_replacement">Менял сотрудника</option>
            <option value="other">Прочее</option>
          </Select>
        </Field>
        {kind === 'employee_replacement' && (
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

import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { Button, Drawer, Field, Input, Select } from '../ui/kit'

export default function DayOverrideDialog({
  open, storeUuid, month, defaultDay, onClose, onDone,
}: {
  open: boolean; storeUuid: string; month: string; defaultDay?: string
  onClose: () => void; onDone: (message: string) => void
}) {
  const [day, setDay] = useState(defaultDay || `${month}-01`)
  const [mode, setMode] = useState<'off' | 'short' | 'work'>('off')
  const [start, setStart] = useState('09:00')
  const [end, setEnd] = useState('18:00')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => { if (open) { setDay(defaultDay || `${month}-01`); setErr(''); setMode('off'); setReason('') } }, [open, month, defaultDay])
  const save = async () => {
    setBusy(true); setErr('')
    try {
      const r = await api<{ count: number; employees: number }>('/timesheet/day-override', {
        method: 'POST',
        body: { storeUuid, month, day, mode, start: mode === 'off' ? null : start, end: mode === 'off' ? null : end, reason },
      })
      onDone(`День ${day}: обновлено сотрудников ${r.employees}, дней ${r.count}`)
      onClose()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Ошибка') } finally { setBusy(false) }
  }
  return (
    <Drawer open={open} onClose={onClose} title="Изменить день для всех сотрудников">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 12, color: '#667085' }}>Помечает день как ручное исключение: шаблон недели не перезапишет его в режиме «Заменить шаблонные дни».</div>
        <Field label="День"><Input type="date" value={day} onChange={(e) => setDay(e.target.value)} min={`${month}-01`} max={`${month}-31`} /></Field>
        <Field label="Режим">
          <Select value={mode} onChange={(e) => setMode(e.target.value as 'off' | 'short' | 'work')}>
            <option value="off">Выходной для всех</option>
            <option value="short">Сокращённый/рабочий день для всех</option>
            <option value="work">Рабочий день для всех</option>
          </Select>
        </Field>
        {mode !== 'off' && (
          <div style={{ display: 'flex', gap: 8 }}>
            <Field label="Начало"><Input type="time" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
            <Field label="Конец"><Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
          </div>
        )}
        <Field label="Причина / заметка"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Например, праздник / ремонт" /></Field>
        {err && <div style={{ color: '#b04a4a', fontSize: 12 }}>{err}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Отмена</Button>
          <Button onClick={() => void save()} loading={busy} disabled={!day || !storeUuid}>Применить ко всем</Button>
        </div>
      </div>
    </Drawer>
  )
}

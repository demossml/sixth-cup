import { useEffect, useState } from 'react'
import { Button, Drawer, Field, Input, Select } from '../ui/kit'

export default function AddShiftDialog({
  open, day, employees, defaultStart, defaultEnd, onClose, onSave,
}: {
  open: boolean; day: string
  employees: Array<{ id: number; name: string }>
  defaultStart: string; defaultEnd: string
  onClose: () => void
  onSave: (staffId: number, start: string, end: string) => void | Promise<void>
}) {
  const [staffId, setStaffId] = useState<number>(0)
  const [start, setStart] = useState(defaultStart)
  const [end, setEnd] = useState(defaultEnd)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setStaffId(employees[0]?.id ?? 0)
    setStart(defaultStart); setEnd(defaultEnd); setBusy(false)
  }, [open, day, employees, defaultStart, defaultEnd])
  return (
    <Drawer open={open} onClose={onClose} title={`Добавить смену · ${day || 'день'}`}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 12, color: '#667085' }}>Выберите сотрудника из Эвотора. Часы по умолчанию подставлены из шаблона недели; их можно изменить вручную.</div>
        <Field label="Сотрудник">
          <Select value={staffId} onChange={(e) => setStaffId(Number(e.target.value))}>
            {employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </Select>
        </Field>
        <div style={{ display: 'flex', gap: 8 }}>
          <Field label="Начало"><Input type="time" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="Конец"><Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Отмена</Button>
          <Button loading={busy} disabled={!staffId || !start || !end} onClick={async () => { setBusy(true); try { await onSave(staffId, start, end) } finally { setBusy(false) } }}>Добавить смену</Button>
        </div>
      </div>
    </Drawer>
  )
}

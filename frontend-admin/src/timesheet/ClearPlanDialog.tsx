import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { Button, Drawer, Field, Input, Select } from '../ui/kit'
import type { Employee } from './types'

export default function ClearPlanDialog({
  open, storeUuid, month, employees, defaultStaffId, defaultDay, onClose, onDone,
}: {
  open: boolean; storeUuid: string; month: string; employees: Employee[]
  defaultStaffId?: number | null; defaultDay?: string | null
  onClose: () => void; onDone: (message: string) => void
}) {
  const [scope, setScope] = useState<'cell' | 'day' | 'employee_month' | 'month'>(defaultStaffId && defaultDay ? 'cell' : 'month')
  const [staffId, setStaffId] = useState<number>(defaultStaffId ?? employees[0]?.id ?? 0)
  const [day, setDay] = useState(defaultDay || `${month}-01`)
  const [reason, setReason] = useState('')
  const [includeOverrides, setIncludeOverrides] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setStaffId(defaultStaffId ?? employees[0]?.id ?? 0)
    setDay(defaultDay || `${month}-01`)
    setScope(defaultStaffId && defaultDay ? 'cell' : 'month')
    setReason(''); setErr(''); setIncludeOverrides(false)
  }, [open, month, defaultStaffId, defaultDay, employees])
  const submit = async () => {
    setBusy(true); setErr('')
    try {
      const r = await api<{ deleted: number; lockedDays: string[]; requiresReason?: boolean }>('/timesheet/plan/delete', {
        method: 'POST',
        body: {
          storeUuid, month, scope,
          staffId: (scope === 'cell' || scope === 'employee_month') ? staffId : null,
          day: (scope === 'cell' || scope === 'day') ? day : null,
          reason: reason.trim() || null,
          includeOverrides,
        },
      })
      onDone(`Очищено дней плана: ${r.deleted}${r.lockedDays?.length ? ` (закрытых дней: ${r.lockedDays.length}, причина зафиксирована)` : ''}`)
      onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Ошибка удаления')
    } finally { setBusy(false) }
  }
  return (
    <Drawer open={open} onClose={onClose} title="Очистить план">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 12, color: '#667085' }}>Удаляется только план. Факт Эвотора, override-корректировки и проводки не удаляются. Для закрытых/проведённых дней нужна причина.</div>
        <Field label="Что очистить">
          <Select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
            <option value="cell">Выбранный сотрудник · выбранный день</option>
            <option value="day">Все сотрудники · выбранный день</option>
            <option value="employee_month">Выбранный сотрудник · весь месяц</option>
            <option value="month">Весь месяц · все сотрудники</option>
          </Select>
        </Field>
        {(scope === 'cell' || scope === 'employee_month') && (
          <Field label="Сотрудник"><Select value={staffId} onChange={(e) => setStaffId(Number(e.target.value))}>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</Select></Field>
        )}
        {(scope === 'cell' || scope === 'day') && (
          <Field label="День"><Input type="date" value={day} onChange={(e) => setDay(e.target.value)} min={`${month}-01`} max={`${month}-31`} /></Field>
        )}
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
          <input type="checkbox" checked={includeOverrides} onChange={(e) => setIncludeOverrides(e.target.checked)} />
          Также удалить корректировки факта за эти дни (вернуть факт Эвотора)
        </label>
        <Field label="Причина (обязательна для закрытых/проведённых дней)">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Например: ошибочно заполнили, пересобираем месяц" />
        </Field>
        {err && <div style={{ color: '#b04a4a', fontSize: 12 }}>{err}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Отмена</Button>
          <Button variant="danger" onClick={() => void submit()} loading={busy}>Удалить план</Button>
        </div>
      </div>
    </Drawer>
  )
}

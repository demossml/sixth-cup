import { useEffect, useMemo, useState } from 'react'
import { Button, Select } from '../ui/kit'
import ReplaceReasonDialog, { type ReplaceReasonPayload } from './ReplaceReasonDialog'
import type { Employee, TSResp } from './types'
import { actualsForCell, employeeFirstName, planText } from './types'

export default function QuickReplaceBar({
  ts, selected, locked, onReplace, onMatch, onAddPlan, onDeletePlan, onOpenDrawer, onClose, busy,
}: {
  ts: TSResp | null
  selected: { staffId: number; day: string } | null
  locked: boolean
  onReplace: (input: { staffId: number; day: string; effectiveStaffId: number; minutesOverride: number | null; reason: string; reasonCode: ReplaceReasonPayload['reasonCode']; reasonDetail: string | null }) => void | Promise<void>
  onMatch: (day: string, overrideIds?: number[]) => void | Promise<void>
  onAddPlan: (start: string, end: string) => void | Promise<void>
  onDeletePlan: () => void | Promise<void>
  onOpenDrawer: () => void
  onClose: () => void
  busy?: boolean
}) {
  const emp = selected && ts ? ts.employees.find((e) => e.id === selected.staffId) : undefined
  const plan = selected && ts ? ts.planned.find((p) => p.staffId === selected.staffId && p.day === selected.day) : undefined
  const rec = selected && ts ? ts.reconciliation.find((r) => r.staffId === selected.staffId && r.day === selected.day) : undefined
  const rawActual = selected && ts ? ts.rawActual.filter((a) => a.day === selected.day) : []
  const cellActual = selected && ts ? actualsForCell(ts, selected.staffId, selected.day) : []
  const defaultEffectiveId = useMemo(() => {
    if (!ts || !selected) return selected?.staffId ?? 0
    const hit = cellActual[0] ?? rawActual[0]
    const uuid = hit?.employeeUuid
    const found = uuid ? ts.employees.find((e) => e.evotorEmployeeUuid === uuid || `staff:${e.id}` === uuid) : undefined
    if (found) return found.id
    if (hit?.employeeName) {
      const byName = ts.employees.find((e) => e.name === hit.employeeName)
      if (byName) return byName.id
    }
    return selected.staffId
  }, [ts, selected, cellActual, rawActual])
  const [effectiveStaffId, setEffectiveStaffId] = useState<number>(defaultEffectiveId)
  const [minutes, setMinutes] = useState('')
  const [reasonOpen, setReasonOpen] = useState(false)
  useEffect(() => {
    setEffectiveStaffId(defaultEffectiveId)
    const m = cellActual.reduce((sum, a) => sum + (a.minutes || 0), 0) || rec?.rawMinutes || rec?.plannedMinutes || 0
    setMinutes(m ? String(Math.round(Number(m))) : '')
  }, [selected?.staffId, selected?.day, defaultEffectiveId, cellActual, rec?.rawMinutes, rec?.plannedMinutes])
  if (!selected || !ts || !emp) return null
  const factNames = cellActual.map((a) => a.employeeName || '—').filter(Boolean).join(', ') || rawActual.map((a) => a.employeeName || '—').filter(Boolean).join(', ') || 'нет факта'
  const tmpl = ts.templateStatus?.template
  const dow = (new Date(`${selected.day}T00:00:00Z`).getUTCDay() + 6) % 7
  const tday = tmpl?.days?.find((d) => d.weekday === dow)
  const defStart = tday?.status === 'work' && tday.start ? tday.start : (tmpl?.workdayStart || '09:00')
  const defEnd = tday?.status === 'work' && tday.end ? tday.end : (tmpl?.workdayEnd || '18:00')
  const minutesNum = minutes.trim() === '' ? null : Number(minutes)
  const toEmp = ts.employees.find((e) => e.id === effectiveStaffId)
  return (
    <>
    <div className="ts-toolbar" style={{ background: '#f7f8fa', border: '1px solid #e3e5ea', borderRadius: 10, padding: '8px 10px', marginBottom: 10, alignItems: 'end' }}>
      <div style={{ fontSize: 12, marginRight: 8 }}>
        <b title={emp.name}>{employeeFirstName(emp)}</b> · {selected.day}<br />
        <span style={{ color: '#667085' }}>План: {planText(plan) || '—'} · Факт: {factNames}</span>
      </div>
      <label style={{ fontSize: 11, color: '#667085' }}>
        Кто фактически работал<br />
        <Select value={effectiveStaffId} disabled={locked} onChange={(e) => setEffectiveStaffId(Number(e.target.value))} style={{ minWidth: 170, marginTop: 2 }}>
          {ts.employees.map((e: Employee) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </Select>
      </label>
      <label style={{ fontSize: 11, color: '#667085' }}>
        Минуты (пусто = как в Эвоторе/плане)<br />
        <input value={minutes} disabled={locked} onChange={(e) => setMinutes(e.target.value.replace(/[^0-9]/g, ''))} inputMode="numeric" style={{ border: '1px solid #e3e5ea', borderRadius: 8, padding: '7px 8px', width: 90, marginTop: 2 }} />
      </label>
      {(!plan || plan.status === 'off') && <Button size="sm" variant="secondary" disabled={locked || busy} onClick={() => void onAddPlan(defStart, defEnd)}>Поставить смену {defStart}–{defEnd}</Button>}
      {plan && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void onDeletePlan()}>Удалить смену</Button>}
      <Button size="sm" disabled={locked || busy || !(effectiveStaffId > 0)} loading={busy} onClick={() => setReasonOpen(true)}>Заменить факт</Button>
      <Button size="sm" variant="secondary" disabled={locked || busy} onClick={() => void onMatch(selected.day, cellActual.map((a) => a.overrideId).filter((x): x is number => typeof x === 'number'))}>Вернуть как в Эвоторе</Button>
      <Button size="sm" variant="ghost" onClick={onOpenDrawer}>Подробнее…</Button>
      <Button size="sm" variant="ghost" onClick={onClose}>Скрыть</Button>
    </div>
    <ReplaceReasonDialog open={reasonOpen} previousName={factNames} toName={toEmp ? employeeFirstName(toEmp) : 'Сотрудник'} onClose={() => setReasonOpen(false)} onConfirm={(p) => onReplace({ staffId: selected.staffId, day: selected.day, effectiveStaffId, minutesOverride: minutesNum, reason: p.reason, reasonCode: p.reasonCode, reasonDetail: p.reasonDetail })} />
    </>
  )
}

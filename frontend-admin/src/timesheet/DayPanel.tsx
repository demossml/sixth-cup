import { useEffect, useMemo, useState } from 'react'
import { Button, Drawer, Field, Input, Select } from '../ui/kit'
import type { TSResp } from './types'
import { actualsForCell, employeeFirstName, employeeForActual, planText, templateHoursForDay } from './types'

export default function DayPanel({
  open, day, ts, locked, canDelete = false, busy, onClose, onSelectShift, onAddShift, onDayOverride, onClearDay,
}: {
  open: boolean
  day: string
  ts: TSResp | null
  locked: boolean
  canDelete?: boolean
  busy?: string
  onClose: () => void
  onSelectShift: (staffId: number, day: string) => void
  onAddShift: (staffId: number, day: string, start: string, end: string) => Promise<boolean>
  onDayOverride: () => void
  onClearDay: () => void
}) {
  const tpl = ts?.templateStatus?.template ?? null
  const defaults = templateHoursForDay(tpl, day || '')
  const [query, setQuery] = useState('')
  const [staffId, setStaffId] = useState<number>(0)
  const [start, setStart] = useState(defaults.start)
  const [end, setEnd] = useState(defaults.end)
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    if (!open) return
    setStaffId(0); setQuery(''); setStart(defaults.start); setEnd(defaults.end); setAdding(false)
  }, [open, day, defaults.start, defaults.end])
  const employees = useMemo(() => {
    const list = ts?.employees ?? []
    const q = query.trim().toLowerCase()
    return q ? list.filter((e) => e.name.toLowerCase().includes(q) || (e.firstName || '').toLowerCase().includes(q)) : list
  }, [ts?.employees, query])
  const entries = useMemo(() => {
    if (!ts || !day) return []
    const rows = ts.employees.map((emp) => {
      const plan = ts.planned.find((p) => p.staffId === emp.id && p.day === day)
      const rec = ts.reconciliation.find((r) => r.staffId === emp.id && r.day === day)
      const cellActual = actualsForCell(ts, emp.id, day)
      const effEmp = employeeForActual(ts, cellActual[0])
      const displayEmp = effEmp && effEmp.id !== emp.id ? effEmp : emp
      const factNames = cellActual.map((a) => a.employeeName).filter(Boolean).join(', ') || rec?.actual?.map((a) => a.employeeName).filter(Boolean).join(', ') || ''
      return { emp, displayEmp, plan, rec, factNames, hasActual: cellActual.length > 0 }
    }).filter((x) => x.plan || x.rec || x.hasActual)
    const unknown = ts.reconciliation.filter((r) => r.day === day && r.staffId == null).map((r) => ({ emp: null, displayEmp: null, plan: undefined, rec: r, factNames: r.employeeName || 'Сотрудник не определён', hasActual: true }))
    return [...rows, ...unknown]
  }, [ts, day])

  const add = async () => {
    if (!staffId || !day) return
    setAdding(true)
    try {
      const ok = await onAddShift(staffId, day, start, end)
      if (ok) { setStaffId(0); setQuery('') }
    } finally { setAdding(false) }
  }

  return (
    <Drawer open={open} onClose={onClose} title={day ? `День · ${day}` : 'День'} wide>
      {ts && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 12, color: '#667085' }}>
            Рабочий день по шаблону: <b>{defaults.start}–{defaults.end}</b> · сотрудники выбираются вручную из Эвотора.
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button size="sm" variant="secondary" disabled={locked} onClick={onDayOverride}>Изменить день для всех…</Button>
            <Button size="sm" variant="ghost" disabled={!canDelete || busy === 'delete'} onClick={onClearDay}>Очистить план дня</Button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {entries.map(({ emp, displayEmp, plan, rec, factNames, hasActual }, idx) => (
              <button key={emp ? `e-${emp.id}-${idx}` : `u-${idx}`} type="button" disabled={!emp} onClick={() => { if (emp) { onSelectShift(emp.id, day); onClose() } }} style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', border: '1px solid #e3e5ea', borderRadius: 9, padding: 9, background: '#fff', cursor: emp ? 'pointer' : 'default' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#2f6bff', flex: 'none' }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <b>{displayEmp ? employeeFirstName(displayEmp) : (rec?.employeeName || 'Сотрудник не определён')}</b>
                  {emp && displayEmp && displayEmp.id !== emp.id && <span style={{ fontSize: 11, color: '#667085' }}> (план: {employeeFirstName(emp)})</span>}
                  <span style={{ display: 'block', fontSize: 11, color: '#667085' }}>
                    {plan ? `План: ${planText(plan)}` : 'План: —'}{factNames ? ` · Факт: ${factNames}` : hasActual ? ' · Факт: есть' : ' · Факт: нет'}
                  </span>
                </span>
              </button>
            ))}
            {!entries.length && <div style={{ fontSize: 12, color: '#667085' }}>Смен на этот день пока нет.</div>}
          </div>
          <div style={{ borderTop: '1px solid #e3e5ea', paddingTop: 12 }}>
            <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>Добавить сотрудника</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Field label="Поиск сотрудника"><Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Начните вводить имя" disabled={locked} /></Field>
              <Field label="Сотрудник из Эвотора">
                <Select value={staffId || ''} disabled={locked} onChange={(e) => setStaffId(Number(e.target.value))}>
                  <option value="">— выберите сотрудника —</option>
                  {employees.map((e) => <option key={e.id} value={e.id} title={e.name}>{employeeFirstName(e)} · {e.name}</option>)}
                </Select>
              </Field>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <Field label="Начало"><Input type="time" value={start} disabled={locked} onChange={(e) => setStart(e.target.value)} /></Field>
                <Field label="Конец"><Input type="time" value={end} disabled={locked} onChange={(e) => setEnd(e.target.value)} /></Field>
              </div>
              <Button onClick={() => void add()} loading={adding} disabled={locked || !staffId || !start || !end}>Добавить смену</Button>
            </div>
          </div>
        </div>
      )}
    </Drawer>
  )
}

import { useEffect, useMemo, useState } from 'react'
import { Button, Drawer, Field, Input, Select } from '../ui/kit'
import type { Employee, TSResp } from './types'
import { employeeFirstName, templateHoursForDay } from './types'
import { resolveDayEntries, type DayEntry } from './dayEntries'

export default function DayPanel({
  open, day, ts, locked, canDelete = true, busy, onClose, onSelectShift, onAddShift, onDayOverride, onClearDay,
  onApproveReplacement, onOtherLogin,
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
  onApproveReplacement?: (entry: DayEntry) => void | Promise<void>
  onOtherLogin?: (entry: DayEntry) => void | Promise<void>
}) {
  const tpl = ts?.templateStatus?.template ?? null
  const defaults = useMemo(() => templateHoursForDay(tpl, day || ''), [tpl, day])
  const [staffId, setStaffId] = useState(0)
  const [query, setQuery] = useState('')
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
  const entries = useMemo(() => (ts && day ? resolveDayEntries(ts, day) : []), [ts, day])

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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {entries.map((entry) => {
              const planEmp = entry.planEmp
              const factEmp = entry.factEmp
              const planName = planEmp ? employeeFirstName(planEmp) : '—'
              const factName = factEmp ? employeeFirstName(factEmp) : (entry.facts[0]?.employeeName || 'Сотрудник не определён')
              const salaryName = entry.salaryEmp ? employeeFirstName(entry.salaryEmp) : '—'
              if (entry.kind === 'replacement') {
                const pending = entry.approvalStatus !== 'approved'
                return (
                  <div key={entry.key} className="ts-day-entry ts-entry-replacement">
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <span className="ts-chip-badge ts-badge-plan">План</span>
                      <button type="button" className="ts-linkbtn" disabled={!planEmp} onClick={() => { if (planEmp) { onSelectShift(planEmp.id, day); onClose() } }}>
                        <b>{planName}</b> · {entry.plan ? `${entry.plan.start ?? ''}-${entry.plan.end ?? ''}` : '—'}
                      </button>
                      <span style={{ color: '#98a0ac' }}>→</span>
                      <span className="ts-chip-badge ts-badge-fact">Факт</span>
                      <b>{factName}</b>
                    </div>
                    <div style={{ fontSize: 11, color: '#667085' }}>Зарплата начисляется: <b>{salaryName}</b></div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      {pending ? (
                        <Button size="sm" variant="danger" disabled={locked} onClick={() => void onApproveReplacement?.(entry)}>Утвердить замену</Button>
                      ) : <span className="ts-approved">✓ Замена утверждена</span>}
                      <Button size="sm" variant="secondary" disabled={locked} onClick={() => void onOtherLogin?.(entry)}>Считать, что работал {planName} (другой логин)</Button>
                    </div>
                  </div>
                )
              }
              if (entry.kind === 'matched' || entry.kind === 'other_login') {
                return (
                  <button key={entry.key} type="button" disabled={!planEmp} onClick={() => { if (planEmp) { onSelectShift(planEmp.id, day); onClose() } }} className="ts-day-entry ts-entry-matched">
                    <span className="ts-chip-dot ts-dot-plan" />
                    <b>{planName}</b>
                    <span style={{ color: '#667085', fontSize: 12 }}>{entry.plan?.start ?? ''}-{entry.plan?.end ?? ''}</span>
                    <span className="ts-chip-badge ts-badge-matched">{entry.kind === 'other_login' ? 'под другим логином' : 'План = Факт'}</span>
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: '#667085' }}>Зарплата: {salaryName}</span>
                  </button>
                )
              }
              if (entry.kind === 'plan_only') {
                return (
                  <button key={entry.key} type="button" disabled={!planEmp} onClick={() => { if (planEmp) { onSelectShift(planEmp.id, day); onClose() } }} className="ts-day-entry ts-entry-plan">
                    <span className="ts-chip-dot ts-dot-plan" />
                    <span className="ts-chip-badge ts-badge-plan">План</span>
                    <b>{planName}</b>
                    <span style={{ color: '#667085', fontSize: 12 }}>{entry.plan?.start ?? ''}-{entry.plan?.end ?? ''}</span>
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: '#b7791f' }}>факта нет</span>
                  </button>
                )
              }
              const emp = factEmp
              return (
                <button key={entry.key} type="button" disabled={!emp || entry.unknown} onClick={() => { if (emp) { onSelectShift(emp.id, day); onClose() } }} className="ts-day-entry ts-entry-fact">
                  <span className="ts-chip-dot ts-dot-fact" />
                  <span className="ts-chip-badge ts-badge-fact">Факт</span>
                  <b>{employeeFirstName(emp)}</b>
                  <span style={{ color: '#667085', fontSize: 12 }}>{entry.facts[0]?.minutes ? `${Math.round(entry.facts[0].minutes / 6) / 10} ч` : ''}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 11, color: '#667085' }}>вне графика · зарплата: {salaryName}</span>
                </button>
              )
            })}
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
                <Field label="Начало"><Input type="time" value={start} onChange={(e) => setStart(e.target.value)} disabled={locked} /></Field>
                <Field label="Конец"><Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} disabled={locked} /></Field>
              </div>
              <Button disabled={locked || !staffId || adding} loading={adding} onClick={() => void add()}>Добавить сотрудника</Button>
            </div>
          </div>
        </div>
      )}
    </Drawer>
  )
}

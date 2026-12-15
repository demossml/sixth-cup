import { useEffect, useMemo, useState } from 'react'
import { Button, Drawer } from '../ui/kit'
import type { Actual, Employee, Plan, Recon, TSResp } from './types'
import { DAY_NAMES, MATCH_LABEL, STATUTS_SHORT, actualsForCell, employeeFirstName, employeeForActual, employeeIdentity, planText } from './types'
import { dowMon, monthGrid } from './calendarOps'

const COLORS = ['#2f6bff', '#1b8f5a', '#a855f7', '#e68a00', '#0f8b8d', '#c2417a', '#7c5cff', '#bd4b4b']
export function employeeColor(emp: Employee, employees: Employee[]) {
  const idx = employees.findIndex((e) => e.id === emp.id)
  return COLORS[Math.max(0, idx) % COLORS.length]
}
function pct(t: string | null | undefined) { return t ? t.slice(0, 5) : '' }
function compactTime(plan: Plan | undefined) {
  if (!plan) return ''
  if (plan.status === 'work' || plan.status === 'approved') {
    const a = pct(plan.start), b = pct(plan.end)
    if (!a || !b) return 'Работа'
    const sa = a.endsWith(':00') ? a.slice(0, 2) : a
    const sb = b.endsWith(':00') ? b.slice(0, 2) : b
    return `${sa}–${sb}`
  }
  return STATUTS_SHORT[plan.status] ?? plan.status
}
function firstName(emp: Employee) { return employeeFirstName(emp) }

type CalEntry = {
  emp: Employee
  displayEmp: Employee
  plan: Plan | undefined
  rec: Recon | undefined
  cellActual: Actual[]
  mm: string
  hasActual: boolean
  unknown?: boolean
}

export default function TimesheetCalendar({
  ts, month, locked, lockedDays = [], selected, onlyDiff, onSelectCell, onQuickAdd, onDragMove,
}: {
  ts: TSResp; month: string; locked: boolean; lockedDays?: string[]; selected: { staffId: number; day: string } | null;
  onlyDiff: boolean; onSelectCell: (staffId: number, day: string) => void;
  onQuickAdd: (day: string, staffId?: number) => void;
  onDragMove: (staffId: number, fromDay: string, toDay: string) => void;
}) {
  const [dayOpen, setDayOpen] = useState<string | null>(null)
  useEffect(() => { setDayOpen(null) }, [month, ts.storeUuid])
  const cells = useMemo(() => monthGrid(month), [month])
  const planMap = useMemo(() => new Map(ts.planned.map((p) => [`${p.staffId}|${p.day}`, p])), [ts.planned])
  const recMap = useMemo(() => new Map(ts.reconciliation.map((r) => [`${r.staffId}|${r.day}`, r])), [ts.reconciliation])
  const today = new Date()
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`

  const mismatch = (rec: Recon | undefined) => {
    if (!rec) return ''
    if (['absent', 'replacement', 'unscheduled', 'off_but_worked', 'partial', 'unknown_employee', 'open_shift'].includes(rec.match)) return rec.match
    return ''
  }
  const entriesFor = (day: string): CalEntry[] => {
    const list: CalEntry[] = []
    const planIdentities = new Set<string>()
    const consumedByPlan = new Set<number>()
    for (const p of ts.planned.filter((x) => x.day === day)) {
      const e = ts.employees.find((x) => x.id === p.staffId)
      if (e) {
        planIdentities.add(employeeIdentity(e))
        for (const a of actualsForCell(ts, e.id, day)) if (a.overrideId != null) consumedByPlan.add(a.overrideId)
      }
    }
    for (const emp of ts.employees) {
      const plan = planMap.get(`${emp.id}|${day}`)
      const rec = recMap.get(`${emp.id}|${day}`)
      const cellActual = actualsForCell(ts, emp.id, day)
      const mm = mismatch(rec)
      const hasActual = cellActual.length > 0 || (rec?.actualMinutes ?? 0) > 0 || (rec?.actual?.length ?? 0) > 0
      if (!plan && !rec && !cellActual.length) continue
      if (!plan && rec?.match === 'unscheduled' && cellActual.some((a) => a.rawEmployeeUuid && a.rawEmployeeUuid !== employeeIdentity(emp) && planIdentities.has(a.rawEmployeeUuid))) continue
      if (!plan && cellActual.length > 0 && cellActual.every((a) => a.overrideId != null && consumedByPlan.has(a.overrideId))) continue
      if (onlyDiff && !mm && !(plan && (plan.status === 'work' || plan.status === 'approved') && !hasActual)) continue
      const effEmp = employeeForActual(ts, cellActual[0]) ?? undefined
      const displayEmp = effEmp && effEmp.id !== emp.id ? effEmp : emp
      list.push({ emp, displayEmp, plan, rec, cellActual, mm, hasActual })
    }
    for (const rec of ts.reconciliation.filter((r) => r.day === day && r.staffId == null)) {
      const name = rec.employeeName || 'Сотрудник не определён'
      const synthetic: Employee = {
        id: -1 - list.length, name, firstName: name, role: '', position: '', storeUuid: null,
        evotorEmployeeUuid: rec.evotorEmployeeUuid,
      }
      if (onlyDiff && !mismatch(rec)) continue
      list.push({ emp: synthetic, displayEmp: synthetic, plan: undefined, rec, cellActual: rec.actual ?? [], mm: mismatch(rec) || 'unknown_employee', hasActual: true, unknown: true })
    }
    return list.sort((a, b) => {
      const as = a.plan?.start ?? '', bs = b.plan?.start ?? ''
      return as.localeCompare(bs) || firstName(a.displayEmp).localeCompare(firstName(b.displayEmp))
    })
  }
  const dayEntries = dayOpen ? entriesFor(dayOpen) : []

  return (
    <div className="ts-calwrap">
      <div className="ts-cal">
        <div className="ts-cal-head">{DAY_NAMES.map((d) => <div key={d}>{d}</div>)}</div>
        <div className="ts-cal-grid">
          {cells.map((cell, i) => {
            if (cell.other || !cell.date) return <div key={`o-${i}`} className="ts-day other"><div className="ts-daynum"><span>{cell.day}</span></div></div>
            const day = cell.date
            const isToday = day === todayKey
            const dow = cell.dow
            const entries = entriesFor(day)
            const visible = entries.slice(0, 3)
            const hidden = entries.length - visible.length
            const dayLocked = locked || lockedDays.includes(day)
            return (
              <div
                key={day}
                className={`ts-day ${isToday ? 'today' : ''} ${dow >= 5 ? 'wknd' : ''} ${dayLocked ? 'day-locked' : ''}`}
                data-day={day}
                onDragOver={(e) => { if (!dayLocked) { e.preventDefault(); e.currentTarget.classList.add('drop') } }}
                onDragLeave={(e) => e.currentTarget.classList.remove('drop')}
                onDrop={(e) => {
                  e.preventDefault(); e.currentTarget.classList.remove('drop')
                  if (dayLocked) return
                  const empId = Number(e.dataTransfer.getData('text/staffId'))
                  const fromDay = e.dataTransfer.getData('text/day')
                  if (empId && fromDay && fromDay !== day) onDragMove(empId, fromDay, day)
                }}
              >
                <div className="ts-daynum">
                  <span>{cell.day}</span>
                  <button className="ts-add" type="button" title="Добавить смену" aria-label={`Добавить смену ${day}`} disabled={dayLocked} onClick={() => onQuickAdd(day)}>+</button>
                </div>
                <div className="ts-daychips">
                  {visible.map(({ emp, displayEmp, plan, rec, cellActual, mm, hasActual, unknown }) => {
                    const color = employeeColor(displayEmp, ts.employees)
                    const isSel = selected?.staffId === emp.id && selected?.day === day
                    const chipText = compactTime(plan)
                    const fact = cellActual.map((a) => a.employeeName).filter(Boolean).join(', ') || rec?.actual?.map((a) => a.employeeName).filter(Boolean).join(', ') || null
                    const fullTitle = `${emp.name}${plan ? ' · план: ' + planText(plan) : ''}${fact ? ' · факт: ' + fact : ''}${mm ? ' · ' + MATCH_LABEL[mm] : ''}`
                    return (
                      <button
                        key={`${unknown ? 'u' : 'e'}-${emp.id}`}
                        type="button"
                        className={`ts-chip ${dayLocked ? 'locked' : ''} ${unknown ? 'unknown' : ''} ${displayEmp.id !== emp.id ? 'replaced' : ''}`}
                        draggable={!dayLocked && !unknown}
                        disabled={unknown}
                        style={{ background: `${color}16`, color, borderColor: `${color}44`, outline: isSel ? '2px solid #2f6bff' : undefined }}
                        title={fullTitle}
                        aria-label={fullTitle}
                        onDragStart={(e) => {
                          if (dayLocked || unknown) { e.preventDefault(); return }
                          e.dataTransfer.setData('text/staffId', String(emp.id))
                          e.dataTransfer.setData('text/day', day)
                        }}
                        onClick={() => { if (!unknown) onSelectCell(emp.id, day) }}
                      >
                        <span className="dot" style={{ background: color }} />
                        <span className="ts-chip-name">{firstName(displayEmp)}</span>
                        <span className="ts-chip-time">{chipText}</span>
                        {hasActual && <span className="ts-chip-mark ts-chip-fact" title="Есть факт Эвотора">●</span>}
                        {mm && <span className="ts-chip-mark" title={MATCH_LABEL[mm]}>{mm === 'absent' ? '!' : mm === 'replacement' ? '⇄' : '▲'}</span>}
                      </button>
                    )
                  })}
                  {hidden > 0 && <button type="button" className="ts-more" onClick={() => setDayOpen(day)}>+ Ещё {hidden}</button>}
                  {entries.length > 0 && hidden <= 0 && <button type="button" className="ts-day-more" onClick={() => setDayOpen(day)}>Все смены</button>}
                </div>
              </div>
            )
          })}
        </div>
      </div>
      <Drawer open={dayOpen != null} onClose={() => setDayOpen(null)} title={dayOpen ? `Смены · ${dayOpen}` : 'Смены дня'}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {dayOpen && (
            <Button size="sm" variant="secondary" disabled={locked || (lockedDays || []).includes(dayOpen)} onClick={() => { const d = dayOpen; setDayOpen(null); onQuickAdd(d) }}>Добавить смену</Button>
          )}
          {dayEntries.map(({ emp, displayEmp, plan, rec, cellActual, mm, hasActual, unknown }) => {
            const color = employeeColor(displayEmp, ts.employees)
            const fact = cellActual.map((a) => a.employeeName).filter(Boolean).join(', ') || rec?.actual?.map((a) => a.employeeName).filter(Boolean).join(', ') || ''
            return (
              <button key={`d-${unknown ? 'u' : 'e'}-${emp.id}`} type="button" disabled={unknown} onClick={() => { if (!unknown && dayOpen) onSelectCell(emp.id, dayOpen); setDayOpen(null) }} style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', border: '1px solid #e3e5ea', borderRadius: 8, padding: 8, background: '#fff', cursor: unknown ? 'default' : 'pointer', opacity: unknown ? 0.8 : 1 }}>
                <span className="dot" style={{ width: 8, height: 8, borderRadius: '50%', background: color, flex: 'none' }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <b title={emp.name}>{firstName(displayEmp)}</b>
                  {displayEmp.id !== emp.id && <span style={{ fontSize: 11, color: '#667085' }}> (план: {firstName(emp)})</span>}
                  <span style={{ display: 'block', fontSize: 11, color: '#667085' }}>План: {plan ? planText(plan) : '—'} · Факт: {fact || (hasActual ? 'есть' : 'нет')}{mm ? ` · ${MATCH_LABEL[mm]}` : ''}</span>
                </span>
              </button>
            )
          })}
          {!dayEntries.length && <div style={{ fontSize: 12, color: '#667085' }}>На этот день смен нет.</div>}
        </div>
      </Drawer>
    </div>
  )
}

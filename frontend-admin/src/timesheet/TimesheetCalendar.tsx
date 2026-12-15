import { useEffect, useMemo, useState } from 'react'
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
  ts, month, locked, lockedDays = [], selected, onlyDiff, onSelectCell, onOpenDay, onDragMove,
}: {
  ts: TSResp; month: string; locked: boolean; lockedDays?: string[]; selected: { staffId: number; day: string } | null;
  onlyDiff: boolean; onSelectCell: (staffId: number, day: string) => void;
  onOpenDay: (day: string) => void;
  onDragMove: (staffId: number, fromDay: string, toDay: string) => void;
}) {
  const cells = useMemo(() => monthGrid(month), [month])
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 760px)')
    const fn = () => setMobile(mq.matches)
    mq.addEventListener('change', fn)
    return () => mq.removeEventListener('change', fn)
  }, [])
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

  if (mobile) {
    return (
      <div className="ts-agenda">
        {cells.filter((c) => c.date && !c.other).map((cell) => {
          const day = cell.date as string
          const entries = entriesFor(day)
          const dayLocked = locked || lockedDays.includes(day)
          return (
            <button key={day} type="button" className="ts-agenda-day" onClick={() => onOpenDay(day)} disabled={!day}>
              <div className="ts-agenda-date"><b>{cell.day}</b><span>{DAY_NAMES[cell.dow]}</span><span className="ts-agenda-more">Открыть день</span></div>
              <div className="ts-agenda-list">
                {entries.slice(0, 4).map(({ emp, displayEmp, plan, mm, cellActual, unknown }) => (
                  <div key={`${unknown ? 'u' : 'e'}-${emp.id}`} className="ts-agenda-row">
                    <span className="dot" style={{ background: employeeColor(displayEmp, ts.employees) }} />
                    <b>{firstName(displayEmp)}</b>
                    <span>{compactTime(plan) || cellActual.map((a) => a.employeeName).filter(Boolean).join(', ') || '—'}</span>
                    {mm ? <span className="ts-agenda-warn">{MATCH_LABEL[mm] ?? mm}</span> : null}
                  </div>
                ))}
                {entries.length > 4 && <div className="ts-agenda-more">+ Ещё {entries.length - 4}</div>}
                {!entries.length && <div className="ts-agenda-empty">{dayLocked ? 'День закрыт' : 'Нет смен'}</div>}
              </div>
            </button>
          )
        })}
      </div>
    )
  }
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
                onClick={(e) => { if (!(e.target as HTMLElement).closest('button')) onOpenDay(day) }}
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
                  <button className="ts-add" type="button" title="Добавить смену" aria-label={`Добавить смену ${day}`} disabled={dayLocked} onClick={() => onOpenDay(day)}>+</button>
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
                  {hidden > 0 && <button type="button" className="ts-more" onClick={() => onOpenDay(day)}>+ Ещё {hidden}</button>}
                  {entries.length > 0 && hidden <= 0 && <button type="button" className="ts-day-more" onClick={() => onOpenDay(day)}>Все смены</button>}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

import { useMemo } from 'react'
import type { Actual, Employee, Plan, Recon, TSResp } from './types'
import { DAY_NAMES, MATCH_LABEL, planText } from './types'
import { dowMon, monthGrid } from './calendarOps'

const COLORS = ['#2f6bff', '#1b8f5a', '#a855f7', '#e68a00', '#0f8b8d', '#c2417a', '#7c5cff', '#bd4b4b']
export function employeeColor(emp: Employee, employees: Employee[]) {
  const idx = employees.findIndex((e) => e.id === emp.id)
  return COLORS[Math.max(0, idx) % COLORS.length]
}
function initials(name: string) {
  return name.split(/\s+/).map((x) => x[0]).join('').slice(0, 2).toUpperCase()
}

export default function TimesheetCalendar({
  ts, month, locked, lockedDays = [], selected, onlyDiff, onSelectCell, onQuickAdd, onDragMove,
}: {
  ts: TSResp; month: string; locked: boolean; lockedDays?: string[]; selected: { staffId: number; day: string } | null;
  onlyDiff: boolean; onSelectCell: (staffId: number, day: string) => void;
  onQuickAdd: (day: string, staffId?: number) => void;
  onDragMove: (staffId: number, fromDay: string, toDay: string) => void;
}) {
  const cells = useMemo(() => monthGrid(month), [month])
  const planMap = useMemo(() => new Map(ts.planned.map((p) => [`${p.staffId}|${p.day}`, p])), [ts.planned])
  const recMap = useMemo(() => new Map(ts.reconciliation.map((r) => [`${r.staffId}|${r.day}`, r])), [ts.reconciliation])
  const today = new Date()
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const empById = useMemo(() => new Map(ts.employees.map((e) => [e.id, e])), [ts.employees])

  const mismatch = (rec: Recon | undefined) => {
    if (!rec) return ''
    if (['absent', 'replacement', 'unscheduled', 'off_but_worked', 'partial', 'unknown_employee', 'open_shift'].includes(rec.match)) return rec.match
    return ''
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
            const entries = ts.employees.map((emp) => {
              const plan = planMap.get(`${emp.id}|${day}`)
              const rec = recMap.get(`${emp.id}|${day}`)
              const mm = mismatch(rec)
              const hasActual = (rec?.actualMinutes ?? 0) > 0 || (rec?.actual?.length ?? 0) > 0
              if (!plan && !rec) return null
              if (onlyDiff && !mm && !(plan && (plan.status === 'work' || plan.status === 'approved') && !hasActual)) return null
              return { emp, plan, rec, mm, hasActual }
            }).filter(Boolean) as Array<{ emp: Employee; plan: Plan | undefined; rec: Recon | undefined; mm: string; hasActual: boolean }>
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
                {entries.map(({ emp, plan, rec, mm, hasActual }) => {
                  const color = employeeColor(emp, ts.employees)
                  const isSel = selected?.staffId === emp.id && selected?.day === day
                  const chipText = plan ? planText(plan) : 'Факт'
                  const fact = rec?.actual?.length ? rec.actual.map((a: Actual) => a.employeeName).filter(Boolean)[0] : null
                  return (
                    <button
                      key={emp.id}
                      type="button"
                      className={`ts-chip ${dayLocked ? 'locked' : ''}`}
                      draggable={!dayLocked}
                      style={{ background: `${color}1c`, color, outline: isSel ? '2px solid #2f6bff' : undefined }}
                      title={`${emp.name} · ${chipText}${fact ? ' · факт: ' + fact : ''}${mm ? ' · ' + MATCH_LABEL[mm] : ''}`}
                      onDragStart={(e) => {
                        if (dayLocked) { e.preventDefault(); return }
                        e.dataTransfer.setData('text/staffId', String(emp.id))
                        e.dataTransfer.setData('text/day', day)
                      }}
                      onClick={() => onSelectCell(emp.id, day)}
                    >
                      <span className="dot" style={{ background: color }} />
                      {emp.name.split(' ')[0]}
                      <span className="tm">{chipText}</span>
                      {hasActual && <span className="fact" title="Есть факт Эвтора">●</span>}
                      {mm && <span className="fact" title={MATCH_LABEL[mm]}>{mm === 'absent' ? '!' : mm === 'replacement' ? '⇄' : '▲'}</span>}
                    </button>
                  )
                })}
                {entries.length === 0 && !onlyDiff && <div className="ts-more">{empById.size ? '' : 'Нет сотрудников'}</div>}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

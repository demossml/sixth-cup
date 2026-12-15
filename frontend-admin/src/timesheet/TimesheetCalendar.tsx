import { useEffect, useMemo, useState } from 'react'
import type { Employee } from './types'
import { DAY_NAMES, MATCH_LABEL, STATUTS_SHORT, employeeFirstName, minuteText } from './types'
import { dowMon, monthGrid } from './calendarOps'
import { resolveDayEntries, type DayEntry } from './dayEntries'

const COLORS = ['#2f6bff', '#1b8f5a', '#a855f7', '#e68a00', '#0f8b8d', '#c2417a', '#7c5cff', '#bd4b4b']
export function employeeColor(emp: Employee, employees: Employee[]) {
  const idx = employees.findIndex((e) => e.id === emp.id)
  return COLORS[Math.max(0, idx) % COLORS.length]
}
function pct(t: string | null | undefined) { return t ? t.slice(0, 5) : '' }
function compactTime(plan: DayEntry['plan']) {
  if (!plan) return ''
  if (plan.status === 'work' || plan.status === 'approved') {
    const a = pct(plan.start), b = pct(plan.end)
    if (!a || !b) return 'Работа'
    const sa = a.endsWith(':00') ? a.slice(0, 2) : a
    const sb = b.endsWith(':00') ? b.slice(0, 2) : b
    return `${sa}-${sb}`
  }
  return STATUTS_SHORT[plan.status] || plan.status
}
function factTime(entry: DayEntry): string {
  const mutable = entry.facts[0]
  if (!mutable) return ''
  const a = pct(mutable.startedAtText)
  const b = pct(mutable.endedAtText)
  if (a && b) return `${a}-${b}`
  return minuteText(mutable.minutes)
}

function EntryChip({ entry, day, onSelectCell, onApproveReplacement }: {
  entry: DayEntry
  day: string
  onSelectCell: (staffId: number, day: string) => void
  onApproveReplacement?: (entry: DayEntry) => void
}) {
  if (entry.kind === 'replacement') {
    const pending = entry.approvalStatus !== 'approved'
    return (
      <div className="ts-entry-repl">
        <button type="button" className="ts-chip ts-chip-plan" onClick={(e) => { e.stopPropagation(); if (entry.planEmp) onSelectCell(entry.planEmp.id, day) }} title={entry.planEmp?.name ?? ''}>
          <span className="ts-chip-tag">План</span>
          <b>{entry.planEmp ? employeeFirstName(entry.planEmp) : '—'}</b>
          <span className="ts-chip-tm">{compactTime(entry.plan) || '—'}</span>
        </button>
        <button type="button" className="ts-chip ts-chip-fact" onClick={(e) => { e.stopPropagation(); if (entry.planEmp) onSelectCell(entry.planEmp.id, day) }} title={entry.factEmp?.name ?? ''}>
          <span className="ts-chip-tag">Факт</span>
          <b>{entry.factEmp ? employeeFirstName(entry.factEmp) : (entry.facts[0]?.employeeName || '?')}</b>
          <span className="ts-chip-tm">{factTime(entry)}</span>
        </button>
        <div className="ts-entry-repl__foot">
          {pending ? (
            <button type="button" className="ts-approve" onClick={(e) => { e.stopPropagation(); onApproveReplacement?.(entry) }}>Утвердить замену</button>
          ) : <span className="ts-approved">✓ Замена утверждена</span>}
        </div>
      </div>
    )
  }
  if (entry.kind === 'matched' || entry.kind === 'other_login') {
    const emp = entry.planEmp ?? entry.factEmp
    return (
      <button type="button" className={`ts-chip ts-chip-matched ${entry.kind === 'other_login' ? 'ts-chip-other' : ''}`} onClick={(e) => { e.stopPropagation(); if (emp) onSelectCell(emp.id, day) }} title={emp?.name ?? ''}>
        <span className="ts-chip-dot ts-dot-plan" />
        <b>{emp ? employeeFirstName(emp) : '—'}</b>
        <span className="ts-chip-tm">{compactTime(entry.plan)}</span>
        {entry.kind === 'other_login' && <span className="ts-chip-badge">др. логин</span>}
      </button>
    )
  }
  if (entry.kind === 'plan_only') {
    const emp = entry.planEmp
    return (
      <button type="button" className="ts-chip ts-chip-plan ts-chip-planonly" onClick={(e) => { e.stopPropagation(); if (emp) onSelectCell(emp.id, day) }} title={emp?.name ?? ''}>
        <span className="ts-chip-tag">План</span>
        <b>{emp ? employeeFirstName(emp) : '—'}</b>
        <span className="ts-chip-tm">{compactTime(entry.plan)}</span>
      </button>
    )
  }
  if (entry.kind === 'unknown') {
    const emp = entry.factEmp
    return (
      <button type="button" className="ts-chip ts-chip-fact ts-chip-unknown" disabled title={emp?.name ?? ''}>
        <span className="ts-chip-tag">Факт</span>
        <b>{emp ? employeeFirstName(emp) : 'Сотрудник не определён'}</b>
        <span className="ts-chip-tm">{factTime(entry)}</span>
      </button>
    )
  }
  const emp = entry.factEmp
  return (
    <button type="button" className="ts-chip ts-chip-fact" onClick={(e) => { e.stopPropagation(); if (emp) onSelectCell(emp.id, day) }} title={emp?.name ?? ''}>
      <span className="ts-chip-tag">Факт</span>
      <b>{emp ? employeeFirstName(emp) : '—'}</b>
      <span className="ts-chip-tm">{factTime(entry)}</span>
    </button>
  )
}

export default function TimesheetCalendar({
  ts, month, locked, lockedDays = [], selected, onlyDiff, onSelectCell, onOpenDay, onDragMove, onApproveReplacement,
}: {
  ts: import('./types').TSResp; month: string; locked: boolean; lockedDays?: string[];
  selected: { staffId: number; day: string } | null; onlyDiff: boolean;
  onSelectCell: (staffId: number, day: string) => void;
  onOpenDay: (day: string) => void;
  onDragMove: (staffId: number, fromDay: string, toDay: string) => void;
  onApproveReplacement?: (entry: DayEntry) => void;
}) {
  const cells = useMemo(() => monthGrid(month), [month])
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 760px)')
    const fn = () => setMobile(mq.matches)
    mq.addEventListener('change', fn)
    return () => mq.removeEventListener('change', fn)
  }, [])
  const today = new Date()
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`

  const entriesFor = (day: string): DayEntry[] => {
    const entries = resolveDayEntries(ts, day)
    if (!onlyDiff) return entries
    return entries.filter((e) => e.kind !== 'matched')
  }

  if (mobile) {
    return (
      <div className="ts-agenda">
        {cells.filter((c) => c.date && !c.other).map((cell) => {
          const day = cell.date as string
          const entries = entriesFor(day)
          const dayLocked = locked || lockedDays.includes(day)
          return (
            <div key={day} className="ts-agenda-day" onClick={() => onOpenDay(day)} role="button" tabIndex={0}>
              <div className="ts-agenda-date"><b>{cell.day}</b><span>{DAY_NAMES[cell.dow]}</span><span className="ts-agenda-more">Открыть день</span></div>
              <div className="ts-agenda-list">
                {entries.slice(0, 4).map((entry) => (
                  <EntryChip key={entry.key} entry={entry} day={day} onSelectCell={onSelectCell} onApproveReplacement={onApproveReplacement} />
                ))}
                {entries.length > 4 && <div className="ts-agenda-more">+ Ещё {entries.length - 4}</div>}
                {!entries.length && <div className="ts-agenda-empty">{dayLocked ? 'День закрыт' : 'Нет смен'}</div>}
              </div>
            </div>
          )
        })}
      </div>
    )
  }
  return (
    <div className="ts-calwrap">
      <div className="ts-callegend">
        <span><i className="ts-legend-dot ts-dot-plan" /> План</span>
        <span><i className="ts-legend-dot ts-dot-fact" /> Факт</span>
        <span><i className="ts-legend-dot ts-dot-warn" /> Нужно утвердить</span>
      </div>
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
                  const raw = e.dataTransfer.getData('text/plain')
                  if (!raw) return
                  try { const p = JSON.parse(raw) as { staffId: number; day: string }; if (p?.staffId && p.day !== day) onDragMove(p.staffId, p.day, day) } catch { /* */ }
                }}
              >
                <div className="ts-daynum">
                  <span>{Number(day.slice(8, 10))}</span>
                  <button className="ts-add" type="button" title="Открыть день и добавить смену" aria-label={`Добавить смену ${day}`} onClick={(e) => { e.stopPropagation(); onOpenDay(day) }}>+</button>
                </div>
                <div className="ts-daychips">
                  {visible.map((entry) => (
                    <EntryChip key={entry.key} entry={entry} day={day} onSelectCell={onSelectCell} onApproveReplacement={onApproveReplacement} />
                  ))}
                  {hidden > 0 && <button type="button" className="ts-day-more" onClick={(e) => { e.stopPropagation(); onOpenDay(day) }}>+ Ещё {hidden}</button>}
                  {entries.length === 0 && !onlyDiff && <button type="button" className="ts-day-empty" onClick={(e) => { e.stopPropagation(); onOpenDay(day) }}>Нет смен</button>}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

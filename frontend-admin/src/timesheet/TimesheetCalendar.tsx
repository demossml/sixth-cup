import { useEffect, useMemo, useState } from 'react'
import type { Employee, TSResp } from './types'
import { DAY_NAMES, MATCH_LABEL, STATUS_LABEL, STATUTS_SHORT, employeeFirstName } from './types'
import { dowMon, monthGrid } from './calendarOps'
import { resolveDayEntries, hoursText, type DayEntry } from './dayEntries'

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
    return `${sa}–${sb}`
  }
  return STATUTS_SHORT[plan.status] || plan.status
}
function factManual(entry: DayEntry): boolean {
  return entry.facts.some((a) => a.sourceKind === 'manual' || a.sourceKind === 'hours' || a.sourceKind === 'manual_fact')
}
function factRange(entry: DayEntry): string {
  const f = entry.facts[0]
  if (!f) return ''
  const a = pct(f.startedAtText), b = pct(f.endedAtText)
  return a && b ? `${a}–${b}` : ''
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
          <span className="ts-chip-main">
            <span className="ts-chip-dot ts-dot-plan" />
            <b className="ts-chip-name">{entry.planEmp ? employeeFirstName(entry.planEmp) : '—'}</b>
            <span className="ts-chip-hours">{hoursText(entry.planMinutes)}</span>
          </span>
          <span className="ts-chip-sub">План · {entry.plan ? `${entry.plan.start ?? ''}–${entry.plan.end ?? ''}` : '—'}</span>
        </button>
        <button type="button" className="ts-chip ts-chip-fact" onClick={(e) => { e.stopPropagation(); if (entry.planEmp) onSelectCell(entry.planEmp.id, day) }} title={entry.factEmp?.name ?? ''}>
          <span className="ts-chip-main">
            <span className="ts-chip-dot ts-dot-fact" />
            <b className="ts-chip-name">{entry.factEmp ? employeeFirstName(entry.factEmp) : (entry.facts[0]?.employeeName || '?')}</b>
            <span className="ts-chip-hours">{hoursText(entry.factMinutes)}</span>
          </span>
          <span className="ts-chip-sub">Факт{factManual(entry) ? ' · ручной' : ''}{factRange(entry) ? ` · ${factRange(entry)}` : ''}</span>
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
      <button type="button" className={`ts-chip ts-chip-matched ${entry.kind === 'other_login' ? 'ts-chip-other' : ''}`} onClick={(e) => { e.stopPropagation(); if (emp) onSelectCell(emp.id, day) }} title={`${emp?.name ?? ''} · план и факт`}>
        <span className="ts-chip-main">
          <span className="ts-chip-dot ts-dot-plan" />
          <b className="ts-chip-name">{emp ? employeeFirstName(emp) : '—'}</b>
          <span className="ts-chip-hours">{hoursText(entry.factMinutes || entry.planMinutes)}</span>
        </span>
        <span className="ts-chip-sub">{compactTime(entry.plan)}{entry.kind === 'other_login' ? ' · др. логин' : ' · план = факт'}</span>
      </button>
    )
  }
  if (entry.kind === 'plan_only') {
    const emp = entry.planEmp
    const work = entry.plan?.status === 'work' || entry.plan?.status === 'approved'
    return (
      <button type="button" className="ts-chip ts-chip-plan ts-chip-planonly" onClick={(e) => { e.stopPropagation(); if (emp) onSelectCell(emp.id, day) }} title={emp?.name ?? ''}>
        <span className="ts-chip-main">
          <span className="ts-chip-dot ts-dot-plan" />
          <b className="ts-chip-name">{emp ? employeeFirstName(emp) : '—'}</b>
          {work && <span className="ts-chip-hours">{hoursText(entry.planMinutes)}</span>}
        </span>
        <span className="ts-chip-sub">План · {work ? compactTime(entry.plan) : (STATUS_LABEL[entry.plan?.status ?? ''] ?? entry.plan?.status ?? '—')} · {entry.openShift ? 'смена открыта' : 'факта нет'}</span>
      </button>
    )
  }
  const emp = entry.factEmp
  const manual = factManual(entry)
  return (
    <button type="button" className={`ts-chip ts-chip-fact ${entry.kind === 'unknown' ? 'ts-chip-unknown' : ''}`} disabled={entry.kind === 'unknown'} onClick={(e) => { e.stopPropagation(); if (emp) onSelectCell(emp.id, day) }} title={emp?.name ?? ''}>
      <span className="ts-chip-main">
        <span className="ts-chip-dot ts-dot-fact" />
        <b className="ts-chip-name">{emp ? employeeFirstName(emp) : (entry.facts[0]?.employeeName || 'Сотрудник не определён')}</b>
        <span className="ts-chip-hours">{hoursText(entry.factMinutes)}</span>
      </span>
      <span className="ts-chip-sub">Факт{manual ? ' · ручной' : ''} · вне графика</span>
    </button>
  )
}

export default function TimesheetCalendar({
  ts, month, locked, lockedDays = [], selected, onlyDiff, onSelectCell, onOpenDay, onDragMove, onApproveReplacement,
}: {
  ts: TSResp; month: string; locked: boolean; lockedDays?: string[];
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
    return entries.filter((e) => e.kind !== 'matched' && !(e.kind === 'replacement' && e.approvalStatus === 'approved'))
  }

  if (mobile) {
    return (
      <div className="ts-agenda">
        {cells.filter((c) => c.date && !c.other).map((cell) => {
          const day = cell.date as string
          const entries = entriesFor(day)
          const dayLocked = locked || lockedDays.includes(day)
          return (
            <div key={day} className="ts-agenda-day" onClick={() => onOpenDay(day)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenDay(day) } }} role="button" tabIndex={0}>
              <div className="ts-agenda-date"><b>{cell.day}</b><span>{DAY_NAMES[cell.dow]}</span><span className="ts-agenda-more">Открыть день</span></div>
              <div className="ts-agenda-list">
                {entries.map((entry) => (
                  <EntryChip key={entry.key} entry={entry} day={day} onSelectCell={onSelectCell} onApproveReplacement={onApproveReplacement} />
                ))}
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
        <span><i className="ts-legend-dot ts-dot-warn" /> Замена (утвердить)</span>
        <span><i className="ts-legend-dot ts-dot-other" /> Др. логин</span>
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
            const dayLocked = locked || lockedDays.includes(day)
            const planTotal = entries.reduce((s, e) => s + (e.planMinutes ?? 0), 0)
            const factTotal = entries.reduce((s, e) => s + (e.factMinutes ?? 0), 0)
            const peopleIds = new Set<number>()
            for (const e of entries) { if (e.planEmp) peopleIds.add(e.planEmp.id); else if (e.factEmp) peopleIds.add(e.factEmp.id) }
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
                  <button className="ts-add" type="button" title="Открыть день и добавить смену" aria-label={`Открыть день ${day}`} onClick={(e) => { e.stopPropagation(); onOpenDay(day) }}>+</button>
                </div>
                <div className="ts-daychips">
                  {entries.map((entry) => (
                    <EntryChip key={entry.key} entry={entry} day={day} onSelectCell={onSelectCell} onApproveReplacement={onApproveReplacement} />
                  ))}
                  {entries.length === 0 && !onlyDiff && <button type="button" className="ts-day-empty" onClick={(e) => { e.stopPropagation(); onOpenDay(day) }}>Нет смен</button>}
                </div>
                {(planTotal > 0 || factTotal > 0) && <div className="ts-daytotal">{peopleIds.size} чел. · План {hoursText(planTotal)} · Факт {hoursText(factTotal)}</div>}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

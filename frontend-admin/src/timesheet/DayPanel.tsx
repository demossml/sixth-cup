import { useEffect, useMemo, useState } from 'react'
import { Button, Drawer, Field, Input, Select } from '../ui/kit'
import type { Employee, TSResp } from './types'
import { employeeFirstName, templateHoursForDay } from './types'
import { hoursText, planMinutesOf } from './dayEntries'
import { resolveDayEntries, type DayEntry } from './dayEntries'

export default function DayPanel({
  open, day, ts, locked, lockedReason, onOpenPeriod, canDelete = true, busy, onClose, onSelectShift, onAddShift, onDayOverride, onClearDay,
  onApproveReplacement, onOtherLogin, onAddManualFact, onRevertOverride,
}: {
  open: boolean
  day: string
  ts: TSResp | null
  locked: boolean
  lockedReason?: string | null
  onOpenPeriod?: () => void
  canDelete?: boolean
  busy?: string
  onClose: () => void
  onSelectShift: (staffId: number, day: string) => void
  onAddShift: (staffId: number, day: string, start: string, end: string, mode?: string) => Promise<boolean>
  onDayOverride: () => void
  onClearDay: () => void
  onApproveReplacement?: (entry: DayEntry) => void | Promise<void>
  onOtherLogin?: (entry: DayEntry) => void | Promise<void>
  onAddManualFact?: (staffId: number, day: string, minutes: number, reason: string) => Promise<boolean>
  onRevertOverride?: (id: number) => void | Promise<void>
}) {
  const tpl = ts?.templateStatus?.template ?? null
  const defaults = useMemo(() => templateHoursForDay(tpl, day || ''), [tpl, day])
  const [staffId, setStaffId] = useState(0)
  const [query, setQuery] = useState('')
  const [start, setStart] = useState(defaults.start)
  const [end, setEnd] = useState(defaults.end)
  const [adding, setAdding] = useState(false)
  const [shiftMode, setShiftMode] = useState<'full' | 'peak' | 'custom'>('full')
  const [factStaffId, setFactStaffId] = useState(0)
  const [factHours, setFactHours] = useState('0')
  const [factMin, setFactMin] = useState('0')
  const [factReason, setFactReason] = useState('')
  const [addingFact, setAddingFact] = useState(false)
  const defaultTemplateMinutes = useMemo(() => {
    const a = /^(\d{2}):(\d{2})$/.exec(defaults.start); const b = /^(\d{2}):(\d{2})$/.exec(defaults.end)
    if (!a || !b) return 0
    return Math.max(0, Number(b[1]) * 60 + Number(b[2]) - Number(a[1]) * 60 - Number(a[2]))
  }, [defaults.start, defaults.end])
  useEffect(() => {
    if (!open) return
    setStaffId(0); setQuery(''); setStart(defaults.start); setEnd(defaults.end); setAdding(false); setShiftMode('full')
    setFactStaffId(0); setFactHours(String(Math.floor(defaultTemplateMinutes / 60))); setFactMin(String(defaultTemplateMinutes % 60)); setFactReason(''); setAddingFact(false)
  }, [open, day, defaults.start, defaults.end, defaultTemplateMinutes])
  useEffect(() => {
    if (!factStaffId || !ts || !day) return
    const plan = ts.planned.find((p) => p.staffId === factStaffId && p.day === day)
    const mins = planMinutesOf(plan)
    const total = mins > 0 ? mins : defaultTemplateMinutes
    setFactHours(String(Math.floor(total / 60))); setFactMin(String(total % 60))
  }, [factStaffId, day, ts, defaultTemplateMinutes])
  const employees = useMemo(() => {
    const list = ts?.employees ?? []
    const q = query.trim().toLowerCase()
    return q ? list.filter((e) => e.name.toLowerCase().includes(q) || (e.firstName || '').toLowerCase().includes(q)) : list
  }, [ts?.employees, query])
  const entries = useMemo(() => (ts && day ? resolveDayEntries(ts, day) : []), [ts, day])
  const allEmployees = ts?.employees ?? []
  const peakStart = ts?.shiftDefaults?.peakStart || '12:00'
  const peakEnd = ts?.shiftDefaults?.peakEnd || '16:00'
  const scheduledIds = useMemo(() => new Set((ts?.planned ?? []).filter((p) => p.day === day).map((p) => p.staffId)), [ts?.planned, day])
  const availableEmployees = useMemo(() => employees.filter((e) => !scheduledIds.has(e.id)), [employees, scheduledIds])
  const dayPlanRows = useMemo(() => (ts?.planned ?? []).filter((p) => p.day === day), [ts?.planned, day])
  const dayPlanMinutes = useMemo(() => dayPlanRows.reduce((sum, p) => sum + planMinutesOf(p), 0), [dayPlanRows])

  const add = async () => {
    if (!staffId || !day) return
    setAdding(true)
    try {
      const ok = await onAddShift(staffId, day, start, end, shiftMode)
      if (ok) { setStaffId(0); setQuery('') }
    } finally { setAdding(false) }
  }
  const factTotal = Math.round(Number(factHours || 0) * 60 + Number(factMin || 0))
  const factValid = Number.isInteger(Number(factHours)) && Number.isInteger(Number(factMin)) && Number(factHours) >= 0 && Number(factHours) <= 24 && Number(factMin) >= 0 && Number(factMin) <= 59 && factTotal >= 0 && factTotal <= 1440
  const addFact = async () => {
    if (!factStaffId || !day || !onAddManualFact || !factValid) return
    setAddingFact(true)
    try {
      const ok = await onAddManualFact(factStaffId, day, factTotal, factReason)
      if (ok) { setFactStaffId(0); setFactReason('') }
    } finally { setAddingFact(false) }
  }

  return (
    <Drawer open={open} onClose={onClose} title={day ? `День · ${day}` : 'День'} wide>
      {ts && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 12, color: '#667085' }}>
            Рабочий день по шаблону: <b>{defaults.start}–{defaults.end}</b> · сотрудники выбираются вручную из Эвотора.
          </div>
          {locked && lockedReason && (
            <div className="ts-banner locked" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>{lockedReason}</span>
              {onOpenPeriod && <Button size="sm" variant="danger" onClick={onOpenPeriod}>Открыть период</Button>}
            </div>
          )}
          <div style={{ fontSize: 12, color: '#344054' }}>
            В плане: <b>{dayPlanRows.length} {dayPlanRows.length === 1 ? 'сотрудник' : 'сотрудников'}</b> · <b>{hoursText(dayPlanMinutes)}</b>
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
                        <b>{planName}</b> · {entry.plan ? `${entry.plan.start ?? ''}-${entry.plan.end ?? ''}` : '—'} · {hoursText(entry.planMinutes)}
                      </button>
                      <span style={{ color: '#98a0ac' }}>→</span>
                      <span className="ts-chip-badge ts-badge-fact">Факт</span>
                      <b>{factName}</b> · {hoursText(entry.factMinutes)}
                    </div>
                    <div style={{ fontSize: 11, color: '#667085' }}>Зарплата начисляется: <b>{salaryName}</b></div>
                    {entry.sameNameHint && <div style={{ fontSize: 11, color: '#b7791f' }}>Имена совпадают, но сотрудники разные по ID — проверьте замену перед утверждением.</div>}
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
                    <span style={{ color: '#667085', fontSize: 12 }}>{entry.plan?.start ?? ''}-{entry.plan?.end ?? ''} · {hoursText(entry.factMinutes || entry.planMinutes)}</span>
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
                    <span style={{ color: '#667085', fontSize: 12 }}>{entry.plan?.start ?? ''}-{entry.plan?.end ?? ''} · {hoursText(entry.planMinutes)}</span>
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: '#b7791f' }}>{entry.openShift ? 'смена открыта' : 'факта нет'}</span>
                  </button>
                )
              }
              const emp = factEmp
              const manual = entry.facts.some((a) => a.sourceKind === 'manual' || a.sourceKind === 'hours' || a.sourceKind === 'manual_fact')
              const overrideId = entry.facts.find((a) => a.overrideId)?.overrideId ?? null
              return (
                <div key={entry.key} className="ts-day-entry ts-entry-fact">
                  <button type="button" disabled={!emp || entry.unknown} className="ts-linkbtn" style={{ display: 'flex', alignItems: 'center', gap: 7, flex: 1, minWidth: 0 }} onClick={() => { if (emp) { onSelectShift(emp.id, day); onClose() } }}>
                    <span className="ts-chip-dot ts-dot-fact" />
                    <span className="ts-chip-badge ts-badge-fact">Факт{manual ? ' · ручной' : ''}</span>
                    <b>{employeeFirstName(emp)}</b>
                    <span style={{ color: '#667085', fontSize: 12 }}>{hoursText(entry.factMinutes)}</span>
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: '#667085' }}>{entry.unknown ? 'не определён' : 'вне графика'} · зарплата: {salaryName}</span>
                  </button>
                  {manual && overrideId && onRevertOverride && (
                    <Button size="sm" variant="ghost" disabled={locked} onClick={() => void onRevertOverride(overrideId)}>Удалить факт</Button>
                  )}
                </div>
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
                  {availableEmployees.map((e) => <option key={e.id} value={e.id} title={e.name}>{employeeFirstName(e)} · {e.name}</option>)}
                </Select>
              </Field>
              {availableEmployees.length === 0 && <div style={{ fontSize: 11, color: '#667085' }}>Все сотрудники этой точки уже добавлены в план дня. Нажмите на карточку сотрудника выше, чтобы изменить смену.</div>}
              <div className="ts-seg" style={{ alignSelf: 'flex-start' }}>
                {([['full', 'Весь день'], ['peak', 'Пиковые часы'], ['custom', 'Свои часы']] as const).map(([m, label]) => (
                  <button key={m} type="button" className={shiftMode === m ? 'on' : ''} disabled={locked} onClick={() => {
                    setShiftMode(m)
                    if (m === 'full') { setStart(defaults.start); setEnd(defaults.end) }
                    if (m === 'peak') { setStart(peakStart); setEnd(peakEnd) }
                  }}>{label}</button>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <Field label="Начало"><Input type="time" value={start} onChange={(e) => { setShiftMode('custom'); setStart(e.target.value) }} disabled={locked || shiftMode === 'full'} /></Field>
                <Field label="Конец"><Input type="time" value={end} onChange={(e) => { setShiftMode('custom'); setEnd(e.target.value) }} disabled={locked || shiftMode === 'full'} /></Field>
              </div>
              <div style={{ fontSize: 11, color: '#667085' }}>Смена: {hoursText((() => { const a = /^(\d{2}):(\d{2})$/.exec(start); const b = /^(\d{2}):(\d{2})$/.exec(end); if (!a || !b) return 0; return Math.max(0, Number(b[1]) * 60 + Number(b[2]) - Number(a[1]) * 60 - Number(a[2])) })())}</div>
              <Button disabled={locked || !staffId || adding} loading={adding} onClick={() => void add()}>+ Добавить сотрудника</Button>
            </div>
          </div>
          {onAddManualFact && (
            <div style={{ borderTop: '1px solid #e3e5ea', paddingTop: 12 }}>
              <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 4 }}>Добавить факт (ручной)</div>
              <div style={{ fontSize: 11, color: '#667085', marginBottom: 6 }}>Для сотрудника без кассы. Факт попадёт в зарплату и останется отдельно от кассового факта и плана.</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <Field label="Сотрудник из Эвотора">
                  <Select value={factStaffId || ''} disabled={locked} onChange={(e) => setFactStaffId(Number(e.target.value))}>
                    <option value="">— выберите сотрудника —</option>
                    {allEmployees.map((e) => <option key={e.id} value={e.id} title={e.name}>{employeeFirstName(e)} · {e.name}</option>)}
                  </Select>
                </Field>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <Field label="Часы"><Input type="number" min={0} max={24} value={factHours} onChange={(e) => setFactHours(e.target.value)} disabled={locked} /></Field>
                  <Field label="Минуты"><Input type="number" min={0} max={59} step={5} value={factMin} onChange={(e) => setFactMin(e.target.value)} disabled={locked} /></Field>
                </div>
                <div style={{ fontSize: 12 }}>Длительность: <b>{hoursText(factTotal)}</b>{!factValid && <span style={{ color: '#b04a4a' }}> · проверьте часы/минуты</span>}</div>
                <Field label="Комментарий"><Input value={factReason} onChange={(e) => setFactReason(e.target.value)} placeholder="Например: работал без кассы" disabled={locked} /></Field>
                <Button disabled={locked || !factStaffId || addingFact || !factValid} loading={addingFact} onClick={() => void addFact()}>Добавить факт</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Drawer>
  )
}

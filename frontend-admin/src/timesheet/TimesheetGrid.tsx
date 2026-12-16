import { useEffect, useMemo, useRef, useState } from 'react'
import type { Plan, TSResp } from './types'
import { DAY_NAMES, MATCH_LABEL, cellCode, employeeFirstName, matchTone, planText } from './types'
import { resolveDayEntries } from './dayEntries'
import { dayKey, daysInMonth, dowMon } from './calendarOps'
import { inRect, nextCoord, normalizeRect, parseCellInput, parseTSV, serializeTSV, pushUndo, type CellCoord, type Rect, type UndoEntry } from './gridOps'
import { employeeColor } from './TimesheetCalendar'

export type CellUpdate = { staffId: number; day: string; status: string; start?: string | null; end?: string | null; label?: string | null }

function initials(name: string) {
  return name.split(/\s+/).map((x) => x[0]).join('').slice(0, 2).toUpperCase()
}

export default function TimesheetGrid({
  ts, locked, lockedDays = [], selected, onlyDiff, resetKey = 0, onSelectCell, onSaveUpdates, onDeleteCells,
}: {
  ts: TSResp; locked: boolean; lockedDays?: string[]; selected: { staffId: number; day: string } | null; onlyDiff: boolean;
  resetKey?: number;
  onSelectCell: (staffId: number, day: string) => void;
  onSaveUpdates: (updates: CellUpdate[]) => Promise<boolean>;
  onDeleteCells?: (cells: Array<{ staffId: number; day: string }>) => Promise<boolean>;
}) {
  const n = daysInMonth(ts.month)
  const employees = useMemo(() => ts.employees, [ts.employees])
  const wrapRef = useRef<HTMLDivElement>(null)
  const [anchor, setAnchor] = useState<CellCoord>({ r: 0, c: 0 })
  const [focus, setFocus] = useState<CellCoord>({ r: 0, c: 0 })
  const [editing, setEditing] = useState<{ r: number; c: number; value: string } | null>(null)
  const [undo, setUndo] = useState<Array<UndoEntry<CellUpdate[]>>>([])
  const [redo, setRedo] = useState<Array<UndoEntry<CellUpdate[]>>>([])

  const planMap = useMemo(() => new Map(ts.planned.map((p) => [`${p.staffId}|${p.day}`, p])), [ts.planned])
  const recMap = useMemo(() => new Map(ts.reconciliation.map((r) => [`${r.staffId}|${r.day}`, r])), [ts.reconciliation])
  const resolvedByDay = useMemo(() => new Map(ts.days.map((d) => [d, resolveDayEntries(ts, d)])), [ts])
  const rect = normalizeRect(anchor, focus)

  useEffect(() => { setUndo([]); setRedo([]); setEditing(null) }, [resetKey, ts.month, ts.storeUuid])
  useEffect(() => {
    if (!selected) return
    const r = employees.findIndex((e) => e.id === selected.staffId)
    const c = Number(selected.day.slice(8, 10)) - 1
    if (r >= 0 && c >= 0 && c < n) {
      setAnchor({ r, c }); setFocus({ r, c })
    }
  }, [selected, employees, n])

  const dayOf = (c: number) => dayKey(ts.month, c + 1)
  const cellPlan = (r: number, c: number): Plan | undefined => {
    const e = employees[r]
    return e ? planMap.get(`${e.id}|${dayOf(c)}`) : undefined
  }
  const cellRec = (r: number, c: number) => {
    const e = employees[r]
    return e ? recMap.get(`${e.id}|${dayOf(c)}`) : undefined
  }
  const changesFrom = (updates: CellUpdate[]): { before: CellUpdate[]; after: CellUpdate[] } => {
    const before = updates.map((u) => {
      const p = planMap.get(`${u.staffId}|${u.day}`)
      return { staffId: u.staffId, day: u.day, status: p?.status ?? 'off', start: p?.start ?? null, end: p?.end ?? null, label: p?.label ?? null }
    })
    return { before, after: updates }
  }
  const commit = async (updates: CellUpdate[]) => {
    if (!updates.length) return
    if (locked || updates.some((u) => lockedDays.includes(u.day))) return
    const { before, after } = changesFrom(updates)
    const ok = await onSaveUpdates(updates)
    if (ok) {
      setUndo((s) => pushUndo(s, { before, after }))
      setRedo([])
    }
  }
  const applyUndo = async () => {
    const last = undo[undo.length - 1]
    if (!last || locked) return
    const ok = await onSaveUpdates(last.before)
    if (ok) { setUndo((s) => s.slice(0, -1)); setRedo((s) => [...s, last]) }
  }
  const applyRedo = async () => {
    const last = redo[redo.length - 1]
    if (!last || locked) return
    const ok = await onSaveUpdates(last.after)
    if (ok) { setRedo((s) => s.slice(0, -1)); setUndo((s) => pushUndo(s, last)) }
  }

  const startEdit = (value?: string) => {
    if (locked || lockedDays.includes(dayOf(focus.c)) || !employees.length) return
    const p = cellPlan(focus.r, focus.c)
    setEditing({ r: focus.r, c: focus.c, value: value ?? cellCode(p) })
  }
  const finishEdit = async (commitEdit: boolean) => {
    if (!editing) return
    const { r, c, value } = editing
    setEditing(null)
    if (!commitEdit) return
    const parsed = parseCellInput(value)
    if (!parsed) return
    const emp = employees[r]
    if (!emp) return
    await commit([{ staffId: emp.id, day: dayOf(c), status: parsed.status, start: parsed.start ?? null, end: parsed.end ?? null, label: null }])
  }
  const moveSelection = (key: string, extend: boolean) => {
    const next = nextCoord(key, focus, employees.length - 1, n - 1)
    setFocus(next)
    if (!extend) setAnchor(next)
    const emp = employees[next.r]
    if (emp) onSelectCell(emp.id, dayOf(next.c))
  }
  const selectedValues = (r: Rect): string[][] => {
    const out: string[][] = []
    for (let r0 = r.r1; r0 <= r.r2; r0++) {
      const row: string[] = []
      for (let c0 = r.c1; c0 <= r.c2; c0++) row.push(cellCode(cellPlan(r0, c0)))
      out.push(row)
    }
    return out
  }
  const applyMatrix = async (matrix: string[][], startR: number, startC: number) => {
    const updates: CellUpdate[] = []
    for (let i = 0; i < matrix.length; i++) {
      for (let j = 0; j < matrix[i].length; j++) {
        const r = startR + i, c = startC + j
        if (r < 0 || r >= employees.length || c < 0 || c >= n) continue
        const parsed = parseCellInput(matrix[i][j])
        if (!parsed) continue
        updates.push({ staffId: employees[r].id, day: dayOf(c), status: parsed.status, start: parsed.start ?? null, end: parsed.end ?? null, label: null })
      }
    }
    await commit(updates)
  }
  const fill = async (direction: 'down' | 'right') => {
    if (locked || !employees.length) return
    const source = cellPlan(rect.r1, rect.c1)
    if (!source) return
    const updates: CellUpdate[] = []
    if (direction === 'down') {
      for (let r = rect.r1 + 1; r <= rect.r2; r++) {
        updates.push({ staffId: employees[r].id, day: dayOf(rect.c1), status: source.status, start: source.start, end: source.end, label: source.label })
      }
    } else {
      for (let c = rect.c1 + 1; c <= rect.c2; c++) {
        updates.push({ staffId: employees[rect.r1].id, day: dayOf(c), status: source.status, start: source.start, end: source.end, label: source.label })
      }
    }
    await commit(updates)
  }
  const clear = async () => {
    if (locked) return
    const cells: Array<{ staffId: number; day: string }> = []
    for (let r = rect.r1; r <= rect.r2; r++) for (let c = rect.c1; c <= rect.c2; c++) {
      cells.push({ staffId: employees[r].id, day: dayOf(c) })
    }
    if (!cells.length) return
    if (onDeleteCells) { await onDeleteCells(cells); return }
    const updates: CellUpdate[] = cells.map((x) => ({ ...x, status: 'off', start: null, end: null, label: null }))
    await commit(updates)
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (editing) return
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) void applyRedo(); else void applyUndo(); return }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); void applyRedo(); return }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); void fill('down'); return }
    if (mod && e.key.toLowerCase() === 'r') { e.preventDefault(); void fill('right'); return }
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); setAnchor({ r: 0, c: 0 }); setFocus({ r: Math.max(0, employees.length - 1), c: n - 1 }); return }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Tab') {
      e.preventDefault(); moveSelection(e.key, e.shiftKey); return
    }
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); startEdit(); return }
    if (e.key === 'Escape') { setEditing(null); return }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); void clear(); return }
    if (e.key.length === 1 && !mod && !e.altKey) { e.preventDefault(); startEdit(e.key) }
  }
  const onCopy = (e: React.ClipboardEvent) => {
    if (editing) return
    e.preventDefault()
    e.clipboardData.setData('text/plain', serializeTSV(selectedValues(rect)))
  }
  const onPaste = (e: React.ClipboardEvent) => {
    if (editing || locked) return
    const text = e.clipboardData.getData('text/plain')
    if (!text) return
    e.preventDefault()
    void applyMatrix(parseTSV(text), rect.r1, rect.c1)
  }

  return (
    <>
      <div
        ref={wrapRef}
        className="ts-gridwrap"
        tabIndex={0}
        onKeyDown={onKeyDown}
        onCopy={onCopy}
        onPaste={onPaste}
        aria-label="Табель в виде таблицы"
      >
        <table className="ts-grid">
          <thead>
            <tr className="ts-grid-weekdays">
              <th className="emp">День недели</th>
              {Array.from({ length: n }, (_, c) => {
                const dow = dowMon(ts.month, c + 1)
                return <th key={c} title={DAY_NAMES[dow]} className={dow >= 5 ? 'ts-grid-wknd' : ''}>{DAY_NAMES[dow]}</th>
              })}
              <th />
            </tr>
            <tr className="ts-grid-dates">
              <th className="emp">Сотрудник · Эвотор</th>
              {Array.from({ length: n }, (_, c) => <th key={c} title={DAY_NAMES[dowMon(ts.month, c + 1)]}>{c + 1}</th>)}
              <th>Итого</th>
            </tr>
          </thead>
          <tbody>
            {employees.map((emp, r) => {
              const color = employeeColor(emp, ts.employees)
              let totalMin = 0
              const row = Array.from({ length: n }, (_, c) => {
                const day = dayOf(c)
                const plan = cellPlan(r, c)
                const rec = cellRec(r, c)
                const mm = rec && !['ok', 'expected', 'off', 'no_plan'].includes(rec.match) ? rec.match : ''
                if (plan && (plan.status === 'work' || plan.status === 'approved')) {
                  const [ah, am] = (plan.start ?? '').split(':').map(Number)
                  const [bh, bm] = (plan.end ?? '').split(':').map(Number)
                  if ([ah, am, bh, bm].every(Number.isFinite) && bh * 60 + bm > ah * 60 + am) totalMin += bh * 60 + bm - (ah * 60 + am)
                }
                if (onlyDiff && !mm && !(plan && (plan.status === 'work' || plan.status === 'approved') && !(rec && rec.actualMinutes > 0))) return null
                const inSel = inRect(rect, r, c)
                const isFocus = focus.r === r && focus.c === c
                const isEditing = editing?.r === r && editing?.c === c
                const dayEntries = resolvedByDay.get(day) ?? []
                const entry = dayEntries.find((e) => e.plan?.staffId === emp.id) ?? (!plan ? dayEntries.find((e) => !e.plan && e.factEmp?.id === emp.id) : undefined)
                const actualNames = entry ? entry.facts.map((a) => a.employeeName).filter(Boolean).join(', ') : ''
                const factMinutes = entry?.factMinutes ?? 0
                return (
                  <td
                    key={c}
                    className={`cell ${inSel ? 'sel inrange' : ''} ${dowMon(ts.month, c + 1) >= 5 ? 'weekend' : ''}`}
                    data-staff={emp.id}
                    data-day={day}
                    onClick={(e) => {
                      const next = { r, c }
                      setFocus(next); if (!e.shiftKey) setAnchor(next)
                      onSelectCell(emp.id, day)
                      wrapRef.current?.focus()
                    }}
                    onDoubleClick={() => { setAnchor({ r, c }); setFocus({ r, c }); startEdit() }}
                  >
                    {isEditing ? (
                      <input
                        className="ts-cellinput"
                        autoFocus
                        value={editing.value}
                        onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                        onBlur={() => void finishEdit(true)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') { e.preventDefault(); void finishEdit(true) }
                          else if (e.key === 'Escape') { e.preventDefault(); void finishEdit(false) }
                          else if (e.key === 'Tab') { e.preventDefault(); void finishEdit(true) }
                        }}
                      />
                    ) : (
                      <div className="ts-celltxt">
                        {plan ? (
                          plan.status === 'work' || plan.status === 'approved'
                            ? <span className="ts-cellplan">{planText(plan)}</span>
                            : <span className="ts-celloff">{STATUS_LABEL_FALLBACK(plan.status)}</span>
                        ) : null}
                        {factMinutes > 0 || actualNames ? (
                          <span className="ts-cellfact">{actualNames || 'факт'} · {Math.round(factMinutes / 6) / 10} ч</span>
                        ) : plan && (plan.status === 'work' || plan.status === 'approved') ? (
                          <span className="ts-cellwarn">нет факта</span>
                        ) : null}
                        {mm ? <span className="ts-cellwarn">{MATCH_LABEL[mm] ?? mm}</span> : null}
                      </div>
                    )}
                  </td>
                )
              })
              return (
                <tr key={emp.id}>
                  <td className="emp">
                    <div className="ts-grid-emp" title={emp.name}>
                      <span className="ts-avatar" style={{ background: color }}>{initials(emp.name)}</span>
                      <span><b>{employeeFirstName(emp)}</b><br /><span style={{ color: '#707784', fontSize: 10 }}>{emp.position || emp.role} · из Эвотора</span></span>
                    </div>
                  </td>
                  {row}
                  <td><b>{Math.round(totalMin / 6) / 10} ч</b></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="ts-hint">
        <span><span className="ts-kbd">↑↓←→</span> выбор</span>
        <span><span className="ts-kbd">Shift</span> диапазон</span>
        <span><span className="ts-kbd">Enter / F2</span> редактировать</span>
        <span><span className="ts-kbd">Del</span> выходной</span>
        <span><span className="ts-kbd">⌘/Ctrl+C</span> / <span className="ts-kbd">V</span> копировать/вставить</span>
        <span><span className="ts-kbd">⌘/Ctrl+D / R</span> заполнить</span>
        <span><span className="ts-kbd">⌘/Ctrl+Z</span> отменить</span>
      </div>
    </>
  )
}

function STATUS_LABEL_FALLBACK(status: string): string {
  return ({ off: 'Выходной', vacation: 'Отпуск', sick: 'Больничный' } as Record<string, string>)[status] ?? status
}

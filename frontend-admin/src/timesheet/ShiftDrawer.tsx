import { useEffect, useMemo, useState } from 'react'
import { Button, Drawer, Field, Input, Select } from '../ui/kit'
import type { Employee, Override, Plan, Recon, TSResp } from './types'
import { MATCH_LABEL, STATUS_LABEL, actualsForCell, employeeFirstName, employeeIdentity, templateHoursForDay } from './types'
import ReplaceReasonDialog, { makeReplaceReason, type ReplaceReasonCode, type ReplaceReasonPayload } from './ReplaceReasonDialog'
import { hoursText, planMinutesOf, type DayEntry } from './dayEntries'

export default function ShiftDrawer({
  open = true, ts, selected, overrides, locked, lockedReason, onOpenPeriod, busy, onClose, onSavePlan, onDeletePlan, onDeleteActual, onQuickReplace, onSaveOverride, onRevertOverride, replacementEntry, onApproveReplacement, onOtherLogin,
}: {
  open?: boolean; ts: TSResp | null; selected: { staffId: number; day: string } | null; overrides: Override[]; locked: boolean; lockedReason?: string | null; onOpenPeriod?: () => void; busy: string;
  onClose: () => void;
  onSavePlan: (plan: { status: string; start: string | null; end: string | null; label: string | null }) => Promise<void>;
  onDeletePlan?: () => Promise<void> | void;
  onDeleteActual?: () => Promise<void> | void;
  onQuickReplace?: (effectiveStaffId: number, minutesOverride: number | null, reason: ReplaceReasonPayload) => Promise<void> | void;
  onSaveOverride: (input: { effectiveStaffId: number; minutesOverride: number | null; sourceKind: string; sourceRef: string | null; reason: string; reasonCode?: ReplaceReasonCode; reasonDetail?: string | null }) => Promise<void>;
  onRevertOverride: (id: number) => Promise<void>;
  replacementEntry?: DayEntry;
  onApproveReplacement?: (entry: DayEntry) => void | Promise<void>;
  onOtherLogin?: (entry: DayEntry) => void | Promise<void>;
}) {
  const emp = selected && ts ? ts.employees.find((e) => e.id === selected.staffId) : null
  const day = selected?.day ?? ''
  const plan = useMemo<Plan | undefined>(() => selected && ts ? ts.planned.find((p) => p.staffId === selected.staffId && p.day === day) : undefined, [ts?.planned, selected, day])
  const rec = useMemo<Recon | undefined>(() => selected && ts ? ts.reconciliation.find((r) => r.staffId === selected.staffId && r.day === day) : undefined, [ts?.reconciliation, selected, day])
  const cellActual = useMemo(() => selected && ts ? actualsForCell(ts, selected.staffId, day) : [], [ts, selected, day])
  const rawRows = rec?.rawActual ?? []
  const effRows = cellActual
  const planMinutes = planMinutesOf(plan)
  const rawMinutes = rawRows.reduce((sum, a) => sum + (a.minutes || 0), 0)
  const effMinutes = effRows.reduce((sum, a) => sum + (a.minutes || 0), 0)
  const factSourceLabel = effRows.some((a) => a.sourceKind === 'manual_fact' && a.overrideId != null) ? 'ручной факт' : effRows.some((a) => a.sourceKind === 'plan' && a.overrideId == null) ? 'по плану' : effRows.some((a) => a.overrideId != null) ? 'изменено вручную' : effRows.some((a) => a.sourceKind === 'manual_fact') ? 'ручной факт' : effRows.length ? 'факт' : 'нет факта'
  const [status, setStatus] = useState('work')
  const [start, setStart] = useState('09:00')
  const [end, setEnd] = useState('18:00')
  const [label, setLabel] = useState('')
  const [ovStaff, setOvStaff] = useState('')
  const [ovHours, setOvHours] = useState('0')
  const [ovMin, setOvMin] = useState('0')
  const [ovSourceKind, setOvSourceKind] = useState('cash_shift')
  const [ovSourceRef, setOvSourceRef] = useState('')
  const [ovReasonCode, setOvReasonCode] = useState<ReplaceReasonCode>('worked_under_other_login')
  const [ovReasonDetail, setOvReasonDetail] = useState('')
  const [ovInclude, setOvInclude] = useState(true)
  const [quickStaffId, setQuickStaffId] = useState<number>(0)
  const [replaceTarget, setReplaceTarget] = useState<{ id: number; name: string } | null>(null)

  useEffect(() => {
    const def = templateHoursForDay(ts?.templateStatus?.template, day)
    setStatus(plan?.status ?? 'work')
    setStart(plan?.start ?? def.start)
    setEnd(plan?.end ?? def.end)
    setLabel(plan?.label ?? '')
    const raw = rec?.rawActual?.[0] ?? rec?.actual?.[0]
    setOvSourceKind(raw?.sourceKind === 'sales_docs' ? 'sales_docs' : raw?.sourceKind === 'manual' ? 'manual' : raw?.sourceKind ? 'cash_shift' : 'manual')
    setOvSourceRef(raw?.sourceRef ?? '')
    setOvStaff('')
    const identity = emp ? employeeIdentity(emp) : ''
    const activeOverride = (overrides ?? []).some((o) => o.business_day === day && o.status === 'active' && emp && o.effective_employee_uuid === identity)
    const initial = activeOverride || effMinutes > 0 ? effMinutes : (planMinutes > 0 ? planMinutes : rawMinutes)
    setOvHours(String(Math.floor(Math.max(0, initial) / 60)))
    setOvMin(String(Math.max(0, initial) % 60))
    setOvReasonCode('worked_under_other_login'); setOvReasonDetail('')
    setOvInclude(true)
  }, [selected?.staffId, day, ts?.templateStatus?.template?.version, plan?.start, plan?.end, plan?.status, cellActual, overrides])

  const effNames = cellActual.map((a) => a.employeeName).filter(Boolean).join(', ') || (rec?.rawActual ?? []).map((a) => a.employeeName).filter(Boolean).join(', ')
  useEffect(() => {
    const hit = cellActual[0] ?? rec?.rawActual?.[0]
    const uuid = hit?.employeeUuid
    const found = uuid ? ts?.employees.find((e) => e.evotorEmployeeUuid === uuid || `staff:${e.id}` === uuid) : undefined
    setQuickStaffId(found?.id ?? selected?.staffId ?? 0)
  }, [selected?.staffId, day, cellActual, rec?.rawActual, ts?.employees])

  const dayOverrides = overrides.filter((o) => o.business_day === day && o.status === 'active')
  const employees = ts?.employees ?? []
  const ovH = Number(ovHours)
  const ovM = Number(ovMin)
  const totalOv = Number.isFinite(ovH) && Number.isFinite(ovM) ? Math.round(ovH * 60 + ovM) : 0
  const durationValid = Number.isInteger(ovH) && Number.isInteger(ovM) && ovH >= 0 && ovH <= 24 && ovM >= 0 && ovM <= 59 && totalOv >= 0 && totalOv <= 1440
  const setDuration = (mins: number) => { const m = Math.max(0, Math.min(1440, Math.round(mins))); setOvHours(String(Math.floor(m / 60))); setOvMin(String(m % 60)) }
  const timeLabel = (ms: number | null | undefined) => ms == null ? '—' : new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  const activePlanOverride = emp ? dayOverrides.find((o) => o.source_kind === 'plan' && o.effective_employee_uuid === employeeIdentity(emp)) : undefined
  const savePlanHours = () => {
    if (!selected || !durationValid) return
    void onSaveOverride({ effectiveStaffId: selected.staffId, minutesOverride: totalOv, sourceKind: 'manual_fact', sourceRef: null, reason: 'Фактическое время в табеле', reasonCode: 'other', reasonDetail: 'Фактическое время в табеле' })
  }

  return (
    <Drawer open={Boolean(open && selected)} onClose={onClose} title={selected && emp ? `${employeeFirstName(emp)} · ${Number(day.slice(8, 10))} число` : 'Редактор'} wide>
      {!selected || !emp ? null : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 12, color: 'var(--c-ink-2, #667085)' }}>
            {emp.position || emp.role} · сотрудник из Эвотора
          </div>
          {locked && lockedReason && (
            <div className="ts-banner locked" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>{lockedReason}</span>
              {onOpenPeriod && <Button size="sm" variant="danger" onClick={onOpenPeriod}>Открыть период</Button>}
            </div>
          )}
          <div style={{ background: '#f7f8fa', border: '1px solid #e3e5ea', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 11, color: '#667085' }}>Фактически работал</div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>{effNames || 'нет факта'}</div>
            {onDeleteActual && (effRows.length > 0 || rawRows.length > 0) && <div><Button size="sm" variant="danger" disabled={locked || busy === 'delete-actual'} onClick={() => void onDeleteActual()}>Удалить факт</Button></div>}
            {onQuickReplace && (
              <div>
                <div style={{ fontSize: 11, color: '#667085', marginBottom: 4 }}>Нажмите на имя, чтобы выбрать другого сотрудника из списка:</div>
                <Select value={quickStaffId || ''} disabled={locked} onChange={(e) => {
                  const id = Number(e.target.value)
                  const picked = employees.find((x) => x.id === id)
                  if (id && picked && id !== quickStaffId) setReplaceTarget({ id, name: employeeFirstName(picked) })
                  else if (id) setQuickStaffId(id)
                }}>
                  <option value="">— выбрать сотрудника —</option>
                  {employees.map((e) => <option key={e.id} value={e.id} title={e.name}>{employeeFirstName(e)}</option>)}
                </Select>
                <ReplaceReasonDialog open={replaceTarget != null} previousName={effNames || 'нет факта'} toName={replaceTarget?.name || ''} onClose={() => setReplaceTarget(null)} onConfirm={(payload) => {
                  const target = replaceTarget
                  setReplaceTarget(null)
                  if (target && onQuickReplace) return onQuickReplace(target.id, null, payload)
                }} />
              </div>
            )}
            {replacementEntry?.kind === 'replacement' && (
              <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid #e3e5ea', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {replacementEntry.approvalStatus === 'approved' ? (
                  <span className="ts-approved">✓ Замена утверждена</span>
                ) : (
                  <>
                    <span style={{ fontSize: 11, color: '#b7791f' }}>Нужно утвердить замену</span>
                    <Button size="sm" variant="danger" disabled={locked} onClick={() => void onApproveReplacement?.(replacementEntry)}>Утвердить замену</Button>
                  </>
                )}
                <Button size="sm" variant="secondary" disabled={locked} onClick={() => void onOtherLogin?.(replacementEntry)}>Считать, что работал {replacementEntry.planEmp ? employeeFirstName(replacementEntry.planEmp) : 'плановый'} (другой логин)</Button>
              </div>
            )}
            {replacementEntry?.sameNameHint && <div style={{ fontSize: 11, color: '#b7791f' }}>Имена совпадают, но ID сотрудников разные — проверьте замену.</div>}
          </div>
          <div style={{ background: '#f7f8fa', border: '1px solid #e3e5ea', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            <div><b>План:</b> {plan ? `${plan.start ?? '—'}–${plan.end ?? '—'} · ${hoursText(planMinutes)}` : 'нет плана'}</div>
            <div><b>В табеле:</b> {hoursText(effMinutes)} ({factSourceLabel})</div>
            {rawRows.length > 0 && <div style={{ color: '#667085' }}><b>Касса (справочно):</b> {rawRows.map((a) => `${timeLabel(a.startedAt)}–${timeLabel(a.endedAt)} · ${hoursText(a.minutes)}`).join('; ')}</div>}
          </div>
          <div style={{ border: '1px solid var(--c-line, #e3e5ea)', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontWeight: 700, fontSize: 13 }}>Длительность в табеле</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Field label="Часы"><Input type="number" min={0} max={24} step={1} value={ovHours} onChange={(e) => setOvHours(e.target.value)} disabled={locked} /></Field>
              <Field label="Минуты"><Input type="number" min={0} max={59} step={5} value={ovMin} onChange={(e) => setOvMin(e.target.value)} disabled={locked} /></Field>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Button size="sm" variant="ghost" disabled={locked} onClick={() => setDuration(totalOv - 30)}>−30</Button>
              <Button size="sm" variant="ghost" disabled={locked} onClick={() => setDuration(totalOv - 15)}>−15</Button>
              <Button size="sm" variant="ghost" disabled={locked} onClick={() => setDuration(totalOv + 15)}>+15</Button>
              <Button size="sm" variant="ghost" disabled={locked} onClick={() => setDuration(totalOv + 30)}>+30</Button>
            </div>
            <div style={{ fontSize: 12 }}>Итого: <b>{hoursText(totalOv)}</b>{!durationValid && <span style={{ color: '#b04a4a' }}> · минуты 0–59, часы 0–24</span>}</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Button size="sm" disabled={locked || !durationValid || busy === 'override'} loading={busy === 'override'} onClick={savePlanHours}>Сохранить часы</Button>
              <Button size="sm" variant="secondary" disabled={locked} onClick={() => { setDuration(planMinutes); if (activePlanOverride) void onRevertOverride(activePlanOverride.id) }}>Как по плану</Button>
              {rawRows.length > 0 && <Button size="sm" variant="secondary" disabled={locked} onClick={() => setDuration(rawMinutes)}>Взять из кассы</Button>}
              {activePlanOverride && <Button size="sm" variant="ghost" disabled={locked || busy === `rev-${activePlanOverride.id}`} onClick={() => void onRevertOverride(activePlanOverride.id)}>Вернуть как по плану</Button>}
            </div>
          </div>
          <Field label="Статус плана">
            <Select value={status} onChange={(e) => setStatus(e.target.value)} disabled={locked}>
              {['work', 'off', 'vacation', 'sick', 'draft', 'preliminary'].map((s) => <option key={s} value={s}>{STATUS_LABEL[s] ?? s}</option>)}
            </Select>
          </Field>
          {status === 'work' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Field label="Начало"><Input type="time" value={start} onChange={(e) => setStart(e.target.value)} disabled={locked} /></Field>
              <Field label="Конец"><Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} disabled={locked} /></Field>
            </div>
          )}
          <Field label="Заметка"><Input value={label} onChange={(e) => setLabel(e.target.value)} disabled={locked} placeholder="Комментарий к смене" /></Field>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button disabled={locked || busy === 'plan'} loading={busy === 'plan'} onClick={() => void onSavePlan({ status, start: status === 'work' ? start : null, end: status === 'work' ? end : null, label: label || null })}>Сохранить план</Button>
            {plan && onDeletePlan && <Button variant="danger" disabled={busy === 'plan'} onClick={() => void onDeletePlan()}>Удалить смену</Button>}
          </div>

          <details className="ts-advanced">
            <summary>Дополнительно: технические поля и ручная корректировка</summary>
            <div style={{ borderTop: '1px solid var(--c-line, #e3e5ea)', paddingTop: 8 }}>
            <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--c-ink-2, #667085)' }}>
              <div>Факт Эвотор (справочно): <b>{rawRows.length ? rawRows.map((a) => `${a.employeeName ?? '—'} ${hoursText(a.minutes)} (${a.sourceKind}${a.sourceRef ? ':' + a.sourceRef : ''})`).join('; ') : 'нет'}</b></div>
              <div>В табеле: <b>{effRows.length ? effRows.map((a) => `${a.employeeName ?? '—'} ${hoursText(a.minutes)}`).join('; ') : 'нет'}</b></div>
              <div>Совпадение: <b>{rec ? MATCH_LABEL[rec.match] ?? rec.match : 'нет данных'}</b>{rec?.warnings?.length ? ` · ${rec.warnings.join('; ')}` : ''}</div>
            </div>
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Field label="Фактически работал (из сотрудников Эвтор)">
                <Select value={ovStaff} onChange={(e) => setOvStaff(e.target.value)} disabled={locked}>
                  <option value="">Не менять / выбрать</option>
                  {employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </Select>
              </Field>
              <Field label="Источник">
                <Select value={ovSourceKind} onChange={(e) => setOvSourceKind(e.target.value)} disabled={locked}>
                  <option value="cash_shift">cash_shift</option>
                  <option value="sales_docs">sales_docs</option>
                  <option value="manual">manual</option>
                </Select>
              </Field>
              {ovSourceKind !== 'manual' && <Field label="Source ref (session/doc id)"><Input value={ovSourceRef} onChange={(e) => setOvSourceRef(e.target.value)} disabled={locked} /></Field>}
              <Field label="Причина замены (обязательно)">
                <Select value={ovReasonCode} onChange={(e) => { setOvReasonCode(e.target.value as ReplaceReasonCode); setOvReasonDetail('') }} disabled={locked}>
                  <option value="worked_under_other_login">Работал не под своим паролем</option>
                  <option value="employee_replacement">Менял сотрудника</option>
                  <option value="other">Прочее</option>
                </Select>
              </Field>
              {ovReasonCode === 'employee_replacement' && (
                <Field label="В связи с чем (необязательно)"><Input value={ovReasonDetail} onChange={(e) => setOvReasonDetail(e.target.value)} disabled={locked} placeholder="Например: замена заболевшего сотрудника" /></Field>
              )}
              {ovReasonCode === 'other' && (
                <Field label="Что сделали / причина (обязательно)"><Input value={ovReasonDetail} onChange={(e) => setOvReasonDetail(e.target.value)} disabled={locked} placeholder="Опишите, что произошло" /></Field>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input type="checkbox" checked={ovInclude} onChange={(e) => setOvInclude(e.target.checked)} disabled={locked} /> включать в расчёт зарплаты
              </label>
              <Button
                disabled={locked || !ovStaff || (ovReasonCode === 'other' && !ovReasonDetail.trim()) || busy === 'override'}
                loading={busy === 'override'}
                onClick={() => { const payload = makeReplaceReason(ovReasonCode, ovReasonDetail); void onSaveOverride({ effectiveStaffId: Number(ovStaff), minutesOverride: durationValid ? totalOv : null, sourceKind: ovSourceKind, sourceRef: ovSourceKind === 'manual' ? null : ovSourceRef || null, reason: payload.reason, reasonCode: payload.reasonCode, reasonDetail: payload.reasonDetail }) }}
              >Применить корректировку</Button>
            </div>
            {dayOverrides.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#707784', marginBottom: 4 }}>Активные корректировки дня</div>
                {dayOverrides.map((o) => (
                  <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, padding: '5px 0', borderTop: '1px solid var(--c-line, #e3e5ea)' }}>
                    <span style={{ flex: 1 }}>{o.effective_employee_name ?? '—'} · {o.minutes_override != null ? hoursText(o.minutes_override) : 'без длительности'} · {o.reason}</span>
                    <Button size="sm" variant="ghost" disabled={locked || busy === `rev-${o.id}`} onClick={() => void onRevertOverride(o.id)}>Вернуть</Button>
                  </div>
                ))}
              </div>
            )}
            </div>
          </details>
        </div>
      )}
    </Drawer>
  )
}

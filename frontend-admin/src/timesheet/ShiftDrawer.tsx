import { useEffect, useMemo, useState } from 'react'
import { Button, Drawer, Field, Input, Select } from '../ui/kit'
import type { Employee, Override, Plan, Recon, TSResp } from './types'
import { MATCH_LABEL, STATUS_LABEL, minuteText } from './types'

export default function ShiftDrawer({
  open = true, ts, selected, overrides, locked, busy, onClose, onSavePlan, onDeletePlan, onSaveOverride, onRevertOverride,
}: {
  open?: boolean; ts: TSResp | null; selected: { staffId: number; day: string } | null; overrides: Override[]; locked: boolean; busy: string;
  onClose: () => void;
  onSavePlan: (plan: { status: string; start: string | null; end: string | null; label: string | null }) => Promise<void>;
  onDeletePlan?: () => Promise<void> | void;
  onSaveOverride: (input: { effectiveStaffId: number; minutesOverride: number | null; sourceKind: string; sourceRef: string | null; reason: string }) => Promise<void>;
  onRevertOverride: (id: number) => Promise<void>;
}) {
  const emp = selected && ts ? ts.employees.find((e) => e.id === selected.staffId) : null
  const day = selected?.day ?? ''
  const plan = useMemo<Plan | undefined>(() => selected && ts ? ts.planned.find((p) => p.staffId === selected.staffId && p.day === day) : undefined, [ts?.planned, selected, day])
  const rec = useMemo<Recon | undefined>(() => selected && ts ? ts.reconciliation.find((r) => r.staffId === selected.staffId && r.day === day) : undefined, [ts?.reconciliation, selected, day])
  const [status, setStatus] = useState('work')
  const [start, setStart] = useState('09:00')
  const [end, setEnd] = useState('18:00')
  const [label, setLabel] = useState('')
  const [ovStaff, setOvStaff] = useState('')
  const [ovMinutes, setOvMinutes] = useState('')
  const [ovSourceKind, setOvSourceKind] = useState('cash_shift')
  const [ovSourceRef, setOvSourceRef] = useState('')
  const [ovReason, setOvReason] = useState('')
  const [ovInclude, setOvInclude] = useState(true)

  useEffect(() => {
    setStatus(plan?.status ?? 'work')
    setStart(plan?.start ?? '09:00')
    setEnd(plan?.end ?? '18:00')
    setLabel(plan?.label ?? '')
    const raw = rec?.rawActual?.[0] ?? rec?.actual?.[0]
    setOvSourceKind(raw?.sourceKind === 'sales_docs' ? 'sales_docs' : raw?.sourceKind === 'manual' ? 'manual' : raw?.sourceKind ? 'cash_shift' : 'manual')
    setOvSourceRef(raw?.sourceRef ?? '')
    setOvStaff('')
    setOvMinutes(raw?.minutes ? String(raw.minutes) : '')
    setOvReason('')
    setOvInclude(true)
  }, [selected?.staffId, day])

  const dayOverrides = overrides.filter((o) => o.business_day === day && o.status === 'active')
  const rawRows = rec?.rawActual ?? []
  const effRows = rec?.actual ?? []
  const employees = ts?.employees ?? []

  return (
    <Drawer open={Boolean(open && selected)} onClose={onClose} title={selected && emp ? `${emp.name} · ${Number(day.slice(8, 10))} число` : 'Редактор'} wide>
      {!selected || !emp ? null : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 12, color: 'var(--c-ink-2, #667085)' }}>
            {emp.position || emp.role} · UUID {emp.evotorEmployeeUuid?.slice(0, 8) ?? '—'} · сотрудник из Эвтор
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

          <div style={{ borderTop: '1px solid var(--c-line, #e3e5ea)', paddingTop: 12 }}>
            <h3 style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>Факт и корректировка</h3>
            <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--c-ink-2, #667085)' }}>
              <div>Сырой факт Эвтор: <b>{rawRows.length ? rawRows.map((a) => `${a.employeeName ?? '—'} ${a.minutes} мин (${a.sourceKind}${a.sourceRef ? ':' + a.sourceRef : ''})`).join('; ') : 'нет'}</b></div>
              <div>Эффективный факт: <b>{effRows.length ? effRows.map((a) => `${a.employeeName ?? '—'} ${minuteText(a.minutes)}`).join('; ') : 'нет'}</b></div>
              <div>Совпадение: <b>{rec ? MATCH_LABEL[rec.match] ?? rec.match : 'нет данных'}</b>{rec?.warnings?.length ? ` · ${rec.warnings.join('; ')}` : ''}</div>
            </div>
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Field label="Фактически работал (из сотрудников Эвтор)">
                <Select value={ovStaff} onChange={(e) => setOvStaff(e.target.value)} disabled={locked}>
                  <option value="">Не менять / выбрать</option>
                  {employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </Select>
              </Field>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <Field label="Минуты (можно изменить)"><Input inputMode="numeric" value={ovMinutes} onChange={(e) => setOvMinutes(e.target.value)} disabled={locked} /></Field>
                <Field label="Источник">
                  <Select value={ovSourceKind} onChange={(e) => setOvSourceKind(e.target.value)} disabled={locked}>
                    <option value="cash_shift">cash_shift</option>
                    <option value="sales_docs">sales_docs</option>
                    <option value="manual">manual</option>
                  </Select>
                </Field>
              </div>
              {ovSourceKind !== 'manual' && <Field label="Source ref (session/doc id)"><Input value={ovSourceRef} onChange={(e) => setOvSourceRef(e.target.value)} disabled={locked} /></Field>}
              <Field label="Причина (обязательно)"><Input value={ovReason} onChange={(e) => setOvReason(e.target.value)} disabled={locked} placeholder="Например: работал под логином Анны" /></Field>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input type="checkbox" checked={ovInclude} onChange={(e) => setOvInclude(e.target.checked)} disabled={locked} /> включать в расчёт зарплаты
              </label>
              <Button
                disabled={locked || !ovStaff || !ovReason.trim() || busy === 'override'}
                loading={busy === 'override'}
                onClick={() => void onSaveOverride({ effectiveStaffId: Number(ovStaff), minutesOverride: ovMinutes.trim() !== '' ? Number(ovMinutes) : null, sourceKind: ovSourceKind, sourceRef: ovSourceKind === 'manual' ? null : ovSourceRef || null, reason: ovReason.trim() })}
              >Применить корректировку</Button>
            </div>
            {dayOverrides.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#707784', marginBottom: 4 }}>Активные корректировки дня</div>
                {dayOverrides.map((o) => (
                  <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, padding: '5px 0', borderTop: '1px solid var(--c-line, #e3e5ea)' }}>
                    <span style={{ flex: 1 }}>{o.effective_employee_name ?? '—'} · {o.minutes_override ?? 'без минут'} мин · {o.reason}</span>
                    <Button size="sm" variant="ghost" disabled={locked || busy === `rev-${o.id}`} onClick={() => void onRevertOverride(o.id)}>Вернуть</Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </Drawer>
  )
}

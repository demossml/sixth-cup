import { useEffect, useMemo, useState } from 'react'
import { api, download } from '../api/client'
import { useApi } from '../api/useApi'
import { Badge, Button, Card, Drawer, ErrorBox, Field, Input, PageHeader, Select, Spinner, useToast } from '../ui/kit'

type StoreRow = { uuid: string; name: string }
type Employee = { id: number; name: string; role: string; storeUuid: string | null; evotorEmployeeUuid: string | null }
type Plan = { staffId: number; day: string; status: string; start: string | null; end: string | null; label: string | null; source: string; version: number }
type Actual = { day: string; employeeUuid: string | null; employeeName: string | null; sourceKind: string; sourceRef: string | null; startedAt: number | null; endedAt: number | null; minutes: number; openUuid?: string | null; closeUuid?: string | null; openName?: string | null; closeName?: string | null; corrected?: boolean; overrideId?: number | null; overrideReason?: string | null; payrollInclude?: boolean }
type Recon = { staffId: number | null; evotorEmployeeUuid: string | null; employeeName: string; day: string; planStatus: string | null; match: string; plannedMinutes: number; rawMinutes: number; actualMinutes: number; overrideMinutes: number; plannedStart?: string | null; plannedEnd?: string | null; actual: Actual[]; rawActual: Actual[]; overrides: number[]; warnings: string[] }
type TSResp = { storeUuid: string; month: string; timezone: string; employees: Employee[]; days: string[]; planned: Plan[]; rawActual: Actual[]; actual: Actual[]; reconciliation: Recon[]; published: { publishedAt: number | null; publishedBy: string | null; version: number } | null; summary: Record<string, number> }
type Template = { id: number; name: string; isDefault: number; days: { weekday: number; status: string; start?: string | null; end?: string | null }[] }
type Override = { id: number; business_day: string; source_kind: string; source_ref: string | null; effective_employee_uuid: string | null; effective_employee_name: string | null; minutes_override: number | null; payroll_include: number; reason: string; status: string; created_by: string; created_at: number }

const DAY_NAMES = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const STATUS_LABEL: Record<string, string> = { work: 'Работа', off: 'Выходной', vacation: 'Отпуск', sick: 'Больничный', draft: 'Черновик', preliminary: 'Предварительно', approved: 'Утверждено' }
const MATCH_LABEL: Record<string, string> = {
  ok: 'Совпало', expected: 'Ожидается', absent: 'Не вышел', late: 'Опоздание', early: 'Ранний уход',
  partial: 'Частично', replacement: 'Замена', unscheduled: 'Вне графика', off_but_worked: 'Работал в выходной',
  open_shift: 'Смена открыта', unknown_employee: 'Сотрудник не определён', no_plan: 'Нет плана', off: 'Выходной',
}

function minuteText(m: number | null | undefined) {
  const v = Number(m) || 0
  const h = Math.floor(v / 60)
  const mi = v % 60
  return mi ? `${h} ч ${mi} мин` : `${h} ч`
}
function tone(match: string): 'ok' | 'warn' | 'bad' | 'neutral' | 'brand' {
  if (match === 'ok') return 'ok'
  if (match === 'absent') return 'bad'
  if (match === 'replacement' || match === 'unscheduled' || match === 'off_but_worked' || match === 'unknown_employee') return 'warn'
  if (match === 'open_shift' || match === 'expected') return 'brand'
  return 'neutral'
}
function prevMonth(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
}

export default function Timesheet() {
  const { push } = useToast()
  const storesApi = useApi<{ stores: StoreRow[] }>('/evotor/stores')
  const storeList = storesApi.data?.stores ?? []
  const [storeUuid, setStoreUuid] = useState('')
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7))
  const [onlyDiff, setOnlyDiff] = useState(false)
  const [sel, setSel] = useState<{ staffId: number; day: string } | null>(null)
  const [form, setForm] = useState({ status: 'work', start: '09:00', end: '18:00', label: '' })
  const [overrideForm, setOverrideForm] = useState({ effectiveStaffId: '', minutes: '', sourceKind: 'cash_shift', sourceRef: '', reason: '' })
  const [busy, setBusy] = useState('')
  const [tplName, setTplName] = useState('Основной')
  const [tplDays, setTplDays] = useState(Array.from({ length: 7 }, (_, i) => ({ weekday: i, status: i < 5 ? 'work' : 'off', start: '09:00', end: '18:00' })))

  useEffect(() => {
    if (!storeUuid && storeList.length) setStoreUuid(storeList[0].uuid)
  }, [storeList, storeUuid])

  const q = storeUuid ? `storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}` : ''
  const ts = useApi<TSResp>(storeUuid ? `/timesheet?${q}` : null)
  const templates = useApi<{ templates: Template[] }>(storeUuid ? `/timesheet/templates?storeUuid=${encodeURIComponent(storeUuid)}` : null)
  const actualApi = useApi<{ overrides: Override[] }>(storeUuid ? `/timesheet/actual?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}` : null)

  const planMap = useMemo(() => new Map((ts.data?.planned ?? []).map((p) => [`${p.staffId}|${p.day}`, p])), [ts.data])
  const reconMap = useMemo(() => new Map((ts.data?.reconciliation ?? []).map((r) => [`${r.staffId}|${r.day}`, r])), [ts.data])

  const reloadAll = () => { ts.reload(); templates.reload(); actualApi.reload() }

  const saveCell = async () => {
    if (!sel || !storeUuid) return
    setBusy('plan')
    try {
      await api('/timesheet', { method: 'PUT', body: { storeUuid, updates: [{ staffId: sel.staffId, day: sel.day, status: form.status, start: form.start || null, end: form.end || null, label: form.label || null }] } })
      push('День табеля сохранён')
      reloadAll()
    } catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }

  const saveOverride = async () => {
    if (!sel || !storeUuid || !overrideForm.effectiveStaffId || !overrideForm.reason.trim()) return
    setBusy('override')
    try {
      const minutes = overrideForm.minutes.trim() ? Number(overrideForm.minutes) : null
      await api('/timesheet/actual/override', {
        method: 'POST',
        body: {
          storeUuid, day: sel.day, sourceKind: overrideForm.sourceKind,
          sourceRef: overrideForm.sourceKind === 'manual' ? null : overrideForm.sourceRef || null,
          effectiveStaffId: Number(overrideForm.effectiveStaffId),
          minutesOverride: minutes, reason: overrideForm.reason.trim(), payrollInclude: true,
        },
      })
      push('Фактический сотрудник сохранён')
      setOverrideForm({ effectiveStaffId: '', minutes: '', sourceKind: 'cash_shift', sourceRef: '', reason: '' })
      reloadAll()
    } catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }

  const revertOverride = async (id: number) => {
    setBusy(`rev-${id}`)
    try { await api(`/timesheet/actual/override/${id}/revert`, { method: 'POST' }); push('Корректировка отменена'); reloadAll() }
    catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }

  const publish = async () => {
    if (!storeUuid) return
    try { await api('/timesheet/publish', { method: 'POST', body: { storeUuid, month } }); push('Табель опубликован'); reloadAll() }
    catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') }
  }
  const copyPrev = async () => {
    if (!storeUuid) return
    try { const r = await api<{ count: number }>('/timesheet/copy', { method: 'POST', body: { storeUuid, fromMonth: prevMonth(month), toMonth: month } }); push(`Скопировано дней: ${r.count}`); reloadAll() }
    catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') }
  }
  const saveTemplate = async () => {
    if (!storeUuid) return
    try { await api('/timesheet/templates', { method: 'POST', body: { storeUuid, name: tplName, isDefault: true, days: tplDays } }); push('Шаблон сохранён'); templates.reload() }
    catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') }
  }
  const applyTemplate = async () => {
    if (!storeUuid) return
    const t = templates.data?.templates?.find((x) => x.isDefault) ?? templates.data?.templates?.[0]
    if (!t) { push('Сначала сохраните шаблон', 'bad'); return }
    try { const r = await api<{ count: number }>('/timesheet/apply-template', { method: 'POST', body: { storeUuid, month, templateId: t.id, overwrite: false } }); push(`Заполнено дней: ${r.count}`); reloadAll() }
    catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') }
  }

  const openCell = (staffId: number, day: string) => {
    const p = planMap.get(`${staffId}|${day}`)
    setForm({ status: p?.status ?? 'work', start: p?.start ?? '09:00', end: p?.end ?? '18:00', label: p?.label ?? '' })
    const rec = reconMap.get(`${staffId}|${day}`)
    const cash = rec?.rawActual?.find((a) => a.sourceKind === 'cash_shift' && a.sourceRef)
    setOverrideForm({ effectiveStaffId: '', minutes: String(rec?.rawMinutes || 0), sourceKind: cash ? 'cash_shift' : 'manual', sourceRef: cash?.sourceRef ?? '', reason: '' })
    setSel({ staffId, day })
  }

  const displayedEmployees = useMemo(() => (ts.data?.employees ?? []).filter((e) => {
    if (!onlyDiff) return true
    return (ts.data?.reconciliation ?? []).some((r) => r.staffId === e.id && !['ok', 'off', 'no_plan', 'expected'].includes(r.match))
  }), [ts.data, onlyDiff])

  const selectedRec = sel ? reconMap.get(`${sel.staffId}|${sel.day}`) : undefined
  const selectedEmployee = sel ? ts.data?.employees.find((e) => e.id === sel.staffId) : undefined
  const selectedOverrides = (actualApi.data?.overrides ?? []).filter((o) => sel && o.business_day === sel.day && (!sel.staffId || true))

  return (
    <section className="view is-active" data-view="timesheet">
      <PageHeader
        title="Табель"
        subtitle="План и факт смен из Эвотор. Редактирование только в админке; касса показывает read-only."
        actions={<Button variant="secondary" onClick={() => download(`/timesheet/export?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}&format=csv`, `timesheet-${month}.csv`)} disabled={!storeUuid}>CSV</Button>}
      />
      <div className="an2-filters" style={{ marginBottom: 12 }}>
        <Select aria-label="Точка" value={storeUuid} onChange={(e) => setStoreUuid(e.target.value)}>
          <option value="">Выберите точку Эвотор</option>
          {storeList.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}
        </Select>
        <Input aria-label="Месяц" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        <Button variant="secondary" onClick={publish} disabled={!storeUuid}>Опубликовать</Button>
        <Button variant="secondary" onClick={copyPrev} disabled={!storeUuid}>Копировать прошлый месяц</Button>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} />Только расхождения</label>
      </div>
      {storesApi.error && <ErrorBox message={storesApi.error} onRetry={storesApi.reload} />}
      {!storeUuid && !storesApi.loading && <Card>Выберите точку, синхронизированную из Эвотора.</Card>}
      {storeUuid && ts.loading && !ts.data && <Spinner />}
      {storeUuid && ts.error && <ErrorBox message={ts.error} onRetry={ts.reload} />}
      {ts.data && (
        <>
          <Card className="mb-3">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span>{ts.data.timezone}</span>
              <span>План: {minuteText(ts.data.summary.plannedMinutes)}</span>
              <span>Факт: {minuteText(ts.data.summary.effectiveMinutes)}</span>
              <span>Отсутствий: {ts.data.summary.absent}</span>
              <span>Замен/вне графика: {ts.data.summary.unscheduled}</span>
              {ts.data.published?.publishedAt ? <Badge tone="ok">Опубликован</Badge> : <Badge tone="neutral">Черновик</Badge>}
            </div>
          </Card>
          <Card pad={false} className="overflow-auto">
            <table style={{ borderCollapse: 'collapse', width: 'max-content', minWidth: '100%', fontSize: 12 }}>
              <thead>
                <tr>
                  <th style={{ position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 2, textAlign: 'left', padding: '8px 10px', minWidth: 150 }}>Сотрудник</th>
                  {ts.data.days.map((d) => <th key={d} style={{ padding: '6px 4px', minWidth: 92, borderLeft: '1px solid var(--line)' }}>{d.slice(8, 10)}<br /><span className="text-ink-tertiary">{DAY_NAMES[new Date(d + 'T12:00:00Z').getUTCDay() === 0 ? 6 : new Date(d + 'T12:00:00Z').getUTCDay() - 1]}</span></th>)}
                </tr>
              </thead>
              <tbody>
                {displayedEmployees.map((e) => (
                  <tr key={e.id}>
                    <th style={{ position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1, textAlign: 'left', padding: '8px 10px', borderTop: '1px solid var(--line)' }}>{e.name}<div className="text-[11px] text-ink-tertiary">{e.role}</div></th>
                    {ts.data!.days.map((day) => {
                      const p = planMap.get(`${e.id}|${day}`)
                      const r = reconMap.get(`${e.id}|${day}`)
                      const hasDiff = r && !['ok', 'off', 'no_plan', 'expected'].includes(r.match)
                      return (
                        <td key={day} onClick={() => openCell(e.id, day)} style={{ verticalAlign: 'top', padding: '5px 4px', borderTop: '1px solid var(--line)', borderLeft: '1px solid var(--line)', cursor: 'pointer', background: hasDiff ? 'var(--c-warn-soft, #fff7ed)' : undefined }}>
                          {p && <div>{p.status === 'work' ? `${p.start ?? ''}–${p.end ?? ''}` : STATUS_LABEL[p.status] ?? p.status}</div>}
                          {r?.actual?.some((a) => a.minutes > 0 || a.corrected) && (
                            <div style={{ marginTop: 3 }} className="text-ink-secondary">
                              {r.actual.filter((a) => a.minutes > 0 || a.corrected).map((a, i) => (
                                <div key={i}>{a.employeeName || '?'} {minuteText(a.minutes)}{a.corrected ? ' ✎' : ''}</div>
                              ))}
                            </div>
                          )}
                          {r && r.match !== 'ok' && r.match !== 'no_plan' && r.match !== 'off' && (
                            <div style={{ marginTop: 3 }}><Badge tone={tone(r.match)} icon={false}>{MATCH_LABEL[r.match] ?? r.match}</Badge></div>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          {ts.data.reconciliation.some((r) => r.staffId === null) && (
            <Card className="mt-3">
              <b>Факт с неизвестными сотрудниками</b>
              {ts.data.reconciliation.filter((r) => r.staffId === null).map((r, i) => <div key={i} className="text-sm mt-1">{r.day}: {r.employeeName} · {minuteText(r.actualMinutes)}</div>)}
            </Card>
          )}
        </>
      )}

      <Card className="mt-3">
        <h2 className="mb-2 font-semibold">Шаблон недели</h2>
        <div className="flex flex-wrap gap-2 items-center mb-2">
          <Input value={tplName} onChange={(e) => setTplName(e.target.value)} placeholder="Название" className="w-40" aria-label="Название шаблона" />
          <Button variant="secondary" onClick={saveTemplate} disabled={!storeUuid}>Сохранить шаблон</Button>
          <Button onClick={applyTemplate} disabled={!storeUuid}>Применить к месяцу</Button>
        </div>
        <div className="grid gap-2">
          {tplDays.map((d, i) => (
            <div key={d.weekday} className="flex flex-wrap items-center gap-2 text-sm">
              <b className="w-8">{DAY_NAMES[i]}</b>
              <Select value={d.status} onChange={(e) => setTplDays((prev) => prev.map((x) => x.weekday === d.weekday ? { ...x, status: e.target.value } : x))} className="w-32">
                <option value="work">Работа</option><option value="off">Выходной</option>
              </Select>
              {d.status === 'work' && <>
                <Input value={d.start} onChange={(e) => setTplDays((prev) => prev.map((x) => x.weekday === d.weekday ? { ...x, start: e.target.value } : x))} className="w-24" aria-label={`${DAY_NAMES[i]} начало`} />
                <Input value={d.end} onChange={(e) => setTplDays((prev) => prev.map((x) => x.weekday === d.weekday ? { ...x, end: e.target.value } : x))} className="w-24" aria-label={`${DAY_NAMES[i]} конец`} />
              </>}
            </div>
          ))}
        </div>
      </Card>

      <Drawer open={!!sel} onClose={() => setSel(null)} title={sel ? `${selectedEmployee?.name ?? 'Сотрудник'} · ${sel.day}` : ''} wide>
        {sel && (
          <div className="grid gap-4">
            <div>
              <b>План</b>
              <div className="grid gap-2 mt-2">
                <Field label="Статус"><Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                <div className="flex gap-2">
                  <Field label="Начало"><Input value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} placeholder="09:00" /></Field>
                  <Field label="Конец"><Input value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} placeholder="18:00" /></Field>
                </div>
                <Field label="Заметка"><Input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></Field>
                <Button loading={busy === 'plan'} onClick={saveCell}>Сохранить план</Button>
              </div>
            </div>
            <div>
              <b>Факт Эвотор</b>
              <div className="text-sm mt-1">
                {(selectedRec?.rawActual ?? []).length ? selectedRec!.rawActual.map((a, i) => <div key={i}>{a.employeeName || '?'} · {minuteText(a.minutes)} · {a.sourceKind}{a.sourceRef ? ` · ${a.sourceRef}` : ''}</div>) : <span className="text-ink-secondary">Нет сырых фактов</span>}
              </div>
              {(selectedRec?.actual ?? []).length > 0 && <div className="text-sm mt-2"><b>В расчёте:</b> {selectedRec!.actual.map((a, i) => <div key={i}>{a.employeeName || '?'} · {minuteText(a.minutes)}{a.corrected ? ` · изменено: ${a.overrideReason ?? ''}` : ''}</div>)}</div>}
            </div>
            {selectedOverrides.length > 0 && <div>
              <b>Корректировки</b>
              {selectedOverrides.map((o) => <div key={o.id} className="text-sm flex justify-between gap-2 mt-1"><span>{o.effective_employee_name} · {minuteText(o.minutes_override)} · {o.reason}</span><Button size="sm" variant="ghost" loading={busy === `rev-${o.id}`} onClick={() => revertOverride(o.id)}>Вернуть</Button></div>)}
            </div>}
            <div>
              <b>Исправить, кто фактически работал</b>
              <div className="grid gap-2 mt-2">
                <Field label="Кто работал">
                  <Select value={overrideForm.effectiveStaffId} onChange={(e) => setOverrideForm({ ...overrideForm, effectiveStaffId: e.target.value })}>
                    <option value="">Выберите сотрудника</option>
                    {(ts.data?.employees ?? []).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                  </Select>
                </Field>
                <div className="flex gap-2">
                  <Field label="Источник"><Select value={overrideForm.sourceKind} onChange={(e) => setOverrideForm({ ...overrideForm, sourceKind: e.target.value })}><option value="cash_shift">Смена Эвотор</option><option value="sales_docs">Продажи</option><option value="manual">Ручная смена</option></Select></Field>
                  {overrideForm.sourceKind !== 'manual' && <Field label="Сессия / ссылка"><Input value={overrideForm.sourceRef} onChange={(e) => setOverrideForm({ ...overrideForm, sourceRef: e.target.value })} placeholder="session_id" /></Field>}
                </div>
                <Field label="Часов (минут) — можно указать вручную"><Input type="number" value={overrideForm.minutes} onChange={(e) => setOverrideForm({ ...overrideForm, minutes: e.target.value })} placeholder="480" /></Field>
                <Field label="Причина"><Input value={overrideForm.reason} onChange={(e) => setOverrideForm({ ...overrideForm, reason: e.target.value })} placeholder="Работал под чужим логином" /></Field>
                <Button loading={busy === 'override'} disabled={!overrideForm.effectiveStaffId || !overrideForm.reason.trim()} onClick={saveOverride}>Применить корректировку</Button>
              </div>
            </div>
          </div>
        )}
      </Drawer>
    </section>
  )
}

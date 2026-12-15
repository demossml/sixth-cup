import { useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import { Button, Drawer, Field, Input, Select, useToast } from '../ui/kit'
import type { Template, TemplateStatus } from './types'

const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
type Day = { weekday: number; status: string; start: string; end: string }
type Preview = { count: number; employees: number; created: number; updated: number; skippedExisting: number; skippedManual: number; skippedLocked: number }

export default function TemplateEditor({
  open, storeUuid, month, templates, onClose, onChanged,
}: {
  open: boolean; storeUuid: string; month: string; templates: Template[]; onClose: () => void; onChanged: () => void
}) {
  const { push } = useToast()
  const [name, setName] = useState('Основной')
  const [workdayStart, setWorkdayStart] = useState('09:00')
  const [workdayEnd, setWorkdayEnd] = useState('18:00')
  const [autoApply, setAutoApply] = useState(true)
  const [days, setDays] = useState<Day[]>(() => Array.from({ length: 7 }, (_, i) => ({ weekday: i, status: 'work', start: '09:00', end: '18:00' })))
  const [applyMonth, setApplyMonth] = useState(month)
  const [mode, setMode] = useState<'empty' | 'template' | 'all'>('empty')
  const [savedId, setSavedId] = useState<number | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const statusApi = useApi<TemplateStatus>(open && storeUuid ? `/timesheet/templates/status?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(applyMonth)}` : null)
  const currentTemplate = useMemo(() => {
    const byId = savedId ? templates.find((t) => t.id === savedId) : null
    return byId ?? templates.find((x) => x.isDefault) ?? templates[0] ?? null
  }, [templates, savedId])

  useEffect(() => {
    if (!open) return
    setApplyMonth(month)
    const t = templates.find((x) => x.isDefault) ?? templates[0]
    if (t) {
      setName(t.name)
      setWorkdayStart(t.workdayStart || '09:00')
      setWorkdayEnd(t.workdayEnd || '18:00')
      setAutoApply(t.autoApply !== 0)
      setSavedId(t.id)
      setDays(Array.from({ length: 7 }, (_, i) => {
        const d = t.days.find((x) => x.weekday === i)
        return { weekday: i, status: d?.status ?? 'off', start: d?.start ?? (t.workdayStart || '09:00'), end: d?.end ?? (t.workdayEnd || '18:00') }
      }))
    } else {
      setSavedId(null)
    }
  }, [open, templates, month])

  useEffect(() => {
    if (!open || !storeUuid || !currentTemplate || !applyMonth) { setPreview(null); return }
    let alive = true
    const timer = setTimeout(() => {
      api<Preview>(`/timesheet/templates/${currentTemplate.id}/apply-preview`, {
        method: 'POST', body: { storeUuid, month: applyMonth, mode },
      }).then((p) => { if (alive) setPreview(p) }).catch(() => { if (alive) setPreview(null) })
    }, 150)
    return () => { alive = false; clearTimeout(timer) }
  }, [open, storeUuid, currentTemplate?.id, applyMonth, mode])

  const save = async () => {
    if (!storeUuid) return
    setBusy('save'); setErr('')
    try {
      const existing = savedId ? templates.find((t) => t.id === savedId) : templates.find((t) => t.isDefault)
      const r = await api<{ id: number }>(existing ? `/timesheet/templates/${existing.id}` : '/timesheet/templates', {
        method: existing ? 'PUT' : 'POST',
        body: {
          storeUuid, name, isDefault: true, workdayStart, workdayEnd, autoApply,
          days: days.map((d) => ({ weekday: d.weekday, status: d.status, start: d.status === 'work' ? d.start : null, end: d.status === 'work' ? d.end : null })),
        },
      })
      if (r?.id) setSavedId(r.id)
      push('Шаблон сохранён'); onChanged(); statusApi.reload()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Ошибка') } finally { setBusy('') }
  }

  const apply = async () => {
    if (!storeUuid || !currentTemplate) { setErr('Сначала сохраните шаблон'); return }
    if (mode === 'all' && !window.confirm(`Заменить весь план за ${applyMonth} для всех сотрудников? Ручные изменения тоже будут перезаписаны (кроме закрытых периодов).`)) return
    setBusy('apply'); setErr('')
    try {
      const r = await api<{ count: number; skippedLocked?: number; skippedManual?: number; skippedExisting?: number }>(`/timesheet/templates/${currentTemplate.id}/apply`, {
        method: 'POST', body: { storeUuid, month: applyMonth, mode },
      })
      push(`Шаблон применён к ${applyMonth}: дней ${r.count}${r.skippedManual ? `, сохранено ручных: ${r.skippedManual}` : ''}${r.skippedLocked ? `, закрытых пропущено: ${r.skippedLocked}` : ''}`)
      onChanged(); statusApi.reload(); onClose()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Ошибка') } finally { setBusy('') }
  }

  const st = statusApi.data
  return (
    <Drawer open={open} onClose={onClose} title="Шаблон недели" wide>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 12, color: '#667085' }}>Один шаблон недели на точку. Применяется ко всем сотрудникам из Эвотора; сотрудники вручную не создаются. Факт не меняется.</div>
        <Field label="Название шаблона"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
          <Field label="Рабочий день по умолчанию: начало"><Input type="time" value={workdayStart} onChange={(e) => setWorkdayStart(e.target.value)} /></Field>
          <Field label="Конец"><Input type="time" value={workdayEnd} onChange={(e) => setWorkdayEnd(e.target.value)} /></Field>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, paddingBottom: 8 }}>
            <input type="checkbox" checked={autoApply} onChange={(e) => setAutoApply(e.target.checked)} /> Автоматически применять к новым месяцам/сотрудникам
          </label>
        </div>
        <div style={{ fontSize: 11, color: '#667085' }}>Для дней «Работа» при пустом времени будет использован рабочий день по умолчанию.</div>
        {days.map((d) => (
          <div key={d.weekday} className="ts-tpl-row">
            <b>{DAYS[d.weekday]}</b>
            <Select value={d.status} onChange={(e) => setDays((cur) => cur.map((x) => x.weekday === d.weekday ? { ...x, status: e.target.value } : x))}>
              <option value="work">Работа</option><option value="off">Выходной</option>
            </Select>
            <Input type="time" value={d.start} disabled={d.status !== 'work'} onChange={(e) => setDays((cur) => cur.map((x) => x.weekday === d.weekday ? { ...x, start: e.target.value } : x))} />
            <Input type="time" value={d.end} disabled={d.status !== 'work'} onChange={(e) => setDays((cur) => cur.map((x) => x.weekday === d.weekday ? { ...x, end: e.target.value } : x))} />
          </div>
        ))}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="secondary" onClick={() => void save()} loading={busy === 'save'}>Сохранить шаблон</Button>
        </div>
        <hr style={{ border: 0, borderTop: '1px solid #e3e5ea', margin: '4px 0' }} />
        <div style={{ fontWeight: 700 }}>Применить шаблон к месяцу</div>
        {st && !st.hasTemplate && <div style={{ fontSize: 12, color: '#a66a00' }}>Шаблон ещё не создан — сначала сохраните его.</div>}
        {st && st.hasTemplate && (
          <div style={{ fontSize: 12, color: st.applied ? '#1b8f5a' : '#a66a00' }}>
            {st.applied ? `Шаблон применён к ${applyMonth}` : `Шаблон ${applyMonth} ещё не применён`} · сотрудников точки: {st.employees} · ручных дней: {st.manualDays} · закрытых дней: {st.lockedDays}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
          <Field label="Месяц"><Input type="month" value={applyMonth} onChange={(e) => setApplyMonth(e.target.value)} /></Field>
          <Field label="Режим применения">
            <Select value={mode} onChange={(e) => setMode(e.target.value as 'empty' | 'template' | 'all')}>
              <option value="empty">Заполнить только пустые дни</option>
              <option value="template">Заменить шаблонные дни, сохранить ручные</option>
              <option value="all">Заменить всё (ручные тоже; закрытые пропустить)</option>
            </Select>
          </Field>
        </div>
        {preview && (
          <div style={{ fontSize: 12, background: '#f7f8fa', borderRadius: 8, padding: 8 }}>
            Будет обработано: сотрудников {preview.employees}, дней {preview.count} · создать {preview.created}, обновить {preview.updated} · пустых пропустить {preview.skippedExisting} · ручных сохранить {preview.skippedManual} · закрытых пропустить {preview.skippedLocked}
          </div>
        )}
        {err && <div style={{ color: '#b04a4a', fontSize: 12 }}>{err}</div>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button onClick={() => void apply()} loading={busy === 'apply'} disabled={!currentTemplate}>Применить к выбранному месяцу</Button>
          <Button variant="secondary" onClick={onClose} disabled={busy !== ''}>Закрыть</Button>
        </div>
      </div>
    </Drawer>
  )
}

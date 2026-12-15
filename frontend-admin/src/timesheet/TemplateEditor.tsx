import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { Button, Drawer, Field, Input, Select, useToast } from '../ui/kit'
import type { Template } from './types'

const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
type Day = { weekday: number; status: string; start: string; end: string }
export default function TemplateEditor({
  open, storeUuid, month, templates, onClose, onChanged,
}: {
  open: boolean; storeUuid: string; month: string; templates: Template[]; onClose: () => void; onChanged: () => void
}) {
  const { push } = useToast()
  const [name, setName] = useState('Основной')
  const [days, setDays] = useState<Day[]>(() => Array.from({ length: 7 }, (_, i) => ({ weekday: i, status: i < 5 ? 'work' : 'off', start: '09:00', end: '18:00' })))
  const [overwrite, setOverwrite] = useState<'empty' | 'all'>('empty')
  const [busy, setBusy] = useState('')
  useEffect(() => {
    if (!open) return
    const t = templates.find((x) => x.isDefault) ?? templates[0]
    if (t) {
      setName(t.name)
      setDays(Array.from({ length: 7 }, (_, i) => {
        const d = t.days.find((x) => x.weekday === i)
        return { weekday: i, status: d?.status ?? 'off', start: d?.start ?? '09:00', end: d?.end ?? '18:00' }
      }))
    }
  }, [open, templates])
  const save = async () => {
    if (!storeUuid) return
    setBusy('save')
    try {
      const existing = templates.find((t) => t.name === name && t.isDefault)
      await api(existing ? `/timesheet/templates/${existing.id}` : '/timesheet/templates', {
        method: existing ? 'PUT' : 'POST',
        body: { storeUuid, name, isDefault: true, days: days.map((d) => ({ weekday: d.weekday, status: d.status, start: d.status === 'work' ? d.start : null, end: d.status === 'work' ? d.end : null })) },
      })
      push('Шаблон сохранён'); onChanged()
    } catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }
  const apply = async () => {
    if (!storeUuid) return
    const tpl = templates.find((t) => t.name === name && t.isDefault) ?? templates.find((t) => t.isDefault) ?? templates[0]
    if (!tpl) { push('Сначала сохраните шаблон', 'bad'); return }
    setBusy('apply')
    try {
      const r = await api<{ count: number; skippedLocked?: number; skippedExisting?: number }>('/timesheet/apply-template', {
        method: 'POST', body: { storeUuid, month, templateId: tpl.id, overwrite: overwrite === 'all' },
      })
      push(`Применено дней: ${r.count}${r.skippedLocked ? `, пропущено закрытых: ${r.skippedLocked}` : ''}`)
      onChanged(); onClose()
    } catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }
  return (
    <Drawer open={open} onClose={onClose} title="Шаблон недели">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 12, color: '#667085' }}>Шаблон задаёт план по дням недели. Сотрудники берутся из Эвотора, факт не меняется.</div>
        <Field label="Название шаблона"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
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
        <Field label="При применении к месяцу">
          <Select value={overwrite} onChange={(e) => setOverwrite(e.target.value as 'empty' | 'all')}>
            <option value="empty">Заполнять только пустые дни</option>
            <option value="all">Перезаписать план (кроме закрытых периодов)</option>
          </Select>
        </Field>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="secondary" onClick={() => void save()} loading={busy === 'save'}>Сохранить шаблон</Button>
          <Button onClick={() => void apply()} loading={busy === 'apply'}>Применить к {month}</Button>
        </div>
      </div>
    </Drawer>
  )
}

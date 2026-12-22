import { useEffect, useState } from 'react'
import { Button, Input, Select, useToast } from '../ui/kit'
import { api, download } from '../api/client'
import { filtersFromSearch, filtersToQuery } from './types'
import type { Filters, SavedView, ViewsResp } from './types'

const PRESETS: [string, string][] = [
  ['today', 'Сегодня'], ['yesterday', 'Вчера'], ['week', 'Эта неделя'], ['last_week', 'Прошлая неделя'],
  ['month', 'Этот месяц'], ['last_month', 'Прошлый месяц'], ['7d', '7 дней'], ['30d', '30 дней'], ['90d', '90 дней'], ['custom', 'Свой период'],
]
const COMPARE: [string, string][] = [
  ['none', 'Без сравнения'], ['prev_period', 'Прошлый период'], ['prev_year', 'Прошлый год'], ['same_weekday_avg4', 'Ср. по дню недели'],
]
const presetLabel = (k: string) => PRESETS.find(([x]) => x === k)?.[1] ?? k
const compareLabel = (k: string) => COMPARE.find(([x]) => x === k)?.[1] ?? k

export function FilterBar({
  value, onChange, stores, tab,
}: {
  value: Filters
  onChange: (f: Filters) => void
  stores: { uuid: string; name: string }[]
  tab?: string
}) {
  const sameAllowed = (f: Filters) => f.preset === 'today' || f.preset === 'yesterday' || (f.preset === 'custom' && f.from === f.to)
  const set = (p: Partial<Filters>) => {
    const next = { ...value, ...p }
    if (next.compare === 'same_weekday_avg4' && !sameAllowed(next)) next.compare = 'none'
    onChange(next)
  }
  const [open, setOpen] = useState(false)
  const [views, setViews] = useState<SavedView[]>([])
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const { push: toast } = useToast()

  useEffect(() => {
    api<ViewsResp>('/analytics/v2/views').then((d) => setViews(d.rows)).catch(() => setViews([]))
  }, [])

  const save = async () => {
    const clean = name.trim()
    if (!clean) return
    setSaving(true)
    try {
      const d = await api<ViewsResp>('/analytics/v2/views', { method: 'PUT', body: { name: clean, query: filtersToQuery(value) } })
      setViews(d.rows)
      setName('')
      toast('Представление сохранено')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось сохранить', 'bad')
    } finally {
      setSaving(false)
    }
  }

  const remove = async (viewName: string) => {
    try {
      const d = await api<ViewsResp>(`/analytics/v2/views?name=${encodeURIComponent(viewName)}`, { method: 'DELETE' })
      setViews(d.rows)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось удалить', 'bad')
    }
  }

  const share = async () => {
    const extra = tab ? { tab } : undefined
    const url = `${window.location.origin}${window.location.pathname}#/analytics?${filtersToQuery(value, extra)}`
    try {
      await navigator.clipboard.writeText(url)
      toast('Ссылка скопирована')
    } catch {
      toast(url, 'neutral')
    }
  }

  const storeName = value.stores.length > 1 ? `${value.stores.length} точек` : value.stores[0] ? (stores.find((s) => s.uuid === value.stores[0])?.name ?? value.stores[0].slice(0, 8)) : 'Все точки'

  return (
    <div className="an2-filterbar">
      <div className="an2-filters">
        <Button
          variant="secondary"
          size="sm"
          className="an2-filterbar__mobile-toggle"
          aria-expanded={open}
          aria-controls="an2-filter-fields"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? 'Скрыть фильтры' : 'Фильтры'}
        </Button>
        <div id="an2-filter-fields" className={`an2-filterbar__fields ${open ? 'is-open' : ''}`}>
          <Select aria-label="Период" className="an2-field" value={value.preset} onChange={(e) => set({ preset: e.target.value })}>
            {PRESETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select>
          {value.preset === 'custom' && (
            <>
              <Input aria-label="С" type="date" className="an2-field" value={value.from} onChange={(e) => set({ from: e.target.value })} />
              <Input aria-label="По" type="date" className="an2-field" value={value.to} onChange={(e) => set({ to: e.target.value })} />
            </>
          )}
          <Select aria-label="Сравнение" className="an2-field" value={value.compare} onChange={(e) => set({ compare: e.target.value as Filters['compare'] })}>
            {COMPARE.map(([k, l]) => (
              <option key={k} value={k} disabled={k === 'same_weekday_avg4' && !sameAllowed(value)}>{l}</option>
            ))}
          </Select>
          <Select aria-label="Точки" multiple className="an2-field" value={value.stores} onChange={(e) => set({ stores: Array.from(e.target.selectedOptions).map((o) => o.value).filter(Boolean) })}>
            {stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}
          </Select>
          <div className="an2-filters__right">
            <Input
              aria-label="Название представления"
              placeholder="Название"
              className="an2-field an2-field--name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void save() }}
            />
            <Button variant="secondary" size="sm" loading={saving} disabled={!name.trim()} onClick={() => void save()}>Сохранить</Button>
            {views.length > 0 && (
              <Select
                aria-label="Мои представления"
                className="an2-field"
                value=""
                onChange={(e) => { if (e.target.value) onChange(filtersFromSearch(e.target.value)) }}
              >
                <option value="">Мои представления</option>
                {views.map((v) => <option key={v.name} value={v.query}>{v.name}</option>)}
              </Select>
            )}
            {views.length > 0 && (
              <Select
                aria-label="Удалить представление"
                className="an2-field an2-field--narrow"
                value=""
                onChange={(e) => { if (e.target.value) void remove(e.target.value) }}
              >
                <option value="">Удалить</option>
                {views.map((v) => <option key={v.name} value={v.name}>{v.name}</option>)}
              </Select>
            )}
            <Button variant="ghost" size="sm" onClick={() => { const extra = tab ? { tab } : undefined; void download(`/analytics/v2/export/pdf?${filtersToQuery(value, extra)}`, `analytics-${tab ?? 'overview'}.pdf`) }}>PDF</Button>
            <Button variant="ghost" size="sm" onClick={() => void share()}>Ссылка</Button>
          </div>
        </div>
      </div>
      <div className="an2-filter-chips" aria-label="Активные фильтры">
        <span className="an2-filter-chip">{presetLabel(value.preset)}<button type="button" aria-label="Сбросить период" onClick={() => set({ preset: '7d' })}>×</button></span>
        {value.compare !== 'none' && <span className="an2-filter-chip">{compareLabel(value.compare)}<button type="button" aria-label="Сбросить сравнение" onClick={() => set({ compare: 'none' })}>×</button></span>}
        {value.stores.length > 0 && <span className="an2-filter-chip" title={storeName}>{value.stores.length === 1 ? storeName : `${value.stores.length} точек`}<button type="button" aria-label="Сбросить точки" onClick={() => set({ stores: [] })}>×</button></span>}
      </div>
    </div>
  )
}

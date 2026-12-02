import { Select, Input } from '../ui/kit'
import type { Filters } from './types'

const PRESETS: [string, string][] = [
  ['today', 'Сегодня'], ['yesterday', 'Вчера'], ['week', 'Эта неделя'], ['last_week', 'Прошлая неделя'],
  ['month', 'Этот месяц'], ['last_month', 'Прошлый месяц'], ['7d', '7 дней'], ['30d', '30 дней'], ['90d', '90 дней'], ['custom', 'Свой период'],
]
const COMPARE: [string, string][] = [
  ['none', 'Без сравнения'], ['prev_period', 'С прошлым периодом'], ['prev_year', 'С прошлым годом'], ['same_weekday_avg4', 'С 4 такими же днями недели'],
]

export function FilterBar({ value, onChange, stores }: { value: Filters; onChange: (f: Filters) => void; stores: { uuid: string; name: string }[] }) {
  const set = (p: Partial<Filters>) => onChange({ ...value, ...p })
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      <Select aria-label="Период" value={value.preset} onChange={(e) => set({ preset: e.target.value })}>
        {PRESETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </Select>
      {value.preset === 'custom' && (
        <>
          <Input aria-label="С" type="date" value={value.from} onChange={(e) => set({ from: e.target.value })} />
          <Input aria-label="По" type="date" value={value.to} onChange={(e) => set({ to: e.target.value })} />
        </>
      )}
      <Select aria-label="Сравнение" value={value.compare} onChange={(e) => set({ compare: e.target.value as Filters['compare'] })}>
        {COMPARE.map(([k, l]) => <option key={k} value={k} disabled={k === 'same_weekday_avg4' && !['today', 'yesterday'].includes(value.preset) && value.preset !== 'custom'}>{l}</option>)}
      </Select>
      <Select aria-label="Точка" value={value.stores[0] ?? ''} onChange={(e) => set({ stores: e.target.value ? [e.target.value] : [] })}>
        <option value="">Все точки</option>
        {stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}
      </Select>
    </div>
  )
}

import { KpiTile } from '../ui/kit'
import { fmtKop, fmtNum } from '../lib/format'
import type { Kpi, Meta } from './types'

const LABEL: Record<string, string> = {
  revenue: 'Выручка, ₽', checks: 'Чеки', avg_check: 'Средний чек, ₽', items: 'Позиции', cups: 'Чашки', discount: 'Скидки, ₽', refunds: 'Возвраты, ₽',
}
const MONEY = new Set(['revenue', 'avg_check', 'discount', 'refunds'])
// Для скидок и возвратов рост — плохо.
const INVERT = new Set(['discount', 'refunds'])

export function KpiCard({ k, meta }: { k: Kpi; meta: Meta | undefined }) {
  const value = MONEY.has(k.key) ? fmtKop(k.value) : fmtNum(k.value)
  let sub: string | undefined
  let tone: 'ok' | 'bad' | 'neutral' = 'neutral'
  if (k.delta) {
    const pct = k.delta.pct
    sub = pct == null ? 'нет базы для сравнения' : `${pct > 0 ? '+' : ''}${String(pct).replace('.', ',')}% к сравнению`
    if (pct != null && pct !== 0) tone = (pct > 0) !== INVERT.has(k.key) ? 'ok' : 'bad'
  }
  return (
    <div title={meta?.definitions[k.key]}>
      <KpiTile label={LABEL[k.key] ?? k.key} value={value} sub={sub} tone={tone} />
    </div>
  )
}

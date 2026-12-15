import type { Alert, Meta } from '../analytics2/types'

export function todayLabel(meta: Pick<Meta, 'timezone' | 'asOf'> | null | undefined): string {
  if (!meta) return ''
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: meta.timezone || 'Europe/Moscow', weekday: 'long', day: 'numeric', month: 'long',
  }).format(new Date(meta.asOf))
}

export function goalProgressText(goal: { dayRevenueKop: number | null; progressPct: number | null } | null | undefined, revenueKop: number): string {
  const target = goal?.dayRevenueKop ?? null
  if (!target || target <= 0) return 'цель не задана'
  const pct = goal?.progressPct ?? Math.round((revenueKop / target) * 1000) / 10
  const delta = revenueKop - target
  if (delta >= 0) return `цель ${pct}% · перевыполнено на ${Math.round(delta / 100)} ₽`
  return `цель ${pct}% · до цели ${Math.round(-delta / 100)} ₽`
}

export function alertRoute(alert: Pick<Alert, 'code' | 'tab'>, store: string): string {
  const p = new URLSearchParams({ preset: 'today' })
  if (store) p.set('stores', store)
  const tab = alert.tab ?? ''
  if (alert.code.includes('failed') || alert.code.includes('doc')) return '/operations'
  if (tab === 'stock' || alert.code.includes('stock') || alert.code.includes('expir') || alert.code.includes('writeoff')) return '/stock'
  if (tab === 'menu' || alert.code.includes('product') || alert.code.includes('config')) return `/menu${store ? `?store=${encodeURIComponent(store)}` : ''}`
  if (tab === 'cash' || alert.code.startsWith('payout') || alert.code.includes('cash') || alert.code.includes('shift') || alert.code.includes('returns') || alert.code.includes('unknown_payment')) {
    p.set('tab', 'cash'); return `/analytics?${p.toString()}`
  }
  if (alert.code.includes('preorder') || alert.code.includes('queue') || alert.code.includes('kitchen')) return '/preorders'
  if (tab === 'guests' || tab === 'customers') p.set('tab', 'guests')
  else if (tab === 'quality') p.set('tab', 'quality')
  else if (tab === 'menu') p.set('tab', 'menu')
  else p.set('tab', 'overview')
  return `/analytics?${p.toString()}`
}

export function hourlyCsv(day: string, hours: { hour: number; revenueKop: number; checks: number; cups: number; avgCheckKop: number }[], compare: { hour: number; revenueKop: number }[] | null) {
  const cmp = new Map((compare ?? []).map((c) => [c.hour, c.revenueKop]))
  return {
    filename: `today-hourly-${day}.csv`,
    headers: ['Час', 'Выручка ₽', 'Чеки', 'Чашки', 'Средний чек ₽', 'Сравнение ₽'],
    rows: hours.map((h) => [`${String(h.hour).padStart(2, '0')}:00`, (h.revenueKop / 100).toFixed(2).replace('.', ','), h.checks, h.cups, (h.avgCheckKop / 100).toFixed(2).replace('.', ','), cmp.has(h.hour) ? ((cmp.get(h.hour) ?? 0) / 100).toFixed(2).replace('.', ',') : '']),
  }
}

/** Чистые построители опций ECharts (без React) — легко проверять тестами. Деньги в копейках → на оси рубли. */
import type { HeatResp, SeriesResp } from './types'

const rub = (kop: number) => Math.round(kop) / 100

/** Цвета берём из токенов Steel, чтобы графики не жили своей палитрой. */
const token = (name: string, fallback: string): string => {
  if (typeof document === 'undefined') return fallback
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}
export const brandColor = () => token('--c-blue', 'royalblue')
export const mutedColor = () => token('--c-fg-muted', 'gray')
export const DOW = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

export function axisLabel(t: string, grain: string): string {
  if (grain === 'hour') return t.slice(11) + ':00'
  if (grain === 'month') return t
  return t.slice(8, 10) + '.' + t.slice(5, 7)
}

export function revenueOption(s: SeriesResp) {
  const x = s.points.map((p) => axisLabel(p.t, s.grain))
  const series: Record<string, unknown>[] = [
    { name: 'Выручка', type: s.grain === 'hour' || s.points.length > 45 ? 'line' : 'bar', data: s.points.map((p) => rub(p.revenue)), smooth: false, showSymbol: false },
  ]
  if (s.compare) series.push({ name: 'Сравнение', type: 'line', data: s.compare.map((p) => rub(p.revenue)), showSymbol: false, lineStyle: { type: 'dashed' } })
  return {
    animation: false,
    color: [brandColor()],
    grid: { left: 48, right: 12, top: 28, bottom: 28 },
    legend: { top: 0, data: series.map((x) => x.name) },
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: x },
    yAxis: { type: 'value', axisLabel: { formatter: (v: number) => (v >= 1000 ? `${v / 1000}k` : String(v)) } },
    series,
  }
}

/** Линия цели по дню: отдельная серия-константа — рисуется всегда и не зависит от markLine. */
export function withGoalLine(option: Record<string, unknown>, goalRub: number, points: { revenue: number }[]) {
  if (!(goalRub > 0)) return option
  const series = [...(option.series as Record<string, unknown>[])]
  series.push({
    name: 'Цель дня',
    type: 'line',
    data: points.map(() => goalRub),
    showSymbol: false,
    silent: true,
    lineStyle: { type: 'dashed', width: 2 },
  })
  const peak = Math.max(goalRub, ...points.map((p) => Math.round(p.revenue) / 100))
  return {
    ...option,
    yAxis: { ...(option.yAxis as Record<string, unknown>), max: Math.ceil(peak * 1.15) },
    legend: { ...(option.legend as Record<string, unknown>), data: [...((option.legend as Record<string, unknown>).data as string[]), 'Цель дня'] },
    series,
  }
}

export function heatmapOption(h: HeatResp, metric: 'revenue' | 'checks' = 'revenue') {
  const data = h.cells.map((c) => [c.h, c.d, metric === 'revenue' ? rub(c.revenue) : c.checks])
  const max = Math.max(1, ...data.map((d) => d[2]))
  return {
    animation: false,
    color: [brandColor()],
    grid: { left: 36, right: 12, top: 8, bottom: 48 },
    tooltip: { position: 'top' },
    xAxis: { type: 'category', data: Array.from({ length: 24 }, (_, i) => String(i)), splitArea: { show: true } },
    yAxis: { type: 'category', data: DOW, inverse: true },
    visualMap: { min: 0, max, calculable: false, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 120 },
    series: [{ type: 'heatmap', data }],
  }
}

export function paretoOption(rows: { name: string; revenue: number; cumShare: number }[]) {
  const top = rows.slice(0, 20)
  return {
    animation: false,
    color: [brandColor()],
    grid: { left: 48, right: 40, top: 24, bottom: 80 },
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: top.map((r) => r.name), axisLabel: { rotate: 40, interval: 0 } },
    yAxis: [{ type: 'value' }, { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } }],
    series: [
      { name: 'Выручка', type: 'bar', data: top.map((r) => rub(r.revenue)) },
      { name: 'Накопленная доля', type: 'line', yAxisIndex: 1, data: top.map((r) => r.cumShare), showSymbol: false },
    ],
  }
}

/** Горизонтальные бары: маржа по позициям (рубли) и профиль гостей (штуки). */
export function hBarOption(rows: { name: string; value: number; extra?: string }[], opts: { money?: boolean; label?: string } = {}) {
  const top = rows.slice(0, 12).reverse()
  return {
    animation: false,
    color: [brandColor()],
    grid: { left: 8, right: 24, top: 8, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (p: { name: string; value: number }[]) => `${p[0].name}<br/>${opts.label ?? ''} ${opts.money ? `${p[0].value.toLocaleString('ru-RU')} ₽` : p[0].value}`,
    },
    xAxis: { type: 'value', axisLabel: { formatter: (v: number) => (opts.money && v >= 1000 ? `${v / 1000}k` : String(v)) } },
    yAxis: { type: 'category', data: top.map((r) => r.name), axisLabel: { width: 140, overflow: 'truncate' } },
    series: [{ type: 'bar', data: top.map((r) => (opts.money ? rub(r.value) : r.value)), barMaxWidth: 18 }],
  }
}

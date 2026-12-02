/** Чистые построители опций ECharts (без React) — легко проверять тестами. Деньги в копейках → на оси рубли. */
import type { HeatResp, SeriesResp } from './types'

const rub = (kop: number) => Math.round(kop) / 100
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
    grid: { left: 48, right: 12, top: 28, bottom: 28 },
    legend: { top: 0, data: series.map((x) => x.name) },
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: x },
    yAxis: { type: 'value', axisLabel: { formatter: (v: number) => (v >= 1000 ? `${v / 1000}k` : String(v)) } },
    series,
  }
}

export function heatmapOption(h: HeatResp, metric: 'revenue' | 'checks' = 'revenue') {
  const data = h.cells.map((c) => [c.h, c.d, metric === 'revenue' ? rub(c.revenue) : c.checks])
  const max = Math.max(1, ...data.map((d) => d[2]))
  return {
    animation: false,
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

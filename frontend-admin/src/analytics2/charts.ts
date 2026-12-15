/** Чистые построители опций ECharts (без React). Деньги в копейках → на оси рубли. */
import type { CashDayRow, HeatResp, HourlyResp, MenuMatrixResp, SeriesResp, StaffingResp } from './types'

const rub = (kop: number) => Math.round(kop) / 100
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

export function revenueOption(s: SeriesResp, mobile = false) {
  const x = s.points.map((p) => axisLabel(p.t, s.grain))
  const series: Record<string, unknown>[] = [
    { name: 'Выручка', type: s.grain === 'hour' || s.points.length > 45 ? 'line' : 'bar', data: s.points.map((p) => rub(p.revenue)), smooth: false, showSymbol: false, barMaxWidth: 18 },
  ]
  if (s.compare) series.push({ name: 'Сравнение', type: 'line', data: s.compare.map((p) => rub(p.revenue)), showSymbol: false, lineStyle: { type: 'dashed' } })
  return {
    animation: false,
    color: [brandColor(), mutedColor()],
    grid: { left: mobile ? 4 : 12, right: mobile ? 8 : 16, top: 34, bottom: mobile ? 26 : 32, containLabel: true },
    legend: { top: 0, type: 'scroll', textStyle: { fontSize: mobile ? 11 : 12 }, data: series.map((x) => x.name) },
    tooltip: { trigger: 'axis', confine: true },
    xAxis: { type: 'category', data: x, axisLabel: { fontSize: mobile ? 10 : 11, hideOverlap: true } },
    yAxis: { type: 'value', axisLabel: { fontSize: mobile ? 10 : 11, formatter: (v: number) => (v >= 1000 ? `${v / 1000}k` : String(v)) } },
    series,
  }
}

export function withGoalLine(option: Record<string, unknown>, goalRub: number, points: { revenue: number }[]) {
  if (!(goalRub > 0)) return option
  const series = [...(option.series as Record<string, unknown>[])]
  series.push({ name: 'Цель дня', type: 'line', data: points.map(() => goalRub), showSymbol: false, silent: true, lineStyle: { type: 'dashed', width: 2 } })
  const peak = Math.max(goalRub, ...points.map((p) => Math.round(p.revenue) / 100))
  return {
    ...option,
    yAxis: { ...(option.yAxis as Record<string, unknown>), max: Math.ceil(peak * 1.15) },
    legend: { ...(option.legend as Record<string, unknown>), data: [...((option.legend as Record<string, unknown>).data as string[]), 'Цель дня'] },
    series,
  }
}

export function heatmapOption(h: HeatResp, metric: 'revenue' | 'checks' = 'revenue', mobile = false) {
  const data = h.cells.map((c) => [c.h, c.d, metric === 'revenue' ? rub(c.revenue) : c.checks])
  const max = Math.max(1, ...data.map((d) => d[2]))
  return {
    animation: false,
    color: [brandColor()],
    grid: { left: mobile ? 24 : 34, right: mobile ? 4 : 10, top: 8, bottom: mobile ? 38 : 44, containLabel: false },
    tooltip: { position: 'top', confine: true },
    xAxis: { type: 'category', data: Array.from({ length: 24 }, (_, i) => String(i)), splitArea: { show: true }, axisLabel: { interval: mobile ? 3 : 1, fontSize: mobile ? 9 : 11 } },
    yAxis: { type: 'category', data: DOW, inverse: true, axisLabel: { fontSize: mobile ? 10 : 11 } },
    visualMap: { min: 0, max, calculable: false, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: mobile ? 90 : 120, itemWidth: mobile ? 8 : 10, textStyle: { fontSize: 10 } },
    series: [{ type: 'heatmap', data, itemStyle: { borderWidth: 1, borderColor: 'var(--surface, #fff)' } }],
  }
}

export function paretoOption(rows: { name: string; revenue: number; cumShare: number }[]) {
  const top = rows.slice(0, 12).reverse()
  return {
    animation: false,
    color: [brandColor()],
    grid: { left: 4, right: 36, top: 8, bottom: 8, containLabel: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true },
    xAxis: { type: 'value', axisLabel: { formatter: (v: number) => (v >= 1000 ? `${v / 1000}k` : String(v)) } },
    yAxis: { type: 'category', data: top.map((r) => r.name), axisLabel: { width: 120, overflow: 'truncate', fontSize: 11 } },
    series: [{ name: 'Выручка', type: 'bar', data: top.map((r) => rub(r.revenue)), barMaxWidth: 18 }],
  }
}

/** Горизонтальные бары: маржа/рейтинг/оплаты; без поворота подписей. */
export function hBarOption(rows: { name: string; value: number; extra?: string }[], opts: { money?: boolean; label?: string; mobile?: boolean } = {}) {
  const limit = opts.mobile ? 5 : 12
  const top = rows.slice(0, limit).reverse()
  return {
    animation: false,
    color: [brandColor()],
    grid: { left: 4, right: 24, top: 8, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      confine: true,
      formatter: (p: { name: string; value: number }[]) => `${p[0].name}<br/>${opts.label ?? ''} ${opts.money ? `${p[0].value.toLocaleString('ru-RU')} ₽` : p[0].value}`,
    },
    xAxis: { type: 'value', axisLabel: { fontSize: opts.mobile ? 10 : 11, formatter: (v: number) => (opts.money && v >= 1000 ? `${v / 1000}k` : String(v)) } },
    yAxis: { type: 'category', data: top.map((r) => r.name), axisLabel: { width: opts.mobile ? 90 : 140, overflow: 'truncate', fontSize: opts.mobile ? 10 : 11 } },
    series: [{ type: 'bar', data: top.map((r) => (opts.money ? rub(r.value) : r.value)), barMaxWidth: opts.mobile ? 14 : 18 }],
  }
}

/** Часовой спрос Today/Analytics: бары по часам, сравнение со средним/прошлым, подсветка пиков/простоя. */
export function hourlyOption(h: HourlyResp, opts: { mobile?: boolean; metric?: HourlyResp['metric'] } = {}) {
  const mobile = !!opts.mobile
  const metric = opts.metric ?? h.metric
  const peak = new Set(h.peakHours)
  const idle = new Set(h.idleHours)
  const toVal = (p: { hour: number; value: number; checks: number; cups: number; revenueKop: number; avgCheckKop: number }) => {
    if (metric === 'revenue') return rub(p.revenueKop)
    if (metric === 'avg_check') return rub(p.avgCheckKop)
    if (metric === 'cups') return p.cups
    return p.checks
  }
  const x = h.hours.map((p) => `${p.hour}:00`)
  const cur = metric === 'revenue' ? h.hours : h.hours
  const series: Record<string, unknown>[] = [{
    name: metric === 'checks' ? 'Чеки' : metric === 'cups' ? 'Чашки' : 'Выручка',
    type: 'bar',
    data: cur.map((p) => ({
      value: toVal(p),
      itemStyle: {
        color: peak.has(p.hour) ? brandColor() : idle.has(p.hour) ? mutedColor() : 'rgba(43, 107, 255, 0.55)',
        borderRadius: [3, 3, 0, 0],
      },
    })),
    barMaxWidth: mobile ? 10 : 18,
    ...(h.nowHour != null ? {
      markLine: {
        silent: true, symbol: 'none',
        lineStyle: { color: '#e5484d', type: 'dashed' },
        label: { formatter: 'сейчас', fontSize: 10 },
        data: [{ xAxis: `${h.nowHour}:00` }],
      },
    } : {}),
  }]
  const compareMode = h.meta?.compare?.mode ?? h.compareMode
  if (h.compareHours && metric !== 'avg_check') {
    series.push({ name: compareMode === 'same_weekday_avg4' ? 'Обычно' : 'Сравнение', type: 'line', data: h.compareHours.map((p) => toVal(p)), showSymbol: false, lineStyle: { type: 'dashed', width: 2 } })
  }
  return {
    animation: false,
    color: [brandColor(), mutedColor()],
    grid: { left: 4, right: mobile ? 8 : 14, top: 34, bottom: mobile ? 24 : 30, containLabel: true },
    legend: { top: 0, type: 'scroll', textStyle: { fontSize: mobile ? 11 : 12 }, data: series.map((s) => s.name) },
    tooltip: { trigger: 'axis', confine: true },
    xAxis: { type: 'category', data: x, axisLabel: { interval: mobile ? 3 : 1, fontSize: mobile ? 9 : 11, hideOverlap: true } },
    yAxis: { type: 'value', axisLabel: { fontSize: mobile ? 10 : 11, formatter: (v: number) => (metric === 'revenue' && v >= 1000 ? `${v / 1000}k` : String(v)) } },
    series,
  }
}

/** Меню-инженерия: популярность × маржа; на телефоне UI показывает квадранты списком. */
export function menuMatrixOption(m: MenuMatrixResp, mobile = false) {
  const rows = m.rows.filter((r) => r.marginPct != null)
  const colors: Record<string, string> = { star: '#2bb673', plowhorse: '#f0a020', puzzle: '#2b6bff', dog: '#c5cbd6' }
  return {
    animation: false,
    grid: { left: 10, right: 14, top: 12, bottom: 10, containLabel: true },
    tooltip: { trigger: 'item', confine: true, formatter: (p: { data: [number, number, number, string, string] }) => `${p.data[4]}<br/>шт: ${p.data[0]} · маржа: ${p.data[1]}% · выручка: ${Math.round(p.data[2])} ₽` },
    xAxis: { type: 'value', name: 'Штуки', nameLocation: 'middle', nameGap: 24, axisLabel: { fontSize: mobile ? 10 : 11 } },
    yAxis: { type: 'value', name: 'Маржа, %', axisLabel: { fontSize: mobile ? 10 : 11 } },
    series: [{
      type: 'scatter',
      data: rows.map((r) => [r.qty, r.marginPct ?? 0, rub(r.revenueKop), r.quadrant, r.name]),
      symbolSize: (d: number[]) => Math.max(8, Math.min(30, Math.sqrt(Math.abs(d[2])) * 1.5)),
      itemStyle: { color: (p: { data: [number, number, number, string, string] }) => colors[p.data[3]] ?? brandColor() },
      markLine: {
        silent: true, symbol: 'none',
        lineStyle: { type: 'dashed', color: 'var(--line-2, #cbd2dc)' },
        data: [{ xAxis: m.thresholds.qtyMedian }, { yAxis: m.thresholds.marginMedian }],
      },
    }],
  }
}

export function staffingOption(s: StaffingResp) {
  const x = s.hours.map((h) => `${h.hour}:00`)
  return {
    animation: false,
    color: [brandColor(), mutedColor()],
    grid: { left: 4, right: 10, top: 30, bottom: 24, containLabel: true },
    legend: { top: 0, type: 'scroll' },
    tooltip: { trigger: 'axis', confine: true },
    xAxis: { type: 'category', data: x, axisLabel: { interval: 3, fontSize: 10 } },
    yAxis: { type: 'value', minInterval: 1, axisLabel: { fontSize: 10 } },
    series: [
      { name: 'По графику', type: 'bar', data: s.hours.map((h) => h.scheduled ?? 0), barMaxWidth: 12 },
      { name: 'Рекомендуется', type: 'line', data: s.hours.map((h) => h.recommended ?? 0), showSymbol: false, step: 'end' },
    ],
  }
}


/** Сравнение 2-3 напитков по часам: линии, без двойных осей. */
export function productCompareOption(series: { key: string; name: string; hours: { hour: number; value: number }[] }[], opts: { metric: 'qty' | 'revenue' | 'checks'; mobile?: boolean } = { metric: 'qty' }) {
  const mobile = !!opts.mobile
  const colors = [brandColor(), '#2bb673', '#f0a020']
  return {
    animation: false,
    color: colors,
    grid: { left: 4, right: mobile ? 8 : 14, top: 34, bottom: mobile ? 24 : 30, containLabel: true },
    legend: { top: 0, type: 'scroll', textStyle: { fontSize: mobile ? 11 : 12 } },
    tooltip: { trigger: 'axis', confine: true },
    xAxis: { type: 'category', data: Array.from({ length: 24 }, (_, h) => `${h}:00`), axisLabel: { interval: mobile ? 3 : 1, fontSize: mobile ? 9 : 11 } },
    yAxis: { type: 'value', axisLabel: { fontSize: 10, formatter: (v: number) => (opts.metric === 'revenue' && v >= 1000 ? `${v / 1000}k` : String(v)) } },
    series: series.map((s, i) => ({ name: s.name, type: 'line', showSymbol: false, lineStyle: { width: 2 }, data: s.hours.map((h) => opts.metric === 'revenue' ? rub(h.value) : h.value), color: colors[i % colors.length] })),
  }
}

/** Оплаты по дням: stacked bars cash/card/other/unknown + доход/расход кассы. */
export function paymentMixOption(series: CashDayRow[], mobile = false) {
  const days = series.map((d) => d.day.slice(5))
  const mk = (name: string, key: keyof CashDayRow, color: string) => ({ name, type: 'bar', stack: 'pay', barMaxWidth: mobile ? 12 : 20, itemStyle: { color }, data: series.map((d) => rub(Number(d[key]) || 0)) })
  return {
    animation: false,
    color: [brandColor(), '#2bb673', '#f0a020', mutedColor()],
    grid: { left: 4, right: mobile ? 8 : 14, top: 34, bottom: mobile ? 24 : 30, containLabel: true },
    legend: { top: 0, type: 'scroll', textStyle: { fontSize: mobile ? 11 : 12 } },
    tooltip: { trigger: 'axis', confine: true },
    xAxis: { type: 'category', data: days, axisLabel: { fontSize: 10, hideOverlap: true } },
    yAxis: { type: 'value', axisLabel: { fontSize: 10, formatter: (v: number) => (v >= 1000 ? `${v / 1000}k` : String(v)) } },
    series: [
      mk('Наличные', 'cashSalesKop', brandColor()),
      mk('Карта', 'cardSalesKop', '#2bb673'),
      mk('Прочее/СБП', 'otherSalesKop', '#f0a020'),
      mk('Не указано', 'unknownSalesKop', mutedColor()),
    ],
  }
}

/** Часовой график одного товара: value уже в нужных единицах (qty/checks/рубли). */
export function productHourlyOption(resp: { hours: { hour: number; value: number; qty: number; revenueKop: number }[]; compareHours?: { hour: number; value: number }[] | null; peakHours?: number[] }, mobile = false) {
  const peak = new Set(resp.peakHours ?? [])
  const x = resp.hours.map((h) => `${h.hour}:00`)
  return {
    animation: false,
    color: [brandColor(), mutedColor()],
    grid: { left: 4, right: mobile ? 8 : 14, top: 34, bottom: mobile ? 24 : 30, containLabel: true },
    legend: { top: 0, type: 'scroll', textStyle: { fontSize: mobile ? 11 : 12 } },
    tooltip: { trigger: 'axis', confine: true },
    xAxis: { type: 'category', data: x, axisLabel: { interval: mobile ? 3 : 1, fontSize: mobile ? 9 : 11, hideOverlap: true } },
    yAxis: { type: 'value', axisLabel: { fontSize: 10 } },
    series: [
      { name: 'Товар', type: 'bar', barMaxWidth: mobile ? 10 : 18, data: resp.hours.map((h) => ({ value: h.value, itemStyle: { color: peak.has(h.hour) ? brandColor() : 'rgba(43, 107, 255, .55)', borderRadius: [3, 3, 0, 0] } })) },
      ...(resp.compareHours ? [{ name: 'Обычно', type: 'line', showSymbol: false, lineStyle: { type: 'dashed', width: 2 }, data: resp.compareHours.map((h) => h.value) }] : []),
    ],
  }
}

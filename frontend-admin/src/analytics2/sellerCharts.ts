import { fmtNum } from '../lib/format'

export type SellerRow = {
  rank?: number
  sellerKey: string
  sellerName: string
  salesCount: number
  shiftsCount: number
  itemsQtyPerShift: number
  positionsPerShift: number
  salesCountPerShift: number
  dessertQtyPerShift: number
  newCardsPerShift: number
  sellRevenuePerShiftRub: number
  sellRevenueKop: number
  sellRevenueRub: number
  avgCheckRub: number
  itemsQty: number
  positionsCount: number
  itemsPerCheck: number
  dessertQty: number
  dessertPositionsCount: number
  dessertAttachPct: number
  dessertQtySharePct: number
  cardSalesCount: number
  cardSalesSharePct: number
  cardSalesShareOfRevenuePct?: number
  newCardsCount: number
  newCardsAttributedCount: number
  newCardsUnattributedCount: number
  newCardsPer100Checks: number
  refundRatePct: number
}

export type SellerMetricDef = { key: keyof SellerRow; label: string; unit: 'number' | 'decimal' | 'money' | 'percent' }

export const SELLER_METRICS: SellerMetricDef[] = [
  { key: 'salesCount', label: 'Чеки', unit: 'number' },
  { key: 'shiftsCount', label: 'Смены', unit: 'number' },
  { key: 'itemsQty', label: 'Позиции', unit: 'number' },
  { key: 'itemsQtyPerShift', label: 'Позиции/смена', unit: 'decimal' },
  { key: 'positionsPerShift', label: 'Строки/смена', unit: 'decimal' },
  { key: 'salesCountPerShift', label: 'Чеки/смена', unit: 'decimal' },
  { key: 'dessertQtyPerShift', label: 'Десерты/смена', unit: 'decimal' },
  { key: 'positionsCount', label: 'Строки', unit: 'number' },
  { key: 'itemsPerCheck', label: 'Поз/чек', unit: 'decimal' },
  { key: 'dessertQty', label: 'Десерты', unit: 'number' },
  { key: 'dessertAttachPct', label: 'Десерты % чеков', unit: 'percent' },
  { key: 'newCardsAttributedCount', label: 'Новые карты', unit: 'number' },
  { key: 'newCardsPerShift', label: 'Новые карты/смена', unit: 'decimal' },
  { key: 'sellRevenuePerShiftRub', label: 'Выручка/смена', unit: 'money' },
  { key: 'cardSalesSharePct', label: 'Чеки с картой %', unit: 'percent' },
  { key: 'sellRevenueRub', label: 'Выручка', unit: 'money' },
  { key: 'avgCheckRub', label: 'Средний чек', unit: 'money' },
  { key: 'refundRatePct', label: 'Возвраты %', unit: 'percent' },
]

export const SELLER_COLORS = ['#2b6bff', '#2bb673', '#f0a020', '#a855f7', '#e5484d', '#0891b2', '#64748b', '#db2777', '#16a34a', '#9333ea', '#ea580c']

export const sellerMetricValue = (row: SellerRow, key: keyof SellerRow): number => Number(row[key] ?? 0) || 0

export function sellerMetricText(value: number, unit: SellerMetricDef['unit']): string {
  if (unit === 'money') return `${fmtNum(value)} ₽`
  if (unit === 'percent') return `${String(value).replace('.', ',')}%`
  if (unit === 'decimal') return String(value).replace('.', ',')
  return fmtNum(value)
}

const attributed = (rows: SellerRow[]) => rows.filter((r) => r.sellerKey !== 'unknown')
const avg = (rows: SellerRow[], key: keyof SellerRow) => {
  const list = attributed(rows)
  return list.length ? list.reduce((s, r) => s + sellerMetricValue(r, key), 0) / list.length : 0
}
export const sellerMedian = (rows: SellerRow[], key: keyof SellerRow) => {
  const values = attributed(rows).map((r) => sellerMetricValue(r, key)).sort((a, b) => a - b)
  if (!values.length) return 0
  const mid = Math.floor(values.length / 2)
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}
const sortedRows = (rows: SellerRow[], key: keyof SellerRow) => [...attributed(rows)].sort((a, b) => sellerMetricValue(b, key) - sellerMetricValue(a, key) || a.sellerName.localeCompare(b.sellerName, 'ru'))

function axisMoneyOrNumber(unit: SellerMetricDef['unit'], v: number): string {
  if (unit === 'money') return v >= 1000 ? `${Math.round(v / 1000)}k ₽` : `${v} ₽`
  if (unit === 'percent') return `${v}%`
  return String(v)
}

/** Горизонтальный рейтинг по одной метрике: продавцы сверху вниз, подписи значений, средняя. */
export function sellerRankOption(rows: SellerRow[], key: keyof SellerRow, mobile = false, sortKey?: keyof SellerRow) {
  const def = SELLER_METRICS.find((m) => m.key === key) ?? SELLER_METRICS[0]
  const sorted = sortedRows(rows, sortKey ?? key)
  const unknown = rows.find((r) => r.sellerKey === 'unknown')
  const top = (unknown ? [...sorted, unknown] : sorted).slice(0, mobile ? 8 : 14)
  const labels = top.map((r) => r.sellerName)
  const values = top.map((r) => sellerMetricValue(r, key))
  const teamAvg = avg(rows, key)
  const teamMedian = sellerMedian(rows, key)
  const marks: Array<Record<string, unknown>> = []
  if (teamAvg > 0) {
    marks.push({
      xAxis: Math.round(teamAvg * 100) / 100,
      lineStyle: { type: 'dashed', color: '#64748b', width: 1 },
      label: { show: true, formatter: `ср. ${sellerMetricText(Math.round(teamAvg * 100) / 100, def.unit)}`, fontSize: 10, position: 'insideEndTop', color: '#475569' },
    })
  }
  if (teamMedian > 0) {
    marks.push({
      xAxis: Math.round(teamMedian * 100) / 100,
      lineStyle: { type: 'dotted', color: '#f0a020', width: 1.5 },
      label: { show: true, formatter: `мед. ${sellerMetricText(Math.round(teamMedian * 100) / 100, def.unit)}`, fontSize: 10, position: 'insideEndBottom', color: '#b45309' },
    })
  }
  return {
    animation: false,
    grid: { left: 4, right: mobile ? 44 : 64, top: 10, bottom: 8, containLabel: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, formatter: (p: unknown) => {
      const arr = Array.isArray(p) ? p as Array<{ dataIndex: number; value: number }> : []
      const i = arr[0]?.dataIndex ?? 0
      const row = top[i]
      return `${row?.sellerName ?? ''}<br/>${def.label}: ${sellerMetricText(Number(arr[0]?.value ?? 0), def.unit)}`
    } },
    xAxis: { type: 'value', axisLabel: { fontSize: 10, formatter: (v: number) => axisMoneyOrNumber(def.unit, v) } },
    yAxis: { type: 'category', inverse: true, data: labels, axisLabel: { interval: 0, fontSize: mobile ? 10 : 11, width: mobile ? 100 : 160, overflow: 'truncate' } },
    series: [{
      type: 'bar',
      data: values.map((v, i) => ({ value: v, itemStyle: { color: top[i]?.sellerKey === 'unknown' ? '#94a3b8' : '#2b6bff' } })),
      barCategoryGap: '26%',
      barMaxWidth: mobile ? 18 : 26,
      label: { show: true, position: 'right', fontSize: mobile ? 10 : 11, formatter: (p: { value: number }) => sellerMetricText(Number(p.value), def.unit) },
      markLine: marks.length ? { silent: true, symbol: 'none', data: marks } : undefined,
    }],
  }
}

/** Отклонение от средней по команде: дивергентные горизонтальные бары. */
export function sellerDeviationOption(rows: SellerRow[], key: keyof SellerRow, mobile = false) {
  const def = SELLER_METRICS.find((m) => m.key === key) ?? SELLER_METRICS[0]
  const teamAvg = avg(rows, key)
  const list = attributed(rows).map((r) => {
    const value = sellerMetricValue(r, key)
    const pct = teamAvg === 0 ? 0 : Math.round(((value - teamAvg) / teamAvg) * 1000) / 10
    return { r, value, pct }
  }).sort((a, b) => b.pct - a.pct)
  const top = list.slice(0, mobile ? 8 : 14)
  return {
    animation: false,
    grid: { left: 4, right: 22, top: 10, bottom: 8, containLabel: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, formatter: (p: unknown) => {
      const arr = Array.isArray(p) ? p as Array<{ dataIndex: number; value: number }> : []
      const row = top[arr[0]?.dataIndex ?? 0]
      if (!row) return ''
      return `${row.r.sellerName}<br/>${def.label}: ${sellerMetricText(row.value, def.unit)}<br/>к средней: ${row.pct > 0 ? '+' : ''}${row.pct}%`
    } },
    xAxis: { type: 'value', axisLabel: { fontSize: 10, formatter: (v: number) => `${v}%` } },
    yAxis: { type: 'category', inverse: true, data: top.map((x) => x.r.sellerName), axisLabel: { interval: 0, fontSize: mobile ? 10 : 11, width: mobile ? 100 : 160, overflow: 'truncate' } },
    series: [{
      type: 'bar',
      data: top.map((x) => ({ value: x.pct, itemStyle: { color: x.pct >= 0 ? '#2bb673' : '#e5484d', borderRadius: [3, 3, 3, 3] } })),
      barCategoryGap: '26%',
      barMaxWidth: mobile ? 18 : 26,
      label: { show: true, position: 'right', fontSize: mobile ? 10 : 11, formatter: (p: { value: number }) => `${Number(p.value) > 0 ? '+' : ''}${p.value}%` },
      markLine: { silent: true, symbol: 'none', lineStyle: { color: '#64748b' }, data: [{ xAxis: 0 }] },
    }],
  }
}

/** Доли продавцов от общего итога по одной метрике. */
export function sellerShareOption(rows: SellerRow[], key: keyof SellerRow, mobile = false) {
  const def = SELLER_METRICS.find((m) => m.key === key) ?? SELLER_METRICS[0]
  const sorted = sortedRows(rows, key).slice(0, mobile ? 8 : 14)
  const total = sorted.reduce((s, r) => s + Math.max(0, sellerMetricValue(r, key)), 0) || 1
  return {
    animation: false,
    grid: { left: 4, right: mobile ? 42 : 58, top: 10, bottom: 8, containLabel: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, formatter: (p: unknown) => {
      const arr = Array.isArray(p) ? p as Array<{ dataIndex: number; value: number }> : []
      const row = sorted[arr[0]?.dataIndex ?? 0]
      return row ? `${row.sellerName}<br/>${def.label}: ${sellerMetricText(Number(arr[0]?.value ?? 0), def.unit)}` : ''
    } },
    xAxis: { type: 'value', axisLabel: { fontSize: 10, formatter: (v: number) => `${v}%` } },
    yAxis: { type: 'category', inverse: true, data: sorted.map((r) => r.sellerName), axisLabel: { interval: 0, fontSize: 10, width: mobile ? 100 : 160, overflow: 'truncate' } },
    series: [{
      type: 'bar',
      data: sorted.map((r) => {
        const v = sellerMetricValue(r, key)
        return { value: Math.round((Math.max(0, v) / total) * 1000) / 10, raw: v, itemStyle: { color: '#2b6bff' } }
      }),
      barCategoryGap: '26%',
      barMaxWidth: mobile ? 18 : 26,
      label: { show: true, position: 'right', fontSize: mobile ? 10 : 11, formatter: (p: { dataIndex: number; value: number }) => `${p.value}% (${sellerMetricText(sorted[p.dataIndex] ? sellerMetricValue(sorted[p.dataIndex], key) : 0, def.unit)})` },
    }],
  }
}

/** Pareto: вклад продавцов в метрику + накопленный %. */
export function sellerParetoOption(rows: SellerRow[], key: keyof SellerRow, mobile = false) {
  const def = SELLER_METRICS.find((m) => m.key === key) ?? SELLER_METRICS[0]
  const sorted = sortedRows(rows, key).slice(0, mobile ? 8 : 12)
  const total = sorted.reduce((s, r) => s + Math.max(0, sellerMetricValue(r, key)), 0) || 1
  let cum = 0
  const cumPct = sorted.map((r) => {
    cum += Math.max(0, sellerMetricValue(r, key))
    return Math.round((cum / total) * 1000) / 10
  })
  return {
    animation: false,
    grid: { left: 4, right: 42, top: 12, bottom: mobile ? 40 : 24, containLabel: true },
    tooltip: { trigger: 'axis', confine: true },
    xAxis: { type: 'category', data: sorted.map((r) => r.sellerName), axisLabel: { fontSize: 10, rotate: mobile ? 30 : 0, interval: 0, width: 90, overflow: 'truncate' } },
    yAxis: [
      { type: 'value', axisLabel: { fontSize: 10, formatter: (v: number) => axisMoneyOrNumber(def.unit, v) } },
      { type: 'value', min: 0, max: 100, axisLabel: { fontSize: 10, formatter: (v: number) => `${v}%` } },
    ],
    series: [
      { name: def.label, type: 'bar', data: sorted.map((r) => sellerMetricValue(r, key)), barMaxWidth: 28, itemStyle: { color: '#2b6bff', borderRadius: [3, 3, 0, 0] } },
      { name: 'Накопленно', type: 'line', yAxisIndex: 1, data: cumPct, showSymbol: false, lineStyle: { width: 2, color: '#f0a020' }, smooth: false },
    ],
  }
}

/** Heatmap: продавцы × выбранные метрики, цвет — percentile среди продавцов, в ячейке реальное значение. */
export function sellerHeatmapOption(rows: SellerRow[], metricKeys: string[], mobile = false) {
  const defs = SELLER_METRICS.filter((m) => metricKeys.includes(String(m.key)))
  const sellers = attributed(rows)
  if (!defs.length || !sellers.length) return null
  const data: Array<[number, number, number, string]> = []
  defs.forEach((def, mi) => {
    const values = sellers.map((r) => sellerMetricValue(r, def.key)).map(Math.abs)
    const sorted = [...values].sort((a, b) => a - b)
    const maxRank = Math.max(1, sorted.length - 1)
    sellers.forEach((r, si) => {
      const raw = sellerMetricValue(r, def.key)
      const abs = Math.abs(raw)
      const first = sorted.indexOf(abs)
      const last = sorted.lastIndexOf(abs)
      const rank = first < 0 ? 0 : (first + last) / 2
      const pct = Math.round((rank / maxRank) * 100)
      data.push([mi, si, pct, sellerMetricText(raw, def.unit)])
    })
  })
  return {
    animation: false,
    grid: { left: 4, right: 12, top: 8, bottom: 6, containLabel: true },
    tooltip: { position: 'top', confine: true, formatter: (p: { value: [number, number, number, string] }) => `${sellers[p.value[1]]?.sellerName ?? ''}<br/>${defs[p.value[0]]?.label ?? ''}: ${p.value[3]}<br/>перцентиль: ${p.value[2]}%` },
    xAxis: { type: 'category', data: defs.map((m) => m.label), axisLabel: { fontSize: mobile ? 9 : 11, rotate: mobile ? 25 : 0, width: 110, overflow: 'truncate' } },
    yAxis: { type: 'category', inverse: true, data: sellers.map((r) => r.sellerName), axisLabel: { fontSize: mobile ? 10 : 11, width: 120, overflow: 'truncate' } },
    visualMap: { min: 0, max: 100, calculable: false, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 90, itemWidth: 8, textStyle: { fontSize: 10 }, inRange: { color: ['#eef2f7', '#bfdbfe', '#2b6bff'] } },
    series: [{ type: 'heatmap', data, label: { show: !mobile || defs.length <= 2, fontSize: 9, formatter: (p: { value: [number, number, number, string] }) => p.value[3] }, itemStyle: { borderWidth: 1, borderColor: '#fff' } }],
  }
}

/** Scatter/bubble: две метрики, размер — выручка, линии средних. */
export function sellerScatterOption(rows: SellerRow[], xKey: keyof SellerRow, yKey: keyof SellerRow, mobile = false) {
  const xDef = SELLER_METRICS.find((m) => m.key === xKey) ?? SELLER_METRICS[0]
  const yDef = SELLER_METRICS.find((m) => m.key === yKey) ?? SELLER_METRICS[1]
  const list = attributed(rows)
  const xAvg = avg(rows, xKey)
  const yAvg = avg(rows, yKey)
  return {
    animation: false,
    grid: { left: 8, right: 18, top: 18, bottom: 28, containLabel: true },
    tooltip: { trigger: 'item', confine: true, formatter: (p: { data: [number, number, number, string] }) => `${p.data[3]}<br/>${xDef.label}: ${sellerMetricText(p.data[0], xDef.unit)}<br/>${yDef.label}: ${sellerMetricText(p.data[1], yDef.unit)}` },
    xAxis: { type: 'value', name: xDef.label, nameLocation: 'middle', nameGap: 22, axisLabel: { fontSize: 10, formatter: (v: number) => axisMoneyOrNumber(xDef.unit, v) } },
    yAxis: { type: 'value', name: yDef.label, axisLabel: { fontSize: 10, formatter: (v: number) => axisMoneyOrNumber(yDef.unit, v) } },
    series: [{
      type: 'scatter',
      data: list.map((r, i) => [sellerMetricValue(r, xKey), sellerMetricValue(r, yKey), sellerMetricValue(r, 'sellRevenueRub'), r.sellerName]),
      symbolSize: (d: number[]) => Math.max(14, Math.min(34, 10 + Math.sqrt(Math.abs(d[2] || 0)) / 4)),
      itemStyle: { color: (p: { dataIndex: number }) => SELLER_COLORS[p.dataIndex % SELLER_COLORS.length] },
      label: { show: !mobile, position: 'top', fontSize: 10, formatter: (p: { data: [number, number, number, string] }) => p.data[3] },
      markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#94a3b8' }, data: [{ xAxis: xAvg }, { yAxis: yAvg }] },
      markArea: { silent: true, itemStyle: { color: 'rgba(43,107,255,.05)' }, data: [[{ xAxis: xAvg, yAxis: yAvg }, { xAxis: 'max', yAxis: 'max' }]] },
    }],
  }
}

/** Radar: профиль одного продавца против средней по команде (нормировано 0..100). */
export function sellerRadarOption(rows: SellerRow[], focusKey: string, metricKeys: string[]) {
  const defs = SELLER_METRICS.filter((m) => metricKeys.includes(String(m.key)))
  const list = attributed(rows)
  const focus = list.find((r) => r.sellerKey === focusKey) ?? list[0]
  if (!defs.length || !focus) return null
  const maxByMetric = defs.map((m) => Math.max(1, ...list.map((r) => Math.abs(sellerMetricValue(r, m.key)))))
  const avgRow = { sellerKey: '__avg', sellerName: 'Среднее' } as SellerRow
  defs.forEach((m) => { (avgRow as unknown as Record<string, number>)[String(m.key)] = avg(rows, m.key) })
  const norm = (row: SellerRow) => defs.map((m, i) => Math.round((Math.abs(sellerMetricValue(row, m.key)) / maxByMetric[i]) * 100))
  const focusValues = norm(focus)
  const avgValues = norm(avgRow)
  return {
    animation: false,
    color: ['#2b6bff', '#94a3b8'],
    tooltip: { trigger: 'item', confine: true, formatter: (p: { name?: string; value?: number[] }) => `${p.name ?? ''}<br/>${defs.map((m, i) => `${m.label}: ${p.value?.[i] ?? 0}%`).join('<br/>')}` },
    radar: { indicator: defs.map((m) => ({ name: m.label, max: 100 })), radius: '65%', center: ['50%', '54%'], axisName: { fontSize: 10 } },
    series: [{
      type: 'radar',
      data: [
        { name: focus.sellerName, value: focusValues, areaStyle: { opacity: 0.18 }, lineStyle: { width: 2 } },
        { name: 'Среднее по команде', value: avgValues, lineStyle: { width: 1.5, type: 'dashed' }, areaStyle: { opacity: 0.05 } },
      ],
    }],
  }
}

/** Комбинация: выбранные метрики могут быть на двух осях только если пользователь выбрал bar+line. */
export function sellerBarLineOption(rows: SellerRow[], barKey: keyof SellerRow, lineKey: keyof SellerRow, mobile = false) {
  const barDef = SELLER_METRICS.find((m) => m.key === barKey) ?? SELLER_METRICS[0]
  const lineDef = SELLER_METRICS.find((m) => m.key === lineKey) ?? SELLER_METRICS[1]
  const list = sortedRows(rows, barKey).slice(0, mobile ? 8 : 12)
  return {
    animation: false,
    grid: { left: 4, right: mobile ? 36 : 54, top: 28, bottom: mobile ? 40 : 24, containLabel: true },
    legend: { top: 0, textStyle: { fontSize: 11 } },
    tooltip: { trigger: 'axis', confine: true, formatter: (p: unknown) => {
      const arr = Array.isArray(p) ? p as Array<{ seriesName?: string; value?: number; dataIndex: number; marker?: string }> : []
      const row = list[arr[0]?.dataIndex ?? 0]
      if (!row) return ''
      return `${row.sellerName}<br/>${arr.map((x) => `${x.marker ?? ''}${x.seriesName}: ${sellerMetricText(Number(x.value ?? 0), x.seriesName === lineDef.label ? lineDef.unit : barDef.unit)}`).join('<br/>')}`
    } },
    xAxis: { type: 'category', data: list.map((r) => r.sellerName), axisLabel: { fontSize: 10, interval: 0, rotate: mobile ? 30 : 0, width: 90, overflow: 'truncate' } },
    yAxis: [
      { type: 'value', name: barDef.label, nameTextStyle: { fontSize: 10 }, axisLabel: { fontSize: 10, formatter: (v: number) => axisMoneyOrNumber(barDef.unit, v) } },
      { type: 'value', name: lineDef.label, nameTextStyle: { fontSize: 10 }, axisLabel: { fontSize: 10, formatter: (v: number) => axisMoneyOrNumber(lineDef.unit, v) } },
    ],
    series: [
      { name: barDef.label, type: 'bar', data: list.map((r) => sellerMetricValue(r, barKey)), barMaxWidth: 24, itemStyle: { color: '#2b6bff', borderRadius: [3, 3, 0, 0] } },
      { name: lineDef.label, type: 'line', yAxisIndex: 1, data: list.map((r) => sellerMetricValue(r, lineKey)), smooth: false, symbolSize: 6, lineStyle: { width: 2, color: '#f0a020' }, itemStyle: { color: '#f0a020' } },
    ],
  }
}

export function sellerSharePercent(rows: SellerRow[], key: keyof SellerRow): number {
  const list = attributed(rows)
  const total = list.reduce((s, r) => s + Math.max(0, sellerMetricValue(r, key)), 0)
  return total || 1
}

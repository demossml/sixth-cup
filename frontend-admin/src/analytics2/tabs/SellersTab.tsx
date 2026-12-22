import { useMemo, useState } from 'react'
import { useReport } from '../useReport'
import { Button, Card, DataTable, ErrorBox, Select, Skeleton } from '../../ui/kit'
import { download } from '../../api/client'
import { downloadCsv } from '../../lib/csv'
import { fmtKop, fmtNum } from '../../lib/format'
import { ChartFrame } from '../ChartFrame'
import { EChart } from '../EChart'
import { useBreakpoint } from '../useBreakpoint'
import {
  SELLER_METRICS,
  sellerBarLineOption,
  sellerDeviationOption,
  sellerHeatmapOption,
  sellerMetricText,
  sellerMetricValue,
  sellerParetoOption,
  sellerRadarOption,
  sellerRankOption,
  sellerScatterOption,
  sellerShareOption,
  type SellerRow,
} from '../sellerCharts'

const B = '/analytics/v2'

type Resp = {
  ok: boolean
  storeUuid: string
  storeName: string
  from: string
  to: string
  sellers: SellerRow[]
  totals: SellerRow
  unattributed: SellerRow | null
  newCardsAttributedCount: number
  newCardsUnattributedCount: number
  newCardsAttributionCoveragePct: number
}

type ChartKind = 'absolutePerShift' | 'rank' | 'deviation' | 'smallMultiples' | 'heatmap' | 'share' | 'pareto' | 'scatter' | 'radar' | 'barLine' | 'tableBars'

const PER_SHIFT_KEY: Partial<Record<string, keyof SellerRow>> = {
  salesCount: 'salesCountPerShift', itemsQty: 'itemsQtyPerShift', positionsCount: 'positionsPerShift',
  dessertQty: 'dessertQtyPerShift', newCardsAttributedCount: 'newCardsPerShift', sellRevenueRub: 'sellRevenuePerShiftRub',
}

const CHART_OPTIONS: Array<{ id: ChartKind; label: string; hint: string; metrics: 'one' | 'two' | 'many' | 'radar' }> = [
  { id: 'absolutePerShift', label: 'Абсолют + на смену', hint: 'Два столбца: абсолютный итог и среднее на смену', metrics: 'one' },
  { id: 'rank', label: 'Горизонтальный рейтинг', hint: 'Рейтинг продавцов по одной метрике', metrics: 'one' },
  { id: 'deviation', label: 'Отклонение от средней', hint: 'Кто выше/ниже средней по команде', metrics: 'one' },
  { id: 'smallMultiples', label: 'Малые кратные', hint: 'Несколько мини-рейтингов рядом', metrics: 'many' },
  { id: 'heatmap', label: 'Heatmap продавец × метрика', hint: 'Все метрики на одном экране', metrics: 'many' },
  { id: 'share', label: 'Доля от общего итога', hint: 'Вклад продавца в общий результат', metrics: 'one' },
  { id: 'pareto', label: 'Pareto (вклад + накопленно)', hint: 'Кто даёт основную часть результата', metrics: 'one' },
  { id: 'scatter', label: 'Scatter / bubble', hint: 'Две метрики одновременно, размер — выручка', metrics: 'two' },
  { id: 'radar', label: 'Профиль продавца (Radar)', hint: 'Один продавец против средней по команде', metrics: 'radar' },
  { id: 'barLine', label: 'Столбцы + линия', hint: 'Объём и качество на двух осях', metrics: 'two' },
  { id: 'tableBars', label: 'Таблица с inline-барами', hint: 'Все метрики таблицей, полосы внутри ячеек', metrics: 'many' },
]

const DEFAULT_METRICS = ['itemsQty', 'dessertQty', 'newCardsAttributedCount', 'sellRevenueRub']

const defOf = (key: string) => SELLER_METRICS.find((m) => String(m.key) === key) ?? SELLER_METRICS[0]

function MetricSelect({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
      <span style={{ color: 'var(--c-fg-muted)' }}>{label}</span>
      <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} style={{ width: 190 }}>
        {SELLER_METRICS.map((m) => <option key={String(m.key)} value={String(m.key)}>{m.label}</option>)}
      </Select>
    </label>
  )
}

function TableBars({ rows, metricKeys, mobile }: { rows: SellerRow[]; metricKeys: string[]; mobile: boolean }) {
  const defs = SELLER_METRICS.filter((m) => metricKeys.includes(String(m.key)))
  const attributed = rows.filter((r) => r.sellerKey !== 'unknown')
  const maxByMetric = defs.map((d) => Math.max(1, ...attributed.map((r) => Math.abs(sellerMetricValue(r, d.key)))))
  const sorted = [...attributed].sort((a, b) => sellerMetricValue(b, defs[0]?.key ?? 'itemsQty') - sellerMetricValue(a, defs[0]?.key ?? 'itemsQty'))
  const unknown = rows.find((r) => r.sellerKey === 'unknown')
  const all = unknown ? [...sorted, unknown] : sorted
  return (
    <div style={{ overflow: 'auto', padding: 10 }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: mobile ? 11 : 12 }}>
        <thead>
          <tr>
            <th style={{ textAlign: 'left', padding: '6px 8px', color: 'var(--c-fg-muted)' }}>Продавец</th>
            {defs.map((d) => <th key={String(d.key)} style={{ textAlign: 'right', padding: '6px 8px', color: 'var(--c-fg-muted)' }}>{d.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {all.map((r) => (
            <tr key={r.sellerKey} style={{ borderTop: '1px solid var(--c-border)' }}>
              <td style={{ padding: '7px 8px', fontWeight: 600 }}>{r.sellerName}</td>
              {defs.map((d, i) => {
                const v = sellerMetricValue(r, d.key)
                const width = Math.max(0, Math.min(100, (Math.abs(v) / maxByMetric[i]) * 100))
                return (
                  <td key={String(d.key)} style={{ padding: '7px 8px', textAlign: 'right' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3 }}>
                      <span>{sellerMetricText(v, d.unit)}</span>
                      <div style={{ width: mobile ? 64 : 110, height: 5, background: 'var(--c-border)', borderRadius: 4, overflow: 'hidden' }}>
                        <div style={{ width: `${width}%`, height: '100%', background: r.sellerKey === 'unknown' ? '#94a3b8' : '#2b6bff' }} />
                      </div>
                    </div>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function SellersTab({ q }: { q: string }) {
  const stores = useMemo(() => (new URLSearchParams(q).get('stores') ?? '').split(',').filter(Boolean), [q])
  const one = stores.length === 1
  const params = new URLSearchParams(q)
  if (one) params.set('storeUuid', stores[0])
  const path = one ? `${B}/sellers?${params.toString()}` : null
  const { data, error, loading, reload } = useReport<Resp>(path)
  const bp = useBreakpoint()
  const mobile = bp === 'mobile'

  const [chartKind, setChartKind] = useState<ChartKind>('absolutePerShift')
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>(DEFAULT_METRICS)
  const [singleMetric, setSingleMetric] = useState<string>('dessertQty')
  const [secondMetric, setSecondMetric] = useState<string>('avgCheckRub')
  const [focusSeller, setFocusSeller] = useState<string>('')

  if (!one) return <Card><div style={{ fontSize: 14 }}>Для отчёта по продавцам выберите одну точку в фильтре выше.</div></Card>
  if (error) return <ErrorBox message={error} onRetry={reload} />
  if (!data && loading) return <Card><Skeleton style={{ height: 160 }} /></Card>
  if (!data) return <Card>Нет данных</Card>

  const rows = [...data.sellers, ...(data.unattributed ? [data.unattributed] : [])]
  const exportBase = `${B}/sellers/export?${params.toString()}`
  const t = data.totals
  const chartDef = CHART_OPTIONS.find((x) => x.id === chartKind) ?? CHART_OPTIONS[0]
  const attributedRows = rows.filter((r) => r.sellerKey !== 'unknown')
  const effectiveFocus = focusSeller && rows.some((r) => r.sellerKey === focusSeller) ? focusSeller : (attributedRows[0]?.sellerKey ?? rows[0]?.sellerKey ?? '')
  const chartMetricKeys = chartDef.metrics === 'one' || chartDef.metrics === 'two'
    ? [singleMetric, ...(chartDef.metrics === 'two' ? [secondMetric] : [])]
    : selectedMetrics
  const selectedDefs = SELLER_METRICS.filter((m) => chartMetricKeys.includes(String(m.key)))
  const allSelected = selectedMetrics.length === SELLER_METRICS.length
  const toggleMetric = (key: string) => setSelectedMetrics((prev) => prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key])

  const rowCount = rows.length
  const rowHeight = mobile ? 38 : 34
  const miniHeight = Math.max(132, 50 + Math.max(1, rowCount) * 30)
  const panelHeight = Math.max(170, 58 + Math.max(1, rowCount) * rowHeight)
  const chartHeight = chartKind === 'absolutePerShift'
    ? mobile ? panelHeight * 2 + 28 : panelHeight + 28
    : chartKind === 'smallMultiples'
    ? Math.max(180, Math.ceil(Math.max(1, selectedDefs.length) / (mobile ? 1 : 2)) * (miniHeight + 28))
    : chartKind === 'heatmap'
      ? Math.max(170, 82 + Math.max(1, rowCount) * rowHeight)
      : chartKind === 'rank' || chartKind === 'deviation' || chartKind === 'share'
        ? Math.max(170, 58 + Math.max(1, rowCount) * rowHeight)
        : chartKind === 'pareto' || chartKind === 'barLine'
          ? Math.max(250, Math.min(420, 120 + Math.max(1, rowCount) * 22))
          : 360
  const chartExportName = `sellers-${chartKind}-${data.from}-${data.to}`

  const renderChart = (height: number) => {
    if (chartKind === 'absolutePerShift') {
      const perKey = PER_SHIFT_KEY[singleMetric]
      if (!perKey) return <div style={{ padding: 20, fontSize: 13, color: 'var(--c-fg-muted)' }}>Для этой метрики нет пересчёта на смену. Выберите количество, выручку или новые карты.</div>
      const absDef = defOf(singleMetric)
      const perDef = defOf(String(perKey))
      return (
        <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 8, height: '100%', overflow: 'auto' }}>
          <div style={{ border: '1px solid var(--c-border)', borderRadius: 10, padding: 8, minHeight: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Абсолютно: {absDef.label}</div>
            <EChart option={sellerRankOption(rows, singleMetric as keyof SellerRow, mobile, perKey)} height={panelHeight} ariaLabel={`Абсолютно: ${absDef.label}`} exportable exportName={`${chartExportName}-absolute`} />
          </div>
          <div style={{ border: '1px solid var(--c-border)', borderRadius: 10, padding: 8, minHeight: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>На смену: {perDef.label}</div>
            <EChart option={sellerRankOption(rows, perKey, mobile)} height={panelHeight} ariaLabel={`На смену: ${perDef.label}`} exportable exportName={`${chartExportName}-per-shift`} />
          </div>
        </div>
      )
    }
    if (chartKind === 'rank') return <EChart option={sellerRankOption(rows, singleMetric as keyof SellerRow, mobile)} height={height} ariaLabel="Рейтинг продавцов" exportable exportName={chartExportName} />
    if (chartKind === 'deviation') return <EChart option={sellerDeviationOption(rows, singleMetric as keyof SellerRow, mobile)} height={height} ariaLabel="Отклонение от средней" exportable exportName={chartExportName} />
    if (chartKind === 'share') return <EChart option={sellerShareOption(rows, singleMetric as keyof SellerRow, mobile)} height={height} ariaLabel="Доля от общего итога" exportable exportName={chartExportName} />
    if (chartKind === 'pareto') return <EChart option={sellerParetoOption(rows, singleMetric as keyof SellerRow, mobile)} height={height} ariaLabel="Pareto по продавцам" exportable exportName={chartExportName} />
    if (chartKind === 'scatter') return <EChart option={sellerScatterOption(rows, singleMetric as keyof SellerRow, secondMetric as keyof SellerRow, mobile)} height={height} ariaLabel="Scatter продавцов по двум метрикам" exportable exportName={chartExportName} />
    if (chartKind === 'barLine') return <EChart option={sellerBarLineOption(rows, singleMetric as keyof SellerRow, secondMetric as keyof SellerRow, mobile)} height={height} ariaLabel="Столбцы и линия по продавцам" exportable exportName={chartExportName} />
    if (chartKind === 'radar') {
      const opt = sellerRadarOption(rows, effectiveFocus, selectedDefs.map((m) => String(m.key)))
      return opt ? <EChart option={opt} height={height} ariaLabel="Профиль продавца" exportable exportName={chartExportName} /> : <div style={{ padding: 20, fontSize: 13, color: 'var(--c-fg-muted)' }}>Выберите от 3 метрик и продавца для radar.</div>
    }
    if (chartKind === 'heatmap') {
      const opt = sellerHeatmapOption(rows, selectedDefs.map((m) => String(m.key)), mobile)
      return opt ? <EChart option={opt} height={height} ariaLabel="Heatmap продавцов по метрикам" exportable exportName={chartExportName} /> : <div style={{ padding: 20, fontSize: 13, color: 'var(--c-fg-muted)' }}>Выберите хотя бы одну метрику.</div>
    }
    if (chartKind === 'smallMultiples') {
      if (!selectedDefs.length) return <div style={{ padding: 20, fontSize: 13, color: 'var(--c-fg-muted)' }}>Выберите хотя бы одну метрику.</div>
      return (
        <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 8, height: '100%', overflow: 'auto' }}>
          {selectedDefs.map((m) => (
            <div key={String(m.key)} style={{ border: '1px solid var(--c-border)', borderRadius: 10, padding: 8, minHeight: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>{m.label}</div>
              <EChart option={sellerRankOption(rows, m.key, mobile)} height={miniHeight} ariaLabel={`Рейтинг по метрике ${m.label}`} exportable exportName={`${chartExportName}-${String(m.key)}`} />
            </div>
          ))}
        </div>
      )
    }
    if (chartKind === 'tableBars') return <TableBars rows={rows} metricKeys={selectedDefs.map((m) => String(m.key))} mobile={mobile} />
    return null
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Card>
        <div className="card-head">
          <div>
            <div className="card-title">Продавцы · {data.storeName}</div>
            <div className="card-sub">{data.from} — {data.to} · {data.sellers.length} продавцов</div>
          </div>
          <div className="right" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Button size="sm" variant="secondary" onClick={() => void download(`${exportBase}&format=csv`, `sellers-${data.from}-${data.to}.csv`)}>CSV</Button>
            <Button size="sm" variant="secondary" onClick={() => void download(`${exportBase}&format=pdf`, `sellers-${data.from}-${data.to}.pdf`)}>PDF</Button>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, marginTop: 10 }}>
          <Kpi label="Чеков" value={fmtNum(t.salesCount)} />
          <Kpi label="Позиций" value={fmtNum(t.itemsQty)} />
          <Kpi label="Поз/чек" value={String(t.itemsPerCheck)} />
          <Kpi label="Десерты, шт" value={fmtNum(t.dessertQty)} />
          <Kpi label="Десерты, % чеков" value={`${t.dessertAttachPct}%`} />
          <Kpi label="Новые карты" value={`${t.newCardsAttributedCount}`} />
          <Kpi label="Без продавца" value={`${t.newCardsUnattributedCount}`} />
          <Kpi label="Выручка" value={`${fmtKop(t.sellRevenueKop)} ₽`} />
        </div>
        {data.newCardsUnattributedCount > 0 && (
          <div style={{ marginTop: 8, fontSize: 12, color: 'var(--c-fg-muted)' }}>
            Часть новых карт создана без продавца (PWA/старые регистрации): {data.newCardsUnattributedCount} из {t.newCardsCount}. Покрытие атрибуции карт: {data.newCardsAttributionCoveragePct}%.
          </div>
        )}
      </Card>

      <Card>
        <div className="card-head">
          <div>
            <div className="card-title">График по метрикам</div>
            <div className="card-sub">{chartDef.hint}</div>
          </div>
          <div className="right" style={{ minWidth: 260 }}>
            <Select aria-label="Тип графика" value={chartKind} onChange={(e) => setChartKind(e.target.value as ChartKind)} style={{ width: '100%' }}>
              {CHART_OPTIONS.map((opt) => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
            </Select>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginTop: 10 }}>
          {chartDef.metrics === 'one' && <MetricSelect label="Метрика" value={singleMetric} onChange={setSingleMetric} />}
          {chartDef.metrics === 'two' && (
            <>
              <MetricSelect label="Метрика 1" value={singleMetric} onChange={setSingleMetric} />
              <MetricSelect label="Метрика 2" value={secondMetric} onChange={setSecondMetric} />
            </>
          )}
          {chartDef.metrics === 'radar' && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <span style={{ color: 'var(--c-fg-muted)' }}>Продавец</span>
              <Select aria-label="Продавец" value={effectiveFocus} onChange={(e) => setFocusSeller(e.target.value)} style={{ width: 190 }}>
                {attributedRows.map((r) => <option key={r.sellerKey} value={r.sellerKey}>{r.sellerName}</option>)}
              </Select>
            </label>
          )}
          {(chartDef.metrics === 'many' || chartDef.metrics === 'radar') && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, alignItems: 'center' }}>
              {SELLER_METRICS.map((m) => {
                const key = String(m.key)
                const checked = selectedMetrics.includes(key)
                return (
                  <label key={key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer', border: '1px solid var(--c-border)', borderRadius: 999, padding: '4px 8px', opacity: checked ? 1 : 0.65 }}>
                    <input type="checkbox" checked={checked} onChange={() => toggleMetric(key)} />
                    {m.label}
                  </label>
                )
              })}
              <Button size="sm" variant="secondary" onClick={() => setSelectedMetrics(allSelected ? [] : SELLER_METRICS.map((m) => String(m.key)))}>
                {allSelected ? 'Снять все' : 'Все метрики'}
              </Button>
            </div>
          )}
        </div>
      </Card>

      <ChartFrame
        title={chartDef.label}
        subtitle={selectedDefs.length ? `${selectedDefs.map((m) => m.label).join(' · ')}` : 'Метрики не выбраны'}
        ariaLabel={`График продавцов: ${chartDef.label}`}
        size="lg"
        height={chartHeight}
        mobileHeight={chartKind === 'smallMultiples' ? Math.max(360, Math.min(900, selectedDefs.length * 205)) : chartHeight}
        table={(
          <DataTable
            rows={rows}
            rowKey={(r) => r.sellerKey}
            columns={[
              { key: 'name', header: 'Продавец', primary: true, render: (r) => r.sellerName },
              ...selectedDefs.map((m) => ({ key: String(m.key), header: m.label, align: 'right' as const, render: (r: SellerRow) => sellerMetricText(sellerMetricValue(r, m.key), m.unit) })),
            ]}
          />
        )}
        csv={selectedDefs.length ? {
          filename: `sellers-${chartKind}-${data.from}-${data.to}.csv`,
          headers: ['Продавец', ...selectedDefs.map((m) => m.label)],
          rows: rows.map((r) => [r.sellerName, ...selectedDefs.map((m) => sellerMetricValue(r, m.key))]),
        } : undefined}
      >
        {({ height }) => renderChart(height)}
      </ChartFrame>

      <Card>
        <div className="card-head">
          <div>
            <div className="card-title">Таблица продавцов</div>
            <div className="card-sub">Без продавца — отдельной строкой внизу, не входит в средние по команде</div>
          </div>
          <Button size="sm" variant="secondary" onClick={() => downloadCsv(`sellers-table-${data.from}-${data.to}.csv`, ['Продавец', 'Чеков', 'Позиций', 'Поз/чек', 'Десерты', 'Десерты %', 'Новые карты', 'Выручка', 'Средний чек', 'Возвраты %'], rows.map((r) => [r.sellerName, r.salesCount, r.itemsQty, r.itemsPerCheck, r.dessertQty, r.dessertAttachPct, r.newCardsAttributedCount, r.sellRevenueRub, r.avgCheckRub, r.refundRatePct]))}>CSV таблицы</Button>
        </div>
        <DataTable
          rows={rows}
          rowKey={(r) => r.sellerKey}
          columns={[
            { key: 'name', header: 'Продавец', primary: true, render: (r) => `${r.rank ?? '—'} · ${r.sellerName}` },
            { key: 'sales', header: 'Чеков', align: 'right', render: (r) => fmtNum(r.salesCount) },
            { key: 'items', header: 'Позиций', align: 'right', render: (r) => fmtNum(r.itemsQty) },
            { key: 'upt', header: 'Поз/чек', align: 'right', render: (r) => fmtNum(r.itemsPerCheck) },
            { key: 'dessert', header: 'Десерты', align: 'right', render: (r) => `${fmtNum(r.dessertQty)} / ${r.dessertAttachPct}%` },
            { key: 'cards', header: 'Карты', align: 'right', render: (r) => `${r.cardSalesCount} / ${r.cardSalesSharePct}%` },
            { key: 'newCards', header: 'Новые карты', align: 'right', render: (r) => `${r.newCardsAttributedCount}${r.newCardsUnattributedCount ? ` (+${r.newCardsUnattributedCount} без)` : ''}` },
            { key: 'revenue', header: 'Выручка', align: 'right', render: (r) => `${fmtNum(r.sellRevenueRub)} ₽` },
            { key: 'avg', header: 'Средний чек', align: 'right', render: (r) => `${fmtNum(r.avgCheckRub)} ₽` },
            { key: 'refund', header: 'Возвраты', align: 'right', render: (r) => `${r.refundRatePct}%` },
          ]}
        />
      </Card>
    </div>
  )
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ border: '1px solid var(--c-border)', borderRadius: 10, padding: 10 }}>
      <div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{value}</div>
    </div>
  )
}

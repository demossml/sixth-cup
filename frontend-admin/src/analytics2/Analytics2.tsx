import { useEffect, useMemo, useState } from 'react'
import { Banner, Button, Card, DataTable, ErrorBox, Input, KpiTile, PageHeader, Select, Spinner, Tabs, useToast } from '../ui/kit'
import { downloadCsv, csvName } from '../lib/csv'
import { fmtKop, fmtNum, fmtDateTime, fmtPct } from '../lib/format'
import { api } from '../api/client'
import { EChart } from './EChart'
import { FilterBar } from './FilterBar'
import { KpiCard } from './KpiCard'
import { ChartFrame } from './ChartFrame'
import { useBreakpoint } from './useBreakpoint'
import CashTab from './tabs/CashTab'
import SellersTab from './tabs/SellersTab'
import PeaksTab from './tabs/PeaksTab'
import { ProductHourlySheet } from './components/ProductHourlySheet'
import { BottomSheet } from '../ui/BottomSheet'
import { ReceiptsPanel } from './ReceiptsPanel'
import { axisLabel, hBarOption, heatmapOption, hourlyOption, menuMatrixOption, paretoOption, productCompareOption, revenueOption, staffingOption, withGoalLine } from './charts'
import { useReport } from './useReport'
import { useSyncStores } from '../api/useStores'
import { DEFAULT_FILTERS, filtersFromSearch, filtersToQuery } from './types'
import type {
  AlertsResp, CustomersResp, Filters, Goals, HeatResp, HourlyResp, MarginResp, MenuMatrixResp, Meta, ProductsResp, QualityResp,
  SeriesResp, StoresResp, SummaryResp, CashSummaryResp, CashShiftRow, CashOpRow, CashAlertsResp, StaffingResp, RankingResp,
} from './types'

type Tab = 'overview' | 'peaks' | 'menu' | 'guests' | 'stores' | 'cash' | 'stock' | 'quality' | 'sellers'
const B = '/analytics/v2'
const TAB_ALIAS: Record<string, Tab> = { pulse: 'overview', overview: 'overview', peaks: 'peaks', peak: 'peaks', menu: 'menu', margin: 'menu', customers: 'guests', guests: 'guests', stores: 'stores', cash: 'cash', stock: 'stock', quality: 'quality', sellers: 'sellers' }

function hashQuery(): string {
  const hash = window.location.hash
  return hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : ''
}
function initialFilters(): Filters {
  const q = hashQuery()
  return q ? filtersFromSearch(q) : DEFAULT_FILTERS
}
function initialTab(): Tab {
  const raw = new URLSearchParams(hashQuery()).get('tab') ?? 'overview'
  return TAB_ALIAS[raw] ?? 'overview'
}

export default function Analytics2() {
  const [f, setF] = useState<Filters>(initialFilters)
  const [tab, setTab] = useState<Tab>(initialTab)
  const q = filtersToQuery(f)

  // Фильтры и вкладка живут в адресе: ссылкой можно поделиться, F5 не сбрасывает состояние.
  useEffect(() => {
    const next = `#/analytics?${q}&tab=${tab}`
    if (window.location.hash !== next) window.history.replaceState(null, '', next)
  }, [q, tab])

  const storesReport = useReport<StoresResp>(`${B}/stores?${filtersToQuery({ ...f, stores: [], compare: 'none' })}`)
  const sync = useSyncStores()
  const storeList = useMemo(() => sync.stores.map((s) => ({ uuid: s.uuid, name: s.name ?? s.uuid })), [sync.stores])
  const readHour = () => {
    const n = Number(new URLSearchParams(hashQuery()).get('hour'))
    return Number.isInteger(n) && n >= 0 && n <= 23 ? n : null
  }
  const [initialHour, setInitialHour] = useState<number | null>(() => readHour())
  useEffect(() => {
    const onHash = () => setInitialHour(readHour())
    window.addEventListener('hashchange', onHash)
    window.addEventListener('popstate', onHash)
    return () => { window.removeEventListener('hashchange', onHash); window.removeEventListener('popstate', onHash) }
  }, [])

  return (
    <div>
      <PageHeader title="Аналитика" subtitle="Данные из каждого чека кассы, время по часам точки · глубокая аналитика" />
      <FilterBar value={f} onChange={setF} stores={storeList} tab={tab} />
      <div style={{ height: 12 }} />
      <div className="an2-tabs">
        <Tabs<Tab>
          value={tab}
          onChange={setTab}
          items={[
            { key: 'overview', label: 'Обзор' },
            { key: 'peaks', label: 'Пики продаж' },
            { key: 'menu', label: 'Меню и маржа' },
            { key: 'guests', label: 'Гости' },
            { key: 'stores', label: 'Точки и смены' },
            { key: 'cash', label: 'Касса и дисциплина' },
            { key: 'stock', label: 'Склад и себестоимость' },
            { key: 'quality', label: 'Качество данных' },
            { key: 'sellers', label: 'Продавцы' },
          ]}
        />
      </div>
      <div style={{ height: 12 }} />
      {tab === 'overview' && <Pulse q={q} initialHour={initialHour} onGo={(next) => setTab(next)} />}
      {tab === 'peaks' && <PeaksTab q={q} />}
      {tab === 'menu' && <><MenuTab q={q} /><div style={{ height: 12 }} /><MarginTab q={q} /></>}
      {tab === 'guests' && <CustomersTab q={q} />}
      {tab === 'stores' && <StoresTab data={storesReport.data} error={storesReport.error} q={q} />}
      {tab === 'cash' && <CashTab q={q} />}
      {tab === 'stock' && <StockTab q={q} />}
      {tab === 'quality' && <QualityTab q={q} />}
      {tab === 'sellers' && <SellersTab q={q} />}
    </div>
  )
}

/* ───────── Пульс ───────── */

function Pulse({ q, initialHour, onGo }: { q: string; initialHour?: number | null; onGo: (t: Tab) => void }) {
  const s = useReport<SummaryResp>(`${B}/summary?${q}`)
  const t = useReport<SeriesResp>(`${B}/timeseries?${q}`)
  const h = useReport<HeatResp>(`${B}/heatmap?${q.replace(/&?compare=[^&]*/, '')}`)
  const a = useReport<AlertsResp>(`${B}/alerts?${q}`)
  const g = useReport<Goals>(`${B}/goals`)
  const [goalInput, setGoalInput] = useState('')
  const [goalBusy, setGoalBusy] = useState(false)
  const { push } = useToast()
  const bp = useBreakpoint()
  const mobile = bp === 'mobile'

  const goalDay = g.data?.dayRevenueKop ?? null
  useEffect(() => {
    setGoalInput(goalDay ? String(Math.round(goalDay / 100)) : '')
  }, [goalDay])

  const opt = useMemo(() => {
    if (!t.data) return null
    const base = revenueOption(t.data, mobile)
    return goalDay ? withGoalLine(base, Math.round(goalDay) / 100, t.data!.points) : base
  }, [t.data, goalDay, mobile])

  const hopt = useMemo(() => (h.data ? heatmapOption(h.data, 'revenue', mobile) : null), [h.data, mobile])

  const saveGoal = async () => {
    const rub = Number(goalInput.replace(',', '.'))
    if (!Number.isFinite(rub) || rub < 0) return
    setGoalBusy(true)
    try {
      const d = await api<Goals>(`${B}/goals`, { method: 'PUT', body: { dayRevenueKop: Math.round(rub * 100) } })
      push(d.dayRevenueKop ? 'Цель сохранена' : 'Цель снята')
      g.reload()
    } catch (e) {
      push(e instanceof Error ? e.message : 'Не удалось сохранить цель', 'bad')
    } finally {
      setGoalBusy(false)
    }
  }

  if (s.error) return <ErrorBox message={s.error} onRetry={s.reload} />
  if (!s.data) return <Spinner />
  const m = s.data.meta
  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      {a.data?.rows.map((x) => (
        <Banner key={x.code} tone={x.level === 'bad' ? 'bad' : x.level === 'warn' ? 'warn' : 'neutral'}>
          <b>{x.title}.</b> {x.detail}{' '}
          {x.tab && x.tab !== 'pulse' && (
            <Button variant="ghost" size="sm" onClick={() => onGo(TAB_ALIAS[x.tab ?? ''] ?? 'overview')}>Открыть</Button>
          )}
        </Banner>
      ))}
      <div className="an2-kpi">
        {s.data.kpis.map((k) => <KpiCard key={k.key} k={k} meta={m} />)}
      </div>
      <ChartFrame
        title="Выручка"
        subtitle="Тренд за период и сравнение"
        ariaLabel="Выручка за период"
        size="lg"
        table={t.data ? <DataTable rows={t.data!.points} rowKey={(r) => r.t} columns={[
          { key: 't', header: 'Период', primary: true, render: (r) => axisLabel(r.t, t.data!.grain) },
          { key: 'rev', header: 'Выручка', align: 'right', render: (r) => fmtKop(r.revenue) },
          { key: 'ch', header: 'Чеки', align: 'right', render: (r) => fmtNum(r.checks) },
        ]} /> : undefined}
        csv={t.data ? { filename: 'revenue.csv', headers: ['Период', 'Выручка ₽', 'Чеки'], rows: t.data!.points.map((r) => [axisLabel(r.t, t.data!.grain), r.revenue / 100, r.checks]) } : undefined}
      >
        {opt ? <EChart option={opt} height={mobile ? 260 : 340} ariaLabel="Выручка за период" /> : <Spinner />}
      </ChartFrame>
      <Card>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <label style={{ display: 'grid', gap: 4 }}>
            <span style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Цель по выручке за день, ₽</span>
            <Input
              inputMode="decimal"
              aria-label="Цель по выручке за день"
              style={{ width: 180 }}
              value={goalInput}
              onChange={(e) => setGoalInput(e.target.value)}
            />
          </label>
          <Button variant="secondary" size="sm" loading={goalBusy} onClick={() => void saveGoal()}>Сохранить цель</Button>
          <span style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>
            {goalDay ? 'Линия цели показывается на графике выручки.' : 'Цель не задана.'}
          </span>
        </div>
      </Card>
      <ChartFrame
        title="Теплокарта: дни и часы"
        subtitle="Сумма за период · без маски часов работы · средние по дням — во вкладке «Пики продаж»"
        ariaLabel="Теплокарта выручки по дням и часам"
        height={mobile ? 260 : 300}
        mobileHeight={260}
        table={h.data ? <DataTable rows={h.data.cells} rowKey={(r) => `${r.d}-${r.h}`} columns={[
          { key: 'd', header: 'День', render: (r) => ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'][r.d] ?? r.d },
          { key: 'h', header: 'Час', render: (r) => `${r.h}:00` },
          { key: 'rev', header: 'Выручка', align: 'right', render: (r) => fmtKop(r.revenue) },
        ]} /> : undefined}
      >
        {hopt ? <EChart option={hopt} height={mobile ? 260 : 300} ariaLabel="Теплокарта выручки по дням и часам" /> : <Spinner />}
      </ChartFrame>
      {s.data?.meta.definitions && (
        <details style={{ margin: '8px 0 12px', fontSize: 12, color: 'var(--c-fg-secondary)' }}>
          <summary style={{ cursor: 'pointer' }}>Определения метрик</summary>
          <div style={{ display: 'grid', gap: 4, marginTop: 6 }}>
            {Object.entries(s.data.meta.definitions).map(([k, v]) => <div key={k}><b>{k}:</b> {v}</div>)}
          </div>
        </details>
      )}
      <HourlySection q={q} initialHour={initialHour} />
      <ReceiptsPanel q={q} />
      <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>
        Период {m.range.from} — {m.range.to} · часовой пояс {m.timezone} · обновлено {fmtDateTime(m.asOf)}
      </div>
    </div>
  )
}

/* ───────── Меню ───────── */

function MenuTab({ q }: { q: string }) {
  const p = useReport<ProductsResp>(`${B}/products?${q}&limit=200`)
  const m = useReport<MenuMatrixResp>(`${B}/menu/matrix?${q}`)
  const [rankMetric, setRankMetric] = useState<'revenue' | 'qty' | 'margin' | 'share'>('revenue')
  const [rankSort, setRankSort] = useState<'desc' | 'asc'>('desc')
  const [detailKey, setDetailKey] = useState<string | null>(null)
  const [compareKeys, setCompareKeys] = useState<string[]>([])
  const bp = useBreakpoint()
  const mobile = bp === 'mobile'
  const ranking = useReport<RankingResp>(`${B}/products/ranking?${q}&metric=${rankMetric}&sort=${rankSort}&limit=${mobile ? 30 : 100}`)
  const compareMetric = rankMetric === 'margin' || rankMetric === 'share' ? 'revenue' : rankMetric
  const compare = useReport<{ series: { key: string; name: string; hours: { hour: number; value: number }[] }[] }>(
    compareKeys.length >= 2 ? `${B}/products/compare?${q}&ids=${encodeURIComponent(compareKeys.join(','))}&metric=${compareMetric}` : null,
  )
  const opt = useMemo(() => (p.data ? paretoOption(p.data.rows) : null), [p.data])
  const rankRows = ranking.data?.rows ?? p.data?.rows.map((r) => ({
    key: r.key, name: r.name, category: r.category, qty: r.qty, revenueKop: r.revenue,
    costKop: null, profitKop: null, marginPct: null, sharePct: r.share, abc: r.abc,
  })) ?? []
  const rankOpt = useMemo(() => {
    if (!rankRows.length) return null
    const val = (r: typeof rankRows[number]) => rankMetric === 'qty' ? r.qty : rankMetric === 'margin' ? (r.marginPct ?? 0) : rankMetric === 'share' ? (r.sharePct ?? 0) : r.revenueKop
    const rows = [...rankRows].sort((a, b) => (val(a) - val(b)) * (rankSort === 'asc' ? 1 : -1)).map((r) => ({ name: r.name, value: val(r) }))
    return hBarOption(rows, { money: rankMetric === 'revenue', label: rankMetric === 'qty' ? 'Шт' : rankMetric === 'margin' ? 'Маржа %' : rankMetric === 'share' ? 'Доля %' : 'Выручка', mobile })
  }, [rankRows, rankMetric, rankSort, mobile])
  const matrixOpt = useMemo(() => (m.data ? menuMatrixOption(m.data, mobile) : null), [m.data, mobile])
  const cogsShadow = useReport<{ techcard: { cogsKop: number | null; complete: boolean }; fefo: { available: boolean; cogsKop: number | null; missingCostMovements: number }; diffKop: number | null; diffPct: number | null }>(`${B}/cogs-shadow?${q}`)
  const compareOpt = useMemo(() => (compare.data ? productCompareOption(compare.data.series, { metric: compareMetric as 'qty' | 'revenue' | 'checks', mobile }) : null), [compare.data, compareMetric, mobile])
  if (p.error) return <ErrorBox message={p.error} onRetry={p.reload} />
  if (!p.data) return <Spinner />
  const rows = p.data.rows
  const toggleCompare = (key: string) => setCompareKeys((cur) => cur.includes(key) ? cur.filter((k) => k !== key) : cur.length >= 3 ? cur : [...cur, key])
  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      {p.data.truncated && <Banner tone="warn">Показано {p.data.returned ?? p.data.rows.length} из {p.data.count} товаров. Уточните период/поиск или увеличьте лимит.</Banner>}
      <div className="an2-filters">
        <Select aria-label="Метрика рейтинга" value={rankMetric} onChange={(e) => setRankMetric(e.target.value as typeof rankMetric)}>
          <option value="revenue">Выручка</option><option value="qty">Количество</option><option value="margin">Маржа</option><option value="share">Доля</option>
        </Select>
        <Select aria-label="Порядок рейтинга" value={rankSort} onChange={(e) => setRankSort(e.target.value as typeof rankSort)}>
          <option value="desc">По убыванию</option><option value="asc">По возрастанию</option>
        </Select>
      </div>
      <ChartFrame
        title="Топ напитков"
        subtitle="Горизонтальный рейтинг · без поворота подписей"
        ariaLabel="Топ напитков"
        height={340}
        mobileHeight={250}
        table={(
          <DataTable rows={rankRows.slice(0, 50)} rowKey={(r) => r.key} columns={[
            { key: 'n', header: 'Позиция', primary: true, render: (r) => <button type="button" className="card-link" onClick={() => setDetailKey(r.key)}>{r.name}</button> },
            { key: 'q', header: 'Шт', align: 'right', render: (r) => fmtNum(r.qty) },
            { key: 'rev', header: 'Выручка', align: 'right', render: (r) => fmtKop(r.revenueKop) },
            { key: 'm', header: 'Маржа', align: 'right', hideOnPhone: true, render: (r) => fmtPct(r.marginPct) },
            { key: 'c', header: '', render: (r) => <Button variant="ghost" size="sm" onClick={() => toggleCompare(r.key)}>{compareKeys.includes(r.key) ? '−' : '+'}</Button> },
          ]} />
        )}
        csv={{ filename: 'products-ranking.csv', headers: ['Позиция', 'Группа', 'Шт', 'Выручка ₽', 'Маржа %', 'Доля %', 'ABC'], rows: rankRows.map((r) => [r.name, r.category, r.qty, r.revenueKop / 100, r.marginPct ?? '', r.sharePct ?? '', r.abc ?? '']) }}
      >
        {rankOpt ? <EChart option={rankOpt} height={mobile ? 250 : 340} ariaLabel="Топ напитков" onPointClick={(p) => { const key = rankRows[p.dataIndex ?? -1]?.key; if (key) setDetailKey(key) }} /> : <Spinner />}
      </ChartFrame>
      {compareKeys.length >= 2 && (
        <ChartFrame title="Сравнение напитков" subtitle={`Выбрано: ${compareKeys.length} · можно менять метрику ниже`} ariaLabel="Сравнение напитков" height={280} mobileHeight={220}>
          {compareOpt ? <EChart option={compareOpt} height={mobile ? 220 : 280} ariaLabel="Сравнение напитков" /> : <Spinner />}
        </ChartFrame>
      )}
      <ChartFrame
        title="Меню-инженерия"
        subtitle={`Порог по количеству ${m.data?.thresholds.qtyMedian ?? '—'} · по марже ${m.data?.thresholds.marginMedian ?? '—'}% · по выручке ${m.data?.thresholds.revenueMedian ?? '—'} ₽`}
        ariaLabel="Матрица популярность и маржа"
        height={360} mobileHeight={260}
        table={<DataTable rows={m.data?.rows ?? []} rowKey={(r) => r.key} columns={[
          { key: 'n', header: 'Позиция', primary: true, render: (r) => r.name },
          { key: 'q', header: 'Шт', align: 'right', render: (r) => fmtNum(r.qty) },
          { key: 'm', header: 'Маржа', align: 'right', render: (r) => fmtPct(r.marginPct) },
          { key: 'q2', header: 'Квадрант', render: (r) => r.quadrant ?? 'нет техкарты' },
        ]} />}
        csv={{ filename: 'menu-matrix.csv', headers: ['Позиция', 'Группа', 'Шт', 'Выручка ₽', 'Маржа %', 'Квадрант'], rows: (m.data?.rows ?? []).map((r) => [r.name, r.category, r.qty, r.revenueKop / 100, r.marginPct ?? '', r.quadrant ?? '']) }}
      >
        {m.data && mobile ? (
          <div className="matrix-cards">
            {['star', 'plowhorse', 'puzzle', 'dog'].map((qkey) => {
              const label = qkey === 'star' ? 'Звёзды' : qkey === 'plowhorse' ? 'Лошадки' : qkey === 'puzzle' ? 'Загадки' : 'Собаки'
              const rws = (m.data?.rows ?? []).filter((r) => r.quadrant === qkey)
              return <div className="matrix-card" key={qkey}><b>{label} · {rws.length}</b><div>{rws.slice(0, 5).map((r) => <button type="button" key={r.key} className="matrix-row" onClick={() => setDetailKey(r.key)}><span className="truncate">{r.name}</span><span>{fmtNum(r.qty)} шт · {fmtPct(r.marginPct)}</span></button>)}</div></div>
            })}
          </div>
        ) : matrixOpt ? <EChart option={matrixOpt} height={360} ariaLabel="Матрица популярность и маржа" onPointClick={(p) => { const name = String((p as { name?: string }).name ?? ''); const row = m.data?.rows.find((r) => r.name === name); if (row) setDetailKey(row.key) }} /> : m.error ? <ErrorBox message={m.error} onRetry={m.reload} /> : <Spinner />}
      </ChartFrame>
      {cogsShadow.data && (
        <div className="rounded-xl border border-line bg-white p-3 text-sm">
          <b>Shadow COGS</b>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 6 }}>
            <span>Техкарты: {cogsShadow.data.techcard.cogsKop == null ? 'нет полной себестоимости' : fmtKop(cogsShadow.data.techcard.cogsKop)}</span>
            <span>FEFO: {!cogsShadow.data.fefo.available || cogsShadow.data.fefo.cogsKop == null ? 'нет данных' : fmtKop(cogsShadow.data.fefo.cogsKop)}</span>
            <span>Разница: {cogsShadow.data.diffKop == null ? '—' : `${fmtKop(cogsShadow.data.diffKop)}${cogsShadow.data.diffPct == null ? '' : ` (${fmtPct(cogsShadow.data.diffPct)})`}`}</span>
          </div>
          {cogsShadow.data.fefo.missingCostMovements > 0 && <div style={{ color: 'var(--an2-warn)', marginTop: 4 }}>Движений без стоимости: {cogsShadow.data.fefo.missingCostMovements}</div>}
        </div>
      )}
      <ChartFrame title="ABC / Парето" subtitle="Выручка по позициям" ariaLabel="Выручка по позициям меню" height={mobile ? 260 : 340} mobileHeight={260}>
        {opt && <EChart option={opt} height={mobile ? 260 : 340} ariaLabel="Выручка по позициям меню" />}
      </ChartFrame>
      <div><Button variant="secondary" size="sm" onClick={() => downloadCsv(csvName('menu-abc'), ['Позиция', 'Группа', 'Шт', 'Выручка ₽', 'Доля %', 'ABC'], rows.map((r) => [r.name, r.category, r.qty, r.revenue / 100, r.share, r.abc]))}>Скачать CSV ABC</Button></div>
      <DataTable rows={rows} rowKey={(r) => r.key} columns={[
        { key: 'name', header: 'Позиция', primary: true, render: (r) => r.name },
        { key: 'cat', header: 'Группа', render: (r) => r.category },
        { key: 'qty', header: 'Шт', align: 'right', render: (r) => fmtNum(r.qty) },
        { key: 'rev', header: 'Выручка, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
        { key: 'share', header: 'Доля', align: 'right', hideOnPhone: true, render: (r) => fmtPct(r.share) },
        { key: 'abc', header: 'ABC', render: (r) => r.abc },
      ]} />
      <ProductHourlySheet productKey={detailKey} q={q} metric={rankMetric === 'margin' || rankMetric === 'share' ? 'revenue' : rankMetric} onClose={() => setDetailKey(null)} />
    </div>
  )
}

/* ───────── Прибыль (маржа) ───────── */

function MarginTab({ q }: { q: string }) {
  const m = useReport<MarginResp>(`${B}/margin?${q}&limit=200`)
  const bp = useBreakpoint()
  const { push } = useToast()
  const storeUuid = useMemo(() => {
    const list = (new URLSearchParams(q).get('stores') ?? '').split(',').filter(Boolean)
    return list.length === 1 ? list[0] : ''
  }, [q])
  const [edit, setEdit] = useState<{ productId: number; name: string; value: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const allRows = useMemo(() => (m.data ? [...m.data.rows, ...m.data.rowsWithoutCost] : []), [m.data])
  const opt = useMemo(
    () => (m.data ? hBarOption(m.data.rows.map((r) => ({ name: r.name, value: r.profit ?? 0 })), { money: true, label: 'Прибыль', mobile: bp === 'mobile' }) : null),
    [m.data, bp],
  )
  const saveManual = async () => {
    if (!edit) return
    const raw = edit.value.trim().replace(',', '.')
    const cost = Number(raw)
    if (!raw || !Number.isFinite(cost) || cost < 0) { push('Введите себестоимость за единицу в рублях (например 36.50)', 'bad'); return }
    setBusy(true)
    try {
      await api(`/cost/products/${edit.productId}/manual-cost`, { method: 'PUT', body: { costRub: cost, storeUuid, reason: 'Ручной ввод из отчёта Маржа' } })
      push('Себестоимость сохранена')
      setEdit(null)
      m.reload()
    } catch (e) {
      push(e instanceof Error ? e.message : 'Не удалось сохранить себестоимость', 'bad')
    } finally { setBusy(false) }
  }
  const resetManual = async () => {
    if (!edit) return
    setBusy(true)
    try {
      await api(`/cost/products/${edit.productId}/manual-cost?storeUuid=${encodeURIComponent(storeUuid)}`, { method: 'DELETE' })
      push('Ручная себестоимость удалена')
      setEdit(null)
      m.reload()
    } catch (e) {
      push(e instanceof Error ? e.message : 'Не удалось сбросить себестоимость', 'bad')
    } finally { setBusy(false) }
  }
  if (m.error) return <ErrorBox message={m.error} onRetry={m.reload} />
  if (!m.data) return <Spinner />
  const { totals } = m.data
  const complete = totals.complete !== false
  const sourceLabel = (s?: string) => s === 'tech_card' ? 'техкарта' : s === 'invoice' ? 'накладная' : s === 'manual' ? 'ручная' : s === 'mixed' ? 'смешанная' : 'нет данных'
  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      <div className="an2-kpi">
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Выручка с себестоимостью</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtKop(totals.pricedRevenue)} ₽</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>покрытие {fmtPct(totals.costCoveragePct)} выручки</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Себестоимость</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtKop(totals.cost)} ₽</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>техкарта / накладные / ручная</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Валовая прибыль {complete ? '' : '(неполная)'}</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtKop(totals.grossProfit)} ₽</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>выручка − себестоимость</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Маржинальность</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtPct(totals.marginPct)}</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>{complete ? 'по всем позициям' : 'по позициям с себестоимостью'}</div>
        </Card>
      </div>
      {!complete && (
        <Banner tone="warn">
          Валовая прибыль неполная: себестоимость известна для {todalsSafe(totals.costCoveragePct)} выручки, без себестоимости — {fmtNum(totals.rowsWithoutCost)} позиций на {fmtKop(totals.unpricedRevenue ?? totals.revenue - totals.pricedRevenue)} ₽.
          Нажмите «Указать» в строке, чтобы ввести себестоимость за единицу вручную.
        </Banner>
      )}
      {edit && (
        <Card>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>Себестоимость за единицу: {edit.name}</div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Input aria-label="Себестоимость за единицу" type="number" min="0" step="0.01" value={edit.value} onChange={(e) => setEdit({ ...edit, value: e.target.value })} placeholder="Например 36.50" style={{ maxWidth: 180 }} />
            <Button size="sm" loading={busy} onClick={() => void saveManual()}>Сохранить</Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setEdit(null)}>Отмена</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void resetManual()}>Сбросить ручную</Button>
          </div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)', marginTop: 6 }}>Цена за одну единицу товара в рублях. После сохранения маржа и итоги пересчитаются.</div>
        </Card>
      )}
      <ChartFrame title="Прибыль по позициям" ariaLabel="Прибыль по позициям" height={360} mobileHeight={260} csv={{ filename: 'margin.csv', headers: ['Позиция', 'Прибыль ₽', 'Маржа %'], rows: m.data.rows.map((r) => [r.name, (r.profit ?? 0) / 100, r.marginPct ?? '']) }}>
        {opt && <EChart option={opt} height={360} ariaLabel="Прибыль по позициям" />}
      </ChartFrame>
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => downloadCsv(csvName('margin'), ['Позиция', 'Группа', 'Шт', 'Себестоимость за ед. ₽', 'Продажа ₽', 'Себестоимость ₽', 'Валовая маржа ₽', 'Маржа %', 'Источник'], allRows.map((r) => [r.name, r.category, r.qty, (r.unitCost ?? 0) / 100, r.revenue / 100, (r.cost ?? 0) / 100, (r.profit ?? 0) / 100, r.marginPct ?? '', sourceLabel(r.costSource)]))}
        >
          Скачать CSV
        </Button>
      </div>
      <DataTable
        rows={allRows}
        rowKey={(r) => r.key}
        rowClassName={(r) => r.missing ? 'ts-pay-missing' : undefined}
        columns={[
          { key: 'n', header: 'Наименование', primary: true, render: (r) => <div><div>{r.name}</div>{r.missing && <div style={{ fontSize: 10, color: '#9a6700' }}>нет себестоимости</div>}</div> },
          { key: 'q', header: 'Шт', align: 'right', render: (r) => fmtNum(r.qty) },
          { key: 'unit', header: 'Себест./ед., ₽', align: 'right', render: (r) => (r.unitCost == null ? '—' : fmtKop(r.unitCost)) },
          { key: 'rev', header: 'Продажа, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
          { key: 'cost', header: 'Себест., ₽', align: 'right', hideOnPhone: true, render: (r) => (r.cost == null ? '—' : fmtKop(r.cost)) },
          { key: 'profit', header: 'Валовая маржа, ₽', align: 'right', render: (r) => (r.profit == null ? '—' : fmtKop(r.profit)) },
          { key: 'margin', header: 'Маржа', align: 'right', render: (r) => fmtPct(r.marginPct) },
          { key: 'src', header: 'Источник', render: (r) => sourceLabel(r.costSource) },
          { key: 'act', header: '', render: (r) => r.productId == null ? <span style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>нет привязки</span> : (r.missing || r.costSource === 'manual') ? <Button size="sm" variant="secondary" onClick={() => setEdit({ productId: r.productId!, name: r.name, value: r.unitCost != null ? String(r.unitCost / 100) : '' })}>{r.missing ? 'Указать' : 'Изменить'}</Button> : null },
        ]}
      />
      {allRows.length === 0 && <Card><div className="muted">За выбранный период продаж нет.</div></Card>}
    </div>
  )
}

function todalsSafe(v: number | null | undefined): string {
  return v == null ? '—' : `${v}%`
}

/* ───────── Гости ───────── */

function CustomersTab({ q }: { q: string }) {
  const c = useReport<CustomersResp>(`${B}/customers?${q}&limit=200`)
  const bp = useBreakpoint()
  const mobile = bp === 'mobile'
  const visitsOpt = useMemo(() => (c.data ? hBarOption(c.data.byVisits.map((b) => ({ name: b.label, value: b.value })), { label: 'Гостей', mobile }) : null), [c.data, mobile])
  const recencyOpt = useMemo(() => (c.data ? hBarOption(c.data.byRecency.map((b) => ({ name: b.label, value: b.value })), { label: 'Гостей', mobile }) : null), [c.data, mobile])
  if (c.error) return <ErrorBox message={c.error} onRetry={c.reload} />
  if (!c.data) return <Spinner />
  const { totals: t, top } = c.data
  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      <div className="an2-kpi">
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Гостей с картой</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtNum(t.cards)}</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>из {fmtNum(t.receipts)} чеков ({fmtPct(t.identifiedPct)} с картой)</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Новые / вернувшиеся</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtNum(t.newCards)} / {fmtNum(t.returningCards)}</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>новый — первый чек в этом периоде</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Повторные визиты</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtPct(t.repeatPct)}</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>в среднем {fmtNum(t.avgVisits)} чеков на гостя</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Средний чек гостя с картой</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{t.avgCardCheck == null ? '—' : `${fmtKop(t.avgCardCheck)} ₽`}</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>{fmtPct(t.cardRevenueSharePct)} выручки по картам</div>
        </Card>
      </div>
      {t.identifiedPct != null && t.identifiedPct < 40 && (
        <Banner tone="neutral">
          Карту показывают {t.identifiedPct}% чеков — остальные гости обезличены. Попросите бариста пробивать карту: это главный источник данных о гостях.
        </Banner>
      )}
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
        <ChartFrame title="Сколько раз приходят" ariaLabel="Сколько раз приходят гости" height={240} mobileHeight={210} csv={{ filename: 'guest-visits.csv', headers: ['Визитов', 'Гостей'], rows: c.data.byVisits.map((b) => [b.label, b.value]) }}>
          {visitsOpt && <EChart option={visitsOpt} height={220} ariaLabel="Сколько раз приходят гости" />}
        </ChartFrame>
        <ChartFrame title="Как давно были" ariaLabel="Как давно были гости" height={240} mobileHeight={210} csv={{ filename: 'guest-recency.csv', headers: ['Давность', 'Гостей'], rows: c.data.byRecency.map((b) => [b.label, b.value]) }}>
          {recencyOpt && <EChart option={recencyOpt} height={220} ariaLabel="Как давно были гости" />}
        </ChartFrame>
      </div>
      <Card>
        <b>Сегменты</b>
        <DataTable
          rows={c.data.segments}
          rowKey={(s) => s.name}
          columns={[
            { key: 'n', header: 'Сегмент', primary: true, render: (s) => s.name },
            { key: 'c', header: 'Гостей', align: 'right', render: (s) => fmtNum(s.cards) },
            { key: 'r', header: 'Выручка, ₽', align: 'right', render: (s) => fmtKop(s.revenue) },
            { key: 's', header: 'Доля', align: 'right', render: (s) => fmtPct(s.sharePct) },
          ]}
        />
      </Card>
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => downloadCsv(csvName('guests'), ['Карта', 'Чеков', 'Выручка ₽', 'Средний чек ₽', 'Последний визит', 'Дней назад', 'Новый', 'Сегмент'], top.map((g) => [g.cardMasked, g.visits, g.revenue / 100, g.avgCheck / 100, fmtDateTime(g.lastAt), g.recencyDays, g.isNew ? 'да' : 'нет', g.segment]))}
        >
          Скачать CSV
        </Button>
      </div>
      <DataTable
        rows={top}
        rowKey={(g) => g.cardId}
        columns={[
          { key: 'card', header: 'Карта', primary: true, render: (g) => g.cardMasked },
          { key: 'v', header: 'Чеков', align: 'right', render: (g) => fmtNum(g.visits) },
          { key: 'r', header: 'Выручка, ₽', align: 'right', render: (g) => fmtKop(g.revenue) },
          { key: 'a', header: 'Средний чек, ₽', align: 'right', hideOnPhone: true, render: (g) => fmtKop(g.avgCheck) },
          { key: 'l', header: 'Был', align: 'right', render: (g) => `${g.recencyDays} дн. назад` },
          { key: 'seg', header: 'Сегмент', render: (g) => g.segment },
        ]}
      />
    </div>
  )
}

/* ───────── Точки ───────── */

function StoresTab({ data, error, q }: { data: StoresResp | null; error: string; q: string }) {
  const staffing = useReport<StaffingResp>(`${B}/staffing?${q}`)
  const bp = useBreakpoint()
  const mobile = bp === 'mobile'
  const opt = useMemo(() => (data ? hBarOption(data.rows.map((r) => ({ name: r.name, value: r.revenue })), { money: true, label: 'Выручка', mobile }) : null), [data, mobile])
  if (error) return <ErrorBox message={error} />
  if (!data) return <Spinner />
  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      <ChartFrame title="Выручка по точкам" ariaLabel="Выручка по точкам" height={280} mobileHeight={220}>
        {opt ? <EChart option={opt} height={mobile ? 220 : 280} ariaLabel="Выручка по точкам" /> : <Spinner />}
      </ChartFrame>
      <div>
        <Button variant="secondary" size="sm" onClick={() => downloadCsv(csvName('stores'), ['Точка', 'Выручка ₽', 'Чеки', 'Средний чек ₽', 'Чашки'], data.rows.map((r) => [r.name, r.revenue / 100, r.checks, r.avgCheck / 100, r.cups]))}>Скачать CSV</Button>
      </div>
      <DataTable rows={data.rows} rowKey={(r) => r.uuid} columns={[
        { key: 'n', header: 'Точка', primary: true, render: (r) => r.name },
        { key: 'r', header: 'Выручка, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
        { key: 'c', header: 'Чеки', align: 'right', render: (r) => fmtNum(r.checks) },
        { key: 'a', header: 'Средний чек, ₽', align: 'right', render: (r) => fmtKop(r.avgCheck) },
        { key: 'u', header: 'Чашки', align: 'right', hideOnPhone: true, render: (r) => fmtNum(r.cups) },
      ]} />
      {staffing.data && (
        <ChartFrame title="Загрузка и рекомендация по сотрудникам" subtitle={staffing.data.scheduleAvailable ? `Норма ${staffing.data.capacityPerHour} чек/час · минимум ${staffing.data.minStaffOpen} в открытые часы` : 'Табель не заполнен — рекомендация только по спросу'} ariaLabel="Загрузка и рекомендация по сотрудникам" height={260} mobileHeight={210}>
          <EChart option={staffingOption(staffing.data)} height={mobile ? 210 : 260} ariaLabel="Загрузка и рекомендация по сотрудникам" />
        </ChartFrame>
      )}
    </div>
  )
}

/* ───────── Качество данных ───────── */

function QualityTab({ q }: { q: string }) {
  const d = useReport<QualityResp>(`${B}/quality?${q}`)
  if (d.error) return <ErrorBox message={d.error} onRetry={d.reload} />
  if (!d.data) return <Spinner />
  const x = d.data
  return (
    <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      <Card>Чеков в аналитике: <b>{fmtNum(x.receipts)}</b> из <b>{fmtNum(x.sourceDocs)}</b> документов кассы · покрытие {fmtPct(x.coveragePct)}</Card>
      {x.missingReceipts > 0 && <Banner tone="warn">Не хватает {x.missingReceipts} чеков — откройте «Касса → Загрузить историю» для импорта из Эвотор Cloud (POST /api/admin/analytics/v2/cash/backfill). /analytics/v2/backfill только перечитывает raw_json и старые чеки не восстановит.</Banner>}
      {x.receiptsWithoutLines > 0 && <Banner tone="warn">У {x.receiptsWithoutLines} чеков нет позиций: отчёт по меню неполный.</Banner>}
      <Card>Выручка по картам лояльности: {fmtKop(x.cardRevenueKop)} ₽ из {fmtKop(x.totalSellRevenueKop)} ₽ ({fmtPct(x.cardSharePct)})</Card>
      {x.cardExceedsTotal && <Banner tone="bad">Выручка по картам больше общей выручки — проверьте масштаб денег точки.</Banner>}
      <Card>Первый чек: {fmtDateTime(x.firstAt)} · последний: {fmtDateTime(x.lastAt)} · граница дня: {x.dayStartHour}:00</Card>
      <ReceiptsPanel q={`${q}&type=PAYBACK`} title="Возвраты периода" />
    </div>
  )
}

/* ───────── Часы и пики ───────── */

function HourlySection({ q, initialHour }: { q: string; initialHour?: number | null }) {
  const [metric, setMetric] = useState<'revenue' | 'checks' | 'cups' | 'avg_check'>('revenue')
  const [hourOpen, setHourOpen] = useState<number | null>(initialHour ?? null)
  const h = useReport<HourlyResp>(`${B}/hourly?${q}&metric=${metric}`)
  const st = useReport<StaffingResp>(`${B}/staffing?${q}`)
  const ss = useReport<{ capacityPerHour: number; minStaffOpen: number }>(`${B}/staffing/settings`)
  const [cap, setCap] = useState('')
  const [minStaff, setMinStaff] = useState('')
  const { push } = useToast()
  useEffect(() => { if (ss.data) { setCap(String(ss.data.capacityPerHour)); setMinStaff(String(ss.data.minStaffOpen)) } }, [ss.data])
  const saveStaffSettings = async () => {
    const capacityPerHour = Number(cap); const minStaffOpen = Number(minStaff)
    if (!Number.isInteger(capacityPerHour) || capacityPerHour < 1 || capacityPerHour > 100 || !Number.isInteger(minStaffOpen) || minStaffOpen < 0 || minStaffOpen > 20) { push('Некорректные настройки', 'bad'); return }
    try { await api(`${B}/staffing/settings`, { method: 'PUT', body: { capacityPerHour, minStaffOpen } }); push('Настройки сохранены'); st.reload(); ss.reload() } catch (e) { push(e instanceof Error ? e.message : 'Ошибка сохранения', 'bad') }
  }
  const bp = useBreakpoint()
  const mobile = bp === 'mobile'
  const opt = useMemo(() => (h.data ? hourlyOption(h.data, { mobile, metric }) : null), [h.data, mobile, metric])
  if (h.error) return <ErrorBox message={h.error} onRetry={h.reload} />
  if (!h.data) return <Card><Spinner /></Card>
  const d = h.data
  const peak = d.peakHours.map((x) => `${x}:00`).join(', ') || '—'
  const idle = d.idleHours.map((x) => `${x}:00`).join(', ') || '—'
  return (
    <div className="hourly-section">
      <div className="hourly-head">
        <div>
          <div className="card-title">Пиковые и простые часы</div>
          <div className="card-sub">Пик: <b>{peak}</b> · простой: <b>{idle}</b> · дней в расчёте: {d.coverageDays}</div>
        </div>
        <Select aria-label="Метрика часов" value={metric} onChange={(e) => setMetric(e.target.value as typeof metric)}>
          <option value="revenue">Выручка</option>
          <option value="checks">Чеки</option>
          <option value="cups">Чашки</option>
          <option value="avg_check">Средний чек</option>
        </Select>
      </div>
      <ChartFrame
        title="Спрос по часам"
        subtitle={`Сравнение: ${(d.meta?.compare?.mode ?? d.compareMode) === 'same_weekday_avg4' ? 'среднее 4 недель' : (d.meta?.compare || d.compareMode) ? 'прошлый период' : 'без сравнения'} · часы работы: ${d.openHoursSource}`}
        height={300}
        mobileHeight={220}
        table={<DataTable rows={d.hours} rowKey={(r) => String(r.hour)} columns={[
          { key: 'h', header: 'Час', render: (r) => `${r.hour}:00` },
          { key: 'v', header: 'Значение', align: 'right', render: (r) => metric === 'revenue' ? fmtKop(r.revenueKop) : metric === 'avg_check' ? fmtKop(r.avgCheckKop) : metric === 'cups' ? fmtNum(r.cups) : fmtNum(r.checks) },
          { key: 'ch', header: 'Чеки', align: 'right', hideOnPhone: true, render: (r) => fmtNum(r.checks) },
        ]} />}
      >
        {opt && <EChart option={opt} height={mobile ? 220 : 300} ariaLabel="Спрос по часам" onPointClick={(p) => { if (p.dataIndex != null) setHourOpen(d.hours[p.dataIndex]?.hour ?? null) }} />}
      </ChartFrame>
      <BottomSheet open={hourOpen != null} title={hourOpen == null ? 'Час' : `Час ${String(hourOpen).padStart(2, '0')}:00`} onClose={() => setHourOpen(null)}>
        {hourOpen != null && (() => { const cur = d.hours.find((x) => x.hour === hourOpen); const cmp = d.compareHours?.find((x) => x.hour === hourOpen); return (
          <div className="today-hour-detail">
            <div className="today-row"><span>Выручка</span><b>{fmtKop(cur?.revenueKop)} ₽</b></div>
            <div className="today-row"><span>Чеки</span><b>{fmtNum(cur?.checks)}</b></div>
            <div className="today-row"><span>Чашки</span><b>{fmtNum(cur?.cups)}</b></div>
            {cmp && <div className="today-row"><span>Сравнение</span><b>{fmtKop(cmp.revenueKop)} ₽</b></div>}
            <Button variant="secondary" size="sm" onClick={() => { setHourOpen(null) }}>Закрыть</Button>
          </div>
        ) })()}
      </BottomSheet>
      {st.data && (
        <ChartFrame
          title="Загрузка и рекомендация по сотрудникам"
          subtitle={st.data.scheduleAvailable ? `Норма ${st.data.capacityPerHour} чек/час на бариста · минимум ${st.data.minStaffOpen} в открытые часы · дней: ${st.data.coverageDays}` : 'График смен в табеле не заполнен — рекомендация считается только по спросу'}
          height={240}
          mobileHeight={190}
        >
          <EChart option={staffingOption(st.data)} height={mobile ? 190 : 240} ariaLabel="Загрузка и рекомендация по сотрудникам" />
          {st.data.warnings.length > 0 && <div className="muted">{st.data.warnings.join(' ')}</div>}
        </ChartFrame>
      )}
      {ss.data && (
        <Card>
          <div className="an2-filters">
            <label style={{ display: 'grid', gap: 4, fontSize: 12 }}>Чек/час на бариста<Input inputMode="numeric" style={{ width: 100 }} value={cap} onChange={(e) => setCap(e.target.value)} /></label>
            <label style={{ display: 'grid', gap: 4, fontSize: 12 }}>Минимум в открытые часы<Input inputMode="numeric" style={{ width: 100 }} value={minStaff} onChange={(e) => setMinStaff(e.target.value)} /></label>
            <Button variant="secondary" size="sm" onClick={() => void saveStaffSettings()}>Сохранить настройки</Button>
          </div>
        </Card>
      )}
    </div>
  )
}

/* ───────── Склад и себестоимость ───────── */

type StockSummaryResp = {
  meta: Meta
  stockValueKop: number
  lowCount: number
  negativeCount: number
  expiringCount: number
  writeoffFailed24h: number
  lowItems: { id: number; name: string; unit: string; qty: number; minQty: number }[]
  negativeItems: { id: number; name: string; unit: string; qty: number; minQty: number }[]
  expiring: { id: number; name: string; qtyLeft: number; expiresAt: number | null }[]
  margin?: { revenuePricedKop: number; grossProfitKop: number; marginPct: number | null; costCoveragePct: number | null }
}

function StockTab({ q }: { q: string }) {
  const st = useReport<StockSummaryResp | null>(`${B}/stock/summary?${q}`)
  if (st.error) return <ErrorBox message={st.error} onRetry={st.reload} />
  if (!st.data) return <Spinner />
  const d = st.data
  return (
    <div className="stock-tab">
      <div className="kpi-grid">
        <KpiTile label="Стоимость склада" value={`${fmtKop(d.stockValueKop)} ₽`} sub="по остаткам партий" />
        <KpiTile label="Дефицит" value={fmtNum(d.lowCount)} tone={d.lowCount ? 'bad' : 'ok'} sub="ниже минимального остатка" />
        <KpiTile label="Отрицательные остатки" value={fmtNum(d.negativeCount)} tone={d.negativeCount ? 'bad' : 'ok'} />
        <KpiTile label="Истекает скоро" value={fmtNum(d.expiringCount)} tone={d.expiringCount ? 'warn' : 'ok'} sub={`ошибки списания 24ч: ${fmtNum(d.writeoffFailed24h)}`} />
      </div>
      {d.margin && (
        <Card>
          <div className="card-head"><div><div className="card-title">Себестоимость и маржа</div><div className="card-sub">Покрытие техкартами {fmtPct(d.margin.costCoveragePct)}</div></div></div>
          <div className="today-list">
            <div className="today-row"><span>Выручка с себестоимостью</span><b>{fmtKop(d.margin.revenuePricedKop)} ₽</b></div>
            <div className="today-row"><span>Валовая прибыль</span><b>{fmtKop(d.margin.grossProfitKop)} ₽</b></div>
            <div className="today-row"><span>Маржинальность</span><b>{fmtPct(d.margin.marginPct)}</b></div>
          </div>
        </Card>
      )}
      <Card>
        <div className="card-head"><div><div className="card-title">Дефицит</div><div className="card-sub">Позиции ниже минимального остатка</div></div></div>
        <DataTable rows={d.lowItems} rowKey={(r) => String(r.id)} columns={[
          { key: 'n', header: 'Позиция', primary: true, render: (r) => r.name },
          { key: 'q', header: 'Остаток', align: 'right', render: (r) => `${fmtNum(r.qty)} ${r.unit}` },
          { key: 'm', header: 'Минимум', align: 'right', render: (r) => fmtNum(r.minQty) },
        ]} />
      </Card>
      {d.negativeItems.length > 0 && <Card><div className="card-head"><div><div className="card-title">Отрицательные остатки</div></div></div><DataTable rows={d.negativeItems} rowKey={(r) => String(r.id)} columns={[{ key: 'n', header: 'Позиция', primary: true, render: (r) => r.name }, { key: 'q', header: 'Остаток', align: 'right', render: (r) => fmtNum(r.qty) }]} /></Card>}
      {d.expiring.length > 0 && <Card><div className="card-head"><div><div className="card-title">Сроки годности</div></div></div><DataTable rows={d.expiring} rowKey={(r) => String(r.id)} columns={[{ key: 'n', header: 'Позиция', primary: true, render: (r) => r.name }, { key: 'q', header: 'Остаток', align: 'right', render: (r) => fmtNum(r.qtyLeft) }, { key: 'e', header: 'Годен до', render: (r) => fmtDateTime(r.expiresAt) }]} /></Card>}
    </div>
  )
}

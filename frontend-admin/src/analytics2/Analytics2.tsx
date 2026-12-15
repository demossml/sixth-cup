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
import { ReceiptsPanel } from './ReceiptsPanel'
import { hBarOption, heatmapOption, hourlyOption, menuMatrixOption, paretoOption, revenueOption, staffingOption, withGoalLine } from './charts'
import { useReport } from './useReport'
import { DEFAULT_FILTERS, filtersFromSearch, filtersToQuery } from './types'
import type {
  AlertsResp, CustomersResp, Filters, Goals, HeatResp, HourlyResp, MarginResp, MenuMatrixResp, Meta, ProductsResp, QualityResp,
  SeriesResp, StoresResp, SummaryResp, CashSummaryResp, CashShiftRow, CashOpRow, CashAlertsResp, StaffingResp,
} from './types'

type Tab = 'overview' | 'menu' | 'guests' | 'stores' | 'cash' | 'stock' | 'quality'
const B = '/analytics/v2'
const TAB_ALIAS: Record<string, Tab> = { pulse: 'overview', overview: 'overview', menu: 'menu', margin: 'menu', customers: 'guests', guests: 'guests', stores: 'stores', cash: 'cash', stock: 'stock', quality: 'quality' }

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

  const stores = useReport<StoresResp>(`${B}/stores?${filtersToQuery({ ...f, stores: [], compare: 'none' })}`)
  const storeList = useMemo(() => (stores.data?.rows ?? []).map((r) => ({ uuid: r.uuid, name: r.name })), [stores.data])

  return (
    <div>
      <PageHeader title="Аналитика" subtitle="Данные из каждого чека кассы, время по часам точки · глубокая аналитика" />
      <FilterBar value={f} onChange={setF} stores={storeList} />
      <div style={{ height: 12 }} />
      <div className="an2-tabs">
        <Tabs<Tab>
          value={tab}
          onChange={setTab}
          items={[
            { key: 'overview', label: 'Обзор' },
            { key: 'menu', label: 'Меню и маржа' },
            { key: 'guests', label: 'Гости' },
            { key: 'stores', label: 'Точки' },
            { key: 'cash', label: 'Касса' },
            { key: 'stock', label: 'Склад' },
            { key: 'quality', label: 'Качество данных' },
          ]}
        />
      </div>
      <div style={{ height: 12 }} />
      {tab === 'overview' && <Pulse q={q} onGo={(next) => setTab(next)} />}
      {tab === 'menu' && <><MenuTab q={q} /><div style={{ height: 12 }} /><MarginTab q={q} /></>}
      {tab === 'guests' && <CustomersTab q={q} />}
      {tab === 'stores' && <StoresTab data={stores.data} error={stores.error} />}
      {tab === 'cash' && <CashTab q={q} />}
      {tab === 'stock' && <StockTab q={q} />}
      {tab === 'quality' && <QualityTab q={q} />}
    </div>
  )
}

/* ───────── Пульс ───────── */

function Pulse({ q, onGo }: { q: string; onGo: (t: Tab) => void }) {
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
    return goalDay ? withGoalLine(base, Math.round(goalDay) / 100, t.data.points) : base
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
            <Button variant="ghost" size="sm" onClick={() => onGo(x.tab as Tab)}>Открыть</Button>
          )}
        </Banner>
      ))}
      <div className="an2-kpi">
        {s.data.kpis.map((k) => <KpiCard key={k.key} k={k} meta={m} />)}
      </div>
      <Card>{opt ? <EChart option={opt} /> : <Spinner />}</Card>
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
      <Card>{hopt ? <EChart option={hopt} height={mobile ? 260 : 300} ariaLabel="Теплокарта выручки по дням и часам" /> : <Spinner />}</Card>
      <HourlySection q={q} />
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
  const bp = useBreakpoint()
  const mobile = bp === 'mobile'
  const opt = useMemo(() => (p.data ? paretoOption(p.data.rows) : null), [p.data])
  const rankOpt = useMemo(() => (p.data ? hBarOption(p.data.rows.slice(0, 12).map((r) => ({ name: r.name, value: r.revenue })), { money: true, label: 'Выручка', mobile }) : null), [p.data, mobile])
  const matrixOpt = useMemo(() => (m.data ? menuMatrixOption(m.data, mobile) : null), [m.data, mobile])
  if (p.error) return <ErrorBox message={p.error} onRetry={p.reload} />
  if (!p.data) return <Spinner />
  const rows = p.data.rows
  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      <ChartFrame title="Топ напитков по выручке" subtitle="Горизонтальный рейтинг · без поворота подписей" height={320} mobileHeight={240}>
        {rankOpt ? <EChart option={rankOpt} height={mobile ? 240 : 320} ariaLabel="Топ напитков по выручке" /> : <Spinner />}
      </ChartFrame>
      <ChartFrame title="Меню-инженерия" subtitle={`Порог по количеству ${m.data?.thresholds.qtyMedian ?? '—'} · по марже ${m.data?.thresholds.marginMedian ?? '—'}%`} height={360} mobileHeight={260}>
        {m.data && mobile ? (
          <div className="matrix-cards">
            {['star', 'plowhorse', 'puzzle', 'dog'].map((qkey) => {
              const label = qkey === 'star' ? 'Звёзды' : qkey === 'plowhorse' ? 'Лошадки' : qkey === 'puzzle' ? 'Загадки' : 'Собаки'
              const rows = (m.data?.rows ?? []).filter((r) => r.quadrant === qkey)
              return <div className="matrix-card" key={qkey}><b>{label} · {rows.length}</b><div>{rows.slice(0, 5).map((r) => <div key={r.key} className="matrix-row"><span className="truncate">{r.name}</span><span>{fmtNum(r.qty)} шт · {fmtPct(r.marginPct)}</span></div>)}</div></div>
            })}
          </div>
        ) : matrixOpt ? <EChart option={matrixOpt} height={360} ariaLabel="Матрица популярность и маржа" /> : m.error ? <ErrorBox message={m.error} onRetry={m.reload} /> : <Spinner />}
      </ChartFrame>
      <Card>{opt && <EChart option={opt} height={mobile ? 260 : 340} ariaLabel="Выручка по позициям меню" />}</Card>
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => downloadCsv(csvName('menu-abc'), ['Позиция', 'Группа', 'Шт', 'Выручка ₽', 'Доля %', 'ABC'], rows.map((r) => [r.name, r.category, r.qty, r.revenue / 100, r.share, r.abc]))}
        >
          Скачать CSV
        </Button>
      </div>
      <DataTable
        rows={rows}
        rowKey={(r) => r.key}
        columns={[
          { key: 'name', header: 'Позиция', primary: true, render: (r) => r.name },
          { key: 'cat', header: 'Группа', render: (r) => r.category },
          { key: 'qty', header: 'Шт', align: 'right', render: (r) => fmtNum(r.qty) },
          { key: 'rev', header: 'Выручка, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
          { key: 'share', header: 'Доля', align: 'right', hideOnPhone: true, render: (r) => fmtPct(r.share) },
          { key: 'abc', header: 'ABC', render: (r) => r.abc },
        ]}
      />
    </div>
  )
}

/* ───────── Прибыль (маржа) ───────── */

function MarginTab({ q }: { q: string }) {
  const m = useReport<MarginResp>(`${B}/margin?${q}&limit=200`)
  const bp = useBreakpoint()
  const opt = useMemo(
    () => (m.data ? hBarOption(m.data.rows.map((r) => ({ name: r.name, value: r.profit ?? 0 })), { money: true, label: 'Прибыль', mobile: bp === 'mobile' }) : null),
    [m.data, bp],
  )
  if (m.error) return <ErrorBox message={m.error} onRetry={m.reload} />
  if (!m.data) return <Spinner />
  const { totals, rows, rowsWithoutCost } = m.data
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
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>по техкартам склада</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Валовая прибыль</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtKop(totals.grossProfit)} ₽</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>выручка − себестоимость</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Маржинальность</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtPct(totals.marginPct)}</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>без постоянных расходов</div>
        </Card>
      </div>
      {totals.costCoveragePct != null && totals.costCoveragePct < 90 && (
        <Banner tone="warn">
          Себестоимость известна только для {totals.costCoveragePct}% выручки: {totals.rowsWithoutCost} позиций без техкарты.
          Маржа по ним не считается, чтобы не показывать ложные 100%.
        </Banner>
      )}
      <Card>{opt && <EChart option={opt} height={360} />}</Card>
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => downloadCsv(csvName('margin'), ['Позиция', 'Группа', 'Шт', 'Выручка ₽', 'Себестоимость ₽', 'Прибыль ₽', 'Маржа %', 'Наценка %'], rows.map((r) => [r.name, r.category, r.qty, r.revenue / 100, (r.cost ?? 0) / 100, (r.profit ?? 0) / 100, r.marginPct ?? '', r.markupPct ?? '']))}
        >
          Скачать CSV
        </Button>
      </div>
      <DataTable
        rows={rows}
        rowKey={(r) => r.key}
        columns={[
          { key: 'n', header: 'Позиция', primary: true, render: (r) => r.name },
          { key: 'q', header: 'Шт', align: 'right', render: (r) => fmtNum(r.qty) },
          { key: 'rev', header: 'Выручка, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
          { key: 'cost', header: 'Себест., ₽', align: 'right', hideOnPhone: true, render: (r) => (r.cost == null ? '—' : fmtKop(r.cost)) },
          { key: 'profit', header: 'Прибыль, ₽', align: 'right', render: (r) => (r.profit == null ? '—' : fmtKop(r.profit)) },
          { key: 'margin', header: 'Маржа', align: 'right', render: (r) => fmtPct(r.marginPct) },
        ]}
      />
      {rowsWithoutCost.length > 0 && (
        <Card>
          <b>Без техкарты — маржа не считается</b>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)', margin: '4px 0 10px' }}>
            Добавьте техкарту в разделе «Себестоимость», и эти позиции попадут в маржу автоматически.
          </div>
          <DataTable
            rows={rowsWithoutCost}
            rowKey={(r) => r.key}
            columns={[
              { key: 'n', header: 'Позиция', primary: true, render: (r) => r.name },
              { key: 'q', header: 'Шт', align: 'right', render: (r) => fmtNum(r.qty) },
              { key: 'rev', header: 'Выручка, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
            ]}
          />
        </Card>
      )}
    </div>
  )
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
        <Card>
          <b>Сколько раз приходят</b>
          {visitsOpt && <EChart option={visitsOpt} height={220} />}
        </Card>
        <Card>
          <b>Как давно были</b>
          {recencyOpt && <EChart option={recencyOpt} height={220} />}
        </Card>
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

function StoresTab({ data, error }: { data: StoresResp | null; error: string }) {
  if (error) return <ErrorBox message={error} />
  if (!data) return <Spinner />
  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => downloadCsv(csvName('stores'), ['Точка', 'Выручка ₽', 'Чеки', 'Средний чек ₽', 'Чашки'], data.rows.map((r) => [r.name, r.revenue / 100, r.checks, r.avgCheck / 100, r.cups]))}
        >
          Скачать CSV
        </Button>
      </div>
      <DataTable
        rows={data.rows}
        rowKey={(r) => r.uuid}
        columns={[
          { key: 'n', header: 'Точка', primary: true, render: (r) => r.name },
          { key: 'r', header: 'Выручка, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
          { key: 'c', header: 'Чеки', align: 'right', render: (r) => fmtNum(r.checks) },
          { key: 'a', header: 'Средний чек, ₽', align: 'right', render: (r) => fmtKop(r.avgCheck) },
          { key: 'u', header: 'Чашки', align: 'right', hideOnPhone: true, render: (r) => fmtNum(r.cups) },
        ]}
      />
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
      {x.missingReceipts > 0 && <Banner tone="warn">Не хватает {x.missingReceipts} чеков — запустите дозаполнение (POST /api/admin/analytics/v2/backfill) или импорт из Эвотор Cloud.</Banner>}
      {x.receiptsWithoutLines > 0 && <Banner tone="warn">У {x.receiptsWithoutLines} чеков нет позиций: отчёт по меню неполный.</Banner>}
      <Card>Выручка по картам лояльности: {fmtKop(x.cardRevenueKop)} ₽ из {fmtKop(x.totalSellRevenueKop)} ₽ ({fmtPct(x.cardSharePct)})</Card>
      {x.cardExceedsTotal && <Banner tone="bad">Выручка по картам больше общей выручки — проверьте масштаб денег точки.</Banner>}
      <Card>Первый чек: {fmtDateTime(x.firstAt)} · последний: {fmtDateTime(x.lastAt)} · граница дня: {x.dayStartHour}:00</Card>
      <ReceiptsPanel q={`${q}&type=PAYBACK`} title="Возвраты периода" />
    </div>
  )
}

/* ───────── Часы и пики ───────── */

function HourlySection({ q }: { q: string }) {
  const [metric, setMetric] = useState<'revenue' | 'checks' | 'cups' | 'avg_check'>('revenue')
  const h = useReport<HourlyResp>(`${B}/hourly?${q}&metric=${metric}`)
  const st = useReport<StaffingResp>(`${B}/staffing?${q}`)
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
        subtitle={`Сравнение: ${d.meta.compare?.mode === 'same_weekday_avg4' ? 'среднее 4 недель' : d.meta.compare ? 'прошлый период' : 'без сравнения'} · часы работы: ${d.openHoursSource}`}
        height={300}
        mobileHeight={220}
        table={<DataTable rows={d.hours} rowKey={(r) => String(r.hour)} columns={[
          { key: 'h', header: 'Час', render: (r) => `${r.hour}:00` },
          { key: 'v', header: 'Значение', align: 'right', render: (r) => metric === 'revenue' || metric === 'avg_check' ? fmtKop(r.revenueKop) : metric === 'cups' ? fmtNum(r.cups) : fmtNum(r.checks) },
          { key: 'ch', header: 'Чеки', align: 'right', hideOnPhone: true, render: (r) => fmtNum(r.checks) },
        ]} />}
      >
        {opt && <EChart option={opt} height={mobile ? 220 : 300} ariaLabel="Спрос по часам" />}
      </ChartFrame>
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
    </div>
  )
}

/* ───────── Касса и дисциплина ───────── */

function paymentName(method: string): string {
  return method === 'cash' ? 'Наличные' : method === 'card' ? 'Карта' : method === 'sbp' ? 'СБП' : method === 'other' ? 'Прочее' : 'Не указано'
}

function CashTab({ q }: { q: string }) {
  const summary = useReport<CashSummaryResp>(`${B}/cash/summary?${q}`)
  const shifts = useReport<{ meta: Meta; rows: CashShiftRow[] }>(`${B}/cash/shifts?${q}`)
  const payouts = useReport<{ meta: Meta; rows: CashOpRow[] }>(`${B}/cash/payouts?${q}`)
  const returns = useReport<{ meta: Meta; rows: CashOpRow[] }>(`${B}/cash/returns?${q}`)
  const alerts = useReport<CashAlertsResp>(`${B}/cash/alerts?${q}`)
  const { push } = useToast()
  if (summary.error) return <ErrorBox message={summary.error} onRetry={summary.reload} />
  if (!summary.data) return <Spinner />
  const s = summary.data
  const note = async (row: CashOpRow) => {
    const receiver = window.prompt('Кому выплачено?', row.receiver ?? '')
    if (receiver === null) return
    try {
      await api(`${B}/cash/ops/${encodeURIComponent(row.docId)}/note`, { method: 'PATCH', body: { storeUuid: row.storeUuid, receiver: receiver.trim() || null } })
      push('Пометка сохранена')
      payouts.reload()
    } catch (e) { push(e instanceof Error ? e.message : 'Ошибка сохранения', 'bad') }
  }
  return (
    <div className="cash-tab">
      {alerts.data?.rows.map((a, i) => <Banner key={i} tone={a.level === 'bad' ? 'bad' : a.level === 'warn' ? 'warn' : 'neutral'}><b>{a.title}.</b> {a.detail}</Banner>)}
      <div className="kpi-grid">
        <KpiTile label="Наличные" value={`${fmtKop(s.sales.cashKop)} ₽`} sub={`возвраты ${fmtKop(s.refunds.cashKop)} ₽`} />
        <KpiTile label="Безнал" value={`${fmtKop(s.sales.cardKop)} ₽`} sub={`карта+СБП+прочее: ${fmtKop(s.sales.cardKop + s.sales.otherKop)} ₽`} />
        <KpiTile label="Выплаты из кассы" value={`${fmtKop(s.cashOutcomeKop)} ₽`} sub={`внесения ${fmtKop(s.cashIncomeKop)} ₽`} />
        <KpiTile label="Смены" value={fmtNum(s.shifts.total)} sub={`открыто ${fmtNum(s.shifts.open)} · закрыто ${fmtNum(s.shifts.closed)}`} />
      </div>
      {s.unknownSharePct != null && s.unknownSharePct > 0 && <Banner tone="warn">Доля оплат без разбивки: {fmtPct(s.unknownSharePct)}. Проверьте парсинг PAYMENT-транзакций на точке.</Banner>}
      <Card>
        <div className="card-head"><div><div className="card-title">Смены</div><div className="card-sub">Открытие, закрытие, сотрудники, наличные и расхождения</div></div></div>
        {shifts.error ? <ErrorBox message={shifts.error} onRetry={shifts.reload} /> : !shifts.data ? <Spinner /> : (
          <DataTable
            rows={shifts.data.rows}
            rowKey={(r) => `${r.storeUuid}:${r.sessionId}`}
            columns={[
              { key: 's', header: 'Смена', primary: true, render: (r) => `${r.sessionNumber ?? '—'} · ${r.storeName}` },
              { key: 'o', header: 'Открыта', render: (r) => fmtDateTime(r.openedAt) },
              { key: 'c', header: 'Закрыта', render: (r) => fmtDateTime(r.closedAt) },
              { key: 'by', header: 'Сотрудник', render: (r) => r.closedByName ?? r.openedByName ?? '—' },
              { key: 'rev', header: 'Выручка', align: 'right', render: (r) => fmtKop(r.revenueKop) },
              { key: 'cash', header: 'Наличные', align: 'right', render: (r) => fmtKop(r.cashSalesKop) },
              { key: 'payout', header: 'Выплаты', align: 'right', hideOnPhone: true, render: (r) => fmtKop(r.cashOutcomeKop) },
              { key: 'disc', header: 'Расхождение', align: 'right', hideOnPhone: true, render: (r) => r.discrepancyKop == null ? '—' : fmtKop(r.discrepancyKop) },
            ]}
          />
        )}
      </Card>
      <Card>
        <div className="card-head"><div><div className="card-title">Выплаты</div><div className="card-sub">Кому, категория и сумма</div></div></div>
        {payouts.error ? <ErrorBox message={payouts.error} onRetry={payouts.reload} /> : !payouts.data ? <Spinner /> : (
          <DataTable
            rows={payouts.data.rows}
            rowKey={(r) => `${r.storeUuid}:${r.docId}`}
            columns={[
              { key: 'd', header: 'Дата', primary: true, render: (r) => fmtDateTime(r.occurredAt) },
              { key: 'r', header: 'Получатель', render: (r) => r.receiver ?? 'не указан' },
              { key: 'c', header: 'Категория', render: (r) => r.categoryName ?? '—' },
              { key: 'a', header: 'Сумма', align: 'right', render: (r) => fmtKop(Math.abs(r.totalKop)) },
              { key: 'n', header: 'Заметка', hideOnPhone: true, render: (r) => r.note ?? '—' },
              { key: 'e', header: '', render: (r) => <Button variant="ghost" size="sm" onClick={() => void note(r)}>Уточнить</Button> },
            ]}
          />
        )}
      </Card>
      <Card>
        <div className="card-head"><div><div className="card-title">Возвраты</div><div className="card-sub">PAYBACK и способ возврата</div></div></div>
        {returns.error ? <ErrorBox message={returns.error} onRetry={returns.reload} /> : !returns.data ? <Spinner /> : (
          <DataTable
            rows={returns.data.rows}
            rowKey={(r) => `${r.storeUuid}:${r.docId}`}
            columns={[
              { key: 'd', header: 'Дата', primary: true, render: (r) => fmtDateTime(r.occurredAt) },
              { key: 's', header: 'Смена', render: (r) => r.sessionNumber ?? '—' },
              { key: 'e', header: 'Сотрудник', render: (r) => r.employeeName ?? '—' },
              { key: 'a', header: 'Сумма', align: 'right', render: (r) => fmtKop(Math.abs(r.totalKop)) },
              { key: 'p', header: 'Оплата', render: (r) => r.payments?.map((p) => paymentName(p.method)).join(', ') || '—' },
            ]}
          />
        )}
      </Card>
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

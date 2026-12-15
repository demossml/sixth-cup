import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import { useSyncStores } from '../api/useStores'
import { ago, fmtDateTime, fmtKop, fmtNum, fmtPct } from '../lib/format'
import { Button, Banner, Card, DataTable, Drawer, ErrorBox, KpiTile, Skeleton, useToast } from '../ui/kit'
import { ChartFrame } from '../analytics2/ChartFrame'
import { EChart } from '../analytics2/EChart'
import { hourlyOption } from '../analytics2/charts'
import { useBreakpoint } from '../analytics2/useBreakpoint'
import type { LiveResp } from '../analytics2/types'

function todayLabel() {
  return new Date().toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })
}

const TAB_ROUTE: Record<string, string> = {
  pulse: 'overview', overview: 'overview', menu: 'menu', margin: 'menu', customers: 'guests', guests: 'guests',
  stores: 'stores', cash: 'cash', stock: 'stock', quality: 'quality',
}

export default function Today() {
  const [store, setStore] = useState('')
  const [polling, setPolling] = useState(false)
  const [hour, setHour] = useState<number | null>(null)
  const nav = useNavigate()
  const toast = useToast()
  const bp = useBreakpoint()
  const { stores } = useSyncStores()
  const params = new URLSearchParams()
  if (store) params.set('stores', store)
  const q = params.toString()
  const live = useApi<LiveResp>(`/analytics/v2/live?${q}`, { refreshMs: 30_000 })

  const poll = async () => {
    setPolling(true)
    try {
      await api('/evotor/poll', { method: 'POST' })
      toast.push('Опрос кассы запущен')
      live.reload()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка опроса', 'bad')
    } finally {
      setPolling(false)
    }
  }
  const openAnalytics = (tab = 'overview', extra = '') => {
    const p = new URLSearchParams({ preset: 'today', tab })
    if (store) p.set('stores', store)
    const target = `${p.toString()}${extra ? `&${extra}` : ''}`
    nav(`/analytics?${target}`)
  }
  const d = live.data
  const hOpt = useMemo(() => (d ? hourlyOption(d.hourly, { mobile: bp === 'mobile' }) : null), [d, bp])
  const hourRows = d?.hourly.hours ?? []

  return (
    <section className="view is-active" data-view="today">
      <div className="page-head">
        <div>
          <h1>Сегодня</h1>
          <p className="page-sub">{todayLabel()} · живой пульт смены: деньги, гости, касса и склад</p>
        </div>
        <div className="head-actions">
          <select className="btn btn-ghost" style={{ height: 35 }} value={store} onChange={(e) => setStore(e.target.value)} aria-label="Точка">
            <option value="">Все точки</option>
            {stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name ?? s.uuid.slice(0, 8)}</option>)}
          </select>
          <Button variant="ghost" size="sm" onClick={() => live.reload()}>Обновить</Button>
          <Button variant="primary" size="sm" loading={polling} onClick={() => void poll()}>Опросить кассу</Button>
          <Button variant="secondary" size="sm" onClick={() => openAnalytics()}>Открыть аналитику →</Button>
        </div>
      </div>

      {live.error && <ErrorBox message={live.error} onRetry={live.reload} />}
      {live.loading && !d && <div className="kpi-grid">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-24" />)}</div>}
      {d && (
        <>
          <div className="today-meta">
            <span>Обновлено {fmtDateTime(d.meta.asOf)}</span>
            <span>День точки: {d.meta.timezone}, граница {d.meta.dayStartHour}:00</span>
            {d.store && <span>Точка: {d.store.name ?? d.store.uuid.slice(0, 8)}</span>}
            <span>Покрытие чеков: {fmtPct(d.meta.coverage.coveragePct)}</span>
          </div>

          <div className="kpi-grid today-kpis">
            <KpiTile
              label="Выручка сегодня"
              value={`${fmtKop(d.today.revenueKop)} ₽`}
              sub={d.today.compareRevenueKop == null ? 'нет сравнения' : `${d.today.compareLabel}: ${fmtKop(d.today.revenueKop - d.today.compareRevenueKop)} ₽`}
            />
            <KpiTile
              label="Чеки / средний чек"
              value={fmtNum(d.today.checks)}
              sub={`средний чек ${fmtKop(d.today.avgCheckKop)} ₽ · ${fmtNum(d.today.items)} поз.`}
            />
            <KpiTile
              label="Валовая прибыль"
              value={d.today.marginPct == null ? '—' : `${fmtKop(d.today.grossProfitKop)} ₽`}
              sub={d.today.marginPct == null ? 'себестоимость неполная' : `маржа ${fmtPct(d.today.marginPct)} · покрытие ${fmtPct(d.today.costCoveragePct)}`}
              tone={d.today.marginPct == null ? 'warn' : 'ok'}
            />
            <KpiTile
              label="Гости / карта"
              value={fmtPct(d.guests.identifiedPct)}
              sub={`${fmtNum(d.guests.newCards)} новых · ${fmtNum(d.guests.returningCards)} вернувшихся`}
            />
            <KpiTile
              label="Очередь / предзаказы"
              value={fmtNum((d.queue?.activePreorders ?? 0) + (d.queue?.activeKitchen ?? 0))}
              sub={`просрочено: ${fmtNum(d.queue?.overdue ?? 0)}`}
              tone={(d.queue?.overdue ?? 0) > 0 ? 'bad' : 'neutral'}
            />
            <KpiTile
              label="Касса сейчас"
              value={d.cash.shift ? `Смена ${d.cash.shift.sessionNumber ?? '—'}` : 'Смена не открыта'}
              sub={`наличные ${fmtKop(d.cash.today.sales.cashKop)} ₽ · безнал ${fmtKop(d.cash.today.sales.cardKop + d.cash.today.sales.otherKop)} ₽`}
              tone={d.cash.alerts.length ? 'warn' : 'neutral'}
            />
          </div>

          <div className="today-alerts">
            {d.alerts.slice(0, 6).map((a, i) => (
              <Banner key={`${a.code}-${i}`} tone={a.level === 'bad' ? 'bad' : a.level === 'warn' ? 'warn' : 'neutral'}>
                <b>{a.title}.</b> {a.detail}{' '}
                <Button variant="ghost" size="sm" onClick={() => openAnalytics(TAB_ROUTE[a.tab ?? ''] ?? 'overview')}>Открыть</Button>
              </Banner>
            ))}
            {d.health.failedDocs > 0 && (
              <Banner tone="bad">Ошибок документов: {d.health.failedDocs} · очередь outbox: {d.health.outboxPending}. <Button variant="ghost" size="sm" onClick={() => nav('/operations')}>Операции</Button></Banner>
            )}
          </div>

          <div className="today-cols">
            <div className="today-main">
              <ChartFrame
                title="Выручка по часам"
                subtitle={`Пик: ${d.hourly.peakHours.map((h) => `${h}:00`).join(', ') || '—'} · простой: ${d.hourly.idleHours.map((h) => `${h}:00`).join(', ') || '—'} · обычно: ${d.hourly.meta.compare?.mode === 'same_weekday_avg4' ? 'среднее 4 недель' : 'сравнение'}`}
                height={300}
                mobileHeight={230}
                table={(
                  <DataTable
                    rows={hourRows}
                    rowKey={(r) => String(r.hour)}
                    columns={[
                      { key: 'h', header: 'Час', render: (r) => `${r.hour}:00` },
                      { key: 'rev', header: 'Выручка', align: 'right', render: (r) => fmtKop(r.revenueKop) },
                      { key: 'ch', header: 'Чеки', align: 'right', render: (r) => fmtNum(r.checks) },
                      { key: 'cups', header: 'Чашки', align: 'right', hideOnPhone: true, render: (r) => fmtNum(r.cups) },
                    ]}
                  />
                )}
              >
                {hOpt && <EChart option={hOpt} height={bp === 'mobile' ? 230 : 300} ariaLabel="Выручка по часам" onPointClick={(p) => { if (p.dataIndex != null) setHour(hourRows[p.dataIndex]?.hour ?? null) }} />}
              </ChartFrame>

              <div className="today-two">
                <Card>
                  <div className="card-head"><div><div className="card-title">Топ сегодня</div><div className="card-sub">Выручка и маржа</div></div><div className="right"><button className="card-link" onClick={() => openAnalytics('menu')}>Меню →</button></div></div>
                  <div className="today-list">
                    {d.topProducts.length === 0 && <div className="muted">Нет продаж за сегодня</div>}
                    {d.topProducts.map((p) => (
                      <div className="today-row" key={p.key}>
                        <span className="truncate">{p.name}</span>
                        <span className="mono">{fmtKop(p.revenueKop)} ₽ · {fmtNum(p.qty)} шт</span>
                      </div>
                    ))}
                  </div>
                </Card>
                <Card>
                  <div className="card-head"><div><div className="card-title">Склад сейчас</div><div className="card-sub">Остатки и сигналы</div></div><div className="right"><button className="card-link" onClick={() => openAnalytics('stock')}>Склад →</button></div></div>
                  {!d.stock ? <div className="muted">Склад не настроен</div> : (
                    <div className="today-list">
                      <div className="today-row"><span>Дефицит</span><b>{fmtNum(d.stock.lowCount)}</b></div>
                      <div className="today-row"><span>Отрицательные остатки</span><b>{fmtNum(d.stock.negativeCount)}</b></div>
                      <div className="today-row"><span>Истекает скоро</span><b>{fmtNum(d.stock.expiringCount)}</b></div>
                      <div className="today-row"><span>Ошибки списания 24ч</span><b>{fmtNum(d.stock.writeoffFailed24h)}</b></div>
                    </div>
                  )}
                </Card>
              </div>
            </div>

            <aside className="today-side">
              <Card>
                <div className="card-head"><div><div className="card-title">Касса и дисциплина</div><div className="card-sub">{d.cash.shift ? `Смена ${d.cash.shift.sessionNumber ?? '—'} · ${d.cash.shift.openedByName ?? 'сотрудник не указан'}` : 'Смена не открыта'}</div></div><div className="right"><button className="card-link" onClick={() => openAnalytics('cash')}>Касса →</button></div></div>
                <div className="today-list">
                  <div className="today-row"><span>Наличные</span><b>{fmtKop(d.cash.today.sales.cashKop)} ₽</b></div>
                  <div className="today-row"><span>Безнал / прочее</span><b>{fmtKop(d.cash.today.sales.cardKop + d.cash.today.sales.otherKop)} ₽</b></div>
                  <div className="today-row"><span>Возвраты</span><b>{fmtKop(d.cash.today.refunds.totalKop)} ₽</b></div>
                  <div className="today-row"><span>Выплаты</span><b>{fmtKop(d.cash.today.cashOutcomeKop)} ₽</b></div>
                  <div className="today-row"><span>Остаток при закрытии</span><b>{d.cash.shift?.cashCloseKop == null ? '—' : `${fmtKop(d.cash.shift.cashCloseKop)} ₽`}</b></div>
                  {d.cash.today.unknownSharePct != null && d.cash.today.unknownSharePct > 0 && <div className="today-row warn"><span>Оплата без разбивки</span><b>{fmtPct(d.cash.today.unknownSharePct)}</b></div>}
                </div>
              </Card>
              <Card>
                <div className="card-head"><div><div className="card-title">Последние операции</div><div className="card-sub">Касса и выплаты</div></div></div>
                <div className="today-list">
                  {d.lastOps.length === 0 && <div className="muted">Операций пока нет</div>}
                  {d.lastOps.map((o) => (
                    <div className="today-row" key={o.docId}>
                      <span className="truncate">{o.type === 'CASH_OUTCOME' ? `Выплата ${o.receiver ?? ''}` : o.type === 'PAYBACK' ? 'Возврат' : o.type === 'SELL' ? 'Продажа' : o.type}</span>
                      <span className="mono">{fmtKop(Math.abs(o.totalKop))} ₽ · {new Date(o.occurredAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  ))}
                </div>
              </Card>
              <Card>
                <div className="card-head"><div><div className="card-title">Требует внимания</div><div className="card-sub">{d.alerts.length ? `${d.alerts.length} сигнал(ов)` : 'Всё спокойно'}</div></div></div>
                <div className="today-list">
                  {d.alerts.length === 0 && <div className="muted">Критичных сигналов нет</div>}
                  {d.alerts.slice(0, 6).map((a, i) => <div className="today-row" key={i}><span>{a.title}</span><Button variant="ghost" size="sm" onClick={() => openAnalytics(TAB_ROUTE[a.tab ?? ''] ?? 'overview')}>→</Button></div>)}
                </div>
              </Card>
            </aside>
          </div>

          <Drawer open={hour != null} onClose={() => setHour(null)} title={hour == null ? 'Час' : `Час ${hour}:00`}>
            {hour != null && (() => {
              const cur = d.hourly.hours.find((x) => x.hour === hour)
              const cmp = d.hourly.compareHours?.find((x) => x.hour === hour)
              return (
                <div className="today-hour-detail">
                  <div className="today-row"><span>Выручка</span><b>{fmtKop(cur?.revenueKop)} ₽</b></div>
                  <div className="today-row"><span>Чеки</span><b>{fmtNum(cur?.checks)}</b></div>
                  <div className="today-row"><span>Средний чек</span><b>{fmtKop(cur?.avgCheckKop)} ₽</b></div>
                  <div className="today-row"><span>Чашки</span><b>{fmtNum(cur?.cups)}</b></div>
                  {cmp && <div className="today-row"><span>Обычно в этот час</span><b>{fmtKop(cmp.revenueKop)} ₽</b></div>}
                  <Button variant="secondary" size="sm" onClick={() => { setHour(null); openAnalytics('overview', `hour=${hour}`) }}>Открыть в аналитике →</Button>
                </div>
              )
            })()}
          </Drawer>
        </>
      )}
    </section>
  )
}

import { Fragment, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, download } from '../api/client'
import { useApi } from '../api/useApi'
import { Badge, Button, Card, ErrorBox, Input, KpiTile, Select, Spinner, useToast } from '../ui/kit'
import { useBreakpoint } from '../analytics2/useBreakpoint'
import PeriodCloseDialog from './PeriodCloseDialog'
import ReopenDialog from './ReopenDialog'
import PeriodHistory from './PeriodHistory'
import ConfirmDialog from './ConfirmDialog'
import type { Me, PeriodListResp } from './types'

export type PayrollPeriod = '1' | '2' | 'all'
type RateSegment = { from: string; to: string; hourlyRateKop: number }
type PayrollDay = { day: string; plannedMinutes: number; rawMinutes: number; effectiveMinutes: number; hourlyRateKop: number | null; amountKop: number | null; match: string; warnings: string[] }
type PayrollDeduction = { id: number; kind: string; amountKop: number; reason: string; basisDoc?: string | null; businessDate: string; targetPeriodKey: string; warnings?: string[] }
type PayrollRow = {
  staffId: number; employeeName: string; role: string; plannedMinutes: number; rawActualMinutes: number;
  overrideMinutes: number; effectiveMinutes: number; hourlyRateKop: number | null; amountKop: number | null;
  grossAmountKop?: number | null; deductionsKop?: number; netAmountKop?: number | null;
  deductions?: PayrollDeduction[]; days?: PayrollDay[]; rateSegments?: RateSegment[]; warnings: string[];
}
type PayrollResp = {
  storeUuid: string; month: string; period: string; periodKey: string; periodStart: string; periodEnd: string;
  status: string; revision?: number; fromSnapshot?: boolean; approvedAt: number | null;
  rows: PayrollRow[]; totals: { plannedMinutes: number; rawActualMinutes: number; effectiveMinutes: number; amountKop: number | null; grossAmountKop?: number | null; deductionsKop?: number; netAmountKop?: number | null }
}
const STATUS_LABEL: Record<string, string> = { draft: 'Черновик', reopened: 'Открыт для правок', closed: 'Закрыт', posted: 'Проведён', approved: 'Закрыт' }
const STATUS_TONE: Record<string, 'ok' | 'warn' | 'brand' | 'neutral'> = { draft: 'brand', reopened: 'brand', closed: 'warn', posted: 'ok', approved: 'warn' }
const hours = (m: number) => (m / 60).toLocaleString('ru-RU', { maximumFractionDigits: 2 })
const rub = (kop: number | null | undefined) => kop == null ? '—' : `${(kop / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽`
const rateText = (kop: number | null | undefined) => kop == null ? '—' : `${(kop / 100).toLocaleString('ru-RU')} ₽/ч`
const kindOf = (period: PayrollPeriod): 'half_1' | 'half_2' | 'month' => period === '1' ? 'half_1' : period === '2' ? 'half_2' : 'month'
const periodKeyOf = (month: string, period: PayrollPeriod) => period === '1' ? `${month}-1` : period === '2' ? `${month}-2` : month

function RowDetails({ row }: { row: PayrollRow }) {
  return (
    <div style={{ display: 'grid', gap: 10, padding: '4px 2px 10px', fontSize: 12 }}>
      {(row.warnings?.length ?? 0) > 0 && <div style={{ color: '#9a6700' }}>{row.warnings.join(' · ')}</div>}
      <div>
        <div style={{ fontWeight: 700, marginBottom: 4 }}>По дням</div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 620 }}>
            <thead><tr>{['День', 'План', 'Факт Эвотор', 'В расчёте', 'Ставка', 'Сумма', 'Статус'].map((h) => <th key={h} style={{ textAlign: h === 'День' || h === 'Статус' ? 'left' : 'right', padding: '4px 8px', color: 'var(--c-fg-secondary)' }}>{h}</th>)}</tr></thead>
            <tbody>{(row.days ?? []).map((d) => (
              <tr key={d.day} style={{ borderTop: '1px solid var(--c-line, #e3e5ea)' }}>
                <td style={{ padding: '4px 8px' }}>{d.day.slice(8, 10)}.{d.day.slice(5, 7)}</td>
                <td style={{ padding: '4px 8px', textAlign: 'right' }}>{hours(d.plannedMinutes)}</td>
                <td style={{ padding: '4px 8px', textAlign: 'right' }}>{hours(d.rawMinutes)}</td>
                <td style={{ padding: '4px 8px', textAlign: 'right' }}><b>{hours(d.effectiveMinutes)}</b></td>
                <td style={{ padding: '4px 8px', textAlign: 'right' }}>{rateText(d.hourlyRateKop)}</td>
                <td style={{ padding: '4px 8px', textAlign: 'right' }}>{rub(d.amountKop)}</td>
                <td style={{ padding: '4px 8px', color: 'var(--c-fg-secondary)' }}>{[...(d.warnings ?? []), d.match && d.match !== 'ok' ? d.match : ''].filter(Boolean).join(' · ') || '—'}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>
      {(row.rateSegments?.length ?? 0) > 0 && (
        <div><b>Ставки:</b> {(row.rateSegments ?? []).map((s) => `${s.from.slice(8, 10)}–${s.to.slice(8, 10)}: ${rateText(s.hourlyRateKop)}`).join(' · ')}</div>
      )}
      {(row.deductions?.length ?? 0) > 0 && (
        <div>
          <b>Удержания:</b>
          <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>{row.deductions!.map((d) => <li key={d.id}>{d.kind} · {rub(d.amountKop)} · {d.reason}{d.warnings?.length ? ` (${d.warnings.join(', ')})` : ''}</li>)}</ul>
        </div>
      )}
    </div>
  )
}

export default function TimesheetPayrollTab({ storeUuid, month, period, onPeriodChange }: {
  storeUuid: string; month: string; period: PayrollPeriod; onPeriodChange: (p: PayrollPeriod) => void
}) {
  const { push } = useToast()
  const nav = useNavigate()
  const bp = useBreakpoint()
  const mobile = bp === 'mobile'
  const meApi = useApi<Me>('/me')
  const path = storeUuid ? `/payroll?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}&period=${period}` : null
  const payroll = useApi<PayrollResp>(path)
  const periodsApi = useApi<PeriodListResp>(storeUuid ? `/timesheet/periods?storeUuid=${encodeURIComponent(storeUuid)}&year=${month.slice(0, 4)}` : null)
  const [busy, setBusy] = useState('')
  const [closeOpen, setCloseOpen] = useState(false)
  const [reopenOpen, setReopenOpen] = useState(false)
  const [historyId, setHistoryId] = useState<number | null>(null)
  const [confirmCloseMonth, setConfirmCloseMonth] = useState(false)
  const [query, setQuery] = useState('')
  const [rowFilter, setRowFilter] = useState<'all' | 'amount' | 'warn'>('all')
  const [sortBy, setSortBy] = useState<'name' | 'gross' | 'hours' | 'net'>('name')
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  useEffect(() => { setExpanded(new Set()) }, [period, month, storeUuid])

  const me = meApi.data
  const canClose = me ? (me.canClose ?? (me.role === 'owner' || me.role === 'manager')) : true
  const canPost = me ? (me.canPost ?? (me.role === 'owner' || me.role === 'manager')) : true
  const canReopen = me ? (me.canReopen ?? (me.role === 'owner' || me.role === 'manager')) : true
  const pRow = useMemo(() => (periodsApi.data?.periods ?? []).find((p) => p.periodKey === periodKeyOf(month, period)), [periodsApi.data, month, period])
  const h1 = (periodsApi.data?.periods ?? []).find((p) => p.periodKey === `${month}-1`)
  const h2 = (periodsApi.data?.periods ?? []).find((p) => p.periodKey === `${month}-2`)
  const status = payroll.data?.status ?? pRow?.status ?? 'draft'
  const locked = ['closed', 'posted'].includes(status)
  const rollupReady = period === 'all' && Boolean(h1 && h2 && ['closed', 'posted'].includes(h1.status) && ['closed', 'posted'].includes(h2.status) && !['closed', 'posted'].includes(status))
  const canReopenThis = Boolean(pRow && canReopen && (status === 'posted' ? (me?.canReopenPosted ?? me?.role === 'owner') : true))
  const reloadAll = () => { payroll.reload(); periodsApi.reload() }

  const closeMonthUnchanged = async () => {
    if (!storeUuid) return
    setBusy('close-month')
    try { await api('/timesheet/periods/close-month', { method: 'POST', body: { storeUuid, month } }); push('Месяц закрыт без изменений'); setConfirmCloseMonth(false); reloadAll() }
    catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }
  const post = async () => {
    if (!pRow) return
    setBusy('post')
    try { await api(`/timesheet/periods/${pRow.id}/post`, { method: 'POST', body: { format: 'xlsx' } }); push('Проводка создана'); reloadAll() }
    catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }
  const exportFile = (format: 'xlsx' | 'csv' | 'json' | 't13') => {
    if (pRow && locked) { void download(`/timesheet/periods/${pRow.id}/export?format=${format}`, `payroll-${pRow.periodKey}.${format}`); return }
    if (format === 'csv') void download(`/payroll?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}&period=${period}&format=csv`, `payroll-${month}-${period}.csv`)
    else push('XLSX/Т-13 доступны после закрытия периода')
  }

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = (payroll.data?.rows ?? []).filter((r) => {
      if (q && !r.employeeName.toLowerCase().includes(q)) return false
      if (rowFilter === 'amount' && !(r.effectiveMinutes > 0)) return false
      if (rowFilter === 'warn' && !(r.warnings?.length > 0)) return false
      return true
    })
    const val = (r: PayrollRow) => sortBy === 'gross' ? (r.grossAmountKop ?? r.amountKop ?? 0) : sortBy === 'hours' ? r.effectiveMinutes : sortBy === 'net' ? (r.netAmountKop ?? -1) : 0
    return [...filtered].sort((a, b) => sortBy === 'name' ? a.employeeName.localeCompare(b.employeeName, 'ru') : val(b) - val(a))
  }, [payroll.data, query, rowFilter, sortBy])
  const toggle = (id: number) => setExpanded((cur) => { const n = new Set(cur); n.has(id) ? n.delete(id) : n.add(id); return n })

  if (!storeUuid) return <Card><div className="muted">Выберите точку</div></Card>
  if (payroll.loading && !payroll.data) return <Card><Spinner /></Card>
  if (payroll.error) return <ErrorBox message={payroll.error} onRetry={payroll.reload} />
  if (!payroll.data) return null
  const data = payroll.data
  const gross = data.totals.grossAmountKop ?? data.totals.amountKop
  const net = data.totals.netAmountKop ?? data.totals.amountKop
  const warnCount = data.rows.filter((r) => (r.warnings?.length ?? 0) > 0).length
  const paidCount = data.rows.filter((r) => r.effectiveMinutes > 0).length

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div className="ts-toolbar" style={{ marginBottom: 0 }}>
        <div className="ts-seg" role="group" aria-label="Период зарплаты">
          {([['1', '1–15'], ['2', '16–конец'], ['all', 'Весь месяц']] as const).map(([k, label]) => (
            <button key={k} type="button" className={period === k ? 'on' : ''} onClick={() => onPeriodChange(k)}>{label}</button>
          ))}
        </div>
        <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{STATUS_LABEL[status] ?? status}{pRow?.revision ? ` · рев. ${pRow.revision}` : ''}</Badge>
        {data.fromSnapshot && <Badge tone="neutral">снимок</Badge>}
        <span style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>{data.periodStart} – {data.periodEnd}</span>
        <div className="grow" />
        <Button size="sm" variant="secondary" onClick={() => nav('/timesheet/settings')}>Ставки и удержания</Button>
        <Button size="sm" variant="secondary" disabled={!storeUuid} onClick={() => exportFile('csv')}>CSV</Button>
        <Button size="sm" variant="secondary" disabled={!storeUuid} onClick={() => exportFile('xlsx')}>XLSX</Button>
        {!locked && canClose && rollupReady && <Button size="sm" loading={busy === 'close-month'} onClick={() => setConfirmCloseMonth(true)}>Закрыть месяц без изменений</Button>}
        {!locked && canClose && !rollupReady && <Button size="sm" loading={busy === 'close'} onClick={() => setCloseOpen(true)}>Закрыть период…</Button>}
        {status === 'closed' && canPost && <Button size="sm" loading={busy === 'post'} onClick={() => void post()}>Провести</Button>}
        {locked && pRow && <Button size="sm" variant="secondary" onClick={() => setHistoryId(pRow.id)}>История</Button>}
        {canReopenThis && pRow && <Button size="sm" variant="danger" onClick={() => setReopenOpen(true)}>Открыть для исправления…</Button>}
      </div>

      <div className="kpi-grid" style={{ gridTemplateColumns: mobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(5, minmax(0, 1fr))' }}>
        <KpiTile label="Начислено" value={rub(gross)} />
        <KpiTile label="Удержано" value={rub(data.totals.deductionsKop ?? 0)} />
        <KpiTile label="К выплате" value={rub(net)} tone={net == null ? 'warn' : 'ok'} />
        <KpiTile label="Часы в расчёте" value={`${hours(data.totals.effectiveMinutes)} ч`} sub={`план ${hours(data.totals.plannedMinutes)} ч`} />
        <KpiTile label="Сотрудники / сигналы" value={`${paidCount} / ${warnCount}`} sub={warnCount ? 'есть предупреждения' : 'расчёт полный'} tone={warnCount ? 'warn' : 'neutral'} />
      </div>

      {warnCount > 0 && <div style={{ fontSize: 12, color: '#9a6700' }}>Предупреждений: {warnCount}. Проверьте ставки, открытые смены и удержания в строках сотрудников.</div>}

      <div className="an2-filters" style={{ gap: 8 }}>
        <Input aria-label="Поиск сотрудника" placeholder="Поиск сотрудника" value={query} onChange={(e) => setQuery(e.target.value)} style={{ maxWidth: 240 }} />
        <Select aria-label="Фильтр сотрудников" value={rowFilter} onChange={(e) => setRowFilter(e.target.value as typeof rowFilter)}>
          <option value="all">Все сотрудники</option>
          <option value="amount">С начислением</option>
          <option value="warn">С предупреждениями</option>
        </Select>
        <Select aria-label="Сортировка" value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)}>
          <option value="name">По имени</option>
          <option value="gross">По начислению</option>
          <option value="hours">По часам</option>
          <option value="net">По выплате</option>
        </Select>
      </div>

      {rows.length === 0 ? (
        <Card><div className="muted">За выбранный период нет данных для зарплаты.</div></Card>
      ) : mobile ? (
        <div style={{ display: 'grid', gap: 8 }}>
          {rows.map((r) => {
            const open = expanded.has(r.staffId)
            return (
              <Card key={r.staffId}>
                <button type="button" onClick={() => toggle(r.staffId)} style={{ width: '100%', background: 'none', border: 0, padding: 0, textAlign: 'left', cursor: 'pointer' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <div><b>{r.employeeName}</b><div style={{ fontSize: 11, color: 'var(--c-fg-secondary)' }}>{r.role}</div></div>
                    <div style={{ textAlign: 'right' }}><b>{rub(r.netAmountKop ?? r.amountKop)}</b><div style={{ fontSize: 11, color: 'var(--c-fg-secondary)' }}>{hours(r.effectiveMinutes)} ч</div></div>
                  </div>
                  <div style={{ marginTop: 6, fontSize: 11, color: 'var(--c-fg-secondary)' }}>Начислено {rub(r.grossAmountKop ?? r.amountKop)} · удержано {rub(r.deductionsKop ?? 0)} · ставка {rateText(r.hourlyRateKop)}</div>
                  {(r.warnings?.length ?? 0) > 0 && <div style={{ marginTop: 4, fontSize: 11, color: '#9a6700' }}>{r.warnings.join(' · ')}</div>}
                </button>
                {open && <div style={{ borderTop: '1px solid var(--c-line, #e3e5ea)', marginTop: 8 }}><RowDetails row={r} /></div>}
              </Card>
            )
          })}
        </div>
      ) : (
        <Card pad={false} className="overflow-auto">
          <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12, minWidth: 760 }}>
            <thead><tr>
              {['Сотрудник', 'План', 'Факт', 'В расчёте', 'Ставка', 'Начислено', 'Удержания', 'К выплате', 'Сигналы'].map((h) => <th key={h} style={{ textAlign: h === 'Сотрудник' ? 'left' : 'right', padding: '9px 10px', color: 'var(--c-fg-secondary)' }}>{h}</th>)}
            </tr></thead>
            <tbody>
              {rows.map((r) => {
                const open = expanded.has(r.staffId)
                return (
                  <Fragment key={r.staffId}>
                    <tr onClick={() => toggle(r.staffId)} style={{ borderTop: '1px solid var(--c-line, #e3e5ea)', cursor: 'pointer' }}>
                      <td style={{ padding: '8px 10px' }}>{open ? '▾' : '▸'} <b>{r.employeeName}</b><div style={{ fontSize: 11, color: 'var(--c-fg-secondary)' }}>{r.role}</div></td>
                      <td style={{ padding: '8px 10px', textAlign: 'right' }}>{hours(r.plannedMinutes)}</td>
                      <td style={{ padding: '8px 10px', textAlign: 'right' }}>{hours(r.rawActualMinutes)}</td>
                      <td style={{ padding: '8px 10px', textAlign: 'right' }}><b>{hours(r.effectiveMinutes)}</b></td>
                      <td style={{ padding: '8px 10px', textAlign: 'right' }}>{rateText(r.hourlyRateKop)}</td>
                      <td style={{ padding: '8px 10px', textAlign: 'right' }}>{rub(r.grossAmountKop ?? r.amountKop)}</td>
                      <td style={{ padding: '8px 10px', textAlign: 'right' }}>{r.deductions?.length ? rub(r.deductionsKop ?? 0) : '—'}</td>
                      <td style={{ padding: '8px 10px', textAlign: 'right' }}><b>{rub(r.netAmountKop ?? r.amountKop)}</b></td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', color: (r.warnings?.length ?? 0) ? '#9a6700' : 'var(--c-fg-secondary)' }}>{r.warnings?.join('; ') || '—'}</td>
                    </tr>
                    {open && <tr><td colSpan={9} style={{ padding: '0 10px 10px', background: '#fafbfc' }}><RowDetails row={r} /></td></tr>}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </Card>
      )}

      {storeUuid && <PeriodCloseDialog open={closeOpen} storeUuid={storeUuid} month={month} initialKind={kindOf(period)} onClose={() => setCloseOpen(false)} onDone={() => { reloadAll(); push('Период закрыт') }} />}
      <ReopenDialog open={reopenOpen} periodId={pRow?.id ?? null} periodKey={pRow?.periodKey ?? periodKeyOf(month, period)} posted={status === 'posted'} onClose={() => setReopenOpen(false)} onDone={() => { reloadAll(); push('Период открыт для исправления') }} />
      <PeriodHistory open={historyId != null} periodId={historyId} onClose={() => setHistoryId(null)} />
      <ConfirmDialog
        open={confirmCloseMonth}
        title="Закрыть месяц без изменений?"
        text={`Будут использованы закрытые половины месяца ${month}; новая выплата не создаётся.`}
        confirmLabel="Закрыть месяц"
        busy={busy === 'close-month'}
        onClose={() => setConfirmCloseMonth(false)}
        onConfirm={() => closeMonthUnchanged()}
      />
    </div>
  )
}

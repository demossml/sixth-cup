import { useEffect, useMemo, useState } from 'react'
import { api, download } from '../api/client'
import { useApi } from '../api/useApi'
import { Badge, Button, Card, ErrorBox, Field, Input, PageHeader, Select, Spinner, useToast } from '../ui/kit'
import PeriodCloseDialog from '../timesheet/PeriodCloseDialog'
import ReopenDialog from '../timesheet/ReopenDialog'
import PeriodHistory from '../timesheet/PeriodHistory'
import type { Me, PeriodListResp } from '../timesheet/types'

type StoreRow = { uuid: string; name: string }
type RateRow = { id: number; staffId: number; employeeName: string | null; hourlyRateKop: number; effectiveFrom: string; effectiveTo: string | null }
type PayrollRow = { staffId: number; employeeName: string; role: string; plannedMinutes: number; rawActualMinutes: number; overrideMinutes: number; effectiveMinutes: number; hourlyRateKop: number | null; amountKop: number | null; warnings: string[] }
type PayrollResp = {
  storeUuid: string; month: string; period: string; periodKey: string; periodStart: string; periodEnd: string;
  status: string; revision?: number; fromSnapshot?: boolean; approvedAt: number | null;
  rows: PayrollRow[]; totals: { plannedMinutes: number; rawActualMinutes: number; effectiveMinutes: number; amountKop: number | null }
}
const STATUS_LABEL: Record<string, string> = { draft: 'Черновик', reopened: 'Открыт для правок', closed: 'Закрыт', posted: 'Проведён', approved: 'Закрыт' }
const STATUS_TONE: Record<string, 'ok' | 'warn' | 'brand' | 'neutral'> = { draft: 'brand', reopened: 'brand', closed: 'warn', posted: 'ok', approved: 'warn' }
function hours(m: number) { return (m / 60).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) }
function rub(kop: number | null | undefined) { return kop == null ? '—' : (kop / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₽' }
function kindOf(period: '1' | '2' | 'all'): 'half_1' | 'half_2' | 'month' { return period === '1' ? 'half_1' : period === '2' ? 'half_2' : 'month' }
function periodKeyOf(month: string, period: '1' | '2' | 'all') { return period === '1' ? `${month}-1` : period === '2' ? `${month}-2` : month }

export default function Payroll() {
  const { push } = useToast()
  const storesApi = useApi<{ stores: StoreRow[] }>('/evotor/stores')
  const meApi = useApi<Me>('/me')
  const storeList = storesApi.data?.stores ?? []
  const [storeUuid, setStoreUuid] = useState('')
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7))
  const [period, setPeriod] = useState<'1' | '2' | 'all'>('1')
  const [busy, setBusy] = useState('')
  const [closeOpen, setCloseOpen] = useState(false)
  const [reopenOpen, setReopenOpen] = useState(false)
  const [historyId, setHistoryId] = useState<number | null>(null)
  const [rateStaffId, setRateStaffId] = useState('')
  const [rateRub, setRateRub] = useState('')
  const [rateFrom, setRateFrom] = useState(() => new Date().toISOString().slice(0, 10))

  useEffect(() => { if (!storeUuid && storeList.length) setStoreUuid(storeList[0].uuid) }, [storeList, storeUuid])
  const path = storeUuid ? `/payroll?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}&period=${period}` : null
  const payroll = useApi<PayrollResp>(path)
  const tsMeta = useApi<{ employees: Array<{ id: number; name: string }> }>(storeUuid ? `/timesheet?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}&kind=month` : null)
  const ratesApi = useApi<{ rates: RateRow[] }>(storeUuid ? `/pay-rates?storeUuid=${encodeURIComponent(storeUuid)}` : null)
  const periodsApi = useApi<PeriodListResp>(storeUuid ? `/timesheet/periods?storeUuid=${encodeURIComponent(storeUuid)}&year=${month.slice(0, 4)}` : null)
  const me = meApi.data
  const canClose = me ? (me.canClose ?? (me.role === 'owner' || me.role === 'manager')) : true
  const canPost = me ? (me.canPost ?? (me.role === 'owner' || me.role === 'manager')) : true
  const canReopen = me ? (me.canReopen ?? (me.role === 'owner' || me.role === 'manager')) : true
  const staff = tsMeta.data?.employees ?? []
  const pRow = useMemo(() => (periodsApi.data?.periods ?? []).find((p) => p.periodKey === periodKeyOf(month, period)), [periodsApi.data, month, period])
  const status = payroll.data?.status ?? pRow?.status ?? 'draft'
  const locked = ['closed', 'posted'].includes(status)
  const canReopenThis = Boolean(pRow && canReopen && (status === 'posted' ? (me?.canReopenPosted ?? me?.role === 'owner') : true))

  const reloadAll = () => { payroll.reload(); periodsApi.reload(); ratesApi.reload() }
  const post = async () => {
    if (!pRow) return
    setBusy('post')
    try { await api(`/timesheet/periods/${pRow.id}/post`, { method: 'POST', body: { format: 'xlsx' } }); push('Проводка создана'); reloadAll() }
    catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }
  const saveRate = async () => {
    if (!storeUuid || !rateStaffId || !rateRub) return
    setBusy('rate')
    try {
      await api(`/staff/${rateStaffId}/pay-rate`, { method: 'PUT', body: { storeUuid, hourlyRateKop: Math.round(Number(rateRub.replace(',', '.')) * 100), effectiveFrom: rateFrom } })
      push('Ставка сохранена'); setRateRub(''); ratesApi.reload(); payroll.reload()
    } catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }
  const exportFile = (format: 'xlsx' | 'csv' | 'json' | 't13') => {
    if (pRow && locked) { void download(`/timesheet/periods/${pRow.id}/export?format=${format}`, `payroll-${pRow.periodKey}.${format}`); return }
    if (format === 'csv') void download(`/payroll?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}&period=${period}&format=csv`, `payroll-${month}-${period}.csv`)
    else push('XLSX/Т-13 доступны после закрытия периода')
  }

  return (
    <section className="view is-active" data-view="payroll">
      <PageHeader
        title="Зарплата"
        subtitle="Расчёт за 1–15 и 16–конец месяца по эффективным фактическим часам и часовой ставке."
        actions={(
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Button size="sm" variant="secondary" disabled={!storeUuid} onClick={() => exportFile('csv')}>CSV</Button>
            <Button size="sm" variant="secondary" disabled={!storeUuid} onClick={() => exportFile('xlsx')}>XLSX</Button>
            <Button size="sm" variant="secondary" disabled={!storeUuid} onClick={() => exportFile('t13')}>Т-13</Button>
          </div>
        )}
      />
      <div className="an2-filters" style={{ marginBottom: 12 }}>
        <Select aria-label="Точка" value={storeUuid} onChange={(e) => setStoreUuid(e.target.value)}>
          <option value="">Выберите точку</option>
          {storeList.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}
        </Select>
        <Input aria-label="Месяц" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        <Select aria-label="Период" value={period} onChange={(e) => setPeriod(e.target.value as typeof period)}>
          <option value="1">1–15</option>
          <option value="2">16–конец месяца</option>
          <option value="all">Весь месяц</option>
        </Select>
      </div>
      {storesApi.error && <ErrorBox message={storesApi.error} onRetry={storesApi.reload} />}
      {storeUuid && payroll.loading && !payroll.data && <Spinner />}
      {storeUuid && payroll.error && <ErrorBox message={payroll.error} onRetry={payroll.reload} />}
      {payroll.data && (
        <>
          <Card className="mb-3">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span>Период: <b>{payroll.data.periodStart} – {payroll.data.periodEnd}</b></span>
              <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{STATUS_LABEL[status] ?? status}{pRow?.revision ? ` · рев. ${pRow.revision}` : ''}</Badge>
              {payroll.data.fromSnapshot && <Badge tone="neutral">снимок</Badge>}
              <span>План: {hours(payroll.data.totals.plannedMinutes)} ч</span>
              <span>В расчёте: {hours(payroll.data.totals.effectiveMinutes)} ч</span>
              <span>К выплате: <b>{rub(payroll.data.totals.amountKop)}</b></span>
              <div style={{ flex: 1 }} />
              {!locked && canClose && <Button loading={busy === 'close'} onClick={() => setCloseOpen(true)}>Закрыть период…</Button>}
              {status === 'closed' && canPost && <Button loading={busy === 'post'} onClick={() => void post()}>Провести</Button>}
              {locked && pRow && <Button variant="secondary" onClick={() => setHistoryId(pRow.id)}>История</Button>}
              {canReopenThis && pRow && <Button variant="danger" size="sm" onClick={() => setReopenOpen(true)}>Открыть для исправления…</Button>}
            </div>
          </Card>
          <Card pad={false} className="overflow-auto">
            <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
              <thead><tr>
                {['Сотрудник', 'План', 'Факт Эвотор', 'Корректировка', 'В расчёте', 'Ставка ₽/час', 'Сумма', 'Предупреждения'].map((h) => <th key={h} style={{ textAlign: h === 'Сотрудник' ? 'left' : 'right', padding: '8px 10px' }}>{h}</th>)}
              </tr></thead>
              <tbody>
                {payroll.data.rows.map((r) => (
                  <tr key={r.staffId} style={{ borderTop: '1px solid var(--line)' }}>
                    <td style={{ padding: '7px 10px' }}>{r.employeeName}<div className="text-[11px] text-ink-tertiary">{r.role}</div></td>
                    <td style={{ padding: '7px 10px', textAlign: 'right' }}>{hours(r.plannedMinutes)}</td>
                    <td style={{ padding: '7px 10px', textAlign: 'right' }}>{hours(r.rawActualMinutes)}</td>
                    <td style={{ padding: '7px 10px', textAlign: 'right' }}>{r.overrideMinutes ? `${r.overrideMinutes > 0 ? '+' : ''}${hours(r.overrideMinutes)}` : '—'}</td>
                    <td style={{ padding: '7px 10px', textAlign: 'right' }}><b>{hours(r.effectiveMinutes)}</b></td>
                    <td style={{ padding: '7px 10px', textAlign: 'right' }}>{r.hourlyRateKop != null ? (r.hourlyRateKop / 100).toLocaleString('ru-RU') : '—'}</td>
                    <td style={{ padding: '7px 10px', textAlign: 'right' }}><b>{rub(r.amountKop)}</b></td>
                    <td style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--c-fg-secondary)' }}>{r.warnings.join('; ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
      <Card className="mt-3">
        <h2 className="mb-2 font-semibold">Оклады за час</h2>
        <div className="flex flex-wrap gap-2 items-end mb-3">
          <Field label="Сотрудник"><Select value={rateStaffId} onChange={(e) => setRateStaffId(e.target.value)}><option value="">Выберите</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          <Field label="₽ за час"><Input value={rateRub} onChange={(e) => setRateRub(e.target.value)} placeholder="350" /></Field>
          <Field label="С какого дня"><Input type="date" value={rateFrom} onChange={(e) => setRateFrom(e.target.value)} /></Field>
          <Button loading={busy === 'rate'} disabled={!storeUuid || !rateStaffId || !rateRub} onClick={saveRate}>Сохранить ставку</Button>
        </div>
        {ratesApi.loading && !ratesApi.data && <Spinner />}
        <div className="grid gap-1 text-sm">
          {(ratesApi.data?.rates ?? []).map((r) => <div key={r.id}>{r.employeeName ?? `#${r.staffId}`}: <b>{(r.hourlyRateKop / 100).toLocaleString('ru-RU')} ₽/час</b> · с {r.effectiveFrom}{r.effectiveTo ? ` по ${r.effectiveTo}` : ''}</div>)}
          {!ratesApi.loading && !(ratesApi.data?.rates ?? []).length && <span className="text-ink-secondary">Ставки ещё не заданы.</span>}
        </div>
      </Card>
      {storeUuid && <PeriodCloseDialog open={closeOpen} storeUuid={storeUuid} month={month} onClose={() => setCloseOpen(false)} onDone={() => { reloadAll(); push('Период закрыт') }} />}
      <ReopenDialog open={reopenOpen} periodId={pRow?.id ?? null} periodKey={pRow?.periodKey ?? periodKeyOf(month, period)} posted={status === 'posted'} onClose={() => setReopenOpen(false)} onDone={() => { reloadAll(); push('Период открыт для исправления') }} />
      <PeriodHistory open={historyId != null} periodId={historyId} onClose={() => setHistoryId(null)} />
    </section>
  )
}

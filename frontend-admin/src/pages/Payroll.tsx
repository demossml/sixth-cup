import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApi } from '../api/useApi'
import { Button, Card, ErrorBox, Input, PageHeader, Select, Spinner } from '../ui/kit'
import TimesheetPayrollTab, { type PayrollPeriod } from '../timesheet/TimesheetPayrollTab'

type StoreRow = { uuid: string; name: string }
function hashParam(name: string): string | null {
  try {
    const href = typeof window !== 'undefined' ? window.location.hash : ''
    const i = href.indexOf('?')
    const raw = i >= 0 ? href.slice(i + 1) : ''
    return new URLSearchParams(raw).get(name)
  } catch { return null }
}
function ls(key: string): string { try { return localStorage.getItem(key) || '' } catch { return '' } }
function save(key: string, value: string) { try { if (value) localStorage.setItem(key, value) } catch { /* */ } }

export default function Payroll() {
  const nav = useNavigate()
  const storesApi = useApi<{ stores: StoreRow[] }>('/evotor/stores')
  const storeList = storesApi.data?.stores ?? []
  const [storeUuid, setStoreUuid] = useState(() => hashParam('store') || ls('pay_store') || '')
  const [month, setMonth] = useState(() => hashParam('month') || ls('pay_month') || new Date().toISOString().slice(0, 7))
  const [period, setPeriod] = useState<PayrollPeriod>(() => { const p = hashParam('period') || ls('pay_period'); return p === '2' || p === 'all' ? p : '1' })
  useEffect(() => { if (!storeUuid && storeList.length) setStoreUuid(storeList[0].uuid) }, [storeList, storeUuid])
  useEffect(() => { save('pay_store', storeUuid) }, [storeUuid])
  useEffect(() => { save('pay_month', month) }, [month])
  useEffect(() => { save('pay_period', period) }, [period])
  const openInTimesheet = () => nav(`/timesheet?tab=payroll&store=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}&period=${period}`)
  return (
    <section className="view is-active" data-view="payroll">
      <PageHeader
        title="Зарплата"
        subtitle="Расчёт по эффективным фактическим часам и часовой ставке. Та же вкладка доступна внутри «Табеля»."
        actions={<Button size="sm" variant="secondary" onClick={openInTimesheet}>Открыть в табеле</Button>}
      />
      <div className="an2-filters" style={{ marginBottom: 12 }}>
        <Select aria-label="Точка" value={storeUuid} onChange={(e) => setStoreUuid(e.target.value)}>
          <option value="">Выберите точку</option>
          {storeList.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}
        </Select>
        <Input aria-label="Месяц" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
      </div>
      {storesApi.error && <ErrorBox message={storesApi.error} onRetry={storesApi.reload} />}
      {storesApi.loading && !storesApi.data && <Spinner />}
      {storeUuid ? <TimesheetPayrollTab storeUuid={storeUuid} month={month} period={period} onPeriodChange={setPeriod} /> : <Card><div className="muted">Выберите точку</div></Card>}
    </section>
  )
}

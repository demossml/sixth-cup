import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApi } from '../api/useApi'
import { Button, Card, ErrorBox, Input, PageHeader, Select, Spinner } from '../ui/kit'
import TimesheetPayrollTab, { type PayrollPeriod } from '../timesheet/TimesheetPayrollTab'

type StoreRow = { uuid: string; name: string }

export default function Payroll() {
  const nav = useNavigate()
  const storesApi = useApi<{ stores: StoreRow[] }>('/evotor/stores')
  const storeList = storesApi.data?.stores ?? []
  const [storeUuid, setStoreUuid] = useState('')
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7))
  const [period, setPeriod] = useState<PayrollPeriod>('1')
  useEffect(() => { if (!storeUuid && storeList.length) setStoreUuid(storeList[0].uuid) }, [storeList, storeUuid])
  return (
    <section className="view is-active" data-view="payroll">
      <PageHeader
        title="Зарплата"
        subtitle="Расчёт по эффективным фактическим часам и часовой ставке. Та же вкладка доступна внутри «Табеля»."
        actions={<Button size="sm" variant="secondary" onClick={() => nav('/timesheet?tab=payroll')}>Открыть в табеле</Button>}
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

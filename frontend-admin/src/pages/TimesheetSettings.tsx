import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApi } from '../api/useApi'
import { Button, Card, PageHeader, Select, Spinner } from '../ui/kit'
import RateSettingsPanel from '../timesheet/RateSettingsPanel'
import DeductionsPanel from '../timesheet/DeductionsPanel'
import type { RateEmployee } from '../timesheet/RateChangeDialog'
import type { Me, StoreRow } from '../timesheet/types'

function hashParam(name: string): string | null {
  try {
    const href = typeof window !== 'undefined' ? window.location.hash : ''
    const i = href.indexOf('?')
    const raw = i >= 0 ? href.slice(i + 1) : (typeof window !== 'undefined' ? window.location.search.replace(/^\?/, '') : '')
    return new URLSearchParams(raw).get(name)
  } catch { return null }
}

type PaySettings = { storeUuid: string; defaultHourlyRateKop: number | null; today: string; employees: RateEmployee[] }
type DedDummy = { deductions: unknown[] }

export default function TimesheetSettings() {
  const nav = useNavigate()
  const storesApi = useApi<{ stores: StoreRow[] }>('/evotor/stores')
  const meApi = useApi<Me>('/me')
  const storeList = storesApi.data?.stores ?? []
  const [storeUuid, setStoreUuid] = useState(() => hashParam('store') || (() => { try { return localStorage.getItem('ts_store') || '' } catch { return '' } })())
  const [month, setMonth] = useState(() => hashParam('month') || (() => { try { return localStorage.getItem('ts_month') || new Date().toISOString().slice(0, 7) } catch { return new Date().toISOString().slice(0, 7) } })())
  const [tab, setTab] = useState<'rates' | 'deductions'>(() => hashParam('tab') === 'deductions' ? 'deductions' : 'rates')
  useEffect(() => { if (!storeUuid && storeList.length) setStoreUuid(storeList[0].uuid) }, [storeList, storeUuid])
  useEffect(() => { try { if (storeUuid) localStorage.setItem('ts_store', storeUuid) } catch { /* */ } }, [storeUuid])
  const settings = useApi<PaySettings>(storeUuid ? `/pay-settings?storeUuid=${encodeURIComponent(storeUuid)}` : null)
  const ded = useApi<DedDummy>(storeUuid ? `/timesheet/deductions?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}` : null)
  const canWrite = meApi.data?.canTimesheetWrite !== false && meApi.data?.canWrite !== false
  const reload = () => { settings.reload(); ded.reload() }
  return (
    <section>
      <PageHeader title="Настройки табеля" subtitle="Ставки за час и взыскания. Сотрудники синхронизируются из Эвотора автоматически." actions={
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => nav('/timesheet')}>К табелю</Button>
          <Button variant="secondary" onClick={() => nav(`/timesheet?tab=payroll&store=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}`)}>Зарплата</Button>
        </div>
      } />
      <div className="ts-toolbar" style={{ marginBottom: 12 }}>
        <Select value={storeUuid} onChange={(e) => setStoreUuid(e.target.value)}>
          {storeList.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}
        </Select>
        <input className="st-input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        <div className="ts-seg">
          <button type="button" className={tab === 'rates' ? 'active' : ''} onClick={() => setTab('rates')}>Ставки</button>
          <button type="button" className={tab === 'deductions' ? 'active' : ''} onClick={() => setTab('deductions')}>Взыскания</button>
        </div>
      </div>
      {settings.loading && !settings.data && <Spinner />}
      {settings.error && <Card><div className="text-bad">{settings.error} <Button size="sm" variant="secondary" onClick={settings.reload}>Повторить</Button></div></Card>}
      {settings.data && tab === 'rates' && (
        <RateSettingsPanel storeUuid={storeUuid} employees={settings.data.employees} defaultRateKop={settings.data.defaultHourlyRateKop} today={settings.data.today} canWrite={canWrite} onReload={reload} />
      )}
      {settings.data && tab === 'deductions' && (
        <DeductionsPanel storeUuid={storeUuid} month={month} employees={settings.data.employees.map((e) => ({ staffId: e.staffId, name: e.name }))} canWrite={canWrite} onChanged={reload} />
      )}
    </section>
  )
}

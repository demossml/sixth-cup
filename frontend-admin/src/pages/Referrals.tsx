import { useState } from 'react'
import { useApi } from '../api/useApi'
import { qs } from '../lib/query'
import { fmtNum } from '../lib/format'
import { Card, DataTable, EmptyState, ErrorBox, KpiTile, PageHeader, Select, Spinner } from '../ui/kit'

type Summary = {
  kpi: { invited: number; active: number; bonusKop: number; bonusRub: number }
  rows: { inviterCard: string; inviteeCard: string; status: string; createdAt: number | null }[]
}

export default function Referrals() {
  const [period, setPeriod] = useState('30d')
  const { data, error, loading } = useApi<Summary>(`/referrals/summary${qs({ period })}`)
  if (loading && !data) return <Spinner />
  if (error) return <ErrorBox message={error} />
  const k = data?.kpi
  return (
    <>
      <PageHeader
        title="Рефералка"
        subtitle="3% кэшбэка пригласившему после покупок друга"
        actions={
          <Select value={period} onChange={(e) => setPeriod(e.target.value)} className="!w-auto">
            <option value="7d">7 дн</option>
            <option value="30d">30 дн</option>
            <option value="24h">24 ч</option>
          </Select>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <KpiTile label="Приглашено" value={fmtNum(k?.invited ?? 0)} />
        <KpiTile label="С покупкой" value={fmtNum(k?.active ?? 0)} />
        <KpiTile label="Бонус, ₽" value={fmtNum(k?.bonusRub ?? 0)} />
        <KpiTile label="Бонус, коп." value={fmtNum(k?.bonusKop ?? 0)} />
      </div>
      <Card>
        <div className="mb-2 text-sm font-semibold">Связки (до 100)</div>
        <DataTable
          rows={data?.rows ?? []}
          rowKey={(r) => `${r.inviterCard}-${r.inviteeCard}`}
          empty={<EmptyState title="Пока нет приглашений" text="Ссылка на приглашение появляется в разделе «Пригласить друга»." />}
          columns={[
            { key: 'inviter', header: 'Пригласивший', primary: true, render: (r) => `••${r.inviterCard}` },
            { key: 'invitee', header: 'Приглашённый', render: (r) => `••${r.inviteeCard}` },
            { key: 'status', header: 'Статус', render: (r) => (r.status === 'active' ? 'покупка была' : 'ожидание') },
          ]}
        />
      </Card>
    </>
  )
}

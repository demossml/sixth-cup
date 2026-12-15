import { useMemo } from 'react'
import { Drawer, ErrorBox, Spinner } from '../../ui/kit'
import { fmtKop, fmtNum } from '../../lib/format'
import { ChartFrame } from '../ChartFrame'
import { EChart } from '../EChart'
import { productHourlyOption } from '../charts'
import { useBreakpoint } from '../useBreakpoint'
import { useReport } from '../useReport'

type Resp = {
  meta: unknown
  product: { id: string; name: string }
  metric: string
  hours: { hour: number; qty: number; revenueKop: number; checks: number; value: number }[]
  compareHours?: { hour: number; qty: number; revenueKop: number; checks: number; value: number }[] | null
  totalQty: number; totalRevenueKop: number; peakHours: number[]; idleHours?: number[]
}

export function ProductHourlySheet({ productKey, q, metric, onClose }: { productKey: string | null; q: string; metric: string; onClose: () => void }) {
  const bp = useBreakpoint()
  const d = useReport<Resp>(productKey ? `/analytics/v2/products/${encodeURIComponent(productKey)}/hourly?${q}&metric=${metric}` : null)
  const opt = useMemo(() => (d.data ? productHourlyOption(d.data, bp === 'mobile') : null), [d.data, bp])
  if (!productKey) return null
  return (
    <Drawer open onClose={onClose} title={d.data?.product.name ?? 'Товар по часам'}>
      {d.error ? <ErrorBox message={d.error} onRetry={d.reload} /> : !d.data ? <Spinner /> : (
        <div>
          <div className="today-meta"><span>Шт: {fmtNum(d.data.totalQty)}</span><span>Выручка: {fmtKop(d.data.totalRevenueKop)} ₽</span><span>Пик: {(d.data.peakHours ?? []).map((h) => `${h}:00`).join(', ') || '—'}</span></div>
          <ChartFrame title="По часам" ariaLabel={`${d.data.product.name} по часам`} height={260} mobileHeight={210}>
            {opt && <EChart option={opt} height={bp === 'mobile' ? 210 : 260} ariaLabel={`${d.data.product.name} по часам`} />}
          </ChartFrame>
        </div>
      )}
    </Drawer>
  )
}

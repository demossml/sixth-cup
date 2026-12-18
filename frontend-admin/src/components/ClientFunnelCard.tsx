import { useApi } from '../api/useApi'
import { Card, Skeleton } from '../ui/kit'
type Resp = { ok: boolean; funnel: Array<{ event: string; count: number; conversion: number }> }
const LABEL: Record<string, string> = {
  view_menu: 'Открыли меню', open_product: 'Открыли товар', add_to_cart: 'Добавили в корзину',
  start_checkout: 'Начали оформление', pay_started: 'Начали оплату', order_created: 'Создали заказ',
}
export default function ClientFunnelCard() {
  const api = useApi<Resp>('/analytics/v2/client-funnel?days=7')
  return (
    <Card>
      <div className="mb-3 text-[14px] font-semibold">Воронка клиентского PWA · 7 дней</div>
      {api.loading ? <Skeleton className="h-24" /> : api.error ? <div className="text-sm text-bad">{api.error}</div> : (
        <div className="space-y-2">
          {(api.data?.funnel ?? []).map((f) => (
            <div key={f.event} className="flex items-center justify-between gap-3 text-[13px]">
              <span>{LABEL[f.event] ?? f.event}</span>
              <span className="font-mono">{f.count} · {f.conversion}%</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

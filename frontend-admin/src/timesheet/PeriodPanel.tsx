import { Badge, Button, Drawer } from '../ui/kit'
import type { PeriodLite } from './types'

export default function PeriodPanel({
  open, periods, canPost, canReopen, onClose, onClosePeriod, onPost, onReopen, onExport,
}: {
  open: boolean
  periods: { half_1: PeriodLite; half_2: PeriodLite; month: PeriodLite } | undefined
  canPost: boolean
  canReopen: boolean
  onClose: () => void
  onClosePeriod: (kind: 'half_1' | 'half_2' | 'month') => void
  onPost: (period: PeriodLite) => void
  onReopen: (period: PeriodLite) => void
  onExport: (period: PeriodLite) => void
}) {
  if (!open) return null
  const label = (k: 'half_1' | 'half_2' | 'month') => k === 'half_1' ? '1–15' : k === 'half_2' ? '16–конец' : 'Итог месяца'
  const stLabel = (s: string) => s === 'posted' ? 'Проведён' : s === 'closed' ? 'Закрыт' : s === 'reopened' ? 'Открыт' : 'Черновик'
  const tone = (s: string) => s === 'posted' ? 'ok' as const : s === 'closed' ? 'warn' as const : 'brand' as const
  return (
    <Drawer open={open} onClose={onClose} title="Периоды и закрытие" wide>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 12, color: '#667085' }}>Закрытие половины фиксирует snapshot и блокирует её дни. Проведение создаёт выплату. Итог месяца не создаёт отдельную выплату, если половины уже проведены.</div>
        {periods && (['half_1', 'half_2', 'month'] as const).map((k) => {
          const p = periods[k]
          if (!p) return null
          const locked = p.status === 'closed' || p.status === 'posted'
          return (
            <div key={k} style={{ border: '1px solid #e3e5ea', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <b>{label(k)}</b>
                <Badge tone={tone(p.status)}>{stLabel(p.status)}</Badge>
                <span style={{ fontSize: 11, color: '#667085' }}>{p.start} – {p.end}{p.revision ? ` · р.${p.revision}` : ''}</span>
                <div style={{ flex: 1 }} />
                {p.status === 'draft' || p.status === 'reopened' ? (
                  <Button size="sm" variant="secondary" onClick={() => { onClose(); onClosePeriod(k) }}>Закрыть…</Button>
                ) : null}
                {canPost && p.status === 'closed' ? <Button size="sm" onClick={() => { onClose(); onPost(p) }}>Провести</Button> : null}
                {locked ? <Button size="sm" variant="secondary" onClick={() => { onClose(); onExport(p) }}>Экспорт</Button> : null}
                {locked && canReopen ? <Button size="sm" variant="danger" onClick={() => { onClose(); onReopen(p) }}>Открыть…</Button> : null}
              </div>
            </div>
          )
        })}
        {!periods && <div style={{ fontSize: 12, color: '#667085' }}>Периоды ещё не загружены.</div>}
      </div>
    </Drawer>
  )
}

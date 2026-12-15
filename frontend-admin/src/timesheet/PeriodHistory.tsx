import { useApi } from '../api/useApi'
import { Drawer, Spinner, ErrorBox } from '../ui/kit'

type HistoryResp = {
  period: { period_key: string; status: string; revision: number }
  snapshots: Array<{ id: number; revision: number; hash: string; createdAt: number; createdBy: string }>
  postings: Array<{ id: number; status: string; amount_kop: number | null; export_format: string | null; created_at: number; note?: string | null }>
  audit: Array<{ id: number; action: string; entity_type: string; actor: string; reason: string | null; revision: number | null; created_at: number }>
  alerts: Array<{ id: number; kind: string; day?: string | null; minutes?: number | null; resolved_at?: number | null }>
}

export default function PeriodHistory({ open, periodId, onClose }: { open: boolean; periodId: number | null; onClose: () => void }) {
  const h = useApi<HistoryResp>(open && periodId ? `/timesheet/periods/${periodId}/history` : null)
  return (
    <Drawer open={open} onClose={onClose} title="История периода">
      {h.loading && <Spinner />}
      {h.error && <ErrorBox message={h.error} onRetry={h.reload} />}
      {h.data && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12 }}>
          <div>Период <b>{h.data.period.period_key}</b> · статус <b>{h.data.period.status}</b> · ревизия <b>{h.data.period.revision}</b></div>
          <div>
            <h3 style={{ fontWeight: 700, marginBottom: 5 }}>Снимки</h3>
            {h.data.snapshots.length === 0 ? <span style={{ color: '#707784' }}>Снимков ещё нет</span> : h.data.snapshots.map((s) => (
              <div key={s.id} style={{ padding: '4px 0', borderTop: '1px solid #eee' }}>Ревизия {s.revision} · {new Date(s.createdAt).toLocaleString('ru-RU')} · {s.createdBy}<br /><span style={{ color: '#707784', fontFamily: 'monospace', fontSize: 10 }}>{s.hash.slice(0, 20)}…</span></div>
            ))}
          </div>
          <div>
            <h3 style={{ fontWeight: 700, marginBottom: 5 }}>Проводки</h3>
            {h.data.postings.length === 0 ? <span style={{ color: '#707784' }}>Проводок нет</span> : h.data.postings.map((p) => (
              <div key={p.id} style={{ padding: '4px 0', borderTop: '1px solid #eee' }}>#{p.id} · {p.status} · {p.export_format ?? '—'} · {p.amount_kop != null ? `${(p.amount_kop / 100).toFixed(2)} ₽` : '—'}{p.note ? ` · ${p.note}` : ''}</div>
            ))}
          </div>
          {h.data.alerts?.length > 0 && (
            <div><h3 style={{ fontWeight: 700, marginBottom: 5 }}>Оповещения</h3>{h.data.alerts.map((a) => <div key={a.id}>{a.kind} {a.day ?? ''} {a.minutes ?? ''} мин</div>)}</div>
          )}
          <div>
            <h3 style={{ fontWeight: 700, marginBottom: 5 }}>Аудит</h3>
            <div style={{ maxHeight: 280, overflow: 'auto' }}>{h.data.audit.map((a) => (
              <div key={a.id} style={{ padding: '4px 0', borderTop: '1px solid #eee' }}>
                <b>{new Date(a.created_at).toLocaleString('ru-RU')}</b> · {a.action} · {a.actor}{a.reason ? ` · ${a.reason}` : ''}{a.revision ? ` · рев. ${a.revision}` : ''}
              </div>
            ))}</div>
          </div>
        </div>
      )}
    </Drawer>
  )
}

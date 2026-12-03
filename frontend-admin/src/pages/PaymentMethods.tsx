import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import { Button, Card, ErrorBox, PageHeader, Spinner, Toggle, useToast } from '../ui/kit'

type Methods = { card: boolean; sbp: boolean }

/** Способы оплаты на витрине: карта и СБП. Платёж — заглушка, шлюзы не подключаются. */
export default function PaymentMethods() {
  const { data, error, loading, reload } = useApi<Methods>('/payment-methods')
  const toast = useToast()
  const [draft, setDraft] = useState<Methods>({ card: true, sbp: true })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (data) setDraft(data)
  }, [data])

  if (loading && !data) return <Spinner />
  if (error) return <ErrorBox message={error} onRetry={reload} />

  const save = async () => {
    setBusy(true)
    try {
      await api('/payment-methods', { method: 'PUT', body: draft })
      toast.push('Способы оплаты сохранены')
      reload()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        title="Способы оплаты"
        subtitle="Что гость может выбрать в модалке «Способ оплаты». Кнопка меняет текст: «Оплатить картой» / «Оплатить с СБП»."
      />
      <Card className="max-w-lg space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[15px] font-semibold text-ink">Новая карта</p>
            <p className="text-sm text-ink-secondary">Оплата банковской картой</p>
          </div>
          <Toggle checked={draft.card} label="Оплата картой" onChange={(v) => setDraft({ ...draft, card: v })} />
        </div>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[15px] font-semibold text-ink">СБП</p>
            <p className="text-sm text-ink-secondary">Система быстрых платежей</p>
          </div>
          <Toggle checked={draft.sbp} label="Оплата через СБП" onChange={(v) => setDraft({ ...draft, sbp: v })} />
        </div>
        <p className="text-[13px] text-ink-secondary">Хотя бы один способ должен остаться включённым.</p>
        <Button disabled={busy || (!draft.card && !draft.sbp)} onClick={() => void save()}>
          {busy ? 'Сохраняем…' : 'Сохранить'}
        </Button>
      </Card>
    </>
  )
}

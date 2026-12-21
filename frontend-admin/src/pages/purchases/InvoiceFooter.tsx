import { Button } from '../../ui/kit'
import { money } from './invoiceModel'

export default function InvoiceFooter({
  editable, status, rowsCount, qty, totalKop, paidKop, debtKop, busy, dirty, canPost, postDisabledReason, onSave, onPost, onPay,
}: {
  editable: boolean
  status: string
  rowsCount: number
  qty: number
  totalKop: number
  paidKop: number
  debtKop: number
  busy: string
  dirty: boolean
  canPost: boolean
  postDisabledReason?: string
  onSave: () => void
  onPost: () => void
  onPay: () => void
}) {
  return (
    <footer className="inv-footer">
      <div className="inv-footer__totals">
        <div><span>Позиций</span><b>{rowsCount}</b></div>
        <div><span>Количество</span><b>{new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 }).format(qty)}</b></div>
        <div><span>Сумма</span><b>{money(totalKop)}</b></div>
        {!editable && <div><span>Оплачено</span><b>{money(paidKop)}</b></div>}
        {!editable && debtKop > 0 && <div><span>Долг</span><b className="inv-debt">{money(debtKop)}</b></div>}
      </div>
      <div className="inv-footer__actions">
        {editable && (
          <>
            {dirty && <span className="inv-dirty-hint">Есть несохранённые изменения</span>}
            <Button loading={busy === 'save'} disabled={!!busy} onClick={onSave}>Сохранить черновик</Button>
            <Button
              variant="secondary"
              loading={busy === 'post'}
              disabled={!!busy || !canPost || dirty}
              title={postDisabledReason}
              onClick={onPost}
            >Провести накладную</Button>
          </>
        )}
        {!editable && status === 'posted' && debtKop > 0 && (
          <Button loading={busy === 'pay'} disabled={!!busy} onClick={onPay}>Оплатить долг {money(debtKop)}</Button>
        )}
      </div>
    </footer>
  )
}

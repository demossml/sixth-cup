import { Field, Input, Select } from '../../ui/kit'
import type { InvoiceDetail, StoreOption } from './invoiceModel'

export default function InvoiceHeader({
  inv, editable, dateValue, number, storeUuid, dueDate, notes, stores, dateError, lockedReason, onDate, onNumber, onStore, onDue, onNotes,
}: {
  inv: InvoiceDetail
  editable: boolean
  dateValue: string
  number: string
  storeUuid: string
  dueDate: string
  notes: string
  stores: StoreOption[]
  dateError?: string
  lockedReason?: string
  onDate: (v: string) => void
  onNumber: (v: string) => void
  onStore: (v: string) => void
  onDue: (v: string) => void
  onNotes: (v: string) => void
}) {
  return (
    <section className="inv-header">
      {lockedReason && <div className="inv-lock-banner" role="status">{lockedReason}</div>}
      <div className="inv-header-grid">
        <div className="inv-field inv-field--supplier">
          <span className="st-field__label">Поставщик</span>
          <div className="inv-readonly-value">{inv.supplierName}</div>
        </div>
        <Field label="Дата накладной *" error={editable ? dateError : undefined}>
          <Input type="date" value={dateValue} onChange={(e) => onDate(e.target.value)} required disabled={!editable} aria-invalid={editable && !!dateError} />
        </Field>
        <Field label="Номер">
          <Input value={number} onChange={(e) => onNumber(e.target.value)} disabled={!editable} />
        </Field>
        <Field label="Точка прихода">
          {editable
            ? <Select value={storeUuid} onChange={(e) => onStore(e.target.value)}>
                <option value="">Общий склад</option>
                {stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}
              </Select>
            : <div className="inv-readonly-value">{stores.find((s) => s.uuid === storeUuid)?.name || inv.storeName || inv.storeUuid || 'Общий склад'}</div>}
        </Field>
        <Field label="Срок оплаты">
          <Input type="date" value={dueDate} onChange={(e) => onDue(e.target.value)} disabled={!editable} />
        </Field>
        <Field label="Заметка">
          <Input value={notes} onChange={(e) => onNotes(e.target.value)} disabled={!editable} placeholder="Например: доставка, условия" />
        </Field>
      </div>
    </section>
  )
}

import { Trash2 } from 'lucide-react'
import ProductPicker from './ProductPicker'
import type { StockGroup } from '../../lib/stockGroups'
import { money, rowSumKop, type PickerOption, type RowDraft, type RowFieldErrors } from './invoiceModel'

export default function InvoiceLineCard({
  row, index, options, groups, editable, fieldErrors, autoFocus, onChange, onRemove, onEnterLast, onCreate, onCreateFromCatalog,
}: {
  row: RowDraft
  index: number
  options: PickerOption[]
  groups?: StockGroup[]
  editable: boolean
  fieldErrors?: RowFieldErrors
  autoFocus?: boolean
  onChange: (patch: Partial<RowDraft>) => void
  onRemove: () => void
  onEnterLast?: () => void
  onCreate?: (query: string, groupId?: number | null) => void
  onCreateFromCatalog?: (productId: number) => void
}) {
  const unit = options.find((o) => String(o.id) === row.stockItemId)?.unit ?? ''
  if (!editable) {
    return (
      <div className="inv-line-card">
        <div className="inv-line-card__head"><span>Позиция {index + 1}</span></div>
        <div className="inv-line-card__product">{options.find((o) => String(o.id) === row.stockItemId)?.label ?? '—'}</div>
        <div className="inv-line-card__grid">
          <div><span>Кол-во</span><b>{row.qty} {unit}</b></div>
          <div><span>Цена</span><b>{money(Math.round(Number(row.costRub.replace(',', '.')) * 100) || 0)}</b></div>
          <div><span>Сумма</span><b>{money(rowSumKop(row))}</b></div>
          <div><span>Годен до</span><b>{row.expiresDate || '—'}</b></div>
          <div><span>Партия</span><b>{row.lotCode || '—'}</b></div>
        </div>
      </div>
    )
  }
  const hasError = Boolean(fieldErrors?.product || fieldErrors?.qty || fieldErrors?.price)
  return (
    <div className={`inv-line-card${hasError ? ' has-error' : ''}`} onKeyDown={(e) => { if (e.key === 'Enter' && onEnterLast) { e.preventDefault(); onEnterLast() } }}>
      <div className="inv-line-card__head">
        <span>Позиция {index + 1}</span>
        <button type="button" className="inv-icon-btn" aria-label={`Удалить позицию ${index + 1}`} onClick={onRemove}><Trash2 size={16} /></button>
      </div>
      <ProductPicker
        value={row.stockItemId}
        options={options}
        error={fieldErrors?.product}
        autoFocus={autoFocus}
        onEnter={onEnterLast}
        onCreate={onCreate}
        onCreateFromCatalog={onCreateFromCatalog}
        groups={groups}
        onChange={(stockItemId) => onChange({ stockItemId, lineId: stockItemId === row.stockItemId ? row.lineId : undefined })}
      />
      <div className="inv-line-card__grid">
        <label>Кол-во<InputNumeric value={row.qty} onChange={(qty) => onChange({ qty })} ariaLabel={`Количество, позиция ${index + 1}`} invalid={!!fieldErrors?.qty} />{fieldErrors?.qty && <span className="inv-row-error">{fieldErrors.qty}</span>}</label>
        <label>Ед.<span className="inv-unit">{unit || '—'}</span></label>
        <label>Цена, ₽<InputNumeric value={row.costRub} onChange={(costRub) => onChange({ costRub })} ariaLabel={`Цена, позиция ${index + 1}`} invalid={!!fieldErrors?.price} />{fieldErrors?.price && <span className="inv-row-error">{fieldErrors.price}</span>}</label>
        <label>Сумма<span className="inv-sum">{money(rowSumKop(row))}</span></label>
        <label>Годен до<input className="st-input" type="date" value={row.expiresDate} onChange={(e) => onChange({ expiresDate: e.target.value })} aria-label={`Годен до, позиция ${index + 1}`} /></label>
        <label>Партия<input className="st-input" value={row.lotCode} onChange={(e) => onChange({ lotCode: e.target.value })} aria-label={`Партия, позиция ${index + 1}`} /></label>
      </div>
    </div>
  )
}

function InputNumeric({ value, onChange, ariaLabel, invalid }: { value: string; onChange: (v: string) => void; ariaLabel: string; invalid?: boolean }) {
  return <input className={`st-input${invalid ? ' has-error' : ''}`} inputMode="decimal" type="number" min={0} step="any" value={value} onChange={(e) => onChange(e.target.value)} aria-label={ariaLabel} />
}

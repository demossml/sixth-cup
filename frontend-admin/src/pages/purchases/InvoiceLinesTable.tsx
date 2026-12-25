import { useEffect, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '../../ui/kit'
import ProductPicker from './ProductPicker'
import type { StockGroup } from '../../lib/stockGroups'
import InvoiceLineCard from './InvoiceLineCard'
import { money, rowSumKop, type PickerOption, type RowDraft, type RowFieldErrors } from './invoiceModel'

function useMobile() {
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth < 768)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 767px)') : null
    const sync = () => setMobile(mq ? mq.matches : window.innerWidth < 768)
    sync()
    if (mq) {
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', sync)
      else if (typeof (mq as unknown as { addListener?: (cb: () => void) => void }).addListener === 'function') (mq as unknown as { addListener: (cb: () => void) => void }).addListener(sync)
      return () => {
        if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', sync)
        else if (typeof (mq as unknown as { removeListener?: (cb: () => void) => void }).removeListener === 'function') (mq as unknown as { removeListener: (cb: () => void) => void }).removeListener(sync)
      }
    }
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [])
  return mobile
}

export default function InvoiceLinesTable({
  rows, options, groups, editable, errors, dirty, focusKey, onChange, onRemove, onAdd, onCreate, onCreateFromCatalog,
}: {
  rows: RowDraft[]
  options: PickerOption[]
  groups?: StockGroup[]
  editable: boolean
  errors: Record<string, RowFieldErrors>
  dirty?: boolean
  focusKey?: string | null
  onChange: (key: string, patch: Partial<RowDraft>) => void
  onRemove: (key: string) => void
  onAdd: () => void
  onCreate?: (key: string, query: string, groupId?: number | null) => void
  onCreateFromCatalog?: (key: string, productId: number) => void
}) {
  const mobile = useMobile()
  const body = mobile ? (
    <div className="inv-lines-mobile">
      {rows.map((r, i) => (
        <InvoiceLineCard
          key={r.key}
          row={r}
          index={i}
          options={options}
          editable={editable}
          fieldErrors={errors[r.key]}
          autoFocus={r.key === focusKey}
          onChange={(patch) => onChange(r.key, patch)}
          onRemove={() => onRemove(r.key)}
          onCreate={onCreate ? (q, gid) => onCreate(r.key, q, gid) : undefined}
          onCreateFromCatalog={onCreateFromCatalog ? (pid) => onCreateFromCatalog(r.key, pid) : undefined}
          groups={groups}
          onEnterLast={editable && i === rows.length - 1 ? onAdd : undefined}
        />
      ))}
    </div>
  ) : (
    <div className="inv-lines-scroll">
      <table className="inv-lines-table" aria-label="Состав накладной">
        <colgroup>
          <col style={{ width: 44 }} />
          <col style={{ width: '30%' }} />
          <col style={{ width: 92 }} />
          <col style={{ width: 58 }} />
          <col style={{ width: 112 }} />
          <col style={{ width: 112 }} />
          <col style={{ width: 132 }} />
          <col style={{ width: 130 }} />
          <col style={{ width: 48 }} />
        </colgroup>
        <thead>
          <tr>
            <th>№</th><th>Товар</th><th className="num">Кол-во</th><th>Ед.</th>
            <th className="num">Цена, ₽</th><th className="num">Сумма</th><th>Годен до</th><th>Партия</th><th><span className="sr-only">Действие</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const unit = options.find((o) => String(o.id) === r.stockItemId)?.unit ?? ''
            const err = errors[r.key]
            const onEnter = editable && i === rows.length - 1 ? onAdd : undefined
            return (
              <tr key={r.key} className={err ? 'has-error' : undefined} onKeyDown={(e) => { if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter() } }}>
                <td className="inv-line-num">{i + 1}</td>
                <td data-label="Товар">
                  <ProductPicker
                    value={r.stockItemId}
                    options={options}
                    disabled={!editable}
                    error={err?.product}
                    autoFocus={r.key === focusKey}
                    onEnter={onEnter}
                    onCreate={onCreate ? (q, gid) => onCreate(r.key, q, gid) : undefined}
                    onCreateFromCatalog={onCreateFromCatalog ? (pid) => onCreateFromCatalog(r.key, pid) : undefined}
                    groups={groups}
                    onChange={(stockItemId) => onChange(r.key, { stockItemId, lineId: stockItemId === r.stockItemId ? r.lineId : undefined })}
                  />
                </td>
                <td data-label="Кол-во" className="num">
                  {editable
                    ? <input className={`st-input num${err?.qty ? ' has-error' : ''}`} inputMode="decimal" type="number" min={0} step="any" value={r.qty} aria-label={`Количество, позиция ${i + 1}`} onChange={(e) => onChange(r.key, { qty: e.target.value })} />
                    : <span className="num">{r.qty}</span>}
                  {err?.qty && <div className="inv-row-error">{err.qty}</div>}
                </td>
                <td data-label="Ед." className="inv-unit">{unit || '—'}</td>
                <td data-label="Цена, ₽" className="num">
                  {editable
                    ? <input className={`st-input num${err?.price ? ' has-error' : ''}`} inputMode="decimal" type="number" min={0} step="any" value={r.costRub} aria-label={`Цена, позиция ${i + 1}`} onChange={(e) => onChange(r.key, { costRub: e.target.value })} />
                    : <span className="num">{money(Math.round(Number(r.costRub.replace(',', '.')) * 100) || 0)}</span>}
                  {err?.price && <div className="inv-row-error">{err.price}</div>}
                </td>
                <td data-label="Сумма" className="num"><b className="inv-sum">{money(rowSumKop(r))}</b></td>
                <td data-label="Годен до">
                  {editable
                    ? <input className="st-input" type="date" value={r.expiresDate} aria-label={`Годен до, позиция ${i + 1}`} onChange={(e) => onChange(r.key, { expiresDate: e.target.value })} />
                    : <span>{r.expiresDate || '—'}</span>}
                </td>
                <td data-label="Партия">
                  {editable
                    ? <input className="st-input" value={r.lotCode} aria-label={`Партия, позиция ${i + 1}`} onChange={(e) => onChange(r.key, { lotCode: e.target.value })} />
                    : <span>{r.lotCode || '—'}</span>}
                </td>
                <td>
                  {editable && (
                    <button type="button" className="inv-icon-btn" aria-label={`Удалить позицию ${i + 1}`} title="Удалить позицию" onClick={() => onRemove(r.key)}>
                      <Trash2 size={16} />
                    </button>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
  return (
    <section className="inv-lines">
      <div className="inv-lines__head">
        <div>
          <h3 className="inv-section-title">Состав накладной</h3>
          {dirty && <span className="inv-dirty-inline">есть несохранённые изменения</span>}
        </div>
        {editable && <Button size="sm" variant="secondary" icon={<Plus size={16} aria-hidden />} onClick={onAdd}>Добавить строку</Button>}
      </div>
      {!rows.length && <div className="inv-lines-empty">{editable ? 'Позиций пока нет — добавьте товар в накладную.' : 'В накладной нет позиций.'}</div>}
      {body}
    </section>
  )
}

import { useEffect, useState } from 'react'
import { api, ApiError } from '../../api/client'
import { Button, Field, Input, Select } from '../../ui/kit'
import type { PickerOption } from './invoiceModel'
import { stockGroupOptions, type StockGroup } from '../../lib/stockGroups'
import StockGroupCreateModal from '../../components/StockGroupCreateModal'

type StockItemResponse = {
  id: number
  item?: { id: number; name: string; unit: string }
}

export default function StockItemModal({
  open, initialName, defaultSupplierId, groups = [], initialGroupId,
  onClose, onCreated, onExisting, onGroupCreated,
}: {
  open: boolean
  initialName: string
  defaultSupplierId?: number | null
  groups?: StockGroup[]
  initialGroupId?: number | null
  onClose: () => void
  onCreated: (item: PickerOption) => void
  onExisting?: (item: PickerOption) => void
  onGroupCreated?: () => void
}) {
  const [name, setName] = useState(initialName)
  const [sku, setSku] = useState('')
  const [kind, setKind] = useState<'raw' | 'unit'>('raw')
  const [unit, setUnit] = useState<'kg' | 'l' | 'pcs' | 'g' | 'ml'>('kg')
  const [groupId, setGroupId] = useState('')
  const [groupList, setGroupList] = useState<StockGroup[]>(groups)
  const [groupCreateOpen, setGroupCreateOpen] = useState(false)
  const [minQty, setMinQty] = useState('0')
  const [shelfLifeDays, setShelfLifeDays] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [existing, setExisting] = useState<PickerOption | null>(null)

  useEffect(() => {
    if (!open) return
    setName(initialName)
    setSku(''); setKind('raw'); setUnit('kg'); setMinQty('0'); setShelfLifeDays(''); setNotes('')
    setGroupId(initialGroupId != null ? String(initialGroupId) : '')
    setGroupList(groups)
    setGroupCreateOpen(false)
    setError(''); setExisting(null); setBusy(false)
  }, [open, initialName, initialGroupId])

  useEffect(() => {
    if (open) setGroupList(groups)
  }, [open, groups])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); onClose() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [open, busy, onClose])

  if (!open) return null
  const submit = async () => {
    const n = name.trim()
    if (!n) { setError('Укажите название позиции'); return }
    setBusy(true); setError(''); setExisting(null)
    try {
      const body = {
        name: n,
        sku: sku.trim() || null,
        kind,
        unit,
        groupId: groupId ? Number(groupId) : null,
        minQty: Number(minQty.replace(',', '.')) || 0,
        shelfLifeDays: shelfLifeDays.trim() ? Number(shelfLifeDays) : null,
        defaultSupplierId: defaultSupplierId ?? null,
        notes: notes.trim() || null,
        active: true,
      }
      const r = await api<StockItemResponse>('/stock/items', { method: 'POST', body })
      const item = r.item ?? { id: r.id, name: n, unit }
      onCreated({ id: item.id, label: `${item.name} (${item.unit})`, unit: item.unit, groupId: groupId ? Number(groupId) : null })
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        try {
          const list = await api<{ items: Array<{ id: number; name: string; unit: string; groupId?: number | null; groupName?: string | null }> }>('/stock/items')
          const found = list.items.find((x) => x.name.trim().toLocaleLowerCase('ru-RU') === n.toLocaleLowerCase('ru-RU'))
          if (found) {
            setExisting({ id: found.id, label: `${found.name} (${found.unit})`, unit: found.unit, groupId: found.groupId ?? null, groupName: found.groupName ?? null })
            setError('Позиция с таким названием уже есть')
            return
          }
        } catch { /* показать базовую ошибку */ }
      }
      setError(e instanceof Error ? e.message : 'Не удалось создать позицию')
    } finally { setBusy(false) }
  }

  return (
    <div className="inv-stock-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="inv-stock-modal" role="dialog" aria-modal="true" aria-label="Новая позиция склада">
        <div className="inv-stock-modal__head">
          <div>
            <div className="inv-stock-modal__title">Новая позиция склада</div>
            <div className="inv-stock-modal__hint">Будет создана в номенклатуре и выбрана в строке накладной</div>
          </div>
          <button type="button" className="inv-icon-btn" aria-label="Закрыть" onClick={onClose} disabled={busy}>×</button>
        </div>
        <div className="inv-stock-modal__body">
          <Field label="Название *">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="Например: Ванильный сироп" />
          </Field>
          <Field label="Группа Эвотор" hint="необязательно">
            <div className="flex gap-2">
              <Select value={groupId} onChange={(e) => setGroupId(e.target.value)} aria-label="Группа Эвотор">
                <option value="">Без группы</option>
                {stockGroupOptions(groupList).map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
              </Select>
              <Button size="sm" variant="secondary" onClick={() => setGroupCreateOpen(true)}>Создать группу</Button>
            </div>
          </Field>
          <div className="inv-stock-modal__grid">
            <Field label="Тип">
              <Select value={kind} onChange={(e) => setKind(e.target.value as 'raw' | 'unit')}>
                <option value="raw">Сырьё</option>
                <option value="unit">Штука</option>
              </Select>
            </Field>
            <Field label="Единица">
              <Select value={unit} onChange={(e) => setUnit(e.target.value as typeof unit)}>
                {['kg', 'l', 'pcs', 'g', 'ml'].map((u) => <option key={u} value={u}>{u}</option>)}
              </Select>
            </Field>
            <Field label="Артикул" hint="необязательно">
              <Input value={sku} onChange={(e) => setSku(e.target.value)} maxLength={64} />
            </Field>
            <Field label="Минимум">
              <Input type="number" min={0} step="any" value={minQty} onChange={(e) => setMinQty(e.target.value)} />
            </Field>
            <Field label="Срок годности, дн." hint="необязательно">
              <Input type="number" min={1} step={1} value={shelfLifeDays} onChange={(e) => setShelfLifeDays(e.target.value)} />
            </Field>
            <Field label="Поставщик по умолчанию" hint="из накладной">
              <Input value={defaultSupplierId ? `ID ${defaultSupplierId}` : 'Не указан'} disabled />
            </Field>
          </div>
          <Field label="Заметка" hint="необязательно">
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
          </Field>
          {error && (
            <div className="inv-stock-modal__error" role="alert">
              {error}
              {existing && (
                <button type="button" className="inv-link-btn" onClick={() => onExisting?.(existing)}>
                  Выбрать существующую
                </button>
              )}
            </div>
          )}
        </div>
        <div className="inv-stock-modal__foot">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Отмена</Button>
          <Button loading={busy} disabled={!name.trim()} onClick={() => void submit()}>Создать и выбрать</Button>
        </div>
      </div>
      <StockGroupCreateModal
        open={groupCreateOpen}
        groups={groupList}
        initialParentId={groupId ? Number(groupId) : null}
        onClose={() => setGroupCreateOpen(false)}
        onCreated={(g) => {
          setGroupList((prev) => prev.some((x) => x.id === g.id) ? prev : [...prev, g])
          setGroupId(String(g.id))
          onGroupCreated?.()
        }}
      />
    </div>
  )
}

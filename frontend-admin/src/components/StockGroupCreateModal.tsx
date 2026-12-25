import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { Button, Field, Input, Select } from '../ui/kit'
import { stockGroupOptions, type StockGroup } from '../lib/stockGroups'

export default function StockGroupCreateModal({
  open,
  groups,
  initialParentId,
  onClose,
  onCreated,
}: {
  open: boolean
  groups: StockGroup[]
  initialParentId?: number | null
  onClose: () => void
  onCreated: (group: StockGroup) => void
}) {
  const [name, setName] = useState('')
  const [parentId, setParentId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setName('')
    setParentId(initialParentId != null ? String(initialParentId) : '')
    setError('')
    setBusy(false)
  }, [open, initialParentId])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, busy, onClose])

  if (!open) return null

  const submit = async () => {
    const n = name.trim()
    if (!n) { setError('Укажите название группы'); return }
    setBusy(true)
    setError('')
    try {
      const res = await api<{ ok: boolean; group: StockGroup }>('/stock/groups', {
        method: 'POST',
        body: { name: n, parentId: parentId ? Number(parentId) : null },
      })
      onCreated(res.group)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось создать группу')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" role="dialog" aria-modal="true" aria-label="Новая группа">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-ink">Новая группа</h2>
          <button type="button" className="text-xl leading-none text-ink-tertiary" aria-label="Закрыть" onClick={onClose} disabled={busy}>×</button>
        </div>
        <div className="space-y-3">
          <Field label="Название *">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Например: Сиропы" />
          </Field>
          <Field label="Родительская группа" hint="необязательно">
            <Select value={parentId} onChange={(e) => setParentId(e.target.value)} aria-label="Родительская группа">
              <option value="">Верхний уровень</option>
              {stockGroupOptions(groups).map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
            </Select>
          </Field>
          {error && <div className="rounded-xl bg-bad-tint px-3 py-2 text-sm text-bad" role="alert">{error}</div>}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Отмена</Button>
          <Button loading={busy} disabled={!name.trim()} onClick={() => void submit()}>Создать группу</Button>
        </div>
      </div>
    </div>
  )
}

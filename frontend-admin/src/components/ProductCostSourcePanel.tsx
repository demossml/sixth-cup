import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { Button, Field, Input, Select, Banner, useToast } from '../ui/kit'

type CostMode = 'auto' | 'tech_card' | 'purchase'
type Settings = {
  costMode: CostMode
  stockItemId: number | null
  stockItemName: string | null
  normQty: number | null
  resolved: { unitCostKop: number | null; source: string; details?: Record<string, unknown> }
}
type Item = { id: number; name: string; unit: string }

const money = (kop: number) => `${new Intl.NumberFormat('ru-RU').format(kop / 100)} ₽`

export default function ProductCostSourcePanel({ productId }: { productId: number }) {
  const toast = useToast()
  const [settings, setSettings] = useState<Settings | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [mode, setMode] = useState<CostMode>('auto')
  const [stockItemId, setStockItemId] = useState('')
  const [normQty, setNormQty] = useState('1')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    setSettings(null)
    api<Settings & { ok: boolean }>(`/cost/products/${productId}/cost-settings`)
      .then((r) => {
        if (!alive) return
        setSettings(r)
        setMode(r.costMode)
        setStockItemId(r.stockItemId ? String(r.stockItemId) : '')
        setNormQty(String(r.normQty ?? 1))
      })
      .catch(() => { if (alive) setSettings(null) })
    api<{ items: Item[] }>('/stock/items?active=1')
      .then((r) => { if (alive) setItems(r.items ?? []) })
      .catch(() => { if (alive) setItems([]) })
    return () => { alive = false }
  }, [productId])

  const save = async () => {
    if (mode === 'purchase' && !stockItemId) {
      toast.push('Выберите складскую позицию для полноценного товара', 'bad')
      return
    }
    setBusy(true)
    try {
      const r = await api<Settings & { ok: boolean }>(`/cost/products/${productId}/cost-settings`, {
        method: 'PUT',
        body: {
          costMode: mode,
          stockItemId: mode === 'purchase' ? Number(stockItemId) : undefined,
          normQty: mode === 'purchase' ? Number(String(normQty).replace(',', '.')) : undefined,
        },
      })
      setSettings(r)
      setMode(r.costMode)
      setStockItemId(r.stockItemId ? String(r.stockItemId) : '')
      setNormQty(String(r.normQty ?? 1))
      toast.push('Источник себестоимости сохранён')
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка сохранения источника', 'bad')
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="mb-3 rounded-xl border border-line">
      <summary className="cursor-pointer px-3 py-2.5 text-[14px] font-semibold">Источник себестоимости</summary>
      <div className="space-y-3 border-t border-line px-3 py-3">
        <label className="flex items-center gap-2 text-[14px] font-medium">
          <input
            type="checkbox"
            checked={mode === 'purchase'}
            onChange={(e) => setMode(e.target.checked ? 'purchase' : 'auto')}
          />
          Полноценный товар — себестоимость по закупке
        </label>
        <p className="text-[12px] text-ink-secondary">
          Выключено: себестоимость из техкарты / старый автоматический режим. Включено: средневзвешенная цена поступлений складской позиции; продажа списывает сам товар.
        </p>
        {mode === 'purchase' && (
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Складская позиция">
              <Select value={stockItemId} onChange={(e) => setStockItemId(e.target.value)}>
                <option value="">— выберите —</option>
                {items.map((it) => <option key={it.id} value={it.id}>{it.name} ({it.unit})</option>)}
              </Select>
            </Field>
            <Field label="Кол-во списания на 1 продажу">
              <Input type="number" min={0} step="any" value={normQty} onChange={(e) => setNormQty(e.target.value)} />
            </Field>
          </div>
        )}
        {settings?.resolved && (
          <Banner tone={settings.resolved.unitCostKop == null ? 'warn' : 'ok'}>
            Себестоимость: {settings.resolved.unitCostKop == null ? 'нет данных' : money(settings.resolved.unitCostKop)}
            {' · '}источник: {settings.resolved.source}
          </Banner>
        )}
        <Button size="sm" loading={busy} onClick={() => void save()}>Сохранить источник</Button>
      </div>
    </details>
  )
}

import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApi } from '../../api/useApi'
import { api } from '../../api/client'
import { Badge, Button, Card, Drawer, EmptyState, ErrorBox, Field, Select, Skeleton, useToast } from '../../ui/kit'
import type { Tone } from '../../ui/kit'
import { Pencil, Plus, Trash2, Upload } from 'lucide-react'
import ImportPanel from '../../components/cost/ImportPanel'
import { manualNormWarning, normSourceBadge } from '../../lib/stockItemCard'
import { Banner } from '../../ui/kit'
import { HelpLink } from '../../components/HelpLink'

type Component = { stockItemId: number; qty: number; itemName: string; unit: string; source?: 'techcard' | 'manual' | null }
type Recipe = {
  productId: number
  product: string
  group: string | null
  mode: 'raw' | 'piece' | 'direct' | 'none' | 'unset'
  available?: boolean
  isMono?: boolean
  isCombo?: boolean
  managedByTechCard?: boolean
  activeTechCardId?: number | null
  activeTechCardName?: string | null
  sold30d: number
  /** P10: имя техкарты товара — для предупреждения о перезаписи ручной нормы. */
  techCardName?: string | null
  components: Component[]
}
type StockItem = { id: number; name: string; unit: string }

const MODE: Record<string, { label: string; tone: Tone; hint: string }> = {
  raw: { label: 'по норме', tone: 'ok', hint: 'Сырьё списывается в граммах/миллилитрах по норме' },
  direct: { label: 'цельный продукт', tone: 'brand', hint: 'Цельный продукт: одна складская позиция × количество за продажу (1:1 или упаковка/кг)' },
  piece: { label: 'поштучно (устар.)', tone: 'warn', hint: 'Устаревший режим: при сохранении будет преобразован в «Цельный продукт»' },
  none: { label: 'без списания', tone: 'warn', hint: 'Продажа не уменьшает склад' },
  unset: { label: 'не задано', tone: 'bad', hint: 'Норма не задана — склад не уменьшается' },
}

type Draft = { key: string; stockItemId: string; qty: string }
const emptyDraft = (): Draft => ({ key: String(Date.now()) + Math.random(), stockItemId: '', qty: '1' })

export default function RecipesTab({
  items,
  onItemsImported,
}: {
  items: StockItem[]
  onItemsImported?: () => void
}) {
  const toast = useToast()
  const navigate = useNavigate()
  const [scope, setScope] = useState<'sellable' | 'hidden' | 'all'>('sellable')
  const list = useApi<{ recipes: Recipe[] }>(`/stock/recipes?scope=${scope}`)
  const [importOpen, setImportOpen] = useState(false)
  const [edit, setEdit] = useState<Recipe | null>(null)
  const [mode, setMode] = useState<'raw' | 'piece' | 'direct' | 'none'>('raw')
  const [drafts, setDrafts] = useState<Draft[]>([emptyDraft()])
  const [busy, setBusy] = useState(false)
  // D-14: количество вводится в единице выбранной позиции — показываем её в подписи.
  const unitOf = (stockItemId: string) => items.find((x) => String(x.id) === stockItemId)?.unit ?? ''

  const open = (r: Recipe) => {
    setEdit(r)
    const initialMode: 'raw' | 'piece' | 'direct' | 'none' =
      r.mode === 'unset' ? 'raw'
        : r.mode === 'piece' ? (r.components.length <= 1 ? 'direct' : 'raw')
          : r.mode
    setMode(initialMode)
    setDrafts(
      r.components.length
        ? r.components.map((c) => ({ key: `c${c.stockItemId}`, stockItemId: String(c.stockItemId), qty: String(c.qty) }))
        : [emptyDraft()],
    )
  }

  const save = async () => {
    if (!edit) return
    const components = drafts
      .map((d) => ({ stockItemId: Number(d.stockItemId), qty: Number(d.qty) || 0 }))
      .filter((d) => d.stockItemId > 0 && d.qty > 0)
    if ((mode === 'direct' || mode === 'piece') && components.length !== 1) {
      toast.push('Цельный продукт: выберите одну складскую позицию и количество', 'bad')
      return
    }
    if (mode !== 'none' && !components.length) {
      toast.push('Добавьте компонент или выберите «Без списания»', 'bad')
      return
    }
    setBusy(true)
    try {
      await api(`/stock/recipes/${edit.productId}`, {
        method: 'PUT',
        body: { mode, components: mode === 'none' ? [] : components },
      })
      toast.push('Рецептура сохранена')
      setEdit(null)
      list.reload()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally {
      setBusy(false)
    }
  }

  const summary = useMemo(() => {
    const rows = list.data?.recipes ?? []
    return {
      total: rows.length,
      unset: rows.filter((r) => r.mode === 'unset').length,
      none: rows.filter((r) => r.mode === 'none').length,
    }
  }, [list.data])

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink-secondary">
          Добавьте ингредиенты из письма или прайса — проверьте распознанные фасовки и цены до сохранения.
        </p>
        <div className="flex items-center gap-2">
          <div className="flex gap-1">
            <Button size="sm" variant={scope === 'sellable' ? 'secondary' : 'ghost'} onClick={() => setScope('sellable')}>Продаваемые</Button>
            <Button size="sm" variant={scope === 'hidden' ? 'secondary' : 'ghost'} onClick={() => setScope('hidden')}>Скрытые</Button>
            <Button size="sm" variant={scope === 'all' ? 'secondary' : 'ghost'} onClick={() => setScope('all')}>Все</Button>
          </div>
          <HelpLink article="logic-writeoff" />
          <Button onClick={() => setImportOpen((open) => !open)}>
            <Upload size={14} /> Импорт ингредиентов
          </Button>
        </div>
      </div>
      {importOpen && (
        <div className="mb-3">
          <ImportPanel
            onClose={() => setImportOpen(false)}
            onImported={(summary) => {
              list.reload()
              onItemsImported?.()
              toast.push(`Импорт: ${summary}`, 'ok')
            }}
          />
        </div>
      )}
      {list.loading && !list.data && <Card><Skeleton className="h-24" /></Card>}
      {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}

      {list.data && (
        <Card pad={false}>
          <div className="border-b border-line px-4 py-2 text-[12px] text-ink-secondary">
            Всего {summary.total} · без нормы {summary.unset} · без списания {summary.none}.
            Рецептура определяет, что и сколько списывается со склада при продаже.
          </div>
          {!summary.total && <EmptyState title="Товаров нет" text="Появятся после загрузки меню." />}
          {!!summary.total && (
            <ul className="divide-y divide-line">
              {list.data.recipes.map((r) => {
                const m = MODE[r.mode] ?? MODE.unset
                return (
                  <li key={r.productId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium">{r.product}</div>
                      <div className="text-[12px] text-ink-secondary">
                        {r.components.length
                          ? r.components.map((c) => `${c.itemName} ${c.qty} ${c.unit}`).join(' · ')
                          : m.hint}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="hidden text-[12px] text-ink-tertiary sm:inline">продаж за 30 дней: {r.sold30d}</span>
                      {/* P10: откуда норма — из техкарты или ручная (только чтение). */}
                      {(() => {
                        const src = normSourceBadge(r.components[0]?.source ?? null, r.techCardName ?? null)
                        return <span title={src.title}><Badge tone={src.tone} icon={false}>{src.label}</Badge></span>
                      })()}
                      <Badge tone={m.tone}>{m.label}</Badge>
                      {r.isMono || r.isCombo ? <Badge tone="neutral" icon={false}>{r.isCombo ? 'комбо' : 'монопродукт'}</Badge> : null}
                      {r.managedByTechCard ? (
                        <Button size="sm" variant="secondary" onClick={() => navigate(`/cost?card=${r.activeTechCardId}`)}>
                          Открыть техкарту
                        </Button>
                      ) : (
                        <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => open(r)}>
                          Изменить
                        </Button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
      )}

      <Drawer
        open={!!edit}
        onClose={() => setEdit(null)}
        title={edit ? `Рецептура · ${edit.product}` : 'Рецептура'}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEdit(null)}>Отмена</Button>
            <Button loading={busy} onClick={save}>Сохранить</Button>
          </>
        }
      >
        <Field label="Режим списания">
          <Select value={mode} onChange={(e) => {
            const next = e.target.value as 'raw' | 'piece' | 'direct' | 'none'
            setMode(next)
            if (next === 'direct') {
              setDrafts((ds) => {
                const filled = ds.find((d) => Number(d.stockItemId) > 0)
                return [filled ?? ds[0] ?? emptyDraft()]
              })
            }
          }}>
            <option value="raw">По норме (сырьё)</option>
            <option value="direct">Цельный продукт (складская позиция)</option>
            <option value="none">Без списания</option>
          </Select>
        </Field>
        <p className="mb-3 text-xs text-ink-secondary">{MODE[mode].hint}</p>
        {/* P10: сохранять не мешаем — только предупреждаем, что карта перезапишет норму. */}
        {(() => {
          const warn = manualNormWarning(edit?.techCardName ?? null)
          return warn ? <Banner tone="warn">{warn}</Banner> : null
        })()}

        {mode !== 'none' && (
          <div className="space-y-2">
            {drafts.map((d, i) => (
              <div key={d.key} className="flex items-end gap-2">
                <Field label={i === 0 ? 'Позиция склада' : ''}>
                  <Select
                    value={d.stockItemId}
                    onChange={(e) => setDrafts(drafts.map((x) => (x.key === d.key ? { ...x, stockItemId: e.target.value } : x)))}
                  >
                    <option value="">—</option>
                    {items.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}, {s.unit}</option>
                    ))}
                  </Select>
                </Field>
                <Field label={i === 0 ? `Кол-во${unitOf(d.stockItemId) ? `, ${unitOf(d.stockItemId)}` : ''}` : ''}>
                  <input
                    className="w-28 rounded-xl border border-line bg-card px-3 py-2 text-sm"
                    inputMode="decimal"
                    value={d.qty}
                    onChange={(e) => setDrafts(drafts.map((x) => (x.key === d.key ? { ...x, qty: e.target.value } : x)))}
                  />
                </Field>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Убрать компонент"
                  onClick={() => setDrafts(drafts.filter((x) => x.key !== d.key))}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            ))}
            {mode !== 'direct' && <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => setDrafts([...drafts, emptyDraft()])}>
              Ещё компонент
            </Button>}
          </div>
        )}
      </Drawer>
    </>
  )
}

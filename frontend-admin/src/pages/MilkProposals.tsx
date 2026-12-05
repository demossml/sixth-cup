/**
 * «Молоко: входит или за доплату» — предложения по техкарте (фаза 5, только чтение).
 * Ничего не фиксирует: показывает, что говорит состав, и ведёт в карточку.
 */
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApi } from '../api/useApi'
import { Badge, Button, Card, EmptyState, ErrorBox, PageHeader, Spinner } from '../ui/kit'

type Kind = 'included' | 'extra' | 'ambiguous' | 'no_data'

type Item = {
  productId: number
  productName: string
  categoryId: number
  categoryName: string
  kind: Kind
  baseProductId: number | null
  baseProductName: string | null
  baseQty: number | null
  baseItemName: string | null
  candidates: { productId: number; name: string; qty: number }[]
  reason: string
}

type Report = { totals: Record<Kind, number>; items: Item[] }

const LABEL: Record<Kind, string> = {
  included: 'Входит в цену',
  extra: 'За доплату',
  ambiguous: 'Несколько молочных позиций',
  no_data: 'Нет данных по составу',
}

export default function MilkProposals() {
  const { data, error, loading, reload } = useApi<Report>('/reports/milk-base-proposals')
  const [kind, setKind] = useState<Kind | null>(null)
  const nav = useNavigate()
  const rows = useMemo(() => {
    const all = data?.items ?? []
    return kind ? all.filter((i) => i.kind === kind) : all
  }, [data, kind])

  if (loading && !data) return <Spinner />
  if (error) return <ErrorBox message={error} onRetry={reload} />

  const tiles: { label: string; value: number; kind: Kind }[] = (Object.keys(LABEL) as Kind[])
    .map((k) => ({ label: LABEL[k], value: data?.totals[k] ?? 0, kind: k }))

  return (
    <div>
      <PageHeader
        title="Молоко: входит или за доплату"
        subtitle="Предложение по техкарте. Ничего не меняет — решение фиксируется в карточке товара."
        actions={<Button variant="secondary" onClick={reload}>Обновить</Button>}
      />
      <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-4">
        {tiles.map((t) => (
          <button
            key={t.kind}
            type="button"
            className={`rounded-2xl border border-line bg-white p-3 text-left ${kind === t.kind ? 'ring-2 ring-ink' : ''}`}
            onClick={() => setKind(kind === t.kind ? null : t.kind)}
          >
            <div className="text-[12px] text-ink-secondary">{t.label}</div>
            <div className="text-[22px] font-semibold text-ink">{t.value}</div>
          </button>
        ))}
      </div>
      {!rows.length ? (
        <EmptyState title="Нет карточек с молочной группой" text="Отметьте молочную группу в карточке товара — здесь появится предложение." />
      ) : (
        <Card className="overflow-hidden">
          <table className="w-full text-[13px]">
            <thead className="bg-canvas text-left text-[12px] text-ink-secondary">
              <tr>
                <th className="px-3 py-2">Товар</th>
                <th className="px-3 py-2">Группа</th>
                <th className="px-3 py-2">Предложение</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.productId}-${r.categoryId}`} className="border-t border-line align-top">
                  <td className="px-3 py-2 font-medium text-ink">{r.productName}</td>
                  <td className="px-3 py-2 text-ink-secondary">{r.categoryName}</td>
                  <td className="px-3 py-2">
                    <Badge tone={r.kind === 'included' ? 'ok' : r.kind === 'no_data' ? 'neutral' : 'warn'}>{LABEL[r.kind]}</Badge>
                    <div className="mt-1 text-[12px] text-ink-secondary">{r.reason}</div>
                    {r.baseProductName ? (
                      <div className="mt-0.5 text-[12px] text-ink">
                        База: {r.baseProductName}{r.baseQty != null ? ` · ${r.baseQty}` : ''}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Button size="sm" variant="ghost" onClick={() => nav(`/menu?product=${r.productId}`)}>Карточка</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  )
}

/**
 * «Покрытие техкарт» — отчёт только для чтения (фаза 1 плана BOM-first).
 * Ничего не меняет: показывает, где состав не описан и что это ломает дальше.
 */
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApi } from '../api/useApi'
import { Badge, Button, Card, EmptyState, ErrorBox, PageHeader, Spinner } from '../ui/kit'

type Reason =
  | 'no_tech_card'
  | 'tech_card_empty'
  | 'size_without_tech_card'
  | 'milk_group_without_milk'
  | 'manual_norms'
  | 'ingredient_identity_ambiguous'

type Row = {
  productId: number
  name: string
  categoryName: string | null
  groupId: number | null
  techCardStatus: string | null
  reasons: Reason[]
  sizesWithoutCard: { productId: number; label: string }[]
  milkGroupsWithoutMilk: { categoryId: number; name: string }[]
}

type Report = {
  totals: {
    products: number; withTechCard: number; withoutTechCard: number
    withManualNorms: number; withEmptyCard: number; withMilkGroupGap: number; withSizeGaps: number
  }
  reasons: Record<Reason, number>
  items: Row[]
}

const REASON_LABEL: Record<Reason, string> = {
  no_tech_card: 'Нет техкарты',
  tech_card_empty: 'Техкарта без строк',
  size_without_tech_card: 'Размер без техкарты',
  milk_group_without_milk: 'Молочная группа без молока в составе',
  manual_norms: 'Ручные нормы (будут затёрты)',
  ingredient_identity_ambiguous: 'Ингредиент не определён',
}

export default function TechcardCoverage() {
  const { data, error, loading, reload } = useApi<Report>('/reports/techcard-coverage')
  const [reason, setReason] = useState<Reason | null>(null)
  const nav = useNavigate()
  const rows = useMemo(() => {
    const all = data?.items ?? []
    return reason ? all.filter((r) => r.reasons.includes(reason)) : all
  }, [data, reason])

  if (loading && !data) return <Spinner />
  if (error) return <ErrorBox message={error} onRetry={reload} />

  const t = data!.totals
  const tiles: { label: string; value: number; reason?: Reason }[] = [
    { label: 'Товаров', value: t.products },
    { label: 'С техкартой', value: t.withTechCard },
    { label: 'Без техкарты', value: t.withoutTechCard, reason: 'no_tech_card' },
    { label: 'Пустая техкарта', value: t.withEmptyCard, reason: 'tech_card_empty' },
    { label: 'Размеры без техкарты', value: t.withSizeGaps, reason: 'size_without_tech_card' },
    { label: 'Молоко без состава', value: t.withMilkGroupGap, reason: 'milk_group_without_milk' },
    { label: 'Ручные нормы', value: t.withManualNorms, reason: 'manual_norms' },
  ]

  return (
    <div>
      <PageHeader
        title="Покрытие техкарт"
        subtitle="Только чтение: где состав не описан, где размер без своей техкарты, где молочная группа без молока в рецепте."
        actions={<>
          <Button variant="secondary" onClick={() => nav('/milk-proposals')}>Молоко: предложения</Button>
          <Button variant="secondary" onClick={reload}>Обновить</Button>
        </>}
      />
      <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-4">
        {tiles.map((tile) => (
          <button
            key={tile.label}
            type="button"
            className={`rounded-2xl border border-line bg-white p-3 text-left ${reason === tile.reason ? 'ring-2 ring-ink' : ''}`}
            onClick={() => setReason(tile.reason ? (reason === tile.reason ? null : tile.reason) : null)}
          >
            <div className="text-[12px] text-ink-secondary">{tile.label}</div>
            <div className="text-[22px] font-semibold text-ink">{tile.value}</div>
          </button>
        ))}
      </div>
      {reason ? (
        <p className="mb-2 text-[13px] text-ink-secondary">
          Фильтр: <b>{REASON_LABEL[reason]}</b> · <button className="underline" onClick={() => setReason(null)}>сбросить</button>
        </p>
      ) : null}
      {!rows.length ? (
        <EmptyState title="Дырок нет" text="Все товары либо с техкартой, либо это нормальные монопродукты." />
      ) : (
        <Card className="overflow-hidden">
          <table className="w-full text-[13px]">
            <thead className="bg-canvas text-left text-[12px] text-ink-secondary">
              <tr>
                <th className="px-3 py-2">Товар</th>
                <th className="px-3 py-2">Группа</th>
                <th className="px-3 py-2">Что не так</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.productId} className="border-t border-line align-top">
                  <td className="px-3 py-2 font-medium text-ink">{r.name}</td>
                  <td className="px-3 py-2 text-ink-secondary">{r.categoryName ?? '—'}</td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-1">
                      {r.reasons.map((x) => <Badge key={x} tone="warn">{REASON_LABEL[x]}</Badge>)}
                    </div>
                    {r.sizesWithoutCard.length ? (
                      <div className="mt-1 text-[12px] text-ink-secondary">
                        Размеры: {r.sizesWithoutCard.map((s) => s.label).join(', ')}
                      </div>
                    ) : null}
                    {r.milkGroupsWithoutMilk.length ? (
                      <div className="mt-1 text-[12px] text-ink-secondary">
                        Группы: {r.milkGroupsWithoutMilk.map((g) => g.name).join(', ')} — молока в составе нет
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

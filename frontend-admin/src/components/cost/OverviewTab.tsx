/** F9: «Сводка» на модели v2 — фудкост и маржа по всем картам, а не по старым рецептам. */
import { useEffect, useState } from 'react'

import { Badge, Button, Card, DataTable, EmptyState, ErrorBox, Skeleton } from '../../ui/kit'
import { RefreshCw } from 'lucide-react'

import { costApi } from '../../lib/costApi'
import { KIND_LABELS, money, pct } from '../../lib/costMath'
import { csvName } from '../../lib/csv'

type Overview = Awaited<ReturnType<typeof costApi.overview>>

export default function OverviewTab({
  onOpenCard,
  onOpenOverheads,
  reloadKey = 0,
}: {
  onOpenCard: (id: number) => void
  /** Переход во вкладку «Расходы»: аренда, зарплата, электричество, налоги. */
  onOpenOverheads: () => void
  reloadKey?: number
}) {
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<Error | null>(null)

  const load = () => {
    setError(null)
    costApi
      .overview()
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e : new Error('Не удалось загрузить сводку')))
  }

  useEffect(load, [reloadKey])

  if (error) return <ErrorBox message={error.message} />
  if (!data) return <Skeleton />

  if (data.cardsTotal === 0) {
    return (
      <EmptyState
        title="Пока нечего считать"
        text="Заведите техкарты — здесь появится фудкост и маржа по меню."
        action={
          <Button variant="secondary" onClick={onOpenOverheads}>
            Постоянные расходы
          </Button>
        }
      />
    )
  }

  const sorted = [...data.cards].sort((a, b) => (b.foodCostPct ?? -1) - (a.foodCostPct ?? -1))

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Card className="px-3 py-2">
          <div className="text-[12px] font-medium text-ink-tertiary">Карт</div>
          <div className="text-lg font-bold">{data.cardsTotal}</div>
        </Card>
        <Card className="px-3 py-2">
          <div className="text-[12px] font-medium text-ink-tertiary">Средний фудкост по картам</div>
          <div className="text-lg font-bold">{pct(data.avgFoodCostPct)}</div>
          <div className="text-[12px] text-ink-tertiary">простое среднее, без веса продаж</div>
        </Card>
        {data.overheadEnabled && (
          <Card className="px-3 py-2">
            <div className="text-[12px] font-medium text-ink-tertiary">Полный фудкост по картам</div>
            <div className="text-lg font-bold">{pct(data.avgFullFoodCostPct)}</div>
            <div className="text-[12px] text-ink-tertiary">простое среднее, без веса продаж</div>
          </Card>
        )}
        <Card className="px-3 py-2">
          <div className="text-[12px] font-medium text-ink-tertiary">С замечаниями</div>
          <div className="text-lg font-bold">{data.problems}</div>
        </Card>
        <Button variant="secondary" className="ml-auto" onClick={load} aria-label="Обновить сводку">
          <RefreshCw size={14} />
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            // Свой файл: у сводки «своя» шапка и русские числа с запятой.
            const head = ['Техкарта', 'Тип', 'Себестоимость, ₽', 'Цена, ₽', 'Фудкост, %', 'Маржа, ₽', 'Замечания']
            const rows = sorted.map((c) => [
              c.name,
              KIND_LABELS[c.kind] ?? c.kind,
              c.costPerUnitRub == null ? '' : c.costPerUnitRub.toFixed(2).replace('.', ','),
              c.retailRub == null ? '' : c.retailRub.toFixed(2).replace('.', ','),
              c.foodCostPct == null ? '' : String(c.foodCostPct).replace('.', ','),
              c.marginRub == null ? '' : c.marginRub.toFixed(2).replace('.', ','),
              c.insights.map((i) => i.text).join(' · '),
            ])
            const csv = [head, ...rows]
              .map((r) => r.map((v) => (/[";\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(';'))
              .join('\n')
            const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' })
            const url = URL.createObjectURL(blob)
            const a = document.createElement('a')
            a.href = url
            a.download = csvName('себестоимость-меню')
            document.body.appendChild(a)
            a.click()
            a.remove()
            URL.revokeObjectURL(url)
          }}
          aria-label="Выгрузить сводку в CSV"
        >
          CSV
        </Button>
      </div>

      {!data.overhead.filled && (
        <Card className="mb-3 border-l-4 border-amber">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex-1">
              <div className="text-sm font-semibold">Аренда, зарплата, электричество и налоги не заполнены</div>
              <div className="text-[12px] text-ink-secondary">
                Себестоимость пока считается только по сырью. Впишите суммы за месяц — и в картах появится полная
                себестоимость и реальная маржа.
              </div>
            </div>
            <Button onClick={onOpenOverheads}>Указать суммы</Button>
          </div>
        </Card>
      )}

      {data.overhead.filled && (
        <Card className="mb-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex-1">
              <div className="text-sm font-semibold">
                Постоянные расходы: {money(data.overhead.totalRub)} в месяц
              </div>
              <div className="text-[12px] text-ink-secondary">
                На одну порцию {money(data.overhead.appliedPerUnitRub ?? data.overhead.perUnitRub)} ·{' '}
                {data.overhead.basisLabel} ·{' '}
                {data.overhead.enabled ? 'учитываются в себестоимости' : 'выключены — идут только по сырью'}
              </div>
            </div>
            <Button variant="secondary" onClick={onOpenOverheads}>
              Изменить
            </Button>
          </div>
        </Card>
      )}

      <Card className="p-0">
        <DataTable
          rows={sorted}
          rowKey={(c) => c.id}
          onRowClick={(c) => onOpenCard(c.id)}
          columns={[
            {
              key: 'name',
              header: 'Техкарта',
              primary: true,
              render: (c) => (
                <span>
                  <span className="block font-medium">{c.name}</span>
                  <span className="block text-[12px] text-ink-tertiary">{KIND_LABELS[c.kind] ?? c.kind}</span>
                </span>
              ),
            },
            { key: 'cost', header: 'Себестоимость', align: 'right', render: (c) => money(c.costPerUnitRub) },
            ...(data.overheadEnabled
              ? [{ key: 'full', header: 'Полная', align: 'right' as const, hideOnPhone: true, render: (c: (typeof sorted)[number]) => money(c.fullCostPerUnitRub) }]
              : []),
            { key: 'price', header: 'Цена', align: 'right', render: (c) => money(c.retailRub) },
            {
              key: 'fc',
              header: 'Фудкост',
              align: 'right',
              render: (c) => (
                <span className={c.foodCostPct != null && c.foodCostPct > 35 ? 'font-semibold text-bad' : ''}>{pct(c.foodCostPct)}</span>
              ),
            },
            ...(data.overheadEnabled
              ? [
                  {
                    key: 'fcfull',
                    header: 'Фудкост полный',
                    align: 'right' as const,
                    hideOnPhone: true,
                    render: (c: (typeof sorted)[number]) => (
                      <span className={c.fullFoodCostPct != null && c.fullFoodCostPct > 35 ? 'font-semibold text-bad' : ''}>
                        {pct(c.fullFoodCostPct)}
                      </span>
                    ),
                  },
                ]
              : []),
            { key: 'margin', header: 'Маржа', align: 'right', render: (c) => money(c.marginRub) },
            {
              key: 'notes',
              header: 'Замечания',
              hideOnPhone: true,
              render: (c) => (
                <span className="flex flex-wrap gap-1">
                  {c.insights.map((i) => (
                    <Badge key={i.code} tone={i.tone === 'bad' ? 'bad' : 'warn'}>
                      {i.text}
                    </Badge>
                  ))}
                </span>
              ),
            },
          ]}
        />
      </Card>
    </div>
  )
}

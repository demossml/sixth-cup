/**
 * P07: карточка позиции учёта — только чтение.
 *
 * Секции:
 *  • Остатки и партии — из `GET /stock/snapshot` (по точке и партиям, сроки);
 *  • Движения — из `GET /stock/items/:id/movements`;
 *  • Где используется — из `GET /stock/items/:id/usage`.
 *
 * Никаких записей: редактор позиции остаётся отдельной кнопкой «Изменить».
 */
import { useState } from 'react'
import { useApi } from '../../api/useApi'
import { fmtDateTime, fmtKop, fmtNum } from '../../lib/format'
import {
  movementKindLabel,
  movementSign,
  movementSummary,
  sortedBatches,
  storeBalance,
  usagePerUnit,
} from '../../lib/stockItemCard'
import type { SnapshotItem, StockMovementRow, StockUsageRow } from '../../lib/stockItemCard'
import { Banner, Button, Drawer, EmptyState, ErrorBox, Skeleton, Tabs } from '../../ui/kit'

type Snapshot = { stores: { uuid: string; name: string }[]; items: SnapshotItem[] }
type MovementsResponse = { ok: boolean; movements: StockMovementRow[]; total: number }
type UsageResponse = { ok: boolean; cards: StockUsageRow[] }

type TabKey = 'balances' | 'movements' | 'usage'

const TABS: { key: TabKey; label: string }[] = [
  { key: 'balances', label: 'Остатки' },
  { key: 'movements', label: 'Движения' },
  { key: 'usage', label: 'Где используется' },
]

export function StockItemCard({ item, onClose }: { item: { id: number; name: string; groupName?: string | null } | null; onClose: () => void }) {
  const [tab, setTab] = useState<TabKey>('balances')
  const id = item?.id ?? null
  // `/stock/snapshot` уже используется вкладкой «Остатки» — переиспользуем тот же ответ.
  const snapshot = useApi<Snapshot>(id ? '/stock/snapshot' : null)
  const movements = useApi<MovementsResponse>(id ? `/stock/items/${id}/movements?limit=100` : null)
  const usage = useApi<UsageResponse>(id ? `/stock/items/${id}/usage` : null)

  const snapshotData = snapshot.data
  const snapItem = snapshotData?.items.find((x) => x.id === id) ?? null
  const unit = snapItem?.unit ?? ''

  return (
    <Drawer open={!!item} onClose={onClose} title={item ? `Позиция: ${item.name}` : 'Позиция'} wide>
      <div className="space-y-3">
        {item?.groupName && <div className="text-[13px] text-ink-secondary">Группа: <span className="font-medium text-ink">{item.groupName}</span></div>}
        <Tabs items={TABS.map((t) => ({ key: t.key, label: t.label }))} value={tab} onChange={(k) => setTab(k as TabKey)} />

        {tab === 'balances' && (
          <section className="space-y-3">
            {snapshot.loading && !snapshot.data && <Skeleton className="h-24" />}
            {snapshot.error && <ErrorBox message={snapshot.error} onRetry={snapshot.reload} />}
            {snapshot.data && !snapItem && (
              <Banner tone="warn">Позиция не найдена в снимке склада: возможно, она отключена.</Banner>
            )}
            {snapItem && (
              <>
                <div className="grid gap-2 sm:grid-cols-3">
                  <Kpi label="Всего на складе" value={`${fmtNum(snapItem.total)}${unit ? ` ${unit}` : ''}`} />
                  <Kpi label="Учётная цена" value={snapItem.avgCostKop ? `${fmtKop(snapItem.avgCostKop)} ₽` : '—'} />
                  <Kpi label="Партий с остатком" value={String(sortedBatches(snapItem).length)} />
                </div>
                <div>
                  <h4 className="mb-1 text-sm font-semibold">По точкам</h4>
                  {snapshotData && snapshotData.stores.length ? (
                    <ul className="divide-y divide-line rounded-xl border border-line">
                      {snapshotData.stores.map((s) => {
                        const qty = storeBalance(snapItem, s.uuid)
                        const consumed = snapItem.consumed24?.[s.uuid]
                        return (
                          <li key={s.uuid} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                            <span className="truncate">{s.name}</span>
                            <span className="shrink-0 tabular-nums">
                              {qty == null ? '—' : `${fmtNum(qty)}${unit ? ` ${unit}` : ''}`}
                              {consumed ? <span className="ml-2 text-ink-tertiary">−{fmtNum(consumed)} за сутки</span> : null}
                            </span>
                          </li>
                        )
                      })}
                    </ul>
                  ) : (
                    <p className="text-sm text-ink-secondary">Точек нет — остаток общий.</p>
                  )}
                </div>
                <div>
                  <h4 className="mb-1 text-sm font-semibold">Партии</h4>
                  {sortedBatches(snapItem).length ? (
                    <ul className="divide-y divide-line rounded-xl border border-line">
                      {sortedBatches(snapItem).map((b) => (
                        <li key={b.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                          <span className="min-w-0 truncate">
                            {b.lotCode ? `${b.lotCode} · ` : ''}
                            {b.expiresAt ? `до ${fmtDateTime(b.expiresAt)}` : 'без срока'}
                          </span>
                          <span className="shrink-0 tabular-nums">
                            {fmtNum(b.qtyLeft)}{unit ? ` ${unit}` : ''}
                            {b.unitCostKop ? <span className="ml-2 text-ink-tertiary">{fmtKop(b.unitCostKop)} ₽</span> : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-ink-secondary">Партий с остатком нет.</p>
                  )}
                </div>
              </>
            )}
          </section>
        )}

        {tab === 'movements' && (
          <section className="space-y-2">
            {movements.loading && !movements.data && <Skeleton className="h-24" />}
            {movements.error && <ErrorBox message={movements.error} onRetry={movements.reload} />}
            {movements.data && (
              <>
                <p className="text-[12px] text-ink-secondary">
                  Всего движений: {fmtNum(movements.data.total)}. Показаны последние {movements.data.movements.length}.
                  {(() => {
                    const s = movementSummary(movements.data.movements)
                    return s.count
                      ? ` Приход ${fmtNum(s.inQty)}, расход ${fmtNum(s.outQty)}${unit ? ` ${unit}` : ''}.`
                      : ''
                  })()}
                </p>
                {movements.data.movements.length ? (
                  <ul className="divide-y divide-line rounded-xl border border-line">
                    {movements.data.movements.map((m) => (
                      <li key={m.id} className="flex items-start justify-between gap-2 px-3 py-2 text-sm">
                        <span className="min-w-0">
                          <span className="font-medium">{movementKindLabel(m.kind)}</span>
                          {m.note ? <span className="text-ink-secondary"> · {m.note}</span> : null}
                          <span className="block text-[12px] text-ink-tertiary">
                            {fmtDateTime(m.at)}
                            {m.docType ? ` · ${m.docType}` : ''}
                            {m.docId ? ` №${m.docId}` : ''}
                          </span>
                        </span>
                        <span
                          className="shrink-0 font-semibold tabular-nums"
                          style={{ color: m.qty < 0 ? 'var(--red)' : 'var(--green)' }}
                        >
                          {movementSign(m.qty)}{fmtNum(Math.abs(m.qty))}{unit ? ` ${unit}` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState title="Движений нет" text="Позиция ещё не участвовала ни в приёмке, ни в списаниях." />
                )}
              </>
            )}
          </section>
        )}

        {tab === 'usage' && (
          <section className="space-y-2">
            {usage.loading && !usage.data && <Skeleton className="h-24" />}
            {usage.error && <ErrorBox message={usage.error} onRetry={usage.reload} />}
            {usage.data && (
              usage.data.cards.length ? (
                <ul className="divide-y divide-line rounded-xl border border-line">
                  {usage.data.cards.map((c) => (
                    <li key={`${c.cardId}-${c.qtyBrutto}`} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="font-medium">{c.cardName}</span>
                        <span className="block text-[12px] text-ink-tertiary">
                          {c.productName ? `товар: ${c.productName}` : 'не привязана к товару'}
                          {c.cardKind !== 'dish' ? ` · ${c.cardKind}` : ''}
                        </span>
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {usagePerUnit(c)}{unit ? ` ${unit}` : ''}
                        <span className="ml-1 text-ink-tertiary">/ шт</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState
                  title="В техкартах не используется"
                  text="Позиция есть на складе, но ни одна техкарта её не расходует — продажи её не списывают."
                />
              )
            )}
          </section>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>Закрыть</Button>
        </div>
      </div>
    </Drawer>
  )
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line p-3">
      <div className="text-[12px] font-medium text-ink-tertiary">{label}</div>
      <div className="mt-0.5 font-semibold tabular-nums">{value}</div>
    </div>
  )
}

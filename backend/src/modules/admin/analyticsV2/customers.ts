/**
 * Гости по картам лояльности: новые/вернувшиеся, частота, отток, RFM.
 * Источник — sales_receipts.card_id (карта из чека кассы). Гости без карты считаются отдельно.
 */
import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'

const DAY = 86_400_000

export type CardRow = {
  cardId: string
  visits: number
  revenue: number
  avgCheck: number
  lastAt: number
  recencyDays: number
  isNew: boolean
  segment: string
}

function mask(cardId: string): string {
  const s = cardId.trim()
  if (s.length <= 4) return `•••• ${s}`
  return `•••• ${s.slice(-4)}`
}

function rfmSegment(recencyDays: number, visits: number, revenue: number, avgCheck: number): string {
  if (visits >= 6 && recencyDays <= 30) return 'Чемпионы'
  if (visits >= 3 && recencyDays <= 45) return 'Лояльные'
  if (recencyDays <= 30) return 'Новички'
  if (recencyDays > 90) return 'Спящие'
  if (revenue > avgCheck * 3) return 'Крупные чеки'
  return 'Под риском'
}

export function customers(db: Database.Database, ctx: Ctx) {
  const sc = storeClause(ctx)
  const r = ctx.range

  const sellNoCard = db
    .prepare(
      `SELECT COUNT(*) n, COALESCE(SUM(net_kop),0) rev, COALESCE(SUM(CASE WHEN card_id IS NOT NULL THEN 1 ELSE 0 END),0) withCard
         FROM sales_receipts WHERE type='SELL' AND closed_at>=? AND closed_at<? ${sc.sql}`,
    )
    .get(r.fromMs, r.toMs, ...sc.args) as { n: number; rev: number; withCard: number }

  const inRange = db
    .prepare(
      `SELECT card_id cardId, COUNT(*) visits, COALESCE(SUM(net_kop),0) revenue, MAX(closed_at) lastAt
         FROM sales_receipts
        WHERE type='SELL' AND card_id IS NOT NULL AND closed_at>=? AND closed_at<? ${sc.sql}
        GROUP BY card_id`,
    )
    .all(r.fromMs, r.toMs, ...sc.args) as { cardId: string; visits: number; revenue: number; lastAt: number }[]

  // Первый чек карты за всю историю: так «новый» остаётся новым независимо от выбранного периода.
  const firsts = new Map<string, number>()
  if (inRange.length) {
    const ids = inRange.map((c) => c.cardId)
    const CHUNK = 400
    for (let i = 0; i < ids.length; i += CHUNK) {
      const part = ids.slice(i, i + CHUNK)
      const rows = db
        .prepare(
          `SELECT card_id cardId, MIN(closed_at) first FROM sales_receipts
            WHERE type='SELL' AND card_id IN (${part.map(() => '?').join(',')})
            GROUP BY card_id`,
        )
        .all(...part) as { cardId: string; first: number }[]
      for (const row of rows) firsts.set(row.cardId, Number(row.first))
    }
  }

  const totalRevenue = inRange.reduce((s, c) => s + c.revenue, 0)
  const avgCheck = sellNoCard.n > 0 ? Math.round(sellNoCard.rev / sellNoCard.n) : 0
  const list: CardRow[] = inRange.map((c) => {
    const first = firsts.get(c.cardId) ?? c.lastAt
    const recencyDays = Math.max(0, Math.floor((ctx.now - c.lastAt) / DAY))
    const checks = c.visits > 0 ? Math.round(c.revenue / c.visits) : 0
    return {
      cardId: c.cardId,
      visits: c.visits,
      revenue: c.revenue,
      avgCheck: checks,
      lastAt: c.lastAt,
      recencyDays,
      isNew: first >= r.fromMs,
      segment: rfmSegment(recencyDays, c.visits, c.revenue, avgCheck),
    }
  })

  const newCards = list.filter((c) => c.isNew)
  const returning = list.filter((c) => !c.isNew)
  const repeat = list.filter((c) => c.visits >= 2)

  const byVisits = [
    { label: '1 чек', value: list.filter((c) => c.visits === 1).length },
    { label: '2 чека', value: list.filter((c) => c.visits === 2).length },
    { label: '3–5 чеков', value: list.filter((c) => c.visits >= 3 && c.visits <= 5).length },
    { label: '6+ чеков', value: list.filter((c) => c.visits >= 6).length },
  ]
  const byRecency = [
    { label: 'до 7 дней', value: list.filter((c) => c.recencyDays <= 7).length },
    { label: '8–30 дней', value: list.filter((c) => c.recencyDays > 7 && c.recencyDays <= 30).length },
    { label: '31–90 дней', value: list.filter((c) => c.recencyDays > 30 && c.recencyDays <= 90).length },
    { label: 'больше 90', value: list.filter((c) => c.recencyDays > 90).length },
  ]
  const segments = [...new Set(list.map((c) => c.segment))].map((name) => {
    const rows = list.filter((c) => c.segment === name)
    return {
      name,
      cards: rows.length,
      revenue: rows.reduce((s, c) => s + c.revenue, 0),
      sharePct: totalRevenue > 0 ? Math.round((rows.reduce((s, c) => s + c.revenue, 0) / totalRevenue) * 1000) / 10 : 0,
    }
  }).sort((a, b) => b.revenue - a.revenue)

  const top = [...list].sort((a, b) => b.revenue - a.revenue).slice(0, ctx.limit).map((c) => ({
    ...c,
    cardMasked: mask(c.cardId),
  }))

  return {
    totals: {
      receipts: sellNoCard.n,
      revenue: sellNoCard.rev,
      receiptsWithCard: sellNoCard.withCard,
      identifiedPct: sellNoCard.n > 0 ? Math.round((sellNoCard.withCard / sellNoCard.n) * 1000) / 10 : null,
      cards: list.length,
      newCards: newCards.length,
      returningCards: returning.length,
      repeatPct: list.length > 0 ? Math.round((repeat.length / list.length) * 1000) / 10 : null,
      cardRevenue: totalRevenue,
      cardRevenueSharePct: sellNoCard.rev > 0 ? Math.round((totalRevenue / sellNoCard.rev) * 1000) / 10 : null,
      avgVisits: list.length > 0 ? Math.round((list.reduce((s, c) => s + c.visits, 0) / list.length) * 10) / 10 : null,
      avgCardCheck: list.length > 0 ? Math.round(totalRevenue / list.reduce((s, c) => s + c.visits, 0)) : null,
    },
    byVisits,
    byRecency,
    segments,
    top,
  }
}

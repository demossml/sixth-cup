import type Database from 'better-sqlite3'

export function loyaltyProgress(db: Database.Database, userId: number) {
  const card = db.prepare('SELECT paid_total AS paidTotal, free_used AS freeUsed FROM cards WHERE user_id=?').get(userId) as { paidTotal: number; freeUsed: number } | undefined
  const levels = db.prepare('SELECT code, title, min_cups AS minCups, perks FROM loyalty_levels ORDER BY sort_order, min_cups').all() as Array<{ code: string; title: string; minCups: number; perks: string | null }>
  const cups = Number(card?.paidTotal ?? 0)
  const freeUsed = Number(card?.freeUsed ?? 0)
  let current = levels[0] ?? null
  for (const l of levels) if (cups >= Number(l.minCups)) current = l
  const next = levels.find((l) => Number(l.minCups) > cups) ?? null
  const cupsToNext = next ? Math.max(0, Number(next.minCups) - cups) : 0
  const progress = next && Number(next.minCups) > 0 ? Math.min(1, cups / Number(next.minCups)) : 1
  return { cups, freeUsed, current, next, cupsToNext, progress, levels }
}

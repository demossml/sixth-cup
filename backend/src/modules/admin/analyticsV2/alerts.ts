/**
 * Сигналы по данным: короткий список «что требует внимания» на вкладке «Пульс».
 * Правила намеренно простые и объяснимые — без ML, чтобы владелец понимал каждую цифру.
 */
import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'
import { quality, totals } from './reports'

export type Alert = {
  code: string
  level: 'bad' | 'warn' | 'info'
  title: string
  detail: string
  /** Куда смотреть: вкладка страницы аналитики. */
  tab?: 'pulse' | 'menu' | 'stores' | 'quality' | 'customers' | 'margin'
  /** Что сделать владельцу/менеджеру. */
  action?: string
}

const rub = (kop: number) => `${(Math.round(kop) / 100).toLocaleString('ru-RU', { maximumFractionDigits: 0 })} ₽`
const pct = (v: number) => `${String(Math.round(v * 10) / 10).replace('.', ',')}%`

function dailyRevenue(db: Database.Database, ctx: Ctx, fromMs: number, toMs: number) {
  const sc = storeClause(ctx)
  return db
    .prepare(
      `SELECT local_day day, local_dow dow, SUM(net_kop) revenue, COUNT(*) checks
         FROM sales_receipts WHERE closed_at>=? AND closed_at<? ${sc.sql}
        GROUP BY local_day ORDER BY local_day`,
    )
    .all(fromMs, toMs, ...sc.args) as { day: string; dow: number; revenue: number; checks: number }[]
}

export function alerts(db: Database.Database, ctx: Ctx): { rows: Alert[] } {
  const rows: Alert[] = []
  const q = quality(db, ctx)
  const t = totals(db, ctx, ctx.range)

  if (q.coveragePct != null && q.coveragePct < 98) {
    rows.push({
      code: 'coverage',
      level: q.coveragePct < 90 ? 'bad' : 'warn',
      title: 'Данные неполные',
      detail: `В аналитике ${q.receipts} из ${q.sourceDocs} чеков периода (${pct(q.coveragePct)}). Часть чеков кассы не попала в факты.`,
      action: 'Запустите backfill/проверьте опрос Evotor по точке.',
      tab: 'quality',
    })
  }

  if (t.sellRevenue > 0) {
    const refundShare = (t.refundKop / t.sellRevenue) * 100
    if (refundShare >= 5) {
      rows.push({
        code: 'refund_share',
        level: refundShare >= 10 ? 'bad' : 'warn',
        title: 'Много возвратов',
        detail: `Возвраты ${rub(t.refundKop)} — ${pct(refundShare)} от выручки продаж (${t.refunds} чеков).`,
        action: 'Проверьте причины возвратов и корректность чеков.',
        tab: 'pulse',
      })
    }
    if (t.revenue + t.discount > 0) {
      const discShare = (t.discount / (t.revenue + t.discount)) * 100
      if (discShare >= 15) {
        rows.push({
          code: 'discount_share',
          level: 'warn',
          title: 'Скидки съедают выручку',
          detail: `Скидки ${rub(t.discount)} — ${pct(discShare)} от суммы до скидок.`,
          action: 'Проверьте активные скидки и акции.',
          tab: 'pulse',
        })
      }
    }
  }

  // Последний полный день против средней выручки того же дня недели за прошлые 4 недели.
  // Сегодняшний (незакрытый) день в сравнение не берём — иначе каждый день выглядит как «провал».
  const allDays = dailyRevenue(db, ctx, ctx.range.fromMs, ctx.range.toMs)
  const todayOngoing = Math.abs(ctx.range.toMs - ctx.now) < 60_000
  const days = todayOngoing ? allDays.slice(0, -1) : allDays
  if (days.length >= 3) {
    const last = days[days.length - 1]
    const prev = dailyRevenue(db, ctx, ctx.range.fromMs - 28 * 86_400_000, ctx.range.fromMs)
      .filter((d) => d.dow === last.dow && d.day !== last.day)
      .slice(-4)
    if (prev.length >= 2) {
      const base = prev.reduce((s, d) => s + d.revenue, 0) / prev.length
      if (base > 0) {
        const drop = ((last.revenue - base) / base) * 100
        if (drop <= -30) {
          rows.push({
            code: 'day_drop',
            level: drop <= -50 ? 'bad' : 'warn',
            title: 'Провал по дню',
            detail: `${last.day}: ${rub(last.revenue)} против ${rub(Math.round(base))} в среднем по этому дню недели (${pct(drop)}).`,
            action: 'Проверьте часы работы, персонал, кассу и наличие товаров.',
            tab: 'pulse',
          })
        }
      }
    }
  }

  const zeroDays = days.filter((d) => d.checks === 0)
  if (zeroDays.length) {
    rows.push({
      code: 'zero_days',
      level: 'warn',
      title: 'Дни без чеков',
      detail: `${zeroDays.length} дн. без продаж: ${zeroDays.slice(0, 5).map((d) => d.day).join(', ')}${zeroDays.length > 5 ? '…' : ''}.`,
      action: 'Проверьте, работала ли точка и приходили ли чеки.',
      tab: 'quality',
    })
  }

  const noLines = q.receiptsWithoutLines
  if (noLines > 0) {
    rows.push({
      code: 'no_lines',
      level: 'warn',
      title: 'Чеки без позиций',
      detail: `У ${noLines} чеков нет строк — отчёт по меню и марже неполный.`,
      action: 'Переразберите чеки/проверьте импорт позиций.',
      tab: 'quality',
    })
  }

  return { rows }
}

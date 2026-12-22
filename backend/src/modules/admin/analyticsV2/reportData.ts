/** Наборы таблиц для PDF-экспорта вкладок аналитики. */
import type Database from 'better-sqlite3'
import { bad } from '../../../lib/errors'
import type { Ctx } from './query'
import { heatmap, products, quality, stores, summary, timeseries } from './reports'
import { margin } from './margin'
import { customers } from './customers'
import { cashReturns, cashShifts, cashSummary } from './cash'
import { stockSummary } from './stockSummary'
import { buildPeaks } from './peaks'
import { sellerSalesRating } from '../../agent/salesSellers'
import type { PdfColumn, PdfReportInput, PdfTableSection } from './reportPdf'

const kop = (v: unknown) => Math.round(Number(v ?? 0)) / 100

function section(title: string, columns: PdfColumn[], rows: Array<Record<string, unknown>>): PdfTableSection {
  return { title, columns, rows }
}

export function buildAdminReportPdf(db: Database.Database, ctx: Ctx, tabRaw: string, query: Record<string, string>): PdfReportInput {
  const tab = tabRaw || 'overview'
  const range = `${ctx.range.fromDay} — ${ctx.range.toDay}`
  const base = {
    title: '6.7 Coffee · Аналитика',
    subtitle: `${tab} · ${range} · ${ctx.tz}`,
    landscape: true,
    footer: '6.7 Coffee · Аналитика',
  }
  const sections: PdfTableSection[] = []

  if (tab === 'sellers') {
    const storeUuid = (query.storeUuid || (query.stores ?? '').split(',').filter(Boolean)[0] || (ctx.stores?.[0] ?? '')).trim()
    if (!storeUuid) {
      sections.push(section('Продавцы', [{ key: 'm', label: 'Сообщение' }], [{ m: 'Выберите одну точку для отчёта по продавцам' }]))
    } else {
      const data = sellerSalesRating(db, {
        storeUuid,
        ...(query.month ? { month: query.month } : { fromDay: query.from || ctx.range.fromDay, toDay: query.to || ctx.range.toDay }),
      }) as unknown as {
        storeName: string; from: string; to: string; sellers: Array<Record<string, unknown>>
        totals: Record<string, unknown>; unattributed: Record<string, unknown> | null
      }
      const rows = [...data.sellers, ...(data.unattributed ? [data.unattributed] : [])]
      sections.push(section(`Продавцы · ${data.storeName} · ${data.from} — ${data.to}`, [
        { key: 'rank', label: '#', align: 'right', width: 26 },
        { key: 'sellerName', label: 'Продавец', width: 130 },
        { key: 'salesCount', label: 'Чеков', align: 'right', width: 55 },
        { key: 'shiftsCount', label: 'Смен', align: 'right', width: 55 },
        { key: 'itemsQty', label: 'Позиций', align: 'right', width: 65 },
        { key: 'itemsQtyPerShift', label: 'Позиц/смена', align: 'right', width: 70 },
        { key: 'itemsPerCheck', label: 'Поз/чек', align: 'right', width: 55 },
        { key: 'dessertQty', label: 'Десерты шт', align: 'right', width: 70 },
        { key: 'dessertQtyPerShift', label: 'Десерты/смена', align: 'right', width: 80 },
        { key: 'dessertAttachPct', label: 'Десерты %', align: 'right', width: 65 },
        { key: 'newCardsAttributedCount', label: 'Новые карты', align: 'right', width: 75 },
        { key: 'newCardsPerShift', label: 'Карты/смена', align: 'right', width: 80 },
        { key: 'sellRevenueKop', label: 'Выручка ₽', align: 'right', width: 90 },
        { key: 'avgCheckKop', label: 'Средний чек ₽', align: 'right', width: 90 },
        { key: 'refundKop', label: 'Возвраты ₽', align: 'right', width: 80 },
      ], rows.map((r) => ({
        rank: r.rank ?? '', sellerName: r.sellerName ?? '',
        salesCount: r.salesCount ?? 0, shiftsCount: r.shiftsCount ?? 0,
        itemsQty: r.itemsQty ?? 0, itemsQtyPerShift: r.itemsQtyPerShift ?? 0, itemsPerCheck: r.itemsPerCheck ?? 0,
        dessertQty: r.dessertQty ?? 0, dessertQtyPerShift: r.dessertQtyPerShift ?? 0, dessertAttachPct: r.dessertAttachPct ?? 0,
        newCardsAttributedCount: r.newCardsAttributedCount ?? 0, newCardsPerShift: r.newCardsPerShift ?? 0,
        sellRevenueKop: kop(r.sellRevenueKop), avgCheckKop: kop(r.avgCheckKop), refundKop: kop(r.refundKop),
      }))))
      sections.push(section('Итого', [{ key: 'k', label: 'Показатель' }, { key: 'v', label: 'Значение', align: 'right' }], [
        { k: 'Продаж (чеков)', v: data.totals.salesCount ?? 0 },
        { k: 'Позиций', v: data.totals.itemsQty ?? 0 },
        { k: 'Десерты, шт', v: data.totals.dessertQty ?? 0 },
        { k: 'Новые карты', v: data.totals.newCardsCount ?? 0 },
        { k: 'Выручка, ₽', v: kop(data.totals.sellRevenueKop) },
        { k: 'Новые карты без продавца', v: data.totals.newCardsUnattributedCount ?? 0 },
      ]))
    }
    return { ...base, title: `6.7 Coffee · Продавцы · ${range}`, sections }
  }

  if (tab === 'peaks') {
    const p = buildPeaks(db, ctx, { grain: 'hour', mode: 'avg', breakMinutes: 30 })
    const cells = p.cells as unknown as Array<Record<string, unknown>>
    sections.push(section('Пики продаж по часам', [
      { key: 'dow', label: 'День', width: 45 }, { key: 'label', label: 'Слот', width: 55 },
      { key: 'revenue', label: 'Выручка ₽', align: 'right', width: 90 }, { key: 'checks', label: 'Чеки', align: 'right', width: 55 },
      { key: 'cups', label: 'Чашки', align: 'right', width: 55 }, { key: 'staffStatus', label: 'Сотрудники', width: 90 },
    ], cells.filter((x) => x.open).map((x) => ({ dow: ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'][Number(x.dow)] ?? x.dow, label: x.label, revenue: kop(x.avgRevenue), checks: x.avgChecks ?? x.checks, cups: x.cups, staffStatus: x.staffStatus }))))
    return { ...base, title: `6.7 Coffee · Пики продаж · ${range}`, sections }
  }

  if (tab === 'menu') {
    const p = products(db, ctx)
    const m = margin(db, ctx)
    const byKey = new Map((m.rows as Array<Record<string, unknown>>).map((r) => [String(r.key), r]))
    sections.push(section('Меню: продажи и маржа', [
      { key: 'name', label: 'Позиция', width: 170 }, { key: 'category', label: 'Группа', width: 100 },
      { key: 'qty', label: 'Шт', align: 'right', width: 55 }, { key: 'revenue', label: 'Выручка ₽', align: 'right', width: 90 },
      { key: 'profit', label: 'Прибыль ₽', align: 'right', width: 90 }, { key: 'marginPct', label: 'Маржа %', align: 'right', width: 65 },
    ], (p.rows as Array<Record<string, unknown>>).map((r) => {
      const mr = byKey.get(String(r.key)) as Record<string, unknown> | undefined
      return { name: r.name, category: r.category, qty: r.qty, revenue: kop(r.revenue), profit: mr?.profit == null ? '' : kop(mr.profit), marginPct: mr?.marginPct ?? '' }
    })))
    return { ...base, title: `6.7 Coffee · Меню и маржа · ${range}`, sections }
  }

  if (tab === 'guests') {
    const c = customers(db, ctx)
    sections.push(section('Гости', [{ key: 'k', label: 'Показатель' }, { key: 'v', label: 'Значение', align: 'right' }], Object.entries(c.totals as Record<string, unknown>).map(([k, v]) => ({ k, v }))))
    sections.push(section('Топ гостей', [
      { key: 'cardMasked', label: 'Карта', width: 110 }, { key: 'visits', label: 'Визитов', align: 'right', width: 65 },
      { key: 'revenue', label: 'Выручка ₽', align: 'right', width: 90 }, { key: 'avgCheck', label: 'Средний чек ₽', align: 'right', width: 100 },
      { key: 'segment', label: 'Сегмент', width: 110 },
    ], (c.top as Array<Record<string, unknown>>).map((r) => ({ cardMasked: r.cardMasked, visits: r.visits, revenue: kop(r.revenue), avgCheck: kop(r.avgCheck), segment: r.segment }))))
    return { ...base, title: `6.7 Coffee · Гости · ${range}`, sections }
  }

  if (tab === 'stores') {
    const s = stores(db, ctx)
    sections.push(section('Точки', [
      { key: 'name', label: 'Точка', width: 180 }, { key: 'revenue', label: 'Выручка ₽', align: 'right', width: 100 },
      { key: 'checks', label: 'Чеки', align: 'right', width: 70 }, { key: 'avgCheck', label: 'Средний чек ₽', align: 'right', width: 100 },
      { key: 'cups', label: 'Чашки', align: 'right', width: 70 },
    ], (s.rows as Array<Record<string, unknown>>).map((r) => ({ name: r.name, revenue: kop(r.revenue), checks: r.checks, avgCheck: kop(r.avgCheck), cups: r.cups }))))
    return { ...base, title: `6.7 Coffee · Точки · ${range}`, sections }
  }

  if (tab === 'cash') {
    const cs = cashSummary(db, ctx)
    const shifts = cashShifts(db, ctx)
    const returns = cashReturns(db, ctx)
    sections.push(section('Касса: итоги', [{ key: 'k', label: 'Показатель' }, { key: 'v', label: 'Значение', align: 'right' }], Object.entries(cs as Record<string, unknown>).filter(([k]) => !['meta','series','days'].includes(k)).map(([k, v]) => ({ k, v: typeof v === 'object' ? JSON.stringify(v) : v }))))
    sections.push(section('Смены', [
      { key: 'storeName', label: 'Точка', width: 110 }, { key: 'sessionNumber', label: 'Смена', width: 70 },
      { key: 'openedByName', label: 'Открыл', width: 100 }, { key: 'status', label: 'Статус', width: 65 },
      { key: 'revenueKop', label: 'Выручка ₽', align: 'right', width: 90 },
    ], (shifts.rows as Array<Record<string, unknown>>).map((r) => ({ ...r, revenueKop: r.revenueKop == null ? '' : kop(r.revenueKop) }))))
    sections.push(section('Возвраты', [
      { key: 'storeUuid', label: 'Точка', width: 110 }, { key: 'employeeName', label: 'Сотрудник', width: 110 },
      { key: 'amountKop', label: 'Сумма ₽', align: 'right', width: 90 }, { key: 'docId', label: 'Документ', width: 130 },
    ], (returns.rows as Array<Record<string, unknown>>).map((r) => ({ ...r, amountKop: kop(Math.abs(Number(r.totalKop ?? 0))) }))))
    return { ...base, title: `6.7 Coffee · Касса · ${range}`, sections }
  }

  if (tab === 'stock') {
    const st = stockSummary(db, ctx) as Record<string, unknown> | null
    if (!st) sections.push(section('Склад', [{ key: 'm', label: 'Сообщение' }], [{ m: 'Нет данных склада' }]))
    else {
      sections.push(section('Склад: сводка', [{ key: 'k', label: 'Показатель' }, { key: 'v', label: 'Значение', align: 'right' }], Object.entries(st).filter(([, v]) => typeof v !== 'object').map(([k, v]) => ({ k, v }))))
      for (const [title, key] of [['Низкие остатки', 'lowItems'], ['Отрицательные остатки', 'negativeItems'], ['Сроки годности', 'expiring']] as const) {
        const rows = (st[key] ?? []) as Array<Record<string, unknown>>
        if (rows.length) sections.push(section(title, [{ key: 'name', label: 'Позиция', width: 220 }, { key: 'qty', label: 'Количество', align: 'right', width: 90 }, { key: 'expiresAt', label: 'Годен до', width: 130 }], rows.map((r) => ({ name: r.name, qty: r.qty ?? r.qtyLeft, expiresAt: r.expiresAt ? new Date(Number(r.expiresAt)).toLocaleDateString('ru-RU') : '' }))))
      }
    }
    return { ...base, title: `6.7 Coffee · Склад · ${range}`, sections }
  }

  if (tab === 'quality') {
    const q = quality(db, ctx) as Record<string, unknown>
    sections.push(section('Качество данных', [{ key: 'k', label: 'Показатель' }, { key: 'v', label: 'Значение', align: 'right' }], Object.entries(q).map(([k, v]) => ({ k, v: typeof v === 'object' ? JSON.stringify(v) : v }))))
    return { ...base, title: `6.7 Coffee · Качество данных · ${range}`, sections }
  }

  // overview
  const s = summary(db, ctx) as Dictionary
  const t = timeseries(db, ctx) as Dictionary
  const h = heatmap(db, ctx) as Dictionary
  const kpis = (s.kpis ?? []) as Array<Record<string, unknown>>
  sections.push(section('Ключевые показатели', [{ key: 'key', label: 'Показатель' }, { key: 'value', label: 'Значение', align: 'right' }, { key: 'prev', label: 'Прошлый период', align: 'right' }], kpis))
  sections.push(section('Выручка по дням', [{ key: 't', label: 'Период' }, { key: 'revenue', label: 'Выручка ₽', align: 'right' }, { key: 'checks', label: 'Чеки', align: 'right' }], ((t.points ?? []) as Array<Record<string, unknown>>).map((r) => ({ t: r.t, revenue: kop(r.revenue), checks: r.checks }))))
  sections.push(section('Теплокарта (сводка)', [{ key: 'd', label: 'День' }, { key: 'h', label: 'Час' }, { key: 'revenue', label: 'Выручка ₽', align: 'right' }], ((h.cells ?? []) as Array<Record<string, unknown>>).slice(0, 500).map((r) => ({ d: r.d, h: r.h, revenue: kop(r.revenue) }))))
  return { ...base, title: `6.7 Coffee · Аналитика · ${range}`, sections }
}

type Dictionary = Record<string, unknown>

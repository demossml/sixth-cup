/**
 * P02: ручной бэкфилл отчётных продаж (`sales_lines`) из уже сохранённых чеков.
 *
 * Только админ-токен (router монтируется внутрь `/api/admin`, где уже стоит `adminAuth`).
 * Только POST: `{ from?: ISO|null, to?: ISO|null, dryRun?: boolean }`.
 * По умолчанию `dryRun: true` — случайно не запишет ничего.
 */
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { backfillSalesLines } from './salesLines'

const isoDate = z
  .string()
  .min(4)
  .max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Ожидается ISO-дата')

const backfillSchema = z
  .object({
    from: isoDate.nullish(),
    to: isoDate.nullish(),
    dryRun: z.boolean().optional(),
    limit: z.number().int().min(1).max(50_000).optional(),
  })
  .passthrough()

export const adminSalesLines = new Hono().post(
  '/sales-lines/backfill',
  zValidator('json', backfillSchema),
  (c) => {
    const body = c.req.valid('json') as {
      from?: string | null
      to?: string | null
      dryRun?: boolean
      limit?: number
    }
    const fromMs = body.from ? Date.parse(body.from) : null
    const toMs = body.to ? Date.parse(body.to) : null
    if (fromMs != null && toMs != null && fromMs > toMs) {
      return c.json({ ok: false, error: 'bad_range', message: 'from позже to' }, 400)
    }
    const result = backfillSalesLines(db as never, {
      fromMs,
      toMs,
      // Без явного false — только подсчёт.
      dryRun: body.dryRun !== false,
      limit: body.limit,
    })
    return c.json({ ok: true, ...result })
  },
)

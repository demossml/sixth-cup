import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { StockEngine } from '../stock/engine'

export const adminStockCoreRoutes = new Hono()
  .get('/stock/exceptions', (c) => {
    const statusRaw = c.req.query('status')
    const status = statusRaw === 'resolved' || statusRaw === 'ignored' ? statusRaw : 'open'
    const engine = new StockEngine(db)
    return c.json({ ok: true, status, exceptions: engine.listExceptions(status) })
  })
  .post('/stock/exceptions/:id/resolve', zValidator('json', z.object({
    status: z.enum(['resolved', 'ignored']).optional(),
    note: z.string().max(1000).optional(),
  })), (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id) || id <= 0) return c.json({ ok: false, error: 'invalid_id' }, 400)
    const body = c.req.valid('json')
    const actor = String((c as unknown as { get: (k: string) => unknown }).get('adminRole') ?? 'admin')
    const engine = new StockEngine(db)
    const ok = engine.resolveException(id, actor, body.status ?? 'resolved', body.note)
    if (!ok) return c.json({ ok: false, error: 'not_found' }, 404)
    return c.json({ ok: true })
  })
  .get('/stock/reconciliation', (c) => {
    const storeUuid = c.req.query('storeUuid')?.trim() || null
    const engine = new StockEngine(db)
    return c.json(engine.reconcile(storeUuid))
  })

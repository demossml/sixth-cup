import { Hono } from 'hono'
import { db } from '../../db'
import { redactDeep, redactSecrets, scanInjection } from './security'
import { getAiTool, listAiTools, mcpToolDefs, validateToolArgs } from './tools/registry'
import './tools/business'
import { GLOSSARY } from './tools/business'
import { verifyAgentToken, type AgentToken } from '../agent/tokens'
import { recordToolRun } from './observability'
import { checkRateLimit } from './rateLimit'

type Rpc = { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> }
function allowedRead(t: AgentToken): boolean { return t.scopes.includes('mcp:read') }
function allowedPropose(t: AgentToken): boolean { return t.scopes.includes('mcp:propose') }
function rpcOk(id: unknown, result: unknown) { return { jsonrpc: '2.0', id, result } }
function rpcErr(id: unknown, code: number, message: string) { return { jsonrpc: '2.0', id: id ?? null, error: { code, message } } }

export const mcpRoutes = new Hono()
mcpRoutes.post('/', async (c) => {
  const auth = c.req.header('Authorization') ?? ''
  const raw = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  const token = raw ? verifyAgentToken(db, raw) : null
  if (!token || !allowedRead(token)) return c.json(rpcErr(null, -32001, 'Unauthorized'), 401)
  const rl = checkRateLimit(`mcp:${token.id}`, 60, 60_000)
  if (!rl.allowed) { c.header('Retry-After', String(rl.retryAfterSec)); return c.json(rpcErr(null, -32029, 'Rate limit exceeded'), 429) }
  let body: Rpc
  try { body = await c.req.json() as Rpc } catch { return c.json(rpcErr(null, -32700, 'Parse error'), 400) }
  const id = body.id; const method = body.method ?? ''; const params = body.params ?? {}
  if (method === 'notifications/initialized') return c.json({ jsonrpc: '2.0', result: {} })
  if (method === 'initialize') return c.json(rpcOk(id, { protocolVersion: '2025-06-18', capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: 'sixth-cup-griha', version: '1.0.0' } }))
  if (method === 'tools/list') return c.json(rpcOk(id, { tools: mcpToolDefs(allowedPropose(token)) }))
  if (method === 'resources/list') return c.json(rpcOk(id, { resources: [{ uri: 'coffee://glossary', name: 'Glossary', description: 'Определения метрик 6.7 Coffee', mimeType: 'application/json' }] }))
  if (method === 'resources/read') {
    if (params.uri === 'coffee://glossary') return c.json(rpcOk(id, { contents: [{ uri: 'coffee://glossary', mimeType: 'application/json', text: JSON.stringify(GLOSSARY) }] }))
    return c.json(rpcErr(id, -32002, 'Resource not found'))
  }
  if (method === 'prompts/list') return c.json(rpcOk(id, { prompts: [{ name: 'daily_brief', description: 'Сводка дня по точке' }, { name: 'margin_audit', description: 'Проверка маржи и себестоимости' }] }))
  if (method === 'prompts/get') {
    const promptName = String(params.name ?? '')
    const known: Record<string, string> = {
      daily_brief: 'Сделай краткую сводку дня по продажам, чекам, марже и проблемным позициям.',
      margin_audit: 'Проверь маржу по товарам, найди позиции без себестоимости и укажи покрытие.',
    }
    const text = known[promptName]
    if (!text) return c.json(rpcErr(id, -32602, `Unknown prompt: ${promptName}`))
    return c.json(rpcOk(id, { description: promptName, messages: [{ role: 'user', content: { type: 'text', text } }] }))
  }
  if (method === 'tools/call') {
    const name = String(params.name ?? ''); const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>
    const tool = getAiTool(name)
    if (!tool) return c.json(rpcErr(id, -32602, `Unknown tool: ${name}`))
    if (tool.mode === 'propose' && !allowedPropose(token)) return c.json(rpcErr(id, -32003, 'Token lacks mcp:propose scope'))
    const started = Date.now()
    const rlTool = checkRateLimit(`mcp:${token.id}:call`, 10, 60_000)
    if (!rlTool.allowed) { c.header('Retry-After', String(rlTool.retryAfterSec)); return c.json(rpcErr(id, -32029, 'Tool rate limit exceeded')) }
    try {
      validateToolArgs(tool, args)
      const out = await tool.execute(args, { db, storeUuids: token.storeUuids, tokenId: token.id, source: 'mcp' })
      const scan = scanInjection(JSON.stringify(out), `tool:${name}`)
      if (scan.blocked) return c.json(rpcErr(id, -32004, 'Tool result blocked by security scan'))
      recordToolRun(db, { turnId: null, tokenId: token.id, storeUuid: token.storeUuids.length === 1 ? token.storeUuids[0] : null, toolName: name, mode: tool.mode, args: redactDeep(args), result: redactDeep(out), ok: true, durationMs: Date.now() - started })
      const text = redactSecrets(JSON.stringify(out))
      return c.json(rpcOk(id, { content: [{ type: 'text', text }], structuredContent: out, isError: false }))
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      recordToolRun(db, { turnId: null, tokenId: token.id, storeUuid: token.storeUuids.length === 1 ? token.storeUuids[0] : null, toolName: name, mode: tool.mode, args: redactDeep(args), result: { error: redactSecrets(msg) }, ok: false, error: redactSecrets(msg), durationMs: Date.now() - started })
      return c.json(rpcOk(id, { content: [{ type: 'text', text: `Ошибка инструмента: ${msg}` }], isError: true }))
    }
  }
  return c.json(rpcErr(id, -32601, `Method not found: ${method}`))
})
mcpRoutes.get('/', (c) => {
  const auth = c.req.header('Authorization') ?? ''
  const raw = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  const token = raw ? verifyAgentToken(db, raw) : null
  if (!token || !allowedRead(token)) return c.json({ error: 'Unauthorized' }, 401)
  return c.json({ ok: true, name: 'sixth-cup-griha-mcp', tools: listAiTools().length })
})

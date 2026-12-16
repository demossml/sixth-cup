import type Database from 'better-sqlite3'

export type ToolMode = 'read' | 'propose'
export type AiToolContext = { db: Database.Database; storeUuids: string[]; tokenId: number | null; source: 'assistant' }
export type AiToolDef = {
  name: string
  description: string
  mode: ToolMode
  inputSchema: Record<string, unknown>
  execute: (args: Record<string, unknown>, ctx: AiToolContext) => Promise<unknown> | unknown
}
const registry = new Map<string, AiToolDef>()
export function registerAiTool(def: AiToolDef): void { registry.set(def.name, def) }
export function listAiTools(): AiToolDef[] { return [...registry.values()] }
export function getAiTool(name: string): AiToolDef | undefined { return registry.get(name) }
export function providerToolName(name: string): string { return name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) }
export function getAiToolByProviderName(name: string): AiToolDef | undefined {
  const direct = getAiTool(name)
  if (direct) return direct
  return [...registry.values()].find((t) => providerToolName(t.name) === name)
}
export function openAiToolDefs(allowPropose = true): Array<Record<string, unknown>> {
  return listAiTools().filter((t) => allowPropose || t.mode === 'read').map((t) => ({
    type: 'function',
    function: { name: providerToolName(t.name), description: t.description, parameters: t.inputSchema },
  }))
}

export function validateToolArgs(tool: AiToolDef, args: Record<string, unknown>): void {
  const schema = tool.inputSchema as any
  if (!schema || schema.type !== 'object') return
  const json = JSON.stringify(args ?? {})
  if (json.length > 32000) throw new Error('TOOL_ARGS_TOO_LARGE')
  const check = (val: unknown, sch: any, path: string): void => {
    if (!sch) return
    if (sch.type === 'object') {
      if (!val || typeof val !== 'object' || Array.isArray(val)) throw new Error(`INVALID_ARGS:${path}`)
      const obj = val as Record<string, unknown>
      for (const req of sch.required ?? []) if (!(req in obj)) throw new Error(`MISSING_ARG:${path}${req}`)
      if (sch.additionalProperties === false && sch.properties) {
        for (const k of Object.keys(obj)) if (!(k in sch.properties)) throw new Error(`UNKNOWN_ARG:${path}${k}`)
      }
      for (const [k, sub] of Object.entries(sch.properties ?? {})) if (k in obj) check(obj[k], sub, `${path}${k}.`)
      return
    }
    if (sch.type === 'array') {
      if (!Array.isArray(val)) throw new Error(`INVALID_ARGS:${path}`)
      if (val.length > (sch.maxItems ?? 200)) throw new Error(`ARGS_TOO_MANY:${path}`)
      for (const item of val) check(item, sch.items, `${path}[]`)
      return
    }
    if (sch.type === 'string') {
      if (typeof val !== 'string') throw new Error(`INVALID_ARGS:${path}`)
      if (val.length > (sch.maxLength ?? 4000)) throw new Error(`ARG_TOO_LONG:${path}`)
      if (Array.isArray(sch.enum) && !sch.enum.includes(val)) throw new Error(`INVALID_ARG:${path}`)
      return
    }
    if (sch.type === 'number' || sch.type === 'integer') {
      if (typeof val !== 'number' || !Number.isFinite(val)) throw new Error(`INVALID_ARGS:${path}`)
      if (sch.type === 'integer' && !Number.isInteger(val)) throw new Error(`INVALID_ARGS:${path}`)
      return
    }
    if (sch.type === 'boolean' && typeof val !== 'boolean') throw new Error(`INVALID_ARGS:${path}`)
  }
  check(args ?? {}, schema, '')
}

import type Database from 'better-sqlite3'

export type ToolMode = 'read' | 'propose'
export type AiToolContext = { db: Database.Database; storeUuids: string[]; tokenId: number | null; source: 'assistant' | 'mcp' }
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
export function openAiToolDefs(allowPropose = true): Array<Record<string, unknown>> {
  return listAiTools().filter((t) => allowPropose || t.mode === 'read').map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }))
}
export function mcpToolDefs(allowPropose = false): Array<Record<string, unknown>> {
  return listAiTools().filter((t) => allowPropose || t.mode === 'read').map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))
}

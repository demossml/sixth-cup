/** Evotor product groups as exposed by /stock/groups. */
export type StockGroup = {
  id: number
  uuid: string | null
  name: string
  parentId: number | null
  parentUuid: string | null
  parentName?: string | null
  showInClient?: boolean
  uuidsByStore?: Array<{ storeUuid: string; uuid: string }>
}

export type StockGroupOption = { id: number; label: string; path: string }

/** Flatten the Evotor parent tree into indented select options. */
export function stockGroupOptions(groups: StockGroup[]): StockGroupOption[] {
  const ids = new Set(groups.map((g) => g.id))
  const byParent = new Map<number | null, StockGroup[]>()
  for (const g of groups) {
    const key = g.parentId != null && ids.has(g.parentId) ? g.parentId : null
    const list = byParent.get(key) ?? []
    list.push(g)
    byParent.set(key, list)
  }
  const out: StockGroupOption[] = []
  const seen = new Set<number>()
  const visit = (parent: number | null, depth: number, path: string[]) => {
    for (const g of byParent.get(parent) ?? []) {
      if (seen.has(g.id)) continue
      seen.add(g.id)
      const nextPath = [...path, g.name]
      out.push({ id: g.id, label: `${'· '.repeat(depth)}${g.name}`, path: nextPath.join(' / ') })
      visit(g.id, depth + 1, nextPath)
    }
  }
  visit(null, 0, [])
  for (const g of groups) {
    if (seen.has(g.id)) continue
    seen.add(g.id)
    out.push({ id: g.id, label: g.name, path: g.name })
  }
  return out
}

export function stockGroupDescendantIds(groups: StockGroup[], rootId: number): Set<number> {
  const children = new Map<number, number[]>()
  for (const g of groups) {
    if (g.parentId == null) continue
    const list = children.get(g.parentId) ?? []
    list.push(g.id)
    children.set(g.parentId, list)
  }
  const out = new Set<number>([rootId])
  const queue = [rootId]
  for (let i = 0; i < queue.length; i++) {
    for (const id of children.get(queue[i]) ?? []) {
      if (!out.has(id)) { out.add(id); queue.push(id) }
    }
  }
  return out
}

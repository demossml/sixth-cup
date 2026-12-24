/** Evotor product groups as exposed by /stock/groups. */
export type StockGroup = {
  id: number
  uuid: string | null
  name: string
  parentId: number | null
  parentUuid: string | null
  parentName?: string | null
}

export type StockGroupOption = { id: number; label: string; path: string }

/** Flatten the Evotor parent tree into indented select options. */
export function stockGroupOptions(groups: StockGroup[]): StockGroupOption[] {
  const byParent = new Map<number | null, StockGroup[]>()
  for (const g of groups) {
    const key = g.parentId != null && groups.some((p) => p.id === g.parentId) ? g.parentId : null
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
  const out = new Set<number>([rootId])
  let changed = true
  while (changed) {
    changed = false
    for (const g of groups) {
      if (g.parentId != null && out.has(g.parentId) && !out.has(g.id)) {
        out.add(g.id)
        changed = true
      }
    }
  }
  return out
}

export type CellCoord = { r: number; c: number }
export type Rect = { r1: number; c1: number; r2: number; c2: number }

export function normalizeRect(a: CellCoord, b: CellCoord): Rect {
  return {
    r1: Math.min(a.r, b.r), r2: Math.max(a.r, b.r),
    c1: Math.min(a.c, b.c), c2: Math.max(a.c, b.c),
  }
}

export function inRect(rect: Rect, r: number, c: number): boolean {
  return r >= rect.r1 && r <= rect.r2 && c >= rect.c1 && c <= rect.c2
}

export function rectSize(rect: Rect): number {
  return (rect.r2 - rect.r1 + 1) * (rect.c2 - rect.c1 + 1)
}

export function parseTSV(text: string): string[][] {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  if (!normalized) return []
  const lines = normalized.split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines.map((line) => {
    if (line.includes('\t')) return line.split('\t')
    // Simple CSV support (quoted values with commas).
    const out: string[] = []
    let cur = '', quote = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') {
        if (quote && line[i + 1] === '"') { cur += '"'; i++ }
        else quote = !quote
      } else if (ch === ',' && !quote) { out.push(cur); cur = '' }
      else cur += ch
    }
    out.push(cur)
    return out
  })
}

export function serializeTSV(rows: string[][]): string {
  return rows.map((r) => r.map((x) => String(x ?? '').replace(/\r?\n/g, ' ')).join('\t')).join('\n')
}

export function parseCellInput(raw: string): { status: string; start?: string | null; end?: string | null } | null {
  const s = String(raw ?? '').trim()
  if (!s) return { status: 'off' }
  const lower = s.toLowerCase()
  if (['в', 'off', 'выходной', 'вых'].includes(lower)) return { status: 'off' }
  if (['от', 'vacation', 'отпуск'].includes(lower)) return { status: 'vacation' }
  if (['б', 'sick', 'больничный'].includes(lower)) return { status: 'sick' }
  if (['я', 'work', 'работа'].includes(lower)) return { status: 'work', start: '09:00', end: '18:00' }
  const m = s.match(/^(\d{1,2}:\d{2})\s*[-–—]\s*(\d{1,2}:\d{2})$/)
  if (m) {
    const pad = (t: string) => t.length === 4 ? `0${t}` : t
    return { status: 'work', start: pad(m[1]), end: pad(m[2]) }
  }
  return null
}

export function fillDown<T>(source: T, rows: number): T[] {
  return Array.from({ length: rows }, () => source)
}

export function nextCoord(key: string, cur: CellCoord, maxR: number, maxC: number): CellCoord {
  let { r, c } = cur
  if (key === 'ArrowUp') r = Math.max(0, r - 1)
  else if (key === 'ArrowDown') r = Math.min(maxR, r + 1)
  else if (key === 'ArrowLeft') c = Math.max(0, c - 1)
  else if (key === 'ArrowRight') c = Math.min(maxC, c + 1)
  else if (key === 'Tab') c = c < maxC ? c + 1 : 0
  return { r, c }
}

export type UndoEntry<T> = { before: T; after: T }

export function pushUndo<T>(stack: UndoEntry<T>[], entry: UndoEntry<T>, max = 50): UndoEntry<T>[] {
  const next = [...stack, entry]
  return next.length > max ? next.slice(next.length - max) : next
}

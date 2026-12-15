export const DAY_NAMES = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

export function pad2(n: number): string { return String(n).padStart(2, '0') }
export function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number)
  if (!y || !m || m < 1 || m > 12) return 0
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}
export function dayKey(month: string, d: number): string { return `${month}-${pad2(d)}` }
export function dowMon(month: string, d: number): number {
  const [y, m] = month.split('-').map(Number)
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return (w + 6) % 7
}
export function monthGrid(month: string): Array<{ day: number | null; date: string | null; dow: number; other?: boolean }> {
  const n = daysInMonth(month)
  if (!n) return []
  const first = dowMon(month, 1)
  const out: Array<{ day: number | null; date: string | null; dow: number; other?: boolean }> = []
  const [y, m] = month.split('-').map(Number)
  const prevMonth = m === 1 ? `${y - 1}-12` : `${y}-${pad2(m - 1)}`
  const prevDays = daysInMonth(prevMonth)
  for (let i = 0; i < first; i++) out.push({ day: prevDays - first + i + 1, date: null, dow: i, other: true })
  for (let d = 1; d <= n; d++) out.push({ day: d, date: dayKey(month, d), dow: dowMon(month, d) })
  const tail = (7 - out.length % 7) % 7
  for (let i = 1; i <= tail; i++) out.push({ day: i, date: null, dow: (out.length) % 7, other: true })
  return out
}
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1))
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}`
}
export function previousMonth(month: string): string { return shiftMonth(month, -1) }
export function monthTitle(month: string): string {
  const [y, m] = month.split('-').map(Number)
  const names = ['январь','февраль','март','апрель','май','июнь','июль','август','сентябрь','октябрь','ноябрь','декабрь']
  return `${names[(m || 1) - 1]} ${y}`
}
export function dragMovePayload<T>(map: Map<string, T>, staffId: number, fromDay: string, toDay: string): Map<string, T> {
  const next = new Map(map)
  const p = next.get(`${staffId}|${fromDay}`)
  if (!p || fromDay === toDay) return next
  next.delete(`${staffId}|${fromDay}`)
  next.set(`${staffId}|${toDay}`, p)
  return next
}

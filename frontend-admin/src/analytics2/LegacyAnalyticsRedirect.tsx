import { Navigate, useLocation } from 'react-router-dom'

const TAB_ALIAS: Record<string, string> = { pulse: 'overview', margin: 'menu', customers: 'guests' }

export function legacyQuery(search: string, hashArg?: string): string {
  const hash = hashArg ?? (typeof window !== 'undefined' ? window.location.hash : '')
  const raw = search || (hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '')
  const p = new URLSearchParams(raw.replace(/^\?/, ''))
  const tab = p.get('tab')
  if (tab) p.set('tab', TAB_ALIAS[tab] ?? tab)
  return p.toString()
}

export function LegacyAnalyticsRedirect() {
  const loc = useLocation()
  const q = legacyQuery(loc.search)
  return <Navigate to={`/analytics${q ? `?${q}` : ''}`} replace />
}

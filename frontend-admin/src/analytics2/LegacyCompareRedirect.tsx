import { Navigate, useLocation } from 'react-router-dom'
import { legacyQuery } from './LegacyAnalyticsRedirect'

export function LegacyCompareRedirect() {
  const loc = useLocation()
  const p = new URLSearchParams(legacyQuery(loc.search))
  p.set('compare', 'prev_period')
  p.set('tab', 'overview')
  return <Navigate to={`/analytics?${p.toString()}`} replace />
}

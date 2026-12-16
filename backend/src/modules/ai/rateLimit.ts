const buckets = new Map<string, { resetAt: number; count: number }>()
export function checkRateLimit(key: string, limit: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now()
  const b = buckets.get(key)
  if (!b || b.resetAt <= now) {
    buckets.set(key, { resetAt: now + windowMs, count: 1 })
    return { allowed: true, retryAfterSec: 0 }
  }
  if (b.count >= limit) return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((b.resetAt - now) / 1000)) }
  b.count++
  return { allowed: true, retryAfterSec: 0 }
}
export function resetRateLimitsForTest(): void { buckets.clear() }

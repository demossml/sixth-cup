/** Desktop-safe security helpers adapted from Griha patterns: injection scan, secret redaction, risk/approval. */
const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|above|system)\s+instructions?/i,
  /disregard\s+(all\s+)?(previous|system)\s+instructions?/i,
  /reveal\s+(the\s+)?(system\s+prompt|api[_\s-]?key|token|secret)/i,
  /you\s+are\s+now\s+in\s+developer\s+mode/i,
  /игнорир(уй|овать)\s+(все\s+)?(предыдущ|системн)/i,
  /раскрой\s+(системн|ключ|токен|секрет|api)/i,
  /<\|?(system|assistant|developer)\|?>/i,
  /(^|\n)\s*system\s*:\s*/i,
]
export function scanInjection(text: string, source = 'external'): { blocked: boolean; reason?: string; source: string } {
  const s = String(text ?? '')
  for (const re of INJECTION_PATTERNS) if (re.test(s)) return { blocked: true, reason: `prompt_injection:${re.source}`, source }
  return { blocked: false, source }
}
export function sanitizeExternal(text: string, source = 'external'): string {
  const s = String(text ?? '')
  const scan = scanInjection(s, source)
  if (scan.blocked) return '[CONTENT_BLOCKED_BY_SECURITY]'
  return `<external_content source="${source.replace(/[^\w:.-]/g, '_')}">${s.slice(0, 20000)}</external_content>`
}
const SECRET_RES = [
  /\b(?:sk|agt|pk|rk)-[A-Za-z0-9_-]{12,}\b/g,
  /\b(?:Bearer\s+)?[A-Za-z0-9._-]{20,}\.[A-Za-z0-9._-]{10,}\.[A-Za-z0-9._-]{10,}\b/g,
  /\b(?:api[_-]?key|token|secret|password|пароль)\s*[:=]\s*\S+/gi,
  /\b\d{16}\b/g,
  /\b[A-Za-z0-9_-]{32,}\b/g,
  /\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g,
  /(?:\+?7|8)[\s()-]*\d{3}[\s()-]*\d{3}[\s()-]*\d{2}[\s()-]*\d{2}\b/g,
  /\b(?:sk|key|token|secret|password)\b\s*[:=]\s*[^\s,;]+/gi,
]
export function redactSecrets(text: string): string {
  let s = String(text ?? '')
  for (const re of SECRET_RES) s = s.replace(re, (m) => (m.includes(':') || m.includes('=') ? m.replace(/[:=].*/, ': ***') : '***'))
  return s
}
export function redactDeep<T>(v: T): T {
  if (typeof v === 'string') return redactSecrets(v) as T
  if (Array.isArray(v)) return v.map((x) => redactDeep(x)) as T
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = /token|key|secret|password/i.test(k) ? '***' : redactDeep(val)
    return out as T
  }
  return v
}
export function classifyToolRisk(mode: 'read' | 'propose' | 'apply'): 'low' | 'medium' | 'high' {
  return mode === 'read' ? 'low' : mode === 'propose' ? 'medium' : 'high'
}
export function requiresApproval(mode: 'read' | 'propose' | 'apply'): boolean {
  return mode !== 'read'
}

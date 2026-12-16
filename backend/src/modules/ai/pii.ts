import { redactSecrets } from './security'

export async function redactPii(text: string): Promise<string> {
  const url = process.env.PII_HTTP_URL
  if (!url) return redactSecrets(text)
  try {
    const res = await fetch(url.replace(/\/$/, '') + '/redact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, language: /[а-яё]/i.test(text) ? 'ru' : 'en' }),
      signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(8000) : undefined,
    })
    if (!res.ok) return redactSecrets(text)
    const j = await res.json().catch(() => null) as { text?: unknown } | null
    return typeof j?.text === 'string' ? redactSecrets(j.text) : redactSecrets(text)
  } catch {
    return redactSecrets(text)
  }
}

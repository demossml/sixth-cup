import { bad } from '../../lib/errors'

export async function extractDocumentText(file: Blob, filename: string): Promise<{ text: string; pages?: number | null; latencyMs: number; provider: string }> {
  const url = process.env.DOCLING_HTTP_URL
  if (!url) throw bad('docling_unavailable', 503)
  const form = new FormData()
  form.append('file', file, filename || 'document.pdf')
  const started = Date.now()
  let res: Response
  try {
    res = await fetch(url.replace(/\/$/, '') + '/extract', { method: 'POST', body: form, signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(60_000) : undefined })
  } catch (e) {
    throw bad(`docling_unavailable: ${e instanceof Error ? e.message : String(e)}`, 503)
  }
  if (!res.ok) throw bad(`docling_failed: ${res.status}`, 502)
  const j = await res.json().catch(() => null) as { text?: unknown; pages?: unknown; latencyMs?: unknown; provider?: unknown } | null
  const text = typeof j?.text === 'string' ? j.text : ''
  if (!text.trim()) throw bad('document_empty', 400)
  return { text, pages: typeof j?.pages === 'number' ? j.pages : null, latencyMs: typeof j?.latencyMs === 'number' ? j.latencyMs : Date.now() - started, provider: typeof j?.provider === 'string' ? j.provider : 'docling' }
}

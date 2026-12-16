import { bad } from '../../lib/errors'

export type SttResult = { text: string; provider: string; model: string; latencyMs: number }

export async function transcribeAudio(audio: Blob, opts: { mime: string; durationSec: number }): Promise<SttResult> {
  const url = process.env.STT_HTTP_URL
  if (!url) throw bad('stt_unavailable', 503)
  const form = new FormData()
  form.append('audio', audio, 'audio.webm')
  form.append('durationSec', String(opts.durationSec))
  const started = Date.now()
  let res: Response
  try {
    res = await fetch(url.replace(/\/$/, '') + '/transcribe', {
      method: 'POST',
      body: form,
      signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(45_000) : undefined,
    })
  } catch (e) {
    throw bad(`stt_unavailable: ${e instanceof Error ? e.message : String(e)}`, 503)
  }
  if (!res.ok) throw bad(`stt_failed: ${res.status}`, 502)
  const j = await res.json().catch(() => null) as { text?: unknown; provider?: unknown; model?: unknown } | null
  const text = typeof j?.text === 'string' ? j.text.trim() : ''
  if (!text) throw bad('stt_empty', 400)
  return {
    text,
    provider: typeof j?.provider === 'string' ? j.provider : 'gigaam',
    model: typeof j?.model === 'string' ? j.model : (process.env.GIGAAM_MODEL || 'gigaam-v3-e2e-rnnt'),
    latencyMs: Date.now() - started,
  }
}

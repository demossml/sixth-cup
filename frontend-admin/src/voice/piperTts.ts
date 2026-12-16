let enginePromise: Promise<any> | null = null
let currentAudio: HTMLAudioElement | null = null
let currentUrl: string | null = null
let stopped = false

const VOICE = (import.meta as any).env?.VITE_PIPER_VOICE || 'ru_RU-irina-medium'

function cleanupAudio() {
  if (currentAudio) { try { currentAudio.pause(); currentAudio.src = '' } catch { /* ignore */ } currentAudio = null }
  if (currentUrl) { try { URL.revokeObjectURL(currentUrl) } catch { /* ignore */ } currentUrl = null }
}

export function stopPiper(): void {
  stopped = true
  cleanupAudio()
}

async function getEngine(): Promise<any> {
  if (!enginePromise) {
    enginePromise = (async () => {
      const mod: any = await import('piper-tts-web')
      const hasWebGPU = typeof navigator !== 'undefined' && !!(navigator as any).gpu
      const opts: any = {}
      if (hasWebGPU && mod.OnnxWebGPUWorkerRuntime) opts.onnxRuntime = new mod.OnnxWebGPUWorkerRuntime()
      return new mod.PiperWebWorkerEngine(opts)
    })().catch((e) => { enginePromise = null; throw e })
  }
  return enginePromise
}

function splitText(text: string, maxLen = 450): string[] {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return []
  if (clean.length <= maxLen) return [clean]
  const parts: string[] = []
  let rest = clean
  while (rest.length > maxLen) {
    let cut = rest.lastIndexOf('. ', maxLen - 1)
    if (cut < maxLen * 0.4) cut = rest.lastIndexOf(' ', maxLen - 1)
    if (cut < 0) cut = maxLen
    parts.push(rest.slice(0, cut + 1).trim())
    rest = rest.slice(cut + 1).trim()
  }
  if (rest) parts.push(rest)
  return parts
}

async function playBlob(blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob)
  currentUrl = url
  return new Promise((resolve, reject) => {
    const audio = new Audio(url)
    currentAudio = audio
    audio.onended = () => { cleanupAudio(); resolve() }
    audio.onerror = () => { cleanupAudio(); reject(new Error('piper_audio_error')) }
    audio.play().catch((e) => { cleanupAudio(); reject(e) })
  })
}

export async function piperSpeak(text: string, opts: { onEnd?: () => void } = {}): Promise<boolean> {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return false
  stopped = false
  try {
    const engine = await getEngine()
    const parts = splitText(text)
    if (!parts.length) { opts.onEnd?.(); return true }
    for (const part of parts) {
      if (stopped) break
      const result = await engine.generate(part, VOICE, 0)
      if (stopped) break
      if (result?.file) await playBlob(result.file)
    }
    if (!stopped) opts.onEnd?.()
    return true
  } catch {
    cleanupAudio()
    return false
  }
}

const MODEL = (import.meta as any).env?.VITE_LOCAL_STT_MODEL || 'Xenova/whisper-small'
const PREF_KEY = 'grisha_local_voice'

export type LocalVoiceCapability = {
  supported: boolean
  device: 'webgpu' | 'wasm'
  model: string
  reason?: string
}

export function localVoicePreference(): 'auto' | 'local' | 'server' {
  try { const v = localStorage.getItem(PREF_KEY); if (v === 'local' || v === 'server') return v } catch { /* ignore */ }
  return 'auto'
}
export function setLocalVoicePreference(v: 'auto' | 'local' | 'server'): void {
  try { localStorage.setItem(PREF_KEY, v) } catch { /* ignore */ }
}

export function detectLocalVoice(): LocalVoiceCapability {
  if (typeof window === 'undefined') return { supported: false, device: 'wasm', model: MODEL, reason: 'no_window' }
  const hasWasm = typeof WebAssembly !== 'undefined'
  const nav = navigator as any
  const hasWebGPU = !!(nav.gpu && typeof nav.gpu.requestAdapter === 'function')
  const cores = Number(nav.hardwareConcurrency || 4)
  const mem = Number(nav.deviceMemory || 4)
  const device: 'webgpu' | 'wasm' = hasWebGPU ? 'webgpu' : 'wasm'
  const supported = hasWasm && (hasWebGPU || (cores >= 4 && mem >= 4))
  return { supported, device, model: MODEL, reason: supported ? undefined : 'weak_device' }
}

async function blobToFloat32(blob: Blob): Promise<Float32Array> {
  const Ctx = (window.AudioContext || (window as any).webkitAudioContext)
  const ctx = new Ctx()
  try {
    const arr = await blob.arrayBuffer()
    const decoded = await ctx.decodeAudioData(arr)
    const ch = decoded.numberOfChannels
    const len = decoded.length
    const mono = new Float32Array(len)
    for (let c = 0; c < ch; c++) {
      const data = decoded.getChannelData(c)
      for (let i = 0; i < len; i++) mono[i] += data[i] / ch
    }
    const srcRate = decoded.sampleRate
    const dstRate = 16000
    let out: Float32Array
    if (srcRate === dstRate) out = mono
    else {
      const ratio = srcRate / dstRate
      const outLen = Math.max(1, Math.round(len / ratio))
      out = new Float32Array(outLen)
      for (let i = 0; i < outLen; i++) {
        const pos = i * ratio
        const i0 = Math.floor(pos)
        const i1 = Math.min(len - 1, i0 + 1)
        const f = pos - i0
        out[i] = mono[i0] * (1 - f) + mono[i1] * f
      }
    }
    let first = -1; let last = -1
    for (let i = 0; i < out.length; i++) if (Math.abs(out[i]) > 0.012) { if (first < 0) first = i; last = i }
    if (first < 0 || last - first < 1600) throw new Error('local_stt_silence')
    return out.slice(Math.max(0, first - 1600), Math.min(out.length, last + 1600))
  } finally {
    await ctx.close().catch(() => undefined)
  }
}

let worker: Worker | null = null
let seq = 0
const pending = new Map<number, { resolve: (v: string) => void; reject: (e: Error) => void; timer: number }>()

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./localStt.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event) => {
      const m = event.data || {}
      const p = pending.get(Number(m.id))
      if (!p) return
      pending.delete(Number(m.id)); window.clearTimeout(p.timer)
      if (m.type === 'result') p.resolve(String(m.text || ''))
      else p.reject(new Error(String(m.message || 'local_stt_error')))
    }
    worker.onerror = (e) => {
      for (const [, p] of pending) { window.clearTimeout(p.timer); p.reject(new Error(e.message || 'local_stt_worker_error')) }
      pending.clear()
    }
  }
  return worker
}

export async function transcribeLocally(blob: Blob, timeoutMs = 120000): Promise<{ text: string; provider: string; model: string; device: string }> {
  const cap = detectLocalVoice()
  if (!cap.supported) throw new Error('local_stt_unsupported')
  const audio = await blobToFloat32(blob)
  const id = ++seq
  const text = await new Promise<string>((resolve, reject) => {
    const timer = window.setTimeout(() => { pending.delete(id); reject(new Error('local_stt_timeout')) }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    getWorker().postMessage({ type: 'transcribe', id, audio, model: cap.model, device: cap.device }, [audio.buffer])
  })
  if (!text) throw new Error('local_stt_empty')
  return { text, provider: 'transformers-js', model: cap.model, device: cap.device }
}

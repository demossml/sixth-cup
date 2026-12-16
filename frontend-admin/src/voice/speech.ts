import { piperSpeak, stopPiper } from './piperTts'

let currentUtterance: SpeechSynthesisUtterance | null = null
let systemFallback = false

export function stopSpeaking(): void {
  stopPiper()
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
  try { window.speechSynthesis.cancel() } catch { /* ignore */ }
  currentUtterance = null
}

export function speechAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'
}

function speakSystem(text: string, opts: { rate?: number; onEnd?: () => void } = {}): boolean {
  if (!speechAvailable()) { opts.onEnd?.(); return false }
  stopSpeaking()
  const utter = new SpeechSynthesisUtterance(text)
  utter.lang = 'ru-RU'
  utter.rate = opts.rate ?? 1.05
  const voices = window.speechSynthesis.getVoices()
  const ruVoices = voices.filter((v) => /^ru(-|_)/i.test(v.lang) || /Russian|Мария|Mariya|Milena/i.test(v.name))
  const enhanced = ruVoices.find((v) => /premium|enhanced|premium/i.test(v.name))
  const ru = enhanced || ruVoices[0]
  if (ru) utter.voice = ru
  utter.onend = () => { currentUtterance = null; opts.onEnd?.() }
  utter.onerror = () => { currentUtterance = null; opts.onEnd?.() }
  currentUtterance = utter
  window.speechSynthesis.speak(utter)
  return true
}

export function speakText(text: string, opts: { rate?: number; onEnd?: () => void } = {}): boolean {
  const clean = stripForSpeech(text)
  if (!clean) { opts.onEnd?.(); return true }
  systemFallback = false
  const preferSystem = (import.meta as any).env?.VITE_PIPER_ENABLED === '0'
  if (preferSystem) return speakSystem(clean, opts)
  void piperSpeak(clean, {
    onEnd: opts.onEnd,
  }).then((ok) => {
    if (!ok && !systemFallback) {
      systemFallback = true
      speakSystem(clean, opts)
    }
  }).catch(() => {
    if (!systemFallback) { systemFallback = true; speakSystem(clean, opts) }
  })
  return true
}

export function stripForSpeech(text: string): string {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_>#|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 4000)
}

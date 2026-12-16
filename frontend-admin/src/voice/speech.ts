let currentUtterance: SpeechSynthesisUtterance | null = null

export function stopSpeaking(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
  try { window.speechSynthesis.cancel() } catch { /* ignore */ }
  currentUtterance = null
}

export function speechAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'
}

export function speakText(text: string, opts: { rate?: number; onEnd?: () => void } = {}): boolean {
  if (!speechAvailable()) return false
  const clean = stripForSpeech(text)
  if (!clean) { opts.onEnd?.(); return true }
  stopSpeaking()
  const utter = new SpeechSynthesisUtterance(clean)
  utter.lang = 'ru-RU'
  utter.rate = opts.rate ?? 1.05
  const voices = window.speechSynthesis.getVoices()
  const ru = voices.find((v) => /^ru(-|_)/i.test(v.lang)) || voices.find((v) => /Russian|Мария|Mariya|Milena/i.test(v.name))
  if (ru) utter.voice = ru
  utter.onend = () => { currentUtterance = null; opts.onEnd?.() }
  utter.onerror = () => { currentUtterance = null; opts.onEnd?.() }
  currentUtterance = utter
  window.speechSynthesis.speak(utter)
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

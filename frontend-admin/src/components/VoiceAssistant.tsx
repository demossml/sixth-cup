import { useCallback, useEffect, useRef, useState } from 'react'
import { Mic, Square, X, Copy, Send } from 'lucide-react'
import { tokenStore } from '../api/client'

export default function VoiceAssistant() {
  const [recording, setRecording] = useState(false)
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const mediaRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const startedRef = useRef(0)

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }, [])

  const sendAudio = useCallback(async (blob: Blob, durationSec: number) => {
    setBusy(true); setError('')
    try {
      const fd = new FormData()
      fd.append('audio', blob, 'voice.webm')
      fd.append('durationSec', String(Math.max(1, Math.min(60, durationSec))))
      const res = await fetch('/api/admin/ai/voice/transcribe', {
        method: 'POST',
        headers: tokenStore.get() ? { 'X-Admin-Token': tokenStore.get() } : {},
        body: fd,
      })
      const j = await res.json().catch(() => null) as { text?: string; error?: string; message?: string } | null
      if (!res.ok) throw new Error(j?.message || j?.error || `Ошибка ${res.status}`)
      setText(j?.text || '')
      setOpen(true)
      window.dispatchEvent(new CustomEvent('grisha:voice-transcript', { detail: j?.text || '' }))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setOpen(true)
    } finally {
      setBusy(false)
    }
  }, [])

  const start = useCallback(async () => {
    setError('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      const rec = new MediaRecorder(stream)
      chunksRef.current = []
      rec.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data) }
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' })
        stopStream()
        const dur = (Date.now() - startedRef.current) / 1000
        if (dur > 60) { setError('Слишком длинная запись: максимум 60 секунд'); setOpen(true); return }
        void sendAudio(blob, dur)
      }
      mediaRef.current = rec
      startedRef.current = Date.now()
      rec.start()
      setRecording(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Нет доступа к микрофону')
      setOpen(true)
    }
  }, [sendAudio, stopStream])

  const stop = useCallback(() => {
    if (mediaRef.current && mediaRef.current.state !== 'inactive') mediaRef.current.stop()
    setRecording(false)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === 'Space') {
        e.preventDefault()
        if (recording) stop(); else void start()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [recording, start, stop])

  useEffect(() => () => { stopStream(); if (mediaRef.current && mediaRef.current.state !== 'inactive') mediaRef.current.stop() }, [stopStream])

  return (
    <div style={{ position: 'fixed', right: 18, bottom: 78, zIndex: 60, display: 'grid', gap: 8, justifyItems: 'end' }}>
      {open && (
        <div style={{ width: 320, maxWidth: 'calc(100vw - 32px)', background: '#fff', border: '1px solid #e3e5ea', borderRadius: 14, padding: 12, boxShadow: '0 10px 30px rgba(0,0,0,.15)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <b style={{ fontSize: 13 }}>Голосовой ввод · GigaAM</b>
            <button type="button" aria-label="Закрыть" onClick={() => setOpen(false)} style={{ background: 'none', border: 0, cursor: 'pointer' }}><X size={15} /></button>
          </div>
          {error && <div style={{ color: '#b42318', fontSize: 12, marginBottom: 6 }}>{error}</div>}
          {text && (
            <>
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} style={{ width: '100%', border: '1px solid #e3e5ea', borderRadius: 8, padding: 8, fontSize: 13 }} />
              <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                <button type="button" onClick={() => void navigator.clipboard.writeText(text)} style={{ flex: 1, border: '1px solid #e3e5ea', background: '#fff', borderRadius: 8, padding: '6px 8px', fontSize: 12, cursor: 'pointer' }}><Copy size={13} /> Копировать</button>
                <button type="button" onClick={() => { window.location.hash = '#/assistant'; setOpen(false) }} style={{ flex: 1, border: 0, background: '#111827', color: '#fff', borderRadius: 8, padding: '6px 8px', fontSize: 12, cursor: 'pointer' }}><Send size={13} /> В помощника</button>
              </div>
            </>
          )}
          {!text && !error && <div style={{ fontSize: 12, color: '#6b7280' }}>{busy ? 'Распознаю...' : 'Текст появится здесь'}</div>}
        </div>
      )}
      <button
        type="button"
        aria-label={recording ? 'Остановить голосовой ввод' : 'Голосовой ввод'}
        title="Голосовой ввод (Ctrl/Cmd+Shift+Space)"
        onClick={() => { if (recording) stop(); else void start() }}
        disabled={busy}
        style={{ width: 52, height: 52, borderRadius: 999, border: 0, background: recording ? '#dc2626' : '#111827', color: '#fff', display: 'grid', placeItems: 'center', cursor: 'pointer', boxShadow: '0 6px 18px rgba(0,0,0,.25)' }}
      >
        {recording ? <Square size={18} /> : <Mic size={20} />}
      </button>
    </div>
  )
}

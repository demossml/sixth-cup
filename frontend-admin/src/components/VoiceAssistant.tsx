import { useCallback, useEffect, useRef, useState } from 'react'
import { Mic, Square, X, Send, Volume2, VolumeX } from 'lucide-react'
import { tokenStore } from '../api/client'
import { detectLocalVoice, localVoicePreference, setLocalVoicePreference, transcribeLocally } from '../voice/localStt'
import { speakText, speechAvailable, stopSpeaking } from '../voice/speech'

type Msg = { role: 'user' | 'assistant'; text: string }
type Proposal = { id: number; kind?: string; title?: string; status?: string }

export default function VoiceAssistant() {
  const [recording, setRecording] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<'idle' | 'recording' | 'recognizing' | 'thinking' | 'speaking'>('idle')
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<Msg[]>([])
  const [error, setError] = useState('')
  const [pendingProposal, setPendingProposal] = useState<Proposal | null>(null)
  const [muted, setMuted] = useState(false)
  const [threadId, setThreadId] = useState<number | null>(null)
  const [mode, setMode] = useState<'auto' | 'local' | 'server'>(() => localVoicePreference())
  const cap = detectLocalVoice()
  const mediaRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const startedRef = useRef(0)

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }, [])

  const postJson = useCallback(async (path: string, body: unknown) => {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(tokenStore.get() ? { 'X-Admin-Token': tokenStore.get() } : {}) },
      body: JSON.stringify(body),
    })
    const j = await res.json().catch(() => null) as any
    if (!res.ok) throw new Error(j?.message || j?.error || `Ошибка ${res.status}`)
    return j
  }, [])

  const askAssistant = useCallback(async (text: string) => {
    setStatus('thinking'); setError('')
    const res = await postJson('/api/admin/ai/chat', { threadId, message: text })
    setThreadId(res.threadId ?? threadId)
    const answer = String(res.text ?? '')
    setMessages((m) => [...m, { role: 'assistant', text: answer }])
    const proposals: Proposal[] = Array.isArray(res.proposals) ? res.proposals : []
    const proposal = proposals.find((p) => p && (p.status === undefined || p.status === 'pending')) || null
    setPendingProposal(proposal)
    const speech = proposal ? `${answer} Применить предложение? Скажите да или нет.` : answer
    if (!muted && speechAvailable()) {
      setStatus('speaking')
      speakText(speech, { onEnd: () => setStatus('idle') })
    } else {
      setStatus('idle')
    }
  }, [muted, postJson, threadId])

  const handleProposalAnswer = useCallback(async (text: string, p: Proposal) => {
    const t = text.trim().toLowerCase()
    if (/^(да|применить|подтвер|давай|ок|хорошо)\b/.test(t)) {
      const res = await postJson(`/api/admin/ai/proposals/${p.id}/approve`, {})
      const answer = `Готово, предложение #${p.id} применено.`
      setMessages((m) => [...m, { role: 'assistant', text: answer }])
      setPendingProposal(null)
      if (!muted) speakText(answer, { onEnd: () => setStatus('idle') })
      return true
    }
    if (/^(нет|отмена|отменить|не надо|не применять)\b/.test(t)) {
      await postJson(`/api/admin/ai/proposals/${p.id}/reject`, {})
      const answer = `Хорошо, предложение #${p.id} отклонено.`
      setMessages((m) => [...m, { role: 'assistant', text: answer }])
      setPendingProposal(null)
      if (!muted) speakText(answer, { onEnd: () => setStatus('idle') })
      return true
    }
    return false
  }, [muted, postJson])

  const sendAudio = useCallback(async (blob: Blob, durationSec: number) => {
    setBusy(true); setStatus('recognizing'); setError('')
    try {
      let transcript = ''
      const tryLocal = mode !== 'server' && cap.supported
      if (tryLocal) {
        try { transcript = (await transcribeLocally(blob)).text } catch (localErr) {
          if (mode === 'local') throw localErr
        }
      }
      if (!transcript) {
        const fd = new FormData()
        fd.append('audio', blob, 'voice.webm')
        fd.append('durationSec', String(Math.max(1, Math.min(60, durationSec))))
        const res = await fetch('/api/admin/ai/voice/transcribe', {
          method: 'POST',
          headers: tokenStore.get() ? { 'X-Admin-Token': tokenStore.get() } : {},
          body: fd,
        })
        const j = await res.json().catch(() => null) as any
        if (!res.ok) throw new Error(j?.message || j?.error || `Ошибка ${res.status}`)
        transcript = String(j?.text ?? '').trim()
      }
      if (!transcript) throw new Error('Речь не распознана')
      setMessages((m) => [...m, { role: 'user', text: transcript }])
      setOpen(true)
      if (pendingProposal && await handleProposalAnswer(transcript, pendingProposal)) return
      await askAssistant(transcript)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setOpen(true); setStatus('idle')
    } finally {
      setBusy(false)
    }
  }, [askAssistant, cap.supported, handleProposalAnswer, mode, pendingProposal])

  const start = useCallback(async () => {
    stopSpeaking(); setError('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      streamRef.current = stream
      const rec = new MediaRecorder(stream)
      chunksRef.current = []
      rec.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data) }
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' })
        stopStream()
        const dur = (Date.now() - startedRef.current) / 1000
        if (dur > 60) { setError('Слишком длинная запись: максимум 60 секунд'); setOpen(true); setStatus('idle'); return }
        void sendAudio(blob, dur)
      }
      mediaRef.current = rec
      startedRef.current = Date.now()
      rec.start()
      setRecording(true); setStatus('recording'); setOpen(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Нет доступа к микрофону')
      setOpen(true); setStatus('idle')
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

  useEffect(() => () => { stopStream(); stopSpeaking(); if (mediaRef.current && mediaRef.current.state !== 'inactive') mediaRef.current.stop() }, [stopStream])

  const statusText = status === 'recording' ? 'Слушаю...' : status === 'recognizing' ? 'Распознаю...' : status === 'thinking' ? 'Думаю...' : status === 'speaking' ? 'Отвечаю...' : 'Нажми и говори'

  return (
    <div style={{ position: 'fixed', right: 18, bottom: 78, zIndex: 60, display: 'grid', gap: 8, justifyItems: 'end' }}>
      {open && (
        <div style={{ width: 390, maxWidth: 'calc(100vw - 32px)', maxHeight: '70vh', overflow: 'auto', background: '#fff', border: '1px solid #e3e5ea', borderRadius: 14, padding: 12, boxShadow: '0 10px 30px rgba(0,0,0,.15)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <b style={{ fontSize: 13 }}>Гриша 2.0 · голосовой диалог</b>
            <div style={{ display: 'flex', gap: 4 }}>
              <button type="button" aria-label="Звук" onClick={() => { if (!muted) stopSpeaking(); setMuted((v) => !v) }} style={{ background: 'none', border: 0, cursor: 'pointer' }}>{muted ? <VolumeX size={15} /> : <Volume2 size={15} />}</button>
              <button type="button" aria-label="Закрыть" onClick={() => setOpen(false)} style={{ background: 'none', border: 0, cursor: 'pointer' }}><X size={15} /></button>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
            {(['auto','local','server'] as const).map((m) => (
              <button key={m} type="button" onClick={() => { setMode(m); setLocalVoicePreference(m) }} style={{ flex: 1, fontSize: 10, padding: '3px 5px', borderRadius: 6, border: '1px solid #e3e5ea', background: mode === m ? '#111827' : '#fff', color: mode === m ? '#fff' : '#374151', cursor: 'pointer' }}>{m === 'auto' ? 'Авто' : m === 'local' ? 'На устройстве' : 'Сервер'}</button>
            ))}
          </div>
          <div style={{ fontSize: 10, color: cap.supported ? '#047857' : '#b45309', marginBottom: 6 }}>{cap.supported ? `Локальный STT: ${cap.device} · ${cap.model}` : 'Локальный STT недоступен'}</div>
          {error && <div style={{ color: '#b42318', fontSize: 12, marginBottom: 6 }}>{error}</div>}
          <div style={{ display: 'grid', gap: 6, marginBottom: 8 }}>
            {messages.slice(-8).map((m, i) => (
              <div key={i} style={{ fontSize: 12, padding: '6px 8px', borderRadius: 8, background: m.role === 'user' ? '#f3f4f6' : '#eef6ff', alignSelf: m.role === 'user' ? 'end' : 'start' }}><b>{m.role === 'user' ? 'Вы' : 'Гриша'}:</b> {m.text}</div>
            ))}
          </div>
          {pendingProposal && (
            <div style={{ fontSize: 12, padding: 8, borderRadius: 8, border: '1px solid #f59e0b', background: '#fffbeb', marginBottom: 8 }}>
              <div>Предложение #{pendingProposal.id} ждёт решения: скажите «да» или «нет».</div>
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                <button type="button" onClick={() => void handleProposalAnswer('да', pendingProposal)} style={{ flex: 1, border: 0, borderRadius: 6, padding: '5px 8px', background: '#047857', color: '#fff', cursor: 'pointer' }}>Применить</button>
                <button type="button" onClick={() => void handleProposalAnswer('нет', pendingProposal)} style={{ flex: 1, border: 1, borderRadius: 6, padding: '5px 8px', background: '#fff', cursor: 'pointer' }}>Отклонить</button>
              </div>
            </div>
          )}
          <div style={{ fontSize: 11, color: '#6b7280' }}>Статус: {busy ? 'работаю...' : statusText} · хоткей Ctrl/Cmd+Shift+Space</div>
        </div>
      )}
      <button
        type="button"
        aria-label={recording ? 'Остановить голосовой ввод' : 'Голосовой диалог'}
        title="Голосовой диалог (Ctrl/Cmd+Shift+Space)"
        onClick={() => { if (recording) stop(); else void start() }}
        disabled={busy}
        style={{ width: 56, height: 56, borderRadius: 999, border: 0, background: recording ? '#dc2626' : '#111827', color: '#fff', display: 'grid', placeItems: 'center', cursor: 'pointer', boxShadow: '0 6px 18px rgba(0,0,0,.25)' }}
      >
        {recording ? <Square size={19} /> : <Mic size={21} />}
      </button>
    </div>
  )
}

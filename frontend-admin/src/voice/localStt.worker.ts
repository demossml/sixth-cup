/// <reference lib="webworker" />
import { pipeline } from '@huggingface/transformers'

let transcriberPromise: Promise<any> | null = null

async function getTranscriber(model: string, device: 'webgpu' | 'wasm') {
  if (!transcriberPromise) {
    transcriberPromise = pipeline('automatic-speech-recognition', model, { dtype: 'q4', device })
      .catch((e) => { transcriberPromise = null; throw e })
  }
  return transcriberPromise
}

self.onmessage = async (event: MessageEvent) => {
  const msg = event.data || {}
  if (msg.type !== 'transcribe') return
  try {
    const transcriber = await getTranscriber(String(msg.model || 'Xenova/whisper-small'), msg.device === 'webgpu' ? 'webgpu' : 'wasm')
    const out = await transcriber(msg.audio, {
      language: 'russian',
      task: 'transcribe',
      chunk_length_s: 30,
      stride_length_s: 5,
    })
    const text = typeof out === 'string' ? out : String(out?.text ?? '')
    self.postMessage({ type: 'result', id: msg.id, text: text.trim() })
  } catch (e) {
    self.postMessage({ type: 'error', id: msg.id, message: e instanceof Error ? e.message : String(e) })
  }
}

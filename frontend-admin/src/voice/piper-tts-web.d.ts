declare module 'piper-tts-web' {
  export class PiperWebEngine {
    constructor(opts?: any)
    generate(text: string, voice: string, speaker?: number): Promise<{ file: Blob; duration: number; phonemeData?: any }>
    destroy(): void
  }
  export class PiperWebWorkerEngine extends PiperWebEngine {}
  export class OnnxWebWorkerRuntime { constructor(opts?: any) }
  export class OnnxWebGPUWorkerRuntime { constructor(opts?: any) }
  export class HuggingFaceVoiceProvider { constructor(opts?: any); list(): Promise<any>; fetch(voice: string): Promise<any> }
  const _default: any
  export default _default
}

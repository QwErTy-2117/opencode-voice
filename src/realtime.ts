// Realtime (speech-to-speech) providers.
//
// The upstream qwen-audio-agent treats a realtime service as a protocol
// adapter, not as a fixed vendor client: each provider owns its URL, auth,
// model, session payload, and wire vocabulary, while the caller only sees
// normalised events. This file keeps that boundary and ships three adapters:
//
//   openai   OpenAI Realtime / GPT Live, and DashScope Qwen-Audio Realtime,
//            which speak the same event envelope.
//   google   Gemini Live (BidiGenerateContent).
//   custom   any service speaking the OpenAI-compatible envelope.
//
// When a realtime provider is configured the STT -> LLM -> TTS pipeline is
// bypassed entirely; audio goes straight to the model and back.

import { DEFAULT_REALTIME_URLS, resolveApiKey, type RealtimeProvider, type VoiceConfig } from "./config.ts"

export type RealtimeEvent =
  | { type: "ready" }
  | { type: "speech-started"; itemID?: string }
  | { type: "speech-stopped"; itemID?: string }
  | { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean }
  | { type: "audio"; pcm: Buffer }
  | { type: "response-started" }
  | { type: "response-ended"; status: "completed" | "cancelled" | "failed" }
  | { type: "tool-call"; id: string; name: string; arguments: string }
  | { type: "error"; message: string }
  | { type: "closed"; code?: number; reason?: string }

export type RealtimeSessionOptions = {
  config: VoiceConfig
  instructions: string
  tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }>
  emit: (event: RealtimeEvent) => void
  fetch?: typeof fetch
}

export interface RealtimeSession {
  readonly provider: RealtimeProvider
  readonly protocol: "openai" | "google"
  connect(signal?: AbortSignal): Promise<void>
  /** Push mono PCM16LE at `config.realtime.inputSampleRate`. */
  sendAudio(pcm: Buffer): void
  sendText(text: string): void
  sendToolResult(callID: string, output: string): void
  speak(text: string): void
  interrupt(): void
  close(): Promise<void>
}

export function createRealtimeSession(options: RealtimeSessionOptions): RealtimeSession {
  const { provider } = options.config.realtime
  if (provider === "google") return new GoogleLiveSession(options)
  if (provider === "none") throw new Error("Realtime provider is disabled")
  return new OpenAiRealtimeSession(options)
}

function connectionFor(config: VoiceConfig) {
  const url = config.realtime.url || DEFAULT_REALTIME_URLS[config.realtime.provider] || ""
  const key = resolveApiKey(config.realtime, process.env)
  return { url, key }
}

function appendModel(url: string, model: string, key: string) {
  const target = new URL(url)
  if (model) target.searchParams.set("model", model)
  if (key && !target.searchParams.has("api-key")) target.searchParams.set("api-key", key)
  return target.toString()
}

function pcmFromBase64(data: string) {
  return Buffer.from(data, "base64")
}

class OpenAiRealtimeSession implements RealtimeSession {
  readonly protocol = "openai" as const
  readonly provider: RealtimeProvider
  private socket?: WebSocket
  private readonly options: RealtimeSessionOptions
  private sendQueue: string[] = []

  constructor(options: RealtimeSessionOptions) {
    this.options = options
    this.provider = options.config.realtime.provider
  }

  async connect(signal?: AbortSignal) {
    const { url, key } = connectionFor(this.options.config)
    if (!url) throw new Error("realtime.url is empty")
    if (!key) throw new Error(`Missing realtime key: set ${this.options.config.realtime.apiKeyEnv}`)
    const endpoint = appendModel(url, this.options.config.realtime.model, key)
    const socket = new WebSocket(endpoint, {
      headers: {
        Authorization: `Bearer ${key}`,
        ...(this.provider === "openai" ? { "OpenAI-Beta": "realtime=v1" } : {}),
      },
    } as never)
    this.socket = socket
    socket.binaryType = "arraybuffer"

    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        socket.close()
        reject(new Error("Realtime connection aborted"))
      }
      signal?.addEventListener("abort", abort, { once: true })
      socket.addEventListener("open", () => {
        signal?.removeEventListener("abort", abort)
        this.send({
          type: "session.update",
          session: {
            instructions: this.options.instructions,
            modalities: ["text", "audio"],
            input_audio_format: "pcm16",
            output_audio_format: "pcm16",
            input_audio_transcription: { model: "whisper-1" },
            turn_detection: { type: "server_vad", silence_duration_ms: 700, prefix_padding_ms: 300 },
            ...(this.options.tools.length > 0
              ? {
                  tools: this.options.tools.map((tool) => ({
                    type: "function",
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                  })),
                  tool_choice: "auto",
                }
              : {}),
            ...this.options.config.realtime.sessionOverrides,
          },
        })
        this.flush()
        this.options.emit({ type: "ready" })
        resolve()
      })
      socket.addEventListener("error", () => reject(new Error(`Realtime connection failed: ${endpoint}`)))
      socket.addEventListener("close", (event) => {
        this.options.emit({ type: "closed", code: event.code, reason: event.reason })
      })
      socket.addEventListener("message", (event) => this.receive(event.data))
    })
  }

  private send(payload: Record<string, unknown>) {
    const text = JSON.stringify(payload)
    if (this.socket?.readyState === 1) this.socket.send(text)
    else this.sendQueue.push(text)
  }

  private flush() {
    for (const text of this.sendQueue.splice(0)) this.socket?.send(text)
  }

  private receive(raw: unknown) {
    const text = typeof raw === "string" ? raw : Buffer.from(raw as ArrayBuffer).toString("utf8")
    let event: Record<string, any>
    try {
      event = JSON.parse(text)
    } catch {
      return
    }
    const emit = this.options.emit
    switch (event.type) {
      case "input_audio_buffer.speech_started":
        emit({ type: "speech-started", itemID: event.item_id })
        break
      case "input_audio_buffer.speech_stopped":
        emit({ type: "speech-stopped", itemID: event.item_id })
        break
      case "conversation.item.input_audio_transcription.completed":
        emit({ type: "transcript", role: "user", text: String(event.transcript ?? ""), final: true })
        break
      case "response.audio_transcript.delta":
      case "response.output_text.delta":
        if (event.delta) emit({ type: "transcript", role: "assistant", text: String(event.delta), final: false })
        break
      case "response.audio_transcript.done":
      case "response.output_text.done":
        emit({ type: "transcript", role: "assistant", text: String(event.transcript ?? event.text ?? ""), final: true })
        break
      case "response.audio.delta":
      case "response.output_audio.delta":
        if (event.delta) emit({ type: "audio", pcm: pcmFromBase64(event.delta) })
        break
      case "response.created":
        emit({ type: "response-started" })
        break
      case "response.done":
        emit({
          type: "response-ended",
          status:
            event.response?.status === "cancelled" || event.response?.status === "failed"
              ? event.response.status
              : "completed",
        })
        break
      case "response.function_call_arguments.done":
        emit({
          type: "tool-call",
          id: String(event.call_id ?? event.item_id ?? ""),
          name: String(event.name ?? ""),
          arguments: String(event.arguments ?? "{}"),
        })
        break
      case "error":
        emit({ type: "error", message: String(event.error?.message ?? event.message ?? "unknown realtime error") })
        break
    }
  }

  sendAudio(pcm: Buffer) {
    this.send({ type: "input_audio_buffer.append", audio: pcm.toString("base64") })
  }

  sendText(text: string) {
    this.send({
      type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
    })
    this.send({ type: "response.create" })
  }

  sendToolResult(callID: string, output: string) {
    this.send({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: callID, output },
    })
    this.send({ type: "response.create" })
  }

  speak(text: string) {
    this.send({
      type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
    })
    this.send({ type: "response.create", response: { modalities: ["audio"] } })
  }

  interrupt() {
    this.send({ type: "response.cancel" })
    this.send({ type: "input_audio_buffer.clear" })
  }

  async close() {
    const socket = this.socket
    this.socket = undefined
    if (!socket) return
    if (socket.readyState === 1) socket.send(JSON.stringify({ type: "session.close" }))
    socket.close()
  }
}

class GoogleLiveSession implements RealtimeSession {
  readonly protocol = "google" as const
  readonly provider = "google" as const
  private socket?: WebSocket
  private readonly options: RealtimeSessionOptions
  private sendQueue: string[] = []

  constructor(options: RealtimeSessionOptions) {
    this.options = options
  }

  async connect(signal?: AbortSignal) {
    const { url, key } = connectionFor(this.options.config)
    const endpoint = url || DEFAULT_REALTIME_URLS.google!
    if (!key) throw new Error(`Missing realtime key: set ${this.options.config.realtime.apiKeyEnv}`)
    const socket = new WebSocket(`${endpoint}?key=${encodeURIComponent(key)}`)
    this.socket = socket
    socket.binaryType = "arraybuffer"
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        socket.close()
        reject(new Error("Realtime connection aborted"))
      }
      signal?.addEventListener("abort", abort, { once: true })
      socket.addEventListener("open", () => {
        signal?.removeEventListener("abort", abort)
        this.send({
          setup: {
            model: `models/${this.options.config.realtime.model}`,
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: this.options.config.realtime.voice || "Puck" },
                },
              },
            },
            systemInstruction: { parts: [{ text: this.options.instructions }] },
            ...(this.options.tools.length > 0
              ? {
                  tools: [
                    {
                      functionDeclarations: this.options.tools.map((tool) => ({
                        name: tool.name,
                        description: tool.description,
                        parameters: tool.parameters,
                      })),
                    },
                  ],
                }
              : {}),
          },
        })
        this.flush()
        resolve()
      })
      socket.addEventListener("error", () => reject(new Error("Google Live connection failed")))
      socket.addEventListener("close", (event) =>
        this.options.emit({ type: "closed", code: event.code, reason: event.reason }),
      )
      socket.addEventListener("message", (event) => this.receive(event.data))
    })
  }

  private send(payload: Record<string, unknown>) {
    const text = JSON.stringify(payload)
    if (this.socket?.readyState === 1) this.socket.send(text)
    else this.sendQueue.push(text)
  }

  private flush() {
    for (const text of this.sendQueue.splice(0)) this.socket?.send(text)
  }

  private receive(raw: unknown) {
    let text = typeof raw === "string" ? raw : Buffer.from(raw as ArrayBuffer).toString("utf8")
    // Gemini Live may answer with JSON chunks inside a JSON array or plain objects.
    if (text.startsWith("[")) {
      try {
        const list = JSON.parse(text)
        if (Array.isArray(list)) return list.forEach((item) => this.handle(item))
      } catch {}
    }
    this.handle(JSON.parse(text))
  }

  private handle(message: Record<string, any>) {
    const emit = this.options.emit
    if (message.setupComplete) {
      emit({ type: "ready" })
      return
    }
    const content = message.serverContent
    if (!content) {
      if (message.error) emit({ type: "error", message: String(message.error.message ?? "google live error") })
      return
    }
    if (content.interrupted) emit({ type: "response-ended", status: "cancelled" })
    if (content.inputTranscription?.text) {
      emit({
        type: "transcript",
        role: "user",
        text: content.inputTranscription.text,
        final: Boolean(content.inputTranscription.finished),
      })
    }
    if (content.outputTranscription?.text) {
      emit({
        type: "transcript",
        role: "assistant",
        text: content.outputTranscription.text,
        final: Boolean(content.outputTranscription.finished),
      })
    }
    for (const part of content.modelTurn?.parts ?? []) {
      if (part.inlineData?.data) {
        emit({ type: "audio", pcm: pcmFromBase64(part.inlineData.data) })
      }
      if (part.functionCall?.name) {
        emit({
          type: "tool-call",
          id: String(part.functionCall.id ?? ""),
          name: String(part.functionCall.name),
          arguments: JSON.stringify(part.functionCall.args ?? {}),
        })
      }
    }
    if (content.turnComplete) emit({ type: "response-ended", status: "completed" })
  }

  sendAudio(pcm: Buffer) {
    this.send({
      realtimeInput: { mediaChunks: [{ mimeType: "audio/pcm;rate=16000", data: pcm.toString("base64") }] },
    })
  }

  sendText(text: string) {
    this.send({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } })
  }

  sendToolResult(callID: string, output: string) {
    this.send({
      toolResponse: {
        functionResponses: [{ id: callID, response: { output } }],
      },
    })
  }

  speak(text: string) {
    this.send({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } })
  }

  interrupt() {
    this.send({ clientContent: { turns: [], turnComplete: true, interrupt: true } })
  }

  async close() {
    const socket = this.socket
    this.socket = undefined
    socket?.close()
  }
}

/** Probe what a provider needs, for `/voice-doctor`. */
export function realtimeHints(config: VoiceConfig) {
  if (config.realtime.provider === "none") return "Realtime disabled: using STT → LLM → TTS."
  const key = resolveApiKey(config.realtime, process.env)
  return [
    `realtime ${config.realtime.provider} / ${config.realtime.model}`,
    `url      ${config.realtime.url || DEFAULT_REALTIME_URLS[config.realtime.provider] || "(custom)"}`,
    `key      ${config.realtime.apiKey ? "inline key" : key ? `env ${config.realtime.apiKeyEnv}` : `env ${config.realtime.apiKeyEnv} (missing)`}`,
    config.realtime.provider === "google"
      ? "note     Gemini Live needs 16 kHz input; the plugin resamples for you."
      : "note     Qwen Audio Realtime and OpenAI Realtime share the event envelope.",
  ].join("\n")
}

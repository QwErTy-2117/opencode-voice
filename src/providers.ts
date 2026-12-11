// Provider adapters for speech, text, and speech synthesis.
//
// Every adapter is a plain async function so it can be tested with a stub
// `fetch` and swapped by configuration. The shapes follow each vendor's
// OpenAI-compatible surface where one exists.
//
//   STT: multipart upload to /audio/transcriptions      (Groq, OpenAI,
//        DashScope compatible mode, any compatible server, local whisper.cpp)
//   LLM: chat completions with tool calling              (Groq, OpenAI,
//        DashScope compatible mode, any compatible server)
//   TTS: JSON POST to /audio/speech                      (Groq Orpheus, OpenAI,
//        DashScope CosyVoice; or a local command)

import { spawn } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { chunkText, pcmToWav } from "./audio.ts"
import { baseUrlFor, resolveApiKey, type VoiceConfig } from "./config.ts"

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export type ProviderDeps = {
  fetch: FetchLike
  env: Record<string, string | undefined>
  signal?: AbortSignal
  /** Per-request timeout in milliseconds, combined with `signal`. */
  timeoutMs?: number
}

/** Combine the caller's abort signal with a timeout, when one is configured. */
export function requestSignal(deps: ProviderDeps) {
  const timeout = deps.timeoutMs && deps.timeoutMs > 0 ? AbortSignal.timeout(deps.timeoutMs) : undefined
  if (!deps.signal || !timeout) return deps.signal ?? timeout
  return AbortSignal.any([deps.signal, timeout])
}

const trimSlash = (value: string) => value.replace(/\/+$/, "")

async function failure(response: Response, label: string) {
  let detail = ""
  try {
    detail = (await response.text()).slice(0, 400)
  } catch {}
  return new Error(`${label} failed: HTTP ${response.status}${detail ? ` · ${detail}` : ""}`)
}

// ---------------------------------------------------------------- speech-to-text

export type TranscribeInput = {
  /** PCM16LE mono at `sampleRate`. */
  pcm: Buffer
  sampleRate: number
  config: VoiceConfig
}

export async function transcribe(input: TranscribeInput, deps: ProviderDeps): Promise<string> {
  const { config } = input
  const key = resolveApiKey(config.stt, deps.env)
  if (config.stt.provider !== "local" && !key) {
    throw new Error(`Missing STT key: set ${config.stt.apiKeyEnv}`)
  }
  const base = baseUrlFor(config.stt.provider, config.stt.baseUrl)

  if (config.stt.provider === "local") {
    // A local OpenAI-compatible server (faster-whisper-server, whisper.cpp
    // /v1/audio/transcriptions, LM Studio, Ollama-compatible shims).
    return openAiTranscribe(input, { ...deps, key, base }, base || config.stt.baseUrl)
  }

  if (config.stt.provider === "dashscope") {
    return dashscopeTranscribe(input, deps, key, base)
  }

  return openAiTranscribe(input, { ...deps, key, base }, base)
}

async function openAiTranscribe(
  input: TranscribeInput,
  deps: ProviderDeps & { key: string; base: string },
  base: string,
) {
  const { config } = input
  const wav = toWav(input.pcm, input.sampleRate)
  const form = new FormData()
  form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "speech.wav")
  form.append("model", config.stt.model)
  form.append("response_format", "json")
  form.append("temperature", String(config.stt.temperature))
  if (config.stt.language) form.append("language", config.stt.language)
  if (config.stt.prompt) form.append("prompt", config.stt.prompt)

  const response = await deps.fetch(`${base}/audio/transcriptions`, {
    method: "POST",
    headers: deps.key ? { Authorization: `Bearer ${deps.key}` } : {},
    body: form,
    signal: requestSignal(deps),
  })
  if (!response.ok) throw await failure(response, "Transcription")
  const data = (await response.json()) as { text?: string }
  return String(data.text ?? "").trim()
}

async function dashscopeTranscribe(input: TranscribeInput, deps: ProviderDeps, key: string, base: string) {
  // Qwen3-ASR through the OpenAI-compatible chat endpoint.
  const { config } = input
  const wav = toWav(input.pcm, input.sampleRate)
  const url = `data:audio/wav;base64,${wav.toString("base64")}`
  const response = await deps.fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    signal: requestSignal(deps),
    body: JSON.stringify({
      model: config.stt.model || "qwen3-asr-flash",
      messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data: url } }] }],
      stream: false,
      ...(config.stt.language || config.stt.prompt
        ? { asr_options: { ...(config.stt.language ? { language: config.stt.language } : {}), enable_itn: true } }
        : { asr_options: { enable_itn: true } }),
    }),
  })
  if (!response.ok) throw await failure(response, "Qwen ASR")
  const data = (await response.json()) as { choices?: Array<{ message?: { content?: unknown } }> }
  const content = data.choices?.[0]?.message?.content
  if (typeof content === "string") return content.trim()
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : String((part as { text?: string })?.text ?? "")))
      .join("")
      .trim()
  }
  return ""
}

function toWav(pcm: Buffer, sampleRate: number) {
  return pcmToWav(pcm, { sampleRate, channels: 1 })
}

// ---------------------------------------------------------------- chat / tools

export type ToolSpec = {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool"
  content: string
  toolName?: string
  toolCallID?: string
}

export type ChatToolCall = { id: string; name: string; arguments: string }

export type ChatResult = {
  text: string
  toolCalls: ChatToolCall[]
  usage?: { input?: number; output?: number }
}

export type ChatInput = {
  messages: ChatMessage[]
  tools: ToolSpec[]
  config: VoiceConfig
}

export async function chat(input: ChatInput, deps: ProviderDeps): Promise<ChatResult> {
  const { config } = input
  const key = resolveApiKey(config.llm, deps.env)
  if (!key) throw new Error(`Missing LLM key: set ${config.llm.apiKeyEnv}`)
  const base = baseUrlFor(config.llm.provider, config.llm.baseUrl)
  const messages = input.messages.map((message) => toWireMessage(message))
  const body: Record<string, unknown> = {
    model: config.llm.model,
    messages,
    temperature: config.llm.temperature,
    max_tokens: config.llm.maxTokens,
    stream: false,
  }
  if (input.tools.length > 0 && config.llm.delegate) {
    body.tools = input.tools.map((tool) => ({
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }))
    body.tool_choice = "auto"
  }

  const response = await deps.fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: requestSignal(deps),
  })
  if (!response.ok) throw await failure(response, "Chat")
  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> } }>
    usage?: { prompt_tokens?: number; completion_tokens?: number }
  }
  const message = data.choices?.[0]?.message
  const toolCalls = (message?.tool_calls ?? []).map((call, index) => ({
    id: call.id || `call_${index}`,
    name: call.function?.name ?? "",
    arguments: call.function?.arguments || "{}",
  }))
  return {
    text: String(message?.content ?? "").trim(),
    toolCalls: toolCalls.filter((call) => call.name),
    usage: {
      input: data.usage?.prompt_tokens,
      output: data.usage?.completion_tokens,
    },
  }
}

function toWireMessage(message: ChatMessage) {
  if (message.role === "tool") {
    return { role: "tool", content: message.content, tool_call_id: message.toolCallID }
  }
  return { role: message.role, content: message.content }
}

// ---------------------------------------------------------------- text-to-speech

export type SynthesizeInput = {
  text: string
  config: VoiceConfig
}

export type AudioClip = { data: Buffer; format: "wav" | "mp3" }

export async function synthesize(input: SynthesizeInput, deps: ProviderDeps): Promise<AudioClip> {
  const { config } = input
  if (config.tts.provider === "command") {
    return synthesizeCommand(input, deps)
  }
  const key = resolveApiKey(config.tts, deps.env)
  if (!key) throw new Error(`Missing TTS key: set ${config.tts.apiKeyEnv}`)
  const base = baseUrlFor(config.tts.provider, config.tts.baseUrl)
  const payload: Record<string, unknown> = {
    model: config.tts.model,
    input: input.text,
    voice: config.tts.voice,
    response_format: config.tts.format,
  }
  if (config.tts.speed !== 1) payload.speed = config.tts.speed

  const response = await deps.fetch(`${base}/audio/speech`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: requestSignal(deps),
  })
  if (!response.ok) throw await failure(response, "Speech synthesis")
  const bytes = Buffer.from(await response.arrayBuffer())
  return { data: bytes, format: config.tts.format }
}

async function synthesizeCommand(input: SynthesizeInput, deps: ProviderDeps): Promise<AudioClip> {
  const { config } = input
  const directory = await mkdtemp(path.join(tmpdir(), "opencode-voice-tts-"))
  const out = path.join(directory, `speech.${config.tts.format}`)
  const command = config.tts.command
    .replaceAll("{text}", input.text)
    .replaceAll("{out}", out)
    .replaceAll("{voice}", config.tts.voice)
    .replaceAll("{model}", config.tts.model)
    .replaceAll("{rate}", String(24000))
  try {
    await runShell(command, deps.signal)
    const data = await readFile(out)
    return { data, format: config.tts.format }
  } finally {
    void rm(directory, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------- text for the ear

const MARKDOWN_PATTERNS: Array<[RegExp, string]> = [
  [/```[\s\S]*?```/g, " code block "],
  [/`([^`]+)`/g, "$1"],
  [/!\[[^\]]*\]\([^)]*\)/g, " image "],
  [/\[([^\]]+)\]\([^)]*\)/g, "$1"],
  [/^#{1,6}\s+/gm, ""],
  [/\*\*([^*]+)\*\*/g, "$1"],
  [/(^|\s)\*([^*]+)\*/g, "$1$2"],
  [/(^|\s)_([^_]+)_/g, "$1$2"],
  [/^\s*[-*+]\s+/gm, ""],
  [/^\s*>\s?/gm, ""],
  [/\|/g, " "],
  [/^[-:\s|]+$/gm, ""],
]

/** Turn assistant markdown into something worth hearing. */
export function speakable(text: string, maxChars = 0) {
  let result = text
  for (const [pattern, replacement] of MARKDOWN_PATTERNS) result = result.replace(pattern, replacement)
  result = result
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_]{1}([a-z])/gi, " $1")
    .replace(/\b(src|lib|dist|pkg)\/([\w./-]+)/g, "$2")
    .replace(/\.(tsx?|jsx?|json|md|py|rs|go|css|html)\b/g, " dot $1")
    .replace(/https?:\/\/\S+/g, " a link ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  if (maxChars > 0 && result.length > maxChars) {
    const clipped = result.slice(0, maxChars)
    const stop = Math.max(clipped.lastIndexOf(". "), clipped.lastIndexOf("! "), clipped.lastIndexOf("? "))
    result = stop > maxChars * 0.4 ? clipped.slice(0, stop + 1) : `${clipped.trim()}…`
  }
  return result
}

/** Chunk speakable text to the per-request limit. */
export function speechChunks(text: string, config: VoiceConfig) {
  const prepared = speakable(text, config.tts.summarizeAbove)
  return chunkText(prepared, config.tts.maxChars)
}

export function runShell(command: string, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("sh", ["-c", command], { stdio: ["ignore", "ignore", "pipe"] })
    let stderr = ""
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    const abort = () => child.kill("SIGTERM")
    signal?.addEventListener("abort", abort, { once: true })
    child.on("error", (error) => {
      signal?.removeEventListener("abort", abort)
      reject(error)
    })
    child.on("close", (code) => {
      signal?.removeEventListener("abort", abort)
      if (code === 0) return resolve()
      reject(new Error(`Command failed (${code}): ${stderr.trim().slice(0, 300) || command}`))
    })
  })
}

/** Write a clip to a temp file and play it with the configured command. */
export async function playClip(
  clip: AudioClip,
  config: VoiceConfig,
  deps: ProviderDeps & { onStarted?: (pid?: number) => void },
) {
  const directory = await mkdtemp(path.join(tmpdir(), "opencode-voice-play-"))
  const file = path.join(directory, `speech.${clip.format}`)
  await writeFile(file, clip.data)
  const command =
    config.output.playCommand ||
    `aplay -q -D {device} {file} 2>/dev/null || ffplay -nodisp -autoexit -loglevel quiet {file}`
  const expanded = command
    .replaceAll("{file}", file)
    .replaceAll("{device}", config.output.device || "default")
    .replaceAll("{rate}", String(24000))
    .replaceAll("{channels}", "1")
  try {
    await runShell(expanded, deps.signal)
  } finally {
    void rm(directory, { recursive: true, force: true })
  }
}

export type { VoiceConfig }

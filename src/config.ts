// Configuration for opencode-voice.
//
// Precedence (lowest to highest):
//   defaults -> config file -> plugin options -> environment -> in-TUI settings
//
// The config file lives at `$XDG_CONFIG_HOME/opencode/voice.json`
// (usually `~/.config/opencode/voice.json`). A project can override it with
// `.opencode/voice.json`. Plugin options come from the `plugins` entry in
// `cli.json`. In-TUI settings are stored with the plugin's durable storage and
// win over everything else so that `/voice-settings` is always authoritative.
//
// Secrets are never required to be written to disk: every provider takes an
// `apiKeyEnv` name and reads the key from the environment. `apiKey` is supported
// for convenience and is documented as the less safe option.

import { readFileSync, existsSync } from "node:fs"
import path from "node:path"
import os from "node:os"

export const STT_PROVIDERS = ["groq", "openai", "dashscope", "openai-compatible", "local"] as const
export const LLM_PROVIDERS = ["groq", "openai", "dashscope", "openai-compatible"] as const
export const TTS_PROVIDERS = ["groq", "openai", "dashscope", "openai-compatible", "command"] as const
export const REALTIME_PROVIDERS = ["none", "openai", "dashscope", "google", "custom"] as const
export const INPUT_MODES = ["vad", "push-to-talk"] as const
export const CALL_MODES = ["agent", "direct"] as const
export const VAD_BACKENDS = ["silero", "rms"] as const
export const ORB_STYLES = ["orb", "pulse", "wave", "ring"] as const
export const UI_POSITIONS = ["composer", "panel"] as const

export type SttProvider = (typeof STT_PROVIDERS)[number]
export type LlmProvider = (typeof LLM_PROVIDERS)[number]
export type TtsProvider = (typeof TTS_PROVIDERS)[number]
export type RealtimeProvider = (typeof REALTIME_PROVIDERS)[number]
export type InputMode = (typeof INPUT_MODES)[number]
export type CallMode = (typeof CALL_MODES)[number]
export type VadBackend = (typeof VAD_BACKENDS)[number]
export type OrbStyle = (typeof ORB_STYLES)[number]
export type UiPosition = (typeof UI_POSITIONS)[number]

export type VoiceConfig = {
  /** Master switch. When false the plugin registers no UI and no bindings. */
  enabled: boolean
  /** `agent` = a dedicated voice LLM that can delegate to the session. `direct` = speak straight into the session. */
  mode: CallMode
  input: {
    mode: InputMode
    /** ALSA/Pulse device name, passed to the recorder command. Empty = system default. */
    device: string
    sampleRate: number
    channels: number
    vad: {
      /** `silero` = neural VAD (default). `rms` = plain energy gate, no Python needed. */
      backend: VadBackend
      /** RMS gate in 0..1, used by the `rms` backend and for barge-in. */
      threshold: number
      /** Speech probability in 0..1 at which Silero counts a chunk as speech. */
      probability: number
      /** Silence (ms) that ends an utterance once speech started. */
      silenceMs: number
      /** Ignore bursts shorter than this. */
      minSpeechMs: number
      /** Hard cap for one utterance; auto-submits what was captured. */
      maxUtteranceMs: number
      /** Extra ms kept before speech starts so the first syllable is not clipped. */
      prerollMs: number
    }
    /** Full command override. Placeholders: {out} {rate} {channels} {device}. Streams raw PCM16LE to stdout when {out} is absent. */
    recordCommand: string
  }
  output: {
    device: string
    /** 0..1 */
    volume: number
    /** Play a short confirmation beep before/after listening. */
    chime: boolean
    /** Play a file / PCM command override. Placeholders: {file} {rate} {channels}. */
    playCommand: string
    /** Kill playback as soon as the microphone hears speech. */
    bargeIn: boolean
  }
  stt: {
    provider: SttProvider
    model: string
    language: string
    baseUrl: string
    apiKeyEnv: string
    apiKey: string
    /** Bias prompt for the recognizer (names, jargon). */
    prompt: string
    temperature: number
    timeoutMs: number
  }
  llm: {
    provider: LlmProvider
    model: string
    baseUrl: string
    apiKeyEnv: string
    apiKey: string
    temperature: number
    maxTokens: number
    systemPrompt: string
    timeoutMs: number
    /** Let the voice agent hand work to the real OpenCode session. */
    delegate: boolean
  }
  tts: {
    provider: TtsProvider
    model: string
    voice: string
    baseUrl: string
    apiKeyEnv: string
    apiKey: string
    format: "wav" | "mp3"
    speed: number
    /** Groq/Orpheus accepts 200 characters per request; longer text is chunked. */
    maxChars: number
    /** Skip TTS above this many characters and speak a short summary instead. */
    summarizeAbove: number
    /** Command override for local engines. Placeholders: {text} {out} {voice} {model} {rate}. */
    command: string
    timeoutMs: number
  }
  realtime: {
    provider: RealtimeProvider
    model: string
    url: string
    apiKeyEnv: string
    apiKey: string
    voice: string
    /** Extra JSON merged into the session.update payload. */
    sessionOverrides: Record<string, unknown>
    inputSampleRate: number
    outputSampleRate: number
  }
  orb: {
    /** Grid is square: size x size cells. The brief asks for 32. */
    size: number
    fps: number
    style: OrbStyle
    /** Brightness ramp, darkest to brightest. Dots only by design. */
    charset: string
    /** Hex colours, darkest to brightest. */
    palette: string[]
    /** React to microphone level, not just to the state animation. */
    audioReactive: boolean
  }
  ui: {
    /** `composer` = stage above the prompt. `panel` = fullscreen side panel. */
    position: UiPosition
    showTranscript: boolean
    transcriptLines: number
    showOrb: boolean
  }
  behavior: {
    speakReplies: boolean
    /** Speak nothing while the session is busy; speak the result when it goes idle. */
    speakOnComplete: boolean
    /** Listen again automatically after the agent finishes speaking. */
    autoListen: boolean
    /** Spoken confirmation of delegation ("on it"). */
    acknowledge: boolean
    /** Interrupt speech when the user types into the composer. */
    stopOnType: boolean
    /** Keep this many turns of voice history for the voice LLM. */
    historyTurns: number
  }
}

export const DEFAULT_SYSTEM_PROMPT = `You are the voice half of an OpenCode coding assistant. You speak out loud, so keep answers short: one to three sentences, no markdown, no code blocks, no file paths read character by character.

Two kinds of turns:
- Conversation: greetings, questions about what the coding agent is doing, quick advice. Answer directly, briefly, in the user's language.
- Work: anything that needs the repository, the shell, files, tests, a build, or a code change. Call the "ask_opencode" tool with a clear, self-contained instruction. Then say one short sentence that you are on it. The instruction must stand alone, because the coding agent cannot hear this conversation.

Never invent progress or results. When the tool returns the agent's answer, summarise it for the ear: what happened, what matters, what to do next. Never read diffs or code aloud.`

export const DEFAULT_CONFIG: VoiceConfig = {
  enabled: true,
  mode: "agent",
  input: {
    mode: "vad",
    device: "",
    sampleRate: 16000,
    channels: 1,
    vad: {
      backend: "silero",
      threshold: 0.018,
      probability: 0.5,
      silenceMs: 800,
      minSpeechMs: 250,
      maxUtteranceMs: 30000,
      prerollMs: 300,
    },
    recordCommand: "",
  },
  output: {
    device: "",
    volume: 1,
    chime: true,
    playCommand: "",
    bargeIn: true,
  },
  stt: {
    provider: "groq",
    model: "whisper-large-v3-turbo",
    language: "",
    baseUrl: "",
    apiKeyEnv: "GROQ_API_KEY",
    apiKey: "",
    prompt: "",
    temperature: 0,
    timeoutMs: 30000,
  },
  llm: {
    provider: "groq",
    model: "openai/gpt-oss-120b",
    baseUrl: "",
    apiKeyEnv: "GROQ_API_KEY",
    apiKey: "",
    temperature: 0.4,
    maxTokens: 400,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    timeoutMs: 30000,
    delegate: true,
  },
  tts: {
    provider: "groq",
    model: "canopylabs/orpheus-v1-english",
    voice: "troy",
    baseUrl: "",
    apiKeyEnv: "GROQ_API_KEY",
    apiKey: "",
    format: "wav",
    speed: 1,
    maxChars: 200,
    summarizeAbove: 1200,
    command: "",
    timeoutMs: 30000,
  },
  realtime: {
    provider: "none",
    model: "gpt-realtime-2.1",
    url: "",
    apiKeyEnv: "OPENAI_API_KEY",
    apiKey: "",
    voice: "",
    sessionOverrides: {},
    inputSampleRate: 24000,
    outputSampleRate: 24000,
  },
  orb: {
    size: 32,
    fps: 24,
    style: "orb",
    charset: " .·∙•●",
    palette: ["#1b2a3a", "#1f4b63", "#2a7fa1", "#49b6cf", "#8fe6ee"],
    audioReactive: true,
  },
  ui: {
    position: "composer",
    showTranscript: true,
    transcriptLines: 3,
    showOrb: true,
  },
  behavior: {
    speakReplies: true,
    speakOnComplete: true,
    autoListen: true,
    acknowledge: true,
    stopOnType: false,
    historyTurns: 8,
  },
}

export type ConfigLayer = {
  file?: unknown
  options?: unknown
  env?: Record<string, string | undefined>
  settings?: unknown
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Deep merge where arrays and primitives replace. `undefined` never erases a value. */
export function merge<T>(base: T, patch: unknown): T {
  if (!isObject(patch)) return base
  if (!isObject(base)) return patch as T
  const result: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    const previous = result[key]
    result[key] = isObject(value) && isObject(previous) ? merge(previous, value) : value
  }
  return result as T
}

export function configPaths(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()) {
  const configHome = env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")
  return {
    global: path.join(configHome, "opencode", "voice.json"),
    project: path.join(cwd, ".opencode", "voice.json"),
  }
}

export function readConfigFile(file: string, warn: (message: string) => void = () => {}) {
  if (!existsSync(file)) return undefined
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch (error) {
    warn(`Ignoring ${file}: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

function envLayer(env: Record<string, string | undefined>) {
  const input: Record<string, unknown> = {}
  const set = (section: string, key: string, name: string, parse: (value: string) => unknown = (v) => v) => {
    const value = env[name]
    if (value === undefined || value === "") return
    input[section] = { ...(input[section] as object), [key]: parse(value) }
  }
  set("input", "mode", "VOICE_INPUT_MODE")
  set("input", "vad", "VOICE_VAD_BACKEND", (value) => ({ backend: value }))
  set("input", "device", "VOICE_INPUT_DEVICE")
  set("output", "device", "VOICE_OUTPUT_DEVICE")
  set("input", "recordCommand", "VOICE_RECORD_COMMAND")
  set("output", "playCommand", "VOICE_PLAY_COMMAND")
  set("stt", "provider", "VOICE_STT_PROVIDER")
  set("stt", "model", "VOICE_STT_MODEL")
  set("stt", "language", "VOICE_STT_LANGUAGE")
  set("stt", "baseUrl", "VOICE_STT_URL")
  set("stt", "apiKey", "VOICE_STT_KEY")
  set("llm", "provider", "VOICE_LLM_PROVIDER")
  set("llm", "model", "VOICE_LLM_MODEL")
  set("llm", "baseUrl", "VOICE_LLM_URL")
  set("llm", "apiKey", "VOICE_LLM_KEY")
  set("tts", "provider", "VOICE_TTS_PROVIDER")
  set("tts", "model", "VOICE_TTS_MODEL")
  set("tts", "voice", "VOICE_TTS_VOICE")
  set("tts", "baseUrl", "VOICE_TTS_URL")
  set("tts", "apiKey", "VOICE_TTS_KEY")
  set("realtime", "provider", "VOICE_REALTIME_PROVIDER")
  set("realtime", "model", "VOICE_REALTIME_MODEL")
  set("realtime", "url", "VOICE_REALTIME_URL")
  set("realtime", "apiKey", "VOICE_REALTIME_KEY")
  set("realtime", "voice", "VOICE_REALTIME_VOICE")
  set("orb", "style", "VOICE_ORB_STYLE")
  set("orb", "size", "VOICE_ORB_SIZE", Number)
  set("orb", "fps", "VOICE_ORB_FPS", Number)
  return input
}

export type ResolvedConfig = {
  config: VoiceConfig
  /** Where each value came from, for `/voice-settings` and troubleshooting. */
  sources: string[]
  warnings: string[]
}

export function resolveConfig(layers: ConfigLayer): ResolvedConfig {
  const warnings: string[] = []
  const warn = (message: string) => warnings.push(message)
  let config = DEFAULT_CONFIG
  const sources: string[] = ["defaults"]
  if (layers.file !== undefined) {
    config = merge(config, layers.file)
    sources.push("config file")
  }
  if (layers.options !== undefined) {
    config = merge(config, layers.options)
    sources.push("plugin options")
  }
  const fromEnv = envLayer(layers.env ?? process.env)
  if (Object.keys(fromEnv).length > 0) {
    config = merge(config, fromEnv)
    sources.push("environment")
  }
  if (layers.settings !== undefined) {
    config = merge(config, layers.settings)
    sources.push("in-TUI settings")
  }
  config = normalizeConfig(config, warn)
  return { config, sources, warnings }
}

/** Clamp, coerce, and drop values a provider cannot use. Returns a fresh object. */
export function normalizeConfig(input: VoiceConfig, warn: (message: string) => void = () => {}): VoiceConfig {
  const config: VoiceConfig = merge(DEFAULT_CONFIG, input)
  const clamp = (value: number, min: number, max: number, fallback: number) => {
    const number = Number(value)
    if (!Number.isFinite(number)) return fallback
    return Math.min(max, Math.max(min, number))
  }
  const oneOf = <T extends readonly string[]>(list: T, value: unknown, fallback: T[number], label: string): T[number] => {
    if (list.includes(String(value))) return String(value) as T[number]
    warn(`Unknown ${label} "${String(value)}"; using "${fallback}".`)
    return fallback
  }
  config.enabled = config.enabled !== false
  config.mode = oneOf(CALL_MODES, config.mode, "agent", "mode")
  config.input.mode = oneOf(INPUT_MODES, config.input.mode, "vad", "input mode")
  config.input.sampleRate = clamp(config.input.sampleRate, 8000, 48000, 16000)
  config.input.channels = clamp(config.input.channels, 1, 2, 1)
  config.input.vad.backend = oneOf(VAD_BACKENDS, config.input.vad.backend, "silero", "VAD backend")
  config.input.vad.threshold = clamp(config.input.vad.threshold, 0.0005, 0.5, 0.018)
  config.input.vad.probability = clamp(config.input.vad.probability, 0.05, 0.95, 0.5)
  config.input.vad.silenceMs = clamp(config.input.vad.silenceMs, 100, 10000, 800)
  config.input.vad.minSpeechMs = clamp(config.input.vad.minSpeechMs, 50, 10000, 250)
  config.input.vad.maxUtteranceMs = clamp(config.input.vad.maxUtteranceMs, 1000, 300000, 30000)
  config.input.vad.prerollMs = clamp(config.input.vad.prerollMs, 0, 3000, 300)
  config.output.volume = clamp(config.output.volume, 0, 1, 1)
  config.stt.provider = oneOf(STT_PROVIDERS, config.stt.provider, "groq", "STT provider")
  config.llm.provider = oneOf(LLM_PROVIDERS, config.llm.provider, "groq", "LLM provider")
  config.tts.provider = oneOf(TTS_PROVIDERS, config.tts.provider, "groq", "TTS provider")
  config.realtime.provider = oneOf(REALTIME_PROVIDERS, config.realtime.provider, "none", "realtime provider")
  config.stt.temperature = clamp(config.stt.temperature, 0, 1, 0)
  config.llm.temperature = clamp(config.llm.temperature, 0, 2, 0.4)
  config.llm.maxTokens = clamp(config.llm.maxTokens, 32, 8192, 400)
  config.tts.speed = clamp(config.tts.speed, 0.5, 2, 1)
  config.tts.maxChars = clamp(config.tts.maxChars, 40, 4096, 200)
  config.tts.summarizeAbove = clamp(config.tts.summarizeAbove, 0, 100000, 1200)
  config.tts.format = config.tts.format === "mp3" ? "mp3" : "wav"
  config.realtime.inputSampleRate = clamp(config.realtime.inputSampleRate, 8000, 48000, 24000)
  config.realtime.outputSampleRate = clamp(config.realtime.outputSampleRate, 8000, 48000, 24000)
  config.orb.size = clamp(config.orb.size, 8, 64, 32)
  config.orb.fps = clamp(config.orb.fps, 1, 60, 24)
  config.orb.style = oneOf(ORB_STYLES, config.orb.style, "orb", "orb style")
  config.orb.charset = String(config.orb.charset || " .·∙•●")
  if (!Array.isArray(config.orb.palette) || config.orb.palette.length === 0) {
    config.orb.palette = [...DEFAULT_CONFIG.orb.palette]
  }
  config.ui.position = oneOf(UI_POSITIONS, config.ui.position, "composer", "UI position")
  config.ui.transcriptLines = clamp(config.ui.transcriptLines, 0, 3, 3)
  config.behavior.historyTurns = clamp(config.behavior.historyTurns, 0, 40, 8)
  if (config.realtime.provider !== "none" && config.realtime.provider !== "custom" && !config.realtime.url) {
    config.realtime.url = DEFAULT_REALTIME_URLS[config.realtime.provider] ?? ""
  }
  return config
}

export const DEFAULT_REALTIME_URLS: Partial<Record<RealtimeProvider, string>> = {
  openai: "wss://api.openai.com/v1/realtime",
  dashscope: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
  google:
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
}

export const DEFAULT_BASE_URLS: Record<string, string> = {
  groq: "https://api.groq.com/openai/v1",
  openai: "https://api.openai.com/v1",
  dashscope: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  "openai-compatible": "",
  local: "http://127.0.0.1:8080/v1",
}

export function baseUrlFor(provider: string, configured: string) {
  if (configured) return configured.replace(/\/+$/, "")
  return DEFAULT_BASE_URLS[provider] ?? ""
}

function envValue(env: Record<string, string | undefined>, name: string) {
  if (!name) return ""
  return env[name] ?? ""
}

/**
 * Resolve the key for one provider section. `apiKey` wins over the environment
 * variable so a deliberately pasted key behaves as written, but the environment
 * path stays the documented default.
 */
export function resolveApiKey(
  section: { apiKey: string; apiKeyEnv: string },
  env: Record<string, string | undefined> = process.env,
) {
  return section.apiKey || envValue(env, section.apiKeyEnv)
}

export function describeConfig(config: VoiceConfig, env: Record<string, string | undefined> = process.env) {
  const key = (section: { apiKey: string; apiKeyEnv: string }) => {
    if (section.apiKey) return "inline key"
    const value = envValue(env, section.apiKeyEnv)
    return value ? `env ${section.apiKeyEnv}` : `env ${section.apiKeyEnv} (missing)`
  }
  return [
    `mode            ${config.mode}`,
    `input           ${config.input.mode} · ${config.input.sampleRate} Hz · device ${config.input.device || "default"}`,
    `vad             ${config.input.vad.backend}${config.input.vad.backend === "silero" ? ` · p>=${config.input.vad.probability}` : ` · threshold ${config.input.vad.threshold}`}`,
    `stt             ${config.stt.provider} / ${config.stt.model} · ${key(config.stt)}`,
    `llm             ${config.llm.provider} / ${config.llm.model} · ${key(config.llm)}`,
    `tts             ${config.tts.provider} / ${config.tts.model} / ${config.tts.voice} · ${key(config.tts)}`,
    `realtime        ${config.realtime.provider}${config.realtime.provider === "none" ? "" : ` / ${config.realtime.model} · ${key(config.realtime)}`}`,
    `orb             ${config.orb.style} ${config.orb.size}x${config.orb.size} @ ${config.orb.fps}fps`,
    `ui              ${config.ui.position} · transcript ${config.ui.showTranscript ? `${config.ui.transcriptLines} lines` : "off"}`,
  ].join("\n")
}

/** Missing required settings for the pipeline in its current mode. */
export function missingSettings(config: VoiceConfig, env: Record<string, string | undefined> = process.env) {
  const missing: string[] = []
  if (config.realtime.provider !== "none") {
    if (!resolveApiKey(config.realtime, env) && config.realtime.provider !== "custom") {
      missing.push(`realtime key (${config.realtime.apiKeyEnv})`)
    }
    return missing
  }
  if (!resolveApiKey(config.stt, env)) missing.push(`STT key (${config.stt.apiKeyEnv})`)
  if (config.mode === "agent" && !resolveApiKey(config.llm, env)) {
    missing.push(`LLM key (${config.llm.apiKeyEnv})`)
  }
  if (config.tts.provider !== "command" && !resolveApiKey(config.tts, env)) {
    missing.push(`TTS key (${config.tts.apiKeyEnv})`)
  }
  if (config.tts.provider === "command" && !config.tts.command) {
    missing.push("TTS command (tts.command)")
  }
  return missing
}

/**
 * The in-TUI store wins over the config file, so persisting a whole resolved
 * config would freeze every default into the store: a later version's new
 * fields, or a value the user added to voice.json, would never take effect.
 * Store only the leaves that differ from the file/options/environment layers.
 */
export function changedFrom(next: VoiceConfig, base: VoiceConfig): Partial<VoiceConfig> {
  const keyOf = (value: unknown) => JSON.stringify(value)
  const output: Record<string, unknown> = {}
  for (const [section, value] of Object.entries(next as Record<string, unknown>)) {
    if (!isPlainObject(value)) {
      if (keyOf(value) !== keyOf((base as Record<string, unknown>)[section])) output[section] = value
      continue
    }
    const baseSection = (base as Record<string, unknown>)[section]
    const sectionOut: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const reference = isPlainObject(baseSection) ? (baseSection as Record<string, unknown>)[key] : undefined
      if (keyOf(item) !== keyOf(reference)) sectionOut[key] = item
    }
    if (Object.keys(sectionOut).length > 0) output[section] = sectionOut
  }
  return output as Partial<VoiceConfig>
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}


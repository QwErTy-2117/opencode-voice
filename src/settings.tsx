import { Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { PRESETS } from "./presets.ts"
import { describeConfig, missingSettings, ORB_STYLES, INPUT_MODES, UI_POSITIONS, type VoiceConfig } from "./config.ts"
import type { Controller } from "./controller.ts"
import { stateLabel } from "./orb.ts"
import { detectSilero } from "./vad.ts"
import { VoiceStage } from "./stage.tsx"

type Menu = {
  title: string
  current?: string
  options: Array<{ title: string; value: string; description?: string; category?: string }>
}

/**
 * `/voice-settings`: an in-TUI editor. Everything is reachable without editing
 * JSON, and every change is persisted to the plugin's durable store so it
 * survives restarts and reloads.
 */
export async function openSettings(context: Plugin.Context, controller: Controller) {
  for (;;) {
    const config = controller.config
    const choice = await context.ui.dialog.select<string>({
      title: "Voice settings",
      placeholder: "Change a setting…",
      options: [
        {
          title: "Presets",
          value: "presets",
          description: "Apply a ready-made provider stack",
          category: "Start here",
        },
        {
          title: `Call mode · ${config.mode}`,
          value: "mode",
          description: "agent = voice LLM plans; direct = transcript goes straight to the session",
          category: "Pipeline",
        },
        {
          title: `STT · ${config.stt.provider} / ${config.stt.model}`,
          value: "stt",
          description: "Speech to text",
          category: "Pipeline",
        },
        {
          title: `LLM · ${config.llm.provider} / ${config.llm.model}`,
          value: "llm",
          description: "The voice planner (agent mode)",
          category: "Pipeline",
        },
        {
          title: `TTS · ${config.tts.provider} / ${config.tts.model} / ${config.tts.voice}`,
          value: "tts",
          description: "Text to speech",
          category: "Pipeline",
        },
        {
          title: `Realtime · ${config.realtime.provider}`,
          value: "realtime",
          description: "Speech-to-speech; when set, STT/LLM/TTS are bypassed",
          category: "Pipeline",
        },
        {
          title: `Meter · ${config.ui.showOrb ? `${config.orb.fps}fps${config.orb.audioReactive ? " · reactive" : ""}` : "hidden"}`,
          value: "orb",
          description: "The live visualiser in the call capsule",
          category: "Interface",
        },
        {
          title: `Input · ${config.input.mode}`,
          value: "input",
          description: "vad listens continuously; push-to-talk sends on release",
          category: "Interface",
        },
        {
          title: `Voice detection · ${config.input.vad.backend}`,
          value: "vad",
          description: "Silero neural VAD, or a plain RMS gate",
          category: "Interface",
        },
        {
          title: `Microphone · ${config.input.device || "system default"}`,
          value: "mic",
          description: "ALSA / PulseAudio device name",
          category: "Interface",
        },
        {
          title: `Speaker · ${config.output.device || "system default"}`,
          value: "speaker",
          description: "Playback device name",
          category: "Interface",
        },
        {
          title: `Position · ${config.ui.position}`,
          value: "position",
          description: "Where the voice stage appears",
          category: "Interface",
        },
        {
          title: `Captions · ${config.ui.showTranscript ? `${config.ui.transcriptLines} lines` : "hidden"}`,
          value: "transcript",
          description: "The few spoken lines shown in the capsule (max 3)",
          category: "Interface",
        },
        {
          title: `Speak replies · ${config.behavior.speakReplies ? "on" : "off"}`,
          value: "speak",
          description: "Read answers aloud",
          category: "Behaviour",
        },
        {
          title: `Delegate to the session · ${config.llm.delegate ? "on" : "off"}`,
          value: "delegate",
          description: "Let the voice agent hand work to the real coding agent",
          category: "Behaviour",
        },
        {
          title: `Auto-listen · ${config.behavior.autoListen ? "on" : "off"}`,
          value: "autolisten",
          description: "Start listening again after each answer",
          category: "Behaviour",
        },
        {
          title: `System prompt`,
          value: "prompt",
          description: "Instructions the voice planner runs with",
          category: "Behaviour",
        },
        {
          title: "Show current configuration",
          value: "show",
          description: "Providers, models, keys, sources",
          category: "Diagnostics",
        },
        {
          title: "Reset in-TUI settings",
          value: "reset",
          description: "Fall back to the config file and defaults",
          category: "Diagnostics",
        },
      ],
    })
    if (choice === undefined) return

    switch (choice) {
      case "presets":
        await applyPreset(context, controller)
        break
      case "mode":
        await toggleSelection(context, controller, "Call mode", config.mode, [
          { title: "agent", value: "agent", description: "A voice LLM answers and delegates work" },
          { title: "direct", value: "direct", description: "Transcript is sent straight to the session" },
        ], (value) => controller.updateConfig({ ...config, mode: value as VoiceConfig["mode"] }))
        break
      case "stt":
        await configureStage(context, controller, "stt")
        break
      case "llm":
        await configureStage(context, controller, "llm")
        break
      case "tts":
        await configureStage(context, controller, "tts")
        break
      case "realtime":
        await configureRealtime(context, controller)
        break
      case "orb":
        await openOrbEditor(context, controller)
        break
      case "input":
        await toggleSelection(context, controller, "Input mode", config.input.mode,
          INPUT_MODES.map((mode) => ({
            title: mode,
            value: mode,
            description: mode === "vad" ? "Continuous listening with silence detection" : "Hold a key, release to send",
          })),
          (value) => controller.updateConfig({ ...config, input: { ...config.input, mode: value as VoiceConfig["input"]["mode"] } }),
        )
        break
      case "vad":
        await openVadSettings(context, controller)
        break
      case "mic":
        await editText(context, controller, "Microphone device", config.input.device, "empty = system default", (value) =>
          controller.updateConfig({ ...config, input: { ...config.input, device: value } }),
        )
        break
      case "speaker":
        await editText(context, controller, "Speaker device", config.output.device, "empty = system default", (value) =>
          controller.updateConfig({ ...config, output: { ...config.output, device: value } }),
        )
        break
      case "position":
        await toggleSelection(context, controller, "Stage position", config.ui.position,
          UI_POSITIONS.map((position) => ({
            title: position,
            value: position,
            description: position === "composer" ? "Above the prompt (prompt stays usable)" : "Fullscreen panel",
          })),
          (value) => controller.updateConfig({ ...config, ui: { ...config.ui, position: value as VoiceConfig["ui"]["position"] } }),
        )
        break
      case "transcript": {
        const value = await context.ui.dialog.prompt({
          title: "Caption lines",
          description: "0 hides the captions. 1 to 3 shows the latest spoken lines.",
          value: String(config.ui.transcriptLines),
        })
        if (value === undefined) break
        const lines = Number(value.trim())
        if (!Number.isFinite(lines) || lines < 0 || lines > 3) {
          context.ui.toast.show({ title: "Voice settings", message: "Enter a number from 0 to 3.", variant: "warning" })
          break
        }
        controller.updateConfig({
          ...config,
          ui: { ...config.ui, transcriptLines: lines, showTranscript: lines > 0 },
        })
        break
      }
      case "speak":
        controller.updateConfig({ ...config, behavior: { ...config.behavior, speakReplies: !config.behavior.speakReplies } })
        break
      case "delegate":
        controller.updateConfig({ ...config, llm: { ...config.llm, delegate: !config.llm.delegate } })
        break
      case "autolisten":
        controller.updateConfig({ ...config, behavior: { ...config.behavior, autoListen: !config.behavior.autoListen } })
        break
      case "prompt": {
        const value = await context.ui.dialog.prompt({
          title: "Voice system prompt",
          description: "One paragraph. Keep it terse: the model speaks aloud.",
          value: config.llm.systemPrompt,
        })
        if (value === undefined || !value.trim()) break
        controller.updateConfig({ ...config, llm: { ...config.llm, systemPrompt: value } })
        break
      }
      case "show":
        await context.ui.dialog.alert({
          title: "Voice configuration",
          message: [
            describeConfig(controller.config),
            "",
            `sources         ${controller.sources().join(" → ")}`,
            `missing         ${missingSettings(controller.config).join(", ") || "none"}`,
            ...(controller.warnings().length > 0 ? ["", "warnings:", ...controller.warnings()] : []),
          ].join("\n"),
        })
        break
      case "reset": {
        const confirmed = await context.ui.dialog.confirm({
          title: "Reset voice settings?",
          message: "In-TUI changes are discarded. The config file and defaults are kept.",
          label: { confirm: "Reset", cancel: "Keep" },
        })
        if (confirmed) await controller.reset()
        break
      }
    }
  }
}

async function openVadSettings(context: Plugin.Context, controller: Controller) {
  const config = controller.config
  const choice = await context.ui.dialog.select<string>({
    title: `Voice detection · ${config.input.vad.backend}`,
    options: [
      {
        title: "Silero (recommended)",
        value: "silero",
        description: "Neural VAD. Separates speech from noise, fans and keyboard clicks.",
      },
      {
        title: "RMS gate",
        value: "rms",
        description: "Plain energy threshold. No Python needed; fails in a noisy room.",
      },
    ],
  })
  if (choice === undefined) return
  if (choice === "silero") {
    const status = detectSilero()
    if (!status.ok) {
      const useAnyway = await context.ui.dialog.confirm({
        title: "Silero is not ready",
        message: `${status.reason}\n\nThe RMS gate will be used until it is fixed. Keep Silero selected?`,
        label: { confirm: "Keep Silero", cancel: "Use RMS" },
      })
      if (!useAnyway) {
        controller.updateConfig({ ...config, input: { ...config.input, vad: { ...config.input.vad, backend: "rms" } } })
        return
      }
    }
    controller.updateConfig({ ...config, input: { ...config.input, vad: { ...config.input.vad, backend: "silero" } } })
    return
  }
  const threshold = await context.ui.dialog.prompt({
    title: "RMS threshold",
    description: "0..1. Raise it in a noisy room. This also gates barge-in.",
    value: String(config.input.vad.threshold),
  })
  if (threshold === undefined) return
  const value = Number(threshold.trim())
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    context.ui.toast.show({ title: "Voice detection", message: "Enter a number from 0 to 1.", variant: "warning" })
    return
  }
  controller.updateConfig({
    ...config,
    input: { ...config.input, vad: { ...config.input.vad, backend: "rms", threshold: value } },
  })
}

async function toggleSelection(
  context: Plugin.Context,
  _controller: Controller,
  title: string,
  current: string,
  options: Menu["options"],
  apply: (value: string) => void,
) {
  const value = await context.ui.dialog.select<string>({ title, current, options })
  if (value === undefined) return
  apply(value)
}

async function editText(
  context: Plugin.Context,
  _controller: Controller,
  title: string,
  current: string,
  description: string,
  apply: (value: string) => void,
) {
  const value = await context.ui.dialog.prompt({ title, description, value: current })
  if (value === undefined) return
  apply(value.trim())
}

async function applyPreset(context: Plugin.Context, controller: Controller) {
  const preset = await context.ui.dialog.select<string>({
    title: "Voice presets",
    options: PRESETS.map((item) => ({
      title: item.label,
      value: item.id,
      description: item.description,
    })),
  })
  if (preset === undefined) return
  const found = PRESETS.find((item) => item.id === preset)
  if (!found) return
  const config: VoiceConfig = {
    ...controller.config,
    ...(found.patch.mode ? { mode: found.patch.mode } : {}),
    stt: { ...controller.config.stt, ...found.patch.stt },
    llm: { ...controller.config.llm, ...found.patch.llm },
    tts: { ...controller.config.tts, ...found.patch.tts },
    realtime: { ...controller.config.realtime, ...found.patch.realtime },
  }
  controller.updateConfig(config)
  await context.ui.dialog.alert({
    title: found.label,
    message: `${found.description}\n\n${describeConfig(controller.config)}${found.docs ? `\n\ndocs: ${found.docs}` : ""}`,
  })
}

async function configureStage(context: Plugin.Context, controller: Controller, stage: "stt" | "llm" | "tts") {
  const config = controller.config
  const section = config[stage]
  const choice = await context.ui.dialog.select<string>({
    title: `${stage.toUpperCase()} settings`,
    options: [
      { title: "Provider", value: "provider", description: section.provider },
      { title: "Model", value: "model", description: section.model },
      { title: "Base URL", value: "baseUrl", description: section.baseUrl || "provider default" },
      { title: "API key variable", value: "apiKeyEnv", description: section.apiKeyEnv || "(none)" },
      ...(stage === "tts" ? [{ title: "Voice", value: "voice", description: (section as VoiceConfig["tts"]).voice }] : []),
      ...(stage === "stt" ? [{ title: "Language", value: "language", description: (section as VoiceConfig["stt"]).language || "auto" }] : []),
      { title: "Back", value: "back" },
    ],
  })
  if (choice === undefined || choice === "back") return

  if (choice === "provider") {
    const provider = await context.ui.dialog.select<string>({
      title: `${stage.toUpperCase()} provider`,
      current: section.provider,
      options: providerOptions(stage).map((value) => ({ title: value, value })),
    })
    if (provider === undefined || provider === section.provider) return
    controller.updateConfig({
      ...config,
      [stage]: { ...section, ...providerPatch(stage, provider) },
    } as VoiceConfig)
    return
  }
  if (choice === "voice") {
    const voice = await context.ui.dialog.select<string>({
      title: "TTS voice",
      current: (section as VoiceConfig["tts"]).voice,
      options: voiceOptions((section as VoiceConfig["tts"]).model, (section as VoiceConfig["tts"]).provider).map((item) => ({
        title: item.title,
        value: item.value,
        description: item.description,
      })),
    })
    if (voice === undefined) return
    controller.updateConfig({ ...config, tts: { ...config.tts, voice } })
    return
  }
  if (choice === "model") {
    const models = modelOptions(stage, section.provider)
    if (models.length === 0) {
      const typed = await context.ui.dialog.prompt({
        title: `${stage.toUpperCase()} model`,
        description: "This provider has no built-in list; type the model id.",
        value: section.model,
      })
      if (typed === undefined || !typed.trim()) return
      controller.updateConfig({ ...config, [stage]: { ...section, model: typed.trim() } } as VoiceConfig)
      return
    }
    const model = await context.ui.dialog.select<string>({
      title: `${stage.toUpperCase()} model`,
      current: section.model,
      options: models.map((value) => ({ title: value, value })),
    })
    if (model === undefined) return
    controller.updateConfig({ ...config, [stage]: { ...section, model } } as VoiceConfig)
    return
  }
  const value = await context.ui.dialog.prompt({
    title: `${stage.toUpperCase()} ${choice}`,
    description:
      choice === "apiKeyEnv"
        ? "Name of the environment variable holding the key. Prefer this over storing a key in the config."
        : choice === "baseUrl"
          ? "Empty uses the provider default."
          : undefined,
    value: String((section as unknown as Record<string, unknown>)[choice] ?? ""),
  })
  if (value === undefined) return
  const trimmed = value.trim()
  if (choice === "baseUrl" && trimmed && !/^https?:\/\//.test(trimmed)) {
    context.ui.toast.show({
      title: `${stage.toUpperCase()} base URL`,
      message: "A base URL must start with http:// or https://.",
      variant: "warning",
    })
    return
  }
  controller.updateConfig({ ...config, [stage]: { ...section, [choice]: trimmed } } as VoiceConfig)
}

function providerOptions(stage: "stt" | "llm" | "tts") {
  if (stage === "tts") return ["groq", "openai", "dashscope", "openai-compatible", "command"]
  if (stage === "stt") return ["groq", "openai", "dashscope", "openai-compatible", "local"]
  return ["groq", "openai", "dashscope", "openai-compatible"]
}

/**
 * A model and key variable a provider legitimately defaults to. Switching
 * provider would otherwise carry the old provider's model name over and every
 * request would 404.
 */
const PROVIDER_DEFAULTS: Record<string, { model: string; apiKeyEnv: string }> = {
  groq: { model: "openai/gpt-oss-120b", apiKeyEnv: "GROQ_API_KEY" },
  openai: { model: "gpt-5-mini", apiKeyEnv: "OPENAI_API_KEY" },
  dashscope: { model: "qwen3-max", apiKeyEnv: "DASHSCOPE_API_KEY" },
  "openai-compatible": { model: "", apiKeyEnv: "OPENAI_API_KEY" },
  local: { model: "whisper-1", apiKeyEnv: "" },
  command: { model: "", apiKeyEnv: "" },
}

const STT_PROVIDER_DEFAULTS: Record<string, string> = {
  groq: "whisper-large-v3-turbo",
  openai: "whisper-1",
  dashscope: "qwen3-asr-flash",
  "openai-compatible": "",
  local: "whisper-1",
}

const TTS_PROVIDER_DEFAULTS: Record<string, { model: string; voice: string }> = {
  groq: { model: "canopylabs/orpheus-v1-english", voice: "troy" },
  openai: { model: "gpt-4o-mini-tts", voice: "alloy" },
  dashscope: { model: "qwen-tts", voice: "Cherry" },
  "openai-compatible": { model: "", voice: "" },
  command: { model: "", voice: "" },
}

/** Models a provider can plausibly run, for the model pickers. */
function modelOptions(stage: "stt" | "llm" | "tts", provider: string) {
  if (stage === "stt") {
    if (provider === "groq") return ["whisper-large-v3-turbo", "whisper-large-v3"]
    if (provider === "openai") return ["whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"]
    if (provider === "dashscope") return ["qwen3-asr-flash"]
    if (provider === "local") return ["whisper-1"]
    return []
  }
  if (stage === "llm") {
    if (provider === "groq") return ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]
    if (provider === "openai") return ["gpt-5-mini", "gpt-4o-mini"]
    if (provider === "dashscope") return ["qwen3-max", "qwen-plus"]
    return []
  }
  if (provider === "groq") return ["canopylabs/orpheus-v1-english", "canopylabs/orpheus-arabic-saudi"]
  if (provider === "openai") return ["gpt-4o-mini-tts", "tts-1"]
  if (provider === "dashscope") return ["qwen-tts"]
  return []
}

/** The model, voice, and key a provider should start from when you switch to it. */
function providerPatch(
  stage: "stt" | "llm" | "tts",
  provider: string,
): Partial<VoiceConfig["stt"] & VoiceConfig["llm"] & VoiceConfig["tts"]> {
  const env = PROVIDER_DEFAULTS[provider]
  const patch: Record<string, string> = {
    provider,
    baseUrl: "",
    model: stage === "stt" ? (STT_PROVIDER_DEFAULTS[provider] ?? "") : (PROVIDER_DEFAULTS[provider]?.model ?? ""),
  }
  if (stage === "tts") {
    const tts = TTS_PROVIDER_DEFAULTS[provider]
    patch.model = tts?.model ?? ""
    patch.voice = tts?.voice ?? ""
  }
  if (env?.apiKeyEnv) patch.apiKeyEnv = env.apiKeyEnv
  return patch as Partial<VoiceConfig["stt"] & VoiceConfig["llm"] & VoiceConfig["tts"]>
}

function voiceOptions(model: string, provider: string) {
  if (provider === "groq" || model.includes("orpheus")) {
    if (model.includes("arabic")) {
      return [
        { title: "abdullah", value: "abdullah", description: "Arabic (Saudi)" },
        { title: "fahad", value: "fahad", description: "Arabic (Saudi)" },
        { title: "sultan", value: "sultan", description: "Arabic (Saudi)" },
        { title: "lulwa", value: "lulwa", description: "Arabic (Saudi)" },
        { title: "noura", value: "noura", description: "Arabic (Saudi)" },
        { title: "aisha", value: "aisha", description: "Arabic (Saudi)" },
      ]
    }
    return [
      { title: "autumn", value: "autumn", description: "female, expressive" },
      { title: "diana", value: "diana", description: "female" },
      { title: "hannah", value: "hannah", description: "female" },
      { title: "austin", value: "austin", description: "male" },
      { title: "daniel", value: "daniel", description: "male" },
      { title: "troy", value: "troy", description: "male, default" },
    ]
  }
  if (provider === "dashscope") {
    return [
      { title: "Cherry", value: "Cherry", description: "Qwen TTS default" },
      { title: "Serena", value: "Serena" },
      { title: "Ethan", value: "Ethan" },
      { title: "Chelsie", value: "Chelsie" },
    ]
  }
  return [
    { title: "alloy", value: "alloy" },
    { title: "echo", value: "echo" },
    { title: "fable", value: "fable" },
    { title: "onyx", value: "onyx" },
    { title: "nova", value: "nova" },
    { title: "shimmer", value: "shimmer" },
  ]
}

async function configureRealtime(context: Plugin.Context, controller: Controller) {
  const config = controller.config
  const provider = await context.ui.dialog.select<string>({
    title: "Realtime provider",
    current: config.realtime.provider,
    options: [
      { title: "none", value: "none", description: "Use the STT → LLM → TTS pipeline (default)" },
      { title: "dashscope", value: "dashscope", description: "Qwen Audio Realtime" },
      { title: "openai", value: "openai", description: "OpenAI Realtime / GPT Live" },
      { title: "google", value: "google", description: "Gemini Live" },
      { title: "custom", value: "custom", description: "Any OpenAI-compatible realtime endpoint" },
    ],
  })
  if (provider === undefined) return
  if (provider === "none") {
    controller.updateConfig({ ...config, realtime: { ...config.realtime, provider: "none" } })
    return
  }
  const model = await context.ui.dialog.prompt({
    title: "Realtime model",
    value: config.realtime.model,
    description:
      provider === "dashscope"
        ? "qwen-audio-3.1-realtime-plus, qwen-audio-3.1-live, qwen3.5-omni-plus-realtime…"
        : provider === "google"
          ? "gemini-3.8-live"
          : "gpt-realtime-2.1",
  })
  if (model === undefined) return
  const url = await context.ui.dialog.prompt({
    title: "Realtime WebSocket URL",
    value: config.realtime.url,
    description: "Empty uses the provider default.",
  })
  if (url === undefined) return
  controller.updateConfig({
    ...config,
    realtime: { ...config.realtime, provider: provider as VoiceConfig["realtime"]["provider"], model: model.trim(), url: url.trim() },
  })
}

/** Live orb editor with a preview that follows every change. */
/**
 * Orb settings: change one thing at a time, with a live preview dialog so the
 * result is visible before you commit to it. Every prompt shows the current
 * shape in its description, so the numbers are never abstract.
 */
async function openOrbEditor(context: Plugin.Context, controller: Controller) {
  for (;;) {
    const config = controller.config
    const choice = await context.ui.dialog.select<string>({
      title: `Voice meter · ${config.orb.fps}fps${config.orb.audioReactive ? " · reactive" : ""}`,
      options: [
        { title: "Frame rate", value: "fps", description: `${config.orb.fps}fps` },
        { title: `Audio-reactive · ${config.orb.audioReactive ? "on" : "off"}`, value: "reactive", description: "Bars follow the microphone" },
        { title: `Visibility · ${config.ui.showOrb ? "shown" : "hidden"}`, value: "visible", description: "Show the meter in the capsule" },
        { title: "Preview", value: "preview", description: "See the capsule animate" },
        { title: "Back", value: "back" },
      ],
    })
    if (choice === undefined || choice === "back") return

    if (choice === "preview") {
      showPreview(context, controller)
      continue
    }
    if (choice === "reactive") {
      controller.updateConfig({ ...config, orb: { ...config.orb, audioReactive: !config.orb.audioReactive } })
      continue
    }
    if (choice === "visible") {
      controller.updateConfig({ ...config, ui: { ...config.ui, showOrb: !config.ui.showOrb } })
      continue
    }
    // The meter's frame rate.
    const value = await context.ui.dialog.prompt({
      title: "Meter frame rate",
      description: "Animation frames per second, 1 to 60. 24 is smooth and cheap.",
      value: String(config.orb.fps),
    })
    if (value === undefined) continue
    const number = Number(value.trim())
    if (!Number.isFinite(number) || number < 1 || number > 60) {
      context.ui.toast.show({ title: "Voice meter", message: "Enter a number from 1 to 60.", variant: "warning" })
      continue
    }
    controller.updateConfig({ ...config, orb: { ...config.orb, fps: Math.round(number) } })
  }
}

/** A read-only live preview dialog, used by `/voice-preview`. */
export function showPreview(context: Plugin.Context, controller: Controller) {
  context.ui.dialog.show(
    () => (
      <box flexDirection="column" alignItems="center" padding={1} gap={1}>
        <text fg={context.theme.text.base} attributes={TextAttributes.BOLD}>
          voice · {stateLabel(controller.state())}
        </text>
        <text fg={context.theme.text.muted}>the call capsule, as it appears above the prompt</text>
        <VoiceStage context={context} controller={controller} />
        <text fg={context.theme.text.muted}>
          meter from the orb settings · {controller.config.orb.fps}fps
        </text>
        <text fg={context.theme.text.muted}>esc closes</text>
      </box>
    ),
    () => undefined,
  )
  context.ui.dialog.set({ size: "large", centered: true })
}

/**
 * `/voice-setup`: a guided first run. Detects what is missing and tells the
 * user the exact next step, then offers the preset picker.
 */
export async function openSetup(context: Plugin.Context, controller: Controller) {
  const missing = missingSettings(controller.config)
  const recorderHint =
    process.platform === "darwin"
      ? "recorder: sox or ffmpeg (brew install sox)"
      : process.platform === "win32"
        ? "recorder: ffmpeg"
        : "recorder: arecord (alsa-utils) or ffmpeg"
  const hasGroq = Boolean(process.env.GROQ_API_KEY)
  const lines = [
    "Welcome to opencode-voice.",
    "",
    "This plugin adds a voice call to the OpenCode TUI. By default it uses Groq:",
    "  · speech to text   whisper-large-v3-turbo",
    "  · voice planner    openai/gpt-oss-120b",
    "  · speech out       canopylabs/orpheus-v1-english",
    "",
    missing.length > 0 ? `Missing: ${missing.join(", ")}` : "Credentials look complete.",
    hasGroq ? "GROQ_API_KEY is set." : "GROQ_API_KEY is not set. Export it before calling:",
    hasGroq ? "" : "  export GROQ_API_KEY=…   # https://console.groq.com/keys",
    "",
    recorderHint,
    "player: aplay (alsa-utils), paplay, or ffplay (ffmpeg)",
    "",
    "Then press ctrl+v or run /voice to open the call stage.",
    "Talk out loud; the stage sits above the prompt and the prompt still works.",
    "",
    "Tip: the config file at ~/.config/opencode/voice.json is optional;",
    "/voice-settings writes every change for you.",
  ].filter((line) => line !== "" || true)

  const open = await context.ui.dialog.confirm({
    title: "Voice setup",
    message: lines.join("\n"),
    label: { confirm: "Choose a preset", cancel: "Done" },
  })
  if (open) await applyPreset(context, controller)
}

export function SettingsHint(props: { text: string }) {
  return (
    <Show when={props.text}>
      <text fg="#888">{props.text}</text>
    </Show>
  )
}

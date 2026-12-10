import { Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { PRESETS } from "./presets.ts"
import { describeConfig, missingSettings, ORB_STYLES, INPUT_MODES, UI_POSITIONS, type VoiceConfig } from "./config.ts"
import type { Controller } from "./controller.ts"
import { stateLabel } from "./orb.ts"
import { OrbView } from "./orb-view.tsx"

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
          title: `Orb · ${config.orb.style} ${config.orb.size}×${config.orb.size} @ ${config.orb.fps}fps`,
          value: "orb",
          description: "Preview and tune the ASCII orb",
          category: "Interface",
        },
        {
          title: `Input · ${config.input.mode}`,
          value: "input",
          description: "vad listens continuously; push-to-talk sends on release",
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
          title: `Transcript · ${config.ui.showTranscript ? `${config.ui.transcriptLines} lines` : "hidden"}`,
          value: "transcript",
          description: "Show recent turns under the orb",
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
          title: "Transcript lines",
          description: "0 hides the transcript. Try 3.",
          value: String(config.ui.transcriptLines),
        })
        if (value === undefined) break
        const lines = Number(value)
        if (!Number.isFinite(lines)) break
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
    if (provider === undefined) return
    controller.updateConfig({
      ...config,
      [stage]: { ...section, provider },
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
  controller.updateConfig({ ...config, [stage]: { ...section, [choice]: value.trim() } } as VoiceConfig)
}

function providerOptions(stage: "stt" | "llm" | "tts") {
  if (stage === "tts") return ["groq", "openai", "dashscope", "openai-compatible", "command"]
  if (stage === "stt") return ["groq", "openai", "dashscope", "openai-compatible", "local"]
  return ["groq", "openai", "dashscope", "openai-compatible"]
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
export async function openOrbEditor(context: Plugin.Context, controller: Controller) {
  const config = controller.config
  const style = await context.ui.dialog.select<string>({
    title: "Orb style",
    current: config.orb.style,
    options: ORB_STYLES.map((value) => ({ title: value, value })),
  })
  if (style === undefined) return
  const size = await context.ui.dialog.prompt({
    title: "Orb grid size",
    description: "Square grid. 32 is the default.",
    value: String(config.orb.size),
  })
  if (size === undefined) return
  const fps = await context.ui.dialog.prompt({
    title: "Orb frame rate",
    description: "Animation frames per second. 24 is smooth and cheap.",
    value: String(config.orb.fps),
  })
  if (fps === undefined) return
  const charset = await context.ui.dialog.prompt({
    title: "Orb brightness ramp",
    description: "Characters from dimmest to brightest. Dots only unless you change it.",
    value: config.orb.charset,
  })
  if (charset === undefined) return
  controller.updateConfig({
    ...config,
    orb: {
      ...config.orb,
      style: style as VoiceConfig["orb"]["style"],
      size: Number(size),
      fps: Number(fps),
      charset,
    },
  })
  context.ui.toast.show({
    title: "Voice orb",
    message: `${controller.config.orb.style} · ${controller.config.orb.size}×${controller.config.orb.size} @ ${controller.config.orb.fps}fps`,
    variant: "success",
  })
}

/** A read-only live preview dialog, used by `/voice-preview`. */
export function showPreview(context: Plugin.Context, controller: Controller) {
  context.ui.dialog.show(
    () => (
      <box flexDirection="column" alignItems="center" padding={1} gap={1}>
        <text fg={context.theme.text.base} attributes={TextAttributes.BOLD}>
          voice · {stateLabel(controller.state())}
        </text>
        <OrbView context={context} controller={controller} size={controller.config.orb.size} />
        <text fg={context.theme.text.muted}>
          {controller.config.orb.style} · {controller.config.orb.size}×{controller.config.orb.size} ·{" "}
          {controller.config.orb.fps}fps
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
    "Welcome to opencode-qwen-voice.",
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
    "",
    "Tip: the config file at ~/.config/opencode/qwen-voice.json is optional;",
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

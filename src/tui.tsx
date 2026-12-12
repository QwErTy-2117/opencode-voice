// opencode-voice: the `./tui` entry.
//
// Adds a voice call to the OpenCode TUI:
//   · a 32×32 ASCII orb stage above the composer (or as a fullscreen panel)
//   · mute and close controls
//   · one call per session: switching tabs ends the call in the old session
//   · /voice, /voice-settings, /voice-setup, /voice-doctor, /voice-preview
//   · ctrl+v to start the call, alt+m to mute
//
// The terminal plugin is the only entry: there is no server part. Delegation
// happens over the normal client the TUI already has, so a remote server works
// exactly like a local one.

import { createEffect, onCleanup, Show } from "solid-js"
import { stateLabel } from "./orb.ts"
import { Plugin } from "@opencode/plugin/tui"
import { createVoiceController } from "./controller.ts"
import { VoiceStage } from "./stage.tsx"
import { openSettings, openSetup, showPreview } from "./settings.tsx"
import { describeConfig, missingSettings, readConfigFile, configPaths, type VoiceConfig } from "./config.ts"
import { realtimeHints } from "./realtime.ts"
import { detectPlayer, detectRecorder } from "./io.ts"
import { detectSilero } from "./vad.ts"
import { PRESETS } from "./presets.ts"

const PANEL_NAME = "opencode-voice.stage"

export default Plugin.define({
  id: "opencode-voice",
  async setup(context) {
    const options = context.options as Record<string, unknown>
    if (options.enabled === false) return

    const directory = context.location?.directory ?? context.data.location.default().directory
    const paths = configPaths(process.env, directory)
    const file = readConfigFile(paths.project) ?? readConfigFile(paths.global, (message) => console.warn(message))

    // IMPORTANT: the durable store persists the *whole* VoiceConfig. Once written,
    // it shadows the config file for every field (in-TUI settings win), including
    // `recordCommand`. When a version bump adds fields, a stale snapshot turns them
    // into their empty defaults. Keep only what the user actually changed.
    const [settings, updateSettings] = context.storage.store<{ voice: Partial<VoiceConfig> | null }>("settings", {
      initial: { voice: null },
    })

    const log = (message: string, level: "debug" | "info" | "warn" | "error" = "info") => {
      const line = `[opencode-voice] ${message}`
      if (level === "error") console.error(line)
      else if (level === "warn") console.warn(line)
      else console.log(line)
    }

    const controller = createVoiceController({
      client: context.client,
      directory,
      options,
      configFile: file,
      log,
      currentSessionID: () => {
        const route = context.ui.router.current()
        return route.type === "session" ? route.sessionID : undefined
      },
      storage: {
        get: () => settings.voice ?? undefined,
        set: (value: Partial<VoiceConfig>) => updateSettings((draft) => void (draft.voice = value)),
        clear: () =>
          updateSettings((draft) => {
            draft.voice = null
          }),
      },
      onEvent: (type, handler) => context.data.on(type, handler as never),
    })

    // One call per session: when the user switches sessions, the call opened in
    // the previous one ends instead of following them into this one.
    createEffect(() => {
      const route = context.ui.router.current()
      controller.followSession(route.type === "session" ? route.sessionID : undefined)
    })

    const requireSession = () => {
      const route = context.ui.router.current()
      if (route.type === "session") return true
      context.ui.toast.show({
        title: "Voice",
        message: "Open a session first: the call talks to that session's agent.",
        variant: "warning",
      })
      return false
    }

    // The stage shows itself while a call is open, so opening a call is all it takes.
    const openStage = () => {
      if (!requireSession()) return
      if (controller.config.ui.position === "panel") {
        context.ui.panel.open(PANEL_NAME, { presentation: "fullscreen" })
      }
    }

    const toggleCall = async () => {
      if (controller.callActive()) {
        await controller.hangup()
        context.ui.toast.show({ title: "Voice", message: "Call ended.", variant: "info" })
        return
      }
      if (!requireSession()) return
      const missing = missingSettings(controller.config)
      if (missing.length > 0) {
        const setup = await context.ui.dialog.confirm({
          title: "Voice is not configured",
          message: `Missing: ${missing.join(", ")}\n\nRun setup now?`,
          label: { confirm: "Open setup", cancel: "Cancel" },
        })
        if (!setup) return
        await openSetup(context, controller)
        return
      }
      await controller.startCall()
      openStage()
    }

    // ---------------------------------------------------------------- slots

    onCleanup(
      context.ui.slot({
        append: "prompt.footer.status",
        render: () => (
          <Show when={controller.callActive()}>
            <text fg={context.theme.text.feedback.info.base}>
              {" "}
              voice {stateLabel(controller.state())}
            </text>
          </Show>
        ),
      }),
    )

    onCleanup(
      context.ui.slot({
        append: "session.composer.top",
        render: (input) => {
          // The composer slot publishes the session it belongs to, reactively.
          // Follow it, so a call opened in another session ends instead of
          // appearing in this one when the user switches tabs.
          createEffect(() => controller.followSession(input.sessionID))
          return (
            <Show when={controller.callActive() && controller.session() === input.sessionID}>
              <Show when={controller.config.ui.position === "composer"}>
                <box flexDirection="column" flexShrink={0} paddingTop={1}>
                  <VoiceStage context={context} controller={controller} />
                </box>
              </Show>
            </Show>
          )
        },
      }),
    )

    onCleanup(
      context.ui.slot({
        append: "session.panel",
        render: (panel) => (
          <Show when={panel.name === PANEL_NAME}>
            <box flexDirection="column" flexGrow={1} paddingTop={1}>
              <VoiceStage context={context} controller={controller} panel />
            </box>
          </Show>
        ),
      }),
    )

    // -------------------------------------------------------------- commands

    context.keymap.layer(() => ({
      mode: "global",
      priority: 20,
      commands: [
        {
          id: "opencode-voice.toggle",
          title: "Voice: start or end call",
          description: "Talk to the agent out loud",
          group: "Voice",
          bind: "ctrl+v",
          palette: true,
          slash: { name: "voice" },
          enabled: () => controller.config.enabled,
          run: () => void toggleCall(),
        },        {
          id: "opencode-voice.mute",
          title: "Voice: mute or unmute microphone",
          group: "Voice",
          bind: "alt+m",
          palette: true,
          slash: { name: "voice-mute", aliases: ["m"] },
          enabled: () => controller.callActive(),
          run: () => {
            const muted = controller.toggleMute()
            context.ui.toast.show({
              title: "Voice",
              message: muted ? "Microphone muted." : "Microphone live.",
              variant: "info",
            })
          },
        },
        {
          id: "opencode-voice.push",
          title: "Voice: push to talk (toggle capture)",
          description: "In push-to-talk mode, start or send the utterance",
          group: "Voice",
          bind: "alt+space",
          palette: true,
          slash: { name: "voice-talk" },
          enabled: () => controller.callActive() && controller.config.input.mode === "push-to-talk",
          run: () => void controller.togglePushToTalk(),
        },
        {
          id: "opencode-voice.settings",
          title: "Voice: settings",
          group: "Voice",
          palette: true,
          slash: { name: "voice-settings", aliases: ["voice-config"] },
          run: () => void openSettings(context, controller),
        },
        {
          id: "opencode-voice.setup",
          title: "Voice: guided setup",
          group: "Voice",
          palette: true,
          slash: { name: "voice-setup" },
          run: () => void openSetup(context, controller),
        },
        {
          id: "opencode-voice.preview",
          title: "Voice: preview orb",
          group: "Voice",
          palette: true,
          slash: { name: "voice-preview" },
          run: () => showPreview(context, controller),
        },
        {
          id: "opencode-voice.stage",
          title: "Voice: open stage",
          group: "Voice",
          palette: true,
          slash: { name: "voice-stage" },
          run: () => openStage(),
        },
        {
          id: "opencode-voice.doctor",
          title: "Voice: doctor",
          description: "Show configuration, keys, and audio devices",
          group: "Voice",
          palette: true,
          slash: { name: "voice-doctor" },
          run: () => void runDoctor(context, controller),
        },
        {
          id: "opencode-voice.presets",
          title: "Voice: list presets",
          group: "Voice",
          palette: true,
          slash: { name: "voice-presets", arguments: true },
          run: (input) => void showPresets(context, controller, input),
        },
        {
          id: "opencode-voice.model",
          title: "Voice: set the voice model",
          description: "Same model picker as the main prompt applies to the session",
          group: "Voice",
          palette: true,
          slash: { name: "voice-model", arguments: true },
          run: (input) => void setVoiceModel(context, controller, input),
        },
        {
          id: "opencode-voice.stop",
          title: "Voice: stop speaking",
          group: "Voice",
          bind: "none",
          palette: true,
          slash: { name: "voice-stop" },
          enabled: () => controller.callActive(),
          run: () => controller.stop(),
        },
      ],
    }))

    // Ark: when the call is open and the user types into the real composer,
    // stop talking so the two inputs never fight.
    const stopComposer = context.data.on("tui.prompt.append", () => {
      if (controller.callActive() && controller.config.behavior.stopOnType) controller.stop()
    })
    onCleanup(stopComposer)

    // Chatting in the normal prompt changes what the session is about, so a call
    // that is open re-reads it, and the next call starts from the fresh history.
    const refreshAfterPrompt = context.data.on("session.text.ended", (event) => {
      if (controller.callActive() && controller.session() === event.data.sessionID) {
        void controller.refreshBriefing()
      }
    })
    onCleanup(refreshAfterPrompt)

    context.ui.toast.show({
      title: "Voice ready",
      message: "ctrl+v starts a call · /voice-settings to configure",
      variant: "info",
      duration: 6000,
    })

    return () => controller.dispose()
  },
})

async function runDoctor(context: Plugin.Context, controller: ReturnType<typeof createVoiceController>) {
  const recorder = detectRecorder()
  const player = detectPlayer()
  const config = controller.config
  const silero = config.input.vad.backend === "silero" ? detectSilero() : undefined
  const lines = [
    describeConfig(config),
    "",
    `sources        ${controller.sources().join(" → ")}`,
    `missing        ${missingSettings(config).join(", ") || "none"}`,
    "",
    `recorder       ${recorder ?? "not found"}  (input.recordCommand ${config.input.recordCommand ? "set" : "unset"})`,
    `player         ${player ?? "not found"}  (output.playCommand ${config.output.playCommand ? "set" : "unset"})`,
    `vad            ${config.input.vad.backend}${
      config.input.vad.backend === "silero"
        ? silero?.ok
          ? " · ready"
          : ` · falling back to RMS (${silero?.reason ?? "unavailable"})`
        : ` · threshold ${config.input.vad.threshold}`
    }`,
    `platform       ${process.platform}`,
    "",
    realtimeHints(config),
    "",
    "Presets: " + PRESETS.map((preset) => preset.id).join(", "),
    "",
    "Docs: https://github.com/QwErTy-2117/opencode-voice",
  ]
  if (controller.warnings().length > 0) lines.push("", "Warnings:", ...controller.warnings())
  await context.ui.dialog.alert({ title: "Voice doctor", message: lines.join("\n") })
}

async function showPresets(
  context: Plugin.Context,
  controller: ReturnType<typeof createVoiceController>,
  input: string | undefined,
) {
  const wanted = (input ?? "").trim()
  if (wanted) {
    const preset = PRESETS.find((item) => item.id === wanted)
    if (!preset) {
      context.ui.toast.show({
        title: "Voice presets",
        message: `Unknown preset "${wanted}". Try: ${PRESETS.map((item) => item.id).join(", ")}`,
        variant: "warning",
      })
      return
    }
    const config: VoiceConfig = {
      ...controller.config,
      ...(preset.patch.mode ? { mode: preset.patch.mode } : {}),
      stt: { ...controller.config.stt, ...preset.patch.stt },
      llm: { ...controller.config.llm, ...preset.patch.llm },
      tts: { ...controller.config.tts, ...preset.patch.tts },
      realtime: { ...controller.config.realtime, ...preset.patch.realtime },
    }
    controller.updateConfig(config)
    context.ui.toast.show({ title: "Voice preset", message: `Applied ${preset.label}.`, variant: "success" })
    return
  }
  await context.ui.dialog.alert({
    title: "Voice presets",
    message: PRESETS.map((preset) => `${preset.id.padEnd(18)} ${preset.description}`).join("\n"),
  })
}

/**
 * `/voice-model`: sets the *voice* model. With no argument it mirrors the
 * main prompt's model picker; with an argument it accepts `provider/model`.
 */
async function setVoiceModel(
  context: Plugin.Context,
  controller: ReturnType<typeof createVoiceController>,
  input: string | undefined,
) {
  const value = (input ?? "").trim()
  if (value) {
    const [provider, ...rest] = value.split("/")
    if (!provider || rest.length === 0) {
      context.ui.toast.show({
        title: "Voice model",
        message: "Use provider/model, e.g. groq/openai/gpt-oss-120b",
        variant: "warning",
      })
      return
    }
    controller.updateConfig({
      ...controller.config,
      llm: { ...controller.config.llm, provider: provider as VoiceConfig["llm"]["provider"], model: rest.join("/") },
    })
    context.ui.toast.show({ title: "Voice model", message: `${provider}/${rest.join("/")}`, variant: "success" })
    return
  }
  const selected = context.ui.model.current()
  if (!selected) {
    context.ui.toast.show({ title: "Voice model", message: "No model selected.", variant: "warning" })
    return
  }
  controller.updateConfig({
    ...controller.config,
    llm: { ...controller.config.llm, provider: "openai-compatible", model: `${selected.providerID}/${selected.modelID}` },
  })
  context.ui.toast.show({
    title: "Voice model",
    message: `Using ${selected.providerID}/${selected.modelID}`,
    variant: "success",
  })
}

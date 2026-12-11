import { createEffect, createMemo, createSignal, For, onMount, Show } from "solid-js"
import { defaultTextareaKeyBindings, TextAttributes, type TextareaRenderable } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { OrbView } from "./orb-view.tsx"
import { stateLabel } from "./orb.ts"
import type { Controller } from "./controller.ts"

/**
 * The full voice stage: orb, call header, transcript, typed input, and the
 * mute / close-call controls. Rendered either above the prompt or as a
 * fullscreen session panel (`/voice`).
 */
export function VoiceStage(props: {
  context: Plugin.Context
  controller: Controller
  panel?: boolean
  onClose?: () => void
  onFocusPrompt?: () => void
}) {
  const theme = props.context.theme
  const controller = props.controller
  const [draft, setDraft] = createSignal("")
  let input: TextareaRenderable | undefined
  const stageInputFocused = () => Boolean(input && !input.isDestroyed && input.focused)

  const config = () => controller.config
  const state = () => controller.state()
  const muted = () => controller.muted()
  const call = () => controller.callActive()

  const submit = async () => {
    const text = (input && !input.isDestroyed ? input.plainText : draft()).trim()
    if (!text) return
    if (input && !input.isDestroyed) input.clear()
    setDraft("")
    await controller.sendTyped(text)
  }

  const size = createMemo(() => (props.panel ? config().orb.size : Math.min(config().orb.size, 28)))
  const transcript = createMemo(() => {
    const turns = controller.turns()
    return turns.slice(-Math.max(0, config().ui.transcriptLines))
  })

  // The stage replaces the typing bar, so it owns the keyboard until the user
  // hands focus back with the "composer" button or escape.
  onMount(() => {
    queueMicrotask(() => {
      if (input && !input.isDestroyed) input.focus()
    })
  })
  createEffect(() => {
    if (!props.panel && input && !input.isDestroyed) input.focus()
  })

  // OpenCode's own prompt.submit binding claims Return globally, before the
  // textarea sees it. A layer targeted at this input wins while it has focus,
  // and explicitly steps aside otherwise so normal keys keep working.
  props.context.keymap.layer(() => ({
    mode: "global",
    priority: 40,
    target: () => input,
    commands: [
      {
        id: "opencode-voice.send",
        title: "Voice: send typed message to the agent",
        group: "Voice",
        bind: "return",
        enabled: () => stageInputFocused(),
        run: () => {
          void submit()
        },
      },
      {
        id: "opencode-voice.escape",
        title: "Voice: leave the typed line",
        group: "Voice",
        bind: "escape",
        enabled: () => stageInputFocused(),
        run: () => {
          if (props.panel) {
            props.onClose?.()
            return
          }
          props.onFocusPrompt?.()
          input?.blur()
        },
      },
    ],
  }))

  const states = createMemo(() => {
    const items: Array<{ label: string; key: string }> = [
      { label: call() ? "close call" : "start call", key: "ctrl+v" },
      { label: muted() ? "unmute" : "mute", key: "alt+m" },
      { label: "settings", key: "/voice-settings" },
    ]
    if (config().input.mode === "push-to-talk") items.unshift({ label: "push to talk", key: "space" })
    return items
  })

  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={2} paddingRight={2}>
      {/* Header: title, state, controls */}
      <box flexDirection="row" gap={2} alignItems="center" flexShrink={0} minWidth={0}>
        <text fg={theme.text.base} attributes={TextAttributes.BOLD} flexShrink={0}>
          voice
        </text>
        <text fg={call() ? theme.text.feedback.success.base : theme.text.muted} flexShrink={0}>
          ●
        </text>
        <text fg={theme.text.muted} flexShrink={0}>
          {stateLabel(state())}
        </text>
        <Show when={controller.status()}>
          <text fg={theme.text.muted} wrapMode="none" truncate flexShrink={1} minWidth={0}>
            {controller.status()}
          </text>
        </Show>
        <box flexGrow={1} minWidth={1} />
        <text
          fg={muted() ? theme.text.feedback.warning.base : theme.text.action.secondary.base}
          onMouseUp={() => controller.toggleMute()}
          flexShrink={0}
        >
          {muted() ? "unmute" : "mute"}
        </text>
        <text fg={theme.text.action.secondary.base} onMouseUp={() => props.onFocusPrompt?.()} flexShrink={0}>
          composer
        </text>
        <text
          fg={theme.text.feedback.error.base}
          attributes={TextAttributes.BOLD}
          onMouseUp={() => (call() ? void controller.hangup() : props.onClose?.())}
          flexShrink={0}
        >
          {call() ? "■ close call" : "✕ close"}
        </text>
      </box>

      <box flexDirection="row" gap={2} flexShrink={0} paddingTop={1}>
        <Show when={config().ui.showOrb}>
          <OrbView context={props.context} controller={controller} size={size()} panel={props.panel} />
        </Show>
        <box flexDirection="column" flexGrow={1} minWidth={0} justifyContent="center">
          <Show
            when={transcript().length > 0}
            fallback={<text fg={theme.text.muted}>{hint(config().input.mode, call())}</text>}
          >
            <For each={transcript()}>
              {(turn) => (
                <box flexDirection="row" gap={1} flexShrink={0} minWidth={0}>
                  <text
                    fg={turn.role === "user" ? theme.text.feedback.info.base : theme.text.feedback.success.base}
                    flexShrink={0}
                  >
                    {turn.role === "user" ? "you" : "agent"}
                  </text>
                  <text fg={theme.text.base} wrapMode="none" truncate flexGrow={1} minWidth={0}>
                    {truncate(turn.text, 240)}
                  </text>
                </box>
              )}
            </For>
          </Show>
        </box>
      </box>

      {/* Typed input: still talk to the real agent, just with the keyboard. */}
      <Show when={config().ui.showTypedInput}>
        <box flexDirection="row" gap={1} alignItems="center" flexShrink={0} paddingTop={1}>
          <text fg={theme.hue.accent[500]}>›</text>
          <textarea
            height={1}
            flexGrow={1}
            wrapMode="none"
            placeholder={call() ? "type to the agent…" : "type to the agent (Enter sends)…"}
            placeholderColor={theme.text.muted}
            textColor={theme.text.base}
            focusedTextColor={theme.text.base}
            cursorColor={theme.text.base}
            initialValue=""
            keyBindings={[
              ...defaultTextareaKeyBindings.filter((binding) => binding.action !== "newline"),
              { name: "return", action: "submit" },
              { name: "kpenter", action: "submit" },
            ]}
            ref={(value: TextareaRenderable) => {
              input = value
            }}
            onContentChange={() => setDraft(input?.plainText ?? "")}
            onSubmit={() => void submit()}
          />
        </box>
      </Show>

      <Show when={config().ui.showHints}>
        <box flexDirection="row" gap={2} flexShrink={0} paddingTop={1} minWidth={0}>
          <For each={states()}>
            {(item) => (
              <text fg={theme.text.muted} flexShrink={0}>
                {item.key} {item.label}
              </text>
            )}
          </For>
          <box flexGrow={1} minWidth={1} />
          <text fg={theme.text.muted} wrapMode="none" truncate flexShrink={0}>
            {config().stt.provider}/{config().llm.provider}/{config().tts.provider}
          </text>
        </box>
      </Show>
    </box>
  )
}

function hint(mode: string, call: boolean) {
  if (!call) return "Press ctrl+v or enter /voice to start a call."
  if (mode === "push-to-talk") return "Hold space to talk, release to send. Type below to reach the agent."
  return "Speak whenever you like. Silence ends your turn; the agent answers out loud."
}

function truncate(text: string, limit: number) {
  const clean = text.replace(/\s+/g, " ").trim()
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean
}

import { createMemo, For, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { OrbView } from "./orb-view.tsx"
import { stateLabel } from "./orb.ts"
import type { Controller } from "./controller.ts"

/**
 * The voice stage: the orb, the latest turns, and the mute / close controls.
 * Rendered either above the prompt or as a fullscreen session panel (`/voice`).
 *
 * Deliberately compact: no header row and no footer, so the stage stays
 * smaller than the prompt it sits above. Typing reaches the agent through the
 * real composer, which is still there.
 */
export function VoiceStage(props: {
  context: Plugin.Context
  controller: Controller
  panel?: boolean
}) {
  const theme = props.context.theme
  const controller = props.controller

  const config = () => controller.config
  const state = () => controller.state()
  const muted = () => controller.muted()
  const call = () => controller.callActive()

  const size = createMemo(() => (props.panel ? config().orb.size : Math.min(config().orb.size, 18)))
  const transcript = createMemo(() => {
    const turns = controller.turns()
    if (!config().ui.showTranscript) return []
    return turns.slice(-Math.max(0, config().ui.transcriptLines))
  })

  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={2} paddingRight={2}>
      <box flexDirection="row" gap={2} flexShrink={0} alignItems="center">
        <Show when={config().ui.showOrb}>
          <OrbView context={props.context} controller={controller} size={size()} panel={props.panel} />
        </Show>
        <box flexDirection="column" flexGrow={1} minWidth={0} justifyContent="center">
          <box flexDirection="row" gap={1} alignItems="center" flexShrink={0} minWidth={0}>
            <text
              fg={call() ? theme.text.feedback.success.base : theme.text.muted}
              attributes={TextAttributes.BOLD}
              flexShrink={0}
            >
              {call() ? "●" : "○"}
            </text>
            <text fg={theme.text.base} flexShrink={0}>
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
            <text
              fg={theme.text.feedback.error.base}
              onMouseUp={() => void controller.hangup()}
              flexShrink={0}
            >
              {call() ? "■ close" : "✕"}
            </text>
          </box>
          <Show
            when={transcript().length > 0}
            fallback={<text fg={theme.text.muted} wrapMode="none" truncate>{hint(config().input.mode, call())}</text>}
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
                    {truncate(turn.text, 160)}
                  </text>
                </box>
              )}
            </For>
          </Show>
        </box>
      </box>
    </box>
  )
}

function hint(mode: string, call: boolean) {
  if (!call) return "ctrl+v starts a call · /voice"
  if (mode === "push-to-talk") return "alt+space to talk"
  return "speak whenever you like · silence ends your turn"
}

function truncate(text: string, limit: number) {
  const clean = text.replace(/\s+/g, " ").trim()
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean
}

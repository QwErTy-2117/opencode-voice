import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { renderOrbLines, fitOrb, stateLabel, colorForLevel, type OrbFrameInput } from "./orb.ts"
import type { Controller } from "./controller.ts"

/**
 * The orb. A square grid of ASCII dots animated on the shared renderer clock.
 * Colour steps come from the active theme, so the orb follows the user's theme
 * instead of hard-coding hex values.
 */
export function OrbView(props: {
  context: Plugin.Context
  controller: Controller
  size: number
  compact?: boolean
  panel?: boolean
}) {
  const theme = props.context.theme
  const config = () => props.controller.config
  const [time, setTime] = createSignal(0)
  const fps = Math.max(1, Math.min(60, config().orb.fps))

  const timer = setInterval(() => setTime((value) => value + 1 / fps), 1000 / fps)
  onCleanup(() => clearInterval(timer))

  const palette = createMemo(() => {
    const configured = config().orb.palette
    if (configured.length >= 2) return configured
    return [
      `#${theme.background.raised.high.toInts().join("")}`,
      `#${theme.text.muted.toInts().join("")}`,
      `#${theme.text.base.toInts().join("")}`,
    ]
  })

  const frame = createMemo<OrbFrameInput>(() => ({
    size: props.size,
    style: config().orb.style,
    charset: config().orb.charset,
    state: props.controller.state(),
    time: time(),
    level: config().orb.audioReactive ? props.controller.level() : 0,
    audioReactive: config().orb.audioReactive,
  }))

  const lines = createMemo(() => renderOrbLines(frame()))

  const width = createMemo(() => Math.max(1, Math.min(props.context.renderer.width - 4, config().orb.size)))
  const height = createMemo(() => {
    const renderer = props.context.renderer
    if (props.panel) return Math.max(4, Math.floor((renderer.height ?? 40) * 0.55))
    return Math.max(4, Math.min(16, Math.floor((renderer.height ?? 40) * 0.3)))
  })
  const fitted = createMemo(() => fitOrb(lines(), width(), height()))

  return (
    <box flexDirection="column" alignItems="center" flexShrink={0}>
      {fitted().map((line, row) => (
        <text
          fg={colorForLevel(palette(), row / Math.max(1, fitted().length - 1)) ?? theme.text.base}
          attributes={TextAttributes.BOLD}
        >
          {line}
        </text>
      ))}
    </box>
  )
}

function brightness(character: string) {
  return character.charCodeAt(0) || 0
}

/** Make room: the orb is square on screen, so the palette maps vertical position. */
function rowColor(palette: string[], row: number, total: number) {
  return colorForLevel(palette, row / Math.max(1, total - 1))
}

/** The compact strip shown above the prompt: orb state, mute and close controls. */
export function VoiceStrip(props: {
  context: Plugin.Context
  controller: Controller
  onOpen: () => void
}) {
  const theme = props.context.theme
  const controller = props.controller
  const label = () => stateLabel(controller.state())
  const muted = () => controller.muted()
  const call = () => controller.callActive()
  return (
    <box paddingLeft={2} paddingRight={2} flexShrink={0}>
      <box flexDirection="row" gap={2} alignItems="center">
        <text
          fg={call() ? theme.text.feedback.info.base : theme.text.muted}
          attributes={call() ? TextAttributes.BOLD : undefined}
        >
          {call() ? "● voice call" : "○ voice"}
        </text>
        <text fg={theme.text.muted}>{label()}</text>
        <Show when={controller.status()}>
          <text fg={theme.text.muted} wrapMode="none" truncate>
            {controller.status()}
          </text>
        </Show>
        <box flexGrow={1} />
        <text fg={muted() ? theme.text.feedback.warning.base : theme.text.action.secondary.base} onMouseUp={() => controller.toggleMute()}>
          {muted() ? "[unmute]" : "[mute]"}
        </text>
        <text fg={theme.text.action.secondary.base} onMouseUp={props.onOpen}>
          [stage]
        </text>
        <text fg={theme.text.feedback.error.base} onMouseUp={() => void controller.hangup()}>
          {call() ? "[close call]" : "[close]"}
        </text>
      </box>
    </box>
  )
}

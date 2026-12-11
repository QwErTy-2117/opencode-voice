import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { stateLabel, type OrbState } from "./orb.ts"
import type { Controller } from "./controller.ts"

/**
 * A thin capsule above the prompt, modelled on Hex's capture capsule
 * (`design/capture_capsule.sigil`): one pill with a live meter on the left,
 * the call state, up to three caption lines, then mute and close.
 *
 * It is a voice agent, not a transcription app. The lead is what the call is
 * doing — listening, thinking, speaking — and the captions show the shape of
 * the exchange rather than a running transcript.
 */

/** Capsule metrics, in terminal cells, mirroring Hex's 40pt capsule. */
const CAPSULE = {
  paddingX: 2,
  gap: 2,
  /** A caption is one row; at most three of them. */
  maxCaptions: 3,
}

/** The meter: single-cell blocks, dimmest to brightest. */
const METER_STEPS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"]
const METER_BARS = 9

export function VoiceStage(props: {
  context: Plugin.Context
  controller: Controller
  panel?: boolean
}) {
  const theme = props.context.theme
  const controller = props.controller
  const time = useTick(props.context, controller)

  const config = () => controller.config
  const state = () => controller.state()
  const muted = () => controller.muted()
  const call = () => controller.callActive()

  const captions = createMemo(() => {
    if (!config().ui.showTranscript) return []
    // A voice agent shows at most three lines: what you said, what came back.
    return controller.turns().slice(-Math.min(CAPSULE.maxCaptions, Math.max(0, config().ui.transcriptLines)))
  })

  const accent = theme.text.feedback.info.base
  const success = theme.text.feedback.success.base
  const warning = theme.text.feedback.warning.base

  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={2} paddingRight={2}>
      <box
        flexDirection="column"
        flexShrink={0}
        backgroundColor={theme.background.raised.base}
        paddingLeft={CAPSULE.paddingX}
        paddingRight={CAPSULE.paddingX}
        paddingTop={1}
        paddingBottom={1}
      >
        {/* One row: meter, state, then the controls. */}
        <box flexDirection="row" alignItems="center" flexShrink={0} gap={CAPSULE.gap}>
          <Show when={config().ui.showOrb}>
            <Meter
              state={state()}
              muted={muted()}
              level={controller.level()}
              time={time()}
              accent={accent}
              success={success}
              quiet={theme.text.muted}
            />
          </Show>
          <StatusGlyph state={state()} muted={muted()} ink={{
            danger: theme.text.feedback.error.base,
            accent,
            success,
            warning,
            muted: theme.text.muted,
          }} />
          <text fg={muted() ? warning : theme.text.base} attributes={TextAttributes.BOLD} flexShrink={0}>
            {muted() ? "muted" : stateLabel(state())}
          </text>
          <Show when={controller.status()}>
            <text fg={theme.text.muted} wrapMode="none" truncate flexShrink={1} minWidth={0}>
              {controller.status()}
            </text>
          </Show>
          <box flexGrow={1} minWidth={1} />
          <text
            fg={muted() ? warning : theme.text.action.secondary.base}
            onMouseUp={() => controller.toggleMute()}
            flexShrink={0}
          >
            {muted() ? "unmute" : "mute"}
          </text>
          <text fg={theme.text.action.secondary.base} onMouseUp={() => void controller.hangup()} flexShrink={0}>
            ×
          </text>
        </box>

        {/* Up to three caption lines, absent while nothing has been said. */}
        <Show when={captions().length > 0}>
          <box flexDirection="column" flexShrink={0}>
            <For each={captions()}>
              {(turn) => (
                <box flexDirection="row" gap={1} flexShrink={0} minWidth={0}>
                  <text fg={turn.role === "user" ? accent : success} flexShrink={0}>
                    {turn.role === "user" ? "you" : "agent"}
                  </text>
                  <text fg={theme.text.muted} wrapMode="none" truncate flexShrink={1} minWidth={0}>
                    {truncate(turn.text, 96)}
                  </text>
                </box>
              )}
            </For>
          </box>
        </Show>
      </box>
    </box>
  )
}

type Ink = { danger: string; accent: string; success: string; warning: string; muted: string }

/** Hex's recording dot, busy ring, and done check: one glyph for the call's state. */
function StatusGlyph(props: { state: OrbState; muted: boolean; ink: Ink }) {
  const glyph = () => {
    if (props.muted) return "◆"
    switch (props.state) {
      case "listening":
        return "●"
      case "thinking":
        return "◐"
      case "speaking":
        return "◉"
      case "connecting":
        return "◌"
      case "error":
        return "✕"
      default:
        return "○"
    }
  }
  const color = () => {
    if (props.muted) return props.ink.warning
    switch (props.state) {
      case "listening":
        return props.ink.danger
      case "thinking":
        return props.ink.accent
      case "speaking":
        return props.ink.success
      case "error":
        return props.ink.danger
      default:
        return props.ink.muted
    }
  }
  return (
    <text fg={color()} attributes={TextAttributes.BOLD} flexShrink={0}>
      {glyph()}
    </text>
  )
}

/**
 * The meter: block bars that follow the microphone while listening, a
 * travelling wave while the agent speaks, a slow pulse while it thinks, and a
 * flat quiet line when muted or idle. Heights reuse the orb's state machine
 * rather than inventing a second set of states.
 */
function Meter(props: {
  state: OrbState
  muted: boolean
  level: number
  time: number
  accent: string
  success: string
  quiet: string
}) {
  const heights = createMemo(() => {
    const values: number[] = []
    for (let index = 0; index < METER_BARS; index++) {
      const phase = index / Math.max(1, METER_BARS - 1)
      if (props.muted) {
        values.push(0.12)
        continue
      }
      switch (props.state) {
        case "listening": {
          // An envelope over the mic level, so silence is a low quiet line and
          // speech rises under the middle of the row.
          const envelope = 0.45 + 0.55 * Math.sin(phase * Math.PI)
          const live = Math.min(1, props.level * 4.5) * envelope
          const shimmer = 0.06 * (0.5 + 0.5 * Math.sin(props.time * 6 + phase * 7))
          values.push(Math.min(1, live + shimmer))
          break
        }
        case "speaking":
          values.push(0.18 + 0.82 * Math.abs(Math.sin(props.time * 7 + phase * 5.2)))
          break
        case "thinking":
          values.push(0.12 + 0.5 * (0.5 + 0.5 * Math.sin(props.time * 3 - phase * 4.5)))
          break
        case "connecting":
          values.push(0.15 + 0.25 * (0.5 + 0.5 * Math.sin(props.time * 4 + phase * 9)))
          break
        default:
          values.push(0.08)
      }
    }
    return values
  })

  const color = () => {
    if (props.muted) return props.quiet
    return props.state === "speaking" ? props.success : props.accent
  }

  return (
    <box flexDirection="row" flexShrink={0}>
      <For each={heights()}>
        {(value) => {
          const steps = METER_STEPS.length
          const index = Math.min(steps - 1, Math.max(0, Math.round(value * (steps - 1))))
          return (
            <text fg={color()}>
              {METER_STEPS[index] ?? METER_STEPS[0]}
            </text>
          )
        }}
      </For>
    </box>
  )
}

/** A tick on the renderer clock, shared the way the orb's is. */
function useTick(context: Plugin.Context, controller: Controller) {
  const [time, setTime] = createSignal(0)
  const fps = Math.max(1, Math.min(60, controller.config.orb.fps))
  const renderer = context.renderer as typeof context.renderer & {
    onAnimationTick?: (fps: number, callback: () => void) => () => void
  }
  const stop =
    typeof renderer.onAnimationTick === "function"
      ? renderer.onAnimationTick(fps, () => setTime((value) => value + 1 / fps))
      : (() => {
          const timer = setInterval(() => setTime((value) => value + 1 / fps), 1000 / fps)
          return () => clearInterval(timer)
        })()
  onCleanup(stop)
  return time
}

function truncate(text: string, limit: number) {
  const clean = text.replace(/\s+/g, " ").trim()
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean
}

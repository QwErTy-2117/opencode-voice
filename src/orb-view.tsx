import { createMemo, createSignal, onCleanup } from "solid-js"
import { TextAttributes } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { renderOrbLines, fitOrb, colorForLevel, type OrbFrameInput } from "./orb.ts"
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

  // Animate on the renderer's shared clock when it offers one, so every orb
  // ticks together and the timer stops with the renderer. Fall back to a plain
  // interval on older OpenTUI versions that predate onAnimationTick.
  const renderer = props.context.renderer as typeof props.context.renderer & {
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
    // The orb is square: two grid rows merge into one line, so the visible
    // height is half the width. Never taller than it is wide.
    const maxLines = Math.max(2, Math.floor(width() / 2))
    const renderer = props.context.renderer
    if (props.panel) return Math.max(2, Math.min(maxLines, Math.floor((renderer.height ?? 40) * 0.55)))
    return Math.max(2, Math.min(maxLines, 12, Math.floor((renderer.height ?? 40) * 0.3)))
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


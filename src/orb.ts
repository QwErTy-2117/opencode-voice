// The voice orb: a grid of ASCII dots, drawn from pure math so it can be
// unit-tested and reused by any renderer.
//
// `renderOrbFrame` produces the grid the brief asks for: `size` × `size` dots.
// A terminal cell is about twice as tall as it is wide, so `renderOrbLines`
// merges each pair of rows into one visible line — all 1024 dots still
// contribute, and the result reads as a round orb at the grid's full width.

import type { OrbStyle } from "./config"

export type OrbState = "idle" | "listening" | "thinking" | "speaking" | "muted" | "error" | "connecting"

export type OrbFrameInput = {
  size: number
  style: OrbStyle | "dots"
  charset: string
  state: OrbState
  /** Seconds. Drives all motion; pass a fixed value for a deterministic frame. */
  time: number
  /** 0..1 microphone or playback level. */
  level: number
  /** 0..1 overall opacity, e.g. to fade in. */
  energy?: number
  /** Add per-cell grain while listening or speaking. */
  audioReactive?: boolean
}

function hash(x: number, y: number, t: number) {
  const n = Math.sin(x * 127.1 + y * 311.7 + t * 74.7) * 43758.5453123
  return n - Math.floor(n)
}

function smoothstep(edge0: number, edge1: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/** Brightness for one cell, 0..1, in grid space where 1 is the grid edge. */
function intensityAt(style: OrbFrameInput["style"], x: number, y: number, radius: number): number {
  const d = Math.hypot(x, y)
  switch (style) {
    case "ring": {
      const band = Math.abs(d - radius)
      return 1 - smoothstep(0, 0.12, band)
    }
    case "wave": {
      // A horizontal band that ripples, faded towards the sides.
      const crest = Math.sin(x * 4.4) * 0.14
      const band = Math.abs(y - crest)
      const fade = 1 - smoothstep(radius * 0.5, radius, Math.abs(x))
      return (1 - smoothstep(0, 0.2, band)) * fade
    }
    case "pulse": {
      const core = 1 - smoothstep(0, radius * 0.55, d)
      const halo = (1 - smoothstep(radius * 0.4, radius, d)) * 0.5
      return core + halo
    }
    case "dots":
    case "orb":
    default: {
      // A lit sphere: soft interior falloff, a bright rim, and one specular dot.
      const core = (1 - smoothstep(0, radius, d)) * 0.8
      const rim = Math.exp(-((d - radius * 0.9) ** 2) / 0.006) * 0.55
      const specular = Math.exp(-(((x + radius * 0.32) ** 2 + (y + radius * 0.36) ** 2) / 0.014)) * 0.45
      return core + rim + specular
    }
  }
}

/**
 * One frame. Returns `size` strings, each `size` characters wide.
 * Every character comes from `charset`; brightness selects the step.
 */
export function renderOrbFrame(input: OrbFrameInput): string[] {
  const size = Math.max(2, Math.floor(input.size))
  const charset = input.charset.length > 0 ? [...input.charset] : [" "]
  const step = charset.length - 1
  const time = input.time
  const level = Math.min(1, Math.max(0, input.level))
  const energy = input.energy ?? 1
  const state = input.state

  // Breathing and state envelopes.
  const breathe = Math.sin(time * 1.6) * 0.02
  const speech = 0.5 + 0.5 * Math.sin(time * 7.3) * Math.sin(time * 2.1)
  const listen = 0.5 + 0.5 * Math.sin(time * 3.1)
  const think = 0.5 + 0.5 * Math.sin(time * 2.2)

  let radius = 0.86 + breathe
  if (state === "listening") radius = 0.84 + listen * 0.04 + level * 0.1
  else if (state === "speaking") radius = 0.88 + speech * 0.05 + level * 0.08
  else if (state === "thinking") radius = 0.74 + think * 0.05
  else if (state === "muted") radius = 0.6
  else if (state === "error") radius = 0.72
  else if (state === "connecting") radius = 0.6 + Math.abs(Math.sin(time * 4)) * 0.2

  const rows: string[] = []
  for (let row = 0; row < size; row++) {
    let line = ""
    for (let column = 0; column < size; column++) {
      // Centre of each cell in -1..1.
      const nx = ((column + 0.5) / size) * 2 - 1
      const ny = ((row + 0.5) / size) * 2 - 1
      let value = intensityAt(input.style, nx, ny, radius)

      if (state === "thinking") {
        // A spark that orbits the rim while the agent works.
        const angle = time * 2.4
        const sx = Math.cos(angle) * radius * 0.86
        const sy = Math.sin(angle) * radius * 0.86
        const d = Math.hypot(nx - sx, ny - sy)
        value += Math.exp(-(d * d) / 0.005) * 0.9
      }
      if (state === "error") {
        // Two diagonal gashes read as a broken orb.
        const diag = Math.abs(ny - nx * 0.9) < 0.1 || Math.abs(ny + nx * 0.9) < 0.1
        if (diag) value *= 0.2
      }
      if (state === "muted") {
        // Muted is a standby symbol, not a broken orb: an open ring with a
        // stem where it is cut. Calm, still, and unmistakable at 32×32.
        const rr = Math.hypot(nx, ny)
        const angle = Math.atan2(ny, nx)
        const ring = 1 - smoothstep(0, 0.045, Math.abs(rr - 0.56))
        let standby = ring * 0.72
        // Open the ring where the stem enters (the top is -PI/2 in this grid).
        if (Math.abs(angle + Math.PI / 2) < 0.34) standby = 0
        // The stem drops from the gap into the ring.
        if (Math.abs(nx) < 0.055 && ny > -0.78 && ny < -0.34) standby = Math.max(standby, 0.95)
        value = standby
      }
      if (input.audioReactive && (state === "listening" || state === "speaking")) {
        // Grain that follows the level, but only inside the orb: multiplying by
        // the base value keeps empty space empty instead of scattering dots.
        const grain = hash(column, row, Math.floor(time * 12)) - 0.5
        value = value * (1 + grain * level * 0.35)
      }

      value *= energy
      if (value <= 0.04) {
        line += charset[0]
        continue
      }
      const index = Math.min(step, Math.max(0, Math.round(value * step)))
      line += charset[index]
    }
    rows.push(line)
  }
  return rows
}

/** Scale a 0..1 level to a colour stop. */
export function colorForLevel(palette: string[], level: number) {
  if (palette.length === 0) return undefined
  const index = Math.min(palette.length - 1, Math.max(0, Math.round(level * (palette.length - 1))))
  return palette[index]
}

/**
 * Turn the square grid into terminal lines. A cell is about twice as tall as it
 * is wide, so each visible line covers two rows. The brighter of the two dots
 * wins, which preserves all of the orb's shading while keeping it round.
 */
export function renderOrbLines(input: OrbFrameInput) {
  const rows = renderOrbFrame(input)
  const charset = input.charset.length > 0 ? [...input.charset] : [" "]
  const rank = new Map(charset.map((character, index) => [character, index]))
  const lines: string[] = []
  for (let row = 0; row < rows.length; row += 2) {
    const top = [...rows[row]]
    const bottom = rows[row + 1] ? [...rows[row + 1]] : []
    let line = ""
    for (let column = 0; column < top.length; column++) {
      const a = top[column] ?? charset[0]
      const b = bottom[column] ?? charset[0]
      line += (rank.get(a) ?? 0) >= (rank.get(b) ?? 0) ? a : b
    }
    lines.push(line)
  }
  return lines
}

/** Join a grid into one string, one line per row. Handy for logs and exports. */
export function renderOrbAscii(rows: string[]) {
  return rows.join("\n")
}

/**
 * Resample a grid of characters to a new width/height, used when the terminal is
 * narrower than the configured grid. Keeps the orb square-ish and never grows.
 */
export function fitOrb(rows: string[], maxWidth: number, maxHeight: number) {
  if (rows.length === 0) return rows
  const height = Math.min(rows.length, Math.max(1, maxHeight))
  const width = Math.min([...rows[0]].length, Math.max(1, maxWidth))
  if (height === rows.length && width === [...rows[0]].length) return rows
  const result: string[] = []
  for (let row = 0; row < height; row++) {
    const source = rows[Math.min(rows.length - 1, Math.floor((row / height) * rows.length))]
    const cells = [...source]
    let line = ""
    for (let column = 0; column < width; column++) {
      line += cells[Math.min(cells.length - 1, Math.floor((column / width) * cells.length))] ?? " "
    }
    result.push(line)
  }
  return result
}

/** Short label for the call state, used by the header and the composer strip. */
export function stateLabel(state: OrbState) {
  switch (state) {
    case "idle":
      return "ready"
    case "listening":
      return "listening"
    case "thinking":
      return "thinking"
    case "speaking":
      return "speaking"
    case "muted":
      return "muted"
    case "error":
      return "error"
    case "connecting":
      return "connecting"
  }
}

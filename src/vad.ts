// Voice activity detection.
//
// Two backends, same interface:
//
//   * `silero` — the Silero VAD neural network (v5 ONNX, 16 kHz), run in a small
//     Python sidecar because the TUI runs on Bun and loading ONNX in-process
//     would mean a native dependency. The sidecar is spawned once per call and
//     answers 64 ms chunks in ~0.3 ms, so it keeps up with real time easily.
//     It is what separates speech from a noisy room, a fan, or keyboard clicks.
//   * `rms` — a plain energy gate, pure TypeScript, no dependencies. The
//     fallback when Python or onnxruntime is unavailable, and the default for
//     tests.
//
// The `Vad` segmentation state machine below is shared: a backend only answers
// "is this chunk speech?", the timing, preroll, and utterance assembly stay the
// same whichever one is used.

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync } from "node:fs"
import path from "node:path"
import os from "node:os"
import { fileURLToPath } from "node:url"
import { frameBytes, rms } from "./audio.ts"

export const FRAME_MS = 20

export type VadConfig = {
  /** RMS gate in 0..1, used by the `rms` backend. Higher means the room has to be louder. */
  threshold: number
  /** Speech probability in 0..1 above which Silero counts a chunk as speech. */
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

export type VadEvent =
  | { type: "speech-start" }
  | { type: "speech-end"; pcm: Buffer; durationMs: number }
  | { type: "discarded"; reason: "too-short" | "capped"; durationMs: number }

export type VadBackend = "silero" | "rms"

/** Silero v5 reads 1024 samples (64 ms) at 16 kHz per inference. */
export const SILERO_FRAME_SAMPLES = 1024
export const SILERO_SAMPLE_RATE = 16000

export type SileroStatus =
  | { ok: true; script: string; model: string; python: string }
  | { ok: false; reason: string }

function which(command: string) {
  const paths = (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean)
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""]
  for (const directory of paths) {
    for (const extension of extensions) {
      const candidate = `${directory}/${command}${extension}`
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

/** This file's directory. Valid wording matters: the checkout path has spaces. */
function here() {
  return path.dirname(fileURLToPath(import.meta.url))
}

/** The sidecar script, relative to this file: <pkg>/scripts/silero_vad.py. */
export function sileroScriptPath() {
  return path.join(here(), "..", "scripts", "silero_vad.py")
}

/** The bundled model: <pkg>/models/silero_vad.onnx. */
export function sileroModelPath() {
  return path.join(here(), "..", "models", "silero_vad.onnx")
}

/**
 * Resolve a usable Python and check the sidecar's prerequisites without starting
 * inference. `/voice-doctor` and the settings menu use this to explain a fallback
 * instead of silently degrading.
 */
export function detectSilero(): SileroStatus {
  const script = sileroScriptPath()
  if (!existsSync(script)) return { ok: false, reason: `sidecar missing at ${script}` }
  const model = process.env.VOICE_SILERO_MODEL || sileroModelPath()
  if (!existsSync(model)) {
    const fallback = path.join(
      process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"),
      "opencode",
      "voice",
      "silero_vad.onnx",
    )
    if (!existsSync(fallback)) {
      return { ok: false, reason: `model missing at ${model} (or ${fallback})` }
    }
  }
  const python = which("python3") ?? which("python")
  if (!python) return { ok: false, reason: "python3 not found on PATH" }
  // The interpreter existing is not enough: the model needs numpy and
  // onnxruntime. Probe them up front so the doctor and the tests can tell
  // "Silero is ready" from "python is installed but bare".
  const probe = spawnSync(python, ["-c", "import numpy, onnxruntime"], { stdio: "ignore", timeout: 20000 })
  if (probe.error || probe.status !== 0) {
    return { ok: false, reason: "python3 lacks numpy/onnxruntime" }
  }
  return { ok: true, script, model, python }
}

/**
 * One Silero inference process. Frames go in as `uint32 length | PCM16LE`; one
 * float32 probability comes back per frame. Length 0 resets the model's
 * recurrent state.
 */
export class SileroVad {
  private process?: ChildProcessWithoutNullStreams
  private buffer: Buffer = Buffer.alloc(0)
  private readonly waiters: Array<(value: number) => void> = []
  /** A sidecar that stops answering must not leave the microphone deaf forever. */
  private readonly scoreTimeoutMs = 3000
  private stderr = ""
  private dead = false
  readonly ok: boolean
  /** Populated when the sidecar fails, for the doctor and the logs. */
  reason = ""
  private readonly script: string
  private readonly python: string

  constructor(script: string, python: string) {
    this.script = script
    this.python = python
    const status = detectSilero()
    this.ok = status.ok
    this.reason = status.ok ? "" : status.reason
    if (!this.ok) return
    try {
      const child = spawn(python, [script], { stdio: ["pipe", "pipe", "pipe"] })
      this.process = child
      child.stdout.on("data", (chunk: Buffer) => this.consume(chunk))
      child.stderr.on("data", (chunk: Buffer) => {
        this.stderr = (this.stderr + chunk.toString()).slice(-1000)
      })
      child.on("error", () => this.die())
      child.on("close", (code) => {
        if (code !== 0 && code !== null && this.stderr.trim()) {
          this.reason = this.stderr.trim()
        }
        this.die()
      })
    } catch (error) {
      this.reason = error instanceof Error ? error.message : String(error)
      this.die()
    }
  }

  get running() {
    return this.process !== undefined && !this.dead
  }

  private die() {
    this.dead = true
    this.process = undefined
    // Pending scores resolve to 0: no speech evidence, the caller keeps running.
    while (this.waiters.length > 0) this.waiters.shift()?.(0)
  }

  private consume(chunk: Buffer) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= 4 && this.waiters.length > 0) {
      const probability = this.buffer.readFloatLE(0)
      this.buffer = this.buffer.subarray(4)
      this.waiters.shift()?.(probability)
    }
  }

  /**
   * Score one chunk. Resolves to 0 if the sidecar died or stopped answering, so
   * a wedged inference degrades to "no speech this chunk" instead of hanging the
   * capture loop (which would leave the mic permanently deaf).
   */
  score(pcm: Buffer): Promise<number> {
    if (!this.running) return Promise.resolve(0)
    return new Promise((resolve) => {
      let finished = false
      const settle = (value: number) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        const index = this.waiters.indexOf(settle)
        if (index >= 0) this.waiters.splice(index, 1)
        resolve(value)
      }
      const timer = setTimeout(() => {
        // A reply may still be in flight; treat the process as broken so the next
        // call starts clean instead of drifting out of sync with the protocol.
        this.reason = `sidecar did not answer within ${this.scoreTimeoutMs} ms`
        this.die()
        settle(0)
      }, this.scoreTimeoutMs)
      timer.unref?.()
      this.waiters.push(settle)
      const header = Buffer.alloc(4)
      header.writeUInt32LE(pcm.length, 0)
      this.process?.stdin.write(Buffer.concat([header, pcm]))
    })
  }

  reset() {
    if (!this.running) return
    const header = Buffer.alloc(4)
    header.writeUInt32LE(0, 0)
    this.process?.stdin.write(header)
  }

  close() {
    this.dead = true
    const child = this.process
    this.process = undefined
    if (!child) return
    try {
      child.stdin.end()
    } catch {}
    child.kill("SIGTERM")
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL")
    }, 500).unref?.()
  }
}

/**
 * The shared segmentation state machine. `classify` decides whether a chunk is
 * speech; everything else — preroll, silence window, minimum and maximum
 * utterance lengths — is backend independent and unit-tested.
 */
export class Vad {
  private readonly preroll: Buffer[] = []
  private readonly prerollMax: number
  private chunks: Buffer[] = []
  private speechFrames = 0
  private silenceFrames = 0
  private active = false

  private readonly config: VadConfig

  constructor(config: VadConfig, frameMs = 20) {
    this.config = config
    this.prerollMax = Math.max(0, Math.ceil(config.prerollMs / frameMs))
  }

  get listening() {
    return this.active
  }

  reset() {
    this.preroll.length = 0
    this.chunks = []
    this.speechFrames = 0
    this.silenceFrames = 0
    this.active = false
  }

  push(frame: Buffer, isSpeech: boolean, frameMs = 20): VadEvent[] {
    const events: VadEvent[] = []

    if (!this.active) {
      if (!isSpeech) {
        this.preroll.push(frame)
        if (this.preroll.length > this.prerollMax) this.preroll.shift()
        return events
      }
      this.active = true
      this.speechFrames = 1
      this.silenceFrames = 0
      this.chunks = [...this.preroll, frame]
      this.preroll.length = 0
      events.push({ type: "speech-start" })
      return events
    }

    this.chunks.push(frame)
    if (isSpeech) {
      this.speechFrames++
      this.silenceFrames = 0
    } else {
      this.silenceFrames++
    }

    const durationMs = this.chunks.length * frameMs
    const speechMs = this.speechFrames * frameMs
    const silenceMs = this.silenceFrames * frameMs

    if (silenceMs >= this.config.silenceMs) {
      const pcm = Buffer.concat(this.chunks)
      this.reset()
      if (speechMs < this.config.minSpeechMs) events.push({ type: "discarded", reason: "too-short", durationMs })
      else events.push({ type: "speech-end", pcm, durationMs })
      return events
    }
    if (durationMs >= this.config.maxUtteranceMs) {
      const pcm = Buffer.concat(this.chunks)
      this.reset()
      events.push({ type: "speech-end", pcm, durationMs })
    }
    return events
  }

  /** Flush whatever is buffered, e.g. when the call exits. */
  flush(frameMs = 20): VadEvent[] {
    if (!this.active) return []
    const pcm = Buffer.concat(this.chunks)
    const durationMs = this.chunks.length * frameMs
    const speechMs = this.speechFrames * frameMs
    this.reset()
    if (speechMs < this.config.minSpeechMs) return [{ type: "discarded", reason: "too-short", durationMs }]
    return [{ type: "speech-end", pcm, durationMs }]
  }
}

/** Split PCM16LE on silence so recognisers get one utterance per request. */
export function splitOnSilence(pcm: Buffer, sampleRate: number, config: VadConfig) {
  const size = frameBytes(sampleRate, 1)
  const vad = new Vad(config)
  const segments: Buffer[] = []
  for (let offset = 0; offset + size <= pcm.length; offset += size) {
    const frame = pcm.subarray(offset, offset + size)
    for (const event of vad.push(frame, rms(frame) >= config.threshold)) {
      if (event.type === "speech-end") segments.push(event.pcm)
    }
  }
  for (const event of vad.flush()) if (event.type === "speech-end") segments.push(event.pcm)
  return segments
}

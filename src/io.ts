// Microphone capture and speaker playback.
//
// Capture runs `arecord` (ALSA) or `parec`/`rec` when available and reads raw
// PCM16LE from stdout in fixed frames. That keeps the plugin dependency-free and
// portable; a different recorder is one `input.recordCommand` away. On macOS
// `sox` is used, on Windows `ffmpeg` with dshow.
//
// Playback prefers a decoded WAV through `aplay`, `paplay`, `afplay`, or
// `ffplay`, and falls back to `ffmpeg` decoding pipes. Everything is abortable.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync } from "node:fs"
import { frameBytes } from "./audio.ts"
import type { VoiceConfig } from "./config.ts"

export type CaptureHandlers = {
  onFrame: (frame: Buffer) => void
  onError: (error: Error) => void
  onExit?: (code: number | null) => void
}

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

export function detectRecorder() {
  if (process.platform === "darwin") {
    for (const command of ["sox", "rec", "ffmpeg"]) if (which(command)) return command
    return undefined
  }
  for (const command of ["arecord", "parec", "ffmpeg"]) if (which(command)) return command
  return undefined
}

export function detectPlayer() {
  if (process.platform === "darwin") {
    for (const command of ["afplay", "ffplay"]) if (which(command)) return command
  }
  for (const command of ["aplay", "paplay", "pw-play", "ffplay"]) if (which(command)) return command
  return undefined
}

export function recorderArgs(config: VoiceConfig, recorder: string) {
  const { sampleRate, channels, device } = config.input
  if (recorder === "arecord") {
    const args = ["-q", "-t", "raw", "-f", "S16_LE", "-r", String(sampleRate), "-c", String(channels)]
    if (device) args.push("-D", device)
    return args
  }
  if (recorder === "parec") {
    const args = ["--format=s16le", `--rate=${sampleRate}`, `--channels=${channels}`]
    if (device) args.push(`--device=${device}`)
    return args.concat(["--raw"])
  }
  if (recorder === "sox" || recorder === "rec") {
    const args = ["-q", "-t", "raw", "-r", String(sampleRate), "-c", String(channels), "-e", "signed-integer", "-b", "16", "-"]
    if (device) args.unshift("-d")
    return args
  }
  // ffmpeg: pulse on Linux, avfoundation on macOS, dshow on Windows.
  if (process.platform === "darwin") {
    return ["-loglevel", "quiet", "-f", "avfoundation", "-i", device || ":0", "-f", "s16le", "-acodec", "pcm_s16le", "-ar", String(sampleRate), "-ac", String(channels), "-"]
  }
  if (process.platform === "win32") {
    return ["-loglevel", "quiet", "-f", "dshow", "-i", `audio=${device || "default"}`, "-f", "s16le", "-acodec", "pcm_s16le", "-ar", String(sampleRate), "-ac", String(channels), "-"]
  }
  return ["-loglevel", "quiet", "-f", "pulse", "-i", device || "default", "-f", "s16le", "-acodec", "pcm_s16le", "-ar", String(sampleRate), "-ac", String(channels), "-"]
}

/**
 * One long-lived recorder process. Frames are emitted as soon as they are full,
 * which keeps latency at one frame (20 ms).
 */
export class Microphone {
  private process?: ChildProcessWithoutNullStreams
  private buffer: Buffer = Buffer.alloc(0)
  private readonly size: number
  /** Set once `stop()` runs, so late frames from a dying recorder are dropped. */
  private stopped = false

  constructor(
    private readonly config: VoiceConfig,
    private readonly handlers: CaptureHandlers,
  ) {
    this.size = frameBytes(config.input.sampleRate, config.input.channels)
  }

  get running() {
    return this.process !== undefined
  }

  start() {
    if (this.process) return
    this.stopped = false
    const recorder = this.config.input.recordCommand ? "custom" : detectRecorder()
    if (!recorder) {
      this.handlers.onError(
        new Error("No recorder found. Install arecord (alsa-utils), sox, or ffmpeg, or set input.recordCommand."),
      )
      return
    }
    const child = (
      recorder === "custom"
        ? spawn("sh", ["-c", this.config.input.recordCommand], { stdio: ["ignore", "pipe", "pipe"] })
        : spawn(recorder, recorderArgs(this.config, recorder), { stdio: ["ignore", "pipe", "pipe"] })
    ) as unknown as ChildProcessWithoutNullStreams
    this.process = child
    let stderr = ""
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000)
    })
    child.stdout.on("data", (chunk: Buffer) => {
      if (this.stopped) return
      this.consume(chunk)
    })
    child.on("error", (error) => {
      this.process = undefined
      this.handlers.onError(error)
    })
    child.on("close", (code) => {
      this.process = undefined
      this.buffer = Buffer.alloc(0)
      if (code !== 0 && code !== null && stderr.trim()) {
        this.handlers.onError(new Error(`Recorder exited (${code}): ${stderr.trim().slice(-300)}`))
      }
      this.handlers.onExit?.(code)
    })
  }

  private consume(chunk: Buffer) {
    this.buffer = this.buffer.length === 0 ? chunk : (Buffer.concat([this.buffer, chunk]) as Buffer)
    while (this.buffer.length >= this.size) {
      const frame = this.buffer.subarray(0, this.size)
      this.buffer = this.buffer.subarray(this.size) as Buffer
      this.handlers.onFrame(Buffer.from(frame))
    }
  }

  stop() {
    this.stopped = true
    const child = this.process
    this.process = undefined
    this.buffer = Buffer.alloc(0)
    if (!child) return
    child.kill("SIGTERM")
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL")
    }, 500).unref?.()
  }
}

export function playerCommand(config: VoiceConfig, file: string) {
  if (config.output.playCommand) {
    return config.output.playCommand
      .replaceAll("{file}", file)
      .replaceAll("{device}", config.output.device || "default")
      .replaceAll("{rate}", "24000")
      .replaceAll("{channels}", "1")
  }
  const player = detectPlayer()
  const device = config.output.device
  switch (player) {
    case "aplay":
      return `aplay -q ${device ? `-D ${device} ` : ""}"${file}"`
    case "paplay":
      return `paplay ${device ? `--device=${device} ` : ""}"${file}"`
    case "pw-play":
      return `pw-play ${device ? `--target=${device} ` : ""}"${file}"`
    case "afplay":
      return `afplay "${file}"`
    case "ffplay":
      return `ffplay -nodisp -autoexit -loglevel quiet ${device ? `-audio_device_index ${device} ` : ""}"${file}"`
    default:
      return `ffplay -nodisp -autoexit -loglevel quiet "${file}"`
  }
}

// Audio primitives shared by the TUI and the tests: WAV packing, PCM framing,
// RMS, and a pure voice-activity state machine. No I/O here on purpose.

export const FRAME_MS = 20

/** Bytes in one frame of PCM16LE. */
export function frameBytes(sampleRate: number, channels: number, ms = FRAME_MS) {
  return Math.round((sampleRate * ms) / 1000) * channels * 2
}

/** RMS of one PCM16LE frame, normalised to 0..1. */
export function rms(frame: Buffer | Uint8Array) {
  const samples = Math.floor(frame.length / 2)
  if (samples === 0) return 0
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  let sum = 0
  for (let index = 0; index < samples; index++) {
    const normalised = view.getInt16(index * 2, true) / 32768
    sum += normalised * normalised
  }
  return Math.sqrt(sum / samples)
}

export type WavOptions = { sampleRate: number; channels: number }

/** A canonical 44-byte RIFF/WAVE header for PCM16LE. */
export function wavHeader(byteLength: number, options: WavOptions) {
  const { sampleRate, channels } = options
  const header = Buffer.alloc(44)
  const byteRate = sampleRate * channels * 2
  header.write("RIFF", 0, "ascii")
  header.writeUInt32LE(36 + byteLength, 4)
  header.write("WAVE", 8, "ascii")
  header.write("fmt ", 12, "ascii")
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(byteRate, 28)
  header.writeUInt16LE(channels * 2, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36, "ascii")
  header.writeUInt32LE(byteLength, 40)
  return header
}

export function pcmToWav(pcm: Buffer, options: WavOptions) {
  return Buffer.concat([wavHeader(pcm.length, options), pcm])
}

/** Downmix stereo PCM16LE to mono, in place-ish. */
export function toMono(pcm: Buffer, channels: number) {
  if (channels <= 1) return pcm
  const samples = Math.floor(pcm.length / (2 * channels))
  const out = Buffer.alloc(samples * 2)
  for (let index = 0; index < samples; index++) {
    let sum = 0
    for (let channel = 0; channel < channels; channel++) sum += pcm.readInt16LE((index * channels + channel) * 2)
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sum / channels))), index * 2)
  }
  return out
}

/** Multiply PCM16LE by a gain factor, clamped. */
export function applyGain(pcm: Buffer, gain: number) {
  if (gain === 1) return pcm
  const out = Buffer.alloc(pcm.length)
  for (let index = 0; index < pcm.length / 2; index++) {
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(pcm.readInt16LE(index * 2) * gain))), index * 2)
  }
  return out
}

/** Convert PCM16LE to a 16 kHz mono WAV, averaging channels and resampling naively. */
export function toWav16k(pcm: Buffer, sampleRate: number, channels: number) {
  let mono = toMono(pcm, channels)
  if (sampleRate !== 16000) mono = resample(mono, sampleRate, 16000)
  return pcmToWav(mono, { sampleRate: 16000, channels: 1 })
}

/** Linear-interpolation resample of PCM16LE mono. Good enough for speech input. */
export function resample(pcm: Buffer, from: number, to: number) {
  if (from === to) return pcm
  const inputSamples = Math.floor(pcm.length / 2)
  const outputSamples = Math.max(1, Math.round((inputSamples * to) / from))
  const out = Buffer.alloc(outputSamples * 2)
  for (let index = 0; index < outputSamples; index++) {
    const position = (index * from) / to
    const left = Math.floor(position)
    const right = Math.min(inputSamples - 1, left + 1)
    const fraction = position - left
    const a = pcm.readInt16LE(left * 2)
    const b = pcm.readInt16LE(right * 2)
    out.writeInt16LE(Math.round(a + (b - a) * fraction), index * 2)
  }
  return out
}

export type VadConfig = {
  threshold: number
  silenceMs: number
  minSpeechMs: number
  maxUtteranceMs: number
  prerollMs: number
}

export type VadEvent =
  | { type: "speech-start" }
  | { type: "speech-end"; pcm: Buffer; durationMs: number }
  | { type: "discarded"; reason: "too-short" | "capped"; durationMs: number }

/**
 * Push-to-segment voice activity detector. Feed fixed 20 ms frames; it returns
 * the events that frame caused. Preroll is kept so the first syllable survives.
 */
export class Vad {
  private readonly config: VadConfig
  private readonly preroll: Buffer[] = []
  private readonly prerollMax: number
  private chunks: Buffer[] = []
  private speechFrames = 0
  private silenceFrames = 0
  private active = false

  constructor(config: VadConfig, frameMs = FRAME_MS) {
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

  push(frame: Buffer, frameMs = FRAME_MS): VadEvent[] {
    const level = rms(frame)
    const events: VadEvent[] = []
    const speech = level >= this.config.threshold

    if (!this.active) {
      if (!speech) {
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
    if (speech) {
      this.speechFrames++
      this.silenceFrames = 0
    } else {
      this.silenceFrames++
    }

    const durationMs = (this.chunks.length * frameMs)
    const speechMs = this.speechFrames * frameMs
    const silenceMs = this.silenceFrames * frameMs
    const pcm = Buffer.concat(this.chunks)

    if (silenceMs >= this.config.silenceMs) {
      this.active = false
      this.chunks = []
      this.speechFrames = 0
      this.silenceFrames = 0
      if (speechMs < this.config.minSpeechMs) events.push({ type: "discarded", reason: "too-short", durationMs })
      else events.push({ type: "speech-end", pcm, durationMs })
      return events
    }
    if (durationMs >= this.config.maxUtteranceMs) {
      this.active = false
      this.chunks = []
      this.speechFrames = 0
      this.silenceFrames = 0
      events.push({ type: "speech-end", pcm, durationMs })
    }
    return events
  }

  /** Flush whatever is buffered, e.g. when the call exits. */
  flush(frameMs = FRAME_MS): VadEvent[] {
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
    for (const event of vad.push(pcm.subarray(offset, offset + size))) {
      if (event.type === "speech-end") segments.push(event.pcm)
    }
  }
  for (const event of vad.flush()) if (event.type === "speech-end") segments.push(event.pcm)
  return segments
}

/**
 * Split text into chunks a TTS model accepts, preferring sentence ends, then
 * clause punctuation, then word boundaries. Never splits mid-word unless a
 * single word exceeds the limit.
 */
export function chunkText(text: string, limit: number) {
  const clean = text.replace(/\s+/g, " ").trim()
  if (clean.length <= limit) return clean ? [clean] : []
  const chunks: string[] = []
  let rest = clean
  while (rest.length > limit) {
    const window = rest.slice(0, limit)
    const cut =
      lastIndexBefore(window, [". ", "! ", "? ", "; "]) ??
      lastIndexBefore(window, [", ", ": ", " — ", " - "]) ??
      lastIndexBefore(window, [" "])
    const index = cut === undefined ? limit : cut + 1
    const piece = rest.slice(0, index).trim()
    if (piece) chunks.push(piece)
    rest = rest.slice(index).trim()
  }
  if (rest) chunks.push(rest)
  return chunks
}

function lastIndexBefore(text: string, needles: string[]) {
  let best: number | undefined
  for (const needle of needles) {
    const index = text.lastIndexOf(needle)
    if (index > 0 && (best === undefined || index > best)) best = index
  }
  return best
}

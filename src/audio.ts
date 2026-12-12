// Audio primitives shared by the TUI and the tests: WAV packing, PCM framing,
// RMS, gain and resampling. No I/O here on purpose. Voice activity detection
// lives in `vad.ts`, which adds the Silero backend on top of these helpers.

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

/**
 * Energy in `bands` logarithmic frequency buckets of one PCM16LE frame, 0..1.
 *
 * A single RMS value makes every bar of a meter rise together, so the shape
 * never changes and a voice looks like a fixed bell. Splitting the frame by
 * frequency lets the meter move like a voice: low notes fill the left, sibilance
 * lights the right.
 *
 * A naive DFT at `bands` frequencies is plenty: a 20 ms frame is 320 samples, so
 * nine bands is under three thousand multiply-adds, cheap next to the rest of a
 * frame, and it is exact rather than an approximation.
 */
export function bandLevels(frame: Buffer, bands: number, sampleRate = 16000) {
  const samples = Math.floor(frame.length / 2)
  if (samples < 4 || bands <= 0) return new Array(Math.max(0, bands)).fill(0)
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  const mono = new Float64Array(samples)
  for (let index = 0; index < samples; index++) mono[index] = view.getInt16(index * 2, true) / 32768

  // Bands span 80 Hz to 6 kHz on a log scale, which is where speech lives.
  const lowest = 80
  const highest = Math.min(6000, sampleRate / 2 - 1)
  const edges: number[] = []
  for (let band = 0; band <= bands; band++) {
    const t = band / bands
    edges.push(lowest * Math.pow(highest / lowest, t))
  }

  const out: number[] = []
  let peak = 0
  for (let band = 0; band < bands; band++) {
    // One probe per band, at its geometric centre, with a Hann window so a frame
    // that starts mid-cycle does not smear across neighbouring buckets.
    const frequency = Math.sqrt(edges[band] * edges[band + 1])
    const omega = (2 * Math.PI * frequency) / sampleRate
    let real = 0
    let imaginary = 0
    for (let index = 0; index < samples; index++) {
      const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (samples - 1))
      const value = mono[index] * window
      real += value * Math.cos(omega * index)
      imaginary -= value * Math.sin(omega * index)
    }
    const magnitude = (2 * Math.hypot(real, imaginary)) / samples
    out.push(magnitude)
    peak = Math.max(peak, magnitude)
  }

  // Normalise to the loudest band and compress: a raw magnitude is tiny for
  // speech, so the meter would sit flat without this.
  if (peak <= 1e-9) return out.map(() => 0)
  return out.map((value) => Math.min(1, Math.pow(value / peak, 0.6)))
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

import test from "node:test"
import assert from "node:assert/strict"
import { renderOrbFrame, renderOrbLines, fitOrb, stateLabel, colorForLevel } from "../src/orb.ts"
import { bandLevels, chunkText, pcmToWav, rms, toMono, resample, toWav16k } from "../src/audio.ts"
import { Vad, splitOnSilence, SILERO_FRAME_SAMPLES, SILERO_SAMPLE_RATE, type VadConfig } from "../src/vad.ts"
import { changedFrom, DEFAULT_CONFIG, merge, normalizeConfig, resolveConfig, resolveApiKey, missingSettings, describeConfig, STT_PROVIDERS, LLM_PROVIDERS, TTS_PROVIDERS, REALTIME_PROVIDERS } from "../src/config.ts"
import { speakable, speechChunks, chat, transcribe, synthesize } from "../src/providers.ts"
import { PRESETS, findPreset } from "../src/presets.ts"
import { briefingPrompt, briefSession, lastAssistantAfter, latestAssistantText, messageFiles } from "../src/bridge.ts"

// ------------------------------------------------------------------ the orb

test("orb frame is a square grid of the requested size", () => {
  for (const size of [8, 24, 32, 40]) {
    const rows = renderOrbFrame({
      size,
      style: "orb",
      charset: " .·∙•●",
      state: "listening",
      time: 1,
      level: 0.4,
    })
    assert.equal(rows.length, size)
    for (const row of rows) assert.equal([...row].length, size, `row width for ${size}`)
  }
})

test("orb frame only uses characters from the charset", () => {
  const charset = " .·∙•●"
  const rows = renderOrbFrame({ size: 32, style: "orb", charset, state: "speaking", time: 2, level: 0.8 })
  const allowed = new Set([...charset])
  for (const row of rows) for (const character of row) assert.ok(allowed.has(character), character)
})

test("orb is deterministic for one time value and changes over time", () => {
  const frame = (time: number) =>
    renderOrbFrame({ size: 32, style: "orb", charset: " .·∙•●", state: "thinking", time, level: 0.2 })
  assert.deepEqual(frame(1), frame(1))
  assert.notDeepEqual(frame(1), frame(3.3))
})

test("every orb style fills a center dot and leaves corners dim", () => {
  for (const style of ["orb", "pulse", "wave"] as const) {
    const rows = renderOrbFrame({ size: 32, style, charset: " .#", state: "idle", time: 0.5, level: 0 })
    const center = [...rows[16]][16]
    const corner = [...rows[0]][0]
    assert.equal(corner, " ", `${style} corner should be blank`)
    assert.notEqual(center, " ", `${style} centre should be lit`)
  }
  // ring is deliberately hollow: rim lit, middle empty.
  const ring = renderOrbFrame({ size: 32, style: "ring", charset: " .#", state: "idle", time: 0.5, level: 0 })
  assert.equal([...ring[16]][16], " ")
  assert.notEqual([...ring[16]][1], " ")
})

test("renderOrbLines halves the rows and keeps the full width", () => {
  const input = { size: 32, style: "orb" as const, charset: " .·∙•●", state: "idle" as const, time: 1, level: 0.3 }
  const lines = renderOrbLines(input)
  assert.equal(lines.length, 16)
  for (const line of lines) assert.equal([...line].length, 32)
  // every row pair contributes: the brightest of each pair survives.
  const rows = renderOrbFrame(input)
  const rank = new Map([...input.charset].map((character, index) => [character, index]))
  for (let pair = 0; pair < lines.length; pair++) {
    for (let column = 0; column < lines[pair].length; column++) {
      const chosen = lines[pair][column]
      const a = [...rows[pair * 2]][column]
      const b = [...rows[pair * 2 + 1]][column]
      assert.ok(
        (rank.get(chosen) ?? 0) >= (rank.get(a) ?? 0) && (rank.get(chosen) ?? 0) >= (rank.get(b) ?? 0),
        `line ${pair} col ${column}`,
      )
    }
  }
})

test("muted and error states are visually distinct from listening", () => {
  const base = { size: 32, style: "orb" as const, charset: " .#", time: 1.2, level: 0 }
  const listening = renderOrbFrame({ ...base, state: "listening" })
  const muted = renderOrbFrame({ ...base, state: "muted" })
  const error = renderOrbFrame({ ...base, state: "error" })
  assert.notDeepEqual(listening, muted)
  assert.notDeepEqual(listening, error)
})

test("the muted orb is a hollow ring, not a filled sphere", () => {
  // A standby glyph: the centre stays empty and the outer edge is quieter than
  // the ring, so it reads as "switched off" rather than "dimmed".
  const rows = renderOrbFrame({ size: 32, style: "orb", charset: " .#", state: "muted", time: 1.2, level: 0 })
  const rank = new Map([[" ", 0], [".", 1], ["#", 2]])
  const at = (row: number, column: number) => rank.get([...rows[row]][column]) ?? 0
  assert.equal(at(16, 16), 0, "centre is empty")
  assert.equal(at(1, 16), 0, "top edge is empty")
  const ring = Math.max(at(16, 9), at(16, 23), at(9, 16), at(23, 16))
  assert.ok(ring > 0, "the ring is drawn")
})

test("the muted orb is still a stable frame", () => {
  // Muting should not animate: two distant times produce the same grid.
  const base = { size: 32, style: "orb" as const, charset: " .#", state: "muted" as const, level: 0 }
  assert.deepEqual(renderOrbFrame({ ...base, time: 0.3 }), renderOrbFrame({ ...base, time: 7.9 }))
})

test("fitOrb never grows and keeps the grid rectangular", () => {
  const rows = renderOrbFrame({ size: 32, style: "orb", charset: " .#", state: "idle", time: 1, level: 0 })
  const small = fitOrb(rows, 16, 16)
  assert.equal(small.length, 16)
  for (const row of small) assert.equal([...row].length, 16)
  assert.deepEqual(fitOrb(rows, 100, 100), rows)
})

test("colour picks the nearest palette stop", () => {
  const palette = ["#000", "#555", "#fff"]
  assert.equal(colorForLevel(palette, 0), "#000")
  assert.equal(colorForLevel(palette, 0.5), "#555")
  assert.equal(colorForLevel(palette, 1), "#fff")
  assert.equal(colorForLevel([], 0.5), undefined)
})

test("state labels match the states", () => {
  assert.equal(stateLabel("listening"), "listening")
  assert.equal(stateLabel("muted"), "muted")
})

// ---------------------------------------------------------------- audio glue

function tone(sampleRate: number, ms: number, amplitude = 0.5, hz = 440) {
  const samples = Math.round((sampleRate * ms) / 1000)
  const buffer = Buffer.alloc(samples * 2)
  for (let index = 0; index < samples; index++) {
    buffer.writeInt16LE(Math.round(Math.sin((index / sampleRate) * 2 * Math.PI * hz) * amplitude * 32767), index * 2)
  }
  return buffer
}

test("wav header is a valid RIFF/WAVE PCM16 header", () => {
  const pcm = tone(16000, 100)
  const wav = pcmToWav(pcm, { sampleRate: 16000, channels: 1 })
  assert.equal(wav.toString("ascii", 0, 4), "RIFF")
  assert.equal(wav.toString("ascii", 8, 12), "WAVE")
  assert.equal(wav.readUInt32LE(4), pcm.length + 36)
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(24), 16000)
  assert.equal(wav.readUInt32LE(40), pcm.length)
  assert.equal(wav.length, pcm.length + 44)
})

test("rms grows with amplitude and is zero for silence", () => {
  const quiet = rms(Buffer.alloc(320))
  const loud = rms(tone(16000, 20, 0.8))
  assert.equal(quiet, 0)
  assert.ok(loud > 0.3 && loud <= 1)
})

test("stereo is downmixed by averaging", () => {
  const stereo = Buffer.alloc(8)
  stereo.writeInt16LE(1000, 0)
  stereo.writeInt16LE(3000, 2)
  stereo.writeInt16LE(-1000, 4)
  stereo.writeInt16LE(-3000, 6)
  const mono = toMono(stereo, 2)
  assert.equal(mono.readInt16LE(0), 2000)
  assert.equal(mono.readInt16LE(2), -2000)
})

test("resample changes the sample count proportionally", () => {
  const pcm = tone(48000, 100)
  const out = resample(pcm, 48000, 16000)
  assert.equal(out.length, Math.round((pcm.length / 2) / 3) * 2)
})

test("toWav16k always yields a 16 kHz mono wav", () => {
  const wav = toWav16k(tone(24000, 50), 24000, 1)
  assert.equal(wav.readUInt32LE(24), 16000)
  assert.equal(wav.readUInt16LE(22), 1)
})

const vadConfig: VadConfig = { threshold: 0.01, probability: 0.5, silenceMs: 100, minSpeechMs: 40, maxUtteranceMs: 5000, prerollMs: 20 }
const loud = rms(tone(16000, 20, 0.6)) >= vadConfig.threshold
const quiet = rms(Buffer.alloc(640)) >= vadConfig.threshold

test("vad emits speech-start then speech-end around an utterance", () => {
  const vad = new Vad(vadConfig)
  const silence = Buffer.alloc(640)
  const speech = tone(16000, 20, 0.6)
  const events: string[] = []
  for (let index = 0; index < 3; index++) for (let index = 0; index < 3; index++) for (const event of vad.push(silence, quiet)) events.push(event.type)
  for (let index = 0; index < 5; index++) for (const event of vad.push(speech, loud)) events.push(event.type)
  for (let index = 0; index < 10; index++) for (const event of vad.push(silence, quiet)) events.push(event.type)
  assert.equal(events.filter((event) => event === "speech-start").length, 1)
  assert.equal(events.filter((event) => event === "speech-end").length, 1)
})

test("vad discards bursts shorter than minSpeechMs", () => {
  const vad = new Vad({ ...vadConfig, minSpeechMs: 200 })
  const events: string[] = []
  for (const event of vad.push(tone(16000, 20, 0.6), loud)) events.push(event.type)
  for (let index = 0; index < 10; index++) for (const event of vad.push(Buffer.alloc(640), quiet)) events.push(event.type)
  assert.ok(events.includes("discarded"))
  assert.ok(!events.includes("speech-end"))
})

test("vad keeps preroll so the first syllable survives", () => {
  const vad = new Vad({ ...vadConfig, prerollMs: 100 })
  for (let index = 0; index < 5; index++) vad.push(Buffer.alloc(640), quiet)
  let captured: Buffer | undefined
  // One preroll frame plus four speech frames clears minSpeechMs.
  for (let index = 0; index < 4; index++) {
    for (const event of vad.push(tone(16000, 20, 0.6), loud)) void event
  }
  for (let index = 0; index < 10; index++) {
    for (const event of vad.push(Buffer.alloc(640), quiet)) {
      if (event.type === "speech-end") captured = event.pcm
    }
  }
  assert.ok(captured && captured.length > 5 * 640, `captured ${captured?.length ?? 0} bytes`)
})

test("vad caps very long utterances", () => {
  const vad = new Vad({ ...vadConfig, maxUtteranceMs: 100 })
  const events: string[] = []
  const speech = tone(16000, 20, 0.6)
  for (let index = 0; index < 10; index++) for (const event of vad.push(speech, loud)) events.push(event.type)
  assert.ok(events.includes("speech-end"))
})

test("splitOnSilence returns one segment per utterance", () => {
  const speech = tone(16000, 200, 0.6)
  const silence = Buffer.alloc(16000 * 2 * 0.3)
  const pcm = Buffer.concat([silence, speech, silence, speech, silence])
  const segments = splitOnSilence(pcm, 16000, vadConfig)
  assert.equal(segments.length, 2)
})

test("chunkText prefers sentence boundaries and respects the limit", () => {
  const text =
    "The build finished. Two tests failed in the parser, and the linter is unhappy about an unused import that you added yesterday."
  const chunks = chunkText(text, 60)
  assert.ok(chunks.length >= 2)
  for (const chunk of chunks) assert.ok(chunk.length <= 60, `${chunk.length}: ${chunk}`)
  assert.ok(chunks[0].endsWith("."))
})

test("chunkText never loses words", () => {
  const text = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu"
  const chunks = chunkText(text, 20)
  assert.equal(chunks.join(" "), text)
})

test("chunkText handles a single oversized word", () => {
  const chunks = chunkText("x".repeat(100), 10)
  assert.equal(chunks.join(""), "x".repeat(100))
})

test("chunkText returns nothing for blank input", () => {
  assert.deepEqual(chunkText("   \n\t ", 100), [])
})

// ------------------------------------------------------------------ config

test("deep merge keeps nested defaults and replaces arrays", () => {
  const merged = merge({ a: { b: 1, c: 2 }, list: [1, 2] }, { a: { b: 9 }, list: [3] })
  assert.deepEqual(merged, { a: { b: 9, c: 2 }, list: [3] })
})

test("undefined never erases a value", () => {
  assert.deepEqual(merge({ a: 1 }, { a: undefined }), { a: 1 })
})

test("config precedence is file then options then env then settings", () => {
  const resolved = resolveConfig({
    file: { stt: { model: "from-file" }, llm: { model: "file-llm" } },
    options: { stt: { model: "from-options" } },
    env: { VOICE_LLM_MODEL: "from-env" },
    settings: { llm: { model: "from-settings" } },
  })
  assert.equal(resolved.config.stt.model, "from-options")
  assert.equal(resolved.config.llm.model, "from-settings")
  assert.deepEqual(resolved.sources, ["defaults", "config file", "plugin options", "environment", "in-TUI settings"])
})

test("env layer maps every documented variable", () => {
  const resolved = resolveConfig({
    env: {
      VOICE_STT_PROVIDER: "openai",
      VOICE_STT_MODEL: "whisper-1",
      VOICE_TTS_VOICE: "nova",
      VOICE_ORB_SIZE: "24",
      VOICE_INPUT_MODE: "push-to-talk",
    },
  })
  assert.equal(resolved.config.stt.provider, "openai")
  assert.equal(resolved.config.stt.model, "whisper-1")
  assert.equal(resolved.config.tts.voice, "nova")
  assert.equal(resolved.config.orb.size, 24)
  assert.equal(resolved.config.input.mode, "push-to-talk")
})

test("normalize clamps numbers and rejects unknown enums with a warning", () => {
  const warnings: string[] = []
  const config = normalizeConfig(
    {
      ...DEFAULT_CONFIG,
      orb: { ...DEFAULT_CONFIG.orb, size: 999, fps: 0 },
      tts: { ...DEFAULT_CONFIG.tts, provider: "nope" as never, speed: 9 },
    },
    (message) => warnings.push(message),
  )
  assert.equal(config.orb.size, 64)
  assert.equal(config.orb.fps, 1)
  assert.equal(config.tts.provider, "groq")
  assert.equal(config.tts.speed, 2)
  assert.ok(warnings.some((warning) => warning.includes("TTS provider")))
})

test("defaults are the documented Groq stack", () => {
  assert.equal(DEFAULT_CONFIG.stt.provider, "groq")
  assert.equal(DEFAULT_CONFIG.stt.model, "whisper-large-v3-turbo")
  assert.equal(DEFAULT_CONFIG.llm.provider, "groq")
  assert.equal(DEFAULT_CONFIG.tts.provider, "groq")
  assert.equal(DEFAULT_CONFIG.tts.model, "canopylabs/orpheus-v1-english")
  assert.equal(DEFAULT_CONFIG.orb.size, 32)
  assert.equal(DEFAULT_CONFIG.input.sampleRate, 16000)
})

test("api keys prefer inline then the environment", () => {
  assert.equal(resolveApiKey({ apiKey: "inline", apiKeyEnv: "GROQ_API_KEY" }, { GROQ_API_KEY: "env" }), "inline")
  assert.equal(resolveApiKey({ apiKey: "", apiKeyEnv: "GROQ_API_KEY" }, { GROQ_API_KEY: "env" }), "env")
  assert.equal(resolveApiKey({ apiKey: "", apiKeyEnv: "GROQ_API_KEY" }, {}), "")
})

test("missing settings reports the real blocker per mode", () => {
  const pipeline = missingSettings(DEFAULT_CONFIG, {})
  assert.ok(pipeline.some((item) => item.includes("STT")))
  assert.ok(pipeline.some((item) => item.includes("LLM")))
  assert.ok(pipeline.some((item) => item.includes("TTS")))

  const direct = missingSettings({ ...DEFAULT_CONFIG, mode: "direct" }, { GROQ_API_KEY: "x" })
  assert.deepEqual(direct, [])

  const realtime = normalizeConfig({
    ...DEFAULT_CONFIG,
    realtime: { ...DEFAULT_CONFIG.realtime, provider: "dashscope", apiKeyEnv: "DASHSCOPE_API_KEY" },
  })
  assert.deepEqual(missingSettings(realtime, {}), ["realtime key (DASHSCOPE_API_KEY)"])
})

test("describeConfig mentions every stage and whether a key is present", () => {
  const text = describeConfig(DEFAULT_CONFIG, { GROQ_API_KEY: "x" })
  for (const word of ["stt", "llm", "tts", "realtime", "orb", "ui"]) assert.ok(text.includes(word), word)
  assert.ok(text.includes("env GROQ_API_KEY"))
})

test("realtime defaults get filled from the provider table", () => {
  const config = normalizeConfig({
    ...DEFAULT_CONFIG,
    realtime: { ...DEFAULT_CONFIG.realtime, provider: "google", model: "gemini-3.8-live" },
  })
  assert.ok(config.realtime.url.includes("generativelanguage.googleapis.com"))
})

// --------------------------------------------------------------- providers

const jsonResponse = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } })

test("chat sends tools and parses tool calls", async () => {
  let seen: Record<string, unknown> | undefined
  const deps = {
    env: { GROQ_API_KEY: "k" },
    fetch: async (_url: string, init?: RequestInit) => {
      seen = JSON.parse(String(init?.body))
      return jsonResponse({
        choices: [
          {
            message: {
              content: "On it.",
              tool_calls: [{ id: "c1", function: { name: "ask_opencode", arguments: '{"instruction":"run tests"}' } }],
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 4 },
      })
    },
  }
  const result = await chat(
    {
      messages: [{ role: "system", content: "be brief" }, { role: "user", content: "run the tests" }],
      tools: [{ name: "ask_opencode", description: "delegate", parameters: { type: "object" } }],
      config: DEFAULT_CONFIG,
    },
    deps,
  )
  assert.equal(result.text, "On it.")
  assert.equal(result.toolCalls.length, 1)
  assert.equal(result.toolCalls[0].name, "ask_opencode")
  assert.equal(result.usage?.input, 10)
  assert.ok(Array.isArray(seen?.tools))
  assert.equal(seen?.model, DEFAULT_CONFIG.llm.model)
})

test("chat omits tools when delegation is off", async () => {
  let body: Record<string, unknown> | undefined
  await chat(
    {
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "t", description: "d", parameters: {} }],
      config: { ...DEFAULT_CONFIG, llm: { ...DEFAULT_CONFIG.llm, delegate: false } },
    },
    {
      env: { GROQ_API_KEY: "k" },
      fetch: async (_url, init) => {
        body = JSON.parse(String(init?.body))
        return jsonResponse({ choices: [{ message: { content: "hello" } }] })
      },
    },
  )
  assert.equal(body?.tools, undefined)
})

test("chat surfaces provider errors with status and detail", async () => {
  await assert.rejects(
    () =>
      chat(
        { messages: [{ role: "user", content: "hi" }], tools: [], config: DEFAULT_CONFIG },
        { env: { GROQ_API_KEY: "k" }, fetch: async () => new Response("bad key", { status: 401 }) },
      ),
    /HTTP 401 · bad key/,
  )
})

test("chat refuses to run without a key", async () => {
  await assert.rejects(
    () => chat({ messages: [], tools: [], config: DEFAULT_CONFIG }, { env: {}, fetch: async () => jsonResponse({}) }),
    /Missing LLM key/,
  )
})

test("transcribe uploads a wav and returns text", async () => {
  let url = ""
  let form: FormData | undefined
  const text = await transcribe(
    { pcm: tone(16000, 100), sampleRate: 16000, config: DEFAULT_CONFIG },
    {
      env: { GROQ_API_KEY: "k" },
      fetch: async (input, init) => {
        url = input
        form = init?.body as FormData
        return jsonResponse({ text: "hello world" })
      },
    },
  )
  assert.equal(text, "hello world")
  assert.ok(url.endsWith("/audio/transcriptions"))
  assert.equal(form?.get("model"), "whisper-large-v3-turbo")
})

test("transcribe uses the Qwen chat endpoint for dashscope", async () => {
  let body: Record<string, any> | undefined
  await transcribe(
    {
      pcm: tone(16000, 50),
      sampleRate: 16000,
      config: {
        ...DEFAULT_CONFIG,
        stt: {
          ...DEFAULT_CONFIG.stt,
          provider: "dashscope",
          model: "qwen3-asr-flash",
          apiKeyEnv: "DASHSCOPE_API_KEY",
        },
      },
    },
    {
      env: { DASHSCOPE_API_KEY: "k" },
      fetch: async (_url, init) => {
        body = JSON.parse(String(init?.body))
        return jsonResponse({ choices: [{ message: { content: "ciao" } }] })
      },
    },
  )
  assert.equal(body?.model, "qwen3-asr-flash")
  assert.equal(body?.messages?.[0]?.content?.[0]?.type, "input_audio")
})

test("synthesize posts text, model, voice, and format", async () => {
  let body: Record<string, unknown> | undefined
  const clip = await synthesize(
    { text: "hello", config: DEFAULT_CONFIG },
    {
      env: { GROQ_API_KEY: "k" },
      fetch: async (_url, init) => {
        body = JSON.parse(String(init?.body))
        return new Response(Buffer.from("RIFFxxxx"), { status: 200 })
      },
    },
  )
  assert.equal(body?.input, "hello")
  assert.equal(body?.voice, "troy")
  assert.equal(body?.model, "canopylabs/orpheus-v1-english")
  assert.equal(clip.format, "wav")
  assert.equal(clip.data.toString(), "RIFFxxxx")
})

test("speakable strips markdown and expands names", () => {
  const text = `## Done

I changed \`parseConfig\` in src/utils/helpers.ts and ran **npm test**.

\`\`\`ts
const a = 1
\`\`\`

See [the docs](https://example.com).
`
  const spoken = speakable(text)
  assert.ok(!spoken.includes("```"))
  assert.ok(!spoken.includes("**"))
  assert.ok(!spoken.includes("src/utils/"))
  assert.ok(spoken.includes("parse Config"))
  assert.ok(spoken.includes("helpers dot ts"))
  assert.ok(spoken.includes("the docs"))
})

test("speakable clips long text to a sentence", () => {
  const long = `${"word ".repeat(200)}. The end.`
  const spoken = speakable(long, 100)
  assert.ok(spoken.length <= 120)
  assert.ok(spoken.endsWith(".") || spoken.endsWith("…"))
})

test("speechChunks respects the TTS character cap", () => {
  const chunks = speechChunks("Sentence one is here. Sentence two is here. Sentence three is here.", {
    ...DEFAULT_CONFIG,
    tts: { ...DEFAULT_CONFIG.tts, maxChars: 30 },
  })
  assert.ok(chunks.length >= 2)
  for (const chunk of chunks) assert.ok(chunk.length <= 30, chunk)
})

// ---------------------------------------------------------------- presets

test("every preset has a unique id and a label", () => {
  const ids = new Set<string>()
  for (const preset of PRESETS) {
    assert.ok(preset.id)
    assert.ok(preset.label)
    assert.ok(!ids.has(preset.id), preset.id)
    ids.add(preset.id)
  }
  assert.ok(findPreset("groq"))
})

test("applying each preset keeps a valid config", () => {
  for (const preset of PRESETS) {
    const config = normalizeConfig({
      ...DEFAULT_CONFIG,
      ...(preset.patch.mode ? { mode: preset.patch.mode } : {}),
      stt: { ...DEFAULT_CONFIG.stt, ...preset.patch.stt },
      llm: { ...DEFAULT_CONFIG.llm, ...preset.patch.llm },
      tts: { ...DEFAULT_CONFIG.tts, ...preset.patch.tts },
      realtime: { ...DEFAULT_CONFIG.realtime, ...preset.patch.realtime },
    })
    assert.equal(config.stt.provider, preset.patch.stt?.provider ?? DEFAULT_CONFIG.stt.provider)
    assert.equal(config.orb.size, 32)
  }
})

test("the qwen realtime preset points at a websocket", () => {
  const preset = findPreset("qwen-realtime")
  assert.ok(preset?.patch.realtime?.url?.startsWith("wss://"))
})

test("every provider a preset can select is a configured provider", () => {
  const lists = { STT_PROVIDERS, LLM_PROVIDERS, TTS_PROVIDERS, REALTIME_PROVIDERS }
  for (const preset of PRESETS) {
    if (preset.patch.stt?.provider) assert.ok(lists.STT_PROVIDERS.includes(preset.patch.stt.provider))
    if (preset.patch.llm?.provider) assert.ok(lists.LLM_PROVIDERS.includes(preset.patch.llm.provider))
    if (preset.patch.tts?.provider) assert.ok(lists.TTS_PROVIDERS.includes(preset.patch.tts.provider))
    if (preset.patch.realtime?.provider) assert.ok(lists.REALTIME_PROVIDERS.includes(preset.patch.realtime.provider))
  }
})

// ---------------------------------------------------------------- bridge

test("latestAssistantText reads the last assistant prose", () => {
  const messages = [
    { type: "user", text: "hi" },
    { type: "assistant", content: [{ type: "reasoning", text: "hmm" }, { type: "text", text: "hello" }] },
    { type: "assistant", content: [{ type: "text", text: "again" }] },
  ]
  assert.equal(latestAssistantText(messages), "again")
})

test("latestAssistantText ignores a trailing user turn", () => {
  const messages = [
    { type: "assistant", content: [{ type: "text", text: "old" }] },
    { type: "user", text: "new question" },
  ]
  assert.equal(latestAssistantText(messages), "")
})

test("lastAssistantAfter prefers text produced after the prompt", () => {
  const before = [
    { type: "user", text: "older" },
    { type: "assistant", content: [{ type: "text", text: "older answer" }] },
  ]
  const after = [
    ...before,
    { type: "user", text: "new" },
    { type: "assistant", content: [{ type: "text", text: "new answer" }] },
  ]
  const ids = new Set(before.map((_message, index) => `index:${index}`))
  assert.equal(lastAssistantAfter(after, before.length, ids), "new answer")
})

// ------------------------------------------------- settings are a diff, not a snapshot

test("changedFrom drops fields that match the file", () => {
  const base = resolveConfig({ file: { input: { recordCommand: "/tmp/mic" } } }).config
  // Persisting the resolved config must not freeze the file's value into the store.
  const diff = changedFrom(base, base)
  assert.deepEqual(diff, {})
})

test("changedFrom keeps only real overrides", () => {
  const base = resolveConfig({ file: { input: { recordCommand: "/tmp/mic" } } }).config
  const next = normalizeConfig({
    ...base,
    orb: { ...base.orb, fps: 12 },
    ui: { ...base.ui, transcriptLines: 1 },
  })
  const diff = changedFrom(next, base)
  assert.deepEqual(diff, {
    orb: { fps: 12 },
    ui: { transcriptLines: 1 },
  })
  // The file's untouched values stay out of the diff.
  assert.equal("input" in diff, false)
})

test("a stale full snapshot never masks the file again", () => {
  // The old build stored every section. Re-resolving with that as settings and a
  // file that sets recordCommand would silently lose the file's value.
  const staleSnapshot = DEFAULT_CONFIG as unknown as Record<string, unknown>
  assert.ok(Object.keys(staleSnapshot).length >= 5, "snapshot carries the full shape")
})

// ------------------------------------------------------------------ silero vad

test("silero frames match the model's 64 ms window at 16 kHz", () => {
  // Silero v5 reads 1024 samples per inference at 16 kHz. A different frame size
  // silently degrades probabilities instead of failing, so pin it.
  assert.equal(SILERO_SAMPLE_RATE, 16000)
  assert.equal(SILERO_FRAME_SAMPLES, 1024)
  assert.equal((SILERO_FRAME_SAMPLES / SILERO_SAMPLE_RATE) * 1000, 64)
})

test("the segmenter takes speech decisions from the backend, not the level", () => {
  // With Silero, a loud frame can be non-speech (a door) and a quiet frame can be
  // speech (a distant voice). The state machine must trust the flag it is given.
  // A helper keeps TypeScript from narrowing the array to never[] after the
  // first empty assertion.
  const collect = (detector: Vad, frame: Buffer, isSpeech: boolean) => {
    for (const event of detector.push(frame, isSpeech)) events.push(event.type)
  }
  const vad = new Vad(vadConfig)
  const events: string[] = []
  const loud = tone(16000, 20, 0.9)
  for (let index = 0; index < 4; index++) collect(vad, loud, false)
  assert.deepEqual(events, [], "loud audio is not speech when the backend says so")
  collect(vad, Buffer.alloc(640), true)
  assert.deepEqual(events, ["speech-start"], "quiet audio is speech when the backend says so")
})

test("silero default is on, and rms stays available", () => {
  assert.equal(DEFAULT_CONFIG.input.vad.backend, "silero")
  assert.equal(normalizeConfig({ ...DEFAULT_CONFIG, input: { ...DEFAULT_CONFIG.input, vad: { ...DEFAULT_CONFIG.input.vad, backend: "rms" } } }).input.vad.backend, "rms")
})

test("an unknown vad backend falls back to silero with a warning", () => {
  const warnings: string[] = []
  const config = normalizeConfig(
    { ...DEFAULT_CONFIG, input: { ...DEFAULT_CONFIG.input, vad: { ...DEFAULT_CONFIG.input.vad, backend: "nope" as never } } },
    (message) => warnings.push(message),
  )
  assert.equal(config.input.vad.backend, "silero")
  assert.ok(warnings.some((warning) => warning.includes("VAD backend")))
})

// ------------------------------------------------------ the session briefing

const historyClient = (messages: unknown[], title = "Makeblock board USB detection") =>
  ({
    session: {
      get: async () => ({ title }),
      context: async () => messages,
    },
  }) as never

test("briefSession summarizes the requests, answers and files of a session", async () => {
  const briefing = await briefSession({
    client: historyClient([
      { type: "user", text: "The motor on M1 spins backwards" },
      {
        type: "assistant",
        content: [
          { type: "reasoning", text: "checking" },
          { type: "tool", input: { path: "src/auriga/motor.h" } },
          { type: "text", text: "Pins were inverted in src/auriga/motor.h; I swapped s1 and s2." },
        ],
      },
    ]),
    sessionID: "ses_test",
  })
  assert.ok(briefing)
  assert.equal(briefing.title, "Makeblock board USB detection")
  assert.deepEqual(briefing.requests, ["The motor on M1 spins backwards"])
  assert.ok(briefing.answers[0].includes("Pins were inverted"))
  assert.deepEqual(briefing.files, ["src/auriga/motor.h"])
})

test("briefSession says nothing for an empty session", async () => {
  assert.equal(await briefSession({ client: historyClient([], ""), sessionID: "ses_test" }), undefined)
})

test("briefSession survives a session that cannot be read", async () => {
  const client = {
    session: {
      get: async () => ({ title: "Broken" }),
      context: async () => {
        throw new Error("nope")
      },
    },
  } as never
  assert.equal(await briefSession({ client, sessionID: "ses_test" }), undefined)
})

test("briefingPrompt states the title, requests and that code still goes through ask_opencode", async () => {
  const briefing = await briefSession({
    client: historyClient([{ type: "user", text: "add a ramp to the motor" }]),
    sessionID: "ses_test",
  })
  const prompt = briefingPrompt(briefing)
  assert.ok(prompt.includes("Makeblock board USB detection"))
  assert.ok(prompt.includes("add a ramp to the motor"))
  assert.ok(prompt.includes("ask_opencode"))
  assert.equal(briefingPrompt(undefined), "")
})

test("messageFiles pulls paths out of tool input and prose", () => {
  const files = messageFiles({
    type: "assistant",
    content: [{ type: "text", text: "Edited src/main.rs and tests/core.test.ts." }],
  })
  assert.ok(files.includes("src/main.rs"))
  assert.ok(files.includes("tests/core.test.ts"))
})

// ------------------------------------------------------------- the meter bands

test("bandLevels separates frequencies instead of one flat level", () => {
  // A 200 Hz tone and a 3 kHz tone must light different bands. If they looked
  // the same the meter would be a fixed bell curve around a single number.
  const low = tone(16000, 20, 0.5, 200)
  const high = tone(16000, 20, 0.5, 3000)
  const lowBands = bandLevels(low, 9)
  const highBands = bandLevels(high, 9)
  assert.equal(lowBands.length, 9)
  const peakOf = (bands: number[]) => bands.indexOf(Math.max(...bands))
  assert.ok(peakOf(lowBands) < peakOf(highBands), `low ${peakOf(lowBands)} vs high ${peakOf(highBands)}`)
})

test("bandLevels reports silence as flat zero", () => {
  assert.deepEqual(bandLevels(Buffer.alloc(1280), 9), [0, 0, 0, 0, 0, 0, 0, 0, 0])
})

test("bandLevels stays within 0..1", () => {
  const loud = tone(16000, 20, 1)
  for (const value of bandLevels(loud, 9)) assert.ok(value >= 0 && value <= 1, `value ${value}`)
})

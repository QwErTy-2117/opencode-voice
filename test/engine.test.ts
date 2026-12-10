import test from "node:test"
import assert from "node:assert/strict"
import { VoiceEngine, ASK_OPENCODE_TOOL } from "../src/engine.ts"
import { DEFAULT_CONFIG, normalizeConfig } from "../src/config.ts"
import type { ChatToolCall } from "../src/providers.ts"

type Recorded = { text: string; toolCalls: ChatToolCall[] }

function harness(options: {
  chat?: (messages: unknown[], tools: unknown[]) => Recorded
  transcribe?: string
  answer?: string
  speak?: boolean
  autoListen?: boolean
} = {}) {
  const spoken: string[] = []
  const delegated: string[] = []
  const states: string[] = []
  const config = normalizeConfig({
    ...DEFAULT_CONFIG,
    behavior: {
      ...DEFAULT_CONFIG.behavior,
      speakReplies: options.speak ?? true,
      autoListen: options.autoListen ?? true,
    },
  })
  const engine = new VoiceEngine({
    config,
    providers: { env: {}, fetch: async () => new Response("") },
    transcribe: async () => options.transcribe ?? "hello agent",
    chat: async (messages, tools) =>
      options.chat?.(messages, tools) ?? { text: "Hi there.", toolCalls: [] },
    synthesize: async (text) => ({ data: Buffer.from(text), format: "wav" as const }),
    play: async (clip) => {
      spoken.push(clip.data.toString())
    },
    askOpencode: async (instruction) => {
      delegated.push(instruction)
      return options.answer ?? "The tests pass."
    },
    emitState: (state) => states.push(state),
    now: () => 1000,
  })
  return { engine, spoken, delegated, states, config }
}

test("an utterance is transcribed, answered, spoken, and remembered", async () => {
  const { engine, spoken, states } = harness()
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.deepEqual(spoken, ["Hi there."])
  assert.deepEqual(
    engine.history.map((turn) => turn.role),
    ["user", "assistant"],
  )
  assert.equal(engine.history[0].text, "hello agent")
  assert.ok(states.includes("thinking"))
  assert.ok(states.includes("speaking"))
  // auto-listen resumes the call after the answer.
  assert.equal(states.at(-1), "listening")
})

test("a tool call delegates to the session and speaks the answer", async () => {
  const { engine, spoken, delegated } = harness({
    chat: () => ({
      text: "On it.",
      toolCalls: [
        { id: "c1", name: "ask_opencode", arguments: JSON.stringify({ instruction: "run the test suite" }) },
      ],
    }),
  })
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.deepEqual(delegated, ["run the test suite"])
  assert.deepEqual(spoken, ["On it.", "The tests pass."])
})

test("a malformed tool call falls back to the user's words as the instruction", async () => {
  const { engine, delegated } = harness({
    chat: () => ({ text: "", toolCalls: [{ id: "c1", name: "ask_opencode", arguments: "{not json" }] }),
  })
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.deepEqual(delegated, ["hello agent"])
})

test("tools are offered only when delegation is on", async () => {
  let offered: unknown[] = []
  const speak = false
  const config = normalizeConfig({
    ...DEFAULT_CONFIG,
    llm: { ...DEFAULT_CONFIG.llm, delegate: false },
    behavior: { ...DEFAULT_CONFIG.behavior, speakReplies: speak },
  })
  const engine = new VoiceEngine({
    config,
    providers: { env: {}, fetch: async () => new Response("") },
    transcribe: async () => "do something",
    chat: async (_messages, tools) => {
      offered = tools as unknown[]
      return { text: "ok", toolCalls: [] }
    },
    synthesize: async () => ({ data: Buffer.alloc(0), format: "wav" as const }),
    play: async () => {},
    askOpencode: async () => "",
    emitState: () => {},
  })
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.deepEqual(offered, [])
})

test("agent mode offers exactly the ask_opencode tool", async () => {
  let offered: any[] = []
  const { engine } = harness({
    chat: (_messages, tools) => {
      offered = tools as any[]
      return { text: "ok", toolCalls: [] }
    },
  })
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.equal(offered.length, 1)
  assert.equal(offered[0].name, ASK_OPENCODE_TOOL.name)
})

test("direct mode skips the LLM entirely", async () => {
  const config = normalizeConfig({ ...DEFAULT_CONFIG, mode: "direct" })
  const delegated: string[] = []
  const spoken: string[] = []
  const engine = new VoiceEngine({
    config,
    providers: { env: {}, fetch: async () => new Response("") },
    transcribe: async () => "fix the linter",
    chat: async () => {
      throw new Error("chat must not run in direct mode")
    },
    synthesize: async (text) => ({ data: Buffer.from(text), format: "wav" as const }),
    play: async (clip) => {
      spoken.push(clip.data.toString())
    },
    askOpencode: async (instruction) => {
      delegated.push(instruction)
      return "Fixed."
    },
    emitState: () => {},
  })
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.deepEqual(delegated, ["fix the linter"])
  assert.deepEqual(spoken, ["Fixed."])
})

test("muting ignores utterances and flips state", async () => {
  const { engine, spoken, states } = harness()
  assert.equal(engine.toggleMute(), true)
  assert.equal(engine.currentState, "muted")
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.deepEqual(spoken, [])
  assert.equal(engine.toggleMute(), false)
  assert.ok(states.includes("muted"))
})

test("empty transcriptions do not enter history", async () => {
  const { engine, spoken } = harness({ transcribe: "   " })
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.deepEqual(spoken, [])
  assert.equal(engine.history.length, 0)
})

test("history is bounded by historyTurns", async () => {
  const { engine, config } = harness()
  for (let index = 0; index < config.behavior.historyTurns + 6; index++) {
    await engine.handleUtterance(Buffer.alloc(320), 16000)
  }
  assert.equal(engine.history.length, config.behavior.historyTurns * 2)
})

test("reset drops the voice history", async () => {
  const { engine } = harness()
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.ok(engine.history.length > 0)
  engine.reset()
  assert.equal(engine.history.length, 0)
})

test("a provider failure surfaces as the error state, not a crash", async () => {
  const { engine, states } = harness({
    chat: () => {
      throw new Error("upstream is down")
    },
  })
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.ok(states.includes("error"))
})

test("typed text in agent mode is answered and spoken", async () => {
  const { engine, spoken } = harness()
  await engine.handleTypedText("what changed today?")
  assert.deepEqual(spoken, ["Hi there."])
  assert.equal(engine.history[0].text, "what changed today?")
})

test("long answers are split into provider-sized chunks", async () => {
  const long = `${"This is a sentence. ".repeat(30)}`
  const chunks: string[] = []
  const config = normalizeConfig({
    ...DEFAULT_CONFIG,
    tts: { ...DEFAULT_CONFIG.tts, maxChars: 80 },
  })
  const engine = new VoiceEngine({
    config,
    providers: { env: {}, fetch: async () => new Response("") },
    transcribe: async () => "x",
    chat: async () => ({ text: long, toolCalls: [] }),
    synthesize: async (text) => {
      chunks.push(text)
      return { data: Buffer.from("a"), format: "wav" as const }
    },
    play: async () => {},
    askOpencode: async () => "",
    emitState: () => {},
  })
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.ok(chunks.length > 1)
  for (const chunk of chunks) assert.ok(chunk.length <= 80)
})

test("no speech is produced when speakReplies is off", async () => {
  const { engine, spoken } = harness({ speak: false })
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.deepEqual(spoken, [])
  assert.equal(engine.history.length, 2)
})

test("auto-listen off returns to idle", async () => {
  const { engine, states } = harness({ autoListen: false })
  await engine.handleUtterance(Buffer.alloc(320), 16000)
  assert.equal(states.at(-1), "idle")
})

test("the tool schema is a strict JSON schema", () => {
  assert.equal(ASK_OPENCODE_TOOL.parameters.type, "object")
  assert.deepEqual(ASK_OPENCODE_TOOL.parameters.required, ["instruction"])
  assert.equal(ASK_OPENCODE_TOOL.parameters.additionalProperties, false)
})

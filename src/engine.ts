// The voice call engine. Owns the conversation state machine and nothing about
// the terminal, so it can be driven by tests with stub providers.
//
//   idle ──listen──> listening ──speech──> thinking ──speak──> speaking ──┐
//     ↑                    │                                              │
//     └────────────────────┴────────────── muted / error ◄────────────────┘
//
// In `agent` mode the LLM may call `ask_opencode`, which hands a self-contained
// instruction to the real OpenCode session and returns its answer to be spoken.
// In `direct` mode a transcript is sent straight to the session and its final
// assistant text is spoken.

import { speechChunks } from "./providers.ts"
import type { ChatMessage, ChatToolCall, AudioClip, ProviderDeps, ToolSpec } from "./providers.ts"
import type { OrbState } from "./orb.ts"
import type { VoiceConfig } from "./config.ts"
import { briefingPrompt, type SessionBriefing } from "./bridge.ts"

export type Turn = {
  id: number
  role: "user" | "assistant"
  text: string
  at: number
}

export type EngineDeps = {
  config: VoiceConfig
  providers: ProviderDeps
  transcribe: (pcm: Buffer, deps: ProviderDeps) => Promise<string>
  chat: (messages: ChatMessage[], tools: ToolSpec[], deps: ProviderDeps) => Promise<{ text: string; toolCalls: ChatToolCall[] }>
  synthesize: (text: string, deps: ProviderDeps) => Promise<AudioClip>
  play: (clip: AudioClip, deps: ProviderDeps) => Promise<void>
  /** Optional clip post-processing, e.g. applying output volume. */
  volume?: (clip: AudioClip) => AudioClip
  /** Delegate an instruction to the real OpenCode session and wait for its answer. */
  askOpencode: (instruction: string, signal: AbortSignal) => Promise<string>
  /**
   * What the session is about, read from its history. Re-read on each turn so a
   * call picks up anything the user typed in the normal prompt.
   */
  briefing?: () => SessionBriefing | undefined
  /** Push text into the real composer instead of sending it. */
  insertIntoComposer?: (text: string) => void
  emitState: (state: OrbState) => void
  /** Whether a delegated instruction is running in the real session. */
  emitWorking?: (working: boolean) => void
  emitLevel?: (level: number) => void
  emitTurn?: (turn: Turn) => void
  now?: () => number
  log?: (message: string, level?: "debug" | "info" | "warn" | "error") => void
}

export const ASK_OPENCODE_TOOL: ToolSpec = {
  name: "ask_opencode",
  description:
    "Hand a task to the real OpenCode coding session in this repository and get its answer back. Use it for anything that needs files, the shell, tests, builds, or code changes. The instruction must be self-contained: the coding agent cannot hear the conversation.",
  parameters: {
    type: "object",
    properties: {
      instruction: {
        type: "string",
        description:
          "A complete, imperative instruction for the coding agent, including file names, intent, and constraints.",
      },
      expect_answer: {
        type: "boolean",
        description: "True when the user asked a question and wants an answer spoken back.",
      },
    },
    required: ["instruction"],
    additionalProperties: false,
  },
}

export class VoiceEngine {
  private readonly deps: EngineDeps
  private readonly turns: Turn[] = []
  private abort?: AbortController
  private muted = false
  private busy = false
  private counter = 0
  private state: OrbState = "idle"

  constructor(deps: EngineDeps) {
    this.deps = deps
  }

  get config() {
    return this.deps.config
  }

  get currentState() {
    return this.state
  }

  get isMuted() {
    return this.muted
  }

  get history() {
    return this.turns.slice()
  }

  /** Wipe conversation context; the session itself is untouched. */
  reset() {
    this.turns.length = 0
  }

  setState(state: OrbState) {
    if (this.state === state) return
    this.state = state
    this.deps.emitState(state)
  }

  toggleMute() {
    this.muted = !this.muted
    this.deps.log?.(`microphone ${this.muted ? "muted" : "unmuted"}`)
    this.setState(this.muted ? "muted" : "idle")
    return this.muted
  }

  /** Resume listening after an answer, when auto-listen is on. */
  finishTurn() {
    if (this.muted) {
      this.setState("muted")
      return
    }
    if (this.config.input.mode === "push-to-talk") {
      this.setState("idle")
      return
    }
    this.setState(this.config.behavior.autoListen ? "listening" : "idle")
  }

  /** Record a user-visible turn and trim history to the configured window. */
  private remember(role: "user" | "assistant", text: string) {
    const turn: Turn = { id: ++this.counter, role, text, at: this.deps.now?.() ?? Date.now() }
    this.turns.push(turn)
    this.deps.emitTurn?.(turn)
    const limit = Math.max(0, this.deps.config.behavior.historyTurns) * 2
    if (this.turns.length > limit) this.turns.splice(0, this.turns.length - limit)
    return turn
  }

  /**
   * True while a delegated instruction is still running in the real session.
   * The call stays interruptible the whole time: "on it" is not a lockout, so
   * the user can keep talking, give another instruction, or change their mind.
   */
  get working() {
    return this.busy
  }

  /** Called by the recorder when one utterance is complete. */
  async handleUtterance(pcm: Buffer, sampleRate: number) {
    if (this.muted) {
      this.deps.log?.("utterance ignored: muted", "debug")
      return
    }
    this.setState("thinking")
    try {
      const text = (
        await this.deps.transcribe(pcm, {
          ...this.deps.providers,
          signal: (this.abort ??= new AbortController()).signal,
        })
      ).trim()
      if (!text) {
        this.deps.log?.("empty transcription; ignoring", "debug")
        this.setState(this.muted ? "muted" : "idle")
        return
      }
      this.deps.log?.(`heard: ${text}`, "debug")
      this.remember("user", text)
      await this.respond(text)
      this.finishTurn()
    } catch (error) {
      this.report(error)
    }
  }

  /** Called by the composer box when the user types into the voice stage. */
  async handleTypedText(text: string) {
    const clean = text.trim()
    if (!clean) return
    if (this.config.mode === "direct" && this.deps.insertIntoComposer) {
      this.remember("user", clean)
      this.deps.insertIntoComposer(clean)
      return
    }
    this.remember("user", clean)
    this.setState("thinking")
    try {
      await this.respond(clean)
      this.finishTurn()
    } catch (error) {
      this.report(error)
    }
  }

  private conversation(): ChatMessage[] {
    const messages: ChatMessage[] = [
      { role: "system", content: this.config.llm.systemPrompt + briefingPrompt(this.deps.briefing?.()) },
    ]
    for (const turn of this.turns) {
      if (turn.role === "user") messages.push({ role: "user", content: turn.text })
      else messages.push({ role: "assistant", content: turn.text })
    }
    return messages
  }

  private async respond(input: string) {
    if (this.config.mode === "direct") {
      const answer = await this.delegate(this.abort?.signal ?? new AbortController().signal, input)
      await this.say(answer)
      return
    }

    const controller = (this.abort = new AbortController())
    const tools = this.config.llm.delegate ? [ASK_OPENCODE_TOOL] : []
    const result = await this.deps.chat(this.conversation(), tools, {
      ...this.deps.providers,
      signal: controller.signal,
    })

    if (result.toolCalls.length > 0) {
      const call = result.toolCalls[0]
      let instruction = input
      let expectAnswer = false
      try {
        const parsed = JSON.parse(call.arguments || "{}") as { instruction?: string; expect_answer?: boolean }
        if (parsed.instruction && String(parsed.instruction).trim()) instruction = String(parsed.instruction)
        expectAnswer = parsed.expect_answer === true || /[?]/.test(input)
      } catch (error) {
        this.deps.log?.(`tool arguments were not JSON: ${String(error)}`, "warn")
      }
      this.deps.log?.(`delegating to opencode: ${instruction}`, "debug")
      if (this.config.behavior.acknowledge) {
        await this.say(result.text || this.busy ? "On it." : "On it.")
      } else if (result.text) {
        await this.say(result.text)
      }
      const answer = await this.delegate(controller.signal, instruction, expectAnswer)
      if (answer) await this.say(answer)
      return
    }

    const spoken = result.text || (await this.delegate(controller.signal, input))
    await this.say(spoken)
  }

  private async delegate(signal: AbortSignal, instruction: string, expectAnswer = true) {
    if (this.busy) this.deps.log?.("a delegation is already running; this one joins it", "debug")
    this.busy = true
    this.deps.emitWorking?.(true)
    try {
      const answer = await this.deps.askOpencode(instruction, signal)
      return answer.trim()
    } finally {
      this.busy = false
      this.deps.emitWorking?.(false)
    }
  }

  /** Synthesize and play, chunked for the provider's per-request cap. */
  async say(text: string) {
    const clean = text.trim()
    if (!clean) return
    this.remember("assistant", clean)
    if (!this.config.behavior.speakReplies) {
      this.setState(this.muted ? "muted" : "idle")
      return
    }
    this.setState("speaking")
    try {
      for (const chunk of speechChunks(clean, this.config)) {
        const controller = (this.abort = new AbortController())
        const clip = await this.deps.synthesize(chunk, { ...this.deps.providers, signal: controller.signal })
        await this.deps.play(this.deps.volume?.(clip) ?? clip, { ...this.deps.providers, signal: controller.signal })
      }
    } catch (error) {
      this.report(error)
      return
    }
    this.finishTurn()
  }

  /** Speak text without adding it to the conversation, e.g. a status line. */
  async announce(text: string) {
    if (!this.config.behavior.speakReplies) return
    this.setState("speaking")
    try {
      for (const chunk of speechChunks(text, this.config)) {
        const controller = (this.abort = new AbortController())
        const clip = await this.deps.synthesize(chunk, { ...this.deps.providers, signal: controller.signal })
        await this.deps.play(this.deps.volume?.(clip) ?? clip, {
          ...this.deps.providers,
          signal: controller.signal,
        })
      }
    } catch (error) {
      this.report(error)
      return
    }
    this.setState(this.muted ? "muted" : "idle")
  }

  /** Stop whatever is in flight. Safe to call from any state. */
  stop() {
    this.abort?.abort()
    this.abort = undefined
    this.setState(this.muted ? "muted" : "idle")
  }

  private report(error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    this.deps.log?.(message, "error")
    this.setState("error")
    setTimeout(() => {
      if (this.state === "error") this.setState(this.muted ? "muted" : "idle")
    }, 2500).unref?.()
  }
}

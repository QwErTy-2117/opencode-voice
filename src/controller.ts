// Runtime controller: the one object the UI and the commands talk to.
// It owns configuration, the call lifecycle, the microphone, and the engine.

import { createSignal, type Accessor } from "solid-js"
import { Microphone, playerCommand } from "./io.ts"
import { SileroVad, detectSilero, SILERO_FRAME_SAMPLES, SILERO_SAMPLE_RATE, Vad, type VadEvent } from "./vad.ts"
import { VoiceEngine, type Turn } from "./engine.ts"
import { createRealtimeSession, type RealtimeSession } from "./realtime.ts"
import { chat, speechChunks, speakable, playClip, synthesize, transcribe, type AudioClip, type ProviderDeps } from "./providers.ts"
import { applyGain, bandLevels } from "./audio.ts"
import { askOpencode, briefSession, briefingPrompt, type SessionBriefing } from "./bridge.ts"
import { changedFrom, normalizeConfig, resolveConfig, type ConfigLayer, type VoiceConfig } from "./config.ts"
import type { OpenCodeClient } from "@opencode/client"
import type { OrbState } from "./orb.ts"

export type ControllerInput = {
  client: OpenCodeClient
  directory: string | undefined
  options: Record<string, unknown>
  storage: {
    get: () => Partial<VoiceConfig> | undefined
    set: (value: Partial<VoiceConfig>) => Promise<void>
    clear: () => Promise<void>
  }
  configFile: unknown
  log: (message: string, level?: "debug" | "info" | "warn" | "error") => void
  currentSessionID: () => string | undefined
  /** Subscribe to a server event; returns an unsubscribe function. */
  onEvent: (type: "session.text.ended", handler: (event: { data: { sessionID: string; text?: string } }) => void) => () => void
  onStateChange?: (state: OrbState) => void
}

export type Controller = ReturnType<typeof createVoiceController>

export function createVoiceController(input: ControllerInput) {
  const layer: ConfigLayer = {
    file: input.configFile,
    options: input.options,
    settings: (() => {
      const value = input.storage.get()
      return value && typeof value === "object" && Object.keys(value).length >= 5 ? undefined : value
    })(),
  }
  // The layers the durable store sits on top of. Settings are persisted as a
  // diff from these, never as a full snapshot.
  const baseLayer: ConfigLayer = { file: input.configFile, options: input.options, env: process.env }
  // A stale full snapshot from an older build would still shadow the file; the
  // store only ever holds diffs now, and `changedFrom` prunes the rest.
  const stored = input.storage.get()
  if (stored && typeof stored === "object" && Object.keys(stored).length >= 5) {
    // Migrating from the old full-snapshot store: dropping it lets voice.json
    // and the environment take effect again. Only real overrides are re-saved.
    void input.storage.clear()
  }
  const initial = resolveConfig(layer)
  for (const warning of initial.warnings) input.log(warning, "warn")

  const config = initial.config
  const [state, setState] = createSignal<OrbState>("idle")
  const [level, setLevel] = createSignal(0)
  /** Per-band energy for the meter, updated with every captured frame. */
  const [bands, setBands] = createSignal<number[]>([])
  const [turns, setTurns] = createSignal<Turn[]>([])
  const [callActive, setCallActive] = createSignal(false)
  const [recording, setRecording] = createSignal(false)
  const [muted, setMuted] = createSignal(false)
  const [pttActive, setPttActive] = createSignal(false)
  const [status, setStatus] = createSignal("")
  /** True while a delegated instruction runs in the real session. */
  const [working, setWorking] = createSignal(false)
  const [sources, setSources] = createSignal(initial.sources)
  const [warnings, setWarnings] = createSignal(initial.warnings)
  /** The session this call belongs to. A call never follows the user across sessions. */
  const [session, setSession] = createSignal(input.currentSessionID())

  let configState = config
  let engine: VoiceEngine | undefined
  let microphone: Microphone | undefined
  let vad: Vad | undefined
  let realtime: RealtimeSession | undefined
  let silero: SileroVad | undefined
  /** What the session is about, refreshed when the call opens and after prompt use. */
  let briefing: SessionBriefing | undefined
  let assistantBuffer = ""
  let realtimeUserBuffer = ""
  let realtimeAssistantBuffer = ""
  let disposed = false
  const abort = new AbortController()
  /** Only speech is cancelled by `stop()`; a call stays open. */
  let speechAbort = new AbortController()

  const deps: ProviderDeps = {
    fetch: (url, init) => fetch(url, init),
    env: process.env,
  }

  function applyState(next: OrbState) {
    setState(next)
    input.onStateChange?.(next)
  }

  function updateConfig(next: VoiceConfig, persist = true) {
    configState = normalizeConfig(next, (warning) => input.log(warning, "warn"))
    if (persist) {
      const base = resolveConfig(baseLayer).config
      void input.storage.set(changedFrom(configState, base) as VoiceConfig)
    }
    setSources(["defaults", "config file", "plugin options", "environment", "in-TUI settings"])
    engine?.stop()
    engine = undefined
  }

  function buildEngine() {
    const config = configState
    engine = new VoiceEngine({
      config,
      providers: deps,
      transcribe: (pcm, providerDeps) =>
        transcribe({ pcm, sampleRate: config.input.sampleRate, config }, { ...providerDeps, timeoutMs: config.stt.timeoutMs }),
      chat: (messages, tools, providerDeps) =>
        chat({ messages, tools, config }, { ...providerDeps, timeoutMs: config.llm.timeoutMs }),
      synthesize: (text, providerDeps) =>
        synthesize({ text, config }, { ...providerDeps, timeoutMs: config.tts.timeoutMs }),
      play: (clip, providerDeps) => playClip(clip, config, { ...providerDeps, env: process.env }),
      volume: (clip) => applyVolume(clip, config.output.volume),
      askOpencode: (instruction, signal) => ask(instruction, signal),
      briefing: () => briefing,
      emitState: applyState,
      emitWorking: (working) => setWorking(working),
      emitTurn: () => setTurns(engine?.history ?? []),
      log: input.log,
    })
    return engine
  }

  function ensureEngine() {
    return engine ?? buildEngine()
  }

  /**
   * Read the session's history into a briefing the planner can use. Called when
   * a call opens and after the normal prompt finishes, so chatting outside a
   * call updates what the voice agent knows.
   */
  async function refreshBriefing() {
    const sessionID = session()
    if (!sessionID) return undefined
    try {
      return await briefSession({
        client: input.client,
        sessionID,
        signal: abort.signal,
        log: input.log,
      })
    } catch (error) {
      input.log(`could not brief the session: ${error instanceof Error ? error.message : String(error)}`, "debug")
      return undefined
    }
  }

  async function ask(instruction: string, signal: AbortSignal) {
    const sessionID = session()
    if (!sessionID) throw new Error("No session open. Start a session before calling.")
    setStatus("the agent is working…")
    try {
      return await askOpencode({
        client: input.client,
        sessionID,
        instruction,
        signal,
        log: input.log,
      })
    } finally {
      setStatus("")
    }
  }

  async function speak(text: string) {
    if (!configState.behavior.speakReplies) return
    const clean = speakable(text)
    if (!clean) return
    speechAbort.abort()
    speechAbort = new AbortController()
    applyState("speaking")
    try {
      for (const chunk of speechChunks(clean, configState)) {
        if (speechAbort.signal.aborted) return
        const clip: AudioClip = await synthesize(
          { text: chunk, config: configState },
          { ...deps, signal: speechAbort.signal, timeoutMs: configState.tts.timeoutMs },
        )
        await playClip(applyVolume(clip, configState.output.volume), configState, {
          ...deps,
          signal: speechAbort.signal,
        })
      }
    } catch (error) {
      if (speechAbort.signal.aborted) {
        applyState(muted() ? "muted" : callActive() ? "listening" : "idle")
        return
      }
      fail(error)
      return
    }
    applyState(muted() ? "muted" : callActive() ? "listening" : "idle")
  }

  function applyVolume(clip: AudioClip, volume: number) {
    if (volume >= 1 || clip.format !== "wav") return clip
    // Scale only the sample data, after the 44-byte header.
    if (clip.data.length <= 44) return clip
    const header = clip.data.subarray(0, 44)
    const body = applyGain(clip.data.subarray(44), volume)
    return { ...clip, data: Buffer.concat([header, body]) }
  }

  /** Cancel speech without ending the call. */
  function stopSpeech() {
    speechAbort.abort()
    speechAbort = new AbortController()
    engine?.stop()
    realtime?.interrupt()
    if (callActive()) applyState(muted() ? "muted" : "listening")
  }

  /** A short two-note cue, so listening has an audible start. */
  async function chime() {
    if (!configState.output.chime) return
    try {
      const sampleRate = 24000
      const note = (frequency: number, ms: number) => {
        const samples = Math.round((sampleRate * ms) / 1000)
        const pcm = Buffer.alloc(samples * 2)
        for (let index = 0; index < samples; index++) {
          const envelope = Math.min(1, index / 200) * Math.min(1, (samples - index) / 400)
          const value = Math.sin((index / sampleRate) * 2 * Math.PI * frequency) * 0.18 * envelope
          pcm.writeInt16LE(Math.round(value * 32767), index * 2)
        }
        return pcm
      }
      const { pcmToWav } = await import("./audio.ts")
      const pcm = Buffer.concat([note(660, 70), note(990, 90)])
      await playClip({ data: pcmToWav(pcm, { sampleRate, channels: 1 }), format: "wav" }, configState, deps)
    } catch (error) {
      input.log(`chime failed: ${error instanceof Error ? error.message : String(error)}`, "debug")
    }
  }

  function fail(error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    input.log(message, "error")
    setStatus(shortStatus(message))
    applyState("error")
    setTimeout(() => {
      if (disposed) return
      if (state() === "error") applyState(muted() ? "muted" : callActive() ? "listening" : "idle")
    }, 4000).unref?.()
  }

  function shortStatus(message: string) {
    const clean = message.replace(/\s+/g, " ").trim()
    return clean.length > 72 ? `${clean.slice(0, 71)}…` : clean
  }

  // ------------------------------------------------------------- microphone

  function startCapture() {
    if (realtime) {
      // Realtime sessions own their own turn detection; stream frames straight in.
      microphone?.stop()
      ensureMicrophone((frame) => realtime?.sendAudio(frame))
      microphone?.start()
      setRecording(true)
      return
    }
    const backend = resolveVadBackend()
    vad = new Vad(configState.input.vad)

    if (backend.kind === "silero") {
      silero = backend.session
      ensureSileroCapture(backend.session)
      microphone?.start()
      setRecording(true)
      return
    }

    ensureMicrophone((frame) => {
      // The recorder can deliver one last frame after `stopCapture()` clears
      // `vad`; ignore it instead of crashing on a null VAD.
      const detector = vad
      if (!detector) return
      if (muted()) {
        setLevel(0)
        return
      }
      const level = measure(frame)
      setBands(bandLevels(frame, 9))
      // Barge-in: speaking, and the room is loud enough to be a voice. Stop
      // playback immediately so the user is not talking over the agent.
      if (
        configState.output.bargeIn &&
        state() === "speaking" &&
        level >= configState.input.vad.threshold * 2.5
      ) {
        stopSpeech()
        detector.reset()
      }
      if (configState.input.mode === "push-to-talk") {
        // Push-to-talk captures only between the two presses; `pushToTalk`
        // decides when to start and flush. Still reflect the level for the orb.
        if (pttActive()) for (const event of detector.push(frame, level >= configState.input.vad.threshold)) collect(event)
        setLevel(Math.min(1, level * 6))
        return
      }
      // Half duplex applies to the *speaker*, not to a working agent: while the
      // coding agent runs, the user may keep talking and give another
      // instruction. Only the model's own speech is muted out.
      if (state() === "speaking") {
        detector.reset()
        setLevel(Math.min(1, level * 6))
        return
      }
      for (const event of detector.push(frame, level >= configState.input.vad.threshold)) collect(event)
      setLevel(Math.min(1, level * 6))
    })
    microphone?.start()
    setRecording(true)
  }

  /** Choose the VAD backend once per call: Silero when usable, otherwise the RMS gate. */
  function resolveVadBackend(): { kind: "silero"; session: SileroVad } | { kind: "rms"; reason?: string } {
    if (configState.input.vad.backend === "rms") return { kind: "rms" }
    const status = detectSilero()
    if (!status.ok) {
      input.log(`silero unavailable, using the RMS gate: ${status.reason}`, "warn")
      return { kind: "rms", reason: status.reason }
    }
    const session = new SileroVad(status.script, status.python)
    if (!session.running) {
      input.log(`silero sidecar failed to start, using the RMS gate: ${session.reason}`, "warn")
      return { kind: "rms", reason: session.reason }
    }
    return { kind: "silero", session }
  }

  /**
   * Silero capture. The recorder emits 20 ms frames, but the model wants 64 ms
   * chunks, so frames are grouped into exactly the chunk that gets scored and
   * the same chunk is what the segmentation state machine sees. Scores resolve
   * in order, one at a time, so a chunk is never classified by a neighbour's
   * probability (which used to clip the first word off an utterance).
   */
  function ensureSileroCapture(session: SileroVad) {
    const bytes = SILERO_FRAME_SAMPLES * 2
    const chunkMs = (SILERO_FRAME_SAMPLES / SILERO_SAMPLE_RATE) * 1000
    let pending: Buffer[] = []
    let pendingBytes = 0
    let queued: Buffer[] = []
    let busy = false

    const drain = () => {
      if (busy) return
      const next = queued.shift()
      if (!next) return
      busy = true
      session
        .score(next)
        .then((probability) => {
          const detector = vad
          if (!detector || muted()) return
          const isSpeech = probability >= configState.input.vad.probability
          for (const event of detector.push(next, isSpeech, chunkMs)) collect(event)
        })
        .catch(() => undefined)
        .finally(() => {
          busy = false
          drain()
        })
    }

    ensureMicrophone((frame) => {
      const detector = vad
      if (!detector) return
      if (muted()) {
        setLevel(0)
        pending = []
        pendingBytes = 0
        queued = []
        return
      }
      const level = measure(frame)
      setBands(bandLevels(frame, 9))
      // Barge-in still uses the cheap RMS gate: it needs to be immediate, and
      // talking over playback is a louder signal than Silero needs to resolve.
      if (
        configState.output.bargeIn &&
        state() === "speaking" &&
        level >= configState.input.vad.threshold * 2.5
      ) {
        stopSpeech()
        detector.reset()
        queued = []
      }
      // Mute only the model's own playback; a working agent does not stop the
      // user from talking.
      const halfDuplex = state() === "speaking"
      if (halfDuplex) {
        detector.reset()
        pending = []
        pendingBytes = 0
        queued = []
        setLevel(Math.min(1, level * 6))
        return
      }
      if (configState.input.mode === "push-to-talk" && !pttActive()) {
        setLevel(Math.min(1, level * 6))
        return
      }

      setLevel(Math.min(1, level * 6))
      pending.push(frame)
      pendingBytes += frame.length
      if (pendingBytes < bytes) return
      const joined = Buffer.concat(pending)
      queued.push(joined.subarray(0, bytes))
      pending = [joined.subarray(bytes)]
      pendingBytes = joined.length - bytes
      drain()
    })
  }

  function collect(event: VadEvent) {
    if (event.type === "speech-start") {
      applyState("listening")
      setStatus("hearing you…")
    }
    if (event.type === "discarded") setLevel(0)
    if (event.type === "speech-end") {
      setLevel(0)
      setStatus("transcribing…")
      void ensureEngine()
        .handleUtterance(event.pcm, configState.input.sampleRate)
        .finally(() => setStatus(""))
    }
  }

  function measure(frame: Buffer) {
    // Local import-free RMS from the shared helper, kept small for the animation.
    let sum = 0
    const samples = Math.floor(frame.length / 2)
    for (let index = 0; index < samples; index++) {
      const value = frame.readInt16LE(index * 2) / 32768
      sum += value * value
    }
    return Math.sqrt(sum / Math.max(1, samples))
  }

  function ensureMicrophone(onFrame: (frame: Buffer) => void) {
    if (microphone?.running) {
      microphone.stop()
    }
    microphone = new Microphone(configState, {
      onFrame,
      onError: (error) => fail(error),
      onExit: () => setRecording(false),
    })
  }

  function stopCapture() {
    microphone?.stop()
    microphone = undefined
    silero?.close()
    silero = undefined
    vad = undefined
    setRecording(false)
    setLevel(0)
    setBands([])
  }

  // ------------------------------------------------------------- call control

  async function startCall() {
    if (callActive()) return
    setSession(input.currentSessionID())
    applyState("connecting")
    setStatus("reading the session…")
    briefing = await refreshBriefing()
    setCallActive(true)
    setTurns([])
    assistantBuffer = ""
    engine = buildEngine()
    try {
      if (configState.realtime.provider !== "none") {
        realtime = createRealtimeSession({
          config: configState,
          instructions: configState.llm.systemPrompt,
          tools: [],
          emit: (event) => handleRealtimeEvent(event),
        })
        await realtime.connect(abort.signal)
        setStatus("live")
      } else {
        setStatus("")
      }
      startCapture()
      void chime()
      applyState(muted() ? "muted" : "listening")
    } catch (error) {
      setCallActive(false)
      stopCapture()
      fail(error)
      return
    }
    watchSession()
  }

  async function endCall() {
    realtime?.close().catch(() => undefined)
    realtime = undefined
    stopCapture()
    engine?.stop()
    engine = undefined
    unwatch?.()
    unwatch = undefined
    assistantBuffer = ""
    setCallActive(false)
    setStatus("")
    applyState("idle")
    setSession(input.currentSessionID())
  }

  async function hangup() {
    await endCall()
  }

  /**
   * Follow the session the TUI is showing. When the user switches tabs, a call
   * opened in another session must not stay open here: end it and clear the
   * stage. This is what keeps one call per session.
   */
  function followSession(sessionID: string | undefined) {
    if (!callActive()) {
      if (session() !== sessionID) setSession(sessionID)
      return
    }
    if (sessionID === session()) return
    void endCall()
  }

  function toggleMute() {
    const next = !muted()
    setMuted(next)
    if (!next) vad?.reset()
    // Leave no stale status behind: muting silences the mic, so "hearing you…"
    // or "transcribing…" must not keep showing.
    setStatus("")
    applyState(next ? "muted" : callActive() ? "listening" : "idle")
    return next
  }

  /** Push-to-talk: while pressed, capture; on release, submit. Implemented as a toggle. */
  async function pushToTalk(active: boolean) {
    if (!callActive()) return
    if (realtime) {
      if (active) setRecording(true)
      return
    }
    if (active) {
      setPttActive(true)
      setRecording(true)
      vad?.reset()
      applyState("listening")
      setStatus("listening — release to send…")
      return
    }
    setPttActive(false)
    setRecording(false)
    setStatus("transcribing…")
    const events = vad?.flush() ?? []
    for (const event of events) {
      if (event.type === "speech-end") {
        await ensureEngine().handleUtterance(event.pcm, configState.input.sampleRate)
      }
    }
    setStatus("")
  }

  /** Typed text always goes to the *real* agent, then the answer is spoken. */
  async function sendTyped(text: string) {
    const clean = text.trim()
    if (!clean) return
    applyState("thinking")
    try {
      const answer = await ask(clean, abort.signal)
      setTurns((current) => [
        ...current,
        { id: current.length + 1, role: "user", text: clean, at: Date.now() },
        ...(answer ? [{ id: current.length + 2, role: "assistant" as const, text: answer, at: Date.now() }] : []),
      ])
      if (answer) await speak(answer)
      else applyState(callActive() ? "listening" : "idle")
    } catch (error) {
      fail(error)
    }
  }

  // --------------------------------------------------------- session watching

  let unwatch: (() => void) | undefined
  function watchSession() {
    // Speak assistant replies that the user triggered from the normal prompt
    // while the call is open. The TUI already owns rendering; this only listens.
    unwatch?.()
    const sessionID = session()
    if (!sessionID) return
    unwatch = input.onEvent("session.text.ended", (event) => {
      if (!callActive()) return
      if (event.data.sessionID !== sessionID) return
      if (!configState.behavior.speakOnComplete) return
      assistantBuffer = event.data.text?.trim() ?? ""
      if (!assistantBuffer) return
      // A reply typed by the user should be heard; a delegated one is already
      // spoken by the engine, which tracks its own turns.
      void speak(assistantBuffer)
    })
  }

  function handleRealtimeEvent(event: import("./realtime.ts").RealtimeEvent) {
    switch (event.type) {
      case "ready":
        setStatus("live")
        break
      case "speech-started":
        applyState("listening")
        break
      case "speech-stopped":
        applyState("thinking")
        break
      case "transcript":
        if (!event.text) break
        if (event.role === "user") realtimeUserBuffer = event.final ? "" : realtimeUserBuffer + event.text
        else realtimeAssistantBuffer = event.final ? event.text : realtimeAssistantBuffer + event.text
        if (event.final && event.text.trim()) {
          const text = event.text.trim()
          setTurns((current) => [
            ...current,
            { id: current.length + 1, role: event.role, text, at: Date.now() },
          ])
        }
        break
      case "response-started":
        applyState("speaking")
        break
      case "response-ended":
        applyState(muted() ? "muted" : "listening")
        break
      case "tool-call":
        void handleRealtimeTool(event.id, event.name, event.arguments)
        break
      case "error":
        fail(new Error(event.message))
        break
      case "closed":
        if (callActive()) {
          setStatus("connection closed")
          void endCall()
        }
        break
    }
  }

  async function handleRealtimeTool(callID: string, name: string, args: string) {
    if (name !== "ask_opencode") return
    let instruction = ""
    try {
      const parsed = JSON.parse(args || "{}") as { instruction?: string }
      instruction = String(parsed.instruction ?? "")
    } catch {
      instruction = args
    }
    if (!instruction) return
    try {
      const answer = await ask(instruction, abort.signal)
      realtime?.sendToolResult(callID, answer || "Done.")
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      realtime?.sendToolResult(callID, `Failed: ${message}`)
    }
  }

  // -------------------------------------------------------------- lifecycle

  function dispose() {
    disposed = true
    abort.abort()
    realtime?.close().catch(() => undefined)
    realtime = undefined
    stopCapture()
    unwatch?.()
    unwatch = undefined
    engine?.stop()
    engine = undefined
  }

  async function reload() {
    const resolved = resolveConfig({
      file: input.configFile,
      options: input.options,
      settings: (() => {
      const value = input.storage.get()
      return value && typeof value === "object" && Object.keys(value).length >= 5 ? undefined : value
    })(),
    })
    setSources(resolved.sources)
    setWarnings(resolved.warnings)
    updateConfig(resolved.config, false)
  }

  async function reset() {
    await input.storage.clear()
    await reload()
  }

  return {
    // reactive reads
    state,
    level,
    /** True while a delegated instruction is running in the session. */
    working,
    /** Per-band microphone energy, for the meter. */
    bands,
    turns,
    callActive,
    recording,
    muted,
    status,
    sources,
    warnings,
    /** The session this call is bound to; undefined when idle. */
    session,
    get config(): VoiceConfig {
      return configState
    },
    // configuration
    updateConfig,
    reload,
    reset,
    /** Re-read what the session is about; also called when the prompt is used. */
    refreshBriefing,
    // call lifecycle
    startCall,
    endCall,
    hangup,
    followSession,
    toggleMute,
    pushToTalk,
    /** In push-to-talk mode, toggle capture without needing key-up events. */
    togglePushToTalk: () => pushToTalk(!pttActive()),
    sendTyped,
    speak,
    stop: stopSpeech,
    chime,
    // diagnostics
    describe: () => ({
      state: state(),
      session: session(),
      directory: input.directory,
      config: configState,
      sources: sources(),
    }),
    playerCommand: (file: string) => playerCommand(configState, file),
    dispose,
  }
}

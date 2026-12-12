# Architecture

Two layers, deliberately separated: a **voice frontend** that hears and speaks, and a **delegation
bridge** to the real coding agent. The TUI owns the microphone; the OpenCode server owns the work.

```
src/
├── tui.tsx         TUI entry: slots, commands, keybinds, storage
├── stage.tsx       The call capsule: meter, state, captions, mute/close
├── settings.tsx    /voice-settings, /voice-setup, /voice-doctor dialogs
├── controller.ts   Runtime controller: config, capture, call lifecycle
├── engine.ts       Conversation state machine (pure, injectable)
├── orb.ts          Orb math for the preview (pure)
├── vad.ts          Voice activity: Silero sidecar + RMS gate, shared segmenter
├── audio.ts        WAV, PCM, RMS, resampling (pure)
├── providers.ts    STT / chat / TTS adapters
├── realtime.ts     Speech-to-speech sessions
├── bridge.ts       Session prompt + wait + answer extraction
├── config.ts       Layered config, defaults, validation
├── presets.ts      Ready-made provider stacks
├── rpc.ts          Typed contract for other plugins
└── index.ts        Server part: exposes the contract

scripts/
└── silero_vad.py   Silero VAD sidecar (onnxruntime, length-prefixed stdin/stdout)

models/
└── silero_vad.onnx Silero v5 weights, 16 kHz
```

## Data flow

```text
Microphone ──PCM16LE 20 ms frames──▶ Vad (silero | rms)
                                      │ speech-end
                                      ▼
                         transcribe(pcm)  ──▶  text
                                                  │
                                                  ▼
                            VoiceEngine.handleUtterance
                                   │              │
                     conversation │              │ tool call
                                  ▼              ▼
                            chat(messages)   askOpencode(instruction)
                                  │              │ session.prompt
                                  │              │ wait for idle
                                  │              ▼
                                  │        assistant prose
                                  ▼              │
                                   speak(text) ◀─┘
                                        │
                                   speechChunks
                                        ▼
                                  synthesize(chunk) ──▶ audio clip
                                        ▼
                                    playClip(file)
```

Everything left of the terminal is pure or injectable, which is why the test suite covers the orb,
the audio maths, config precedence, provider wire formats, presets, and the whole engine without a
microphone, network, or key.

## Why the engine is separate

`VoiceEngine` takes every side effect as a function: `transcribe`, `chat`, `synthesize`, `play`,
`askOpencode`, `emitState`, `emitTurn`. Tests pass stubs and assert on the conversation, the state
transitions, and what was spoken. The controller supplies the real implementations.

This is also where the "two assistants" problem is solved:

- The planner has a strict instruction to keep answers short, delegate work, and never invent
  progress.
- Delegation runs through `ask_opencode`, which waits for the session to actually finish and returns
  the assistant's own prose.
- If the planner returns text *and* a tool call, the text is spoken first as an acknowledgement, then
  the real answer.

## Config precedence

```
defaults → config file → plugin options → environment → in-TUI settings
```

`merge` is a deep merge where arrays and primitives replace and `undefined` never erases.
`normalizeConfig` clamps ranges, rejects unknown enum values with a warning, and fills provider
default URLs. Nothing in the runtime throws because of a bad field.

Settings set in `/voice-settings` are stored in the plugin's durable store
(`context.storage.store`) and applied last, so the UI is always the source of truth.

## The TUI surface

- **`session.composer.top`** holds the thin capsule, only while this session owns the call. The slot
  publishes its `sessionID`; the plugin follows it, so switching tabs ends the call left behind and
  the capsule never appears in a session that did not start it.
- **`session.panel`** renders the same capsule fullscreen when `ui.position` is `panel`, using
  `context.ui.panel.open`.
- **`prompt.footer.status`** adds `voice <state>` while a call is open.
- **Keymap layer** registers `ctrl+v`, `alt+m`, `escape`, and the `opencode-voice.*` commands, with
  `/voice`-style slash commands attached.

Commands use `context.keymap.layer`, which is reactive: `enabled` closures read signals, so a command
is only offered when it applies (mute only during a call, for example).

## Delegation details

`askOpencode` (in `bridge.ts`):

1. Reads the messages before the prompt so it can tell new text apart.
2. Sends the instruction with `client.session.prompt`.
3. Waits via `client.experimental.session.wait` when available; otherwise polls
   `client.session.active` until the session leaves `running`.
4. Reads messages again and returns assistant prose that appeared after the prompt, falling back to
   the last assistant message.

The pure helpers `messageText`, `latestAssistantText`, and `lastAssistantAfter` are tested directly.

## The server part

The plugin is TUI-first: there is no microphone on the server, so the call cannot run there. The
server part only registers a typed RPC (`src/rpc.ts`) so other plugins and clients can read status.
`Plugin.define` gives both parts the id `opencode-voice`.

## Testing

```bash
npm test          # node --test with type stripping
npm run typecheck # tsc --noEmit
```

66 tests, grouped by module:

| File | Covers |
| --- | --- |
| `test/core.test.ts` | orb geometry and states, WAV/RMS/resample, the VAD segmenter with both backends, chunking, config precedence and validation, provider wire formats, speakable text, presets, bridge extraction |
| `test/engine.test.ts` | utterance lifecycle, tool delegation, direct mode, mute, auto-listen, history bounds, chunking, error surfacing |

No network, no audio device, no API key.

## Extending

- **New STT/TTS/LLM vendor:** add a branch in `src/providers.ts`, add the id to `config.ts`, add a
  preset, add a stub-`fetch` test.
- **New realtime vendor:** implement `RealtimeSession` in `src/realtime.ts` if the envelope is not
  OpenAI-compatible, and add it to `createRealtimeSession`.
- **New orb style:** add a case in `intensityAt` in `src/orb.ts` and an entry in `ORB_STYLES`.
- **New meter state:** add a case to `Meter` and `StatusGlyph` in `src/stage.tsx`.

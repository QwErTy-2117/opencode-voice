# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Session awareness.** A call opened in a session that already has history is briefed from it: the
  session title, the last few requests typed in the prompt, the coding agent's recent answers, and
  the files involved. The briefing goes into the voice planner's system prompt and is refreshed when
  the call opens and whenever the normal prompt produces a reply, so chatting outside a call is not
  forgotten.
- **Talk while the agent works.** Delegating to the coding agent no longer closes the microphone:
  only the agent's own speech is gated out, so another instruction mid-run works. The capsule shows
  "agent working, keep talking" while a delegation runs.
- **Silero VAD** for voice activity detection, on by default. The plugin ships the v5 ONNX weights
  (`models/silero_vad.onnx`) and scores 64 ms chunks in a small Python sidecar
  (`scripts/silero_vad.py`) over a length-prefixed stdio protocol, about 0.3 ms per chunk. It tells a
  quiet voice apart from a fan, a keyboard, or a noisy room, which the old RMS gate could not.
- `input.vad.backend` (`silero` | `rms`) and `input.vad.probability`, plus `/voice-settings →
  Voice detection` and a `/voice-doctor` line that says which detector is in use and why. If Silero
  cannot start, the plugin logs the reason and falls back to the RMS gate instead of going deaf.

### Changed

- The call UI is now a **thin capsule above the typing bar**, styled after
  [Hex](https://github.com/anomalyco/hex)'s capture capsule: a live block meter, a state glyph and
  word, up to three caption lines, then `mute` and `×`. No separate stage view, no header row, no
  footer, no hint line.
- The in-call visualiser is a block meter that reuses the orb's states — it draws the microphone's
  real per-band spectrum while listening, ripples while speaking, and flattens when muted. The orb
  itself remains as a standalone preview (`/voice-preview`) and its dotted styles are unchanged.
- Captions are capped at three lines and default to three; the meter settings replace the old orb
  style/size menu, which now only configures the preview.
- The muted look is a standby power ring in the preview and `◆ muted` with a flat meter in the
  capsule, instead of a flat bar across a dimmed orb.

### Fixed

- **In-TUI settings shadowed the config file.** The durable store persisted a whole resolved
  `VoiceConfig`, so an old snapshot froze every default and silently masked `voice.json` and the
  environment. Settings are now stored as a diff from the file/options/environment layers, and a
  full snapshot from an older build is dropped on start.
- A call is bound to the session it started in. Switching tabs used to leave the call running and
  visible in the other session; it now ends instead.
- Crash `TypeError: undefined is not an object (evaluating 'vad.push')` when a late microphone frame
  arrived after capture stopped.
- **The meter was frozen on the first call.** It was gated on `Vad.listening`, which is only true
  mid-utterance, so the bars only moved for a fraction of a second at a time and appeared to sit on
  one curve until a mute/unmute reset the state. It now follows the microphone for the whole call.
- Bars were driven by one scalar under a fixed sine envelope, so every frame was the same shape.
  They now come from a small per-frame DFT, nine log-spaced bands, and are rendered with `Index`
  instead of `For` — `For` keys by value, so bars at equal heights reused a stale node and the row
  could freeze outright.
- Muting left a stale status like `hearing you…` on screen; muting now clears it.
- The footer status read `voice muted · muted`; it now prints the state once.
- Settings: switching provider left the old provider's model name and base URL in place, so
  requests 404'd. Provider switches now reset model, voice, URL, and key variable.
- Settings: non-numeric or negative caption lines and base URLs were accepted; they are validated
  now, with a model picker instead of raw text where a list exists.
- `/voice` on the home screen now explains that a session is required instead of staying silent.

## [0.1.0] — 2026-12-10

- Renamed the project from `opencode-qwen-voice` to `opencode-voice`. The npm package is now
  `@qwerty-2117/opencode-voice`.
- Renamed the plugin id from `qwen-voice` to `opencode-voice`, so the keymap command ids are now
  `opencode-voice.*` and the session panel is `opencode-voice.stage`.
- Renamed the environment variable prefix from `QWEN_VOICE_*` to `VOICE_*`.
- Renamed the config file from `qwen-voice.json` to `voice.json`
  (`~/.config/opencode/voice.json` or `<project>/.opencode/voice.json`).

> Upgrading? Move an existing `qwen-voice.json` to `voice.json` and rename any `QWEN_VOICE_*`
> variables to `VOICE_*`. The Qwen provider and presets (`qwen-dashscope`, `qwen-realtime`) keep
> their names: they refer to the model vendor, not to this plugin.

## [0.1.0] — 2026-12-10

First release.

### Added

- A voice call for the OpenCode TUI, opened with `ctrl+v` or `/voice`, rendered above the composer
  or as a fullscreen side panel (`ui.position`).
- A 32×32 ASCII-dot orb with seven call states and five drawing styles, animated on the renderer's
  clock. Row pairs merge for display so it reads round while all 1024 dots contribute.
- Mute and close-call controls in the stage header, plus `alt+m`.
- A typed `›` line inside the stage that sends to the real OpenCode session and speaks the reply,
  separate from the normal prompt.
- Groq pipeline by default: Whisper `whisper-large-v3-turbo` for speech in, `openai/gpt-oss-120b` for
  the voice planner, Orpheus `canopylabs/orpheus-v1-english` for speech out, on one `GROQ_API_KEY`.
- Delegation through the `ask_opencode` tool: the planner hands a self-contained instruction to the
  session, waits for it to finish, and speaks the assistant's own prose.
- `direct` call mode: transcript goes straight to the session with no planner.
- Provider adapters for Groq, OpenAI, DashScope/Qwen (Qwen3-ASR and Qwen TTS), any
  OpenAI-compatible server, local servers, and a local command for TTS (Piper, `say`, `espeak`).
- Realtime speech-to-speech for Qwen Audio Realtime, OpenAI Realtime / GPT Live, Gemini Live, and
  custom OpenAI-compatible endpoints.
- Eight presets: `groq`, `groq-whisper-large`, `qwen-dashscope`, `qwen-realtime`, `openai-realtime`,
  `google-live`, `openai-pipeline`, `local`.
- `/voice-settings`, `/voice-setup`, `/voice-doctor`, `/voice-preview`, `/voice-presets`,
  `/voice-model`, `/voice-mute`, `/voice-stop`, `/voice-stage`, `/voice-talk`.
- Layered configuration: defaults, global and project JSON files, plugin options, environment
  variables, and durable in-TUI settings, with validation that warns instead of failing to start.
- Cross-platform audio: `arecord`, `parec`, `sox`, `ffmpeg` capture; `aplay`, `paplay`, `pw-play`,
  `afplay`, `ffplay` playback; overridable commands.
- Voice activity detection with preroll, minimum speech, silence window, and utterance cap; TTS
  chunking that respects Orpheus's 200-character limit; markdown-to-speech normalisation.
- A typed RPC contract (`opencode-voice/rpc`) and a small server part for status.
- 66 unit tests over the orb, audio maths, VAD, chunking, configuration, provider wire formats,
  presets, the bridge, and the conversation engine.
- Per-request timeouts on every provider call (`timeoutMs` in each stage), combined with the call's
  abort signal.
- Output volume applied to synthesised PCM, an optional listening chime, barge-in that stops playback
  when the microphone hears a voice, and auto-listen that resumes listening after each answer.
- Documentation: getting started, configuration reference, providers, realtime mode, the orb,
  architecture, troubleshooting, and contributing.

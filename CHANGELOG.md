# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
- A typed RPC contract (`opencode-qwen-voice/rpc`) and a small server part for status.
- 66 unit tests over the orb, audio maths, VAD, chunking, configuration, provider wire formats,
  presets, the bridge, and the conversation engine.
- Per-request timeouts on every provider call (`timeoutMs` in each stage), combined with the call's
  abort signal.
- Output volume applied to synthesised PCM, an optional listening chime, barge-in that stops playback
  when the microphone hears a voice, and auto-listen that resumes listening after each answer.
- Documentation: getting started, configuration reference, providers, realtime mode, the orb,
  architecture, troubleshooting, and contributing.

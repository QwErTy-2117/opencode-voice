# opencode-voice

**Talk to OpenCode.** A voice call for the OpenCode TUI, as a thin capsule above the typing bar: a
live meter, the call state, the last two things said, mute and close. Speak to a voice planner that
answers instantly and delegates real work to the coding agent behind your session.

By default the whole pipeline runs on **Groq** — Whisper for speech in, GPT-OSS for the voice
planner, Orpheus for speech out — but every stage is pluggable, including the providers the
original [Qwen Audio Agent](https://github.com/QwenAudio/qwen-audio-agent) supports.

![opencode-voice in a live call on the Greeting session](docs/images/voice-stage.png)

The capsule is one row plus up to three captions, styled after [Hex](https://github.com/anomalyco/hex)'s
capture capsule: meter, state, captions, then `mute` and `close`. The prompt below stays completely
usable.

---

## Why this exists

Voice agents for coding assistants usually become a second, blind assistant: it cannot see your
repository, cannot run your tests, and confidently invents progress. This plugin takes the
architecture of [qwen-audio-agent](https://github.com/QwenAudio/qwen-audio-agent) — a fast voice
frontend plus a backend agent that does the work — and puts it inside the OpenCode TUI you already
use.

- The **voice planner** is a small, fast model good at speech: it answers conversation directly.
- When something needs the repo, **it calls `ask_opencode`**, which sends a self-contained
  instruction into your session and waits for the answer.
- Your normal prompt is still there. You can type at any time.

## Install

```bash
# 1. Put the plugin in your TUI configuration
mkdir -p ~/.config/opencode
```

Edit `~/.config/opencode/cli.json`:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": [
    {
      "package": "@qwerty-2117/opencode-voice",
      "options": {}
    }
  ]
}
```

```bash
# 2. Give it a key
export GROQ_API_KEY=...
```

> Install from a local checkout instead of npm? Use an absolute path as `package`:
> `{ "package": "/home/you/opencode-voice", "options": {} }`.

Restart OpenCode (or run `/reload`). Then:

| Do this | To |
| --- | --- |
| `/voice` or `ctrl+v` | Start the call in the current session |
| `/voice-setup` | Guided first run, with presets |
| `/voice-settings` | Change anything from inside the TUI |
| `/voice-doctor` | Show providers, keys, meter, and audio devices |
| `/voice-preview` | Preview the capsule in a dialog |
| `/voice-presets groq` | Apply a preset by name |
| `/voice-talk` or `alt+space` | Start or send a push-to-talk utterance |
| `alt+m` | Mute / unmute the microphone |

## Quick start

1. `/voice` (or `ctrl+v`) opens the capsule in the session you are in; the meter and glyph show the call state.
2. Speak. Silence ends your turn. The voice planner answers aloud.
3. Ask for work — "run the tests", "why is the build red", "add a retry to the fetch helper".
   The planner hands it to your session and reads the result back to you.
4. To type to the agent, use the normal prompt right below the stage; its answer is spoken too.
   The call re-reads the session after you type, so it knows what you just asked.
5. `■ close` ends the call and the stage disappears.

A call belongs to one session. If you switch to another tab, the call in the previous session ends
rather than following you, so two sessions never share a microphone.

When a call opens in a session that already has history, the planner is briefed on it first: the
session title, the recent requests you typed, what the coding agent answered, and the files it
touched. "Fix that too" works on the first sentence, not only after a few turns.

The call is **half duplex** on Linux and Windows by default: the microphone pauses while the model
speaks, so the speaker cannot feed back into the recognizer. Headphones are still recommended.

## What it does

- **A live capsule** — a thin pill above the prompt. A block meter draws the microphone's real
  spectrum, band by band, so it moves with your voice instead of hovering at one height. It ripples
  while the voice planner speaks. The state glyph and word sit beside it (`● listening`,
  `◐ thinking`, `◉ speaking`, `◆ muted`).
- **You can talk while it works** — when the planner hands a task to the coding agent, the call
  keeps listening. Say "actually, make it slower" mid-run; nothing locks until the answer. Only the
  agent's own speech is muted out of the mic, so it cannot hear itself.
- **Captions, not a transcript** — the last three lines of the conversation, and no more. A voice
  agent shows the shape of the exchange, not a wall of text.
- **Mute and close** — clickable in the capsule and as keybinds (`alt+m`). The meter flattens and
  the glyph turns to `◆ muted`.
- **One call per session** — a call opened in one tab ends when you switch to another.
- **Delegation with a real answer** — `ask_opencode` sends an instruction and waits for the session
  to finish, then returns the assistant's prose to be spoken. No invented progress.
- **Session awareness** — a call that starts in an existing session is briefed from its history, so
  it knows what the project is and what you were just doing.
- **Realtime mode** — swap STT/LLM/TTS for true speech-to-speech with Qwen Audio Realtime,
  OpenAI Realtime, or Gemini Live.
- **Everything configurable from the TUI** — `/voice-settings` persists durable settings and
  `/voice-doctor` explains what is missing.
- **No server part, no extra services** — the plugin runs where your microphone is, and works with
  a remote OpenCode server too.

## Providers

Each stage is chosen independently.

| Stage | Providers |
| --- | --- |
| Speech to text | `groq` · `openai` · `dashscope` (Qwen3-ASR) · `openai-compatible` · `local` |
| Voice planner | `groq` · `openai` · `dashscope` (Qwen) · `openai-compatible` |
| Speech out | `groq` (Orpheus) · `openai` · `dashscope` (Qwen TTS) · `openai-compatible` · `command` (Piper, say, espeak…) |
| Realtime | `none` · `dashscope` (Qwen Audio Realtime) · `openai` (Realtime / GPT Live) · `google` (Gemini Live) · `custom` |

Presets apply a whole stack at once: `groq`, `groq-whisper-large`, `qwen-dashscope`, `qwen-realtime`,
`openai-realtime`, `google-live`, `openai-pipeline`, `local`.

## Configuration

Precedence, lowest to highest:

```
defaults → ~/.config/opencode/voice.json → plugin options → environment → /voice-settings
```

The config file is optional; `/voice-settings` writes everything for you. A project can add
`.opencode/voice.json`.

```jsonc
{
  "mode": "agent",
  "stt": { "provider": "groq", "model": "whisper-large-v3-turbo" },
  "llm": { "provider": "groq", "model": "openai/gpt-oss-120b" },
  "tts": { "provider": "groq", "model": "canopylabs/orpheus-v1-english", "voice": "troy" },
  "orb": { "fps": 24, "audioReactive": true },
  "ui": { "position": "composer", "transcriptLines": 3 }
}
```

The full reference, environment variables, provider details, and troubleshooting are in
[`docs/`](./docs):

- [Getting started](./docs/getting-started.md)
- [Configuration reference](./docs/configuration.md)
- [Providers](./docs/providers.md) — every vendor, model, and key
- [Realtime mode](./docs/realtime.md)
- [The capsule and meter](./docs/orb.md)
- [Architecture](./docs/architecture.md)
- [Troubleshooting](./docs/troubleshooting.md)
- [Contributing](./docs/contributing.md)

## Requirements

- OpenCode with V2 TUI plugins (`@opencode/plugin/tui`).
- Node.js 22.22.2 or newer.
- A recorder: `arecord` (alsa-utils), `parec`, `sox`, or `ffmpeg`.
- A player: `aplay`, `paplay`, `pw-play`, `afplay`, or `ffplay`.
- **Silero VAD** on by default: `python3` with `numpy` and `onnxruntime`. Without them the plugin
  falls back to a plain RMS gate, which is louder-noise sensitive; set `input.vad.backend` to `rms`
  to choose that on purpose.

`/voice-doctor` checks all of this and says which detector is in use.

## Development

```bash
npm install
npm test        # 75 unit tests over the meter, audio, VAD, config, presets, engine
npm run typecheck
```

The code is deliberately split so that everything except the terminal I/O is testable without a
microphone, a network, or a key: `orb.ts`, `audio.ts`, `vad.ts`, `providers.ts`, `engine.ts`,
`config.ts`, `presets.ts`, `bridge.ts`. See [Architecture](./docs/architecture.md).

## Credits

- Architecture and provider model inspired by
  [QwenAudio/qwen-audio-agent](https://github.com/QwenAudio/qwen-audio-agent) (Apache-2.0).
- Voice activity detection by [Silero VAD](https://github.com/snakers4/silero-vad) (MIT), run via
  onnxruntime.
- The capsule follows [Hex](https://github.com/anomalyco/hex)'s capture-capsule design (MIT).
- Speech and language models by [Groq](https://groq.com), [Alibaba Qwen](https://qwen.ai),
  [OpenAI](https://openai.com), and [Google](https://ai.google.dev).
- Built for [OpenCode](https://opencode.ai).

## License

MIT

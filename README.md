# opencode-qwen-voice

**Talk to OpenCode.** A voice call for the OpenCode TUI: a 32×32 ASCII orb, mute and close-call
controls, and a typed line that still reaches the real agent. Speak to a voice planner that
answers instantly and delegates real work to the coding agent behind your session.

By default the whole pipeline runs on **Groq** — Whisper for speech in, GPT-OSS for the voice
planner, Orpheus for speech out — but every stage is pluggable, including the providers the
original [Qwen Audio Agent](https://github.com/QwenAudio/qwen-audio-agent) supports.

```
            .·∙∙∙∙∙∙∙∙·.
         .·∙∙∙··....··∙∙∙·.
        ·∙∙·..·······...·∙∙·
       ·∙·..·•••∙∙∙∙···...·∙·
      .∙·..··•••∙••∙∙∙···..·∙.
      ·∙...··∙∙••••••∙∙··...∙·    listening  ●  you: "what's failing in CI?"
      ·∙...··∙∙••••••∙∙··...∙·    agent: "Two tests. I'm on it."
      .∙·..···∙∙∙••∙∙∙···..·∙.
       ·∙·...···∙∙∙∙···...∙·.
        ·∙∙·...······...∙∙∙
         .∙·◦··....··◦∙·.
            .··◦······◦··.

  › type to the agent…                              mute   composer   ■ close call

  ctrl+v close call   alt+m mute   /voice-settings settings        groq/groq/groq
```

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
      "package": "opencode-qwen-voice",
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
> `{ "package": "/home/you/opencode-qwen-voice", "options": {} }`.

Restart OpenCode (or run `/reload`). Then:

| Do this | To |
| --- | --- |
| `/voice` or `ctrl+v` | Open the call stage |
| `/voice-setup` | Guided first run, with presets |
| `/voice-settings` | Change anything from inside the TUI |
| `/voice-doctor` | Show providers, keys, orb, and audio devices |
| `/voice-preview` | Preview the orb in a dialog |
| `/voice-presets groq` | Apply a preset by name |
| `/voice-talk` or `alt+space` | Start or send a push-to-talk utterance |
| `alt+m` | Mute / unmute the microphone |

## Quick start

1. `/voice` opens the stage above the prompt. The orb shows the call state.
2. Speak. Silence ends your turn. The voice planner answers aloud.
3. Ask for work — "run the tests", "why is the build red", "add a retry to the fetch helper".
   The planner hands it to your session and reads the result back to you.
4. Type in the `›` line to reach the real agent directly; its answer is spoken too.
5. `■ close call` ends the call and gives you the normal typing bar back.

The call is **half duplex** on Linux and Windows by default: the microphone pauses while the model
speaks, so the speaker cannot feed back into the recognizer. Headphones are still recommended.

## What it does

- **32×32 ASCII orb** — a square grid of dots, animated on the renderer's clock, with states for
  idle, listening, thinking, speaking, muted, connecting, and error. Four styles, configurable
  size, frame rate, and brightness ramp. It merges row pairs for display so it reads round in a
  terminal while all 1024 dots still contribute.
- **Mute and close call** — in the header as clickable buttons and as keybinds.
- **Typed input that reaches the real agent** — not the voice model. Its reply is spoken.
- **Delegation with a real answer** — `ask_opencode` sends an instruction and waits for the session
  to finish, then returns the assistant's prose to be spoken. No invented progress.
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
defaults → ~/.config/opencode/qwen-voice.json → plugin options → environment → /voice-settings
```

The config file is optional; `/voice-settings` writes everything for you. A project can add
`.opencode/qwen-voice.json`.

```jsonc
{
  "mode": "agent",
  "stt": { "provider": "groq", "model": "whisper-large-v3-turbo" },
  "llm": { "provider": "groq", "model": "openai/gpt-oss-120b" },
  "tts": { "provider": "groq", "model": "canopylabs/orpheus-v1-english", "voice": "troy" },
  "orb": { "size": 32, "style": "orb", "fps": 24 },
  "ui": { "position": "composer", "transcriptLines": 3 }
}
```

The full reference, environment variables, provider details, and troubleshooting are in
[`docs/`](./docs):

- [Getting started](./docs/getting-started.md)
- [Configuration reference](./docs/configuration.md)
- [Providers](./docs/providers.md) — every vendor, model, and key
- [Realtime mode](./docs/realtime.md)
- [The orb](./docs/orb.md)
- [Architecture](./docs/architecture.md)
- [Troubleshooting](./docs/troubleshooting.md)
- [Contributing](./docs/contributing.md)

## Requirements

- OpenCode with V2 TUI plugins (`@opencode/plugin/tui`).
- Node.js 22.22.2 or newer.
- A recorder: `arecord` (alsa-utils), `parec`, `sox`, or `ffmpeg`.
- A player: `aplay`, `paplay`, `pw-play`, `afplay`, or `ffplay`.

`/voice-doctor` checks all of this for you.

## Development

```bash
npm install
npm test        # 66 unit tests over the orb, audio, VAD, config, presets, engine
npm run typecheck
```

The code is deliberately split so that everything except the terminal I/O is testable without a
microphone, a network, or a key: `orb.ts`, `audio.ts`, `providers.ts`, `engine.ts`, `config.ts`,
`presets.ts`, `bridge.ts`. See [Architecture](./docs/architecture.md).

## Credits

- Architecture and provider model inspired by
  [QwenAudio/qwen-audio-agent](https://github.com/QwenAudio/qwen-audio-agent) (Apache-2.0).
- Speech and language models by [Groq](https://groq.com), [Alibaba Qwen](https://qwen.ai),
  [OpenAI](https://openai.com), and [Google](https://ai.google.dev).
- Built for [OpenCode](https://opencode.ai).

## License

MIT

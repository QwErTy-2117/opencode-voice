# Getting started

This guide takes you from nothing to a working voice call. It assumes OpenCode is already
installed and you can open a session in a project with a coding agent.

## 1. Install the plugin

A TUI-only plugin is loaded from `cli.json`, not `opencode.json`.

```bash
mkdir -p ~/.config/opencode
$EDITOR ~/.config/opencode/cli.json
```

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

If you are working from a clone:

```json
{ "package": "/absolute/path/to/opencode-voice", "options": {} }
```

Restart OpenCode once. After that, `/reload` is enough for later changes.

Verify it loaded: `/voice-doctor` should open and list your configuration. The bottom of the
session shows a `voice` indicator while a call is open.

## 2. Get a key

The default pipeline is Groq end to end. One key covers all three stages.

1. Create a key at <https://console.groq.com/keys>.
2. Export it in the shell you start OpenCode from:

```bash
export GROQ_API_KEY=...
```

Put that line in your shell profile so it is always set. Keys are read from the environment; you
never have to write one into a config file. If you do want to store a key, `/voice-settings →
STT/LLM/TTS → API key` accepts one, and the plugin documents that as the less safe option.

Alternative stacks need a different key. Pick a preset in `/voice-settings → Presets`, then set the
matching variable:

| Preset | Key |
| --- | --- |
| `groq`, `groq-whisper-large` | `GROQ_API_KEY` |
| `qwen-dashscope`, `qwen-realtime` | `DASHSCOPE_API_KEY` |
| `openai-realtime`, `openai-pipeline` | `OPENAI_API_KEY` |
| `google-live` | `GOOGLE_API_KEY` |
| `local` | `LOCAL_API_KEY` (often unused by local servers) |

## 3. Check audio

The plugin shells out to standard tools rather than bundling an audio stack.

```bash
# Linux
sudo apt install alsa-utils          # arecord + aplay
# or: sudo apt install pulseaudio-utils   # parec + paplay
# fallback: ffmpeg

# macOS
brew install sox                     # or use ffmpeg / afplay

# Windows
winget install ffmpeg                # or install sox
```

`/voice-doctor` prints the recorder and player it found. If either says `not found`, install one of
the tools above.

Test the microphone outside OpenCode:

```bash
arecord -d 3 -f S16_LE -r 16000 -c 1 /tmp/mic.wav && aplay /tmp/mic.wav
```

If that fails, the plugin cannot hear you either. Pick a device with `input.device` (an ALSA or
Pulse name such as `plughw:1,0` or `alsa_input.pci-0000_00_1f.3.analog-stereo`) in
`/voice-settings → Microphone`.

## 4. Make a call

1. Open a session in the project you want to work in. The call talks to *that* session.
2. Press `ctrl+v`, or run `/voice`.
3. The stage appears above the prompt and the orb shows `listening`.
4. Speak a sentence and stop. Silence ends your turn.
5. The planner answers out loud. Ask for work and it delegates.

Press `alt+m` to mute, or click `mute` in the stage. Click `■ close` (or press `ctrl+v` again) to end
the call; the stage disappears and the prompt is as it was.

The call is bound to the session you started it in. Switch to another tab and back, and the call in
the tab you left has ended, so two tabs never share a microphone.

## 5. Understand what was just built

```text
your voice ──▶ microphone ──▶ VAD ──▶ STT (Whisper) ──▶ voice planner (GPT-OSS)
                                                              │
                                        conversation ◀────────┤
                                                              │ ask_opencode
                                                              ▼
                                                    your OpenCode session
                                                    (the real coding agent)
                                                              │
your speaker ◀── TTS (Orpheus) ◀── spoken summary ◀───────────┘
```

- The **voice planner** is fast and cheap, and is told to keep answers to a sentence or three.
- `ask_opencode` is a tool. The planner calls it when a request needs the repo, the shell, tests,
  or a code change. The plugin sends that instruction into your session and waits for the turn to
  finish before speaking the result.
- The planner is explicitly told never to invent progress. It either answers, or it delegates and
  reports what came back.

If you only want dictation into the session, set `mode` to `direct`: the transcript is sent
straight to the agent and its answer is spoken, with no planner in the middle.

## Next

- [Configuration reference](./configuration.md) — every field.
- [Providers](./providers.md) — swap STT, LLM, or TTS.
- [Realtime mode](./realtime.md) — speech-to-speech with Qwen / OpenAI / Gemini.
- [The orb](./orb.md) — make it yours.
- [Troubleshooting](./troubleshooting.md) — when nothing plays.

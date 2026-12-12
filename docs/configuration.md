# Configuration reference

Every setting can be changed three ways:

1. **In the TUI** with `/voice-settings`. This is the intended path; it writes durable settings.
2. **A JSON file** at `~/.config/opencode/voice.json`, or `.opencode/voice.json` in a
   project.
3. **Environment variables**, useful for CI and for keeping keys out of files.

## Precedence

Lowest to highest:

```
built-in defaults
  → global config file       $XDG_CONFIG_HOME/opencode/voice.json
  → project config file      <project>/.opencode/voice.json
  → plugin options           options in cli.json
  → environment variables    VOICE_*
  → in-TUI settings          /voice-settings
```

In-TUI settings win last because `/voice-settings` must always be authoritative: what you set there
is what runs. The doctor lists the sources in effect.

An invalid value (an unknown provider, a frame rate of 0) is clamped or replaced with a documented
default and reported as a warning, which `/voice-doctor` shows. The plugin never fails to start
because of one bad field.

## Top-level

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | Master switch. `false` registers no UI, no commands, no bindings. |
| `mode` | `agent` \| `direct` | `agent` | `agent`: a voice planner answers and may delegate. `direct`: the transcript goes straight to the session. |

## `input`

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `mode` | `vad` \| `push-to-talk` | `vad` | Continuous listening with silence detection, or send on release. |
| `device` | string | `""` | ALSA / Pulse device for the recorder. Empty is the system default. |
| `sampleRate` | number | `16000` | Capture rate. 16 kHz is what speech recognisers expect. |
| `channels` | number | `1` | Capture channels. Stereo is downmixed for STT. |
| `recordCommand` | string | `""` | Full override. Placeholders `{out}` `{rate}` `{channels}` `{device}`. |
| `vad.backend` | `silero` \| `rms` | `silero` | Neural VAD, or a plain energy gate. See below. |
| `vad.probability` | number | `0.5` | Silero speech probability, 0..1, at which a 64 ms chunk counts as speech. |
| `vad.threshold` | number | `0.018` | RMS gate, 0..1. Used by the `rms` backend and to barge in. |
| `vad.silenceMs` | number | `800` | Silence that ends an utterance. |
| `vad.minSpeechMs` | number | `250` | Bursts shorter than this are discarded. |
| `vad.maxUtteranceMs` | number | `30000` | Hard cap; sends what was captured. |
| `vad.prerollMs` | number | `300` | Audio kept before speech starts, so the first syllable survives. |

### Voice detection

`vad.backend` chooses how audio is split into utterances:

- **`silero`** (default) runs the [Silero VAD](https://github.com/snakers4/silero-vad) v5 neural
  network on 64 ms chunks. It is what keeps a fan, a keyboard, or a noisy room from being mistaken
  for speech, and it detects a quiet voice that an energy gate would miss. The plugin runs it in a
  small Python sidecar (`scripts/silero_vad.py`) with the bundled `models/silero_vad.onnx`; it needs
  `python3` with `numpy` and `onnxruntime`.
- **`rms`** is a plain energy gate over 20 ms frames: zero dependencies, but it reacts to any loud
  noise and ignores quiet speech.

If Silero cannot start (no Python, no onnxruntime, missing model), the plugin logs the reason and
falls back to the RMS gate rather than going deaf. `/voice-doctor` says which one is in use and why.

`recordCommand` replaces the auto-detected recorder entirely. Give it a command that writes raw
PCM16LE to stdout, or to `{out}`:

```json
{ "input": { "recordCommand": "sox -q -d -t raw -r {rate} -c {channels} -e signed-integer -b 16 -" } }
```

## `output`

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `device` | string | `""` | Playback device name. |
| `volume` | number | `1` | 0..1. |
| `chime` | boolean | `true` | A short cue before listening. |
| `playCommand` | string | `""` | Full override. Placeholders `{file}` `{rate}` `{channels}` `{device}`. |
| `bargeIn` | boolean | `true` | Stop playback when the microphone hears speech. |

A typical local player override:

```json
{ "output": { "playCommand": "mpv --no-video --really-quiet \"{file}\"" } }
```

## `stt` — speech to text

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `provider` | `groq` \| `openai` \| `dashscope` \| `openai-compatible` \| `local` | `groq` | |
| `model` | string | `whisper-large-v3-turbo` | Model id for the provider. |
| `language` | string | `""` | ISO-639-1. Empty auto-detects. |
| `baseUrl` | string | `""` | Empty uses the provider default. |
| `apiKeyEnv` | string | `GROQ_API_KEY` | Environment variable holding the key. |
| `apiKey` | string | `""` | Inline key. Prefer `apiKeyEnv`. |
| `prompt` | string | `""` | Bias text: names, jargon, file names. |
| `temperature` | number | `0` | 0..1. |
| `timeoutMs` | number | `30000` | Request timeout. |

## `llm` — the voice planner

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `provider` | `groq` \| `openai` \| `dashscope` \| `openai-compatible` | `groq` | |
| `model` | string | `openai/gpt-oss-120b` | |
| `baseUrl` | string | `""` | |
| `apiKeyEnv` | string | `GROQ_API_KEY` | |
| `apiKey` | string | `""` | |
| `temperature` | number | `0.4` | 0..2. |
| `maxTokens` | number | `400` | Keep it small: it speaks. |
| `systemPrompt` | string | see below | Instructions for the planner. |
| `timeoutMs` | number | `30000` | |
| `delegate` | boolean | `true` | Offer the `ask_opencode` tool. |

The default system prompt tells the planner to answer conversation briefly and to hand anything that
needs the repository to `ask_opencode` with a self-contained instruction, and never to invent
progress or read code aloud. It is printed in `/voice-settings → System prompt`, where you can
replace it.

## `tts` — speech out

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `provider` | `groq` \| `openai` \| `dashscope` \| `openai-compatible` \| `command` | `groq` | |
| `model` | string | `canopylabs/orpheus-v1-english` | |
| `voice` | string | `troy` | Provider voice id. |
| `baseUrl` | string | `""` | |
| `apiKeyEnv` | string | `GROQ_API_KEY` | |
| `apiKey` | string | `""` | |
| `format` | `wav` \| `mp3` | `wav` | Groq Orpheus only returns `wav`. |
| `speed` | number | `1` | 0.5..2, providers that support it. |
| `maxChars` | number | `200` | Per-request cap. Orpheus caps input at 200 characters; longer text is chunked. |
| `summarizeAbove` | number | `1200` | Speakable text above this is clipped to a sentence. |
| `command` | string | `""` | For `provider: "command"`. Placeholders `{text}` `{out}` `{voice}` `{model}` `{rate}`. |
| `timeoutMs` | number | `30000` | |

Local engine with Piper:

```json
{
  "tts": {
    "provider": "command",
    "command": "piper --model /path/to/en_US-ryan-high.onnx --output_file {out} -- \"$(printf %s {text})\""
  }
}
```

macOS `say`:

```json
{ "tts": { "provider": "command", "command": "say -o {out} --data-format=LEF32@22050 {text}" } }
```

## `realtime` — speech to speech

When `provider` is not `none`, the STT/LLM/TTS pipeline is bypassed and audio goes straight to the
model and back. See [Realtime mode](./realtime.md).

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `provider` | `none` \| `openai` \| `dashscope` \| `google` \| `custom` | `none` | |
| `model` | string | `gpt-realtime-2.1` | Model id for the provider. |
| `url` | string | `""` | WebSocket endpoint. Empty uses the provider default. |
| `apiKeyEnv` | string | `OPENAI_API_KEY` | |
| `apiKey` | string | `""` | |
| `voice` | string | `""` | Provider voice override. |
| `sessionOverrides` | object | `{}` | Merged into the `session.update` payload. |
| `inputSampleRate` | number | `24000` | What the service expects. |
| `outputSampleRate` | number | `24000` | What the service sends. |

## `orb`

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `fps` | number | `24` | Meter animation rate, 1..60. |
| `audioReactive` | boolean | `true` | The meter follows the microphone while listening. `false` keeps it on the state animation only. |
| `size` | number | `32` | Kept for the orb preview; the in-call meter is a fixed-height strip. |
| `style` | `orb` \| `pulse` \| `wave` \| `ring` | `orb` | Kept for the orb preview (`/voice-preview`). |
| `charset` | string | `" .·∙•●"` | Brightness ramp used by the orb preview. |
| `palette` | string[] | five teals | Orb preview colours, dimmest to brightest. |

See [The meter](./orb.md).

## `ui`

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `position` | `composer` \| `panel` | `composer` | Above the prompt, or a fullscreen side panel. |
| `showTranscript` | boolean | `true` | Show the captions under the meter. |
| `transcriptLines` | number | `3` | Caption lines in the capsule, 0..3. `0` hides them. |
| `showOrb` | boolean | `true` | Show the meter; `false` keeps the capsule text-only. |

## `behavior`

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `speakReplies` | boolean | `true` | Read answers aloud. |
| `speakOnComplete` | boolean | `true` | Speak replies triggered from the normal prompt while a call is open. |
| `autoListen` | boolean | `true` | Resume listening after the agent finishes. |
| `acknowledge` | boolean | `true` | Say a short "on it" when delegating. |
| `stopOnType` | boolean | `false` | Stop speech when you type into the real composer. |
| `historyTurns` | number | `8` | Voice-conversation turns kept for the planner. |

## Environment variables

Every variable maps to one field. Empty means "not set".

| Variable | Field |
| --- | --- |
| `VOICE_INPUT_MODE` | `input.mode` |
| `VOICE_VAD_BACKEND` | `input.vad.backend` |
| `VOICE_INPUT_DEVICE` | `input.device` |
| `VOICE_OUTPUT_DEVICE` | `output.device` |
| `VOICE_RECORD_COMMAND` | `input.recordCommand` |
| `VOICE_PLAY_COMMAND` | `output.playCommand` |
| `VOICE_STT_PROVIDER` | `stt.provider` |
| `VOICE_STT_MODEL` | `stt.model` |
| `VOICE_STT_LANGUAGE` | `stt.language` |
| `VOICE_STT_URL` | `stt.baseUrl` |
| `VOICE_STT_KEY` | `stt.apiKey` |
| `VOICE_LLM_PROVIDER` | `llm.provider` |
| `VOICE_LLM_MODEL` | `llm.model` |
| `VOICE_LLM_URL` | `llm.baseUrl` |
| `VOICE_LLM_KEY` | `llm.apiKey` |
| `VOICE_TTS_PROVIDER` | `tts.provider` |
| `VOICE_TTS_MODEL` | `tts.model` |
| `VOICE_TTS_VOICE` | `tts.voice` |
| `VOICE_TTS_URL` | `tts.baseUrl` |
| `VOICE_TTS_KEY` | `tts.apiKey` |
| `VOICE_REALTIME_PROVIDER` | `realtime.provider` |
| `VOICE_REALTIME_MODEL` | `realtime.model` |
| `VOICE_REALTIME_URL` | `realtime.url` |
| `VOICE_REALTIME_KEY` | `realtime.apiKey` |
| `VOICE_REALTIME_VOICE` | `realtime.voice` |
| `VOICE_ORB_STYLE` | `orb.style` |
| `VOICE_ORB_SIZE` | `orb.size` |
| `VOICE_ORB_FPS` | `orb.fps` |

Provider keys keep their vendor names by default: `GROQ_API_KEY`, `OPENAI_API_KEY`,
`DASHSCOPE_API_KEY`, `GOOGLE_API_KEY`.

## Full example

```jsonc
{
  "enabled": true,
  "mode": "agent",
  "input": {
    "mode": "vad",
    "device": "plughw:1,0",
    "sampleRate": 16000,
    "vad": { "backend": "silero", "probability": 0.5, "silenceMs": 900 }
  },
  "output": { "device": "", "bargeIn": true },
  "stt": { "provider": "groq", "model": "whisper-large-v3", "language": "en" },
  "llm": {
    "provider": "groq",
    "model": "openai/gpt-oss-120b",
    "maxTokens": 300,
    "delegate": true
  },
  "tts": { "provider": "groq", "model": "canopylabs/orpheus-v1-english", "voice": "hannah" },
  "realtime": { "provider": "none" },
  "orb": { "fps": 30, "audioReactive": true },
  "ui": { "position": "composer", "transcriptLines": 3 },
  "behavior": { "historyTurns": 12, "stopOnType": true }
}
```

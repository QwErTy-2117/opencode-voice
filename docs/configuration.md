# Configuration reference

Every setting can be changed three ways:

1. **In the TUI** with `/voice-settings`. This is the intended path; it writes durable settings.
2. **A JSON file** at `~/.config/opencode/qwen-voice.json`, or `.opencode/qwen-voice.json` in a
   project.
3. **Environment variables**, useful for CI and for keeping keys out of files.

## Precedence

Lowest to highest:

```
built-in defaults
  → global config file       $XDG_CONFIG_HOME/opencode/qwen-voice.json
  → project config file      <project>/.opencode/qwen-voice.json
  → plugin options           options in cli.json
  → environment variables    QWEN_VOICE_*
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
| `vad.threshold` | number | `0.018` | RMS gate, 0..1. Raise it in a noisy room. |
| `vad.silenceMs` | number | `800` | Silence that ends an utterance. |
| `vad.minSpeechMs` | number | `250` | Bursts shorter than this are discarded. |
| `vad.maxUtteranceMs` | number | `30000` | Hard cap; sends what was captured. |
| `vad.prerollMs` | number | `300` | Audio kept before speech starts, so the first syllable survives. |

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
| `size` | number | `32` | Square grid; 32×32 dots. 8..64. |
| `fps` | number | `24` | Animation rate, 1..60. |
| `style` | `orb` \| `pulse` \| `wave` \| `ring` \| `dots` | `orb` | Field used to draw the dots. |
| `charset` | string | `" .·∙•●"` | Brightness ramp, dimmest to brightest. |
| `palette` | string[] | five teals | Hex colours, dimmest to brightest. |
| `audioReactive` | boolean | `true` | Grain follows microphone level while listening or speaking. |

See [The orb](./orb.md).

## `ui`

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `position` | `composer` \| `panel` | `composer` | Above the prompt, or a fullscreen side panel. |
| `showTranscript` | boolean | `true` | Show recent turns beside the orb. |
| `transcriptLines` | number | `3` | How many. |
| `showHints` | boolean | `true` | Key hints and the provider stack. |
| `showOrb` | boolean | `true` | Hide the orb for a text-only stage. |
| `showTypedInput` | boolean | `true` | The `›` line that reaches the real agent. |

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
| `QWEN_VOICE_INPUT_MODE` | `input.mode` |
| `QWEN_VOICE_INPUT_DEVICE` | `input.device` |
| `QWEN_VOICE_OUTPUT_DEVICE` | `output.device` |
| `QWEN_VOICE_RECORD_COMMAND` | `input.recordCommand` |
| `QWEN_VOICE_PLAY_COMMAND` | `output.playCommand` |
| `QWEN_VOICE_STT_PROVIDER` | `stt.provider` |
| `QWEN_VOICE_STT_MODEL` | `stt.model` |
| `QWEN_VOICE_STT_LANGUAGE` | `stt.language` |
| `QWEN_VOICE_STT_URL` | `stt.baseUrl` |
| `QWEN_VOICE_STT_KEY` | `stt.apiKey` |
| `QWEN_VOICE_LLM_PROVIDER` | `llm.provider` |
| `QWEN_VOICE_LLM_MODEL` | `llm.model` |
| `QWEN_VOICE_LLM_URL` | `llm.baseUrl` |
| `QWEN_VOICE_LLM_KEY` | `llm.apiKey` |
| `QWEN_VOICE_TTS_PROVIDER` | `tts.provider` |
| `QWEN_VOICE_TTS_MODEL` | `tts.model` |
| `QWEN_VOICE_TTS_VOICE` | `tts.voice` |
| `QWEN_VOICE_TTS_URL` | `tts.baseUrl` |
| `QWEN_VOICE_TTS_KEY` | `tts.apiKey` |
| `QWEN_VOICE_REALTIME_PROVIDER` | `realtime.provider` |
| `QWEN_VOICE_REALTIME_MODEL` | `realtime.model` |
| `QWEN_VOICE_REALTIME_URL` | `realtime.url` |
| `QWEN_VOICE_REALTIME_KEY` | `realtime.apiKey` |
| `QWEN_VOICE_REALTIME_VOICE` | `realtime.voice` |
| `QWEN_VOICE_ORB_STYLE` | `orb.style` |
| `QWEN_VOICE_ORB_SIZE` | `orb.size` |
| `QWEN_VOICE_ORB_FPS` | `orb.fps` |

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
    "vad": { "threshold": 0.022, "silenceMs": 900 }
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
  "orb": { "size": 32, "style": "orb", "fps": 30, "palette": ["#14202b", "#2b6f8a", "#e6f7ff"] },
  "ui": { "position": "composer", "transcriptLines": 4 },
  "behavior": { "historyTurns": 12, "stopOnType": true }
}
```

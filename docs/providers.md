# Providers

Each stage of the pipeline is independent: speech in, the voice planner, speech out, and the
optional realtime connection. This page lists every provider, its models, and its key.

The upstream [Qwen Audio Agent](https://github.com/QwenAudio/qwen-audio-agent) separates a *voice
frontend* from a *backend agent* and keeps the frontend behind a provider interface. This plugin
keeps the same shape at a smaller scale: adapters own their endpoint, auth, model, and wire format,
and the engine only sees normalised events.

## Speech to text

All speech-to-text adapters post audio the same way: PCM16LE is wrapped in a 44-byte WAV header and
uploaded. 16 kHz mono is ideal, and the plugin resamples for you when the device differs.

### `groq` (default)

OpenAI-compatible multipart upload to `/audio/transcriptions`.

| Model | Notes |
| --- | --- |
| `whisper-large-v3-turbo` | Default. Fastest, cheapest, multilingual. |
| `whisper-large-v3` | Slower, more accurate on hard audio. |

```json
{ "stt": { "provider": "groq", "model": "whisper-large-v3-turbo", "apiKeyEnv": "GROQ_API_KEY" } }
```

Key: <https://console.groq.com/keys>. Minimum billable length is 10 seconds per request, so very
short utterances are best batched by the VAD (the default 800 ms silence window does this).

### `openai`

Same endpoint family, `whisper-1` or `gpt-4o-transcribe`.

### `dashscope` (Qwen3-ASR)

Qwen3-ASR is not a raw transcription endpoint: it is a chat completion whose input is audio. The
adapter posts to `/chat/completions` with an `input_audio` part holding a base64 data URI, and reads
the assistant's text back. This is why the model list differs.

```json
{ "stt": { "provider": "dashscope", "model": "qwen3-asr-flash", "apiKeyEnv": "DASHSCOPE_API_KEY" } }
```

The default base URL is the Singapore compatible endpoint. For a workspace-specific endpoint
(required by some Qwen models), set `stt.baseUrl` to
`https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1`.

Qwen3-ASR also returns emotion and language annotations; the plugin ignores them.

### `openai-compatible`

Any server that implements `/audio/transcriptions`. Set `baseUrl`.

### `local`

Like `openai-compatible`, but a missing key is not an error. Use it with whisper.cpp's server,
faster-whisper-server, LM Studio, or Ollama shims.

```json
{ "stt": { "provider": "local", "model": "whisper-1", "baseUrl": "http://127.0.0.1:8080/v1" } }
```

## The voice planner

OpenAI-compatible chat completions with function calling. The planner receives:
- the configured system prompt,
- the last `behavior.historyTurns` voice turns,
- the `ask_opencode` tool, when `llm.delegate` is on.

### `groq` (default)

`openai/gpt-oss-120b` is the default: strong instruction-following and fast enough to feel
conversational. `openai/gpt-oss-20b` is cheaper and quicker. `qwen/qwen3.8-27b` also works.

### `openai`

Any chat model the account can use, e.g. `gpt-5-mini`.

### `dashscope` (Qwen)

`qwen3-max`, `qwen-plus`, and similar chat models through the compatible endpoint.

### `openai-compatible`

Any local or hosted OpenAI-compatible server.

### The `ask_opencode` tool

```json
{
  "name": "ask_opencode",
  "description": "Hand a task to the real OpenCode coding session…",
  "parameters": {
    "type": "object",
    "properties": {
      "instruction": { "type": "string" },
      "expect_answer": { "type": "boolean" }
    },
    "required": ["instruction"]
  }
}
```

Delegation works like this:

1. The planner emits a tool call with a self-contained instruction.
2. The plugin sends that instruction into the session with `session.prompt`.
3. It waits for the turn to end, using the server's wait endpoint and falling back to status polling.
4. It collects assistant prose written after the prompt and returns it.
5. The planner speaks a summary, or the plugin speaks the raw answer if the planner returns none.

`delegate: false` removes the tool entirely: the planner can only converse.

## Speech out

### `groq` (Orpheus, default)

JSON POST to `/audio/speech`.

| Model | Voices |
| --- | --- |
| `canopylabs/orpheus-v1-english` | `autumn` `diana` `hannah` `austin` `daniel` `troy` |
| `canopylabs/orpheus-arabic-saudi` | `abdullah` `fahad` `sultan` `lulwa` `noura` `aisha` |

Two constraints shape the adapter:

- **Input is capped at 200 characters.** The plugin splits speakable text on sentence ends, then
  clause punctuation, then word boundaries, and requests each chunk separately so playback starts
  after the first sentence instead of the last.
- **Only `wav` is supported.** `tts.format` defaults to `wav`.

English Orpheus accepts **vocal directions** in square brackets, e.g. `[cheerful]`. You can put
them in the planner's system prompt if you want a particular delivery.

### `openai`

`gpt-4o-mini-tts` with `alloy`, `echo`, `fable`, `onyx`, `nova`, `shimmer`. Longer input is fine;
raise `tts.maxChars`.

### `dashscope` (Qwen TTS)

`qwen-tts` with voices such as `Cherry`, `Serena`, `Ethan`, `Chelsie`.

### `openai-compatible`

Any server with `/audio/speech`.

### `command`

Runs a local program and reads the file it writes.

```json
{
  "tts": {
    "provider": "command",
    "format": "wav",
    "command": "piper --model {model} --output_file {out} -- \"$(printf %s {text})\""
  }
}
```

Placeholders: `{text}`, `{out}`, `{voice}`, `{model}`, `{rate}`.

## Realtime

When `realtime.provider` is not `none`, speech goes straight to a speech-to-speech model. See
[Realtime mode](./realtime.md) for the event bridges and per-provider details.

| Provider | Models | Endpoint |
| --- | --- | --- |
| `openai` | `gpt-realtime-2.1`, `gpt-live-1` | `wss://api.openai.com/v1/realtime` |
| `dashscope` | `qwen-audio-3.1-realtime-plus`, `-flash`, `qwen-audio-3.1-live`, `qwen3.5-omni-*-realtime` | `wss://dashscope.aliyuncs.com/api-ws/v1/realtime` |
| `google` | `gemini-3.8-live` | BidiGenerateContent |
| `custom` | anything OpenAI-compatible | set `realtime.url` |

## Choosing a stack

| You want | Use |
| --- | --- |
| The fastest setup | `groq` (default) |
| Best transcription | `groq-whisper-large`, or `qwen-dashscope` |
| No cloud, full local | `local` preset with Piper for TTS |
| Lowest latency, natural interruptions | `qwen-realtime` or `openai-realtime` |
| Qwen everywhere | `qwen-dashscope` |

## Adding a provider

STT and TTS adapters are plain functions in `src/providers.ts` with the signature
`(input, deps) => Promise<…>`. The engine never imports a vendor directly. To add one:

1. Add the id to the relevant list in `src/config.ts` (`STT_PROVIDERS`, `LLM_PROVIDERS`,
   `TTS_PROVIDERS`, or `REALTIME_PROVIDERS`).
2. Handle it in `transcribe`, `chat`, or `synthesize` (or add a `RealtimeSession` subclass).
3. Add a preset in `src/presets.ts` and a test with a stub `fetch`.
4. Document it here.

The tests use an injected `fetch`, so a new adapter is testable without a key.

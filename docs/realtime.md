# Realtime mode

The default pipeline is **STT → voice planner → TTS**. Realtime mode replaces all three with a
single speech-to-speech WebSocket: audio streams up, audio streams down, and the service does its
own turn detection.

This mirrors the frontend/backend split in
[qwen-audio-agent](https://github.com/QwenAudio/qwen-audio-agent): a realtime provider is a protocol
adapter, not a vendor-locked client. It owns its URL, auth, model, session payload, and wire
vocabulary; the plugin only sees normalised events.

## Enabling it

`/voice-settings → Realtime → dashscope | openai | google | custom`, or a preset:

```bash
/voice-presets qwen-realtime
/voice-presets openai-realtime
/voice-presets google-live
```

Or in configuration:

```json
{
  "realtime": {
    "provider": "dashscope",
    "model": "qwen-audio-3.1-realtime-plus",
    "url": "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
    "apiKeyEnv": "DASHSCOPE_API_KEY",
    "voice": ""
  }
}
```

With `provider: "none"` the pipeline runs instead. The `stt`, `llm`, and `tts` settings are ignored
while a realtime provider is active, but they are kept, so switching back is instant.

## Providers

### `dashscope` — Qwen Audio Realtime

- Endpoint `wss://dashscope.aliyuncs.com/api-ws/v1/realtime`, with `?model=` and `?api-key=`
  appended by the adapter.
- Speaks the OpenAI-compatible event envelope, which is why one adapter serves both.
- Models: `qwen-audio-3.1-realtime-plus` (default), `qwen-audio-3.1-realtime-flash`,
  `qwen-audio-3.0-realtime-plus`, `qwen-audio-3.0-realtime-flash`,
  `qwen-audio-3.1-live`, `qwen3.5-omni-flash-realtime`, `qwen3.5-omni-plus-realtime`,
  `qwen3.8-omni-flash-realtime`.
- Key: `DASHSCOPE_API_KEY`.

`qwen-audio-3.1-live` and the Omni models require a **workspace-specific** URL rather than the
public default. Put that URL in `realtime.url`. The adapter sends it verbatim, so a proxy also
works.

Voices differ by model. If the service rejects a voice, clear `realtime.voice` to use the model's
default.

### `openai` — Realtime / GPT Live

- Endpoint `wss://api.openai.com/v1/realtime`.
- Adds the `OpenAI-Beta: realtime=v1` header that the Realtime API expects.
- Models: `gpt-realtime-2.1`, `gpt-live-1`.
- Key: `OPENAI_API_KEY`.

### `google` — Gemini Live

- Endpoint `BidiGenerateContent`; the key goes in the query string, which is what the API expects.
- Models: `gemini-3.8-live`.
- Key: `GOOGLE_API_KEY`.
- Voice: `Puck` by default. Gemini Live wants 16 kHz input; the plugin's capture default matches.
- Messages arrive as JSON objects or JSON arrays; the adapter handles both.

Gemini Live does not restore conversation context into a reconnected session. A visible transcript
is not proof the model received prior history, which is also true upstream.

### `custom`

Any service that speaks the OpenAI-compatible envelope. Set `realtime.url`. If your endpoint wants
the key in a header other than `Authorization: Bearer`, run a small proxy; the plugin sends Bearer.

## What is bridged

| Normalised event | From |
| --- | --- |
| `speech-started` | `input_audio_buffer.speech_started` · Google `ACTIVITY_START` |
| `speech-stopped` | `input_audio_buffer.speech_stopped` |
| `transcript` (user) | `conversation.item.input_audio_transcription.completed` · Google `inputTranscription` |
| `transcript` (assistant) | `response.audio_transcript.*` · Google `outputTranscription` |
| `audio` | `response.audio.delta` / `response.output_audio.delta` · Google `inlineData` |
| `response-started` / `response-ended` | `response.created` / `response.done` · Google `turnComplete` |
| `tool-call` | `response.function_call_arguments.done` · Google `functionCall` |
| `error` | `error` |

The stage shows these as orb states: `listening` on speech, `thinking` after speech stops and
during a tool call, `speaking` while audio streams back.

## Delegation in realtime mode

When the service emits a tool call named `ask_opencode`, the plugin sends the instruction into your
session, waits, and returns the answer with `sendToolResult`. The spec above registers the tool with
the service at connect time only when `llm.delegate` is on.

## Half duplex vs full duplex

- **Pipeline mode** is half duplex: the microphone pauses while the model speaks, so the speaker
  does not feed back into the recognizer.
- **Realtime mode** may be full duplex on the service side. On Linux and Windows, use headphones, or
  mute the microphone while the model speaks if you hear false interruptions.

## Limits

- The plugin's realtime adapters cover audio only. Video frames, screen sharing, and photo capture
  exist upstream but are out of scope here.
- Reconnection is not automatic. If the socket closes, the call ends with a status message; start it
  again.
- A dropped socket does not preserve the conversation. The session itself is untouched, so the agent
  still has the full text history.

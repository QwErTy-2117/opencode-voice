# Troubleshooting

Start with `/voice-doctor`. It prints the effective configuration, the sources that produced it, any
missing keys, the recorder and player it detected, and the realtime hint. Most problems are visible
there.

## Nothing happens when I press ctrl+v

- The binding only applies inside a session. Move out of the home screen and open a project.
- Another plugin may own `ctrl+v`. Run `/voice` — the slash command is always available.
  `/voice-doctor` confirms whether the plugin loaded at all.
- If the footer shows `voice <state>`, the plugin is loaded and a call is open.

## "Voice is not configured: Missing STT key"

The key is read from the environment of the process that starts OpenCode.

```bash
export GROQ_API_KEY=...
opencode
```

If you exported it in another terminal, or in a profile that has not been reloaded, OpenCode will not
see it. `/voice-doctor` shows `env GROQ_API_KEY (missing)` when that is the case. Alternatively pick
a different preset or paste a key in `/voice-settings`.

## "No recorder found"

Install one of `arecord` (alsa-utils), `parec` (pulseaudio-utils), `sox`, or `ffmpeg`. On macOS use
`sox`, `rec`, or `ffmpeg`. `input.recordCommand` overrides detection entirely.

## "No player found" / no sound

Install `aplay` (alsa-utils), `paplay` (pulseaudio-utils), `pw-play` (pipewire), `afplay` (macOS), or
`ffplay` (ffmpeg). Check that audio works outside OpenCode:

```bash
aplay /tmp/mic.wav
```

Set `output.device` if the default sink is wrong, or use `output.playCommand` with your own player.

## "Recorder exited (1): …"

The recorder started and died. Common causes:

- The device is busy or does not exist. Test with `arecord -d 3 -f S16_LE -r 16000 -c 1 test.wav`.
- A Bluetooth headset switched profile. Re-select the device.
- PipeWire/Pulse mismatch. Use `parec` instead of `arecord`, or the other way round.

## The agent hears nothing but the orb reacts

The orb reacting means frames arrive; a transcription that returns empty is different.

- Check which detector is running: `/voice-doctor` prints `silero · ready`, or the reason it fell
  back to `rms`. If it fell back, Silero needs `python3` with `numpy` and `onnxruntime`.
- On Silero, lower `input.vad.probability` if quiet speech is missed (default `0.5`), raise it if the
  room keeps triggering turns. It should rarely need touching: that is the point of the model.
- On the `rms` backend, raise `input.vad.threshold` if the room hums and a turn never ends, lower it
  if quiet speech is missed.
- Shorten `input.vad.silenceMs` for faster turns, lengthen it if you pause mid-sentence.
- Set `stt.language` to your language; auto-detection on short clips is unreliable.

## It keeps interrupting itself / transcribes its own voice

Half duplex should prevent this, but full-duplex setups on Linux with loudspeakers can still feed
back. Use headphones, or mute while the model speaks. In realtime mode the service's own turn
detection is in control; headphones are strongly recommended.

## "Speech synthesis failed: HTTP 401 … invalid_api_key"

The TTS key is wrong or absent. Groq uses one key for all three stages, so a `401` here usually means
`GROQ_API_KEY` was not set when OpenCode started, or a stale `tts.apiKey` overrides it. Visit
<https://console.groq.com/keys>.

## "Speech synthesis failed: HTTP 400 … input too long"

Orpheus accepts at most 200 characters per request. The plugin chunks automatically to
`tts.maxChars`, which is 200 by default. If you raised it, lower it again, or switch to a model with a
larger cap and raise `tts.maxChars` together.

## Answers are read as raw Markdown

The plugin strips markdown, code fences, links, and file paths before speaking. If something still
reads badly, tune `llm.systemPrompt` — the planner composes the spoken text, and a tighter prompt
gives better speech.

## The planner talks about work that never happened

That is the failure this design exists to prevent, so check delegation:

- `/voice-settings → Delegate to the session` must be on.
- The provider must support tool calling. Some small models do not; use `openai/gpt-oss-120b` or a
  model known to call tools.
- `/voice-doctor` shows whether the session is open. Delegation needs a session, because that is the
  agent it talks to.

## Speaking a reply triggers another spoken reply

`behavior.speakOnComplete` speaks assistant text that appears while a call is open. If a delegated
answer is spoken twice, the real agent probably echoed the answer plus a second message. Turn
`speakOnComplete` off and rely on the engine's own summaries.

## The orb is huge, tiny, or clipped

- `orb.size` is the grid; 32 is the default. `ui.position: panel` gives the orb the most room.
- Narrow terminals resample the grid down rather than overflow it.
- Set `orb.fps` to 12 on slow links or terminals.

## Realtime connects then closes immediately

- Wrong key or region. Qwen requires the key for the same region as the endpoint.
- A workspace-only model (`qwen-audio-3.1-live`, Omni) with the public URL. Set `realtime.url` to the
  workspace endpoint.
- A voice the model does not support. Clear `realtime.voice`.

## Settings do not stick

`/voice-settings` writes to the plugin's durable store, which wins over files and environment. To go
back to the file, use `/voice-settings → Reset in-TUI settings`. The doctor lists the sources in
effect; if it shows only `defaults → plugin options`, no file was found.

## Debug logs

The plugin logs to the OpenCode log. To see details while reproducing:

```bash
OPENCODE_LOG_LEVEL=DEBUG opencode
tail -f ~/.local/share/opencode/log/opencode.log | grep opencode-voice
```

Errors include the HTTP status and a slice of the provider's response, which is usually enough to
tell a key problem from a model problem.

## Still stuck

Open an issue with `/voice-doctor` output. Redact keys first; the doctor prints variable names and
whether they are set, never their values.

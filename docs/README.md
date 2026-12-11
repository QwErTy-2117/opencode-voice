# Documentation

`opencode-voice` adds a voice call to the OpenCode TUI. The orb is a 32×32 grid of ASCII dots in a
compact strip above the prompt, with mute and close controls. Each call belongs to the session it
was started in:

![opencode-voice in a live call](images/voice-stage.png)

Read in this order:

1. **[Getting started](./getting-started.md)** — install, key, audio check, first call.
2. **[Configuration](./configuration.md)** — every field, every environment variable, precedence.
3. **[Providers](./providers.md)** — Groq, Qwen, OpenAI, local; models, keys, voices, limits.
4. **[Realtime mode](./realtime.md)** — speech-to-speech with Qwen Audio, OpenAI, Gemini Live.
5. **[The orb](./orb.md)** — the grid, the styles, the states, and how to tune it.
6. **[Architecture](./architecture.md)** — how the pieces fit and why.
7. **[Troubleshooting](./troubleshooting.md)** — when nothing plays.
8. **[Contributing](./contributing.md)** — setup, conventions, adding a provider.

## Quick reference

| Command | Purpose |
| --- | --- |
| `/voice` · `ctrl+v` | Open or end the call |
| `/voice-settings` | Change anything, persisted |
| `/voice-setup` | Guided first run with presets |
| `/voice-doctor` | Providers, keys, orb, audio devices |
| `/voice-preview` | Preview the orb |
| `/voice-presets [id]` | List or apply presets |
| `/voice-model [provider/model]` | Set the voice planner model |
| `/voice-mute` · `alt+m` | Mute the microphone |
| `/voice-stop` | Stop speaking |
| `/voice-stage` | Open the stage without starting a call |
| `/voice-talk` · `alt+space` | Start or send a push-to-talk utterance |

## One-paragraph summary

Your voice goes to a speech recognizer, a fast voice planner decides whether to answer or to hand
work to your OpenCode session, and the answer is spoken back. The planner can call `ask_opencode`,
which runs the instruction in the session, waits for the real agent to finish, and returns its prose
to be spoken. Nothing is invented: the voice is a front end, the session is the worker. Every stage —
recognizer, planner, synthesizer, and an optional realtime speech-to-speech connection — is
configurable from inside the TUI and can be swapped for a different vendor.

# Contributing

## Setup

```bash
git clone https://github.com/QwErTy-2117/opencode-qwen-voice
cd opencode-qwen-voice
npm install
npm test
npm run typecheck
```

Point a local OpenCode at the checkout by using the absolute path in `cli.json`:

```json
{ "package": "/absolute/path/to/opencode-qwen-voice", "options": {} }
```

The TUI hot-reloads local plugins on save, so `/reload` is rarely needed.

## Ground rules

- **Keep the core pure.** `orb.ts`, `audio.ts`, `config.ts`, `presets.ts` and `engine.ts` must not
  import the terminal, spawn processes, or read the environment at call time (pass it in). That is
  what keeps the suite fast and hermetic.
- **Inject side effects.** New effects go in `controller.ts` or `providers.ts` and are passed into the
  engine, so tests can stub them.
- **Fail loudly at the edge, softly in the UI.** Provider errors carry status and response detail. The
  UI shows a short status and logs the full message.
- **No new runtime dependencies** without a strong reason. The plugin ships as source and relies on
  the host's modules.

## Adding a provider

1. Add the id to the list in `src/config.ts` (`STT_PROVIDERS`, `LLM_PROVIDERS`, `TTS_PROVIDERS`, or
   `REALTIME_PROVIDERS`).
2. Implement the branch in `src/providers.ts` (or a `RealtimeSession` subclass in
   `src/realtime.ts`).
3. Add a preset in `src/presets.ts`.
4. Add a test with a stub `fetch` or stub `deps`. No key, no network.
5. Document it in `docs/providers.md` and, if it needs special setup, `docs/getting-started.md`.

## Adding an orb style

Add a case to `intensityAt` in `src/orb.ts`, add the id to `ORB_STYLES` in `src/config.ts`, and add a
test asserting the center is lit and the corners are blank.

## Tests

```bash
npm test                  # all
node --test test/core.test.ts
```

Conventions:

- Pure functions get table-style tests over edge cases (empty input, single oversized word, extreme
  levels).
- The engine gets scenario tests: an utterance, a tool call, direct mode, mute, history bounds,
  provider failure.
- Anything that touches the wire asserts the exact request body, because that is the contract that
  breaks when a vendor changes.

## Style

- TypeScript, ESM, `.ts` / `.tsx` extensions in imports (the host resolves them).
- No semicolons, double quotes, two-space indent — match the existing files.
- Comments explain *why*, especially the terminal quirks (cell aspect, Enter handling) that are not
  obvious from the code.

## Docs

Every user-visible setting needs a row in `docs/configuration.md`. Every command needs an entry in
the README table and `docs/getting-started.md`. Run a spell check before sending a PR; the docs are
part of the product.

## Release

1. Update `CHANGELOG.md`.
2. Bump `version` in `package.json`.
3. `npm run check`.
4. `npm publish`.
5. Tag `vX.Y.Z` and push.

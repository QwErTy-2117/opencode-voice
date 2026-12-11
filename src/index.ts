// Server part. Deliberately small: the voice call itself runs in the TUI, where
// the microphone and speaker are. The server exposes a typed RPC so other
// plugins and clients can ask whether a call is open and make the agent speak.
//
// There is no microphone in the server, so `say` is a no-op unless the TUI's
// controller is reachable through shared settings. It still reports honestly.

import { Plugin } from "@opencode/plugin"
import { Voice } from "./rpc.ts"

export default Plugin.define({
  id: "opencode-voice",
  async setup(ctx) {
    const settings = await ctx.storage.get("last-status").catch(() => undefined)
    void settings
    await ctx.rpc.register(Voice, {
      status: async () => {
        const status = (await ctx.storage.get("last-status").catch(() => undefined)) as
          | {
              enabled?: boolean
              callActive?: boolean
              state?: string
              muted?: boolean
              stt?: string
              llm?: string
              tts?: string
              realtime?: string
            }
          | undefined
        return {
          enabled: status?.enabled ?? true,
          callActive: status?.callActive ?? false,
          state: status?.state ?? "idle",
          muted: status?.muted ?? false,
          stt: status?.stt ?? "unknown",
          llm: status?.llm ?? "unknown",
          tts: status?.tts ?? "unknown",
          realtime: status?.realtime ?? "none",
        }
      },
      say: async () => ({ spoken: false }),
    })
  },
})

// Typed contract other plugins and clients can import without loading this
// plugin's implementation (`opencode-qwen-voice/rpc`).

import { Rpc } from "@opencode/plugin/rpc"

export const Voice = Rpc.define({
  id: "qwen-voice",
  methods: {
    status: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          callActive: { type: "boolean" },
          state: { type: "string" },
          muted: { type: "boolean" },
          stt: { type: "string" },
          llm: { type: "string" },
          tts: { type: "string" },
          realtime: { type: "string" },
        },
        required: ["enabled", "callActive", "state", "muted", "stt", "llm", "tts", "realtime"],
        additionalProperties: false,
      },
    },
    say: {
      input: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { spoken: { type: "boolean" } },
        required: ["spoken"],
        additionalProperties: false,
      },
    },
  },
  events: {
    "call.started": {
      schema: { type: "object", additionalProperties: false },
    },
    "call.ended": {
      schema: { type: "object", additionalProperties: false },
    },
  },
})

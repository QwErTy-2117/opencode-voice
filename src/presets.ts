// Presets. Each preset is a partial config that can be applied verbatim from
// `/voice-settings → Presets`, the command line, or `qwen-voice.json`.
//
// The default preset is Groq end to end, which is what the plugin is built
// around: Whisper for speech in, an open-weight chat model for the voice
// planner, Orpheus for speech out. Every other preset exists so that a user can
// swap any single stage, including to the providers the original
// qwen-audio-agent supports.

import type { VoiceConfig } from "./config.ts"

export type Preset = {
  id: string
  label: string
  description: string
  docs?: string
  patch: {
    stt?: Partial<VoiceConfig["stt"]>
    llm?: Partial<VoiceConfig["llm"]>
    tts?: Partial<VoiceConfig["tts"]>
    realtime?: Partial<VoiceConfig["realtime"]>
    mode?: VoiceConfig["mode"]
  }
}

export const PRESETS: Preset[] = [
  {
    id: "groq",
    label: "Groq (default)",
    description: "Whisper large-v3-turbo in, GPT-OSS out, Orpheus voice out. One GROQ_API_KEY.",
    patch: {
      mode: "agent",
      stt: { provider: "groq", model: "whisper-large-v3-turbo", baseUrl: "", apiKeyEnv: "GROQ_API_KEY" },
      llm: { provider: "groq", model: "openai/gpt-oss-120b", baseUrl: "", apiKeyEnv: "GROQ_API_KEY" },
      tts: {
        provider: "groq",
        model: "canopylabs/orpheus-v1-english",
        voice: "troy",
        baseUrl: "",
        apiKeyEnv: "GROQ_API_KEY",
        format: "wav",
        maxChars: 200,
      },
      realtime: { provider: "none" },
    },
  },
  {
    id: "groq-whisper-large",
    label: "Groq · accuracy",
    description: "Whisper large-v3 instead of turbo when transcripts matter more than latency.",
    patch: {
      stt: { provider: "groq", model: "whisper-large-v3", baseUrl: "", apiKeyEnv: "GROQ_API_KEY" },
    },
  },
  {
    id: "qwen-dashscope",
    label: "Qwen · DashScope",
    description: "Qwen3-ASR in, Qwen chat out, CosyVoice out. Needs DASHSCOPE_API_KEY.",
    docs: "https://bailian.console.aliyun.com/?tab=model#/api-key",
    patch: {
      mode: "agent",
      stt: { provider: "dashscope", model: "qwen3-asr-flash", baseUrl: "", apiKeyEnv: "DASHSCOPE_API_KEY" },
      llm: { provider: "dashscope", model: "qwen3-max", baseUrl: "", apiKeyEnv: "DASHSCOPE_API_KEY" },
      tts: {
        provider: "dashscope",
        model: "qwen-tts",
        voice: "Cherry",
        baseUrl: "",
        apiKeyEnv: "DASHSCOPE_API_KEY",
        format: "wav",
        maxChars: 400,
      },
      realtime: { provider: "none" },
    },
  },
  {
    id: "qwen-realtime",
    label: "Qwen Audio Realtime",
    description: "Speech-to-speech through Qwen-Audio Realtime. Bypasses STT/LLM/TTS entirely.",
    docs: "https://github.com/QwenAudio/qwen-audio-agent/blob/main/docs/voice-frontends/qwen-audio-realtime.md",
    patch: {
      mode: "agent",
      realtime: {
        provider: "dashscope",
        model: "qwen-audio-3.1-realtime-plus",
        url: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
        apiKeyEnv: "DASHSCOPE_API_KEY",
        voice: "",
        inputSampleRate: 16000,
        outputSampleRate: 24000,
      },
    },
  },
  {
    id: "openai-realtime",
    label: "OpenAI Realtime",
    description: "GPT Realtime speech-to-speech, the same envelope the upstream agent uses.",
    docs: "https://github.com/QwenAudio/qwen-audio-agent/blob/main/docs/voice-frontends/openai-realtime.md",
    patch: {
      mode: "agent",
      realtime: {
        provider: "openai",
        model: "gpt-realtime-2.1",
        url: "wss://api.openai.com/v1/realtime",
        apiKeyEnv: "OPENAI_API_KEY",
        voice: "",
        inputSampleRate: 24000,
        outputSampleRate: 24000,
      },
    },
  },
  {
    id: "google-live",
    label: "Google Gemini Live",
    description: "Gemini Live speech-to-speech with live video support upstream.",
    docs: "https://github.com/QwenAudio/qwen-audio-agent/blob/main/docs/voice-frontends/google-live.md",
    patch: {
      mode: "agent",
      realtime: {
        provider: "google",
        model: "gemini-3.8-live",
        url: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
        apiKeyEnv: "GOOGLE_API_KEY",
        voice: "Puck",
        inputSampleRate: 16000,
        outputSampleRate: 24000,
      },
    },
  },
  {
    id: "openai-pipeline",
    label: "OpenAI · pipeline",
    description: "Whisper + GPT + OpenAI speech, all through one OPENAI_API_KEY.",
    patch: {
      mode: "agent",
      stt: { provider: "openai", model: "whisper-1", baseUrl: "", apiKeyEnv: "OPENAI_API_KEY" },
      llm: { provider: "openai", model: "gpt-5-mini", baseUrl: "", apiKeyEnv: "OPENAI_API_KEY" },
      tts: {
        provider: "openai",
        model: "gpt-4o-mini-tts",
        voice: "alloy",
        baseUrl: "",
        apiKeyEnv: "OPENAI_API_KEY",
        format: "wav",
        maxChars: 1500,
      },
      realtime: { provider: "none" },
    },
  },
  {
    id: "local",
    label: "Local only",
    description: "A local OpenAI-compatible server for STT and LLM, plus a local TTS command.",
    patch: {
      mode: "agent",
      stt: {
        provider: "local",
        model: "whisper-1",
        baseUrl: "http://127.0.0.1:8080/v1",
        apiKeyEnv: "LOCAL_API_KEY",
      },
      llm: {
        provider: "openai-compatible",
        model: "local-model",
        baseUrl: "http://127.0.0.1:8080/v1",
        apiKeyEnv: "LOCAL_API_KEY",
      },
      tts: {
        provider: "command",
        command: `piper --model {model} --output_file {out} -- "$(printf %s {text} | sed 's/"/\\\\"/g')"`,
        format: "wav",
        maxChars: 800,
      },
      realtime: { provider: "none" },
    },
  },
]

export function findPreset(id: string) {
  return PRESETS.find((preset) => preset.id === id)
}

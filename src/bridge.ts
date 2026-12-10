// The bridge to the real OpenCode session.
//
// Two jobs:
//   1. `askOpencode` sends a self-contained instruction into the session and
//      waits for the turn to finish, then returns the final assistant text.
//   2. `readLatestAssistant` collects streamed assistant text so the call can
//      speak replies that the *user* triggered by typing in the normal prompt.

import type { OpenCodeClient } from "@opencode/client"

export type SessionTextMessage = {
  type?: string
  text?: string
  content?: Array<{ type?: string; text?: string }>
}

/** Extract plain prose from one projected message, skipping tools and reasoning. */
export function messageText(message: SessionTextMessage) {
  if (message.type === "user") return String(message.text ?? "")
  if (!Array.isArray(message.content)) return ""
  return message.content
    .filter((part) => part?.type === "text")
    .map((part) => String(part?.text ?? ""))
    .join("\n")
    .trim()
}

/** The last assistant message of the current turn, as plain prose. */
export function latestAssistantText(messages: SessionTextMessage[]) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.type === "user") return ""
    if (message.type !== "assistant") continue
    const text = messageText(message)
    if (text) return text
  }
  return ""
}

export type AskOptions = {
  client: OpenCodeClient
  sessionID: string
  instruction: string
  signal: AbortSignal
  /** How long to wait for a turn before giving up. */
  timeoutMs?: number
  /** Poll interval for the fallback path. */
  pollMs?: number
  log?: (message: string, level?: "debug" | "info" | "warn" | "error") => void
}

/**
 * Send the instruction and wait for the session to settle, then read the
 * assistant text produced after the prompt. Uses the server's wait endpoint
 * when it exists and falls back to status polling so older servers still work.
 */
export async function askOpencode(options: AskOptions): Promise<string> {
  const { client, sessionID, instruction, signal } = options
  const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000
  const pollMs = options.pollMs ?? 500

  const before = await readMessages(client, sessionID, signal)
  const beforeCount = before.length
  const beforeIDs = new Set(before.map((message, index) => messageID(message, index)))

  await client.session.prompt({ sessionID, text: instruction }, { signal })

  const deadline = Date.now() + timeoutMs
  const settled = await waitForIdle({ client, sessionID, signal, deadline, pollMs, log: options.log })
  if (!settled) options.log?.("Timed out waiting for the session to finish", "warn")

  const after = await readMessages(client, sessionID, signal)
  return lastAssistantAfter(after, beforeCount, beforeIDs)
}

function messageID(message: Record<string, unknown>, index: number) {
  const id = (message as { id?: unknown }).id
  return typeof id === "string" ? id : `index:${index}`
}

/** Assistant prose that appeared after the prompt, oldest first, joined. */
export function lastAssistantAfter(messages: SessionTextMessage[], beforeCount: number, beforeIDs: Set<string>) {
  const fresh = messages.filter((message, index) => {
    if (index >= beforeCount) return true
    return !beforeIDs.has(messageID(message as Record<string, unknown>, index))
  })
  const texts = fresh
    .filter((message) => message.type === "assistant")
    .map((message) => messageText(message))
    .filter(Boolean)
  if (texts.length > 0) return texts.join("\n\n")
  return latestAssistantText(messages)
}

async function readMessages(client: OpenCodeClient, sessionID: string, signal: AbortSignal) {
  const response = await client.session.context({ sessionID }, { signal })
  return (response as unknown as SessionTextMessage[]) ?? []
}

async function waitForIdle(input: {
  client: OpenCodeClient
  sessionID: string
  signal: AbortSignal
  deadline: number
  pollMs: number
  log?: AskOptions["log"]
}) {
  const { client, sessionID, signal, deadline, pollMs } = input
  // Preferred: block on the server's own wait, which resolves when the turn ends.
  try {
    const experimental = (client as unknown as { experimental?: { session?: { wait?: unknown } } }).experimental
    if (typeof experimental?.session?.wait === "function") {
      const remaining = Math.max(1, deadline - Date.now())
      await withTimeout(
        (experimental.session.wait as (value: { sessionID: string }, options: { signal: AbortSignal }) => Promise<void>)(
          { sessionID },
          { signal },
        ),
        remaining,
      )
      return true
    }
  } catch (error) {
    if (signal.aborted) throw error
    input.log?.(`session.wait unavailable: ${error instanceof Error ? error.message : String(error)}`, "debug")
  }

  // Fallback: poll the active-session map until this session drops out of it.
  while (Date.now() < deadline) {
    if (signal.aborted) return false
    try {
      const active = (await client.session.active({ signal })) as Record<string, { type?: string }>
      const status = active?.[sessionID]?.type
      if (!status || status !== "running") return true
    } catch (error) {
      input.log?.(`status poll failed: ${error instanceof Error ? error.message : String(error)}`, "debug")
    }
    await sleep(pollMs, signal)
  }
  return false
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(finish, ms)
    function finish() {
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    signal.addEventListener("abort", finish, { once: true })
  })
}

export function withTimeout<T>(value: Promise<T>, ms: number) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out after ${Math.round(ms / 1000)}s`)), ms)
    value.then(
      (result) => {
        clearTimeout(timer)
        resolve(result)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

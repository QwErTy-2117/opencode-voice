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
  content?: Array<{ type?: string; text?: string; path?: string; filePath?: string; input?: Record<string, unknown> }>
}

/**
 * A short digest of the session the call belongs to.
 *
 * A call started in a session that already has history must not begin with
 * amnesia: the voice planner is told the session title, the last few exchanges,
 * and the files it has touched, so "fix that" or "what about the other one"
 * mean something. The digest is recomputed whenever the call opens or the
 * normal prompt is used, so chatting outside a call does not leave the planner
 * behind.
 */
export type SessionBriefing = {
  title: string
  /** The most recent user instructions, oldest first, trimmed to one line each. */
  requests: string[]
  /** The assistant's most recent answers, aligned with `requests`. */
  answers: string[]
  /** Paths named in recent tool activity, deduplicated. */
  files: string[]
  /** True when the session had anything worth telling the planner. */
  present: boolean
}

const MAX_TURNS = 6
const MAX_FILES = 8
const LINE = 240

/** Read the session's history and reduce it to a briefing. */
export async function briefSession(options: {
  client: OpenCodeClient
  sessionID: string
  signal?: AbortSignal
  log?: (message: string, level?: "debug" | "info" | "warn" | "error") => void
}): Promise<SessionBriefing | undefined> {
  const { client, sessionID, signal } = options
  let title = ""
  let messages: SessionTextMessage[] = []
  try {
    const info = await client.session.get({ sessionID }, { signal })
    title = typeof info?.title === "string" ? info.title : ""
  } catch (error) {
    options.log?.(`could not read the session title: ${messageOf(error)}`, "debug")
  }
  try {
    messages = await readMessages(client, sessionID, signal ?? new AbortController().signal)
  } catch (error) {
    options.log?.(`could not read the session history: ${messageOf(error)}`, "debug")
    return undefined
  }

  const requests: string[] = []
  const answers: string[] = []
  const files = new Set<string>()
  for (const message of messages) {
    for (const file of messageFiles(message)) {
      if (files.size < MAX_FILES) files.add(file)
    }
    if (message.type === "user") {
      const text = condense(String(message.text ?? ""))
      if (text) requests.push(text)
      continue
    }
    const text = condense(messageText(message))
    if (text) answers.push(text)
  }

  const tail = (list: string[]) => list.slice(-MAX_TURNS)
  const briefing: SessionBriefing = {
    title: condense(title, 120),
    requests: tail(requests),
    answers: tail(answers),
    files: [...files],
    present: Boolean(title || requests.length || answers.length || files.size),
  }
  return briefing.present ? briefing : undefined
}

/** Render a briefing into a compact system-prompt section. */
export function briefingPrompt(briefing: SessionBriefing | undefined) {
  if (!briefing) return ""
  const lines: string[] = ["", "", "## The session you are in", ""]
  if (briefing.title) lines.push(`Title: ${briefing.title}`)
  if (briefing.requests.length > 0) {
    lines.push("", "Recent requests the user made in the prompt:")
    for (const request of briefing.requests) lines.push(`- ${request}`)
  }
  if (briefing.answers.length > 0) {
    lines.push("", "What the coding agent answered:")
    for (const answer of briefing.answers.slice(-3)) lines.push(`- ${answer}`)
  }
  if (briefing.files.length > 0) {
    lines.push("", `Files recently involved: ${briefing.files.join(", ")}`)
  }
  lines.push(
    "",
    "Use this only to understand what the user means. The coding agent still owns the code: anything that needs files, the shell, tests, or a change goes through ask_opencode.",
  )
  return lines.join("\n")
}

function condense(text: string, limit = LINE) {
  const clean = text.replace(/```[\s\S]*?```/g, " ").replace(/\s+/g, " ").trim()
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

/** Paths from a message's tool calls, when the projection carries them. */
export function messageFiles(message: SessionTextMessage) {
  const found: string[] = []
  const record = message as unknown as Record<string, unknown>
  const consider = (value: unknown) => {
    if (typeof value !== "string") return
    for (const match of value.matchAll(/[\w@./-]+\.(?:ts|tsx|js|jsx|json|md|py|rs|go|java|kt|cs|cpp|c|h|hpp|css|html|yml|yaml|toml|sh|sql)\b/g)) {
      found.push(match[0])
    }
  }
  if (Array.isArray(record.content)) {
    for (const part of record.content as Array<Record<string, unknown>>) {
      consider(part?.path)
      consider(part?.filePath)
      // Tool input is either a JSON string or an object of arguments.
      if (typeof part?.input === "string") consider(part.input)
      if (part?.input && typeof part.input === "object") {
        for (const value of Object.values(part.input as Record<string, unknown>)) {
          if (typeof value === "string") consider(value)
        }
      }
      // Prose often names the file it changed; that is worth knowing too.
      if (typeof part?.text === "string") consider(part.text)
    }
  }
  return found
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

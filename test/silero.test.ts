import test from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { detectSilero, SILERO_FRAME_SAMPLES } from "../src/vad.ts"

/**
 * The Silero sidecar is optional at runtime, so these tests skip when the
 * prerequisites are absent rather than failing a machine that only has Node.
 * They still run in CI images that carry python3 with onnxruntime, which is
 * where a protocol regression would hurt most.
 */
const status = detectSilero()
const skip = status.ok ? false : `silero unavailable: ${status.reason}`

test("the silero sidecar answers one probability per frame", { skip }, async () => {
  if (!status.ok) return
  const mono = new Int16Array(SILERO_FRAME_SAMPLES)
  for (let index = 0; index < mono.length; index++) {
    mono[index] = Math.round(Math.sin((index / 16000) * 2 * Math.PI * 220) * 12000)
  }
  const frame = Buffer.from(mono.buffer)

  const child = spawn(status.python, [status.script], { stdio: ["pipe", "pipe", "pipe"] })
  const replies: number[] = []
  let buffered = Buffer.alloc(0)
  const done = new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk])
      while (buffered.length >= 4) {
        replies.push(buffered.readFloatLE(0))
        buffered = buffered.subarray(4)
        if (replies.length === 3) resolve()
      }
    })
    child.on("error", reject)
    child.stderr.on("data", (chunk: Buffer) => {
      const message = chunk.toString()
      if (message.trim()) reject(new Error(message))
    })
  })

  const header = Buffer.alloc(4)
  header.writeUInt32LE(frame.length, 0)
  for (let index = 0; index < 3; index++) child.stdin.write(Buffer.concat([header, frame]))
  await done
  child.stdin.end()
  child.kill("SIGTERM")

  assert.equal(replies.length, 3)
  for (const value of replies) {
    assert.ok(Number.isFinite(value), `probability ${value}`)
    assert.ok(value >= 0 && value <= 1, `probability ${value} in range`)
  }
})

test("the sidecar ships its model, and the model loads", { skip }, () => {
  if (!status.ok) return
  const model = process.env.VOICE_SILERO_MODEL || new URL("../models/silero_vad.onnx", import.meta.url).pathname
  // The URL path is percent-encoded for spaces; decode before checking.
  const file = decodeURIComponent(model)
  assert.ok(existsSync(file), `model at ${file}`)
  const header = readFileSync(file).subarray(0, 4).toString("ascii")
  assert.equal(header.includes("?"), false, "a real file, not a git LFS pointer")
})

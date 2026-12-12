import test from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { SileroVad, detectSilero, SILERO_FRAME_SAMPLES, sileroModelPath } from "../src/vad.ts"

/**
 * The Silero sidecar is optional at runtime, so these tests skip when the
 * prerequisites are absent rather than failing a machine that only has Node.
 * They still run where python3 ships with numpy and onnxruntime, which is where
 * a protocol regression would hurt most.
 */
const status = detectSilero()
const skip = status.ok ? false : `silero unavailable: ${status.reason}`

/** Never let a wedged child hang the suite: kill it and fail loudly. */
function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms).unref?.()
    }),
  ])
}

test("the silero sidecar answers one probability per frame", { skip, timeout: 30000 }, async () => {
  if (!status.ok) return
  const mono = new Int16Array(SILERO_FRAME_SAMPLES)
  for (let index = 0; index < mono.length; index++) {
    mono[index] = Math.round(Math.sin((index / 16000) * 2 * Math.PI * 220) * 12000)
  }
  const frame = Buffer.from(mono.buffer)

  const child = spawn(status.python, [status.script], { stdio: ["pipe", "pipe", "pipe"] })
  const replies: number[] = []
  let buffered = Buffer.alloc(0)
  let stderr = ""

  const done = new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk])
      while (buffered.length >= 4) {
        replies.push(buffered.readFloatLE(0))
        buffered = buffered.subarray(4)
        if (replies.length === 3) resolve()
      }
    })
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-500)
    })
    child.on("error", reject)
    child.on("close", (code) => {
      if (replies.length < 3) reject(new Error(stderr.trim() || `sidecar exited ${code}`))
    })
  })

  try {
    const header = Buffer.alloc(4)
    header.writeUInt32LE(frame.length, 0)
    for (let index = 0; index < 3; index++) child.stdin.write(Buffer.concat([header, frame]))
    await withTimeout(done, 25000, "silero sidecar")
  } finally {
    try {
      child.stdin.end()
    } catch {}
    child.kill("SIGKILL")
  }

  assert.equal(replies.length, 3)
  for (const value of replies) {
    assert.ok(Number.isFinite(value), `probability ${value}`)
    assert.ok(value >= 0 && value <= 1, `probability ${value} in range`)
  }
})

test("a sidecar that stops answering does not hang the microphone", { skip, timeout: 20000 }, async () => {
  if (!status.ok) return
  // A stand-in that passes the deps probe, then reads the first frame and never
  // replies. The client must give up instead of leaving capture deaf forever.
  const shim = `#!/bin/sh
case "$2" in *"import numpy"*) exec "${status.python}" -c "import numpy, onnxruntime";; esac
exec sleep 30
`
  const dir = await mkdtemp(path.join(tmpdir(), "voice-shim-"))
  const python = path.join(dir, "python3")
  await writeFile(python, shim, { mode: 0o755 })

  const session = new SileroVad(path.join(dir, "unused.py"), python)
  try {
    assert.equal(session.running, true, "the client thinks the sidecar started")
    const started = Date.now()
    assert.equal(await session.score(Buffer.alloc(2048)), 0, "a wedged score degrades to no speech")
    const elapsed = Date.now() - started
    assert.ok(elapsed < 8000, `gave up after ${elapsed} ms`)
    assert.match(session.reason, /did not answer/, session.reason)
  } finally {
    session.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("the sidecar ships a real model, not an LFS pointer", { skip }, () => {
  if (!status.ok) return
  const file = process.env.VOICE_SILERO_MODEL || sileroModelPath()
  assert.ok(existsSync(file), `model at ${file}`)
  const header = readFileSync(file).subarray(0, 4).toString("latin1")
  assert.equal(header.includes("version https"), false, "a real file, not a git LFS pointer")
})

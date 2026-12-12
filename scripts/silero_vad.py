#!/usr/bin/env python3
"""Silero VAD sidecar for opencode-voice.

Scores 16 kHz mono PCM16LE for speech. The plugin keeps all utterance timing;
this process only answers "how speech-like is this chunk?".

Wire protocol on stdin/stdout (binary, little-endian, no delimiters):

    request  : uint32 payload_len | payload
               payload_len == 0  -> reset the recurrent state, no audio
               otherwise         -> payload_len bytes of PCM16LE
    response : float32 speech probability in 0..1

Audio is fed in 1024-sample (64 ms) chunks, which is what Silero v5 expects at
16 kHz. A missing model or runtime is reported on stderr with a non-zero exit
code, so the plugin can fall back to its RMS gate without guessing.

Model lookup order:
  1. $VOICE_SILERO_MODEL
  2. <repo>/models/silero_vad.onnx, shipped with the plugin
  3. <site-packages>/silero_vad/data/silero_vad.onnx (if the pip package exists)
  4. ~/.local/share/opencode/voice/silero_vad.onnx
"""

from __future__ import annotations

import os
import struct
import sys

FRAME_SAMPLES = 1024
SAMPLE_RATE = 16000


def fail(message: str) -> "None":
    sys.stderr.write(f"silero-vad: {message}\n")
    sys.stderr.flush()
    raise SystemExit(1)


def find_model() -> str:
    override = os.environ.get("VOICE_SILERO_MODEL")
    if override:
        return override
    try:
        import silero_vad  # type: ignore

        bundled = os.path.join(os.path.dirname(silero_vad.__file__), "data", "silero_vad.onnx")
        if os.path.exists(bundled):
            return bundled
    except Exception:
        pass
    here = os.path.dirname(os.path.abspath(__file__))
    bundled = os.path.join(here, "..", "models", "silero_vad.onnx")
    if os.path.exists(bundled):
        return os.path.normpath(bundled)
    home = os.path.expanduser("~")
    data_home = os.environ.get("XDG_DATA_HOME") or os.path.join(home, ".local", "share")
    return os.path.join(data_home, "opencode", "voice", "silero_vad.onnx")


def read_exactly(stream, size: int) -> bytes:
    buffer = b""
    while len(buffer) < size:
        chunk = stream.read(size - len(buffer))
        if not chunk:
            return b""
        buffer += chunk
    return buffer


def main() -> None:
    model = find_model()
    if not os.path.exists(model):
        fail(f"model not found at {model} (set VOICE_SILERO_MODEL or download it)")

    try:
        import numpy as np
        import onnxruntime as ort
    except Exception as error:  # pragma: no cover - environment problem
        fail(f"python deps missing (numpy, onnxruntime): {error}")

    try:
        session = ort.InferenceSession(model, providers=["CPUExecutionProvider"])
    except Exception as error:  # pragma: no cover
        fail(f"could not load {model}: {error}")

    inputs = {item.name for item in session.get_inputs()}
    if not {"input", "state"} <= inputs:
        fail(f"unexpected model inputs: {sorted(inputs)}")

    state = np.zeros((2, 1, 128), dtype=np.float32)
    feed = {"input": None, "state": state}
    if "sr" in inputs:
        feed["sr"] = np.array(SAMPLE_RATE, dtype=np.int64)

    stdin = sys.stdin.buffer
    stdout = sys.stdout.buffer

    while True:
        header = read_exactly(stdin, 4)
        if len(header) < 4:
            break
        (length,) = struct.unpack("<I", header)
        if length == 0:
            state = np.zeros((2, 1, 128), dtype=np.float32)
            feed["state"] = state
            continue
        payload = read_exactly(stdin, length)
        if len(payload) < length:
            break
        samples = np.frombuffer(payload, dtype="<i2").astype(np.float32) / 32768.0
        try:
            result, state = session.run(None, {**feed, "input": samples.reshape(1, -1)})
        except Exception as error:  # pragma: no cover
            fail(f"inference failed: {error}")
        feed["state"] = state
        stdout.write(struct.pack("<f", float(result[0][0])))
        stdout.flush()


if __name__ == "__main__":
    main()

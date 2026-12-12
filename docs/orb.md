# The meter

The call's face is a **thin capsule** above the typing bar, modelled on
[Hex](https://github.com/anomalyco/hex)'s capture capsule (`design/capture_capsule.sigil`): one
pill, a live meter on the left, the call state, up to three captions, then `mute` and `close`.

```
 ▁▁▁▁▁▁▁▁▁  ●  listening                                       mute  ×
 you   Hello, the voice pipeline is working.
 agent Great to hear! Let me know if you need anything.
```

It is a voice agent, not a transcription app: the lead is what the call is doing, and the captions
are capped at three lines so the exchange reads at a glance instead of filling the screen.

## The meter

A row of block characters (`▁▂▃▄▅▆▇█`). While listening it draws the **real per-band
energy** of the captured audio — a small DFT over each 20 ms frame, nine log-spaced bands from
80 Hz to 6 kHz — so the shape follows each syllable instead of always being the same bell curve:

| State | Meter | Glyph |
| --- | --- | --- |
| `listening` | The microphone's own spectrum, band by band. | `●` red |
| `thinking` (agent working) | The microphone's spectrum, because you can still talk. | `◐` accent |
| `thinking` (voice model) | A slow travelling pulse. | `◐` accent |
| `speaking` | A faster ripple. | `◉` green |
| `connecting` | A gentle drift. | `◌` muted |
| `muted` | Flat and quiet. | `◆` amber |
| `idle` | Rests low. | `○` muted |
| `error` | Rests low; the glyph and status explain. | `✕` red |

The meter animates on `renderer.onAnimationTick`, the renderer's shared clock, so it stops with the
renderer. `orb.fps` sets the rate and `orb.audioReactive` turns the microphone response off, leaving
the state animation alone. `ui.showOrb` hides the meter for a text-only capsule.

## The orb

An orb still exists as a standalone preview (`/voice-preview`, and `orb.ts`): a **32×32 grid of
ASCII dots** — 1024 characters — drawn from a distance field, with no images and no extra packages.

```
            .·∙∙∙∙∙∙∙∙·.
         .·∙∙∙··....··∙∙∙·.
        ·∙∙·..·······...·∙∙·
       ·∙·..·•••∙∙∙∙···...·∙·
      .∙·..··•••∙••∙∙∙···..·∙.
      ·∙...··∙∙••••••∙∙··...∙·    ← listening
      ·∙...··∙∙••••••∙∙··...∙·    ← agent: "on it"
      .∙·..···∙∙∙••∙∙∙···..·∙.
       ·∙·...···∙∙∙∙···...∙·.
        ·∙∙·...······...∙∙∙
         .∙·◦··....··◦∙·.
            .··◦······◦··.
```

`renderOrbFrame` returns the 32×32 grid. `renderOrbLines` merges row pairs so the orb reads round in
a terminal while all 1024 dots still contribute. Every orb state is covered by tests.

## States

| State | Look |
| --- | --- |
| `idle` | Gentle breathing, dim interior. |
| `listening` | Brighter, radius follows microphone level, grain. |
| `thinking` | A spark orbits the rim. |
| `speaking` | Radius pulses with playback level. |
| `muted` | A standby power ring: open ring, centre empty. |
| `connecting` | Radius throbs. |
| `error` | Diagonal gashes. |

State changes come from the engine, not from timers in the view, so what the orb shows is what the
call is actually doing.

## Styles

`orb.style` selects the field:

- `orb` — a lit sphere: soft falloff, bright rim, one specular dot. Default.
- `pulse` — a solid core with a halo.
- `wave` — a rippling horizontal band, faded at the sides.
- `ring` — an outline only.
- `dots` — like `orb`, kept for compatibility with the original naming.

## Tuning

`/voice-settings → Meter` edits the frame rate, whether the meter follows the microphone, and
whether it shows at all. Each change applies immediately; the capsule picks it up on the next frame.

```json
{
  "orb": {
    "fps": 30,
    "audioReactive": true
  },
  "ui": {
    "showOrb": true
  }
}
```

- **`fps`** defaults to 24. On a slow terminal, 12 is calmer and cheaper.
- **`audioReactive`** makes the meter follow the microphone instead of only the state animation.
- **`showOrb: false`** hides the meter, leaving a text-only capsule.

The orb preview keeps its own knobs — `size` (8..64), `style`, `charset` (a brightness ramp such as
`" .#"`), and `palette` (a matching colour ramp, two or more entries to override the theme).

## Cost

Per frame the meter evaluates a handful of bars; the orb preview evaluates `size²` cells. Either way
it re-renders only while mounted, and on `renderer.onAnimationTick`, which stops with the renderer.

## Using it elsewhere

```ts
import { renderOrbFrame, renderOrbLines, renderOrbAscii } from "opencode-voice/orb"

const grid = renderOrbFrame({
  size: 32,
  style: "orb",
  charset: " .·∙•●",
  state: "listening",
  time: 1.4,
  level: 0.55,
})
console.log(renderOrbAscii(grid))
```

`stateLabel` maps a state to a short label, and `colorForLevel` picks the nearest palette stop for a
0..1 value.

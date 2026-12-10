# The orb

The orb is the call's face. It is a **32×32 grid of ASCII dots** — 1024 characters — drawn from a
distance field on the renderer's animation clock, with no images and no extra packages.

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

## Why 32×32 and half the lines

The grid is square, as specified: `renderOrbFrame({ size: 32 })` returns 32 strings of 32
characters.

Terminals are not square. A cell is roughly twice as tall as it is wide, so 32 lines of 32 dots
would look like a tall ellipse. The view calls `renderOrbLines`, which merges each pair of rows into
one visible line — 16 lines of 32 dots. Every dot still contributes: the brighter of the two wins.
The result is a round orb at the grid's full width.

Both functions are pure and tested. If you want the raw grid — for a bitmap renderer, a log, or a
GIF export — use `renderOrbFrame` directly.

## States

| State | Look |
| --- | --- |
| `idle` | Gentle breathing, dim interior. |
| `listening` | Brighter, radius follows microphone level, grain. |
| `thinking` | A spark orbits the rim. |
| `speaking` | Radius pulses with playback level. |
| `muted` | A flat bar across the orb. |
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

`/voice-settings → Orb` edits style, size, frame rate, and the brightness ramp. Each change is
applied immediately; the stage picks it up on the next frame.

```json
{
  "orb": {
    "size": 32,
    "fps": 30,
    "style": "orb",
    "charset": " .·∙•●",
    "palette": ["#14202b", "#2b6f8a", "#e6f7ff"],
    "audioReactive": true
  }
}
```

- **`charset`** is a brightness ramp, dimmest to brightest. Dots only by default. Any characters
  work; the length sets the number of shading steps. For a coarser look, use `" .#"`. For a
  braille-textured look, try `" ⠁⠿⣿"`.
- **`palette`** is the matching colour ramp for lines, top to bottom. Two or more entries are needed
  to override the theme-derived default. Colours follow the theme when the palette is short.
- **`size`** stays 32 unless you change it; 8 to 64 are accepted.
- **`fps`** defaults to 24. On a slow terminal, 12 is calmer and cheaper.
- **`audioReactive`** multiplies shading by microphone level inside the orb, so the orb breathes with
  your voice instead of scattering dots.

## Cost

Per frame the orb evaluates `size²` cells with a handful of arithmetic operations each — about a
thousand cheap calculations at 24 fps. The view only re-renders while the stage is mounted, and
`/voice-preview` runs a dialog-scoped clock that stops when the dialog closes.

If the terminal is narrower than the grid, `fitOrb` resamples it down without growing it, so the orb
never overflows the pane.

## Using it elsewhere

```ts
import { renderOrbFrame, renderOrbLines, renderOrbAscii } from "opencode-qwen-voice/orb"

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

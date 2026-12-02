# Clockwork world pack

The study of a Victorian inventor and horologist: machined gunmetal, aged brass with honest patina, rust-red jewel bearings and small amber filament lamps, lit by one warm lamp at 12 o'clock. Version 0.1.0 ships one recipe, the window case; the other parts on the clockwork part sheet follow in later versions. Built on the [world core](../../core/README.md).

## Apply it

1. Install with the [world install](../../install/README.md) (`--pack clockwork`), then load its `core.css` and `tokens.css`.
2. Put `class="world-clockwork"` on the root of the world (the project may toggle it, for example with a dark theme). Pack rules only match under it.
3. Put `clk-case` on the window's root element. The case is an overlay on its `::after`, so the element must be positioned (`relative`, `absolute` or `fixed`) and keep everything it holds 26px in from each edge (the band, `--clk-case-band`): padding for children in the flow, and the offsets of children placed against its edges. The overlay never takes a pointer.

```html
<html class="world-clockwork">
  <div class="app-window clk-case">…</div>
</html>
```

## Recipes

| Class             | Element     | Depth  | What it is                                                                                                                                                                                                                                                                      |
| ----------------- | ----------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `world-clockwork` | world root  | flat   | Scope only: defines the case tokens (`--clk-gunmetal`, `--clk-case-band`, `--clk-case-border`, `--clk-case-layer`)                                                                                                                                                              |
| `clk-case`        | window root | raised | Baked gunmetal 9-slice case as an overlay on the host's `::after`: 26px band, 48px corners with a gear cluster, lamp and rust-red jewels, the riveted arm repeated (`round`); solid gunmetal band as the fallback. Layer 30: above the host's children, below menus and dialogs |

## The case

- **Source:** cell 05 (frame corner) of `.gg/references/world/clockwork/clockwork-parts.png`, the clockwork part sheet, which draws only the top-left corner; and `clockwork-corner-bottom.png`, the same corner drawn again as the bottom-left corner with its light from above (generated 1 December 2026 from that cell flipped, at sheet scale, overlaying it at zero offset).
- **Corners (owner decisions, 1 December 2026):** every corner carries the gear cluster and the light stays at 12 o'clock. The top corner is mirrored across x for the top right; the lower corners come from the drawn bottom corner (`compose: { mirror: 'quad', bottom }`), mirrored across x for the bottom right. Flipping the top corner instead put its painted top light on the lower edges, and delight explained only 1.6% of the shading, so it could not take it out. Light from 12 o'clock is symmetric across x, so the x mirrors keep it right.
- **Join:** the two drawings disagree on the side arm's brass (band mean RGB 127/92/48 above the join, 175/125/61 below). `match: { band: 24, fade: [40, 85] }` scales the bottom corner's columns to the top's over 24 rows at the join and fades that out over rows 40–85 below it, across the arm rivet and the plate step, so the repeated arm has no seam.
- **Jewels:** the sheet draws the jewel bearings pink (OKLab hue 335–20°). `recolour` moves that band to the locked rust red `#a3461a` at strength 0.85, before the maps.
- **Geometry (sheet px, measured with luminance profiles and an NCC rivet template; numbers in `tools/world/bake/scenes/clockwork.mjs`):** corner plate x 85–291, y 428–646; vertical arm 128 px wide, horizontal arm 124 px; rivets at a 126 px pitch. The rect (83, 425, 297 × 297) ends each arm half a pitch past its rivet, so the mirrored rivets keep the pitch and the arms meet at the midpoint.
- **Slice:** 254 sheet px (127 render px at scale 0.5), drawn at `border-image-width: 48px`: 2.65 render px per CSS px, over the 2× floor. The corner holds the plate and each arm's first rivet; the 86 sheet px of plain arm between the rivets repeats.
- **Band:** the arm's inner edge falls 25.6 CSS px in, so the band is 26px. Sheet 02 (the workspace mock-up) shows a band of about 31 CSS px.
- **Alpha:** a traced keep-polygon (`mask`), the outer outline and the window cut, mirrored into all four corners. The centre is transparent (`fill: false`), so the window's content shows through.

## Fallbacks

- No raster (missing, blocked, slow): the solid gunmetal border (`--clk-gunmetal`).
- `forced-colors: active`: no raster; the band in the system text colour.
- Print: no case; the overlay is not drawn.
- `prefers-reduced-transparency: reduce`: the solid gunmetal band.
- `prefers-reduced-motion: reduce`: nothing in the pack moves.

## Sources

- The three reference images (sheet 02, the workspace mock-up; sheet 04, the part sheet; and the bottom corner) were generated for gg-framework-fork by the owner's agent with GPT Image from text prompts (the bottom corner from sheet 04's own corner cell, flipped, as its only reference); nothing was traced from a third-party product. Prompts sit beside each source in gg-framework-fork's `.gg/briefs/workshop/`.
- Bake method and ideas are credited in the [stone README](../stone/README.md#sources) and the [scenes README](../../bake/scenes/README.md#credits-ideas-only-link-only); no code was copied.
- Depth maps: [depth-anything.cpp](https://github.com/mudler/depth-anything.cpp/tree/14f7461) (MIT) with the Depth Anything 3 mono-large weights, run locally; only the baked raster ships.

## Elevated beyond the baseline

- The mock-up paints the case around a fixed window; here it is a 9-slice overlay that fits any window size, its riveted arm repeating whole (`round`) instead of stretching.
- One raster, about 24 KB against a 60 KB budget, relit under the app's one recorded light (12 o'clock, 62 degrees) and reproducible from its provenance.
- Every corner is lit from above: the lower corners come from a corner drawn that way, not a flipped copy carrying its light upside down.
- The overlay never takes a pointer, and it gives way to a solid band, the system colours or nothing under the fallbacks below.

## Reference

`.gg/references/world/clockwork/` (local only, never shipped): `clockwork.png` (sheet 02, the workspace mock-up), `clockwork-parts.png` (sheet 04, the part sheet) and `clockwork-corner-bottom.png` (the bottom corner). Re-bake: `node tools/world/bake/scenes/clockwork.mjs`.

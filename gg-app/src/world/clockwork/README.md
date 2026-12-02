# Clockwork world pack

The study of a Victorian inventor and horologist: machined gunmetal, aged brass with honest patina, rust-red jewel bearings and small amber filament lamps, lit by one warm lamp at 12 o'clock. Version 0.2.0 ships the window case and every other part on the clockwork part sheet as a baked face with its own recipe class; no project component uses the part faces yet. Built on the [world core](../../core/README.md).

## Apply it

1. Install with the [world install](../../install/README.md) (`--pack clockwork`), then load its `core.css` and `tokens.css`.
2. Put `class="world-clockwork"` on the root of the world (the project may toggle it, for example with a dark theme). Pack rules only match under it.
3. Put `clk-case` on the window's root element. The case is an overlay on its `::after`, so the element must be positioned (`relative`, `absolute` or `fixed`) and keep everything it holds 26px in from each edge (the band, `--clk-case-band`): padding for children in the flow, and the offsets of children placed against its edges. The overlay never takes a pointer.

```html
<html class="world-clockwork">
  <div class="app-window clk-case">…</div>
</html>
```

4. Put a part's class on the element that shows it (table below). Plates fill their box: give it the face's size (or one side and let the recipe's `aspect-ratio` set the other). The selector stop and code tab are 32 and 24 px tall and grow with their live label; their recipes set the label's inset so it clears the lamp and the lid.

```html
<span class="clk-gauge" role="img" aria-label="Context 40% used" style="inline-size: 40px"></span>
<div role="tablist">
  <button class="clk-selector" role="tab" aria-selected="true">Notes</button>
  <button class="clk-selector" role="tab" aria-selected="false">Tasks</button>
</div>
<span class="clk-code-tab">index.ts</span>
```

## Recipes

| Class             | Element     | Depth  | What it is                                                                                                                                                                                                                                                                             |
| ----------------- | ----------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `world-clockwork` | world root  | flat   | Scope only: defines the case tokens (`--clk-gunmetal`, `--clk-case-band`, `--clk-case-border`, `--clk-case-layer`)                                                                                                                                                                     |
| `clk-case`        | window root | raised | Baked gunmetal 9-slice case as an overlay on the host's `::after`: 26px band, 48px corners with a gear cluster, lamp and rust-red jewels, the riveted arm repeated (`round`); solid gunmetal band as the fallback. Layer 30: above the host's children, below menus and dialogs        |
| `clk-gauge`       | any box     | raised | Context gauge face, 40 × 40: cream enamel dial, brass bezel, needle as drawn                                                                                                                                                                                                           |
| `clk-escapement`  | any box     | raised | Escapement status dial face, 44 × 44: smoky enamel, brass bezel, escapement window, hand as drawn                                                                                                                                                                                      |
| `clk-lever`       | button      | raised | Send lever key face, 40 × 34: brass dome with an engraved arrow in a gunmetal collar with screw ears                                                                                                                                                                                   |
| `clk-rotary`      | button      | raised | Mode rotary switch face, 56 × 56, all four lamps dark; add `clk-rotary-lit` to light the top lamp (state pair `lit`)                                                                                                                                                                   |
| `clk-knob`        | button      | raised | Layout knob face, 28 × 28: knurled brass ring, gunmetal centre with a pane grid                                                                                                                                                                                                        |
| `clk-selector`    | tab, button | raised | Rail selector stop, 32 px tall, 9-slice (`border-image` fill) under its live label: lamp end 28px, right end 16px, the face between repeated (`round`); `aria-selected="true"` or `clk-selector-selected` lights the lamp (state pairs `selected`, `selected-class`); amber focus ring |
| `clk-lamp`        | any box     | raised | Amber filament lamp, 12 × 16, CSS glow                                                                                                                                                                                                                                                 |
| `clk-gem`         | any box     | raised | Cyan working gem, 12 × 12, CSS glow                                                                                                                                                                                                                                                    |
| `clk-medal`       | any box     | raised | Trophy medal on its oxblood ribbon, 40 × 54                                                                                                                                                                                                                                            |
| `clk-code-tab`    | any box     | raised | Code block file tab, 24 px tall, 9-slice under its live file name in dark ink: lid and screw fixed 48px, the raised tab repeated, its end 8px                                                                                                                                          |
| `clk-clasp`       | any box     | raised | Logbook clasp, 48 × 20: oxblood strap and brass plate                                                                                                                                                                                                                                  |

## The case

- **Source:** cell 05 (frame corner) of `.gg/references/world/clockwork/clockwork-parts.png`, the clockwork part sheet, which draws only the top-left corner; and `clockwork-corner-bottom.png`, the same corner drawn again as the bottom-left corner with its light from above (generated 1 December 2026 from that cell flipped, at sheet scale, overlaying it at zero offset).
- **Corners (owner decisions, 1 December 2026):** every corner carries the gear cluster and the light stays at 12 o'clock. The top corner is mirrored across x for the top right; the lower corners come from the drawn bottom corner (`compose: { mirror: 'quad', bottom }`), mirrored across x for the bottom right. Flipping the top corner instead put its painted top light on the lower edges, and delight explained only 1.6% of the shading, so it could not take it out. Light from 12 o'clock is symmetric across x, so the x mirrors keep it right.
- **Join:** the two drawings disagree on the side arm's brass (band mean RGB 127/92/48 above the join, 175/125/61 below). `match: { band: 24, fade: [40, 85] }` scales the bottom corner's columns to the top's over 24 rows at the join and fades that out over rows 40–85 below it, across the arm rivet and the plate step, so the repeated arm has no seam.
- **Jewels:** the sheet draws the jewel bearings pink (OKLab hue 335–20°). `recolour` moves that band to the locked rust red `#a3461a` at strength 0.85, before the maps.
- **Geometry (sheet px, measured with luminance profiles and an NCC rivet template; numbers in `tools/world/bake/scenes/clockwork.mjs`):** corner plate x 85–291, y 428–646; vertical arm 128 px wide, horizontal arm 124 px; rivets at a 126 px pitch. The rect (83, 425, 297 × 297) ends each arm half a pitch past its rivet, so the mirrored rivets keep the pitch and the arms meet at the midpoint.
- **Slice:** 254 sheet px (127 render px at scale 0.5), drawn at `border-image-width: 48px`: 2.65 render px per CSS px, over the 2× floor. The corner holds the plate and each arm's first rivet; the 86 sheet px of plain arm between the rivets repeats.
- **Band:** the arm's inner edge falls 25.6 CSS px in, so the band is 26px. Sheet 02 (the workspace mock-up) shows a band of about 31 CSS px.
- **Alpha:** a traced keep-polygon (`mask`), the outer outline and the window cut, mirrored into all four corners. The centre is transparent (`fill: false`), so the window's content shows through.

## The part faces

- **Source:** every other cell of `clockwork-parts.png`. Each part was measured inside its box in the brief's `generated.elements.json` (padded 24 px), never the cell grid, since several are drawn larger than their cells; numbers and method sit with each part in `tools/world/bake/scenes/clockwork.mjs`.
- **Cut:** round parts by a least-squares circle fitted to their luminance outline (luma over 14; the backdrop reads 9 to 11); the lever, lamp, medal, clasp and code tab by their traced outline; the selector plates, which sit on a brass rail, as stadiums read from RGB profiles (brass against gunmetal). The code tab stops where the enamel strip below it begins, and each plate's shadow on the rail is left behind.
- **Display (CSS px, the brief's "shown at"; the width unless marked tall):** gauge 40, escapement 44, lever 40 × 34, rotary 56, knob 28, selector 32 tall, lamp 12 × 16, gem 12, medal 40 × 54, code tab 24 tall, clasp 48 × 20. Plates render at 3× (lamp and gem 4×) and the frames at 2.25× (selector) and 3× (code tab), all over the 2× floor.
- **States:** the selector stop ships two plates, the sheet's lit left plate (`selector-on`) and its unlit right one (`selector-off`). The rotary ships as drawn (`rotary-lit`) and with every lamp dark (`rotary-unlit`): the right lamp's disc (radius 20 px: lamp, collar and its dark gap) is copied over the lit top lamp one row at a time, so the engraving round it stays (collar ring NCC 0.845 against the top lamp's, best of the three unlit lamps); the lit lamp's warm spill on the plate round it is pulled back to the gunmetal's hue.
- **Tints:** unlit lamps draw reddish (OKLab hue 38–52°); a `recolour` rule boxed to each unlit lamp turns them toward the lit lamp's amber at 0.4 of their chroma, so they read as dark glass, and leaves the lit lamp alone. The escapement's pink pallet jewels get the case's rust-red rule, boxed to the fork.
- **Light:** the sheet is already lit by the pack light, so the part faces skip delight and the light-trend fit (`flatten: { trend: false }`), which read each dial's bright face and dark bezel as light and halved the centre. The 3000 K relight still warms them: brass and enamel read a little more orange than on the sheet. The code tab's raised middle is one clean column copied across (`patches`), so it repeats without bands under a long name, and the tab is lit 1.6× the calibration (the same light, as instrument's blue key) so its dark file name holds 4.5:1 on the brass in every 3 px window; at 1× it measured 3.45:1.
- **State pairs (`pack.json` `states`):** measured on the gallery at 1280 px, the selector's lamp scores structure 0.035 and luma 4.69 and the rotary's 0.021 and 0.50 (the lit lamp is a small part of its face); each pair's thresholds are about half its score (selector 0.017 / 2.3, rotary 0.01 / 0.25), and the structure term keeps a faint tint, which scores none, from passing.
- **Fallback:** a solid shape in the face's sampled colour under each plate (a hard-stop gradient inside the silhouette, so it never shows round the edge); the content box behind the label for the stop and the tab.

## Fallbacks

- No raster (missing, blocked, slow): the solid gunmetal border (`--clk-gunmetal`); each part face its solid fallback shape or colour.
- `forced-colors: active`: no raster; the band in the system text colour; controls a `ButtonText` ring, lamp and gem a `CanvasText` dot, the selected stop `Highlight`, emblems dropped.
- Print: no case, faces or glows; stops and tabs keep a thin black rule, a selected stop in bold.
- `prefers-reduced-transparency: reduce`: the solid gunmetal band and each face's solid fallback; no glows.
- `prefers-reduced-motion: reduce`: nothing in the pack moves.

## Sources

- The three reference images (sheet 02, the workspace mock-up; sheet 04, the part sheet; and the bottom corner) were generated for gg-framework-fork by the owner's agent with GPT Image from text prompts (the bottom corner from sheet 04's own corner cell, flipped, as its only reference); nothing was traced from a third-party product. Prompts sit beside each source in gg-framework-fork's `.gg/briefs/workshop/`, except sheet 02's, which was retired (owner, 2026-12-02) and archived in `.gg/archive/retired-sheets/02-workspace-dark/`.
- Bake method and ideas are credited in the [stone README](../stone/README.md#sources) and the [scenes README](../../bake/scenes/README.md#credits-ideas-only-link-only); no code was copied.
- Depth maps: [depth-anything.cpp](https://github.com/mudler/depth-anything.cpp/tree/14f7461) (MIT) with the Depth Anything 3 mono-large weights, run locally; only the baked raster ships.

## Elevated beyond the baseline

- The mock-up paints the case around a fixed window; here it is a 9-slice overlay that fits any window size, its riveted arm repeating whole (`round`) instead of stretching.
- Fourteen rasters, about 84 KB against an 88 KB budget (the case alone is 24 KB), relit under the app's one recorded light (12 o'clock, 62 degrees) and reproducible from their provenance.
- Text stays live: the selector stop and code tab ship their blank faces as 9-slice frames, so labels of any length sit on real metal.
- Every corner is lit from above: the lower corners come from a corner drawn that way, not a flipped copy carrying its light upside down.
- The overlay never takes a pointer, and it gives way to a solid band, the system colours or nothing under the fallbacks below.

## Reference

`.gg/references/world/clockwork/` (local only, never shipped): `clockwork.png` (retired sheet 02: the case bake's technical input only, never a design reference; the look is set by sheets 03 and 04 and gg-framework-fork's `.gg/briefs/workshop/screens-style-lock.json`), `clockwork-parts.png` (sheet 04, the part sheet) and `clockwork-corner-bottom.png` (the bottom corner). Re-bake: `node tools/world/bake/scenes/clockwork.mjs`.

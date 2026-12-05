# Media prompt template

One general template for image prompts: product shots, illustration, UI screens or anything else. It is adapted from uimaxxxing's generation prompt template (`templates/generation-prompt.md`, revision `d42e0e6`), with the UI-only rules left out (palette hex lists, exact-string lists, cell and frame lines, text and logo bans).

`checkPrompt` in `packages/ggcoder/src/media/prompt-check.ts` defines the prompt check. The image tool does not run this check yet, so prompts currently go to the provider unchecked; wiring it in comes later. Once it is wired, a failed check will stop the prompt before it is sent and cost no credits.

## The prompt

Write the positive blocks in this order, one plain paragraph each, then the negative part. Leave out a block only when it truly does not apply (for example block 6 when the image has no text).

```text
<1 Medium and finish>
<2 Subject and composition>
<3 Details: shape, material, parts>
<4 Light>
<5 Colour>
<6 Text in the image>
<7 Style influences>

Avoid:
<one line per positive block, naming its failure modes>
```

### 1. Medium and finish

What kind of image this is (a studio product photo, a flat vector illustration, a UI screen drawn straight on, an oil painting), the camera or viewpoint (eye level, top down, three-quarter, straight on with no perspective), and the finish (crisp edges, even focus, soft film grain, clean flat fills).

### 2. Subject and composition

What the image shows as a whole, then where things sit: the main subject, what surrounds it, what is in front and behind, how much empty space there is and where. Proportions go in words ("the bottle fills about two thirds of the height", "twice as wide as tall").

### 3. Details: shape, material, parts

The things that make the subject itself: shape and silhouette, materials and textures, the parts it is made of and how they join, edges (sharp, worn, rounded), and any state it is in (open, closed, pressed, empty, full).

### 4. Light

Where the light comes from, how high, how strong, how soft, and its colour temperature (warm, neutral, cool). Say where shadows and highlights fall, and that one light setup applies to everything in the image.

### 5. Colour

The main colours by role: background, subject, accents, and what each one paints. Name them plainly ("deep forest green", "warm off-white"); a hex code is fine where it matters.

### 6. Text in the image

Every piece of text the image shows, in quotes, with where it sits and how it looks. When the image should have no text, say so here.

### 7. Style influences

The traditions, periods or crafts the look borrows from, in words ("mid-century print advertising", "Swiss poster design", "Japanese woodblock prints"). Never an artist's, studio's or brand's name.

## Negative part

Start it with one line that begins `Avoid:`, then one line per positive block naming that block's failure modes, not its subject:

- medium: wrong medium, tilted camera, unwanted blur, noise, a photo look on an illustration;
- composition: subject cropped by the edge, cluttered background, wrong placement, extra subjects;
- details: wrong shape, invented or missing parts, melted or merged parts, wrong material;
- light: shadows falling different ways, several light sources, flat unlit surfaces, blown highlights;
- colour: off-palette hues, swapped roles, oversaturation, muddy tones;
- text: misspelled, garbled or invented words, extra text (never just "text");
- style influences: styles the brief excludes, anachronisms, clip-art.

## Rules the check enforces

- **One `Avoid:` line.** Exactly one line starts with `Avoid:` (any case, spaces allowed before the colon), with text before it and text after it.
- **No size wording.** Size and shape of the image go in the request options, never the prompt. The check rejects aspect ratio wording, `--ar`-style flags, pixel dimensions such as `1024x1024`, ratios written as two numbers with a colon, resolution words such as `4k` or `1080p`, "image size" and "portrait format". Write proportions inside the picture in words instead.
- **Length.** Counted in Unicode code points, so an emoji counts as one character. The hard limit is 32,000, or the model's own limit when lower (for example 20,000 for GPT Image 2.6 Economy).
- **Target length (optional).** A request may give a target; the prompt then has to land within the target plus or minus 10% (never tighter than 250 characters either way). The tolerance can be changed per request. Failures give exact numbers, for example `5,912 characters, target 4,500 to 5,500: cut about 412`.
- **Room to experiment.** The structure check (the `Avoid:` and size rules) can be switched off per request. Do that when a prompt legitimately needs something it flags, such as a clock reading "12:30" or a "4K TV" label. The length limit always applies.

These are not checked in code but still apply: write plain sentences, and never use emphasis weights such as `(term:1.4)`. They add nothing visible and cost characters; put emphasis in the wording and in the negative part instead.

## Examples

### Product shot

```text
A studio product photo, eye level, sharp focus throughout, clean commercial finish.
A single amber glass dropper bottle stands in the centre of a pale stone plinth, with plenty of empty space above it.
The bottle has a ribbed black rubber bulb, a thin glass pipette visible through the glass, and a matte paper label wrapped halfway round.
Soft window light from the upper left, gentle shadow falling to the lower right, a small bright highlight on the shoulder of the bottle.
Warm off-white background, amber bottle, black cap, muted sage green label.
The label reads "NIGHT OIL" in small spaced capitals.
Inspired by Scandinavian minimalist product photography.

Avoid:
medium: tilted camera, blur, grain, a rendered plastic look;
composition: bottle cut off by the edge, props, a busy background;
details: a second bottle, a warped pipette, a label floating off the glass;
light: hard flash, shadows falling two ways, blown highlights;
colour: saturated orange, a cold blue cast;
text: misspelled or extra words on the label;
style influences: luxury gold trim, glossy advertising effects.
```

### Illustration

```text
A flat vector illustration with clean shapes and no outlines, seen from slightly above.
A small lighthouse on a rocky island at dusk, the sea filling the lower third, a few seabirds in the open sky.
The lighthouse is a striped tower with a round lamp room and a little wooden door; the rocks are simple layered slabs.
Low warm light from the setting sun on the right, long soft shadows to the left, the lamp casting a pale beam.
Dusty pink sky, deep teal sea, cream and brick-red stripes on the tower.
No text in the image.
Inspired by travel posters from the 1930s.

Avoid:
medium: gradients that look painted, outlines, photo textures;
composition: a crowded sky, the tower cropped at the top;
details: extra towers, stairs that lead nowhere, a lamp room with no glass;
light: a second sun, shadows falling towards the light;
colour: neon hues, a grey washed-out sea;
text: any letters, signatures or invented words;
style influences: modern 3D renders, anime styling.
```

### UI screen

```text
A flat UI screen of a mobile banking app, drawn straight on with no device frame, crisp edges.
A balance card at the top, a row of four round action buttons below it, then a list of recent payments filling the rest of the screen.
Rounded corners on cards and buttons, generous padding, a simple outline icon in each action button, one payment row highlighted as selected.
Even, shadowless light, with a faint soft drop shadow under the balance card only.
White background, deep navy text, one teal accent for buttons and the selected row.
The balance card shows "Balance" and "£2,480.00"; the buttons read "Send", "Request", "Top up" and "More".
Inspired by Swiss grid layouts and calm modern fintech design.

Avoid:
medium: a phone or hand around the screen, perspective, blur;
composition: overlapping cards, uneven gaps, content cut off at the sides;
details: invented buttons, broken icons, uneven corner rounding;
light: heavy shadows, glossy reflections;
colour: more than one accent colour, low-contrast grey text;
text: misspelled, garbled or extra labels;
style influences: skeuomorphic textures, glassy effects.
```

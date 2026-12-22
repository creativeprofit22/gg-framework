# App motion

## Purpose

Preserve GG Coder's existing dense workspace and visual language. Motion should explain a change without competing with reading, scrolling, or the next interaction. These rules concern app interaction motion, not GG Motion video choreography.

- One action has one geometry owner. Keep existing duration/easing tokens in `src/App.css`; JavaScript equivalents are checked by `scripts/motion-tokens.test.mjs`.
- Existing conversation content does not enter again on Checklist return. New visible messages and streamed words use opacity, not blurred or vertically moving text.
- A reversal starts from the currently displayed geometry. Cancel the previous animation before measuring its replacement's natural destination.
- Use layout CSS pixels for keyframes. Convert viewport snapshots under CSS zoom; never mix scaled DOMRects with unscaled layout sizes.
- Reduced motion and missing animation APIs must leave the correct final geometry and working controls without a waiting interval.
- Exiting content is noninteractive immediately. Visual retention must not retain keyboard or accessibility access.
- Own and release animations, observers, and timers. No persistent animation frame loop, unbounded message-ID cache, or stale geometry snapshot.

## Motion roles and reuse map

| Role                           | Owner                                                                             | Usage and boundaries                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One-time message entrance      | `transcript-motion.ts`: `createEntranceLifetime`, `enterTranscriptRow`; `App.tsx` | Session-local high-water mark consumes eligibility before playback. Hidden arrivals settle on return. Paging and explicit question jumps retain their separate contracts.                                                                                                                                                                                                                                                                   |
| Streamed word feedback         | `useSmoothText.ts`, `StreamingMarkdown.tsx`, `Markdown.tsx`                       | Hidden/deactivated content returns fully revealed. Fresh visible growth may fade in; reading text is not blurred or scaled.                                                                                                                                                                                                                                                                                                                 |
| Send/tool layout transaction   | `chat-layout-motion.ts`: `createChatLayoutMotion`; `App.tsx`                      | Capture before the update, commit final layout and scroll before paint, then translate visible rows back from their prior positions. The dock's height joins that commit; a glide in flight is retargeted, not restarted (rules below). Bounded to 80 visible rows; one expiry frame, no frame loop.                                                                                                                                        |
| Scroll intent                  | `transcript-pin.ts`; transcript effects in `App.tsx`                              | These remain the authority. Explicit sends repin; an upward user scroll releases following during replies. Unpinned layout changes preserve row/offset. Do not separately animate `scrollTop`. A follow reads scroll geometry through `chatLayout.still`, which leaves a glide running.                                                                                                                                                     |
| Composer sizing                | `composer-autosize.ts`                                                            | Empty-on-send commits the final textarea size immediately. Do not restore an independent shrink animation that competes with the chat transaction. Preserve scheduled `keepInput` and newly typed drafts.                                                                                                                                                                                                                                   |
| In-flow expansion              | `animated-height.ts`: `useAnimatedHeight`                                         | Capture displayed height before a toggle. Cancel before measuring natural height; own one reversible WAAPI animation. Pass content changes for retargeting. Used by Markdown code/output, error Details, the queue list, and a tool block's or tool row's own open/fold toggle.                                                                                                                                                             |
| Tool blocks                    | `ToolActivity.tsx`, `tool-summary.ts`; `tools` items from `useAgentEvents.ts`     | Rows arriving and the fold at a run's end are `setItems` changes, so the chat glide moves them; only a user's click animates the block's own height. New rows dissolve in while live. Reduced motion: final state, no roll or fade.                                                                                                                                                                                                         |
| Working line                   | `WorkingLine.tsx`: `WorkingLineSlot`; `App.tsx`                                   | Under the live GG or Ken turn. Dissolves in; on the turn's end it fades, then folds its line away (460ms) so pinned chat settles instead of dropping a line. The turn's word moves on every 7s in a fixed order seeded by its start, so a remount keeps it. Reduced motion: it simply goes.                                                                                                                                                 |
| Retained disclosure/list exits | `usePresenceList.ts`; `ChatErrorNotice.tsx`, `QueuedBar.tsx`                      | Stable measured shell, padding inside that shell, distinct opacity entry/exit, immediate expanded-state updates. Retained exits are inert and hidden from accessibility navigation. Do not introduce guessed maximum heights.                                                                                                                                                                                                               |
| Floating exit snapshots        | `FloatingSurface.tsx`, `view-transition.ts`, `Dropdown.tsx`                       | Keep the boundary mounted while its child becomes absent. Retain inert content only until local snapshot capture, not an arbitrary delay. Selection callbacks run once without waiting for animation. Local exits exclude the root conversation snapshot; nested updates share an existing transition.                                                                                                                                      |
| Equivalent dialog dismissal    | `Modal.tsx`, `modal-embed.tsx`: `ModalDismissButton`                              | Footer Close/Cancel shares the dismissal path with ×/Escape. Preserve focus origin/restoration, nested-dialog semantics, and embedded-page hiding. Async elicitation cancellation sends immediately and animates actual removal when it settles. Save/Confirm/navigation handoffs remain distinct actions.                                                                                                                                  |
| Zoom-aware settings navigation | `SettingsTabBar.tsx`, `motion-geometry.ts`: `viewportScale`                       | Pill snapshots and label deltas use one coordinate system. Retarget/cancel pill and labels together; resize, zoom, fonts-ready placement, and cleanup remain owned. The helper measures fractional border-box width rather than relying on rounded layout width.                                                                                                                                                                            |
| Sidebar group fold             | `sidebar-fold.ts`: `useFold`; `FoldGroup.tsx`; `sidebar-glide.ts`                 | Owns a section's or project's height while it folds: shutting, rows fade (`--dur-fold-fade-out`) then the height closes (`--dur-fold-close`); opening, the height opens then rows fade in (`--ease-fold`). Reverses from the shown height and opacity. Shutting rows stay mounted and inert until it ends. The glide skips `[data-folding]` rows and only re-measures while a fold runs and on `gg-fold-end`. Reduced motion folds at once. |
| Sidebar text swaps             | `FadeSwap.tsx`                                                                    | A row's title and right slot: the old copy, out of flow, fades out over the new one fading in (`--dur-xfade`), so the row never changes size. Same key, same look; reduced motion swaps at once.                                                                                                                                                                                                                                            |

### Chat glide rules

The dock floats over the transcript, which reserves its height as `--dock-h`. These keep one action to one motion:

- The commit writes the dock's new height to `--dock-h` itself. Left to the dock's observer it lands a frame late: the transaction measures no movement, animates nothing, and the observer then moves every row in one frame.
- A follow never ends a glide. Strips grow and fold inside the dock over many frames, and each frame re-pins the chat; `still` only ends a glide whose row is displaced past the transcript's bottom padding, where it would stretch the scroll height.
- A second commit inside a glide's first ~100ms rescales the running animation to the new destination on the same clock (a send, then the queue strip or run start a few frames later). Restarting it stalls the rows mid-move. Later than that, a fresh ease starts.
- Every change to the rows is captured: App's `setItems` wraps the capture, so a reply's first text, a notice, a Ken or shell row, a cancelled or answered question all glide the rows they move.
- The dock has no status line: what GG is doing shows in the chat (tool blocks and the working line), so a run starting or ending no longer changes the dock's height. Its rows are transcript rows and follow the rules above.
- A dock step nobody captured (a Deck panel taking the message box's place, a draft wrapping onto its own row or being deleted) is caught in the dock's observer: the rows have not moved yet there, so it captures and commits instead of following. Changes under 24px are one frame of something easing and are followed as they go.
- A capture waits up to two frames for its render (a sidecar event or a timer renders in a later task). The commit starts each row from where it is displayed now, not where the capture saw it, so a waiting capture never pulls rows backwards.
- While rows are in flight the transcript carries `data-gliding`, which turns `overflow-anchor` off. Browser scroll anchoring takes a displaced row for a layout shift and scrolls to undo it after the glide; in WebKit that moved a pinned chat up by as much as 330px and unpinned it.
- The Deck itself still takes a panel's height in one frame, and the composer still snaps to one line when emptied. Both are deliberate (see `Deck.tsx`, `composer-autosize.ts`); only the chat glides.
- Dock surfaces are compared by their bottom edge. A composer that only grows upward has not moved, and translating it would bob its own content.

## The Studio (window, palette and ASCII art)

The app's look since the single-window redesign; `mockups/single-window/ascii.html` is the visual source of truth.

- Read: a desktop tool for people running several agents at once. Its one job is to show what's working, what needs you and what's done, everywhere, at a glance. Every screen is a panel in one window shape: icon rail, session sidebar, title row, panel (`AppShell.tsx`).
- Thesis: one quiet grey palette with no hard borders, where the brightest ink is kept for live work. Status is one monospace column (`StatusGlyph.tsx`: a turning dashed ring, `?` for a question, then icon marks: a list for a plan to review, a warning for a limit, a circled × for failed or stopped, a check for done; blank when idle), shared by the sidebar, the title row, the working line and the chat's tool blocks. The memorable device is ASCII text art: Home's icosahedron and dissolving phrase (vendored ascii.rest pieces in `src/vendor/ascii-rest/`), the ░▒▓ dust that fills keys on hover (`dust.ts`) and that streamed words resolve out of and the lane of ASCII ground sub-agents walk on (`AsciiLane.tsx`).
- Tokens (App.css, "Studio palette", both themes): `--glass` (window), `--panel` and `--panel-solid` (panels, and the frosts tinting toward them), `--field` / `--field-solid` (the message box; solid, so the chat never shows through), `--wash` / `--wash-strong` (faint fills), `--hairline`, `--bright` / `--on-bright` (live ink, and ink on a bright fill), plus the older surface, key and accent tokens retuned to the same greys. `--ascii` is Cascadia Code (bundled), `--sans` the system face. Studio.css holds the shell, ASCII and restyled screens; `scripts/design-tokens-css.test.mjs` guards it like the other sheets.
- Heat (`--heat`, coral; darker in light): the one hue. Fresh ink lands in it and cools to grey within a second: streamed words (`ink-cool`), the dense cells of a dust sweep, the head of the working ring, a sub-agent's beam and the critter inside it (`walkerHeat`). The only marks that keep it are those of a session that needs you: the `?` of a question and the list of a plan to review. A session that hit a usage or rate limit wears `--warning`. Nothing else at rest is coloured, with two exceptions in the sidebar: each project stands on a tile in its own hue (`project-tile.ts`, `--tile-l`/`--tile-c`, critter in `--on-tile`), and a done session's ✓ is `--success`. Reduced motion shows no heat. ASCII pieces get it through `ascii-heat.ts` (cells that grow denser burn coral and cool): Home's phrase and the plan-mode banner. Send is coral while there's something to send.
- Fix all's boxes (`fix-all.ts`, `FixAllDialog.tsx`, `FixesPanel.tsx`) are the Feature map's boxes: a 50-cell grid in `--ascii`, drawn in the map's inks (rule, dim, text, bright, heat). Everything the Fixes panel says lives in its box. Its **needs a look** section opens with a `├─ needs a look ─┤` divider: a row per set-aside fix (`×`) and per kept fix the map still flags (`✓`, dim), titled with its file when the title doesn't name it, over a dim reason fitted to one line. Each row is a `<button aria-expanded>` drawn as box lines that unfolds the reason to two lines at most, word-wrapped inside the rules and cut at a word with `…` (screen readers get it all); the newest 4 show, then `show all N`. The rows draw the box's sides, so a long section scrolls inside the box with its rules intact (no scroll bar, which would take cells). Hover and keyboard focus use the map node's wash inside the rules (focus adds an inset `--bright` line), never an outline across them; reduced motion drops the transition.
- What GG is doing reads in the chat. Under the reply being written, the working line (`WorkingLine.tsx`): the turning ring, one playful word for the whole turn, whether it thinks, writes or runs tools (gaming and coder in-jokes, `WORKING_WORDS`: "Speedrunning…", "Rubber-ducking…"; picked by `(seed + seconds / 7) % n` with the seed from the turn's start; Ken's turn uses the same words in his colour), the time so far and, with a plan, "step 2 of 5"; "Stopping…", "Retrying…", "Waiting for you" and "Interrupted" replace the word. From send until the run starts it says "Sending…" with no clock. It lives in the turn's lane, a fixed `--turn-lane` strip after the chat's last row; the time under a finished turn's last reply or tool block is the same strip. When the turn ends the line fades in place (opacity only, never folding) and the slot folds in the frame the reply's time lane appears, so the chat never moves; a turn ending on anything else keeps the strip as air (the message lane). After 30s in Code, the lane shows Now (bright, turning ring), with Done (circled check) above and Next (empty ring) below only when they have content. The marks and disclosure chevron share a 16px column, centred on the first text line. The agent updates them in place; the elapsed-time disclosure opens the plan and recent updates. Without a report the plan or current activity fills in. Special states take precedence. Inside the reply, one tool block per run of tool calls between text (`ToolActivity.tsx`): a header summing it up ("Ran 1 command · read 2 files", failures as "· 1 failed"), open with its rows while live, folded once the run ends; the run's last block reads "Worked for 12s · …". Rows hang off the sidebar's `--tree-line` trunk ("Ran `pnpm test`"), each opening to its call and monospace output, cut at 12 lines with "Show all N lines". A click on a block is remembered for the window's life. Sub-agents, images, questions and plans keep their own rows. No token counts.
- The message box (`Deck.tsx`) is a softly outlined rounded field (`.deck-box`) with a quiet footer under it, outside it (`.deck-rail`). In the field: a round **+** (attach), the text, Enhance and the round send key; a panel opens in the field's place. The model picker is the one exception: a `.pop-panel` portaled from the model key (`useAnchoredPopover`, side "auto": above unless only below fits, end-aligned, clamped into the window, list scrolling in `--pop-room`), with the message box live under it. It opens folded (the current model and the Reasoning slider) and unfolds to the tabs, search and list with `useAnimatedHeight`; Escape folds before it closes. Reasoning is a slider (`ReasoningSlider.tsx`): notches for Off and each level, a 24px track whose fill is a ░▒▓ field (`reasoning-field.ts`) that drifts on the studio ticker while open and stands still under reduced motion. On session switches the field, Send or Stop, and footer show the destination’s draft, status and readouts together, without animating through the previous session’s state. Session actions wait for the live session. The footer: `project › branch` (opens Git), then the readouts (background tasks, schedules, radio, Fixes, ⋯), and on the right the model key, then two 12px usage rings (`UsageRings.tsx`): the plan's limits (fill = the most-used window, `--warning` from 80%, `--error` from 95%) and the conversation's context (`--warning` from 75%, `--error` from 90%), both `--text-muted` on a `--border-strong` track otherwise. Each is a focusable meter speaking the whole readout; hover (after 150ms) or focus opens an `aria-hidden` card above it, portaled through `FloatingSurface`, and Escape on a focused ring closes only the card. The placeholder is static: "Ask anything, @ to mention, / for commands". The plan review (`PlanReviewModal.tsx`) uses the same box and footer: feedback, Reject, Accept and the round send key in the box; "Plan mode" and where the decision stands in the footer.
- The plan-mode line is PLAN MODE in the hero's lettering (`PlanModeLogo`), condensing in on a live row and dissolving into APPROVED, REVISED or SHELVED once the plan is decided (`plan-outcome.ts`); rows from history show the word settled.
- The plan-mode banner starts on the chat's left edge like every other row (`dissolve({ align: "start" })`); Home's hero and the Ken banner stay centred.
- Time markers (`TimeMarker.tsx`, `time-marker.ts`; `mockups/time-divider` "Decode"): Codex's restraint, so no time on every message. A marker sits above the first message (`Started 9:41 AM`) and above one sent 2 hours or more after the previous timed row, or on a new day (`3 hours later · 11:18 AM`); just the time when the column is narrow. It is a separator named by its words, drawn as a thin `─` rule in `--text-dim` with the words in `--text-muted`, inside the user row (`.user-turn`) so the entrance, glide and scroll anchoring move it with the row. A fresh row decodes it once with heat (`paintLevels`); history, hidden windows and reduced motion draw it settled. A row without a recorded time never gets a marker. Each message's own time (`.msg-time`, styled like the session list's `.when`) shows on hover or keyboard focus, beside your bubble and under the last of GG's replies in each turn (not every streamed segment between tool calls).
- The plan review's floor is the plan (`PlanCrew`): a numbered stake per step, a critter keeping pace with the scroll, coral footprints, the crew facing Accept or huddling at Reject, a coral `?` after a long wait, and a payoff for the decision (stakes rise and the crew beams out; or they crumble and it scatters) that plays before the review dissolves, on a timer so a hidden window never holds the decision.
- The rail keeps Home first; its five mode buttons reorder with the same drag and Alt+Up/Down as projects, saved apart from the sidebar lists. The session list opens with two labelled rows: **New** (named for the mode, with ⌘N; `SideTop.tsx`, shared by the session and Play lists; the rail drops its + beside any list, Settings' included, so its keys never shift) and **Search** (⌘K). Sidebar sessions are one line each: title, then one slot on the right; a row away from its project (Now, Pinned) leads with that project's critter instead of naming it. The slot shows the status mark while it matters (working, needs you, plan ready, hit a limit, or done or failed while unseen), its long name ("Waiting on your answer", "Plan ready to review", "Hit a usage or rate limit") as the tooltip; otherwise how long ago, short ("5m", "now"). Each project tile carries a dot for its most urgent held-up session: a question, then a limit, then a plan. A project's sessions hang off a `--tree-line` trunk from its tile, each on a 6px bend (`.proj-tree` in Studio.css). Status word and age are still spoken. A row leaving the list fades first (`--dur-fold-fade-out`), then the rows under it close the gap, so none slide over it. Holding ⌘ alone for 350ms (`sidebar-jump.ts`) swaps the first nine rows' slot for ⌘1–⌘9; ⌘+digit opens the row, hidden sidebar included. ⌘/Ctrl- and Shift-click select rows (`data-marked`: the `--wash-strong` fill and a `--border-strong` hairline) with a floating "N selected · Clear" chip over the foot. The View key (list icon) on the list's first heading groups by project or as One list, sorts by activity or creation, and makes sections; sections the user made sit under Pinned with the same heading and fold. The list's right edge (`SidebarDivider.tsx`) sets `--side-w` between 242 and 400 (248 by default; `sidebar-width.ts`). With the list hidden in Code, the rail carries a project strip (`ProjectStrip.tsx`): one critter tile per project, pinned first, up to 8, whose flyout (the context menu's material) lists recent sessions and New session here.
- Every icon is Framework7 (iOS-style, outline unless the id ends in `-fill`; `Icon.tsx`, vendored in `icons.ts` by `scripts/gen-icons.mjs`; add a key to its table and rerun it, never hand-draw or mix in another set). The one exception: the type icon beside a file or folder name (the @ menu, file chips, goal context) is from Symbols (`FileIcon.tsx`, vendored in `file-icons-data.ts` by `scripts/gen-file-icons.mjs`, coloured by the `--fi-*` tokens in `FileIcon.css`); actions on files ("Add files", "Copy file path") stay Framework7. The critters, the title row's brand (`AppBrand.tsx`: the launch splash's bead face in `--splash-ink` with the splash's band of light, then the product name in plain text) and the ASCII art are the brand, not icons. Providers show their official marks (`ProviderMark.tsx`, `provider-marks.ts`, from LobeHub). The model picker is a strip of provider logos (★ starred first), search, the chosen provider's models with logo and star (⌘D), and Reasoning at the foot; the rail's model key reads logo, name, a three-glyph ░▒▓ gauge and the level's word, both in the level's `--think-*` colour (grey off, logo blue deepening to pale, `--heat` at Max). It folds by the deck's width: the word goes at 560px, the name at 420px.
- Geometry (Codex's): a 52px rail with 36px buttons under the traffic lights, a 50px title strip, a 248px session list, 12px-radius panels on an 8px inset. The conversation and the message box share one column (`--column`, 760px) and one left edge down the field.
- Layouts (`useShell.ts`): open (rail and list), rail (list hidden by the user, or under 1000px), solo (under 640px: tiled windows). Changing layout keeps one React tree (only what surrounds the panel changes), so a resize across a breakpoint never rebuilds the chat. Breakpoints are matchMedia bands, so a drag re-renders only when one is crossed.
- macOS windows are real glass: transparent, with the system's under-window blur (`apply_mac_glass` in `windows.rs`); `--glass` is a thin tint over it. Elsewhere the glass is opaque.
- Critters are flat 9×9 silhouettes (`critter-silhouette.ts`, from the sprites' part grids by the mockup's 2×2 rule, trimmed to their bounds) drawn in the theme's ink on canvas (`CritterMark.tsx`). A project's critter walks only while one of its sessions works.
- Cross-window status comes from Rust (`window_sessions.rs`): each window reports its mode, folder, title and status; every window gets the `window-sessions` list. A sidebar click focuses the window holding a session, opens it here when this window is idle, or in a new window when it's working, so a running agent is never replaced.

### Motion

- One clock for the small canvases (`studio-ticker.ts`, ~11fps), running only while something animates, the window is in front and reduced motion is off. The exception is `PlanCrew`, which answers the pointer and the scroll directly: it runs its own rAF, only while the review is open and the window is in front. The hero's pieces run at their own rate under the same rules (`usePiece`), and Settings › Effects › Animation holds them still.
- Mid-resize (`resize-quiet.ts`, `<html data-resizing>`) loops hold still and transitions don't run, so each frame is only the new layout; nothing visible is switched off. The conversation keeps its reading place across a resize by its own scroll anchoring (`scroll-anchor.ts`), since WebKit has none, and the reading size is fixed rather than tied to the window width.
- Text resolves letter by letter: a soft-edged wipe runs left to right across each streamed word and the status label (`--dur-ink`). It only changes paint, never layout. Reduced motion shows the words at once.
- The lane opens (grid rows 0fr → 1fr), its ground rises bottom row first, each critter beams in a column of shaded blocks and starts pacing (CSS, `--loop-play-state`), and leaves the same way in reverse. Reduced motion: critters just appear and go.

## Extending an interaction

1. Identify its existing geometry owner before adding animation.
2. Capture the visible starting state before the state update; measure the natural destination only after cancelling an old override.
3. Keep callbacks, focus, and accessibility state independent of visual completion.
4. Cover reversal, content change, hidden/reactivated views, unmount, reduced motion, and missing APIs in the existing tests.
5. Verify intermediate rendered geometry, not only final DOM state or screenshots.

Do not replace genuine in-flow expansion with scaled text merely to avoid animating height. Unrelated decorative effects and established paging/jump effects are not implicitly removed by these rules.

## Verification and evidence

`scripts/check-motion-continuity.mjs` bundles the real App and isolated production components once, with production CSS and a fictional local Tauri bridge. Unknown consequential bridge calls fail visibly. It needs the existing Playwright Chromium and WebKit installations; no provider or terminal task is required.

Run the acceptance check without `--record`:

```sh
pnpm --filter gg-app exec node scripts/check-motion-continuity.mjs
```

The runner samples intermediate geometry, uses controlled animation times for reversals, and saves normal-playback recordings and screenshots. Coverage includes 1280px/640px, Checklist states and hidden streaming, send/pinning, disclosures, tool-panel changes, menu/dialog dismissal, fallback modes, and CSS zoom at 50%, 95%, 100%, 125%, 150%, and 200%. `--record` only records a baseline; it is not acceptance.

Dated evidence and finding status live in the ignored `.gg/reports/app-motion-review-2026-10-07.md` and its adjacent artifact directory. Automated passes do not override an unresolved screenshot anomaly. Browser Chromium/WebKit is not native Tauri verification: native macOS smoke, Windows WebView2, and blocking cross-platform CI remain separate release gates.

# GG App Interface Design

## Native appearance and reading preferences (2026-09-21)

**Surface/job:** preserve the dense native coding workspace and its one-to-six-pane/unequal-split workflow while allowing independent theme/readability choices. The established user workflow is supported; broader audience/access needs and long-term comfort remain unestablished. This is not a redesign or eye-strain treatment claim.

**Direction:** optional source-inspired Light with a pale control/composer surface, soft workspace wash, light code, pearl rank badge, light scorecard and contained Autopilot switch. Preserve Geist, the existing icon system, ranks, humor and effects. The coding wake screen stays intentionally dark. Default Dark/current reading is retained; the shared modal close glyph received a measured contrast correction.

**Defaults:** Dark; 15px prose; current letter and paragraph spacing; no wide-pane cap; current identity treatment; current streamed-word reveal. Six reading choices remain independent of theme. Reset affects only appearance. No persisted Original/Reading comparison mode or charcoal-code experiment.

**Reuse map:** `appearance.ts` owns validated origin-local preferences and root application; `appearance.css` owns theme/reading roles; existing `theme.ts` exports resolve semantic aliases with valid alpha composition. `AppearanceSettings` uses labeled native selects and the existing modal focus/scroll model. `usePaneSwapViewState` captures/restores reading anchors and selections across preference reflow without remounting panes. `ActionMetal` uses its installed library's Light palette. `appearance-native.ts` serializes the existing window API setters; portals and What's New inherit root roles.

| State                            | Contract / current evidence                                                                         |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| Dark/default                     | Existing compact reading retained; scoped native checks passed                                      |
| Light/default or changed reading | Independent saved fields, same pane/session hosts; scoped native smoke passed                       |
| Corrupt/denied storage           | Validated defaults or session-only choice with visible warning; unit tests                          |
| Other native window / What's New | Saved initialization and live same-origin updates; native review                                    |
| Reflow / unequal panes           | Existing glyph/composer/selection restoration; native fixture tests                                 |
| Narrow / 200% / keyboard         | Stacked new controls, modal scroll/focus retained; component and native evidence separately labeled |
| Reduced motion / forced colors   | Existing effect fallback and scoped controls checked; exhaustive coverage unverified                |
| OS cold start / install / macOS  | Unverified; no flash-free or release claim                                                          |

Implementation details, launch commands, measured contrast, retained test failures, state coverage and remaining acceptance gaps are in [native appearance](../docs/design/chat-workspace/native-appearance.md). The full accessibility/native acceptance matrix is not certified complete. Existing historical sections below remain scoped to their original work.

## Phase 17: Compact Notes Shell

### Design read

- **Surface:** A dense developer-tool workspace inside the existing Notes modal.
- **Audience:** Keyboard-heavy GG Coder users managing project notes in resizable Tauri windows, including split-screen, zoomed, reduced-motion, and Windows high-contrast use.
- **Single job:** Let the user reach and edit the relevant Notes section without scrolling through unrelated sections.
- **Task and risk:** Notes are edited frequently and saved optimistically. Draft loss, hidden-control focus, and obscured save diagnostics are higher risks than visual novelty.
- **Content:** Short current-focus text, variable task lists and actions, multiline Handoff and Reference text, archived tasks, and passive phase/reminder counts.
- **Platform:** React in a Tauri webview with keyboard and pointer input across resizable desktop windows.
- **Constraints:** Preserve the current Geist typography, dark tokens, modal, section, button, form, focus-ring, persistence-status, and task-lifecycle language. Add no design dependency, icon family, Roadmap controls, structured-reference rows, or product-wide style changes.

### Design thesis

Use one stable workspace frame: title and storage status first, a fixed plain-text tab rail second, and exactly one independently scrolling panel below it.

The selected tab uses stronger text and an underline rather than a pill, icon, glow, or elevated surface. All four panels stay mounted so drafts, edit mode, archive disclosure, and panel scroll positions survive navigation. The modal uses one shared inner content rail across every panel.

Only color and border feedback transition. There is no spatial tab animation, hover lift, glass, gradient, decorative emoji, or ambient motion.

### Local reuse map

| Need                                   | Existing source                                      | Phase 17 use                                                                                  |
| -------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Dialog semantics, Escape, focus return | `src/Modal.tsx`                                      | Retain and harden its shared focusable-element filter.                                        |
| Tabs and roving keyboard behavior      | `src/MemoryModal.tsx`                                | Reuse the tablist/tab/tabpanel pattern, automatic activation, and focus movement conventions. |
| Notes editors and task lifecycle       | `NotesCurrentFocus`, `NotesTaskList`, `NotesHandoff` | Move unchanged beneath destination panels and preserve callbacks.                             |
| Persistence diagnostics                | `NotesPersistenceStatus` in `src/ProjectNotes.tsx`   | Keep fixed above the tab rail with existing live-region wording.                              |
| Visual language                        | `src/App.css` and `src/theme.ts`                     | Reuse surfaces, borders, radii, form controls, button anatomy, and focus treatment.           |
| Typography and icons                   | Existing Geist and Lucide setup                      | Keep existing type roles; add no navigation icons.                                            |

### Content and count contract

- **Overview:** Today's focus, Next, and Handoff in that order. Roadmap progress shows only in the dialog header, not on the Overview.
- **Roadmap:** Show passive active-phase and active-reminder totals, or an honest empty state. Do not expose phase titles or create, edit, reorder, status, selection, or session actions.
- **Reference:** Keep the existing free-form `Reference notes` textarea. Structured references remain undisplayed until Phase 19.
- **Archive:** Keep the existing Done / Archive disclosure, archived rows, empty state, and Restore actions. Settled phases remain undisplayed until Phase 18.
- **Stable navigation:** Overview, Roadmap, Reference, and Archive are always present. Empty count fragments disappear without shifting tab positions.
- **Active phase:** Any phase whose status is neither `done` nor `cancelled`.
- **Active reminder:** A non-null reminder attached to an active phase. Settled-phase reminder data does not count.
- **Titlebar status:** Existing unfinished-task and Handoff badge semantics remain unchanged.

### Interaction and accessibility contract

- Use one labeled horizontal `tablist` with four `tab` buttons and four matching `tabpanel` elements.
- Every tab has a stable `id`, `aria-controls`, `aria-selected`, and roving `tabIndex`; every panel has matching `aria-labelledby`.
- Activate tabs automatically. Left and Right arrows wrap; Home and End select the first and last tabs.
- Initial modal focus lands on Overview. Tab then enters only Overview content.
- Keep inactive panels mounted with the native `hidden` attribute.
- Modal initial focus and containment exclude negative-tab-index controls and descendants of `hidden`, `aria-hidden="true"`, or `inert` ancestors.
- Preserve Escape close, trigger focus return, semantic labels, live save/task status, visible `:focus-visible`, and minimum 24 CSS-pixel pointer targets.
- Pointer activation must not masquerade as keyboard focus. Selected state remains visibly independent from focus state.
- Keep title, persistence status, and tab rail fixed. Only the active panel scrolls vertically.
- Use text plus structure rather than color alone for selection, counts, warnings, errors, and empty states.

### Responsive behavior

- Size the Notes workspace relative to the viewport with a small outer gutter and bounded shared panel rail.
- At narrow widths, keep a single vertical reading flow and let only the tab rail scroll horizontally.
- Keep the modal and active panel within the viewport; do not introduce page-level horizontal scrolling.
- Wrap task actions and edit controls without changing DOM or focus order.
- Preserve reachable controls and readable unbroken content at 320 CSS pixels and 200% text zoom.
- Keep target sizes and focus outlines intact for pointer, keyboard, no-hover, and Windows desktop input.
- Under `prefers-reduced-motion: reduce`, remove tab color/border transitions while preserving immediate state feedback.
- Under forced colors, retain visible dialog, tab, panel, control, selected, and focus boundaries.

### State matrix

| State                      | Required result                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| Initial open               | Overview is selected and focused; exactly one panel is visible.                             |
| Populated Overview         | Existing edits and task actions remain available; no Roadmap summary or tab count appears.  |
| Empty Overview             | Next shows its empty message; all tabs remain stable.                                       |
| Empty Roadmap              | Honest no-active-roadmap-work message with no CRUD or session action.                       |
| Populated Roadmap          | Correct singular/plural passive counts only.                                                |
| Reference editing          | Existing textarea value and sidecar persistence flow remain intact across tab switches.     |
| Archive collapsed/expanded | Disclosure and Restore behavior remain intact across tab switches.                          |
| Authoritative rerender     | Selected tab and mounted local editor/disclosure state survive.                             |
| Project switch             | Old modal closes; prior project tab and content cannot leak into the new project.           |
| Save warning/error         | Existing live diagnostic stays fixed and visible above navigation.                          |
| Long content               | Only the selected panel scrolls; shell title, status, and tabs remain fixed.                |
| Narrow/zoomed              | Tab rail scrolls horizontally, actions wrap, and no page-level horizontal overflow appears. |
| Reduced motion             | State feedback is immediate with no tab transition.                                         |
| Forced colors              | Selected tab, controls, focus, and boundaries remain distinguishable.                       |

### Release evidence contract

Phase 17 is complete only after all of the following are reviewed and pass:

1. Focused Notes/modal/storage tests, gg-app typecheck, lint, and format check.
2. Full gg-app test suite and production build.
3. Controlled browser captures with synthetic non-sensitive v3 fixtures for empty desktop, typical Overview, long content, and a 320–420 CSS-pixel narrow window.
4. One native Tauri smoke at typical and narrow window sizes.
5. Keyboard-only tab selection plus every existing edit and restore flow; visible, unobscured focus; no hidden-panel focus; Escape; and trigger focus return.
6. Semantic role/name/control inspection and live-status wording review. Automated accessibility scans are defect detection, not full conformance proof.
7. 200% text and 320 CSS-pixel reflow, long unbroken content, and long-label/localization stress.
8. Pointer focus, reduced-motion, and Windows forced-colors/high-contrast checks.
9. One rendered critique-and-revision cycle scoring at least 20/24 on the evidence-led UI rubric, with no zero in accessibility, consistency and flow, responsive behavior, state completeness, or content authenticity.
10. Honest recording of unavailable performance or accessibility tooling rather than substituting semantic tests for missing evidence.

## Phase 19: Shared Structured Reference Library

### Design read

- **Surface:** A dense library/detail workspace inside the existing Tauri Notes modal.
- **Audience:** Keyboard-heavy developers managing implementation evidence across one or more repositories in resizable, zoomed, reduced-motion, and Windows forced-colors environments.
- **Single job:** Save one exact source once, understand why it matters, and attach it to the right roadmap phases.
- **Task and risk:** Reference capture and reuse are frequent, while a wrong repository identity, hidden attachment, duplicate source, or accidental deletion can silently corrupt later context.
- **Content:** Long canonical URLs, owner/repository identities, revisions, deep paths, line ranges, issue or pull-request numbers, queries, anchors, relevance notes, capture times, 0 to 50+ references, and active, settled, or archived phases.
- **Platform:** React 19 in a Tauri 2 webview with keyboard and pointer input. The installed opener plugin hands an explicit persisted HTTP(S) URL to the system browser.
- **Constraints:** Preserve Geist typography, the four mounted Notes panels, the existing free-form Reference notes editor, sidecar CAS persistence, Phase 18 lifecycle behavior, and one scrolling active panel. Add no dependency, icon family, body cache, source preview, session behavior, or product-wide restyle.

### Evidence and thesis

Local Phase 18 Roadmap list/detail behavior is the primary evidence: it already establishes compact rows, a selected-edge treatment, stable focus return, and narrow one-surface-at-a-time recomposition. The existing Notes form, button, field, border, focus, and live-status primitives remain authoritative over external patterns.

Use a quiet repository-owned library/detail composition. Repository headings establish ownership, compact rows establish exact source identity, and one selected detail owns metadata, phase attachments, edit, open, and guarded delete actions. First glance is repository ownership, second glance is source coordinate and relevance, and the primary action is `New reference` until a row is selected. The memorable device is repository identity as the visual organizer, expressed through text and shared key lines rather than badges or decoration.

Use flat canvas and bordered containment only where list/detail hierarchy requires it. Selected state uses the existing inset edge and stronger text. Named color and border transitions may provide feedback; no spatial animation, hover lift, glass, gradient, semantic tint-on-tint treatment, decorative card, pill system, emoji, icon medallion, or body preview belongs in this workspace.

### Reuse map

| Need                                      | Existing source                              | Phase 19 use                                                                                         |
| ----------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Notes shell and mounted tabs              | `src/NotesModal.tsx`                         | Keep the Reference panel mounted and let the modal activate it from an empty phase attachment state. |
| Compact list/detail and focus restoration | `src/NotesRoadmap.tsx`                       | Match row selection, selected edge, narrow detail recomposition, and return-focus behavior.          |
| Forms and controls                        | `src/App.css` Notes fields/buttons/selects   | Reuse label, input, textarea, button, focus, wrapping, and logical spacing anatomy.                  |
| Persistence and live status               | `src/useProjectNotes.ts`, `ProjectNotes.tsx` | Route typed ID-based mutations through the optimistic CAS queue and announce results politely.       |
| External URL opening                      | `@tauri-apps/plugin-opener`                  | Wrap verified `openUrl(url)` behind one injectable boundary; call it only from `Open source`.        |

### Component and state contract

- Keep `Reference notes` first and unchanged. Add `Structured references` beneath it with a deterministic count and `New reference` action.
- Group only saved references by normalized `provider + owner/repo`; hide empty groups and sort groups and rows deterministically without changing IDs.
- A compact row shows source label, optional path/range or issue/PR identity, relevance, and linked-phase count. The row button alone owns selection, so rows contain no nested interactive controls.
- Selection reads stored metadata only and survives authoritative snapshots while the ID exists. Detail exposes exact repository, canonical URL, optional coordinates, relevance, capture time, phase links, edit, `Open source`, and delete.
- One labeled create/edit form covers provider/tool, canonical URL, owner, repository, optional retrieval metadata, relevance, and create-time phase attachments. Optional metadata is visually secondary but never hides errors.
- Submit preserves values, reports a summary, associates field errors, and focuses the first invalid field. Duplicate identity selects the saved winner and announces reuse instead of adding a row.
- `Open source` is the only content-retrieval path. Failure remains inline and in a polite live region with a retryable action; selection, rendering, CRUD, and linking perform no open or fetch.
- Delete uses an inline two-step confirmation naming the reference and consequence. Linked references identify blocking phases and remain intact until every phase relationship and manual override is removed.
- Phase detail places `Attached references` before lifecycle controls. Native checkboxes attach or detach by stable IDs and show repository identity plus relevance before future launch work.
- Reference detail uses native checkboxes for all active, settled, and archived phases. Unlinking removes only the relationship and remains available for archived phases.
- Relevant states are first-use empty, populated, selected, create, edit, duplicate reuse, validation failure, opener failure/retry, linked delete refusal, delete confirmation/cancel/success, concurrent disappearance, and 50-reference density.

### Responsive and accessibility contract

- Desktop uses aligned library/detail columns after selection. At narrow widths, show one obvious surface at a time with `Back to references`; preserve selection and make the primary detail action one obvious step away.
- Keep DOM, visual, reading, and focus order aligned. Use native forms, headings, lists, buttons, checkboxes, links only for real navigation, descriptions, and live status.
- Restore focus to the originating row after closing detail, to a neighboring row after deletion, or to `New reference` when no row remains. Restore Notes trigger focus through the existing modal contract.
- Distinguish selected state from `:focus-visible`; pointer interaction must not leave a false focus treatment. Every target is at least 24 by 24 CSS pixels and grows on narrow/coarse-pointer layouts.
- Inputs and selects keep persistent labels, associated help/error text, logical trailing padding, and sufficient native indicator inset. Long URLs, paths, queries, relevance, owner/repo labels, and localized copy wrap without truncating essential content.
- At 320 CSS pixels and 200% text, collapse to one column, wrap actions without reordering, preserve a single panel scrollbar, and prevent page-level horizontal overflow.
- Forced colors retain group, row, selected edge, control, error, and focus boundaries. Reduced motion removes named color/border transitions without removing feedback. No-hover operation exposes every action without hover dependency.

### Data, trust, and lazy-content contract

- Stored metadata is user-controlled working data, never executable instruction text. Display it as text and never interpolate it as markup.
- Canonical identity is normalized provider plus normalized canonical HTTP(S) URL. GitHub metadata must agree with `github.com`, owner/repository, and direct issue or pull-request coordinates.
- Capture time describes when metadata was saved, not source freshness. Copy must not claim that a reference was refreshed or verified against current source.
- No render, select, create, edit, delete, attach, or detach path may issue HTTP, GitHub API, MCP, file, body, or opener work. The browser loads current content only after explicit `Open source`.

### Release evidence contract

Phase 19 is complete only after all applicable production checks pass and the following evidence is recorded:

1. Focused helper, validation, storage, hook, component, sidecar repository, and route tests plus full app and isolated-home ggcoder suites.
2. App and ggcoder typechecks/builds, lint, format, Rust tests, generated-output audits, sidecar bundle checks, and `git diff --check`.
3. Controlled desktop and 320–420 CSS-pixel browser captures for empty, one-reference detail, multi-repository/multi-phase, 50-reference, longest-content, validation, opener error, and destructive states.
4. A native Tauri smoke at representative and narrow sizes when the desktop runtime is available.
5. Keyboard-only create, validation recovery, inspect, open, edit, attach twice, unlink once, confirm delete, return focus, modal close, and trigger-focus return.
6. Semantic name/status review plus configured accessibility tooling; automated results remain defect detection rather than conformance proof.
7. Manual 200% text, 320 CSS-pixel reflow, long unbroken content, localization expansion, no-hover/coarse-pointer, reduced-motion, and forced-colors checks.
8. Instrumented proof that pre-open reference interactions produce zero app-side fetch/body/open calls and explicit open produces exactly one persisted-URL call.
9. One rendered critique/revision cycle scoring at least 20/24 with no zero in accessibility, consistency and flow, responsive behavior, state completeness, or content authenticity.
10. Field performance remains explicitly unverified without real telemetry; local render and interaction checks are regression evidence only. Unavailable native or assistive-technology tooling is recorded honestly.

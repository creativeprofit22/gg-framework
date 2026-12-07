# GG Coder, the desktop app

The Tauri 2 desktop app. React 19 + Vite webview over the full GG Coder agent. This is the
thing we ship. The CLI is the same engine without the face.

**Download it:** [latest release](https://github.com/KenKaiii/gg-framework/releases/latest)
(macOS Apple Silicon `.dmg`, Windows `.exe`, Linux `.deb`/`.rpm`). Feature tour is in the
[root README](../README.md).

## Develop

```bash
pnpm install                              # from the repo root
pnpm --filter "@kenkaiiii/ggcoder..." build # build the sidecar and the packages it uses
pnpm --filter gg-app prebundle               # stage Node + bundle the sidecar
pnpm --filter gg-app tauri dev
```

Webview edits hot-reload through Vite. **Restart the app** after Rust or sidecar changes,
and rebuild `@kenkaiiii/ggcoder` any time you touch `packages/ggcoder/src/app-sidecar.ts`.

```bash
pnpm --filter gg-app check    # tsc --noEmit
pnpm --filter gg-app test     # vitest
pnpm --filter gg-app lint
```

## Architecture

One Node daemon serves **every** window. Each pane is its own logical session with its own
project folder, so windows and panes stay isolated even though they share one process.
Rust starts the daemon, and respawns and recovers it if it dies.

```
React webview ──invoke()──▶ Rust commands ──HTTP + x-gg-session──▶ Node daemon (one AgentSession per pane)
     ▲                          │                                        │
     └────── emit_to(window) ◀──┴──────────── SSE /events ◀──────────────┘
```

- **`src-tauri/src/daemon.rs`** owns the shared daemon. Every command sends the per-launch
  `x-gg-token` and the calling pane's `x-gg-session` header (neither ever reaches webview
  code), and daemon events go out as `agent-event` through `emit_to`, so windows never see
  each other's events. Frontend listeners must use `getCurrentWebviewWindow().listen`, or
  secondary windows miss them.
- **`src/agent.ts`** is the only bridge to Rust. All IPC wrappers live here. The webview
  never `fetch`es the sidecar directly, since mixed content is blocked on the `tauri://`
  origin.
- **`packages/ggcoder/src/app-sidecar.ts`** is the HTTP + SSE seam over `AgentSession`.

New IPC means a Rust `#[tauri::command]` proxying the sidecar, registered in
`invoke_handler!`, plus a typed wrapper in `agent.ts`.

## Rules

- The agent spine (gg-ai → gg-agent → gg-core → `AgentSession`) gets reused **verbatim**.
  Never fork agent logic into the app.
- App-only stuff (windows, IPC, picker, settings) lives here. Anything provider- or
  agent-coupled stays in its package and the app just consumes it.
- One component per file, matching the terminal UI's look.

## Checking screens in the dev app

`scripts/dev-nav.mjs` opens named screens in the running dev app with the same fake
demo data and saves screenshots under `.gg/screenshots/dev-nav/` (ignored by git).

```bash
pnpm --filter gg-app dev --host 127.0.0.1    # terminal 1
pnpm --filter gg-app nav settings chat         # or: all; --viewports 1600x900,390x844
```

Screens: `home`, `projects`, `sessions`, `workspace`, `chat`, `notes`, `tasks`, `settings`,
`settings-dialog`. It exits with an error when a step fails, the page throws, the console logs
an error, an error banner is visible, or the page scrolls sideways, so a broken screen never
passes as a fresh screenshot. Use `--out <dir>` to save elsewhere and `--url` (or
`GG_SHOT_URL`) to point at another port; only loopback addresses are accepted. It uses Playwright's browser, falling back to installed Chrome or Edge. This
checks browser rendering only, not the native desktop app.

## README screenshots

`scripts/capture-screenshots.mjs` regenerates `docs/screenshots/*.png` for the root README.

```bash
pnpm --filter gg-app dev                  # terminal 1
node gg-app/scripts/capture-screenshots.mjs
```

It drives the webview in headless Chromium with a **fake `window.__TAURI_INTERNALS__`**, so
every screen renders from the fake demo data at the top of that script. No real sessions,
project paths, chat content, tokens or account names can end up in a committed image. Keep
it that way when you add a shot, and only grab screens worth showing, not a full tour.

`00-many-windows.png` (the hero) is built from one browser context per window, each with
its own project, model and git state, then composed into a grid by a throwaway page of
`<img>` tags so the script keeps its single dependency. Add or remove entries in
`quadrants` and set `GRID_COLS` to reshape it. The tiles get inlined as data URLs, since a
`file://` image is blocked on the `about:blank` origin `setContent` runs on.

Runs that need a live UI state the mock can't click into (Autopilot's toggle is a
controlled input) set `responses: { agent_state: … }` on the shot instead.

The footer model picker is missing on purpose. On macOS it's a native `<select>` popup,
which is an OS-level window Chromium can't capture.

## Shipping

Packaging (bundled per-platform Node runtime, single-file esbuild sidecar, externals,
signing/notarization) is in [DISTRIBUTION.md](DISTRIBUTION.md). Releases fire from a `v*`
git tag. Version bumps go through `pnpm --filter gg-app bump`, never by hand.

Debug log: `~/.gg/gg-app-<app-id>-sidecar.log`, written by the shared daemon (for example
`gg-app-com-ggcoder-app-sidecar.log`, or `gg-app-com-ggcoder-local-fork-sidecar.log` for the
Local Fork), so the official app and the fork never write to the same file.

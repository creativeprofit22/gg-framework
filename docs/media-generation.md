# Media generation

## Overview

The `generate_image` tool creates and edits images through OpenAI's Image API. It is registered in `packages/ggcoder/src/tools/index.ts` with `createGenerateImageTool` whenever OpenAI is connected (`hasProviderAuth("openai")`), so a ChatGPT plan sign-in alone is enough to register it. Calls still need an OpenAI API key, because the ChatGPT plan does not serve image generation: without one, the tool returns a "needs an OpenAI API key" error before sending any request.

`packages/ggcoder/src/tools/generate-image.ts` is the public entry point. It only re-exports from the `generate-image/` folder, so existing `./generate-image.js` imports keep working.

## File layout

All files are in `packages/ggcoder/src/tools/generate-image/`.

- `params.ts`: the tool's parameter schema (`GenerateImageParams`), its argument type, and the GIF frame and edit-image limits.
- `retry.ts`: the retry policy. It retries up to 4 times on a 5xx or a dropped connection, honours `Retry-After` and adds jitter. It also holds the timing seams (`ImageRetryDeps`) that tests replace.
- `openai-request.ts`: the endpoint URL, model names, the HTTP call (`callImageEndpoint`), response parsing, and the typed errors for no access (403), no credit (429) and a GIF refusal (400), plus their user-facing messages.
- `sprite-sheet.ts`: the fallback used when OpenAI refuses native GIF output. It picks a grid, builds a sprite-sheet request, and cuts the sheet into a looping GIF.
- `save.ts`: helpers for output paths and formats. These are the default `.gg/generated/` path, media types, GIF detection, extension swaps and batch file numbering.
- `result.ts`: the size report (requested size versus the size delivered) and `buildImageResult`, which builds the previews, the history copies and the text blocks the agent sees.
- `tool.ts`: `createGenerateImageTool`. It checks the inputs, resolves auth, builds the request, runs one request per image, saves each file before the next request starts, and turns failures into tool errors.

## Tests layout

The tests are next to the modules in the same folder and import the public entry `../generate-image.js`.

- `test-helpers.fixtures.ts`: shared fixtures (fake auth, a tiny PNG, an animated GIF, fake API responses), `failureText`, and `useTempDir()`, which gives each test a fresh temp folder and restores `fetch`.
- `generation.test.ts`: the parameter schema and plain generation.
- `size.test.ts`: the delivered-size reporting and `sizeReport`.
- `retry.test.ts`: retries and backoff.
- `edit-errors.test.ts`: edits and error handling.
- `saved-originals.test.ts`: saved files are kept when a later step fails or is cancelled.
- `gif.test.ts`: animated GIFs and the sprite-sheet fallback.

`failureText` runs a result through the real agent loop with a mocked `stream`. Any test file that uses it must include its own `vi.mock("@kenkaiiii/gg-ai", …)` block at the top, because vitest applies mocks per test file.

## Where provider work plugs in

- A new image provider adds its own request module next to `openai-request.ts`, with its own typed errors and messages, and reuses `retry.ts`.
- `tool.ts` is where the provider is chosen and the request is built. The save loop, `save.ts` and `result.ts` work on image bytes from any provider.
- Keep every file under 800 lines with one purpose each, and update this doc when the layout changes.

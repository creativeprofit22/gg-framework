# Media generation

## Overview

The `generate_image` tool creates and edits images through OpenAI's Image API. It is registered in `packages/ggcoder/src/tools/index.ts` with `createGenerateImageTool` whenever OpenAI is connected (`hasProviderAuth("openai")`), so a ChatGPT plan sign-in alone is enough to register it. Calls still need an OpenAI API key, because the ChatGPT plan does not serve image generation: without one, the tool returns a "needs an OpenAI API key" error before sending any request.

`packages/ggcoder/src/tools/generate-image.ts` is the public entry point. It only re-exports from the `generate-image/` folder, so existing `./generate-image.js` imports keep working.

## File layout

The tool is in `packages/ggcoder/src/tools/generate-image/`; provider code is in `packages/ggcoder/src/media/` (see "Media adapters" below).

- `params.ts`: the tool's parameter schema (`GenerateImageParams`), its argument type, and the GIF frame and edit-image limits.
- `retry.ts`: the retry policy. It retries up to 4 times on a 5xx or a dropped connection, honours `Retry-After` and adds jitter. It also holds the timing seams (`ImageRetryDeps`) that tests replace.
- `sprite-sheet.ts`: the fallback used when OpenAI refuses native GIF output. It picks a grid, builds a sprite-sheet request, and cuts the sheet into a looping GIF.
- `save.ts`: helpers for output paths and formats. These are the default `.gg/generated/` path, media types, GIF detection, extension swaps and batch file numbering.
- `result.ts`: the size report (requested size versus the size delivered) and `buildImageResult`, which builds the previews, the history copies and the text blocks the agent sees.
- `tool.ts`: `createGenerateImageTool`, the thin layer. It checks the inputs, resolves the API key, creates the adapter, picks the model (`modelFor`), reads the reference files, checks the options with `validateMediaChoices`, runs one `adapter.generate` call per image, saves each file before the next call starts, and turns failures into tool errors (known provider errors through `adapter.describeError`).

## Tests layout

The tests are next to the modules in the same folder and import the public entry `../generate-image.js`.

- `test-helpers.fixtures.ts`: shared fixtures (fake auth, a tiny PNG, an animated GIF, fake API responses), `failureText`, and `useTempDir()`, which gives each test a fresh temp folder and restores `fetch`.
- `generation.test.ts`: the parameter schema and plain generation.
- `size.test.ts`: the delivered-size reporting and `sizeReport`.
- `retry.test.ts`: retries and backoff.
- `edit-errors.test.ts`: edits and error handling.
- `saved-originals.test.ts`: saved files are kept when a later step fails or is cancelled.
- `gif.test.ts`: animated GIFs and the sprite-sheet fallback.
- `src/media/openai/models.test.ts`: the OpenAI model descriptions pass the contract validator and match the tool's schema.

`failureText` runs a result through the real agent loop with a mocked `stream`. Any test file that uses it must include its own `vi.mock("@kenkaiiii/gg-ai", …)` block at the top, because vitest applies mocks per test file.

## Media adapters

Each image provider is one adapter under `packages/ggcoder/src/media/`, described with `@kenkaiiii/gg-core/media` data. OpenAI is the first one.

- `image-adapter.ts`: the seam every image provider implements. `ImageAdapter` has the `provider` and its `models` (contract data), the `responseFormat` it answers in, `modelFor(task)` (`text-to-image` or `image-to-image`), `generate(job)` returning an `ImageBatch` (decoded images plus the size the provider reports), `isGifRefusal(err)` and `describeError(err)` (a user-facing message for a known error, or undefined). An `ImageJob` carries the model, prompt, options by contract name, reference bytes and the abort signal.
- `openai/models.ts`: `OPENAI_MEDIA_PROVIDER` and the two models as `MediaModel` data: `gpt-image-2.6-flare` for generation and `gpt-image-2.6-sunburst` for edits (one to five `images` references). Options use the API field names: `background` (default opaque), `quality` (default auto), `size` (default auto), `output_format` (only `gif` is sent; png, jpeg and webp are re-encoded locally), `frame_count` and `frame_duration_ms`. `promptMaxChars` is informational; the tool doesn't pass the prompt to the validator, so it sets no prompt limit.
- `openai/request.ts`: the endpoint URL, model names, the HTTP call (`callImageEndpoint`, global `fetch` with the retry policy from `tools/generate-image/retry.ts`), response parsing, and the typed errors for no access (403), no credit (429) and a GIF refusal (400), plus their user-facing messages.
- `openai/adapter.ts`: `createOpenAIImageAdapter({ apiKey, retry })`. It builds the request body (filling unset options from the model defaults, in the key order the API has always received), picks `generations` or `edits`, and maps the typed errors to their messages.

### Adding a second image provider (for example kie.ai)

- Add `media/<provider>/` with its models as `MediaModel` data and an adapter implementing `ImageAdapter`. Its own errors and messages stay inside the adapter; reuse `retry.ts` if its retry rules fit.
- In `tool.ts`, choose the adapter instead of always creating the OpenAI one, and keep the auth gating in `tools/index.ts` in step. The option checks, the save loop, `save.ts`, `sprite-sheet.ts` and `result.ts` work with any adapter.
- `media/openai/request.ts` imports `retry.ts` from `tools/` for now; move it into `media/` if a second adapter shares it.
- Keep every file under 800 lines with one purpose each, and update this doc when the layout changes.

## Media provider contract

`@kenkaiiii/gg-core/media` (`packages/gg-core/src/media-contract.ts` and `media-validate.ts`) is the provider-neutral shape every image, video or audio provider plugs into. It holds types and one pure validator only: no file access and no network calls. `generate_image` uses it through the OpenAI adapter. No video tool exists yet; video and audio models can already be described with it.

### Shapes

- `MediaProvider`: `id`, `label`, and `capabilities` (the `kinds` and `taskTypes` it serves).
- `MediaModel`: `id`, `provider`, `kind` (`image`, `video` or `audio`), `taskTypes`, `title`, `priceNote` (price text as the provider states it), `promptMaxChars`, `referenceInputs`, `options`, and optional `alternatives`.
- `MediaReferenceInput`: `name`, `kind` (`image` or `video`), `maxCount`, `formats` (lowercase extensions without the dot) and optional `required`.
- `MediaOption`: `name`, `type` (`enum`, `integer`, `number`, `boolean` or `string`), `values` (required for `enum`, an optional restriction for other types), optional `min`, `max`, `step`, `default`, `required`, and a `description`.
- `MediaInputAlternative`: an either/or input shape (for example text-to-image versus image-to-image) with its own `referenceInputs` and `options`, added on top of the model's base ones.
- `MediaJobState` (`MEDIA_JOB_STATES`): `queued`, `generating`, `success`, `fail`.
- `MediaJobResult`: `jobId`, `state`, `files` (`MediaSavedFile`: `path`, `mediaType`, optional `bytes`), `creditsUsed` and `durationSec` (both `null` when the provider doesn't report them), and an optional `error`.

### Validator

`validateMediaChoices(model, { prompt?, options, references, alternative? })` returns `{ ok, failures }`. Each failure names the option (or reference input, `prompt`, or `alternative`) and gives a plain-English message that states what is allowed. It reports unknown options and reference inputs (listing the known ones), wrong value types, non-whole numbers for `integer`, values below `min`, above `max` or off `step` (stating the range), values outside `values` (listing them), missing required options, a prompt over `promptMaxChars`, too many references (stating `maxCount`), a wrong reference kind, an unaccepted format (listing `formats`), and missing required references. References are descriptors (`{ input, kind, format }`), not files. When a model has `alternatives`, the caller must name one; an unknown or missing name lists the valid ones.

### Adding a model or a provider

- A new model from an existing provider is data only: a new `MediaModel` entry (or one produced by that provider's catalog parser). No code changes.
- A new provider is one adapter. It maps the provider's catalog and option schema into `MediaModel` values, runs the request, maps its job polling into `MediaJobState`, and returns a `MediaJobResult` with the saved files. The validator and the shapes stay unchanged.
- Fields that providers report differently stay optional or nullable; widen the contract only when a real provider can't be described with it.

## kie.ai key

- The kie.ai API key is stored in the shared `~/.gg/auth.json` under the `kie` key (`KIE_AUTH_KEY` in gg-core), as `{ accessToken, refreshToken: "", expiresAt }`. Saving and removing it go through `AuthStorage.setCredentials` / `clearCredentials`, which lock, re-read and atomically replace the file, so other providers' logins are never touched.
- To add it, run `ggcoder login` and pick **kie.ai** at the bottom of the list, then paste the key. The key is never printed or logged.
- It is a media-only key (`mediaOnly: true`, listed in `MEDIA_AUTH_PROVIDERS`): it is used only for image and video generation, has no chat models, and is left out of `AUTH_PROVIDERS`, model pickers and startup provider selection.
- The desktop app's settings screen does not offer it yet; that comes in a later phase.

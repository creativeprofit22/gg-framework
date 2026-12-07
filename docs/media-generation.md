# Media generation

## Overview

The `generate_image` tool creates and edits images through kie.ai or OpenAI image models, whatever chat provider is active. It is registered in `packages/ggcoder/src/tools/index.ts` with `createGenerateImageTool` whenever OpenAI or kie.ai is connected (`hasProviderAuth`), in the same slot either way so no tool moves (prompt cache). The model id picks the provider: OpenAI's own ids (`gpt-image-2.6-flare`, `gpt-image-2.6-sunburst`) go to OpenAI, every other id to kie.ai. OpenAI calls still need an OpenAI API key (the ChatGPT plan does not serve image generation) and kie.ai calls a kie.ai key; a missing key is reported before any request.

`packages/ggcoder/src/tools/generate-image.ts` is the public entry point. It only re-exports from the `generate-image/` folder, so existing `./generate-image.js` imports keep working.

## File layout

The tool is in `packages/ggcoder/src/tools/generate-image/`; provider code is in `packages/ggcoder/src/media/` (see "Media adapters" below).

- `params.ts`: the tool's parameter schema (`GenerateImageParams`), its argument type, and the GIF frame and edit-image limits.
- `retry.ts`: the retry policy. It retries up to 4 times on a 5xx or a dropped connection, honours `Retry-After` and adds jitter. It also holds the timing seams (`ImageRetryDeps`) that tests replace.
- `sprite-sheet.ts`: the fallback used when OpenAI refuses native GIF output. It picks a grid, builds a sprite-sheet request, and cuts the sheet into a looping GIF.
- `save.ts`: helpers for output paths and formats. These are the default `.gg/generated/` path, media types, GIF detection, extension swaps and batch file numbering.
- `result.ts`: the size report (requested size versus the size delivered) and `buildImageResult`, which builds the previews, the history copies and the text blocks the agent sees.
- `model-choice.ts`: `chooseImageModel` (provider and model id for one call) and `defaultImageModelId` (also used by `media_models` for its `(default)` marker).
- `pre-submit.ts`: `runPreSubmitChecks` (the fixed check order, below), `mergeLegacyOptions` and the cost-guard hook type (`BeforeSubmitHook`; the default hook comes from `media/cost-guard.ts`, see "Cost guard").
- `openai-run.ts`: the OpenAI reference reader and the save loop: one `adapter.generate` call per image, each file saved before the next call starts, known provider errors through `adapter.describeError`.
- `kie-run.ts`: the kie.ai run: uploads, `runKieJob`, reading the saved files and building the result, and turning each job outcome into a tool result.
- `tool.ts`: `createGenerateImageTool`, the thin layer. It checks argument mistakes, picks the model, merges options, resolves the key, runs the pre-submit checks and hands off to `openai-run.ts` or `kie-run.ts`.

## Tests layout

The tests are next to the modules in the same folder and import the public entry `../generate-image.js`.

- `test-helpers.fixtures.ts`: shared fixtures (fake auth, a tiny PNG, an animated GIF, fake API responses), `failureText`, and `useTempDir()`, which gives each test a fresh temp folder and restores `fetch`.
- `generation.test.ts`: the parameter schema and plain generation.
- `size.test.ts`: the delivered-size reporting and `sizeReport`.
- `retry.test.ts`: retries and backoff.
- `edit-errors.test.ts`: edits and error handling.
- `saved-originals.test.ts`: saved files are kept when a later step fails or is cancelled.
- `gif.test.ts`: animated GIFs and the sprite-sheet fallback.
- `model-choice.test.ts`: default model and provider choice.
- `kie.test.ts`: the kie.ai path against the fake kie.ai server: success (path, credits, time, preview, result shape), references and the image-to-image switch, a kie.ai 422, a time-out and a cancel with the job id.
- `kie-prechecks.test.ts`: every refusal before submit (prompt length, target band, structure, unknown option, bad value, option clash, reference count, format and missing file, `n > 1`, cost guard), each with no upload or submit request.
- `cost-guard.test.ts`: the cost guard against the fake kie.ai server: off by default (the job runs and its credits reach the ledger), over the daily limit and below the minimum balance (refused with no upload or submit), and within both limits.
- `kie-helpers.fixtures.ts`: the fake kie.ai setup for those files; it points the cost guard's settings and ledger files at the test's temp folder.
- `src/media/cost-guard.test.ts` and `src/media/spending-ledger.test.ts`: the guard's decisions and messages, and the ledger (local-day sums, one entry per job, corrupt file, pruning, concurrent writes).
- `src/media/openai/models.test.ts`: the OpenAI model descriptions pass the contract validator and match the tool's schema.
- `src/media/prompt-check.test.ts`: the prompt length, target band and structure rules.
- `src/media/wait-schedule.test.ts`, `wait-for-job.test.ts` and `timings-store.test.ts`: the check schedule, the wait loop and the learned times (all on a fake clock).
- `src/media/kie/*.test.ts`: the kie.ai client, spec parser, uploads, jobs, result parsing, downloads and pacing, against the fake kie.ai server.

`failureText` runs a result through the real agent loop with a mocked `stream`. Any test file that uses it must include its own `vi.mock("@kenkaiiii/gg-ai", …)` block at the top, because vitest applies mocks per test file. OpenAI tests build prompts with `valid(...)` from the fixtures, which appends an `Avoid:` line so they pass the structure check.

## Calling `generate_image`

### Parameters

- `prompt`: what to draw or change, then one line starting `Avoid:` with what to leave out (see `docs/media-prompt-template.md`).
- `model`: a model id from `media_models`; default below.
- `options`: model options by name (string, number or true/false), with values from `media_models`, for example `aspect_ratio`, `resolution`, `quality`.
- `references`: reference image paths. Not together with `image`/`images`.
- `prompt_target_chars` and `prompt_tolerance` (0–1, default 0.1): the prompt must land within the target band.
- `skip_structure_check`: turns off the `Avoid:` and size-wording checks; the length limit always applies.
- `out_path`: a file or folder; default `.gg/generated/<timestamp>.<ext>`.
- Older parameters still work: `image`, `images`, `size`, `quality`, `background`, `output_format`, `gif` and `n`. `size`, `quality`, `background`, `output_format` and the `gif` frame fields are merged into `options` by name (on OpenAI, png/jpeg/webp `output_format` stays a local re-encode); setting the same name in both places is an error. `n > 1` works on OpenAI only; on kie.ai it is refused before anything is sent.

### Model choice

1. `model` when given.
2. The `defaultImageModel` setting in the global `~/.gg` settings file (not per project).
3. `gpt-image-2-6/flare-text-to-image` on kie.ai when a kie.ai key is connected, else OpenAI's `gpt-image-2.6-flare`.

With reference images, a kie.ai `*-text-to-image` id becomes its `*-image-to-image` sibling, and OpenAI uses its edit model. If that sibling doesn't exist, the spec fetch reports it before anything is sent. References go to the model's image input taking the most files (`input_urls` on Flare), as a list or a single link depending on the raw spec.

### Order of checks

Fixed in `runPreSubmitChecks`, for both providers:

1. Prompt: `checkPrompt` with the model's limit, the optional target band and (unless skipped) the structure check.
2. Options and references: `validateMediaChoices` for options, then the reference files (kie.ai: `checkReferences`; OpenAI: the files are read and checked against the edit model).
3. Cost guard: the `beforeSubmit` hook from `createGenerateImageTool`'s options, by default `createCostGuardHook` (see "Cost guard"). It is off unless the user turns it on; a refusal stops the call.

Any failure here returns an error ending "No request was sent; nothing was charged." Only then come uploads, submit, wait and download (kie.ai) or the Image API calls (OpenAI).

### kie.ai path

The spec is read through the client's cache (`media/kie/image-input.ts`: `loadKieImageSpec`, `buildKieImageInput`), then `kie-run.ts` uploads the references, runs `runKieJob` and reads the saved files. The result keeps the OpenAI shape: the first text block is `Generated image → <path>` (restored history reads it), then the size, then `kie.ai job <id>: credits used <n>; generation time <s>.`, then the preview image, with `imageResult` and `details` (`provider`, `jobId`, `outcome`, `creditsUsed`, `durationSec`, `savedPaths`). A non-raster result (for example svg) is saved and named by path without a preview. A kie.ai rejection at submit (422 and others) says no job was created and nothing was charged; time-out, cancel and failed downloads name the job id so it can be collected later. Job failures (`failed`, `timed-out`, `cancelled`, `download-failed`) also carry `details` with `provider: "kie"`, `jobId`, `outcome`, `creditsUsed`, `durationSec` and `savedPaths`; the types are `KieJobSummary` and `KieJobEndState` in `packages/gg-core/src/media-contract.ts` (exported from `@kenkaiiii/gg-core/media`), and the app needs `outcome` to show a failed job on the live card. While the job runs, the tool sends `MediaJobProgress` updates through `onUpdate` (`queued` after submit, `generating` on each poll, `saving` before download, each with elapsed and expected time), which the app shows on the image card. Details are not saved with the session, so reopened chats rebuild the outcome from the cost line and the fixed failure texts in `restoredKieJob` (`app-sidecar/history-rows.ts`); `history-rows.test.ts` pins those texts, so don't reword them without updating both.

## Listing models (`media_models`)

`media_models` is a read-only tool that lists media models from every connected provider with each option's allowed values, so the agent picks values instead of guessing or writing config files. The code is in `packages/ggcoder/src/media/model-listing.ts` (collecting) and `packages/ggcoder/src/tools/media-models/` (`params.ts`, `format.ts`, `tool.ts`); `tools/media-models.ts` is the public entry.

### Parameters

- `kind`: `image` (default), `video` or `audio`.
- `provider`: `openai` or `kie` only.
- `keyword`: case-insensitive match on the model id, title or (kie.ai only) description.
- `model`: one exact model id for its full detail; `kind` and `keyword` are ignored then.
- `limit`: how many models to show, 1–20 (default 8).

### Output

List mode prints one block per model: `id — title [provider]`, with `(default)` on the configured default image model, then the prompt limit, the reference inputs (`name: kind ×maxCount, formats, required`), one line per option (`name: a|b|c (default x)`, `integer 1–10 step 1` or `string`), the price note and the alternatives by name. Enum values are capped at 12 in the list and 40 in detail (`+N more`). Detail mode adds each option's description, every alternative with its own references and options, and the inputs the parser skipped ("not offered as options").

The list is capped at 8,000 characters and detail at 16,000. Blocks are cut at a block boundary (an oversized single block at a line boundary, marked "cut to fit"), and a footer gives the number of hidden matches and how to narrow them.

A model whose spec is missing (`openapi: null`), can't be parsed, or couldn't be fetched is shown as `id — title [kie] — not usable: <reason>`. If the kie.ai catalog itself fails, the OpenAI models are still listed with a note.

### Gating and default marker

The tool is registered in `tools/index.ts` only when OpenAI or kie.ai is connected, and it is pushed after every other tool so no existing tool moves (prompt cache). It is a deferred tool (`tool-tiers.ts`), loaded through `tool_search`. At run time it checks both providers again. OpenAI counts only when an OpenAI API key resolves, because `generate_image` needs one: with a ChatGPT-plan sign-in alone, OpenAI models are left out and a note says an API key is needed, and if kie.ai isn't connected either the tool returns an error with that explanation. With neither provider connected it returns an error. The `(default)` marker follows `generate_image`'s own default (`defaultImageModelId`): the `defaultImageModel` setting, else kie.ai's GPT Image 2.6 Flare when kie.ai is connected, else OpenAI's generation model when an OpenAI API key is connected.

### Cache behaviour

OpenAI models are static data (`media/openai/models.ts`), with no network calls. kie.ai models come from the client's 24-hour disk cache: the catalog is read first, kind and keyword filters apply to the catalog entry (its `taskType`, then the `-to-<kind>` id pattern), and specs are fetched only for the kie.ai matches that fit in `limit` after the OpenAI ones (the size cap may still drop some of them from the output), one at a time through the shared 1 request/second pacer. Catalog entries that don't say what they make are left out with a note. A second call within 24 hours makes no requests; a failed spec fetch is not cached, so it is asked for again.

Tests (`media/model-listing.test.ts`, `tools/media-models/tool.test.ts`, `tools/media-models/registration.test.ts`) use the fake kie.ai server and the saved spec fixtures; none calls the real API.

## Media adapters

Each image provider is one adapter under `packages/ggcoder/src/media/`, described with `@kenkaiiii/gg-core/media` data. OpenAI is the first one.

- `image-adapter.ts`: the seam every image provider implements. `ImageAdapter` has the `provider` and its `models` (contract data), the `responseFormat` it answers in, `modelFor(task)` (`text-to-image` or `image-to-image`), `generate(job)` returning an `ImageBatch` (decoded images plus the size the provider reports), `isGifRefusal(err)` and `describeError(err)` (a user-facing message for a known error, or undefined). An `ImageJob` carries the model, prompt, options by contract name, reference bytes and the abort signal.
- `openai/models.ts`: `OPENAI_MEDIA_PROVIDER` and the two models as `MediaModel` data: `gpt-image-2.6-flare` for generation and `gpt-image-2.6-sunburst` for edits (one to five `images` references). Options use the API field names: `background` (default opaque), `quality` (default auto), `size` (default auto), `output_format` (only `gif` is sent; png, jpeg and webp are re-encoded locally), `frame_count` and `frame_duration_ms`. `promptMaxChars` (32,000) is the limit the prompt check enforces.
- `openai/request.ts`: the endpoint URL, model names, the HTTP call (`callImageEndpoint`, global `fetch` with the retry policy from `tools/generate-image/retry.ts`), response parsing, and the typed errors for no access (403), no credit (429) and a GIF refusal (400), plus their user-facing messages.
- `openai/adapter.ts`: `createOpenAIImageAdapter({ apiKey, retry })`. It builds the request body (filling unset options from the model defaults, in the key order the API has always received), picks `generations` or `edits`, and maps the typed errors to their messages.
- `prompt-check.ts`: the pure prompt check run before anything is sent; `runPreSubmitChecks` (`tools/generate-image/pre-submit.ts`) calls it first for both providers and refuses with "The prompt needs changes first: …". `checkPrompt` counts characters by Unicode code point, enforces the lower of 32,000 and the model's `promptMaxChars`, an optional target length band, and a structure check (one `Avoid:` line with text on both sides, no image-size wording) that can be skipped per request. The prompt shape it expects is in [media-prompt-template.md](media-prompt-template.md).

### Adding another image provider

- kie.ai does not use `ImageAdapter`: its models come from live specs and run as background jobs, so `tool.ts` dispatches to `kie-run.ts` instead.
- A new provider with static models and direct replies can add `media/<provider>/` with `MediaModel` data and an `ImageAdapter`; keep its errors inside the adapter. Add its ids to `chooseImageModel` (and `ImageProviderId`), its dispatch to `tool.ts`, its key to the gating in `tools/index.ts`, and its models to `media_models` (`media/model-listing.ts` and the `provider` parameter), and run it through `runPreSubmitChecks` like the others.
- `media/openai/request.ts` imports `retry.ts` from `tools/` for now; move it into `media/` if a second adapter shares it.
- Keep every file under 800 lines with one purpose each, and update this doc when the layout changes.

## Media provider contract

`@kenkaiiii/gg-core/media` (`packages/gg-core/src/media-contract.ts` and `media-validate.ts`) is the provider-neutral shape every image, video or audio provider plugs into. It holds types and one pure validator only: no file access and no network calls. `generate_image` uses it for both providers: OpenAI's models are fixed data, and kie.ai's are parsed from live specs. No video tool exists yet; video and audio models can already be described with it.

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

- A new kie.ai model needs no code: it is listed by the catalog and parsed from its live spec. A new OpenAI model is one new `MediaModel` entry in `media/openai/models.ts`.
- A provider that answers directly adds an `ImageAdapter` (see "Adding another image provider"). A provider that runs background jobs follows the kie.ai path (`media/kie/jobs.ts`, `tools/generate-image/kie-run.ts`): map its states into `MediaJobState` and return a `MediaJobResult` with the saved files. The validator and the shapes stay unchanged.
- Fields that providers report differently stay optional or nullable; widen the contract only when a real provider can't be described with it.

## kie.ai spec parser

kie.ai publishes one OpenAPI document per model. `packages/ggcoder/src/media/kie/` turns one `{ model, openapi }` document into a `MediaModel`, so a new kie.ai model needs no hand-written option list. It is pure: no network calls and no file access. The `media_models` tool uses it to list kie.ai models, and `generate_image` uses it through `loadKieImageSpec` (`media/kie/image-input.ts`).

- `spec-ref.ts`: `resolveLocalRef(doc, ref)` and `deref(doc, schema)`. Only same-document pointers (`#/…`) are followed. Each segment is percent-decoded, then `~1` becomes `/` and `~0` becomes `~`. Keys are never trimmed, so a key ending in a space matches exactly. External refs, missing targets and cycles throw `KieSpecError`.
- `spec-inputs.ts`: `mapInputProperty(name, schema, required)` maps one `input` property to an option, a reference input, or a skipped entry with a reason.
- `spec.ts`: `parseKieModelSpec(doc, meta?)` and `KIE_MEDIA_PROVIDER` (`id: "kie"`, the same as `KIE_AUTH_KEY`). It returns `{ status: "usable", model, skipped }` or `{ status: "unusable", modelId, reason }`.
- `__fixtures__/`: saved specs for GPT Image 2.6 Flare, Sunburst and Economy text-to-image, Flare image-to-image, and Kling 4.0 Flash reference-to-video, taken from the public `docs.kie.ai/market/…md` pages (2026-11-28; `responses` and `callbacks` dropped). Tests read these files and never reach the network.

### Mapping rules

- The request body is read from `POST /api/v1/jobs/createTask` (`application/json`); options come from `properties.input`.
- Kind and task type come from the id's `X-to-Y` part (`text-to-image`, `reference-to-video`); otherwise from the tag text (`Image Models`, `Video Models`), with task type `<kind>-generation`. The result must be in `KIE_MEDIA_PROVIDER.capabilities` (image or video; the five `X-to-Y` types plus `image-generation` and `video-generation`), otherwise the model is unusable.
- `promptMaxChars` is `prompt.maxLength`. No `prompt` field gives 0; a prompt with no stated limit gives `Number.MAX_SAFE_INTEGER` and a `skipped` note, so the validator never rejects a prompt kie.ai would accept.
- Reference inputs: an array of URL strings (`format: uri` or an `^https?` pattern) gets `maxCount` from `maxItems`; a single URL string gets 1. The kind comes from the name, then the description (`video` → video; `image`, `mask` or `input_urls` → image). Formats come from the field's own "Accepted types: a / b" text (adding `jpg` next to `jpeg`), otherwise png/jpg/jpeg/webp for images and mp4/mov/webm for video. `required` comes from `input.required` or `minItems ≥ 1`.
- Options: `enum` (values kept as given, so `"4"` stays text), `boolean`, `integer`/`number` (`minimum`, `maximum`, `multipleOf` → `min`, `max`, `step`; because JSON Schema counts `multipleOf` from 0 but the validator counts `step` from `min`, a `minimum` that is off-step is raised to the next multiple, and the option is skipped when that passes `maximum`) and `string`. Exclusive bounds (`exclusiveMinimum`/`exclusiveMaximum` as numbers, or the OpenAPI 3.0 `true` form applied to `minimum`/`maximum`) take the stricter of the two: an `integer` gets `min = floor(n) + 1` / `max = ceil(n) - 1`; a `number` keeps the limit as an inclusive `min`/`max` (the contract has no exclusive bound), never copies a default sitting on it, and adds a `skipped` note that kie.ai rejects the exact limit. A property `oneOf`/`anyOf` made only of enums or consts becomes one merged enum. A default is copied only when it fits the type, range, step and allowed values. The description is the first paragraph, cut to 200 characters.
- An input-level `oneOf`/`anyOf` becomes `alternatives`, named from each branch `title` (or `option-1`, `option-2`…). Properties outside it stay on the model as the base.
- `title` is the operation `summary`; `priceNote` is taken from `meta` or a fixed kie.ai-credits line.

### What is skipped

These go into `skipped` with a reason instead of being guessed: nested objects and lists of objects (Kling's `elements`, the `svg` settings), URL inputs that are audio or of unknown kind (the contract has no audio references), URL lists with no `maxItems`, and either/or value shapes that aren't plain choices. Rules stated only in prose (for example "transparent needs png or webp") are not parsed; kie.ai's own validation message covers them.

### Unusable models

A model is listed but not usable, with a plain reason, when its `openapi` is `null` (kie.ai hasn't synced a spec), the request body or `input` is missing, the spec's `model` id differs from the document's, the kind can't be worked out or falls outside the provider's capabilities (for example `text-to-audio` or `video-to-video`), or a `$ref` is broken, external or circular.

## kie.ai key

- The kie.ai API key is stored in the shared `~/.gg/auth.json` under the `kie` key (`KIE_AUTH_KEY` in gg-core), as `{ accessToken, refreshToken: "", expiresAt }`. Saving and removing it go through `AuthStorage.setCredentials` / `clearCredentials`, which lock, re-read and atomically replace the file, so other providers' logins are never touched.
- To add it, run `ggcoder login` and pick **kie.ai** at the bottom of the list, then paste the key. The key is never printed or logged.
- It is a media-only key (`mediaOnly: true`, listed in `MEDIA_AUTH_PROVIDERS`): it is used only for image and video generation, has no chat models, and is left out of `AUTH_PROVIDERS`, model pickers and startup provider selection.
- In the desktop app, AI Providers → Image and video → kie.ai saves, tests and removes it through `GET`/`POST`/`DELETE /media/kie-key` (`app-sidecar/kie-key-route.ts`; Rust proxies `agent_kie_key_status`, `agent_kie_key_save`, `agent_kie_key_remove`). A save first checks the balance with the new key; a key kie.ai rejects is not saved. Right after a successful save the window shows the balance kie.ai reported; when reopened with a saved key it shows the last known balance (only a working one, never an error), and the Usage panel shows it too.

## kie.ai client

The request layer for kie.ai lives in `packages/ggcoder/src/media/kie/`. The `media_models` tool uses its catalog and spec calls; `generate_image` also uses its job and upload calls.

- `client.ts`: `createKieClient({ apiKey })` returns `request`, `listModels`, `getModelSpec` and `getCredits`. Requests go to `https://api.kie.ai` through gg-ai's `providerFetch` with `Authorization: Bearer <key>`, JSON headers and the GG Coder user agent.
- Uploads go to a second host, `https://kieai.redpandaai.co` (`KIE_UPLOAD_BASE_URL`; `uploadBaseUrl` overrides it), with the same key: pass `host: "upload"` to `request`. A `form` option sends a multipart `FormData` body instead of JSON; fetch then sets the content type with its boundary. Upload replies go through the same body-`code` checks, retries and error messages.
- `errors.ts`: `KieApiError` (`code`, `status`, plain `message`) and `kieErrorMessage`.
- `uploads.ts`: reference file checks and uploads (see "kie.ai reference uploads" below).
- `pacer.ts`: the shared discovery budget.
- `cache.ts`: the disk cache.
- `fake-kie-server.fixtures.ts`: `startFakeKie()`, a local fake kie.ai on `127.0.0.1` for tests. Later phases reuse it; no test calls the real API.

### Replies and errors

kie.ai answers `{ code, msg, data }` and often reports failures over HTTP 200, so a call succeeds only when the body `code` is 200. When the body has no code, the HTTP status is used.

| Code     | Message                                                  |
| -------- | -------------------------------------------------------- |
| 401      | The API key was rejected                                 |
| 402      | The account is out of credits                            |
| 422      | The request is invalid, followed by kie.ai's own message |
| 429      | Rate limited (retried first)                             |
| 433      | The sub-key reached its usage limit                      |
| 455      | kie.ai is under maintenance                              |
| 500, 501 | kie.ai failed (with kie.ai's message)                    |
| 505      | The feature is disabled for the account                  |
| other    | `kie.ai error <code>: <msg>`                             |

A 429 (in the body or as HTTP status) is retried up to 3 times: it honours `Retry-After`, otherwise waits 1 s, 2 s, 4 s with ±10% jitter. A cancelled call is never retried. Unreadable replies and network failures also become `KieApiError`. Every message is run through `redactText` with the key as a secret, so the key never appears in errors or logs.

### Catalog and spec cache

- `listModels()` fetches `GET /api/v1/models` once, unfiltered (filter locally), and caches it in `~/.gg/media-cache/kie/catalog.json`. kie.ai wraps the list as `data: { total, models: [...] }` (per kie.ai's agent skill, `kie-models.tar.gz` → `references/en.md`, checked 2026-11-28); `listModels` unwraps it and caches the flat list.
- `getModelSpec(id)` fetches `GET /api/v1/models/{id}/schema` and caches it in `~/.gg/media-cache/kie/schemas/<encoded id>.json`. Each id segment is encoded but the `/` between segments is kept, as kie.ai expects. Ids with empty, `.` or `..` segments are rejected before any request. The raw `{ model, openapi }` data goes to `parseKieModelSpec`.
- Cache entries are `{ fetchedAt, data }` and last 24 hours (`ttlMs` changes this). A missing, corrupt or expired file is refetched; `{ refresh: true }` always refetches. Writes are atomic (temp file, then replace), so two processes never leave a half-written file; the last writer wins.

### Discovery pacing

kie.ai's discovery endpoints (models, schema, price, success-rate) share 1 request per second per account. Catalog and schema calls, including their 429 retries, take a slot from one process-wide pacer first, in call order. The pacer is per process: two GG Coder processes on one account can still go over the limit, and the 429 retry covers that. Tests inject the clock, so they never really sleep.

### Balance

`getCredits()` calls `GET /api/v1/chat/credit` and returns the credit number; anything that is not a finite number is an error. It is not a discovery call, so it is not paced.

## kie.ai reference uploads

kie.ai models take reference images and videos as hosted links, so local files are uploaded first. `uploads.ts` checks them against the chosen `MediaModel`, then uploads them. `generate_image` uses it for kie.ai references.

- `uploadReferences({ client, model, alternative, references, jobId?, signal? })` takes `{ input, path }` pairs, where `input` is the model's reference input (for example `input_urls`, `image_urls` or `video_urls`). It returns `{ jobId, uploadedAt, usableUntil, links }`, where `links` maps each input to its hosted links in the order given.
- Files up to 10 MiB (`KIE_BASE64_MAX_BYTES`, inclusive) go to `POST /api/file-base64-upload` as a data URL with the file's MIME type. Larger files go to `POST /api/file-stream-upload` as multipart, streamed from disk so big videos are never read into memory. A 429 retry sends the whole file again.
- Reference videos use the same code path; there is no separate video tool.

### Checks before uploading

`checkReferences(model, references, { alternative })` runs before any request, and `uploadReferences` runs it too. Nothing is uploaded if any check fails; the `KieUploadError` lists every failure.

- A missing file, a folder or an empty file fails, naming the file.
- The kind and format come from the file extension (images: jpg, jpeg, png, webp, gif, bmp, tif, tiff, avif, heic, heif; videos: mp4, m4v, mov, webm, avi, mkv). Any other extension fails as "not an image or video file".
- The count, kind and format are then checked with `validateMediaChoices`. Failures start with the model title, for example `GPT Image 2.6 …: "input_urls" accepts at most 16 image references; got 17.` A model with input alternatives needs `alternative`. Option checks are left to the tool.
- The extension can be wrong about the content; kie.ai's own validation catches that.

### Per-job links and expiry

- Each call uploads to `gg-coder/<jobId>` (a new random id unless `jobId` is given) with file names `<n>-<name>`, so files in one job never overwrite each other (kie.ai replaces a file with the same name).
- Nothing is cached between calls: every job uploads its files again.
- kie.ai deletes uploads after 24 hours. `usableUntil` is the upload start plus 24 hours minus a 1-hour margin. Read links through `referenceLinks(uploaded)`, which refuses them after that time with "The uploaded reference links have expired …; upload them again for this job."
- If kie.ai sends no `http(s)` download link, or rejects a file, the error names the file (`Couldn't upload <name>: …`) and keeps kie.ai's code. Cancelling stops before the next file.
- `links` always holds lists; `buildKieImageInput` sends one link or a list depending on the input's type in the raw spec.

## Waiting for results

kie.ai jobs run in the background, so GG Coder has to check back for the result. Instead of checking every few seconds, it checks when the job is likely done, based on how long that model really takes. The pieces are in `packages/ggcoder/src/media/`; `generate_image` uses them through `runKieJob`.

- `wait-schedule.ts`: the pure scheduler. `nextCheck(...)` returns the next check time or "give up"; it does no I/O.
- `wait-for-job.ts`: `waitForMediaJob({ kind, typicalMs, poll, clock?, signal? })` sleeps until each check, calls `poll`, and returns the first `success` or `fail` result. On giving up it throws `MediaWaitTimeoutError` with a plain message, such as "Gave up after waiting 5m: the job was still generating." Cancelling stops the wait.
- `timings-store.ts`: learns the typical time for each model and settings.

### The schedule

- First check: the typical time plus 10% (at least 3 seconds extra).
- Then follow-ups 5, 10 and 15 seconds apart, then every 30 seconds.
- Limit: the later of 3 times the typical time and 5 minutes for images (30 minutes for videos). If a check would land past the limit, one last check happens exactly at the limit, then it gives up.
- Two checks of one job are always at least 100 ms apart (at most 10 a second), and a check is never in the past.

Example: an image model with a typical time of 45 s is checked at 49.5 s, 54.5 s, 64.5 s and 79.5 s, then every 30 s (109.5 s, 139.5 s, …), with the last check at 5 minutes.

### Queued jobs

While kie.ai reports a job as waiting or queuing (`queued` in the media contract), generation hasn't started. Each check that sees it queued restarts the schedule from that moment, so queue time never counts toward the generation limit. A separate queue limit (30 minutes for images, 2 hours for videos, measured from submit) stops jobs that never leave the queue.

### Learned times

- The typical time is the median of the last 20 finished runs with the same timing key (with an even count, the mean of the two middle values). With no history, a cautious guess is used: 45 s for images, 180 s for videos.
- The key is the model id plus the run-time settings that are set (`size`, `quality`, `resolution`, `aspect_ratio`, `duration`), sorted, for example `gpt-image?quality=high&size=1024x1024`. Use `timingKey(modelId, options)`.
- Runs are stored in `media-timings.json` in the GG Coder home folder as `{ version: 1, entries: { [key]: seconds[] } }`, newest last. Every GG Coder process shares it, so `recordTiming` locks the file, re-reads it inside the lock, keeps the last 20 and replaces it atomically. A corrupt file counts as empty.
- Only kie.ai's `costTime` is recorded (processing seconds, which already leave out queue time). Missing, non-number or non-positive values are skipped. `createTime`/`completeTime` are never used, because their difference includes time in the queue.

### Measured times

Smoke test on 2026-11-30 (desktop dev app, real kie.ai): GPT Image 2.6 Economy 1K took 48 s twice, Flare text-to-image (16:9, low, 1K) 39 s, Flare image-to-image (low, 1K) 27 s, as reported by kie.ai's `costTime`. The image cold-start guess was lowered from 60 s to 45 s to match: the first check now lands at 49.5 s instead of 66 s. Video times are not measured yet.

### Settings

Every number above lives in `MEDIA_WAIT_CONFIG` in `wait-schedule.ts`. Tests pass a fake clock to `waitForMediaJob`, so they never really sleep.

## kie.ai jobs

`packages/ggcoder/src/media/kie/` runs a kie.ai job from submit to saved files; `generate_image` calls it through `tools/generate-image/kie-run.ts`.

- `jobs.ts`: `runKieJob({ client, model, input, kind, outPath?, cwd, clock?, fetch?, timingsFile?, signal? })` reads the typical time for `timingKey(model, input)`, submits, waits with `waitForMediaJob`, then saves the results. `resumeKieJob({ client, taskId, kind, … })` collects a job by id. `submitKieJob` and `checkKieJob` are the single calls underneath.
- `job-results.ts`: `parseKieRecord(data)` and `mapKieState(state)` turn a `recordInfo` reply into plain fields. Pure, no I/O.
- `download.ts`: `downloadResults({ links, outPath?, cwd, … })` saves result files.

### Submit and wait

- Submit is `POST /api/v1/jobs/createTask` with exactly `{ model, input }`. `callBackUrl` is never sent: a desktop app can't receive webhooks. A reply without `taskId` is an error.
- Checks are `GET /api/v1/jobs/recordInfo?taskId=<encoded id>`, timed by the schedule in "Waiting for results". kie.ai's `waiting` and `queuing` count as queued; an unknown state counts as still generating, so the wait goes on.

### Reading results

- `resultJson` is a JSON string (null or empty when the job failed). A parsed `response` object is used when `resultJson` is empty. A bad or empty value gives no files, never a crash.
- Links come from `resultUrls`, Seedance's `lastFrameUrl` and OmniHuman's `resultObject.mask_urls` (these expire after 1 hour, so results are downloaded straight away). Only `http(s)` links are kept, without duplicates.
- Text output (`resultObject`) is returned as it is; a job with no files is still a success.
- `param` is JSON text whose `input` is JSON text again; it is parsed twice to rebuild the timing key when resuming.

### Downloads

- Files are streamed to disk (big videos are never held in memory) through `providerFetch`, without the kie.ai key: the file host never sees it.
- Default path: `<cwd>/.gg/generated/<timestamp>.<ext>`. The caller can give a file or a folder (an existing folder, or a path ending in `/`); relative paths resolve against `cwd`. A file path with no extension gets one. Several files are numbered `_1`, `_2`, ….
- Each file is created exclusively (flag `wx`). If the name is taken, `<name>_2`, `<name>_3`, … are tried, so an existing file is never overwritten.
- The extension comes from the link, then the `Content-Type`, else `bin`.
- A failed or cancelled download removes only the partial file it created; earlier files stay.

### Outcomes

Every outcome carries `jobId`.

| Status            | Meaning                                                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `done`            | A `MediaJobResult` with `files`, `creditsUsed` (`creditsConsumed`) and `durationSec` (`costTime`), plus `links` and `resultObject`. `costTime` is recorded in the timings file.                               |
| `failed`          | No download, no timing. Error: `kie.ai couldn't finish the job (code <failCode>): <failMsg>`.                                                                                                                 |
| `timed-out`       | "Stopped waiting after <time>. The job may still finish and be charged on kie.ai; collect it later with job id <id>."                                                                                         |
| `cancelled`       | "Stopped waiting. The job may still run and be charged on kie.ai; collect it later with job id <id>." Cancelling never stops the job on kie.ai.                                                               |
| `download-failed` | The files saved so far and the links left. kie.ai keeps result files for 14 days, so resuming downloads them again. `cancelled: true` (note "Saving was cancelled. …") means the user cancelled while saving. |

A check that fails after submit (network error, 5xx) throws `KieJobError` with `jobId` and the same "may still finish and be charged" note, so the id is never lost. Cancelling before the submit finishes just rethrows the abort.

### Resume

`resumeKieJob` checks once. A finished job is finished the same way as above, except its timing is not recorded: the run or resume that saw it finish already recorded it, so resuming it again (for example after `download-failed`) can't count one job twice. A running job is waited on with the schedule anchored at kie.ai's `createTime` (now when missing); the model and timing key come from the record.

Both `run` and `resume` record each finished or failed job's `creditsUsed` in the cost guard's spending ledger before downloading (see "Cost guard"); the ledger is keyed by job id, so this never counts a job twice either.

Tests use the fake kie.ai server (which can also serve raw file bytes), an injected clock and temp folders; no test calls the real API.

## Cost guard

An optional cap on kie.ai spending, checked in code as the last pre-submit check, before any upload or job submit. It is off by default, and while off it never blocks anything, reads no ledger and makes no balance request. OpenAI calls are never guarded (OpenAI has no credits). The code is `packages/ggcoder/src/media/cost-guard.ts` (settings and decisions) and `media/spending-ledger.ts` (what was spent). The app sets it too (see "In the app" below).

### Settings

`mediaCostGuard` in `~/.gg/settings.json`, the same file as `defaultImageModel`:

```json
{ "mediaCostGuard": { "enabled": true, "dailyCreditLimit": 400, "minBalance": 100 } }
```

- `enabled`: the guard runs only when this is `true`. A missing key, `false` or an unreadable settings file means off.
- `dailyCreditLimit` (optional, above 0): credits kie.ai may use per local calendar day. A request is refused once today's recorded spending is at or above it. The day is the machine's local date, so it resets at local midnight.
- `minBalance` (optional, 0 or more): a request is refused when the live kie.ai balance (`getCredits`) is below it. If the balance can't be read, the request is refused with the reason.

Either limit works alone; with neither set, an enabled guard allows everything. With `enabled: true` and an invalid value (for example `"dailyCreditLimit": "lots"`), or an unknown key (for example a misspelled `"dailyCreditLimt"`), every kie.ai request is refused with a message naming the key and the bad value or the unknown key, since the user asked for a guard. The settings file is read fresh on every kie.ai call, so a change applies at once in every pane and process.

### Spending ledger

`~/.gg/media-spending.json`: `{ "version": 1, "jobs": { "<jobId>": { "day": "YYYY-MM-DD", "credits": <n> } } }`. Every kie.ai job's `creditsConsumed` is recorded when the job finishes or fails, whether or not the guard is on, so turning it on mid-day counts earlier spending. Entries are keyed by job id (collecting a job again never counts it twice) and pruned after 40 days. Writes lock the file, re-read it inside the lock and replace it atomically, so several processes can record at once. A missing or corrupt file reads as empty, and a write failure never loses a paid result. Jobs that report no credits are not recorded; a timed-out or cancelled job is recorded once it is collected.

### Messages

A refusal reads "The cost guard stopped this request: …" followed by "No request was sent; nothing was charged.", for example:

- "Today's kie.ai spending is 480 credits; the daily limit is 400 (it resets at local midnight). To change it, edit `mediaCostGuard.dailyCreditLimit` in <settings path>, or set `mediaCostGuard.enabled` to false."
- "The kie.ai balance is 90 credits, below the minimum balance of 100. To change it, edit `mediaCostGuard.minBalance` in <settings path>, or set `mediaCostGuard.enabled` to false."

### In the app

AI Providers → Image and video → kie.ai opens the kie.ai window; its "Spending limits" section sits under the key. A "Limit kie.ai spending" checkbox (off by default) shows two optional fields, "Daily credit limit" and "Minimum balance" (blank means no limit), plus "Used today: N credits". Values are checked in the window and again by the daemon; Save stays disabled while a value is invalid or nothing changed. Turning the guard off keeps valid limits for next time. If the saved value is invalid while enabled, the window says kie.ai requests are stopped and that saving replaces it.

Route: `packages/ggcoder/src/app-sidecar/cost-guard-route.ts`.

- `GET /media/cost-guard` → `MediaCostGuardView` (`@kenkaiiii/gg-core/media`): `{ settings, invalid, spentToday }`. `spentToday` comes from the spending ledger for the current local day.
- `POST /media/cost-guard` with a `MediaCostGuardLimits` body: checked with `MediaCostGuardSchema` (400 with fixed text when invalid, nothing written), then saved through `SettingsManager.set("mediaCostGuard", …)` (file lock and atomic write). A settings file that exists but isn't a readable JSON object is never overwritten (409). Answers the fresh view.
- Crashes go through `broadcastError` with fixed text (500).

Rust proxies `agent_cost_guard_get` / `agent_cost_guard_save` (`commands/media.rs`) attach the session; the typed wrappers are `gg-app/src/cost-guard.ts`, and the UI is `gg-app/src/CostGuardSection.tsx`. Since the guard re-reads the file on every kie.ai call, a save applies without a restart.

### Limits of measurement

kie.ai states prices only as prose, so the guard never predicts a job's cost: it counts credits actually used. One job can therefore take spending past the daily limit; the next request is then refused. Spending outside this app (another tool, the kie.ai website) is not in the ledger; `minBalance` covers that, at the cost of one balance request per kie.ai call.

## kie.ai balance in the app

The desktop app reads one kie.ai balance that the daemon keeps for every pane and window, so all panes show the same number. Code: `packages/ggcoder/src/app-sidecar/kie-balance.ts` (cache) and `kie-balance-route.ts` (route); Rust proxy `agent_kie_balance` in `gg-app/src-tauri/src/commands/media.rs`; wrappers `getKieBalance`, the pane client's `getKieBalance` and `onKieBalanceChange` in `gg-app/src/agent.ts`. The shape is `MediaBalanceSnapshot` from `@kenkaiiii/gg-core/media`.

### Route

`GET /media/kie-balance` returns the cached balance; `GET /media/kie-balance?refresh=1` asks kie.ai again, and `&quiet=1` (used by the Usage panel's credits row) only logs a failure instead of showing it in chat. Both answer 200 with a snapshot: `{ provider: "kie", status, credits, fetchedAt, checkedAt, problem?, message? }`. The route is per session (the Rust proxy attaches the pane's `x-gg-session`), so its error banner lands in that pane.

### Statuses

- `ok`: `credits` was just read.
- `stale`: the last refresh failed; `credits` and `fetchedAt` are the last known values.
- `unavailable`: the read failed and nothing is known; `credits` is null.
- `no-key`: no kie.ai key is saved; `credits` is null and nothing is sent to kie.ai.

On failure `problem` is `key-rejected` (kie.ai code 401), `rate-limited` (429), `unreachable` (no reply) or `failed` (anything else), and `message` is fixed text written by GG Coder, never kie.ai's own words.

### Cache rules

- One cache and one in-flight request for the whole daemon: callers at the same time share one request.
- A result (including a failure) is reused for 60 seconds; `refresh=1` skips that wait.
- After every `generate_image` call (main agent and Ken), and after the kie.ai key is saved or removed, the daemon refreshes the balance. Those failures are only logged.
- When the balance changes, the daemon sends a `media_balance` event with the new snapshot to every window; `onKieBalanceChange` listens for it.

### Errors and key safety

- A failed `refresh=1` (without `quiet=1`) goes through the session's `broadcastError` with a fixed headline, message and guidance, and the route still answers 200 with the stale or unavailable snapshot. Cached reads and the after-generation refresh never raise a banner.
- If the route itself crashes, it reports through `broadcastError` and answers 500 with `{ "error": "The kie.ai balance is temporarily unavailable." }`, which the Rust proxy passes on as the error text.
- The key stays in the daemon. The cache is tied to a SHA-256 fingerprint of the key held only in memory; logging out or changing the key drops the last known balance, so another account never sees it. Neither the key nor the fingerprint is in a snapshot.

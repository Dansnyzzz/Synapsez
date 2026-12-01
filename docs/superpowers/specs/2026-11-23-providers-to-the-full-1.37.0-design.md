# 1.37.0: every provider, used to the full (design)

**Status:** draft, written 2026-11-23 at the owner's request ("bạn viết sẵn luôn 1.37 đi cho đỡ quên"). It is to be reviewed by the owner. The implementation plan is written once 1.36.0 is on `main`, because 1.36.0 moves the files and lines this builds on.

**Source:** in 1.36.0, the owner asked for every provider's docs to be read closely and used to the full ("đọc các docs của các providers … để tận dụng full 100% A-Z"), the three existing providers included. They chose:
- 1.36.0 takes the small, high-value items (Task 2c of its plan).
- The bigger items come here.

All five providers' docs were read on 2026-11-23, and the facts that matter were checked live with the owner's keys. The full findings are in the 1.36.0 plan's workspace: `.superpowers/sdd/2026-11-23-providers-clips-docs-guests/provider-docs-2026-11-23.md`.

## What 1.36.0 already does (do not redo)

1.36.0 adds and changes the following:
- **New providers.** Runcrate and CoArena are added, with keys used both ways and errors read by code. Runcrate is sent `X-Runcrate-Log: off`. CoArena is used only when a person picks it.
- **Usage and coverage.** Every surface covers every provider, with live usage figures (Task 2b).
- **Who answered.** Each turn shows who answered: the model, the host and the attempt.
- **Failures and cost.** A cut-off answer is not stored as finished. $0 shows as free. More errors get plain sentences. OrcaRouter forwards Claude/OpenAI cache fields. OpenRouter gets `session_id`.
- **Gemini.** It is sent xhigh where taken, remembers each model's thinking form, and has honest free-key copy.
- **Admin.** The admin sees OpenRouter's credits.
- **Shared model keys (owner, 2026-11-30).** The deployment's model keys are for guests, administrators and paid plans only. An ordinary account brings its own model key. Pictures and document indexing count as model use (owner, 2026-12-01), so they follow the same rule. Item 10 below widens which keys can do them.

## The items

**Marks used below:**
- **LIVE**: checked on 2026-11-23 with the owner's keys.
- **DOCS**: read in the provider's docs. These were read through a page-summarising fetch, so the plan re-reads the exact page before building on it.

### 1. The exact billed cost of each turn

**Why:** today a turn's cost is the provider's inline figure or Ephapse's estimate. Each provider has an authoritative figure that settles later. The owner asked for "chính xác, thực tế" (exact, real).

| Provider | Where the settled figure is | Facts |
|---|---|---|
| OpenRouter | `GET /api/v1/generation?id=<x-generation-id>` | LIVE: the response header `x-generation-id` is present. The lookup answered 404 1.5 s after the call, so it is not ready at once. How long it takes to appear is unknown and must be measured. |
| OrcaRouter | `GET /v1/generation?id=<X-Orca-Request-Id>` | DOCS: "the lookup is authoritative" over the inline `usage.cost_usd`. A 404 needs a brief retry. Limited to 120 lookups a minute. LIVE: the header `x-orca-request-id` is present. |
| CoArena | `GET /api/v1/requests/{id}` (id = `x-coarena-request-id`) | DOCS: `cost_usd` is null while in flight; `cost_estimated` flags an estimate; the row also gives `billed_output_tokens`. LIVE: the header is present. |
| Runcrate | `GET https://www.runcrate.ai/api/v1/requests/{id}` (id = `X-Request-Id`) | DOCS (from a summary only): `cost` is a string, "exact". Must be confirmed live first. |
| Google | none per call | Cost = tokens × the price table. Grounding and image charges are added from their own prices (item 6). |

**Design:**
- **Recording.** Each usage row keeps the provider's request id.
- **Settling.** A settle step fills `cost_settled` and the time it was settled. Rows are taken oldest first, in small batches, under each provider's lookup cap. It runs from the existing daily heartbeat, and also when the Usage page is opened for rows older than a few minutes.
  - Ephapse runs on Vercel's free tier, so there is no long-lived worker.
- **Display.** A row shows "settled" or "estimated".
- **Logging.** A settled figure that differs from the estimate by more than 10 % is logged, so the estimates can be corrected.
- **Rules:**
  - Never ask about another account's request.
  - A lookup's answer never reaches a model.
  - Lookups stop for a provider once it returns 401.

**Tests:** a stubbed fetch with each provider's shape covers settling, the 404-then-ready case, the cap, and an estimate shown until settled. Each provider's request-id header is stored.

### 2. Explicit context caching on Gemini 3.x, for keys with billing

**Facts.** LIVE: `models.list` shows `createCachedContent` on the 3.x Flash line (3.5, 3.6, 3.7, 3.8), the 2.5 line and the 3.1 Pro preview, but **not on Gemini 4** (Argon, Carbon, Hydrogen, Neon). DOCS:
- Implicit caching is on by default for 2.5 and newer. Its minimum is 2,048 tokens on 2.5 and 4,096 on 3.1 Pro and later.
- Explicit caches charge storage, $1.00 to $4.50 per million tokens per hour.

**Why.** A project's sources and a long system prompt are resent in full on every step of an agent turn.

**Design:**
- Off by default. A per-project switch, "Keep this project's sources ready on Google (storage is billed to your key)", is offered only when:
  - the person's own Google key is in use;
  - the model supports `createCachedContent`;
  - the sources pass the provider's minimum.
- The cache's id and expiry are kept per project and model. A short TTL (10 minutes, renewed while the chat is active) keeps storage small.
- The Usage page shows the cached tokens and the storage hours.
- **Never on the deployment key, and never for guests.**

**Open decision D1:** opt-in per project, which is recommended, or automatic for keys with billing.

### 3. Prompt order that the automatic caches can reuse

**Facts.** DOCS: Gemini says "put large, common content at the start". OpenRouter and OrcaRouter pass the providers' automatic caching through, and both report `cached_tokens` (LIVE on OpenRouter).

**Design.** First **measure**: log the cached share per provider and model for a week, from usage that is already recorded. Then reorder only if it helps: put the stable parts first (system prompt, tool catalogue, project sources) and the moving parts last.

**Test:** the prompt assembled for two consecutive steps shares its longest stable prefix.

### 4. Fallback chains for paid models on OrcaRouter

**Facts.** DOCS:
- `extra_body.models` with `route: "fallback"` takes up to 5 models.
- Free ids may only be the primary; a free id later in a chain "is silently dropped". Billing is at the serving model's rate.
- `X-Orca-Fallback-Level` and `X-Orca-Fallback-Model` name the model that served.

**Design:**
- **Off by default.** An account setting, "If my paid model is down, use a similar one that costs no more", is offered only when a paid model is the person's choice.
- **The chain** is built from the catalogue: the same maker and family first, every entry priced at or below the primary, and at most 5. The chain is never sent with a free primary.
- **Shown in the turn's model line:** the fallback that served (from 1.36.0's "who answered").

**Open decision D2:** opt-in with a price ceiling, which is recommended, or off entirely.

### 5. OpenRouter: Strict-mode tags, routing guards, the tool-accuracy variant

**Facts.** LIVE: `GET /api/v1/endpoints/zdr` lists 928 endpoints, each with model id, name, context and pricing. DOCS:
- `provider.require_parameters: true` routes only to endpoints that support every parameter sent. A 503 means no endpoint qualified.
- `provider.max_price` caps the price.
- The `:exacto` variant favours endpoints that are accurate at tool calls.

**Design:**
- **Strict tags.** Read the ZDR list once a day with the catalogue. In the model picker, a model that Strict cannot serve is tagged while Strict is on, so the person knows before sending. Today they learn only from the error.
- **`require_parameters: true` on turns that send tools.** A 503 "no provider" is read as "model unavailable" and moves on as today.
- **`max_price` on paid models.** The ceiling is the listed price plus a 10 % margin, so a price change never surprises anyone.
- **`:exacto` on tool-heavy turns** (more than 5 tool calls planned or seen), only where the model lists it. Measured first on the eval set (`/eval`) against the plain id.

### 6. Google: grounding counted, files, server tools, batch

**Grounding on a person's own key.** DOCS: 5,000 grounded requests a month are shared across Gemini 3+, then $14 per 1,000. Gemini 2.5 and older charge per prompt. Grounding is not on the free tier.
- **Design:** count grounded searches per account per month. The Usage page shows "N of 5,000 this month". At 80 % there is a notice. At 5,000, searches move to the other engines unless the person has turned on "allow billed searches on my Google key".
- **Open decision D3:** stop at the allowance unless allowed, which is recommended, or warn only.

**The Files API for large media.** Today video and audio go inline and are limited by the request size.
- **Design:** above the inline limit, upload to Google's Files API for the turn, then delete the file afterwards.
- **Privacy:** these files sit at Google for up to its retention period. The privacy page says so. The rule never to send Google data elsewhere is unchanged.

**URL context and code execution as server-side tools on Gemini.** They are cheaper than Ephapse's own fetch and sandbox for simple cases.
- **Design:** offered to a Gemini model only when Ephapse's own tool would do the same job. Google sees the URL; the tool note says so.
- **Measure first** on `/eval`.

**The Batch API.**
- **Design:** only for automations that are not urgent (scheduled summaries), on a person's own key. The automation says it may take up to a day.
- **Open decision D5:** use it, or not at all. Both are reasonable; the recommendation is to use it only where the person picks "not urgent".

**Token limits from `models.list`.** LIVE: each model gives `inputTokenLimit` and `outputTokenLimit`.
- **Design:** size `maxTokens` from them instead of a fixed 32,000, so thinking cannot eat the whole answer. Today `MAX_TOKENS` is handled after the fact.

### 7. Structured output where a provider enforces it

**Facts:**
- OpenRouter: `structured_outputs` in a model's `supported_parameters` (DOCS).
- Gemini: `responseJsonSchema` (DOCS).
- Runcrate: `structured_outputs` in `supported_features` (LIVE).
- CoArena: `json_schema` and `json_schema_enforced` in `capabilities` (DOCS). When `json_schema_enforced` is false, the schema is only asked for in an instruction.

**Design:** for Ephapse's own JSON calls (titles, memory tidy, plan steps and others), send the schema where enforced, and keep today's repair where it is not. **Measure** the repair rate before and after.

### 8. A weekly check of each provider's shapes

**Why:** several addresses Ephapse relies on are undocumented. They work live today, but nothing promises they will stay:
- OrcaRouter `/v1/tools/balance` and `/api/pricing`;
- Runcrate `/v1/auth/key`;
- CoArena's list without a free flag.

**Design:**
- **Script.** `scripts/providers-check.mjs` grows to all five providers. It checks each list, key or usage endpoint, and each error's shape, against stored fixtures.
- **Heartbeat.** The heartbeat runs a shape-only version once a week, with no chat calls, using the deployment keys.
- **Alert.** On a change, it logs a warning the admin sees, naming the provider and the field.
- It never prints a key.

### 9. Two owner options, not code

- **CoArena.**
  - **What the docs say:** an account granted more gets more free use, and on every model. The ask steps are $5, $10, $25 … a day, and 60, 120, 300 requests a minute.
  - **The owner's option:** the owner can ask on CoArena's API page, by hand, for the deployment account.
  - **What Ephapse does and never does:** it never asks by itself. `POST /limits/requests` stays uncalled. The admin page shows the ask's status from `GET /api/v1/limits`.
- **Runcrate:** the shared account stays without credit or a card. Otherwise free use past the weekly allowance is billed at half price. The owner checks it after every Runcrate change.

### 10. Pictures and document search without a Google key (added 2026-12-01)

**Why:** since 1.36.0, an ordinary account brings its own model key. Pictures and document indexing count as model use. The owner ruled this on 2026-12-01: "tôi vẫn muốn giữ như vậy ở ảnh và embedding". The owner then asked whether a Google key is the only way ("phần ảnh và embedding bắt buộc dùng gg api key mà không có phương án nào khác hả") and asked for the options to be added here ("thêm vô giúp tôi luôn").

**What happens today:**
- **Pictures** are made on a Google key only, with `gemini-3.1-flash-image` (`server/tools/cloud.js`, `generateImageTool`).
  - Google's forum reports that free keys get a quota of 0 for the image models.
  - If that holds, a free Google key makes no picture at all. This is not yet checked live.
- **Document indexing** uses OpenAI or Google (`server/rag.js`, `EMBEDDERS`).
  - OpenAI has no free tier.
  - An account with neither key cannot index, because `noEmbedder` throws. Its project sources cannot then be searched.
- The comment above `EMBEDDERS` says OpenRouter "routes chat only". That is out of date.

**Facts (DOCS, read through search summaries on 2026-12-01):** re-read the exact pages, and check each fact LIVE before building on it.
- **OpenRouter embeddings.** OpenRouter has `POST /api/v1/embeddings` and lists its models at `GET /api/v1/embeddings/models`. The docs' example model is `openai/text-embedding-3-small`.
- **OpenRouter pictures.** OpenRouter makes pictures through `POST /api/v1/images`, and through chat completions with `modalities`:
  - `["image", "text"]` for models that answer with both, Gemini's among them;
  - `["image"]` for image-only models.
  - The image models are listed at `GET /api/v1/images/models`, or with `output_modalities=image`.
- **Free image models listed on 2026-12-01:**
  - `x-ai/grok-imagine-image-quality:free`;
  - `google/gemini-2.5-flash-image-preview:free`.
  - Free models are withdrawn often. Read the list live; never hard-code it.
- **Unknown:**
  - whether any OpenRouter embedding model is free;
  - whether a key with no credit can call a paid one.

**Design:**
- **10a. OpenRouter indexes documents.**
  - Add `openrouter` to `EMBEDDERS`, after OpenAI and Google.
  - Use a free embedding model, read live. Use a paid one only when the key reports credit (1.36.0's rule: paid only when the provider says the key has credit).
  - Vectors from two models can't be compared. Keep the existing mismatch check that asks for a re-index.
  - Never use CoArena.
- **10b. OpenRouter makes pictures.** OpenRouter's free image models (read live) are used when the account has no Google key that can make pictures: either it has none, or Google answers with a quota of 0. The key is the account's own, or the deployment's for an account the shared-key rule allows. Everything else stays as today:
  - the Usage Policy check (`imageSafety.js`) runs first;
  - the picture is stored the same way;
  - the Google-data rule (`googleData.js`) applies whichever service makes it, so no picture is made in a conversation that holds Google data;
  - nothing the person or the model reads names the service (1.33.4).
- **10c. Keyword search when nothing can index.**
  - With no embedder, a project's sources are still split and stored, and are searched by keyword on the server (for example BM25 over the stored chunks), with no provider involved.
  - The search tool says it was a keyword search.
  - When a key that can index arrives, a re-index adds the vectors.
  - Nobody is blocked from searching their own documents for want of a key.
- **10d. What the person is told.** Settings, the key card and the guide say which kind of key unlocks pictures and document search, in the quick-start voice.

**Tests:**
- A stubbed fetch for each new path.
- An ordinary account with no key never spends a shared key on pictures or indexing. 1.36.0's key-caller scan grows to cover the new callers.
- Keyword search works with no key at all.
- The order in which pictures fall back.
- The Usage Policy check runs before any picture call.

**Live checks** are made by the controller with the owner's keys, one call each with no loops, and recorded in the ledger:
- a free OpenRouter key with no credit:
  - each candidate embedding model;
  - one picture from each listed free image model;
- a free Google key: one picture. A quota of 0 is expected; Google's free key allows 20 requests a day per model.

## Carried from 1.36.0

1.36.0's final whole-branch review triages its parked minor findings. When 1.36.0 ships, the ones not fixed there are copied into this section, each with its ledger line.

## Open decisions for the owner

| # | Question | Recommended |
|---|---|---|
| D1 | Explicit caching on Google | Opt-in per project, own keys with billing only |
| D2 | Fallback chains on OrcaRouter | Opt-in, never pricier than the chosen model |
| D3 | Grounding past Google's monthly allowance | Stop at the allowance unless the person allows billed searches |
| D4 | Settled versus estimated cost | Show the settled figure when it arrives, and mark estimates |
| D5 | Google's Batch API | Only for automations the person marks "not urgent" |
| D6 | Pictures and document indexing on OpenRouter (item 10a, 10b) | Free models only; a paid model only when the key reports credit; the account's Google key first when it can make pictures |
| D7 | Keyword search when nothing can index (item 10c) | Yes, on by default, and the tool says it is a keyword search |

## Testing

- **No real network calls in tests.** Every new reader is tested with a stubbed fetch, and each provider's fixture is copied from a live answer the controller records.
- **Money paths** (settled cost, fallback chains, grounding counter, explicit caching): one test each that proves the deployment key never pays, and one that proves an estimate is never shown as settled.
- **Live checks** are run by the controller with the owner's keys and recorded in the ledger. Anything that needs a paid call is listed as unverified live.
- **Measurements before changes** (cache share, `:exacto`, structured-output repair rate) are recorded with numbers before the change and after.
- **Gates:** the full gate and `test:ui` before merge, as always.

## Out of scope

The following are considered and not planned:
- **OpenRouter's web search and file parser.** Both are billed per use, and Ephapse has its own.
- **Exposing `orcarouter/auto`.** It can pick a paid model.
- **OrcaRouter's Fusion.** Its fan-out costs are not reported in the cost lookup.
- **CoArena's arena (battles, votes).** It is a different product.
- **Sending ratings to CoArena.** Ephapse's thumbs stay in Ephapse.
- **Responses and Anthropic-style endpoints on Runcrate and CoArena.** Chat Completions covers what Ephapse needs.

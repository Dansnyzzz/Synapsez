# Free-model providers, sharp clips, quick start with docs, and guests: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ephapse 1.36.0 does four things:
1. adds Runcrate, CoArena and Kilo, through one provider table;
2. records every guide clip sharp and paced;
3. replaces the 7-step guide with a 3-card quick start and public user docs;
4. lets anyone try it without an account, with free models only and within limits.

**Architecture:**
- **Providers:** `server/providers/registry.js` describes each OpenAI-compatible provider, and the modules that named OpenRouter and OrcaRouter read it instead.
- **Clips:** made by two recorders, `scripts/record-onboarding.mjs` (reworked) and `scripts/record-keys.mjs` (new). Both record at 2× and write paced H.264 MP4.
- **Docs:** static pages under `public/docs/`.
- **A guest** is a `users` row with role `guest`, made after a Cloudflare Turnstile check. Its tools are withheld on the server, and it is capped and swept after 7 days.

**Tech stack:** Node 22 and Express on Vercel; Postgres or PGlite (`server/store/pg.js`); the hand-rolled test harness; Playwright UI suites; the ffmpeg that Playwright installs.

**Spec:** `docs/superpowers/specs/2026-11-23-providers-clips-docs-guests-design.md`, approved by the owner on 2026-11-23. Read it once; this plan pins what it left open.

## Global Constraints

**The owner's decisions (2026-11-23):**
- **OpenCode** is dropped. Its free chat models answer only inside OpenCode.
- **Keys** work both ways, as with OpenRouter. A person's own key is used first, and the admin's deployment keys are shared within each provider's limits.
- **Provider clips** come from a recording script plus one sign-in, done by hand by the owner in the script's own Chrome window. Ephapse never types a password.
- **Pacing:** key moments play at **1×**, each held about **0.6 s** before and after; everything between plays at **4×**; a pause over **1.5 s** is cut to **0.3 s**; speed changes are ramps. A small **"4×"** mark shows in a corner only while sped up.
  - Provider clips come to about **8–15 s**, step clips to about **6–12 s**.
  - **No caption under any clip.**
- **The quick start** has 3 cards ("Just type", "More free models in 30 seconds", "What Ephapse can do"). **User docs** live at `/docs/`, in vi and en.
- **Guests** have **free models only**:
  - **20 messages a day per guest**, a **cap per IP** (40 a day), and a **daily cap for all guests together** (no more than **20 %** of the deployment's free capacity);
  - **no** web search, page reading, files or uploads, cloud computer, pictures, connectors, MCP, bots, automations, projects, sharing, settings or keys;
  - **Cloudflare Turnstile** plus the limits;
  - conversations are **kept 7 days from the last message and carried over on sign-up or sign-in**, then deleted.
- **One release:** 1.36.0.
- **Kilo is dropped** (owner, 2026-11-23: "bỏ kilo đi vì tôi không cần nó nữa").
  - The release adds **Runcrate and CoArena** only.
  - Remove Kilo's entry, facts, tests, ceiling and strings in Task 2's fix round, and leave it out of Tasks 4, 6 and 9: no key page, no clip, no privacy line. Its column in the table below is superseded.
  - The six provider clips become **five**: OpenRouter, OrcaRouter, Google, Runcrate and CoArena.

**The providers, from their docs on 2026-11-23.** All of this must be confirmed live, in Task 2.

| | Runcrate | CoArena | Kilo |
|---|---|---|---|
| Base URL | `https://api.runcrate.ai/v1` | `https://coarena.ai/api/v1` | `https://ai-gateway.kilo.ai/api/v1` |
| Key | `Bearer rc_live_…` | `Bearer …` (shape unknown) | `Bearer <JWT>` |
| Keys page | runcrate.ai dashboard → Keys → API Keys | coarena.ai/account/api | app.kilo.ai → Your Profile |
| Free models | `deepseek-ai/DeepSeek-V4.1-Flash`, `zai-org/GLM-5.3-Flash`, `zai-org/GLM-5.3`, `openai/gpt-oss-120b`, `Qwen/Qwen3.8-Flash` | not listed; find live | ids ending `:free`, plus `kilo-auto/free` |
| Limit errors | `free_allowance_used` (weekly, Monday); `overloaded` + `Retry-After` | 429, daily reset 00:00 UTC; 30/min, 2 at once | 429 |
| May receive Google data | no | no (policy not stated) | no |

**Settings:**
- Provider keys are stored as for OpenRouter: a person's own in Settings → Providers, and deployment keys in the key pools. The env names are `RUNCRATE_API_KEY`, `COARENA_API_KEY` and `KILO_API_KEY`, following how `OPENROUTER_API_KEY` is read.
- **Turnstile:** `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. Without both, guest mode is **off**.
- **`GUEST_MODE`:** `off` turns guests off. When unset, they are on if Turnstile is set. An admin toggle overrides both.

**Clips:**
- **MP4 H.264** (`-c:v libx264 -pix_fmt yuv420p -movflags +faststart`, CRF about 20, preset slow), recorded at **2×** (`deviceScaleFactor: 2`). There is **no byte cap**, but the plan expects about 1–3 MB a clip.
- **Posters:** JPG at 2×.
- **Recording dates** go into `clips.json`, never into a caption.

**CSP:** `https://challenges.cloudflare.com` goes in `script-src` and `frame-src`, for Turnstile only, in both the Express policy (`server/securityHeaders.js`) and `vercel.json` (`deploy.test` keeps them equal).

**Privacy and legal:**
- `public/privacy.html` (vi and en) names Runcrate and CoArena (when one of their models is picked); guests, and what is kept for 7 days; and Cloudflare Turnstile (a guest's IP address and browser signals).
- `public/terms.html` says the terms apply to guests.
- **One** notice bump for the whole release, in `server/legal.js` (`privacy-<release date>`).

**Wording:**
- Every person-visible sentence has vi and en: `server/i18n/vi.js` for the server, both locales for the browser.
- Nothing a person or a model reads names a service behind a tool (1.33.4). A provider whose model the person picked, or that they chose in Settings → Providers, may be named. `test/confidential.test.mjs` stays green.

**Repo rules:**
- Never read, edit or stage `.env` or `.env.example`. No `git stash`. Stage by explicit path.
- Never touch `.claude/`, `.vscode/` or `Exa Deep Research-3.4.1-v1/`.
- CODE-039 is at 93 doc blocks: use `//` comments.
- LF in git; this machine checks out CRLF. Check every changed file with Node.
- Lint must be clean, and typecheck within baseline (ceiling 269).
- `node_modules` is a junction to the main checkout's: **never run `npm install`**. A new dependency is added the way Task 1 of the R2 plan did it, with `--package-lock-only` on a copy and a checked tarball, and is reported.
- Never run `npm run gate`, the full `npm test`, `test/system.test.mjs` or `npm run test:ui`. A task may run a single `ui-*` file when its brief names it.
- **Prove red first,** in a scratch `git worktree` with no junction (an `--import` resolve hook pointing at `D:/AI remote/node_modules`), and remove it afterwards.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, or your own model's name.

---

### Task 1: One provider table, with OpenRouter and OrcaRouter moved into it unchanged

**Files:**
- Create: `server/providers/registry.js` and `test/provider-registry.test.mjs`, added to the `test` chain after `orcarouter`.
- Modify: every server module that names `openrouter` or `orcarouter` as a provider:
  - `server/providers/catalog.js`, `server/providers/index.js` and `server/providers/openaiCompatible.js`;
  - `server/keyIntake.js`, `server/models.js`, `server/modelRoutes.js` and `server/modelRetirement.js`;
  - `server/recommend.js`, `server/settings.js`, `server/usageReport.js` and `server/dataRoute.js`;
  - `server/store/pg.js`, where provider ids are listed;
  - `server/freeTier.js`, if it lists them;
  - the browser's provider lists: `public/js/key-shapes.js`, `public/js/onboarding-keys.js`, and the model browser.

  Find them all: run `grep -rn "orcarouter" server public/js` and inventory every hit in the report.

**Interfaces (produced):**
```js
// server/providers/registry.js
export const OPENAI_COMPATIBLE = { openrouter: {...}, orcarouter: {...} }; // Task 2 adds runcrate, coarena, kilo
// each entry:
// { id, label, baseURL, keyHint, keyShape: RegExp, console: url,
//   models: { path: '/models', needsKey: boolean },
//   isFree(model) => boolean,           // e.g. id endsWith ':free' or listed or price 0
//   limits: { kind: 'weekly'|'daily'|'perMinute'|null, resetsAt?: 'monday'|'00:00Z', perMinute?, concurrent? },
//   readsError(status, body) => null | { kind: 'spent'|'busy'|'key'|'refused', retryAfterMs? },
//   mayReceiveGoogleData: boolean, offeredInSettings: boolean,
//   guide: { clip: 'keys/<id>', steps: [...] } }
export function providerEntry(id) {}           // -> entry | null
export function openAiCompatibleIds() {}       // -> string[]
export function offeredKeyProviders() {}       // -> ['google', ...registry ids with offeredInSettings]
```

- [ ] **Step 1:** Write `test/provider-registry.test.mjs`. It fails now (the module is missing).
  - It pins OpenRouter's and OrcaRouter's fields, the **values they have today**: base URL, key hint, key shape, keys page, how free is recognised, and whether they may receive Google data. Read each from the current code; never restate them from memory.
  - It shows that `OFFERED_KEY_PROVIDERS` / `offeredKeyProviders()` still give `['google', 'openrouter', 'orcarouter']`.
- [ ] **Step 2:** Move each provider-specific branch in the listed modules into a lookup on the table, keeping behaviour identical. Where a module had `if (provider === 'orcarouter')`, it now reads a field. Delete nothing a deployment's stored data refers to.
- [ ] **Step 3:** Run the existing suites that cover providers, unchanged:
  - `orcarouter`, `fallback`, `fallback-live`, `autopick`, `key-pool`, `free-shares`, `model-surface`;
  - `http`, `agent`, `features`, `i18n`, `server-i18n` and `confidential`;
  - lint and typecheck.

  **No existing assertion may be weakened.** Where a test names a moved constant, update the import only.
- [ ] **Step 4:** Commit by path: `refactor(providers): one table for the OpenAI-compatible providers; OpenRouter and OrcaRouter unchanged`.

### Task 2: Runcrate, CoArena and Kilo, checked live

**Files:**
- Modify:
  - `server/providers/registry.js` (three entries);
  - `server/tools/plainFailure.js` (the limit shapes);
  - `server/freeTier.js` (a ceiling per provider for deployment keys);
  - `server/keyIntake.js` (their shapes);
  - `server/googleData.js`, if any list needs it: the new ones must stay out of `MAY_RECEIVE`;
  - the browser key shapes, in both locales;
  - `server/i18n/vi.js`.
- Create:
  - `test/new-providers.test.mjs`, in the chain after `provider-registry`;
  - `test/helpers/fakeOpenAI.mjs`, a stand-in OpenAI-compatible server;
  - `scripts/providers-check.mjs`.

- [ ] **Step 1: The live check first.** Write `scripts/providers-check.mjs`. It reads `RUNCRATE_API_KEY`, `COARENA_API_KEY` and `KILO_API_KEY` from the environment (run as `node --env-file="D:/AI remote/.env" scripts/providers-check.mjs`) and never prints a key. For each provider it runs, printing PASS/FAIL and what it saw:
  1. list the models and print the free ones as the provider marks them (price fields, tags, ids);
  2. one streamed answer from a free model: count the chunks, and stop at 200 tokens;
  3. one tool call with a trivial tool, to see whether it is supported;
  4. a request that is refused, such as a bad model id, to see the error body's shape;
  5. the key's shape, as length, prefix and dot count only.

  **The owner adds the three keys to `D:/AI remote/.env` and runs it.** Until then this task's live facts stay unconfirmed. Build the entries from the docs table in Global Constraints, and mark each fact `// from docs, unconfirmed` until the run confirms it, then remove the marker. Paste the script's output into the report.
- [ ] **Step 2: Tests against `fakeOpenAI.mjs`,** failing first. For each provider:
  - a streamed answer is assembled;
  - a tool call round-trips, or the provider is marked as having no tools and Ephapse doesn't offer them;
  - the model list marks free models as the entry says;
  - each limit error becomes its plain sentence (vi and en), with `retryAfterMs` where given, and never a vendor body;
  - the key shape is recognised at intake, and a key pasted in the wrong box moves to the right one;
  - a deployment key is used under its ceiling, and a person's own key is used first;
  - Google data is never sent to any of them;
  - the confidentiality scan stays green.
- [ ] **Step 3: Implement the three entries** and their errors in `plainFailure` / `modelFailure`:
  - Runcrate's `free_allowance_used` says "next Monday";
  - CoArena's daily 429 says "after 00:00 UTC", in local time where the app shows times;
  - `overloaded` says "busy, try again shortly";
  - a refused key says to check it in Settings → Providers.
  - **Settings → Providers** offers all three, with the guide step (Task 5's clip slot, shown as a poster until Task 4 records it).
  - **The model browser** lists their models, with free ones marked free.
  - **Auto** may pick their free models within the admin's suggestion rules.
- [ ] **Step 4: Run the suites:** `new-providers`, `provider-registry`, the suites from Task 1 Step 3, `confidential`, `i18n` and `server-i18n`, then lint and typecheck.
- [ ] **Step 5:** Commit by path: `feat(providers): Runcrate, CoArena and Kilo, their free models and their limits in plain words`.

### Task 2b: Every surface, every provider, with live figures (added 2026-11-23)

The owner, 2026-11-23: "đảm bảo các mục như usage, choose models,.. khác nữa đảm bảo không bỏ ots các providers mới này nhé cho đồng bộ full providers A-Z 100% perfect, accuracy, minh bạch, chính xác, thực tế, real-time". The spec's *Design, part 1b* has the details. This task starts only after Task 2's fix loop is approved; it builds on Task 2's entries and its key checks.

**Live facts (measured 2026-11-23 with the owner's keys; fixtures must copy these shapes):**
- **Runcrate** `GET https://api.runcrate.ai/v1/auth/key`
  - Right key → 200 `{ data: { label, usage, limit, limit_remaining, is_provisioning_key, is_free_tier, rate_limit: { requests, interval } }, credits: { balance, currency: 'USD' } }`.
  - Wrong key → 401 `invalid_api_key`.
  - `is_free_tier` is false even on a key that answers free models: ignore it.
  - No address reports the free allowance used.
- **CoArena** `GET https://coarena.ai/api/v1/key`
  - Right key → 200 `{ data: { label, scopes, expires_at, is_free_tier, credits, limits: { requests_per_minute_key, requests_per_minute_account, requests_per_minute_model, usd_per_day, requests_per_day, concurrency, max_output_tokens }, usage_today: { requests, input_tokens, output_tokens, cost_usd, used_usd, held_usd, resets_at, refused: { rate, concurrency, quota, shared } }, switches: { api, models_off: [ids] } } }`.
  - Wrong key → 401.
  - `GET /api/v1/limits` adds `today.left_usd`.
  - Never call `POST /api/v1/limits/requests`: it asks CoArena for higher limits.

**Files:** the surfaces below. Create `test/provider-surfaces.test.mjs`, in the chain after `new-providers`.

- [ ] **Step 1: The guard test, failing first.** For every entry in `OPENAI_COMPATIBLE` (registry) and every row in `PROVIDER_FACTS`, assert that each surface knows the provider:
  - Usage:
    - `usage-panel.js` `CONSOLE` has a link, built from `PROVIDER_FACTS[].console`, not typed by hand;
    - the server's usage report either has a live reader for it or a declared `reportsNothing`;
    - `usage-math.js` turns its live figures and counted free calls into limit rows.
  - The model browser's provider tabs (`index.html` / `models.js`).
  - `recommend.js`: the free and paid orders come from the table, not `['orcarouter','openrouter']`.
  - `vision.js`: the free vision models from every provider in the library, and pictures sent as data URLs where a row says `image_url: false`.
  - The boot warning, `server/index.js` `SHARED_KEYS`, built from the table's `envKey`s. Say it honestly for free-only deployment keys: they spend a free allowance, not money.
  - `redact.js`: every provider with a key has a shape the redaction test exercises (Task 2 fix round 1 adds `rc_live_` and `coa_`; this test keeps it true for the next provider).
  - The key guide (`onboarding-keys.js` `ORDER`) and both locales: every key named `*.<provider>` exists in vi and en.
  - `agent.js`'s "the provider's own figure where it gave one": read cost from the new providers' `usage` if they send it, otherwise count it.

  Run it red against the Task 2 head. Every miss it lists is a finding to fix in Step 2.
- [ ] **Step 2: Usage, live.**
  - `server/usageReport.js` reads a person's own Runcrate and CoArena keys live:
    - the same way as OpenRouter's: shared for a few seconds, never throws, own keys only, never the deployment's;
    - each reader is declared on the registry entry (an `account` reader beside `checkKey`), so the next provider adds one line.
  - The page shows:
    - **Runcrate:** usage and balance "as Runcrate reports it", and the free calls "as counted here", with a line saying Runcrate reports no free-allowance figure, plus its console link.
    - **CoArena:** today's spend out of `usd_per_day`, requests, the minute limit, 2 at once, the reset time in local time, models turned off, and refusals by kind.
  - **Deployment keys:** the counted free calls per provider against its ceiling, labelled as counted here.
  - **Admin only:** the provider's live figures for the deployment key, never the key itself.
  - The page's 60 s refresh covers it. Tests use a stubbed fetch with the shapes above, never the network.
- [ ] **Step 3: Choosing a model.**
  - CoArena's `switches.models_off` hides those models when a CoArena key's `/key` answer is at hand (person's own or deployment), cached with the catalogue. A `model_off` refusal hides the model until the next catalogue refresh.
  - Effort levels per model from CoArena's `capabilities.efforts`, and Runcrate's equivalent if its rows have one, into the per-model effort facts (schema 48).
  - Context and prices from the rows, with `pricing.overrides` above `min_prompt_tokens` shown as the higher price.
  - Tools and pictures from `capabilities`.
- [ ] **Step 4: Admin suggestions, Auto, pictures, the boot warning.** Fix every miss from Step 1, so that the table drives it.
  - **The CoArena rule (owner, 2026-11-23).** Auto, admin-suggested defaults, fallbacks and guests never route to CoArena. Only a person's own pick sends a turn there.
  - **How it is built.** Put a field on the registry entry (for example `onlyWhenPicked: true`, with a comment quoting the owner). Have every chooser read it.
  - **Tests.** One test per chooser shows that CoArena is never chosen on anyone's behalf.
  - **The picker.** It shows a one-line note on a CoArena model, in vi and en: CoArena keeps what it is sent and may include it in datasets it licenses, and nothing sent can be withdrawn.
- [ ] **Step 5: Run the suites:** `provider-surfaces`, `new-providers`, `provider-registry`, `usage*`, `model-surface`, `autopick`, `free-shares`, `key-pool`, `confidential`, `i18n`, `server-i18n`, `features`. Then run lint and typecheck.
- [ ] **Step 6:** Commit by path, as small commits, for example `feat(usage): Runcrate and CoArena figures live, each saying whose it is`.

### Task 2c: The three existing providers, to their docs (added 2026-11-23)

**The owner, 2026-11-23:**
- "thêm cả 3 providers cũ luôn nhé" (add the three existing providers too).
- Chose "Small ones now": the small, high-value items go into 1.36.0, the bigger ones into 1.37.0.

**Where to look:**
- The spec's *Design, part 1c* has the items.
- The findings are in `.superpowers/sdd/2026-11-23-providers-clips-docs-guests/provider-docs-2026-11-23.md`: what was checked live, what came from the docs, and file:line pointers.

**When it starts:** after Task 2b is approved.

**The rule for each item:**
1. Confirm the fact before building on it. Use a fixture copied from a live answer the controller supplies, or from the docs page quoted with its URL.
2. Prove red first.
3. Make one small commit.

The controller runs any live call; a test never makes one. Where confirming an item would need a paid call, the wire test proves the request, and the item is marked as unverified live.

- [ ] **Step 1: Who answered, for all five providers.**
  - **One field, for every adapter:** an `answeredBy: { model, host? }` from each adapter. It is stored with the turn's usage and shown on the turn's model line.
  - **Where each adapter reads it:**
    - OpenRouter: the body's `model` plus its top-level `provider`. The request also sends `X-OpenRouter-Metadata: enabled`, and the adapter reads `openrouter_metadata.attempt`.
    - OrcaRouter: `X-Orca-Resolved-Model` / `X-Orca-Router`. The controller confirms these live first.
    - CoArena: `x-coarena-model` and `x-coarena-substituted-*`.
    - Runcrate: the body's `model`.
    - Google: `modelVersion`.
  - **Display rule:** when the answering model differs from the one asked, the line says so plainly. Confidentiality (1.33.4) is unaffected: these are model and host names the person chose, not tools.
- [ ] **Step 2: A cut-off answer is not stored as finished.**
  - OpenAI-compatible streams: a chunk with `error`, or with `finish_reason: "error"`, ends the turn as failed with a plain sentence. Today `openaiCompatible.js:520-526` ignores it.
  - Gemini: stop reasons other than a normal end (`SAFETY`, `RECITATION`, `MALFORMED_FUNCTION_CALL`, `OTHER` …) are read the same way.
  - Tests use a fake stream for each provider.
- [ ] **Step 3: $0 is free, not unknown.** A provider-stated `cost: 0` (`openaiCompatible.js:46`) is kept and shown as free.
- [ ] **Step 4: Plain sentences, in vi and en.**
  - **OpenRouter's 402**, split by `error.metadata.limit_source`:
    - `openrouter_key_limit`
    - `openrouter_credits`
    - `openrouter_in_flight_budget`

    A `reason: weight_exceeds_budget` gets no retry.
  - **OrcaRouter's remaining errors:**
    - key quota
    - `access_denied` cycle limit
    - `budget_exceeded`
    - `pre_consume_token_quota_failed`
    - 425 `model_not_yet_available`
    - a key whose allowed models lack `orcarouter/free`
  - **Gemini's 429:** the wait comes from `RetryInfo.retryDelay`.
  - **Every 429:** `Retry-After` / `X-RateLimit-Reset` are honoured.
  - Each one goes through `plainFailure` / `modelFailure`, with no vendor body.
- [ ] **Step 5: Cheaper paid turns.**
  - **Through OrcaRouter:** `cache_control` on Claude models and `prompt_cache_key` on OpenAI models. The docs say both are forwarded unchanged. Today `markCache: false` is set at `registry.js:302`.
  - **On OpenRouter:** `session_id` = the chat id.
  - **Tests:** wire tests (the `sentTo()` pattern) show what is sent, and that the stored history is unchanged. Live caching is unverified, because it needs a paid model.
- [ ] **Step 6: Gemini.**
  - **Effort:** `xhigh` is sent where the model takes it. `google.js:24-25` today sends HIGH for both xhigh and max.
  - **Thinking form:** each model's accepted form (level, budget or none) is remembered per process, instead of up to 4 retries.
  - **Copy, in vi and en:** `en.js:2142` "every key has Google's free tier", and its vi twin, say what a free key lacks (Pro models, image generation, grounding).
  - **Image generation on a free key:** a plain sentence.
  - **Grounding:** a line for a person whose own key has billing — grounding past Google's monthly allowance is billed.
  - **Usage page:** the free-tier figures (`usage-detail.js:26-31`) carry the date they were read.
- [ ] **Step 7: OrcaRouter.**
  - **Free ladders:** `readFreePackage` is tested against a fixture copied from the live `/api/free-package/public`, which the controller supplies. Per-model ladders, such as hy4-preview's, are read.
  - **Data note:** it says what the docs state, and that the free tier's terms are not stated.
  - **Pictures to Claude and Grok:** they are sent in a form those models accept (an https URL, not base64). Fix it if not.
- [ ] **Step 8: OpenRouter credits for the admin.** The admin sees the deployment key's `/credits` (`total_credits`, `total_usage`), with a warning before the balance goes negative. The docs say a negative balance makes even free models fail.
- [ ] **Step 9: Run the suites.** Run every suite named in Tasks 1–2b, plus `orcarouter`, `fallback`, `fallback-live`, `usage*` and `confidential`, then lint and typecheck. Commit by path.

### Task 3: Sharp, paced clips from the app (the recorder, the player)

**Files:**
- Modify:
  - `scripts/record-onboarding.mjs` (2×, MP4, zoom, pacing, the 4× mark);
  - the guide's and the key step's `<video>` (`public/js/onboarding.js`, `public/js/onboarding-keys.js`), and `public/css/app.css`;
  - `test/features.test.mjs`.
- Create: `scripts/clip-pacing.mjs`, the shared pacing and encoding helpers used by Tasks 3 and 4.

**Interfaces (produced):**
```js
// scripts/clip-pacing.mjs
export function pacedSegments(events, { keyHoldMs = 600, fast = 4, maxPauseMs = 1500, cutPauseToMs = 300 })
// events: [{ t: ms, kind: 'key'|'idle'|'move'|'type'|'load' }] -> [{ from, to, speed }]
export async function encodePaced(rawPath, segments, outMp4, { crf = 20, badge = true, crop = null })
// ffmpeg: setpts per segment, smooth ramp, "4×" badge drawn only on fast segments, libx264 yuv420p +faststart
export function findFfmpeg() // Playwright's ffmpeg, or FFMPEG
```

- [ ] **Step 1: Tests first**, in `test/clip-pacing.test.mjs` (new, in the chain), failing:
  - `pacedSegments` keeps key moments at 1×, padded by 600 ms, plays everything between at 4×, cuts a 2 s pause to 300 ms, and ramps the joins;
  - an encoded sample (a generated test video) comes out as H.264, yuv420p and `+faststart`, at the expected duration.
- [ ] **Step 2: Record at 2×.**
  - Find which of Playwright `recordVideo` (`size` twice the viewport, `deviceScaleFactor: 2`) or a CDP `Page.startScreencast` keeps the 2× pixels. Measure it with a frame grab, and report the result.
  - Each scene names its key moments (the recorder logs `{ t, kind }`) and a **zoom box**, the element it is about. The encoder crops to it, or eases toward it, so text renders at least about 14 px tall in the guide's frame.
- [ ] **Step 3: The player.**
  - `<video>` lists `.mp4` first, muted, looping and inline, with the poster first. It is bigger in the guide, but on a short laptop screen the step's words must stay visible.
  - A click or tap opens the clip in the existing zoom lightbox, at full size with controls.
  - `prefers-reduced-motion` keeps poster-and-play.
  - **No caption.**
- [ ] **Step 4: Re-record the step clips** (vi and en) with `npm run onboarding:record`.
  - The quick start in Task 5 changes which scenes exist, so record the scenes that Task 5 and Task 6 use. Coordinate through the scene list in this script, and leave a list in the report for Task 5.
  - Delete the old `.webm` files that no page uses any more.
- [ ] **Step 5: Pins in `features`:**
  - every clip under `public/onboarding/` is MP4, at least 2× its display width in pixels, and above a minimum bitrate (read with ffprobe; skip with a reason if ffprobe is missing);
  - the `<video>` lists MP4;
  - the lightbox opens.

  Run `node test/ui-files.test.mjs` only if the lightbox lives in a scene it covers; otherwise run the `ui-*` file the brief names.
- [ ] **Step 6:** Commit: `feat(clips): the guide's clips are recorded at 2×, paced, as MP4, and open full size`.

### Task 4: The provider key clips (a recorder with one sign-in)

**Files:**
- Create:
  - `scripts/record-keys.mjs`;
  - `public/onboarding/keys/clips.json`;
  - `test/record-keys.test.mjs` (a dry run against a local page), in the chain.
- Modify:
  - `package.json` (`"keys:record": "node scripts/record-keys.mjs"`);
  - `.gitignore` (`.recordings/`).

- [ ] **Step 1: Tests first,** against a local fixture page with a fake email, name, avatar and key on it:
  - the blur boxes cover every element named in that provider's selector list;
  - **no unblurred frame is written to disk:** the raw capture stays in memory or in a temp folder that is deleted, and only the encoded, blurred output is kept;
  - the output is paced MP4, using Task 3's helpers.
- [ ] **Step 2: The recorder.**
  - **The window.** It opens **headed** Chrome with a persistent profile at `.recordings/chrome-profile/`, at `deviceScaleFactor: 2`.
  - **Sign-in.** If a provider isn't signed in, it opens that provider's sign-in page and **waits** ("Sign in to <provider> in this window, then press Enter here"). It never types a password, never reads cookies or storage itself, and never sends the profile anywhere.
  - **Recording.** For each provider in the run (`--provider=<id>`, or all six), it walks the key steps, recording key moments and zoom boxes, and blurs before encoding by selector. Each provider carries a `blur` list of selectors and fixed rectangles.
  - **The key.** A key it creates is **deleted at the end of the run**, where the site allows it. Otherwise it prints "Delete the key named ephapse-guide-<date> on <provider> by hand".
  - **Output:** `public/onboarding/keys/<id>.mp4` and `.jpg`, and it updates `clips.json` with `{ id, recordedAt, seconds, width, height }`.
- [ ] **Step 3: The six providers:** openrouter, orcarouter, google, runcrate, coarena, kilo, with their steps from each keys page. The OpenRouter, OrcaRouter and Google steps follow `onboarding-keys.js`'s existing `GUIDES`; the new ones follow the Global Constraints keys pages.
- [ ] **Step 4: The run.** **The owner runs the recording, signing in by hand.** The implementer builds and tests it with the fixture, and writes in the report the exact command and what the owner will be asked. When the owner has run it, the controller commits the clips in a follow-up step.
- [ ] **Step 5:** Commit the recorder: `feat(clips): a recorder for the key guides, one sign-in by hand, everything personal blurred`.

### Task 5: The quick start (3 cards)

**Files:**
- Modify:
  - `public/js/onboarding.js` (the 7 steps become 3 cards);
  - `public/js/onboarding-keys.js` (card 2: one provider, the suggested one, and "Other providers →" to `/docs/keys/`);
  - the account menu ("Quick start" reopens it);
  - `public/css/app.css`;
  - both locales (`onb.*`);
  - `test/features.test.mjs` (pins).
- [ ] **Step 1: Pins first** (red):
  - the quick start has exactly 3 cards with the spec's titles, in vi and en;
  - card 2 shows the provider `recommend.js` suggests and links `/docs/keys/`;
  - card 3's lines each link an existing `/docs/` page;
  - every sentence is true against the code, in the style of the old guide's pins: rewrite them, don't delete them silently.
- [ ] **Step 2: Implement.**
  - Dismissible, and reopened from the account menu.
  - For a guest (Task 7), card 1 says no account is needed, and cards 2–3 say "Sign up free" where a key or a feature needs it.
  - Use the clips Task 3 recorded.
- [ ] **Step 3: Run:** `features`, `i18n`, lint, and the `ui-*` file that covers the guide (find it; `ui-usage-guide` likely). Commit: `feat(guide): a three-card quick start, the detail in the docs`.

### Task 6: User docs at /docs/

**Files:**
- Create: `public/docs/` with an index plus pages, in vi and en, in the style of `public/about.html`, with no framework:
  - **Quick start:** `index.html`.
  - **Getting free keys:** `keys/index.html`, plus `keys/openrouter.html`, `keys/orcarouter.html`, `keys/google.html`, `keys/runcrate.html`, `keys/coarena.html` and `keys/kilo.html`, each with its clip (`/onboarding/keys/<id>.mp4`) and its steps in words.
  - **Features:** `features/chat.html`, `features/files.html`, `features/search.html`, `features/computer.html`, `features/documents.html`, `features/diagrams.html`, `features/projects.html` and `features/bots.html`.
  - **The rest:** `plans.html`, `privacy.html` (pointing to `/privacy.html` for the binding text) and `faq.html`.
  - **Assets:** a shared stylesheet, `public/docs/docs.css`.
- Modify:
  - `vercel.json`, if a rewrite is needed for `/docs/`;
  - `public/about.html` (a link);
  - Settings → Providers ("How?" → `/docs/keys/<id>.html`);
  - `test/features.test.mjs`;
  - `test/deploy.test.mjs`, if static routes are pinned.
- [ ] **Step 1: Pins first:**
  - every page exists in both languages;
  - every internal link resolves to a file;
  - every claim about a limit or a feature reads from the code (limits from `freeTier.js` and `plans.js`, the guest limits from Task 7's constants, the providers from the registry);
  - titles, a description, one `h1`, alt text, and the language switch.
- [ ] **Step 2: Write the pages** for people, in plain words, as `about.html` does. **No vendor names** behind tools (1.33.4). Providers the person chooses are named, since that is the point of the key pages.
- [ ] **Step 3: Run:** `features`, `deploy`, `confidential`, `i18n` and lint. Commit: `feat(docs): user docs at /docs, a page per provider and per feature`.

### Task 7: Guests on the server

**Files:**
- Modify:
  - `server/auth.js` (role `guest`; guests never take admin or billing paths);
  - `server/app.js` (`POST /api/guest`; guest-aware `requireAuth`);
  - `server/tools/definitions.js` (the withheld names for guests, through `availableTools`'s withheld parameter);
  - `server/agent.js` (free models only for guests; never a CoArena model, by asking `mayBeChosenFor` in `server/providers/registry.js` (Task 2b) — the owner's rule, 2026-11-23, because CoArena keeps and may license what it is sent);
  - `server/freeTier.js` (guest caps);
  - `server/scheduler.js` (the 7-day sweep);
  - `server/store/pg.js` (guest rows, carry-over, sweep, caps);
  - `server/store/schema.sql` (**schema 56**, since Task 2b took 55: any columns or indexes the guest needs, such as `users.last_seen_at` if missing, and an index on role);
  - every route that must refuse a guest.
- Create:
  - `server/turnstile.js`, which verifies a token with `https://challenges.cloudflare.com/turnstile/v0/siteverify` (POST `secret`, `response`, `remoteip`), with a 5 s timeout and a test seam;
  - `test/guests.test.mjs`, in the chain.

**Interfaces (produced, for Task 8):**
- `POST /api/guest` with `{ token }` → `201 { user: { id, role: 'guest' } }`, setting the session cookie. Its refusals:
  - 403 `guest_off` when guest mode is off;
  - 400 `turnstile_failed`;
  - 429 `guest_ip_cap`.
- Guest caps: `GUEST_LIMITS = { perGuestDay: 20, perIpDay: 40, allGuestsShare: 0.2 }`, exported from `server/freeTier.js`. At a cap, the chat answer is 429 `guest_cap` with a plain sentence.
- `boot` carries `guest: { on: boolean, siteKey, limits }` for the page.

- [ ] **Step 1: Tests first** (red), with Turnstile stubbed:
  - **Getting in.** With guest mode off, the result is 403. A bad token gives 400, and nothing is created. A good token gives 201, a `guest` row and a cookie.
  - **Chat.** A guest chats with a free model; a paid model is refused, with a sentence.
  - **Blocked tools.** Every tool named in Global Constraints is absent from a guest's tool catalogue **and** refused by the server when called directly. Write one test per tool family.
  - **Blocked routes.** Settings, keys, files, uploads, connectors, MCP, bots, automations, projects and sharing each refuse a guest with 403 and a sentence.
  - **Limits.** The 21st message of the day gives 429 `guest_cap`. A 41st on one IP is refused. The all-guests share holds, and signed-up users are unaffected.
  - **Carry-over.** On `register` or `login` from a guest session, the guest's chats move to the account and the guest row is deleted. Another account never sees them (an isolation test).
  - **The sweep.** A guest idle for 7 days is deleted, with its chats. One active within 7 days is kept.
  - **Exclusions.** Guests don't appear in admin user lists, usage reports, billing or event mail.
  - **The admin toggle** turns guests off at once.
  - **Confidentiality:** a guest's prompts follow the 1.33.4 rules.
- [ ] **Step 2: Implement.** A guest is an ordinary row, so every existing per-account rule applies. Withhold by name through `availableTools`. Free models only, through the same check `freeTier.js` uses for the deployment key.
- [ ] **Step 3: Run:** `guests`, `http`, `isolation`, `agent`, `billing-*`, `event-mail`, `free-shares`, `chat-limit`, `data-rights`, `confidential`, `i18n` and `server-i18n`, then lint and typecheck. Commit: `feat(guests): try Ephapse without an account, free models only, within limits`.

### Task 8: Guests in the browser

**Files:**
- Modify:
  - `public/js/app.js` (no sign-in wall when guest mode is on: open the chat; create the guest on the first send);
  - a new `public/js/guest.js` (the bar, the consent line, the Turnstile widget, "Sign up free" on blocked features, the cap message, the carry-over after sign-up);
  - `public/index.html`, if the Turnstile script is loaded only when needed;
  - `public/css/app.css`;
  - both locales;
  - `server/securityHeaders.js` and `vercel.json` (CSP: `https://challenges.cloudflare.com` in `script-src` and `frame-src`);
  - `test/deploy.test.mjs`, `test/launcher.test.mjs` and `test/http.test.mjs` (the policy pins).
- Create: `test/ui-guest.test.mjs` (new; a Turnstile stand-in served locally, with its site and secret keys set to Cloudflare's documented always-pass test keys, or a local stub). Add it to `test:ui`.
- [ ] **Step 1: The UI test first** (red):
  - a visitor sees the chat, the guest bar and the consent line;
  - the first send passes Turnstile, creates the guest, and the answer streams (a stubbed model);
  - a blocked feature shows "Sign up free";
  - at the cap, the cap sentence shows with Sign up;
  - signing up keeps the conversation;
  - with guest mode off, the sign-in page shows as today.
- [ ] **Step 2: Implement.**
  - Load the Turnstile script only for a visitor without a session, at the first send.
  - Keep the CSP change to Turnstile's origin only.
  - Run `node test/ui-guest.test.mjs` on its own.
- [ ] **Step 3: Run:** `deploy`, `launcher`, `http`, `features`, `i18n`, lint, and `node test/ui-guest.test.mjs`. Commit: `feat(guests): a visitor lands in the chat, agrees, and types; Sign up free where a feature needs it`.

### Task 9: Privacy, terms, the owner's steps, release 1.36.0

**Files:**
- Modify:
  - `public/privacy.html` and `public/terms.html` (vi and en);
  - `server/legal.js` (one notice bump);
  - `CHANGELOG.md`, `public/changelog.json` and `package.json` / `package-lock.json` (1.36.0);
  - `README.md` (settings rows: the three provider keys, `TURNSTILE_*`, `GUEST_MODE`);
  - `test/features.test.mjs` (release pins).
- Create: `docs/guests.md`, the owner's steps:
  - create a Turnstile widget (free) for `www.ephapse.net` and `ephapse.net`;
  - set the two keys on Vercel, Production;
  - the admin toggle;
  - what to watch in admin.

  Also extend `docs/r2.md`'s style for the provider keys: where the owner adds the three deployment keys.
- [ ] **Step 1: Pins first:**
  - the privacy page names Runcrate and CoArena (for CoArena: what it keeps, and that a pick covers background work that follows the default model), guests and 7 days, and Cloudflare Turnstile with what it receives, in both languages;
  - the terms cover guests;
  - the notice is newer than `privacy-2026-11-22`;
  - 1.36.0 comes first in both changelogs, with vi and en of the same length;
  - the README rows;
  - `docs/guests.md`'s steps.
- [ ] **Step 2: The notes for people** (plain, no vendor names behind tools):
  - try Ephapse without an account;
  - three more providers with free models;
  - sharper guide videos that can be enlarged;
  - a quick start;
  - help pages at /docs.

  **The CHANGELOG owner section** lists what is unverified live:
  - the provider facts until `providers-check` runs;
  - Turnstile until the keys are set;
  - the clip recordings until the owner runs `keys:record`.
- [ ] **Step 3: Run:** `features`, `confidential`, `memory` (consent), `deploy`, `i18n`, `server-i18n` and lint. Commit: `release: 1.36.0 — try it without an account, three more free providers, a quick start and help pages`.

---

## Self-review notes (writer)

- **Spec coverage:**
  - the provider table: Task 1;
  - the three providers and the live check: Task 2;
  - 2×, MP4, zoom, pacing, the player and the lightbox: Task 3;
  - the key-clip recorder with one sign-in, blur, deletion and six providers: Task 4;
  - the quick start: Task 5;
  - the docs: Task 6;
  - guests on the server (Turnstile, caps, tools withheld, carry-over, sweep, the switch, exclusions): Task 7;
  - guests in the browser and CSP: Task 8;
  - privacy, terms, the release and the owner's steps: Task 9.
- **Owner steps that gate verification, not merging:**
  - the three provider keys in `.env` (Task 2's live check);
  - signing in once in the recorder's window (Task 4);
  - the Turnstile keys on Vercel (guest mode stays off without them).
- **Names used across tasks:**
  - `providerEntry`, `openAiCompatibleIds`, `offeredKeyProviders`;
  - `pacedSegments`, `encodePaced`, `findFfmpeg`;
  - `GUEST_LIMITS`, `POST /api/guest`, `guest_cap`, `guest_off`, `turnstile_failed`, `guest_ip_cap`;
  - `boot.guest`.

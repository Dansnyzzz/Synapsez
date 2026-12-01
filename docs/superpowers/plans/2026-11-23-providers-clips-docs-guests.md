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
  - **One message per guest, in total**, then sign up to continue. The owner ruled this on 2026-12-01 ("tôi muốn mỗi khách chỉ có 1 lượt gửi chat cố định thôi và nếu tiếp tục thì bắt họ phải đăng kí để tiếp tục"; "1 lần gửi request (1 chat trong conversation)"). It supersedes "20 messages a day per guest".
  - **Only newcomers** may try as a guest. A browser that has signed in before is sent to sign in instead (owner, 2026-12-01: "nếu khách cũ đã từng sign in thì cho sign in và chỉ có newbie mới vào phần khách thôi để được test trải nghiệm gửi 1 request 1 lần").
  - A **cap per IP** of 40 a day.
  - A **daily cap for all guests together**: no more than **20 %** of the deployment's free capacity. By default this follows the shared OpenRouter key's status: 50 requests a day gives 10, and 1,000 a day gives 200. `FREE_MODEL_DAILY` overrides it. The owner chose this on 2026-12-01.
  - For Google, "free" means **not a Pro model**, the same rule the suggestion uses (owner, 2026-12-01). Administrators and paid plans are unchanged.
  - **no** web search, page reading, files or uploads, cloud computer, pictures, connectors, MCP, bots, automations, projects, sharing, settings or keys;
  - **Cloudflare Turnstile** plus the limits;
  - conversations are **kept 7 days from the last message and carried over on sign-up or sign-in**, then deleted.
    - Carry-over moves **only what fits** under the account's conversation cap. A sign-in never deletes an account's own conversations (owner, 2026-12-01).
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

*Rebuilt on 2026-11-30 as the key-first step guide with per-provider admin picks (owner rulings in the spec's decisions). Done in 7b8a87d..6e89bb4.*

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

### Task 5c: A model that can't run gives way to the administrators' suggestion, and the chat offers the key it needs (added 2026-11-30)

Release 1.36.0, branch `providers-and-clips`, worktree `D:/tmp/eph-prov`. This comes after Task 5, which added the per-provider admin picks (`recommended_models.byProvider`, `suggestionFor`) and the key-first guide (`public/js/onboarding.js`, `public/js/onboarding-keys.js`). Task 5b comes right after this one: it stops ordinary signed-in accounts from using the deployment's shared **model** keys. So everything here must ask "which keys may this account use" through the existing `providerStatus` / `getApiKeys`, never by assuming the shared key is there.

#### What the owner asked (2026-11-30, verbatim intent)
> "tôi muốn không nhắc tới anthropic ở mục chọn sai model của provider chưa gắn key hoặc là key free không nạp tiền vì điều đó gây hoang mang (tôi cần thông báo flexible adaptive) và tôi muốn khi 1 model của provider 1 hết thì hệ thống fallback theo gợi ý của admin (nếu users chưa gắn key thì đề xuất và có nút điều hướng tới lấy api key provider 2 rồi họ copy paste luôn cho tiện mà đỡ phải mò), users tôi thích tiện lợi, dễ dùng, dễ hiểu"

The owner approved this design (option "Tự đổi sang gợi ý"):
- The turn does **not** stop. It answers with the administrators' suggestion that the account can run.
- **Free only**, so the system never starts billing on its own. **CoArena never.**
- One line, adapted to the reason, says why. It **never names the failed model or its provider**.
- The chosen model stays. A button switches for good.
- If nothing can run, a card in the chat offers provider 2's key, with a button to its key page **and a paste box in the card**, then Continue.

Today's screenshot shows "Stopped partway (No API key for Anthropic. Add one in Settings → Providers.)". This comes from `DEFAULT_PREFS.defaultModel = 'anthropic/claude-opus-5'` (`server/settings.js:21`): `usableDefaultModel` keeps it when nothing is runnable, and `providers/index.js:770` then throws.

#### Requirements

##### 1. Know why a model can't run, by code, not by English text
Give each failure that reaches the turn a code. Classify from what `server/providers/index.js` and `registry.js` already know (`kind`, `why`, `UNPAID`, `upstream`, `rate_limited`, held or cap errors); never parse the English message. The reasons are:
- **`no_key`**: no key this account may use for the model's provider (`providers/index.js:770`).
- **`no_credit`**: a paid model refused for credit (a 402 with no cause, `refused` with `why: 'credits'`, `UNPAID`).
- **`out`**: rate limited, every key resting, the free allowance spent or held, or a cap or budget reached.
- **`down`**: the provider failed on every key before a word of the reply (`upstream`).

##### 2. One function chooses the fallback
Replace `freeFallbackFor` with **one** function in `server/recommend.js` (for example `fallbackFor(status, { failed, reason })`), used by the agent loop and nothing else re-deriving it. Its order:
1. Per-provider **free** picks (`byProvider.<id>.free`), for the providers this account can reach, own keys first, in route order. Leave out the failed model. Leave out the failed provider for `no_key`, `out` and `down`. For `no_credit`, the same provider's free pick is allowed.
2. Then the deployment's free choices (`free`, `freeSecond`), routed as `pickRoute` does today.
3. Then Auto, when the account can run it.

Each candidate must pass all of these:
- `freeness` says free;
- `mayBeChosenFor` is true (so never CoArena);
- runnable on the keys this account may use.

##### 3. The agent loop (`server/agent.js` ~2995–3045)
- Fall back for all four reasons, **from a free or a paid model** (the owner approved it; the rule "never to a model that is not free" stays). Only before a word of the reply (`!assistant.text`). At most two moves a turn, as today.
- The model that answers passes **every check a chosen model passes**: the shared-key quota (`checkQuota`, `usesSharedKey`), the Google-data rule (`googleData.js`: Google data only to non-training providers), the trifecta gate, the effort mapping and `isLibraryModel`. If one of these refuses the candidate, try the next.
- **Incognito chats** (PRV-022) don't fall back automatically. They end with the adaptive line and, when a key would help, the key card (§5).
- **For this turn only:** the stored `defaultModel` is never written by the fallback.
- Today's `emit('status', { message: \`${from} is not answering…\` })` names the failed model. Replace it with a **structured** event that carries `{ reason, to: { id, label } }`. The client draws it in the person's language with the button (§4). Keep a plain-text form wherever a status must be text (logs, server i18n), and that form must not name the failed model or its provider either.
- **Nothing to fall back to:** end the turn with a structured `need_key` event `{ reason, provider }` and a stop reason of its own. Don't use the "Stopped partway (…)" card (`public/js/app.js:4832`, `stop.interrupted`) with an English reason. `provider` is the provider to suggest:
  - the first in the guide's order (`onboarding-keys.js` `providerOrder(recommended)`) whose key the account doesn't hold;
  - not the failed one;
  - never CoArena;
  - only providers that have a key guide (`GUIDES`).
- An account that never chose a model and can run nothing must reach this card too, never an error about a built-in default it never picked.

##### 4. The notice (both locales, exact text)
The notice is one line above the reply. It names the model that answers by its label.

| reason | vi | en |
|---|---|---|
| no_key | Model bạn chọn chưa có key để chạy, nên câu này dùng {model} (gợi ý). Model của bạn vẫn giữ nguyên. | The model you chose has no key to run on yet, so this reply uses {model} (suggested). Your model stays as it is. |
| no_credit | Model bạn chọn cần key đã nạp tiền, nên câu này dùng {model} (miễn phí, gợi ý). Model của bạn vẫn giữ nguyên. | The model you chose needs a key with credit, so this reply uses {model} (free, suggested). Your model stays as it is. |
| out | Model bạn chọn đang hết lượt, nên câu này dùng {model} (gợi ý). Model của bạn vẫn giữ nguyên. | The model you chose is out of requests for now, so this reply uses {model} (suggested). Your model stays as it is. |
| down | Model bạn chọn đang không trả lời, nên câu này dùng {model} (gợi ý). Model của bạn vẫn giữ nguyên. | The model you chose is not answering right now, so this reply uses {model} (suggested). Your model stays as it is. |

The button reads "Dùng {model} từ giờ" / "Use {model} from now on". It stores that model through the existing prefs route, as an explicit choice, then says so the way a model switch says it today.

A reloaded chat shows the same line. Store it with the turn, the way other turn notices are stored.

##### 5. The key card (nothing can run)
- **The first line is the reason**, as a title:

  | reason | vi | en |
  |---|---|---|
  | no_key | Model bạn chọn chưa có key để chạy. | The model you chose has no key to run on yet. |
  | no_credit | Model bạn chọn cần key đã nạp tiền. | The model you chose needs a key with credit. |
  | out | Model bạn chọn đang hết lượt. | The model you chose is out of requests for now. |
  | down | Model bạn chọn đang không trả lời. | The model you chose is not answering right now. |

  None of these names the failed provider.
- **Then:** "Để trả lời tiếp, thêm key {provider} (miễn phí, khoảng 1 phút)." / "To carry on, add a {provider} key (free, about a minute)." Leave out "(miễn phí…)" / "(free…)" when that provider's facts (`public/js/provider-facts.js`) don't say its key gives free models.
- **The controls:**
  - "Lấy key {provider} ↗" / "Get a {provider} key ↗" opens `GUIDES[id].url` in a new tab with `rel="noopener"`.
  - "Xem từng bước" / "Step by step" opens `/docs/keys/<id>.html`.
  - A paste box, "Dán key vào đây" / "Paste the key here". **Reuse the guide's key intake** (`createKeyGuide` / `addKey`: the shape check, the server check, keys moved out of the wrong box), not a second copy.
  - "Tiếp tục" / "Continue".
- **After a key checks out,** Continue becomes the highlighted button. Don't run on your own. Continue re-runs the turn the way today's Continue does. The new key's provider is followed (`suggestionFor(…, { follow })` from Task 5), so the pick for it answers.
- **Accessibility:**
  - the card is a labelled group, and it is announced politely when it appears;
  - focus isn't moved while anything streams;
  - everything works by keyboard;
  - at 390 px wide nothing overflows.
- **Unattended runs** (automations, the Bot page, scheduled runs, anything that mails or notifies) can't show a paste box. Their failure text uses the same reason line, plus a link to `/docs/keys/<id>.html`, and never "No API key for {provider}".

##### 6. The bug class: "No API key for {provider}" never reaches a person
That covers the chat, the stop card, notices, the carry-on reason, mails and notifications, and the Bot page.
- What the **model** reads (`server/tools/plainFailure.js:106`) may stay as it is.
- Pin it with a scan test: no person-facing path renders the raw provider error. Name the paths the scan covers.

##### 7. Docs
The FAQ, or the docs page that says what happens when a model can't run, and the README section on fallback (search for `freeFallbackFor` / "not answering"):
- say the new rule truly: free only, never CoArena, never in incognito, the model kept, the key card;
- pin each sentence the way earlier docs pins do.

#### Files (likely)
- `server/recommend.js`, `server/agent.js`, `server/providers/index.js`, `server/providers/registry.js` (codes only)
- `server/i18n/vi.js`
- `public/js/app.js`, `public/js/onboarding-keys.js`, `public/js/locales/{en,vi}.js`, `public/css/app.css`
- the docs/FAQ page, `README.md`
- tests: `test/features.test.mjs`, the agent or honest-turns suites, `test/ui.test.mjs` or `test/ui-usage-guide.test.mjs`, `test/i18n.test.mjs`, `test/confidential.test.mjs`

#### Tests (red first)
**Unit, `fallbackFor`:**
- each reason, with its order;
- own keys before others;
- the failed provider left out, except a `no_credit` same-provider free pick;
- free only;
- CoArena never;
- incognito never;
- the Google-data rule respected.

**Agent, fake providers, no network:**
- each of the four reasons answers from the right model, with the right structured notice;
- the stored model is unchanged;
- nothing runnable ends in `need_key` with the right provider;
- an unchosen default with nothing runnable gives `need_key` and not an error;
- a paid model on a key without credit falls to a free one and never to a paid one.

**Scan:** "No API key for" is never shown to a person (§6).

**i18n:** every new string in both locales, and none names a provider it shouldn't.

**Browser (real Chrome, both locales):**
- the notice and "Use X from now on" store X;
- the key card:
  - its links;
  - pasting a key (use the suites' fake key checks, never a real key);
  - Continue highlighted only after the check;
  - Continue re-runs, and the reply comes from the followed pick;
  - keyboard only;
  - 390 px.

**Unattended:** an automation run's failure text.

#### House rules
- Red first; small commits, staged by path. Never stage `public/onboarding/keys/`, `.env*`, `.claude/`, `.vscode/` or `Exa…/`.
- Never read `.recordings/`. No `git stash`. Don't run the gate.
- Never call a real provider. API keys never leave the server; no script prints a key.
- Comments are `//` unless they carry types (CODE-039).
- Nothing a person or model reads names the services behind *tools* (1.33.4). Naming model providers in the key card is allowed: they are the person's own keys.
- Before you report, run:
  - `features`, `i18n`, `confidential`, `provider-registry`, `new-providers`, `provider-surfaces`, `server-i18n`;
  - `http`, `autopick`, `suggest-notice`, `honest-turns`, `agent`;
  - `ui-usage-guide`, `ui.test`;
  - lint, and typecheck (≤ 255; say so if it moves).
- Write the full report to `task-5c-report.md`. Return only status, commits, a one-line test summary and concerns.

### Task 5b: The shared model keys are for guests, administrators and paid plans, not ordinary accounts (added 2026-11-30)

This is release 1.36.0, on branch `providers-and-clips`, in the worktree `D:/tmp/eph-prov`.

It comes after:
- **Task 5:** the key-first guide, and per-provider admin picks through `suggestionFor`.
- **Task 5c:** a model that can't run falls back to the administrators' free suggestion. When nothing can run, the chat shows the key card: a `need_key` event, a get-key button, a paste box, then Continue.

Tasks 7–8 (guests, `role: 'guest'`) come after this one.

#### What the owner ruled (2026-11-30)
> "khi user có account rồi thì tôi muốn không được sử dụng key dùng chung (vì key dùng chung cho những người chưa đăng kí account trải nghiệm thôi)"

The owner then answered four questions. Each answer is binding:
1. **Scope: model keys only.**
   - These are the deployment's provider keys in `ENV_KEYS` (`server/settings.js:193`): Anthropic, OpenAI, Google and the OpenAI-compatible routers, OpenRouter among them. Also any deployment **model** key pool (`keyPool.js`) if model keys go through it.
   - **Tools stay on the system's keys:** search, page reading, Firecrawl, the cloud computer (E2B), and so on.
2. **Administrators keep the shared model keys.** That means `role === 'admin'`, owner included.
3. **Paid plans keep them,** once billing is live: an account whose plan in effect (`server/billing/meter.js` `billedPlanOf`, which respects the billing mode) is one of `PAID_PLANS`.
4. **Existing accounts lose them at once in 1.36.0.** They get the in-chat key card (Task 5c) and a one-time notice that says why.

Guests (`role === 'guest'`, created in Task 7) keep the shared model keys. That is what they are for.

#### Requirements

##### 1. One rule, in one place
Add one function that every model-key path asks, for example `maySpendSharedModelKeys(user)` in `server/settings.js` or a small module beside it. It returns true for:
- a guest;
- an admin;
- an account whose billed plan is paid.

It returns false for everyone else, and false when it can't tell (fail closed).

Give it the user, not only an id, where the caller has the user. Where a path only has `userId`:
- look the user up once per turn or request;
- cache it the way `storedKeys` is cached, with the same invalidation;
- clear the cache when an account's role changes, its plan changes, or it is converted from a guest (Task 7 converts guests in place).

##### 2. Every model-key path obeys it (fix the class, not one instance)
At least these:
- `getApiKeys`: no `{ shared: true }` entry when the rule says no.
- `getApiKey`.
- `usesSharedKey`.
- `providerStatus`: `configured`, `shared` and `spare` must be false or 0 for a provider the account can only reach through the shared key. Everything that reads it then follows. That covers `suggestionFor`, `usableDefaultModel`, `fallbackFor` (Task 5c), the boot payload, the guide's step 1 and step 2, Settings → Providers, the model picker's runnable marks and Auto.

Also cover these:
- any route that runs a model outside a chat turn: titles, summaries, memory, deidentify quality, diagrams, research, automations, the Bot page, mail drafting, image reading (`look_at`), and anything else that calls `streamChat` or a provider directly. Find them all.
- the model key pools.

**Pin the class:**
- a test that, for an ordinary account with no key of its own, asserts that no model call is made with a shared key;
- a scan that lists every caller of `getApiKeys` and `getApiKey`, and every direct read of a model `ENV_KEYS` variable.

##### 3. What an ordinary account without a key sees (quick-start voice, both locales)
- **The guide's step 1** must say truly what happens without a key: for an ordinary account, nothing can answer until a key is added.
  - The step's existing "what happens without a key" line reads the boot payload, so make the boot payload say whether *this account* may use the shared model keys, not whether the deployment has them.
  - Continue still works without a key, so nobody is trapped.
  - Step 2 then shows the "Add a key first" state from Task 5.
- **A turn** reaches Task 5c's `need_key` card with the reason `no_key`.
- **The one-time notice.** It is shown once, to an ordinary account that held no model key of its own when 1.36.0 arrived, or that signs up without one. It is dismissed for good and remembered in prefs (a key in the prefs allowlist, like `guidePassed`).
  - vi: "Từ nay, tài khoản cần key model của riêng bạn (miễn phí, khoảng 1 phút). Key dùng chung chỉ dành cho khách dùng thử."
  - en: "From now on, your account needs a model key of its own (free, about a minute). The shared key is only for guests trying Ephapse out."
  - It has one main action, "Thêm key" / "Add a key". That opens the guide at step 1, or Settings → Providers if the guide's entry can't be reached.
  - It has a close button.
  - It isn't shown to admins, paid plans, guests, or anyone holding a model key of their own.
- **Usage and free-tier displays.** The Usage page, the near-limit banner and the free-tier facts must not show an ordinary account a shared-key allowance it no longer has. Read `freeTier.js`, `freeShares.js` and `freeTierPeriod.js` and the screens built on them. Change only what has become untrue, and report what you changed.
- **Billing.** Plans 5/8/15 USD apply "every plan ≥ free share, max(S, P)". Check that the plan maths and any copy that promises free accounts a model allowance are still true. Report what you find. Don't redesign billing.

##### 4. Docs and pins
Every page that tells an account it gets free model use through the shared key must say the new rule. Pin each sentence the way earlier docs pins do. That includes:
- the FAQ, `/docs/` pages (keys index, plans, free tier), `about.html`, the README and the onboarding facts;
- any test that pins the old promise.

The privacy page and the terms are Task 9's. List what they will need in your report, so Task 9 can carry it.

#### Tests (red first)
- **The rule:** guest yes; admin yes; owner yes; paid plan yes (with billing live, and with the preview mode as `billedPlanOf` treats it); ordinary free account no; unknown user no.
- **Every path in §2:** an ordinary account with only the shared key gets no shared entry, `providerStatus` shows nothing configured, `usesSharedKey` is false, and the turn ends in `need_key`.
- **Exempt accounts:** an admin or a paid account with only the shared key still runs, and its quota (`checkQuota` with `usingSharedKey`) still applies.
- **Background model calls:** a title, a summary and an automation for an ordinary account with no key make no call with the shared key, and fail quietly or tell the person in the 5c wording.
- **The notice:**
  - shown once, dismissed for good;
  - not shown to an exempt account or to an account holding a key;
  - both locales;
  - browser-tested in real Chrome: shown, keyboard, 390 px, and "Add a key" opens step 1.
- **The guide's step 1 line** for an ordinary account and for an exempt one.
- **The cache:** a role or plan change takes effect on the next turn.
- **The scan from §2.**

#### House rules
- Red first; small commits, staged by path. Never stage `public/onboarding/keys/`, `.env*`, `.claude/`, `.vscode/` or `Exa…/`.
- Never read `.recordings/`. No `git stash`. Don't run the gate.
- Never call a real provider. Keys never leave the server, and no script prints a key.
- Comments use `//` unless they carry types (CODE-039).
- Before you report, run:
  - `features`, `i18n`, `confidential`, `provider-registry`, `new-providers`, `provider-surfaces`, `server-i18n`;
  - `http`, `autopick`, `suggest-notice`, `honest-turns`, `agent`, `data-rights`;
  - the free-tier and billing suites (find them);
  - `ui-usage-guide`, `ui-admin-users`, `ui.test`;
  - lint, and typecheck (≤ 255; say so if it moves).
- Write the full report to `task-5b-report.md`. Return only status, commits, a one-line test summary and concerns.

#### Carried from Task 5 fix round 2
- A round-1 browser check in test/ui-usage-guide.test.mjs (the review's case: a Runcrate key with credit beside the deployment's shared OpenRouter key) assumes an ordinary account reaches the shared key. Re-premise it (an admin account, or own keys) so it stays a real check.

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

### Task 7b: Auto-run is the default mode, and it keeps the three safety holds (added 2026-12-01)

Release 1.36.0, on branch `providers-and-clips` in the worktree `D:/tmp/eph-prov`. This task comes after Task 7 (guests on the server) and before Task 8 (the browser side for guests).

#### What the owner asked (2026-12-01)
> "tôi muốn là mặc định mode chat của web là tự chạy thay vì guard cho tiện"

They then answered two questions. Both answers are binding:
1. **"Auto-run, giữ 3 chốt".**
   - Under Auto-run, everything runs without asking, deletes and writes outside the workspace included.
   - Auto-run still asks in the rare, dangerous cases that today ask only under Guarded:
     - after reading outside content, a write to memory, notes, instructions or a bot (`MEMORY_WRITES`), including the group-outside case for bots;
     - after reading both private data and outside content, opening an address on a host the person did not name (`reachesUnnamed`);
     - a personal detail put into an address or about to leave the app (`personalInAddress`, `personalLeaving`).
   - Rule changes keep asking under every policy, as today.
   - People who already chose Auto-run get these holds too.
2. **"Ai chưa chọn thì đổi".** Accounts that never chose a mode move to Auto-run. Accounts that chose Guarded, Ask first, Plan or Read-only keep their choice.

#### Where things are today
- **The default.** `server/settings.js` ~41: `DEFAULT_PREFS.toolPolicy = 'guarded'`.
- **What asks.** `server/agent.js`:
  - `needsApproval` (~1151-1164): `auto` returns only `changesRule`, and the holds at ~1156-1159 apply to `guarded` alone.
  - `approvalReason` (~1182-1189) has the same split.
  - `monitorHolds` (~1170) already covers `auto`.
- **A second, hard-coded default.** `server/routes/connectors.js` ~77: `prefs.toolPolicy || 'guarded'`.
- **Readers of `prefs.toolPolicy`:** the turn (`agent.js` ~2159), `routes/chats.js` ~181, and `routes/bots.js` ~146.
- **Unattended runs** (automations, schedules) carry their own `policy` (`UNATTENDED_POLICIES`). Leave them as they are.
- **Copy.** `public/js/locales/en.js` ~593-605 and vi: `policy.*.label` and `policy.*.hint`. The Auto-run hint says "Nothing is gated, including destructive actions", which will no longer be true.

#### Requirements
1. **The default is `auto`**, from one source. `routes/connectors.js` and every other place that falls back to a literal policy read the default instead. Find every such place.
2. **Auto-run keeps the three holds** listed above, through the same checks `guarded` uses, with no second copy of the logic.
   - `approvalReason` gives the same reasons under `auto`.
   - Everything else Guarded asks about (`assessRisk` "sensitive": deletes, writes outside the workspace, system paths, closing unsaved windows) runs unasked under `auto`.
3. **Existing accounts.** First find out how prefs are stored. Do accounts keep only the keys they changed, merged over `DEFAULT_PREFS`? Or is a full copy written at sign-up, or by any save?
   - If an account's own choice can be told apart from an inherited default, change the default and leave explicit choices alone.
   - If it can't (for example, every Settings save writes `toolPolicy`), **stop and report NEEDS_CONTEXT** with what you found. Don't guess, and don't migrate anyone's stored choice.
4. **Copy, in both locales, in the quick-start voice.**
   - The Auto-run hint says truly what it does: everything runs without asking, deletes included, and it still asks in the three cases, said plainly without naming services.
   - Make sure the mode menu's order and its "default" mark, if any, show Auto-run as the default.
   - Every doc that says Guarded is the default must say Auto-run, and pin each sentence the way earlier docs pins do: the README, `/docs/`, the FAQ, the onboarding facts, `about.html`. Search for them.
5. **Guests** get the default like everyone else, and can't change it; their routes already refuse settings. Confirm this, and pin it if no pin exists.

#### Tests (red first)
- A new account's mode is `auto`.
- An account that chose `guarded`, and one that chose `ask`, keep their choice after this change.
- Under `auto`, each of the three holds asks:
  - outside content, then a memory write;
  - private data plus outside content, then an unnamed host;
  - a personal detail leaving the app.
- The group-outside bot case asks too.
- Under `auto`, a sensitive delete runs unasked, and a rule change still asks.
- `approvalReason` under `auto` gives the hold's own reason.
- The connectors route uses the default.
- The copy and doc pins pass in both locales, and `confidential` stays green.

#### House rules
- Red first; small commits, staged by explicit path. End each commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, or your own model's name.
- Never stage `public/onboarding/keys/`, `.env*`, `.claude/`, `.vscode/` or `Exa…/`.
- Never read `.env`, `.env.example` or `.recordings/`.
- No `git stash`. Don't run the gate.
- Keep line endings. Write `//` comments (CODE-039).
- Every person-facing sentence in vi and en. Nothing names a service behind a tool.

#### Before you report
- Run `agent`, `approval` (or whichever suites cover `needsApproval`, `approvalReason` and the trifecta), `honest-turns`, `bots`, `bots-core`, `http`, `features`, `i18n`, `confidential`, `server-i18n` and `eval`, plus every suite whose file you changed.
- Then run the full `npm test`, rerunning known flakes once and naming them. The known flakes are:
  - the `system` clipboard;
  - `http` compact listen(0);
  - the `bots-core` 200 ms deadline;
  - `honest-turns` Gemini effort-memory;
  - `bots` exiting 1 or crashing at setup while every check passes.
- Run `ui.test` if you change browser code. Run lint, and typecheck (≤ 255).
- Write the full report to `task-7b-report.md` beside this brief. It holds:
  - the commits;
  - the red-before output for each test;
  - how prefs are stored, and therefore who moves;
  - every place that hard-coded a policy;
  - every doc sentence changed;
  - what Task 9's release notes must say.
- Return only the status, the commits, a one-line test summary and your concerns.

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

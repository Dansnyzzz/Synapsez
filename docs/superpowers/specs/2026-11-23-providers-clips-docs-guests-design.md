# Three free-model providers, sharp guide clips, a short quick start with user docs, and trying without an account: design

**Status:** design approved in conversation on 2026-11-23. The written spec is waiting for the owner's review.
**Release:** 1.36.0.

## Why

- **More free models.** The owner wants to add providers whose free models Ephapse can use, so people get more of them.
- **The guide clips are hard to watch.** People told the owner the clips are small and blurry and can't be read. The causes are measured, not guessed:
  - **Too little data.** The provider clips (`public/onboarding/keys/*.webm`) are 1280×656 VP9 in 32–90 KB for 19–35 s. The step clips are VP8 capped at 600 KB each (`MAX_BYTES` in `scripts/record-onboarding.mjs`).
  - **1× recording.** `deviceScaleFactor: 1`, `recordVideo` at 1280×800.
  - **Shown too small.** The guide shows a step clip no wider than `42vh × 1.6`, about 600 px on a laptop, so a 1280 px wide screen shrinks to about half and its text to about 6 px.

## The owner's decisions (2026-11-23)

| Question | Decision |
|---|---|
| OpenCode | **Dropped.** Its free chat models only answer from inside OpenCode, and other clients get HTTP 403 (opencode.ai/docs/console/harnesses). |
| Whose keys | **Both, as with OpenRouter.** A person may add their own key, and the admin may add deployment keys that everyone's free models share within the provider's limits. A person's own key is used first. *Narrowed on 2026-11-30: the deployment's model keys serve guests, administrators and paid plans only (see "Shared model keys" below).* |
| How the provider clips are recorded | **A recording script plus one sign-in.** It opens its own Chrome window at 2×. The owner signs in to each provider there once, by hand; Ephapse never types a password. After that it records on its own, blurs what is personal, and writes MP4. |
| Part 1 and part 2 of the design | Approved. |
| Pacing (added 2026-11-23) | "tôi muốn clip tua nhanh (những khúc quan trọng)": speed through the dull parts, and keep the important moments at normal speed. |
| A short guide and user docs (added 2026-11-23) | Feedback the owner passed on: keep the in-app guide brief, to hook people, and put the detail in user docs, like a quick start guide; the faster the set-up, the more it draws people. |
| Try it with no account (added 2026-11-23) | The owner: drop the sign-in requirement and let anyone try without an account, within limits. |
| One release or several | **All in one release.** |
| What a guest may use | **Chat with free models only:** 20 messages a day per guest, a cap per IP, a daily cap for all guests together. No web search, files, cloud computer or pictures. |
| Telling guests from bots | **Cloudflare Turnstile plus the limits.** |
| A guest's data | **Kept 7 days from the last message, carried over on sign-up**, then deleted. |
| Parts 3 and 4 | Approved. |
| Kilo (added 2026-11-23) | **Dropped** by the owner ("bỏ kilo đi vì tôi không cần nó nữa"). The release adds **Runcrate and CoArena** only. Every mention of Kilo below is superseded: no entry, no key page, no clip. |
| Every surface, every provider (added 2026-11-23) | The owner: "đảm bảo các mục như usage, choose models,.. khác nữa đảm bảo không bỏ ots các providers mới này nhé cho đồng bộ full providers A-Z 100% perfect, accuracy, minh bạch, chính xác, thực tế, real-time". Every place that lists providers carries Runcrate and CoArena like the others: Usage, choosing a model, admin suggestions, pictures, the boot warning, log redaction and the rest. These places are built from the table. Each shows the provider's own live figures where the provider reports them, and each figure says whose it is. See *Design, part 1b*. |
| Read the providers' docs in full (added 2026-11-23) | The owner: "bạn đảm bảo đọc các docs của các providers này để đảm bảo tận dụng full 100% A-Z", then "thêm cả 3 providers cũ luôn nhé". All five providers' docs were read and checked live; the findings are kept in the plan's workspace (`provider-docs-2026-11-23.md`). |
| Who goes to CoArena (added 2026-11-23) | **Only someone who picks a CoArena model themselves**, with their own key or the shared one. CoArena's terms say it stores every prompt and reply, may include them in datasets it licenses, and that nothing sent can be withdrawn. So the model picker carries a one-line note saying what CoArena keeps. **Auto, guests and fallbacks never route anyone to CoArena.** |
| How far a CoArena pick reaches (added 2026-11-25) | **"Everything, with a notice".** A pick covers everything that follows the account's default model, background jobs included: schedules, automations, bots, summaries, research and sub-agents. The note says so plainly before the person chooses, in vi and en. Nothing that was not picked lands there. |
| The three existing providers (added 2026-11-23) | **The small, high-value improvements go in 1.36.0** (Task 2c), each checked live first. **The bigger ones go in 1.37.0**, listed under *Later*. |
| What the key clips blur (added 2026-11-27) | The owner, after the first live run: "tôi chỉ cần che api key thôi được rồi - các providers đều vậy". **Only the API key is blurred**, on all five providers: the new key wherever it is shown, and the keys list's masked hints. Their email, name and picture, the menus and the create form stay sharp. The OCR check fails a clip only for a key's start (or a word of their own in `.recordings/forbid.txt`). The key is named `ephapse-guide`, with no date, so none shows on screen. They may also record by hand (`--by-hand`): the recorder covers and records while they make the key. |
| The guide's shape (added 2026-11-30) | The owner, looking at the guide: the API key is **step 1** (a prominent "Suggested" tag beside the suggested provider, the numbered steps kept), the model is **step 2** (picked on its own, free or paid by whether that provider's own key has credit, adapted to the key attached in step 1, with the same tag), then the other introductions. **"Skip" appears only from step 3.** "Keep the quick-start feel: convenient, easy, easy to use." This replaces the three cards of part 3. Built in Task 5. |
| The suggested model, per provider (added 2026-11-30) | **"Admin chọn theo nhà cung cấp".** Administrators choose a free pick and an optional paid pick for each of OpenRouter, OrcaRouter, Google and Runcrate (never CoArena; Google has no paid pick, since its keys never report credit). One rule (`suggestionFor`) serves the guide and every account's default. It follows one provider: the key just kept, else the first own provider whose key has credit, else the first own provider; that provider's pick, else the deployment's choices. Built in Task 5. |
| A model that can't run (added 2026-11-30) | The owner: "No API key for Anthropic" alarms people. Approved: **"Tự đổi sang gợi ý"**. When the chosen model has no key, needs credit the key lacks, is out of requests or isn't answering, the turn is answered by the administrators' **free** suggestion the account can run (never CoArena, never in incognito). One line, by reason, says why without naming the failed provider. The chosen model stays, and a button switches for good. When nothing can run, a card in the chat offers a key: a "Get key ↗" button and a paste box, then Continue. Task 5c. |
| Shared model keys (added 2026-11-30) | The owner: "khi user có account rồi thì tôi muốn không được sử dụng key dùng chung (vì key dùng chung cho những người chưa đăng kí account trải nghiệm thôi)". Answers: **model keys only** (tools stay on the system's keys); **administrators keep them**; **paid plans keep them** once billing is live; **existing accounts lose them at once in 1.36.0**, with the in-chat key card and a one-time notice. Guests keep them. Task 5b. |

## The providers, as their public docs state them (read 2026-11-23)

| | Runcrate | CoArena | Kilo |
|---|---|---|---|
| OpenAI base URL | `https://api.runcrate.ai/v1` | `https://coarena.ai/api/v1` | `https://ai-gateway.kilo.ai/api/v1` |
| Chat | `POST /chat/completions` ("OpenAI-compatible") | `POST /chat/completions` (`stream: true` in its example) | `POST /chat/completions`, SSE streaming stated |
| Model list | not stated | `GET /models`, no key needed | `GET /models`, no key needed |
| Key | `Authorization: Bearer rc_live_…` | `Authorization: Bearer …` (shape not stated) | `Authorization: Bearer <JWT>` |
| Where a key is made | Dashboard → Keys → API Keys → Create API Key | coarena.ai/account/api ("Free, no card") | app.kilo.ai → Your Profile (personal account) → the key at the bottom |
| Free models | `deepseek-ai/DeepSeek-V4.1-Flash`, `zai-org/GLM-5.3-Flash`, `zai-org/GLM-5.3`, `openai/gpt-oss-120b`, `Qwen/Qwen3.8-Flash` | "free models … every day"; **which ids are free is not stated** | ids tagged `:free`, plus `kilo-auto/free` |
| Free limits | a weekly allowance per account, reset Mondays (`free_allowance_used`); busy gives `overloaded` + `Retry-After` | 30 requests/min, 2 at once, a daily limit, reset 00:00 UTC (429) | without a key, 200 requests/hour per IP; with a key, not stated |
| Card | GitHub sign-up (account ≥ 30 days): no; Google sign-up: card on file | none for the key | not stated |
| Tools | not stated | not stated | "function/tool calling with automatic repair" |
| Data | free requests go to third-party providers under their terms; Runcrate keeps no prompts | not stated | NVIDIA free endpoints and Auto Free may log prompts and use them |

**What the build must confirm live, with a real key from each,** before any of it is relied on:
- streaming;
- tool calls;
- the model list and how free models show in it (CoArena's free set especially);
- the error bodies for limits;
- the key shapes.

The owner adds one key per provider to the main checkout's `.env`, as for R2, and a check script reads them through `--env-file`.

## Design, part 1: one provider table

Adding OrcaRouter touched about 12 server modules (`catalog.js`, `index.js`, `openaiCompatible.js`, `keyIntake.js`, `models.js`, `modelRoutes.js`, `modelRetirement.js`, `recommend.js`, `settings.js`, `usageReport.js`, `dataRoute.js`, `store/pg.js`), plus the browser (key shapes, the guide, the model browser) and the tests. Three more copied that way means about 40 more places that must agree.

- **One table** (`server/providers/registry.js`) describes each OpenAI-compatible provider:
  - `id`, label, base URL, key hint and key shape, the keys page;
  - how its model list is read;
  - how a free model is recognised (a fixed list, a suffix, a price of zero);
  - its free limits and how its limit errors read;
  - whether its free models may receive Google data;
  - its guide clip.
- **The modules read the table** instead of naming providers. OpenRouter and OrcaRouter move into the table **with no change in behaviour**: their tests must pass untouched, apart from where a test names the old constant. Anthropic, OpenAI and Google keep their own adapters; Google is not OpenAI-compatible in the same way.
- **The three new entries.**
  - Settings → Providers offers their keys (`OFFERED_KEY_PROVIDERS`), with the guide step.
  - The model browser shows their models, the free ones marked free.
  - Auto may pick a free model from them, within the admin's suggestion rules.
- **Keys, both ways, as for OpenRouter:**
  - a person's own key is used first;
  - deployment keys (key pools) are shared under the free-tier ceilings in `server/freeTier.js`, with a ceiling per provider sized from its stated limits.
  - The key-intake check recognises each shape. A key pasted into the wrong box moves to the right one, as today. Kilo's JWT and CoArena's unknown shape are confirmed live.
- **Errors in plain words, never naming the provider's machinery** (the 1.33.4 rule):
  - a used-up allowance says when it comes back: Runcrate next Monday, CoArena 00:00 UTC;
  - busy says to try again shortly;
  - a refused key says to check it in Settings.

  `plainFailure`/`modelFailure` gain the three error shapes.
- **Google data.** `server/googleData.js` keeps Google data away from providers that may train on prompts. Kilo's `kilo-auto/free`, and its NVIDIA free endpoints, are marked as such. Runcrate and CoArena are marked by what their policies say. CoArena states nothing, so it is treated as "may train" until it says otherwise.
- **Privacy policy.** Runcrate, CoArena and Kilo are listed as processors when a person picks one of their models, in vi and en. The notice version moves to the release date, and everyone agrees once.

## Design, part 1b: every surface, every provider (added 2026-11-23)

**What was measured live on 2026-11-23:**
- **Runcrate** answers `GET /v1/auth/key` with the key's usage, its limit and the credit balance.
- **CoArena** answers `GET /api/v1/key` with today's requests, tokens and spend against its free plan, and with the models it has turned off. The free plan is $1 a day at list prices, 10 requests a minute and 2 at once, and it resets at 00:00 UTC.
- **Both refuse a wrong key there with 401,** so these two addresses are also the key checks.

**The design:**
- **One guard test** walks every provider in the table and fails when any surface misses one. The surfaces are:
  - the Usage page: a console link, plus either a live reader or an explicit "reports nothing";
  - the model browser's tabs;
  - admin suggestions and Auto;
  - free vision models;
  - the boot warning;
  - log redaction;
  - the key guide;
  - both locales.
- **Usage.**
  - **A person's own keys:** the provider's live figures, refreshed as the page already refreshes (every 60 s while it is open).
    - Runcrate: usage and balance.
    - CoArena: today's spend out of $1, requests, the minute limit, and when the day resets.
  - **The deployment's shared keys:** what Ephapse counted against its ceilings, labelled as counted here.
  - **Where a provider reports nothing** (Runcrate's free allowance), the page says so and links to the provider's console.
  - The page never shows a key. It never presents Ephapse's own count as the provider's figure.
- **Choosing a model.**
  - Every provider's models are listed. Free models are marked as the provider itself marks them.
  - Models a provider has turned off are hidden.
  - Context, prices, tools, pictures and effort levels are read from the provider's rows.
- **Admin suggestions and Auto** consider every provider's free models, within the admin's rules. CoArena is the exception: Auto, guests and fallbacks never use it. Only a person's own pick sends anything there. The picker says, before the press, what CoArena keeps and that the pick also covers what follows the default model: schedules, automations, bots, summaries and research (owner, 2026-11-25).

## Design, part 1c: the three existing providers, to their docs (added 2026-11-23)

These are small, high-value items for OpenRouter, OrcaRouter and Google, plus a few that apply to all five providers. **Each fact is checked live before it is relied on.** Where a check would cost money (a paid model), the wire test proves the request, and the fact is listed as unverified live.

- **Who answered.** Every turn records and shows the model that actually answered, and the host where one is given:
  - OpenRouter: the body's `model`, its `provider` field, and `openrouter_metadata`, which comes back when the request sends `X-OpenRouter-Metadata: enabled`.
  - OrcaRouter: `X-Orca-Resolved-Model` and `X-Orca-Router`.
  - CoArena: `x-coarena-model` and the substitution headers.
  - Runcrate: the body's `model`.
  - Google: `modelVersion`.

  Aliases and routers (`openrouter/free`, `orcarouter/free`, `gemini-flash-latest`) stop hiding what served the turn.
- **An answer cut off mid-stream is not stored as finished.** This covers an SSE chunk carrying `error` or `finish_reason: "error"` (OpenAI-compatible), and Gemini's stop reasons that are not a normal end.
- **A free turn shows $0, not "unknown",** when the provider states the cost as 0.
- **Plain sentences for more errors:**
  - OpenRouter's 402 split by `error.metadata.limit_source`: key limit, balance, or in-flight budget.
  - OrcaRouter's key quota, cycle spend limit, budget, `pre_consume_token_quota_failed`, 425 not-yet-available, and a key whose allowed list lacks `orcarouter/free`.
  - Gemini's 429, which carries `retryDelay`: the wait is used, and the sentence says it.
  - Rate-limit headers on a 429 are honoured.
- **Cheaper paid turns through OrcaRouter.** `cache_control` for Claude models, and `prompt_cache_key` for OpenAI models; the docs say OrcaRouter forwards both unchanged. The stored history is untouched. OpenRouter gets `session_id` set to the chat id (an internal id, never an email), which keeps its cache sticky.
- **Gemini:**
  - The highest effort is sent where a model takes it (Gemini 4 Neon and Hydrogen take `xhigh`).
  - The thinking form each model accepted is remembered, instead of being rediscovered by up to 4 retries.
  - The copy stops promising what a free Google key lacks (Pro models, image generation, grounding). Image generation on a free key gets a plain sentence.
  - A person whose own key has billing is told that grounding past Google's monthly allowance is billed.
  - The free-tier figures shown carry the date they were read.
- **OrcaRouter:**
  - The per-model free ladders are read from the live shape (the hy4-preview ladder included).
  - The data note says what its docs state: it does not train on prompts, logging is opt-in, the provider's terms apply per route, and the free tier's terms are not stated.
  - Pictures sent through it reach Claude and Grok in a form they accept.
- **OpenRouter:** the admin sees the deployment key's credits from `/credits`, with a warning before a negative balance breaks even free models.

## Later (1.37.0): from the docs review, deliberately not in 1.36.0

- **Exact billed cost per turn:** OpenRouter `/generation`, OrcaRouter `/v1/generation`, CoArena `/requests/{id}`. These answer late, so each needs a delayed lookup or reconciliation.
- **Explicit context caching** on Gemini 3.x, for paid keys with large project sources. Storage is billed. Gemini 4 does not support it.
- **Fallback chains.** OrcaRouter's paid fallback chains, capped at the primary's price; free ids go only as primary.
- **Strict mode:** tag the models it can serve, from OpenRouter's `/endpoints/zdr`.
- **OpenRouter routing:** `require_parameters` on tool turns, with the 503 "no provider" handled, and `max_price`.
- **Google:**
  - a monthly counter for grounding on a person's own Google key;
  - the Files API for large media;
  - URL context and code execution as server tools;
  - the Batch API;
  - implicit-cache-friendly prompt order (measure first).
- **Structured outputs** where a provider enforces a schema.
- **OpenRouter's `:exacto`** on tool-heavy turns.

## Design, part 2: clips that can be read

- **Record at 2×.**
  - App clips use `deviceScaleFactor: 2`. Frames are captured so the 2× pixels are kept: Playwright `recordVideo` at twice the viewport, or a CDP screencast at full size. The plan measures which one keeps them.
  - They are encoded as **H.264 MP4** (yuv420p, `+faststart`) at a quality, not a byte cap: CRF about 20, which lands near 1–3 MB a clip. The poster JPG is taken at 2×.
  - MP4 also plays on iOS Safari, where WebM is unreliable. The `<video>` lists MP4 first and keeps WebM only if a size test shows a clear gain.
- **Zoom on what matters.** Each scene names the box it is about (a button, the key field, the model list). The recorder crops to it, or eases the camera to it, so text shows at a size that can be read in the guide's frame. The whole page is shown only for a moment, to say where we are.
- **Fast through the dull parts, normal speed for what matters** (owner, 2026-11-23: "tôi muốn clip tua nhanh (những khúc quan trọng)", the clips sped up, with the important parts kept).
  - Each scene marks its **key moments**: the button pressed, the menu that opens, the key appearing, the paste into Ephapse, the green tick. Each one plays at **1×**, and holds for a beat (about 0.6 s) before and after, so the eye can find it.
  - **Everything between** plays at **4×** in the encode: page loads, waiting for an answer, scrolling, typing, the pointer travelling. Pauses longer than about 1.5 s are cut down to 0.3 s.
  - A small **"4×"** mark shows in a corner only while a clip is sped up. It is not a caption, and no line of text goes under the clip.
  - **Lengths:** each provider clip comes to about 8–15 s, and each step clip to about 6–12 s. The speed changes are smooth ramps, not jumps.
- **Bigger, and full screen on demand.**
  - The guide's clip area may grow, while still leaving the step's words visible on a short laptop screen.
  - A tap or click opens the clip in the existing zoom lightbox, at full size, with its controls.
  - `prefers-reduced-motion` keeps today's poster-and-play behaviour.
- **The provider clips** (`scripts/record-keys.mjs`, new):
  - **Sign-in.** It opens a headed Chrome with its own profile folder (`.recordings/chrome-profile/`, ignored by git and never committed). The first time, the owner signs in to each provider in that window by hand. The script waits, and never types a password or reads the profile's cookies itself.
  - **Recording.** On later runs it goes through each provider's key steps and records at 2×, or, with `--by-hand`, records while the owner makes the key. Before any frame is kept it blurs only what shows an API key (the new key, and the keys list's masked hints), by selector, plus a fixed rectangle where a site gives no handle. The owner's email, name and picture stay sharp (decision of 2026-11-27). Every kept frame is read back by OCR for a key's start. It saves `public/onboarding/keys/<id>.mp4` and `.jpg`.
  - **The key.** A key it creates to show the step is **deleted at the end**, in the same run, where the site allows it. When it can't be deleted, the script says so, and the owner deletes it by hand.
  - **Which providers.** All six: Runcrate, CoArena, Kilo, and again OpenRouter, OrcaRouter and Google (which replaces the blurry ones).
  - **Re-running.** `npm run keys:record -- --provider=kilo` re-records one when a site changes. The recording date is kept in the file's metadata and in `public/onboarding/keys/clips.json`, never as a caption.
- **The step clips** (`scripts/record-onboarding.mjs`) are re-recorded with the same 2×, MP4, zoom and pacing rules, in vi and en.
- **No caption under any clip.** The owner removed the line under the provider clips earlier ("Trang OrcaRouter thật, quay vào tháng 11/2026, …": redundant), and it stays removed. The step's own words say what to do.

## Design, part 3: a short quick start, and user docs

- **The quick start, in the app.** *Superseded on 2026-11-30 by the step guide in "The guide's shape" (decisions): step 1 the key, step 2 the model, then short introductions, each with "Read more →" to its docs page; Skip from step 3. The three cards below are kept as the record of the first design.* Three cards replace today's 7-step getting-started guide (`public/js/onboarding.js`):
  1. **"Just type."** A free model is ready, with no set-up and, for a guest, no account.
  2. **"More free models in 30 seconds."** Add a free key. One sharp clip for the provider the administrators suggest now (as `onboarding-keys.js` picks it today), the key box that checks the key as it is pasted, and "Other providers →" to the docs.
  3. **"What Ephapse can do."** Five or six short lines, each a link to its docs page.

  It can be dismissed, and opened again from the account menu ("Quick start"). Its every sentence is pinned in `test/features.test.mjs`, as the old guide's were.
- **User docs, at `/docs/`.**
  - **Format:** static pages in `public/docs/`, in vi and en, in the style of `about.html`. No framework or build step: they load fast, need no sign-in, carry proper titles, descriptions and headings for search engines, and switch language like the other public pages.
  - **Pages:**
    - Quick start.
    - **Getting free keys:** one page per provider (OpenRouter, OrcaRouter, Google, Runcrate, CoArena, Kilo), each with its sharp, paced clip and the steps in words.
    - Features: chat and models, files, web search, the cloud computer, Word/Excel/PowerPoint files and charts, diagrams, projects, bots and automations. Each has its re-recorded step clip where one exists.
    - Plans and limits.
    - Privacy and data, which points to `privacy.html` for the binding text.
    - FAQ.
  - **Links:** from the quick start, from Settings → Providers ("How?"), from `about.html` and from the guest bar.
  - **Claims:** every statement about a feature or a limit is read from the code or pinned by a test, as the old guide's facts were (`test/features.test.mjs`), so the docs cannot drift from what ships.

## Design, part 4: try it with no account

- **Arriving.** A person who isn't signed in lands in the chat, not on the sign-in page. A thin bar says they are using Ephapse as a guest, with **Sign up free** and **Sign in**.
- **Before the first message:**
  - one line: "By continuing you agree to the Terms and the Privacy Policy", with links;
  - a Cloudflare Turnstile check, usually invisible.

  Only then is a guest session created. A guest who doesn't agree can read the page but not send.
- **What a guest is.**
  - A row in `users` with role `guest`, no email and no password, created by `POST /api/guest` once Turnstile's token verifies on the server. It is held in an `HttpOnly`, `Secure`, `SameSite=Lax` session cookie, like any session.
  - Everything that already applies per account applies unchanged: tenancy, isolation, the free-tier ceilings, the confidentiality rule.
  - A guest never appears in admin user lists as a person, nor in billing, nor in event mail.
- **What a guest may do:**
  - **Allowed:** chat with **free models only** (Auto and the free models of the configured providers), on the deployment's keys.
  - **Hidden or blocked:** a guest's tool catalogue leaves out web search, page reading, files and uploads, the cloud computer, picture making, connectors, MCP, bots, automations, projects, sharing, settings and keys. In the interface each shows "Sign up free to use this". **The server refuses them too**, so a crafted request cannot reach them.
- **Limits:**
  - **20 messages a day per guest;**
  - **a cap per IP address** (for example 40 a day, so a household or classroom can share one address);
  - **a daily cap for all guests together**, set so guests can never take more than a set share of the deployment's free capacity (for example 20 %). Signed-up users keep the rest.
  - At a cap, the guest reads a plain sentence with **Sign up free** ("You've used today's guest messages…").
  - The caps live in `server/freeTier.js` next to the others, and the admin can change them.
- **Their conversations:**
  - kept **7 days from the last message**, then deleted by the daily sweep, the guest row included;
  - on sign-up or sign-in from the guest's browser within those 7 days, the guest's conversations **move into that account** and the guest row is deleted. That move is one store operation, tested for tenancy.
  - A guest has no files, so nothing of theirs is in R2.
- **The admin's switch.** `GUEST_MODE` (on by default once released) and an admin toggle turn guest mode off at once. Off, a visitor sees the sign-in page as today. Admin also shows today's guest messages and how many guests were refused by Turnstile or a cap.
- **The privacy policy and terms** say a guest may use Ephapse without an account, what is kept and for how long (7 days), and that **Cloudflare Turnstile** receives the guest's IP address and browser signals to tell people from bots. The terms apply to guests. The notice version moves once for the whole release (part 1 adds the three providers in the same bump).
- **CSP:** `challenges.cloudflare.com` goes in `script-src` and `frame-src`, for Turnstile only, in both the Express policy and `vercel.json`.
- **New settings:** `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`, with Cloudflare Turnstile's free plan. Without them, guest mode stays off and the site works as today.

## Errors and wording
- Every new sentence a person reads has vi and en: `server/i18n/vi.js`, and both browser locales.
- Nothing a person or a model reads names a service behind a tool, except a provider whose model the person picked, and the provider in Settings → Providers, which the person chose.

## Testing
- **The table:** each entry is complete, and OpenRouter and OrcaRouter behave as before. Their existing tests pass, and a table test pins their fields.
- **Each new provider, against a stand-in OpenAI-compatible server:**
  - a streamed answer;
  - a tool call (where supported);
  - the model list and the free marking;
  - each limit error turned into its plain sentence;
  - the key shape at intake;
  - a deployment key under its ceiling, and a person's own key used first.
- **Live** (`scripts/providers-check.mjs`, with the owner's three keys in `.env`): for each provider, the model list, one short streamed answer from a free model, one tool call, the shape of an error, and the free models it lists. It prints PASS or FAIL per step and no key.
- **Google data:** none of it goes to a provider marked "may train" (`test/` alongside the existing googleData tests).
- **Clips:**
  - every clip in `public/onboarding/` is MP4, at least 2× its display size in pixels, and over a minimum bitrate;
  - the guide's `<video>` lists MP4;
  - the click opens the lightbox.

  Pinned in `test/features.test.mjs` and `test/ui-*.test.mjs`.
- **The recorder:** a dry run against a local page proves the blur boxes cover the elements named, and that no frame before blurring is written to disk.
- **The quick start and docs:**
  - every sentence is pinned against the code;
  - every docs page exists in vi and en;
  - every link resolves;
  - the pages pass the accessibility basics: headings, alt text, contrast.
- **Guests:**
  - **Getting in:** Turnstile verifies on the server (with a stand-in for tests). A guest chats with a free model; a paid model is refused.
  - **Blocked:** every tool a guest is denied is refused by the server, not only hidden.
  - **Limits:** the guest, IP and all-guests caps each hold, and their sentences read right in vi and en.
  - **Carry-over:** sign-up and sign-in move the conversations, and no other account can see them.
  - **Clean-up:** the 7-day sweep deletes the conversations and the guest row.
  - **The switch:** off, it gives the sign-in page.
  - **Admin and billing:** guests never appear as people, nor in billing or event mail.
  - **In the browser:** a guest's first message, the cap, and the sign-up carry-over.
- The gate and `test:ui` before release.

## Out of scope
- **OpenCode:** dropped.
- Changing how Anthropic, OpenAI or Google are wired.
- Paid models on the three new providers. They appear in the model list like any provider's, at their price, but none is suggested by default.
- Re-recording the promo video.
- Moving the clips to R2. They are static files served by Vercel, as today.

## Facts checked (2026-11-23)
These come from the providers' public docs, read on 2026-11-23:
- **OpenCode:** opencode.ai/docs/console/harnesses ("Free-tier chat models are only available from within OpenCode. Other harnesses receive HTTP 403").
- **Runcrate:** runcrate.ai/inference/free, runcrate.ai/docs (quickstart), runcrate.ai/privacy.
- **CoArena:** coarena.ai, coarena.ai/docs.
- **Kilo:** kilo.ai/docs/gateway, kilo.ai/docs/gateway/quickstart, kilo.ai/docs/gateway/models-and-providers, kilo.ai/docs/gateway/authentication, kilo.ai/docs/getting-started/setup-authentication.

Every fact in the providers table above is checked live before release (see Testing).

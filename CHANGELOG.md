# Changelog

## 2026-12-03 — Three free suggestions, CoArena's among them, its prices read right, every refused key says why, and Runcrate's free models answer again (1.36.1)

**What changed for people.** Administrators suggest three free models instead of two, and those may now be CoArena's, for accounts and guests alike: a model that cannot run gives way to each provider's own pick, then the first, second and third free suggestion, then Auto. CoArena keeps what it is sent, so the privacy notice says when it is used; nothing of CoArena's is chosen for an account until it agrees to that notice, and never for an account with Strict provider privacy. A refused key now says why, in Vietnamese too, and promises no next key. Runcrate's free models answer again: every request asked for room for a reply as long as the model's whole window, which Runcrate's free capacity refused. CoArena's prices are read right again.

- **Top 3** (`server/recommend.js`). Settings → People → *Recommended models* has a third free model, "Third free model (top 3)", stored as `freeThird` beside `free`, `freeSecond` and `paid` in the same `recommended_models` setting: no schema change, and a choice stored before reads it as none. It is checked as the other two are, in the library and free, and one equal to top 1 or top 2 is stored as none, as a second equal to the first is. `suggestionFor` tries top 1, 2 and 3 in order, and a model that cannot run gives way to each provider's free pick, then top 1, top 2, top 3, then Auto (`fallbackFor`). The model picker marks the three free suggestions and the paid one, and a change of top 3 is announced as a change of top 2 is (`suggestionNotice.js`).
- **CoArena may be suggested** (owner, 2026-12-03, "Cho CoArena vào gợi ý", reversing 2026-11-23's "only when a person picks it" for suggestions). An administrator may set a CoArena free model as top 1, 2 or 3, and as CoArena's own pick, a new slot among the providers' picks ("Có, thêm ô CoArena"); a turn may fall back to one; an account that never chose a model may start on one; a CoArena key kept is followed, and the chat's key card may offer CoArena's key. Guests follow the same suggestions in the same order and may pick CoArena's free models themselves ("Khách cũng dùng CoArena"). CoArena keeps every prompt and reply, may license them in datasets, and nothing sent can be withdrawn: the privacy notice says so, and the admin page says it once under CoArena's slot. No line in the turn names CoArena beyond the model's own label ("Không, chỉ ghi trong trang quyền riêng tư"). The registry's `onlyWhenPicked` is split into `keepsWhatItIsSent` (the picker's note, the privacy notice, a kept pick that runs only while it is the default) and `neverLent`, and `test/provider-surfaces.test.mjs` lists every reader of each and fails on one not accounted for.
- **What stays shut.** Auto is unchanged. An incognito conversation never falls back. A conversation holding Google data never reaches CoArena. Vision never borrows a CoArena model, and the new-models news leaves CoArena out (`mayBeLent`). CoArena's `POST /limits/requests` is never called. The deployment's `COARENA_API_KEY` runs CoArena's free models only, for guests, administrators and paid plans (`maySpendSharedModelKeys`), within its ceilings (`COARENA_FREE_MINUTE` 9, `COARENA_FREE_AT_ONCE` 2, `COARENA_FREE_DAILY` 1,000 by default); an ordinary account without its own CoArena key never spends it, and the boot warning now counts it among the guests' free keys.
- **Strict provider privacy** (`server/settings.js` `providerStatus` `chosenUnasked`, `server/recommend.js` `mayChooseFor`). An account whose provider privacy is Strict ("only providers that keep and train on nothing"; an answer that cannot be read counts as Strict) is never suggested, defaulted to or given way to a provider that keeps what it is sent, CoArena today; nor is its CoArena key followed, offered by the key card or marked "Suggested" for it. A CoArena model the person picked stays theirs. Saving Strict now takes effect at once on the instance that saved, and everywhere within a minute: the privacy cache was filled again with the old answer for up to a minute after the write, and another warm instance keeps its answer for up to a minute. OrcaRouter and Runcrate are suggested to a Strict account as before 1.36.1. Settings' provider-privacy hint says this too.
- **CoArena waits for each account's agreement** (owner, 2026-12-03, "Chờ đồng ý trang mới"; `server/legal.js` `KEEPERS_CHOSEN_SINCE`, `server/settings.js` `providerStatus`). An account whose latest agreement is older than privacy-2026-12-03, or that has none on record, agreed to a notice that said "Ephapse never chooses it for you". Until it agrees to privacy-2026-12-03 or a later notice, nothing of a provider that keeps what it is sent is chosen for it, in the same places as Strict: no suggestion, default or fallback, no CoArena key followed, offered by the key card or marked "Suggested". It is served as before 1.36.1, and one holding only a CoArena key is asked to pick a model. A CoArena model the person picked stays theirs. A guest agrees by sending its one message, so a guest is never held back. Agreeing takes effect at once on the instance that saved (POST /api/consent, sign-up and a guest's first message forget the remembered answer), and everywhere within a minute. A later notice about something else does not hold CoArena back again; one that changes what CoArena is sent, or when it may be chosen, raises `KEEPERS_CHOSEN_SINCE` with it. The privacy notice says this in its CoArena paragraph.
- **The guide says what runs until a model is picked** (owner, 2026-12-03, "Tự chọn model free mới nhất"; `server/settings.js` `getPrefs` `newestFreeOf`, `public/js/onboarding.js`). An account that never chose a model, with no suggestion for its keys, still starts on the newest free model of the first provider its keys reach, CoArena's included once it has agreed. Step 2 of the guide said "Nothing is chosen for you with the keys you have" there, which was false (already for a Runcrate or OrcaRouter key). It now says "None of the suggested models runs on the keys you have. Until you pick one, {provider}'s newest free model is used.", in Vietnamese too, and keeps "Nothing is chosen for you" for where nothing is: before the account agrees, under Strict, or when it chose its own model. The bootstrap and the key intake name that provider.
- **The best paid model** (owner, 2026-12-03, "Từ chối, nói rõ lý do"). The admin page refuses a paid model from a provider whose keys never say whether they have credit, CoArena and Google, as the best paid suggestion, saying why: "{provider} does not say whether a key has credit, so its paid models are never suggested. Its free models can still be top 1, 2 or 3, or its own pick.", in Vietnamese too (`paidNeverGiven`). One stored before reads as none. OpenRouter's paid models are accepted as before.
- **CoArena's prices, in the unit its list now uses** (`server/models.js` `unitOf`). Between 2026-11-23 and 2026-12-03 CoArena's `GET /models` moved from prices per million tokens (`"0.18"`) to per token (`"0.00000018"`), so the app read every CoArena price a million times too small: a CoArena turn's estimated cost was about nothing, and the price beside each CoArena model, in the picker and on the admin's Recommended page, was wrong. A row whose prompt and completion prices are both below 0.001 is now read per token, otherwise per million, and its `overrides` in the same unit. The prices already in the library right themselves at the next library refresh. Each row also carries a `list_pricing`, about 1.67 times `pricing`: it is not read, and which of the two CoArena bills, and which its $1 a day counts, is not confirmed. `scripts/providers-check.mjs` says the unit it saw and whether the app reads it, and says a key refused at every address is mistyped or revoked instead of suggesting a change to `checkKey`.
- **A refused key says why** (`server/providers/index.js` `refusalNotice`). The notice said "{provider}: key 1 was refused, trying the next one." for every cause, in English only, and promised a next key when none was left. Each cause now has its own sentence, for a person's own key and for the deployment's, in Vietnamese and English: not accepted (mistyped or revoked), expired, a card or a GitHub account its provider asks for, its API terms not accepted, a conversation too long for the free models, a model the key cannot run, a limit set on it, its free allowance used, or rate limited. None promises a next key: what is tried next shows its own line. "{provider}: every key is rate limited. Waiting {n}s." has its Vietnamese too, and `scripts/server-messages.js` now reads a notice's `text`, so `test/server-i18n.test.mjs` sees every status line. The end-of-turn errors, and what each refusal does to a key, are unchanged.
- **A withdrawn model gives way, read by its code** (`server/modelRetirement.js`). A 404 whose `error.code` is `model_not_found` is a model gone, for every provider, unless its words say no access or a data policy: OpenAI answers a key whose organisation cannot use a model with that code and "The model `x` does not exist or you do not have access to it.", and that model is there (the final review, I-2). Runcrate answers an unknown model so, with words ("Unknown model: '…'") the old patterns never caught, so a withdrawn Runcrate model an account followed ended the turn instead of giving way. CoArena's was caught by its words already. A 403 with that code still means no access. Where a turn does not give way, a model gone by its code alone is said in the app's own sentence ("Runcrate could not find this model. Pick another model."), never in the provider's words.
- **No request reserves more than 131,072 output tokens** (`server/providers/index.js` `OUTPUT_CEILING`). Runcrate lists `max_output_length` 1,048,576, its whole window, for its free models, and the app asked for all of it beside the prompt: 1,017,520 tokens for a 30,032-token prompt (30,032 is the app's own estimate, in the owner's production log; the table's 30,038 is Runcrate's count of the probe's prompt). Runcrate's free capacity sizes a request by its prompt plus its `max_tokens`, so every Runcrate free turn in production was refused (413 `free_prompt_too_large`, or 529 when the prompt was short) and fell back. Measured on 2026-12-03 with the owner's key, on `deepseek-ai/DeepSeek-V4.1-Flash-1017`:

  | Prompt tokens | `max_tokens` | Answer |
  |---|---|---|
  | 37 | 8,192 / 65,536 / 131,072 | 200 |
  | 37 | 1,017,520 | 529 `overloaded`, "Free capacity is full right now", 2 of 2 |
  | 30,038 | 8,192 / 98,000 / 131,072 / 200,000 | 200 |
  | 30,038 | 1,017,520 | 413 `free_prompt_too_large` |

  The ceiling is the outermost cap: a model's own smaller cap and the window rule still win. Runcrate's usual figure is 32,768 (`usualMaxTokens`, beside CoArena's 8,192), so a normal reply asks only for what it needs and a longer conversation still fits; a long output, such as a cut-off tool call, may still ask for up to the ceiling. Runcrate's docs state no limit (its free page, docs and OpenAPI, read 2026-12-03).
- **The span says the provider's code** (`server/util/genaiSpan.js`). Beside `error.type`, the status, a span now carries `error.code`: the provider's own `error.code` when it is a plain identifier (`/^[a-z][a-z0-9_.-]{0,63}$/i`), never its words. The next 413 reads `free_prompt_too_large` at a glance.

**Privacy notice privacy-2026-12-03; the terms stay terms-2026-12-02.** The notice says CoArena may now be chosen for a person, not only picked by them: the model the administrators suggest, the default of an account that never chose one, or a fallback, for accounts and guests alike, and never for an account with Strict provider privacy unless it picked CoArena itself. The guest paragraph says a guest's message goes to the free model it picks or the one the administrators suggest, which may be CoArena's; the fallback no longer says "never to CoArena"; section 6 says what Strict keeps from being chosen; section 9 says what changed. No terms line said CoArena was used only when picked, so the terms keep their version. Everyone is asked once to agree to the notice. Its CoArena paragraph says that none of CoArena's models is chosen for a person before they agree to it. The Google sections and the About page are unchanged.

**Rolling back to 1.36.0** changes nothing in the database. 1.36.0 reads `freeThird` as nothing, does not read CoArena's own pick, and refuses a stored CoArena suggestion (`pickRoute`): the suggestion is then the next of the administrators' choices that is not CoArena's and that the account can run; with none, an account that never chose a model starts on the newest free model of its first router key (one holding only a CoArena key is asked to pick), and a turn that cannot run gives way to the other providers' picks and choices, then Auto. All of them stay stored, so 1.36.1 reads them again on the way forward. A CoArena model a person picked stays theirs; a guest's CoArena model is refused. 1.36.0 counts an agreement only to its own notice, exactly: everyone who agreed to privacy-2026-12-03 is asked again, for privacy-2026-12-02. 1.36.0's admin page cannot show a stored CoArena top 1 or 2, as its lists leave CoArena out (it has no top 3 row, and a stored top 3 is kept unread): such a row shows its first choice instead, and the next save of the page, to change any other row, writes that choice over the stored CoArena one. From 1.36.0's next library refresh CoArena's prices are read a million times too small again; Runcrate's free models are refused again (413 or 529); a refused key says one English sentence again; and a withdrawn Runcrate model ends the turn again. The 1.36.0 rule still holds: never roll back below 1.36.0 without switching guests off and deleting them first, and never below 1.35.0 (R2).

**Checked live.** On 2026-12-03, about 02:05 to 02:08 UTC, an owner-approved probe with the owner's Runcrate key measured the table above. At 05:03 UTC `scripts/providers-check.mjs` at 4ad410a passed 12 of 12 steps for Runcrate and CoArena, among them "CONFIRMED server/models.js unitOf: the app reads deepseek-v4-1-flash-1017 as 0.18 per million"; Runcrate's streamed answers and tool calls answered. Its "refused at every address" verdict was not exercised, as the key works. At that time the deployment's CoArena key had used $0.383 of its $1 day, in 18 requests.

**For the owner.** Carried from 1.36.0, still open:

1. **Turnstile.** Set `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` on Vercel, Production only, and redeploy. Then try a guest in a private window ([docs/guests.md](docs/guests.md), steps 2 and 4; 1.36.0's notes say what to read if the check fails).
2. **One main host.** `PUBLIC_URL` decides the one host a guest's token is accepted from: pick one of `www.ephapse.net` and `ephapse.net`, and redirect the other to it.
3. **Runcrate's shared account must hold no credit and no card,** signed up with GitHub ([docs/provider-keys.md](docs/provider-keys.md)).
4. **The live provider check.** Run `node --env-file="<path to .env>" scripts/providers-check.mjs` after any key change, and make each change it names.
5. **The key clips.** Record one again with `npm run keys:record -- --provider=<id>` when a provider's key page changes.
6. **`.vercelignore`.** Decide whether to add one: `.recordings/chrome-profile/` holds the provider sign-ins, and a manual `vercel deploy` might upload it. If one is added, check first that `.env` stays excluded.
7. **Read the Vietnamese of the four refusal sentences 1.36.0 added** in `server/i18n/vi.js`, for a conversation that could not be looked up (nothing remembered, earlier conversations not searched, not read, no skill saved). They are there: the English keys at lines 1557, 1586, 1588 and 1904, each with its Vietnamese on the line after (1558, 1587, 1589 and 1905).

New in 1.36.1:

8. **The deployment's `COARENA_API_KEY` is now spent by guests and fallbacks**, and by administrators and paid plans on a CoArena suggestion, within CoArena's free plan: $1 a day at list prices, 10 requests a minute on this account, 2 at once. Leave it unset if CoArena should never see a guest's message; guests and those accounts then give way to the next suggestion.
9. **Read the changed sentences of the privacy notice**, `public/privacy.html` (privacy-2026-12-03): the version (lines 28 and 178); the guest paragraph (57 vi, 195 en); the fallback (72 vi, 206 en); CoArena (74 vi, 206 en); Strict in section 6 (147 vi, 237 en); section 9's summary (172 vi, 247 en); in the CoArena paragraph (74 vi, 206 en), the sentence that none of CoArena's models is chosen for a person before they agree to privacy-2026-12-03 or a later version. The help pages that say it in short: `public/docs/privacy.html` (33, 76), `public/docs/keys/coarena.html` (29, 74), `public/docs/faq.html` (36, 85).
10. **Keep one `RUNCRATE_API_KEY` line in `.env`.** On 2026-12-03 a duplicate line held a revoked key, and the live check read it (401 `invalid_api_key`). The keys on the Runcrate dashboard (`test`, `ephapse`) answer.
11. **CoArena's prices in the library right themselves at the next library refresh.** Which of `pricing` and `list_pricing` CoArena bills, and which its $1 a day counts, is not confirmed.

Your rulings on the final review (2026-12-03):

12. **CoArena waits for each account's agreement** ("Chờ đồng ý trang mới"). Nothing of CoArena's is chosen for an account until its latest agreement is to privacy-2026-12-03 or later; a guest agrees by sending its one message. So a CoArena model set as top 1, 2 or 3, or as CoArena's pick, reaches only accounts that have agreed, and guests: the others get the next suggestion they can run, or are served as before 1.36.1. An account that never opens Ephapse again never agrees, and its schedules, automations and bots never reach CoArena unasked.
13. **The newest free model stays the default** ("Tự chọn model free mới nhất"). An account that never chose a model and whose keys run no suggestion starts on the newest free model of its first provider: CoArena's for one whose only key is CoArena's, once it has agreed and unless it is Strict. The guide's step 2 now says so.
14. **"Use it" and "Use this model" stay one press** ("Không, trang quyền riêng tư là đủ"). Taking a suggested CoArena model from the suggestion banner or Settings → Providers shows no note before the press; the privacy notice says what CoArena keeps.
15. **Status lines name the provider** ("Giữ, ghi vào ghi chú cho chủ"). On a suggested, fallback or guest turn, a refusal or wait line names its provider as it does for every provider, for example "CoArena: the deployment key has used its free allowance for now."

**Not verified live.** Apart from the price reader, which `providers-check` ran against CoArena's live list (12 of 12 steps passed at 4ad410a, under **Checked live** above), every change here was tested against stand-ins only. Still to see live:

- **The refusal notices' new sentences in production,** in either language.
- **The 131,072 ceiling against a real long Runcrate conversation;** 32,768 was not probed on its own, though it sits below figures that answered.
- **CoArena suggested, fallen back to and run for guests in production,** on the deployment's key and within its free plan.
- **Which of `pricing` and `list_pricing` CoArena bills.**
- **`providers-check`'s "refused at every address" verdict,** which needs a key refused everywhere.

**Tests.** Top 3: `test/autopick.test.mjs`, `test/suggest-notice.test.mjs`, `test/fallback.test.mjs`, `test/provider-surfaces.test.mjs`, and in Chrome `test/ui-admin-users.test.mjs` and `test/ui-suggest.test.mjs`. CoArena suggested, Strict and the best paid refusal: `test/provider-surfaces.test.mjs` (who reads which rule), `test/new-providers.test.mjs`, `test/guests.test.mjs`, `test/shared-model-keys.test.mjs`, `test/http.test.mjs`, and in Chrome `test/ui-guest.test.mjs` and `test/ui-usage-guide.test.mjs`. Prices: `test/new-providers.test.mjs`. Refusal notices and the gone model: `test/server-i18n.test.mjs`, `test/new-providers.test.mjs`, `test/stop-now.test.mjs`. The ceiling and the span: `test/new-providers.test.mjs`, `test/agent.test.mjs`, `test/fallback.test.mjs`. The notice, the docs and these notes: `test/features.test.mjs` and `test/i18n.test.mjs`; asking again for the new notice: `test/memory.test.mjs`. CoArena waiting for each account's agreement: `test/provider-surfaces.test.mjs`, `test/fallback.test.mjs`, `test/http.test.mjs`, and `test/guests.test.mjs` for the guest it never holds back. The guide's sentence: `test/provider-surfaces.test.mjs`, `test/http.test.mjs`, `test/features.test.mjs`, and in Chrome `test/ui-usage-guide.test.mjs`. No access is not a model gone: `test/new-providers.test.mjs`.

## 2026-12-02 — Try it without an account, two more free providers, a quick start and help pages (1.36.0)

*Since 1.36.1, CoArena may be suggested, fallen back to and run for guests: the sentences below that say it never is describe 1.36.0.*

**What changed for people.** A visitor whose browser holds no remembered sign-in can try Ephapse without an account: one message on a free model, then sign up free, and the conversation comes along. Runcrate and CoArena join the providers with free models. The Quick start begins with a key and then a model for it, its videos are sharper, and help pages live at `/docs`. Ordinary accounts now need a model key of their own: the shared model keys are for guests, administrators and paid plans, and tools stay on the deployment's keys. A model that cannot run gives way to the administrators' free suggestion, or failing that Auto, with a line saying why, or the chat offers a key. Auto-run is the default mode. A remembered sign-in lasts 30 days from the last visit. The boards and Discover show display names in full.

- **Providers in one table** (`server/providers/registry.js`). Each module that asked "is this OpenRouter?" reads a field of the provider's entry instead, so a provider is added by adding an entry. An account that never chose a model, holding both an OpenRouter and an OrcaRouter key, now starts on OpenRouter's newest free model when the administrators' suggestion cannot run (`usableDefaultModel`, in the table's order).
- **Runcrate and CoArena.** Both are plain OpenAI-compatible hosts with free models, built from their docs and from what their services answered with the owner's keys on 2026-11-23 and 2026-11-24. Runcrate: a weekly free allowance from Monday, every request sent with `X-Runcrate-Log: off`, refusals read by their `error.code`; past the allowance its free models bill an account that holds credit or a card, which Settings tells a person beside their key. CoArena: three free models named in the registry, 10 requests a minute, 2 at once and $1 a day at list prices. It keeps and may license what it is sent, so nothing chooses it for anybody (`onlyWhenPicked`): not Auto, a suggestion, a fallback, a default nor a guest. A person's own pick covers the work that follows their default model, and the picker says so before the press. Kilo was dropped before the release (owner, 2026-11-23).
- **The providers already here.** OpenRouter and OrcaRouter are told the conversation a request belongs to: its id on a person's own key, a keyed hash of it on the deployment's, nothing for an incognito one. Paid Claude and GPT turns through OrcaRouter ask its prompt cache. Gemini takes `xhigh` and `max` as its own levels, and its limits say the day they were read. Administrators see the deployment's OpenRouter balance. A reply's model line names the model that answered.
- **Clips.** The guide's step clips are recorded at 2× and encoded as paced MP4: larger, beside their words, and opening full size. `npm run keys:record` records a provider's key page with the API key blurred and every kept frame read back by OCR.
- **Help pages at `/docs`:** a quick start, a key page per provider Settings offers, a page per feature, free use and its limits, privacy and the FAQ, in Vietnamese and English, static and script-free. "How?" beside each provider in Settings → Providers opens its page.
- **The Quick start:** step 1 the key, with the suggested provider tagged; step 2 the model picked for it; then short introductions, each with "Read more →". There is no Skip before both. Administrators pick a model for each provider, and CoArena cannot be one.
- **When the chosen model cannot run** (no key for it, no credit, out of requests, its provider failing, or withdrawn), the turn answers on the administrators' free suggestion the account can run, or failing that on Auto: never CoArena, never in an incognito conversation. One line above the reply, adapted to the reason, names the model that answers; the account's model is not written. With nothing to move to, the turn ends with a key card in the chat.
- **Who may spend the shared model keys** (`server/sharedModelKeys.js`). Ordinary accounts now need a model key of their own; the shared model keys are for guests, administrators and paid plans, and tools stay on the deployment's keys. Pictures and project-document indexing spend model keys, so an ordinary account needs its own OpenAI or Google key for them. An account that may not spend the shared keys and holds none of its own is told once (`prefs.sharedKeyNoticeSeen`).
- **Trying it without an account.** A guest is a `users` row with role `guest` and no email or password, made by `POST /api/guest` once Cloudflare Turnstile's token verifies, solved on the deployment's own host for the action "guest". One message, then sign up; at most 40 a day from one address; all guests together a fifth of the deployment's free capacity a day, which follows the shared OpenRouter key's status (10 a day before it buys credit, 200 after). Free models only: never CoArena, and no Gemini Pro. Only a browser without the device note `eph_known` may be a guest. A guest is kept 7 days from its last message, or carried into the account it signs up for or signs in to from the same browser: only what fits, never deleting the account's own conversations. The page loads Turnstile's script only at the first send, and the page policy allows `https://challenges.cloudflare.com` in `script-src` and `frame-src` and nowhere else. Administrators switch guests at Settings → People → Guests.
- **Remembered sign-ins.** A remembered sign-in lasts 30 days from the last visit, renewed at most once a day with the device note renewed for a year, so it no longer runs out on somebody who uses Ephapse every day. A sign-up confirmed in a browser keeps its address there, as a ticked sign-in does.
- **Auto-run is the default mode.** Accounts that never chose a mode move to it; explicit choices are kept. It asks in four cases: under Auto-run, a change to the Google account asks, except in an automation set to Skip; a note, skill, schedule, workflow or bot instruction saved after outside content asks; an address the person did not name, after private data and outside content, asks; and so does a personal detail leaving the app. Rule changes still ask. People who had already chosen Auto-run now see these questions where they saw none. Guests run in Auto-run and cannot change it. The Auto-run hint in the mode menu names the four cases, and the Connectors catalogue's "asks" marks follow the default mode.
- **Names on the boards and on shared skills.** One rule, `publicName`: the display name in full, a username or the email's first half included. A name that is the account's whole email reads "A member", as does everybody who chose to be shown so.
- **Schema 55 and 56,** applied on the first request: a provider's prices for longer prompts and a conversation's refused fold (55); guests, whose `email` and `password_hash` may be empty, and only theirs (56). **Rolling back below 1.36.0:** 1.35.x has no guests. It reads a guest's session cookie as an ordinary account's, with every tool and the shared model keys. Before any rollback, switch guests off (Settings → People → Guests) and delete them with `DELETE FROM users WHERE role = 'guest';`: their conversations and sessions go with them, and their message counts run out by themselves. Never roll back below 1.35.0 (R2).

**Privacy notice privacy-2026-12-02 and terms terms-2026-12-02.** One bump each for the whole release. The notice names Runcrate, and CoArena only when a person picks it, with what CoArena keeps. It says each account's messages go on its own keys and Ephapse's carry only guests', administrators' and paid plans'; the fallback, never in incognito; the conversation identifier OpenRouter and OrcaRouter get; the monthly tidy on the account's own OpenRouter key; guests, Cloudflare Turnstile with its privacy addendum linked, the 7-day guest cookie and the daily keyed hash of an address; `eph_known` lasting a year from the last sign-in or renewal and deciding who may be a guest, remembered sign-ins, and the address kept in local storage; display names in full; and, the only change in the Google section, that only an automation the person set to Skip changes their Google account without asking. The terms cover guests, an account's own model keys, Runcrate and CoArena, and Auto-run as the default. Everyone is asked once to agree to both.

**For the owner.**

1. **Turnstile.** Create the free widget for `ephapse.net` and `www.ephapse.net`, then set `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` on Vercel, Production only, and redeploy. Guest mode stays off without them. The steps: [docs/guests.md](docs/guests.md).
2. **Try a guest in a private window.** If the check fails on the main host while the host is listed in the widget, suspect the page's `Referrer-Policy: no-referrer`: Cloudflare's docs say nothing on how the widget behaves under it, and changing it is the owner's decision. Cloudflare's code for that failure would be `110200` ("Domain not authorized"). The page does not show it, but writes it to the browser's console as "The check that you are a person failed in the browser: 110200": its error callback handles the failure, and Cloudflare's docs say that stops Turnstile's own console warning, so that line is where the code is. Whether the server refused the token instead is in the deployment's logs (docs/guests.md, step 4).
3. **One main host.** `PUBLIC_URL` decides the one host a guest's Turnstile token is accepted from. Pick one of `www.ephapse.net` and `ephapse.net`, and redirect the other to it; otherwise a visitor on the other is told to reload, and reloading never helps.
4. **Runcrate's shared account must hold no credit and no card.** Runcrate bills free models at half price past the weekly allowance when either is there. Sign the account up with GitHub. Where the two new keys go: [docs/provider-keys.md](docs/provider-keys.md).
5. **The live provider check.** Run `node --env-file="<path to .env>" scripts/providers-check.mjs` and make each change it names; what it has not yet confirmed is listed below.
6. **The key clips.** The owner recorded OpenRouter's, OrcaRouter's, Runcrate's and CoArena's on 2026-11-30 with `npm run keys:record`. Google's is the older WebM, since its sign-in refuses a window a script drives. Record one again with `npm run keys:record -- --provider=<id>` when a site changes.
7. **`FREE_MODEL_DAILY` is optional now.** The all-guests limit follows the shared OpenRouter key's status, read by the daily cron: 10 a day before it buys credit, 200 after, at most a day after buying. Set it only to state another figure.
8. **Optional: delete `KILO_API_KEY`** from `.env` and from Vercel. Kilo was dropped, and nothing reads it.
9. **Billing.** The plan cards do not list the shared model keys as a paid benefit, though paid plans may spend them. Billing is still an admin-only preview (`BILLING_MODE=preview`), so the plans were not redesigned for this.
10. **For whoever runs the gate.** The gate's `npm test` step now has 30 minutes; every other step keeps 20 (owner, 2026-12-02).

**Not verified live.** Guests ran against a stand-in for Cloudflare, and the providers against stand-in servers. Runcrate's streamed answers and tool calls were seen live on 2026-11-24, and its `free_tier_card_required` on 2026-11-23. Still to see live:

- **The real Turnstile widget:** `appearance: 'interaction-only'`, `size: 'flexible'`, the page's language, and its error and expiry paths.
- **The page policy with the widget's real sub-resources:** whether `script-src` and `frame-src` for `https://challenges.cloudflare.com` are enough.
- **`hostname` and `action` against real tokens,** as Cloudflare's siteverify answers them.
- **`Referrer-Policy: no-referrer`** with the real widget.
- **The redirect between `ephapse.net` and `www.ephapse.net`.**
- **The carry-over in a real browser,** into a new account and into an existing one.
- **The guest sweep on the deployment's heartbeat.**
- **The shared OpenRouter key's status read by the daily cron** on the real key (`GET /key`), which moves the all-guests limit from 10 to 200.
- **A remembered sign-in renewed in a real browser.**
- **Runcrate's other free-tier refusals,** read from its docs: `free_allowance_used`, `free_tier_paused`, `free_prompt_too_large` and `github_link_required`.
- **The key-making steps in words** for Runcrate and CoArena, still marked "from docs, unconfirmed" in `public/js/provider-facts.js`; the clips show the pages as they were on 2026-11-30.

**Tests.** Every privacy and terms sentence this release adds, the two guides' figures and these notes are pinned in `test/features.test.mjs` beside the code that makes each true. Guests: `test/guests.test.mjs`, and in Chrome `test/ui-guest.test.mjs`, against a stand-in for Cloudflare. Providers: `test/new-providers.test.mjs`, `test/provider-registry.test.mjs` and `test/provider-surfaces.test.mjs` against stand-in servers. The key rule: `test/shared-model-keys.test.mjs`. The clips: `test/clip-pacing.test.mjs` and `test/record-keys.test.mjs`.

## 2026-11-22 — Files kept in their own storage, up to 25 MB (1.35.0)

**What changed for people.** Once the deployment's file storage is set up, a file kept in a conversation can be up to 25 MB (it was 5 MB), files sit in their own storage instead of the database, and files already sent move over by themselves. People have nothing to do. Bigger files still go only to the cloud computer. Until the owner's setup, nothing changes: the limits and the database stay as they were.

**For the owner: Cloudflare R2.** File bytes (`attachments.data`, `attachment_versions.data`) and preview pictures (`attachments.thumb`, `project_files.thumb`) move from Postgres to an R2 bucket. Everything that is queried, searched or rewritten every few seconds stays in Postgres: rows and their metadata, extracted text, vision text, search chunks, skill files, the live screen frame and artifact storage values. The setup is `docs/r2.md`: turn on R2, the bucket `ephapse-files`, a token with Object Read & Write on that bucket only, the CORS rule, the four settings, the live check, then moving and compacting. The bucket's location is Automatic (the owner's choice, 2026-11-22), which places it near where it was created and is fixed from then on: every read the server makes comes from the functions' region, while uploads and downloads in the browser go straight to the bucket. The CORS rule also allows `http://localhost:5173`, a deliberate addition for testing on the owner's own computer, which can be removed later. **Deploy order:** the four settings go on Vercel (Production only) before 1.35.0 reaches production, since the version before ignores them, and without them the privacy notice 1.35.0 asks everyone to agree to would be untrue from its first moment. Preview deployments get none of them, so they keep files in the database, cannot open files kept in R2, and need no CORS entry for their `*.vercel.app` addresses. **No rollback once a file is in R2:** rolling back to 1.34.0 (Vercel Instant Rollback), or unsetting any of the four settings on 1.35.0, makes every file already in R2 fail to open, because 1.34.0 cannot read a row whose bytes are not in it and 1.35.0 without the settings does not reach R2. Fix forward instead. With all four of `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_BUCKET` set, files go to R2. With none, they stay in the database exactly as before. With only some, the log names the missing ones, never a value, and files stay in the database. R2 bills past its free 10 GB, by the owner's choice (2026-11-20); there is no deployment-wide ceiling, and each account's room is unchanged.

- **One blob store** (`server/blobs/`) is the only code that knows where bytes live. The store methods keep handing callers `data` as base64. Every write gets a fresh key, `f/<file>/<uuid>` (a preview adds `-thumb`), so nothing is overwritten in place, and a rewrite hands the old key to its version row. A key names no account: a signed link handed to a share visitor carries its key, and whose file it is, the row says. Every read of a file is limited to the file size limit and pinned to the ETag the store recorded (`If-Match`), so bytes changed after they were checked come back as an error, never as the file. A preview is read limited to 200,000 bytes, without a pin. A batch reads four at a time, with 20 s each.
- **Schema 54:**
  - `blob_key`, `blob_etag`, `thumb_key` and `pending_until`;
  - `blob_trash`, filled by triggers on every delete path, cascades included;
  - the words of a document too large to send whole, kept once (`words`, `words_etag`);
  - seven partial indexes.

  The trash is emptied in the sweep, up to 2,000 keys a run within 20 s, one DELETE per key. A key waits in it at least an hour first, so a row still coming to hold a key (an upload in its 15 minutes, a write whose reply was lost) never loses its object. A key leaves the queue only once R2 confirms it.
- **Uploads go straight from the browser to R2.** `POST /api/attachments/uploads` checks the session, then the 25 MB limit and the room on the size the browser declares. It hands out a link that lasts 300 s. The link signs the type, the disposition and, by default, the size, so R2 refuses a body of any other size; `R2_SIGN_LENGTH=0` leaves the size out if R2 refuses it. `…/uploads/:id/done` asks R2 for the object (HEAD). Its size must be the declared size and at most 25 MB, its type the stored type, and its ETag usable; the row then records that ETag. `done` works out the file's kind and keeps the preview the browser drew. It does not check the room again, because the signed size holds the upload to what was checked. Nothing extracts text at `done`: the words of a file kept back from the model are read the first time it is used, and kept once. Per account:
  - at most 6 uploads in flight;
  - 60 links an hour;
  - an unfinished upload expires after 15 minutes, and one that fails or is cancelled frees its place at once.

  A file over 5 MB, or past 20 MB in one turn, is kept back from the model: it gets the file's words when it has any, and a note naming the tools that open the rest by its id. That keeps provider requests the size they were.
- **Downloads are a redirect.** `GET /api/attachments/:id` answers 302 to a signed link, with `Cache-Control: private, no-store` on the redirect itself. The link is signed at the start of a 300 s window and lasts 600 s (`response-cache-control: private, max-age=300`), so a browser reuses one link within a window. Active content is never shown from R2's address: HTML, XHTML, SVG, any XML, JavaScript and CSS are read by the server and served under the app's own policies, which start from `default-src 'none'` (a page the assistant made runs only in its sandbox, as before). A *download* of one is redirected, stored and forced as `application/octet-stream` with `attachment`, so a large one gets past Vercel's 4.5 MB response limit and nothing runs. Previews are served by the app with a year-long browser cache, and the project shelf links them instead of sending them inline.
- **Reading only what is needed.** A storage failure in any route reaches the person as the storage sentence, with its status, never as "Something went wrong on the server"; a message that is only a paste is saved and said to be saved even when its words cannot be read to name the conversation. The viewer is handed the first megabyte of a long text file, says only its beginning is shown and links to the whole file, so a text preview stays inside Vercel's 4.5 MB answers. A document's pictures are read once for all of them asked for at once, and served from what the instance holds for the copy their address names; an instance holds up to 60 MB of them. A preview of a recording, a video or a picture, a file's list of drafts, its share link and an artifact's storage read no bytes at all. Carrying a shared conversation on asks for the room from the rows, then copies its files one at a time, and a copy that fails leaves nothing behind.
- **Share links and shared conversations** follow the same rules, as the copy stood when the link was made. A visitor's file reads are limited to 600 a minute per address. One address can be a whole school, office or mobile carrier, so the limit is a ceiling for a script. A shared conversation's previews are not counted with the files: they have a ceiling of their own, 3,000 a minute per address, because a room of people opening one long page asks for thousands.
- **The page reads a stored file afresh.** Copying a picture, sketching on one and opening a pasted text fetch the file with `cache: 'no-store'` and draw from a `blob:` address (`public/js/fresh-file.js`). A plain `<img>` asks for the link without CORS, and storage may answer that with no CORS headers, as S3 does; the browser keeps that answer for the link's five-minute window, and a CORS read of the same link from it is refused. Against the stand-in, Chrome did exactly that in `test/ui-files.test.mjs` before this change.
- **The page policy.** The app adds the account's exact R2 address to `img-src`, `media-src`, `connect-src` and `frame-src`, and with no R2 settings its policy is unchanged. `vercel.json`, which cannot read a setting, allows `https://*.r2.cloudflarestorage.com` for every deployment, beside its `*.e2b.app` and `*.vercel.run` entries. This was ruled on 2026-11-22.
- **Recordings.** A recording that outlives its link asks the app for a fresh one and carries on where it was. Once it has loaded again it may ask again, so a long recording paused past two links' ends still comes back. It never asks twice within a minute, so a real error is left on screen.
- **Moving and compacting.** Each heartbeat moves up to 200 MB, or two minutes' worth, of the files still in the database, oldest first. Each copy is checked (size and ETag) before its row's bytes are cleared, and a row rewritten meanwhile is left for next time. `node scripts/storage.js --move` moves everything, and can be stopped and restarted. Once nothing is left, a heartbeat compacts `attachments`, `attachment_versions` and `project_files` once (`VACUUM (FULL, ANALYZE)`), only with 30 s in hand. `--compact` does it by hand. `node scripts/storage.js` reports what is where and the largest tables; there is no admin storage page yet, and the `/admin` dashboard, next on the roadmap, will show it.
- **`db:copy`** copies a file in R2 as its key. It refuses a target with another `R2_BUCKET` (`--from-bucket`). Whenever it copies such rows it prints one line: retire the old deployment, or unset its R2 settings, before deleting files on either side.
- **The live check**, `scripts/r2-check.mjs`, runs 9 steps against the real bucket. It prints "R2 enforces the signed size", "R2 honours response overrides" (type and disposition) and, on its own line, "R2 keeps the download window cache"; a no on the last loses only the reuse. All 9 steps passed against the real bucket on 2026-11-22, with yes on all three lines. The CORS preflights for an upload (PUT) and a download (GET) from `https://www.ephapse.net` answered 204, a read pinned to another ETag got 412, a read bounded below its size was refused, and the clean-up step left nothing behind.
- **Wording.** A file storage could not reach reads "File storage cannot be reached right now. Try again in a moment.", in both languages. Nothing a person or a model reads names R2, Cloudflare or the bucket; `test/confidential.test.mjs` stays green. The privacy policy and these notes name it.

**Privacy notice privacy-2026-11-22.** It names Cloudflare R2 as where files and their preview pictures are kept, says a file over 25 MB is the one that goes straight to the cloud computer (the old sentence said 3 MB), and says the browser sends and fetches files directly with R2. It also says a deleted file leaves file storage at the next clean-up, usually within a day (a very large deletion takes a few days), and that someone who already opened a file can still fetch it for up to 10 minutes after it is deleted or no longer shared. Everyone is asked once to agree, as for earlier changes. The terms and the usage policy keep their versions.

**Not verified live.** All 9 steps of `scripts/r2-check.mjs` passed against the real bucket on 2026-11-22: R2 enforces the signed size: yes; R2 honours response overrides: yes; R2 keeps the download window cache: yes. The rest was tested against a stand-in R2 (`test/helpers/fakeR2.mjs`). Still to see live:

- **A real browser's upload over HTTP/2 or HTTP/3**, sending the signed size: `docs/r2.md` asks for one real upload after deploying, and `R2_SIGN_LENGTH=0` if it fails.
- **`VACUUM` through Supabase's pooler**, which has run only on PGlite.
- **Parse times on Vercel** for large documents, read within a 25 s limit.
- **The CDN-served page:** the page as Vercel's CDN serves it, under `vercel.json`'s policy, showing pictures and files from the bucket.
- **The player's retry on a link that really expires during playback**, proven only on a broken file.
- **The first heartbeat move on real data.**

**Tests.**
- **The stand-in** checks SigV4 and expiry, the signed type and size, response overrides, `If-Match` and CORS preflights.
- **The routes** are tested with R2 and with the database: uploads and their limits, `done`, redirects, risky types, previews, share links and the page policy.
- **The rest:** the store on both backends, every delete path through the trigger, the mover and compaction on PGlite, `db:copy`'s bucket rules and its warning, and the live check run dry.
- **A browser test,** `test/ui-files.test.mjs`, ran in Task 5 against the stand-in under the app's real page policy. It covered a 12 MB PDF uploaded through a signed link, with its tile and preview, the conversation reopened, the download from the store, a PNG drawn through the redirect, and a page the assistant made served by the app. A recording asking again after it reloads is covered by unit tests only (`test/features.test.mjs`). It ran again in the final review's fix round (2026-11-23), adding a stored picture shown through a plain `<img>`, then copied and drawn onto a canvas within its window, and a long text file shown in part with a link to all of it.

## 2026-11-20 — Diagrams that come out right (1.34.0)

**What changed for people.** Diagrams come out tidier and more readable. In a boxes-and-arrows diagram (a flow, an architecture, a pipeline) the assistant gives the boxes and the lines, and Ephapse arranges and draws them: each box has its own place and lines start and end on their boxes. Sequences, timelines, layouts, trees and mind maps are drawn by the assistant from tested recipes, and Ephapse checks the result.

- **Every hand-drawn picture is checked.** Before you see it, Ephapse checks that its lines meet their boxes and that boxes do not overlap. A picture that fails is held back once and the assistant is told what is wrong and asked to draw it again, so you usually get the corrected one straight away; the second try is shown whatever it looks like. If no drawing follows before your turn ends, the held one is shown as it was and its step says "shown as drawn"; while the turn waits on your answer to a question, it stays out of sight. This was run in a real browser against the real server (`test/ui-round.test.mjs`): a turn that finishes, a turn stopped with Stop, a conversation reopened, a turn ended by your next message, a redraw that replaces the held try, and a shared page. A turn that runs out of steps or time, fails, or carries on by itself ends through the same page code but was not run in a browser. A diagram that Ephapse arranges is never held back, an `html` widget is not checked, and a drawing made with no conversation to show it in (an automation, a bot's run) is shown at once.
- **Dark mode and narrow widths.** The drawing recipes are tested in dark mode and at narrow widths: their text stays readable and their colours stand out on light and dark backgrounds alike. The checks run in the test suite; they have not been done on a real phone. The check on each drawing as it is made does not look at its size.
- **Limits.** A diagram has a fixed ceiling on boxes, lines, groups and text length. Past it, the assistant is told which limit it hit and how to fit within it, such as merging some boxes, keeping only the lines that matter, shortening a text or splitting the drawing in two.

## 2026-11-20 — The assistant does not know or name the services behind its tools, and error answers carry no internal codes (1.33.4)

**What happened.** A person asked which tool the assistant searches with. It answered that `web_search` calls Exa and Firecrawl in parallel and merges them, then drew a table of each vendor's parameters and prices. It knew because Ephapse told it: the search result header said "6 results from Exa + Firecrawl, merged — a page more than one engine found ranks higher", a page read the other way was headed "read through Exa", and error texts named the service and quoted its reply. The owner wants the assistant to behave like Claude.ai: it does not know, and never reveals, what runs behind its tools or how they work inside, and it describes what it can do in general words.

**The fix, at the source.** What Ephapse writes for a model — tool descriptions, results, notes, errors, the system prompt, the skills — no longer names the services that run its tools (search, page reading, the cloud computer, mail, maps, reading pictures, model routing) or says how a tool works inside; the exceptions are listed below. Behaviour is unchanged: the same engines, the same merging, the same fallbacks, the same billing and limits. Only the words changed.

- **Search** (`server/search.js` `formatResults`): "N results for \"query\"." and an envelope labelled `web search results`. No engine names, no "merged", no "found by", no "after X failed". A deep search's own summary is "A summary written from these results — check it against the sources above". A search that found nothing keeps the `Tried: …` shape the transcript reads (`public/js/rail.js` `searchFailure`): `web search (no results)` for a real zero, a plain reason with what to do for a failure (`failedBecause`: busy, did not answer in time, unavailable), and "its allowance for this period is used — try again later" when nothing could run. Each engine's failure, with its own words, goes to the server log (`search: an engine failed`). No search set up at all is "Web search is not set up on this server", with the settings to fix it in the log.
- **Pages** (`web_fetch`): a page that refused this server and was read by Exa or Firecrawl is headed "(… returned HTTP 403, so it was read another way)".
- **Code, papers, law, site pages** (`code_context`, `research_index`, `site_pages`): sources are the site and the kind ("github.com · issue"), not the index that found them. Result headers say "N found". A standing-aside says "not available right now", and "its allowance for this period is used, so try again later" when that is why.
- **Places** (`place_lookup`): "the map" instead of OpenStreetMap, Overpass, Nominatim and OSRM. No link to the map service in the model's text (the map widget, with its "© OpenStreetMap" credit, is unchanged). The service's reason for not answering goes to the log.
- **Cloud computer** (`sandbox_run`, `cloud_browser`, MCP stdio servers): busy, not available until next month, not answering, could not be started — never E2B, Vercel, OIDC, `E2B_API_KEY` or the platform's own error. A platform error class that is not a reason to move (a `SandboxError`, a `TemplateError`) is logged and said plainly; this app's own sentences pass as they are.
- **Mail** (`send_email`): "Sending email is not set up on this deployment" with the variables in the log, not in the model's text. A refusal is "the mail service refused it", or "the mail server refused the address" when it said the address does not exist. The Message-ID and the server's reply are no longer in the result: they named the mailbox and the service. `email.js` still logs them.
- **Pictures** (`generate_image`): the image service's error and refusal are not passed on. The missing-key sentence still names Settings → Providers → Google Gemini, because the person has to add that key.
- **One helper for the class**: `server/tools/plainFailure.js` turns a service's failure into a sentence that says what to do, and logs the original. It tells apart what the model must act on: the person's own key refused ("the key in Settings → Providers → Google Gemini was refused; ask the user to check it"), a request refused as asked ("check the description and the aspect ratio", "check the address and include_paths"), a day's or a period's allowance used (no retry offered), busy, too slow, and anything else. Its `modelFailure` does the same for a model called inside a tool: extract's reader, a sub-agent of `run_parallel`, deep research's debate ("the free allowance for this month is used; the user can add their own key in Settings → Providers", "this model needs the user's own key"). What a person's own failed turn shows them is unchanged.
- **Market data** (`market_data`, `convert_units`): a source that failed on the way is no longer told to the model — not its setting, its relay, its allowance, its socket or HTTP code, nor that another source answered instead. The source that answered is still cited. With no answer, the line says whether no source has the data (check the symbol, the market or the dates) or to try again later.
- **Reading pictures** for a model that cannot see: the note says "Read from the picture; the text may contain mistakes", not which model was borrowed to read it or which OCR engine; when nothing could read it, one plain sentence, with the providers' own words in the log. The transcript still hides both the old `[Read by …]` notes and the new one.
- **Smaller words**: a temporary cloud computer is called that, not a stand-in; a broken stdio MCP server's line in the prompt names no setting; the reason a failed search shows in the transcript is the reason alone, with the instruction for the model before it.
- **Descriptions**: `place_lookup`, `image_search`, `site_pages`, `research_index`, `deep_research` and `update_plan` no longer name a service, an allowance, an index size or the inside of the research debate.
- **System prompt**: a four-line section, "What is behind your tools": no details of the services behind the tools, so none guessed or named; no tool names, parameters, result formats, inner workings, internal limits, what the services behind the tools cost, keys or how Ephapse is built — the person's own caps and plan prices stay theirs to ask about; abilities in general words; for those details, the privacy policy (`/privacy.html`), `/terms.html` and `/about.html`. About 166 tokens on every step (664 characters, the catalogue's own measure of 4 characters a token). The citation example names Wikipedia rather than a model router. `PROMPT_STAMP` is `2b471642c5ae`; the scripted eval passes 18 of 18.

**What still names a service, on purpose.** The model the person picked, and the provider of a key the person added (Settings → Providers). Google products, GitHub, Notion, Slack, Supadata and MCP servers the person connects. Third-party content: titles, snippets, addresses and page text are passed on exactly as returned, even when they say Exa or Firecrawl. Data sources a result cites as a source (Wikipedia, arXiv, Crossref, USGS, the market data sources). `public/privacy.html` still lists who processes data.

**Error answers carry no internal codes.** A security review of 1.33.3 found `/api/login` answering a database failure with the database's own code, `"57P01"` or `"ECONNREFUSED"`, which told anyone the server runs Postgres and how it failed. `clientCode` (`server/util/clientError.js`) passes on only a code from the route's own list: `totp_required`, `email_unconfirmed` and `rate_limited` for sign-in, and `email_unconfirmed`, `email_pending` and `rate_limited` for sign-up, which now uses the same helper. Every other route that sends a `code` sends only one of this app's own (`storage_full`, a bot's), guarded by its class.

**Tests.** `test/confidential.test.mjs` reads the whole catalogue (deferred tools and a bot's included), the system prompt with every section on for an English and a Vietnamese account, every built-in skill, and drives the real tools through `executeTool` against stubbed providers: search with both engines, one failing, all failing and rate limited, an allowance used, nothing set up; a refused and a script-only page; code context; research papers, law and a failing index; site pages refused and not set up; deep research, including what its own models are given; places found, nearby, a route, the place search down, the service refusing; image errors; the cloud computer and the cloud browser failing six ways; mail not set up, refused and accepted. Third-party fields name Exa and Firecrawl on purpose and must arrive untouched. Red before the change: 69 of 145 checks failed; after it, 145 of 145 pass. Fix round 1 made it a guard for the class: brands are matched in every case and inside identifiers (`firecrawl_scrape`, `searchExa`, `EXA_API_KEY`) but not as English words ("resend the list"); tool names, parameter keys and values and the deferred index are read; market data, reading pictures (look_at, read_file, attachments), extract, `run_parallel`, deep research's debate, the cloud computer's note, `load_tools` and the broken-server prompt line are driven; and every sentence written in `server/**` is read statically, outside an allow-list where each file or sentence says why. That suite was red on 39 of 217 checks before the round's fixes, and passes 217 of 217 after. `test/http.test.mjs` stubs a Postgres `57P01` and an `ECONNREFUSED` on `/api/login` and `/api/register`: no code in the answer, the plain sentence shown (red on the old `/api/login` line: two checks).

## 2026-11-19 — Mail sends when the sender is written as `Name <address>` in any setting, and signing up again leads back to the code (1.33.3)

**What happened.** Confirmation codes stopped arriving on www.ephapse.net. Resend refused every message with a 422 `validation_error`, "Invalid `from` field", because the request's sender was `"Ephapse" <Ephapse <support@ephapse.net>>`. `GMAIL_USER` held `Ephapse <support@ephapse.net>`, `EMAIL_FROM` was not set for Production, and only `EMAIL_FROM` was read as `Name <address>`. The login fallback was taken as a bare address and wrapped a second time.

**The fix.** `server/email.js` now reads every source of the sender with one parser, `parseMailbox`. The sources are tried in order: `EMAIL_FROM`, then the SMTP login (`SMTP_USER` with `SMTP_HOST`, otherwise `GMAIL_USER`), then Resend's test sender `onboarding@resend.dev`. Each may be written as `addr@x`, `Name <addr@x>` or `"Name" <addr@x>`, with spaces around it or quotes around the whole value. The parser returns a bare address that has passed a check: one `@`, no spaces, brackets, quotes or line breaks, a dot in the domain, at most 254 characters.

- A value that is not one usable address is skipped for the next source. The log gets one warning per instance that names the variable, never its value. Mail goes out from the next source instead of every message failing.
- The From line is always `"Name" <bare address>`, so one address can no longer sit inside another.
- When `GMAIL_USER` carries a name, Gmail's login uses the bare address. An SMTP login that is a user name (SendGrid's `apikey`) is kept as the login and never used as the sender.
- The address check also sees the bare address: Settings → System → Address safety, and `npm run domain:check`. The CLI used to read `EMAIL_FROM` raw, so `Name <you@example.com>` would have checked the domain `example.com>`.

**Owner step (Vercel, a few minutes).** Go to Settings → Environment Variables. Set `EMAIL_FROM` = `Ephapse <support@ephapse.net>` for **Production**, not only Preview or Development. If mail goes through Resend, remove `GMAIL_USER` and `GMAIL_APP_PASSWORD`. While both are set, the event-theme mail still goes through Gmail (`smtp.gmail.com`), which works only if `support@ephapse.net` is a real Google mailbox with that App Password. Then redeploy, because a changed variable reaches only the deployments built after it. Until the owner does this step, this release reads `support@ephapse.net` out of `GMAIL_USER`, so Resend is sent a valid sender.

**Node 22, and one install script fewer.** `engines.node` is now `22.x` instead of `>=20`. Vercel's build warned that `>=20` would move to the next major on its own. 22 is what `.nvmrc`, CI and the tests run on. The lockfile's root entry says the same, and the computer installers (`public/setup.sh`, `public/setup.ps1`) now ask for Node 22 or newer instead of 20. `tesseract.js` joins `allowScripts` as denied, because its only install script is `opencollective-postinstall || true`, a donation message.

**Two build warnings that are not ours.**

- `npm warn deprecated node-domexception` comes from Google's SDK: `@google/genai` → `google-auth-library` → `gaxios` 7 → `node-fetch` 3 → `fetch-blob` → `node-domexception`. It goes away when Google's packages move off `node-fetch`.
- The `cache-dir` npm config warning comes from Vercel's build machine. Nothing in this repository sets it: there is no `.npmrc`.

**Tests.** `test/email.test.mjs` replays the incident end to end through Resend with `fetch` stubbed. It checks every accepted way of writing `EMAIL_FROM`, `GMAIL_USER` with a name and the login it gives, and `SMTP_USER` both with a name and as a user name. It checks that eight broken values fall back with exactly one warning that never prints the value, and that the domain check reads `ephapse.net`. A hundred hostile combinations of both settings never give a header with one address inside another. `test/deploy.test.mjs` pins `engines.node` to `.nvmrc`'s major and the denied `tesseract.js` script.

**Signing up again with an address waiting for its code.** The owner hit this live: the confirmation mail never came because of the sender bug above, they left the code screen, and signing up again with the same email said only "That email is already registered." That was a dead end for 24 hours, until the unconfirmed address is released.

- **With the password chosen the first time**, signing up again now works exactly like signing in to that account. A fresh code goes out and the page shows the code box for that email at once, with the same `email_unconfirmed` answer sign-in gives. Nothing new is made, and the stored password, name and username stay as they were.
- **With another password**, the answer is `email_pending`: "That email is waiting to be confirmed. Sign in with the password you chose to get a new code, or use Forgot password." Below it are two buttons. **Sign in** switches to signing in with the email filled in and the password box emptied. **Forgot password** opens the reset with the email filled in. Both are reachable by keyboard, in Vietnamese and English. The pending account's credentials are never replaced, because that would let anyone take over a sign-up that is waiting for its code.
- **What this answer reveals.** "Already registered" told anyone who typed an address that it had an account. `email_pending` also tells them that the account has not confirmed its email, so it was signed up within the last day and is still waiting for its code. It says nothing about the name, the username or the password. A wrong password here is written to the account's security record as a failed sign-in, as `/api/login` writes one.
- A confirmed account still gets "That email is already registered.", whichever password is typed. An address unconfirmed for over a day is released as before.
- **Limits:** this path checks the password and can send a code. It therefore counts against the same limits as signing in and as asking for a new code, in the same buckets `/api/login` and `/api/register/resend` use, on top of sign-up's own limit. Ten wrong sign-ins from an address stop that address's sign-up guesses at the account with a 429.
- **Every confirmation code is now counted.** Signing in to an account still waiting for its code has always sent a fresh one, and nothing limited how often. That code, and the one signing up again sends, now count against the "Send a new code" limit: five an hour per address and account, twenty an hour for the account from everywhere. Past it, the code box still opens, but no code is sent and the page says so ("No new code was sent, because too many were asked for: enter the last code we sent, or ask for a new one later."), instead of also saying a code was sent.
- The functions behind signing in and signing up refuse to run without a rate-limit meter, so a new caller cannot send codes or check passwords unmetered by leaving it out.

Tests: `test/http.test.mjs` covers:

- all three cases, and that nothing changes;
- the Vietnamese messages;
- the failed-sign-in record;
- the sign-in and the account-wide code ceilings;
- a suspended account waiting for its code (refused as suspended, no code, no cookie);
- the missing meter.

`test/ui.test.mjs` drives the page:

- the message and its two buttons, Tab order and focus;
- each button's destination with the email carried over;
- the code box from signing up again;
- the code box past the code limit, with no "we sent a code";
- Vietnamese on a 360px phone, and contrast in light and dark.

`test/domain-check.test.mjs` runs `npm run domain:check` offline. It now reads the sender through the app's own `senderMailbox()`, in the app's own order (`SMTP_USER` with `SMTP_HOST`, `GMAIL_USER` only with `GMAIL_APP_PASSWORD`), and names a setting it skipped as unusable without printing its value. `npm start`'s launcher asks for Node 22 too (`scripts/launch.js`).

**Not verified live:** a real send through Resend from `support@ephapse.net`, which needs the domain verified at Resend, and the next Vercel build's warnings.

## 2026-11-18 — A page that cannot start says so, never a black screen (1.33.2)

**What happened.** After the 1.33.1 deploy the owner's browser ran the new page with the old `app.js`, which looked for the removed "What is Ephapse?" button, threw, and left both the sign-in screen and the app hidden: a black screen, until a hard reload. Measured live the same day: `www.ephapse.net` goes through Cloudflare, whose Browser Cache TTL answers `/js/*` and `/css/*` with `public, max-age=14400, must-revalidate`, overriding the `max-age=0` Vercel sends, while the HTML is not cached. So for four hours after any deploy a returning browser can pair the new page with old scripts. There is no build step and no hashed file names to make that impossible.

**The safety net.** `public/js/boot-watch.js`, a small classic script loaded right after `lang-boot.js` and before the app module. If no screen has appeared 1.5 seconds after an uncaught error from one of the site's own scripts, or 12 seconds after the page was parsed (that clock starts once the module graph has loaded, so a slow phone connection is not counted), it shows a notice in the page's language: "Ephapse was just updated", why, and a "Load the new version" button with focus on it. The button fetches again, past the browser's cache, every script and stylesheet the page loaded, the whole module graph included, waits at most 8 seconds, then reloads once. It never reloads by itself. Pressed and failing again within a minute, the notice says "Still not working — press Ctrl+Shift+R (Mac: ⌘+Shift+R)." and still offers the button. If the app starts late after all, the notice takes itself away.

- "Started" is read from the page alone: the sign-in screen (`#gate`: signed out, a first run's setup, a reset or confirmation link, sign-up with its consent tick) or the app (`#app`: signed in, the documents banner included) becoming visible. So a working app of any version, older or newer, never sees the notice. The app's own failure page, the red message `boot().catch` puts in place of the page, also counts: the watchdog does not talk over a message that names the real error.
- The notice styles itself through element style properties, so a stale or missing `app.css` cannot break it, and carries its own Vietnamese and English words, because `i18n.js` may be one of the stale files. No inline script, no change to the Content-Security-Policy. One `console.warn` names the error, never an address's query string.

**Owner step (free, a minute).** In the Cloudflare dashboard for ephapse.net: Caching → Configuration → Browser Cache TTL → "Respect Existing Headers", then Caching → Configuration → Purge Everything. Or set the site's DNS records to "DNS only" (grey cloud), as `docs/domain-security.md` already advised. Either way browsers go back to asking each time (`max-age=0` with an ETag, a cheap 304), and the notice should never be needed. Check with `curl -sI https://www.ephapse.net/js/app.js`: `cache-control` should no longer say `max-age=14400`. `docs/domain-security.md` has the same steps.

**Tests.** `test/ui.test.mjs` replays the incident through a local front that tells the browser to keep `/js/*` and `/css/*` for four hours: a plain reload stays broken, the button asks for every file again with `cache-control: no-cache`, and the page starts. It also checks that no notice appears on a normal start, on a signed-in start, on the app's own failure page or for a slow `app.js`, and the late start, the second failure, the Vietnamese words, the alertdialog and its focus, contrast in light and dark, a 360px phone, and a hostile stylesheet.

**Not verified live:** the notice on `www.ephapse.net` behind Cloudflare, and Safari and Firefox (the tests drive Chrome).

## 2026-11-18 — Google on free review: Gmail sends, Drive opens the files you pick (1.33.1)

**Gmail can now only send.** The assistant sends an email from your Gmail when you ask (shown to you first by default), and can no longer search, read, draft, label or delete mail; asking for any of those gets a sentence saying it can only send. Ephapse asks Google for `gmail.send` instead of `gmail.modify`.

**Drive opens the files you pick.** "Add from Google Drive" in the + menu opens Google's own Picker straight away, with no search panel: choose one or more files (as many as the message still has room for) and each lands beside the message box as before, marked as from Drive. Cancelling attaches nothing. Ephapse asks for `drive.file` instead of the whole Drive, so the assistant's Drive tool sees only the files picked there and the ones Ephapse created. The whole-Drive search (`GET /api/connectors/google/drive`) is gone; `GET /api/connectors/google/picker` mints, for each opening, a token that reaches nothing but `drive.file`, never stored and never cached. The token is asked for before anything is loaded from Google, so a deployment without the Picker set up, or an account without Drive, never contacts Google from the page.

**Why.** Restricted scopes need a paid yearly security assessment; with only sensitive and non-sensitive scopes, Google's verification is free (owner, 2026-11-18). `docs/google.md` now has the scopes table, the list to paste under Data Access, the Picker setup, a ready-to-paste justification for each sensitive scope with the Limited Use commitment, and the demo-video shot list.

**People connected before this release.** Their connection keeps working until it ends: the older, wider grants count as covering the new scopes, and Gmail only sends either way. Reconnecting gives the narrower access, but only after disconnecting: Ephapse asks Google to include earlier grants, so connecting again on top of an old connection keeps the old scopes. To narrow it, disconnect every Google product in use in Settings → Connectors (the last one revokes the grant at Google), then connect again. Drive users from before must do this before the Drive picker works for them: their old grant never held `drive.file` as such, so Google can refuse the Picker's token, which shows as "Reconnect Google". Until then the Drive tool can still see their whole Drive.

**Owner steps.** In order, as the 1.33.1 owner checklist at the top of `docs/google.md` lists them, all free. Make `support@ephapse.net` receive mail (for example Cloudflare Email Routing or ImprovMX forwarding to your own mailbox), since it is now the only contact address on the public pages, and send it a test mail. Enable the Google Picker API, and create a browser API key restricted to the websites `https://www.ephapse.net/*` and `https://docs.google.com/*` and to the Google Picker API only. Set `GOOGLE_PICKER_API_KEY` and the project number as `GOOGLE_PROJECT_NUMBER` on Vercel. Replace the scopes under Google Auth Platform → Data Access. Do the first Picker test, then make one ordinary picture with the real key. Set the Branding page's Application home page to `https://www.ephapse.net/about.html` and choose "I have fixed the issues" with the guide's note. Then Publish app and submit for verification. Until both variables are set, "Add from Google Drive" says it is not set up here.

**Privacy notice privacy-2026-11-18.** It lists `gmail.send` and `drive.file`, says the browser now loads Google's picker straight from Google and receives a short-lived Drive-only token for it, and says how an older connection narrows. Asked once, by the banner, as the notice itself promises for any change. The terms and the usage policy keep their versions: only their contact address changed, in a dated line; the usage policy also gains a dated clarification of the NCII ban (below).

**A new public contact address.** The legal pages and the data-transfer assessment write to support@ephapse.net instead of a personal address. A scan test fails if that personal address comes back into any tracked file.

**Content-Security-Policy.** `https://apis.google.com` in script-src and `https://docs.google.com` in frame-src, identical in `server/securityHeaders.js` and `vercel.json`. Opening the Picker in Playwright's full Chromium against Google's real loader, at desktop and phone size, recorded no violation, so nothing else was added.

**When Google's Picker itself fails** (a refused key, a site the key does not allow), it closes, the person is told it could not open, and DevTools has a `Google Drive picker failed` warning with what Google said. A loader that never answers is given up after 20 seconds. With the tray already full, the Picker is not opened and the upload's own limit is said.

**A public home page, and no sexual imagery (Google's branding review).** Google's branding review asked for a home page that says what the app is, and for proof that it does not use Google APIs for AI NCII (AI-generated non-consensual intimate imagery). `/` showed only a sign-in card that needs JavaScript. `public/about.html` is a static page with no script, English first and then Vietnamese. It says what Ephapse is, what it does with each Google product (Gmail only sends; Drive only the files picked or created), the Limited Use statement in the privacy policy's own words, and that sexual, nude or intimate pictures are not allowed. The sign-in card's "What is Ephapse?" is now a link to it, and the hidden paragraph and its toggle are gone. `generate_image`, which makes pictures through Google's Gemini API, checks every picture request for sexual or nude wording, in English and Vietnamese, and refuses a match before any picture is asked of Google (`server/imageSafety.js`, whole words and phrases, accented exactly or not at all). It is a check of the words, not a guarantee: plain wording outside the list goes to Google, where Gemini's filter stands behind it, and the pages say so. When Google itself blocks a request on safety grounds, the model hears the same Usage Policy refusal with "do not try again", not Google's words. The tool takes only a text description, so it cannot take in an existing photo, let alone change or "undress" one. The check is strict on purpose: a few innocent phrasings ("nude heels", "population by age and sex") are refused too and can be reworded. Every request that does go asks Gemini for `sexually_explicit` at `block_low_and_above`. The tool's description tells the model to refuse such asks without calling it. The Usage Policy gains a line banning sexual, nude or intimate images, video or audio of a real person without consent, deepfakes included. It is a clarification, said in a dated line, so `usage-2026-10-26` stays and nobody is asked again. `docs/google.md` says to set the Application home page to `https://www.ephapse.net/about.html`, and has the note to paste for Google.

**Not verified live:** whether Google narrows the scope on a refresh (the owner's first Picker test shows it; a "Reconnect Google" or "did not confirm" refusal means it did not), the Picker with a real key, and attaching a picked file through the stored grant. The Gemini safety setting is sent in the shape Google's docs and the installed SDK give (`safety_settings`), but has not been run against a real key.

## 2026-11-17 — Synapsez is now Ephapse (1.33.0)

**The product is renamed, at its own domain.** Synapsez is now Ephapse, at https://www.ephapse.net. The name changes everywhere it is seen: the pages, the legal pages, the emails and receipts, the documents the assistant writes, the prompts, the README and these notes. Nothing else changed.

**What people will notice once.** Settings kept in the browser on a device (the scene, drafts, the skills view) start fresh. Webhooks are signed and delivered with `X-Ephapse-Timestamp`, `X-Ephapse-Signature` and `X-Ephapse-Delivery`, and the old `X-Synapsez-*` headers are no longer read. Exports are named `ephapse-export-…json` and `ephapse-bots-…json` (format `ephapse-export`, `ephapse-bots/1`); a file saved under the old names still imports. The TOTP issuer is Ephapse; an authenticator entry already set up keeps its old label, which changes nothing. The cloud computer template is `ephapse-computer`, and sandboxes are tagged `app: ephapse`.

**Deploy order.** Rebuild the template as `ephapse-computer` (`npm run e2b:template`) before deploying. The machine's version is raised (`BASE_VERSION` 3), so once the new template is there each account's cloud computer is moved to a new machine on its next use, with its home folder carried across (the existing move, all or nothing, tried again later if it fails). Until the template is rebuilt, new machines are made from E2B's basic template, and an existing machine keeps being used but its cloud browser and MCP checks stop answering, because the names inside it changed. The short internal name used inside the machine (its folders, service key header, environment names and machine names) and in two cookies is renamed too, so remembered devices and shared-link sessions reset once.

**Telemetry.** The model-call span attribute `ephapse.key` replaces the old attribute of the same shape; a dashboard that filters on the old name needs updating.

**What deliberately keeps the old name.** Three strings that derive a key or a signature (the masking key, its local fallback and the image-link fallback), because changing them would orphan every pseudonym and void every signed link; the reserved username `synapsez` (`ephapse` is reserved too); the repository address, until the repository is renamed; and this paragraph, the mascot notice and the one rename line on each legal page, which say what the name was.

**The legal pages are not re-accepted.** Their text carries the new name and one line saying the name changed; their version ids are unchanged, so nobody is asked to agree again.

**The guide's provider videos lose their caption.** The line under each key-step video ("the real page, recorded in November 2026 ...") is gone, as redundant; the video keeps its accessible name.

**A scan keeps it that way.** A test reads every tracked text file and fails on the old name anywhere but the places listed above.

**Not verified live:** the new domain's DNS and certificate, Google sign-in on the new address, the SePay webhook and the E2B template under its new name; each needs the owner's step.

## 2026-11-17 — Every plan gets the free share (1.32.0)

**The Free plan keeps its free share, even with a balance.** Each month's free searches and cloud computer time are used first, then the balance; topping up no longer takes them away.

**A paid plan gets the larger of the free share and its own amount.** Plus is 150 searches and 4 h, Pro 250 and 6 h, Max 450 and 12 h; where the month's free share is larger, that is what the plan has. The order is the plan's included month, then the free share, then the balance, and the paid key is always the last one used. The share is used only while that service's free keys have room: when they run dry, a paying account's call is charged to its balance (not refused just because the free keys ran out, as long as the balance can cover it), and its searches go to the metered engines on the owner's paid key rather than to Google or DuckDuckGo, when a paid search key is set. A search the free share paid for is held to the metered engines ahead of the first free one in the chain (Exa and Firecrawl by default); if one of them stands aside and a free engine answers, the search is held again on the balance. With the ceilings lifted (`FREE_TIER_ONLY` off) there is no share step and billing works as before.

**What paid plans are owed is set aside first.** It is taken out of the free capacity before the even split, so the free keys are never promised twice.

**The plans sheet shows the real figures.** The Free card shows the viewer's own free share this month (and leaves out the computer line when that share is 0 or unknown); each paid card shows the larger figure with "(the free share included)".

**The Usage card shows what the meter allows a paid account.** A Plus account whose share is 400 and that has used 150 included and 250 from the share sees "Searches this month (the free share included): 400 / 400", not 250 of 400; the same for the cloud computer. When the free keys are dry, a billable account is told its next searches are charged to its balance.

**Smaller fixes.** An Exa read past the free allowance goes on the paid key when the call is charged; a charged Firecrawl read whose free share is spent goes on the paid key; a plan anchored mid-month gets the whole share when it reaches it; a paid plan at least as large as the share no longer reads its share counters on every search; SVGs from Inkscape (prefixed attributes) and `xml:space` are drawn.

**Not verified live:** the new Vietnamese text, and the share step (the free share, the fallback to the balance and the paid keys) against real keys.

## 2026-11-17 — SVG drawings open as pictures, and copy as pictures (1.31.2)

**SVG files are drawn.** The viewer answered "nothing to preview" for every SVG because the server filed it as a binary; it now hands the viewer the markup, and the browser repairs it (no `xmlns`, an HTML entity, a bare `&`, an unclosed tag), strips scripts, `foreignObject`, `on*` attributes and outside links, and draws it. The Files shelf card uses the same repair, and shows the code icon rather than a broken picture when the markup is no drawing.

**Copy copies the picture.** For an SVG, Copy (on the Code tab too) puts a PNG on the clipboard, drawn on white at up to 2400 pixels across; Download still gives the `.svg`.

**Markdown cards show their opening lines.** A file handed over from the cloud computer has no stored source, so its card had no peek; it is now read from the start of the file's contents (never sent to the browser as raw bytes).

## 2026-11-17 — Exa keys from other accounts are let in (1.31.1)

**A new Exa key is checked where it will be used.** Adding a key from another Exa account — each account its own team — was refused with "Exa refused this key." because the check asked Exa's Websets API, which answered 401 INVALID_API_KEY for a key that Exa's search takes (the owner's live report, 2026-11-17). Now a 401 from Websets is asked again, once, of `POST /search` with an empty body: Exa checks the key before the request, so an unknown key is still 401 (refused) and a known one is told the request is incomplete (let in). Search down or out of reach is "try again", never a refusal.

## 2026-11-17 — A leaner Users page, the guide, keys one at a time, compaction by size (1.31.0)

**The Users page** keeps the 10 people who used the most tokens this month; "See all" opens a full-screen list, 20 to a page, with ← and → (also from the keyboard). Recommended models save as soon as one is picked, and the explanatory notes are gone.

**The getting-started guide** has 7 steps, with a new "Automations & Bot" step, and its tabs scroll sideways. The key step plays real recordings of getting a key at OpenRouter, Google AI Studio and OrcaRouter. Keys go in one at a time and are checked as they are pasted; one key matches one account, and Google's newer `AQ.` keys are accepted.

**Compaction keeps recent turns by size**: 10% of the model's window, at least 4,000 tokens, instead of a count of turns. The "Compacting the conversation…" line shows a live percentage. Before it summarises, old tool output is cleared from what is sent, starting at 60% full and keeping the newest results; a cleared result says whether to read it again or that the step already ran, and the switch for auto-compact turns this off too.

**Billing (still an administrators' preview).** Checkout is "Configure your plan": monthly or yearly, billing information on the page (with an optional business name and another name for the invoice), and a consent box that must be ticked before subscribing and clears whenever the amount changes. The renewal box and the consent promise a renewal only when auto-renew is on; otherwise they give the end date. A VAT line shows only when `BILLING_TAX_RATE` is set. Yearly plans are Plus 50, Pro 80 and Max 150 USD (17% less than twelve months); monthly prices do not change. The rate comes from Frankfurter, then Vietcombank, then Exchange Rate API, read once a day around 06:00 Vietnam time, and the "Rates By Exchange Rate API" link shows only on a day that source is the one in use. There is no locked-rate line in checkout.

**A pending order is not lost by closing its QR.** Upgrade plan, the plans sheet, Settings → Billing ("Đơn đang chờ thanh toán", "Xem mã QR") and Add credits reopen the same QR, with the clock still running, until the order is paid, cancelled or expires. "Cancel this order" asks first, in the app. Money that arrives late is still added to the balance. A renewal order is reopened through "Renew now", not through the card.

**Smaller.** The Team tab says it is coming soon and offers "Tell me when it opens"; administrators see how many pressed it. Settings → Usage shows the free shares as bars. The earlier-steps chevron in the progress panel shows on hover or focus, and folding slides. Payment codes never start with 0, to match SePay's filter of `SZ` plus 10 digits.

**Not verified live:** the new Vietnamese text, and the guide's recordings and key checks against the real providers.

## 2026-11-15 — Billing, as an administrators' preview (1.30.0)

**Billing is built and switched on for administrators only.** To everyone else billing itself (plans, the balance, charges) stays hidden: every billing route answers `404` and nobody is charged until the owner switches `BILLING_MODE` to `live` (unset or unknown means `preview`). An administrator is counted only once they hold a plan or a balance, and even then a call is never refused: when nothing could be held it goes ahead as before and a "would refuse" counter goes up.

**What does apply to every account from this release:** an account with no plan may keep 0.5 GB of files (administrators are exempt; nothing stored is deleted, a new file is refused past it). The Vercel stand-in cloud computer, used when E2B is unavailable, is not started past 4.5 CPU-hours a month for the whole deployment: each start counts 20 minutes of 2 vCPUs, so that is about 6 sessions a month for everyone together. And each person's free share of metered searches and cloud computer time is worked out monthly instead of daily; in this first month everyone's share is prorated from the day they first use it.

**Plans** Plus, Pro and Max at 5, 8 and 15 USD a month (57, 91 and 171 a year), charged in đồng at the day's rate and paid by bank transfer through SePay. Allowances are a month's, usable on any day; there are no daily limits. Past them, or with no plan, a balance pays at prices anchored to 25,656 đ/USD that follow the rate: 400đ a search, 5,000đ an hour of cloud computer, 1,000đ per GB-month. The Billing tab, PDF receipts, promo codes and the administrators' Billing card come with it; SePay e-invoices are built and off.

**Free shares worked out monthly** from the free keys' real capacity (divided by the people counted this UTC month or last), with a fifth held back for people who start late.

**Not verified live:** the SePay webhook, its transaction list, a real QR and transfer, concurrency on real Postgres, and the new Vietnamese text. The README's Billing section lists them and the variables to set.

## 2026-11-13 — Every search service keeps spare keys (1.29.0)

**Exa, Tavily and Firecrawl take up to 10 keys each**, added by the deployment's owner in Settings → People → Free allowances, in the Administration group (the `*_API_KEY` variable stays key 1, and is one of the 10). A service's allowance is the sum of its keys, counted at once when one is added or removed. A key that is spent, refused or rate-limited hands over to the next; a slow provider (a timeout) is not retried on another key — the search moves to the next engine. Tavily and Firecrawl show each key's plan and use as the provider reports it. Brave and E2B still hold one key.

**A paid key, chosen by the owner**: one per service, used only after every free key is full and only for charged calls (nothing is charged yet), with an optional monthly cap.

**Firecrawl's allowance follows the plan its key is on** (Hobby: 5,000 credits); the shares are 60% / 35% / 5% of the summed capacity of all Firecrawl keys. `FIRECRAWL_FREE_CREDITS` becomes each key's fallback until Firecrawl reports the key's plan; the share variables still fix a share outright. A key out of credits still answers the free paper and law indexes. Two keys of the same Firecrawl team share credits, so the page warns when it sees that. The page also says when Tavily ran above 80% two months running.

## 2026-11-12 — The old key envelope retired by the deployment itself; the tidy keeps to your sharing choice (1.28.2)

**Every stored credential moved off the v1 envelope, by the deployment** (owner, 2026-11-12: "bạn làm full giúp tôi"). `npm run secrets:reseal` needs the deployment's database and key on the machine that runs it; the deployment has both, so its sweep does it (`server/secretsCutover.js`): every credential sealed again under the key that seals now (compare-and-set), then counted; when two counts at least an hour apart are both clean — nothing left to seal again, nothing that will not open — v1 is refused from then on. The flag lives in the database and every instance reads it (no environment variable to change). Settings → Admin → Free tier says where it stands, in counts only; the owner can let v1 in again (the automatic move then holds until they refuse it), recorded in the security log. `ENCRYPTION_REFUSE_V1` still refuses v1 on its own.

**The monthly tidy keeps to what you chose to share.** With strict provider privacy ("not shared"), the tidy asks for it outright — only providers that neither keep nor train on what is sent — and goes only by OpenRouter, the route where that is enforced; with no such route it does not run. With personal details hidden, the notes are hidden before they go. Said beside the switch in Settings → Memory.

**Privacy notice privacy-2026-11-12**: memory records where each note came from and keeps the versions the assistant replaced (90 days at most); the optional monthly tidy and where it may send notes; indexed documents in Your data. Asked once, by the banner.

## 2026-11-12 — A long answer carries on by itself (1.28.1)

**A turn that reaches the end of the time one function may run carries on by itself** (owner, 2026-11-12: "tự động tiếp tục full hết", the same for free and paid models). 1.27.0 made such a turn stop cleanly between steps rather than be cut off, with a Continue button — and so ended the browser's own reconnect loop, which used to carry a long turn on without asking. Now the stop says it is carrying on: the browser asks again at once, the same run, nothing to press; with the browser closed, the server asks itself for the next part (`server/turnContinue.js`, the internal route `/api/internal/turns/continue` on `CRON_SECRET`, as group rounds do), waiting a moment first and standing down if a browser has taken the conversation up again — never both. It ends where a turn ends: finished, stopped, out of credit or free quota, at the account's step limit or the shared key's token limit, and after 40 carries-on from one message (about three hours), as a guard against a loop.

**"Waiting for … to start", measured** (2026-11-12, the same model, `deepseek/deepseek-v4.1-flash-1017`, from this machine): OrcaRouter took 3.5–9.8 s to its first token on a short prompt and 8–28 s on a 55,000-token one — and sends nothing, not even its headers, until then; OpenRouter took 0.6–3.4 s and 2.4–2.8 s. The wait is OrcaRouter's, not the app's. OrcaRouter also counted 608 prompt tokens where OpenRouter counted 26 for the same short message, and lists the model at $0.15 / $0.60 per million tokens against OpenRouter's $0.022 / $0.40.

## 2026-11-12 — Memory that keeps its history, and every piece of your data in reach (1.28.0)

**Memory, after the owner's six-layer model** (schema 50):
- **Where a note came from.** Each note, and each entry a bot keeps, records the conversation and message it was saved in and — when that turn had read something from outside — where from (a host or a kind of tool, never the words). Settings → Memory and the bot panel say "Saved in … after reading …"; the export carries it.
- **What a note said before.** When the assistant changes or removes a note, the earlier version is kept (five at most, each with when it held and when it stopped) and can be restored or wiped from Settings → Memory; only the current version is read into a conversation. Your own edit or delete keeps nothing (PRV-006). A bot's memory keeps the same chain: a correction closes the old entry rather than overwriting it; closed entries go after 90 days.
- **Kinds of note**: fact, preference, rule, event. A *rule* steers the assistant from the trusted part of its prompt, so the assistant asks before writing or changing one — under every mode, Auto too. An *event* can carry a date after which it leaves the conversation. Notes are read rules first.
- **A ceiling that asks for tidying**: 40 notes or 24,000 characters in a scope; past it the assistant is told to merge or remove before adding.
- **An optional monthly tidy** (off by default; Settings → Memory): a free model reads your notes and *proposes* merges, removals and contradictions for you to accept or reject. It changes nothing by itself and never sees notes made from Google data.
- **A bot's own review** writes nothing when the turns it reviews had read something from outside the app; what it does change is marked as the review's and can be undone.

**Your data, all of it in reach** (Decree 13/2023):
- **Indexed documents** in Settings → Privacy → Your data: each indexed folder, its files and passages, and when — forget one in two clicks. The export lists them (not their text or vectors), and now includes your bots, their memory and groups too.
- **Indexing keeps up with the disk**: after a complete walk of a folder, files deleted or renamed there leave the index; nothing is removed after a walk that stopped early.
- **Ingest hygiene**: hidden and direction-changing characters are stripped from documents as they come in (and as old passages go out), and a passage that addresses an AI is marked as such inside the untrusted wrapper.
- **`read_chat`**: from `search_chats`'s excerpt to the conversation around it, under the same rules (same project, never incognito or a bot's, chat search on).
- **`skill_edit`** changes part of a skill; `skill_write` will not cut one by more than 30% unless told to, and the assistant's change keeps the earlier version for you to restore (Settings → Skills, schema 51).

## 2026-11-12 — Doors closed the harness audit found (1.27.0)

From a three-part audit of the app against a 2026 agent-harness checklist (model gateway to observability), the gaps that could cost the owner, leak data or run past the function — fixed and tested:

- **Row-level security on every table** (schema 49). On Supabase the tables in `public` are served by its Data API to anyone with the project's public anon key; with row-level security on and no policy, those roles reach no row. The app is the tables' owner and is unaffected. docs/database.md says how to switch the Data API off too.
- **The deployment's own key serves free models only** while `FREE_TIER_ONLY` holds — an account with no key of its own could run a paid model on it, billed to the owner if the key had credit. Google's keys are the exception (their free tier bills nothing). An account's own key is unaffected.
- **`send_email` has a daily line**: 40 people per account, and for the whole deployment 60 on Resend or 300 on Gmail/SMTP — the same mailbox sends every sign-in code, and a provider suspends a mailbox past its limit. Recipients a refused send held are given back.
- **A tool the conversation was never given is not run when the model names it** — a held MCP tool, a connector's tool with nothing linked, a name a page made up. Checked as a class in the loop and again where an MCP call is made. A deferred tool named directly still runs.
- **The same message is not sent twice in one turn**: an identical Slack post, Gmail send, Telegram message, post or non-GET request that already went out is answered "already sent".
- **MCP calls stop when you press Stop** (and tell the server, with MCP's own `notifications/cancelled`), and wait at most two minutes or what the turn has left — the model's own `timeout_ms` was used as given.
- **The turn's end reaches everything it starts**: sub-agents and deep research stop near it rather than run past the 300 s function; a step is not started with under 45 s left — the turn stops with Continue instead of being cut off; scheduled tasks, workflows and resumed turns share their invocation's end instead of a fresh 270 s each.
- **The per-turn token ceiling counts sub-agents, research, folds and checks** beside the main loop. One sub-agent's answer is cut at 6,000 characters.
- **Fixed: every tool of an MCP server on the cloud computer looked changed on its first start** (1.25.0's change check): jsonb returns a kept tool list with its keys reordered, and the fingerprint read the order. Schemas are read in one order now; approvals recorded before still hold.
- From the 1.26.0 security re-check: `db:copy` seals credentials from before 1.26.0 in the current envelope as it copies (so `ENCRYPTION_REFUSE_V1` does not refuse them later); `npm run secrets:reseal -- --check` exits 1 unless the cutover is safe; every kind of stored credential is bound through one module (`server/secretContexts.js`), and sealing without a known kind and owner is refused.

## 2026-11-12 — Stored keys bound to whose they are, and a key that can change (1.26.0)

**The v2 envelope for every stored credential** (`server/crypto.js`): provider keys, connector and OAuth tokens, the TOTP seed, MCP headers and environment, hook secrets, the cloud browser and MCP bridge keys. Still AES-256-GCM — which is not outdated — but used better:
- **Bound to its owner, its purpose and where it is sent.** Each value is sealed with what it is for as authenticated data — `['provider-key', user, provider]`, `['connector', user, service]`, `['hook', user, route]`… — and an MCP server's headers and environment, the cloud browser's and the MCP bridge's keys also with the address or program they go to (`server/secretContexts.js`, one list the app and the reseal both read). A value copied into another account's row, another field, or a row pointed at another host no longer opens: someone able to write to the database cannot move one person's key under another account, nor have it sent somewhere else. Tags are checked at their full 16 bytes (Node otherwise accepts a tag cut to 4, a guessable forgery).
- **A key that can change.** The key is derived with HKDF and named by a short id in each value. `ENCRYPTION_KEY_PREVIOUS` (comma-separated) keeps older keys able to open what they sealed during a rotation; `npm run secrets:reseal` opens every value — current ones too, so one bound to the wrong owner is found — and says which key sealed how many; `-- --apply --key-id <id>` seals again what is due, only with the id Settings → Admin → Free tier shows, compare-and-set with up to three passes for rows the app changed meanwhile, then counts again and ends with "safe to cut over: yes/no" (exit 1 on no). The app's own write-backs seal any old entry again, so they cannot undo a reseal they raced. One no key here opens is counted, never overwritten. Works on a local install too. Before this, changing `ENCRYPTION_KEY` silently lost every stored key. See README, "Rotating the encryption key".
- **Failures told apart**: empty, will not open, sealed by a key this server no longer has, refused — said once in the log by kind, never the value or the owner. An MCP server whose stored headers will not open now says so, rather than running with none.
- **A hook whose secret will not open refuses everything** (503, "cannot be checked"), and its test button says so. Before, such a secret read as "", and a signature made with an empty key — which anyone can make — was accepted, starting the owner's task (found in the security review of this change; 1.25.0 had it for a wrong key).
- **`db:copy` stops before writing** when the accounts it merges hold credentials it cannot open (it needs the deployment's `ENCRYPTION_KEY` to move them to the account they join).
- **Nothing to do on deploy.** Values sealed before (v1) still open; they are sealed again the next time they are saved, or all at once by the reseal. `ENCRYPTION_REFUSE_V1=true` refuses v1 once the reseal says it is safe. A key shorter than 32 characters is warned about at start. **No rollback below 1.26.0** once it has written anything: 1.25.0 reads every v2 value as not configured.

**SJC's gold board is off on Vercel again.** Read through Firecrawl in 1.24.0; measured 2026-11-12, SJC turns Firecrawl's fetch away too (HTTP 500 on every engine, for the price feed and the homepage alike), so nothing is spent trying. `FIN_SOURCE_SJC=on` still asks it directly; gold elsewhere comes from COMEX futures as before.

## 2026-11-12 — Each model asked for what it takes; a way out guarded; changed tools held (1.25.0)

**The reasoning dial, per model** (schema 48, `shared_models.efforts` / `reasoning_mandatory`). OpenRouter's catalogue now says which effort levels each model takes; each is asked only for one of those — the setting itself, or the nearest listed, never "none". Measured 2026-11-12 on a free model listing high, medium and none: an unlisted level came back as an empty answer, and "none" as nonsense, where its own default answered right. `max` is sent as OpenRouter's own `max` now (its docs list it), stepped down when a model refuses. A model with no levels is a switch: Low turns it off unless the model must think. On OrcaRouter, DeepSeek and GLM (measured: `reasoning_effort: "none"` and `thinking: disabled` both give 0 reasoning tokens in half the time, answers still right; "off" is a 400; the levels barely move it) are switched off at Low and asked "high" at Extra high and Max.

**Which model Auto answered with** is said under "Where this reply went" — the router's own choice, read from the stream.

**A search engine having a bad afternoon** — two timeouts or server errors in a row — goes to the back of the chain for a minute and a half, so searches do not wait out its timeout first.

**The way out, guarded** (the "lethal trifecta"): a conversation that has read the account's private data through a tool (mail, Drive, files, notes, earlier conversations) and words from outside asks before opening an address on a host the person never named — and says where the outside words came from.

**MCP tools that change after they were approved are held.** Each tool's name, words and parameters are fingerprinted when a server is first seen; a tool that later says something else, or a new one, is not offered to the model until the person looks at what it now says and approves it (Settings → Extensions). Hidden characters are taken out of what tools say.

**Eval cassettes**: `npm run eval:record` keeps what a live model chose, case by case (the tools only — never what it wrote); `npm run eval:replay` scores them again for nothing, and reports a case as diverged when the prompt, the catalogue or the question changed since.

**Injection regressions through the loop**: a page telling the assistant to send the notes it read to another host stops for a yes.

## 2026-11-11 — Firecrawl, and holes closed (1.24.0)

**Firecrawl** (`server/firecrawl.js`), on the deployment's `FIRECRAWL_API_KEY` and its Free plan — 1,000 credits a month, no card, a refusal at zero, never a bill (docs.firecrawl.dev, read 2026-11-11). It replaces the Bright Data plan, which was never shipped.
- **A search engine**, second after Exa and the one fused beside it from Extra high up: the search engines' own ranking, 2 credits for ten results; news, research papers and PDFs asked as Firecrawl's own sources and categories, GitHub by its domain.
- **`web_fetch`** reads a page that refuses this server, or draws itself with script, through Firecrawl's browser when Exa could not — 1 credit, a PDF's first 5 pages at most; `extract` does too. The pages `web_search` opens by itself never spend Firecrawl's credits.
- **SJC's gold board on Vercel**, which turns every datacenter away, is read through Firecrawl and kept half an hour (`FIN_SOURCE_SJC=off` stops it).
- **`site_pages`**: a site's pages listed (`map`, 1 credit), or up to 10 read at once (`crawl`, a credit a page — stopped where the run runs short of time, so nothing more is spent).
- **`code_context`** asks Firecrawl's Developer Index — issues, pull requests, READMEs, documentation — when Exa found nothing (2 credits for ten).
- **`research_index`**: about 43 million paper abstracts (PubMed, bioRxiv, medRxiv, arXiv) — search, a paper's passages that answer a question, related, citing and cited papers — and US law. Free: a thousand calls a day.
- The 1,000 credits are kept to 950 and shared as the owner chose for the plan this replaces: searches 570, pages read 332, site maps, crawls and code 47 — each share and the whole held before a call and given back when Firecrawl charged nothing; Firecrawl's own count of what is left is asked every ten minutes and believed when lower (its month need not start on the 1st). Settings → Admin shows both. Not used: Interact (2–7 credits a browser minute), Agent, Monitor, Parse, webhooks.

**Holes closed** — found by running the code against the patterns in the Orca AI incident archive (github.com/Continuum-AI-Corp, read 2026-11-11):
- An address carrying data out spread over twenty path segments, or written as the labels of its host name, was graded safe and fetched without asking. Both ask now (`carriesData`).
- A destructive command spelled `rm --recursive --force`, `r""m -rf`, `\rm -rf`, with the flags after the path, or as `find -delete`, `shred`, `truncate -s 0`, `git clean -f` was graded ordinary. The command is matched as written and as the shell will read it (`shellFolded`).
- `</UNTRUSTED>` — any case, spacing or hidden character — closed the envelope web pages travel in. Any tag that reads as it is defanged.
- A key split by a zero-width space passed the redactor into notes and logs. Invisible characters inside a token are dropped first.
- A spreadsheet formula that fetches an address when the file opens (`IMAGE`, the `IMPORT` family) could be written into an Office file, and a Google Sheets write holding one asked only "changes something". The first is refused; the second names the host it reaches.

**Deep research** is told today's date, and to search each named thing on its own and in English as well as the question's language.

Privacy notice privacy-2026-11-11-3.

## 2026-11-11 — Twenty in each place, pins not counted (1.23.1)

**The limit is twenty in each place, not twenty in all** (`server/chatLimit.js`). Outside projects an account keeps its 20 most recently used unpinned conversations, and each project keeps its own 20 — a project's conversations are organised work and loose questions no longer push them out. A pinned conversation is never deleted and no longer counts toward the 20; instead an account may pin up to 10 (`PIN_LIMIT`; pins already past it stay, a new one is refused: "You can pin up to 10 conversations. Unpin one first."). Administrators have no limit on either. Why: an average ChatGPT user sends about 26 messages a week at about 6 prompts a conversation — 4 to 5 conversations a week, so twenty is about a month — and with pins counted, someone with 15 pinned kept only 5; ChatGPT caps pins (at three) and caps no project's conversations. Privacy notice privacy-2026-11-11-2.

## 2026-11-11 — What you delete is gone, twenty conversations, and the owner's screenshots (1.23.0)

**What a person deletes, the database deletes** (`purgeChats` in `server/store/pg.js`). Every path that deletes conversations — one, a bot's, a group's, the expired, the oldest past the limit — goes through one function that also deletes what carried the conversation's id without a foreign key: its files and their renderings, its deep research, the worker jobs it sent (their arguments and output), and the transcript copy sent with feedback (the feedback stays). Deleting a bot or a group used to take its conversations' messages and leave their files and jobs; a made file deleted from the panel left its drawing. The hourly sweep removes jobs and research left over from before. A memory entry a bot was told to forget is deleted for good ten minutes on (it was thirty days; the page's Undo lasts seconds).

**Twenty conversations an account keeps** (`server/chatLimit.js`). When a 21st begins, the oldest unpinned one is deleted with everything of its own, and the page says so ("Pin one to keep it"). By last use; pinned ones are kept and count toward the twenty; one still running is kept; the newest is never the one deleted, even with twenty pinned; incognito and bot conversations are not counted. Administrators have no limit. Applied after every path that makes a conversation (the box, a scheduled task, a workflow, a shared conversation carried on) and by the hourly sweep, which brings accounts that held more down to twenty — **existing accounts over twenty lose their oldest unpinned conversations at the first sweep after this deploys**.

**Steps stop before the run does.** A sandbox command is given at most the time left in the run less 25 s, and is not started with under 5 s left ("Not started: this run has no time left…"), so a step is not cut off half-done and refused on resume. A find-and-replace edit that was cut off runs again on resume when running it twice cannot change the result. Sandbox files sent without a path are named from the command (`python main.py` → `main.py`). `look_at` says why the server cannot draw an Office file.

**Diagrams checked before they are shown** (`server/widgetCheck.js`): text off the drawing or wider than its box, labels on top of each other, contrast under 3:1, text under 9 px, Chinese characters in a Latin drawing. The model is told what to fix and draws again; a clean one is kept as an SVG file of the conversation, in the panel on the right. A drawing made for a light page is shown on a light card in the dark theme, and the reverse.

**Chinese characters slipped into another language are mended** (`mendScript` in `server/qualityGate.js`): only the lines holding them are rewritten, code untouched; nothing changes when the person wrote Chinese.

**Reasoning effort that does something.** Measured 2026-11-11: OrcaRouter's DeepSeek V4.1 Flash ignores `reasoning_effort` and honours only `thinking: disabled`; an OpenRouter model with a thinking switch ignores "low" and honours `reasoning.enabled: false`. Low now sends those (models with a real dial — OpenAI, Anthropic, Google, xAI — keep "low"), and every level tells the model how long to think: low answers fast and stays exact; extra-high and max verify.

Privacy notice privacy-2026-11-11.

## 2026-11-11 — Work that starts outside the app (1.22.0)

**A bot's task can wait for a request** (`server/hooks.js`; schema 47). Choose "When a request arrives" in its form: an address and a secret, the secret shown once. A request is `POST /api/hooks/<id>` with JSON `{ "type", "occurredAt"?, "data"? }` (≤ 64 KB) and three headers — `X-Ephapse-Timestamp` (seconds, within five minutes), `X-Ephapse-Delivery` (an id, used once), `X-Ephapse-Signature` (`sha256=` and the hex HMAC-SHA256 of `timestamp.delivery.body` with the secret). The signature is checked on the raw bytes, in constant time, before the body is read; a delivery seen before runs nothing; filters on the type and on values in the data (JSON Pointers, up to five). It is answered 202 at once and the bot's turn runs behind it, the request's data in front of it as data it must not obey, and nothing it says can change the team. Per hook 30 a minute and 500 a day; Send a test and Rotate (the old secret stops at once) on its panel, with its last deliveries and why one was ignored. The secret is kept encrypted, not hashed, because the signature is checked with it.

**Waits.** A bot can park what it cannot settle now (`wait_for`: "tell me when the build ends"); its next scheduled run, or a request for it, is told each one and closes what it settles (`close_wait`). They are chips above its box, each closed with ✕, and under Needs you once a day old. A wait is a row, not something left running.

**Telegram to Chief.** On the Telegram connector's page, "Let me message Chief from Telegram": your bot's webhook is pointed at an address of your account's own, with a second secret in Telegram's header (both kept as hashes). Send your bot the `/start` code shown there to link your Telegram; add up to five more people. Only a direct message, a mention of the bot or a reply to it reaches Chief — as a turn that cannot change the team — with 👀 while it works, the answer as a reply, ✅ or ❌ at the end; "stop" stops it. Files sent on Telegram are not read yet.

**An outbox.** Replies, and the `telegram_send` tool, are written down before they are sent: a sent message is never sent again when the work behind it runs twice, a chat that is gone drops it with the reason, and anything else is tried again — 30 s, doubling to an hour, eight times — by the next request or the heartbeat.

**Each bot tool only where it can act**: Chief's group post and `wait_for` in a bot's own chat, `ask_person` in a group, `close_wait` with a wait open. Every bot's prompt is smaller than before.

**Finance, as the probe found**: SJC is off on Vercel (a bot check turns every datacenter away) and Vietcap is off on Vercel outside Asia (it refuses US addresses); `FIN_SOURCE_<NAME>=on` asks anyway. Vietcap's bare 400 stands it aside for an hour. Vietnamese financial statements are therefore not available from the deployed app yet — see `docs/research/2026-11-10-finance-probe-iad1.md`.

## 2026-11-11 — A team that runs itself and says what it needs (1.21.0)

**Chief sets a group to work** (`post_to_group`, `server/bots/rounds.js`; schema 46). Asked by the person in Chief's own chat, Chief writes the message into the group and its round starts at once on its own (the same segments, ceiling and budget as the person's, picked up by the heartbeat if the start is lost); Chief's chat gets one line when it is done. Only a turn the person started may do it.

**Needs you.** A strip at the top of the Bot list, only when something waits: a bot's question or a step waiting for a yes in its own chat, a group's question to the person, a round waiting for Continue, a scheduled run that failed or stopped for a yes — each with its button (Answer, View, Continue, Retry), the count equal to the rows.

**The list says what is going on.** Unread dots (`chats.read_seq`; the bot chats there were count as read), the amber mark of what needs the person, the working ring, pinned rows first. A row menu — from ⋯, a right click, a long press or Shift+F10 — opens, pins, pauses, duplicates, exports and deletes. A running group shows whom the message called and how each went, its step in the home transcript's words.

**Scheduled runs that know when to keep quiet.** A run is offered `no_update` and `run_failed`: nothing new folds the run away (no unread mark, no preview), a failure is recorded with its reason and listed under Needs you. A task can skip a run the daily cron missed, or run it once (the default). A task set in a group belongs to the group: its prompt starts a round.

**Managing bots.** Pause a bot (its tasks wait, rounds pass it by with a word, its chat refuses to answer; Resume lets the missed runs go). Duplicate one with its memory, its tasks paused. Export the team as `ephapse-bots/1` (no conversations, no keys) and import one — what it adds shown first, each bot or group whole or not at all, memory through the same secret check as typing, tasks paused, clashing names "(2)" — including the answer another assistant gives to the ready migrate prompt. A colour of its own, from twelve, in the bot's form.

**Ask aside**: one question about a bot's conversation, answered in a card from its newest 60 messages with no tools, kept nowhere; the tab keeps the last five.

**A first run** with Chief alone and an empty chat offers four goals and their bots, editable, made with their group without asking a model. Chief interviews for anything else one question at a time, never asking for keys in chat.

**Usage** compares the total with the span before, shows the cost, and opens each bot: tokens by kind (reasoning now recorded where a provider reports it), models, groups, scheduled against typed, memory reviews and questions asked aside on lines of their own.

**The finance probe ran** from Vercel Sandboxes in iad1 and sin1 (`docs/research/2026-11-10-finance-probe-iad1.md`): every source answers from iad1 except Vietcap (it refuses US addresses, answers from Singapore and Vietnam) and SJC (a Cloudflare challenge for every datacenter). The settings that follow are the owner's to make.

## 2026-11-11 — Group work that finishes, a Bot page like the home chat, finance tools (1.20.0)

**A group's work finishes** (`server/bots/rounds.js`, `server/bots/continue.js`; schema 44). The owner's three researching bots were cut off at 300 seconds with Chief's answer and its document still to come, and nothing picked them up. A round now runs in segments over the group's `pending`, written after every batch: a segment short of time asks this deployment for the next one once it has let the group go; one that was killed is found by the heartbeat. A member cut off mid-step carries on rather than starting over. At most eight segments a message, then Continue; the hand-off ceiling waits for Continue too ("tiếp tục" works). What the person writes while the group works is answered in that round; changing the model chip moves the next batch to it; Stop lets go of what was waiting.

**A round never ends in silence.** The bot that handed work on always gets its turn back, told who answered, who passed and who failed; an admin passing alone is said. A member's lines count as read only once its turn went well. Files a member makes ride on its post in the group. Bots keep quiet — no thanks between them, no promise without the work — and a group can carry a notice every member reads at every turn. `list_bots` says who is at work and where. "@Name" reads the same on the server and the page.

**Only a person reshapes the team.** Every turn knows who started it (the person, a hand-off, a scheduled task); making bots and groups, changing another bot or a bot's own instructions run only for the person. In a group, another bot's words need a yes before they become a save that outlives the group.

**The Bot page looks and moves like the home chat.** Group lines in the home chat's own look over the theme; the working ring turns evenly (every streamed word used to make it again); a round running elsewhere is followed live, and leaving the page leaves it running; the running mark says what it is. The details panel slides; Reset asks once more and deletes the conversation, keeping the memory; Manage opens memory where it is, its arrow turning. Fixed on the way: the @ picker shut itself a moment after opening a group (found under load).

**Memory that keeps up** (`server/bots/memory.js`, `server/bots/review.js`). A note longer than an entry is cut at its sentence ends instead of refused; text is stored composed, and searchable without its marks. Edit in place, pin (a person's pin is theirs), `recall` over everything beyond what a prompt holds (up to 200 entries a bot), and a forget that Undo brings back. A turn that is stopped takes back what it saved. Every 20 turns (40, or off) a review on the free model adds what a bot missed and corrects what changed, never touching what the person wrote or pinned.

**Bots ask**: question cards in a bot's own chat; in a group, `ask_person`, whose answer goes back to the bot that asked.

**A failed step says so**, for every tool: "Couldn't save to memory", never "Saved to memory" in red.

**Suggested models changed**: when an administrator changes them, everyone is told once — at the next visit, or within the twenty-second poll — with "Use it" and "Later".

**A test keeps what bots are told true to the code** (`test/model-surface.test.mjs`): tools they are told about exist, limits they are told are the code's, and their prompts stay within a measured size.

Designs from the studies of OpenBot (ideas only), DS Bot and dsh-superagent (MIT) — NOTICE.

### Finance tools: Vietnam first, global through free sources

**One tool, fourteen kinds** (`server/finance/`). `market_data` answers quotes, history, intraday bars, statements, ratios, company profiles, corporate actions, news, funds, options, exchange rates, gold, economic series and a US screen, for Vietnam (HOSE, HNX and UPCoM — the board is found, not guessed), the US, global markets and crypto, up to six requests in one call. Its schema is 447 tokens and stays deferred until a turn asks for it. The older `{ kind: 'crypto' | 'stock' }` still works.

**Every answer says where it came from**: one header line with the source, the as-of time in the exchange's zone, the delay, the unit, raw or adjusted, and "chỉ để tham khảo, không phải khuyến nghị đầu tư" / "for reference only, not investment advice"; compact tables (history at most 30 rows, statements at most 4 periods); each source's required credit ("Powered by CoinGecko", the exchangerate-api.com link, the FRED notice, ECB, World Bank CC BY 4.0). On the Vietnamese market the change is against the reference (UPCoM's is yesterday's average), the ceiling and floor are the exchange's, HOSE's 09:00–09:15 price is called an auction indication, and the session is the one the board is in now. A source that fails is named beside the one that answered; a whole chain failing is one "temporarily unavailable" line, never a failed batch. A **market card** shows the numbers, a sparkline, the session and a footer with the source, its credit and the disclaimer.

**Sources, free only**: VNDirect (raw and adjusted prices side by side), KBS, Vietcap (statements labelled from its own metadata; its analyst ratings and targets are never shown), Yahoo (HOSE only for Vietnam — the old table that sent HNX/UPCoM codes, `^VN30.VN` and `^HNX.VN` is gone), SEC EDGAR, CoinGecko, Frankfurter, the ECB, open.er-api, Vietcombank's posted rates, SJC gold, the World Bank, FRED, NSO and FMarket. One fetch helper (`server/finance/http.js`) gives every call an honest User-Agent and no borrowed Referer/Origin, paces each source, stands a source aside after a 403/429, and switches one off with `FIN_SOURCE_<NAME>=off`. One cache (`finance_cache`, schema 45) is shared by every account: a price asked twice is fetched once. New pooled ceilings in `server/freeTier.js`, with minute and hour periods. `convert_units` converts money through the same rates, with the credit its source asks for.

**Owner actions**: set `SEC_USER_AGENT="Ephapse <contact email>"` for US statements; optionally `COINGECKO_DEMO_KEY` and `FRED_API_KEY`; run `npm run finance:probe` where Vercel Sandbox credentials are set (it could not run where this was built — see `docs/research/2026-11-10-finance-probe-iad1.md`); ask VNDirect and KBS for written permission. Settings in `docs/vercel-config.md`; credits in `NOTICE`. The privacy notice lists the market data providers (only symbols, dates and indicator codes go to them), without a new version: no personal data is sent.

## 2026-11-10 — The Bot page as the team changes (1.19.0)

**Saved is shown** (`public/js/bots-settings.js` `mergeTeam`). Bot settings put what the server answered in place, on the page behind too, instead of waiting while the page read the whole team and the open conversation again (three requests in a row, now one); the Save button stays pressed until the answer, so two presses make one bot; a line says what was made, saved or deleted, by name.

**As Chief works**: each team step (create_bot, update_group…) reads the team again the moment it lands, so a bot appears in the list while the turn goes on; the step wears the face of whom it made. A group says in its own log what changed in it — made, a bot that joined or left, a new name, a new admin, a member renamed or deleted (`server/bots/team.js` `sayInGroup`) — a small line in the middle with the faces, which the members read too; the list's preview skips them.

**In a group's box `@Name` is bold** in that bot's colour (`syncMentions`: a layer under the box, the letters exactly where the caret thinks). The left side is a light pane over the theme. The welcome cards in a bot's chat are a still wash rather than live glass, which flashed pale behind the lower two while typing on a GPU. Coming back to the Bot page draws it at once from the last read; a bot's chat is asked for by its id alone (`?light=1`) and remembered.

**Fixed**: saving Chief in Bot settings was refused ("Chief keeps the cosmic whale") because the form sends the creature it wears; the other creatures are now greyed out for Chief.

## 2026-11-10 — A tab on the sign-in page goes in when another tab signs in (1.18.1)

Signed in in another tab of the same browser — the confirmation link in the email, most often — a tab still on the sign-in page goes straight into the app, without a reload and without anything typed again (`public/js/app.js` `enterIfSignedInElsewhere`). The tab that signed in says so through `localStorage` (`ephapse:signed-in-at`, a time and nothing else); a sign-in no tab announced is found when the waiting tab is looked at again, with one `GET /api/session`.

## 2026-11-10 — The Bot page on the home chat, a plan in Plan mode, skills that share themselves

**A bot's chat is the home chat** (`public/js/bots.js`, `app.js` `lendHome`). The transcript and the box are moved into the Bot page: a message shows at once, reasoning streams as it comes, files go with a message, the modes, the model chip and incognito hold, and the theme shows through. A group borrows the box, with @ in it. Every bot answers on the top bar's model; a bot with nothing saved is told it may save to its memory on its own; a bot's own scheduled tasks are listed and run with it, never on Automations; incognito gives a conversation with a bot that keeps nothing. A creature another bot wears comes in a colour of its own (`bots.hue`); Chief keeps the cosmic whale. Schema 43.

**Plan mode makes a plan** without being asked: the prompt says so, and a turn about to end without one is sent back once. Every mode is audited by a test.

**Every new skill shares itself** to Discover unless its author keeps it back or the scan flags it.

**The reasoning block** opens and closes smoothly, its chevron drawn and centred.

**The sign-in and sign-up page holds still** (`public/js/api.js` `markSignedIn`). Every 401 reloaded the page, so a wrong password wiped the form without saying why, an account asking for its second-factor code could not get past it, and coming back to the tab (the usage warning asked the server) reloaded it under the person typing — the code box of a sign-up included. A 401 reloads only a page that was signed in. What is typed on the gate (the email or username, the step) is kept in this browser for 30 minutes and comes back after a reload; never a password or a code.

Privacy notice privacy-2026-11-10-2.

## 2026-11-10 — A real Bot page, skills people share, Progress as a line, a confirmed email, the address checked

**Progress** (`public/js/plan-window.js`, `public/js/uploads-view.js`, `public/js/rail.js`). A line down the Progress list instead of a blue band; while it runs, the current step, the two before it and what is still to come, the rest behind "N earlier steps"; once finished, the last two with the tick; "Step x of y". **Used in this session** sits above Outputs, a row per message that brought files, and opens an Uploaded files window with the list on the left and the preview on the right (pictures, PDFs, workbooks with their sheets).

**Skills people share** (`server/skills.js`, `public/js/customize.js`; schema 41). A skill can be shared to Discover, skill by skill (off by default), after a safety scan that runs again on every edit. Discover lists shared skills newest first, under the author's public name; adding one keeps a reference, so the author's edit reaches everyone who added it, and an un-shared or deleted one says why. Administrators can take one off Discover. Ephapse's own skills are no longer listed, and still work.

**Sign-up confirms the email** (`server/auth.js`). A 6-digit code (or the link) before the account is used, wherever mail can be sent (`EMAIL_CONFIRMATION`); an address never confirmed is held a day. Event emails go only to confirmed addresses. A browser that signed in with the right password is remembered, so strangers guessing from many addresses cannot lock its owner out of signing in or resetting.

**Theme files** (`server/sceneAssets.js`, `server/scenes/`). Each theme's scene, still and GIF is served from the server: everybody's once out, an administrator's or holder's before, a 404 to anyone else.

**Address safety** (`server/domainCheck.js`; Settings → System; `npm run domain:check`; `docs/domain-security.md`). DNSSEC, HTTPS, HSTS, the preload list, CAA and the sender's SPF/DMARC, checked live. HSTS is two years with preload.

**Prices** are the providers' own, nothing added (`PRICE_MARKUP` defaults to 0).

**Fixed.** The cloud browser's downloads are tidied again after a week, never one a card points at; a sponsor title with no money behind it is not drawn when the page opens; an administrator's theme badge, gift and take-back reach their security record; `glob` and `minimatch` under `c8` patched (`npm audit`: 0). Privacy notice privacy-2026-11-10.


**Automations** (`public/js/automations.js`, `public/js/automation-status.js`, `server/routes/automations.js`). The Workflows + Scheduled page that was called Bot for a day is Automations (Tự động hoá), under the alarm clock. Addresses are `#automations/<tab>[/<id>]`; old `#bot/workflows…` and `#bot/scheduled…` links land on the same tab and item. The summary route is `/api/automations/summary`. Nothing else changed.

**Bot** (`public/js/bots.js`, `bots-settings.js`, `bots-usage.js`, `bot-mentions.js`, `bot-avatar.js`; `server/bots/`; `server/routes/bots.js`), modelled on DS Bot's design (NOTICE). Every account gets Chief, Chief of Staff; asked, it creates bots and group chats with its own tools. A bot runs on its own model with its role, your instructions and its memory in the prompt (memory as background, never orders), and keeps its memory with `remember` / `forget`. Group chats: the admin answers a message that calls nobody; `@Name` (with a picker) calls a bot straight; a bot's `@Name` hands work on, the member works in its own context for that group and posts back, and the asker answers what came back. Six hand-offs per message at most; one Stop stops every member. Group memory is the group's. Details panel (model, instructions, memory, usage) and Bot settings (Bots, Group chats, Usage by time, bot and model; links to Connectors, Automations and Feedback). Schema 42: `bots`, `bot_groups`, `bot_group_members`, `bot_memory`, `chats.bot_id` / `bot_group_id`, `usage_events.bot_id`.

## 2026-11-09 — The Bot page, a creature for every title, the aurora week, a disk that tidies itself

**Bot** (`public/js/bot.js`, `public/js/bot-status.js`, `server/routes/bot.js`). Workflows and scheduled tasks are one sidebar item with two tabs, from a study of Fei2411/DS-Bot. Every row says its state in words; the rail counts what needs you; Run now and Stop on the row; a workflow keeps its last ten runs and takes permissions and a project (schema 40); a resumed step is told to check what it already did.

**Title creatures** (`public/js/mascots/`). An engine on a 64×64 grid with shared props drawn by anchors, and eleven creatures drawn for Ephapse (no pixel taken from the whale). The worn title's creature stands on the writing box in all eight states; no title keeps the whale, which now scales smoothly. The whale art is used with its artist's permission, not under MIT as this file once said.

**Themes** (`server/themes.js`, `public/js/themes-panel.js`, `public/js/reward-facts.js`). Periods turn at midnight in Vietnam; a period's theme shows from its first day and an event's three days early, except to administrators. The aurora is an event from 24 to 31 December 2026 (2,000,000 tokens, 100 places). Sponsor titles count `top_ups`. Earned things are given at the end of a turn and put on. Twelve a page, an order, and the owner's shape for what earns each.

**Event emails** (`server/eventMail.js`, `scripts/scene-gifs.mjs`). When an event's theme comes out, everyone who has not turned it off is told: a GIF of the theme, its description, mission and places. Through Gmail, in Bcc batches (`EVENT_MAIL_BATCH`, `EVENT_MAIL_DAILY`); privacy-2026-11-08.

**Privacy page** keeps the settings now and the mask's catch rate, measured live (`currentMasking`), with this account's own hidden counts.

**Cloud computer** (`server/machineCare.js`). A tidy in three tiers by how full the disk is, never the person's files; the result in Settings → System (`GET /api/cloud-computer/disk`). Caches that fill themselves again go an entry at a time, never through a link; only real core dumps go; what the browser downloaded and large files in `/tmp` are listed, not deleted, and a file too large for the conversation is moved out of `/tmp` to `handed/` first, so its card keeps working. Playwright browser installs are replayed on a new machine (as root from `/`, never through npx), and the Python session finds the template's Chromium.

**Fixed.** Dates in the app's language everywhere (and a test that holds it); /theme at once; the checks' notes not copied; citations that paste; a repaired citation not also marked unverified; the reasoning note; the login limit per account and address; a stop's estimate with its cached share; the turn limit on the deployment key. From the security review: a reset email and a reset are limited per address on an account, the account from everywhere at 20 and 50; an IPv6 caller is its /64; a check note the model wrote itself is dropped; a file name with a line break stays one line in what the model reads; this account's hidden counts are kept half a minute. Leaving the Bot page closes the workflow or task open beside it, which had hidden a conversation's cloud browser screen.

## 2026-11-07 — A stop that stops; themes for every quarter; one line for all your free requests

**Stop** (`server/liveRuns.js`, `public/js/app.js`). The OpenAI SDK ends its stream quietly on an abort, so a stopped reply on OpenRouter or OrcaRouter read as a finished one, and a turn stopped while reasoning vanished. A stop now reads as a stop: what was said or thought is kept and marked, and an estimate of what it spent goes on the books. `/stop` aborts on the same instance at once; on another, a run reads its lease every two seconds rather than fifteen. The next request waits until the stopped run has written what it had (`chats.run_stop_at`), so nothing lands out of order. Measured on OrcaRouter with its free DeepSeek model: stopped after about 130 tokens read of a possible 2,000, it settled 148 (`scripts/usage-probe.mjs --orca-abort`).

**Changing model while it writes** stops the old one and the new one carries on, told so by a note that is not stored.

**The second free model really is a fallback.** It was only used to choose a suggestion. When the first runs out or stops answering, it now takes that turn (`server/recommend.js` `freeFallbackFor`), then Auto.

**Usage** (`public/js/usage-math.js`, `usage-detail.js`, `server/usageReport.js`, `server/providerOutcomes.js`). The Overview adds every provider's free requests into one line and spending limits into another; the warning above the composer goes by the provider of the model in use, since a total can have plenty left on a provider this model cannot use. OrcaRouter's wallet is read from `/v1/tools/balance`, not from a key's ceiling, and its workspace from `/metrics/workspace`. Google has no usage API: its page is what Ephapse counted, failures now kept by status (`provider_outcomes`), and a daily ceiling is learned from a 429 where one says it. The grounding model that answered every search with 404 is replaced.

**Themes** (schema 39, `public/js/scenes/`, `scene-worker.js`, `theme-picker.js`). Each scene is its own module and runs in a worker, so choosing one never waits for it to be painted; a tile is a picture made ahead of time (`npm run scenes:stills`). Twelve new scenes. A theme no longer decides light or dark. `/theme` in the box. The last press wins, on themes, titles, the whale and the effort dial (`latest.js`), and two preferences saved together both land.

**Boards** run by quarter, show ten and reward three. Every title has a creature (`public/js/scenes/pets.js`) and a panel beside the list saying what earns it. The fireworks go to the first 100 who use 2,000,000 tokens from 1 to 7 January 2027 (`event_claims`).

**The guide** gets a key and picks a model in place (`public/js/onboarding-keys.js`).

**From the review of this round.** A stop books only what that request spent, and nothing if nothing answered. A free model's fallback is checked to be free when it is used. A dead key of one's own is no longer a way past the deployment key's monthly ceiling, and what a provider says about the deployment's key stays on the server. A change of model on a reply that had finished asks nothing. Boards show a chosen name, never a username or an email's first half.

**Older scenes**: firefly grove, deep sea, moon night and aurora peak were redrawn; the lagoon's water lines were softened.

**Calculate** takes a label beside a figure instead of refusing the whole list.

## 2026-11-06 — A machine with everything on it; files changed in place; where your words go

**The cloud computer comes ready** (`scripts/e2b-template.mjs`, `server/e2b.js`, `server/machineCare.js`). Production ran on E2B's bare template with 512 MiB because `E2B_TEMPLATE` was never set, which is why the browser died. The template is named in code now, older machines move themselves across, packages an account adds come back, leftovers are tidied, credit is shared evenly among whoever is using it today.

**sandbox_run** gained a terminal that survives between calls, public ports, checkpoints, live output and a plain reading of exit codes. A missing file no longer loses the command's output.

**Any file** in a conversation. Sound and video go to models that say they read them. Files over 3 MB go straight from the browser to the account's machine, up to 2 GB.

**Files changed in place** (`server/office/edit.js`). Asked to change an attached Word or Excel file, the model changes that file at the XML level and a check refuses anything else that moved.

**Lookups** (`server/tools/facts.js`, `references.js`). World facts and the encyclopedia answer far more and take several questions in one call; consecutive calls share one card.

**Viewer.** Excel opens as a grid from the file itself, with charts under their real sheet names; slides are drawn; LibreOffice is one press away. An ASCII diagram in a Word file stays one block.

**Data cloaking and chain-of-thought monitoring** (`server/dataRoute.js`, `server/actionMonitor.js`, `public/js/cloak.js`). A shield under each reply says where it went; a Settings page explains all of it with sources; the mask catches eleven kinds, measured on a labelled corpus whose figures the page shows; stealth models are marked and refused under Strict; reasoning is labelled as whose words it is; an optional independent check stops an action that does not follow from the request. Notice version `privacy-2026-11-06`.

## 2026-11-05 — Files seen as they look; one step at a time; themes, boards and a whale

**Files are drawn for the model** (`server/office/look.js`, `server/office/draw/`). A Word, Excel or PowerPoint file becomes pictures with no LibreOffice and no system fonts: real pagination, styles through `basedOn`, table styles and their conditional parts, list numbering, floating and square-wrapped drawings, headers and footers with live fields; a worksheet with row numbers, column letters, data bars, colour scales, Excel tables, charts and `####`. Pages share a picture only while they stay legible at the size kept. Checked side by side against real Word, Excel and PowerPoint. `look_at` and `read_file` use it. Carlito, Tinos, Cousine and Arimo (OFL) are bundled for metric-compatible widths and Vietnamese.

**A file just written is checked before it is called done** (`server/fileLook.js`). The next request shows the model its file; a file written in parts is shown at the end; a text file is asked to be read again. Not with personal details masked (pixels cannot be masked), and not past the turn's time limit.

**One step at a time** (`server/stepOrder.js`). Reads run side by side; each thing that changes something runs alone and in order, and what comes after a failure does not start. A call that could change nothing is not run and draws no row: an identical read of an unchanged file, a change already made, a failure that would repeat. Sums fold into one card.

**Themes, boards and titles** (schema 37, `server/themes.js`, `public/js/scenes.js`, `themes-panel.js`, `ranking-panel.js`). Eight original animated scenes, painted by code. Top 3 by tokens and by spending for each UTC month and year get a prize theme and a title; administrators are on no board and hold every theme. A board shows an account name and a title, never an email, and anyone can show "A member" instead. A closed board is kept as it was given out. New permission `themes`. Privacy notice `privacy-2026-11-04`, for the boards.

**A whale on the writing box** (`public/js/mascot.js`, art by calmly-eating-bugs from Nwflower/dsh-claude-style, used with the artist's permission and not under MIT as first written here, credited in `public/assets/mascot/NOTICE.txt`).

**New built-in skills**, adapted where the licence allows and rewritten where it does not (`server/skills/THIRD_PARTY_NOTICES.md`): design direction, data visualisation, palettes, design QA, HTML email, natural writing, landing pages, posters, automation; deeper deck, document and PDF craft.

**Research**: `docs/research/2026-11-04-data-cloaking-cot-monitorability.md`.

## 2026-11-04 — OrcaRouter told the truth; replies that carry on by themselves; administrators with permissions

**OrcaRouter, audited against its own documentation and a real key.** `/v1/models` lists a `-free` id with
nothing but its price, so DeepSeek V4.1 Flash (Free) read as 128K, blind, and capped at 4,096 tokens of
output. The library now also reads `/api/pricing` and the free package, and takes the rest from the paid model
a free id shadows: 1M, 384K, vision, reasoning. Video, image, speech and embedding models no longer reach the
picker. A key is checked when it is pasted, cost is asked for (`X-OrcaRouter-Include-Cost`) and read from
`usage.cost_usd`, and each of the four free-tier rejections is read for what it is. Hitting a free limit no
longer rests the key for paid models, here or on OpenRouter. `npm run orca:probe` asks a real key.

**A reply cut off by the output limit carries on by itself**, in the same message, up to three more requests.
A failure while it does keeps what was written and offers Continue. Reasoning cut off is no longer pasted in as
the answer. A tool call cut in half is sent again smaller.

**Usage.** The Overview has one line per provider; a provider's page has each key. A warning, on that page and
above the composer, goes by the total on the Overview and by the key in use on a provider's page, from 80%.

**Administrators.** One owner, the first administrator (schema 36), who adds others from a searchable list and
chooses what each may do, and can hand the deployment to one of them. Making administrators, acting on other
administrators and the machine under the server stay the owner's. The security review of this round found three
ways to that machine, all closed: `usesInProcessTools` and stdio MCP servers now ask for the owner, a stdio row kept
by somebody else no longer starts, and `GET /devices` no longer gives any signed-in account the code that pairs
this machine. An owner cannot delete their account without choosing who comes next. It also found a chart of very
large numbers that ran the process out of memory (`rangeTicks`), now bounded.

**Model suggestions.** Two free choices and one paid. A model both routers offer goes through whichever the
person holds a key for; with both, free goes through OrcaRouter and paid through OpenRouter.

**Everything else on the owner's list.** A choice in Settings is drawn by the app (`public/js/picker.js`), under
its button, with what each option does. Code blocks, the amber notice and hovered buttons read on the light
theme, and an exported chart keeps its labels there. A chart's legend, title and axis stay inside the picture
(`server/tools/chart.js`). `calculate` takes a list; `world_facts` takes coins (USDT→VND); `create_file` works
out a missing format; a tool row names a file rather than its id; a search counts the page read after it, says
when no engine could look, and DuckDuckGo's lite page answers when its HTML page is blocked.

## 2026-10-25 — files that come out designed; searches drawn like Claude's; pictures full screen; no tool in a box

Asked for by the owner on 2026-10-25, with eleven screenshots of Claude and of the app.

- **Word, Excel and PowerPoint come out designed**, with nothing asked of the model. A palette is picked from what
  the document is about (money navy, the environment green, health teal…), or named with `theme` on
  `create_file`/`update_file`. A deck gets a layout per slide read off what it holds — a cover, section slides,
  KPI cards for points that open with a figure, real banded tables, a statement slide, two columns when long, a
  closing slide — fades between slides, and content that arrives a point at a time on its own; a slide too full
  continues on the next. A long Word document opens on a cover, with a running header and "Trang X / Y" after it;
  headings, tables and quotes are in the palette. In Excel "1.560.000.000", "64,4%", "$28,500" and "2026-03-15"
  are numbers, percentages, money and dates, the header is in colour over banded rows, columns of figures carry a
  data bar, and the sheet prints fitted to the page. Every sample was opened in PowerPoint, Word and Excel.
- **Web searches read as Claude's**: a globe, the query and "10 results", the sites in a short box that scrolls,
  searches one after another on one thread. **Searching earlier chats** is "Relevant chats · N results", each row
  opening its conversation.
- **No tool's call or answer is in a box**, in any card; a finished line shows its tool's icon instead of a tick,
  and reasoning has no tick at all. A long argument wraps instead of widening its card.
- **A picture opens full screen** — a chart a run made, a diagram, what a step read — with zoom (buttons, wheel,
  pinch, keys) and copy and download in the viewer. **A diagram fills its frame**, centred both ways; the frame
  had capped it at a fraction of its own height.
- **Fixed**: a picture read from the cloud computer could run for half an hour (no limit on the free vision models)
  and drew a new row every time the reconnect ran it again; a nearby search failed when OpenStreetMap's place
  search was overloaded — it now asks two servers and falls back to the address search; a drawing whose `<svg>` tag
  was written into the argument's name is put back together.
- The model browser has no Anthropic or OpenAI tab, and Settings offers those keys only to an account that already
  holds one; their models come through OpenRouter and OrcaRouter.
- **From the code and security reviews of this round**: a diagram opened full screen is a PNG picture, never an SVG
  page on the app's origin; the folded-tag repair applies only to a drawing's `svg`/`html`; a query Overpass refuses
  does not rest it for everyone, and one that was only slow rests a minute rather than three. In the viewer a click
  that ends on the picture keeps it open, a double click zooms and a pinch never turns the page. A slide too tall
  for one column uses two, a table's rows are as tall as their words (a long table continues instead of running
  over the footer), and words under a table follow it. In Excel a column decides whether "150.000" is thousands,
  and an address like 192.168.1.10 stays text. Coming back to a conversation mid-call, the result lands on the row on
  screen and the block already saved is drawn once; a call two providers sent without an id gets one of its own.

## 2026-10-19 — what the context window is spent on; commands you can watch run; a failing model is not the end

Asked for by the owner on 2026-10-19, with screenshots of Claude Code beside the app.

- **The context gauge opens on a breakdown**, laid out across: one bar split into messages, MCP tools, built-in
  tools, system prompt, skills, memory and project, with the room kept for the reply and what is free; the parts in
  two columns beneath with their size and share; and MCP servers (tools each), memory notes and skills opening in
  place to show what each costs. Tools that load only when needed are listed, not counted. The figures are
  measured each step and kept with the conversation (`chats.context_parts`, schema 31), so a conversation opened
  later shows its last breakdown. Each part is an estimate; the total is the provider's own count when there is
  one, and before the first reply it now includes the prompt and tools.
- **A command or Python that is running stands open**: its card and row show the command and "Running… 12s",
  counting; a success folds back unless you opened or closed it yourself, a failure stays open. What a command
  printed sits on the page without a box around it, as in Claude Code.
- **A model whose provider keeps failing (a 502) no longer stops the work on the first key.** The first key gets its
  three tries, each further key one more; the notice says the key could not reach the model rather than that it
  was refused. If every key fails that way, the turn — or the workflow step — carries on with Auto for that turn
  only, says which model answered, and leaves your chosen model as it was.

## 2026-10-18 — ready for Google's branding check; Google data goes only where nothing trains on it

Asked for by the owner on 2026-10-18, after Google's Branding page said the home page was not theirs and the
privacy policy was not enough. Everything here stays on the free tier.

- **The home page is provably the owner's**: Search Console's verification file is served at
  `/google19190bbd34c2487c.html`.
- **A privacy policy Google can accept** (`/privacy.html`, version privacy-2026-10-18, Vietnamese and English): it
  names Ephapse and its contact, says what is read from each Google product and why, who may see it, how it is
  stored, how to stop and delete it, and carries Google's Limited Use statement. New accounts agree to this version.
- **The sign-in screen says what Ephapse is and links the policy**, so someone without an account can read both.
- **What is read from Google goes only to models that do not train on it.** A conversation that has read Gmail,
  Drive, Calendar or any other Google product, or holds a file attached from Drive, is sent only to Anthropic,
  OpenAI, or OpenRouter restricted to zero-retention endpoints — never through a Gemini key or OrcaRouter. A model
  that cannot meet that is refused with a sentence saying why, and nothing is sent. The same goes for the work such
  a conversation starts: folding it, sub-agents (which are no longer given the Google tools at all), deep research,
  reading a picture for a model that cannot see, and a cheap model chosen for a role; Google-grounded search,
  making pictures and searching indexed folders, which use a Gemini key, stand aside.
- **A memory note saved from such a conversation is marked**, and — like what `search_chats` would quote from it —
  is read only into conversations that hold Google data too. Elsewhere the assistant is told a note was held back.
- On the free tier this means a free model whose only providers keep data cannot answer a conversation that read
  Google; another model, or a new conversation, can.

## 2026-10-14 — the + menu, in both message boxes; how full a project is; a quieter memory card

Asked for by the owner on 2026-10-14, with screenshots of Claude's composer and project page.

### The + beside the message box

- **One menu, in both places a message is written** — a conversation's box and, newly, a project's, which had
  no + at all. Hovering a row with › opens the next panel beside it, as in Claude; so does a click or a tap, and
  → on the keyboard (↑ ↓ to move, ← or Escape to go back). On a phone each panel replaces the last, with a
  ‹ Back row.
- **Add files or photos**: the picker it always was. On a project's page the files show above its box and go
  with the conversation started from it; a file alone is enough to send.
- **Skills ›**: the built-in ones and your own that are switched on. Picking one puts it on the message as a chip;
  the message carries it, its turn is given that skill's instructions up front (so a small model does not have
  to decide to read it), and the sent message says which skill it asked for. Up to five; a name that is not one
  of your skills is dropped by the server. Manage skills and Create a skill open Settings.
- **Connectors ›**: Add connector (browse the catalogue, or add a custom one), Manage connectors, and every
  connection with a switch. Switching one off pauses it — its token stays, its tools are neither offered nor
  run (a model that names one anyway is refused before anything is sent), and the assistant is not told it has
  it; an MCP server is switched off as before. One that is not working says so with ⚠, on its row and on the
  Connectors row. **Add from Google Drive** (with Drive connected) searches your Drive and attaches a file — a
  Google Doc, Sheet or Slides as its Word, Excel or PowerPoint twin — under the same size and type rules as an
  upload, read with a hard byte limit; a file someone else shared with you says who shared it. **Tool access**:
  load tools when needed (as before), or always send every tool — no step spent loading one, more tokens every
  step. A scheduled run keeps loading tools when needed either way.
- **The menu stays open while the conversation scrolls behind it**, and on a phone while the keyboard opens.
- **A Google OAuth client file can no longer be committed by accident**: `client_secret*.json` is ignored.
- **Plugins ›**: the assistant's built-in tools in families — office documents, charts and pictures, the cloud
  computer, the cloud browser, research, maps and places, markets and data, schedules and email. Each shows
  what is inside it and can be switched off; a plugin that is off is not offered to the assistant at all.

### A project's page

- **How full the shelf is**, as Claude shows it: a bar, "36% of project capacity used", and how the sources are
  read at that size — in full, or, past capacity, by search (each answer gets the passages that match its
  question). Measured against what the account's model is actually sent whole.
- **The memory card is one line**: its name, "Only you", View memory, and what it is. The notes, each marked as
  the project's or the account's, are where they were — in the sheet View memory opens.

## 2026-10-13 — a button back to the newest message; commands and files read the way Claude Code reads

Asked for by the owner on 2026-10-13, with screenshots of Claude's desktop app, and "make it work the way Claude does".

### Back to the newest message

- **A round button over the composer** when you have scrolled up, the way Claude's is. While the answer is
  still coming it shows three moving dots, so you know more is arriving below; otherwise — and under the pointer
  or keyboard focus — a down arrow. Pressing it glides to the end and the reply follows you down again from
  there; at the end the button is gone. It rises with the composer and with the approval box, and does not move
  for anyone who has asked their system for less motion.
- **Following the reply no longer lets go by itself.** The conversation glides when it scrolls for you, and
  every position on the way down was read as you scrolling away — so following stopped mid-glide when a long
  block arrived. Now only scrolling up lets go of the end.

### Commands and files

- **One card for a run of work.** Commands on your computer, commands and Python on the cloud computer, and
  reading, writing, editing, listing and searching files used to be a card each — every cloud one headed "Ran on
  the cloud computer", a Python call with nothing at all beside it. Back-to-back, they are now one card, as Claude
  Code draws them, carried across the model's steps the way a browsing session already was.
- **Headed by what is happening now.** While it works the card is folded and its title is the step it is on,
  with a clock for the run so far: "Loading the survey data 1m 12s" — the clock runs on from one step's title to
  the next, as Claude Code's does. While the model is reasoning between two steps the title says "Thinking…"
  (the reasoning is a row inside the card). Finished, it says what was done: "Ran 5 commands, read
  bibliometrics.py" — or, for a single step, the step itself. A browsing card is headed by its current step too,
  with the same clock, and goes back to "Used the browser" when it is done.
- **The model says what a command is for.** `run_command`, `run_background` and `sandbox_run` take an optional
  `title` — a few words in the person's language — shown as the step's title. A model that leaves it out loses
  nothing: the step is titled from the command, or from the first line of Python that says something. The title is
  a name on screen and nothing more: risk is graded on the command alone, the approval prompt shows the command and
  never the title, and in the transcript the command keeps a share of the line beside it however long the title
  is. A title that is not text is dropped rather than refusing the command.
- **The approval prompt shows what will run** for `run_background` and `sandbox_run` too. They fell through to
  their arguments as JSON cut at 90 characters, and stored arguments come back with short keys first — so a
  reloaded prompt could show the model's title and no command. It now shows the command (and any Python, files,
  download, folder, and whether it runs as root), with line breaks marked, read the way the tool will run it.
- **Files are named whole.** A file step shows the file's full name, not the path cut from the front
  (`…/on/and/on/bibliom…`); the full path is on hover.
- **Each row opens on what it ran and what it printed**, like Claude Code's — the command as code rather than
  as escaped JSON. A failed row is open already. A document, chart or map keeps its own card, and so do deleting
  and moving a file — never "used a tool" inside a folded card. A file a command hands over ends the card, so
  later work starts below it rather than above.

## 2026-10-08 (later) — emails: tables that are tables, a header that survives translation, reports dated the day they go out

Asked for by the owner on 2026-10-08, with screenshots of the 08/10 morning report.

### What a sent email looks like

- **Tables are tables.** A table written straight under a line of text — "**Chứng khoán Việt Nam**" then the
  rows — was swallowed into that line's paragraph and arrived as rows of pipes. A paragraph now ends where a
  table, a list or a heading begins, blank line or not.
- **A line that is only bold is a section heading**, as `##` is: how models title a section as often as not.
- **Figures line up.** A column of prices, changes or rates is right-aligned with digits of one width, and a
  figure or a short name ("UPCOM-Index") is never broken across lines on a phone.
- **The header stays readable when Gmail translates the message.** The Gmail apps invert text colours and leave
  gradients alone; the rules that undo that were lost in the translated view, so the white title turned black on
  purple. Behind white text (the header, buttons) the colour is now solid inline — inverted together with its
  text, so readable in any view — and the gradient is laid on from `<style>` only where the white-text rules
  hold too (Gmail) or where nothing inverts (Apple Mail, Outlook, Samsung, Thunderbird). The same applies to a
  forwarded copy and to a non-Google account in the Gmail app, which strips `<style>`. Buttons had the same flaw.
- **The password-reset email is in the account's language** (or the browser's, when none was chosen). It was
  English only.
- **Mail from the person's own Gmail is formatted.** The `gmail` tool sent the body as plain text, so the
  Markdown the assistant writes arrived as asterisks and pipes. It now goes out formatted, with a plain-text
  twin, and with no header, brand or footer — it is the person's own email.

### Reports dated the day they go out

- **A scheduled run knows which day it is.** A task's runs share one conversation, so the 08/10 run read the
  07/10 report above its prompt, and the report came titled 07/10. Each run of a task or a workflow is now told,
  on its own request and without it being stored, the day and hour it started in the task's zone; that what is
  above is history; to fetch every figure and news item again; to date what it writes by today; to say which
  session a figure is from when a market has not opened yet; and to name its sources. `send_email` says the same
  for a dated report sent by hand.

## 2026-10-08 — connections the assistant sees at once; places near you, on a map with a list

Asked for by the owner on 2026-10-07, with screenshots. Free and keyless throughout.

### What is connected

- **The assistant knows straight away.** The list of MCP servers and connectors was already read for every
  message, but the model, asked, said it would only know in a new conversation — and something connected
  while a turn was running only arrived with the next message. Now the list is checked again before every
  step: a server or a connector added mid-turn is in the very next step's tools, the person is told the
  assistant has it, and the prompt says plainly that the list is live. One that cannot connect is named in the
  prompt with the reason, not announced as available. A step where nothing changed sends exactly the prompt it
  sent before, so the provider's cache still holds.

### Places and maps

- **"Near me" works.** A new `nearby` search finds restaurants, cafés, a dish (phở, bánh mì, lẩu…), ATMs,
  hospitals, hotels, markets and more around a place — or around the person: their approximate city, which
  Vercel already attaches to each request from the network connection, rounded to about a kilometre and used
  only for such a search. The coordinates go to OpenStreetMap and nowhere else — not into the prompt, not
  onto the map, not into storage. The answer itself (the city's name, the places found and how far they are)
  stays in the conversation like any other result. From OpenStreetMap's Overpass service.
- **A map with the results beside it**: numbered pins, a dot where the search was centred when that was a
  named place, and each place with what it is, how far, its opening hours and address — beside the map where
  there is room, under it on a phone. Pointing at a place lights its pin without redrawing the map.
  OpenStreetMap has no ratings, and the answer says so.
- **Finding a place by its name works** with the way addresses are written here: "Bếp Mẹ Ỉn, Quận 1, TP.HCM"
  found nothing; abbreviations (TP.HCM, Q1, P.) are spelled out, the name is retried with just its city, and
  last looked for among the places OpenStreetMap lists there. A place asked for by name stays that place —
  "Bệnh viện Chợ Rẫy" is that hospital, not "hospitals near you". "Not found" is said only when
  OpenStreetMap answered and had nothing; a service that was busy or refused is said to be that.
- **The tool's own notes reach the model.** A result's "Source: OpenStreetMap; a map is shown" line was dropped
  on the way out of the cloud branch, so the model never saw it; it now arrives after the result, outside the
  untrusted envelope.
- **Routes on foot or by bicycle** as well as by car (and motorbike, which drives like one).
- The calls models made that were refused — no `op`, `op: "search"`, `query` and `location` where the tool
  took `place` — are read as meant.

### The cloud browser panel

- **The title stays the page's own.** Once the live socket has said what the page is, a slower state answer
  no longer puts an older title, address and tabs back over it (found by the UI suite, which now makes the
  slow answer happen every run).

### Privacy

- The privacy notice now names the approximate location and the map services (version privacy-2026-10-08),
  and the data-transfer assessment template lists the OpenStreetMap services as recipients.

## 2026-10-07 (later) — the cloud browser, driven live; one card per browsing session; a live Python session

Asked for by the owner on 2026-10-07, with screenshots. Free tier only: nothing here needs a paid service.

### Driving the cloud browser

- **Straight to the machine.** Taking control used to send every scroll tick and key through a serverless
  function (a cold start, a database read and a decryption each), and the MJPEG frames queued in the pipe
  faster than they could be shown. The panel now opens one WebSocket to the account's machine: frames come
  only as fast as they are painted and at the size the panel is drawn, and gestures go the other way in
  order. Where the socket cannot be opened, the picture falls back to MJPEG and gestures to the server,
  batched.
- **Pages that scroll sideways scroll sideways** — the wheel's horizontal part was dropped at every layer;
  Shift turns a plain wheel sideways; a finger drags the page on a phone.
- **A real mouse**: press, move and release as they happen (selecting text, sliders, hover menus), double
  and triple clicks, right click; **a real keyboard**: shortcuts, Vietnamese typed with an input method,
  and pasting from your own clipboard.
- **The key never leaves the server.** The panel gets 15-minute tokens — one that only shows the screen,
  one that drives it and only ever travels inside the socket.

### Privacy and safety on the cloud computer

- The browser's service starts as root where the platform allows it, so its sign-ins, its code and its key
  are out of reach of the account's ordinary commands (and of anything a web page talks one into);
  otherwise it runs as before. Not a wall: the platform gives the account's user `sudo` without a password,
  so a command that uses it can still reach them — every command, Python cell or written file that names
  `sudo` or the profile asks you first. That check reads the words, so it raises the bar rather than
  closing the door.
- Chromium's own reporting is off, and about thirty well-known analytics, advertising and session-recording
  hosts cannot be reached from it (`CLOUD_BROWSER_BLOCK_TRACKERS=0` to allow them).
- `curl -F field=@file` now asks before it runs, as the rule written for it always meant.

### The assistant in the browser

- **One card per browsing session.** Steps across the model's turns now join one "Used the browser" card,
  with the reasoning between them as quiet rows inside it; each row says what it did ("Click #2", "Scroll
  down", "Type …"). The card spins only while a step is running — it no longer spins on beside a finished
  answer — and one failed step of several is counted, not shown as a red title over a green tick.
- **The step picture after a scroll is of the screen**, not a white page (the screenshot was taken of the
  top of the page).
- **It reads a long page instead of scrolling for it.** A page's text says which part it is; `read` gets the
  next. Several actions it can already see go in one call (`steps`). It scrolls left and right.
- Names models reach for are read as meant — `fill`, `goto`, `scroll_down`; `commands: [...]` and `cmd` for
  `sandbox_run` — and graded for approval as they will run.
- Downloads land in `downloads/` of the cloud computer's working folder, where `sandbox_run` and Python
  find them.

### A live Python session

- `sandbox_run` takes `python`: each conversation gets a notebook-like session on the cloud computer that
  keeps its variables, imports and loaded data between calls (while the computer is awake), shows the last
  expression's value, runs `!pip install …` lines, and returns matplotlib figures as pictures in the chat.
  It runs as the account's ordinary user, with nothing of the browser service in its environment. The model
  is told plainly when a session is new and earlier variables are gone.

### Step pictures

- Confirmed: the cloud browser's step pictures belong to the conversation they were taken in (and go when it
  does) and are not listed on the Files shelf — every shelf query reads only files somebody made.

## 2026-10-07 — pictures you can draw on, every Excel file read, and the rest of the audit closed

Asked for by the owner on 2026-10-06, with their approval of every audit item still open. Nothing here
needs a paid service.

### Pictures

- **Drawing on a picture works on any picture.** A tall image or a screenshot spilled over the colours and
  tools, so pressing Red, Text or Pen drew a dot on the picture instead; the canvas now fits its stage.
- **A transparent PNG is shown on white** — above the composer, in the viewer, on the Files shelf, and in the
  editor (and saved that way). The model gets it on a ground it can see too: white, or dark when what is drawn
  is mostly light, so a white logo is not erased. A fully opaque picture goes as it was.

### Files shelf

- Every picture shows itself instead of a file icon (an SVG drawn from a blob, where no script in it can
  run); an **Images** filter joins the others.
- The cloud browser's step screenshots are kept for the assistant, not shelved as files you made (schema 30
  moves the ones already stored).

### Excel

- **Every form of Excel file is read**: `.xlsx`, `.xlsm`, templates, the old `.xls`, `.xlsb`, `.ods`, a
  Strict Open XML workbook, part names in the wrong case, sizes in a Zip64 field, an "Excel" export that is
  really an HTML table. Anything the reader here cannot open goes to SheetJS on a worker with a deadline and
  a heap of its own. A formula whose result was never saved shows as the formula.
- A password-protected workbook says so, and the assistant asks for the password to come off; any other
  failure tells the assistant why (and the log, without a word of the file) instead of "it may be empty,
  protected, or pictures".

### Privacy and the law

- **Hide personal details from the model's provider** (Settings → Memory & privacy, off by default):
  emails, phone numbers, CCCD/ID and account numbers, card numbers and labelled names become placeholders
  before anything leaves — in text, tool results and PDFs (sent as their text while this is on) — and are put
  back in the reply and before any tool runs (PRV-003). A placeholder is the value's keyed hash, the same all
  conversation and unguessable; one put back into a web address asks first. What it cannot catch — a name
  with no label, an address, a picture — is said in the setting.
- A bilingual privacy notice (`/privacy.html`), a tick to agree to it at sign-up kept in the security
  record, and a cross-border transfer assessment template in `docs/legal/` (LAW-001). The operator fills in
  their name and contact and has a lawyer confirm it.

### Security, harness and performance

- A shared link taken back stops serving on every instance at once (CODE-032).
- On a deployment set to `ACCESS_TOKEN` alone, the Google sign-in and picture addresses were signed with an
  empty key or a constant in this repository; both now use a real secret, and the boot says `ACCESS_TOKEN`
  cannot be rotated in halves (SEC-047). On such a deployment, picture links in older replies stop loading
  and a Google sign-in started before the update fails once; nothing changes where `SESSION_SECRET` or
  `ENCRYPTION_KEY` is set.
- Nothing on the cloud computer runs through the account's login files, and the account's own folders never
  come ahead of the system on its PATH, so a planted `~/.bash_profile` or `~/.local/bin/node` no longer runs
  ahead of every command or service start (HAR-001).
- A step screenshot belongs to its conversation and goes when that does; ones kept before are swept after a
  month.
- Every model call is an OpenTelemetry GenAI span in the log, with no content (HAR-004).
- A scan's pages are drawn on a worker with a deadline (PERF-023); research ranks `gov`/`edu` as primary
  only where the registry keeps those names for real institutions (ACC-017).
- `npm audit`: 0, runtime and dev.

### Not done here

- `.env.example` is still the owner's to add: the agent's permission rules deny it `.env.*` files, and an
  untracked `.env.example` in the working tree was neither read nor committed (CFG-024). Blocking shell
  reads of `.env` (CFG-032) stays deferred because the owner allowed reading it.
- Not tried on a live deployment: the page and sheet workers' fallbacks, and the sandbox shell change.

## 2026-10-06 — MCP servers on the cloud computer, a model that goes away, and what was left for the owner

Asked for by the owner on 2026-10-06, with everything left for them in the 2026-10-05 audit that could be
fixed in the repository. Nothing here needs a paid service.

### MCP

- **A stdio MCP server — `npx -y gitnexus@latest mcp` — now works on the deployment.** It runs on the
  account's own cloud computer (the Vercel Sandbox), never on the server, behind a small bridge with a key of
  its own; the machine starts only when one of its tools is called, and the program stays warm between turns.
  Any account may add one, since it runs on that account's machine; one that would run beside the server stays
  administrator-only.
- **Added once, ready for everybody.** The first time anybody adds a command it is installed and checked on a
  scratch machine that belongs to nobody, and what it offers is kept; the next account to add the same command
  is connected at once. What is shared is a fingerprint of the command and what the program says about itself —
  never its arguments, its environment or a token. A list older than two weeks is checked again.
- The server treats the account's machine as the account's: it follows no redirect from it, reads a capped
  reply, and never sends a tool call twice when it cannot tell whether the first one arrived. The cloud
  browser's calls get the same treatment.
- Checking a command nobody has added before takes a machine of its own, so it has a small daily budget of
  its own: five a day per account and thirty for the app (`CLOUD_CHECKS_PER_DAY`,
  `CLOUD_CHECKS_TOTAL_PER_DAY`). A server removed or switched off while its first call was starting stays
  that way.

### Models, scheduled tasks and workflows

- **A model its provider withdraws moves the account to Auto, and says so.** On the day it goes, or the first
  time a provider answers that it has gone ("No endpoints found for …"), the account is moved to Auto — the
  free router — the chip changes, and a notice says which model it was. A step that hit the withdrawal is run
  again on Auto instead of failing. Only for the library's models (OpenRouter, OrcaRouter) and only with an
  OpenRouter key for Auto to run on: a built-in model the key cannot reach is not "withdrawn", and stays.
  A tab left open while the account was moved is told with its next message, and a provider reply only
  counts as "gone" when it is a 404 or 410 about the model.
- **Scheduled tasks, workflows and a cut-off turn finished in the cloud run on the model the account is on
  when they run**, not the one they were made on — which is how a workflow kept failing every morning with
  "404 No endpoints found for stealth/space-bunny-alpha".

### Interface

- No white dashed frame around the composer in an incognito conversation; Settings no longer has a second
  Scheduled tab (the Scheduled page is where schedules live); what a connector did opens on the panel's own
  ground; and the last tool in the side panel's Context list is no longer cut in half.
- The schedule panel holds still while it reloads, says when a save fails as the panel moves on, and reports
  a reload that cannot fetch (UX-015, UX-016, CODE-062).

### Security and privacy

- **A memory note asks first in a conversation that has read something from outside** — a page, a search
  result, a server — under the default policy, so a page cannot plant a standing instruction in every later
  conversation (HAR-005).
- A shared conversation keeps the title it had when it was shared, like its messages and files (PRV-013).
- `nodemailer` 10 and `proxy-addr` 2.0.8: `npm audit` reports nothing (SEC-049).
- The repository is public: its whole history was scanned for secret-shaped values, and the five found are
  test placeholders.

### Performance and CI

- A PDF's text is read on a worker thread with a deadline and a memory cap, so a hostile file cannot hold the
  server (PERF-022); where the worker's code cannot load, it reads on the server's thread as before. Drawing
  scanned pages for a vision model is not moved yet (PERF-023).
- CI also runs the suites on Windows, where the desktop worker's PowerShell scripts are checked (CFG-028).

### Not done here

- `.env.example` is written but not in the repository: the agent's own permission rule on `.env.*` files stops
  it writing one, and it does not loosen its own permissions. The content is ready to copy in (CFG-024).
- Still for the owner: PRV-003 (de-identifying before a provider sees it), HAR-001 (the sandbox's network),
  LAW-001 (Vietnam's data law), SEC-047, CODE-032, CODE-034, HAR-004, CFG-025, CFG-031 — each with its reason
  in `audit/ISSUE_LEDGER.md`.

## 2026-10-05 (audit) — what leaves the account, what a page can make the assistant do, and Vercel's page analytics

An audit of everything since 2026-09-28 (`audit/ISSUE_LEDGER.md`, section v3): 115 findings, 94 fixed, 17 left
for the owner and four deferred, each with the reason written down. Each fix to code comes with a test that fails without
it, but one: CODE-057 only drops a database read whose answer was never used, so no test could see a difference. Fixes
to comments, documents, configuration and CI say in the ledger how they were checked instead. Nothing here needs a new
paid service; everything stays on the free tiers.

### Security and privacy

- **A shared conversation published every tool's arguments and results**, including notes, other conversations,
  an inbox or a Drive the assistant read on the way to its answer. Only tools that read the open web or made the
  conversation's own work are published now; the rest are named, with their content left out, and a fork of the
  link gets the same (PRV-001). A read of a file by id — a spreadsheet's rows, a generated file's source — is
  published only when that file was sent or made in the shared conversation, judged against the call in its own
  turn rather than by an id two turns can share — rewrites with `update_file` included (PRV-007, PRV-008,
  PRV-010). And a shared conversation is a snapshot in its files and its messages alike: a file rewritten
  afterwards is served, and copied into a fork, as it stood when the link was made (PRV-011). A message edited
  afterwards is never shown in its edited form: editing a message removes the turns after it, as it always has,
  so the shared copy then ends before that message (PRV-012); sharing again brings it up to date. Its title is
  the one thing still read live (PRV-013, left for the owner: it needs a new column).
- **Editing a note yourself left the text you removed in the database.** Only a change the assistant made keeps
  what it replaced, for one undo; your own edit keeps nothing and clears it, the export includes it, and
  Settings says so (PRV-006).
- **Text a page wrote could reach the model as if the app had said it**: sandbox output, a sub-agent's or a deep
  research run's report, project sources, a compacted summary of tool output, and the captions of pictures on a
  fetched page. All of it now arrives inside the untrusted envelope (SEC-035, 040, 042, 043, 044, 045).
- **Risk was graded on the raw arguments, before they were tidied**, so a command wrapped in an object ran without
  asking. Grading now looks at what will actually run (SEC-039). Sandbox commands that touch the browser profile,
  root or login scripts ask first (SEC-036).
- **A favicon lookup could carry data out** in a hostname the model chose; only the site's registrable name is
  fetched now (SEC-034). A share link's cookie no longer works as an anonymous fetcher for any icon, picture or
  map tile: it draws that page only (SEC-038).
- Strict provider privacy holds when the settings cannot be read, and a picture is only lent to a model the
  strict promise covers (PRV-002, PRV-005). Settings says which provider keeps what (PRV-004).
- Opening a share link shows it first instead of silently copying it into your account — signed in (SEC-041), or
  signing in on the way, unless you pressed the shared page's own button to carry it on (SEC-050). "Copy public
  link" says it makes the file public, and appears only for files the app made (SEC-046).
- The cloud browser's keys are stored encrypted (SEC-037). `qs` patched (SEC-048). The agent's own settings deny
  it reading `.env.*` files (CFG-026).

### Fixed

- Saved notes say who wrote them (you, the assistant, an import) and from which conversation, and the
  assistant's last change can be undone (HAR-002).
- Clearing one value an artifact stored no longer erases a value saved at the same moment (CODE-042).
- A picture edited while still uploading sends the edit, not the original (CODE-037).
- A pinned source card stays open while the transcript scrolls under it, moving with its chip (UX-007) — the
  reply being written included, whose chips are redrawn every frame (UX-009).
- Home and End on a scatter chart reach the first and last visible point (CODE-038).
- A ChatGPT export whose messages loop back is imported instead of hanging the tab (CODE-035).
- Deep research no longer counts `gov.attacker.com` or `notarxiv.org` as a primary source (ACC-008).
- Someone signed in to their own account sees a shared conversation's pictures and files (CODE-031).
- The schedule pane saves the time you typed, not a half-typed one that arrived last, and the Repeat menu waits
  for your choice instead of saving every arrow key (CODE-036, UX-005). A choice made just before closing the
  panel or opening another schedule is saved, to the schedule it was made in, and the conversation's card shows
  it; a save that fails no longer drops the one queued behind it (UX-010, UX-011, CODE-051). Opening the same
  schedule again before that save has landed shows the new choice, not the old one ready to be saved back; a save
  that fails once its panel has gone says so in a toast; and the panel no longer reopens itself over a close or
  another schedule after a save or Pause/Resume, and opening another schedule does not wait on the first one's
  save (UX-012, UX-013, UX-014). Escape in a sketch label drops the label, not
  the whole sketch (UX-006).
- A memoised repeated read keys on nested arguments too (CODE-033).
- Only a provider's refusal of the effort setting lowers it; any other error is shown at once (TOK-001).
- `npm run storage -- --apply` asks before deleting across every account (CODE-044).

### Accessibility

- Text on the accent colour is at least 5.67:1 in every theme (it was 2.7:1 on the selected day chip, and under
  4.5:1 on both send buttons in the light theme) (ACC-013).
- The schedule fields and the import button show focus; archive rows no longer hide their Restore and Delete
  buttons from screen readers; map zoom buttons and quiz answers are reachable; a shared conversation no longer
  reads itself aloud whole; the picture editor names its colours and works from the keyboard (ACC-009 to 016).

### Performance

- Feed, page and regex work that a hostile input could make quadratic is linear or time-boxed (PERF-016, 017);
  a picture's size is checked before it is decoded for OCR (PERF-018) and a PDF page's canvas is capped
  (PERF-019) — parsing a hostile PDF is still unbounded (PERF-022, left for the owner); citation matching
  9.1 s → 0.37 s on a long reply (PERF-020); a large photo or PDF is no longer decoded twice at once on upload
  (PERF-021).

### Added

- **Vercel Web Analytics and Speed Insights**, served from this origin and loaded on Vercel only. What is sent is
  the page's path, never its query or hash (where reset, share and chat tokens live), with no cookies, and nothing
  at all from a browser set to Do Not Track or Global Privacy Control. `INSIGHTS=off` turns both off;
  `SPEED_INSIGHTS_SAMPLE_RATE` lowers the speed sample (GAP-012). Turn both on once in the Vercel dashboard.
- Every environment variable the server and worker read is in the README, and a test keeps it that way (CODE-047).
- Tests: an egress test that sends fake personal data through a mocked provider and checks where it goes and
  that no log carries it (HAR-003); the capabilities suite runs in CI, whose browser now installs where the tests
  look (CODE-040, CFG-027); the artifact storage and picture-proxy routes are covered (CODE-041).

### Left for the owner

PRV-003 (de-identifying before sending), HAR-001 (the sandbox's open network), HAR-004 and HAR-005, CODE-032,
CODE-034 (two platform-only test skips), CFG-024, CFG-025, CFG-028 (a Windows CI job costs Actions minutes),
PERF-022, SEC-047 (`ACCESS_TOKEN` as a fallback for both secrets), SEC-049 (nodemailer needs a major upgrade),
CFG-031 (a stale count in a hook's comment), CFG-032 (blocking a shell read of `.env` files needs a hook
change) and PRV-013 (keeping a shared conversation's title as it was needs a column); outside the repository:
EXP-005, LAW-001. Deferred: ACC-017. Each row in the ledger says why and what the choices are.

## 2026-10-04 (late) — memory that is read, privacy you control, research that reads

### Fixed

- **Saved notes were never read back.** The prompt and every memory tool said a note "is read into every future
  conversation"; nothing did it, so a new conversation knew nothing unless the model happened to call
  `memory_read`. Notes now open every turn's prompt — project notes first, newest first, within ~1,500 tokens, the
  rest named for `memory_search` — in the cached part of the prompt.
- **Deep research read 3 of 35 sources, and the 3 badly.** It kept the first 4,000 characters of `web_fetch`'s
  output: the address line, an untrusted envelope with its closing tag cut off, and the site's navigation. It now
  opens eight pages (a failed one is replaced by the next, spread across independent sites), keeps the passages
  that match the question, and closes every envelope.
- **Deep research stopped half way.** The clock was checked only between model calls, so one slow call could run
  past the budget and take the turn's 300-second function with it. Each call is now bounded by the run's deadline,
  reading leaves 75 seconds for the debate, a round is not started that cannot finish, and a run out of time
  reports from its last draft instead of returning nothing.
- The debate's evidence repeated every search summary twice (sources, then "findings"); the duplicate is gone.
- `memory_read` was answered from an earlier read in the same turn, so a read after a write showed the list from
  before it. It always runs now.
- `memory_edit` treated `$&` in the replacement as a pattern; `memory_read`/`memory_delete` treated `toString`
  and other inherited names as notes. Both fixed.
- A duplicate `id` attribute on the People tab.
- **Production served the app's own page with no security headers.** On Vercel the frontend comes from the CDN,
  not Express, so the CSP, `frame-ancestors` (clickjacking), `Referrer-Policy` and `Permissions-Policy` that Express
  sets never reached it. `vercel.json` now declares the same list (`server/securityHeaders.js`), kept identical by
  `test/deploy`.
- **The quick launcher did nothing**: its whole behaviour was an inline script, which the app's own
  `script-src 'self'` refuses. It is `public/js/launcher.js` now.
- Retention and the incognito sweep delete a conversation and its files in one statement, so nothing touched
  between two deletes can be half-removed.

### Added

- **What is never remembered.** Identity, passport, tax and bank numbers, card numbers (Luhn-checked), criminal
  records and immigration status are refused always; health, religion, politics, ethnicity and sexuality unless
  the account allows sensitive topics. Matched with Vietnamese accents on, so "đồng tình" is not "đồng tính".
- **`memory_search`** and **`search_chats`** — search notes by subject, and earlier conversations by what was
  said, scoped like Claude's chat search (a project's own conversations inside it; never incognito ones).
- **Settings → Memory & privacy**: switch memory, sensitive topics and chat search; keep conversations forever or
  30–365 days (pinned ones always kept); strict provider privacy (`data_collection: deny` + `zdr` on OpenRouter);
  every note listed, editable and deletable; Delete all; import what Claude or ChatGPT remembers.
- **Incognito conversations**: never listed, searched, exported or shared; no memory, no chat search, no
  `skill_write`; deleted when you leave, swept after a day otherwise.
- **Your data**: streamed export of the whole account (no keys, no tokens); import from Claude's or ChatGPT's
  `conversations.json` or an Ephapse export, in batches; delete the account with password and code.
- **Security activity** (schema 28, `audit_events`): sign-ins and failed attempts, password and two-factor
  changes, keys, exports, imports, shared links, privacy changes — with the address cut to its network. Kept 180
  days; administrators see every account's.
- **Citations that point somewhere**: `search_docs` heads each project passage with `[file.pdf, p. 12]`,
  `[deck.pptx, slide 3]` or `[notes.md, lines 40–58]`; deep research checks each conclusion against the page it
  cites and marks down one whose figures the page does not state.

### Changed

- Memory housekeeping (`memory_read`, `memory_edit`, `memory_delete`, `memory_search`) and `search_chats` are
  deferred behind `load_tools`; the per-step catalogue is ~160 tokens smaller even with the two new tools.
- Deep research searches in parallel and its role prompts say that source text is data, not instructions.
- **A message's date and time appear when you point at it**, with its copy and edit buttons, instead of under
  every turn all the time (always shown on touch screens, where there is no pointing).

## 2026-10-04 (night, 4) — PDF and print that work; copy a link

### Changed

- The file viewer's ⋯ menu: **Copy link** (the file's public share link) replaces "No computer connected", and
  printing is two entries — **Save as PDF** and **Print**.

### Fixed

- **Printing a document gave a blank preview.** Save as PDF and Print now print a clean copy of just the document,
  styled for paper and named after the file.
- **The ⋯ menu of a full-size viewer opened behind it.**
- **Grey scrollbars with arrows inside tool output** — they now use the app's clear scrollbar.
## 2026-10-04 (night, 3) — fewer interruptions; times on messages

### Added

- **When each message was sent and each reply finished**, beside its copy button, in the device's own time zone —
  a device in Vietnam shows Vietnamese time, one in the US shows US time. Full date, seconds and zone on hover.

### Fixed

- **"Provider returned an empty response" ended the turn.** It is now retried like any other provider hiccup.
- **A question form was refused after it was answered**, then asked again. The answer is accepted by the same reader
  that drew the form, and options sent as `{}`, `{A: …}` or `{"…": true}` are read as lists.
- **Comparison cards failed** when rows were written as `[label, …values]`, put beside the card, keyed by label, or
  when the items were nested; all are read now, and a recommendation can be given by name.
- **The same research or read ran twice.** An identical read in one turn is answered from the first; deep research
  is capped at three per turn.
- **A long file name ran off its tile** in a project's sources; it now wraps, centred on a page-sized tile.
## 2026-10-04 (night, 2) — a workflow is a fresh start every day; clear cards

### Fixed

- **A workflow stopped one day did not start over the next.** A new day's run now closes any older unfinished run
  of the same workflow and starts from step 1; a deleted conversation is replaced by a new one.
- **CI test job failed on Linux**: the cloud-browser start-script test ran under a login shell whose profile resets
  PATH on GitHub runners, so the real npm began installing Chromium. It now runs the script with a plain shell.

### Changed

- Cards in replies (comparison, sports, charts) and Markdown tables are clear with a border instead of a grey fill.
## 2026-10-04 (late) — work that finishes itself in the cloud

### Fixed

- **"Interrupted — not repeated" on a workflow step that only read** (the morning report's deep research). The
  heartbeat now reopens such parked runs and the step carries on; a step cut off while sending an email still waits
  for a person.
- **A conversation turn cut off by the 300 s limit** (e.g. a long deep research) is finished by the cloud heartbeat
  with the web closed — `server/resume.js`. Only turns whose lease is still held but no longer renewed; a stopped
  turn is left stopped.
- **Deep research** stops at a wall-clock deadline (150 s on a deployment) and reports what it gathered, instead
  of outliving the function.
- **A tool card with no recorded result showed a green tick.** It now says the step was cut off, in red.
- `convert_units` converts money between currencies at the day's reference rate.
- Tool output boxes are clear with a border instead of grey, long output scrolls inside its own box, and the
  `<untrusted>` marker meant for the model is not drawn on screen.

### Removed

- The green "runs in the cloud 24/7" line on the Scheduled and Workflows shelves; only the warning remains.
## 2026-10-04 (night) — archive cards, full context windows, looking at an attachment

### Fixed

- **Archive**: pressing anywhere on a card opens the conversation; the title is no longer a grey button; newest archived first.
- **A 1M-context model showed "of 500K".** Its listing states a 1M output cap, and half the window was reserved
  for one reply. The reserve is capped at 64K and the gauge reads against the whole window ("of 1M").
- **"What is this picture?" failed** when the model called `look_at` with only a question. It now takes the newest
  attachment — and a model that can see is told the picture is already in front of it, so no second model is paid.
## 2026-10-04 (evening) — pictures and videos in replies; a cloud browser that starts; workflows that finish

### Added

- **Photos in replies, like a search answer.** `web_fetch` lists a page's own pictures (its share image, then the
  large images in the body) as addresses this server signed; written as `![caption](address)` on their own lines
  they show as a row of tiles. Only signed addresses are fetched — any other image address in a reply stays a
  link, so a reply cannot carry the conversation off inside an image URL (`imageSignature` in imageProxy.js).
- **YouTube cards.** A YouTube link alone on its line becomes a card — thumbnail, title, YouTube — that plays in
  place from youtube-nocookie.com (`frame-src` allows only that). A list of them is a row.
- **Whether jobs run with the web closed** is said on the Scheduled and Workflows shelves: green with the last
  cloud heartbeat, or amber with the three steps to set up a free pinger (cron-job.org → `/api/cron/run-tasks?background=1`
  every 5 minutes with the `CRON_SECRET`). New route `GET /api/heartbeat`.

### Fixed

- **The cloud browser never started.** Its start script stopped the old service with `pkill -f 'node service.mjs'`,
  which matched the shell running the script and killed it before `exec`: an empty service.log and "did not come
  up in time" every time. Now stopped by pid. Chromium is also told it is on an AL2023-compatible host so it
  unpacks its shared libraries, and fonts try dnf, microdnf and yum. A test runs the script under bash (in CI).
- **The screen panel showed a broken image and its alt text** before there was a picture; it now says the picture
  appears once a page is open.
- **A workflow step cut off by the 300 s limit waited for a person** even when it was only reading (a deep research
  step). It now resumes where it stopped, up to three times; it still stops for a person when a change-making call
  (an email, a post) was cut off before its result came back.
- The "Searched the web" card folds itself once every page in it has loaded.

## 2026-10-04 (later) — a progress panel that stays true

### Changed

- **Progress marks**: the step being worked on is a turning ring (still once the turn ends), steps to come are
  dashed rings, finished steps a ticked ring — in the side panel and in the checklist inside the message. The
  running step shows its detail underneath.
- **Each plan update says what it changed**: "Added task …", "Completed …", "Started …", "Reordered the plan",
  "Dropped task …" instead of "Updated the plan · 7 steps"; opened, it lists the steps it touched with their
  detail. `update_plan` steps take an optional `detail`, and the tool asks the model to add, reorder or drop
  steps when the work changes mid-way.

### Fixed

- **After a refresh the panel showed several steps running at once.** It was rebuilt from the call's raw
  arguments, where the live view used the server's normalised plan. Both now go through the same rules
  (`public/js/plan.js`).
- **The plan left behind** (0/7 after a finished answer). A progress gate in code (`server/progress.js`):
  every 5 tool calls without an update, the newest tool result carries a reminder of where the plan stands;
  a turn about to finish with steps of this turn's plan not done is sent back once to mark them, before the
  turn's `done` — never twice, so a step genuinely left undone cannot loop. Neither note is stored.

## 2026-10-04 — an Archive shelf; no more computer pairing; tools that read what models send

### Added

- **Archive** in the sidebar, where Workspace was. It lists every archived conversation (and, behind the
  filter, archived projects) with when it was put away; opening one reads it, **Restore** puts it back in
  the sidebar, Delete removes it for good. Route: `GET /api/chats/archived`. Archiving used to promise
  "out of the list, not deleted" with nowhere to find it again.
- `calculate` reads arithmetic as it is written: implicit multiplication (`(1.5)(1.1)`, `2(3+4)`, `2pi`),
  × ÷ − and `**`, a leading `=`, `15%`, remainders, `5!`, √, constants pi/e, and many more functions —
  exp, ln, log, pow, floor/ceil, var/stdevp, comb/perm, and Excel-order finance: fv, pv, pmt, npv, irr, effect.

### Fixed

- **A list sent wrapped is read, not refused** — any tool. Models that write calls as XML arrive as
  `{ "questions": { "item": [ … ] } }`; `show_card` refused a full quiz over it. Schema arrays now accept
  that wrapper, an index-keyed object, a list sent as JSON text, or one value for a list of one; free-form
  objects are unwrapped at any depth. Quiz answers are read as an index, a letter, or the option's text,
  options may be `{ text }` objects or keyed by letter, and a refusal names which question failed and why.
- **Sub-agents can read the project.** `run_parallel` ran with no conversation, so `search_docs` could not
  find the project shelf. Each sub-agent is now told the project, its instructions and sources, is handed the
  best-matching passages up front, and its own tool calls carry the conversation.
- `look_at` on a big PDF by URL: 90 s and 48 MB instead of 30 s and 12 MB, PDFs served as
  octet-stream are recognised, and a timeout or a 404 says what happened instead of "aborted".
- Any tool cut off by its own deadline now tells the model it was slow and to change approach, rather than a
  bare "aborted".

### Removed

- Connecting a computer from the interface: Settings → Computers, the pairing sheet, and the Workspace file
  browser (`devices.js`, `workspace.js` and 93 strings). The cloud computer and sandbox do this work. The
  server routes are untouched, so a machine already paired, and `npm run connect` from a terminal, still work.

## 2026-09-28 (night) — the web as one card of sites

### Changed

- **Searching and reading the web is one card**, like Claude's "Searched the web": `web_search`,
  `web_fetch`, `extract`, `http_request` and `read_feed` no longer draw a raw call-and-result card each.
  The header says what was done, with the query beside it, and folds; inside is one row per site, with
  its icon, its title cut to fit, and its domain. A row opens the exact address the assistant used, not the
  site's homepage, and shows whether it is loading, was read, or failed.
- The side panel's search results use the same row and no longer scroll sideways under a long title.
- Both are transparent with a rounded border instead of a grey fill.

### Privacy

- Site icons come from this app's own server (`/api/favicon/:host`, signed-in only), which fetches them
  through `safeFetch` and caches them, so neither a favicon service nor the sites themselves learn which
  pages a conversation touched. Only a bare public hostname is accepted; a site without an icon shows a
  globe.

## 2026-09-28 (last) — sent files look as they did waiting; edits keep them; files cost less

### Fixed

- **Files in a sent message are the tiles they were waiting as** — a picture, a PDF's first page, or
  the file's name and type — above the words, not squeezed inside the bubble, and after a reload too.
  Each opens the file.
- **Editing a message keeps its files** on screen; they were always kept on the message, and are sent
  again with the edited words.

### Performance and tokens

- A file's small picture is stored with it (schema 24, `attachments.thumb`) and served from
  `/api/attachments/:id/thumb`, so a tile no longer downloads the whole photo, and a PDF's first page is
  not rendered again on every reload.
- Attachments are read from the database once per turn instead of once per step.
- A file attached twice is sent to the model once.
- An Office document's text is bounded like a PDF's (120,000 characters), and the model is told when it
  was cut.
- PDFs, Office documents and text files count toward how full the window is, so the conversation is
  folded before a large document overflows it rather than after the provider refuses.

## 2026-09-28 (late) — schedules that say what people mean; one state; one close

### Added

- **Schedules can be anything a person means**, from the side panel or in words to the assistant:
  once on a date; every N minutes (5 at least); every hour or every N hours at a minute; every day at
  one or more times; weekdays; chosen days of the week (Mon + Fri…) at one or more times; every N
  days from a first day; chosen days of the month, including the last. An interval that divides the
  day stays on the clock (every 10 minutes is :00, :10, :20…); one that does not (7 minutes, 23 hours)
  is counted from its first run and cannot drift. The grammar lives in one module the server and the
  panel share (`public/js/schedule-grammar.js`); every old schedule reads exactly as before.

### Changed

- **One state in the side panel** — Active, Paused, or "Runs when you press it" for a manual task —
  centred beside the buttons, instead of an "Activity" label and a badge. A manual task has no pause.
- **Closing a task or tool panel puts the side area back as it was**, instead of revealing the plan
  underneath and needing a second close.
- The Scheduled list says how often in words ("Every 15 minutes") rather than the stored form
  ("every hourly :00"), and a manual task no longer claims "once · next".
- The Scheduled and Workflows pages keep titles and cards readable beside an open side panel instead
  of breaking them one word per line.

## 2026-09-28 (later) — files above the composer show themselves; draw on a picture before sending

### Added

- **Draw or write on a picture before it is sent.** Press a picture waiting above the composer:
  it opens large with a pen (Sketch) and Text, seven colours, Undo/Redo (also Ctrl+Z / Ctrl+Y)
  and Save, which sends the drawing in its place.

### Changed

- **Files waiting to be sent are tiles.** A picture is the picture, a PDF shows its first page,
  anything else is its name and its type (DOCX, XLSX, HTML…). No file sizes. Uploading and failures
  are still shown on the tile.
- **Editing a message:** Save and ask again stays disabled until the text changes; a long message
  scrolls inside the box with a thin draggable bar; double-clicking the resize corner puts the box
  back to its size.

## 2026-09-28 (night) — workflows work like scheduled tasks; a readable Delete; a glass question card

### Fixed

- **Delete showed a blank red pill** after the first press on Scheduled (and on files and notes):
  the global armed style painted the text the same red as the fill. It now reads on the fill.

### Changed

- **Workflows use the same buttons as scheduled tasks** — Pause, Remove and a pencil — and the
  pencil opens the side panel, where the steps are edited in place (one per line, saved when you
  click away) and Run now lives. The edit sheet is gone; the sheet now only creates workflows.
- **The question card is glass**, like the composer, instead of a grey slab.

## 2026-09-28 (late evening) — tasks edited in the side panel; Context is what was used

### Changed

- **A task's pencil opens the side panel**, the same editor a schedule card in a conversation
  opens, where every field is changed in place. The edit form is gone (the form now only creates
  tasks), and so is the pencil in the panel's header.
- **Context in the side panel lists only what the conversation used**: connectors and MCP servers
  whose tools it called, skills it read, and the project's sources once it has started. A new chat
  shows none. Editing a message refreshes the panel, so the tools of the removed replies leave it.

## 2026-09-28 (evening) — the new-model notice follows the list; feeds are found, not guessed

### Fixed

- **The "new model" notice is the top of the model list.** It announces exactly the newest model
  in your tier — free if you are on a free model, paid if you are on a paid one — in the list's own
  Newest order, the day it appears there (first visit included). Once shown or answered it is not
  shown again, and nothing is shown the next day unless something newer arrives. A model you are
  already on, or used this month, is never announced. Removed the rules the list did not share (a
  20-hour quiet period, "only models imported after your first visit", a list of notable labs),
  which hid models on their release day and announced one you were already using.
- **read_feed finds a site's real feed.** Models guess feed addresses (`vnexpress.net/rss/tin-moi.rss`;
  the real one is `tin-moi-nhat.rss`) and every guess failed. When an address is not a feed, the
  site's own feeds are found — on the page it led to, on `/rss`, or in the homepage's
  `<link rel="alternate">` — and the matching one (or a site's only one) is read straight away;
  otherwise the real addresses are listed so the next call is right. Passing just the site works.

## 2026-09-28 (audit) — privacy, fewer tokens per step, and runs that cannot tangle

### Security and privacy

- **A fetch that carries data out now asks first.** "Read my inbox, then open
  `https://…/?d=<the inbox>`" was all reads, so nothing asked. Any tool that sends a URL
  (`web_fetch`, `http_request`, `browser_open`, `read_feed`, `download_file`, …) is approved first
  when the address carries a payload, and the prompt says why.
- **Private addresses are refused however they are written.** `[::ffff:169.254.169.254]` reached
  the check as `::ffff:a9fe:a9fe` and passed as public; IPv6 is now judged by value, including
  NAT64, 6to4 and IPv4-compatible forms.
- **An API key stays with its site.** A redirect to another origin drops every credential-shaped
  header (not only `Authorization`), and a request body is never resent to another origin — the
  redirect is reported to the model instead. `http_request` and `read_feed` read at most a capped
  number of bytes.
- **Password-reset links no longer reach a deployment's logs** when no mail provider is set.
- **Google results are data, not instructions**, everywhere: Drive search, calendars, Sheets,
  Forms, Tasks and Contacts join Gmail in the untrusted envelope. Calendar and Contacts listings
  are clipped. Gmail ids are validated before they enter an API path.
- A failed Google sign-in carries its reason in a same-origin cookie, not the URL, so a link can
  no longer put someone else's words in the app's error message.
- The shared model library refuses to drop more than a quarter of a provider's models at once.

### Tokens

- The `load_tools` index lists tool families on one line (~300 tokens less on every step), and its
  descriptions no longer stop at "e.g.".
- **Claude and Gemini through OpenRouter are cached.** They only cache when asked; every step
  re-bought the tool list and system prompt at full price.

### Fixed

- **Scheduled tasks and workflows** are no longer told to ask a form nobody will answer, and a
  question stops them as an approval does. A task conversation left paused no longer breaks every
  later run (calls without results are answered "not run" for the model).
- **Run now** takes the task's lease — a double press or a second tab no longer starts two runs
  (409) — and a manual task stays on after it runs. Hourly repeats keep their minute in half-hour
  zones (India, Nepal).
- A question and an approval in the same step no longer ask each other forever; a paused question
  comes back when the conversation is reopened.
- Lines queued in a conversation are delivered when you come back to it, even if its run finished
  while you were elsewhere; a reply never starts in the conversation you switched to while sending.
- Send is no longer stuck disabled after a stop during compaction; a watched run from another tab
  is not drawn twice, and shows its text while that tab is in the background.
- Accessibility: the tool pane takes and returns focus and closes on Escape; picking in a question
  form keeps keyboard focus; the "new group" field is no longer inside a button.

## 2026-09-28 (later still) — project documents found, small edits to big files, a quieter transcript

### Fixed

- **search_docs in a project** searches the project's own sources (see be470b9) — it answered
  "nothing has been indexed" in a project holding the document. Project context is also sized to
  the model's window, filtered to real matches, and cached when it fits whole.
- **Fixing part of a big file** no longer means rewriting all of it. `update_file` takes `edits`,
  `[{find, replace}]` — each find exact and unique, all or nothing — so a header fix to a 40 KB quiz
  sends a few lines instead of 40 KB that a free model's reply was cut off partway through.
- **"Waiting for the model — it has to queue"** no longer shows while the model is plainly
  thinking or writing: the line is cleared the moment reasoning, text or a tool call arrives. The
  status line under the transcript is dropped for tools too — each card's own mark spins (brand
  purple) while it works, and that is the one sign.
- The **Scheduled list in the sidebar** is gone: a handful of tasks pushed the conversation history
  off the screen. Scheduled work lives on the Scheduled page.
- The project page lays itself out by the room it has, so opening the side panel no longer squeezes
  the work column to a sliver.

### Added

- **Tools used, as connectors.** The side panel's Context lists the tools this conversation used —
  Web search first — beside the connected services. Pressing one opens every call in the panel:
  one group per message that asked, each group folding, each result a link with its site.

## 2026-09-28 (night) — every interruption has a Continue; Outputs and Context in the side panel

### Added

- **Continue after any abrupt stop.** A provider error, every key refusing, a connection that
  would not come back, a stall — each now leaves a note with a solid ↻ Continue button, not only
  the tidy limits. Continue picks up from the last saved step, and the server tells the model what
  happened: carry on from where it stopped, use what the steps above already did, and do not send
  anything a second time (`CONTINUE_NOTE`, for that request only).
- **A stall is detected.** A provider that accepts a request and then goes silent is given up on
  after 150 s before its first word, or 90 s between words (`STREAM_STALL_FIRST_MS`,
  `STREAM_STALL_MS`), and graded as a provider hiccup: retried, then reported with Continue.
  Rotating to the next key on a dead or rate-limited one was already there.
- **Outputs and Context in the side panel**, under the plan. Outputs lists every file made in this
  conversation, newest first, opening in the viewer. Context lists what the assistant reads from —
  the project's files, connected services, skills, MCP servers — each group only when it has
  something, the section only when any group does. Both fold.
- **Save to Google Drive** in the viewer's ▾ menu once Drive is allowed (Word, Excel and PowerPoint
  become Docs, Sheets and Slides), and **Open in a new tab** for a PDF, picture or page when no
  computer is paired.

## 2026-09-28 (evening) — compacting you can see and trust; a provider hiccup retried

### Fixed

- **An error sent mid-stream by the provider** ("JSON error injected into SSE stream" from
  OpenRouter) carries no HTTP status, so it was graded fatal and ended the turn. It — and
  overloaded / terminated / premature-close errors — is now a provider hiccup and retried.
- **The context ring stayed full after compacting**, and the next turn compacted again, a few
  messages at a time (27, then 7, then 3): the measurement kept reading the last billed figure,
  which described the transcript before the fold. After a fold it now measures what is actually
  sent — the summary and the kept turns — so the ring drops the moment the fold lands, and
  auto-compaction counts the live transcript, not every message ever sent.
- The Projects page cards: the title was indented and the ⋮ showed as a dark square — rules for a
  project's source cards shared the `.card` class and leaked onto them. They are scoped now.

### Changed

- Compacting is a bar above the composer that fills while the summary is written, turns green
  at the end, then gives way to a "compacted — carry on" notice. Sending waits for it. The summary
  is no longer drawn in the transcript — it is the model's working memory, not part of the
  conversation. "Compact now" is disabled while compacting and until a quarter of the window is in
  use again (the server refuses below 25% too).
- The context ring is purple again while there is room (amber, then red, as it fills).
- The Projects page cards are glass and lift a little under the pointer.

## 2026-09-28 (later) — setup in two steps, outputs as a row of pages, a glass project page

### Changed

- Setting something up is two steps that bend to what is known: a form for preferences
  ("Continue setup"), then a form showing **a preview of what will exist** — title, when, what it
  covers, an amber "Not active yet" badge — with only what is still missing (usually the address)
  and "Confirm". Either step is skipped when its answers are already in the message. The same
  guidance now applies to an email or repeat typed in an ordinary conversation, not only from a
  shelf. `ask_options` takes a `preview`.
- A project's **Outputs** are one row of cards, newest on the left, scrolled sideways with an arrow
  only on a side that has more. Each card shows its file: an HTML page running (sandboxed, no
  network), a document's opening lines, a picture. Cards lift on hover and open in the viewer.
  Previews load as they scroll into view.
- The project page is glass: the starter, the side column, source cards, conversation rows.

## 2026-09-28 — setting something up by describing it actually sets it up; forms and a better picker

### Fixed

- "Describe it to the assistant" from the Scheduled or Workflows shelf — and any message that plainly
  asks for a repeat ("mỗi sáng gửi tôi…", "every Monday") or an email — now hands the model
  `schedule_task` / `workflow_write` / `send_email` before its first step. They were deferred behind
  `load_tools`, and a small model would rather chat about the digest than fetch the tool, so the
  setup never happened. The shelf notes now say to set it up in this turn, never as a draft only.

### Added

- `ask_options` can be a **form**: `style: "form"`, a `title`, a `submit_label` ("Continue setup"),
  and fields of `kind: "email"` or `"text"` alongside the choices — every question on one card with
  one solid button, required fields and email addresses checked before it sends. The answer is
  drawn back as the person's own bubble in the transcript, live and after a reload.
- The question picker reads like a modern one: numbered rows, a single choice answers and moves on,
  a last row with a pencil where you type your own answer and a send arrow appears, and ↑/↓, Enter
  and the number keys work.

## 2026-09-27 (late) — Google, and colours that mean what they mean everywhere

### Added

- **Google connector** (OAuth): Gmail, Calendar, Drive, Docs, Sheets, Forms, Tasks and Contacts.
  The deployment owner sets `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` once
  ([docs/google.md](docs/google.md)); each account ticks products and signs in. Eight tools, one
  per product with an `action`, offered only for the products actually granted, deferred behind
  `load_tools`. Reads are ordinary, every write is sensitive and shown first. The sign-in state
  is signed, bound to the account and the browser, and expires in ten minutes; the token is only
  ever sent to `*.googleapis.com`; access tokens refresh themselves; disconnecting revokes the
  grant at Google. Email subjects cannot smuggle headers; email and document text comes back
  marked untrusted.
- **Google Search** in the web-search chain, through Gemini grounding on a Gemini key (deployment
  or the account's own), second after Exa. Silent when there is no key.

### Changed

- Semantic colours follow the conventions people already know, instead of the brand purple for
  everything: new `--ok` green for done ticks, "On"/"Đang bật" badges, connected, saved, switches,
  success toasts and healthy meters; blue for links, in-progress rows and checkboxes; amber only
  for warnings (tool names are no longer amber); red for errors. The brand purple stays for brand
  things — selection, focus, primary identity.
- The schedule card's tick is green and its pill is a solid white, bold, full-width button.

## 2026-09-27 (night) — a schedule you adjust beside the conversation

### Changed

- The card a new scheduled task or workflow leaves in the transcript is laid out like a
  confirmation people now expect: a heading, then a card with the name and an "On" badge,
  the time, how often and in which zone, the next run, the end date if any, and what it
  will do (the task's instructions, or the workflow's steps) — and under it a round grey
  pill that opens it.
- The pill opens an editor in the side panel for **workflows as well as tasks** (a workflow
  used to open its full-screen form). Name, instructions, permissions, repeat, time (quarter
  hours, plus the current one if it is off the grid), weekday, day of month, minute, time
  zone and end of repeat are changed in place and saved as they change; the card in the
  conversation follows.

### Added

- A repeat can stop on a date: `ends_on` on tasks and workflows (schema 23). The run whose
  next occurrence would fall after that date — read in the row's own zone — retires the
  schedule the way a one-off does. An end date before the next run is refused.
- `PATCH /api/tasks/:id` and `PATCH /api/workflows/:id` accept `schedule` —
  `{ frequency, time, weekday, day, minute }` — and `endsOn`. The existing `frequency` and
  `when` forms are unchanged.

## 2026-09-27 (evening) — an everyday toolbox

Branch `feat/tool-library-2026-09-27`.

### Added

Ten tools for the questions a model should answer from a lookup or a calculation rather than
from memory. All are free with no key, all are deferred — listed in `load_tools` by one short
sentence and sent in full only to a turn that asks — so an ordinary turn costs 144 more tokens,
not ten schemas. Everything from outside comes back inside the untrusted envelope.

- `date_calc` — days between dates (and working days), date plus days/months, weekday and ISO
  week, the Vietnamese lunar calendar both ways (Hồ Ngọc Đức's algorithm; can chi names), a
  clock time moved between zones across daylight saving, and public holidays by country — with
  Tết and Giỗ Tổ computed, because the holiday service leaves Vietnam's lunar ones out.
- `convert_units` — length, weight, temperature, area (sào, mẫu, ha), volume, speed, time, data
  size, energy, pressure, power.
- `market_data` — crypto (CoinGecko) and stocks, indices and commodities (Yahoo Finance):
  US tickers, HOSE listings, VN-Index, VN30, gold, oil. Marked as possibly delayed.
- `place_lookup` — a place on OpenStreetMap, or the distance between two, straight and by road.
- `read_feed` — the latest items of an RSS or Atom feed.
- `text_tools` — count, hash, base64/URL encoding, UUIDs, JSON checks, regex, diff, slugs,
  Vietnamese accent stripping, case.
- `analyze_data` — describe, group-total or rank a CSV or JSON table, inline or attached;
  reads `1.234,5` and `1,234.5` alike.
- `make_qr` — a QR code image in the conversation.
- `http_request` — any REST call; GET and HEAD run, anything that writes asks first.
- `encyclopedia` — a Wikipedia summary and link, in Vietnamese for a Vietnamese query.

## 2026-09-27 (later) — work that runs on time, in one place, and says so

Branch `fix/realtime-runs-2026-09-27`.

### Added

- **`world_facts`** — the current time and date, the weather for a place (now and three days), and
  exchange rates, looked up live from Open-Meteo and open.er-api.com. No key, read-only, so it runs
  without asking. The system prompt's date is now read in the account's own zone rather than UTC,
  which was yesterday's date in Vietnam until 07:00.
- **A mode chip when a workflow or scheduled task is set up by describing it.** "Describe it to the
  assistant" on either shelf opens a chat marked "setting up a workflow" (or "a scheduled task"); the
  first message carries that to the server and the model is told which tool files it on which shelf.
- **`/api/cron/run-tasks?background=1`** answers `202` at once and finishes under Vercel's
  `waitUntil`, so a free outside pinger (cron-job.org) can drive the queue every few minutes. The
  README says how; without it Hobby only runs due work once a day or while the app is open.

### Changed

- **A scheduled task or a workflow keeps one conversation.** Each run adds to the one the last run
  wrote into, rather than making another; a deleted one is made again.
- **Opening a conversation something is running in follows it** — the request, the steps and the
  reply appear as each is saved, where before only the finished result showed. Run now goes straight
  to that conversation.
- **The reasoning is a card**: folded, a window on its newest lines, faded at the edges; open, the
  whole trace, with the words just arrived glowing. The title shimmers while it is still thinking.
- **Email: each briefing section is one card**, its "Sources" line included, and a sentence-long
  value is no longer set in bold. Commas between linked sources are kept.

### Fixed

- **The same email could be sent twice** — a step told to "put it in an email" sent it, then the
  next step sent it again. An identical email (same recipients and subject) accepted in the same
  conversation in the last 20 minutes is refused unless the user asked for a copy.
- **The email's title was black on the purple header in the Gmail app's dark mode**, which inverts
  text colours but not gradients. The header text is layered so it stays white there.

## 2026-09-27 — a schedule you set up is a card you can open

Branch `feat/schedule-card`.

### Changed

- **Setting up a scheduled task or a workflow draws a card in the conversation**, not only a
  sentence: what was set up, how often in words ("every weekday at 07:30", never `weekdays 07:30`),
  the time zone it fires in, and a pill at the foot — "every weekday at 07:30 · Next: 29 Sep, 07:30 ·
  Morning briefing" — that opens it. A task opens on its own page, where the time, the instructions
  and Run now are; a workflow opens in its form. The sentence used to scroll away and lead nowhere:
  changing the time meant finding the Scheduled shelf, finding the row, and opening it. The next run
  is shown in the task's own zone, so a 07:30 Hanoi briefing reads 07:30 wherever it is opened from.
  The card is stored on the tool result, so reopening the conversation redraws it; a turn that
  creates a workflow and then updates it shows one card, the latest.
- **Asking for something already set up shows the existing one as that same card**, marked as
  already there rather than just made, above the keep / change / add another / cancel question — so
  the person can see what they are being asked about.

### Fixed

- **The duplicate-workflow notice listed every step as "[object Object]".** A stored step is
  `{ instruction }`, and the list read a field that does not exist.

## 2026-09-22 (later) — what the screenshots showed

Branch `fix/project-memory-sheet`. Follow-up to the entry below, made after seeing the screenshots
that went with the original report.

### Fixed

- **Changing the language left the sidebar's own headings in the old one.** "CONVERSATIONS" stood in
  English over an otherwise Vietnamese sidebar until the conversation list happened to refresh for
  some unrelated reason: those headings are appended by script rather than carried on `data-i18n`
  nodes, so `applyI18n` could not reach them. The same repaint that fixed the four openers now
  covers them.
- **"This conversation is running. Stop it first."** said to stop it and not where. Now that a turn
  survives a refresh, that refusal is met far more often — and at exactly the moment the page has
  just reloaded, which makes it read as a fault. It names the Stop button above the composer.

### Changed

- **Output moved into the work column**, between the composer and the conversations that produced
  it, and is drawn as cards rather than a list of filenames. The right-hand column is what the work
  *reads from* — instructions, memory, the shelf of sources — and a finished report is not a source,
  it is the point. A project that has made nothing draws no heading at all.
- **The Memory card has a "View memory" button**, and behind it every note in full with a Delete on
  each. A note is read into every future conversation, so a stale one is not clutter — it is a wrong
  fact being repeated, and until now the only way to be rid of one was to ask the assistant to call
  `memory_delete` and hope it picked the right key. Two presses to delete, like everything else
  destructive here. Deleting a project note that was shadowing an account note of the same name
  reveals the account one rather than taking both.

## 2026-09-22 — a turn that survives a refresh, and a project that remembers its own way of working

Branch `fix/run-survives-refresh`.

### Fixed

- **Refreshing the page mid-answer threw the answer away, and sending again was refused.** A closed
  socket was read as "stop", so a reload, a locked phone or a shut laptop lid killed work that was
  minutes in; what came back was a transcript frozen at the last saved step, with no spinner and
  nothing saying whether anything was still happening. It now asks the run's lease instead of
  assuming: the lease cleared means somebody pressed stop and the run ends at once; the lease still
  held means the browser simply left, and the loop carries on writing steps. Reopening the
  conversation is told the run id it needs to walk back into that same turn, so the rest of it
  arrives live and step by step rather than in one lump at the end. A tab of the same browser that
  is already narrating the run is followed rather than superseded, so a second tab cannot stop an
  answer somebody is reading.
- **A model withdrawn by its provider stayed in the picker for ever, and an account pinned to one
  could not send anything at all.** The library only ever grew. A refresh now forgets what its
  source has stopped listing — per provider, and only for a source that actually answered, so an
  outage cannot empty the library. The failure itself reads as a sentence too: aggregators announce
  a withdrawal in the *body* of a 404, chattily ("Thank you for participating in the Stealth Ox
  Alpha testing period…"), and that reached the transcript verbatim, in English, on every attempt.
  It now says which model went, that nothing the user did caused it, the successor the provider
  names, and where to change it — in Vietnamese for a Vietnamese account.
- **Vietnamese was drawn wrong on the project and shelf titles.** They were the only serif in the
  app, set in Georgia, which stops at Latin Extended-A — so every letter carrying a Vietnamese tone
  mark fell out of the font and was drawn by whatever the browser found next. "luật thương mại quốc
  tế" rendered with five letters in a different typeface, off the baseline. The stack is now one
  that covers Vietnamese.
- **A conversation filed under an unpinned project appeared nowhere in the sidebar.** The project
  section lists only pinned projects and the conversation list took only chats with no project at
  all, so anything in between fell through both. Filing something is not hiding it: the heading is
  filtered, the work is not.
- **The four openers on a blank screen stayed in the old language until a reload.** They were
  evaluated once at import time. They are read from the dictionary when they are drawn now — which
  matters because a blank screen is what somebody is most likely to be looking at while changing
  the language.

### Changed

- **A project keeps its own memory, underneath the account's.** "Cite the article number" is true of
  a law project and false of the deck beside it; pooled into one account-wide list those contradict
  each other. A note learned inside a project is filed under it and read back by its conversations;
  the account's notes still apply everywhere, including inside. A name in both is the project's —
  the narrower context is the more specific instruction. `scope: "account"` files a genuinely
  general fact from inside a project. The project page marks each note with where it lives.
- **A project page shows what the project produced.** The shelf listed the documents put *in* and
  nothing of what came out, so last Tuesday's report lived only in the transcript that wrote it.
  Pressing one opens it in the same panel the transcript's own file cards use.
- **A conversation row in a project says when it was last spoken in, not how many messages it
  holds.** Scanning a project is a search through time; a count sorts you nowhere.
- **Asking twice for the same scheduled task or workflow no longer makes a second one.** Two jobs
  doing the same work arrive twice, and cancelling one leaves the other running. The tool declines,
  shows what is already there, and asks with buttons — keep it, change it, add a second anyway, or
  cancel. Nothing is decided for the user, and a second one is still available to anyone who wants
  it.
- **Two chips left the header.** "Add a computer" was a permanent invitation to a thing most
  accounts do once or never, and the project chip named the project a second time — both in the one
  row that also has to hold the conversation's title, which they overran on a narrow window.
  Pairing lives in Settings → Computers, where somebody looks for it; the breadcrumb left of the
  title is the project, and goes there.
- **The four openers are glass on the accent rather than grey tiles**, and they say what most people
  actually open this for: research that keeps its citations, a file read and charted, the working
  folder on your own machine, and work that runs on a clock without you.

## 2026-09-21 — a galaxy instead of a green, and a schedule that keeps its time

Branch `fix/web-fetch-documents`.

### Fixed

- **A scheduled task or workflow only ran again the next day, whatever time it was set for.** The
  overdue sweep fired exactly once, when the page loaded, and the only other trigger is the cron —
  which on the free plan is one tick a day. So a task set for 07:30 ran at 07:30 only if somebody
  happened to open the app at 07:30. It now sweeps every minute while the tab is visible, and on
  returning to the tab; the daily cron stays as the backstop. Skipped entirely while hidden, because
  a background tab is not a cron job.
- **Running one by hand could make it run again automatically a moment later.** `next_run_at` is
  usually already in the past when you press Run now, so the next sweep saw it as due. Both Run now
  paths move the schedule forward before starting, so the worst case is a skipped occurrence rather
  than a surprise repeat of a job that sends email.
- **The composer drew two focus rings** — the rounded box's own glow, and the global
  `:focus-visible` outline landing on the textarea as a hard rectangle inside it. The rectangle is
  gone; every other control keeps its focus ring.
- **A sources line linked to the front page, not the article.** In a "Sources:" / "Nguồn:" line a URL
  now reads as the outlet alone — `nhandan.vn` — while still pointing at the page it came from,
  which is the entire purpose of citing one. Elsewhere a link keeps its path, because a link in the
  middle of a sentence is usually the point of the sentence. `send_email` now tells the model to
  write full article URLs there.

### Changed

- **Both side panels can be dragged, and double-clicked back to their default.** The width is
  remembered, the handle is a real `separator` a keyboard can move with the arrow keys, and Home
  resets it. Bounded at both ends, so a panel cannot be dragged to nothing or made to swallow the
  window.
- **The accent is a galaxy gradient that drifts** — violet through magenta to cyan — on the primary
  button, the composer's focus ring, the active conversation's bar and the panel handles. `--accent`
  stays a solid colour for the many things that need one; `--galaxy` is the same identity as a
  moving surface, for the places big enough to show it. Still gradient, but still, under
  `prefers-reduced-motion`.
- **The opening question keeps the colour it had.** It is the first thing anybody sees and it was
  already right, so its two colours live in tokens of their own where a future change to the accent
  cannot drag it along by accident.

## 2026-09-20 — a big file is shrunk rather than refused

Branch `fix/web-fetch-documents`.

### Fixed

- **`Unexpected token 'R', "Request En"... is not valid JSON`** on any upload over about 3MB. That
  was the *host* refusing the request body at the edge, before a line of this app's code ran, with a
  plain-text `Request Entity Too Large` that `JSON.parse` then choked on. Errors that are not JSON —
  an edge refusal, a gateway timeout, a proxy error page — now read as what they are.
- **The declared 5MB limit was never reachable on the deployment.** Base64 inflates bytes by a third
  on the way out, so a 5MB file is a 6.7MB body and the host's ceiling is ~4.5MB. The browser now
  holds files to 3MB of *file*, which is what actually survives the trip.
- **An oversized file is made to fit instead of refused.** A photo is re-encoded at 1600px — more
  than any vision model reads, and routinely 44MB → 0.9MB. An oversized PDF is sent as the text
  inside it, read by the pdfjs already here for thumbnails; that is what every model on the OpenAI
  wire format would have been given anyway, so for most of the library nothing is lost but the
  layout — and the chip says so rather than leaving somebody to wonder. What genuinely cannot be
  shrunk, like a .pptx, is refused with its size, the limit, and what to do.
- **The composer's gradient covered the transcript's scrollbar** — most visibly when the
  conversation is long, the thumb is short and sitting at the bottom, which is exactly when somebody
  looks for it. The dock now stops short of it by the scrollbar's measured width (zero on the
  overlay scrollbars macOS and phones use), and its fade turns solid later.
- **The sidebar's two lists both claimed the free space**, so a long conversation list squeezed
  itself into half the height while the scheduled list sat empty above it. Scheduled work sizes to
  its content and is capped; the conversations take what is left.

### Changed

- **Section headings stay put while their own section scrolls.** Scrolling into the middle of a long
  list left you looking at rows with no way to tell whether you were inside a project, inside a
  group, or in the ordinary list — the one question a heading exists to answer.
- **The sidebar lists the twenty most recent conversations**, with "View all" for the rest. Past
  about twenty it stops being something you glance at. The order is by when something was last
  *said*: pinning, archiving and grouping deliberately do not move a conversation, because none of
  them mean it moved on.

## 2026-09-20 — a project's conversations live under the project

Branch `fix/web-fetch-documents`. Schema 21.

### Added

- **The sidebar files a project's conversations under it**, above the ordinary list, each project a
  heading you can fold. Mixed into one flat list, a project was a folder you could put things in and
  then never see the inside of: the shelf knew what was filed where, and the sidebar — the thing
  actually used to move between conversations — did not. Sections are open by default, because a
  sidebar that hides conversations until you find the right heading to click has lost the list it
  exists to be; folding one is a deliberate act and it sticks.
- **One menu of everything you can do to a conversation**, offered from two places: the ⋮ on its
  sidebar row, and a new chevron beside the title. Built from one description rather than written
  twice — two hand-written copies is how one of them ends up missing "Remove from project" for a
  year. The row leads with "Open in new window"; the title leads with "Schedule", because the
  conversation is already open and the useful offer is work like this, later.
- **Change project** opens a searchable panel beside the menu, ticking the one it is already in. The
  search doubles as the way to make a new one: a separate "New project" entry would be a second road
  to the same place, and the one nobody uses goes stale.
- **Move to group.** A group is a name somebody invents; the set of groups is the distinct set of
  names in use. The consequence is deliberate — moving the last conversation out of a group is what
  ends it — because a table would buy empty groups and a lifecycle to manage them, for a feature
  whose entire job is putting a few rows under a heading.
- **Archive, and mark as unread.** Archiving is not deleting, and the distinction matters precisely
  because they sit together in the same menu: it is what somebody reaches for when they are not
  sure, so it is genuinely reversible. "Mark as unread" is a note to yourself that a conversation is
  not finished with; nothing sets it automatically.
- The conversation header names the project it is filed under, and goes there.

### Fixed

- **The row menu's keyboard shortcuts were positions, not letters** — `{ p: 0, r: 1, d: 3 }` — which
  was right for a three-item menu and silently wrong the moment it grew: `d` would have stopped
  meaning Delete and started meaning whatever landed in slot three. They are read off each item now.
- **`updated_at` no longer moves when a conversation is archived, grouped or marked unread.** The
  sidebar orders by it, so those actions sent a conversation to the top of the list — the opposite
  of what all three mean.

## 2026-09-20 — a project schedules its own work

Branch `fix/web-fetch-documents`. Schema 20.

### Added

- **A project has its own Scheduled section.** A task made there runs *inside* the project — same
  standing instructions, same shelf of sources. Without that, "summarise this week's filings" set up
  from a project answered from nothing at all, which is worse than failing because it looks like it
  worked. `ON DELETE SET NULL`, so deleting a project leaves its tasks running as ordinary ones
  rather than silently taking them with it.
- **The task form asks with menus instead of a typed time.** Frequency is Manual, Hourly, Daily,
  Weekdays, Weekly or Monthly, and each says underneath what it actually means — "Hourly" chosen at
  09:30 means half past every hour, which a dropdown alone does not tell anybody. The written form
  (`fri 16:00`) is still what the agent's own `schedule_task` tool speaks, because a menu that could
  only express a third of the schedules would be a worse tool.
- **Manual is a real option**, not a repeat scheduled so far ahead it never fires. It stores no cron
  and no next run, and the due query — `enabled AND next_run_at <= now()` — matches neither, so it
  waits for Run now and nothing else.
- **Permissions, per task.** A run happens with nobody watching, so "pause and ask", "stop only at
  something that could do real harm" and "never pause" are genuinely different decisions rather than
  a preference. Each option says what it does at 3am. Unset means the account's own default.
- **A task has its own page** — the instructions it will follow, the project it answers from, how
  often it repeats, what it may do, its last run — with Run now, pause and delete. Run now is the
  only way a manual task ever runs, and the fastest way to find out whether a scheduled one does
  what you meant without waiting until morning. It opens the conversation the run wrote, because
  that is the output.
- **The sidebar lists scheduled work of its own**, above the conversations: a scheduled task is not
  a conversation you had, it is something that will happen. It refreshes on returning to the tab, so
  a task the assistant scheduled itself, or one added from a phone, appears without a reload.
- **A magnifier on a project's Context.** Cards are right for twenty sources and wrong for two
  hundred; past that the only question is "where is the one called X". A search box, a list, and the
  file itself beside them with the same download the card preview offers.

## 2026-09-20 — a project's shelf shows what is on it

Branch `fix/web-fetch-documents`. Schema 19.

### Added

- **A project source keeps the file it came from.** The bytes used to be read once for their text
  and dropped, which made the shelf a list of filenames: nothing to look at, nothing to open, and no
  way to get back what you uploaded. The original is now stored in the attachments table — the one
  that already has a sweep and a route that serves under `default-src 'none'` — and a source is
  drawn as a card with a picture of itself: an image scaled down, or a PDF's first page. Pressing
  one opens it large, and the original is one press away from there.
- **A picture can be a project source.** It used to be refused, on the reasoning that a source is
  something an answer can cite. What that missed is that half the library can *see*, and a diagram
  on the shelf is worth more to those models than the paragraph describing it. An image carries no
  text, so it never competes for the passage budget the quotable sources share; it rides on the
  question as a real picture instead, capped at four so a shelf of screenshots cannot quietly make
  every turn expensive. A model with no eyes is told there was a picture rather than left to answer
  as though the shelf were empty.
- **Sources can be selected and removed together.** Ticking one opens a bar with a count, a
  select-all and a delete; nothing offers to delete until asked, because a shelf is mostly read.
  Removing a source now also removes the original it kept, which would otherwise be a file nobody
  can reach counting against storage forever.
- `scripts/vendor-pdfjs.js`, and `public/vendor/pdfjs` — 1.7MB of pdfjs loaded **only** by someone
  adding a PDF to a project, to draw its first page once at upload. In the browser because pdfjs
  renders to a canvas and a canvas in Node is a native module, which a free serverless deployment
  cannot have. `test/projects.test.mjs` fails when the copy drifts from the installed package.

## 2026-09-20 — runs survive leaving, PDFs are read, steps read as sentences

Branch `fix/web-fetch-documents`.

### Fixed

- **Leaving a conversation mid-answer killed the answer.** Switching chats aborted the stream, which
  closes the socket, which the server takes as "stop this run" — so a glance at another conversation
  ended the work. Coming back showed a transcript frozen mid-thought with no sign of whether
  anything was still happening, then the whole finished reply appearing at once some minutes later.
  A run now owns its own element and every handler draws into that, so navigating away merely
  detaches it: the fetch stays open, the lease stays held, the model keeps working, and returning
  re-attaches it mid-sentence. The composer, the stop button, the status line and the queue all
  follow the conversation you are looking at.
- **Two conversations can now answer at once.** They cannot reach each other's nodes, so the bug
  that made aborting necessary — one run's prose grafted into another's transcript — is not
  reachable by construction. Within a single conversation there is still exactly one loop, enforced
  by the server's lease; anything typed meanwhile queues, per conversation, as before.
- **A PDF could not be read on the deployment at all.** `Setting up fake worker failed: "Cannot find
  module '/var/task/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'"`. pdfjs reaches its worker
  with `import(this.workerSrc)` — a variable specifier no bundler can follow — so Vercel traced
  `pdf.mjs` and shipped it without the worker beside it, while a laptop with the whole package on
  disk worked perfectly. The worker is now imported by name, which both traces the file and hands it
  over through `globalThis.pdfjsWorker` so the dynamic import is never reached.
- **Four spinners said what one status line already said.** A turn with a reasoning block, a run of
  steps and two tool calls open spun a ring in each of them while the line under the transcript
  named the tool that was working. A card in progress is now the one with no tick — a hollow ring
  the same size, so nothing shifts when the tick lands, and nothing moving.

- **An answer that arrived as reasoning was hidden inside "Reasoning".** Some models — the free
  reasoning ones on OpenRouter especially — put the whole reply on the non-standard `reasoning`
  field and leave `content` empty. The turn ended with a correct, complete answer folded into a
  collapsed block and an empty bubble beside it, which reads as the assistant having said nothing.
  When a turn has no prose and called no tool, its reasoning is now the reply — stored that way, so
  a reload agrees, and moved in the live view too. A turn that said something, or whose point was a
  tool call, is untouched: promoting that one would paste a private deliberation into the
  conversation as though it had been addressed to the user.
- **Every tool outside the browser and desktop families printed its own function name.**
  `skill_read {"name":"Writing a Word document"}` sat in the middle of a transcript otherwise
  written in sentences. All 93 tools now have a verb in both languages — "Read a guide", "Ran
  command", "Searched the web" — and `test/i18n.test.mjs` fails the build when a tool is added
  without one. The exact call and its arguments moved *inside* the card rather than going away, so
  "it passed the wrong path" is still something you can see.
- **`web_fetch failed: fdvn.vn returned 11014847 bytes, which is too large to read.`** An 11MB PDF
  was refused before a byte of it was read. The 8MB ceiling that stops a runaway page from filling
  the process was also the ceiling on a document, and the two are not the same problem: a page can
  be cut anywhere, a PDF cannot be cut at all. Documents now have their own 32MB ceiling and are
  read whole.
- **A fetched PDF or Word file came back as mojibake.** Anything that was not HTML was decoded as
  UTF-8 and pasted in, so the model paid for several thousand characters of binary in every
  following turn and could not read a word of it. `web_fetch` now opens a PDF, `.docx`, `.xlsx` or
  `.pptx` with the same readers an attachment goes through, and refuses bytes that are neither text
  nor a readable document instead of inlining them.
- **A page cut at the byte ceiling lost the sentence saying so.** The note was appended to the body
  and then sliced off again by `max_chars`. Both notes now go after the clip, and the truncation
  note says that calling again with a larger `max_chars` reads the rest.

### Changed

- `web_fetch` defaults to 60,000 characters for a parsed document and stays at 20,000 for a page:
  answering from the first third of an exam paper is the failure the tool exists to prevent. An
  explicit `max_chars` still wins, up to 200,000.
- The pulsing dot beside a running conversation in the sidebar is gone. It sat next to the bar that
  already marks the open row and duplicated the composer's own spinner. The list still knows what is
  running — it keeps refreshing every 5 seconds so a background run's title appears by itself.
- `extractPdfText` takes a `Buffer` as well as base64, so a freshly downloaded 30MB document is not
  encoded to base64 only to be decoded straight back.


## 2026-09-16 — background runs appear in the conversation list at once

Branch `feat/live-run-conversations`.

### Fixed

- **A workflow run halfway through its steps was missing from the sidebar**, which said "no
  conversations yet". The conversation existed from the start; the list only loaded on page load and
  after sending a message.

### Changed

- The chat list returns `running` for a conversation a workflow run, a scheduled task or a turn is
  working in, and lists such a conversation before its first message lands. Scheduled tasks record
  their conversation when they start (`markTaskChat`), not only when they finish.
- The sidebar marks running conversations with a pulsing dot (still under reduced motion, named for
  screen readers) and refreshes itself: every 5 seconds while anything runs, every 30 otherwise, never
  in a hidden tab, and at once on return. An unchanged list does not re-render, and no refresh happens
  while a conversation is being renamed or its menu is open. "Run now" on a workflow shows the
  conversation within a moment rather than when the request returns.

## 2026-09-15 — a NUL character no longer fails a step

Branch `fix/nul-in-stored-text`.

### Fixed

- **"unsupported Unicode escape sequence"** failed a workflow step whose web search read a page
  containing U+0000: Postgres refuses it in jsonb (as the `\u0000` escape) and in text columns. The store
  now removes it from every string before JSON encoding and from every text parameter, at the one
  query function all writes pass through. Text containing a literal backslash-u-0000 is untouched.

## 2026-09-15 (overnight) — galaxy look, the web logo, and no personal addresses

Branch `feat/email-galaxy-private`.

### Changed

- **Galaxy gradient replaces the green**: cards open with an indigo → violet → fuchsia header holding
  the logo, the kind's label and the title in white; buttons, section bars and a letter's top line use
  the same gradients, each with a solid fallback colour. Kind accents move into the same family; rise
  and fall figures keep green and red.
- **The web logo is in every email**, scaled to 96px and embedded as an inline (`cid:`) attachment by
  both the SMTP and Resend paths; without the file the image is left out rather than shown broken.
- **No personal email address in a message.** The footer names the sender only; Reply-To is no longer
  the person's address — replies come back to the business mailbox, or to the new `EMAIL_REPLY_TO`.
  The product tagline under the footer is gone: the brand is whatever `EMAIL_FROM` names.

## 2026-09-15 (late night) — every kind of email, laid out for what it is

Branch `feat/email-adaptive`.

### Changed

- **Sixteen kinds of email**, each with its own shape, colour and label: letter, thank-you, apology,
  follow-up and job application are written like a person's email; newsletter, report, announcement,
  alert, invitation, reminder, quotation, invoice, confirmation, meeting notes and welcome are
  labelled cards. `send_email` takes a `kind`; without one it is inferred from the subject and
  opening (whole words, longer phrases weigh more, one passing mention does not decide), then from
  structure.
- **Shapes documents are made of**: `Label: value` lines become a details card, a "Total/Tổng" row is
  highlighted, `- [ ]` becomes a checklist, a lone link becomes a button, `+x%`/`-x%` in a table are
  coloured.
- **Adaptive**: the footer and date follow the language the message is written in; dated kinds use
  the account's time zone; a first line repeating the subject is dropped; the inbox preview skips
  headings. Dark mode and phone spacing for Apple Mail and Outlook apps, with the inline light design
  standing on its own in Gmail.

## 2026-09-15 (night) — emails that look finished

Branch `feat/email-design`.

### Changed

- **`send_email` sends a designed email.** The body is Markdown, laid out by `server/mailTemplate.js`:
  a branded header, the date and subject as a title, section headings with an accent bar (a line
  written in capitals becomes one, capitals kept), lists, tables, callouts, quiet "Nguồn:/Sources:"
  lines, and a footer naming the sender with a reply hint — in Vietnamese or English. Tables and inline
  styles only, 600px wide, no images, fonts or scripts, so it renders the same in Gmail, Outlook and on
  a phone and carries nothing a filter scores as remote content. A plain-text part is sent beside it.
- **The password-reset email uses the same layout.**
- The tool tells the model to write Markdown, not HTML.

## 2026-09-15 (evening) — the app is Synapse; mail written to reach the inbox

Branch `feat/synapse-brand-and-inbox`.

### Changed

- **Renamed from AI Remote to Synapse** everywhere a person reads the name: the page, sign-in,
  onboarding, emails, server messages, the worker and launcher banners, the authenticator label for
  newly enrolled two-factor, and the author metadata of generated Word, Excel and PowerPoint files.
  `test/i18n.test.mjs` fails if the old name comes back.
- **Email From line is the deployment's name only.** "Lan Nguyen via …" <mailbox@gmail.com> looked
  like impersonation to spam filters. The person is now in Reply-To and a footer line.
- **Every text email has an HTML part** beside it, plain and escaped.

### Not renamed, on purpose

- The worker's autostart task (`AI Remote worker`) and the folder downloaded files live in
  (`AI Remote\files`): existing installs depend on those names.
- Browser storage keys, the `ai-remote` package name, install folders and the Vercel URL.
- Authenticator apps keep the label an account was enrolled with until two-factor is set up again.

## 2026-09-15 (later) — email for each person, and formulas that render

Branch `feat/email-per-user-and-math-render`.

### Fixed

- **`send_email` said "sent" when the provider refused.** `sendEmail` returns `{ ok: false }`
  rather than throwing, and the tool ignored it. A refusal is now reported as the email NOT sent,
  with the provider's reason.
- **Formulas printed as raw TeX.** `$…$`, `$$…$$`, `\(…\)` and `\[…\]` are typeset with KaTeX
  0.18.7, served from `public/vendor/katex` and loaded only when a reply contains one. Prices such
  as "$5 and $10" stay text.
- **Code under a bullet was mangled.** A fenced block indented under a list item renders inside that
  item; ``````lang code`````` on one line is inline code.

### Changed

- **`send_email` writes on the user's behalf.** `to` is optional — empty sends to the account's
  registered address — and accepts up to ten addresses. The From line names the person, and
  Reply-To is their address.
- **Gmail in two variables:** `GMAIL_USER` and `GMAIL_APP_PASSWORD`.

### Upgrade notes

- To send from the deployment's Gmail, set `GMAIL_USER` and `GMAIL_APP_PASSWORD` (an App
  Password) in the hosting environment and redeploy.
- `katex` is a dev dependency; after upgrading it run `npm run vendor:katex` — the test suite fails
  until the vendored copy matches.

## 2026-09-15 — Auto is OpenRouter's free router; a Languages tab; full translation

Branch `feat/auto-openrouter-free-languages`.

### Changed

- **Auto is `openrouter/free`.** It used to rank the library by a hand-kept family order and
  had a separate "prefer a model that reads images" setting. OpenRouter's router now picks a free
  model per message, including one that reads images, so the setting is gone. Auto needs an
  OpenRouter key; an OrcaRouter key alone no longer runs it.
- **Settings → Models is replaced by Settings → Languages.** The language choice moves out of
  Behaviour into its own tab. Adding a model by id and checking the built-ins lose their buttons;
  `POST /api/models` and `POST /api/models/audit` still work.

### Added

- **Complete Vietnamese.** Every label, hint, placeholder and tooltip in the page, every string the
  modules build (menus, cards, badges, statuses, the model picker), and the server's own sentences —
  HTTP errors, stream status and retry lines, approval reasons, connector help, MCP suggestions,
  stored workflow step errors.
- `server/i18n` translates at the response boundary from the `X-Language` header;
  `scripts/server-messages.js` lists every server sentence from the source.
- `test/server-i18n.test.mjs`, and a markup-coverage check in `test/i18n.test.mjs`.

### Upgrade notes

- The `autoVision` preference is ignored and no longer saved.
- `espree` is now a direct dev dependency (it was already installed through ESLint).

## 2026-09-14 — server and worker audit

Branch `audit/server-worker-2026-09-09`, from `main` at `3e8273e`. Every entry has a
ledger ID in `audit/ISSUE_LEDGER.md` with the evidence and the test that holds it;
`audit/RESULT.md` has the before/after measurements.

### Upgrade notes — read before deploying

- **Schema 18.** `chats.next_seq` is added and back-filled on first start. Nothing to
  run by hand; a database already at 18 skips it. (`ARCH-007`)
- **Worker: plain `http://` to an internet host is now refused.** `https://` works
  anywhere, `http://localhost` works, and a private-network address works with a
  warning. Set `ALLOW_INSECURE_SERVER=1` in `worker/.env` only if you accept the
  token and every command crossing the network unencrypted. (`SEC-032`)
- **Image generation uses `gemini-3.1-flash-image`.** Google shut down the Imagen 4
  endpoint the app used on 2026-08-17. Same Google key; checked against the SDK's
  types but **not yet run against a live key**. (`GAP-008`)
- **`openai/o4-mini` is substituted with `openai/gpt-5.6-terra` after 2026-10-23**,
  and the turn says so. (`GAP-009`)
- **Now asks first:** `schedule_task`, `workflow_write`, `skill_write`. (`SEC-027`)
- New optional variables, documented in `.env.example`: `MAX_TURN_TOKENS`,
  `RESEARCH_REPUTABLE_DOMAINS`, `ALLOW_INSECURE_SERVER`.

### Security

- Web pages, files, command output, GitHub and Notion text read by tools are marked
  as untrusted content at one exit, whichever path produced them. (`SEC-015`, `SEC-019`)
- The MCP http transport connects to the address it checked, closing DNS rebinding.
  (`SEC-016`)
- `python -c`, `node -e` and other interpreters launched as apps count as shells.
  (`SEC-017`)
- Server logs are redacted like replies. (`SEC-018`, `SEC-020`)
- An upsert can no longer cross an account boundary. (`SEC-021`)
- `export_pdf` can no longer print local files. (`SEC-022`)
- Read-only and plan mode refuse a changing tool even if the model names one it was
  not offered; an approval binds to the calls it was shown for. (`SEC-023`)
- A dangling link cannot carry a write out of the workspace. (`SEC-025`)
- A sub-agent runs only tools it was offered. (`SEC-026`)
- Re-pairing a computer to another account clears the last account's background
  commands and browser session. (`SEC-028`)
- One MCP server with a badly named tool, or two servers whose names reduce to the
  same id, no longer break every turn. (`SEC-029`)
- Under the `auto` policy, one turn sends at most five unapproved messages.
  (`SEC-030`)
- Credentials on the clipboard are redacted before the model reads them. (`SEC-031`)

### Correctness and reliability

- After auto-compaction the model keeps the recent turns and the question, not just
  the summary. (`ACC-007`)
- Vietnamese national press counts as a reputable source in research. (`ACC-006`)
- A tool call whose arguments were cut off is refused, not run on defaults; every
  call is checked against its schema first. (`AUTO-005`, `GAP-004`)
- An unattended run that was cut off is no longer recorded as ok. (`AUTO-006`)
- Resuming never repeats a call that may already have happened. (`AUTO-007`, `AUTO-008`)
- Pressing Stop stops the command on the computer, downloads and indexing included.
  (`AUTO-009`, `CODE-017`)
- Stopping keeps the half of the answer already shown. (`CODE-016`, `CODE-018`)
- Writing one memory note no longer erases the others. (`CODE-023`)
- A schema upgrade that fails part way on a local install leaves nothing half built.
  (`ARCH-009`)
- Sub-agents are only offered connectors the account has linked. (`CODE-026`)

### Cost and performance

- A per-turn token ceiling on shared keys (`MAX_TURN_TOKENS`). (`PERF-009`)
- A model that states no output limit gets a cautious budget, not 32,000.
  (`PERF-010`, `PERF-013`)
- Indexing a folder takes two statements, not two per file. (`PERF-012`)
- Image generation books its token usage. (`CODE-024`)

### Tooling and repository

- The gate stamp is judged by source content, so documentation commits do not expire
  it; sub-agents are never blocked at Stop. (`CFG-018`–`CFG-020`)
- The brief reports branch protection as it really is; cutting a release counts as
  publishing. (`CFG-012`, `CFG-017`, `CFG-021`)
- The prompt carries a version fingerprint the eval pins. (`GAP-003`)
- Four route files git treated as binary are plain text again, with a test.
  (`CODE-025`)
- No tracked source file may contain a raw control byte. (`CODE-022`)
- `claude.md` renamed to `CLAUDE.md`; stale numbers corrected across docs.
  (`CFG-016`, `CODE-012`–`CODE-015`, `CODE-027`)
- Type-error ceiling 363 → 362. Coverage 61.06% statements / 75.21% branches /
  75.32% functions.

### Not done, and why

- `GAP-005` prompt A/B, `GAP-006` OpenAI strict mode, `CODE-021` booking abandoned
  streams: each needs a live key, spend, or data the provider does not report.
- `GAP-010` translated server errors and `GAP-011` a self-check pass in the agent
  loop are features awaiting a decision, not defects.

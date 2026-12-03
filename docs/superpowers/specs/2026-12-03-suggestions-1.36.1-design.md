# 1.36.1: a third free suggestion, CoArena may be suggested, its prices read right, every refused key says why, and no reply reserves the whole window (design)

**Status:** the owner's decisions of 2026-12-03, written down. The plan is `docs/superpowers/plans/2026-12-03-suggestions-1.36.1.md`.
- **Branch.** `suggestions-1.36.1`, in the worktree `D:/tmp/eph-patch`, from `main` at `42792ea` (1.36.0).
- **Why a patch.** The owner chose a separate patch, released now ("Bản vá riêng 1.36.1 ngay"). 1.37.0 (branch `cost-and-pictures-1.37.0`) pauses after its Task 1 and takes `main` back in once this is released.

**Source:** the owner, looking at Settings → People → Recommended models, asked: "tại sao không có choice model của coarena trong danh sách free model này và tôi muốn 3 top ranking thay vì 2 top".

## The owner's decisions (2026-12-03)

1. **Three free suggestions.** The administrators set a first, second and third free model (top 1, top 2, top 3), and the best paid model as today. The fallback chain becomes: each provider's own free pick, then top 1, top 2, top 3, then Auto.
2. **CoArena may be suggested ("Cho CoArena vào gợi ý").**
   - **The ruling it reverses.** This reverses the ruling of 2026-11-23 ("CoArena only when a person picks it") for suggestions.
   - **Where CoArena may now go:**
     - an administrator may set a CoArena model as top 1, 2 or 3, or as the best paid model;
     - a turn that falls back may land on one.
   - **What the owner was told before choosing:** CoArena keeps every prompt and reply, may license them in datasets, and nothing can be withdrawn. A suggestion is the model an account gets by default and the one a turn falls back to.
3. **Guests too ("Khách cũng dùng CoArena").** A guest follows the same suggestions in the same order, CoArena included. The guest paragraph of the privacy page and its consent change with it.
4. **No line in the turn ("Không, chỉ ghi trong trang quyền riêng tư").**
   - A turn answered by a suggested or fallback CoArena model looks like any other suggestion's.
   - What CoArena keeps is said on the privacy page and in the terms.
   - The model picker's existing CoArena note stays, for a person choosing it themselves.
5. **A CoArena pick per provider ("Có, thêm ô CoArena").** Settings → People's per-provider picks gain CoArena, beside OpenRouter, OrcaRouter, Google and Runcrate. An account whose followed key is CoArena's is suggested that pick.

## What stays as it is

These were not asked about, so they don't change:
- **Auto.** It is OpenRouter's router and is unchanged.
- **Incognito.** A conversation in incognito never falls back (1.36.0).
- **Google data.** CoArena never receives data read from a person's Google account (`googleData.js`, `mayReceiveGoogleData`).
- **The deployment key is free-only.** Paid models run on a person's own key only.
- **The shared-key rule.** The deployment's model keys, CoArena's now among them, are for guests, administrators and paid plans only (`maySpendSharedModelKeys`).
- **Borrowing a model to read a picture** (`server/vision.js` ~121). It still never borrows a CoArena model, because that is not a suggestion.
- **The new-models news** (`server/modelNews.js`). It still leaves CoArena out, because it is not a suggestion either.
- **CoArena's `POST /limits/requests`** is never called.

## Design

### A. Top 3

- **Stored.** The stored choice becomes `{ free, freeSecond, freeThird, paid, byProvider, version }`. `freeThird` defaults to null and may be cleared, like `freeSecond`. A choice stored before has no `freeThird` and reads as null.
- **Checked.** `setRecommended` checks it the same way: it must be in the library, and free.
- **The chain.** `suggestionFor` tries top 1, 2 and 3 in order. `fallbackFor` adds top 3 after top 2, before Auto.
- **The admin page.** A third row, "Third free model (top 3)". vi and en, in the style of the other two.
- **The model picker.** It marks the three free suggestions and the paid one. The README's "marks the three" becomes "the four".
- **The suggestion notice** (`suggestionNotice.js`). It reads a change of top 3 as a change, as it does today for top 2.

### B. CoArena may be suggested

The one rule is `mayBeChosenFor` (`server/providers/registry.js:810`), which every suggestion path asks. It is also asked by paths the owner did not open.

- **Split it in two.** Change CoArena's entry from `onlyWhenPicked: true` to two flags with one meaning each:
  - `keepsWhatItIsSent: true`: drives the model picker's note and the privacy page. Unchanged in effect.
  - `neverLent: true`: the paths the owner did not open still refuse it. That covers vision's borrowed model and the new-models news.
- **The paths that open, and must now allow CoArena:**
  - `recommend.js`: `suggestable`, `setRecommended`, `setProviderPick`, `PICK_PROVIDERS`, `pickRoute`, `followable`, the per-provider pick reader, `fallbackFor`'s `allowed`, `keyToOfferFor`'s `mayOffer`, and `recommendedWithLabels`;
  - `guests.js` `guestMayRun` and the guest's model choice;
  - `settings.js`: an account's default and `pickNeeded` (~254, ~293);
  - `sharedKeys.js`: the deployment's `COARENA_API_KEY` becomes a shared model key under the shared-key rule, free models only, within CoArena's limits;
  - `public/js/onboarding.js` ~302: the guide's model step may suggest the CoArena pick for a CoArena key.
- **Find every caller.** The plan greps every reader of `onlyWhenPicked` and `mayBeChosenFor` and lists, for each, whether it opens or stays shut, as above.

### C. What people are told

- **The privacy page.** It gets a new notice version after `privacy-2026-12-02`, with the re-consent it brings. These 1.36.0 sentences change:
  - **The guest paragraph.** "the message on Ephapse's keys, never CoArena" becomes: the message goes on Ephapse's keys, to the model the administrators suggest, which may be CoArena's.
  - **The fallback.** "never in incognito, never to CoArena" becomes "never in incognito". It also says that the administrators' suggestion may be a CoArena model.
  - **CoArena.** "only when the person picks it; never chosen for anybody or a guest" becomes: CoArena is used when a person picks it, or when the administrators suggest one of its models, for accounts and guests alike. It keeps every prompt and reply, may license them, and nothing can be withdrawn. A CoArena model that is a person's default takes their schedules, automations, bots, summaries and research with it.
  - **Section 9's summary** of the changes.
- **The terms.** They change wherever they say CoArena is used only when picked. If they do, they get a new version too.
- **Off limits.** Don't touch the Google sections or `about.html`.
- **The class grep.** Every sentence that says CoArena is never suggested, never a fallback, or never for guests changes too: the FAQ, `/docs/`, `public/changelog.json`, `CHANGELOG.md`, `README.md`, `docs/guests.md`, the locales and the server's sentences. Each is pinned.
- **Confidentiality (1.33.4).** Nothing a model reads names the service behind a tool. A model's own label in the picker and in the fallback line may say CoArena, as model labels do today.

### D. CoArena's prices, read in the unit it now uses (found live, 2026-12-03)

**What the live check found.** The owner added the Runcrate and CoArena keys and asked for a test (2026-12-03). `scripts/providers-check.mjs` ran once against both.
- **2026-11-23:** CoArena's `GET /models` priced DeepSeek V4.1 Flash 1017 at `"0.18"` / `"0.72"`, per million tokens.
- **2026-12-03:** the same row says `"0.00000018"` / `"0.00000072"`, per token. Its `overrides` (a dearer price from `min_prompt_tokens`) are per token too.
- **New fields:** each row also carries a `list_pricing`, about 1.67 times `pricing`.

**The cost of it.** The entry still says `pricePer: 'million'` (`registry.js` ~708). So `models.js` `rowFacts` reads every CoArena price a million times too small:
- the estimated cost of a CoArena turn is about nothing (`catalog.js` `estimateCost`);
- the price shown beside a CoArena model in the picker and on the admin's Recommended page is wrong.

**The fix.**
- **Read either unit.** A row whose prompt and completion prices are both below 0.001 is per token; otherwise it is per million. Real prices sit far from that line on both sides: CoArena's dearest per token is 0.00006, and its cheapest per million was 0.036.
- **Overrides** are read in their row's unit.
- **`pricing` stays what is read,** and `list_pricing` is not used. Which of the two CoArena bills, and which its $1 a day counts, is not confirmed. That is said in the release notes.
- **The library's stored prices** right themselves at the next library refresh. The release notes say so.
- **`providers-check.mjs`** reports the unit it saw and confirms the app reads it.
- **When a key is refused everywhere,** `providers-check.mjs` says so: "this key is refused at every address: it is mistyped or revoked; replace it". It no longer suggests changing `checkKey`.
- **The class.** A provider may change a unit again. 1.37.0's weekly shape check (item 8) covers price magnitude for every provider. That is recorded in 1.37.0's ledger.

### E. Every refused key says why, in the person's language (found from the owner's screenshot, 2026-12-03)

**What the owner saw.** The owner's own Runcrate key showed "Runcrate: key 1 was refused, trying the next one.", in English.
- **Why it was refused.** The owner's production log later showed the cause: `413 free_prompt_too_large`, on the own key and then the deployment key. That 413 came from the app's own `max_tokens` (section F), not from either key.
- **A separate finding.** The first live check got `401 invalid_api_key` for the Runcrate key in `.env`. The cause was two `RUNCRATE_API_KEY` lines in that file, one with a revoked key. The owner removed the duplicate, and the next run was answered.
- **What the notice told them.** It named neither cause, and that is this section's fault.

**Three faults in the app:**
1. **One sentence for every cause.** `providers/index.js` (~1057, 1069, 1083, 1162) says "{label}: {which} was refused, trying the next one." for a dead key, an account that needs a card or GitHub, terms not accepted, a limit, a missing credit and a rate limit alike. A person cannot tell what to do.
2. **A false promise.** It says "trying the next one" even when no key is left.
3. **No Vietnamese.** That sentence and "{0}: every key is rate limited. Waiting {1}s." (~793) have no line in `server/i18n/vi.js`.
   - **The cause.** `scripts/server-messages.js` reads `error`, `message`, `reason`, `help`, `placeholder`, `hint` and `blurb`, never a notice's `text`. So `server-i18n.test.mjs` never saw any notice.

**The fix.**
- **The extractor.** It also reads the `text` of an object whose `type` is the literal `'notice'`. The two missing lines then fail `server-i18n` red first.
- **One sentence per cause.** Each says what to do where the person can act. None promises a next key: what is tried next shows its own line.

  | Cause (classify's kind) | Own key | Deployment key |
  |---|---|---|
  | KEY_DEAD, not expired | `{0}: {1} was not accepted. It may be mistyped or revoked: check it in Settings → Providers.` | `{0}: the deployment key was not accepted.` |
  | KEY_DEAD, expired | `{0}: {1} has expired. Make a new one on {0} and add it in Settings → Providers.` | `{0}: the deployment key has expired.` |
  | REFUSED `card` | `{0} refuses {1} for free models: its account needs a card on file, or a GitHub account at least 30 days old.` | `{0} refuses the deployment key for free models.` |
  | REFUSED `github` | `{0} refuses {1} for free models: its account must have a GitHub account linked.` | (as above) |
  | REFUSED `terms` | `{0} refuses {1}: its account must accept the API terms on {0}'s site.` | `{0} refuses the deployment key until its account accepts the API terms.` |
  | REFUSED `too_long` | `{0}: this conversation is too long for the free models on {1}.` | `{0}: this conversation is too long for the free models on the deployment key.` |
  | REFUSED any other cause (`credits`, `model`, `billing`, `permission`, `not_allowed`, …), and UNPAID | `{0}: {1} cannot run this model.` (the end-of-turn error, `refusalError`, already says the cause in full) | `{0}: the deployment key cannot run this model.` |
  | CAPPED | `{0}: {1} has reached a limit set on it.` | `{0}: the deployment key has reached its limit for now.` |
  | RATE_LIMITED, a free allowance spent | `{0}: {1} has used its free allowance for now.` | `{0}: the deployment key has used its free allowance for now.` |
  | RATE_LIMITED, other | `{0}: {1} is rate limited for now.` | `{0}: the deployment key is rate limited for now.` |

- **Vietnamese.** Each line gets its vi, and `the deployment key` its own entry (`key của bản triển khai`, as vi.js says it today), so a value inside a sentence is translated too.
- **A model the provider does not have is read as gone, by its code.** This was found by the controller's live check at 4ad410a (2026-12-03).
  - **Runcrate** answers an unknown model with 404 `model_not_found`, "Unknown model: '…'". `isModelGoneError` (`server/modelRetirement.js`) reads only words, and those words match none of its patterns. A withdrawn Runcrate model that an account follows therefore ends the turn instead of giving way.
  - **CoArena's** 404 `model_not_found` ("…does not exist…") is caught by its words alone.
  - **The fix.** A 404 whose `error.code` is `model_not_found` is gone, read by the code, for every provider. A 403 with that code means no access, and stays as it is.
- **Unchanged.** The end-of-turn errors (`deadError`, `expiredError`, `refusalError`, `capError`, `sharedError`) and what each kind does to the key (rest, dead, remembered) are unchanged.

### F. A reply never reserves the whole window (found from the owner's production log, 2026-12-03)

**What the owner's log showed.** A turn on `runcrate/deepseek-ai/DeepSeek-V4.1-Flash-1017` failed twice, once on the owner's own key and once on the deployment key. Both spans read `error.type: "413"` and `gen_ai.request.max_tokens: 1017520`.

**Why the app asks for that.** Runcrate lists `max_output_length` 1,048,576, equal to `context_length`, for its free models. `outputBudget` (`providers/index.js` ~110–157) gives `context − prompt − 1024` = 1,048,576 − 30,032 − 1,024 = 1,017,520. Runcrate's entry has no `usualMaxTokens`.

**Measured (2026-12-03, owner-approved probe, `deepseek-ai/DeepSeek-V4.1-Flash-1017`, owner's key):**

| Prompt tokens | `max_tokens` | Answer |
|---|---|---|
| 37 | 8,192 / 65,536 / 131,072 | 200 |
| 37 | 1,017,520 | 529 `overloaded`, "Free capacity is full right now", 2 of 2 |
| 30,038 | 8,192 / 98,000 / 131,072 / 200,000 | 200 |
| 30,038 | 1,017,520 | 413 `free_prompt_too_large` |

- **What this shows.** Free capacity sizes a request by its prompt **plus its `max_tokens`**. Reserving about the whole window is always refused: as too large (413) when the prompt is long, and as full capacity (529) when it is short.
- **What the app did with each.**
  - The 529 is read as busy and waited on.
  - The 413 is read as "too long for free".

  The person was told neither true thing. Every Runcrate free turn in production fell back.
- **What the docs say.** Runcrate's docs state no limit (its free page, docs and OpenAPI, read 2026-12-03).

**The fix.**
- **A ceiling for every provider.** No request asks for more than **131,072** output tokens, long or not.
  - **Why:** no reply this app asks for needs more. Providers that list the whole window as output refuse a request that reserves it.
  - **The order of the caps.** The model's own smaller cap and the window rule still win; the ceiling is the outermost cap.
- **Runcrate's usual figure.** `usualMaxTokens: 32_768`, beside CoArena's 8,192.
  - **Why:** free capacity counts the reservation, so a normal reply asks only for what it needs. A longer conversation then still fits.
  - **A long output** (a cut-off tool call) may still ask for up to the ceiling.
- **The span says the provider's code.** `genaiSpan.js` `errorType` keeps the status in `error.type`. Beside it, a new `error.code` attribute carries the provider's own `error.code` when it is a plain identifier (`/^[a-z][a-z0-9_.-]{0,63}$/i`), and never its words. Then the next 413 reads `free_prompt_too_large` in one look.
- **The tests change with it.** `test/new-providers.test.mjs` pins "OpenRouter and Runcrate as before" (~708). That pin changes with the reason.

## Tests

- **Top 3:**
  - stored, read back, cleared;
  - one stored before 1.36.1 reads as null;
  - refused when paid;
  - tried after top 2 in `suggestionFor` and `fallbackFor`;
  - the admin row and the picker's marks, browser-tested at 390 px.
- **CoArena suggested:**
  - an administrator can set a CoArena free model as top 1, 2 or 3, and as the CoArena per-provider pick;
  - a turn whose model can't run falls back to it;
  - a guest runs it on the deployment's CoArena key;
  - an ordinary account without its own CoArena key never spends the deployment's;
  - incognito never falls back to it;
  - a conversation holding Google data never reaches it;
  - vision never borrows it;
  - the new-models news still leaves it out;
  - the deployment key never runs a paid CoArena model.
- **The class scan.** It lists every reader of the old flag and fails on one not accounted for.
- **The privacy and terms sentences,** pinned in both languages. The notice version is pinned.
- **Gates.** The full gate and `test:ui` before merge.

## Release

- Version `1.36.1`.
- `CHANGELOG.md` and `public/changelog.json` say both changes, and that CoArena may now be suggested, with what it keeps.
- The owner section carries forward 1.36.0's open steps, and adds:
  - the deployment's `COARENA_API_KEY` is now spent by guests and fallbacks within CoArena's free plan ($1 a day, 10 requests a minute on this account, 2 at once);
  - the owner reads the changed legal sentences.
- **Rollback.** Rolling back to 1.36.0 is safe: it reads `freeThird` as nothing and refuses a stored CoArena suggestion. Say which path then serves. The 1.36.0 rule still holds: never roll back below 1.36.0 without switching guests off and deleting them first.

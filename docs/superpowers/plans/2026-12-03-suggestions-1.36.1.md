# A third free suggestion, and CoArena may be suggested: implementation plan (1.36.1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** administrators set three free suggestions instead of two, and may suggest CoArena's models, for accounts and guests alike. The privacy page and the terms say so. Two faults the owner's live test found (2026-12-03) are fixed with it:
- CoArena's prices are read in the unit it now uses (Task 3);
- every refused key says why, in the person's language (Task 4);
- no reply reserves the whole window: Runcrate refused every free turn because the app asked for `max_tokens` 1,017,520 (Task 5).

**Architecture:**
- **Top 3.** `server/recommend.js` gains `freeThird` beside `freeSecond`. Every reader of the stored choice reads it, in order.
- **CoArena.** CoArena's registry flag `onlyWhenPicked` is split into `keepsWhatItIsSent` (the picker's note, the privacy page) and `neverLent` (vision's borrowed model, the new-models news). The suggestion paths stop refusing it.

**Tech stack:** Node 22 and Express; Postgres or PGlite; the hand-rolled harness; the Playwright UI suites.

**Spec:** `docs/superpowers/specs/2026-12-03-suggestions-1.36.1-design.md`. Read it first: it holds the owner's five decisions in their words.

## Global Constraints

**Release and branch:**
- One release: **1.36.1**.
- Branch `suggestions-1.36.1`, in the worktree `D:/tmp/eph-patch`, from `main` at `42792ea`.
- The worktree's `node_modules` is a junction to `D:/AI remote/node_modules`. Never install anything in it, and never delete through it.

**The owner's decisions (2026-12-03):**
1. **Three free suggestions.** The fallback chain is: each provider's own free pick, then top 1, top 2, top 3, then Auto.
2. **CoArena may be suggested:** as top 1, 2 or 3, as the best paid model, and as its own per-provider pick. A turn may fall back to it.
3. **Guests follow the same suggestions,** CoArena included.
4. **No line in the turn** says a suggested or fallback model is CoArena's. The privacy page and the terms say it.
5. **A CoArena slot** among the per-provider picks.

**What stays as it is:**
- Auto.
- Incognito never falls back.
- CoArena never receives Google data.
- The deployment key runs free models only.
- The shared-key rule: guests, administrators and paid plans only.
- Vision never borrows a CoArena model.
- The new-models news leaves CoArena out.
- CoArena's `POST /limits/requests` is never called.

**Rules from 1.36.0 that bind every task:**
- **Confidentiality (1.33.4).** Nothing a person or a model reads names the service behind a tool. A model's own label may say CoArena, as model labels do today.
- **Language.** Every person-facing sentence is in vi and en, saying the same thing:
  - server sentences in `server/i18n/vi.js`;
  - browser sentences in `public/js/locales/en.js` and `vi.js`.
- **Tests never call a real service.**

**House rules (every task):**
- **Red first.** One commit per step that stands on its own.
- **Committing.** Stage by explicit path. Write the message to a file and commit with `git commit -F <file>`. End it with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, or your own model.
- **Never read, edit or stage:** `.env`, `.env.example`, `.recordings/`, `.claude/`, `.vscode/`, `Exa Deep Research-3.4.1-v1/`, `public/onboarding/keys/`.
- **No `git stash` at all.** Never run `npm run gate` or the full `npm run test:ui`: the controller does.
- **Each file keeps its line endings.** Comments use `//`, except doc blocks that carry types.
- **The user's email is private.**
- **Fix the class, not the instance.**
- **Before reporting,** run the named suites one at a time, then the full `npm test` once (rerun a known flake once and name it), `npm run lint`, and `npm run typecheck` (≤ 255).
- **The report.** Write it to `task-<N>-report.md` in the plan's SDD workspace. Return only the status, the commits, a one-line test summary and concerns.

---

### Task 1: A third free suggestion

This is release 1.36.1, branch `suggestions-1.36.1`, worktree `D:/tmp/eph-patch`. It comes first. Task 2 (CoArena) builds on the three free slots.

**Files:**
- Modify: `server/recommend.js`:
  - `DEFAULT_RECOMMENDED` ~44;
  - `getRecommended` ~64;
  - `setRecommended` ~115;
  - `suggestionFor` ~313;
  - `fallbackFor` ~370;
  - `recommendedWithLabels` ~425.
- Modify: `server/app.js`, the admin `PUT /recommended` (~3084): it accepts `freeThird`.
- Modify: `server/suggestionNotice.js`, if it compares the stored fields.
- Modify: `public/js`:
  - the admin page's Recommended models section;
  - the model picker's suggestion marks;
  - the guide's model step, if it reads the free pair;
  - both locales.
- Modify: `README.md` ("marks the three" becomes "the four"), and `/docs/` pages that say "two free suggestions" (class grep).
- Test: `test/autopick.test.mjs`, `test/suggest-notice.test.mjs`, `test/fallback.test.mjs`, `test/features.test.mjs`, `test/ui-admin-users.test.mjs`, `test/ui-suggest.test.mjs`.

**Interfaces:**
- Produces: `getRecommended()` returns `{ free, freeSecond, freeThird, paid, byProvider, version }`. `setRecommended({ free, freeSecond, freeThird, paid })`.

**Requirements:**
1. **Stored and checked.**
   - `freeThird` defaults to null.
   - It is checked as `freeSecond` is: it must be in the library, and free.
   - It may be cleared.
   - A choice stored before 1.36.1 reads as null.
   - Two slots holding the same model are allowed, as today.
2. **The chain.**
   - `suggestionFor` tries `free`, `freeSecond`, `freeThird` in order.
   - `fallbackFor` adds `freeThird` after `freeSecond` and before Auto.
   - Read the comments at `fallbackFor` (~350–370) and update the ones that name "the second" as the last free choice.
3. **The admin page.**
   - The third row's label is "Third free model (top 3)" in en and "Model miễn phí thứ ba (top 3)" in vi.
   - Its help line says it is for an account that can run neither of the first two. Write it in the style of top 2's.
   - It has the same picker as top 2, with a clear option.
4. **The model picker** marks all three free suggestions and the paid one, in the same style as today.
5. **The suggestion notice** treats a change of `freeThird` as a change.
6. **The class grep.** Every sentence that says there are two free suggestions, or three suggestions in all, changes, and is pinned: `grep -rn "freeSecond\|top 2\|second free\|the three" server public docs README.md`.

**Tests, red first:**
- `freeThird`:
  - stored, read back and cleared;
  - an old stored choice reads it as null;
  - a paid model is refused;
  - a model not in the library is refused.
- **The chain.** With top 1 and 2 not runnable and top 3 runnable, `suggestionFor` gives top 3, and `fallbackFor` lands on top 3 before Auto.
- **The notice.** A change of top 3 shows it.
- **Browser** (`ui-admin-users` or the suite that covers the Recommended section, and `ui-suggest`):
  - the third row saves;
  - the picker marks four;
  - 390 px;
  - keyboard;
  - both languages.

**Before reporting, run:** `autopick`, `suggest-notice`, `fallback`, `honest-turns`, `features`, `i18n`, `server-i18n`, `http`, `ui-admin-users`, `ui-suggest` (each UI suite alone), then the full `npm test`, lint and typecheck.

---

### Task 2: CoArena may be suggested, to accounts and guests

This is release 1.36.1, branch `suggestions-1.36.1`. It comes after Task 1 (top 3). The owner's words for each decision are in the spec. This reverses the 2026-11-23 ruling for suggestions only.

**Files:**
- Modify: `server/providers/registry.js`:
  - CoArena's entry ~720 (`onlyWhenPicked` is replaced by `keepsWhatItIsSent: true` and `neverLent: true`);
  - the typedef ~97;
  - `mayBeChosenFor` ~810;
  - `keptPick` ~833.
- Modify: `server/recommend.js`. `PICK_PROVIDERS` ~53 gains `coarena`. Also change `suggestable`, `setRecommended`, `setProviderPick`, `pickRoute`, `followable`, the per-provider reader, `fallbackFor`'s `allowed`, `keyToOfferFor`'s `mayOffer`, and `recommendedWithLabels`.
- Modify: `server/guests.js` `guestMayRun` ~162 and ~174.
- Modify: `server/settings.js` (~242–295, the default and `pickNeeded`).
- Modify: `server/sharedKeys.js` ~36.
- Modify: `server/vision.js` ~121 and `server/modelNews.js` ~72, to read `neverLent`.
- Modify: `public/js/onboarding.js` ~302 and `public/js/provider-facts.js` ~12.
- Modify: the admin page's per-provider picks (a CoArena slot), both locales.
- Test: `test/autopick.test.mjs`, `test/guests.test.mjs`, `test/shared-model-keys.test.mjs`, `test/new-providers.test.mjs`, `test/provider-surfaces.test.mjs`, `test/fallback.test.mjs`, `test/ui-admin-users.test.mjs`, `test/ui-usage-guide.test.mjs`.

**Interfaces:**
- Consumes: Task 1's `{ free, freeSecond, freeThird, paid }`.
- Produces:
  - `mayBeChosenFor(id)` is true for CoArena.
  - `mayBeLent(id)` is false for an entry with `neverLent`. Vision and the news read it.
  - `keepsWhatItIsSent(provider)` is true for CoArena. The picker's note reads it.

**Requirements:**
1. **Account for every reader first.** List every reader of `onlyWhenPicked` and `mayBeChosenFor`: `git grep -n "onlyWhenPicked\|mayBeChosenFor"`. In the report, give each one's verdict:
   - **opens:** a suggestion, the fallback, guests, an account's default, the guide's pick, the key card;
   - **stays shut:** vision's borrowed model, the new-models news.

   Then pin the list with a scan test. It fails on a new reader of either flag that is in neither list.
2. **Suggestions.**
   - An administrator may set a CoArena model as top 1, 2 or 3 (free only), as the best paid model, and as the CoArena per-provider pick (free and paid).
   - **Credit.** Read whether CoArena's key check reports credit (`registry.js` `coarenaAccount`, ~566). If it doesn't, CoArena joins `NO_CREDIT_SIGNAL` and takes no paid pick, as Google does. Say which.
3. **The deployment's CoArena key.**
   - `COARENA_API_KEY` becomes a shared model key under the shared-key rule: guests, administrators and paid plans only, free models only, within CoArena's limits.
   - Read how `sharedKeys.js` ~36 keeps it out today, and how the deployment's ceilings (`freeTier.js`, `COARENA_FREE_DAILY`, `COARENA_FREE_MINUTE`) and `deploymentShare` treat CoArena.
   - An ordinary account without its own CoArena key never spends it.
4. **Guests.** `guestMayRun` allows a CoArena model that is free. A guest's turn follows the suggestions in order (Task 1's chain).
5. **What stays.**
   - Incognito never falls back.
   - `allowed` keeps `mayReceiveGoogleData`, so a conversation holding Google data never reaches CoArena.
   - Vision never borrows a CoArena model.
   - The new-models news leaves CoArena out.
   - Auto is unchanged.
   - No line in the turn names CoArena beyond the model's own label.
6. **The admin page** gets a CoArena slot among the per-provider picks, in the style of the others. The help line for a CoArena pick says, once, in both languages, that CoArena keeps what it is sent:
   - en: "CoArena keeps every prompt and reply and may license them; people who use this suggestion agree to that in the privacy notice."
   - vi: "CoArena giữ mọi prompt và câu trả lời và có thể cấp phép chúng; người dùng gợi ý này đồng ý điều đó trong thông báo quyền riêng tư."
7. **The model picker's CoArena note** stays as it is.

**Tests, red first:**
- **Setting a suggestion.** An administrator sets a CoArena free model as top 1, top 3, and the CoArena per-provider pick. A paid one is refused as a free suggestion.
- **Fallback.** A turn whose model can't run falls back to a CoArena suggestion on the account's own CoArena key.
- **Guests.** A guest with a CoArena top 1 runs it on the deployment's CoArena key, and a stub `fetch` sees the call.
- **The shared-key rule.** An ordinary account with no own CoArena key never spends the deployment's: it gets the next suggestion, or the key card.
- **Incognito** never falls back to CoArena.
- **Google data** never reaches CoArena.
- **Vision** never borrows a CoArena model, and the news leaves it out.
- **The deployment key** never runs a paid CoArena model.
- **The scan** from requirement 1.
- **Browser:**
  - the CoArena slot saves;
  - the guide's model step suggests the CoArena pick for a CoArena key;
  - 390 px;
  - both languages.

**Before reporting, run:** `autopick`, `guests`, `shared-model-keys`, `new-providers`, `provider-surfaces`, `provider-registry`, `fallback`, `honest-turns`, `suggest-notice`, `free-shares`, `key-pool`, `google`, `confidential`, `i18n`, `server-i18n`, `ui-admin-users`, `ui-usage-guide`, `ui-guest` (each UI suite alone), then the full `npm test`, lint and typecheck.

---

### Task 3: CoArena's prices in the unit it now uses, and what providers-check says

This is release 1.36.1, branch `suggestions-1.36.1`, worktree `D:/tmp/eph-patch`. It stands alone. Read the spec's section "D" first: it holds what the live check saw on 2026-12-03.

**Files:**
- Modify: `server/models.js`:
  - `rowFacts`, its `'capabilities'` branch (~215–230);
  - the comments at ~179–188 that say CoArena prices per million.
- Modify: `server/providers/registry.js`:
  - CoArena's `models` (~708): `pricePer: 'million'` goes;
  - its comment at ~705–707 says what was seen on each date;
  - the `pricePer` doc line (~57, ~62), if no entry uses it any more. Then remove the field from the type too.
- Modify: `scripts/providers-check.mjs`:
  - the CoArena unit check (~229–232);
  - the key-check verdict (step 2) for a key refused everywhere.
- Test:
  - `test/new-providers.test.mjs`: its `coarenaRow` (~195) keeps today's per-million fixture and gains a per-token one;
  - `test/provider-surfaces.test.mjs` (~836–840), the overrides.

**Interfaces:**
- Produces: `rowFacts(entry, 'coarena')` returns `priceIn`, `priceOut` and `priceOver[].in/.out` **per million**, whichever unit the row uses.

**Requirements:**
1. **One reader for both units.**
   - In the `'capabilities'` branch, a row whose `pricing.prompt` and `pricing.completion` both parse and are both below `0.001` is per token: multiply by 1,000,000, as `perMillion` does.
   - Any other row is per million, read as today.
   - A row priced `"0"` / `"0"` is 0 either way.
   - Put the rule in one small named function beside `priceOverOf`, with a one-line comment giving the reason: CoArena changed its unit between 2026-11-23 and 2026-12-03.
2. **Overrides.** `priceOverOf` reads each step in its row's unit. A per-token row's override `{ min_prompt_tokens: 272000, prompt: "0.0000024", completion: "0.000009" }` reads as `{ from: 272000, in: 2.4, out: 9 }`.
3. **`list_pricing` is not read.** Say why in a comment: which of the two CoArena bills is not confirmed.
4. **`providers-check.mjs`:**
   - **The unit check.** It prints the unit it saw ("per token" or "per million") and CONFIRMED when the app's reader gives the same per-million figure for the first priced row. It no longer prints "drop pricePer".
   - **A key refused everywhere.** When step 2's key check answers 401 **and** step 3's chat answers `invalid_api_key` or `missing_api_key`, step 2 prints: `the key is refused at every address: it is mistyped or revoked — replace it (nothing to change in registry.js)`. It does not print `CHANGE … checkKey`.
   - **Still never print a key.** Every line still passes through `clean`.
5. **The stored library.** Nothing migrates. The next library refresh writes the right prices. Put one line in the report's "for the release" notes saying so, and that `list_pricing` is unread.

**Tests, red first:**
- **A per-token CoArena row.** `"0.00000018"` / `"0.00000072"` gives `priceIn` 0.18 and `priceOut` 0.72.
- **A per-million row** (today's fixture, `"0.18"` / `"0.72"`) gives the same.
- **Overrides.**
  - A per-token row's override reads per million.
  - A per-million row's override is unchanged.
- **`estimateCost`.** For a per-token CoArena row, 1,000,000 input tokens cost 0.18, not 0.00000018.
- **Free rows.** A free CoArena row (`COARENA_FREE`) stays free whatever its price.
- **The script.** It is not run against a real service in tests. If `test/new-providers.test.mjs` already loads its helpers, pin the two new verdicts there with stand-in answers. Otherwise say in the report that it was checked by reading it.

**Before reporting, run:** `new-providers`, `provider-surfaces`, `provider-registry`, `models` (or the suite that covers `rowFacts`), `usage-report` (if it exists), `features`, then the full `npm test`, lint and typecheck.

---

### Task 4: Every refused key says why, in the person's language

This is release 1.36.1, branch `suggestions-1.36.1`, worktree `D:/tmp/eph-patch`. It stands alone. Read the spec's section "E" first: its table holds every sentence, verbatim.

**Files:**
- Modify: `scripts/server-messages.js`. It also reads the `text` of an object literal whose `type` property is the string literal `'notice'`, through the same `take`, so a conditional's two branches are both read. Update its header comment's list.
- Modify: `server/providers/index.js`:
  - the notices at ~1057 (REFUSED), ~1069 (CAPPED), ~1083 (UNPAID), ~1162 (RATE_LIMITED and KEY_DEAD);
  - keep what each kind does to the key exactly as it is.
- Modify: `server/i18n/vi.js`:
  - one line per new sentence;
  - `'the deployment key': 'key của bản triển khai'`;
  - `'{0}: every key is rate limited. Waiting {1}s.'`;
  - remove the line of any sentence no longer written.
- Test:
  - `test/server-i18n.test.mjs`. It goes red first, on the extractor change alone, naming the two missing lines;
  - `test/honest-turns.test.mjs` or `test/new-providers.test.mjs`, whichever already drives a refused key through `streamCompletion` with stand-in answers.

**Interfaces:**
- Consumes: classify's kinds and `why`, as they are (`providers/index.js` ~340–380).
- Produces: notice texts only. No event shape, code or key state changes.

**Requirements:**
1. **The extractor first, alone, in its own commit.** `node test/server-i18n.test.mjs` then fails and names `{0}: {1} was refused, trying the next one.` and `{0}: every key is rate limited. Waiting {1}s.`. Put the red run's output in the report.
2. **The sentences.** Use the spec's table verbatim, en and vi:
   - "Own key" when the key is the person's own (`shared` false), with `{1}` = `which` (`key N`);
   - "Deployment key" when it is the deployment's (`shared` true), with the words `the deployment key` written in the sentence.
3. **How each cause is picked:**
   - **KEY_DEAD:** `expired` gives the expired row; otherwise the not-accepted row.
   - **REFUSED:** by `why`. `card`, `github`, `terms` and `too_long` have rows; every other `why` takes "cannot run this model".
   - **UNPAID:** "cannot run this model".
   - **CAPPED:** its row.
   - **RATE_LIMITED:** `resetsAt` set gives the free-allowance row; otherwise the rate-limited row.
4. **No promise of a next key.** No new sentence says "trying the next one". The model-off notice (~1035), which already checks for a next key, stays as it is.
5. **The Vietnamese.**
   - Each vi line says the same thing as its en.
   - It keeps every `{n}`. `server-i18n` checks this.
   - It uses the words vi.js already uses: "key", "Cài đặt → Nhà cung cấp", "key của bản triển khai".
6. **Confidentiality.** These are the provider's own label (`{0}`), as today. No sentence names a service behind a tool.
7. **A model the provider does not have is gone, read by its code.**
   - `isModelGoneError` (`server/modelRetirement.js` ~93) also returns true for a 404 whose provider `error.code` is `model_not_found`. Read the code the way `providers/index.js` `refusalBody` reads it, never by words.
   - A 403 with that code (no access) stays not gone.
   - **Measured 2026-12-03:**
     - Runcrate: 404 `{"error":{"code":"model_not_found","type":"not_found_error","message":"Unknown model: '…'"}}`. Its words match no pattern today.
     - CoArena: 404 `{"error":{"code":"model_not_found","type":"invalid_request_error","message":"The model `…` does not exist or is not offered through the Model API. …"}}`.

**Tests, red first:**
- **A gone model.** Runcrate's body (red today), then CoArena's:
  - each is read as gone;
  - a turn whose model gets it gives way as for any withdrawn model;
  - a 403 `model_not_found` is not gone.
- **`server-i18n`.** Red on the extractor alone, then green when the vi lines land.
- **One case per row of the table,** own key and deployment key, through `streamCompletion` with stand-in answers. For each:
  - the notice text is the row's;
  - in vi, `translateEvent({ message })` gives the vi line, with "key của bản triển khai" for the deployment key.
- **No next key.** A person with one own key that is refused sees no notice that says "next".
- **Nothing else moves.** The same cases still end with the end-of-turn error and code they end with today. Pin one per kind.

**Before reporting, run:** `server-i18n`, `i18n`, `honest-turns`, `new-providers`, `provider-registry`, `fallback`, `key-pool`, `confidential`, then the full `npm test`, lint and typecheck.

---

### Task 5: A reply never reserves the whole window, and the span says the provider's code

This is release 1.36.1, branch `suggestions-1.36.1`, worktree `D:/tmp/eph-patch`. It stands alone. Read the spec's section "F" first: its table holds the measured answers, and the numbers below come from it.

**Files:**
- Modify: `server/providers/index.js`:
  - `outputBudget` / `fullBudget` (~90–157): a ceiling of `131_072` on every result, long or not. Write it as a named constant with a comment giving the measurement (Runcrate, 2026-12-03: 30,038 + 200,000 answered, 30,038 + 1,017,520 got 413, 37 + 1,017,520 got 529). Put the cap outermost; every smaller cap still wins.
  - The doc comment above `outputBudget` says the ceiling and why.
- Modify: `server/providers/registry.js`, Runcrate's entry (~610–686): `usualMaxTokens: 32_768`. Its comment says free capacity sizes a request by prompt plus `max_tokens` (measured 2026-12-03), and that the list gives `max_output_length` equal to the whole window.
- Modify: `server/util/genaiSpan.js`:
  - `errorType` stays as it is;
  - add an `error.code` attribute beside `error.type`, holding the provider's own code when it is a plain identifier (`/^[a-z][a-z0-9_.-]{0,63}$/i`), else nothing;
  - the code comes from the error's body (`refusalBody(error)` in `providers/index.js`, or the same nesting it reads: `error.error.code`, `error.code`). Never a message, never a body.
- Test:
  - `test/new-providers.test.mjs` (~700–712): the outputBudget pins;
  - `test/agent.test.mjs`, if it pins a budget above 131,072;
  - the suite that covers `genaiSpan.js` (find it with `grep -rln genaiSpan test`).

**Interfaces:**
- Produces: `outputBudget(entry, promptTokens, { long })` is never above 131,072.
- Produces: the span log carries `error.code` when the provider gave one.

**Requirements:**
1. **The ceiling.**
   - A Runcrate-shaped entry (`{ provider: 'runcrate', context: 1_048_576, maxOutput: 1_048_576 }`) with a 30,032-token prompt gives 32,768, and 131,072 with `long`.
   - An OpenRouter entry whose `maxOutput` is 235,929 of 262,144 gives 131,072.
   - Every entry under the ceiling gives what it gives today. Pin three: CoArena 8,192; a model capped at 4,000; a 6,000 window.
2. **Shared code names no provider.** The existing pin "shared code names no provider for it" (~712) still holds for the ceiling.
3. **The span.**
   - `free_prompt_too_large` on a 413 is logged as `error.type: "413"` and `error.code: "free_prompt_too_large"`.
   - A code with spaces or over 64 characters is left out.
   - A thrown error with no body has no `error.code`.
   - The span never logs the provider's message.
4. **Comments.** Update the comment at the old Runcrate pin, and any comment in `outputBudget` that says only CoArena has a usual figure.

**Tests, red first:** each requirement above, red before the change. Prove the 1,017,520 case first: the old code gives it for the Runcrate entry and the 30,032 prompt.

**Before reporting, run:** `new-providers`, `provider-registry`, `agent`, `honest-turns`, the genaiSpan suite, `compact` (it calls `outputBudget` with `long`), then the full `npm test`, lint and typecheck.

---

### Task 6: The privacy page, the terms, the docs, and release 1.36.1

This is release 1.36.1, branch `suggestions-1.36.1`. It is the last task. Read the reports of Tasks 1 to 5, in the SDD workspace, for their "for the release" notes.

**Files:**
- Modify:
  - `public/privacy.html`, `public/terms.html`, `server/legal.js`;
  - `public/docs/` (FAQ, models, keys, guests);
  - `docs/guests.md`;
  - `public/changelog.json`, `CHANGELOG.md`, `README.md`;
  - `package.json` (version `1.36.1`).
- Test: `test/features.test.mjs`, `test/i18n.test.mjs`, `test/data-rights.test.mjs`.

**Requirements:**
1. **The privacy page.**
   - **Its notice version.** It gets a new one after `privacy-2026-12-02`: `privacy-<release date>`, with the re-consent `server/legal.js` brings.
   - **Change these 1.36.0 sentences.** Read the spec's "C. What people are told" for what each must now say, and keep vi and en saying the same thing:
     - the guest paragraph's "never CoArena" (vi line ~57, en ~195);
     - the fallback's "never to CoArena" (vi ~72, en ~206);
     - the CoArena sentence (vi ~74, en ~206);
     - the guest-related section 7 lines if they name CoArena;
     - section 9's summary.
   - **Off limits.** Don't touch the Google sections or `about.html`.
2. **The terms.** Change every place that says CoArena is used only when picked, and give them a new version if any line changes.
3. **The class grep.** `grep -rni "coarena" public docs README.md CHANGELOG.md server/i18n public/js/locales`. Every sentence that says CoArena is never suggested, never a fallback, or never for guests changes. Each is pinned red first in `test/features.test.mjs`.
4. **The release notes.**
   - **`public/changelog.json`:** 1.36.1, with vi and en the same length, as the pins require.
   - **`CHANGELOG.md`:** all five changes: top 3; CoArena may now be suggested, with what it keeps; CoArena's prices read in its new unit; refused keys that say why, in vi too; Runcrate's free models answer again, because no request reserves more than 131,072 output tokens (Runcrate's own usual figure is 32,768), with the measured table from the spec's section F. Its owner section carries forward 1.36.0's open steps, and adds:
     - the deployment's `COARENA_API_KEY` is now spent by guests and fallbacks within CoArena's free plan ($1 a day, 10 requests a minute on this account, 2 at once);
     - read the changed legal sentences;
     - **keep one `RUNCRATE_API_KEY` line in `.env`.** On 2026-12-03 a duplicate line held a revoked key, and the live check read it (401). The keys on the Runcrate dashboard (`test`, `ephapse`) answer;
     - CoArena's prices in the library right themselves at the next library refresh. Which of `pricing` and `list_pricing` CoArena bills is not confirmed.
   - **Rollback.** Rolling back to 1.36.0 reads `freeThird` as nothing and skips a stored CoArena suggestion (`pickRoute` refuses it). Say which choice then serves. Also keep the 1.36.0 rule: never roll back below 1.36.0 without switching guests off and deleting them first.
   - **`README.md`:** the admin's suggestions (three free and one paid, and the CoArena pick).
   - **`package.json`:** version `1.36.1`.
5. **The report** lists each changed legal sentence with its file and line, for the owner to read.

**Tests, red first:** each changed sentence and the notice version pinned in `test/features.test.mjs`; `test/i18n.test.mjs`; and the notice's re-consent in `test/data-rights.test.mjs`, or the suite that covers `legal.js`.

**Before reporting, run:** `features`, `i18n`, `server-i18n`, `confidential`, `data-rights`, `http`, `guests`, then the full `npm test`, lint and typecheck. The controller runs the gate and `test:ui` after the final review.

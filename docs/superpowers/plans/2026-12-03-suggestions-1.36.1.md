# A third free suggestion, and CoArena may be suggested: implementation plan (1.36.1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** administrators set three free suggestions instead of two, and may suggest CoArena's models, for accounts and guests alike. The privacy page and the terms say so.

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

### Task 3: The privacy page, the terms, the docs, and release 1.36.1

This is release 1.36.1, branch `suggestions-1.36.1`. It is the last task. Read Tasks 1 and 2's reports, in the SDD workspace, for their "for the release" notes.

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
   - **`CHANGELOG.md`:** both changes, and that CoArena may now be suggested, with what it keeps. Its owner section carries forward 1.36.0's open steps, and adds:
     - the deployment's `COARENA_API_KEY` is now spent by guests and fallbacks within CoArena's free plan ($1 a day, 10 requests a minute on this account, 2 at once);
     - read the changed legal sentences.
   - **Rollback.** Rolling back to 1.36.0 reads `freeThird` as nothing and skips a stored CoArena suggestion (`pickRoute` refuses it). Say which choice then serves. Also keep the 1.36.0 rule: never roll back below 1.36.0 without switching guests off and deleting them first.
   - **`README.md`:** the admin's suggestions (three free and one paid, and the CoArena pick).
   - **`package.json`:** version `1.36.1`.
5. **The report** lists each changed legal sentence with its file and line, for the owner to read.

**Tests, red first:** each changed sentence and the notice version pinned in `test/features.test.mjs`; `test/i18n.test.mjs`; and the notice's re-consent in `test/data-rights.test.mjs`, or the suite that covers `legal.js`.

**Before reporting, run:** `features`, `i18n`, `server-i18n`, `confidential`, `data-rights`, `http`, `guests`, then the full `npm test`, lint and typecheck. The controller runs the gate and `test:ui` after the final review.

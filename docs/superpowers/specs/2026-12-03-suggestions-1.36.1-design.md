# 1.36.1: a third free suggestion, and CoArena may be suggested (design)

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

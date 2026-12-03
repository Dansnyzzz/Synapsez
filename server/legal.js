/**
 * The documents a person agrees to, by version (LAW-001; owner, 2026-10-26).
 *
 * One place says which are current. The sign-in gate is told them by
 * `/api/session` and sends them back with the tick; signing up records them in
 * the security record (`consent_given`); `/api/bootstrap` says whether the
 * account's latest agreement covers them, and an account that never agreed —
 * or agreed to an older version — is asked once, by a banner, through
 * `/api/consent`. Each page carries its own string ("Phiên bản …" / "Version
 * …"), held to these by test/features: change a page, change its version here.
 * A fix that changes nothing a person agrees to — the 1.33.0 rename, the
 * 1.33.1 contact address, the 1.33.1 usage-policy line spelling out the ban on
 * non-consensual intimate imagery — keeps the id and says so in a dated line on
 * the page.
 */
export const LEGAL = Object.freeze({
  // 1.36.1 (the owner, 2026-12-03, "Cho CoArena vào gợi ý"): CoArena may be chosen for a person, not only picked by
  // them: the administrators' suggestion, an unchosen default or a fallback, for accounts and guests alike, and never
  // for an account with Strict provider privacy unless it picked CoArena itself. Asked once; the terms say nothing of
  // when CoArena is used, so they keep their version. Nothing of CoArena's is chosen for an account until it agrees to
  // this notice (`KEEPERS_CHOSEN_SINCE` below).
  // 1.36.0 (privacy-2026-12-02), one bump for the whole release: Runcrate, and CoArena when picked; own model keys,
  // Ephapse's for guests, administrators and paid plans only; the fallback to the administrators' free suggestion, or
  // failing that Auto; trying it without an account (Cloudflare Turnstile, the 7-day guest cookie); eph_known and
  // remembered sign-ins; display names on the boards and Discover; the Skip clause in the Google section (Task 7b).
  notice: 'privacy-2026-12-03',
  // 1.36.0, one bump: the terms cover guests (sending the one message is agreeing), an account runs models on its own
  // keys with Ephapse's shared ones for guests, administrators and paid plans, Runcrate and CoArena are named, and
  // Auto-run is the default level (Task 7b). Asked once, with the notice.
  terms: 'terms-2026-12-02',
  usage: 'usage-2026-10-26',
});

const SHAPE = { notice: 'privacy', terms: 'terms', usage: 'usage' };

/**
 * The versions a request says were shown, each kept only if it has the shape
 * of one. The privacy notice arrives as `consent`, its name since LAW-001.
 *
 * @param {any} body
 * @returns {{ notice?: string, terms?: string, usage?: string }}
 */
export function agreement(body) {
  const given = { notice: body?.consent ?? body?.notice, terms: body?.terms, usage: body?.usage };
  /** @type {Record<string, string>} */
  const kept = {};
  for (const [key, prefix] of Object.entries(SHAPE)) {
    const value = typeof given[key] === 'string' ? given[key].slice(0, 40) : '';
    // A date, and a revision when one day needed two (privacy-2026-11-10-2).
    if (new RegExp(`^${prefix}-\\d{4}-\\d{2}-\\d{2}(?:-\\d{1,2})?$`).test(value)) kept[key] = value;
  }
  return kept;
}

/** Whether a recorded agreement covers every document as it is now. */
export function agreedToCurrent(detail) {
  return !!detail && detail.notice === LEGAL.notice && detail.terms === LEGAL.terms && detail.usage === LEGAL.usage;
}

/**
 * The first privacy notice that says a provider keeping what it is sent (registry.js `keepsWhatItIsSent`, CoArena) may be
 * chosen for a person, not only picked by them: the administrators' suggestion, an unchosen default, a fallback (1.36.1).
 * The notice before it said "Ephapse never chooses it for you". So until an account's latest agreement is to this notice or
 * a later one, nothing of such a provider's is chosen for it (settings.js providerStatus `chosenUnasked`; the owner,
 * 2026-12-03, "Chờ đồng ý trang mới"); what it picks itself stays its own. A floor rather than "the current notice", so a
 * later notice about something else does not hold such a provider back from everyone again: a notice that changes what such
 * a provider is sent, or when it may be chosen for a person, raises this with it.
 */
export const KEEPERS_CHOSEN_SINCE = 'privacy-2026-12-03';

/**
 * Whether a recorded agreement covers `KEEPERS_CHOSEN_SINCE`: a notice of the shape `agreement` keeps, dated that day or
 * later (the versions are dates, so they sort as text).
 *
 * @param {{ notice?: unknown } | null | undefined} detail  what `store.latestConsent` gives back
 */
export function agreedToKeepersChosen(detail) {
  const notice = typeof detail?.notice === 'string' ? detail.notice : '';
  return /^privacy-\d{4}-\d{2}-\d{2}(?:-\d{1,2})?$/.test(notice) && notice >= KEEPERS_CHOSEN_SINCE;
}

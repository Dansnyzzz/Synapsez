import { getStore } from './store/index.js';
import { CATALOG } from './providers/catalog.js';
import { ROUTERS, routesOf } from './modelRoutes.js';
import { providerEntry, mayBeChosenFor, offeredKeyProviders } from './providers/registry.js';
import { mayReceiveGoogleData } from './googleData.js';
import { keyToOffer, googleFreeTier } from '../public/js/key-guides.js';

/** Auto's id (autoPick.js), said here too: settings.js reads this module, and autoPick reads settings. */
const AUTO_ID = 'auto';

/**
 * The models this deployment recommends (owner, 2026-11-02, and 2026-11-04): two
 * free, the first tried first, and one paid, chosen by an administrator in
 * Settings → People, for everyone — so a person who has no idea which model is
 * best simply takes the one suggested.
 *
 * Which is suggested depends on the keys the person has given: a key whose account
 * has paid for credit (asked when the key was saved — keyIntake.js), or a key of a
 * provider that has no free models at all (Anthropic, OpenAI), gets the paid one;
 * anyone else the first free one their keys can run, then the second, then the third. Auto,
 * OpenRouter's free router, counts as a free model, and is the free one until an
 * administrator picks another. A suggestion the person's keys cannot run is not made.
 *
 * Three free ones, because the best free model is not free for everybody:
 * DeepSeek V4.1 Flash on OrcaRouter costs nothing, and refuses a workspace that
 * has not paid enough (see `routeWorks`).
 *
 * One model, two routers. The same model is often offered by both OpenRouter and
 * OrcaRouter, so the suggestion goes through whichever the person holds a key for.
 * Holding both, a free model goes through OrcaRouter and a paid one through
 * OpenRouter (owner, 2026-11-04). See `pickRoute`.
 *
 * A provider used only when a person picks it (registry.js `onlyWhenPicked`) is never suggested,
 * whatever is stored here from before that rule. None is since 1.36.1: the owner opened CoArena
 * to the suggestions, its own pick and the fallbacks (2026-12-03, "Cho CoArena vào gợi ý").
 *
 * And one pick for each provider (owner, 2026-11-30, "Admin chọn theo nhà cung cấp"): a free
 * model, and a paid one if they like, chosen from that provider's own models. Somebody whose
 * key is that provider's gets its pick: the paid one when the key says it has credit, the free
 * one otherwise. The deployment's four above are for a provider with no pick. Kept in the same
 * setting as `byProvider`, so nothing about the database changes. See `suggestionFor`.
 */

const SETTING = 'recommended_models';
export const DEFAULT_RECOMMENDED = Object.freeze({ free: AUTO_ID, freeSecond: null, freeThird: null, paid: null });

// Which router a model reached through several is suggested on: each entry's `routeRank`
// (registry.js), the owner's rule.
/** @param {'free' | 'paid'} kind */
export const routerOrder = (kind) => [...ROUTERS].sort((a, b) => providerEntry(a).routeRank[kind] - providerEntry(b).routeRank[kind]);

// The providers an administrator picks a model for: every one Settings offers a key for that may be chosen for
// somebody (registry.js `mayBeChosenFor`), in the order Settings → People shows them.
export const PICK_PROVIDERS = ['openrouter', 'orcarouter', 'google', 'runcrate', 'coarena'].filter((id) => offeredKeyProviders().includes(id) && mayBeChosenFor(id));

// The providers whose keys never say whether they have credit, so a paid pick for them could never be
// used: a Gemini key is checked, but "whether billing is on is not something a key can be asked"
// (keyIntake.js), and CoArena's `GET /key` states its limits and today's use, never a balance
// (registry.js `coarenaAccount`, so its key check's `paid` is always null). They take a free pick
// only (fix round 2, item 4; CoArena 1.36.1).
export const NO_CREDIT_SIGNAL = new Set(['google', 'coarena']);

// A provider's name as the administrators' page says it.
const providerLabel = (id) => (id === 'google' ? 'Google Gemini' : providerEntry(id)?.label || id);

/**
 * Whether a paid model could never be given as a suggestion, to anybody. `pickRoute` gives a paid one only through a
 * provider whose own key says it has credit (`paidProviders`), and a model a router lists through any router that lists
 * it; the keys of a provider in NO_CREDIT_SIGNAL never say so (Google's, CoArena's), whatever is held. The owner,
 * 2026-12-03 ("Từ chối, nói rõ lý do"): such a best paid model is refused, saying why (`setRecommended`), and one stored
 * before is read as none (`getRecommended`), so nothing marks it suggested.
 *
 * @param {string} id
 */
export function paidNeverGiven(id) {
  const routes = Object.keys(routesOf(id));
  return (routes.length ? routes : [String(id || '').split('/')[0]]).every((provider) => NO_CREDIT_SIGNAL.has(provider));
}

// Which provider a model is: Auto is OpenRouter's router.
const providerOf = (id) => (id === AUTO_ID ? 'openrouter' : String(id || '').split('/')[0]);

/**
 * Whether a model, or a provider, may be chosen for this account without its asking: a suggestion, its default, a
 * fallback, a key followed, the key card, the picker's marks. The one rule (registry.js `mayBeChosenFor`), and what the
 * account's provider privacy allows (settings.js providerStatus `chosenUnasked`): for a Strict account never a provider
 * that keeps what it is sent (CoArena; review round 1, I-1). A status that says nothing of it (none from providerStatus)
 * allows it. What the administrators may set is `mayBeChosenFor` alone: it is the same list for everyone.
 *
 * @param {string | null | undefined} id  a model id, or a provider's
 * @param {Record<string, any> | null | undefined} status  providerStatus(userId)
 */
export const mayChooseFor = (id, status) => mayBeChosenFor(id) && status?.[providerOf(id)]?.chosenUnasked !== false;

/** The administrator's choices, or the defaults. */
export async function getRecommended() {
  const stored = await getStore().getSetting(SETTING).catch(() => null);
  const named = (value, fallback) => (typeof value === 'string' && value ? value : fallback);
  // Each provider's pick, as stored, for the providers that take one: nothing else is read back.
  const byProvider = {};
  for (const provider of PICK_PROVIDERS) {
    const pick = stored?.byProvider?.[provider];
    const free = named(pick?.free, null);
    // One stored before the rule above is not read back.
    const paid = NO_CREDIT_SIGNAL.has(provider) ? null : named(pick?.paid, null);
    if (free || paid) byProvider[provider] = { free, paid };
  }
  // A best paid model that could never be given, stored before it was refused (`paidNeverGiven`), is read as none.
  const paid = named(stored?.paid, DEFAULT_RECOMMENDED.paid);
  return {
    free: named(stored?.free, DEFAULT_RECOMMENDED.free),
    freeSecond: named(stored?.freeSecond, DEFAULT_RECOMMENDED.freeSecond),
    freeThird: named(stored?.freeThird, DEFAULT_RECOMMENDED.freeThird),
    paid: paid && paidNeverGiven(paid) ? null : paid,
    byProvider,
    // When the choice last changed: what everyone is told about once (suggestionNotice.js).
    version: named(stored?.version, null),
  };
}

/** The models of a list an administrator may suggest to everyone: none a person has to pick themselves (none is since 1.36.1). */
export const suggestable = (rows) => rows.filter((row) => mayBeChosenFor(row.id));

// Whether a model of a provider's is on its free tier, for that provider's pick. Google's models are
// built in and carry no price: its free tier is every Gemini model but the Pro ones ("a key without
// billing has Google's free tier, which leaves out the Pro models": providers.about.google, from its
// docs read 2026-11-23). Every other provider's is as `freeness` says.
async function pickFreeness(provider, id) {
  if (provider !== 'google') return freeness(id);
  const builtIn = CATALOG.find((m) => m.id === id && m.provider === 'google');
  if (!builtIn) return { known: false };
  return { known: true, free: googleFreeTier(builtIn), label: builtIn.label };
}

/** Whether a model is free: Auto, or a library model priced at nothing. Built-ins never are. */
async function freeness(id) {
  if (id === AUTO_ID) return { known: true, free: true, label: 'Auto' };
  const builtIn = CATALOG.find((m) => m.id === id);
  if (builtIn) return { known: true, free: false, label: builtIn.label };
  const row = await getStore().getSharedModel(id).catch(() => null);
  if (!row || (row.expires_at && new Date(row.expires_at).getTime() <= Date.now())) return { known: false };
  return { known: true, free: !!row.is_free, label: row.label || row.model };
}

/**
 * Set the four, checked: a free one must be free and the paid one must not be —
 * a "free" suggestion that bills somebody is the one mistake this must never make.
 * The second and third free ones and the paid one may be cleared.
 */
export async function setRecommended({ free, freeSecond, freeThird, paid }) {
  const freeId = String(free || '').trim() || AUTO_ID;
  const secondId = String(freeSecond || '').trim() || null;
  const thirdId = String(freeThird || '').trim() || null;
  const paidId = String(paid || '').trim() || null;
  for (const id of [freeId, secondId, thirdId, paidId]) {
    if (id && !mayBeChosenFor(id)) {
      const { label } = providerEntry(String(id).split('/')[0]);
      throw Object.assign(new Error(`${label}'s models are used only when a person picks one, so they cannot be suggested to everyone.`), { status: 400 });
    }
  }
  const f = await freeness(freeId);
  if (!f.known) throw Object.assign(new Error('That free model is not in the library.'), { status: 400 });
  if (!f.free) throw Object.assign(new Error('The free suggestion has to be a free model.'), { status: 400 });
  for (const id of [secondId, thirdId]) {
    if (!id) continue;
    const s = await freeness(id);
    if (!s.known) throw Object.assign(new Error('That free model is not in the library.'), { status: 400 });
    if (!s.free) throw Object.assign(new Error('The free suggestion has to be a free model.'), { status: 400 });
  }
  if (paidId) {
    const p = await freeness(paidId);
    if (!p.known) throw Object.assign(new Error('That paid model is not in the library.'), { status: 400 });
    if (p.free) throw Object.assign(new Error('The paid suggestion has to be a paid model — the free one is chosen beside it.'), { status: 400 });
    // One nobody could ever be given (its provider's keys never say whether they have credit) is refused, saying why.
    if (paidNeverGiven(paidId)) {
      throw Object.assign(new Error(`${providerLabel(String(paidId).split('/')[0])} does not say whether a key has credit, so its paid models are never suggested. Its free models can still be top 1, 2 or 3, or its own pick.`), { status: 400 });
    }
  }
  // The same model twice is one suggestion: a second choice that adds nothing is none.
  const second = secondId === freeId ? null : secondId;
  const value = { free: freeId, freeSecond: second, freeThird: thirdId === freeId || thirdId === second ? null : thirdId, paid: paidId };
  // A new version only when the choice changed: saving the same four again tells nobody anything.
  const before = await getStore().getSetting(SETTING).catch(() => null);
  const same = !!before && before.free === value.free && (before.freeSecond || null) === value.freeSecond && (before.freeThird || null) === value.freeThird && (before.paid || null) === value.paid;
  const version = same && before.version ? before.version : new Date().toISOString();
  // Each provider's pick stays as it was: it is set on its own (`setProviderPick`).
  await getStore().setSetting(SETTING, { ...(before || {}), ...value, version });
  return { ...value, version };
}

/**
 * Set one provider's pick, checked: the provider is one that takes a pick (`PICK_PROVIDERS`), each model
 * is that provider's own and one it lists, the free pick is free and the paid pick is not. An empty
 * one clears it; with neither, the provider has no pick and the deployment's four serve it.
 *
 * @param {string} provider
 * @param {{ free?: string | null, paid?: string | null }} picks
 */
export async function setProviderPick(provider, { free = null, paid = null } = {}) {
  const id = String(provider || '');
  if (!PICK_PROVIDERS.includes(id)) {
    if (providerEntry(id) && !mayBeChosenFor(id)) throw Object.assign(new Error(`${providerEntry(id).label}'s models are used only when a person picks one, so they cannot be suggested to everyone.`), { status: 400 });
    throw Object.assign(new Error('A model is picked only for the providers Settings → People lists.'), { status: 400 });
  }
  const label = providerLabel(id);
  const freeId = String(free || '').trim() || null;
  const paidId = String(paid || '').trim() || null;
  if (paidId && NO_CREDIT_SIGNAL.has(id)) throw Object.assign(new Error(`${label}'s keys never say whether they have credit, so it takes no paid pick.`), { status: 400 });
  for (const [model, kind] of [[freeId, 'free'], [paidId, 'paid']]) {
    if (!model) continue;
    if (!mayBeChosenFor(model)) {
      const theirs = providerEntry(providerOf(model))?.label || providerOf(model);
      throw Object.assign(new Error(`${theirs}'s models are used only when a person picks one, so they cannot be suggested to everyone.`), { status: 400 });
    }
    if (providerOf(model) !== id) throw Object.assign(new Error(`That is not one of ${label}'s models: pick one it offers itself.`), { status: 400 });
    const about = await pickFreeness(id, model);
    if (!about.known) throw Object.assign(new Error(`That model is not one ${label} lists.`), { status: 400 });
    if (kind === 'free' && !about.free) throw Object.assign(new Error(`${label}'s free pick has to be a free model.`), { status: 400 });
    if (kind === 'paid' && about.free) throw Object.assign(new Error(`${label}'s paid pick has to be a paid model — the free one is chosen beside it.`), { status: 400 });
  }
  const before = (await getStore().getSetting(SETTING).catch(() => null)) || {};
  const picks = { ...(before.byProvider || {}) };
  if (freeId || paidId) picks[id] = { free: freeId, paid: paidId };
  else delete picks[id];
  // The version stays as it was (fix round 2, item 5): it is what tells everyone once that the
  // deployment's four changed (suggestionNotice.js), and a provider's pick changes none of them.
  await getStore().setSetting(SETTING, { ...before, byProvider: picks });
  return getRecommended();
}

/** Whether this account's keys can run a model: Auto needs OpenRouter; anything else, its own provider. */
export function runnable(id, status = {}) {
  if (!id) return false;
  if (id === AUTO_ID) return !!status.openrouter?.configured;
  return !!status[String(id).split('/')[0]]?.configured;
}

/**
 * The providers this account pays through: those with a key whose account has
 * paid for credit, and those with no free models at all (an own key of
 * Anthropic's or OpenAI's is a paying one).
 */
export function paidProviders(status = {}) {
  return new Set(
    Object.entries(status)
      .filter(([provider, s]) => s?.own && ((s.keys || []).some((k) => k.paid === true) || provider === 'anthropic' || provider === 'openai'))
      .map(([provider]) => provider),
  );
}

/** Whether this account has paid for its models anywhere. */
export const hasPaidKey = (status = {}) => paidProviders(status).size > 0;

/**
 * Whether a free model through this router would answer this account.
 *
 * OrcaRouter's free ids refuse a workspace that has not paid enough: the free tier
 * caps how long one request may be, and every request here carries the tools, and
 * may ask for a linked GitHub account too (docs: routing/free-models). So they are
 * not suggested on a key OrcaRouter has refused on those grounds, or one with no
 * credit at all. A key about which nothing is known yet is given the benefit of the
 * doubt: a refusal is remembered on the first turn, and the suggestion moves on.
 * Which routers' free tiers do this is their entry's `freeTierGated` (registry.js).
 */
function routeWorks(router, kind, status) {
  if (kind !== 'free' || !providerEntry(router)?.freeTierGated) return true;
  const held = status[router];
  // A deployment-wide key is the deployment's to have funded.
  if (!held?.own) return !!held?.configured;
  return (held.keys || []).some((k) => k.freeTier !== 'low' && (k.freeTier === 'high' || k.paid !== false));
}

/**
 * The router to reach a suggestion through, for this account.
 *
 * Its own keys first, because a shared key is the deployment's money and limits:
 * with one router's key, that router; with both, the owner's preference. With none
 * of its own, a deployment-wide key. Only a route that is really in the library
 * counts: "both offer it" is a question about spelling until somebody has looked.
 *
 * @param {string} id  the model as chosen, on either router
 * @param {'free' | 'paid'} kind
 * @param {Record<string, any>} status  providerStatus(userId)
 * @param {Set<string>} paying  what `paidProviders` said, for a paid model
 * @param {{ showing?: boolean }} [options]  for the picker's mark: only which router
 *   this account would reach it through, not whether it is the one to take
 * @returns {Promise<string | null>} the id to suggest, or null when this account cannot run it
 */
export async function pickRoute(id, kind, status, paying, { showing = false } = {}) {
  // Nobody's to be given (a person picks it), not this account's (its provider privacy), or not used.
  if (!mayChooseFor(id, status)) return null;
  const routes = routesOf(id);
  const allowed = (router) => (showing ? !!status[router]?.configured : (kind === 'paid' ? paying.has(router) : !!status[router]?.configured) && routeWorks(router, kind, status));
  // A first-party model, or Auto: there is one way to it.
  if (!Object.keys(routes).length) {
    if (kind === 'paid') return paying.has(String(id).split('/')[0]) ? id : null;
    return runnable(id, status) ? id : null;
  }
  const order = routerOrder(kind);
  const ownFirst = [...order.filter((router) => status[router]?.own), ...order.filter((router) => !status[router]?.own)];
  for (const router of ownFirst) {
    if (!routes[router] || !allowed(router)) continue;
    if (routes[router] === id) return id;
    // A model's name on the other router, only if that router really lists it.
    const about = await freeness(routes[router]);
    if (about.known && about.free === (kind === 'free')) return routes[router];
  }
  return null;
}

/**
 * Whether a suggestion may follow this provider: one of the account's own keys is its, and it is not a
 * provider used only when a person picks it (registry.js `onlyWhenPicked`: none since 1.36.1, CoArena
 * before). The one rule every caller that sets `follow` asks (fix round 3): the key intake, the "Use"
 * route, and suggestionFor.
 *
 * @param {unknown} provider
 * @param {Record<string, any>} status  providerStatus(userId)
 */
export function followable(provider, status) {
  return typeof provider === 'string' && Object.hasOwn(status || {}, provider) && status[provider]?.own === true && mayChooseFor(provider, status);
}

// One provider's pick for this account, of one kind, or null: set, its own, runnable on the account's
// own key (a paid one only where that key says it has credit), and still the kind it was picked as.
async function providerPick(provider, kind, status, paying, rec) {
  const id = rec.byProvider?.[provider]?.[kind];
  if (!id || !mayChooseFor(id, status) || providerOf(id) !== provider || !status[provider]?.own) return null;
  if (kind === 'paid' ? !paying.has(provider) : !routeWorks(provider, kind, status)) return null;
  const about = await pickFreeness(provider, id);
  return about.known && about.free === (kind === 'free') ? { id, kind, label: about.label } : null;
}

// The providers of the account's own keys, in route order: the routers by their rank, then the
// others as Settings → People lists them.
const ownOrder = (status, kind) => [...new Set([...routerOrder(kind), ...PICK_PROVIDERS])].filter((id) => PICK_PROVIDERS.includes(id) && status[id]?.own);

/**
 * The model to suggest to this account, or null: the one rule step 2 of the guide and the model an
 * account that never chose runs (settings.js `usableDefaultModel`) both follow, so the two agree.
 *
 * 1. The administrators' pick for one provider of the account's own (owner, 2026-11-30; the
 *    controller's rulings, fix rounds 2 and 3): the provider of the key just kept (`follow`); else the
 *    first own provider, in the paid route order, whose key says it has credit; else the first own one
 *    in the free route order. Its paid pick where its key says it has credit, else its free pick.
 * 2. With no pick for that provider, the deployment's four, through the account's own keys before a
 *    shared one (`pickRoute`). No other own provider's pick is tried before them.
 *
 * CoArena's models too since 1.36.1 (the owner, 2026-12-03): only a provider used only when a person
 * picks it never is (`mayBeChosenFor`), whichever key is followed.
 *
 * @param {Record<string, any>} status  providerStatus(userId)
 * @param {any} [recommended]  the administrators' choices, when the caller has them already
 * @param {{ follow?: string | null }} [options]  `follow`: the provider of the key just kept, if one was
 * @returns {Promise<{ id: string, kind: 'free' | 'paid', label: string, funded: boolean } | null>}
 */
export async function suggestionFor(status, recommended = null, options = {}) {
  // Only a provider that may be followed is: any other is as if none was given.
  const follow = followable(options.follow, status) ? options.follow : null;
  const rec = { freeSecond: null, freeThird: null, byProvider: {}, ...(recommended || (await getRecommended())) };
  const paying = paidProviders(status);
  const funded = paying.size > 0;
  // One provider (the controller's rulings, fix rounds 2 and 3): the key just kept; else the first own
  // provider, in the paid order, whose own key says it has credit; else the first own one in the free order.
  const followed = follow || ownOrder(status, 'paid').find((id) => paying.has(id)) || ownOrder(status, 'free')[0] || null;
  if (followed) {
    for (const kind of /** @type {const} */ (['paid', 'free'])) {
      const pick = await providerPick(followed, kind, status, paying, rec);
      if (pick) return { ...pick, funded };
    }
  }
  // The paid one only through a provider this account pays through: an Anthropic
  // key that pays says nothing about an OpenRouter key that never has.
  /** @type {{ id: string, kind: 'free' | 'paid' }[]} */
  const tries = [];
  if (rec.paid) tries.push({ id: rec.paid, kind: 'paid' });
  if (rec.free) tries.push({ id: rec.free, kind: 'free' });
  if (rec.freeSecond) tries.push({ id: rec.freeSecond, kind: 'free' });
  if (rec.freeThird) tries.push({ id: rec.freeThird, kind: 'free' });
  for (const choice of tries) {
    const id = await pickRoute(choice.id, choice.kind, status, paying);
    if (!id) continue;
    const about = await freeness(id);
    // Chosen as free when an administrator chose it; the library may know better now.
    if (about.known && about.free === (choice.kind === 'free')) return { id, kind: choice.kind, label: about.label, funded };
  }
  return null;
}

/**
 * The models a turn whose model cannot run gives way to, best first (Task 5c, owner 2026-11-30, "Tự đổi sang gợi ý"):
 * the administrators' suggestion the account can run, for that turn only. The one rule the agent loop asks; nothing else
 * works it out again.
 *
 * 1. Each provider's free pick (`byProvider.<id>.free`), for the providers this account can reach: its own keys first,
 *    then the rest, each in route order. The key just kept on the chat's key card is followed: its provider first. The
 *    failed provider's pick is left out, and so is that of any provider that did not answer this turn (`avoid`), unless the
 *    reason is credit, or the model has gone (its provider's other models still answer): a key without credit still runs its
 *    provider's free models.
 * 2. The deployment's free choices (`free`, `freeSecond`, `freeThird`), routed as `pickRoute` routes a suggestion today.
 * 3. Auto, when the account can run it.
 *
 * Only the picks of step 1 leave the failed provider out (the task's rule is written for them): the deployment's second and third free models
 * are what take over when the first is out (owner, 2026-11-06; on OrcaRouter, hy4-preview has a free allowance of its own,
 * seen LIVE), and Auto is what a free model on OpenRouter whose host failed moves to. Each is free (`freeness`; a Gemini
 * pick by `pickFreeness`), may be chosen for somebody (`mayBeChosenFor`: CoArena's too since 1.36.1) and runs on the keys
 * this account may use (`providerStatus`). Never the model that failed, nor one already tried this turn. A conversation holding Google
 * data gives way only to a provider that may receive it (googleData.js). An incognito one never gives way (PRV-022).
 *
 * @param {Record<string, any>} status  providerStatus(userId)
 * @param {{ failed?: string | null, reason?: 'no_key' | 'no_credit' | 'out' | 'down' | 'gone' | null, follow?: string | null, incognito?: boolean, googleData?: boolean, tried?: string[], avoid?: string[] }} [about]
 * @param {any} [recommended]  the administrators' choices, when the caller has them already
 * @returns {Promise<{ id: string, label: string }[]>}
 */
export async function fallbackFor(status, { failed = null, reason = null, follow = null, incognito = false, googleData = false, tried = [], avoid = [] } = {}, recommended = null) {
  if (incognito) return [];
  const rec = { freeSecond: null, freeThird: null, byProvider: {}, ...(recommended || (await getRecommended())) };
  const away = new Set(avoid);
  // A model that has gone (`gone`) leaves its provider in: its other models still answer.
  if (failed && reason !== 'no_credit' && reason !== 'gone') away.add(providerOf(failed));
  const reach = Object.fromEntries(Object.entries(status || {}).filter(([id]) => !away.has(id)));
  const skip = new Set([failed, ...tried].filter(Boolean));
  const allowed = (id, keys = status) => mayChooseFor(id, status) && runnable(id, keys) && (!googleData || mayReceiveGoogleData(providerOf(id)));
  /** @type {{ id: string, label: string }[]} */
  const out = [];
  const add = (id, label) => {
    if (!skip.has(id) && !out.some((one) => one.id === id)) out.push({ id, label });
  };
  const inOrder = [...new Set([...routerOrder('free'), ...PICK_PROVIDERS])].filter((id) => PICK_PROVIDERS.includes(id) && reach[id]?.configured);
  const followed = follow && reach[follow]?.own && inOrder.includes(follow) ? [follow] : [];
  for (const provider of new Set([...followed, ...inOrder.filter((id) => reach[id].own), ...inOrder])) {
    const id = rec.byProvider?.[provider]?.free;
    if (!id || providerOf(id) !== provider || !allowed(id, reach) || !routeWorks(provider, 'free', reach)) continue;
    const about = await pickFreeness(provider, id);
    if (about.known && about.free) add(id, about.label);
  }
  for (const choice of [rec.free, rec.freeSecond, rec.freeThird]) {
    if (!choice) continue;
    const id = await pickRoute(choice, 'free', status, new Set());
    if (!id || !allowed(id)) continue;
    // Free when an administrator chose it, and prices change: looked at again here.
    const about = await freeness(id);
    if (about.known && about.free) add(id, about.label);
  }
  if (allowed(AUTO_ID)) add(AUTO_ID, 'Auto');
  return out;
}

/**
 * The provider whose key the chat's key card offers when nothing can answer (Task 5c): the guide's own rule
 * (public/js/key-guides.js `keyToOffer`), on the suggestion as the guide is given it.
 *
 * @param {Record<string, any>} status  providerStatus(userId)
 * @param {string | null} failed  the model that could not run
 * @returns {Promise<string | null>}
 */
export async function keyToOfferFor(status, failed) {
  const recommended = await recommendedWithLabels(status).catch(() => null);
  const held = Object.keys(status || {}).filter((id) => status[id]?.own);
  return keyToOffer({ recommended, held, failed: failed ? providerOf(failed) : null, mayOffer: (id) => mayChooseFor(id, status) });
}

/**
 * The four, with their names — for the picker's marks. Given an account's keys,
 * each is named through the router that account would reach it by, so what the
 * picker marks is what pressing it would run.
 *
 * @param {Record<string, any> | null} [status]  providerStatus(userId)
 */
export async function recommendedWithLabels(status = null) {
  const rec = await getRecommended();
  const named = async (id, kind) => {
    if (!id || !mayChooseFor(id, status)) return null;
    const routed = status ? (await pickRoute(id, kind, status, new Set(), { showing: true })) || id : id;
    const about = await freeness(routed);
    return about.known ? { id: routed, label: about.label } : null;
  };
  const [free, freeSecond, freeThird, paid] = await Promise.all([named(rec.free, 'free'), named(rec.freeSecond, 'free'), named(rec.freeThird, 'free'), named(rec.paid, 'paid')]);
  return { free, freeSecond, freeThird, paid };
}

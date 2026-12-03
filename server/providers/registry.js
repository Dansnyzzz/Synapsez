import crypto from 'node:crypto';
import { FACT_OF } from '../../public/js/provider-facts.js';
import { periodOf } from '../freeTierPeriod.js';

// The providers that speak OpenAI's Chat Completions on a host of their own, in one table
// (1.36.0). Each module that used to ask "is this OpenRouter?" or "is this OrcaRouter?"
// reads a field here instead, so a provider is added by adding its entry, not by finding
// every `if` that named the others.
//
// What stays outside: Anthropic, OpenAI and Google have adapters of their own
// (anthropic.js, openaiCompatible.js used directly, google.js), and Auto is OpenRouter's
// router by definition (autoPick.js). Ids here are stored — in keys, usage rows and model
// ids like `openrouter/...` — so an id is never renamed.
//
// This module imports nothing of the app's but the facts the browser shares
// (public/js/provider-facts.js: names, key hints and shapes, keys pages, guides) and the
// clock the free allowances keep (freeTierPeriod.js, which imports nothing), so every other
// module can read it without a cycle. Nothing in it changes after load: the same instance
// serves every account.
//
// Runcrate and CoArena (Task 2) are built from their docs, read in full on 2026-11-23, and from
// what their real services answered that day with the owner's keys. A fact seen live says
// "checked 2026-11-23"; one still marked "from docs, unconfirmed" waits for
// scripts/providers-check.mjs, whose output says, fact by fact, what to change here.

/**
 * @typedef {{ ok: boolean | null, account?: string | null, paid?: boolean | null, freeTier?: 'high' | null, reason?: string, why?: string, modelsOff?: string[] }} KeyCheck
 *   `ok`: true the key works, false it is refused, null it could not be asked — and `why` what its
 *   provider says must be done first (`keyAnswer`).
 * @typedef {(url: string, headers: Record<string, string>) => Promise<Response>} KeyGet
 * @typedef {{ kind: 'spent' | 'busy' | 'key' | 'refused' | 'unavailable' | 'fatal' | 'declined' | 'capped' | 'unpaid', retryAfterMs?: number, resetsAt?: 'monday' | '00:00Z', until?: number, stated?: boolean, saturated?: boolean, overloaded?: boolean, length?: boolean, why?: string, expired?: boolean, code?: string, unique?: boolean, freeOnly?: boolean, freeToo?: boolean, paidOnly?: boolean, alternative?: string, models?: string[], day?: { limit: number | null } }} ErrorReading
 *   `resetsAt`: a spent free allowance, and when it comes back (`until`, epoch ms, when the
 *   provider said; `stated`, that it is the provider's own date and not one held back here). `saturated`: the provider's capacity, not this key's window. `overloaded`:
 *   the provider says it is busy. `length`: refused for the request's length. `why`: a refusal
 *   said in plain words — of this model ('model'), of this account until it does something
 *   ('card', 'github', 'terms'), of a prompt too long for free ('too_long'), of a balance that does
 *   not cover it ('credits'; `freeToo`, where a balance below nothing stops its free models too), of
 *   what the key may do ('permission', 'not_allowed'), of billing a Google key lacks ('billing'); for
 *   `unavailable`, a model turned off ('off'), not live yet ('not_yet', and the `alternative` its
 *   provider names) or a free tier paused ('paused'). `declined`: this message, whatever key or
 *   provider it is sent by — a content filter ('content'), the model itself ('refusal'), a rule the
 *   account set ('guardrail') — or this one request, for what it may cost ('too_costly'). `capped`:
 *   a limit somebody set on the key ('key') or a budget ('budget'), spent `until`. `unpaid`: a 402
 *   that names no cause. `freeOnly`, `paidOnly`: which models it is said of. `models`: the models a
 *   limit is counted on, and no others; `day`: that it is a day's, and how many. `expired`: a key past its date.
 *   `code`: the provider's own name for it. `unique`: a name no one else uses — only such a
 *   reading is taken from an error whose provider is not known (providers/index.js `classify`).
 * @typedef {object} ProviderEntry
 * @property {string} id                 as stored: the part before the first slash of a model id
 * @property {string} label
 * @property {string} baseURL            Chat Completions lives at `${baseURL}/chat/completions`
 * @property {string} envKey             the deployment's own key (settings.js)
 * @property {string} keyHint
 * @property {RegExp | null} keyShape    from public/js/provider-facts.js, which the browser reads too; null when not stated
 * @property {boolean} strictKeyShape    a secret without the shape, pasted here, is refused
 * @property {string} console            where a person makes a key
 * @property {{ path: string, needsKey: boolean, details: string | null, freePackage: string | null, shape: 'openrouter' | 'openai' | 'features' | 'capabilities', tools: boolean }} models
 *   `shape`: how its list reads (models.js `rowFacts`) — OpenRouter's fields (pricing, architecture,
 *   supported_parameters); OpenAI's sparse `{ id, object, owned_by }`, which say nothing of what a
 *   model does; Runcrate's (input_modalities, output_modalities, supported_features, free_tier);
 *   or CoArena's (`capabilities`). `tools`: whether its Chat Completions take tools; without them
 *   it has nothing to offer here.
 * @property {(model: { id: string, priceIn: number | null, priceOut: number | null, freeTier?: boolean }) => boolean} isFree
 *   `freeTier`: the list's own word that a model is free, where its rows carry one.
 * @property {{ kind: 'weekly' | 'daily' | 'perMinute' | null, resetsAt?: 'monday' | '00:00Z', perMinute?: number, concurrent?: number, usdPerDay?: number }} limits
 * @property {{ path: string, read: (body: any) => Record<string, any>, more?: Record<string, string>, readMore?: (bodies: Record<string, any>) => Record<string, any>, reportsNothing?: string[], live?: boolean }} [account]
 *   a key-scoped address and how its answer reads (the Usage page, usageReport.js). `more`: other
 *   addresses of the same key, whole, each read as it answers (`readMore`). `reportsNothing`: what
 *   none of them says ('free': the free allowance), counted here instead and said so. `live`: its
 *   limits and the models it has off are read with the catalogue too (providerLive.js).
 * @property {(said: { model: string | null, provider: unknown, metadata: any }, header: (name: string) => string | null) => { model?: unknown, host?: unknown, attempt?: unknown }} [answered]
 *   who answered, from what its stream said (`model`, and OpenRouter's `provider` and `openrouter_metadata`)
 *   and its headers; without one, the stream's `model`. Cleaned and bounded by answered.js.
 * @property {(status: number, body: any, headers?: Headers | Record<string, string> | null) => ErrorReading | null} readsError
 * @property {boolean} mayReceiveGoogleData
 * @property {boolean} offeredInSettings
 * @property {{ clip: string | null, page: string, steps: string[] }} guide
 * @property {{ tier: string, source: string, quote: string | null, checked: string }} policy
 * @property {() => Record<string, string>} headers
 * @property {false | 'root' | 'blocks'} markCache  how it is asked to cache the prompt prefix (markPromptCache): OpenRouter's marker on
 *   the whole request, or markers on content blocks; false, not asked
 * @property {{ body?: string, header?: string, notFor?: RegExp } | null} session  where it is told which conversation a request is part
 *   of, so it keeps one on the host whose cache holds it: a field of the body, or a header (providers/index.js `sessionFor`); `notFor`,
 *   the models it is never said to
 * @property {RegExp | null} [picturesByAddress]  the families its docs say read a picture best from an https address than inline:
 *   a request with a picture they refuse is said to be that (providers/index.js `notTakenError`)
 * @property {boolean} dataPolicy        takes a per-request data policy: Strict privacy reaches the wire
 * @property {boolean} replaysReasoning  structured reasoning is kept and sent back next step
 * @property {'reasoning' | 'reasoning_effort'} effortParam
 * @property {RegExp | null} thinkingSwitch  families whose thinking is on or off rather than a dial
 * @property {{ free: string, makers: Record<string, string> } | null} spelling  same models as the other routers, spelled its way
 * @property {{ free: number, paid: number } | null} routeRank  for a model several routers list: its place in the order a suggestion is reached through (recommend.js); null for one that is no router
 * @property {boolean} freeTierGated     its free models refuse a workspace that has not paid enough
 * @property {boolean} oneAccountOneKey  two keys of one account share its limits, so the second is refused
 * @property {boolean} [reportsNothing]  no address says anything of a key: the Usage page counts here and links to its console
 * @property {boolean} [billsPastFree]   past its free allowance, a free model bills an account that holds credit or a card
 * @property {boolean} [onlyWhenPicked]  nothing may choose it for anybody: Auto, a suggestion, a fallback, a default, a guest (`mayBeChosenFor`).
 *   No entry sets it since 1.36.1, when the owner opened CoArena to all of these (2026-12-03); kept as the one switch they all ask
 * @property {boolean} [keepsWhatItIsSent]  it keeps what it is sent and may license it on: the model picker's note says so
 *   before the press, the privacy page says so, and a pick of it kept for later runs only while it is the default (`keptPick`)
 * @property {boolean} [neverLent]  never lent where nobody chose it nor was it suggested: the eyes lent to a model that cannot
 *   see, the new-models news (`mayBeLent`)
 * @property {number} [usualMaxTokens]   the most a turn asks for unless it needs a long output: a provider that bills the whole limit,
 *   or sizes a request by its reservation (Runcrate's free capacity counts the prompt plus `max_tokens`)
 * @property {(key: string, get: KeyGet) => Promise<KeyCheck>} checkKey
 */

// What both sides know of a provider (public/js/provider-facts.js), as an entry holds it.
function factsOf(id) {
  const fact = FACT_OF.get(id);
  return {
    label: fact.label,
    keyHint: fact.keyHint,
    keyShape: fact.keyShape,
    console: fact.console,
    guide: { clip: fact.guide.clip, page: fact.guide.page, steps: [...fact.guide.steps] },
  };
}

// Both routers take the same attribution: a referer and a title naming the app. Read per
// call, so PUBLIC_URL is the deployment's at the time.
const attribution = () => ({ 'HTTP-Referer': process.env.PUBLIC_URL || 'https://github.com/', 'X-Title': 'Ephapse' });

// Free by the price and only by the price (models.js `normalise`): a `:free` or `-free` in
// the id is a naming convention, and trusting it would let a rename upstream bill somebody.
const pricedAtNothing = (model) => model?.priceIn === 0 && model?.priceOut === 0;

// What a status says on its own, in the words plainFailure uses: a spent allowance, a
// limit to wait out, a key refused. Anything else is not this table's to read.
function byStatus(status) {
  if (status === 402) return { kind: 'spent' };
  if (status === 429) return { kind: 'busy' };
  if (status === 401 || status === 403) return { kind: 'key' };
  return null;
}

// A duration as a rate-limit header writes one ("60s", "1m0s", "500ms"), in milliseconds, or null.
export function durationMs(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text) * 1000;
  let total = 0;
  let rest = text;
  /** @type {Array<[string, number]>} */
  const units = [['h', 3_600_000], ['m', 60_000], ['s', 1000], ['ms', 1]];
  for (const [unit, ms] of units) {
    const match = new RegExp(`^(\\d+(?:\\.\\d+)?)${unit}(?![a-z])`).exec(rest);
    if (match) {
      total += Number(match[1]) * ms;
      rest = rest.slice(match[0].length);
    }
  }
  return rest === '' && total > 0 ? Math.round(total) : null;
}

// The refusal itself, from a body as the OpenAI SDK hands it over (`{ error }`) or as it came.
const errorOf = (body) => (body?.error && typeof body.error === 'object' ? body.error : body && typeof body === 'object' ? body : {});

// One header, whatever shape the headers arrived in: a `Headers`, a plain object in any case, or none.
function headerIn(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name) ?? null;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) if (String(key).toLowerCase() === wanted) return value == null ? null : String(value);
  return null;
}

// Beyond a day, a header is lying or a clock is wrong.
const MAX_SANE_WAIT_MS = 24 * 3600_000;

/**
 * How long a provider's headers say to wait, in milliseconds, or null. Returned in full
 * rather than clamped: the caller needs the difference between "twenty seconds" and
 * "tomorrow morning". The one reading of these headers: `classify` (providers/index.js)
 * and every entry's `readsError` ask it.
 *
 * @param {(name: string) => string | null} header
 */
export function statedWait(header, now = Date.now()) {
  const sane = (ms) => (Number.isFinite(ms) && ms > 0 && ms <= MAX_SANE_WAIT_MS ? Math.round(ms) : null);

  // `retry-after-ms`, where a provider sends it beside `Retry-After`: the finer of the two (Runcrate's 529).
  // One of nothing, or of more than a day, is no answer: `Retry-After` is read instead (review m3).
  const exact = header('retry-after-ms');
  const precise = exact != null && String(exact).trim() !== '' ? sane(Number(exact)) : null;
  if (precise != null) return precise;

  // `Retry-After` is either a number of seconds or an HTTP date.
  const after = header('retry-after');
  if (after != null && String(after).trim() !== '') {
    const seconds = Number(after);
    if (Number.isFinite(seconds)) return sane(seconds * 1000);
    const when = Date.parse(String(after));
    if (Number.isFinite(when)) return sane(when - now);
  }

  // `X-RateLimit-Reset` has no agreed unit. OpenRouter sends epoch
  // milliseconds, others send epoch seconds, and a few send a plain duration —
  // so tell them apart by magnitude rather than by trusting the name.
  const reset = Number(header('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) {
    if (reset > 1e12) return sane(reset - now);
    if (reset > 1e9) return sane(reset * 1000 - now);
    return sane(reset * 1000);
  }

  return null;
}

const waitIn = (headers) => statedWait((name) => headerIn(headers, name));

const textOf = (value) => (typeof value === 'string' ? value : '');
// What is inside `error.metadata`, where a refusal has any.
const metadataOf = (error) => (error?.metadata && typeof error.metadata === 'object' ? error.metadata : {});
// The HTTP status a failure would have had, where its body carries one as its code (OpenRouter's): the only one there is for a
// failure inside a reply, whose line had already said 200 (Task 2c).
export const statusIn = (error) => (Number.isInteger(error?.code) && error.code >= 400 && error.code < 600 ? error.code : 0);

// A cap's reset, where it gave one that is still to come: the date it gave, however far off. It is only what is said; the key is
// asked again within the hour whatever it is (providers/index.js `classify`, review N-4).
const capUntil = (at, now = Date.now()) => (at == null || !(at > now) ? {} : { until: at, stated: true });
// The instant a message carries ("resets at 2026-12-01T00:00:00Z", "… 2026-12-01 00:00 UTC"), read as UTC; null without one.
const instantIn = (message) => {
  const found = /(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/.exec(message);
  return found ? moment(`${found[1]}T${found[2]}Z`) : null;
};
const firstOfNextMonth = (now = new Date()) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
// A reset this far off is an allowance that comes back, not a limit to wait out.
const FAR_MS = 3_600_000;
// A model id a provider named, to be said to a person: an id's own characters and no more.
const modelIdIn = (value) => (/^[\w.:/@-]{1,120}$/.test(textOf(value)) ? value : null);

// When a spent free allowance comes back: the next Monday at 00:00 UTC, or the next 00:00 UTC.
export const resetMoment = (resetsAt, now = new Date()) => periodOf(resetsAt === 'monday' ? 'week' : 'day', now).ends;

// An account's id, kept only as a hash: enough to tell two keys of one account, nothing more.
const accountHash = (id) => crypto.createHash('sha256').update(String(id)).digest('base64url').slice(0, 22);

/**
 * What OrcaRouter's billing summary says about a key: the credit it can draw on,
 * as a number, or null if it did not say. Live, 2026-11-04: `hard_limit_usd` is
 * the balance left — it is not what was ever paid, which no endpoint reports.
 *
 * @param {any} body  `GET /v1/dashboard/billing/subscription`
 */
export const orcaBalance = (body) => (typeof body?.hard_limit_usd === 'number' && Number.isFinite(body.hard_limit_usd) ? body.hard_limit_usd : null);

/**
 * The workspace's wallet, and what this key may spend of it, as a number or null.
 * Live, 2026-11-07: `GET /v1/tools/balance` answered a wallet of 20 and 5.83
 * spendable, where the billing summary above says 6, a key's own ceiling. The wallet
 * is what proves a top-up; reading the ceiling as the balance left an owner with $20
 * told nobody could say how much had been paid.
 *
 * @param {any} body  `GET /v1/tools/balance`
 */
export const orcaWallet = (body) => {
  const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  return { wallet: number(body?.data?.wallet_usd), spendable: number(body?.data?.spendable_usd) };
};

/**
 * What a balance proves. Any credit can pay for a paid model. Whether the
 * workspace has reached the free tier's upper rung is lifetime spend, unreadable,
 * except that a balance past the rung cannot have been paid for with less. No
 * credit at all reads as not paid: it could be spent, and either way a paid model
 * has nothing to draw on.
 *
 * @param {number | null} balance
 * @param {number} rung  the spend that unlocks the upper rung (`free_tier.tiers`)
 * @returns {{ paid: boolean | null, freeTier: 'high' | null }}
 */
export function orcaStanding(balance, rung = 20) {
  if (balance == null) return { paid: null, freeTier: null };
  return { paid: balance > 0, freeTier: balance >= rung ? 'high' : null };
}

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
const ORCAROUTER_BASE = 'https://api.orcarouter.ai/v1';
// Each answered at these addresses (checked 2026-11-23).
const RUNCRATE_BASE = 'https://api.runcrate.ai/v1';
const COARENA_BASE = 'https://coarena.ai/api/v1';

// The values below are what the code said before the table existed; test/provider-registry
// pins each one. A limit is the provider's published figure as the app already states it
// (usage-math.js, the guide's `onb.3.limits`), not a measurement.
// OpenRouter's typed errors by the status each maps to (its errors page, read 2026-11-24), for one that arrives without a code.
const OPENROUTER_TYPES = {
  authentication: 401,
  payment_required: 402,
  permission_denied: 403,
  content_policy_violation: 403,
  refusal: 403,
  rate_limit_exceeded: 429,
  server: 500,
  unmapped: 500,
  provider_unavailable: 502,
  provider_overloaded: 503,
  timeout: 504,
};
const OPENROUTER_CAPS = { openrouter_guardrail_budget: 'budget', openrouter_workspace_budget: 'budget', openrouter_key_limit: 'key' };

const OPENROUTER = {
  id: 'openrouter',
  ...factsOf('openrouter'),
  baseURL: OPENROUTER_BASE,
  envKey: 'OPENROUTER_API_KEY',
  strictKeyShape: true,
  // Public: the whole catalogue is published without a key.
  models: { path: '/models', needsKey: false, details: null, freePackage: null, shape: 'openrouter', tools: true },
  isFree: pricedAtNothing,
  // Free models: 20 requests a minute, and a day's allowance counted from midnight UTC.
  limits: { kind: 'daily', resetsAt: '00:00Z', perMinute: 20 },
  // Most of its 402s and 403s say nothing of the key (its errors and limits pages, read 2026-11-24): what one means is in
  // `error.metadata` — `limit_source`, `error_type`, `reason` — and a key is refused by a 401 alone (Task 2c).
  readsError(status, body, headers) {
    const error = errorOf(body);
    const meta = metadataOf(error);
    const type = textOf(meta.error_type);
    const source = textOf(meta.limit_source);
    // Inside a reply there is no status of its own: the key was taken before the line said 200.
    const inside = !status;
    const at = status || statusIn(error) || OPENROUTER_TYPES[type] || 0;
    if (type === 'refusal') return { kind: 'declined', why: 'refusal', code: type };
    if (type === 'content_policy_violation' || (at === 403 && (Array.isArray(meta.reasons) || typeof meta.flagged_input === 'string'))) return { kind: 'declined', why: 'content', code: 'content_policy_violation' };
    // A budget or the key's own limit, spent: "resets_at", an ISO instant, or null for one that never does.
    if (Object.hasOwn(OPENROUTER_CAPS, source)) return { kind: 'capped', why: OPENROUTER_CAPS[source], ...capUntil(moment(meta.resets_at)), code: source, unique: true };
    if (at === 403 && (Array.isArray(meta.patterns) || /^Request blocked\b/i.test(textOf(error.message)))) return { kind: 'declined', why: 'guardrail', code: 'guardrail' };
    if (at === 402) {
      // This one request may cost more than the balance covers: retrying it "will not help".
      if (meta.reason === 'weight_exceeds_budget') return { kind: 'declined', why: 'too_costly', code: 'weight_exceeds_budget', unique: true };
      // Too much running at once, on an account that has the money: the header says when to ask again.
      if (source === 'openrouter_in_flight_budget') return { kind: 'busy', retryAfterMs: waitIn(headers) ?? 15_000, paidOnly: true, code: source, unique: true };
      // Its page: `payment_required` is "insufficient credits", as `limit_source` says it in other words.
      if (source === 'openrouter_credits' || type === 'payment_required' || inside) return { kind: 'refused', why: 'credits', freeToo: true, code: source || 'payment_required', ...(source ? { unique: true } : {}) };
      return { kind: 'unpaid' };
    }
    if (at === 403) return { kind: 'refused', why: 'permission', code: type || 'permission_denied' };
    if (at === 401) return inside ? null : { kind: 'key' };
    if (at === 429) {
      const wait = waitIn(headers);
      // Its own limit on free models, in its own header, hours away: the day's allowance, and when it comes back.
      const reset = Number(headerIn(headers, 'x-ratelimit-reset'));
      if (wait != null && wait >= FAR_MS && reset > 1e12) return { kind: 'spent', resetsAt: '00:00Z', until: reset, stated: true, freeOnly: true };
      return { kind: 'busy', ...(wait != null ? { retryAfterMs: wait } : {}) };
    }
    if (type === 'provider_overloaded') return { kind: 'busy', saturated: true, overloaded: true, code: type };
    return null;
  },
  // Only as Strict: asked per request for zero-retention endpoints (googleData.js).
  mayReceiveGoogleData: true,
  offeredInSettings: true,
  policy: {
    tier: 'by_endpoint',
    source: 'https://openrouter.ai/docs/guides/features/zdr',
    quote: 'we take a conservative stance and assume that the endpoint both retains and trains on data',
    checked: '2026-11-06',
  },
  // Asked for what its router did, which comes back as `openrouter_metadata` (seen live, 2026-11-24).
  headers: () => ({ ...attribution(), 'X-OpenRouter-Metadata': 'enabled' }),
  // The host that served it is in the stream's own `provider`, and in the metadata with the attempt that did.
  answered: ({ model, provider, metadata }) => ({
    model,
    host: provider ?? (Array.isArray(metadata?.endpoints?.available) ? metadata.endpoints.available.find((one) => one?.selected === true)?.provider : null),
    attempt: metadata?.attempt,
  }),
  markCache: 'root',
  // "A top-level field … at most 256 characters"; with it, sticky routing starts at the first request that succeeds (its
  // prompt-caching page, read 2026-11-24). It also groups the requests on the key owner's Logs page: see `sessionFor`.
  session: { body: 'session_id' },
  dataPolicy: true,
  replaysReasoning: true,
  effortParam: 'reasoning',
  thinkingSwitch: null,
  // Its maker names, where they differ from the canonical (OrcaRouter's): see modelRoutes.js.
  spelling: { free: ':free', makers: { grok: 'x-ai', kimi: 'moonshotai' } },
  // The owner's order (2026-11-04): an account with both routers' keys reaches a free model through
  // OrcaRouter and a paid one through OpenRouter.
  routeRank: { free: 2, paid: 1 },
  freeTierGated: false,
  oneAccountOneKey: true,
  // `/key` names the account a key belongs to, and whether it ever bought credit.
  async checkKey(key, get) {
    const res = await get(`${OPENROUTER_BASE}/key`, { Authorization: `Bearer ${key}` });
    if (!res.ok) return checkedAs('openrouter', res);
    const data = (await res.json())?.data || {};
    // An organisation's keys share its credit and its limits; a person's, theirs.
    const owner = data.organization_id || data.creator_user_id || null;
    return { ok: true, account: owner ? accountHash(owner) : null, paid: typeof data.is_free_tier === 'boolean' ? !data.is_free_tier : null };
  },
};

const ORCAROUTER = {
  id: 'orcarouter',
  ...factsOf('orcarouter'),
  baseURL: ORCAROUTER_BASE,
  envKey: 'ORCAROUTER_API_KEY',
  strictKeyShape: true,
  // `/v1/models` is the sparse list; the other two fill it in (models.js `enrichOrcaCatalogue`).
  models: {
    path: '/models',
    needsKey: false,
    details: 'https://api.orcarouter.ai/api/pricing',
    freePackage: 'https://api.orcarouter.ai/api/free-package/public',
    shape: 'openrouter',
    tools: true,
  },
  isFree: pricedAtNothing,
  // Per workspace, from 00:00 UTC; how many depends on what it has paid (the free package).
  limits: { kind: 'daily', resetsAt: '00:00Z' },
  // Its free tier says which refusal it is in `error.metadata.reason`, and its docs say to
  // read that rather than the message or the status. `classify` (providers/index.js) asks
  // this, and reads these nowhere else.
  readsError(status, body, headers) {
    const error = errorOf(body);
    const reason = error?.metadata?.reason;
    if (reason === 'err_free_prompt_cap') return { kind: 'refused', length: true, code: reason, unique: true };
    if (reason === 'err_free_access_denied') return { kind: 'refused', code: reason, unique: true };
    if (reason === 'err_free_rate') {
      // The header's wait first, then the body's own figure. Neither: the free channel is
      // saturated, not this window — a pause, then another way.
      const stated = Number(error.metadata.retry_after_seconds);
      const wait = waitIn(headers) ?? (stated > 0 ? stated * 1000 : null);
      return wait == null ? { kind: 'busy', saturated: true, code: reason, unique: true } : { kind: 'busy', retryAfterMs: wait, code: reason, unique: true };
    }
    // `orcarouter/free` found no free model able to serve this: the key is fine.
    if (error?.code === 'free_quota_exhausted') {
      const wait = waitIn(headers);
      return { kind: 'busy', saturated: true, code: 'free_quota_exhausted', unique: true, ...(wait != null ? { retryAfterMs: wait } : {}) };
    }
    // A reading by its sentence or its status alone is never `unique`: those name nobody.
    const code = textOf(error?.code);
    const message = textOf(error?.message);
    // Out of credit: its paid models stop, and its free ones never draw on the wallet.
    if (code === 'insufficient_user_quota') return { kind: 'refused', why: 'credits', code, unique: true };
    // "Which 403 is it?" (its errors page, read 2026-11-24): topping up fixes some and does nothing for others, and none but the
    // key's own address list is the key's. Messages may be localised: a code, a stable prefix, or the instant in it, is read.
    const cycle = /^token cycle spend limit reached\b/i.test(message);
    if (cycle || (code === 'access_denied' && instantIn(message) != null)) return { kind: 'capped', why: 'key', ...capUntil(instantIn(message)), code: 'token_cycle_spend_limit' };
    if (code === 'pre_consume_token_quota_failed') return { kind: 'capped', why: 'key', code, unique: true };
    // A member's or an agent's monthly budget. It names no date: months here start on the 1st, UTC (its key-limits page).
    if (code === 'budget_exceeded') return { kind: 'capped', why: 'budget', until: firstOfNextMonth(), code };
    if (code === 'model_not_yet_available' || status === 425) {
      const alternative = modelIdIn(metadataOf(error).closest_live_alternative);
      return { kind: 'unavailable', why: 'not_yet', ...(alternative ? { alternative } : {}), code: 'model_not_yet_available', ...(code ? { unique: true } : {}) };
    }
    if (/^(?:prompt_blocked|sensitive_words_detected|violation_fee\b)/.test(code)) return { kind: 'declined', why: 'content', code };
    if (/^(?:guardrail_blocked|firewall_blocked|firewall_approval_pending)$/.test(code)) return { kind: 'declined', why: 'guardrail', code };
    if (/^This token has no access to model\b/i.test(message)) return { kind: 'refused', why: 'not_allowed', code: 'model_not_on_key' };
    if (status === 403) return code === 'access_denied' ? { kind: 'key', code } : { kind: 'refused', why: 'permission', ...(code ? { code } : {}) };
    if (status === 402) return { kind: 'refused', why: 'credits', ...(code ? { code } : {}) };
    return byStatus(status);
  },
  // No per-request switch keeps what it is sent out of training.
  mayReceiveGoogleData: false,
  offeredInSettings: true,
  // Its docs, read 2026-11-24 (Task 2c): it never trains on prompts or answers, keeps their words only if request logging is on for
  // the workspace, and keeps each request's details 13 months; the model's provider handles it under its own terms, which it keeps no
  // table of; and nothing states the free models' terms. Both halves are said (route.tier.gateway), never "does not train" alone.
  policy: { tier: 'gateway', source: 'https://docs.orcarouter.ai/privacy/training-policies', quote: 'never trains on your prompts or responses', checked: '2026-11-24' },
  // Without the cost header `usage.cost_usd` is stripped, and every turn was priced from
  // our own table (docs: operations/per-request-cost). Its peak-hour rates are not in it.
  headers: () => ({ ...attribution(), 'X-OrcaRouter-Include-Cost': 'true' }),
  // Its stream names the bare upstream model; its headers name the one it routed to, in full (its response-headers page, read
  // 2026-11-24). `x-orca-route` was seen live that day; the router's own and the fallback's are from the page, not seen yet.
  answered: ({ model }, header) => ({ model: header('x-orca-resolved-model') || header('x-orca-fallback-model') || /(?:^|;)\s*model=([^;]+)/.exec(header('x-orca-route') ?? '')?.[1] || model }),
  // Claude's `cache_control` on content blocks and OpenAI's `prompt_cache_key` are "passed through unchanged" (its prompt-cache
  // page, read 2026-11-24): paid Claude and GPT turns paid the whole prompt on every step without them.
  markCache: 'blocks',
  // "Any stable string", the same for every turn of a conversation, and hashed before it is used (its session-affinity page,
  // read 2026-11-24).
  // Not to its routers but the free one (review, item 6): the same page says a session is what lets a router move a conversation to a
  // stronger model ("Escalation"), which costs more. `orcarouter/free` never leaves the free models. The library lists none of its
  // routers but the free one (models.js `keeps`); this is for a chat or a setting that still names one from before.
  session: { header: 'X-OrcaRouter-Session-Id', notFor: /^orcarouter\/(?!free$)/i },
  // Its vision page (read 2026-11-24): an inline `data:` picture works for OpenAI and Gemini; for Anthropic and xAI Grok models,
  // "prefer" an https address. What is sent is not changed (the owner's ruling, Task 2c): such a model refusing a request with a
  // picture is said plainly. Its maker names are the canonical ones (modelRoutes.js), `grok` for Grok.
  picturesByAddress: /^(?:anthropic|grok|x-?ai)\//i,
  dataPolicy: false,
  replaysReasoning: false,
  effortParam: 'reasoning_effort',
  // DeepSeek and GLM, measured 2026-11-12: see `reasoningParams` in openaiCompatible.js.
  thinkingSwitch: /deepseek|glm|z-ai/i,
  spelling: { free: '-free', makers: {} },
  routeRank: { free: 1, paid: 2 },
  freeTierGated: true,
  oneAccountOneKey: false,
  // The wallet where it can be read: a key's own ceiling proves nothing about what was paid.
  async checkKey(key, get) {
    const wallet = await get(`${ORCAROUTER_BASE}/tools/balance`, { Authorization: `Bearer ${key}` }).catch(() => null);
    if (wallet?.ok) {
      const { wallet: held } = orcaWallet(await wallet.clone().json().catch(() => null));
      if (held !== null) return { ok: true, ...orcaStanding(held) };
    }
    const res = await get(`${ORCAROUTER_BASE}/dashboard/billing/subscription`, { Authorization: `Bearer ${key}` });
    if (!res.ok) return checkedAs('orcarouter', res);
    return { ok: true, ...orcaStanding(orcaBalance(await res.json())) };
  },
};

// The habits the two below share, being plain OpenAI-compatible hosts: nothing asked of the
// wire beyond Chat Completions itself, no data policy to send, nothing replayed, the standard
// effort dial (sent only to a model the library knows reasons), and none of the routers'
// cross-spelling. Both took the standard request live (checked 2026-11-23).
const PLAIN_WIRE = {
  headers: () => ({}),
  markCache: false,
  session: null,
  dataPolicy: false,
  replaysReasoning: false,
  effortParam: /** @type {'reasoning_effort'} */ ('reasoning_effort'),
  thinkingSwitch: null,
  spelling: null,
  routeRank: null,
  freeTierGated: false,
  oneAccountOneKey: false,
  offeredInSettings: true,
  // None of them says it keeps a free prompt out of training: googleData.js keeps Google data away.
  mayReceiveGoogleData: false,
};

// What a key-scoped address says about a key, read as the figures the Usage page shows
// (usageReport.js): never the key nor the label it was given, never a field the provider sets wrongly, and a figure it does
// not state is null all the way to the page, which draws nothing for it — never a zero in its name. Each reads its own
// provider's answer, as it came live (checked 2026-11-23).
const figure = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
// A moment a provider states — epoch milliseconds, or ISO — as milliseconds; null for one nobody can
// mean: a count of seconds, a number no date has, words. A page that draws a date it cannot is blank.
const MOMENTS = [Date.UTC(2020, 0, 1), Date.UTC(2060, 0, 1)];
export const moment = (value) => {
  const at = typeof value === 'number' ? value : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? Date.parse(value) : NaN;
  return at >= MOMENTS[0] && at <= MOMENTS[1] ? at : null;
};

// Runcrate's `GET /v1/auth/key`. Undocumented, but it answered live, and a wrong key gets 401
// there — as it does on the list, the fallback if it ever goes. Its `is_free_tier` is false on a
// GitHub-signup key that does answer free models, so nothing here is read from it.
const runcrateAccount = (body) => {
  const data = body?.data || {};
  return {
    used: figure(data.usage),
    limit: figure(data.limit),
    left: figure(data.limit_remaining),
    perMinute: data.rate_limit?.interval === '1m' ? figure(data.rate_limit?.requests) : null,
    balance: figure(body?.credits?.balance),
  };
};

// Runcrate's two documented billing addresses, on its site's host (both answered 200 with the key,
// checked 2026-11-23): what the whole workspace holds and has spent, every key in it together.
const RUNCRATE_BILLING = {
  balance: 'https://www.runcrate.ai/api/v1/billing/balance',
  usage: 'https://www.runcrate.ai/api/v1/billing/usage',
};
const runcrateBilling = ({ balance, usage }) => {
  const held = balance?.data || {};
  const spent = usage?.data || {};
  return {
    workspace: {
      balance: figure(held.creditsBalance),
      active: figure(held.activeUsageCost),
      perHour: figure(held.burn_usd_per_hour),
      runwayHours: figure(held.runway_hours),
      requests: figure(spent.total_requests),
      tokens: figure(spent.total_tokens),
      spent: figure(spent.total_cost),
    },
  };
};

// CoArena's `GET /api/v1/key`: its limits, what today has used, when the day resets, the models
// it has turned off, and when the key itself runs out (30, 90 or 365 days). The minute's limit is
// the smallest of the three it states: a call counts against the key, the account and the model.
// (`/limits` says the same; the POST beside it asks CoArena to raise the account's limits, and is
// never called.)
const coarenaAccount = (body) => {
  const data = body?.data || {};
  const limits = data.limits || {};
  const today = data.usage_today || {};
  const refused = today.refused || {};
  const minutes = [limits.requests_per_minute_key, limits.requests_per_minute_account, limits.requests_per_minute_model].map(figure).filter((n) => n > 0);
  return {
    perMinute: minutes.length ? Math.min(...minutes) : null,
    concurrent: figure(limits.concurrency),
    usdPerDay: figure(limits.usd_per_day),
    requestsPerDay: figure(limits.requests_per_day),
    usedUsd: figure(today.used_usd ?? today.cost_usd),
    heldUsd: figure(today.held_usd),
    requestsToday: figure(today.requests),
    resetsAt: moment(today.resets_at),
    refused: { rate: figure(refused.rate), concurrency: figure(refused.concurrency), quota: figure(refused.quota), shared: figure(refused.shared) },
    expiresAt: moment(data.expires_at),
    // Null when it does not say: no list is not an empty one.
    modelsOff: Array.isArray(data.switches?.models_off) ? data.switches.models_off.map(String).slice(0, 100) : null,
  };
};

// A key checked at its provider's key-scoped address: a 401 is a refusal, an answer proves the key
// works, and anything else is "could not ask" (`checkedAs`). A credit balance above nothing is the
// one thing taken to mean the account has paid.
const accountCheck = (id, base, account, headers) =>
  async function checkKey(key, get) {
    const res = await get(`${base}${account.path}`, { ...headers(), Authorization: `Bearer ${key}` });
    if (!res.ok) return checkedAs(id, res);
    const figures = account.read(await res.json().catch(() => null));
    return { ok: true, paid: figures.balance > 0 ? true : null, ...(Array.isArray(figures.modelsOff) ? { modelsOff: figures.modelsOff } : {}) };
  };

// The wait a refusal states: Retry-After (or its -ms), else a rate-limit header's duration.
const waitOf = (headers) => waitIn(headers) ?? durationMs(headerIn(headers, 'x-ratelimit-reset-requests'));

// No address of Runcrate's says how much of the week's free allowance is used.
const RUNCRATE_ACCOUNT = { path: '/auth/key', read: runcrateAccount, more: RUNCRATE_BILLING, readMore: runcrateBilling, reportsNothing: ['free'] };
// "A request sent with the header X-Runcrate-Log: off is not kept" (its docs): on every request.
const runcrateHeaders = () => ({ 'X-Runcrate-Log': 'off' });

const RUNCRATE = {
  id: 'runcrate',
  ...factsOf('runcrate'),
  ...PLAIN_WIRE,
  baseURL: RUNCRATE_BASE,
  envKey: 'RUNCRATE_API_KEY',
  headers: runcrateHeaders,
  // Every key seen live is rc_live_ and 64 letters and digits (checked 2026-11-23); a key
  // without that shape is still asked about rather than refused, until a second key agrees.
  strictKeyShape: false,
  // checked 2026-11-23: `GET /v1/models` is open (a wrong key gets 401), 119 rows, in fields of
  // its own: input_modalities, output_modalities, supported_features, max_output_length,
  // free_tier (models.js `rowFacts`). Its free models stream and call tools (checked 2026-11-24:
  // text/event-stream, `content`, `reasoning_content` and `tool_calls` deltas, `usage.cost` last).
  models: { path: '/models', needsKey: false, details: null, freePackage: null, shape: 'features', tools: true },
  // Free is its own word, `free_tier: true`, and not paused (checked 2026-11-23): its free models
  // are listed at their paid price, so the price says nothing about them. Past the week's
  // allowance a free model bills an account with credit or a card, at half price (its docs):
  // the deployment's account keeps neither, and Settings tells a person so (keys.runcrateBills).
  isFree: (model) => model?.freeTier === true,
  billsPastFree: true,
  // Free capacity sizes a request by its prompt plus its max_tokens (measured 2026-12-03), and the
  // list gives max_output_length equal to the whole window (1,048,576). So a normal reply asks 32,768,
  // and only a turn that needs a long output asks for more (providers/index.js `outputBudget`).
  usualMaxTokens: 32_768,
  // Its docs: "resets every Monday", no zone named; a refusal says when (`free_tier.resets_at`).
  limits: { kind: 'weekly', resetsAt: 'monday' },
  // Every refusal is read by `error.code` (its docs and its OpenAPI, read 2026-11-23; nesting
  // under `error` and the 529 checked live that day), never by its words.
  readsError(status, body, headers) {
    const error = errorOf(body);
    const code = String(error?.code ?? '');
    const wait = waitOf(headers);
    const waited = wait != null ? { retryAfterMs: wait } : {};
    switch (code) {
      case 'free_allowance_used': {
        // When it comes back, where the refusal says; else the next Monday, 00:00 UTC.
        const at = Date.parse(String(error?.free_tier?.resets_at ?? body?.free_tier?.resets_at ?? ''));
        // Never more than 8 days ahead: it becomes the key's freeUntil, and a week is the most it can mean (review m4).
        const until = Number.isFinite(at) && at > Date.now() ? Math.min(at, Date.now() + 8 * 86_400_000) : null;
        return { kind: 'spent', resetsAt: 'monday', ...(until != null ? { until, stated: until === at } : {}), code, unique: true };
      }
      case 'free_tier_paused':
        return { kind: 'unavailable', why: 'paused', code, unique: true };
      case 'free_prompt_too_large':
        return { kind: 'refused', why: 'too_long', code, unique: true };
      case 'free_tier_card_required':
        return { kind: 'refused', why: 'card', code, unique: true };
      case 'github_link_required':
        return { kind: 'refused', why: 'github', code, unique: true };
      case 'insufficient_credits':
      case 'insufficient_balance':
      case 'budget_exceeded':
      case 'key_limit_reached':
      case 'model_not_allowed':
        return { kind: 'refused', why: 'model', code };
      case 'invalid_api_key':
      case 'missing_api_key':
        return { kind: 'key', code };
      case 'rate_limit_exceeded':
      case 'key_rate_limited':
      case 'in_flight_budget_exhausted':
      case 'too_many_failed_auth':
        return { kind: 'busy', ...waited, code };
      case 'overloaded':
      case 'model_unavailable':
      case 'spend_check_unavailable':
        return { kind: 'busy', saturated: true, overloaded: true, ...waited, code };
      default:
        // A 402 it gives no name: a refusal of this model, never of the key.
        return status === 402 ? { kind: 'refused', why: 'model' } : byStatus(status);
    }
  },
  // Its privacy policy (read 2026-11-23): saved prompts are never used to train; upstream
  // providers handle them under their own terms. With X-Runcrate-Log: off nothing is kept.
  policy: { tier: 'by_endpoint', source: 'https://www.runcrate.ai/privacy', quote: 'We never use saved prompts or answers to train models.', checked: '2026-11-23' },
  account: RUNCRATE_ACCOUNT,
  checkKey: accountCheck('runcrate', RUNCRATE_BASE, RUNCRATE_ACCOUNT, runcrateHeaders),
};

// CoArena's free models, as its list spells them (checked 2026-11-23: all three listed, and all
// three answered). Its list marks none as free and prices all three, so they are named. Safe by
// name: an account with no credit is refused a paid model with a 402, never billed for it — and
// the deployment's account holds none.
const COARENA_FREE = new Set(['gpt-6-luna', 'gemini-3-8-flash', 'deepseek-v4-1-flash-1017']);

const COARENA_ACCOUNT = { path: '/key', read: coarenaAccount, live: true };

const COARENA = {
  id: 'coarena',
  ...factsOf('coarena'),
  ...PLAIN_WIRE,
  baseURL: COARENA_BASE,
  envKey: 'COARENA_API_KEY',
  // Every key seen live is coa_ and 32 letters and digits (checked 2026-11-23); asked about, not
  // refused, without it, until a second key agrees.
  strictKeyShape: false,
  // checked 2026-11-23: `GET /models` is open, and answers a wrong key too. Its rows say what a
  // model does in `capabilities` (tools, vision, efforts) and price it as strings: per million on
  // 2026-11-23 (0.18 and 0.72 for DeepSeek V4.1 Flash 1017), per token on 2026-12-03 (0.00000018 and
  // 0.00000072), so models.js reads either (`unitOf`). A streamed tool call on gpt-6-luna came back whole.
  models: { path: '/models', needsKey: false, details: null, freePackage: null, shape: 'capabilities', tools: true },
  isFree: (model) => COARENA_FREE.has(String(model?.id || '')),
  // checked 2026-11-23: 10 requests a minute per key, per account and per model on this account
  // (its docs say 30), 2 at once, and $1 of use a day at list prices — held and billed by each
  // call's max_tokens — reset at 00:00 UTC. No count of requests a day.
  limits: { kind: 'daily', resetsAt: '00:00Z', perMinute: 10, concurrent: 2, usdPerDay: 1 },
  // Its terms keep every prompt and reply and may license them on, and nothing sent can be withdrawn.
  // A person's own pick sends it the work that follows their default model too: schedules, automations,
  // bots, summaries, research, sub-agents (the owner, 2026-11-25: "Everything, with a notice"), and the
  // picker says so before the press (provider-facts.js `pickNote`).
  keepsWhatItIsSent: true,
  // The owner, 2026-11-23, "Only if they pick it", kept for what 2026-12-03 did not open: the eyes lent
  // to a model that cannot see, and the new-models news. Suggestions, fallbacks, a default and a guest's
  // free model it may be (2026-12-03, "Cho CoArena vào gợi ý"), so it is no longer `onlyWhenPicked`.
  neverLent: true,
  // Its docs: a call "that ends early: Billed for the input sent and for the whole output limit the
  // call was given", and each call in flight holds dollars of the day's $1 by its max_tokens. With
  // none, its default is 8,192. So that is what a turn asks for, not the 32,000 its rows come to;
  // more only when the turn needs a long output (providers/index.js `outputBudget`, Task 2b).
  usualMaxTokens: 8_192,
  // Every refusal is read by `error.code` (its docs and OpenAPI, read 2026-11-23), never by its
  // words: a minute's 429 and a spent day are both 429s, told apart by their codes alone.
  readsError(status, body, headers) {
    const error = errorOf(body);
    const code = String(error?.code ?? '');
    const wait = waitOf(headers);
    const waited = wait != null ? { retryAfterMs: wait } : {};
    switch (code) {
      case 'insufficient_quota':
        // "Today's free usage is used up. It resets at 00:00 UTC" — its limit_increase.ask is never followed.
        return { kind: 'spent', resetsAt: '00:00Z', code };
      case 'rate_limit_exceeded':
        return { kind: 'busy', ...waited, code };
      case 'concurrency_limit_exceeded':
        // Another request still running: a moment, not a minute.
        return { kind: 'busy', retryAfterMs: wait ?? 3_000, code, unique: true };
      case 'payment_required':
      case 'insufficient_balance':
        return { kind: 'refused', why: 'model', code };
      case 'model_api_terms_required':
        return { kind: 'refused', why: 'terms', code, unique: true };
      case 'invalid_api_key':
      case 'api_key_revoked':
        return { kind: 'key', code };
      // The key is done for a turn, and why is said where a key is asked about (`keyAnswer`).
      case 'insufficient_scope':
        return { kind: 'key', why: 'scope', code };
      case 'account_blocked':
        return { kind: 'key', why: 'blocked', code };
      case 'billing_suspended':
        return { kind: 'key', why: 'suspended', code };
      case 'api_key_expired':
        return { kind: 'key', expired: true, code, unique: true };
      case 'model_off':
        return { kind: 'unavailable', why: 'off', code, unique: true };
      case 'unsupported_parameter':
      case 'unsupported_value':
        return { kind: 'fatal', code };
      case 'model_unavailable':
      case 'upstream_capacity':
      case 'server_busy':
      case 'server_draining':
      case 'quota_unavailable':
      case 'upstream_error':
      case 'upstream_timeout':
        return { kind: 'busy', saturated: true, overloaded: true, ...waited, code };
      default:
        return status === 402 ? { kind: 'refused', why: 'model' } : byStatus(status);
    }
  },
  // Its answering model is in a header (seen live, 2026-11-24), and so is one it put in another's place (its docs).
  answered: ({ model }, header) => ({ model: header('x-coarena-substituted-to') || header('x-coarena-model') || model }),
  // Its terms (read 2026-11-23): "Coarena stores every prompt you send and every reply you
  // receive through the Model API … may use them, including in datasets it licenses to others."
  policy: { tier: 'may_train', source: 'https://coarena.ai/terms', quote: 'stores every prompt you send and every reply you receive through the Model API', checked: '2026-11-23' },
  account: COARENA_ACCOUNT,
  checkKey: accountCheck('coarena', COARENA_BASE, COARENA_ACCOUNT, () => ({})),
};

// Frozen through, so nothing a request does can change what the next one reads.
const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !(value instanceof RegExp) && !Object.isFrozen(value)) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
};

/** @type {Readonly<Record<string, ProviderEntry>>} */
export const OPENAI_COMPATIBLE = deepFreeze({ openrouter: OPENROUTER, orcarouter: ORCAROUTER, runcrate: RUNCRATE, coarena: COARENA });

// The entry for a provider id, or null for one that is not in the table (Anthropic, OpenAI,
// Google, a typo).
export const providerEntry = (id) => (Object.hasOwn(OPENAI_COMPATIBLE, String(id)) ? OPENAI_COMPATIBLE[String(id)] : null);

// Every id in the table, in its order: the order the library is refreshed in and the
// Settings rows are drawn in.
export const openAiCompatibleIds = () => Object.keys(OPENAI_COMPATIBLE);

// The providers Settings offers a key for: Google, then the table's own.
export const offeredKeyProviders = () => ['google', ...openAiCompatibleIds().filter((id) => OPENAI_COMPATIBLE[id].offeredInSettings)];

// Whether a model may be chosen for somebody who did not pick it themselves: a suggestion, a fallback, an
// account's default, a guest's model. Every chooser asks this: recommend.js, settings.js (the default),
// guests.js — and Auto is OpenRouter's router. Which reader opens and which stays shut is pinned in
// test/provider-surfaces ("who reads which rule").
export const mayBeChosenFor = (id) => providerEntry(String(id || '').split('/')[0])?.onlyWhenPicked !== true;

// Whether a model may be lent where nobody chose it and nobody was suggested it: the eyes lent to a model that cannot
// see (vision.js), and the new-models news (modelNews.js). Narrower than `mayBeChosenFor`: the owner opened suggestions
// and fallbacks to CoArena (2026-12-03, "Cho CoArena vào gợi ý"), not these.
export const mayBeLent = (id) => mayBeChosenFor(id) && providerEntry(String(id || '').split('/')[0])?.neverLent !== true;

// Whether a provider, or the provider of a model, keeps what it is sent and may license it on: the picker's note and
// the privacy page say so (provider-facts.js `pickNote`), and a pick of it kept for later runs only while it is the default.
export const keepsWhatItIsSent = (id) => providerEntry(String(id || '').split('/')[0])?.keepsWhatItIsSent === true;

// What an address asked about a key said when it did not answer (Task 2b, review I-7). A 401 is the
// key refused, and nothing else is: a 403 is read through its provider's own words — an account that
// must accept its terms, a key without the scope — and one that names no cause says only that nothing
// could be read, with its status. OpenRouter and OrcaRouter answer 403 to a key that is merely out of
// its limit, and a key called refused for that is thrown away.
const CAUSES = new Set(['card', 'github', 'terms', 'scope', 'blocked', 'suspended']);
export function keyAnswer(provider, status, body, headers) {
  if (status === 401) return { reason: 'rejected' };
  const why = status === 403 ? readRefusal(provider, status, body, headers)?.why : null;
  return CAUSES.has(why) ? { reason: 'refused', why, status } : { reason: 'unavailable', status };
}

// The same, as a key check says it (`checkKey`): only a refused key is one.
async function checkedAs(provider, res) {
  const said = keyAnswer(provider, res.status, await res.json().catch(() => null), res.headers);
  return said.reason === 'rejected' ? { ok: /** @type {false} */ (false) } : { ok: null, ...(said.why ? { why: said.why } : {}) };
}

// A model kept from an earlier pick, for work that runs with nobody watching: a group's scheduled round, a cheap
// model once set. One of a provider that keeps what it is sent is used while it is still their default, and not
// after — which is what the picker said before the press (the owner, 2026-11-25). Null follows the default.
export const keptPick = (kept, current) => (kept && ((mayBeChosenFor(kept) && !keepsWhatItIsSent(kept)) || kept === current) ? kept : null);

// What a provider's refusal says, as its entry reads it: the one reader of these words. A
// provider with an adapter of its own (Anthropic, OpenAI, Google) is read by none of them:
// `rate_limit_exceeded` and `insufficient_quota` are OpenAI's words too, and mean other things
// there. With no provider named, each entry is asked in turn and only a reading in words no one
// else uses (`unique`) counts — a status, or a sentence, names nobody.
export function readRefusal(provider, status, body, headers) {
  const own = providerEntry(provider);
  if (own) return own.readsError(status, body, headers) ?? null;
  if (provider) return null;
  for (const entry of Object.values(OPENAI_COMPATIBLE)) {
    const reading = entry.readsError(status, body, headers);
    if (reading?.unique) return reading;
  }
  return null;
}

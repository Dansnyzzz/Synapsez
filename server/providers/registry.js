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
// Runcrate, CoArena and Kilo (Task 2) are built from their public docs, read 2026-11-23.
// Every fact about them marked "from docs, unconfirmed" waits for scripts/providers-check.mjs
// to be run against the real services with a real key from each; its output says, fact by
// fact, what to change here.

/**
 * @typedef {{ ok: boolean | null, account?: string | null, paid?: boolean | null, freeTier?: 'high' | null, reason?: string }} KeyCheck
 * @typedef {(url: string, headers: Record<string, string>) => Promise<Response>} KeyGet
 * @typedef {{ kind: 'spent' | 'busy' | 'key' | 'refused', retryAfterMs?: number, resetsAt?: 'monday' | '00:00Z', saturated?: boolean, overloaded?: boolean, length?: boolean, code?: string }} ErrorReading
 *   `resetsAt`: a spent free allowance, and when it comes back. `saturated`: the provider's
 *   capacity, not this key's window. `overloaded`: the provider says it is overloaded.
 *   `length`: refused for the request's length. `code`: the provider's own name for the
 *   refusal, when its body gave one — only a reading with one is taken from an error whose
 *   provider is not known (providers/index.js `classify`).
 * @typedef {object} ProviderEntry
 * @property {string} id                 as stored: the part before the first slash of a model id
 * @property {string} label
 * @property {string} baseURL            Chat Completions lives at `${baseURL}/chat/completions`
 * @property {string} envKey             the deployment's own key (settings.js)
 * @property {string} keyHint
 * @property {RegExp | null} keyShape    from public/js/provider-facts.js, which the browser reads too; null when not stated
 * @property {boolean} strictKeyShape    a secret without the shape, pasted here, is refused
 * @property {string} console            where a person makes a key
 * @property {{ path: string, needsKey: boolean, details: string | null, freePackage: string | null, shape: 'openrouter' | 'openai', tools: boolean }} models
 *   `shape`: how its list reads — OpenRouter's fields (pricing, architecture, supported_parameters),
 *   or OpenAI's sparse `{ id, object, owned_by }`, whose rows say nothing of what a model does.
 *   `tools`: whether its Chat Completions take tools; without them it has nothing to offer here.
 * @property {(model: { id: string, priceIn: number | null, priceOut: number | null }) => boolean} isFree
 * @property {{ kind: 'weekly' | 'daily' | 'perMinute' | null, resetsAt?: 'monday' | '00:00Z', perMinute?: number, perHour?: number, concurrent?: number }} limits
 * @property {(status: number, body: any, headers?: Headers | Record<string, string> | null) => ErrorReading | null} readsError
 * @property {boolean} mayReceiveGoogleData
 * @property {boolean} offeredInSettings
 * @property {{ clip: string | null, page: string, steps: string[] }} guide
 * @property {{ tier: string, source: string, quote: string | null, checked: string }} policy
 * @property {() => Record<string, string>} headers
 * @property {boolean} markCache         asked to cache the prompt prefix (markPromptCache)
 * @property {boolean} dataPolicy        takes a per-request data policy: Strict privacy reaches the wire
 * @property {boolean} replaysReasoning  structured reasoning is kept and sent back next step
 * @property {'reasoning' | 'reasoning_effort'} effortParam
 * @property {RegExp | null} thinkingSwitch  families whose thinking is on or off rather than a dial
 * @property {{ free: string, makers: Record<string, string> } | null} spelling  same models as the other routers, spelled its way
 * @property {boolean} freeTierGated     its free models refuse a workspace that has not paid enough
 * @property {boolean} oneAccountOneKey  two keys of one account share its limits, so the second is refused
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
// A price the list states, above nothing: whatever a provider's docs call free, that bills.
const pricedAboveNothing = (model) => Number(model?.priceIn) > 0 || Number(model?.priceOut) > 0;

// What a status says on its own, in the words plainFailure uses: a spent allowance, a
// limit to wait out, a key refused. Anything else is not this table's to read.
function byStatus(status) {
  if (status === 402) return { kind: 'spent' };
  if (status === 429) return { kind: 'busy' };
  if (status === 401 || status === 403) return { kind: 'key' };
  return null;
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

// A key asked about by listing the models with it. A list anyone may read proves nothing
// by answering, so only a refusal counts there; a list that needs a key proves it works.
const listCheck = (base, { proves }) =>
  async function checkKey(key, get) {
    const res = await get(`${base}/models`, { Authorization: `Bearer ${key}` });
    if (res.status === 401 || res.status === 403) return { ok: false };
    if (!res.ok) return { ok: null };
    return proves ? { ok: true, paid: null } : { ok: null };
  };

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
const ORCAROUTER_BASE = 'https://api.orcarouter.ai/v1';
// from docs, unconfirmed: each base URL, read 2026-11-23.
const RUNCRATE_BASE = 'https://api.runcrate.ai/v1';
const COARENA_BASE = 'https://coarena.ai/api/v1';
const KILO_BASE = 'https://ai-gateway.kilo.ai/api/v1';

// The values below are what the code said before the table existed; test/provider-registry
// pins each one. A limit is the provider's published figure as the app already states it
// (usage-math.js, the guide's `onb.3.limits`), not a measurement.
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
  readsError: (status) => byStatus(status),
  // Only as Strict: asked per request for zero-retention endpoints (googleData.js).
  mayReceiveGoogleData: true,
  offeredInSettings: true,
  policy: {
    tier: 'by_endpoint',
    source: 'https://openrouter.ai/docs/guides/features/zdr',
    quote: 'we take a conservative stance and assume that the endpoint both retains and trains on data',
    checked: '2026-11-06',
  },
  headers: attribution,
  markCache: true,
  dataPolicy: true,
  replaysReasoning: true,
  effortParam: 'reasoning',
  thinkingSwitch: null,
  // Its maker names, where they differ from the canonical (OrcaRouter's): see modelRoutes.js.
  spelling: { free: ':free', makers: { grok: 'x-ai', kimi: 'moonshotai' } },
  freeTierGated: false,
  oneAccountOneKey: true,
  // `/key` names the account a key belongs to, and whether it ever bought credit.
  async checkKey(key, get) {
    const res = await get(`${OPENROUTER_BASE}/key`, { Authorization: `Bearer ${key}` });
    if (res.status === 401 || res.status === 403) return { ok: false };
    if (!res.ok) return { ok: null };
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
    if (reason === 'err_free_prompt_cap') return { kind: 'refused', length: true, code: reason };
    if (reason === 'err_free_access_denied') return { kind: 'refused', code: reason };
    if (reason === 'err_free_rate') {
      // The header's wait first, then the body's own figure. Neither: the free channel is
      // saturated, not this window — a pause, then another way.
      const stated = Number(error.metadata.retry_after_seconds);
      const wait = waitIn(headers) ?? (stated > 0 ? stated * 1000 : null);
      return wait == null ? { kind: 'busy', saturated: true, code: reason } : { kind: 'busy', retryAfterMs: wait, code: reason };
    }
    // `orcarouter/free` found no free model able to serve this: the key is fine.
    if (error?.code === 'free_quota_exhausted') {
      const wait = waitIn(headers);
      return { kind: 'busy', saturated: true, code: 'free_quota_exhausted', ...(wait != null ? { retryAfterMs: wait } : {}) };
    }
    return byStatus(status);
  },
  // No per-request switch keeps what it is sent out of training.
  mayReceiveGoogleData: false,
  offeredInSettings: true,
  policy: { tier: 'unknown', source: 'https://www.orcarouter.ai/privacy', quote: null, checked: '2026-11-06' },
  // Without the cost header `usage.cost_usd` is stripped, and every turn was priced from
  // our own table (docs: operations/per-request-cost). Its peak-hour rates are not in it.
  headers: () => ({ ...attribution(), 'X-OrcaRouter-Include-Cost': 'true' }),
  markCache: false,
  dataPolicy: false,
  replaysReasoning: false,
  effortParam: 'reasoning_effort',
  // DeepSeek and GLM, measured 2026-11-12: see `reasoningParams` in openaiCompatible.js.
  thinkingSwitch: /deepseek|glm|z-ai/i,
  spelling: { free: '-free', makers: {} },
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
    if (res.status === 401 || res.status === 403) return { ok: false };
    if (!res.ok) return { ok: null };
    return { ok: true, ...orcaStanding(orcaBalance(await res.json())) };
  },
};

// The habits the three below share, being plain OpenAI-compatible hosts: nothing asked of the
// wire beyond Chat Completions itself, no data policy to send, nothing replayed, the standard
// effort dial (sent only to a model the library knows reasons), and none of the routers'
// cross-spelling. from docs, unconfirmed: that each takes the standard request as OpenAI's does.
const PLAIN_WIRE = {
  headers: () => ({}),
  markCache: false,
  dataPolicy: false,
  replaysReasoning: false,
  effortParam: /** @type {'reasoning_effort'} */ ('reasoning_effort'),
  thinkingSwitch: null,
  spelling: null,
  freeTierGated: false,
  oneAccountOneKey: false,
  offeredInSettings: true,
  // None of them says it keeps a free prompt out of training: googleData.js keeps Google data away.
  mayReceiveGoogleData: false,
};

// from docs, unconfirmed: the five its free page names (runcrate.ai/inference/free), as written there.
const RUNCRATE_FREE = new Set(['deepseek-ai/DeepSeek-V4.1-Flash', 'zai-org/GLM-5.3-Flash', 'zai-org/GLM-5.3', 'openai/gpt-oss-120b', 'Qwen/Qwen3.8-Flash'].map((id) => id.toLowerCase()));

const RUNCRATE = {
  id: 'runcrate',
  ...factsOf('runcrate'),
  ...PLAIN_WIRE,
  baseURL: RUNCRATE_BASE,
  envKey: 'RUNCRATE_API_KEY',
  // from docs, unconfirmed: whether every key has the rc_live_ prefix. Until a live key shows
  // it, a key without it is asked about rather than refused.
  strictKeyShape: false,
  // from docs, unconfirmed: its docs state no list endpoint. Taken as OpenAI's `/models`, which
  // a key may be needed for — the refresh then reads it on the deployment's key, or not at all.
  models: { path: '/models', needsKey: true, details: null, freePackage: null, shape: 'openai', tools: true },
  // The five named, and never one whose list states a price above nothing.
  isFree: (model) => RUNCRATE_FREE.has(String(model?.id || '').toLowerCase()) && !pricedAboveNothing(model),
  // from docs, unconfirmed: a weekly allowance per account, reset Mondays (taken as 00:00 UTC).
  limits: { kind: 'weekly', resetsAt: 'monday' },
  // from docs, unconfirmed: `free_allowance_used` when the week's allowance is spent, and
  // `overloaded` with a Retry-After when it is busy — read in the error's code or type.
  readsError(status, body, headers) {
    const error = errorOf(body);
    const named = `${error?.code ?? ''} ${error?.type ?? ''}`;
    const said = `${named} ${error?.message ?? ''}`;
    if (/\bfree_allowance_used\b/.test(said)) return { kind: 'spent', resetsAt: 'monday', ...(/\bfree_allowance_used\b/.test(named) ? { code: 'free_allowance_used' } : {}) };
    if (/\boverloaded\b/i.test(said)) {
      const wait = waitIn(headers);
      return { kind: 'busy', saturated: true, overloaded: true, ...(wait != null ? { retryAfterMs: wait } : {}), ...(/\boverloaded\b/.test(named) ? { code: 'overloaded' } : {}) };
    }
    return byStatus(status);
  },
  // from docs, unconfirmed: free requests go to third-party providers under their terms; it keeps no prompts.
  policy: { tier: 'by_endpoint', source: 'https://runcrate.ai/privacy', quote: null, checked: '2026-11-23' },
  checkKey: listCheck(RUNCRATE_BASE, { proves: true }),
};

const COARENA = {
  id: 'coarena',
  ...factsOf('coarena'),
  ...PLAIN_WIRE,
  baseURL: COARENA_BASE,
  envKey: 'COARENA_API_KEY',
  // Its keys' shape is not stated, so there is none to hold one to.
  strictKeyShape: false,
  // from docs, unconfirmed: `GET /models` with no key; its fields are not stated, so it is read
  // as OpenAI's sparse list until the live check shows more.
  models: { path: '/models', needsKey: false, details: null, freePackage: null, shape: 'openai', tools: true },
  // from docs, unconfirmed: "free models … every day", with no list of which. Assumed: those
  // its list prices at nothing — the live check prints every row's price fields to confirm.
  isFree: pricedAtNothing,
  // from docs, unconfirmed: 30 requests a minute, 2 at once, and a daily limit reset at 00:00 UTC.
  limits: { kind: 'daily', resetsAt: '00:00Z', perMinute: 30, concurrent: 2 },
  // from docs, unconfirmed: every limit is a 429. The day's is told from the minute's by its
  // words, or by a wait longer than an hour; two at once, by its words.
  readsError(status, body, headers) {
    if (status !== 429) return byStatus(status);
    const error = errorOf(body);
    const said = `${error?.code ?? ''} ${error?.type ?? ''} ${error?.message ?? ''}`;
    const wait = waitIn(headers);
    if (/\bdaily\b|per[ _-]?day|\btoday\b/i.test(said) || (wait != null && wait > 3600_000)) return { kind: 'spent', resetsAt: '00:00Z' };
    // Another request still running: a moment, not a minute.
    if (/concurren|at once|in parallel|simultaneous/i.test(said)) return { kind: 'busy', retryAfterMs: wait ?? 3_000 };
    return wait != null ? { kind: 'busy', retryAfterMs: wait } : { kind: 'busy' };
  },
  // Nothing stated, so treated as kept and used until it says otherwise (spec, Google data).
  policy: { tier: 'unknown', source: 'https://coarena.ai/docs', quote: null, checked: '2026-11-23' },
  checkKey: listCheck(COARENA_BASE, { proves: false }),
};

const KILO = {
  id: 'kilo',
  ...factsOf('kilo'),
  ...PLAIN_WIRE,
  baseURL: KILO_BASE,
  envKey: 'KILO_API_KEY',
  // from docs, unconfirmed: that every key is a JWT.
  strictKeyShape: false,
  // from docs, unconfirmed: `GET /models` with no key; read with OpenRouter's fields, which a
  // sparse row passes as well (models.js `keeps`). Tool calls are stated ("with automatic repair").
  models: { path: '/models', needsKey: false, details: null, freePackage: null, shape: 'openrouter', tools: true },
  // By the price where its list states one; where it states none, by the mark its docs say a
  // free model carries — an id ending `:free`, and `kilo-auto/free`. from docs, unconfirmed.
  isFree: (model) => (model?.priceIn == null && model?.priceOut == null ? /:free$/.test(String(model?.id || '')) || model?.id === 'kilo-auto/free' : pricedAtNothing(model)),
  // from docs, unconfirmed: 200 requests an hour per address without a key; with one, not stated.
  limits: { kind: null, perHour: 200 },
  // from docs, unconfirmed: a limit is a 429, with nothing more said of its body.
  readsError: (status) => byStatus(status),
  // from docs, unconfirmed: its NVIDIA free endpoints and Auto Free may log prompts and use them.
  policy: { tier: 'may_train', source: 'https://kilo.ai/docs/gateway/models-and-providers', quote: null, checked: '2026-11-23' },
  checkKey: listCheck(KILO_BASE, { proves: false }),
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
export const OPENAI_COMPATIBLE = deepFreeze({ openrouter: OPENROUTER, orcarouter: ORCAROUTER, runcrate: RUNCRATE, coarena: COARENA, kilo: KILO });

// The entry for a provider id, or null for one that is not in the table (Anthropic, OpenAI,
// Google, a typo).
export const providerEntry = (id) => (Object.hasOwn(OPENAI_COMPATIBLE, String(id)) ? OPENAI_COMPATIBLE[String(id)] : null);

// Every id in the table, in its order: the order the library is refreshed in and the
// Settings rows are drawn in.
export const openAiCompatibleIds = () => Object.keys(OPENAI_COMPATIBLE);

// The providers Settings offers a key for: Google, then the table's own.
export const offeredKeyProviders = () => ['google', ...openAiCompatibleIds().filter((id) => OPENAI_COMPATIBLE[id].offeredInSettings)];

// What a provider's refusal says, as its entry reads it: the one reader of these words.
// With no provider (or one outside the table), each entry is asked in turn and only a
// reading carrying the provider's own code counts — a status or a sentence names nobody.
export function readRefusal(provider, status, body, headers) {
  const own = providerEntry(provider);
  if (own) return own.readsError(status, body, headers) ?? null;
  for (const entry of Object.values(OPENAI_COMPATIBLE)) {
    const reading = entry.readsError(status, body, headers);
    if (reading?.code) return reading;
  }
  return null;
}

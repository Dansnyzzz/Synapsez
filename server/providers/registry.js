import crypto from 'node:crypto';
import { PROVIDER_SHAPES } from '../../public/js/key-shapes.js';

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
// This module imports nothing of the app's but the key shapes, so every other module can
// read it without a cycle. Nothing in it changes after load: the same instance serves
// every account.

/**
 * @typedef {{ ok: boolean | null, account?: string | null, paid?: boolean | null, freeTier?: 'high' | null, reason?: string }} KeyCheck
 * @typedef {(url: string, headers: Record<string, string>) => Promise<Response>} KeyGet
 * @typedef {{ kind: 'spent' | 'busy' | 'key' | 'refused', retryAfterMs?: number }} ErrorReading
 * @typedef {object} ProviderEntry
 * @property {string} id                 as stored: the part before the first slash of a model id
 * @property {string} label
 * @property {string} baseURL            Chat Completions lives at `${baseURL}/chat/completions`
 * @property {string} envKey             the deployment's own key (settings.js)
 * @property {string} keyHint
 * @property {RegExp} keyShape           from public/js/key-shapes.js, which the browser reads too
 * @property {boolean} strictKeyShape    a secret without the shape, pasted here, is refused
 * @property {string} console            where a person makes a key
 * @property {{ path: string, needsKey: boolean, details: string | null, freePackage: string | null }} models
 * @property {(model: { id: string, priceIn: number | null, priceOut: number | null }) => boolean} isFree
 * @property {{ kind: 'weekly' | 'daily' | 'perMinute' | null, resetsAt?: 'monday' | '00:00Z', perMinute?: number, concurrent?: number }} limits
 * @property {(status: number, body: any) => ErrorReading | null} readsError
 * @property {boolean} mayReceiveGoogleData
 * @property {boolean} offeredInSettings
 * @property {{ clip: string, page: string, steps: string[] }} guide
 * @property {{ tier: string, source: string, quote: string | null }} policy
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

const shapeOf = (id) => PROVIDER_SHAPES.find(([name]) => name === id)?.[1] ?? null;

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

// The values below are what the code said before the table existed; test/provider-registry
// pins each one. A limit is the provider's published figure as the app already states it
// (usage-math.js, the guide's `onb.3.limits`), not a measurement.
const OPENROUTER = {
  id: 'openrouter',
  label: 'OpenRouter',
  baseURL: OPENROUTER_BASE,
  envKey: 'OPENROUTER_API_KEY',
  keyHint: 'sk-or-v1-…',
  keyShape: shapeOf('openrouter'),
  strictKeyShape: true,
  console: 'https://openrouter.ai/keys',
  // Public: the whole catalogue is published without a key.
  models: { path: '/models', needsKey: false, details: null, freePackage: null },
  isFree: pricedAtNothing,
  // Free models: 20 requests a minute, and a day's allowance counted from midnight UTC.
  limits: { kind: 'daily', resetsAt: '00:00Z', perMinute: 20 },
  readsError: (status) => byStatus(status),
  // Only as Strict: asked per request for zero-retention endpoints (googleData.js).
  mayReceiveGoogleData: true,
  offeredInSettings: true,
  guide: { clip: 'keys/openrouter', page: 'openrouter.ai/settings/keys', steps: ['open', 'signin', 'create', 'copy', 'paste'] },
  // Read on dataRoute.js's POLICIES_CHECKED.
  policy: {
    tier: 'by_endpoint',
    source: 'https://openrouter.ai/docs/guides/features/zdr',
    quote: 'we take a conservative stance and assume that the endpoint both retains and trains on data',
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
  label: 'OrcaRouter',
  baseURL: ORCAROUTER_BASE,
  envKey: 'ORCAROUTER_API_KEY',
  // Its docs: "Every key starts with `sk-orca-`".
  keyHint: 'sk-orca-…',
  keyShape: shapeOf('orcarouter'),
  strictKeyShape: true,
  // Keys and spend both live in the dashboard (docs: getting-started/get-api-key).
  console: 'https://www.orcarouter.ai/console',
  // `/v1/models` is the sparse list; the other two fill it in (models.js `enrichOrcaCatalogue`).
  models: {
    path: '/models',
    needsKey: false,
    details: 'https://api.orcarouter.ai/api/pricing',
    freePackage: 'https://api.orcarouter.ai/api/free-package/public',
  },
  isFree: pricedAtNothing,
  // Per workspace, from 00:00 UTC; how many depends on what it has paid (the free package).
  limits: { kind: 'daily', resetsAt: '00:00Z' },
  // Its free tier says which refusal it is in `error.metadata.reason`, and its docs say to
  // read that rather than the message or the status (providers/index.js `classify`).
  readsError(status, body) {
    const error = body?.error && typeof body.error === 'object' ? body.error : body || {};
    const reason = error?.metadata?.reason;
    if (reason === 'err_free_rate') {
      const wait = Number(error.metadata.retry_after_seconds);
      return wait > 0 ? { kind: 'busy', retryAfterMs: wait * 1000 } : { kind: 'busy' };
    }
    if (reason === 'err_free_prompt_cap' || reason === 'err_free_access_denied') return { kind: 'refused' };
    // `orcarouter/free` found no free model able to serve this: the key is fine.
    if (error?.code === 'free_quota_exhausted') return { kind: 'busy' };
    return byStatus(status);
  },
  // No per-request switch keeps what it is sent out of training.
  mayReceiveGoogleData: false,
  offeredInSettings: true,
  guide: { clip: 'keys/orcarouter', page: 'www.orcarouter.ai/console', steps: ['open', 'signin', 'create', 'copy', 'paste'] },
  policy: { tier: 'unknown', source: 'https://www.orcarouter.ai/privacy', quote: null },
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

// Frozen through, so nothing a request does can change what the next one reads.
const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !(value instanceof RegExp) && !Object.isFrozen(value)) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
};

/** @type {Readonly<Record<string, ProviderEntry>>} */
export const OPENAI_COMPATIBLE = deepFreeze({ openrouter: OPENROUTER, orcarouter: ORCAROUTER });

// The entry for a provider id, or null for one that is not in the table (Anthropic, OpenAI,
// Google, a typo).
export const providerEntry = (id) => (Object.hasOwn(OPENAI_COMPATIBLE, String(id)) ? OPENAI_COMPATIBLE[String(id)] : null);

// Every id in the table, in its order: the order the library is refreshed in and the
// Settings rows are drawn in.
export const openAiCompatibleIds = () => Object.keys(OPENAI_COMPATIBLE);

// The providers Settings offers a key for: Google, then the table's own.
export const offeredKeyProviders = () => ['google', ...openAiCompatibleIds().filter((id) => OPENAI_COMPATIBLE[id].offeredInSettings)];

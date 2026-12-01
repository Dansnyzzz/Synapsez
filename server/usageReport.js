import crypto from 'node:crypto';
import { getStore } from './store/index.js';
import { getApiKeys, providerStatus, keyEntries, setKeyMeta, noteModelsOff, noteRoom } from './settings.js';
import { limitFor } from './usage.js';
import { withMarkup } from './pricing.js';
import { usageShare } from './billing/meter.js';
import { storageOf } from './storageQuota.js';
import { openAiCompatibleIds, orcaBalance, orcaStanding, orcaWallet, providerEntry, moment, keyAnswer } from './providers/registry.js';
import { PROVIDER_TIERS, providerCounts, deploymentRefusals, noteSharedOpenRouterPaid } from './freeTier.js';
import { periodOf } from './freeTierPeriod.js';
import { ORCA_FREE_SETTING } from './models.js';
import { pacificDay } from './providerOutcomes.js';

/**
 * Settings → Usage (owner, 2026-10-31): how much of each provider this account
 * has used, and what is left — per provider, and per key where a provider says.
 *
 * Two kinds of figure, never mixed up:
 *
 *   - **What the provider reports.** OpenRouter answers `GET /api/v1/key` for a
 *     key with its free-model requests today (used, limit, remaining — reset at
 *     midnight UTC), its spend today, this week (from Monday, UTC) and this
 *     month, its own spending limit and when that resets, and whether its
 *     account has ever bought credit. Read for each of the account's own keys,
 *     never for the deployment's shared one: that key's figures are the whole
 *     deployment's, which is not this account's to read.
 *   - **What Ephapse counted.** Every model call is booked in `usage_events`
 *     (usage.js `record`), so requests, tokens and the cost estimate are known
 *     for every provider, per hour, for as far back as the page draws. Google's
 *     Gemini API has no endpoint that reports what is left of a key's allowance,
 *     so for it this is all there is, and the page says so.
 *   - **Both, for OrcaRouter.** It reports the workspace's wallet and what a key may
 *     spend of it (`/v1/tools/balance`), what has been spent
 *     (`/v1/dashboard/billing/usage`), the workspace's last thirty days
 *     (`/metrics/workspace`, for a key whose owner is an administrator of it), and
 *     nothing about its free requests: its docs say plainly that a window's
 *     remainder cannot be read. So its free bar is Ephapse's own count, against the
 *     ceiling OrcaRouter publishes, and the page says whose number each one is.
 *   - **A key-scoped address, for the rest of the table** (1.36.0, Task 2b): each entry's
 *     `account` (registry.js) is read the same way — own keys only, shared for a few seconds,
 *     never throwing. Runcrate's says what the key and the whole workspace have spent and hold,
 *     and nothing of its free allowance (`account.reportsNothing`), so the free requests of the
 *     week are counted here and the page says so; CoArena's says the day out of its dollar.
 *   - **The deployment's key**, for an account that rides it: what this app counted against its
 *     own ceilings (freeTier.js), everyone's calls together, labelled as counted here. What its
 *     provider reports about it is the administrators' (`deploymentFigures`), never an account's.
 *
 * The browser draws the week, the heatmap and the pace from the hourly rows in
 * its own time zone; the server does not guess one.
 */

/** How long a provider may take to say what is left before the page goes on without it. */
const LIVE_TIMEOUT_MS = 6_000;
/** Enough hours for this week and the same stretch of the week before. */
const HOURS_BACK = 15 * 24;

/** The provider a stored model id belongs to: the part before its first slash. */
export function providerOf(model) {
  const id = String(model || '');
  const slash = id.indexOf('/');
  return slash > 0 ? id.slice(0, slash) : 'other';
}

const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
/** A moment as it was stated, when it is one (registry.js `moment`): OpenRouter's is an ISO string, and stays one. */
const statedAt = (value) => (moment(value) === null ? null : typeof value === 'string' ? value : new Date(value).toISOString());
/** How often a limit resets, in a word the page has; any other is not said. */
const intervalOf = (value) => (['daily', 'weekly', 'monthly'].includes(value) ? value : null);

/**
 * OpenRouter's answer about one key, reduced to what the page shows. Anything
 * missing stays null — shown as "not reported", never as zero. What it says is none —
 * no limit, one that never resets — is said in a field of its own (`noLimit`, `never`),
 * so silence is never read as that either. Its label is not read: OpenRouter makes one of
 * the key's own ends, nothing here shows it, and what is not read is not sent.
 *
 * @param {any} data  the `data` object of `GET /api/v1/key`
 */
export function readOpenRouterKey(data) {
  const free = data?.free_model_daily_requests;
  const budget = data?.effective_budget;
  return {
    freeToday: free && num(free.limit) != null ? { used: num(free.used), limit: num(free.limit), remaining: num(free.remaining) } : null,
    spend: { today: num(data?.usage_daily), week: num(data?.usage_weekly), month: num(data?.usage_monthly), total: num(data?.usage) },
    limit: num(data?.limit) != null ? { amount: num(data.limit), remaining: num(data.limit_remaining), reset: intervalOf(data.limit_reset), never: data.limit_reset === null } : null,
    noLimit: data?.limit === null,
    noBudget: data?.effective_budget === null,
    budget:
      budget && num(budget.limit_usd) != null
        ? {
            limit: num(budget.limit_usd),
            spent: num(budget.spend_usd),
            remaining: num(budget.remaining_usd),
            interval: intervalOf(budget.reset_interval),
            never: budget.reset_interval === null && budget.resets_at == null,
            resetsAt: statedAt(budget.resets_at),
          }
        : null,
    // Whether its account has ever paid for credit — the line between 50 and
    // 1,000 free requests a day.
    neverPaid: typeof data?.is_free_tier === 'boolean' ? data.is_free_tier : null,
  };
}

/**
 * What OpenRouter said about each key in the last few seconds, by a hash of
 * the key. The warning above the composer asks after every turn and the Usage
 * page as it opens; one answer serves both, and two asking at once share one
 * request. Short, so a count is never more than a turn behind; per instance,
 * which on a serverless deployment only ever makes it fresher.
 */
const LIVE_FRESH_MS = 15_000;
const liveCache = new Map();

/** What an address that did not answer about a key said (registry.js `keyAnswer`), as a row of the report. */
const unanswered = async (provider, res) => ({ ok: false, ...keyAnswer(provider, res.status, await res.json().catch(() => null), res.headers) });

/** Ask OpenRouter about one key. Never throws: a key it cannot read says why. */
function askOpenRouter(key, fetchImpl) {
  const id = crypto.createHash('sha256').update(key).digest('base64url');
  const hit = liveCache.get(id);
  // Only an answer asked the same way: the suites ask through stubs of their own.
  if (hit && hit.until > Date.now() && hit.fetchImpl === fetchImpl) return hit.answer;
  const answer = askOpenRouterNow(key, fetchImpl);
  liveCache.set(id, { until: Date.now() + LIVE_FRESH_MS, answer, fetchImpl });
  // Never kept past its time, and never more than a handful of keys.
  for (const [k, v] of liveCache) if (v.until <= Date.now()) liveCache.delete(k);
  return answer;
}

async function askOpenRouterNow(key, fetchImpl) {
  try {
    const res = await fetchImpl(`${providerEntry('openrouter').baseURL}/key`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(LIVE_TIMEOUT_MS),
    });
    if (!res.ok) return await unanswered('openrouter', res);
    const body = await res.json();
    return { ok: true, ...readOpenRouterKey(body?.data) };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

// Below this many dollars of OpenRouter balance, the administrators are warned: a balance below nothing stops even its free models
// (its limits page, read 2026-11-24: "If your account has a negative credit balance, you may see errors, including for free models").
export const OPENROUTER_LOW_BALANCE_USD = 1;

// What OpenRouter's `GET /api/v1/credits` says of the account a key is on (Task 2c, Step 8): what was ever bought, what was used,
// what is left, and whether that is low or below nothing. LIVE (2026-11-23, the controller with the owner's key): `total_credits`
// and `total_usage`, seen as 0 and 0.18 — a balance below nothing. Null when it states neither.
export function readOpenRouterCredits(body) {
  const data = body?.data && typeof body.data === 'object' ? body.data : body;
  const bought = num(data?.total_credits);
  const used = num(data?.total_usage);
  if (bought == null || used == null) return null;
  const left = Math.round((bought - used) * 1e6) / 1e6;
  // An account that never bought credit and has spent none is where the free models live: nothing to warn of (review, item 1).
  const idle = bought === 0 && left === 0;
  return { bought, used, left, warn: left < 0 ? 'negative' : left < OPENROUTER_LOW_BALANCE_USD && !idle ? 'low' : null };
}

// Asked of the deployment's own key alone, for the administrators (`deploymentFigures`): a person's key is never asked, and the
// key never leaves here. Shared for a few seconds, as the other readers are; never throws.
function askOpenRouterCredits(key, fetchImpl) {
  const id = `credits:${crypto.createHash('sha256').update(key).digest('base64url')}`;
  const hit = liveCache.get(id);
  if (hit && hit.until > Date.now() && hit.fetchImpl === fetchImpl) return hit.answer;
  const answer = (async () => {
    try {
      const res = await fetchImpl(`${providerEntry('openrouter').baseURL}/credits`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(LIVE_TIMEOUT_MS) });
      // One it would not, or could not, say is said as that, with its status, as the other figures not read are (review, item 2).
      if (!res.ok) return { unread: true, status: res.status };
      return readOpenRouterCredits(await res.json().catch(() => null)) ?? { unread: true, status: null };
    } catch {
      return { unread: true, status: null };
    }
  })();
  liveCache.set(id, { until: Date.now() + LIVE_FRESH_MS, answer, fetchImpl });
  for (const [k, v] of liveCache) if (v.until <= Date.now()) liveCache.delete(k);
  return answer;
}

/**
 * OrcaRouter's workspace figures, from its OpenMetrics document. Its spend is in
 * quota units, 500,000 to the dollar (docs: operations/observability); every series
 * is a rolling thirty days. Anything not understood is left out rather than guessed.
 *
 * @param {string} text
 */
export function readOrcaMetrics(text) {
  const models = new Map();
  const whole = {};
  const NAMES = { tokens: 'tokens', spend_quota: 'spend', requests: 'requests', avg_cost_quota: 'avgCost', latency_p50_ms: 'p50', latency_p95_ms: 'p95', error_rate: 'errorRate' };
  for (const line of String(text || '').split('\n')) {
    const match = /^orca_workspace_([a-z0-9_]+)\{([^}]*)\}\s+(-?[0-9.eE+-]+)\s*$/.exec(line.trim());
    if (!match) continue;
    const value = Number(match[3]);
    if (!Number.isFinite(value)) continue;
    const model = /model="([^"]*)"/.exec(match[2])?.[1];
    if (match[1].startsWith('model_') && model) {
      const name = NAMES[match[1].slice('model_'.length)];
      if (!name) continue;
      const row = models.get(model) || { model };
      row[name] = name === 'spend' || name === 'avgCost' ? value / 500_000 : value;
      models.set(model, row);
    } else if (match[1] === 'requests_total_window') whole.requests = value;
    else if (match[1] === 'avg_latency_ms') whole.avgLatencyMs = value;
    else if (match[1] === 'latency_p99_ms') whole.p99Ms = value;
    else if (match[1] === 'error_rate') whole.errorRate = value;
  }
  if (!models.size && whole.requests === undefined) return null;
  const rows = [...models.values()].sort((a, b) => (b.requests || 0) - (a.requests || 0));
  // Null when no row states it: a series that is not there is not a zero.
  const sum = (name) => rows.reduce((n, row) => (row[name] === undefined ? n : (n ?? 0) + row[name]), /** @type {number | null} */ (null));
  return { ...whole, tokens: sum('tokens'), spend: sum('spend'), models: rows };
}

/** Ask OrcaRouter about one key. Never throws. Shared for a few seconds, as above. */
function askOrcaRouter(key, fetchImpl, { metrics = false } = {}) {
  const id = `orca:${metrics ? 'all:' : ''}${crypto.createHash('sha256').update(key).digest('base64url')}`;
  const hit = liveCache.get(id);
  if (hit && hit.until > Date.now() && hit.fetchImpl === fetchImpl) return hit.answer;
  // Its host, from its entry: some of these are outside `/v1`.
  const origin = new URL(providerEntry('orcarouter').baseURL).origin;
  const read = async (path) => {
    const res = await fetchImpl(`${origin}${path}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(LIVE_TIMEOUT_MS) });
    return res;
  };
  const json = async (res) => (res?.ok ? res.json().catch(() => null) : null);
  const answer = (async () => {
    try {
      const [summary, wallet, spent, workspace] = await Promise.all([
        read('/v1/dashboard/billing/subscription'),
        read('/v1/tools/balance').catch(() => null),
        read('/v1/dashboard/billing/usage').catch(() => null),
        metrics ? read('/metrics/workspace').catch(() => null) : null,
      ]);
      if (!summary.ok) return await unanswered('orcarouter', summary);
      const ceiling = orcaBalance(await summary.json().catch(() => null));
      const held = orcaWallet(await json(wallet));
      const used = await json(spent);
      return {
        ok: true,
        balance: held.wallet ?? ceiling,
        spendable: held.spendable,
        // In cents, as OpenAI's summary is: 16.9 beside a metric worth $0.169 (live, 2026-11-07).
        spent: typeof used?.total_usage === 'number' && Number.isFinite(used.total_usage) ? used.total_usage / 100 : null,
        metrics: workspace?.ok ? readOrcaMetrics(await workspace.text().catch(() => '')) : null,
        // A key whose owner is not an administrator of the workspace may not read them, and the page says so.
        metricsRefused: workspace?.status === 403,
      };
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  })();
  liveCache.set(id, { until: Date.now() + LIVE_FRESH_MS, answer, fetchImpl });
  for (const [k, v] of liveCache) if (v.until <= Date.now()) liveCache.delete(k);
  return answer;
}

/**
 * Ask a provider of the table about one key, at its entry's `account` address. Never throws;
 * shared for a few seconds, as above. A key it refuses is 'rejected', one its account must act for
 * 'refused' with why, and anything else unread 'unavailable' with its status (registry.js `keyAnswer`).
 */
function askAccount(provider, key, fetchImpl) {
  const entry = providerEntry(provider);
  const id = `${provider}:${crypto.createHash('sha256').update(key).digest('base64url')}`;
  const hit = liveCache.get(id);
  if (hit && hit.until > Date.now() && hit.fetchImpl === fetchImpl) return hit.answer;
  const get = (url) => fetchImpl(url, { headers: { ...entry.headers(), Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(LIVE_TIMEOUT_MS) });
  const answer = (async () => {
    try {
      const { account } = entry;
      // An address beside the first that will not answer takes only its own figures with it.
      const beside = Object.entries(account.more || {}).map(([name, url]) =>
        get(url).then((res) => (res.ok ? res.json() : null)).catch(() => null).then((body) => [name, body]),
      );
      const res = await get(`${entry.baseURL}${account.path}`);
      if (!res.ok) return await unanswered(provider, res);
      const figures = account.read(await res.json());
      return { ok: true, ...figures, ...(account.readMore ? account.readMore(Object.fromEntries(await Promise.all(beside))) : {}) };
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  })();
  liveCache.set(id, { until: Date.now() + LIVE_FRESH_MS, answer, fetchImpl });
  for (const [k, v] of liveCache) if (v.until <= Date.now()) liveCache.delete(k);
  return answer;
}

// How each provider's own keys are read, or that it reports nothing a key can ask for. The two
// routers have readers of their own; every other entry of the table is read at its `account`, or
// says it has none (`reportsNothing`). test/provider-surfaces.test.mjs fails a provider that is neither.
/** @type {Record<string, { read?: (key: string, fetchImpl: typeof fetch, options?: { metrics?: boolean }) => Promise<any>, reportsNothing?: boolean }>} */
export const USAGE_SOURCES = {
  openrouter: { read: (key, fetchImpl) => askOpenRouter(key, fetchImpl) },
  orcarouter: { read: (key, fetchImpl, options) => askOrcaRouter(key, fetchImpl, options) },
  ...Object.fromEntries(openAiCompatibleIds().filter((id) => providerEntry(id).account).map((id) => [id, { read: (key, fetchImpl) => askAccount(id, key, fetchImpl) }])),
  ...Object.fromEntries(openAiCompatibleIds().filter((id) => providerEntry(id).reportsNothing).map((id) => [id, { reportsNothing: true }])),
  // No address says what is left of a key: the page counts here and links to the console.
  google: { reportsNothing: true },
  anthropic: { reportsNothing: true },
  openai: { reportsNothing: true },
};

/**
 * Free requests this account sent since its provider's period began, for a provider that
 * reports nothing of its free allowance (`account.reportsNothing`) — Runcrate's week. Which of
 * its models are free is the library's word. No limit: none is stated anywhere.
 */
async function freeCounted(provider, rows, now = new Date()) {
  const per = providerEntry(provider).limits.kind === 'weekly' ? 'week' : 'day';
  const { ends } = periodOf(per, now);
  const from = new Date(ends.getTime() - (per === 'week' ? 7 : 1) * 86_400_000);
  const perModel = new Map();
  for (const row of rows) {
    if (providerOf(row.model) !== provider || new Date(row.hour) < from) continue;
    perModel.set(String(row.model), (perModel.get(String(row.model)) || 0) + (Number(row.calls) || 0));
  }
  let used = 0;
  for (const [model, calls] of perModel) if ((await getStore().getSharedModel(model).catch(() => null))?.is_free) used += calls;
  return { used, limit: null, per, from: from.toISOString(), to: ends.toISOString() };
}

/** Which key this account's next free request goes to on such a provider: the first, in the order they are tried, whose day is not used up — what open requests hold of it counted, which CoArena's "used" leaves out. */
async function accountKeyInUse(userId, provider, live) {
  for (const { index, shared } of await getApiKeys(userId, provider, { free: true })) {
    if (shared) continue;
    const report = live.find((l) => l.index === index);
    if (!report?.ok || !(report.usdPerDay > 0) || report.usedUsd == null || report.usedUsd + (report.heldUsd ?? 0) < report.usdPerDay) return index;
  }
  return null;
}

/**
 * Gemini's free requests today: what this account sent since midnight Pacific, when
 * Google's day turns over, and the ceiling, if a refusal has ever said what it is
 * (providerOutcomes.js). No API tells a key its allowance, and nothing is assumed.
 */
async function geminiFreeToday(userId, rows, now = new Date()) {
  const { from, to } = pacificDay(now);
  // Google counts each model on its own, so the bar is the busiest one's; added up, two
  // models under their ceilings would read as one over it.
  const perModel = new Map();
  for (const row of rows) {
    if (new Date(row.hour) < from || !String(row.model).startsWith('google/')) continue;
    perModel.set(row.model, (perModel.get(row.model) || 0) + (Number(row.calls) || 0));
  }
  const used = Math.max(0, ...perModel.values());
  const entries = await keyEntries(userId, 'google');
  const limit = Math.max(0, ...entries.map((entry) => Number(entry.freePerDay) || 0));
  return { used, limit: limit || null, from: from.toISOString(), to: to.toISOString() };
}

// The per-minute free limits Google's refusals stated for this account's own keys (providerOutcomes.js `learnGeminiQuota`), by
// model: the newest of each, with the day it was said. Never the deployment's key, whose figures are not this account's.
async function geminiStated(userId) {
  const out = {};
  for (const entry of await keyEntries(userId, 'google').catch(() => [])) {
    for (const [model, said] of Object.entries(entry.freeMinute || {})) {
      // The newest of each figure, whichever key it was said of.
      const held = (out[model] ||= {});
      for (const kind of ['rpm', 'tpm']) if (said[kind] && !(Date.parse(held[`${kind}At`]) >= Date.parse(said[`${kind}At`]))) Object.assign(held, { [kind]: said[kind], [`${kind}At`]: said[`${kind}At`] });
    }
  }
  return out;
}

/** A free id on OrcaRouter, as `usage_events.model` stores it. */
const isOrcaFree = (model) => /^orcarouter\/(?:.*-free|orcarouter\/free)$/.test(String(model));

/**
 * OrcaRouter's free requests today: what this account sent, and the ceiling.
 *
 * The ceiling depends on what the workspace has ever paid, which no endpoint
 * reports. What can be known is used, and nothing past it is guessed:
 *
 *   - **upper rung**: its credit is past the rung's spend, or more requests went
 *     through today than the lower rung allows, or either was seen before;
 *   - **lower rung**: OrcaRouter's free tier refused this workspace for it, and
 *     nothing since has shown otherwise. A free request that went through in a
 *     later hour has: a top-up, or a linked GitHub account, need nothing else said;
 *   - **not known**: `limit` stays null, the page draws no bar, and it says both
 *     ceilings. A bar against the wrong one would warn at 40 of 800.
 *
 * What is proved is kept beside the key, so tomorrow does not start from nothing,
 * and the suggestion can read it (recommend.js). Requests made elsewhere with the
 * same workspace are not counted here, and the page says so.
 */
async function orcaFreeToday(userId, rows, live, now = new Date()) {
  const store = getStore();
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const pack = await store.getSetting(ORCA_FREE_SETTING).catch(() => null);
  const ladder = Array.isArray(pack?.tiers) && pack.tiers.length ? pack.tiers : [];
  const own = pack?.models && typeof pack.models === 'object' ? pack.models : {};
  const byModel = new Map();
  for (const row of rows) {
    if (new Date(row.hour).getTime() < dayStart || !isOrcaFree(row.model)) continue;
    byModel.set(String(row.model), (byModel.get(String(row.model)) || 0) + (Number(row.calls) || 0));
  }
  const ownLadder = (model) => own[String(model).replace(/^orcarouter\//, '')] || null;
  let used = 0;
  for (const [model, calls] of byModel) if (!ownLadder(model)) used += calls;

  const latest = Math.max(0, ...rows.filter((row) => isOrcaFree(row.model)).map((row) => new Date(row.hour).getTime()));
  const entries = (await keyEntries(userId, 'orcarouter')).map((entry) => ({
    ...entry,
    // Hours are what is counted, so one starting after the refusal came after it.
    lifted: entry.freeTier === 'low' && !!entry.freeTierAt && latest > new Date(entry.freeTierAt).getTime(),
  }));
  const rung = ladder.length > 1 ? ladder[ladder.length - 1].minPaidUsd : 20;
  const lowest = ladder[0]?.rpd ?? Infinity;
  const standings = live.filter((l) => l.ok).map((l) => ({ index: l.index, ...orcaStanding(l.balance, rung) }));
  const proved = entries.some((e) => e.freeTier === 'high') || standings.some((s) => s.freeTier === 'high') || used > lowest;
  const tier = proved ? 'high' : entries.length && entries.every((e) => e.freeTier === 'low' && !e.lifted) ? 'low' : null;

  // Kept when it changed, and only then: this runs after every turn.
  for (const entry of entries) {
    const standing = standings.find((s) => s.index === entry.index);
    const meta = {};
    if (proved && entry.freeTier !== 'high') meta.freeTier = 'high';
    else if (!proved && entry.lifted) meta.freeTier = null;
    if (standing?.paid != null && standing.paid !== entry.paid) meta.paid = standing.paid;
    if (Object.keys(meta).length) await setKeyMeta(userId, 'orcarouter', entry.key, meta).catch(() => {});
  }

  const rungFor = (list) => (tier === 'high' ? list[list.length - 1] : tier === 'low' ? list[0] : null);
  const models = [...byModel]
    .filter(([model]) => ownLadder(model))
    .map(([model, calls]) => ({ id: model, used: calls, limit: rungFor(ownLadder(model))?.rpd ?? null }));
  return { used, limit: ladder.length ? rungFor(ladder)?.rpd ?? null : null, tier, tiers: ladder, models };
}

/**
 * Which OpenRouter key this account's next free request goes to: the first the
 * router would try, in its own order, that has any of today's left. Null when none
 * has. The Usage page warns about this one, because the others are not what the
 * account is spending: a first key out of requests beside a second with plenty is
 * nothing to warn anybody about (owner, 2026-11-04).
 */
async function openRouterKeyInUse(userId, live) {
  const order = await getApiKeys(userId, 'openrouter', { free: true });
  for (const { index, shared } of order) {
    if (shared) continue;
    const report = live.find((l) => l.index === index);
    const free = report?.ok ? report.freeToday : null;
    if (!free || !(free.limit > 0) || free.used < free.limit) return index;
  }
  return null;
}

/** The same for OrcaRouter: the first key with money behind it, or that has not said. */
async function orcaKeyInUse(userId, live) {
  const order = await getApiKeys(userId, 'orcarouter');
  for (const { index, shared } of order) {
    if (shared) continue;
    const report = live.find((l) => l.index === index);
    // What it may spend if it says, what it holds if not; a key that says neither has not said it is empty.
    const left = report?.spendable ?? report?.balance;
    if (!report?.ok || left == null || left > 0) return index;
  }
  return null;
}

// What OpenRouter's `/key` said of the shared key, kept against the key's hash (freeTier.js `noteSharedOpenRouterPaid`): whether
// its account bought credit, which all guests' daily share follows. Only a read that answered and said so is kept; one that
// failed leaves what was kept before.
/** @param {string} key @param {{ ok: boolean, neverPaid?: boolean | null }} answer */
const keepOpenRouterPaid = async (key, { ok, neverPaid }) => {
  if (ok && typeof neverPaid === 'boolean') await noteSharedOpenRouterPaid(key, !neverPaid);
};

/**
 * The shared OpenRouter key's status, read at its `/key` by the reader the Free allowances page uses (`USAGE_SOURCES`), and
 * kept as that page keeps it. Asked once a day by itself: by the daily cron on a deployment (app.js), by a local run's own
 * scheduler (scheduler.js), and by a refresh of the library asked for by hand; so the guests' daily share follows the key with
 * no administrator opening that page, and a rotated key is read on the next of them. Never on a person's page load (a stale
 * library's refresh, `refreshIfStale`, does not ask it), never per message, never for an account, and never throws: a read
 * that fails leaves the last status known.
 *
 * @param {{ env?: Record<string, string | undefined>, fetchImpl?: typeof fetch }} [options]
 */
export async function keepSharedOpenRouterStatus({ env = process.env, fetchImpl = fetch } = {}) {
  const key = env[providerEntry('openrouter').envKey];
  if (!key) return;
  await keepOpenRouterPaid(key, await USAGE_SOURCES.openrouter.read(key, fetchImpl));
}

/**
 * What each provider reports about the deployment's own key, and any refusal of its account, for
 * the administrators' Free allowances page — never for an account, and never the key, nor the label
 * some providers make out of it, which no reader reads. A provider with no deployment key is left out.
 *
 * @returns {Promise<{ provider: string, label: string, ok: boolean, reason: string | null, figures: Record<string, any> | null, why?: string, status?: number, refusal: { why: string, at: string, until: string } | null }[]>}
 */
export async function deploymentFigures({ env = process.env, fetchImpl = fetch } = {}) {
  const refusals = new Map((await deploymentRefusals(env)).map(({ provider, why, at, until }) => [provider, { why, at, until }]));
  const ids = openAiCompatibleIds().filter((id) => env[providerEntry(id).envKey] && USAGE_SOURCES[id]?.read);
  return Promise.all(
    ids.map(async (id) => {
      const key = env[providerEntry(id).envKey];
      const [{ ok, reason = null, why, status, ...figures }, credits] = await Promise.all([
        USAGE_SOURCES[id].read(key, fetchImpl, { metrics: false }),
        // OpenRouter's balance, beside what its `/key` says: below nothing, even its free models stop (Task 2c, Step 8).
        id === 'openrouter' ? askOpenRouterCredits(key, fetchImpl) : null,
      ]);
      // Whether the shared OpenRouter key has bought credit, kept for the guests' daily share (freeTier.js `freeModelDaily`).
      if (id === 'openrouter') await keepOpenRouterPaid(key, { ok, ...figures });
      return { provider: id, label: providerEntry(id).label, ok, reason, ...(why ? { why } : {}), ...(status ? { status } : {}), figures: ok ? { ...figures, ...(credits ? { credits } : {}) } : null, refusal: refusals.get(id) || null };
    }),
  );
}

/**
 * @param {{ id: string, monthly_token_limit?: number | null }} user
 * @param {{ fetchImpl?: typeof fetch, part?: 'all' | 'limits' }} [options]
 *   `limits` leaves out the hour-by-hour rows: all the warning above the
 *   composer needs, asked after every turn.
 */
export async function usageReport(user, { fetchImpl = fetch, part = 'all' } = {}) {
  const store = getStore();
  const [hours, month, monthModels, status] = await Promise.all([
    part === 'limits' ? [] : store.usageByHour(user.id, HOURS_BACK),
    store.usageThisMonth(user.id),
    part === 'limits' ? [] : store.usageThisMonthByModel(user.id),
    providerStatus(user.id),
  ]);

  // The account's own keys of every provider that can be asked, all at once and never the
  // deployment's: that key's figures are the whole deployment's, which is not this account's to read.
  const asked = Object.entries(USAGE_SOURCES).filter(([, source]) => source.read);
  const live = Object.fromEntries(
    await Promise.all(
      asked.map(async ([id, source]) => {
        const keys = (await getApiKeys(user.id, id, { includeResting: true })).filter((k) => !k.shared);
        const rows = await Promise.all(keys.map(async (k) => ({ index: k.index, ...(await source.read(k.key, fetchImpl, { metrics: part !== 'limits' })) })));
        // The models its key says are off are hidden from this account's picker (models.js `browse`).
        await Promise.all(rows.map((row, i) => (row.ok && Array.isArray(row.modelsOff) ? noteModelsOff(user.id, id, keys[i].key, row.modelsOff).catch(() => {}) : null)));
        // A key held back by its own limit or a budget, that it shows room in again, is asked at once (settings.js `noteRoom`).
        await Promise.all(rows.map((row, i) => (row.ok ? noteRoom(user.id, id, keys[i].key, { key: row.noLimit === true || row.limit?.remaining > 0, budget: row.noBudget === true || row.budget?.remaining > 0 }).catch(() => {}) : null)));
        return [id, rows];
      }),
    ),
  );
  const orcaLive = live.orcarouter;
  const hoursToday = part === 'limits' && (orcaLive.length || status.google?.own) ? await store.usageByHour(user.id, 25) : hours;
  const orcaFree = orcaLive.length ? await orcaFreeToday(user.id, hoursToday, orcaLive) : null;
  const geminiFree = status.google?.own ? await geminiFreeToday(user.id, hoursToday) : null;
  // A provider that does not say what is left of its free allowance: what was sent is counted here.
  const silent = part === 'limits' ? [] : asked.map(([id]) => id).filter((id) => live[id].length && providerEntry(id).account?.reportsNothing?.includes('free'));
  const counted = Object.fromEntries(await Promise.all(silent.map(async (id) => [id, await freeCounted(id, hours)])));
  // Four weeks of how its requests went, as counted here, for a provider whose own records tell nobody.
  const detailed = part === 'limits' ? [] : ['google', 'orcarouter', ...asked.map(([id]) => id).filter((id) => id !== 'openrouter' && id !== 'orcarouter' && live[id].length)];
  const detail = { google: null, orcarouter: null, ...Object.fromEntries(await Promise.all(detailed.map(async (id) => [id, await store.providerDetail(user.id, id)]))) };
  // Beside Gemini's, each model's per-minute free limits as Google itself stated them for this account's own keys, where it has.
  if (detail.google) detail.google = { ...detail.google, stated: await geminiStated(user.id) };
  // The deployment's keys this account rides: what was counted on them here, against their ceilings.
  const riding = Object.keys(PROVIDER_TIERS).filter((id) => status[id]?.shared);
  const deployment = Object.fromEntries(await Promise.all(riding.map(async (id) => [id, await providerCounts(id).catch(() => [])])));
  const inUse = Object.fromEntries(
    await Promise.all(
      asked.map(async ([id]) => {
        if (!live[id].length) return [id, null];
        if (id === 'openrouter') return [id, await openRouterKeyInUse(user.id, live[id])];
        if (id === 'orcarouter') return [id, await orcaKeyInUse(user.id, live[id])];
        return [id, await accountKeyInUse(user.id, id, live[id])];
      }),
    ),
  );

  return {
    generatedAt: new Date().toISOString(),
    hours: hours.map((row) => ({
      at: new Date(row.hour).toISOString(),
      provider: providerOf(row.model),
      model: String(row.model),
      calls: Number(row.calls) || 0,
      tokens: Number(row.tokens) || 0,
      // Stored at the provider's price; shown at what is charged (pricing.js).
      cost: withMarkup(Number(row.cost) || 0),
    })),
    month: { tokens: month.tokens, calls: month.calls, cost: withMarkup(Number(month.cost) || 0) },
    // The same month by provider (CODE-066): the page's month line was summed from
    // the hour rows, which reach back fifteen days — too low from the 16th on.
    monthByProvider: monthModels.reduce((all, row) => {
      const at = (all[providerOf(row.model)] ||= { calls: 0, cost: 0 });
      at.calls += Number(row.calls) || 0;
      at.cost = Math.round((at.cost + (withMarkup(Number(row.cost) || 0) || 0)) * 1e6) / 1e6;
      return all;
    }, /** @type {Record<string, { calls: number, cost: number }>} */ ({})),
    // The deployment's own monthly ceiling, which applies only on its shared keys.
    sharedLimit: limitFor(user),
    live,
    free: { ...(orcaFree ? { orcarouter: orcaFree } : {}), ...(geminiFree ? { google: geminiFree } : {}), ...counted },
    deployment,
    // Four weeks of what each provider without a usage API was asked and how it answered.
    detail,
    inUse,
    // Each provider this account rides the deployment's key for — where the
    // monthly ceiling applies (checkQuota counts every call of the month, and
    // stops a turn only on a shared key).
    // This month's free share, worked out from the keys' capacity (server/freeShares.js, owner 2026-11-13); null when it cannot be read.
    // A billable account's card shows what the meter really allows it (billing/meter.js `usageShare`).
    freeShare: part === 'limits' ? null : await usageShare(user).catch(() => null),
    // What the account's files weigh against its room (server/storageQuota.js, owner 2026-11-13); limitBytes is null with no limit.
    storage: part === 'limits' ? null : await storageOf(user).catch(() => null),
    sharedKey: Object.fromEntries(Object.entries(status).map(([provider, s]) => [provider, !!s.shared])),
  };
}

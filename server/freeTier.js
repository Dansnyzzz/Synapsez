import { getStore } from './store/index.js';
import { log } from './util/trace.js';
import { periodOf, freeTierOnly, num, numIn, noDatabase } from './freeTierPeriod.js';
import { monthShares, searchShareOf, machineShareOf, searchBucket, machineBucket, noteArrival } from './freeShares.js';
import { providerEntry } from './providers/registry.js';
import { providerLive, keyHash } from './providerLive.js';
import { poolWindow, capacityOf, poolLimit, keyBucket, keyEntry, keyUsage, ceilingOf, countPaid, noteUse, creditBucket, paidKeyOf, poolReport } from './keyPool.js';

// Moved to freeTierPeriod.js so keyPool.js can read them without importing this file; still exported here.
export { periodOf, freeTierOnly, e2bMonthCap } from './freeTierPeriod.js';

/**
 * Free tiers, kept to (owner, 2026-11-02): this deployment pays nothing.
 *
 * Every paid service here has a free allowance, and every allowance belongs to
 * the deployment — its keys (several for some services, keyPool.js), every
 * account's searches drawn from them. It is
 * never one allowance per person, nor per person's address: the server makes
 * the calls, from its own address. So it is counted here, once for everyone,
 * in the database every serverless instance shares, and a service that has
 * used its allowance for the period stands aside until the period turns. The
 * free engines — DuckDuckGo, Stack Exchange — carry on meanwhile.
 *
 * The allowances (checked 2026-11-02), each ceiling a little under the real
 * one so a count that is a call or two behind never crosses it:
 *   - Exa: $10 of credit a month, no card. Counted in thousandths of a
 *     dollar, from the cost Exa reports on each answer.
 *   - Tavily: 1,000 credits a month, no card; basic is 1, advanced 2.
 *   - Brave: $5 of credit a month (about 1,000 searches) — but Brave keeps a
 *     card on file with no spending cap, so this count is what stands between
 *     a busy month and a bill. Set a usage limit in Brave's dashboard too.
 *   - Google search through the deployment's Gemini key: a daily free quota.
 *     An account's own key is its own and not counted here.
 *   - Stack Exchange: 300 requests a day per server address without a key,
 *     10,000 with a free one (STACKEXCHANGE_KEY, from stackapps.com).
 *   - E2B, the cloud computer: a one-off credit, spread over the months before
 *     it lapses (`e2bMonthCap`). Its ceiling is worked out, not set.
 *   - Firecrawl (checked 2026-11-11, server/firecrawl.js): 1,000 credits a month on its
 *     Free plan, 5,000 on Hobby, a 402 at zero. Kept to 950 a key (FIRECRAWL_FREE_CREDITS) until Firecrawl says the
 *     key's plan, then to 95% of it; past that only the owner's paid
 *     key answers, for a call billing has charged (`paid: true`, so in preview only an
 *     administrator whom a plan or balance covered) and under its monthly cap (keyPool.js).
 *     The owner's key is on Hobby; Free is still what an unknown key is taken for. Shared as the owner chose: searches 60%
 *     (570 of one Free key; FIRECRAWL_SEARCH_FREE sets a figure outright), pages read 35%
 *     (FIRECRAWL_SCRAPE_FREE), site maps, crawls and code 5% (FIRECRAWL_MORE_FREE) — each
 *     share and the whole counted. Its Research and Government Indexes cost no credits
 *     but a thousand calls a day: 950 a key (FIRECRAWL_INDEX_FREE_DAILY).
 *
 * Each ceiling can be set (EXA_FREE_MILLS, TAVILY_FREE_CREDITS,
 * BRAVE_FREE_REQUESTS, GOOGLE_FREE_DAILY, STACKEXCHANGE_FREE_DAILY), and
 * FREE_TIER_ONLY=false lifts them all, for a deployment that pays.
 *
 * And a fair share, a month's (owner, 2026-11-13): each account's metered searches are held
 * to a share worked out on the 1st from the keys' real capacity and the people using them
 * (server/freeShares.js). Past it its searches go to the free engines, so one person cannot
 * spend everyone's month in an afternoon. FREE_TIER_USER_DAILY is no longer read.
 *
 * Market data (checked 2026-11-10, docs/research/2026-11-10-finance-sources.md §4),
 * counted by server/finance/http.js before each call:
 *   - CoinGecko Demo: 10,000 credits a month and 100 a minute, no card — kept to
 *     9,500 (COINGECKO_FREE_MONTHLY) and 90 a minute (COINGECKO_FREE_MINUTE). The
 *     one metered market source.
 *   - Polite caps on the keyless ones, which bill nothing and publish no limit, so
 *     the deployment never leans on a source harder than an on-demand tool should:
 *     Yahoo 5,000 a day (YAHOO_FREE_DAILY); VNDirect, KBS and Vietcap 3,000 a day
 *     each (VNDIRECT_FREE_DAILY, KBS_FREE_DAILY, VIETCAP_FREE_DAILY); SEC 20,000 a
 *     day (SEC_FREE_DAILY, under its 10 a second); FRED 100 a minute
 *     (FRED_FREE_MINUTE, under its ~120).
 * These go through `take` only, never the per-account fair share (`mayMeter`):
 * a price is cached for everyone, so one account asking does not use another's.
 * A ceiling reached moves the finance chain to its next source.
 *
 * Several keys (spec A, owner 2026-11-12, server/keyPool.js): Exa, Tavily and
 * Firecrawl may each have up to ten, the environment's first; Brave and E2B keep one.
 * Each is counted on its own — `take`, `spend`, `refund` and `exhaust` take `{ keyId }`,
 * the environment key's when it is left out, so a call written before keys keeps
 * working — and each figure above is now a key's: a service's allowance is the sum
 * of its keys'. Firecrawl's ceiling for a key is 95% of the plan Firecrawl reports
 * for it (Hobby's 5,000 → 4,750), its shares (searches 60%, pages 35%, the rest 5%)
 * shares of the sum, and its free indexes 950 calls a day for each key. A key's
 * calls past its free ceiling on the owner's paid key (`{ paid: true }`) are counted
 * apart as well (`paid:<service>@<keyId>:<month>`), up to that key's monthly cap.
 * The fair shares (`mayMeter`, `e2bAccountAllowance`) stay per person; their pot,
 * the service's sum, grows, and the share is worked out from it (freeShares.js).
 */

/** The whole credit's count outlives any month; it only has to outlast the credit. */
const LIFETIME_END = new Date(Date.UTC(2100, 0, 1));

/** A service counted per key (keyPool.js): its period and ceilings are the pool's. */
const pooled = (id) => ({ per: poolWindow(id).per, pooled: true, billed: !!poolWindow(id).billed });
/** One of Firecrawl's shares of all its keys' credits — or the absolute figure the owner set, as before. */
const share = (fraction, name) => ({ per: 'month', share: fraction, env: name });

/**
 * Each service's ceiling and the period it resets on.
 *
 * @type {Record<string, { per: string, limit?: () => number, pooled?: boolean, billed?: boolean, always?: boolean, share?: number, env?: string, live?: string, liveEnv?: string }>}
 */
const TIERS = {
  exa: pooled('exa'),
  tavily: pooled('tavily'),
  // `billed`: a card on file and no cap of the service's own — see `take`.
  brave: pooled('brave'),
  google: { per: 'day', limit: () => num('GOOGLE_FREE_DAILY', 450) },
  stackexchange: { per: 'day', limit: () => num('STACKEXCHANGE_FREE_DAILY', process.env.STACKEXCHANGE_KEY ? 9_500 : 280) },
  // The cloud computer's machine time, in thousandths of a dollar (server/e2b.js), its ceiling worked out per key.
  e2b: pooled('e2b'),
  // The Vercel stand-in machine, in CPU-seconds (wall seconds kept awake x vCPUs), 4.5 of Hobby's 5 free hours.
  // `always`: counted whatever FREE_TIER_ONLY says, because on a Pro plan going over is a bill (owner, 2026-11-13).
  vercel: { per: 'month', always: true, billed: true, limit: () => Math.floor(num('VERCEL_SANDBOX_MONTHLY_CPU_HOURS', 4.5) * 3600) },
  // Firecrawl: the month's credits, and each share of them (server/firecrawl.js).
  firecrawl: pooled('firecrawl'),
  firecrawl_search: share(0.6, 'FIRECRAWL_SEARCH_FREE'),
  firecrawl_scrape: share(0.35, 'FIRECRAWL_SCRAPE_FREE'),
  firecrawl_more: share(0.05, 'FIRECRAWL_MORE_FREE'),
  firecrawl_index: pooled('firecrawl_index'),
  // Market data (server/finance/http.js): see the header for each figure.
  coingecko: { per: 'month', limit: () => num('COINGECKO_FREE_MONTHLY', 9_500) },
  coingecko_minute: { per: 'minute', limit: () => num('COINGECKO_FREE_MINUTE', 90) },
  yahoo: { per: 'day', limit: () => num('YAHOO_FREE_DAILY', 5_000) },
  vndirect: { per: 'day', limit: () => num('VNDIRECT_FREE_DAILY', 3_000) },
  kbs: { per: 'day', limit: () => num('KBS_FREE_DAILY', 3_000) },
  vietcap: { per: 'day', limit: () => num('VIETCAP_FREE_DAILY', 3_000) },
  sec: { per: 'day', limit: () => num('SEC_FREE_DAILY', 20_000) },
  fred: { per: 'minute', limit: () => num('FRED_FREE_MINUTE', 100) },
  // Free models on a provider's deployment key (server/providers/registry.js, 1.36.0): the
  // requests every account's turns make on that one key, counted together, a little under
  // the figure the provider publishes. Where it publishes none, the figure is a backstop the
  // owner can set, and the provider's own "spent" holds its key back until it comes back
  // (`providerSpent`) — a mark of its own, never written over the count.
  //   - Runcrate: a weekly allowance per account, reset Mondays, its size not stated (docs,
  //     2026-11-23): a backstop of 1,000 a week (RUNCRATE_FREE_WEEKLY). Its own
  //     free_allowance_used holds the key back until it comes back.
  //   - CoArena (measured 2026-11-23 on the deployment's account): 10 requests a minute per
  //     key, per account and per model, where its docs say 30. So the minute's ceiling is what the
  //     deployment's key last said of itself, the smallest of the three less one (`live`,
  //     providerLive.js: read with the catalogue), 9 until it has said, and the owner's own figure
  //     over both (COARENA_FREE_MINUTE); 2 at once (see `takeProviderCall`). Its day is $1 of use
  //     at list prices, not a count: its own insufficient_quota holds the key back, and 1,000 a
  //     day (COARENA_FREE_DAILY) is only a backstop.
  runcrate: { per: 'week', limit: () => num('RUNCRATE_FREE_WEEKLY', 1_000) },
  coarena_minute: { per: 'minute', live: 'coarena', liveEnv: 'COARENA_FREE_MINUTE', limit: () => num('COARENA_FREE_MINUTE', 9) },
  coarena: { per: 'day', limit: () => num('COARENA_FREE_DAILY', 1_000) },
};

// Each provider's ceilings above, the shortest first and its allowance — what the provider
// itself says is spent — last. A provider not here is not counted on its deployment key.
export const PROVIDER_TIERS = Object.freeze({ runcrate: ['runcrate'], coarena: ['coarena_minute', 'coarena'] });

// How many requests a provider's deployment key may have open at once: CoArena's 2 a free
// account (checked 2026-11-23; COARENA_FREE_AT_ONCE). One count for every instance, in a bucket
// that lives two minutes from its first use, so a request an instance never gave back (it died
// mid-call) is forgotten soon. A count lost when it lapses under requests still open costs at
// most a refusal from the provider itself, which is waited out.
const AT_ONCE = { coarena: () => num('COARENA_FREE_AT_ONCE', 2) };
const OPEN_LIFE_MS = 120_000;
const openBucket = (provider) => `open:${provider}`;

export const FREE_SERVICES = Object.keys(TIERS);

/** A service's bucket by period alone: a service not counted per key, or one of Firecrawl's shares, which are of every key's credits together. */
const bucketOf = (service, now) => {
  const { key, ends } = periodOf(TIERS[service].per, now);
  return { bucket: `free:${service}:${key}`, ends };
};

/** The bucket a call is counted in: the key's, for a service counted per key. */
const countedIn = (service, keyId, now) => (TIERS[service].pooled ? keyBucket(service, keyId, now) : bucketOf(service, now));
/** A paid call is counted apart against the service's own window only, so one call is never counted there twice. */
const paidHere = (service, paid) => paid && TIERS[service].pooled && poolWindow(service).of === service;

/** A share of all Firecrawl's keys' credits this month, or the owner's own figure for it — the sum of their ceilings, no count read. */
async function shareLimit(tier, now) {
  const set = numIn(process.env, tier.env, null);
  if (set !== null) return set;
  // Not floored by the float's own dust: 5,700 × 0.35 is 1994.9999999999998.
  return Math.floor((await poolLimit('firecrawl', now)) * tier.share + 1e-6);
}

// The ceiling of a service counted by period alone, as it stands: a share of the keys' credits; the
// minute a provider's key last said of itself, less one, unless the owner set a figure; or its own.
async function limitNow(tier, now) {
  if (tier.share) return shareLimit(tier, now);
  if (tier.live && numIn(process.env, tier.liveEnv, null) === null) {
    const perMinute = (await providerLive(tier.live))?.perMinute;
    if (perMinute > 0) return Math.max(1, perMinute - 1);
  }
  return tier.limit();
}

/** A ceiling to say when the count cannot be read: one key's default, as before several keys. */
function defaultLimit(service) {
  const tier = TIERS[service];
  if (tier.pooled) return poolWindow(service).limit();
  if (tier.share) return Math.floor(poolWindow('firecrawl').limit() * tier.share + 1e-6);
  return tier.limit();
}

/**
 * What is left of a service's allowance this period, beside its ceiling — for a
 * service with several keys, the sum over them. Unbounded when the ceilings are
 * off, or when the count cannot be read — the services with no card on file refuse
 * by themselves once they are spent. A `billed` one does not, so an unreadable count
 * is none left (HAR-009). `unread` says the figure is that guess, which a caller that keeps figures should not keep.
 *
 * @returns {Promise<{ left: number, limit: number, unread?: boolean }>}
 */
export async function allowance(service, now = new Date()) {
  const tier = TIERS[service];
  if (!tier || (!freeTierOnly() && !tier.always)) return { left: Infinity, limit: Infinity };
  try {
    if (tier.pooled) {
      const { left, limit } = await capacityOf(service, now);
      return { left, limit };
    }
    const limit = await limitNow(tier, now);
    const used = await getStore().readCounter(bucketOf(service, now).bucket);
    return { left: Math.max(0, limit - used), limit };
  } catch (err) {
    return { left: tier.billed && !noDatabase(err) ? 0 : Infinity, limit: defaultLimit(service), unread: true };
  }
}

/** Whether what the paid key has now spent this month is inside its cap. */
async function underCap(service, keyId, total) {
  const choice = await paidKeyOf(service);
  return choice?.keyId === keyId && (choice.capMonthly == null || total <= choice.capMonthly);
}

/**
 * Count a call before it is made, and say whether it fits (HAR-009). Reading
 * the count, calling, then adding let every call made at the same moment near
 * the ceiling through; this adds first, in one upsert, and takes it back when
 * the total has gone over. For a `billed` service, where going over is a bill.
 *
 * Counted against the key that will make the call (`keyId`; the environment's by
 * default) and its own ceiling. A call on the paid key past its free ceiling
 * (`paid`) is held to that key's monthly cap instead; `strict` (an uncharged call on the paid key)
 * fails closed when the count cannot be written, as a charged one does.
 */
export async function take(service, amount, now = new Date(), { keyId = 'env', paid = false, strict = false } = {}) {
  const tier = TIERS[service];
  if (!tier || !(Number(amount) > 0)) return true;
  /** What has been added so far, to take back if the call does not go. */
  const counted = [];
  try {
    const store = getStore();
    const { bucket, ends } = countedIn(service, keyId, now);
    const total = await store.addToCounter(bucket, amount, ends);
    counted.push([bucket, ends]);
    // E2B's whole credit too, as `spend` counts it — so `refund`, which takes it off, gives back only what was put on.
    if (service === 'e2b') {
      const credit = creditBucket(keyId);
      await store.addToCounter(credit, amount, LIFETIME_END);
      counted.push([credit, LIFETIME_END]);
    }
    let fits;
    if (paidHere(service, paid)) {
      const apart = keyBucket(service, keyId, now, { paid: true });
      const paidTotal = await countPaid(service, keyId, amount, now);
      // Listed once it is written, so a failure taking it back never takes back what was not added.
      counted.push([apart.bucket, apart.ends]);
      fits = await underCap(service, keyId, paidTotal);
    } else if ((!freeTierOnly() && !tier.always) || (paid && (tier.pooled || tier.share))) {
      // The ceilings off; or a paid call in Firecrawl's index or one of its shares — free splits, not a paid call's.
      fits = true;
    } else if (tier.pooled) {
      fits = total <= (await ceilingOf(service, await keyEntry(service, keyId), now));
    } else {
      fits = total <= (await limitNow(tier, now));
    }
    if (fits) {
      if (tier.pooled) noteUse(service, keyId, amount);
      return true;
    }
    for (const [name, until] of counted) await store.addToCounter(name, -amount, until);
    return false;
  } catch (err) {
    // A charged call is a bill by definition, and its cap the owner's limit whatever FREE_TIER_ONLY
    // says: a count that cannot be written or read stops it (review, 2026-11-12). The rest as before.
    // `strict`: an unpaid call that lands on the paid key. Counting is all that keeps it inside the free
    // amount, so a count that cannot be written stops it too — it would be billed otherwise (review, 2026-11-13).
    const goes = (paid || strict) && !noDatabase(err) ? false : (!freeTierOnly() && !tier.always) || !tier.billed || noDatabase(err);
    if (!goes) for (const [name, until] of counted) await getStore().addToCounter(name, -amount, until).catch(() => {});
    return goes;
  }
}

/**
 * Count what a call spent, against the key that made it. Always counted — the
 * totals are worth having even with the ceilings off. E2B's is counted against
 * its whole credit too, unless it is only a month being closed (`exhaust`), which
 * spent nothing; a call on the paid key (`paid`) against its month apart as well.
 */
export async function spend(service, amount, now = new Date(), { ofCredit = true, keyId = 'env', paid = false } = {}) {
  if (!TIERS[service] || !(Number(amount) > 0)) return;
  try {
    const { bucket, ends } = countedIn(service, keyId, now);
    await getStore().addToCounter(bucket, amount, ends);
    if (service === 'e2b' && ofCredit) await getStore().addToCounter(creditBucket(keyId), amount, LIFETIME_END);
    if (paidHere(service, paid)) await countPaid(service, keyId, amount, now);
    if (TIERS[service].pooled) noteUse(service, keyId, amount);
  } catch (err) {
    // No database at all is a script or a test, with nothing to count against.
    if (!noDatabase(err)) log.warn('free tier: not counted', { service, error: String(err?.message || err).slice(0, 160) });
  }
}

/**
 * Give back what was counted for work that never ran (HAR-010): a cloud
 * computer paid for before it started, whose start then failed. Taken off the
 * key's period and, for E2B, off its whole credit — as `spend` put it on both.
 */
export async function refund(service, amount, now = new Date(), { keyId = 'env', paid = false } = {}) {
  if (!TIERS[service] || !(Number(amount) > 0)) return;
  try {
    const { bucket, ends } = countedIn(service, keyId, now);
    await getStore().addToCounter(bucket, -amount, ends);
    if (service === 'e2b') await getStore().addToCounter(creditBucket(keyId), -amount, LIFETIME_END);
    if (paidHere(service, paid)) await countPaid(service, keyId, -amount, now);
    if (TIERS[service].pooled) noteUse(service, keyId, -amount);
  } catch (err) {
    if (!noDatabase(err)) log.warn('free tier: not given back', { service, error: String(err?.message || err).slice(0, 160) });
  }
}

/**
 * The largest part of E2B's month one account may use (HAR-007; E2B_ACCOUNT_SHARE, a fraction,
 * default 0.34). The credit is one pool for the whole deployment, so an account's share is
 * worked out from it (server/freeShares.js) and held for the month — a month's, usable on any
 * day (owner, 2026-11-13: "limit users by the month, not the day"; the even daily split and
 * its floor are gone). Past its share an account's work goes to the Vercel stand-in.
 */
export const e2bAccountShare = (env = process.env) => {
  const n = Number(env.E2B_ACCOUNT_SHARE);
  return n > 0 && n <= 1 ? n : 0.34;
};

/** What is left of this account's share of E2B's month; unbounded with the ceilings off or the count unreadable. */
export async function e2bAccountAllowance(userId, now = new Date()) {
  if (!userId || !freeTierOnly()) return { left: Infinity };
  try {
    const { share, used } = await machineShareOf(userId, now);
    return { left: Number.isFinite(share) ? Math.max(0, share - used) : Infinity };
  } catch {
    return { left: Infinity };
  }
}

/** Count (or, negative, give back) what an account's machine time cost against its share. */
export async function e2bAccountSpend(userId, amount, now = new Date()) {
  if (!userId || !Number(amount)) return;
  try {
    const { bucket, ends } = machineBucket(userId, now);
    const total = await getStore().addToCounter(bucket, amount, ends);
    // As for searches: the day it joined, written again over its first few starts until it holds.
    if (amount > 0 && total <= Math.round(amount) * 3) await noteArrival('machine', userId, now);
  } catch (err) {
    if (!/not ready yet/.test(String(err?.message))) log.warn('free tier: account share not counted', { error: String(err?.message || err).slice(0, 160) });
  }
}

/**
 * Mark a service's allowance as used up for the period — when the service itself says
 * so. One key's (`keyId`, the environment's by default), filled to its own ceiling.
 */
export async function exhaust(service, now = new Date(), { keyId = 'env' } = {}) {
  const tier = TIERS[service];
  if (!tier) return;
  if (!tier.pooled) {
    const { left } = await allowance(service, now);
    if (Number.isFinite(left) && left > 0) await spend(service, left, now, { ofCredit: false });
    return;
  }
  if (!freeTierOnly()) return;
  try {
    const { used, ceiling } = await keyUsage(service, await keyEntry(service, keyId), now);
    if (ceiling - used > 0) await spend(service, ceiling - used, now, { ofCredit: false, keyId });
  } catch (err) {
    if (!noDatabase(err)) log.warn('free tier: not marked spent', { service, error: String(err?.message || err).slice(0, 160) });
  }
}

// One request on a provider's deployment key, counted against each of its ceilings before it
// is made (`take`, so two at once near a ceiling cannot both slip through). `ok: false` says
// which period refused and when it ends; what was counted is given back. A provider with no
// ceilings here is not counted.
export async function takeProviderCall(provider, now = new Date(), { key = null } = {}) {
  const tiers = PROVIDER_TIERS[provider];
  if (!tiers) return { ok: true, release: async () => {} };
  if (key && (await keyRefused(provider, key))) return { ok: false, refused: true };
  // Its provider said the allowance is spent: not asked again before it comes back.
  const spent = key ? await spentMark(provider, key) : null;
  if (spent) return { ok: false, spent: true, per: TIERS[tiers[tiers.length - 1]].per, until: spent.until };
  const taken = [];
  for (const service of tiers) {
    if (await take(service, 1, now)) {
      taken.push(service);
      continue;
    }
    for (const back of taken) await refund(back, 1, now);
    const { per } = TIERS[service];
    return { ok: false, per, until: periodOf(per, now).ends };
  }
  // Then a place among the requests open at once, given back when this one ends (`release`).
  if (!(await openOne(provider))) {
    for (const back of taken) await refund(back, 1, now);
    return { ok: false, open: true };
  }
  let given = false;
  const release = async () => {
    if (given) return;
    given = true;
    await closeOne(provider);
  };
  return { ok: true, release };
}

// One more request open on a provider's deployment key, if it has room; not counted with the
// ceilings off, and let through when the count cannot be read (the provider refuses by itself).
async function openOne(provider) {
  const limit = AT_ONCE[provider];
  if (!limit || !freeTierOnly()) return true;
  try {
    const store = getStore();
    const open = await store.addToCounter(openBucket(provider), 1, new Date(Date.now() + OPEN_LIFE_MS));
    if (open <= limit()) return true;
    await store.addToCounter(openBucket(provider), -1, new Date(Date.now() + OPEN_LIFE_MS));
    return false;
  } catch {
    return true;
  }
}

async function closeOne(provider) {
  if (!AT_ONCE[provider] || !freeTierOnly()) return;
  await getStore()
    .addToCounter(openBucket(provider), -1, new Date(Date.now() + OPEN_LIFE_MS))
    .catch(() => {});
}

// The deployment key's account refused by its provider for free models until somebody acts —
// Runcrate's free_tier_card_required or github_link_required, CoArena's terms not accepted. Kept
// in the database, against a hash of the key (never the key), so every instance stops offering
// that provider from it. For a day (REFUSAL_HOLD_MS), not the life of the key (Task 2b): the owner
// may fix the account — link GitHub, add a card, accept the terms — and keep the key, and an
// administrator may ask again sooner (`clearKeyRefused`). Logged once each time it is marked: the
// administrators read why there and on the Free allowances page, with no key text.
const REFUSED_SETTING = 'deployment_key_refused';
export const REFUSAL_HOLD_MS = 24 * 3_600_000;
// The provider's code as a reason a person reads: what the account must do.
const WHY_OF = { free_tier_card_required: 'card', github_link_required: 'github', model_api_terms_required: 'terms' };
const whyOf = (reason) => WHY_OF[reason] || (['card', 'github', 'terms'].includes(reason) ? reason : 'other');
// Until when a mark holds: its own `until`, or a day from when it was made (marks older than 2b had none).
const heldUntil = (mark) => Date.parse(String(mark?.until ?? '')) || Date.parse(String(mark?.at ?? '')) + REFUSAL_HOLD_MS;

async function keyRefused(provider, key) {
  try {
    const mark = (await getStore().getSetting(REFUSED_SETTING))?.[provider];
    return mark?.hash === keyHash(key) && heldUntil(mark) > Date.now();
  } catch {
    return false;
  }
}

export async function markKeyRefused(provider, key, reason) {
  try {
    const store = getStore();
    const held = (await store.getSetting(REFUSED_SETTING)) || {};
    const mark = held?.[provider];
    if (mark?.hash === keyHash(key) && heldUntil(mark) > Date.now()) return;
    const at = new Date();
    await store.setSetting(REFUSED_SETTING, { ...held, [provider]: { hash: keyHash(key), reason: String(reason).slice(0, 60), at: at.toISOString(), until: new Date(at.getTime() + REFUSAL_HOLD_MS).toISOString() } });
    log.warn('the deployment key was refused for free models by its provider; it is not offered for them for a day', { provider, reason: String(reason).slice(0, 60) });
  } catch (err) {
    if (!noDatabase(err)) log.warn('free tier: a refused deployment key was not noted', { provider, error: String(err?.message || err).slice(0, 160) });
  }
}

// The refusals in force, for the administrators: only those of each provider's key as it is set
// now (a mark of a key since replaced is no news), never any key text.
export async function deploymentRefusals(env = process.env) {
  try {
    const held = (await getStore().getSetting(REFUSED_SETTING)) || {};
    return Object.entries(held)
      .filter(([provider, mark]) => {
        const key = env[providerEntry(provider)?.envKey ?? ''];
        return !!key && mark?.hash === keyHash(key) && heldUntil(mark) > Date.now();
      })
      .map(([provider, mark]) => ({ provider, reason: String(mark.reason || ''), why: whyOf(mark.reason), at: String(mark.at || ''), until: new Date(heldUntil(mark)).toISOString() }));
  } catch (err) {
    if (!noDatabase(err)) log.warn('free tier: the refused deployment keys were not read', { error: String(err?.message || err).slice(0, 160) });
    return [];
  }
}

// "Check again now": the next turn asks the provider at once. A refusal it repeats is marked again.
export async function clearKeyRefused(provider) {
  const store = getStore();
  const held = (await store.getSetting(REFUSED_SETTING)) || {};
  if (!held?.[provider]) return false;
  const { [provider]: _gone, ...rest } = held;
  await store.setSetting(REFUSED_SETTING, rest);
  return true;
}

// What this deployment has counted on a provider's deployment key, against each of its ceilings:
// the Usage page shows it to the accounts that ride that key, as counted here — never as the
// provider's own figure — and, on the allowance, that the provider said it is used up, which is
// its word and no count (`spentUntil`), and whether the date is its own (`spentStated`). Empty for
// a provider that is not counted, or with the ceilings off.
export async function providerCounts(provider, now = new Date()) {
  if (!freeTierOnly()) return [];
  const rows = [];
  const tiers = PROVIDER_TIERS[provider] || [];
  const spent = tiers.length ? await spentMark(provider, process.env[providerEntry(provider)?.envKey ?? '']) : null;
  for (const service of tiers) {
    // The count itself, not the ceiling less what is left of it: a ceiling set lower since then changes no count.
    const { bucket, ends } = bucketOf(service, now);
    const read = await Promise.all([getStore().readCounter(bucket), limitNow(TIERS[service], now)]).catch(() => null);
    if (!read) continue;
    rows.push({ service, per: TIERS[service].per, used: Number(read[0]) || 0, limit: read[1], resets: ends.toISOString(), ...saidSpent(service === tiers[tiers.length - 1] ? spent : null) });
  }
  return rows;
}

// The provider said its free allowance on the deployment key is spent, and until when: its own date
// (`stated`), or the boundary its entry names when it gave none. Kept apart from what was counted
// (review I-2): filling the count to its ceiling showed everybody a thousand
// requests "counted by Ephapse" that nobody made. Against a hash of the key, never the key, in the
// database, so no instance asks that key again before then, and another key is asked at once.
const SPENT_SETTING = 'deployment_key_spent';

const saidSpent = (mark) => ({ spentUntil: mark ? mark.until.toISOString() : null, spentStated: !!mark?.stated });

export async function spentMark(provider, key) {
  // With the ceilings off the key may be one that pays, and a spent free allowance stops nothing.
  if (!key || !freeTierOnly()) return null;
  try {
    const mark = (await getStore().getSetting(SPENT_SETTING))?.[provider];
    const until = Date.parse(String(mark?.until ?? ''));
    return mark?.hash === keyHash(key) && until > Date.now() ? { until: new Date(until), stated: mark.stated === true } : null;
  } catch {
    return null;
  }
}

// Forget that a provider's deployment key is spent: the next free turn asks it. Whether there was one.
export async function clearSpent(provider) {
  const store = getStore();
  const held = (await store.getSetting(SPENT_SETTING)) || {};
  if (!held?.[provider]) return false;
  const { [provider]: _gone, ...rest } = held;
  await store.setSetting(SPENT_SETTING, rest);
  return true;
}

// The deployment key out of its own spending limit, or of a budget (Task 2c): when it is next asked, for free models and paid ones
// apart. Against a hash of the key, in the database, so it is one ask an hour and not one for every account and instance.
const CAPPED_SETTING = 'deployment_key_capped';

export async function markKeyCapped(provider, key, { free, askAt }) {
  try {
    const store = getStore();
    const held = (await store.getSetting(CAPPED_SETTING)) || {};
    const mark = held?.[provider]?.hash === keyHash(key) ? held[provider] : { hash: keyHash(key) };
    await store.setSetting(CAPPED_SETTING, { ...held, [provider]: { ...mark, [free ? 'free' : 'paid']: new Date(askAt).toISOString() } });
  } catch (err) {
    if (!noDatabase(err)) log.warn('free tier: a capped deployment key was not noted', { provider, error: String(err?.message || err).slice(0, 160) });
  }
}

export async function keyCapped(provider, key, { free }) {
  try {
    const mark = (await getStore().getSetting(CAPPED_SETTING))?.[provider];
    return mark?.hash === keyHash(key) && Date.parse(String(mark[free ? 'free' : 'paid'] ?? '')) > Date.now();
  } catch {
    return false;
  }
}

// Whether the mark now holds the key back for everyone.
export async function providerSpent(provider, { key, until, stated = false }) {
  if (!PROVIDER_TIERS[provider] || !key) return false;
  const store = getStore();
  const held = (await store.getSetting(SPENT_SETTING)) || {};
  await store.setSetting(SPENT_SETTING, { ...held, [provider]: { hash: keyHash(key), until: new Date(until).toISOString(), stated, at: new Date().toISOString() } });
  return freeTierOnly();
}

/**
 * Whether this account may still use a metered engine this month — its share of the pooled
 * allowances (server/freeShares.js). It does not look at the pool: a metered engine with nothing
 * left stands aside on its own (`take` says no) and a free one answers, and those calls are
 * unpaid by construction and never reach the paid key (spec A), so nothing is billed either way.
 */
export async function mayMeter(userId, now = new Date()) {
  if (!freeTierOnly() || !userId) return true;
  try {
    const { share, used } = await searchShareOf(userId, now);
    return used < share;
  } catch {
    return true;
  }
}

/** One metered search counted against this account's share for the month. */
export async function countMetered(userId, now = new Date()) {
  if (!userId) return;
  try {
    const { bucket, ends } = searchBucket(userId, now);
    // Its first counts of the month: the day it joined fixes a newcomer's share for the days that are left.
    // Written again until it holds (a write that failed leaves the whole share, never a smaller one).
    if ((await getStore().addToCounter(bucket, 1, ends)) <= 3) await noteArrival('search', userId, now);
  } catch {
    /* a share that cannot be counted is not worth failing a search over */
  }
}

/**
 * Exa's price for one search, in thousandths of a dollar (exa.ai/pricing,
 * 2026-11-02): the search by type, a dollar per thousand pages for each kind
 * of content asked for, and a dollar per thousand results past ten. Used
 * before a call to see whether it fits, and after when Exa does not say.
 */
const EXA_SEARCH_MILLS = { lite: 4, instant: 4, fast: 7, auto: 7, deep: 12, 'deep-reasoning': 15 };
export function exaMills(type, results, contentKinds = 1) {
  const n = Math.max(0, Number(results) || 0);
  return (EXA_SEARCH_MILLS[type] ?? 15) + n * contentKinds + Math.max(0, n - 10);
}

/** What Exa says a call cost, in thousandths of a dollar — or the estimate when it does not say. */
export const exaSpent = (json, estimate) => {
  const total = Number(json?.costDollars?.total);
  // Rounded up, but not by the float's own dust: 0.021 × 1000 is 21.000000000000004.
  return Number.isFinite(total) && total > 0 ? Math.ceil(total * 1000 - 1e-6) : estimate;
};

/**
 * Each service's use this period, for the administrators' view — summed over its keys
 * where it has several — and `pool`: every pooled service's keys, by hint (keyPool.js).
 */
export async function freeTierReport(now = new Date()) {
  const rows = [];
  for (const service of FREE_SERVICES) {
    const tier = TIERS[service];
    const { ends } = bucketOf(service, now);
    let used = null;
    let limit = defaultLimit(service);
    if (tier.pooled) {
      const sum = await capacityOf(service, now).catch(() => null);
      used = sum?.used ?? null;
      limit = sum?.limit ?? limit;
    } else {
      used = await getStore().readCounter(bucketOf(service, now).bucket).catch(() => null);
      limit = await limitNow(tier, now).catch(() => limit);
    }
    rows.push({ service, per: tier.per, limit, used, resets: ends.toISOString() });
  }
  // What a provider itself said is used up on the deployment's key, in its own name and beside the count.
  for (const [provider, tiers] of Object.entries(PROVIDER_TIERS)) {
    const row = rows.find((one) => one.service === tiers[tiers.length - 1]);
    const mark = await spentMark(provider, process.env[providerEntry(provider).envKey]);
    if (row) Object.assign(row, { provider: providerEntry(provider).label, ...saidSpent(mark) });
  }
  const pool = await poolReport(now).catch((err) => {
    if (!noDatabase(err)) log.warn('free tier: the keys could not be listed', { error: String(err?.message || err).slice(0, 160) });
    return [];
  });
  return { enforced: freeTierOnly(), shares: await monthShares({ now }).catch(() => null), services: rows, pool };
}

/** The setting holding the months a pooled service ran past four fifths of its summed capacity. */
const HIGH_MONTHS = 'pool_high_months';
/** How many months are kept (the hint needs two). */
const HIGH_KEEP = 3;

/**
 * Whether Tavily's Project plan is worth buying (owner, 2026-11-12): true once this month and
 * the month before both ran past 80% of the summed capacity of its keys. The month is written
 * when first seen past it, never twice; the last three are kept. Called for the administrators'
 * page, from the report it has just built.
 *
 * @param {{ services?: Array<{ service: string, used: number|null, limit: number|null }> }} report
 * @param {Date} [now]
 * @returns {Promise<boolean>}
 */
export async function tavilyHint(report, now = new Date()) {
  const row = (report?.services || []).find((one) => one.service === 'tavily');
  const month = now.toISOString().slice(0, 7);
  const before = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  try {
    const store = getStore();
    const saved = await store.getSetting(HIGH_MONTHS);
    const months = Array.isArray(saved?.tavily) ? saved.tavily.map(String) : [];
    if (row && Number(row.limit) > 0 && Number(row.used) > Number(row.limit) * 0.8 && !months.includes(month)) {
      months.push(month);
      months.sort();
      await store.setSetting(HIGH_MONTHS, { ...(saved && typeof saved === 'object' ? saved : {}), tavily: months.slice(-HIGH_KEEP) });
    }
    return months.includes(month) && months.includes(before);
  } catch (err) {
    if (!noDatabase(err)) log.warn('free tier: the busy months were not read', { error: String(err?.message || err).slice(0, 160) });
    return false;
  }
}

// ── guests (1.36.0, Task 7; server/guests.js) ───────────────────────────
// What somebody trying Ephapse without an account may use (owner, 2026-12-01: "mỗi khách chỉ có 1 lượt gửi chat cố định
// thôi và nếu tiếp tục thì bắt họ phải đăng kí"): one message in all, then sign up; no more than 40 a day from one address
// (a household or a classroom shares one); and all guests together no more than a fifth of the deployment's free
// capacity a day, so signed-up accounts keep the rest. Counted once for every instance, in the database, the days by UTC.
// A message is a turn asked for (POST /api/chats/:id/run): one past a limit is refused before it is kept.
export const GUEST_LIMITS = Object.freeze({ perGuest: 1, perIpDay: 40, allGuestsShare: 0.2 });
// How long a guest's own count is kept: past the 7 days a guest is kept after its last message, so it outlives the guest.
const GUEST_COUNT_MS = 15 * 24 * 3_600_000;

// Whether the deployment's shared OpenRouter key has ever bought credit, as last read for the administrators
// (usageReport.js `deploymentFigures`, the Free allowances page; app.js "Check again now"): kept in the database against a
// hash of the key, never the key, so no instance asks OpenRouter anything for a guest's message. null where it was never
// read, or was read of another key than the one set now.
const OPENROUTER_STATUS = 'shared_openrouter_status';
/** @param {string} key  the deployment's OpenRouter key, as read @param {boolean} paid  whether it has bought credit */
export async function noteSharedOpenRouterPaid(key, paid) {
  if (!key || typeof paid !== 'boolean') return;
  await getStore()
    .setSetting(OPENROUTER_STATUS, { hash: keyHash(key), paid, at: new Date().toISOString() })
    .catch((err) => {
      if (!noDatabase(err)) log.warn('free tier: the shared key\'s status was not kept', { error: String(err?.message || err).slice(0, 160) });
    });
}
/** @returns {Promise<boolean | null>} */
export async function sharedOpenRouterPaid(env = process.env) {
  const key = env[providerEntry('openrouter').envKey];
  if (!key) return null;
  const held = await getStore().getSetting(OPENROUTER_STATUS).catch(() => null);
  return held?.hash === keyHash(key) && typeof held.paid === 'boolean' ? held.paid : null;
}

// The deployment's free capacity for model requests in a day, which the all-guests limit is a share of (owner,
// 2026-12-01: "IP + tổng khách"): FREE_MODEL_DAILY where the owner says it; else what the shared OpenRouter key's own
// account allows its free models, the provider Auto runs on (its docs: 50 a day before any credit is bought, 1,000 once
// it has), by the status kept above; 50 where that is not known. Low when unsure: a figure too high would let guests take
// more than their share, one too low only turns them away sooner. In requests, against a count of guests' messages: a
// guest's turn with steps is several requests, so the share is a ceiling on messages, not an exact fifth of requests.
export async function freeModelDaily(env = process.env) {
  const set = numIn(env, 'FREE_MODEL_DAILY', null);
  if (set !== null) return set;
  return (await sharedOpenRouterPaid(env)) === true ? 1_000 : 50;
}
export const allGuestsDaily = async (env = process.env) => Math.max(0, Math.floor(GUEST_LIMITS.allGuestsShare * (await freeModelDaily(env)) + 1e-9));

// The buckets: one guest's, for as long as it is kept, and the day's: one address's (a keyed hash, never the address:
// ratelimit.js `addressHash`), every guest's, and the refusals the administrators are shown, each ending with its day.
const guestBuckets = (userId, address, now) => {
  const { key, ends } = periodOf('day', now);
  return {
    ends,
    userEnds: new Date(now.getTime() + GUEST_COUNT_MS),
    user: `guestmsg:user:${userId}`,
    ip: `guestmsg:ip:${address}:${key}`,
    all: `guestmsg:all:${key}`,
    refused: (kind) => `guestmsg:refused:${kind}:${key}`,
  };
};
const CAP_NAMES = { user: 'guest', ip: 'ip', all: 'all' };

// Count one guest message against all three limits before the turn runs, in one upsert each, and take back what was
// counted when one of them is over (as `take` does), so two at once at a limit cannot both pass. `ok: false` names the
// limit (`guest`: its one message had; `ip`, `all`), or `unread` when the count could not be kept: a guest is refused
// then, never let through uncounted. `giveBack` takes the message back, from all three, for a turn that did not start or
// that got no answer (app.js).
/** @param {{ userId: string, address: string, now?: Date }} who @returns {Promise<{ ok: true, giveBack: () => Promise<void> } | { ok: false, cap: string }>} */
export async function takeGuestMessage({ userId, address, now = new Date() }) {
  const buckets = guestBuckets(userId, address, now);
  const limits = { user: GUEST_LIMITS.perGuest, ip: GUEST_LIMITS.perIpDay, all: await allGuestsDaily() };
  const store = getStore();
  /** @type {[string, Date][]} */
  const taken = [];
  const back = async () => {
    for (const [bucket, ends] of taken.splice(0)) await store.addToCounter(bucket, -1, ends).catch(() => {});
  };
  try {
    for (const name of /** @type {const} */ (['user', 'ip', 'all'])) {
      const ends = name === 'user' ? buckets.userEnds : buckets.ends;
      const total = await store.addToCounter(buckets[name], 1, ends);
      taken.push([buckets[name], ends]);
      if (total > limits[name]) {
        await back();
        await noteGuestRefusal('cap', now);
        return { ok: false, cap: CAP_NAMES[name] };
      }
    }
  } catch (err) {
    await back();
    log.warn('guests: the day\'s count could not be kept, so the message was refused', { error: String(err?.message || err).slice(0, 160) });
    return { ok: false, cap: 'unread' };
  }
  return { ok: true, giveBack: back };
}

// Whether a guest has room for one more message, read and not counted: for a message about to be kept, so one past a
// limit is refused before it is. `used` and `left` are the guest's own, of its one message.
/** @param {{ userId: string, address?: string | null, now?: Date }} who */
export async function guestRoom({ userId, address = null, now = new Date() }) {
  const buckets = guestBuckets(userId, address, now);
  let counts;
  try {
    counts = await getStore().readCounters([buckets.user, ...(address ? [buckets.ip] : []), buckets.all]);
  } catch (err) {
    log.warn('guests: the day\'s count could not be read', { error: String(err?.message || err).slice(0, 160) });
    return { ok: false, cap: 'unread', used: 0, left: 0 };
  }
  const used = counts.get(buckets.user) || 0;
  const left = Math.max(0, GUEST_LIMITS.perGuest - used);
  if (used >= GUEST_LIMITS.perGuest) return { ok: false, cap: 'guest', used, left };
  if (address && (counts.get(buckets.ip) || 0) >= GUEST_LIMITS.perIpDay) return { ok: false, cap: 'ip', used, left };
  if ((counts.get(buckets.all) || 0) >= (await allGuestsDaily())) return { ok: false, cap: 'all', used, left };
  return { ok: true, used, left };
}

// Whether an address has used its day: no new guest is made from it.
export async function guestAddressSpent(address, now = new Date()) {
  const buckets = guestBuckets('', address, now);
  return (await getStore().readCounter(buckets.ip).catch(() => 0)) >= GUEST_LIMITS.perIpDay;
}

// A guest turned away, by Turnstile (`turnstile`) or by a limit (`cap`): counted for the administrators' page.
export async function noteGuestRefusal(kind, now = new Date()) {
  const buckets = guestBuckets('', '', now);
  await getStore()
    .addToCounter(buckets.refused(kind === 'turnstile' ? 'turnstile' : 'cap'), 1, buckets.ends)
    .catch(() => {});
}

// The day so far, for the administrators: guests' messages, guests turned away, and the all-guests limit it is held to.
export async function guestDay(now = new Date()) {
  const buckets = guestBuckets('', '', now);
  const names = [buckets.all, buckets.refused('turnstile'), buckets.refused('cap')];
  const counts = await getStore().readCounters(names).catch(() => new Map());
  return {
    messages: counts.get(names[0]) || 0,
    refusedTurnstile: counts.get(names[1]) || 0,
    refusedCap: counts.get(names[2]) || 0,
    limit: await allGuestsDaily(),
    capacity: await freeModelDaily(),
  };
}

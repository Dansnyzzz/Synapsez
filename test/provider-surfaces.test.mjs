/**
 * Every surface, every provider (1.36.0, Task 2b).
 *
 * The owner, 2026-11-23: no place that lists providers may leave one out — Usage, choosing a
 * model, suggestions, pictures, the boot warning, log redaction, the key guide, both languages —
 * and every figure says whose it is. So this walks every provider in the server's table
 * (registry.js OPENAI_COMPATIBLE) and every one the browser knows (provider-facts.js), and fails
 * when a surface misses one. The next provider added without a surface fails here, by name.
 *
 * No request reaches the network: anything asked outside a stand-in fails the run.
 *
 *   node test/provider-surfaces.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTemp } from './lib/tmp.mjs';
import { fakeOpenAI, serve } from './helpers/fakeOpenAI.mjs';

process.env.ENCRYPTION_KEY ||= 'provider-surfaces-test-encryption-key';
process.env.SESSION_SECRET ||= 'provider-surfaces-test-session-secret';
process.env.KEY_CHECKS = 'off';
process.env.DATA_DIR = path.join(os.tmpdir(), `ai-remote-provider-surfaces-${process.pid}`);
for (const name of ['DATABASE_URL', 'POSTGRES_URL', 'FREE_TIER_ONLY', 'ALLOW_SIGNUP', 'DEFAULT_MONTHLY_TOKEN_LIMIT', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY', 'OPENROUTER_API_KEY', 'ORCAROUTER_API_KEY', 'RUNCRATE_API_KEY', 'COARENA_API_KEY', 'RUNCRATE_FREE_WEEKLY', 'COARENA_FREE_DAILY', 'COARENA_FREE_MINUTE']) delete process.env[name];
removeTemp(process.env.DATA_DIR);

const offline = [];
globalThis.fetch = async (input) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  offline.push(url);
  throw new Error(`No network in this suite: ${url}`);
};

let failures = 0;
let passed = 0;
const section = (name) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (pass) passed += 1;
  else failures += 1;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// What is not there yet is a miss to list, not a crash.
const load = (file) => import(file).catch(() => ({}));

const registry = await import('../server/providers/registry.js');
const { PROVIDER_FACTS } = await import('../public/js/provider-facts.js');
const { PROVIDERS } = await import('../server/providers/catalog.js');
const TABLE = registry.openAiCompatibleIds();
const ENTRY = (id) => registry.providerEntry(id);
const FACT = (id) => PROVIDER_FACTS.find((fact) => fact.id === id);
// Every provider either side knows, and the three with adapters of their own.
const EVERY = [...new Set([...TABLE, ...PROVIDER_FACTS.map((fact) => fact.id)])];
const ALL = [...new Set([...EVERY, ...Object.keys(PROVIDERS)])];

const { initStore, getStore } = await import('../server/store/index.js');
const store = await initStore();
const { setApiKey, providerStatus, getPrefs } = await import('../server/settings.js');
const { en } = await import('../public/js/locales/en.js');
const { vi } = await import('../public/js/locales/vi.js');

const { LEGAL } = await import('../server/legal.js');
// An agreement on record, as sign-up and the banner keep one (app.js): to `notice`, with the terms and usage policy as now.
const agree = (id, notice) => store.recordAudit(id, { kind: 'consent_given', detail: { notice, terms: LEGAL.terms, usage: LEGAL.usage } });
let users = 0;
// Each account here agreed to the documents as they are now, as one made by signing up has. `agreed` names an older notice,
// or null for none on record: until an account agrees to privacy-2026-12-03, nothing of CoArena's is chosen for it (the
// owner, 2026-12-03, "Chờ đồng ý trang mới").
const newUser = async (keys = {}, { agreed = LEGAL.notice } = {}) => {
  users += 1;
  const id = `u-surfaces-${users}`;
  const user = { id, email: `${id}@example.com`, name: 'Surfaces', passwordHash: 'x', role: 'user' };
  await store.createUser(user);
  if (agreed) await agree(id, agreed);
  for (const [provider, key] of Object.entries(keys)) await setApiKey(id, provider, key);
  return { ...user, monthly_token_limit: null };
};
// An account the deployment's model keys are spent for: guests, administrators and paid plans (Task 5b); an administrator here.
// Every check of what an account riding the deployment's key sees is made with one: an ordinary account never rides it.
const newRider = async (keys = {}) => {
  const user = await newUser(keys);
  await store.setUserRole(user.id, 'admin');
  return { ...user, role: 'admin' };
};
// In the shapes measured live on 2026-11-23; none of them is a key.
const KEYS = { runcrate: `rc_live_${'Ab3dE6gH9k'.repeat(6)}Ab3d`, coarena: `coa_${'Pq7rS2tU5v'.repeat(3)}Pq`, openrouter: `sk-or-v1-${'a1'.repeat(32)}`, orcarouter: `sk-orca-${'Ab3dE6gH9k'.repeat(4)}Ab3` };

// ── what each provider answers about a key, as it answered live on 2026-11-23 and 24, with other values ──
const DAY = 86_400_000;
const tomorrow = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1));
const LIVE = {
  'https://openrouter.ai/api/v1/key': { data: { label: 'sk-or-v1-…', usage: 1.5, usage_daily: 0.1, usage_weekly: 0.4, usage_monthly: 1.2, limit: 10, limit_remaining: 8.5, limit_reset: 'monthly', is_free_tier: false, free_model_daily_requests: { limit: 1000, used: 12, remaining: 988 } } },
  'https://api.orcarouter.ai/v1/dashboard/billing/subscription': { hard_limit_usd: 6 },
  'https://api.orcarouter.ai/v1/tools/balance': { data: { wallet_usd: 20, spendable_usd: 5.83 } },
  'https://api.orcarouter.ai/v1/dashboard/billing/usage': { total_usage: 16.9 },
  'https://api.orcarouter.ai/metrics/workspace': 'orca_workspace_requests_total_window{workspace="w"} 390\norca_workspace_error_rate{workspace="w"} 0.0026\norca_workspace_model_requests{model="deepseek/x"} 390\norca_workspace_model_tokens{model="deepseek/x"} 16100000\norca_workspace_model_spend_quota{model="deepseek/x"} 85000\n',
  // As its key address answered on 2026-11-24, nulls and all.
  'https://api.runcrate.ai/v1/auth/key': { data: { label: 'ephapse', usage: 0, limit: null, limit_remaining: null, is_provisioning_key: false, is_free_tier: false, rate_limit: { requests: null, interval: '1m' } }, credits: { balance: 0, currency: 'USD' } },
  'https://www.runcrate.ai/api/v1/billing/balance': { data: { creditsBalance: 3.25, activeUsageCost: 0, floating_balance_usd: 3.25, burn_usd_per_hour: 0, runway_hours: null } },
  'https://www.runcrate.ai/api/v1/billing/usage': { data: { total_requests: 41, total_prompt_tokens: 90_000, total_completion_tokens: 12_000, total_tokens: 102_000, total_cost: 0.42 } },
  'https://coarena.ai/api/v1/key': {
    data: {
      label: 'ephapse',
      scopes: ['inference'],
      expires_at: Date.UTC(2027, 1, 20, 8),
      is_free_tier: true,
      credits: null,
      limits: { requests_per_minute_key: 12, requests_per_minute_account: 8, requests_per_minute_model: 10, usd_per_day: 1, requests_per_day: null, concurrency: 2, max_output_tokens: 32_000 },
      usage_today: { requests: 6, input_tokens: 9_000, output_tokens: 900, cost_usd: 0.25, used_usd: 0.25, held_usd: 0.05, resets_at: tomorrow.getTime(), refused: { rate: 3, concurrency: 1, quota: 0, shared: 0 } },
      switches: { api: 'on', models_off: ['glm-5-3-flash', 'kimi-k3'] },
    },
  },
};
// The same address for a key that has a limit of its own and has spent: the figures the pages are read by.
const NUMBERS = {
  'https://api.runcrate.ai/v1/auth/key': { data: { label: 'ephapse', usage: 0.42, limit: 5, limit_remaining: 4.58, is_provisioning_key: false, is_free_tier: false, rate_limit: { requests: 20, interval: '1m' } }, credits: { balance: 3.25, currency: 'USD' } },
};
const asked = [];
// A provider's answers; `over` replaces some (a status, or a body), and anything else is refused.
const answering = (over = {}) => measured({ ...NUMBERS, ...over });
// The same, with nothing but what was measured.
const measured = (over = {}) => async (url, init = {}) => {
  const at = String(url);
  asked.push({ url: at, auth: new Headers(init.headers).get('authorization') });
  const body = Object.hasOwn(over, at) ? over[at] : LIVE[at];
  if (typeof body === 'function') return body();
  if (typeof body === 'number') return new Response('{"error":{"code":"refused"}}', { status: body, headers: { 'content-type': 'application/json' } });
  if (body === undefined) return new Response('', { status: 404 });
  if (typeof body === 'string') return new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
};

// The Usage page, and the administrators' rows, drawn as the browser draws them.
const speak = async (language) => {
  const { setLanguage } = await import('../public/js/i18n.js');
  globalThis.document = /** @type {any} */ ({ addEventListener() {}, visibilityState: 'visible', documentElement: { lang: 'en', setAttribute() {} }, querySelectorAll: () => [], activeElement: null });
  try {
    setLanguage(language);
  } catch { /* the page's own lang attribute is not here */ }
};
const hush = async () => {
  await speak('en');
  delete globalThis.document;
};
const drawPage = async (report, scope = 'all', { language = 'en', status = {} } = {}) => {
  await speak(language);
  const handlers = {};
  const host = /** @type {any} */ ({ innerHTML: '', offsetParent: {}, addEventListener: (type, fn) => (handlers[type] ||= []).push(fn), querySelector: () => null, querySelectorAll: () => [] });
  const real = globalThis.setInterval;
  globalThis.setInterval = /** @type {any} */ (() => 0);
  const page = panel.createUsagePanel(host, { load: async () => report, sessions: async () => ({ sessions: [] }), signOut: async () => {}, providers: () => status, meta: () => Object.fromEntries(PROVIDER_FACTS.map((fact) => [fact.id, { label: fact.label }])), user: () => ({}) });
  globalThis.setInterval = real;
  await page.load();
  if (scope !== 'all') for (const fn of handlers.click) await fn({ target: { closest: () => ({ dataset: { scope }, hasAttribute: () => false }) } });
  return host.innerHTML;
};

section('the suite itself: a sample key for every provider, and an answer of each that reports');
for (const id of EVERY) check(`${id}: a sample key of its shape is here to test with`, !!KEYS[id] && !!FACT(id)?.keyShape?.test(KEYS[id]), KEYS[id] ? '' : 'add one to KEYS');

const usage = await import('../server/usageReport.js');
const math = await import('../public/js/usage-math.js');
const panel = await import('../public/js/usage-panel.js');
// Those whose figures a key can be asked for; one that declares it reports nothing is held only to its console link.
const READERS = TABLE.filter((id) => usage.USAGE_SOURCES?.[id]?.reportsNothing !== true);

section('Usage: a console link from the facts, and a reader or a declared silence, for every provider');
{
  for (const id of EVERY) {
    const fact = FACT(id);
    check(`${id}: the page's console link is its facts' own`, !!panel.CONSOLE[id] && panel.CONSOLE[id] === (fact?.usage || fact?.console), `${panel.CONSOLE[id] || '(none)'} / ${fact?.usage || fact?.console}`);
  }
  for (const id of ALL) check(`${id}: has a console link`, /^https:\/\/\S+$/.test(panel.CONSOLE[id] || ''), panel.CONSOLE[id] || '(none)');
  const typed = EVERY.filter((id) => new RegExp(`\\b${id}:\\s*'https`).test(read('public/js/usage-panel.js')));
  check('  and none of the table\'s is typed by hand in the page', typed.length === 0, typed.join());

  const sources = usage.USAGE_SOURCES || {};
  for (const id of ALL) check(`${id}: its own key's figures are read live, or it is declared to report nothing`, typeof sources[id]?.read === 'function' || sources[id]?.reportsNothing === true, JSON.stringify(sources[id] ?? null));
  check('  the table\'s four are read; the three with adapters of their own say they report nothing', ['openrouter', 'orcarouter', 'runcrate', 'coarena'].every((id) => typeof sources[id]?.read === 'function') && ['google', 'anthropic', 'openai'].every((id) => sources[id]?.reportsNothing === true));

  // Behaviour, not only the declaration: an account with a key of each.
  const user = await newUser(KEYS);
  const report = await usage.usageReport(user, { fetchImpl: answering() });
  for (const id of READERS) {
    const row = report.live?.[id]?.[0];
    check(`${id}: the report carries its live figures`, row?.ok === true, JSON.stringify(row ?? null).slice(0, 120));
    const rows = math.knownLimits(report, id);
    check(`${id}:   which the page turns into limit rows of its own`, rows.length > 0 && rows.every((limit) => limit.provider === id && limit.limit > 0), JSON.stringify(rows.map((limit) => limit.id)));
  }
  const { PROVIDER_TIERS } = await load('../server/freeTier.js');
  for (const id of TABLE) {
    const counted = (PROVIDER_TIERS?.[id] || []).length > 0;
    if (!counted) continue;
    const rows = math.knownLimits({ deployment: { [id]: [{ service: id, per: 'day', used: 3, limit: 100, resets: tomorrow.toISOString() }] } }, id);
    check(`${id}: the calls counted on the deployment's key are limit rows too, marked as counted here`, rows.length === 1 && rows[0].counted === true && rows[0].used === 3 && rows[0].limit === 100, JSON.stringify(rows));
  }
  check('  the providers counted on the deployment\'s key are known', !!PROVIDER_TIERS && Object.keys(PROVIDER_TIERS).length > 0, JSON.stringify(PROVIDER_TIERS ?? null));
}

section('Usage, live: a person\'s own keys, read from each provider, each figure saying whose it is');
{
  const uncached = (over) => answering(over);
  const user = await newUser(KEYS);
  asked.length = 0;
  const fetchImpl = uncached();
  const report = await usage.usageReport(user, { fetchImpl });
  const runcrate = report.live?.runcrate?.[0];
  check('Runcrate: the key\'s spend, limit and balance, from its key address', runcrate?.ok && runcrate.used === 0.42 && runcrate.limit === 5 && runcrate.left === 4.58 && runcrate.balance === 3.25 && runcrate.perMinute === 20, JSON.stringify(runcrate));
  check('  and the workspace\'s totals, from its two documented billing addresses', runcrate?.workspace?.balance === 3.25 && runcrate.workspace.requests === 41 && runcrate.workspace.tokens === 102_000 && runcrate.workspace.spent === 0.42, JSON.stringify(runcrate?.workspace));
  const forRuncrate = asked.filter((one) => /runcrate/.test(one.url));
  check('  each asked once, on the person\'s own key', same(forRuncrate.map((one) => one.url).sort(), ['https://api.runcrate.ai/v1/auth/key', 'https://www.runcrate.ai/api/v1/billing/balance', 'https://www.runcrate.ai/api/v1/billing/usage']) && forRuncrate.every((one) => one.auth === `Bearer ${KEYS.runcrate}`), JSON.stringify(forRuncrate.map((one) => one.url)));
  const coarena = report.live?.coarena?.[0];
  check('CoArena: today\'s spend out of its dollar, requests, held, at once, the reset and the key\'s end', coarena?.ok && coarena.usedUsd === 0.25 && coarena.usdPerDay === 1 && coarena.heldUsd === 0.05 && coarena.requestsToday === 6 && coarena.concurrent === 2 && coarena.resetsAt === tomorrow.getTime() && coarena.expiresAt === Date.UTC(2027, 1, 20, 8), JSON.stringify(coarena));
  check('  the minute\'s limit is the smallest of the three it states, its models off and its refusals by kind', coarena?.perMinute === 8 && same(coarena.modelsOff, ['glm-5-3-flash', 'kimi-k3']) && same(coarena.refused, { rate: 3, concurrency: 1, quota: 0, shared: 0 }), JSON.stringify([coarena?.perMinute, coarena?.refused]));
  check('  asked only at its key address, with a GET: never the address that asks for more', same(asked.filter((one) => /coarena/.test(one.url)).map((one) => one.url), ['https://coarena.ai/api/v1/key']));
  check('no key, whole or in part, is in the report', Object.values(KEYS).every((key) => !JSON.stringify(report).includes(key) && !JSON.stringify(report).includes(key.slice(-12))));

  asked.length = 0;
  await Promise.all([usage.usageReport(user, { fetchImpl }), usage.usageReport(user, { fetchImpl })]);
  check('asked again within seconds, the same answer is shared: no new request', asked.length === 0, asked.map((one) => one.url).join());
  check('  and the page asks again every minute while it is open', /const LIVE_EVERY_MS = 60_000;/.test(read('public/js/usage-panel.js')) && /if \(view\.report && visible\(\) && stale\(\)\) load\(\);/.test(read('public/js/usage-panel.js')));

  // Every way an address can fail, and nothing thrown.
  const others = { runcrate: { key: 'https://api.runcrate.ai/v1/auth/key' }, coarena: { key: 'https://coarena.ai/api/v1/key' } };
  for (const id of Object.keys(others)) {
    const person = await newUser({ [id]: KEYS[id] });
    const rejected = await usage.usageReport(person, { fetchImpl: uncached({ [others[id].key]: 401 }) });
    check(`${id}: a key it refuses is said to be refused`, same(rejected.live?.[id]?.[0], { index: 0, ok: false, reason: 'rejected' }), JSON.stringify(rejected.live?.[id]?.[0]));
    const down = await usage.usageReport(person, { fetchImpl: uncached({ [others[id].key]: 503 }) });
    const thrown = await usage.usageReport(person, { fetchImpl: async () => { throw new Error('offline'); } });
    const odd = await usage.usageReport(person, { fetchImpl: uncached({ [others[id].key]: {} }) });
    check(`${id}:   one it does not answer, or cannot be reached, is unread — and nothing throws`, down.live?.[id]?.[0]?.reason === 'unavailable' && thrown.live?.[id]?.[0]?.reason === 'unavailable', JSON.stringify([down.live?.[id]?.[0], thrown.live?.[id]?.[0]]));
    check(`${id}:   an answer with nothing in it shows nothing: no zero is made up`, odd.live?.[id]?.[0]?.ok === true && (odd.live[id][0].used ?? null) === null && (odd.live[id][0].usedUsd ?? null) === null && math.knownLimits(odd, id).length === 0, JSON.stringify(odd.live?.[id]?.[0]));
  }
  const billingDown = await usage.usageReport(await newUser({ runcrate: KEYS.runcrate }), { fetchImpl: uncached({ 'https://www.runcrate.ai/api/v1/billing/balance': 500, 'https://www.runcrate.ai/api/v1/billing/usage': 404 }) });
  check('Runcrate\'s billing addresses down: the key\'s own figures stand, and the workspace\'s are left out', billingDown.live?.runcrate?.[0]?.used === 0.42 && billingDown.live.runcrate[0].workspace?.balance === null && billingDown.live.runcrate[0].workspace?.requests === null, JSON.stringify(billingDown.live?.runcrate?.[0]));

  // Own keys only: the deployment's are counted here, and never asked about for an account.
  process.env.RUNCRATE_API_KEY = `rc_live_${'Dz9eP4lO2y'.repeat(6)}Dz9e`;
  process.env.COARENA_API_KEY = `coa_${'Dz9eP4lO2y'.repeat(3)}Dz`;
  process.env.COARENA_FREE_MINUTE = '1000';
  const { takeProviderCall, PROVIDER_TIERS } = await load('../server/freeTier.js');
  for (const id of ['runcrate', 'runcrate', 'runcrate', 'coarena', 'coarena']) await (await takeProviderCall(id)).release?.();
  const rider = await newRider();
  asked.length = 0;
  const riding = await usage.usageReport(rider, { fetchImpl: uncached() });
  check('an account on the deployment\'s keys: no provider is asked about them', asked.length === 0 && same(riding.live?.runcrate, []) && same(riding.live?.coarena, []), asked.map((one) => one.url).join());
  check('  it sees the calls counted here against each ceiling, with the period and when it turns', riding.deployment?.runcrate?.[0]?.used === 3 && riding.deployment.runcrate[0].limit === 1_000 && riding.deployment.runcrate[0].per === 'week' && riding.deployment?.coarena?.map((row) => row.per).join() === 'minute,day' && riding.deployment.coarena[1].used === 2, JSON.stringify(riding.deployment));
  process.env.COARENA_FREE_DAILY = '1';
  const lowered = (await usage.usageReport(rider, { fetchImpl: uncached() })).deployment?.coarena?.[1];
  delete process.env.COARENA_FREE_DAILY;
  check('    the count itself, whatever the ceiling is set to since', lowered?.used === 2 && lowered.limit === 1, JSON.stringify(lowered));
  // An account that may ride the deployment's keys, holding its own: its own keys are why it is not shown their count
  // (fix round 1). An ordinary account is not shown it whatever its keys, so it would prove nothing here.
  const ownToo = await usage.usageReport(await newRider(KEYS), { fetchImpl });
  check('  and an account with a key of its own is not shown the deployment\'s count', !ownToo.deployment?.runcrate && !ownToo.deployment?.coarena, JSON.stringify(ownToo.deployment));
  const rows = math.knownLimits(riding, 'coarena');
  check('  drawn as bars, marked as counted here, the minute\'s too on its own page', same(rows.map((row) => [row.kind, row.per, row.counted]), [['deploy', 'minute', true], ['deploy', 'day', true]]), JSON.stringify(rows));
  check('  and never warned about: everyone\'s use is not this account\'s', math.decisiveLimits(riding, 'coarena').length === 0 && math.decisiveLimits(riding, 'all').every((row) => row.kind !== 'deploy') && math.overviewLimits(riding).some((row) => row.kind === 'deploy' && row.per === 'week') && math.overviewLimits(riding).every((row) => row.per !== 'minute'));
  void PROVIDER_TIERS;
  delete process.env.RUNCRATE_API_KEY;
  delete process.env.COARENA_API_KEY;
  delete process.env.COARENA_FREE_MINUTE;

  // What is held by requests still open is spoken for: CoArena's used leaves it out (2026-11-24).
  const held = (used, kept) => ({ 'https://coarena.ai/api/v1/key': { data: { ...LIVE['https://coarena.ai/api/v1/key'].data, usage_today: { ...LIVE['https://coarena.ai/api/v1/key'].data.usage_today, used_usd: used, cost_usd: used, held_usd: kept } } } });
  const inUse = async (over) => (await usage.usageReport(await newUser({ coarena: KEYS.coarena }), { fetchImpl: answering(over) })).inUse.coarena;
  check('a day used and held to its dollar has no room, though the part used alone is under it', (await inUse(held(0.6, 0.4))) === null && (await inUse(held(0.6, 0.1))) === 0 && (await inUse(held(1, 0))) === null, JSON.stringify([await inUse(held(0.6, 0.4)), await inUse(held(0.6, 0.1))]));

  // CoArena's dollar is a bar of its own: not a request, and not part of a spending limit's total.
  const day = math.knownLimits(report, 'coarena').find((row) => row.kind === 'day');
  check('CoArena\'s day is a bar in dollars, from its own reset backwards', day?.used === 0.25 && day.limit === 1 && day.unit === 'usd' && day.to?.getTime() === tomorrow.getTime() && day.from?.getTime() === tomorrow.getTime() - DAY, JSON.stringify(day));
  const overview = math.overviewLimits(report);
  const caps = overview.find((row) => row.id === 'total:cap');
  check('  apart from the spending limits\' total, which Runcrate\'s key is in', overview.some((row) => row.id === 'day:coarena:0') && caps?.providers?.includes('runcrate') && !caps.providers.includes('coarena') && Math.abs(caps.limit - (10 + (16.9 / 100 + 5.83) + 5)) < 1e-9, JSON.stringify(caps));
  check('  Runcrate\'s key limit by what is left of it', math.knownLimits(report, 'runcrate').some((row) => row.kind === 'cap' && Math.abs(row.used - 0.42) < 1e-9 && row.limit === 5));

  // Runcrate says nothing of its free allowance, so what was sent this week is counted here.
  const { record } = await import('../server/usage.js');
  await store.upsertModels([
    { id: 'runcrate/Free-One', provider: 'runcrate', model: 'Free-One', family: 'other', label: 'Free One', context: 128_000, priceIn: 0.3, priceOut: 1.2, isFree: true },
    { id: 'runcrate/Paid-One', provider: 'runcrate', model: 'Paid-One', family: 'other', label: 'Paid One', context: 128_000, priceIn: 0.3, priceOut: 1.2, isFree: false },
  ]);
  for (const model of ['runcrate/Free-One', 'runcrate/Free-One', 'runcrate/Paid-One', 'coarena/gpt-6-luna']) await record(user.id, { chatId: null, model, usage: { input: 10, output: 5 }, costUsd: 0 });
  const after = await usage.usageReport(user, { fetchImpl });
  const monday = new Date(after.free?.runcrate?.from || 0);
  check('Runcrate\'s free requests this week, counted here from Monday 00:00 UTC, with no limit invented', after.free?.runcrate?.used === 2 && after.free.runcrate.limit === null && after.free.runcrate.per === 'week' && monday.getUTCDay() === 1 && monday.getUTCHours() === 0 && Date.parse(after.free.runcrate.to) - monday.getTime() === 7 * DAY, JSON.stringify(after.free?.runcrate));
  check('  while CoArena, which says its own, has none counted beside it', !after.free?.coarena);
  check('  and its requests and errors over four weeks, as counted here', after.detail?.runcrate?.models?.length === 2 && after.detail?.coarena?.models?.length === 1, JSON.stringify(Object.keys(after.detail || {})));

  // The page itself, drawn: what it says, and in both languages.
  const { setLanguage } = await import('../public/js/i18n.js');
  globalThis.document = /** @type {any} */ ({ addEventListener() {}, visibilityState: 'visible', documentElement: { lang: 'en', setAttribute() {} }, querySelectorAll: () => [], activeElement: null });
  const handlers = {};
  const host = /** @type {any} */ ({ innerHTML: '', offsetParent: {}, addEventListener: (type, fn) => (handlers[type] ||= []).push(fn), querySelector: () => null, querySelectorAll: () => [] });
  const status = await providerStatus(user.id);
  const draw = async (shown, scope, language) => {
    try {
      setLanguage(language);
    } catch { /* the page's own lang attribute is not here */ }
    const real = globalThis.setInterval;
    globalThis.setInterval = /** @type {any} */ (() => 0);
    const page = panel.createUsagePanel(host, { load: async () => shown, sessions: async () => ({ sessions: [] }), signOut: async () => {}, providers: () => status, meta: () => Object.fromEntries(PROVIDER_FACTS.map((fact) => [fact.id, { label: fact.label }])), user: () => user });
    globalThis.setInterval = real;
    await page.load();
    for (const fn of handlers.click.splice(0)) await fn({ target: { closest: () => ({ dataset: { scope }, hasAttribute: () => false }) } });
    return host.innerHTML;
  };
  const en1 = await draw(after, 'runcrate', 'en');
  check('Runcrate\'s page: its figures "as Runcrate reports it", the workspace\'s said to be every key\'s', /This key, as Runcrate reports it/.test(en1) && /The whole workspace, every key in it together, as Runcrate reports it:/.test(en1) && /\$3\.25/.test(en1) && /102K/.test(en1), en1.length);
  check('  its free requests as counted here, a line that Runcrate reports none, and its console', /Runcrate reports no figure for its free allowance\. Ephapse counted 2 free requests of yours this week/.test(en1) && en1.includes(`href="${FACT('runcrate').console}"`));
  check('  its key\'s limit is said to be its figure, and nothing is made up about when it resets', /Spending limit · Key 1/.test(en1) && !/Does not reset/.test(en1), (en1.match(/usage__limit-sub">[^<]*/g) || []).join(' | '));
  const en2 = await draw(after, 'coarena', 'en');
  check('CoArena\'s page: spend out of the dollar, requests, the minute, two at once, the reset, the key\'s end', /Today, as CoArena reports it/.test(en2) && /\$0\.25 of \$1\.00/.test(en2) && /Requests a minute<\/span><strong>8</.test(en2) && /Requests at once<\/span><strong>2</.test(en2) && /The day resets/.test(en2) && /This key runs out<\/span><strong>[^<]*2027</.test(en2), en2.length);
  check('  its refusals by kind, the models it has off, and whose the bar is', /Refused today: too many a minute: 3 · too many at once: 1/.test(en2) && /Models CoArena has turned off: glm-5-3-flash, kimi-k3/.test(en2) && /as CoArena reports it/.test(en2));
  const shared = await draw(riding, 'coarena', 'en');
  check('on the shared key: the bar says it is counted by Ephapse for everyone, not a figure CoArena reports', /counted by Ephapse, everyone here together/.test(shared) && /its own backstop\. Neither is a figure CoArena reports/.test(shared) && !/what CoArena allows/.test(shared) && !/as CoArena reports it/.test(shared));
  const spentRow = (spentStated) => ({ ...riding, deployment: { ...riding.deployment, coarena: riding.deployment.coarena.map((row) => (row.per === 'day' ? { ...row, spentUntil: tomorrow.toISOString(), spentStated } : row)) } });
  const used = spentRow(true);
  // It said used up and gave no date: the date is said to be ours, in both places it is drawn.
  const ours = await draw(spentRow(false), 'coarena', 'en');
  const oursVi = await draw(spentRow(false), 'coarena', 'vi');
  check('  used up with no date of its own: the date is this app\'s, in both languages', /used up, as CoArena said; held back here until /.test(ours) && !/as CoArena said, until/.test(ours) && /đã hết, theo CoArena nói; được giữ lại ở đây tới /.test(oursVi), (ours.match(/usage__limit-sub">[^<]*/g) || []).join(' | '));
  const usedUp = await draw(used, 'coarena', 'en');
  check('  and once the provider says it is used up, the real count stands and that is said beside it, in its name', /2 of 1,000/.test(usedUp) && /used up, as CoArena said, until /.test(usedUp) && !/1,000 of 1,000/.test(usedUp) && /đã hết, theo CoArena nói, cho tới /.test(await draw(used, 'coarena', 'vi')), (usedUp.match(/usage__limit-sub">[^<]*/g) || []).join(' | '));
  const vi1 = await draw(after, 'runcrate', 'vi');
  const vi2 = await draw(after, 'coarena', 'vi');
  check('  in Vietnamese, the same', /Khoá này, theo Runcrate báo/.test(vi1) && /Runcrate không báo số liệu nào về hạn mức miễn phí/.test(vi1) && /Hôm nay, theo CoArena báo/.test(vi2) && /Model CoArena đang tắt: glm-5-3-flash, kimi-k3/.test(vi2));
  check('  and no page holds a key', [en1, en2, shared, vi1, vi2].every((html) => Object.values(KEYS).every((key) => !html.includes(key))));
  const late = await draw({ ...after, live: { ...after.live, coarena: [{ ...after.live.coarena[0], expiresAt: Date.now() - DAY }] } }, 'coarena', 'en');
  check('a key past its end is said to be', /This key has run out\. Make a new one on CoArena/.test(late));
  // A provider added with an account reader has a page that says it.
  for (const id of TABLE.filter((one) => ENTRY(one).account)) check(`${id}: its figures are drawn on its page`, typeof panel.DETAILS?.[id] === 'function');
  try {
    setLanguage('en');
  } catch { /* as above */ }
  delete globalThis.document;
}

section('the administrators\' view: each deployment key\'s live figures and refusal, never the key');
{
  const { deploymentFigures } = usage;
  const DEPLOY = { OPENROUTER_API_KEY: `sk-or-v1-${'d4'.repeat(32)}`, ORCAROUTER_API_KEY: `sk-orca-${'Zz9yX8wV7u'.repeat(4)}Zz9`, RUNCRATE_API_KEY: `rc_live_${'Zz9yX8wV7u'.repeat(6)}Zz9y`, COARENA_API_KEY: `coa_${'Zz9yX8wV7u'.repeat(3)}Zz` };
  const figures = (await deploymentFigures?.({ env: DEPLOY, fetchImpl: answering() })) || [];
  for (const id of READERS) {
    const row = figures.find((one) => one.provider === id);
    check(`${id}: its deployment key's live figures`, row?.ok === true && row.label === FACT(id).label && !!row.figures && Object.keys(row.figures).length > 0, JSON.stringify(row ?? null).slice(0, 140));
  }
  check('  asked on the deployment\'s key', Object.entries(DEPLOY).every(([, key]) => asked.some((one) => one.auth === `Bearer ${key}`)));
  check('  and no key, nor the label some providers make of one, is in it', Object.values(DEPLOY).every((key) => !JSON.stringify(figures).includes(key.slice(-10))) && figures.every((row) => !('label' in (row.figures || {}))));
  check('  a provider with no deployment key is not there', same(((await deploymentFigures?.({ env: { RUNCRATE_API_KEY: DEPLOY.RUNCRATE_API_KEY }, fetchImpl: answering() })) || []).map((one) => one.provider), ['runcrate']));
  const quiet = (await deploymentFigures?.({ env: { COARENA_API_KEY: DEPLOY.COARENA_API_KEY }, fetchImpl: answering({ 'https://coarena.ai/api/v1/key': 401 }) })) || [];
  check('  one it refuses says so, with no figures made up', quiet[0]?.ok === false && quiet[0].reason === 'rejected' && quiet[0].figures === null, JSON.stringify(quiet));

  // Drawn: whose figure each is, what the account must do, and the owner's button.
  const free = await import('../public/js/free-allowances.js');
  const { setLanguage } = await import('../public/js/i18n.js');
  globalThis.document = /** @type {any} */ ({ addEventListener() {}, visibilityState: 'hidden', documentElement: { lang: 'en', setAttribute() {} }, querySelectorAll: () => [], activeElement: null });
  const say = (language) => {
    try {
      setLanguage(language);
    } catch { /* no page here */ }
  };
  const rows = figures.map((row) => (row.provider === 'runcrate' ? { ...row, refusal: { why: 'card', at: new Date().toISOString(), until: new Date(Date.now() + DAY).toISOString() } } : row));
  say('en');
  const owner = free.providersHtml?.(rows, true) || '';
  check('each figure is said to be the provider\'s own', READERS.every((id) => owner.includes(`${FACT(id).label} reports`)), owner.length);
  check('  Runcrate\'s balance, CoArena\'s day and the rest are there', /\$3\.25/.test(owner) && /\$0\.25 of \$1\.00/.test(owner) && /\$20\.00/.test(owner) && /12 of 1,000/.test(owner));
  check('  a refusal says what its account must do, in plain words, and until when', /Runcrate refuses this key for free models: its account needs a card on file/.test(owner) && /data-provider-check="runcrate"/.test(owner) && /Check Runcrate again now/.test(owner));
  check('    each button names its provider, so one is told from another', TABLE.every((id) => new RegExp(`data-provider-check="${id}"[^>]*>[^<]*${FACT(id).label}[^<]*<`).test(owner)) && /Check CoArena now/.test(owner), (owner.match(/data-provider-check="[^"]+"[^>]*>[^<]*/g) || []).join(' | '));
  const admin = free.providersHtml?.(rows, false) || '';
  check('  the button is the owner\'s; an administrator reads the same without it', /its account needs a card on file/.test(admin) && !/data-provider-check/.test(admin));
  for (const why of ['github', 'terms', 'other']) check(`  (${why}) has its own words in both languages`, !!en[`freetier.refused.${why}`] && !!vi[`freetier.refused.${why}`]);
  say('vi');
  const inVi = free.providersHtml?.(rows, true) || '';
  check('  in Vietnamese', /Runcrate báo/.test(inVi) && /Kiểm tra lại Runcrate ngay/.test(inVi) && /thẻ/.test(inVi), inVi.length);
  say('en');
  // What asking said: cleared or not, accepted, refused, waiting on its account, or not asked.
  const said = (out) => free.checkedAgain?.(out, 'CoArena')?.text || '';
  check('  what asking said is said of that provider, and never that a key is refused unless it was', /^Cleared: the next free turn asks CoArena again\./.test(said({ cleared: true, ok: true })) && /CoArena accepts this key/.test(said({ cleared: false, ok: true })) && /CoArena refuses/.test(said({ cleared: false, ok: false })) && /API terms/.test(said({ cleared: true, ok: null, why: 'terms' })) && /could not be asked/.test(said({ cleared: false, ok: null })) && [{ cleared: true, ok: null }, { cleared: false, ok: null }, { cleared: true, ok: null, why: 'terms' }].every((out) => !/refuses/.test(said(out))) && !/Cleared/.test(said({ cleared: false, ok: true })), said({ cleared: false, ok: null }));
  const heldUntil = new Date(Date.now() + 3 * DAY).toISOString();
  const heldSaid = said({ cleared: false, ok: true, heldUntil });
  check('  a key held back as used up: said until when, whose word it is, and that asking again changes nothing', /^CoArena accepts this key\. CoArena said its free allowance on it is used up until .+, so free turns do not ask it before then, and checking again cannot change that\.$/.test(heldSaid), heldSaid);
  say('vi');
  check('    in Vietnamese', /^CoArena chấp nhận khoá này\. CoArena nói hạn mức miễn phí của khoá đã hết cho tới .+, nên các lượt miễn phí không hỏi khoá này trước lúc đó, và kiểm tra lại cũng không thay đổi được\.$/.test(said({ cleared: false, ok: true, heldUntil })), said({ cleared: false, ok: true, heldUntil }));
  say('en');
  check('  with no deployment key, nothing is drawn', (free.providersHtml?.([], true) ?? 'missing') === '');
  check('  and no key is on the page', Object.values(DEPLOY).every((key) => !owner.includes(key.slice(-10)) && !inVi.includes(key.slice(-10))));
  delete globalThis.document;
}

section('the administrators\' view: OpenRouter\'s balance on the deployment\'s key, and a warning before it goes below nothing (Task 2c, Step 8)');
{
  const { deploymentFigures, readOpenRouterCredits, OPENROUTER_LOW_BALANCE_USD } = usage;
  const CREDITS = 'https://openrouter.ai/api/v1/credits';
  // LIVE (2026-11-23, provider-docs-2026-11-23.md; the controller, on the owner's key): `{ total_credits: 0, total_usage: 0.18 }`.
  // DOCS, openrouter.ai_docs_api_reference_limits.md (https://openrouter.ai/docs/api/reference/limits), "Credit limits": "If your
  // account has a negative credit balance, you may see errors, including for free models."
  const seen = readOpenRouterCredits?.({ data: { total_credits: 0, total_usage: 0.18 } });
  check('what was seen live reads as a balance below nothing, and says so', same(seen, { bought: 0, used: 0.18, left: -0.18, warn: 'negative' }), JSON.stringify(seen));
  check('  the same unwrapped; low below the line, nothing to say above it, and nothing made up of an answer that states neither', same(readOpenRouterCredits?.({ total_credits: 0, total_usage: 0.18 }), seen) && readOpenRouterCredits?.({ data: { total_credits: 10, total_usage: 10 - OPENROUTER_LOW_BALANCE_USD / 2 } })?.warn === 'low' && readOpenRouterCredits?.({ data: { total_credits: 25, total_usage: 3 } })?.warn === null && readOpenRouterCredits?.({ data: { total_credits: 'lots' } }) === null && readOpenRouterCredits?.(null) === null);
  // Review item 1: an account that never bought credit and has spent none is where free use lives, and spends nothing.
  check('  nothing bought and nothing left: no warning, while a little used of nothing bought is below nothing', readOpenRouterCredits?.({ data: { total_credits: 0, total_usage: 0 } })?.warn === null && readOpenRouterCredits?.({ data: { total_credits: 0, total_usage: 0.01 } })?.warn === 'negative');

  const DEPLOY = { OPENROUTER_API_KEY: `sk-or-v1-${'c5'.repeat(32)}` };
  asked.length = 0;
  const rows = (await deploymentFigures?.({ env: DEPLOY, fetchImpl: answering({ [CREDITS]: { data: { total_credits: 0, total_usage: 0.18 } } }) })) || [];
  const row = rows.find((one) => one.provider === 'openrouter');
  check('the deployment\'s OpenRouter row carries its balance, beside what its key reports', row?.ok === true && same(row.figures?.credits, seen) && row.figures?.freeToday?.limit === 1000, JSON.stringify(row?.figures?.credits));
  check('  asked on the deployment\'s key, and the key is not in what comes back', asked.some((one) => one.url === CREDITS && one.auth === `Bearer ${DEPLOY.OPENROUTER_API_KEY}`) && !JSON.stringify(rows).includes(DEPLOY.OPENROUTER_API_KEY.slice(-12)));
  const refused = (await deploymentFigures?.({ env: DEPLOY, fetchImpl: answering({ [CREDITS]: 401 }) })) || [];
  check('  an address that will not say: the balance is said to be not read, with its status, and nothing else changes', refused[0]?.ok === true && same(refused[0].figures?.credits, { unread: true, status: 401 }) && refused[0].figures?.freeToday?.limit === 1000, JSON.stringify(refused[0]?.figures?.credits));
  const silent = (await deploymentFigures?.({ env: DEPLOY, fetchImpl: answering({ [CREDITS]: { data: {} } }) })) || [];
  check('    and one that answers with no figures, not read either: nothing is made up', same(silent[0]?.figures?.credits, { unread: true, status: null }), JSON.stringify(silent[0]?.figures?.credits));
  asked.length = 0;
  const own = await newUser({ openrouter: KEYS.openrouter });
  const mine = await usage.usageReport(own, { fetchImpl: answering({ [CREDITS]: { data: { total_credits: 0, total_usage: 0.18 } } }) });
  check('  a person\'s own key is never asked for it, and their page carries none', !asked.some((one) => one.url === CREDITS) && !JSON.stringify(mine).includes('"credits"'), JSON.stringify(asked.map((one) => one.url)));

  const free = await import('../public/js/free-allowances.js');
  const { setLanguage } = await import('../public/js/i18n.js');
  const say = (language) => {
    try {
      setLanguage(language);
    } catch { /* no page here */ }
  };
  const drawn = (credits) => free.providersHtml?.([{ ...row, figures: { ...row.figures, credits } }], false) || '';
  say('en');
  const negative = drawn(seen);
  check('drawn: what is left, bought and used, and that below nothing requests may fail, free models included (as the docs say it)', /Credit left/.test(negative) && /-\$0\.18/.test(negative) && /Credit used, in total/.test(negative) && /OpenRouter: the balance on this account is below nothing \(-\$0\.18\), so requests may fail, free models included\. Add credit there\./.test(negative) && !/stop answering|will not answer|may not answer/.test(negative), negative.match(/freepool__error[^<]*<|Credit[^<]*/g)?.join(' | '));
  const low = drawn(readOpenRouterCredits?.({ data: { total_credits: 5, total_usage: 4.6 } }));
  check('  low: said before it goes below nothing', /the balance on this account is \$0\.40\. Below nothing, requests may fail, free models included: add credit there before it runs out\./.test(low), low.match(/freepool__error[^<]*/g)?.join(' | '));
  const fine = drawn(readOpenRouterCredits?.({ data: { total_credits: 25, total_usage: 3 } }));
  check('  with room, the figure and no warning', /\$22\.00/.test(fine) && !/freepool__error/.test(fine));
  const unread = drawn({ unread: true, status: 401 });
  check('  not read: said so on its line, as the other figures not read are, with no warning', /Credit left<\/dt><dd>not read \(HTTP 401\)/.test(unread) && !/freepool__error/.test(unread) && /not read just now/.test(drawn({ unread: true, status: null })), unread.match(/Credit left[^]*?<\/dd>/)?.[0]);
  say('vi');
  const inVi = drawn(seen);
  check('  in Vietnamese too', /Credit còn lại/.test(inVi) && /đã dưới 0/.test(inVi) && /yêu cầu có thể bị lỗi, kể cả với model miễn phí/.test(inVi), inVi.match(/freepool__error[^<]*/g)?.join(' | '));
  say('en');
}

section('a figure nobody stated is never drawn as a zero, for any provider');
{
  // Every figure each address answers, taken away on its own — absent, then null, then something that
  // is no figure — and the pages drawn. Nothing that was not a zero becomes one, and nothing is claimed of what is not there.
  const user = await newUser(KEYS);
  const status = await providerStatus(user.id);
  const free = await import('../public/js/free-allowances.js');
  const DEPLOY = Object.fromEntries(TABLE.map((id) => [ENTRY(id).envKey, KEYS[id]]));
  const leaves = (value, at = []) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value).flatMap(([key, inner]) => [...leaves(inner, [...at, key]), ...(inner && typeof inner === 'object' && !Array.isArray(inner) ? [[...at, key]] : [])]) : [at]);
  const without = (body, at, put) => {
    const copy = structuredClone(body);
    const last = at.at(-1);
    const holder = at.slice(0, -1).reduce((one, key) => one?.[key], copy);
    if (!holder || typeof holder !== 'object') return copy;
    if (put === undefined) delete holder[last];
    else holder[last] = put;
    return copy;
  };
  const zeros = (html) => (html.match(/\$0(?:\.00)?(?![.\d])|<strong>0<|<dd>0<|\b0 of |aria-valuenow="0"|>0(?:\.0)?%</g) || []).length;
  const pages = async (over) => {
    const fetchImpl = answering(over);
    const report = await usage.usageReport(user, { fetchImpl });
    const figures = await usage.deploymentFigures({ env: DEPLOY, fetchImpl });
    const html = [];
    for (const scope of ['all', ...TABLE]) html.push(await drawPage(report, scope, { status }));
    await speak('en');
    html.push(free.providersHtml(figures, true));
    return html.join('\n');
  };
  // A day that turns over at a time nothing here works out for itself, so a date of ours in its place is seen (review N-4).
  const COA_AT = 'https://coarena.ai/api/v1/key';
  const ODD = structuredClone(LIVE[COA_AT]);
  ODD.data.usage_today.resets_at = tomorrow.getTime() + 5 * 3_600_000 + 17 * 60_000;
  const bodyAt = (url) => (url === COA_AT ? ODD : NUMBERS[url] || LIVE[url]);
  const drawn = (over) => pages({ [COA_AT]: ODD, ...over });
  // Every reset a page says, and of what: on a bar, in the list of them, on a tile, on the administrators' rows.
  const resetsIn = (html) => [
    ...[...html.matchAll(/usage__limit-label">([^<]*)<\/span><span class="usage__limit-sub">([^<]*)</g)].flatMap(([, label, sub]) => sub.split(' · ').filter((part) => /^resets /i.test(part)).map((part) => `${label} | ${part}`)),
    ...[...html.matchAll(/<li><span>([^<]*)<\/span><span class="usage__muted">([^<]*)<\/span><\/li>/g)].map(([, what, at]) => `${what} | ${at}`),
    ...[...html.matchAll(/The day resets<\/(?:span|dt)>\s*<(?:strong|dd)>([^<]*)</g)].map(([, at]) => `CoArena, the day resets | ${at}`),
  ];
  const whole = await drawn({});
  const base = zeros(whole);
  const baseResets = new Set(resetsIn(whole));
  check('(the dates read are there to be missed: CoArena\'s on a bar, in the list and on a tile, OpenRouter\'s limit)', [/Free use today · CoArena \| Resets/, /^Free use on CoArena \|/, /^CoArena, the day resets \|/, /^Spending limit · .*Resets/].every((one) => [...baseResets].some((line) => one.test(line))), [...baseResets].join(' || '));
  // What says when, and of which limit: with it gone, or no date, nothing says when that resets.
  const SAYS_WHEN = { resets_at: /CoArena/, limit_reset: /^Spending limit(?! on| ·.*(?:Runcrate|OrcaRouter))/ };
  const CLAIMS = [[/CoArena has no model turned off/, 'models_off'], [/Nothing was refused today/, 'refused'], [/Does not reset/, 'limit_reset'], [/This key has run out/, 'expires_at'], [/no spending limit of its own/, 'limit', true]];
  const addresses = Object.keys(LIVE).filter((url) => typeof LIVE[url] === 'object');
  let tried = 0;
  const made = [];
  for (const url of addresses) {
    const body = bodyAt(url);
    for (const at of leaves(body)) {
      // A date in seconds, or one no calendar has, is no date.
      const odd = /(_at|reset)$/.test(at.at(-1)) ? [1e20, Math.floor(Date.now() / 1000)] : [];
      for (const put of [undefined, null, 'x', {}, ...odd]) {
        tried += 1;
        let html = '';
        try {
          html = await drawn({ [url]: without(body, at, put) });
        } catch (err) {
          made.push(`${new URL(url).pathname} ${at.join('.')}=${String(put)}: threw ${err.message}`);
          continue;
        }
        if (zeros(html) > base) made.push(`${new URL(url).host}${new URL(url).pathname} ${at.join('.')}=${String(put)}: a zero`);
        for (const line of resetsIn(html)) if (!baseResets.has(line) || SAYS_WHEN[at.at(-1)]?.test(line)) made.push(`${at.join('.')}=${String(put)}: "${line}"`);
        // A provider's own null may mean none (OpenRouter's limit, and its reset): that much it does say.
        for (const [claim, field, nullSaysIt] of CLAIMS) if (claim.test(html) && !claim.test(whole) && !(put === null && (nullSaysIt || field === 'limit_reset'))) made.push(`${at.join('.')}=${String(put)}: "${claim.source}" (${field})`);
      }
    }
  }
  check(`every figure missing on its own (${tried} cases over ${addresses.length} addresses): no zero, no reset and no claim, in a provider's name`, tried > 120 && made.length === 0, made.slice(0, 8).join(' | '));
  // The metrics document, line by line: a series that is not there is not a zero either.
  const lines = LIVE['https://api.orcarouter.ai/metrics/workspace'].trim().split('\n');
  const gone = [];
  for (let i = 0; i < lines.length; i += 1) {
    const html = await drawn({ 'https://api.orcarouter.ai/metrics/workspace': lines.filter((_, at) => at !== i).join('\n') });
    if (zeros(html) > base) gone.push(lines[i].split('{')[0]);
  }
  check('  nor a series left out of OrcaRouter\'s metrics', lines.length === 5 && gone.length === 0, gone.join());
  // Measured: Runcrate's key with no limit of its own, and nulls.
  const nulls = await usage.usageReport(user, { fetchImpl: measured() });
  const page = await drawPage(nulls, 'runcrate', { status });
  check('Runcrate\'s key as it answered on 2026-11-24: what it states is drawn, and its nulls are not', nulls.live.runcrate[0].ok && nulls.live.runcrate[0].limit === null && /This key has spent<\/span><strong>\$0\.00</.test(page) && !/This key can still spend/.test(page) && !/Requests a minute/.test(page) && math.knownLimits(nulls, 'runcrate').length === 0, JSON.stringify(nulls.live.runcrate[0]));
  const missing = await usage.usageReport(user, { fetchImpl: answering({ 'https://coarena.ai/api/v1/key': { data: { limits: LIVE['https://coarena.ai/api/v1/key'].data.limits } } }) });
  const bare = await drawPage(missing, 'coarena', { status });
  check('CoArena answering its limits and nothing of today: no spend, no refusal and no model is spoken of', !/\$0\.00 of \$1\.00/.test(bare) && !/no model turned off/.test(bare) && !/Nothing was refused/.test(bare) && missing.live.coarena[0].modelsOff === null && missing.live.coarena[0].usedUsd === null, JSON.stringify(missing.live.coarena[0]));
  check('  nor is there a line of what was spent, in either place it is drawn', !/Spent today, as CoArena reports it/.test(bare) && !/Spent today, as CoArena reports it/.test(await drawPage(missing, 'all', { status })), (bare.match(/Spent today[^<]*/g) || []).join(' | '));
  // "Nothing was refused" is a claim about every kind: said only when each is stated, and as none.
  const COA = 'https://coarena.ai/api/v1/key';
  const refusals = async (refused) => drawPage(await usage.usageReport(user, { fetchImpl: answering({ [COA]: { data: { ...LIVE[COA].data, usage_today: { ...LIVE[COA].data.usage_today, refused } } } }) }), 'coarena', { status });
  check('  and nothing is said not to have been refused of a kind nobody stated', !/Nothing was refused/.test(await refusals({ rate: 0 })) && !/Nothing was refused/.test(await refusals({ rate: 0, concurrency: 0, quota: 0 })) && /Nothing was refused/.test(await refusals({ rate: 0, concurrency: 0, quota: 0, shared: 0 })));
  await speak('en');
  const lined = (await import('../public/js/provider-figures.js')).figureLines({ usdPerDay: 1, usedUsd: null, freeToday: { limit: 50, used: null } }, { count: String, money: (n) => `$${n}`, when: String });
  check('  and the administrators\' lines say a figure is not reported rather than nothing used', lined.every(([, value]) => !/\$0|^0 /.test(value)) && lined.some(([, value]) => /not reported/.test(value)), JSON.stringify(lined));
  await hush();
}

section('the Overview, drawn: no provider is named for another\'s figure');
{
  const subs = (html) => [...html.matchAll(/usage__limit-label">([^<]*)<\/span>(?:<span class="usage__limit-sub">([^<]*)<)?/g)].map(([, label, sub]) => [label, sub || '']);
  const bar = (html, label) => subs(html).find(([one]) => one === label)?.[1] ?? null;
  const report = async (keys, over = {}) => {
    const user = await newUser(keys);
    return { report: await usage.usageReport(user, { fetchImpl: answering(over) }), status: await providerStatus(user.id) };
  };
  // Only a Runcrate key, with a limit of its own: "Spending limit", as Runcrate reports it.
  const only = await report({ runcrate: KEYS.runcrate });
  const one = await drawPage(only.report, 'all', { status: only.status });
  check('an account with only a Runcrate key: its limit is said to be Runcrate\'s', bar(one, 'Spending limit') === 'as Runcrate reports it' && !/OpenRouter/.test(one), JSON.stringify(subs(one)));
  for (const id of TABLE) {
    const alone = await report({ [id]: KEYS[id] });
    const html = await drawPage(alone.report, 'all', { status: alone.status });
    const others = TABLE.filter((other) => other !== id).filter((other) => html.includes(FACT(other).label));
    check(`${id}: an account with only its key sees no other provider named on the Overview`, others.length === 0, others.join());
  }
  // Several: each that makes the bar up is named, and whose figure it is.
  const all = await report(KEYS);
  const html = await drawPage(all.report, 'all', { status: all.status });
  check('with a key of each, the spending limit names every provider in it, and no other', bar(html, 'Spending limit') !== null && ['OpenRouter', 'OrcaRouter', 'Runcrate'].every((name) => bar(html, 'Spending limit').includes(name)) && !/CoArena/.test(bar(html, 'Spending limit')), bar(html, 'Spending limit'));
  // N-2: OpenRouter's part resets on the 1st, and the other two gave no date at all. Nothing is said of the total in their names.
  check('  and says no reset, which only OpenRouter gave: each is said to report the figure, not a date', bar(html, 'Spending limit') === 'as OpenRouter, OrcaRouter, and Runcrate report it', bar(html, 'Spending limit'));
  const inVi = await drawPage(all.report, 'all', { status: all.status, language: 'vi' });
  check('  and so in Vietnamese', subs(inVi).some(([, sub]) => sub === 'theo OpenRouter, OrcaRouter và Runcrate báo'), JSON.stringify(subs(inVi).slice(0, 4)));
  await speak('en');
  const openrouterOnly = await report({ openrouter: KEYS.openrouter });
  check('  while OpenRouter\'s alone says its own, and "reports"', /^Resets .+ · as OpenRouter reports it$/.test(bar(await drawPage(openrouterOnly.report, 'all', { status: openrouterOnly.status }), 'Spending limit') || ''), bar(await drawPage(openrouterOnly.report, 'all', { status: openrouterOnly.status }), 'Spending limit'));
  // N-4: OpenRouter's free day is "daily" and gives no date; the one drawn is this app's, and said to be.
  const freeSub = bar(await drawPage(openrouterOnly.report, 'all', { status: openrouterOnly.status }), 'Free model requests today') || '';
  check('  a date OpenRouter did not give is the app\'s own, beside a figure that is OpenRouter\'s', /^as OpenRouter reports it · resets .+, as Ephapse works it out$/.test(freeSub), freeSub);
  check('  in Vietnamese too', subs(await drawPage(openrouterOnly.report, 'all', { status: openrouterOnly.status, language: 'vi' })).some(([, sub]) => /^theo OpenRouter báo · đặt lại .+, theo Ephapse tính$/.test(sub)), '');
  await speak('en');
  check('  a total of one provider\'s free requests says whose', /OpenRouter/.test(bar(html, 'Free model requests today') || ''), bar(html, 'Free model requests today'));
  // "Does not reset": only where every one of them said so.
  const key = 'https://openrouter.ai/api/v1/key';
  const orNever = { [key]: { data: { ...LIVE[key].data, limit_reset: null } } };
  const orSilent = structuredClone({ [key]: LIVE[key] });
  delete orSilent[key].data.limit_reset;
  const never = await report({ openrouter: KEYS.openrouter }, orNever);
  check('OpenRouter says its key\'s limit never resets, and so does the bar', /^Does not reset/.test(bar(await drawPage(never.report, 'all', { status: never.status }), 'Spending limit') || ''), bar(await drawPage(never.report, 'all', { status: never.status }), 'Spending limit'));
  const mixed = await report({ openrouter: KEYS.openrouter, runcrate: KEYS.runcrate }, orNever);
  const both = bar(await drawPage(mixed.report, 'all', { status: mixed.status }), 'Spending limit');
  check('  beside Runcrate\'s, which says nothing of it, the total does not claim it', both !== null && !/Does not reset/.test(both) && /OpenRouter/.test(both) && /Runcrate/.test(both), both);
  const quietly = await report({ openrouter: KEYS.openrouter }, orSilent);
  check('  nor does OpenRouter\'s own, when it says nothing', !/Does not reset/.test(await drawPage(quietly.report, 'all', { status: quietly.status })) && !/Does not reset/.test(await drawPage(quietly.report, 'openrouter', { status: quietly.status })));
  const orca = await report({ orcarouter: KEYS.orcarouter });
  check('  nor OrcaRouter\'s key, which never did', !/Does not reset/.test(await drawPage(orca.report, 'orcarouter', { status: orca.status })), bar(await drawPage(orca.report, 'orcarouter', { status: orca.status }), 'Spending limit · Key 1'));
  // The new providers' notes and money are on the Overview too.
  const quiet = await report(KEYS, { 'https://api.runcrate.ai/v1/auth/key': 503, 'https://coarena.ai/api/v1/key': 401 });
  const notes = await drawPage(quiet.report, 'all', { status: quiet.status });
  const unread = (notes.match(/The figures of [^<]*/g) || []).join(' | ');
  check('a key of either whose figures could not be read is noted on the Overview, by provider', /of 1 Runcrate keys could not be read/.test(unread) && /of 1 CoArena keys could not be read/.test(unread) && !/OpenRouter|OrcaRouter/.test(unread), unread);
  check('  Runcrate\'s free allowance, which it reports nowhere, is noted there with its console', /Runcrate reports no figure for its free allowance/.test(html) && html.includes(`href="${FACT('runcrate').console}"`));
  check('  and what each holds or has spent, in its own name', /Balance Runcrate reports: \$3\.25/.test(html) && /Spent today, as CoArena reports it: \$0\.25 of \$1\.00/.test(html) && html.includes(`href="${FACT('coarena').console}"`));
  // Nothing with a limit to draw, and figures of the provider's own below: the line at the top does not call them ours.
  const figures = await usage.usageReport(await newUser({ runcrate: KEYS.runcrate }), { fetchImpl: measured() });
  const head = (page) => /usage__head[^>]*>([^<]*)</.exec(page)?.[1] || '';
  const top = head(await drawPage(figures, 'runcrate', { status: only.status }));
  check('a page of a provider\'s own figures and no limit is not said to be what Ephapse counted', !/what follows is what Ephapse counted/.test(top) && /says whose it is/.test(top), top);
  check('  and one with nothing but counts still is', /what follows is what Ephapse counted/.test(head(await drawPage({ ...figures, live: { openrouter: [], orcarouter: [], runcrate: [], coarena: [] } }, 'all', {}))));
  check('  the estimate says free turns count as nothing, in both languages', /free model's turn counts as nothing/.test(en['usage.estimateHint']) && /miễn phí/.test(vi['usage.estimateHint']), en['usage.estimateHint']);
  // The names: no helper has a provider to fall back on.
  check('a limit\'s name never falls back on a provider', panel.limitName({ kind: 'cap', provider: 'runcrate' }, {}, 1).includes('Runcrate') && !/OpenRouter/.test(panel.limitName({ kind: 'shared' }, {}, 0)) && !/openrouter/i.test(panel.limitName({ kind: 'cap' }, {}, 0)), panel.limitName({ kind: 'cap' }, {}, 0));
  check('  nor does where more of it can be had', panel.moreLink({ kind: 'cap', provider: 'runcrate' }) === panel.CONSOLE.runcrate && panel.moreLink({ kind: 'cap', providers: ['coarena'] }) === panel.CONSOLE.coarena && panel.moreLink({ kind: 'cap', providers: ['runcrate', 'coarena'] }) === null && panel.moreLink({ kind: 'free' }) === null && panel.moreLink({ kind: 'cap', provider: 'openrouter' }) === 'https://openrouter.ai/settings/keys', String(panel.moreLink({ kind: 'cap', providers: ['runcrate', 'coarena'] })));
  const spentAll = { ...all.report, live: { ...all.report.live, openrouter: [{ ...all.report.live.openrouter[0], limit: { amount: 10, remaining: 0, reset: 'monthly', never: false } }], orcarouter: [], runcrate: [{ ...all.report.live.runcrate[0], left: 0 }], coarena: [] } };
  const out = await drawPage(spentAll, 'all', { status: all.status });
  check('  and a total that is used up offers each of its providers, by name', /Get more usage on OpenRouter/.test(out) && /Get more usage on Runcrate/.test(out) && out.includes(`href="${panel.CONSOLE.runcrate}"`), (out.match(/Get more usage[^<]*/g) || []).join(' | '));
  await hush();
}

section('a key address that refuses: 401 is the key, and a 403 is whatever its provider says it is');
{
  const free = await import('../public/js/free-allowances.js');
  const { intakeKey } = await import('../server/keyIntake.js');
  const ADDRESS = { openrouter: 'https://openrouter.ai/api/v1/key', orcarouter: 'https://api.orcarouter.ai/v1/dashboard/billing/subscription', runcrate: 'https://api.runcrate.ai/v1/auth/key', coarena: 'https://coarena.ai/api/v1/key' };
  const refusing = (url, status, error) => ({ [url]: () => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } }), ...(url === ADDRESS.orcarouter ? { 'https://api.orcarouter.ai/v1/tools/balance': status } : {}) });
  const CALLED_REFUSED = /refused Key|refuses this key|check it in Settings/;
  const seen = async (id, status, error) => {
    const user = await newUser({ [id]: KEYS[id] });
    const fetchImpl = answering(refusing(ADDRESS[id], status, error));
    const report = await usage.usageReport(user, { fetchImpl });
    const html = await drawPage(report, id, { status: await providerStatus(user.id) });
    const rows = await usage.deploymentFigures({ env: { [ENTRY(id).envKey]: KEYS[id] }, fetchImpl });
    await speak('en');
    const admin = free.providersHtml(rows, true);
    return { live: report.live[id][0], row: rows[0], html, admin };
  };
  for (const id of TABLE) {
    const wrong = await seen(id, 401, { code: 'invalid_api_key', message: 'no' });
    check(`${id}: a 401 is the key refused, on the page and for the administrators`, wrong.live.reason === 'rejected' && wrong.row.reason === 'rejected' && /check it in Settings/.test(wrong.html) && /refuses this key/.test(wrong.admin), JSON.stringify([wrong.live, wrong.row?.reason]));
    const limited = await seen(id, 403, { code: 403, message: 'Key limit exceeded (total limit)' });
    check(`${id}: a 403 that names no cause is figures that could not be read, with its status — never a refused key`, limited.live.reason === 'unavailable' && limited.live.status === 403 && limited.row.reason === 'unavailable' && /could not be read \(HTTP 403\)/.test(limited.html) && /could not be read \(HTTP 403\)/.test(limited.admin) && !CALLED_REFUSED.test(limited.html) && !CALLED_REFUSED.test(limited.admin), JSON.stringify([limited.live, limited.row]));
    const uid = (await newUser()).id;
    process.env.KEY_CHECKS = 'on';
    const kept = await intakeKey(uid, id, KEYS[id], { fetchImpl: answering(refusing(ADDRESS[id], 403, { code: 403, message: 'Key limit exceeded' })) }).then((out) => out.id, (err) => err.message);
    const thrown = await intakeKey((await newUser()).id, id, KEYS[id], { fetchImpl: answering(refusing(ADDRESS[id], 401, { code: 'invalid_api_key' })) }).then((out) => out.id, (err) => err.message);
    process.env.KEY_CHECKS = 'off';
    check(`${id}:   and adding such a key keeps it, where a 401 does not`, kept === id && /refused that key/.test(thrown), `${kept} | ${thrown}`);
  }
  // What is said of a key kept without an answer: that it could not be checked, and why when its provider said (review
  // round 2). Measured 2026-11-25: a key that does not exist is answered 401 by OrcaRouter at both /v1/tools/balance and
  // /v1/dashboard/billing/subscription, so a 403 read as "not checked" cannot keep a wrong OrcaRouter key.
  const { uncheckedNote } = await load('../public/js/key-saved.js');
  const note = (out, label) => uncheckedNote?.(out, label) ?? 'missing';
  const intake = async (id, over) => {
    process.env.KEY_CHECKS = 'on';
    const out = await intakeKey((await newUser()).id, id, KEYS[id], { fetchImpl: answering(over) }).catch((err) => ({ error: err.message }));
    process.env.KEY_CHECKS = 'off';
    return out;
  };
  for (const id of TABLE) {
    const label = FACT(id).label;
    const unread = await intake(id, refusing(ADDRESS[id], 403, { code: 403, message: 'Key limit exceeded' }));
    const down = await intake(id, refusing(ADDRESS[id], 503, { code: 'server_busy' }));
    const fine = await intake(id, {});
    await speak('en');
    check(`${id}: a key kept on a 403 or an outage is said to be kept and not checked`, unread.checked === false && down.checked === false && !unread.why && note(unread, label) === 'It could not be checked just now.' && note(down, label) === 'It could not be checked just now.', JSON.stringify([unread, down]));
    check(`${id}:   one that answered is not`, fine.checked === true && note(fine, label) === '', JSON.stringify(fine));
  }
  for (const [code, why, words, inVi] of [['account_blocked', 'blocked', /^It could not be checked just now\. CoArena says the account of this key is blocked\./, /^Hiện chưa kiểm tra được khoá này\. .*CoArena/], ['model_api_terms_required', 'terms', /^It could not be checked just now\. CoArena says nothing of this key until its account accepts the API terms/, /^Hiện chưa kiểm tra được khoá này\. .*CoArena/]]) {
    const out = await intake('coarena', refusing(ADDRESS.coarena, 403, { code, message: 'x' }));
    await speak('en');
    const said = note(out, 'CoArena');
    await speak('vi');
    const saidVi = note(out, 'CoArena');
    await speak('en');
    check(`CoArena's ${code} at intake: kept, and the cause said, in both languages`, out.checked === false && out.why === why && words.test(said) && inVi.test(saidVi), `${said} | ${saidVi}`);
  }
  const unasked = await intakeKey((await newUser()).id, 'coarena', KEYS.coarena, { fetchImpl: answering() });
  check('  with checks off nothing was asked, and nothing is said of it', unasked.checked === null && note(unasked, 'CoArena') === '' && note({ kind: 'service', id: 'github' }, 'GitHub') === '', JSON.stringify(unasked));
  check('  it is said wherever a key is saved: Settings, the guide, and a key pasted among the connectors', ['public/js/app.js', 'public/js/onboarding-keys.js', 'public/js/customize.js'].every((file) => /uncheckedNote\(/.test(read(file))));
  const CAUSES = [['model_api_terms_required', 'terms', /accepts the API terms/], ['account_blocked', 'blocked', /is blocked/], ['billing_suspended', 'suspended', /billing is suspended/], ['insufficient_scope', 'scope', /has no permission to read this/]];
  for (const [code, why, words] of CAUSES) {
    const said = await seen('coarena', 403, { code, message: 'x' });
    check(`CoArena's ${code}: the cause is said, on the page and for the administrators`, said.live.reason === 'refused' && said.live.why === why && said.row.reason === 'refused' && said.row.why === why && words.test(said.html) && words.test(said.admin) && !CALLED_REFUSED.test(said.html) && !CALLED_REFUSED.test(said.admin), JSON.stringify([said.live, said.row]));
  }
  const runcrate = await seen('runcrate', 403, { code: 'free_tier_card_required', message: 'x' });
  check('Runcrate\'s own words are read the same way', runcrate.live.reason === 'refused' && runcrate.live.why === 'card', JSON.stringify(runcrate.live));
  for (const why of ['terms', 'card', 'github', 'scope', 'blocked', 'suspended']) check(`  (${why}) has its words in both languages`, !!en[`usage.keyCause.${why}`] && !!vi[`usage.keyCause.${why}`]);
  const gone = await seen('coarena', 503, { code: 'server_busy' });
  check('a provider that is down is only unread, with its status', gone.live.reason === 'unavailable' && gone.live.status === 503 && /could not be read \(HTTP 503\)/.test(gone.html), JSON.stringify(gone.live));
  await hush();
}

section('one person\'s figures are never another\'s, whoever asked first');
{
  // Two people, one fetch, at the same moment: what is remembered for a few seconds is remembered by key.
  const mine = { openrouter: `sk-or-v1-${'b2'.repeat(32)}`, orcarouter: `sk-orca-${'Qw8eR7tY6u'.repeat(4)}Qw8`, runcrate: `rc_live_${'Qw8eR7tY6u'.repeat(6)}Qw8e`, coarena: `coa_${'Qw8eR7tY6u'.repeat(3)}Qw` };
  const theirs = { openrouter: `sk-or-v1-${'c3'.repeat(32)}`, orcarouter: `sk-orca-${'Lk3jH2gF1d'.repeat(4)}Lk3`, runcrate: `rc_live_${'Lk3jH2gF1d'.repeat(6)}Lk3j`, coarena: `coa_${'Lk3jH2gF1d'.repeat(3)}Lk` };
  const body = (url, n) => {
    if (url.endsWith('openrouter.ai/api/v1/key')) return { data: { ...LIVE[url].data, usage_daily: n } };
    if (url.endsWith('/v1/tools/balance')) return { data: { wallet_usd: n, spendable_usd: n } };
    if (url.endsWith('/billing/subscription')) return { hard_limit_usd: n };
    if (url.endsWith('/v1/auth/key')) return { data: { usage: n, limit: null }, credits: { balance: n } };
    if (url.endsWith('coarena.ai/api/v1/key')) return { data: { ...LIVE[url].data, usage_today: { ...LIVE[url].data.usage_today, requests: n } } };
    return { data: {} };
  };
  const fetchImpl = async (url, init) => {
    const key = new Headers(init.headers).get('authorization').slice('Bearer '.length);
    const n = Object.values(mine).includes(key) ? 11 : Object.values(theirs).includes(key) ? 22 : NaN;
    return new Response(JSON.stringify(body(String(url), n)), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  // A key's own label can hold part of it, and nothing in the page reads one: it is not sent.
  const rowsOf = async (id) => (await usage.usageReport(await newUser({ [id]: KEYS[id] }), { fetchImpl: answering() })).live[id];
  const labelled = (await Promise.all(TABLE.map(rowsOf))).flat().filter((row) => !row.ok || 'label' in row);
  check('no label a provider gives a key goes to the browser', labelled.length === 0, JSON.stringify(labelled).slice(0, 120));
  const figure = { openrouter: (row) => row.spend.today, orcarouter: (row) => row.balance, runcrate: (row) => row.used, coarena: (row) => row.requestsToday };
  const me = await newUser(mine);
  const them = await newUser(theirs);
  const [a, b] = await Promise.all([usage.usageReport(me, { fetchImpl }), usage.usageReport(them, { fetchImpl })]);
  const again = await usage.usageReport(them, { fetchImpl });
  for (const id of READERS) check(`${id}: each is answered for their own key, asked together or one after the other`, figure[id]?.(a.live[id][0]) === 11 && figure[id]?.(b.live[id][0]) === 22 && figure[id]?.(again.live[id][0]) === 22, JSON.stringify([figure[id]?.(a.live[id][0]), figure[id]?.(b.live[id][0])]));
  // One person's two keys of one provider are two answers as well.
  const { addApiKey } = await import('../server/settings.js');
  for (const id of READERS) await addApiKey(me.id, id, theirs[id]);
  const both = await usage.usageReport(me, { fetchImpl });
  for (const id of READERS) check(`${id}:   and two keys of one account by key too`, same(both.live[id].map(figure[id]), [11, 22]), JSON.stringify(both.live[id].map(figure[id])));
  const admin = await usage.deploymentFigures({ env: Object.fromEntries(TABLE.map((id) => [ENTRY(id).envKey, theirs[id]])), fetchImpl });
  check('  and the deployment\'s key, read beside them, by its own', admin.every((row) => figure[row.provider]?.(row.figures) === 22), JSON.stringify(admin.map((row) => row.provider)));
}

section('a date that is no date costs nothing but itself');
{
  const user = await newUser(KEYS);
  const status = await providerStatus(user.id);
  const COA = 'https://coarena.ai/api/v1/key';
  const OPR = 'https://openrouter.ai/api/v1/key';
  const with_ = (url, change) => {
    const body = structuredClone(LIVE[url]);
    change(body.data);
    return { [url]: body };
  };
  const budget = (at) => with_(OPR, (data) => Object.assign(data, { effective_budget: { limit_usd: 20, spend_usd: 1, remaining_usd: 19, reset_interval: 'weekly', resets_at: at } }));
  const rubbish = [1e20, -1e20, 0, -1, 1_795_564_800, 4e12, 'soon', '', {}, [], true, '99999-01-01T00:00:00Z'];
  const read = async (over) => (await usage.usageReport(user, { fetchImpl: answering(over) })).live;
  const kept = [];
  for (const at of rubbish) {
    const live = await read(with_(COA, (data) => Object.assign(data, { expires_at: at, usage_today: { ...data.usage_today, resets_at: at } })));
    if (live.coarena[0].resetsAt !== null || live.coarena[0].expiresAt !== null) kept.push(`coarena ${JSON.stringify(at)}`);
    const other = await read(budget(at));
    if (other.openrouter[0].budget?.resetsAt !== null) kept.push(`openrouter ${JSON.stringify(at)}`);
  }
  check(`a moment out of any sane range, in seconds, or in words is no moment (${rubbish.length} of them, each provider's)`, kept.length === 0, kept.slice(0, 6).join(' | '));
  const sane = await read(with_(COA, (data) => Object.assign(data, { expires_at: '2027-02-20T08:00:00Z', usage_today: { ...data.usage_today, resets_at: tomorrow.getTime() } })));
  check('  epoch milliseconds are one, and ISO is one', sane.coarena[0].resetsAt === tomorrow.getTime() && sane.coarena[0].expiresAt === Date.UTC(2027, 1, 20, 8) && (await read(budget(tomorrow.toISOString()))).openrouter[0].budget.resetsAt === tomorrow.toISOString() && (await read(budget(tomorrow.getTime()))).openrouter[0].budget.resetsAt === tomorrow.toISOString() && math.knownLimits(await usage.usageReport(user, { fetchImpl: answering(budget(tomorrow.toISOString())) }), 'openrouter').find((limit) => limit.kind === 'cap').to.getTime() === tomorrow.getTime());
  const oddInterval = (await read(with_(OPR, (data) => Object.assign(data, { limit_reset: 'fortnightly' })))).openrouter[0];
  check('  and a reset this page has no words for is not one', oddInterval.limit.reset === null && !/usage\.interval/.test(await drawPage(await usage.usageReport(user, { fetchImpl: answering(with_(OPR, (data) => Object.assign(data, { limit_reset: 'fortnightly' }))) }), 'openrouter', { status })));

  // And a page handed one all the same: that provider's block is lost and says so, and every other is drawn.
  const report = await usage.usageReport(user, { fetchImpl: answering() });
  const broken = { ...report, live: { ...report.live, coarena: [{ ...report.live.coarena[0], resetsAt: 1e20, expiresAt: 1e20 }] } };
  for (const scope of ['all', ...TABLE]) {
    let html = '';
    let threw = '';
    try {
      html = await drawPage(broken, scope, { status });
    } catch (err) {
      threw = err.message;
    }
    check(`${scope}: the Usage page is drawn with a date in it that cannot be`, !threw && /usage__foot/.test(html) && (scope === 'coarena' ? /CoArena(?:&#39;|')s figures could not be shown/.test(html) && /Free use today · CoArena/.test(html) : !/could not be shown/.test(html)), threw || html.length);
    if (scope === 'all') check('  with every provider\'s parts, CoArena\'s bar drawn without a reset nobody stated', /Balance Runcrate reports: \$3\.25/.test(html) && /Balance OrcaRouter reports: \$20\.00/.test(html) && /Free model requests today/.test(html) && /Free use today · CoArena<\/span><span class="usage__limit-sub">as CoArena reports it</.test(html), (html.match(/Free use today · CoArena[^/]*\/span><span[^>]*>[^<]*/) || [''])[0]);
  }
  // Whatever it is that cannot be drawn: that provider's part of the money, and no other's.
  const trap = { ...report, live: { ...report.live, runcrate: [{ ...report.live.runcrate[0], get workspace() { throw new Error('no such figure'); } }] } };
  const trapped = await drawPage(trap, 'all', { status }).catch((err) => err.message);
  check('a figure that cannot be drawn in one provider\'s money costs that part and no other', /Runcrate(?:&#39;|')s figures could not be shown/.test(trapped) && /Spent today, as CoArena reports it: \$0\.25 of \$1\.00/.test(trapped) && /Balance OrcaRouter reports/.test(trapped) && /usage__foot/.test(trapped), String(trapped).slice(0, 100));
  check('  said in Vietnamese', /Không hiển thị được số liệu của CoArena/.test(await drawPage(broken, 'coarena', { language: 'vi', status })));
  const free = await import('../public/js/free-allowances.js');
  const rows = (await usage.deploymentFigures({ env: Object.fromEntries(TABLE.map((id) => [ENTRY(id).envKey, KEYS[id]])), fetchImpl: answering() })).map((row) => (row.provider === 'coarena' ? { ...row, figures: { ...row.figures, resetsAt: 1e20 }, refusal: { why: 'terms', at: 'x', until: 'y' } } : row));
  await speak('en');
  let admin = '';
  try {
    admin = free.providersHtml(rows, true);
  } catch (err) {
    admin = err.message;
  }
  check('the administrators\' page too: CoArena\'s row says so, and the others are there', /CoArena(?:&#39;|')s figures could not be shown/.test(admin) && ['OpenRouter', 'OrcaRouter', 'Runcrate'].every((name) => admin.includes(`${name} reports`)), admin.slice(0, 120));
  await hush();
}

section('the model browser: a tab and a name for every provider');
{
  const models = await import('../public/js/models.js');
  const html = read('public/index.html');
  for (const id of EVERY) {
    const tab = new RegExp(`<button class="seg__btn" data-provider="${id}"[^>]*>([^<]+)</button>`).exec(html)?.[1];
    check(`${id}: its tab and its name`, models.LIBRARY.has(id) && tab === FACT(id)?.label && models.PROVIDER_LABEL[id] === FACT(id)?.label, `${tab} / ${models.PROVIDER_LABEL[id]}`);
  }
}

section('suggestions: the order comes from the table');
{
  const { routerOrder } = await load('../server/recommend.js');
  const { ROUTERS } = await import('../server/modelRoutes.js');
  for (const kind of ['free', 'paid']) {
    const ranked = [...ROUTERS].sort((a, b) => (ENTRY(a).routeRank?.[kind] ?? 99) - (ENTRY(b).routeRank?.[kind] ?? 99));
    check(`${kind}: every router, in its entries' order`, ROUTERS.every((id) => Number.isInteger(ENTRY(id).routeRank?.[kind])) && same(routerOrder?.(kind), ranked), JSON.stringify(routerOrder?.(kind) ?? null));
  }
  check('  the owner\'s rule holds: free through OrcaRouter first, paid through OpenRouter first', same(routerOrder?.('free'), ['orcarouter', 'openrouter']) && same(routerOrder?.('paid'), ['openrouter', 'orcarouter']));
  check('  and recommend.js types no order by hand', !/\[\s*'(?:openrouter|orcarouter)'\s*,\s*'(?:openrouter|orcarouter)'\s*\]/.test(read('server/recommend.js')));
}

section('pictures: free vision models of every provider in the library, pictures sent as data URLs');
{
  const row = (provider, model, extra = {}) => ({ id: `${provider}/${model}`, provider, model, family: 'other', label: model, context: 128_000, priceIn: 0, priceOut: 0, isFree: true, vision: true, ...extra });
  await store.upsertModels(TABLE.map((id) => row(id, `${id}-sees`)));
  const { visionEngines } = await import('../server/vision.js');
  const { setPrefs } = await import('../server/settings.js');
  for (const id of TABLE) {
    const user = await newUser({ [id]: KEYS[id] });
    await setPrefs(user.id, { providerPrivacy: 'standard' }).catch(() => {});
    const engines = (await visionEngines(user.id)).map((entry) => entry.provider);
    const kept = registry.mayBeLent?.(id) !== true;
    check(`${id}: ${kept ? 'is never lent as eyes: nobody chose it, and it is no suggestion' : 'its free vision model is lent to an account with its key'}`, kept ? !engines.includes(id) : engines.includes(id), engines.join() || '(none)');
  }
  const sent = [];
  for (const id of TABLE) {
    const fake = fakeOpenAI({ base: ENTRY(id).baseURL });
    const restore = serve([fake]);
    try {
      const { streamCompletion } = await import('../server/providers/index.js');
      const user = await newUser({ [id]: KEYS[id] });
      for await (const _ of streamCompletion({ userId: user.id, entry: { id: `${id}/sees`, provider: id, model: 'sees', label: 'Sees', context: 128_000, maxOutput: 1_000, price: { in: 0, out: 0 }, tags: ['free'], vision: true }, system: 'x', messages: [{ role: 'user', text: 'Look.', parts: [{ type: 'text', text: 'Look.' }, { type: 'image', mime: 'image/png', data: 'aGVsbG8=' }] }], privacy: 'standard', maskPersonal: false, effort: 'low' })) { /* read */ }
    } catch (err) {
      sent.push([id, err.message]);
    } finally {
      restore();
    }
    const urls = JSON.stringify(fake.chats()[0]?.body?.messages || []).match(/"url":"([^"]{0,30})/g) || [];
    check(`${id}: a picture goes as a data URL, never a link (CoArena's rows say image_url: false)`, urls.length > 0 && urls.every((url) => /"url":"data:image\/png;base64/.test(url)), urls.join() || JSON.stringify(sent.at(-1) || null));
  }
}

section('choosing a model: the live minute\'s ceiling, and models the provider has turned off');
{
  const tiers = await import('../server/freeTier.js');
  const { refreshLibrary, browse, resolve } = await import('../server/models.js');
  const { streamCompletion } = await import('../server/providers/index.js');
  const coarenaRow = (id, extra = {}) => ({ id, name: id, context_length: 200_000, pricing: { prompt: '0.18', completion: '0.72' }, capabilities: { vision: false, tools: true, efforts: ['low', 'high'], image_url: false, image_base64: true }, ...extra });
  const keyAnswer = (off, perMinute = { key: 12, account: 8, model: 10 }) => ({ data: { ...LIVE['https://coarena.ai/api/v1/key'].data, limits: { ...LIVE['https://coarena.ai/api/v1/key'].data.limits, requests_per_minute_key: perMinute.key, requests_per_minute_account: perMinute.account, requests_per_minute_model: perMinute.model }, switches: { api: 'on', models_off: off } } });
  const routes = { '/key': keyAnswer(['glm-5-3-flash', 'kimi-k3']) };
  // A longer prompt costs more from a length its row states (`pricing.overrides`), as CoArena's list has it.
  const dearer = { pricing: { prompt: '0.18', completion: '0.72', overrides: [{ min_prompt_tokens: 256_000, prompt: '0.54', completion: '2.16' }, { min_prompt_tokens: 128_000, prompt: '0.36', completion: '1.44' }] } };
  // The same prices in the unit CoArena's list used from 2026-12-03 (per token): Gemini's row, where Kimi's keeps the per-million one.
  const dearerPerToken = { pricing: { prompt: '0.00000018', completion: '0.00000072', overrides: [{ min_prompt_tokens: 256_000, prompt: '0.00000054', completion: '0.00000216' }, { min_prompt_tokens: 128_000, prompt: '0.00000036', completion: '0.00000144' }] } };
  const coarena = fakeOpenAI({ base: ENTRY('coarena').baseURL, models: ['gpt-6-luna', 'gemini-3-8-flash', 'kimi-k3', 'glm-5-3-flash'].map((id) => coarenaRow(id, id === 'gemini-3-8-flash' ? dearerPerToken : id === 'kimi-k3' ? dearer : {})), routes });
  const runcrate = fakeOpenAI({ base: ENTRY('runcrate').baseURL, models: [] });
  const lists = [coarena, runcrate, fakeOpenAI({ base: 'https://openrouter.ai/api/v1', models: [] }), fakeOpenAI({ base: 'https://api.orcarouter.ai/v1', models: [] }), fakeOpenAI({ base: 'https://api.orcarouter.ai/api' })];
  const minute = async () => (await tiers.freeTierReport()).services.find((row) => row.service === 'coarena_minute')?.limit;
  const shown = async (user) => (await browse({ provider: 'coarena', limit: 600 }, user ? { userId: user.id } : undefined)).models.map((model) => model.model).filter((id) => ['gpt-6-luna', 'gemini-3-8-flash', 'kimi-k3', 'glm-5-3-flash'].includes(id)).sort();
  const DEPLOY = `coa_${'Mv6bN3xZ1q'.repeat(3)}Mv`;
  const keyReads = () => coarena.seen.filter((request) => request.path === '/key');
  check('with no key to ask on, the minute\'s ceiling is the fallback, 9', (await minute()) === 9, await minute());
  process.env.COARENA_API_KEY = DEPLOY;
  const restore = serve(lists);
  try {
    await refreshLibrary();
    check('refreshing the catalogue asks CoArena\'s key address once, on the deployment\'s key', keyReads().length === 1 && keyReads()[0].headers.get('authorization') === `Bearer ${DEPLOY}`, keyReads().length);
    check('  and the minute\'s ceiling is the smallest of its three limits, less one', (await minute()) === 7, await minute());
    // Not within the last seconds of a minute, and from nothing: the count must not turn mid-check.
    const { periodOf } = await import('../server/freeTierPeriod.js');
    if (Date.now() % 60_000 > 50_000) await new Promise((done) => setTimeout(done, 60_000 - (Date.now() % 60_000) + 50));
    const bucket = `free:coarena_minute:${periodOf('minute').key}`;
    await store.addToCounter(bucket, -(Number(await store.readCounter(bucket)) || 0), periodOf('minute').ends);
    const taken = [];
    for (let i = 0; i < 8; i += 1) {
      const share = await tiers.takeProviderCall('coarena');
      taken.push(share.ok ? 'ok' : share.per);
      await share.release?.();
    }
    check('  which the deployment\'s requests are held to, with nothing asked again', same(taken, [...Array(7).fill('ok'), 'minute']) && keyReads().length === 1, taken.join());
    process.env.COARENA_FREE_MINUTE = '4';
    check('  a figure the owner set wins', (await minute()) === 4, await minute());
    delete process.env.COARENA_FREE_MINUTE;
    const kept = JSON.stringify(await store.getSetting('provider_live'));
    check('  kept against a hash of the key, never the key', kept.includes('"perMinute":8') && !kept.includes(DEPLOY), kept);
    process.env.COARENA_API_KEY = `coa_${'Other7key9'.repeat(3)}Ot`;
    check('  and not used for another key: its limits are its own', (await minute()) === 9, await minute());
    process.env.COARENA_API_KEY = DEPLOY;

    // Context, price, effort levels, tools and sight come from its own row, and the higher price of a long prompt with them.
    const listedRow = await store.getSharedModel('coarena/kimi-k3');
    const kimi = await resolve('coarena/kimi-k3');
    check('a model\'s context, price and effort levels are its row\'s', Number(listedRow?.context) === 200_000 && Number(listedRow?.price_in) === 0.18 && Number(listedRow?.price_out) === 0.72 && listedRow?.efforts === 'low,high' && kimi.context === 200_000, JSON.stringify([listedRow?.context, listedRow?.price_in, listedRow?.efforts]));
    check('  and what a long prompt costs, from the length its row states, shortest first', same(kimi.priceOver, [{ from: 128_000, in: 0.36, out: 1.44 }, { from: 256_000, in: 0.54, out: 2.16 }]), JSON.stringify(kimi.priceOver ?? null));
    check('  a row with none has none', (await resolve('coarena/gpt-6-luna')).priceOver == null);
    const { estimateCost } = await import('../server/providers/catalog.js');
    const cost = (input) => estimateCost(kimi, { input, output: 1_000_000 });
    check('  a turn is estimated at the price its prompt\'s length costs', Math.abs(cost(127_999) - (0.127999 * 0.18 + 0.72)) < 1e-9 && Math.abs(cost(128_000) - (0.128 * 0.36 + 1.44)) < 1e-9 && Math.abs(cost(300_000) - (0.3 * 0.54 + 2.16)) < 1e-9, [cost(127_999), cost(128_000), cost(300_000)].join());
    const models = await import('../public/js/models.js');
    const { markedPrice } = await import('../server/pricing.js');
    const inList = (await browse({ provider: 'coarena', limit: 600 }, { userId: (await newUser({ coarena: KEYS.coarena })).id })).models.find((model) => model.model === 'gemini-3-8-flash');
    check('  the picker is given the higher price as it is charged', same(inList?.priceOver?.[0], { from: 128_000, price: markedPrice({ in: 0.36, out: 1.44 }) }), JSON.stringify(inList?.priceOver ?? null));
    const line = models.priceLine?.({ ...inList, isFree: false }) || '';
    check('  and says it beside the price, with the length it starts at', /128K/.test(line) && line.includes((markedPrice({ in: 0.36, out: 1.44 }).in).toFixed(3).replace(/0+$/, '')) && /256K/.test(line), line);
    const million = models.priceLine?.({ isFree: false, price: { in: 1, out: 2 }, priceOver: [{ from: 1_048_576, price: { in: 3, out: 4 } }, { from: 1_500_000, price: { in: 5, out: 6 } }] }) || '';
    check('  a million is said as one', /from 1M tokens/.test(million) && /from 1\.5M tokens/.test(million) && !/1000K|1049K/.test(million), million);
    const edge = models.priceLine?.({ isFree: false, price: { in: 1, out: 2 }, priceOver: [999_499, 999_500, 999_999].map((from) => ({ from, price: { in: 3, out: 4 } })) }) || '';
    check('  and so is what rounds to one', (edge.match(/from 1M tokens/g) || []).length === 2 && /from 999K tokens/.test(edge) && !/1000K/.test(edge), edge);
    check('  and nothing of the kind where there is none', !/K tokens/.test(models.priceLine?.({ isFree: false, price: { in: 1, out: 2 }, priceOver: null }) ?? '128K tokens'));

    // Models it has off are hidden from whoever is choosing, and stay in the library: off is not gone.
    const rider = await newRider();
    check('the models it has off are hidden from the browser', same(await shown(rider), ['gemini-3-8-flash', 'gpt-6-luna']), (await shown(rider)).join());
    check('  and are not taken for withdrawn: nobody is moved off one', (await resolve('coarena/kimi-k3')).id === 'coarena/kimi-k3' && !(await resolve('coarena/kimi-k3')).retiredFrom);

    // A person's own key: what it says hides for them, and changes nothing for anybody else.
    const own = await newUser({ coarena: KEYS.coarena });
    await usage.usageReport(own, { fetchImpl: answering({ 'https://coarena.ai/api/v1/key': keyAnswer(['gemini-3-8-flash']) }) });
    check('a person\'s own key decides for them, once it has been asked', same(await shown(own), ['glm-5-3-flash', 'gpt-6-luna', 'kimi-k3']), (await shown(own)).join());
    check('  and for nobody else', same(await shown(rider), ['gemini-3-8-flash', 'gpt-6-luna']), (await shown(rider)).join());

    // Several keys: an account that still has it on is a key it works on.
    const { addApiKey: addKey, noteModelsOff: note } = await import('../server/settings.js');
    const several = await newUser({ coarena: KEYS.coarena });
    const other = `coa_${'Yt2rE3wQ4a'.repeat(3)}Yt`;
    await addKey(several.id, 'coarena', other);
    await note(several.id, 'coarena', KEYS.coarena, ['gemini-3-8-flash', 'kimi-k3']);
    check('a model off on one of a person\'s two keys, the other not asked, is shown', (await shown(several)).includes('gemini-3-8-flash'), (await shown(several)).join());
    await note(several.id, 'coarena', other, ['kimi-k3']);
    check('  off on both is hidden, off on one is shown', same(await shown(several), ['gemini-3-8-flash', 'glm-5-3-flash', 'gpt-6-luna']), (await shown(several)).join());

    // A refusal as turned off: hidden until the catalogue is read again.
    const turn = async (user, model) => {
      const entry = { id: `coarena/${model}`, provider: 'coarena', model, label: model, context: 128_000, maxOutput: 1_000, price: { in: 0.1, out: 0.2 }, tags: ['free'] };
      let error = null;
      try {
        for await (const _ of streamCompletion({ userId: user.id, entry, system: 'x', messages: [{ role: 'user', text: 'Hi' }], privacy: 'standard', maskPersonal: false, effort: 'low', sleep: async () => {} })) { /* read */ }
      } catch (err) {
        error = err;
      }
      return error;
    };
    process.env.COARENA_FREE_MINUTE = '1000';
    coarena.queue({ refuse: { status: 400, body: { error: { code: 'model_off', message: 'off' } } } });
    const refusedOwn = await turn(own, 'kimi-k3');
    check('a model_off refusal on a person\'s key hides that model for them', refusedOwn?.code === 'model_off' && same(await shown(own), ['glm-5-3-flash', 'gpt-6-luna']), (await shown(own)).join());
    await turn(rider, 'gpt-6-luna');
    check('  on the shared key, for everyone who rides it', same(await shown(rider), ['gemini-3-8-flash']) && same(await shown(await newRider()), ['gemini-3-8-flash']), (await shown(rider)).join());
    routes['/key'] = keyAnswer([]);
    await refreshLibrary();
    check('  until the catalogue is refreshed: then it is shown again', same(await shown(rider), ['gemini-3-8-flash', 'glm-5-3-flash', 'gpt-6-luna', 'kimi-k3']) && same(await shown(own), ['gemini-3-8-flash', 'glm-5-3-flash', 'gpt-6-luna', 'kimi-k3']), `${await shown(rider)} | ${await shown(own)}`);

    // The address not answering: the figures last read stand.
    routes['/key'] = 503;
    delete process.env.COARENA_FREE_MINUTE;
    await refreshLibrary();
    check('a key address that does not answer leaves the figures last read', (await minute()) === 7, await minute());

    // A key checked when it is added says the same, at once.
    const { intakeKey } = await import('../server/keyIntake.js');
    process.env.KEY_CHECKS = 'on';
    const added = await newUser();
    await intakeKey(added.id, 'coarena', `coa_${'Rv4wX7yZ0a'.repeat(3)}Rv`, { fetchImpl: async () => new Response(JSON.stringify(keyAnswer(['gpt-6-luna'])), { status: 200, headers: { 'content-type': 'application/json' } }) });
    process.env.KEY_CHECKS = 'off';
    check('a key added just now already hides what it said is off', same(await shown(added), ['gemini-3-8-flash', 'glm-5-3-flash', 'kimi-k3']), (await shown(added)).join());
  } finally {
    restore();
    delete process.env.COARENA_API_KEY;
    delete process.env.COARENA_FREE_MINUTE;
  }
}

section('who reads which rule (1.36.1): every reader of `onlyWhenPicked`, `mayBeChosenFor` and the two flags split from it, each opened or kept shut');
{
  // The owner, 2026-12-03 ("Cho CoArena vào gợi ý", "Khách cũng dùng CoArena"): CoArena may be suggested, fallen back to,
  // and run for a guest. Not asked about, so shut as before: the eyes lent to a model that cannot see, and the new-models
  // news. CoArena's entry says each with a flag of its own (registry.js): `keepsWhatItIsSent` (the picker's note, the
  // privacy page, a kept pick) and `neverLent` (`mayBeLent`). Each reader is named by the file and the top-level
  // declaration it is in; a reader added anywhere, or one moved, fails here until it is put in one list or the other.
  const sources = ['server', 'public/js', 'worker', 'scripts'].flatMap((dir) =>
    fs.existsSync(new URL(`../${dir}/`, import.meta.url))
      ? fs.readdirSync(new URL(`../${dir}/`, import.meta.url), { recursive: true }).map((file) => `${dir}/${String(file).replace(/\\/g, '/')}`).filter((file) => /\.(?:m?js)$/.test(file))
      : [],
  );
  const readersOf = (name) => {
    const found = new Set();
    const word = new RegExp(`\\b${name}\\b`);
    for (const file of sources) {
      const text = read(file);
      if (!word.test(text)) continue;
      let owner = '(top)';
      for (const line of text.split('\n')) {
        const declared = /^(?:export\s+)?(?:async\s+)?(?:function\*?\s+|const\s+|let\s+)([A-Za-z_$][\w$]*)/.exec(line);
        if (declared) owner = declared[1];
        // Comments, doc blocks and imports say a name; they do not read it. Nor does the definition itself, nor an
        // entry that sets the flag.
        if (/^\s*(?:\/\/|\/\*|\*)/.test(line) || /^import\s/.test(line) || new RegExp(`^\\s*${name}\\s*:`).test(line)) continue;
        const code = line.replace(/\s\/\/\s.*$/, '');
        if (!word.test(code) || owner === name) continue;
        found.add(`${file}:${owner}`);
      }
    }
    return [...found].sort();
  };
  // Each reader and what it does now. "opens": it may choose CoArena (1.36.1). "shut": it never does.
  // "as the note says": the picker's note, which stays as it is (the owner, 2026-11-25: a kept pick only while it is the default).
  const READERS = {
    onlyWhenPicked: {
      'server/providers/registry.js:mayBeChosenFor': 'the one rule every chooser asks; no entry sets the flag since 1.36.1',
    },
    mayBeChosenFor: {
      'server/guests.js:guestMayRun': 'opens: a guest runs a free CoArena model',
      'server/guests.js:guestModelAllowed': 'opens: a guest may ask for one',
      'server/recommend.js:PICK_PROVIDERS': 'opens: CoArena has a per-provider pick',
      'server/recommend.js:suggestable': 'opens: the administrators are offered its models',
      'server/recommend.js:setRecommended': 'opens: top 1, 2, 3 and the paid one may be CoArena\'s',
      'server/recommend.js:setProviderPick': 'opens: the CoArena pick is set',
      'server/recommend.js:mayChooseFor': 'the account side asks it through mayChooseFor, which adds the account\'s provider privacy',
      'server/sharedKeys.js:spendWarning': 'opens: the boot warning counts its key among the guests\' free ones',
      'server/providers/registry.js:mayBeLent': 'shut: lending is narrower than choosing',
      'server/providers/registry.js:keptPick': 'as the note says',
    },
    // What is chosen for one account (review round 1, I-1): `mayBeChosenFor`, and never a provider that keeps what it is
    // sent for a Strict account, nor for one not yet agreed to privacy-2026-12-03 (settings.js providerStatus `chosenUnasked`;
    // the final review, I-1). "Not for a Strict account" below means both.
    mayChooseFor: {
      'server/recommend.js:pickRoute': 'opens: a suggestion is routed to it (not for a Strict account)',
      'server/recommend.js:followable': 'opens: a CoArena key kept is followed (not for a Strict account)',
      'server/recommend.js:providerPick': 'opens: its pick is read (not for a Strict account)',
      'server/recommend.js:fallbackFor': 'opens: a turn falls back to it (`allowed`; not for a Strict account)',
      'server/recommend.js:keyToOfferFor': 'opens: the key card may offer its key (`mayOffer`; not for a Strict account)',
      'server/recommend.js:recommendedWithLabels': 'opens: the picker and the guide mark it suggested (not for a Strict account)',
      'server/settings.js:usableDefaultModel': 'opens: an account\'s default (not for a Strict account)',
    },
    chosenUnasked: {
      'server/recommend.js:mayChooseFor': 'the one reader',
    },
    neverLent: {
      'server/providers/registry.js:mayBeLent': 'shut: the one reader',
    },
    mayBeLent: {
      'server/vision.js:visionEngines': 'shut: never the eyes lent to a model that cannot see',
      'server/modelNews.js:pendingAnnouncement': 'shut: never the new-models news',
    },
    keepsWhatItIsSent: {
      'server/providers/registry.js:keptPick': 'as the note says',
      'server/settings.js:providerStatus': 'shut for a Strict account, and for one not yet agreed to privacy-2026-12-03: `chosenUnasked` is false',
    },
  };
  for (const [name, expected] of Object.entries(READERS)) {
    const found = readersOf(name);
    const unaccounted = found.filter((reader) => !Object.hasOwn(expected, reader));
    const gone = Object.keys(expected).filter((reader) => !found.includes(reader));
    check(`${name}: every reader is accounted for, opened or shut`, !unaccounted.length && !gone.length, `not in a list: ${unaccounted.join(', ') || '—'}; listed but not found: ${gone.join(', ') || '—'}`);
  }
  // Nothing decides by CoArena's name instead of asking one of these: the guest picker (guest.js) and the guide's own list
  // (onboarding.js) each held such a copy until 1.36.1. The table's entry itself, and the live check's figures, are the
  // only code that names it.
  // Every way of asking by name (review round 1, Minor 6): a comparison, a `case`, `startsWith`/`includes` on the name, and a
  // regular expression that tests for it. Naming it in a list or a table (PICK_PROVIDERS, NO_CREDIT_SIGNAL, freeTier.js's
  // ceilings, provider-facts.js) is no decision, and not matched.
  const BY_NAME = /[!=]==?\s*['"`]coarena\b|['"`]coarena['"`]\s*[!=]==?|\bcase\s+['"`]coarena['"`]|\.(?:startsWith|includes)\(\s*['"`]coarena|\/[^/\n]*coarena[^/\n]*\/[a-z]*\.test\(/;
  const byName = sources.filter((file) => !['server/providers/registry.js', 'scripts/providers-check.mjs'].includes(file)).flatMap((file) => read(file).split('\n').filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line) && BY_NAME.test(line)).map(() => file));
  check('no code decides by CoArena\'s name: each asks the rule', byName.length === 0, [...new Set(byName)].join());
  check('  and the guard sees each way of asking', ["if (provider === 'coarena')", "case 'coarena':", "id.startsWith('coarena/')", "if (list.includes('coarena'))", '/coarena/i.test(id)', "'coarena' !== provider"].every((line) => BY_NAME.test(line)) && !["const PICK = ['runcrate', 'coarena'];", "coarena: { per: 'day' }", "new Set(['google', 'coarena'])"].some((line) => BY_NAME.test(line)));
  // CoArena's POST /limits/requests asks it to raise the account's limits: the brief's stays-shut path (review round 1, Minor
  // 7). Nothing the app runs calls it; the key-recording script stops it in its window (test/record-keys).
  const asksForMore = sources.filter((file) => /^(?:server|worker|public\/js)\//.test(file)).filter((file) => read(file).split('\n').some((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line) && /limits\/requests/.test(line)));
  check('nothing under server/, worker/ or public/js/ calls CoArena\'s /limits/requests', asksForMore.length === 0 && sources.some((file) => file.startsWith('server/')), asksForMore.join());
  // The flags, for CoArena and no other, and the picker's note on the providers that keep what they are sent and no other.
  check('CoArena keeps what it is sent and is never lent; no other provider is either', same(TABLE.filter((id) => registry.keepsWhatItIsSent?.(id)), ['coarena']) && same(TABLE.filter((id) => !registry.mayBeLent?.(`${id}/x`)), ['coarena']) && registry.keepsWhatItIsSent?.('coarena/gpt-6-luna') === true && registry.mayBeLent?.('auto') === true && registry.mayBeLent?.('anthropic/claude-opus-5') === true);
  check('  the model picker\'s note is on exactly the providers that keep what they are sent', TABLE.every((id) => !!FACT(id)?.pickNote === registry.keepsWhatItIsSent?.(id)), TABLE.map((id) => `${id}:${!!FACT(id)?.pickNote}`).join());
}

section('CoArena (1.36.1): suggested, fallen back to and run for a guest like any provider; what the picker says before the press, and what stays shut, as before');
{
  // The owner, 2026-12-03 ("Cho CoArena vào gợi ý", "Khách cũng dùng CoArena"): this reverses the ruling of 2026-11-23
  // ("Only if they pick it") for suggestions, fallbacks, an account's default and guests. Not asked about, so as before:
  // Auto is OpenRouter's router, the eyes lent to a model that cannot see and the new-models news never take CoArena, and a
  // CoArena pick kept for later runs only while it is the default (the picker's note).
  check('no entry is used only when picked any more', same(TABLE.filter((id) => ENTRY(id).onlyWhenPicked === true), []));
  check('  and the one question every chooser asks says yes to CoArena', registry.mayBeChosenFor?.('coarena/gpt-6-luna') === true && registry.mayBeChosenFor?.('runcrate/x') === true && registry.mayBeChosenFor?.('auto') === true && registry.mayBeChosenFor?.('anthropic/claude-opus-5') === true);
  const LUNA = 'coarena/gpt-6-luna';
  const KIMI = 'coarena/kimi-k3';
  const FLASH = 'runcrate/DeepSeek-V4.1-Flash';
  const released = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();
  const listed = (id, isFree, releasedAt) => ({ id, provider: id.split('/')[0], model: id.slice(id.indexOf('/') + 1), family: 'other', label: id.split('/').pop(), context: 128_000, priceIn: 0.1, priceOut: 0.2, isFree, vision: true, releasedAt });
  // The newest of everything is CoArena's: a chooser that takes the newest would take it.
  await store.upsertModels([listed(LUNA, true, released(0)), listed(KIMI, false, released(0)), listed(FLASH, true, released(2)), listed('runcrate/DeepSeek-V4.1', false, released(2))]);
  const only = await newUser({ coarena: KEYS.coarena });
  const both = await newUser({ coarena: KEYS.coarena, runcrate: KEYS.runcrate });
  const recommend = await import('../server/recommend.js');
  const status = async (user) => providerStatus(user.id);
  const refusedBy = (promise) => promise.then(() => 'taken', (err) => err.message);

  // 1. Auto.
  const { pickAutoModel, resolveForUser, NO_AUTO_MESSAGE } = await import('../server/autoPick.js');
  check('Auto: not on an account whose only key is CoArena\'s', (await pickAutoModel(only.id)) === null && (await refusedBy(resolveForUser(only.id, 'auto'))) === NO_AUTO_MESSAGE);
  const withRouter = await newUser({ coarena: KEYS.coarena, openrouter: KEYS.openrouter });
  check('  and with OpenRouter\'s beside it, Auto is OpenRouter\'s', (await pickAutoModel(withRouter.id))?.provider === 'openrouter');

  // 2. The administrators' four suggestions (test/new-providers holds what may be set, and what is refused).
  for (const choice of [{ free: LUNA }, { free: 'auto', freeSecond: LUNA }, { free: 'auto', freeThird: LUNA }]) check(`an administrator may suggest it (${Object.keys(choice).pop()})`, (await refusedBy(recommend.setRecommended(choice))) === 'taken', await refusedBy(recommend.setRecommended(choice)));
  // Not its paid one as the best paid model (the owner, 2026-12-03, "Từ chối, nói rõ lý do"): its keys never say whether they
  // have credit, so it could never be given (recommend.js paidNeverGiven; test/new-providers holds the sentence).
  check('  but never its paid one as the best paid model, which nobody could be given', /does not say whether a key has credit/.test(await refusedBy(recommend.setRecommended({ free: 'auto', paid: KIMI }))));
  const offered = [listed(LUNA, true), listed(FLASH, true)].map((row) => ({ ...row, is_free: true }));
  check('  and it is among what an administrator is offered to choose from', same(recommend.suggestable?.(offered)?.map((row) => row.id), [LUNA, FLASH]) && /suggestable\(free\)/.test(read('server/app.js')) && /suggestable\(paid\)/.test(read('server/app.js')));
  check('  with a pick of its own beside the other providers\'', same(recommend.PICK_PROVIDERS, ['openrouter', 'orcarouter', 'google', 'runcrate', 'coarena']), JSON.stringify(recommend.PICK_PROVIDERS));

  // 3. A CoArena suggestion is made to an account that can run it, and marked in the picker.
  await store.setSetting('recommended_models', { free: LUNA, freeSecond: FLASH, paid: KIMI, version: 'coarena' });
  check('a CoArena suggestion is made to an account whose key is CoArena\'s', (await recommend.suggestionFor(await status(only)))?.id === LUNA, JSON.stringify(await recommend.suggestionFor(await status(only))));
  check('  and to one that holds another provider\'s too, first as it is top 1', (await recommend.suggestionFor(await status(both)))?.id === LUNA);
  const marks = await recommend.recommendedWithLabels(await status(both));
  // Its paid one, stored as the best paid model before that was refused, is read as none: nothing marks it.
  check('  and the picker marks it as suggested; its paid one stored as the best paid model is not marked', marks.free?.id === LUNA && marks.paid === null && marks.freeSecond?.id === FLASH, JSON.stringify(marks));

  // 4. The free fallback when a model stops answering.
  // Task 5c: one function chooses what a model that cannot run gives way to.
  const gaveWay = (await recommend.fallbackFor(await status(both), { failed: 'openrouter/lab/model:free', reason: 'no_key' })).map((c) => c.id);
  const onlyWay = (await recommend.fallbackFor(await status(only), { failed: FLASH, reason: 'no_credit' })).map((c) => c.id);
  check('the fallback: the free suggestions in order, CoArena\'s among them, never the paid one', same(gaveWay, [LUNA, FLASH]) && same(onlyWay, [LUNA]), JSON.stringify([gaveWay, onlyWay]));

  // 5. The default model of somebody who has chosen none: as the suggestion is, else the newest free model of a provider
  // its keys reach, in the table's order.
  await store.setSetting('recommended_models', { free: 'auto', freeSecond: null, paid: null, version: 'after' });
  const firstOnly = (await getPrefs(only.id)).defaultModel;
  const firstBoth = (await getPrefs(both.id)).defaultModel;
  check('the default of an account that chose none, whose only key is CoArena\'s: CoArena\'s newest free model', firstOnly === LUNA && (await getPrefs(only.id)).pickNeeded === undefined, firstOnly);
  check('  and with Runcrate\'s beside it, Runcrate\'s, which the table lists first', String(firstBoth).startsWith('runcrate/'), firstBoth);
  // The owner, 2026-12-03 ("Tự chọn model free mới nhất"; the final review, I-3): kept, and said. The preferences name the
  // provider whose newest free model it is, so the guide can say what is used until one is picked (onboarding.js), for any
  // own provider; nothing when a suggestion is the default, when the account chose, or when nothing can be chosen.
  check('    the preferences say whose newest free model it is: CoArena\'s, Runcrate\'s', (await getPrefs(only.id)).newestFreeOf === 'coarena' && (await getPrefs(both.id)).newestFreeOf === 'runcrate', JSON.stringify([(await getPrefs(only.id)).newestFreeOf, (await getPrefs(both.id)).newestFreeOf]));
  {
    const { setPrefs: pick } = await import('../server/settings.js');
    const picker = await newUser({ coarena: KEYS.coarena });
    const before = (await getPrefs(picker.id)).newestFreeOf;
    const saved = await pick(picker.id, { defaultModel: LUNA });
    const onAuto = await newUser({ openrouter: KEYS.openrouter });
    check('    and nothing once the account picks a model, nor where the suggestion is its default', before === 'coarena' && saved.newestFreeOf === undefined && (await getPrefs(picker.id)).newestFreeOf === undefined && (await getPrefs(onAuto.id)).defaultModel === 'auto' && (await getPrefs(onAuto.id)).newestFreeOf === undefined, JSON.stringify([before, saved.newestFreeOf, (await getPrefs(onAuto.id)).defaultModel]));
  }

  // Where nothing can be chosen though the account holds a key (no list read yet), that is said — not that a key for
  // another provider is missing.
  const { PICK_A_MODEL } = await load('../server/autoPick.js');
  const { runAgent: runOn } = await import('../server/agent.js');
  const asks = async (person, modelId, keep = {}) => {
    const own = await store.createChat(person.id, { id: `c-pick-${person.id}-${Math.random().toString(36).slice(2, 7)}`, title: 'Pick' });
    await store.appendMessage(person.id, own.id, { id: `m-${own.id}`, role: 'user', text: 'Hello.' });
    const seen = [];
    const sent = [];
    await runOn({ userId: person.id, user: person, chatId: own.id, ...(modelId ? { modelId } : {}), emit: (type, payload) => seen.push({ type, payload }), stream: async function* (opts) {
      sent.push(opts.entry.id);
      yield { type: 'text', delta: 'Hi.' };
      yield { type: 'done', stopReason: 'stop', stop: { kind: 'end_turn', raw: 'stop', message: null, detail: null }, toolCalls: [], usage: { input: 1, output: 1 } };
    }, ...keep });
    return { error: seen.find((one) => one.type === 'error')?.payload || null, sent };
  };
  const unasked = await asks(only, null);
  check('    an account whose only key is CoArena\'s is not asked to pick: its first message goes to its default', !unasked.error && same(unasked.sent, [LUNA]), JSON.stringify(unasked));
  const { translateMessage: inVi } = await import('../server/i18n/index.js');
  check('    the sentence that asks, in Vietnamese too', !!PICK_A_MODEL && inVi(PICK_A_MODEL, 'vi') !== PICK_A_MODEL && /chọn/.test(inVi(PICK_A_MODEL, 'vi')), PICK_A_MODEL && inVi(PICK_A_MODEL, 'vi'));
  const picked = await asks(only, LUNA);
  check('    one sent with a CoArena model goes there', !picked.error && same(picked.sent, [LUNA]), JSON.stringify(picked));
  const askedClaude = await asks(only, 'anthropic/claude-haiku-4-5');
  check('    and one sent with a model they chose elsewhere is that model\'s to answer or refuse', askedClaude.error?.code !== 'no_model_picked');
  check('    nobody with another key, or with none, is asked to pick', (await getPrefs(both.id)).pickNeeded === undefined && (await getPrefs((await newUser()).id)).pickNeeded === undefined && (await getPrefs((await newUser({ openrouter: KEYS.openrouter, coarena: KEYS.coarena })).id)).pickNeeded === undefined);
  // No list of its models read yet: nothing can be chosen, though the account holds a key. "None … run on your keys" would
  // be untrue, and the picker may hold nothing to pick: what is said is true of both (review round 2), for any key.
  const listShared = store.listSharedModels;
  store.listSharedModels = async () => [];
  const { setPrefs: choose } = await import('../server/settings.js');
  try {
    for (const keys of [{ coarena: KEYS.coarena }, { runcrate: KEYS.runcrate }, { coarena: KEYS.coarena, runcrate: KEYS.runcrate }, { coarena: KEYS.coarena, orcarouter: KEYS.orcarouter }]) {
      const unread = await newUser(keys);
      const which = Object.keys(keys).join(' and ');
      check(`    an empty library and a ${which} key: the account is told it has one to pick`, (await getPrefs(unread.id)).pickNeeded === true);
      for (const modelId of [null, (await getPrefs(unread.id)).defaultModel]) {
        const told = await asks(unread, modelId);
        check(`      its first message (${modelId ? 'sent with the default' : 'sent with none'}) asks for one, sent nowhere, with nothing said of its keys, and what to do when there is nothing to pick`, told.error?.code === 'no_model_picked' && told.error.message === PICK_A_MODEL && !/on your keys|Anthropic/.test(told.error.message) && /^No model could be chosen for you\. Pick one yourself/.test(told.error.message) && /try again in a minute/.test(told.error.message) && told.sent.length === 0, JSON.stringify(told));
      }
      check('      in Vietnamese', /^Chưa chọn sẵn được model nào cho bạn\. Hãy tự chọn/.test(inVi(PICK_A_MODEL, 'vi')) && /thử lại sau một phút/.test(inVi(PICK_A_MODEL, 'vi')), inVi(PICK_A_MODEL, 'vi'));
    }
    // Review round 1 (I-2): asked only when nothing would take the default's place either. An account holding OpenRouter,
    // none of the top three Auto and its list not read yet: its turn gives way to Auto (Task 5c), as before 1.36.1.
    await store.setSetting('recommended_models', { free: FLASH, freeSecond: null, paid: null, version: 'no-auto' });
    const routerOnly = await newUser({ openrouter: KEYS.openrouter });
    const routerPrefs = await getPrefs(routerOnly.id);
    const routed = await asks(routerOnly, null);
    check('    an empty library and an openrouter key, Auto none of the top three: not asked to pick, and the turn gives way to Auto', routerPrefs.pickNeeded === undefined && routed.error?.code !== 'no_model_picked' && routed.sent.length > 0, JSON.stringify([routerPrefs.pickNeeded, routerPrefs.defaultModel, routed]));
    await store.setSetting('recommended_models', { free: 'auto', freeSecond: null, paid: null, version: 'after' });
    const chooser = await newUser({ coarena: KEYS.coarena });
    check('    and once one is picked, nobody is', (await choose(chooser.id, { language: 'en' })).pickNeeded === true && (await choose(chooser.id, { defaultModel: LUNA })).pickNeeded === undefined && (await getPrefs(chooser.id)).pickNeeded === undefined);
  } finally {
    store.listSharedModels = listShared;
  }
  check('    the page opens the picker for it, and the chip says to choose', /code === 'no_model_picked'[\s\S]{0,120}browser\.open\(/.test(read('public/js/app.js')) && /pickNeeded[\s\S]{0,80}t\('model\.choose'\)/.test(read('public/js/app.js')) && !!en['model.choose'] && !!vi['model.choose']);

  // 5b. Strict provider privacy (review round 1, I-1). Strict is promised as "only providers that keep and train on
  // nothing" (memory.providerPrivacy.strict). Before 1.36.1 a Strict account never reached CoArena unasked, and the owner was
  // not asked about Strict, so that stays: nothing chosen for a Strict account — a suggestion, its default, a fallback, a key
  // followed, the key card, the picker's marks — is a provider that keeps what it is sent (registry.js `keepsWhatItIsSent`).
  // A model the person picked themselves stays theirs.
  {
    const { setPrefs: prefer } = await import('../server/settings.js');
    const strictly = async (keys) => {
      const person = await newUser(keys);
      await prefer(person.id, { providerPrivacy: 'strict' });
      return person;
    };
    await store.setSetting('recommended_models', { free: LUNA, freeSecond: FLASH, paid: null, version: 'strict', byProvider: { coarena: { free: LUNA, paid: null } } });
    const strictOnly = await strictly({ coarena: KEYS.coarena });
    const strictBoth = await strictly({ coarena: KEYS.coarena, runcrate: KEYS.runcrate });
    const plainBoth = await newUser({ coarena: KEYS.coarena, runcrate: KEYS.runcrate });
    // Saved, it is read at once: setPrefs reads the preferences before it writes (which asks the privacy choice for
    // `chosenUnasked`), and must not keep the value from before its own write.
    const { providerPrivacyFor } = await import('../server/settings.js');
    check('Strict, once saved, is what is read at once', (await providerPrivacyFor(strictOnly.id)) === 'strict' && (await providerPrivacyFor(plainBoth.id)) === 'standard');
    const [sOnly, sBoth, plain] = [await status(strictOnly), await status(strictBoth), await status(plainBoth)];
    check('Strict, CoArena top 1 and its own pick, a CoArena key beside a Runcrate one: suggested the next that is not CoArena\'s', (await recommend.suggestionFor(sBoth))?.id === FLASH, JSON.stringify(await recommend.suggestionFor(sBoth)));
    check('  a CoArena key alone: suggested nothing', (await recommend.suggestionFor(sOnly)) === null, JSON.stringify(await recommend.suggestionFor(sOnly)));
    check('  Standard, the same keys: CoArena\'s, as before', (await recommend.suggestionFor(plain))?.id === LUNA, JSON.stringify(await recommend.suggestionFor(plain)));
    const wayOf = async (keys) => (await recommend.fallbackFor(keys, { failed: 'anthropic/claude-opus-5', reason: 'no_key' })).map((c) => c.id);
    check('  its fallback skips CoArena; Standard\'s does not', same(await wayOf(sBoth), [FLASH]) && same(await wayOf(sOnly), []) && same(await wayOf(plain), [LUNA, FLASH]), JSON.stringify([await wayOf(sBoth), await wayOf(sOnly), await wayOf(plain)]));
    const marked = await recommend.recommendedWithLabels(sBoth);
    check('  the picker (and the guide, which reads the same marks) does not mark CoArena\'s as suggested to it', !marked.free && marked.freeSecond?.id === FLASH && (await recommend.recommendedWithLabels(plain)).free?.id === LUNA, JSON.stringify(marked));
    check('  a CoArena key it keeps is not followed', recommend.followable('coarena', sBoth) === false && recommend.followable('coarena', plain) === true && (await recommend.suggestionFor(sBoth, null, { follow: 'coarena' }))?.id === FLASH);
    // The key card: an account holding every other provider's key is offered CoArena's only on Standard.
    const all = { openrouter: KEYS.openrouter, orcarouter: KEYS.orcarouter, google: `AIza${'S'.repeat(35)}`, runcrate: KEYS.runcrate };
    const offerStrict = await recommend.keyToOfferFor(await status(await strictly(all)), 'anthropic/claude-opus-5');
    const offerPlain = await recommend.keyToOfferFor(await status(await newUser(all)), 'anthropic/claude-opus-5');
    check('  the key card does not offer CoArena\'s key to it; to a Standard account it does', offerStrict === null && offerPlain === 'coarena', `${offerStrict} | ${offerPlain}`);
    // Its default, with no suggestion for its keys: never CoArena's newest free model.
    await store.setSetting('recommended_models', { free: 'auto', freeSecond: null, paid: null, version: 'strict-default' });
    const strictDefault = (await getPrefs(strictOnly.id)).defaultModel;
    const plainOnly = await newUser({ coarena: KEYS.coarena });
    check('  its default is not CoArena\'s newest free model, which a Standard account\'s is', !String(strictDefault).startsWith('coarena/') && (await getPrefs(plainOnly.id)).defaultModel === LUNA, `${strictDefault} | ${(await getPrefs(plainOnly.id)).defaultModel}`);
    check('    with Runcrate\'s beside it, Runcrate\'s', String((await getPrefs(strictBoth.id)).defaultModel).startsWith('runcrate/'), (await getPrefs(strictBoth.id)).defaultModel);
    // Its own pick stays its own, and a turn runs there.
    const chosen = await strictly({ coarena: KEYS.coarena });
    await prefer(chosen.id, { defaultModel: LUNA });
    const ran = await asks(chosen, null);
    check('a Strict account that picked a CoArena model itself keeps it, and its turn runs there', (await getPrefs(chosen.id)).defaultModel === LUNA && !ran.error && same(ran.sent, [LUNA]), JSON.stringify(ran));
  }

  // 5c. Agreement to the notice that says so (the owner, 2026-12-03, "Chờ đồng ý trang mới"; the final review, I-1). An
  // account whose latest agreement is privacy-2026-12-02 agreed to "Ephapse never chooses it for you": until it agrees to
  // privacy-2026-12-03, nothing of a provider that keeps what it is sent is chosen for it, the same places as Strict, and
  // its schedules, automations and bots, which follow its default unwatched, never reach CoArena unasked. Its own pick stays
  // its own. A guest agrees by sending its one message (the terms), so it is not held back (test/guests.test.mjs).
  {
    const settingsNow = await import('../server/settings.js');
    await store.setSetting('recommended_models', { free: LUNA, freeSecond: FLASH, paid: null, version: 'consent', byProvider: { coarena: { free: LUNA, paid: null } } });
    const OLDER = 'privacy-2026-12-02';
    const olderBoth = await newUser({ coarena: KEYS.coarena, runcrate: KEYS.runcrate }, { agreed: OLDER });
    const olderOnly = await newUser({ coarena: KEYS.coarena }, { agreed: OLDER });
    const noneOnly = await newUser({ coarena: KEYS.coarena }, { agreed: null });
    const [oBoth, oOnly, nOnly] = [await status(olderBoth), await status(olderOnly), await status(noneOnly)];
    check('not agreed to privacy-2026-12-03 (its latest is privacy-2026-12-02), CoArena top 1 and its own pick, a Runcrate key beside: suggested the next that is not CoArena\'s', (await recommend.suggestionFor(oBoth))?.id === FLASH, JSON.stringify(await recommend.suggestionFor(oBoth)));
    check('  a CoArena key alone: suggested nothing, whether its latest agreement is older or there is none on record', (await recommend.suggestionFor(oOnly)) === null && (await recommend.suggestionFor(nOnly)) === null, JSON.stringify([await recommend.suggestionFor(oOnly), await recommend.suggestionFor(nOnly)]));
    const wayOf = async (keys) => (await recommend.fallbackFor(keys, { failed: 'anthropic/claude-opus-5', reason: 'no_key' })).map((c) => c.id);
    check('  its fallback skips CoArena', same(await wayOf(oBoth), [FLASH]) && same(await wayOf(oOnly), []) && same(await wayOf(nOnly), []), JSON.stringify([await wayOf(oBoth), await wayOf(oOnly), await wayOf(nOnly)]));
    const marked = await recommend.recommendedWithLabels(oBoth);
    check('  the picker and the guide do not mark CoArena\'s as suggested to it; its CoArena key is not followed', !marked.free && marked.freeSecond?.id === FLASH && recommend.followable('coarena', oBoth) === false, JSON.stringify(marked));
    const all = { openrouter: KEYS.openrouter, orcarouter: KEYS.orcarouter, google: `AIza${'C'.repeat(35)}`, runcrate: KEYS.runcrate };
    check('  the key card does not offer it CoArena\'s key', (await recommend.keyToOfferFor(await status(await newUser(all, { agreed: OLDER })), 'anthropic/claude-opus-5')) === null);
    // Its default, with no suggestion for its keys: never CoArena's newest free model, so it is asked to pick, as before 1.36.1.
    await store.setSetting('recommended_models', { free: 'auto', freeSecond: null, paid: null, version: 'consent-default' });
    const olderPrefs = await getPrefs(olderOnly.id);
    check('  its default is not CoArena\'s newest free model: it is asked to pick one, and no newest free model is named', !String(olderPrefs.defaultModel).startsWith('coarena/') && olderPrefs.pickNeeded === true && olderPrefs.newestFreeOf === undefined, JSON.stringify([olderPrefs.defaultModel, olderPrefs.pickNeeded, olderPrefs.newestFreeOf]));
    const unasked = await asks(olderOnly, null);
    check('  and its first message, sent with none, reaches nobody: it is asked to pick', unasked.error?.code === 'no_model_picked' && unasked.sent.length === 0, JSON.stringify(unasked));
    // Its own pick stays its own.
    const chose = await newUser({ coarena: KEYS.coarena }, { agreed: OLDER });
    await settingsNow.setPrefs(chose.id, { defaultModel: LUNA });
    const ranOwn = await asks(chose, null);
    check('  one that picked a CoArena model itself keeps it, and its turn runs there', (await getPrefs(chose.id)).defaultModel === LUNA && !ranOwn.error && same(ranOwn.sent, [LUNA]), JSON.stringify(ranOwn));
    // It agrees (app.js POST /api/consent, which forgets the remembered answer on this instance: test/http.test.mjs).
    await agree(olderOnly.id, LEGAL.notice);
    settingsNow.forgetAgreement?.(olderOnly.id);
    const agreedPrefs = await getPrefs(olderOnly.id);
    check('once it agrees to privacy-2026-12-03: CoArena\'s newest free model is its default, at once, and named so', agreedPrefs.defaultModel === LUNA && agreedPrefs.pickNeeded === undefined && agreedPrefs.newestFreeOf === 'coarena', JSON.stringify([agreedPrefs.defaultModel, agreedPrefs.pickNeeded, agreedPrefs.newestFreeOf]));
    await store.setSetting('recommended_models', { free: LUNA, freeSecond: FLASH, paid: null, version: 'consent-after', byProvider: { coarena: { free: LUNA, paid: null } } });
    check('  and it is suggested CoArena\'s, given way to it, and its key followed', (await recommend.suggestionFor(await status(olderOnly)))?.id === LUNA && same(await wayOf(await status(olderOnly)), [LUNA]) && recommend.followable('coarena', await status(olderOnly)) === true);
    // An agreement to a later notice covers it too (legal.js): a notice after this one does not hold CoArena back again.
    const { agreedToKeepersChosen } = await load('../server/legal.js');
    check('  an agreement to this notice or a later one covers it; an older one, a missing one or a malformed one does not', !!agreedToKeepersChosen && agreedToKeepersChosen({ notice: 'privacy-2026-12-03' }) && agreedToKeepersChosen({ notice: 'privacy-2026-12-03-2' }) && agreedToKeepersChosen({ notice: 'privacy-2027-01-15' }) && !agreedToKeepersChosen({ notice: OLDER }) && !agreedToKeepersChosen(null) && !agreedToKeepersChosen({ notice: 'privacy-9' }) && !agreedToKeepersChosen({ notice: 'terms-2026-12-03' }));
  }

  // 6. Eyes lent to a model that has none.
  const { visionEngines } = await import('../server/vision.js');
  const eyes = (await visionEngines(both.id)).map((entry) => entry.provider);
  check('eyes lent to a model that has none: never CoArena\'s', !eyes.includes('coarena'), eyes.join());

  // 7. "A new free model is out", with a button that moves the default.
  const { pendingAnnouncement } = await import('../server/modelNews.js');
  const news = await pendingAnnouncement(both.id, { tier: 'free', current: 'auto' });
  const paidNews = await pendingAnnouncement(both.id, { tier: 'paid', current: 'auto' });
  // Filtered before the newest few are taken: a dozen of CoArena's, all newer, starve nobody of the one that may be.
  await store.upsertModels(Array.from({ length: 14 }, (_, i) => listed(`coarena/flood-${i}`, true, new Date(Date.now() - i * 1_000).toISOString())));
  const starved = await pendingAnnouncement((await newUser({ runcrate: KEYS.runcrate })).id, { tier: 'free', current: 'auto' });
  check('  nor do the newest of CoArena\'s, however many, keep another provider\'s from being announced', starved?.id === FLASH, String(starved?.id));
  check('an announced model is never one of CoArena\'s, however new', news?.id !== LUNA && String(news?.id || 'runcrate/').startsWith('runcrate/') && !String(paidNews?.id || '').startsWith('coarena/'), `${news?.id} ${paidNews?.id}`);

  // 8. The turn itself: a free model that stops answering is followed by the suggestion, CoArena's too.
  await store.setSetting('recommended_models', { free: LUNA, freeSecond: null, paid: null, version: 'coarena' });
  const { runAgent } = await import('../server/agent.js');
  const chat = await store.createChat(both.id, { id: 'c-surfaces-1', title: 'Fallback' });
  await store.appendMessage(both.id, chat.id, { id: 'm-surfaces-1', role: 'user', text: 'Hello.' });
  const entries = [];
  const stream = async function* failing(opts) {
    entries.push(opts.entry.id);
    if (entries.length) throw Object.assign(new Error('The model is not answering.'), { upstream: true, status: 503 });
    yield { type: 'text', delta: '' };
  };
  await runAgent({ userId: both.id, user: both, chatId: chat.id, modelId: FLASH, emit: () => {}, stream }).catch(() => {});
  check('a turn whose free model stops answering moves to the CoArena suggestion', same(entries.slice(0, 2), [FLASH, LUNA]), entries.join());
  await store.setSetting('recommended_models', { free: 'auto', freeSecond: null, paid: null, version: 'after' });

  // The owner's ruling, 2026-11-25: "Everything, with a notice". What follows the person's own default follows it
  // there; nothing else does, whatever keys they hold.
  const { modelForRole } = await import('../server/roleModel.js');
  const { askModel } = await import('../server/research/llm.js');
  const { compact } = await import('../server/compact.js');
  const { runParallel } = await import('../server/subagents.js');
  const { setPrefs, getPrefs: prefsOf } = await import('../server/settings.js');
  const { resolve: modelOf } = await import('../server/models.js');
  const followed = async (person, pick) => {
    await setPrefs(person.id, { defaultModel: pick });
    const entry = await modelOf((await prefsOf(person.id)).defaultModel);
    const went = {};
    for (const role of ['compaction', 'web_extract', 'research.plan', 'action_monitor', 'research.propose', 'qc']) went[role] = (await modelForRole(person.id, role, entry))?.provider;
    const note = (name) => async function* (opts) {
      went[name] = opts.entry.provider;
      yield { type: 'text', delta: 'Said.' };
      yield { type: 'done', stopReason: 'stop', stop: { kind: 'end_turn', raw: 'stop', message: null, detail: null }, toolCalls: [], usage: { input: 1, output: 1 } };
    };
    await askModel({ userId: person.id, entry, system: 'x', prompt: 'y', stream: note('research') });
    const own = await store.createChat(person.id, { id: `c-follow-${person.id}`, title: 'Follow' });
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `fw-${person.id}-${i}`, seq: i + 1, role: i % 2 ? 'assistant' : 'user', text: `turn ${i} ${'words '.repeat(2_000)}` }));
    await compact({ userId: person.id, chatId: own.id, entry, prefs: {}, messages: many, stream: note('summary') }).catch((err) => (went.summary = err.message));
    await runParallel({ user: person, chatId: own.id, tasks: ['Look at this.'], modelId: entry.id, stream: note('sub-agent') }).catch((err) => (went['sub-agent'] = err.message));
    return went;
  };
  const toCoarena = await followed(only, LUNA);
  check('a person\'s CoArena pick is followed by the work that follows their default: summaries, research, sub-agents, the side roles', Object.keys(toCoarena).length === 9 && Object.values(toCoarena).every((provider) => provider === 'coarena'), JSON.stringify(toCoarena));
  const elsewhere = await followed(both, FLASH);
  check('  and a pick elsewhere is not, though they hold a CoArena key', Object.keys(elsewhere).length === 9 && Object.values(elsewhere).every((provider) => provider === 'runcrate'), JSON.stringify(elsewhere));
  // A schedule, an automation and a bot run on the same default (no model of their own, above): what that resolves to.
  const { resolveForUser: resolveTask } = await import('../server/autoPick.js');
  check('  a schedule or an automation starts on it too', (await resolveTask(only.id, (await prefsOf(only.id)).defaultModel)).provider === 'coarena' && (await resolveTask(both.id, (await prefsOf(both.id)).defaultModel)).provider === 'runcrate' && /model: prefs\.defaultModel/.test(read('server/scheduler.js')) && /model: prefs\.defaultModel/.test(read('server/workflows.js')));

  // N-1's class: every other place a model is kept and a run may come later with nobody watching. None is read, so a
  // kept CoArena changes nothing after the default moves; where one is read (the cheap model a person set), the note's
  // rule holds: while it is the default.
  await setPrefs(both.id, { defaultModel: FLASH });
  const keptEntry = await modelOf(FLASH);
  const roleOf = async (defaultModel, cheapModel) => (await modelForRole(both.id, 'compaction', { ...keptEntry, provider: defaultModel.split('/')[0] }, { cheapModel, defaultModel }))?.provider;
  check('a cheap model set to CoArena is followed only while it is the default', (await roleOf(FLASH, LUNA)) === 'runcrate' && (await roleOf(LUNA, LUNA)) === 'coarena' && (await roleOf(FLASH, 'anthropic/claude-haiku-4-5')) === 'anthropic', JSON.stringify([await roleOf(FLASH, LUNA), await roleOf(LUNA, LUNA)]));
  // A chat that began on CoArena, resumed (no model given) after the default moved.
  const resumedChat = await store.createChat(both.id, { id: 'c-kept', title: 'Kept', model: LUNA });
  await store.appendMessage(both.id, resumedChat.id, { id: 'm-kept', role: 'user', text: 'Go on.' });
  const ran = [];
  await runOn({ userId: both.id, user: both, chatId: resumedChat.id, modelId: null, emit: () => {}, stream: async function* (opts) {
    ran.push(opts.entry.provider);
    yield { type: 'text', delta: 'Hi.' };
    yield { type: 'done', stopReason: 'stop', stop: { kind: 'end_turn', raw: 'stop', message: null, detail: null }, toolCalls: [], usage: { input: 1, output: 1 } };
  } });
  check('a conversation that began on a CoArena model and is resumed runs on the default', same(ran, ['runcrate']), ran.join());
  // Schedules, workflows, telegram, webhooks and turns carried on pass no model of their own: each caller of the agent loop.
  const callers = {
    'server/scheduler.js': 'modelId: null', 'server/resume.js': 'modelId: null', 'server/turnContinue.js': 'modelId: null',
    'server/telegramInbound.js': 'modelId: undefined', 'server/workflows.js': 'const modelId = null;',
  };
  const callsLoop = fs.readdirSync(new URL('../server/', import.meta.url)).filter((file) => file.endsWith('.js') && file !== 'agent.js' && /\b(?:agentLoop|run|loop)\(\{/.test(read(`server/${file}`)) && /chatId/.test(read(`server/${file}`)));
  check('every caller of the agent loop in server/ passes no model a run kept', callsLoop.filter((file) => file !== 'app.js').every((file) => `server/${file}` in callers), callsLoop.join());
  for (const [file, wants] of Object.entries(callers)) check(`${file}: the model a run was made with is not used: ${wants}`, read(file).includes(wants));
  // A bot's own model, a schedule's and a workflow's are columns from before: written, and read by nothing that runs.
  const readsColumn = ['server/agent.js', 'server/scheduler.js', 'server/workflows.js', 'server/bots/rounds.js', 'server/bots/prompt.js', 'server/resume.js', 'server/turnContinue.js', 'server/telegramInbound.js'].filter((file) => /(?:task|bot|self|workflow|wf|step|chat)\??\.model\b/.test(read(file).replace(/^\s*(?:\/\/|\*).*$/gm, '')));
  check('no run reads a task\'s, a bot\'s, a workflow\'s or a chat\'s kept model', readsColumn.length === 0, readsColumn.join());

  // A model that is gone moves to Auto (modelRetirement.js), never to one of CoArena's.
  const { settleAccountModel } = await import('../server/modelRetirement.js');
  for (const [gone, person] of [['coarena/withdrawn', withRouter], ['runcrate/withdrawn', withRouter], ['openrouter/lab/withdrawn:free', withRouter], ['runcrate/withdrawn', both], ['coarena/withdrawn', only]]) {
    await setPrefs(person.id, { defaultModel: gone });
    const settled = (await settleAccountModel(person.id, { defaultModel: gone })).defaultModel;
    const turned = (await modelOf(gone)).provider;
    check(`a withdrawn model (${gone}) is never replaced by one of CoArena's`, turned === 'openrouter' && (settled === 'auto' || settled === gone), `${settled} ${turned}`);
  }

  // And a person's own pick does go there, on their key or on the shared one.
  const { streamCompletion } = await import('../server/providers/index.js');
  const fake = fakeOpenAI({ base: ENTRY('coarena').baseURL, turns: [{ text: 'Hello.' }] });
  const restore = serve([fake]);
  process.env.COARENA_API_KEY = `coa_${'Dz9eP4lO2y'.repeat(3)}Dz`;
  process.env.COARENA_FREE_MINUTE = '1000';
  try {
    const entry = { id: LUNA, provider: 'coarena', model: 'gpt-6-luna', label: 'Luna', context: 128_000, maxOutput: 1_000, price: { in: 0.1, out: 0.2 }, tags: ['free'] };
    const none = await newRider();
    // Both may ride the shared key; the first holds its own, which is what it is sent on (fix round 1: an ordinary account
    // would be sent on its own whatever the order of its keys).
    const ownPick = await newRider({ coarena: KEYS.coarena });
    for (const person of [ownPick, none]) for await (const _ of streamCompletion({ userId: person.id, entry, system: 'x', messages: [{ role: 'user', text: 'Hi' }], privacy: 'standard', maskPersonal: false, effort: 'low' })) { /* read */ }
  } finally {
    restore();
    delete process.env.COARENA_API_KEY;
    delete process.env.COARENA_FREE_MINUTE;
  }
  check('a person\'s own pick goes there, with their own key or the shared one', same(fake.chats().map((request) => request.headers.get('authorization')), [`Bearer ${KEYS.coarena}`, `Bearer coa_${'Dz9eP4lO2y'.repeat(3)}Dz`]), fake.chats().length);

  // What the picker says before somebody picks one.
  const models = await import('../public/js/models.js');
  for (const id of TABLE.filter((one) => registry.keepsWhatItIsSent?.(one))) {
    const note = FACT(id)?.pickNote;
    check(`${id}: the picker says, in one line, what is kept — in both languages`, !!note && /keeps what it is sent/.test(en[note] || '') && /datasets it licenses/.test(en[note]) && /withdrawn/.test(en[note]) && /giữ lại/.test(vi[note] || '') && /bộ dữ liệu/.test(vi[note]) && /rút lại/.test(vi[note]), en[note] || '(none)');
    // The owner, 2026-11-25: everything that follows the default model goes there too, "with a notice" — so the note
    // says so before the person chooses. Two sentences, in both languages.
    check(`${id}:   and that picking it sends the work that follows the default model there too`, /default model/.test(en[note] || '') && ['schedules', 'automations', 'bots', 'summaries', 'research'].every((word) => en[note].includes(word)) && /mặc định/.test(vi[note] || '') && ['lịch hẹn', 'tự động hoá', 'bot', 'bản tóm tắt', 'nghiên cứu'].every((word) => vi[note].includes(word)), vi[note]);
    check(`${id}:   in two short sentences`, [en[note], vi[note]].every((text) => (text.match(/[.!?](?=\s|$)/g) || []).length === 2 && text.length < 260), `${en[note]?.length} ${vi[note]?.length}`);
    // Drawn on every card that would pick it, before the press: part of the card, and of how the option is described.
    for (const language of ['en', 'vi']) {
      await speak(language);
      for (const model of [{ id: `${id}/a-free`, provider: id, model: 'a-free', label: 'A Free', isFree: true, context: 200_000 }, { id: `${id}/a-paid`, provider: id, model: 'a-paid', label: 'A Paid', isFree: false, price: { in: 1, out: 2 }, expiresAt: new Date(Date.now() + DAY).toISOString() }]) {
        const html = models.modelCard?.(model, {}) || '';
        const words = (language === 'vi' ? vi : en)[note];
        const noteId = /class="model-card__note" id="([^"]+)"/.exec(html)?.[1];
        const described = /aria-describedby="([^"]+)"/.exec(html)?.[1]?.split(' ') || [];
        const labelled = /aria-labelledby="([^"]+)"/.exec(html)?.[1];
        check(`${id}:   on its card in ${language} (${model.isFree ? 'free' : 'paid'}), shown before the press and in the option's description`, html.includes(words) && !!noteId && described.includes(noteId) && html.includes(`id="${labelled}"`) && /<button[^>]*data-model=/.test(html) && !/title="[^"]*\bkeeps\b|hidden/.test(html), html.replace(/\s+/g, ' ').slice(0, 160));
      }
    }
    await hush();
  }
  // The controls that list the library both set the account's default model: no bot, schedule, automation,
  // conversation or project has a model control of its own. One added without the note fails here. The guide's
  // model step (1.36.0) is the other, handed the library by app.js, and draws each model as the browser's own card,
  // the note with it.
  const listers = fs.readdirSync(new URL('../public/js/', import.meta.url)).filter((file) => file.endsWith('.js') && /\bapi\.models\(/.test(read(`public/js/${file}`)));
  const appCalls = read('public/js/app.js').match(/\bapi\.models\([^)]*\)/g) || [];
  const guide = read('public/js/onboarding.js');
  check('the model browser and the guide\'s model step are the only controls that list the library, the guide with the browser\'s card', same(listers, ['app.js', 'models.js']) && same(appCalls, ['api.models(params)']) && /models: \(params\) => api\.models\(params\),/.test(read('public/js/app.js')) && /import \{ modelCard, priceLine \} from '\.\/models\.js';/.test(guide) && /modelCard\(m, \{ current: on \}\)/.test(guide), listers.join());
  check('  what it picks is the account\'s default model, which is what the note says', /onPick: \(modelId\) => chooseModel\(modelId\)/.test(read('public/js/app.js')) && /api\.savePrefs\(\{ defaultModel: modelId \}\)/.test(read('public/js/app.js')));
  const made = ['server/app.js', 'server/tools/cloud.js', 'server/bots/porting.js', 'server/bots/team.js', 'server/routes/bots.js'].flatMap((file) => [...read(file).matchAll(/createTask\((?:req\.user\.id|userId), \{[\s\S]{0,400}?model: ([^,]+),/g)].map((match) => match[1]));
  check('  and every schedule, automation and bot is made with no model of its own', made.length >= 6 && made.every((value) => value === 'null'), made.join());
  for (const [name, html] of [['another provider\'s card', models.modelCard?.({ id: 'runcrate/x', provider: 'runcrate', model: 'x', label: 'X', isFree: true }, {}) || 'missing']]) check(`  ${name} has no such note`, !/model-card__note/.test(html) && !/aria-describedby/.test(html));
  check('  and on no other provider\'s', ['openrouter', 'runcrate', 'google'].every((id) => (models.pickNoteHtml?.({ provider: id }) ?? 'missing') === ''));
}

section('the boot warning: every deployment key, said honestly');
{
  const shared = await load('../server/sharedKeys.js');
  const names = shared.sharedKeyNames?.() || [];
  for (const id of TABLE) check(`${id}: its deployment key is one the warning knows`, names.includes(ENTRY(id).envKey), ENTRY(id).envKey);
  check('  with the three of the first-party adapters', ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY'].every((name) => names.includes(name)), names.join());
  check('  and index.js types no list of its own', !/SHARED_KEYS = \[/.test(read('server/index.js')) && /spendWarning\(/.test(read('server/index.js')));
  const warn = (env) => (shared.spendWarning?.(env) || []).join('\n');
  // Task 7 (Task 5b's follow-up): only guests reach the shared model keys by finding this address, so the warning is said
  // where guest mode is on by the server's settings: Turnstile's two keys set, GUEST_MODE not off.
  const GUESTS = { TURNSTILE_SITE_KEY: 'site-placeholder', TURNSTILE_SECRET_KEY: 'secret-placeholder' };
  const free = warn({ ...GUESTS, RUNCRATE_API_KEY: 'x', COARENA_API_KEY: 'x', OPENROUTER_API_KEY: 'x' });
  check('free-only keys: they spend a free allowance, and not one word says credit or money is spent', /free allowance/i.test(free) && ['RUNCRATE_API_KEY', 'COARENA_API_KEY', 'OPENROUTER_API_KEY'].every((name) => free.includes(name)) && !/spend your API credit|with no ceiling/i.test(free), free);
  check('  one that can still bill an account with credit or a card past its allowance (Runcrate\'s) is said to', TABLE.filter((id) => ENTRY(id).billsPastFree).join() === 'runcrate' && /RUNCRATE_API_KEY: past its free allowance/.test(free) && !/COARENA_API_KEY: past/.test(free), free);
  // 1.36.1: the owner opened CoArena to suggestions and guests, so its deployment key serves a guest's free models as
  // the others do, and no line says otherwise.
  check('  CoArena\'s is among the free ones a guest spends, and no key is said never to serve a guest (1.36.1)', /COARENA_API_KEY/.test(free) && !/never used for a guest/.test(free), free);
  const paying = warn({ ...GUESTS, OPENROUTER_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', FREE_TIER_ONLY: 'false' });
  check('with the free-only rule off: guests still run free models only, and that is said, with no word of credit spent', /Guests run free models only, whatever FREE_TIER_ONLY says/.test(paying) && /OPENROUTER_API_KEY/.test(paying) && /ANTHROPIC_API_KEY/.test(paying) && !/spend your API credit|with no ceiling/i.test(paying), paying);
  check('nothing to say with no key, or with guests off (no Turnstile, or GUEST_MODE=off)', warn({}) === '' && warn(GUESTS) === '' && warn({ COARENA_API_KEY: 'x' }) === '' && warn({ ...GUESTS, OPENAI_API_KEY: 'x', GUEST_MODE: 'off' }) === '');
  check('  and sign-ups or a monthly limit change nothing: a new account spends none of these keys (Task 5b)', [warn({ ...GUESTS, OPENROUTER_API_KEY: 'x', ALLOW_SIGNUP: 'false' }), warn({ ...GUESTS, OPENROUTER_API_KEY: 'x', DEFAULT_MONTHLY_TOKEN_LIMIT: '1000' })].every((said) => said !== '' && !/ALLOW_SIGNUP|sign[- ]?up|new account/i.test(said)));
  check('  and no key text is ever in it', warn({ ...GUESTS, COARENA_API_KEY: KEYS.coarena }) !== '' && !warn({ ...GUESTS, COARENA_API_KEY: KEYS.coarena }).includes(KEYS.coarena));
}

section('redaction: a leaked key of any provider is stripped');
{
  const { redactSecrets } = await import('../server/redact.js');
  for (const id of EVERY) check(`${id}: a key of its shape`, FACT(id)?.keyShape instanceof RegExp && FACT(id).keyShape.test(KEYS[id] || '') && redactSecrets(`key ${KEYS[id]} end`).text === 'key [redacted] end', redactSecrets(`key ${KEYS[id]} end`).text.slice(0, 50));
}

section('the key guide and both languages');
{
  const keys = await import('../public/js/onboarding-keys.js');
  const order = keys.providerOrder(null);
  for (const id of EVERY) check(`${id}: in the guide's order, with a name and its steps`, order.includes(id) && keys.NAMES[id] === FACT(id)?.label && !!keys.GUIDES[id], order.join());

  // A family of keys is one the table's providers each have a word in: two of them there, and the
  // rest must be. `freetier.*` names the counted services, not the providers (checked below).
  const familyOf = (key) => EVERY.map((id) => (key.endsWith(`.${id}`) ? key.slice(0, -id.length) : null)).find(Boolean) || null;
  const families = new Map();
  for (const key of new Set([...Object.keys(en), ...Object.keys(vi)])) {
    const family = familyOf(key);
    if (family && family !== 'freetier.') families.set(family, (families.get(family) || new Set()).add(key.slice(family.length)));
  }
  check('the families of words are found', families.size >= 6, [...families.keys()].join());
  for (const [family, ids] of families) {
    if (ids.size < 2) continue;
    for (const id of EVERY) check(`${family}${id}: in vi and en`, !!en[`${family}${id}`] && !!vi[`${family}${id}`], `${!!en[`${family}${id}`]} ${!!vi[`${family}${id}`]}`);
  }
  const { FREE_SERVICES, PROVIDER_TIERS } = await import('../server/freeTier.js');
  const tiers = Object.values(PROVIDER_TIERS || {}).flat();
  check('each ceiling counted on a deployment key has a name in both', tiers.length > 0 && tiers.every((service) => FREE_SERVICES.includes(service) && en[`freetier.${service}`] && vi[`freetier.${service}`]), tiers.join());
  // A note Settings shows under a provider's keys.
  for (const id of EVERY) {
    const note = FACT(id)?.note;
    check(`${id}: its note under its keys, if it has one, is in both`, !note || (!!en[note] && !!vi[note]), note || '(none)');
  }
}

section('cost: the provider\'s own figure where it gave one, our count where it did not');
{
  const { streamCompletion } = await import('../server/providers/index.js');
  const { priceTurn } = await import('../server/providers/catalog.js');
  for (const id of TABLE) {
    const user = await newUser({ [id]: KEYS[id] });
    const paid = { id: `${id}/m`, provider: id, model: 'm', label: 'M', context: 128_000, maxOutput: 1_000, price: { in: 1, out: 2 }, tags: [] };
    const run = async (usageBlock, entry) => {
      const real = globalThis.fetch;
      globalThis.fetch = async () => new Response(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta: { content: 'Hi.' }, finish_reason: 'stop' }] })}\n\ndata: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [], usage: { prompt_tokens: 1_000_000, completion_tokens: 0, ...usageBlock } })}\n\ndata: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      try {
        let done = null;
        for await (const ev of streamCompletion({ userId: user.id, entry, system: 'x', messages: [{ role: 'user', text: 'Hi' }], privacy: 'standard', maskPersonal: false, effort: 'low' })) if (ev.type === 'done') done = ev;
        return done && priceTurn(entry, done.usage);
      } catch (err) {
        return { usd: NaN, source: `failed: ${err.message}` };
      } finally {
        globalThis.fetch = real;
      }
    };
    const stated = await run({ cost: 0.1234 }, paid);
    check(`${id}: a cost in its usage is the cost`, stated?.usd === 0.1234 && stated?.source === 'provider', JSON.stringify(stated));
    const worked = await run({}, paid);
    check(`${id}:   with none, it is worked out from the list's price`, Math.abs((worked?.usd ?? 0) - 1) < 1e-9 && worked?.source === 'estimate', JSON.stringify(worked));
    // Runcrate and CoArena list their free models at the paid price: a free turn is not a cost.
    const free = await run({}, { ...paid, tags: ['free'] });
    check(`${id}:   and a free model's turn costs nothing, whatever price its list shows`, free?.usd === 0, JSON.stringify(free));
    // What the provider states wins even then: Runcrate past its week's allowance bills a free model, and says so.
    const billed = await run({ cost: 0.004 }, { ...paid, tags: ['free'] });
    check(`${id}:   unless its provider states a cost, which is the cost`, billed?.usd === 0.004 && billed?.source === 'provider', JSON.stringify(billed));
  }
  // And that is what is booked, shown at the end of the turn, and counted for the month.
  const { runAgent } = await import('../server/agent.js');
  await store.upsertModels([{ id: 'runcrate/Billed-Free', provider: 'runcrate', model: 'Billed-Free', family: 'other', label: 'Billed Free', context: 128_000, priceIn: 5, priceOut: 25, isFree: true }]);
  const user = await newUser({ runcrate: KEYS.runcrate });
  const chat = await store.createChat(user.id, { id: 'c-surfaces-cost', title: 'Cost' });
  await store.appendMessage(user.id, chat.id, { id: 'm-surfaces-cost', role: 'user', text: 'Hello.' });
  const events = [];
  await runAgent({
    userId: user.id,
    user,
    chatId: chat.id,
    modelId: 'runcrate/Billed-Free',
    emit: (type, payload) => events.push({ type, payload }),
    stream: async function* () {
      yield { type: 'text', delta: 'Hi.' };
      yield { type: 'done', stopReason: 'stop', stop: { kind: 'end_turn', raw: 'stop', message: null, detail: null }, toolCalls: [], usage: { input: 1_000, output: 100, costUsd: 0.004 } };
    },
  });
  const spent = (await store.usageThisMonthByModel(user.id)).find((row) => row.model === 'runcrate/Billed-Free');
  check('a free-marked turn its provider billed is booked at what it billed', Math.abs(Number(spent?.cost) - 0.004) < 1e-9, JSON.stringify(spent));
}

section('Gemini\'s limits: the day the typed ones were read, and Google\'s own where it stated one (Task 2c, Step 6)');
{
  // Tolerant of a module without the reader, so a red run counts what is missing rather than stopping here.
  const outcomes = await import('../server/providerOutcomes.js');
  const readGeminiMinute = outcomes.readGeminiMinute ?? (() => null);
  const { learnGeminiQuota } = outcomes;
  const { keyEntries } = await import('../server/settings.js');
  const { geminiDetail } = await import('../public/js/usage-detail.js');
  const { setLanguage } = await import('../public/js/i18n.js');
  const refusedWith = (details) => Object.assign(new Error(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota.', details } })), { status: 429 });
  // LIVE, 2026-11-24 (task-2c-addendum.md, H): a whole block as it came — a day's limit, no minute's.
  const DAILY = [{ '@type': 'type.googleapis.com/google.rpc.Help', links: [{ description: 'Learn more about Gemini API quotas', url: 'https://aistudio.google.com/docs/rate-limits' }] }, { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ description: 'Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits.', quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaDimensions: { model: 'gemini-3.8-flash', location: 'global' }, quotaValue: '20' }] }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '59649s' }];
  // The same shape for a minute's (not seen live): requests, then input tokens.
  const minute = (model, quotaId, quotaValue) => [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId, quotaDimensions: { model, location: 'global' }, quotaValue }] }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '21s' }];
  check('a day\'s refusal states no minute\'s limit', same(readGeminiMinute(refusedWith(DAILY)), {}));
  check('a minute\'s states its requests, by the model it is counted on', same(readGeminiMinute(refusedWith(minute('gemini-3.8-flash', 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', '7'))), { 'gemini-3.8-flash': { rpm: 7 } }));
  check('  and its input tokens; a 0, a paid quota or a name of any other shape, nothing', same(readGeminiMinute(refusedWith(minute('gemini-3.8-flash', 'GenerateContentInputTokensPerModelPerMinute-FreeTier', '125000'))), { 'gemini-3.8-flash': { tpm: 125_000 } }) && same(readGeminiMinute(refusedWith(minute('gemini-3.8-flash', 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', '0'))), {}) && same(readGeminiMinute(refusedWith(minute('gemini-3.8-flash', 'GenerateRequestsPerMinutePerProjectPerModel', '9'))), {}) && same(readGeminiMinute(refusedWith(minute('<b>x</b>', 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', '9'))), {}));

  const GKEY = 'AIza-surfaces-gemini-one';
  const user = await newUser({ google: GKEY });
  await learnGeminiQuota(user.id, GKEY, refusedWith(minute('gemini-3.8-flash', 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', '7')), new Date('2026-11-24T09:00:00Z'));
  await learnGeminiQuota(user.id, GKEY, refusedWith(minute('gemini-3.8-flash', 'GenerateContentInputTokensPerModelPerMinute-FreeTier', '125000')), new Date('2026-11-25T10:00:00Z'));
  await learnGeminiQuota(user.id, GKEY, refusedWith(DAILY), new Date('2026-11-25T11:00:00Z'));
  const [kept] = await keyEntries(user.id, 'google');
  check('what Google stated is kept beside the key: both figures of the model, each with the day it was said (review, item 3), and the day\'s figure too', same(kept?.freeMinute, { 'gemini-3.8-flash': { rpm: 7, rpmAt: '2026-11-24T09:00:00.000Z', tpm: 125_000, tpmAt: '2026-11-25T10:00:00.000Z' } }) && kept.freePerDay === 20, JSON.stringify([kept?.freeMinute, kept?.freePerDay]));
  const reported = await usage.usageReport(user, { fetchImpl: answering() });
  check('  and the Usage report carries it beside Gemini\'s detail, never a key', same(reported.detail?.google?.stated, kept?.freeMinute) && !JSON.stringify(reported).includes(GKEY), JSON.stringify(reported.detail?.google?.stated));

  globalThis.document ??= /** @type {any} */ ({ addEventListener() {}, visibilityState: 'hidden', documentElement: { lang: 'en', setAttribute() {} }, querySelectorAll: () => [], activeElement: null });
  const say = (language) => {
    try {
      setLanguage(language);
    } catch { /* no page here */ }
  };
  const h = { count: (n) => Number(n).toLocaleString('en'), money: String, pct: String, when: (date, options) => new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(date), modelShort: (id) => String(id).replace(/^google\//, '') };
  const row = (model) => ({ model: `google/${model}`, calls: 3, input: 906, output: 40, peakRpm: 2, peakTpm: 906 });
  const page = (stated) => geminiDetail({ detail: { google: { models: [row('gemini-3.8-flash'), row('gemini-embedding-001')], daily: [], errors: [], stated } } }, h);
  say('en');
  const typedOnly = page({});
  check('the typed figures say the day they were read', /2 \/ 5/.test(typedOnly) && /as AI Studio showed them on 6 Nov 2026/.test(typedOnly) && !/Google(?:'|&#39;)s own figure/.test(typedOnly), typedOnly.match(/data-limits-source>[^<]*/g)?.join(' | '));
  const withStated = page(kept.freeMinute);
  check('  and Google\'s own replaces its typed twin, with the day Google said it', /2 \/ 7/.test(withStated) && /906 \/ 125,000/.test(withStated) && !/2 \/ 5</.test(withStated) && /gemini-3\.8-flash, RPM: Google(?:'|&#39;)s own figure, from its refusal on 24 Nov 2026/.test(withStated) && /gemini-3\.8-flash, TPM: Google(?:'|&#39;)s own figure, from its refusal on 25 Nov 2026/.test(withStated), withStated.match(/data-limits-source>[^<]*/g)?.join(' | '));
  check('  while a model it said nothing of keeps its typed figure, and its date', /2 \/ 100/.test(withStated) && /as AI Studio showed them on 6 Nov 2026/.test(withStated));
  let odd = '';
  try {
    odd = page({ 'gemini-3.8-flash': { rpm: 7, rpmAt: 'no day at all' } });
  } catch (err) {
    odd = `threw: ${err.message}`;
  }
  check('  a figure whose day is no day is passed over, and the page still draws', /2 \/ 5/.test(odd) && !/2 \/ 7/.test(odd), odd.slice(0, 120));
  say('vi');
  const inVi = page(kept.freeMinute);
  check('  in Vietnamese too', /như AI Studio hiển thị ngày/.test(inVi) && /con số do chính Google đưa ra/.test(inVi), inVi.match(/data-limits-source>[^<]*/g)?.join(' | '));
  say('en');
}

check('no request from this suite went past the stand-ins', offline.length === 0, offline.slice(0, 3).join(' | '));
void getPrefs;
void getStore;

await store.close?.();
removeTemp(process.env.DATA_DIR);

console.log(
  failures === 0
    ? `\n\x1b[32mAll provider-surface checks passed (${passed}).\x1b[0m\n`
    : `\n\x1b[31m${failures} check(s) failed, ${passed} passed.\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);

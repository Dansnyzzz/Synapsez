// The deployment's shared model keys are for guests, administrators and paid plans (1.36.0, Task 5b; owner, 2026-11-30:
// "khi user có account rồi thì tôi muốn không được sử dụng key dùng chung"). An ordinary account brings a model key of
// its own: with none, nothing is asked of a provider on the shared key, on any path, and a turn ends on the key card.
// The tools' keys (search, page reading, Firecrawl, the cloud computer) are not part of this.
//
// Every key here is a placeholder, and no request leaves this process: each one is answered or refused at `fetch`.
//
//   node test/shared-model-keys.test.mjs
import os from 'node:os';
import path from 'node:path';
import { removeTemp } from './lib/tmp.mjs';
import { fakeOpenAI } from './helpers/fakeOpenAI.mjs';

process.env.ENCRYPTION_KEY ||= 'shared-model-keys-test-encryption-key';
process.env.SESSION_SECRET ||= 'shared-model-keys-test-session-secret';
process.env.DATA_DIR = path.join(os.tmpdir(), `ai-remote-shared-model-keys-${process.pid}`);
for (const name of ['DATABASE_URL', 'POSTGRES_URL', 'VERCEL', 'FREE_TIER_ONLY', 'BILLING_MODE', 'MAX_TURN_TOKENS', 'DEFAULT_MONTHLY_TOKEN_LIMIT', 'GEMINI_API_KEY', 'OPENAI_BASE_URL', 'ANTHROPIC_BASE_URL']) delete process.env[name];
removeTemp(process.env.DATA_DIR);

// The deployment's model keys (settings.js ENV_KEYS), each a placeholder that says what it is.
const SHARED = {
  OPENROUTER_API_KEY: 'sk-or-v1-shared-5b-placeholder',
  ORCAROUTER_API_KEY: 'sk-orca-shared-5b-placeholder',
  RUNCRATE_API_KEY: `rc_live_${'Sh4r3dK3y5b'.repeat(5)}`,
  COARENA_API_KEY: `coa_${'Sh4r3dK3y5b'.repeat(3)}`,
  ANTHROPIC_API_KEY: 'sk-ant-shared-5b-placeholder',
  OPENAI_API_KEY: 'sk-shared-5b-placeholder',
  GOOGLE_API_KEY: 'AIza-shared-5b-placeholder',
};
const setShared = (names = Object.keys(SHARED)) => {
  for (const name of Object.keys(SHARED)) delete process.env[name];
  for (const name of names) process.env[name] = SHARED[name];
};
setShared();

// Every request the code makes, with whatever key it carried; OpenRouter's stand-in answers, everything else is refused.
const openrouter = fakeOpenAI({ base: 'https://openrouter.ai/api/v1', turns: [{ text: 'Hello from the stand-in.' }] });
/** @type {{ url: string, keys: string[], standIn?: boolean }[]} */
const asked = [];
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const headers = new Headers(init.headers || (typeof input === 'object' && 'headers' in input ? input.headers : undefined));
  const keys = ['authorization', 'x-api-key', 'x-goog-api-key', 'api-key'].map((name) => headers.get(name)).filter(Boolean).map(String);
  const query = /[?&]key=([^&]+)/.exec(url)?.[1];
  if (query) keys.push(decodeURIComponent(query));
  asked.push({ url, keys });
  if (url.startsWith(`${openrouter.base}/`)) return openrouter.handle(url, init);
  return new Response(JSON.stringify({ error: { message: 'Nothing here in this suite.' } }), { status: 404, headers: { 'content-type': 'application/json' } });
};
// Whether a request carried one of the deployment's keys.
const sharedKeyIn = (request) => request.keys.some((value) => Object.values(SHARED).some((key) => value.includes(key)));
const onShared = (from) => asked.slice(from).filter(sharedKeyIn);

let failures = 0;
let passed = 0;
const section = (name) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (pass) passed += 1;
  else failures += 1;
};

const { initStore } = await import('../server/store/index.js');
const store = await initStore();
const rule = await import('../server/sharedModelKeys.js');
const settings = await import('../server/settings.js');
const { runAgent } = await import('../server/agent.js');
const { streamCompletion } = await import('../server/providers/index.js');
const { forgetBillable } = await import('../server/billing/billable.js');

const PROVIDERS = ['anthropic', 'openai', 'google', 'openrouter', 'orcarouter', 'runcrate', 'coarena'];

const { LEGAL } = await import('../server/legal.js');
let made = 0;
// Each account here agreed to the documents as they are now, as one made by signing up has (app.js /api/register): nothing
// of CoArena's is chosen for an account that has not (settings.js providerStatus; test/provider-surfaces holds that rule).
const account = async (role = 'user', keys = {}) => {
  made += 1;
  const id = `u-5b-${made}`;
  const user = await store.createUser({ id, email: `${id}@example.com`, name: `Account ${made}`, passwordHash: 'x', role });
  await store.recordAudit(id, { kind: 'consent_given', detail: { notice: LEGAL.notice, terms: LEGAL.terms, usage: LEGAL.usage } });
  for (const [provider, key] of Object.entries(keys)) await settings.setApiKey(id, provider, key);
  return user;
};
// A plan in force from an hour ago, for most of a year.
const withPlan = (user, plan = 'plus') =>
  store.createSubscription({ userId: user.id, plan, period: 'year', status: 'active', periodStart: new Date(Date.now() - 3_600_000), periodEnd: new Date(Date.now() + 300 * 86_400_000), paidVnd: 1000, anchorAt: new Date(Date.now() - 3_600_000) });

let chats = 0;
// One whole turn in a conversation of its own, through the real provider door: what the page was told.
async function turn(user, { model = undefined, ask = 'Say hello.' } = {}) {
  chats += 1;
  const chatId = `c-5b-${chats}`;
  await store.createChat(user.id, { id: chatId, title: 'Shared keys' });
  await store.appendMessage(user.id, chatId, { id: `m-5b-${chats}`, role: 'user', text: ask });
  const events = [];
  let thrown = null;
  await runAgent({ userId: user.id, user: await store.getUserById(user.id), chatId, ...(model ? { modelId: model } : {}), emit: (type, payload) => (events.push({ type, payload }), true) }).catch((err) => {
    thrown = err;
  });
  const last = (type) => events.filter((e) => e.type === type).at(-1)?.payload;
  return { events, thrown, last, text: events.filter((e) => e.type === 'text').map((e) => e.payload.delta).join('') };
}

// The first account made an administrator is the deployment's owner (store createUser).
const owner = await account('admin');

// ── the rule ───────────────────────────────────────────────────────

section('one rule: guests, administrators and paid plans may spend the shared model keys; nobody else');
{
  const admin = await account('admin');
  const ordinary = await account('user');
  const guest = await account('guest');
  const paid = await account('user');
  await withPlan(paid, 'pro');
  check('the owner is an administrator who is the owner', owner.role === 'admin' && owner.is_owner === true && admin.is_owner === false, `${owner.is_owner} ${admin.is_owner}`);
  check('the owner: yes', (await rule.maySpendSharedModelKeys(owner)) === true);
  check('an administrator: yes', (await rule.maySpendSharedModelKeys(admin)) === true);
  check('a guest: yes', (await rule.maySpendSharedModelKeys(guest)) === true);
  check('an ordinary free account: no', (await rule.maySpendSharedModelKeys(ordinary)) === false);
  check('nobody, or an account with no id: no', (await rule.maySpendSharedModelKeys(null)) === false && (await rule.maySpendSharedModelKeys(/** @type {any} */ ({ role: 'admin' }))) === false);
  check('an account whose role is not known: no', (await rule.maySpendSharedModelKeys(/** @type {any} */ ({ id: ordinary.id }))) === false);
  check('an id no account has: no (and the lookup is not kept)', (await rule.sharedModelKeysFor('u-5b-nobody')) === false && (await rule.sharedModelKeysFor('')) === false && (await rule.sharedModelKeysFor(null)) === false);

  // A paid plan counts as billing.meter's billedPlanOf counts it: in force once billing is live; in preview, for nobody but an administrator.
  process.env.BILLING_MODE = 'live';
  forgetBillable();
  check('a paid plan, billing live: yes', (await rule.maySpendSharedModelKeys(paid)) === true);
  check('  a free account, billing live: still no', (await rule.maySpendSharedModelKeys(ordinary)) === false);
  process.env.BILLING_MODE = 'preview';
  forgetBillable();
  check('a paid plan in preview, held by an ordinary account: no, as billedPlanOf has it (billing is the administrators\' alone)', (await rule.maySpendSharedModelKeys(paid)) === false);
  await withPlan(admin, 'plus');
  check('  held by an administrator in preview: yes', (await rule.maySpendSharedModelKeys(admin)) === true);
  process.env.BILLING_MODE = 'off';
  forgetBillable();
  check('billing off: a paid plan is no plan, so no', (await rule.maySpendSharedModelKeys(paid)) === false);
  delete process.env.BILLING_MODE;
  forgetBillable();

  // When it cannot tell, no: a store that throws is refused, never let through.
  const realGet = store.getUserById;
  rule.forgetSharedModelRule();
  store.getUserById = async () => {
    throw new Error('the database is away');
  };
  try {
    check('a store that cannot be read: no, even for the owner (fail closed)', (await rule.sharedModelKeysFor(owner.id)) === false);
  } finally {
    store.getUserById = realGet;
  }
  check('  and that refusal is not kept: asked again, the owner may', (await rule.sharedModelKeysFor(owner.id)) === true);
  rule.forgetSharedModelRule();

  // Billing that fails for a moment is refused for that call only, not kept for 30 s (fix round 1, review Minor 3).
  process.env.BILLING_MODE = 'live';
  forgetBillable();
  const buyer = await account('user');
  await withPlan(buyer, 'pro');
  const realSubscription = store.getSubscription;
  store.getSubscription = async () => {
    throw new Error('billing is away for a moment');
  };
  let during;
  try {
    during = await rule.sharedModelKeysFor(buyer.id);
  } finally {
    store.getSubscription = realSubscription;
  }
  check('a paid plan whose billing cannot be read just now: no, for that call (fail closed)', during === false);
  check('  and not kept: asked again within the 30 s, billing back, yes', (await rule.sharedModelKeysFor(buyer.id)) === true);
  delete process.env.BILLING_MODE;
  forgetBillable();
  rule.forgetSharedModelRule();
}

// ── every path ─────────────────────────────────────────────────────

section('an ordinary account with only the shared keys: no shared entry anywhere, nothing configured, nothing asked');
{
  setShared();
  const ordinary = await account('user');
  for (const provider of PROVIDERS) {
    const keys = await settings.getApiKeys(ordinary.id, provider);
    const resting = await settings.getApiKeys(ordinary.id, provider, { includeResting: true });
    check(`${provider}: getApiKeys has no shared entry, resting or not`, keys.length === 0 && resting.length === 0, JSON.stringify([keys.length, resting.length]));
    check(`${provider}: getApiKey is empty`, (await settings.getApiKey(ordinary.id, provider)) === '');
    check(`${provider}: usesSharedKey is false`, (await settings.usesSharedKey(ordinary.id, provider)) === false);
  }
  const status = await settings.providerStatus(ordinary.id);
  check('providerStatus: nothing configured, nothing shared, no spare', PROVIDERS.every((id) => status[id] && status[id].configured === false && status[id].shared === false && status[id].spare === 0), JSON.stringify(Object.fromEntries(PROVIDERS.map((id) => [id, [status[id]?.configured, status[id]?.shared, status[id]?.spare]]))));

  // With a key of its own for one provider: that one, and only its own; the shared key is no spare behind it.
  const own = await account('user', { orcarouter: 'sk-orca-own-5b-placeholder' });
  const ownKeys = await settings.getApiKeys(own.id, 'orcarouter');
  const ownStatus = await settings.providerStatus(own.id);
  check('an own key: getApiKeys holds it and nothing shared', ownKeys.length === 1 && ownKeys[0].shared === false && ownKeys[0].key === 'sk-orca-own-5b-placeholder');
  check('  providerStatus: its provider configured, own, with no spare; the others not configured', ownStatus.orcarouter.configured && ownStatus.orcarouter.own && !ownStatus.orcarouter.shared && ownStatus.orcarouter.spare === 0 && !ownStatus.openrouter.configured && !ownStatus.anthropic.configured);
  check('  usesSharedKey: false on its own provider and on the rest', (await settings.usesSharedKey(own.id, 'orcarouter')) === false && (await settings.usesSharedKey(own.id, 'openrouter')) === false);

  // The turn: Auto, a model never chosen (the built-in default), and a chosen Anthropic model.
  for (const [label, model] of [['Auto', 'auto'], ['a model never chosen', undefined], ['a chosen Anthropic model', 'anthropic/claude-opus-5']]) {
    const from = asked.length;
    const ran = await turn(ordinary, { model });
    const need = ran.last('need_key');
    check(`${label}: the turn ends on the key card, as no key`, need?.reason === 'no_key' && ran.last('done')?.stopReason === 'need_key', JSON.stringify({ need, done: ran.last('done'), error: ran.last('error'), thrown: String(ran.thrown || '') }).slice(0, 240));
    check(`  and asks no provider anything on the shared key`, onShared(from).length === 0 && !ran.text, JSON.stringify(onShared(from).map((r) => r.url)));
  }

  // The Usage page and the line above the composer (usageReport, `part: 'limits'` for the latter): no shared allowance, no
  // count of the deployment's keys, for an account that does not ride them; an administrator's shows both.
  const { usageReport } = await import('../server/usageReport.js');
  const { knownLimits } = await import('../public/js/usage-math.js');
  await store.updateUser(ordinary.id, { monthlyTokenLimit: 1_000 });
  const plainUsage = await usageReport(await store.getUserById(ordinary.id), { part: 'limits' });
  check('the Usage page and the near-limit line: no shared key, no shared allowance, no deployment count', Object.values(plainUsage.sharedKey).every((on) => on === false) && Object.keys(plainUsage.deployment).length === 0 && !knownLimits(plainUsage, 'all').some((row) => row.kind === 'shared' || row.kind === 'deploy'), JSON.stringify({ sharedKey: plainUsage.sharedKey, deployment: Object.keys(plainUsage.deployment) }));
  const riderUsage = await usageReport(await store.updateUser((await account('admin')).id, { monthlyTokenLimit: 1_000 }), { part: 'limits' });
  check('  where an administrator riding them is shown the month\'s shared allowance and the deployment\'s counts', riderUsage.sharedKey.openrouter === true && 'runcrate' in riderUsage.deployment && knownLimits(riderUsage, 'all').some((row) => row.kind === 'shared'), JSON.stringify({ sharedKey: riderUsage.sharedKey, deployment: Object.keys(riderUsage.deployment) }));

  // The provider's own door, called straight: refused for want of a key, with nothing sent.
  const from = asked.length;
  let error = null;
  try {
    for await (const _ of streamCompletion({ userId: ordinary.id, entry: { id: 'openrouter/lab/free:free', provider: 'openrouter', model: 'lab/free:free', label: 'Free', context: 64_000, maxOutput: 4_000, price: { in: 0, out: 0 }, tags: ['free'] }, system: 'Be brief.', messages: [{ role: 'user', text: 'Hi.' }], tools: [], privacy: 'standard', maskPersonal: false, effort: 'low' })) void _;
  } catch (err) {
    error = err;
  }
  check('streamCompletion for the account: no_key, and nothing sent', error?.code === 'no_key' && onShared(from).length === 0 && asked.length === from, `${error?.code} ${asked.length - from}`);
}

section('Auto with only a resting shared key: still "no key" for an ordinary account, "out" for one that may spend it (Task 5c review)');
{
  setShared(['OPENROUTER_API_KEY']);
  const ordinary = await account('user');
  const admin = await account('admin');
  const until = Date.now() + 3_600_000;
  settings.markKeyLimited(ordinary.id, 'openrouter', -1, until);
  settings.markKeyLimited(admin.id, 'openrouter', -1, until);
  const forOrdinary = await turn(ordinary, { model: 'auto' });
  check('an ordinary account: the card says no key, not out of requests', forOrdinary.last('need_key')?.reason === 'no_key', JSON.stringify(forOrdinary.last('need_key')));
  const forAdmin = await turn(admin, { model: 'auto' });
  check('an administrator, whose shared key rests: out of requests', forAdmin.last('need_key')?.reason === 'out', JSON.stringify(forAdmin.last('need_key')));
  settings.clearKeyRest(ordinary.id, 'openrouter');
  settings.clearKeyRest(admin.id, 'openrouter');
  setShared();
}

section('exempt accounts keep the shared keys, and the shared key\'s quota still applies to them');
{
  setShared(['OPENROUTER_API_KEY']);
  const admin = await account('admin');
  const status = await settings.providerStatus(admin.id);
  check('an administrator: providerStatus shows OpenRouter shared and configured', status.openrouter.configured && status.openrouter.shared && !status.openrouter.own);
  check('  getApiKeys holds the shared key, usesSharedKey is true', (await settings.getApiKeys(admin.id, 'openrouter')).some((k) => k.shared && k.key === SHARED.OPENROUTER_API_KEY) && (await settings.usesSharedKey(admin.id, 'openrouter')));
  let from = asked.length;
  const ran = await turn(admin, { model: 'auto' });
  check('  a turn on Auto runs, on the shared key', /Hello from the stand-in/.test(ran.text) && onShared(from).some((r) => r.url.startsWith(openrouter.base)), JSON.stringify({ text: ran.text, error: ran.last('error') }).slice(0, 200));

  process.env.BILLING_MODE = 'live';
  forgetBillable();
  const paid = await account('user');
  await withPlan(paid, 'plus');
  from = asked.length;
  const paidRan = await turn(paid, { model: 'auto' });
  check('a paid plan, billing live: a turn on Auto runs, on the shared key', /Hello from the stand-in/.test(paidRan.text) && onShared(from).length > 0, JSON.stringify({ text: paidRan.text, need: paidRan.last('need_key') }).slice(0, 200));

  // checkQuota with usingSharedKey: the month's shared allowance, spent, stops the turn before anything is asked.
  const capped = await account('admin');
  await store.updateUser(capped.id, { monthlyTokenLimit: 100 });
  await store.recordUsage(capped.id, { id: 'usage-5b-capped', chatId: null, model: 'openrouter/auto', inputTokens: 100, outputTokens: 50, costUsd: 0 });
  from = asked.length;
  const stopped = await turn(capped, { model: 'auto' });
  check('an administrator over the shared allowance: stopped by the quota, nothing asked', stopped.last('error')?.code === 'quota_exceeded' && asked.length === from, JSON.stringify(stopped.last('error')));
  const cappedPaid = await account('user');
  await withPlan(cappedPaid, 'max');
  await store.updateUser(cappedPaid.id, { monthlyTokenLimit: 100 });
  await store.recordUsage(cappedPaid.id, { id: 'usage-5b-capped-paid', chatId: null, model: 'openrouter/auto', inputTokens: 100, outputTokens: 50, costUsd: 0 });
  from = asked.length;
  const stoppedPaid = await turn(cappedPaid, { model: 'auto' });
  check('a paid plan over the shared allowance: stopped by the quota too', stoppedPaid.last('error')?.code === 'quota_exceeded' && asked.length === from, JSON.stringify(stoppedPaid.last('error')));
  delete process.env.BILLING_MODE;
  forgetBillable();
  setShared();
}

// ── background calls ───────────────────────────────────────────────

section('work with no one watching: a summary, a memory tidy and an automation ask nothing on the shared key');
{
  setShared();
  const ordinary = await account('user');
  const entry = { id: 'openrouter/lab/free:free', provider: 'openrouter', model: 'lab/free:free', label: 'Free', context: 100_000, maxOutput: 4_000, price: { in: 0, out: 0 }, tags: ['free'] };

  // A conversation long enough to fold, folded on the real provider door.
  const { compact } = await import('../server/compact.js');
  await store.createChat(ordinary.id, { id: 'c-5b-fold', title: 'Long' });
  const messages = [];
  for (let i = 0; i < 16; i += 1) messages.push({ id: `fold-${i}`, seq: i + 1, role: i % 2 ? 'assistant' : 'user', text: `${i} ${'word '.repeat(2_400)}` });
  let from = asked.length;
  let folded = null;
  let foldError = null;
  try {
    folded = await compact({ userId: ordinary.id, chatId: 'c-5b-fold', entry, prefs: {}, messages });
  } catch (err) {
    foldError = err;
  }
  check('a summary: not written, nothing asked on the shared key', !folded?.text && onShared(from).length === 0, `${foldError?.code || ''} ${String(foldError?.message || '').slice(0, 80)} ${onShared(from).length}`);

  // The monthly tidy of the notes, which runs on Auto: it fails quietly.
  const { stampNote } = await import('../server/memory.js');
  await settings.setPrefs(ordinary.id, { memoryTidy: true });
  await store.mergeUserSetting(ordinary.id, 'memory', { coffee: stampNote('Coffee black.', { by: 'assistant' }), sugar: stampNote('No sugar.', { by: 'assistant' }) });
  from = asked.length;
  const tidied = await (await import('../server/memoryTidy.js')).proposeTidy({ userId: ordinary.id });
  check('a memory tidy: fails quietly, nothing asked on the shared key', tidied.status === 'failed' && onShared(from).length === 0 && asked.length === from, JSON.stringify(tidied));

  // An automation: its step ends as the key card's words say it (Task 5c), with the page that shows how.
  const { normaliseSteps, startRun, advanceRun } = await import('../server/workflows.js');
  const workflow = await store.createWorkflow(ordinary.id, { id: 'wf-5b', title: 'Every morning', steps: normaliseSteps(['say good morning']), nextRunAt: null });
  from = asked.length;
  const run = await startRun(ordinary.id, workflow);
  const after = await advanceRun(run, { deadline: Date.now() + 60_000 });
  const said = String(after.steps[0].error || '');
  check('an automation: its step fails in the key card\'s words, with the page to add a key', after.status === 'failed' && /has no key to run on yet/.test(said) && /\/docs\/keys\/[a-z]+\.html/.test(said), said.slice(0, 200));
  check('  and asks nothing on the shared key', onShared(from).length === 0 && asked.length === from, String(asked.length - from));

  // Reading a picture (look_at) looks only for engines this account can reach: none on the shared keys.
  const { visionEngines } = await import('../server/vision.js');
  await store.upsertModels([{ id: 'openrouter/lab/eyes:free', provider: 'openrouter', model: 'lab/eyes:free', family: 'lab', label: 'Eyes', context: 64_000, maxOutput: 4_000, priceIn: 0, priceOut: 0, isFree: true, vision: true }]);
  (await import('../server/vision.js')).__testing.resetCache();
  const engines = await visionEngines(ordinary.id);
  check('reading a picture: no engine on a shared key', engines.length === 0, JSON.stringify(engines.map((e) => e.id)));
  const admin = await account('admin');
  (await import('../server/vision.js')).__testing.resetCache();
  check('  where an administrator has one', (await visionEngines(admin.id)).some((e) => e.provider === 'openrouter'));

  // Embedding a project's sources runs an OpenAI or Google model, on a model key: the same rule (rag.js embedderFor).
  const { embedderFor } = await import('../server/rag.js');
  check('embedding a project\'s sources: no embedder on the shared keys for an ordinary account; an administrator\'s is the deployment\'s', (await embedderFor(ordinary.id)) === null && (await embedderFor(admin.id))?.provider === 'openai');

  // A title is the first words of the message, never a model's (agent.js deriveTitle): nothing to ask anyone.
  const { deriveTitle } = await import('../server/agent.js');
  from = asked.length;
  check('a title: made from the message itself, with nothing asked', deriveTitle('Plan a trip to Huế for three days') === 'Plan a trip to Huế for three days' && asked.length === from);
}

// ── work beside a turn on an account whose model is Auto, which cannot run for it (fix round 1) ──

section('an ordinary account on Auto with only another provider\'s key: work beside a turn gives way as the turn does, never "Auto needs an OpenRouter key"');
{
  setShared();
  const { resolveRunnable, NO_AUTO_MESSAGE } = await import('../server/autoPick.js').then((m) => ({ ...m, resolveRunnable: m.resolveRunnable || (async () => { throw new Error(m.NO_AUTO_MESSAGE); }) }));
  const recommend = await import('../server/recommend.js');
  const recBefore = await recommend.getRecommended();
  const FREE = 'orcarouter/lab/beside-free';
  await store.upsertModels([{ id: FREE, provider: 'orcarouter', model: 'lab/beside-free', family: 'lab', label: 'Beside Free', context: 64_000, maxOutput: 4_000, priceIn: 0, priceOut: 0, isFree: true, vision: false }]);
  await recommend.setRecommended({ free: FREE, freeSecond: null, paid: null });
  const orcaOnly = await account('user', { orcarouter: 'sk-orca-own-beside-placeholder' });
  await settings.setPrefs(orcaOnly.id, { defaultModel: 'auto' });
  try {
    const resolved = await resolveRunnable(orcaOnly.id, 'auto').catch((err) => ({ thrown: err.message }));
    check('the model for work beside a turn: the free suggestion it can run, where Auto cannot run', resolved?.id === FREE, JSON.stringify(resolved));
    // A model that is not Auto is resolved as it always was.
    check('  a model that is not Auto is the model asked for', (await resolveRunnable(orcaOnly.id, FREE).catch(() => null))?.id === FREE);

    // run_parallel: the sub-agents run on it.
    const { runParallel } = await import('../server/subagents.js');
    const seen = [];
    const stream = async function* (opts) {
      seen.push(opts.entry?.id);
      yield { type: 'text', delta: 'Done.' };
      yield { type: 'done', stopReason: 'end_turn', toolCalls: [], usage: { input: 5, output: 2 } };
    };
    const parallel = await runParallel({ user: await store.getUserById(orcaOnly.id), chatId: null, tasks: ['Say hello.'], stream }).catch((err) => `threw: ${err.message}`);
    check('run_parallel runs its helpers on it, not on Auto', seen.length > 0 && seen.every((id) => id === FREE) && !String(parallel).includes(NO_AUTO_MESSAGE), JSON.stringify([seen, String(parallel).slice(0, 120)]));

    // A question aside on the Bot page.
    const { askAside } = await import('../server/bots/aside.js');
    const bot = await store.createBot(orcaOnly.id, { id: 'b-beside', name: 'Writer', role: 'Editor', avatar: 'minnow' });
    seen.length = 0;
    const aside = await askAside({ user: await store.getUserById(orcaOnly.id), botId: bot.id, question: 'What day did we agree on?', stream }).catch((err) => ({ thrown: err.message }));
    check('a question aside answers on it, not "no model can answer"', !aside?.thrown && seen[0] === FREE, JSON.stringify([seen, aside?.thrown || '']));

    // look_at with no file named, in a conversation with a picture (fix round 2, review 2 b): whether the model can see it is
    // the turn's own word (`canSee`), never worked out again from the account's model, which may give way to another.
    {
      const EYES = 'orcarouter/lab/beside-eyes';
      await store.upsertModels([{ id: EYES, provider: 'orcarouter', model: 'lab/beside-eyes', family: 'lab', label: 'Beside Eyes', context: 64_000, maxOutput: 4_000, priceIn: 0, priceOut: 0, isFree: true, vision: true }]);
      await recommend.setRecommended({ free: EYES, freeSecond: null, paid: null });
      await store.createChat(orcaOnly.id, { id: 'c-5b-look', title: 'A picture' });
      await store.appendMessage(orcaOnly.id, 'c-5b-look', { id: 'm-5b-look', role: 'user', text: 'What is this?', attachments: [{ id: 'att-5b-look', kind: 'image', name: 'photo.png', mime: 'image/png' }] });
      const { executeTool } = await import('../server/tools/execute.js');
      const look = async (canSee) => String((await executeTool({ user: await store.getUserById(orcaOnly.id), name: 'look_at', input: {}, chatId: 'c-5b-look', canSee }))?.content || '');
      const blind = await look(false);
      check('look_at: a turn whose model cannot see is never told the picture is already in front of it', !/already in front of you/.test(blind), blind.slice(0, 160));
      const seeing = await look(true);
      check('  and one whose model can, is', /already in front of you/.test(seeing), seeing.slice(0, 160));
      await recommend.setRecommended({ free: FREE, freeSecond: null, paid: null });
    }

    // A model pruned from the library (fix round 2): models.js hands it the OpenRouter free router, which this account cannot
    // run. Work beside a turn gives way from it as from Auto, and nothing is asked of OpenRouter.
    const PRUNED = 'orcarouter/lab/beside-pruned';
    const prunedFor = await resolveRunnable(orcaOnly.id, PRUNED).catch((err) => ({ thrown: err.message }));
    check('a model pruned from the library: the free suggestion it can run, never the OpenRouter router it cannot', prunedFor?.id === FREE && !prunedFor.retiredFrom, JSON.stringify(prunedFor));
    await settings.setPrefs(orcaOnly.id, { defaultModel: PRUNED });
    seen.length = 0;
    const askedBefore = asked.length;
    const prunedParallel = await runParallel({ user: await store.getUserById(orcaOnly.id), chatId: null, tasks: ['Say hello.'], stream }).catch((err) => `threw: ${err.message}`);
    check('  run_parallel runs its helpers on it, and nothing is asked of OpenRouter', seen.length > 0 && seen.every((id) => id === FREE) && !asked.slice(askedBefore).some((r) => r.url.startsWith(openrouter.base)), JSON.stringify([seen, String(prunedParallel).slice(0, 100)]));
    await settings.setPrefs(orcaOnly.id, { defaultModel: 'auto' });

    // An incognito conversation never gives way (PRV-022): nor does the work beside a turn in one (fix round 2, review 2 a).
    const hiddenResolve = await resolveRunnable(orcaOnly.id, 'auto', { incognito: true }).catch((err) => ({ thrown: err.message }));
    check('in an incognito conversation, the work beside a turn does not give way: what Auto needs is said', hiddenResolve?.thrown === NO_AUTO_MESSAGE, JSON.stringify(hiddenResolve).slice(0, 160));
    await store.createChat(orcaOnly.id, { id: 'c-5b-hidden', title: 'Hidden', incognito: true });
    seen.length = 0;
    const hiddenParallel = await runParallel({ user: await store.getUserById(orcaOnly.id), chatId: 'c-5b-hidden', tasks: ['Say hello.'], stream }).catch((err) => `threw: ${err.message}`);
    check('  run_parallel in one runs no helper on the suggestion', seen.length === 0 && String(hiddenParallel).includes(NO_AUTO_MESSAGE), JSON.stringify([seen, String(hiddenParallel).slice(0, 120)]));

    // Final review L355: a lookup of the conversation that fails (a database hiccup) is read as incognito, never as "not
    // incognito", so an incognito conversation's helpers cannot give way to a fallback model then either. Each of the three
    // asks the store itself; here the store throws, in a conversation that is not incognito, and none of them gives way.
    await store.createChat(orcaOnly.id, { id: 'c-5b-hiccup', title: 'Ordinary' });
    const realGetChat = store.getChat;
    try {
      store.getChat = async () => {
        throw new Error('The database did not answer.');
      };
      const hiccupUser = await store.getUserById(orcaOnly.id);
      seen.length = 0;
      const parallelHiccup = await runParallel({ user: hiccupUser, chatId: 'c-5b-hiccup', tasks: ['Say hello.'], stream }).catch((err) => `threw: ${err.message}`);
      check('a lookup of the conversation that fails: run_parallel runs no helper on the suggestion, as in incognito', seen.length === 0 && String(parallelHiccup).includes(NO_AUTO_MESSAGE), JSON.stringify([seen, String(parallelHiccup).slice(0, 120)]));
      const { runDeepResearch } = await import('../server/research/index.js');
      seen.length = 0;
      const researched = await runDeepResearch({ question: 'Anything new?', userId: orcaOnly.id, user: hiccupUser, chatId: 'c-5b-hiccup', deps: { stream, search: async () => [], readPage: async () => '' } }).then(
        (r) => ({ returned: JSON.stringify(r).slice(0, 120) }),
        (err) => ({ thrown: err.message }),
      );
      check('  nor does research', seen.length === 0 && researched?.thrown === NO_AUTO_MESSAGE, JSON.stringify([seen, researched]).slice(0, 200));
      const { CLOUD_IMPLEMENTATIONS } = await import('../server/tools/cloud.js');
      const askedBeforeRead = asked.length;
      const extracted = await CLOUD_IMPLEMENTATIONS.extract({ url: 'http://10.0.0.1/page', what: 'the title' }, { userId: orcaOnly.id, chatId: 'c-5b-hiccup' }).then(
        (r) => ({ returned: String(r).slice(0, 120) }),
        (err) => ({ thrown: err.message }),
      );
      check('  nor does reading a page for what was asked (extract), and nothing is asked of anyone', extracted?.thrown === NO_AUTO_MESSAGE && asked.length === askedBeforeRead, JSON.stringify(extracted));
    } finally {
      store.getChat = realGetChat;
    }
    // With the store answering, the same ordinary conversation's helpers still give way: only the failed lookup changed.
    seen.length = 0;
    const answered = await runParallel({ user: await store.getUserById(orcaOnly.id), chatId: 'c-5b-hiccup', tasks: ['Say hello.'], stream }).catch((err) => `threw: ${err.message}`);
    check('  and with the store answering, that ordinary conversation\'s helpers still give way to the suggestion', seen.length > 0 && seen.every((id) => id === FREE), JSON.stringify([seen, String(answered).slice(0, 120)]));

    // Final review L356, the same class: a failed lookup of the conversation a tool runs in is never read as "not
    // incognito" where that would remember or recall. On the model chosen (so nothing gives way, and only what is withheld
    // is in question), run_parallel's helpers are offered no memory tool and no recall of earlier conversations, and no
    // tool writes a note, reads the notes, searches or reads earlier conversations, or saves a skill. Only this
    // conversation's lookup fails; another conversation, to be read, is there.
    {
      const { MEMORY_TOOLS } = await import('../server/memory.js');
      const { CLOUD_IMPLEMENTATIONS } = await import('../server/tools/cloud.js');
      const RECALL = [...MEMORY_TOOLS, 'search_chats', 'read_chat'];
      await store.createChat(orcaOnly.id, { id: 'c-5b-other', title: 'Another' });
      await store.appendMessage(orcaOnly.id, 'c-5b-other', { id: 'm-5b-other', role: 'user', text: 'The zebra budget is due on Friday.' });
      await settings.setPrefs(orcaOnly.id, { defaultModel: FREE });
      const offered = [];
      const seeTools = async function* (opts) {
        seen.push(opts.entry?.id);
        offered.push(...(opts.tools || []).map((tool) => tool.name));
        yield { type: 'text', delta: 'Done.' };
        yield { type: 'done', stopReason: 'end_turn', toolCalls: [], usage: { input: 5, output: 2 } };
      };
      const helpers = async () => {
        seen.length = 0;
        offered.length = 0;
        const said = await runParallel({ user: await store.getUserById(orcaOnly.id), chatId: 'c-5b-hiccup', tasks: ['Say hello.'], stream: seeTools }).catch((err) => `threw: ${err.message}`);
        return { seen: [...seen], recall: offered.filter((name) => RECALL.includes(name)), offered: offered.length, said: String(said).slice(0, 100) };
      };
      const tool = (name, input) =>
        CLOUD_IMPLEMENTATIONS[name](input, { userId: orcaOnly.id, chatId: 'c-5b-hiccup' }).then(
          (r) => ({ returned: JSON.stringify(r).slice(0, 100) }),
          (err) => ({ thrown: err.message }),
        );
      const notes = async () => JSON.stringify((await store.getUserSetting(orcaOnly.id, 'memory')) || {});
      const skills = async () => (await store.listSkills(orcaOnly.id)).map((s) => s.name);
      const answering = await helpers();
      check('with the store answering, an ordinary conversation\'s helpers are offered the memory tools and recall (so the next checks mean something)', answering.recall.length > 0 && answering.seen.every((id) => id === FREE), JSON.stringify(answering));
      try {
        store.getChat = async (userId, chatId) => {
          if (chatId === 'c-5b-hiccup') throw new Error('The database did not answer.');
          return realGetChat.call(store, userId, chatId);
        };
        const failed = await helpers();
        check('a lookup of the conversation that fails: run_parallel\'s helpers run on the model chosen, offered nothing that remembers or recalls', failed.seen.length > 0 && failed.seen.every((id) => id === FREE) && failed.offered > 0 && failed.recall.length === 0, JSON.stringify(failed));
        const notesBefore = await notes();
        const wrote = await tool('memory_write', { key: 'hiccup-note', content: 'Kept from a conversation the store could not read.' });
        check('  memory_write refuses, and no note is written', !!wrote.thrown && (await notes()) === notesBefore && !(await notes()).includes('hiccup-note'), JSON.stringify(wrote));
        const read = await tool('memory_read', {});
        check('  memory_read refuses: the notes are not read', !!read.thrown, JSON.stringify(read));
        const searched = await tool('search_chats', { query: 'zebra' });
        check('  search_chats refuses: earlier conversations are not searched', !!searched.thrown, JSON.stringify(searched));
        const opened = await tool('read_chat', { chat_id: 'c-5b-other' });
        check('  read_chat refuses: another conversation is not read', !!opened.thrown && !/zebra/i.test(opened.thrown), JSON.stringify(opened));
        const skillsBefore = await skills();
        const skill = await tool('skill_write', { name: 'hiccup-skill', description: 'Made from a conversation the store could not read.', instructions: 'Say hello.' });
        check('  skill_write refuses, and no skill is saved', !!skill.thrown && JSON.stringify(await skills()) === JSON.stringify(skillsBefore), JSON.stringify(skill));
        check('  and each says the conversation could not be looked up, never that it is incognito', [wrote, read, searched, opened, skill].every((r) => /could not be looked up/.test(r.thrown || '') && !/incognito/i.test(r.thrown || '')), [wrote, read, searched, opened, skill].map((r) => r.thrown).join(' | '));
      } finally {
        store.getChat = realGetChat;
        await settings.setPrefs(orcaOnly.id, { defaultModel: 'auto' });
      }
      const after = await tool('memory_read', {});
      check('  with the store answering again, the notes are read as before', !after.thrown, JSON.stringify(after));
    }
    // The class: every lookup of a conversation in server/ that reads a failure as "no conversation" is listed here, once,
    // with why it may. None of them decides whether a conversation is incognito: those fail closed, as above.
    {
      const nodeFs = await import('node:fs');
      const serverDir = new URL('../server/', import.meta.url);
      const files = (dir) =>
        nodeFs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (dir.href === serverDir.href && e.name === 'store' ? [] : files(new URL(`${e.name}/`, dir))) : e.name.endsWith('.js') ? [new URL(e.name, dir)] : []));
      const MAY = {
        'compact.js compact': 'the fold a summary refused: with no conversation, nothing is held',
        'memory.js memoryScope': 'where a note goes, after memoryAllowed has looked the conversation up and refused on a failure',
        'subagents.js projectContext': 'the project a helper is told about: with none, it is told of none',
        'tools/cloud.js ownerOfChat': 'whose tasks a conversation\'s are: with none, the account\'s',
        'tools/cloud.js readChatTool': 'the conversation asked for, not the one asked from: with none, it cannot be read',
      };
      const found = [];
      for (const url of files(serverDir)) {
        const text = nodeFs.readFileSync(url, 'utf8');
        for (const m of text.matchAll(/getChat\([^)]*\)\.catch\(\(\)\s*=>\s*(?:null|undefined|false|\{\s*\})\)/g)) {
          const fn = [...text.slice(0, m.index).matchAll(/function\*?\s+(\w+)\s*\(/g)].pop()?.[1] || '?';
          found.push(`${url.href.slice(serverDir.href.length)} ${fn}`);
        }
      }
      const extra = found.filter((site, i) => !(site in MAY) || found.indexOf(site) !== i);
      check('the class: a lookup that reads a failure as no conversation is one of the listed few, once each, and none decides incognito', extra.length === 0 && found.length > 0, extra.join(', ') || found.join(', '));
    }

    // With nothing it can run instead: what Auto needs is said, as before.
    await recommend.setRecommended({ free: 'auto', freeSecond: null, paid: null });
    const none = await resolveRunnable(orcaOnly.id, 'auto').catch((err) => ({ thrown: err.message }));
    check('  with nothing it can run instead, the same sentence as before', none?.thrown === NO_AUTO_MESSAGE, JSON.stringify(none));
    const prunedNone = await resolveRunnable(orcaOnly.id, PRUNED).catch((err) => ({ thrown: err.message, code: err.code }));
    check('  and for the pruned model, that it is no longer offered: no provider named, no router handed out', prunedNone?.code === 'model_gone' && /no longer offered/.test(prunedNone.thrown || '') && !/openrouter|orcarouter/i.test(prunedNone.thrown || ''), JSON.stringify(prunedNone));

    // The class: every resolver of the account's model that may meet Auto either gives way (resolveRunnable) or is listed
    // here with why it may fail instead.
    const fs = await import('node:fs');
    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
    const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : /\.m?js$/.test(d.name) ? [path.join(dir, d.name)] : []));
    const users = Object.fromEntries(walk(path.join(root, 'server')).map((file) => [path.relative(root, file).replace(/\\/g, '/'), (code(fs.readFileSync(file, 'utf8')).match(/\bresolveForUser\b/g) || []).length]).filter(([, n]) => n > 0));
    // [how many, why it may fail rather than give way]
    const MAY_FAIL = {
      'server/autoPick.js': [3, 'the resolver itself, resolveRunnable\'s first try, and the candidates it gives way to (one that has gone is skipped)'],
      'server/agent.js': [3, 'the turn itself, which gives way on model_gone before a word (`gone`), and its candidates (one that has gone is skipped)'],
      'server/memoryTidy.js': [3, 'the monthly tidy runs on Auto by its nature (the privacy notice names OpenRouter\'s Auto): with no Auto it fails quietly'],
      'server/bots/review.js': [2, 'a bot\'s memory review runs on Auto by its nature: with no Auto it fails quietly'],
      'server/roleModel.js': [2, 'a cheap model kept in preferences, inside a try: on failure the conversation\'s own model does the work'],
    };
    const off = [...new Set([...Object.keys(MAY_FAIL), ...Object.keys(users)])].filter((file) => MAY_FAIL[file]?.[0] !== users[file]).map((file) => `${file}: ${users[file] || 0} (listed ${MAY_FAIL[file]?.[0] || 0})`);
    check('every other resolver of the account\'s model gives way (resolveRunnable); these are the only ones that may fail, each said why', off.length === 0, off.length ? `${off.join('; ')}: use resolveRunnable, or list it here with why` : '');
  } finally {
    await recommend.setRecommended(recBefore);
  }
}

section('CoArena\'s deployment key (1.36.1): a CoArena suggestion runs on it for those the rule lets spend it, free models only; an ordinary account never spends it');
{
  // The owner, 2026-12-03 ("Cho CoArena vào gợi ý"): COARENA_API_KEY may serve a CoArena suggestion, held to the one rule
  // every shared model key is (guests, administrators and paid plans), within CoArena's own limits (freeTier.js), and only
  // for a free model. CoArena is a stand-in at `fetch`, which records the key each request carried.
  const recommend = await import('../server/recommend.js');
  const { forgetSharedModelRule } = rule;
  const LUNA = 'coarena/gpt-6-luna';
  const KIMI = 'coarena/kimi-k3';
  const FLASH = 'runcrate/lab/rc-free';
  const recBefore = await recommend.getRecommended();
  const coarena = fakeOpenAI({ base: 'https://coarena.ai/api/v1', turns: [{ text: 'Hello from CoArena\'s stand-in.' }] });
  const suiteFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(`${coarena.base}/`)) return suiteFetch(input, init);
    // Answered by a stand-in, as OpenRouter's are: only this section routes CoArena there, so one outside it is still a leak.
    asked.push({ url, keys: [new Headers(init.headers || undefined).get('authorization')].filter(Boolean).map(String), standIn: true });
    return coarena.handle(url, init);
  };
  setShared(['COARENA_API_KEY']);
  process.env.COARENA_FREE_MINUTE = '1000';
  try {
    const row = (id, isFree) => ({ id, provider: id.split('/')[0], model: id.slice(id.indexOf('/') + 1), family: 'other', label: id.split('/').pop(), description: null, context: 128_000, maxOutput: 8_000, priceIn: isFree ? 0 : 0.6, priceOut: isFree ? 0 : 2.5, isFree, vision: false, releasedAt: '2026-11-01T00:00:00.000Z' });
    await store.upsertModels([row(LUNA, true), row(KIMI, false), row(FLASH, true)]);
    await recommend.setRecommended({ free: LUNA, freeSecond: FLASH });

    // An ordinary account: the deployment's CoArena key is not its to spend, so the next suggestion, or the key card.
    const withRuncrate = await account('user', { runcrate: `rc_live_${'Or4d1n4ry5'.repeat(6)}Or4d` });
    const status = await settings.providerStatus(withRuncrate.id);
    const suggested = await recommend.suggestionFor(status);
    const givesWay = (await recommend.fallbackFor(status, { failed: 'anthropic/claude-opus-5', reason: 'no_key' })).map((c) => c.id);
    check('an ordinary account with its own key of another provider: CoArena is not configured for it, and it is suggested the next one', status.coarena?.configured !== true && suggested?.id === FLASH && (await settings.getPrefs(withRuncrate.id)).defaultModel === FLASH, JSON.stringify([status.coarena, suggested]));
    check('  nor does a turn give way to CoArena for it', JSON.stringify(givesWay) === JSON.stringify([FLASH]), givesWay.join());
    const bare = await account('user');
    const from = asked.length;
    const carded = await turn(bare);
    check('an ordinary account with no key: the key card, CoArena\'s offered first as top 1 is its, and not one request on the deployment\'s CoArena key', carded.last('need_key')?.reason === 'no_key' && carded.last('need_key')?.provider === 'coarena' && onShared(from).length === 0 && coarena.chats().length === 0, JSON.stringify([carded.last('need_key'), onShared(from).length, coarena.chats().length]));

    // An administrator may spend it: the suggestion runs there.
    const admin = await account('admin');
    forgetSharedModelRule(admin.id);
    const ran = await turn(admin);
    const reached = coarena.chats();
    check('an administrator with no key of its own: its CoArena suggestion runs on the deployment\'s CoArena key', /Hello from CoArena/.test(ran.text) && reached.length === 1 && reached[0].headers.get('authorization') === `Bearer ${SHARED.COARENA_API_KEY}` && reached[0].body?.model === 'gpt-6-luna', JSON.stringify([ran.text, ran.last('error'), reached.length]));
    // A paid CoArena model is never run on it: refused before a request, and the turn gives way to the free suggestion.
    const paid = await turn(admin, { model: KIMI });
    const asking = coarena.chats().slice(1).map((request) => request.body?.model);
    check('the deployment\'s CoArena key never runs a paid CoArena model: none is asked for, and the turn gives way to the free one', !asking.includes('kimi-k3') && paid.last('model_fallback')?.to?.id === LUNA && asking.every((model) => model === 'gpt-6-luna'), JSON.stringify([asking, paid.last('model_fallback'), paid.last('error')]));
  } finally {
    globalThis.fetch = suiteFetch;
    delete process.env.COARENA_FREE_MINUTE;
    setShared();
    await recommend.setRecommended(recBefore);
  }
}

// ── the cache ──────────────────────────────────────────────────────

section('the answer is kept, and a role or plan change is heard on the next turn');
{
  setShared(['OPENROUTER_API_KEY']);
  const person = await account('user');
  check('an ordinary account: no', (await rule.sharedModelKeysFor(person.id)) === false);
  // Made an administrator the way the owner's page does it (app.js PUT /admins/:id), which forgets the answer.
  await store.setAdminPermissions(person.id, ['feedback']);
  check('  the answer is kept until it is forgotten (one read a turn, not one a call)', (await rule.sharedModelKeysFor(person.id)) === false);
  rule.forgetSharedModelRule(person.id);
  let from = asked.length;
  const promoted = await turn(person, { model: 'auto' });
  check('made an administrator: the next turn runs on the shared key', /Hello from the stand-in/.test(promoted.text) && onShared(from).length > 0, JSON.stringify(promoted.last('need_key')));
  await store.setUserRole(person.id, 'user');
  rule.forgetSharedModelRule(person.id);
  from = asked.length;
  const demoted = await turn(person, { model: 'auto' });
  check('no longer one: the next turn ends on the key card, nothing asked', demoted.last('need_key')?.reason === 'no_key' && onShared(from).length === 0);

  // A plan that starts forgets billing's answer (sepay.js, promo.js, routes/billing.js: forgetBillable), and this one with it.
  process.env.BILLING_MODE = 'live';
  forgetBillable();
  const buyer = await account('user');
  check('a free account, billing live: no', (await rule.sharedModelKeysFor(buyer.id)) === false);
  await withPlan(buyer, 'plus');
  forgetBillable(buyer.id);
  from = asked.length;
  const bought = await turn(buyer, { model: 'auto' });
  check('a plan bought: the next turn runs on the shared key', /Hello from the stand-in/.test(bought.text) && onShared(from).length > 0, JSON.stringify(bought.last('need_key')));
  delete process.env.BILLING_MODE;
  forgetBillable();
  check('billing back in preview: the plan no longer counts for an ordinary account', (await rule.sharedModelKeysFor(buyer.id)) === false);
  setShared();
}

// ── the scan: every reader of a model key, by what it is ───────────

section('every caller of getApiKeys/getApiKey, and every read of a model key\'s variable, is one of these, each said for what it is');
{
  const fs = await import('node:fs');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  // Source without its comments, so a sentence about a key is not a read of one.
  const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? (d.name === 'node_modules' ? [] : walk(path.join(dir, d.name))) : /\.(m?js|cjs)$/.test(d.name) ? [path.join(dir, d.name)] : [])) : []);
  const files = ['server', 'worker', 'api', 'scripts'].flatMap((dir) => walk(path.join(root, dir))).map((file) => ({ file: path.relative(root, file).replace(/\\/g, '/'), text: code(fs.readFileSync(file, 'utf8')) }));

  // The model keys are the providers' (settings.js ENV_KEYS), as providerStatus names them; the tools' keys are another list.
  const status = await settings.providerStatus(owner.id);
  const MODEL_VARS = Object.values(status).map((one) => one.envVar).sort();
  const { POOLED } = await import('../server/keyPool.js');
  const TOOL_VARS = [...Object.values(POOLED).flatMap((service) => service.env), 'GEMINI_API_KEY', 'STACKEXCHANGE_KEY', 'THESPORTSDB_KEY'].sort();
  check('the model keys are the seven providers\' and nothing else', MODEL_VARS.join() === ['ANTHROPIC_API_KEY', 'COARENA_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'ORCAROUTER_API_KEY', 'RUNCRATE_API_KEY'].join(), MODEL_VARS.join());
  check('no tool key is a model key, and no model key a tool key: the rule is never asked of a tool', !TOOL_VARS.some((name) => MODEL_VARS.includes(name)), TOOL_VARS.join());

  // [how many, what kind, why]. 'model': a model runs on what it returns, so it obeys the rule (it does, by going through
  // getApiKeys). 'tool': a tool's own key, which stays on the system's keys (owner, 2026-11-30). 'deployment': the
  // deployment's own key, read for the deployment (its figures, its list of models, its refusals), never spent on an
  // account's behalf. 'rule': settings.js, where the rule is asked. 'name': a variable's name, not its value. 'operator':
  // a script somebody runs by hand on their own machine, not the server.
  const CALLERS = {
    'server/settings.js': [1, 'rule', 'getApiKey is the first of getApiKeys, which asks the rule (sharedKeyFor)'],
    'server/providers/index.js': [2, 'model', 'the one door every model call goes through: a turn, a summary, research, sub-agents, the Bot page, memory, the action check, extraction'],
    'server/agent.js': [1, 'model', 'Auto that cannot run: no key, or only resting ones (Task 5c review)'],
    'server/autoPick.js': [2, 'model', 'whether Auto can run, for a turn and for everything that resolves the account\'s model; where it cannot, whether its keys rest or are absent (resolveRunnable)'],
    'server/models.js': [1, 'model', 'the catalogue check: one model call per built-in model'],
    'server/vision.js': [1, 'model', 'reading a picture (look_at): the engines this account can reach'],
    'server/rag.js': [2, 'model', 'embedding a project\'s sources: an OpenAI or Google model, on a model key'],
    'server/tools/cloud.js': [1, 'model', 'making a picture: a Gemini image model, on a Google model key'],
    'server/usageReport.js': [4, 'model', 'the Usage page: the account\'s own keys\' figures; a shared entry is skipped'],
    'server/search.js': [1, 'tool', 'Gemini search grounding: the deployment\'s search key is read first, directly (below); this adds the account\'s own Google key where the deployment has none'],
  };
  const ENV_READS = {
    'server/settings.js': [12, 'rule', 'ENV_KEYS (its names, and which providers a key may be kept for), sharedKeyFor and providerStatus: the only reads made on an account\'s behalf, each behind the rule; deploymentHasSharedModelKey, a yes or no for the notice'],
    'server/search.js': [1, 'tool', 'Gemini search grounding on GEMINI_API_KEY or GOOGLE_API_KEY: search stays on the system\'s keys'],
    'server/app.js': [1, 'deployment', 'the owner\'s "Check again now" of a refused deployment key'],
    'server/freeTier.js': [4, 'deployment', 'the deployment key\'s refusals and what was counted on it, and whether the shared OpenRouter key has bought credit, which all guests\' daily share follows (Task 7)'],
    'server/models.js': [1, 'deployment', 'reading a provider\'s list of models for the library'],
    'server/providerLive.js': [6, 'deployment', 'what each provider says of the deployment\'s own account'],
    'server/usageReport.js': [3, 'deployment', 'the administrators\' Free allowances page: the deployment key\'s figures; and the shared OpenRouter key\'s status, read by the daily catalogue refresh with that page\'s reader, for all guests\' daily share (Task 7)'],
    'server/sharedKeys.js': [10, 'deployment', 'the boot warning to whoever runs the server: which keys are set, and which of them guests reach (Task 7)'],
    'server/providers/registry.js': [4, 'name', 'each OpenAI-compatible provider\'s variable, named'],
    'scripts/orca-probe.mjs': [5, 'operator', 'a probe of OrcaRouter run by hand'],
    'scripts/providers-check.mjs': [2, 'operator', 'a check of Runcrate and CoArena run by hand'],
    'scripts/usage-probe.mjs': [6, 'operator', 'a probe of usage figures run by hand'],
  };
  const varPattern = new RegExp(`\\b(?:${MODEL_VARS.join('|')})\\b|\\.envKey\\b|\\bENV_KEYS\\b`, 'g');
  const found = { callers: {}, reads: {} };
  for (const { file, text } of files) {
    const calls = (text.replace(/\bfunction getApiKeys?\(/g, '').match(/\bgetApiKeys?\(/g) || []).length;
    const reads = (text.match(varPattern) || []).length;
    if (calls) found.callers[file] = calls;
    if (reads) found.reads[file] = reads;
  }
  const differ = (table, seen) => [...new Set([...Object.keys(table), ...Object.keys(seen)])].filter((file) => table[file]?.[0] !== seen[file]).map((file) => `${file}: ${seen[file] || 0} (listed ${table[file]?.[0] || 0})`);
  const callersOff = differ(CALLERS, found.callers);
  const readsOff = differ(ENV_READS, found.reads);
  check('every caller of getApiKeys and getApiKey is listed, as many times as it calls', callersOff.length === 0, callersOff.length ? `${callersOff.join('; ')}: list each in CALLERS, as a model path (it obeys) or a tool path (it stays), and say why` : '');
  check('every read of a model key\'s variable is listed, as many times as it reads', readsOff.length === 0, readsOff.length ? `${readsOff.join('; ')}: list each in ENV_READS, and say whose behalf it is read on` : '');
  for (const [kind, title] of [['model', 'model paths (obey the rule, through getApiKeys)'], ['tool', 'tool paths (stay on the system\'s keys)'], ['deployment', 'the deployment\'s own key, for the deployment'], ['rule', 'the rule'], ['name', 'names'], ['operator', 'scripts run by hand']]) {
    const rows = [...Object.entries(CALLERS).map(([file, row]) => ['calls', file, row]), ...Object.entries(ENV_READS).map(([file, row]) => ['reads', file, row])].filter(([, , row]) => row[1] === kind);
    if (rows.length) console.log(`    ${title}:\n${rows.map(([what, file, row]) => `      ${file} (${what} ×${row[0]}): ${row[2]}`).join('\n')}`);
  }

  // The rule is asked where the keys are handed out, and for the boot payload; nowhere a tool's key is.
  const askers = files.filter(({ file, text }) => file !== 'server/sharedModelKeys.js' && /sharedModelKeys\.js['"]/.test(text)).map(({ file }) => file).sort();
  check('only settings.js and the boot payload ask the rule: no tool path does', askers.join() === ['server/app.js', 'server/settings.js'].join(), askers.join());
  const settingsCode = files.find(({ file }) => file === 'server/settings.js').text;
  check('settings.js reads a model key\'s variable for an account only behind the rule', /async function sharedKeyFor\(userId, provider\) \{[\s\S]{0,200}sharedModelKeysFor\(userId\)/.test(settingsCode) && /const mayShare = [^;]*sharedModelKeysFor\(userId\)/.test(settingsCode) && /const shared = mayShare && /.test(settingsCode) && (settingsCode.match(/process\.env\[/g) || []).length === 3);
}

console.log(`\n${passed} passed, ${failures} failed.`);
const leaked = asked.filter(sharedKeyIn).filter((r) => !r.standIn && !r.url.startsWith(openrouter.base));
if (leaked.length) {
  console.log(`\x1b[31m${leaked.length} request(s) carried a shared key somewhere other than the stand-in: ${leaked.map((r) => r.url).slice(0, 3).join(' | ')}\x1b[0m`);
  failures += 1;
}
process.exit(failures ? 1 : 0);

// A turn says what happened to it (1.36.0, Task 2c): what it cost, whether the answer is whole, what an
// error means for the key it was sent with, and which model answered.
//
// Fixtures marked DOCS are copied from a provider's own page, saved word for word on 2026-11-24 in
// .superpowers/sdd/2026-11-23-providers-clips-docs-guests/docs-pages-2026-11-24/ (each names its file and
// address); LIVE, from an answer seen that day with the owner's keys (task-2c-addendum.md). No request
// from here reaches the network.
//
//   node test/honest-turns.test.mjs
import os from 'node:os';
import path from 'node:path';
import { removeTemp } from './lib/tmp.mjs';
import { fakeOpenAI, serve, chunk } from './helpers/fakeOpenAI.mjs';

process.env.ENCRYPTION_KEY ||= 'honest-turns-test-encryption-key';
process.env.SESSION_SECRET ||= 'honest-turns-test-session-secret';
process.env.DATA_DIR = path.join(os.tmpdir(), `ai-remote-honest-turns-${process.pid}`);
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
delete process.env.FREE_TIER_ONLY;
for (const name of ['OPENROUTER_API_KEY', 'ORCAROUTER_API_KEY', 'RUNCRATE_API_KEY', 'COARENA_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_BASE_URL', 'PRICE_MARKUP']) delete process.env[name];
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

// The browser's own words, in both languages, without a browser: its modules read `document` at load.
globalThis.document ??= /** @type {any} */ ({ documentElement: { lang: 'en', setAttribute() {} }, querySelectorAll: () => [], addEventListener() {} });
globalThis.localStorage ??= /** @type {any} */ ({ getItem: () => null, setItem() {} });

const { initStore } = await import('../server/store/index.js');
const store = await initStore();
const { setApiKey } = await import('../server/settings.js');
const { streamCompletion } = await import('../server/providers/index.js');
const catalog = await import('../server/providers/catalog.js');
const { runAgent } = await import('../server/agent.js');
const { translateMessage } = await import('../server/i18n/index.js');
const { en } = await import('../public/js/locales/en.js');
const { vi } = await import('../public/js/locales/vi.js');
const { __testing: wire } = await import('../server/providers/openaiCompatible.js');

const BASE = { openrouter: 'https://openrouter.ai/api/v1', orcarouter: 'https://api.orcarouter.ai/v1', runcrate: 'https://api.runcrate.ai/v1', coarena: 'https://coarena.ai/api/v1' };
const ROUTERS = Object.keys(BASE);
const KEYS = { openrouter: 'sk-or-v1-honest-one', orcarouter: 'sk-orca-honest-one', runcrate: `rc_live_${'Ab3dE6gH9k'.repeat(6)}Ab3d`, coarena: `coa_${'Pq7rS2tU5v'.repeat(3)}Pq`, google: 'AIza-honest-one' };
// In every refusal the stand-ins send: never to reach what a person or a model reads.
const VENDOR = 'VENDOR-SAYS-7f3a';

let users = 0;
const newUser = async (keys = {}) => {
  users += 1;
  const id = `u-honest-${users}`;
  const user = await store.createUser({ id, email: `${id}@example.com`, name: 'Honest', passwordHash: 'x', role: 'user' });
  for (const [provider, key] of Object.entries(keys)) await setApiKey(id, provider, key);
  return user;
};
const freeEntry = (provider, model = 'lab/free-model') => ({ id: `${provider}/${model}`, provider, model, label: 'Free model', context: 128_000, maxOutput: 8_000, price: { in: 0, out: 0 }, tags: ['free'] });
const paidEntry = (provider, model = 'lab/paid-model') => ({ id: `${provider}/${model}`, provider, model, label: 'Paid model', context: 128_000, maxOutput: 8_000, price: { in: 1, out: 5 }, tags: [] });

// One call through the real dispatcher and the real adapter: what came out, and what it threw.
async function call({ userId, entry, messages = [{ role: 'user', text: 'Say hello.' }], tools = [], ...more }) {
  const events = [];
  const waits = [];
  let error = null;
  try {
    for await (const event of streamCompletion({ userId, entry, system: 'Be brief.', messages, tools, privacy: 'standard', maskPersonal: false, effort: 'medium', sleep: async (ms) => waits.push(ms), ...more })) events.push(event);
  } catch (err) {
    error = err;
  }
  const text = events.filter((e) => e.type === 'text').map((e) => e.delta).join('');
  return { events, text, done: events.find((e) => e.type === 'done') || null, error, waits };
}

// One whole turn in a conversation of its own: what the page was told, what was stored, and what it threw.
let chats = 0;
async function turn({ user, model, ask = 'Say hello.', run = runAgent }) {
  chats += 1;
  const chat = await store.createChat(user.id, { id: `c-honest-${chats}`, title: 'Honest' });
  await store.appendMessage(user.id, chat.id, { id: `m-honest-${chats}`, role: 'user', text: ask });
  const events = [];
  let error = null;
  await run({ userId: user.id, user, chatId: chat.id, modelId: model, emit: (type, payload) => (events.push({ type, payload }), true) }).catch((err) => {
    error = err;
  });
  const stored = (await store.listMessages(user.id, chat.id)).filter((m) => m.role === 'assistant');
  const last = (type) => events.filter((e) => e.type === type).at(-1)?.payload;
  return { chatId: chat.id, events, error, stored, last, shown: events.filter((e) => e.type === 'text').map((e) => e.payload.delta).join('') };
}
const listed = (id, over = {}) => {
  const [provider, ...rest] = id.split('/');
  return store.upsertModels([{ id, provider, model: rest.join('/'), family: 'other', label: rest.at(-1), context: 128_000, maxOutput: 8_000, priceIn: 0, priceOut: 0, isFree: true, ...over }]);
};
// A reply with a usage block of its own, as a provider's last chunk carries it.
const answering = (usage, model = 'lab/free-model') => ({ chunks: [chunk({ role: 'assistant', content: 'Hello ' }, null, {}, model), chunk({ content: 'there.' }, null, {}, model), chunk({}, 'stop', {}, model), { ...chunk({}, null, {}, model), choices: [], ...(usage ? { usage } : {}) }, '[DONE]'] });

/* ── what a turn cost (Step 3) ─────────────────────────────────────── */

section('a stated cost beats "this model is free", in both directions; nothing stated is not nothing spent');
{
  const usage = { input: 1_000_000, output: 100_000 };
  // [what it is, the entry, what was stated, dollars or null, by whom]
  const table = [
    ['stated 0 on a free model', freeEntry('openrouter'), 0, 0, 'provider'],
    ['stated 0 on a model listed at a price', paidEntry('openrouter'), 0, 0, 'provider'],
    ['stated 0 on a model nobody priced', { ...paidEntry('openrouter'), price: null }, 0, 0, 'provider'],
    ['stated on a free model: billed past its allowance', freeEntry('runcrate'), 0.004, 0.004, 'provider'],
    ['stated on a paid model', paidEntry('orcarouter'), 0.00846, 0.00846, 'provider'],
    ['nothing stated, free by its price', freeEntry('orcarouter'), undefined, 0, 'estimate'],
    ['nothing stated, listed at a price and free by its provider\'s word', { ...paidEntry('runcrate'), tags: ['free'] }, undefined, 0, 'estimate'],
    ['nothing stated, not free, a price known', paidEntry('coarena'), undefined, 1.5, 'estimate'],
    ['nothing stated, not free, no price known: not known, never 0', { ...paidEntry('openrouter'), price: null }, undefined, null, null],
    ['a null is nothing stated', { ...paidEntry('openrouter'), price: null }, null, null, null],
  ];
  for (const [label, entry, stated, usd, source] of table) {
    const priced = catalog.priceTurn(entry, { ...usage, ...(stated === undefined ? {} : { costUsd: stated }) });
    check(label, usd == null ? priced === null : priced?.usd === usd && priced.source === source, JSON.stringify(priced));
  }

  // LIVE, 2026-11-24 (task-2c-addendum.md A): OpenRouter's usage on a free turn, whole.
  const LIVE_USAGE = { prompt_tokens: 5, completion_tokens: 66, total_tokens: 71, cost: 0, is_byok: false, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0, audio_tokens: 0, video_tokens: 0 }, cost_details: { upstream_inference_cost: 0, upstream_inference_prompt_cost: 0, upstream_inference_completions_cost: 0 }, completion_tokens_details: { reasoning_tokens: 71, image_tokens: 0, audio_tokens: 0 } };
  check('OpenRouter\'s live usage on a free turn states a cost of 0', wire.readUsage(LIVE_USAGE).costUsd === 0, JSON.stringify(wire.readUsage(LIVE_USAGE)));

  // What each provider's reply says of its cost, through the real adapter: OpenRouter and Runcrate state it
  // (LIVE), OrcaRouter states none on a free model even when asked (LIVE), CoArena never does (LIVE).
  const says = { openrouter: LIVE_USAGE, runcrate: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15, cost: 0 }, orcarouter: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 }, coarena: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } };
  const fakes = Object.fromEntries(ROUTERS.map((id) => [id, fakeOpenAI({ base: BASE[id], turns: [answering(says[id])] })]));
  const restore = serve(Object.values(fakes));
  try {
    for (const id of ROUTERS) {
      const user = await newUser({ [id]: KEYS[id] });
      const run = await call({ userId: user.id, entry: freeEntry(id) });
      const states = id === 'openrouter' || id === 'runcrate';
      check(`${id}: ${states ? 'its stated 0 is carried' : 'states none, and none is made up'}`, !run.error && (states ? run.done?.usage?.costUsd === 0 : !('costUsd' in (run.done?.usage || { costUsd: 1 }))), run.error?.message || JSON.stringify(run.done?.usage));
    }
    check('OrcaRouter was asked for it', fakes.orcarouter.chats()[0]?.headers.get('x-orcarouter-include-cost') === 'true');
  } finally {
    restore();
  }
}

section('and what the turn says: free in words, "~" for arithmetic, nothing where nobody said');
{
  const { turnCost } = await import('../public/js/format.js');
  const i18n = await import('../public/js/i18n.js');
  const { setLanguage } = /** @type {any} */ (i18n);
  // Each call of a turn, and what the turn says once they have ended.
  const said = (...calls) => {
    const totals = { cost: 0, estimated: false, known: false, unknown: false };
    for (const [entry, usage] of calls) catalog.addCost?.(totals, entry, usage);
    return catalog.costSaid ? { ...catalog.costSaid(totals), cost: totals.cost, estimated: totals.estimated } : null;
  };
  const unpriced = { ...paidEntry('openrouter'), price: null };
  const tokens = { input: 100, output: 10 };
  const words = turnCost || (() => null);
  check('a stated 0 is free', same([said([paidEntry('openrouter'), { ...tokens, costUsd: 0 }])?.free, words(said([paidEntry('openrouter'), { ...tokens, costUsd: 0 }]) || {})], [true, 'free']));
  check('nothing stated on a free model is free', words(said([freeEntry('orcarouter'), tokens]) || {}) === 'free');
  check('nothing stated and no price is not shown: not 0, not free', words(said([unpriced, tokens]) || {}) === '' && said([unpriced, tokens])?.free === false && said([unpriced, tokens])?.priced === false, JSON.stringify(said([unpriced, tokens])));
  check('one call free and one not known is not free', said([freeEntry('openrouter'), tokens], [unpriced, tokens])?.free === false && words(said([freeEntry('openrouter'), tokens], [unpriced, tokens]) || {}) === '');
  check('one call billed and one not known is at least what was billed', words(said([unpriced, { ...tokens, costUsd: 0.02 }], [unpriced, tokens]) || {}) === '≥ $0.0200', words(said([unpriced, { ...tokens, costUsd: 0.02 }], [unpriced, tokens]) || {}));
  check('one call free and one billed is what was billed', words(said([freeEntry('openrouter'), { ...tokens, costUsd: 0 }], [unpriced, { ...tokens, costUsd: 0.02 }]) || {}) === '$0.0200');
  check('a free model its provider billed says the bill', words(said([freeEntry('runcrate'), { ...tokens, costUsd: 0.004 }]) || {}) === '$0.0040');
  check('our own arithmetic is marked', /^~\$/.test(words(said([paidEntry('openrouter'), { input: 1_000_000, output: 0 }]) || {}) || ''));
  check('a cost too small for the figure is not shown as nothing', words({ cost: 0.00001, priced: true }) === '<$0.0001', words({ cost: 0.00001, priced: true }));
  check('both languages have the word', en['usage.turnFree'] === 'free' && vi['usage.turnFree'] === 'miễn phí');
  void setLanguage;

  // A whole turn, stored and said, on a model listed at a price whose provider states it cost nothing.
  await listed('openrouter/lab/listed', { priceIn: 5, priceOut: 25, isFree: false });
  await listed('openrouter/lab/unpriced', { priceIn: null, priceOut: null, isFree: false });
  const restore = serve([fakeOpenAI({ base: BASE.openrouter, turns: [answering({ prompt_tokens: 5, completion_tokens: 6, cost: 0, is_byok: false }), answering({ prompt_tokens: 5, completion_tokens: 6 })] })]);
  try {
    const user = await newUser({ openrouter: KEYS.openrouter });
    const free = await turn({ user, model: 'openrouter/lab/listed' });
    check('a turn its provider states as 0 is said to be free, and kept as 0', free.last('usage')?.free === true && free.last('usage')?.cost === 0 && free.stored.at(-1)?.usage?.costUsd === 0, JSON.stringify(free.last('usage') ?? free.error?.message));
    const unknown = await turn({ user, model: 'openrouter/lab/unpriced' });
    check('a turn nobody priced says no cost at all', unknown.last('usage')?.priced === false && unknown.last('usage')?.free === false && !('costUsd' in (unknown.stored.at(-1)?.usage || {})), JSON.stringify(unknown.last('usage') ?? unknown.error?.message));
  } finally {
    restore();
  }

  // Sub-agents: the sum is an invoice only where every call of it was stated, a 0 among them.
  const { runParallel } = await import('../server/subagents.js');
  const booked = async (usages, model = 'openrouter/lab/listed') => {
    const user = await newUser({ openrouter: KEYS.openrouter });
    const queue = [...usages];
    await runParallel({
      user,
      chatId: null,
      tasks: queue.map((_, i) => `Task ${i}`),
      modelId: model,
      stream: async function* () {
        yield { type: 'text', delta: 'Found.' };
        yield { type: 'done', stopReason: 'stop', stop: { kind: 'end_turn', raw: 'stop', message: null, detail: null }, toolCalls: [], usage: queue.shift() };
      },
    });
    return Number((await store.usageThisMonthByModel(user.id)).find((row) => row.model === model)?.cost);
  };
  check('sub-agents whose every call was stated as 0 are booked at 0, not at the list price', (await booked([{ input: 1_000_000, output: 0, costUsd: 0 }, { input: 1_000_000, output: 0, costUsd: 0 }])) === 0);
  check('  one call of them stated and one not: the list price', (await booked([{ input: 1_000_000, output: 0, costUsd: 0 }, { input: 1_000_000, output: 0 }])) === 10);
  check('  and with no price to go by, what was stated of it', (await booked([{ input: 10, output: 0, costUsd: 0.02 }, { input: 10, output: 0 }], 'openrouter/lab/unpriced')) === 0.02);
}

void translateMessage;
void VENDOR;

check('no request from this suite went past the stand-ins', offline.length === 0, offline.slice(0, 3).join(' | '));

await store.close?.();
removeTemp(process.env.DATA_DIR);

console.log(
  failures === 0
    ? `\n\x1b[32mAll honest-turn checks passed (${passed}).\x1b[0m\n`
    : `\n\x1b[31m${failures} check(s) failed, ${passed} passed.\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);

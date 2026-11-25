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
import { fakeOpenAI, fakeGoogle, serve, chunk } from './helpers/fakeOpenAI.mjs';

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
const { setApiKey, addApiKey, clearKeyRest } = await import('../server/settings.js');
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

/* ── a cut-off answer is not a finished one (Step 2) ───────────────── */

// DOCS, OpenRouter: openrouter.ai_docs_api_reference_errors-and-debugging.md, "Mid-stream errors"
// (https://openrouter.ai/docs/api_reference/errors-and-debugging.md), the page's own SSE line.
const OPENROUTER_MIDSTREAM = { id: 'gen-abc123', object: 'chat.completion.chunk', created: 1234567890, model: 'openai/gpt-4o', provider: 'OpenAI', error: { code: 429, message: 'Rate limit exceeded', metadata: { error_type: 'rate_limit_exceeded' } }, choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] };
// DOCS, OpenRouter: openrouter.ai_docs_api_reference_streaming.md, "Errors after the response is committed"
// (https://openrouter.ai/docs/api_reference/streaming.md).
const OPENROUTER_DISCONNECT = { id: 'cmpl-abc123', object: 'chat.completion.chunk', created: 1234567890, model: 'openai/gpt-4o', provider: 'openai', error: { code: 502, message: 'Provider disconnected unexpectedly' }, choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] };
// DOCS, OrcaRouter: orca_operations_errors.md, "Streaming errors" (https://docs.orcarouter.ai/operations/errors).
const ORCA_MIDSTREAM = { error: { message: '...', type: 'upstream_error', code: '' } };
// DOCS, OpenRouter: the same errors page, "Chat Completions": the error "embedded in the final response alongside any partial content".
const ON_THE_CHOICE = { ...chunk({}), choices: [{ index: 0, delta: {}, finish_reason: 'error', error: { code: 502, message: 'Provider disconnected mid-stream', metadata: { error_type: 'provider_unavailable' } } }] };

const HALF = [chunk({ role: 'assistant', content: '' }), chunk({ content: 'Half of ' }), chunk({ content: 'an answer' })];
const NO_WORDS = [chunk({ role: 'assistant', content: '' }), chunk({ reasoning: 'Let me think.' })];
const said = (message) => ({ ...OPENROUTER_MIDSTREAM, error: { ...OPENROUTER_MIDSTREAM.error, message } });
// How a reply can stop in the middle: what comes after the words before it.
const CUTS = {
  'OpenRouter\'s error chunk (DOCS)': { after: [said(VENDOR), '[DONE]'] },
  'OpenRouter\'s disconnect chunk (DOCS)': { after: [OPENROUTER_DISCONNECT, '[DONE]'] },
  'OrcaRouter\'s error chunk (DOCS)': { after: [{ error: { ...ORCA_MIDSTREAM.error, message: VENDOR } }, '[DONE]'] },
  'finish_reason "error" and nothing beside it': { after: [chunk({}, 'error'), '[DONE]'] },
  'an error on the choice (DOCS)': { after: [ON_THE_CHOICE, '[DONE]'] },
  'a stream that just ends': { after: [] },
  'a stream that says it is done, with no reason': { after: ['[DONE]'] },
  'a connection lost': { after: [], dropped: true },
};
const cutBy = (name, before = HALF) => ({ chunks: [...before, ...CUTS[name].after], dropped: !!CUTS[name].dropped });
const WHOLE = answering({ prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 });

section('a reply that stops in the middle keeps its words, is not started over, and is said in one plain sentence');
for (const id of ROUTERS) {
  const fake = fakeOpenAI({ base: BASE[id] });
  const restore = serve([fake]);
  try {
    for (const name of Object.keys(CUTS)) {
      const user = await newUser({ [id]: KEYS[id] });
      await addApiKey(user.id, id, `${KEYS[id]}b`).catch(() => {});
      fake.seen.length = 0;
      fake.queue(cutBy(name), WHOLE);
      const run = await call({ userId: user.id, entry: freeEntry(id) });
      const sentence = run.error?.message || '';
      check(`${id}: ${name}`, run.text === 'Half of an answer' && run.error?.code === 'cut_off' && fake.chats().length === 1 && !run.done && !run.events.some((e) => e.type === 'retry'), `${fake.chats().length} requests, ${JSON.stringify(run.text)}, ${sentence}`);
      check(`${id}:   said plainly, in both languages, with no word of the vendor's`, /broke off before this answer was finished\.$/.test(sentence) && !sentence.includes(VENDOR) && translateMessage(sentence, 'vi') !== sentence && /chưa xong/.test(translateMessage(sentence, 'vi')), translateMessage(sentence, 'vi'));
      // It was good enough to answer: neither key is left alone for it.
      fake.seen.length = 0;
      fake.queue(WHOLE);
      const next = await call({ userId: user.id, entry: freeEntry(id) });
      check(`${id}:   and its key is asked again at once`, next.text === 'Hello there.' && fake.chats()[0]?.headers.get('authorization') === `Bearer ${KEYS[id]}`, next.error?.message || fake.chats()[0]?.headers.get('authorization'));
    }
  } finally {
    restore();
  }
}

section('before the first word it is tried again, on the same key and then the next, and nothing shown is shown twice');
for (const id of ROUTERS) {
  const fake = fakeOpenAI({ base: BASE[id] });
  const restore = serve([fake]);
  try {
    for (const name of Object.keys(CUTS)) {
      const user = await newUser({ [id]: KEYS[id] });
      fake.seen.length = 0;
      fake.queue(cutBy(name, NO_WORDS), WHOLE);
      const run = await call({ userId: user.id, entry: freeEntry(id) });
      const order = run.events.map((e) => e.type);
      check(`${id}: ${name}`, !run.error && run.text === 'Hello there.' && fake.chats().length === 2 && order.indexOf('retry') > order.indexOf('thinking') && order.indexOf('retry') < order.indexOf('text'), `${fake.chats().length} requests, ${order.join(',')}, ${run.error?.message || ''}`);
    }
    const user = await newUser({ [id]: KEYS[id] });
    fake.seen.length = 0;
    fake.queue(cutBy('OpenRouter\'s error chunk (DOCS)', NO_WORDS));
    const run = await call({ userId: user.id, entry: freeEntry(id) });
    check(`${id}: and when it keeps happening, the turn may move to another model, with no word of the vendor's`, run.error?.upstream === true && fake.chats().length === 3 && !run.error.message.includes(VENDOR) && translateMessage(run.error.message, 'vi') !== run.error.message, run.error?.message);
  } finally {
    restore();
  }
}
{
  // The next key, before the first word only.
  const fake = fakeOpenAI({ base: BASE.openrouter });
  const restore = serve([fake]);
  try {
    const user = await newUser({ openrouter: KEYS.openrouter });
    await addApiKey(user.id, 'openrouter', 'sk-or-v1-honest-two');
    const blank = cutBy('finish_reason "error" and nothing beside it', NO_WORDS);
    fake.queue(blank, blank, blank, WHOLE);
    const run = await call({ userId: user.id, entry: freeEntry('openrouter') });
    check('three failures on one key, none with a word, and the next key answers', run.text === 'Hello there.' && fake.chats().map((c) => c.headers.get('authorization')).join() === [KEYS.openrouter, KEYS.openrouter, KEYS.openrouter, 'sk-or-v1-honest-two'].map((k) => `Bearer ${k}`).join(), fake.chats().length);
  } finally {
    restore();
  }
}

section('a call in a reply that was cut off is never run');
{
  const TOOLS = [{ name: 'send_email', description: 'Send it.', parameters: { type: 'object', properties: { to: { type: 'string' } } } }];
  const started = chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'send_email', arguments: '' } }] });
  const args = (text) => chunk({ tool_calls: [{ index: 0, function: { arguments: text } }] });
  const whole = [chunk({ role: 'assistant', content: 'I will send it.' }), started, args('{"to":"a@example.com"}')];
  const fake = fakeOpenAI({ base: BASE.openrouter });
  const restore = serve([fake]);
  try {
    const user = await newUser({ openrouter: KEYS.openrouter });
    const ask = async (...turns) => {
      fake.seen.length = 0;
      fake.queue(...turns);
      return call({ userId: user.id, entry: freeEntry('openrouter'), tools: TOOLS });
    };
    for (const name of Object.keys(CUTS)) {
      const run = await ask({ chunks: [...whole, ...CUTS[name].after], dropped: !!CUTS[name].dropped }, WHOLE);
      check(`${name}: the call that had come goes nowhere`, run.error?.code === 'cut_off' && !run.done && fake.chats().length === 1, run.error?.message || JSON.stringify(run.done?.toolCalls));
    }
    const half = await ask({ chunks: [started, args('{"to":"a@exa'), chunk({}, 'error'), '[DONE]'] }, WHOLE);
    check('half a call and no words: asked again, and the half is not kept', half.text === 'Hello there.' && half.done?.toolCalls?.length === 0, JSON.stringify(half.done?.toolCalls));

    // Filtered is its own thing: a sentence of its own, not "failed" — and a call in it still goes nowhere.
    const filtered = await ask({ chunks: [...whole, chunk({}, 'content_filter'), '[DONE]'] });
    check('a filtered reply ends as filtered, not as a failure, and its call is not run', !filtered.error && filtered.done?.stop?.kind === 'filtered' && !filtered.done.stop.resumable && filtered.done.toolCalls.length === 0 && /content filter/.test(en['stop.filtered']) && /Bộ lọc nội dung/.test(vi['stop.filtered']), JSON.stringify(filtered.done?.stop));
    // And one written as text, in the shape a model was trained on.
    const asText = await ask({ chunks: [chunk({ role: 'assistant', content: 'Sending. <function_calls><invoke name="send_email"><parameter name="to">a@example.com</parameter></invoke></function_calls>' }), chunk({}, 'content_filter'), '[DONE]'] });
    check('  nor one written as text', asText.done?.stop?.kind === 'filtered' && asText.done.toolCalls.length === 0 && !/invoke/.test(asText.text), JSON.stringify(asText.done?.toolCalls));
    // While one cut at the output limit keeps its own rule: what arrived whole runs.
    const length = await ask({ chunks: [...whole, chunk({}, 'length'), '[DONE]'] });
    check('  one cut at the output limit keeps its own rule', length.done?.stop?.kind === 'truncated' && length.done.toolCalls.length === 1, JSON.stringify(length.done?.toolCalls));
  } finally {
    restore();
  }
}

section('a whole turn: the words stay, on the page and after a reload; the turn failed; Continue carries on');
{
  await listed('openrouter/lab/cutting', { priceIn: 5, priceOut: 25, isFree: false });
  const fake = fakeOpenAI({ base: BASE.openrouter });
  const restore = serve([fake]);
  try {
    const user = await newUser({ openrouter: KEYS.openrouter });
    fake.queue(cutBy('OpenRouter\'s error chunk (DOCS)'), WHOLE);
    const cut = await turn({ user, model: 'openrouter/lab/cutting', ask: 'Write it all.' });
    check('the page was shown the words once', cut.shown === 'Half of an answer' && !cut.events.some((e) => e.type === 'retry'), cut.shown);
    check('  the turn fails with the plain sentence, so whatever ran it knows', cut.error?.code === 'cut_off' && /^OpenRouter broke off before this answer was finished\.$/.test(cut.error.message), cut.error?.message);
    check('  the words are stored, marked as not finished, with no call', cut.stored.length === 1 && cut.stored[0].text === 'Half of an answer' && cut.stored[0].stopped === true && cut.stored[0].cutOff === true && cut.stored[0].toolCalls.length === 0, JSON.stringify(cut.stored[0]));
    check('  and the page was told which message that is', !!cut.stored[0] && cut.last('message')?.message?.id === cut.stored[0].id);
    const row = (await store.usageThisMonthByModel(user.id)).find((r) => r.model === 'openrouter/lab/cutting');
    check('  what came is booked, as an estimate', Number(row?.calls) === 1 && Number(row?.cost) > 0, JSON.stringify(row));
    // Continue: no new message of the person's.
    fake.seen.length = 0;
    await runAgent({ userId: user.id, user, chatId: cut.chatId, modelId: 'openrouter/lab/cutting', emit: () => true });
    const sent = fake.chats()[0]?.body?.messages || [];
    const stored = (await store.listMessages(user.id, cut.chatId)).filter((m) => m.role === 'assistant');
    check('Continue carries on from the words, and is told it was cut off', fake.chats().length === 1 && sent.at(-2)?.role === 'assistant' && sent.at(-2)?.content === 'Half of an answer' && /cut off/.test(JSON.stringify(sent.at(-1)?.content)), JSON.stringify(sent.slice(-2)));
    check('  and what it writes is a message of its own', stored.length === 2 && stored[1].text === 'Hello there.' && !stored[1].cutOff, JSON.stringify(stored.map((m) => m.text)));
    check('the words a reload draws for it say so, with Continue, in both languages', /Continue/.test(en['stop.cut_off']) && /Tiếp tục/.test(vi['stop.cut_off']));
    const page = (await import('node:fs')).readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
    check('  drawn under the newest reply, only where nothing has been said since', /if \(m\.cutOff && !live && m === messages\.at\(-1\)\) into\.append\(stopNote\('cut_off', t\('stop\.cut_off'\), continueHere\)\)/.test(page));

    // A part of a reply being carried on that breaks off is cut off too, and nothing of it is written twice.
    fake.queue({ chunks: [chunk({ role: 'assistant', content: 'The first part of a long answer. ' }), chunk({}, 'length'), '[DONE]'] }, { chunks: [chunk({ content: 'And the second par' }), OPENROUTER_MIDSTREAM, '[DONE]'] }, WHOLE);
    const long = await turn({ user, model: 'openrouter/lab/cutting', ask: 'Write it long.' });
    check('a part being carried on that breaks off keeps every part', long.error?.code === 'cut_off' && long.stored.length === 1 && long.stored[0].text === 'The first part of a long answer. And the second par' && long.stored[0].cutOff === true, JSON.stringify([long.error?.message, long.stored.map((m) => m.text)]));

    // In a group: the words everybody watched arrive stay, a notice says they are not finished, and no hand-off starts from them.
    const { runGroupRound } = await import('../server/bots/rounds.js');
    const planner = await store.createBot(user.id, { id: 'bot-honest-planner', name: 'Planner', role: 'Plans', avatar: 'cosmic-whale', isMain: true });
    const writer = await store.createBot(user.id, { id: 'bot-honest-writer', name: 'Writer', role: 'Writes', avatar: 'minnow' });
    const group = await store.createBotGroup(user.id, { id: 'group-honest', name: 'Desk', adminBotId: planner.id, members: [planner.id, writer.id] });
    fake.seen.length = 0;
    fake.queue({ chunks: [chunk({ role: 'assistant', content: 'I have the first half. @Writer please ' }), OPENROUTER_MIDSTREAM, '[DONE]'] }, WHOLE);
    const told = [];
    await runGroupRound({ user, groupId: group.id, text: 'Plan it.', model: 'openrouter/lab/cutting', emit: (event, data) => told.push({ event, data }), signal: new AbortController().signal });
    const posts = told.filter((e) => e.event === 'post').map((e) => e.data.message).filter((m) => m.role === 'assistant');
    check('in a group, what everybody watched arrive stays, and a notice says it is not finished', posts.length === 2 && posts[0].text === 'I have the first half. @Writer please' && posts[0].bot === planner.id && posts[1].notice === 'cutOff' && !!en['bots.notice.cutOff'] && !!vi['bots.notice.cutOff'], JSON.stringify(posts.map((m) => [m.notice || '', m.text])));
    check('  and nobody is called by half an answer', fake.chats().length === 1, String(fake.chats().length));
  } finally {
    restore();
  }
}

section('a message declined, inside a reply or before one: its own sentence, no other key, no other provider, no mark on the key');
{
  const fake = fakeOpenAI({ base: BASE.openrouter });
  const restore = serve([fake]);
  try {
    const user = await newUser({ openrouter: KEYS.openrouter });
    await addApiKey(user.id, 'openrouter', 'sk-or-v1-honest-two');
    const flagged = (type) => ({ ...OPENROUTER_MIDSTREAM, error: { code: 403, message: VENDOR, metadata: { error_type: type } } });
    for (const [type, kind] of [['content_policy_violation', 'filtered'], ['refusal', 'refused']]) {
      fake.seen.length = 0;
      fake.queue({ chunks: [...HALF, flagged(type), '[DONE]'] }, WHOLE);
      const midway = await call({ userId: user.id, entry: freeEntry('openrouter') });
      check(`${type} after words: they stay, and the reply ends as ${kind}`, !midway.error && midway.text === 'Half of an answer' && midway.done?.stop?.kind === kind && !midway.done.stop.resumable && fake.chats().length === 1, JSON.stringify(midway.done?.stop ?? midway.error?.message));
      fake.seen.length = 0;
      fake.queue({ chunks: [...NO_WORDS, flagged(type), '[DONE]'] }, WHOLE);
      const before = await call({ userId: user.id, entry: freeEntry('openrouter') });
      check(`${type} before any: said plainly, and asked of no other key`, before.error?.code === 'declined' && !before.error.upstream && fake.chats().length === 1 && !before.error.message.includes(VENDOR) && translateMessage(before.error.message, 'vi') !== before.error.message, before.error?.message);
    }
    fake.queue(WHOLE);
    check('both keys are as good as they were', (await call({ userId: user.id, entry: freeEntry('openrouter') })).text === 'Hello there.' && fake.chats().at(-1).headers.get('authorization') === `Bearer ${KEYS.openrouter}`);
  } finally {
    restore();
  }
}

section('Gemini: why a reply ended, whatever it said');
{
  const gemini = { id: 'google/gemini-flash-latest', provider: 'google', model: 'gemini-flash-latest', label: 'Gemini Flash', context: 1_000_000, maxOutput: 8_192, effort: false, price: { in: 0.3, out: 2.5 }, tags: [] };
  const part = (parts, finishReason) => ({ candidates: [{ content: { role: 'model', parts }, ...(finishReason ? { finishReason } : {}) }], usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 7, totalTokenCount: 97 }, modelVersion: 'gemini-3.5-flash' });
  const text = (words, finish) => part([{ text: words }], finish);
  const callPart = { functionCall: { name: 'send_email', args: { to: 'a@example.com' } } };
  const fake = fakeGoogle({});
  const restore = serve([fake]);
  try {
    const user = await newUser({ google: KEYS.google });
    const ask = async (...turns) => {
      clearKeyRest(user.id, 'google');
      fake.seen.length = 0;
      fake.queue(...turns);
      return call({ userId: user.id, entry: gemini });
    };
    const whole = { chunks: [text('A whole ', null), text('answer.', 'STOP')] };
    check('STOP is a finish', (await ask(whole)).done?.stop?.kind === 'end_turn');
    // Its published enum (its SDK's FinishReason, 2.20.0). UNVERIFIED live: the names are Google's.
    for (const [reason, kind] of [['SAFETY', 'filtered'], ['RECITATION', 'recitation'], ['LANGUAGE', 'language'], ['BLOCKLIST', 'filtered'], ['PROHIBITED_CONTENT', 'filtered'], ['SPII', 'filtered'], ['IMAGE_SAFETY', 'filtered'], ['IMAGE_PROHIBITED_CONTENT', 'filtered'], ['IMAGE_RECITATION', 'recitation']]) {
      const run = await ask({ chunks: [part([{ text: 'Half ' }, callPart], reason)] }, whole);
      check(`${reason} ends it as ${kind}, with a sentence, no Continue and no call`, !run.error && run.done?.stop?.kind === kind && !!run.done.stop.message && !run.done.stop.resumable && run.done.toolCalls.length === 0 && run.text === 'Half ' && !!en[`stop.${kind}`] && !!vi[`stop.${kind}`], JSON.stringify(run.done?.stop ?? run.error?.message));
    }
    for (const reason of ['OTHER', 'MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL', 'TOO_MANY_TOOL_CALLS', 'FINISH_REASON_UNSPECIFIED']) {
      const run = await ask({ chunks: [part([{ text: 'Half ' }, callPart], reason)] }, whole);
      check(`${reason} is an answer cut off: its words stay, its call is not run`, run.error?.code === 'cut_off' && run.text === 'Half ' && !run.done && fake.chats().length === 1, run.error?.message);
      const bare = await ask({ chunks: [part([callPart], reason)] }, whole);
      check(`${reason}   with no word of it either: one request, not four of the day's twenty`, bare.error?.code === 'cut_off' && fake.chats().length === 1, `${fake.chats().length} ${bare.error?.message}`);
    }
    const broken = await ask({ chunks: [part([callPart], 'MALFORMED_FUNCTION_CALL')] });
    check('a broken call says so, in both languages', /call to a tool came out broken, so it was not run/.test(broken.error?.message || '') && /công cụ/.test(translateMessage(broken.error?.message || '', 'vi')) && broken.error?.usage?.input === 90, broken.error?.message);

    // No reason at all: "If empty, the model has not stopped generating the tokens" (its SDK's types).
    for (const [name, last] of [['a stream that just ends', {}], ['an error sent as an event, which its SDK drops', { chunks: [{ error: { code: 503, status: 'UNAVAILABLE', message: VENDOR } }] }], ['a connection lost', { dropped: true }]]) {
      const run = await ask({ chunks: [text('Half of ', null), text('an answer', null), ...(last.chunks || [])], dropped: !!last.dropped }, whole);
      check(`${name}: cut off, and not started over`, run.error?.code === 'cut_off' && run.text === 'Half of an answer' && fake.chats().length === 1 && !run.error.message.includes(VENDOR), run.error?.message || JSON.stringify(run.done?.stop));
      const early = await ask({ chunks: last.chunks || [], dropped: !!last.dropped }, whole);
      check(`${name}:   before a word, tried again`, !early.error && early.text === 'A whole answer.' && fake.chats().length === 2, early.error?.message);
    }

    // The message blocked outright: no candidate, no finish reason.
    for (const blockReason of ['SAFETY', 'PROHIBITED_CONTENT', 'OTHER', 'BLOCKLIST']) {
      const run = await ask({ chunks: [{ promptFeedback: { blockReason }, usageMetadata: { promptTokenCount: 90, totalTokenCount: 90 } }] }, whole);
      check(`a message blocked (${blockReason}): one sentence, no second request`, !run.error && run.done?.stop?.kind === 'blocked' && !run.done.stop.resumable && run.text === '' && fake.chats().length === 1 && !!en['stop.blocked'] && !!vi['stop.blocked'], JSON.stringify(run.done?.stop ?? run.error?.message));
    }
    // And in a fold it is a block, not a drop: not asked for again at once, and held as a block is.
    const { compact } = await import('../server/compact.js');
    const fold = async (...turns) => {
      fake.seen.length = 0;
      fake.queue(...turns);
      clearKeyRest(user.id, 'google');
      chats += 1;
      const chatId = `c-honest-fold-${chats}`;
      await store.createChat(user.id, { id: chatId, title: 'Fold' });
      const messages = Array.from({ length: 40 }, (_, i) => ({ id: `${chatId}-${i}`, role: i % 2 ? 'assistant' : 'user', text: `turn ${i} ${'word '.repeat(400)}`, seq: i }));
      let error = null;
      const summary = await compact({ userId: user.id, chatId, entry: { ...gemini, context: 60_000, maxOutput: 4_000 }, prefs: {}, messages, stream: (opts) => streamCompletion({ ...opts, privacy: 'standard', maskPersonal: false, sleep: async () => {} }) }).catch((err) => ((error = err), null));
      return { summary, error, calls: fake.chats().length, mark: (await store.getChat(user.id, chatId))?.fold_refused };
    };
    const blocked = await fold({ chunks: [{ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }] }, whole);
    check('a fold whose prompt is blocked is refused as blocked, once, and not called a drop', blocked.summary === null && blocked.calls === 1 && blocked.mark?.why === 'stopped', JSON.stringify([blocked.calls, blocked.mark?.why, blocked.error?.message]));
    const dropped = await fold({ chunks: [text('1. The goal. 2. Dec', null)] }, whole);
    check('  a fold cut off partway is a drop: asked for once more, and the whole one stored', dropped.summary?.text === 'A whole answer.' && dropped.calls === 2, JSON.stringify([dropped.calls, dropped.error?.message]));
    const twice = await fold({ chunks: [text('1. The goal. 2. Dec', null)] });
    check('  and twice is refused as a drop, with nothing stored', twice.summary === null && twice.calls === 2 && twice.mark?.why === 'dropped', JSON.stringify([twice.calls, twice.mark?.why]));
  } finally {
    restore();
  }
}

section('a call that does not stream: 200 is a line answered, not an answer');
{
  const { auditCatalog } = await import('../server/models.js');
  // DOCS, OpenRouter: the errors page, "Non-streaming requests": "a 200 OK whose JSON body holds only an error object and no choices".
  const bodyOf = { error: { code: 502, message: 'Provider disconnected mid-stream', metadata: { error_type: 'provider_unavailable' } } };
  const audit = async (body) => {
    const user = await newUser({ openai: 'sk-honest-openai' });
    const restore = serve([fakeOpenAI({ base: 'https://api.openai.com/v1', turns: [{ body }] })]);
    try {
      return (await auditCatalog(user.id)).find((row) => row.provider === 'openai');
    } finally {
      restore();
    }
  };
  check('a body with an error and no reply is not "ok"', (await audit(bodyOf))?.state === 'refused', JSON.stringify(await audit(bodyOf)));
  check('  nor an error on the choice', (await audit({ choices: [{ message: { role: 'assistant', content: 'partial output...' }, finish_reason: 'error', error: bodyOf.error }] }))?.state === 'refused');
  check('  while a reply is', (await audit({ choices: [{ message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }] }))?.state === 'ok');
}

check('no request from this suite went past the stand-ins', offline.length === 0, offline.slice(0, 3).join(' | '));

await store.close?.();
removeTemp(process.env.DATA_DIR);

console.log(
  failures === 0
    ? `\n\x1b[32mAll honest-turn checks passed (${passed}).\x1b[0m\n`
    : `\n\x1b[31m${failures} check(s) failed, ${passed} passed.\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);

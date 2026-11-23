/**
 * Runcrate and CoArena (1.36.0, Task 2), each against a stand-in OpenAI-compatible
 * server (test/helpers/fakeOpenAI.mjs) put on `fetch` — the table's entries are frozen, so
 * nothing points them anywhere else.
 *
 * Their entries are built from their public docs (read 2026-11-23) and wait to be confirmed
 * live (scripts/providers-check.mjs). What this holds is what Ephapse does with what they
 * say: a reply streamed, a tool call made and answered, the free models marked as each entry
 * says, every limit said in plain words in both languages, the keys recognised and moved to
 * their own box, a person's own key before the deployment's and the deployment's kept under
 * its ceiling, Google data never sent, and Auto's suggestion able to land on them.
 *
 *   node test/new-providers.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTemp } from './lib/tmp.mjs';
import { fakeOpenAI, serve } from './helpers/fakeOpenAI.mjs';

process.env.ENCRYPTION_KEY ||= 'new-providers-test-encryption-key';
process.env.SESSION_SECRET ||= 'new-providers-test-session-secret';
// The key checks below ask a stand-in, never the network.
process.env.KEY_CHECKS = 'on';
process.env.DATA_DIR = path.join(os.tmpdir(), `ai-remote-new-providers-${process.pid}`);
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
delete process.env.FREE_TIER_ONLY;
for (const name of ['OPENROUTER_API_KEY', 'ORCAROUTER_API_KEY', 'RUNCRATE_API_KEY', 'COARENA_API_KEY', 'RUNCRATE_FREE_WEEKLY', 'COARENA_FREE_DAILY', 'COARENA_FREE_MINUTE']) delete process.env[name];
removeTemp(process.env.DATA_DIR);

let failures = 0;
let passed = 0;
const section = (name) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (pass) passed += 1;
  else failures += 1;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Tolerant of what is not there yet, so the red run counts what is missing rather than stopping.
const registry = await import('../server/providers/registry.js');
const entry = (id) => registry.providerEntry(id) || null;
const NEW = ['runcrate', 'coarena'];
const BASE = { runcrate: 'https://api.runcrate.ai/v1', coarena: 'https://coarena.ai/api/v1' };
const LABEL = { runcrate: 'Runcrate', coarena: 'CoArena' };
const KEYS = { runcrate: 'rc_live_new_providers_suite_placeholder', coarena: 'coarena-new-providers-suite-placeholder' };
// In every refusal the stand-ins send: never to reach what a person or a model reads.
const VENDOR = 'VENDOR-SAYS-7f3a';

const { initStore } = await import('../server/store/index.js');
const store = await initStore();
const { setApiKey, providerStatus } = await import('../server/settings.js');
const { streamCompletion, classify } = await import('../server/providers/index.js');
const { translateMessage } = await import('../server/i18n/index.js');
const { modelFailure } = await import('../server/tools/plainFailure.js');

let users = 0;
const newUser = async (keys = {}) => {
  users += 1;
  const id = `u-new-providers-${users}`;
  await store.createUser({ id, email: `${id}@example.com`, name: 'New providers', passwordHash: 'x', role: 'user' });
  // Said, not thrown: a provider Settings does not know fails the checks that follow, not the run.
  for (const [provider, key] of Object.entries(keys)) await setApiKey(id, provider, key).catch((err) => console.log(`  (no ${provider} key kept: ${err.message})`));
  return id;
};
const freeEntry = (provider, model = 'lab/free-model') => ({ id: `${provider}/${model}`, provider, model, label: 'Free model', context: 128_000, maxOutput: 8_000, price: { in: 0, out: 0 }, tags: ['free'] });

// One turn through the real dispatcher; what came out, and what it threw.
async function turn({ userId, entry: model, messages = [{ role: 'user', text: 'Say hello.' }], tools, googleData = false }) {
  const events = [];
  const waits = [];
  let error = null;
  try {
    for await (const event of streamCompletion({ userId, entry: model, system: 'Be brief.', messages, tools, privacy: 'standard', maskPersonal: false, effort: 'medium', googleData, sleep: async (ms) => waits.push(ms) })) events.push(event);
  } catch (err) {
    error = err;
  }
  const text = events.filter((e) => e.type === 'text').map((e) => e.delta).join('');
  return { events, text, done: events.find((e) => e.type === 'done') || null, error, waits };
}

section('the two entries');
{
  check('the table holds them after the two routers, in that order', same(registry.openAiCompatibleIds(), ['openrouter', 'orcarouter', ...NEW]), JSON.stringify(registry.openAiCompatibleIds()));
  check('  and Settings offers a key for each', same(registry.offeredKeyProviders(), ['google', 'openrouter', 'orcarouter', ...NEW]), JSON.stringify(registry.offeredKeyProviders()));
  for (const id of NEW) {
    const e = entry(id) || {};
    check(`${id}: its base URL and deployment key are its docs'`, e.baseURL === BASE[id] && e.envKey === `${id.toUpperCase()}_API_KEY`, `${e.baseURL} ${e.envKey}`);
    check(`${id}:   frozen through, like every entry`, !!entry(id) && Object.isFrozen(e) && Object.isFrozen(e.models) && Object.isFrozen(e.limits) && Object.isFrozen(e.guide.steps) && Object.isFrozen(e.policy));
    check(`${id}:   it may not receive Google data`, e.mayReceiveGoogleData === false);
    check(`${id}:   none of the routers' habits: no cache marker, data policy, replay, attribution or cross-spelling`, e.markCache === false && e.dataPolicy === false && e.replaysReasoning === false && same(e.headers?.(), {}) && e.spelling === null && e.freeTierGated === false && e.oneAccountOneKey === false);
    check(`${id}:   its policy row says the day it was read`, e.policy?.checked === '2026-11-23' && /^https:\/\//.test(e.policy?.source || ''), JSON.stringify(e.policy));
    check(`${id}:   its list says how it reads, and that it takes tools`, ['openrouter', 'openai'].includes(e.models?.shape) && e.models?.tools === true, JSON.stringify(e.models));
  }
  check('Runcrate: a weekly allowance, back on Mondays; its list read on a key', same(entry('runcrate')?.limits, { kind: 'weekly', resetsAt: 'monday' }) && entry('runcrate')?.models?.needsKey === true);
  check('CoArena: 30 a minute, 2 at once, a day reset at 00:00 UTC; its list open', same(entry('coarena')?.limits, { kind: 'daily', resetsAt: '00:00Z', perMinute: 30, concurrent: 2 }) && entry('coarena')?.models?.needsKey === false);
  check('the policy tiers: Runcrate by endpoint, CoArena unknown (nothing stated)', entry('runcrate')?.policy?.tier === 'by_endpoint' && entry('coarena')?.policy?.tier === 'unknown');
}

section('a streamed answer, through the real dispatcher');
{
  const fakes = Object.fromEntries(NEW.map((id) => [id, fakeOpenAI({ base: BASE[id], turns: [{ text: `Hello from the ${id} stand-in, in pieces.` }] })]));
  const restore = serve(Object.values(fakes));
  try {
    for (const id of NEW) {
      const uid = await newUser({ [id]: KEYS[id] });
      const run = await turn({ userId: uid, entry: freeEntry(id) });
      const [sent] = fakes[id].chats();
      check(`${id}: the reply is assembled from its pieces`, !run.error && run.text === `Hello from the ${id} stand-in, in pieces.` && !!run.done, run.error?.message || run.text);
      check(`${id}:   sent to its own /chat/completions, on its own key`, sent?.url === `${BASE[id]}/chat/completions` && sent?.headers.get('authorization') === `Bearer ${KEYS[id]}`, sent?.url);
      check(`${id}:   streamed, with none of the routers' fields`, sent?.body?.stream === true && !('provider' in (sent?.body || {})) && !JSON.stringify(sent?.body || {}).includes('cache_control') && !('reasoning' in (sent?.body || {})) && sent?.headers.get('x-title') === null, JSON.stringify(Object.keys(sent?.body || {})));
    }
  } finally {
    restore();
  }
}

section('a tool call, made and answered');
{
  const TOOLS = [{ name: 'get_time', description: 'The time in a zone.', parameters: { type: 'object', properties: { zone: { type: 'string' } }, required: ['zone'] } }];
  for (const id of NEW) {
    const fake = fakeOpenAI({ base: BASE[id], turns: [{ tool: { name: 'get_time', arguments: { zone: 'UTC' } } }, { text: 'It is noon in UTC.' }] });
    const restore = serve([fake]);
    try {
      const uid = await newUser({ [id]: KEYS[id] });
      const first = await turn({ userId: uid, entry: freeEntry(id), tools: TOOLS });
      const call = first.done?.toolCalls?.[0];
      check(`${id}: the model's call comes back whole, its arguments joined`, !first.error && call?.name === 'get_time' && same(call?.input, { zone: 'UTC' }), first.error?.message || JSON.stringify(first.done?.toolCalls));
      check(`${id}:   the tools were offered as functions`, fake.chats()[0]?.body?.tools?.[0]?.function?.name === 'get_time');
      const second = await turn({
        userId: uid,
        entry: freeEntry(id),
        tools: TOOLS,
        messages: [
          { role: 'user', text: 'What time is it?' },
          { role: 'assistant', text: '', toolCalls: [{ id: call?.id || 'call_1', name: 'get_time', input: { zone: 'UTC' } }] },
          { role: 'tool', results: [{ toolCallId: call?.id || 'call_1', content: '12:00' }] },
        ],
      });
      const back = fake.chats()[1]?.body?.messages || [];
      check(`${id}:   its result goes back as the tool's message, and the answer comes`, second.text === 'It is noon in UTC.' && back.some((m) => m.role === 'tool' && m.tool_call_id === (call?.id || 'call_1') && m.content === '12:00') && back.some((m) => m.role === 'assistant' && m.tool_calls?.[0]?.function?.name === 'get_time'), JSON.stringify(back.map((m) => m.role)));
    } finally {
      restore();
    }
  }
}

section('the model list: free as each entry says, a sparse list kept, a list that needs a key read on the deployment\'s');
{
  const { refreshLibrary, __testing: library } = await import('../server/models.js');
  const priced = (prompt, completion) => ({ pricing: { prompt: String(prompt), completion: String(completion) } });
  const fakes = {
    openrouter: fakeOpenAI({ base: 'https://openrouter.ai/api/v1', models: [] }),
    orcarouter: fakeOpenAI({ base: 'https://api.orcarouter.ai/v1', models: [] }),
    // OpenAI's sparse rows: an id, and nothing about what the model does or costs.
    runcrate: fakeOpenAI({
      base: BASE.runcrate,
      needsKey: true,
      models: [
        { id: 'deepseek-ai/DeepSeek-V4.1-Flash', object: 'model', owned_by: 'runcrate' },
        { id: 'zai-org/GLM-5.3', object: 'model', owned_by: 'runcrate' },
        { id: 'Qwen/Qwen3.8-Flash', object: 'model', owned_by: 'runcrate', ...priced(0, 0) },
        { id: 'openai/gpt-oss-120b', object: 'model', owned_by: 'runcrate', ...priced(0.0000001, 0.0000004) },
        { id: 'deepseek-ai/DeepSeek-V4.1', object: 'model', owned_by: 'runcrate' },
        { id: 'BAAI/bge-m3-embedding', object: 'model', owned_by: 'runcrate' },
      ],
    }),
    coarena: fakeOpenAI({
      base: BASE.coarena,
      models: [
        { id: 'arena/free-chat', object: 'model', ...priced(0, 0) },
        { id: 'arena/paid-chat', object: 'model', ...priced(0.000001, 0.000002) },
        { id: 'arena/unpriced-chat', object: 'model' },
        // Fields in a vocabulary of its own: read as nothing, rather than as OpenRouter's.
        { id: 'arena/other-words', object: 'model', supported_endpoint_types: ['chat'], supported_parameters: ['functions'], ...priced(0, 0) },
        { id: 'black-forest-labs/flux-1-schnell', object: 'model', ...priced(0, 0) },
      ],
    }),
  };
  const restore = serve(Object.values(fakes));
  try {
    const free = async (id) => (await store.getSharedModel(id))?.is_free ?? null;
    // No deployment Runcrate key: its list is not asked for, and it has no models.
    await refreshLibrary();
    check('without a deployment Runcrate key, its list is not asked for at all', fakes.runcrate.seen.length === 0, `${fakes.runcrate.seen.length} requests`);
    check('  while the open list is read with no key', fakes.coarena.seen.length === 1 && fakes.coarena.seen[0].headers.get('authorization') === null);
    const before = (await store.modelLibraryStatus()).byProvider || {};
    check('  and the library says how many each holds: none of Runcrate\'s, so the browser draws no tab for it', !before.runcrate && before.coarena > 0, JSON.stringify(before));

    process.env.RUNCRATE_API_KEY = 'rc_live_deployment_list_placeholder';
    await refreshLibrary();
    delete process.env.RUNCRATE_API_KEY;
    check('with one, Runcrate\'s list is read on it', fakes.runcrate.seen.length === 1 && fakes.runcrate.seen[0].headers.get('authorization') === 'Bearer rc_live_deployment_list_placeholder', fakes.runcrate.seen.map((r) => r.headers.get('authorization')).join());
    check('Runcrate: the free models its docs name are free, by their ids alone', (await free('runcrate/deepseek-ai/DeepSeek-V4.1-Flash')) === true && (await free('runcrate/zai-org/GLM-5.3')) === true && (await free('runcrate/Qwen/Qwen3.8-Flash')) === true);
    check('  one its list prices above nothing is not, whatever the docs said', (await free('runcrate/openai/gpt-oss-120b')) === false);
    check('  one the docs do not name is not', (await free('runcrate/deepseek-ai/DeepSeek-V4.1')) === false);
    check('  and an embedding model is not offered as a chat', (await store.getSharedModel('runcrate/BAAI/bge-m3-embedding')) === null);
    check('CoArena: free when its list prices it at nothing, and only then', (await free('coarena/arena/free-chat')) === true && (await free('coarena/arena/paid-chat')) === false && (await free('coarena/arena/unpriced-chat')) === false);
    check('  a row in words of its own is kept, not dropped for not being OpenRouter\'s', (await free('coarena/arena/other-words')) === true);
    check('  and a picture model is not offered as a chat', (await store.getSharedModel('coarena/black-forest-labs/flux-1-schnell')) === null);
    const after = (await store.modelLibraryStatus()).byProvider || {};
    check('the library now holds Runcrate\'s too: its five chat models', after.runcrate === 5, JSON.stringify(after));

    // The same sparse row read each way: OpenRouter's fields would drop it, OpenAI's keep it.
    const odd = { id: 'lab/odd', supported_endpoint_types: ['chat'], supported_parameters: ['functions'] };
    check('a sparse row is kept by every entry, whichever way it reads', NEW.every((id) => library.keeps?.({ id: 'lab/plain' }, id)), JSON.stringify(NEW.map((id) => library.keeps?.({ id: 'lab/plain' }, id))));
    check('  but fields in another vocabulary count only where the entry reads OpenRouter\'s', library.keeps?.(odd, 'coarena') === true && library.keeps?.(odd, 'runcrate') === true && library.keeps?.(odd, 'openrouter') === false);
  } finally {
    restore();
  }
}

section('each limit said in plain words, in both languages, with the wait where one was given');
{
  const resetMoment = (resetsAt) => registry.resetMoment?.(resetsAt) ?? new Date(0);
  const iso = (resetsAt) => resetMoment(resetsAt).toISOString();
  const refusal = (status, body, headers) => ({ refuse: { status, body, headers } });
  const noVendor = (text) => !String(text).includes(VENDOR);

  // Runcrate's week, spent.
  {
    const fake = fakeOpenAI({ base: BASE.runcrate, turns: [refusal(429, { error: { code: 'free_allowance_used', message: `${VENDOR}: weekly free allowance used` } })] });
    const restore = serve([fake]);
    const uid = await newUser({ runcrate: KEYS.runcrate });
    const run = await turn({ userId: uid, entry: freeEntry('runcrate') });
    restore();
    const said = run.error?.message || '';
    const want = `Runcrate: this week's free allowance is used. It comes back next Monday, ${iso('monday')}.`;
    check('Runcrate free_allowance_used: "next Monday", with the moment for the browser to show in local time', said === want && run.error?.code === 'rate_limited' && run.error?.resetsAt === 'monday', said);
    check('  in Vietnamese', translateMessage(said, 'vi') === `Runcrate: hạn mức miễn phí của tuần này đã dùng hết. Hạn mức có lại vào thứ Hai tới, ${iso('monday')}.`, translateMessage(said, 'vi'));
    check('  not the vendor\'s words, and asked once: a spent week is not retried', noVendor(said) && fake.chats().length === 1, `${fake.chats().length} requests`);
    const inTool = modelFailure(run.error).message;
    check('  inside a tool: next Monday, with no name and no retry', /next Monday/.test(inTool) && !/Runcrate/.test(inTool) && noVendor(inTool) && /thứ Hai tới/.test(translateMessage(inTool, 'vi')), inTool);
    const graded = classify(Object.assign(new Error('x'), { status: 429, error: { code: 'free_allowance_used' } }), 'runcrate');
    check('  graded a rest until Monday 00:00 UTC, not a dead key', graded.kind === 'RATE_LIMITED' && graded.resetsAt === 'monday' && Math.abs(Date.now() + graded.retryAfterMs - resetMoment('monday').getTime()) < 5_000, JSON.stringify(graded));
  }

  // CoArena's day, spent.
  {
    const fake = fakeOpenAI({ base: BASE.coarena, turns: [refusal(429, { error: { message: `${VENDOR}: daily limit reached` } })] });
    const restore = serve([fake]);
    const uid = await newUser({ coarena: KEYS.coarena });
    const run = await turn({ userId: uid, entry: freeEntry('coarena') });
    restore();
    const said = run.error?.message || '';
    check('CoArena\'s daily 429: "after 00:00 UTC", with the moment shown in local time', said === `CoArena: today's free allowance is used. It comes back after 00:00 UTC, ${iso('00:00Z')}.` && run.error?.code === 'rate_limited', said);
    check('  in Vietnamese', translateMessage(said, 'vi') === `CoArena: hạn mức miễn phí của hôm nay đã dùng hết. Hạn mức có lại sau 00:00 UTC, ${iso('00:00Z')}.`, translateMessage(said, 'vi'));
    const inTool = modelFailure(run.error).message;
    check('  inside a tool: after 00:00 UTC, with no name and none of its words', /after 00:00 UTC/.test(inTool) && !/CoArena/.test(inTool) && noVendor(said) && noVendor(inTool) && /sau 00:00 UTC/.test(translateMessage(inTool, 'vi')), inTool);
  }

  // CoArena's minute: a wait it states, waited, then the answer.
  {
    const fake = fakeOpenAI({ base: BASE.coarena, turns: [refusal(429, { error: { message: `${VENDOR}: 30 requests per minute` } }, { 'retry-after': '2' }), { text: 'Answered after the wait.' }] });
    const restore = serve([fake]);
    const uid = await newUser({ coarena: KEYS.coarena });
    const run = await turn({ userId: uid, entry: freeEntry('coarena') });
    restore();
    check('CoArena\'s minute: the Retry-After it gives is the wait, and then it answers', !run.error && run.text === 'Answered after the wait.' && run.waits.length === 1 && run.waits[0] > 1_000 && run.waits[0] <= 2_000, `${run.waits.join(',')} ${run.error?.message || ''}`);
    const graded = classify(Object.assign(new Error('x'), { status: 429, error: { message: 'too many' }, headers: new Headers({ 'retry-after': '2' }) }), 'coarena');
    check('  graded a 2 s rest for this key', graded.kind === 'RATE_LIMITED' && graded.retryAfterMs === 2_000, JSON.stringify(graded));
  }

  // Runcrate overloaded: busy, its Retry-After waited between tries, then said plainly.
  {
    const fake = fakeOpenAI({ base: BASE.runcrate, turns: [refusal(503, { error: { code: 'overloaded', message: `${VENDOR}: overloaded` } }, { 'retry-after': '7' })] });
    const restore = serve([fake]);
    const uid = await newUser({ runcrate: KEYS.runcrate });
    const run = await turn({ userId: uid, entry: freeEntry('runcrate') });
    restore();
    const said = run.error?.message || '';
    check('Runcrate overloaded: "busy, try again shortly", marked so the turn may move model', said === 'Runcrate is busy right now. Try again shortly.' && run.error?.upstream === true && run.error?.code === 'overloaded', said);
    check('  its Retry-After was the pause between tries', run.waits.length === 2 && run.waits.every((ms) => ms === 7_000), run.waits.join(','));
    check('  in Vietnamese, and none of its words', translateMessage(said, 'vi') === 'Runcrate đang bận. Hãy thử lại sau giây lát.' && noVendor(said), translateMessage(said, 'vi'));
    const inTool = modelFailure(run.error).message;
    check('  inside a tool: busy, shortly', inTool === 'The model is busy right now. Try again shortly.' && translateMessage(inTool, 'vi') === 'Model đang bận. Hãy thử lại sau giây lát.', inTool);
  }

  // A refused key, each of them.
  for (const id of NEW) {
    const fake = fakeOpenAI({ base: BASE[id], turns: [refusal(401, { error: { message: `${VENDOR}: invalid key` } })] });
    const restore = serve([fake]);
    const uid = await newUser({ [id]: KEYS[id] });
    const run = await turn({ userId: uid, entry: freeEntry(id) });
    restore();
    const inTool = modelFailure(run.error).message;
    check(`${id}: a refused key, inside a tool, says to check it in Settings → Providers`, /Settings → Providers/.test(inTool) && noVendor(inTool) && !inTool.includes(LABEL[id]) && /Cài đặt → Nhà cung cấp/.test(translateMessage(inTool, 'vi')), inTool);
    check(`${id}:   and the key is not asked again this run`, fake.chats().length === 1, `${fake.chats().length}`);
  }

  // Runcrate's plain 429, graded by status, the wait from its header where it gives one.
  const plainBusy = classify(Object.assign(new Error('x'), { status: 429, error: { message: 'slow down' }, headers: new Headers({ 'retry-after': '30' }) }), 'runcrate');
  check('Runcrate\'s plain 429: a rest for this key, for as long as it says', plainBusy.kind === 'RATE_LIMITED' && plainBusy.retryAfterMs === 30_000, JSON.stringify(plainBusy));
  check('  inside a tool: busy', modelFailure(Object.assign(new Error('Runcrate: every key is rate limited until 2026-11-23T10:00:00.000Z.'), { code: 'rate_limited' })).message === 'The model is busy right now. Try again in a few minutes.');

  // Read once: the same refusal is not read elsewhere.
  const source = fs.readFileSync(new URL('../server/providers/index.js', import.meta.url), 'utf8');
  check('the providers\' own words are read in their entries, not again in classify', !/err_free_|free_allowance_used|free_quota_exhausted/.test(source), (source.match(/err_free_\w+|free_allowance_used|free_quota_exhausted/) || [''])[0]);
}

section('keys: each shape recognised, and a key pasted in the wrong box moved to its own');
{
  const intake = await import('../server/keyIntake.js');
  const { looksLikeKey, looksWhole } = await import('../public/js/key-shapes.js');
  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJuZXctcHJvdmlkZXJzLXN1aXRlIn0.c2lnbmF0dXJlLXBsYWNlaG9sZGVy';
  check('a Runcrate key is Runcrate\'s; a JWT is no provider\'s (none in the table takes one)', intake.recognise('rc_live_abcdef0123456789')?.id === 'runcrate' && intake.recognise(JWT) === null);
  check('  and the guide sees a Runcrate key as one, whole when it is long enough', looksLikeKey('rc_live_abcdef0123456789') && looksWhole(`rc_live_${'a1'.repeat(16)}`));
  check('CoArena states no shape, so nothing is taken for one of its keys', !registry.providerEntry('coarena')?.keyShape && intake.recognise(KEYS.coarena) === null);
  const asked = [];
  const answer = (routes) => async (url, init) => {
    asked.push(`${url} ${init?.headers?.Authorization || ''}`);
    const [status, body] = routes[String(url)] || [404, {}];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  const uid = await newUser();
  const moved = await intake.intakeKey(uid, 'openrouter', 'rc_live_pasted_in_the_wrong_box', { fetchImpl: answer({ [`${BASE.runcrate}/models`]: [200, { data: [] }] }) }).catch((err) => err);
  check('a Runcrate key in OpenRouter\'s box goes to Runcrate, checked with Runcrate on its list', moved?.id === 'runcrate' && moved?.moved === true && moved?.from === 'openrouter' && asked.includes(`${BASE.runcrate}/models Bearer rc_live_pasted_in_the_wrong_box`), moved?.message || asked.join(' | '));
  asked.length = 0;
  const fromGoogle = await intake.intakeKey(await newUser(), 'google', 'rc_live_pasted_in_googles_box', { fetchImpl: answer({ [`${BASE.runcrate}/models`]: [200, { data: [] }] }) }).catch((err) => err);
  check('a Runcrate key in Google\'s box goes to Runcrate', fromGoogle?.id === 'runcrate' && fromGoogle?.moved === true, fromGoogle?.message || JSON.stringify(fromGoogle));
  const backOut = await intake.intakeKey(uid, 'coarena', `sk-or-v1-${'a1'.repeat(32)}`, { fetchImpl: answer({ 'https://openrouter.ai/api/v1/key': [200, { data: { creator_user_id: 'someone' } }] }) }).catch((err) => err);
  check('  and an OpenRouter key in CoArena\'s box goes to OpenRouter', backOut?.id === 'openrouter' && backOut?.moved === true, backOut?.message || JSON.stringify(backOut));
  const kept = await intake.intakeKey(uid, 'coarena', KEYS.coarena, { fetchImpl: answer({ [`${BASE.coarena}/models`]: [200, { data: [] }] }) }).catch((err) => err);
  check('a CoArena key is kept in its own box', kept?.id === 'coarena' && kept?.moved === false, kept?.message || JSON.stringify(kept));
  const refused = await intake.intakeKey(uid, 'runcrate', 'rc_live_revoked_key_placeholder', { fetchImpl: answer({ [`${BASE.runcrate}/models`]: [401, {}] }) }).then(() => 'kept', (err) => err.message);
  check('a key its provider refuses is refused now, in its words', refused === 'Runcrate refused that key. Check that it was copied whole and has not been revoked.', refused);
  const held = await providerStatus(uid);
  check('Settings sees the keys it kept, by provider', held.runcrate?.own && held.coarena?.own && held.openrouter?.own);
}

section('a person\'s own key first, the deployment\'s kept under its ceiling');
{
  // Not within the last seconds of a minute: a ceiling counted by the minute must not turn mid-check.
  const steadyMinute = async () => {
    const into = Date.now() % 60_000;
    if (into > 55_000) await new Promise((resolve) => setTimeout(resolve, 60_000 - into + 50));
  };
  const coarenaDeploy = 'coa_deploymentKeyPlaceholder0123456789';
  process.env.COARENA_API_KEY = coarenaDeploy;
  process.env.COARENA_FREE_MINUTE = '2';
  const fake = fakeOpenAI({ base: BASE.coarena, turns: [{ text: 'Hello.' }] });
  const restore = serve([fake]);
  try {
    await steadyMinute();
    const own = await newUser({ coarena: KEYS.coarena });
    await turn({ userId: own, entry: freeEntry('coarena') });
    check('CoArena: an account with its own key uses it, not the deployment\'s', fake.chats()[0]?.headers.get('authorization') === `Bearer ${KEYS.coarena}`, fake.chats()[0]?.headers.get('authorization'));
    const none = await newUser();
    const first = await turn({ userId: none, entry: freeEntry('coarena') });
    const second = await turn({ userId: none, entry: freeEntry('coarena') });
    const deployed = fake.chats().filter((r) => r.headers.get('authorization') === `Bearer ${coarenaDeploy}`);
    check('  an account with none uses the deployment\'s, under its minute\'s ceiling', !first.error && !second.error && deployed.length === 2, `${deployed.length} ${first.error?.message || second.error?.message || ''}`);
    const third = await turn({ userId: await newUser(), entry: freeEntry('coarena') });
    const minute = new Date(Math.floor(Date.now() / 60_000 + 1) * 60_000).toISOString();
    check('  past it, nobody\'s turn asks CoArena: held until the minute turns', fake.chats().length === 3 && third.error?.message === `CoArena: every key is rate limited until ${minute}.` && third.error?.code === 'rate_limited', third.error?.message);
    check('  while an account\'s own key still answers', !(await turn({ userId: own, entry: freeEntry('coarena') })).error && fake.chats().length === 4);

    // The day's ceiling: the two above counted, so one more fits and the next does not.
    process.env.COARENA_FREE_MINUTE = '1000';
    process.env.COARENA_FREE_DAILY = '3';
    const fits = await turn({ userId: await newUser(), entry: freeEntry('coarena') });
    const over = await turn({ userId: await newUser(), entry: freeEntry('coarena') });
    check('CoArena\'s day: under its ceiling the deployment\'s key answers, past it the day is said spent', !fits.error && fake.chats().length === 5 && /^CoArena: today's free allowance is used\. It comes back after 00:00 UTC, /.test(over.error?.message || ''), over.error?.message);

    const paid = await turn({ userId: await newUser(), entry: { ...freeEntry('coarena', 'arena/paid-chat'), price: { in: 3, out: 15 }, tags: [] } });
    check('  and the deployment\'s key never runs a paid model', /free models only/.test(paid.error?.message || '') && fake.chats().length === 5, paid.error?.message);
  } finally {
    restore();
    delete process.env.COARENA_API_KEY;
    delete process.env.COARENA_FREE_MINUTE;
    delete process.env.COARENA_FREE_DAILY;
  }

  // Runcrate's deployment key: own key first, and never a paid model.
  process.env.RUNCRATE_API_KEY = 'rc_live_deploymentKeyPlaceholder0123456789abcdef';
  const runcrate = fakeOpenAI({ base: BASE.runcrate, turns: [{ text: 'Hello.' }] });
  const restoreRuncrate = serve([runcrate]);
  try {
    await turn({ userId: await newUser({ runcrate: KEYS.runcrate }), entry: freeEntry('runcrate') });
    check('Runcrate: an account with its own key uses it', runcrate.chats()[0]?.headers.get('authorization') === `Bearer ${KEYS.runcrate}`);
    const shared = await turn({ userId: await newUser(), entry: freeEntry('runcrate') });
    check('  one with none, the deployment\'s', !shared.error && runcrate.chats()[1]?.headers.get('authorization') === `Bearer ${process.env.RUNCRATE_API_KEY}`, shared.error?.message);
    const paid = await turn({ userId: await newUser(), entry: { ...freeEntry('runcrate', 'deepseek-ai/DeepSeek-V4.1'), price: { in: 0.5, out: 2 }, tags: [] } });
    check('  and the deployment\'s key never runs a paid model', /free models only/.test(paid.error?.message || '') && runcrate.chats().length === 2, paid.error?.message);
  } finally {
    restoreRuncrate();
    delete process.env.RUNCRATE_API_KEY;
  }

  // Runcrate's week spent on the deployment's key: marked for everyone, not found out per account.
  process.env.RUNCRATE_API_KEY = 'rc_live_deployment_week_placeholder';
  const week = fakeOpenAI({ base: BASE.runcrate, turns: [{ refuse: { status: 429, body: { error: { code: 'free_allowance_used', message: VENDOR } } } }] });
  const restoreWeek = serve([week]);
  try {
    const first = await turn({ userId: await newUser(), entry: freeEntry('runcrate') });
    const next = await turn({ userId: await newUser(), entry: freeEntry('runcrate') });
    check('a spent week on the deployment\'s key is said as one', /this week's free allowance is used/.test(first.error?.message || ''), first.error?.message);
    check('  and the next account is told the same without Runcrate being asked', week.chats().length === 1 && /this week's free allowance is used\. It comes back next Monday/.test(next.error?.message || ''), `${week.chats().length} ${next.error?.message}`);
  } finally {
    restoreWeek();
    delete process.env.RUNCRATE_API_KEY;
  }

  const tiers = await import('../server/freeTier.js');
  const report = await tiers.freeTierReport();
  const rows = Object.fromEntries(report.services.map((row) => [row.service, row]));
  check('the administrators see each ceiling, with its period', rows.runcrate?.per === 'week' && rows.coarena?.per === 'day' && rows.coarena_minute?.per === 'minute', JSON.stringify(['runcrate', 'coarena', 'coarena_minute'].map((s) => rows[s]?.per)));
  check('  sized under what each publishes: 28 of CoArena\'s 30 a minute', rows.coarena_minute?.limit === 28 && rows.runcrate?.limit === 1_000 && rows.coarena?.limit === 1_000, JSON.stringify([rows.coarena_minute?.limit, rows.runcrate?.limit, rows.coarena?.limit]));
  const { periodOf } = await import('../server/freeTierPeriod.js');
  const monday = periodOf('week', new Date('2026-11-25T15:00:00Z'));
  check('a week runs Monday to Monday, UTC', monday.key === 'W2026-11-23' && monday.ends.toISOString() === '2026-11-30T00:00:00.000Z' && periodOf('week', new Date('2026-11-29T23:59:59Z')).key === 'W2026-11-23', JSON.stringify(monday));
}

section('Google data is never sent to any of them');
{
  const { mayReceiveGoogleData } = await import('../server/googleData.js');
  const fakes = NEW.map((id) => fakeOpenAI({ base: BASE[id] }));
  const restore = serve(fakes);
  try {
    for (const id of NEW) {
      const uid = await newUser({ [id]: KEYS[id] });
      const run = await turn({ userId: uid, entry: freeEntry(id), googleData: true });
      check(`${id}: refused before any request`, !mayReceiveGoogleData(id) && /data from your Google account/.test(run.error?.message || '') && fakes[NEW.indexOf(id)].seen.length === 0, run.error?.message);
    }
  } finally {
    restore();
  }
  const receivers = registry.openAiCompatibleIds().filter((id) => registry.providerEntry(id).mayReceiveGoogleData);
  check('of the table, only OpenRouter may receive it', same(receivers, ['openrouter']), JSON.stringify(receivers));
}

section('Settings offers them, and Auto\'s suggestion may land on their free models');
{
  const { PROVIDERS, OFFERED_KEY_PROVIDERS, keyProviderMeta } = await import('../server/providers/catalog.js');
  check('each is a provider with its name, hint and keys page', NEW.every((id) => same(PROVIDERS[id], { label: LABEL[id], keyHint: entry(id)?.keyHint, console: entry(id)?.console })), JSON.stringify(NEW.map((id) => PROVIDERS[id])));
  check('  offered in Settings to an account that holds no key', NEW.every((id) => OFFERED_KEY_PROVIDERS.includes(id)) && same(Object.keys(keyProviderMeta({})), ['google', 'openrouter', 'orcarouter', ...NEW]), Object.keys(keyProviderMeta({})).join());
  const { setRecommended, suggestionFor, freeFallbackFor } = await import('../server/recommend.js');
  const FIRST = 'coarena/arena/free-chat';
  const SECOND = 'runcrate/deepseek-ai/DeepSeek-V4.1-Flash';
  const chosen = await setRecommended({ free: FIRST, freeSecond: SECOND }).then(() => 'set', (err) => err.message);
  check('an administrator may choose their free models as the suggestion', chosen === 'set', chosen);
  const withCoarena = await suggestionFor(await providerStatus(await newUser({ coarena: KEYS.coarena })));
  check('an administrator\'s free choice on CoArena is suggested to an account with a CoArena key', withCoarena?.id === FIRST && withCoarena?.kind === 'free', JSON.stringify(withCoarena));
  const withRuncrate = await suggestionFor(await providerStatus(await newUser({ runcrate: KEYS.runcrate })));
  check('  and the second, on Runcrate, to one with a Runcrate key', withRuncrate?.id === SECOND, JSON.stringify(withRuncrate));
  check('  and is the free fallback when the first stops answering', (await freeFallbackFor(await providerStatus(await newUser({ coarena: KEYS.coarena, runcrate: KEYS.runcrate })), FIRST)) === SECOND);
  const refusedPaid = await setRecommended({ free: 'coarena/arena/paid-chat' }).then(() => 'set', (err) => err.message);
  check('  while a model its list prices is never a free suggestion', refusedPaid === 'The free suggestion has to be a free model.', refusedPaid);
  await setRecommended({ free: 'auto' });
}

section('nothing a model reads names them');
{
  const INTERNALS = /deployment key|monthly limit|key pool|every key|quota|relay|HTTP \d{3}/i;
  const said = [
    modelFailure(Object.assign(new Error('x'), { code: 'rate_limited', resetsAt: 'monday' })).message,
    modelFailure(Object.assign(new Error('x'), { code: 'rate_limited', resetsAt: '00:00Z' })).message,
    modelFailure(Object.assign(new Error('x'), { code: 'overloaded', upstream: true })).message,
  ];
  const named = said.filter((text) => /runcrate|coarena/i.test(text) || INTERNALS.test(text));
  check('the sentences a model reads name no provider and none of the machinery', named.length === 0, named.join(' | '));
  const { plainFailure } = await import('../server/tools/plainFailure.js');
  const week = plainFailure(Object.assign(new Error(`${VENDOR} free_allowance_used`), { status: 429, error: { code: 'free_allowance_used' } }), { what: 'read the page', tool: 'test' }).message;
  const busy = plainFailure(Object.assign(new Error(`${VENDOR} overloaded`), { status: 503, error: { code: 'overloaded' } }), { what: 'read the page', tool: 'test' }).message;
  check('a service\'s spent allowance behind a tool reads as spent, not busy', /allowance for this period is used/.test(week) && !week.includes(VENDOR), week);
  check('  and an overloaded one as busy', /too many requests at once/.test(busy) && !busy.includes(VENDOR), busy);
}

section('the guide: a slot for each clip, a still until it is recorded');
{
  const keys = await import('../public/js/onboarding-keys.js');
  const { POSTER = '/missing' } = await import('../public/js/provider-facts.js').catch(() => ({}));
  for (const id of NEW) {
    const guide = keys.GUIDES?.[id];
    check(`${id}: its guide, with no recording yet, shows the still`, !!guide && guide.clip === null && entry(id)?.guide.clip === null && keys.NAMES?.[id] === LABEL[id], JSON.stringify(guide));
  }
  check('  the still is there', fs.existsSync(new URL(`../public${POSTER}`, import.meta.url)), POSTER);
  check('every step of theirs has words in both languages', await (async () => {
    const { vi } = await import('../public/js/locales/vi.js');
    const { en } = await import('../public/js/locales/en.js');
    return NEW.every((id) => entry(id)?.guide.steps.every((step) => vi[`onb.keys.step.${step}.${id}`] && en[`onb.keys.step.${step}.${id}`]) && vi[`onb.keys.about.${id}`] && en[`onb.keys.about.${id}`] && vi[`providers.about.${id}`] && en[`providers.about.${id}`]);
  })());
}

await store.close?.();
removeTemp(process.env.DATA_DIR);

console.log(
  failures === 0
    ? `\n\x1b[32mAll new-provider checks passed (${passed}).\x1b[0m\n`
    : `\n\x1b[31m${failures} check(s) failed, ${passed} passed.\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);

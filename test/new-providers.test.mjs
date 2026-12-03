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

// No request from this suite reaches the network. Anything asked outside `serve` is kept here and
// fails the run; inside it, an address none of its stand-ins has is refused by `serve` itself,
// which fails the run too (test/helpers/fakeOpenAI.mjs).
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

// Tolerant of what is not there yet, so the red run counts what is missing rather than stopping.
const registry = await import('../server/providers/registry.js');
const entry = (id) => registry.providerEntry(id) || null;
const NEW = ['runcrate', 'coarena'];
const BASE = { runcrate: 'https://api.runcrate.ai/v1', coarena: 'https://coarena.ai/api/v1' };
const LABEL = { runcrate: 'Runcrate', coarena: 'CoArena' };
// In the shapes measured live on 2026-11-23: rc_live_ and 64 letters and digits; coa_ and 32.
const KEYS = { runcrate: `rc_live_${'Ab3dE6gH9k'.repeat(6)}Ab3d`, coarena: `coa_${'Pq7rS2tU5v'.repeat(3)}Pq` };
// In every refusal the stand-ins send: never to reach what a person or a model reads.
const VENDOR = 'VENDOR-SAYS-7f3a';

const { initStore } = await import('../server/store/index.js');
const store = await initStore();
const { setApiKey, providerStatus } = await import('../server/settings.js');
const { streamCompletion, classify } = await import('../server/providers/index.js');
const { translateMessage } = await import('../server/i18n/index.js');
const { modelFailure } = await import('../server/tools/plainFailure.js');

const { LEGAL } = await import('../server/legal.js');
let users = 0;
// Each account here agreed to the documents as they are now, as one made by signing up has (app.js /api/register): nothing
// of CoArena's is chosen for an account that has not (settings.js providerStatus; test/provider-surfaces holds that rule).
const newUser = async (keys = {}) => {
  users += 1;
  const id = `u-new-providers-${users}`;
  await store.createUser({ id, email: `${id}@example.com`, name: 'New providers', passwordHash: 'x', role: 'user' });
  await store.recordAudit(id, { kind: 'consent_given', detail: { notice: LEGAL.notice, terms: LEGAL.terms, usage: LEGAL.usage } });
  // Said, not thrown: a provider Settings does not know fails the checks that follow, not the run.
  for (const [provider, key] of Object.entries(keys)) await setApiKey(id, provider, key).catch((err) => console.log(`  (no ${provider} key kept: ${err.message})`));
  return id;
};
// An account the deployment's model keys are spent for: guests, administrators and paid plans (Task 5b); an administrator here.
// Every check of what the deployment's key does is made with one: an ordinary account never reaches it.
const rider = async (keys = {}) => {
  const id = await newUser(keys);
  await store.setUserRole(id, 'admin');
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
    check(`${id}:   none of the routers' habits: no cache marker, data policy, replay, attribution or cross-spelling (Runcrate's one header: keep no log)`, e.markCache === false && e.dataPolicy === false && e.replaysReasoning === false && same(e.headers?.(), id === 'runcrate' ? { 'X-Runcrate-Log': 'off' } : {}) && e.spelling === null && e.freeTierGated === false && e.oneAccountOneKey === false);
    check(`${id}:   its policy row says the day it was read`, e.policy?.checked === '2026-11-23' && /^https:\/\//.test(e.policy?.source || ''), JSON.stringify(e.policy));
    check(`${id}:   its list says how it reads, and that it takes tools`, ['openrouter', 'openai', 'features', 'capabilities'].includes(e.models?.shape) && e.models?.tools === true, JSON.stringify(e.models));
    check(`${id}:   its list is open, and a key is checked at an address of its own`, e.models?.needsKey === false && typeof e.account?.path === 'string' && typeof e.account?.read === 'function', JSON.stringify(e.account));
  }
  // Measured live on 2026-11-23 with the owner's keys (task-2-fix-1.md, section C).
  check('Runcrate: its list is read in its own fields; its key is checked at /auth/key', entry('runcrate')?.models?.shape === 'features' && entry('runcrate')?.account?.path === '/auth/key');
  check('  a weekly allowance, back on Mondays (not yet seen at its limit)', same(entry('runcrate')?.limits, { kind: 'weekly', resetsAt: 'monday' }));
  check('CoArena: its list says what each model does in `capabilities`; its key is checked at /key', entry('coarena')?.models?.shape === 'capabilities' && entry('coarena')?.account?.path === '/key');
  check('  10 a minute, 2 at once, and $1 a day at list prices, reset at 00:00 UTC', same(entry('coarena')?.limits, { kind: 'daily', resetsAt: '00:00Z', perMinute: 10, concurrent: 2, usdPerDay: 1 }), JSON.stringify(entry('coarena')?.limits));
  check('the keys\' shapes as measured: rc_live_ and coa_', entry('runcrate')?.keyHint === 'rc_live_…' && entry('runcrate')?.keyShape?.test(KEYS.runcrate) && entry('coarena')?.keyHint === 'coa_…' && entry('coarena')?.keyShape?.test(KEYS.coarena) && !entry('coarena')?.keyShape?.test(KEYS.runcrate) && entry('runcrate')?.strictKeyShape === false && entry('coarena')?.strictKeyShape === false);
  check('the policy rows, from their own pages: Runcrate trains on nothing it saves (by endpoint), CoArena keeps and may license all', entry('runcrate')?.policy?.tier === 'by_endpoint' && /never use saved prompts/.test(entry('runcrate')?.policy?.quote || '') && entry('coarena')?.policy?.tier === 'may_train' && entry('coarena')?.policy?.source === 'https://coarena.ai/terms');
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

section('the model list: free by each provider\'s own word, each list read in its own vocabulary');
{
  const { refreshLibrary, __testing: library } = await import('../server/models.js');
  // Rows in the fields each list sent on 2026-11-23 (task-2-fix-1-addendum.md, Runcrate §5 and
  // CoArena), with every field a row carries and made-up values.
  const runcrateRow = (id, { free = false, tools = true, outputs = ['text'], inputs = ['text'], paused = false } = {}) => ({
    id,
    name: id,
    owned_by: 'runcrate',
    hugging_face_id: `lab/${id}`,
    created: 1_763_856_000,
    input_modalities: inputs,
    output_modalities: outputs,
    context_length: 131_072,
    max_output_length: 32_768,
    pricing: { prompt: '0.0000003', completion: '0.0000012', image: '0', request: '0', input_cache_read: '0', input_cache_write: '0', input: 0.3, output: 1.2 },
    supported_sampling_parameters: ['temperature', 'top_p', 'max_tokens'],
    supported_features: [...(tools ? ['tools'] : []), 'json_mode', 'structured_outputs', 'reasoning', 'logprobs'],
    description: `${id}, as listed.`,
    free_tier: free,
    free_allowance: free ? { requires: 'github', google_signup_requires_card: true, github_account_min_age_days: 30, paid_discount_pct: 50, paid_discount_on: 'shared', paused } : null,
  });
  const coarenaRow = (id, { prompt = '0.18', completion = '0.72', tools = true, vision = false, efforts = ['low', 'medium', 'high'] } = {}) => ({
    id,
    name: id,
    context_length: 200_000,
    pricing: { prompt, completion, overrides: [{ min_prompt_tokens: 128_000, prompt: '0.36', completion: '1.44' }] },
    capabilities: { vision, tools, json_schema: true, reasoning_text: true, efforts, image_url: false, image_base64: true, max_images: 4 },
  });
  const fakes = {
    openrouter: fakeOpenAI({ base: 'https://openrouter.ai/api/v1', models: [] }),
    orcarouter: fakeOpenAI({ base: 'https://api.orcarouter.ai/v1', models: [] }),
    // OrcaRouter's two other lists (its pricing and its free package): nothing there today.
    orcaLists: fakeOpenAI({ base: 'https://api.orcarouter.ai/api' }),
    // Open: a free model says so in `free_tier`, whatever its price. 119 rows live, 44 of them
    // pictures, video, embeddings or sound — one of each kind here.
    runcrate: fakeOpenAI({
      base: BASE.runcrate,
      models: [
        runcrateRow('DeepSeek-V4.1-Flash', { free: true, inputs: ['text', 'image'] }),
        runcrateRow('GLM-5.3-Flash', { free: true, inputs: ['text', 'image'] }),
        runcrateRow('DeepSeek-V4.1-Flash-1017', { free: true, inputs: ['text', 'image'] }),
        runcrateRow('Qwen3.8-Flash', { free: true, paused: true }),
        runcrateRow('DeepSeek-V4.1'),
        runcrateRow('Free-But-No-Tools', { free: true, tools: false }),
        runcrateRow('FLUX.2-dev', { outputs: ['image'] }),
        runcrateRow('Wan-2.2', { outputs: ['video'] }),
        runcrateRow('bge-m3', { outputs: ['embeddings'] }),
        runcrateRow('Kokoro-82M', { inputs: ['text'], outputs: ['audio'] }),
      ],
    }),
    // Open; a wrong key gets 200 too. No free marking: the three free models carry list prices.
    coarena: fakeOpenAI({
      base: BASE.coarena,
      models: [
        coarenaRow('gpt-6-luna', { prompt: '0.06', completion: '0.30' }),
        coarenaRow('gemini-3-8-flash', { prompt: '0.45', completion: '2.25', vision: true }),
        coarenaRow('deepseek-v4-1-flash-1017', { efforts: ['none', 'high', 'max'] }),
        coarenaRow('kimi-k3', { prompt: '0.60', completion: '2.50' }),
        coarenaRow('no-tools-chat', { tools: false }),
      ],
    }),
  };
  const restore = serve(Object.values(fakes));
  try {
    const row = (id) => store.getSharedModel(id);
    const free = async (id) => (await row(id))?.is_free ?? null;
    await refreshLibrary();
    check('both lists are read, open, with no key sent to either', fakes.runcrate.seen.length === 1 && fakes.coarena.seen.length === 1 && fakes.runcrate.seen[0].headers.get('authorization') === null && fakes.coarena.seen[0].headers.get('authorization') === null, `${fakes.runcrate.seen.length} ${fakes.coarena.seen.length}`);

    check('Runcrate: free is its own `free_tier`, at whatever price its list shows', (await free('runcrate/DeepSeek-V4.1-Flash')) === true && (await free('runcrate/GLM-5.3-Flash')) === true && (await free('runcrate/DeepSeek-V4.1-Flash-1017')) === true);
    check('  a model without it is not free, nor one whose free tier is paused', (await free('runcrate/DeepSeek-V4.1')) === false && (await free('runcrate/Qwen3.8-Flash')) === false);
    check('  a model without tools is not offered, read from its supported_features', (await row('runcrate/Free-But-No-Tools')) === null);
    check('  nor one that outputs pictures, video, embeddings or sound, read from its output_modalities', (await row('runcrate/FLUX.2-dev')) === null && (await row('runcrate/Wan-2.2')) === null && (await row('runcrate/bge-m3')) === null && (await row('runcrate/Kokoro-82M')) === null);
    const flash = await row('runcrate/DeepSeek-V4.1-Flash');
    check('  its sight from input_modalities, its reasoning from supported_features, its output cap and its prices per million', !!flash?.vision && !(await row('runcrate/DeepSeek-V4.1'))?.vision && flash?.reasoning === true && Number(flash?.max_output) === 32_768 && Number(flash?.price_in) === 0.3 && Number(flash?.price_out) === 1.2, JSON.stringify([flash?.vision, flash?.reasoning, flash?.max_output, flash?.price_in, flash?.price_out]));

    check('CoArena: its three free models are free by name, though its list prices them', (await free('coarena/gpt-6-luna')) === true && (await free('coarena/gemini-3-8-flash')) === true && (await free('coarena/deepseek-v4-1-flash-1017')) === true);
    check('  and any other is not', (await free('coarena/kimi-k3')) === false);
    check('  a model whose capabilities say no tools is not offered', (await row('coarena/no-tools-chat')) === null);
    check('  sight is read from its capabilities', !!(await row('coarena/gemini-3-8-flash'))?.vision && !(await row('coarena/gpt-6-luna'))?.vision);
    const kimi = await row('coarena/kimi-k3');
    check('  its prices, per million in its list, are stored per million', Number(kimi?.price_in) === 0.6 && Number(kimi?.price_out) === 2.5, JSON.stringify([kimi?.price_in, kimi?.price_out]));
    const deepseek = await row('coarena/deepseek-v4-1-flash-1017');
    check('  and the effort levels each model takes, from its capabilities, "none" left out', deepseek?.efforts === 'high,max' && deepseek?.reasoning === true, JSON.stringify([deepseek?.efforts, deepseek?.reasoning]));

    const counts = (await store.modelLibraryStatus()).byProvider || {};
    check('the library says how many each holds, for the browser\'s tabs', counts.runcrate === 5 && counts.coarena === 4, JSON.stringify(counts));

    // The same rows read each way: each entry reads only its own vocabulary.
    const odd = { id: 'lab/odd', supported_endpoint_types: ['chat'], supported_parameters: ['functions'] };
    check('a sparse row is kept by every entry, whichever way it reads', NEW.every((id) => library.keeps?.({ id: 'lab/plain' }, id)), JSON.stringify(NEW.map((id) => library.keeps?.({ id: 'lab/plain' }, id))));
    check('  fields in OpenRouter\'s words count only where the entry reads them', library.keeps?.(odd, 'openrouter') === false && library.keeps?.(odd, 'runcrate') === true && library.keeps?.(odd, 'coarena') === true);
    check('  Runcrate\'s only where it reads those', library.keeps?.({ id: 'lab/x', output_modalities: ['image'] }, 'runcrate') === false && library.keeps?.({ id: 'lab/x', output_modalities: ['image'] }, 'coarena') === true);
    check('  and `capabilities` only where the entry reads those', library.keeps?.({ id: 'lab/x', capabilities: { tools: false } }, 'coarena') === false && library.keeps?.({ id: 'lab/x', capabilities: { tools: false } }, 'runcrate') === true);
    // A list that needs a key: none does now, but the branch is kept, read on the deployment's key.
    const needing = [{ provider: 'runcrate', url: `${BASE.runcrate}/models`, needsKey: true }];
    check('a list that needs a key is read on the deployment\'s, and skipped without one', (library.readableSources?.(needing, {}) || ['x']).length === 0 && library.readableSources?.(needing, { RUNCRATE_API_KEY: 'rc_live_x' })?.[0]?.headers?.Authorization === 'Bearer rc_live_x');
  } finally {
    restore();
  }
}

// CoArena changed its unit between 2026-11-23 (per million: "0.18") and 2026-12-03 (per token: "0.00000018"), and a provider may do it
// again: one reader takes either, and always answers per million.
section('CoArena\'s prices are read per million, whichever unit its row uses');
{
  const { __testing: library } = await import('../server/models.js');
  const { estimateCost } = await import('../server/providers/catalog.js');
  const row = (id, pricing) => ({ id, name: id, context_length: 200_000, pricing, capabilities: { tools: true, vision: false, efforts: ['low', 'high'] } });
  const near = (a, b) => a != null && Math.abs(a - b) < 1e-9;
  // Rows as the list gave them live on 2026-12-03 (per token) and on 2026-11-23 (per million).
  const luna = row('gpt-6-luna', { prompt: '0.00000006', completion: '0.0000003', overrides: [{ min_prompt_tokens: 272000, prompt: '0.00000012', completion: '0.00000045' }] });
  const flash = row('deepseek-v4-1-flash-1017', { prompt: '0.00000018', completion: '0.00000072' });
  const astra = row('gpt-6-astra', { prompt: '0.000006', completion: '0.00003', overrides: [{ min_prompt_tokens: 272000, prompt: '0.000012', completion: '0.000045' }] });
  const old = row('deepseek-v4-1-flash-1017', { prompt: '0.18', completion: '0.72' });
  const oldOver = row('kimi-k3', { prompt: '0.60', completion: '2.50', overrides: [{ min_prompt_tokens: 128_000, prompt: '0.36', completion: '1.44' }] });
  const perToken = library.rowFacts(flash, 'coarena');
  check('a per-token row ("0.00000018" / "0.00000072") reads 0.18 and 0.72 per million', near(perToken.priceIn, 0.18) && near(perToken.priceOut, 0.72), JSON.stringify([perToken.priceIn, perToken.priceOut]));
  const perMil = library.rowFacts(old, 'coarena');
  check('  a per-million row ("0.18" / "0.72") reads the same', near(perMil.priceIn, 0.18) && near(perMil.priceOut, 0.72), JSON.stringify([perMil.priceIn, perMil.priceOut]));
  const dear = library.rowFacts(astra, 'coarena');
  check('  the dearest one seen (0.000006 / 0.00003) reads 6 and 30', near(dear.priceIn, 6) && near(dear.priceOut, 30), JSON.stringify([dear.priceIn, dear.priceOut]));
  const over = library.rowFacts(luna, 'coarena').priceOver;
  check('  a per-token row\'s override reads per million too', over?.length === 1 && over[0].from === 272_000 && near(over[0].in, 0.12) && near(over[0].out, 0.45), JSON.stringify(over));
  const steps = library.rowFacts(row('x', { prompt: '0.0000003', completion: '0.0000012', overrides: [{ min_prompt_tokens: 272000, prompt: '0.0000024', completion: '0.000009' }] }), 'coarena').priceOver;
  check('  { 272000, "0.0000024", "0.000009" } is { from 272000, in 2.4, out 9 }', steps?.[0]?.from === 272_000 && near(steps[0].in, 2.4) && near(steps[0].out, 9), JSON.stringify(steps));
  const oldSteps = library.rowFacts(oldOver, 'coarena').priceOver;
  check('  a per-million row\'s override is unchanged', oldSteps?.[0]?.from === 128_000 && near(oldSteps[0].in, 0.36) && near(oldSteps[0].out, 1.44), JSON.stringify(oldSteps));
  const zero = library.rowFacts(row('z', { prompt: '0', completion: '0' }), 'coarena');
  check('  a row priced "0" / "0" is 0 either way', zero.priceIn === 0 && zero.priceOut === 0, JSON.stringify([zero.priceIn, zero.priceOut]));
  const missing = library.rowFacts(row('m', { prompt: '0.00000018' }), 'coarena');
  check('  a row missing one price is read as before, per million (not guessed per token)', near(missing.priceIn, 0.00000018) && missing.priceOut === null, JSON.stringify([missing.priceIn, missing.priceOut]));
  const cost = estimateCost({ price: { in: perToken.priceIn, out: perToken.priceOut } }, { input: 1_000_000, output: 0 });
  check('a million input tokens on a per-token row cost 0.18, not 0.00000018', near(cost, 0.18), String(cost));
  const free = library.normalise(flash, 'coarena');
  check('a free CoArena model stays free whatever its price', free.isFree === true && near(free.priceIn, 0.18), JSON.stringify([free.isFree, free.priceIn]));
}

// The review's ruling (Task 2c, round 2): OrcaRouter's routers run with no cost shown before they do and follow a conversation of their
// own (its session-affinity page), so the library lists none of them but `orcarouter/free`. One already in it goes as a withdrawn
// model does: pruned, and an account on it moved, with a notice (modelRetirement.js `goneModel`).
section('OrcaRouter\'s routers are not listed, except its free one');
{
  const { refreshLibrary } = await import('../server/models.js');
  const { goneModel } = await import('../server/modelRetirement.js');
  // A chat row as its /v1/models lists one: callable as OpenAI's chat, with tools.
  const orcaRow = (id, priced = true) => ({ id, object: 'model', name: id, context_length: 131_072, supported_endpoint_types: ['openai'], supported_parameters: ['tools', 'temperature'], architecture: { input_modalities: ['text'], output_modalities: ['text'] }, ...(priced ? { pricing: { prompt: '0', completion: '0' } } : {}) });
  await store.upsertModels([{ id: 'orcarouter/orcarouter/auto', provider: 'orcarouter', model: 'orcarouter/auto', family: 'other', label: 'OrcaRouter Auto', context: 131_072, priceIn: null, priceOut: null, isFree: false }]);
  const fakes = [
    fakeOpenAI({ base: 'https://openrouter.ai/api/v1', models: [] }),
    fakeOpenAI({ base: 'https://api.orcarouter.ai/v1', models: [orcaRow('deepseek/deepseek-v4-flash-free'), orcaRow('orcarouter/free', false), orcaRow('orcarouter/auto', false), orcaRow('orcarouter/fusion-mini', false), orcaRow('orcarouter/my-team-router', false)] }),
    fakeOpenAI({ base: 'https://api.orcarouter.ai/api' }),
    fakeOpenAI({ base: BASE.runcrate, models: [] }),
    fakeOpenAI({ base: BASE.coarena, models: [] }),
  ];
  const restore = serve(fakes);
  try {
    await refreshLibrary();
    const row = (id) => store.getSharedModel(id);
    check('a /v1/models answer carrying orcarouter/auto, fusion-mini and a team\'s named router imports none of them', (await row('orcarouter/orcarouter/auto')) === null && (await row('orcarouter/orcarouter/fusion-mini')) === null && (await row('orcarouter/orcarouter/my-team-router')) === null);
    check('  while orcarouter/free is still there, and its other models too', !!(await row('orcarouter/orcarouter/free')) && !!(await row('orcarouter/deepseek/deepseek-v4-flash-free')));
    check('  and one the library held from before goes as a withdrawn model does: an account on it is moved, and told', !!(await goneModel('orcarouter/orcarouter/auto')));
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

  // CoArena's day, spent: told by its own fields (a quota code), never by the words of its message.
  {
    const fake = fakeOpenAI({ base: BASE.coarena, turns: [refusal(429, { error: { code: 'insufficient_quota', type: 'rate_limit_error', message: `${VENDOR}: Today's free usage is used up. It resets at 00:00 UTC` } }, { 'retry-after': '3600', 'x-should-retry': 'false' })] });
    const restore = serve([fake]);
    const uid = await newUser({ coarena: KEYS.coarena });
    const run = await turn({ userId: uid, entry: freeEntry('coarena') });
    restore();
    const said = run.error?.message || '';
    check('CoArena\'s day used (its quota code): "after 00:00 UTC", with the moment shown in local time', said === `CoArena: today's free allowance is used. It comes back after 00:00 UTC, ${iso('00:00Z')}.` && run.error?.code === 'rate_limited', said);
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
    // A minute's 429 whose words happen to say "daily" or "today" is still a minute's.
    const wordy = classify(Object.assign(new Error('x'), { status: 429, error: { code: 'rate_limit_exceeded', message: 'Too many requests today, try again in a minute' }, headers: new Headers({ 'x-ratelimit-limit-requests': '10', 'x-ratelimit-remaining-requests': '0', 'retry-after': '20' }) }), 'coarena');
    check('  a minute\'s 429 is never read as a spent day, whatever its message says', wordy.kind === 'RATE_LIMITED' && wordy.retryAfterMs === 20_000 && !wordy.resetsAt, JSON.stringify(wordy));
  }

  // CoArena's model_off: a model it has turned off, said plainly, so the turn can move on.
  {
    const fake = fakeOpenAI({ base: BASE.coarena, turns: [refusal(400, { error: { code: 'model_off', type: 'invalid_request_error', message: `${VENDOR}: glm-5-3-flash is off` } }), { text: 'Fine.' }] });
    const restore = serve([fake]);
    const uid = await newUser({ coarena: KEYS.coarena });
    const run = await turn({ userId: uid, entry: freeEntry('coarena', 'glm-5-3-flash') });
    const firstAsked = fake.chats().length;
    const again = await turn({ userId: uid, entry: freeEntry('coarena') });
    restore();
    const said = run.error?.message || '';
    check('CoArena\'s model_off: this model is unavailable, marked so the turn can move to the free fallback', said === 'This model is not available on CoArena right now. Pick another model.' && run.error?.upstream === true && run.error?.code === 'model_off' && firstAsked === 1, `${said} (${firstAsked} requests)`);
    check('  in Vietnamese, and none of its words', translateMessage(said, 'vi') === 'Model này hiện không dùng được trên CoArena. Hãy chọn model khác.' && noVendor(said), translateMessage(said, 'vi'));
    const inTool = modelFailure(run.error).message;
    check('  inside a tool: unavailable, use another', inTool === 'This model is not available right now. Use another model.' && translateMessage(inTool, 'vi') === 'Model này hiện không dùng được. Hãy dùng model khác.', inTool);
    check('  and the key itself is left alone', !again.error && fake.chats().length === 2, again.error?.message);
  }

  // Runcrate overloaded, as measured: a 529, `overloaded_error`, Retry-After 2–3 s. Waited between tries, then said plainly.
  {
    const fake = fakeOpenAI({ base: BASE.runcrate, turns: [refusal(529, { error: { code: 'overloaded', type: 'overloaded_error', message: `${VENDOR}: overloaded` } }, { 'retry-after': '3' })] });
    const restore = serve([fake]);
    const uid = await newUser({ runcrate: KEYS.runcrate });
    const run = await turn({ userId: uid, entry: freeEntry('runcrate') });
    restore();
    const said = run.error?.message || '';
    check('Runcrate overloaded: "busy, try again shortly", marked so the turn may move model', said === 'Runcrate is busy right now. Try again shortly.' && run.error?.upstream === true && run.error?.code === 'overloaded', said);
    check('  its Retry-After was the pause between tries', run.waits.length === 2 && run.waits.every((ms) => ms === 3_000), run.waits.join(','));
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

section('refusals of what is not the key: the model, the account, a long prompt, a paused tier — said, and the key kept');
{
  const refusal = (status, body, headers) => ({ refuse: { status, body, headers } });
  const noVendor = (text) => !String(text).includes(VENDOR);

  // Important 2: a paid model refused on a free account. The key is not dead for free models.
  for (const [id, code, paid] of [['runcrate', 'insufficient_credits', 'DeepSeek-V4.1'], ['coarena', 'payment_required', 'kimi-k3']]) {
    const fake = fakeOpenAI({ base: BASE[id], turns: [refusal(402, { error: { code, message: `${VENDOR}: add credit` } }), { text: 'Free answer.' }] });
    const restore = serve([fake]);
    const uid = await newUser({ [id]: KEYS[id] });
    const paidTurn = await turn({ userId: uid, entry: { ...freeEntry(id, paid), price: { in: 0.6, out: 2.5 }, tags: [] } });
    const freeTurn = await turn({ userId: uid, entry: freeEntry(id) });
    restore();
    const said = paidTurn.error?.message || '';
    check(`${id}: a 402 on a paid model (${code}) says so plainly, in both languages`, said === `This model is not free on ${LABEL[id]}: pick one of its free models, or add credit there.` && translateMessage(said, 'vi') === `Model này không miễn phí trên ${LABEL[id]}: hãy chọn một model miễn phí của họ, hoặc nạp credit ở đó.` && noVendor(said), said);
    check(`${id}:   and the same key answers a free model straight after — no rest, no dead key`, !freeTurn.error && freeTurn.text === 'Free answer.' && fake.chats().length === 2, freeTurn.error?.message);
    check(`${id}:   inside a tool, without its name`, modelFailure(paidTurn.error).message === "This model is not free on the user's key. Use a free model, or tell the user it needs credit.");
  }
  const openrouter402 = classify(Object.assign(new Error('Insufficient credits'), { status: 402, error: { message: 'Insufficient credits' } }), 'openrouter');
  check('OpenRouter\'s 402 with no cause named: its paid models are done, not the key', openrouter402.kind === 'UNPAID', JSON.stringify(openrouter402));

  // What the account must do, said with what to do.
  const accountCases = [
    ['runcrate', 402, 'free_tier_card_required', /GitHub account at least 30 days old, or a card on file/],
    ['runcrate', 402, 'github_link_required', /need a GitHub account linked to yours/],
    ['coarena', 403, 'model_api_terms_required', /needs its API terms accepted before this key works/],
  ];
  for (const [id, status, code, words] of accountCases) {
    const fake = fakeOpenAI({ base: BASE[id], turns: [refusal(status, { error: { code, message: `${VENDOR}: ${code}` } })] });
    const restore = serve([fake]);
    const run = await turn({ userId: await newUser({ [id]: KEYS[id] }), entry: freeEntry(id) });
    restore();
    const said = run.error?.message || '';
    check(`${id}: ${code} says what to do on ${LABEL[id]}, in both languages`, words.test(said) && translateMessage(said, 'vi') !== said && noVendor(said), said);
  }

  // The deployment's account refused for free models: marked, logged once, and not offered again.
  process.env.RUNCRATE_API_KEY = `rc_live_${'Mk2nB5vC8x'.repeat(6)}Mk2n`;
  const card = fakeOpenAI({ base: BASE.runcrate, turns: [refusal(402, { error: { code: 'free_tier_card_required', message: VENDOR } })] });
  const restoreCard = serve([card]);
  try {
    const told = await turn({ userId: await rider(), entry: freeEntry('runcrate') });
    const next = await turn({ userId: await rider(), entry: freeEntry('runcrate') });
    check('the deployment key refused for free models (card required) is not asked again, by any account, and both say what a person can do', card.chats().length === 1 && [told, next].every((run) => run.error?.message === 'The shared key for Runcrate cannot answer this. Add your own key in Settings → Providers, or pick another model.') && noVendor(next.error?.message), `${card.chats().length} ${next.error?.message}`);
    const refusedSetting = await store.getSetting('deployment_key_refused');
    check('  kept against a hash of the key, never the key', refusedSetting?.runcrate?.reason === 'free_tier_card_required' && !JSON.stringify(refusedSetting).includes(process.env.RUNCRATE_API_KEY), JSON.stringify(refusedSetting));

    // Task 2b, item 1: the owner may fix the account (a card, GitHub) without changing the key.
    const tiers = await import('../server/freeTier.js');
    const until = Date.parse(refusedSetting?.runcrate?.until ?? '');
    check('  the refusal lasts a day, not the life of the key', Number.isFinite(until) && Math.abs(until - (Date.parse(refusedSetting.runcrate.at) + 24 * 3_600_000)) < 1_000, JSON.stringify(refusedSetting?.runcrate));
    const listed = (await tiers.deploymentRefusals?.()) || [];
    check('  the administrators can read it: which provider, why in plain words, when, until when — no key', listed.length === 1 && listed[0].provider === 'runcrate' && listed[0].why === 'card' && listed[0].until === refusedSetting?.runcrate?.until && !JSON.stringify(listed).includes(process.env.RUNCRATE_API_KEY), JSON.stringify(listed));
    // Review I-6: the refusal is of that key's account. Another key is another account, asked at once.
    const refusedKey = process.env.RUNCRATE_API_KEY;
    process.env.RUNCRATE_API_KEY = `rc_live_${'Nw8kE7yV6b'.repeat(6)}Nw8k`;
    card.queue({ text: 'Another account.' });
    const replaced = await turn({ userId: await rider(), entry: freeEntry('runcrate') });
    check('  a replaced deployment key is asked at once, and nobody is told it is refused', !replaced.error && replaced.text === 'Another account.' && card.chats().length === 2 && !(await tiers.deploymentRefusals()).length, replaced.error?.message);
    process.env.RUNCRATE_API_KEY = refusedKey;
    card.seen.length = 1;
    // A day later: as if it had been written then.
    await store.setSetting('deployment_key_refused', { ...refusedSetting, runcrate: { ...refusedSetting.runcrate, at: new Date(Date.now() - 25 * 3_600_000).toISOString(), until: new Date(Date.now() - 3_600_000).toISOString() } });
    card.queue({ text: 'Free again.' });
    const dayLater = await turn({ userId: await rider(), entry: freeEntry('runcrate') });
    check('  a day later the deployment key is asked again', !dayLater.error && dayLater.text === 'Free again.' && card.chats().length === 2, dayLater.error?.message);
    // Refused again, then "check again now": asked again at once.
    card.queue(refusal(402, { error: { code: 'github_link_required', message: VENDOR } }), { text: 'Linked now.' });
    await turn({ userId: await rider(), entry: freeEntry('runcrate') });
    const again = await store.getSetting('deployment_key_refused');
    check('  refused again: marked again, with the new reason', again?.runcrate?.reason === 'github_link_required' && Date.parse(again.runcrate.until) > Date.now(), JSON.stringify(again?.runcrate));
    await tiers.clearKeyRefused?.('runcrate');
    const cleared = await turn({ userId: await rider(), entry: freeEntry('runcrate') });
    check('  and "check again now" lets the next turn ask at once', !cleared.error && cleared.text === 'Linked now.' && card.chats().length === 4 && !(await tiers.deploymentRefusals?.())?.length, `${card.chats().length} ${cleared.error?.message}`);
  } finally {
    restoreCard();
    delete process.env.RUNCRATE_API_KEY;
  }

  // Task 2b, item 1: a person's own key refused for its account is remembered for a day, so each
  // turn does not spend a failed request finding out again — and said in the same plain words.
  {
    const { getApiKeys, setKeyMeta } = await import('../server/settings.js');
    const fake = fakeOpenAI({ base: BASE.runcrate, turns: [refusal(402, { error: { code: 'free_tier_card_required', message: VENDOR } })] });
    const restore = serve([fake]);
    try {
      const uid = await newUser({ runcrate: KEYS.runcrate });
      const first = await turn({ userId: uid, entry: freeEntry('runcrate') });
      const second = await turn({ userId: uid, entry: freeEntry('runcrate') });
      check('an own key refused for a card is not asked again on the next turn, and says the same', fake.chats().length === 1 && second.error?.message?.startsWith(first.error?.message) && /a card on file/.test(second.error?.message || '') && second.error?.code === first.error?.code, `${fake.chats().length} ${second.error?.message}`);
      // Remembered, so somebody who has just added the card is told when it is asked again, and how to have it asked now.
      const when = /Ephapse asks again after (\S+Z), or as soon as this key is removed and added again in Settings → Providers\.$/.exec(second.error?.message || '')?.[1];
      check('  and says when it is asked again, and how to have it asked now — in both languages', Math.abs(Date.parse(when) - (Date.now() + 24 * 3_600_000)) < 60_000 && /Ephapse sẽ hỏi lại sau \S+Z/.test(translateMessage(second.error?.message || '', 'vi')) && !/card on file/.test(translateMessage(second.error?.message || '', 'vi')), translateMessage(second.error?.message || '', 'vi'));
      fake.queue({ text: 'Paid answer.' });
      const paid = await turn({ userId: uid, entry: { ...freeEntry('runcrate', 'DeepSeek-V4.1'), price: { in: 0.5, out: 2 }, tags: [] } });
      check('  while the same key still answers a paid model: the refusal was of its free models', !paid.error && fake.chats().length === 2, paid.error?.message);
      // A day on: the stored refusal has run out, and the key is asked again.
      await setKeyMeta(uid, 'runcrate', KEYS.runcrate, { refused: { why: 'card', until: new Date(Date.now() - 1_000).toISOString() } });
      fake.queue({ text: 'Card added.' });
      const later = await turn({ userId: uid, entry: freeEntry('runcrate') });
      check('  a day later it is asked again', !later.error && later.text === 'Card added.' && fake.chats().length === 3, later.error?.message);
      check('  and the key is still among the account\'s keys throughout', (await getApiKeys(uid, 'runcrate', { includeResting: true })).length === 1);
    } finally {
      restore();
    }
    // CoArena's terms refuse the whole key, whatever the model: remembered for every model.
    const terms = fakeOpenAI({ base: BASE.coarena, turns: [refusal(403, { error: { code: 'model_api_terms_required', message: VENDOR } })] });
    const restoreTerms = serve([terms]);
    try {
      const uid = await newUser({ coarena: KEYS.coarena });
      await turn({ userId: uid, entry: freeEntry('coarena') });
      const paid = await turn({ userId: uid, entry: { ...freeEntry('coarena', 'kimi-k3'), price: { in: 0.6, out: 2.5 }, tags: [] } });
      check('an own CoArena key refused for its terms is not asked again, for any model', terms.chats().length === 1 && /API terms accepted/.test(paid.error?.message || ''), `${terms.chats().length} ${paid.error?.message}`);
    } finally {
      restoreTerms();
    }
  }

  // A prompt too long for free, and a free tier paused: another model, said so.
  {
    const fake = fakeOpenAI({ base: BASE.runcrate, turns: [refusal(413, { error: { code: 'free_prompt_too_large', message: VENDOR } }), { text: 'Shorter now.' }] });
    const restore = serve([fake]);
    const uid = await newUser({ runcrate: KEYS.runcrate });
    const run = await turn({ userId: uid, entry: freeEntry('runcrate') });
    const after = await turn({ userId: uid, entry: freeEntry('runcrate') });
    restore();
    check('Runcrate free_prompt_too_large: shorten it or pick another model, marked so the turn may move', run.error?.message === "Runcrate's free models do not take a conversation this long. Shorten it, start a new one, or pick another model." && run.error?.upstream === true, run.error?.message);
    check('  and the key is not dead', !after.error && fake.chats().length === 2, after.error?.message);
  }
  {
    const fake = fakeOpenAI({ base: BASE.runcrate, turns: [refusal(503, { error: { code: 'free_tier_paused', message: VENDOR } })] });
    const restore = serve([fake]);
    const run = await turn({ userId: await newUser({ runcrate: KEYS.runcrate }), entry: freeEntry('runcrate') });
    restore();
    check('Runcrate free_tier_paused: its free models are unavailable for now, asked once', run.error?.message === 'Runcrate has paused its free models for now. Pick another model.' && run.error?.upstream === true && fake.chats().length === 1 && translateMessage(run.error.message, 'vi') === 'Runcrate đang tạm dừng các model miễn phí. Hãy chọn model khác.', `${run.error?.message} (${fake.chats().length})`);
  }

  // A model off on one key's account and on for another's: the next key is asked before it is said to be off.
  {
    const { addApiKey } = await import('../server/settings.js');
    const second = `coa_${'Sd5fG6hJ7k'.repeat(3)}Sd`;
    const fake = fakeOpenAI({ base: BASE.coarena, turns: [refusal(400, { error: { code: 'model_off', message: VENDOR } }), { text: 'On for this one.' }] });
    const restore = serve([fake]);
    const uid = await newUser({ coarena: KEYS.coarena });
    await addApiKey(uid, 'coarena', second);
    const run = await turn({ userId: uid, entry: freeEntry('coarena', 'kimi-k3') });
    fake.queue(refusal(400, { error: { code: 'model_off', message: VENDOR } }));
    const bothOff = await turn({ userId: uid, entry: freeEntry('coarena', 'glm-5-3-flash') });
    restore();
    check('a model off on one of a person\'s keys is asked for on the next', !run.error && run.text === 'On for this one.' && fake.chats()[0].headers.get('authorization') !== fake.chats()[1].headers.get('authorization'), run.error?.message);
    check('  and off on them all is said as before, each asked once', bothOff.error?.code === 'model_off' && bothOff.error?.upstream === true && fake.chats().length === 4, `${bothOff.error?.message} ${fake.chats().length}`);
    // N-7: never on the deployment's key, which is everyone's day: one that is off on a person's own is said at once.
    process.env.COARENA_API_KEY = `coa_${'Nq8wE5rT1y'.repeat(3)}Nq`;
    const shared = `Bearer ${process.env.COARENA_API_KEY}`;
    const lone = fakeOpenAI({ base: BASE.coarena, turns: [refusal(400, { error: { code: 'model_off', message: VENDOR } }), { text: 'From everyone\'s key.' }] });
    const restoreLone = serve([lone]);
    const alone = await turn({ userId: await rider({ coarena: KEYS.coarena }), entry: freeEntry('coarena', 'kimi-k3') });
    restoreLone();
    check('  nor is the deployment\'s key asked for one that is off on a person\'s own: said at once', alone.error?.code === 'model_off' && lone.chats().length === 1 && lone.chats().every((one) => one.headers.get('authorization') !== shared) && !alone.events.some((e) => e.type === 'notice'), `${lone.chats().length} ${alone.error?.message}`);
    const several = fakeOpenAI({ base: BASE.coarena, turns: [refusal(400, { error: { code: 'model_off', message: VENDOR } }), refusal(400, { error: { code: 'model_off', message: VENDOR } }), { text: 'From everyone\'s key.' }] });
    const restoreSeveral = serve([several]);
    const many = await rider({ coarena: KEYS.coarena });
    await addApiKey(many, 'coarena', second);
    const none = await turn({ userId: many, entry: freeEntry('coarena', 'kimi-k3') });
    restoreSeveral();
    check('  nor after the last of several of their own', none.error?.code === 'model_off' && several.chats().length === 2 && several.chats().every((one) => one.headers.get('authorization') !== shared), `${several.chats().length} ${none.error?.message}`);
    delete process.env.COARENA_API_KEY;
  }

  // The model off on one key and the next only held back: the limit is what is waited for, or said. It was "not
  // available on CoArena", and nothing waited (review round 2).
  {
    const { addApiKey, markKeyLimited, setKeyMeta } = await import('../server/settings.js');
    const second = `coa_${'Sd5fG6hJ7k'.repeat(3)}Sd`;
    const off = refusal(400, { error: { code: 'model_off', message: VENDOR } });
    const limited = (seconds) => refusal(429, { error: { message: `${VENDOR}: 30 requests per minute` } }, { 'retry-after': String(seconds) });
    const pair = async (turns, prepare = async () => {}) => {
      const fake = fakeOpenAI({ base: BASE.coarena, turns });
      const restore = serve([fake]);
      const uid = await newUser({ coarena: KEYS.coarena });
      await addApiKey(uid, 'coarena', second);
      await prepare(uid);
      const run = await turn({ userId: uid, entry: freeEntry('coarena', 'kimi-k3') });
      restore();
      return { ...run, asked: fake.chats().length, keys: fake.chats().map((one) => (one.headers.get('authorization') === `Bearer ${second}` ? 2 : 1)).join(), uid, notices: run.events.filter((e) => e.type === 'notice').map((e) => e.text) };
    };
    const waited = await pair([off, limited(20), { text: 'On for this one.' }]);
    check('off on key 1 and key 2 limited for 20 s: waited for, and answered', !waited.error && waited.text === 'On for this one.' && waited.waits.length === 1 && waited.waits[0] > 15_000 && waited.waits[0] <= 20_000 && waited.keys === '1,2,2', `${waited.error?.message} ${waited.waits.join()} ${waited.keys}`);
    check('  with the wait said as what it is', waited.notices.some((text) => /^CoArena: this model is turned off on one key, and your others are rate limited\. Waiting \d+s\.$/.test(text) && translateMessage(text, 'vi') !== text), waited.notices.join(' | '));
    // Waited for, and limited again: still the limit, and not a model that is gone (round 3).
    for (const [again, wait] of [[20, 20_000], [600, 600_000]]) {
      const twice = await pair([off, limited(20), limited(again)]);
      const back = Date.parse(/until (\S+Z)\.$/.exec(twice.error?.message || '')?.[1]);
      check(`  limited again for ${again} s after the wait: until when, and nothing that moves the turn to another model`, twice.error?.code === 'rate_limited' && !twice.error.upstream && Math.abs(back - Date.now() - wait) < 5_000 && twice.keys === '1,2,2' && twice.waits.length === 1, `${twice.error?.message} ${twice.keys}`);
    }
    const long = await pair([off, limited(600)]);
    const until = /until (\S+Z)\.$/.exec(long.error?.message || '')?.[1];
    check('  for longer than a request waits: when it lifts is what is said, not that the model is gone', long.error?.code === 'rate_limited' && new RegExp('^CoArena: this model is turned off on one key, and your others are rate limited until ').test(long.error.message) && Math.abs(Date.parse(until) - Date.now() - 600_000) < 5_000 && long.keys === '1,2', `${long.error?.message} ${long.keys}`);
    check('    in Vietnamese', /^CoArena: model này đang tắt trên một khoá, các khoá còn lại của bạn đang bị giới hạn cho tới \S+Z\.$/.test(translateMessage(long.error?.message || '', 'vi')), translateMessage(long.error?.message || '', 'vi'));
    check('    and inside a tool without its name', !/CoArena|key/i.test(modelFailure(long.error).message), modelFailure(long.error).message);
    const rested = await pair([off, { text: 'On for this one.' }], async (uid) => markKeyLimited(uid, 'coarena', 1, Date.now() + 20_000, { free: true }));
    check('  and so when it was resting already', !rested.error && rested.text === 'On for this one.' && rested.waits.length === 1 && rested.keys === '1,2', `${rested.error?.message} ${rested.keys}`);
    const spentDay = await pair([off, refusal(429, { error: { code: 'insufficient_quota', type: 'rate_limit_error', message: VENDOR } }, { 'retry-after': '3600', 'x-should-retry': 'false' })]);
    check('off on key 1 and key 2\'s day spent: the day is what is said', /^CoArena: today's free allowance is used\./.test(spentDay.error?.message || '') && spentDay.error.code === 'rate_limited', spentDay.error?.message);
    const keptDay = await pair([off], async (uid) => setKeyMeta(uid, 'coarena', second, { freeUntil: new Date(Date.now() + 3_600_000).toISOString() }));
    check('  and so when it was kept as spent by an earlier turn', /^CoArena: today's free allowance is used\./.test(keptDay.error?.message || '') && keptDay.asked === 1, `${keptDay.error?.message} ${keptDay.asked}`);
    const dead = await pair([off, refusal(401, { error: { code: 'invalid_api_key', message: VENDOR } })]);
    check('off on key 1 and key 2 refused for good: the model is what is said', dead.error?.code === 'model_off' && dead.error.upstream === true && dead.waits.length === 0, dead.error?.message);
    const stumbled = await pair([off, refusal(502, { error: { message: VENDOR } })]);
    check('  and key 2 that could not reach it: that, which another try may mend', stumbled.error?.upstream === true && stumbled.error.code !== 'model_off', `${stumbled.error?.code} ${stumbled.error?.message}`);
  }

  // CoArena's expired key: said as expired.
  {
    const fake = fakeOpenAI({ base: BASE.coarena, turns: [refusal(401, { error: { code: 'api_key_expired', message: VENDOR } })] });
    const restore = serve([fake]);
    const run = await turn({ userId: await newUser({ coarena: KEYS.coarena }), entry: freeEntry('coarena') });
    restore();
    check('CoArena api_key_expired: your key has expired — make a new one', run.error?.message === 'CoArena: your key has expired. Make a new one on CoArena, and add it in Settings → Providers.' && /hết hạn/.test(translateMessage(run.error?.message || '', 'vi')), run.error?.message);
  }

  // A request it cannot take as asked: not retried on every key.
  const fatal = classify(Object.assign(new Error('x'), { status: 400, error: { code: 'unsupported_parameter', message: 'reasoning_effort' } }), 'coarena');
  check('CoArena unsupported_parameter is fatal, with its code kept for the log', fatal.kind === 'FATAL' && fatal.code === 'unsupported_parameter', JSON.stringify(fatal));
  // CoArena's busy codes: try again shortly.
  check('CoArena\'s 503 and 502 codes are the provider being busy', ['model_unavailable', 'upstream_capacity', 'server_busy', 'server_draining', 'quota_unavailable', 'upstream_error', 'upstream_timeout'].every((code) => classify(Object.assign(new Error('x'), { status: 503, error: { code } }), 'coarena').overloaded === true));
  // A resets_at far off is clamped: it becomes a person's freeUntil, so never more than 8 days ahead (review m4).
  const farOff = classify(Object.assign(new Error('x'), { status: 429, error: { code: 'free_allowance_used', free_tier: { resets_at: new Date(Date.now() + 30 * 86_400_000).toISOString() } } }), 'runcrate');
  check('Runcrate\'s resets_at a month off is held to 8 days at most', farOff.kind === 'RATE_LIMITED' && farOff.until <= Date.now() + 8 * 86_400_000 && farOff.until > Date.now() + 7.9 * 86_400_000, JSON.stringify(farOff));
  // Runcrate's own wait, to the millisecond, before its seconds.
  const precise = classify(Object.assign(new Error('x'), { status: 529, error: { code: 'overloaded', type: 'overloaded_error' }, headers: new Headers({ 'retry-after': '5', 'retry-after-ms': '4800', 'x-should-retry': 'true' }) }), 'runcrate');
  check('Runcrate\'s retry-after-ms is preferred to its retry-after', precise.kind === 'UPSTREAM' && precise.retryAfterMs === 4_800, JSON.stringify(precise));
  // OpenAI's codes are its own: a provider with an adapter of its own is not read with the table's words.
  const openaiQuota = classify(Object.assign(new Error('You exceeded your current quota'), { status: 429, error: { code: 'insufficient_quota' } }), 'openai');
  check('OpenAI\'s insufficient_quota is not read as CoArena\'s spent day', openaiQuota.kind === 'RATE_LIMITED' && !openaiQuota.resetsAt, JSON.stringify(openaiQuota));
  // Review m2: even a code only a table provider uses is not read off a first-party provider's error.
  const openaiOff = classify(Object.assign(new Error('400 model_off'), { status: 400, error: { code: 'model_off', message: 'off' } }), 'openai');
  check('  nor a first-party error that happens to carry model_off: the table\'s words are the table\'s', openaiOff.kind === 'FATAL', JSON.stringify(openaiOff));
}

section('Runcrate\'s abuse guard: a key told its week is spent is not asked again, by any instance');
{
  const { clearKeyRest } = await import('../server/settings.js');
  const resetsAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const fake = fakeOpenAI({ base: BASE.runcrate, turns: [{ refuse: { status: 429, body: { error: { code: 'free_allowance_used', message: VENDOR, free_tier: { resets_at: resetsAt, upgrade: 'https://runcrate.ai/billing' } } } } }] });
  const restore = serve([fake]);
  try {
    const uid = await newUser({ runcrate: KEYS.runcrate });
    const first = await turn({ userId: uid, entry: freeEntry('runcrate') });
    // Three days ahead is not a Monday's midnight: the instant alone, not "next Monday" (review m4).
    check('the week comes back when its refusal says (free_tier.resets_at), said as that instant', first.error?.message === `Runcrate: this week's free allowance is used. It comes back ${new Date(Date.parse(resetsAt)).toISOString()}.`, first.error?.message);
    check('  in Vietnamese', translateMessage(first.error?.message || '', 'vi') === `Runcrate: hạn mức miễn phí của tuần này đã dùng hết. Hạn mức có lại lúc ${new Date(Date.parse(resetsAt)).toISOString()}.`, translateMessage(first.error?.message || '', 'vi'));
    // Task 2b: tagged a Monday reset only when it is one, so the model is not told "next Monday" either.
    const inTool = modelFailure(first.error).message;
    check('  not tagged a Monday reset, so inside a tool it says no day', first.error?.resetsAt !== 'monday' && !/Monday/.test(inTool) && /free allowance for the week is used/.test(inTool) && !/Runcrate/.test(inTool), `${first.error?.resetsAt} | ${inTool}`);
    check('    in Vietnamese too, with no day', translateMessage(inTool, 'vi') !== inTool && !/thứ Hai/.test(translateMessage(inTool, 'vi')), translateMessage(inTool, 'vi'));
    check('    and a tool behind it reads it as spent, not busy', /allowance for this period is used/.test((await import('../server/tools/plainFailure.js')).plainFailure(first.error, { what: 'read it', tool: 'test' }).message));
    // Another instance: nothing in memory, only what is kept beside the key.
    clearKeyRest(uid, 'runcrate');
    const elsewhere = await turn({ userId: uid, entry: freeEntry('runcrate') });
    check('  another instance does not ask it again, and says the same', fake.chats().length === 1 && /this week's free allowance is used/.test(elsewhere.error?.message || ''), `${fake.chats().length} ${elsewhere.error?.message}`);
    fake.queue({ text: 'Paid answer.' });
    const paid = await turn({ userId: uid, entry: { ...freeEntry('runcrate', 'DeepSeek-V4.1'), price: { in: 0.5, out: 2 }, tags: [] } });
    check('  while a paid model on the same key is still asked', !paid.error && fake.chats().length === 2, paid.error?.message);
  } finally {
    restore();
  }
}

section('what reaches each provider: Runcrate keeps no log, CoArena\'s answering model is the one recorded, and its levels are its own');
{
  const fakes = { runcrate: fakeOpenAI({ base: BASE.runcrate }), coarena: fakeOpenAI({ base: BASE.coarena, turns: [{ text: 'A cheaper model answered.', model: 'gpt-6-luna-lite' }] }) };
  const restore = serve(Object.values(fakes));
  try {
    await turn({ userId: await newUser({ runcrate: KEYS.runcrate }), entry: freeEntry('runcrate') });
    check('every Runcrate request says X-Runcrate-Log: off', fakes.runcrate.chats().length === 1 && fakes.runcrate.chats().every((r) => r.headers.get('x-runcrate-log') === 'off'));
    const swapped = await turn({ userId: await newUser({ coarena: KEYS.coarena }), entry: freeEntry('coarena', 'gpt-6-luna') });
    check('CoArena answering with a cheaper model: the model that answered is what the turn records', swapped.done?.answeredBy?.model === 'gpt-6-luna-lite' && swapped.done.answeredBy.how === 'other' && fakes.coarena.chats()[0]?.body?.model === 'gpt-6-luna', JSON.stringify(swapped.done?.answeredBy));
    check('  and no CoArena request goes without a max_tokens', fakes.coarena.chats().every((r) => Number(r.body?.max_tokens) > 0), JSON.stringify(fakes.coarena.chats().map((r) => r.body?.max_tokens)));

    // Task 2b, item 2: CoArena holds, and bills a call that stops early for, its whole max_tokens.
    // A row as its list gives one resolves to a 200,000 window and 32,000 out (catalog.js).
    const row = { ...freeEntry('coarena', 'gemini-3-8-flash'), context: 200_000, maxOutput: 32_000 };
    fakes.coarena.queue({ text: 'Short.' });
    await turn({ userId: await newUser({ coarena: KEYS.coarena }), entry: row });
    check('a CoArena request asks for 8,192 out, its own documented default — not 32,000', fakes.coarena.chats().at(-1)?.body?.max_tokens === 8_192, JSON.stringify(fakes.coarena.chats().at(-1)?.body?.max_tokens));
    const events = [];
    for await (const event of streamCompletion({ userId: await newUser({ coarena: KEYS.coarena }), entry: row, system: 'Be brief.', messages: [{ role: 'user', text: 'Write it all.' }], privacy: 'standard', maskPersonal: false, effort: 'medium', longOutput: true, sleep: async () => {} })) events.push(event);
    check('  a turn that needs a long output (a tool call cut off) may ask for the model\'s whole budget', fakes.coarena.chats().at(-1)?.body?.max_tokens === 32_000, JSON.stringify(fakes.coarena.chats().at(-1)?.body?.max_tokens));
  } finally {
    restore();
  }
  {
    const { outputBudget } = await import('../server/providers/index.js');
    const row = (provider) => ({ provider, context: 200_000, maxOutput: 32_000 });
    check('the rule is the entry\'s: CoArena 8,192 and Runcrate 32,768 unless the turn needs more; OpenRouter as before', registry.providerEntry('coarena')?.usualMaxTokens === 8_192 && registry.providerEntry('runcrate')?.usualMaxTokens === 32_768 && outputBudget(row('coarena')) === 8_192 && outputBudget(row('coarena'), 0, { long: true }) === 32_000 && outputBudget(row('openrouter')) === 32_000 && outputBudget(row('runcrate')) === 32_000, JSON.stringify([outputBudget(row('coarena')), outputBudget(row('coarena'), 0, { long: true }), outputBudget(row('openrouter'))]));
    check('  a smaller cap of the model\'s own, or of its window, still wins', outputBudget({ provider: 'coarena', context: 200_000, maxOutput: 4_000 }) === 4_000 && outputBudget({ provider: 'coarena', context: 6_000, maxOutput: 32_000 }, 1_000) <= 4_976 && outputBudget({ provider: 'openrouter', context: 6_000, maxOutput: 32_000 }, 1_000) <= 4_976);
    // Measured 2026-12-03 (Runcrate, owner's key): free capacity sizes a request by prompt plus max_tokens, and its list gives max_output_length = the whole window (1,048,576).
    const whole = { provider: 'runcrate', context: 1_048_576, maxOutput: 1_048_576 };
    check('a reply never reserves the whole window: Runcrate\'s 1,048,576 asks 32,768 for 30,032 prompt tokens, 131,072 when long', outputBudget(whole, 30_032) === 32_768 && outputBudget(whole, 30_032, { long: true }) === 131_072, JSON.stringify([outputBudget(whole, 30_032), outputBudget(whole, 30_032, { long: true })]));
    check('  an OpenRouter row listing 235,929 of 262,144 asks 131,072, not 235,929', outputBudget({ provider: 'openrouter', context: 262_144, maxOutput: 235_929 }) === 131_072, String(outputBudget({ provider: 'openrouter', context: 262_144, maxOutput: 235_929 })));
    check('  a row that states no window but a huge output is held to it too', outputBudget({ provider: 'openrouter', maxOutput: 1_000_000 }) === 131_072);
    const source = fs.readFileSync(new URL('../server/providers/index.js', import.meta.url), 'utf8');
    check('  and shared code names no provider for it', !/coarena/i.test(source.slice(source.indexOf('export function outputBudget'), source.indexOf('export function estimatePromptTokens'))));
  }
  const { reasoningParams } = await import('../server/providers/openaiCompatible.js');
  const deepseek = { reasoning: true, efforts: 'high,max' };
  check('CoArena is asked only for a level the model lists: medium becomes high on DeepSeek, low stays low on Gemini', same(reasoningParams({ router: 'coarena', model: 'deepseek-v4-1-flash-1017', entry: deepseek, effort: 'medium' }), { reasoning_effort: 'high' }) && same(reasoningParams({ router: 'coarena', model: 'gemini-3-8-flash', entry: { reasoning: true, efforts: 'low,medium,high,max' }, effort: 'low' }), { reasoning_effort: 'low' }), JSON.stringify(reasoningParams({ router: 'coarena', model: 'deepseek-v4-1-flash-1017', entry: deepseek, effort: 'medium' })));
}

section('keys: each shape recognised, a key pasted in the wrong box moved to its own, and checked where it can be');
{
  const intake = await import('../server/keyIntake.js');
  const { looksLikeKey, looksWhole } = await import('../public/js/key-shapes.js');
  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJuZXctcHJvdmlkZXJzLXN1aXRlIn0.c2lnbmF0dXJlLXBsYWNlaG9sZGVy';
  const otherRuncrate = `rc_live_${'Zy8xW5vU2t'.repeat(6)}Zy8x`;
  check('a Runcrate key is Runcrate\'s and a CoArena key CoArena\'s, by the shapes measured', intake.recognise(KEYS.runcrate)?.id === 'runcrate' && intake.recognise(KEYS.coarena)?.id === 'coarena');
  check('  a JWT, or rc_live_ with too short a tail, is neither', intake.recognise(JWT) === null && intake.recognise('rc_live_abcdef0123456789') === null && intake.recognise('coa_short') === null);
  check('  and the guide sees each as a key, whole', looksWhole(KEYS.runcrate) && looksWhole(KEYS.coarena) && looksLikeKey(KEYS.coarena));
  const asked = [];
  const answer = (routes) => async (url, init) => {
    asked.push(`${url} ${init?.headers?.Authorization || ''}`);
    const [status, body] = routes[String(url)] || [404, {}];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  // What each key-scoped address answered on 2026-11-23, cut down.
  // Runcrate's as it answered on 2026-11-24, nulls and all; and one with a limit of its own.
  const RUNCRATE_KEY = [200, { data: { label: 'ephapse', usage: 0, limit: null, limit_remaining: null, is_provisioning_key: false, is_free_tier: false, rate_limit: { requests: null, interval: '1m' } }, credits: { balance: 0, currency: 'USD' } }];
  const RUNCRATE_LIMITED = { data: { label: 'ephapse', usage: 0.01, limit: 5, limit_remaining: 4.99, is_provisioning_key: false, is_free_tier: false, rate_limit: { requests: 20, interval: '1m' } }, credits: { balance: 2, currency: 'USD' } };
  const COARENA_KEY = [200, { data: { label: 'ephapse', is_free_tier: true, credits: null, limits: { requests_per_minute_key: 10, requests_per_minute_account: 10, requests_per_minute_model: 10, usd_per_day: 1, requests_per_day: null, concurrency: 2 }, usage_today: { requests: 6, cost_usd: 0.000085, used_usd: 0.000085, held_usd: 0, resets_at: 1764028800000, refused: { rate: 0, concurrency: 0, quota: 0, shared: 0 } }, switches: { api: 'on', models_off: ['glm-5-3-flash'] } } }];
  const REFUSED = [401, { error: { code: 'invalid_api_key', type: 'authentication_error', message: 'Invalid or revoked API key' } }];
  const uid = await newUser();
  const moved = await intake.intakeKey(uid, 'openrouter', KEYS.runcrate, { fetchImpl: answer({ [`${BASE.runcrate}/auth/key`]: RUNCRATE_KEY }) }).catch((err) => err);
  check('a Runcrate key in OpenRouter\'s box goes to Runcrate, checked at its /auth/key', moved?.id === 'runcrate' && moved?.moved === true && moved?.from === 'openrouter' && same(asked, [`${BASE.runcrate}/auth/key Bearer ${KEYS.runcrate}`]), moved?.message || asked.join(' | '));
  asked.length = 0;
  const toCoarena = await intake.intakeKey(await newUser(), 'google', KEYS.coarena, { fetchImpl: answer({ [`${BASE.coarena}/key`]: COARENA_KEY }) }).catch((err) => err);
  check('a CoArena key in Google\'s box goes to CoArena, checked at its /key — never sent to its list, which answers any key', toCoarena?.id === 'coarena' && toCoarena?.moved === true && same(asked, [`${BASE.coarena}/key Bearer ${KEYS.coarena}`]), toCoarena?.message || asked.join(' | '));
  const backOut = await intake.intakeKey(uid, 'coarena', `sk-or-v1-${'a1'.repeat(32)}`, { fetchImpl: answer({ 'https://openrouter.ai/api/v1/key': [200, { data: { creator_user_id: 'someone' } }] }) }).catch((err) => err);
  check('  and an OpenRouter key in CoArena\'s box goes to OpenRouter', backOut?.id === 'openrouter' && backOut?.moved === true, backOut?.message || JSON.stringify(backOut));
  for (const [id, path] of [['runcrate', '/auth/key'], ['coarena', '/key']]) {
    const key = id === 'runcrate' ? otherRuncrate : `coa_${'Rv4wX7yZ0a'.repeat(3)}Rv`;
    const refused = await intake.intakeKey(uid, id, key, { fetchImpl: answer({ [`${BASE[id]}${path}`]: REFUSED }) }).then(() => 'kept', (err) => err.message);
    check(`${id}: a key it refuses at ${path} is refused now, in plain words`, refused === `${LABEL[id]} refused that key. Check that it was copied whole and has not been revoked.`, refused);
  }
  // What the key-scoped addresses say, read for the Usage page to come (Task 2b).
  const runcrateFigures = entry('runcrate')?.account?.read?.(RUNCRATE_KEY[1]);
  const coarenaFigures = entry('coarena')?.account?.read?.(COARENA_KEY[1]);
  check('Runcrate\'s /auth/key read as figures: what it states, its nulls as nulls, and never its free-tier flag', runcrateFigures?.perMinute === null && runcrateFigures?.limit === null && runcrateFigures?.used === 0 && runcrateFigures?.balance === 0 && !('freeTier' in (runcrateFigures || {})), JSON.stringify(runcrateFigures));
  const limited = entry('runcrate')?.account?.read?.(RUNCRATE_LIMITED);
  check('  and with a limit of its own, its numbers', limited?.perMinute === 20 && limited?.limit === 5 && limited?.left === 4.99 && limited?.balance === 2, JSON.stringify(limited));
  check('CoArena\'s /key read as figures: 10 a minute, 2 at once, $1 a day, what today used and when it resets, the models it has off', coarenaFigures?.perMinute === 10 && coarenaFigures?.concurrent === 2 && coarenaFigures?.usdPerDay === 1 && coarenaFigures?.usedUsd === 0.000085 && coarenaFigures?.resetsAt === 1764028800000 && same(coarenaFigures?.modelsOff, ['glm-5-3-flash']), JSON.stringify(coarenaFigures));
  const held = await providerStatus(uid);
  check('Settings sees the keys it kept, by provider', held.runcrate?.own && held.openrouter?.own);
}

section('a person\'s own key first, the deployment\'s kept under its ceiling');
{
  // Not within the last seconds of a minute: a ceiling counted by the minute must not turn mid-check.
  const steadyMinute = async () => {
    const into = Date.now() % 60_000;
    if (into > 55_000) await new Promise((resolve) => setTimeout(resolve, 60_000 - into + 50));
  };
  const coarenaDeploy = `coa_${'Dk4mN8pQ1r'.repeat(3)}Dk`;
  process.env.COARENA_API_KEY = coarenaDeploy;
  process.env.COARENA_FREE_MINUTE = '2';
  const fake = fakeOpenAI({ base: BASE.coarena, turns: [{ text: 'Hello.' }] });
  const restore = serve([fake]);
  try {
    await steadyMinute();
    const own = await rider({ coarena: KEYS.coarena });
    await turn({ userId: own, entry: freeEntry('coarena') });
    check('CoArena: an account with its own key uses it, not the deployment\'s', fake.chats()[0]?.headers.get('authorization') === `Bearer ${KEYS.coarena}`, fake.chats()[0]?.headers.get('authorization'));
    const none = await rider();
    const first = await turn({ userId: none, entry: freeEntry('coarena') });
    const second = await turn({ userId: none, entry: freeEntry('coarena') });
    const deployed = fake.chats().filter((r) => r.headers.get('authorization') === `Bearer ${coarenaDeploy}`);
    check('  an account with none uses the deployment\'s, under its minute\'s ceiling', !first.error && !second.error && deployed.length === 2, `${deployed.length} ${first.error?.message || second.error?.message || ''}`);
    const third = await turn({ userId: await rider(), entry: freeEntry('coarena') });
    const minute = new Date(Math.floor(Date.now() / 60_000 + 1) * 60_000).toISOString();
    check('  past it, nobody\'s turn asks CoArena: held until the minute turns', fake.chats().length === 3 && third.error?.message === `CoArena: every key is rate limited until ${minute}.` && third.error?.code === 'rate_limited', third.error?.message);
    check('  while an account\'s own key still answers', !(await turn({ userId: own, entry: freeEntry('coarena') })).error && fake.chats().length === 4);

    // The day's ceiling: the two above counted, so one more fits and the next does not.
    process.env.COARENA_FREE_MINUTE = '1000';
    process.env.COARENA_FREE_DAILY = '3';
    const fits = await turn({ userId: await rider(), entry: freeEntry('coarena') });
    const over = await turn({ userId: await rider(), entry: freeEntry('coarena') });
    check('CoArena\'s day: under its ceiling the deployment\'s key answers, past it the day is said spent', !fits.error && fake.chats().length === 5 && /^CoArena: today's free allowance is used\. It comes back after 00:00 UTC, /.test(over.error?.message || ''), over.error?.message);

    const paid = await turn({ userId: await rider(), entry: { ...freeEntry('coarena', 'kimi-k3'), price: { in: 0.6, out: 2.5 }, tags: [] } });
    check('  and the deployment\'s key never runs a paid model', /free models only/.test(paid.error?.message || '') && fake.chats().length === 5, paid.error?.message);
  } finally {
    restore();
    delete process.env.COARENA_API_KEY;
    delete process.env.COARENA_FREE_MINUTE;
    delete process.env.COARENA_FREE_DAILY;
  }

  // Runcrate's deployment key: own key first, and never a paid model.
  process.env.RUNCRATE_API_KEY = `rc_live_${'Dp5lY2mT8w'.repeat(6)}Dp5l`;
  const runcrate = fakeOpenAI({ base: BASE.runcrate, turns: [{ text: 'Hello.' }] });
  const restoreRuncrate = serve([runcrate]);
  try {
    await turn({ userId: await rider({ runcrate: KEYS.runcrate }), entry: freeEntry('runcrate') });
    check('Runcrate: an account with its own key uses it', runcrate.chats()[0]?.headers.get('authorization') === `Bearer ${KEYS.runcrate}`);
    const shared = await turn({ userId: await rider(), entry: freeEntry('runcrate') });
    check('  one with none, the deployment\'s', !shared.error && runcrate.chats()[1]?.headers.get('authorization') === `Bearer ${process.env.RUNCRATE_API_KEY}`, shared.error?.message);
    const paid = await turn({ userId: await rider(), entry: { ...freeEntry('runcrate', 'deepseek-ai/DeepSeek-V4.1'), price: { in: 0.5, out: 2 }, tags: [] } });
    check('  and the deployment\'s key never runs a paid model', /free models only/.test(paid.error?.message || '') && runcrate.chats().length === 2, paid.error?.message);
  } finally {
    restoreRuncrate();
    delete process.env.RUNCRATE_API_KEY;
  }

  // Runcrate's week spent on the deployment's key: marked for everyone, not found out per account.
  process.env.RUNCRATE_API_KEY = 'rc_live_deployment_week_placeholder';
  const week = fakeOpenAI({ base: BASE.runcrate, turns: [{ refuse: { status: 429, body: { error: { code: 'free_allowance_used', message: VENDOR } } } }] });
  const restoreWeek = serve([week]);
  const counts = await import('../server/freeTier.js');
  const weekBucket = `free:runcrate:${(await import('../server/freeTierPeriod.js')).periodOf('week').key}`;
  const weekCount = async () => Number(await store.readCounter(weekBucket)) || 0;
  const countedBefore = await weekCount();
  try {
    const first = await turn({ userId: await rider(), entry: freeEntry('runcrate') });
    const next = await turn({ userId: await rider(), entry: freeEntry('runcrate') });
    check('a spent week on the deployment\'s key is said as one', /this week's free allowance is used/.test(first.error?.message || ''), first.error?.message);
    check('  and the next account is told the same without Runcrate being asked', week.chats().length === 1 && /this week's free allowance is used\. It comes back next Monday/.test(next.error?.message || ''), `${week.chats().length} ${next.error?.message}`);

    // Review I-2: the provider's word that it is spent is not a count of anything. What was counted here
    // is the one request that was made, and "used up" is said beside it, in the provider's name.
    check('  the count stays what was counted: one request more, never filled to the ceiling', (await weekCount()) === countedBefore + 1, `${countedBefore} -> ${await weekCount()}`);
    const [row] = await counts.providerCounts('runcrate');
    check('  beside it, until when the provider said it is used up', row?.used === countedBefore + 1 && row?.limit === 1_000 && Date.parse(row?.spentUntil) === registry.resetMoment('monday').getTime(), JSON.stringify(row));
    const adminRow = (await counts.freeTierReport()).services.find((one) => one.service === 'runcrate');
    // It named no date: "used up" is Runcrate's word, and Monday is this app's (review round 2).
    check('  which was not Runcrate\'s date, and is not said to be', row?.spentStated === false && (await counts.freeTierReport()).services.find((one) => one.service === 'runcrate')?.spentStated === false, JSON.stringify(row));
    check('  and the administrators read the same two things apart', adminRow?.used === countedBefore + 1 && Date.parse(adminRow?.spentUntil) === registry.resetMoment('monday').getTime() && adminRow?.provider === 'Runcrate', JSON.stringify(adminRow));
    const kept = JSON.stringify(await store.getSetting('deployment_key_spent'));
    check('  kept against a hash of the key, never the key', /runcrate/.test(kept) && !kept.includes(process.env.RUNCRATE_API_KEY), kept);
    // Let go by the owner, the next free turn asks — the same account's too, in the same process.
    const riding = await rider();
    await turn({ userId: riding, entry: freeEntry('runcrate') });
    const askedSoFar = week.chats().length;
    const marksNow = await store.getSetting('deployment_key_spent');
    await store.setSetting('deployment_key_spent', {});
    week.queue({ refuse: { status: 429, body: { error: { code: 'free_allowance_used', message: VENDOR } } } }, { text: 'Let go.' });
    const spentAgain = await turn({ userId: riding, entry: freeEntry('runcrate') });
    await store.setSetting('deployment_key_spent', {});
    const letGo = await turn({ userId: riding, entry: freeEntry('runcrate') });
    check('  once the mark is let go the next free turn asks, the account that was refused included', week.chats().length === askedSoFar + 2 && /this week's free allowance is used/.test(spentAgain.error?.message || '') && letGo.text === 'Let go.', `${week.chats().length - askedSoFar} ${spentAgain.error?.message} ${letGo.error?.message}`);
    await store.setSetting('deployment_key_spent', marksNow);
    // Another key is another account: it is asked at once, and the count goes on.
    process.env.RUNCRATE_API_KEY = 'rc_live_another_deployment_placeholder';
    week.queue({ text: 'Another account.' });
    const other = await turn({ userId: await rider(), entry: freeEntry('runcrate') });
    check('  a replaced key is asked at once: the word was of the old one', !other.error && other.text === 'Another account.' && (await counts.providerCounts('runcrate'))[0]?.spentUntil === null, other.error?.message);
    // And the same key again once its time has come.
    process.env.RUNCRATE_API_KEY = 'rc_live_deployment_week_placeholder';
    const marks = await store.getSetting('deployment_key_spent');
    await store.setSetting('deployment_key_spent', { ...marks, runcrate: { ...marks.runcrate, until: new Date(Date.now() - 1_000).toISOString() } });
    const back = await turn({ userId: await rider(), entry: freeEntry('runcrate') });
    check('  and the same key once its time has come', !back.error && back.text === 'Another account.' && (await counts.providerCounts('runcrate'))[0]?.spentUntil === null, back.error?.message);
    // When the provider names the moment, that is the moment — not the end of our own week.
    const named = new Date(Date.now() + 2 * 86_400_000);
    week.queue({ refuse: { status: 429, body: { error: { code: 'free_allowance_used', message: VENDOR, free_tier: { resets_at: named.toISOString() } } } } });
    await turn({ userId: await rider(), entry: freeEntry('runcrate') });
    check('  when the provider names the moment, that is until when', Math.abs(Date.parse((await counts.providerCounts('runcrate'))[0]?.spentUntil) - named.getTime()) < 1_500, JSON.stringify(await counts.providerCounts('runcrate')));
    check('  and then the date is its own', (await counts.providerCounts('runcrate'))[0]?.spentStated === true, JSON.stringify(await counts.providerCounts('runcrate')));
    // One further off than a week's allowance can mean is held to eight days, which Runcrate did not say either.
    const far = classify(Object.assign(new Error('x'), { status: 429, error: { code: 'free_allowance_used', free_tier: { resets_at: new Date(Date.now() + 30 * 86_400_000).toISOString() } } }), 'runcrate');
    const near = classify(Object.assign(new Error('x'), { status: 429, error: { code: 'free_allowance_used', free_tier: { resets_at: named.toISOString() } } }), 'runcrate');
    check('  a date held back to eight days is not Runcrate\'s either, and neither is a boundary of CoArena\'s day', !far.stated && near.stated === true && !classify(Object.assign(new Error('x'), { status: 429, error: { code: 'insufficient_quota', message: 'x' } }), 'coarena').stated, JSON.stringify([far, near]));
    // With the ceilings off, a key may be one that pays: a spent free allowance stops nothing.
    process.env.FREE_TIER_ONLY = 'false';
    check('  with FREE_TIER_ONLY off it holds nothing back', (await counts.takeProviderCall('runcrate', new Date(), { key: process.env.RUNCRATE_API_KEY })).ok === true);
    delete process.env.FREE_TIER_ONLY;
  } finally {
    restoreWeek();
    delete process.env.RUNCRATE_API_KEY;
    delete process.env.FREE_TIER_ONLY;
  }

  const tiers = await import('../server/freeTier.js');
  const report = await tiers.freeTierReport();
  const rows = Object.fromEntries(report.services.map((row) => [row.service, row]));
  check('the administrators see each ceiling, with its period', rows.runcrate?.per === 'week' && rows.coarena?.per === 'day' && rows.coarena_minute?.per === 'minute', JSON.stringify(['runcrate', 'coarena', 'coarena_minute'].map((s) => rows[s]?.per)));
  check('  sized under what each allows: 9 of CoArena\'s 10 a minute', rows.coarena_minute?.limit === 9 && rows.runcrate?.limit === 1_000 && rows.coarena?.limit === 1_000, JSON.stringify([rows.coarena_minute?.limit, rows.runcrate?.limit, rows.coarena?.limit]));
  const { periodOf } = await import('../server/freeTierPeriod.js');
  const monday = periodOf('week', new Date('2026-11-25T15:00:00Z'));
  check('a week runs Monday to Monday, UTC', monday.key === 'W2026-11-23' && monday.ends.toISOString() === '2026-11-30T00:00:00.000Z' && periodOf('week', new Date('2026-11-29T23:59:59Z')).key === 'W2026-11-23', JSON.stringify(monday));
}

section('the deployment key\'s short ceilings: waited for, counted per attempt, and two at once');
{
  const tiers = await import('../server/freeTier.js');
  const { periodOf } = await import('../server/freeTierPeriod.js');
  const minuteBucket = () => `free:coarena_minute:${periodOf('minute').key}`;
  const counted = async () => Number((await store.readCounter(minuteBucket()).catch(() => 0)) || 0);
  const steady = async () => {
    const into = Date.now() % 60_000;
    if (into > 50_000) await new Promise((resolve) => setTimeout(resolve, 60_000 - into + 50));
  };
  process.env.COARENA_API_KEY = `coa_${'Wt3yU6iO9p'.repeat(3)}Wt`;
  try {
    // A turn past the minute's ceiling waits for the minute, then answers (Important 3).
    await steady();
    process.env.COARENA_FREE_MINUTE = String((await counted()) + 1);
    const fake = fakeOpenAI({ base: BASE.coarena, turns: [{ text: 'First.' }] });
    const restore = serve([fake]);
    const uid = await rider();
    const first = await turn({ userId: uid, entry: freeEntry('coarena') });
    // Asleep while the minute turns: here, the count is taken back, as a new minute would have none.
    const events = [];
    const waits = [];
    let error = null;
    try {
      for await (const event of streamCompletion({
        userId: uid,
        entry: freeEntry('coarena'),
        system: 'Be brief.',
        messages: [{ role: 'user', text: 'Again.' }],
        privacy: 'standard',
        maskPersonal: false,
        effort: 'medium',
        sleep: async (ms) => {
          waits.push(ms);
          await store.addToCounter(minuteBucket(), -(await counted()), periodOf('minute').ends);
        },
      })) events.push(event);
    } catch (err) {
      error = err;
    }
    restore();
    const notice = events.find((e) => e.type === 'notice')?.text || '';
    check('past the minute\'s ceiling, the turn waits for the minute and then answers', !first.error && !error && events.some((e) => e.type === 'text') && fake.chats().length === 2, error?.message || first.error?.message);
    check('  one wait, no longer than what is left of the minute, said as a notice', waits.length === 1 && waits[0] > 0 && waits[0] <= 60_000 && /CoArena: the deployment key's free requests are used for the moment\. Waiting \d+s\./.test(notice), `${waits.join(',')} | ${notice}`);
    check('  and the notice reads in Vietnamese too', translateMessage(notice, 'vi') !== notice, translateMessage(notice, 'vi'));

    // Every attempt is counted: a retry after a busy reply is a request too.
    process.env.COARENA_FREE_MINUTE = '1000';
    const busyThenFine = fakeOpenAI({ base: BASE.coarena, turns: [{ refuse: { status: 503, body: { error: { code: 'server_busy', message: VENDOR } }, headers: { 'retry-after': '1' } } }, { text: 'Second try.' }] });
    const restoreBusy = serve([busyThenFine]);
    await steady();
    const before = await counted();
    const retried = await turn({ userId: await rider(), entry: freeEntry('coarena') });
    const after = await counted();
    restoreBusy();
    check('each attempt on the deployment key is counted: two requests, two in the minute\'s count', !retried.error && busyThenFine.chats().length === 2 && after - before === 2, `${busyThenFine.chats().length} requests, counted ${after - before}`);
  } finally {
    delete process.env.COARENA_API_KEY;
    delete process.env.COARENA_FREE_MINUTE;
  }

  // Two at once: a third request waits for a place, and a place is given back when one ends.
  const one = await tiers.takeProviderCall('coarena');
  const two = await tiers.takeProviderCall('coarena');
  const three = await tiers.takeProviderCall('coarena');
  check('CoArena\'s deployment key holds two requests open at once, and refuses a third its place', one.ok && two.ok && three.ok === false && three.open === true, JSON.stringify([one.ok, two.ok, three]));
  await one.release?.();
  await one.release?.();
  const four = await tiers.takeProviderCall('coarena');
  check('  a place given back, once, is a place for the next', four.ok === true, JSON.stringify(four));
  await two.release?.();
  await four.release?.();
  // Its week was marked spent above; a ceiling far off shows only the at-once count.
  process.env.RUNCRATE_FREE_WEEKLY = '100000';
  check('  and Runcrate, which states no such limit, is not counted that way', (await Promise.all([1, 2, 3].map(() => tiers.takeProviderCall('runcrate')))).every((share) => share.ok));
  delete process.env.RUNCRATE_FREE_WEEKLY;
}

// Review round 2: the deployment's key has the model off and the person's own is only resting. Its own is waited for, and
// nothing is said of "your keys" having it off. Last of the deployment's sections, since its requests are counted.
section('a model off on the deployment\'s key, and an own key that is only resting');
{
  const { markKeyLimited } = await import('../server/settings.js');
  process.env.COARENA_API_KEY = `coa_${'Nq8wE5rT1y'.repeat(3)}Nq`;
  process.env.FREE_TIER_ONLY = 'false';
  try {
    const fake = fakeOpenAI({ base: BASE.coarena, turns: [{ refuse: { status: 400, body: { error: { code: 'model_off', message: VENDOR } } } }, { text: 'On for this one.' }] });
    const restore = serve([fake]);
    const uid = await rider({ coarena: KEYS.coarena });
    markKeyLimited(uid, 'coarena', 0, Date.now() + 20_000, { free: true });
    const run = await turn({ userId: uid, entry: freeEntry('coarena', 'kimi-k3') });
    restore();
    const whose = fake.chats().map((one) => (one.headers.get('authorization') === `Bearer ${process.env.COARENA_API_KEY}` ? 'everyone' : 'own')).join();
    const said = run.events.filter((e) => e.type === 'notice').map((e) => e.text).join(' | ');
    // The other way round: theirs has it off, and the deployment's is the one resting. It is not asked in its place, so it is not waited for.
    const lone = fakeOpenAI({ base: BASE.coarena, turns: [{ refuse: { status: 400, body: { error: { code: 'model_off', message: VENDOR } } } }, { text: 'From everyone\'s key.' }] });
    const restoreLone = serve([lone]);
    const other = await rider({ coarena: KEYS.coarena });
    markKeyLimited(other, 'coarena', -1, Date.now() + 20_000, { free: true });
    const alone = await turn({ userId: other, entry: freeEntry('coarena', 'kimi-k3') });
    restoreLone();
    check('theirs off and the deployment\'s only resting: said at once, with nothing waited for', alone.error?.code === 'model_off' && alone.waits.length === 0 && lone.chats().length === 1, `${alone.error?.message} ${alone.waits.join()}`);
    check('their own is waited for, and answers', run.text === 'On for this one.' && whose === 'everyone,own' && run.waits.length === 1, `${run.error?.message} ${whose}`);
    check('  and the key it is off on is not called one of theirs', /turned off on one key, and your others are rate limited/.test(said) && !/one of your keys/.test(said), said);
  } finally {
    delete process.env.COARENA_API_KEY;
    delete process.env.FREE_TIER_ONLY;
  }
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

section('Settings offers them, and an administrator\'s suggestion may land on the free models of either (1.36.1: CoArena\'s too)');
{
  const { PROVIDERS, OFFERED_KEY_PROVIDERS, keyProviderMeta } = await import('../server/providers/catalog.js');
  check('each is a provider with its name, hint and keys page', NEW.every((id) => same(PROVIDERS[id], { label: LABEL[id], keyHint: entry(id)?.keyHint, console: entry(id)?.console })), JSON.stringify(NEW.map((id) => PROVIDERS[id])));
  check('  offered in Settings to an account that holds no key', NEW.every((id) => OFFERED_KEY_PROVIDERS.includes(id)) && same(Object.keys(keyProviderMeta({})), ['google', 'openrouter', 'orcarouter', ...NEW]), Object.keys(keyProviderMeta({})).join());
  const { setRecommended, setProviderPick, getRecommended, suggestionFor, fallbackFor, NO_CREDIT_SIGNAL } = await import('../server/recommend.js');
  // The owner, 2026-12-03 ("Cho CoArena vào gợi ý", "Có, thêm ô CoArena"): CoArena's free models may be top 1, 2 or 3, one
  // it prices the best paid model, and CoArena has a pick of its own. This reverses the ruling of 2026-11-23 for suggestions
  // and fallbacks only: test/provider-surfaces holds what stays shut.
  const LUNA = 'coarena/gpt-6-luna';
  const FLASH = 'coarena/gemini-3-8-flash';
  // Priced on its list, and not one of its three free ones.
  const KIMI = 'coarena/kimi-k3';
  const FIRST = 'runcrate/GLM-5.3-Flash';
  const SECOND = 'runcrate/DeepSeek-V4.1-Flash';
  const said = (promise) => promise.then(() => 'set', (err) => err.message);
  const top1 = await said(setRecommended({ free: LUNA, freeSecond: SECOND }));
  check('an administrator may set a CoArena free model as top 1', top1 === 'set' && (await getRecommended()).free === LUNA, top1);
  const top3 = await said(setRecommended({ free: FIRST, freeSecond: SECOND, freeThird: FLASH }));
  check('  and as top 3', top3 === 'set' && (await getRecommended()).freeThird === FLASH, top3);
  // The best paid model (the owner, 2026-12-03, "Từ chối, nói rõ lý do"): a paid suggestion is given only through a key that
  // says it has credit (recommend.js pickRoute), and CoArena's and Google's never say (NO_CREDIT_SIGNAL). One of theirs could
  // never be given to anybody, so it is refused, saying why; their free models still may be suggested.
  const { recommendedWithLabels } = await import('../server/recommend.js');
  const { translateMessage: inLanguage } = await import('../server/i18n/index.js');
  const NEVER = (label) => `${label} does not say whether a key has credit, so its paid models are never suggested. Its free models can still be top 1, 2 or 3, or its own pick.`;
  const NEVER_VI = (label) => `${label} không cho biết key có credit hay không, nên model trả phí của nó không bao giờ được gợi ý. Model miễn phí của nó vẫn đặt được ở top 1, 2, 3 hoặc ở ô riêng của nó.`;
  const before = await getRecommended();
  const best = await said(setRecommended({ free: FIRST, freeSecond: SECOND, freeThird: FLASH, paid: KIMI }));
  check('  one it prices is refused as the best paid model, saying why, in both languages', best === NEVER('CoArena') && inLanguage(best, 'vi') === NEVER_VI('CoArena') && (await getRecommended()).paid === before.paid, best);
  const gemini = await said(setRecommended({ free: FIRST, paid: 'google/gemini-pro-latest' }));
  check('  and so is a Gemini one: Google\'s keys never say whether billing is on either', gemini === NEVER('Google Gemini') && inLanguage(gemini, 'vi') === NEVER_VI('Google Gemini'), gemini);
  // One stored before this rule is read as none, so nothing marks it suggested.
  await store.setSetting('recommended_models', { ...(await store.getSetting('recommended_models')), paid: KIMI, version: 'stored-before' });
  check('  one stored before is read as none, and the picker does not mark it', (await getRecommended()).paid === null && (await recommendedWithLabels(null)).paid === null && (await recommendedWithLabels({ coarena: { configured: true, own: true, keys: [{ paid: null }] } })).paid === null, JSON.stringify((await getRecommended()).paid));
  // An OpenRouter paid model is still taken, and given to a key that says it has credit, as before.
  const ORPAID = 'openrouter/lab/np-best-paid';
  await store.upsertModels([{ id: ORPAID, provider: 'openrouter', model: 'lab/np-best-paid', family: 'lab', label: 'NP Best Paid', context: 128_000, maxOutput: 8_000, priceIn: 1, priceOut: 4, isFree: false, vision: false }]);
  const orBest = await said(setRecommended({ free: FIRST, paid: ORPAID }));
  const funded = await suggestionFor({ openrouter: { configured: true, own: true, keys: [{ paid: true }] } });
  check('  an OpenRouter paid model is still taken, and given to a key that says it has credit', orBest === 'set' && (await getRecommended()).paid === ORPAID && funded?.id === ORPAID && funded.kind === 'paid', `${orBest} ${JSON.stringify(funded)}`);
  await setRecommended({ free: FIRST, freeSecond: SECOND, freeThird: FLASH });
  const paidAsFree = [await said(setRecommended({ free: KIMI })), await said(setRecommended({ free: FIRST, freeSecond: KIMI })), await said(setRecommended({ free: FIRST, freeThird: KIMI }))];
  check('  a paid one is refused as a free suggestion, as top 1, 2 or 3', paidAsFree.every((one) => one === 'The free suggestion has to be a free model.'), paidAsFree.join(' | '));
  const own = await said(setProviderPick('coarena', { free: LUNA }));
  check('CoArena has a pick of its own: a free model of its own is set', own === 'set' && (await getRecommended()).byProvider.coarena?.free === LUNA, own);
  // Its key check (GET /key, registry.js coarenaAccount) says its limits and today's use, never a balance: no key of it can
  // say it has credit, so a paid pick could never be used. It takes none, as Google does.
  const checked = await entry('coarena')?.checkKey(KEYS.coarena, async () => new Response(JSON.stringify({ data: { limits: { requests_per_minute_key: 10, usd_per_day: 1 }, usage_today: { used_usd: 0 } } }), { status: 200, headers: { 'content-type': 'application/json' } }));
  check('  its key check answers with nothing about credit', checked?.ok === true && checked?.paid === null, JSON.stringify(checked));
  const paidPick = await said(setProviderPick('coarena', { free: LUNA, paid: KIMI }));
  check('  so it takes no paid pick, as Google does, said in both languages', !!NO_CREDIT_SIGNAL?.has('coarena') && paidPick === 'CoArena\'s keys never say whether they have credit, so it takes no paid pick.' && translateMessage(paidPick, 'vi') !== paidPick, paidPick);
  // Settings → People says the same over the picks, in both languages, and no longer that CoArena is never suggested; under
  // CoArena's own pick, once, what it keeps and that people agree to it (test/ui-admin-users draws both).
  {
    const { en } = await import('../public/js/locales/en.js');
    const { vi } = await import('../public/js/locales/vi.js');
    const names = [...(NO_CREDIT_SIGNAL || [])].map((id) => (id === 'google' ? 'Google' : entry(id)?.label));
    const hint = { en: en['recommend.byProviderHint'] || '', vi: vi['recommend.byProviderHint'] || '' };
    check('  the hint over the picks names each provider that takes a free pick only, in both languages, and nothing of "never suggested"', names.length === 2 && names.every((name) => hint.en.includes(name) && hint.vi.includes(name)) && /free pick only/.test(hint.en) && /chỉ có model miễn phí/.test(hint.vi) && !/never suggested/i.test(hint.en) && !/không bao giờ được gợi ý/.test(hint.vi), JSON.stringify(hint));
    const help = { en: (en['recommend.keepsNote'] || '').replace('{provider}', 'CoArena'), vi: (vi['recommend.keepsNote'] || '').replace('{provider}', 'CoArena') };
    check('  and the line under CoArena\'s pick, word for word in both', help.en === 'CoArena keeps every prompt and reply and may license them; people who use this suggestion agree to that in the privacy notice.' && help.vi === 'CoArena giữ mọi prompt và câu trả lời và có thể cấp phép chúng; người dùng gợi ý này đồng ý điều đó trong thông báo quyền riêng tư.', JSON.stringify(help));
  }
  const wrong = [await said(setProviderPick('coarena', { free: KIMI })), await said(setProviderPick('coarena', { free: FIRST }))];
  check('  nor a paid model as its free pick, nor another provider\'s', wrong[0] === 'CoArena\'s free pick has to be a free model.' && wrong[1] === 'That is not one of CoArena\'s models: pick one it offers itself.', wrong.join(' | '));
  const alone = await suggestionFor(await providerStatus(await newUser({ coarena: KEYS.coarena })));
  check('an account with a CoArena key alone is suggested CoArena\'s pick', alone?.id === LUNA && alone?.kind === 'free', JSON.stringify(alone));
  const withRuncrate = await suggestionFor(await providerStatus(await newUser({ runcrate: KEYS.runcrate })));
  check('  one with a Runcrate key, the first choice it can run', withRuncrate?.id === FIRST && withRuncrate?.kind === 'free', JSON.stringify(withRuncrate));
  // Task 5c's chain: each provider's own free pick, then top 1, 2 and 3, then Auto (which needs OpenRouter).
  const both = await providerStatus(await newUser({ coarena: KEYS.coarena, runcrate: KEYS.runcrate }));
  const givesWay = (await fallbackFor(both, { failed: 'anthropic/claude-opus-5', reason: 'no_key' })).map((c) => c.id);
  check('  a model that cannot run gives way to CoArena\'s pick, then to top 1, 2 and 3', same(givesWay, [LUNA, FIRST, SECOND, FLASH]), JSON.stringify(givesWay));
  const second = (await fallbackFor(both, { failed: LUNA, reason: 'out' })).map((c) => c.id);
  check('  CoArena\'s pick out of requests: the top three take over, top 3 on CoArena still', same(second, [FIRST, SECOND, FLASH]), JSON.stringify(second));
  await setProviderPick('coarena', {});
  const unpicked = await suggestionFor(await providerStatus(await newUser({ coarena: KEYS.coarena })));
  check('  with no CoArena pick, its key alone is suggested the first of the top three it runs, never the paid one', unpicked?.id === FLASH && unpicked?.kind === 'free', JSON.stringify(unpicked));
  const refusedPaid = await said(setRecommended({ free: 'runcrate/DeepSeek-V4.1' }));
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
  // Task 2b, review minor: a refusal that never passed the dispatcher names no day either. When it says the instant, that.
  const raw = modelFailure(Object.assign(new Error('x'), { status: 429, error: { code: 'free_allowance_used' } })).message;
  const stated = modelFailure(Object.assign(new Error('x'), { status: 429, error: { code: 'free_allowance_used', free_tier: { resets_at: '2026-12-03T09:00:00Z' } } })).message;
  check('a raw free_allowance_used names no day, and the instant where it states one', !/Monday/.test(raw) && /free allowance for the week is used/.test(raw) && !/Monday/.test(stated) && /2026-12-03T09:00:00\.000Z/.test(stated), `${raw} | ${stated}`);
  const { plainFailure } = await import('../server/tools/plainFailure.js');
  const week = plainFailure(Object.assign(new Error(`${VENDOR} free_allowance_used`), { status: 429, error: { code: 'free_allowance_used' } }), { what: 'read the page', tool: 'test' }).message;
  const busy = plainFailure(Object.assign(new Error(`${VENDOR} overloaded`), { status: 503, error: { code: 'overloaded' } }), { what: 'read the page', tool: 'test' }).message;
  check('a service\'s spent allowance behind a tool reads as spent, not busy', /allowance for this period is used/.test(week) && !week.includes(VENDOR), week);
  check('  and an overloaded one as busy', /too many requests at once/.test(busy) && !busy.includes(VENDOR), busy);
}

section('the guide: a key card for each, with no clip until it is recorded');
{
  const keys = await import('../public/js/onboarding-keys.js');
  for (const id of NEW) {
    const guide = keys.GUIDES?.[id];
    check(`${id}: its guide plays its recording, the MP4 recorded on 2026-11-30`, !!guide && guide.clip === `keys/${id}` && entry(id)?.guide.clip === `keys/${id}` && guide.format === 'mp4' && keys.NAMES?.[id] === LABEL[id], JSON.stringify(guide));
  }
  check('  and the card draws no frame for a clip that is not there (1.36.0: no still in its place)', /if \(!guide\.clip\) return '';/.test(fs.readFileSync(new URL('../public/js/onboarding-keys.js', import.meta.url), 'utf8')));
  check('every step of theirs has words in both languages', await (async () => {
    const { vi } = await import('../public/js/locales/vi.js');
    const { en } = await import('../public/js/locales/en.js');
    return NEW.every((id) => entry(id)?.guide.steps.every((step) => vi[`onb.keys.step.${step}.${id}`] && en[`onb.keys.step.${step}.${id}`]) && vi[`onb.keys.about.${id}`] && en[`onb.keys.about.${id}`] && vi[`providers.about.${id}`] && en[`providers.about.${id}`]);
  })());
}

// Review m1, then Task 2b: a request inside `serve` to an address no stand-in has is refused by
// `serve` itself — never handed to the fetch before it, which in a suite without a guard is the network.
{
  const restore = serve([fakeOpenAI({ base: BASE.coarena })]);
  const before = offline.length;
  const stray = await fetch('https://elsewhere.example/v1/models').then((res) => `answered ${res.status}`, (err) => String(err.message));
  restore();
  check('a request inside serve to no stand-in\'s address is refused by serve, and the fetch before it never sees it', /^No network in tests/.test(stray) && offline.length === before && restore.stray.length === 1, `${stray} (guard saw ${offline.length - before})`);
  // Made here on purpose: taken off the list that fails the run.
  restore.stray.splice(0);

  // A suite with no guard at all, whose fetch would answer: the stray is still refused, and the run fails.
  const { spawnSync } = await import('node:child_process');
  const helper = new URL('./helpers/fakeOpenAI.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    globalThis.fetch = async () => new Response('the network answered');
    const { fakeOpenAI, serve } = await import(${JSON.stringify(helper)});
    serve([fakeOpenAI({ base: 'https://stand-in.example/v1' })]);
    const said = await fetch('https://elsewhere.example/x').then((res) => res.text(), (err) => err.message);
    console.log(said);
    process.exit(0);
  `], { encoding: 'utf8' });
  check('  a suite with no guard of its own: the stray never reaches its fetch, and the run fails', child.status === 1 && /^No network in tests/.test(child.stdout) && !/the network answered/.test(child.stdout) && /elsewhere\.example/.test(child.stderr), `exit ${child.status}: ${child.stdout.trim()} | ${child.stderr.trim().slice(0, 200)}`);
}

section('every refused key says why, in the person\'s language (1.36.1, Task 4)');
{
  const { translateEvent } = await import('../server/i18n/index.js');
  const refusal = (status, body, headers) => ({ refuse: { status, body, headers } });
  const OTHER_KEYS = { openrouter: 'sk-or-v1-notice-one' };
  const ENV = { runcrate: 'RUNCRATE_API_KEY', coarena: 'COARENA_API_KEY', openrouter: 'OPENROUTER_API_KEY' };
  const BASES = { ...BASE, openrouter: 'https://openrouter.ai/api/v1' };
  const NAME = { ...LABEL, openrouter: 'OpenRouter' };
  const deploymentKey = (id, n) => (id === 'runcrate' ? `rc_live_${String(n).padStart(64, 'a')}` : id === 'coarena' ? `coa_${String(n).padStart(32, 'a')}` : `sk-or-v1-notice-dep-${n}`);
  const resetsAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
  // [what it is, provider, the refusal, own key en | vi, deployment key en | vi]. {L} is the provider's label.
  const rows = [
    ['KEY_DEAD, not expired', 'runcrate', refusal(401, { error: { code: 'invalid_api_key', message: VENDOR } }),
      '{L}: key 1 was not accepted. It may be mistyped or revoked: check it in Settings → Providers.', '{L}: key 1 không được chấp nhận. Có thể key bị gõ sai hoặc đã bị thu hồi: hãy kiểm tra trong Cài đặt → Nhà cung cấp.',
      '{L}: the deployment key was not accepted.', '{L}: key của bản triển khai không được chấp nhận.'],
    ['KEY_DEAD, expired', 'coarena', refusal(401, { error: { code: 'api_key_expired', message: VENDOR } }),
      '{L}: key 1 has expired. Make a new one on {L} and add it in Settings → Providers.', '{L}: key 1 đã hết hạn. Hãy tạo key mới trên {L} và thêm vào Cài đặt → Nhà cung cấp.',
      '{L}: the deployment key has expired.', '{L}: key của bản triển khai đã hết hạn.'],
    ['REFUSED card', 'runcrate', refusal(402, { error: { code: 'free_tier_card_required', message: VENDOR } }),
      '{L} refuses key 1 for free models: its account needs a card on file, or a GitHub account at least 30 days old.', '{L} từ chối key 1 cho các model miễn phí: tài khoản cần có thẻ đã lưu, hoặc một tài khoản GitHub từ 30 ngày tuổi trở lên.',
      '{L} refuses the deployment key for free models.', '{L} từ chối key của bản triển khai cho các model miễn phí.'],
    ['REFUSED github', 'runcrate', refusal(402, { error: { code: 'github_link_required', message: VENDOR } }),
      '{L} refuses key 1 for free models: its account must have a GitHub account linked.', '{L} từ chối key 1 cho các model miễn phí: tài khoản phải liên kết với một tài khoản GitHub.',
      '{L} refuses the deployment key for free models.', '{L} từ chối key của bản triển khai cho các model miễn phí.'],
    ['REFUSED terms', 'coarena', refusal(403, { error: { code: 'model_api_terms_required', message: VENDOR } }),
      '{L} refuses key 1: its account must accept the API terms on {L}\'s site.', '{L} từ chối key 1: tài khoản phải chấp nhận điều khoản API trên trang của {L}.',
      '{L} refuses the deployment key until its account accepts the API terms.', '{L} từ chối key của bản triển khai cho đến khi tài khoản chấp nhận điều khoản API.'],
    ['REFUSED too_long', 'runcrate', refusal(413, { error: { code: 'free_prompt_too_large', message: VENDOR } }),
      '{L}: this conversation is too long for the free models on key 1.', '{L}: cuộc trò chuyện này quá dài đối với các model miễn phí trên key 1.',
      '{L}: this conversation is too long for the free models on the deployment key.', '{L}: cuộc trò chuyện này quá dài đối với các model miễn phí trên key của bản triển khai.'],
    ['REFUSED any other cause', 'runcrate', refusal(402, { error: { code: 'insufficient_credits', message: VENDOR } }),
      '{L}: key 1 cannot run this model.', '{L}: key 1 không chạy được model này.',
      '{L}: the deployment key cannot run this model.', '{L}: key của bản triển khai không chạy được model này.'],
    ['UNPAID', 'openrouter', refusal(402, { error: { code: 402, message: VENDOR } }),
      '{L}: key 1 cannot run this model.', '{L}: key 1 không chạy được model này.',
      '{L}: the deployment key cannot run this model.', '{L}: key của bản triển khai không chạy được model này.'],
    ['CAPPED', 'openrouter', refusal(402, { error: { code: 402, message: VENDOR, metadata: { limit_source: 'openrouter_key_limit' } } }),
      '{L}: key 1 has reached a limit set on it.', '{L}: key 1 đã chạm giới hạn đặt cho nó.',
      '{L}: the deployment key has reached its limit for now.', '{L}: key của bản triển khai đã chạm giới hạn trong lúc này.'],
    ['RATE_LIMITED, a free allowance spent', 'runcrate', refusal(429, { error: { code: 'free_allowance_used', message: VENDOR, free_tier: { resets_at: resetsAt } } }),
      '{L}: key 1 has used its free allowance for now.', '{L}: key 1 đã dùng hết hạn mức miễn phí trong lúc này.',
      '{L}: the deployment key has used its free allowance for now.', '{L}: key của bản triển khai đã dùng hết hạn mức miễn phí trong lúc này.'],
    ['RATE_LIMITED, other', 'runcrate', refusal(429, { error: { code: 'rate_limit_exceeded', message: VENDOR } }, { 'retry-after': '3' }),
      '{L}: key 1 is rate limited for now.', '{L}: key 1 đang bị giới hạn tần suất trong lúc này.',
      '{L}: the deployment key is rate limited for now.', '{L}: key của bản triển khai đang bị giới hạn tần suất trong lúc này.'],
  ];
  let n = 0;
  for (const [what, id, answer, ownEn, ownVi, depEn, depVi] of rows) {
    const L = NAME[id];
    const say = (text) => text.replaceAll('{L}', L);
    // The person's own key.
    {
      const fake = fakeOpenAI({ base: BASES[id], turns: [answer] });
      const restore = serve([fake]);
      const run = await turn({ userId: await newUser({ [id]: KEYS[id] ?? OTHER_KEYS[id] }), entry: freeEntry(id) });
      restore();
      const notices = run.events.filter((e) => e.type === 'notice').map((e) => e.text);
      check(`${what}, own key: the row's sentence, with no promise of a next key`, notices.includes(say(ownEn)) && !notices.some((text) => /\bnext\b/.test(text)) && notices.every((text) => !text.includes(VENDOR)), notices.join(' | '));
      check('  and in Vietnamese', translateEvent({ type: 'status', message: say(ownEn) }, 'vi').message === say(ownVi), translateEvent({ type: 'status', message: say(ownEn) }, 'vi').message);
    }
    // The deployment's.
    {
      n += 1;
      process.env[ENV[id]] = deploymentKey(id, n);
      const fake = fakeOpenAI({ base: BASES[id], turns: [answer] });
      const restore = serve([fake]);
      const run = await turn({ userId: await rider(), entry: freeEntry(id) });
      restore();
      delete process.env[ENV[id]];
      const notices = run.events.filter((e) => e.type === 'notice').map((e) => e.text);
      check(`${what}, deployment key: the row's sentence`, notices.includes(say(depEn)) && !notices.some((text) => /\bnext\b/.test(text)), notices.join(' | '));
      check('  and in Vietnamese', translateEvent({ type: 'status', message: say(depEn) }, 'vi').message === say(depVi), translateEvent({ type: 'status', message: say(depEn) }, 'vi').message);
    }
  }
  const waiting = translateEvent({ type: 'status', message: 'Runcrate: every key is rate limited. Waiting 12s.' }, 'vi').message;
  check('"every key is rate limited. Waiting" has its Vietnamese', waiting === 'Runcrate: mọi key đều đang bị giới hạn tần suất. Đang chờ 12 giây.', waiting);

  // Nothing else moves: each kind ends the turn with the error and code it ended with before.
  const ends = [
    ['KEY_DEAD', 'runcrate', refusal(401, { error: { code: 'invalid_api_key', message: VENDOR } }), undefined],
    ['REFUSED', 'runcrate', refusal(402, { error: { code: 'free_tier_card_required', message: VENDOR } }), 'refused_card'],
    ['CAPPED', 'openrouter', refusal(402, { error: { code: 402, message: VENDOR, metadata: { limit_source: 'openrouter_key_limit' } } }), 'capped'],
  ];
  for (const [what, id, answer, code] of ends) {
    const fake = fakeOpenAI({ base: BASES[id], turns: [answer] });
    const restore = serve([fake]);
    const run = await turn({ userId: await newUser({ [id]: KEYS[id] ?? OTHER_KEYS[id] }), entry: freeEntry(id) });
    restore();
    check(`${what} still ends the turn with its own error and code`, run.error?.code === code && !!run.error?.message, `${run.error?.code} ${run.error?.message}`);
  }
}

section('a model the provider does not have is gone, read by its code (1.36.1, Task 4)');
{
  const { isModelGoneError } = await import('../server/modelRetirement.js');
  const wire = (status, error) => Object.assign(new Error(`${status} ${error.message}`), { status, error });
  const runcrate = wire(404, { code: 'model_not_found', type: 'not_found_error', message: "Unknown model: 'lab/withdrawn'" });
  const coarena = wire(404, { code: 'model_not_found', type: 'invalid_request_error', message: 'The model `lab/withdrawn` does not exist or is not offered through the Model API.' });
  check('Runcrate\'s 404 model_not_found, whose words match no pattern, is a model gone', isModelGoneError(runcrate));
  check('  and so is CoArena\'s', isModelGoneError(coarena));
  check('  as the dispatcher hands it on, with the provider\'s error as its cause', isModelGoneError(Object.assign(new Error('Runcrate: that model is not answering.'), { cause: runcrate })));
  // Through the real dispatcher: what a turn is handed when the model is not there, which agent.js reads to give way.
  const { readableFailure } = await import('../server/app.js');
  for (const [id, error] of [['runcrate', runcrate.error], ['coarena', coarena.error]]) {
    const fake = fakeOpenAI({ base: BASE[id], turns: [{ refuse: { status: 404, body: { error } } }] });
    const restore = serve([fake]);
    const run = await turn({ userId: await newUser({ [id]: KEYS[id] }), entry: freeEntry(id) });
    restore();
    check(`  ${LABEL[id]}'s 404 through a turn: the error it ends with reads as a model gone`, !!run.error && isModelGoneError(run.error), run.error?.message);
    // The final review (I-2): on a turn that does not give way (a task, a bot round with a kept model), what the person is
    // told is the app's sentence, never the provider's words, which `readableFailure` looks at only to choose a sentence.
    const told = run.error ? readableFailure(run.error) : '';
    check(`    and what the person is told of it is the app's sentence, never ${LABEL[id]}'s own words`, !!told && !told.includes(error.message) && !/Unknown model|Model API/.test(told) && (told === run.error.message || /^The model this account uses is no longer available — /.test(told)), told);
  }
  check('  a 403 with that code is no access, not a model gone', !isModelGoneError(wire(403, { code: 'model_not_found', message: "Unknown model: 'lab/x'" })));
  check('  and a 404 with another code and no words is not', !isModelGoneError(wire(404, { code: 'route_not_found', message: 'No such route' })));
  // The final review (I-2): the code is read after the words that say no access or a data policy, never before them. OpenAI
  // answers a key whose organisation cannot use a model with exactly this 404, code and all: the model exists, and moving
  // the account to Auto for good would send its conversations to a provider it never chose.
  const openai = wire(404, { code: 'model_not_found', type: 'invalid_request_error', param: null, message: 'The model `x` does not exist or you do not have access to it.' });
  const handedOn = Object.assign(new Error('OpenAI could not find this model. Pick another model.'), { status: 404, cause: openai });
  check('  OpenAI\'s 404 model_not_found "… or you do not have access to it" is no access, not a model gone, bare or handed on', !isModelGoneError(openai) && !isModelGoneError(handedOn));
  check('    and what the person is told of it is the app\'s sentence, not "no longer available"', readableFailure(handedOn) === handedOn.message, readableFailure(handedOn));
  check('  nor is a 404 model_not_found whose words name a data policy', !isModelGoneError(wire(404, { code: 'model_not_found', message: 'No endpoints found matching your data policy (Free model publication)' })));
}

check('no request from this suite went past the stand-ins', offline.length === 0, offline.slice(0, 3).join(' | '));

await store.close?.();
removeTemp(process.env.DATA_DIR);

console.log(
  failures === 0
    ? `\n\x1b[32mAll new-provider checks passed (${passed}).\x1b[0m\n`
    : `\n\x1b[31m${failures} check(s) failed, ${passed} passed.\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);

/**
 * One table for the OpenAI-compatible providers (1.36.0, Task 1).
 *
 * OpenRouter and OrcaRouter were named, one `if` at a time, in a dozen modules. They
 * now have an entry each in server/providers/registry.js, and the modules read it.
 * What this pins is that nothing moved on the way: every value below is what the code
 * said before the table existed, read from the code rather than remembered — and that
 * what each module now reads from the table is what it used to say on its own. The
 * browser cannot import a server module: what it needs is in one module both sides read
 * (public/js/provider-facts.js), and every list it keeps is held to the table here.
 * Runcrate and CoArena (Task 2) are driven end to end in test/new-providers.test.mjs.
 *
 *   node test/provider-registry.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTemp } from './lib/tmp.mjs';

process.env.ENCRYPTION_KEY ||= 'provider-registry-test-encryption-key';
process.env.SESSION_SECRET ||= 'provider-registry-test-session-secret';
// The key checks below ask a stub, never the network; the suites that save made-up keys turn them off.
process.env.KEY_CHECKS = 'on';
// A store of its own, for the requests caught on their way to each router.
process.env.DATA_DIR = path.join(os.tmpdir(), `ai-remote-provider-registry-${process.pid}`);
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
// Only the account's own keys below: a deployment key would be tried after them.
for (const name of ['OPENROUTER_API_KEY', 'ORCAROUTER_API_KEY', 'RUNCRATE_API_KEY', 'COARENA_API_KEY']) delete process.env[name];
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
const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

// Tolerant of a missing table, so the red run counts what is missing rather than stopping at the import.
const registry = await import('../server/providers/registry.js').catch((err) => ({ missing: err }));
const entry = (id) => registry.providerEntry?.(id) ?? null;
const ids = () => registry.openAiCompatibleIds?.() ?? [];
const or = () => entry('openrouter') || {};
const orca = () => entry('orcarouter') || {};

const { PROVIDERS, OFFERED_KEY_PROVIDERS, keyProviderMeta } = await import('../server/providers/catalog.js');
const { PROVIDER_SHAPES } = await import('../public/js/key-shapes.js');
// Tolerant too: before Task 2 the browser had no facts module of its own.
const { PROVIDER_FACTS = [] } = await import('../public/js/provider-facts.js').catch(() => ({}));

section('the table: the two routers, then Runcrate and CoArena (Task 2)');
{
  check('it exists', !registry.missing, registry.missing ? String(registry.missing.code || registry.missing.message) : '');
  check('its ids: OpenRouter and OrcaRouter first, as before, then the two added', same(ids(), ['openrouter', 'orcarouter', 'runcrate', 'coarena']), JSON.stringify(ids()));
  check('Settings offers Google and every provider in the table', same(registry.offeredKeyProviders?.(), ['google', 'openrouter', 'orcarouter', 'runcrate', 'coarena']), JSON.stringify(registry.offeredKeyProviders?.()));
  check('  and OFFERED_KEY_PROVIDERS is that list', same(OFFERED_KEY_PROVIDERS, registry.offeredKeyProviders?.()), JSON.stringify(OFFERED_KEY_PROVIDERS));
  check('the providers with adapters of their own are not in it', ['anthropic', 'openai', 'google', 'nope', undefined, ''].every((id) => registry.providerEntry?.(id) === null));
  check('OPENAI_COMPATIBLE holds the same entries', ids().length === 4 && same(Object.keys(registry.OPENAI_COMPATIBLE || {}), ids()) && ids().every((id) => registry.OPENAI_COMPATIBLE[id] === entry(id)));

  const FIELDS = {
    id: 'string', label: 'string', baseURL: 'string', envKey: 'string', keyHint: 'string', console: 'string',
    strictKeyShape: 'boolean', mayReceiveGoogleData: 'boolean', offeredInSettings: 'boolean',
    dataPolicy: 'boolean', replaysReasoning: 'boolean', freeTierGated: 'boolean', oneAccountOneKey: 'boolean',
    isFree: 'function', readsError: 'function', headers: 'function', checkKey: 'function',
    models: 'object', limits: 'object', guide: 'object', policy: 'object', effortParam: 'string',
  };
  for (const id of ids()) {
    const e = entry(id);
    const wrong = Object.entries(FIELDS).filter(([name, type]) => typeof e?.[name] !== type).map(([name]) => name);
    // How it is asked to cache, or that it is not (openaiCompatible.js `markPromptCache`).
    if (![false, 'root', 'blocks'].includes(e?.markCache)) wrong.push('markCache');
    // A shape only where the provider states one (CoArena does not), and a strict box only with one.
    const shaped = e?.keyShape instanceof RegExp || (e?.keyShape === null && e?.strictKeyShape === false);
    check(`${id}: every field of the interface, of its type`, !!e && wrong.length === 0 && shaped && e.id === id, wrong.join(', '));
    check(`${id}:   frozen through, so no request can change what the next one reads`, !!e && Object.isFrozen(e) && Object.isFrozen(e.models) && Object.isFrozen(e.limits) && Object.isFrozen(e.guide.steps) && Object.isFrozen(e.policy));
    check(`${id}:   its list says how it reads (models.shape) and whether it takes tools`, ['openrouter', 'openai', 'features', 'capabilities'].includes(e?.models?.shape) && typeof e?.models?.tools === 'boolean', JSON.stringify(e?.models));
    check(`${id}:   its policy row carries the day it was read`, /^\d{4}-\d{2}-\d{2}$/.test(e?.policy?.checked || ''), e?.policy?.checked);
  }
  check('the policy rows were read: OpenRouter\'s 2026-11-06, OrcaRouter\'s again 2026-11-24 (Task 2c), the two added 2026-11-23', or().policy?.checked === '2026-11-06' && orca().policy?.checked === '2026-11-24' && ['runcrate', 'coarena'].every((id) => entry(id)?.policy?.checked === '2026-11-23'));
}

section('OpenRouter, as the code had it');
{
  const e = or();
  check('its base URL, the one the dispatcher used before the table', e.baseURL === 'https://openrouter.ai/api/v1', e.baseURL);
  check('its deployment key (settings.js ENV_KEYS)', e.envKey === 'OPENROUTER_API_KEY', e.envKey);
  check('its key hint and keys page (catalog.js PROVIDERS)', e.keyHint === 'sk-or-v1-…' && e.console === 'https://openrouter.ai/keys', `${e.keyHint} ${e.console}`);
  const shape = PROVIDER_SHAPES.find(([id]) => id === 'openrouter')?.[1];
  check('its key shape is the one the browser reads (key-shapes.js)', !!shape && e.keyShape === shape);
  check('  a key of its own fits it, an OrcaRouter key does not', !!e.keyShape?.test(`sk-or-v1-${'a1'.repeat(32)}`) && !e.keyShape?.test('sk-orca-abcdef0123'));
  check('  and a key without that shape is refused in its box (keyIntake.js STRICT)', e.strictKeyShape === true);
  check('its catalogue is /models, read without a key', e.models?.path === '/models' && e.models?.needsKey === false);
  check('free is the price and only the price (models.js normalise)', e.isFree?.({ id: 'a/b', priceIn: 0, priceOut: 0 }) === true && e.isFree?.({ id: 'a/b:free', priceIn: 1, priceOut: 2 }) === false && e.isFree?.({ id: 'a/b:free', priceIn: null, priceOut: null }) === false);
  check('it may receive Google data, as Strict (googleData.js MAY_RECEIVE)', e.mayReceiveGoogleData === true);
  check('it is offered in Settings', e.offeredInSettings === true);
  check('its free limits: daily from midnight UTC, 20 a minute', same(e.limits, { kind: 'daily', resetsAt: '00:00Z', perMinute: 20 }), JSON.stringify(e.limits));
  {
    const { vi } = await import('../public/js/locales/vi.js');
    const { en } = await import('../public/js/locales/en.js');
    const usage = read('../public/js/usage-math.js');
    check('  which is what the app already says (the guide, usage-math.js)', /20 requests a minute/.test(en['onb.3.limits']) && /\b20\b/.test(vi['onb.3.limits']) && /next midnight UTC — when OpenRouter counts free requests from zero again/.test(usage));
    const { knownLimits } = await import('../public/js/usage-math.js');
    const [row] = knownLimits({ live: { openrouter: [{ index: 0, ok: true, freeToday: { used: 1, limit: 50 } }] } }, 'openrouter', new Date(Date.UTC(2026, 9, 31, 16, 0)));
    check('    and what it draws: midnight UTC, marked as a date of its own', row?.to?.toISOString() === '2026-11-01T00:00:00.000Z' && row.ours === true, JSON.stringify(row));
  }
  check('its guide: the recorded clip, the keys page and five steps (onboarding-keys.js)', same(e.guide, { clip: 'keys/openrouter', page: 'openrouter.ai/settings/keys', steps: ['open', 'signin', 'create', 'copy', 'paste'] }), JSON.stringify(e.guide));
  check('its policy row (dataRoute.js)', e.policy?.tier === 'by_endpoint' && e.policy?.source === 'https://openrouter.ai/docs/guides/features/zdr');
  {
    const before = process.env.PUBLIC_URL;
    delete process.env.PUBLIC_URL;
    const bare = e.headers?.() || {};
    process.env.PUBLIC_URL = 'https://ephapse.example';
    const set = e.headers?.() || {};
    if (before === undefined) delete process.env.PUBLIC_URL;
    else process.env.PUBLIC_URL = before;
    check('its attribution headers, read per call, and the one that asks what its router did', same(bare, { 'HTTP-Referer': 'https://github.com/', 'X-Title': 'Ephapse', 'X-OpenRouter-Metadata': 'enabled' }) && set['HTTP-Referer'] === 'https://ephapse.example', JSON.stringify(bare));
  }
  check('the prompt cache is marked on the whole request, Strict reaches the wire, and reasoning is replayed', e.markCache === 'root' && e.dataPolicy === true && e.replaysReasoning === true);
  check('the effort dial is its `reasoning` object, and no family is a switch', e.effortParam === 'reasoning' && e.thinkingSwitch === null);
  check('a free variant is spelled `:free`; x-ai and moonshotai are its makers\' names', same(e.spelling, { free: ':free', makers: { grok: 'x-ai', kimi: 'moonshotai' } }), JSON.stringify(e.spelling));
  check('one account, one key; its free tier asks nothing of the workspace', e.oneAccountOneKey === true && e.freeTierGated === false);
}

section('OrcaRouter, as the code had it');
{
  const e = orca();
  check('its base URL, the one the dispatcher used before the table', e.baseURL === 'https://api.orcarouter.ai/v1', e.baseURL);
  check('its deployment key', e.envKey === 'ORCAROUTER_API_KEY', e.envKey);
  check('its key hint and keys page', e.keyHint === 'sk-orca-…' && e.console === 'https://www.orcarouter.ai/console', `${e.keyHint} ${e.console}`);
  const shape = PROVIDER_SHAPES.find(([id]) => id === 'orcarouter')?.[1];
  check('its key shape is the one the browser reads', !!shape && e.keyShape === shape);
  check('  an sk-orca- key fits it, an OpenRouter key does not', !!e.keyShape?.test('sk-orca-abcdef0123') && !e.keyShape?.test(`sk-or-v1-${'a1'.repeat(32)}`));
  check('  and a key without it is refused in its box', e.strictKeyShape === true);
  check('its catalogue is /models, without a key, filled in from its two other lists (models.js)', e.models?.path === '/models' && e.models?.needsKey === false && e.models?.details === 'https://api.orcarouter.ai/api/pricing' && e.models?.freePackage === 'https://api.orcarouter.ai/api/free-package/public', JSON.stringify(e.models));
  check('free is the price and only the price', e.isFree?.({ id: 'a/b-free', priceIn: 0, priceOut: 0 }) === true && e.isFree?.({ id: 'a/b-free', priceIn: 0.1, priceOut: 0 }) === false);
  check('it may not receive Google data: no per-request switch', e.mayReceiveGoogleData === false);
  check('it is offered in Settings', e.offeredInSettings === true);
  check('its free limits: per day, from 00:00 UTC', same(e.limits, { kind: 'daily', resetsAt: '00:00Z' }), JSON.stringify(e.limits));
  check('its guide', same(e.guide, { clip: 'keys/orcarouter', page: 'www.orcarouter.ai/console', steps: ['open', 'signin', 'create', 'copy', 'paste'] }), JSON.stringify(e.guide));
  // DOCS (Task 2c): orca_privacy_training-policies.md, https://docs.orcarouter.ai/privacy/training-policies, "OrcaRouter never trains
  // on your prompts or responses" — and in the same breath, that a provider's training is that provider's policy; and
  // orca_operations_data-handling.md, https://docs.orcarouter.ai/operations/data-handling: content kept only with request logging on,
  // request metadata 13 months. Nothing states the free models' terms.
  check('its policy row: a gateway that does not train itself, from its own page', e.policy?.tier === 'gateway' && e.policy?.source === 'https://docs.orcarouter.ai/privacy/training-policies' && e.policy?.quote === 'never trains on your prompts or responses');
  {
    const { vi } = await import('../public/js/locales/vi.js');
    const { en } = await import('../public/js/locales/en.js');
    const said = { en: en['route.tier.gateway'] || '', vi: vi['route.tier.gateway'] || '' };
    const { routeFor } = await import('../server/dataRoute.js');
    check('  its note says both halves: it does not train itself, and the model\'s provider has its own terms', /does not train on it itself/.test(said.en) && /model's own provider handles it under that provider's terms/.test(said.en) && /không dùng nội dung để huấn luyện/.test(said.vi) && /Nhà cung cấp của model xử lý theo điều khoản riêng/.test(said.vi), JSON.stringify(said));
    // Review item 5: the page names three captures a workspace may turn on (request logging, session-grade capture, a guardrail's raw
    // content), media results held until collected, and a truncated error in the request metadata.
    check('    and what it keeps: words only if the workspace turns on a capture, a picture or video until collected, each request\'s details with a short error 13 months; and that the free models\' terms are not stated', /only if the key's workspace turns on a capture, such as request logging/.test(said.en) && /picture or video it made until it is collected/.test(said.en) && /a short error\) for 13 months/.test(said.en) && /free models are not stated/.test(said.en) && /bật một chế độ ghi lại, như ghi nhật ký yêu cầu/.test(said.vi) && /cho đến khi được lấy về/.test(said.vi) && /một đoạn lỗi ngắn\) được giữ 13 tháng/.test(said.vi) && /model miễn phí của cổng này không được nêu/.test(said.vi), said.en);
    check('    never "does not train" on its own: it ends by saying to treat it as kept, and is drawn as a warning', /Treat it as kept\.$/.test(said.en) && /Hãy coi như có lưu\.$/.test(said.vi) && routeFor({ entry: { provider: 'orcarouter', model: 'a/b' } }).tier === 'gateway' && routeFor({ entry: { provider: 'orcarouter', model: 'a/b' } }).warn === true);
  }
  check('  and Google data still goes nowhere near it', e.mayReceiveGoogleData === false);
  check('it is asked to say what a call cost, on every request', e.headers?.()['X-OrcaRouter-Include-Cost'] === 'true' && e.headers?.()['X-Title'] === 'Ephapse');
  check('the prompt cache is marked on content blocks (Task 2c), no data policy, nothing replayed', e.markCache === 'blocks' && e.dataPolicy === false && e.replaysReasoning === false);
  check('its dial is `reasoning_effort`, and DeepSeek and GLM are a switch', e.effortParam === 'reasoning_effort' && ['deepseek/deepseek-v4.1-flash-free', 'z-ai/glm-5.3-flash-free', 'thudm/glm-4'].every((m) => e.thinkingSwitch?.test(m)) && !e.thinkingSwitch?.test('openai/gpt-5.6-terra'));
  check('a free variant is spelled `-free`, its makers by the canonical names', same(e.spelling, { free: '-free', makers: {} }), JSON.stringify(e.spelling));
  check('its free tier refuses a workspace that has not paid enough; keys are not one-per-account', e.freeTierGated === true && e.oneAccountOneKey === false);
}

section('each refusal read in plain kinds, agreeing with how the key loop grades it');
{
  const { classify } = await import('../server/providers/index.js');
  // As the OpenAI SDK hands them over: the status, and the body's `error` on `.error`.
  const failure = (status, error, headers) => Object.assign(new Error(error?.message || 'refused'), { status, error, ...(error?.code ? { code: error.code } : {}), ...(headers ? { headers } : {}) });
  const BUSY = ['RATE_LIMITED', 'UPSTREAM'];
  const cases = [
    ['orcarouter', 'a full free window, with its wait', failure(429, { code: 'free_rate_limited', metadata: { reason: 'err_free_rate', retry_after_seconds: 37 } }), 'busy', 37_000],
    ['orcarouter', 'the free channel saturated', failure(429, { code: 'free_rate_limited', metadata: { reason: 'err_free_rate' } }), 'busy'],
    ['orcarouter', 'the prompt cap', failure(400, { code: 'free_rate_limited', metadata: { reason: 'err_free_prompt_cap' } }), 'refused'],
    ['orcarouter', 'a workspace not yet allowed', failure(429, { code: 'free_rate_limited', metadata: { reason: 'err_free_access_denied' } }), 'refused'],
    ['orcarouter', 'orcarouter/free finding nothing', failure(402, { code: 'free_quota_exhausted' }), 'busy'],
    ['orcarouter', 'a workspace out of credit', failure(402, { code: 'insufficient_user_quota' }), 'refused'],
    ['orcarouter', 'a key refused', failure(401, { message: 'invalid key' }), 'key'],
    ['openrouter', 'a limit', failure(429, { message: 'Rate limit exceeded' }), 'busy'],
    // Task 2c: most of its 402s and 403s say nothing of the key (test/honest-turns.test.mjs, row by row).
    ['openrouter', 'a 402 that names no cause', failure(402, { message: 'Insufficient credits' }), 'unpaid'],
    ['openrouter', 'a 403 that names no cause', failure(403, { message: 'forbidden' }), 'refused'],
    ['openrouter', 'a key refused', failure(401, { message: 'Invalid credentials' }), 'key'],
  ];
  for (const [id, label, err, kind, wait] of cases) {
    const reading = entry(id)?.readsError?.(err.status, { error: err.error });
    const graded = classify(err, id);
    const agrees = kind === 'busy' ? BUSY.includes(graded.kind) : kind === 'refused' ? /^(?:FREE_|REFUSED$)/.test(graded.kind) : kind === 'unpaid' ? graded.kind === 'UNPAID' : graded.kind === 'KEY_DEAD';
    check(`${id}: ${label} reads as ${kind}${wait ? ` after ${wait / 1000}s` : ''}`, reading?.kind === kind && (wait ? reading?.retryAfterMs === wait && graded.retryAfterMs === wait : true) && agrees, `${JSON.stringify(reading)} / ${graded.kind}`);
  }
  check('a refusal neither reads is left to the caller', or().readsError?.(400, { error: { message: 'bad request' } }) === null && orca().readsError?.(500, null) === null);

  // One reader of a provider's words (Task 1 review): the entry's, given the headers too, and
  // `classify` asks it rather than reading OrcaRouter's metadata again.
  const window = orca().readsError?.(429, { error: { code: 'free_rate_limited', metadata: { reason: 'err_free_rate' } } }, new Headers({ 'retry-after': '41' }));
  check('an entry reads the headers it is given: OrcaRouter\'s window from Retry-After alone', window?.kind === 'busy' && window?.retryAfterMs === 41_000, JSON.stringify(window));
  check('  and plain object headers, in any case', orca().readsError?.(429, { error: { metadata: { reason: 'err_free_rate' } } }, { 'Retry-After': '9' })?.retryAfterMs === 9_000);
  const source = read('../server/providers/index.js');
  check('classify reads no provider\'s own words itself: no third copy', !/err_free_|free_quota_exhausted|metadata\?\.reason/.test(source) && /readRefusal\(provider/.test(source), (source.match(/err_free_\w+|free_quota_exhausted|metadata\?\.reason/) || [''])[0]);
  const graded = classify(failure(429, { code: 'free_rate_limited', metadata: { reason: 'err_free_rate' } }, new Headers({ 'retry-after': '41' })), 'orcarouter');
  check('  told whose error it is, it grades by that entry', graded.kind === 'RATE_LIMITED' && graded.retryAfterMs === 41_000, JSON.stringify(graded));
  check('  and an OrcaRouter word on another router\'s error is that router\'s to read, not OrcaRouter\'s', classify(failure(400, { code: 'free_rate_limited', metadata: { reason: 'err_free_prompt_cap' } }), 'openrouter').kind === 'FATAL');
  // Review m7: OrcaRouter's free window as it came live — 429, its reason, 30008 s in the body and the header.
  const live = failure(429, {
    code: 'free_rate_limited',
    type: 'rate_limit_error',
    message: 'Free model capacity is limited right now. Retry shortly, or add credit to skip the queue.',
    metadata: { reason: 'err_free_rate', retry_after_seconds: 30008, buy_credits_url: 'https://www.orcarouter.ai/console/billing' },
  }, new Headers({ 'retry-after': '30008', 'x-should-retry': 'false' }));
  const liveGraded = classify(live, 'orcarouter');
  check('OrcaRouter\'s live free-window refusal is a rest of about 8.3 h for this key', liveGraded.kind === 'RATE_LIMITED' && liveGraded.retryAfterMs === 30_008_000, JSON.stringify(liveGraded));
  check('  read the same without its provider named', classify(live).kind === 'RATE_LIMITED' && classify(live).retryAfterMs === 30_008_000);
  // Review m3: a retry-after-ms of nothing, or of more than a day, is no answer: Retry-After is read instead.
  const headersOf = (bag) => (name) => bag[name] ?? null;
  const zeroMs = registry.statedWait?.(headersOf({ 'retry-after-ms': '0', 'retry-after': '30' }));
  const absurdMs = registry.statedWait?.(headersOf({ 'retry-after-ms': String(3 * 86_400_000), 'retry-after': '30' }));
  const fineMs = registry.statedWait?.(headersOf({ 'retry-after-ms': '4800', 'retry-after': '5' }));
  check('a retry-after-ms of 0 or past a day falls back to Retry-After; a sane one is preferred', zeroMs === 30_000 && absurdMs === 30_000 && fineMs === 4_800, JSON.stringify([zeroMs, absurdMs, fineMs]));
  // Review M8: metadata an SDK or a caller put on the error itself, beside no `.error`, is read too.
  const beside = Object.assign(new Error('Free model capacity is limited right now.'), { status: 429, metadata: { reason: 'err_free_rate', retry_after_seconds: 11 } });
  const besideGraded = classify(beside, 'orcarouter');
  check('  OrcaRouter\'s metadata on the error itself, not under `.error`, is read as its own', besideGraded.kind === 'RATE_LIMITED' && besideGraded.retryAfterMs === 11_000, JSON.stringify(besideGraded));
  const { __testing: dispatcher } = await import('../server/providers/index.js');
  check('  refusalBody merges it under `error`, and keeps a code beside it', same(dispatcher.refusalBody?.(Object.assign(new Error('x'), { code: 'free_quota_exhausted', metadata: { reason: 'r' } })), { error: { metadata: { reason: 'r' }, code: 'free_quota_exhausted' } }), JSON.stringify(dispatcher.refusalBody?.(beside)));
}

section('what each module reads from the table is what it said before');
{
  check('PROVIDERS keeps its order, the table\'s after the first-party three', Object.keys(PROVIDERS).join() === 'anthropic,openai,google,openrouter,orcarouter,runcrate,coarena', Object.keys(PROVIDERS).join());
  for (const id of ids()) {
    const e = entry(id);
    check(`  ${id}: label, key hint and keys page, and nothing more (it goes to the browser as is)`, !!e && same(PROVIDERS[id], { label: e.label, keyHint: e.keyHint, console: e.console }), JSON.stringify(PROVIDERS[id]));
  }
  check('Settings draws the same rows', Object.keys(keyProviderMeta({})).join() === 'google,openrouter,orcarouter,runcrate,coarena', Object.keys(keyProviderMeta({})).join());

  const { mayReceiveGoogleData } = await import('../server/googleData.js');
  check('Google data: Anthropic, OpenAI and OpenRouter, never Gemini or OrcaRouter', ['anthropic', 'openai', 'openrouter'].every(mayReceiveGoogleData) && !['google', 'orcarouter', 'nope'].some(mayReceiveGoogleData));
  check('  each router as its entry says', ids().length > 0 && ids().every((id) => mayReceiveGoogleData(id) === entry(id).mayReceiveGoogleData));
  // A closed set: a provider joins it only by changing this line, never by a new entry's default.
  const receivers = ids().filter((id) => entry(id).mayReceiveGoogleData);
  check('  and of the table, only OpenRouter may receive it', same(receivers, ['openrouter']), JSON.stringify(receivers));
  // The Google-data path forces Strict only where `dataPolicy` is true (providers/index.js streamCompletion).
  const unguarded = ids().filter((id) => entry(id).mayReceiveGoogleData && !entry(id).dataPolicy);
  check('  each that may receives it as Strict, because it takes a data policy', ids().length > 0 && unguarded.length === 0, unguarded.join(', '));

  const routes = await import('../server/modelRoutes.js');
  check('the routers a model is reached through', same(routes.ROUTERS, ['openrouter', 'orcarouter']), JSON.stringify(routes.ROUTERS));
  check('  each spelled its own way', routes.routesOf('openrouter/x-ai/grok-4:free').orcarouter === 'orcarouter/grok/grok-4-free' && routes.routesOf('orcarouter/kimi/k3').openrouter === 'openrouter/moonshotai/k3' && routes.routesOf('orcarouter/grok/grok-9').openrouter === 'openrouter/x-ai/grok-9' && routes.routesOf('openrouter/moonshotai/kimi-k2').orcarouter === 'orcarouter/kimi/kimi-k2', JSON.stringify(routes.routesOf('openrouter/x-ai/grok-4:free')));
  check('  the same model under both spellings is one', routes.canonicalModel('x-ai/grok-4:free') === 'grok/grok-4' && routes.canonicalModel('grok/grok-4-free') === 'grok/grok-4' && routes.canonicalModel('moonshotai/k3') === 'kimi/k3' && routes.canonicalModel('lab/x') === 'lab/x');
  check('  a free variant by either mark', routes.isFreeSpelling('a/b:free') && routes.isFreeSpelling('a/b-FREE') && !routes.isFreeSpelling('a/b'));
  check('  and a first-party model has no route', same(routes.routesOf('anthropic/claude-opus-5'), {}) && same(routes.routesOf('google/gemini-pro-latest'), {}));

  const { isLibraryModel } = await import('../server/modelRetirement.js');
  check('the library is the table\'s models', isLibraryModel({ provider: 'openrouter' }) && isLibraryModel({ id: 'orcarouter/a/b' }) && isLibraryModel({ id: 'coarena/gpt-6-luna' }) && isLibraryModel({ provider: 'runcrate' }) && !isLibraryModel({ provider: 'google' }) && !isLibraryModel({ id: 'anthropic/x' }));

  const { __testing: library } = await import('../server/models.js');
  check('the catalogue is read from each provider\'s /models, the routers\' as before', same(library.CATALOGUE_SOURCES, [
    { provider: 'openrouter', url: 'https://openrouter.ai/api/v1/models', needsKey: false },
    { provider: 'orcarouter', url: 'https://api.orcarouter.ai/v1/models', needsKey: false },
    { provider: 'runcrate', url: 'https://api.runcrate.ai/v1/models', needsKey: false },
    { provider: 'coarena', url: 'https://coarena.ai/api/v1/models', needsKey: false },
  ]), JSON.stringify(library.CATALOGUE_SOURCES));
  {
    // Every list is open today (checked 2026-11-23); one that needs a key is read on the deployment's.
    const open = library.readableSources?.(undefined, {}).map((s) => s.provider) || [];
    const needing = [{ provider: 'runcrate', url: 'https://api.runcrate.ai/v1/models', needsKey: true }];
    const without = library.readableSources?.(needing, {}) || ['x'];
    const withKey = library.readableSources?.(needing, { RUNCRATE_API_KEY: 'rc_live_registry_placeholder' })?.[0];
    check('  every list is read with no key, and one that needs a key on the deployment\'s, or skipped', same(open, ids()) && without.length === 0 && withKey?.headers?.Authorization === 'Bearer rc_live_registry_placeholder', JSON.stringify(open));
  }
  check('  and a row is free by its price, whatever the router', library.normalise({ id: 'a/b:free', pricing: { prompt: '0.000001', completion: '0.000001' } }, 'openrouter').isFree === false && library.normalise({ id: 'a/b', pricing: { request: '0' } }, 'orcarouter').isFree === true);

  const intake = await import('../server/keyIntake.js');
  check('a pasted key is recognised by the router\'s shape', intake.recognise('sk-orca-abcdef0123')?.id === 'orcarouter' && intake.recognise(`sk-or-v1-${'a1'.repeat(32)}`)?.id === 'openrouter');
  const refusal = async (box) => intake.intakeKey('u-registry', box, 'not-a-key-at-all').then(() => 'kept', (err) => err.message);
  check('  a shapeless key is refused in either box, in the same words', (await refusal('openrouter')) === 'That does not look like an OpenRouter key — those begin sk-or-v1-.' && (await refusal('orcarouter')) === 'That does not look like an OrcaRouter key — those begin sk-orca-.', await refusal('orcarouter'));

  const asked = [];
  const answer = (routes) => async (url, init) => {
    asked.push(`${url} ${init?.headers?.Authorization || ''}`);
    const [status, body] = routes[String(url)] || [404, {}];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  const openKey = await intake.inspectKey('openrouter', 'sk-or-v1-k', { fetchImpl: answer({ 'https://openrouter.ai/api/v1/key': [200, { data: { organization_id: 'org-1', is_free_tier: false } }] }) });
  check('OpenRouter\'s key check asks /api/v1/key, with the key', asked.join() === 'https://openrouter.ai/api/v1/key Bearer sk-or-v1-k', asked.join());
  check('  and keeps a hash of the account and whether it ever paid', openKey.ok === true && openKey.paid === true && typeof openKey.account === 'string' && openKey.account.length === 22 && !openKey.account.includes('org-1'), JSON.stringify(openKey));
  check('  a refused key is refused', (await intake.inspectKey('openrouter', 'k', { fetchImpl: answer({ 'https://openrouter.ai/api/v1/key': [401, {}] }) })).ok === false);
  asked.length = 0;
  const wallet = await intake.inspectKey('orcarouter', 'sk-orca-k', { fetchImpl: answer({ 'https://api.orcarouter.ai/v1/tools/balance': [200, { data: { wallet_usd: 25, spendable_usd: 5 } }] }) });
  check('OrcaRouter\'s asks the wallet first', asked[0] === 'https://api.orcarouter.ai/v1/tools/balance Bearer sk-orca-k' && asked.length === 1, asked.join(' | '));
  check('  and a wallet past the rung is the upper rung', wallet.ok === true && wallet.paid === true && wallet.freeTier === 'high', JSON.stringify(wallet));
  asked.length = 0;
  const ceiling = await intake.inspectKey('orcarouter', 'sk-orca-k', { fetchImpl: answer({ 'https://api.orcarouter.ai/v1/dashboard/billing/subscription': [200, { hard_limit_usd: 6 }] }) });
  check('  with no wallet, the billing summary', asked[1] === 'https://api.orcarouter.ai/v1/dashboard/billing/subscription Bearer sk-orca-k' && ceiling.ok === true && ceiling.paid === true && ceiling.freeTier === null, `${asked.join(' | ')} ${JSON.stringify(ceiling)}`);
  const orcaAt = (status) => intake.inspectKey('orcarouter', 'k', { fetchImpl: answer({ 'https://api.orcarouter.ai/v1/dashboard/billing/subscription': [status, {}] }) });
  check('  and a refused one is refused', (await orcaAt(401)).ok === false);
  // Task 2b, review I-7: its cycle limit is a 403 too, on a key that is good.
  check('  while a 403 says nothing of the key', (await orcaAt(403)).ok === null);
  check('the OrcaRouter readings kept their names', typeof registry.orcaBalance === 'function' && registry.orcaBalance({ hard_limit_usd: 6 }) === 6 && same(registry.orcaWallet?.({ data: { wallet_usd: 20, spendable_usd: 5.83 } }), { wallet: 20, spendable: 5.83 }) && same(registry.orcaStanding?.(25), { paid: true, freeTier: 'high' }));

  const wire = await import('../server/providers/openaiCompatible.js');
  check('OpenRouter is sent its own `reasoning` object', same(wire.reasoningParams({ router: 'openrouter', model: 'lab/x', entry: {}, effort: 'high' }), { reasoning: { effort: 'high' } }));
  check('  OrcaRouter `reasoning_effort`, and its DeepSeek a switch', same(wire.reasoningParams({ router: 'orcarouter', model: 'openai/gpt-5.6-terra', entry: {}, effort: 'low' }), { reasoning_effort: 'low' }) && same(wire.reasoningParams({ router: 'orcarouter', model: 'deepseek/deepseek-v4.1-flash-free', entry: {}, effort: 'low' }), { thinking: { type: 'disabled' } }));
  check('  and OpenAI itself, with no router, the plain dial', same(wire.reasoningParams({ router: undefined, model: 'gpt-5', entry: {}, effort: 'medium' }), { reasoning_effort: 'medium' }));
  check('Strict is a data policy on OpenRouter, and nothing anywhere else', same(wire.privacyParams({ router: 'openrouter', privacy: 'strict' }), { provider: { data_collection: 'deny', zdr: true } }) && same(wire.privacyParams({ router: 'orcarouter', privacy: 'strict' }), {}) && same(wire.privacyParams({ router: 'openrouter', privacy: 'standard' }), {}));

  const { tierFor, PROVIDER_POLICIES } = await import('../server/dataRoute.js');
  check('what a route promises: zero retention only as Strict on OpenRouter', tierFor({ provider: 'openrouter', model: 'a/b' }, 'strict') === 'zero_retention' && tierFor({ provider: 'orcarouter', model: 'a/b' }, 'strict') === 'gateway' && tierFor({ provider: 'openrouter', model: 'a/b' }) === 'by_endpoint');
  check('  the policy table keeps its order, the table\'s rows from their entries', Object.keys(PROVIDER_POLICIES).join() === 'anthropic,openai,google,openrouter,orcarouter,runcrate,coarena' && ids().length > 0 && ids().every((id) => same(PROVIDER_POLICIES[id], entry(id).policy)), Object.keys(PROVIDER_POLICIES).join());
  check('  each row its own day read, the table\'s the oldest of them', Object.values(PROVIDER_POLICIES).every((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.checked)) && (await import('../server/dataRoute.js')).POLICIES_CHECKED === '2026-11-06' && PROVIDER_POLICIES.coarena.checked === '2026-11-23', JSON.stringify(Object.values(PROVIDER_POLICIES).map((row) => row.checked)));

  const { lendableUnder } = await import('../server/vision.js');
  check('a picture is lent under Strict only through OpenRouter', lendableUnder('strict', 'openrouter') && !lendableUnder('strict', 'orcarouter') && lendableUnder('standard', 'orcarouter'));

  const { orcaHeaders } = await import('../server/providers/index.js');
  check('orcaHeaders, which the probe script uses, is the entry\'s', same(orcaHeaders(), orca().headers?.()), JSON.stringify(orcaHeaders()));
}

/*
 * The fields above are only worth what reaches the wire. Read back from the table, a dispatcher
 * that sent OpenRouter's headers and cache marker to every router, or replayed reasoning to
 * any, passed every check before this one — and OrcaRouter, without its cost header, would
 * have had every turn priced from our own table, peak hours and all. So each router's request
 * is caught at `fetch` (the OpenAI SDK makes its client per call, and takes the global then)
 * and read as the router would read it.
 */
let wireStore = null;
section('what each router is actually sent');
{
  const { initStore } = await import('../server/store/index.js');
  wireStore = await initStore();
  const { setApiKey } = await import('../server/settings.js');
  const { streamCompletion } = await import('../server/providers/index.js');
  const uid = 'u-registry-wire';
  await wireStore.createUser({ id: uid, email: 'wire@example.com', name: 'Wire', passwordHash: 'x', role: 'user' });
  const KEYS = {
    openrouter: 'sk-or-v1-wire-suite-placeholder',
    orcarouter: 'sk-orca-wire-suite-placeholder',
    runcrate: 'rc_live_wire_suite_placeholder',
    coarena: 'coarena-wire-suite-placeholder',
  };
  // Said, not thrown: a provider Settings does not know fails its checks below, not the run.
  for (const [id, key] of Object.entries(KEYS)) await setApiKey(uid, id, key).catch((err) => console.log(`  (no ${id} key kept: ${err.message})`));

  const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  // One turn through the real dispatcher: a Claude model (the one family the cache marker is
  // for), Strict asked for, and a tool step behind it carrying OpenRouter's structured reasoning.
  // `conversation`: the chat the turn is part of (agent.js); `user`, `free` and `model`: whose keys, and what is asked of them.
  // `answer`: a request's body to a refusal of it, or nothing for the usual reply.
  const sentTo = async (provider, { conversation = undefined, user = uid, free = false, model = 'anthropic/claude-wire-test', messages = null, answer = null } = {}) => {
    const caught = [];
    const real = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      caught.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body || '{}')) });
      const refused = answer?.(caught.at(-1).body);
      if (refused) return refused;
      return new Response(chunk({ role: 'assistant', content: 'Hi' }) + chunk({}, 'stop') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    let done = null;
    try {
      const events = streamCompletion({
        userId: user,
        entry: { id: `${provider}/${model}`, provider, model, label: 'Wire', context: 200_000, maxOutput: 8_000, reasoning: true, efforts: 'any', ...(free ? { price: { in: 0, out: 0 } } : {}) },
        system: 'Be brief.',
        messages: messages || [
          { role: 'user', text: 'Read the page.' },
          { role: 'assistant', text: '', toolCalls: [{ id: 'call_1', name: 'web_fetch', input: { url: 'https://a.example' } }], raw: { openrouter: { reasoningDetails: [{ type: 'reasoning.text', text: 'Reading it first.', index: 0 }] } } },
          { role: 'tool', results: [{ toolCallId: 'call_1', content: 'The page says hello.' }] },
        ],
        privacy: 'strict',
        maskPersonal: false,
        effort: 'high',
        ...(conversation !== undefined ? { conversation } : {}),
      });
      for await (const event of events) if (event.type === 'done') done = event;
    } catch (err) {
      caught.push({ error: String(err?.message || err) });
    } finally {
      globalThis.fetch = real;
    }
    return { caught, done };
  };

  const toOr = await sentTo('openrouter');
  const toOrca = await sentTo('orcarouter');
  const [a] = toOr.caught;
  const [b] = toOrca.caught;
  const ok = !!a?.body && !!b?.body && toOr.caught.length === 1 && toOrca.caught.length === 1;
  check('one request each, and each turn finishes', ok && !!toOr.done && !!toOrca.done, JSON.stringify([toOr.caught.map((c) => c.error || c.url), toOrca.caught.map((c) => c.error || c.url)]));
  if (ok) {
    check('  to each router\'s own `/chat/completions`', a.url === `${or().baseURL}/chat/completions` && a.url === 'https://openrouter.ai/api/v1/chat/completions' && b.url === `${orca().baseURL}/chat/completions` && b.url === 'https://api.orcarouter.ai/v1/chat/completions', `${a.url} ${b.url}`);
    check('  on each router\'s own key', a.headers.get('authorization') === `Bearer ${KEYS.openrouter}` && b.headers.get('authorization') === `Bearer ${KEYS.orcarouter}`);
    const referer = process.env.PUBLIC_URL || 'https://github.com/';
    check('the attribution headers go to both', [a, b].every((r) => r.headers.get('http-referer') === referer && r.headers.get('x-title') === 'Ephapse'), JSON.stringify([a.headers.get('x-title'), b.headers.get('x-title')]));
    check('the cost header goes to OrcaRouter only', b.headers.get('x-orcarouter-include-cost') === 'true' && a.headers.get('x-orcarouter-include-cost') === null, JSON.stringify([a.headers.get('x-orcarouter-include-cost'), b.headers.get('x-orcarouter-include-cost')]));
    // DOCS (Task 2c): OrcaRouter passes Claude's `cache_control` "on content blocks" through unchanged, and documents no marker on
    // the whole request (orca_privacy_prompt-cache.md, https://docs.orcarouter.ai/privacy/prompt-cache). So OpenRouter gets its own
    // whole-request marker, OrcaRouter the blocks — the system prompt, and the last message before the newest that has words.
    const marks = (r) => r.body.messages.map((m) => (Array.isArray(m.content) && m.content.some((part) => same(part.cache_control, { type: 'ephemeral' })) ? m.role : null)).filter(Boolean);
    check('a Claude model\'s prompt cache: OpenRouter\'s whole-request marker, and only there', same(a.body.cache_control, { type: 'ephemeral' }) && b.body.cache_control === undefined && marks(a).length === 0, JSON.stringify([a.body.cache_control, b.body.cache_control, marks(a)]));
    check('  OrcaRouter\'s on blocks: the system prompt, and the question before the step that only called a tool', same(marks(b), ['system', 'user']) && b.body.messages[0].content[0].text.startsWith('Be brief.') && b.body.messages.at(-1).role === 'tool' && typeof b.body.messages.at(-1).content === 'string', JSON.stringify(marks(b)));
    check('under Strict, the data policy goes to OpenRouter only', same(a.body.provider, { data_collection: 'deny', zdr: true }) && b.body.provider === undefined && !JSON.stringify(b.body).includes('zdr'), JSON.stringify([a.body.provider, b.body.provider]));
    check('OpenRouter is asked for `reasoning`, OrcaRouter for `reasoning_effort`', same(a.body.reasoning, { effort: 'high' }) && !('reasoning_effort' in a.body) && b.body.reasoning_effort === 'high' && !('reasoning' in b.body), JSON.stringify([a.body.reasoning, a.body.reasoning_effort, b.body.reasoning, b.body.reasoning_effort]));
    const replayed = (r) => r.body.messages.some((m) => Array.isArray(m.reasoning_details) && m.reasoning_details.length);
    check('stored reasoning is replayed to OpenRouter only', replayed(a) && !replayed(b) && !JSON.stringify(b.body).includes('reasoning_details'));
  }

  // The two added are plain OpenAI-compatible hosts: none of the routers' habits reaches them.
  for (const id of ['runcrate', 'coarena']) {
    const { caught, done } = await sentTo(id);
    const [r] = caught;
    const ok1 = !!r?.body && caught.length === 1 && !!done;
    check(`${id}: one request, to its own /chat/completions, on its own key, and the turn finishes`, ok1 && r.url === `${entry(id).baseURL}/chat/completions` && r.headers.get('authorization') === `Bearer ${KEYS[id]}`, JSON.stringify(caught.map((c) => c.error || c.url)));
    if (!ok1) continue;
    check(`${id}:   Runcrate told to keep no log of it, CoArena told nothing`, r.headers.get('x-runcrate-log') === (id === 'runcrate' ? 'off' : null));
    check(`${id}:   no attribution or cost header, no cache marker, no data policy`, r.headers.get('x-title') === null && r.headers.get('http-referer') === null && r.headers.get('x-orcarouter-include-cost') === null && !JSON.stringify(r.body).includes('cache_control') && r.body.provider === undefined);
    check(`${id}:   the standard dial for a model that reasons, and no reasoning replayed`, r.body.reasoning_effort === 'high' && !('reasoning' in r.body) && !JSON.stringify(r.body).includes('reasoning_details'), JSON.stringify([r.body.reasoning, r.body.reasoning_effort]));
  }

  /*
   * The conversation a turn is part of (Task 2c, addendum E; DOCS: OpenRouter's or_guides_best-practices_prompt-caching.md,
   * https://openrouter.ai/docs/guides/best-practices/prompt-caching, "Using `session_id` for sticky sessions": a top-level body field,
   * at most 256 characters; OrcaRouter's orca_routing_session-affinity.md, https://docs.orcarouter.ai/routing/session-affinity: the
   * header `X-OrcaRouter-Session-Id`). On a person's own key, the chat's id; on the deployment's, a keyed hash of it; with none, nothing.
   */
  const { sessionFor } = await import('../server/providers/index.js');
  const CHAT = '3f1c2a9e-7d4b-4a51-9a39-0d6f1e2b7c10';
  const sessionIn = (r) => ({ body: r?.body?.session_id ?? null, header: r?.headers?.get('x-orcarouter-session-id') ?? null });
  {
    const [toOr1] = (await sentTo('openrouter', { conversation: CHAT })).caught;
    const [toOrca1] = (await sentTo('orcarouter', { conversation: CHAT })).caught;
    check('on an own key, OpenRouter is told the chat\'s id as `session_id` in the body, and no header', same(sessionIn(toOr1), { body: CHAT, header: null }), JSON.stringify(sessionIn(toOr1)));
    check('  OrcaRouter, as its `X-OrcaRouter-Session-Id` header, and nothing in the body', same(sessionIn(toOrca1), { body: null, header: CHAT }) && !('session_id' in (toOrca1?.body || {})), JSON.stringify(sessionIn(toOrca1)));
    for (const id of ['runcrate', 'coarena']) {
      const [r] = (await sentTo(id, { conversation: CHAT })).caught;
      check(`  ${id}, which documents neither, is told nothing`, !!r && same(sessionIn(r), { body: null, header: null }) && !JSON.stringify(r.body).includes(CHAT), JSON.stringify(sessionIn(r)));
    }
    // Review item 6: a session lets an OrcaRouter router move a conversation to a stronger model (its session-affinity page,
    // "Escalation"), so none goes to its routers but the free one, whose models stay free.
    const toRouter = async (model) => sessionIn((await sentTo('orcarouter', { conversation: CHAT, model, free: true })).caught[0]).header;
    check('  but not to an OrcaRouter router that may move it to a stronger model; the free router still is told', (await toRouter('orcarouter/free')) === CHAT && (await toRouter('orcarouter/auto')) === null && (await toRouter('orcarouter/fusion-mini')) === null && (await toRouter('orcarouter/my-team-router')) === null && (await toRouter('tencent/hy4-preview-free')) === CHAT);
    const [none] = (await sentTo('openrouter', { conversation: null })).caught;
    const [unsaid] = (await sentTo('orcarouter')).caught;
    check('  a private chat, or a request that is part of none, is told nothing either', !!none && !!unsaid && same(sessionIn(none), { body: null, header: null }) && same(sessionIn(unsaid), { body: null, header: null }));
  }
  {
    // The deployment's own keys, for an account with none, on a free model (the only kind they run). An administrator: since
    // Task 5b only guests, administrators and paid plans ride them, and an ordinary account never reaches them.
    const rider = 'u-registry-wire-rider';
    await wireStore.createUser({ id: rider, email: 'rider@example.com', name: 'Rider', passwordHash: 'x', role: 'admin' });
    const had = { or: process.env.OPENROUTER_API_KEY, orca: process.env.ORCAROUTER_API_KEY };
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-wire-deployment-placeholder';
    process.env.ORCAROUTER_API_KEY = 'sk-orca-wire-deployment-placeholder';
    try {
      const ask = async (provider, conversation) => (await sentTo(provider, { conversation, user: rider, free: true, model: 'lab/wire-free' })).caught[0];
      const first = await ask('openrouter', CHAT);
      const again = await ask('openrouter', CHAT);
      const other = await ask('openrouter', 'a-different-chat');
      const orca = await ask('orcarouter', CHAT);
      const sent = sessionIn(first).body;
      check('on the deployment\'s key, the request goes on that key', first?.headers.get('authorization') === `Bearer ${process.env.OPENROUTER_API_KEY}`);
      check('  and OpenRouter is told a keyed hash of the chat, never the chat\'s id', typeof sent === 'string' && /^[\w-]{32}$/.test(sent) && sent !== CHAT && !JSON.stringify(first.body).includes(CHAT) && sent === sessionFor(CHAT, true), sent);
      check('  the same for every turn of that chat, another for another chat', sessionIn(again).body === sent && sessionIn(other).body !== sent && typeof sessionIn(other).body === 'string');
      check('  and OrcaRouter is told the same hash in its header', sessionIn(orca).header === sent && !('session_id' in (orca?.body || {})), JSON.stringify(sessionIn(orca)));
      check('  which is keyed by the server\'s secret: another secret, another value; without one, nothing', sessionFor(CHAT, true, 'another-secret') !== sent && sessionFor(CHAT, true, '') === null);
    } finally {
      for (const [name, value] of [['OPENROUTER_API_KEY', had.or], ['ORCAROUTER_API_KEY', had.orca]]) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }
  {
    // OrcaRouter's two cache directives (DOCS, orca_privacy_prompt-cache.md, https://docs.orcarouter.ai/privacy/prompt-cache:
    // "`prompt_cache_key` … Yes, unchanged" for OpenAI, "`cache_control` on content blocks … Yes, unchanged" for Anthropic), and the
    // conversation as it is stored, which no request writes to. The live effect needs a paid model: UNVERIFIED.
    const stored = [
      { role: 'user', text: 'Question one.' },
      { role: 'assistant', text: 'Answer one.' },
      { role: 'user', text: 'Question two.', parts: [{ type: 'image', mime: 'image/png', data: 'iVBORw0KGgo=' }] },
    ];
    const before = JSON.stringify(stored);
    const [claude] = (await sentTo('orcarouter', { conversation: CHAT, messages: stored })).caught;
    const roles = (r) => r.body.messages.map((m) => (Array.isArray(m.content) && m.content.some((part) => part.cache_control) ? `${m.role}:${m.content.at(-1).text ?? m.content.at(-1).type}` : null)).filter(Boolean);
    check('a Claude model through OrcaRouter: the system prompt and the answer before the newest question are marked, the newest is not', same(roles(claude), ['system:Be brief.', 'assistant:Answer one.']) && !claude.body.messages.at(-1).content.some((part) => part.cache_control) && claude.body.prompt_cache_key === undefined, JSON.stringify(roles(claude)));
    check('  and the conversation as it is stored is the same after as before', JSON.stringify(stored) === before);
    const gpt = async (provider, conversation, user = uid) => (await sentTo(provider, { conversation, messages: stored, model: 'openai/gpt-wire-test', user })).caught[0];
    const orcaGpt = await gpt('orcarouter', CHAT);
    check('an OpenAI model through OrcaRouter is given the conversation as its `prompt_cache_key`, and no block marker', orcaGpt?.body.prompt_cache_key === CHAT && !JSON.stringify(orcaGpt.body).includes('cache_control'), String(orcaGpt?.body.prompt_cache_key));
    check('  none without a conversation', (await gpt('orcarouter', null))?.body.prompt_cache_key === undefined);
    check('  and none through OpenRouter, whose `session_id` is the key it reads first', (await gpt('openrouter', CHAT))?.body.prompt_cache_key === undefined);
    const [gemini] = (await sentTo('orcarouter', { conversation: CHAT, messages: stored, model: 'google/gemini-wire-test' })).caught;
    check('  a Gemini model through OrcaRouter is marked by neither (its directive is `cachedContent`, not sent)', !!gemini && !JSON.stringify(gemini.body).includes('cache_control') && gemini.body.prompt_cache_key === undefined);
    for (const id of ['runcrate', 'coarena']) {
      const [r] = (await sentTo(id, { conversation: CHAT, messages: stored })).caught;
      check(`  ${id}: neither, on a Claude model`, !!r && !JSON.stringify(r.body).includes('cache_control') && r.body.prompt_cache_key === undefined);
    }
  }
  {
    // Review I-2: from the third step of a tool loop, what lies before the newest is a tool's result or an assistant turn with no
    // words. Neither is marked: OrcaRouter's page speaks of content blocks, not of tool results.
    const call = (i) => ({ id: `call_${i}`, name: 'web_fetch', input: { url: `https://a.example/${i}` } });
    const loop = (steps, said = '') => [
      { role: 'user', text: 'Read the pages.' },
      ...Array.from({ length: steps }, (_, i) => [
        { role: 'assistant', text: i === 0 ? said : '', toolCalls: [call(i)] },
        { role: 'tool', results: [{ toolCallId: `call_${i}`, content: `Page ${i} says hello.` }] },
      ]).flat(),
    ];
    const marksOf = (r) => (r?.body?.messages || []).map((m) => (Array.isArray(m.content) && m.content.some((part) => part.cache_control) ? m.role : null)).filter(Boolean);
    const toolsMarked = (r) => (r?.body?.messages || []).some((m) => m.role === 'tool' && (Array.isArray(m.content) || JSON.stringify(m).includes('cache_control')));
    const [two] = (await sentTo('orcarouter', { conversation: CHAT, messages: loop(2), model: 'anthropic/claude-wire-loop' })).caught;
    check('two tool steps through OrcaRouter: the system prompt and the question are marked, no tool result', same(marksOf(two), ['system', 'user']) && !toolsMarked(two), JSON.stringify(marksOf(two)));
    const [three] = (await sentTo('orcarouter', { conversation: CHAT, messages: loop(3, 'Reading them now.'), model: 'anthropic/claude-wire-loop' })).caught;
    check('  three, the first with words: the assistant turn with words is marked, no tool result and no wordless turn', same(marksOf(three), ['system', 'assistant']) && !toolsMarked(three) && three.body.messages.find((m) => m.role === 'assistant' && Array.isArray(m.content))?.content.at(-1).text === 'Reading them now.', JSON.stringify(marksOf(three)));

    // A request with markers refused as asked is asked once more without them, and a model that then answers is not marked again.
    const refusal = () => new Response(JSON.stringify({ error: { message: 'Invalid request.', code: '' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    const refuseMarked = (body) => (JSON.stringify(body).includes('cache_control') || 'prompt_cache_key' in body ? refusal() : null);
    const stored = loop(2);
    const before = JSON.stringify(stored);
    const first = await sentTo('orcarouter', { conversation: CHAT, messages: stored, model: 'anthropic/claude-wire-nomarks', answer: refuseMarked });
    check('markers refused: asked once more without them, and the turn finishes', first.caught.length === 2 && marksOf(first.caught[0]).length > 0 && !JSON.stringify(first.caught[1]?.body ?? 'cache_control').includes('cache_control') && !!first.done, JSON.stringify(first.caught.map((c) => c.error || marksOf(c))));
    check('  the conversation as stored is the same after both', JSON.stringify(stored) === before);
    const again = await sentTo('orcarouter', { conversation: CHAT, messages: stored, model: 'anthropic/claude-wire-nomarks', answer: refuseMarked });
    check('  and that model is not marked again: one request, as it took it', again.caught.length === 1 && !JSON.stringify(again.caught[0]?.body ?? 'cache_control').includes('cache_control') && !!again.done, String(again.caught.length));
    // Review N-3: that is kept a day from when it was first refused, then the model is marked again.
    const realNow = Date.now;
    try {
      for (const [model, hoursAgo] of [['anthropic/claude-wire-day-old', 25], ['anthropic/claude-wire-hour-old', 1]]) {
        Date.now = () => realNow() - hoursAgo * 3_600_000;
        await sentTo('orcarouter', { conversation: CHAT, messages: stored, model, answer: refuseMarked });
      }
    } finally {
      Date.now = realNow;
    }
    const [dayOld] = (await sentTo('orcarouter', { conversation: CHAT, messages: stored, model: 'anthropic/claude-wire-day-old' })).caught;
    const [hourOld] = (await sentTo('orcarouter', { conversation: CHAT, messages: stored, model: 'anthropic/claude-wire-hour-old' })).caught;
    check('  for a day: refused 25 h ago, it is marked again; refused an hour ago, it is not', marksOf(dayOld).length > 0 && marksOf(hourOld).length === 0, JSON.stringify([marksOf(dayOld), marksOf(hourOld)]));
    const [other] = (await sentTo('orcarouter', { conversation: CHAT, messages: stored, model: 'anthropic/claude-wire-other' })).caught;
    check('  while another model still is', marksOf(other).length > 0);
    const gpt = await sentTo('orcarouter', { conversation: CHAT, messages: stored, model: 'openai/gpt-wire-nokey', answer: refuseMarked });
    check('  the same for an OpenAI model\'s prompt_cache_key', gpt.caught.length === 2 && gpt.caught[0]?.body?.prompt_cache_key === CHAT && !('prompt_cache_key' in (gpt.caught[1]?.body ?? { prompt_cache_key: 1 })) && !!gpt.done);
    const never = await sentTo('orcarouter', { conversation: CHAT, messages: stored, model: 'anthropic/claude-wire-never', answer: refusal });
    check('a request refused with markers and without: two requests, the second unmarked, and the refusal is said', never.caught.filter((c) => c.url).length === 2 && !JSON.stringify(never.caught[1]?.body ?? 'cache_control').includes('cache_control') && !never.done && never.caught.some((c) => /did not take this request/.test(c.error || '')), JSON.stringify(never.caught.map((c) => c.error || marksOf(c))));
    const [marksInnocent] = (await sentTo('orcarouter', { conversation: CHAT, messages: stored, model: 'anthropic/claude-wire-never' })).caught;
    check('  and the markers are not blamed: that model is still marked next time', marksOf(marksInnocent).length > 0);
    // Review N-1: a 400 its provider reads for what it is (DOCS, orca_operations_errors.md, https://docs.orcarouter.ai/operations/errors:
    // `prompt_blocked`, `sensitive_words_detected`, `guardrail_blocked` "Don't retry", `firewall_blocked`, `firewall_approval_pending`
    // "A plain retry just re-holds"), or one about length, is the message's: never sent again without markers.
    const refusedAs = (error) => () => new Response(JSON.stringify({ error }), { status: 400, headers: { 'content-type': 'application/json' } });
    for (const [code, said] of [
      ['prompt_blocked', /OrcaRouter declined this message: a content filter flagged it\./],
      ['sensitive_words_detected', /OrcaRouter declined this message: a content filter flagged it\./],
      ['guardrail_blocked', /A rule set on the OrcaRouter account blocked this message\./],
      ['firewall_blocked', /A rule set on the OrcaRouter account blocked this message\./],
      ['firewall_approval_pending', /A rule set on the OrcaRouter account blocked this message\./],
    ]) {
      const once = await sentTo('orcarouter', { conversation: CHAT, messages: stored, model: `anthropic/claude-wire-${code}`, answer: refusedAs({ message: 'VENDOR-SAYS', type: 'invalid_request_error', code }) });
      check(`a marked request refused ${code}: one request, and said as it is`, once.caught.filter((c) => c.url).length === 1 && once.caught.some((c) => said.test(c.error || '')), JSON.stringify(once.caught.map((c) => c.error || 'request')));
    }
    const long = await sentTo('orcarouter', { conversation: CHAT, messages: stored, model: 'anthropic/claude-wire-too-long', answer: refusedAs({ message: "This model's maximum context length is 200000 tokens. However, your messages resulted in 250000 tokens.", type: 'invalid_request_error', code: 'context_length_exceeded' }) });
    check('  and one refused for its length: one request, said as too long', long.caught.filter((c) => c.url).length === 1 && long.caught.some((c) => /longer than this model takes on OrcaRouter/.test(c.error || '')), JSON.stringify(long.caught.map((c) => c.error || 'request')));
    const plainRouter = await sentTo('openrouter', { conversation: CHAT, messages: stored, model: 'anthropic/claude-wire-or', answer: refusal });
    check('  OpenRouter\'s own marker is not taken off: one request, refused', plainRouter.caught.filter((c) => c.url).length === 1, String(plainRouter.caught.length));
  }
  check('only a chat id is ever sent as it is: anything else, an address or no id at all, is nothing', sessionFor(CHAT, false) === CHAT && sessionFor('someone@example.com', false) === null && sessionFor(null, false) === null && sessionFor('', true) === null && sessionFor('x'.repeat(129), false) === null);
}

section('the browser\'s lists follow the table');
{
  const keys = await import('../public/js/onboarding-keys.js');
  const offered = registry.offeredKeyProviders?.() ?? [];
  check('the key guide has a page for each provider Settings offers', !!keys.GUIDES && same(Object.keys(keys.GUIDES).sort(), [...offered].sort()), JSON.stringify(Object.keys(keys.GUIDES || {})));
  check('  and offers them in an order that holds each once', same([...keys.providerOrder({})].sort(), [...offered].sort()), JSON.stringify(keys.providerOrder({})));
  for (const id of ids()) {
    const e = entry(id);
    const guide = keys.GUIDES?.[id];
    check(`${id}: the guide's hint, page, steps and name are the entry's`, !!guide && guide.hint === e.keyHint && guide.url === e.guide.page && same(guide.steps, e.guide.steps) && keys.NAMES?.[id] === e.label && guide.clip === e.guide.clip, JSON.stringify(guide));
    // A recorded clip is held as before; one not recorded yet says so (`clip: null`), and the key card draws no frame for it (1.36.0).
    if (e.guide.clip === null) {
      check(`${id}:   no recording yet: the key card draws no frame for it, not even a still`, !keys.GUIDES[id].clip && /if \(!guide\.clip\) return '';/.test(read('../public/js/onboarding-keys.js')) && !/POSTER|<img/.test(read('../public/js/onboarding-keys.js')));
    } else {
      check(`${id}:   its clip and still are where the entry says`, fs.existsSync(new URL(`../public/onboarding/${e.guide.clip}.${guide.format}`, import.meta.url)) && fs.existsSync(new URL(`../public/onboarding/${e.guide.clip}.jpg`, import.meta.url)) && /\/onboarding\/keys\/\$\{guide\.id\}/.test(read('../public/js/onboarding-keys.js')));
    }
    check(`${id}:   a model of its own is its guide's`, keys.providerOfModel(`${id}/lab/x`) === id);
  }
  check('every key guide has its recording: the four MP4s of 2026-11-30, and Google\'s WebM', ['openrouter', 'orcarouter', 'runcrate', 'coarena'].every((id) => entry(id).guide.clip === `keys/${id}` && keys.GUIDES[id]?.format === 'mp4') && keys.GUIDES.google?.clip === 'keys/google' && keys.GUIDES.google?.format === 'webm' && fs.existsSync(new URL('../public/onboarding/keys/google.webm', import.meta.url)));
  const browser = await import('../public/js/models.js');
  check('the model browser\'s library is the table', !!browser.LIBRARY && same([...browser.LIBRARY], ids()), JSON.stringify([...(browser.LIBRARY || [])]));
  const html = read('../public/index.html');
  for (const id of ids()) {
    check(`${id}: the model browser names it as the entry does, and has a tab for it`, browser.PROVIDER_LABEL?.[id] === entry(id).label && new RegExp(`data-provider="${id}"[^>]*>${entry(id).label}<`).test(html));
  }
  check('  and draws no tab for a provider the library holds none of', /function showTabs\(status\)/.test(read('../public/js/models.js')) && /btn\.hidden = !counts\[/.test(read('../public/js/models.js')));
  check('every key shape the table states is in the one list both sides read', ids().length > 0 && ids().every((id) => (entry(id).keyShape === null ? !PROVIDER_SHAPES.some(([name]) => name === id) : PROVIDER_SHAPES.some(([name, shape]) => name === id && shape === entry(id).keyShape))));

  // The facts both sides read (public/js/provider-facts.js), and every list the browser keeps of them.
  check('the facts both sides read are the table: same providers, same order', same(PROVIDER_FACTS.map((fact) => fact.id), ids()), JSON.stringify(PROVIDER_FACTS.map((fact) => fact.id)));
  for (const fact of PROVIDER_FACTS) {
    const e = entry(fact.id);
    check(`${fact.id}: its entry is its facts — name, hint, shape, keys page, guide`, !!e && e.label === fact.label && e.keyHint === fact.keyHint && e.keyShape === fact.keyShape && e.console === fact.console && same(e.guide, { clip: fact.guide.clip, page: fact.guide.page, steps: fact.guide.steps }));
    check(`${fact.id}:   its note in Settings is the one its key rule needs`, fact.note === (e?.oneAccountOneKey ? 'keys.oneAccountOneKey' : fact.id === 'orcarouter' ? 'keys.oneWorkspace' : fact.id === 'runcrate' ? 'keys.runcrateBills' : null), String(fact.note));
  }
  // Each list that named providers one by one now reads the facts; none lists a table provider by hand.
  const handListed = (text) => ids().filter((id) => new RegExp(`[{,]\\s*${id}\\s*:\\s*'`).test(text));
  // The guides live in key-guides.js since Task 5c, which the server reads too; onboarding-keys.js takes them from there.
  for (const file of ['public/js/app.js', 'public/js/customize.js', 'public/js/models.js', 'public/js/key-guides.js', 'public/js/key-shapes.js']) {
    const text = read(`../${file}`);
    check(`${file} reads the facts, and lists no provider of the table by hand`, /from '\.\/provider-facts\.js'/.test(text) && handListed(text).length === 0, handListed(text).join(', '));
  }
  check('the Usage page\'s tabs and names reach every provider in the table', /const ORDER = \[\.\.\.new Set\(\[[^\]]*\.\.\.PROVIDER_FACTS\.map/.test(read('../public/js/usage-panel.js')) && /const ROUTER_NAMES = \{ \.\.\.Object\.fromEntries\(PROVIDER_FACTS/.test(read('../public/js/usage-panel.js')));
  check('  the Settings card\'s site and note, and the suggestion picker\'s router name, come from them', /FACT_OF\.get\(key\)\?\.site/.test(read('../public/js/app.js')) && /FACT_OF\.get\(key\)\?\.note/.test(read('../public/js/app.js')) && /const router = Object\.fromEntries\(PROVIDER_FACTS/.test(read('../public/js/app.js')));
  {
    const { vi } = await import('../public/js/locales/vi.js');
    const { en } = await import('../public/js/locales/en.js');
    const words = (id) => [`providers.about.${id}`, `onb.keys.about.${id}`, ...entry(id).guide.steps.map((step) => `onb.keys.step.${step}.${id}`)];
    const missing = ids().flatMap((id) => words(id)).filter((key) => !vi[key] || !en[key]);
    check('every provider\'s card and guide has its words in both languages', missing.length === 0, missing.join(', '));
    // Google's card no longer promises a free tier on every key without saying what it leaves out (Task 2c, Step 6; DOCS, read
    // 2026-11-23 in provider-docs-2026-11-23.md: Pro models, image generation and grounding are not on the free tier).
    const about = { en: en['providers.about.google'] || '', vi: vi['providers.about.google'] || '' };
    check('Google\'s card says what a key without billing leaves out, in both languages', /without billing/.test(about.en) && /Pro models/.test(about.en) && /making pictures/.test(about.en) && /Google Search/.test(about.en) && !/every key has/.test(about.en) && /chưa bật thanh toán/.test(about.vi) && /model Pro/.test(about.vi) && /tạo ảnh/.test(about.vi) && /Google Search/.test(about.vi) && !/key nào cũng có/.test(about.vi), JSON.stringify(about));
    check('  and beside a Google key of their own, that grounding past Google\'s monthly allowance is billed to its project', /billed to this key’s project/.test(en['keys.googleBills'] || '') && /tính tiền vào dự án của key này/.test(vi['keys.googleBills'] || '') && /FACT_OF\.get\(key\)\?\.note \?\? \(status\.own && key === 'google' \? 'keys\.googleBills' : null\)/.test(read('../public/js/app.js')));
  }
}

await wireStore?.close?.();
removeTemp(process.env.DATA_DIR);

console.log(
  failures === 0
    ? `\n\x1b[32mAll provider-registry checks passed (${passed}).\x1b[0m\n`
    : `\n\x1b[31m${failures} check(s) failed, ${passed} passed.\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);

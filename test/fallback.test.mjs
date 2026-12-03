/**
 * Key-fallback suite — the decisions, with no network in sight.
 *
 * `classify` and the cooldown registry are the whole of the judgement: which
 * failures are worth another key, which are worth waiting for, and which are
 * worth reporting immediately. They are pure enough to test directly, which is
 * the point of having pulled them out of the streaming loop.
 *
 * The reason this file exists: a key that died mid-answer ended the turn, and
 * the only way on was for somebody to type "continue" — which worked purely
 * because it started a fresh request where the failure landed before the first
 * token. Nothing tested the middle of an answer, so nothing noticed.
 *
 *   node test/fallback.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTemp } from './lib/tmp.mjs';

process.env.ENCRYPTION_KEY ||= 'fallback-test-encryption-key';
process.env.SESSION_SECRET ||= 'fallback-test-session-secret';
// A real store, in a throwaway directory — the rotation reads the account's
// keys, and stubbing that out would be stubbing out half of what is on trial.
process.env.DATA_DIR = path.join(os.tmpdir(), `ai-remote-fallback-test-${process.pid}`);
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
removeTemp(process.env.DATA_DIR);

const { startChatSpan } = await import('../server/util/genaiSpan.js');
const { __testing } = await import('../server/providers/index.js');
const { classify, waitFrom, headerOf } = __testing;

let failures = 0;
const section = (name) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) failures += 1;
};

/** An SDK error, near enough: the shape both SDKs actually throw. */
const err = (status, message = '', headers = null) =>
  Object.assign(new Error(message), { status, headers });

section('a failure is graded by what it says about the key');
{
  check('429 is a wait, not a dead key', classify(err(429, 'Rate limit exceeded')).kind === 'RATE_LIMITED');
  check('401 is a dead key', classify(err(401, 'Invalid API key')).kind === 'KEY_DEAD');
  check('402 is a dead key', classify(err(402, 'Insufficient credits')).kind === 'KEY_DEAD');
  check('403 is a dead key', classify(err(403, 'Forbidden')).kind === 'KEY_DEAD');
  check('503 is the provider, not the key', classify(err(503, 'Service unavailable')).kind === 'UPSTREAM');
  check('a socket hang up is upstream', classify(err(0, 'socket hang up')).kind === 'UPSTREAM');
  // An error sent inside a stream the provider had already started: no status,
  // and the next attempt usually works.
  check('an error injected mid-stream is upstream', classify(err(undefined, 'JSON error injected into SSE stream')).kind === 'UPSTREAM');
  // The report: free models on OpenRouter answer "Provider returned an empty
  // response" now and then; graded FATAL it ended the turn every time.
  check('an empty response from the provider is retried, not fatal', classify(err(undefined, 'Provider returned an empty response')).kind === 'UPSTREAM');
  check('an overloaded provider is upstream', classify(err(undefined, 'Provider returned error: overloaded')).kind === 'UPSTREAM');
  check('400 is fatal on every key', classify(err(400, 'messages: invalid role')).kind === 'FATAL');
  check('an unknown model is fatal', classify(err(404, 'model not found')).kind === 'FATAL');

  // The old code read 429 and 402 as the same thing. They are not: one wants a
  // few seconds, the other wants a different key, and treating a rate limit as
  // a dead key is what sent a single-key account straight to a hard failure.
  check(
    'a rate limit and an empty wallet are graded differently',
    classify(err(429)).kind !== classify(err(402)).kind,
  );

  // "quota" appears in plenty of 429 messages, so status has to win over the
  // wording, or every rate limit is misread as a spent key.
  check(
    'wording does not override the status',
    classify(err(429, 'You have exceeded your quota')).kind === 'RATE_LIMITED',
  );

  // Some providers say it in prose and attach no status at all.
  check(
    'an invalid key by message alone',
    classify(new Error('Incorrect API key provided')).kind === 'KEY_DEAD',
  );
  // A bare "quota" is a limit until proven otherwise: resting a key for a
  // minute is recoverable, condemning it for the life of the process is not.
  check(
    'a bare quota message rests the key rather than condemning it',
    classify(new Error('Your quota has been exceeded')).kind === 'RATE_LIMITED',
  );
}

section('a provider that goes silent is given up on, and retried');
{
  const { stallGuard } = __testing;
  // Accepts the request, says one word, then nothing — no error, no close.
  async function* silentAfterOne() {
    yield { type: 'text', delta: 'Giờ tôi thu thập' };
    await new Promise(() => {});
  }
  const got = [];
  let failure = null;
  try {
    for await (const ev of stallGuard(silentAfterOne(), { first: 200, between: 60 })) got.push(ev);
  } catch (err) {
    failure = err;
  }
  check('what arrived before the silence is kept', got.length === 1);
  check('the silence ends the attempt instead of hanging the turn', /stalled/.test(failure?.message || ''), failure?.message);
  check('and it is graded as the provider stumbling, so it is retried', classify(failure).kind === 'UPSTREAM');

  async function* steady() {
    for (let i = 0; i < 3; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
      yield { type: 'text', delta: String(i) };
    }
  }
  const all = [];
  for await (const ev of stallGuard(steady(), { first: 200, between: 60 })) all.push(ev);
  check('a provider that keeps talking is left alone', all.length === 3);
}

section('how long to wait comes from the provider, not from a guess');
{
  check('Retry-After in seconds', waitFrom(err(429, '', { 'retry-after': '20' })) === 20_000);
  check('Retry-After is case-insensitive', waitFrom(err(429, '', { 'Retry-After': '5' })) === 5_000);

  const now = Date.UTC(2026, 7, 30, 12, 0, 0);
  check(
    'Retry-After as an HTTP date',
    waitFrom(err(429, '', { 'retry-after': new Date(now + 30_000).toUTCString() }), now) === 30_000,
  );

  // OpenRouter sends epoch milliseconds; others send epoch seconds, and some
  // send a plain duration. Magnitude tells them apart, because the header name
  // does not.
  check(
    'X-RateLimit-Reset as epoch milliseconds',
    waitFrom(err(429, '', { 'x-ratelimit-reset': String(now + 45_000) }), now) === 45_000,
  );
  check(
    'X-RateLimit-Reset as epoch seconds',
    waitFrom(err(429, '', { 'x-ratelimit-reset': String((now + 60_000) / 1000) }), now) === 60_000,
  );
  check(
    'X-RateLimit-Reset as a plain duration',
    waitFrom(err(429, '', { 'x-ratelimit-reset': '15' }), now) === 15_000,
  );

  check('nothing said means nothing known', waitFrom(err(429)) === null);

  // A daily cap resets hours away. Reporting it honestly is the job; holding
  // the request open until midnight is not.
  const tomorrow = waitFrom(err(429, '', { 'x-ratelimit-reset': String(now + 8 * 3600_000) }), now);
  check('a daily cap is reported in full, not clamped', tomorrow === 8 * 3600_000, String(tomorrow));
}

section('a Headers object reads the same as a plain object');
{
  const bag = new Headers({ 'retry-after': '7' });
  check('Headers instance', headerOf(err(429, '', bag), 'retry-after') === '7');
  check('plain object', headerOf(err(429, '', { 'retry-after': '7' }), 'retry-after') === '7');
  check('absent header', headerOf(err(429, '', {}), 'retry-after') === null);
}

section('a key known to be resting is not probed again');
{
  const settings = await import('../server/settings.js');
  const { markKeyLimited, markKeyDead, keyRestingUntil, clearKeyRest } = settings;
  const { isResting } = settings.__testing;

  const uid = 'u-rest';
  clearKeyRest(uid, 'openrouter');

  check('nothing is resting to begin with', keyRestingUntil(uid, 'openrouter') === null);

  const until = Date.now() + 30_000;
  markKeyLimited(uid, 'openrouter', 0, until);
  check('a limited key is resting', isResting(uid, 'openrouter', 0) === true);
  check('its neighbour is not', isResting(uid, 'openrouter', 1) === false);
  check('the soonest reset is reported', keyRestingUntil(uid, 'openrouter') === until);

  // The whole point: the second key rests longer, but the caller is told about
  // the one that frees up first, because that is when work can resume.
  markKeyLimited(uid, 'openrouter', 1, until + 60_000);
  check('the soonest of several is reported', keyRestingUntil(uid, 'openrouter') === until);

  // A cooldown in the past is over. Nothing sweeps it; it simply stops counting.
  markKeyLimited(uid, 'openrouter', 2, Date.now() - 1000);
  check('an elapsed cooldown has lifted', isResting(uid, 'openrouter', 2) === false);

  // A dead key never comes back on its own — no reset time can be right for
  // "this key is invalid", so it rests until the process restarts or the key
  // is edited.
  markKeyDead(uid, 'openrouter', 3);
  check('a dead key stays down', isResting(uid, 'openrouter', 3) === true);
  check('a dead key sets no reset time', keyRestingUntil(uid, 'openrouter') === until);

  // One account resting a key must not rest anybody else's.
  markKeyLimited('u-other', 'openrouter', 0, until);
  clearKeyRest(uid, 'openrouter');
  check('editing the keys clears the slate', isResting(uid, 'openrouter', 0) === false);
  check('and leaves other accounts alone', isResting('u-other', 'openrouter', 0) === true);
  clearKeyRest('u-other', 'openrouter');
}

section('the rotation reacts to what actually came out');
{
  const { initStore } = await import('../server/store/index.js');
  const store = await initStore();
  const { hashPassword } = await import('../server/crypto.js');
  const { streamCompletion } = await import('../server/providers/index.js');
  const { setApiKey, addApiKey, clearKeyRest } = await import('../server/settings.js');

  const uid = 'u-rot';
  await store.createUser({
    id: uid,
    email: 'rot@example.com',
    name: 'Rot',
    passwordHash: await hashPassword('a-sufficiently-long-password'),
    role: 'admin',
  });

  const entry = { provider: 'openrouter', model: 'x/y:free', context: 128_000, maxOutput: 4096 };

  /**
   * Drive the loop with scripted outcomes, one per key it reaches for.
   *
   * `streamOne` and `sleep` are injected the way `runOne` in subagents.js
   * already takes its `stream` — the point is to watch the decisions without a
   * network, and without real seconds passing.
   */
  const drive = async (script, keys = ['key-one', 'key-two'], signal = undefined, model = entry, extra = {}) => {
    await setApiKey(uid, 'openrouter', keys[0]);
    for (const spare of keys.slice(1)) await addApiKey(uid, 'openrouter', spare);
    clearKeyRest(uid, 'openrouter');

    const seen = [];
    const events = [];
    const waits = [];
    const budgets = [];
    const streamOne = async function* (_entry, common) {
      const step = script[seen.length] || { throw: err(500, 'ran off the end of the script') };
      seen.push(common.apiKey);
      budgets.push(common.maxTokens);
      for (const event of step.emit || []) yield event;
      if (step.throw) throw step.throw;
    };
    let error = null;
    try {
      for await (const event of streamCompletion({
        userId: uid,
        entry: model,
        messages: [],
        signal,
        streamOne,
        sleep: async (ms) => waits.push(ms),
        ...extra,
      })) {
        events.push(event);
      }
    } catch (thrown) {
      error = thrown;
    }
    return { seen, events, waits, budgets, error };
  };

  // HAR-004: every attempt is a GenAI span in the log — model, tokens, outcome,
  // time — and never a word of what was said.
  {
    const lines = [];
    const original = { info: console.info, warn: console.warn, log: console.log };
    const capture = (...args) => lines.push(args.map(String).join(' '));
    console.info = capture;
    console.warn = capture;
    console.log = capture;
    let run;
    try {
      run = await drive([
        { throw: err(429, 'Rate limit: your prompt "the-secret-prompt-text" was too long') },
        { emit: [{ type: 'text', delta: 'the-secret-reply-text' }, { type: 'done', stopReason: 'end_turn', usage: { input: 120, output: 7, cacheRead: 100 } }] },
      ]);
    } finally {
      Object.assign(console, original);
    }
    const spans = lines.filter((l) => l.includes('gen_ai.span'));
    check('each attempt is a GenAI span', spans.length === 2 && !run.error, `${spans.length} spans`);
    check('  named by the convention, with the model, tokens and finish reason', /gen_ai\.operation\.name=chat/.test(spans[1]) && /gen_ai\.provider\.name=openrouter/.test(spans[1]) && /gen_ai\.request\.model=x\/y:free/.test(spans[1]) && /gen_ai\.usage\.input_tokens=120/.test(spans[1]) && /gen_ai\.usage\.output_tokens=7/.test(spans[1]) && /gen_ai\.response\.finish_reasons=\["end_turn"\]/.test(spans[1]) && /duration_ms=\d+/.test(spans[1]), spans[1]);
    check('  the refused one with its error type, not its words', /error\.type=429/.test(spans[0]), spans[0]);
    check('  and no content anywhere in them', !lines.some((l) => /the-secret-(prompt|reply)-text/.test(l)), lines.find((l) => /the-secret/.test(l)) || '');
  }

  // The span says the provider's own code beside the status (Task 5): "413" alone hid free_prompt_too_large.
  {
    const lines = [];
    const original = { info: console.info, warn: console.warn, log: console.log };
    const capture = (...args) => lines.push(args.map(String).join(' '));
    console.info = capture;
    console.warn = capture;
    console.log = capture;
    const ended = (error) => {
      lines.length = 0;
      startChatSpan({ provider: 'runcrate', model: 'm/x', maxTokens: 1000 }).end({ error });
      return lines.find((l) => l.includes('gen_ai.span')) || '';
    };
    let nested, flat, spaced, long, bare, other;
    try {
      nested = ended(Object.assign(new Error('Free prompt "the-secret-words" too large'), { status: 413, error: { code: 'free_prompt_too_large', message: 'the-secret-words' } }));
      flat = ended(Object.assign(new Error('x'), { status: 400, code: 'bad_request' }));
      spaced = ended(Object.assign(new Error('x'), { status: 400, error: { code: 'two words here' } }));
      long = ended(Object.assign(new Error('x'), { status: 400, error: { code: 'a'.repeat(65) } }));
      bare = ended(Object.assign(new Error('Free prompt too large'), { status: 413 }));
      other = ended(Object.assign(new Error('x'), { code: 'ECONNRESET' }));
    } finally {
      Object.assign(console, original);
    }
    check('a 413 with free_prompt_too_large is logged as error.type 413 and error.code free_prompt_too_large', /error\.type=413/.test(nested) && /error\.code=free_prompt_too_large/.test(nested), nested);
    check('  never its words', !/the-secret-words/.test(nested), nested);
    check('  a code the error carries itself is read too', /error\.code=bad_request/.test(flat), flat);
    check('  a code with spaces, or over 64 characters, is left out', !/error\.code/.test(spaced) && !/error\.code/.test(long), spaced + long);
    check('  a thrown error with no body has no error.code', /error\.type=413/.test(bare) && !/error\.code/.test(bare), bare);
    check('  and a code of Node\'s own is the type, not a second attribute', /error\.type=ECONNRESET/.test(other) && !/error\.code/.test(other), other);
  }

  // Nothing was shown, so nothing is lost: the second key picks the turn up and
  // the reader never learns there was a first.
  {
    const run = await drive([
      { throw: err(429, 'Rate limit') },
      { emit: [{ type: 'text', delta: 'hello' }, { type: 'done', stopReason: 'end_turn' }] },
    ]);
    check('a limit before any output rotates', run.seen.length === 2, run.seen.join(','));
    check('and the answer arrives', run.events.some((e) => e.type === 'text' && e.delta === 'hello'));
    check('with no retry event, because nothing was discarded', !run.events.some((e) => e.type === 'retry'));
    check('and no error', run.error === null, String(run.error?.message || ''));
  }

  // Thinking is not the answer. Replaying it costs nothing a reader can see,
  // so it must not pin the turn to a key that has already failed — which is
  // exactly what the old `streamed` flag did.
  {
    const run = await drive([
      { emit: [{ type: 'thinking', delta: 'hmm' }], throw: err(429, 'Rate limit') },
      { emit: [{ type: 'text', delta: 'hi' }, { type: 'done', stopReason: 'end_turn' }] },
    ]);
    check('thinking alone does not pin the turn to a dead key', run.seen.length === 2);
    // Task 2c: nothing already shown is shown twice, reasoning included — the first attempt's is cleared before the second's.
    check('the abandoned reasoning is cleared before the next attempt draws its own', run.events.findIndex((e) => e.type === 'retry') === 1 + run.events.findIndex((e) => e.type === 'notice'), run.events.map((e) => e.type).join(','));
  }

  // Words of an answer are on the screen: nothing is started over them, on this key or the next (Task 2c). They used to be
  // thrown away and written again on another key; now they stay, and the answer is said to have been cut off.
  {
    const run = await drive([
      { emit: [{ type: 'text', delta: 'half a sen' }], throw: err(429, 'Rate limit') },
      { emit: [{ type: 'text', delta: 'a whole answer' }, { type: 'done', stopReason: 'end_turn' }] },
    ]);
    check('a limit mid-answer ends the answer, and asks no other key', run.seen.length === 1 && run.error?.code === 'cut_off', `${run.seen.join(',')} ${run.error?.message}`);
    check('  what was said stays said: no retry event', !run.events.some((e) => e.type === 'retry') && run.events.filter((e) => e.type === 'text').length === 1);
    check('  and no reply ends as if it had finished', !run.events.some((e) => e.type === 'done') && /broke off before this answer was finished/.test(run.error?.message || ''), run.error?.message);
  }
  // Whitespace is not a word: a model that opens with a blank line has said nothing yet.
  {
    const run = await drive([
      { emit: [{ type: 'text', delta: '\n\n' }], throw: err(503, 'Service unavailable') },
      { emit: [{ type: 'text', delta: 'an answer' }, { type: 'done', stopReason: 'end_turn' }] },
    ]);
    check('a blank line alone does not end the attempts, and is cleared', run.seen.length === 2 && run.error === null && run.events.some((e) => e.type === 'retry'), `${run.seen.length} ${run.error?.message}`);
  }

  // A broken request is broken on every key. Walking the rest turns one clear
  // error into several slow ones.
  {
    const run = await drive([{ throw: err(400, 'messages: invalid role') }]);
    check('a fatal error burns exactly one key', run.seen.length === 1, run.seen.join(','));
    check('and is reported', run.error !== null);
  }

  // The provider stumbled rather than the key being wrong, so it is the same
  // key that wants trying — and it waits before doing so.
  {
    const run = await drive([
      { throw: err(503, 'Service unavailable') },
      { emit: [{ type: 'text', delta: 'recovered' }, { type: 'done', stopReason: 'end_turn' }] },
    ]);
    check('a provider stumble retries the same key', run.seen[0] === run.seen[1], run.seen.join(','));
    check('after pausing first', run.waits.length >= 1, String(run.waits[0]));
    check('and finishes', run.error === null, String(run.error?.message || ''));
  }

  // A provider that is down on the first key used to end the request there:
  // every key reaches the same servers, the reasoning went. The owner saw a
  // workflow stop with two keys unused (2026-10-19), and a key on another
  // account is not always the same route — so the first key gets its three
  // tries and the next one a single try before anything is reported.
  {
    const run = await drive([
      { throw: err(503, 'Service unavailable') },
      { throw: err(503, 'Service unavailable') },
      { throw: err(503, 'Service unavailable') },
      { emit: [{ type: 'text', delta: 'reached on the second key' }, { type: 'done', stopReason: 'end_turn' }] },
    ]);
    check('an outage on the first key is tried once on the next', run.seen.join(',') === 'key-one,key-one,key-one,key-two', run.seen.join(','));
    check('  which answers', run.error === null, String(run.error?.message || ''));
  }
  {
    const run = await drive([
      { throw: err(503, 'Service unavailable') },
      { throw: err(503, 'Service unavailable') },
      { throw: err(503, 'Service unavailable') },
      { throw: err(503, 'Service unavailable') },
    ]);
    check('down on every key, it is reported — four calls, not six', run.seen.length === 4 && run.error?.upstream === true, `${run.seen.join(',')} ${run.error?.message || ''}`);
  }

  // One key, momentarily limited, is the ordinary free-tier situation. Waiting
  // is the whole answer, and used to be the one thing the code could not do.
  {
    const run = await drive(
      [
        { throw: err(429, 'Rate limit', { 'retry-after': '3' }) },
        { emit: [{ type: 'text', delta: 'worth the wait' }, { type: 'done', stopReason: 'end_turn' }] },
      ],
      ['only-key'],
    );
    check('a single key waits rather than failing', run.error === null, String(run.error?.message || ''));
    check('and answers on the second attempt', run.seen.length === 2, run.seen.join(','));
    // A range, not a tolerance. The wait is `resetTime - now`, so it is always
    // a little under the three seconds asked for, by however long the machine
    // took to get here — which under a full suite run is not a fixed amount.
    // What matters is where the number came from: the provider's three seconds,
    // rather than the sixty-second default for a limit that named no time, or a
    // sub-second upstream backoff. Those are far enough apart to tell without
    // pretending the scheduler is predictable.
    check(
      'having waited the time the provider asked for',
      run.waits.some((ms) => ms > 2000 && ms <= 3000),
      run.waits.join(','),
    );
    // HAR-016: the same rest, with the turn's deadline too close to wait it out and still try.
    const short = await drive(
      [
        { throw: err(429, 'Rate limit', { 'retry-after': '30' }) },
        { emit: [{ type: 'text', delta: 'too late' }, { type: 'done', stopReason: 'end_turn' }] },
      ],
      ['only-key'],
      undefined,
      entry,
      { deadline: Date.now() + 40_000 },
    );
    check("  but not past the turn's deadline: with too little left, it says when the key is free instead (HAR-016)", short.seen.length === 1 && short.waits.length === 0 && /rate limited until/i.test(short.error?.message || ''), `${short.seen.length} tries · ${short.waits.join(',')} · ${short.error?.message}`);
  }

  // Pressing stop ends the turn. A failure that arrives once the signal is set
  // is not a failure to recover from, whatever its wording happens to look
  // like — carrying on would be ignoring the person who asked to stop.
  {
    const controller = new AbortController();
    controller.abort();
    const run = await drive(
      [
        { throw: err(503, 'network timed out') },
        { emit: [{ type: 'text', delta: 'should never run' }, { type: 'done', stopReason: 'end_turn' }] },
      ],
      ['only-key'],
      controller.signal,
    );
    check('an abort is not retried', run.seen.length === 1, run.seen.join(','));
    check('and nothing was waited for', run.waits.length === 0, run.waits.join(','));
    check('and it is passed straight back up', run.error !== null);
  }

  // A daily cap resets hours away. Holding the request open until then is not
  // an option, so the honest thing is to say when it lifts.
  {
    const reset = Date.now() + 6 * 3600_000;
    const run = await drive(
      [{ throw: err(429, 'Rate limit', { 'x-ratelimit-reset': String(reset) }) }],
      ['only-key'],
    );
    check('a cap hours away is not waited out', run.error !== null);
    check(
      'and the message says when it lifts',
      /rate limited until/i.test(run.error?.message || ''),
      run.error?.message,
    );
    // HAR-012: a provider that stumbles and says "come back in four minutes" is not waited for past a minute —
    // a Vercel function lives 300 s, and a request that outlives it ends with nothing said.
    {
      const slow = await drive([{ throw: err(503, 'Service unavailable', { 'retry-after': '240' }) }, { emit: [{ type: 'text', delta: 'ok' }, { type: 'done' }] }], ['only-key']);
      check('a stumble that asks for four minutes is waited at most one (HAR-012)', slow.waits.length === 1 && slow.waits[0] <= 60_000 && slow.error === null, JSON.stringify(slow.waits));
      const before = process.env.PROVIDER_REQUEST_BUDGET_MS;
      process.env.PROVIDER_REQUEST_BUDGET_MS = '30000';
      try {
        const tight = await drive([{ throw: err(503, 'Service unavailable', { 'retry-after': '50' }) }, { emit: [{ type: 'text', delta: 'late' }, { type: 'done' }] }], ['only-key']);
        check('  and with too little of the request\'s time left for another try, it says so rather than starting one', tight.seen.length === 1 && tight.waits.length === 0 && tight.error?.upstream === true, `${tight.seen.length} tries · ${tight.error?.message}`);
      } finally {
        if (before === undefined) delete process.env.PROVIDER_REQUEST_BUDGET_MS;
        else process.env.PROVIDER_REQUEST_BUDGET_MS = before;
      }
      // HAR-015: the request's budget restarts with every call; the turn's deadline does not.
      const late = await drive([{ throw: err(503, 'Service unavailable', { 'retry-after': '50' }) }, { emit: [{ type: 'text', delta: 'late' }, { type: 'done' }] }], ['only-key'], undefined, entry, { deadline: Date.now() + 30_000 });
      check("  and the turn's own deadline holds too, however much a single request's budget has left (HAR-015)", late.seen.length === 1 && late.waits.length === 0 && late.error?.upstream === true, `${late.seen.length} tries · ${late.waits.join(',')} · ${late.error?.message}`);
    }
    // UX-023: as an instant the browser shows in the person's own time, not the server's clock face (UTC on Vercel).
    // The instant is rebuilt from a wait (reset − now, then now + wait), so it may drift by a millisecond; compare within a second.
    const isoInMessage = run.error?.message?.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/)?.[0];
    const instantMs = isoInMessage ? Date.parse(isoInMessage) : NaN;
    check(
      '  as an ISO instant, with a code the browser acts on (UX-023, UX-024)',
      Number.isFinite(instantMs) && Math.abs(instantMs - reset) <= 1_000 && run.error?.code === 'rate_limited',
      `${run.error?.message} ${run.error?.code}`,
    );
  }

  /**
   * The screenshot: a free model publishing a 235,929-token output cap on a
   * 262,144 window, asked for the most a reply is ever asked for (131,072, the ceiling) on top of a 150,000-token conversation.
   * The provider measured the overflow and refused; the same key is asked again
   * for what fits, and nobody sees anything but the reply.
   */
  {
    const big = { provider: 'openrouter', model: 'nex/n2.5-mini:free', context: 262_144, maxOutput: 235_929 };
    const refusal = err(
      400,
      "400 This endpoint's maximum context length is 262144 tokens. However, you requested about 281943 tokens " +
        '(141928 of text input, 1445 of image input, 7498 of tool input, 131072 in the output).',
    );
    const run = await drive(
      [{ throw: refusal }, { emit: [{ type: 'text', delta: 'fits now' }, { type: 'done', stopReason: 'stop' }] }],
      ['only-key'],
      undefined,
      big,
    );
    check('a context-length refusal is asked again, not reported', run.error === null, String(run.error?.message || ''));
    check('on the same key', run.seen.length === 2 && run.seen[0] === run.seen[1], run.seen.join(','));
    check(
      'asking for only what fits beside the measured input',
      run.budgets[1] === 262_144 - (281_943 - 131_072) - 512,
      run.budgets.join(','),
    );
  }

  // Asked again once. A second refusal is reported, not looped on.
  {
    const big = { provider: 'openrouter', model: 'nex/n2.5-mini:free', context: 262_144, maxOutput: 235_929 };
    const refusal = () =>
      err(
        400,
        'maximum context length is 262144 tokens. However, you requested about 281072 tokens ' +
          '(150000 of text input, 131072 in the output).',
      );
    const run = await drive([{ throw: refusal() }, { throw: refusal() }], ['only-key'], undefined, big);
    check('a second refusal ends the turn', run.error !== null && run.seen.length === 2, run.seen.join(','));
  }

  // A conversation that alone overfills the window has nothing to shrink.
  {
    const small = { provider: 'openrouter', model: 'tiny:free', context: 8192, maxOutput: 4096 };
    const run = await drive(
      [
        {
          throw: err(
            400,
            'maximum context length is 8192 tokens. However, you requested about 12000 tokens ' +
              '(9000 of text input, 3000 in the output).',
          ),
        },
      ],
      ['only-key'],
      undefined,
      small,
    );
    check('an input larger than the window says so', /no longer fits/.test(run.error?.message || ''), run.error?.message);
  }
}

section('a restart clears the text the reader had already seen');
{
  const { __testing: agentTesting } = await import('../server/agent.js');
  const { applyStreamEvent } = agentTesting;

  const assistant = { id: 'a1', role: 'assistant', text: '', toolCalls: [] };
  const sent = [];
  const emit = (event, data) => sent.push([event, data]);

  applyStreamEvent({ type: 'text', delta: 'half a sen' }, assistant, emit);
  check('text accumulates', assistant.text === 'half a sen');

  applyStreamEvent({ type: 'retry', reason: 'key 1 stopped' }, assistant, emit);
  check('a retry empties the draft', assistant.text === '', JSON.stringify(assistant.text));
  check('and tells the browser', sent.some(([event]) => event === 'retry'));

  applyStreamEvent({ type: 'text', delta: 'a whole answer' }, assistant, emit);
  // The point of emptying it: this is what gets persisted, and a draft that
  // kept its discarded half would be stored and then shown as one reply.
  check('the replacement stands alone', assistant.text === 'a whole answer', assistant.text);

  /*
   * The reasoning too. Only the text used to be cleared, so the abandoned
   * attempt's thinking stayed and the next attempt's was appended onto it —
   * stored as one trace that contradicts itself partway through (CODE-018).
   */
  const reasoning = { id: 'a2', role: 'assistant', text: 'half', thinking: 'first attempt reasons one way', toolCalls: [] };
  applyStreamEvent({ type: 'retry', reason: 'key 1 stopped' }, reasoning, () => {});
  check('a retry discards the abandoned reasoning as well', reasoning.thinking === '', JSON.stringify(reasoning.thinking));
}

section('a provider failing on one key is tried on the next (owner, 2026-10-19)');
{
  const { streamCompletion } = await import('../server/providers/index.js');
  const { setApiKey, addApiKey, clearKeyRest } = await import('../server/settings.js');
  const uid = 'u-rot';
  const entry = { provider: 'openrouter', model: 'x/flaky:free', label: 'Flaky', context: 128_000, maxOutput: 4096 };
  const drive = async (script, keys) => {
    await setApiKey(uid, 'openrouter', keys[0]);
    for (const spare of keys.slice(1)) await addApiKey(uid, 'openrouter', spare);
    clearKeyRest(uid, 'openrouter');
    const seen = [];
    const events = [];
    const streamOne = async function* (_entry, common) {
      const step = script[seen.length] || { throw: err(500, 'ran off the end of the script') };
      seen.push(common.apiKey);
      for (const event of step.emit || []) yield event;
      if (step.throw) throw step.throw;
    };
    let error = null;
    try {
      for await (const event of streamCompletion({ userId: uid, entry, messages: [], streamOne, sleep: async () => {} })) events.push(event);
    } catch (thrown) {
      error = thrown;
    }
    return { seen, events, error };
  };
  const down = () => err(502, 'Provider returned error');
  const answer = { emit: [{ type: 'text', delta: 'ok' }, { type: 'done', stopReason: 'end_turn', usage: { input: 1, output: 1 } }] };

  const saved = await drive([{ throw: down() }, { throw: down() }, { throw: down() }, answer], ['k-one', 'k-two']);
  check('key 1 failing three times hands over to key 2, which answers', !saved.error && saved.seen.join(',') === 'k-one,k-one,k-one,k-two', `${saved.seen.join(',')} ${saved.error?.message || ''}`);
  check('  and says so, without calling it refused', saved.events.some((e) => e.type === 'notice' && /could not reach the model, trying the next key/.test(e.text)) && !saved.events.some((e) => /was refused/.test(e.text || '')));

  const lost = await drive([{ throw: down() }, { throw: down() }, { throw: down() }, { throw: down() }, { throw: down() }], ['k-one', 'k-two', 'k-three']);
  check('every key failing is one error, marked so the turn can change model', lost.error?.upstream === true && /could not reach this model on any key/.test(lost.error.message) && !/was refused/.test(lost.error.message), lost.error?.message);
  check('  after one try on each further key, not three', lost.seen.join(',') === 'k-one,k-one,k-one,k-two,k-three', lost.seen.join(','));
  // HAR-013: with eight keys an outage cost ten failed calls a step, each spending allowance — then the same again on Auto.
  const many = await drive(Array.from({ length: 12 }, () => ({ throw: down() })), ['k-1', 'k-2', 'k-3', 'k-4', 'k-5', 'k-6', 'k-7', 'k-8']);
  check('an outage stops at a ceiling of failed calls, however many keys there are (HAR-013)', many.error?.upstream === true && many.seen.length === 5, `${many.seen.length}: ${many.seen.join(',')}`);

  const one = await drive([{ throw: down() }, { throw: down() }, { throw: down() }], ['k-only']);
  check('with one key, three tries and the same marked error', one.error?.upstream === true && one.seen.length === 3, `${one.seen.length} ${one.error?.message}`);
}

section('what was read from Google goes only where nothing trains on it (Limited Use, 2026-10-18)');
{
  const { streamCompletion } = await import('../server/providers/index.js');
  const { setApiKey, clearKeyRest, setPrefs } = await import('../server/settings.js');
  const { withGoogleData } = await import('../server/googleData.js');
  const uid = 'u-rot';
  await setApiKey(uid, 'openrouter', 'key-or');
  await setApiKey(uid, 'google', 'key-gemini');
  await setPrefs(uid, { providerPrivacy: 'standard' });

  const run = async ({ entry, googleData, script = null }) => {
    clearKeyRest(uid, entry.provider);
    const sent = [];
    const streamOne = async function* (_entry, common) {
      sent.push(common);
      if (script?.throw) throw script.throw;
      yield { type: 'text', delta: 'ok' };
      yield { type: 'done', stopReason: 'end_turn', toolCalls: [], usage: { input: 1, output: 1 } };
    };
    let error = null;
    try {
      for await (const _event of streamCompletion({ userId: uid, entry, messages: [], googleData, streamOne, sleep: async () => {} })) {
        /* drained */
      }
    } catch (thrown) {
      error = thrown;
    }
    return { sent, error };
  };

  const router = { provider: 'openrouter', model: 'x/y:free', label: 'Y (free)', context: 128_000, maxOutput: 4096 };
  const gemini = { provider: 'google', model: 'gemini-flash-latest', label: 'Gemini Flash', context: 1_000_000, maxOutput: 8192 };

  const plain = await run({ entry: router, googleData: false });
  check('without Google data, OpenRouter goes as the account chose', plain.sent[0]?.privacy === 'standard', plain.sent[0]?.privacy);
  const marked = await run({ entry: router, googleData: true });
  check('with it, OpenRouter is asked for zero-retention endpoints only', marked.sent[0]?.privacy === 'strict', marked.sent[0]?.privacy);
  check('  and the flag itself is not handed to the adapter', marked.sent[0] && !('googleData' in marked.sent[0]));

  const refused = await run({ entry: gemini, googleData: true });
  check('a Gemini key is never sent it', refused.sent.length === 0 && /holds data from your Google account/.test(refused.error?.message || '') && /Google Gemini/.test(refused.error?.message || ''), refused.error?.message);
  const geminiPlain = await run({ entry: gemini, googleData: false });
  check('  while a conversation without it still goes there', geminiPlain.sent.length === 1 && !geminiPlain.error, geminiPlain.error?.message);
  const orca = await run({ entry: { provider: 'orcarouter', model: 'a/b', label: 'B', context: 32_000 }, googleData: true });
  check('nor is OrcaRouter, which has no per-request policy', orca.sent.length === 0 && /OrcaRouter/.test(orca.error?.message || ''), orca.error?.message);

  const policy = Object.assign(new Error('404 {"error":{"message":"No endpoints found matching your data policy (Free model publication)."}}'), { status: 404 });
  const noEndpoint = await run({ entry: router, googleData: true, script: { throw: policy } });
  check('no zero-retention endpoint says why, and not "set privacy back to Standard"', /holds data from your Google account/.test(noEndpoint.error?.message || '') && /Y \(free\)/.test(noEndpoint.error?.message || '') && !/Standard/.test(noEndpoint.error?.message || ''), noEndpoint.error?.message);
  const ownStrict = await run({ entry: router, googleData: false, script: { throw: policy } });
  check('  while the account\'s own strict setting is named as what kept it from running', /strict privacy setting/.test(ownStrict.error?.message || '') && /Standard/.test(ownStrict.error.message), ownStrict.error?.message);

  const scoped = [];
  await withGoogleData(true, async () => {
    scoped.push(await run({ entry: router }));
    scoped.push(await run({ entry: gemini }));
  });
  check('work started from a marked turn is held to the same rule', scoped[0].sent[0]?.privacy === 'strict' && scoped[1].sent.length === 0, `${scoped[0].sent[0]?.privacy} / ${scoped[1].sent.length}`);

  // The cheap model for a fold is not one the conversation's data may not reach.
  const { modelForRole } = await import('../server/roleModel.js');
  const { resolveModel } = await import('../server/providers/catalog.js');
  const opus = resolveModel('anthropic/claude-opus-5');
  const prefs = { cheapModel: 'google/gemini-flash-lite-latest' };
  const freely = await modelForRole(uid, 'compaction', opus, prefs);
  const kept = await modelForRole(uid, 'compaction', opus, prefs, { googleData: true });
  check('a cheap model set in preferences is used as before', freely.provider === 'google', freely.id);
  check('  but not for a conversation holding Google data', kept.provider === 'anthropic', kept.id);
}

section('a turn that cannot run falls back to a CoArena suggestion, on the account\'s own CoArena key; incognito and Google data never do (1.36.1)');
{
  // The owner, 2026-12-03 ("Cho CoArena vào gợi ý"): a turn whose model cannot run may land on a CoArena suggestion.
  // Not asked about, so as before: an incognito conversation never falls back, and one holding Google data never
  // reaches CoArena. No request leaves the process: CoArena is a stand-in at `fetch`.
  const { initStore } = await import('../server/store/index.js');
  const store = await initStore();
  const { runAgent } = await import('../server/agent.js');
  const { setApiKey, providerStatus } = await import('../server/settings.js');
  const { setRecommended, fallbackFor } = await import('../server/recommend.js');
  const { fakeOpenAI, serve } = await import('./helpers/fakeOpenAI.mjs');
  const LUNA = 'coarena/gpt-6-luna';
  // Shaped as CoArena's keys are (coa_ and 32 letters and digits); none of them is a key.
  const OWN = `coa_${'Fb7kL2mN4p'.repeat(3)}Fb`;
  const SHARED = `coa_${'Sh9dQ3rT6v'.repeat(3)}Sh`;
  const saved = Object.fromEntries(['ANTHROPIC_API_KEY', 'COARENA_API_KEY', 'COARENA_FREE_MINUTE'].map((name) => [name, process.env[name]]));
  delete process.env.ANTHROPIC_API_KEY;
  // The deployment's CoArena key is there too: an ordinary account never spends it (sharedModelKeys.js).
  process.env.COARENA_API_KEY = SHARED;
  process.env.COARENA_FREE_MINUTE = '1000';
  await store.upsertModels([{ id: LUNA, provider: 'coarena', model: 'gpt-6-luna', family: 'other', label: 'GPT-6 Luna', description: null, context: 200_000, maxOutput: 32_000, priceIn: 0.06, priceOut: 0.3, isFree: true, vision: false, releasedAt: '2026-11-01T00:00:00.000Z' }]);
  await setRecommended({ free: LUNA });
  const uid = 'u-fallback-coarena';
  await store.createUser({ id: uid, email: 'fallback-coarena@example.com', name: 'Fallback', passwordHash: 'x', role: 'user' });
  await setApiKey(uid, 'coarena', OWN);
  const coarena = fakeOpenAI({ base: 'https://coarena.ai/api/v1', turns: [{ text: 'Hello from the stand-in.' }] });
  const restore = serve([coarena]);
  // One turn on a model this account has no key for, so it cannot run: what was said, and what reached CoArena.
  const turn = async ({ incognito = false, messages = null } = {}) => {
    const chatId = `c-fb-co-${Math.random().toString(36).slice(2, 8)}`;
    await store.createChat(uid, { id: chatId, title: 'Fallback', ...(incognito ? { incognito: true } : {}) });
    for (const message of messages || [{ id: `${chatId}-q`, role: 'user', text: 'Hello.' }]) await store.appendMessage(uid, chatId, message);
    const from = coarena.chats().length;
    const events = [];
    await runAgent({ userId: uid, user: await store.getUserById(uid), chatId, modelId: 'anthropic/claude-opus-5', emit: (type, payload) => (events.push({ type, payload }), true) }).catch((error) => events.push({ type: 'thrown', payload: String(error?.message || error) }));
    return { one: (type) => events.find((e) => e.type === type)?.payload, reached: coarena.chats().slice(from), said: events.filter((e) => e.type === 'text').map((e) => e.payload?.delta ?? e.payload?.text ?? '').join('') };
  };
  try {
    // Not before it agrees to privacy-2026-12-03 (the owner, 2026-12-03, "Chờ đồng ý trang mới"; the final review, I-1): its
    // latest agreement, to privacy-2026-12-02, said Ephapse never chooses CoArena for it. Nothing can be chosen for it, so the
    // turn (on the built-in default, which it has no key for) asks it to pick a model, as before 1.36.1, or ends with the key card.
    const { LEGAL } = await import('../server/legal.js');
    const settings = await import('../server/settings.js');
    const agree = (notice) => store.recordAudit(uid, { kind: 'consent_given', detail: { notice, terms: LEGAL.terms, usage: LEGAL.usage } });
    await agree('privacy-2026-12-02');
    const before = await turn();
    check('not agreed to privacy-2026-12-03 yet: nothing gives way to the CoArena suggestion, and nothing reaches CoArena', !before.one('model_fallback') && before.reached.length === 0 && (before.one('error')?.code === 'no_model_picked' || before.one('need_key')?.reason === 'no_key'), JSON.stringify([before.one('model_fallback'), before.reached.length, before.one('error'), before.one('need_key')]));
    check('  the one rule says the same', (await fallbackFor(await providerStatus(uid), { failed: 'anthropic/claude-opus-5', reason: 'no_key' })).length === 0);
    // It agrees (app.js POST /api/consent forgets the remembered answer on this instance: test/http.test.mjs).
    await agree(LEGAL.notice);
    settings.forgetAgreement?.(uid);
    const moved = await turn();
    check('a model that cannot run gives way to the CoArena suggestion, which answers', moved.one('model_fallback')?.to?.id === LUNA && moved.reached.length === 1 && !moved.one('thrown') && !moved.one('error'), JSON.stringify([moved.one('model_fallback'), moved.reached.length, moved.one('thrown'), moved.one('error')]));
    check('  on the account\'s own CoArena key, never the deployment\'s', moved.reached.every((request) => request.headers.get('authorization') === `Bearer ${OWN}`), moved.reached.map((request) => request.headers.get('authorization')?.slice(0, 16)).join());
    check('  and the line it says names the model by its label, as for any other suggestion', moved.one('model_fallback')?.to?.label === 'GPT-6 Luna', JSON.stringify(moved.one('model_fallback')));
    const hidden = await turn({ incognito: true });
    check('incognito: nothing gives way, and nothing reaches CoArena', !hidden.one('model_fallback') && hidden.reached.length === 0 && hidden.one('need_key')?.reason === 'no_key', JSON.stringify([hidden.one('model_fallback'), hidden.reached.length, hidden.one('need_key')]));
    const mail = [
      { id: 'fb-co-mail-q', role: 'user', text: 'Find the invoice.' },
      { id: 'fb-co-mail-a', role: 'assistant', text: '', toolCalls: [{ id: 'fb-co-g1', name: 'gmail', input: { action: 'search', query: 'invoice' } }] },
      { id: 'fb-co-mail-r', role: 'tool', results: [{ toolCallId: 'fb-co-g1', name: 'gmail', content: 'Invoice 42.' }] },
    ];
    const google = await turn({ messages: mail.map((message) => ({ ...message, id: `${message.id}-${Math.random().toString(36).slice(2, 6)}` })) });
    check('a conversation holding Google data: it never reaches CoArena, and ends with the key card', !google.one('model_fallback') && google.reached.length === 0 && !!google.one('need_key'), JSON.stringify([google.one('model_fallback'), google.reached.length, google.one('need_key')]));
    const offered = (await fallbackFor(await providerStatus(uid), { failed: 'anthropic/claude-opus-5', reason: 'no_key', googleData: true })).map((c) => c.id);
    check('  the one rule says the same: no CoArena suggestion for it', offered.length === 0, offered.join());
  } finally {
    restore();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await setRecommended({ free: 'auto' });
  }
}

removeTemp(process.env.DATA_DIR);

// ── not every call in a turn deserves the turn's model ──────────────
section('the roles that transcribe get a cheaper model');
{
  const { modelForRole, __testing: roleTesting } = await import('../server/roleModel.js');
  const { resolveModel } = await import('../server/providers/catalog.js');

  const opus = resolveModel('anthropic/claude-opus-5');
  const haiku = resolveModel('anthropic/claude-haiku-4-5');

  /*
   * A conversation set to Opus is set to Opus because the *answering* is worth
   * it. Folding the older turns into a summary is a writing job — routinely the
   * largest single prompt the account sends — and was being billed at the
   * flagship rate for no benefit anybody could name.
   */
  const forCompaction = await modelForRole('u-nobody', 'compaction', opus, {});
  check('compaction moves off the flagship', forCompaction.id === haiku.id, forCompaction.id);
  check(
    '  and it is genuinely cheaper',
    forCompaction.price.in < opus.price.in,
    `${forCompaction.price.in} < ${opus.price.in}`,
  );

  const forExtract = await modelForRole('u-nobody', 'web_extract', opus, {});
  check('so does reading facts off a page', forExtract.id === haiku.id, forExtract.id);

  /*
   * And the ones that decide do not. This is the half that keeps the feature
   * honest: a cheap model that summarises badly loses the decisions a
   * conversation rests on, so the line is drawn at transcribing versus
   * reasoning rather than wherever the saving is largest.
   */
  for (const role of ['turn', 'subagent', 'research.propose', 'research.arbitrate']) {
    const kept = await modelForRole('u-nobody', role, opus, {});
    check(`${role} keeps the conversation's model`, kept.id === opus.id, kept.id);
  }

  /*
   * Never up. A curated list that routed a small model to a larger one would
   * cost money while claiming to save it, so the swap has to be *provably*
   * cheaper — which also means a provider whose catalogue entries carry no
   * verified price is left alone rather than guessed at.
   */
  const alreadyCheap = await modelForRole('u-nobody', 'compaction', haiku, {});
  check('a conversation already on the small model stays there', alreadyCheap.id === haiku.id);

  const { cheaperThan } = roleTesting;
  check('an unpriced candidate is not a saving', !cheaperThan({ price: null }, opus));
  check('nor is an unpriced current model', !cheaperThan(haiku, { price: null }));
  check('and equal price is not cheaper', !cheaperThan(haiku, haiku));

  /*
   * Routing is an optimisation and sits in the middle of a turn, so it must
   * never be the reason one fails. A provider with no cheap entry, and a broken
   * entry, both fall back to what the conversation was already using.
   */
  const unknownProvider = { id: 'x/y', provider: 'nowhere', price: { in: 99, out: 99 } };
  const fallenBack = await modelForRole('u-nobody', 'compaction', unknownProvider, {});
  check('an unknown provider falls back rather than failing', fallenBack.id === 'x/y');
  check('and a missing entry is survivable', (await modelForRole('u-nobody', 'compaction', null, {})) === null);
}

section('why a model cannot run is said by a code, never read from its words (Task 5c)');
{
  const { initStore } = await import('../server/store/index.js');
  const store = await initStore();
  const { hashPassword } = await import('../server/crypto.js');
  const { streamCompletion, cantRunReason } = await import('../server/providers/index.js');
  const coded = (code, more = {}) => Object.assign(new Error('whatever it says'), { code, ...more });
  check('cantRunReason is exported', typeof cantRunReason === 'function');
  const why = (error) => (typeof cantRunReason === 'function' ? cantRunReason(error) : undefined);
  check('no key the account may use for the provider: no_key', why(coded('no_key')) === 'no_key');
  check(
    'a paid model refused for credit: no_credit (no credit, a 402 with no cause, a free model asked to be paid, billing off, not free, a request past the credit, the shared key free-only)',
    ['refused_credits', 'refused_unpaid', 'refused_payment', 'refused_billing', 'model_refused', 'too_costly', 'shared_free_only'].every((code) => why(coded(code)) === 'no_credit') && why(coded('shared_key', { sharedWhy: 'unpaid' })) === 'no_credit',
  );
  check(
    'out of requests: rate limited, every key resting, the free allowance spent or held, a cap or a budget, the shared key over this account\'s month or its share',
    ['rate_limited', 'capped', 'shared_quota', 'shared_share'].every((code) => why(coded(code)) === 'out') && why(coded('shared_key', { sharedWhy: 'capped' })) === 'out',
  );
  check('the provider failed on every key before a word: down', why(Object.assign(new Error('x'), { upstream: true })) === 'down' && why(coded('overloaded', { upstream: true })) === 'down' && why(coded('free_tier_refused', { upstream: true })) === 'down');
  check(
    'anything else is none of the four: words already shown, a message declined, a request not taken, an account step, a dead key',
    ['cut_off', 'declined', 'not_taken', 'refused_card', 'refused_github', 'refused_terms', 'model_not_yet'].every((code) => why(coded(code)) === null) && why(coded('cut_off', { upstream: true })) === null && why(new Error('boom')) === null && why(null) === null,
  );
  check('never the English: the old sentence without its code is none of them', why(new Error('No API key for Anthropic. Add one in Settings → Providers.')) === null);

  // The real throw, with no key anywhere: no network is reached, and the code says so.
  await store.createUser({ id: 'u-nokey-5c', email: 'nokey5c@example.com', name: 'No key', passwordHash: await hashPassword('a-sufficiently-long-password'), role: 'user' });
  const saved = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  let thrown = null;
  try {
    for await (const _event of streamCompletion({ userId: 'u-nokey-5c', entry: { id: 'anthropic/claude-opus-5', provider: 'anthropic', model: 'claude-opus-5', context: 200_000, maxOutput: 32_000 }, messages: [], streamOne: async function* () { yield* []; throw new Error('never asked'); } })) {
      /* nothing comes */
    }
  } catch (error) {
    thrown = error;
  } finally {
    if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
  }
  check('with no key at all, the throw carries code no_key and reads as no_key', thrown?.code === 'no_key' && why(thrown) === 'no_key', `${thrown?.code} ${thrown?.message}`);
  const source = fs.readFileSync(new URL('../server/providers/index.js', import.meta.url), 'utf8');
  check(
    'the code-less throws that say why a key was not asked now carry their code: the shared key over the month, free models only, its share spent',
    /refusedCode = 'shared_quota';/.test(source) && /refusedCode = 'shared_free_only';/.test(source) && /refusedCode = 'shared_share';/.test(source) && /sharedWhy: sharedRefusal/.test(source),
  );
}

console.log(
  failures === 0
    ? '\n\x1b[32mAll fallback checks passed.\x1b[0m\n'
    : `\n\x1b[31m${failures} check(s) failed.\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);

// Guests: trying Ephapse without an account (1.36.0, Task 7). A guest is an ordinary row with role `guest`, made by
// POST /api/guest once a Turnstile token verifies on the server; it chats with free models only, within three daily
// limits, never reaches the tools and pages an account has, and its conversations move into the account it signs up
// for or signs in to, or are deleted 7 days after its last message.
//
// No request leaves this process: Turnstile is answered by its test seam (server/turnstile.js), the model by a stand-in
// at `fetch`, and the suite fails if anything asks Cloudflare.
//
//   node test/guests.test.mjs
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { removeTemp } from './lib/tmp.mjs';
import { fakeOpenAI } from './helpers/fakeOpenAI.mjs';

process.env.ENCRYPTION_KEY ||= 'guests-test-encryption-key';
process.env.SESSION_SECRET ||= 'guests-test-session-secret';
process.env.DATA_DIR = path.join(os.tmpdir(), `ai-remote-guests-test-${process.pid}`);
for (const name of [
  'DATABASE_URL', 'POSTGRES_URL', 'VERCEL', 'FREE_TIER_ONLY', 'BILLING_MODE', 'GUEST_MODE', 'MAX_TURN_TOKENS', 'DEFAULT_MONTHLY_TOKEN_LIMIT',
  'GEMINI_API_KEY', 'OPENAI_BASE_URL', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY', 'ORCAROUTER_API_KEY',
  'RUNCRATE_API_KEY', 'COARENA_API_KEY', 'RESEND_API_KEY', 'SMTP_HOST', 'GMAIL_USER', 'ALLOW_SIGNUP', 'FREE_MODEL_DAILY',
]) delete process.env[name];
process.env.EMAIL_CONFIRMATION = 'off';
// Placeholders shaped like Turnstile's: nothing here is a real key, and nothing is sent to Cloudflare.
const SITE_KEY = '0x4AAAAAAAguests-test-site';
const SECRET_KEY = '0x4AAAAAAAguests-test-secret';
process.env.TURNSTILE_SITE_KEY = SITE_KEY;
process.env.TURNSTILE_SECRET_KEY = SECRET_KEY;
// The deployment's free capacity, large, so the all-guests share stays out of the way until its own section.
process.env.FREE_MODEL_DAILY = '100000';
// The deployment's shared OpenRouter key: what a guest's turns ride (sharedModelKeys.js).
const SHARED_OPENROUTER = 'sk-or-v1-guests-shared-placeholder';
process.env.OPENROUTER_API_KEY = SHARED_OPENROUTER;
removeTemp(process.env.DATA_DIR);

const realFetch = globalThis.fetch;
const openrouter = fakeOpenAI({ base: 'https://openrouter.ai/api/v1', turns: [{ text: 'Hello from the guest stand-in.' }] });
// CoArena, for a guest whose suggestion is one of its free models (1.36.1).
const coarena = fakeOpenAI({ base: 'https://coarena.ai/api/v1', turns: [{ text: 'Hello from the CoArena stand-in.' }] });
/** Every request the server made outside this process, with the keys it carried. */
const asked = [];
/** Anything sent to Cloudflare: must stay empty. */
const toCloudflare = [];
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) return realFetch(input, init);
  if (/cloudflare\.com/i.test(url)) {
    toCloudflare.push(url);
    return new Response('{"success":false}', { status: 500, headers: { 'content-type': 'application/json' } });
  }
  const headers = new Headers(init.headers || undefined);
  asked.push({ url, keys: ['authorization', 'x-api-key'].map((h) => headers.get(h)).filter(Boolean).map(String) });
  if (url.startsWith(`${openrouter.base}/`)) return openrouter.handle(url, init);
  if (url.startsWith(`${coarena.base}/`)) return coarena.handle(url, init);
  return new Response(JSON.stringify({ error: { message: 'Nothing here in this suite.' } }), { status: 404, headers: { 'content-type': 'application/json' } });
};
const onShared = (from) => asked.slice(from).filter((r) => r.keys.some((k) => k.includes(SHARED_OPENROUTER)));

let failures = 0;
let passed = 0;
const section = (name) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (pass) passed += 1;
  else failures += 1;
};
// One part of the suite: a throw inside it is a failure of that part, and the rest still run.
async function part(name, body) {
  section(name);
  try {
    await body();
  } catch (err) {
    check(`${name.slice(0, 60)}…: ran to its end`, false, String(err?.message || err).slice(0, 200));
  }
}
// A module this task adds, or {} while it does not exist yet: each check then fails on its own.
const optional = (spec) =>
  import(spec).catch((err) => {
    console.log(`  (could not load ${spec}: ${String(err?.message || err).slice(0, 120)})`);
    return {};
  });

const { createApp } = await import('../server/app.js');
const { initStore } = await import('../server/store/index.js');
const store = await initStore();
const turnstile = await optional('../server/turnstile.js');
const guests = await optional('../server/guests.js');
const freeTier = await import('../server/freeTier.js');
const ratelimit = await import('../server/ratelimit.js');
const definitions = await import('../server/tools/definitions.js');
const { executeTool } = await import('../server/tools/execute.js');
const { runAgent } = await import('../server/agent.js');
const rule = await import('../server/sharedModelKeys.js');
const { sweep } = await import('../server/scheduler.js');
const { BOT_TOOL_NAMES } = await import('../server/bots/tools.js');
const { vi } = await import('../server/i18n/vi.js');

// The seam: a good token is this one, every other is refused. The route never asks Cloudflare in this suite.
const GOOD = 'turnstile-token-that-passes';
const standIn = turnstile.__testing?.standIn;
standIn?.(async (token) => ({ success: token === GOOD }));

const server = createApp().listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;

/** A browser: its cookies (the session, and the device note a remembered sign-in leaves), its address, its language. */
function jar(ip) {
  /** @type {Map<string, string>} */
  const cookies = new Map();
  const header = () => [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  return {
    ip,
    get cookie() {
      return cookies.has('ai_remote_session') ? `ai_remote_session=${cookies.get('ai_remote_session')}` : '';
    },
    set cookie(value) {
      const pair = /^ai_remote_session=(.*)$/.exec(String(value || ''));
      if (pair?.[1]) cookies.set('ai_remote_session', pair[1]);
      else cookies.delete('ai_remote_session');
    },
    has: (name) => cookies.has(name),
    async call(method, url, body, { lang = 'en', headers = {} } = {}) {
      const res = await realFetch(`${base}${url}`, {
        method,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookies.size ? { Cookie: header() } : {}), 'x-real-ip': ip, 'X-Language': lang, ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      const set = res.headers.get('set-cookie');
      for (const line of res.headers.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(line) || [];
        if (!name) continue;
        if (!value || /Max-Age=0\b/i.test(line)) cookies.delete(name);
        else cookies.set(name, value);
      }
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        /* a stream, read as text */
      }
      return { status: res.status, json, text, headers: res.headers, setCookie: set || '' };
    },
  };
}

let addresses = 0;
const freshIp = () => `198.51.100.${(addresses += 1)}`;
const sse = (text) =>
  String(text || '')
    .split('\n\n')
    .map((frame) => {
      const event = /^event: (.+)$/m.exec(frame)?.[1];
      const data = /^data: (.+)$/m.exec(frame)?.[1];
      if (!event || !data) return null;
      try {
        return { event, data: JSON.parse(data) };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
async function run(j, chatId, body = {}) {
  const res = await j.call('POST', `/api/chats/${chatId}/run`, body);
  const events = /event-stream/.test(res.headers.get('content-type') || '') ? sse(res.text) : [];
  return { ...res, events, said: events.filter((e) => e.event === 'text').map((e) => e.data.delta).join(''), last: (name) => events.filter((e) => e.event === name).at(-1)?.data };
}
async function newGuest(ip = freshIp()) {
  const j = jar(ip);
  const res = await j.call('POST', '/api/guest', { token: GOOD });
  return { j, res, id: res.json?.user?.id || null };
}
async function newChat(j, text = 'Hello there.') {
  const made = await j.call('POST', '/api/chats', {});
  const chatId = made.json?.chat?.id;
  const sent = chatId ? await j.call('POST', `/api/chats/${chatId}/messages`, { text }) : null;
  return { chatId, made, sent };
}
const guestRows = async () => Number((await store.rawQuery("SELECT COUNT(*)::int AS n FROM users WHERE role = 'guest'"))[0].n);
let people = 0;
async function account(role = 'user') {
  people += 1;
  const email = `person${people}@guests.test`;
  const password = `a-long-enough-password-${people}`;
  const j = jar(freshIp());
  const made = await j.call('POST', '/api/register', { email, password, name: `Person ${people}` });
  const id = made.json?.user?.id;
  if (role === 'admin' && id) await store.setUserRole(id, 'admin');
  return { j, id, email, password };
}
// The first account is the owner: made before any guest.
const owner = await account();
check('the first account made is the owner (an administrator)', (await store.getUserById(owner.id))?.role === 'admin');

// ── getting in ────────────────────────────────────────────────────

await part('getting in: off without Turnstile, off with GUEST_MODE=off, a bad token refused, a good one makes a guest', async () => {
  delete process.env.TURNSTILE_SECRET_KEY;
  const noKeys = await jar(freshIp()).call('POST', '/api/guest', { token: GOOD });
  check('without both Turnstile keys guest mode is off: 403 guest_off', noKeys.status === 403 && noKeys.json?.code === 'guest_off', `${noKeys.status} ${JSON.stringify(noKeys.json)}`);
  process.env.TURNSTILE_SECRET_KEY = SECRET_KEY;

  process.env.GUEST_MODE = 'off';
  const before = await guestRows();
  const off = await jar(freshIp()).call('POST', '/api/guest', { token: GOOD });
  check('GUEST_MODE=off: 403 guest_off, with a sentence that offers signing up', off.status === 403 && off.json?.code === 'guest_off' && /sign up/i.test(off.json?.error || ''), `${off.status} ${JSON.stringify(off.json)}`);
  check('  and no guest row is made', (await guestRows()) === before);
  const session = await jar(freshIp()).call('GET', '/api/session');
  check('  /api/session says guests are off', session.json?.guest?.on === false, JSON.stringify(session.json?.guest));
  delete process.env.GUEST_MODE;

  const bad = jar(freshIp());
  const refused = await bad.call('POST', '/api/guest', { token: 'a-token-that-fails' });
  check('a bad token: 400 turnstile_failed', refused.status === 400 && refused.json?.code === 'turnstile_failed', `${refused.status} ${JSON.stringify(refused.json)}`);
  check('  nothing is made and no cookie is set', (await guestRows()) === before && !/ai_remote_session=[^;]/.test(refused.setCookie), refused.setCookie);
  const missing = await bad.call('POST', '/api/guest', {});
  const long = await bad.call('POST', '/api/guest', { token: 'x'.repeat(5000) });
  const notText = await bad.call('POST', '/api/guest', { token: { evil: true } });
  check('  no token, a token too long, or one that is not text: the same 400, nothing made', [missing, long, notText].every((r) => r.status === 400 && r.json?.code === 'turnstile_failed') && (await guestRows()) === before, [missing, long, notText].map((r) => r.status).join());

  const first = await newGuest();
  check('a good token: 201 { user: { id, role: guest } }', first.res.status === 201 && first.res.json?.user?.role === 'guest' && typeof first.id === 'string', `${first.res.status} ${JSON.stringify(first.res.json)}`);
  check('  a session cookie, HttpOnly and SameSite=Lax', /ai_remote_session=[^;]+/.test(first.res.setCookie) && /HttpOnly/.test(first.res.setCookie) && /SameSite=Lax/.test(first.res.setCookie), first.res.setCookie.slice(0, 80));
  const row = first.id ? await store.getUserById(first.id) : null;
  check('  a guest row: role guest, no email, no password', row?.role === 'guest' && row.email == null && row.password_hash == null, JSON.stringify({ role: row?.role, email: row?.email, hash: row?.password_hash ? 'set' : null }));
  check('  one row, and nothing was sent to Cloudflare', (await guestRows()) === before + 1 && toCloudflare.length === 0, String(toCloudflare.length));

  const again = await first.j.call('POST', '/api/guest', { token: GOOD });
  check('a visitor who already holds a guest session gets it back: no second row', again.status === 200 && again.json?.user?.id === first.id && (await guestRows()) === before + 1, `${again.status} ${JSON.stringify(again.json)}`);
  const signedIn = await owner.j.call('POST', '/api/guest', { token: GOOD });
  check('  and a signed-in account gets its own session back, not a guest', signedIn.status === 200 && signedIn.json?.user?.id === owner.id && signedIn.json?.user?.role === 'admin' && (await guestRows()) === before + 1, `${signedIn.status} ${JSON.stringify(signedIn.json)}`);

  const boot = await jar(freshIp()).call('GET', '/api/session');
  check('the boot data: guest { on, siteKey, limits }', boot.json?.guest?.on === true && boot.json.guest.siteKey === SITE_KEY && boot.json.guest.limits?.perGuest === 1 && boot.json.guest.limits?.perIpDay === 40 && boot.json.guest.limits?.allGuestsShare === 0.2, JSON.stringify(boot.json?.guest));
  check('  and never the secret', !boot.text.includes(SECRET_KEY));
  const guestBoot = await first.j.call('GET', '/api/bootstrap');
  check('a guest\'s bootstrap: its role, guest mode, and its one message still to send', guestBoot.status === 200 && guestBoot.json?.user?.role === 'guest' && guestBoot.json?.guest?.on === true && guestBoot.json.guest.allowance?.left === 1 && guestBoot.json.guest.allowance?.used === 0 && !guestBoot.text.includes(SECRET_KEY), `${guestBoot.status} ${JSON.stringify(guestBoot.json?.guest)}`);
  check('  and never the notice that the shared model keys are for guests (Task 5b)', guestBoot.json?.sharedKeyNotice === false && guestBoot.json?.sharedModelKeys === true, JSON.stringify({ notice: guestBoot.json?.sharedKeyNotice, keys: guestBoot.json?.sharedModelKeys }));
  check('  nor a role an administrator has', JSON.stringify(guestBoot.json?.user?.permissions) === '[]' && guestBoot.json?.user?.isOwner === false);

  // The route is rate-limited like every unauthenticated one, by a keyed hash of the address.
  check('POST /api/guest has a rate limit of its own, counted by a hash of the address', ratelimit.LIMITS?.guest?.limit > 0 && ratelimit.LIMITS.guest.hashed === true, JSON.stringify(ratelimit.LIMITS?.guest));
  const flood = jar(freshIp());
  let limited = null;
  for (let i = 0; i <= (ratelimit.LIMITS?.guest?.limit || 30) && !limited; i += 1) {
    const res = await flood.call('POST', '/api/guest', { token: 'wrong' });
    if (res.status === 429) limited = res;
  }
  check('  past it: 429 rate_limited', limited?.json?.code === 'rate_limited', JSON.stringify(limited?.json));
  const buckets = await store.rawQuery("SELECT bucket FROM rate_limits WHERE bucket LIKE 'guest%'");
  check('  and no bucket holds a raw address', buckets.length > 0 && !buckets.some((b) => /\d+\.\d+\.\d+\.\d+/.test(b.bucket)), buckets.map((b) => b.bucket).slice(0, 4).join(' '));
});

await part('only newcomers may be guests: a browser that has signed in, and was remembered, is sent to sign in', async () => {
  const fresh = jar(freshIp());
  const freshBoot = await fresh.call('GET', '/api/session');
  check('a fresh browser is no returning one, and may be a guest', freshBoot.json?.guest?.returning === false && (await fresh.call('POST', '/api/guest', { token: GOOD })).status === 201, JSON.stringify(freshBoot.json?.guest));
  const guestCookie = (await jar(freshIp()).call('POST', '/api/guest', { token: GOOD })).setCookie;
  check('a guest\'s session cookie lasts 7 days, the time its data is kept, not 30', /Max-Age=604800\b/.test(guestCookie) && !/eph_known=/.test(guestCookie), guestCookie.slice(0, 160));

  const person = await account();
  const remembered = jar(freshIp());
  const signedIn = await remembered.call('POST', '/api/login', { email: person.email, password: person.password });
  check('a remembered sign-in leaves the device note', signedIn.status === 200 && remembered.has('eph_known'), signedIn.setCookie.slice(0, 120));
  await remembered.call('POST', '/api/logout');
  check('  which signing out keeps', !remembered.cookie && remembered.has('eph_known'));
  const back = await remembered.call('POST', '/api/guest', { token: GOOD });
  check('that browser is refused as a guest: 403 guest_returning, with a sentence that says to sign in', back.status === 403 && back.json?.code === 'guest_returning' && /sign in/i.test(back.json?.error || ''), `${back.status} ${JSON.stringify(back.json)}`);
  const viBack = await remembered.call('POST', '/api/guest', { token: GOOD }, { lang: 'vi' });
  check('  in Vietnamese for a Vietnamese page', viBack.status === 403 && vi[back.json?.error] === viBack.json?.error, viBack.json?.error);
  const backBoot = await remembered.call('GET', '/api/session');
  check('  and its boot data says it is returning, so the page offers Sign in', backBoot.json?.guest?.returning === true, JSON.stringify(backBoot.json?.guest));

  const borrowed = jar(freshIp());
  const once = await borrowed.call('POST', '/api/login', { email: person.email, password: person.password, remember: false });
  check('a sign-in not remembered leaves no device note (the owner\'s rule for a computer that is not yours)', once.status === 200 && !borrowed.has('eph_known'), once.setCookie.slice(0, 120));
  await borrowed.call('POST', '/api/logout');
  const newcomer = await borrowed.call('POST', '/api/guest', { token: GOOD });
  check('  so after signing out that browser is a newcomer again', newcomer.status === 201 && newcomer.json?.user?.role === 'guest', `${newcomer.status} ${JSON.stringify(newcomer.json)}`);
});

await part('Turnstile on the server: siteverify, secret + response + remoteip, 5 s, fail closed, a seam for tests', async () => {
  check('the verifier exists, with a 5 s timeout', typeof turnstile.verifyTurnstile === 'function' && turnstile.TURNSTILE_TIMEOUT_MS === 5000, String(turnstile.TURNSTILE_TIMEOUT_MS));
  if (typeof turnstile.verifyTurnstile === 'function') {
    standIn?.(null);
    let sent = null;
    const answered = await turnstile.verifyTurnstile('tok-123', {
      remoteip: '203.0.113.7',
      fetchImpl: async (url, init) => {
        sent = { url: String(url), method: init?.method, body: new URLSearchParams(String(init?.body)), signal: !!init?.signal };
        return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    check('  POSTs to https://challenges.cloudflare.com/turnstile/v0/siteverify', sent?.url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify' && sent.method === 'POST', JSON.stringify({ url: sent?.url, method: sent?.method }));
    check('  with secret, response and remoteip, and a deadline', sent?.body.get('secret') === SECRET_KEY && sent.body.get('response') === 'tok-123' && sent.body.get('remoteip') === '203.0.113.7' && sent.signal);
    check('  success: true is a pass', answered?.ok === true, JSON.stringify(answered));
    const no = await turnstile.verifyTurnstile('tok-123', { fetchImpl: async () => new Response(JSON.stringify({ success: false, 'error-codes': ['invalid-input-response'] }), { status: 200 }) });
    check('  success: false is a refusal', no?.ok === false, JSON.stringify(no));
    const broken = await turnstile.verifyTurnstile('tok-123', { fetchImpl: async () => new Response('not json', { status: 200 }) });
    const down = await turnstile.verifyTurnstile('tok-123', { fetchImpl: async () => new Response('{}', { status: 503 }) });
    const unreachable = await turnstile.verifyTurnstile('tok-123', { fetchImpl: async () => { throw new TypeError('fetch failed'); } });
    check('  an answer that is not JSON, a 503, or no answer at all: a refusal (fail closed)', [broken, down, unreachable].every((r) => r?.ok === false), JSON.stringify([broken, down, unreachable]));
    const started = Date.now();
    const slow = await turnstile.verifyTurnstile('tok-123', { timeoutMs: 60, fetchImpl: (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))) });
    check('  too slow: refused when the deadline passes', slow?.ok === false && slow.reason === 'timeout' && Date.now() - started < 2000, JSON.stringify(slow));
    const noSecret = await turnstile.verifyTurnstile('tok-123', { secret: '', fetchImpl: async () => new Response(JSON.stringify({ success: true })) });
    check('  without a secret nothing passes', noSecret?.ok === false);
    // Review M7: the page the token was solved on, and what it was solved for, when the answer says.
    const said = (answer) => async () => new Response(JSON.stringify(answer), { status: 200 });
    const where = { hostnames: ['ephapse.net', 'www.ephapse.net'], action: 'guest' };
    const elsewhere = await turnstile.verifyTurnstile('tok-123', { ...where, fetchImpl: said({ success: true, hostname: 'copycat.example', action: 'guest' }) });
    const here = await turnstile.verifyTurnstile('tok-123', { ...where, fetchImpl: said({ success: true, hostname: 'www.ephapse.net', action: 'guest' }) });
    const unsaid = await turnstile.verifyTurnstile('tok-123', { ...where, fetchImpl: said({ success: true }) });
    check('  a token solved on another site is refused; on this one, or with no host said, it passes', elsewhere?.ok === false && elsewhere.reason === 'hostname' && here?.ok === true && unsaid?.ok === true, JSON.stringify([elsewhere, here, unsaid]));
    const otherAction = await turnstile.verifyTurnstile('tok-123', { ...where, fetchImpl: said({ success: true, hostname: 'ephapse.net', action: 'login' }) });
    const noAction = await turnstile.verifyTurnstile('tok-123', { ...where, fetchImpl: said({ success: true, hostname: 'ephapse.net', action: '' }) });
    check('  a token solved for anything but "guest" is refused', otherAction?.ok === false && otherAction.reason === 'action' && noAction?.ok === false, JSON.stringify([otherAction, noAction]));
  }
  // The route asks both of its own host: PUBLIC_URL's, or the request's (util/net.js publicUrlFor).
  standIn?.(async () => ({ success: true, hostname: 'copycat.example', action: 'guest' }));
  const copied = await jar(freshIp()).call('POST', '/api/guest', { token: GOOD });
  standIn?.(async () => ({ success: true, hostname: '127.0.0.1', action: 'sign-in' }));
  const misused = await jar(freshIp()).call('POST', '/api/guest', { token: GOOD });
  standIn?.(async () => ({ success: true, hostname: '127.0.0.1', action: 'guest' }));
  const right = await jar(freshIp()).call('POST', '/api/guest', { token: GOOD });
  check('POST /api/guest refuses a token solved on another site, or for another action: 400 turnstile_failed', copied.status === 400 && copied.json?.code === 'turnstile_failed' && misused.status === 400 && right.status === 201, `${copied.status} ${misused.status} ${right.status}`);
  standIn?.(async (token) => ({ success: token === GOOD }));

  // Fix round 2, item 3: the host is decided as util/net.js `publicUrlFor` decides it: PUBLIC_URL when set, otherwise the
  // request's own. Never both, so with PUBLIC_URL set no host a request names is taken as this site's.
  const { publicUrlFor } = await import('../server/util/net.js');
  const stated = process.env.PUBLIC_URL;
  const viaProxy = { headers: { host: '127.0.0.1:3000', 'x-forwarded-host': 'preview-123.example.app' } };
  const plain = { headers: { host: '127.0.0.1:3000' } };
  try {
    process.env.PUBLIC_URL = 'https://ephapse.example/';
    const withStated = [turnstile.ownHostnames?.(viaProxy), turnstile.ownHostnames?.(plain)];
    check('ownHostnames with PUBLIC_URL set: its host alone, as publicUrlFor says, whatever host the request names', JSON.stringify(withStated) === JSON.stringify([['ephapse.example'], ['ephapse.example']]) && new URL(publicUrlFor(viaProxy)).hostname === 'ephapse.example', JSON.stringify(withStated));
    standIn?.(async () => ({ success: true, hostname: '127.0.0.1', action: 'guest' }));
    const onRequestHost = await jar(freshIp()).call('POST', '/api/guest', { token: GOOD });
    standIn?.(async () => ({ success: true, hostname: 'ephapse.example', action: 'guest' }));
    const onStated = await jar(freshIp()).call('POST', '/api/guest', { token: GOOD });
    check('  so POST /api/guest refuses a token solved on the request\'s host, and takes one solved on PUBLIC_URL\'s', onRequestHost.status === 400 && onRequestHost.json?.code === 'turnstile_failed' && onStated.status === 201, `${onRequestHost.status} ${onStated.status}`);
    delete process.env.PUBLIC_URL;
    const without = [turnstile.ownHostnames?.(viaProxy), turnstile.ownHostnames?.(plain)];
    check('  without it: the request\'s own host, the proxy\'s first, with no port, as publicUrlFor says', JSON.stringify(without) === JSON.stringify([['preview-123.example.app'], ['127.0.0.1']]) && without.every((hosts, i) => hosts?.[0] === new URL(publicUrlFor([viaProxy, plain][i])).hostname), JSON.stringify(without));
  } finally {
    if (stated == null) delete process.env.PUBLIC_URL;
    else process.env.PUBLIC_URL = stated;
    standIn?.(async (token) => ({ success: token === GOOD }));
  }

  // A store that fails after the check passed: a sentence and 503, no row, no session (review M7).
  const realCreate = store.createGuest;
  const rowsBefore = await guestRows();
  store.createGuest = async () => {
    throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' });
  };
  let failedStore;
  try {
    failedStore = await jar(freshIp()).call('POST', '/api/guest', { token: GOOD });
  } finally {
    store.createGuest = realCreate;
  }
  check('a store failing as the guest is made: 503 guest_unavailable, in words for a person, nothing made', failedStore.status === 503 && failedStore.json?.code === 'guest_unavailable' && /try again/i.test(failedStore.json?.error || '') && !/57P01|Connection terminated/.test(failedStore.text) && (await guestRows()) === rowsBefore && !/ai_remote_session=[^;]/.test(failedStore.setCookie), `${failedStore.status} ${failedStore.text.slice(0, 160)}`);

  // Without SESSION_SECRET there is nothing to key the address's hash with, nor to sign a session: 503 naming it.
  const secret = process.env.SESSION_SECRET;
  delete process.env.SESSION_SECRET;
  let unset;
  try {
    unset = await jar(freshIp()).call('POST', '/api/guest', { token: GOOD });
  } finally {
    process.env.SESSION_SECRET = secret;
  }
  check('no SESSION_SECRET: 503, naming the setting (api-conventions)', unset.status === 503 && /SESSION_SECRET/.test(unset.json?.error || ''), `${unset.status} ${unset.text.slice(0, 160)}`);
  check('nothing was sent to Cloudflare', toCloudflare.length === 0);
});

// ── chat ──────────────────────────────────────────────────────────

const chatter = await newGuest();
await part('chat: a guest talks to a free model on the shared key; a paid model is refused, with a sentence', async () => {
  const { chatId, sent } = await newChat(chatter.j, 'Say hello.');
  check('a guest makes a conversation and sends a message', !!chatId && sent?.status === 201, `${sent?.status} ${JSON.stringify(sent?.json)}`);
  const from = asked.length;
  const ran = await run(chatter.j, chatId, { model: 'auto' });
  check('  the turn streams a free model\'s answer, on the deployment\'s shared key', ran.status === 200 && /Hello from the guest stand-in/.test(ran.said) && onShared(from).length > 0, `${ran.status} ${ran.said} ${JSON.stringify(ran.last('error'))}`);

  const paid = 'anthropic/claude-opus-5';
  const before = (await freeTier.guestRoom?.({ userId: chatter.id }))?.used;
  const refused = await chatter.j.call('POST', `/api/chats/${chatId}/run`, { model: paid });
  check('a paid model asked for in the request: 403 guest_free_only, with a sentence', refused.status === 403 && refused.json?.code === 'guest_free_only' && /free models/i.test(refused.json?.error || '') && /sign up/i.test(refused.json?.error || ''), `${refused.status} ${JSON.stringify(refused.json)}`);
  check('  and it spends nothing of the guest\'s one message', (await freeTier.guestRoom?.({ userId: chatter.id }))?.used === before && before != null, `${before}`);
  const viRefused = await chatter.j.call('POST', `/api/chats/${chatId}/run`, { model: paid }, { lang: 'vi' });
  check('  in Vietnamese for a Vietnamese page', viRefused.json?.error && viRefused.json.error !== refused.json?.error && vi[refused.json?.error] === viRefused.json.error, viRefused.json?.error);
  const pick = await chatter.j.call('PUT', '/api/prefs', { defaultModel: paid });
  check('choosing a paid model as the default: refused the same way', pick.status === 403 && pick.json?.code === 'guest_free_only', `${pick.status} ${JSON.stringify(pick.json)}`);
  const free = await chatter.j.call('PUT', '/api/prefs', { defaultModel: 'auto', language: 'vi' });
  check('  a free one, and the language, are saved', free.status === 200 && free.json?.defaultModel === 'auto' && free.json?.language === 'vi', `${free.status} ${JSON.stringify(free.json)?.slice(0, 120)}`);

  // Google's free tier is every Gemini model but the Pro ones (fix round 1, review Important 1): a guest never runs Pro
  // on the deployment's Google key, and runs Flash. One predicate, shared with the administrators' Google pick and the page.
  const keyGuides = await import('../public/js/key-guides.js');
  const catalog = await import('../server/providers/catalog.js');
  const pro = 'google/gemini-pro-latest';
  const flash = 'google/gemini-flash-latest';
  const proRun = await chatter.j.call('POST', `/api/chats/${chatId}/run`, { model: pro });
  const proPick = await chatter.j.call('PUT', '/api/prefs', { defaultModel: pro });
  check('a Gemini Pro model: refused at the gate, 403 guest_free_only, asked for or chosen', proRun.status === 403 && proRun.json?.code === 'guest_free_only' && proPick.status === 403 && proPick.json?.code === 'guest_free_only', `${proRun.status} ${proPick.status}`);
  const flashPick = await chatter.j.call('PUT', '/api/prefs', { defaultModel: flash });
  check('  a Gemini Flash model is a guest\'s to choose', flashPick.status === 200 && flashPick.json?.defaultModel === flash, `${flashPick.status} ${JSON.stringify(flashPick.json)?.slice(0, 120)}`);
  await chatter.j.call('PUT', '/api/prefs', { defaultModel: 'auto' });
  const googleTurn = async (model) => {
    const turnChat = crypto.randomUUID();
    await store.createChat(chatter.id, { id: turnChat, title: 'Google' });
    await store.appendMessage(chatter.id, turnChat, { id: crypto.randomUUID(), role: 'user', text: 'Hi.' });
    const seen = [];
    let asked = 0;
    await runAgent({
      userId: chatter.id, user: await store.getUserById(chatter.id), chatId: turnChat, modelId: model,
      stream: async function* () {
        asked += 1;
        yield { type: 'text', delta: 'Hello.' };
        yield { type: 'done', stopReason: 'end_turn', toolCalls: [], usage: { input: 1, output: 1 } };
      },
      emit: (type, payload) => (seen.push({ type, payload }), true),
    }).catch((err) => seen.push({ type: 'thrown', payload: String(err?.message || err) }));
    return { asked, refused: seen.find((e) => e.type === 'error')?.payload?.code };
  };
  const proTurn = await googleTurn(pro);
  const flashTurn = await googleTurn(flash);
  check('  and at the turn: Pro refused before any model is asked, Flash answered', proTurn.refused === 'guest_free_only' && proTurn.asked === 0 && flashTurn.asked === 1 && !flashTurn.refused, JSON.stringify({ proTurn, flashTurn }));
  check('one predicate for Google\'s free tier, shared with the page (public/js/key-guides.js) and the store\'s catalogue', typeof keyGuides.googleFreeTier === 'function' && catalog.googleFreeTier === keyGuides.googleFreeTier && keyGuides.googleFreeTier(flash) && keyGuides.googleFreeTier('google/gemini-flash-lite-latest') && !keyGuides.googleFreeTier(pro) && !keyGuides.googleFreeTier('openrouter/google/gemini-flash'));
  const fs = await import('node:fs');
  const recommendSource = fs.readFileSync(new URL('../server/recommend.js', import.meta.url), 'utf8');
  check('  the administrators\' Google pick reads it, and gives the same answers it gave', /free: googleFreeTier\(builtIn\)/.test(recommendSource) && catalog.CATALOG.filter((m) => m.provider === 'google').every((m) => keyGuides.googleFreeTier?.(m) === !/(^|-)pro(-|$)/.test(m.model)));
  // Fix round 2, item 4: the list the administrators pick Google's free model from (GET /api/admin/recommended) is built by
  // the same predicate, so it and what the pick and a guest accept cannot differ: no copy of the rule is left in the server.
  const copies = fs.readdirSync(new URL('../server/', import.meta.url), { recursive: true }).filter((file) => /\.js$/.test(String(file)) && /\(\^\|-\)pro\(-\|\$\)/.test(fs.readFileSync(new URL(`../server/${String(file).replace(/\\/g, '/')}`, import.meta.url), 'utf8')));
  const appSource = fs.readFileSync(new URL('../server/app.js', import.meta.url), 'utf8');
  check('no copy of the not-Pro rule is left in the server: the administrators\' Google list is built with googleFreeTier', copies.length === 0 && /provider === 'google' && googleFreeTier\(m\)/.test(appSource), copies.join(', '));
  const listed = await owner.j.call('GET', '/api/admin/recommended');
  const offered = (listed.json?.options?.byProvider?.google?.free || []).map((m) => m.id).sort();
  const builtIns = catalog.CATALOG.filter((m) => m.provider === 'google');
  const pickable = builtIns.filter((m) => keyGuides.googleFreeTier(m)).map((m) => m.id).sort();
  const guestRuns = builtIns.filter((m) => guests.guestMayRun?.(m)).map((m) => m.id).sort();
  check('  the list offered is the one the pick and a guest accept, with Pro left out', listed.status === 200 && offered.length > 0 && JSON.stringify(offered) === JSON.stringify(pickable) && JSON.stringify(offered) === JSON.stringify(guestRuns) && builtIns.some((m) => !offered.includes(m.id)), `${listed.status} ${offered.join(' ')} | ${guestRuns.join(' ')}`);

  // CoArena (the owner, 2026-12-03: "Khách cũng dùng CoArena"): a guest may run its free models as any free model, and a
  // model it prices is refused as any paid one. What a guest's turn runs on it is in its own part, below.
  await store.upsertModels([
    { id: 'coarena/lab/guest-free', provider: 'coarena', model: 'lab/guest-free', family: 'lab', label: 'Guest Free', context: 64_000, maxOutput: 4_000, priceIn: 0, priceOut: 0, isFree: true, vision: false },
    { id: 'coarena/lab/guest-paid', provider: 'coarena', model: 'lab/guest-paid', family: 'lab', label: 'Guest Paid', context: 64_000, maxOutput: 4_000, priceIn: 0.5, priceOut: 2, isFree: false, vision: false },
  ]);
  const coarenaPaid = await chatter.j.call('POST', `/api/chats/${chatId}/run`, { model: 'coarena/lab/guest-paid' });
  check('a CoArena model it prices is refused for a guest, as any paid one', coarenaPaid.status === 403 && coarenaPaid.json?.code === 'guest_free_only', `${coarenaPaid.status} ${JSON.stringify(coarenaPaid.json)}`);
  const coarenaFree = await chatter.j.call('PUT', '/api/prefs', { defaultModel: 'coarena/lab/guest-free' });
  check('  and a free one is a guest\'s to choose', coarenaFree.status === 200 && coarenaFree.json?.defaultModel === 'coarena/lab/guest-free' && (await guests.guestModelAllowed?.('coarena/lab/guest-free')) === true, `${coarenaFree.status} ${JSON.stringify(coarenaFree.json)?.slice(0, 120)}`);
  await chatter.j.call('PUT', '/api/prefs', { defaultModel: 'auto' });

  // The turn itself holds the same line, for a path that does not pass the route (a resumed turn).
  const guestRow = await store.getUserById(chatter.id);
  const turnChat = crypto.randomUUID();
  await store.createChat(chatter.id, { id: turnChat, title: 'Direct' });
  await store.appendMessage(chatter.id, turnChat, { id: crypto.randomUUID(), role: 'user', text: 'Hi.' });
  const events = [];
  let streamed = 0;
  await runAgent({
    userId: chatter.id, user: guestRow, chatId: turnChat, modelId: paid,
    stream: async function* () {
      streamed += 1;
      yield { type: 'text', delta: 'should not happen' };
      yield { type: 'done', stopReason: 'end_turn', toolCalls: [], usage: { input: 1, output: 1 } };
    },
    emit: (type, payload) => (events.push({ type, payload }), true),
  }).catch((err) => events.push({ type: 'thrown', payload: String(err?.message || err) }));
  const said = events.find((e) => e.type === 'error')?.payload;
  check('the turn refuses a paid model for a guest before any model is asked', said?.code === 'guest_free_only' && streamed === 0 && events.find((e) => e.type === 'done')?.payload?.stopReason === 'guest_free_only', JSON.stringify(events.map((e) => e.type)));

});

await part('a guest follows the suggestions as an account does: a CoArena top 1 runs on the deployment\'s CoArena key (1.36.1)', async () => {
  // The owner, 2026-12-03: "Khách cũng dùng CoArena". The guest's model is the administrators' suggestion its keys can run,
  // which for a guest are the deployment's; CoArena's within its own limits (freeTier.js), and free models only.
  const recommend = await import('../server/recommend.js');
  const SHARED_COARENA = `coa_${'Gs5hT8kW2q'.repeat(3)}Gs`;
  const before = await recommend.getRecommended();
  process.env.COARENA_API_KEY = SHARED_COARENA;
  process.env.COARENA_FREE_MINUTE = '1000';
  try {
    await store.upsertModels([{ id: 'coarena/lab/guest-free', provider: 'coarena', model: 'lab/guest-free', family: 'lab', label: 'Guest Free', context: 64_000, maxOutput: 4_000, priceIn: 0, priceOut: 0, isFree: true, vision: false }]);
    await recommend.setRecommended({ free: 'coarena/lab/guest-free', freeSecond: 'auto' });
    const guest = await newGuest();
    // No agreement on record (`newGuest` sends no versions): a guest agrees to the documents as they are by sending its one
    // message (the terms), so the wait for privacy-2026-12-03 that holds CoArena back from an account (the owner, 2026-12-03,
    // "Chờ đồng ý trang mới"; settings.js providerStatus) never holds a guest back, whatever is on record.
    check('(this guest has no agreement on record: a guest agrees by sending, and is not held back from CoArena by one)', (await store.latestConsent(guest.id)) === null);
    const { chatId } = await newChat(guest.j, 'Say hello.');
    const from = coarena.chats().length;
    const fromShared = asked.length;
    const ran = await run(guest.j, chatId);
    const reached = coarena.chats().slice(from);
    check('a guest whose top 1 is a free CoArena model: its turn runs there', ran.status === 200 && /Hello from the CoArena stand-in/.test(ran.said) && reached.length === 1 && reached[0].body?.model === 'lab/guest-free', `${ran.status} ${ran.said} ${JSON.stringify(ran.last('error'))} ${reached.length}`);
    check('  on the deployment\'s CoArena key, and nothing went to the shared OpenRouter key', reached.every((request) => request.headers.get('authorization') === `Bearer ${SHARED_COARENA}`) && onShared(fromShared).length === 0, reached.map((request) => request.headers.get('authorization')?.slice(0, 14)).join());
  } finally {
    delete process.env.COARENA_API_KEY;
    delete process.env.COARENA_FREE_MINUTE;
    await recommend.setRecommended(before);
  }
});

// ── blocked tools ─────────────────────────────────────────────────

// The Global Constraints' families, by the names that make each one up.
const FAMILIES = {
  'web search': ['web_search', 'deep_research', 'code_context', 'research_index', 'encyclopedia', 'world_facts', 'market_data', 'sports', 'place_lookup'],
  'page reading': ['web_fetch', 'extract', 'http_request', 'read_feed', 'youtube_transcript', 'site_pages'],
  'files and uploads': ['create_file', 'update_file', 'read_generated_file', 'file_versions', 'make_qr', 'search_docs', 'list_indexed', 'forget_docs', 'read_file', 'write_file', 'list_dir', 'index_folder'],
  'the cloud computer': ['sandbox_run', 'cloud_browser', 'run_command', 'browser_open', 'desktop_look'],
  pictures: ['generate_image', 'image_search', 'look_at', 'edit_image'],
  connectors: ['gmail', 'google_calendar', 'google_drive', 'github', 'github_write', 'notion_search', 'slack_post', 'telegram_send', 'meta_page_post', 'send_email', 'search_connectors', 'suggest_connectors'],
  MCP: ['mcp__guest_server__any_tool'],
  bots: [...BOT_TOOL_NAMES].slice(0, 4),
  automations: ['schedule_task', 'workflow_write', 'workflow_status', 'list_tasks', 'cancel_task'],
  sharing: ['publish_file'],
  'settings (memory, skills, chat search)': ['memory_write', 'memory_read', 'memory_append', 'memory_edit', 'memory_delete', 'memory_search', 'skill_write', 'skill_edit', 'search_chats', 'read_chat'],
  'helpers that fan out': ['run_parallel'],
};
// What a guest keeps: the in-process helpers, each reading nothing of an account.
const KEPT = ['ask_options', 'update_plan', 'calculate', 'convert_units', 'date_calc', 'text_tools', 'analyze_data', 'chart', 'show_widget', 'show_card', 'skill_read', 'load_tools'];
await part('blocked tools: every family is out of a guest\'s catalogue, and refused when called directly', async () => {
  const guestRow = await store.getUserById(chatter.id);
  // The catalogue a guest turn is given: everything that could be offered, offered.
  const turnChat = crypto.randomUUID();
  await store.createChat(chatter.id, { id: turnChat, title: 'Catalogue' });
  await store.appendMessage(chatter.id, turnChat, { id: crypto.randomUUID(), role: 'user', text: 'What can you do?' });
  const offered = [];
  let system = '';
  await runAgent({
    userId: chatter.id, user: guestRow, chatId: turnChat, modelId: 'auto',
    stream: async function* (opts) {
      offered.push(...(opts.tools || []).map((t) => t.name));
      system = String(opts.system || '');
      yield { type: 'text', delta: 'Plenty.' };
      yield { type: 'done', stopReason: 'end_turn', toolCalls: [], usage: { input: 1, output: 1 } };
    },
    emit: () => true,
  }).catch(() => {});
  check('a guest turn is offered a catalogue', offered.length > 0, String(offered.length));
  check('  only the helpers a guest keeps', offered.every((name) => KEPT.includes(name)), offered.filter((name) => !KEPT.includes(name)).join(', '));
  const withheld = definitions.guestWithheld?.([{ name: 'mcp__guest_server__any_tool' }, ...[...BOT_TOOL_NAMES].map((name) => ({ name }))]) || new Set();
  check('definitions.js names what a guest keeps, and withholds the rest through availableTools', definitions.GUEST_TOOLS instanceof Set && KEPT.every((name) => definitions.GUEST_TOOLS.has(name)) && [...definitions.GUEST_TOOLS].every((name) => KEPT.includes(name)));
  const everything = definitions.availableTools({ workerOnline: true, desktopOnline: true, policy: 'auto', connected: null, providers: null, context: 0, hosted: undefined, extra: [{ name: 'mcp__guest_server__any_tool', description: 'x', parameters: { type: 'object', properties: {} } }], withhold: withheld, defer: false }).map((t) => t.name);

  for (const [family, names] of Object.entries(FAMILIES)) {
    const inCatalogue = names.filter((name) => offered.includes(name) || everything.includes(name));
    check(`${family}: none in a guest's catalogue, the computer and every connector online included`, inCatalogue.length === 0 && names.every((name) => withheld.has(name)), inCatalogue.join(', ') || names.filter((name) => !withheld.has(name)).join(', '));
    const results = [];
    for (const name of names) results.push([name, await executeTool({ user: guestRow, name, input: {}, chatId: turnChat })]);
    const ran = results.filter(([, out]) => !(out?.isError && /not available to guests/i.test(String(out.content))));
    check(`  and refused by the server when called directly, with a sentence the model can pass on`, ran.length === 0 && results.every(([, out]) => /sign up free/i.test(String(out?.content))), ran.map(([name, out]) => `${name}: ${String(out?.content).slice(0, 60)}`).join(' | '));
  }
  // A crafted transcript names one anyway: the loop refuses it, and nothing runs.
  const crafted = crypto.randomUUID();
  await store.createChat(chatter.id, { id: crafted, title: 'Crafted' });
  await store.appendMessage(chatter.id, crafted, { id: crypto.randomUUID(), role: 'user', text: 'Search the web.' });
  const results = [];
  let step = 0;
  await runAgent({
    userId: chatter.id, user: guestRow, chatId: crafted, modelId: 'auto',
    stream: async function* () {
      step += 1;
      if (step === 1) {
        yield { type: 'done', stopReason: 'tool_use', toolCalls: [{ id: 'c1', name: 'web_search', input: { query: 'news' } }, { id: 'c2', name: 'send_email', input: { to: 'x@example.com', subject: 's', body: 'b' } }], usage: { input: 1, output: 1 } };
        return;
      }
      yield { type: 'text', delta: 'I cannot do that as a guest.' };
      yield { type: 'done', stopReason: 'end_turn', toolCalls: [], usage: { input: 1, output: 1 } };
    },
    emit: (type, payload) => (type === 'tool_result' && results.push(payload), true),
  }).catch(() => {});
  check('a turn whose model names a withheld tool anyway: refused in the loop, in words that offer signing up', results.length === 2 && results.every((r) => r.isError && /not available to guests/i.test(r.content) && /sign up free/i.test(r.content)), JSON.stringify(results.map((r) => r.content?.slice(0, 80))));
  check('projects and keys have no tools to withhold: they are routes, refused below', !definitions.TOOLS.some((t) => /project|provider_key|api_key/.test(t.name)));
  check('the confidentiality rules hold for a guest: the section is in the prompt (1.33.4)', /## What is behind your tools\n/.test(system) && /never guess or name/i.test(system), system.slice(0, 80));
  const BRANDS = /\b(?:exa|firecrawl|tavily|duckduckgo|e2b|vercel|supabase|cloudflare|turnstile|brave search|overpass|nominatim)\b/i;
  check('  and nothing in it, nor in a guest\'s tools, names a service behind a tool', !BRANDS.test(system) && !definitions.TOOLS.filter((t) => offered.includes(t.name)).some((t) => BRANDS.test(`${t.description} ${JSON.stringify(t.parameters)}`)), (BRANDS.exec(system) || [''])[0]);
});

// ── blocked routes ────────────────────────────────────────────────

await part('blocked routes: settings, keys, files, uploads, connectors, MCP, bots, automations, projects and sharing refuse a guest', async () => {
  const { chatId } = await newChat(chatter.j, 'For sharing.');
  const ROUTES = {
    settings: [['PUT', '/api/prefs', { memory: false }], ['GET', '/api/usage/report'], ['GET', '/api/memory'], ['GET', '/api/account/sessions'], ['GET', '/api/skills'], ['DELETE', '/api/account', { password: 'x' }]],
    keys: [['PUT', '/api/providers/openrouter/key', { apiKey: 'sk-or-v1-guest-own' }], ['POST', '/api/providers/intake', { key: 'sk-or-v1-guest-own' }], ['POST', '/api/models', { id: 'openrouter/x/y' }]],
    files: [['GET', '/api/files'], ['GET', '/api/attachments/anything'], ['GET', '/api/workspace']],
    uploads: [['POST', '/api/attachments', { files: [] }], ['POST', '/api/attachments/uploads', { name: 'a.txt', bytes: 3 }], ['POST', `/api/chats/${chatId}/messages`, { text: 'with a file', attachments: ['att-1'] }]],
    connectors: [['GET', '/api/connectors'], ['GET', '/api/connectors/google/start']],
    MCP: [['GET', '/api/mcp'], ['POST', '/api/mcp', { name: 'x', transport: 'http', url: 'https://example.com' }]],
    bots: [['GET', '/api/bots'], ['POST', '/api/bots', { name: 'Scout' }], ['GET', '/api/bot-groups']],
    automations: [['GET', '/api/tasks'], ['POST', '/api/tasks', { prompt: 'every day' }], ['GET', '/api/workflows'], ['GET', '/api/automations/summary']],
    projects: [['GET', '/api/projects'], ['POST', '/api/projects', { name: 'Mine' }], ['POST', '/api/chats', { projectId: 'p-1' }]],
    sharing: [['POST', `/api/chats/${chatId}/share`, {}], ['POST', '/api/attachments/anything/share', {}]],
  };
  for (const [family, routes] of Object.entries(ROUTES)) {
    const answers = [];
    for (const [method, url, body] of routes) answers.push([`${method} ${url}`, await chatter.j.call(method, url, body)]);
    const wrong = answers.filter(([, res]) => !(res.status === 403 && res.json?.code === 'guest_blocked' && /sign up free/i.test(res.json?.error || '')));
    check(`${family}: 403 guest_blocked, with a sentence that offers signing up`, wrong.length === 0, wrong.map(([route, res]) => `${route} → ${res.status} ${JSON.stringify(res.json)?.slice(0, 80)}`).join(' | '));
  }
  // The mode of the chat is not a preference a guest has (Task 7b): it runs in the default, Auto-run, and cannot change it.
  const modeTry = await chatter.j.call('PUT', '/api/prefs', { toolPolicy: 'ask' });
  const modeMixed = await chatter.j.call('PUT', '/api/prefs', { language: 'vi', toolPolicy: 'readonly' });
  const modeSeen = (await chatter.j.call('GET', '/api/bootstrap')).json?.prefs?.toolPolicy;
  check('a guest cannot change the mode, alone or among its allowed preferences, and runs in Auto-run', [modeTry, modeMixed].every((r) => r.status === 403 && r.json?.code === 'guest_blocked') && modeSeen === 'auto', JSON.stringify({ a: modeTry.status, b: modeMixed.status, seen: modeSeen }));
  const viBlocked = await chatter.j.call('GET', '/api/projects', null, { lang: 'vi' });
  check('  the sentence in Vietnamese for a Vietnamese page', viBlocked.status === 403 && viBlocked.json?.error && /đăng ký/i.test(viBlocked.json.error), viBlocked.json?.error);
  const admin = await chatter.j.call('GET', '/api/admin/users');
  const compact = await chatter.j.call('POST', `/api/chats/${chatId}/compact`);
  const billing = await chatter.j.call('GET', '/api/billing');
  check('administration, billing and folding a conversation are refused too', [admin, compact, billing].every((r) => r.status === 403), [admin, compact, billing].map((r) => r.status).join());
  // Its one message had, the guest still reads what it has (the conversation made above holds no message, so is not listed).
  const list = await chatter.j.call('GET', '/api/chats');
  const own = list.json?.chats?.[0] ? await chatter.j.call('GET', `/api/chats/${list.json.chats[0].id}`) : null;
  check('a guest\'s own conversations are still its own to read', own?.status === 200 && list.status === 200 && own.json?.messages?.length > 0, `${list.status} ${own?.status}`);
  const gone = await chatter.j.call('DELETE', `/api/chats/${chatId}`);
  check('  and to delete', gone.status === 200 && !(await store.getChat(chatter.id, chatId)));
  const exported = await chatter.j.call('GET', '/api/account/export');
  check('a guest\'s data request: its conversations, and nothing else held about it', exported.status === 200 && Array.isArray(exported.json?.chats) && exported.json.chats.length > 0 && exported.json.account?.email == null && (exported.json.memory == null || Object.keys(exported.json.memory).length === 0) && exported.json.skills?.length === 0 && exported.json.projects?.length === 0, `${exported.status} ${exported.text.slice(0, 160)}`);
});

// ── limits ────────────────────────────────────────────────────────

await part('limits: one message per guest, then sign up; 40 an address a day; a fifth of the free capacity for all guests; accounts unaffected', async () => {
  check('GUEST_LIMITS, as the owner set them (2026-12-01)', JSON.stringify(freeTier.GUEST_LIMITS) === JSON.stringify({ perGuest: 1, perIpDay: 40, allGuestsShare: 0.2 }), JSON.stringify(freeTier.GUEST_LIMITS));
  const takeAs = (userId, address) => freeTier.takeGuestMessage?.({ userId, address }) ?? { ok: true };
  const hashOf = (ip) => ratelimit.addressHash?.({ headers: { 'x-real-ip': ip }, ip, socket: {} }) ?? ip;
  const signupRefusal = (res) => res.status === 403 && res.json?.code === 'guest_signup' && /sign up free/i.test(res.json?.error || '');

  // One guest: its first message answered, then every second try refused, whatever it is.
  const counted = await newGuest();
  const { chatId } = await newChat(counted.j, 'My one message.');
  const runId = crypto.randomUUID();
  const first = await run(counted.j, chatId, { model: 'auto', runId });
  check('the first message is answered', first.status === 200 && /Hello from the guest stand-in/.test(first.said), `${first.status} ${JSON.stringify(first.json)}`);
  const second = await counted.j.call('POST', `/api/chats/${chatId}/messages`, { text: 'A second message.' });
  check('a second message: 403 guest_signup, with a sentence that offers to sign up free', signupRefusal(second), `${second.status} ${JSON.stringify(second.json)}`);
  check('  and it is not kept', !(await store.listMessages(counted.id, chatId)).some((m) => /second message/.test(m.text || '')));
  const elsewhere = await newChat(counted.j, 'In another conversation.');
  check('  nor in another conversation: the one message is the guest\'s, not the conversation\'s', signupRefusal(elsewhere.sent), `${elsewhere.sent?.status} ${JSON.stringify(elsewhere.sent?.json)}`);
  const retry = await counted.j.call('POST', `/api/chats/${chatId}/run`, { model: 'auto' });
  check('a retry, a run with no new message: refused the same way', signupRefusal(retry), `${retry.status} ${JSON.stringify(retry.json)}`);
  const answer = await counted.j.call('POST', `/api/chats/${chatId}/run`, { model: 'auto', answers: { toolCallId: 'call_q', given: [{ picks: ['Yes'] }] } });
  check('an answer to a question card: refused the same way', signupRefusal(answer), `${answer.status} ${JSON.stringify(answer.json)}`);
  const viSignup = await counted.j.call('POST', `/api/chats/${chatId}/messages`, { text: 'Again.' }, { lang: 'vi' });
  check('  in Vietnamese for a Vietnamese page', viSignup.status === 403 && vi[second.json?.error] === viSignup.json?.error, viSignup.json?.error);
  const left = await counted.j.call('GET', '/api/bootstrap');
  check('the guest\'s boot data says its message is used', left.json?.guest?.allowance?.left === 0 && left.json.guest.allowance.used === 1, JSON.stringify(left.json?.guest?.allowance));
  // A reconnect to its own run, still holding the lease (a function cut off mid-turn), is that run, not a second try.
  await store.claimChatRun(counted.id, chatId, runId);
  const reconnect = await run(counted.j, chatId, { model: 'auto', runId });
  check('a reconnect to the same run is never counted, nor refused', reconnect.status === 200 && (await freeTier.guestRoom?.({ userId: counted.id }))?.used === 1, `${reconnect.status} ${JSON.stringify(reconnect.json)}`);

  // Fix round 2 (re-review item 2): the guest's own counted turn, carried on, resumed or reconnected with no new input,
  // is that turn; anything with new input, or a turn that finished, is a second one.
  const sameTurnGuest = async () => {
    const g = await newGuest();
    const { chatId: c } = await newChat(g.j, 'A long job.');
    const r = crypto.randomUUID();
    const ran = await run(g.j, c, { model: 'auto', runId: r });
    return { g, c, r, ran };
  };
  // A turn that ends continuing (the time one invocation may take): the browser asks again at once, the lease let go.
  const carried = await sameTurnGuest();
  let continued = null;
  let step = 0;
  await runAgent({
    userId: carried.g.id, user: await store.getUserById(carried.g.id), chatId: carried.c, modelId: 'auto', canContinue: true, deadlineAt: Date.now() + 1_000,
    stream: async function* () {
      step += 1;
      yield { type: 'done', stopReason: 'tool_use', toolCalls: [{ id: `calc-${step}`, name: 'calculate', input: { expression: '6*7' } }], usage: { input: 1, output: 1 } };
    },
    emit: (type, payload) => {
      if (type === 'done') continued = payload;
      return true;
    },
  }).catch(() => {});
  const carryOn = await run(carried.g.j, carried.c, { model: 'auto', runId: carried.r });
  check('a turn that ended continuing: the same run asked again carries on, uncounted, and the answer completes', continued?.stop?.continuing === true && carryOn.status === 200 && /Hello from the guest stand-in/.test(carryOn.said) && (await freeTier.guestRoom?.({ userId: carried.g.id }))?.used === 1, `${JSON.stringify(continued?.stop)} ${carryOn.status} ${JSON.stringify(carryOn.json)}`);
  const finished = await carried.g.j.call('POST', `/api/chats/${carried.c}/run`, { model: 'auto', runId: carried.r });
  check('  once it has finished, that run\'s id starts no new turn: 403 guest_signup', signupRefusal(finished), `${finished.status} ${JSON.stringify(finished.json)}`);
  // A run cut off by the host, its lease gone stale, rejoined late by the page that started it.
  const cutOff = await sameTurnGuest();
  await store.claimChatRun(cutOff.g.id, cutOff.c, cutOff.r);
  await store.rawQuery("UPDATE chats SET run_lock_at = NOW() - INTERVAL '5 minutes' WHERE id = $1", [cutOff.c]);
  const lateResume = await run(cutOff.g.j, cutOff.c, { model: 'auto', runId: cutOff.r });
  check('a late resume of its cut-off run passes, uncounted', lateResume.status === 200 && (await freeTier.guestRoom?.({ userId: cutOff.g.id }))?.used === 1, `${lateResume.status} ${JSON.stringify(lateResume.json)}`);
  // The same run's id with an answer to a question card, inside the lease (re-review Minor 1): new input, a second turn.
  const asking = await sameTurnGuest();
  await store.claimChatRun(asking.g.id, asking.c, asking.r);
  const withAnswer = await asking.g.j.call('POST', `/api/chats/${asking.c}/run`, { model: 'auto', runId: asking.r, answers: { toolCallId: 'call_q', given: [{ picks: ['Yes'], other: 'and tell me more' }] } });
  check('the same run\'s id carrying an answer, while its lease is live: counted, so refused', signupRefusal(withAnswer), `${withAnswer.status} ${JSON.stringify(withAnswer.json)}`);
  // Final review L382: a try refused 409 because the conversation runs elsewhere is given back and its turn forgotten, so
  // the same run's id asked again is counted, never a second answer while the count reads 0.
  const busy = await newGuest();
  const busyChat = await newChat(busy.j, 'Is it free now?');
  const elsewhereRun = crypto.randomUUID();
  await store.claimChatRun(busy.id, busyChat.chatId, elsewhereRun);
  const busyRun = crypto.randomUUID();
  const clash = await busy.j.call('POST', `/api/chats/${busyChat.chatId}/run`, { model: 'auto', runId: busyRun });
  check('a run refused 409 while the conversation runs elsewhere: the try is given back', clash.status === 409 && clash.json?.code === 'already_running' && (await freeTier.guestRoom?.({ userId: busy.id }))?.used === 0, `${clash.status} ${JSON.stringify(clash.json)}`);
  await store.releaseChatRun(busy.id, busyChat.chatId, elsewhereRun);
  const sameAgain = await run(busy.j, busyChat.chatId, { model: 'auto', runId: busyRun });
  check('  and the same run asked again once it is free is counted: answered, its one message used', sameAgain.status === 200 && /Hello from the guest stand-in/.test(sameAgain.said) && (await freeTier.guestRoom?.({ userId: busy.id }))?.used === 1, `${sameAgain.status} ${JSON.stringify(await freeTier.guestRoom?.({ userId: busy.id }))}`);
  const afterClash = await busy.j.call('POST', `/api/chats/${busyChat.chatId}/run`, { model: 'auto', runId: busyRun });
  check('  so asking once more is refused: 403 guest_signup, one answer in all', signupRefusal(afterClash), `${afterClash.status} ${JSON.stringify(afterClash.json)}`);

  // A try that got no answer is given back: nothing could run, so nothing was had.
  const unlucky = await newGuest();
  const unluckyChat = await newChat(unlucky.j, 'Is anyone there?');
  delete process.env.OPENROUTER_API_KEY;
  rule.forgetSharedModelRule();
  const nothing = await run(unlucky.j, unluckyChat.chatId, { model: 'auto' });
  process.env.OPENROUTER_API_KEY = SHARED_OPENROUTER;
  rule.forgetSharedModelRule();
  check('with nothing that can run, the turn ends on need_key, marked as a guest\'s', nothing.last('need_key')?.guest === true && nothing.last('done')?.stopReason === 'need_key', JSON.stringify({ need: nothing.last('need_key'), done: nothing.last('done'), error: nothing.last('error') }));
  check('  and the try is given back: the guest still has its one message', (await freeTier.guestRoom?.({ userId: unlucky.id }))?.used === 0, JSON.stringify(await freeTier.guestRoom?.({ userId: unlucky.id })));
  const afterAll = await run(unlucky.j, unluckyChat.chatId, { model: 'auto' });
  check('  which is then answered', afterAll.status === 200 && /Hello from the guest stand-in/.test(afterAll.said), `${afterAll.status} ${JSON.stringify(afterAll.json)}`);
  const unluckyAgain = await unlucky.j.call('POST', `/api/chats/${unluckyChat.chatId}/run`, { model: 'auto' });
  check('  and only once', signupRefusal(unluckyAgain), `${unluckyAgain.status}`);
  // Words that came, then the connection lost: an answer was had, so nothing is given back.
  const cutGuest = await newGuest();
  const cutChat = await newChat(cutGuest.j, 'Tell me a long story.');
  openrouter.queue({ chunks: [{ id: 'cut', object: 'chat.completion.chunk', created: 1, model: 'fake', choices: [{ index: 0, delta: { role: 'assistant', content: 'Once upon a time ' }, finish_reason: null }] }], dropped: true }, { text: 'Hello from the guest stand-in.' });
  const cut = await run(cutGuest.j, cutChat.chatId, { model: 'auto' });
  check('a try cut off after words came is not given back: it cannot buy a second answer', /Once upon a time/.test(cut.said) && (await freeTier.guestRoom?.({ userId: cutGuest.id }))?.used === 1, JSON.stringify({ said: cut.said, done: cut.last('done'), room: await freeTier.guestRoom?.({ userId: cutGuest.id }) }));

  // One address: a different guest behind it still gets its one message, until the address has had 40 today.
  const shared = '192.0.2.77';
  const neighbour = await newGuest(shared);
  const sibling = await newGuest(shared);
  const n1 = await newChat(neighbour.j, 'First from this address.');
  const n2 = await newChat(sibling.j, 'Second from this address.');
  const r1 = await run(neighbour.j, n1.chatId, { model: 'auto' });
  const r2 = await run(sibling.j, n2.chatId, { model: 'auto' });
  check('another guest from the same address still gets its one message', /Hello from the guest stand-in/.test(r1.said) && /Hello from the guest stand-in/.test(r2.said), `${r1.status} ${r2.status}`);
  for (let i = 0; i < 38; i += 1) await takeAs(`u-guest-filler-${i}`, hashOf(shared));
  const late = await newGuest(shared);
  check('the forty-first from one address: a new guest there is refused, 429 guest_ip_cap', late.res.status === 429 && late.res.json?.code === 'guest_ip_cap' && /sign up free/i.test(late.res.json?.error || ''), `${late.res.status} ${JSON.stringify(late.res.json)}`);
  const travelled = await newGuest();
  const moved = jar(shared);
  moved.cookie = travelled.j.cookie;
  const fromThere = await newChat(moved, 'From the busy address.');
  check('  and a guest made elsewhere, writing from that address, is refused: 429 guest_cap (the address)', fromThere.sent?.status === 429 && fromThere.sent.json?.code === 'guest_cap' && fromThere.sent.json?.cap === 'ip', `${fromThere.sent?.status} ${JSON.stringify(fromThere.sent?.json)}`);
  const ipBuckets = await store.rawQuery("SELECT bucket FROM rate_limits WHERE bucket LIKE 'guest%'");
  check('  no raw address is kept for the count, only a keyed hash', ipBuckets.length > 0 && !ipBuckets.some((b) => b.bucket.includes(shared) || /\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(b.bucket)), ipBuckets.map((b) => b.bucket).slice(0, 5).join(' '));
  check('  and the hash names one address for one day', hashOf(shared) !== hashOf('192.0.2.78') && hashOf(shared) === hashOf(shared) && !String(hashOf(shared)).includes(shared));
  // Review M4: the same address on the next UTC day is another hash, and the same one all through a day.
  const at = (iso) => ratelimit.addressHash?.({ headers: { 'x-real-ip': shared }, ip: shared, socket: {} }, new Date(iso));
  check('  a new UTC day, a new hash: the count cannot be followed from day to day', at('2026-12-01T00:00:01Z') === at('2026-12-01T23:59:59Z') && at('2026-12-01T23:59:59Z') !== at('2026-12-02T00:00:01Z'), `${at('2026-12-01T23:59:59Z')} ${at('2026-12-02T00:00:01Z')}`);

  // All guests together: a fifth of the deployment's free capacity, then none, while accounts carry on.
  const used = (await freeTier.guestDay?.())?.messages ?? 0;
  process.env.FREE_MODEL_DAILY = String((used + 1) * 5);
  check('the all-guests cap is a fifth of the free capacity', (await freeTier.allGuestsDaily?.()) === used + 1, `${await freeTier.allGuestsDaily?.()} for ${process.env.FREE_MODEL_DAILY}`);
  const lastOne = await newGuest();
  const lastChat = await newChat(lastOne.j, 'The last guest message today.');
  const allowed = await run(lastOne.j, lastChat.chatId, { model: 'auto' });
  check('  the last message within it is answered', allowed.status === 200 && /Hello from the guest stand-in/.test(allowed.said), `${allowed.status} ${JSON.stringify(allowed.json)}`);
  const over = await newGuest();
  const overChat = await newChat(over.j, 'One too many.');
  check('  past it, every guest is refused: 429 guest_cap (all guests)', overChat.sent?.status === 429 && overChat.sent.json?.code === 'guest_cap' && overChat.sent.json?.cap === 'all', `${overChat.sent?.status} ${JSON.stringify(overChat.sent?.json)}`);
  const adminChat = await newChat(owner.j, 'An account carries on.');
  const adminRan = await run(owner.j, adminChat.chatId, { model: 'auto' });
  check('  and a signed-up account is unaffected', adminChat.sent?.status === 201 && adminRan.status === 200 && /Hello from the guest stand-in/.test(adminRan.said), `${adminChat.sent?.status} ${adminRan.status}`);
  process.env.FREE_MODEL_DAILY = '100000';

  const day = await freeTier.guestDay?.();
  check('the day\'s figures for the administrators: messages, and guests refused by Turnstile or a cap', day && day.messages >= 4 && day.refusedTurnstile >= 1 && day.refusedCap >= 1, JSON.stringify(day));
});

await part('the all-guests cap follows the shared OpenRouter key: 50 a day before it bought credit, 1,000 after, FREE_MODEL_DAILY over both', async () => {
  delete process.env.FREE_MODEL_DAILY;
  const figures = async () => [await freeTier.freeModelDaily?.(), await freeTier.allGuestsDaily?.()];
  const before = asked.length;
  check('with no status read yet: 50 a day, so 10 guest messages', JSON.stringify(await figures()) === '[50,10]', JSON.stringify(await figures()));
  await freeTier.noteSharedOpenRouterPaid?.(SHARED_OPENROUTER, false);
  check('  a key that never bought credit: the same', JSON.stringify(await figures()) === '[50,10]', JSON.stringify(await figures()));
  await freeTier.noteSharedOpenRouterPaid?.(SHARED_OPENROUTER, true);
  check('  a key that bought credit: 1,000 a day, so 200', JSON.stringify(await figures()) === '[1000,200]', JSON.stringify(await figures()));
  await freeTier.noteSharedOpenRouterPaid?.('sk-or-v1-another-key-placeholder', true);
  check('  what was read of another key says nothing of this one: unknown, so 50', JSON.stringify(await figures()) === '[50,10]', JSON.stringify(await figures()));
  process.env.FREE_MODEL_DAILY = '300';
  check('  and FREE_MODEL_DAILY, where set, over all of them', JSON.stringify(await figures()) === '[300,60]', JSON.stringify(await figures()));
  delete process.env.FREE_MODEL_DAILY;
  check('none of that asked OpenRouter anything', asked.length === before, String(asked.length - before));

  // The status is what the administrators' Free allowances page already reads of the deployment's key, kept from there.
  const { deploymentFigures } = await import('../server/usageReport.js');
  const stub = async (url) =>
    String(url).endsWith('/key')
      ? new Response(JSON.stringify({ data: { label: 'shared', usage: 0, limit: null, is_free_tier: false, free_model_daily_requests: { used: 0, limit: 1000, remaining: 1000 } } }), { status: 200, headers: { 'content-type': 'application/json' } })
      : new Response('{}', { status: 404 });
  await deploymentFigures({ env: { OPENROUTER_API_KEY: SHARED_OPENROUTER }, fetchImpl: stub });
  check('the Free allowances page reading the key keeps its status: credit bought, so 200', JSON.stringify(await figures()) === '[1000,200]', JSON.stringify(await figures()));
  const guest = await newGuest();
  const { chatId } = await newChat(guest.j, 'Hello.');
  const from = asked.length;
  await run(guest.j, chatId, { model: 'auto' });
  check('  and a guest\'s message asks OpenRouter only for its answer, never for the key\'s status', asked.slice(from).every((r) => !/\/key$|\/credits$/.test(r.url)) && asked.slice(from).some((r) => /chat\/completions/.test(r.url)), asked.slice(from).map((r) => r.url).join(' '));
  process.env.FREE_MODEL_DAILY = '100000';
});

// Fix round 2, item 2, and fix round 3: the status is read by itself, once a day, with the reader the Free allowances page
// uses (usageReport.js keepSharedOpenRouterStatus): by the daily cron, by a refresh asked for by hand, and by a local run's
// own scheduler. Never while a person waits: refreshIfStale, which GET /models awaits, does not ask it.
await part('the shared OpenRouter key\'s status is read by itself once a day, never while a person waits, and the all-guests cap follows it', async () => {
  delete process.env.FREE_MODEL_DAILY;
  const usage = await import('../server/usageReport.js');
  const { refreshLibrary, refreshIfStale } = await import('../server/models.js');
  const scheduler = await import('../server/scheduler.js');
  const figures = async () => JSON.stringify([await freeTier.freeModelDaily?.(), await freeTier.allGuestsDaily?.()]);
  const KEY_AT = 'https://openrouter.ai/api/v1/key';
  const suiteFetch = globalThis.fetch;
  // A stand-in for OpenRouter's /key answering `said` (its `data`, a status code, or 'throw'), the other providers' lists
  // answering empty, and the suite's own stand-ins the rest; with what was asked of /key. A new function each time, so no
  // answer kept from the one before is reused.
  const keyStandIn = (said) => {
    const reads = [];
    const fetchImpl = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (/^https:\/\/(api\.orcarouter\.ai|api\.runcrate\.ai|coarena\.ai)\//.test(url)) return new Response(JSON.stringify({ object: 'list', data: /\/models(\?|$)/.test(url) ? [] : null }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url !== KEY_AT) return suiteFetch(input, init);
      reads.push(new Headers(init.headers || undefined).get('authorization'));
      if (said === 'throw') throw new Error('The stand-in did not answer.');
      if (typeof said === 'number') return new Response(JSON.stringify({ error: { message: 'Down for a moment.' } }), { status: said, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ data: said }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    return { fetchImpl, reads };
  };
  // What `act` asks of /key while the stand-in answers `said`, on the global fetch every route reads through.
  const during = async (said, act) => {
    const { fetchImpl, reads } = keyStandIn(said);
    globalThis.fetch = fetchImpl;
    try {
      await act(fetchImpl);
    } finally {
      globalThis.fetch = suiteFetch;
    }
    return reads;
  };
  // The reader itself, at its seam.
  const read = (said) => during(said, (fetchImpl) => usage.keepSharedOpenRouterStatus?.({ fetchImpl }));
  const bought = { label: 'shared', usage: 0.4, limit: null, is_free_tier: false, free_model_daily_requests: { used: 0, limit: 1000, remaining: 1000 } };
  const neverBought = { ...bought, usage: 0, is_free_tier: true, free_model_daily_requests: { used: 0, limit: 50, remaining: 50 } };
  const forget = () => store.setSetting('shared_openrouter_status', {});

  await forget();
  const reads = await read(bought);
  check('one read with "bought credit" at its /key: 1,000 a day, so the cap is 200, with no administrator action', (await figures()) === '[1000,200]', await figures());
  check('  asked once, on the shared key', reads.length === 1 && reads[0] === `Bearer ${SHARED_OPENROUTER}`, String(reads.length));
  await read(neverBought);
  check('one with "never bought": 50 a day, so 10', (await figures()) === '[50,10]', await figures());

  await read(bought);
  await read(503);
  check('a read that fails leaves the last known status: still 200', (await figures()) === '[1000,200]', await figures());
  await read('throw');
  check('  and one that does not answer at all, the same', (await figures()) === '[1000,200]', await figures());
  await forget();
  await read(503);
  check('  with no status known, a failed read is 50 a day, so 10', (await figures()) === '[50,10]', await figures());

  await read(bought);
  const ROTATED = 'sk-or-v1-guests-rotated-placeholder';
  process.env.OPENROUTER_API_KEY = ROTATED;
  try {
    check('a key rotation: what was read of the old key says nothing of the new one, 50 until it is read', (await figures()) === '[50,10]', await figures());
    const rotated = await read(bought);
    check('  the next read is of the new key\'s status, on the new key: 200', (await figures()) === '[1000,200]' && rotated.length === 1 && rotated[0] === `Bearer ${ROTATED}`, `${await figures()} ${rotated.length}`);
  } finally {
    process.env.OPENROUTER_API_KEY = SHARED_OPENROUTER;
  }

  // Where it is read (fix round 3). Never while a person waits: a page load that finds the library stale refreshes it, and
  // that refresh asks /key nothing.
  const onPageLoad = await during(bought, () => refreshIfStale({ now: new Date(Date.now() + 3 * 86400_000) }));
  const onRefresh = await during(bought, () => refreshLibrary());
  check('a person\'s page load never waits on it: refreshing a stale library (GET /models) asks /key nothing, nor does the refresh itself', onPageLoad.length === 0 && onRefresh.length === 0, `${onPageLoad.length} ${onRefresh.length}`);

  const cronSecret = process.env.CRON_SECRET;
  const billing = process.env.BILLING_MODE;
  process.env.CRON_SECRET = 'guests-cron-placeholder';
  // The day's exchange rate is the cron's other read; billing off leaves it out of this.
  process.env.BILLING_MODE = 'off';
  try {
    await forget();
    let cron;
    const byCron = await during(bought, async () => {
      cron = await jar(freshIp()).call('GET', '/api/cron/refresh-models', undefined, { headers: { authorization: 'Bearer guests-cron-placeholder' } });
    });
    check('the daily cron reads it, once, on the shared key: 200 with no administrator action', cron?.status === 200 && byCron.length === 1 && byCron[0] === `Bearer ${SHARED_OPENROUTER}` && (await figures()) === '[1000,200]', `${cron?.status} ${byCron.length} ${await figures()}`);
  } finally {
    if (cronSecret == null) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = cronSecret;
    if (billing == null) delete process.env.BILLING_MODE;
    else process.env.BILLING_MODE = billing;
  }

  await forget();
  let byHand;
  const handReads = await during(bought, async () => {
    byHand = await owner.j.call('POST', '/api/models/refresh');
  });
  check('  and so does a refresh of the library asked for by hand (POST /api/models/refresh)', byHand?.status === 200 && handReads.length === 1 && (await figures()) === '[1000,200]', `${byHand?.status} ${handReads.length} ${await figures()}`);

  // A local run has no cron: its own scheduler reads it, at its first minute and then once a day.
  await forget();
  scheduler.__sharedStatus?.reset();
  const now = Date.now();
  const first = await during(bought, () => scheduler.__sharedStatus?.tick(now));
  const sameDay = await during(bought, () => scheduler.__sharedStatus?.tick(now + 3600_000));
  const nextDay = await during(neverBought, () => scheduler.__sharedStatus?.tick(now + 25 * 3600_000));
  check('a local run\'s scheduler reads it by itself: at its first minute, not again that day, then the next day', first.length === 1 && sameDay.length === 0 && nextDay.length === 1 && (await figures()) === '[50,10]', `${first.length} ${sameDay.length} ${nextDay.length} ${await figures()}`);
  await forget();
  process.env.FREE_MODEL_DAILY = '100000';
});

// ── carry-over ────────────────────────────────────────────────────

await part('carry-over: signing up or in from a guest session moves its conversations, and the guest row goes', async () => {
  const visitor = await newGuest();
  const { chatId } = await newChat(visitor.j, 'Plan a trip to Huế.');
  await run(visitor.j, chatId, { model: 'auto' });
  check('the guest rides the shared model key before', (await rule.sharedModelKeysFor(visitor.id)) === true);
  const signup = await visitor.j.call('POST', '/api/register', { email: 'from.guest@guests.test', password: 'a-long-enough-password-g', name: 'From Guest' });
  const newId = signup.json?.user?.id;
  check('signing up from a guest session: 201, and it says what came over', signup.status === 201 && signup.json?.user?.role === 'user' && JSON.stringify(signup.json?.carriedOver) === '{"chats":1,"notCarried":0}', `${signup.status} ${JSON.stringify(signup.json?.carriedOver)}`);
  const mine = await visitor.j.call('GET', '/api/chats');
  check('  the conversation is the new account\'s, with its messages', mine.json?.chats?.some((c) => c.id === chatId) && (await store.listMessages(newId, chatId)).some((m) => /Huế/.test(m.text || '')));
  check('  the guest row is gone, with its sessions', !(await store.getUserById(visitor.id)) && Number((await store.rawQuery('SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = $1', [visitor.id]))[0].n) === 0);
  check('  and the shared-key rule forgot the guest at once (not 30 s later)', (await rule.sharedModelKeysFor(visitor.id)) === false);
  const from = asked.length;
  const next = await run(visitor.j, chatId, { model: 'auto' });
  check('the converted account\'s next turn no longer rides the shared model key: the key card, nothing asked', next.last('need_key')?.reason === 'no_key' && !next.last('need_key')?.guest && onShared(from).length === 0, JSON.stringify({ need: next.last('need_key'), text: next.said }));
  const boot = await visitor.j.call('GET', '/api/bootstrap');
  check('  and it is told once, in the quick start\'s words, that it now needs a key of its own (Task 5b\'s notice)', boot.json?.sharedKeyNotice === true && boot.json?.sharedModelKeys === false, JSON.stringify({ notice: boot.json?.sharedKeyNotice }));

  // Signing in to an account that already exists.
  const holder = await account();
  const other = await account();
  const wanderer = await newGuest();
  const a = await newChat(wanderer.j, 'First guest question.');
  const b = await newChat(wanderer.j, 'Second guest question.');
  const oldCookie = wanderer.j.cookie;
  const login = await wanderer.j.call('POST', '/api/login', { email: holder.email, password: holder.password });
  check('signing in from a guest session: the guest\'s conversations move to the account', login.status === 200 && login.json?.carriedOver?.chats === 2 && !!(await store.getChat(holder.id, a.chatId)) && !!(await store.getChat(holder.id, b.chatId)), `${login.status} ${JSON.stringify(login.json?.carriedOver)}`);
  check('  the guest row is gone', !(await store.getUserById(wanderer.id)));
  const stranger = await other.j.call('GET', `/api/chats/${a.chatId}`);
  const strangerList = await other.j.call('GET', '/api/chats');
  check('another account never sees them', stranger.status === 404 && !strangerList.json?.chats?.some((c) => c.id === a.chatId || c.id === b.chatId), `${stranger.status}`);
  const replay = jar(freshIp());
  replay.cookie = oldCookie;
  const replayed = await replay.call('GET', `/api/chats/${a.chatId}`);
  check('  nor does the old guest cookie, replayed', replayed.status === 401, String(replayed.status));
  // Review M4: with email confirmation on, the sign-up answers 202 and keeps the guest's session; the code carries it over.
  process.env.EMAIL_CONFIRMATION = 'on';
  const said = [];
  const realLog = console.log;
  console.log = (...args) => {
    said.push(args.join(' '));
  };
  const confirming = await newGuest();
  const confirmingChat = await newChat(confirming.j, 'Before I confirm my email.');
  let pending;
  try {
    pending = await confirming.j.call('POST', '/api/register', { email: 'confirm.guest@guests.test', password: 'a-long-enough-password-c', name: 'Confirm' });
  } finally {
    console.log = realLog;
  }
  const code = /\b(\d{6})\b/.exec(said.join('\n'))?.[1];
  check('signing up with confirmation on: 202, no session yet, the guest\'s cookie kept', pending.status === 202 && pending.json?.confirm === true && !!confirming.j.cookie && !!code, `${pending.status} ${code ? 'code' : 'no code'}`);
  const confirmed = await confirming.j.call('POST', '/api/register/confirm', { email: 'confirm.guest@guests.test', code });
  process.env.EMAIL_CONFIRMATION = 'off';
  check('  the code given from that browser carries the conversation over, and the guest row goes', confirmed.status === 200 && JSON.stringify(confirmed.json?.carriedOver) === '{"chats":1,"notCarried":0}' && !!(await store.getChat(confirmed.json?.user?.id, confirmingChat.chatId)) && !(await store.getUserById(confirming.id)), `${confirmed.status} ${JSON.stringify(confirmed.json?.carriedOver)}`);

  // Only what fits (owner, 2026-12-01: "Chỉ chuyển phần vừa đủ"; review M3): an account with its twenty keeps them all.
  const busy = await account();
  for (let i = 0; i < 20; i += 1) await store.createChat(busy.id, { id: `c-busy-${i}`, title: `Busy ${i}`, model: null });
  const late = await newGuest();
  const lateChat = await newChat(late.j, 'A question from before signing in.');
  const busyLogin = await late.j.call('POST', '/api/login', { email: busy.email, password: busy.password });
  const busyNow = (await store.rawQuery('SELECT id FROM chats WHERE user_id = $1', [busy.id])).map((r) => r.id);
  check('signing in to an account with its twenty: nothing of it is deleted, and the guest\'s conversation is not carried', busyLogin.status === 200 && JSON.stringify(busyLogin.json?.carriedOver) === '{"chats":0,"notCarried":1}' && busyNow.length === 20 && busyNow.every((id) => id.startsWith('c-busy-')) && !busyNow.includes(lateChat.chatId), JSON.stringify(busyLogin.json?.carriedOver));
  const plain = await account();
  const plainLogin = await jar(freshIp()).call('POST', '/api/login', { email: plain.email, password: plain.password });
  check('a sign-in with no guest behind it carries nothing', plainLogin.status === 200 && plainLogin.json?.carriedOver == null, JSON.stringify(plainLogin.json?.carriedOver));
});

// ── the sweep ─────────────────────────────────────────────────────

await part('the sweep: a guest goes 7 days after its last message, with its conversations; one with a message within 7 days stays', async () => {
  const idle = await newGuest();
  const kept = await newGuest();
  const idleChat = await newChat(idle.j, 'An old question.');
  const keptChat = await newChat(kept.j, 'A recent question.');
  const sleeper = await account();
  const back = (days) => `NOW() - INTERVAL '${days} days'`;
  // When a guest's messages were said. The conversation's own time is left alone: a rename moves it too (final review I-1 c).
  const saidAt = (userId, days) => store.rawQuery(`UPDATE messages SET created_at = ${back(days)} WHERE chat_id IN (SELECT id FROM chats WHERE user_id = $1)`, [userId]);
  await store.rawQuery(`UPDATE users SET created_at = ${back(9)} WHERE id = ANY($1)`, [[idle.id, kept.id, sleeper.id]]);
  await saidAt(idle.id, 8);
  await saidAt(kept.id, 2);
  await store.rawQuery(`UPDATE users SET last_seen_at = ${back(8)} WHERE id = $1`, [sleeper.id]);
  await sweep();
  check('the idle guest is deleted', !(await store.getUserById(idle.id)));
  check('  with its conversations and their messages', Number((await store.rawQuery('SELECT COUNT(*)::int AS n FROM chats WHERE id = $1', [idleChat.chatId]))[0].n) === 0 && Number((await store.rawQuery('SELECT COUNT(*)::int AS n FROM messages WHERE chat_id = $1', [idleChat.chatId]))[0].n) === 0);
  check('a guest whose last message is 2 days old stays, with its conversation', !!(await store.getUserById(kept.id)) && !!(await store.getChat(kept.id, keptChat.chatId)));
  check('an account idle as long is never swept', !!(await store.getUserById(sleeper.id)));
  check('the seven days are the sweep\'s', guests.GUEST_KEEP_MS === 7 * 24 * 3600_000, String(guests.GUEST_KEEP_MS));

  // Final review I-1 (c): the seven days run from the last message, as the privacy notice says, whatever else moved the
  // conversation since. A rename today keeps nothing; a message 6 days old keeps it, even with the conversation's own
  // time set back past it, so only the message can be what keeps it.
  const renamed = await newGuest();
  const renamedChat = await newChat(renamed.j, 'A question from last week.');
  const recent = await newGuest();
  const recentChat = await newChat(recent.j, 'A question from six days ago.');
  await store.rawQuery(`UPDATE users SET created_at = ${back(9)} WHERE id = ANY($1)`, [[renamed.id, recent.id]]);
  await saidAt(renamed.id, 8);
  await saidAt(recent.id, 6);
  await store.rawQuery(`UPDATE chats SET updated_at = ${back(8)} WHERE user_id = $1`, [recent.id]);
  const retitled = await renamed.j.call('PATCH', `/api/chats/${renamedChat.chatId}`, { title: 'Renamed today' });
  await sweep();
  check('a guest whose only message is 8 days old is deleted, though its conversation was renamed today', retitled.status === 200 && !(await store.getUserById(renamed.id)), `rename ${retitled.status}`);
  check('  one whose last message is 6 days old stays, with its conversation', !!(await store.getUserById(recent.id)) && !!(await store.getChat(recent.id, recentChat.chatId)));

  // A guest with no message at all goes 7 days after it was made, when its 7-day cookie has run out (auth.js
  // `startGuestSession`), and not before: the sweep never deletes a guest whose browser could still carry it over.
  const silent = await newGuest();
  const newcomer = await newGuest();
  await store.rawQuery(`UPDATE users SET created_at = ${back(8)} WHERE id = $1`, [silent.id]);
  await store.rawQuery(`UPDATE users SET created_at = ${back(6)} WHERE id = $1`, [newcomer.id]);
  await sweep();
  check('a guest with no message, made 8 days ago, is deleted', !(await store.getUserById(silent.id)));
  check('  one with no message made 6 days ago stays, while its cookie still holds', !!(await store.getUserById(newcomer.id)));

  // Review M4: a guest made 7 days ago that never wrote a word goes; one whose turn is running right now stays.
  const unused = await newGuest();
  const working = await newGuest();
  const workingChat = await newChat(working.j, 'A long question.');
  await store.rawQuery(`UPDATE users SET created_at = ${back(9)} WHERE id = ANY($1)`, [[unused.id, working.id]]);
  await saidAt(working.id, 8);
  await store.claimChatRun(working.id, workingChat.chatId, crypto.randomUUID());
  await sweep();
  check('a guest never used, made more than 7 days ago, is deleted', !(await store.getUserById(unused.id)));
  check('  one whose turn holds a live lease stays, with its conversation, until the turn is over', !!(await store.getUserById(working.id)) && !!(await store.getChat(working.id, workingChat.chatId)));
});

// ── exclusions ────────────────────────────────────────────────────

await part('exclusions: guests are not people in admin lists, usage boards, billing or event mail; per-account rules still apply', async () => {
  // A guest agrees as it sends its first message (Task 8 shows the line): what it agreed to is kept with it.
  const { LEGAL } = await import('../server/legal.js');
  const guest = { j: jar(freshIp()) };
  guest.res = await guest.j.call('POST', '/api/guest', { token: GOOD, consent: LEGAL.notice, terms: LEGAL.terms, usage: LEGAL.usage });
  guest.id = guest.res.json?.user?.id;
  const consented = await store.latestConsent(guest.id);
  check('a guest\'s agreement to the documents is kept with it', consented?.notice === LEGAL.notice && consented?.terms === LEGAL.terms, JSON.stringify(consented));
  const listed = await owner.j.call('GET', '/api/admin/users');
  const paged = await owner.j.call('GET', '/api/admin/users?page=1&size=50');
  const searched = await owner.j.call('GET', '/api/admin/users?q=');
  const ids = (res) => (res.json?.users || []).map((u) => u.id);
  check('the administrators\' user lists: no guest, whole, paged or searched', listed.status === 200 && ![...ids(listed), ...ids(paged), ...ids(searched)].some((id) => id === guest.id) && !(listed.json?.users || []).some((u) => u.role === 'guest') && paged.json?.total === ids(listed).length, `${listed.status} ${paged.json?.total} ${ids(listed).length}`);
  const counted = await store.countUsers();
  check('  nor in the count that decides whether the deployment needs its first account', counted === ids(listed).length, `${counted} ${ids(listed).length}`);
  await store.recordUsage(guest.id, { id: crypto.randomUUID(), chatId: null, model: 'openrouter/auto', inputTokens: 5_000_000, outputTokens: 10, costUsd: 0 });
  const board = await store.rankingRows(new Date(Date.now() - 3_600_000), new Date(Date.now() + 3_600_000));
  check('usage boards: no guest, however much it used', !board.some((r) => r.id === guest.id));
  check('  nor among the people a theme can be given to', !(await store.listPeopleNames()).some((p) => p.id === guest.id));
  const { afterTurn } = await import('../server/themes.js');
  check('  and a guest\'s turn earns no title nor theme', (await afterTurn(await store.getUserById(guest.id))) === null);
  check('event mail never reaches a guest', !(await store.eventMailRecipients('guests-test-event')).some((r) => r.id === guest.id));
  process.env.BILLING_MODE = 'live';
  const { billingVisible } = await import('../server/billing/mode.js');
  const { isBillable } = await import('../server/billing/meter.js');
  const row = await store.getUserById(guest.id);
  check('billing: never shown to a guest, even live, and never metered', billingVisible(row) === false && (await isBillable(guest.id, { user: row })) === false);
  const billingRoute = await guest.j.call('GET', '/api/billing');
  check('  and its routes refuse one', billingRoute.status === 403, String(billingRoute.status));
  delete process.env.BILLING_MODE;
  // Every account has an email, so an event with none would be a guest's.
  const activity = await owner.j.call('GET', '/api/admin/activity');
  check('the administrators\' activity record names no guest', activity.status === 200 && (activity.json?.events || []).length > 0 && !(activity.json?.events || []).some((e) => e.email == null), `${activity.status} ${(activity.json?.events || []).filter((e) => e.email == null).length}`);

  // Every per-account rule applies: twenty conversations kept, as for any account.
  const { keepNewest, CHAT_LIMIT } = await import('../server/chatLimit.js');
  for (let i = 0; i < CHAT_LIMIT + 2; i += 1) await store.createChat(guest.id, { id: crypto.randomUUID(), title: `c${i}` });
  await keepNewest(row, store);
  const left = Number((await store.rawQuery('SELECT COUNT(*)::int AS n FROM chats WHERE user_id = $1', [guest.id]))[0].n);
  check(`a guest keeps its ${CHAT_LIMIT} newest conversations, as any account`, left === CHAT_LIMIT, String(left));
});

// ── the admin toggle ──────────────────────────────────────────────

await part('the administrators\' switch turns guests off at once, and on again; nobody else may touch it', async () => {
  const guest = await newGuest();
  const plain = await account();
  const read = await owner.j.call('GET', '/api/admin/guests');
  check('an administrator reads it: on, why, the limits, today\'s figures', read.status === 200 && read.json?.on === true && read.json?.turnstile === true && read.json?.limits?.perGuest === 1 && typeof read.json?.today?.messages === 'number' && !read.text.includes(SECRET_KEY), `${read.status} ${read.text.slice(0, 200)}`);
  const byGuest = await guest.j.call('PUT', '/api/admin/guests', { on: false });
  const byPlain = await plain.j.call('PUT', '/api/admin/guests', { on: false });
  const readByPlain = await plain.j.call('GET', '/api/admin/guests');
  check('a guest or an ordinary account: 403', byGuest.status === 403 && byPlain.status === 403 && readByPlain.status === 403, `${byGuest.status} ${byPlain.status} ${readByPlain.status}`);
  // Review M4: an administrator who may not manage people nor the free allowances is refused too.
  const narrow = await account();
  await store.setAdminPermissions(narrow.id, ['feedback']);
  const narrowRead = await narrow.j.call('GET', '/api/admin/guests');
  const narrowSet = await narrow.j.call('PUT', '/api/admin/guests', { on: false });
  check('an administrator without "users" or "free_tier": 403, and nothing changes', narrowRead.status === 403 && narrowSet.status === 403 && (await owner.j.call('GET', '/api/admin/guests')).json?.on === true, `${narrowRead.status} ${narrowSet.status}`);
  const nonsense = await owner.j.call('PUT', '/api/admin/guests', { on: 'yes please' });
  check('  a value that is not true, false or null: 400', nonsense.status === 400, String(nonsense.status));
  const off = await owner.j.call('PUT', '/api/admin/guests', { on: false });
  check('switched off by an administrator', off.status === 200 && off.json?.on === false, JSON.stringify(off.json));
  const refused = await guest.j.call('GET', '/api/bootstrap');
  check('  a guest\'s next request is refused at once: 403 guest_off', refused.status === 403 && refused.json?.code === 'guest_off' && /sign up/i.test(refused.json?.error || ''), `${refused.status} ${JSON.stringify(refused.json)}`);
  const made = await newGuest();
  check('  no new guest is made', made.res.status === 403 && made.res.json?.code === 'guest_off', String(made.res.status));
  check('  and the boot data says so', (await jar(freshIp()).call('GET', '/api/session')).json?.guest?.on === false);
  check('  accounts carry on', (await owner.j.call('GET', '/api/bootstrap')).status === 200);
  const audited = await store.rawQuery("SELECT detail FROM audit_events WHERE user_id = $1 AND kind = 'guest_mode_changed' ORDER BY created_at DESC LIMIT 1", [owner.id]);
  check('  the change is in the administrator\'s security record', audited.length === 1, JSON.stringify(audited[0]?.detail));
  const on = await owner.j.call('PUT', '/api/admin/guests', { on: null });
  check('back to what the server\'s settings say: on', on.status === 200 && on.json?.on === true && (await guest.j.call('GET', '/api/bootstrap')).status === 200, JSON.stringify(on.json));
  process.env.GUEST_MODE = 'off';
  const forced = await owner.j.call('PUT', '/api/admin/guests', { on: true });
  check('the switch overrides GUEST_MODE=off', forced.json?.on === true && (await guest.j.call('GET', '/api/bootstrap')).status === 200, JSON.stringify(forced.json));
  await owner.j.call('PUT', '/api/admin/guests', { on: null });
  delete process.env.GUEST_MODE;
});

// ── the boot warning ──────────────────────────────────────────────

await part('the boot warning: guests, not sign-ups, are who spend the shared model keys (Task 5b)', async () => {
  const { spendWarning } = await import('../server/sharedKeys.js');
  const env = { OPENROUTER_API_KEY: 'x', TURNSTILE_SITE_KEY: 'a', TURNSTILE_SECRET_KEY: 'b' };
  const on = spendWarning(env).join('\n');
  check('guest mode on: guests are said to use the shared model keys', /guest/i.test(on) && /OPENROUTER_API_KEY/.test(on), on);
  check('  nothing about sign-ups or new accounts', !/sign(?:ing)?[- ]?up|new account|ALLOW_SIGNUP/i.test(on), on);
  check('guest mode off (GUEST_MODE=off, or no Turnstile): nothing to say', spendWarning({ ...env, GUEST_MODE: 'off' }).length === 0 && spendWarning({ OPENROUTER_API_KEY: 'x' }).length === 0);
});

await part('structure (review M6): the boot warning stays light, one helper says who is a guest, nothing only the suite uses', async () => {
  const fs = await import('node:fs');
  const root = new URL('../', import.meta.url);
  const read = (file) => fs.readFileSync(new URL(file, root), 'utf8');
  // The modules a file loads, followed through server/ and public/js/ by their static imports.
  const reached = (start) => {
    const seen = new Set();
    const walk = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const [, spec] of read(file).matchAll(/^import [^;]*? from '(\.{1,2}\/[^']+)';/gm)) walk(new URL(spec, new URL(file, root)).href.slice(root.href.length));
    };
    walk(start);
    return seen;
  };
  const boot = reached('server/sharedKeys.js');
  check('the boot warning (sharedKeys.js) loads neither guests.js nor the store', !boot.has('server/guests.js') && !boot.has('server/store/index.js'), [...boot].join(' '));
  check('  it reads guest mode from turnstile.js, where guests.js reads it too', /guestModeFromEnv/.test(read('server/turnstile.js')) && /from '\.\/turnstile\.js'/.test(read('server/sharedKeys.js')) && typeof guests.guestModeFromEnv === 'function' && guests.guestModeFromEnv === turnstile.guestModeFromEnv);
  const inline = ['server/app.js', 'server/agent.js', 'server/auth.js'].flatMap((file) => (read(file).match(/\brole\s*[!=]==\s*'guest'/g) || []).map(() => file));
  check('who is a guest is said by isGuest wherever guests.js is already loaded: no role compared inline in app.js, agent.js or auth.js', inline.length === 0, inline.join(' '));
  check('  and nothing is exported for the suite alone (guestToday is gone)', !('guestToday' in guests));
});

console.log(`\n${passed} passed, ${failures} failed.`);
if (toCloudflare.length) {
  console.log(`\x1b[31m${toCloudflare.length} request(s) went to Cloudflare\x1b[0m`);
  failures += 1;
}
server.close();
process.exit(failures ? 1 : 0);

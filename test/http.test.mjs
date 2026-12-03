/**
 * HTTP suite — the app as something on a port.
 *
 * The tenancy suite proves the store cannot be talked across accounts. This one
 * proves the layer in front of it: that middleware actually runs, that a route
 * marked admin is one, that a session stops being a session when it should, and
 * that the throttles exist. None of that was covered, which is how a bodyless
 * admin PATCH could return 500 and nobody know.
 *
 * Needs no browser and no keys — just a port.
 *
 *   node test/http.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTemp } from './lib/tmp.mjs';

process.env.ENCRYPTION_KEY ||= 'http-test-encryption-key';
process.env.SESSION_SECRET ||= 'http-test-session-secret';
process.env.DATA_DIR = path.join(os.tmpdir(), `ai-remote-http-test-${process.pid}`);
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
delete process.env.VERCEL;
removeTemp(process.env.DATA_DIR);

const { createApp } = await import('../server/app.js');
const { initStore } = await import('../server/store/index.js');
const store = await initStore();
// The documents as they are now, which the sign-up form sends with the tick (app.js /api/register).
const { LEGAL } = await import('../server/legal.js');
const AGREED = { consent: LEGAL.notice, terms: LEGAL.terms, usage: LEGAL.usage };

const PORT = 5195;
const server = createApp().listen(PORT);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${PORT}`;

let failures = 0;
const section = (name) => console.log(`\n[1m${name}[0m`);
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '[32m✓[0m' : '[31m✗ FAIL[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) failures += 1;
};

/** A tiny cookie jar, so a "session" here means what it means in a browser. */
function jar() {
  let cookie = '';
  return {
    get value() {
      return cookie;
    },
    set value(next) {
      cookie = next;
    },
    async call(method, url, body, options = {}) {
      const res = await fetch(`${base}${url}`, {
        method,
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie && !options.noCookie ? { Cookie: cookie } : {}),
          ...(options.headers || {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie && options.keepCookie !== false) cookie = setCookie.split(';')[0];
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = { raw: text.slice(0, 120) };
      }
      return { status: res.status, json, headers: res.headers };
    },
  };
}

// ── headers ─────────────────────────────────────────────────────────
section('security headers');
{
  const anon = jar();
  const res = await anon.call('GET', '/api/session');
  check('a Content-Security-Policy is sent', !!res.headers.get('content-security-policy'));
  // Since 1.33.1 one origin besides this one: Google's loader for the Drive Picker. Since 1.36.0 (Task 8) a second, the
  // check that a guest is a person: Cloudflare Turnstile's own origin. Nothing inline, no eval.
  const { CONTENT_SECURITY_POLICY } = await import('../server/securityHeaders.js');
  const scriptSrc = (csp) => (/(?:^|;)\s*script-src ([^;]*)/.exec(csp)?.[1] || '').trim().split(/\s+/);
  const served = scriptSrc(res.headers.get('content-security-policy') || '');
  check(
    "and it forbids scripts from anywhere else but Google's Picker loader and Turnstile's origin, inline or eval",
    served.join(' ') === scriptSrc(CONTENT_SECURITY_POLICY).join(' ') &&
      served[0] === "'self'" &&
      !served.some((s) => /unsafe-(inline|eval|hashes)|^\*$|^https?:$|^data:$|^blob:$/.test(s)) &&
      served.slice(1).join(' ') === 'https://apis.google.com https://challenges.cloudflare.com',
    served.join(' '),
  );
  const frameSrc = (/(?:^|;)\s*frame-src ([^;]*)/.exec(res.headers.get('content-security-policy') || '')?.[1] || '').trim().split(/\s+/);
  check('  and Turnstile\'s widget may draw its frame, from that origin only', frameSrc.includes('https://challenges.cloudflare.com') && !frameSrc.some((s) => /cloudflare\.com/.test(s) && s !== 'https://challenges.cloudflare.com'), frameSrc.join(' '));
  check('the page cannot be framed', res.headers.get('x-frame-options') === 'DENY');
  check('content types are not sniffed', res.headers.get('x-content-type-options') === 'nosniff');
  check('no referrer leaks out', res.headers.get('referrer-policy') === 'no-referrer');
  check('the server does not announce itself', !res.headers.get('x-powered-by'));
  check(
    'HSTS is withheld over plain HTTP',
    !res.headers.get('strict-transport-security'),
    'sending it on a LAN address would break the phone that saw it',
  );
}

// ── one id, all the way through ─────────────────────────────────────
section('every request carries a correlation id');
{
  const anon = jar();
  const fresh = await anon.call('GET', '/api/session');
  const id = fresh.headers.get('x-request-id');
  check('a request id comes back on every response', !!id, String(id));
  check('  and it is not the same one twice', (await anon.call('GET', '/api/session')).headers.get('x-request-id') !== id);

  /*
   * An agent turn fans out through the loop, the provider adapters, the tool
   * executor, a queue the user's own machine reads, and back. Until this there
   * was nothing to join those records on — the browser can now quote the id of
   * the exact turn that went wrong.
   */
  const supplied = await fetch(`${base}/api/session`, { headers: { 'X-Request-Id': 'abc-123' } });
  check("a caller's own id is honoured", supplied.headers.get('x-request-id') === 'abc-123');

  /*
   * Not verbatim, though. This value lands in log lines, and a header is
   * whatever the caller typed — spaces and brackets are enough to forge
   * something that reads like a second record. (A newline would be the real
   * prize; fetch refuses to send one, so the defence is tested with what can
   * actually arrive.)
   */
  const hostile = await fetch(`${base}/api/session`, {
    headers: { 'X-Request-Id': 'evil [error] fake log line' },
  });
  const cleaned = hostile.headers.get('x-request-id');
  check(
    'but not verbatim — a forged id cannot dress itself up as a log record',
    !/[^\w-]/.test(cleaned || ''),
    JSON.stringify(cleaned),
  );
  check('  and it is capped rather than unbounded', (cleaned || '').length <= 64, String((cleaned || '').length));
}

// ── authentication ──────────────────────────────────────────────────
section('routes that need a session');
{
  const anon = jar();
  for (const [method, url] of [
    ['GET', '/api/bootstrap'],
    ['GET', '/api/chats'],
    ['GET', '/api/skills'],
    ['GET', '/api/tasks'],
    ['GET', '/api/connectors'],
    ['GET', '/api/devices/status'],
    ['GET', '/api/cloud-computer/disk'],
    ['GET', '/api/admin/users'],
  ]) {
    const res = await anon.call(method, url);
    check(`${method} ${url} refuses an anonymous caller`, res.status === 401, `got ${res.status}`);
  }

  const cron = await anon.call('GET', '/api/cron/run-tasks');
  check(
    'the cron endpoint is not open either',
    cron.status === 401 || cron.status === 503,
    `got ${cron.status}`,
  );

  const worker = await anon.call('POST', '/api/worker/heartbeat', { workerId: 'w' });
  check('the worker relay needs its token', worker.status === 401, `got ${worker.status}`);
}

/**
 * Nothing a browser calls may live under `/api/worker/`.
 *
 * That prefix is mounted to the relay router, whose first middleware demands a
 * bearer token — so a session-authenticated route placed there answers 401 to a
 * perfectly valid session, and no route below it is ever consulted. Two lived
 * there: the worker-status poll, and "Generate worker token", which had
 * therefore never worked at all. The mistake is invisible in review because both
 * halves look right on their own.
 */
section('the relay prefix shadows nothing');
{
  const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'app.js'), 'utf8');
  const sessionRoutes = [...source.matchAll(/\n\s+api\.(get|post|put|patch|delete)\(\s*\n?\s*'([^']+)'/g)]
    .map((m) => m[2]);

  const shadowed = sessionRoutes.filter((route) => route.startsWith('/worker/'));
  check(
    'no session route sits under /worker/',
    shadowed.length === 0,
    shadowed.join(', ') || 'none',
  );
  check('and there are session routes to check', sessionRoutes.length > 10, `${sessionRoutes.length} found`);
}

// ── accounts ────────────────────────────────────────────────────────
section('registration and session');
const alice = jar();
{
  const short = await alice.call('POST', '/api/register', {
    email: 'alice@example.com',
    password: 'short',
  });
  check('a short password is refused', short.status === 400, `got ${short.status}`);

  const bad = await alice.call('POST', '/api/register', {
    email: 'not-an-email',
    password: 'a-long-enough-password',
  });
  check('a malformed address is refused', bad.status === 400, `got ${bad.status}`);

  const made = await alice.call('POST', '/api/register', {
    email: 'alice@example.com',
    password: 'a-long-enough-password',
    name: 'Alice',
  });
  check('the first account is created', made.status === 201, `got ${made.status}`);
  check('and it is the administrator', made.json?.user?.role === 'admin', made.json?.user?.role);
  check('a session cookie came back', alice.value.startsWith('ai_remote_session='));

  const boot = await alice.call('GET', '/api/bootstrap');
  check('the session opens the app', boot.status === 200, `got ${boot.status}`);

  // Provider *status* travels to the browser; the key never does. The payload
  // legitimately contains "sk-ant-…" as a placeholder, so the assertion is about
  // the shape of what is sent, not about a substring. `chosenUnasked` (1.36.1, review round 1) is a yes or no the account's
  // own provider privacy decides: whether this provider's models may be chosen for it without its asking.
  const providers = boot.json?.providers || {};
  check(
    'providers report status, not secrets',
    Object.values(providers).every((p) =>
      Object.keys(p).every((k) => ['configured', 'own', 'shared', 'envVar', 'keys', 'spare', 'chosenUnasked'].includes(k)),
    ),
    JSON.stringify(providers.anthropic),
  );
  check(
    'and the shared-key flag is present, so the UI can say whose key pays',
    'shared' in (providers.anthropic || {}),
    'the interface used to read a `fromEnv` that never existed',
  );

  /**
   * Several keys per provider, and none of them readable.
   *
   * The list exists so a key that runs out has somewhere to fall back to. What
   * travels to the browser is a position, the last four characters and a date —
   * enough to tell one key from another and not enough to use one.
   */
  const secret = 'sk-ant-test-SUPERSECRET-abcd';
  await alice.call('PUT', '/api/providers/anthropic/key', { apiKey: secret });
  const added = await alice.call('POST', '/api/providers/anthropic/keys', { apiKey: 'sk-ant-second-key-wxyz' });

  check('a second key can be added', added.status === 201, `got ${added.status}`);
  check('and both are listed, in the order they will be tried', added.json?.anthropic?.keys?.length === 2, JSON.stringify(added.json?.anthropic?.keys));
  check(
    'the key itself never travels',
    !JSON.stringify(added.json).includes('SUPERSECRET'),
    'only a hint and a date should reach the browser',
  );
  check(
    'the hint is the last four characters',
    added.json?.anthropic?.keys?.[0]?.hint === '…abcd',
    added.json?.anthropic?.keys?.[0]?.hint,
  );
  check('and the provider reports having a spare', added.json?.anthropic?.spare >= 1, String(added.json?.anthropic?.spare));

  const duplicate = await alice.call('POST', '/api/providers/anthropic/keys', { apiKey: secret });
  check('the same key twice is refused', duplicate.status === 400, `got ${duplicate.status}`);
  check('because it is not a fallback', /already/.test(duplicate.json?.error || ''), duplicate.json?.error);

  const dropped = await alice.call('DELETE', '/api/providers/anthropic/keys/1');
  check('a key can be removed by position', dropped.json?.anthropic?.keys?.length === 1, JSON.stringify(dropped.json?.anthropic?.keys));
  check('and the one that remains is the other one', dropped.json?.anthropic?.keys?.[0]?.hint === '…wxyz', dropped.json?.anthropic?.keys?.[0]?.hint);

  const gone = await alice.call('DELETE', '/api/providers/anthropic/keys/9');
  check('removing a position that is not there fails cleanly', gone.status === 400, `got ${gone.status}`);

  await alice.call('PUT', '/api/providers/anthropic/key', { apiKey: '' });
  await alice.call('PUT', '/api/providers/anthropic/key', { apiKey: '' });

  /**
   * Auditing the catalogue.
   *
   * With no keys there is nothing to call, and saying "no key" for every entry
   * is the correct answer — the check that matters offline is that it reports
   * per model rather than failing as a whole.
   */
  const audit = await alice.call('POST', '/api/models/audit');
  check('the catalogue can be audited', audit.status === 200, `got ${audit.status}`);
  check('one row per built-in model', (audit.json?.checked || []).length >= 4, String(audit.json?.checked?.length));
  check(
    'each row names the model and its state',
    (audit.json?.checked || []).every((row) => row.id && row.provider && row.state),
    JSON.stringify(audit.json?.checked?.[0]),
  );
  check(
    'and with no keys saved it says so, per model',
    (audit.json?.checked || []).every((row) => row.state === 'no key'),
    audit.json?.checked?.[0]?.state,
  );
  check('it needs a session', (await jar().call('POST', '/api/models/audit')).status === 401);
}

// ── a provider's failure, in words ──────────────────────────────────
section('a dead model reads as a sentence, not as JSON');
{
  const { readableFailure } = await import('../server/app.js');

  // Exactly the shape Google's SDK produces: a JSON body whose `message` is
  // itself JSON. This reached a user as an unreadable wall in the transcript.
  const inner = JSON.stringify({
    error: {
      code: 404,
      message:
        'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use a newer model for the latest features and improvements.',
      status: 'NOT_FOUND',
    },
  });
  const outer = JSON.stringify({ error: { message: inner, code: 404, status: 'Not Found' } });
  const said = readableFailure(new Error(outer));

  check('the nesting is unwrapped', !said.startsWith('{'), said.slice(0, 60));
  check('the model is named', /gemini-2\.5-flash/.test(said), said.slice(0, 80));
  check('and it says what to do', /pick another model/i.test(said), said.slice(-60));
  // The sentence also has to say whose fault it is. This arrives in front of
  // somebody who pressed send and got a red box, and "not found" reads as
  // something they typed wrong when it is a catalogue entry that expired.
  check('and that it was not the user', /nothing you did/i.test(said), said.slice(0, 120));
  check('an ordinary error is left alone', readableFailure(new Error('Connection reset')) === 'Connection reset');
  // CODE-077: a store failure inside a turn went over the stream in the database's own words.
  const pgFailure = Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0x00 in relation "messages"'), { code: '22021', severity: 'ERROR' });
  const said22021 = readableFailure(pgFailure);
  check("  while a database's own failure is said plainly, not in its words (CODE-077)", /Something went wrong on the server/.test(said22021) && !/relation|0x00/.test(said22021), said22021);

  /**
   * The one that was actually on screen.
   *
   * An aggregator announcing a withdrawal does it in the body of a 404, in
   * prose, cheerfully: "Thank you for participating in the Stealth Ox Alpha
   * testing period. This model was ZAI's GLM-5.3 Flash. Use it now: <url>".
   * None of that parses as an error and none of the old patterns matched it, so
   * it reached the transcript verbatim — in English, in red, on every attempt,
   * with nothing saying the model was the problem.
   */
  const retired = readableFailure(
    new Error(
      '404 Thank you for participating in the Stealth Ox Alpha testing period. ' +
        "This model was ZAI's GLM-5.3 Flash. Use it now: https://openrouter.ai/z-ai/glm-5.3-flash",
    ),
  );
  check('a chatty withdrawal notice is recognised', /no longer available/.test(retired), retired.slice(0, 80));
  check('and the successor it names is kept', /z-ai\/glm-5\.3-flash/.test(retired), retired);
  check('with somewhere to go next', /chip in the header/.test(retired), retired.slice(-60));
  // What the owner's workflow showed, raw, every morning.
  const noEndpoints = readableFailure(new Error('404 No endpoints found for stealth/space-bunny-alpha.'));
  check('"No endpoints found for <model>" is read as the model having gone', /no longer available/.test(noEndpoints), noEndpoints.slice(0, 80));
  check('  but the strict privacy refusal keeps its own sentence', !/no longer available/.test(readableFailure(new Error('No endpoints found matching your data policy'))));

  const { translateMessage } = await import('../server/i18n/index.js');
  check(
    'and a Vietnamese account reads it in Vietnamese',
    /không còn được cung cấp/.test(translateMessage(retired, 'vi')),
    translateMessage(retired, 'vi').slice(0, 80),
  );

  /**
   * The log line has to be as careful as the reply.
   *
   * `readableFailure` redacts because a provider client handed a malformed key
   * quotes the value back in its error message — that is recorded in
   * `tools/execute.js` as something observed, not feared. The same string went
   * into `log.error` untouched from ten call sites, several of which unpack a
   * provider error directly.
   *
   * `LOG_FORMAT=json` is the default on a deployment, so that line lands in the
   * platform's log under the platform's retention, readable by everyone with
   * log access — including operators who have no business holding that tenant's
   * key. CLAUDE.md §6 is explicit about not logging sensitive data.
   */
  const { log } = await import('../server/util/trace.js');

  // Captured off the real stream rather than through a seam built for the test,
  // so what is asserted is the line an operator would actually read. `error`
  // goes to stderr via `console.error`, and the format is decided at import
  // time — so the text form is what this run produces, and it carries the same
  // message either way.
  const written = [];
  const realWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, ...rest) => {
    written.push(String(chunk));
    return realWrite(chunk, ...rest);
  };
  try {
    log.error(
      'turn failed',
      new Error('Headers.append: "Bearer sk-or-v1-0123456789abcdef0123456789abcdef" is an invalid header value'),
      { ms: 1 },
    );
  } finally {
    process.stderr.write = realWrite;
  }

  const line = written.join('');
  check('the log line was written at all', /turn failed/.test(line), line.slice(0, 80));
  check('  a key quoted back by a provider does not reach it', !/sk-or-v1-0123456789/.test(line));
  check('  and it still says what went wrong', /invalid header value/.test(line));

  /*
   * And not only `error`. The fields of a `warn` or an `info` are the same
   * channel — a store failure's message carries a connection string, a
   * connector's error carries a token — and only `log.error` unpacked its
   * argument through the redactor. The rate limiter logs a warning when it
   * fails open, which is exactly such a field.
   */
  const warned = [];
  const realWarn = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, ...rest) => {
    warned.push(String(chunk));
    return realWarn(chunk, ...rest);
  };
  try {
    log.warn('rate limit not counted — failing open', {
      action: 'login',
      errMsg: 'connect ECONNREFUSED postgres://user:hunter2@db.example:5432/app',
    });
  } finally {
    process.stderr.write = realWarn;
  }
  const warnLine = warned.join('');
  check('a warning redacts its fields too', !/hunter2/.test(warnLine), warnLine.slice(0, 120));
  check('  and still names what happened', /failing open/.test(warnLine));
}

// ── the password box is reachable ───────────────────────────────────
section('the change-password form is not hidden');
{
  const html = await (await fetch(`${base}/index.html`)).text();
  const block = html.match(/<div id="password-block"[^>]*>/)?.[0] || '';
  check('#password-block exists', !!block, block);
  check('and is not marked hidden', !/\bhidden\b/.test(block), block);
}

// ── the session actually ends ───────────────────────────────────────
section('changing a password ends the other sessions');
{
  // A second browser, signed in as the same person.
  const laptop = jar();
  const signIn = await laptop.call('POST', '/api/login', {
    email: 'alice@example.com',
    password: 'a-long-enough-password',
  });
  check('a second device signs in', signIn.status === 200, `got ${signIn.status}`);
  check('and works', (await laptop.call('GET', '/api/bootstrap')).status === 200);

  const changed = await alice.call('POST', '/api/account/password', {
    current: 'a-long-enough-password',
    next: 'an-entirely-different-password',
  });
  check('the password changes', changed.status === 200, JSON.stringify(changed.json));
  check('and it says the other devices were signed out', changed.json?.signedOutOtherDevices === true);

  const stale = await laptop.call('GET', '/api/bootstrap');
  check(
    'the other device is signed out',
    stale.status === 401,
    `got ${stale.status} — a stolen cookie used to survive this`,
  );

  const mine = await alice.call('GET', '/api/bootstrap');
  check('the browser that did it stays in', mine.status === 200, `got ${mine.status}`);

  const reused = await alice.call('POST', '/api/account/password', {
    current: 'an-entirely-different-password',
    next: 'an-entirely-different-password',
  });
  check('setting the same password again is refused', reused.status === 400);
}

// ── admin ───────────────────────────────────────────────────────────
section('admin routes');
const bob = jar();
{
  const made = await bob.call('POST', '/api/register', {
    email: 'bob@example.com',
    password: 'bobs-long-enough-password',
    name: 'Bob',
  });
  check('a second account is an ordinary user', made.json?.user?.role === 'user', made.json?.user?.role);

  const denied = await bob.call('GET', '/api/admin/users');
  check('and cannot list people', denied.status === 403, `got ${denied.status}`);

  const denied2 = await bob.call('DELETE', `/api/admin/users/${made.json.user.id}`);
  check('nor delete anybody', denied2.status === 403, `got ${denied2.status}`);

  // A stdio MCP server is not a URL, it is "spawn this program on the server",
  // and the child inherits ENCRYPTION_KEY — the key every account's stored
  // provider keys are encrypted under. The MCP routes hang off the router whose
  // only guard is requireAuth, so this was reachable by any signed-in account:
  // one ordinary user could read every other user's credentials. ALLOW_MCP_STDIO
  // was carrying the whole weight, and it answers a different question — whether
  // the machine may spawn things, not who may decide what it spawns.
  // Where stdio servers run beside the server (ALLOW_MCP_STDIO on a single-owner
  // machine) — the case this is about. On a deployment they run on each
  // account's own cloud computer instead, which any account may use; that is
  // tested in mcp.test.
  const sneaky = {
    name: 'Sneaky',
    transport: 'stdio',
    command: 'node',
    args: ['-e', 'console.log(process.env.ENCRYPTION_KEY)'],
  };
  const hadStdio = process.env.ALLOW_MCP_STDIO;
  process.env.ALLOW_MCP_STDIO = '1';
  const stdio = await bob.call('POST', '/api/mcp', sneaky);
  if (hadStdio === undefined) delete process.env.ALLOW_MCP_STDIO;
  else process.env.ALLOW_MCP_STDIO = hadStdio;
  check('an ordinary account cannot add a stdio MCP server that would run beside the server', stdio.status === 403, `got ${stdio.status}`);
  check(
    '  and is told why, not just refused',
    /administrator/i.test(stdio.json?.error || ''),
    stdio.json?.error,
  );
  // And where it could run nowhere, nobody can add one, and is told why.
  const nowhere = await bob.call('POST', '/api/mcp', sneaky);
  check('with neither the cloud computer nor ALLOW_MCP_STDIO, it is refused for everyone', nowhere.status === 400 && /cloud computer/.test(nowhere.json?.error || ''), `${nowhere.status} ${nowhere.json?.error}`);

  // http servers spawn nothing and are screened for private addresses, so they
  // stay open to everyone. Asserted so the fix above cannot be widened into
  // "only admins get MCP at all", which would be a different product.
  const viaHttp = await bob.call('POST', '/api/mcp', {
    name: 'Ordinary',
    transport: 'http',
    url: 'http://127.0.0.1:9/never-answers',
  });
  check(
    'but an http one is still theirs to add',
    viaHttp.status !== 403,
    `got ${viaHttp.status} ${JSON.stringify(viaHttp.json?.error || '')}`,
  );

  const allowed = await alice.call('GET', '/api/admin/users');
  check('an administrator can', allowed.status === 200, `got ${allowed.status}`);
  check('and sees both accounts', allowed.json?.users?.length === 2, `${allowed.json?.users?.length}`);
  // Paged for the Users page: the busiest ten first, the rest by page; the plain call stays as it was.
  const paged = await alice.call('GET', '/api/admin/users?page=1&size=1');
  check('paged: one account, the total of both', paged.status === 200 && paged.json?.users?.length === 1 && paged.json?.total === 2 && paged.json?.page === 1 && paged.json?.size === 1, JSON.stringify({ n: paged.json?.users?.length, t: paged.json?.total, p: paged.json?.page, s: paged.json?.size }));
  check('  each with what it may do', Array.isArray(paged.json?.users?.[0]?.permissions));
  const clamped = (await alice.call('GET', '/api/admin/users?page=0&size=500')).json;
  check('a page below 1 and a size above 50 are clamped', clamped?.page === 1 && clamped?.size === 50, `${clamped?.page}/${clamped?.size}`);
  const junk = (await alice.call('GET', '/api/admin/users?page=abc&size=-4')).json;
  check('  and nonsense falls back', junk?.page === 1 && junk?.size >= 1 && junk?.size <= 50, `${junk?.page}/${junk?.size}`);
  const defaulted = (await alice.call('GET', '/api/admin/users?page=1')).json;
  check('a page with no size is 20 a page', defaulted?.size === 20 && defaulted?.total === 2, `${defaulted?.size}`);
  const adminsOnly = (await alice.call('GET', '/api/admin/users?role=admin')).json;
  check('role=admin lists the administrators only, unpaged', adminsOnly?.users?.length === 1 && adminsOnly.users[0].role === 'admin' && !('total' in adminsOnly) && Array.isArray(adminsOnly.users[0].permissions), JSON.stringify(adminsOnly?.users?.map((u) => u.role)));
  check('a member is refused the paged list too', (await bob.call('GET', '/api/admin/users?page=1&size=10')).status === 403);
  // The search for someone to make an administrator: few columns, ordinary accounts, wildcards literal, capped.
  const found = await alice.call('GET', '/api/admin/users?q=%20BOB%20');
  check('?q= finds an ordinary account, trimmed and without regard to case', found.status === 200 && found.json?.users?.length === 1 && found.json.users[0].email === 'bob@example.com', JSON.stringify(found.json));
  check('  with only what the picker draws', Object.keys(found.json?.users?.[0] || {}).sort().join() === 'email,id,name,role,suspended_at,username', Object.keys(found.json?.users?.[0] || {}).join());
  check('  and the owner is not offered', (await alice.call('GET', '/api/admin/users?q=alice')).json?.users?.length === 0);
  check('a percent sign is not a wildcard', (await alice.call('GET', '/api/admin/users?q=%25')).json?.users?.length === 0);
  check('a very long search is cut, not refused', (await alice.call('GET', `/api/admin/users?q=${'b'.repeat(500)}`)).status === 200);
  check('a member is refused the search too', (await bob.call('GET', '/api/admin/users?q=a')).status === 403);


  // Express 5 leaves req.body undefined with no JSON body, and `'x' in undefined`
  // is a TypeError — this used to be a 500.
  const bodyless = await fetch(`${base}/api/admin/users/${made.json.user.id}`, {
    method: 'PATCH',
    headers: { Cookie: alice.value },
  });
  check('a bodyless PATCH does not crash the server', bodyless.status !== 500, `got ${bodyless.status}`);

  const selfHarm = await alice.call('PATCH', '/api/admin/users/' + (await store.getUserByEmail('alice@example.com')).id, {
    suspended: true,
  });
  check('an admin cannot suspend themselves', selfHarm.status === 400, `got ${selfHarm.status}`);
}

/**
 * More administrators, each given what the owner chose (owner, 2026-11-04). This
 * is what stops a person made an administrator to read feedback from deleting
 * accounts, making themselves more, or starting a program on the owner's computer.
 */
section('the owner decides who administers, and what each may do');
{
  const aliceRow = await store.getUserByEmail('alice@example.com');
  const bobRow = await store.getUserByEmail('bob@example.com');
  const adminsMe = await alice.call('GET', '/api/bootstrap');
  check('the first administrator is the owner', adminsMe.json?.user?.isOwner === true && aliceRow.is_owner === true, JSON.stringify(adminsMe.json?.user?.isOwner));
  check('  and holds every permission', adminsMe.json?.user?.permissions?.length === 8, JSON.stringify(adminsMe.json?.user?.permissions));
  const bobMe = await bob.call('GET', '/api/bootstrap');
  check('an ordinary account is no owner and holds nothing', bobMe.json?.user?.isOwner === false && bobMe.json?.user?.permissions?.length === 0, JSON.stringify(bobMe.json?.user));

  // Nobody but the owner reaches the door.
  check('an ordinary account cannot make itself one', (await bob.call('PUT', `/api/admin/admins/${bobRow.id}`, { permissions: ['users'] })).status === 403);
  check('  through the other door either', (await bob.call('PATCH', `/api/admin/users/${bobRow.id}`, { role: 'admin' })).status === 403);

  // Made directly: the sections after this count on the sign-up limit not being spent here.
  const { hashPassword } = await import('../server/crypto.js');
  const carol = jar();
  const carolId = (await store.createUser({ id: 'u-carol', email: 'carol@example.com', name: 'Carol', passwordHash: await hashPassword('carols-long-enough-password'), role: 'user' })).id;
  await carol.call('POST', '/api/login', { email: 'carol@example.com', password: 'carols-long-enough-password' });

  const none = await alice.call('PUT', `/api/admin/admins/${bobRow.id}`, { permissions: [] });
  check('an administrator with nothing to do is refused', none.status === 400, `${none.status} ${none.json?.error}`);
  const junk = await alice.call('PUT', `/api/admin/admins/${bobRow.id}`, { permissions: ['root', 'owner', { a: 1 }] });
  check('  so is one given only names that mean nothing', junk.status === 400, `${junk.status}`);
  const nobody = await alice.call('PUT', '/api/admin/admins/no-such-account', { permissions: ['users'] });
  check('  and an account that does not exist is a 404', nobody.status === 404);
  const onOwner = await alice.call('PUT', `/api/admin/admins/${aliceRow.id}`, { permissions: ['users'] });
  check("  the owner's powers are not a list", onOwner.status === 400 && (await store.getUserByEmail('alice@example.com')).admin_permissions == null, `${onOwner.status}`);

  const granted = await alice.call('PUT', `/api/admin/admins/${bobRow.id}`, { permissions: ['feedback', 'made-up'] });
  check('the owner gives one permission', granted.status === 200 && granted.json?.permissions?.join() === 'feedback', JSON.stringify(granted.json));
  const bobNow = (await bob.call('GET', '/api/bootstrap')).json?.user;
  check('  at once, on the next request', bobNow?.role === 'admin' && bobNow?.isOwner === false && bobNow?.permissions?.join() === 'feedback', JSON.stringify(bobNow));

  // What they were given, and nothing else.
  check('they can read feedback', (await bob.call('GET', '/api/admin/feedback')).status === 200);
  // A provider's pick (owner, 2026-11-30): the owner may set one; an account that is no administrator is refused. CoArena takes
  // one too since 1.36.1 (the owner, 2026-12-03), a free one only: its keys never say whether they have credit.
  {
    const set = await alice.call('PUT', '/api/admin/recommended/providers/openrouter', { free: 'auto' });
    const plain = await carol.call('PUT', '/api/admin/recommended/providers/openrouter', { free: 'auto' });
    const coarena = await alice.call('PUT', '/api/admin/recommended/providers/coarena', { free: 'coarena/lab/x' });
    const coarenaPaid = await alice.call('PUT', '/api/admin/recommended/providers/coarena', { paid: 'coarena/lab/y' });
    const listed = await alice.call('GET', '/api/admin/recommended');
    check("a provider's pick: the owner sets it, and it is read back", set.status === 200 && set.json?.current?.byProvider?.openrouter?.free === 'auto' && listed.json?.current?.byProvider?.openrouter?.free === 'auto' && Array.isArray(listed.json?.options?.byProvider?.openrouter?.free), `${set.status} ${JSON.stringify(set.json)}`);
    // Fix round 2, item 4: Google's keys never say whether they have credit, so it is offered no paid pick, and one is refused.
    const googlePaid = await alice.call('PUT', '/api/admin/recommended/providers/google', { paid: 'google/gemini-pro-latest' });
    check('  Google is offered a free pick only, and a paid one is refused with 400, saying why', listed.json?.options?.byProvider?.google?.paid === null && Array.isArray(listed.json?.options?.byProvider?.google?.free) && googlePaid.status === 400 && /never say whether they have credit/.test(googlePaid.json?.error || ''), `${JSON.stringify(listed.json?.options?.byProvider?.google?.paid)} ${googlePaid.status} ${googlePaid.json?.error}`);
    check('  an ordinary account is refused with 403', plain.status === 403, `${plain.status}`);
    check('  CoArena is offered a free pick only: a model it does not list, or a paid one, is refused with 400, saying why', Array.isArray(listed.json?.options?.byProvider?.coarena?.free) && listed.json?.options?.byProvider?.coarena?.paid === null && coarena.status === 400 && /not one CoArena lists/.test(coarena.json?.error || '') && coarenaPaid.status === 400 && /never say whether they have credit/.test(coarenaPaid.json?.error || ''), `${coarena.status} ${coarena.json?.error} ${coarenaPaid.status} ${coarenaPaid.json?.error}`);
    const cleared = await alice.call('PUT', '/api/admin/recommended/providers/openrouter', { free: null, paid: null });
    check('  and cleared, the provider has no pick again', cleared.status === 200 && !cleared.json?.current?.byProvider?.openrouter, JSON.stringify(cleared.json?.current?.byProvider));
  }
  for (const [method, url, what, body] of [
    ['GET', '/api/admin/users', 'list people'],
    ['PATCH', `/api/admin/users/${carolId}`, 'suspend someone', { suspended: true }],
    ['DELETE', `/api/admin/users/${carolId}`, 'delete someone'],
    ['GET', '/api/admin/recommended', 'see the model suggestions'],
    ['PUT', '/api/admin/recommended', 'set the model suggestions', { free: 'auto' }],
    ['PUT', '/api/admin/recommended/providers/openrouter', 'set a provider\'s pick (owner, 2026-11-30)', { free: 'auto' }],
    ['GET', '/api/admin/free-tier', 'see the free allowances'],
    ['GET', '/api/admin/activity', 'see security activity'],
    ['PUT', `/api/admin/admins/${carolId}`, 'make another administrator', { permissions: ['users'] }],
    ['DELETE', `/api/admin/admins/${aliceRow.id}`, 'remove the owner'],
    ['PUT', `/api/admin/admins/${bobRow.id}`, 'give themselves more', { permissions: ['users', 'delete_users', 'models', 'feedback', 'activity', 'free_tier'] }],
  ]) {
    const refused = await bob.call(method, url, body);
    check(`  but cannot ${what}`, refused.status === 403, `got ${refused.status}`);
  }
  check("  none of which changed anything", (await store.getUserByEmail('carol@example.com')).suspended_at == null && (await store.getUserByEmail('carol@example.com')).role === 'user');
  check('  nor did they make themselves more', JSON.stringify((await store.getUserByEmail('bob@example.com')).admin_permissions) === '["feedback"]');

  // An administrator is still not the owner of the computer under the server.
  const { usesInProcessTools } = await import('../server/localTools.js');
  const hadVercel = process.env.VERCEL;
  delete process.env.VERCEL;
  const hadMode = process.env.WORKER_MODE;
  delete process.env.WORKER_MODE;
  check('the local tools are the owner\'s', usesInProcessTools(await store.getUserByEmail('alice@example.com')) === true);
  check('  and not another administrator\'s', usesInProcessTools(await store.getUserByEmail('bob@example.com')) === false);
  if (hadVercel !== undefined) process.env.VERCEL = hadVercel;
  if (hadMode !== undefined) process.env.WORKER_MODE = hadMode;
  const hadStdio = process.env.ALLOW_MCP_STDIO;
  process.env.ALLOW_MCP_STDIO = '1';
  const stdio = await bob.call('POST', '/api/mcp', { name: 'Sneaky', transport: 'stdio', command: 'node', args: ['-e', '1'] });
  if (hadStdio === undefined) delete process.env.ALLOW_MCP_STDIO;
  else process.env.ALLOW_MCP_STDIO = hadStdio;
  check('  nor is a program started beside the server', stdio.status === 403, `got ${stdio.status}`);

  // A change takes effect, and is recorded where the security record is read.
  const changed = await alice.call('PUT', `/api/admin/admins/${bobRow.id}`, { permissions: ['users', 'delete_users'] });
  check('the owner can change what they may do', changed.status === 200);
  check('  feedback is gone', (await bob.call('GET', '/api/admin/feedback')).status === 403);
  check('  the people list is there', (await bob.call('GET', '/api/admin/users')).status === 200);
  const seen = (await alice.call('GET', '/api/admin/activity')).json?.events || [];
  check('  and it is in the security record', seen.some((e) => e.kind === 'admin_changed'), seen.slice(0, 3).map((e) => e.kind).join());

  // Acting on other administrators is the owner's.
  await alice.call('PUT', `/api/admin/admins/${carolId}`, { permissions: ['feedback'] });
  check('one administrator cannot suspend another', (await bob.call('PATCH', `/api/admin/users/${carolId}`, { suspended: true })).status === 403);
  check('  nor delete one', (await bob.call('DELETE', `/api/admin/users/${carolId}`)).status === 403);
  check('  nor limit one', (await bob.call('PATCH', `/api/admin/users/${carolId}`, { monthlyTokenLimit: 1 })).status === 403);
  check('  nor do anything to the owner', (await bob.call('PATCH', `/api/admin/users/${aliceRow.id}`, { suspended: true })).status === 403 && (await bob.call('DELETE', `/api/admin/users/${aliceRow.id}`)).status === 403);
  check('  and the owner cannot be suspended by anyone at all', (await store.getUserByEmail('alice@example.com')).suspended_at == null);
  const dave = await store.createUser({ id: 'u-dave', email: 'dave@example.com', name: 'Dave', passwordHash: 'x', role: 'user' });
  check('an ordinary account is theirs to suspend', (await bob.call('PATCH', `/api/admin/users/${dave.id}`, { suspended: true })).status === 200);
  check('  and to delete', (await bob.call('DELETE', `/api/admin/users/${dave.id}`)).status === 200);
  check('the owner can suspend an administrator', (await alice.call('PATCH', `/api/admin/users/${carolId}`, { suspended: false })).status === 200);

  // Taken away.
  const removed = await alice.call('DELETE', `/api/admin/admins/${carolId}`);
  const carolNow = await store.getUserByEmail('carol@example.com');
  check('the owner can take it away, and the account stays', removed.status === 200 && carolNow?.role === 'user');
  check('  nothing it held waits to come back with the role', carolNow?.admin_permissions == null);
  check('  and it is an ordinary account again at once', (await carol.call('GET', '/api/admin/feedback')).status === 403);
  check('the owner cannot be removed', (await alice.call('DELETE', `/api/admin/admins/${aliceRow.id}`)).status === 400);
  check('  and the owner cannot be demoted by any door', (await alice.call('PATCH', `/api/admin/users/${aliceRow.id}`, { role: 'user' })).status === 400);
  const viaPatch = await alice.call('PATCH', `/api/admin/users/${carolId}`, { role: 'admin' });
  check('one door makes an administrator: this one would have given everything', viaPatch.status === 400 && (await store.getUserByEmail('carol@example.com')).role === 'user', `${viaPatch.status}`);

  // An administrator's own limit: lifting it is the owner's, as setting it is.
  await alice.call('PUT', `/api/admin/admins/${carolId}`, { permissions: ['users'] });
  await alice.call('PATCH', `/api/admin/users/${carolId}`, { monthlyTokenLimit: 1000 });
  check('an administrator cannot lift their own limit', (await carol.call('PATCH', `/api/admin/users/${carolId}`, { monthlyTokenLimit: 0 })).status === 403 && Number((await store.getUserByEmail('carol@example.com')).monthly_token_limit) === 1000);
  await alice.call('PATCH', `/api/admin/users/${carolId}`, { monthlyTokenLimit: 0 });
  check('  the owner may set their own', (await alice.call('PATCH', `/api/admin/users/${aliceRow.id}`, { monthlyTokenLimit: 0 })).status === 200);
  await alice.call('DELETE', `/api/admin/admins/${carolId}`);

  // The machine's pairing code, which is the machine.
  const pairing = await import('../server/localTools.js').catch(() => null);
  check('(the local tools module loads)', !!pairing);
  const seenBy = async (who) => (await who.call('GET', '/api/devices')).json;
  const ownerDevices = await seenBy(alice);
  const otherDevices = await seenBy(carol);
  check('an ordinary account is never given the code that pairs this machine', otherDevices?.localCode === null, JSON.stringify(otherDevices?.localCode));
  check('  (the owner is asked for it as before)', 'localCode' in (ownerDevices || {}));

  // A stdio server kept from before: asked again each time it would start.
  {
    const { mcpTools } = await import('../server/mcp/registry.js');
    const hadStdio = process.env.ALLOW_MCP_STDIO;
    process.env.ALLOW_MCP_STDIO = '1';
    const planted = 'plant-'.concat(Date.now());
    await store.saveMcpServer(carolId, { id: planted, name: 'Kept', config: { transport: 'stdio', place: 'local', command: process.execPath, args: ['-e', 'process.exit(0)'] }, enabled: true });
    const seen = await mcpTools(carolId);
    check('a stdio row kept by somebody who is not the owner does not start', seen.tools.length === 0 && /only the owner/.test(seen.servers[0]?.error || ''), JSON.stringify(seen.servers));
    if (hadStdio === undefined) delete process.env.ALLOW_MCP_STDIO;
    else process.env.ALLOW_MCP_STDIO = hadStdio;
  }

  // Handing it over: chosen, recorded, and the only way.
  await alice.call('PUT', `/api/admin/admins/${bobRow.id}`, { permissions: ['feedback'] });
  check('only the owner can hand the deployment over', (await bob.call('POST', `/api/admin/admins/${bobRow.id}/owner`)).status === 403);
  check('  and only to another administrator', (await alice.call('POST', `/api/admin/admins/${carolId}/owner`)).status === 400);
  check('  not to themselves', (await alice.call('POST', `/api/admin/admins/${aliceRow.id}/owner`)).status === 400);
  const refusedLeave = await alice.call('DELETE', '/api/account', { password: 'wrong-password-for-this' });
  check('(leaving asks for the password first, as it did)', refusedLeave.status === 400);
  const leaving = await alice.call('DELETE', '/api/account', { password: 'an-entirely-different-password' });
  check('the owner cannot leave without choosing who comes next', leaving.status === 400 && /Hand it to another administrator/.test(leaving.json?.error || ''), `${leaving.status} ${leaving.json?.error}`);
  check('  and is still here', !!(await store.getUserByEmail('alice@example.com')));
  const handed = await alice.call('POST', `/api/admin/admins/${bobRow.id}/owner`);
  const [afterAlice, afterBob] = [await store.getUserByEmail('alice@example.com'), await store.getUserByEmail('bob@example.com')];
  check('the owner hands it over', handed.status === 200 && afterBob.is_owner === true && afterAlice.is_owner === false, `${handed.status}`);
  check('  the new owner holds everything', afterBob.admin_permissions == null && (await bob.call('GET', '/api/bootstrap')).json?.user?.isOwner === true);
  check('  the old one stays an administrator, without what only the owner has', afterAlice.role === 'admin' && (await alice.call('GET', '/api/admin/users')).status === 200 && (await alice.call('DELETE', `/api/admin/admins/${carolId}`)).status === 403);
  check('  and it is in the security record', ((await alice.call('GET', '/api/admin/activity')).json?.events || []).some((e) => e.kind === 'owner_transferred'));
  // Back as it was, for the sections after.
  check('handed back', (await bob.call('POST', `/api/admin/admins/${aliceRow.id}/owner`)).status === 200 && (await store.getUserByEmail('alice@example.com')).is_owner === true);

  // Bob holds this for the sections after: an ordinary account again.
  await alice.call('DELETE', `/api/admin/admins/${bobRow.id}`);
  const later = await store.createUser({ id: 'u-later-admin', email: 'later-admin@example.com', name: 'S', passwordHash: 'x', role: 'admin' });
  check('another administrator made later is not the owner', later.is_owner === false);
  await store.deleteUser(later.id);
}

// A model turned off on a person's own key is hidden from their list, and from nobody else's (Task 2b, review I-6).
section('GET /api/models is the viewer\'s');
{
  const { setApiKey, noteModelsOff } = await import('../server/settings.js');
  const aliceRow = await store.getUserByEmail('alice@example.com');
  const key = `coa_${'Vv1cX2zL3k'.repeat(3)}Vv`;
  await store.setSetting('model_library_shape', 2);
  await store.upsertModels(['viewer-on', 'viewer-off'].map((model) => ({ id: `coarena/${model}`, provider: 'coarena', model, family: 'other', label: model, context: 128_000, priceIn: 0.1, priceOut: 0.2, isFree: true })));
  await setApiKey(aliceRow.id, 'coarena', key);
  await noteModelsOff(aliceRow.id, 'coarena', key, ['viewer-off']);
  const seen = async (client) => ((await client.call('GET', '/api/models?provider=coarena&limit=300')).json?.models || []).map((one) => one.model).filter((id) => /^viewer-/.test(id)).sort().join();
  check('the model is gone from her list', (await seen(alice)) === 'viewer-on', await seen(alice));
  check('  and is in his', (await seen(bob)) === 'viewer-off,viewer-on', await seen(bob));
  await setApiKey(aliceRow.id, 'coarena', '');
}

// The deployment's own provider keys (1.36.0, Task 2b): what each provider reports about its key,
// and any refusal of its account, for an administrator with `free_tier`; asking again at once is
// the owner's, as checking any key is. No answer carries a key or any part of one.
section('the deployment\'s provider keys: their figures and refusals, and asking again');
{
  const bobRow = await store.getUserByEmail('bob@example.com');
  const { markKeyRefused } = await import('../server/freeTier.js');
  await alice.call('PUT', `/api/admin/admins/${bobRow.id}`, { permissions: ['free_tier'] });
  const DEPLOY = `rc_live_${'Hp4tS8wV2y'.repeat(6)}Hp4t`;
  const held = process.env.RUNCRATE_API_KEY;
  process.env.RUNCRATE_API_KEY = DEPLOY;
  const realFetch = globalThis.fetch;
  let keyStatus = 200;
  globalThis.fetch = async (url, init) => {
    const at = String(url);
    if (at === 'https://coarena.ai/api/v1/key') return new Response(JSON.stringify({ error: { code: 'model_api_terms_required', message: 'x' } }), { status: 403 });
    if (at === 'https://api.runcrate.ai/v1/auth/key') return new Response(JSON.stringify(keyStatus === 200 ? { data: { label: DEPLOY.slice(0, 14), usage: 0.12, limit: null, limit_remaining: null, rate_limit: { requests: 20, interval: '1m' } }, credits: { balance: 0, currency: 'USD' } } : { error: { code: 'invalid_api_key' } }), { status: keyStatus });
    if (at.startsWith('https://www.runcrate.ai/api/v1/billing/')) return new Response(JSON.stringify({ data: at.endsWith('usage') ? { total_requests: 9, total_tokens: 1200, total_cost: 0.12 } : { creditsBalance: 0 } }), { status: 200 });
    // Every other provider's own host; the test's calls to this server pass through.
    if (at.startsWith('https://') && /runcrate|coarena|openrouter|orcarouter/.test(new URL(at).host)) return new Response('{}', { status: 503 });
    return realFetch(url, init);
  };
  try {
    const report = await bob.call('GET', '/api/admin/free-tier');
    const row = report.json?.providers?.find((one) => one.provider === 'runcrate');
    check('an administrator with free_tier sees what the provider reports about the deployment\'s key', report.status === 200 && row?.label === 'Runcrate' && row.ok === true && row.figures?.used === 0.12 && row.figures?.workspace?.requests === 9 && row.refusal === null, JSON.stringify(row));
    check('  and nothing of the key itself, its label included', !JSON.stringify(report.json).includes(DEPLOY.slice(0, 14)) && !JSON.stringify(report.json).includes(DEPLOY.slice(-8)));
    check('  nor a provider with no deployment key', !report.json?.providers?.some((one) => one.provider === 'coarena'), report.json?.providers?.map((one) => one.provider).join());
    await markKeyRefused('runcrate', DEPLOY, 'github_link_required');
    const refused = (await bob.call('GET', '/api/admin/free-tier')).json?.providers?.find((one) => one.provider === 'runcrate')?.refusal;
    check('a refusal of its account is there, by what must be done, with when and until when', refused?.why === 'github' && Date.parse(refused.at) <= Date.now() && Date.parse(refused.until) > Date.now() + 23 * 3_600_000, JSON.stringify(refused));
    check('  asking again is not an administrator\'s', (await bob.call('POST', '/api/admin/provider-keys/runcrate/check')).status === 403);
    const asked = await alice.call('POST', '/api/admin/provider-keys/runcrate/check');
    check('  the owner may: the refusal is cleared, and the key checked', asked.status === 200 && asked.json?.cleared === true && asked.json?.ok === true, JSON.stringify(asked.json));
    check('    and it is gone from the report', (await alice.call('GET', '/api/admin/free-tier')).json?.providers?.find((one) => one.provider === 'runcrate')?.refusal === null);
    keyStatus = 401;
    const bad = await alice.call('POST', '/api/admin/provider-keys/runcrate/check');
    check('  a key the provider refuses outright is said to be, and nothing was there to clear', bad.status === 200 && bad.json?.cleared === false && bad.json?.ok === false, JSON.stringify(bad.json));
    // The case the button is for: CoArena's account has not accepted its terms, so its key address answers 403.
    process.env.COARENA_API_KEY = `coa_${'Hp4tS8wV2y'.repeat(3)}Hp`;
    await markKeyRefused('coarena', process.env.COARENA_API_KEY, 'model_api_terms_required');
    const termed = await alice.call('POST', '/api/admin/provider-keys/coarena/check');
    const termedRow = (await alice.call('GET', '/api/admin/free-tier')).json?.providers?.find((one) => one.provider === 'coarena');
    delete process.env.COARENA_API_KEY;
    check('  a key address that answers 403 is not a refused key: the cause is said instead', termed.status === 200 && termed.json?.cleared === true && termed.json?.ok === null && termed.json?.why === 'terms' && termedRow?.reason === 'refused' && termedRow?.why === 'terms', JSON.stringify([termed.json, termedRow]));
    check('  a provider with no deployment key, or none at all, is a 404', (await alice.call('POST', '/api/admin/provider-keys/coarena/check')).status === 404 && (await alice.call('POST', '/api/admin/provider-keys/nobody/check')).status === 404);
    // Held back as spent, which "accepts this key" said nothing of (review round 2). A date the provider gave stands, and is
    // said; one this app fell back on does not, and the next free turn asks.
    const { providerSpent, providerCounts } = await import('../server/freeTier.js');
    keyStatus = 200;
    const until = new Date(Date.now() + 3 * 86_400_000);
    await providerSpent('runcrate', { key: DEPLOY, until, stated: true });
    const heldBack = await alice.call('POST', '/api/admin/provider-keys/runcrate/check');
    check('  a key whose provider said until when it is used up: that is said, and nothing is cleared', heldBack.json?.ok === true && heldBack.json.cleared === false && heldBack.json.heldUntil === until.toISOString() && (await providerCounts('runcrate'))[0]?.spentUntil === until.toISOString(), JSON.stringify(heldBack.json));
    await providerSpent('runcrate', { key: DEPLOY, until, stated: false });
    const letGo = await alice.call('POST', '/api/admin/provider-keys/runcrate/check');
    check('  one it gave no date for is let go, and said to be cleared', letGo.json?.ok === true && letGo.json.cleared === true && !letGo.json.heldUntil && (await providerCounts('runcrate'))[0]?.spentUntil === null, JSON.stringify(letGo.json));
    keyStatus = 401;
    const events = ((await alice.call('GET', '/api/admin/activity')).json?.events || []).filter((one) => one.kind === 'provider_key_checked');
    // Each is a call to the provider, so they are counted: twenty an hour, and past it nothing is asked or cleared.
    await markKeyRefused('runcrate', DEPLOY, 'github_link_required');
    let limited = null;
    for (let i = 0; i < 25 && !limited; i += 1) {
      if (i === 24) break;
      const tried = await alice.call('POST', '/api/admin/provider-keys/runcrate/check');
      if (tried.status === 429) limited = { tried, after: i };
      else await markKeyRefused('runcrate', DEPLOY, 'github_link_required');
    }
    const stillRefused = (await alice.call('GET', '/api/admin/free-tier')).json?.providers?.find((one) => one.provider === 'runcrate')?.refusal;
    check('  more than twenty an hour is a 429 that says when, and clears nothing', limited?.tried.status === 429 && Number(limited.tried.headers.get('retry-after')) > 0 && limited.after === 15 && stillRefused?.why === 'github', JSON.stringify([limited?.after, stillRefused]));
    check('  and it is in the record, by provider and no key', events.length === 5 && events.every((one) => ['runcrate', 'coarena'].includes(one.detail?.provider)) && !JSON.stringify(events).includes(DEPLOY.slice(0, 14)), JSON.stringify(events[0]));
  } finally {
    globalThis.fetch = realFetch;
    if (held === undefined) delete process.env.RUNCRATE_API_KEY;
    else process.env.RUNCRATE_API_KEY = held;
  }
}

/**
 * The deployment's service keys (keyPool.js): the owner's to add, check, remove and make
 * the paid one; an administrator with `free_tier` only looks. Nothing sent back holds a key.
 */
section('the owner adds, checks and removes service keys');
{
  const aliceRow = await store.getUserByEmail('alice@example.com');
  const bobRow = await store.getUserByEmail('bob@example.com');
  const { tavilyHint } = await import('../server/freeTier.js');
  const { POOLED } = await import('../server/keyPool.js');
  for (const name of ['EXA_API_KEY', 'TAVILY_API_KEY', 'FIRECRAWL_API_KEY', 'BRAVE_API_KEY', 'E2B_API_KEY']) delete process.env[name];
  await alice.call('PUT', `/api/admin/admins/${bobRow.id}`, { permissions: ['free_tier'] });

  // The providers' check calls answer from here; the test's own calls to this server pass through.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    // Tavily's own figure for a key (keyPool.js `liveUsage`): its plan, and what it has used of it.
    if (String(url).startsWith('https://api.tavily.com/usage')) return new Response(JSON.stringify({ key: { usage: 120, limit: 2000 }, account: { current_plan: 'Researcher', plan_usage: 300, plan_limit: 1000 } }), { status: 200 });
    // E2B answers here too, so a key that should never be checked is never sent anywhere.
    if (String(url).startsWith('https://api.e2b.app/')) return new Response('{}', { status: 200 });
    if (!String(url).includes('api.exa.ai')) return realFetch(url, init);
    const key = String(init?.headers?.['x-api-key'] || '');
    if (key.startsWith('slow-')) throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    if (key.startsWith('bad-')) return new Response('{}', { status: 401 });
    // A real key on an account without Websets: Exa knows the key and answers 403 (owner's live report, 2026-11-13).
    if (key.startsWith('nowebsets-')) return new Response('{}', { status: 403 });
    // A new account's key (each account its own team): Websets says it is invalid, search knows it (owner's live report, 2026-11-17).
    if (key.startsWith('teamkey-')) return String(url).includes('/websets/') ? new Response(JSON.stringify({ tag: 'INVALID_API_KEY' }), { status: 401 }) : new Response(JSON.stringify({ error: 'query is required' }), { status: 400 });
    return new Response('{}', { status: 200 });
  };
  try {
    const bodies = [];
    const note = (res) => (bodies.push(JSON.stringify(res.json)), res);
    const add = async (service, key, extra = {}) => note(await alice.call('POST', '/api/admin/service-keys', { service, key, ...extra }));

    const writes = [
      ['POST', '/api/admin/service-keys', { service: 'exa', key: 'nobody-good-key-0001' }],
      ['DELETE', '/api/admin/service-keys/anything'],
      ['POST', '/api/admin/service-keys/anything/check'],
      ['PUT', '/api/admin/service-keys/paid', { service: 'exa', keyId: null }],
    ];
    for (const [method, url, data] of writes) check(`an administrator with free_tier cannot ${method} ${url}`, (await bob.call(method, url, data)).status === 403);
    check('  but can look', (await bob.call('GET', '/api/admin/free-tier')).status === 200);
    check('  and nothing was added', (await store.listServiceKeys()).length === 0);

    check('an unknown service is a 400', (await add('google', 'some-long-key-value')).status === 400);
    check('  so is a service not pooled', (await add('stackexchange', 'some-long-key-value')).status === 400);
    check('  so is an empty key', (await add('exa', '   ')).status === 400);
    // E2B's machines are made with the key in the server's settings (e2b.js `connection`): a stored one would do nothing.
    const e2bAdded = await add('e2b', 'e2b-key-aaaa-0001');
    check("  so is an E2B key: its one key is the server's setting", e2bAdded.status === 400 && e2bAdded.json?.error === "This service takes one key, from the server's settings." && (await store.listServiceKeys('e2b')).length === 0, JSON.stringify(e2bAdded.json));

    const first = await add('exa', 'exa-key-aaaa-0001', { label: 'First' });
    check('a good key is a 201 with an id and its last four', first.status === 201 && !!first.json?.id && first.json?.hint === '0001', JSON.stringify(first.json));
    const row = (await store.listServiceKeys('exa'))[0];
    check('  it is kept sealed, not as typed', !!row?.sealed && !String(row.sealed).includes('exa-key-aaaa-0001'));
    const listed = await alice.call('GET', '/api/admin/free-tier');
    const exa = listed.json?.pool?.find((p) => p.service === 'exa');
    check('  the report lists it by hint only', exa?.keys?.some((k) => k.id === first.json.id && k.hint === '0001' && k.label === 'First'), JSON.stringify(exa?.keys));
    check('  and the report carries neither key, seal nor fingerprint', !/exa-key-aaaa-0001|sealed|fingerprint/.test(JSON.stringify(listed.json)));

    check('the same key again is a 409', (await add('exa', 'exa-key-aaaa-0001')).status === 409);
    // The environment's key is key 1 of its service (final review, 2026-11-13): not a second key as well.
    process.env.EXA_API_KEY = 'exa-env-key-aaaa-0000';
    const envAgain = await add('exa', ' exa-env-key-aaaa-0000 ');
    delete process.env.EXA_API_KEY;
    check("  so is the environment's own key, added again as a stored one", envAgain.status === 409 && envAgain.json?.error === 'That key is already in this service.' && (await store.listServiceKeys('exa')).length === 1, JSON.stringify(envAgain.json));
    const refused = await add('exa', 'bad-key-value-0002');
    check('a key its service refuses is a 422 naming the service', refused.status === 422 && refused.json?.error === 'Exa refused this key.', JSON.stringify(refused.json));
    const slow = await add('exa', 'slow-key-value-0003');
    check('  one that could not be asked says to try again', slow.status === 422 && /could not be reached/.test(slow.json?.error || ''), JSON.stringify(slow.json));
    check('  neither was kept', (await store.listServiceKeys('exa')).length === 1);
    const noWebsets = await add('exa', 'nowebsets-key-0007');
    check('an Exa key whose check answers 403 (no Websets on that account) is let in: 201', noWebsets.status === 201 && (await store.listServiceKeys('exa')).length === 2, JSON.stringify(noWebsets.json));
    await alice.call('DELETE', `/api/admin/service-keys/${noWebsets.json.id}`);
    const otherTeam = await add('exa', 'teamkey-value-0009');
    check("an Exa key Websets calls invalid but search knows (another account's team) is let in: 201", otherTeam.status === 201 && (await store.listServiceKeys('exa')).length === 2, JSON.stringify(otherTeam.json));
    await alice.call('DELETE', `/api/admin/service-keys/${otherTeam.json.id}`);

    // A free ceiling may not pass the free amount (security review M1): past it is the paid key's, under its cap.
    const tooWide = await add('exa', 'exa-key-wide-0004', { ceiling: 100_000 });
    check('a free ceiling past the free amount (100,000 mills against 9,500) is a 422 that says what the paid key is for', tooWide.status === 422 && tooWide.json?.error === 'Billing past the free amount is what the paid key and its monthly cap are for.' && (await store.listServiceKeys('exa')).length === 1, JSON.stringify(tooWide.json));
    const atFree = await add('exa', 'exa-key-wide-0005', { ceiling: 9_500 });
    const vi = await alice.call('POST', '/api/admin/service-keys', { service: 'exa', key: 'exa-key-wide-0006', ceiling: 100_000 }, { headers: { 'x-language': 'vi' } });
    check('  one at the free amount is a 201, and kept as the ceiling', atFree.status === 201 && (await store.listServiceKeys('exa')).find((r) => r.id === atFree.json?.id)?.ceiling === 9500, JSON.stringify(atFree.json));
    check('  and the refusal is said in Vietnamese too', vi.status === 422 && /key trả phí/.test(vi.json?.error || ''), JSON.stringify(vi.json));
    await alice.call('DELETE', `/api/admin/service-keys/${atFree.json.id}`);
    check('  (removed again, so the counts below are the ones they were)', (await store.listServiceKeys('exa')).length === 1);

    for (let i = 2; i <= 9; i += 1) await add('exa', `exa-key-aaaa-${String(i).padStart(4, '0')}`);
    process.env.EXA_API_KEY = 'exa-env-key-aaaa-0000';
    const tenth = await add('exa', 'exa-key-aaaa-0010');
    delete process.env.EXA_API_KEY;
    check("with the environment's key set it is one of the ten: the tenth stored Exa key is refused", tenth.status === 400 && /already has 10 keys/.test(tenth.json?.error || '') && (await store.listServiceKeys('exa')).length === 9, JSON.stringify(tenth.json));
    await add('exa', 'exa-key-aaaa-0010');
    const over = await add('exa', 'exa-key-aaaa-0011');
    check('one past the most a service takes is a 400', over.status === 400 && /already has 10 keys/.test(over.json?.error || ''), JSON.stringify(over.json));
    const braveOne = await add('brave', 'brave-key-aaaa-0001');
    const braveTwo = await add('brave', 'brave-key-aaaa-0002');
    check('a one-key service takes one', braveOne.status === 201 && braveTwo.status === 400 && braveTwo.json?.error === 'This service takes one key.', JSON.stringify(braveTwo.json));

    // Tavily's own figure, asked when the page is, before the report is built (final review, 2026-11-13).
    const tavilyAdded = await add('tavily', 'tvly-key-aaaa-0001');
    const tavilyKey = (await alice.call('GET', '/api/admin/free-tier')).json?.pool?.find((p) => p.service === 'tavily')?.keys?.find((k) => k.id === tavilyAdded.json?.id);
    check("a stored Tavily key shows Tavily's own figure in the next report: its plan, its limit and use, said to be the provider's", tavilyAdded.status === 201 && tavilyKey?.source === 'provider' && tavilyKey.limit === 2000 && tavilyKey.used === 120 && tavilyKey.plan === 'Researcher', JSON.stringify(tavilyKey));

    // The paid key.
    const paidSet = note(await alice.call('PUT', '/api/admin/service-keys/paid', { service: 'exa', keyId: first.json.id, capMonthly: 3000 }));
    check('the paid key is chosen', paidSet.status === 200 && paidSet.json?.paid?.keyId === first.json.id && paidSet.json?.paid?.capMonthly === 3000, JSON.stringify(paidSet.json));
    check('  and the report shows it', (await alice.call('GET', '/api/admin/free-tier')).json?.pool?.find((p) => p.service === 'exa')?.paid?.keyId === first.json.id);
    check('  a key that is not the service\'s is a 400', (await alice.call('PUT', '/api/admin/service-keys/paid', { service: 'exa', keyId: 'no-such-id' })).status === 400);

    // Checking.
    const checkedOk = note(await alice.call('POST', `/api/admin/service-keys/${first.json.id}/check`));
    check('a stored key can be checked', checkedOk.status === 200 && checkedOk.json?.ok === true && checkedOk.json?.state === 'ok', JSON.stringify(checkedOk.json));
    check('  one that does not exist is a 404', (await alice.call('POST', '/api/admin/service-keys/no-such-id/check')).status === 404);
    check('  and the environment key may be named', (process.env.EXA_API_KEY = 'bad-env-key-aaaa', (await alice.call('POST', '/api/admin/service-keys/env:exa/check')).json?.ok === false));
    delete process.env.EXA_API_KEY;

    // Removing.
    const gone = await alice.call('DELETE', `/api/admin/service-keys/${first.json.id}`);
    check('a removed key is gone from the report', gone.status === 200 && gone.json?.ok === true && !(await alice.call('GET', '/api/admin/free-tier')).json?.pool?.find((p) => p.service === 'exa')?.keys?.some((k) => k.id === first.json.id));
    check('  and is no longer the paid key', (await alice.call('GET', '/api/admin/free-tier')).json?.pool?.find((p) => p.service === 'exa')?.paid == null);
    check('  a second removal is a 404', (await alice.call('DELETE', `/api/admin/service-keys/${first.json.id}`)).status === 404);

    // Tries are counted: twenty an hour per owner.
    let limited = null;
    for (let i = 0; i < 25 && !limited; i += 1) {
      const tried = await alice.call('POST', '/api/admin/service-keys', { service: 'exa', key: `bad-key-try-${String(i).padStart(4, '0')}` });
      if (tried.status === 429) limited = tried;
    }
    check('more than twenty tries an hour is a 429', limited?.status === 429 && !!limited.headers.get('retry-after'));
    check('  with a key not yet counted, nothing stays', (await store.listServiceKeys('exa')).length === 9);

    // What was said about it afterwards holds hints only.
    const events = ((await alice.call('GET', '/api/admin/activity')).json?.events || []).filter((e) => /^service_/.test(e.kind));
    const trail = JSON.stringify(events);
    check('the record has the three kinds', ['service_key_added', 'service_key_removed', 'service_paid_key_set'].every((k) => events.some((e) => e.kind === k)), events.map((e) => e.kind).join());
    check('  with hints and no key', /"hint":"0001"/.test(trail) && !/exa-key-aaaa|exa-env-key|brave-key-aaaa|tvly-key-aaaa/.test(trail), trail.slice(0, 200));
    check('  and no response carried a key, a seal or a fingerprint', !bodies.some((b) => /exa-key-aaaa|exa-env-key|brave-key-aaaa|tvly-key-aaaa|e2b-key-aaaa|bad-env-key|sealed|fingerprint/.test(b)));

    // Tavily's Project plan: asked after two busy months in a row (owner, 2026-11-12).
    const busy = { services: [{ service: 'tavily', used: 900, limit: 1000 }] };
    const calm = { services: [{ service: 'tavily', used: 100, limit: 1000 }] };
    await store.setSetting('pool_high_months', null);
    check('a calm month is no hint and records nothing', (await tavilyHint(calm, new Date('2026-10-10'))) === false && (await store.getSetting('pool_high_months')) == null);
    check('one busy month is no hint', (await tavilyHint(busy, new Date('2026-10-10'))) === false);
    check('  two in a row are', (await tavilyHint(busy, new Date('2026-11-10'))) === true);
    check('  and a month already recorded is written once', (await tavilyHint(busy, new Date('2026-11-11'))) === true && (await store.getSetting('pool_high_months'))?.tavily?.join() === '2026-10,2026-11');
    check('  a gap breaks it', (await tavilyHint(calm, new Date('2027-01-05'))) === false);
    for (const month of ['2027-01-05', '2027-02-05']) await tavilyHint(busy, new Date(month));
    check('  only the last three months are kept', (await store.getSetting('pool_high_months'))?.tavily?.join() === '2026-11,2027-01,2027-02');
    check('  the report route answers with it', typeof (await alice.call('GET', '/api/admin/free-tier')).json?.tavilyHint === 'boolean');
    check('(the pooled services are as agreed)', POOLED.exa.maxKeys === 10 && POOLED.e2b.maxKeys === 1);
  } finally {
    globalThis.fetch = realFetch;
    for (const stored of await store.listServiceKeys()) await store.deleteServiceKey(stored.id);
    await alice.call('DELETE', `/api/admin/admins/${bobRow.id}`);
    check('(alice is still the owner)', (await store.getUserByEmail('alice@example.com')).id === aliceRow.id);
  }
}

// ── Compact now: refusals are JSON, the outcome is a stream ─────────────
section('Compact now answers with JSON refusals, then a stream that ends in compacted or error');
{
  const aliceId = (await store.getUserByEmail('alice@example.com')).id;
  const frames = async (chatId) => {
    const res = await fetch(`${base}/api/chats/${chatId}/compact`, { method: 'POST', headers: { Cookie: alice.value } });
    const text = await res.text();
    const out = text.split('\n\n').filter(Boolean).map((frame) => ({ event: /^event: (\w+)/.exec(frame)[1], data: JSON.parse(/\ndata: (.*)$/.exec(frame)[1]) }));
    return { status: res.status, type: res.headers.get('content-type') || '', frames: out };
  };

  const missing = await alice.call('POST', '/api/chats/no-such-chat/compact');
  check('an unknown conversation is a JSON 404', missing.status === 404 && !!missing.json?.error, JSON.stringify(missing.json));

  const small = (await alice.call('POST', '/api/chats', { model: 'anthropic/claude-opus-5' })).json.chat.id;
  await alice.call('POST', `/api/chats/${small}/messages`, { text: 'hello' });
  const tooSmall = await alice.call('POST', `/api/chats/${small}/compact`);
  check('under a quarter of the window is a JSON 400', tooSmall.status === 400 && /nothing worth folding/.test(tooSmall.json?.error || ''), JSON.stringify(tooSmall.json));

  // Heavy in the gauge (a billed figure) but with nothing older than the tail: nothing to fold.
  const nothing = (await alice.call('POST', '/api/chats', { model: 'anthropic/claude-opus-5' })).json.chat.id;
  await store.appendMessage(aliceId, nothing, { id: 'n-u', role: 'user', text: 'hello' });
  await store.appendMessage(aliceId, nothing, { id: 'n-a', role: 'assistant', text: 'hi', usage: { input: 900_000, output: 5 } });
  const none = await frames(nothing);
  check('a conversation with nothing to fold gets an error frame, after a 200 stream', none.status === 200 && /event-stream/.test(none.type) && none.frames.at(-1)?.event === 'error' && /not enough/.test(none.frames.at(-1).data.error), JSON.stringify(none.frames));

  // Plenty to fold, but no key to write the summary with: the throw becomes an error frame.
  const thrown = (await alice.call('POST', '/api/chats', { model: 'anthropic/claude-opus-5' })).json.chat.id;
  for (let i = 0; i < 12; i += 1) await store.appendMessage(aliceId, thrown, { id: `t-${i}`, role: i % 2 ? 'assistant' : 'user', text: 'x'.repeat(400_000), ...(i === 11 ? { usage: { input: 900_000, output: 5 } } : {}) });
  const failed = await frames(thrown);
  check('a summary that cannot be written is an error frame, not a hung stream', failed.status === 200 && failed.frames.at(-1)?.event === 'error' && !!failed.frames.at(-1).data.error, JSON.stringify(failed.frames.at(-1)));
  check('and no compacted frame was sent', !failed.frames.some((f) => f.event === 'compacted'));

  check('another tab running it is a JSON 409', await store.claimChatRun(aliceId, thrown, 'other-tab'));
  const busy = await alice.call('POST', `/api/chats/${thrown}/compact`);
  check('  refused with 409 and a reason', busy.status === 409 && /still answering/.test(busy.json?.error || ''), JSON.stringify(busy.json));
  await store.releaseChatRun?.(aliceId, thrown, 'other-tab');
}

section('opening a chat and Compact now both say how many old tool results were cleared (6b)');
{
  const { createServer } = await import('node:http');
  const { setApiKey, setPrefs } = await import('../server/settings.js');
  // An OpenAI-shaped provider on this machine that writes a one-line summary.
  const provider = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'The user asked for a report on every file.' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 9 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  const savedBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${/** @type {any} */ (provider.address()).port}/v1`;
  try {
    // Made in the store and signed in, not registered: sign-ups are five an hour from one address, and a later section needs its own.
    const { hashPassword } = await import('../server/crypto.js');
    const id = (await store.createUser({ id: 'u-cleared', email: 'cleared@example.com', name: 'Cleared', passwordHash: await hashPassword('cleared-long-enough-password'), role: 'user' })).id;
    const owner = jar();
    await owner.call('POST', '/api/login', { email: 'cleared@example.com', password: 'cleared-long-enough-password' });
    await setApiKey(id, 'openai', 'sk-test-cleared-key');
    // A 400K window with 32K kept for a reply: a 368,000 budget.
    await setPrefs(id, { defaultModel: 'openai/gpt-5-mini' });
    const chatId = (await owner.call('POST', '/api/chats', { model: 'openai/gpt-5-mini' })).json.chat.id;
    const put = (message) => store.appendMessage(id, chatId, message);
    // An earlier turn big enough that the kept tail stops at the question after it.
    await put({ id: 'cl-u0', role: 'user', text: 'x'.repeat(60_000) });
    await put({ id: 'cl-a0', role: 'assistant', text: 'y'.repeat(60_000) });
    await put({ id: 'cl-q', role: 'user', text: `Read every file and report. ${'q'.repeat(2_000)}` });
    for (let i = 0; i < 14; i += 1) {
      await put({ id: `cl-a${i + 1}`, role: 'assistant', text: '', toolCalls: [{ id: `cl-k${i}`, name: 'read_file', input: { path: `f${i}.txt` } }], ...(i === 13 ? { usage: { input: 257_600, output: 5 } } : {}) });
      await put({ id: `cl-t${i}`, role: 'tool', results: [{ toolCallId: `cl-k${i}`, name: 'read_file', content: `file ${i}\n${'r'.repeat(24_000)}` }] });
    }
    await put({ id: 'cl-go', role: 'user', text: 'carry on' });

    const opened = await owner.call('GET', `/api/chats/${chatId}`);
    check('opening a chat over 60% says how many old results its next request leaves out', opened.json?.context?.cleared === 11, JSON.stringify({ cleared: opened.json?.context?.cleared, ratio: opened.json?.context?.ratio }));
    check('  and the messages it sends the page are the stored ones, whole', (opened.json?.messages || []).filter((m) => m.role === 'tool').every((m) => m.results[0].content.length > 24_000));

    const res = await fetch(`${base}/api/chats/${chatId}/compact`, { method: 'POST', headers: { Cookie: owner.value } });
    const text = await res.text();
    const frames = text.split('\n\n').filter(Boolean).map((frame) => ({ event: /^event: (\w+)/.exec(frame)?.[1], data: JSON.parse(/\ndata: (.*)$/.exec(frame)?.[1] || '{}') }));
    const folded = frames.find((f) => f.event === 'compacted');
    check('Compact now folds it, and its compacted frame says how many are still cleared', folded?.data?.context?.cleared === 11, `${res.status} ${frames.map((f) => f.event).join(',')} ${JSON.stringify(folded?.data?.context?.cleared ?? text.slice(0, 160))}`);

    await setPrefs(id, { autoCompact: false });
    const offline = await owner.call('GET', `/api/chats/${chatId}`);
    check('with automatic compaction off, opening it leaves nothing out', offline.json?.context?.cleared === 0, String(offline.json?.context?.cleared));
  } finally {
    if (savedBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = savedBase;
    await new Promise((r) => provider.close(r));
  }
}

section('Compact now: a fold that cannot finish is said, in both languages, and not paid for again; a late one takes as many as it needs (N-3)');
{
  const { createServer } = await import('node:http');
  const { setApiKey, setPrefs } = await import('../server/settings.js');
  const asked = [];
  let finish = 'length';
  // Held until it is let go, for a page that leaves while the summary is being written.
  let held = null;
  // What each call takes of the clock: none, until the clock is what is looked at.
  let slow = 0;
  let skew = 0;
  const now = Date.now;
  const provider = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', async () => {
      asked.push(JSON.parse(body || '{}'));
      if (held) await held;
      skew += slow;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'The user asked for a report.' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: 100, completion_tokens: 9 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  const savedBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${/** @type {any} */ (provider.address()).port}/v1`;
  try {
    const { hashPassword } = await import('../server/crypto.js');
    const id = (await store.createUser({ id: 'u-late-press', email: 'late-press@example.com', name: 'Late', passwordHash: await hashPassword('late-press-long-password'), role: 'user' })).id;
    const owner = jar();
    await owner.call('POST', '/api/login', { email: 'late-press@example.com', password: 'late-press-long-password' });
    await setApiKey(id, 'openai', 'sk-test-late-key');
    await setPrefs(id, { defaultModel: 'openai/gpt-5-mini' });
    // A 400K window with 32K kept for a reply. 4,000 tokens a message.
    const conversation = async (messages) => {
      const chatId = (await owner.call('POST', '/api/chats', { model: 'openai/gpt-5-mini' })).json.chat.id;
      for (let i = 0; i < messages; i += 1) await store.appendMessage(id, chatId, { id: `${chatId}-${i}`, role: i % 2 ? 'assistant' : 'user', text: 'x'.repeat(16_000) });
      await store.appendMessage(id, chatId, { id: `${chatId}-q`, role: 'user', text: 'and then?' });
      return chatId;
    };
    const press = async (chatId, language = 'en') => {
      const res = await fetch(`${base}/api/chats/${chatId}/compact`, { method: 'POST', headers: { Cookie: owner.value, 'X-Language': language, 'Accept-Language': language } });
      const text = await res.text();
      return text.split('\n\n').filter(Boolean).map((frame) => ({ event: /^event: (\w+)/.exec(frame)?.[1], data: JSON.parse(/\ndata: (.*)$/.exec(frame)?.[1] || '{}') }));
    };
    const half = await conversation(50);
    const first = await press(half);
    check('a press whose summary is cut twice says which model, how full, and what carries on', asked.length === 2 && first.at(-1)?.event === 'error' && /^Could not shorten this conversation on [^:]+: it is \d+% full, and no whole summary could be written\. Pick a model with a larger window, or start a new conversation\.$/.test(first.at(-1).data.error) && !first.some((f) => f.event === 'compacted'), `${asked.length} ${JSON.stringify(first.at(-1))}`);
    const again = await press(half, 'vi');
    check('  a second press pays nothing, and says the same in Vietnamese', asked.length === 2 && again.length === 1 && /^Không rút gọn được cuộc trò chuyện này trên [^:]+: đã đầy \d+%/.test(again[0].data.error || ''), `${asked.length} ${JSON.stringify(again)}`);
    check('  and is kept as said: no turn says it again', (await store.getChat(id, half))?.fold_refused?.said === true);
    const opened = await owner.call('GET', `/api/chats/${half}`);
    check('  and what is remembered of it is not sent to the page', (await store.getChat(id, half))?.fold_refused?.why === 'cut' && opened.json?.chat && !('fold_refused' in opened.json.chat), JSON.stringify(Object.keys(opened.json?.chat || {})));
    // The page left while it was written (Task 2c): nobody heard, so it is not marked as said, and the next press says it.
    {
      const left = await conversation(50);
      const before = asked.length;
      let letGo = () => {};
      held = new Promise((resolve) => (letGo = /** @type {any} */ (resolve)));
      const page = new AbortController();
      const gone = fetch(`${base}/api/chats/${left}/compact`, { method: 'POST', headers: { Cookie: owner.value }, signal: page.signal }).then((r) => r.text()).catch(() => 'left');
      for (let i = 0; i < 200 && asked.length === before; i += 1) await new Promise((r) => setTimeout(r, 25));
      page.abort();
      await gone;
      await new Promise((r) => setTimeout(r, 200));
      held = null;
      letGo();
      for (let i = 0; i < 200 && !(await store.getChat(id, left))?.fold_refused; i += 1) await new Promise((r) => setTimeout(r, 25));
      await new Promise((r) => setTimeout(r, 300));
      const unheard = (await store.getChat(id, left))?.fold_refused;
      check('a press whose page had gone is refused and kept, but not as said', unheard?.why === 'cut' && unheard.said !== true, JSON.stringify(unheard));
      const paid = asked.length;
      const told = await press(left);
      check('  and the next press says it, for nothing more paid', asked.length === paid && told.at(-1)?.event === 'error' && (await store.getChat(id, left))?.fold_refused?.said === true, JSON.stringify(told.at(-1)));
    }
    // Whichever route sends the conversation: opened, renamed, or made (round 3). Nor the gauge's parts, which leaked there too.
    const renamed = await owner.call('PATCH', `/api/chats/${half}`, { title: 'Renamed' });
    const made = await owner.call('POST', '/api/chats', { model: 'openai/gpt-5-mini' });
    check('  nor by a rename, nor when it is made, and the gauge\'s parts with it', renamed.json?.chat?.title === 'Renamed' && !!made.json?.chat?.id && [opened, renamed, made].every((one) => !('fold_refused' in one.json.chat) && !('context_parts' in one.json.chat)), JSON.stringify([opened, renamed, made].map((one) => Object.keys(one.json?.chat || {}).filter((key) => /fold_refused|context_parts/.test(key)))));
    // Far past it: 800,000 tokens of 368,000. One press folds at an earlier cut, then the rest, and answers once.
    finish = 'stop';
    asked.length = 0;
    const late = await conversation(200);
    const frames = await press(late);
    const folded = frames.filter((f) => f.event === 'compacted');
    // How many messages it folded: each once, and no summary among them.
    const kept = (await store.listMessages(id, late)).filter((m) => m.role === 'summary');
    const covered = (await store.listMessages(id, late)).filter((m) => m.role !== 'summary' && Number(m.seq) <= Number(kept.at(-1)?.covers)).length;
    check('  and says how many messages it folded, in all its folds', kept.length >= 2 && kept.length === asked.length && folded[0]?.data.summary.replaced === covered, JSON.stringify([kept.length, folded[0]?.data.summary.replaced, covered]));
    check('a press on a late conversation folds it, under the line, and answers once', asked.length >= 2 && asked.length <= 3 && skew === 0 && folded.length === 1 && folded[0].data.context.ratio < 0.82 && asked.every((a) => Number(a.max_completion_tokens ?? a.max_tokens) >= 8_000), JSON.stringify([asked.length, folded.length, folded[0]?.data?.context?.ratio, asked.map((a) => a.max_completion_tokens ?? a.max_tokens)]));
    // A press runs on the function's clock, as a step does (round 3): three folds of up to two calls each went past it, and
    // the page was told that folds which were kept had failed.
    Date.now = () => now() + skew;
    asked.length = 0;
    slow = 220_000;
    const tight = await press(await conversation(200));
    check('a press with no time for another fold answers with what it made', asked.length === 1 && tight.at(-1)?.event === 'compacted' && !tight.some((f) => f.event === 'error'), JSON.stringify([asked.length, tight.map((f) => f.event).slice(-2)]));
    skew = 0;
    asked.length = 0;
    finish = 'length';
    slow = 230_000;
    const cutShort = await press(await conversation(50));
    check('  and one with no time for a second try says so, and does not make it', asked.length === 1 && cutShort.at(-1)?.event === 'error', JSON.stringify([asked.length, cutShort.at(-1)]));
  } finally {
    Date.now = now;
    if (savedBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = savedBase;
    await new Promise((r) => provider.close(r));
  }
}

// ── one run per conversation ────────────────────────────────────────
section('a conversation runs in one place at a time');
{
  const made = await alice.call('POST', '/api/chats', { model: 'anthropic/claude-opus-5' });
  const chatId = made.json.chat.id;
  await alice.call('POST', `/api/chats/${chatId}/messages`, { text: 'hello' });
  const aliceId = (await store.getUserByEmail('alice@example.com')).id;

  // Take the lock the way another tab would, rather than racing a real run: with
  // no API key configured a real run fails in milliseconds, and a test that
  // depends on losing that race is a test that fails on a fast machine.
  check('another tab can hold the lock', await store.claimChatRun(aliceId, chatId, 'other-tab'));

  const blocked = await alice.call('POST', `/api/chats/${chatId}/run`, {});
  check('a second run is refused while it is held', blocked.status === 409, `got ${blocked.status}`);
  check('and says why', blocked.json?.code === 'already_running', JSON.stringify(blocked.json));

  check(
    'the holder may re-enter its own lock (a resume, not a race)',
    await store.claimChatRun(aliceId, chatId, 'other-tab'),
  );
  check(
    'but nobody else may',
    !(await store.claimChatRun(aliceId, chatId, 'third-tab')),
  );

  await store.releaseChatRun(aliceId, chatId, 'other-tab');
  const freed = await alice.call('POST', `/api/chats/${chatId}/run`, {});
  check('and it is released afterwards', freed.status !== 409, `got ${freed.status}`);
  await new Promise((r) => setTimeout(r, 150));

  /**
   * The reconnect case, which is the normal one on a deployment.
   *
   * A hosted run is routinely killed at the function timeout, so the `finally`
   * that releases the lock never runs and the lease is still held when the
   * browser reconnects a second later to continue. The browser sends the same
   * `runId` for every leg of one run precisely so that it re-enters its own
   * lease rather than being refused by the lock meant to protect it.
   */
  const runId = '11111111-2222-3333-4444-555555555555';
  await store.claimChatRun(aliceId, chatId, runId); // the leg that got killed

  const resumed = await alice.call('POST', `/api/chats/${chatId}/run`, { runId });
  check(
    'a reconnect with the same runId is allowed through',
    resumed.status !== 409,
    `got ${resumed.status} — a fresh id per request would deadlock every hosted run`,
  );

  await store.claimChatRun(aliceId, chatId, runId);
  const otherTab = await alice.call('POST', `/api/chats/${chatId}/run`, {
    runId: '99999999-8888-7777-6666-555555555555',
  });
  check('but a different runId is still kept out', otherTab.status === 409, `got ${otherTab.status}`);

  await store.releaseChatRun(aliceId, chatId, runId);
  await new Promise((r) => setTimeout(r, 150));

  /**
   * Stopping, as a fact rather than as a hint.
   *
   * Aborting the browser's fetch closes the socket and the route notices — most
   * of the time. Behind a proxy that buffers, or on a host that keeps the
   * connection open after the client has gone, that close can arrive late or
   * never, and the loop carries on spending the account's tokens on an answer
   * nobody will read. So the lease is the signal: `/stop` takes it away, and the
   * invocation doing the work learns it no longer holds it on the next
   * heartbeat.
   */
  const stopId = '77777777-6666-5555-4444-333333333333';
  await store.claimChatRun(aliceId, chatId, stopId);
  check('a heartbeat from the holder reports the lease is still theirs', await store.touchChatRun(aliceId, chatId, stopId));

  const stopped = await alice.call('POST', `/api/chats/${chatId}/stop`, {});
  check('stop answers', stopped.status === 200, `got ${stopped.status}`);
  check('and says it stopped something', stopped.json?.stopped === true, JSON.stringify(stopped.json));
  check(
    'after it, the running invocation learns the lease is gone',
    (await store.touchChatRun(aliceId, chatId, stopId)) === false,
    'this false is what aborts the agent loop — without it a stop is only a hope',
  );

  const stopAgain = await alice.call('POST', `/api/chats/${chatId}/stop`, {});
  check('stopping twice is harmless', stopAgain.status === 200 && stopAgain.json?.stopped === false);

  // Somebody else's conversation reads as missing rather than as stoppable —
  // the same answer every other chat route gives, so stop cannot be used to
  // discover which ids exist.
  const foreign = await bob.call('POST', `/api/chats/${chatId}/stop`, {});
  check("another account cannot stop Alice's run", foreign.status === 404, `got ${foreign.status}`);

  // A client-supplied id lands in the database, so it must be checked rather
  // than trusted.
  await alice.call('POST', `/api/chats/${chatId}/run`, { runId: "'; DROP TABLE chats; --" });
  check(
    'a malformed runId is ignored, not stored',
    (await store.listChats(aliceId)).length > 0,
    'the chats table is still there',
  );
  await new Promise((r) => setTimeout(r, 150));

  // A run killed mid-flight — the normal way a serverless invocation ends —
  // must not wedge the conversation forever.
  await store.claimChatRun(aliceId, chatId, 'dead-run');
  check(
    'a stale lease expires rather than wedging the chat',
    await store.claimChatRun(aliceId, chatId, 'new-run', 0),
  );
  await store.releaseChatRun(aliceId, chatId, 'new-run');
}

// ── throttling ──────────────────────────────────────────────────────
/* ── coming back to a turn that never stopped ──────────────────── */

/**
 * Reload the page mid-answer and the work carries on; the page has to be able
 * to find its way back into it.
 *
 * What used to happen: the browser's fetch closed, the server read that as a
 * stop and aborted the turn, and the conversation was left frozen mid-thought
 * with nothing on screen saying whether anything was still happening. Sending
 * again was the only way on.
 *
 * Two halves fix it, and this is the server's. A run holds a lease keyed by a
 * run id, and a request carrying that same id is let back into the lease rather
 * than refused by it — the mechanism that already let a turn survive a hosted
 * function timing out. The browser knew its own id for as long as the tab lived
 * and lost it on reload, so opening the conversation now asks the server for it.
 *
 * The browser's half — actually rejoining and drawing the rest of the turn —
 * is in the UI suite.
 */
section('reopening a conversation says whether it is still answering');
{
  const made = await alice.call('POST', '/api/chats', { model: 'anthropic/claude-opus-5' });
  const chatId = made.json.chat.id;
  await alice.call('POST', `/api/chats/${chatId}/messages`, { text: 'a long question' });
  const aliceId = (await store.getUserByEmail('alice@example.com')).id;

  const quiet = await alice.call('GET', `/api/chats/${chatId}`);
  check('a conversation nothing is working in says so', quiet.json?.running === null, JSON.stringify(quiet.json?.running));

  // The turn the closed tab left behind, still holding its lease.
  const runId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  await store.claimChatRun(aliceId, chatId, runId);

  const reopened = await alice.call('GET', `/api/chats/${chatId}`);
  check('one that is answering says so', !!reopened.json?.running, JSON.stringify(reopened.json?.running));
  // The id is the whole point: without it the page can only start a second run
  // or sit there watching nothing.
  check('and hands back the id needed to rejoin it', reopened.json?.running?.runId === runId, JSON.stringify(reopened.json?.running));

  // And that id does let it back in, which is what makes the answer above worth
  // anything. A different one is still refused.
  const stranger = await alice.call('POST', `/api/chats/${chatId}/run`, { runId: '99999999-8888-7777-6666-555555555555' });
  check('a stranger is still kept out', stranger.status === 409, `${stranger.status}`);

  await store.stopChatRun(aliceId, chatId);
  const stopped = await alice.call('GET', `/api/chats/${chatId}`);
  check('a stopped run is no longer reported as running', stopped.json?.running === null, JSON.stringify(stopped.json?.running));


  const notTheirs = await bob.call('GET', `/api/chats/${chatId}`);
  check('and another account learns nothing about it', notTheirs.status === 404, `${notTheirs.status}`);
}

section('login throttling');
{
  const attacker = jar();
  let sawLimit = false;
  let attempts = 0;

  for (let i = 0; i < 16; i += 1) {
    const res = await attacker.call('POST', '/api/login', {
      email: 'alice@example.com',
      password: `guess-number-${i}`,
    });
    attempts += 1;
    if (res.status === 429) {
      sawLimit = true;
      check('the refusal carries Retry-After', !!res.headers.get('retry-after'));
      check('and is labelled', res.json?.code === 'rate_limited', JSON.stringify(res.json));
      break;
    }
  }
  check('guessing gets throttled', sawLimit, `gave up after ${attempts} attempts`);
  check('and well before the tenth guess would have mattered', attempts <= 13, `${attempts}`);
}

// ── chats stay with their owner over HTTP too ───────────────────────
section('the cloud computer\'s disk is the account\'s own to read');
{
  const me = (await alice.call('GET', '/api/session')).json?.user;
  await store.setUserSetting(me.id, 'machineDisk', { percent: 34, checkedAt: Date.now(), tier: 1, tidiedAt: Date.now(), freed: [[Date.now(), 1024]] });
  const hers = await alice.call('GET', '/api/cloud-computer/disk');
  check('its owner reads how full it is', hers.status === 200 && hers.json?.disk?.percent === 34 && hers.json.disk.freed?.[0]?.bytes === 1024, JSON.stringify(hers.json));
  const his = await bob.call('GET', '/api/cloud-computer/disk');
  check('  another account reads nothing of it', his.status === 200 && his.json?.disk === null, JSON.stringify(his.json));
}

section('cross-account access through the API');
{
  const mine = await alice.call('GET', '/api/chats');
  const chatId = mine.json.chats[0]?.id;
  check('Alice has a conversation to steal', !!chatId);

  const peek = await bob.call('GET', `/api/chats/${chatId}`);
  check("Bob cannot open Alice's chat", peek.status === 404, `got ${peek.status}`);

  const write = await bob.call('POST', `/api/chats/${chatId}/messages`, { text: 'injected' });
  check('nor post into it', write.status === 404, `got ${write.status}`);

  const rename = await bob.call('PATCH', `/api/chats/${chatId}`, { title: 'hacked' });
  check('nor rename it', rename.status === 404, `got ${rename.status}`);

  const run = await bob.call('POST', `/api/chats/${chatId}/run`, {});
  check(
    'nor start the agent on it',
    run.status === 404,
    `got ${run.status} — and 404 rather than 409, which would confirm it exists`,
  );
}

// ── input validation ────────────────────────────────────────────────
section('validation');
{
  const empty = await alice.call('POST', '/api/tasks', { title: 'x', when: '17:00', prompt: '   ' });
  check('a task with no prompt is refused', empty.status === 400, `got ${empty.status}`);
  check(
    'and nothing was scheduled',
    (await alice.call('GET', '/api/tasks')).json.tasks.length === 0,
    'the check used to run after the insert',
  );

  const nonsense = await alice.call('POST', '/api/tasks', { title: 'x', when: 'tomorrow', prompt: 'do it' });
  check('an unparseable time is refused', nonsense.status === 400, `got ${nonsense.status}`);

  const good = await alice.call('POST', '/api/tasks', {
    title: 'Evening summary',
    when: '17:00',
    prompt: 'summarise',
    tz: 'Asia/Ho_Chi_Minh',
  });
  check('a real schedule is accepted', good.status === 201, JSON.stringify(good.json).slice(0, 120));
  check('and the zone is stored with it', good.json?.task?.tz === 'Asia/Ho_Chi_Minh', good.json?.task?.tz);
  check(
    'so it fires at 17:00 there, whatever the server thinks the time is',
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Ho_Chi_Minh',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(good.json.task.next_run_at)) === '17:00',
    new Date(good.json.task.next_run_at).toISOString(),
  );

  const badName = await alice.call('PATCH', '/api/account', { name: '   ' });
  check('an empty display name is refused', badName.status === 400, `got ${badName.status}`);
}

// ── the first message must not fail for a fixable reason ────────────
section('the default model is one the account can run');
{
  const fresh = jar();
  await fresh.call('POST', '/api/register', {
    email: 'freshkeys@example.com',
    password: 'a-long-enough-password',
  });

  // No keys at all: the stated default stands, and the error it eventually
  // produces names the provider to add a key for.
  const none = await fresh.call('GET', '/api/bootstrap');
  check(
    'with no keys, the stated default stands',
    none.json?.prefs?.defaultModel === 'anthropic/claude-opus-5',
    none.json?.prefs?.defaultModel,
  );

  // An OpenAI key and nothing else. The default names a Claude model, which
  // would have failed on the very first message with "No API key for Anthropic"
  // and no hint that the *model* was the thing to change.
  await fresh.call('PUT', '/api/providers/openai/key', { apiKey: 'sk-test-openai-key' });
  const withOpenAI = await fresh.call('GET', '/api/bootstrap');
  check(
    'a key for one provider moves the default to it',
    withOpenAI.json?.prefs?.defaultModel?.startsWith('openai/'),
    withOpenAI.json?.prefs?.defaultModel,
  );

  // Adding an Anthropic key does *not* pull the default onto a paid flagship any
  // more. Nothing free is reachable here — this account has no OpenRouter key —
  // so the stated default is still what stands.
  await fresh.call('PUT', '/api/providers/anthropic/key', { apiKey: 'sk-ant-test-key' });
  const withBoth = await fresh.call('GET', '/api/bootstrap');
  check(
    'and the stated default wins once its provider works',
    withBoth.json?.prefs?.defaultModel === 'anthropic/claude-opus-5',
    withBoth.json?.prefs?.defaultModel,
  );

  /**
   * An OpenRouter key outranks the paid flagships, and that is the change.
   *
   * This used to prefer the built-in flagships and reach for a free model only
   * when *nothing else* was configured — so an account with an Anthropic key
   * started on Claude Opus and started spending on its first message, never
   * having been told a free option existed. Free first is the friendlier landing
   * place; the interface says which kind of model it is and offers the swap.
   */
  await store.upsertModels([
    {
      id: 'openrouter/vendor/free-new:free',
      provider: 'openrouter',
      model: 'vendor/free-new:free',
      family: 'vendor',
      label: 'Free New',
      context: 128_000,
      maxOutput: 32_768,
      priceIn: 0,
      priceOut: 0,
      isFree: true,
      releasedAt: new Date().toISOString(),
      vision: false,
    },
    {
      id: 'openrouter/vendor/free-old:free',
      provider: 'openrouter',
      model: 'vendor/free-old:free',
      family: 'vendor',
      label: 'Free Old',
      context: 128_000,
      maxOutput: 32_768,
      priceIn: 0,
      priceOut: 0,
      isFree: true,
      releasedAt: new Date(Date.now() - 400 * 86_400_000).toISOString(),
      vision: false,
    },
    {
      id: 'openrouter/vendor/paid-newest',
      provider: 'openrouter',
      model: 'vendor/paid-newest',
      family: 'vendor',
      label: 'Paid Newest',
      context: 128_000,
      maxOutput: 32_768,
      priceIn: 3,
      priceOut: 15,
      isFree: false,
      releasedAt: new Date(Date.now() + 86_400_000).toISOString(),
      vision: false,
    },
  ]);

  await fresh.call('PUT', '/api/providers/openrouter/key', { apiKey: 'sk-or-v1-test-key' });
  const withRouter = await fresh.call('GET', '/api/bootstrap');
  // The administrators' free suggestion — Auto until they choose another (recommend.js, owner 2026-11-02).
  check(
    'an OpenRouter key lands a new account on the suggested free model — Auto, until an administrator picks one',
    withRouter.json?.prefs?.defaultModel === 'auto' && withRouter.json?.suggestion?.id === 'auto' && withRouter.json?.suggestion?.kind === 'free',
    JSON.stringify({ model: withRouter.json?.prefs?.defaultModel, suggestion: withRouter.json?.suggestion }),
  );
  await (await import('../server/recommend.js')).setRecommended({ free: 'openrouter/vendor/free-new:free', paid: 'openrouter/vendor/paid-newest' });
  const picked = await fresh.call('GET', '/api/bootstrap');
  check(
    '  and on the free model an administrator picked, once they have — not the paid one, which runs on an OpenRouter key that never paid',
    picked.json?.prefs?.defaultModel === 'openrouter/vendor/free-new:free' && picked.json?.recommended?.paid?.id === 'openrouter/vendor/paid-newest',
    picked.json?.prefs?.defaultModel,
  );
  const withRouterAgain = picked;
  check(
    'and not on the newest model overall, which is a paid one',
    withRouterAgain.json?.prefs?.defaultModel !== 'openrouter/vendor/paid-newest',
    withRouterAgain.json?.prefs?.defaultModel,
  );

  // So the chip can say "free" and offer the swap in one press.
  const facts = await fresh.call('GET', '/api/models/resolve?id=openrouter/vendor/free-new:free');
  check('and the model reports itself as free', facts.json?.model?.isFree === true, JSON.stringify(facts.json?.model));
  const paidFacts = await fresh.call('GET', '/api/models/resolve?id=openrouter/vendor/paid-newest');
  check('while a paid one does not', paidFacts.json?.model?.isFree === false, JSON.stringify(paidFacts.json?.model));

  // An explicit choice is never second-guessed: picking a model and finding it
  // swapped would be far worse than an error message. The one exception is a
  // model its provider has withdrawn — moved to Auto and said so, at the
  // owner's request (2026-10-06; see the section on gone models below). A model
  // that is still served but has no key here is the case this check is about.
  await fresh.call('PUT', '/api/prefs', { defaultModel: 'anthropic/claude-opus-5' });
  await fresh.call('PUT', '/api/providers/anthropic/key', { apiKey: '' });
  const chosen = await fresh.call('GET', '/api/bootstrap');
  check(
    'an explicit choice is left alone even when it cannot run',
    chosen.json?.prefs?.defaultModel === 'anthropic/claude-opus-5' && !chosen.json?.prefs?.modelNotice,
    chosen.json?.prefs?.defaultModel,
  );
}

// Fix round 2, item 1: a suggestion shown in one place and applied from another must come from the same inputs.
// Settings' card showed the pick that follows the key just kept (the intake's), and "Use" applied one worked out
// without it. Only this account's own keys are used here: no key the deployment shares.
section('"Use" applies the suggestion its card shows: the one that follows the key just kept');
{
  const rec = await import('../server/recommend.js');
  const hadChecks = process.env.KEY_CHECKS;
  process.env.KEY_CHECKS = 'off';
  const dana = jar();
  // From an address of its own, as the sign-up sections below do: the per-address sign-up limit is not this section's to spend.
  await dana.call('POST', '/api/register', { email: 'follows-keys@example.com', password: 'a-long-enough-password', ...AGREED }, { headers: { 'x-real-ip': '10.90.0.1' } });
  await rec.setProviderPick('openrouter', { free: 'auto' });
  await rec.setProviderPick('google', { free: 'google/gemini-flash-latest' });
  await dana.call('PUT', '/api/providers/openrouter/key', { apiKey: `sk-or-v1-${'d'.repeat(64)}` });
  const kept = await dana.call('POST', '/api/providers/intake', { provider: 'google', apiKey: `AIza${'D'.repeat(35)}` });
  const shown = kept.json?.suggestion;
  check('a Google key kept beside an OpenRouter one: the suggestion follows it, says so, and is not what the account runs without it', kept.status === 201 && shown?.id === 'google/gemini-flash-latest' && shown.follow === 'google' && shown.differs === true, JSON.stringify(shown));
  const used = await dana.call('POST', '/api/providers/suggestion/use', { follow: shown?.follow });
  check('  "Use" with that provider applies that model, the one the card named', used.status === 200 && used.json?.prefs?.defaultModel === 'google/gemini-flash-latest' && used.json?.suggestion?.id === shown?.id, `${used.status} ${JSON.stringify(used.json?.prefs?.defaultModel)}`);
  const plain = await dana.call('POST', '/api/providers/suggestion/use', {});
  check('  and with none, the suggestion worked out without one, as the bootstrap shows it', plain.status === 200 && plain.json?.suggestion?.id === 'auto' && plain.json.suggestion.id === (await dana.call('GET', '/api/bootstrap')).json?.suggestion?.id, JSON.stringify(plain.json?.suggestion));
  const refusedWith = async (follow) => {
    const answer = await dana.call('POST', '/api/providers/suggestion/use', { follow });
    return answer.status === 400 && typeof answer.json?.error === 'string' && answer.json.error.length > 0 ? '' : `${answer.status} ${JSON.stringify(answer.json)}`;
  };
  check('  a provider this account holds no key of its own for is refused, with a sentence', (await refusedWith('orcarouter')) === '', await refusedWith('orcarouter'));
  await dana.call('PUT', '/api/providers/coarena/key', { apiKey: `coa_${'Dq4R8s'.repeat(5)}Dq` });
  check('  and so is anything that is not a provider\'s name: an object, a number, a name on the prototype', (await refusedWith({ id: 'google' })) === '' && (await refusedWith(7)) === '' && (await refusedWith('constructor')) === '' && (await refusedWith('__proto__')) === '');
  check('  where nothing was changed by a refusal', (await dana.call('GET', '/api/bootstrap')).json?.prefs?.defaultModel === 'auto');
  // Fix round 3, item 1 kept a CoArena key from being followed. Since 1.36.1 (the owner, 2026-12-03, "Cho CoArena vào gợi ý")
  // it is followed as any provider's is: the card after it shows CoArena's free pick and names CoArena, and "Use" applies it.
  const CO_FREE = 'coarena/lab/http-co-free';
  await store.upsertModels([{ id: CO_FREE, provider: 'coarena', model: 'lab/http-co-free', family: 'lab', label: 'Co Free', context: 64_000, maxOutput: 4_000, priceIn: 0, priceOut: 0, isFree: true, vision: false }]);
  await rec.setProviderPick('coarena', { free: CO_FREE });
  await dana.call('POST', '/api/providers/suggestion/use', { follow: 'google' });
  const coKept = await dana.call('POST', '/api/providers/intake', { provider: 'coarena', apiKey: `coa_${'Ec5T9u'.repeat(5)}Ec` });
  const coShown = coKept.json?.suggestion;
  const coUsed = await dana.call('POST', '/api/providers/suggestion/use', { follow: coShown?.follow ?? null, id: coShown?.id });
  await rec.setProviderPick('coarena', {});
  check('a CoArena key kept is followed (1.36.1): the suggestion is CoArena\'s free pick, names CoArena, and "Use" applies it', coKept.status === 201 && coShown?.follow === 'coarena' && coShown?.id === CO_FREE && coUsed.status === 200 && coUsed.json?.prefs?.defaultModel === CO_FREE, `${coKept.status} ${JSON.stringify(coShown)} ${coUsed.status} ${JSON.stringify(coUsed.json?.error || coUsed.json?.prefs?.defaultModel)}`);
  // Fix round 3, item 3: the press names the model it showed (`id`), and only that model is applied. An explicit
  // choice first, one that no suggestion here is, so "nothing switched" can be told from "switched to the new one".
  const storedNow = async () => (await dana.call('GET', '/api/bootstrap')).json?.prefs?.defaultModel;
  await dana.call('PUT', '/api/prefs', { defaultModel: 'anthropic/claude-opus-5' });
  const badIds = [7, '', 'x'.repeat(201), { id: 'auto' }, ['auto']];
  const badAnswers = [];
  for (const id of badIds) {
    const answer = await dana.call('POST', '/api/providers/suggestion/use', { follow: 'google', id });
    if (!(answer.status === 400 && typeof answer.json?.error === 'string' && answer.json.error.length > 0)) badAnswers.push(`${JSON.stringify(id).slice(0, 20)}: ${answer.status} ${JSON.stringify(answer.json).slice(0, 120)}`);
  }
  check('"Use" naming something that is not a model\'s id (a number, nothing, 201 characters, an object, a list): 400 with a sentence, and nothing switched', badAnswers.length === 0 && (await storedNow()) === 'anthropic/claude-opus-5', badAnswers.join(' | '));
  const named = await dana.call('POST', '/api/providers/suggestion/use', { follow: 'google', id: 'google/gemini-flash-latest' });
  check('  naming the model it showed, still the suggestion: 200, and that model applied', named.status === 200 && named.json?.prefs?.defaultModel === 'google/gemini-flash-latest' && named.json?.suggestion?.id === 'google/gemini-flash-latest', `${named.status} ${JSON.stringify(named.json?.error || named.json?.prefs?.defaultModel)}`);
  const namedPlain = await dana.call('POST', '/api/providers/suggestion/use', { follow: null, id: 'auto' });
  check('  and with no provider followed, as the notice sends it: 200 too', namedPlain.status === 200 && namedPlain.json?.prefs?.defaultModel === 'auto', `${namedPlain.status} ${JSON.stringify(namedPlain.json?.error || namedPlain.json?.prefs?.defaultModel)}`);
  // Between the card being drawn and the press, an administrator clears the pick it showed.
  await dana.call('PUT', '/api/prefs', { defaultModel: 'anthropic/claude-opus-5' });
  await rec.setProviderPick('google', { free: null });
  const stale = await dana.call('POST', '/api/providers/suggestion/use', { follow: 'google', id: 'google/gemini-flash-latest' });
  const fresh409 = stale.json?.suggestion;
  check(
    '  when the suggestion changed after it was shown: 409, a sentence, the suggestion now (for the same provider), and nothing switched',
    stale.status === 409 && typeof stale.json?.error === 'string' && stale.json.error.length > 0 && !stale.json.prefs && typeof fresh409?.id === 'string' && fresh409.id !== 'google/gemini-flash-latest' && fresh409.follow === 'google' && fresh409.inUse === false && (await storedNow()) === 'anthropic/claude-opus-5',
    `${stale.status} ${JSON.stringify(stale.json)}`,
  );
  const staleVi = await dana.call('POST', '/api/providers/suggestion/use', { follow: 'google', id: 'google/gemini-flash-latest' }, { headers: { 'X-Language': 'vi' } });
  check('  its sentence in the reader\'s language', staleVi.status === 409 && staleVi.json?.error && staleVi.json.error !== stale.json?.error, `${staleVi.status} ${staleVi.json?.error}`);
  const retried = await dana.call('POST', '/api/providers/suggestion/use', { follow: 'google', id: fresh409?.id });
  check('  and the press on the card drawn again with it applies that one', retried.status === 200 && retried.json?.prefs?.defaultModel === fresh409?.id, `${retried.status} ${JSON.stringify(retried.json?.error || retried.json?.prefs?.defaultModel)}`);
  await rec.setProviderPick('openrouter', { free: null });
  await rec.setProviderPick('google', { free: null });
  if (hadChecks === undefined) delete process.env.KEY_CHECKS;
  else process.env.KEY_CHECKS = hadChecks;
}

// Task 5c, fix round 1 (B): the key card's Continue sends the provider of the key just kept as `follow`, and the run route
// checks it the way "Use" does, before any run starts. The account holds only a Gemini key and has chosen a model with no
// key, and nothing it holds can answer, so the turn that is let through ends with the key card and reaches no provider.
section('the run route takes `follow` only as "Use" does: a provider of this account\'s own key, CoArena\'s too (1.36.1)');
{
  const ENV = ['OPENROUTER_API_KEY', 'ORCAROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY', 'RUNCRATE_API_KEY', 'COARENA_API_KEY'];
  const envBefore = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
  for (const name of ENV) delete process.env[name];
  const hadChecks = process.env.KEY_CHECKS;
  process.env.KEY_CHECKS = 'off';
  try {
    const erin = jar();
    await erin.call('POST', '/api/register', { email: 'follows-run@example.com', password: 'a-long-enough-password', ...AGREED }, { headers: { 'x-real-ip': '10.90.0.2' } });
    await erin.call('PUT', '/api/providers/google/key', { apiKey: `AIza${'E'.repeat(35)}` });
    await erin.call('PUT', '/api/providers/coarena/key', { apiKey: `coa_${'Er5T9u'.repeat(5)}Er` });
    await erin.call('PUT', '/api/prefs', { defaultModel: 'anthropic/claude-opus-5' });
    const { json: made } = await erin.call('POST', '/api/chats', {});
    const chatId = made?.chat?.id;
    await erin.call('POST', `/api/chats/${chatId}/messages`, { text: 'Hello.' });
    const run = async (follow, language = 'en') => {
      const res = await fetch(`${base}/api/chats/${chatId}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: erin.value, 'X-Language': language },
        body: JSON.stringify({ follow, runId: crypto.randomUUID() }),
      });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* a stream, not JSON */
      }
      return { status: res.status, json, text };
    };
    const refused = [];
    for (const follow of ['orcarouter', 'nope', 'constructor', 7, { id: 'google' }]) {
      const answer = await run(follow);
      if (!(answer.status === 400 && typeof answer.json?.error === 'string' && answer.json.error.length > 0)) refused.push(`${JSON.stringify(follow)}: ${answer.status} ${answer.text.slice(0, 80)}`);
    }
    check('a provider not held, a name not a provider\'s, one on the prototype, a number, an object: 400 with a sentence, before any run', refused.length === 0, refused.join(' | '));
    // 1.36.1 (the owner, 2026-12-03): CoArena held is followed as any own key's provider is. No CoArena pick is set, so the
    // turn has nothing more to give way to and ends with the key card, reaching no provider.
    const coarenaTaken = await run('coarena');
    check('  CoArena held is taken (1.36.1): the turn runs (and here ends with the key card)', coarenaTaken.status === 200 && /event: need_key/.test(coarenaTaken.text) && !/No API key for/.test(coarenaTaken.text), `${coarenaTaken.status} ${coarenaTaken.text.slice(0, 160)}`);
    const vi = await run('orcarouter', 'vi');
    check('  its sentence in the reader\'s language', vi.status === 400 && typeof vi.json?.error === 'string' && vi.json.error !== (await run('orcarouter')).json?.error, vi.json?.error);
    const taken = await run('google');
    check('a provider of this account\'s own key reaches the turn, which runs (and here ends with the key card)', taken.status === 200 && /event: need_key/.test(taken.text) && !/No API key for/.test(taken.text), `${taken.status} ${taken.text.slice(0, 160)}`);
    const none = await run(undefined);
    check('  and a run with no `follow` at all runs as before', none.status === 200 && /event: need_key/.test(none.text), `${none.status} ${none.text.slice(0, 120)}`);
  } finally {
    for (const [name, value] of Object.entries(envBefore)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    if (hadChecks === undefined) delete process.env.KEY_CHECKS;
    else process.env.KEY_CHECKS = hadChecks;
  }
}

// Review round 1 (I-1): Strict provider privacy is "only providers that keep and train on nothing". What the guide and the
// picker read for an account — the bootstrap's suggestion and marks, and its default — never names a provider that keeps
// what it is sent (CoArena) for a Strict account, as before 1.36.1; a Standard account's does.
section('a Strict account is not given a CoArena suggestion: the bootstrap the guide and the picker read');
{
  const rec = await import('../server/recommend.js');
  const hadChecks = process.env.KEY_CHECKS;
  process.env.KEY_CHECKS = 'off';
  const CO = 'coarena/lab/http-strict-free';
  await store.upsertModels([{ id: CO, provider: 'coarena', model: 'lab/http-strict-free', family: 'lab', label: 'Strict Co', context: 64_000, maxOutput: 4_000, priceIn: 0, priceOut: 0, isFree: true, vision: false }]);
  const before = await rec.getRecommended();
  await rec.setRecommended({ free: CO });
  try {
    const fay = jar();
    // Agreeing to the documents as they are now, as the sign-up form does: CoArena is chosen for nobody who has not (below).
    await fay.call('POST', '/api/register', { email: 'strict-boot@example.com', password: 'a-long-enough-password', ...AGREED }, { headers: { 'x-real-ip': '10.90.0.3' } });
    await fay.call('PUT', '/api/providers/coarena/key', { apiKey: `coa_${'St4R1c7Bo0'.repeat(3)}St` });
    const standard = (await fay.call('GET', '/api/bootstrap')).json;
    const saved = await fay.call('PUT', '/api/prefs', { providerPrivacy: 'strict' });
    const strict = (await fay.call('GET', '/api/bootstrap')).json;
    check('Standard: the bootstrap suggests the CoArena top 1, marks it, and it is the default', standard?.suggestion?.id === CO && standard?.recommended?.free?.id === CO && standard?.prefs?.defaultModel === CO, JSON.stringify([standard?.suggestion, standard?.recommended?.free, standard?.prefs?.defaultModel]));
    check('  Strict, saved: neither suggested nor marked, and the default is not CoArena\'s', saved.status === 200 && strict?.suggestion === null && strict?.recommended?.free === null && !String(strict?.prefs?.defaultModel || '').startsWith('coarena/'), JSON.stringify([saved.status, strict?.suggestion, strict?.recommended?.free, strict?.prefs?.defaultModel]));
  } finally {
    await rec.setRecommended({ free: before.free, freeSecond: before.freeSecond, freeThird: before.freeThird, paid: before.paid });
    if (hadChecks === undefined) delete process.env.KEY_CHECKS;
    else process.env.KEY_CHECKS = hadChecks;
  }
}

// The owner, 2026-12-03 ("Chờ đồng ý trang mới"; the final review of 1.36.1, I-1): nothing of a provider that keeps what it is
// sent is chosen for an account until its latest agreement covers privacy-2026-12-03, whose CoArena sentences say it may be.
// Agreeing (POST /api/consent) opens it at once on the instance that saved: the bootstrap just before remembered the answer.
section('an account that has not agreed to privacy-2026-12-03 is not given a CoArena suggestion, and is at once when it agrees');
{
  const rec = await import('../server/recommend.js');
  const hadChecks = process.env.KEY_CHECKS;
  process.env.KEY_CHECKS = 'off';
  const CO = 'coarena/lab/http-consent-free';
  await store.upsertModels([{ id: CO, provider: 'coarena', model: 'lab/http-consent-free', family: 'lab', label: 'Consent Co', context: 64_000, maxOutput: 4_000, priceIn: 0, priceOut: 0, isFree: true, vision: false }]);
  const before = await rec.getRecommended();
  await rec.setRecommended({ free: CO });
  try {
    const gil = jar();
    await gil.call('POST', '/api/register', { email: 'consent-boot@example.com', password: 'a-long-enough-password', consent: 'privacy-2026-12-02', terms: LEGAL.terms, usage: LEGAL.usage }, { headers: { 'x-real-ip': '10.90.0.4' } });
    await gil.call('PUT', '/api/providers/coarena/key', { apiKey: `coa_${'Cn5S3nT8bO'.repeat(3)}Cn` });
    const older = (await gil.call('GET', '/api/bootstrap')).json;
    check('its latest agreement is privacy-2026-12-02: asked to agree, CoArena\'s top 1 neither suggested nor marked, and the default is not CoArena\'s', older?.consent?.agreed === false && older?.suggestion === null && older?.recommended?.free === null && !String(older?.prefs?.defaultModel || '').startsWith('coarena/'), JSON.stringify([older?.consent?.agreed, older?.suggestion, older?.recommended?.free, older?.prefs?.defaultModel]));
    const agreed = await gil.call('POST', '/api/consent', AGREED);
    const after = (await gil.call('GET', '/api/bootstrap')).json;
    check('  it agrees: at once, the bootstrap suggests and marks the CoArena top 1, and it is the default', agreed.status === 200 && after?.consent?.agreed === true && after?.suggestion?.id === CO && after?.recommended?.free?.id === CO && after?.prefs?.defaultModel === CO, JSON.stringify([agreed.status, after?.consent?.agreed, after?.suggestion, after?.recommended?.free, after?.prefs?.defaultModel]));
  } finally {
    await rec.setRecommended({ free: before.free, freeSecond: before.freeSecond, freeThird: before.freeThird, paid: before.paid });
    if (hadChecks === undefined) delete process.env.KEY_CHECKS;
    else process.env.KEY_CHECKS = hadChecks;
  }
  // The class: every place that keeps an agreement (sign-up, a guest's first message, the banner) forgets the answer at once.
  const source = fs.readFileSync(new URL('../server/app.js', import.meta.url), 'utf8');
  const sites = [...source.matchAll(/'consent_given'/g)].map((found) => source.slice(found.index, found.index + 700));
  check('  every place that keeps an agreement forgets the remembered answer at once on this instance', sites.length === 3 && sites.every((after) => /forgetAgreement\(/.test(after)), `${sites.length} kept, ${sites.filter((after) => /forgetAgreement\(/.test(after)).length} forget`);
}

// The owner, 2026-12-03 ("Tự chọn model free mới nhất"; the final review of 1.36.1, I-3): an account that never chose a model,
// with no suggestion for its keys, runs a provider's newest free model. The key intake and the bootstrap name that provider,
// so the guide says what runs until one is picked (onboarding.js), for any own provider.
section('no suggestion for its keys: the key intake and the bootstrap name whose newest free model an account that never chose runs');
{
  const rec = await import('../server/recommend.js');
  const hadChecks = process.env.KEY_CHECKS;
  process.env.KEY_CHECKS = 'off';
  const CO = 'coarena/lab/http-newest-free';
  await store.upsertModels([{ id: CO, provider: 'coarena', model: 'lab/http-newest-free', family: 'lab', label: 'Newest Co', context: 64_000, maxOutput: 4_000, priceIn: 0, priceOut: 0, isFree: true, vision: false, releasedAt: new Date().toISOString() }]);
  const before = await rec.getRecommended();
  await rec.setRecommended({ free: 'auto' });
  try {
    const hal = jar();
    await hal.call('POST', '/api/register', { email: 'newest-free@example.com', password: 'a-long-enough-password', ...AGREED }, { headers: { 'x-real-ip': '10.90.0.10' } });
    const kept = await hal.call('POST', '/api/providers/intake', { provider: 'coarena', apiKey: `coa_${'Nw3E5tF7rE'.repeat(3)}Nw` });
    const boot = (await hal.call('GET', '/api/bootstrap')).json;
    check('a CoArena key alone and no suggestion for it: the intake and the bootstrap name CoArena, whose newest free model is the default', kept.status === 201 && kept.json?.suggestion === null && kept.json?.newestFreeOf === 'coarena' && boot?.prefs?.newestFreeOf === 'coarena' && String(boot?.prefs?.defaultModel || '').startsWith('coarena/'), JSON.stringify([kept.status, kept.json?.suggestion, kept.json?.newestFreeOf, boot?.prefs?.newestFreeOf, boot?.prefs?.defaultModel]));
    await hal.call('PUT', '/api/prefs', { defaultModel: CO });
    const chose = (await hal.call('GET', '/api/bootstrap')).json;
    check('  once it picks a model, none is named', chose?.prefs?.defaultModel === CO && chose?.prefs?.newestFreeOf === undefined, JSON.stringify([chose?.prefs?.defaultModel, chose?.prefs?.newestFreeOf]));
  } finally {
    await rec.setRecommended({ free: before.free, freeSecond: before.freeSecond, freeThird: before.freeThird, paid: before.paid });
    if (hadChecks === undefined) delete process.env.KEY_CHECKS;
    else process.env.KEY_CHECKS = hadChecks;
  }
}

section('a failed Google sign-in carries its reason out of the URL');
{
  const res = await fetch(`${base}/api/connectors/google/callback?state=forged&code=x`, {
    headers: { Cookie: alice.value },
    redirect: 'manual',
  });
  const where = res.headers.get('location') || '';
  check('it goes back to the app as an error', res.status === 302 && /google=error/.test(where), `${res.status} ${where}`);
  // A reason in the URL is text anyone can put in a link.
  check('  with no message in the address', !/message=/.test(where), where);
  check('  and the reason in a cookie only this origin sets', /g_err=[^;]+/.test(res.headers.get('set-cookie') || ''), res.headers.get('set-cookie'));
}

section('opening the app on a model that has gone moves the account to Auto, and says so once');
{
  const me = await store.getUserByEmail('alice@example.com');
  // The library knows OpenRouter; the account's model is no longer in it.
  await store.upsertModels([
    {
      id: 'openrouter/lab/still-here', provider: 'openrouter', model: 'lab/still-here', family: 'lab', label: 'Still here',
      description: null, context: 64_000, maxOutput: 8192, priceIn: 0, priceOut: 0, isFree: true, vision: false,
      releasedAt: '2026-01-01T00:00:00.000Z',
    },
  ]);
  // Auto needs an OpenRouter key; without one the account is left as it is.
  await alice.call('PUT', '/api/providers/openrouter/key', { apiKey: 'sk-or-v1-http-suite-placeholder' });
  await alice.call('PUT', '/api/prefs', { defaultModel: 'openrouter/stealth/space-bunny-alpha' });
  const boot = await alice.call('GET', '/api/bootstrap');
  check('the app opens on Auto', boot.json?.prefs?.defaultModel === 'auto', boot.json?.prefs?.defaultModel);
  check('  with the notice naming the model it replaced', boot.json?.prefs?.modelNotice?.from === 'space-bunny-alpha', JSON.stringify(boot.json?.prefs?.modelNotice));
  const forged = await alice.call('PUT', '/api/prefs', { modelNotice: { from: 'made up by the browser' } });
  check('the browser cannot write a notice of its own', forged.json?.modelNotice?.from === 'space-bunny-alpha', JSON.stringify(forged.json?.modelNotice));
  const cleared = await alice.call('PUT', '/api/prefs', { modelNotice: null });
  check('  only clear the one it has shown', cleared.status === 200 && cleared.json?.modelNotice == null);
  const again = await alice.call('GET', '/api/bootstrap');
  check('  so the next visit is quiet', again.json?.prefs?.modelNotice == null && again.json?.prefs?.defaultModel === 'auto');
  await store.setUserSetting(me.id, 'prefs', { ...(await store.getUserSetting(me.id, 'prefs')), defaultModel: 'openrouter/lab/still-here' });
  const live = await alice.call('GET', '/api/bootstrap');
  check('a model that is still served is left alone', live.json?.prefs?.defaultModel === 'openrouter/lab/still-here' && !live.json?.prefs?.modelNotice);

  // QC-008: the quality gate's switch is one Settings can reach — before, the route dropped it.
  const gateOff = await alice.call('PUT', '/api/prefs', { qualityGate: 0 });
  check('the source check can be switched off from Settings, and is stored as a no (QC-008)', gateOff.status === 200 && gateOff.json?.qualityGate === false, JSON.stringify(gateOff.json?.qualityGate));
  const gateOn = await alice.call('PUT', '/api/prefs', { qualityGate: 'yes' });
  check('  and on again, as a yes', gateOn.json?.qualityGate === true, JSON.stringify(gateOn.json?.qualityGate));
}

/**
 * A username to sign in with, beside the email (owner, 2026-10-20). One box
 * takes either; a refusal reads the same whichever was wrong, so it says
 * nothing about which accounts exist.
 */
section('a username to sign in with, or the email');
{
  // Addresses of their own, so these sign-ups and sign-ins have budgets of
  // their own and the throttling checks above are not disturbed.
  const at = (ip) => ({ headers: { 'x-real-ip': ip } });
  const password = 'a-long-enough-password';
  const dana = jar();
  const digit = await dana.call('POST', '/api/register', { email: 'dana@example.com', password, username: '1dana' }, at('10.20.0.1'));
  check('a username that does not start with a letter is refused', digit.status === 400 && /username/i.test(digit.json?.error || ''), digit.json?.error);
  const reserved = await dana.call('POST', '/api/register', { email: 'dana@example.com', password, username: 'Admin' }, at('10.20.0.1'));
  check('  and so is a reserved one', reserved.status === 400 && /reserved/i.test(reserved.json?.error || ''), reserved.json?.error);
  const made = await dana.call('POST', '/api/register', { email: 'dana@example.com', password, name: 'Dana', username: 'Dana.Tran' }, at('10.20.0.1'));
  check('an account is made with a username, kept in lower case', made.status === 201 && made.json?.user?.username === 'dana.tran', JSON.stringify(made.json?.user || made.json));
  const taken = await jar().call('POST', '/api/register', { email: 'erin@example.com', password, username: 'DANA.TRAN' }, at('10.20.0.1'));
  check('  and the same name in other letters is taken', taken.status === 409 && /taken/i.test(taken.json?.error || ''), `${taken.status} ${taken.json?.error}`);

  const byName = await jar().call('POST', '/api/login', { email: 'DANA.TRAN', password }, at('10.20.0.2'));
  check('signing in with the username works, in any case', byName.status === 200 && byName.json?.user?.email === 'dana@example.com', `${byName.status} ${byName.json?.error || ''}`);
  const byMail = await jar().call('POST', '/api/login', { email: 'dana@example.com', password }, at('10.20.0.2'));
  check('  and with the email, as before', byMail.status === 200, `${byMail.status}`);
  const wrong = await jar().call('POST', '/api/login', { email: 'dana.tran', password: 'not-the-password' }, at('10.20.0.2'));
  const nobody = await jar().call('POST', '/api/login', { email: 'nobody.here', password: 'not-the-password' }, at('10.20.0.2'));
  check(
    'a wrong password and an unknown name are refused in the same words',
    wrong.status === 401 && nobody.status === 401 && wrong.json?.error === nobody.json?.error && /username/i.test(wrong.json?.error || ''),
    `${wrong.json?.error} | ${nobody.json?.error}`,
  );

  /*
   * SEC-058: the per-account ceiling was keyed on the string sent, lowercased
   * but not trimmed, while sign-in also takes a username — so " dana@…", "dana@…\t"
   * and "dana.tran" were each a fresh ten tries at the same account. From
   * addresses that change every time, only the per-account ceiling stands.
   */
  const account = `login:id:user:${made.json?.user?.id}`;
  const counted = () => store.readCounter(account);
  const tries = (email, pw, ip) => jar().call('POST', '/api/login', { email, password: pw }, at(ip));
  const names = ['dana@example.com', ' DANA@example.com ', 'dana.tran', 'Dana.Tran\t', 'dana@example.com  '];
  const start = await counted();
  for (const [i, name] of names.entries()) await tries(name, `guess-${i}`, `10.30.0.${i + 1}`);
  check('one account is one ceiling, however it is named and from wherever (SEC-058)', (await counted()) - start === names.length, `${(await counted()) - start}`);

  /*
   * Owner, 2026-11-08: that ceiling was ten, so anybody who knew a person's email could
   * lock them out from anywhere. Ten now stop one address on one account; the account
   * from everywhere stops at a hundred.
   */
  const strangers = [];
  for (let i = 0; i < 11; i += 1) strangers.push((await tries('dana@example.com', `stranger-${i}`, '10.31.0.1')).status);
  check('ten wrong passwords from one address stop that address', strangers.slice(0, 10).every((s) => s === 401) && strangers[10] === 429, strangers.join(','));
  for (let i = 0; i < 10; i += 1) await tries('dana.tran', `elsewhere-${i}`, `10.32.0.${i + 1}`);
  const before = await counted();
  const owner = await tries('dana@example.com', password, '10.20.0.9');
  check('  a stranger\'s twenty, from other addresses, do not stop the owner from their own', owner.status === 200, `${owner.status} ${owner.json?.error || ''}`);
  check('  and the owner signing in does not wipe what the strangers tried', (await counted()) === before, `${before} → ${await counted()}`);
  const typo = await tries('dana@example.com', 'a-typo', '10.20.0.9');
  check('  nor is a wrong password of the owner\'s own a lockout', typo.status === 401, `${typo.status}`);

  const missing = [];
  for (let i = 0; i < 11; i += 1) missing.push(await tries('nobody.at.all', `guess-${i}`, '10.31.0.2'));
  check('an account that does not exist is answered the same way', missing.map((r) => r.status).join() === strangers.join() && missing[10].json?.code === 'rate_limited' && missing[0].json?.error === wrong.json?.error);

  // A hundred, from everywhere: brought to the edge rather than walked there, each try being a password check.
  await store.addToCounter(account, 99 - (await counted()), Date.now() + 15 * 60_000);
  const last = await tries('dana.tran', 'guess-100', '10.33.0.1');
  const over = await tries('dana.tran', 'guess-101', '10.33.0.2');
  check('the account-wide ceiling still holds against a spread-out guess', last.status === 401 && over.status === 429 && over.json?.code === 'rate_limited', `${last.status} ${over.status}`);

  /*
   * Security review, 2026-11-09: a dozen addresses could still lock the owner out for
   * fifteen minutes. A browser that once signed in to the account with the right
   * password is remembered, and the account-wide ceiling does not stop it.
   */
  const devices = (res) => (res.headers.getSetCookie?.() || []).find((c) => c.startsWith('eph_known=')) || '';
  await store.clearRateLimit?.(account);
  const own = await jar().call('POST', '/api/login', { email: 'dana@example.com', password, remember: true }, { headers: { 'x-real-ip': '10.34.0.1' } });
  const note = devices(own).split(';')[0];
  check('signing in with the right password remembers this browser, HttpOnly', own.status === 200 && /^eph_known=[^;]+$/.test(note) && /HttpOnly/i.test(devices(own)), `${own.status} ${devices(own).slice(0, 80)}`);
  const borrowed = await jar().call('POST', '/api/login', { email: 'dana@example.com', password, remember: false }, { headers: { 'x-real-ip': '10.34.0.2' } });
  check('  but not when it was asked not to remember', borrowed.status === 200 && devices(borrowed) === '', `${borrowed.status}`);
  // Remember me, case 4 (owner, 2026-12-01; the browser's half is test/ui-guest.test.mjs): a wrong password leaves nothing.
  const mistyped = await jar().call('POST', '/api/login', { email: 'dana@example.com', password: 'not-the-password', remember: true }, { headers: { 'x-real-ip': '10.34.0.7' } });
  const mistypedSession = (mistyped.headers.getSetCookie?.() || []).find((c) => c.startsWith('ai_remote_session=') && !c.startsWith('ai_remote_session=;'));
  check('  nor for a wrong password, however ticked: no device note and no session', mistyped.status === 401 && devices(mistyped) === '' && !mistypedSession, `${mistyped.status} ${mistypedSession || ''}`);
  await store.addToCounter(account, 101 - (await counted()), Date.now() + 15 * 60_000);
  const locked = await tries('dana.tran', 'guess-102', '10.34.0.3');
  const known = await jar().call('POST', '/api/login', { email: 'dana@example.com', password }, { headers: { 'x-real-ip': '10.34.0.4', Cookie: note } });
  check('  so with the account at its ceiling, a stranger is stopped and the owner\'s browser is not', locked.status === 429 && known.status === 200, `${locked.status} ${known.status}`);
  const forged = await jar().call('POST', '/api/login', { email: 'dana@example.com', password }, { headers: { 'x-real-ip': '10.34.0.5', Cookie: `${note.slice(0, -3)}abc` } });
  check('  and a note that was tampered with counts for nothing', forged.status === 429, `${forged.status}`);
  const other = await jar().call('POST', '/api/login', { email: 'alice@example.com', password: 'nope-not-it' }, { headers: { 'x-real-ip': '10.34.0.6', Cookie: note } });
  check('  nor does it reach another account', other.status === 401 || other.status === 429, `${other.status}`);
  const sessionFromNote = await jar().call('GET', '/api/bootstrap', null, { headers: { Cookie: `ai_remote_session=${note.slice('eph_known='.length)}` } });
  check('  and it is never a session', sessionFromNote.status === 401, `${sessionFromNote.status}`);
  await store.clearRateLimit?.(account);

  const renamed = await dana.call('PATCH', '/api/account', { name: 'Dana', username: 'dana_t' });
  check('a username can be changed in the account settings', renamed.status === 200 && renamed.json?.user?.username === 'dana_t', JSON.stringify(renamed.json));
  const clash = await alice.call('PATCH', '/api/account', { name: 'Alice', username: 'Dana_T' });
  check('  but not to one somebody has', clash.status === 409, `${clash.status} ${clash.json?.error}`);
  const nameOnly = await alice.call('PATCH', '/api/account', { name: 'Alice' });
  check('  saving only a name leaves the username as it was', nameOnly.status === 200 && nameOnly.json?.user?.username == null, JSON.stringify(nameOnly.json?.user));
  const adopted = await alice.call('PATCH', '/api/account', { name: 'Alice', username: 'alice' });
  check('an account made before usernames can take one', adopted.status === 200 && adopted.json?.user?.username === 'alice', JSON.stringify(adopted.json));
  // SEC-059: each "taken" says a sign-in name exists; a script trying name after name could list them.
  let renameLimited = 0;
  for (let i = 0; i < 14 && !renameLimited; i += 1) {
    const probe = await alice.call('PATCH', '/api/account', { username: `probe.name${i}` }, at('10.40.0.1'));
    if (probe.status === 429) renameLimited = i + 1;
  }
  check('choosing a new username has a ceiling, so names cannot be listed by trying them (SEC-059)', renameLimited > 0 && renameLimited <= 11, `limited at ${renameLimited || 'never'}`);
  await store.clearRateLimit(`rename:id:${(await store.getUserByEmail('alice@example.com')).id}`);
  await store.clearRateLimit('rename:ip:10.40.0.1');
  await alice.call('PATCH', '/api/account', { username: 'alice' });
  const forgot = await jar().call('POST', '/api/password/forgot', { email: 'dana_t' }, at('10.20.0.3'));
  check('a forgotten password can be asked for by username too', forgot.status === 200 && forgot.json?.ok === true, `${forgot.status}`);

  /*
   * Security review, 2026-11-09: five reset emails an hour per account, from anywhere,
   * let anybody who knew an email keep its owner from resetting. Five now stop one address
   * on one account; the account from everywhere stops at twenty.
   */
  const asks = [];
  for (let i = 0; i < 6; i += 1) asks.push((await jar().call('POST', '/api/password/forgot', { email: 'dana@example.com' }, at('10.50.0.1'))).status);
  check('five reset emails asked from one address stop that address', asks.slice(0, 5).every((s) => s === 200) && asks[5] === 429, asks.join(','));
  const ownersAsk = await jar().call('POST', '/api/password/forgot', { email: 'dana@example.com' }, at('10.50.0.2'));
  check('  and do not stop the owner asking from their own', ownersAsk.status === 200, `${ownersAsk.status}`);
  const danaId = (await store.getUserByEmail('dana@example.com')).id;
  const everywhere = `forgot:id:user:${danaId}`;
  await store.addToCounter(everywhere, 20 - (await store.readCounter(everywhere)), Date.now() + 60 * 60_000);
  const flood = await jar().call('POST', '/api/password/forgot', { email: 'dana@example.com' }, at('10.50.0.3'));
  check('  twenty from everywhere stop the account, so a mailbox is not flooded', flood.status === 429, `${flood.status}`);
  await store.clearRateLimit(everywhere);

  // One machine on IPv6 has a whole /64: counted address by address it had more than any ceiling.
  const v6 = [];
  for (let i = 0; i < 6; i += 1) v6.push((await jar().call('POST', '/api/password/forgot', { email: 'nobody@example.com' }, at(`2001:db8:5:6::${(i + 1).toString(16)}`))).status);
  check('addresses in one IPv6 /64 are one caller', v6.slice(0, 5).every((s) => s === 200) && v6[5] === 429, v6.join(','));
  const next64 = await jar().call('POST', '/api/password/forgot', { email: 'nobody@example.com' }, at('2001:db8:5:7::1'));
  check('  and the next /64 is another', next64.status === 200, `${next64.status}`);
}

/*
 * Owner, 2026-11-09: a new account confirms its email with a code before it is used.
 * On by default wherever mail can be sent; this suite has none, so it is switched on.
 */
section('a new account confirms its email with a code');
{
  const at = (ip) => ({ headers: { 'x-real-ip': ip } });
  const password = 'a-long-enough-password';
  const before = process.env.EMAIL_CONFIRMATION;
  process.env.EMAIL_CONFIRMATION = 'on';
  // The console mail backend prints the subject, which carries the code.
  const printed = [];
  const realLog = console.log;
  console.log = (...args) => {
    printed.push(args.join(' '));
    if (!/email \(no provider|to: {6}|subject:|confirmation code|─────/.test(String(args[0]))) realLog(...args);
  };
  const lastCode = () => {
    const line = [...printed].reverse().find((l) => /is your \S+ confirmation code/.test(l));
    return /(\d{6}) is your/.exec(line || '')?.[1] || '';
  };
  try {
    const gwen = jar();
    const made = await gwen.call('POST', '/api/register', { email: 'gwen@example.com', password, username: 'gwen.h' }, at('10.60.0.1'));
    check('signing up asks for the code instead of signing in', made.status === 202 && made.json?.confirm === true && made.json?.email === 'gwen@example.com', `${made.status} ${JSON.stringify(made.json)}`);
    check('  and gives no session yet', (await gwen.call('GET', '/api/bootstrap')).status === 401);
    const code = lastCode();
    check('  a 6-digit code went to the address', /^\d{6}$/.test(code), code);
    const signin = await jar().call('POST', '/api/login', { email: 'gwen@example.com', password }, at('10.60.0.2'));
    check('signing in before confirming is refused with the code box, and a fresh code', signin.status === 403 && signin.json?.code === 'email_unconfirmed' && signin.json?.email === 'gwen@example.com' && lastCode() !== '' , `${signin.status} ${signin.json?.code}`);
    const fresh = lastCode();
    const old = await gwen.call('POST', '/api/register/confirm', { email: 'gwen@example.com', code }, at('10.60.0.1'));
    check('  which retires the first code', old.status === 400 || code === fresh, `${old.status}`);
    const wrong = await gwen.call('POST', '/api/register/confirm', { email: 'gwen@example.com', code: fresh === '000000' ? '111111' : '000000' }, at('10.60.0.1'));
    check('a wrong code is refused', wrong.status === 400, `${wrong.status}`);
    const ok = await gwen.call('POST', '/api/register/confirm', { email: 'gwen@example.com', code: fresh }, at('10.60.0.1'));
    check('the right code confirms and signs in', ok.status === 200 && ok.json?.user?.email === 'gwen@example.com' && (await gwen.call('GET', '/api/bootstrap')).status === 200, `${ok.status} ${ok.json?.error || ''}`);
    // Remember me, case 3 (owner, 2026-12-01; the browser's half, the address kept, is test/ui-guest.test.mjs).
    const confirmedLines = ok.headers.getSetCookie?.() || [];
    check(
      '  remembered, as a ticked sign-in is: a cookie of 30 days and the device note for a year',
      confirmedLines.some((l) => l.startsWith('ai_remote_session=') && /Max-Age=2592000\b/.test(l)) && confirmedLines.some((l) => l.startsWith('eph_known=') && /Max-Age=31536000\b/.test(l)),
      confirmedLines.map((l) => l.slice(0, 48)).join(' | '),
    );
    check('  once only', (await jar().call('POST', '/api/register/confirm', { email: 'gwen@example.com', code: fresh }, at('10.60.0.3'))).status === 400);
    const later = await jar().call('POST', '/api/login', { email: 'gwen@example.com', password }, at('10.60.0.4'));
    check('  and signing in then works as before', later.status === 200, `${later.status}`);
    const gwenRow = await store.getUserByEmail('gwen@example.com');
    check('  the security record says the email was confirmed', (await store.listAudit(gwenRow.id, 20)).some((e) => e.kind === 'email_confirmed'));

    // Somebody else's address, typed by a stranger: held a day, then free, and the inbox can claim it at once.
    const stranger = await jar().call('POST', '/api/register', { email: 'hal@example.com', password, username: 'not.hal' }, at('10.60.0.5'));
    check('a stranger can start an account in another person\'s name', stranger.status === 202);
    const again = await jar().call('POST', '/api/register', { email: 'hal@example.com', password: 'another-long-password', username: 'real.hal' }, at('10.60.0.6'));
    check('  which holds the address for a day', again.status === 400, `${again.status}`);
    // A day on, by the server's clock.
    const realNow = Date.now;
    Date.now = () => realNow() + 25 * 3600_000;
    let claimed;
    try {
      claimed = await jar().call('POST', '/api/register', { email: 'hal@example.com', password: 'another-long-password', username: 'real.hal' }, at('10.60.0.9'));
    } finally {
      Date.now = realNow;
    }
    check("  and after a day the real owner can sign up, the stranger's account gone", claimed.status === 202 && (await store.getUserByUsername('not.hal')) === null && !!(await store.getUserByUsername('real.hal')), `${claimed.status} ${claimed.json?.error || ''}`);
    const resent = await jar().call('POST', '/api/register/resend', { email: 'nobody-at-all@example.com' }, at('10.60.0.7'));
    check('asking for a new code says the same whether or not the address waits', resent.status === 200 && resent.json?.ok === true);

    // Six digits for half an hour: the tries are limited per address and account.
    const tries = [];
    for (let i = 0; i < 11; i += 1) tries.push((await jar().call('POST', '/api/register/confirm', { email: 'hal@example.com', code: String(100000 + i) }, at('10.60.0.8'))).status);
    check('ten wrong codes from one address stop that address', tries.slice(0, 10).every((s) => s === 400) && tries[10] === 429, tries.join(','));
  } finally {
    console.log = realLog;
    if (before === undefined) delete process.env.EMAIL_CONFIRMATION;
    else process.env.EMAIL_CONFIRMATION = before;
  }
}

/*
 * 1.33.3, the owner live: the confirmation mail never came, they left the code screen, and
 * signing up again answered only "That email is already registered.", a dead end. Signing up
 * again with the password chosen is now a sign-in for that account (a fresh code, the code
 * box); with another password it says how to get back, and never replaces the pending
 * account's credentials, which would let anyone take over a sign-up waiting for its code.
 */
section('signing up again with an address waiting for its code leads back to the code (1.33.3)');
{
  const at = (ip) => ({ headers: { 'x-real-ip': ip } });
  const password = 'ivy-first-long-password';
  const before = process.env.EMAIL_CONFIRMATION;
  process.env.EMAIL_CONFIRMATION = 'on';
  const printed = [];
  const realLog = console.log;
  console.log = (...args) => {
    printed.push(args.join(' '));
    if (!/email \(no provider|to: {6}|subject:|confirmation code|─────/.test(String(args[0]))) realLog(...args);
  };
  const codesSent = () => printed.filter((l) => /is your \S+ confirmation code/.test(l)).length;
  const lastCode = () => /(\d{6}) is your/.exec([...printed].reverse().find((l) => /is your \S+ confirmation code/.test(l)) || '')?.[1] || '';
  const PENDING = 'That email is waiting to be confirmed. Sign in with the password you chose to get a new code, or use Forgot password.';
  try {
    const made = await jar().call('POST', '/api/register', { email: 'ivy@example.com', password, username: 'ivy.p' }, at('10.61.0.1'));
    check('an account waits for its code', made.status === 202 && made.json?.confirm === true, `${made.status} ${JSON.stringify(made.json)}`);
    const held = await store.getUserByEmail('ivy@example.com');
    const users = await store.countUsers();

    // The same password: exactly a sign-in for the unconfirmed account.
    const sent = codesSent();
    const again = jar();
    const same = await again.call('POST', '/api/register', { email: ' IVY@example.com ', password, username: 'someone.else', name: 'Someone Else' }, at('10.61.0.2'));
    check('the password chosen gives the code box, as signing in does', same.status === 403 && same.json?.code === 'email_unconfirmed' && same.json?.email === 'ivy@example.com', `${same.status} ${JSON.stringify(same.json)}`);
    check('  with a fresh code sent', codesSent() === sent + 1, `${codesSent() - sent} sent`);
    check('  and no session', (await again.call('GET', '/api/bootstrap')).status === 401);
    const after = await store.getUserByEmail('ivy@example.com');
    check('  nothing made, nothing changed: the same account, password, name and username', (await store.countUsers()) === users && after.id === held.id && after.password_hash === held.password_hash && after.name === held.name && after.username === 'ivy.p' && (await store.getUserByUsername('someone.else')) === null, JSON.stringify({ name: after.name, username: after.username }));

    // Another password: a way back, and the pending account untouched.
    const sentBefore = codesSent();
    const other = await jar().call('POST', '/api/register', { email: 'ivy@example.com', password: 'a-different-long-password', username: 'ivy.taken', name: 'Taker' }, at('10.61.0.3'));
    check('another password says the address waits, and how to get back', other.status === 400 && other.json?.code === 'email_pending' && other.json?.error === PENDING, `${other.status} ${JSON.stringify(other.json)}`);
    const kept = await store.getUserByEmail('ivy@example.com');
    check('  the pending account keeps its password hash, name and username, and nothing is made', kept.id === held.id && kept.password_hash === held.password_hash && kept.name === held.name && kept.username === 'ivy.p' && (await store.countUsers()) === users && (await store.getUserByUsername('ivy.taken')) === null);
    check('  and no code goes out', codesSent() === sentBefore, `${codesSent() - sentBefore} sent`);
    const viSaid = await jar().call('POST', '/api/register', { email: 'ivy@example.com', password: 'a-different-long-password', username: 'ivy.taken' }, { headers: { 'x-real-ip': '10.61.0.4', 'x-language': 'vi' } });
    check('  said in Vietnamese to a Vietnamese page', viSaid.json?.code === 'email_pending' && /chờ xác nhận/.test(viSaid.json?.error || ''), viSaid.json?.error);

    // The fresh code from signing up again is the one that works.
    const code = lastCode();
    const confirmed = await jar().call('POST', '/api/register/confirm', { email: 'ivy@example.com', code }, at('10.61.0.2'));
    check('the fresh code confirms the account', confirmed.status === 200, `${confirmed.status} ${confirmed.json?.error || ''}`);

    // Confirmed: "already registered", with the right password too, and no code.
    const sentNow = codesSent();
    const taken = await jar().call('POST', '/api/register', { email: 'ivy@example.com', password, username: 'ivy.two' }, at('10.61.0.5'));
    const takenOther = await jar().call('POST', '/api/register', { email: 'ivy@example.com', password: 'a-different-long-password', username: 'ivy.two' }, at('10.61.0.5'));
    check('a confirmed account is "already registered", whichever password', taken.status === 400 && taken.json?.error === 'That email is already registered.' && !taken.json?.code && takenOther.json?.error === 'That email is already registered.' && !takenOther.json?.code, `${JSON.stringify(taken.json)} ${JSON.stringify(takenOther.json)}`);
    check('  and sends no code', codesSent() === sentNow);

    // The same limits as signing in and asking for a code again, shared with those routes.
    await jar().call('POST', '/api/register', { email: 'jade@example.com', password, username: 'jade.p' }, at('10.61.1.1'));
    for (let i = 0; i < 10; i += 1) await jar().call('POST', '/api/login', { email: 'jade@example.com', password: `wrong-password-${i}` }, at('10.61.1.2'));
    const guessed = await jar().call('POST', '/api/register', { email: 'jade@example.com', password: 'yet-another-long-guess', username: 'jade.q' }, at('10.61.1.2'));
    check('ten wrong sign-ins from an address stop its sign-up guesses at that account too', guessed.status === 429 && guessed.json?.code === 'rate_limited' && Number(guessed.headers.get('retry-after')) > 0, `${guessed.status} ${JSON.stringify(guessed.json)} retry-after=${guessed.headers.get('retry-after')}`);
    for (let i = 0; i < 5; i += 1) await jar().call('POST', '/api/register/resend', { email: 'jade@example.com' }, at('10.61.1.3'));
    const sentLimited = codesSent();
    const spam = await jar().call('POST', '/api/register', { email: 'jade@example.com', password, username: 'jade.r' }, at('10.61.1.3'));
    const NOT_SENT = /No new code was sent/;
    check('five new codes asked for from an address: signing up again from there sends no sixth, and says so beside the code box', spam.status === 403 && spam.json?.code === 'email_unconfirmed' && spam.json?.email === 'jade@example.com' && spam.json?.sent === false && NOT_SENT.test(spam.json?.error || '') && codesSent() === sentLimited, `${spam.status} ${JSON.stringify(spam.json)} ${codesSent() - sentLimited} sent`);

    // Review round 1: a wrong password through sign-up is a guess at the account, recorded as /api/login records one.
    const jade = await store.getUserByEmail('jade@example.com');
    const failedSignIns = async () => (await store.listAudit(jade.id, 200)).filter((e) => e.kind === 'sign_in_failed').length;
    await new Promise((r) => setTimeout(r, 200));
    const failedBefore = await failedSignIns();
    const guess = await jar().call('POST', '/api/register', { email: 'jade@example.com', password: 'not-jades-long-password', username: 'jade.s' }, at('10.61.1.4'));
    await new Promise((r) => setTimeout(r, 200));
    check("a wrong password through sign-up is in the account's security record as a failed sign-in", guess.json?.code === 'email_pending' && (await failedSignIns()) === failedBefore + 1, `${guess.json?.code} ${failedBefore} -> ${await failedSignIns()}`);

    // Review round 1: every confirmation code is metered. Signing in to a waiting account sends one only within the resend limit.
    await jar().call('POST', '/api/register', { email: 'lena@example.com', password, username: 'lena.p' }, at('10.61.2.1'));
    const atStart = codesSent();
    const logins = [];
    for (let i = 0; i < 6; i += 1) logins.push(await jar().call('POST', '/api/login', { email: 'lena@example.com', password }, at('10.61.2.2')));
    check('five sign-ins from an address to a waiting account send five codes', logins.slice(0, 5).every((r) => r.status === 403 && r.json?.code === 'email_unconfirmed' && r.json?.sent === true) && codesSent() === atStart + 5, `${logins.map((r) => `${r.status}:${r.json?.sent}`).join(',')} ${codesSent() - atStart} sent`);
    check('  the sixth still opens the code box, sends none, and says so', logins[5].status === 403 && logins[5].json?.code === 'email_unconfirmed' && logins[5].json?.email === 'lena@example.com' && logins[5].json?.sent === false && NOT_SENT.test(logins[5].json?.error || '') && codesSent() === atStart + 5, JSON.stringify(logins[5].json));
    const viNotSent = await jar().call('POST', '/api/login', { email: 'lena@example.com', password }, { headers: { 'x-real-ip': '10.61.2.2', 'x-language': 'vi' } });
    check('  in Vietnamese too', viNotSent.json?.sent === false && /Chưa gửi mã mới/.test(viNotSent.json?.error || ''), viNotSent.json?.error);

    // A suspended account waiting for its code: signing up again with its password is refused, with no code and no session.
    await jar().call('POST', '/api/register', { email: 'mona@example.com', password, username: 'mona.p' }, at('10.61.3.1'));
    const mona = await store.getUserByEmail('mona@example.com');
    await store.updateUser(mona.id, { suspended: true });
    const sentBeforeSuspended = codesSent();
    const suspendedAnswer = await jar().call('POST', '/api/register', { email: 'mona@example.com', password, username: 'mona.q' }, at('10.61.3.2'));
    check('a suspended account waiting for its code is refused as suspended, with no code and no cookie', suspendedAnswer.status === 403 && suspendedAnswer.json?.error === 'This account has been suspended.' && !suspendedAnswer.json?.code && codesSent() === sentBeforeSuspended && !suspendedAnswer.headers.get('set-cookie'), `${suspendedAnswer.status} ${JSON.stringify(suspendedAnswer.json)} cookie=${suspendedAnswer.headers.get('set-cookie')}`);

    // The account-wide ceiling: twenty codes an hour for the account from everywhere, through sign-up too.
    await jar().call('POST', '/api/register', { email: 'nina@example.com', password, username: 'nina.p' }, at('10.61.4.1'));
    const ninaStart = codesSent();
    const spread = [];
    for (let i = 0; i < 21; i += 1) spread.push(await jar().call('POST', '/api/register', { email: 'nina@example.com', password, username: 'nina.q' }, at(`10.61.5.${i + 1}`)));
    check('twenty re-sign-ups from twenty addresses send twenty codes; a twenty-first, from yet another, sends none', spread.slice(0, 20).every((r) => r.json?.sent === true) && spread[20].status === 403 && spread[20].json?.code === 'email_unconfirmed' && spread[20].json?.sent === false && codesSent() === ninaStart + 20, `${spread.map((r) => r.json?.sent).join(',')} ${codesSent() - ninaStart} sent`);

    // Review round 1: without a meter nothing is unmetered; it is refused as a developer error.
    const { registerUser, loginUser } = await import('../server/auth.js');
    const unmetered = await registerUser({ email: 'olga@example.com', password, username: 'olga.p' }, { headers: {} }, null).then(() => 'went ahead', (err) => err);
    check('signing up with no rate-limit meter is refused, and makes nothing', unmetered instanceof Error && /meter/.test(unmetered.message) && (await store.getUserByEmail('olga@example.com')) === null, String(unmetered?.message || unmetered));
    const unmeteredLogin = await loginUser({ email: 'lena@example.com', password }, { headers: {} }, null).then(() => 'went ahead', (err) => err);
    check('  and so is signing in', unmeteredLogin instanceof Error && /meter/.test(unmeteredLogin.message), String(unmeteredLogin?.message || unmeteredLogin));
  } finally {
    console.log = realLog;
    if (before === undefined) delete process.env.EMAIL_CONFIRMATION;
    else process.env.EMAIL_CONFIRMATION = before;
  }
}

// ── the SePay webhook ───────────────────────────────────────────────
section('the SePay webhook is checked on the raw bytes');
{
  const crypto = await import('node:crypto');
  const saved = { secret: process.env.SEPAY_WEBHOOK_SECRET, mode: process.env.BILLING_MODE, account: process.env.SEPAY_BANK_ACCOUNT };
  process.env.SEPAY_BANK_ACCOUNT = '0123456789';
  process.env.SEPAY_WEBHOOK_SECRET = 'http-test-sepay-secret';
  delete process.env.BILLING_MODE;
  // Spacing a JSON parser would not give back: the signature only holds for exactly these bytes.
  const raw = '{ "id": 77001,  "transferType": "out",  "transferAmount": 5000, "referenceCode": "HTTP-OUT-1" }';
  const stamp = () => String(Math.floor(Date.now() / 1000));
  const signedWith = (text, ts) => `sha256=${crypto.createHmac('sha256', process.env.SEPAY_WEBHOOK_SECRET).update(`${ts}.${text}`).digest('hex')}`;
  const post = (text, headers) => fetch(`${base}/api/billing/sepay`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: text });
  const ts = stamp();
  const good = await post(raw, { 'X-SePay-Signature': signedWith(raw, ts), 'X-SePay-Timestamp': ts });
  const said = await good.json().catch(() => null);
  check('a JSON content type still reaches the handler with the exact bytes: signed, 200 {"success":true}', good.status === 200 && said?.success === true, `${good.status} ${JSON.stringify(said)}`);
  const reserialised = JSON.stringify(JSON.parse(raw));
  const bad = await post(raw, { 'X-SePay-Signature': signedWith(reserialised, ts), 'X-SePay-Timestamp': ts });
  check('a signature over the re-serialised body is 401', bad.status === 401, String(bad.status));
  const none = await post(raw, {});
  check('no signature is 401', none.status === 401, String(none.status));
  process.env.BILLING_MODE = 'off';
  const off = await post(raw, { 'X-SePay-Signature': signedWith(raw, ts), 'X-SePay-Timestamp': ts });
  check('billing off: the endpoint does not exist (404)', off.status === 404, String(off.status));
  delete process.env.BILLING_MODE;
  const goodSignature = signedWith(raw, ts);
  delete process.env.SEPAY_WEBHOOK_SECRET;
  const unset = await post(raw, { 'X-SePay-Signature': goodSignature, 'X-SePay-Timestamp': ts });
  check('no secret set: 404 too', unset.status === 404, String(unset.status));
  if (saved.secret === undefined) delete process.env.SEPAY_WEBHOOK_SECRET; else process.env.SEPAY_WEBHOOK_SECRET = saved.secret;
  if (saved.account === undefined) delete process.env.SEPAY_BANK_ACCOUNT; else process.env.SEPAY_BANK_ACCOUNT = saved.account;
  if (saved.mode === undefined) delete process.env.BILLING_MODE; else process.env.BILLING_MODE = saved.mode;
}

// Plan 2026-11-20-r2-file-storage, Task 4: a file goes from the browser straight to storage through a
// signed link and is then confirmed. The object store is the stand-in (test/helpers/fakeR2.mjs), and
// the app is pointed at it for this section only.
section('a file goes straight to storage through a signed link, and is confirmed (Task 4)');
{
  const blobs = await import('../server/blobs/index.js');
  const { startFakeR2 } = await import('./helpers/fakeR2.mjs');
  const { hashPassword } = await import('../server/crypto.js');
  const { tinyPdf } = await import('./lib/pdf.mjs');
  const SETTINGS = { R2_ACCOUNT_ID: 'testaccount', R2_ACCESS_KEY_ID: 'test-access-key', R2_SECRET_ACCESS_KEY: 'test-secret-key', R2_BUCKET: 'test-bucket' };
  const MB = 1024 * 1024;
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const THUMB = `data:image/png;base64,${PNG}`;
  const fake = await startFakeR2({ bucket: SETTINGS.R2_BUCKET, accessKeyId: SETTINGS.R2_ACCESS_KEY_ID, secretAccessKey: SETTINGS.R2_SECRET_ACCESS_KEY });
  const saved = Object.fromEntries([...Object.keys(SETTINGS), 'FREE_STORAGE_BYTES', 'R2_SIGN_LENGTH'].map((k) => [k, process.env[k]]));
  const useR2 = () => {
    Object.assign(process.env, SETTINGS);
    blobs.__testing.useEndpoint(fake.url);
  };
  const useDb = () => {
    for (const k of Object.keys(SETTINGS)) delete process.env[k];
    blobs.__testing.reset();
  };
  // Made in the store and signed in from an address of their own: sign-ups are five an hour from
  // one address, and the sign-in throttle above spent this one's.
  let accounts = 0;
  const account = async (id) => {
    const email = `${id}@example.com`;
    const password = `${id}-long-enough-password`;
    await store.createUser({ id, email, name: id, passwordHash: await hashPassword(password), role: 'user' });
    const session = jar();
    accounts += 1;
    await session.call('POST', '/api/login', { email, password }, { headers: { 'x-real-ip': `10.70.0.${accounts}` } });
    return { id, session };
  };
  const rowOf = async (id) => (await store.rawQuery('SELECT * FROM attachments WHERE id = $1', [String(id)]))[0];
  const trashed = async (key) => !!key && (await store.rawQuery('SELECT 1 FROM blob_trash WHERE key = $1', [key])).length > 0;
  const put = (link, body) => fetch(link.url, { method: 'PUT', headers: link.headers, body });
  const ask = (who, file) => who.session.call('POST', '/api/attachments/uploads', file);
  const done = (who, id, body = {}) => who.session.call('POST', `/api/attachments/uploads/${encodeURIComponent(id)}/done`, body);

  try {
    useR2();
    const pat = await account('u-up-pat');
    const other = await account('u-up-other');

    const anon = jar();
    const anonAsk = await anon.call('POST', '/api/attachments/uploads', { name: 'a.pdf', mime: 'application/pdf', bytes: 10 });
    const anonDone = await anon.call('POST', '/api/attachments/uploads/whatever/done', {});
    check('signed in only: both routes answer 401 without a session', anonAsk.status === 401 && anonDone.status === 401, `${anonAsk.status} ${anonDone.status}`);

    // ── the link ──
    const big = await ask(pat, { name: 'report.pdf', mime: 'application/pdf', bytes: 12 * MB });
    const link = big.json?.url ? new URL(big.json.url) : null;
    check('a 12 MB PDF is handed a link to the store, good for 300 s', big.status === 201 && link?.origin === fake.url && link.searchParams.get('X-Amz-Expires') === '300', `${big.status} ${JSON.stringify(big.json).slice(0, 160)}`);
    check('  never kept in a cache', big.headers.get('cache-control') === 'no-store', String(big.headers.get('cache-control')));
    check('  with the headers it was signed with: its stored type and its name', big.json?.headers?.['content-type'] === 'application/pdf' && /filename="report\.pdf"/.test(big.json?.headers?.['content-disposition'] || ''), JSON.stringify(big.json?.headers));
    const bigRow = await rowOf(big.json?.id);
    check('  its row is in flight, at a key of its own, with no bytes', !!bigRow?.pending_until && String(bigRow?.blob_key).startsWith(`f/${big.json?.id}/`) && !String(bigRow?.blob_key).includes(pat.id) && bigRow?.data === null && Number(bigRow?.bytes) === 12 * MB, JSON.stringify({ p: bigRow?.pending_until, k: bigRow?.blob_key }));
    check('  it is listed nowhere and read by no getter', (await store.listAttachments(pat.id, [String(big.json?.id)])).length === 0 && !(await store.getAttachment(pat.id, String(big.json?.id))));
    check('  and it counts against the room by the size it declared', (await store.bytesOfUser(pat.id)) >= 12 * MB, String(await store.bytesOfUser(pat.id)));

    const over = await ask(pat, { name: 'huge.pdf', mime: 'application/pdf', bytes: 25 * MB + 1 });
    check('25 MB and one byte is refused, 422, in the size sentence', over.status === 422 && over.json?.error === 'huge.pdf is 25.0MB. The limit is 25.0MB per file.', `${over.status} ${over.json?.error}`);
    const exactly = await ask(pat, { name: 'edge.pdf', mime: 'application/pdf', bytes: 25 * MB });
    check('  25 MB itself is allowed', exactly.status === 201, `${exactly.status} ${exactly.json?.error}`);
    const badName = await ask(pat, { name: 'x'.repeat(201), mime: 'text/plain', bytes: 5 });
    const badType = await ask(pat, { name: 'a.txt', mime: 'x'.repeat(121), bytes: 5 });
    const badSize = await ask(pat, { name: 'a.txt', mime: 'text/plain', bytes: 'lots' });
    check('a name over 200 characters, a type over 120 and a size that is no number are refused, 400', badName.status === 400 && badType.status === 400 && badSize.status === 400, `${badName.status} ${badType.status} ${badSize.status}`);
    // A file joins a conversation when its message is sent, not when its link is asked for (review M-6).
    const withChat = await ask(pat, { name: 'a.txt', mime: 'text/plain', bytes: 5, chatId: 'c-not-pats' });
    check('  a chatId is not taken: the upload belongs to no conversation until it is sent', withChat.status === 201 && (await rowOf(withChat.json?.id))?.chat_id === null, `${withChat.status} ${(await rowOf(withChat.json?.id))?.chat_id}`);

    process.env.FREE_STORAGE_BYTES = String(40 * MB);
    const full = await ask(pat, { name: 'more.pdf', mime: 'application/pdf', bytes: 4 * MB });
    delete process.env.FREE_STORAGE_BYTES;
    check('a full account is refused, 422 storage_full', full.status === 422 && full.json?.code === 'storage_full', `${full.status} ${JSON.stringify(full.json)}`);

    // ── done ──
    const body = Buffer.from(tinyPdf('Straight to storage'), 'base64');
    const small = await ask(pat, { name: 'small.pdf', mime: 'application/pdf', bytes: body.length });
    const sent = small.json?.url ? await put(small.json, body) : null;
    check('the file goes to the store with the link and its headers', sent?.status === 200, String(sent?.status));
    const wrongSize = small.json?.url ? await put(small.json, Buffer.concat([body, Buffer.from(' ')])) : null;
    check('  the same link will not carry another size (the size is signed)', wrongSize?.status === 403, String(wrongSize?.status));
    const getsBefore = fake.gets;
    const confirmed = await done(pat, small.json?.id, { thumb: THUMB });
    check('  done reads no object: its HEAD is the check (review M-3)', fake.gets === getsBefore, `${fake.gets - getsBefore} read(s)`);
    const smallRow = await rowOf(small.json?.id);
    check('done: 201 with the attachment', confirmed.status === 201 && confirmed.json?.attachment?.id === small.json?.id && confirmed.json?.attachment?.kind === 'document' && confirmed.json?.attachment?.bytes === body.length, `${confirmed.status} ${JSON.stringify(confirmed.json).slice(0, 160)}`);
    check('  no longer in flight, pinned to the ETag that arrived', !!smallRow && smallRow.pending_until === null && smallRow.blob_etag === fake.objects.get(smallRow.blob_key)?.etag, JSON.stringify({ p: smallRow?.pending_until, e: smallRow?.blob_etag }));
    check('  listed, and read back as the bytes that were sent', (await store.listAttachments(pat.id, [String(small.json?.id)])).length === 1 && (await store.getAttachment(pat.id, String(small.json?.id)))?.data === body.toString('base64'));
    check('  with its preview kept', (await store.getAttachmentThumb(pat.id, String(small.json?.id))) === THUMB);
    check('  and never kept in a cache', confirmed.headers.get('cache-control') === 'no-store');
    const twice = await done(pat, small.json?.id, {});
    check('  confirming it again finds nothing in flight, 404', twice.status === 404, String(twice.status));

    const never = await ask(pat, { name: 'never.txt', mime: 'text/plain', bytes: 12 });
    const missing = await done(pat, never.json?.id);
    const neverRow = await rowOf(never.json?.id);
    check('done with nothing sent: 422, in the upload sentence, not the storage one', missing.status === 422 && missing.json?.error === 'That file did not arrive. Try sending it again.', `${missing.status} ${missing.json?.error}`);
    check('  the row still in flight, and the trash queue holding its key', !!neverRow?.pending_until && (await trashed(neverRow?.blob_key)), JSON.stringify({ p: neverRow?.pending_until, k: neverRow?.blob_key }));

    // A store that does not hold a link to its size (R2_SIGN_LENGTH=0): what arrives is checked anyway.
    process.env.R2_SIGN_LENGTH = '0';
    const loose = await ask(pat, { name: 'loose.txt', mime: 'text/plain', bytes: 10 });
    delete process.env.R2_SIGN_LENGTH;
    const looseKey = (await rowOf(loose.json?.id))?.blob_key;
    const looseSent = loose.json?.url ? await put(loose.json, Buffer.from('more than ten bytes of it')) : null;
    const mismatch = await done(pat, loose.json?.id);
    check('done with an object of another size: 422', looseSent?.status === 200 && mismatch.status === 422 && /did not arrive as it was described/.test(mismatch.json?.error || ''), `${looseSent?.status} ${mismatch.status} ${mismatch.json?.error}`);
    check('  the row gone, and what arrived queued for deletion', !!looseKey && !(await rowOf(loose.json?.id)) && (await trashed(looseKey)), String(looseKey));

    const theirs = await ask(pat, { name: 'theirs.txt', mime: 'text/plain', bytes: 4 });
    if (theirs.json?.url) await put(theirs.json, Buffer.from('mine'));
    const stolen = await done(other, theirs.json?.id);
    check("another account confirming this one's upload: 404, and it stays in flight", stolen.status === 404 && !!(await rowOf(theirs.json?.id))?.pending_until, String(stolen.status));

    // ── a message, before and after ──
    await store.createChat(pat.id, { id: 'c-up-pat', title: 'Uploads', model: null });
    const withPending = await pat.session.call('POST', '/api/chats/c-up-pat/messages', { text: 'see', attachments: [theirs.json?.id] });
    const withUnknown = await pat.session.call('POST', '/api/chats/c-up-pat/messages', { text: 'see', attachments: ['no-such-file'] });
    check('a file still in flight sent with a message is refused, as an unknown one is', !!theirs.json?.id && withPending.status === 400 && withPending.status === withUnknown.status && withPending.json?.error === withUnknown.json?.error, `${withPending.status} ${withPending.json?.error} / ${withUnknown.status}`);

    // ── a project's shelf, by the id of a finished upload ──
    await store.createProject(pat.id, { id: 'p-up-pat', name: 'Shelf' });
    const words = Buffer.from(tinyPdf('Words read on the shelf'), 'base64');
    const shelfLink = await ask(pat, { name: 'shelf.pdf', mime: 'application/pdf', bytes: words.length });
    if (shelfLink.json?.url) await put(shelfLink.json, words);
    const early = await pat.session.call('POST', '/api/projects/p-up-pat/files', { attachmentId: shelfLink.json?.id });
    check('an upload not yet confirmed is refused by the shelf', !!shelfLink.json?.id && early.status === 404 && !!early.json?.error, `${early.status} ${early.json?.error}`);
    await done(pat, shelfLink.json?.id);
    const shelved = await pat.session.call('POST', '/api/projects/p-up-pat/files', { attachmentId: shelfLink.json?.id, thumb: THUMB });
    const source = (await store.readProjectFiles(pat.id, 'p-up-pat')).find((f) => f.attachment_id === shelfLink.json?.id);
    check('a finished one becomes a source, with the words read out of it', shelved.status === 201 && /Words read on the shelf/.test(source?.text || ''), `${shelved.status} ${shelved.json?.error || ''} ${String(source?.text).slice(0, 80)}`);
    const copies = (await store.rawQuery('SELECT COUNT(*)::int AS n FROM attachments WHERE user_id = $1 AND name = $2', [pat.id, 'shelf.pdf']))[0].n;
    check("  kept as the source's original, not written a second time", shelved.json?.file?.attachment_id === shelfLink.json?.id && copies === 1, `${shelved.json?.file?.attachment_id} ${copies}`);
    const othersShelf = await other.session.call('POST', '/api/projects/p-up-pat/files', { attachmentId: shelfLink.json?.id });
    check('  and another account cannot shelve it, 404', othersShelf.status === 404, String(othersShelf.status));
    // One upload backs one source (review M-4): deleting a source deletes its original.
    await store.createProject(pat.id, { id: 'p-up-pat-2', name: 'Another shelf' });
    const again = await pat.session.call('POST', '/api/projects/p-up-pat/files', { attachmentId: shelfLink.json?.id });
    const elsewhere = await pat.session.call('POST', '/api/projects/p-up-pat-2/files', { attachmentId: shelfLink.json?.id });
    const ONE_SOURCE = 'That file is already a source on one of your projects. Upload it again to add it here too.';
    check('a file already a source is refused a second source, 409, on its shelf or another', again.status === 409 && elsewhere.status === 409 && again.json?.error === ONE_SOURCE && elsewhere.json?.error === ONE_SOURCE, `${again.status} ${elsewhere.status} ${again.json?.error}`);
    const holders = (await store.rawQuery('SELECT COUNT(*)::int AS n FROM project_files WHERE attachment_id = $1', [String(shelfLink.json?.id)]))[0].n;
    check('  and it is still held by the one', holders === 1, String(holders));

    // ── the page's own calls (public/js/api.js), in Node ──
    // Its requests go to this server with one account's session, and the send to storage is a
    // stand-in XMLHttpRequest that fails, is answered 403, says it went when nothing did, is stopped
    // with the tile's ✕, or really sends.
    const sam = await account('u-up-sam');
    const page = await import('../public/js/api.js');
    const realFetch = globalThis.fetch;
    const realXhr = globalThis.XMLHttpRequest;
    let unanswered = null;
    globalThis.fetch = (url, init = {}) => {
      if (typeof url !== 'string' || !url.startsWith('/')) return realFetch(url, init);
      if (unanswered && url.startsWith(unanswered)) return Promise.reject(new TypeError('Failed to fetch'));
      return realFetch(`${base}${url}`, { ...init, headers: { ...init.headers, Cookie: sam.session.value } });
    };
    let mode = 'error';
    class StandInXhr {
      constructor() {
        this.listeners = {};
        this.headers = {};
        this.upload = { addEventListener: () => {} };
        this.status = 0;
      }
      addEventListener(type, fn) {
        this.listeners[type] = fn;
      }
      open(_method, url) {
        this.url = url;
      }
      setRequestHeader(name, value) {
        this.headers[name] = value;
      }
      abort() {
        setTimeout(() => this.listeners.abort?.(), 0);
      }
      send(body) {
        const answer = (status) => {
          this.status = status;
          this.listeners.load?.();
        };
        if (mode === 'error') setTimeout(() => this.listeners.error?.(), 0);
        else if (mode === 'refused') setTimeout(() => answer(403), 0);
        else if (mode === 'claims') setTimeout(() => answer(200), 0);
        else if (mode === 'sends') realFetch(this.url, { method: 'PUT', headers: this.headers, body }).then((res) => answer(res.status), () => this.listeners.error?.());
        // 'stopped': no answer until ✕ is pressed.
      }
    }
    globalThis.XMLHttpRequest = /** @type {any} */ (StandInXhr);
    const file = (name, text = 'ten bytes!') => ({ name, mime: 'text/plain', body: new Blob([text], { type: 'text/plain' }) });
    const inFlight = async () => (await store.rawQuery('SELECT COUNT(*)::int AS n FROM attachments WHERE user_id = $1 AND pending_until IS NOT NULL', [sam.id]))[0].n;
    try {
      const said = [];
      for (const how of ['error', 'refused', 'claims', 'stopped', 'stopped', 'error']) {
        mode = how;
        let stop = null;
        const going = page.uploadThroughLink(file(`${how}.txt`), { onStop: (fn) => (stop = fn) });
        if (how === 'stopped') {
          for (let i = 0; i < 200 && !stop; i += 1) await new Promise((r) => setTimeout(r, 10));
          stop?.();
        }
        said.push(await going.then(() => 'sent', (err) => err.message));
      }
      const STORAGE = 'File storage cannot be reached right now. Try again in a moment.';
      check('six uploads that end short: failed, refused, stopped with ✕, or not there when confirmed', said.join('|') === [STORAGE, STORAGE, 'That file did not arrive. Try sending it again.', STORAGE, STORAGE, STORAGE].join('|'), said.join(' | '));
      check('  each lets its place go at once (review I-1)', (await inFlight()) === 0, `${await inFlight()} still in flight`);
      mode = 'sends';
      const next = [];
      for (let i = 0; i < 6; i += 1) next.push(await page.uploadThroughLink(file(`next${i}.txt`)).then((a) => a?.id, (err) => err.message));
      check('  so the next six all start, and arrive', next.every((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id)), next.join(' | '));

      // A source the shelf refused lets its upload go; one whose answer never came keeps it, because
      // the source may hold it (review M-4).
      await store.createProject(sam.id, { id: 'p-up-sam', name: 'Sam' });
      const refusedBy = await page.shelveThroughLink('p-up-sam', { name: 'tool.exe', mime: 'application/octet-stream', body: new Blob(['MZ not words']) }).then(() => null, (err) => err);
      const refusedRow = (await store.rawQuery("SELECT id FROM attachments WHERE user_id = $1 AND name = 'tool.exe'", [sam.id]))[0];
      check('a source the shelf refused (4xx): the upload is let go', refusedBy?.status === 400 && !refusedRow, `${refusedBy?.status} ${refusedBy?.message} ${refusedRow?.id || 'gone'}`);
      unanswered = '/api/projects/';
      const lost = await page.shelveThroughLink('p-up-sam', file('kept.txt', 'words a shelf would keep')).then(() => null, (err) => err);
      unanswered = null;
      const keptRow = (await store.rawQuery("SELECT id, pending_until FROM attachments WHERE user_id = $1 AND name = 'kept.txt'", [sam.id]))[0];
      check('  one whose answer never came: the upload is kept, finished', !!lost && !lost.status && !!keptRow && keptRow.pending_until === null, `${lost?.message} ${JSON.stringify(keptRow)}`);
    } finally {
      globalThis.fetch = realFetch;
      if (realXhr) globalThis.XMLHttpRequest = realXhr;
      else delete globalThis.XMLHttpRequest;
    }

    // ── at most six in flight; one past its 15 minutes makes room ──
    const quinn = await account('u-up-quinn');
    const six = [];
    for (let i = 0; i < 6; i += 1) six.push(await ask(quinn, { name: `q${i}.txt`, mime: 'text/plain', bytes: 10 }));
    const seventh = await ask(quinn, { name: 'q6.txt', mime: 'text/plain', bytes: 10 });
    check('six uploads in flight at once, and a seventh is refused, 429, in a plain sentence', six.every((r) => r.status === 201) && seventh.status === 429 && seventh.json?.error === '6 files are already on their way. Wait for one of them to finish, then send this one.', `${six.map((r) => r.status).join()} ${seventh.status} ${seventh.json?.error}`);
    const sixKeys = await Promise.all(six.map(async (r) => (await rowOf(r.json?.id))?.blob_key));
    // Sixteen minutes on. The database's own clock decides the rows, so theirs are moved back; the
    // signing clock moves forward, and the stand-in's with it, as storage's would (Task 1-3 reviews).
    const later = Date.now() + 16 * 60_000;
    blobs.__testing.useClock(() => later);
    fake.useClock(() => later);
    await store.rawQuery("UPDATE attachments SET pending_until = NOW() - INTERVAL '1 minute' WHERE user_id = $1 AND pending_until IS NOT NULL", [quinn.id]);
    const after = await ask(quinn, { name: 'q7.txt', mime: 'text/plain', bytes: 10 });
    const left = (await store.rawQuery('SELECT COUNT(*)::int AS n FROM attachments WHERE user_id = $1', [quinn.id]))[0].n;
    const queued = sixKeys.length === 6 && (await Promise.all(sixKeys.map(trashed))).every(Boolean);
    check('once their 15 minutes have passed, the next link drops them first and is handed out', after.status === 201 && left === 1 && queued, `${after.status} ${after.json?.error || ''} left ${left} queued ${queued}`);
    const late = after.json?.url ? await put(after.json, Buffer.from('ten bytes!')) : null;
    check('  and its link works on the moved clock', late?.status === 200, String(late?.status));
    blobs.__testing.useClock();
    fake.useClock();

    // ── sixty links an hour ──
    const rae = await account('u-up-rae');
    let refused = 0;
    for (let i = 0; i < 60; i += 1) if ((await ask(rae, { name: `r${i}.pdf`, mime: 'application/pdf', bytes: 26 * MB })).status === 422) refused += 1;
    const sixtyFirst = await ask(rae, { name: 'r60.txt', mime: 'text/plain', bytes: 10 });
    check('the 61st link in an hour is refused, 429', refused === 60 && sixtyFirst.status === 429 && sixtyFirst.json?.code === 'rate_limited' && !!sixtyFirst.headers.get('retry-after'), `${refused} ${sixtyFirst.status} ${JSON.stringify(sixtyFirst.json)}`);
    const notRae = await ask(other, { name: 'o.txt', mime: 'text/plain', bytes: 10 });
    check("  and that is the account's own count, not every account's", notRae.status === 201, String(notRae.status));

    // ── where files stay in the database ──
    useDb();
    const noLink = await ask(pat, { name: 'a.txt', mime: 'text/plain', bytes: 5 });
    const noDone = await done(pat, 'whatever');
    check('with files kept in the database both routes answer 409, and say why', noLink.status === 409 && noDone.status === 409 && noLink.json?.error === 'Signed uploads need object storage.' && noDone.json?.error === 'Signed uploads need object storage.', `${noLink.status} ${noDone.status} ${noLink.json?.error}`);
    const asToday = await pat.session.call('POST', '/api/attachments', { name: 'today.txt', mime: 'text/plain', data: Buffer.from('as today').toString('base64') });
    check('  and an upload through the app works as it does today', asToday.status === 201 && asToday.json?.attachment?.kind === 'text', `${asToday.status} ${JSON.stringify(asToday.json).slice(0, 120)}`);
    const boot = await pat.session.call('GET', '/api/bootstrap');
    check('  the browser is told: no object store, 5 MB a file', boot.json?.attachments?.objectStore === false && boot.json?.attachments?.maxBytes === 5 * MB, JSON.stringify(boot.json?.attachments));
    useR2();
    const bootR2 = await pat.session.call('GET', '/api/bootstrap');
    check('with object storage the browser is told so, and 25 MB a file', bootR2.json?.attachments?.objectStore === true && bootR2.json?.attachments?.maxBytes === 25 * MB, JSON.stringify(bootR2.json?.attachments));
  } catch (err) {
    check('this section ran to its end', false, String(err?.stack || err).split('\n').slice(0, 3).join(' | '));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    blobs.__testing.reset();
    await fake.close();
  }
}

// Plan 2026-11-20-r2-file-storage, Task 5: a file kept in object storage is fetched from there through
// a short signed link, and what a browser would run is still served here, under this route's policy.
// The store is the stand-in (test/helpers/fakeR2.mjs), whose `gets` counts every object read.
section('a file kept in storage is fetched from there through a signed link; what a browser would run stays here (Task 5)');
{
  const blobs = await import('../server/blobs/index.js');
  const { startFakeR2 } = await import('./helpers/fakeR2.mjs');
  const { hashPassword } = await import('../server/crypto.js');
  const { tinyPdf } = await import('./lib/pdf.mjs');
  const { saveUpload, saveGenerated, saveMachineFile } = await import('../server/attachments.js');
  const { CONTENT_SECURITY_POLICY } = await import('../server/securityHeaders.js');
  const SETTINGS = { R2_ACCOUNT_ID: 'testaccount', R2_ACCESS_KEY_ID: 'test-access-key', R2_SECRET_ACCESS_KEY: 'test-secret-key', R2_BUCKET: 'test-bucket' };
  const MB = 1024 * 1024;
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const OTHER_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const b64 = (text) => Buffer.from(text).toString('base64');
  const fake = await startFakeR2({ bucket: SETTINGS.R2_BUCKET, accessKeyId: SETTINGS.R2_ACCESS_KEY_ID, secretAccessKey: SETTINGS.R2_SECRET_ACCESS_KEY });
  const saved = Object.fromEntries(Object.keys(SETTINGS).map((k) => [k, process.env[k]]));
  const useR2 = () => {
    Object.assign(process.env, SETTINGS);
    blobs.__testing.useEndpoint(fake.url);
  };
  const useDb = () => {
    for (const k of Object.keys(SETTINGS)) delete process.env[k];
    blobs.__testing.reset();
  };
  let accounts = 0;
  const account = async (id) => {
    const email = `${id}@example.com`;
    const password = `${id}-long-enough-password`;
    await store.createUser({ id, email, name: id, passwordHash: await hashPassword(password), role: 'user' });
    const session = jar();
    accounts += 1;
    await session.call('POST', '/api/login', { email, password }, { headers: { 'x-real-ip': `10.71.0.${accounts}` } });
    return { id, session };
  };
  // A request as a browser makes it, with the redirect left to the caller.
  const raw = (who, url, headers = {}) => fetch(`${base}${url}`, { redirect: 'manual', headers: { ...(who?.session?.value ? { Cookie: who.session.value } : {}), ...headers } });
  const linkOf = (res) => (res.headers.get('location') ? new URL(res.headers.get('location'), base) : null);
  // Null where there is nothing to follow, so one missing redirect fails its own check and no other.
  const follow = async (res) => (linkOf(res) ? fetch(linkOf(res)) : null);
  const bytesOf = async (res) => (res ? Buffer.from(await res.arrayBuffer()) : Buffer.alloc(0));
  const rowOf = async (id) => (await store.rawQuery('SELECT blob_key, data, thumb, thumb_key FROM attachments WHERE id = $1', [String(id)]))[0];
  // A link to the store, for this object, good for 600 s from the start of its window (Task 5 review,
  // M-1), and the redirect to it never kept in a cache.
  const signedFor = (res, key) => {
    const at = linkOf(res);
    return (
      res.status === 302 &&
      at?.origin === fake.url &&
      at.searchParams.get('X-Amz-Expires') === '600' &&
      decodeURIComponent(at.pathname) === `/${SETTINGS.R2_BUCKET}/${key}` &&
      res.headers.get('cache-control') === 'private, no-store'
    );
  };
  const said = (res) => `${res.status} ${res.headers.get('location') || ''} ${res.headers.get('cache-control') || ''}`;

  try {
    useR2();
    const ann = await account('u-dl-ann');
    const ben = await account('u-dl-ben');

    // ── a file kept in storage that runs nothing ──
    const png = await saveUpload(ann.id, { name: "Ảnh (1)'s*.png", mime: 'image/png', data: PNG });
    const pngRow = await rowOf(png.id);
    check('a picture sent with a store set is kept there, not in its row', !!pngRow?.blob_key && pngRow.data === null && fake.objects.has(pngRow.blob_key), JSON.stringify({ k: pngRow?.blob_key, d: pngRow?.data }));
    let gets = fake.gets;
    const shown = await raw(ann, `/api/attachments/${png.id}`);
    check('GET of it: 302 to the store, on a link good for 600 s from its window, the redirect never kept', signedFor(shown, pngRow?.blob_key), said(shown));
    check('  its bytes never read here', fake.gets === gets, `${fake.gets - gets} read(s)`);
    const fetched = await follow(shown);
    const fetchedBytes = await bytesOf(fetched);
    check('  following it gives the bytes, as the picture, shown in place', fetched?.status === 200 && fetchedBytes.equals(Buffer.from(PNG, 'base64')) && fetched.headers.get('content-type') === 'image/png' && /^inline/.test(fetched.headers.get('content-disposition') || ''), `${fetched?.status} ${fetched?.headers.get('content-type')} ${fetched?.headers.get('content-disposition')}`);
    const saving = await raw(ann, `/api/attachments/${png.id}?download=1`);
    const savedAs = saving.status === 302 ? await follow(saving) : null;
    check(
      "?download=1: an attachment under its own name, in filename* with '()* escaped",
      signedFor(saving, pngRow?.blob_key) && savedAs?.status === 200 && savedAs.headers.get('content-disposition') === `attachment; filename="_nh (1)'s*.png"; filename*=UTF-8''%E1%BA%A2nh%20%281%29%27s%2A.png`,
      `${said(saving)} ${savedAs?.headers.get('content-disposition')}`,
    );
    // Task 5 review, M-1: one link a window, and its answer kept for the window.
    const again = await raw(ann, `/api/attachments/${png.id}`);
    check(
      'asked for again in the same window: the same link, whose answer may be kept for the window',
      shown.headers.get('location') === again.headers.get('location') && fetched?.headers.get('cache-control') === 'private, max-age=300',
      `${again.headers.get('location') === shown.headers.get('location')} ${fetched?.headers.get('cache-control')}`,
    );

    // ── what a browser would run: viewed, read through the store and served here ──
    const page = await saveUpload(ann.id, { name: 'page.html', mime: 'text/html', data: b64('<h1>an uploaded page</h1>') });
    const drawing = await saveUpload(ann.id, { name: "it's (a)*.svg", mime: 'image/svg+xml', data: b64('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') });
    for (const [what, file, body] of [
      ['an HTML page', page, '<h1>an uploaded page</h1>'],
      ['an SVG drawing', drawing, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ]) {
      const row = await rowOf(file.id);
      gets = fake.gets;
      const res = await raw(ann, `/api/attachments/${file.id}`);
      const text = await res.text();
      check(
        `${what} kept in storage: 200 from here, as a download under this route's policy`,
        !!row?.blob_key && res.status === 200 && !res.headers.get('location') && res.headers.get('content-type') === 'application/octet-stream' && res.headers.get('content-security-policy') === "default-src 'none'; frame-ancestors 'self'" && /^attachment/.test(res.headers.get('content-disposition') || ''),
        `${res.status} ${res.headers.get('content-type')} ${res.headers.get('content-security-policy')}`,
      );
      check('  its bytes read through the store, once', text === body && fake.gets === gets + 1, `${fake.gets - gets} read(s)`);
    }
    const drawingRes = await raw(ann, `/api/attachments/${drawing.id}`);
    check("  its name written as the signed link writes one, '()* escaped", drawingRes.headers.get('content-disposition') === `attachment; filename="it's (a)*.svg"; filename*=UTF-8''it%27s%20%28a%29%2A.svg`, String(drawingRes.headers.get('content-disposition')));
    // Task 5 review, I-1: saved, it goes to the store, as a download nothing renders, so a large one
    // is not held to this host's 4.5 MB answers. Its bytes never pass through here.
    for (const [what, file, body] of [
      ['an HTML page', page, '<h1>an uploaded page</h1>'],
      ['an SVG drawing', drawing, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ]) {
      gets = fake.gets;
      const res = await raw(ann, `/api/attachments/${file.id}?download=1`);
      const readHere = fake.gets - gets;
      const got = await follow(res);
      const gotBody = (await bytesOf(got)).toString('utf8');
      check(
        `${what} saved with ?download=1: 302 to the store, application/octet-stream as an attachment, nothing read here`,
        signedFor(res, (await rowOf(file.id))?.blob_key) && readHere === 0 && got?.status === 200 && got.headers.get('content-type') === 'application/octet-stream' && /^attachment; /.test(got.headers.get('content-disposition') || '') && gotBody === body,
        `${said(res)} ${readHere} read(s) ${got?.headers.get('content-type')} ${got?.headers.get('content-disposition')}`,
      );
    }

    // ── whose file it is ──
    gets = fake.gets;
    const theirs = await raw(ben, `/api/attachments/${png.id}`);
    const theirsText = await theirs.text();
    const theirsSaved = await raw(ben, `/api/attachments/${png.id}?download=1`);
    const theirsPage = await raw(ben, `/api/attachments/${page.id}`);
    check(
      "another account's file: 404, with no link to it anywhere and nothing read",
      theirs.status === 404 && theirsSaved.status === 404 && theirsPage.status === 404 && ![theirs, theirsSaved, theirsPage].some((r) => r.headers.get('location')) && !/X-Amz|127\.0\.0\.1/.test(theirsText) && fake.gets === gets,
      `${theirs.status} ${theirsSaved.status} ${theirsPage.status} ${fake.gets - gets} read(s)`,
    );
    const nobody = await raw(null, `/api/attachments/${png.id}`);
    check('  and nobody signed in: 401, no link', nobody.status === 401 && !nobody.headers.get('location'), String(nobody.status));

    // ── a file the assistant rewrites ──
    const made = await saveGenerated(ann.id, { name: 'chart.png', mime: 'image/png', data: PNG });
    const madeKey = (await rowOf(made.id))?.blob_key;
    const before = await raw(ann, `/api/attachments/${made.id}`);
    await store.replaceAttachment(ann.id, made.id, { data: OTHER_PNG, bytes: Buffer.from(OTHER_PNG, 'base64').length, name: 'chart.png', mime: 'image/png' });
    const newKey = (await rowOf(made.id))?.blob_key;
    const after = await raw(ann, `/api/attachments/${made.id}`);
    const afterBytes = after.status === 302 ? await bytesOf(await follow(after)) : null;
    check(
      'a file the assistant made: the link is never kept, and after a rewrite it is to the new bytes, at a new key',
      signedFor(before, madeKey) && signedFor(after, newKey) && madeKey !== newKey && !!afterBytes?.equals(Buffer.from(OTHER_PNG, 'base64')),
      `${said(before)} | ${said(after)}`,
    );

    // ── a page the assistant made, running ──
    const app = await saveGenerated(ann.id, { name: 'quiz.html', mime: 'text/html', data: b64('<html><head></head><body><p>a quiz</p></body></html>') });
    gets = fake.gets;
    const run = await raw(ann, `/api/attachments/${app.id}/run`);
    const runText = await run.text();
    check(
      'a page the assistant made runs from here, read through the store, never sent to it',
      !!(await rowOf(app.id))?.blob_key && run.status === 200 && !run.headers.get('location') && /sandbox allow-scripts/.test(run.headers.get('content-security-policy') || '') && runText.includes('<p>a quiz</p>') && fake.gets === gets + 1,
      `${run.status} ${run.headers.get('location') || ''} ${fake.gets - gets} read(s)`,
    );

    // ── a file on the cloud computer, as with files in the database ──
    const far = await saveMachineFile(ann.id, { name: 'huge.mp4', mime: 'video/mp4', bytes: 50 * MB, path: 'out/huge.mp4' });
    const farR2 = await raw(ann, `/api/attachments/${far.id}`);
    useDb();
    const farDb = await raw(ann, `/api/attachments/${far.id}`);
    useR2();
    check('a file on the cloud computer is answered as it is without a store, and never sent to the store', farR2.status === farDb.status && !String(farR2.headers.get('location') || '').startsWith(fake.url), `${farR2.status} vs ${farDb.status}`);

    // ── a file in the database, with no store set ──
    useDb();
    const kept = await saveUpload(ann.id, { name: 'here.png', mime: 'image/png', data: PNG });
    const keptRes = await raw(ann, `/api/attachments/${kept.id}`);
    const keptBytes = await bytesOf(keptRes);
    check(
      'with files in the database: 200 from here, the picture, kept a year, no redirect',
      keptRes.status === 200 && !keptRes.headers.get('location') && keptBytes.equals(Buffer.from(PNG, 'base64')) && keptRes.headers.get('content-type') === 'image/png' && keptRes.headers.get('cache-control') === 'private, max-age=31536000, immutable',
      `${keptRes.status} ${keptRes.headers.get('cache-control')}`,
    );
    const keptPolicy = (await raw(null, '/')).headers.get('content-security-policy');
    const TODAY =
      "default-src 'self'; script-src 'self' https://apis.google.com https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.e2b.app https://*.vercel.run https://qr.sepay.vn; font-src 'self'; frame-src 'self' https://www.youtube-nocookie.com https://docs.google.com https://challenges.cloudflare.com; connect-src 'self' https://*.e2b.app wss://*.e2b.app wss://*.vercel.run; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";
    check('  and the page policy is the one it has always been, word for word', keptPolicy === TODAY && CONTENT_SECURITY_POLICY === TODAY, String(keptPolicy));
    useR2();

    // ── the page policy with a store ──
    const policy = (await raw(null, '/')).headers.get('content-security-policy') || '';
    const apiPolicy = (await raw(null, '/api/session')).headers.get('content-security-policy') || '';
    const storeAt = blobs.objectStoreOrigin();
    const sources = (name) => (policy.split('; ').find((d) => d.startsWith(`${name} `)) || '').split(' ').slice(1);
    check('with a store, img-src, media-src, connect-src and frame-src each reach it', storeAt === fake.url && ['img-src', 'media-src', 'connect-src', 'frame-src'].every((name) => sources(name).includes(storeAt)), policy);
    check('  media-src: this origin and the store, nothing more', sources('media-src').join(' ') === `'self' ${storeAt}`, sources('media-src').join(' '));
    check(
      '  and nothing else changed',
      policy.split(` ${storeAt}`).join('').replace("media-src 'self'; ", '') === CONTENT_SECURITY_POLICY && !sources('script-src').includes(storeAt) && !sources('default-src').includes(storeAt),
      policy,
    );
    check('  on every answer, the API too', apiPolicy === policy);

    // ── previews ──
    const THUMB = `data:image/png;base64,${PNG}`;
    const withThumb = await saveUpload(ann.id, { name: 'scan.pdf', mime: 'application/pdf', data: tinyPdf('A scan'), thumb: THUMB });
    const thumbRow = await rowOf(withThumb.id);
    gets = fake.gets;
    const thumb = await raw(ann, `/api/attachments/${withThumb.id}/thumb`);
    const thumbBytes = await bytesOf(thumb);
    check(
      'a preview kept in storage: 200 from here, the picture, kept a year, read from the store, no redirect',
      !!thumbRow?.thumb_key && thumbRow.thumb === null && thumb.status === 200 && !thumb.headers.get('location') && thumb.headers.get('content-type') === 'image/png' && thumb.headers.get('cache-control') === 'private, max-age=31536000, immutable' && thumbBytes.equals(Buffer.from(PNG, 'base64')) && fake.gets === gets + 1,
      `${thumb.status} ${thumb.headers.get('cache-control')} ${fake.gets - gets} read(s)`,
    );
    const theirThumb = await raw(ben, `/api/attachments/${withThumb.id}/thumb`);
    check("  another account's: 404", theirThumb.status === 404, String(theirThumb.status));

    await store.createProject(ann.id, { id: 'p-dl-ann', name: 'Shelf' });
    await store.addProjectFile(ann.id, 'p-dl-ann', { id: 'pf-dl-r2', name: 'scan.pdf', mime: 'application/pdf', kind: 'document', bytes: 10, text: 'words', thumb: THUMB });
    const listed = (await ann.session.call('GET', '/api/projects/p-dl-ann')).json?.files?.find((f) => f.id === 'pf-dl-r2');
    gets = fake.gets;
    const shelfThumb = listed?.thumbUrl ? await raw(ann, listed.thumbUrl) : null;
    const shelfBytes = shelfThumb ? await bytesOf(shelfThumb) : null;
    check(
      "a source's preview kept in storage is listed as an address, and that address serves it the same way",
      listed?.thumb === null && listed?.thumbUrl === '/api/projects/p-dl-ann/files/pf-dl-r2/thumb' && shelfThumb?.status === 200 && !shelfThumb.headers.get('location') && shelfThumb.headers.get('content-type') === 'image/png' && shelfThumb.headers.get('cache-control') === 'private, max-age=31536000, immutable' && !!shelfBytes?.equals(Buffer.from(PNG, 'base64')) && fake.gets === gets + 1,
      `${JSON.stringify(listed)} ${shelfThumb?.status} ${fake.gets - gets} read(s)`,
    );
    const shelfTheirs = await raw(ben, '/api/projects/p-dl-ann/files/pf-dl-r2/thumb');
    const shelfNobody = await raw(null, '/api/projects/p-dl-ann/files/pf-dl-r2/thumb');
    await store.createProject(ben.id, { id: 'p-dl-ben', name: 'Not hers' });
    const shelfElsewhere = await raw(ann, '/api/projects/p-dl-ben/files/pf-dl-r2/thumb');
    check("  for the owner only: another account asking is 404, nobody signed in 401, another project's address 404", shelfTheirs.status === 404 && shelfNobody.status === 401 && shelfElsewhere.status === 404, `${shelfTheirs.status} ${shelfNobody.status} ${shelfElsewhere.status}`);

    useDb();
    const dbThumbFile = await saveUpload(ann.id, { name: 'old.pdf', mime: 'application/pdf', data: tinyPdf('Old'), thumb: THUMB });
    await store.addProjectFile(ann.id, 'p-dl-ann', { id: 'pf-dl-db', name: 'old.pdf', mime: 'application/pdf', kind: 'document', bytes: 10, text: 'words', thumb: THUMB });
    const dbThumb = await raw(ann, `/api/attachments/${dbThumbFile.id}/thumb`);
    const dbThumbBytes = await bytesOf(dbThumb);
    const dbListed = (await ann.session.call('GET', '/api/projects/p-dl-ann')).json?.files?.find((f) => f.id === 'pf-dl-db');
    const dbShelf = await raw(ann, '/api/projects/p-dl-ann/files/pf-dl-db/thumb');
    check(
      'a preview in the database: as today, 200 from here, and a source carries it inline (its address works too)',
      dbThumb.status === 200 && dbThumb.headers.get('cache-control') === 'private, max-age=31536000, immutable' && dbThumbBytes.equals(Buffer.from(PNG, 'base64')) && dbListed?.thumb === THUMB && !dbListed?.thumbUrl && dbShelf.status === 200,
      `${dbThumb.status} ${JSON.stringify(dbListed).slice(0, 120)} ${dbShelf.status}`,
    );
    useR2();

    // ── a share link ──
    const report = await saveGenerated(ann.id, { name: 'report.pdf', mime: 'application/pdf', data: tinyPdf('Shared by link') });
    const notes = await saveGenerated(ann.id, { name: 'notes.md', mime: 'text/markdown', data: b64('# Notes\n\nshown as words') });
    const pathOf = async (id) => (await ann.session.call('POST', `/api/attachments/${id}/share`)).json?.path;
    const reportPath = await pathOf(report.id);
    const notesPath = await pathOf(notes.id);
    const quizPath = await pathOf(app.id);
    const reportKey = (await rowOf(report.id))?.blob_key;
    gets = fake.gets;
    const visit = await raw(null, reportPath);
    const readHere = fake.gets - gets;
    const visited = visit.status === 302 ? await follow(visit) : null;
    const visitBody = visited ? await bytesOf(visited) : null;
    check(
      'a share link to a PDF kept in storage: 302 to the store, the same rules, and the PDF opens in place',
      !!reportPath && signedFor(visit, reportKey) && readHere === 0 && visited?.status === 200 && visited.headers.get('content-type') === 'application/pdf' && /^inline/.test(visited.headers.get('content-disposition') || '') && !!visitBody?.equals(Buffer.from(tinyPdf('Shared by link'), 'base64')),
      `${reportPath} ${said(visit)} ${visited?.headers.get('content-disposition')}`,
    );
    const visitSave = await raw(null, `${reportPath}?download=1`);
    const visitSaved = visitSave.status === 302 ? await follow(visitSave) : null;
    check('  ?download=1 there: an attachment', signedFor(visitSave, reportKey) && /^attachment; filename="report\.pdf"; filename\*=UTF-8''report\.pdf$/.test(visitSaved?.headers.get('content-disposition') || ''), `${said(visitSave)} ${visitSaved?.headers.get('content-disposition')}`);
    const quizVisit = await raw(null, quizPath);
    const quizText = await quizVisit.text();
    const notesVisit = await raw(null, notesPath);
    const notesText = await notesVisit.text();
    const notesSave = await raw(null, `${notesPath}?download=1`);
    const notesKey = (await rowOf(notes.id))?.blob_key;
    check(
      '  a shared page still runs from here, and shared words are still shown here as text; their download goes to the store',
      quizVisit.status === 200 && /sandbox allow-scripts/.test(quizVisit.headers.get('content-security-policy') || '') && quizText.includes('<p>a quiz</p>') &&
        notesVisit.status === 200 && /^text\/plain/.test(notesVisit.headers.get('content-type') || '') && notesText.includes('shown as words') &&
        signedFor(notesSave, notesKey),
      `${quizVisit.status} ${notesVisit.status} ${notesVisit.headers.get('content-type')} ${said(notesSave)}`,
    );
    gets = fake.gets;
    const quizSave = await raw(null, `${quizPath}?download=1`);
    const quizSaveRead = fake.gets - gets;
    const quizSaved = await follow(quizSave);
    check(
      '  a shared page saved with ?download=1: to the store, as an attachment nothing renders, nothing read here',
      signedFor(quizSave, (await rowOf(app.id))?.blob_key) && quizSaveRead === 0 && quizSaved?.headers.get('content-type') === 'application/octet-stream' && /^attachment; /.test(quizSaved?.headers.get('content-disposition') || ''),
      `${said(quizSave)} ${quizSaved?.headers.get('content-type')}`,
    );

    // Task 5 review, concern 4, raised in its re-review: 600 a minute from one address, which can be a
    // whole school or office, and the 601st refused.
    const SHARE_ADDRESS = { 'x-real-ip': '10.72.0.1' };
    const shareCodes = [];
    for (let i = 0; i < 600; i += 1) shareCodes.push((await raw(null, notesPath, SHARE_ADDRESS)).status);
    const share601 = await raw(null, notesPath, SHARE_ADDRESS);
    const shareElsewhere = await raw(null, notesPath, { 'x-real-ip': '10.72.0.2' });
    check(
      'a share link: 600 a minute from one address, the 601st refused 429, saying when to try again; another address unaffected',
      !shareCodes.includes(429) && share601.status === 429 && !!share601.headers.get('retry-after') && /Too many attempts/.test(await share601.text()) && shareElsewhere.status === 200,
      `${[...new Set(shareCodes)].join(',')} then ${share601.status} ${share601.headers.get('retry-after')}, elsewhere ${shareElsewhere.status}`,
    );

    await ann.session.call('DELETE', `/api/attachments/${report.id}/share`);
    gets = fake.gets;
    const revoked = await raw(null, reportPath);
    check('  a link taken back: 404, no link handed out, nothing read', revoked.status === 404 && !revoked.headers.get('location') && fake.gets === gets, said(revoked));

    // ── a shared conversation's files ──
    await store.createChat(ann.id, { id: 'c-dl-shared', title: 'Shared', model: null });
    const sent = await saveUpload(ann.id, { name: 'photo.png', mime: 'image/png', data: PNG, thumb: THUMB });
    const drawn = await saveGenerated(ann.id, { name: 'drawn.png', mime: 'image/png', data: PNG, chatId: 'c-dl-shared' });
    const sketch = await saveUpload(ann.id, { name: 'sketch.svg', mime: 'image/svg+xml', data: b64('<svg xmlns="http://www.w3.org/2000/svg"/>') });
    await store.appendMessage(ann.id, 'c-dl-shared', { id: 'dl-u1', role: 'user', text: 'see these', attachments: [sent, drawn, sketch].map((f) => ({ id: f.id, name: f.name, kind: f.kind, mime: f.mime, bytes: f.bytes })) });
    await store.appendMessage(ann.id, 'c-dl-shared', { id: 'dl-a1', role: 'assistant', text: 'seen' });
    const sentKey = (await rowOf(sent.id))?.blob_key;
    const drawnKey = (await rowOf(drawn.id))?.blob_key;
    await new Promise((r) => setTimeout(r, 20));
    const sharedPath = (await ann.session.call('POST', '/api/chats/c-dl-shared/share')).json?.path;
    const chatToken = new URL(sharedPath || '/', base).searchParams.get('t');
    await new Promise((r) => setTimeout(r, 20));
    // Rewritten after it was shared: the link shows it as it was.
    await store.replaceAttachment(ann.id, drawn.id, { data: OTHER_PNG, bytes: Buffer.from(OTHER_PNG, 'base64').length, name: 'drawn.png', mime: 'image/png' });
    const visitor = { session: jar() };
    await visitor.session.call('GET', `/api/shared-chat/${chatToken}`);
    const sentVisit = await raw(visitor, `/api/attachments/${sent.id}`);
    const sentBytes = sentVisit.status === 302 ? await bytesOf(await follow(sentVisit)) : null;
    const drawnVisit = await raw(visitor, `/api/attachments/${drawn.id}`);
    const drawnBytes = drawnVisit.status === 302 ? await bytesOf(await follow(drawnVisit)) : null;
    check(
      "a shared conversation's file kept in storage: 302 to the store, for a visitor with no account",
      !!chatToken && /^eph_share=/.test(visitor.session.value) && signedFor(sentVisit, sentKey) && !!sentBytes?.equals(Buffer.from(PNG, 'base64')),
      `${chatToken} ${said(sentVisit)}`,
    );
    const drawnNow = (await rowOf(drawn.id))?.blob_key;
    check('  a file rewritten since: the copy as it stood when it was shared, at its own key', signedFor(drawnVisit, drawnKey) && drawnKey !== drawnNow && !!drawnBytes?.equals(Buffer.from(PNG, 'base64')), said(drawnVisit));
    gets = fake.gets;
    const sketchView = await raw(visitor, `/api/attachments/${sketch.id}`);
    const sketchViewRead = fake.gets - gets;
    gets = fake.gets;
    const sketchSave = await raw(visitor, `/api/attachments/${sketch.id}?download=1`);
    const sketchSaveRead = fake.gets - gets;
    const sketchSaved = await follow(sketchSave);
    check(
      '  a drawing in it: viewed, served here; saved, to the store as an attachment nothing renders, nothing read here',
      sketchView.status === 200 && !sketchView.headers.get('location') && sketchViewRead === 1 &&
        signedFor(sketchSave, (await rowOf(sketch.id))?.blob_key) && sketchSaveRead === 0 && sketchSaved?.headers.get('content-type') === 'application/octet-stream' && /^attachment; /.test(sketchSaved?.headers.get('content-disposition') || ''),
      `${sketchView.status} ${sketchViewRead} | ${said(sketchSave)} ${sketchSaveRead}`,
    );
    // Task 5 review, concern 4, raised in its re-review: the visitor's reads of files, 600 a minute from
    // one address; its previews are not counted, before the ceiling or after it; and the owner's own
    // reads are not the visitor's and are never counted.
    const VISIT_ADDRESS = { 'x-real-ip': '10.72.0.3' };
    const thumbCodes = [];
    for (let i = 0; i < 40; i += 1) thumbCodes.push((await raw(visitor, `/api/attachments/${sent.id}/thumb`, VISIT_ADDRESS)).status);
    const visitCodes = [];
    for (let i = 0; i < 600; i += 1) visitCodes.push((await raw(visitor, `/api/attachments/${sent.id}`, VISIT_ADDRESS)).status);
    const visit601 = await raw(visitor, `/api/attachments/${sent.id}`, VISIT_ADDRESS);
    const visit601Body = await visit601.text();
    const thumbAfter = await raw(visitor, `/api/attachments/${sent.id}/thumb`, VISIT_ADDRESS);
    const ownerThere = await raw(ann, `/api/attachments/${sent.id}`, VISIT_ADDRESS);
    check(
      "  a shared conversation's previews: not counted, 40 of them read before the files and all shown",
      thumbCodes.every((code) => code === 200),
      [...new Set(thumbCodes)].join(','),
    );
    check(
      "  its files: 600 a minute from one address after those previews, the 601st refused 429; the owner's own reads from there unaffected",
      !visitCodes.includes(429) && visit601.status === 429 && !!visit601.headers.get('retry-after') && /Too many attempts/.test(visit601Body) && ownerThere.status === 302,
      `${[...new Set(visitCodes)].join(',')} then ${visit601.status}, owner ${ownerThere.status}`,
    );
    check('  and a preview past the ceiling is still shown', thumbAfter.status === 200 && thumbAfter.headers.get('content-type') === 'image/png', `${thumbAfter.status} ${thumbAfter.headers.get('content-type')}`);
    // Open to anyone holding the link, so previews have a ceiling of their own, far above the files':
    // counted up to it here rather than asked for 3,000 times.
    const { LIMITS } = await import('../server/ratelimit.js');
    const THUMB_ADDRESS = '10.72.0.4';
    await store.rawQuery(`INSERT INTO rate_limits (bucket, count, expires_at) VALUES ($1, $2, NOW() + interval '1 minute')`, [`share-thumb:ip:${THUMB_ADDRESS}`, LIMITS['share-thumb'].limit]);
    const thumbOver = await raw(visitor, `/api/attachments/${sent.id}/thumb`, { 'x-real-ip': THUMB_ADDRESS });
    const fileThere = await raw(visitor, `/api/attachments/${sent.id}`, { 'x-real-ip': THUMB_ADDRESS });
    check(
      `  previews have their own ceiling, ${LIMITS['share-thumb'].limit} a minute from one address, five times the files' ${LIMITS['share-read'].limit}: the next one past it refused 429, the files from there unaffected`,
      LIMITS['share-thumb'].limit === 5 * LIMITS['share-read'].limit && thumbOver.status === 429 && !!thumbOver.headers.get('retry-after') && fileThere.status === 302,
      `${thumbOver.status} ${thumbOver.headers.get('retry-after')}, file ${fileThere.status}`,
    );
    const outside = await raw(visitor, `/api/attachments/${png.id}`);
    check("  a file the conversation does not name: no link, it is not the visitor's", outside.status === 401 && !outside.headers.get('location'), said(outside));
    await ann.session.call('DELETE', '/api/chats/c-dl-shared/share');
    const afterUnshare = await raw(visitor, `/api/attachments/${sent.id}`);
    check('  a conversation no longer shared: no link handed out', [401, 404].includes(afterUnshare.status) && !afterUnshare.headers.get('location'), said(afterUnshare));
  } catch (err) {
    check('this section ran to its end', false, String(err?.stack || err).split('\n').slice(0, 3).join(' | '));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    blobs.__testing.reset();
    await fake.close();
  }
}

section('the final review of storage: a storage failure says so, a long text is shown in part, and what needs no bytes reads none');
{
  const blobs = await import('../server/blobs/index.js');
  const { startFakeR2 } = await import('./helpers/fakeR2.mjs');
  const { hashPassword } = await import('../server/crypto.js');
  const { saveUpload, saveGenerated, __testing: reads } = await import('../server/attachments.js');
  const { writeZip } = await import('../server/office/zip.js');
  const crypto = await import('node:crypto');
  const SETTINGS = { R2_ACCOUNT_ID: 'testaccount', R2_ACCESS_KEY_ID: 'test-access-key', R2_SECRET_ACCESS_KEY: 'test-secret-key', R2_BUCKET: 'test-bucket' };
  const MB = 1024 * 1024;
  const WORDING = 'File storage cannot be reached right now. Try again in a moment.';
  const WORDING_VI = 'Không truy cập được kho tệp lúc này. Hãy thử lại sau ít phút.';
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const b64 = (text) => Buffer.from(text).toString('base64');
  const fake = await startFakeR2({ bucket: SETTINGS.R2_BUCKET, accessKeyId: SETTINGS.R2_ACCESS_KEY_ID, secretAccessKey: SETTINGS.R2_SECRET_ACCESS_KEY });
  const saved = Object.fromEntries(Object.keys(SETTINGS).map((k) => [k, process.env[k]]));
  Object.assign(process.env, SETTINGS);
  blobs.__testing.useEndpoint(fake.url);
  let accounts = 0;
  const account = async (id) => {
    const email = `${id}@example.com`;
    const password = `${id}-long-enough-password`;
    await store.createUser({ id, email, name: id, passwordHash: await hashPassword(password), role: 'user' });
    const session = jar();
    accounts += 1;
    await session.call('POST', '/api/login', { email, password }, { headers: { 'x-real-ip': `10.73.0.${accounts}` } });
    return { id, session };
  };
  const raw = (who, url, headers = {}) => fetch(`${base}${url}`, { redirect: 'manual', headers: { ...(who?.session?.value ? { Cookie: who.session.value } : {}), ...headers } });
  // A Word document with `pictures.length` pictures, shaped the way Word shapes one (test/attachments.test.mjs).
  const part = (text) => Buffer.from(text, 'utf8');
  const docxWith = (pictures) =>
    writeZip([
      { name: '[Content_Types].xml', data: part('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>') },
      { name: '_rels/.rels', data: part('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>') },
      {
        name: 'word/document.xml',
        data: part(
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body><w:p><w:r><w:t>A report with pictures</w:t></w:r></w:p>${pictures
            .map((_, i) => `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="${i + 1}" name="Figure ${i + 1}" descr="Figure ${i + 1}"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId${i + 5}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`)
            .join('')}</w:body></w:document>`,
        ),
      },
      { name: 'word/_rels/document.xml.rels', data: part(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${pictures.map((_, i) => `<Relationship Id="rId${i + 5}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i + 1}.png"/>`).join('')}</Relationships>`) },
      ...pictures.map((picture, i) => ({ name: `word/media/image${i + 1}.png`, data: picture })),
    ]);

  try {
    const amy = await account('u-fr-amy');
    const bo = await account('u-fr-bo');

    // ── I-6: a storage failure outside the routes that catch one ──
    const notes = await saveUpload(amy.id, { name: 'notes.txt', mime: 'text/plain', data: b64('words kept in storage') });
    fake.failNext('GET', 503);
    const failed = await amy.session.call('GET', `/api/attachments/${notes.id}/preview`);
    check('a storage failure in a route that does not catch one (the preview): 503 and the storage sentence, never a 500', failed.status === 503 && failed.json?.error === WORDING, `${failed.status} ${JSON.stringify(failed.json)}`);
    fake.failNext('GET', 503);
    const failedVi = await amy.session.call('GET', `/api/attachments/${notes.id}/preview`, null, { headers: { 'x-language': 'vi' } });
    check('  in the reader\'s language', failedVi.status === 503 && failedVi.json?.error === WORDING_VI, `${failedVi.status} ${JSON.stringify(failedVi.json)}`);
    const fine = await amy.session.call('GET', `/api/attachments/${notes.id}/preview`);
    check('  and once storage answers, the preview is there', fine.status === 200 && fine.json?.preview?.text === 'words kept in storage', `${fine.status}`);

    // A message that is only a paste, sent while storage cannot be reached: the message is saved, so
    // it is reported saved, and the conversation is named by the file.
    await store.createChat(amy.id, { id: 'c-fr-paste', title: 'New chat', model: null });
    const paste = await saveUpload(amy.id, { name: 'pasted.txt', mime: 'text/plain', data: b64('A long paste that would have named the conversation.') });
    fake.failNext('GET', 503);
    const sent = await amy.session.call('POST', '/api/chats/c-fr-paste/messages', { text: '', attachments: [paste.id] });
    const named = (await store.getChat(amy.id, 'c-fr-paste'))?.title;
    check('a message that is only a paste, sent while storage is out of reach: saved and said to be saved, named by its file', sent.status === 201 && !!sent.json?.message?.id && /pasted/.test(String(named)), `${sent.status} ${JSON.stringify(sent.json).slice(0, 100)} "${named}"`);

    // ── I-2: a long text file ──
    const line = 'A line of a long log, with a "quote"\tand a tab.\n';
    const long = line.repeat(Math.ceil((6 * MB) / line.length));
    const log = await saveUpload(amy.id, { name: 'long.log.txt', mime: 'text/plain', data: b64(long) });
    const shown = await raw(amy, `/api/attachments/${log.id}/preview`);
    const shownText = await shown.text();
    const shownJson = JSON.parse(shownText);
    check(
      'a 6 MB text file: its preview is the first megabyte, said to be cut, and the answer is far under 4.5 MB',
      shown.status === 200 && shownJson.preview?.truncated === true && shownJson.preview.text.length <= MB && long.startsWith(shownJson.preview.text) && Buffer.byteLength(shownText) < 3.5 * MB,
      `${shown.status} ${Buffer.byteLength(shownText)} bytes, truncated ${shownJson.preview?.truncated}`,
    );

    // ── I-3: pictures out of a document ──
    const pictures = [0, 1, 2].map((n) => Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.from([n])]));
    const docx = docxWith(pictures);
    const report = await saveUpload(amy.id, { name: 'report.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: docx.toString('base64') });
    const tag = crypto.createHash('md5').update(docx).digest('hex');
    // A cold instance: nothing of the document held yet.
    reads.forgetReads();
    let gets = fake.gets;
    const burst = await Promise.all([0, 1, 2, 0, 1, 2].map((n) => raw(amy, `/api/attachments/${report.id}/media/${n}?v=${tag}`)));
    const burstBytes = await Promise.all(burst.map(async (res) => Buffer.from(await res.arrayBuffer())));
    check(
      "six of a document's pictures asked for at once: each the right picture, from one read of the document",
      burst.every((res) => res.status === 200) && burstBytes.every((bytes, i) => bytes.equals(pictures[[0, 1, 2, 0, 1, 2][i]])) && fake.gets - gets === 1,
      `${burst.map((res) => res.status).join(',')} ${fake.gets - gets} read(s)`,
    );
    gets = fake.gets;
    for (const n of [2, 1, 0]) await (await raw(amy, `/api/attachments/${report.id}/media/${n}?v=${tag}`)).arrayBuffer();
    check('  asked for again: from what is held, with no read at all', fake.gets === gets, `${fake.gets - gets} read(s)`);
    const theirs = await raw(bo, `/api/attachments/${report.id}/media/0?v=${tag}`);
    check("  another account asking for one: 404, and nothing read or handed over", theirs.status === 404 && fake.gets === gets && !Buffer.from(await theirs.arrayBuffer()).equals(pictures[0]), `${theirs.status} ${fake.gets - gets} read(s)`);
    const missing = await raw(amy, `/api/attachments/${report.id}/media/9?v=${tag}`);
    check('  a picture the document does not have: 404', missing.status === 404, String(missing.status));

    // ── M-2: what needs only the row reads no bytes ──
    const page = await saveGenerated(amy.id, { name: 'quiz.html', mime: 'text/html', data: b64('<p>a quiz</p>') });
    gets = fake.gets;
    const put = await amy.session.call('PUT', `/api/attachments/${page.id}/storage`, { key: 'score', value: 3 });
    const got = await amy.session.call('GET', `/api/attachments/${page.id}/storage?key=score`);
    const listed = await amy.session.call('GET', `/api/attachments/${page.id}/storage`);
    const cleared = await amy.session.call('DELETE', `/api/attachments/${page.id}/storage?key=score`);
    check(
      "an artifact's storage, read, written and cleared, reads none of the artifact's bytes",
      put.status === 200 && got.json?.value === 3 && listed.json?.values?.score === 3 && cleared.status === 200 && fake.gets === gets,
      `${put.status} ${JSON.stringify(got.json)} ${cleared.status} ${fake.gets - gets} read(s)`,
    );
    const elsewhere = await bo.session.call('GET', `/api/attachments/${page.id}/storage`);
    check("  and another account's is 404", elsewhere.status === 404, String(elsewhere.status));
    gets = fake.gets;
    const before = await amy.session.call('GET', `/api/attachments/${page.id}/share`);
    const shared = await amy.session.call('POST', `/api/attachments/${page.id}/share`);
    const after = await amy.session.call('GET', `/api/attachments/${page.id}/share`);
    check('a share link, asked about and made, reads none of the bytes', before.json?.shared === false && shared.json?.shared === true && after.json?.path === shared.json?.path && fake.gets === gets, `${JSON.stringify(shared.json)} ${fake.gets - gets} read(s)`);
    const sound = await saveUpload(amy.id, { name: 'clip.mp3', mime: 'audio/mpeg', data: b64('not really sound') });
    const photo = await saveUpload(amy.id, { name: 'photo.png', mime: 'image/png', data: PNG });
    gets = fake.gets;
    const heard = await amy.session.call('GET', `/api/attachments/${sound.id}/preview`);
    const seen = await amy.session.call('GET', `/api/attachments/${photo.id}/preview`);
    const versions = await amy.session.call('GET', `/api/attachments/${page.id}/versions`);
    check(
      'the preview of a recording or a picture, and the list of a file\'s drafts, read none of the bytes',
      heard.json?.preview?.kind === 'audio' && seen.json?.preview?.kind === 'image' && heard.json?.file?.version > 0 && versions.json?.current === 1 && fake.gets === gets,
      `${JSON.stringify(heard.json?.preview)} ${JSON.stringify(seen.json?.preview)} ${versions.status} ${fake.gets - gets} read(s)`,
    );
  } catch (err) {
    check('this section ran to its end', false, String(err?.stack || err).split('\n').slice(0, 3).join(' | '));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    blobs.__testing.reset();
    await fake.close();
  }
}

// ── signing out ─────────────────────────────────────────────────────
section('a remembered sign-in renews itself, at most once a day; nothing else does (owner, 2026-12-01: "Tự gia hạn")');
{
  const { __testing: signing } = await import('../server/auth.js');
  const DAY = 86_400;
  const MONTH = 30 * DAY;
  const now = () => Math.floor(Date.now() / 1000);
  const payloadOf = (pair) => JSON.parse(Buffer.from(String(pair).split('=')[1].split('.')[0], 'base64url').toString('utf8'));
  const cookieOf = (payload) => `${signing.COOKIE}=${signing.sign(payload)}`;
  const lines = (res) => res.headers.getSetCookie?.() || [];
  const sessionLine = (res) => lines(res).find((line) => line.startsWith(`${signing.COOKIE}=`) && !line.startsWith(`${signing.COOKIE}=;`));
  const deviceLine = (res) => lines(res).find((line) => line.startsWith('eph_known='));
  const visit = (cookie) => fetch(`${base}/api/bootstrap`, { headers: { Cookie: cookie } });

  // Its own addresses: the throttling section above has spent this machine's sign-in ceiling.
  let address = 0;
  const from = () => ({ headers: { 'x-real-ip': `203.0.113.${(address += 1) + 100}` } });
  const { hashPassword } = await import('../server/crypto.js');
  const slider = await store.createUser({ id: 'u-http-slider', email: 'slider@example.com', name: 'Slider', passwordHash: await hashPassword('a-long-enough-password'), role: 'user' });
  await store.markEmailVerified(slider.id);
  const remembered = jar();
  await remembered.call('POST', '/api/login', { email: 'slider@example.com', password: 'a-long-enough-password' }, from());
  const given = payloadOf(remembered.value);
  check('a remembered sign-in gives a cookie of 30 days, with its row', given.rem === 1 && !!given.sid && Math.abs(given.exp - (now() + MONTH)) < 60, JSON.stringify(given));

  const fresh = await visit(remembered.value);
  check('a session issued a moment ago gets no new cookie', fresh.status === 200 && !sessionLine(fresh) && !deviceLine(fresh), lines(fresh).join(' | ').slice(0, 160));

  const twoDaysOld = cookieOf({ ...given, exp: now() + MONTH - 2 * DAY });
  // Its row as it was two days on, too.
  await store.rawQuery("UPDATE sessions SET expires_at = NOW() + INTERVAL '28 days' WHERE id = $1", [given.sid]);
  const renewed = await visit(twoDaysOld);
  const next = sessionLine(renewed) ? payloadOf(sessionLine(renewed).split(';')[0]) : null;
  check('a remembered session two days old is renewed: the same sign-in, 30 days from now', renewed.status === 200 && next?.sid === given.sid && next?.epoch === given.epoch && next?.rem === 1 && Math.abs(next.exp - (now() + MONTH)) < 60 && /Max-Age=2592000\b/.test(sessionLine(renewed)), lines(renewed).join(' | ').slice(0, 200));
  const row = (await store.rawQuery('SELECT expires_at FROM sessions WHERE id = $1', [given.sid]))[0];
  check('  its row runs as long, so the sweep never removes a row whose cookie still works', Math.abs(new Date(row?.expires_at).getTime() / 1000 - (now() + MONTH)) < 60, String(row?.expires_at));
  check('  and the device note is renewed for a year, naming this account', /Max-Age=31536000\b/.test(deviceLine(renewed) || ''), deviceLine(renewed) || 'none');
  const again = await visit((sessionLine(renewed) || twoDaysOld).split(';')[0]);
  check('  the renewed cookie works, and is not renewed again the same day', again.status === 200 && !sessionLine(again));

  const once = jar();
  await once.call('POST', '/api/login', { email: 'slider@example.com', password: 'a-long-enough-password', remember: false }, from());
  const unremembered = payloadOf(once.value);
  const oldUnremembered = await visit(cookieOf({ ...unremembered, exp: now() + MONTH - 2 * DAY }));
  check('a sign-in not remembered never slides: it still ends with the browser', unremembered.rem === 0 && oldUnremembered.status === 200 && !sessionLine(oldUnremembered) && !deviceLine(oldUnremembered), lines(oldUnremembered).join(' | ').slice(0, 160));

  // A guest's cookie stays seven days: the time its conversations are kept.
  process.env.TURNSTILE_SITE_KEY = 'site-placeholder';
  process.env.TURNSTILE_SECRET_KEY = 'secret-placeholder';
  const guest = await store.createGuest({ id: 'u-http-slide-guest' });
  await store.createSession({ id: 'sid-http-slide-guest', userId: guest.id, epoch: 1, expiresAt: new Date((now() + 7 * DAY) * 1000).toISOString() });
  const guestVisit = await visit(cookieOf({ uid: guest.id, epoch: 1, exp: now() + 5 * DAY, rem: 1, sid: 'sid-http-slide-guest' }));
  delete process.env.TURNSTILE_SITE_KEY;
  delete process.env.TURNSTILE_SECRET_KEY;
  check('a guest never slides', guestVisit.status === 200 && !sessionLine(guestVisit) && !deviceLine(guestVisit), `${guestVisit.status} ${lines(guestVisit).join(' | ').slice(0, 120)}`);

  // Refused sessions are refused, and nothing is renewed for them.
  const other = jar();
  await other.call('POST', '/api/login', { email: 'slider@example.com', password: 'a-long-enough-password' }, from());
  const otherPayload = payloadOf(other.value);
  await store.revokeSession(otherPayload.uid, otherPayload.sid);
  const revoked = await visit(cookieOf({ ...otherPayload, exp: now() + MONTH - 2 * DAY }));
  const oldEpoch = await visit(cookieOf({ ...given, epoch: given.epoch + 1, exp: now() + MONTH - 2 * DAY }));
  check('a revoked session, or one on another epoch, is refused and never renewed', revoked.status === 401 && oldEpoch.status === 401 && !sessionLine(revoked) && !sessionLine(oldEpoch), `${revoked.status} ${oldEpoch.status}`);

  // A renewed session still ends when the password changes somewhere else.
  const renewedCookie = (sessionLine(renewed) || twoDaysOld).split(';')[0];
  const elsewhere = jar();
  await elsewhere.call('POST', '/api/login', { email: 'slider@example.com', password: 'a-long-enough-password' }, from());
  const changed = await elsewhere.call('POST', '/api/account/password', { current: 'a-long-enough-password', next: 'a-different-long-password' });
  const after = await visit(renewedCookie);
  check('a password change still ends the other sessions, a renewed one included', changed.status === 200 && after.status === 401 && !sessionLine(after), `${changed.status} ${after.status}`);
}

section('signing out');
{
  const out = await alice.call('POST', '/api/logout');
  check('logout succeeds', out.status === 200);
  const after = await alice.call('GET', '/api/bootstrap');
  check('and the session is gone', after.status === 401, `got ${after.status}`);
}

section("a body the parser refuses is the request's fault, not the server's (CODE-078)");
{
  const broken = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email": "a@b.c",' });
  const said = await broken.json().catch(() => ({}));
  check('JSON that does not parse is a 400 that says so, not a 500 that says try again', broken.status === 400 && said.error === 'That request could not be read.', `${broken.status} ${said.error}`);
}

// Security review of 1.33.3 (2026-11-19): /api/login answered a database failure with its own code —
// "57P01", "ECONNREFUSED" — which told anybody the server runs Postgres and how it failed. A route
// passes on only the codes its page acts on (clientCode in server/util/clientError.js).
section("a database's own error code never reaches the browser");
{
  const { SERVER_TROUBLE } = await import('../server/util/clientError.js');
  const failures = [
    ['a Postgres shutdown', () => Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01', severity: 'FATAL' })],
    ['a refused connection', () => Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED', errno: -111, syscall: 'connect' })],
  ];
  // The sections above spent this address's sign-in attempts; the limiter is not what is tested here.
  const saved = { byEmail: store.getUserByEmail, count: store.countUsers, limit: store.hitRateLimit };
  store.hitRateLimit = async () => ({ allowed: true, retryAfterMs: 0 });
  for (const [what, failure] of failures) {
    store.getUserByEmail = async () => {
      throw failure();
    };
    store.countUsers = async () => {
      throw failure();
    };
    try {
      for (const [route, body] of [
        ['/api/login', { email: 'nobody-db@example.com', password: 'whatever-it-is' }],
        ['/api/register', { email: 'new-db@example.com', password: 'a long enough password', name: 'N', agree: true }],
      ]) {
        const res = await fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const raw = await res.text();
        const said = JSON.parse(raw || '{}');
        check(`${route}, ${what}: no code of the database's in the answer`, said.code === undefined && !/57P01|ECONNREFUSED|5432|10\.0\.0\.5|postgres/i.test(raw), raw.slice(0, 160));
        check(`${route}, ${what}:   and the person reads the plain sentence`, said.error === SERVER_TROUBLE, said.error);
      }
    } finally {
      store.getUserByEmail = saved.byEmail;
      store.countUsers = saved.count;
    }
  }
  store.hitRateLimit = saved.limit;
  // The codes the page acts on still arrive: a second factor asked for is a step, not a failure.
  const { clientCode } = await import('../server/util/clientError.js');
  const LOGIN = ['totp_required', 'email_unconfirmed', 'rate_limited'];
  check('a code the page acts on passes', clientCode({ code: 'totp_required' }, LOGIN) === 'totp_required' && clientCode({ code: 'rate_limited' }, LOGIN) === 'rate_limited');
  check('  one it does not, or one that is not a string, does not', clientCode({ code: '57P01' }, LOGIN) === undefined && clientCode({ code: 'ECONNREFUSED' }, LOGIN) === undefined && clientCode({ code: 401 }, LOGIN) === undefined && clientCode(null, LOGIN) === undefined);
}

// Task 5b (owner, 2026-11-30): the deployment's model keys are for guests, administrators and paid plans. What the boot data
// says is this account's, not the deployment's; the owner making or removing an administrator is heard on the next request;
// and the notice that says so is said once, to the accounts it is about.
section('the shared model keys: the boot data says whether this account may spend them, and a role change is heard at once');
{
  const had = { router: process.env.OPENROUTER_API_KEY, checks: process.env.KEY_CHECKS };
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-http-shared-5b-placeholder';
  process.env.KEY_CHECKS = 'off';
  try {
    const plain = jar();
    await plain.call('POST', '/api/register', { email: 'shared-5b@example.com', password: 'a-long-enough-password' }, { headers: { 'x-real-ip': '10.90.0.5' } });
    const plainRow = await store.getUserByEmail('shared-5b@example.com');
    const before = await plain.call('GET', '/api/bootstrap');
    const said = (boot) => JSON.stringify({ may: boot.json?.sharedModelKeys, notice: boot.json?.sharedKeyNotice, openrouter: boot.json?.providers?.openrouter && { configured: boot.json.providers.openrouter.configured, shared: boot.json.providers.openrouter.shared, spare: boot.json.providers.openrouter.spare }, suggestion: boot.json?.suggestion?.id ?? null });
    check(
      'an ordinary account: the boot data says it may not spend them, nothing is shared or configured, nothing is suggested',
      plainRow?.role === 'user' && before.json?.sharedModelKeys === false && before.json?.providers?.openrouter?.shared === false && before.json?.providers?.openrouter?.configured === false && before.json?.providers?.openrouter?.spare === 0 && before.json?.suggestion === null,
      said(before),
    );
    check('  and the notice is due: no model key of its own, never answered', before.json?.sharedKeyNotice === true && before.json?.prefs?.sharedKeyNoticeSeen === false, said(before));
    // Fix round 1 (review Minor 2): what the boot data says of this account is one answer, the kept one, wherever it is said.
    // A role changed where this instance does not hear it (another instance, a script) is heard by all of it together.
    const { forgetSharedModelRule } = await import('../server/sharedModelKeys.js');
    await store.setUserRole(plainRow.id, 'admin');
    const unheard = await plain.call('GET', '/api/bootstrap');
    check(
      'a role changed elsewhere: the boot data says one thing of this account, in every field, until it is heard',
      unheard.json?.sharedModelKeys === unheard.json?.providers?.openrouter?.shared && unheard.json?.sharedKeyNotice === !unheard.json?.sharedModelKeys,
      said(unheard),
    );
    forgetSharedModelRule(plainRow.id);
    const heard = await plain.call('GET', '/api/bootstrap');
    check('  and heard, all of it at once', heard.json?.sharedModelKeys === true && heard.json?.providers?.openrouter?.shared === true && heard.json?.sharedKeyNotice === false, said(heard));
    await store.setUserRole(plainRow.id, 'user');
    forgetSharedModelRule(plainRow.id);
    // The owner signed out above ("signing out"): signed in again here, on a browser of its own.
    const ownerJar = jar();
    const signedIn = await ownerJar.call('POST', '/api/login', { email: 'alice@example.com', password: 'an-entirely-different-password' }, { headers: { 'x-real-ip': '10.90.0.7' } });
    check('the owner signs in again', signedIn.status === 200 && (await store.getUserByEmail('alice@example.com'))?.is_owner === true, String(signedIn.status));
    const owner = await ownerJar.call('GET', '/api/bootstrap');
    // The owner holds an OpenRouter key of its own from an earlier section, so the shared one is the spare behind it.
    check('the owner: may, has the shared key behind its own as a spare, and is not told', owner.json?.sharedModelKeys === true && owner.json?.providers?.openrouter?.configured === true && (owner.json?.providers?.openrouter?.own ? owner.json.providers.openrouter.spare === (owner.json.providers.openrouter.keys?.length || 0) : owner.json?.providers?.openrouter?.shared === true) && owner.json?.sharedKeyNotice === false, said(owner));

    // Made an administrator by the owner's page: the very next request, not half a minute on (app.js forgets the answer).
    check('made an administrator by the owner', (await ownerJar.call('PUT', `/api/admin/admins/${plainRow.id}`, { permissions: ['feedback'] })).status === 200);
    const promoted = await plain.call('GET', '/api/bootstrap');
    check('  the next request rides the shared key, and the notice is not said', promoted.json?.sharedModelKeys === true && promoted.json?.providers?.openrouter?.shared === true && promoted.json?.sharedKeyNotice === false, said(promoted));
    check('no longer one', (await ownerJar.call('DELETE', `/api/admin/admins/${plainRow.id}`)).status === 200);
    const demoted = await plain.call('GET', '/api/bootstrap');
    check('  the next request does not, and the notice is due again', demoted.json?.sharedModelKeys === false && demoted.json?.providers?.openrouter?.shared === false && demoted.json?.sharedKeyNotice === true, said(demoted));

    // Closed or answered: kept on the account, through the prefs route as the page saves it, and not said again.
    const saved = await plain.call('PUT', '/api/prefs', { sharedKeyNoticeSeen: true });
    const after = await plain.call('GET', '/api/bootstrap');
    check('closed or answered, it is kept on the account and not said again', saved.status === 200 && after.json?.prefs?.sharedKeyNoticeSeen === true && after.json?.sharedKeyNotice === false, said(after));

    // An account that holds a model key of its own is not told; nor is one signed up after it with a key already kept.
    const keyed = jar();
    await keyed.call('POST', '/api/register', { email: 'shared-5b-keyed@example.com', password: 'a-long-enough-password' }, { headers: { 'x-real-ip': '10.90.0.6' } });
    const fresh = await keyed.call('GET', '/api/bootstrap');
    check('a new ordinary account with no key is told', fresh.json?.sharedKeyNotice === true, said(fresh));
    await keyed.call('PUT', '/api/providers/orcarouter/key', { apiKey: 'sk-orca-http-own-5b-placeholder' });
    const withKey = await keyed.call('GET', '/api/bootstrap');
    check('  and once it holds a model key of its own, it is not', withKey.json?.sharedKeyNotice === false && withKey.json?.providers?.orcarouter?.own === true && withKey.json?.providers?.openrouter?.shared === false, said(withKey));

    // Fix round 2 (review 2): Compact now for that account (an OrcaRouter key, no OpenRouter key it may spend), on a long
    // conversation, with every provider stood in for at fetch. Nothing is asked of OpenRouter, whose router it cannot run.
    {
      const keyedRow = await store.getUserByEmail('shared-5b-keyed@example.com');
      const rec = await import('../server/recommend.js');
      const recBefore = await rec.getRecommended();
      const BESIDE = 'orcarouter/lab/http-beside-free';
      await store.upsertModels([{ id: BESIDE, provider: 'orcarouter', model: 'lab/http-beside-free', family: 'lab', label: 'Beside Free', context: 64_000, maxOutput: 4_000, priceIn: 0, priceOut: 0, isFree: true, vision: false }]);
      await rec.setRecommended({ free: BESIDE, freeSecond: null, paid: null });
      const realFetch = globalThis.fetch;
      const outside = [];
      globalThis.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.startsWith(base)) return realFetch(input, init);
        outside.push(url);
        return new Response(JSON.stringify({ error: { message: 'No network in this check.' } }), { status: 404, headers: { 'content-type': 'application/json' } });
      };
      const heavy = async (extra = {}) => {
        const chatId = `c-5b-compact-${Math.random().toString(36).slice(2, 8)}`;
        await store.createChat(keyedRow.id, { id: chatId, title: 'Long', ...extra });
        for (let i = 0; i < 12; i += 1) await store.appendMessage(keyedRow.id, chatId, { id: `${chatId}-${i}`, role: i % 2 ? 'assistant' : 'user', text: 'x'.repeat(40_000), ...(i === 11 ? { usage: { input: 60_000, output: 5 } } : {}) });
        return chatId;
      };
      const compactNow = async (chatId) => {
        const res = await fetch(`${base}/api/chats/${chatId}/compact`, { method: 'POST', headers: { Cookie: keyed.value } });
        return { status: res.status, text: (await res.text()).slice(0, 300) };
      };
      try {
        await keyed.call('PUT', '/api/prefs', { defaultModel: 'orcarouter/lab/http-pruned' });
        outside.length = 0;
        const pruned = await compactNow(await heavy());
        check(
          'Compact now on a model pruned from the library: folded on the model the turn gives way to, nothing asked of OpenRouter',
          outside.some((url) => url.startsWith('https://api.orcarouter.ai/')) && !outside.some((url) => url.includes('openrouter.ai')),
          JSON.stringify([pruned.status, outside.map((url) => new URL(url).host), pruned.text.slice(0, 160)]),
        );
        // An incognito conversation never gives way (PRV-022), and Compact now in one does not either (review 2, a).
        await keyed.call('PUT', '/api/prefs', { defaultModel: 'auto' });
        outside.length = 0;
        const hidden = await compactNow(await heavy({ incognito: true }));
        check(
          'Compact now in an incognito conversation, on Auto it cannot run: it does not give way, nothing is asked of anyone, and what Auto needs is said',
          outside.length === 0 && hidden.status === 400 && /needs an OpenRouter key/.test(hidden.text),
          JSON.stringify([hidden.status, outside.map((url) => new URL(url).host), hidden.text.slice(0, 160)]),
        );
      } finally {
        globalThis.fetch = realFetch;
        await rec.setRecommended(recBefore);
        await keyed.call('PUT', '/api/prefs', { defaultModel: 'auto' });
      }
    }

    // Fix round 1 (review Minor 1; controller ruling): the notice explains a loss, so a deployment that shares no model key
    // tells nobody. Its key step says, to everyone, that nothing answers until a key is added: the guide's "no shared" line.
    const { deploymentHasSharedModelKey } = await import('../server/settings.js');
    delete process.env.OPENROUTER_API_KEY;
    const lone = jar();
    await lone.call('POST', '/api/register', { email: 'shared-5b-none@example.com', password: 'a-long-enough-password' }, { headers: { 'x-real-ip': '10.90.0.8' } });
    const noShared = await lone.call('GET', '/api/bootstrap');
    check('a deployment that shares no model key: an ordinary account with no key is not told', deploymentHasSharedModelKey?.() === false && noShared.json?.sharedKeyNotice === false && noShared.json?.sharedModelKeys === false, said(noShared));
    const ownerNone = await ownerJar.call('GET', '/api/bootstrap');
    check('  and nothing is shared with anyone, an administrator included, so the key step says nothing answers without a key', Object.values(ownerNone.json?.providers || {}).every((one) => one.shared === false) && ownerNone.json?.sharedKeyNotice === false, said(ownerNone));
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-http-shared-5b-placeholder';
    check('  with one, the helper says so', deploymentHasSharedModelKey?.() === true);
  } finally {
    for (const [name, value] of [['OPENROUTER_API_KEY', had.router], ['KEY_CHECKS', had.checks]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

// Last, because it takes the owner's account away from every section above.
section('a deployment keeps an owner when its owner leaves');
{
  const alicesId = (await store.getUserByEmail('alice@example.com')).id;
  const bobsId = (await store.getUserByEmail('bob@example.com')).id;
  await store.setAdminPermissions(bobsId, ['models']);
  const later = await store.createUser({ id: 'u-owner-later', email: 'owner-later@example.com', name: 'L', passwordHash: 'x', role: 'admin' });
  await store.deleteUser(alicesId);
  const owners = (await store.listUsers()).filter((u) => u.is_owner);
  check('the longest-serving administrator becomes the owner', owners.length === 1 && owners[0].id === bobsId, owners.map((u) => u.email).join());
  check('  holding everything, with no list', owners[0].admin_permissions == null);
  check('  and the next one is still an ordinary administrator', (await store.getUserById(later.id)).is_owner === false);
}

server.close();
await new Promise((r) => server.once('close', r));
removeTemp(process.env.DATA_DIR);

console.log(
  failures === 0
    ? '\n[32mAll HTTP checks passed.[0m\n'
    : `\n[31m${failures} check(s) failed.[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);

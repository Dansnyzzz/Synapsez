/**
 * Guests in the browser (1.36.0, Task 8), in a real Chrome: a visitor lands in the chat, agrees by sending, passes the
 * check that it is a person, and its one message is answered; then the composer becomes "Sign up free to continue", a
 * blocked feature says "Sign up free", and signing up keeps the conversation. With guest mode off, the sign-in page is
 * what it always was. Remember me (owner, 2026-12-01) is proven here too, each case at 390 px and on a desktop, because
 * its device note now also decides who may be a guest.
 *
 * Nothing leaves this machine. The page's Turnstile script is answered by a stand-in served in its place (the browser
 * asks challenges.cloudflare.com, as the page's policy must allow, and the suite answers before anything goes out); the
 * server's check is answered by its test seam (server/turnstile.js), which reads the action the page's widget was drawn
 * for. Every other request to another address is refused and counted. The model is a stand-in at `fetch`.
 *
 *   node test/ui-guest.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTemp } from './lib/tmp.mjs';
import { fakeOpenAI } from './helpers/fakeOpenAI.mjs';

process.env.ENCRYPTION_KEY ||= 'ui-guest-test-encryption-key';
process.env.SESSION_SECRET ||= 'ui-guest-test-session-secret';
process.env.KEY_CHECKS = 'off';
process.env.DATA_DIR = path.join(os.tmpdir(), 'ai-remote-ui-guest-test');
for (const name of [
  'DATABASE_URL', 'POSTGRES_URL', 'VERCEL', 'PUBLIC_URL', 'GUEST_MODE', 'FREE_TIER_ONLY', 'BILLING_MODE', 'ALLOW_SIGNUP',
  'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ORCAROUTER_API_KEY', 'RUNCRATE_API_KEY', 'COARENA_API_KEY',
  'RESEND_API_KEY', 'SMTP_HOST', 'GMAIL_USER',
]) delete process.env[name];
// Placeholders shaped like Turnstile's keys: nothing here is a real key, and nothing is sent to Cloudflare.
const SITE_KEY = '0x4AAAAAAAui-guest-site';
process.env.TURNSTILE_SITE_KEY = SITE_KEY;
process.env.TURNSTILE_SECRET_KEY = '0x4AAAAAAAui-guest-secret';
// Large, so the all-guests share is out of the way until its own section.
process.env.FREE_MODEL_DAILY = '100000';
// The deployment's shared OpenRouter key: what a guest's turn rides.
process.env.OPENROUTER_API_KEY = 'sk-or-v1-ui-guest-shared-placeholder';
// A sign-up confirms its address with a code (remember me, case 3); the console mail backend prints it.
process.env.EMAIL_CONFIRMATION = 'on';
removeTemp(process.env.DATA_DIR);
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });

// The console mail backend's lines are kept for the codes in them, and not printed.
const realLog = console.log;
const mail = [];
let mailing = false;
console.log = (...args) => {
  const line = args.map(String).join(' ');
  if (/──────── email/.test(line)) mailing = true;
  if (mailing) {
    mail.push(line);
    if (/^─+\s*$/.test(line.trim()) && !/email/.test(line)) mailing = false;
    return;
  }
  realLog(...args);
};
console.info = () => {};
const codeFor = (address) => {
  const at = mail.map((line, i) => (line.includes(address) ? i : -1)).filter((i) => i >= 0).at(-1);
  return at == null ? null : /\b(\d{6})\b/.exec(mail.slice(at, at + 40).join('\n'))?.[1] || null;
};

// The model, and anything else the server asks of the network: answered here, and Cloudflare never.
const realFetch = globalThis.fetch;
const openrouter = fakeOpenAI({ base: 'https://openrouter.ai/api/v1', turns: [{ text: 'Hello from the guest stand-in.' }] });
const serverToCloudflare = [];
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(url)) return realFetch(input, init);
  if (/cloudflare\.com/i.test(url)) {
    serverToCloudflare.push(url);
    return new Response('{"success":false}', { status: 500, headers: { 'content-type': 'application/json' } });
  }
  if (url.startsWith(`${openrouter.base}/`)) return openrouter.handle(url, init);
  return new Response(JSON.stringify({ error: { message: 'Nothing here in this suite.' } }), { status: 404, headers: { 'content-type': 'application/json' } });
};

const { initStore } = await import('../server/store/index.js');
const store = await initStore();
const { createApp } = await import('../server/app.js');
const { hashPassword } = await import('../server/crypto.js');
const { setPrefs } = await import('../server/settings.js');
const { LEGAL } = await import('../server/legal.js');
const turnstile = await import('../server/turnstile.js');

// The server's check, in Cloudflare's place: a token the stand-in widget made says the site key and the action it was
// drawn for, and the answer says them back, on this host, as siteverify would.
const verified = [];
turnstile.__testing.standIn(async (token) => {
  const match = /^stand-in\.(.+)$/.exec(String(token));
  let drawn = null;
  try {
    drawn = match ? JSON.parse(Buffer.from(match[1], 'base64').toString('utf8')) : null;
  } catch {
    drawn = null;
  }
  verified.push(drawn);
  return { success: drawn?.sitekey === SITE_KEY, action: drawn?.action ?? '', hostname: '127.0.0.1' };
});

const PORT = 5243; // one port a suite: 5241 is test/chat-limit.test.mjs's, 5246 test/ui-billing.test.mjs's
const ORIGIN = `http://127.0.0.1:${PORT}`;
const server = createApp().listen(PORT);
await new Promise((r) => server.once('listening', r));

const { chromium } = await import('playwright-core');
let browser;
for (const options of [{ channel: 'chrome' }, { channel: 'msedge' }, {}]) {
  try {
    browser = await chromium.launch({ ...options, headless: true });
    break;
  } catch {
    /* try the next one */
  }
}
if (!browser) {
  realLog('\n  Skipped: no Chrome, Edge or bundled Chromium to drive.\n');
  server.close();
  process.exit(process.env.CI ? 1 : 0);
}

let failures = 0;
let passed = 0;
const section = (name) => realLog(`\n\x1b[1m${name}\x1b[0m`);
const check = (label, ok, detail = '') => {
  if (ok) passed += 1;
  else failures += 1;
  realLog(`  ${ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
};
// One part of the suite: a throw inside it is a failure of that part, and the rest still run.
async function part(name, body) {
  section(name);
  try {
    await body();
  } catch (err) {
    // Where in this file it stopped, beside what stopped it.
    const line = /ui-guest\.test\.mjs:(\d+)/.exec(String(err?.stack || ''))?.[1];
    check(`${name.slice(0, 70)}…: ran to its end`, false, `${String(err?.message || err).split('\n')[0].slice(0, 240)}${line ? ` (line ${line})` : ''}`);
  }
}

// ── the people already here ─────────────────────────────────────────
const PASSWORD = 'a-long-enough-password';
// The first administrator is the owner (store `createUser`), so the deployment is claimed and a visitor is no first-run.
const owner = await store.createUser({ id: 'u-ui-guest-owner', email: 'owner@guest.test', name: 'Owner', username: 'guest.owner', passwordHash: await hashPassword(PASSWORD), role: 'admin' });
await store.markEmailVerified(owner.id);
await setPrefs(owner.id, { language: 'en', onboarded: true, guidePassed: true, qualityGate: false });
// A person who signs in for the remember-me cases.
const dana = await store.createUser({ id: 'u-ui-guest-dana', email: 'dana@guest.test', name: 'Dana', username: 'dana.guest', passwordHash: await hashPassword(PASSWORD), role: 'user' });
await store.markEmailVerified(dana.id);
await setPrefs(dana.id, { language: 'en', onboarded: true, guidePassed: true, qualityGate: false });
// An account already holding its twenty conversations: a guest signing in to it carries nothing over.
const full = await store.createUser({ id: 'u-ui-guest-full', email: 'full@guest.test', name: 'Full', username: 'full.guest', passwordHash: await hashPassword(PASSWORD), role: 'user' });
await store.markEmailVerified(full.id);
await setPrefs(full.id, { language: 'vi', onboarded: true, guidePassed: true, qualityGate: false });
for (let i = 0; i < 20; i += 1) {
  await store.createChat(full.id, { id: `c-ui-full-${i}`, title: `Full ${i}`, model: 'auto' });
  await store.appendMessage(full.id, `c-ui-full-${i}`, { id: `m-ui-full-${i}`, role: 'user', content: [{ type: 'text', text: `Kept ${i}` }] });
}

// The library a guest's picker reads: a free model, a paid one, one at CoArena, and Google's free tier beside its Pro.
await store.setSetting('model_library_shape', 2);
const now = new Date().toISOString();
await store.upsertModels([
  { id: 'openrouter/vendor/free-one:free', provider: 'openrouter', model: 'vendor/free-one:free', family: 'other', label: 'Free One', context: 100_000, priceIn: 0, priceOut: 0, isFree: true, vision: false, releasedAt: now },
  { id: 'openrouter/vendor/paid-one', provider: 'openrouter', model: 'vendor/paid-one', family: 'other', label: 'Paid One', context: 100_000, priceIn: 1, priceOut: 2, isFree: false, vision: false, releasedAt: now },
  { id: 'coarena/arena-free', provider: 'coarena', model: 'arena-free', family: 'other', label: 'Arena Free', context: 100_000, priceIn: 0, priceOut: 0, isFree: true, vision: false, releasedAt: now },
  { id: 'google/gemini-9-flash', provider: 'google', model: 'gemini-9-flash', family: 'google', label: 'Gemini 9 Flash', context: 1_000_000, priceIn: 0.1, priceOut: 0.4, isFree: false, vision: true, releasedAt: now },
  { id: 'google/gemini-9-pro', provider: 'google', model: 'gemini-9-pro', family: 'google', label: 'Gemini 9 Pro', context: 1_000_000, priceIn: 2, priceOut: 8, isFree: false, vision: true, releasedAt: now },
  // A provider with models, none of them free: its tab has nothing a guest may pick (fix round 1, minor 3).
  { id: 'runcrate/vendor/paid-only', provider: 'runcrate', model: 'vendor/paid-only', family: 'other', label: 'Paid Only', context: 100_000, priceIn: 1, priceOut: 2, isFree: false, vision: false, releasedAt: now },
]);

// ── the browser side ────────────────────────────────────────────────
const DESKTOP = { width: 1280, height: 860 };
const PHONE = { width: 390, height: 844 };
const SIZES = [['desktop', DESKTOP], ['390 px', PHONE]];

// Turnstile's script as this suite serves it: `render` records what it was asked and answers through the callback
// with a token saying the site key and the action, which the server's stand-in reads.
const STAND_IN = `(() => {
  const asked = (window.__turnstile = { renders: [], removed: 0 });
  let n = 0;
  window.turnstile = {
    render(where, options) {
      const host = typeof where === 'string' ? document.querySelector(where) : where;
      n += 1;
      asked.renders.push({ sitekey: options.sitekey, action: options.action, appearance: options.appearance || '', language: options.language || '', inside: host ? host.id || host.className : '' });
      const token = 'stand-in.' + btoa(JSON.stringify({ sitekey: options.sitekey, action: options.action || '' }));
      setTimeout(() => (window.__turnstileFails ? options['error-callback'] && options['error-callback']('stand-in') : options.callback && options.callback(token)), 80);
      return 'stand-in-' + n;
    },
    remove() { asked.removed += 1; },
    reset() {},
    execute() {},
    getResponse() { return undefined; },
    isExpired() { return false; },
    ready(fn) { fn(); },
  };
})();`;
const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js';

/**
 * A browser of its own: no cookies but those given, every request to another address refused and counted, Turnstile's
 * script answered by the stand-in, and every refusal from the API kept.
 *
 * @param {{ viewport?: { width: number, height: number }, locale?: string, storageState?: any }} [how]
 */
async function visit({ viewport = DESKTOP, locale = 'en-US', storageState } = {}) {
  const context = await browser.newContext({ viewport, locale, ...(storageState ? { storageState } : {}) });
  const outside = [];
  const scripts = [];
  await context.route((url) => !/^(127\.0\.0\.1|localhost)$/.test(url.hostname), async (route) => {
    const url = route.request().url();
    if (url.startsWith(TURNSTILE_SCRIPT)) {
      scripts.push(url);
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: STAND_IN });
    }
    outside.push(url);
    return route.abort();
  });
  // The new-model announcement is a modal of its own, and the library here is all new: kept out of the way.
  await context.route('**/api/models/news*', (route) => (route.request().method() === 'GET' ? route.fulfill({ contentType: 'application/json', body: '{"model":null}' }) : route.continue()));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (m) => {
    // Anything the page policy refuses is an error here, but the probe for a worker on this machine (api.js
    // localDeviceId), which every page's own connect-src refuses before a first turn, on every account alike.
    if (/Content Security Policy|Refused to connect/i.test(m.text()) && !/127\.0\.0\.1:8765\/whoami/.test(m.text())) errors.push(m.text());
  });
  const refused = [];
  page.on('response', async (res) => {
    const url = new URL(res.url());
    if (!url.pathname.startsWith('/api/') || res.status() < 400) return;
    let code = '';
    try {
      code = (await res.json())?.code || '';
    } catch {
      /* not JSON */
    }
    refused.push(`${res.request().method()} ${url.pathname} ${res.status()}${code ? ` ${code}` : ''}`);
  });
  const asked = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/')) asked.push(`${req.method()} ${url.pathname}`);
  });
  return { context, page, outside, scripts, errors, refused, asked };
}

const shown = (page, selector) => page.evaluate((s) => {
  const node = document.querySelector(s);
  return !!node && !node.closest('[hidden]') && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
}, selector);
const text = (page, selector) => page.evaluate((s) => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() || '', selector);
const answered = (page, words, ms = 25_000) => page.waitForFunction((w) => document.getElementById('messages')?.textContent.includes(w), words, { timeout: ms }).then(() => true, () => false);
const closeDialogs = (page) => page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
const cookie = async (context, name) => (await context.cookies()).find((c) => c.name === name) || null;
const days = (c) => (c && c.expires > 0 ? (c.expires * 1000 - Date.now()) / 86_400_000 : null);
const remembered = (page) => page.evaluate(() => localStorage.getItem('ai-remote:remembered-email'));
const typeAndSend = async (page, words) => {
  await page.fill('#input', words);
  await page.press('#input', 'Enter');
};
// The browser closed and opened again: what it keeps (persistent cookies, local storage), and no session cookie.
const afterClosing = async (context) => {
  const state = await context.storageState();
  return { ...state, cookies: state.cookies.filter((c) => c.expires !== -1) };
};
// WCAG's contrast ratio between two computed colours.
const CONTRAST = `(() => {
  const channel = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const lum = (c) => { const [r, g, b] = (c.match(/[\\d.]+/g) || []).slice(0, 3).map((n) => channel(Number(n) / 255)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const back = (node) => { for (let n = node; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (c && !/rgba\\(0, 0, 0, 0\\)|transparent/.test(c)) return c; } return 'rgb(0, 0, 0)'; };
  return (node) => { const [hi, lo] = [lum(getComputedStyle(node).color), lum(back(node))].sort((x, y) => y - x); return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100; };
})()`;

// ── 1. arriving ─────────────────────────────────────────────────────
await part('a visitor lands in the chat, with the guest bar and the line saying what sending agrees to', async () => {
  for (const [name, viewport] of SIZES) {
    const vi = viewport === PHONE;
    const v = await visit({ viewport, locale: vi ? 'vi-VN' : 'en-US' });
    await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await v.page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
    await v.page.waitForTimeout(500);
    const seen = await v.page.evaluate(() => {
      const visible = (s) => { const n = document.querySelector(s); return !!n && !n.closest('[hidden]') && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden'; };
      const say = (s) => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() || '';
      return {
        gate: visible('#gate'),
        app: visible('#app'),
        bar: visible('#guest-bar'),
        barText: say('#guest-bar-text'),
        signUp: visible('#guest-signup') ? say('#guest-signup') : '',
        signIn: visible('#guest-signin') ? say('#guest-signin') : '',
        consent: visible('#guest-consent') ? say('#guest-consent') : '',
        links: [...document.querySelectorAll('#guest-consent a')].map((a) => `${a.getAttribute('href')} ${a.getAttribute('target')} ${a.getAttribute('rel')}`),
        welcome: [...document.querySelectorAll('#empty-state h2, #empty-state p')].filter((n) => n.getClientRects().length > 0).map((n) => n.textContent.replace(/\s+/g, ' ').trim()).join(' '),
        accountWelcome: [...document.querySelectorAll('#empty-state h2, #empty-state p')].some((n) => n.getClientRects().length > 0 && /search the web|tìm trên web/.test(n.textContent) && !/Sign up|Đăng ký/.test(n.textContent)),
        composer: visible('#input'),
        sidebar: visible('#sidebar'),
        chip: visible('#model-chip'),
        plus: visible('#attach'),
        policy: visible('#policy-chip'),
        widget: !!document.querySelector('script[src*="challenges.cloudflare.com"]'),
        lang: document.documentElement.lang,
        wide: document.documentElement.scrollWidth,
      };
    });
    const words = vi
      ? { bar: 'một lượt nhắn miễn phí', signUp: 'Đăng ký miễn phí', signIn: 'Đăng nhập', welcome: 'một lượt nhắn' }
      : { bar: 'one free message', signUp: 'Sign up free', signIn: 'Sign in', welcome: 'one message' };
    check(`${name}: the chat, not the sign-in page`, seen.app && !seen.gate && seen.composer, JSON.stringify({ app: seen.app, gate: seen.gate }));
    check(`  the guest bar says it is one free message, with Sign up free and Sign in`, seen.bar && seen.barText.includes(words.bar) && seen.signUp === words.signUp && seen.signIn === words.signIn, JSON.stringify([seen.barText, seen.signUp, seen.signIn]));
    check('  the line under the box: sending agrees to the terms, the usage policy and the privacy notice, each a link', !!seen.consent && JSON.stringify(seen.links) === JSON.stringify(['/terms.html _blank noopener', '/usage-policy.html _blank noopener', '/privacy.html _blank noopener']), JSON.stringify([seen.consent, seen.links]));
    check('  the welcome says one message, and not what only an account can do', seen.welcome.includes(words.welcome) && !seen.accountWelcome, seen.welcome);
    check('  nothing that needs an account is drawn: no conversations, no model chip, no + and no mode', !seen.sidebar && !seen.chip && !seen.plus && !seen.policy, JSON.stringify({ sidebar: seen.sidebar, chip: seen.chip, plus: seen.plus, policy: seen.policy }));
    check('  no check that it is a person yet: its script is loaded at the first send, not before', v.scripts.length === 0 && !seen.widget, `${v.scripts.length} ${seen.widget}`);
    check(`  in the page's language (${seen.lang}), and it fits: nothing wider than the window`, seen.lang === (vi ? 'vi' : 'en') && seen.wide <= viewport.width, `${seen.lang} ${seen.wide}`);
    check('  nothing refused, nothing sent elsewhere, no error', v.refused.length === 0 && v.outside.length === 0 && v.errors.length === 0, JSON.stringify({ refused: v.refused, outside: v.outside, errors: v.errors }).slice(0, 300));

    // Keyboard: the bar's two buttons and the box are reached by Tab, each with a visible focus ring.
    const reached = [];
    for (let i = 0; i < 30 && reached.length < 3; i += 1) {
      await v.page.keyboard.press('Tab');
      const at = await v.page.evaluate(() => {
        const node = document.activeElement;
        const ring = node ? getComputedStyle(node) : null;
        // The box people type in draws its ring on the box around it (app.css .composer__box:focus-within::before).
        const boxRing = node?.id === 'input' && !!node.closest('.composer__box')?.matches(':focus-within') && getComputedStyle(node.closest('.composer__box'), '::before').content !== 'none';
        return { id: node?.id || '', ring: boxRing || (!!ring && ((ring.outlineStyle !== 'none' && parseFloat(ring.outlineWidth) > 0) || ring.boxShadow !== 'none')) };
      });
      if (['guest-signup', 'guest-signin', 'input'].includes(at.id) && !reached.some((r) => r.id === at.id)) reached.push(at);
    }
    check('  Tab reaches Sign up free, Sign in and the box, each with a focus ring', reached.length === 3 && reached.every((r) => r.ring), JSON.stringify(reached));
    if (viewport === PHONE) {
      const tall = await v.page.evaluate(() => ['#guest-signup', '#guest-signin'].map((s) => Math.round(document.querySelector(s)?.getBoundingClientRect().height || 0)));
      check('  at 390 px its buttons are 40 px tall or more', tall.every((h) => h >= 40), tall.join(','));
    }
    for (const scheme of ['light', 'dark']) {
      await v.page.emulateMedia({ colorScheme: scheme });
      await v.page.waitForTimeout(120);
      const ratios = await v.page.evaluate((fn) => {
        const contrast = eval(fn);
        return ['#guest-bar-text', '#guest-consent', '#guest-consent a'].map((s) => (document.querySelector(s) ? contrast(document.querySelector(s)) : 0));
      }, CONTRAST);
      check(`  ${scheme}: the bar and the line read at 4.5:1 or more`, ratios.every((r) => r >= 4.5), ratios.join(' '));
    }
    await v.context.close();
  }
});

// ── 2. the first send ──────────────────────────────────────────────
/** @type {any} */
let first = null;
await part('the first send: the check that it is a person, then the guest, then the answer streams', async () => {
  for (const [name, viewport] of SIZES) {
    const vi = viewport === PHONE;
    const v = await visit({ viewport, locale: vi ? 'vi-VN' : 'en-US' });
    await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await v.page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
    const guestsBefore = await store.countGuests();
    openrouter.queue({ text: 'Hello from the guest stand-in.' });
    await typeAndSend(v.page, vi ? 'Xin chào, bạn là ai?' : 'Hello, who are you?');
    const came = await answered(v.page, 'Hello from the guest stand-in.');
    await v.page.waitForTimeout(800);
    const renders = await v.page.evaluate(() => window.__turnstile?.renders || []);
    const made = (await store.rawQuery("SELECT id FROM users WHERE role = 'guest' ORDER BY created_at DESC LIMIT 1"))[0];
    const agreed = made ? (await store.listAudit(made.id, 20)).find((e) => e.kind === 'consent_given') : null;
    check(`${name}: the answer streams into the chat`, came && (await text(v.page, '#messages')).includes(vi ? 'Xin chào, bạn là ai?' : 'Hello, who are you?'), (await text(v.page, '#messages')).slice(0, 160));
    check('  the check\'s script was asked for once, from its own address, at the send', v.scripts.length === 1 && v.scripts[0].startsWith(`${TURNSTILE_SCRIPT}?`), JSON.stringify(v.scripts));
    check('  the widget was drawn once, with the site key and the action "guest", in the page\'s language', renders.length === 1 && renders[0].sitekey === SITE_KEY && renders[0].action === 'guest' && renders[0].language === (vi ? 'vi' : 'en'), JSON.stringify(renders));
    check('  the server checked that token, solved for "guest", and made one guest', verified.at(-1)?.action === 'guest' && (await store.countGuests()) === guestsBefore + 1 && !!made, JSON.stringify(verified.at(-1)));
    check('  what sending agreed to is kept with the guest, by version', agreed?.detail?.notice === LEGAL.notice && agreed?.detail?.terms === LEGAL.terms && agreed?.detail?.usage === LEGAL.usage, JSON.stringify(agreed?.detail));
    check('  the page asked nothing a guest is refused, and nothing went elsewhere', v.refused.length === 0 && v.outside.length === 0 && serverToCloudflare.length === 0, JSON.stringify({ refused: v.refused, outside: v.outside, cf: serverToCloudflare }).slice(0, 400));
    check('  no error in the page', v.errors.length === 0, v.errors.join(' | ').slice(0, 300));
    // Remember me, case 5: the guest's own cookie.
    const session = await cookie(v.context, 'ai_remote_session');
    const known = await cookie(v.context, 'eph_known');
    check('  remember me, case 5: the guest\'s cookie lasts 7 days, HttpOnly, and no device note is written', !!session && Math.abs(days(session) - 7) < 0.05 && session.httpOnly && !known, JSON.stringify({ days: days(session), httpOnly: session?.httpOnly, known: !!known }));

    // The one message is had: the box becomes the way to sign up, and stays so on a reload.
    const wall = async () => v.page.evaluate(() => ({
      composer: !!document.getElementById('composer') && !document.getElementById('composer').hidden && document.getElementById('composer').getClientRects().length > 0,
      wall: !!document.getElementById('guest-wall') && !document.getElementById('guest-wall').closest('[hidden]'),
      button: document.getElementById('guest-wall-signup')?.textContent.trim() || '',
      bar: document.getElementById('guest-bar-text')?.textContent.trim() || '',
    }));
    const after = await wall();
    const cont = vi ? 'Đăng ký miễn phí để tiếp tục' : 'Sign up free to continue';
    check('  then the box becomes "Sign up free to continue"', !after.composer && after.wall && after.button === cont, JSON.stringify(after));
    // Its own message had: the bar says so (fix round 1, minor 1).
    check('  and the bar says the free message was had', after.bar === (vi ? 'Bạn đã dùng lượt nhắn miễn phí. Hãy đăng ký miễn phí để dùng tiếp: cuộc trò chuyện sẽ đi cùng bạn.' : "You've had your free message. Sign up free to keep going: your conversation comes with you."), after.bar);
    await v.page.reload({ waitUntil: 'domcontentloaded' });
    await v.page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
    await v.page.waitForTimeout(900);
    const reloaded = await wall();
    check('  and on a reload it still is: the guest is told by its boot data', !reloaded.composer && reloaded.wall && reloaded.button === cont, JSON.stringify(reloaded));
    check('  the reload asked nothing a guest is refused either', v.refused.length === 0, v.refused.join(' | '));
    if (viewport === PHONE) {
      const wide = await v.page.evaluate(() => document.documentElement.scrollWidth);
      check('  at 390 px it fits', wide <= 390, String(wide));
      await v.context.close();
    } else first = v;
  }
});

// ── 3. blocked features, the picker, the account menu ──────────────
await part('a blocked feature says "Sign up free"; the picker lists free models only; the account menu is a guest\'s', async () => {
  if (!first) throw new Error('no guest from the part above');
  const { page, refused, asked } = first;
  // By the keyboard, as a person reaching it by Tab does.
  await page.focus('#open-projects');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const nudge = await page.evaluate(() => ({
    open: !!document.querySelector('#guest-nudge[open]'),
    text: document.getElementById('guest-nudge-text')?.textContent.trim() || '',
    button: document.getElementById('guest-nudge-signup')?.textContent.trim() || '',
    page: !document.getElementById('page')?.hidden,
  }));
  check('Projects: "Sign up free to use this", with a Sign up free button, and no page opens', nudge.open && /Sign up free to use this/.test(nudge.text) && nudge.button === 'Sign up free' && !nudge.page, JSON.stringify(nudge));
  check('  and nothing was asked of the server for it', !asked.some((a) => /\/api\/projects/.test(a)), asked.filter((a) => /projects/.test(a)).join());
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check('  Escape closes it, and focus goes back to what was pressed', await page.evaluate(() => !document.querySelector('#guest-nudge[open]') && document.activeElement?.id === 'open-projects'));
  for (const id of ['open-automations', 'open-bots', 'open-artifacts']) {
    await page.evaluate((which) => document.getElementById(which)?.click(), id);
    await page.waitForTimeout(250);
    const open = await page.evaluate(() => !!document.querySelector('#guest-nudge[open]'));
    check(`  ${id.replace('open-', '')}: the same`, open);
    await page.keyboard.press('Escape');
  }

  // The picker: free models only, CoArena's too since 1.36.1 (the owner, 2026-12-03), and for Google never Pro. The
  // administrators' suggestions as a guest meets them: a paid one, and a "free" one that is Gemini Pro, are not offered
  // (fix round 1, minor 3).
  await store.setSetting('recommended_models', { free: 'google/gemini-9-pro', freeSecond: 'openrouter/vendor/free-one:free', paid: 'openrouter/vendor/paid-one', version: new Date().toISOString() });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#model-chip:visible', { timeout: 15_000 }).catch(() => null);
  await page.waitForTimeout(600);
  await page.evaluate(() => document.getElementById('model-chip')?.click());
  await page.waitForSelector('#models[open] .model-card', { timeout: 8000 }).catch(() => null);
  await page.waitForTimeout(500);
  const listed = await page.evaluate(() => [...document.querySelectorAll('#model-results .model-card')].map((b) => b.dataset.model));
  check('the picker lists the free model, Google\'s free tier and CoArena\'s free model (1.36.1)', listed.includes('openrouter/vendor/free-one:free') && listed.some((id) => /gemini-9-flash/.test(id)) && listed.includes('coarena/arena-free'), listed.join(' '));
  check('  and no paid model, no Gemini Pro, suggested or not', !listed.some((id) => /paid-one|paid-only|gemini-9-pro/.test(id)), listed.join(' '));
  check('  and a CoArena tab, as it has a free model a guest may pick', await shown(page, '#provider-filter [data-provider="coarena"]'));
  check('  nor a tab for a provider none of whose models it may pick: Runcrate, whose one model is paid', !(await shown(page, '#provider-filter [data-provider="runcrate"]')));
  await store.setSetting('recommended_models', null);
  await closeDialogs(page);

  // The account menu: a guest's, with no Settings.
  await page.evaluate(() => document.getElementById('account-button')?.click());
  await page.waitForTimeout(300);
  const menu = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('.plusmenu--account [data-row]')].map((r) => r.dataset.row),
    name: document.querySelector('#account-button .account__name')?.textContent.trim() || '',
  }));
  check('the account menu: Sign up free, Sign in, the language; no Settings, no Usage, no sign-out', ['signup', 'signin', 'language'].every((r) => menu.rows.includes(r)) && !['settings', 'usage', 'logout', 'feedback'].some((r) => menu.rows.includes(r)), JSON.stringify(menu));
  check('  and the account is called Guest', menu.name === 'Guest', menu.name);
  await page.keyboard.press('Escape');

  // Its language, from that menu: the bar and the box turned into the way to sign up say it at once, and back.
  const pickLanguage = async (label) => {
    await page.evaluate(() => document.getElementById('account-button')?.click());
    await page.waitForTimeout(300);
    await page.click('.plusmenu--account [data-row="language"]');
    await page.waitForTimeout(300);
    await page.evaluate((wanted) => /** @type {HTMLElement | undefined} */ ([...document.querySelectorAll('.plusmenu [role^="menuitem"]')].find((n) => n.textContent.includes(wanted)))?.click(), label);
    await page.waitForTimeout(900);
    return page.evaluate(() => ({ bar: document.getElementById('guest-bar-text')?.textContent.trim(), wall: document.getElementById('guest-wall-text')?.textContent.trim(), button: document.getElementById('guest-wall-signup')?.textContent.trim(), lang: document.documentElement.lang }));
  };
  const inVi = await pickLanguage('Tiếng Việt');
  check('a guest\'s language, from its menu: the bar and the box say it at once', inVi.lang === 'vi' && inVi.bar === 'Bạn đã dùng lượt nhắn miễn phí. Hãy đăng ký miễn phí để dùng tiếp: cuộc trò chuyện sẽ đi cùng bạn.' && inVi.wall === 'Bạn đã dùng lượt nhắn miễn phí của mình. Hãy đăng ký miễn phí để dùng tiếp: chỉ mất một phút.' && inVi.button === 'Đăng ký miễn phí để tiếp tục', JSON.stringify(inVi));
  const inEn = await pickLanguage('English');
  check('  and back', inEn.lang === 'en' && inEn.button === 'Sign up free to continue' && /^You've had your free message/.test(inEn.wall || ''), JSON.stringify(inEn));
  // Its conversation, opened from the list: the message and its answer, and the side panel asks for nothing refused.
  await page.click('#chat-list .chat-item');
  await page.waitForTimeout(900);
  check('its conversation opens from the list, the message and its answer in it', (await text(page, '#messages')).includes('Hello from the guest stand-in.'));
  check('nothing the guest pressed reached a route it is refused', refused.length === 0, refused.join(' | '));
});

// ── 4. signing up keeps the conversation (and remember me, case 3, desktop) ─────────
await part('signing up keeps the conversation; the confirmed address is remembered (remember me, case 3, desktop)', async () => {
  if (!first) throw new Error('no guest from the part above');
  const { page, context } = first;
  const guestId = (await store.rawQuery("SELECT id FROM users WHERE role = 'guest' ORDER BY created_at DESC LIMIT 1 OFFSET 1"))[0]?.id;
  await page.click('#guest-wall-signup');
  await page.waitForSelector('#gate:not([hidden])', { timeout: 5000 }).catch(() => null);
  const gate = await page.evaluate(() => ({
    username: !document.getElementById('gate-username')?.hidden,
    consent: !document.getElementById('gate-consent-row')?.hidden,
    back: !document.getElementById('gate-guest')?.hidden ? document.getElementById('gate-guest')?.textContent.trim() : '',
  }));
  check('"Sign up free to continue" opens sign-up, with a way back to the chat', gate.username && gate.consent && gate.back === 'Back to the chat', JSON.stringify(gate));
  await page.fill('#gate-username', 'new.from.guest');
  await page.fill('#gate-email', 'new.from.guest@guest.test');
  await page.fill('#gate-password', PASSWORD);
  await page.check('#gate-consent');
  await page.click('#gate-submit');
  await page.waitForSelector('#gate-confirmcode:visible', { timeout: 8000 }).catch(() => null);
  const code = codeFor('new.from.guest@guest.test');
  check('  the address is confirmed with a code, the guest still held', !!code && !!(await cookie(context, 'ai_remote_session')), code ? 'code' : 'no code');
  await page.fill('#gate-confirmcode', code || '000000');
  await page.click('#gate-submit');
  // The guest's page starts again as the account: the line comes once it is in, with the conversation open.
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /came with you/.test(t.textContent)), null, { timeout: 15_000 }).catch(() => null);
  await page.waitForTimeout(400);
  await closeDialogs(page);
  const account = await store.getUserByEmail('new.from.guest@guest.test');
  const into = await page.evaluate(() => ({
    chats: [...document.querySelectorAll('#chat-list [data-chat]')].map((r) => r.dataset.chat),
    messages: document.getElementById('messages')?.textContent || '',
    toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent.trim()),
    composer: !document.getElementById('composer')?.hidden,
    bar: !document.getElementById('guest-bar')?.hidden,
  }));
  check('the account has the guest\'s conversation, open, with the message and its answer', into.chats.length === 1 && into.messages.includes('Hello, who are you?') && into.messages.includes('Hello from the guest stand-in.'), JSON.stringify({ chats: into.chats, messages: into.messages.slice(0, 120) }));
  check('  said in one line: the conversation came with you', into.toasts.some((t) => t === 'Your conversation came with you.'), JSON.stringify(into.toasts));
  check('  the guest row is gone, and the box is a box again, with no guest bar', !!account && !(guestId && (await store.getUserById(guestId))) && into.composer && !into.bar, JSON.stringify({ account: !!account, guest: guestId }));
  // Remember me, case 3: a confirmed sign-up is remembered.
  const session = await cookie(context, 'ai_remote_session');
  const known = await cookie(context, 'eph_known');
  check('remember me, case 3 (desktop): 30 days, the device note, the address kept', Math.abs(days(session) - 30) < 0.05 && Math.abs(days(known) - 365) < 1 && (await remembered(page)) === 'new.from.guest@guest.test', JSON.stringify({ session: days(session), known: days(known), kept: await remembered(page) }));
  await page.evaluate(() => document.getElementById('account-button')?.click());
  await page.waitForTimeout(250);
  await page.click('.plusmenu--account [data-row="logout"]');
  await page.waitForSelector('#gate:not([hidden])', { timeout: 10_000 }).catch(() => null);
  await page.waitForTimeout(400);
  const out = await page.evaluate(() => ({
    gate: !document.getElementById('gate')?.hidden,
    app: !document.getElementById('app')?.hidden,
    email: /** @type {HTMLInputElement} */ (document.getElementById('gate-email'))?.value,
    ticked: /** @type {HTMLInputElement} */ (document.getElementById('gate-remember'))?.checked,
    door: !document.getElementById('gate-guest')?.hidden,
    mode: document.getElementById('gate-submit')?.textContent.trim(),
  }));
  check('  after signing out: the sign-in page, the address in it, the box ticked, no guest door', out.gate && !out.app && out.email === 'new.from.guest@guest.test' && out.ticked === true && !out.door && out.mode === 'Sign in', JSON.stringify(out));
  await context.close();
});

// ── 5. remember me, cases 1, 2 and 4, at each size; case 3 at 390 px ─────────
await part('remember me: ticked, unticked, a wrong password, and a sign-up confirmed, each at 390 px and on a desktop', async () => {
  // From the guest bar's Sign in; says whether the box was ticked as the sign-in page opened.
  const signIn = async (page, { email, password, tick }) => {
    await page.click('#guest-signin');
    await page.waitForSelector('#gate:not([hidden])', { timeout: 5000 });
    const ticked = await page.isChecked('#gate-remember');
    await page.fill('#gate-email', email);
    await page.fill('#gate-password', password);
    if ((await page.isChecked('#gate-remember')) !== tick) await page.click('#gate-remember');
    await page.click('#gate-submit');
    return ticked;
  };
  for (const [name, viewport] of SIZES) {
    // Case 1: ticked.
    {
      const v = await visit({ viewport });
      await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
      await v.page.waitForSelector('#guest-signin', { state: 'visible', timeout: 15_000 });
      const before = await signIn(v.page, { email: 'dana@guest.test', password: PASSWORD, tick: true });
      await v.page.waitForSelector('#model-chip:visible', { timeout: 15_000 }).catch(() => null);
      const session = await cookie(v.context, 'ai_remote_session');
      const known = await cookie(v.context, 'eph_known');
      check(`case 1, ticked (${name}): the box started unticked; 30 days, the device note, the address kept`, before === false && Math.abs(days(session) - 30) < 0.05 && Math.abs(days(known) - 365) < 1 && (await remembered(v.page)) === 'dana@guest.test', JSON.stringify({ before, session: days(session), known: days(known) }));
      await v.page.evaluate(() => document.getElementById('account-button')?.click());
      await v.page.waitForTimeout(250);
      await v.page.click('.plusmenu--account [data-row="logout"]');
      await v.page.waitForSelector('#gate:not([hidden])', { timeout: 10_000 }).catch(() => null);
      await v.page.waitForTimeout(400);
      const out = await v.page.evaluate(() => ({
        gate: !document.getElementById('gate')?.hidden,
        email: /** @type {HTMLInputElement} */ (document.getElementById('gate-email'))?.value,
        ticked: /** @type {HTMLInputElement} */ (document.getElementById('gate-remember'))?.checked,
        door: !document.getElementById('gate-guest')?.hidden,
        bar: !document.getElementById('guest-bar')?.hidden && !document.getElementById('app')?.hidden,
      }));
      check('  after signing out: the sign-in page, prefilled and ticked, and no guest door', out.gate && out.email === 'dana@guest.test' && out.ticked && !out.door && !out.bar, JSON.stringify(out));
      // The device note now also decides who may be a guest: a fresh start of this browser is sent to sign in too.
      const again = await visit({ viewport, storageState: await afterClosing(v.context) });
      await again.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
      await again.page.waitForSelector('#gate:not([hidden])', { timeout: 15_000 }).catch(() => null);
      check('  and with the browser closed and opened again: still the sign-in page', !(await shown(again.page, '#guest-bar')) && (await shown(again.page, '#gate')) && !(await shown(again.page, '#gate-guest')));
      await again.context.close();
      await v.context.close();
    }
    // Case 2: unticked.
    {
      const v = await visit({ viewport });
      await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
      await v.page.waitForSelector('#guest-signin', { state: 'visible', timeout: 15_000 });
      await signIn(v.page, { email: 'dana@guest.test', password: PASSWORD, tick: false });
      await v.page.waitForSelector('#model-chip:visible', { timeout: 15_000 }).catch(() => null);
      const session = await cookie(v.context, 'ai_remote_session');
      const known = await cookie(v.context, 'eph_known');
      check(`case 2, unticked (${name}): a cookie that ends with the browser, no device note, no address kept`, !!session && session.expires === -1 && !known && (await remembered(v.page)) === null, JSON.stringify({ expires: session?.expires, known: !!known, kept: await remembered(v.page) }));
      const again = await visit({ viewport, storageState: await afterClosing(v.context) });
      await again.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
      await again.page.waitForSelector('#app:not([hidden]), #gate:not([hidden])', { timeout: 15_000 }).catch(() => null);
      await again.page.waitForTimeout(400);
      const door = { bar: await shown(again.page, '#guest-bar'), gate: await shown(again.page, '#gate') };
      check('  closed and opened again, it is a newcomer: the chat with the guest bar, not the sign-in page', door.bar && !door.gate, JSON.stringify(door));
      await again.page.click('#guest-signin');
      await again.page.waitForSelector('#gate:not([hidden])', { timeout: 5000 }).catch(() => null);
      const offered = await again.page.evaluate(() => ({ door: !document.getElementById('gate-guest')?.hidden, words: document.getElementById('gate-guest')?.textContent.trim(), email: /** @type {HTMLInputElement} */ (document.getElementById('gate-email'))?.value, ticked: /** @type {HTMLInputElement} */ (document.getElementById('gate-remember'))?.checked }));
      check('  and its sign-in page offers the guest door, with no address and the box unticked', offered.door && offered.words === 'Try it without an account' && offered.email === '' && offered.ticked === false, JSON.stringify(offered));
      await again.page.click('#gate-guest');
      await again.page.waitForTimeout(300);
      check('  which goes back to the chat', (await shown(again.page, '#guest-bar')) && !(await shown(again.page, '#gate')));
      await again.context.close();
      await v.context.close();
    }
    // Case 4: a wrong password, ticked.
    {
      const v = await visit({ viewport });
      await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
      await v.page.waitForSelector('#guest-signin', { state: 'visible', timeout: 15_000 });
      await signIn(v.page, { email: 'dana@guest.test', password: 'not-the-password', tick: true });
      await v.page.waitForSelector('#gate-error:not([hidden])', { timeout: 8000 }).catch(() => null);
      const known = await cookie(v.context, 'eph_known');
      const session = await cookie(v.context, 'ai_remote_session');
      check(`case 4, a wrong password, ticked (${name}): refused, and nothing remembered: no address, no device note, no session`, (await shown(v.page, '#gate-error')) && !known && !session && (await remembered(v.page)) === null, JSON.stringify({ known: !!known, session: !!session, kept: await remembered(v.page) }));
      await v.context.close();
    }
  }
  // Case 3 at 390 px: signing up from the visitor's own bar, then the code.
  {
    const v = await visit({ viewport: PHONE });
    await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await v.page.waitForSelector('#guest-signup', { state: 'visible', timeout: 15_000 });
    await v.page.click('#guest-signup');
    await v.page.waitForSelector('#gate-username:visible', { timeout: 5000 });
    await v.page.fill('#gate-username', 'phone.signup');
    await v.page.fill('#gate-email', 'phone.signup@guest.test');
    await v.page.fill('#gate-password', PASSWORD);
    await v.page.check('#gate-consent');
    await v.page.click('#gate-submit');
    await v.page.waitForSelector('#gate-confirmcode:visible', { timeout: 8000 }).catch(() => null);
    await v.page.fill('#gate-confirmcode', codeFor('phone.signup@guest.test') || '000000');
    await v.page.click('#gate-submit');
    await v.page.waitForSelector('#model-chip', { timeout: 15_000 }).catch(() => null);
    await v.page.waitForTimeout(800);
    const session = await cookie(v.context, 'ai_remote_session');
    const known = await cookie(v.context, 'eph_known');
    check('case 3, a sign-up confirmed (390 px): 30 days, the device note, the address kept', Math.abs(days(session) - 30) < 0.05 && Math.abs(days(known) - 365) < 1 && (await remembered(v.page)) === 'phone.signup@guest.test', JSON.stringify({ session: days(session), known: days(known), kept: await remembered(v.page) }));
    await closeDialogs(v.page);
    await v.page.evaluate(() => document.getElementById('account-button')?.click());
    await v.page.waitForTimeout(250);
    await v.page.click('.plusmenu--account [data-row="logout"]');
    await v.page.waitForSelector('#gate:not([hidden])', { timeout: 10_000 }).catch(() => null);
    await v.page.waitForTimeout(400);
    const out = await v.page.evaluate(() => ({ email: /** @type {HTMLInputElement} */ (document.getElementById('gate-email'))?.value, ticked: /** @type {HTMLInputElement} */ (document.getElementById('gate-remember'))?.checked, door: !document.getElementById('gate-guest')?.hidden }));
    check('  after signing out: prefilled, ticked, no guest door', out.email === 'phone.signup@guest.test' && out.ticked && !out.door, JSON.stringify(out));
    await v.context.close();
  }
  // A confirming link whose answer names no address leaves the one this browser remembered (fix round 1, minor 2).
  {
    const v = await visit();
    await v.context.addInitScript(() => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem('ai-remote:remembered-email', 'kept@guest.test');
        sessionStorage.setItem('seeded', '1');
      }
    });
    await v.page.route('**/api/register/confirm', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: { id: 'u-no-address', role: 'user' } }) }));
    await v.page.goto(`${ORIGIN}/?confirm=a-link-token`, { waitUntil: 'domcontentloaded' });
    await v.page.waitForSelector('#app:not([hidden]), #gate:not([hidden])', { timeout: 15_000 }).catch(() => null);
    await v.page.waitForTimeout(500);
    const kept = await remembered(v.page);
    check('a confirming link whose answer names no address leaves the remembered one as it was', kept === 'kept@guest.test', String(kept));
    await v.context.close();
  }
});

// ── 6. the guest's own question card, the key card, the quiet carry-on ─────────
await part('a guest cannot answer its own question card: Sign up free stands where its send was', async () => {
  const v = await visit();
  await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await v.page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
  openrouter.queue({ tool: { name: 'ask_options', arguments: { questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }] } } });
  await typeAndSend(v.page, 'Pick a colour for me.');
  await v.page.waitForSelector('#question:not([hidden])', { timeout: 20_000 }).catch(() => null);
  await v.page.waitForTimeout(600);
  const card = await v.page.evaluate(() => ({
    card: !document.getElementById('question')?.hidden,
    go: !!document.getElementById('question-go') && getComputedStyle(document.getElementById('question-go')).display !== 'none' && !document.getElementById('question-go').hidden,
    signUp: document.getElementById('question-signup') && !document.getElementById('question-signup').hidden && getComputedStyle(document.getElementById('question-signup')).display !== 'none' ? document.getElementById('question-signup').textContent.trim() : '',
  }));
  check('the card shows, its send replaced by "Sign up free to answer"', card.card && !card.go && card.signUp === 'Sign up free to answer', JSON.stringify(card));
  const runs = v.asked.filter((a) => /\/run$/.test(a)).length;
  await v.page.evaluate(() => /** @type {HTMLElement | null} */ (document.querySelector('#question-options button'))?.click());
  await v.page.waitForTimeout(700);
  check('  pressing an option asks the server nothing and offers Sign up free', v.asked.filter((a) => /\/run$/.test(a)).length === runs && (await v.page.evaluate(() => !!document.querySelector('#guest-nudge[open]'))), JSON.stringify(v.asked.slice(-4)));
  await v.page.keyboard.press('Escape');
  check('  no error, and nothing refused', v.errors.length === 0 && v.refused.length === 0, JSON.stringify({ errors: v.errors, refused: v.refused }).slice(0, 300));

  // The key card a guest is drawn: sign up or try again later, and no box to paste a key into.
  const keyCard = await v.page.evaluate(async () => {
    const { keyCard: draw } = await import('/js/key-card.js');
    const card = draw({ reason: 'out', provider: 'openrouter', active: true, guest: true, addKey: async () => ({}), onContinue: () => true, onSignUp: () => { window.__signedUp = true; } });
    document.getElementById('messages').append(card);
    const out = { text: card.textContent.replace(/\s+/g, ' ').trim(), boxes: card.querySelectorAll('input, textarea').length, signUp: card.querySelector('[data-keycard-signup]')?.textContent.trim() || '' };
    /** @type {HTMLElement | null} */ (card.querySelector('[data-keycard-signup]'))?.click();
    out.pressed = !!window.__signedUp;
    card.remove();
    return out;
  });
  check('the key card a guest is drawn: "sign up or try again later", Sign up free, and no paste box', /Sign up free/.test(keyCard.text) && /try again later/.test(keyCard.text) && keyCard.boxes === 0 && keyCard.signUp === 'Sign up free' && keyCard.pressed, JSON.stringify(keyCard));
  await v.context.close();

  // A turn that stops to carry on, whose automatic re-ask is refused as a second message: said quietly, as the way to
  // sign up, never as an error. The server's answers are stood in for here; the page's handling is what is tested.
  const w = await visit();
  await w.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await w.page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
  let runsSeen = 0;
  const reAsks = [];
  await w.page.route('**/api/chats/*/run', async (route) => {
    runsSeen += 1;
    if (runsSeen === 1) {
      const frames = [
        ['status', { phase: 'thinking' }],
        ['text', { delta: 'Part of the answer, ' }],
        ['done', { stop: { continuing: true } }],
      ].map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: frames });
    }
    reAsks.push(JSON.parse(route.request().postData() || '{}'));
    return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: "You've had your free message. Sign up free to keep going: it takes a minute.", code: 'guest_signup' }) });
  });
  // The first run was stood in for, so the server counted nothing: what it would say after a counted one is said here.
  await w.page.route('**/api/session', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    if (runsSeen > 0 && json?.user?.role === 'guest' && json.guest) json.guest.allowance = { used: 1, left: 0, cap: 'guest' };
    return route.fulfill({ response, json });
  });
  await typeAndSend(w.page, 'A long question.');
  await w.page.waitForFunction(() => !!document.getElementById('guest-wall') && !document.getElementById('guest-wall').closest('[hidden]'), null, { timeout: 15_000 }).catch(() => null);
  await w.page.waitForTimeout(500);
  const quiet = await w.page.evaluate(() => ({
    errors: [...document.querySelectorAll('.toast--error')].map((t) => t.textContent),
    interrupted: !!document.querySelector('#messages .stopnote'),
    wall: !!document.getElementById('guest-wall') && !document.getElementById('guest-wall').closest('[hidden]'),
    kept: document.getElementById('messages')?.textContent.includes('Part of the answer'),
  }));
  check('the carry-on re-ask refused as a second message: no error, no "interrupted", the way to sign up instead', quiet.errors.length === 0 && !quiet.interrupted && quiet.wall && quiet.kept, JSON.stringify(quiet));
  check('  and the re-ask carried nothing new: no answers, decision, handoff or follow', reAsks.length === 1 && ['answers', 'decision', 'handoff', 'follow'].every((k) => reAsks[0][k] == null || reAsks[0][k] === false), JSON.stringify(reAsks));
  await w.context.close();
});

// ── 7. refusals at the door and at the limits ──────────────────────
await part('at the limits: the sentence, with Sign up free; a refused check keeps what was typed', async () => {
  // Every guest's share used: five free requests a day make a share of one, already spent above.
  process.env.FREE_MODEL_DAILY = '5';
  try {
    const v = await visit({ viewport: PHONE, locale: 'vi-VN' });
    await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await v.page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
    await typeAndSend(v.page, 'Một câu hỏi.');
    await v.page.waitForFunction(() => !!document.getElementById('guest-wall') && !document.getElementById('guest-wall').closest('[hidden]'), null, { timeout: 15_000 }).catch(() => null);
    const capped = await v.page.evaluate(() => ({ text: document.getElementById('guest-wall-text')?.textContent.trim() || '', button: document.getElementById('guest-wall-signup')?.textContent.trim() || '', errors: [...document.querySelectorAll('.toast--error')].length, bar: document.getElementById('guest-bar-text')?.textContent.trim() || '' }));
    check('every guest\'s share used: the cap sentence in the page\'s language, with Sign up free to continue', capped.text === 'Lượt nhắn của khách hôm nay đã hết. Hãy đăng ký miễn phí để dùng tiếp, hoặc quay lại vào ngày mai.' && capped.button === 'Đăng ký miễn phí để tiếp tục' && capped.errors === 0, JSON.stringify(capped));
    // Held back by a limit, its message not had: the bar does not say it was (fix round 1, minor 1).
    check('  and the bar still says one free message, not that it was had', capped.bar === 'Bạn đang dùng thử Ephapse không cần tài khoản: một lượt nhắn miễn phí.', capped.bar);
    await v.context.close();
  } finally {
    process.env.FREE_MODEL_DAILY = '100000';
  }

  // The door's own refusals, answered here: the page's handling of each is what is tested.
  const answers = {
    turnstile_failed: [400, 'We could not check that you are a person. Reload the page and try again.'],
    guest_ip_cap: [429, "Today's guest messages from this network are used up. Sign up free to keep going, or come back tomorrow."],
  };
  for (const [code, [status, error]] of Object.entries(answers)) {
    const v = await visit();
    await v.page.route('**/api/guest', (route) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error, code }) }));
    await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await v.page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
    await typeAndSend(v.page, 'Kept if refused.');
    await v.page.waitForTimeout(1200);
    const seen = await v.page.evaluate(() => ({
      typed: /** @type {HTMLTextAreaElement} */ (document.getElementById('input'))?.value,
      said: document.getElementById('guest-check-say')?.textContent.trim() || '',
      wall: !!document.getElementById('guest-wall') && !document.getElementById('guest-wall').closest('[hidden]') ? document.getElementById('guest-wall-text')?.textContent.trim() : '',
      chats: document.querySelectorAll('#messages .msg').length,
      bar: document.getElementById('guest-bar-text')?.textContent.trim() || '',
    }));
    if (code === 'turnstile_failed') check('a check the server refuses: said under the box, what was typed kept, no message drawn', seen.said === error && seen.typed === 'Kept if refused.' && !seen.wall && seen.chats === 0, JSON.stringify(seen));
    else check('an address that has used its day: the cap sentence, with Sign up free to continue, and the bar not saying a message was had', seen.wall === error && seen.bar === "You're trying Ephapse without an account: one free message.", JSON.stringify(seen));
    await v.context.close();
  }

  // The widget itself failing: said, and nothing sent.
  const f = await visit();
  // What the page writes to the console: Turnstile's error code (the stand-in passes "stand-in"), so the owner can read
  // why it failed (final review, L462). The person still sees only the sentence.
  const warned = [];
  f.page.on('console', (m) => {
    if (m.type() === 'warning') warned.push(m.text());
  });
  await f.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await f.page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
  await f.page.evaluate(() => { window.__turnstileFails = true; });
  await typeAndSend(f.page, 'Never sent.');
  await f.page.waitForTimeout(1200);
  const failed = await f.page.evaluate(() => ({ said: document.getElementById('guest-check-say')?.textContent.trim() || '', typed: /** @type {HTMLTextAreaElement} */ (document.getElementById('input'))?.value }));
  check('the check failing in the page: said in words, what was typed kept, no guest asked for', failed.said === 'We could not check that you are a person. Reload the page and try again.' && failed.typed === 'Never sent.' && !f.asked.includes('POST /api/guest'), JSON.stringify(failed));
  check('  and Turnstile\'s error code is written to the browser\'s console, once', warned.filter((line) => line === 'The check that you are a person failed in the browser: stand-in').length === 1, JSON.stringify(warned));
  await f.context.close();
});

// ── 8. a returning browser, and guest mode turned off ──────────────
await part('a browser that signed in since the page loaded is sent to sign in; guest mode off is the sign-in page as it was', async () => {
  // The device note arrives after the page was drawn (another tab signed in, remembered): the door says sign in.
  const v = await visit();
  await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await v.page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
  const login = await realFetch(`${ORIGIN}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-real-ip': '203.0.113.77' }, body: JSON.stringify({ email: 'dana@guest.test', password: PASSWORD, remember: true }) });
  const note = login.headers.getSetCookie().find((line) => line.startsWith('eph_known='))?.split(';')[0].split('=').slice(1).join('=');
  await v.context.addCookies([{ name: 'eph_known', value: note || '', url: ORIGIN, httpOnly: true, sameSite: 'Lax' }]);
  await typeAndSend(v.page, 'Hello again.');
  await v.page.waitForSelector('#gate:not([hidden])', { timeout: 8000 }).catch(() => null);
  const back = await v.page.evaluate(() => ({ gate: !document.getElementById('gate')?.hidden, note: document.getElementById('gate-note')?.textContent.trim() || '', mode: document.getElementById('gate-submit')?.textContent.trim(), door: !document.getElementById('gate-guest')?.hidden }));
  check('refused as a returning browser: the sign-in page, saying why, with no guest door', back.gate && back.note === 'This browser has signed in to Ephapse before. Sign in to carry on.' && back.mode === 'Sign in' && !back.door, JSON.stringify(back));
  await v.context.close();

  // Off by the server's settings.
  process.env.GUEST_MODE = 'off';
  try {
    const off = await visit();
    await off.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await off.page.waitForSelector('#gate:not([hidden])', { timeout: 15_000 }).catch(() => null);
    await off.page.waitForTimeout(400);
    const seen = await off.page.evaluate(() => ({ gate: !document.getElementById('gate')?.hidden, app: !document.getElementById('app')?.hidden, door: !document.getElementById('gate-guest')?.hidden, mode: document.getElementById('gate-submit')?.textContent.trim(), sub: document.getElementById('gate-sub')?.textContent.trim() }));
    check('guest mode off: the sign-in page as today, no guest door, and no check\'s script', seen.gate && !seen.app && !seen.door && seen.mode === 'Sign in' && seen.sub === 'Sign in to continue.' && off.scripts.length === 0, JSON.stringify(seen));
    await off.context.close();
  } finally {
    delete process.env.GUEST_MODE;
  }

  // Turned off after the page was drawn: the first send says so, on the sign-in page.
  const late = await visit();
  await late.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await late.page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
  process.env.GUEST_MODE = 'off';
  try {
    await typeAndSend(late.page, 'Too late.');
    await late.page.waitForSelector('#gate:not([hidden])', { timeout: 8000 }).catch(() => null);
    const said = await late.page.evaluate(() => ({ gate: !document.getElementById('gate')?.hidden, note: document.getElementById('gate-note')?.textContent.trim() || '' }));
    check('  turned off after the page was drawn: the first send lands on the sign-in page, saying so', said.gate && said.note === 'Trying Ephapse without an account is switched off right now. Sign up free or sign in to carry on.', JSON.stringify(said));
  } finally {
    delete process.env.GUEST_MODE;
  }
  await late.context.close();
});

// ── 9. carrying over into a full account ───────────────────────────
await part('signing in to a full account says how many conversations were not carried over', async () => {
  const v = await visit({ viewport: PHONE, locale: 'vi-VN' });
  await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await v.page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
  openrouter.queue({ text: 'Hello from the guest stand-in.' });
  await typeAndSend(v.page, 'Một tin nhắn của khách.');
  await answered(v.page, 'Hello from the guest stand-in.');
  await v.page.waitForTimeout(800);
  await v.page.click('#guest-signin');
  await v.page.waitForSelector('#gate:not([hidden])', { timeout: 5000 });
  await v.page.fill('#gate-email', 'full@guest.test');
  await v.page.fill('#gate-password', PASSWORD);
  await v.page.click('#gate-submit');
  // The guest's page starts again as the account: the line comes once it is in.
  await v.page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /không được chuyển sang/.test(t.textContent)), null, { timeout: 15_000 }).catch(() => null);
  const seen = await v.page.evaluate(() => ({ toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent.trim()), chats: document.querySelectorAll('#chat-list [data-chat]').length }));
  check('"1 conversation was not carried over because your account is full", in the page\'s language; its twenty untouched', seen.toasts.includes('1 cuộc trò chuyện không được chuyển sang vì tài khoản của bạn đã đầy.') && (await store.rawQuery("SELECT COUNT(*)::int AS n FROM chats WHERE user_id = 'u-ui-guest-full'"))[0].n === 20, JSON.stringify(seen));
  await v.context.close();
});

// ── 9b. a guest whose mode is turned off (fix round 1, Critical 1) ──────
await part('a guest whose mode is turned off: the sign-in page saying so, never a dead page, and signing up keeps its conversation', async () => {
  const OFF = 'Trying Ephapse without an account is switched off right now. Sign up free or sign in to carry on.';
  const landed = (p) => p.evaluate(() => ({
    gate: !!document.getElementById('gate') && !document.getElementById('gate').hidden,
    app: !!document.getElementById('app') && !document.getElementById('app').hidden,
    note: document.getElementById('gate-note')?.textContent.trim() || '',
    door: !!document.getElementById('gate-guest') && !document.getElementById('gate-guest').hidden,
    signUp: document.getElementById('gate-switch') && !document.getElementById('gate-switch').hidden ? document.getElementById('gate-switch').textContent.trim() : '',
    mode: document.getElementById('gate-submit')?.textContent.trim() || '',
    raw: !!document.querySelector('body > pre'),
    errors: [...document.querySelectorAll('.toast--error')].map((n) => n.textContent),
    interrupted: !!document.querySelector('#messages .stopnote'),
  }));
  const sameLanding = (seen) => seen.gate && !seen.app && !seen.raw && seen.note === OFF && !seen.door && seen.mode === 'Sign in' && seen.signUp === 'Need an account? Sign up';
  // A guest that has had its message, its conversation kept.
  const guestWithMessage = async (words) => {
    const v = await visit();
    await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    await v.page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
    openrouter.queue({ text: 'Hello from the guest stand-in.' });
    await typeAndSend(v.page, words);
    await answered(v.page, 'Hello from the guest stand-in.');
    await v.page.waitForTimeout(800);
    const id = (await store.rawQuery("SELECT id FROM users WHERE role = 'guest' ORDER BY created_at DESC LIMIT 1"))[0]?.id;
    const chat = id ? (await store.rawQuery('SELECT id FROM chats WHERE user_id = $1', [id]))[0]?.id : null;
    return { v, id, chat };
  };
  const switchOff = () => store.setSetting('guest_mode', { on: false, by: owner.id, at: new Date().toISOString() });
  const switchBack = () => store.setSetting('guest_mode', null);

  // The administrators' switch is turned off, and the guest comes back.
  const a = await guestWithMessage('Before the switch went off.');
  await switchOff();
  try {
    a.v.refused.length = 0;
    a.v.asked.length = 0;
    await a.v.page.reload({ waitUntil: 'domcontentloaded' });
    await a.v.page.waitForSelector('#gate:not([hidden])', { timeout: 10_000 }).catch(() => null);
    await a.v.page.waitForTimeout(400);
    const seen = await landed(a.v.page);
    check('the switch turned Off, a guest comes back: the sign-in page saying so, no guest door, signing up and in both offered', sameLanding(seen), JSON.stringify(seen));
    check('  said before anything a guest is refused is asked: no bootstrap', !a.v.refused.some((r) => /bootstrap/.test(r)) && !a.v.asked.includes('GET /api/bootstrap'), a.v.refused.join(' | '));
    check('  and its cookie is kept, so what it had can come over', !!(await cookie(a.v.context, 'ai_remote_session')));
    await a.v.page.click('#gate-switch');
    await a.v.page.waitForSelector('#gate-username:visible', { timeout: 5000 }).catch(() => null);
    await a.v.page.fill('#gate-username', 'off.signup');
    await a.v.page.fill('#gate-email', 'off.signup@guest.test');
    await a.v.page.fill('#gate-password', PASSWORD);
    await a.v.page.check('#gate-consent');
    await a.v.page.click('#gate-submit');
    await a.v.page.waitForSelector('#gate-confirmcode:visible', { timeout: 8000 }).catch(() => null);
    await a.v.page.fill('#gate-confirmcode', codeFor('off.signup@guest.test') || '000000');
    await a.v.page.click('#gate-submit');
    await a.v.page.waitForSelector(`#chat-list [data-chat="${a.chat}"]`, { timeout: 15_000 }).catch(() => null);
    const account = await store.getUserByEmail('off.signup@guest.test');
    const owned = account ? (await store.rawQuery('SELECT id FROM chats WHERE user_id = $1', [account.id])).map((r) => r.id) : [];
    check('  signing up from there: its conversation is in the new account, listed, and the guest is gone', !!a.chat && owned.includes(a.chat) && (await shown(a.v.page, `#chat-list [data-chat="${a.chat}"]`)) && !(await store.getUserById(a.id)), JSON.stringify({ chat: a.chat, owned }));
  } finally {
    await switchBack();
  }
  await a.v.context.close();

  // The page is open when the switch goes Off, and the guest presses Send.
  const b = await guestWithMessage('Before the switch, on an open page.');
  // Its one try given back, so the box is the box again.
  await store.rawQuery('DELETE FROM rate_limits WHERE bucket = $1', [`guestmsg:user:${b.id}`]);
  await b.v.page.reload({ waitUntil: 'domcontentloaded' });
  await b.v.page.waitForSelector('#input:visible', { timeout: 15_000 }).catch(() => null);
  await switchOff();
  try {
    await typeAndSend(b.v.page, 'After the switch went off.');
    await b.v.page.waitForSelector('#gate:not([hidden])', { timeout: 10_000 }).catch(() => null);
    await b.v.page.waitForTimeout(500);
    const seen = await landed(b.v.page);
    check('the page open when the switch goes Off, the guest presses Send: the same page, never an error nor an interrupted turn', sameLanding(seen) && seen.errors.length === 0 && !seen.interrupted, JSON.stringify(seen));
  } finally {
    await switchBack();
  }
  await b.v.context.close();

  // Off by the server's settings at start-up, with a guest's cookie.
  const c = await guestWithMessage('Before the server turned guests off.');
  process.env.GUEST_MODE = 'off';
  try {
    await c.v.page.reload({ waitUntil: 'domcontentloaded' });
    await c.v.page.waitForSelector('#gate:not([hidden])', { timeout: 10_000 }).catch(() => null);
    await c.v.page.waitForTimeout(400);
    const seen = await landed(c.v.page);
    check('GUEST_MODE=off at start-up with a guest\'s cookie: the same page', sameLanding(seen), JSON.stringify(seen));
  } finally {
    delete process.env.GUEST_MODE;
  }
  await c.v.context.close();

  // The page open when the switch goes Off, and its polls (fix round 2): the first one takes it to the sign-in page;
  // after that nothing a background request hears changes the page, and no guest request leaves it.
  const d = await guestWithMessage('Before the switch, with the page left open.');
  // What wakes the page's polls when a tab is looked at again: the chat list, the worker's status, and the rest.
  const firePolls = async () => {
    await d.v.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await d.v.page.waitForTimeout(1500);
  };
  await switchOff();
  try {
    await firePolls();
    await d.v.page.waitForSelector('#gate:not([hidden])', { timeout: 10_000 }).catch(() => null);
    const first = await landed(d.v.page);
    check('the switch Off under an open page: its first poll takes it to the sign-in page, saying so', sameLanding(first), JSON.stringify(first));
    d.v.asked.length = 0;
    d.v.refused.length = 0;
    await d.v.page.click('#gate-switch');
    await d.v.page.waitForSelector('#gate-username:visible', { timeout: 5000 }).catch(() => null);
    // Before anything is typed, there is no draft to bring the step back: the poll must not move it.
    await firePolls();
    const untyped = await d.v.page.evaluate(() => ({ signUp: !document.getElementById('gate-username')?.hidden, button: document.getElementById('gate-submit')?.textContent.trim() }));
    check('  Sign up pressed, nothing typed yet, then the polls fire: still Sign up', untyped.signUp && untyped.button === 'Create account', JSON.stringify(untyped));
    await d.v.page.fill('#gate-username', 'poll.signup');
    await d.v.page.fill('#gate-email', 'poll.signup@guest.test');
    // Halfway through the password, the caret in its box.
    await d.v.page.click('#gate-password');
    await d.v.page.keyboard.type('a-long');
    await firePolls();
    await firePolls();
    const typing = await d.v.page.evaluate(() => ({
      signUp: !document.getElementById('gate-username')?.hidden && document.getElementById('gate-submit')?.textContent.trim(),
      username: /** @type {HTMLInputElement} */ (document.getElementById('gate-username'))?.value,
      email: /** @type {HTMLInputElement} */ (document.getElementById('gate-email'))?.value,
      password: /** @type {HTMLInputElement} */ (document.getElementById('gate-password'))?.value,
      focus: document.activeElement?.id || '',
      note: !document.getElementById('gate-note')?.hidden ? document.getElementById('gate-note')?.textContent.trim() : '',
    }));
    check('  Sign up pressed and typed into, then the polls fire: still Sign up, what was typed kept, the caret where it was, no note put back', typing.signUp === 'Create account' && typing.username === 'poll.signup' && typing.email === 'poll.signup@guest.test' && typing.password === 'a-long' && typing.focus === 'gate-password' && typing.note === '', JSON.stringify(typing));
    await d.v.page.fill('#gate-password', PASSWORD);
    await d.v.page.check('#gate-consent');
    await d.v.page.click('#gate-submit');
    await d.v.page.waitForSelector('#gate-confirmcode:visible', { timeout: 8000 }).catch(() => null);
    const sent = await d.v.page.evaluate(() => document.getElementById('gate-note')?.textContent.trim() || '');
    await firePolls();
    const confirming = await d.v.page.evaluate(() => ({
      code: !!document.getElementById('gate-confirmcode') && !document.getElementById('gate-confirmcode').closest('[hidden]'),
      note: document.getElementById('gate-note')?.textContent.trim() || '',
    }));
    check('  and on the code step, the polls fire again: still the code step, its note unchanged', confirming.code && /poll\.signup@guest\.test/.test(sent) && confirming.note === sent, JSON.stringify({ sent, confirming }));
    const askedAfter = [...d.v.asked];
    check('  after the page went to sign in, nothing left it but the session and the sign-up\'s own calls', askedAfter.length > 0 && askedAfter.every((a) => /^(GET \/api\/session|POST \/api\/register(\/confirm|\/resend)?|POST \/api\/login)$/.test(a)), askedAfter.join(' | '));
    await d.v.page.fill('#gate-confirmcode', codeFor('poll.signup@guest.test') || '000000');
    await d.v.page.click('#gate-submit');
    await d.v.page.waitForSelector(`#chat-list [data-chat="${d.chat}"]`, { timeout: 15_000 }).catch(() => null);
    const account = await store.getUserByEmail('poll.signup@guest.test');
    const owned = account ? (await store.rawQuery('SELECT id FROM chats WHERE user_id = $1', [account.id])).map((r) => r.id) : [];
    check('  the code given: the account is in, with the guest\'s conversation', !!d.chat && owned.includes(d.chat), JSON.stringify({ chat: d.chat, owned }));
  } finally {
    await switchBack();
  }
  await d.v.context.close();
});

// ── 9c. every menu a guest can open (fix round 1, Important 1) ──────
await part('every menu a guest can open, every item pressed: "Sign up free" where it needs an account, and nothing refused', async () => {
  const v = await visit();
  const { page } = v;
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#app:not([hidden])', { timeout: 15_000 }).catch(() => null);
  openrouter.queue({ text: 'Hello from the guest stand-in.' });
  await typeAndSend(page, 'A conversation to try every menu on.');
  await answered(page, 'Hello from the guest stand-in.');
  await page.waitForTimeout(900);
  // Its try given back, so the box, its + and its mode are there to press too.
  const sweeper = (await store.rawQuery("SELECT id FROM users WHERE role = 'guest' ORDER BY created_at DESC LIMIT 1"))[0]?.id;
  await store.rawQuery('DELETE FROM rate_limits WHERE bucket = $1', [`guestmsg:user:${sweeper}`]);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input:visible', { timeout: 15_000 }).catch(() => null);
  // Every error toast, as it comes and goes; every page a press opens in a new tab, closed at once.
  await page.evaluate(() => {
    window.__errorToasts = [];
    new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) if (node instanceof Element && node.classList.contains('toast--error')) window.__errorToasts.push(node.textContent);
    }).observe(document.body, { childList: true, subtree: true });
  });
  const popups = [];
  v.context.on('page', (p) => {
    popups.push(p.url());
    p.close().catch(() => {});
  });
  const nudgeOpen = () => page.evaluate(() => !!document.querySelector('#guest-nudge[open]'));
  const settle = async () => {
    await page.waitForTimeout(450);
    const nudge = await nudgeOpen();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    await page.evaluate(() => {
      document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close());
      for (const id of ['row-menu']) document.getElementById(id)?.setAttribute('hidden', '');
      document.querySelectorAll('.menu--sub').forEach((m) => m.setAttribute('hidden', ''));
    });
    return nudge;
  };
  const chatId = (await store.rawQuery("SELECT c.id FROM chats c JOIN users u ON u.id = c.user_id WHERE u.role = 'guest' ORDER BY c.created_at DESC LIMIT 1"))[0]?.id;
  // A menu's items by their words, then one pressed by its place, the menu opened afresh each time.
  const itemsOf = async (open) => {
    await backToChat();
    await open();
    await page.waitForTimeout(250);
    const labels = await page.evaluate(() => [...document.querySelectorAll('#row-menu .menu__item')].map((b) => b.querySelector('span')?.textContent.trim() || ''));
    await settle();
    return labels;
  };
  // Back to the conversation, wherever a press left the screen (a page opened over it, say).
  const backToChat = async () => {
    await page.evaluate((id) => /** @type {HTMLElement | null} */ (document.querySelector(`#chat-list [data-chat="${id}"] .chat-item`))?.click(), chatId);
    await page.waitForTimeout(500);
  };
  // What a press did: true when it said "Sign up free", false when it did not, or what stopped it.
  const press = async (open, label) => {
    try {
      await backToChat();
      await open();
      await page.waitForTimeout(250);
      await page.evaluate((wanted) => /** @type {HTMLElement | undefined} */ ([...document.querySelectorAll('#row-menu .menu__item')].find((b) => b.querySelector('span')?.textContent.trim() === wanted))?.click(), label);
      return await settle();
    } catch (err) {
      await settle().catch(() => {});
      return `not reached: ${String(err?.message || err).split('\n')[0].slice(0, 60)}`;
    }
  };
  const openTitleMenu = () => page.click('#chat-menu');
  const openRowMenu = async () => {
    await page.hover(`#chat-list [data-chat="${chatId}"]`).catch(() => {});
    await page.click(`#chat-list [data-chat="${chatId}"] .chat-row__menu`);
  };
  const blockedWords = ['Schedule', 'Copy share link', 'Change project'];
  const nudgedBy = {};
  const leaveFor = ['Archive', 'Delete'];
  for (const [name, open] of [['the conversation menu', openTitleMenu], ["the list's row menu", openRowMenu]]) {
    const labels = await itemsOf(open);
    for (const label of labels.filter((l) => !leaveFor.includes(l))) nudgedBy[`${name}: ${label}`] = await press(open, label);
  }
  const blockedPressed = Object.entries(nudgedBy).filter(([key]) => blockedWords.some((w) => key.endsWith(`: ${w}`)));
  check('the conversation menus: Schedule, Copy share link and Change project each say "Sign up free"', blockedPressed.length >= 4 && blockedPressed.every(([, nudged]) => nudged === true), JSON.stringify(nudgedBy));
  check('  and what a guest may do there does, and says nothing of signing up', Object.entries(nudgedBy).filter(([key]) => !blockedWords.some((w) => key.endsWith(`: ${w}`))).every(([, nudged]) => nudged === false), JSON.stringify(nudgedBy));
  await backToChat();

  // The rail, the box's own buttons, the model chip and Settings' shortcut.
  const rail = {};
  for (const id of ['open-projects', 'open-artifacts', 'open-automations', 'open-bots', 'attach', 'policy-chip']) {
    await page.click(`#${id}`);
    rail[id] = await settle();
  }
  await page.keyboard.press('Control+Shift+Comma');
  rail.settingsShortcut = await settle();
  check('the rail, the + menu, the mode and Settings\' shortcut each say "Sign up free"', Object.values(rail).every(Boolean), JSON.stringify(rail));
  await page.click('#open-search');
  const search = await page.evaluate(() => !!document.querySelector('dialog[open]'));
  await settle();
  await page.click('#model-chip');
  await page.waitForSelector('#models[open] .model-card', { timeout: 8000 }).catch(() => null);
  const picker = await page.evaluate(() => !!document.querySelector('#models[open]'));
  await settle();
  check('  search and the model picker open as they do for anybody', search && picker, JSON.stringify({ search, picker }));

  // A file pasted into the box, and feedback on an answer: an account's too.
  const uploadsBefore = v.asked.filter((a) => /\/api\/attachments/.test(a)).length;
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(['hello'], 'note.txt', { type: 'text/plain' }));
    document.getElementById('input')?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const pasted = await settle();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', 'A long pasted text. '.repeat(400));
    document.getElementById('input')?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(500);
  const card = await page.evaluate(() => !!document.querySelector('#attachments .stage, #attachments [data-name]'));
  await backToChat();
  await page.evaluate(() => /** @type {HTMLElement | null} */ (document.querySelector('#messages .msg__action--feedback'))?.click());
  const feedback = await settle();
  check('a file pasted says "Sign up free" and is not sent; a long paste is not made a file; feedback on an answer says "Sign up free"', pasted && !card && feedback && v.asked.filter((a) => /\/api\/attachments/.test(a)).length === uploadsBefore, JSON.stringify({ pasted, card, feedback }));

  // The account menu: every row, and every row of its two submenus.
  const accountRow = async (row, sub = null) => {
    // The button opens and closes it: pressed again if a menu left open closed instead.
    for (let i = 0; i < 2; i += 1) {
      await page.evaluate(() => document.getElementById('account-button')?.click());
      if (await page.waitForSelector(`.plusmenu--account [data-row="${row}"]`, { timeout: 1500 }).then(() => true, () => false)) break;
    }
    await page.click(`.plusmenu--account [data-row="${row}"]`);
    await page.waitForTimeout(300);
    if (sub) await page.evaluate((wanted) => /** @type {HTMLElement | undefined} */ ([...document.querySelectorAll('.plusmenu [role^="menuitem"]')].find((n) => n.dataset.row === wanted || n.textContent.includes(wanted)))?.click(), sub);
    await page.waitForTimeout(400);
  };
  await accountRow('signup');
  const toSignUp = await page.evaluate(() => !document.getElementById('gate')?.hidden && !document.getElementById('gate-username')?.hidden);
  await page.click('#gate-guest');
  await accountRow('signin');
  const toSignIn = await page.evaluate(() => !document.getElementById('gate')?.hidden && document.getElementById('gate-submit')?.textContent.trim() === 'Sign in');
  await page.click('#gate-guest');
  await page.waitForTimeout(300);
  check('Sign up free and Sign in open the sign-in page in that mode, and "Back to the chat" comes back', toSignUp && toSignIn && (await shown(page, '#guest-bar')), JSON.stringify({ toSignUp, toSignIn }));
  await accountRow('language', 'English');
  await settle();
  await accountRow('quickstart');
  const guide = await page.evaluate(() => ({ open: !!document.querySelector('#onboarding[open]'), text: document.getElementById('onb-body')?.textContent.replace(/\s+/g, ' ').trim() || '', signUp: document.querySelector('#onb-body [data-guest-signup]')?.textContent.trim() || '', boxes: document.querySelectorAll('#onb-body input').length }));
  check('Quick start, opened by a guest: its key step says a guest needs no key, with Sign up free and no key box', guide.open && guide.text.includes('As a guest you need no key: a free model answers your one message.') && guide.signUp === 'Sign up free' && guide.boxes === 0, JSON.stringify(guide));
  await settle();
  await accountRow('changelog');
  const changes = await page.evaluate(() => [...document.querySelectorAll('dialog[open]')].map((d) => d.id));
  check('View changelog opens the list of what changed', changes.length === 1, JSON.stringify(changes));
  await settle();
  for (const sub of ['about', 'usage', 'privacy', 'terms', 'shortcuts']) {
    await accountRow('learn', sub);
    await settle();
  }
  check('  Learn more: the about page and the shortcuts open here; the policies open in a new tab', popups.length >= 3, JSON.stringify(popups));

  // Archive, then back from the Archive page; then Delete, pressed twice as it asks.
  await press(openRowMenu, 'Archive');
  await page.click('#open-archive');
  await page.waitForSelector(`[data-restore="${chatId}"]`, { timeout: 8000 }).catch(() => null);
  const archived = await page.evaluate((id) => !!document.querySelector(`[data-restore="${id}"]`), chatId);
  await page.click(`[data-restore="${chatId}"]`).catch(() => {});
  await page.waitForTimeout(800);
  check('Archive puts it on the Archive page, and Restore brings it back', archived && (await shown(page, `#chat-list [data-chat="${chatId}"]`)), String(archived));
  await openRowMenu();
  await page.waitForTimeout(250);
  for (let i = 0; i < 2; i += 1) {
    await page.evaluate(() => /** @type {HTMLElement | undefined} */ ([...document.querySelectorAll('#row-menu .menu__item')].find((b) => /Delete|Really delete/.test(b.textContent)))?.click());
    await page.waitForTimeout(400);
  }
  await page.waitForTimeout(600);
  check('  and Delete deletes it', !(await store.rawQuery('SELECT id FROM chats WHERE id = $1', [chatId])).length);

  const errorToasts = await page.evaluate(() => window.__errorToasts);
  check('every press: nothing a guest is refused was asked, and no error was shown', v.refused.length === 0 && errorToasts.length === 0 && v.errors.length === 0, JSON.stringify({ refused: v.refused, errorToasts, errors: v.errors }).slice(0, 500));
  await v.context.close();
});

// ── 10. the administrators' switch ─────────────────────────────────
await part('the administrators\' switch: on, off or as the settings say, with today\'s figures', async () => {
  const v = await visit();
  await v.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await v.page.waitForSelector('#guest-signin', { state: 'visible', timeout: 15_000 });
  await v.page.click('#guest-signin');
  await v.page.fill('#gate-email', 'owner@guest.test');
  await v.page.fill('#gate-password', PASSWORD);
  await v.page.click('#gate-submit');
  await v.page.waitForSelector('#model-chip:visible', { timeout: 15_000 }).catch(() => null);
  await closeDialogs(v.page);
  await v.page.click('#account-button');
  await v.page.waitForTimeout(250);
  await v.page.click('.plusmenu--account [data-row="settings"]');
  await v.page.waitForSelector('#settings[open]', { timeout: 5000 });
  await v.page.click('#tab-admin');
  await v.page.waitForSelector('#admin-guests [name="guest-mode"]', { timeout: 8000 }).catch(() => null);
  const panel = await v.page.evaluate(() => ({
    shown: !!document.getElementById('admin-guests') && !document.getElementById('admin-guests').closest('[hidden]'),
    choices: [...document.querySelectorAll('#admin-guests [name="guest-mode"]')].map((r) => `${r.value}:${r.checked}`),
    legend: document.querySelector('#admin-guests legend')?.textContent.trim() || '',
    text: document.getElementById('admin-guests')?.textContent.replace(/\s+/g, ' ') || '',
  }));
  check('Settings → Administration has a Guests section: three choices, as the settings say chosen', panel.shown && JSON.stringify(panel.choices) === JSON.stringify(['settings:true', 'on:false', 'off:false']) && !!panel.legend, JSON.stringify(panel).slice(0, 300));
  check('  it says guests are on now, one message each, and today\'s guest messages', /on now/i.test(panel.text) && /one message/i.test(panel.text) && /guest messages today/i.test(panel.text), panel.text.slice(0, 300));
  await v.page.check('#admin-guests [name="guest-mode"][value="off"]');
  await v.page.waitForTimeout(800);
  const after = await v.page.evaluate(() => document.getElementById('admin-guests')?.textContent.replace(/\s+/g, ' ') || '');
  check('  Off: saved at once and said', /off now/i.test(after) && (await store.getSetting('guest_mode'))?.on === false, after.slice(0, 200));
  const visitor = await visit();
  await visitor.page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await visitor.page.waitForSelector('#gate:not([hidden])', { timeout: 15_000 }).catch(() => null);
  check('  and a visitor now gets the sign-in page', (await shown(visitor.page, '#gate')) && !(await shown(visitor.page, '#guest-bar')));
  await visitor.context.close();
  await v.page.check('#admin-guests [name="guest-mode"][value="settings"]');
  await v.page.waitForTimeout(800);
  check('  "As the server\'s settings say" clears the choice', (await store.getSetting('guest_mode')) == null);
  const activity = (await store.listAudit(owner.id, 20)).filter((e) => e.kind === 'guest_mode_changed').length;
  check('  each change is in the security record', activity === 2, String(activity));
  // A provider's icon this suite's stand-in network has none of answers 404, as it does with no network: not a refusal.
  const refusedHere = v.refused.filter((r) => !/^GET \/api\/favicon\/\S+ 404$/.test(r));
  check('  nothing refused, no error', refusedHere.length === 0 && v.errors.length === 0, JSON.stringify({ refused: refusedHere, errors: v.errors }).slice(0, 300));
  await v.context.close();
});

check('nothing in this suite reached Cloudflare from the server', serverToCloudflare.length === 0, serverToCloudflare.join(' '));

await browser.close();
await new Promise((r) => server.close(r));
realLog(failures === 0 ? `\n\x1b[32mGuests in the browser hold, in a real browser: ${passed} checks.\x1b[0m\n` : `\n\x1b[31m${failures} check(s) failed, ${passed} passed.\x1b[0m\n`);
process.exit(failures === 0 ? 0 : 1);

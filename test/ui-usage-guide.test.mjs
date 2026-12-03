/**
 * The Usage page and the getting-started guide, in a real browser (owner, 2026-11-06):
 * one line for all the free requests, what each provider without a usage API can still
 * tell, the day under the pointer, and a key got and a model chosen inside the guide —
 * the key first, then the model picked for it, no Skip before both (owner, 2026-11-30).
 *
 *   node test/ui-usage-guide.test.mjs
 *   USAGE_SHOTS=folder node test/ui-usage-guide.test.mjs   pictures of what it saw
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.ENCRYPTION_KEY ||= 'ui-usage-test-encryption-key';
process.env.SESSION_SECRET ||= 'ui-usage-test-session-secret';
process.env.KEY_CHECKS = 'off';
process.env.DATA_DIR = path.join(os.tmpdir(), 'ai-remote-ui-usage-test');
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
delete process.env.VERCEL;

const realLog = console.log;
console.log = (...args) => {
  if (typeof args[0] === 'string' && /confirmation code|─────/.test(args[0])) return;
  realLog(...args);
};

const SHOTS = process.env.USAGE_SHOTS || null;
const { initStore } = await import('../server/store/index.js');
const store = await initStore();
const { createApp } = await import('../server/app.js');
const { hashPassword } = await import('../server/crypto.js');
const { setPrefs } = await import('../server/settings.js');
const PORT = 5200;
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
const section = (name) => realLog(`\n\x1b[1m${name}\x1b[0m`);
const check = (label, ok, detail = '') => {
  if (!ok) failures += 1;
  realLog(`  ${ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
};

const password = 'a-long-enough-password';
await store.createUser({ id: 'u-usage', email: 'usage@test.local', name: 'Usage', username: 'usage.person', passwordHash: await hashPassword(password), role: 'user' });
// Agreed to the documents as they are now, as at sign-up: nothing of CoArena's is chosen for an account until it agrees to
// privacy-2026-12-03 (the owner, 2026-12-03, "Chờ đồng ý trang mới"; settings.js providerStatus).
const { LEGAL } = await import('../server/legal.js');
await store.recordAudit('u-usage', { kind: 'consent_given', detail: { notice: LEGAL.notice, terms: LEGAL.terms, usage: LEGAL.usage } });
// The notice that the shared model keys are for guests (Task 5b) is answered here, as the guide is: its own section below shows it.
await setPrefs('u-usage', { language: 'en', onboarded: true, sharedKeyNoticeSeen: true });

const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));
const shot = async (name) => {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
// The interface's words, to read the guide against, in both languages.
const WORDS = { en: (await import('../public/js/locales/en.js')).en, vi: (await import('../public/js/locales/vi.js')).vi };
const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (hole, key) => (key in vars ? vars[key] : hole));
// Step 2 of the guide as it reads in a language: the interface switched, then Back and Continue to draw it again
// (what was kept on step 1 stays kept), and English and step 2 again after.
async function step2In(lang, waitFor) {
  const redraw = async () => {
    await page.click('#onb-back');
    await page.waitForTimeout(150);
    await page.click('#onb-next');
  };
  await page.evaluate(async (wanted) => (await import('/js/i18n.js')).setLanguage(wanted), lang);
  await redraw();
  await page.waitForSelector(waitFor, { timeout: 8000 }).catch(() => {});
  const text = await page.evaluate(() => document.getElementById('onb-body').textContent.replace(/\s+/g, ' '));
  await page.evaluate(async () => (await import('/js/i18n.js')).setLanguage('en'));
  await redraw();
  await page.waitForSelector(waitFor, { timeout: 8000 }).catch(() => {});
  return { text };
}
await page.route('**/api/models/news*', (route) => (route.request().method() === 'GET' ? route.fulfill({ contentType: 'application/json', body: '{"model":null}' }) : route.continue()));
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#gate:not([hidden])');
await page.fill('#gate-email', 'usage@test.local');
await page.fill('#gate-password', password);
await page.click('#gate-submit');
await page.waitForSelector('#model-chip');
await page.waitForTimeout(500);
await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));

section('the guide: a key, step by step, first');
{
  await page.evaluate(() => document.getElementById('open-onboarding')?.click());
  await page.waitForSelector('#onboarding[open]');
  // It opens on the key: step 1, nothing to press first.
  await page.waitForSelector('.onbk__card');
  await page.waitForTimeout(150);
  const seen = await page.evaluate(() => ({
    cards: [...document.querySelectorAll('.onbk__card')].map((card) => card.dataset.keyProvider),
    on: document.querySelector('.onbk__card.is-on')?.dataset.keyProvider,
    steps: document.querySelectorAll('.onbk__step').length,
    link: document.querySelector('[data-key-get]')?.href,
    newTab: document.querySelector('[data-key-get]')?.target,
    video: !document.getElementById('onb-media').hidden,
    drawing: !!document.querySelector('.onbk__page'),
    clip: (() => {
      const v = document.querySelector('.onbk__video video');
      return v && { sources: [...v.querySelectorAll('source')].map((x) => `${x.getAttribute('src')} ${x.getAttribute('type')}`), poster: v.getAttribute('poster'), muted: v.muted, loop: v.loop, inline: v.hasAttribute('playsinline'), name: v.getAttribute('aria-label'), playing: !v.paused, caption: !!document.querySelector('.onbk__sample, .onbk__clip figcaption') };
    })(),
    box: document.querySelector('[data-key-box]')?.tagName,
    step: document.querySelector('#onb-steps [aria-current="step"]')?.dataset.step,
    tags: [...document.querySelectorAll('.onbk__card')].map((card) => card.querySelector('.onb__tag')?.textContent || ''),
    tagSeen: (() => {
      const tag = document.querySelector('.onbk__card .onb__tag');
      const name = tag?.closest('.onbk__card')?.querySelector('strong');
      if (!tag || !name) return null;
      const style = getComputedStyle(tag);
      const t = tag.getBoundingClientRect();
      const n = name.getBoundingClientRect();
      return { right: t.left >= n.right, sameRow: Math.abs((t.top + t.bottom) / 2 - (n.top + n.bottom) / 2) < 8, filled: style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== getComputedStyle(tag.closest('.onbk__card')).backgroundColor, bold: Number(style.fontWeight) >= 600 };
    })(),
    others: document.querySelector('[data-key-others]')?.getAttribute('href'),
    othersTab: document.querySelector('[data-key-others]')?.target,
    skip: !document.getElementById('onb-skip').hidden,
    next: document.getElementById('onb-next').className,
    get: document.querySelector('[data-key-get]')?.className,
    shut: [...document.querySelectorAll('#onb-steps [data-step]')].filter((b) => /** @type {HTMLButtonElement} */ (b).disabled).map((b) => /** @type {HTMLElement} */ (b).dataset.step),
  }));
  // The controller's ruling (fix round 1): nobody reaches Skip by the tabs without passing step 2.
  check('the tabs past step 2 are shut until step 2 is passed with Continue', seen.shut.join() === '3,4,5,6,7', seen.shut.join());
  await page.locator('#onb-steps [data-step="3"]').click({ force: true }).catch(() => {});
  await page.waitForTimeout(200);
  check('  pressing one does nothing: still step 1, and no Skip', await page.evaluate(() => document.querySelector('#onb-steps [aria-current="step"]')?.dataset.step === '1' && document.getElementById('onb-skip').hidden));
  await page.locator('#onb-steps [data-step="1"]').click();
  await page.waitForTimeout(150);
  // Google, and every provider in the table (provider-facts.js): the next one is offered without an edit here.
  const { PROVIDER_FACTS } = await import('../public/js/provider-facts.js');
  check('it offers every provider, Google and the table\'s', seen.cards.slice().sort().join() === ['google', ...PROVIDER_FACTS.map((fact) => fact.id)].sort().join(), seen.cards.join());
  check('step 1, starting from the one the best free model runs on', seen.step === '1' && seen.cards[0] === 'openrouter' && seen.on === 'openrouter', JSON.stringify(seen));
  check('  the suggested provider, and only it, carries the "Suggested" tag, at the right of its name, filled and bold', seen.tags[0] === 'Suggested' && seen.tags.slice(1).every((tag) => tag === '') && seen.tagSeen?.right && seen.tagSeen.sameRow && seen.tagSeen.filled && seen.tagSeen.bold, JSON.stringify([seen.tags, seen.tagSeen]));
  check('  "Other providers →" opens the docs\' page of every provider, by its file, in a new tab', seen.others === '/docs/keys/index.html#en' && seen.othersTab === '_blank' && (await (await fetch(`http://127.0.0.1:${PORT}/docs/keys/index.html`)).status) === 200, String(seen.others));
  check('  no Skip on step 1, and getting the key is the button to press, not Continue', !seen.skip && /btn--primary/.test(seen.get || '') && /btn--ghost/.test(seen.next) && !/btn--primary/.test(seen.next), JSON.stringify([seen.get, seen.next]));
  check('five steps from its page to the key pasted back', seen.steps === 5, String(seen.steps));
  check('a real link, opening in a new tab', /^https:\/\/openrouter\.ai\/settings\/keys/.test(seen.link) && seen.newTab === '_blank', seen.link);
  check('no clip of somebody typing a key', !seen.video);
  check('the real page as a video, not a drawing, and one box to paste into', !seen.drawing && seen.box === 'INPUT');
  // MP4 first (iOS Safari plays it); the WebM recorded before stays as the fallback until the key clips are recorded again.
  check('  OpenRouter\'s video: its own MP4, muted, looping, inline, still frame first, named', seen.clip?.sources.join() === '/onboarding/keys/openrouter.mp4 video/mp4' && seen.clip.poster === '/onboarding/keys/openrouter.jpg' && seen.clip.muted && seen.clip.loop && seen.clip.inline && /OpenRouter/.test(seen.clip.name || ''), JSON.stringify(seen.clip));
  check('  and carries no visible caption under the video', seen.clip?.caption === false, String(seen.clip?.caption));
  await shot('guide-keys');
  await page.click('.onbk__card[data-key-provider="google"]');
  await page.waitForTimeout(100);
  check('another provider has its own steps', await page.evaluate(() => /aistudio\.google\.com\/apikey/.test(document.querySelector('[data-key-get]').href) && /Create API key/.test(document.querySelector('.onbk__steps').textContent)));
  // Until the key clips are recorded as MP4 the browser falls back to the WebM, and the clip stays.
  await page.waitForFunction(() => /\.(mp4|webm)$/.test(document.querySelector('.onbk__video video')?.currentSrc || ''), null, { timeout: 5000 }).catch(() => {});
  const fallback = await page.evaluate(() => ({ playing: document.querySelector('.onbk__video video')?.currentSrc || '', hidden: !!document.querySelector('.onbk__clip[hidden]') }));
  check('  with no MP4 yet, the WebM plays and the clip is not hidden', /\/onboarding\/keys\/google\.webm$/.test(fallback.playing) && !fallback.hidden, JSON.stringify(fallback));
  check('  Google\'s video (its one file, the WebM: its page refuses a script-driven window), and the new key\'s first letters in the step', await page.evaluate(() => document.querySelectorAll('.onbk__video video source').length === 1 && /keys\/google\.webm$/.test(document.querySelector('.onbk__video video source').getAttribute('src')) && /AQ\./.test(document.querySelector('.onbk__steps').textContent) && !/AIza/.test(document.querySelector('.onbk__steps').textContent)));
  await page.click('.onbk__card[data-key-provider="orcarouter"]');
  await page.waitForTimeout(100);
  check('  OrcaRouter\'s video, and what to do at the free plan\'s key limit', await page.evaluate(() => /keys\/orcarouter\.mp4$/.test(document.querySelector('.onbk__video video source').getAttribute('src')) && /delete a key you no longer use/.test(document.querySelector('.onbk__steps').textContent)));
  // Motion is unwelcome: the still frame waits behind a play button, and the person decides.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.click('.onbk__card[data-key-provider="openrouter"]');
  await page.waitForTimeout(250);
  const still = await page.evaluate(() => ({ paused: document.querySelector('.onbk__video video').paused, label: document.querySelector('[data-key-play]').getAttribute('aria-label') }));
  check('  reduced motion: the poster, paused, with a Play button', still.paused && /Play/.test(still.label), JSON.stringify(still));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.click('.onbk__card[data-key-provider="openrouter"]');

  section('the guide: keys one at a time, checked as they are pasted');
  // The intake route answers by key, so the flow is the page's and the answers are the server's own words.
  const asks = [];
  let release;
  const heldGate = new Promise((r) => (release = r));
  const saved = { kind: 'provider', id: 'openrouter', moved: false, from: 'openrouter' };
  const answers = {
    'sk-or-v1-good-0001': { saved },
    'sk-or-v1-typed-0002-xxxxxxxxxxxxxxxxxxxx': { saved },
    'sk-or-v1-enter-0003': { saved },
    'sk-orca-moved-0004': { saved: { kind: 'provider', id: 'orcarouter', moved: true, from: 'openrouter' } },
    'sk-or-v1-refused-0005': { status: 400, error: 'OpenRouter refused that key. Check that it was copied whole and has not been revoked.' },
    'sk-or-v1-held-0007': { saved },
    'sk-or-v1-held-0011': { saved },
    'sk-or-v1-multi-0008': { saved },
    'sk-or-v1-label-0010': { saved },
    'sk-or-v1-same-0006': { status: 400, error: 'That key belongs to the same OpenRouter account as key 1. One account, one key: two keys of one account share its limits, so the second is no fallback. Add a key from another OpenRouter account.' },
  };
  await page.route('**/api/providers/intake', async (route) => {
    const sent = route.request().postDataJSON();
    asks.push(sent.apiKey);
    await new Promise((r) => setTimeout(r, 350));
    if (/held/.test(sent.apiKey)) await heldGate;
    const answer = answers[sent.apiKey] || { status: 400, error: 'Nobody knows that key.' };
    if (answer.error) return route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify({ error: answer.error }) });
    return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ providers: { openrouter: { configured: true, own: true, keys: [{ position: 1, hint: '…0001' }] } }, saved: { ...answer.saved, account: null, paid: null }, suggestion: null }) });
  });
  const paste = (text) =>
    page.evaluate((value) => {
      const box = document.querySelector('[data-key-box]');
      box.focus();
      const data = new DataTransfer();
      data.setData('text/plain', value);
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);
  const rows = () =>
    page.evaluate(() => ({
      boxes: document.querySelectorAll('[data-key-box]').length,
      done: [...document.querySelectorAll('[data-key-done]')].map((el) => el.value),
      add: !!document.querySelector('[data-key-add]'),
      textarea: !!document.querySelector('.onbk textarea'),
      focused: document.activeElement?.hasAttribute('data-key-box') || false,
      live: document.querySelector('[data-key-live]')?.textContent.trim(),
      liveRole: document.querySelector('[data-key-live]')?.getAttribute('aria-live'),
      text: document.querySelector('.onbk__keys')?.textContent.replace(/\s+/g, ' '),
    }));
  const first = await rows();
  check('one empty box and no Add button or multi-line field', first.boxes === 1 && !first.add && !first.textarea && first.done.length === 0, JSON.stringify(first));
  check('  the box has a label, and the line on how keys are kept is under it, no one-key rule', await page.evaluate(() => { const box = document.querySelector('[data-key-box]'); const safe = document.querySelector('.onbk__safe'); return !!box.labels?.[0]?.textContent.trim() && !!safe && /encrypted/i.test(safe.textContent) && !!(box.compareDocumentPosition(safe) & Node.DOCUMENT_POSITION_FOLLOWING) && !/one key per account/i.test(document.getElementById('onboarding').textContent); }));
  await paste('sk-or-v1-good-0001');
  await page.waitForFunction(() => /Checking the key/.test(document.querySelector('.onbk__keys')?.textContent || ''), null, { timeout: 3000 });
  check('a pasted key is checked at once, with no press: "Checking the key…"', asks.length === 1 && asks[0] === 'sk-or-v1-good-0001', asks.join());
  await page.waitForFunction(() => document.querySelectorAll('[data-key-done]').length === 1, null, { timeout: 5000 });
  await page.waitForTimeout(250);
  const added = await rows();
  check('  good: ✓ Added, the box locks (showing only the end of the key) and a new empty box appears', /✓ Added/.test(added.text) && added.done.length === 1 && added.done[0] === '…0001' && added.boxes === 1, JSON.stringify(added));
  check('  focus is in the new box, and the result is announced politely', added.focused && added.liveRole === 'polite' && /Added/.test(added.live), JSON.stringify(added));
  {
    // A key kept: Continue is the button to press now, and the guide has not moved on by itself.
    const after = await page.evaluate(() => ({ next: document.getElementById('onb-next').className, get: document.querySelector('[data-key-get]')?.className, step: document.querySelector('#onb-steps [aria-current="step"]')?.dataset.step, done: !!document.querySelector('#onb-body .onb__state.is-done') }));
    check('  once a key checks out, Continue becomes the highlighted button; it stays on step 1', /btn--primary/.test(after.next) && /btn--ghost/.test(after.get || '') && after.step === '1' && after.done, JSON.stringify(after));
  }
  await shot('guide-keys-one');
  await paste('sk-orca-moved-0004');
  await page.waitForFunction(() => document.querySelectorAll('[data-key-done]').length === 2, null, { timeout: 5000 });
  const movedTo = await rows();
  check("another provider's key: says it is theirs and was added there", /That is an OrcaRouter key — added to OrcaRouter/.test(movedTo.text) && movedTo.boxes === 1, movedTo.text);
  await paste('sk-or-v1-refused-0005');
  await page.waitForFunction(() => document.querySelector('[data-key-box]')?.getAttribute('aria-invalid') === 'true', null, { timeout: 5000 });
  await page.waitForTimeout(200);
  const refused = await rows();
  check('a refused key turns the box red with the provider\'s reason, and no new box appears', /refused that key/.test(refused.text) && refused.boxes === 1 && refused.done.length === 2 && /refused that key/.test(refused.live), JSON.stringify(refused));
  check('  the red is on the box itself, and the reason is tied to it', await page.evaluate(() => { const box = document.querySelector('[data-key-box]'); const why = document.getElementById((box.getAttribute('aria-describedby') || 'none').split(' ')[0]); return box.closest('.onbk__row').classList.contains('is-bad') && !!why && /refused/.test(why.textContent); }));
  await paste('sk-or-v1-same-0006');
  await page.waitForFunction(() => /One account, one key/.test(document.querySelector('.onbk__keys')?.textContent || ''), null, { timeout: 5000 });
  check("OpenRouter's second key from one account: refused with the one-key-per-account sentence, nothing locked", (await rows()).done.length === 2);
  // Typed, not pasted: a pause, then the check — and Enter does not wait.
  asks.length = 0;
  await page.fill('[data-key-box]', 'sk-or-v1-typed-0002-xxxxxxxxxxxxxxxxxxxx');
  await page.waitForTimeout(400);
  check('typed: nothing is asked while the person may still be typing', asks.length === 0, asks.join());
  await page.waitForFunction(() => document.querySelectorAll('[data-key-done]').length === 3, null, { timeout: 6000 });
  check('  and after a pause the key is checked and added', asks.join() === 'sk-or-v1-typed-0002-xxxxxxxxxxxxxxxxxxxx', asks.join());
  await page.fill('[data-key-box]', 'sk-or-v1-enter-0003');
  await page.press('[data-key-box]', 'Enter');
  await page.waitForTimeout(150);
  check('typed, then Enter: checked at once', asks.includes('sk-or-v1-enter-0003') && /Checking the key/.test((await rows()).text), asks.join());
  await page.waitForFunction(() => document.querySelectorAll('[data-key-done]').length === 4, null, { timeout: 6000 });
  // Typing a partial key, with pauses between: nothing is sent (each check costs one of the hourly twenty).
  asks.length = 0;
  for (const bit of ['sk-or-v1-abc', 'defg', 'hijk']) {
    await page.type('[data-key-box]', bit);
    await page.waitForTimeout(1100);
  }
  check('typing a partial key with pauses sends nothing', asks.length === 0, asks.join());
  await page.fill('[data-key-box]', '');
  // A paste with a label in front takes the part that looks like a key.
  await paste('Key: sk-or-v1-label-0010');
  await page.waitForFunction(() => document.querySelectorAll('[data-key-done]').length === 5, null, { timeout: 6000 });
  check('a paste like "Key: sk-or-..." takes the part that looks like a key', asks.join() === 'sk-or-v1-label-0010', asks.join());
  // Several keys pasted: only the first goes, the rest are not left in the box, and it says so.
  asks.length = 0;
  await paste('sk-or-v1-multi-0008 sk-or-v1-multi-0009');
  await page.waitForFunction(() => document.querySelectorAll('[data-key-done]').length === 6, null, { timeout: 6000 });
  const many = await rows();
  check('several keys pasted: only the first is sent, the second is not in the box, and the line says so', asks.join() === 'sk-or-v1-multi-0008' && /Only the first key/.test(many.text) && (await page.evaluate(() => !document.querySelector('[data-key-box]').value.includes('0009'))), JSON.stringify({ asks, text: many.text }));
  check('  and a kept key shows on the provider card count', await page.evaluate(() => /1 key/i.test(document.querySelector('.onbk__card[data-key-provider="openrouter"]').textContent)));
  check('  the announcer lives outside the redrawn step, and each box points at the line on how keys are kept', await page.evaluate(() => { const live = document.querySelector('[data-key-live]'); return !!live && !document.getElementById('onb-key-guide').contains(live) && live.getAttribute('aria-live') === 'polite' && (document.querySelector('[data-key-box]').getAttribute('aria-describedby') || '').split(' ').includes('onbk-safe'); }));
  // Typing on during a held check keeps the characters, and the stale answer is ignored.
  asks.length = 0;
  await paste('sk-or-v1-held-0007');
  await page.waitForFunction(() => document.querySelector('[data-key-box]')?.getAttribute('aria-busy') === 'true', null, { timeout: 3000 });
  await page.type('[data-key-box]', 'xy');
  release();
  await page.waitForTimeout(900);
  const typedOn = await page.evaluate(() => ({ value: document.querySelector('[data-key-box]')?.value, locked: document.querySelectorAll('[data-key-done]').length, readonly: document.querySelector('[data-key-box]')?.readOnly, live: document.querySelector('[data-key-live]')?.textContent }));
  check('typing during a check keeps the keystrokes', typedOn.value === 'sk-or-v1-held-0007xy' && !typedOn.readonly, JSON.stringify(typedOn));
  check('  and the answer for the older value is ignored: nothing locked, nothing announced', typedOn.locked === 6 && !/Added/.test(typedOn.live || ''), JSON.stringify(typedOn));
  await page.fill('[data-key-box]', '');
  // An answer that comes after another provider was chosen is not announced.
  let release2;
  const gate2 = new Promise((r) => (release2 = r));
  await page.unroute('**/api/providers/intake');
  await page.route('**/api/providers/intake', async (route) => {
    await gate2;
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ providers: { openrouter: { configured: true, own: true, keys: [{ position: 1, hint: '…0001' }] } }, saved, suggestion: null }) });
  });
  await paste('sk-or-v1-late-0012');
  await page.waitForFunction(() => document.querySelector('[data-key-box]')?.getAttribute('aria-busy') === 'true', null, { timeout: 3000 });
  await page.click('.onbk__card[data-key-provider="google"]');
  release2();
  await page.waitForTimeout(500);
  const late = await page.evaluate(() => ({ live: document.querySelector('[data-key-live]')?.textContent, done: document.querySelectorAll('[data-key-done]').length, hint: document.querySelector('[data-key-box]')?.placeholder }));
  check('a check that ends after another provider was chosen is not shown or announced', late.done === 0 && !/Added/.test(late.live || ''), JSON.stringify(late));
  check("Google's box shows both key shapes in its hint", late.hint === 'AIza… or AQ.…', late.hint);
  await page.unroute('**/api/providers/intake');
  await shot('guide-keys-done');
}

section('the guide: seven steps, and the tabs scroll sideways when they do not fit');
{
  await page.evaluate(() => document.getElementById('onboarding').close());
  const rows = {};
  for (const width of [360, 768]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => document.getElementById('open-onboarding')?.click());
    await page.waitForSelector('#onboarding[open]');
    await page.waitForTimeout(400);
    const row = await page.evaluate(() => {
      const steps = document.getElementById('onb-steps');
      const style = getComputedStyle(steps);
      return {
        tabs: steps.querySelectorAll('[data-step]').length,
        overflow: steps.scrollWidth > steps.clientWidth + 1,
        overflowX: style.overflowX,
        track: style.scrollbarColor,
        pageSideways: document.documentElement.scrollWidth > window.innerWidth + 1,
        dialogSideways: document.getElementById('onboarding').scrollWidth > document.getElementById('onboarding').clientWidth + 1,
        first: steps.querySelector('[data-step="1"] .onb__dot-label')?.textContent,
        sixth: steps.querySelector('[data-step="6"] .onb__dot-label')?.textContent,
        seventh: steps.querySelector('[data-step="7"] .onb__dot-label')?.textContent,
      };
    });
    rows[width] = row;
    check(`${width}px: seven tabs, API key first, Automations & Bot sixth, First task last`, row.tabs === 7 && /API key/.test(row.first) && /Automations/.test(row.sixth) && /First task/.test(row.seventh), JSON.stringify(row));
    check(`${width}px: the row scrolls inside itself, on a transparent track`, row.overflow && /auto|scroll/.test(row.overflowX) && /(rgba\(0, 0, 0, 0\)|transparent)$/.test(row.track), JSON.stringify(row));
    check(`${width}px: the page itself never scrolls sideways`, !row.pageSideways && !row.dialogSideways, JSON.stringify(row));
    // Forward to the end and back: the current tab is whole in the row after each press.
    const whole = async () =>
      page.evaluate(() => {
        const steps = document.getElementById('onb-steps').getBoundingClientRect();
        const tab = document.querySelector('#onb-steps .is-current').getBoundingClientRect();
        return tab.left >= steps.left - 1 && tab.right <= steps.right + 1;
      });
    const lost = [];
    for (let n = 2; n <= 7; n += 1) {
      await page.click('#onb-next');
      await page.waitForTimeout(700);
      if (!(await whole())) lost.push(n);
    }
    for (let n = 6; n >= 1; n -= 1) {
      await page.click('#onb-back');
      await page.waitForTimeout(700);
      if (!(await whole())) lost.push(n);
    }
    check(`${width}px: the current tab is whole after every Next and Back`, lost.length === 0, `not whole at ${lost.join(', ')}`);
    await page.evaluate(() => document.getElementById('onboarding').close());
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  // Steps 3 to 7 (owner, 2026-11-30): a sentence each, its clip, and "Read more →" to a docs page that is there.
  await page.evaluate(() => document.getElementById('open-onboarding')?.click());
  await page.waitForSelector('#onboarding[open]');
  const intros = [];
  for (const n of [3, 4, 5, 6, 7]) {
    await page.click(`#onb-steps [data-step="${n}"]`);
    await page.waitForTimeout(150);
    intros.push(await page.evaluate(() => ({ title: document.querySelector('#onb-body .onb__title')?.textContent, paragraphs: document.querySelectorAll('#onb-body > p:not(.onb__more)').length, lists: document.querySelectorAll('#onb-body ul, #onb-body ol').length, more: document.querySelector('#onb-body [data-read-more]')?.getAttribute('href'), tab: document.querySelector('#onb-body [data-read-more]')?.target, clip: !document.getElementById('onb-media').hidden, skip: !document.getElementById('onb-skip').hidden })));
  }
  const landed = await Promise.all(intros.map(async (one) => (one.more ? (await fetch(`http://127.0.0.1:${PORT}${one.more.split('#')[0]}`)).status : 0)));
  check('steps 3 to 7: a sentence each, no list, its clip, and Skip', intros.every((one) => one.paragraphs === 1 && one.lists === 0 && one.clip && one.skip), JSON.stringify(intros));
  check('  each with "Read more →" to its docs page, in a new tab, in the reader\'s language, and every one of them is there', intros.every((one) => /^\/docs\/[a-z/]+\.html#en$/.test(one.more || '') && one.tab === '_blank') && landed.every((status) => status === 200), JSON.stringify([intros.map((one) => one.more), landed]));
  check('  step 6 is Automations & Bot', /carries on/.test(intros[3].title), intros[3].title);
  check('step 7 is the first task: three to try, and the last button finishes', await page.evaluate(() => document.querySelectorAll('.onb__try').length === 3 && /Done/.test(document.getElementById('onb-next').textContent)));
  await page.evaluate(() => document.getElementById('onboarding').close());
}

section('the guide\'s clips: sharp MP4s, bigger, beside the words, full size on a press (1.36.0)');
{
  const clipState = () =>
    page.evaluate(() => {
      const v = /** @type {HTMLVideoElement} */ (document.getElementById('onb-video'));
      const media = document.getElementById('onb-media').getBoundingClientRect();
      const title = document.querySelector('#onb-body .onb__title')?.getBoundingClientRect();
      const first = document.querySelector('#onb-body p')?.getBoundingClientRect();
      const next = document.getElementById('onb-next').getBoundingClientRect();
      const box = document.getElementById('onboarding').getBoundingClientRect();
      const seen = (r) => !!r && r.top >= box.top && r.bottom <= Math.min(box.bottom, innerHeight) && r.left >= 0 && r.right <= innerWidth;
      return {
        src: v.getAttribute('src'),
        poster: v.getAttribute('poster'),
        name: v.getAttribute('aria-label'),
        muted: v.muted,
        loop: v.loop,
        inline: v.hasAttribute('playsinline'),
        playing: !v.paused,
        hidden: document.getElementById('onb-media').hidden,
        caption: !!document.querySelector('#onb-media figcaption'),
        width: Math.round(media.width),
        height: Math.round(media.height),
        beside: !!title && title.left >= media.right - 1,
        words: seen(title) && seen(first),
        buttons: seen(next),
        full: document.querySelector('#onb-media .onb__full')?.getAttribute('aria-label') || '',
        across: Math.abs(media.width - document.getElementById('onb-body').getBoundingClientRect().width) <= 2,
        tabs: Math.round(document.getElementById('onb-steps').getBoundingClientRect().height),
      };
    });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => document.getElementById('open-onboarding')?.click());
  await page.waitForSelector('#onboarding[open]');
  await page.click('#onb-steps [data-step="3"]');
  await page.waitForTimeout(900);
  const one = await clipState();
  check('step 3 plays its clip as an MP4 named for what it shows, poster first, in the interface language', one.src === '/onboarding/en/search.mp4' && one.poster === '/onboarding/en/search.jpg' && !one.hidden, JSON.stringify(one));
  check('  muted, looping, inline, playing, with its accessible name and no caption', one.muted && one.loop && one.inline && one.playing && /^Illustration: /.test(one.name || '') && !one.caption, JSON.stringify(one));
  check('  bigger than before (up to 720 px), beside the words, the buttons in view', one.width >= 680 && one.width <= 720 && one.beside && one.words && one.buttons, JSON.stringify(one));
  for (const [step, name] of [[4, 'computer'], [5, 'autonomy'], [6, 'automations'], [7, 'first-task']]) {
    await page.click(`#onb-steps [data-step="${step}"]`);
    await page.waitForTimeout(120);
    check(`  step ${step} plays ${name}.mp4`, (await clipState()).src === `/onboarding/en/${name}.mp4`);
  }
  await page.click('#onb-steps [data-step="3"]');
  await page.waitForTimeout(400);

  // A press on the full-size button opens the clip in the lightbox, over the guide, with controls.
  check('  the full-size button is named', one.full === 'Watch the clip full size', one.full);
  await page.click('#onb-media .onb__full');
  await page.waitForSelector('.gallery.is-video video:not([hidden])');
  await page.waitForTimeout(500);
  const big = await page.evaluate(() => {
    const root = document.querySelector('.gallery');
    const v = /** @type {HTMLVideoElement} */ (root.querySelector('.gallery__video'));
    const r = v.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
      inGuide: root.parentElement?.id === 'onboarding',
      top: root.matches(':popover-open'),
      controls: v.controls,
      sources: [...v.querySelectorAll('source')].map((x) => x.getAttribute('src')),
      name: v.getAttribute('aria-label'),
      dialog: root.getAttribute('aria-label'),
      playing: !v.paused,
      reachable: hit === v,
      width: Math.round(r.width),
      label: root.querySelector('.gallery__label').textContent,
      tools: getComputedStyle(root.querySelector('.gallery__tools')).visibility,
      small: /** @type {HTMLVideoElement} */ (document.getElementById('onb-video')).paused,
      focus: document.activeElement?.className || '',
    };
  });
  check('  it opens full size in the lightbox, over the guide and inside it, not behind it', big.inGuide && big.top && big.reachable && big.width > one.width, JSON.stringify(big));
  check('  with the player\'s controls, the same file, the clip\'s name, playing; no words under it, no picture tools', big.controls && big.sources.join() === '/onboarding/en/search.mp4' && big.name === one.name && big.dialog === one.name && big.playing && big.label === '' && big.tools === 'hidden', JSON.stringify(big));
  check('  the small one waits meanwhile, and focus is on Close', big.small && /gallery__close/.test(big.focus), JSON.stringify(big));
  await page.keyboard.press('Tab');
  check('  Tab reaches the player', await page.evaluate(() => document.activeElement?.classList.contains('gallery__video')));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const back = await page.evaluate(() => ({
    gallery: !!document.querySelector('.gallery')?.isConnected,
    guide: /** @type {HTMLDialogElement} */ (document.getElementById('onboarding')).open,
    focus: document.activeElement?.className || '',
    playing: !(/** @type {HTMLVideoElement} */ (document.getElementById('onb-video')).paused),
    step: document.querySelector('#onb-steps [aria-current="step"]')?.dataset.step,
  }));
  check('  Escape closes the lightbox only: the guide stays on its step, focus back on the button, the clip playing again', !back.gallery && back.guide && back.step === '3' && /onb__full/.test(back.focus) && back.playing, JSON.stringify(back));
  // A press on the clip itself opens it too; Close closes it.
  await page.click('#onb-video');
  await page.waitForSelector('.gallery.is-video');
  await page.click('.gallery__close');
  await page.waitForTimeout(250);
  check('  a press on the clip itself opens it as well, and Close closes it', await page.evaluate(() => !document.querySelector('.gallery')?.isConnected && /** @type {HTMLDialogElement} */ (document.getElementById('onboarding')).open));
  // Without popovers (Safari before 17) it is a plain child of the guide, over the guide's own box, and it works.
  const bare = await page.evaluate(async () => {
    const proto = HTMLElement.prototype;
    const saved = Object.getOwnPropertyDescriptor(proto, 'showPopover');
    delete (/** @type {any} */ (proto)).showPopover;
    try {
      /** @type {HTMLElement} */ (document.querySelector('#onb-media .onb__full')).click();
      await new Promise((r) => setTimeout(r, 300));
      const root = document.querySelector('.gallery');
      const v = root.querySelector('.gallery__video');
      const r = v.getBoundingClientRect();
      return { inGuide: root.parentElement?.id === 'onboarding', popover: root.hasAttribute('popover'), reachable: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === v, width: Math.round(r.width) };
    } finally {
      Object.defineProperty(proto, 'showPopover', saved);
    }
  });
  check('  a browser without popovers has it inside the guide, over the guide\'s box, and it works', bare.inGuide && !bare.popover && bare.reachable && bare.width > 200, JSON.stringify(bare));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  // The sheet is widened only for a step with a clip: the key and the model keep lines that read.
  await page.click('#onb-steps [data-step="2"]');
  await page.waitForTimeout(200);
  const narrow = await page.evaluate(() => Math.round(document.getElementById('onboarding').getBoundingClientRect().width));
  await page.click('#onb-steps [data-step="3"]');
  await page.waitForTimeout(200);
  const wide = await page.evaluate(() => Math.round(document.getElementById('onboarding').getBoundingClientRect().width));
  check('  the sheet is wide for a step with a clip, and 860 px for one without', narrow === 860 && wide > 1000, `${narrow} / ${wide}`);
  await shot('guide-clip-1280x900');

  // A short laptop screen: the clip and the step's words both in view, the buttons too.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(400);
  const laptop = await clipState();
  // How tall the app's 15 px text is in the guide's frame: the clip shows a 736-px-wide box of the app
  // (the middle column at 1024 px; scripts/record-onboarding.mjs BOX).
  const text = Math.round((15 * laptop.width) / 736 * 10) / 10;
  check(`1280×720: the clip (${laptop.width}×${laptop.height}) beside the step's words, both in view, the buttons too; text in it about ${text} px`, laptop.beside && laptop.words && laptop.buttons && laptop.width >= 640 && text >= 13.5, JSON.stringify(laptop));
  await shot('guide-clip-1280x720');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  const phone = await clipState();
  check('390 px wide: the step names whole, the clip across the sheet, the step\'s title and first words under it, in view',!phone.beside && phone.across && phone.words && phone.buttons && phone.tabs >= 28, JSON.stringify(phone));
  await shot('guide-clip-390');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => document.getElementById('onboarding').close());

  // Reduced motion: the still frame and a Play button, here and full size.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => document.getElementById('open-onboarding')?.click());
  await page.waitForSelector('#onboarding[open]');
  await page.click('#onb-steps [data-step="4"]');
  await page.waitForTimeout(600);
  const calm = await page.evaluate(() => ({ paused: /** @type {HTMLVideoElement} */ (document.getElementById('onb-video')).paused, play: document.getElementById('onb-play').getAttribute('aria-label') }));
  check('reduced motion: the guide\'s clip waits on its still frame, with Play', calm.paused && /Play/.test(calm.play || ''), JSON.stringify(calm));
  await page.click('#onb-media .onb__full');
  await page.waitForSelector('.gallery.is-video');
  await page.waitForTimeout(400);
  check('  and full size it waits too, its controls there to play it', await page.evaluate(() => { const v = /** @type {HTMLVideoElement} */ (document.querySelector('.gallery__video')); return v.paused && v.controls && /computer\.jpg$/.test(v.poster); }));
  await page.keyboard.press('Escape');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => document.getElementById('onboarding').close());

  // A picture still opens as a picture: the clip's player stands aside, the tools come back.
  await page.evaluate(async () => {
    const { openGallery } = await import('/js/gallery.js');
    openGallery([{ id: 'pic-1', src: '/onboarding/en/search.jpg', label: 'figure.png', name: 'figure.png' }], 0, document.getElementById('model-chip'));
  });
  await page.waitForTimeout(300);
  const picture = await page.evaluate(() => {
    const root = document.querySelector('.gallery');
    return { img: !root.querySelector('.gallery__img').hidden, video: root.querySelector('.gallery__video').hidden, isVideo: root.classList.contains('is-video'), popover: root.hasAttribute('popover'), onBody: root.parentElement === document.body, tools: getComputedStyle(root.querySelector('.gallery__tools')).visibility, label: root.querySelector('.gallery__label').textContent, dialog: root.getAttribute('aria-label') };
  });
  check('a picture opened after a clip is a picture again: on the page, its tools and label back', picture.img && picture.video && !picture.isVideo && !picture.popover && picture.onBody && picture.tools === 'visible' && picture.label === 'figure.png' && picture.dialog === 'Pictures', JSON.stringify(picture));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
}

section('the guide, step 2: the model picked for the keys, taken only on Continue');
{
  // A key of the account's own, and two free models the administrators suggest, so there is another to press:
  // the bootstrap sends the suggestion for these keys (recommend.js), as it does for anybody.
  const { setApiKey } = await import('../server/settings.js');
  const rec = await import('../server/recommend.js');
  await store.setSetting('model_library_shape', 2);
  await store.upsertModels([{ id: 'openrouter/vendor/second:free', provider: 'openrouter', model: 'vendor/second:free', family: 'other', label: 'Second Free', context: 100_000, priceIn: 0, priceOut: 0, isFree: true, vision: false, releasedAt: new Date().toISOString() }]);
  await rec.setRecommended({ free: 'auto', freeSecond: 'openrouter/vendor/second:free' });
  await setApiKey('u-usage', 'openrouter', 'sk-or-v1-' + 'a'.repeat(64));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#model-chip');
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
  const saves = [];
  const listen = (request) => {
    if (request.url().endsWith('/api/prefs') && request.method() !== 'GET' && /defaultModel/.test(request.postData() || '')) saves.push(JSON.parse(request.postData() || '{}').defaultModel);
  };
  page.on('request', listen);
  await page.evaluate(() => document.getElementById('open-onboarding')?.click());
  await page.waitForSelector('#onboarding[open]');
  await page.click('#onb-steps [data-step="2"]');
  await page.waitForSelector('.onb__model');
  const seen = await page.evaluate(() => ({
    models: [...document.querySelectorAll('.onb__model')].map((row) => ({ id: row.dataset.useModel, on: row.getAttribute('aria-pressed') === 'true', tag: row.querySelector('.onb__tag')?.textContent || '', role: row.querySelector('.onb__model-role')?.textContent })),
    facts: [...document.querySelectorAll('#onb-body .onb__facts li')].map((li) => li.textContent),
    note: document.querySelector('#onb-body .onb__facts + .hint')?.textContent || '',
    video: !document.getElementById('onb-media').hidden,
    skip: !document.getElementById('onb-skip').hidden,
    list: /Choose a model/.test(document.getElementById('onb-body').textContent),
  }));
  const picked = seen.models.filter((m) => m.on);
  check('it opens with one model already chosen, the one marked "Suggested"', picked.length === 1 && picked[0].tag === 'Suggested' && seen.models.filter((m) => m.tag).length === 1, JSON.stringify(seen.models));
  check('  no paid one for an account that has not paid', !seen.models.some((m) => /paid/i.test(m.role || '')), JSON.stringify(seen.models));
  check('  the provider\'s facts, three at most, then the one-model line; no Skip, no clip, no list of every model', seen.facts.length >= 1 && seen.facts.length <= 3 && /One model for the whole account/.test(seen.note) && !seen.skip && !seen.video && !seen.list, JSON.stringify(seen));
  check('  the facts are OpenRouter\'s, where Auto runs: its free limits, its one-account-one-key line, and what happens when a key runs out', seen.facts.length === 3 && /20 requests a minute/.test(seen.facts[0]) && /One OpenRouter account, one key/.test(seen.facts[1]) && /out of requests/.test(seen.facts[2]), JSON.stringify(seen.facts));
  check('  nothing is taken when the step opens', saves.length === 0, saves.join());
  await shot('guide-models');
  // Pressing another chooses it here and takes nothing yet; Continue takes it.
  const other = seen.models.find((m) => !m.on);
  if (other) {
    await page.click(`.onb__model[data-use-model="${other.id}"]`);
    await page.waitForTimeout(300);
    const after = await page.evaluate((id) => ({ on: document.querySelector(`.onb__model[data-use-model="${id}"]`)?.getAttribute('aria-pressed'), focus: document.activeElement?.getAttribute('data-use-model') }), other.id);
    check('  pressing another chooses it, focus staying on it, and takes nothing yet', after.on === 'true' && after.focus === other.id && saves.length === 0, JSON.stringify([after, saves]));
    await page.click('#onb-next');
    await page.waitForFunction(() => document.querySelector('#onb-steps [aria-current="step"]')?.dataset.step === '3', null, { timeout: 5000 });
    await page.waitForTimeout(400);
    check('  Continue takes it, once, and moves on', saves.length === 1 && saves[0] === other.id, saves.join());
  } else {
    check('  (one model offered: nothing else to press)', false, JSON.stringify(seen.models));
  }
  await page.evaluate(() => document.getElementById('onboarding').close());

  // B1 (review): the account now holds a model it chose (the one pressed above). Opened again, step 2 opens on that
  // one, the suggestion one press away, and Continue twice writes nothing: a choice is never second-guessed.
  saves.length = 0;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#model-chip');
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
  await page.evaluate(() => document.getElementById('open-onboarding')?.click());
  await page.waitForSelector('#onboarding[open]');
  await page.click('#onb-next');
  await page.waitForSelector('.onb__model');
  const mine = await page.evaluate(() => ({ on: document.querySelector('.onb__model[aria-pressed="true"]')?.getAttribute('data-use-model'), tagged: document.querySelector('.onb__model .onb__tag')?.closest('.onb__model')?.getAttribute('data-use-model') }));
  await page.click('#onb-next');
  await page.waitForTimeout(600);
  check('an account that chose a model itself: step 2 opens on it, the suggestion tagged beside it, and Continue twice writes nothing', mine.on === 'openrouter/vendor/second:free' && mine.tagged === 'auto' && saves.length === 0, JSON.stringify([mine, saves]));
  page.off('request', listen);
  await page.evaluate(() => document.getElementById('onboarding').close());
  // No model chosen again, for what follows.
  {
    const stored = (await store.getUserSetting('u-usage', 'prefs')) || {};
    delete stored.defaultModel;
    await store.setUserSetting('u-usage', 'prefs', stored);
  }

  // The key's provider says it has paid for credit: the administrators' paid model is the pick, with its price,
  // saying it spends that credit, and the free models' limits are left out of the facts.
  await store.upsertModels([{ id: 'openrouter/vendor/best-paid', provider: 'openrouter', model: 'vendor/best-paid', family: 'other', label: 'Best Paid', context: 200_000, priceIn: 3, priceOut: 15, isFree: false, vision: false, releasedAt: new Date().toISOString() }]);
  await rec.setRecommended({ free: 'auto', freeSecond: 'openrouter/vendor/second:free', paid: 'openrouter/vendor/best-paid' });
  await setApiKey('u-usage', 'openrouter', 'sk-or-v1-' + 'b'.repeat(64), { paid: true });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#model-chip');
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
  await page.evaluate(() => document.getElementById('open-onboarding')?.click());
  await page.waitForSelector('#onboarding[open]');
  await page.click('#onb-steps [data-step="2"]');
  await page.waitForFunction(() => /\$/.test(document.querySelector('.onb__model.is-on .onb__model-price')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  const paidSeen = await page.evaluate(() => ({
    on: document.querySelector('.onb__model.is-on')?.getAttribute('data-use-model'),
    tag: document.querySelector('.onb__model.is-on .onb__tag')?.textContent || '',
    price: document.querySelector('.onb__model.is-on .onb__model-price')?.textContent || '',
    facts: [...document.querySelectorAll('#onb-body .onb__facts li')].map((li) => li.textContent),
  }));
  check('a key with credit: the paid model is the pick, marked Suggested, with its price and that it spends the credit on the key', paidSeen.on === 'openrouter/vendor/best-paid' && paidSeen.tag === 'Suggested' && /\$/.test(paidSeen.price) && /spends the credit on your OpenRouter key/.test(paidSeen.price), JSON.stringify(paidSeen));
  check('  and its facts leave out the free models\' limits', paidSeen.facts.length >= 1 && !paidSeen.facts.some((f) => /requests a minute/.test(f)), JSON.stringify(paidSeen.facts));
  await shot('guide-models-paid');
  await page.evaluate(() => document.getElementById('onboarding').close());

  // B2, B3 (review): a Runcrate key with credit, beside a key the deployment shares for OpenRouter. The deployment's
  // first free choice is on OrcaRouter, which this account cannot reach, so the second is the pick. The account is an
  // administrator for this part: only guests, administrators and paid plans ride the deployment's key (Task 5b), and
  // without it beside the Runcrate key there would be nothing here to keep apart (Task 5 fix round 2, carried to 5b).
  const { forgetSharedModelRule } = await import('../server/sharedModelKeys.js');
  // Its role is put back in a finally (fix round 1, review Minor 7): a step failing here must not leave the sections after it
  // running as an administrator, passing for the wrong reason.
  const hadShared = process.env.OPENROUTER_API_KEY;
  await store.setUserRole('u-usage', 'admin');
  forgetSharedModelRule('u-usage');
  try {
    await setApiKey('u-usage', 'openrouter', '');
    await setApiKey('u-usage', 'runcrate', 'rc_live_' + 'r'.repeat(40), { paid: true });
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-' + 's'.repeat(64);
    await store.upsertModels([{ id: 'orcarouter/lab/elsewhere-free', provider: 'orcarouter', model: 'lab/elsewhere-free', family: 'other', label: 'Elsewhere Free', context: 100_000, priceIn: 0, priceOut: 0, isFree: true, vision: false, releasedAt: new Date().toISOString() }]);
    await rec.setRecommended({ free: 'orcarouter/lab/elsewhere-free', freeSecond: 'auto', paid: 'openrouter/vendor/best-paid' });
    {
      const stored = (await store.getUserSetting('u-usage', 'prefs')) || {};
      delete stored.defaultModel;
      await store.setUserSetting('u-usage', 'prefs', stored);
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#model-chip');
    await page.waitForTimeout(600);
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
    await page.evaluate(() => document.getElementById('open-onboarding')?.click());
    await page.waitForSelector('#onboarding[open]');
    await page.click('#onb-next');
    await page.waitForSelector('.onb__model');
    const rows = await page.evaluate(() => [...document.querySelectorAll('.onb__model')].map((row) => ({ id: row.getAttribute('data-use-model'), role: row.querySelector('.onb__model-role')?.textContent, tag: !!row.querySelector('.onb__tag') })));
    check('credit on a Runcrate key offers no paid model of OpenRouter\'s, whose key here is the deployment\'s', !rows.some((r) => r.id === 'openrouter/vendor/best-paid') && !rows.some((r) => /paid/i.test(r.role || '')), JSON.stringify(rows));
    check('  the pick is the main model even when it was the administrators\' second choice, and what the account cannot run is not listed', rows[0]?.id === 'auto' && rows[0].tag && /Main model/.test(rows[0].role || '') && !rows.some((r) => r.id === 'orcarouter/lab/elsewhere-free'), JSON.stringify(rows));
    await page.evaluate(() => document.getElementById('onboarding').close());
  } finally {
    if (hadShared === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = hadShared;
    await store.setUserRole('u-usage', 'user');
    forgetSharedModelRule('u-usage');
  }
  await setApiKey('u-usage', 'runcrate', '');
  await rec.setRecommended({ free: 'auto', freeSecond: 'openrouter/vendor/second:free', paid: 'openrouter/vendor/best-paid' });

  // The CoArena list, with real rows (review, E): a CoArena key kept on step 1, and nothing else to run. Step 2 lists
  // its free models with what CoArena keeps; none is picked by itself; one pressed, and Continue keeps it. Since 1.36.1
  // CoArena may be suggested, so this is the list any provider the administrators have no pick for gets (`onb.3.other`);
  // with a CoArena pick, step 2 suggests it (the section after this one).
  await store.upsertModels([
    { id: 'coarena/lab/co-one', provider: 'coarena', model: 'lab/co-one', family: 'other', label: 'Co One', context: 100_000, priceIn: 0, priceOut: 0, isFree: true, vision: false, releasedAt: new Date().toISOString() },
    { id: 'coarena/lab/co-two', provider: 'coarena', model: 'lab/co-two', family: 'other', label: 'Co Two', context: 100_000, priceIn: 0, priceOut: 0, isFree: true, vision: false, releasedAt: new Date().toISOString() },
  ]);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#model-chip');
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
  await page.evaluate(() => document.getElementById('open-onboarding')?.click());
  await page.waitForSelector('#onboarding[open]');
  await page.click('.onbk__card[data-key-provider="coarena"]');
  await page.fill('[data-key-box]', 'coa_' + 'Kq3W7xZ2mN'.repeat(3) + 'Kq');
  await page.press('[data-key-box]', 'Enter');
  await page.waitForFunction(() => document.querySelectorAll('[data-key-done]').length === 1, null, { timeout: 8000 }).catch(() => {});
  saves.length = 0;
  page.on('request', listen);
  await page.click('#onb-next');
  await page.waitForSelector('.onb__own [data-model]', { timeout: 8000 }).catch(() => {});
  const listed = await page.evaluate(() => ({
    cards: [...document.querySelectorAll('.onb__own [data-model]')].map((card) => ({ id: card.getAttribute('data-model'), pressed: card.getAttribute('aria-pressed'), note: card.querySelector('.model-card__note')?.textContent || '' })),
    lede: document.querySelector('.onb__own-lede')?.textContent || '',
  }));
  check('a CoArena key kept, with no CoArena pick: step 2 lists its free models, each with what CoArena keeps, under the line any provider with no pick gets, and nothing says CoArena is never picked', listed.cards.length >= 2 && listed.cards.every((c) => /keeps what it is sent/.test(c.note)) && listed.lede === fill(WORDS.en['onb.3.other'], { provider: 'CoArena' }) && !/never picks/.test(listed.lede), JSON.stringify(listed));
  check('  none of them is picked by itself', listed.cards.every((c) => c.pressed === 'false') && saves.length === 0, JSON.stringify([listed.cards, saves]));
  // Fix round 2, item 2: nothing is said to be picked; the person chooses, told what runs until then, and how to add
  // another; "add a key first" is not said, nor CoArena's note twice. Both languages. What runs is what does (the owner,
  // 2026-12-03, "Tự chọn model free mới nhất"; the final review, I-3): this account never chose a model and has agreed
  // to privacy-2026-12-03, so CoArena's newest free model is its default until it picks one, and the step says so by
  // the key the intake named, never "nothing is chosen for you".
  for (const lang of ['en', 'vi']) {
    const dict = WORDS[lang];
    const seen = await step2In(lang, '.onb__own [data-model]');
    const ok = seen.text.includes(fill(dict['onb.3.chooseOwn'], { next: dict['action.next'] })) && seen.text.includes(fill(dict['onb.3.noPickOwn'], { provider: 'CoArena' })) && !seen.text.includes(dict['onb.3.noPickNone']) && !seen.text.includes(fill(dict['onb.3.body'], { next: dict['action.next'] })) && !seen.text.includes(dict['onb.3.needKey']) && seen.text.split(fill(dict['onb.3.other'], { provider: 'CoArena' })).length === 2 && !('onb.3.coarena' in dict);
    check(`  ${lang}: "choose one yourself", that CoArena's newest free model is used until one is picked and another key can be added; never "nothing is chosen", "one is picked" or "add a key first"`, ok, seen.text.slice(0, 280));
  }
  if (listed.cards.length) {
    await page.click(`.onb__own [data-model="${listed.cards[1].id}"]`);
    await page.waitForTimeout(250);
    await page.click('#onb-next');
    await page.waitForFunction(() => document.querySelector('#onb-steps [aria-current="step"]')?.dataset.step === '3', null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(400);
    check('  one pressed, and Continue keeps it', saves.join() === listed.cards[1].id, saves.join());
  }
  page.off('request', listen);
  await page.evaluate(() => document.getElementById('onboarding').close());

  // 1.36.1 (the owner, 2026-12-03, "Cho CoArena vào gợi ý"): with a CoArena pick, a CoArena key alone is suggested it.
  // Step 2 opens on it, marked Suggested as the main model, what CoArena keeps said under it, in both languages and at
  // 390 px; and Continue leaves the account on it.
  {
    await rec.setProviderPick('coarena', { free: 'coarena/lab/co-one' });
    const never = (await store.getUserSetting('u-usage', 'prefs')) || {};
    delete never.defaultModel;
    await store.setUserSetting('u-usage', 'prefs', never);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#model-chip');
    await page.waitForTimeout(600);
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
    await page.evaluate(() => document.getElementById('open-onboarding')?.click());
    await page.waitForSelector('#onboarding[open]');
    await page.click('#onb-steps [data-step="2"]');
    await page.waitForSelector('.onb__model', { timeout: 8000 }).catch(() => {});
    const shown = () =>
      page.evaluate(() => ({
        rows: [...document.querySelectorAll('.onb__model')].map((row) => ({ id: row.getAttribute('data-use-model'), role: row.querySelector('.onb__model-role')?.textContent || '', tag: !!row.querySelector('.onb__tag'), pressed: row.getAttribute('aria-pressed') })),
        facts: [...document.querySelectorAll('.onb__facts li')].map((li) => li.textContent.trim()),
        own: document.querySelectorAll('.onb__own [data-model]').length,
      }));
    const en = await shown();
    check('with a CoArena pick, a CoArena key alone: step 2 suggests it, the main model, chosen already, and no list to pick from (1.36.1)', en.rows[0]?.id === 'coarena/lab/co-one' && en.rows[0].tag && /Main model/.test(en.rows[0].role) && en.rows[0].pressed === 'true' && en.own === 0, JSON.stringify(en));
    check('  what CoArena keeps is said under it, in the picker\'s words', en.facts.includes(WORDS.en['models.pickNote.coarena']), JSON.stringify(en.facts));
    const vi = await step2In('vi', '.onb__model');
    check('  in Vietnamese too: suggested, and what CoArena keeps', vi.text.includes(WORDS.vi['onb.suggested']) && vi.text.includes(WORDS.vi['models.pickNote.coarena']) && vi.text.includes('Co One'), vi.text.slice(0, 240));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    const narrow = await page.evaluate(() => {
      const row = /** @type {HTMLElement | null} */ (document.querySelector('.onb__model[data-use-model="coarena/lab/co-one"]'));
      const box = row?.getBoundingClientRect();
      return { inside: !!box && box.width > 0 && box.left >= 0 && box.right <= window.innerWidth + 1, page: document.documentElement.scrollWidth > window.innerWidth + 1 };
    });
    check('  at 390 px the suggestion fits, and nothing scrolls sideways', narrow.inside && !narrow.page, JSON.stringify(narrow));
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.click('#onb-next');
    await page.waitForFunction(() => document.querySelector('#onb-steps [aria-current="step"]')?.dataset.step === '3', null, { timeout: 5000 }).catch(() => {});
    check('  Continue leaves the account on it', (await (await import('../server/settings.js')).getPrefs('u-usage')).defaultModel === 'coarena/lab/co-one');
    await page.evaluate(() => document.getElementById('onboarding').close());
    await rec.setProviderPick('coarena', {});
  }

  await setApiKey('u-usage', 'coarena', '');
  {
    const stored = (await store.getUserSetting('u-usage', 'prefs')) || {};
    delete stored.defaultModel;
    await store.setUserSetting('u-usage', 'prefs', stored);
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#model-chip');
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
  // Back as it was: no key, and no model chosen, which the sections after this one start from.
  const stored = (await store.getUserSetting('u-usage', 'prefs')) || {};
  delete stored.defaultModel;
  await store.setUserSetting('u-usage', 'prefs', stored);
  await setApiKey('u-usage', 'openrouter', '');
  await rec.setRecommended({ free: 'auto' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#model-chip');
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
}

section('the guide: no Skip and no Escape before the key and the model; Continue needs no key');
{
  await page.evaluate(() => document.getElementById('open-onboarding')?.click());
  await page.waitForSelector('#onboarding[open]');
  const at = () => page.evaluate(() => ({ open: /** @type {HTMLDialogElement} */ (document.getElementById('onboarding')).open, step: document.querySelector('#onb-steps [aria-current="step"]')?.dataset.step, skip: !document.getElementById('onb-skip').hidden }));
  // Twice in a row: the second Escape fires a cancel a dialog cannot refuse, unless the key itself is stopped.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  const one = await at();
  await page.click('#onb-next');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  const two = await at();
  check('Escape, twice in a row, on steps 1 and 2 leaves the guide open, with no Skip on either; Continue moves on from 1 with or without a key', one.open && one.step === '1' && !one.skip && two.open && two.step === '2' && !two.skip, JSON.stringify([one, two]));
  // B4: no key of its own and none shared: nothing is picked, so "add a key first", and no model claimed in use.
  const empty = await page.evaluate(() => ({ tip: !!document.querySelector('#onb-body .onb__tip [data-to-keys]'), models: document.querySelectorAll('#onb-body .onb__model').length, facts: document.querySelectorAll('#onb-body .onb__facts li').length }));
  check('  with no key and none shared, step 2 says to add a key first, and lists no model as picked or in use', empty.tip && empty.models === 0 && empty.facts === 0, JSON.stringify(empty));
  // Fix round 2, item 2: and it does not also say one was picked. Both languages.
  for (const lang of ['en', 'vi']) {
    const dict = WORDS[lang];
    const seen = await step2In(lang, '#onb-body [data-to-keys]');
    check(`  ${lang}: "add a key first", and no "one is picked" above it`, seen.text.includes(dict['onb.3.needKey']) && !seen.text.includes(fill(dict['onb.3.body'], { next: dict['action.next'] })), seen.text.slice(0, 200));
  }
  await page.click('#onb-next');
  await page.waitForTimeout(400);
  const three = await at();
  check('  from step 3, Skip is there', three.step === '3' && three.skip, JSON.stringify(three));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('  and Escape closes it', !(await at()).open);
}

section('the guide, from the account menu: "Quick start", and focus back on the account when it closes');
{
  // C: step 2 was passed with Continue in an earlier opening, and on this account: after a reload, every tab is open.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#model-chip');
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
  await page.evaluate(() => document.getElementById('open-onboarding')?.click());
  await page.waitForSelector('#onboarding[open]');
  const open = await page.evaluate(() => [...document.querySelectorAll('#onb-steps [data-step]')].filter((b) => /** @type {HTMLButtonElement} */ (b).disabled).length);
  check('step 2 passed once, in an earlier opening: the tabs are open from then on, on this account', open === 0, String(open));
  await page.evaluate(() => document.getElementById('onboarding').close());
  await page.click('#account-button');
  await page.waitForSelector('.plusmenu--account [data-row="quickstart"]');
  const label = await page.textContent('.plusmenu--account [data-row="quickstart"]');
  await page.click('.plusmenu--account [data-row="quickstart"]');
  await page.waitForSelector('#onboarding[open]');
  for (let i = 0; i < 2; i += 1) {
    await page.click('#onb-next');
    await page.waitForTimeout(350);
  }
  await page.click('#onb-skip');
  await page.waitForTimeout(300);
  const focus = await page.evaluate(() => document.activeElement?.id);
  check('the entry reads "Quick start", opens the guide on step 1, and closing it puts focus back on the account button', /Quick start/.test(label || '') && focus === 'account-button', JSON.stringify([label, focus]));
}

// Fix round 2, item 1: Settings' card named the pick that follows the key just kept, and "Use" applied another.
section('Settings → Providers: "Use" applies the model its card names');
{
  const { setApiKey } = await import('../server/settings.js');
  const rec = await import('../server/recommend.js');
  await rec.setProviderPick('openrouter', { free: 'auto' });
  await rec.setProviderPick('google', { free: 'google/gemini-flash-latest' });
  await setApiKey('u-usage', 'openrouter', 'sk-or-v1-' + 'u'.repeat(64));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#model-chip');
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
  await page.click('#account-button');
  await page.waitForTimeout(250);
  await page.click('.plusmenu--account [data-row="settings"]');
  await page.waitForSelector('#settings[open]');
  await page.click('#tab-providers');
  await page.fill('[data-key="google"]', 'AIza' + 'U'.repeat(35));
  await page.click('[data-save-key="google"]');
  await page.waitForSelector('#use-suggestion', { timeout: 8000 }).catch(() => {});
  const named = await page.evaluate(() => document.querySelector('.psuggest__title')?.textContent || '');
  await page.click('#use-suggestion').catch(() => {});
  await page.waitForTimeout(800);
  const stored = ((await store.getUserSetting('u-usage', 'prefs')) || {}).defaultModel;
  check('a second provider\'s key pasted: the card names the pick that follows it, and "Use" stores that model', /Gemini Flash/.test(named) && stored === 'google/gemini-flash-latest', JSON.stringify({ named, stored }));
  // Fix round 3, item 3: the pick the card shows is cleared after it was drawn, so its "Use" is told the suggestion
  // changed. An explicit choice no suggestion here is, so "nothing switched" can be seen; a spare Google key, so the
  // card is drawn following Google again, with its button.
  {
    const prefs = (await store.getUserSetting('u-usage', 'prefs')) || {};
    await store.setUserSetting('u-usage', 'prefs', { ...prefs, defaultModel: 'anthropic/claude-opus-5' });
  }
  await page.fill('[data-key="google"]', 'AIza' + 'W'.repeat(35));
  await page.click('[data-save-key="google"]');
  await page.waitForFunction(() => /Gemini Flash/.test(document.querySelector('.psuggest__title')?.textContent || '') && !!document.getElementById('use-suggestion'), null, { timeout: 8000 }).catch(() => {});
  const before409 = await page.evaluate(() => document.querySelector('.psuggest__title')?.textContent || '');
  await rec.setProviderPick('google', { free: null });
  await page.click('#use-suggestion').catch(() => {});
  await page.waitForFunction(() => !/Gemini Flash/.test(document.querySelector('.psuggest__title')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  const after409 = await page.evaluate(() => ({ title: document.querySelector('.psuggest__title')?.textContent || '', button: !!document.getElementById('use-suggestion'), toast: [...document.querySelectorAll('.toast')].map((el) => el.textContent || '').join(' | ') }));
  const kept409 = ((await store.getUserSetting('u-usage', 'prefs')) || {}).defaultModel;
  check(
    '  the pick it shows cleared before the press: nothing is switched, it says why, and the card is drawn again with the suggestion now, its button still there',
    /Gemini Flash/.test(before409) && !!after409.title && !/Gemini Flash/.test(after409.title) && after409.button && /changed after it was shown/.test(after409.toast) && kept409 === 'anthropic/claude-opus-5',
    JSON.stringify({ before409, after409, kept409 }),
  );
  await rec.setProviderPick('google', { free: 'google/gemini-flash-latest' });
  // Fix round 3, item 1 kept a CoArena key pasted from being followed. Since 1.36.1 (the owner, 2026-12-03) it is, as any
  // provider's: with a CoArena pick, the card after the key names that pick, and its "Use" applies it.
  // From an explicit choice that no suggestion here is, so the card has its button whatever ran before this.
  {
    const prefs = (await store.getUserSetting('u-usage', 'prefs')) || {};
    await store.setUserSetting('u-usage', 'prefs', { ...prefs, defaultModel: 'anthropic/claude-opus-5' });
  }
  await rec.setProviderPick('coarena', { free: 'coarena/lab/co-two' });
  await page.fill('[data-key="coarena"]', 'coa_' + 'Uv6W8x'.repeat(5) + 'Uv');
  await page.click('[data-save-key="coarena"]');
  await page.waitForFunction(() => /Co Two/.test(document.querySelector('.psuggest__title')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  const coNamed = await page.evaluate(() => document.querySelector('.psuggest__title')?.textContent || '');
  const coButton = await page.evaluate(() => !!document.getElementById('use-suggestion'));
  await page.click('#use-suggestion').catch(() => {});
  await page.waitForTimeout(800);
  const coStored = ((await store.getUserSetting('u-usage', 'prefs')) || {}).defaultModel;
  await rec.setProviderPick('coarena', {});
  check('  a CoArena key pasted after it is followed (1.36.1): the card names CoArena\'s pick, and "Use" stores it, no error', /Co Two/.test(coNamed) && coButton && coStored === 'coarena/lab/co-two', JSON.stringify({ coNamed, coButton, coStored }));
  await page.evaluate(() => document.getElementById('settings').close());
  await setApiKey('u-usage', 'coarena', '');
  await setApiKey('u-usage', 'google', '');
  await setApiKey('u-usage', 'openrouter', '');
  await rec.setProviderPick('openrouter', { free: null });
  await rec.setProviderPick('google', { free: null });
  {
    const prefs = (await store.getUserSetting('u-usage', 'prefs')) || {};
    delete prefs.defaultModel;
    await store.setUserSetting('u-usage', 'prefs', prefs);
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#model-chip');
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
}

section('the guide\'s height, step by step, on a laptop and a phone (owner, 2026-11-30: report the figures)');
{
  const sizes = [{ width: 1366, height: 768 }, { width: 390, height: 844 }];
  const heights = {};
  const { setApiKey } = await import('../server/settings.js');
  const rec = await import('../server/recommend.js');
  // As a new account first meets it (no key), and once a key is kept (step 2 then lists the two suggested models).
  for (const keyed of [false, true]) {
    if (keyed) {
      await rec.setRecommended({ free: 'auto', freeSecond: 'openrouter/vendor/second:free' });
      await setApiKey('u-usage', 'openrouter', 'sk-or-v1-' + 'c'.repeat(64));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#model-chip');
      await page.waitForTimeout(600);
      await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
    }
    for (const size of sizes) {
      await page.setViewportSize(size);
      await page.evaluate(() => document.getElementById('open-onboarding')?.click());
      await page.waitForSelector('#onboarding[open]');
      const row = [];
      for (let n = 1; n <= 7; n += 1) {
        await page.click(`#onb-steps [data-step="${n}"]`);
        await page.waitForTimeout(350);
        row.push(await page.evaluate(() => {
          const sheet = document.querySelector('#onboarding .onb');
          const box = document.getElementById('onboarding').getBoundingClientRect();
          const inView = (el) => { const r = el?.getBoundingClientRect(); return !!r && r.top >= box.top && r.bottom <= Math.min(box.bottom, innerHeight); };
          return { content: sheet.scrollHeight, shown: Math.round(box.height), scrolls: sheet.scrollHeight > sheet.clientHeight + 1, box: inView(document.querySelector('[data-key-box]')), next: inView(document.getElementById('onb-next')), sideways: document.documentElement.scrollWidth > innerWidth + 1 };
        }));
        if (n <= 3) await shot(`guide-step${n}-${size.width}x${size.height}${keyed ? '-keyed' : ''}`);
      }
      heights[`${size.width}×${size.height}${keyed ? ', with a key' : ', no key'}`] = row;
      await page.evaluate(() => document.getElementById('onboarding').close());
    }
  }
  await setApiKey('u-usage', 'openrouter', '');
  await rec.setRecommended({ free: 'auto' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#model-chip');
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
  realLog(`  heights (content px / sheet px, per step 1 to 7; ↕ scrolls): ${JSON.stringify(Object.fromEntries(Object.entries(heights).map(([k, row]) => [k, row.map((r) => `${r.content}/${r.shown}${r.scrolls ? '↕' : ''}`)])))}`);
  const laptop = heights['1366×768, no key'];
  check('1366×768: on step 1 the key box and Continue are in view without scrolling', laptop[0].box && laptop[0].next, JSON.stringify(laptop[0]));
  check('  and Continue is in view on every step, at both sizes, and the page never scrolls sideways', Object.values(heights).every((row) => row.every((r) => r.next && !r.sideways)), JSON.stringify(heights));
  await page.setViewportSize({ width: 1280, height: 900 });
}

section('choosing a model: what CoArena keeps, and what goes there with the default, before the press');
{
  await store.setSetting('model_library_shape', 2);
  await store.upsertModels([{ id: 'coarena/gpt-6-luna', provider: 'coarena', model: 'gpt-6-luna', family: 'other', label: 'GPT-6 Luna', context: 200_000, priceIn: 0.06, priceOut: 0.3, isFree: true, vision: false, releasedAt: new Date().toISOString() }]);
  for (const language of ['en', 'vi']) {
    await page.evaluate(async (wanted) => (await import('/js/i18n.js')).setLanguage(wanted), language);
    await page.evaluate(() => document.getElementById('model-chip').click());
    await page.waitForSelector('#models[open]');
    await page.waitForSelector('#provider-filter [data-provider="coarena"]:not([hidden])');
    await page.click('#provider-filter [data-provider="coarena"]');
    await page.waitForSelector('#model-results [data-model="coarena/gpt-6-luna"]');
    const seen = await page.evaluate(() => {
      const card = document.querySelector('#model-results [data-model="coarena/gpt-6-luna"]');
      const note = card.querySelector('.model-card__note');
      const box = note.getBoundingClientRect();
      const described = (card.getAttribute('aria-describedby') || '').split(' ').map((id) => document.getElementById(id)?.textContent || '').join(' ');
      return { text: note.textContent, drawn: box.height > 0 && box.width > 0 && getComputedStyle(note).visibility === 'visible', described, name: document.getElementById(card.getAttribute('aria-labelledby'))?.textContent || '', current: card.classList.contains('is-current') };
    });
    const want = language === 'vi' ? [/giữ lại/, /mặc định/, /lịch hẹn, tự động hoá, bot, bản tóm tắt và nghiên cứu/] : [/keeps what it is sent/, /default model/, /schedules, automations, bots, summaries and research/];
    check(`${language}: the note is on the card, shown without hovering, before it is pressed`, seen.drawn && !seen.current && want.every((re) => re.test(seen.text)), JSON.stringify(seen));
    check(`${language}:   and it is in the option's description, its name the model's`, want.every((re) => re.test(seen.described)) && /GPT-6 Luna/.test(seen.name), JSON.stringify([seen.name, seen.described.slice(0, 80)]));
    await shot(`picker-${language}`);
    await page.evaluate(() => document.getElementById('models').close());
  }
  await page.evaluate(async () => (await import('/js/i18n.js')).setLanguage('en'));
}

section('a key kept without its provider having answered for it: said in the guide and in Settings');
{
  const KEY = `coa_${'Zx6cV7bN8m'.repeat(3)}Zx`;
  const answer = { providers: {}, saved: { kind: 'provider', id: 'coarena', moved: false, from: 'coarena', account: null, paid: null, checked: false, why: 'blocked' }, suggestion: null };
  await page.route('**/api/providers/intake', (route) => route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(answer) }));
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
  await page.evaluate(() => document.getElementById('open-onboarding')?.click());
  await page.waitForSelector('#onboarding[open]');
  await page.click('.onbk__card[data-key-provider="coarena"]');
  await page.fill('[data-key-box]', KEY);
  const said = await page.waitForFunction(() => /could not be checked/.test(document.getElementById('onboarding').innerText), null, { timeout: 8_000 }).then(() => page.evaluate(() => document.getElementById('onboarding').innerText.split('\n').find((line) => /could not be checked/.test(line))), () => null);
  check('the guide: added, could not be checked, and the cause', /Added\. It could not be checked just now\. CoArena says the account of this key is blocked\./.test(said || ''), said);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
  await page.unroute('**/api/providers/intake');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#account-button', { state: 'attached' });
  await page.waitForTimeout(600);
}

// 1.36.1 (the owner, 2026-12-03): CoArena may be chosen now, so a CoArena key alone lands on CoArena's newest free model
// (test/autopick). What is asked to pick is an account whose keys' lists have not been read yet (settings.js `pickNeeded`):
// CoArena's is emptied here, as before the daily refresh lands.
section('an account whose only key\'s list is empty (CoArena\'s here) is asked to pick, and the picker opens');
{
  const { setApiKey } = await import('../server/settings.js');
  await store.pruneMissingModels('coarena', ['coarena/none-listed-yet']);
  await setApiKey('u-usage', 'coarena', `coa_${'Pq7rS2tU5v'.repeat(3)}Pq`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => /choose/i.test(document.getElementById('model-chip')?.textContent || ''), null, { timeout: 15_000 }).catch(() => {});
  const chip = await page.evaluate(() => document.getElementById('model-chip').textContent);
  check('the chip says to choose a model, not the name of one that cannot run', /Choose a model/.test(chip), chip);
  await page.fill('#input', 'Hello there.');
  await page.press('#input', 'Enter');
  const opened = await page.waitForSelector('#models[open]', { timeout: 10_000 }).then(() => true, () => false);
  const said = await page.evaluate(() => document.body.innerText);
  check('  its first message opens the picker, and nothing is said of an Anthropic key', opened && !/API key for Anthropic/.test(said), String(opened));
  await shot('pick-needed');
  // N-6: the card is pressed, as a person does. The chip said "Choose a model" until a reload.
  await page.evaluate(() => document.getElementById('models').close());
  await store.upsertModels([{ id: 'coarena/gpt-6-luna', provider: 'coarena', model: 'gpt-6-luna', family: 'other', label: 'GPT-6 Luna', description: null, context: 200_000, maxOutput: 32_000, priceIn: 1, priceOut: 8, isFree: true, vision: false, releasedAt: '2026-11-01T00:00:00.000Z' }]);
  await page.click('#model-chip');
  const CARD = '#models [data-model="coarena/gpt-6-luna"]';
  const listed = await page.waitForSelector(CARD, { timeout: 10_000 }).then(() => true, () => false);
  check('  the picker lists what its key runs', listed);
  const chipText = () => page.evaluate(() => document.getElementById('model-chip').textContent.trim());
  if (listed) {
    // Refused first: the chip asks again, rather than claim a model that was not stored.
    await page.route('**/api/prefs', (route) => (route.request().method() === 'GET' ? route.continue() : route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Not now."}' })));
    await page.click(CARD);
    await page.waitForTimeout(700);
    check('  a pick that could not be saved: the chip asks for one again', /Choose a model/.test(await chipText()), await chipText());
    await page.unroute('**/api/prefs');
    await page.click('#model-chip');
    await page.waitForSelector(CARD, { timeout: 10_000 });
    await page.click(CARD);
    const painted = await page.waitForFunction(() => document.getElementById('model-chip').textContent.trim() === 'gpt-6-luna', null, { timeout: 3_000 }).then(() => true, () => false);
    check('  pressed, the chip says the model at once, with no reload', painted, await chipText());
    await page.waitForTimeout(500);
    check('  and it is what the account keeps', (await (await import('../server/settings.js')).getPrefs('u-usage')).defaultModel === 'coarena/gpt-6-luna' && (await chipText()) === 'gpt-6-luna', await chipText());
  }
  await setPrefs('u-usage', { defaultModel: 'auto' });
  await setApiKey('u-usage', 'coarena', '');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#account-button', { state: 'attached' });
  await page.waitForTimeout(600);
}

section('the administrators\' provider keys: asking again keeps its place and says what it found');
{
  // Drawn in a real page with the calls it makes stood in for: the owner presses, the report comes back changed.
  const seen = await page.evaluate(async () => {
    const { createFreeAllowances } = await import('/js/free-allowances.js');
    const row = (provider, label, refusal = null) => ({ provider, label, ok: true, reason: null, figures: { perMinute: 8 }, refusal });
    const refusal = { why: 'terms', at: new Date().toISOString(), until: new Date(Date.now() + 86400000).toISOString() };
    const reports = [[row('runcrate', 'Runcrate'), row('coarena', 'CoArena', refusal)], [row('runcrate', 'Runcrate'), row('coarena', 'CoArena')]];
    let asked = 0;
    const toasts = [];
    const host = document.createElement('div');
    document.body.append(host);
    const api = { freeTier: async () => ({ owner: true, enforced: true, services: [], pool: [], providers: reports[Math.min(asked, 1)] }), checkProviderKey: async (provider) => ((asked += 1), { provider, cleared: true, ok: null, why: 'terms' }) };
    const panel = createFreeAllowances(host, { api, toast: (text) => toasts.push(text) });
    await panel.load();
    const before = [...host.querySelectorAll('[data-provider-check]')].map((button) => button.textContent.trim());
    const button = host.querySelector('[data-provider-check="coarena"]');
    button.focus();
    button.click();
    await new Promise((done) => setTimeout(done, 200));
    const status = host.querySelector('[data-provider-said]');
    const out = { before, after: [...host.querySelectorAll('[data-provider-check]')].map((one) => one.textContent.trim()), focus: document.activeElement?.getAttribute?.('data-provider-check') || document.activeElement?.tagName, live: status?.getAttribute('role'), said: status?.textContent || '', toasts };
    host.remove();
    return out;
  });
  check('each button names its provider', seen.before.join('|') === 'Check Runcrate now|Check CoArena again now', JSON.stringify(seen.before));
  check('  pressed, the page is redrawn and the focus is still on it', seen.focus === 'coarena' && seen.after.join('|') === 'Check Runcrate now|Check CoArena now', JSON.stringify(seen));
  check('  and what it found is announced, by provider', seen.live === 'status' && /CoArena/.test(seen.said) && /API terms/.test(seen.said) && seen.toasts.length === 1 && seen.said === seen.toasts[0], JSON.stringify([seen.said, seen.toasts]));
}

section('Usage: one line for all of it');
{
  const now = Date.now();
  const today = new Date(now);
  const report = {
    generatedAt: new Date(now).toISOString(),
    hours: [
      { at: new Date(now - 60e3).toISOString(), provider: 'openrouter', model: 'openrouter/a:free', calls: 6, tokens: 900, cost: 0 },
      { at: new Date(now - 90e3).toISOString(), provider: 'orcarouter', model: 'orcarouter/deepseek/deepseek-v4.1-flash-free', calls: 2, tokens: 900, cost: 0 },
      { at: new Date(now - 26 * 3600e3).toISOString(), provider: 'google', model: 'google/gemini-flash-latest', calls: 4, tokens: 500, cost: 0 },
    ],
    month: { tokens: 2300, calls: 12, cost: 0.17 },
    monthByProvider: { orcarouter: { calls: 2, cost: 0.17 } },
    sharedLimit: null,
    sharedKey: {},
    live: {
      openrouter: [{ index: 0, ok: true, freeToday: { used: 10, limit: 100 }, spend: { today: 0, week: 0, month: 0 }, limit: { amount: 100, remaining: 100, reset: null } }],
      orcarouter: [{ index: 0, ok: true, balance: 20, spendable: 5.83, spent: 0.17, metrics: { tokens: 16_100_000, spend: 0.17, requests: 390, avgLatencyMs: 3024, p99Ms: 16390, errorRate: 0.0026, models: [{ model: 'deepseek/deepseek-v4.1-flash-free', requests: 370, tokens: 16_000_000, spend: 0, p50: 1832, p95: 10437, errorRate: 0.0027 }] } }],
    },
    free: {
      orcarouter: { used: 7, limit: 800, tier: 'high', tiers: [{ minPaidUsd: 0, rpd: 50 }, { minPaidUsd: 20, rpd: 800 }], models: [] },
      google: { used: 2, limit: null, from: new Date(now - 3600e3).toISOString(), to: new Date(now + 3600e3).toISOString() },
    },
    inUse: { openrouter: 0 },
    detail: {
      google: {
        models: [{ model: 'google/gemini-flash-latest', calls: 30, input: 90000, output: 2000, cost: 0, peakRpm: 2, peakTpm: 906 }],
        daily: [{ day: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 2)).toISOString(), calls: 30, cost: 0 }],
        errors: [{ day: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 1)).toISOString(), status: 404, calls: 72 }, { day: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 1)).toISOString(), status: 503, calls: 6 }],
      },
      orcarouter: { models: [], daily: [], errors: [] },
    },
  };
  await page.route('**/api/usage/report*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(report) }));
  await page.click('#account-button');
  await page.waitForTimeout(200);
  await page.click('.plusmenu--account [data-row="usage"]');
  await page.waitForSelector('#usage-panel .usage__limit');
  await page.waitForTimeout(300);
  const limits = await page.evaluate(() => [...document.querySelectorAll('#usage-panel .usage__limits .usage__limit')].map((row) => row.textContent.replace(/\s+/g, ' ').trim()));
  check('all the free requests are one line', limits.filter((line) => /free model requests/i.test(line)).length === 1 && limits.some((line) => /17 of 900/.test(line)), JSON.stringify(limits));
  check('and all the spending limits another', limits.filter((line) => /spending limit/i.test(line)).length === 1 && limits.some((line) => /\$0\.17 of \$106/.test(line)), JSON.stringify(limits));
  // One line for all of it (owner, 2026-11-06), and under it the providers it is made of (1.36.0): a total that
  // named none once said a Runcrate key's limit was OpenRouter's.
  const labels = await page.evaluate(() => [...document.querySelectorAll('#usage-panel .usage__limits .usage__limit-label')].map((n) => n.textContent));
  check('no provider or key is named in either line', !labels.some((line) => /OpenRouter|OrcaRouter|Key 1/.test(line)), JSON.stringify(labels));
  check('  and under each, the providers it is made of', limits.some((line) => /free model requests/i.test(line) && /OpenRouter/.test(line) && /OrcaRouter: counted by Ephapse/.test(line)) && limits.some((line) => /spending limit/i.test(line) && /OpenRouter/.test(line) && /OrcaRouter/.test(line)), JSON.stringify(limits));
  check('what could not be added in says so', await page.evaluate(() => /Gemini: 2 requests today/.test(document.querySelector('#usage-panel .usage__limits').textContent)));
  await shot('usage-overview');

  // The day under the pointer.
  const dayBox = () => page.evaluate(() => ({ name: document.querySelector('.usage__dayname')?.textContent || '', lines: [...document.querySelectorAll('.usage__dayshare .usage__limit-label')].map((n) => n.textContent) }));
  const atFirst = await dayBox();
  check('it starts on today', atFirst.lines.includes('OpenRouter') && atFirst.lines.includes('OrcaRouter') && await page.evaluate(() => !!document.querySelector('.usage__day.is-today.is-at')), JSON.stringify(atFirst));
  const yesterday = new Date(now - 26 * 3600e3);
  const index = await page.evaluate((iso) => {
    const buttons = [...document.querySelectorAll('.usage__day')];
    const todayAt = buttons.findIndex((b) => b.classList.contains('is-today'));
    const back = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86400000);
    return todayAt - back;
  }, yesterday.toISOString());
  if (index >= 0) {
    await page.hover(`.usage__day[data-week-day="${index}"]`);
    await page.waitForTimeout(60);
    const hovered = await dayBox();
    check('pointing at a column shows that day', hovered.name !== atFirst.name && hovered.lines.includes('Google Gemini') || hovered.lines.length === 0, JSON.stringify(hovered));
    await page.mouse.move(5, 5);
    await page.waitForTimeout(60);
    check('and leaving it goes back to today', (await dayBox()).name === atFirst.name);
  } else {
    check('(yesterday is in last week: nothing to point at today)', true);
  }

  await page.click('#usage-panel [data-scope="google"]');
  await page.waitForTimeout(150);
  const gemini = await page.evaluate(() => document.getElementById('usage-panel').textContent);
  check("Gemini's page has what AI Studio shows: the busiest minute against the limit", /Limits by model/.test(gemini) && /2 \/ 5/.test(gemini) && /906 \/ 250,000/.test(gemini), gemini.slice(0, 200));
  check('errors by status', /404 Model not found/.test(gemini) && /503 Overloaded/.test(gemini));
  check('and the rate of success', /28%/.test(gemini) || /succeeded/.test(gemini));
  check('and where the exact figures are', await page.evaluate(() => [...document.querySelectorAll('#usage-panel a')].some((a) => a.href === 'https://aistudio.google.com/rate-limit')));
  await shot('usage-gemini');
  await page.click('#usage-panel [data-scope="orcarouter"]');
  await page.waitForTimeout(150);
  const orca = await page.evaluate(() => document.getElementById('usage-panel').textContent);
  check("OrcaRouter's page has its wallet and its console's figures", /\$20\.00/.test(orca) && /16\.1M/.test(orca) && /390/.test(orca) && /3\.0s/.test(orca), orca.slice(0, 240));
  check('and each model', /deepseek-v4\.1-flash-free/.test(orca) && /10\.4s/.test(orca));
  await shot('usage-orca');
  await page.evaluate(() => document.getElementById('settings').close());
}

section('a model that cannot run, in the chat: the key card, and the line above a reply that answered in its place (Task 5c)');
{
  const { runAgent } = await import('../server/agent.js');
  const { streamCompletion } = await import('../server/providers/index.js');
  const recommend = await import('../server/recommend.js');
  const { getPrefs } = await import('../server/settings.js');
  // Only the keys the account is given here: Task 5b keeps the deployment's model keys from ordinary accounts.
  const ENV = ['OPENROUTER_API_KEY', 'ORCAROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY', 'RUNCRATE_API_KEY', 'COARENA_API_KEY'];
  const envBefore = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
  for (const name of ENV) delete process.env[name];
  const recBefore = await recommend.getRecommended();
  const PICK = 'openrouter/lab/kc-free:free';
  await store.upsertModels([{ id: PICK, provider: 'openrouter', model: 'lab/kc-free:free', family: 'lab', label: 'KC Free', description: null, context: 64_000, maxOutput: 8192, priceIn: 0, priceOut: 0, isFree: true, vision: false, releasedAt: '2026-01-01T00:00:00.000Z' }]);
  await recommend.setRecommended({ free: 'auto', freeSecond: null, paid: null });
  await recommend.setProviderPick('openrouter', { free: PICK });
  await store.createUser({ id: 'u-keycard', email: 'keycard@test.local', name: 'Keycard', username: 'keycard.person', passwordHash: await hashPassword(password), role: 'user' });
  await setPrefs('u-keycard', { language: 'en', onboarded: true, guidePassed: true });

  const kpage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  kpage.on('pageerror', (err) => pageErrors.push(err.message));
  await kpage.route('**/api/models/news*', (route) => (route.request().method() === 'GET' ? route.fulfill({ contentType: 'application/json', body: '{"model":null}' }) : route.continue()));
  // The turn itself is the server's own (agent.js runAgent: the fallback, the card, the followed key), run here in this
  // process with the provider stood in for: a model with no key fails as the real dispatcher fails it, before any request,
  // and any other answers with the id it was asked for. What it says goes back to the page as the stream would.
  const asked = [];
  // Models the stand-in fails as their provider failing on every key would (fix round 1, item 3).
  const failing = new Set();
  await kpage.route('**/api/chats/*/run', async (route) => {
    const request = route.request();
    const body = JSON.parse(request.postData() || '{}');
    const chatId = decodeURIComponent(new URL(request.url()).pathname.split('/')[3]);
    const user = await store.getUserById('u-keycard');
    const lines = [];
    const entries = [];
    const stream = async function* standIn(opts) {
      entries.push(opts.entry.id);
      if (opts.entry.provider === 'anthropic') {
        yield* streamCompletion(opts);
        return;
      }
      if (failing.has(opts.entry.id)) throw Object.assign(new Error('the provider failed on every key'), { upstream: true });
      yield { type: 'text', delta: `Answered by ${opts.entry.id}.` };
      yield { type: 'done', stopReason: 'end_turn', toolCalls: [], usage: { input: 10, output: 5 } };
    };
    const emit = (event, data) => {
      lines.push(`event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`);
      return true;
    };
    await runAgent({ userId: user.id, user, chatId, modelId: body.model, follow: body.follow ?? null, emit, stream }).catch((err) => {
      emit('error', { message: err.message });
      emit('done', { stopReason: 'error' });
    });
    asked.push({ chatId, follow: body.follow ?? null, model: body.model, entries });
    await route.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' }, body: lines.join('') });
  });
  await kpage.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await kpage.waitForSelector('#gate:not([hidden])');
  await kpage.fill('#gate-email', 'keycard@test.local');
  await kpage.fill('#gate-password', password);
  await kpage.click('#gate-submit');
  await kpage.waitForSelector('#model-chip');
  await kpage.waitForTimeout(500);
  await kpage.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
  const cardSeen = () =>
    kpage.evaluate(() => {
      // The newest card: an older one a later turn passed by keeps only its title (fix round 1, item 2).
      const card = [...document.querySelectorAll('.keycard')].at(-1);
      if (!card) return null;
      const get = /** @type {HTMLAnchorElement | null} */ (card.querySelector('[data-keycard-get]'));
      const steps = /** @type {HTMLAnchorElement | null} */ (card.querySelector('[data-keycard-steps]'));
      const go = card.querySelector('[data-keycard-continue]');
      return {
        role: card.getAttribute('role'),
        title: document.getElementById(card.getAttribute('aria-labelledby') || '')?.textContent || '',
        add: card.querySelector('.keycard__add')?.textContent || '',
        get: get && { href: get.href, target: get.target, rel: get.rel, text: get.textContent, primary: get.classList.contains('btn--primary') },
        steps: steps && { href: steps.getAttribute('href'), target: steps.target, rel: steps.rel, text: steps.textContent },
        label: card.querySelector('label')?.textContent || '',
        go: go && { text: go.textContent, primary: go.classList.contains('btn--primary') },
        polite: !!card.closest('[aria-live="polite"]'),
        stopped: !!document.querySelector('.stopnote--interrupted'),
        active: document.activeElement?.id || document.activeElement?.tagName || '',
      };
    });
  const names = { en: WORDS.en, vi: WORDS.vi };
  const cardRight = (seen, lang) =>
    !!seen &&
    seen.role === 'group' &&
    seen.title === names[lang]['needKey.title.no_key'] &&
    seen.add === fill(names[lang][lang === 'en' ? 'needKey.addAn' : 'needKey.add'], { provider: 'OpenRouter' }) &&
    seen.get?.href === 'https://openrouter.ai/settings/keys' && seen.get.target === '_blank' && seen.get.rel === 'noopener' && seen.get.text === fill(names[lang][lang === 'en' ? 'needKey.getAn' : 'needKey.get'], { provider: 'OpenRouter' }) &&
    seen.steps?.href === `/docs/keys/openrouter.html${lang === 'en' ? '#en' : ''}` && seen.steps.target === '_blank' && seen.steps.rel === 'noopener' && seen.steps.text === names[lang]['needKey.steps'] &&
    seen.label === fill(names[lang]['needKey.paste'], { n: 1 }) &&
    seen.go?.text === names[lang]['chat.continue'] && !seen.go.primary && seen.get.primary;

  // 1. An account that never chose a model and holds no key: the card, where the reply would have been.
  await kpage.fill('#input', 'Hello there');
  const before = await kpage.evaluate(() => document.activeElement?.id || '');
  await kpage.keyboard.press('Enter');
  await kpage.waitForSelector('.keycard', { timeout: 20_000 }).catch(() => {});
  const first = await cardSeen();
  check('nothing can run: the key card, in English, with the provider the guide offers first, its links and the box', cardRight(first, 'en'), JSON.stringify(first));
  check('  never "Stopped partway", never a provider that failed', !!first && !first.stopped && !/Anthropic|Claude|No API key/i.test(await kpage.evaluate(() => document.getElementById('messages').textContent)));
  check('  announced politely where it appears, and focus left where it was', !!first?.polite && first.active === before, `${before} → ${first?.active}`);
  // Fix round 1 (A): nothing was said, so no empty reply is drawn above the card, once the turn is over.
  const emptyReplies = () => kpage.evaluate(() => [...document.querySelectorAll('#messages .msg--assistant')].filter((m) => !m.querySelector('.prose, .block, .plan, .think') && !m.textContent.trim()).length);
  await kpage.waitForFunction(() => document.getElementById('stop')?.hidden !== false, null, { timeout: 10_000 }).catch(() => {});
  await kpage.waitForTimeout(300);
  const emptyHere = await emptyReplies();
  check('  and no empty reply above it', emptyHere === 0, String(emptyHere));
  // Opened again as a person opens it: the page loaded afresh, and the conversation pressed in the list.
  const chatId = asked[0]?.chatId;
  const reopen = async () => {
    await kpage.reload({ waitUntil: 'domcontentloaded' });
    await kpage.waitForSelector('#model-chip');
    await kpage.waitForTimeout(400);
    await kpage.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
    await kpage.click(`.chat-row[data-chat="${chatId}"] .chat-item`);
    await kpage.waitForTimeout(500);
  };
  await setPrefs('u-keycard', { language: 'vi' });
  await reopen();
  await kpage.waitForSelector('.keycard', { timeout: 15_000 }).catch(() => {});
  const inVi = await cardSeen();
  check('  drawn again from what the turn kept, in Vietnamese', cardRight(inVi, 'vi'), JSON.stringify(inVi));
  check('  with no empty reply above it there either', (await emptyReplies()) === 0);
  await setPrefs('u-keycard', { language: 'en' });
  await reopen();
  await kpage.waitForSelector('.keycard [data-keycard-continue]', { timeout: 15_000 }).catch(() => {});
  // Fix round 1, item 2: the card left as it is and another message sent: that turn ends with a card of its own, and the first
  // keeps only its title. Pressing its Continue now would run from the conversation's end, not from where it stands.
  await kpage.fill('#input', 'Still there?');
  await kpage.keyboard.press('Enter');
  await kpage.waitForFunction(() => document.querySelectorAll('.keycard').length === 2 && document.getElementById('stop')?.hidden !== false, null, { timeout: 20_000 }).catch(() => {});
  const passedBy = await kpage.evaluate(() => [...document.querySelectorAll('.keycard')].map((c) => ({ title: !!c.querySelector('.keycard__title'), go: !!c.querySelector('[data-keycard-continue]'), box: !!c.querySelector('[data-key-box]'), links: !!c.querySelector('[data-keycard-get], [data-keycard-steps]'), add: !!c.querySelector('.keycard__add') })));
  check('a card passed by: after another message, the first keeps only its title, and only the newest can run', passedBy.length === 2 && passedBy[0].title && !passedBy[0].go && !passedBy[0].box && !passedBy[0].links && !passedBy[0].add && passedBy[1].go && passedBy[1].box, JSON.stringify(passedBy));

  // 2. At a phone's width, nothing overflows.
  await kpage.setViewportSize({ width: 390, height: 844 });
  await kpage.waitForTimeout(250);
  const narrow = await kpage.evaluate(() => {
    const card = [...document.querySelectorAll('.keycard')].at(-1);
    const parts = card ? [card, ...card.querySelectorAll('a, input, button, p')] : [];
    return { page: document.documentElement.scrollWidth, widest: Math.max(0, ...parts.map((el) => el.getBoundingClientRect().right)), left: Math.min(Infinity, ...parts.map((el) => el.getBoundingClientRect().left)) };
  });
  check('at 390 px wide, nothing in the card or the page overflows', narrow.page <= 390 && narrow.widest <= 390 && narrow.left >= 0, JSON.stringify(narrow));
  check('  and no empty reply above the card at that width', (await emptyReplies()) === 0);
  await kpage.setViewportSize({ width: 1280, height: 900 });
  await kpage.waitForTimeout(150);

  // 3. By keyboard alone: the links, the box, a key pasted and checked, then Continue.
  await kpage.focus('.keycard [data-keycard-get]');
  await kpage.keyboard.press('Tab');
  const onSteps = await kpage.evaluate(() => document.activeElement?.hasAttribute('data-keycard-steps'));
  await kpage.keyboard.press('Tab');
  const onBox = await kpage.evaluate(() => document.activeElement?.matches('.keycard [data-key-box]'));
  check('by keyboard: the key page, then its steps, then the box', onSteps && onBox, `${onSteps} ${onBox}`);
  // A stand-in key of the right shape: the suite's key checks are off (KEY_CHECKS=off), so nothing is asked of OpenRouter.
  // Pasted into the focused box, as Ctrl+V does (fix round 1, item 5), with the label a provider's page puts beside it: the
  // paste path, the split into parts, and the label left out. A key typed and checked on Enter goes through the same boxes
  // in the guide's own steps above.
  const beforeCheck = await cardSeen();
  const pasted = await kpage.evaluate((value) => {
    const box = /** @type {HTMLInputElement} */ (document.activeElement);
    const data = new DataTransfer();
    data.setData('text/plain', value);
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    box.dispatchEvent(event);
    return { taken: event.defaultPrevented, box: box.matches('.keycard [data-key-box]') };
  }, `Key: sk-or-v1-${'k'.repeat(48)}`);
  await kpage.waitForSelector('.keycard .onbk__row.is-ok', { timeout: 15_000 }).catch(() => {});
  const lockedValue = await kpage.evaluate(() => /** @type {HTMLInputElement | null} */ (document.querySelector('.keycard [data-key-done]'))?.value || '');
  const pasteNote = await kpage.evaluate(() => document.querySelector('.keycard .onbk__row.is-ok .onbk__note')?.textContent || '');
  check('a key pasted with its label beside it: the paste is taken, the label left out, the key kept, its box locked to its last four', pasted.taken && pasted.box && lockedValue === '…kkkk' && !pasteNote.includes(WORDS.en['onb.keys.onlyFirst']), JSON.stringify([pasted, lockedValue, pasteNote]));
  const kept = await cardSeen();
  check('Continue is the quiet button until the key checks out; then it is the one to press, and nothing ran on its own', !!beforeCheck && !beforeCheck.go.primary && !!kept && kept.go.primary && !kept.get.primary && asked.length === 2, JSON.stringify([beforeCheck?.go, kept?.go, kept?.get?.primary, asked.length]));
  check('  the key is kept for the account, under OpenRouter', (await store.getUserSetting('u-keycard', 'providerKeys'))?.openrouter?.length === 1);
  // Fix round 1, item 9: the kept box and the new blank one have names of their own, numbered as the guide numbers its boxes.
  const labels = await kpage.evaluate(() => [...document.querySelectorAll('.keycard label')].map((l) => l.textContent));
  check('  each box has its own name: the kept one and the new blank one', labels.length === 2 && labels[0] !== labels[1] && JSON.stringify(labels) === JSON.stringify([fill(WORDS.en['needKey.paste'], { n: 1 }), fill(WORDS.en['needKey.paste'], { n: 2 })]), JSON.stringify(labels));
  await kpage.keyboard.press('Tab');
  const onContinue = await kpage.evaluate(() => document.activeElement?.hasAttribute('data-keycard-continue'));
  await kpage.keyboard.press('Enter');
  await kpage.waitForFunction((pick) => document.getElementById('messages').textContent.includes(`Answered by ${pick}.`), PICK, { timeout: 20_000 }).catch(() => {});
  const replied = await kpage.evaluate((pick) => document.getElementById('messages').textContent.includes(`Answered by ${pick}.`), PICK);
  check('Continue, by keyboard, runs the turn again, following the new key: the pick for it answers', onContinue && replied && asked.at(-1)?.follow === 'openrouter' && asked.at(-1)?.entries[0] === PICK, JSON.stringify(asked.at(-1)));
  check('  the card keeps its first line, and nothing to press', await kpage.evaluate(() => !!document.querySelector('.keycard .keycard__title') && !document.querySelector('.keycard [data-keycard-continue]')));

  // 4. A model chosen that cannot run, with a key that can: the line above the reply, and "Use X from now on".
  await setPrefs('u-keycard', { defaultModel: 'anthropic/claude-opus-5' });
  await reopen();
  await kpage.waitForSelector('#input');
  await kpage.waitForTimeout(300);
  check('  opened again, the cards that are no longer the last word are their first line alone', await kpage.evaluate(() => document.querySelectorAll('.keycard').length === 2 && !document.querySelector('.keycard [data-keycard-continue], .keycard [data-key-box]')));
  await kpage.fill('#input', 'And again');
  await kpage.keyboard.press('Enter');
  await kpage.waitForSelector('.fallback-note', { timeout: 20_000 }).catch(() => {});
  const line = () => kpage.evaluate(() => ({ text: document.querySelector('.fallback-note .fallback-note__line')?.textContent || '', use: document.querySelector('.fallback-note .fallback-note__use')?.textContent || null, above: !!document.querySelector('.msg--assistant > .fallback-note:first-child') }));
  const said = await line();
  check('the line above the reply, in English, naming the model that answers, never the one that failed', said.text === fill(WORDS.en['fallback.no_key'], { model: 'KC Free' }) && said.above && !/Claude|Anthropic/.test(said.text), JSON.stringify(said));
  check('  with "Use KC Free from now on"', said.use === fill(WORDS.en['fallback.use'], { model: 'KC Free' }), String(said.use));
  check('  and the account\'s model is still its own', (await getPrefs('u-keycard')).defaultModel === 'anthropic/claude-opus-5');
  await kpage.click('.fallback-note__use');
  await kpage.waitForFunction(() => /kc-free:free/.test(document.getElementById('toasts')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  const toastSaid = await kpage.evaluate(() => document.getElementById('toasts')?.textContent || '');
  check('"Use X from now on" stores X as the account\'s choice, and says so as a model switch does', (await getPrefs('u-keycard')).defaultModel === PICK && toastSaid.includes(fill(WORDS.en['model.switched'], { model: 'kc-free:free' })) && (await line()).use === null, `${(await getPrefs('u-keycard')).defaultModel} | ${toastSaid}`);
  await setPrefs('u-keycard', { language: 'vi' });
  await reopen();
  await kpage.waitForSelector('.fallback-note', { timeout: 15_000 }).catch(() => {});
  const again = await line();
  check('  opened again, the same line, in Vietnamese, and no button for the model now in use', again.text === fill(WORDS.vi['fallback.no_key'], { model: 'KC Free' }) && again.use === null && again.above, JSON.stringify(again));
  await setPrefs('u-keycard', { language: 'en' });

  // 5. Fix round 1, item 3: two moves leave one line, naming the model that answered; a turn that moved and still ends with
  // the key card leaves no line saying a reply uses a model.
  const { AUTO_ROUTER } = await import('../server/autoPick.js');
  await setPrefs('u-keycard', { defaultModel: 'anthropic/claude-opus-5' });
  await reopen();
  failing.add(PICK);
  await kpage.fill('#input', 'Twice over');
  await kpage.keyboard.press('Enter');
  await kpage.waitForFunction((id) => document.getElementById('messages').textContent.includes(`Answered by ${id}.`) && document.getElementById('stop')?.hidden !== false, AUTO_ROUTER.id, { timeout: 20_000 }).catch(() => {});
  const replyLines = () => kpage.evaluate(() => [...([...document.querySelectorAll('#messages .msg--assistant')].at(-1)?.querySelectorAll('.fallback-note__line') || [])].map((l) => l.textContent));
  const twoMoves = await replyLines();
  check('two moves leave one line above the reply, naming the model that answered', JSON.stringify(twoMoves) === JSON.stringify([fill(WORDS.en['fallback.no_key'], { model: WORDS.en['models.autoName'] })]) && asked.at(-1)?.entries.join() === `anthropic/claude-opus-5,${PICK},${AUTO_ROUTER.id}`, JSON.stringify([twoMoves, asked.at(-1)?.entries]));
  await reopen();
  await kpage.waitForTimeout(300);
  check('  and the turn as kept, opened again, shows the same one line', JSON.stringify(await replyLines()) === JSON.stringify(twoMoves), JSON.stringify(await replyLines()));
  failing.add(AUTO_ROUTER.id);
  const linesBefore = await kpage.evaluate(() => document.querySelectorAll('#messages .fallback-note').length);
  await kpage.fill('#input', 'Nothing left');
  await kpage.keyboard.press('Enter');
  await kpage.waitForFunction(() => document.querySelectorAll('.keycard').length === 3, null, { timeout: 20_000 }).catch(() => {});
  const atCard = await kpage.evaluate(() => document.querySelectorAll('#messages .fallback-note').length);
  await kpage.waitForFunction(() => document.getElementById('stop')?.hidden !== false, null, { timeout: 10_000 }).catch(() => {});
  const afterTurn = await kpage.evaluate(() => document.querySelectorAll('#messages .fallback-note').length);
  check('a turn that moved twice and ends with the key card leaves no line saying a reply uses a model, as the card appears and after', atCard === linesBefore && afterTurn === linesBefore && asked.at(-1)?.entries.length === 3, JSON.stringify([linesBefore, atCard, afterTurn, asked.at(-1)?.entries]));
  failing.clear();
  await kpage.close();
  await recommend.setRecommended(recBefore);
  await recommend.setProviderPick('openrouter', recBefore.byProvider?.openrouter || {});
  for (const [name, value] of Object.entries(envBefore)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

section('the shared model keys are for guests: the notice once, by keyboard, at 390 px, "Add a key" opens the key step, and the key step says what happens for this account (Task 5b)');
{
  const { setApiKey } = await import('../server/settings.js');
  const rec = await import('../server/recommend.js');
  const { forgetSharedModelRule } = await import('../server/sharedModelKeys.js');
  const recBefore = await rec.getRecommended();
  const hadShared = process.env.OPENROUTER_API_KEY;
  // The deployment shares an OpenRouter key, and Auto is its suggestion: what an exempt account rides, and an ordinary one does not.
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-' + 'g'.repeat(64);
  await rec.setRecommended({ free: 'auto', freeSecond: null, paid: null });
  const where = `${WORDS.en['settings.title']} → ${WORDS.en['settings.tab.providers']}`;
  const kept = async () => !!((await store.getUserSetting('u-usage', 'prefs')) || {}).sharedKeyNoticeSeen;
  // The notice not yet answered, and the page opened again on it.
  const fresh = async () => {
    await setPrefs('u-usage', { sharedKeyNoticeSeen: false });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#model-chip');
    await page.waitForTimeout(500);
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {HTMLDialogElement} */ (d).close()));
  };
  const banner = () =>
    page.evaluate(() => {
      const el = document.getElementById('key-notice');
      return {
        shown: !!el && !el.hidden && el.getBoundingClientRect().height > 0,
        text: document.getElementById('key-notice-text')?.textContent?.trim() || '',
        add: document.getElementById('key-notice-add')?.textContent?.trim() || '',
        close: document.getElementById('key-notice-close')?.getAttribute('aria-label') || '',
        named: el?.getAttribute('role') === 'region' && el.getAttribute('aria-labelledby') === 'key-notice-text',
      };
    });
  const guideAt = () =>
    page.evaluate(() => ({
      open: !!document.querySelector('#onboarding[open]'),
      step: document.querySelector('#onb-steps [aria-current="step"]')?.getAttribute('data-step') || '',
      keyStep: !!document.querySelector('#onb-body .onbk__card'),
      line: document.querySelector('#onb-body .onb__state')?.textContent?.trim() || '',
      notice: document.getElementById('key-notice')?.hidden === true,
    }));
  try {
    await fresh();
    const shown = await banner();
    check('an ordinary account with no model key of its own is told once, under the header, in the owner\'s words', shown.shown && shown.text === WORDS.en['keyNotice.text'] && shown.add === WORDS.en['keyNotice.add'] && shown.close === WORDS.en['keyNotice.close'] && shown.named, JSON.stringify(shown));
    await page.evaluate(async () => (await import('/js/i18n.js')).setLanguage('vi'));
    const inVi = await banner();
    check('  vi: "Thêm key", in the owner\'s words', inVi.text === WORDS.vi['keyNotice.text'] && inVi.add === 'Thêm key' && inVi.close === WORDS.vi['keyNotice.close'], JSON.stringify(inVi));
    await page.evaluate(async () => (await import('/js/i18n.js')).setLanguage('en'));
    await shot('key-notice');

    // By keyboard: "Add a key", then its close; Enter on "Add a key" opens the guide on its key step.
    await page.focus('#key-notice-add');
    await page.keyboard.press('Tab');
    const after = await page.evaluate(() => document.activeElement?.id);
    await page.keyboard.press('Shift+Tab');
    const before = await page.evaluate(() => document.activeElement?.id);
    check('  by keyboard: "Add a key", then its close', after === 'key-notice-close' && before === 'key-notice-add', `${after} ${before}`);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#onb-body .onbk__card', { timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(400);
    const opened = await guideAt();
    check('  "Add a key" opens the guide at step 1, the key, and the notice goes', opened.open && opened.step === '1' && opened.keyStep && opened.notice, JSON.stringify(opened));
    check('  answered, it is kept on the account', await kept());
    // The key step, for this account: the deployment's shared key is not its, so nothing answers until it adds one.
    check('the key step, for an ordinary account beside a key the deployment shares: nothing can answer until a key is added', opened.line === fill(WORDS.en['onb.2.noKeyNone'], { where }), opened.line);
    await page.click('#onb-next');
    await page.waitForSelector('#onb-body .onb__tip', { timeout: 6000 }).catch(() => {});
    const second = await page.evaluate(() => ({ step: document.querySelector('#onb-steps [aria-current="step"]')?.getAttribute('data-step'), text: document.getElementById('onb-body').textContent.replace(/\s+/g, ' ') }));
    check('  Continue still works without a key, and step 2 says to add one first', second.step === '2' && second.text.includes(WORDS.en['onb.3.needKey']), JSON.stringify(second).slice(0, 200));
    await page.evaluate(() => /** @type {HTMLDialogElement} */ (document.getElementById('onboarding')).close());
    await page.waitForTimeout(200);
    check('  closed, the guide hands focus to the conversation, not to a button that has gone', await page.evaluate(() => document.activeElement?.id === 'thread'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#model-chip');
    await page.waitForTimeout(500);
    check('  and it is not said again on the next visit', !(await banner()).shown);

    // Closing it is an answer too.
    await fresh();
    await page.focus('#key-notice-close');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    const closed = await page.evaluate(() => ({ hidden: document.getElementById('key-notice').hidden, focus: document.activeElement?.id }));
    check('closed with its button: gone, focus on the conversation below it, and kept on the account', closed.hidden && closed.focus === 'thread' && (await kept()), JSON.stringify(closed));

    // On a phone.
    await page.setViewportSize({ width: 390, height: 844 });
    await fresh();
    const narrow = await page.evaluate(() => {
      const box = (id) => /** @type {HTMLElement} */ (document.getElementById(id)).getBoundingClientRect();
      const [add, close, whole] = [box('key-notice-add'), box('key-notice-close'), box('key-notice')];
      return {
        shown: !document.getElementById('key-notice').hidden && whole.height > 0,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        inside: [add, close, whole].every((r) => r.left >= 0 && r.right <= window.innerWidth + 0.5),
        targets: [add, close].every((r) => r.width >= 24 && r.height >= 24),
      };
    });
    check('at 390 px: shown whole, nothing wider than the screen, both buttons whole and big enough to press', narrow.shown && narrow.overflow <= 0 && narrow.inside && narrow.targets, JSON.stringify(narrow));
    await shot('key-notice-390');
    await page.click('#key-notice-add');
    await page.waitForSelector('#onb-body .onbk__card', { timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(300);
    const phoneGuide = await guideAt();
    check('  "Add a key" opens the key step there too', phoneGuide.open && phoneGuide.step === '1' && phoneGuide.keyStep, JSON.stringify(phoneGuide));
    await page.evaluate(() => /** @type {HTMLDialogElement} */ (document.getElementById('onboarding')).close());
    await page.setViewportSize({ width: 1280, height: 900 });

    // Where the guide is not on the page (a page cached from before it), "Add a key" opens Settings → Providers.
    await fresh();
    await page.evaluate(() => document.getElementById('onboarding')?.remove());
    await page.click('#key-notice-add');
    await page.waitForSelector('#settings[open]', { timeout: 5000 }).catch(() => {});
    const tab = await page.evaluate(() => document.querySelector('#settings .tab.is-active')?.getAttribute('data-tab'));
    check('where the guide is not on the page, "Add a key" opens Settings → Providers instead', tab === 'providers', String(tab));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#model-chip');

    // An administrator may spend the shared keys: no notice, and the key step says free models answer on the shared key.
    await store.setUserRole('u-usage', 'admin');
    forgetSharedModelRule('u-usage');
    await fresh();
    check('an administrator, who may spend the shared keys, is not told', !(await banner()).shown);
    await page.evaluate(() => document.getElementById('open-onboarding')?.click());
    await page.waitForSelector('#onb-body .onb__state', { timeout: 6000 }).catch(() => {});
    const exempt = await guideAt();
    check('  and its key step says free models answer on the key Ephapse shares until it adds one', exempt.line === WORDS.en['onb.2.noKeyShared'], exempt.line);
    await page.evaluate(() => /** @type {HTMLDialogElement} */ (document.getElementById('onboarding')).close());
    // A deployment that shares no model key (fix round 1): even an administrator's key step says nothing answers without one.
    delete process.env.OPENROUTER_API_KEY;
    await fresh();
    await page.evaluate(() => document.getElementById('open-onboarding')?.click());
    await page.waitForSelector('#onb-body .onb__state', { timeout: 6000 }).catch(() => {});
    const unshared = await guideAt();
    check('  with no model key to share, its key step says nothing can answer until a key is added', unshared.line === fill(WORDS.en['onb.2.noKeyNone'], { where }), unshared.line);
    await page.evaluate(() => /** @type {HTMLDialogElement} */ (document.getElementById('onboarding')).close());
    await store.setUserRole('u-usage', 'user');
    forgetSharedModelRule('u-usage');
    // And an ordinary account there is not told it lost a key the deployment never shared.
    await fresh();
    check('a deployment that shares no model key: an ordinary account with no key of its own is not told', !(await banner()).shown);
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-' + 'g'.repeat(64);

    // An ordinary account that holds a model key of its own is not told either.
    await setApiKey('u-usage', 'orcarouter', 'sk-orca-' + 'n'.repeat(40));
    await fresh();
    check('an ordinary account holding a model key of its own is not told', !(await banner()).shown);
    await setApiKey('u-usage', 'orcarouter', '');
  } finally {
    if (hadShared === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = hadShared;
    await store.setUserRole('u-usage', 'user');
    forgetSharedModelRule('u-usage');
    await rec.setRecommended(recBefore);
    await setPrefs('u-usage', { sharedKeyNoticeSeen: true });
  }
}

section('nothing went wrong in the page');
check('no errors', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 400));

await browser.close();
await new Promise((r) => server.close(r));
realLog(failures === 0 ? '\n\x1b[32mUsage and the guide hold, in a real browser.\x1b[0m\n' : `\n\x1b[31m${failures} check(s) failed.\x1b[0m\n`);
process.exit(failures === 0 ? 0 : 1);

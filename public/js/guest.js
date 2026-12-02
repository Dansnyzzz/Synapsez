import { t } from './i18n.js';
import { googleFreeTier } from './key-guides.js';

// Trying Ephapse without an account, in the browser (1.36.0, Task 8; the server's side is server/guests.js). A visitor
// with no session lands in the chat, not on the sign-in page, when guest mode is on and this browser has never signed
// in here (the server's device note decides that: `guest.returning`). A thin bar says so, with Sign up free and Sign
// in; a line under the box says what sending agrees to. The first send is the moment a guest is made: the check that
// the visitor is a person (Cloudflare Turnstile, its script loaded only then), then POST /api/guest with the versions
// of the documents that line named. A guest has one message (owner, 2026-12-01); after it the box becomes "Sign up free
// to continue". Each feature only an account has asks at its own entry in app.js (`guestStop`), so it says "Sign up
// free" however it is reached (the rail, a conversation's menu, a shortcut, a link, a file dropped); and the server
// refuses it too, whatever the page shows. Every refusal that belongs to being a guest goes through one handler in
// app.js (`onGuestRefusal`), guest mode turned off included.
//
// Nothing here names the service behind the check to the person: it is said as "the check that you are a person".

// Turnstile's script, from its own origin: it must not be served from anywhere else, and the page's policy allows that
// origin for scripts and frames and nothing more of it (server/securityHeaders.js). Explicit rendering: the widget is
// drawn when this page asks, at the first send.
export const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
// What the widget is solved for. The server refuses a token solved for anything else (server/turnstile.js).
export const TURNSTILE_ACTION = 'guest';
// How long the check may take before it is said to have failed, unless it has asked the person to do something.
const CHECK_MS = 30_000;

/** @param {{ role?: string } | null | undefined} user */
export const isGuest = (user) => user?.role === 'guest';

/**
 * Whether a visitor with no session lands in the chat as a would-be guest: guest mode is on, the page has the public
 * site key to draw the check with, this browser has never signed in here, and the deployment has its first account
 * (with none, the gate offers to create it, as before).
 *
 * @param {any} session  /api/session
 */
export function guestDoorOpen(session) {
  const guest = session?.guest;
  return !session?.authed && !session?.needsSetup && guest?.on === true && !!guest.siteKey && guest.returning !== true;
}

/**
 * Whether a guest's model picker offers this model: Auto, one priced at nothing, or one on Google's free tier (every
 * Gemini model but the Pro ones, the rule the server holds a guest to, key-guides.js), and never CoArena, which only a
 * person's own pick may send anything to. The server refuses the rest anyway (403 guest_free_only).
 *
 * @param {any} model
 */
export function guestMayPick(model) {
  if (!model) return false;
  const id = String(model.id || '');
  const provider = String(model.provider || id.split('/')[0]);
  if (provider === 'coarena') return false;
  if (id === 'auto') return true;
  // Google's free is its free tier and nothing else: never a Pro model, however a row or a suggestion is priced.
  if (provider === 'google') return googleFreeTier(model);
  return model.isFree === true;
}

/**
 * What a refusal of the door or of a guest's message means for the page: back to the sign-in page (guest mode off, or
 * a browser that has signed in here since the page loaded), the box turned into the way to sign up (the one message
 * had, or a limit reached), or a sentence under the box with what was typed kept.
 *
 * @param {{ code?: string, message?: string } | null | undefined} err
 * @returns {{ to: 'signin' | 'wall' | 'say', message: string, code: string }}
 */
export function guestRefusal(err) {
  const message = String(err?.message || '') || t('guest.checkFailed');
  const code = String(err?.code || '');
  switch (code) {
    case 'guest_off':
    case 'guest_returning':
      return { to: 'signin', message, code };
    case 'guest_signup':
    case 'guest_cap':
    case 'guest_ip_cap':
      return { to: 'wall', message, code };
    default:
      return { to: 'say', message, code };
  }
}

/**
 * What came over when a guest signed up or in (the server's `carriedOver: { chats, notCarried }`), as one sentence a
 * piece: the conversations that came with the account, and those that did not fit under its limits.
 *
 * @param {{ chats?: number, notCarried?: number } | null | undefined} carried
 * @returns {string[]}
 */
export function carriedLines(carried) {
  const chats = Math.max(0, Number(carried?.chats) || 0);
  const left = Math.max(0, Number(carried?.notCarried) || 0);
  return [
    chats === 1 ? t('guest.carried.one') : chats > 1 ? t('guest.carried.many', { n: chats }) : '',
    left === 1 ? t('guest.notCarried.one') : left > 1 ? t('guest.notCarried.many', { n: left }) : '',
  ].filter(Boolean);
}

/** @type {Promise<any> | null} */
let loading = null;

/** Turnstile's script, once per page, and only when a visitor sends. */
function loadCheck() {
  const ready = /** @type {any} */ (window).turnstile;
  if (ready) return Promise.resolve(ready);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.addEventListener('load', () => {
      const api = /** @type {any} */ (window).turnstile;
      if (api) resolve(api);
      else reject(new Error('check'));
    });
    script.addEventListener('error', () => {
      // Another send may try again: a script that did not load is not kept as loading.
      loading = null;
      script.remove();
      reject(new Error('check'));
    });
    document.head.append(script);
  });
  return loading;
}

/**
 * The check that the visitor is a person, drawn in `host`: usually invisible, and shown only when it needs the person
 * to do something (`appearance: 'interaction-only'`). Resolves with the token, single-use, for POST /api/guest.
 *
 * @param {{ host: HTMLElement, siteKey: string, language: string, onAsk?: () => void }} how
 * @returns {Promise<string>}
 */
async function solveCheck({ host, siteKey, language, onAsk }) {
  const turnstile = await loadCheck();
  return new Promise((resolve, reject) => {
    /** @type {any} */
    let widget = null;
    let settled = false;
    const finish = (done, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (widget != null) turnstile.remove(widget);
      } catch {
        // gone already
      }
      done(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('timeout')), CHECK_MS);
    try {
      widget = turnstile.render(host, {
        sitekey: siteKey,
        action: TURNSTILE_ACTION,
        appearance: 'interaction-only',
        theme: 'auto',
        size: 'flexible',
        language,
        retry: 'never',
        'refresh-expired': 'never',
        callback: (token) => finish(resolve, String(token || '')),
        // Answered here: true tells the widget the failure was handled, so it says nothing of its own. Its error code goes
        // to the console instead, so the owner can read why (110200: the host is not on the widget); it is a code, never
        // the token, and the person still sees only the sentence.
        'error-callback': (code) => {
          console.warn('The check that you are a person failed in the browser:', String(code ?? ''));
          finish(reject, new Error('check'));
          return true;
        },
        'expired-callback': () => finish(reject, new Error('expired')),
        'timeout-callback': () => finish(reject, new Error('timeout')),
        'unsupported-callback': () => finish(reject, new Error('unsupported')),
        // It needs the person: no time limit while they do it, and the line above it says what to do.
        'before-interactive-callback': () => {
          clearTimeout(timer);
          onAsk?.();
        },
      });
    } catch {
      finish(reject, new Error('check'));
    }
  });
}

/**
 * The guest's pieces of the page: the bar, the line under the box, the check, the box turned into the way to sign up,
 * and the "Sign up free" dialog a blocked feature opens. app.js decides when; this draws them.
 *
 * @param {{
 *   api: { guest: (body: any) => Promise<any> },
 *   language: () => string,
 *   signUp: () => void,
 *   signIn: () => void,
 * }} deps
 */
export function createGuestView({ api, language, signUp, signIn }) {
  const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
  const bar = $('guest-bar');
  const barText = $('guest-bar-text');
  const consent = $('guest-consent');
  const check = $('guest-check');
  const widget = $('guest-check-widget');
  const say = $('guest-check-say');
  const wall = $('guest-wall');
  const wallText = $('guest-wall-text');
  const composer = $('composer');
  const nudge = /** @type {HTMLDialogElement} */ ($('guest-nudge'));
  const nudgeText = $('guest-nudge-text');

  /** 'visitor' (no session yet), 'guest', or null (an account, or the sign-in page). */
  let mode = /** @type {'visitor' | 'guest' | null} */ (null);
  /** The sentence the box was turned into, or null while the box is the box. */
  let walled = /** @type {string | null} */ (null);
  /** The string it was read from, when it was this page's own: said again in a language chosen since. */
  let walledKey = /** @type {string | null} */ (null);
  /** Whether it was the guest's own message that was had (not a limit that held it back): only then does the bar say so. */
  let walledUsed = false;

  for (const id of ['guest-signup', 'guest-wall-signup', 'guest-nudge-signup']) {
    $(id).addEventListener('click', () => {
      if (nudge.open) nudge.close();
      signUp();
    });
  }
  for (const id of ['guest-signin', 'guest-wall-signin']) $(id).addEventListener('click', () => signIn());
  $('guest-nudge-close').addEventListener('click', () => nudge.close());

  function paint() {
    const app = $('app');
    app.classList.toggle('is-visitor', mode === 'visitor');
    app.classList.toggle('is-guest', mode === 'guest');
    bar.hidden = !mode;
    barText.textContent = walled && walledUsed ? t('guest.bar.used') : t('guest.bar.one');
    // Agreed by sending: said until the guest is made, when what was agreed is kept with it.
    consent.hidden = mode !== 'visitor';
    wall.hidden = !mode || !walled;
    composer.hidden = !!mode && !!walled;
    if (walled) wallText.textContent = walled;
  }

  return {
    /** @param {'visitor' | 'guest' | null} next */
    setMode(next) {
      mode = next;
      if (!mode) {
        walled = null;
        this.say('');
      }
      paint();
    },
    mode: () => mode,
    /** The language changed: the bar, and a wall this page wrote, say it in the new one. */
    repaint() {
      if (walled && walledKey) walled = t(walledKey);
      paint();
    },
    /**
     * The box becomes the way to sign up, with this sentence; null gives the box back. `used`: it was the guest's own
     * message that was had (403 guest_signup, or its allowance spent), so the bar says so; a limit says nothing of it.
     *
     * @param {string | null} sentence @param {{ used?: boolean }} [how]
     */
    wall(sentence, { used = false } = {}) {
      walled = sentence || null;
      walledKey = null;
      walledUsed = !!walled && used;
      paint();
    },
    walled: () => walled,
    /**
     * What a guest's boot data or a fresh read says of its one message (`guest.allowance: { used, left, cap? }`): spent,
     * or held back by a limit, the box is the way to sign up; otherwise the box is the box.
     *
     * @param {{ used?: number, left?: number, cap?: string } | null | undefined} allowance
     */
    allowance(allowance) {
      if (!allowance) return;
      if (Number(allowance.left) > 0 && !allowance.cap) return this.wall(null);
      const cap = allowance.cap === 'ip' || allowance.cap === 'all' ? allowance.cap : 'guest';
      this.wall(t(`guest.wall.${cap}`), { used: cap === 'guest' });
      walledKey = `guest.wall.${cap}`;
    },
    /** A line under the box: why the check or the door said no. Empty hides it. @param {string} sentence */
    say(sentence) {
      say.textContent = sentence || '';
      check.hidden = !sentence && !check.classList.contains('is-checking');
    },
    /**
     * "Sign up free to use this", over what was pressed. Focus goes back there when it closes (the dialog's own rule).
     * @param {string} [sentence]
     */
    nudge(sentence) {
      nudgeText.textContent = sentence || t('guest.blocked');
      if (!nudge.open) nudge.showModal();
      $('guest-nudge-signup').focus();
    },
    /**
     * Make the guest: the check, then the door. Resolves with `{ ok: true }`, or `{ ok: false, refusal }` saying where
     * the page goes (guestRefusal); a check that did not pass is said under the box, and nothing is sent.
     *
     * @param {{ siteKey: string, legal: { notice?: string, terms?: string, usage?: string } }} about
     */
    async enter({ siteKey, legal }) {
      this.say('');
      check.classList.add('is-checking');
      check.hidden = false;
      say.textContent = t('guest.checking');
      let token;
      try {
        token = await solveCheck({ host: widget, siteKey, language: language(), onAsk: () => { say.textContent = t('guest.checkAsk'); } });
      } catch {
        check.classList.remove('is-checking');
        const refusal = { to: /** @type {const} */ ('say'), message: t('guest.checkFailed'), code: 'check' };
        this.say(refusal.message);
        return { ok: false, refusal };
      }
      try {
        await api.guest({ token, consent: legal?.notice, terms: legal?.terms, usage: legal?.usage });
        check.classList.remove('is-checking');
        this.say('');
        return { ok: true };
      } catch (err) {
        check.classList.remove('is-checking');
        const refusal = guestRefusal(err);
        this.say(refusal.to === 'say' ? refusal.message : '');
        return { ok: false, refusal };
      }
    },
  };
}

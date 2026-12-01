import crypto from 'node:crypto';
import { getStore } from './store/index.js';
import {
  hashPassword,
  verifyPassword,
  DUMMY_PASSWORD_HASH,
  sha256,
  randomToken,
  numericCode,
  totpSecret,
  totpUri,
  verifyTotp,
  matchingTotpStep,
  recoveryCodes,
  encryptSecret,
  decryptSecret,
} from './crypto.js';
import { totpContext } from './secretContexts.js';
import { sendEmail, resetEmail, confirmEmail, publicUrl, emailBackend } from './email.js';
import { getPrefs } from './settings.js';
import { networkOf, agentOf } from './audit.js';
import { guestModeOn, GUEST_SAID, GUEST_KEEP_MS, isGuest } from './guests.js';

const COOKIE = 'ai_remote_session';
const MAX_AGE_SEC = 30 * 24 * 60 * 60;
/** The accounts this browser has signed in to with the right password (`knownDevice`). */
const DEVICE_COOKIE = 'eph_known';
const DEVICE_MAX_AGE_SEC = 365 * 24 * 60 * 60;
/** How many accounts one browser is remembered for. */
const DEVICE_ACCOUNTS = 5;
// A remembered session is renewed at most once in this long (owner, 2026-12-01: "Tự gia hạn").
const RENEW_EVERY_SEC = 24 * 60 * 60;

const RESET_TTL_MS = 60 * 60 * 1000;
/** How long a sign-up's confirmation code works. */
const CONFIRM_TTL_MS = 30 * 60 * 1000;
/** How long an address waits for its confirmation before another sign-up may take it. */
const UNCONFIRMED_HOLD_MS = 24 * 60 * 60 * 1000;

/**
 * Everyone signs in with their own email and password: no invite code, no shared
 * secret to remember. An emailed code appears in two places — confirming a new
 * account's email (since 2026-11-09, wherever mail can be sent) and resetting a
 * forgotten password.
 *
 * Sessions are stateless HMAC-signed cookies: on Vercel each request may hit a
 * different instance, so there is nowhere to keep session state.
 */
function sessionSecret() {
  const secret = process.env.SESSION_SECRET || process.env.ACCESS_TOKEN;
  if (!secret) throw new Error('Set SESSION_SECRET — refusing to issue sessions without one.');
  return crypto.createHash('sha256').update(`ai-remote:session:${secret}`).digest();
}

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function verify(value) {
  if (typeof value !== 'string') return null;
  const dot = value.lastIndexOf('.');
  if (dot < 1) return null;
  const body = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1));
  let expected;
  try {
    expected = Buffer.from(crypto.createHmac('sha256', sessionSecret()).update(body).digest('base64url'));
  } catch {
    return null;
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/**
 * Issue a session cookie.
 *
 * `epoch` is the account's `session_epoch` at the moment of signing in. Changing
 * a password bumps that number, and every cookie carrying the old one stops
 * verifying — which is what makes "change your password" do the thing everybody
 * assumes it does. Without it a stolen session outlived the single action taken
 * to stop it, for the full thirty days.
 *
 * `remember` is what the sign-in checkbox controls. Unticked, the cookie gets
 * no Max-Age and so dies with the browser — which is the honest reading of
 * "don't remember me" on a machine that is not yours. The signed expiry stays
 * thirty days either way; the browser is the one being asked to forget.
 *
 * `sid` names this sign-in's row in `sessions` (2026-10-31): the device list
 * shows it, and signing it out stops this cookie on its next request. A new
 * sign-in mints one; `sid` is passed to keep one that already exists. If the
 * row cannot be written the cookie carries none and works as cookies always
 * did — a sign-in is not refused for the sake of a list.
 */
async function issue(req, res, user, remember = true, sid = null, { known = false, maxAgeSec = MAX_AGE_SEC } = {}) {
  const exp = Math.floor(Date.now() / 1000) + maxAgeSec;
  const epoch = Number(user.session_epoch) || 1;
  let id = sid;
  if (!id) {
    id = crypto.randomUUID();
    try {
      await getStore().createSession({
        id,
        userId: user.id,
        epoch,
        agent: agentOf(req.headers['user-agent']),
        network: networkOf(req.ip),
        expiresAt: new Date(exp * 1000).toISOString(),
      });
    } catch {
      id = null;
    }
  }
  const cookie = sign({
    uid: user.id,
    epoch,
    exp,
    rem: remember ? 1 : 0,
    ...(id ? { sid: id } : {}),
  });
  const session = sessionLine(req, cookie, remember ? maxAgeSec : null);
  // A sign-in with the right password marks this browser as known to the account (`knownDevice`),
  // only where the person asked to be remembered: on a borrowed computer it keeps nothing past
  // the session. A refreshed or adopted session is not a sign-in and marks nothing.
  res.setHeader('Set-Cookie', known && remember ? [session, deviceCookie(req, user.id)] : session);
}

// The session cookie's header line: HttpOnly, SameSite=Lax, Secure over TLS, and `Max-Age` only for a remembered one.
/** @param {any} req @param {string} value @param {number | null} maxAgeSec */
function sessionLine(req, value, maxAgeSec) {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  return [`${COOKIE}=${value}`, 'Path=/', ...(maxAgeSec ? [`Max-Age=${maxAgeSec}`] : []), 'HttpOnly', 'SameSite=Lax', ...(secure ? ['Secure'] : [])].join('; ');
}

/**
 * A remembered sign-in renews itself (owner, 2026-12-01: "Tự gia hạn"): it lasts thirty days from the person's last
 * visit, not from the sign-in. Asked by `requireAuth` once `currentUser` has accepted the cookie, so a session signed
 * out, or of an epoch a password change ended, is never renewed. At most once a day: only a cookie issued more than a day
 * ago. The same sign-in (`sid`) and epoch, thirty days from now; its row's end moves with it first, so the sweep never
 * removes a row whose cookie still works, and if that cannot be written nothing is renewed this time. The device note
 * is renewed for a year at the same moment, naming this account first.
 *
 * Never for a sign-in not remembered, which still ends with the browser; nor a guest's, which stays seven days; nor a
 * cookie from before sign-ins had rows (`adoptLegacySession` re-issues those). Never fails the request. Appended
 * (`res.append`), so a route that sets a cookie of its own still does; requests at once each renew the same sign-in.
 *
 * @param {any} req @param {any} res @param {any} user
 */
async function renewRemembered(req, res, user) {
  const payload = req.sessionPayload;
  if (!payload?.sid || payload.rem !== 1 || !req.sessionId || isGuest(user)) return;
  const now = Math.floor(Date.now() / 1000);
  if (Number(payload.exp) - now >= MAX_AGE_SEC - RENEW_EVERY_SEC) return;
  const exp = now + MAX_AGE_SEC;
  try {
    if (!(await getStore().extendSession(user.id, payload.sid, new Date(exp * 1000).toISOString()))) return;
  } catch {
    return;
  }
  const cookie = sign({ uid: user.id, epoch: Number(user.session_epoch) || 1, exp, rem: 1, sid: payload.sid });
  res.append('Set-Cookie', [sessionLine(req, cookie, MAX_AGE_SEC), deviceCookie(req, user.id)]);
}

/**
 * Whether this browser has signed in to the account a rate limit is counting for.
 *
 * An account's everywhere-ceiling stops a guess spread across many addresses; on its
 * own it also let a stranger with a dozen addresses lock the owner out for fifteen
 * minutes at a time (security review, 2026-11-09). A browser that once signed in to
 * that account with the right password carries a signed note saying so, and the
 * account-wide ceiling does not apply to it; the ceilings per address still do. The
 * note is HttpOnly and signed with the session secret, names accounts only by id,
 * and is never a session: it carries no `uid`.
 *
 * @param {any} req @param {string} accountKey  `user:<id>`, as the limiter counts it
 */
export function knownDevice(req, accountKey) {
  const id = /^user:(.+)$/.exec(String(accountKey || ''))?.[1];
  if (!id) return false;
  return knownAccounts(req).includes(id);
}

/**
 * Whether this browser has signed in to an account here before, and was remembered (1.36.0, Task 7; owner, 2026-12-01:
 * only a newcomer may try Ephapse as a guest). The device note says so: written on a sign-in with "Remember me" and on
 * signing up, kept through signing out. A sign-in that was not remembered leaves none, so on a computer that is not
 * theirs a person leaves nothing behind, and the next visitor there is a newcomer.
 *
 * @param {any} req
 */
export const browserHasSignedIn = (req) => knownAccounts(req).length > 0;

/** The account ids this browser's note names, or none. @param {any} req @returns {string[]} */
function knownAccounts(req) {
  const value = parseCookies(req?.headers?.cookie || '')[DEVICE_COOKIE];
  const note = value ? verify(value) : null;
  return note?.p === 'device' && Array.isArray(note.k) ? note.k.filter((k) => typeof k === 'string').slice(0, DEVICE_ACCOUNTS) : [];
}

/** The note naming this account first, the others after it. @param {any} req @param {string} userId */
function deviceCookie(req, userId) {
  const accounts = [userId, ...knownAccounts(req).filter((k) => k !== userId)].slice(0, DEVICE_ACCOUNTS);
  const note = sign({ p: 'device', k: accounts, exp: Math.floor(Date.now() / 1000) + DEVICE_MAX_AGE_SEC });
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  return [`${DEVICE_COOKIE}=${note}`, 'Path=/', `Max-Age=${DEVICE_MAX_AGE_SEC}`, 'HttpOnly', 'SameSite=Lax', ...(secure ? ['Secure'] : [])].join('; ');
}

export function clearSession(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
}

/**
 * Re-issue this browser's cookie at the current epoch.
 *
 * Used right after a password change: the whole point is to sign the *other*
 * sessions out, and throwing the person who just did it back to the sign-in
 * screen would be a strange reward for good security hygiene.
 */
export async function refreshSession(req, res, userId) {
  const user = await getStore().getUserById(userId);
  // Carry the old cookie's "remember me" answer over: a password change should
  // not quietly promote a browser-session cookie into a thirty-day one. A new
  // sign-in row too: the old one belongs to the epoch that just ended.
  const previous = verify(parseCookies(req.headers.cookie)[COOKIE]);
  if (user) await issue(req, res, user, previous?.rem !== 0);
}

/**
 * Sign this browser out for good: its row is revoked as well as its cookie
 * cleared, so a copy of the cookie taken before does not sign anybody in.
 */
export async function endSession(req, res) {
  const raw = parseCookies(req.headers.cookie)[COOKIE];
  const payload = verify(raw);
  if (payload?.uid) {
    const store = getStore();
    // A cookie from before rows existed has none in it: its row is the one
    // derived from the cookie, written now if it never was, so that it is
    // there, revoked, for as long as the cookie could still be presented.
    const sid = payload.sid || legacySessionId(raw);
    if (!payload.sid) {
      await store
        .createSession({ id: sid, userId: payload.uid, epoch: Number(payload.epoch) || 1, agent: agentOf(req.headers['user-agent']), network: networkOf(req.ip), expiresAt: new Date(payload.exp * 1000).toISOString() })
        .catch(() => {});
    }
    await store.revokeSession(payload.uid, sid).catch(() => {});
  }
  clearSession(res);
}

/** Length-independent comparison so a wrong guess leaks nothing via timing. */
function secretEquals(a, b) {
  const ha = crypto.createHash('sha256').update(String(a ?? '')).digest();
  const hb = crypto.createHash('sha256').update(String(b ?? '')).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Issue a one-time credential and email it. The message carries both a short
 * code to type and a link to click; either works, and using one burns the other.
 * Only digests are stored, so a database dump cannot be replayed as a login.
 *
 * A password reset uses it, and since 2026-11-09 so does confirming a new
 * account's email (`kind: 'confirm'`).
 *
 * @param {{ user: any, req: any, kind?: 'reset' | 'confirm' }} options
 */
async function issueLink({ user, req, kind = 'reset' }) {
  const token = randomToken(32);
  const code = numericCode(6);
  const confirming = kind === 'confirm';

  await getStore().createAuthToken({
    tokenHash: sha256(token),
    codeHash: sha256(code),
    userId: user.id,
    kind,
    expiresAt: new Date(Date.now() + (confirming ? CONFIRM_TTL_MS : RESET_TTL_MS)).toISOString(),
  });

  const link = `${publicUrl(req)}/?${confirming ? 'confirm' : 'reset'}=${encodeURIComponent(token)}`;
  const language = await mailLanguage(user, req);
  return sendEmail({ to: user.email, ...(confirming ? confirmEmail(link, code, language) : resetEmail(link, code, language)) });
}

/**
 * Whether a new account confirms its email before it can be used (owner,
 * 2026-11-09). Until then an address was only checked for its shape, so an
 * account could be made in anybody's name and the event emails went to whoever
 * was typed. `EMAIL_CONFIRMATION` is `on` or `off`; unset, it is on whenever
 * this deployment can actually send mail — with no mail set up, a code nobody
 * can receive would lock every new account out.
 */
export function confirmationRequired() {
  const set = String(process.env.EMAIL_CONFIRMATION ?? '').trim().toLowerCase();
  if (/^(1|on|true|yes)$/.test(set)) return true;
  if (/^(0|off|false|no)$/.test(set)) return false;
  return emailBackend() !== 'console';
}

/**
 * An error the sign-in page answers with the code box. `sent` is false when no new code
 * went out because the account's code-sending limit was spent: the box still shows, for
 * the last code, and the words say none was sent.
 *
 * @param {string} email @param {boolean} [sent]
 */
// Each sentence its own `new Error('…')`, so scripts/server-messages.js reads both for server/i18n.
const unconfirmed = (email, sent = true) =>
  Object.assign(
    sent
      ? new Error('Confirm your email first: enter the 6-digit code we sent to it.')
      : new Error('Confirm your email first. No new code was sent, because too many were asked for: enter the last code we sent, or ask for a new one later.'),
    { status: 403, code: 'email_unconfirmed', email, sent },
  );

/*
 * How a sign-in route meters what it does (1.33.3 review): `meter(action)` counts one attempt
 * in that action's buckets (ratelimit.js `consume`) and answers null, or what to say when the
 * limit is spent. Required, so nothing here can run unmetered by being called without one.
 */
function requireMeter(meter) {
  if (typeof meter !== 'function') throw Object.assign(new Error('Signing up or in was called without a rate-limit meter.'), { status: 500 });
  return meter;
}

/** A spent limit as the error the route answers with: a 429 and when to try again. */
const overLimit = (blocked) => Object.assign(new Error(blocked.body.error), { status: blocked.status, code: blocked.body.code, retryAfterSec: blocked.retryAfterSec });

/*
 * Every confirmation code a sign-in or a sign-up sends again goes through here (1.33.3 review),
 * counted in the same `confirm-send` buckets as "Send a new code": five an hour per address
 * and account, twenty for the account. Past that the code box still shows, and says that no
 * new code was sent. Always throws.
 */
async function askForCode(user, req, meter) {
  const spent = await meter('confirm-send');
  if (!spent) await issueLink({ user, req, kind: 'confirm' });
  throw unconfirmed(user.email, !spent);
}

/*
 * Signing up again with an address that waits for its code (1.33.3; owner, live: the code
 * never came, they left the code screen, and "already registered" was a dead end). Always
 * throws. With the password the account was made with it is a sign-in for that account: a
 * fresh code and the code box, nothing made and nothing changed. With another, it says how
 * to get back, and the pending account keeps its credentials: replacing them would let
 * anyone take over a sign-up waiting for its code. The password is counted as a sign-in
 * attempt, and a wrong one carries the account's id so the route records it as /api/login does.
 */
async function answerWaiting(user, password, req, meter) {
  const guessing = await meter('login');
  if (guessing) throw overLimit(guessing);
  if (!(await verifyPassword(password, user.password_hash))) {
    throw Object.assign(new Error('That email is waiting to be confirmed. Sign in with the password you chose to get a new code, or use Forgot password.'), { status: 400, code: 'email_pending', accountId: user.id });
  }
  if (user.suspended_at) throw Object.assign(new Error('This account has been suspended.'), { status: 403 });
  await askForCode(user, req, meter);
}

/**
 * A fresh confirmation code for an account still waiting for one. Answers the same
 * whether or not the address has such an account, so it says nothing about who
 * signed up.
 *
 * @param {unknown} identifier  the email or the username
 */
export async function resendConfirmation(identifier, req) {
  const user = await findUserByIdentifier(identifier);
  if (user && !user.email_verified_at && !user.suspended_at) await issueLink({ user, req, kind: 'confirm' });
  return { ok: true };
}

/**
 * Confirm an account's email by the code typed or the link opened, and sign it in.
 * The code is scoped to the account, so six digits only have to be unguessable for
 * that one account within half an hour; the route limits the tries.
 *
 * @param {{ email?: unknown, code?: unknown, token?: unknown }} input
 */
export async function confirmAccount({ email, code, token }, req, res) {
  const store = getStore();
  let userId = null;
  if (token) {
    userId = await store.consumeAuthToken(sha256(String(token)), 'confirm');
  } else if (code && email) {
    const user = await findUserByIdentifier(email);
    if (user) userId = await store.consumeAuthCode(user.id, sha256(String(code).replace(/\D/g, '')), 'confirm');
  }
  if (!userId) throw Object.assign(new Error('That code is not right, or it has expired. Ask for a new one.'), { status: 400 });
  await store.markEmailVerified(userId);
  const user = await store.getUserById(userId);
  if (!user || user.suspended_at) throw Object.assign(new Error('This account has been suspended.'), { status: 403 });
  await issue(req, res, user, true, null, { known: true });
  return user;
}

/**
 * The language a message to this person is written in: the one they chose in
 * the app, else the one the browser asking for it prefers. Null in the account
 * means nobody has said (settings.js), and the browser on the reset page is
 * then the best evidence there is.
 */
export async function mailLanguage(user, req) {
  const chosen = await getPrefs(user.id)
    .then((prefs) => prefs?.language)
    .catch(() => null);
  if (chosen === 'vi' || chosen === 'en') return chosen;
  return /^\s*vi\b/i.test(String(req?.headers?.['accept-language'] || '')) ? 'vi' : 'en';
}

/**
 * What a username may be (owner, 2026-10-20): 3–24 of a–z, 0–9, `.` and `_`,
 * starting with a letter and not ending on a dot or doubling one. ASCII only —
 * a name that looks like somebody else's in another alphabet is how accounts
 * get impersonated — and never an `@`, so it can never be read as an email.
 */
const USERNAME_RE = /^[a-z][a-z0-9._]{2,23}$/;

/** Names that would read as the service itself speaking. */
const RESERVED_USERNAMES = new Set([
  'admin', 'administrator', 'root', 'support', 'help', 'system', 'security', 'owner', 'staff', 'moderator',
  // The old name stays reserved beside the new one: nobody can take either (rename 1.33.0).
  'ephapse', 'synapsez', 'api', 'www', 'mail', 'email', 'noreply', 'no_reply', 'null', 'undefined', 'anonymous',
]);

/**
 * A username as it is stored — lower case — or an error that says what is wrong.
 *
 * @param {unknown} raw
 */
export function normaliseUsername(raw) {
  const name = String(raw ?? '').trim().toLowerCase();
  if (!USERNAME_RE.test(name) || name.includes('..') || name.endsWith('.')) {
    throw Object.assign(new Error('A username is 3–24 letters, digits, dots or underscores, starting with a letter.'), { status: 400 });
  }
  if (RESERVED_USERNAMES.has(name)) {
    throw Object.assign(new Error('That username is reserved. Pick another.'), { status: 400 });
  }
  return name;
}

/**
 * The account an "email or username" box names: an email when it has an `@`,
 * a username otherwise. Null when there is none — callers must answer the same
 * either way, so nobody can learn which names exist.
 *
 * @param {unknown} identifier
 */
export async function findUserByIdentifier(identifier) {
  const value = String(identifier ?? '').trim().toLowerCase();
  if (!value) return null;
  const store = getStore();
  return value.includes('@') ? store.getUserByEmail(value) : store.getUserByUsername(value);
}

/** Whether a store error is the unique username index refusing a second one. */
const usernameTaken = (err) => /users_username_key|duplicate key.*username/i.test(String(err?.message || '')) || err?.constraint === 'users_username_key';

/**
 * Set or change an account's username; null when it is somebody else's.
 *
 * @param {string} userId
 * @param {unknown} raw
 */
export async function setUsername(userId, raw) {
  const name = normaliseUsername(raw);
  const store = getStore();
  const holder = await store.getUserByUsername(name);
  if (holder && holder.id !== userId) throw Object.assign(new Error('That username is taken.'), { status: 409 });
  try {
    return await store.updateUser(userId, { username: name });
  } catch (err) {
    // Two people claiming the same name in the same instant: the index decides.
    if (usernameTaken(err)) throw Object.assign(new Error('That username is taken.'), { status: 409 });
    throw err;
  }
}

/**
 * Always resolves the same way whether or not the account exists — otherwise
 * this endpoint becomes a way to enumerate who has an account here. Takes the
 * email or the username; the code goes to the email either way.
 */
export async function requestPasswordReset(identifier, req) {
  const user = await findUserByIdentifier(identifier);
  if (user) await issueLink({ user, req });
  return { ok: true };
}

export async function resetPassword({ token, code, email, password }) {
  if (String(password || '').length < 10) throw new Error('Use a password of at least 10 characters.');
  const store = getStore();

  let userId = null;
  if (token) {
    userId = await store.consumeAuthToken(sha256(token), 'reset');
  } else if (code && email) {
    // The same box as sign-in: the email, or the username.
    const user = await findUserByIdentifier(email);
    if (user) {
      userId = await store.consumeAuthCode(user.id, sha256(String(code).replace(/\D/g, '')), 'reset');
    }
  }
  if (!userId) throw new Error('That reset code or link is invalid, already used, or expired.');

  await store.setUserPassword(userId, await hashPassword(password));
  // Someone who can read the inbox has also proven the address.
  await store.markEmailVerified(userId);
  return store.getUserById(userId);
}

export async function changePassword(user, { current, next }) {
  if (!(await verifyPassword(current, user.password_hash))) {
    throw new Error('Your current password is not correct.');
  }
  const chosen = String(next || '');
  if (chosen.length < 10) throw new Error('Use a password of at least 10 characters.');
  if (chosen === String(current)) throw new Error('That is the password you already have.');

  // This bumps `session_epoch`, so every other device is signed out. The caller
  // re-issues this browser's cookie so the person doing the right thing is not
  // the one who gets locked out for it.
  await getStore().setUserPassword(user.id, await hashPassword(chosen));
}

/**
 * Whether a new account may be created at all.
 *
 * Open by default: signing up is an email and a password, nothing else. Set
 * `ALLOW_SIGNUP=false` on a public deployment once your own accounts exist and
 * the door closes behind you — the first account can always be created, or the
 * deployment would have no administrator.
 */
export function signupOpen() {
  return !/^(0|false|no)$/i.test(process.env.ALLOW_SIGNUP ?? 'true');
}

/**
 * @param {{ email?: string, password?: string, name?: string, username?: string }} input
 *   `username` is asked for by the sign-up form (2026-10-20). An API client that
 *   sends none still gets an account, which can take a name in its settings.
 * @param {any} req
 * @param {any} res
 * @param {{ meter: (action: 'login' | 'confirm-send') => Promise<any> }} options
 *   `meter` is required: see requireMeter.
 */
export async function registerUser({ email, password, name, username }, req, res, { meter } = /** @type {any} */ ({})) {
  requireMeter(meter);
  const store = getStore();

  const normalised = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(normalised)) throw new Error('That does not look like an email address.');
  if (String(password || '').length < 10) throw new Error('Use a password of at least 10 characters.');
  const handle = username == null || String(username).trim() === '' ? null : normaliseUsername(username);

  const isFirstUser = (await store.countUsers()) === 0;
  if (!isFirstUser && !signupOpen()) {
    throw Object.assign(new Error('Registration is closed on this deployment.'), { status: 403 });
  }
  const existing = await store.getUserByEmail(normalised);
  if (existing) {
    /*
     * An address never confirmed is held for a day, then free: somebody who typed
     * another person's email cannot keep them from signing up, and that person can
     * claim it at once anyway with "Forgot password", which proves the inbox.
     */
    const waiting = !existing.email_verified_at && confirmationRequired();
    const stale = waiting && Date.now() - new Date(existing.created_at).getTime() > UNCONFIRMED_HOLD_MS;
    if (waiting && !stale) await answerWaiting(existing, password, req, meter);
    if (!stale) throw new Error('That email is already registered.');
    await store.deleteUser(existing.id);
  }
  if (handle && (await store.getUserByUsername(handle))) {
    throw Object.assign(new Error('That username is taken.'), { status: 409 });
  }

  let user;
  try {
    user = await store.createUser({
      id: crypto.randomUUID(),
      email: normalised,
      name: String(name || '').trim() || handle || normalised.split('@')[0],
      passwordHash: await hashPassword(password),
      role: isFirstUser ? 'admin' : 'user',
      username: handle,
    });
  } catch (err) {
    if (usernameTaken(err)) throw Object.assign(new Error('That username is taken.'), { status: 409 });
    throw err;
  }

  /*
   * Confirmed by a code sent to the address before the account is used (owner,
   * 2026-11-09), wherever mail can be sent. No session until then: the account
   * exists, holds the address, and does nothing.
   */
  if (confirmationRequired()) {
    await issueLink({ user, req, kind: 'confirm' });
    return { user: await store.getUserById(user.id), confirm: true };
  }
  await store.markEmailVerified(user.id);

  const fresh = await store.getUserById(user.id);
  await issue(req, res, fresh, true, null, { known: true });
  return { user: fresh, confirm: false };
}

/**
 * `email` is the sign-in box, which takes the email or the username (2026-10-20);
 * the field keeps its name so an older page or an API client goes on working.
 *
 * @param {any} input @param {any} req @param {any} res
 * @param {{ meter: (action: 'confirm-send') => Promise<any> }} options  required: see requireMeter
 */
export async function loginUser({ email, password, code, remember }, req, res, { meter } = /** @type {any} */ ({})) {
  requireMeter(meter);
  const store = getStore();

  const user = await findUserByIdentifier(email);
  // Hash even when the account is missing, so timing does not reveal which
  // emails exist.
  const ok = await verifyPassword(password, user?.password_hash || DUMMY_PASSWORD_HASH);
  if (!user || !ok) return null;

  if (user.suspended_at) {
    throw Object.assign(new Error('This account has been suspended.'), { status: 403 });
  }

  // Second factor, if this account turned it on. No session is issued until it
  // checks out, so a stolen password alone gets nowhere.
  if (user.totp_enabled_at) {
    if (!code) {
      throw Object.assign(new Error('Enter the code from your authenticator app.'), {
        status: 401,
        code: 'totp_required',
      });
    }
    if (!(await verifySecondFactor(user, code))) {
      throw Object.assign(new Error('That code is not right. Try the next one.'), {
        status: 401,
        code: 'totp_required',
      });
    }
  }

  // An account whose email is not confirmed is sent a fresh code and asked for it,
  // with no session: the sign-in page shows the code box at once (owner, 2026-11-09).
  // Accounts made before confirmation existed were marked confirmed then, and stay so.
  // The code is counted as a resend (1.33.3 review): a right password is no licence to flood a mailbox.
  if (!user.email_verified_at && confirmationRequired()) await askForCode(user, req, meter);
  await store.touchUser(user.id);
  // Anything but an explicit "no" keeps the old thirty-day behaviour, so API
  // callers and older clients that never send the flag are unaffected.
  await issue(req, res, user, remember !== false, null, { known: true });
  return user;
}

// ── two-factor ────────────────────────────────────────────────────────

/**
 * Accepts either a live authenticator code or one unused recovery code.
 *
 * A TOTP code is valid for a ±1 step window, so without a record of which step
 * was spent, a code glimpsed over somebody's shoulder — or sitting in a log —
 * works for a minute and a half. Burning the step makes each code single-use,
 * which is what people already assume it is.
 */
async function verifySecondFactor(user, code) {
  const clean = String(code || '').trim().toUpperCase();

  if (/^\d{6}$/.test(clean)) {
    const step = matchingTotpStep(decryptSecret(user.totp_secret, totpContext(user.id)), clean);
    if (step == null) return false;
    return getStore().consumeTotpStep(user.id, step);
  }
  // Recovery codes look like ABCDE-12345 and are spent on use.
  if (/^[A-F0-9]{5}-[A-F0-9]{5}$/.test(clean)) {
    return getStore().consumeRecoveryCode(user.id, sha256(clean));
  }
  return false;
}

/**
 * Start enrolment: mint a secret and hand back the QR. Nothing is switched on
 * until the user proves they can read a code from it, so a half-finished setup
 * cannot lock anyone out.
 */
export async function beginTotpSetup(user) {
  const secret = totpSecret();
  await getStore().setTotpSecret(user.id, encryptSecret(secret, totpContext(user.id)));

  const uri = totpUri({ secret, email: user.email });
  const { toString: renderQr } = await import('qrcode');
  const qr = await renderQr(uri, { type: 'svg', margin: 1, color: { dark: '#e8eef4', light: '#0000' } });

  return { secret, uri, qr };
}

/** Finish enrolment. Returns the recovery codes — shown once, stored hashed. */
export async function confirmTotpSetup(user, code) {
  if (!user.totp_secret) throw new Error('Start the setup again — no pending secret was found.');
  if (!verifyTotp(decryptSecret(user.totp_secret, totpContext(user.id)), code)) {
    throw new Error('That code is not right. Check your authenticator app and try again.');
  }

  const codes = recoveryCodes();
  await getStore().enableTotp(user.id, codes.map((c) => sha256(c)));
  return codes;
}

/** Turning it off requires the password *and* a live code. */
export async function disableTotp(user, { password, code }) {
  if (!(await verifyPassword(password, user.password_hash))) {
    throw new Error('Your password is not correct.');
  }
  if (!user.totp_enabled_at) return;
  if (!(await verifySecondFactor(user, code))) {
    throw new Error('That code is not right.');
  }
  await getStore().disableTotp(user.id);
}

/**
 * Prove it is really the owner, for something that cannot be undone — deleting
 * the account. The same two things a sign-in asks for: the password, and the
 * live code when two-factor is on. A session alone is not enough, because a
 * session is exactly what a borrowed laptop or a stolen cookie has.
 */
export async function confirmIdentity(user, { password, code }) {
  if (!(await verifyPassword(password, user.password_hash))) {
    throw new Error('Your password is not correct.');
  }
  if (user.totp_enabled_at && !(await verifySecondFactor(user, code))) {
    throw new Error('Enter the current code from your authenticator app.');
  }
}

/**
 * Resolve the session cookie to a live user, or null. Sets `req.sessionId` to
 * the cookie's sign-in row, or null for a cookie from before rows existed.
 */
export async function currentUser(req) {
  const payload = verify(parseCookies(req.headers.cookie)[COOKIE]);
  if (!payload?.uid) return null;

  // Both at once: the row is one more indexed read, and it is not a second wait.
  // A cookie from before rows existed is looked up by the id it was given (see
  // adoptLegacySession), so signing it out from the list holds for it too.
  const store = getStore();
  const sid = payload.sid || legacySessionId(parseCookies(req.headers.cookie)[COOKIE]);
  const [user, session] = await Promise.all([store.getUserById(payload.uid), store.getSession(payload.uid, sid)]);
  if (!user) return null;

  // A cookie minted before the last password change is no longer a session.
  // Cookies issued before this field existed carry no epoch; treat those as 1,
  // which is what every existing row defaults to, so nobody is signed out by the
  // upgrade itself.
  const epoch = Number(user.session_epoch) || 1;
  if ((Number(payload.epoch) || 1) !== epoch) return null;

  // Signed out from the device list, or by signing out here: over, whatever the
  // cookie's own expiry says. A row that is missing is over too — it was swept.
  if (session?.revoked_at) return null;
  if (payload.sid && !session) return null;

  req.sessionId = session ? sid : null;
  // What the accepted cookie says, for renewing a remembered one (`renewRemembered`).
  req.sessionPayload = payload;
  return user;
}

/**
 * A guest's session (1.36.0, Task 7): a row with role `guest` and no email nor password, and the same signed cookie any
 * account gets, HttpOnly and SameSite=Lax, Secure over TLS. Only POST /api/guest calls this, once Turnstile has passed
 * (app.js). Not a sign-in: no known-device note, and no password to have checked.
 *
 * @param {any} req @param {any} res
 */
export async function startGuestSession(req, res) {
  const guest = await getStore().createGuest({ id: crypto.randomUUID() });
  // Seven days, the time a guest's conversations are kept after its last message: not an account's thirty.
  await issue(req, res, guest, true, null, { maxAgeSec: Math.floor(GUEST_KEEP_MS / 1000) });
  return guest;
}

/** For the suites: a cookie signed the way this deployment signs them, and its name. */
export const __testing = { sign, COOKIE };

/** The row id a cookie from before sign-ins had rows is given — derived from the cookie, so stable. */
const legacySessionId = (raw) => `legacy-${crypto.createHash('sha256').update(String(raw)).digest('base64url').slice(0, 24)}`;

/**
 * A cookie from before sign-ins had rows (2026-10-31) gets one on its first
 * request, so every device already signed in shows up in the list — not only
 * the ones that sign in again. Its id is derived from the cookie itself, so the
 * several requests a page makes at once write one row between them, not one each.
 */
async function adoptLegacySession(req, res, user) {
  const raw = parseCookies(req.headers.cookie)[COOKIE];
  const payload = verify(raw);
  if (!payload || payload.sid) return;
  const sid = legacySessionId(raw);
  try {
    await getStore().createSession({
      id: sid,
      userId: user.id,
      epoch: Number(user.session_epoch) || 1,
      agent: agentOf(req.headers['user-agent']),
      network: networkOf(req.ip),
      // The cookie issued below runs thirty days from now; so does its row,
      // or the row would be swept while the cookie still pointed at it.
      expiresAt: new Date(Date.now() + MAX_AGE_SEC * 1000).toISOString(),
    });
  } catch {
    return; // listed next time; the request goes on either way
  }
  await issue(req, res, user, payload.rem !== 0, sid);
  req.sessionId = sid;
}

export async function requireAuth(req, res, next) {
  try {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    if (user.suspended_at) {
      clearSession(res);
      return res.status(403).json({ error: 'This account has been suspended.' });
    }
    // A guest's session holds only while guest mode is on (1.36.0, Task 7): an administrator turning guests off is heard
    // on the next request. The cookie is kept, so signing up or in from this browser still carries the conversations over.
    if (isGuest(user) && !(await guestModeOn())) return res.status(403).json(GUEST_SAID.off);
    req.user = user;
    if (!req.sessionId) await adoptLegacySession(req, res, user);
    else await renewRemembered(req, res, user);
    next();
  } catch (err) {
    next(err);
  }
}

// An administrator's routes: a guest's role is never 'admin', and the store keeps it so (schema 56: a guest has no
// email nor password, and only a guest may lack them), so a guest never takes these paths, nor billing's (billing/mode.js).
export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admins only.' });
  next();
}

/**
 * Worker authentication.
 *
 * The bearer token identifies **which account's computer** is calling, so jobs
 * can only ever be handed to their own owner — and now also **which** computer,
 * because an account can have several. `req.workerDevice` is null for a worker
 * paired before devices existed, which still authenticates through the legacy
 * column and behaves exactly as it always did.
 */
export async function requireWorker(req, res, next) {
  try {
    const given = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!given) return res.status(401).json({ error: 'unauthorized' });

    const owner = await getStore().getUserByWorkerToken(sha256(given));
    if (!owner) return res.status(401).json({ error: 'unauthorized' });

    req.workerUser = { id: owner.id, email: owner.email };
    req.workerDevice = owner.device_id ? { id: owner.device_id, name: owner.device_name } : null;
    next();
  } catch (err) {
    next(err);
  }
}


/**
 * The cron endpoint is called by Vercel, not by a browser. It authenticates
 * with a bearer secret so a public URL cannot be used to hammer OpenRouter.
 */
export function requireCron(req, res, next) {
  const expected = process.env.CRON_SECRET;
  if (!expected) return res.status(503).json({ error: 'CRON_SECRET is not configured.' });
  const given = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!secretEquals(given, expected)) return res.status(401).json({ error: 'unauthorized' });
  next();
}

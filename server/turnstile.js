// Cloudflare Turnstile, checked on the server (1.36.0, Task 7): a guest session is made only for a token its siteverify
// endpoint says is good (server/guests.js, POST /api/guest). The page shows the widget with the site key, which is
// public; the secret never leaves this server, and neither the secret nor a token is ever logged.
//
// Fails closed: no secret, no answer within five seconds, an answer that is not a clear yes — each is a no.
//
// The test seam (`__testing.standIn`) answers in place of Cloudflare, so no suite sends anything there. It is set only
// by a suite; a deployment never sets it.

// Cloudflare's server-side check for a token (developers.cloudflare.com/turnstile/get-started/server-side-validation).
export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
// How long the check may take before the visitor is refused.
export const TURNSTILE_TIMEOUT_MS = 5_000;
// A token is at most 2,048 characters (its docs); anything longer is not one.
export const TOKEN_MAX = 2_048;

/** @type {null | ((token: string, remoteip: string) => Promise<any>)} */
let standIn = null;

/** Both keys are set: without them guest mode stays off (plan, Global Constraints). @param {Record<string, string | undefined>} [env] */
export function turnstileConfigured(env = process.env) {
  return !!String(env.TURNSTILE_SITE_KEY || '').trim() && !!String(env.TURNSTILE_SECRET_KEY || '').trim();
}

// What the server's settings say about guests, before any administrator has (guests.js `guestModeOn`): on with both
// keys set, unless GUEST_MODE is off. Here, with the keys it reads, so the boot warning (sharedKeys.js) can ask it without
// loading the store.
/** @param {Record<string, string | undefined>} [env] */
export function guestModeFromEnv(env = process.env) {
  return turnstileConfigured(env) && !/^(0|off|false|no)$/i.test(String(env.GUEST_MODE ?? '').trim());
}

/** The public key the page's widget is drawn with, or null. @param {Record<string, string | undefined>} [env] */
export function turnstileSiteKey(env = process.env) {
  return turnstileConfigured(env) ? String(env.TURNSTILE_SITE_KEY).trim() : null;
}

/**
 * Whether a token is good. Never throws.
 *
 * @param {unknown} token  what the widget handed the page
 * @param {{ remoteip?: string, secret?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 *   `remoteip`: the visitor's address, as the rate limits read it (ratelimit.js `clientAddress`)
 * @returns {Promise<{ ok: boolean, reason?: 'missing' | 'refused' | 'timeout' | 'unreachable' | 'unreadable' }>}
 */
export async function verifyTurnstile(token, { remoteip = '', secret = process.env.TURNSTILE_SECRET_KEY, fetchImpl = undefined, timeoutMs = TURNSTILE_TIMEOUT_MS } = {}) {
  if (typeof token !== 'string' || !token.trim() || token.length > TOKEN_MAX) return { ok: false, reason: 'missing' };
  if (standIn && !fetchImpl) {
    try {
      const said = await standIn(token, remoteip);
      return said?.success === true ? { ok: true } : { ok: false, reason: 'refused' };
    } catch {
      return { ok: false, reason: 'unreachable' };
    }
  }
  const key = String(secret || '').trim();
  if (!key) return { ok: false, reason: 'missing' };
  const body = new URLSearchParams({ secret: key, response: token });
  if (remoteip) body.set('remoteip', String(remoteip));
  try {
    const res = await (fetchImpl || globalThis.fetch)(SITEVERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(Math.max(1, Number(timeoutMs) || TURNSTILE_TIMEOUT_MS)) });
    if (!res.ok) return { ok: false, reason: 'unreachable' };
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object') return { ok: false, reason: 'unreadable' };
    return data.success === true ? { ok: true } : { ok: false, reason: 'refused' };
  } catch (err) {
    return { ok: false, reason: err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'unreachable' };
  }
}

// For the suites: answer in Cloudflare's place (`fn(token, remoteip)` resolves to `{ success }`), or null to stop.
export const __testing = {
  /** @param {null | ((token: string, remoteip: string) => Promise<any>)} fn */
  standIn(fn) {
    standIn = typeof fn === 'function' ? fn : null;
  },
};

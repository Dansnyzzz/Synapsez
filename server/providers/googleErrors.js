import { durationMs } from './registry.js';

// What Google's refusal means (1.36.0, Task 2c), in the same words the table's entries use (registry.js `ErrorReading`).
// It sends no Retry-After: the wait, the limit and the model it is counted on are in the body, which its SDK (2.20.0) puts,
// as JSON, in the error's message. Seen live on 2026-11-24 with a free key (task-2c-addendum.md, D and H).

// A refusal's own body, `{ code, status, message, details }`, out of the message it travels in; null where there is none.
export function googleError(err) {
  // Its Interactions client (pictures) hands the body over parsed, with only Google's words in the message (seen with the
  // SDK 2.20.0 against a stand-in, Task 2c).
  const handed = err?.error?.error;
  if (handed && typeof handed === 'object' && (Array.isArray(handed.details) || typeof handed.message === 'string')) return handed;
  let text = String(err?.message ?? '');
  for (let depth = 0; depth < 3; depth += 1) {
    const at = text.indexOf('{');
    if (at < 0) return null;
    let body;
    try {
      body = JSON.parse(text.slice(at));
    } catch {
      return null;
    }
    const said = Array.isArray(body) ? body[0]?.error : body?.error;
    if (!said || typeof said !== 'object') return null;
    // A body that was not served as JSON arrives whole as the message of another.
    if (Array.isArray(said.details) || typeof said.message !== 'string' || !said.message.trimStart().startsWith('{')) return said;
    text = said.message;
  }
  return null;
}

const ofType = (details, type) => (Array.isArray(details) ? details : []).filter((one) => String(one?.['@type'] ?? '').endsWith(type));
// A model as Google names one, and nothing longer or stranger: it is compared and kept, never shown.
const modelName = (value) => (/^[\w.-]{1,80}$/.test(String(value ?? '')) ? String(value) : null);

/**
 * @param {any} err
 * @param {string | null} [asked]  the model that was asked for
 * @returns {import('./registry.js').ErrorReading | null}
 */
export function readGoogleError(err, asked = null) {
  const said = googleError(err);
  const status = Number(err?.status) || Number(said?.code) || 0;
  // "This model is currently experiencing high demand": common on the free tier, and gone on the next try.
  if (status === 503 || said?.status === 'UNAVAILABLE') return { kind: 'busy', saturated: true, overloaded: true };
  if (status !== 429 && said?.status !== 'RESOURCE_EXHAUSTED') return null;

  const violations = ofType(said?.details, 'QuotaFailure').flatMap((one) => (Array.isArray(one.violations) ? one.violations : []));
  const free = violations.filter((one) => /FreeTier/i.test(String(one?.quotaId ?? '')));
  // A limit of 0 on the free tier is no limit to wait out: the model is not on it at all. A zero is dropped from the JSON, so a
  // free-tier violation with no value says the same as the message's "limit: 0". On a paid metric it is a limit like any other.
  const zero = String(said?.message ?? err?.message ?? '').split('\n').some((line) => /\blimit:\s*0\b(?!\.\d)/.test(line) && /free[_ ]?tier/i.test(line));
  if (zero || free.some((one) => !(Number(one.quotaValue) > 0))) return { kind: 'refused', why: 'billing' };

  const stated = ofType(said?.details, 'RetryInfo')[0]?.retryDelay ?? /Please retry in ([\d.hms]+)/.exec(String(said?.message ?? ''))?.[1]?.replace(/\.$/, '');
  const wait = durationMs(stated);
  // Counted on the model that serves, which may not be the one asked (3.7 asked, 3.8 named): neither is asked again before then.
  const models = [...new Set([modelName(asked), ...violations.map((one) => modelName(one?.quotaDimensions?.model))].filter(Boolean))];
  const day = free.find((one) => /PerDay/i.test(String(one.quotaId)));
  return {
    kind: 'busy',
    ...(wait != null && wait <= 25 * 3_600_000 ? { retryAfterMs: wait } : {}),
    ...(violations.some((one) => one?.quotaDimensions?.model) ? { models } : {}),
    ...(day ? { day: { limit: Number.isInteger(Number(day.quotaValue)) ? Number(day.quotaValue) : null } } : {}),
  };
}

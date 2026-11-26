import { getStore } from './store/index.js';
import { log } from './util/trace.js';
import { setKeyMeta, keyEntries } from './settings.js';
import { googleError } from './providers/googleErrors.js';

/**
 * What a provider answered when it did not answer (owner, 2026-11-06).
 *
 * `usage_events` books what was spent, so a failed call left no trace, and the only
 * place to see why a turn was failing was the provider's own console. Each failure
 * is counted here by provider, model, hour and status, for the Usage page. The
 * status and nothing else: never a message, which can quote the prompt.
 */

/**
 * Note one failed call. Never in the way of the turn: nothing waits on it, and a
 * failure to write it is only logged.
 *
 * @param {string | null | undefined} userId
 * @param {{ provider?: string, id?: string } | null | undefined} entry
 * @param {any} failure
 */
export function noteOutcome(userId, entry, failure) {
  if (!userId || !entry?.provider || !entry.id) return;
  const status = Number(failure?.status) || 0;
  getStore()
    // A model's name can come from the request, so it is not trusted to be short.
    .recordOutcome(userId, { provider: entry.provider, model: String(entry.id).slice(0, 120), status })
    .catch((err) => log.error('provider outcome not recorded', err, { provider: entry.provider }));
}

/**
 * Google's answer to a request over a quota says which quota, in a form its docs do
 * not promise and no endpoint repeats: `QuotaFailure.violations[].quotaId` and
 * `quotaValue`, inside the error's text. It is the one way to learn this project's
 * daily ceiling without being signed in to AI Studio, so it is read where it appears
 * and otherwise nothing is assumed.
 *
 * @param {any} failure
 * @returns {{ perDay: number | null, freeTier: boolean } | null}
 */
export function readGeminiQuota(failure) {
  if (Number(failure?.status) !== 429) return null;
  const text = `${failure?.message || ''} ${JSON.stringify(failure?.error ?? failure?.details ?? '')}`.replace(/\\"/g, '"');
  let perDay = null;
  let freeTier = false;
  for (const match of text.matchAll(/"quotaId"\s*:\s*"([^"]+)"[^{}]*?(?:\{[^{}]*\}[^{}]*?)?"quotaValue"\s*:\s*"(\d+)"/g)) {
    if (/FreeTier/i.test(match[1])) freeTier = true;
    // Requests only: a day's ceiling on tokens is another figure, and not what the bar counts.
    if (/Requests?PerDay/i.test(match[1])) perDay = Number(match[2]);
  }
  return perDay === null && !freeTier ? null : { perDay, freeTier };
}

/**
 * Keep what a refusal said about a Gemini key's daily ceiling, beside the key. The
 * deployment's own key is not this account's to learn about.
 *
 * @param {string} userId @param {string} key @param {any} failure
 */
export async function learnGeminiQuota(userId, key, failure, now = new Date()) {
  const quota = readGeminiQuota(failure);
  const minute = readGeminiMinute(failure);
  const meta = {};
  if (quota?.perDay && quota.freeTier) meta.freePerDay = quota.perDay;
  if (Object.keys(minute).length) {
    // Beside what earlier refusals said of the key's other models, each with the day Google said it. Two refusals at once may both
    // read before either writes, and one figure is then lost (review, item 7). Left so: it is drawn on the Usage page alone, which
    // then shows the typed figure with the day it was read, nothing chooses a model or a wait by it, and the next refusal states it again.
    const held = (await keyEntries(userId, 'google').catch(() => [])).find((entry) => entry.key === key)?.freeMinute || {};
    const at = now.toISOString();
    // Each figure with the day it was said: the requests' and the tokens' come in refusals of their own (review, item 3).
    meta.freeMinute = { ...held, ...Object.fromEntries(Object.entries(minute).map(([model, figures]) => [model, { ...held[model], ...Object.fromEntries(Object.entries(figures).flatMap(([kind, value]) => [[kind, value], [`${kind}At`, at]])) }])) };
  }
  if (!Object.keys(meta).length) return;
  await setKeyMeta(userId, 'google', key, meta).catch((err) => log.error('Gemini quota not kept', err));
}

// The per-minute limits a refusal states on the free tier, by the model each is counted on (Task 2c, Step 6): the one way to
// know them for this key's project, where the Usage page otherwise shows figures typed in by hand. `…RequestsPerMinute…` is
// requests, `…InputTokens…PerMinute…` input tokens; only a figure above 0 (a 0 is a model not on the free tier at all). The
// shape is the daily one's, seen live (task-2c-addendum.md, H); a per-minute violation has not been seen live.
export function readGeminiMinute(failure) {
  if (Number(failure?.status) !== 429) return {};
  const said = googleError(failure);
  const out = {};
  for (const detail of Array.isArray(said?.details) ? said.details : []) {
    if (!String(detail?.['@type'] ?? '').endsWith('QuotaFailure')) continue;
    for (const one of Array.isArray(detail.violations) ? detail.violations : []) {
      const id = String(one?.quotaId ?? '');
      const value = Number(one?.quotaValue);
      const model = String(one?.quotaDimensions?.model ?? '');
      if (!/FreeTier/i.test(id) || !/PerMinute/i.test(id) || !/^[\w.-]{1,80}$/.test(model) || !(Number.isInteger(value) && value > 0)) continue;
      const kind = /InputTokens/i.test(id) ? 'tpm' : /Requests/i.test(id) ? 'rpm' : null;
      if (kind) (out[model] ||= {})[kind] = value;
    }
  }
  return out;
}

/**
 * The start of the day Google counts requests in, and when the next one starts:
 * midnight Pacific time, by its docs.
 *
 * @param {Date} [now]
 * @returns {{ from: Date, to: Date }}
 */
export function pacificDay(now = new Date()) {
  const read = (date) => {
    const parts = /** @type {{ year: number, month: number, day: number, hour: number, minute: number, second: number }} */ (/** @type {unknown} */ (Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
        .formatToParts(date)
        .map((part) => [part.type, Number(part.value)]),
    )));
    return { ...parts, offset: Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(date.getTime() / 1000) * 1000 };
  };
  const here = read(now);
  const midnight = Date.UTC(here.year, here.month - 1, here.day);
  // Midnight's own offset: on a day the clocks change, it is not the one in force now.
  const from = new Date(midnight - read(new Date(midnight - here.offset)).offset);
  // The next day's offset, read a day on: a day the clocks change is 23 or 25 hours long.
  const later = read(new Date(from.getTime() + 26 * 3_600_000));
  return { from, to: new Date(Date.UTC(here.year, here.month - 1, here.day + 1) - later.offset) };
}

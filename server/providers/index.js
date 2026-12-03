import { streamAnthropic } from './anthropic.js';
import { streamOpenAICompatible, DATA_POLICY_REFUSED, TOO_LONG } from './openaiCompatible.js';
import { streamGoogle } from './google.js';
import { mayReceiveGoogleData, googleDataInScope } from '../googleData.js';
import {
  getApiKeys,
  baseUrlFor,
  rememberWorkingKey,
  markKeyLimited,
  markKeyDead,
  keyRestingUntil,
  keyRestingDay,
  liftKeyRest,
  providerPrivacyFor,
  maskPersonalFor,
  setKeyMeta,
  noteModelsOff,
  keyFreeUntil,
  keyCap,
  CAP_ASK_MS,
} from '../settings.js';
import { resolveModel, PROVIDERS, isFreeEntry, freeOnDeploymentKey } from './catalog.js';
import { providerEntry, readRefusal, resetMoment, statedWait, statusIn } from './registry.js';
import { readGoogleError } from './googleErrors.js';
import { normaliseStop, callsMayRun } from './stop.js';
import { freeTierOnly, takeProviderCall, providerSpent, markKeyRefused, REFUSAL_HOLD_MS, markKeyCapped, keyCapped } from '../freeTier.js';
import { noteModelOff } from '../providerLive.js';
import { log } from '../util/trace.js';
import { redactSecrets } from '../redact.js';
import { startChatSpan } from '../util/genaiSpan.js';
import crypto from 'node:crypto';
import { createShield } from '../deidentify.js';
import { stealthRefusal, isStealthModel } from '../dataRoute.js';
import { signingRoot } from '../secrets.js';
import { learnGeminiQuota, noteOutcome } from '../providerOutcomes.js';
import { orcaFreePackage } from '../models.js';

// OrcaRouter's headers, cost header and all (registry.js); scripts/orca-probe.mjs and its suite ask for them by this name.
export const orcaHeaders = () => providerEntry('orcarouter').headers();

// The conversation a request is part of, as a router that keeps one on the host holding its cache is told it (registry.js
// `session`; Task 2c, addendum E). On a key of the person's own, the chat's id: theirs to read on their own Logs page. On the
// deployment's, a keyed hash of it, so whoever holds that key cannot join it back to a chat — and nothing without the server's
// secret to key it. Only a chat id is ever given here, never a person's id or address; a private chat gives none.
export function sessionFor(chatId, shared, root = signingRoot()) {
  const id = typeof chatId === 'string' ? chatId : '';
  if (!/^[\w-]{1,128}$/.test(id)) return null;
  if (!shared) return id;
  if (!root) return null;
  const key = crypto.createHmac('sha256', root).update('provider-session-v1').digest();
  return crypto.createHmac('sha256', key).update(id).digest('base64url').slice(0, 32);
}

// A free model on a provider that publishes a free package, with a ladder of its own in it, is a pot of its own (task-2c-addendum.md,
// G, LIVE: tencent/hy4-preview-free answered while orcarouter/free was refused until 00:00 UTC). The common pot being spent does
// not hold it back, and its own being spent holds back it alone. From the package the catalogue keeps (models.js `readFreePackage`).
async function ownFreePot(provider, model) {
  if (!providerEntry(provider)?.models?.freePackage) return false;
  // A package that cannot be read says nothing: the model shares the common pot, as before.
  let pack = null;
  try {
    pack = await orcaFreePackage();
  } catch {
    return false;
  }
  return !!pack?.models && typeof pack.models === 'object' && Object.hasOwn(pack.models, String(model));
}

/** One provider's stream, for one key. */
async function* streamOne(entry, common) {
  switch (entry.provider) {
    case 'anthropic':
      yield* streamAnthropic(common);
      return;
    case 'openai':
      yield* streamOpenAICompatible(common);
      return;
    case 'google':
      yield* streamGoogle(common);
      return;
    default: {
      // Every OpenAI-compatible provider in the table: its own host, headers and habits.
      const wire = providerEntry(entry.provider);
      if (!wire) throw new Error(`Unsupported provider "${entry.provider}"`);
      yield* streamOpenAICompatible({ ...common, baseURL: wire.baseURL, headers: wire.headers(), markCache: wire.markCache, router: wire.id });
    }
  }
}

// Measured with Runcrate, 2026-12-03: 30,038 prompt + 200,000 out answered; 30,038 + 1,017,520 got 413
// free_prompt_too_large; 37 + 1,017,520 got 529 "Free capacity is full right now"; 37 + 131,072 answered.
// No reply this app asks for needs more than 131,072.
const OUTPUT_CEILING = 131_072;

/**
 * How many output tokens to ask this model for.
 *
 * Every adapter used to default to 32000 and nothing ever passed anything else,
 * so a request to `ai21/jamba-large-1.7` (4096) or `amazon/nova-lite-v1` (5120)
 * asked for several times what the provider had already published as its limit —
 * and a request to `openai/gpt-4` asked for four times its entire 8191-token
 * window. Forty-five of the models in the catalogue cap below 32000.
 *
 * Decided here rather than in each adapter because this is the one place that
 * holds the resolved catalogue entry, so the three adapters cannot drift.
 *
 * Also kept inside the window: `max_tokens` and the prompt share the context, so
 * asking for an output larger than the whole window cannot be satisfied whatever
 * the model's own cap says.
 *
 * And never past the provider's usual figure (its entry's `usualMaxTokens`) unless the turn needs a
 * long output (`long`): CoArena holds and bills a call's whole max_tokens however early it stops
 * (Task 2b), and Runcrate's free capacity sizes a request by prompt plus max_tokens. A smaller cap of
 * the model's own, or of the window, still wins.
 *
 * And never past OUTPUT_CEILING, long or not, the outermost cap: a provider that lists the whole
 * window as its output (Runcrate: 1,048,576 of 1,048,576; OpenRouter: 235,929 of 262,144) refuses a
 * request that reserves it (release 1.36.1).
 */
export function outputBudget(entry, promptTokens = 0, { long = false } = {}) {
  const budget = Math.min(OUTPUT_CEILING, fullBudget(entry, promptTokens));
  const usual = Number(providerEntry(entry?.provider)?.usualMaxTokens);
  return !long && usual > 0 ? Math.min(budget, usual) : budget;
}

function fullBudget(entry, promptTokens) {
  const stated = Number(entry?.maxOutput);
  const wanted = Number.isFinite(stated) && stated > 0 ? stated : 32_000;

  const context = Number(entry?.context);
  /**
   * An entry that states neither figure gets the cautious number, not the
   * optimistic one.
   *
   * This returned `wanted` — a flat 32,000, unclamped — which is precisely the
   * hard-coded value `.claude/commands/new-provider.md` forbids, and for the
   * reason it gives: `openai/gpt-4` has an 8,191-token **total** window, so
   * asking it for 32,000 output asks for four times everything it has. The
   * clamp below exists and is right; it was simply skipped on the one path
   * where nothing is known.
   *
   * First-party catalogue entries carry both fields, so this never fired for
   * them. Sparse metadata is what arrives from the aggregators — OpenRouter and
   * OrcaRouter — which are the two providers this app is built around, so the
   * path with no information is the path most likely to be taken.
   *
   * 4,096 because it is the smallest ceiling in common use and fits inside
   * every window this app has seen. A reply cut short is a visible, recoverable
   * disappointment; a request rejected for asking beyond the model's total
   * window is a turn that produces nothing at all.
   */
  if (!Number.isFinite(context) || context <= 0) {
    return Number.isFinite(stated) && stated > 0 ? wanted : 4_096;
  }

  /**
   * Leave the prompt somewhere to live — the prompt actually being sent, not a
   * token placeholder for it.
   *
   * This subtracted a flat 1024, so a model whose published output cap is 90%
   * of its window (OpenRouter lists several free ones that way: 235,929 of
   * 262,144) was asked for 235,929 output tokens on top of an 80,000-token
   * conversation, and the provider refused the whole turn with a 400 — on a
   * conversation the gauge rightly called half full. Compaction could never
   * help: the overflow was the reply's reservation, not the transcript.
   */
  const room = context - Math.max(0, Number(promptTokens) || 0) - 1024;
  return Math.max(256, Math.min(wanted, context - 1024, Math.max(1024, room)));
}

/**
 * Roughly how many tokens a request's prompt is, before anybody has counted.
 *
 * Divided by three rather than four: Vietnamese, code and JSON all run denser
 * than English prose, and an estimate that is too low is the one that fails —
 * it asks for an output that no longer fits. An inline picture is counted at a
 * flat rate rather than by the length of its base64, which would call a
 * screenshot several hundred thousand tokens.
 *
 * @param {{ system?: unknown, messages?: unknown, tools?: unknown }} [request]
 */
export function estimatePromptTokens({ system, messages, tools } = {}) {
  let chars = 0;
  let pictures = 0;
  const walk = (value) => {
    if (typeof value === 'string') {
      if (value.length > 4000 && (value.startsWith('data:') || /^[A-Za-z0-9+/=\r\n]+$/.test(value.slice(0, 4000)))) {
        pictures += 1;
      } else {
        chars += value.length;
      }
    } else if (Array.isArray(value)) {
      chars += 2 + value.length;
      for (const item of value) walk(item);
    } else if (value && typeof value === 'object') {
      // Sent as JSON: each property's name, its quotes, colon and comma are
      // paid for too — a tool schema is mostly names (TOK-002).
      for (const [name, item] of Object.entries(value)) {
        chars += name.length + 4;
        walk(item);
      }
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      chars += String(value).length;
    }
  };
  walk(system);
  walk(messages);
  walk(tools);
  return Math.ceil(chars / 3) + pictures * 1500;
}

/**
 * The window and the input, read off a provider's "maximum context length"
 * refusal, so the same request can be sent again asking for less.
 *
 * OpenRouter: "This endpoint's maximum context length is 262144 tokens. However,
 * you requested about 316800 tokens (71928 of text input, 1445 of image input,
 * 7498 of tool input, 235929 in the output)."
 * OpenAI: "This model's maximum context length is 128000 tokens. However, you
 * requested 140000 tokens (20000 in the messages, 120000 in the completion)."
 */
export function contextRefusal(error) {
  const message = String(error?.message || '');
  const window = message.match(/maximum context length is (\d+)/i);
  const asked = message.match(/requested (?:about )?(\d+) tokens/i);
  const output = message.match(/(\d+) (?:in the output|in the completion)/i);
  if (!window || !asked || !output) return null;
  const context = Number(window[1]);
  const input = Number(asked[1]) - Number(output[1]);
  if (!(context > 0) || !(input >= 0)) return null;
  return { context, input, output: Number(output[1]) };
}

/** The longest we will hold one request open waiting for a limit to lift. */
const MAX_WAIT_MS = 60_000;
// How long to wait for a place among a deployment key's open requests, and how many times.
const OPEN_WAIT_MS = 2_000;
const OPEN_TRIES = 15;

/**
 * A header off an SDK error, whichever shape the SDK chose.
 *
 * The Anthropic and OpenAI SDKs both attach the response headers, but one hands
 * back a `Headers` instance and the other a plain object, and header names
 * arrive in whatever case the server used.
 */
function headerOf(error, name) {
  const bag = error?.headers || error?.response?.headers;
  if (!bag) return null;
  if (typeof bag.get === 'function') return bag.get(name) ?? null;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(bag)) {
    if (String(key).toLowerCase() === wanted) return value == null ? null : String(value);
  }
  return null;
}

// A refusal's body as the SDK hands it over (`.error`), with what an SDK or a caller puts
// beside it on the error itself: its code, and OrcaRouter's metadata.
function refusalBody(error) {
  const inner = error?.error && typeof error.error === 'object' ? error.error : {};
  return {
    error: {
      ...inner,
      ...(inner.metadata == null && error?.metadata ? { metadata: error.metadata } : {}),
      ...(inner.code == null && typeof error?.code === 'string' ? { code: error.code } : {}),
    },
  };
}

// How long the provider says to wait, in milliseconds, in full: the caller needs the
// difference between "twenty seconds" and "tomorrow morning". One is worth waiting for
// inside the request; the other is worth recording and saying out loud. The headers are
// read in one place, `statedWait` (registry.js), which every entry's reader asks too.
const waitFrom = (error, now = Date.now()) => statedWait((name) => headerOf(error, name), now);

const DEAD_KEY =
  /invalid[ _-]?api[ _-]?key|incorrect api key|unauthorized|no such key|out of credit|insufficient|billing/;
/**
 * The provider broke off, or sent an error in the middle of a stream it had
 * started. OpenRouter does this — an `error` event inside the SSE, surfaced by
 * the SDK with no HTTP status ("JSON error injected into SSE stream") — and
 * with no status it used to fall through to FATAL, ending the turn on a
 * hiccup that the next attempt would not have had.
 */
/*
 * "Provider returned an empty response" is OpenRouter saying the model behind
 * it sent nothing back — common on free models under load, and gone on the
 * next attempt. Missing from this list it was graded FATAL, and every one of
 * them ended the turn with a Continue button.
 */
const TRANSIENT =
  /timeout|timed out|econnreset|econnrefused|socket hang up|fetch failed|network|sse|stream|overloaded|upstream|provider returned error|terminated|premature|unexpected end|bad gateway|service unavailable|internal server error|stalled|empty response|empty completion|no content|returned nothing|no choices/;

/**
 * What a failure says about the key that produced it.
 *
 * The version this replaced answered one question — "would another key have
 * done any better?" — and answered it the same way for a rate limit as for an
 * empty wallet. They are not the same. A 429 usually wants a few seconds and
 * the *same* key; a 402 wants a different key and will never want that one
 * again. Grading them alike is what turned a momentary limit on a single-key
 * account into a hard failure with nothing to fall back to.
 *
 * - `RATE_LIMITED` — this key, later. `retryAfterMs` when the provider said.
 * - `KEY_DEAD`     — this key, never again this run. Try the next one.
 * - `UPSTREAM`     — the provider stumbled. Same key, after a pause.
 * - `FATAL`        — broken in a way every key shares. Report it and stop:
 *                    walking five keys turns one clear error into five slow ones.
 * - `FREE_PROMPT_CAP`, `FREE_DENIED` — OrcaRouter's free tier will not take this
 *                    request from this workspace, however long anybody waits.
 *                    Another key may belong to a workspace it will take it from.
 *
 * What a provider's own words mean — OrcaRouter's `error.metadata.reason`, which its
 * docs say to read rather than the message or the status; Runcrate's spent week; a
 * day spent on CoArena — is its entry's to read (registry.js `readsError`), and read
 * nowhere else. `provider` says whose error it is; without one, only a reading that
 * carries the provider's own code is taken. A spent free allowance is a rest until it
 * comes back (`resetsAt`, said in the result), not a dead key.
 *
 * @param {any} error
 * @param {string | null} [provider]
 * @param {string | null} [model]  the model asked for, which a limit may be counted on
 * - `REFUSED`      — the provider refused something other than the key, said in plain words
 *                    by `why` (registry.js `ErrorReading`): this model, this account until it
 *                    acts, a balance, what the key may do. No rest, no dead key; another key
 *                    may be another account's.
 * - `UNAVAILABLE`  — the model is turned off ('off') or not live yet ('not_yet'), or the free
 *                    tier paused ('paused'): said at once, and the turn may move model.
 * - `DECLINED`     — this message, by a filter, the model or a rule of the account's, or this one
 *                    request for its cost. The same by any key or provider: never asked again.
 * - `CAPPED`       — a limit set on the key, or a budget, is spent: `until`, where its provider gave a date,
 *                    is what is said; the key is good, and asked again within the hour (settings.js).
 * - `UNPAID`       — a 402 that names no cause: this key's paid models are done, not its free ones.
 *
 * What failed inside a reply (`inStream`, stop.js `brokenStream`) is read by what is in its body
 * and is never the key's: the line had said 200 by then, so the key was good (Task 2c).
 *
 * `once`: refused inside a reply that was accepted — one attempt on that key, no mark, and not asked again in the turn.
 *
 * @returns {{ kind: string, retryAfterMs: number | null, once?: boolean, resetsAt?: 'monday' | '00:00Z', until?: number, stated?: boolean, overloaded?: boolean, why?: string, expired?: boolean, code?: string, freeOnly?: boolean, freeToo?: boolean, paidOnly?: boolean, alternative?: string, models?: string[], day?: { limit: number | null } }}
 */
export function classify(error, provider = null, model = null) {
  const line = Number(error?.status || error?.statusCode || error?.response?.status) || 0;
  const inBody = statusIn(error?.error) || statusIn(error);
  // Known hosts only: what a server with no entry of its own puts inside a 200 is read by its words, as before — and is never its
  // key's either (below).
  const inside = !!error?.inStream && (provider === 'google' || !!providerEntry(provider));
  const status = line || inBody;
  const message = String(error?.message || '').toLowerCase();
  const retryAfterMs = waitFrom(error);

  const reading = provider === 'google' ? readGoogleError(error, model) : readRefusal(provider, inside ? 0 : status, refusalBody(error), { get: (name) => headerOf(error, name) });
  if (reading?.kind === 'declined') return { kind: 'DECLINED', retryAfterMs: null, why: reading.why, ...(reading.code ? { code: reading.code } : {}) };
  if (reading?.kind === 'capped') {
    const askIn = Math.max(1, Math.min(CAP_ASK_MS, (reading.until ?? Infinity) - Date.now()));
    return { kind: 'CAPPED', retryAfterMs: askIn, why: reading.why, ...(reading.stated ? { until: reading.until, stated: true } : {}), ...(reading.code ? { code: reading.code } : {}) };
  }
  if (reading?.kind === 'unpaid') return { kind: 'UNPAID', retryAfterMs: null };
  if (reading?.kind === 'refused' && reading.why) return { kind: 'REFUSED', retryAfterMs: null, why: reading.why, ...(reading.code ? { code: reading.code } : {}), ...(reading.freeToo ? { freeToo: true } : {}) };
  if (reading?.kind === 'refused') return { kind: reading.length ? 'FREE_PROMPT_CAP' : 'FREE_DENIED', retryAfterMs: null };
  if (reading?.kind === 'unavailable') return { kind: 'UNAVAILABLE', retryAfterMs: null, why: reading.why, ...(reading.alternative ? { alternative: reading.alternative } : {}) };
  if (reading?.kind === 'fatal') return { kind: 'FATAL', retryAfterMs: null, ...(reading.code ? { code: reading.code } : {}) };
  if (reading?.kind === 'key' && reading.expired) return { kind: 'KEY_DEAD', retryAfterMs: null, expired: true };
  if (reading?.kind === 'spent' && reading.resetsAt) {
    // When the provider said it comes back, else the boundary its entry names.
    const until = reading.until ?? resetMoment(reading.resetsAt).getTime();
    return { kind: 'RATE_LIMITED', retryAfterMs: Math.max(1, until - Date.now()), resetsAt: reading.resetsAt, until, stated: !!reading.stated, ...(reading.freeOnly ? { freeOnly: true } : {}) };
  }
  // The provider's capacity, not this key: a pause, then the same key or another way.
  if (reading?.kind === 'busy' && reading.saturated) return { kind: 'UPSTREAM', retryAfterMs: reading.retryAfterMs ?? null, ...(reading.overloaded ? { overloaded: true } : {}) };
  if (reading?.kind === 'busy' && (reading.retryAfterMs != null || reading.models)) {
    return { kind: 'RATE_LIMITED', retryAfterMs: reading.retryAfterMs ?? retryAfterMs, ...(reading.paidOnly ? { paidOnly: true } : {}), ...(reading.models ? { models: reading.models } : {}), ...(reading.day ? { day: reading.day } : {}) };
  }
  // Inside a reply, and nothing above knew it: a request this app made wrong stays that, and the rest is the upstream's stumble.
  // A refusal of the key in there is the upstream's, asked once (`once`, review N-3).
  if (inside) return { kind: [400, 404, 405, 409, 413, 415, 422].includes(status) ? 'FATAL' : 'UPSTREAM', retryAfterMs: null, ...([401, 402, 403].includes(status) ? { once: true } : {}) };

  // Status first. Plenty of 429 bodies say "quota", and reading that as a spent
  // key is exactly the misgrading this function exists to stop.
  // "quota" with no status attached is almost always a limit rather than a
  // spent key, so it rests this key and moves on rather than condemning it for
  // the life of the process on the strength of one vague sentence.
  if (status === 429 || (!status && /rate limit|too many requests|quota/.test(message))) {
    return { kind: 'RATE_LIMITED', retryAfterMs };
  }
  if ([401, 402, 403].includes(status) || (!status && DEAD_KEY.test(message))) {
    // Inside a reply that had been accepted: the key was good, whoever's server says otherwise (review m9), and it is asked once.
    return error?.inStream ? { kind: 'UPSTREAM', retryAfterMs: null, once: true } : { kind: 'KEY_DEAD', retryAfterMs: null };
  }
  if (status === 408 || status >= 500 || (!status && TRANSIENT.test(message))) {
    return { kind: 'UPSTREAM', retryAfterMs };
  }
  return { kind: 'FATAL', retryAfterMs: null };
}

/**
 * What a refused key is told as (1.36.1): one sentence for each cause, the way classify read it, so a person can tell a key to
 * replace from an account to fix from a limit to wait out. None promises a next key: what is tried next says its own line.
 * The sentences are read by `scripts/server-messages.js` (a notice's `text`), so each one needs its line in server/i18n/vi.js.
 *
 * @param {string} label  the provider's name
 * @param {string} which  `key 2`, or `the deployment key`
 * @param {boolean} shared  whether it is the deployment's key
 * @param {{ kind: string, why?: string, expired?: boolean, resetsAt?: string }} verdict
 */
function refusalNotice(label, which, shared, { kind, why, expired, resetsAt }) {
  return {
    type: 'notice',
    text:
      kind === 'KEY_DEAD'
        ? expired
          ? shared
            ? `${label}: the deployment key has expired.`
            : `${label}: ${which} has expired. Make a new one on ${label} and add it in Settings → Providers.`
          : shared
            ? `${label}: the deployment key was not accepted.`
            : `${label}: ${which} was not accepted. It may be mistyped or revoked: check it in Settings → Providers.`
        : kind === 'REFUSED' && why === 'card'
          ? shared
            ? `${label} refuses the deployment key for free models.`
            : `${label} refuses ${which} for free models: its account needs a card on file, or a GitHub account at least 30 days old.`
          : kind === 'REFUSED' && why === 'github'
            ? shared
              ? `${label} refuses the deployment key for free models.`
              : `${label} refuses ${which} for free models: its account must have a GitHub account linked.`
            : kind === 'REFUSED' && why === 'terms'
              ? shared
                ? `${label} refuses the deployment key until its account accepts the API terms.`
                : `${label} refuses ${which}: its account must accept the API terms on ${label}'s site.`
              : kind === 'REFUSED' && why === 'too_long'
                ? shared
                  ? `${label}: this conversation is too long for the free models on the deployment key.`
                  : `${label}: this conversation is too long for the free models on ${which}.`
                : kind === 'CAPPED'
                  ? shared
                    ? `${label}: the deployment key has reached its limit for now.`
                    : `${label}: ${which} has reached a limit set on it.`
                  : kind === 'RATE_LIMITED'
                    ? resetsAt
                      ? shared
                        ? `${label}: the deployment key has used its free allowance for now.`
                        : `${label}: ${which} has used its free allowance for now.`
                      : shared
                        ? `${label}: the deployment key is rate limited for now.`
                        : `${label}: ${which} is rate limited for now.`
                    : // Any other refusal (credits, the model, billing, permission …) and a 402 with no cause: the end of the turn says why in full.
                      shared
                      ? `${label}: the deployment key cannot run this model.`
                      : `${label}: ${which} cannot run this model.`,
  };
}

/** Wait, but give up the moment the caller does. */
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Aborted'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * How long a provider may go silent before the attempt is given up.
 *
 * A free model on a busy aggregator sometimes accepts the request and then
 * sends nothing — no error, no close — and the turn hung until somebody gave
 * up on it. Longer before the first word (a queue is normal there) than
 * between words (once it is talking, a long silence means it has stopped).
 * A stall is graded like any other provider hiccup: retried, and if it keeps
 * happening, reported — which is what puts a Continue button in front of the
 * person instead of a spinner.
 */
const STALL_FIRST_MS = Number(process.env.STREAM_STALL_FIRST_MS) || 150_000;
const STALL_BETWEEN_MS = Number(process.env.STREAM_STALL_MS) || 90_000;

async function* stallGuard(events, { first = STALL_FIRST_MS, between = STALL_BETWEEN_MS } = {}) {
  const it = events[Symbol.asyncIterator]();
  let heard = false;
  for (;;) {
    const limit = heard ? between : first;
    let timer;
    const stalled = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`The provider stopped sending (stalled for ${Math.round(limit / 1000)}s).`)),
        limit,
      );
    });
    let next;
    try {
      next = await Promise.race([it.next(), stalled]);
    } catch (err) {
      // Let the underlying request go, rather than leaving it open.
      it.return?.().catch?.(() => {});
      throw err;
    } finally {
      clearTimeout(timer);
    }
    if (next.done) return;
    heard = true;
    yield next.value;
  }
}

/** How long to pause before trying a stumbling provider again. */
const backoff = (attempt) => Math.min(8000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);

/** Attempts at one key when it is the provider rather than the key at fault. */
const UPSTREAM_TRIES = 3;
// How long one request may take, every key and retry together (HAR-012): under the 300 s
// a Vercel function lives, so a turn whose provider will not answer can still say so.
// PROVIDER_REQUEST_BUDGET_MS; read per request, so a test can shorten it.
const requestBudgetMs = () => Number(process.env.PROVIDER_REQUEST_BUDGET_MS) || 240_000;
// Too little left to be worth starting another attempt.
const MIN_ATTEMPT_MS = 20_000;
// Failed calls to a stumbling provider one request may make across all its keys (HAR-013).
const MAX_UPSTREAM_FAILURES = 5;

/** Passes over the key list. More than one only because a wait can earn a key back. */
const ROUNDS = 3;

/**
 * One streaming interface over every provider, and every key they have.
 *
 * An account can hold several keys per provider, and they are tried in order
 * until one answers. That is the whole point of holding more than one: a key
 * that runs out at eleven should cost a moment, not the rest of the day.
 *
 * Three separate questions decide what happens when one fails. The version this
 * replaced ran them together into a single boolean, which is why a rate limit
 * on a one-key account went straight to a hard failure.
 *
 * **What kind of failure was it** — `classify`. A rate limit wants time, a dead
 * key wants a different key, a 500 wants the same key a moment later, and a
 * malformed request wants reporting rather than four more attempts.
 *
 * **What had already come out** — counted per kind rather than flagged. A
 * failure before the first word of prose is retried, on this key or the next:
 * the model was still thinking, or still announcing a tool call, and a `retry`
 * event clears what was drawn of that. After the first word nothing is started
 * again (Task 2c): the words stay, the answer is said to have been cut off, and
 * Continue is the way on. A restart wrote them a second time, and an answer that
 * vanished while it was being read is the worse of the two. No tool call of a
 * reply that ended that way is run. Where nobody reads the words as they come
 * (`unread`: a sub-agent, a research role, a check), there is nothing to take
 * back: it begins again after words as it does before them, as often and no more.
 *
 * **Whether anything else could work** — a key known to be resting is skipped
 * rather than probed, because on OpenRouter a failed request still spends the
 * day's allowance. When every key is resting and the soonest is close, waiting
 * is the answer; when it is hours away, saying so is.
 *
 * Yields: {type:'text'|'thinking', delta} · {type:'tool_call_start', id, name}
 *       · {type:'tool_call_progress', id, name, chars}
 *       · {type:'notice', text} · {type:'retry', reason} (before the first word, or `unread`: what came is to be dropped)
 *       · {type:'done', stopReason, toolCalls, usage, usageCloses?, raw?}
 */
async function* streamAny(opts) {
  // `conversation`: the chat this request is part of, or null for none or a private one (agent.js); said per key (`sessionFor`).
  const { streamOne: injected, sleep, googleData: _googleData, deadline: _deadline, onRoute, sharedKeyAllowed, onSharedKey, longOutput, lost, unread = false, refusedInside = new Map(), conversation = null, ...rest } = opts;
  const entry = opts.entry;
  const provider = entry.provider;
  const label = PROVIDERS[provider]?.label || provider;
  const { userId, signal } = opts;
  const dispatch = injected || streamOne;
  const wait = sleep || pause;

  let refused = null;
  // Why the deployment's key was not asked, by code, for the sentence that says `refused` (Task 5c: `cantRunReason`).
  let refusedCode = null;
  // Worked out once: the prompt does not change between keys or attempts.
  // `longOutput`: the turn needs a long one (agent.js, a tool call cut off), past a provider's usual figure.
  let maxTokens = opts.maxTokens ?? outputBudget(entry, estimatePromptTokens(opts), { long: !!longOutput });
  // Only a provider whose entry says `dataPolicy` (OpenRouter) takes one per request; see `providerPrivacy`.
  const privacy = providerEntry(provider)?.dataPolicy ? (opts.privacy ?? (await providerPrivacyFor(userId))) : 'standard';
  // The account's own word, whichever provider serves it: only OpenRouter has a switch to send.
  const refusal = isStealthModel(entry) ? stealthRefusal(entry, opts.privacy ?? (await providerPrivacyFor(userId))) : null;
  if (refusal) throw new Error(refusal);
  /**
   * Personal data masked on the way out and restored on the way back (PRV-003),
   * when the account asked for it. Here because this is the one door to every
   * provider — a turn, a fold, a sub-agent, a vision reading, a research role —
   * so nothing can reach a model around it. See deidentify.js.
   */
  const shield = (opts.maskPersonal ?? (await maskPersonalFor(userId)))
    // 'synapsez-local' keeps its old name on purpose: it derives the pseudonym key, so renaming it would orphan every pseudonym.
    ? createShield({ key: crypto.createHmac('sha256', signingRoot() || 'synapsez-local').update(`deidentify:${userId || ''}`).digest() })
    : null;
  const outgoing = shield ? shield.protect(rest) : rest;
  // For the reply's shield: how many of each kind were hidden, never which (dataRoute.js).
  onRoute?.({ privacy, masked: shield ? shield.counts() : null });
  let shrunk = false;
  // Where a refusal inside a reply is kept for the turn: the model and the key together.
  const refusedOn = (key) => `${entry.model}\n${key}`;
  // What an attempt drew before it failed is cleared as the next one starts, whichever way it comes to (review m4): this, said then.
  let undone = null;
  /**
   * Keys whose provider kept failing on this request, and the last such failure.
   *
   * A 502 used to end the request on the first key: every key reaches the same
   * servers, the reasoning went, so the next would fail the same way. The owner
   * saw a workflow stop on "key 1 was refused" with two more keys unused
   * (2026-10-19) — and a key on another account, with its own provider
   * settings, is not the same route. So each further key gets one try; only
   * when every key has failed this way is it reported, marked `upstream` so the
   * turn can move to another model (agent.js).
   */
  const gaveUp = new Set();
  let lastUpstream = null;
  // What OrcaRouter's free tier said about the keys that it will not take this from.
  let freeRefusal = null;
  /**
   * A free model's limit is the free tier's, not the key's. Resting the whole key
   * over it told an account with credit that "every key is rate limited" on a paid
   * model it was free to call: OrcaRouter counts the two apart in its docs, and a
   * paid call on OpenRouter does not touch the free allowance either.
   */
  const freeModel = isFreeEntry(entry);
  // A free model with an allowance of its own (`ownFreePot`): asked whatever the free models' common one says, and rested alone.
  const ownPot = freeModel && (await ownFreePot(provider, entry.model));
  const pot = ownPot ? { ownPot: true } : {};
  // The whole request's time, every key and retry together (HAR-012) — and
  // never past the caller's own deadline, the turn's (HAR-015): this budget
  // starts again with every call, so step 2 of a turn, or the move to Auto
  // after a stall, could otherwise run past the function's 300 s.
  const deadline = Math.min(Date.now() + requestBudgetMs(), Number(opts.deadline) || Infinity);
  // Failed calls to a stumbling provider so far on this request (HAR-013).
  let upstreamFailures = 0;
  // A provider that says it is overloaded is busy, and said so in plain words: its own reply is not for a person.
  let lastOverloaded = false;
  const upstreamError = (failure, busy = false) => {
    let error;
    if (busy) error = new Error(`${label} is busy right now. Try again shortly.`);
    else if (failure.inStream) error = new Error(`${label} broke off before it answered. Try again, or pick another model.`);
    else error = new Error(`${label} could not reach this model on any key. Try again, or pick another model.`);
    return because(error, failure, { status: failure.status, upstream: true, ...(busy ? { code: 'overloaded' } : {}) });
  };
  // Whether a picture is among what is sent: a model its provider says reads one best from an address may refuse it (registry.js).
  const pictured = (opts.messages || []).some((m) => Array.isArray(m?.parts) && m.parts.some((part) => part?.type === 'image'));
  // A request the provider would not take as it was sent: broken in a way every key shares, and said in this app's words.
  const notTakenError = (failure) => {
    const status = Number(failure.status) || statusIn(failure.error) || statusIn(failure);
    let error;
    if (DATA_POLICY_REFUSED.test(failure.message)) error = new Error('No provider serving this model promises not to store or train on what you send, so the strict privacy setting kept it from running. Pick another model, or set Provider privacy back to Standard in Settings → Memory.');
    else if (status === 404 || status === 410) error = new Error(`${label} could not find this model. Pick another model.`);
    else if (TOO_LONG.test(failure.message)) error = new Error(`This conversation is longer than this model takes on ${label}. Compact it, start a new one, or pick a model with a larger window.`);
    else if (status === 400 && pictured && providerEntry(provider)?.picturesByAddress?.test(String(entry.model))) error = new Error(`${entry.label || entry.model} may not read attached pictures through ${label}. Pick another model, or reach it through another provider.`);
    else error = new Error(`${label} did not take this request as it was sent. Shorten it, take out a file or a picture this model may not read, or pick another model.`);
    return because(error, failure, { status: failure.status, code: 'not_taken' });
  };
  // The answer stopped after words of it were shown, or its provider ended it itself: said in one plain sentence, and not started again.
  const cutOffError = (failure, verdict) => {
    let error;
    if (failure.ended === 'tool_broken') error = new Error(`${label}: the model's call to a tool came out broken, so it was not run and this answer is not finished.`);
    else if (verdict.overloaded) error = new Error(`${label} is busy, and broke off before this answer was finished.`);
    else if (verdict.kind === 'RATE_LIMITED' || verdict.kind === 'CAPPED') error = new Error(`${label} reached a limit, and broke off before this answer was finished.`);
    else error = new Error(`${label} broke off before this answer was finished.`);
    // `ended`: its provider ended it itself, which a dropped connection is not (agent.js).
    return Object.assign(error, { code: 'cut_off', ...(failure.ended ? { ended: failure.ended } : {}), ...toldBefore(failure) });
  };
  // This message, whoever it is sent by, or this one request for its cost: said at once, and asked of nobody else.
  const declinedError = (why, shared = false) => {
    let error;
    // Its credit, or its account's rule: not this account's to change, and not its business (review m1).
    if (shared && (why === 'too_costly' || why === 'guardrail')) return sharedError();
    if (why === 'too_costly') error = new Error(`This request may cost more than the credit on ${label} covers. Shorten the conversation, or add credit there.`);
    else if (why === 'guardrail') error = new Error(`A rule set on the ${label} account blocked this message. Change the message, or the rule there.`);
    else if (why === 'refusal') error = new Error(`The model declined to answer this through ${label}. Say it another way, or pick another model.`);
    else error = new Error(`${label} declined this message: a content filter flagged it. Change what it says, or pick another model.`);
    return Object.assign(error, { code: why === 'too_costly' ? 'too_costly' : 'declined' });
  };
  /*
   * Until when the keys tried here are held back by a limit that comes back on its own —
   * a free allowance the provider says is spent (Runcrate's week, CoArena's day), or the
   * deployment key's share of a provider's limits (freeTier.js) — and whether anything
   * else refused a key. Only when nothing else did is that what the person is told: when
   * it comes back, as an instant their browser shows in their own time (UX-023).
   */
  let held = null;
  let otherRefusal = false;
  // A refusal of something other than the key, on a key of the account's own (classify's
  // REFUSED): said in plain words when nothing else answered. And whether an own key expired.
  let ownRefusal = null;
  // When a refusal remembered from an earlier turn is asked about again (settings.js): somebody who
  // has since added the card, or linked GitHub, is told so rather than only the same words.
  let askedAgainAt = null;
  // The model was off on a key: what is said when nothing else is the cause. And when the soonest of the
  // person's other keys that only a limit holds back comes back, when that was too far off to wait for.
  let modelOff = false;
  let othersBack = null;
  let expiredKey = false;
  // A limit set on an own key, or a budget, that is spent: what is said when no other key of theirs answered. The date is the
  // provider's, where it gave one; the hour is when it is asked again, whatever date that is.
  let capped = null;
  const cap = (found) => {
    if (!capped || found.askAt < capped.askAt) capped = found;
  };
  const capError = () => {
    const at = capped.until ? new Date(capped.until).toISOString() : null;
    let error;
    // Its own code: it is held for the hour, where a free model asked to be paid for (`refused_payment`) is asked again next time.
    if (capped.why === 'unpaid') return Object.assign(new Error(`${label} would not run this model without payment, and gave no more reason. Add credit there, or pick a free model. Ephapse asks again within an hour.`), { code: 'refused_unpaid' });
    if (capped.why === 'key' && at) error = new Error(`${label}: this key has reached its own spending limit. It resets ${at}; if it is raised sooner, Ephapse asks again within an hour.`);
    else if (capped.why === 'key') error = new Error(`${label}: this key has reached its own spending limit, and no date was given for it. Raise it on ${label}: Ephapse asks again within an hour.`);
    else if (at) error = new Error(`${label}: the budget this key spends from is used up. It resets ${at}; if it is raised sooner, Ephapse asks again within an hour.`);
    else error = new Error(`${label}: the budget this key spends from is used up, and no date was given for it. Whoever set it can raise it: Ephapse asks again within an hour.`);
    return Object.assign(error, { code: 'capped', ...(at ? { until: at } : {}) });
  };
  // What was said of the deployment's key is not this account's business: only that it cannot answer, and what they can do.
  const sharedError = () => Object.assign(new Error(`The shared key for ${label} cannot answer this. Add your own key in Settings → Providers, or pick another model.`), { code: 'shared_key', sharedWhy: sharedRefusal });
  // A key out of a limit of its own, or a budget: kept, so nobody asks before the hour is up — beside an own key, or for everyone on the deployment's.
  const keepCap = async (key, shared, verdict) => {
    const askAt = Date.now() + verdict.retryAfterMs;
    if (shared) return markKeyCapped(provider, key, { free: freeModel, askAt });
    const found = { why: verdict.why, until: verdict.until ?? null, askAt };
    cap(found);
    return setKeyMeta(userId, provider, key, { cap: { why: found.why, free: freeModel, at: new Date().toISOString(), askAt: new Date(askAt).toISOString(), until: found.until ? new Date(found.until).toISOString() : null } }).catch(() => {});
  };
  // The deployment key's own refusals that another key would not meet: said as what the person can do.
  let sharedRefusal = null;
  // And an own key its provider will not take: theirs to put right, whatever the deployment's was told.
  let ownDead = null;
  let balanceStopsFree = false;
  const refusalError = (why, shared = false) => {
    let error;
    if (why === 'credits' && freeModel && balanceStopsFree) error = new Error(`${label}: the balance on this account is below zero, which stops its free models too. Add credit there.`);
    else if (why === 'credits') error = new Error(`The credit on ${label} does not cover this model. Add credit there, or pick a free model.`);
    else if (why === 'payment') error = new Error(`${label} asked to be paid for this free model. Add credit there, or pick another model.`);
    else if (why === 'permission') error = new Error(`This key is not allowed to do this on ${label}. Check what the key may use there, or pick another model.`);
    else if (why === 'not_allowed') error = new Error(`This key's list of allowed models on ${label} does not have this one. Add it there — a router is added by its own name — or pick another model.`);
    else if (why === 'billing' && shared) error = new Error(`${entry.label || entry.model} is not on ${label}'s free tier, so the deployment's key cannot run it. Add your own key with billing on in Settings → Providers, or pick another model.`);
    else if (why === 'billing') error = new Error(`${entry.label || entry.model} is not on ${label}'s free tier: it needs billing on this key's project. Turn it on there, or pick another model.`);
    else if (why === 'card') error = new Error(`${label}'s free models need an account made with a GitHub account at least 30 days old, or a card on file. Sign in to ${label} with GitHub and make the key there, or add a card.`);
    else if (why === 'github') error = new Error(`${label}'s free models need a GitHub account linked to yours. Link one on ${label}, or pick another model.`);
    else if (why === 'terms') error = new Error(`${label} needs its API terms accepted before this key works. Open its API page, accept the terms, and try again.`);
    else if (why === 'too_long') error = new Error(`${label}'s free models do not take a conversation this long. Shorten it, start a new one, or pick another model.`);
    else error = new Error(`This model is not free on ${label}: pick one of its free models, or add credit there.`);
    if (askedAgainAt) error = new Error(`${error.message} Ephapse asks again after ${askedAgainAt}, or as soon as this key is removed and added again in Settings → Providers.`);
    // Too long for free is the one another free model may take: the turn may move.
    return Object.assign(error, { code: why === 'model' ? 'model_refused' : `refused_${why}`, ...(why === 'too_long' ? { upstream: true } : {}) });
  };
  /*
   * The deployment key's share, taken now — or after a wait, when its limit comes back soon and
   * the request still has the time for it: a turn makes several requests, and on CoArena's
   * 9 a minute it should wait for the minute, not fail on it (Important 3). Bounded by ROUNDS
   * for a period; a place among the requests open at once is looked for again every 2 s.
   */
  async function* deploymentShare(key) {
    let waited = 0;
    for (let tries = 0; ; tries += 1) {
      const share = await takeProviderCall(provider, new Date(), { key });
      if (share.ok || share.refused) return share;
      const left = share.open ? OPEN_WAIT_MS : share.until.getTime() - Date.now();
      const fits = left > 0 && waited + left <= MAX_WAIT_MS && deadline - Date.now() - left >= MIN_ATTEMPT_MS && tries < (share.open ? OPEN_TRIES : ROUNDS - 1);
      if (!fits) return share;
      yield {
        type: 'notice',
        text: share.open ? `${label}: the deployment key has as many requests open as it may. Waiting ${Math.ceil(left / 1000)}s.` : `${label}: the deployment key's free requests are used for the moment. Waiting ${Math.ceil(left / 1000)}s.`,
      };
      await wait(left, signal);
      waited += left;
    }
  }
  // A key of the account's own that its provider will not take: which, and what to do about it (fix round 2). No word of the provider's.
  const deadError = (which) => new Error(`${label}: every key was refused${which}. Check your keys in Settings → Providers.`);
  const expiredError = () => new Error(`${label}: your key has expired. Make a new one on ${label}, and add it in Settings → Providers.`);
  // The model turned off or not live yet, or the free tier paused: every key would say the same, so said at once.
  const unavailableError = (why, alternative = null) => {
    if (why === 'not_yet') {
      const error = alternative
        ? new Error(`This model is announced on ${label} but not live yet. Until it is, ${label} suggests ${alternative}.`)
        : new Error(`This model is announced on ${label} but not live yet. Pick another model.`);
      return Object.assign(error, { code: 'model_not_yet' });
    }
    return Object.assign(new Error(why === 'paused' ? `${label} has paused its free models for now. Pick another model.` : `This model is not available on ${label} right now. Pick another model.`), {
      upstream: true,
      code: why === 'paused' ? 'free_paused' : 'model_off',
    });
  };
  const hold = (until, resetsAt = null, day = null) => {
    if (!held || until.getTime() < held.until.getTime()) held = { until, resetsAt, day };
  };
  // "Next Monday" only when it is one: a provider's own resets_at may name another day (review m4).
  const mondayMidnight = (date) => date.getUTCDay() === 1 && date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0;
  // A week's allowance tagged 'monday' only when it does come back on a Monday at 00:00 UTC, and
  // 'week' otherwise, so no sentence downstream says "next Monday" of a Thursday (Task 2b).
  // And a day's, "after 00:00 UTC" only when that is when it comes back.
  const midnight = (date) => Math.abs(date.getTime() - Math.round(date.getTime() / 86_400_000) * 86_400_000) <= 120_000;
  const heldTag = () => (held.resetsAt === 'monday' && !mondayMidnight(held.until) ? 'week' : held.resetsAt === '00:00Z' && !midnight(held.until) ? 'day' : held.resetsAt);
  const heldError = () =>
    Object.assign(
      new Error(
        held.day
          ? held.day.limit > 0
            ? `${label}: this model's free requests for the day are used, ${held.day.limit} of them. It is asked again after ${held.until.toISOString()}.`
            : `${label}: this model's free requests for the day are used. It is asked again after ${held.until.toISOString()}.`
          : heldTag() === 'monday'
          ? `${label}: this week's free allowance is used. It comes back next Monday, ${held.until.toISOString()}.`
          : heldTag() === 'week'
            ? `${label}: this week's free allowance is used. It comes back ${held.until.toISOString()}.`
            : heldTag() === '00:00Z'
            ? `${label}: today's free allowance is used. It comes back after 00:00 UTC, ${held.until.toISOString()}.`
            : heldTag() === 'day'
            ? `${label}: today's free allowance is used. It comes back ${held.until.toISOString()}.`
            : `${label}: every key is rate limited until ${held.until.toISOString()}.`,
      ),
      { code: 'rate_limited', until: held.until.toISOString(), ...(held.resetsAt ? { resetsAt: heldTag() } : held.day ? { resetsAt: 'day' } : {}) },
    );

  for (let round = 0; round < ROUNDS; round += 1) {
    const keys = await getApiKeys(userId, provider, { free: freeModel, model: entry.model, ...pot });

    // Off on every key asked, and the rest of the person's own only resting: one of them may have it on.
    if (modelOff && !keys.some((one) => !one.shared && !gaveUp.has(one.key))) {
      const until = keyRestingUntil(userId, provider, { free: freeModel, own: true, model: entry.model, ...pot });
      const left = until == null ? Infinity : until - Date.now();
      if (left > MAX_WAIT_MS || round >= ROUNDS - 1 || deadline - Date.now() - left < MIN_ATTEMPT_MS) {
        othersBack = until;
        break;
      }
      yield { type: 'notice', text: `${label}: this model is turned off on one key, and your others are rate limited. Waiting ${Math.ceil(left / 1000)}s.` };
      await wait(Math.max(0, left), signal);
      liftKeyRest(userId, provider, until);
      continue;
    }

    if (!keys.length) {
      // Nothing usable. Whether that is a missing key or a resting one changes
      // what there is to say, and getting it wrong sends somebody to Settings
      // to fix a key that was never broken.
      const all = await getApiKeys(userId, provider, { includeResting: true });
      // Its code is what a turn reads (`cantRunReason`): this sentence names the provider, and reaches only the model (plainFailure.js).
      if (!all.length) throw Object.assign(new Error(`No API key for ${label}. Add one in Settings → Providers.`), { code: 'no_key' });

      const until = keyRestingUntil(userId, provider, { free: freeModel, model: entry.model, ...pot });
      // A limit set on a key of theirs, or a budget, kept beside it as spent (Task 2c): said as that, unless another comes back sooner.
      const stopped = await keyCap(userId, provider, { free: freeModel }).catch(() => null);
      if (stopped) cap(stopped);
      if (capped && (until == null || capped.askAt <= until + 60_000)) throw capError();
      // A free allowance kept beside a key as spent (another instance was told so): said as that,
      // and not asked again before it comes back.
      const stored = freeModel ? await keyFreeUntil(userId, provider).catch(() => null) : null;
      if (stored != null && (until == null || stored <= until + 60_000)) {
        hold(new Date(stored), providerEntry(provider)?.limits?.resetsAt ?? null);
        if (!otherRefusal) throw heldError();
      }
      const left = until == null ? null : until - Date.now();
      // Only when the wait still leaves the request time for an attempt (HAR-016):
      // a minute's wait for a resting key used to ignore the deadline entirely.
      if (left != null && left <= MAX_WAIT_MS && round < ROUNDS - 1 && deadline - Date.now() - left >= MIN_ATTEMPT_MS) {
        yield {
          type: 'notice',
          text: `${label}: every key is rate limited. Waiting ${Math.ceil(left / 1000)}s.`,
        };
        await wait(Math.max(0, left), signal);
        liftKeyRest(userId, provider, until);
        continue;
      }
      // An own key past its date, and nothing else wrong: said as that.
      if (expiredKey && !otherRefusal && until == null) throw expiredError();
      // This model's free day, met on an earlier turn (Google): only it rests, and its figure is known.
      const restDay = until == null ? null : keyRestingDay(userId, provider, until, entry.model);
      if (restDay) hold(new Date(until), null, restDay);
      // A spent allowance, when the soonest key back is the one it holds: said as that.
      if (held && !otherRefusal && until != null && Math.abs(until - held.until.getTime()) < 60_000) throw heldError();
      // The moment as an ISO instant, not the server's clock face: Vercel's is
      // UTC, so "12:00:00 AM" sat beside "resets at 7:00" for the same moment.
      // The browser shows any such instant in the person's own time (UX-023).
      if (until) throw Object.assign(new Error(`${label}: every key is rate limited until ${new Date(until).toISOString()}.`), { code: 'rate_limited' });
      // Not resting and not refused for an account step: a key of their own its provider will not take, now or found so before.
      if (ownDead) throw deadError(ownDead);
      if (!refused && !otherRefusal && all.some((one) => !one.shared)) throw deadError('');
      throw Object.assign(new Error(`${label}: every key was refused${refused ? ` (${refused})` : ''}.`), refusedCode ? { code: refusedCode } : {});
    }

    for (let position = 0; position < keys.length; position += 1) {
      const { key, index, shared, refused: accountRefused } = keys[position];
      if (gaveUp.has(key) || (shared && modelOff)) continue;
      // An own key whose account its provider refused in the last day (settings.js): not asked
      // again, and said in the same plain words as when it was refused (Task 2b).
      if (accountRefused) {
        gaveUp.add(key);
        ownRefusal = accountRefused.why;
        askedAgainAt = new Date(accountRefused.until).toISOString();
        continue;
      }
      // Refused inside a reply earlier in the turn (`once`): this model on this key is not asked again before it is over, and nothing
      // is kept of it after. Another model on the key is: it was that model's host that refused (review R-1).
      if (refusedInside.has(refusedOn(key))) {
        gaveUp.add(key);
        lastUpstream ??= refusedInside.get(refusedOn(key));
        continue;
      }
      // An account's own keys are outside the monthly ceiling and the deployment's is
      // not: a dead key of one's own must not be the way round it.
      if (shared && sharedKeyAllowed && !(await sharedKeyAllowed())) {
        gaveUp.add(key);
        otherRefusal = true;
        refused = 'the deployment key is over this account\'s monthly limit';
        refusedCode = 'shared_quota';
        continue;
      }
      // The deployment pays for nothing while FREE_TIER_ONLY holds (freeTier.js, the owner's
      // free-only rule; harness audit, 2026-11-12): on its own key only a model priced at
      // nothing runs. A key with credit on it would otherwise bill the owner for every
      // account's paid model. Google's keys are the exception — their free tier bills nothing
      // unless the project turns billing on, and its catalogue prices are the paid tier's. One rule (catalog.js
      // freeOnDeploymentKey), which a guest's model is held to as well (guests.js), whatever FREE_TIER_ONLY says.
      if (shared && !freeOnDeploymentKey(entry) && freeTierOnly()) {
        gaveUp.add(key);
        otherRefusal = true;
        refused = 'the deployment key serves free models only — add your own key in Settings → Providers for this one';
        refusedCode = 'shared_free_only';
        continue;
      }
      // Out of a limit of its own when it was last asked, within the hour (freeTier.js).
      if (shared && (await keyCapped(provider, key, { free: freeModel }))) {
        gaveUp.add(key);
        sharedRefusal = 'capped';
        continue;
      }
      // From here the deployment pays, and the turn's own limits for that apply (agent.js).
      if (shared) onSharedKey?.();
      const which = shared ? 'the deployment key' : `key ${index + 1}`;
      // The first key gets the full patience; the others one try each, above.
      const tries = gaveUp.size ? 1 : UPSTREAM_TRIES;
      const common = {
        ...outgoing,
        apiKey: key,
        model: entry.model,
        entry,
        privacy,
        baseURL: baseUrlFor(provider),
        // Whatever this model actually produces and the window still has room
        // for, rather than the 32000 every adapter used to fall back to.
        maxTokens,
        session: sessionFor(conversation, shared),
      };

      for (let attempt = 0; attempt < tries; attempt += 1) {
        // Counted rather than flagged. "Something came out" lumps a discarded
        // thinking delta in with a paragraph somebody is reading, and only one
        // of those ends the attempts at this answer. Text with no word in it is not one.
        const emitted = { words: 0, blank: 0, thinking: 0, toolCalls: 0 };
        let failure = null;
        // Each attempt is its own span (HAR-004): a retried call is two calls.
        const span = startChatSpan({ provider, model: entry.model, maxTokens, shared });
        let done = null;
        const restored = shield ? restoring(shield) : (event) => [event];

        // Everyone's turns share the deployment key's place in its provider's own limits
        // (freeTier.js, one count for the whole deployment): past it, nobody's turn spends a
        // request the provider would only refuse. Taken for every attempt — a retry, and the
        // re-ask after a shrink, are requests too — and waited for when it comes back soon.
        let release = null;
        if (shared) {
          const share = yield* deploymentShare(key);
          if (share.refused) {
            // Its account was refused for free models (markKeyRefused): not offered for a day, or until asked again.
            gaveUp.add(key);
            sharedRefusal = 'refused';
            break;
          }
          if (!share.ok) {
            gaveUp.add(key);
            if (share.until) hold(share.until, share.per === 'week' ? 'monday' : share.per === 'day' ? '00:00Z' : null);
            else otherRefusal = true;
            refused = 'the deployment key has used its share of the free requests for now';
            refusedCode = 'shared_share';
            break;
          }
          release = share.release;
        }

        if (undone) yield { type: 'retry', reason: undone };
        undone = null;

        try {
          // No attempt waits for a first word past what is left of the request (HAR-012).
          const first = Math.max(MIN_ATTEMPT_MS, Math.min(STALL_FIRST_MS, deadline - Date.now()));
          for await (const incoming of stallGuard(dispatch(entry, common), { first })) {
            for (const said of restored(incoming)) {
              const event = said.type === 'done' ? withRunnableCalls(said) : said;
              if (event.type === 'text') /\S/.test(event.delta ?? '') ? (emitted.words += 1) : (emitted.blank += 1);
              else if (event.type === 'thinking') emitted.thinking += 1;
              else if (event.type === 'tool_call_start') emitted.toolCalls += 1;
              else if (event.type === 'done') done = event;
              yield event;
            }
          }
          span.end({ done });
          // This one worked; start here next time rather than rediscovering the
          // dead keys ahead of it on every turn.
          if (!shared) rememberWorkingKey(userId, provider, index);
          return;
        } catch (err) {
          failure = err;
          span.end({ error: err });
        } finally {
          // The consumer stopped reading (a stop, a turn ending early).
          span.end({ done, aborted: true });
          // Its place among the deployment key's open requests, given back however it ended.
          await release?.();
        }

        if (failure?.usage) lost?.push(failure.usage);
        if (emitted.words || emitted.blank || emitted.thinking || emitted.toolCalls) undone = `${label}: ${which} stopped before its first word; starting that reply again.`;

        // They pressed stop. This is not a failure to grade, and none of the
        // recovery below applies: retrying now would be carrying on with work
        // somebody has just asked to end. Which SDK's wording an abort arrives
        // in should not decide that, so it is settled here rather than left to
        // whether `classify` recognises the message.
        if (signal?.aborted) throw failure;

        // What the provider said, for the Usage page; and Google's refusal is also the one place its daily ceiling is ever stated.
        noteOutcome(userId, entry, failure);
        if (provider === 'google' && !shared) void learnGeminiQuota(userId, key, failure);

        /**
         * Refused for asking too much room, which the provider has just
         * measured for us. Asked again once, for what fits, before the first
         * word — so nobody sees anything but a reply. Only when the prompt
         * itself leaves no room is it an error, and then it says so plainly.
         */
        const overflow = !emitted.words && !emitted.toolCalls ? contextRefusal(failure) : null;
        if (overflow && !shrunk) {
          const fits = overflow.context - overflow.input - 512;
          if (fits >= 1024 && fits < maxTokens) {
            shrunk = true;
            maxTokens = fits;
            common.maxTokens = fits;
            attempt -= 1;
            continue;
          }
          if (fits < 1024) {
            throw new Error(
              `${label}: this conversation (${overflow.input} tokens) no longer fits this model's ` +
                `${overflow.context}-token window. Compact it, start a new one, or pick a model with a larger window.`,
            );
          }
        }

        const verdict = classify(failure, provider, entry.model);
        const { kind, retryAfterMs, until: comesBack, stated, overloaded, why, expired, code, models, day, once } = verdict;
        // A free allowance is spent for free models: said of a paid one, the limit is only a limit.
        const resetsAt = verdict.freeOnly && !freeModel ? undefined : verdict.resetsAt;
        if (kind === 'UPSTREAM') lastOverloaded = !!overloaded;
        // A limit on a model with an allowance of its own is that allowance's: it rests alone, and the others are still asked.
        const only = { free: freeModel, paid: !!verdict.paidOnly && !freeModel, models: ownPot && kind === 'RATE_LIMITED' ? [entry.model] : models };

        if (kind === 'DECLINED') {
          log.warn('a provider declined this message', { provider, why, code });
          // Words of it were shown: they stay, and the reply ends as one its provider filtered (stop.js), not as one that failed.
          if (emitted.words && why !== 'too_costly') {
            const stopReason = why === 'refusal' ? 'refusal' : 'content_filter';
            yield { type: 'done', stopReason, stop: normaliseStop(stopReason), toolCalls: [], ...toldBefore(failure) };
            return;
          }
          throw declinedError(why, shared);
        }

        /*
         * Words of this answer are on the screen. Nothing is started over them, on this key or another: they stay, and the answer
         * is said to have been cut off (Task 2c). What it says of the key's limits is kept for the next request, and nothing else
         * of the key is: it was good enough to answer. The same for one its provider ended itself, words or none (`ended`).
         * Words nobody read as they came are dropped instead, and it begins again below (`unread`).
         */
        if ((emitted.words && !unread) || failure.ended) {
          log.warn('an answer was cut off', { provider, kind, ended: failure.ended || null, status: Number(failure.status) || null });
          if (kind === 'RATE_LIMITED' && retryAfterMs != null) markKeyLimited(userId, provider, index, Date.now() + retryAfterMs, only);
          if (kind === 'CAPPED') await keepCap(key, shared, verdict);
          throw cutOffError(failure, verdict);
        }

        // Broken in a way every key shares. Walking the rest turns one clear error into five slow ones.
        if (kind === 'FATAL') {
          // A request the provider says it cannot take as asked: noted by its code, never its words.
          if (code) log.warn('a provider refused the request as asked', { provider, code });
          // Inside a reply, before its first word: an upstream's refusal, which another model may not make (review I-6).
          if (failure.inStream) throw upstreamError(failure);
          // This app's own error, or one that reached nobody: its words are its own.
          if (!fromProvider(failure)) throw failure;
          throw notTakenError(failure);
        }
        if (kind === 'UNAVAILABLE') {
          // Turned off: hidden from the picker until the catalogue is next read — for this key's owner, or for everyone on the shared one.
          if (why === 'off') await (shared ? noteModelOff(provider, entry.model) : noteModelsOff(userId, provider, key, [entry.model], { add: true })).catch(() => {});
          if (why !== 'off') throw unavailableError(why, verdict.alternative);
          // Off for this key's account; another of the person's own may be another account's, and have it on. The
          // deployment's is not asked in its place: it is everyone's day (review N-7). A paused tier is everybody's.
          gaveUp.add(key);
          modelOff = true;
          if (keys.slice(position + 1).some((next) => !next.shared && !gaveUp.has(next.key))) {
            yield { type: 'notice', text: `${label}: this model is turned off on ${which}, trying the next one.` };
          }
          break;
        }

        // Refused for something other than the key (classify's REFUSED): no rest and no dead key —
        // the key still works for what it may do. The next key is asked, in case it is another
        // account's. The deployment key's account refused for free models stops being offered.
        if (kind === 'REFUSED') {
          gaveUp.add(key);
          if (verdict.freeToo) balanceStopsFree = true;
          if (shared) {
            sharedRefusal = why === 'billing' || why === 'too_long' ? why : 'refused';
            if (why === 'card' || why === 'github' || why === 'terms') await markKeyRefused(provider, key, code || why);
          } else {
            ownRefusal = why;
            askedAgainAt = null;
            // Its account, not this request: remembered beside the key for as long as the deployment's is.
            if (why === 'card' || why === 'github' || why === 'terms') {
              await setKeyMeta(userId, provider, key, { refused: { why, until: new Date(Date.now() + REFUSAL_HOLD_MS).toISOString() } }).catch(() => {});
            }
          }
          yield refusalNotice(label, which, shared, { kind, why, expired, resetsAt });
          break;
        }

        /*
         * A limit somebody set on this key, or a budget, is spent: the key is good, and is asked again within the hour. For the kind
         * of model it was said of: a limit on spending stops the paid ones.
         */
        if (kind === 'CAPPED') {
          gaveUp.add(key);
          if (shared) sharedRefusal = 'capped';
          await keepCap(key, shared, verdict);
          yield refusalNotice(label, which, shared, { kind, why, expired, resetsAt });
          break;
        }

        // A 402 that names no cause. A free model is not paid for, so it says nothing of this key there; its paid models are done,
        // and asked about again within the hour like any limit (review I-3: said as what it is, on this turn and the next).
        if (kind === 'UNPAID') {
          gaveUp.add(key);
          if (shared) sharedRefusal = 'unpaid';
          else if (freeModel) {
            ownRefusal = 'payment';
            askedAgainAt = null;
          }
          if (!freeModel) await keepCap(key, shared, { why: 'unpaid', retryAfterMs: CAP_ASK_MS });
          yield refusalNotice(label, which, shared, { kind, why, expired, resetsAt });
          break;
        }

        /**
         * The free tier will not take this from this workspace. Waiting changes
         * nothing and neither does trying again, so no rest and no retry: the
         * next key is asked once, in case it is another workspace's, and the next
         * turn asks again, so topping up works the moment it is done. What was
         * learned is kept beside the key — the suggestion and the Usage page read
         * it (recommend.js, usageReport.js).
         */
        if (kind === 'FREE_PROMPT_CAP' || kind === 'FREE_DENIED') {
          gaveUp.add(key);
          if (shared) sharedRefusal = 'free';
          else freeRefusal = kind;
          if (!shared) await setKeyMeta(userId, provider, key, { freeTier: 'low', freeTierAt: new Date().toISOString() }).catch(() => {});
          break;
        }

        if (kind === 'UPSTREAM') {
          // The provider stumbled rather than the key being wrong, so it is the
          // same key that wants trying, a moment later — a minute at most, and
          // only while the request still has the time for it (HAR-012): a
          // "Retry-After: 240" was waited in full, and the function died first.
          const pause = Math.min(retryAfterMs ?? backoff(attempt), MAX_WAIT_MS);
          const timeLeft = deadline - Date.now();
          if (once) refusedInside.set(refusedOn(key), failure);
          if (!once && attempt < tries - 1 && timeLeft - pause >= MIN_ATTEMPT_MS) {
            undone &&= `${label}: the provider dropped that reply; starting it again.`;
            await wait(pause, signal);
            continue;
          }
          // Out of patience with this key. The next one, if any, gets a try —
          // see `gaveUp`; with none left, no time left, or the request's share of
          // failed calls spent (HAR-013: eight keys made ten failures a step, each
          // spending allowance), the turn is told it may switch model.
          gaveUp.add(key);
          lastUpstream = failure;
          upstreamFailures += attempt + 1;
          if (
            timeLeft < MIN_ATTEMPT_MS ||
            upstreamFailures >= MAX_UPSTREAM_FAILURES ||
            !keys.slice(position + 1).some((next) => !gaveUp.has(next.key))
          ) throw upstreamError(failure, lastOverloaded);
          yield { type: 'notice', text: `${label}: ${which} could not reach the model, trying the next key.` };
          break;
        }

        // What its provider said of it (a balance, a project number) is not repeated: its own words reach nobody (review I-6).
        refused = `${which} was refused`;
        refusedCode = null;

        if (kind === 'RATE_LIMITED') {
          let marked = false;
          const rests = Date.now() + (retryAfterMs ?? MAX_WAIT_MS);
          if (resetsAt) {
            // A free allowance the provider says is spent: held until it comes back, and never asked
            // again before then — on the deployment's key marked spent for everyone (freeTier.js), on
            // an own key kept beside it, so no other instance asks either (Runcrate's guard answers a
            // key refused 20 times a minute with 300 s and more).
            const back = new Date(comesBack ?? Date.now() + (retryAfterMs ?? MAX_WAIT_MS));
            hold(back, resetsAt);
            if (shared) marked = await providerSpent(provider, { key, until: back, stated }).catch(() => false);
            else await setKeyMeta(userId, provider, key, { freeUntil: back.toISOString() }).catch(() => {});
          } else if (day && retryAfterMs != null) hold(new Date(rests), null, day);
          else otherRefusal = true;
          // Not beside the mark as well: an administrator may let the mark go, and this instance would not hear of it.
          if (!marked) markKeyLimited(userId, provider, index, rests, { ...only, ...(day ? { day } : {}) });
        } else if (kind === 'KEY_DEAD') {
          markKeyDead(userId, provider, index);
          if (!shared) ownDead = ` (${which} was refused)`;
          if (expired && !shared) expiredKey = true;
          else otherRefusal = true;
        }

        // Said out loud rather than swallowed: a fallback that nobody can see is
        // indistinguishable from the first key having worked, right up until the
        // bill or the outage says otherwise.
        yield refusalNotice(label, which, shared, { kind, why, expired, resetsAt });
        break;
      }
    }
  }

  // `upstream`, so a turn on a free model can go on elsewhere (agent.js): it is
  // this tier that said no, and the person's other free models have not.
  if (freeRefusal) {
    throw Object.assign(
      new Error(
        freeRefusal === 'FREE_PROMPT_CAP'
          ? `${label}'s free tier limits how long one request may be until an account has paid enough, and this conversation is longer. Add credit on ${label}, or pick another model.`
          : `${label}'s free tier needs the workspace owner to link an established GitHub account, or to add credit. Do either on ${label}, or pick another model.`,
      ),
      { upstream: true, code: 'free_tier_refused' },
    );
  }
  // Some keys refused and the rest could not reach the model: the model is the
  // part worth changing, so it is reported the way that lets the turn change it.
  // An own key refused for something it can be put right: what to do, in plain words.
  if (ownRefusal) throw refusalError(ownRefusal);
  if (lastUpstream) throw upstreamError(lastUpstream, lastOverloaded);
  // A limit set on their own key is what there is to raise or wait for, whatever else a key said: one met on this request, or on an
  // earlier one, which left that key out of those asked.
  const stopped = capped ? null : await keyCap(userId, provider, { free: freeModel }).catch(() => null);
  if (stopped) cap(stopped);
  if (capped) throw capError();
  if (sharedRefusal) {
    // A key of their own that only rests is what there is to wait for.
    const back = keyRestingUntil(userId, provider, { free: freeModel, own: true, model: entry.model, ...pot });
    if (held && back != null) throw heldError();
    if (back != null) throw Object.assign(new Error(`${label}: every key is rate limited until ${new Date(back).toISOString()}.`), { code: 'rate_limited' });
    if (expiredKey) throw expiredError();
    if (ownDead) throw deadError(ownDead);
    if (sharedRefusal === 'billing' || sharedRefusal === 'too_long') throw refusalError(sharedRefusal, true);
    throw Object.assign(sharedError(), sharedRefusal === 'free' ? { upstream: true } : {});
  }
  // Off on one key, and the others held back by what lifts on its own: that is what there is to wait for.
  if (modelOff) {
    // Limited again after a wait: the loop ended with nobody having looked.
    othersBack ??= keyRestingUntil(userId, provider, { free: freeModel, own: true, model: entry.model, ...pot });
    const stored = freeModel ? await keyFreeUntil(userId, provider).catch(() => null) : null;
    if (stored != null) hold(new Date(stored), providerEntry(provider)?.limits?.resetsAt ?? null);
    if (held && (othersBack == null || held.until.getTime() <= othersBack + 60_000)) throw heldError();
    if (othersBack != null) throw Object.assign(new Error(`${label}: this model is turned off on one key, and your others are rate limited until ${new Date(othersBack).toISOString()}.`), { code: 'rate_limited' });
    throw unavailableError('off');
  }
  // Every key held back by a limit that lifts on its own, and by nothing else.
  if (held && !otherRefusal) throw heldError();
  if (expiredKey && !otherRefusal) throw expiredError();
  if (ownDead) throw deadError(ownDead);
  throw Object.assign(new Error(`${label}: every key was refused${refused ? ` (${refused})` : ''}.`), refusedCode ? { code: refusedCode } : {});
}

// Why a model cannot run, read from the codes the throws above carry (Task 5c), never from their words: what a turn gives way on.
const NO_CREDIT = new Set(['refused_credits', 'refused_unpaid', 'refused_payment', 'refused_billing', 'model_refused', 'too_costly', 'shared_free_only']);
const OUT = new Set(['rate_limited', 'capped', 'shared_quota', 'shared_share']);
const SHARED_WHY = { capped: 'out', unpaid: 'no_credit' };

/**
 * @param {any} error  what `streamCompletion` threw
 * @returns {'no_key' | 'no_credit' | 'out' | 'down' | null}  null for anything else: words already shown, a message declined, a
 *   request not taken, an account step, a dead key
 */
export function cantRunReason(error) {
  const code = error?.code;
  if (code === 'no_key') return 'no_key';
  if (NO_CREDIT.has(code)) return 'no_credit';
  if (OUT.has(code)) return 'out';
  if (code === 'shared_key' && SHARED_WHY[error.sharedWhy]) return SHARED_WHY[error.sharedWhy];
  if (code === 'cut_off') return null;
  return error?.upstream ? 'down' : null;
}

// `streamAny`, with what each attempt that failed had said it cost: it was paid for, whether or not a later one answered (Task 2c,
// review I-5). On the reply, or on what is thrown, as `spentBefore` — beside `usage`, which is the last attempt's own (callSpend.js).
async function* counted(opts) {
  const lost = [];
  const before = (own) => lost.filter((usage) => usage !== own);
  try {
    for await (const event of streamAny({ ...opts, lost })) yield event.type === 'done' && before(event.usage).length ? { ...event, spentBefore: before(event.usage) } : event;
  } catch (err) {
    if (before(err?.usage).length) Object.assign(err, { spentBefore: before(err.usage) });
    throw err;
  }
}

/**
 * `streamAny`, with what was read from somebody's Google account kept away from
 * any model that may train on it (googleData.js). `opts.googleData` is the
 * caller saying its messages carry it; the scope covers work a tool started.
 */
export async function* streamCompletion(opts) {
  if (!opts.googleData && !googleDataInScope()) {
    yield* counted(opts);
    return;
  }
  const provider = opts.entry?.provider;
  if (!mayReceiveGoogleData(provider)) {
    const label = PROVIDERS[provider]?.label || provider;
    throw new Error(
      `This conversation holds data from your Google account, and ${label} may keep what it is sent or learn from it, so it was not sent there. Pick a model on OpenRouter — Claude and GPT are there too.`,
    );
  }
  // Strict where it reaches the wire (OpenRouter's `dataPolicy`); the others that may receive it keep nothing anyway.
  const strictable = !!providerEntry(provider)?.dataPolicy;
  try {
    yield* counted(strictable ? { ...opts, privacy: 'strict' } : opts);
  } catch (err) {
    if (!strictable || !DATA_POLICY_REFUSED.test(String(err?.cause?.message ?? err?.message ?? err))) throw err;
    throw new Error(
      `This conversation holds data from your Google account, so it goes only to providers that neither keep it nor train on it, and none serving ${opts.entry?.label || 'this model'} promises that. Pick another model.`,
    );
  }
}

// An error from a provider, as against one of this app's own or one that reached nobody: it carries a status, a body or the
// headers of an answer, or came out of a stream.
const fromProvider = (failure) => !!(failure?.status || failure?.inStream || failure?.error || failure?.headers || failure?.response);

// Said in this app's words, with the provider's own kept on it for what reads them — whether the model is gone (modelRetirement.js),
// the data policy — and for nobody to be shown: `cause` is in no message and no JSON. They go to the server's log and nowhere else,
// short and with nothing like a secret in them, as a tool's failure does (plainFailure.js).
const because = (error, failure, more = {}) => {
  log.warn('a provider did not answer', { status: Number(failure?.status) || null, error: redactSecrets(String(failure?.message ?? failure)).text.slice(0, 300) });
  Object.defineProperty(error, 'cause', { value: failure, enumerable: false, configurable: true });
  return Object.assign(error, more);
};

// What a reply had said of itself before it failed: what it cost so far, and who was answering.
const toldBefore = (failure) => ({ ...(failure.usage ? { usage: failure.usage } : {}), ...(failure.answeredBy ? { answeredBy: failure.answeredBy } : {}) });

// A reply its provider ended for a reason of its own may hold calls that did not arrive whole: none of them is run, by the turn or
// by anything else that reads one (Task 2c). Here, so no caller has to know. The provider's own record of the reply goes with
// them: it holds the calls too, and sent back with nothing to answer them it is refused for ever (review I-1).
function withRunnableCalls(done) {
  if (!done.toolCalls?.length || !done.stop || callsMayRun(done.stop.kind)) return done;
  const { raw: _raw, ...rest } = done;
  return { ...rest, toolCalls: [] };
}

/**
 * One attempt's events with the shield's placeholders given back (PRV-003): the
 * reply and its reasoning as they stream — a placeholder split across two
 * deltas is held until whole — and every tool call's arguments, so a tool runs
 * on the real value. `raw`, the provider's own record, keeps the placeholders it
 * was written with, which is what it is replayed against next step.
 *
 * @param {ReturnType<typeof createShield>} shield
 */
function restoring(shield) {
  const text = shield.restorer();
  const thinking = shield.restorer();
  return (event) => {
    if (event.type === 'text' || event.type === 'thinking') {
      const delta = (event.type === 'text' ? text : thinking).push(event.delta);
      return delta ? [{ ...event, delta }] : [];
    }
    if (event.type === 'done') {
      const held = [];
      const thought = thinking.flush();
      if (thought) held.push({ type: 'thinking', delta: thought });
      const said = text.flush();
      if (said) held.push({ type: 'text', delta: said });
      return [...held, { ...event, toolCalls: (event.toolCalls || []).map(shield.restoreCall) }];
    }
    return [event];
  };
}

export { resolveModel, PROVIDERS };

/** Exposed for the suite that pins which failures are worth another key. */
export const __testing = { stallGuard, classify, waitFrom, headerOf, outputBudget, estimatePromptTokens, contextRefusal, refusalBody };

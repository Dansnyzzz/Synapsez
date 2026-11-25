import { PROVIDERS, CATALOG } from './providers/catalog.js';
import { openAiCompatibleIds, providerEntry } from './providers/registry.js';
import { keyEntries, setKeyMeta, addApiKey } from './settings.js';
import { connect } from './connectors.js';
import { PROVIDER_SHAPES, SERVICE_SHAPES } from '../public/js/key-shapes.js';
import { log } from './util/trace.js';

/**
 * A key or a token pasted somewhere in Settings, taken where it belongs
 * (owner, 2026-11-02).
 *
 * Every issuer gives its secrets a shape of its own — OpenRouter's begin
 * `sk-or-v1-`, Google's `AIza` or `AQ.`, a GitHub token `ghp_` or `github_pat_` — so a
 * secret pasted in the wrong box can be recognised and saved in the right one,
 * with a word to say so, rather than failing on the first message. Then it is
 * checked with the issuer before it is kept: a key the provider refuses is
 * said to be refused now, not mid-conversation. And for OpenRouter, the one
 * rule that makes a second key worth having: one account, one key. Two keys of
 * the same account share its limits — the free models' daily allowance is the
 * account's — so a second one is no fallback at all.
 *
 * What the check learns is kept beside the key, never the key itself: a hash
 * of the account it belongs to, and whether that account has ever paid for
 * credit (OpenRouter's `is_free_tier`), which decides the model suggested.
 */

/**
 * Providers whose keys always have their shape: a secret without it, pasted
 * there, is refused rather than saved to fail later. OpenAI is left out — an
 * OpenAI-compatible server behind OPENAI_BASE_URL takes any key. For the
 * providers in the table, their entry's `strictKeyShape` says (registry.js).
 */
const STRICT = new Set(['google', 'anthropic', ...openAiCompatibleIds().filter((id) => providerEntry(id).strictKeyShape)]);

/** What a pasted secret looks like it is, or null when it fits no shape known here. */
export function recognise(secret) {
  const value = String(secret || '').trim();
  for (const [id, shape] of PROVIDER_SHAPES) if (shape.test(value)) return { kind: 'provider', id };
  for (const [id, shape] of SERVICE_SHAPES) if (shape.test(value)) return { kind: 'service', id };
  return null;
}

/**
 * The Gemini the Google check asks about: the catalogue's cheapest. Google can still retire it
 * before the catalogue is updated; the check then answers 404, which is not a refusal, so the
 * key is kept unchecked and the warning below says why.
 */
const GOOGLE_CHECK_MODEL = (CATALOG.find((m) => m.provider === 'google' && m.tags?.includes('cheap')) || CATALOG.find((m) => m.provider === 'google'))?.model || 'gemini-flash-lite-latest';

/** Off in the test suites, which save made-up keys: KEY_CHECKS=off. */
const checksOn = () => !/^(0|false|no|off)$/i.test(String(process.env.KEY_CHECKS || '').trim());

// OpenRouter's account check and OrcaRouter's wallet, and what each reading means, are
// their entries' `checkKey` now (registry.js), beside `orcaBalance`, `orcaWallet` and
// `orcaStanding`, which the Usage page reads too.

/**
 * Ask the provider about a key. `ok` is true (it answers), false (it refuses
 * the key) or null (it could not be asked — a key is never refused for an
 * outage; `unasked` when there was nothing to ask). `paid` is true when the account has paid for credit, false when it
 * never has, null when the provider does not say.
 *
 * @returns {Promise<{ ok: boolean | null, account?: string | null, paid?: boolean | null, freeTier?: 'high' | null, reason?: string, why?: string, unasked?: boolean, modelsOff?: string[] }>}
 */
export async function inspectKey(provider, key, { fetchImpl = fetch } = {}) {
  if (!checksOn()) return { ok: null, unasked: true };
  const get = (url, headers) => fetchImpl(url, { headers, signal: AbortSignal.timeout(8_000) });
  try {
    // A provider in the table asks in its own way (registry.js `checkKey`); awaited here, so a throw is "could not ask".
    const entry = providerEntry(provider);
    if (entry) return await entry.checkKey(key, get);
    if (provider === 'google') {
      // countTokens, not models.list: some AQ. keys pass the list and get 401 on generateContent
      // (AI Developers Forum, June 2026). countTokens is free and goes through the auth chat uses.
      const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${GOOGLE_CHECK_MODEL}:countTokens`, {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: 'hi' }] }] }),
        signal: AbortSignal.timeout(8_000),
      });
      if (res.status === 401 || res.status === 403 || res.status === 400) {
        const reason = String((await res.json().catch(() => null))?.error?.message || '').trim().slice(0, 200);
        // A 400 is a refusal only when it is about the key; any other is our request, not theirs.
        if (res.status !== 400 || /api key/i.test(reason)) return { ok: false, reason: reason || undefined };
        return { ok: null };
      }
      if (res.status === 404) log.warn('the Google key check model is gone; keys are kept unchecked', { model: GOOGLE_CHECK_MODEL });
      // Every Gemini key has the free tier; whether billing is on is not something a key can be asked.
      return res.ok ? { ok: true, paid: null } : { ok: null };
    }
    if (provider === 'anthropic') {
      const res = await get('https://api.anthropic.com/v1/models?limit=1', { 'x-api-key': key, 'anthropic-version': '2023-06-01' });
      if (res.status === 401 || res.status === 403) return { ok: false };
      // There are no free models on Anthropic's own API: a working key is a paying one.
      return res.ok ? { ok: true, paid: true } : { ok: null };
    }
    if (provider === 'openai' && !process.env.OPENAI_BASE_URL) {
      const res = await get('https://api.openai.com/v1/models', { Authorization: `Bearer ${key}` });
      if (res.status === 401 || res.status === 403) return { ok: false };
      return res.ok ? { ok: true, paid: true } : { ok: null };
    }
  } catch {
    return { ok: null };
  }
  return { ok: null, unasked: true };
}

const fail = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * Take a key pasted in a provider's box: recognise it, check it, keep it.
 *
 * `checked` is whether the provider answered for it: false when it was kept without, with `why` when the provider
 * gave a cause, and null when there was nothing to ask.
 *
 * @returns {Promise<{ kind: 'provider' | 'service', id: string, moved: boolean, from: string, account?: string | null, paid?: boolean | null, checked?: boolean | null, why?: string }>}
 */
export async function intakeKey(userId, asked, value, { fetchImpl = fetch } = {}) {
  const secret = String(value || '').trim();
  if (!secret) throw fail('Paste a key.');
  if (!Object.hasOwn(PROVIDERS, asked)) throw fail(`No provider called "${asked}".`);
  const seen = recognise(secret);

  // A connector's token, pasted among the providers: connected where it belongs.
  if (seen?.kind === 'service') {
    const { account } = await connect(userId, seen.id, secret);
    return { kind: 'service', id: seen.id, moved: true, from: asked, account };
  }

  const provider = seen?.kind === 'provider' ? seen.id : asked;
  if (!seen && STRICT.has(asked)) {
    const label = PROVIDERS[asked].label;
    // A hint can hold two shapes ("AIza… or AQ.…") and end in a full stop of its own.
    const begin = PROVIDERS[asked].keyHint.replaceAll('…', '').replace(/\.$/, '');
    throw fail(/^[AEIOU]/i.test(label) ? `That does not look like an ${label} key — those begin ${begin}.` : `That does not look like a ${label} key — those begin ${begin}.`);
  }

  const check = await inspectKey(provider, secret, { fetchImpl });
  if (check.ok === false) {
    // Google says why (an API not enabled, a key type not accepted) — more use to a person than a guess.
    throw fail(check.reason ? `${PROVIDERS[provider].label} refused that key: ${check.reason}` : `${PROVIDERS[provider].label} refused that key. Check that it was copied whole and has not been revoked.`);
  }

  return oneAtATime(userId, async () => {
    const held = await keyEntries(userId, provider);
    if (held.some((entry) => entry.key === secret)) throw fail('That key is already on this provider.');

    // One account, one key (OpenRouter's `oneAccountOneKey`) — the keys kept before this rule are asked once, and remembered.
    if (providerEntry(provider)?.oneAccountOneKey && check.account) {
      const label = PROVIDERS[provider].label;
      for (const entry of held) {
        let account = entry.account;
        if (!account && entry.key) {
          const info = await inspectKey(provider, entry.key, { fetchImpl });
          account = info.account || null;
          if (account) await setKeyMeta(userId, provider, entry.key, { account, paid: info.paid ?? null, checkedAt: new Date().toISOString() });
        }
        if (account && account === check.account) {
          throw fail(
            `That key belongs to the same ${label} account as key ${entry.index + 1}. One account, one key: two keys of one account share its limits, so the second is no fallback. Add a key from another ${label} account.`,
          );
        }
      }
    }

    const meta = { account: check.account ?? null, paid: check.paid ?? null, freeTier: check.freeTier ?? null, checkedAt: check.ok ? new Date().toISOString() : null, ...(check.modelsOff ? { modelsOff: check.modelsOff, modelsOffAt: new Date().toISOString() } : {}) };
    // Added to the list as it is now, read again inside addApiKey — not set over
    // a list read before the checks above, which could be seconds old (HAR-008).
    await addApiKey(userId, provider, secret, meta);
    return { kind: 'provider', id: provider, moved: provider !== asked, from: asked, account: null, paid: check.paid ?? null, checked: check.unasked ? null : check.ok === true, ...(check.why ? { why: check.why } : {}) };
  });
}

/**
 * One key intake at a time for an account, on this instance (HAR-008). Two
 * pasted at once both read an empty list, and the second replaced the first.
 * Per account, not per provider (HAR-014): every provider's keys are one
 * stored setting, read and written whole, so an OpenRouter key and a Google
 * key pasted together raced the same way. Two serverless instances can still
 * interleave; that needs a database-side update, and is rarer by far.
 */
const intakes = new Map();
function oneAtATime(slot, work) {
  const run = (intakes.get(slot) || Promise.resolve()).then(work, work);
  const settled = run.catch(() => {});
  intakes.set(slot, settled);
  settled.then(() => intakes.get(slot) === settled && intakes.delete(slot));
  return run;
}

/**
 * Take a token pasted in a connector's box. Another connector's token is
 * connected where it belongs; a provider's key is kept among the providers.
 *
 * @returns {Promise<{ kind: 'provider' | 'service', id: string, moved: boolean, from: string, account?: string | null }>}
 */
export async function intakeToken(userId, asked, value, { fetchImpl = fetch } = {}) {
  const secret = String(value || '').trim();
  const seen = recognise(secret);
  if (seen?.kind === 'provider') {
    const saved = await intakeKey(userId, seen.id, secret, { fetchImpl });
    return { ...saved, moved: true, from: asked };
  }
  const service = seen?.kind === 'service' ? seen.id : asked;
  const { account } = await connect(userId, service, secret);
  return { kind: 'service', id: service, moved: service !== asked, from: asked, account };
}

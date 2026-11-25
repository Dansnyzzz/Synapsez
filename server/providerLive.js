import crypto from 'node:crypto';
import { getStore } from './store/index.js';
import { openAiCompatibleIds, providerEntry } from './providers/registry.js';
import { log } from './util/trace.js';

// What a provider's own key-scoped address says of its limits and its models, kept with the
// catalogue (1.36.0, Task 2b): read once each time the model library is refreshed (models.js), on
// the deployment's key, and kept in the database for every instance — never asked per request.
// Only for an entry whose `account` is `live` (registry.js): CoArena's minute ceiling, which its
// docs and an account disagree on, and the models it has turned off.
//
// Kept against a hash of the key, never the key: another key is another account, whose limits
// are not these. A person's own key is read when they look (usageReport.js) and remembered beside
// that key (settings.js `noteModelsOff`); what it says is theirs, and changes nothing for others.

const SETTING = 'provider_live';
const TIMEOUT_MS = 6_000;

export const keyHash = (key) => crypto.createHash('sha256').update(String(key)).digest('base64url').slice(0, 16);

const held = async () => {
  const value = await getStore().getSetting(SETTING).catch(() => null);
  return value && typeof value === 'object' ? value : {};
};

/**
 * What was last read on the deployment's key of a provider, or null: none set, none read, or
 * read of another key.
 *
 * @returns {Promise<{ perMinute: number | null, modelsOff: string[], refusedOff: string[], at: string } | null>}
 */
export async function providerLive(provider, env = process.env) {
  const key = env[providerEntry(provider)?.envKey ?? ''];
  if (!key) return null;
  const row = (await held())[provider];
  return row?.hash === keyHash(key) ? { perMinute: row.perMinute ?? null, modelsOff: row.modelsOff || [], refusedOff: row.refusedOff || [], at: row.at } : null;
}

// When the catalogue was last refreshed: what is remembered of a turned-off model counts until then.
export const catalogueAt = async () => Date.parse(String((await held()).refreshedAt ?? '')) || 0;

/** What each `live` provider's deployment key says now, for `keepProviderLive`. Never throws: one that does not answer is null. */
export async function readProviderLive({ env = process.env, fetchImpl = fetch } = {}) {
  const ids = openAiCompatibleIds().filter((id) => providerEntry(id).account?.live && env[providerEntry(id).envKey]);
  return Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await readAccount(providerEntry(id), env[providerEntry(id).envKey], fetchImpl)])));
}

/** Keep it, with the moment the catalogue was refreshed. Called once the lists themselves were kept: a refresh that failed is no refresh. */
export async function keepProviderLive(read, env = process.env) {
  const before = await held();
  const now = new Date().toISOString();
  const next = { refreshedAt: now };
  for (const id of openAiCompatibleIds()) {
    const key = env[providerEntry(id).envKey];
    if (!key) continue;
    const hash = keyHash(key);
    const figures = read[id];
    if (figures) next[id] = { hash, at: now, perMinute: figures.perMinute ?? null, modelsOff: figures.modelsOff ?? null, refusedOff: [] };
    // Not answered: the figures last read stand. A refusal does not outlive a refresh either way.
    else if (before[id]?.hash === hash) next[id] = { ...before[id], refusedOff: [] };
  }
  await getStore().setSetting(SETTING, next).catch((err) => log.warn('what the providers say of their limits was not kept', { error: String(err?.message || err).slice(0, 160) }));
}

async function readAccount(entry, key, fetchImpl) {
  try {
    const res = await fetchImpl(`${entry.baseURL}${entry.account.path}`, { headers: { ...entry.headers(), Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok ? entry.account.read(await res.json()) : null;
  } catch {
    return null;
  }
}

/** A model the provider refused as turned off, on the deployment's key: hidden until the next refresh. */
export async function noteModelOff(provider, model, env = process.env) {
  const key = env[providerEntry(provider)?.envKey ?? ''];
  if (!key || !model) return;
  const all = await held();
  const hash = keyHash(key);
  const row = all[provider]?.hash === hash ? all[provider] : { hash, at: new Date().toISOString(), perMinute: null, modelsOff: [], refusedOff: [] };
  if ((row.refusedOff || []).includes(model)) return;
  await getStore().setSetting(SETTING, { ...all, [provider]: { ...row, refusedOff: [...(row.refusedOff || []), String(model).slice(0, 120)].slice(-100) } });
}

/**
 * The models hidden from somebody who is choosing one, as stored ids. A provider their own keys
 * have been asked about since the last refresh goes by that (`own`, settings.js `ownModelsOff`);
 * any other by the deployment's key.
 *
 * @param {Record<string, string[]>} [own]
 */
export async function hiddenModels(own = {}, env = process.env) {
  const all = await held();
  const hidden = new Set();
  for (const id of openAiCompatibleIds()) {
    const key = env[providerEntry(id).envKey];
    const row = key && all[id]?.hash === keyHash(key) ? all[id] : null;
    for (const model of own[id] || [...(row?.modelsOff || []), ...(row?.refusedOff || [])]) hidden.add(`${id}/${model}`);
  }
  return hidden;
}

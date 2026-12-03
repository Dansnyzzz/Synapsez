import { getStore } from './store/index.js';
import { encryptSecret, decryptSecret, needsReseal } from './crypto.js';
import { providerKeyContext } from './secretContexts.js';
import { CATALOG } from './providers/catalog.js';
import { openAiCompatibleIds, providerEntry, keepsWhatItIsSent } from './providers/registry.js';
import { catalogueAt } from './providerLive.js';
import { PLUGIN_IDS } from '../public/js/plugins.js';
import { suggestionFor, fallbackFor, runnable, mayChooseFor } from './recommend.js';
import { sharedModelKeysFor } from './sharedModelKeys.js';
import { agreedToKeepersChosen } from './legal.js';

const PREFS_KEY = 'prefs';
const KEYS_KEY = 'providerKeys';

/** What stands on the composer: following the run, nothing, or one state held still (public/js/mascot.js). */
export const MASCOTS = ['auto', 'off', 'idle', 'thinking', 'typing', 'conducting', 'notification', 'error', 'happy', 'sleeping'];

export const DEFAULT_PREFS = {
  mascot: 'auto',
  rankAnonymous: false,
  /** An email when an event's theme comes out (owner, 2026-11-08); off in Settings → General. */
  eventMail: true,
  defaultModel: 'anthropic/claude-opus-5',
  effort: 'high',
  /**
   * How many tool steps one turn may take.
   *
   * Thirty was a guess made before anything used the research tools, and a
   * real question — "look into this project and tell me what you find" — burns
   * fifteen to twenty-five searches and fetches before it has anything to say.
   * Hitting the ceiling mid-answer was the single most common way a turn
   * ended. Sixty covers that work; the hard cap in `server/app.js` is 100 for
   * anyone who wants more.
   *
   * This is the default for a *new* account. An account that already has prefs
   * stored keeps the number it has — Settings → Behaviour is where it changes.
   */
  maxSteps: 60,
  // Everything runs without asking, except the four cases that stay held under every
  // mode that runs (agent.js needsApproval): a write that persists instructions (a note,
  // a skill, a schedule, a bot) after reading outside, an address on a host nobody named
  // after private data and outside words, a personal detail leaving the app, and a change
  // to the Google account. Asking about everything trains people to click through
  // without reading, which protects nobody (owner, 2026-12-01).
  // Only the keys an account changed are stored, merged over this object (setPrefs), so
  // changing this moves exactly the accounts that never chose a mode.
  toolPolicy: 'auto',
  systemPrompt: '',
  // Fold the older turns into a summary before the window fills, rather than
  // letting a long conversation quietly stop working. Off is a real choice —
  // some work wants every word kept — but it means hitting the ceiling.
  autoCompact: true,
  /**
   * The user's own timezone, as an IANA name — "Asia/Ho_Chi_Minh".
   *
   * Recorded because a scheduled task has to mean *their* five o'clock. The
   * HTTP routes have always taken it from the browser per request, but
   * `schedule_task` and `workflow_write` are tools: they run inside an agent
   * turn with no request to read it from, so they fell back to the server
   * clock, which on a deployment is UTC. Seven hours out for anyone in Vietnam,
   * silently, for ever — the exact failure scheduler.js's own header describes.
   *
   * Null means nobody has told us, and the tools say so rather than guessing.
   */
  timezone: null,
  // Which paired computer the assistant acts on, when more than one is online.
  // Null means "whichever answered most recently", which is the right answer for
  // the overwhelmingly common case of owning one computer.
  activeDevice: null,
  // A document the assistant just made opens beside the conversation on its
  // own. On by default: the reason to ask for a report is to read it, and
  // hunting for the card afterwards is a step nobody wanted. It opens once per
  // turn and closing it means closed, so it never fights anyone — and this
  // switch is for the person who wants it off entirely.
  autoPreview: true,
  /**
   * Which language the interface is in.
   *
   * Per-account rather than per-browser, unlike the theme: the theme belongs to
   * the screen somebody is looking at, the language belongs to the person. Null
   * means "nobody has said", and the browser decides from `navigator.language` —
   * so a Vietnamese customer gets Vietnamese on their first visit without having
   * to find a setting to ask for it.
   */
  language: null,
  /**
   * Whether the getting-started guide has been through once.
   *
   * On the account, not in local storage, because the point of dismissing it is
   * not to see it again — including on the phone they sign in on next.
   */
  onboarded: false,
  // Whether step 2 of the guide (the model) has been passed with Continue, once. Until it has, the
  // guide's tabs past it are shut, so nobody reaches Skip without the key and the model.
  guidePassed: false,
  // The one-time notice that this account needs a model key of its own, the shared one being for guests (owner,
  // 2026-11-30), closed or answered: it is not shown again, on any device.
  sharedKeyNoticeSeen: false,
  /**
   * Memory and privacy — Settings → Memory.
   *
   * `memory`: the assistant reads its saved notes at the start of a turn and may
   * write new ones. Off means neither, and the notes stay where they are until
   * deleted. `memorySensitive`: health, beliefs, politics, ethnicity and
   * sexuality may be remembered — off by default, as Claude has it; identifiers
   * are refused whatever this says (see server/memory.js). `chatSearch`: the
   * assistant may look back through earlier conversations.
   */
  memory: true,
  memorySensitive: false,
  chatSearch: true,
  /**
   * "Tidy my notes monthly" (owner, 2026-11-12): once a month the free Auto model reads
   * the notes — never one saved from Google data — and proposes merges, removals and
   * contradictions for the person to accept or reject; it changes nothing itself
   * (memoryTidy.js). Off by default: it sends the notes to a model outside a conversation.
   */
  memoryTidy: false,
  /**
   * Days after its last use that a conversation is deleted; 0 keeps everything.
   * Pinned conversations are always kept. See `deleteChatsOlderThan`.
   */
  retentionDays: 0,
  /**
   * `strict` asks OpenRouter to route only to providers that neither store nor
   * train on prompts (`provider: { data_collection: "deny", zdr: true }`). Off by default
   * because many free models are served only by providers that log, and strict
   * makes those unavailable — a choice the person has to make knowingly.
   */
  providerPrivacy: 'standard',
  /**
   * Personal data swapped for placeholders before anything reaches a provider,
   * and put back on the way out (PRV-003, server/deidentify.js). Off by default:
   * it catches what has a recognisable shape or a label, not a name dropped
   * mid-sentence, and a model reasoning about `<EMAIL_1>` is a model working
   * with less — a trade somebody should choose knowingly.
   */
  maskPersonal: false,
  /**
   * A smaller model looks at an action nobody was going to be asked about, and the person
   * is asked when it does not follow from what they asked (actionMonitor.js). Off by
   * default: it spends the account's own allowance.
   */
  actionMonitor: false,
  /**
   * The composer's + menu (owner, 2026-10-14).
   *
   * `pluginsOff`: families of built-in tools switched off — their tools are not
   * offered at all (public/js/plugins.js). `connectorsOff`: connections paused
   * without being removed, so a token is not pasted again to switch one back on;
   * a paused connector's tools are not offered. `toolLoading`: `auto` holds the
   * rarely-used tools back behind `load_tools` when the catalogue would crowd
   * the window (`availableTools`); `all` always sends every tool — more tokens on
   * every step, no step spent asking for one.
   */
  pluginsOff: [],
  connectorsOff: [],
  toolLoading: 'auto',
  /**
   * Connector search — Settings → Capabilities, on by default as Claude's is
   * (owner, 2026-11-01). The assistant may search the connector directory (the
   * services in server/connectors.js and the MCP servers in mcp/catalogue.js)
   * and show the ones that fit what is being asked, each with a Connect button.
   * Off, `search_connectors` and `suggest_connectors` are withheld.
   */
  connectorSearch: true,
  /**
   * The quality gate on a finished answer (QC-001, owner 2026-11-02): a web
   * address the conversation does not account for is sent back to the model to
   * correct — that sentence only — and dropped if it is not. Costs a call only
   * when there is something to correct. See server/qualityGate.js. Settings →
   * Capabilities → Source check (QC-008: until then nothing could set it).
   */
  qualityGate: true,
  /**
   * The figure check (QC-002, owner 2026-11-03): after a turn that read the
   * web, a figure in the answer that nothing read holds is sent back to be
   * corrected, or marked "(unverified)". Off by default: a figure worked out
   * from the sources is marked too, and the repair is a call on the person's
   * model — a choice to make knowingly. Settings → Capabilities → Figure check.
   */
  figureCheck: false,
};

/** How the catalogue is sent: held back when it would crowd the window, or always whole. */
export const TOOL_LOADING = ['auto', 'all'];

/** A connector's id, as `server/connectors.js` names them — or an MCP server's, which is a UUID. */
const CONNECTOR_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The languages the interface has strings for. See public/js/locales/. */
const LANGUAGES = new Set(['vi', 'en']);

/** The retention periods Settings offers, in days; 0 is "keep everything". */
export const RETENTION_DAYS = [0, 30, 90, 180, 365];
export const PROVIDER_PRIVACY = ['standard', 'strict'];

// Deployment-wide model keys: a shared fallback for the accounts that may spend them (sharedModelKeys.js: guests,
// administrators, paid plans); every other account brings its own. Model keys only: the tools' keys (search, page
// reading, Firecrawl, the cloud computer) are not here, and an account's own model key is read through `getApiKeys`.
const ENV_KEYS = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GOOGLE_API_KEY',
  // OPENROUTER_API_KEY, ORCAROUTER_API_KEY: each named on its entry (registry.js).
  ...Object.fromEntries(openAiCompatibleIds().map((id) => [id, providerEntry(id).envKey])),
};

/**
 * What the person has switched off — connections paused in the + menu, plugins,
 * memory, chat search, connector search — read on its own, for a turn checking
 * between steps whether that changed (PRV-021). Without `getPrefs`' model lookup.
 *
 * @param {string} userId
 */
export async function getPauses(userId) {
  const stored = (await getStore().getUserSetting(userId, PREFS_KEY)) || {};
  const prefs = { ...DEFAULT_PREFS, ...stored };
  return {
    connectorsOff: prefs.connectorsOff,
    pluginsOff: prefs.pluginsOff,
    memory: prefs.memory,
    chatSearch: prefs.chatSearch,
    connectorSearch: prefs.connectorSearch,
  };
}

/**
 * The preferences, with a default model the account can actually run.
 *
 * `DEFAULT_PREFS.defaultModel` names a Claude model, which is the right choice
 * when there is an Anthropic key and completely useless when there is not.
 * Somebody who signs up and pastes an OpenRouter key — the common case, since it
 * is the one key that reaches everything — used to get "No API key for
 * Anthropic" on their very first message, with no hint that the *model* was the
 * thing to change.
 *
 * So an unchosen default resolves to a provider that is configured. An explicit
 * choice is never second-guessed: picking a model and finding it swapped would
 * be far worse than an error message.
 *
 * Where nothing can be chosen for the account, though it holds a key — the list
 * of every provider it holds a key for has not been read yet, or (before 1.36.1)
 * its one provider was one people pick for themselves — and nothing would take
 * the default's place in a turn either (recommend.js `fallbackFor`: Auto, or the
 * administrators' free suggestion), `pickNeeded` says so: the turn asks for a pick
 * instead of failing on a key for the built-in default that nobody gave. Asked of
 * any provider since 1.36.1: CoArena may be chosen now, and a Runcrate key with an
 * empty library was left to that failure before.
 */
export async function getPrefs(userId) {
  const stored = (await getStore().getUserSetting(userId, PREFS_KEY)) || {};
  const prefs = { ...DEFAULT_PREFS, ...stored };

  if (!stored.defaultModel) {
    /** @type {Record<string, any>} */
    const status = await providerStatus(userId).catch(() => ({}));
    const chosenFor = await usableDefaultModel(prefs.defaultModel, status);
    prefs.defaultModel = chosenFor.id;
    // Whose newest free model it is, where no suggestion runs on these keys (the owner, 2026-12-03, "Tự chọn model free mới
    // nhất"): the guide's step 2 says it is used until one is picked (onboarding.js). Said only while nothing is chosen.
    if (chosenFor.newestOf) prefs.newestFreeOf = chosenFor.newestOf;
    // Asked only when nothing would take its place either (review round 1, I-2): a turn gives way to the administrators'
    // free suggestion or Auto (recommend.js `fallbackFor`, Task 5c) before it would ask, and an account holding OpenRouter
    // with no list read yet still gave way to Auto before 1.36.1.
    if (!runnable(prefs.defaultModel, status) && Object.values(status).some((one) => one?.configured)) {
      const instead = await fallbackFor(status, { failed: prefs.defaultModel, reason: 'no_key' }).catch(() => []);
      if (!instead.length) prefs.pickNeeded = true;
    }
  }
  return prefs;
}

/**
 * Where somebody who has not chosen a model should land.
 *
 * The administrators' suggestion (recommend.js): their free model — Auto until
 * they pick another — or, for an account whose key has paid for credit, their
 * paid one. Failing that (no suggestion this account's keys can run), the
 * newest free model on OpenRouter, when there is an OpenRouter key. That is
 * a deliberate reordering: this used to prefer the built-in flagships and only
 * fall back to a free model when *nothing else* was configured, so an account
 * with an Anthropic key started on Claude Opus and started spending immediately,
 * without ever being told there was a free option.
 *
 * Free first is the friendlier default for somebody arriving, and it costs
 * nothing to change. Be clear about the trade, because it is real: free models
 * are rate-limited and weaker at chaining tool calls than the paid flagships, so
 * the interface says so and offers the swap in one press rather than leaving
 * anyone to work out why a long job stalled. See `renderTopbar` and the
 * onboarding step that names it.
 *
 * The invariant that matters more than any of this: **an explicit choice is never
 * second-guessed.** Only `getPrefs` calls this, and only when nothing is stored.
 *
 * @returns {Promise<{ id: string, newestOf?: string }>} the model, and the provider whose newest free model it is when it is one
 */
async function usableDefaultModel(fallback, status) {
  // The administrators' suggestion first (recommend.js, owner 2026-11-02): the
  // paid one for an account whose key has paid for credit, the free one —
  // Auto, unless they chose another — for everyone else. Only what the
  // account's keys can run.
  const suggested = await suggestionFor(status).catch(() => null);
  if (suggested) return { id: suggested.id };

  // A router's key: the newest free model on that router, OpenRouter first, as the
  // table orders them. Asked by provider: the newest free model of the whole library
  // could be another router's, on an account with no key for it. A router
  // with an empty library — the daily refresh has not landed yet — falls through. Nor a
  // provider people pick for themselves, nor one this account's provider privacy keeps from being chosen for it
  // (recommend.js `mayChooseFor`): a default is nobody's pick. Since 1.36.1 a CoArena key alone lands on CoArena's newest
  // free model, unless the account is Strict.
  for (const router of openAiCompatibleIds()) {
    if (!status[router]?.configured || !mayChooseFor(router, status)) continue;
    const [free] = await getStore()
      .listSharedModels({ tier: 'free', sort: 'new', limit: 1, provider: router })
      .catch(() => []);
    if (free) return { id: free.id, newestOf: router };
  }

  const stated = CATALOG.find((m) => m.id === fallback);
  if (status[stated?.provider]?.configured) return { id: fallback };

  const runnable = CATALOG.find((m) => status[m.provider]?.configured);
  if (runnable) return { id: runnable.id };

  // No keys at all. The stated default is as good as anything, and the error it
  // produces names the provider to add a key for.
  return { id: fallback };
}

/**
 * The account's provider-privacy choice, for the provider layer.
 *
 * Asked on every model call — each step of every turn, every research role —
 * so it reads the stored row directly rather than through `getPrefs`, which may
 * resolve a default model on the way, and remembers the answer for a minute.
 * `setPrefs` forgets it, so a change applies to the very next call on this
 * instance; another warm instance catches up within the minute.
 */
const PRIVACY_CACHE = new Map();
const PRIVACY_TTL_MS = 60_000;

/** Both privacy choices for the provider layer, read once and remembered together. */
async function privacyChoices(userId) {
  const hit = PRIVACY_CACHE.get(userId);
  if (hit && Date.now() - hit.at < PRIVACY_TTL_MS) return hit;
  let stored;
  try {
    stored = (await getStore().getUserSetting(userId, PREFS_KEY)) || {};
  } catch {
    // A blip, or no store at all: the answer is unknown, and an unknown answer
    // is the strict one (PRV-002). Guessing "standard" sent somebody who chose
    // strict to a provider that may keep and train on what they wrote, for as
    // long as the database stayed unreachable; guessing "strict" costs a
    // standard account at most one refusal it can read ("No provider serving
    // this model promises…") on a turn that a database outage was about to
    // fail anyway. The same for masking: unknown means masked. Not remembered,
    // so the next call asks again.
    return hit || { value: 'strict', mask: true };
  }
  const choices = { value: stored.providerPrivacy === 'strict' ? 'strict' : 'standard', mask: stored.maskPersonal === true, at: Date.now() };
  PRIVACY_CACHE.set(userId, choices);
  if (PRIVACY_CACHE.size > 500) PRIVACY_CACHE.delete(PRIVACY_CACHE.keys().next().value);
  return choices;
}

export async function providerPrivacyFor(userId) {
  if (!userId) return 'standard';
  return (await privacyChoices(userId)).value;
}

/** Whether this account has personal data masked before a provider sees it (PRV-003). */
export async function maskPersonalFor(userId) {
  if (!userId) return false;
  return (await privacyChoices(userId)).mask;
}

/**
 * Whether this account has agreed to the notice that lets a provider keeping what it is sent be chosen for it (legal.js
 * `KEEPERS_CHOSEN_SINCE`; the owner, 2026-12-03, "Chờ đồng ý trang mới"): its latest agreement covers it, or it is a guest,
 * which agrees to the documents as they are by sending its one message (the terms; app.js POST /api/guest), whatever is on
 * record. Asked by `providerStatus`, so remembered beside the privacy choice and for as long: forgotten at once on this
 * instance when the account agrees (`forgetAgreement`, app.js), and another warm instance catches up within the minute. An
 * answer that cannot be read is no, as an unread privacy choice is Strict, and is not remembered.
 */
const AGREED_CACHE = new Map();

async function agreedToKeepers(userId) {
  if (!userId) return false;
  const id = String(userId);
  const hit = AGREED_CACHE.get(id);
  if (hit && Date.now() - hit.at < PRIVACY_TTL_MS) return hit.value;
  let value;
  try {
    value = agreedToKeepersChosen(await getStore().latestConsent(id)) || (await getStore().getUserById(id))?.role === 'guest';
  } catch {
    return false;
  }
  AGREED_CACHE.set(id, { value, at: Date.now() });
  if (AGREED_CACHE.size > 500) AGREED_CACHE.delete(AGREED_CACHE.keys().next().value);
  return value;
}

/** Forget what was remembered of this account's agreement: it has just agreed (app.js, wherever an agreement is kept). */
export function forgetAgreement(userId) {
  AGREED_CACHE.delete(String(userId));
}

export async function setPrefs(userId, patch) {
  PRIVACY_CACHE.delete(userId);
  const next = { ...(await getPrefs(userId)), ...patch };
  // A model picked is the pick that was needed, and no provider's newest free model is used in its place.
  if (patch.defaultModel) {
    delete next.pickNeeded;
    delete next.newestFreeOf;
  }

  // Validated here rather than at the route, because this is the only way into
  // the stored object and an unknown language would leave the interface asking
  // for strings that do not exist.
  if ('language' in patch && patch.language != null && !LANGUAGES.has(patch.language)) {
    throw new Error(`"${patch.language}" is not a language this interface has. Use one of: ${[...LANGUAGES].join(', ')}.`);
  }
  if ('onboarded' in patch) next.onboarded = !!patch.onboarded;
  for (const flag of ['memory', 'memorySensitive', 'memoryTidy', 'chatSearch', 'maskPersonal', 'actionMonitor', 'connectorSearch', 'qualityGate', 'figureCheck', 'rankAnonymous', 'eventMail', 'guidePassed', 'sharedKeyNoticeSeen']) if (flag in patch) next[flag] = !!patch[flag];
  if ('mascot' in patch && !MASCOTS.includes(patch.mascot)) throw new Error(`The mascot is one of: ${MASCOTS.join(', ')}.`);
  if ('retentionDays' in patch) {
    const days = Number(patch.retentionDays);
    if (!RETENTION_DAYS.includes(days)) {
      throw new Error(`Keep conversations for one of: ${RETENTION_DAYS.join(', ')} days (0 keeps everything).`);
    }
    next.retentionDays = days;
  }
  if ('providerPrivacy' in patch && !PROVIDER_PRIVACY.includes(patch.providerPrivacy)) {
    throw new Error(`Provider privacy is one of: ${PROVIDER_PRIVACY.join(', ')}.`);
  }
  // Lists of ids: anything that is not one is dropped rather than stored, so an
  // old or hand-written value can never hide a tool nobody chose to hide.
  if ('pluginsOff' in patch) {
    next.pluginsOff = Array.isArray(patch.pluginsOff) ? [...new Set(patch.pluginsOff.filter((id) => PLUGIN_IDS.has(id)))] : [];
  }
  if ('connectorsOff' in patch) {
    next.connectorsOff = Array.isArray(patch.connectorsOff)
      ? [...new Set(patch.connectorsOff.filter((id) => typeof id === 'string' && CONNECTOR_ID.test(id)))].slice(0, 64)
      : [];
  }
  if ('toolLoading' in patch && !TOOL_LOADING.includes(patch.toolLoading)) {
    throw new Error(`Tool loading is one of: ${TOOL_LOADING.join(', ')}.`);
  }
  /**
   * A zone that Intl does not recognise is worse than none at all.
   *
   * With no zone the schedulers say so and fall back visibly; with a bad one
   * every `toLocaleString` that touches it throws a RangeError, from inside a
   * scheduled run nobody is watching. Checked here because this is the only way
   * into the stored object — the same reason `language` is checked here.
   *
   * Validated inline rather than by importing `validZone` from scheduler.js,
   * which imports this module.
   */
  if ('timezone' in patch && patch.timezone != null) {
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: String(patch.timezone) });
    } catch {
      throw new Error(`"${patch.timezone}" is not a timezone this system recognises.`);
    }
  }

  // Only what this call changed, merged in the database: two saves crossing on their
  // way, each of a different preference, both land. They each read the whole object
  // and wrote it back, so the later one undid the earlier.
  const changed = Object.fromEntries(Object.keys(patch).map((key) => [key, next[key] === undefined ? null : next[key]]));
  const stored = await getStore().mergeUserSetting(userId, PREFS_KEY, changed);
  // And again once the write has landed: reading the preferences above asks the privacy choice too (getPrefs →
  // providerStatus, for `chosenUnasked`), which would keep the value from before this write for PRIVACY_TTL_MS.
  PRIVACY_CACHE.delete(userId);
  return { ...DEFAULT_PREFS, ...next, ...stored };
}

async function storedKeys(userId) {
  return (await getStore().getUserSetting(userId, KEYS_KEY)) || {};
}

/**
 * One provider's keys as they are about to be written back, each still in the v1 envelope
 * or under an older key sealed again first (crypto.js v2). The paths below write back what
 * they read: had `npm run secrets:reseal` sealed the row again in between, writing the old
 * values back undid it after the reseal had counted the row done — and a cutover on its word
 * then lost the key (security review, 2026-11-12). Sealed again here, the race is harmless.
 */
function freshList(userId, provider, list) {
  const context = providerKeyContext(userId, provider);
  return list.map((entry) => {
    if (!entry?.cipher || !needsReseal(entry.cipher)) return entry;
    const plain = decryptSecret(entry.cipher, context);
    return plain ? { ...entry, cipher: encryptSecret(plain, context) } : entry;
  });
}

/** Every provider's keys, freshened the same way, before the whole set is written back. */
function freshKeys(userId, keys) {
  for (const [provider, held] of Object.entries(keys)) {
    if (Array.isArray(held)) keys[provider] = freshList(userId, provider, held);
    else if (typeof held === 'string') keys[provider] = freshList(userId, provider, [{ cipher: held }])[0].cipher;
  }
  return keys;
}

/**
 * One provider's keys, as a list.
 *
 * Stored as a single encrypted string until keys could be stacked, so a stored
 * string is read as a list of one. Nothing migrates on write and nothing has to
 * be converted: an account that never adds a second key keeps working, and the
 * moment it does the shape becomes the list it always meant.
 */
function keyList(stored, provider) {
  const held = stored[provider];
  if (!held) return [];
  if (typeof held === 'string') return [{ cipher: held, hint: '', addedAt: null }];
  return Array.isArray(held) ? held.filter((entry) => entry?.cipher) : [];
}

/**
 * Where a fallback should start.
 *
 * A key that ran out at nine in the morning is still out at ten, and paying a
 * failed round trip to rediscover that on every single request is a tax on the
 * whole account. So the last key that worked is remembered — in memory only,
 * because it is a hint rather than a fact, and a restart rediscovering it costs
 * one request.
 */
const cursor = new Map();
const cursorKey = (userId, provider) => `${userId}:${provider}`;

export function rememberWorkingKey(userId, provider, index) {
  cursor.set(cursorKey(userId, provider), index);
}

/**
 * Which keys are resting, and until when.
 *
 * Separate from `cursor` because it answers a different question. The cursor is
 * an optimisation — where to *start* — and being wrong costs one request. This
 * is a fact worth acting on: a key that returned 429 with a reset an hour away
 * will return 429 again if asked, and on OpenRouter a failed request still
 * counts against the day's allowance. Probing it is not a free way to check;
 * it is paying budget to be told what is already known.
 *
 * `Infinity` means dead rather than resting: no reset time is right for "this
 * key is invalid", so it stays down until the process restarts or somebody
 * edits the keys.
 *
 * In memory, like `cursor`, and for the same reason — on a serverless instance
 * it is a hint that fails safe. The worst a cold start costs is one probe.
 */
const resting = new Map();
// Which of those rests are a model's free day, spent: said as that on the next turn too (Task 2c, review m2).
const restDays = new Map();

const FREE_SLOT = ':free';
const PAID_SLOT = ':paid';
const restKey = (userId, provider, index, slot = '') => `${userId}:${provider}:${index}${slot}`;
// Free models only, paid ones only, or both.
const slotOf = ({ free = false, paid = false }) => (free ? FREE_SLOT : paid ? PAID_SLOT : '');

/**
 * This key returned a rate limit; leave it alone until `untilMs`.
 *
 * `free`: the limit was a free model's, so only free models leave the key alone.
 * The same key still reaches paid models, which are counted apart. `paid`: the
 * other way round. `models`: counted on these models alone, as Google counts a
 * project's requests, and the key still reaches every other (Task 2c).
 *
 * @param {string} userId @param {string} provider @param {number} index @param {number} untilMs
 * @param {{ free?: boolean, paid?: boolean, models?: string[] | null, day?: { limit: number | null } | null }} [options]
 *   `day`: those models' free requests for the day, and how many there are
 */
export function markKeyLimited(userId, provider, index, untilMs, { free = false, paid = false, models = null, day = null } = {}) {
  const until = Number(untilMs);
  if (!Number.isFinite(until)) return;
  for (const model of models || []) {
    const slot = restKey(userId, provider, index, `@${model}`);
    resting.set(slot, until);
    if (day) restDays.set(slot, { until, limit: day.limit ?? null });
  }
  if (!models?.length) resting.set(restKey(userId, provider, index, slotOf({ free, paid })), until);
  sweepIfCrowded();
}

/** This key is invalid or spent. It does not come back on a timer. */
export function markKeyDead(userId, provider, index) {
  resting.set(restKey(userId, provider, index), Infinity);
  sweepIfCrowded();
}

/**
 * Give the two maps back when they get large.
 *
 * Both grow by one entry per (account, provider) and are never emptied. On a
 * serverless instance that is irrelevant — the process is gone in minutes — but
 * a self-hosted server runs for months, and on a shared one every account that
 * ever signed in leaves something behind permanently.
 *
 * Only elapsed cooldowns go. A dead key is `Infinity` and stays: it is a fact
 * about the key, not a timer, and forgetting it would put a known-bad key back
 * into the rotation to be probed again on the next turn. The cursor is dropped
 * alongside its provider's rest entries because it is only a hint about where to
 * start, and rediscovering it costs one request.
 *
 * Called from the two places that add entries rather than on a timer: a process
 * with nothing happening in it has nothing to sweep, and an interval would keep
 * a quiet server awake for no reason.
 */
const SWEEP_ABOVE = 500;
function sweepIfCrowded() {
  if (resting.size < SWEEP_ABOVE) return;
  const now = Date.now();
  for (const [slot, until] of resting) {
    if (until !== Infinity && until <= now) resting.delete(slot);
  }
  for (const slot of [...restDays.keys()]) if (!resting.has(slot)) restDays.delete(slot);
  // Still crowded means the entries are genuinely live, and that is fine —
  // this is a leak guard, not a cap on how many accounts may hold keys.
}

/**
 * Whether this key is currently resting: for every model, for the free ones (`free` true) or the paid ones (false) alone, or for
 * this one. A caller that says neither asks of the whole key: one whose spending limit is reached still answers its free
 * models, so Auto and everything else on it goes on. An elapsed cooldown has lifted.
 *
 * @param {string} userId @param {string} provider @param {number} index
 * @param {{ free?: boolean | null, model?: string | null, ownPot?: boolean }} [options]
 *   `ownPot`: a free model with an allowance of its own, which the free models' common one being spent does not hold back
 */
function isResting(userId, provider, index, { free = null, model = null, ownPot = false } = {}) {
  const slotIsResting = (slot) => {
    const until = resting.get(slot);
    if (until == null) return false;
    if (until === Infinity) return true;
    if (until > Date.now()) return true;
    resting.delete(slot);
    return false;
  };
  return slotIsResting(restKey(userId, provider, index)) || (free !== null && !(free && ownPot) && slotIsResting(restKey(userId, provider, index, slotOf({ free, paid: !free })))) || (!!model && slotIsResting(restKey(userId, provider, index, `@${model}`)));
}

/**
 * When the first resting key frees up, or null if none is on a timer.
 *
 * Dead keys are deliberately not counted: they have no reset, and reporting
 * `Infinity` as "try again at" would be a lie with a timestamp on it.
 */
export function keyRestingUntil(userId, provider, { free = /** @type {boolean | null} */ (null), own = false, model = null, ownPot = false } = {}) {
  const prefix = `${userId}:${provider}:`;
  const now = Date.now();
  let soonest = null;
  for (const [slot, until] of resting) {
    if (!slot.startsWith(prefix) || until === Infinity || until <= now) continue;
    // `own`: the account's own keys only; the deployment's is the slot before the first.
    if (own && slot.startsWith(`${prefix}-1`)) continue;
    if ((free !== true && slot.endsWith(FREE_SLOT)) || (free !== false && slot.endsWith(PAID_SLOT))) continue;
    // A model with a free allowance of its own is not held back by the free models' common one (`isResting`).
    if (ownPot && slot.endsWith(FREE_SLOT)) continue;
    // One model's limit is another's only when it is the one asked for.
    const of = slot.indexOf('@', prefix.length);
    if (of > 0 && slot.slice(of + 1) !== model) continue;
    if (soonest == null || until < soonest) soonest = until;
  }
  return soonest;
}

/** The day's free allowance of this model that a key rests for until then, or null. @returns {{ limit: number | null } | null} */
export function keyRestingDay(userId, provider, until, model) {
  for (const [slot, day] of restDays) {
    if (slot.startsWith(`${userId}:${provider}:`) && slot.endsWith(`@${model}`) && day.until === until && resting.get(slot) === until) return { limit: day.limit };
  }
  return null;
}

/**
 * Lift the rests that were due by `throughMs`.
 *
 * Called after actually waiting one out. `isResting` also forgets an elapsed
 * cooldown on its own, but only when the clock says so — and a caller that has
 * genuinely waited should not then have to trust that two clocks agree to the
 * millisecond. Dead keys are untouched: no amount of waiting revives one.
 */
export function liftKeyRest(userId, provider, throughMs) {
  const prefix = `${userId}:${provider}:`;
  for (const [slot, until] of [...resting]) {
    if (slot.startsWith(prefix) && until !== Infinity && until <= throughMs) resting.delete(slot);
  }
}

/** Forget everything about this account's keys for a provider. */
export function clearKeyRest(userId, provider) {
  const prefix = `${userId}:${provider}:`;
  for (const slot of [...resting.keys()]) {
    if (slot.startsWith(prefix)) resting.delete(slot);
  }
}

/** Exposed for the suite that pins when a key is left alone. */
export const __testing = { isResting };

/**
 * Every key this account can try for a provider, in the order to try them.
 *
 * Their own first — nobody should silently spend somebody else's budget — and
 * the deployment-wide key last, as the final fallback, for an account that may
 * spend it (sharedModelKeys.js) and for no other. The list starts at
 * whichever key last worked, then wraps, so a dead first key costs one failed
 * request per process rather than one per turn.
 *
 * @param {string} userId
 * @param {string} provider
 * @param {{ includeResting?: boolean, free?: boolean | null, model?: string | null, ownPot?: boolean }} [options]
 *   `free`: the call is for a free model (true) or a paid one (false), so a key resting for
 *   that kind is left out too; `model`: the model it is for, so one whose limit on it is reached is
 * @returns `[{ key, index, shared }]`
 */
export async function getApiKeys(userId, provider, { includeResting = false, free = null, model = null, ownPot = false } = {}) {
  const list = keyList(await storedKeys(userId), provider);

  const own = [];
  list.forEach((entry, index) => {
    const decrypted = decryptSecret(entry.cipher, providerKeyContext(userId, provider));
    if (!decrypted) return;
    // A key already known to be rate limited or dead is worse than useless: on
    // OpenRouter the failed request it would earn still counts against the
    // day's allowance. `includeResting` exists so a caller can tell "no keys at
    // all" apart from "none free just now" — they need very different sentences.
    if (!includeResting && (isResting(userId, provider, index, { free, model, ownPot }) || (free && freeSpent(entry)) || (free !== null && capOn(entry, { free })))) return;
    // Still handed over while its account is refused, with the reason: the caller says it in plain words.
    const refused = refusedFor(entry, { free });
    own.push({ key: decrypted, index, shared: false, ...(refused ? { refused } : {}) });
  });

  const start = cursor.get(cursorKey(userId, provider)) || 0;
  const from = own.findIndex((entry) => entry.index === start);
  const ordered = from > 0 ? [...own.slice(from), ...own.slice(0, from)] : own;

  const environment = await sharedKeyFor(userId, provider);
  if (environment && (includeResting || !isResting(userId, provider, -1, { free, model, ownPot }))) {
    ordered.push({ key: environment, index: -1, shared: true });
  }
  return ordered;
}

/** The first key, for callers that only ever wanted one. */
export async function getApiKey(userId, provider) {
  const [first] = await getApiKeys(userId, provider);
  return first?.key || '';
}

/**
 * True when this account is spending the deployment's key rather than its own.
 * Quotas only apply in that case.
 */
export async function usesSharedKey(userId, provider) {
  const own = keyList(await storedKeys(userId), provider).some((entry) => decryptSecret(entry.cipher, providerKeyContext(userId, provider)));
  if (own) return false;
  return !!(await sharedKeyFor(userId, provider));
}

// Whether the deployment holds any model key to share at all: read here, as every model key's variable is. The notice
// that an account no longer rides one (app.js) is said only where there is one to ride.
export function deploymentHasSharedModelKey() {
  return Object.values(ENV_KEYS).some((name) => !!process.env[name]);
}

// The deployment's key for a model provider, when there is one and this account may spend it (sharedModelKeys.js), else ''.
// The one read of a model key's variable on an account's behalf: `getApiKeys`, `getApiKey`, `usesSharedKey` come through here.
async function sharedKeyFor(userId, provider) {
  const environment = Object.hasOwn(ENV_KEYS, provider) ? process.env[ENV_KEYS[provider]] : '';
  if (!environment) return '';
  return (await sharedModelKeysFor(userId)) ? environment : '';
}

/** The last four characters, which is how everybody tells one key from another. */
const hintFor = (value) => `…${String(value).slice(-4)}`;

// A Google key's per-minute free limits as its refusals stated them (providerOutcomes.js `readGeminiMinute`), by model, each
// figure with the day it was said: a model's name, two counts and their dates, the newest twenty models and nothing else.
const freeMinuteOf = (said) => {
  const figure = (one, kind) => {
    const at = Date.parse(one?.[`${kind}At`]);
    return Number.isInteger(one?.[kind]) && one[kind] > 0 && Number.isFinite(at) ? { [kind]: one[kind], [`${kind}At`]: new Date(at).toISOString() } : {};
  };
  const newest = (figures) => Math.max(...['rpmAt', 'tpmAt'].map((name) => Date.parse(figures[name]) || 0));
  const rows = Object.entries(said)
    .filter(([model, one]) => /^[\w.-]{1,80}$/.test(model) && one && typeof one === 'object')
    .map(([model, one]) => ({ model, figures: { ...figure(one, 'rpm'), ...figure(one, 'tpm') } }))
    .filter((row) => Object.keys(row.figures).length)
    .sort((a, b) => newest(b.figures) - newest(a.figures))
    .slice(0, 20);
  return Object.fromEntries(rows.map((row) => [row.model, row.figures]));
};

/**
 * What a check with the provider learned about a key, kept beside it
 * (keyIntake.js): a hash of its account, whether that account has paid for
 * credit, and when it was asked. Never the key; nothing else.
 *
 * `freeTier` is OrcaRouter's ladder, which no endpoint reports: 'low' after its
 * free tier refused this workspace for not having paid enough, with `freeTierAt`
 * saying when, and 'high' once there is proof it has (usageReport.js). Absent until
 * one or the other is seen; null once a later request has shown 'low' no longer holds.
 */
const keyMeta = (meta = {}) => ({
  ...(typeof meta.account === 'string' && meta.account ? { account: meta.account.slice(0, 40) } : {}),
  ...(typeof meta.paid === 'boolean' ? { paid: meta.paid } : {}),
  ...(typeof meta.checkedAt === 'string' ? { checkedAt: meta.checkedAt } : {}),
  ...(meta.freeTier === 'low' || meta.freeTier === 'high' || meta.freeTier === null ? { freeTier: meta.freeTier } : {}),
  ...(typeof meta.freeTierAt === 'string' ? { freeTierAt: meta.freeTierAt } : {}),
  ...(Number.isInteger(meta.freePerDay) && meta.freePerDay > 0 ? { freePerDay: meta.freePerDay } : {}),
  ...(meta.freeMinute && typeof meta.freeMinute === 'object' ? { freeMinute: freeMinuteOf(meta.freeMinute) } : {}),
  ...(typeof meta.freeUntil === 'string' && Number.isFinite(Date.parse(meta.freeUntil)) ? { freeUntil: meta.freeUntil } : {}),
  ...(Array.isArray(meta.modelsOff) && Number.isFinite(Date.parse(meta.modelsOffAt)) ? { modelsOff: meta.modelsOff.map((id) => String(id).slice(0, 120)).slice(0, 100), modelsOffAt: String(meta.modelsOffAt) } : {}),
  ...(meta.refused && ['card', 'github', 'terms'].includes(meta.refused.why) && Number.isFinite(Date.parse(meta.refused.until)) ? { refused: { why: meta.refused.why, until: String(meta.refused.until) } } : {}),
  ...(meta.cap === null ? { cap: null } : {}),
  ...(meta.cap && CAPS.includes(meta.cap.why) && Number.isFinite(Date.parse(meta.cap.askAt)) && Number.isFinite(Date.parse(meta.cap.at))
    ? { cap: { why: meta.cap.why, free: meta.cap.free === true, at: String(meta.cap.at), askAt: String(meta.cap.askAt), until: Number.isFinite(Date.parse(meta.cap.until)) ? String(meta.cap.until) : null } }
    : {}),
});
// What holds a key back that is good: its own limit, a budget it spends from, or a 402 that named no cause.
const CAPS = ['key', 'budget', 'unpaid'];

// A key whose provider refused its account until the account does something (a card, GitHub, the
// API terms; providers/index.js), remembered for a day so each turn does not spend a failed
// request finding out again (Task 2b). Of its free models for a card or GitHub; of every model for
// the terms, which keep the whole key from working. The reason and until when, while it holds, or null.
const refusedFor = (entry, { free }, now = Date.now()) => {
  const mark = entry?.refused;
  if (!mark || !(Date.parse(mark.until) > now)) return null;
  return mark.why === 'terms' || free ? { why: mark.why, until: mark.until } : null;
};

// A key whose free allowance its provider said is spent, until the moment it said it comes back:
// kept beside the key, so no instance asks it for a free model again before then (Runcrate's guard
// answers a key refused more than 20 times a minute with a wait of 300 s or more).
const freeSpent = (entry, now = Date.now()) => typeof entry?.freeUntil === 'string' && Date.parse(entry.freeUntil) > now;

// A key whose own spending limit, or a budget set for it, is spent (Task 2c): not asked again before `askAt`, which is an hour on
// at most whatever date its provider gave (review I-2). Such a refusal is made before any model runs and costs nothing, and a
// limit raised at the provider has no other way to be noticed: a date, `until`, is only what is said. Kept beside the key like the
// free allowance above, so it is one ask an hour whichever instance a turn lands on; for the kind of model it was said of, since
// a limit on spending stops the paid ones.
export const CAP_ASK_MS = 3_600_000;
const capOn = (entry, { free }, now = Date.now()) => (entry?.cap && entry.cap.free === free && Date.parse(entry.cap.askAt) > now ? { why: entry.cap.why, askAt: Date.parse(entry.cap.askAt), until: entry.cap.until ? Date.parse(entry.cap.until) : null } : null);

/** The first of this account's own caps to be asked about again, for a free model or a paid one, or null. */
export async function keyCap(userId, provider, { free = false } = {}) {
  const caps = keyList(await storedKeys(userId), provider).map((entry) => capOn(entry, { free })).filter((cap) => cap !== null);
  return caps.length ? caps.reduce((a, b) => (b.askAt < a.askAt ? b : a)) : null;
}

// Room on a key that was held back, as its provider's own live answer about it shows (usageReport.js, which asks for it anyway):
// the mark goes, and it is asked at once. Not by an answer from before the refusal: those are kept for some seconds.
const ROOM_AFTER_MS = 15_000;
export async function noteRoom(userId, provider, key, room) {
  const cap = keyList(await storedKeys(userId), provider).find((held) => decryptSecret(held.cipher, providerKeyContext(userId, provider)) === key)?.cap;
  if (cap && room[cap.why] && Date.now() - Date.parse(cap.at) >= ROOM_AFTER_MS) await setKeyMeta(userId, provider, key, { cap: null });
}

/** When the first of this account's own keys whose free allowance is spent comes back, or null. */
export async function keyFreeUntil(userId, provider) {
  const times = keyList(await storedKeys(userId), provider).filter((entry) => freeSpent(entry)).map((entry) => Date.parse(entry.freeUntil));
  return times.length ? Math.min(...times) : null;
}

// Models a provider said are off on one of this account's own keys — its key address (usageReport.js,
// keyIntake.js), or a refusal (`add`). Kept beside the key, for its owner only, and written only
// when it is news: what it says, or when the catalogue has been refreshed since it last said it.
export async function noteModelsOff(userId, provider, key, modelsOff, { add = false } = {}) {
  const entry = keyList(await storedKeys(userId), provider).find((held) => decryptSecret(held.cipher, providerKeyContext(userId, provider)) === key);
  if (!entry) return;
  const current = Date.parse(entry.modelsOffAt) >= (await catalogueAt());
  const before = current ? entry.modelsOff || [] : [];
  const next = add ? [...new Set([...before, ...modelsOff])] : modelsOff;
  if (current && next.length === before.length && next.every((id) => before.includes(id))) return;
  await setKeyMeta(userId, provider, key, { modelsOff: next, modelsOffAt: new Date().toISOString() });
}

/**
 * What this account's own keys have said is off since the catalogue was last refreshed, by provider: a model off on
 * every key it has there, since one it is on for still answers it. A provider none of whose keys has said is left out.
 */
export async function ownModelsOff(userId) {
  const since = await catalogueAt();
  const keys = await storedKeys(userId);
  /** @type {Record<string, string[]>} */
  const said = {};
  for (const provider of openAiCompatibleIds()) {
    const held = keyList(keys, provider);
    const fresh = held.filter((entry) => Array.isArray(entry.modelsOff) && Date.parse(entry.modelsOffAt) >= since);
    if (fresh.length) said[provider] = fresh.length === held.length ? fresh[0].modelsOff.filter((model) => fresh.every((entry) => entry.modelsOff.includes(model))) : [];
  }
  return said;
}

/** This account's own keys for a provider, readable — for the checks keyIntake.js makes, never for the browser. */
export async function keyEntries(userId, provider) {
  return keyList(await storedKeys(userId), provider).map((entry, index) => ({
    index,
    key: decryptSecret(entry.cipher, providerKeyContext(userId, provider)) || '',
    account: entry.account || null,
    paid: typeof entry.paid === 'boolean' ? entry.paid : null,
    freeTier: entry.freeTier === 'low' || entry.freeTier === 'high' ? entry.freeTier : null,
    freeTierAt: typeof entry.freeTierAt === 'string' ? entry.freeTierAt : null,
    freePerDay: Number.isInteger(entry.freePerDay) ? entry.freePerDay : null,
    freeMinute: entry.freeMinute && typeof entry.freeMinute === 'object' ? freeMinuteOf(entry.freeMinute) : null,
  }));
}

/**
 * Remember what was learned about one key — found by the key itself, not its
 * position, which may have changed while it was being asked about (HAR-008).
 */
export async function setKeyMeta(userId, provider, key, meta) {
  const keys = await storedKeys(userId);
  const list = keyList(keys, provider);
  const index = list.findIndex((entry) => decryptSecret(entry.cipher, providerKeyContext(userId, provider)) === key);
  if (index < 0) return;
  const merged = { ...list[index], ...keyMeta(meta) };
  // Called on every refusal it might learn from: nothing new, nothing written. Writing
  // back a list read a moment ago is how a key just removed would come back.
  if (JSON.stringify(merged) === JSON.stringify(list[index])) return;
  list[index] = merged;
  // This provider's list only, so a change to another's is not undone.
  await getStore().mergeUserSetting(userId, KEYS_KEY, { [provider]: freshList(userId, provider, list) });
}

/** Replace whatever is stored with this single key, or clear it. */
export async function setApiKey(userId, provider, value, meta = {}) {
  if (!Object.hasOwn(ENV_KEYS, provider)) throw new Error(`Unknown provider "${provider}"`);
  const keys = await storedKeys(userId);
  if (value) keys[provider] = [{ cipher: encryptSecret(value, providerKeyContext(userId, provider)), hint: hintFor(value), addedAt: new Date().toISOString(), ...keyMeta(meta) }];
  else delete keys[provider];
  await getStore().setUserSetting(userId, KEYS_KEY, freshKeys(userId, keys));
  cursor.delete(cursorKey(userId, provider));
  // Whatever was wrong with the old keys is not necessarily wrong with these.
  clearKeyRest(userId, provider);
}

/** Add a spare, kept behind the ones already there. */
export async function addApiKey(userId, provider, value, meta = {}) {
  if (!Object.hasOwn(ENV_KEYS, provider)) throw new Error(`Unknown provider "${provider}"`);
  const clean = String(value || '').trim();
  if (!clean) throw new Error('That is an empty key.');

  const keys = await storedKeys(userId);
  const list = keyList(keys, provider);
  // The same key twice is not a fallback; it is the same outage twice.
  if (list.some((entry) => decryptSecret(entry.cipher, providerKeyContext(userId, provider)) === clean)) {
    throw new Error('That key is already on this provider.');
  }
  if (list.length >= 8) throw new Error('Eight keys per provider is the limit.');

  list.push({ cipher: encryptSecret(clean, providerKeyContext(userId, provider)), hint: hintFor(clean), addedAt: new Date().toISOString(), ...keyMeta(meta) });
  keys[provider] = list;
  await getStore().setUserSetting(userId, KEYS_KEY, freshKeys(userId, keys));
  return list.length;
}

/** Drop one key by its position, leaving the rest in order. */
export async function removeApiKey(userId, provider, index) {
  if (!Object.hasOwn(ENV_KEYS, provider)) throw new Error(`Unknown provider "${provider}"`);
  const keys = await storedKeys(userId);
  const list = keyList(keys, provider);
  /**
   * `Number.isInteger` first, because every comparison against NaN is false.
   *
   * A non-numeric position walked straight through `index < 0 || index >= len`
   * and reached `splice(NaN, 1)`, which coerces the index to 0 — so a malformed
   * request deleted the account's first API key and reported success. Belt to
   * the route's braces: this is the layer that must not be talked into it,
   * whatever the caller passes.
   */
  if (!Number.isInteger(index) || index < 0 || index >= list.length) {
    throw new Error('There is no key in that position.');
  }

  list.splice(index, 1);
  if (list.length) keys[provider] = list;
  else delete keys[provider];

  await getStore().setUserSetting(userId, KEYS_KEY, freshKeys(userId, keys));
  cursor.delete(cursorKey(userId, provider));
  // Whatever was wrong with the old keys is not necessarily wrong with these.
  clearKeyRest(userId, provider);
  return list.length;
}

/**
 * What the browser may know: whether a provider works, never the key itself.
 *
 * `shared` is the field that matters and the one the interface used to ignore —
 * it read a `fromEnv` that this function has never returned, so somebody quietly
 * spending the deployment's key saw the same "configured" badge as somebody
 * paying their own bill, with no way to tell the difference.
 */
export async function providerStatus(userId) {
  const stored = await storedKeys(userId);
  const out = {};
  // Whether this account may ride the deployment's model keys at all (sharedModelKeys.js): asked once, and only when there is one.
  const mayShare = deploymentHasSharedModelKey() && (await sharedModelKeysFor(userId));
  // Strict provider privacy is "only providers that keep and train on nothing" (memory.providerPrivacy.strict): nothing is
  // chosen for such an account from a provider that keeps what it is sent (review round 1, I-1). Unknown reads as Strict.
  const strict = (await providerPrivacyFor(userId).catch(() => 'strict')) === 'strict';
  // Nor for an account whose latest agreement is to a notice that said such a provider is never chosen for it (legal.js
  // `KEEPERS_CHOSEN_SINCE`; the owner, 2026-12-03, "Chờ đồng ý trang mới"): not until it agrees. A guest agrees by sending.
  const agreed = await agreedToKeepers(userId);

  for (const [provider, envName] of Object.entries(ENV_KEYS)) {
    const list = keyList(stored, provider);
    // The deployment's key counts only for an account that may spend it: for anyone else the provider is as unconfigured
    // as it is to the guide, the suggestion, the fallback, the picker and Auto, which all read this.
    const shared = mayShare && !!process.env[envName];
    out[provider] = {
      configured: list.length > 0 || shared,
      own: list.length > 0,
      // True when this account is riding the deployment's shared key.
      shared: list.length === 0 && shared,
      envVar: envName,
      // Enough to tell one key from another and no more: the last four
      // characters and when it was added. The key itself never leaves here.
      keys: list.map((entry, index) => ({
        position: index + 1,
        hint: entry.hint || '',
        addedAt: entry.addedAt || null,
        // What the provider said when the key was checked: has its account paid
        // for credit (true), never (false), or not said (null).
        paid: typeof entry.paid === 'boolean' ? entry.paid : null,
        checked: !!entry.checkedAt,
        freeTier: entry.freeTier === 'low' || entry.freeTier === 'high' ? entry.freeTier : null,
      })),
      // Whether there is anywhere to fall back to if the first one is refused.
      spare: Math.max(0, list.length - 1) + (list.length && shared ? 1 : 0),
      // Whether its models may be chosen for this account without its asking: a suggestion, its default, a fallback, a key
      // followed, the key card, the picker's marks (recommend.js `mayChooseFor`, the one reader). Not a provider that keeps
      // what it is sent (registry.js `keepsWhatItIsSent`) for a Strict account, nor for one that has not agreed to the notice
      // that says it may be; a model it picks itself is still its own.
      chosenUnasked: !(keepsWhatItIsSent(provider) && (strict || !agreed)),
    };
  }
  return out;
}

/**
 * Optional endpoint override, so an OpenAI-compatible server — Ollama, LM
 * Studio, vLLM — can be used exactly like a hosted one.
 */
export function baseUrlFor(provider) {
  if (provider === 'openai') return process.env.OPENAI_BASE_URL || undefined;
  if (provider === 'anthropic') return process.env.ANTHROPIC_BASE_URL || undefined;
  return undefined;
}

import { getStore } from './store/index.js';
import { GUEST_LIMITS, guestRoom } from './freeTier.js';
import { turnstileConfigured, turnstileSiteKey, guestModeFromEnv } from './turnstile.js';
import { mayBeChosenFor } from './providers/registry.js';
import { isFreeEntry, googleFreeTier } from './providers/catalog.js';
import { resolve as resolveModelId } from './models.js';
import { getPrefs } from './settings.js';

// Guests: trying Ephapse without an account (1.36.0, Task 7; owner, 2026-11-23). A guest is an ordinary row in `users`
// with role `guest` and no email and no password, made by POST /api/guest once Turnstile's token verifies (app.js), and
// held in the same signed session cookie as any account. So every per-account rule applies to it unchanged: tenancy,
// the twenty conversations, the shared-key quota, the confidentiality rules. On top of them:
//
//   - free models only (`guestMayRun`; CoArena's too since 1.36.1), on the deployment's shared model keys (sharedModelKeys.js);
//   - a few tools (tools/definitions.js GUEST_TOOLS), every other one withheld and refused (agent.js, tools/execute.js);
//   - a few routes (`GUEST_ROUTES`), every other one refused with 403 and a sentence offering to sign up (`guestGate`);
//   - one message, then sign up, within the address's and every guest's daily limits (freeTier.js GUEST_LIMITS);
//   - kept 7 days from the last message (`GUEST_KEEP_MS`, scheduler.js), and carried into the account it signs up for
//     or in to (app.js, store `adoptGuest`);
//   - never a person in the administrators' lists, usage boards, billing or event mail (store, billing, themes).
//
// Guest mode is on when Turnstile's two keys are set, unless GUEST_MODE says `off`; an administrator's switch, kept in
// the database, overrides GUEST_MODE either way, at once, on every instance. Without Turnstile nothing can verify a
// visitor, so guest mode is off whatever else is said.

// How long a guest is kept after its last message.
export const GUEST_KEEP_MS = 7 * 24 * 3600_000;
const MODE_SETTING = 'guest_mode';

// Every sentence a guest is turned away with, each saying what to do (server/i18n/vi.js has them in Vietnamese). None
// names a service: the check that a visitor is a person is said as that.
export const GUEST_SAID = Object.freeze({
  off: Object.freeze({ error: 'Trying Ephapse without an account is switched off right now. Sign up free or sign in to carry on.', code: 'guest_off' }),
  turnstile: Object.freeze({ error: 'We could not check that you are a person. Reload the page and try again.', code: 'turnstile_failed' }),
  ipCap: Object.freeze({ error: "Today's guest messages from this network are used up. Sign up free to keep going, or come back tomorrow.", code: 'guest_ip_cap' }),
  // A browser that has signed in here before, and was remembered (owner, 2026-12-01): only a newcomer may be a guest.
  returning: Object.freeze({ error: 'This browser has signed in to Ephapse before. Sign in to carry on.', code: 'guest_returning' }),
  // Its one message had (owner, 2026-12-01): the page turns the box into this, a way to sign up.
  signup: Object.freeze({ error: "You've had your free message. Sign up free to keep going: it takes a minute.", code: 'guest_signup' }),
  cap: Object.freeze({
    ip: Object.freeze({ error: "Today's guest messages from this network are used up. Sign up free to keep going, or come back tomorrow.", code: 'guest_cap', cap: 'ip' }),
    all: Object.freeze({ error: 'Guest messages are used up for today. Sign up free to keep going, or come back tomorrow.', code: 'guest_cap', cap: 'all' }),
  }),
  unread: Object.freeze({ error: 'The guest limits could not be checked just now. Try again in a minute.', code: 'guest_unread' }),
  blocked: Object.freeze({ error: 'Sign up free to use this. As a guest you can chat with free models.', code: 'guest_blocked' }),
  freeOnly: Object.freeze({ error: 'As a guest you can chat with free models only. Pick a free model, or sign up free to use this one.', code: 'guest_free_only' }),
});

/** @param {{ role?: string } | null | undefined} user */
export const isGuest = (user) => user?.role === 'guest';

// The turn a guest's one message was counted for (fix round 2, re-review item 2): its run's id and its conversation,
// and whether it is still open, that is, it stopped only to carry on by itself. Kept on the guest's own settings, so it
// goes with the guest. Written when the message is counted (app.js), closed when a run of that conversation ends any
// other way (agent.js `runAgent`), forgotten when the try is given back.
const TURN_SETTING = 'guestTurn';
/** @param {string} userId @param {{ runId: string, chatId: string }} turn */
export async function noteGuestTurn(userId, { runId, chatId }) {
  await getStore().setUserSetting(userId, TURN_SETTING, { runId: String(runId), chatId: String(chatId), open: true });
}
/** A run of this conversation ended: open while it stopped only to carry on. Never throws. @param {string} userId @param {string} chatId @param {{ continuing: boolean }} how */
export async function guestTurnEnded(userId, chatId, { continuing }) {
  try {
    const turn = await getStore().getUserSetting(userId, TURN_SETTING);
    if (turn?.chatId === String(chatId)) await getStore().setUserSetting(userId, TURN_SETTING, { ...turn, open: !!continuing });
  } catch {
    // Not closed: the turn stays open, so the same run asked again with nothing new passes uncounted (one more answer to
    // the same question).
  }
}
/** @param {string} userId */
export async function forgetGuestTurn(userId) {
  await getStore().setUserSetting(userId, TURN_SETTING, {}).catch(() => {});
}

/**
 * Whether a guest's `/run` is the turn its one message was counted for, so it passes uncounted: the same run's id, in
 * the same conversation, with no new input (no `answers`, `decision`, `handoff` nor `follow`), and that turn not over:
 * its lease still names the run (a reconnect, or a late resume of a run the host cut off), or it stopped only to carry
 * on by itself (`open`). A turn that finished, was stopped or was given back is over, and its id starts nothing.
 *
 * @param {string} userId @param {{ runId: string, chatId: string, target: any, body: any }} asked
 */
export async function sameGuestTurn(userId, { runId, chatId, target, body }) {
  const given = body && typeof body === 'object' ? body : {};
  if (given.answers != null || given.decision != null || given.handoff === true || given.follow != null) return false;
  const turn = await getStore().getUserSetting(userId, TURN_SETTING).catch(() => null);
  if (!turn?.runId || turn.runId !== String(runId) || turn.chatId !== String(chatId)) return false;
  return target?.run_lock_by === String(runId) || turn.open === true;
}

/**
 * The answer for a guest's message refused by its limits (freeTier.js `takeGuestMessage`, `guestRoom`): its one message
 * had, 403 `guest_signup`; its address's day or every guest's, 429 `guest_cap`; a count that could not be read, 503.
 *
 * @param {string | undefined} cap
 * @returns {{ status: number, said: Record<string, any> }}
 */
export function guestRefusal(cap) {
  if (cap === 'guest') return { status: 403, said: GUEST_SAID.signup };
  if (cap === 'ip' || cap === 'all') return { status: 429, said: GUEST_SAID.cap[cap] };
  return { status: 503, said: GUEST_SAID.unread };
}

// What the server's settings say, before any administrator has (turnstile.js, where the boot warning reads it too).
export { guestModeFromEnv };

// The administrators' switch: true or false as one set it, or null where none has (the settings decide).
export async function guestModeChoice() {
  const stored = await getStore().getSetting(MODE_SETTING);
  return typeof stored?.on === 'boolean' ? stored.on : null;
}

/**
 * Whether guests may come in and carry on right now. Read on every guest's request, so a switch turned off is heard at
 * once; a switch that cannot be read is off (fail closed).
 *
 * @param {Record<string, string | undefined>} [env]
 */
export async function guestModeOn(env = process.env) {
  if (!turnstileConfigured(env)) return false;
  let choice;
  try {
    choice = await guestModeChoice();
  } catch {
    return false;
  }
  return choice ?? guestModeFromEnv(env);
}

/** Set (true, false) or clear (null) the administrators' switch. @param {boolean | null} on @param {string} by */
export async function setGuestMode(on, by) {
  await getStore().setSetting(MODE_SETTING, on === null ? null : { on, by: String(by || ''), at: new Date().toISOString() });
  return guestModeOn();
}

/**
 * What the page is told about guests (`/api/session` for a visitor, `/api/bootstrap`): whether they are on, the public
 * site key the widget is drawn with (never the secret), the limits, whether this browser has signed in here before
 * (`returning`: the page offers Sign in, not a try), and for a guest what it has of its one message (`allowance`: used,
 * left, and the limit that holds it back where one does).
 *
 * @param {{ id: string, role?: string } | null} [user]
 * @param {{ address?: string | null, returning?: boolean }} [where]  `returning`: auth.js `browserHasSignedIn`
 */
export async function guestBoot(user = null, { address = null, returning = false } = {}) {
  const on = await guestModeOn();
  const out = { on, siteKey: on ? turnstileSiteKey() : null, limits: GUEST_LIMITS, returning: !!returning };
  if (!isGuest(user)) return out;
  const room = await guestRoom({ userId: user.id, address });
  return { ...out, allowance: { used: room.used, left: room.ok ? room.left : 0, ...(room.ok ? {} : { cap: room.cap }) } };
}

/**
 * Whether a guest may run this model: one priced at nothing, or one on Google's free tier, every Gemini model but the
 * Pro ones (`googleFreeTier`, the rule the administrators' Google pick and the page share; owner, 2026-12-01: "Chặn Pro
 * với khách"), and never one of a provider people pick for themselves (`mayBeChosenFor`: none since 1.36.1, when the
 * owner opened CoArena's free models to guests, 2026-12-03), whatever FREE_TIER_ONLY says. Narrower than the deployment
 * key's own door, which lets administrators and paid plans run Pro.
 *
 * @param {any} entry  a resolved model
 */
export const guestMayRun = (entry) => !!entry && mayBeChosenFor(entry.id) && (isFreeEntry(entry) || googleFreeTier(entry));

/**
 * Whether a guest may ask for this model by id: Auto (the free router), or one `guestMayRun` lets through. An id that
 * cannot be resolved is left to the turn, which says what is wrong with it; a provider people pick for themselves is
 * refused before anything is looked up.
 *
 * @param {unknown} modelId
 */
export async function guestModelAllowed(modelId) {
  if (modelId == null || modelId === '' || modelId === 'auto') return true;
  const id = String(modelId);
  if (!mayBeChosenFor(id)) return false;
  let entry;
  try {
    entry = await resolveModelId(id);
  } catch {
    return true;
  }
  return guestMayRun(entry);
}

// What a guest may reach, by method and path under /api: its own conversations, its turns, the model list, the few
// preferences a guest has, agreeing to the documents, the presence poll and its data. Anything else, a route added
// later included, is refused (`guestGate`).
/** @type {Array<[string, RegExp]>} */
const GUEST_ROUTES = [
  ['GET', /^\/bootstrap$/],
  ['POST', /^\/consent$/],
  ['GET', /^\/devices\/status$/],
  ['GET', /^\/models$/],
  ['GET', /^\/models\/resolve$/],
  ['PUT', /^\/prefs$/],
  ['GET', /^\/chats(?:\/archived|\/search)?$/],
  ['POST', /^\/chats$/],
  ['GET', /^\/chats\/[^/]+(?:\/files)?$/],
  ['PATCH', /^\/chats\/[^/]+$/],
  ['DELETE', /^\/chats\/[^/]+$/],
  ['POST', /^\/chats\/[^/]+\/(?:messages|run|stop)$/],
  ['PATCH', /^\/chats\/[^/]+\/messages\/[^/]+$/],
  // The one export of what is held about a person (Decree 13): a guest's is its conversations.
  ['GET', /^\/account\/export$/],
];

// The preferences a guest may set: its model, its effort and its language, and that it has seen the guide.
export const GUEST_PREFS = Object.freeze(['defaultModel', 'effort', 'language', 'onboarded', 'guidePassed']);

// Which feature a refused path belongs to, for the page to say "Sign up free to use this" beside the right thing.
const FEATURE_OF = {
  providers: 'keys', 'provider-keys': 'keys', 'service-keys': 'keys', models: 'keys',
  prefs: 'settings', account: 'settings', memory: 'settings', usage: 'settings', privacy: 'settings', activity: 'settings',
  skills: 'settings', themes: 'settings', titles: 'settings', ranking: 'settings', feedback: 'settings', data: 'settings',
  devices: 'settings', billing: 'settings',
  files: 'files', workspace: 'files', attachments: 'files', favicon: 'files', image: 'files', map: 'files',
  connectors: 'connectors', mcp: 'mcp',
  bots: 'bots', 'bot-groups': 'bots', 'bot-tasks': 'bots', telegram: 'bots',
  tasks: 'automations', workflows: 'automations', automations: 'automations', heartbeat: 'automations',
  projects: 'projects', 'shared-chat': 'sharing',
  screen: 'computer', 'cloud-browser': 'computer', 'cloud-computer': 'computer',
  admin: 'admin',
};
/** @param {string} method @param {string} path */
function featureOf(method, path) {
  if (/^\/(?:chats|attachments)\/[^/]+\/share$/.test(path)) return 'sharing';
  if (method === 'POST' && /^\/attachments(?:\/uploads|\/direct)?(?:\/|$)/.test(path) && !/^\/attachments\/[^/]+\/(?!done|finish)/.test(path)) return 'uploads';
  return FEATURE_OF[path.split('/')[1]] || 'other';
}

/**
 * A refusal for a request a guest may make only in part, or null: a preference a guest does not have, a model it may
 * not run, a file sent with a message, a conversation filed under a project, a message past the day's limits.
 *
 * @param {string} method @param {string} path @param {any} body @param {{ id: string }} user @param {string | null} address
 * @returns {Promise<{ status: number, said: Record<string, any> } | null>}
 */
async function partRefusal(method, path, body, user, address) {
  const given = body && typeof body === 'object' ? body : {};
  if (method === 'PUT' && path === '/prefs') {
    if (Object.keys(given).some((key) => !GUEST_PREFS.includes(key))) return { status: 403, said: { ...GUEST_SAID.blocked, feature: 'settings' } };
    if ('defaultModel' in given && !(await guestModelAllowed(given.defaultModel))) return { status: 403, said: GUEST_SAID.freeOnly };
    return null;
  }
  if (method === 'POST' && path === '/chats') return given.projectId ? { status: 403, said: { ...GUEST_SAID.blocked, feature: 'projects' } } : null;
  if (method === 'PATCH' && /^\/chats\/[^/]+$/.test(path)) return given.projectId ? { status: 403, said: { ...GUEST_SAID.blocked, feature: 'projects' } } : null;
  if (method === 'POST' && /^\/chats\/[^/]+\/run$/.test(path)) {
    const asked = given.model || (await getPrefs(user.id)).defaultModel;
    return (await guestModelAllowed(asked)) ? null : { status: 403, said: GUEST_SAID.freeOnly };
  }
  const writing = (method === 'POST' && /^\/chats\/[^/]+\/messages$/.test(path)) || (method === 'PATCH' && /^\/chats\/[^/]+\/messages\/[^/]+$/.test(path));
  if (!writing) return null;
  if (Array.isArray(given.attachments) && given.attachments.length) return { status: 403, said: { ...GUEST_SAID.blocked, feature: 'uploads' } };
  // Read, not counted: the turn this message asks for is what counts (app.js, freeTier.js takeGuestMessage). A guest that
  // has had its one message is told to sign up before a second is kept.
  const room = await guestRoom({ userId: user.id, address });
  return room.ok ? null : guestRefusal(room.cap);
}

/**
 * The gate after `requireAuth` on every session route: an account passes untouched; a guest passes only to what it may
 * reach, and is refused everything else on the server, whatever the page shows. 403 `guest_blocked` with `feature`
 * naming what it was; 403 `guest_free_only` for a model it may not run; 403 `guest_signup` once its one message is had;
 * 429 `guest_cap` past its address's or every guest's day.
 *
 * @param {{ addressOf: (req: any) => string }} options  the address's keyed hash (ratelimit.js `addressHash`)
 */
export function guestGate({ addressOf }) {
  return async (req, res, next) => {
    try {
      if (!isGuest(req.user)) return next();
      const path = String(req.path || '');
      const allowed = GUEST_ROUTES.some(([method, pattern]) => method === req.method && pattern.test(path));
      if (!allowed) return res.status(403).json({ ...GUEST_SAID.blocked, feature: featureOf(req.method, path) });
      const refused = await partRefusal(req.method, path, req.body, req.user, addressOf(req));
      if (!refused) return next();
      return res.status(refused.status).json(refused.said);
    } catch (err) {
      next(err);
    }
  };
}

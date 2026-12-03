import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { waitUntil } from '@vercel/functions';

import {
  loginUser,
  registerUser,
  currentUser,
  requireAuth,
  requireAdmin,
  requireWorker,
  requireCron,
  signupOpen,
  requestPasswordReset,
  resetPassword,
  findUserByIdentifier,
  setUsername,
  changePassword,
  beginTotpSetup,
  confirmTotpSetup,
  disableTotp,
  refreshSession,
  endSession,
  confirmAccount,
  resendConfirmation,
  startGuestSession,
  browserHasSignedIn,
} from './auth.js';
import { limit as rateLimit, forgive, consume as consumeLimit, clientAddress, addressHash } from './ratelimit.js';
import { GUEST_SAID, guestModeOn, guestModeChoice, guestModeFromEnv, setGuestMode, guestBoot, guestGate, guestRefusal, isGuest, sameGuestTurn, noteGuestTurn, forgetGuestTurn } from './guests.js';
import { verifyTurnstile, turnstileConfigured, TOKEN_MAX, ownHostnames } from './turnstile.js';
import { CHAT_LIMIT, PIN_LIMIT, unlimited } from './chatLimit.js';
import { publicUrlFor } from './util/net.js';
import { emailBackend, senderAddress } from './email.js';
import { summary as usageSummary, limitFor } from './usage.js';
import { getPrefs, setPrefs, setApiKey, addApiKey, removeApiKey, providerStatus, deploymentHasSharedModelKey, DEFAULT_PREFS, forgetAgreement } from './settings.js';
import { MODEL_GONE, isModelGoneError, settleAccountModel } from './modelRetirement.js';
import { stdioPlace } from './mcp/cloud.js';
import { forgetMcp } from './mcp/registry.js';
import { sharedModelKeysFor, forgetSharedModelRule } from './sharedModelKeys.js';
import { getStore, initStore, isServerless } from './store/index.js';
import { RUN_LEASE_STALE_MS } from './store/pg.js';
import { workerStatus, usesInProcessTools, handleIndexPayload } from './localTools.js';
import { publish, subscribe, poll, forget as forgetScreen } from './screenHub.js';
import { keyProviderMeta, CATALOG, googleFreeTier } from './providers/catalog.js';
import { intakeKey } from './keyIntake.js';
import { getRecommended, setRecommended, setProviderPick, PICK_PROVIDERS, NO_CREDIT_SIGNAL, followable, suggestable, suggestionFor, recommendedWithLabels } from './recommend.js';
import { suggestionNotice, markSuggestionSeen, recommendedVersion } from './suggestionNotice.js';
import { isOwner, permissionsOf, cleanPermissions, mayActOn, requirePermission, requireOwner, can } from './adminRoles.js';
import {
  browse,
  refreshLibrary,
  refreshIfStale,
  addModelById,
  resolve as resolveModelId,
  auditCatalog,
} from './models.js';
import { TOOLS, GUEST_TOOLS } from './tools/definitions.js';
import { executeTool } from './tools/execute.js';
import { runAgent } from './agent.js';
import {
  writeSkill,
  setSkillSharing,
  builtinSkillCards,
  addedSkillCards,
  discoverSkills,
  sharedSkill,
  addSharedSkill,
  restoreSkill,
  SHARE_BY_DEFAULT,
} from './skills.js';
import { readSkillUpload } from './skillUpload.js';
import { addSource, shelfCapacity } from './projects.js';
import {
  parseSchedule,
  fromFrequency,
  schedulePatch,
  runDueTasks,
  runDueTasksForUser,
  runTaskNow,
  validZone,
  sweep,
  UNATTENDED_POLICIES,
} from './scheduler.js';
import { runDueWorkflows } from './workflows.js';
import { resumeCutOffTurns } from './resume.js';
import { continueGroup, resumeGroupRounds } from './bots/continue.js';
import { abortHere, holdRun, settledAfterStop, watchLease } from './liveRuns.js';
import { redactSecrets } from './redact.js';
import { clientError, clientCode, fromTheDatabase, SERVER_TROUBLE, NO_KEY_SAID } from './util/clientError.js';
import { audit, networkOf, agentOf } from './audit.js';
import { LEGAL, agreement, agreedToCurrent } from './legal.js';
import { usageReport, deploymentFigures, keepSharedOpenRouterStatus } from './usageReport.js';
import { inspectKey } from './keyIntake.js';
import { openAiCompatibleIds, providerEntry } from './providers/registry.js';
import { mountAccountRoutes } from './routes/account.js';
import { mountFeedbackRoutes } from './routes/feedback.js';
import { mountThemeRoutes } from './routes/themes.js';
import { mountSceneAssets } from './sceneAssets.js';
import { checkDomain } from './domainCheck.js';
import { afterTurn, titleShown } from './themes.js';
import { freeTierReport, tavilyHint, clearKeyRefused, spentMark, clearSpent, GUEST_LIMITS, takeGuestMessage, guestAddressSpent, noteGuestRefusal, guestDay, noteSharedOpenRouterPaid } from './freeTier.js';
import { POOLED, isPooled, envKeyOf, keysFor, checkKey, markKey, paidKeyOf, setPaidKey, bumpKeysVersion, refreshLive, freeAmountOf, readsPlan } from './keyPool.js';
import { currentKeyId, encryptSecret, sha256 } from './crypto.js';
import { serviceKeyContext } from './secretContexts.js';
import { chainTurn, continueTurn } from './turnContinue.js';
import { refreshSecretPolicy, cutoverStatus, setRefuseV1 } from './secretsCutover.js';
import { firecrawlAccount } from './firecrawl.js';
import { securityHeaders, HSTS } from './securityHeaders.js';
import { insightsConfig } from './insights.js';
import { withTrace, newTraceId, annotate, log, mark, since } from './util/trace.js';
import {
} from './artifactStorage.js';
import {
  startPairing,
  collectPairing,
  claimPairing,
  listDevices,
  revokeDevice,
  setDeviceWorkspace,
  localPairingCode,
  startEnrolment,
  previewEnrolment,
  redeemEnrolment,
} from './devices.js';
import { pendingAnnouncement, decideAnnouncement, markAnnouncementShown } from './modelNews.js';
import {
  keepSheets,
  keepStepShot,
  LIMITS as ATTACHMENT_LIMITS,
  MAX_DIRECT_BYTES,
} from './attachments.js';
import { mountWorkspaceRoutes } from './routes/workspace.js';
import { mountMcpRoutes } from './routes/mcp.js';
import { mountChatRoutes } from './routes/chats.js';
import { mountFileRoutes } from './routes/files.js';
import { mountShareRoutes, mountPublicShare } from './routes/share.js';
import { mountChatShareRoutes, mountPublicChatShare } from './routes/chatShare.js';
import { mountYourDataRoutes } from './routes/yourData.js';
import { cloudBrowserState, cloudBrowserInput, closeCloudBrowser } from './cloudBrowser/index.js';
import { EFFORTS, DATA_POLICY_REFUSED as DATA_POLICY } from './providers/openaiCompatible.js';
import { mountWorkflowRoutes } from './routes/workflows.js';
import { mountAutomationRoutes } from './routes/automations.js';
import { mountBotRoutes } from './routes/bots.js';
import { acceptHook, HOOK_BODY_MAX } from './hooks.js';
import { acceptTelegram } from './telegramInbound.js';
import { acceptSepay } from './billing/sepay.js';
import { billingVisible, billingMode } from './billing/mode.js';
import { refreshRate } from './billing/fx.js';
import { billingTick } from './billing/daily.js';
import { mountBillingRoutes } from './routes/billing.js';
import { flushOutbox } from './outbox.js';
import { moveToObjectStorage, compactFileTables } from './blobs/move.js';
import { blobBackend, isStorageError } from './blobs/index.js';
import { mountConnectorRoutes } from './routes/connectors.js';
import { translateErrors, translateEvent, languageOf, translateMessage } from './i18n/index.js';
import { approximateLocation } from './whereabouts.js';
import { e2bConfigured } from './e2b.js';
import { forgetMachine } from './sandbox.js';
import { diskSummary } from './machineCare.js';
import { StorageFull } from './storageQuota.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Where the last cron heartbeat is recorded, and how recent it must be to count as running 24/7. */
const HEARTBEAT_KEY = 'cron:lastHeartbeat';
const HEARTBEAT_HEALTHY_MS = 20 * 60_000;

/**
 * A provider's failure, in words rather than in JSON.
 *
 * What reached the screen was the raw body — `{"error":{"message":"{\n
 * \"error\": {\n \"code\": 404, …` — nested two deep because Google's SDK puts
 * the response text inside the message of its own error object. Somewhere in
 * there was the one sentence that mattered: *this model is no longer available
 * to new users*. Everything else was punctuation.
 *
 * So the JSON is unwrapped as far as it goes and the innermost message is what
 * is shown, with the model named where the provider named it. A person reading
 * this should be able to tell in one line whether to change the model, top up
 * the account, or wait.
 */
/**
 * Turn a provider failure into something a person can act on — with any
 * credential taken out of it first.
 *
 * The redaction is not belt-and-braces. A provider client that is handed a
 * malformed key reports it by quoting the value back: `Headers.append: "Bearer
 * sk-or-v1-…" is an invalid header value`. That string is emitted to the browser
 * over SSE, stored as a step's error, and read back to the model by
 * `workflow_status` — so one bad key would put itself in the conversation, in
 * the database, and in the next prompt.
 *
 * `redactSecrets` already knew every shape that matters; it was only ever wired
 * to memory writes, which is the one place a secret was *expected* to appear.
 * This is the place it appears by accident, which is the worse one.
 */
/*
 * A failure that means "this model is not there any more" is `MODEL_GONE`, kept
 * in modelRetirement.js beside the code that moves an account off such a model,
 * so the words that rewrite the message and the words that switch the model
 * cannot drift apart. It now includes OpenRouter's "No endpoints found for
 * <model>", which reached the Workflows page raw.
 */
/**
 * The zone to read "six this morning" in: the account's own setting, else the
 * one the browser reported, else none (UTC). Never throws — it only decides
 * whether a refresh is due.
 */
async function zoneOf(req, prefs = null) {
  try {
    const own = (prefs || (await getPrefs(req.user.id)))?.timezone;
    if (own) return own;
  } catch {
    /* fall through to the browser's */
  }
  const asked = typeof req.query?.tz === 'string' ? req.query.tz.slice(0, 64) : '';
  return asked || null;
}

// A message out of as many layers of encoded JSON as the providers have nested, on one line and with nothing like a secret in it.
function unwrapped(text) {
  let message = redactSecrets(String(text)).text;
  for (let depth = 0; depth < 4; depth += 1) {
    const start = message.indexOf('{');
    if (start === -1) break;
    let parsed;
    try {
      parsed = JSON.parse(message.slice(start));
    } catch {
      break;
    }
    const inner = parsed?.error?.message || parsed?.error?.detail || parsed?.message || parsed?.error;
    if (typeof inner !== 'string' || inner === message) break;
    message = inner;
  }
  return message.replace(/\s+/g, ' ').trim();
}

// Refusals the same press would be told again — held for the hour, the day or for good, or about the message itself (Task 2c): the
// page is told which, and offers no Continue beside them. Every key resting is said by the usage line (UX-024).
const SAID_AGAIN = ['rate_limited', 'capped', 'declined', 'too_costly', 'shared_key', 'refused_unpaid', 'refused_card', 'refused_github', 'refused_terms'];

// What the page is told of a turn that failed: its words, and the code it acts on, where there is one.
export function failureEvent(err) {
  return { message: readableFailure(err), ...(SAID_AGAIN.includes(err?.code) ? { code: err.code } : {}) };
}

export function readableFailure(error) {
  // A store failure inside a turn reached the browser over the stream in the
  // database's own words (CODE-077); the caller has logged it.
  if (fromTheDatabase(error)) return SERVER_TROUBLE;
  // A model with no key, wherever in a turn it was met: never "No API key for {provider}" (Task 5c).
  if (error?.code === 'no_key') return NO_KEY_SAID;
  const said = unwrapped(error?.message || error || 'Something went wrong.');
  // A provider's own words, where the dispatcher kept them beside its sentence (providers/index.js `because`): looked at for the
  // two below and never shown, so taken only where one of them matches the words and says it in this app's sentence. A model
  // gone by its code alone (Runcrate's "Unknown model: '…'") keeps the dispatcher's sentence (the final review of 1.36.1,
  // I-2). One from elsewhere is all there is.
  const theirs = error?.cause?.message ? unwrapped(error.cause.message) : '';
  const message = theirs && (DATA_POLICY.test(theirs) || (MODEL_GONE.test(theirs) && isModelGoneError(error.cause))) ? theirs : said;

  /*
   * Strict provider privacy found nobody to serve the model. OpenRouter says
   * "No endpoints found matching your data policy", which reads as a fault
   * rather than as the setting doing exactly what it was asked.
   */
  if (DATA_POLICY.test(message)) {
    return 'No provider serving this model promises not to store or train on what you send, so the strict privacy setting kept it from running. Pick another model, or set Provider privacy back to Standard in Settings → Memory.';
  }

  // The one failure worth rewriting: a model that is gone reads as a mistake
  // the user made, and it is not — it is a catalogue entry that expired.
  if (MODEL_GONE.test(message)) {
    const model = /models\/([\w.-]+)/.exec(message)?.[1];
    /**
     * Aggregators announce a withdrawal in the body of the 404 rather than in
     * its status, and they do it chattily: "Thank you for participating in the
     * Stealth Ox Alpha testing period. This model was ZAI's GLM-5.3 Flash. Use
     * it now: https://openrouter.ai/z-ai/glm-5.3-flash". That arrived on screen
     * as a red box, verbatim, in English, in front of somebody who had done
     * nothing but press send — and it repeated on every attempt, because the
     * model is stored on the account and nothing about the message said so.
     *
     * The successor is worth keeping when the notice names one: it is the whole
     * of the useful content, and "pick another model" without it means reading a
     * list of four hundred.
     */
    const successor = /https?:\/\/openrouter\.ai\/(?:models\/)?([\w.\-/:]+)/i.exec(message)?.[1];
    /*
     * Two whole sentences rather than one assembled from parts, because these
     * are read by somebody who may not read English. `server/i18n` matches a
     * message against known shapes, and a shape is a literal with `{0}` holes in
     * it — a sentence built with `.join(' ')` matches nothing and arrives in
     * English. Both shapes below have an entry in `server/i18n/vi.js`.
     */
    const named = model ? `"${model}"` : 'The model this account uses';
    if (successor) {
      return `${named} is no longer available — whoever was serving it withdrew it, and nothing you did caused this. Its provider names "${successor}" as the replacement. Pick another model from the chip in the header.`;
    }
    return `${named} is no longer available — whoever was serving it withdrew it, and nothing you did caused this. Pick another model from the chip in the header.`;
  }

  return message;
}

// `public/` is also what Vercel serves straight from its CDN in a zero-config
// project, so on a deployment these static routes are only a local fallback.
const WEB_DIR = path.resolve(here, '../public');

// The codes the sign-in and sign-up pages act on (public/js/app.js), and the only ones those
// routes pass on: never a database's or a socket's own (clientCode, security review of 1.33.3).
const LOGIN_CODES = Object.freeze(['totp_required', 'email_unconfirmed', 'rate_limited']);
const REGISTER_CODES = Object.freeze(['email_unconfirmed', 'email_pending', 'rate_limited']);

// How a guest's turn ended when it had nothing of an answer, for which its one try is given back (1.36.0, Task 7): it
// failed, the key card was all there was, or a check refused it before any model was asked.
const TRY_GIVEN_BACK = new Set(['error', 'need_key', 'guest_free_only', 'quota_exceeded', 'no_model_picked']);
// Whether a stream event gave the person something: words, thoughts shown as they come, a step, a question or an approval.
const gaveSomething = (event, data) =>
  ((event === 'text' || event === 'thinking') && /\S/.test(String(data?.delta ?? ''))) ||
  ['tool_call', 'tool_result', 'question_required', 'approval_required'].includes(event);

// What the body parser refused, in words for a person (CODE-078). Translated in server/i18n/vi.js.
const BODY_REFUSED = {
  'entity.too.large': 'That is too large to send in one request.',
  'entity.parse.failed': 'That request could not be read.',
};

export function createApp() {
  const app = express();
  app.disable('x-powered-by');

  /**
   * Trust exactly one proxy, not the whole chain.
   *
   * `true` trusts every hop in `X-Forwarded-For`, and the leftmost entry of that
   * header is whatever the *client* put there — so `req.ip` became a value the
   * caller chose. That is harmless for logging and fatal for a rate limiter: a
   * new forged address per attempt is an unlimited number of attempts.
   *
   * One hop is the truth for both deployments this app has: Vercel's edge, or a
   * Cloudflare tunnel. With nothing in front, `req.ip` is the socket address and
   * this setting changes nothing.
   */
  app.set('trust proxy', 1);
  // Before the body parser, so the error it raises for an oversized body is
  // translated too — see server/i18n.
  app.use(translateErrors);
  /*
   * Requests from outside the app (spec C): mounted before the JSON parser, because each
   * is checked on its raw bytes — a webhook's signature, Telegram's secret header —
   * before anything reads the body. No session: the URL's id and the secret are the
   * proof. Answered at once; the work runs behind the answer (server/hooks.js,
   * server/telegramInbound.js).
   */
  const outside = (handler) => (req, res, next) =>
    Promise.resolve()
      .then(() => initStore())
      .then(() => refreshSecretPolicy())
      .then(() => handler(req, res))
      .catch(next);
  app.post(
    '/api/hooks/telegram/:secret',
    express.raw({ type: () => true, limit: '1mb' }),
    outside(async (req, res) => {
      const answer = await acceptTelegram({ secret: req.params.secret, raw: req.body, headers: req.headers, req });
      res.status(answer.status).json(answer.body);
    }),
  );
  // SePay's transfer webhook (billing, 2026-11-13). Unlike the hooks above it is NOT answered at once: its HMAC is its proof (over the exact
  // bytes, so it is read raw here, ahead of express.json), and the success body is written only after the transfer is in the database.
  app.post('/api/billing/sepay', express.raw({ type: () => true, limit: '256kb' }), outside(async (req, res) => {
    const answer = await acceptSepay({ raw: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), headers: req.headers });
    res.status(answer.status).json(answer.body);
  }));
  app.post(
    '/api/hooks/:routeId',
    express.raw({ type: () => true, limit: HOOK_BODY_MAX }),
    outside(async (req, res) => {
      const answer = await acceptHook({ routeId: req.params.routeId, raw: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), headers: req.headers, req });
      res.status(answer.status).json(answer.body);
    }),
  );

  // Attachments arrive as base64 inside the JSON body, and base64 costs a third
  // more than the bytes it carries. Six files at the 5MB-each limit is the worst
  // case this has to accept without a confusing 413.
  app.use(express.json({ limit: '48mb' }));

  /**
   * Baseline response headers — the list, and why each is there, live in
   * server/securityHeaders.js, which vercel.json mirrors for the static
   * frontend the CDN serves without passing through here.
   */
  // The page policy as it stands now, with the file store's address when there is one (Task 5).
  app.use((req, res, next) => {
    for (const [name, value] of Object.entries(securityHeaders())) res.setHeader(name, value);
    // Only over TLS: sending HSTS from a plain-HTTP LAN address would make the
    // phone that saw it refuse to reach the app at all.
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', HSTS);
    }
    next();
  });

  const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

  /**
   * The address this account uses the app at, read from the request and kept.
   *
   * A link a tool builds during a turn uses it directly (see `appOrigin`). A
   * scheduled task or a workflow has no request, so the last address the
   * account itself used is stored and read back there — per account, never
   * deployment-wide, because it comes from request headers and one account must
   * not be able to change the links another account's runs hand out. Written
   * only when it changes, so it costs one write per new address, not per turn.
   */
  const knownOrigin = new Map();
  function rememberOrigin(req) {
    const origin = publicUrlFor(req);
    const userId = req.user?.id;
    if (!origin || !userId || /\/\/(localhost|127\.|\[::1\])/.test(origin)) return origin;
    if (knownOrigin.get(userId) !== origin) {
      knownOrigin.set(userId, origin);
      getStore().setSetting(`origin:${userId}`, origin).catch(() => {});
    }
    return origin;
  }

  /**
   * Whether a turn is live in this conversation right now.
   *
   * Measured against the same staleness the lease itself uses, so a route that
   * refuses mid-run and the claim that decides who is running can never
   * disagree — they did, by 45 seconds, and in that window a chat could be
   * claimed by a new run while still refusing message edits.
   */
  const isRunning = (chat) =>
    !!chat?.run_lock_at && Date.now() - new Date(chat.run_lock_at).getTime() < RUN_LEASE_STALE_MS;

  /**
   * What a scheduled run may do without being asked — the list workflows use
   * too (scheduler.js). For a task anything else is ignored and the account
   * default wins, which is the safe direction to fail in.
   */
  const TASK_POLICIES = UNATTENDED_POLICIES;

  /** `req.body` is undefined in Express 5 when no JSON arrived — never assume it. */
  const body = (req) => req.body || {};

  /**
   * One id, in scope for everything this request goes on to do.
   *
   * An agent turn fans out through the loop, the provider adapters, the tool
   * executor, a queue the user's own machine reads, and back — and until this
   * there was nothing to join those records on. Held in `AsyncLocalStorage` so
   * no function underneath has to accept it as a parameter; threading it through
   * forty signatures is how this kind of thing gets half done and abandoned.
   *
   * A caller's own `x-request-id` is honoured so a browser can correlate its
   * side too, but never trusted verbatim: it lands in log lines, and a header is
   * whatever the caller typed.
   */
  app.use((req, res, next) => {
    const supplied = String(req.headers['x-request-id'] || '').replace(/[^\w-]/g, '').slice(0, 64);
    const requestId = supplied || newTraceId();
    res.setHeader('X-Request-Id', requestId);
    withTrace({ requestId, method: req.method, path: req.path }, () => next());
  });

  // Every request waits for the schema to be ready. On Vercel each invocation
  // may be a cold one, so this cannot happen once at startup.
  app.use(wrap(async (req, res, next) => {
    await initStore();
    // Whether v1-sealed credentials are still opened — the deployment's own word, kept in
    // its database (secretsCutover.js); read again at most every ten minutes.
    await refreshSecretPolicy();
    next();
  }));

  /** The subset of a user row the browser is allowed to see. */
  const publicUser = (user) => ({
    id: user.id,
    email: user.email,
    username: user.username ?? null,
    name: user.name,
    role: user.role,
    isOwner: isOwner(user),
    // What Settings → Administration may draw. The routes check it again for themselves.
    permissions: permissionsOf(user),
    emailVerified: !!user.email_verified_at,
    twoFactor: !!user.totp_enabled_at,
    recoveryCodesLeft: Array.isArray(user.recovery_codes) ? user.recovery_codes.length : 0,
    // Whether billing is shown to this account at all (preview: administrators only). The server decides; the browser is told.
    billing: { visible: billingVisible(user) },
  });

  // ── session ─────────────────────────────────────────────────────────
  app.get(
    '/api/session',
    wrap(async (req, res) => {
      const store = getStore();
      const user = await currentUser(req).catch(() => null);
      res.json({
        authed: !!user,
        user: user ? publicUser(user) : null,
        // Drives whether the gate offers "create the first account".
        needsSetup: (await store.countUsers()) === 0,
        signupOpen: signupOpen(),
        emailBackend: emailBackend(),
        // Page views and page speed, on Vercel only — see server/insights.js.
        insights: insightsConfig(),
        // The versions the sign-up tick agrees to, sent back with it — server/legal.js.
        legal: LEGAL,
        // Whether a visitor may try Ephapse without an account, the public site key of the check that it is a person,
        // and the limits (guests.js, 1.36.0 Task 7). Never the secret.
        guest: await guestBoot(user, { address: isGuest(user) ? addressHash(req) : null, returning: browserHasSignedIn(req) }),
      });
    }),
  );

  // A guest who signs up or signs in from its own browser (1.36.0, Task 7): the guest session still in the request's
  // cookie is read before the account's session replaces it in the answer, and its conversations move into the account
  // in one store operation that deletes the guest row (store `adoptGuest`). Only the browser that holds both may do it:
  // the guest by its signed cookie, the account by its password or its code. The shared-key rule forgets both at once,
  // so the account's next turn is decided as the account's (sharedModelKeys.js). Only what fits under the account's
  // limits is carried (chatLimit.js; owner, 2026-12-01): a sign-in never deletes an account's own conversations, and the
  // answer says how many came over and how many did not.
  const guestBehind = async (req) => {
    const held = await currentUser(req).catch(() => null);
    return isGuest(held) ? held : null;
  };
  async function carryGuestOver(guest, account) {
    if (!guest || !account?.id || isGuest(account) || guest.id === account.id) return null;
    try {
      const store = getStore();
      const limitless = unlimited(account);
      const { chats, held, adopted } = await store.adoptGuest(guest.id, account.id, { keep: limitless ? null : CHAT_LIMIT, pins: limitless ? null : PIN_LIMIT });
      forgetSharedModelRule(guest.id);
      forgetSharedModelRule(account.id);
      if (!adopted) return null;
      return { chats, notCarried: Math.max(0, held - chats) };
    } catch (err) {
      log.error('a guest\'s conversations could not be carried over', err);
      return null;
    }
  }

  /**
   * One ceiling per account, however it is named (SEC-058): its email or its
   * username, padded or not. A name no account has is a bucket of its own, as
   * before. Looked up on every attempt alike, so the lookup tells nobody who exists.
   *
   * @param {unknown} identifier
   */
  const accountKey = async (identifier) => {
    const named = String(identifier ?? '').trim().toLowerCase();
    if (!named) return '';
    const account = await findUserByIdentifier(named).catch(() => null);
    return account ? `user:${account.id}` : named;
  };

  // What signing in and signing up count their password checks and codes in (1.33.3): the same
  // buckets /api/login and /api/register/resend fill, keyed by the account as above.
  const meterFor = (req) => async (action) => consumeLimit(req, action, await accountKey(req.body?.email));

  // Throttled three ways at once (ratelimit.js `LIMITS.login`): the caller's address,
  // that address on this account, and the account from everywhere at a looser ceiling
  // — so a stranger's guesses lock out only the stranger's address, and a botnet spread
  // across addresses still hits the per-account ceiling.
  app.post(
    '/api/login',
    rateLimit('login', (req) => accountKey(req.body?.email)),
    wrap(async (req, res) => {
      try {
        const guest = await guestBehind(req);
        const user = await loginUser(body(req), req, res, { meter: meterFor(req) });
        if (!user) {
          /*
           * Written to the account that was tried, when there is one, so its
           * owner can see somebody guessing. The answer is the same either way
           * — the record is server-side and invisible to whoever is guessing.
           */
          // Not awaited: an extra insert only for accounts that exist would make
          // the refusal measurably slower for them — an enumeration oracle.
          waitUntil(
            findUserByIdentifier(req.body?.email)
              .then((tried) => tried && audit(req, tried.id, 'sign_in_failed'))
              .catch(() => {}),
          );
          return res.status(401).json({ error: 'Wrong email/username or password.' });
        }
        // A correct sign-in clears the tally, so a forgetful morning does not
        // cost somebody their afternoon.
        await forgive(req, 'login', await accountKey(req.body?.email));
        await audit(req, user.id, 'sign_in');
        const carriedOver = await carryGuestOver(guest, user);
        res.json({ user: publicUser(user), ...(carriedOver ? { carriedOver } : {}) });
      } catch (err) {
        // Only the codes the page acts on (clientCode): a database's own ("57P01", "ECONNREFUSED") said
        // what the server runs on (security review of 1.33.3). `sent`: whether a new code went out, or
        // the resend limit held it back (1.33.3 review).
        const code = clientCode(err, LOGIN_CODES);
        res.status(err.status || 400).json({ error: clientError(err), code, ...(code === 'email_unconfirmed' ? { email: err.email, sent: err.sent !== false } : {}) });
      }
    }),
  );

  // ── password reset ──────────────────────────────────────────────────
  app.post(
    '/api/password/forgot',
    rateLimit('forgot', (req) => accountKey(req.body?.email)),
    wrap(async (req, res) => {
      // Always the same answer, so this cannot be used to discover who has an
      // account here.
      await requestPasswordReset(req.body?.email, req);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/password/reset',
    rateLimit('reset', (req) => accountKey(req.body?.email)),
    wrap(async (req, res) => {
      try {
        const user = await resetPassword({
          token: req.body?.token,
          code: req.body?.code,
          email: req.body?.email,
          password: req.body?.password,
        });
        if (user?.id) await audit(req, user.id, 'password_reset');
        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  // ── daily model-library refresh ─────────────────────────────────────
  // Called by Vercel Cron, not a browser, so it authenticates with a secret.
  // It runs around 06:00 Vietnam time (a Hobby cron fires somewhere within its hour), so it is also when the day's USD to VND rate
  // is read: the cron that already exists, not a second one. The two never hold each other up: a library that cannot
  // be read is still an error, as before, but only after the rate has had its turn. And the shared OpenRouter key's status, which
  // all guests' daily share follows (usageReport.js `keepSharedOpenRouterStatus`, never throws): read here, beside the rest, and
  // never on a person's page load, which may wait for the lists (`refreshIfStale`) but not for this.
  app.get(
    '/api/cron/refresh-models',
    requireCron,
    wrap(async (req, res) => {
      const [library, rate] = await Promise.allSettled([refreshLibrary(), billingMode() === 'off' ? null : refreshRate(), keepSharedOpenRouterStatus()]);
      if (library.status === 'rejected') throw library.reason;
      const read = rate.status === 'fulfilled' ? rate.value : null;
      const off = billingMode() === 'off';
      // `cause`, not `error`: a log field for the owner, never a message a person is shown (scripts/server-messages.js).
      if (!off && !read) log.warn('billing: the rate of the day could not be read', { cause: rate.status === 'rejected' ? String(rate.reason?.message || rate.reason).slice(0, 160) : 'no source answered' });
      // "skipped" (billing is off, nothing was asked) is not "null" (every source was down).
      res.json({ ...library.value, rate: off ? { skipped: 'off' } : read ? { rate: read.rate, source: read.source, at: read.at } : null });
    }),
  );

  // Scheduled work, for a deployment with no long-lived process to hold a
  // timer. A local run polls for itself; see server/scheduler.js.
  app.get(
    '/api/cron/run-tasks',
    requireCron,
    wrap(async (req, res) => {
      /**
       * `?background=1` answers at once and keeps working.
       *
       * Vercel's own cron may only fire once a day on the free plan, so the
       * frequent heartbeat comes from outside — a free pinger such as
       * cron-job.org, every few minutes. Those give up on a request after about
       * thirty seconds, and this one can take four minutes. `waitUntil` holds
       * the function open until the work is done, under the same 300s ceiling,
       * so the pinger gets its answer and the run is not cut off with it.
       * The claims below are atomic, so an overlapping ping cannot run a task twice.
       */
      if (req.query?.background) {
        waitUntil(runHeartbeat().catch((err) => log.error('background heartbeat failed', err)));
        return res.status(202).json({ accepted: true });
      }
      res.json(await runHeartbeat());
    }),
  );

  /** Everything a heartbeat does: sweep, then due tasks, then due workflows, and last the files still to move. */
  async function runHeartbeat() {
    // Also the deployment's only chance to take the bins out: the local
    // scheduler sweeps on its minute tick, and a deployment has no minute
    // tick. Without this, four tables grow without bound.
    // The 300s ceiling is for the whole invocation, not per phase. Sweeping
    // and then running up to five full agent turns can spend most of it, so
    // what workflows get is what is *left* — handing them a fresh budget is
    // how the function gets killed with a run in mid-step, which is the exact
    // failure workflows exist to avoid.
    const started = Date.now();
    const remaining = () => Math.max(0, 240_000 - (Date.now() - started));

    // When the cloud was last nudged — what the Scheduled and Workflows shelves
    // read to say whether work will run with every browser closed.
    await getStore().setSetting(HEARTBEAT_KEY, new Date(started).toISOString()).catch(() => {});
    await sweep().catch(() => {});
    // Billing's day: orders closed, plans brought up to date, reminders, and once a Vietnamese day the rest (billing/daily.js).
    // Never allowed to stop the tasks below.
    const billing = await billingTick().catch((err) => {
      log.warn('billing tick failed', { error: String(err?.message || err).slice(0, 160) });
      return null;
    });
    // Tasks get a budget too. Without one they ran until the invocation was
    // killed, which both left a task marked mid-run and guaranteed workflows
    // inherited nothing — the very thing `remaining()` was written to prevent.
    // Two thirds to tasks, so a long queue cannot starve the workflows below.
    // One end for every run this invocation starts — the function's, less a margin to store the last step.
    const endsAt = started + 270_000;
    const ran = await runDueTasks({ budgetMs: Math.floor(remaining() * 0.66), endsAt });

    // Workflows share this heartbeat rather than adding a second cron: the
    // free tier allows one a day, and spending it twice is not an option. A
    // run that does not finish is resumed by the next nudge, not restarted.
    const workflows = await runDueWorkflows({ budgetMs: remaining() }).catch((err) => ({
      started: [],
      advanced: [],
      error: clientError(err).slice(0, 200),
    }));
    // Conversations whose turn the 300s limit cut off, finished with nobody
    // watching — see server/resume.js.
    const resumed = await resumeCutOffTurns({ budgetMs: remaining(), endsAt }).catch(() => []);
    // Group rounds a killed invocation left, or whose next segment was never asked
    // for (server/bots/continue.js) — after the turns above, with what time is left.
    const groups = await resumeGroupRounds({ budgetMs: remaining() }).catch(() => []);
    // What is waiting to go out — a Telegram reply that failed a moment ago (spec C.3).
    const outbox = await flushOutbox({ limit: 40 }).catch(() => null);
    // Files still held in the database go to object storage, 200 MB or two minutes a heartbeat at
    // most, and last, so tasks and workflows keep their time (plan 2026-11-20-r2-file-storage, Task 3).
    // Once none is left, the file tables give their room back, once (server/blobs/move.js), and only
    // with half a minute still in hand: it has no budget of its own (review M-3).
    const moved = await moveToObjectStorage({ budgetBytes: 200_000_000, budgetMs: Math.min(120_000, remaining()) }).catch((err) => {
      log.warn('moving files failed', { error: String(err?.message || err).slice(0, 160) });
      return null;
    });
    if (moved?.left === 0 && remaining() > 30_000) await compactFileTables().catch(() => {});
    return { ran, workflows, resumed, groups, outbox, billing, moved };
  }

  /**
   * The next segment of a group's round, asked for by the segment before it as that
   * one ran short of time (server/bots/continue.js). The deployment's own secret, as
   * the heartbeat's; answered at once, the segment held open by `waitUntil`.
   */
  // The next part of a conversation's turn, asked for by the part before it (turnContinue.js).
  app.post(
    '/api/internal/turns/continue',
    requireCron,
    wrap(async (req, res) => {
      const userId = String(req.body?.userId || '');
      const chatId = String(req.body?.chatId || '');
      const runId = String(req.body?.runId || '');
      const afterSeq = Number(req.body?.afterSeq);
      if (!/^[\w-]{1,80}$/.test(userId) || !/^[\w-]{1,80}$/.test(chatId) || !/^[0-9a-f-]{36}$/i.test(runId) || !Number.isFinite(afterSeq)) {
        return res.status(400).json({ error: 'userId, chatId, runId and afterSeq are needed.' });
      }
      waitUntil(continueTurn({ userId, chatId, runId, afterSeq }).catch((err) => log.error('carrying a turn on failed', err, { chatId })));
      res.status(202).json({ accepted: true });
    }),
  );

  app.post(
    '/api/internal/bot-rounds/continue',
    requireCron,
    wrap(async (req, res) => {
      const userId = String(req.body?.userId || '');
      const groupId = String(req.body?.groupId || '');
      if (!/^[\w-]{1,80}$/.test(userId) || !/^[\w-]{1,80}$/.test(groupId)) return res.status(400).json({ error: 'userId and groupId are needed.' });
      waitUntil(continueGroup({ userId, groupId }).catch((err) => log.error('a group segment failed', err, { groupId })));
      res.status(202).json({ accepted: true });
    }),
  );

  app.post(
    '/api/register',
    rateLimit('register'),
    wrap(async (req, res) => {
      try {
        const guest = await guestBehind(req);
        // An address waiting for its code answers like a sign-in (1.33.3), so it is counted like
        // one: the password in the sign-in buckets, a fresh code in the resend buckets.
        const { user, confirm } = await registerUser(body(req), req, res, { meter: meterFor(req) });
        // What the person ticked — the privacy notice, and since 2026-10-26 the
        // terms and the usage policy — by version, in their security record
        // (LAW-001): consent has to be shown, not assumed. The form insists on
        // the tick; an API client that sends none simply has none recorded, and
        // is asked by the banner once it signs in (`/api/consent`).
        const agreed = agreement(body(req));
        if (Object.keys(agreed).length) await audit(req, user.id, 'consent_given', agreed);
        // What is chosen for an account waits for its agreement (settings.js providerStatus): read afresh from here.
        forgetAgreement(user.id);
        // Waiting for its email to be confirmed: no session yet, and the page asks for the code. A guest behind it keeps
        // its session, and its conversations come over when the code is given (/api/register/confirm).
        if (confirm) return res.status(202).json({ confirm: true, email: user.email, emailBackend: emailBackend() });
        const carriedOver = await carryGuestOver(guest, user);
        res.status(201).json({ user: publicUser(user), emailBackend: emailBackend(), ...(carriedOver ? { carriedOver } : {}) });
      } catch (err) {
        // A closed deployment is a 403, not a bad request — the client can tell
        // "you may not" from "you got that wrong" and say something useful.
        // Only the codes the page acts on are passed on, never a database's own.
        const code = clientCode(err, REGISTER_CODES);
        // A wrong password for an address waiting for its code is a guess at that account,
        // written to its record as /api/login writes one, and not awaited for the same reason.
        if (code === 'email_pending' && err.accountId) waitUntil(audit(req, err.accountId, 'sign_in_failed').catch(() => {}));
        if (err.retryAfterSec) res.set('Retry-After', String(err.retryAfterSec));
        res.status(err.status || 400).json({ error: clientError(err), code, ...(code === 'email_unconfirmed' ? { email: err.email, sent: err.sent !== false } : {}) });
      }
    }),
  );

  /*
   * A new account's email, confirmed by the code typed or the link opened (owner,
   * 2026-11-09). Limited per address and per account like a sign-in: six digits for
   * half an hour, so a script gets a few dozen of a million guesses.
   */
  app.post(
    '/api/register/confirm',
    rateLimit('confirm', (req) => (req.body?.token ? '' : accountKey(req.body?.email))),
    wrap(async (req, res) => {
      try {
        const guest = await guestBehind(req);
        const user = await confirmAccount({ email: req.body?.email, code: req.body?.code, token: req.body?.token }, req, res);
        await audit(req, user.id, 'email_confirmed');
        const carriedOver = await carryGuestOver(guest, user);
        res.json({ user: publicUser(user), ...(carriedOver ? { carriedOver } : {}) });
      } catch (err) {
        res.status(err.status || 400).json({ error: clientError(err) });
      }
    }),
  );

  // Another code, said the same whether or not the address waits for one.
  app.post(
    '/api/register/resend',
    rateLimit('confirm-send', (req) => accountKey(req.body?.email)),
    wrap(async (req, res) => {
      await resendConfirmation(req.body?.email, req);
      res.json({ ok: true });
    }),
  );

  // A guest session (1.36.0, Task 7): trying Ephapse without an account, once the check that the visitor is a person
  // passes on this server (turnstile.js). Unauthenticated, so rate-limited by a keyed hash of the address. A visitor who
  // already holds a session gets that one back, never a second row: an account its own, a guest its guest. Refused with
  // 403 `guest_off` while guest mode is off, 400 `turnstile_failed` for a token that does not pass (nothing is made), and
  // 429 `guest_ip_cap` from an address that has used its day. What the page shows the visitor agreeing to (the line
  // above the first message, Task 8) is kept with the guest, as a sign-up keeps it.
  app.post(
    '/api/guest',
    rateLimit('guest'),
    wrap(async (req, res) => {
      const held = await currentUser(req).catch(() => null);
      if (held?.suspended_at) return res.status(403).json({ error: 'This account has been suspended.' });
      if (held && !isGuest(held)) return res.json({ user: { id: held.id, role: held.role } });
      if (!(await guestModeOn())) return res.status(403).json(GUEST_SAID.off);
      if (held) return res.json({ user: { id: held.id, role: 'guest' } });
      // Only a newcomer (owner, 2026-12-01): a browser that has signed in here, and was remembered, signs in again.
      if (browserHasSignedIn(req)) return res.status(403).json(GUEST_SAID.returning);
      const token = body(req).token;
      if (typeof token !== 'string' || !token.trim() || token.length > TOKEN_MAX) {
        await noteGuestRefusal('turnstile');
        return res.status(400).json(GUEST_SAID.turnstile);
      }
      if (await guestAddressSpent(addressHash(req))) {
        await noteGuestRefusal('cap');
        return res.status(429).json(GUEST_SAID.ipCap);
      }
      // Solved on this deployment's own page, for the guest's first message (Task 8's widget sets the action "guest").
      const checked = await verifyTurnstile(token, { remoteip: clientAddress(req), hostnames: ownHostnames(req), action: 'guest' });
      if (!checked.ok) {
        // Why, for the log: never the token, nor the secret.
        log.info('a guest was refused by the check that it is a person', { reason: checked.reason });
        await noteGuestRefusal('turnstile');
        return res.status(400).json(GUEST_SAID.turnstile);
      }
      // A store that fails after the check passed is the server's trouble, said in words, not a bare 500 (review M7).
      let guest;
      try {
        guest = await startGuestSession(req, res);
      } catch (err) {
        if (err?.missingSetting) throw err;
        res.removeHeader('Set-Cookie');
        return res.status(503).json({ error: clientError(err), code: 'guest_unavailable' });
      }
      const agreed = agreement(body(req));
      if (Object.keys(agreed).length) await audit(req, guest.id, 'consent_given', agreed);
      forgetAgreement(guest.id);
      res.status(201).json({ user: { id: guest.id, role: 'guest' } });
    }),
  );

  app.post(
    '/api/logout',
    wrap(async (req, res) => {
      // Drop the stored frame on the way out. It is a photograph of the person's
      // actual desktop, and leaving it in the database for the next sign-in to
      // find is not something anybody asked for.
      const user = await currentUser(req).catch(() => null);
      if (user) {
        forgetScreen(user.id);
        await getStore().clearScreen(user.id).catch(() => {});
      }
      // The sign-in's row goes with the cookie, so a copy of the cookie taken
      // before signing out does not sign anybody back in (2026-10-31).
      await endSession(req, res);
      res.json({ ok: true });
    }),
  );

  // ── worker relay (bearer token identifies whose computer is calling) ─
  const workerApi = express.Router();
  workerApi.use(requireWorker);

  workerApi.post(
    '/heartbeat',
    wrap(async (req, res) => {
      const { workerId, info } = req.body || {};
      const store = getStore();

      // A paired machine is identified by its device row, so the id it reports
      // is ignored in favour of the one its token proves. Only a legacy worker,
      // paired before devices existed, still names itself.
      const id = req.workerDevice?.id || workerId;
      if (!id) return res.status(400).json({ error: 'workerId is required' });

      await store.heartbeat(req.workerUser.id, id, info || {});
      await store.touchDevice(req.workerUser.id, req.workerDevice?.id, info || {});

      // The reply is how a setting made in the app reaches the machine. There is
      // no inbound connection to push it down, and there does not need to be:
      // the worker is already asking every fifteen seconds.
      const device = req.workerDevice?.id
        ? await store.getDevice(req.workerUser.id, req.workerDevice.id)
        : null;

      res.json({
        ok: true,
        account: req.workerUser.email,
        device: req.workerDevice?.name || null,
        /**
         * Which row this token belongs to.
         *
         * The worker cannot know: it only learns an id during pairing, and a
         * machine that starts with a token already saved skips pairing entirely
         * and keeps the random placeholder it generated at boot. That
         * placeholder was then what it told the browser it was — an id matching
         * no device on the account, so "work on the computer I am sitting at"
         * matched nothing and quietly did nothing at all.
         */
        deviceId: req.workerDevice?.id || null,
        config: { workspace: device?.workspace ?? null },
      });
    }),
  );

  /**
   * Long-poll so the worker reacts in well under a second without hammering the
   * database. Jobs are claimed for this worker's owner only, and — once an
   * account can hold several computers — only those addressed to this one or to
   * no one in particular.
   *
   * **How long to hold depends on whether anybody is waiting.**
   *
   * Holding a request open for 25 seconds is free on a machine you own, and it
   * is the reason a tool call feels instant. On a serverless deployment it is 25
   * seconds of billed execution — and a worker left running overnight repeats it
   * roughly 3,400 hours a month, which is not a rounding error against a free
   * tier, it is the whole allowance spent on an idle laptop.
   *
   * So an account with recent work gets the full hold, because somebody is
   * sitting there watching. An idle account is answered immediately with a
   * `sleepMs` the worker honours, and the function stops running in between.
   *
   * The cost is stated plainly rather than hidden: the *first* tool call after a
   * quiet spell can wait up to `sleepMs` extra. Every call after it is at full
   * speed, since by then the account counts as busy. Set WORKER_IDLE_SLEEP_MS=0
   * to switch the behaviour off entirely.
   *
   * **And when nobody is there at all, it asks rarely** (owner, 2026-10-19).
   * Every four seconds was still 21,600 calls a day — each three queries — from
   * a laptop nobody was using: it kept a free Neon database awake until its
   * compute hours ran out, and was most of a free host's million invocations.
   * With no work for ten minutes and nobody with the app open, the worker is
   * told it is away: it asks every 30 seconds, and this poll refreshes its
   * "online" mark so it can stop heartbeating every fifteen. Opening the app
   * (`/devices/status`, which a visible tab polls) brings it back to 5s, so the
   * wait is usually over by the time a message has been typed. On a local
   * server both are off: holding a connection there costs nothing.
   */
  const ACTIVE_WINDOW_MS = 2 * 60 * 1000;
  const PRESENT_WINDOW_MS = 10 * 60 * 1000;
  const sleepSetting = (name, deployed) => Math.max(0, Number(process.env[name] ?? (isServerless() ? deployed : 0)) || 0);
  const IDLE_SLEEP_MS = sleepSetting('WORKER_IDLE_SLEEP_MS', 5000);
  const AWAY_SLEEP_MS = sleepSetting('WORKER_AWAY_SLEEP_MS', 30_000);

  workerApi.get(
    '/jobs',
    wrap(async (req, res) => {
      const store = getStore();
      const deviceId = req.workerDevice?.id || null;

      if (IDLE_SLEEP_MS > 0) {
        const { jobAt, seenAt } = await store
          .workerActivity(req.workerUser.id)
          .catch(() => ({ jobAt: null, seenAt: null }));
        const since = (when) => (when ? Date.now() - when.getTime() : Infinity);
        if (since(jobAt) >= ACTIVE_WINDOW_MS) {
          // One claim before sleeping, so a job queued in the gap is not made to
          // wait for the sleep it just missed.
          const job = await store.claimJob(req.workerUser.id, deviceId);
          if (job) return res.json({ job });
          // Away only for a paired machine, whose poll can stand in for its
          // heartbeat; a legacy one keeps heartbeating and is never told it may stop.
          const away =
            AWAY_SLEEP_MS > 0 && !!deviceId && since(jobAt) >= PRESENT_WINDOW_MS && since(seenAt) >= PRESENT_WINDOW_MS;
          if (away) {
            await store.touchWorker(req.workerUser.id, deviceId).catch(() => {});
            return res.json({ job: null, sleepMs: AWAY_SLEEP_MS, away: true });
          }
          return res.json({ job: null, sleepMs: IDLE_SLEEP_MS });
        }
      }

      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline && !req.socket.destroyed) {
        const job = await store.claimJob(req.workerUser.id, deviceId);
        if (job) return res.json({ job });
        await new Promise((r) => setTimeout(r, 600));
      }
      res.json({ job: null });
    }),
  );

  // A frame from the account's browser sandbox or desktop mirror. The reply
  // tells the worker whether anyone actually has the panel open, so an
  // unwatched machine stops burning bandwidth on nobody.
  workerApi.post(
    '/screen',
    wrap(async (req, res) => {
      const { frame, ...meta } = req.body || {};
      const { watching } = await publish(req.workerUser.id, frame, meta);
      res.json({ ok: true, watching });
    }),
  );

  // Chunked documents from the machine, on their way to being embedded. The
  // token says whose files these are, and that is the only account they can ever
  // be stored under or searched from.
  workerApi.post(
    '/index',
    wrap(async (req, res) => {
      try {
        res.json(await handleIndexPayload(req.workerUser.id, req.body || {}));
      } catch (err) {
        // The worker turns this into the tool's error text, so it has to say
        // something a person can act on — "add an OpenAI key", not "HTTP 500".
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  workerApi.post(
    '/jobs/:id/result',
    wrap(async (req, res) => {
      const { output, error, shot, sheets } = req.body || {};
      await getStore().completeJob(req.workerUser.id, req.params.id, {
        // A job the server already closed — cancelled, or timed out and
        // answered — keeps that record. A late result arriving after the stop
        // would otherwise rewrite `cancelled` into `done`.
        onlyIfOpen: true,
        status: error ? 'error' : 'done',
        // The picture is stored as an attachment and referenced by id — never
        // written into this row. A browsing session is dozens of these, and
        // inlining them would put megabytes of base64 into the transcript that
        // gets read back on every reload.
        result: error
          ? { error }
          : {
              output,
              ...(Array.isArray(sheets) && sheets.length
                ? { pictures: await keepSheets(req.workerUser.id, sheets, { chatId: (await getStore().getJob(req.workerUser.id, req.params.id).catch(() => null))?.chat_id || null }) }
                : {}),
              ...(shot
                ? {
                    shot: await keepStepShot(req.workerUser.id, shot, {
                      // Kept with the job's conversation, so it goes when that does.
                      chatId: (await getStore().getJob(req.workerUser.id, req.params.id).catch(() => null))?.chat_id || null,
                    }),
                  }
                : {}),
            },
      });
      res.json({ ok: true });
    }),
  );

  /**
   * A running job asks whether it has been called off (AUTO-009).
   *
   * There is no way to push to a worker — every connection is one it opened —
   * so while a job runs it asks here every few seconds, and stops if the answer
   * is no longer `running`. Scoped to the worker's own account: a job id from
   * somebody else's queue answers 404, the same as one that never existed, so
   * this cannot be used to learn whether another account's job is live.
   */
  workerApi.get(
    '/jobs/:id',
    wrap(async (req, res) => {
      const job = await getStore().getJob(req.workerUser.id, req.params.id);
      if (!job) return res.status(404).json({ error: 'No such job.' });
      return res.json({ status: job.status });
    }),
  );

  app.use('/api/worker', workerApi);

  // ── pairing a computer ──────────────────────────────────────────────
  //
  // These two are deliberately unauthenticated, because a computer that has
  // never been paired has nothing to authenticate with. They are also the only
  // unauthenticated endpoints that write anything, so be precise about what they
  // can do: ask to be adopted, and ask whether anyone has adopted them. Neither
  // names an account, reads anything, or has any effect until somebody who *is*
  // signed in types the code into the app.
  app.post(
    '/api/pair/start',
    rateLimit('pair'),
    wrap(async (req, res) => {
      const { id, code, expiresInSec } = await startPairing({
        deviceName: req.body?.name,
        info: req.body?.info,
      });
      res.status(201).json({ id, code, expiresInSec });
    }),
  );

  app.get(
    '/api/pair/poll',
    rateLimit('pair'),
    wrap(async (req, res) => {
      const outcome = await collectPairing(req.query.id);
      // The token is in here exactly once, on the one poll that follows the
      // claim. After that the pairing row is gone and this answers 'unknown'.
      res.json(outcome);
    }),
  );

  /**
   * Redeem a setup link. Unauthenticated because the token *is* the credential —
   * the same reasoning as the two routes above, and the same rate limit.
   *
   * Two phases through one endpoint, and the split is the security design rather
   * than an API convenience. Without `confirm` it answers "this token belongs to
   * someone@example.com" and spends nothing, so the installer can put that name
   * in front of a human before anything happens. An enrolment token travels
   * *toward* a machine, which means it can be handed to somebody who was told it
   * does something else — and the only defence against that is making sure the
   * person at the keyboard is told exactly whose account is about to be given
   * the run of their computer. Answering "no" must not cost them the token.
   */
  app.post(
    '/api/pair/enrol',
    rateLimit('pair'),
    wrap(async (req, res) => {
      const { token, confirm, name, info } = req.body || {};
      try {
        if (!confirm) return res.json(await previewEnrolment(token));

        const { device, token: deviceToken } = await redeemEnrolment(token, { name, info });
        res.status(201).json({ token: deviceToken, deviceId: device.id, name: device.name });
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  // A share link: the one read that needs no session — the token is the key.
  mountPublicShare(app, { wrap });
  // A shared conversation, and the gate that lets its visitor see its files.
  mountPublicChatShare(app, { wrap });

  // ── everything below requires a session ─────────────────────────────
  const api = express.Router();
  api.use(requireAuth);
  // A guest reaches only what it may (guests.js `guestGate`): everything else, a route added later included, answers
  // 403 with a sentence that offers signing up. Accounts pass untouched.
  api.use(guestGate({ addressOf: (req) => addressHash(req) }));

  api.get(
    '/bootstrap',
    wrap(async (req, res) => {
      const store = getStore();
      // A model that has gone since the last visit is replaced by Auto before the
      // chip is drawn, and `prefs.modelNotice` says so once — see modelRetirement.js.
      const prefs = await settleAccountModel(req.user.id, await getPrefs(req.user.id));
      // A sponsor's title with no money behind it is not drawn, even before the next sync clears it.
      if (prefs.equippedTitle) prefs.equippedTitle = await titleShown(req.user.id, prefs.equippedTitle);

      /**
       * Remember which clock this person keeps.
       *
       * `schedule_task` and `workflow_write` run inside an agent turn, where
       * there is no request carrying a zone, so they fell back to the server's —
       * UTC on a deployment, and seven hours wrong for anyone in Vietnam.
       * Written only when it has actually changed, so the common case is a read.
       */
      const zone = validZone(req.query?.tz) ? String(req.query.tz) : null;
      if (zone && zone !== prefs.timezone) {
        prefs.timezone = zone;
        await setPrefs(req.user.id, { timezone: zone }).catch(() => {});
      }

      const [providers, worker, usage, library, consented] = await Promise.all([
        providerStatus(req.user.id),
        workerStatus(req.user, prefs),
        usageSummary(req.user.id),
        store.modelLibraryStatus(),
        store.latestConsent(req.user.id),
      ]);
      const recommended = await recommendedWithLabels(providers).catch(() => ({ free: null, freeSecond: null, freeThird: null, paid: null }));
      const suggestion = await suggestionFor(providers).catch(() => null);
      const chose = !!((await store.getUserSetting(req.user.id, 'prefs').catch(() => null)) || {}).defaultModel;
      // Whether this account may ride the deployment's model keys (sharedModelKeys.js), not whether the deployment has
      // them: the guide's "what happens without a key" and the notice below read it. The kept answer, the one
      // `providerStatus` gave `providers` above, so no field of this payload says otherwise (review Minor 2).
      const sharedModelKeys = await sharedModelKeysFor(req.user.id);
      res.json({
        user: publicUser(req.user),
        // Whether this account has agreed to the documents as they are now; if
        // not, a banner asks once — see server/legal.js.
        consent: { current: LEGAL, agreed: agreedToCurrent(consented) },
        usage: { ...usage, limit: limitFor(req.user) },
        prefs,
        providers,
        sharedModelKeys,
        // Said once, to an account that may not spend the shared model keys and holds no model key of its own (owner,
        // 2026-11-30): from 1.36.0 it needs one. Only where the deployment has a model key to share: it explains a loss, and
        // where there is none nothing was lost. Closed or answered, `prefs.sharedKeyNoticeSeen` keeps it from coming back.
        // Never to a guest, whose turns ride the shared keys: not even when the rule could not be read just then.
        sharedKeyNotice: deploymentHasSharedModelKey() && !sharedModelKeys && !isGuest(req.user) && !Object.values(providers).some((provider) => provider?.own) && !prefs.sharedKeyNoticeSeen,
        // Guest mode, its public site key, the limits, and for a guest what is left of its day (guests.js, Task 7).
        guest: await guestBoot(req.user, { address: isGuest(req.user) ? addressHash(req) : null, returning: browserHasSignedIn(req) }),
        // The key rows Settings draws — see OFFERED_KEY_PROVIDERS.
        providerMeta: keyProviderMeta(providers),
        // The administrators' four suggestions, marked in the model picker, and
        // the one for this account's keys (recommend.js, owner 2026-11-02).
        recommended,
        suggestion: suggestion ? { ...suggestion, inUse: !chose || prefs.defaultModel === suggestion.id } : null,
        // The suggested models changed since this account last looked: said once (owner, 2026-11-10).
        suggestionNotice: await suggestionNotice(req.user, { recommended, suggestion: suggestion ? { ...suggestion, inUse: !chose || prefs.defaultModel === suggestion.id } : null }).catch(() => null),
        library,
        // A guest's are the few it keeps (definitions.js GUEST_TOOLS).
        tools: TOOLS.filter((tool) => !isGuest(req.user) || GUEST_TOOLS.has(tool.name)).map(({ name, scope, readOnly, description }) => ({
          name,
          scope,
          readOnly,
          description,
        })),
        worker,
        // So the browser can refuse an oversized file before spending a minute
        // uploading it, and word the refusal the same way the server would.
        // `direct`: what is too big for a request here can go straight to the machine (routes/files.js).
        // `objectStore`: files go straight to storage through a signed link, up to `maxBytes` (25 MB then).
        attachments: { ...ATTACHMENT_LIMITS, direct: e2bConfigured(), directMaxBytes: MAX_DIRECT_BYTES, objectStore: blobBackend() === 'r2' },
        runtime: {
          storage: store.kind,
          serverless: isServerless(),
          localMachine: !!store.local,
          // Where a stdio MCP server would run: 'cloud' (the account's own
          // cloud computer), 'local' (beside this server), or null (nowhere).
          mcpStdio: stdioPlace(),
          // So the Computers tab can print the one command that actually works
          // on this deployment, with its address already filled in.
          publicUrl: publicUrlFor(req),
        },
      });
    }),
  );

  /**
   * Settings → Usage (owner, 2026-10-31): each provider's own figures for the
   * account's own keys where the provider reports them, and what Ephapse
   * counted for every provider, hour by hour — see server/usageReport.js.
   * Asked when the tab opens and on ↻, not on every page.
   */
  api.get(
    '/usage/report',
    wrap(async (req, res) => {
      res.json(await usageReport(req.user, { part: req.query.part === 'limits' ? 'limits' : 'all' }));
    }),
  );

  /**
   * Agreeing to the documents as they are now — from the banner an account sees
   * when its latest agreement is older, or missing (owner, 2026-10-26). Only
   * the current versions can be agreed to: a page left open across a change
   * must be read again, not agreed to sight unseen.
   *
   * At most one record per account per set of versions: agreements are never
   * pruned, so agreeing again adds nothing — which is also why this needs no
   * rate limit, whose per-address bucket would have turned away the eleventh
   * person behind one office's address after a change. And the record is
   * written here, not through `audit()`, which swallows a failed write: this
   * row is the proof, so "saved" is said only once it is.
   */
  api.post(
    '/consent',
    wrap(async (req, res) => {
      const agreed = agreement(body(req));
      if (!agreedToCurrent(agreed)) {
        return res.status(400).json({ error: 'Those are not the current documents. Reload the page to read them.' });
      }
      const store = getStore();
      if (!agreedToCurrent(await store.latestConsent(req.user.id))) {
        await store.recordAudit(req.user.id, {
          kind: 'consent_given',
          detail: { ...agreed, renewed: true },
          network: networkOf(req.ip),
          agent: agentOf(req.headers['user-agent']),
        });
      }
      // At once on this instance (the owner, 2026-12-03, "Chờ đồng ý trang mới"): what waited for this agreement — a
      // CoArena model chosen for the account (settings.js providerStatus) — is read afresh from the next request.
      forgetAgreement(req.user.id);
      res.json({ ok: true, consent: { current: LEGAL, agreed: true } });
    }),
  );

  /**
   * Just the worker indicator.
   *
   * The browser polls this every twenty seconds to keep one dot honest. It used
   * to poll `/bootstrap` for that — five queries, the provider table and the
   * model-library status, to decide the colour of a circle.
   *
   * Note the path. Anything under `/api/worker/` belongs to the relay router
   * mounted above, whose first act is to demand a bearer token — so a
   * session-authenticated route living there answers 401 to a browser that is
   * perfectly well signed in, and no route below it is ever reached.
   */
  api.get(
    '/devices/status',
    wrap(async (req, res) => {
      // A visible tab asks this every twenty seconds, which makes it the signal
      // that somebody is here — and that a paired machine should ask often.
      const [worker, version] = await Promise.all([
        workerStatus(req.user, await getPrefs(req.user.id)),
        recommendedVersion().catch(() => null),
        getStore()
          .markPresent(req.user.id)
          .catch(() => {}),
      ]);
      // When the suggested models last changed: a tab that has not seen this asks for its notice.
      res.json({ worker, recommendedVersion: version });
    }),
  );

  /** The suggested models' notice for this account, or null — asked by a tab the poll told of a change. */
  api.get(
    '/models/suggestion/notice',
    wrap(async (req, res) => {
      const providers = await providerStatus(req.user.id);
      const [recommended, suggestion, prefs] = await Promise.all([
        recommendedWithLabels(providers).catch(() => ({ free: null, freeSecond: null, freeThird: null, paid: null })),
        suggestionFor(providers).catch(() => null),
        getPrefs(req.user.id),
      ]);
      const chose = !!((await getStore().getUserSetting(req.user.id, 'prefs').catch(() => null)) || {}).defaultModel;
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ notice: await suggestionNotice(req.user, { recommended, suggestion: suggestion ? { ...suggestion, inUse: !chose || prefs.defaultModel === suggestion.id } : null }) });
    }),
  );
  /** Heard: Use it, Later, or closed — not said again until the next change. */
  api.post(
    '/models/suggestion/seen',
    wrap(async (req, res) => {
      try {
        await markSuggestionSeen(req.user.id, req.body?.version);
        res.json({ ok: true });
      } catch (err) {
        res.status(err.status || 400).json({ error: translateMessage(clientError(err), languageOf(req)) });
      }
    }),
  );

  api.put(
    '/prefs',
    wrap(async (req, res) => {
      const allowed = [
        'defaultModel',
        'effort',
        'maxSteps',
        'toolPolicy',
        'systemPrompt',
        'activeDevice',
        'autoCompact',
        'autoPreview',
        'language',
        'onboarded',
        // The guide's step 2 passed with Continue once: its tabs open from then on.
        'guidePassed',
        // The notice that the shared model keys are for guests, closed or answered: not shown again (owner, 2026-11-30).
        'sharedKeyNoticeSeen',
        'memory',
        'memorySensitive',
        // Opt-in: the notes go to the free Auto model once a month, for proposals only (memoryTidy.js).
        'memoryTidy',
        'chatSearch',
        'retentionDays',
        'providerPrivacy',
        'maskPersonal',
        'actionMonitor',
        'modelNotice',
        'pluginsOff',
        'connectorsOff',
        'toolLoading',
        'connectorSearch',
        'qualityGate',
        'figureCheck',
        'mascot',
        'rankAnonymous',
        'eventMail',
      ];
      const patch = {};
      for (const k of allowed) if (k in (req.body || {})) patch[k] = req.body[k];
      // The browser may only clear the notice it has shown; only the server writes one.
      if ('modelNotice' in patch && patch.modelNotice !== null) delete patch.modelNotice;
      if ('autoPreview' in patch) patch.autoPreview = !!patch.autoPreview;
      // One of the five rungs, or nothing is saved: an unknown string reached
      // every provider as-is, and Anthropic refuses the whole turn for it.
      if ('effort' in patch && !EFFORTS.includes(String(patch.effort))) {
        return res.status(400).json({ error: `Reasoning effort is one of: ${EFFORTS.join(', ')}.` });
      }
      /**
       * Clearing the box means "whatever the default is", not "thirty".
       *
       * An empty Max-steps field sends `''`, `Number('') === 0` is falsy, and
       * the `||` falls through — so the number written to the account is
       * whatever this literal says. It said 30 long after 30 stopped being the
       * default, which silently halved the ceiling for anyone who cleared it.
       * Taken from `DEFAULT_PREFS` so the two cannot drift again. The 100 is
       * this route's own hard cap and is deliberately a literal.
       */
      if (patch.maxSteps != null) {
        patch.maxSteps = Math.min(Math.max(Number(patch.maxSteps) || DEFAULT_PREFS.maxSteps, 1), 100);
      }
      try {
        const saved = await setPrefs(req.user.id, patch);
        // Privacy choices are part of the security record: switching memory
        // off, or retention down to thirty days, is something an owner may want
        // to see they did — or did not — do.
        const privacy = ['memory', 'memorySensitive', 'memoryTidy', 'chatSearch', 'retentionDays', 'providerPrivacy', 'maskPersonal'].filter((k) => k in patch);
        if (privacy.length) {
          await audit(req, req.user.id, 'settings_privacy', Object.fromEntries(privacy.map((k) => [k, saved[k]])));
        }
        res.json(saved);
      } catch (err) {
        // A rejected language is the caller's mistake, not a server fault.
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  api.put(
    '/providers/:provider/key',
    wrap(async (req, res) => {
      const apiKey = String(req.body?.apiKey || '').trim();
      await setApiKey(req.user.id, req.params.provider, apiKey);
      // Which provider, never the key. An empty key is how the box is cleared.
      await audit(req, req.user.id, apiKey ? 'key_added' : 'key_removed', { provider: String(req.params.provider).slice(0, 40) });
      res.json(await providerStatus(req.user.id));
    }),
  );

  /**
   * A spare key, behind the ones already there.
   *
   * Several keys per provider is not a convenience — it is what keeps a turn
   * from failing when one of them runs out mid-afternoon. They are tried in
   * order; see `streamCompletion`.
   */
  api.post(
    '/providers/:provider/keys',
    wrap(async (req, res) => {
      try {
        await addApiKey(req.user.id, req.params.provider, String(req.body?.apiKey || '').trim());
        await audit(req, req.user.id, 'key_added', { provider: String(req.params.provider).slice(0, 40) });
        res.status(201).json(await providerStatus(req.user.id));
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  /**
   * A key pasted in Settings → Providers, taken where it belongs (keyIntake.js,
   * owner 2026-11-02): recognised by its shape — saved under the provider it
   * is for, or connected as the connector it is, whichever box it was pasted
   * in — checked with the provider, one OpenRouter account one key. The answer
   * carries where it went and the model now suggested for the account: taken
   * at once when the account never chose one, offered when it did.
   */
  api.post(
    '/providers/intake',
    rateLimit('connect', (req) => req.user?.id),
    wrap(async (req, res) => {
      const language = languageOf(req);
      try {
        const saved = await intakeKey(req.user.id, String(req.body?.provider || ''), req.body?.apiKey);
        if (saved.kind === 'provider') await audit(req, req.user.id, 'key_added', { provider: saved.id.slice(0, 40) });
        const providers = await providerStatus(req.user.id);
        const stored = (await getStore().getUserSetting(req.user.id, 'prefs')) || {};
        // The pick for the key just kept (owner, 2026-11-30), and the one the account runs without it:
        // when they differ, the account is not on the pick until it is taken (the guide's Continue).
        // Never a provider used only when picked (none since 1.36.1): its card's "Use" could not follow it (fix round 3).
        const followed = saved.kind === 'provider' && followable(saved.id, providers) ? saved.id : null;
        const [suggestion, plain] = await Promise.all([suggestionFor(providers, null, { follow: followed }).catch(() => null), suggestionFor(providers).catch(() => null)]);
        // Whose newest free model an account that never chose runs now, where no suggestion does (settings.js getPrefs
        // `newestFreeOf`; the owner, 2026-12-03, "Tự chọn model free mới nhất"): the guide's step 2 says so.
        const newestFreeOf = stored.defaultModel ? null : (await getPrefs(req.user.id).catch(() => null))?.newestFreeOf || null;
        res.status(201).json({
          providers,
          // A key of a provider not offered before (Anthropic, say) brings its row.
          providerMeta: keyProviderMeta(providers),
          saved,
          // `follow`: the provider it was worked out for, which "Use" sends back so it applies this one (fix round 2).
          suggestion: suggestion ? { ...suggestion, inUse: !stored.defaultModel || stored.defaultModel === suggestion.id, differs: !!followed && suggestion.id !== plain?.id, follow: followed } : null,
          newestFreeOf,
          // Each is named through the router these keys now reach it by.
          recommended: await recommendedWithLabels(providers).catch(() => null),
        });
      } catch (err) {
        res.status(err.status || 400).json({ error: translateMessage(clientError(err), language) });
      }
    }),
  );

  /**
   * Use the suggested model, as the account's own choice from now on: the one the press saw. A suggestion
   * shown for the key just kept was worked out following that key's provider (the intake), so the press
   * sends that provider back (`follow`), and it is worked out the same way again (fix round 2). Checked:
   * a provider of one of this account's own keys, never one a person has to pick for themselves.
   *
   * The press also sends the model it named (`id`), and only that model is applied (fix round 3): when the
   * suggestion worked out now is another (a pick or a key's credit changed after the card was drawn), the
   * answer is 409 with the suggestion now, so the card can be drawn again with it, and nothing is switched.
   * `id` is left out only by a page a browser kept from before this (no content hashing here: a returning
   * browser can still run the old app.js for a while), which is applied as it was then.
   */
  api.post(
    '/providers/suggestion/use',
    wrap(async (req, res) => {
      const status = await providerStatus(req.user.id);
      const follow = req.body?.follow ?? null;
      if (follow !== null && !followable(follow, status)) {
        return res.status(400).json({ error: translateMessage('A suggestion follows only a provider this account holds a key of its own for, and never one whose models are used only when a person picks them.', languageOf(req)) });
      }
      const shown = req.body?.id ?? null;
      if (shown !== null && !(typeof shown === 'string' && shown.length > 0 && shown.length <= 200)) {
        return res.status(400).json({ error: translateMessage('The model a suggestion named is sent as its id, a short piece of text.', languageOf(req)) });
      }
      const suggestion = await suggestionFor(status, null, { follow });
      if (!suggestion) return res.status(404).json({ error: translateMessage('There is no model to suggest for the keys on this account yet.', languageOf(req)) });
      if (shown !== null && suggestion.id !== shown) {
        // `inUse` as the intake and the bootstrap reckon it, so the card drawn again reads the same.
        const stored = (await getStore().getUserSetting(req.user.id, 'prefs').catch(() => null)) || {};
        const inUse = !stored.defaultModel || stored.defaultModel === suggestion.id;
        return res.status(409).json({ error: translateMessage('The suggested model changed after it was shown, so nothing was switched. Have a look at the one suggested now.', languageOf(req)), suggestion: { ...suggestion, inUse, follow } });
      }
      res.json({ prefs: await setPrefs(req.user.id, { defaultModel: suggestion.id }), suggestion: { ...suggestion, follow } });
    }),
  );

  api.delete(
    '/providers/:provider/keys/:position',
    wrap(async (req, res) => {
      try {
        // The interface counts from one, the store counts from zero.
        // `Number.parseInt`, not `Number`: `Number('undefined') - 1` is NaN, and
        // NaN passes every range check below it before `splice(NaN, 1)` coerces
        // to `splice(0, 1)` — silently destroying the account's *first* key and
        // answering 200. See the matching guard in `removeApiKey`.
        await removeApiKey(req.user.id, req.params.provider, Number.parseInt(req.params.position, 10) - 1);
        await audit(req, req.user.id, 'key_removed', { provider: String(req.params.provider).slice(0, 40) });
        res.json(await providerStatus(req.user.id));
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  // ── the model library ───────────────────────────────────────────────
  api.get(
    '/models',
    wrap(async (req, res) => {
      // Self-healing: if the daily refresh has not landed — or landed before
      // six this morning where this person is — catch up quietly rather than
      // showing a stale list.
      await refreshIfStale({ tz: await zoneOf(req) });
      res.json(
        await browse({
          query: req.query.q,
          family: req.query.family,
          tier: req.query.tier,
          sort: req.query.sort,
          limit: req.query.limit,
          provider: req.query.provider,
        }, { userId: req.user.id }),
      );
    }),
  );

  api.post(
    '/models',
    wrap(async (req, res) => {
      try {
        // Verified against OpenRouter's live catalogue before it is stored, so
        // a typo cannot poison the shared list for everyone else.
        const model = await addModelById(req.body?.id, req.user.id);
        res.status(201).json({ model });
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  /**
   * What one model can do, for the interface to warn with.
   *
   * The composer needs to know whether the chosen model can be shown a picture
   * *before* somebody attaches one — because about half the catalogue cannot,
   * and sending one anyway does not produce a worse answer, it makes the
   * provider reject the whole request.
   */
  api.get(
    '/models/resolve',
    wrap(async (req, res) => {
      try {
        const entry = await resolveModelId(String(req.query.id || ''));
        res.json({
          model: {
            id: entry.id,
            label: entry.label,
            context: entry.context ?? null,
            vision: entry.vision !== false,
            hears: entry.hears === true,
            watches: entry.watches === true,
            // So the chip can say "free" and offer the swap. A free model is the
            // default for a new account now, and somebody whose long job stalls
            // on a rate limit deserves to know which kind of model they are on
            // rather than concluding the app is broken.
            isFree: !!entry.tags?.includes('free') || (entry.price?.in === 0 && entry.price?.out === 0),
            maxOutput: entry.maxOutput ?? null,
            // So the effort dial can say when the model does not reason at all
            // (false), rather than pretending the setting reaches it. Null is
            // "unknown", which is treated as reasoning — see reasoningParams.
            reasoning: entry.reasoning ?? null,
          },
        });
      } catch (err) {
        res.status(404).json({ error: clientError(err) });
      }
    }),
  );

  /**
   * "There is a new model." Answered on every page load, so it is deliberately
   * cheap and deliberately quiet: null unless there is genuinely something this
   * account has not already been told about and turned down.
   */
  api.get(
    '/models/news',
    wrap(async (req, res) => {
      // The library refreshing itself is what makes this daily. If the cron has
      // not landed since six this morning on this person's clock, catch up
      // first rather than announcing yesterday's news.
      const prefs = await getPrefs(req.user.id);
      await refreshIfStale({ tz: await zoneOf(req, prefs) }).catch(() => {});
      /*
       * News in the tier they use. Somebody on a free model is told about new
       * free models, and not about a paid flagship they have chosen not to pay
       * for; somebody paying is told about paid releases, not about free ones.
       */
      /** @type {'free'|'paid'} */
      let tier = 'free';
      const current = prefs.defaultModel;
      try {
        if (current && current !== 'auto') {
          const entry = await resolveModelId(current);
          const free = !!entry.tags?.includes('free') || (entry.price?.in === 0 && entry.price?.out === 0);
          tier = free ? 'free' : 'paid';
        }
      } catch {
        /* an unresolvable default is treated as free: the safer thing to suggest */
      }
      res.json({ model: await pendingAnnouncement(req.user.id, { tier, current }) });
    }),
  );

  api.post(
    '/models/news',
    wrap(async (req, res) => {
      try {
        /**
         * "It is on their screen now" — not a decision, just an acknowledgement.
         *
         * The quiet period used to start when the announcement was *fetched*, so
         * a response nobody saw spent it and the account was never told. The
         * browser reports back once the dialog is actually up.
         */
        if (req.body?.action === 'shown') {
          await markAnnouncementShown(req.user.id, req.body?.id);
          return res.json({ ok: true, shown: true });
        }
        const outcome = await decideAnnouncement(req.user.id, req.body?.id, req.body?.action);
        // Taking it means using it — being told about a model and then having to
        // go and find it in a picker is a half-finished feature.
        const prefs = outcome.applied
          ? await setPrefs(req.user.id, { defaultModel: outcome.model.id })
          : await getPrefs(req.user.id);
        res.json({ ...outcome, prefs });
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  /**
   * Which built-in models this account can actually use.
   *
   * Listing is not enough: Google still lists `gemini-2.5-flash` and answers a
   * call to it with "no longer available to new users", which is how a dead
   * model reaches somebody as a wall of JSON halfway through a sentence. So
   * every entry is called with the smallest request the provider accepts —
   * one token in, one token out — with this account's own key.
   */
  api.post(
    '/models/audit',
    wrap(async (req, res) => {
      res.json({ checked: await auditCatalog(req.user.id) });
    }),
  );

  api.post(
    '/models/refresh',
    wrap(async (req, res) => {
      try {
        // Asked for by hand, so the shared key's status is read beside the lists, as the daily cron reads it.
        const [library] = await Promise.all([refreshLibrary(), keepSharedOpenRouterStatus()]);
        res.json(library);
      } catch (err) {
        res.status(502).json({ error: clientError(err) });
      }
    }),
  );

  // ── account ─────────────────────────────────────────────────────────
  api.patch(
    '/account',
    wrap(async (req, res) => {
      // Either or both: the display name, and the username signed in with
      // (2026-10-20). An empty username leaves the one there is alone.
      const hasName = typeof req.body?.name === 'string';
      const name = String(req.body?.name ?? '').trim();
      if (hasName && !name) return res.status(400).json({ error: 'Name cannot be empty.' });
      const wanted = String(req.body?.username ?? '').trim();
      try {
        let updated = req.user;
        if (wanted && wanted.toLowerCase() !== (req.user.username || '')) {
          // A rename that says "taken" tells which sign-in names exist (SEC-059): a few an hour is a person, more is a list.
          const blocked = await consumeLimit(req, 'rename', req.user.id);
          if (blocked) {
            res.set('Retry-After', String(blocked.retryAfterSec));
            return res.status(blocked.status).json(blocked.body);
          }
          updated = await setUsername(req.user.id, wanted);
        }
        if (hasName) updated = await getStore().updateUser(req.user.id, { name });
        res.json({ user: publicUser(updated) });
      } catch (err) {
        res.status(err.status || 400).json({ error: clientError(err) });
      }
    }),
  );

  api.post(
    '/account/password',
    wrap(async (req, res) => {
      try {
        await changePassword(req.user, { current: req.body?.current, next: req.body?.next });
        // The change signed out every session, including this one. Re-issue the
        // cookie for the browser that did it, so doing the right thing does not
        // bounce you to the sign-in screen.
        await refreshSession(req, res, req.user.id);
        await audit(req, req.user.id, 'password_changed');
        res.json({ ok: true, signedOutOtherDevices: true });
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  api.get(
    '/account/usage',
    wrap(async (req, res) => {
      res.json({ ...(await usageSummary(req.user.id)), limit: limitFor(req.user) });
    }),
  );

  // ── two-factor ──────────────────────────────────────────────────────
  api.post(
    '/account/2fa/setup',
    wrap(async (req, res) => {
      const { secret, uri, qr } = await beginTotpSetup(req.user);
      // The secret is returned once so it can be typed in by hand when a camera
      // is not an option; it is stored encrypted either way.
      res.json({ secret, uri, qr });
    }),
  );

  api.post(
    '/account/2fa/confirm',
    rateLimit('totp', (req) => req.user?.id),
    wrap(async (req, res) => {
      try {
        const codes = await confirmTotpSetup(req.user, req.body?.code);
        await audit(req, req.user.id, 'two_factor_on');
        res.json({ ok: true, recoveryCodes: codes });
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  api.post(
    '/account/2fa/disable',
    rateLimit('totp', (req) => req.user?.id),
    wrap(async (req, res) => {
      try {
        await disableTotp(req.user, { password: req.body?.password, code: req.body?.code });
        await audit(req, req.user.id, 'two_factor_off');
        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  // ── the live screen ─────────────────────────────────────────────────
  //
  // Held open, one connection per watching tab. Frames are pushed as they are
  // captured rather than fetched on a timer, which is what lets a video look
  // like a video instead of a slideshow.
  //
  // `hd` is the panel asking for more pixels because it is showing them full
  // screen. It travels back to the worker on the reply to the next frame, which
  // is the one channel that already exists in that direction.
  const wantsHd = (req) => req.query.hd === '1';

  api.get('/screen/live', (req, res) => {
    subscribe(req.user.id, req, res, { hd: wantsHd(req) });
  });

  // The fallback, for serverless (where the frame came from another instance)
  // and for anything without EventSource.
  api.get(
    '/screen',
    wrap(async (req, res) => {
      res.json(await poll(req.user.id, { hd: wantsHd(req) }));
    }),
  );

  /**
   * The user's own click, forwarded into the sandbox.
   *
   * Watching something go wrong and being unable to touch it is worse than not
   * watching, so the panel is not a photograph — you can reach through it.
   * Coordinates are normalised, so a phone showing a scaled mirror still lands
   * where you tapped.
   *
   * Local runs only: reaching the sandbox through the job queue would take a
   * second per click, which is not a pointer, it is a telegram.
   */
  api.post(
    '/screen/input',
    wrap(async (req, res) => {
      if (!usesInProcessTools(req.user)) {
        return res.status(400).json({
          error: 'Driving the sandbox by hand needs the server on the same machine as the browser.',
        });
      }
      try {
        const { userInput } = await import('../worker/browser.js');
        res.json({ ok: true, did: await userInput(req.body || {}) });
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  // Shut the sandbox from the panel. The assistant closing it when it is done
  // is the normal path; this is for when the user simply wants it gone, without
  // having to ask and wait for a turn.
  api.post(
    '/screen/close',
    wrap(async (req, res) => {
      try {
        const output = await executeTool({
          user: req.user,
          name: 'browser_close',
          input: {},
          chatId: null,
        });
        // Nothing is being mirrored any more, so the last frame is not a live
        // view — it is a stale photograph of a page. Drop it.
        forgetScreen(req.user.id);
        await getStore().clearScreen(req.user.id).catch(() => {});
        res.json({ ok: !output.isError, message: output.content });
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  /**
   * The cloud browser, for the screen panel.
   *
   * Neither the picture nor a person's gestures pass through here any more:
   * `state` hands the panel the machine's socket address and short-lived
   * tokens signed with the key that stays on this server (see `panelToken`),
   * and the frames and gestures go straight between the machine and the
   * person. `input` is the fallback for a browser that cannot open the socket,
   * checked first (see `cleanInput`). `?driving=1` keeps the machine awake
   * while somebody drives, since their gestures no longer come by to do it.
   */
  api.get(
    '/cloud-browser/state',
    wrap(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      res.json(await cloudBrowserState(req.user.id, { driving: req.query?.driving === '1' }));
    }),
  );

  /**
   * The cloud computer's disk, for Settings → System (owner, 2026-11-08): how full it was
   * when a command last ran, and what tidying freed (machineCare.js). From what was stored:
   * asking never wakes the machine. The account's own, from its session.
   */
  api.get(
    '/cloud-computer/disk',
    wrap(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      res.json({ disk: await diskSummary(req.user.id) });
    }),
  );

  api.post(
    '/cloud-browser/input',
    wrap(async (req, res) => {
      try {
        res.json(await cloudBrowserInput(req.user.id, req.body || {}));
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  api.post(
    '/cloud-browser/close',
    wrap(async (req, res) => {
      await closeCloudBrowser(req.user.id);
      res.json({ ok: true, message: 'Closed the cloud browser. Its sign-ins are kept for next time.' });
    }),
  );

  // ── worker pairing ──────────────────────────────────────────────────
  /**
   * ── the computers on this account ───────────────────────────────────
   *
   * There used to be a second way in here: generate an account-wide token, paste
   * it into a file on the machine, restart. It is gone. One token per account
   * meant adding a second computer silently cut off the first, it took six steps
   * and a text editor, and every one of those steps was a place to give up.
   * Pairing does the same job in eight characters.
   *
   * Tokens issued under the old scheme still authenticate — see
   * `getUserByWorkerToken` — so nothing that was working stops.
   */
  api.get(
    '/devices',
    wrap(async (req, res) => {
      res.json({
        devices: await listDevices(req.user.id),
        // Present only when the app and an unpaired worker are the same machine,
        // which is the ordinary case for somebody who just ran `npm start`. It
        // saves reading eight characters off a terminal and mistyping them. Only
        // for the owner: this code pairs that machine, and any other account given
        // it could take the machine's shell.
        localCode: isOwner(req.user) ? localPairingCode() : null,
      });
    }),
  );

  /** Adopt the computer showing this code. */
  api.post(
    '/devices/pair',
    rateLimit('pair', (req) => req.user?.id),
    wrap(async (req, res) => {
      try {
        const { device } = await claimPairing(req.user.id, req.body?.code, { name: req.body?.name });
        // The token itself goes to the computer, never to the browser — it is
        // the machine's credential, not the page's.
        res.status(201).json({ device: { id: device.id, name: device.name } });
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  /**
   * Where this computer should work.
   *
   * Changed from the app rather than by editing a file on the machine and
   * restarting it, which is what it used to take — absurd for a thing whose
   * point is being driven from a phone. The worker adopts it on its next
   * heartbeat, within fifteen seconds.
   */
  api.put(
    '/devices/:id/workspace',
    wrap(async (req, res) => {
      try {
        const device = await setDeviceWorkspace(req.user.id, req.params.id, req.body?.path);
        res.json({ device: { id: device.id, name: device.name, wanted: device.workspace } });
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  /**
   * A setup link for a computer that is not paired yet.
   *
   * Returns the whole command rather than just the token, because the command is
   * what somebody actually needs — it contains this deployment's address, and
   * asking a person to assemble it from parts is how the old instructions went
   * wrong in the first place.
   *
   * The token goes in an environment variable, never interpolated into the
   * script body. A script assembled by string-joining a parameter and then piped
   * into `iex` runs whatever that parameter contains.
   */
  api.post(
    '/devices/enrolment',
    rateLimit('pair'),
    wrap(async (req, res) => {
      const { token, expiresInSec } = await startEnrolment(req.user.id);
      const base = publicUrlFor(req);
      // Where the machine gets the code from. Deployments are forks, so this is
      // a setting rather than a constant — but it is the operator's setting, not
      // anything a request can influence.
      const repo = process.env.REPO_URL || 'https://github.com/Dansnyzzz/AI-remote.git';

      res.status(201).json({
        expiresInSec,
        windows:
          `$env:AIR_TOKEN='${token}'; $env:AIR_SERVER='${base}'; $env:AIR_REPO='${repo}'; ` +
          `irm ${base}/setup.ps1 | iex`,
        unix:
          `AIR_TOKEN='${token}' AIR_SERVER='${base}' AIR_REPO='${repo}' ` +
          `bash -c "$(curl -fsSL ${base}/setup.sh)"`,
      });
    }),
  );

  api.delete(
    '/devices/:id',
    wrap(async (req, res) => {
      try {
        const gone = await revokeDevice(req.user.id, req.params.id);
        // Its jobs would otherwise sit pending for a machine that can no longer
        // collect them, and the agent would wait out the full timeout on each.
        await getStore().cancelJobsForDevice(req.user.id, req.params.id);
        res.json({ ok: true, name: gone.name });
      } catch (err) {
        res.status(404).json({ error: clientError(err) });
      }
    }),
  );

  // ── projects ────────────────────────────────────────────────────────
  //
  // Every route resolves the project through the signed-in account, so an id
  // guessed or borrowed from somewhere else finds nothing rather than finding
  // somebody's documents.
  api.get(
    '/projects',
    wrap(async (req, res) => {
      // `?archived=1` asks for the other shelf. Archived projects are never
      // folded into the main list — that is the whole point of archiving one.
      const archived = req.query.archived === '1' || req.query.archived === 'true';
      res.json({ projects: await getStore().listProjects(req.user.id, { archived }) });
    }),
  );

  api.post(
    '/projects',
    wrap(async (req, res) => {
      const name = String(req.body?.name || '').trim().slice(0, 120);
      if (!name) return res.status(400).json({ error: 'A project needs a name.' });
      const project = await getStore().createProject(req.user.id, {
        id: crypto.randomUUID(),
        name,
        instructions: String(req.body?.instructions || '').slice(0, 20_000),
        grounded: req.body?.grounded !== false,
      });
      res.status(201).json({ project });
    }),
  );

  /** The project, its sources and its conversations — one round trip. */
  api.get(
    '/projects/:id',
    wrap(async (req, res) => {
      const store = getStore();
      const project = await store.getProject(req.user.id, req.params.id);
      if (!project) return res.status(404).json({ error: 'No such project.' });
      const [files, chats, tasks, outputs] = await Promise.all([
        store.listProjectFiles(req.user.id, project.id),
        store.listProjectChats(req.user.id, project.id),
        // The work this project does on its own, for its Scheduled list.
        store.listProjectTasks(req.user.id, project.id),
        // And what came out of it: the documents its conversations produced.
        store.listProjectOutputs(req.user.id, project.id),
      ]);

      /**
       * What the assistant has learned here, and what it knows anywhere.
       *
       * This card used to show the account's notes under the honest but
       * unhelpful label "account-wide" — honest because that was all there was,
       * unhelpful because a project is exactly the scale at which a preference
       * means something. "Cite the article number" is true of a law project and
       * false of the slide deck next to it.
       *
       * Both are sent, each marked with where it lives, so the page can say
       * which of these the assistant picked up in *this* room. A project note
       * shadows an account note of the same name — the narrower context wins,
       * the same rule the tools apply — so the list never shows one fact twice
       * with two different bodies.
       */
      const read = async (key, scope) =>
        Object.entries((await store.getUserSetting(req.user.id, key)) || {}).map(([name, note]) => ({
          key: name,
          scope,
          content: String(note?.content ?? ''),
          updatedAt: note?.updatedAt || null,
        }));
      const [accountNotes, projectNotes] = await Promise.all([
        read('memory', 'account'),
        read(`memory:${project.id}`, 'project'),
      ]);
      const shadowed = new Set(projectNotes.map((note) => note.key));
      const memory = [...projectNotes, ...accountNotes.filter((note) => !shadowed.has(note.key))]
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .slice(0, 12);

      /*
       * How full the shelf is, as Claude's projects show it (owner, 2026-10-14):
       * against what the account's model is actually sent whole — past it,
       * answers are drawn from the passages that match the question instead.
       * The model is resolved for its window only; one that cannot be resolved
       * is measured against the usual budget rather than failing the page.
       */
      let context = 0;
      try {
        context = (await resolveModelId((await getPrefs(req.user.id)).defaultModel))?.context || 0;
      } catch {
        /* the default budget */
      }
      const capacity = shelfCapacity(files, context);

      res.json({ project, files, chats, memory, tasks, outputs, capacity });
    }),
  );

  api.patch(
    '/projects/:id',
    wrap(async (req, res) => {
      const patch = {};
      if (req.body?.name != null) {
        const name = String(req.body.name).trim().slice(0, 120);
        if (!name) return res.status(400).json({ error: 'A project needs a name.' });
        patch.name = name;
      }
      if (req.body?.instructions != null) patch.instructions = String(req.body.instructions).slice(0, 20_000);
      if (req.body?.grounded != null) patch.grounded = !!req.body.grounded;
      if (req.body?.pinned != null) patch.pinned = !!req.body.pinned;
      if (req.body?.archived != null) patch.archived = !!req.body.archived;

      const project = await getStore().updateProject(req.user.id, req.params.id, patch);
      if (!project) return res.status(404).json({ error: 'No such project.' });
      res.json({ project });
    }),
  );

  api.delete(
    '/projects/:id',
    wrap(async (req, res) => {
      // The conversations survive: they are a record of work, and deleting a
      // folder should not delete what was said inside it. `ON DELETE SET NULL`
      // simply returns them to the ordinary list.
      await getStore().deleteProject(req.user.id, req.params.id);
      res.json({ ok: true });
    }),
  );

  /**
   * Throw away one remembered note.
   *
   * A note is read back into every future conversation, so one that has gone
   * stale is not clutter — it is a wrong fact being repeated. Until this route
   * existed the only way to be rid of one was to ask the assistant to call
   * `memory_delete` and hope it picked the right key, which is an odd thing to
   * have to negotiate about your own notes.
   *
   * `scope` decides which set it comes out of, and it is checked rather than
   * trusted: a project note and an account note can share a name, and deleting
   * the wrong one would quietly remove a preference from every other project.
   * The project is verified against this account first, the same as everywhere
   * else here — the id comes from a browser.
   */
  api.delete(
    '/projects/:id/memory/:key',
    wrap(async (req, res) => {
      const store = getStore();
      const project = await store.getProject(req.user.id, req.params.id);
      if (!project) return res.status(404).json({ error: 'No such project.' });

      const account = req.query.scope === 'account';
      const bucket = account ? 'memory' : `memory:${project.id}`;
      const notes = (await store.getUserSetting(req.user.id, bucket)) || {};
      // Own keys only: `"constructor" in {}` is true.
      if (!Object.hasOwn(notes, req.params.key)) return res.status(404).json({ error: 'No such note.' });

      await store.removeMemoryNote(req.user.id, bucket, req.params.key);
      res.json({ ok: true });
    }),
  );

  api.post(
    '/projects/:id/files',
    wrap(async (req, res) => {
      try {
        const file = await addSource(req.user.id, req.params.id, req.body || {});
        res.status(201).json({ file });
      } catch (err) {
        res.status(err.status || 400).json({ error: clientError(err), ...(err instanceof StorageFull ? { code: err.code } : {}) });
      }
    }),
  );

  api.delete(
    '/projects/:id/files/:fileId',
    wrap(async (req, res) => {
      await getStore().deleteProjectFile(req.user.id, req.params.fileId);
      res.json({ ok: true });
    }),
  );

  // A source's preview picture, where the shelf's listing gives it as `thumbUrl` (one kept in object
  // storage, Task 5): read here and served as the picture, for this account's own project only. It
  // never changes for its id, so a browser keeps it.
  api.get(
    '/projects/:id/files/:fileId/thumb',
    wrap(async (req, res) => {
      let picture;
      try {
        picture = await getStore().getProjectFileThumb(req.user.id, req.params.id, req.params.fileId);
      } catch (err) {
        if (isStorageError(err)) return res.status(err.status).json({ error: clientError(err) });
        throw err;
      }
      if (!picture) return res.status(404).json({ error: 'Not found' });
      res.setHeader('Content-Type', picture.type);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
      res.send(picture.bytes);
    }),
  );

  // ── skills, schedules, connectors ───────────────────────────────────
  api.get(
    '/skills',
    wrap(async (req, res) => {
      const skills = await getStore().listSkills(req.user.id);
      // The built-ins too, for the + menu — names and when to use them only. And
      // the shared skills this account added (41), each saying whether it still is.
      res.json({ skills, added: await addedSkillCards(req.user.id, skills), builtin: builtinSkillCards(), shareByDefault: SHARE_BY_DEFAULT });
    }),
  );

  /**
   * A refusal the skills module said in words — sharing the scan refused (422,
   * with what it found, in the reader's language), a skill gone (404) — or the
   * usual 400 for a skill that is not well formed.
   */
  const skillRefusal = (req, res, err) =>
    res.status(err?.status || 400).json({
      error: clientError(err),
      ...(Array.isArray(err?.findings) ? { findings: err.findings.map((f) => ({ level: f.level, text: translateMessage(f.text, languageOf(req)) })) } : {}),
    });

  /** Going on Discover, or coming off it, is in the account's security record — like a shared link. */
  const noteSharing = (req, change) => (change ? audit(req, req.user.id, change === 'on' ? 'skill_shared' : 'skill_unshared') : null);

  api.post(
    '/skills',
    wrap(async (req, res) => {
      try {
        const { skill, change } = await writeSkill(req.user.id, body(req));
        await noteSharing(req, change);
        res.status(201).json({ skill });
      } catch (err) {
        skillRefusal(req, res, err);
      }
    }),
  );

  /**
   * Discover (owner, 2026-11-09): the skills shared on this site, newest made
   * first, by their authors' public names. Anyone signed in may look; an
   * administrator who manages people also sees what was taken off, to put it back.
   */
  api.get(
    '/skills/shared',
    wrap(async (req, res) => {
      const moderator = can(req.user, 'users');
      res.json({ skills: await discoverSkills(req.user, { moderator }), moderator });
    }),
  );

  /** One shared skill whole, to read before adding it. Only while it is shared — 404 otherwise, for anyone. */
  api.get(
    '/skills/shared/:id',
    wrap(async (req, res) => {
      const skill = await sharedSkill(req.user, req.params.id, { moderator: can(req.user, 'users') });
      if (!skill) return res.status(404).json({ error: 'That skill is not shared any more.' });
      res.json({ skill });
    }),
  );

  /** Add a shared skill to this account — a reference, so its author's edits reach it. */
  api.put(
    '/skills/added/:id',
    wrap(async (req, res) => {
      try {
        await addSharedSkill(req.user.id, req.params.id);
        const added = (await addedSkillCards(req.user.id)).find((a) => a.id === req.params.id) || null;
        res.status(201).json({ added });
      } catch (err) {
        skillRefusal(req, res, err);
      }
    }),
  );

  api.delete(
    '/skills/added/:id',
    wrap(async (req, res) => {
      if (!(await getStore().removeAddedSkill(req.user.id, req.params.id))) {
        return res.status(404).json({ error: 'That skill is not one you added.' });
      }
      res.json({ ok: true });
    }),
  );

  /**
   * Upload skills (owner, 2026-11-01): .md, .zip or .skill files, several at
   * once. Read and scanned first (`save` false, as the page does on choosing
   * them); kept only when asked and only those the scan does not refuse.
   * Before `/skills/:id`, which would otherwise take "upload" for an id.
   */
  api.post(
    '/skills/upload',
    rateLimit('skillUpload', (req) => req.user?.id),
    wrap(async (req, res) => {
      const language = languageOf(req);
      const uploads = Array.isArray(req.body?.files) ? req.body.files.slice(0, 10) : [];
      if (!uploads.length) return res.status(400).json({ error: translateMessage('Choose a skill file to upload.', language) });
      const results = [];
      for (const upload of uploads) {
        const read = readSkillUpload(upload);
        let saved = null;
        let error = read.error || null;
        if (req.body?.save && read.skill && !read.findings.some((f) => f.level === 'block')) {
          try {
            // Replacing a shared skill passes the sharing scan too, or is refused (41).
            const written = await writeSkill(req.user.id, read.skill);
            await noteSharing(req, written.change);
            saved = written.skill.name;
          } catch (err) {
            // A save the store refused, said plainly — not a driver's words (CODE-077).
            error = clientError(err);
          }
        }
        results.push({
          file: read.file,
          name: read.skill?.name || null,
          description: read.skill?.description || null,
          files: read.skill?.files.map((f) => f.name) || [],
          findings: read.findings.map((f) => ({ level: f.level, text: translateMessage(f.text, language) })),
          error: error ? translateMessage(error, language) : null,
          saved,
        });
      }
      res.json({ results });
    }),
  );

  /**
   * The Create a skill draft, kept on the account as it is typed (owner,
   * 2026-11-01): a browser that crashes or a computer that dies leaves it
   * where it was, to carry on from here or from another device.
   */
  const DRAFT_CHARS = 120_000;
  api.get(
    '/skills/draft',
    wrap(async (req, res) => {
      res.json({ draft: (await getStore().getUserSetting(req.user.id, 'skillDraft')) || null });
    }),
  );
  api.put(
    '/skills/draft',
    wrap(async (req, res) => {
      const text = (v) => String(v ?? '');
      const files = Array.isArray(req.body?.files) ? req.body.files.slice(0, 10).map((f) => ({ name: text(f?.name).slice(0, 120), content: text(f?.content) })) : [];
      const draft = { name: text(req.body?.name).slice(0, 200), description: text(req.body?.description).slice(0, 2000), instructions: text(req.body?.instructions), files, savedAt: new Date().toISOString() };
      if (JSON.stringify(draft).length > DRAFT_CHARS) return res.status(413).json({ error: translateMessage('That draft is too long to keep.', languageOf(req)) });
      await getStore().setUserSetting(req.user.id, 'skillDraft', draft);
      res.json({ savedAt: draft.savedAt });
    }),
  );
  api.delete(
    '/skills/draft',
    wrap(async (req, res) => {
      await getStore().setUserSetting(req.user.id, 'skillDraft', null);
      res.json({ ok: true });
    }),
  );

  /**
   * Switch one of the account's own skills on or off (`enabled`), or put it on
   * Discover or take it off (`shared`, scanned first). Each only when it is sent:
   * a body without `enabled` used to switch the skill off.
   */
  api.patch(
    '/skills/:id',
    wrap(async (req, res) => {
      const patch = body(req);
      if (!('enabled' in patch) && !('shared' in patch)) return res.status(400).json({ error: 'Say what to change: enabled or shared.' });
      let skill = null;
      if ('shared' in patch) {
        try {
          const result = await setSkillSharing(req.user.id, req.params.id, !!patch.shared);
          if (!result) return res.status(404).json({ error: 'Skill not found' });
          await noteSharing(req, result.change);
          skill = result.skill;
        } catch (err) {
          if (!err?.status) throw err;
          return skillRefusal(req, res, err);
        }
      }
      if ('enabled' in patch) {
        skill = await getStore().setSkillEnabled(req.user.id, req.params.id, !!patch.enabled);
        if (!skill) return res.status(404).json({ error: 'Skill not found' });
      }
      res.json({ skill });
    }),
  );

  /**
   * Put back the words the assistant last replaced in one of the account's own skills
   * (owner, 2026-11-12, schema 51). Session auth, own skills only. The person's own act,
   * so no version of what it undid is kept (PRV-006); a shared skill's earlier words
   * pass the same scan as any edit, and a refusal says what it found.
   */
  api.post(
    '/skills/:id/restore',
    wrap(async (req, res) => {
      try {
        const result = await restoreSkill(req.user.id, req.params.id);
        if (!result) return res.status(404).json({ error: 'Skill not found' });
        await noteSharing(req, result.change);
        res.json({ skill: result.skill });
      } catch (err) {
        skillRefusal(req, res, err);
      }
    }),
  );

  api.delete(
    '/skills/:id',
    wrap(async (req, res) => {
      await getStore().deleteSkill(req.user.id, req.params.id);
      res.json({ ok: true });
    }),
  );

  api.get(
    '/tasks',
    wrap(async (req, res) => {
      res.json({ tasks: await getStore().listTasks(req.user.id) });
    }),
  );

  /**
   * Whether scheduled work runs with the web closed.
   *
   * On a deployment nothing runs between requests: work happens when the cron
   * endpoint is called. Vercel's own cron fires once a day on the free plan, so
   * on-time runs depend on an outside pinger calling it every few minutes. This
   * says when that last happened, so the shelves can tell somebody whether
   * their 08:00 job will really run at 08:00 — and what to set up if not.
   */
  api.get(
    '/heartbeat',
    wrap(async (req, res) => {
      const lastAt = await getStore().getSetting(HEARTBEAT_KEY).catch(() => null);
      const age = lastAt ? Date.now() - new Date(lastAt).getTime() : null;
      res.json({
        serverless: isServerless(),
        lastAt: lastAt || null,
        healthy: !isServerless() || (age != null && age < HEARTBEAT_HEALTHY_MS),
        endpoint: `${publicUrlFor(req) || ''}/api/cron/run-tasks?background=1`,
      });
    }),
  );

  /**
   * Run this account's overdue tasks now.
   *
   * Called by the browser on load, on a deployment only, and deliberately not
   * awaited by it — see `runDueTasksForUser`. The request is held open for as
   * long as the work takes because that is precisely what stops a serverless
   * host freezing the instance halfway through a task.
   *
   * Scoped to the caller. A user request must never sweep everybody's queue:
   * that is the cron endpoint's job, and it has its own secret.
   */
  api.post(
    '/tasks/run-due',
    wrap(async (req, res) => {
      if (!isServerless()) {
        // A local run has a timer of its own ticking every minute.
        return res.json({ ran: [], skipped: 'the local scheduler handles this' });
      }
      const ran = await runDueTasksForUser(req.user.id);
      // Same reasoning, scoped to the caller: this is the only thing that moves
      // a half-finished workflow along between one daily cron and the next.
      const workflows = await runDueWorkflows({ userId: req.user.id, limit: 2 }).catch(() => null);
      res.json({ ran, workflows });
    }),
  );

  api.post(
    '/tasks',
    wrap(async (req, res) => {
      try {
        // Check before writing, not after: the old order created the row and
        // *then* returned 400, leaving an empty task scheduled to run forever.
        const prompt = String(req.body?.prompt || '').trim();
        if (!prompt) return res.status(400).json({ error: 'Say what the task should do.' });

        // The browser sends its own zone, because "17:00" means the user's five
        // o'clock. Without it the server's clock decided, which on a deployment
        // is UTC — seven hours out for anyone in Vietnam, silently.
        const tz = validZone(req.body?.tz) ? req.body.tz : null;

        /**
         * Two ways in, because there are two callers.
         *
         * `frequency` is the menu the form offers — manual, hourly, daily,
         * weekdays, weekly, monthly — and is what a person picks. `when` is the
         * written form, which the agent's own `schedule_task` tool uses and
         * which can say things a menu cannot ("fri 16:00"). Neither is going
         * away; a menu that could only express a third of the schedules would
         * be a worse tool, and a text field is a worse form.
         */
        const { cron, nextRunAt } = req.body?.frequency
          ? fromFrequency(req.body.frequency, { tz })
          : parseSchedule(req.body?.when, { once: req.body?.repeat === false, tz });

        // A task filed under a project runs inside it. Checked, so an id from
        // another account cannot attach a run to a shelf it does not own.
        const projectId = req.body?.projectId ? String(req.body.projectId) : null;
        if (projectId && !(await getStore().getProject(req.user.id, projectId))) {
          return res.status(404).json({ error: 'No such project.' });
        }

        // What it may do with nobody watching. Null means the account default.
        const policy = TASK_POLICIES.has(String(req.body?.policy)) ? String(req.body.policy) : null;

        const task = await getStore().createTask(req.user.id, {
          id: crypto.randomUUID(),
          title: String(req.body?.title || '').trim() || 'Scheduled task',
          prompt,
          // Not pinned: a run uses whatever model the account is on when it runs
          // (see `runTask`), so a task outlives the model it was made on.
          model: null,
          cron,
          nextRunAt,
          tz,
          projectId,
          policy,
        });
        res.status(201).json({ task });
      } catch (err) {
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  api.get(
    '/tasks/:id',
    wrap(async (req, res) => {
      const task = await getStore().getTask(req.user.id, req.params.id);
      if (!task) return res.status(404).json({ error: 'Task not found' });
      // The project by name, because the page shows which shelf it answers
      // from and an id tells nobody that.
      const project = task.project_id ? await getStore().getProject(req.user.id, task.project_id) : null;
      res.json({ task, project: project ? { id: project.id, name: project.name } : null });
    }),
  );

  api.patch(
    '/tasks/:id',
    wrap(async (req, res) => {
      const store = getStore();
      const b = req.body || {};

      /**
       * An edit, as well as pause and resume.
       *
       * The frequency is re-timed only when it is sent, and the form sends it
       * only when it was changed: choosing a frequency takes the time of day
       * from now, so re-sending an untouched one would quietly move a 09:00
       * task to whenever it was last saved.
       */
      const patch = {};
      try {
        if (b.title !== undefined) patch.title = String(b.title).trim() || 'Scheduled task';
        if (b.prompt !== undefined) {
          patch.prompt = String(b.prompt).trim();
          if (!patch.prompt) return res.status(400).json({ error: 'Say what the task should do.' });
        }
        if (b.policy !== undefined) patch.policy = TASK_POLICIES.has(String(b.policy)) ? String(b.policy) : null;
        if (b.frequency !== undefined) {
          const tz = validZone(b.tz) ? b.tz : null;
          Object.assign(patch, fromFrequency(b.frequency, { tz }), { tz });
        }
        // The side panel's pieces — a time as well as a frequency — and the
        // date a repeat stops. Read against the row, because an end date is
        // judged against the next run whether or not this edit moved it.
        if (b.schedule !== undefined || b.endsOn !== undefined) {
          const current = await store.getTask(req.user.id, req.params.id);
          if (!current) return res.status(404).json({ error: 'Task not found' });
          Object.assign(patch, schedulePatch(b, current));
        }
      } catch (err) {
        return res.status(400).json({ error: clientError(err) });
      }

      let task = Object.keys(patch).length ? await store.updateTask(req.user.id, req.params.id, patch) : null;
      if (b.enabled !== undefined) task = await store.setTaskEnabled(req.user.id, req.params.id, !!b.enabled);
      else if (!Object.keys(patch).length) task = await store.getTask(req.user.id, req.params.id);
      if (!task) return res.status(404).json({ error: 'Task not found' });
      res.json({ task });
    }),
  );

  /**
   * Run one task now, whatever its schedule says.
   *
   * The only way a manual task ever runs, and the way anybody checks that a
   * scheduled one does what they meant before waiting until morning for it.
   * Held open like `/tasks/run-due`, for the same reason: returning early is
   * what lets a serverless host freeze the instance mid-run.
   */
  api.post(
    '/tasks/:id/run',
    wrap(async (req, res) => {
      const task = await getStore().getTask(req.user.id, req.params.id);
      if (!task) return res.status(404).json({ error: 'Task not found' });
      const result = await runTaskNow(task);
      if (result.status === 'busy') return res.status(409).json({ error: 'This task is already running. Wait for it to finish.' });
      res.json(result);
    }),
  );

  api.delete(
    '/tasks/:id',
    wrap(async (req, res) => {
      await getStore().deleteTask(req.user.id, req.params.id);
      res.json({ ok: true });
    }),
  );

  // Lifted into server/routes/workflows.js.
  mountWorkflowRoutes(api, { wrap, body });
  // The Automations page: what needs the person, and Stop for both kinds.
  mountAutomationRoutes(api, { wrap });
  // The Bot page: bots, group chats and their rounds, memory, usage by bot (routes/bots.js).
  mountBotRoutes(api, { wrap, origin: (req) => rememberOrigin(req) });
  mountConnectorRoutes(api, { wrap });
  mountMcpRoutes(api, { wrap, body });

  // Lifted into server/routes/files.js.
  mountFileRoutes(api, { wrap, body });
  mountShareRoutes(api, { wrap });
  mountChatShareRoutes(api, { wrap });
  mountYourDataRoutes(api, { wrap });
  mountWorkspaceRoutes(api, { wrap, body });

  // Lifted into server/routes/chats.js.
  mountChatRoutes(api, { wrap, body, isRunning });

  // Memory, the security record, export, import and leaving — server/routes/account.js.
  // The admin router is created here, guard first, so the account's own pages
  // and the administrator's view of them can live in one file; the rest of its
  // routes are added further down and it is mounted under /admin there.
  const admin = express.Router();
  admin.use(requireAdmin);
  mountAccountRoutes(api, admin, { wrap });
  mountFeedbackRoutes(api, admin, { wrap });
  // Plans, balance, orders, promo codes and the owner's billing tools (routes/billing.js): administrators only in preview.
  mountBillingRoutes(api, admin, { wrap });

  // ── the agent stream ────────────────────────────────────────────────
  /**
   * Stop whatever is running in this conversation.
   *
   * The browser aborts its own fetch as well, but a closed socket alone ends nothing:
   * `res.on('close')` only looks at the lease at once, because closing a laptop must
   * not end the work. This takes the lease away, which is what ends a run, on this
   * instance at once and on any other within two seconds (liveRuns.js). It is also the
   * only way to end a run started by a tab that has since been closed.
   *
   * The lease is taken first, so the run knows why it is being aborted: on this
   * instance that abort closes the provider's socket before this answers; on
   * another, the run reads its lease within `STOP_WATCH_MS` (server/liveRuns.js). A
   * second press is harmless, and so is pressing it when nothing is running.
   */
  api.post(
    '/chats/:id/stop',
    wrap(async (req, res) => {
      const store = getStore();
      if (!(await store.getChat(req.user.id, req.params.id))) {
        return res.status(404).json({ error: 'Chat not found' });
      }
      const stopped = await store.stopChatRun(req.user.id, req.params.id);
      abortHere(req.user.id, req.params.id);
      res.json({ stopped });
    }),
  );

  api.post(
    '/chats/:id/run',
    wrap(async (req, res) => {
      const store = getStore();
      const chatId = req.params.id;

      // Checked before the lock, so somebody else's conversation reads as
      // missing rather than as busy — "already running" would be a small,
      // needless confirmation that it exists.
      const target = await store.getChat(req.user.id, chatId);
      if (!target) {
        return res.status(404).json({ error: 'Chat not found' });
      }
      // A group's conversations run only in its round (routes/bots.js), which posts what each member says.
      if (target.bot_group_id) {
        return res.status(409).json({ error: 'Send this in the group chat on the Bot page.', code: 'group_chat' });
      }
      // The provider of a key just kept on the chat's key card, sent with its Continue (Task 5c): checked as "Use" checks it
      // (`followable`), before any run starts: a provider of one of this account's own keys, never one used only when picked.
      const follow = req.body?.follow ?? null;
      if (follow !== null && !followable(follow, await providerStatus(req.user.id))) {
        return res.status(400).json({ error: translateMessage('A suggestion follows only a provider this account holds a key of its own for, and never one whose models are used only when a person picks them.', languageOf(req)) });
      }

      // A stop a moment ago: what that run had goes in the transcript before this reads it.
      await settledAfterStop(store, req.user.id, chatId);

      /**
       * One agent loop per conversation at a time.
       *
       * Two tabs on the same chat used to start two loops that both appended to
       * the same transcript, and the result was a conversation with its turns
       * shuffled together. The lock is a lease in the database, so it holds
       * across serverless instances as well as tabs.
       *
       * The id comes from the *client*, and that detail is what makes this work
       * on a deployment at all. A hosted run is routinely killed at the function
       * timeout, which means the `finally` below never runs and the lease is
       * still held when the browser reconnects a moment later to continue. With
       * a fresh id per request that reconnect is refused by the lock meant to
       * protect it; with a stable one per *run*, the browser re-enters its own
       * lease and a second tab is still kept out.
       */
      const runId = /^[0-9a-f-]{36}$/i.test(String(req.body?.runId || ''))
        ? req.body.runId
        : crypto.randomUUID();

      /**
       * Which holding of the lease this invocation is.
       *
       * A reconnection with the same `runId` is allowed back in — that is what
       * makes resuming work — but it now *supersedes* the invocation it is
       * replacing rather than joining it. The one it replaced fails its next
       * heartbeat and aborts, so only one loop is ever appending to the
       * transcript. See `claimChatRun`.
       */
      // A guest's one message is counted here, as the turn it asks for (1.36.0, Task 7; owner, 2026-12-01: one message, then
      // sign up): against the guest, its address's day and every guest's day together (freeTier.js GUEST_LIMITS), before
      // anything runs. A second turn of any kind is refused (403 guest_signup): a new message, a retry, an answer to a
      // question card. The counted turn itself, carried on, resumed or reconnected with the same run's id and nothing new
      // (guests.js `sameGuestTurn`), is that turn, and passes uncounted. The model it asked for was held to the free ones
      // by the gate (guests.js).
      let guestTaken = null;
      if (isGuest(req.user) && !(await sameGuestTurn(req.user.id, { runId, chatId, target, body: req.body }))) {
        guestTaken = await takeGuestMessage({ userId: req.user.id, address: addressHash(req) });
        if (!guestTaken.ok) {
          const refused = guestRefusal(guestTaken.cap);
          return res.status(refused.status).json(refused.said);
        }
        await noteGuestTurn(req.user.id, { runId, chatId });
      }
      const runSeq = await store.claimChatRun(req.user.id, chatId, runId);
      if (!runSeq) {
        // Given back, and its turn forgotten too: the note just written would otherwise let the same run's id pass
        // uncounted later while the count reads 0, a second answer (final review L382).
        if (guestTaken?.ok) {
          await guestTaken.giveBack();
          await forgetGuestTurn(req.user.id);
        }
        return res.status(409).json({
          error: 'This conversation is already running somewhere else. Wait for it, or stop it there.',
          code: 'already_running',
        });
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        // Stops Vercel's edge and nginx from buffering the stream into one blob.
        'X-Accel-Buffering': 'no',
      });

      /**
       * Losing the browser is not the same as being told to stop.
       *
       * This used to abort the run the moment the socket closed, which made a
       * refresh — or a phone locking itself, or a laptop lid — destroy work that
       * was minutes in. Every step is already written to the database as it
       * happens, so there was never anything technical stopping the loop from
       * finishing; the connection was simply being read as consent to stop, and
       * what came back on return was a conversation frozen mid-thought.
       *
       * The lease is what actually says whether this run is still wanted.
       * `/stop` clears it, and so does another connection claiming it. So a
       * closed socket now asks that question instead of assuming the answer:
       *
       *   - lease gone      → somebody pressed stop. Abort, immediately.
       *   - lease still ours → they navigated away, or the tab died. Keep going,
       *     keep writing steps, and let the heartbeat notice if that changes.
       *   - lease taken      → a reconnection has superseded this invocation.
       *     Abort, and discard the partial text, which is what 'superseded'
       *     means to the loop.
       *
       * Ours still, under this sequence: nobody has stopped it and nobody has taken
       * it over, so it carries on into a socket nobody is reading; the transcript is
       * the output that matters. A stop arriving after the close is the watch's to
       * notice, in a couple of seconds at most.
       */
      const controller = new AbortController();
      const letGo = holdRun(req.user.id, chatId, controller);
      res.on('close', () => {
        if (!res.writableEnded) void lease.check();
      });

      // The stream's sentences — errors, status lines, a retry's reason — in
      // the language the browser asked for. See server/i18n.
      const language = languageOf(req);
      /**
       * A line of the stream, or nothing if there is nobody to hear it.
       *
       * `writableEnded` alone was enough while a closed socket ended the run.
       * Now that it does not, this function is called for the whole rest of a
       * turn whose reader has gone — and writing to a destroyed socket throws
       * `ERR_STREAM_DESTROYED`, from inside the agent loop, which would turn a
       * refresh into a failed turn. The two extra checks are the ones that
       * describe a connection the client dropped rather than one we closed.
       */
      /** The turn stopped for time and said it is carrying on (agent.js, turnContinue.js). */
      let carryOn = false;
      // What a guest's turn gave it, for giving back a try that got nothing (`answered`, `endedAs`).
      let answered = false;
      let endedAs = null;
      const emit = (event, data) => {
        if (event === 'done' && data?.stop?.continuing) carryOn = true;
        if (event === 'done') endedAs = String(data?.stopReason || '');
        if (gaveSomething(event, data)) answered = true;
        if (res.writableEnded || res.destroyed || res.closed) return false;
        try {
          res.write(`event: ${event}\ndata: ${JSON.stringify(translateEvent(data, language) ?? {})}\n\n`);
          // Somebody's page was there to hear it, as far as a server can tell.
          return true;
        } catch {
          /* the socket went between the check and the write; the step is saved anyway */
          return false;
        }
      };

      /**
       * Idle SSE connections get culled by proxies. The same tick renews the run
       * lease, so a genuinely long turn keeps its claim while a dead one lets go.
       *
       * The watch is how a stop becomes certain rather than likely. Aborting the
       * browser's fetch closes the socket, and `res.on('close')` above catches
       * that — most of the time. Behind a buffering proxy, or on a host that
       * keeps the connection open after the client has gone, it can arrive late
       * or never, and the loop carries on spending money on an answer nobody
       * will read. `/stop` takes the lease away instead, and this notices within
       * `STOP_WATCH_MS`. See server/liveRuns.js.
       */
      const lease = watchLease({ store, userId: req.user.id, chatId, runId, seq: runSeq, controller, onRenew: () => emit('ping', { t: Date.now() }) });

      // Whose turn this is, and which one, on every line the loop emits from
      // here down — including the ones written from inside a tool call.
      annotate({ userId: req.user.id, chatId, runId });
      const started = mark();
      log.info('turn started', { model: req.body?.model || 'default' });

      try {
        await runAgent({
          userId: req.user.id,
          user: req.user,
          chatId,
          modelId: req.body?.model,
          decision: req.body?.decision,
          // The tool-call ids the prompt named when the person answered. A
          // decision is about a specific batch, and until this was sent the
          // server had no way to know whether it still was. See `runAgent`.
          decisionFor: req.body?.decisionFor,
          /**
           * What the person pressed on a question card, if this call is the one
           * resuming a paused question.
           *
           * `{ toolCallId, given: [{ picks, other }] }` — the id is what stops a
           * stale answer from an earlier pause being read as this one's. The
           * labels are checked against the options the model actually offered
           * (see `answerText`), so a hand-made request cannot put words in the
           * user's mouth.
           */
          answers: req.body?.answers,
          // The model was changed while it was writing: the new one carries on. See `withContinuation`.
          handoff: req.body?.handoff === true,
          // The provider of a key just kept on the chat's key card, checked above: the turn answers on that key's pick.
          follow,
          // The address the person is actually using, for any link a tool hands
          // back. The deployment's own idea of its domain can be an old one that
          // no longer answers — a published file's link was built from it and
          // opened a Vercel 404 while the same file shared from the card worked.
          origin: rememberOrigin(req),
          // Roughly where the person is, for "near me" — see whereabouts.js.
          whereabouts: approximateLocation(req.headers),
          // Which computer the browser is sitting at, learned from the worker on
          // that machine. Per request rather than stored: preferences belong to
          // the account, so two machines with the app open would take turns
          // overwriting each other's answer, and both would be wrong half the
          // time. Verified against this account's machines before it is used.
          deviceHint: req.body?.deviceHint,
          emit,
          signal: controller.signal,
          // Near the function's end the turn carries itself on rather than waiting for Continue.
          canContinue: true,
        });
      } catch (err) {
        log.error('turn failed', err, { ms: since(started) });
        // A code the browser acts on, where there is one (`failureEvent`).
        emit('error', failureEvent(err));
        emit('done', { stopReason: 'error' });
      } finally {
        log.info('turn ended', { ms: since(started) });
        lease.stop();
        letGo();
        // Released whatever happened, including an abort — holding the lock
        // after the loop has stopped would lock the user out of their own chat.
        // With the sequence, so a superseded invocation finishing late cannot
        // release the lease the reconnection that replaced it now holds.
        await store.releaseChatRun(req.user.id, chatId, runId, runSeq).catch(() => {});
        // Whatever this run had is written, so whatever was waiting on it may go.
        if (controller.signal.reason !== 'superseded') await store.clearRunStop(req.user.id, chatId).catch(() => {});
        // A guest's try that got no answer, words, thoughts or a step, and ended on a failure or the key card, is given
        // back, so a provider being down does not use up its one message; any of those is an answer had, and is kept.
        if (guestTaken?.ok && !answered && TRY_GIVEN_BACK.has(endedAs || 'error')) {
          await guestTaken.giveBack();
          await forgetGuestTurn(req.user.id);
        }
        // Stopped for time and carrying on: the browser asks again at once; if it does not
        // (closed, gone), the next part starts on its own (turnContinue.js) — only now, with
        // the lease let go, so it can tell a browser that came back from nobody.
        if (carryOn && !controller.signal.aborted) chainTurn({ userId: req.user.id, chatId, runId, afterSeq: runSeq });
        // Earned in this turn: said on the stream while it is open, so the page wears it at once (owner, 2026-11-08).
        const earned = await afterTurn(req.user).catch((err) => {
          log.error('earned things not looked at after a turn', err);
          return null;
        });
        if (earned && !res.writableEnded) emit('earned', earned);
        if (!res.writableEnded) res.end();
      }
    }),
  );


  // ── admin ───────────────────────────────────────────────────────────
  // The router itself, and its guard, are created above mountAccountRoutes.

  /*
   * Whether this site's address is safe from spoofing, checked live (owner, 2026-11-09):
   * DNSSEC, HTTPS and HSTS, the preload list, CAA, and the sending address's email
   * protection. Public facts about this deployment's own address, so any administrator
   * may ask; kept a minute, so pressing it again does not hammer the resolvers.
   */
  let domainSeen = null;
  admin.get(
    '/domain',
    wrap(async (req, res) => {
      if (!domainSeen || Date.now() - domainSeen.at > 60_000) {
        domainSeen = { at: Date.now(), value: checkDomain({ url: process.env.PUBLIC_URL || publicUrlFor(req), mailFrom: emailBackend() === 'console' ? '' : senderAddress() }) };
      }
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(await domainSeen.value);
    }),
  );

  // The models suggested to everyone (recommend.js), with the library to choose them from.
  admin.get(
    '/recommended',
    requirePermission('models'),
    wrap(async (req, res) => {
      const store = getStore();
      const [current, free, paid] = await Promise.all([
        getRecommended(),
        store.listSharedModels({ tier: 'free', sort: 'name', limit: 400 }),
        store.listSharedModels({ tier: 'paid', sort: 'name', limit: 1000 }),
      ]);
      // Which router it is through: the same model is often listed by both.
      const option = (m) => ({ id: m.id, label: m.label || m.model, family: m.family || null, provider: m.provider });
      // Each provider's own models for its pick (owner, 2026-11-30): free ones for the free pick, paid
      // ones for the paid one. Google's are built in: its free tier is every Gemini model but the Pro ones, by the one rule
      // the pick itself and a guest's models are held to (key-guides.js `googleFreeTier`), so the list cannot differ from them.
      // A provider whose keys never say whether they have credit (Google, CoArena) is offered no paid pick: null.
      const byProvider = Object.fromEntries(
        PICK_PROVIDERS.map((provider) => {
          if (provider === 'google') {
            const gemini = CATALOG.filter((m) => m.provider === 'google' && googleFreeTier(m)).map((m) => ({ id: m.id, label: m.label, family: null, provider: 'google' }));
            return [provider, { free: gemini, paid: null }];
          }
          const own = (rows) => suggestable(rows.filter((m) => m.provider === provider)).map(option);
          return [provider, { free: [...(provider === 'openrouter' ? [{ id: 'auto', label: 'Auto', family: null, provider }] : []), ...own(free)], paid: NO_CREDIT_SIGNAL.has(provider) ? null : own(paid) }];
        }),
      );
      res.json({
        current,
        options: {
          free: [{ id: 'auto', label: 'Auto', family: null }, ...suggestable(free).map(option)],
          paid: [...CATALOG.map((m) => ({ id: m.id, label: m.label, family: m.provider })), ...suggestable(paid).map(option)],
          byProvider,
        },
      });
    }),
  );

  // One provider's pick: its free model, and its paid one if any (owner, 2026-11-30). Administrators with
  // the "models" permission only; the checks are the server's own (recommend.js setProviderPick): the
  // provider takes a pick (`PICK_PROVIDERS`, CoArena too since 1.36.1), each model is its own, free for the free pick and
  // paid for the paid.
  admin.put(
    '/recommended/providers/:provider',
    requirePermission('models'),
    wrap(async (req, res) => {
      try {
        const current = await setProviderPick(String(req.params.provider), { free: req.body?.free ?? null, paid: req.body?.paid ?? null });
        // Whoever made the change has nothing to hear about it.
        await markSuggestionSeen(req.user.id, current.version).catch(() => {});
        res.json({ current });
      } catch (err) {
        res.status(err.status || 400).json({ error: translateMessage(clientError(err), languageOf(req)) });
      }
    }),
  );

  admin.put(
    '/recommended',
    requirePermission('models'),
    wrap(async (req, res) => {
      try {
        const current = await setRecommended({ free: req.body?.free, freeSecond: req.body?.freeSecond, freeThird: req.body?.freeThird, paid: req.body?.paid });
        // Whoever made the change has nothing to hear about it.
        await markSuggestionSeen(req.user.id, current.version).catch(() => {});
        res.json({ current });
      } catch (err) {
        res.status(err.status || 400).json({ error: translateMessage(clientError(err), languageOf(req)) });
      }
    }),
  );

  // The owner's word on the v1 envelope: refuse it, or let it in again (secretsCutover.js).
  admin.post(
    '/secrets/refuse-v1',
    wrap(async (req, res) => {
      if (!isOwner(req.user)) return res.status(403).json({ error: 'Only the owner of this deployment can change how stored credentials are opened.' });
      if (typeof req.body?.on !== 'boolean') return res.status(400).json({ error: 'Say on: true or on: false.' });
      const value = await setRefuseV1(req.body.on);
      await audit(req, req.user.id, 'secrets_policy_changed', { refuseV1: value.on });
      res.json({ refuseV1: value, secrets: await cutoverStatus() });
    }),
  );

  // How much of each free allowance this deployment has used this period (freeTier.js).
  admin.get(
    '/free-tier',
    requirePermission('free_tier'),
    wrap(async (req, res) => {
      // Firecrawl's own count beside ours: its cycle need not start on the 1st (firecrawl.js).
      // And the id of the key that seals stored credentials here — a hash, never the key —
      // which `npm run secrets:reseal -- --apply` must be given (scripts/reseal-secrets.mjs).
      let encryptionKeyId = null;
      try {
        encryptionKeyId = currentKeyId();
      } catch {
        /* no key here is said by the startup check */
      }
      // And where the move off the v1 envelope is (secretsCutover.js) — counts only.
      const secrets = await cutoverStatus().catch(() => null);
      // Tavily's and Firecrawl's own figures for each key, asked before the report is built from them
      // (each at most every 5 and 2 minutes) — this page is where they are asked, never a person's call.
      await refreshLive();
      const report = await freeTierReport();
      // What each provider says of the deployment's own key, and any refusal of its account (usageReport.js).
      const providers = await deploymentFigures().catch(() => []);
      res.json({ ...report, providers, tavilyHint: await tavilyHint(report), firecrawl: await firecrawlAccount().catch(() => null), encryptionKeyId, secrets, owner: isOwner(req.user) });
    }),
  );

  // Guests (1.36.0, Task 7): whether they are on, and why; the switch that turns them off or on at once, over what the
  // server's settings say (GUEST_MODE, and Turnstile's two keys, without which nothing can let a guest in); the limits;
  // and the day so far: guests' messages, and guests turned away by the check that they are a person or by a limit.
  // Administrators who manage people or the free allowances; a guest or an ordinary account is refused (requireAdmin).
  // The page's control is Task 8's.
  const guestsNow = async () => ({
    on: await guestModeOn(),
    choice: await guestModeChoice().catch(() => null),
    // What the server's settings say on their own (GUEST_MODE with Turnstile), and whether Turnstile's keys are set at all.
    settings: guestModeFromEnv(),
    turnstile: turnstileConfigured(),
    limits: GUEST_LIMITS,
    today: { ...(await guestDay()), guests: await getStore().countGuests().catch(() => null) },
  });
  admin.get(
    '/guests',
    requirePermission('users', 'free_tier'),
    wrap(async (req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(await guestsNow());
    }),
  );
  admin.put(
    '/guests',
    requirePermission('users', 'free_tier'),
    wrap(async (req, res) => {
      const on = body(req).on;
      if (on !== true && on !== false && on !== null) return res.status(400).json({ error: 'Say on: true, on: false, or on: null to follow the server\'s settings.' });
      await setGuestMode(on, req.user.id);
      await audit(req, req.user.id, 'guest_mode_changed', { on });
      res.json(await guestsNow());
    }),
  );

  /**
   * "Check again now" on a provider whose account refused the deployment's key (freeTier.js): the
   * refusal is cleared, so the next free turn asks it, and the key itself is checked where its
   * provider can be asked. The owner's, as checking any key is, and counted: each is a call to the provider.
   */
  admin.post(
    '/provider-keys/:provider/check',
    requireOwner,
    wrap(async (req, res) => {
      const provider = String(req.params.provider);
      const entry = openAiCompatibleIds().includes(provider) ? providerEntry(provider) : null;
      const key = entry && process.env[entry.envKey];
      if (!key) return res.status(404).json({ error: 'No such key.' });
      const counted = await getStore().hitRateLimit(`provider-key:${req.user.id}`, KEY_TRIES_PER_HOUR, 60 * 60_000);
      if (!counted.allowed) {
        res.set('Retry-After', String(Math.ceil(counted.retryAfterMs / 1000)));
        return res.status(429).json({ error: 'You have tried a lot of keys in the last hour. Try again a little later.' });
      }
      const checked = await inspectKey(provider, key);
      // OpenRouter says whether the key has bought credit: kept for the guests' daily share (freeTier.js `freeModelDaily`).
      if (provider === 'openrouter' && checked.ok && typeof checked.paid === 'boolean') await noteSharedOpenRouterPaid(key, checked.paid);
      const refused = await clearKeyRefused(provider);
      // Held back as spent: until the date its provider gave, which asking again cannot change and is said; a date this
      // app fell back on is let go, and the next free turn asks.
      const spent = await spentMark(provider, key);
      const letGo = !!spent && !spent.stated && (await clearSpent(provider));
      await audit(req, req.user.id, 'provider_key_checked', { provider });
      res.json({ cleared: refused || letGo, ok: checked.ok, ...(checked.why ? { why: checked.why } : {}), ...(spent?.stated ? { heldUntil: spent.until.toISOString() } : {}) });
    }),
  );

  /**
   * The keys of the deployment's services (keyPool.js): the owner's alone to add, check,
   * remove or choose the paid one. A key is tried with its service before it is kept, sealed
   * with its service and id, and never sent back: every answer and audit row carries its last
   * four characters (`hint`) and nothing else.
   */
  const KEY_TRIES_PER_HOUR = 20;
  const PAST_FREE = 'Billing past the free amount is what the paid key and its monthly cap are for.';
  admin.post(
    '/service-keys',
    requireOwner,
    wrap(async (req, res) => {
      const store = getStore();
      const service = String(body(req).service ?? '');
      const spec = isPooled(service) ? POOLED[service] : null;
      const key = typeof body(req).key === 'string' ? body(req).key.trim() : '';
      if (!spec) return res.status(400).json({ error: 'That service does not take keys here.' });
      // E2B's machines are made with the key in the environment (e2b.js `connection`): a stored one would never be used.
      if (service === 'e2b') return res.status(400).json({ error: "This service takes one key, from the server's settings." });
      if (!key) return res.status(400).json({ error: 'Paste the key to add.' });
      // The environment's key is key 1 of its service already, not a second key (final review, 2026-11-13).
      if (key === envKeyOf(service)) return res.status(409).json({ error: 'That key is already in this service.' });
      const label = typeof body(req).label === 'string' && body(req).label.trim() ? body(req).label.trim().slice(0, 60) : null;
      const ceiling = body(req).ceiling == null || body(req).ceiling === '' ? null : Number(body(req).ceiling);
      if (ceiling !== null && !(Number.isFinite(ceiling) && ceiling > 0)) return res.status(400).json({ error: 'A ceiling is a number above zero.' });
      // The environment's key is one of the service's keys, and stored ones are counted as they are in the database.
      const held = (await store.listServiceKeys(service)).length + (envKeyOf(service) ? 1 : 0);
      if (held >= spec.maxKeys) {
        return res.status(400).json({ error: spec.maxKeys === 1 ? 'This service takes one key.' : `This service already has ${spec.maxKeys} keys.` });
      }
      // A free ceiling is for the free amount: past it is billing, and that is what the paid key and its
      // monthly cap are for (security review M1, 2026-11-13). The service's default, or 95% of the plan it reports.
      // Refused before any call is made where the default is the limit, so a wrong ceiling costs no try.
      if (ceiling !== null && !readsPlan(service) && ceiling > (await freeAmountOf(service, key))) return res.status(422).json({ error: PAST_FREE });
      // Each try is a call to the provider, so tries are counted before it is made.
      const counted = await store.hitRateLimit(`service-key:${req.user.id}`, KEY_TRIES_PER_HOUR, 60 * 60_000);
      if (!counted.allowed) {
        res.set('Retry-After', String(Math.ceil(counted.retryAfterMs / 1000)));
        return res.status(429).json({ error: 'You have tried a lot of keys in the last hour. Try again a little later.' });
      }
      const checked = await checkKey(service, key);
      const said = /** @type {{ reason?: string, plan?: string }} */ (checked);
      if (!checked.ok) {
        const error =
          said.reason === 'template' ? 'The Ephapse template is not built in this E2B account.'
          : said.reason === 'unreachable' ? `${spec.label} could not be reached to check it — try again.`
          : `${spec.label} refused this key.`;
        return res.status(422).json({ error });
      }
      // Past the plan a provider reports is only known once the key is read, so that check comes after it.
      if (ceiling !== null && readsPlan(service) && ceiling > (await freeAmountOf(service, key))) return res.status(422).json({ error: PAST_FREE });
      const id = crypto.randomUUID();
      const hint = key.slice(-4);
      try {
        await store.addServiceKey({ id, service, sealed: encryptSecret(key, serviceKeyContext(service, id)), fingerprint: sha256(`${service}:${key}`), hint, label, ceiling, addedBy: req.user.id });
      } catch (err) {
        if (err?.code === 'duplicate') return res.status(409).json({ error: 'That key is already in this service.' });
        throw err;
      }
      await bumpKeysVersion();
      await audit(req, req.user.id, 'service_key_added', { service, hint });
      res.status(201).json({ id, hint });
    }),
  );

  // Declared before the `:id` routes: "paid" is not a key.
  admin.put(
    '/service-keys/paid',
    requireOwner,
    wrap(async (req, res) => {
      const service = String(body(req).service ?? '');
      const keyId = body(req).keyId == null ? null : String(body(req).keyId);
      if (!isPooled(service)) return res.status(400).json({ error: 'That service does not take keys here.' });
      const capMonthly = body(req).capMonthly == null ? null : body(req).capMonthly;
      try {
        await setPaidKey(service, keyId, capMonthly);
      } catch (err) {
        if (err?.code === 'invalid') return res.status(400).json({ error: translateMessage(clientError(err), languageOf(req)) });
        throw err;
      }
      const paid = await paidKeyOf(service);
      const hint = paid ? (await keysFor(service, { fresh: true })).find((one) => one.id === paid.keyId)?.hint ?? '' : '';
      await audit(req, req.user.id, 'service_paid_key_set', { service, hint, capMonthly: paid?.capMonthly ?? null });
      res.json({ paid });
    }),
  );

  admin.delete(
    '/service-keys/:id',
    requireOwner,
    wrap(async (req, res) => {
      const store = getStore();
      const row = (await store.listServiceKeys()).find((one) => String(one.id) === req.params.id);
      if (!row) return res.status(404).json({ error: 'No such key.' });
      // A removed key is no longer the paid one: a choice pointing at nothing would spend nothing and say nothing.
      if ((await paidKeyOf(row.service))?.keyId === String(row.id)) await setPaidKey(row.service, null);
      await store.deleteServiceKey(row.id);
      await bumpKeysVersion();
      await audit(req, req.user.id, 'service_key_removed', { service: row.service, hint: row.hint });
      res.json({ ok: true });
    }),
  );

  admin.post(
    '/service-keys/:id/check',
    requireOwner,
    wrap(async (req, res) => {
      const store = getStore();
      const asked = String(req.params.id);
      const service = asked.startsWith('env:') ? asked.slice(4) : (await store.listServiceKeys()).find((one) => String(one.id) === asked)?.service;
      const keyId = asked.startsWith('env:') ? 'env' : asked;
      // The key object, not its id, goes to markKey: it can scrub and hint without a snapshot.
      const key = service && isPooled(service) ? (await keysFor(service, { fresh: true })).find((one) => one.id === keyId) : null;
      if (!key?.key) return res.status(404).json({ error: 'No such key.' });
      const counted = await store.hitRateLimit(`service-key:${req.user.id}`, KEY_TRIES_PER_HOUR, 60 * 60_000);
      if (!counted.allowed) {
        res.set('Retry-After', String(Math.ceil(counted.retryAfterMs / 1000)));
        return res.status(429).json({ error: 'You have tried a lot of keys in the last hour. Try again a little later.' });
      }
      const checked = await checkKey(service, key.key);
      const said = /** @type {{ reason?: string, plan?: string }} */ (checked);
      let state = key.state;
      if (checked.ok) {
        // A spent key checks as good, so only one set aside as refused is let back in by this.
        if (state === 'invalid') {
          await markKey(service, key, 'ok');
          state = 'ok';
        }
      } else if (said.reason === 'refused') {
        await markKey(service, key, 'invalid', { error: 'HTTP 401' });
        state = 'invalid';
      }
      if (state !== key.state) await bumpKeysVersion();
      res.json({ ok: checked.ok, state, ...(checked.ok ? {} : { reason: said.reason }), ...(checked.ok && said.plan ? { plan: said.plan } : {}) });
    }),
  );

  admin.get(
    '/users',
    requirePermission('users', 'delete_users'),
    wrap(async (req, res) => {
      // `permissions` is the server's word for what each account may do (a list stored as text, or none stored, included): the
      // Administration page draws its boxes from it and never from the raw column.
      const store = getStore();
      const withPermissions = (list) => list.map((u) => ({ ...u, permissions: permissionsOf(u) }));
      if (req.query.role === 'admin') return res.json({ users: withPermissions(await store.listAdmins()) });
      // The owner's search for someone to make an administrator: a few columns, twenty at most, never the whole list.
      if (req.query.q !== undefined) {
        const text = String(req.query.q).trim().slice(0, 100);
        return res.json({ users: await store.findUsers({ q: text, limit: 20 }) });
      }
      // No page asked for: the whole list, as before the Users page was paged.
      if (req.query.page === undefined && req.query.size === undefined) return res.json({ users: withPermissions(await store.listUsers()) });
      // Clamped here, not refused: the numbers come straight from the address bar.
      const clamp = (v, lo, hi, fallback) => (Number.isFinite(Number(v)) && v !== '' ? Math.min(hi, Math.max(lo, Math.trunc(Number(v)))) : fallback);
      const page = clamp(req.query.page, 1, 1e6, 1);
      const size = clamp(req.query.size, 1, 50, 20);
      const found = await store.listUsersPage({ page, size });
      res.json({ users: withPermissions(found.users), total: found.total, page, size });
    }),
  );

  /**
   * Make an administrator, or change what one may do. The owner's alone: everyone
   * else's powers come from here, so nobody else may reach it. What is stored is
   * the known names out of what was sent, and at least one: an administrator who
   * may do nothing is a person who cannot find out why the page is empty.
   */
  admin.put(
    '/admins/:id',
    requireOwner,
    wrap(async (req, res) => {
      const store = getStore();
      const target = await store.getUserById(req.params.id);
      if (!target || isGuest(target)) return res.status(404).json({ error: 'No such account.' });
      if (isOwner(target)) return res.status(400).json({ error: 'The owner holds every permission already.' });
      const permissions = cleanPermissions(body(req).permissions);
      if (!permissions.length) return res.status(400).json({ error: 'Choose at least one thing this administrator may do.' });
      await store.setAdminPermissions(target.id, permissions);
      // An account's MCP connections are decided as they start. Its powers just changed.
      forgetMcp(target.id);
      // An administrator may spend the shared model keys: from its next turn, not half a minute on.
      forgetSharedModelRule(target.id);
      await audit(req, req.user.id, 'admin_changed', { target: target.id, permissions });
      res.json({ ok: true, permissions });
    }),
  );

  /**
   * Hand the deployment to another administrator. The owner's powers are not a list
   * anybody can be given by accident, so this is the only way they move: chosen, by
   * the owner, and said in the security record. The old owner stays an administrator
   * with every permission, and loses what only the owner has.
   */
  admin.post(
    '/admins/:id/owner',
    requireOwner,
    wrap(async (req, res) => {
      const store = getStore();
      const target = await store.getUserById(req.params.id);
      if (!target || isGuest(target)) return res.status(404).json({ error: 'No such account.' });
      if (target.role !== 'admin' || target.suspended_at || target.id === req.user.id) {
        return res.status(400).json({ error: 'The deployment can only be handed to another active administrator.' });
      }
      await store.transferOwnership(req.user.id, target.id);
      forgetMcp(req.user.id);
      forgetMcp(target.id);
      await audit(req, req.user.id, 'owner_transferred', { target: target.id });
      res.json({ ok: true });
    }),
  );

  /** No longer an administrator. Their account stays, as an ordinary one. */
  admin.delete(
    '/admins/:id',
    requireOwner,
    wrap(async (req, res) => {
      const store = getStore();
      const target = await store.getUserById(req.params.id);
      if (!target || isGuest(target)) return res.status(404).json({ error: 'No such account.' });
      if (isOwner(target)) return res.status(400).json({ error: 'The owner cannot be removed as an administrator.' });
      await store.setUserRole(target.id, 'user');
      forgetMcp(target.id);
      // No longer an administrator, nor one who may spend the shared model keys: from its next turn.
      forgetSharedModelRule(target.id);
      await audit(req, req.user.id, 'admin_removed', { target: target.id });
      res.json({ ok: true });
    }),
  );


  admin.patch(
    '/users/:id',
    requirePermission('users'),
    wrap(async (req, res) => {
      // Express 5 leaves `req.body` undefined when no JSON body arrived, and
      // `'suspended' in undefined` is a TypeError, not a false — which turned a
      // bodyless PATCH into a 500 rather than a no-op.
      const patchBody = body(req);

      // Guard against an admin locking themselves out or demoting the last one.
      if (req.params.id === req.user.id && ('suspended' in patchBody || patchBody.role === 'user')) {
        return res.status(400).json({ error: 'You cannot suspend or demote yourself.' });
      }
      // Who may be touched, before anything about what to change. A role is the
      // owner's to give, here as under /admins, and the owner's own is not for anyone.
      const target = await getStore().getUserById(req.params.id);
      if (!target || isGuest(target)) return res.status(404).json({ error: 'No such account.' });
      // An administrator's own limit is the owner's to lift, as theirs is to set.
      const mayChange = req.params.id === req.user.id ? isOwner(req.user) : mayActOn(req.user, target);
      if (!mayChange) {
        return res.status(403).json({ error: 'Only the owner can change another administrator, and nobody can change the owner.' });
      }
      // One door for making an administrator, which asks what they may do. A role set
      // here left the list empty, which reads as every permission.
      if ('role' in patchBody) {
        return res.status(isOwner(req.user) ? 400 : 403).json({ error: isOwner(req.user) ? 'Choose what an administrator may do under Settings → People.' : 'Only the owner of this deployment can do that.' });
      }
      const patch = {};
      if ('name' in patchBody) patch.name = String(patchBody.name).trim();
      if ('suspended' in patchBody) patch.suspended = !!patchBody.suspended;
      if ('monthlyTokenLimit' in patchBody) {
        const limit = Number(patchBody.monthlyTokenLimit);
        // 0 or blank means "no limit for this person".
        patch.monthlyTokenLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : null;
      }
      const updated = await getStore().updateUser(req.params.id, patch);
      if (!updated) return res.status(404).json({ error: 'No such account.' });
      res.json({ ok: true });
    }),
  );

  admin.delete(
    '/users/:id',
    requirePermission('delete_users'),
    wrap(async (req, res) => {
      if (req.params.id === req.user.id) {
        return res.status(400).json({ error: 'You cannot delete your own account.' });
      }
      const target = await getStore().getUserById(req.params.id);
      if (isGuest(target)) return res.status(404).json({ error: 'No such account.' });
      if (target && !mayActOn(req.user, target)) {
        return res.status(403).json({ error: 'Only the owner can change another administrator, and nobody can change the owner.' });
      }
      await forgetMachine(req.params.id);
      await getStore().deleteUser(req.params.id);
      res.json({ ok: true });
    }),
  );

  /**
   * Take a shared skill off Discover, or put it back (owner, 2026-11-09) — under
   * Manage people, the permission that already covers what people do here. It is
   * gone at once for everyone who added it, who are told it was taken off; its
   * author keeps it, and sees that it was. In the administrator's security record.
   */
  admin.patch(
    '/skills/:id',
    requirePermission('users'),
    wrap(async (req, res) => {
      const { hidden } = body(req);
      if (typeof hidden !== 'boolean') return res.status(400).json({ error: 'Say whether to hide it: hidden true or false.' });
      const row = await getStore().hideSharedSkill(req.params.id, hidden);
      if (!row) return res.status(404).json({ error: 'No shared skill has that id.' });
      await audit(req, req.user.id, hidden ? 'admin_skill_hidden' : 'admin_skill_shown', { skill: row.id, author: row.user_id });
      res.json({ ok: true, hidden: !!row.hidden_at });
    }),
  );

  mountThemeRoutes({ api, admin, wrap, audit });
  api.use('/admin', admin);
  /*
   * The bundled fonts a workbook is drawn with, for a browser with no Calibri. Named
   * from a fixed list, never a path, and open to anybody: they are freely licensed.
   */
  app.get('/api/office-fonts/:name', (req, res) => {
    if (!['Carlito-Regular.ttf', 'Carlito-Bold.ttf', 'Carlito-Italic.ttf'].includes(req.params.name)) return res.status(404).json({ error: 'Not found' });
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.type('font/ttf');
    res.sendFile(fileURLToPath(new URL(`./assets/fonts/${req.params.name}`, import.meta.url)));
  });
  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // A theme's own files, out of public/ so one not out yet is nobody's but an administrator's.
  mountSceneAssets(app, { wrap });

  // ── static frontend ─────────────────────────────────────────────────
  /**
   * Revalidate rather than cache blind.
   *
   * There is no build step here, so no filename hashing to make a stale asset
   * impossible. With a flat one-hour cache the browser would happily pair a
   * freshly-fetched index.html with an hour-old app.js — and a script wiring an
   * element the new markup no longer has throws at load, leaving a blank page.
   * ETags make each request a cheap 304 instead, and a mismatch cannot happen.
   *
   * On Vercel this code does not serve the frontend at all: `public/` goes to
   * the CDN, where each deployment is atomic and immutable.
   */
  app.use(express.static(WEB_DIR, { extensions: ['html'], maxAge: 0, etag: true }));
  app.get(/.*/, (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(WEB_DIR, 'index.html'));
  });

  // Four arguments, and `next` is unused on purpose: Express identifies an error
  // handler by its arity, so dropping the parameter turns this into ordinary
  // middleware that never runs.
  app.use((err, req, res, next) => {
    /**
     * Through the trace logger, not straight to the console.
     *
     * This is the last place an unhandled failure is seen, and it was the one
     * place that threw away the request id. Every other record in a request
     * carries it — `emit` reads it out of the AsyncLocalStorage this file sets
     * up at the top — so the 500 was the single line you could not join to the
     * turn that produced it, which is exactly the line you are looking for.
     *
     * `log.error` also unpacks the error rather than stringifying it, so the
     * name, the status and the first line of the stack are separately
     * searchable instead of buried in one string.
     */
    log.error('unhandled error', err, { method: req.method, path: req.path });
    if (res.headersSent) return res.end();
    // A full account (owner, 2026-11-13): its own status and code, and words written for the person.
    if (err instanceof StorageFull) return res.status(422).json({ error: clientError(err), code: err.code });
    // A file storage could not read or reach (final review I-6): its own sentence and status, from any
    // route, never a generic 500. translateErrors puts the sentence in the reader's language.
    if (isStorageError(err)) return res.status(err.status).json({ error: clientError(err) });
    // A setting this deployment was set up without: 503, naming it (api-conventions). The sentence is the server's own.
    if (err?.missingSetting && Number(err.status) === 503) return res.status(503).json({ error: clientError(err), code: 'not_configured' });
    // The request's own fault, which the body parser marks `expose` with a 4xx —
    // too large, not JSON — is said as that (CODE-078): "try again" cannot help.
    const status = Number(err?.status);
    if (err?.expose && status >= 400 && status < 500) {
      return res.status(status).json({ error: BODY_REFUSED[err.type] || clientError(err) });
    }
    // Anything else is never the error's own words (CODE-076): what reaches here
    // was not written for the person — a TypeError, a file path — and it is in
    // the log above.
    res.status(500).json({ error: SERVER_TROUBLE });
  });

  return app;
}

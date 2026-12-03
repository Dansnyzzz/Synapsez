import { api, runAgent, markSignedIn, onGuestOff } from './api.js';
import { startInsights } from './insights.js';
import { follow, answerOwnership, someoneElseIsRunning } from './mirror.js';
import { createRuns } from './runs.js';
import { makeResizable } from './resize.js';
import { wireCopyButtons, wireMedia, escapeHtml } from './markdown.js';
import { cleanHtml, forWord, writeRich } from './clipboard.js';
import { createQuestionCard } from './question.js';
import { createRail } from './rail.js';
import { setCitationEvidence } from './cite.js';
import {
  assistantMessage,
  userMessage,
  quietRunFold,
  statusLine,
  toast,
  summariseToolInput,
  revealInStrip,
  stopNote,
  markdownOf,
  fillBubble,
  sentFiles,
  settleHeldDrawings,
} from './render.js';
import { pastedExcerpt, showStoredPasted } from './pasted.js';
import { newestOnly } from './serial.js';
import { createModelBrowser } from './models.js';
import { createScreen } from './screen.js';
import { createViewer } from './viewer.js';
import { shouldAutoPreview } from './autopreview.js';
import { createPages } from './pages.js';
import { createAutoBadge, readAutoHash, lastAutoTab } from './automations.js';
import { createBotPage, readBotsHash } from './bots.js';
import { createProjectPage } from './project-page.js';
import { t, applyI18n, adoptLanguage, setLanguage, currentLanguage, LANGUAGES, localeTag } from './i18n.js';
import { createOnboarding } from './onboarding.js';
import { GUIDES } from './onboarding-keys.js';
import { keyCard, retire as retireKeyCard, CANT_RUN_REASONS } from './key-card.js';
import { hintText } from './key-hint.js';
import { uncheckedNote } from './key-saved.js';
import { humanSize, localMoment, localTimes, turnCost } from './format.js';
import { normalisePlan, planItemHtml } from './plan.js';
import { planWindow, samePlan } from './plan-window.js';
import { createUploadsView } from './uploads-view.js';
import { createAttachments } from './attachments.js';
import { openPlusMenu, closePlus } from './plus-menu.js';
import { openAccountMenu, paintAccount, paintPlan, shortcutFor, renderShortcuts } from './account-menu.js';
import { createPlansSheet } from './billing-plans.js';
import { createBillingPanel } from './billing-panel.js';
import { createBillingAdmin } from './billing-admin.js';
import { createUsersDialog, userRowsHtml, wireUserRows } from './users-dialog.js';
import { planName } from './billing-format.js';
import { createUsagePanel } from './usage-panel.js';
import { createThemes } from './themes-panel.js';
import { createThemePicker } from './theme-picker.js';
import { latestOnly } from './latest.js';
import { createRanking } from './ranking-panel.js';
import { createMascot, MASCOT_STATES } from './mascot.js';
import { createUsageAlert } from './usage-alert.js';
import { createCustomize, openMenu as openPopoverMenu } from './customize.js';
import { createSkillEditor, forgetLocalDrafts } from './skills-editor.js';
import { serversInConfig } from './mcp-config.js';
import { paintConnectorButton } from './cards.js';
import { createYourData } from './your-data.js';
import { createCloakPage } from './cloak.js';
import { createFeedback, renderFeedbackList, transcriptLines, answerLines } from './feedback.js';
import { createAnswerFeedback } from './answer-feedback.js';
import { CONNECTOR_BY_ID } from './connector-catalog.js';
import { createChangelog, appVersion } from './changelog.js';
import { contextPanel, clearedLine } from './context-panel.js';
import { createModelNews } from './model-news.js';
import { createTwoFactor } from './two-factor.js';
import { createPrivacy } from './privacy.js';
import { createFreeAllowances } from './free-allowances.js';
import { watchSelects } from './picker.js';
import { PROVIDER_FACTS, FACT_OF } from './provider-facts.js';
import { createGuestView, guestDoorOpen, guestMayPick, guestRefusal, carriedLines, isGuest as isGuestUser } from './guest.js';
import { createGuestSwitch } from './guests-admin.js';

// Before anything is drawn. The language is guessed from storage and the browser
// at module load, so the first paint is already right rather than a page of
// English that corrects itself a moment later.
applyI18n();
watchSelects();
// The header title belongs to the script (it becomes the conversation's name),
// so it is not a data-i18n node — but before any chat opens it says "New chat".
document.getElementById('chat-title').textContent = t('nav.newChat');

/**
 * Opens a document, a spreadsheet, a deck or a running page without leaving the
 * conversation. An edit made in there changes a real file, so whatever is
 * listing files is told to look again.
 */
const viewer = createViewer({
  onChange: () => {
    if (pages.showing() === 'artifacts') pages.refresh();
  },
  /**
   * The rail holds one thing at a time.
   *
   * Opening a file has to open the rail if it was closed — otherwise pressing
   * a document does nothing visible — and has to hide the plan while it is
   * there, because a document and a checklist stacked in a 380px column is
   * neither of them.
   */
  onOpen: () => {
    if (pages.taskPaneOpen()) pages.closeTaskPane();
    // Borrowed, not simply opened: closing the file gives the panel back the
    // way it was found — shut if it was shut, on the progress view if that was
    // showing — instead of always leaving it open behind the file.
    borrowDetail();
    document.getElementById('app').classList.add('is-filepane');
  },
  onClose: () => {
    document.getElementById('app').classList.remove('is-filepane');
    returnDetail();
  },
});

/** One message's files, in a window of their own. See uploads-view.js. */
const uploadsView = createUploadsView();

/**
 * What this conversation was given, what it made and what it is working from,
 * under the plan in the side panel. See rail.js.
 */
const rail = createRail({
  // A guest has no connectors, skills or servers of its own, and is refused the lists (server/guests.js): its context
  // is empty, and nothing is asked.
  api: {
    ...api,
    connectors: () => (guestNow() ? Promise.resolve({ connectors: [] }) : api.connectors()),
    skills: () => (guestNow() ? Promise.resolve({ skills: [], added: [] }) : api.skills()),
    mcpServers: () => (guestNow() ? Promise.resolve({ servers: [] }) : api.mcpServers()),
  },
  openFile: (file) => viewer.open(file),
  openSettings: (tab) => openSettings(tab),
  openPane: (title, html) => openToolPane(title, html),
  openUploads: (files, returnTo) => uploadsView.open(files, returnTo),
});

/**
 * Whether the side area was open before a panel borrowed it — null while
 * nothing has. A task or a tool opens the area to show itself; closing it used
 * to leave the area open on the plan underneath, so it took two closes to get
 * back to where you were. It is now handed back as it was found.
 */
let detailBefore = null;
function borrowDetail() {
  if (detailBefore === null) detailBefore = $('app').classList.contains('is-detail');
  setDetail(true);
}
function returnDetail() {
  if (detailBefore === false) setDetail(false);
  detailBefore = null;
}

/**
 * What one tool did, in the side panel over the plan — the same place a task
 * opens, and it gives the panel back when closed.
 */
function openToolPane(title, html) {
  if (pages.taskPaneOpen()) pages.closeTaskPane();
  $('toolpane-title').textContent = title;
  $('toolpane-body').innerHTML = html;
  if ($('toolpane').hidden) toolPaneReturn = document.activeElement;
  $('toolpane').hidden = false;
  viewer.close();
  borrowDetail();
  $('app').classList.add('is-taskpane');
  // A keyboard user is taken to what just opened, not left to find it.
  $('toolpane').focus();
}
/** Where focus was before the pane opened, so closing it can give it back. */
let toolPaneReturn = null;
function closeToolPane() {
  if ($('toolpane').hidden) return;
  const pane = $('toolpane');
  const hadFocus = pane.contains(document.activeElement);
  pane.hidden = true;
  $('toolpane-body').innerHTML = '';
  if (!pages.taskPaneOpen()) {
    $('app').classList.remove('is-taskpane');
    returnDetail();
  }
  if (hadFocus && toolPaneReturn?.isConnected) toolPaneReturn.focus();
  toolPaneReturn = null;
}
// Not $(): this runs before that helper is declared further down.
document.getElementById('toolpane-close')?.addEventListener('click', closeToolPane);
document.getElementById('toolpane')?.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.stopPropagation();
    closeToolPane();
  }
});
/** Redraw the panel sections for whatever conversation is on screen. */
const renderRail = () => {
  rail.render(state).catch(() => {});
};

/**
 * What the conversation on screen had in front of it, for the citation check
 * (cite.js): every file sent, made or on the project's shelf, and the text of
 * everything asked and every tool call and result.
 *
 * Remembered until one of its inputs changes. A long conversation opened from
 * the list audits every reply as it is drawn, and joining the whole transcript
 * again for each one would be quadratic in its length.
 */
let evidenceMemo = { key: null, value: null };
setCitationEvidence(() => {
  const shelf = rail.knownSources(state.project?.id || state.pendingProject?.id || null);
  // A live call's result is written into its entry in place, so the lengths are
  // part of the key too.
  const liveSize = (state.liveTools || []).reduce((n, c) => n + String(c.content || '').length, 0);
  const key = [state.transcript, state.files, state.liveTools, state.liveTools?.length, liveSize, state.sentFiles, state.sentTexts, shelf];
  if (evidenceMemo.key && key.every((part, i) => part === evidenceMemo.key[i])) return evidenceMemo.value;

  const names = [...(state.sentFiles || []), ...(state.files || []).map((f) => f.name)];
  const parts = [...(state.sentTexts || [])];
  for (const m of state.transcript || []) {
    for (const a of m.attachments || []) names.push(a.name);
    if (m.role === 'user') parts.push(m.text || '');
    if (m.role === 'tool') for (const r of m.results || []) parts.push(String(r.content || ''));
    for (const c of m.toolCalls || []) parts.push(JSON.stringify(c.input || {}));
  }
  for (const c of state.liveTools || []) parts.push(JSON.stringify(c.input || {}), String(c.content || ''));
  // The shelf not being loaded yet means "unknown", not "empty".
  const value = { files: shelf === null ? null : [...names, ...shelf.map((f) => f.name)], text: parts.join('\n') };
  evidenceMemo = { key, value };
  return value;
});

// Named to avoid shadowing the global window.screen.
const screenPanel = createScreen();

/**
 * The guide, shown once to a new account and opened again from the account menu's
 * "Quick start": the key first, then the model picked for it (owner, 2026-11-30).
 *
 * Wired here rather than inside `start()` because the callbacks reach into the
 * app — the key settings, the model picker, the composer — and those are the
 * things it exists to point at.
 */
const onboarding = createOnboarding({
  providers: () => state.boot?.providers || {},
  recommended: () => state.boot?.recommended || null,
  // The model suggested for this account's keys (recommend.js suggestionFor), sent by the
  // bootstrap and again by every key kept (`takeKey`).
  suggestion: () => state.boot?.suggestion || null,
  // Whose newest free model this account runs until it picks one, where nothing suggested runs on its keys (settings.js
  // getPrefs `newestFreeOf`): step 2 says so, and says nothing is chosen where nothing is.
  newestFree: () => state.boot?.prefs?.newestFreeOf || null,
  currentModel: () => state.model,
  models: (params) => api.models(params),
  addKey: (provider, key) => takeKey(provider, key),
  useModel: (id) => chooseModel(id),
  onTryPrompt: (text) => setComposerText(text),
  // The five levels as the menu beside Send names and describes them.
  policies: () => POLICIES.map((id) => ({ id, label: POLICY_LABEL(id), hint: POLICY_HINT(id) })),
  // Step 2 passed with Continue once, on the account: the tabs past it open from then on (fix round 1, C).
  passed: () => !!state.boot?.prefs?.guidePassed,
  onPassed: () => {
    if (state.boot?.prefs) state.boot.prefs.guidePassed = true;
    api.savePrefs({ guidePassed: true }).catch(() => {
      /* the tabs open again once step 2 is passed next time */
    });
  },
  // Nothing to persist here: the guide is marked as seen the moment it opens, not
  // when it is finished. See `markOnboarded`.
  onFinish: () => {},
  // A guest's key step is the way to an account (1.36.0).
  guest: () => guestNow(),
  onSignUp: () => toGate('signup'),
});

/**
 * Remember that the guide has been shown — at the moment it opens.
 *
 * Recording it on *finish* was wrong, and wrong in the way that shows up in real
 * use: leaving halfway, or simply reloading the page, meant it had never finished,
 * so it opened again on the next visit. Somebody who has read enough of it to
 * close it has been shown it, and being shown it twice is the failure this is
 * meant to avoid.
 *
 * On the account rather than in local storage, so it does not reappear on their
 * phone. If the write fails the guide comes back next time, which is the right way
 * round for a failure nobody noticed.
 */
function markOnboarded() {
  if (state.boot.prefs.onboarded) return;
  state.boot.prefs.onboarded = true;
  api.savePrefs({ onboarded: true }).then(
    (prefs) => {
      state.boot.prefs = prefs;
    },
    () => {
      /* it will be offered once more, which is better than never being offered */
    },
  );
}

const $ = (id) => document.getElementById(id);

const state = {
  boot: null,
  chats: [],
  chatId: null,
  model: null,
  /** The project this conversation belongs to, when it belongs to one. */
  project: null,
  /** How full the model's window is, as last measured by the server. */
  context: null,
  /** Documents the assistant has made in this conversation, newest first. */
  files: [],
  /** Skills picked in the + menu for the message being written, by name. */
  pickedSkills: /** @type {string[]} */ ([]),
};

/**
 * Every conversation this tab is answering. See `public/js/runs.js` for why
 * this is a registry rather than a few fields on `state`.
 */
const runs = createRuns({ currentChatId: () => state.chatId });

/** The run for the conversation on screen, if it has one. */
const runHere = () => runs.here();

/** Whether this run's conversation is the one being looked at right now. */
const onScreen = (run) => runs.onScreen(run);

/**
 * The modes, in the order they are offered: from the one that gets on with it
 * to the one that touches nothing. `plan` sits beside `readonly` because it is
 * read-only with a job attached — look first, then say what you would do.
 */
const POLICIES = ['auto', 'guarded', 'ask', 'plan', 'readonly'];

/**
 * Looked up when drawn, not built at import.
 *
 * These were plain objects of English, which meant two things: the mode chip
 * sitting beside Send was untranslated on a Vietnamese account, and — had they
 * simply been wrapped in `t()` where they stand — they would have been resolved
 * at module load, before `bootstrap` reports the account's language, and then
 * never updated when it did. Functions, so every read is current.
 */
const POLICY_LABEL = (policy) => t(`policy.${policy}.label`);
const POLICY_HINT = (policy) => t(`policy.${policy}.hint`);

/**
 * A picture for each mode, on the chip and beside its row in the menu.
 *
 * Four words in a list are read once and then recognised by shape; the glyph is
 * what you actually navigate by afterwards. Each one says what the mode does
 * rather than how safe it is: a bolt for straight through, a raised palm for
 * stop and ask, a page for plan, an eye for look but do not touch.
 *
 * These are constants, never user input, so they go in as markup.
 */
const svg = (body) =>
  `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" ` +
  `stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const POLICY_ICON = {
  guarded: svg('<path d="M11 2.5 4 11h5l-1 6.5L15 9h-5l1-6.5Z" />'),
  auto: svg('<path d="M2.5 4.5 9 10l-6.5 5.5V4.5Z" /><path d="M10.5 4.5 17 10l-6.5 5.5V4.5Z" />'),
  ask: svg(
    '<path d="M6.6 10.4V5.1a1.3 1.3 0 0 1 2.6 0v3.6" />' +
      '<path d="M9.2 8.7V4a1.3 1.3 0 0 1 2.6 0v4.7" />' +
      '<path d="M11.8 9V5.7a1.3 1.3 0 0 1 2.6 0v5.6c0 3.4-2 5.9-5.1 5.9-2.6 0-4.2-1.4-5.1-3.5L2.8 11a1.3 1.3 0 0 1 2.2-1.4l1.6 2.3" />',
  ),
  plan: svg(
    '<rect x="3.5" y="2.5" width="13" height="15" rx="2.2" />' +
      '<path d="M6.6 6.8h6.8M6.6 10h6.8M6.6 13.2h4.2" />',
  ),
  readonly: svg('<path d="M2 10s3.1-4.8 8-4.8S18 10 18 10s-3.1 4.8-8 4.8S2 10 2 10Z" /><circle cx="10" cy="10" r="2.1" />'),
};

/**
 * How hard the model is asked to think, five steps from cheap to careful.
 *
 * It lives in the mode menu as well as in settings because it is the other half
 * of the same decision: what the assistant is allowed to do, and how much
 * thought it puts into doing it. Reaching one and not the other meant opening a
 * settings sheet to change a number you were already thinking about.
 */
const EFFORT_IDS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** `[id, label]` pairs, translated on every read — see POLICY_LABEL above. */
const efforts = () => EFFORT_IDS.map((id) => [id, t(`effort.${id}`)]);

/**
 * The four openers on the blank screen.
 *
 * A function, not an array. It used to be a `const` of four `t()` calls
 * evaluated at import time, which froze them in whichever language the page
 * loaded in: switching language repainted every other string on screen and left
 * these four in the old one until a reload. Read on every render instead — see
 * `renderSuggestions`, which the language handler now calls.
 *
 * What they say changed too. They were four developer errands — TODOs, the test
 * suite, a library changelog — which describe about a tenth of what this can do
 * and none of what most people open it for. These four are the ordinary asks,
 * and each one reaches a different part of the app: research that cites its
 * sources, a file read and charted, the working folder on your own machine, and
 * work that runs on a clock without you.
 */
const suggestions = () =>
  // A visitor's or a guest's: asks its tools can answer, with no search, files or schedules (1.36.0, server/guests.js).
  document.getElementById('app')?.classList.contains('is-visitor') || document.getElementById('app')?.classList.contains('is-guest')
    ? [t('guest.suggest.1'), t('guest.suggest.2'), t('guest.suggest.3')]
    : [t('suggest.research'), t('suggest.data'), t('suggest.workspace'), t('suggest.schedule')];

/* ── boot ──────────────────────────────────────────────────────── */

/** 'signin' | 'signup' | 'forgot' | 'reset' | 'confirm' */
let gateMode = 'signin';
/** While a group chat on the Bot page holds the box: what Send and Stop do there (bots.js). */
let composerHook = /** @type {{ send: (text: string) => Promise<void>, stop: () => void, busy: () => boolean } | null} */ (null);
/** Why the box may not send now, said instead of sending, the words kept (a paused bot, bots.js); null when it may. */
let sendBlocker = /** @type {(() => string | null) | null} */ (null);
/** The box's placeholder while the Bot page holds it ("Message Chief"), or null for its own. */
let placeholderFor = /** @type {string | null} */ (null);
/** Whether the Bot page is on screen; the page itself answers once it exists. */
let botsShowing = () => false;
/** Told when a turn in a conversation ends: the Bot page's list shows what was said last. */
let onTurnEnded = (/** @type {string} */ _chatId) => {};
let session = null;
/** Whether `start` has run on this page: an account, or a guest, is in (1.36.0). */
let started = false;
/** A visitor's first send under way: the check, then the door (1.36.0, guest.js). */
let entering = false;
let resetToken = null;
/** Set once the server says this account has two-factor turned on. */
let needsTotp = false;

/** Strip a one-time token out of the URL so it is not left in history. */
function takeUrlToken(name) {
  const params = new URLSearchParams(location.search);
  const value = params.get(name);
  if (!value) return null;
  params.delete(name);
  const query = params.toString();
  history.replaceState({}, '', `${location.pathname}${query ? `?${query}` : ''}`);
  return value;
}

/**
 * A shared conversation somebody chose to carry on, waiting for them to sign
 * in. Kept for the tab, so a sign-up with an emailed code still ends in the
 * conversation they asked for.
 */
const CONTINUE_KEY = 'ephapse:continue-shared';
/** A shared conversation a bare `?continue=` link named: shown, not copied, once signed in (SEC-050). */
const SHOW_KEY = 'ephapse:show-shared';

async function boot() {
  session = await api.session();
  // Page views and speed on a Vercel deployment, path only — public/js/insights.js.
  // Settings → Memory & privacy says so only where it is true.
  startInsights(session.insights);
  const insightsNote = document.getElementById('insights-note');
  if (insightsNote) insightsNote.hidden = !session.insights;

  // The link in a sign-up's confirmation email: confirmed and signed in, or told why not.
  const confirmToken = takeUrlToken('confirm');
  if (confirmToken) {
    try {
      const confirmed = await api.confirmEmail({ token: confirmToken });
      // Remembered as a ticked sign-in is: a confirmed sign-up always is (owner, 2026-12-01), so the next visit after
      // signing out finds the address in the box. And a guest's conversations that came with it are said once in.
      // Only with an address: an answer without one must not forget the one this browser remembered.
      if (confirmed?.user?.email) rememberEmail(confirmed.user.email);
      keepCarried(confirmed?.carriedOver);
      session = await api.session();
    } catch (err) {
      gateMode = 'confirm';
      queueMicrotask(() => fail(err.message || t('gate.error.generic')));
    }
  }

  resetToken = takeUrlToken('reset');
  if (resetToken) {
    gateMode = 'reset';
    showGate();
    return;
  }

  const carry = takeUrlToken('continue');
  if (carry && session.authed) {
    /*
     * Already signed in: show the conversation, do not copy it (SEC-041). The
     * shared page sends only signed-out visitors here; somebody signed in carries
     * a conversation on with its own button. Honoured here, a link anyone can
     * write — `/?continue=<their token>` — copied a stranger's conversation into
     * this account and opened it, its "user" turns included, so the next message
     * typed was read against a history the person never wrote.
     */
    location.replace(`/share.html?t=${encodeURIComponent(carry)}`);
    return;
  }
  if (carry) {
    /*
     * Copied after sign-in only when the shared page's own button sent the
     * visitor here: it writes the same token into this tab before it navigates
     * (share-view.js). A link that only says `?continue=` — which anybody can
     * write — did not, and is shown after sign-in instead of copied (SEC-050):
     * the SEC-041 case again, for somebody whose session had merely expired.
     */
    try {
      if (sessionStorage.getItem(CONTINUE_KEY) !== carry) {
        sessionStorage.removeItem(CONTINUE_KEY);
        sessionStorage.setItem(SHOW_KEY, carry);
      } else {
        // Pressed: a bare link opened earlier in this tab no longer decides
        // where signing in leads (UX-008).
        sessionStorage.removeItem(SHOW_KEY);
      }
    } catch {
      /* no storage: nothing is copied; they press Continue again after signing in */
    }
  }

  if (!session.authed) {
    // A visitor this browser has never signed in as, with guest mode on: the chat, not the sign-in page (1.36.0, guest.js).
    // Not when a link asked for something the sign-in page does, nor when a step on it was under way.
    if (!carry && gateMode === 'signin' && guestDoorOpen(session) && !readGateDraft()) {
      arriveAsVisitor();
      return;
    }
    showGate();
    if (carry) note(t('sharechat.continuing'));
    return;
  }
  // A guest whose mode was turned off since (1.36.0): the sign-in page saying so, before anything a guest is refused
  // is asked. Its cookie is kept (server/auth.js), so signing up or in from here carries its conversations over.
  if (isGuestUser(session.user) && session.guest?.on !== true) {
    afterRefusal({ to: 'signin', code: 'guest_off', message: t('guest.off') });
    return;
  }
  await start();
}

/** A token kept in this tab under `key`, if any — taken once. */
function takeStored(key) {
  try {
    const token = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    return token;
  } catch {
    return null;
  }
}
/** The shared conversation waiting to be carried on, if any. */
const takeContinue = () => takeStored(CONTINUE_KEY);

/* ── trying Ephapse without an account (1.36.0, guest.js) ───────────── */

/**
 * A guest reaching what only an account has (1.36.0; the constraints' list: search, files and uploads, the computer,
 * pictures, connectors, MCP, bots, automations, projects, sharing, settings, keys): "Sign up free" is said, and true is
 * returned so the caller goes no further. Asked at each such destination's own entry (`gotoShelf`, `openSettings`,
 * `newTask`, `openProjectPage`, the share and project items, the Bot page, the + menu, the mode, the files chip, an
 * answer's feedback), so every way there is covered, a menu, a shortcut or a link alike, and nothing is asked of the
 * server, which refuses them anyway (server/guests.js guestGate). False for an account.
 */
function guestStop() {
  if (!guestNow()) return false;
  guestView.nudge();
  return true;
}

/** Whether the account on this page is a guest. */
const guestNow = () => isGuestUser(state.boot?.user);
const guestView = createGuestView({
  api,
  language: () => currentLanguage(),
  signUp: () => toGate('signup'),
  signIn: () => toGate('signin'),
});

/** The chat, for a visitor with no session yet: the box, the guest bar and the line saying what sending agrees to. */
function arriveAsVisitor() {
  $('gate').hidden = true;
  $('app').hidden = false;
  guestView.setMode('visitor');
  renderSuggestions();
  setEmpty(true);
  refreshSendState();
}

/**
 * The sign-in page, from the guest's pieces (the bar, the box turned into "Sign up free to continue", a blocked
 * feature): in the mode pressed, with a way back to the chat (`gate-guest`). A 401 there is an answer, not an ended
 * session, even for a guest whose page had started.
 *
 * @param {'signin' | 'signup'} mode
 */
function toGate(mode) {
  markSignedIn(false);
  gateMode = mode;
  showGate();
}

/** Back from the sign-in page to the chat: a guest's, as it was; a visitor's, as it arrived. */
$('gate-guest').addEventListener('click', () => {
  if (guestView.mode() === 'guest' && started) {
    markSignedIn(true);
    $('gate').hidden = true;
    $('app').hidden = false;
    return;
  }
  arriveAsVisitor();
});

/**
 * Where a refusal of the door or of a guest's message leaves the page: the sign-in page saying why (guest mode turned
 * off, or a browser that has signed in here since the page loaded), or the box turned into the way to sign up (the one
 * message had, a limit reached). A sentence under the box is already said by guest.js.
 *
 * Only the first refusal takes the page to the sign-in page and says why. Once it is up (the person may be on Sign up,
 * the code step or a reset by then), nothing a background request hears changes it: not its step, its boxes, its caret
 * nor its note (fix round 2). The way back to the chat goes, since that chat is no longer a guest's.
 *
 * @param {{ to: string, message: string, code: string }} refusal
 */
function afterRefusal(refusal) {
  if (refusal.to === 'signin') {
    // What the page was told at load no longer holds: no door is offered back.
    if (session?.guest) session.guest = { ...session.guest, on: refusal.code === 'guest_off' ? false : session.guest.on, returning: refusal.code === 'guest_returning' ? true : session.guest.returning };
    guestView.setMode(null);
    if (!$('gate').hidden) {
      $('gate-guest').hidden = true;
      return;
    }
    toGate('signin');
    note(refusal.message);
    return;
  }
  // "You've had your free message" only when it is the guest's own that was had, never at a limit (fix round 1).
  if (refusal.to === 'wall') guestView.wall(refusal.message, { used: refusal.code === 'guest_signup' });
}

// The answers a guest's page can meet that belong to being a guest (server/guests.js GUEST_SAID; turnstile.js): every one
// is said by the page's guest handling, never as a bare error, wherever it is met.
const isGuestCode = (/** @type {unknown} */ code) => /^(?:guest_[a-z_]+|turnstile_failed)$/.test(String(code || ''));

/**
 * The one way a guest's page meets a refusal that belongs to being a guest: a feature it has not got says "Sign up free";
 * guest mode turned off, or a browser that signed in here since, is the sign-in page saying why; its one message had,
 * or a limit, is the box turned into the way to sign up; anything else (a model it may not run, a check that failed, a
 * limit that could not be read) is one line under the box.
 *
 * @param {{ code?: string, message?: string }} err
 */
function onGuestRefusal(err) {
  if (err?.code === 'guest_blocked') return guestView.nudge(err.message);
  const refusal = guestRefusal(err);
  if (refusal.to === 'say') return guestView.say(refusal.message);
  return afterRefusal(refusal);
}

// Guest mode turned off while a guest's page is open: the first request that hears it, a poll included (api.js). From
// then on the page asks nothing a guest would, so this is heard once (api.js `guestEnded`).
onGuestOff((message) => {
  if (guestNow()) afterRefusal({ to: 'signin', code: 'guest_off', message: message || t('guest.off') });
});

/** What a guest has left of its one message, read again after a turn: the box, or the way to sign up. */
async function refreshAllowance() {
  try {
    const now = await api.session();
    if (isGuestUser(now?.user)) guestView.allowance(now.guest?.allowance);
  } catch {
    /* the next turn's answer says it anyway */
  }
}

/**
 * What came with an account from a guest session (`carriedOver: { chats, notCarried }`), said once the account is in.
 * Kept for the tab, because a guest's page starts again as the account (`afterSignIn`).
 */
const CARRIED_KEY = 'ephapse:carried';
/** @param {any} carried @param {string | null} [chatId] */
function keepCarried(carried, chatId = null) {
  if (!carried) return;
  try {
    sessionStorage.setItem(CARRIED_KEY, JSON.stringify({ carried, chatId }));
  } catch {
    /* a private window: not said, and the conversations are there anyway */
  }
}
/** @returns {{ carried: any, chatId: string | null } | null} */
function takeCarried() {
  try {
    const kept = JSON.parse(sessionStorage.getItem(CARRIED_KEY) || 'null');
    sessionStorage.removeItem(CARRIED_KEY);
    return kept && typeof kept === 'object' ? kept : null;
  } catch {
    return null;
  }
}

/**
 * Signed up, confirmed or signed in from the sign-in page. A guest's page had started as the guest, with its timers and
 * its boot data: it starts again as the account, the conversation it was in kept to open (`start` reads it). Anyone
 * else goes in as before.
 *
 * @param {any} [answer]  what the server said: `carriedOver` when a guest's conversations came with the account
 */
async function afterSignIn(answer) {
  // The conversation on screen, or else the guest's newest: the one it was in.
  keepCarried(answer?.carriedOver, state.chatId || state.chats?.[0]?.id || null);
  $('gate').hidden = true;
  if (started) {
    location.replace('/');
    return;
  }
  guestView.setMode(null);
  await start();
}

const fail = (message) => {
  $('gate-error').hidden = false;
  $('gate-error').textContent = message;
};
const note = (message) => {
  $('gate-note').hidden = false;
  $('gate-note').textContent = message;
};

/* ── the gate: revealing passwords, remembering who you are ───────── */

/** Where "remember me" keeps the address it is remembering. */
const REMEMBERED_EMAIL = 'ai-remote:remembered-email';

const rememberedEmail = () => {
  try {
    return localStorage.getItem(REMEMBERED_EMAIL) || '';
  } catch {
    return ''; // Private browsing, or storage turned off. Not worth a warning.
  }
};

function rememberEmail(email) {
  try {
    if (email) localStorage.setItem(REMEMBERED_EMAIL, email);
    else localStorage.removeItem(REMEMBERED_EMAIL);
  } catch {
    /* see above */
  }
}

/**
 * What was typed on the gate, kept in this browser for half an hour (owner, 2026-11-10):
 * a reload, a tab closed by mistake or a trip to the inbox for the code no longer costs
 * the person what they had written, nor the step they were on. Saved as it is typed.
 * Never a password or a code — only the boxes anybody looking at the screen could read —
 * and gone once they are in (`start`). Half an hour is how long a confirmation code lasts.
 */
const GATE_DRAFT = 'ephapse:gate-draft';
const GATE_DRAFT_MS = 30 * 60_000;
const GATE_FIELDS = ['gate-username', 'gate-email'];
const GATE_MODES = ['signin', 'signup', 'forgot', 'reset', 'confirm'];

function readGateDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem(GATE_DRAFT) || 'null');
    if (draft && typeof draft === 'object' && Date.now() - Number(draft.at) < GATE_DRAFT_MS) return draft;
    localStorage.removeItem(GATE_DRAFT);
  } catch {
    /* a private window, or something else wrote there: nothing to bring back */
  }
  return null;
}

function saveGateDraft() {
  if ($('gate').hidden) return;
  const fields = Object.fromEntries(GATE_FIELDS.map((id) => [id, /** @type {HTMLInputElement} */ ($(id)).value]));
  try {
    if (gateMode === 'signin' && !Object.values(fields).some(Boolean)) localStorage.removeItem(GATE_DRAFT);
    else localStorage.setItem(GATE_DRAFT, JSON.stringify({ at: Date.now(), mode: gateMode, fields, remember: /** @type {HTMLInputElement} */ ($('gate-remember')).checked }));
  } catch {
    /* see above */
  }
}

function forgetGateDraft() {
  try {
    localStorage.removeItem(GATE_DRAFT);
  } catch {
    /* see above */
  }
}

/**
 * Typing a long password blind is how people end up locked out of their own
 * account, so every password box gets an eye. It is a per-field toggle rather
 * than one switch for the form: revealing the box you are typing in should not
 * also uncover a different one.
 */
for (const button of /** @type {NodeListOf<HTMLElement>} */ (
  document.querySelectorAll('[data-reveal]')
)) {
  button.addEventListener('click', () => {
    const input = /** @type {HTMLInputElement} */ ($(button.dataset.reveal));
    setRevealed(input, input.type === 'password');
    input.focus();
    // Put the caret back at the end; switching type sends it to the front in
    // some browsers, which turns "let me check the last character" into a typo.
    const end = input.value.length;
    input.setSelectionRange?.(end, end);
  });
}

/**
 * @param {HTMLInputElement} input  the password box this eye belongs to
 * @param {boolean} revealed
 */
function setRevealed(input, revealed) {
  const button = /** @type {HTMLElement} */ (document.querySelector(`[data-reveal="${input.id}"]`));
  input.type = revealed ? 'text' : 'password';
  button.setAttribute('aria-pressed', String(revealed));
  button.setAttribute('aria-label', revealed ? t('gate.hidePassword') : t('gate.showPassword'));
  button.title = revealed ? t('gate.hidePassword') : t('gate.showPassword');
}

function showGate() {
  $('gate').hidden = false;
  $('app').hidden = true;
  themesPanel.sleep();

  // The step a reload interrupted comes back, unless a link in the address chose one.
  const draft = readGateDraft();
  if (draft && gateMode === 'signin' && GATE_MODES.includes(draft.mode)) gateMode = draft.mode;
  // With no users yet, creating the first account is the obvious default — but
  // it is only a default. Signing in stays one click away, because this screen
  // is also what someone sees if their session simply expired.
  if (session.needsSetup && gateMode === 'signin') gateMode = 'signup';
  // A sign-up the deployment has closed since is not offered back.
  if (gateMode === 'signup' && session.signupOpen === false && !session.needsSetup) gateMode = 'signin';

  const remembered = rememberedEmail();
  $('gate-email').value = remembered;
  $('gate-remember').checked = !!remembered;
  if (draft) {
    for (const id of GATE_FIELDS) {
      const value = draft.fields?.[id];
      if (typeof value === 'string' && value) /** @type {HTMLInputElement} */ ($(id)).value = value.slice(0, 320);
    }
    if (typeof draft.remember === 'boolean') /** @type {HTMLInputElement} */ ($('gate-remember')).checked = draft.remember;
  }

  renderGateMode();
  if (draft && gateMode === 'confirm') note(t('gate.note.confirmSent', { email: /** @type {HTMLInputElement} */ ($('gate-email')).value.trim() }));
  // The first box still empty: after a remembered address, the password.
  if (gateMode === 'confirm') $('gate-confirmcode').focus();
  else if (gateMode === 'reset') $('gate-resetcode').focus();
  else {
    const empty = ['gate-username', 'gate-email', 'gate-password']
      .map((id) => /** @type {HTMLInputElement} */ ($(id)))
      .find((box) => !box.hidden && !box.closest('[hidden]') && !box.value);
    (empty || $('gate-email')).focus();
  }
}

function renderGateMode() {
  // Only treat the deployment as unclaimed while we are offering to claim it.
  // Once someone chooses "sign in", the first-run copy would just be confusing.
  const needsSetup = session.needsSetup && gateMode === 'signup';

  const signup = gateMode === 'signup';
  const forgot = gateMode === 'forgot';
  const reset = gateMode === 'reset';
  const confirm = gateMode === 'confirm';

  $('gate-sub').textContent = confirm
    ? t('gate.sub.confirm')
    : reset
    ? t('gate.sub.reset')
    : forgot
      ? t('gate.sub.forgot')
      : needsSetup
        ? t('gate.sub.first')
        : signup
          ? t('gate.sub.signup')
          : t('gate.sub.signin');

  // Reset needs the email (to find the account), the code, and a new password.
  // Following the emailed link fills the token in instead, so the code box hides.
  $('gate-accounts').hidden = false;
  $('gate-newpass').hidden = !reset;
  $('gate-confirm').hidden = !confirm;
  $('gate-resetcode').hidden = !!resetToken;
  $('gate-username').hidden = !signup;
  $('gate-email').hidden = false;
  /*
   * One box for the email or the username everywhere but sign-up (owner,
   * 2026-10-20) — a text box there, since an email box refuses a name before
   * the server ever sees it. At sign-up it is the email, checked as one.
   */
  const identity = /** @type {HTMLInputElement} */ ($('gate-email'));
  identity.type = signup ? 'email' : 'text';
  identity.autocomplete = signup ? 'email' : 'username';
  identity.placeholder = signup ? 'you@example.com' : t('gate.ph.identifier');
  identity.setAttribute('aria-label', signup ? t('gate.email') : t('gate.identifier'));
  identity.title = signup ? t('gate.email') : t('gate.identifier');
  $('gate-password-field').hidden = forgot || reset || confirm;
  $('gate-totp').hidden = !needsTotp || signup || forgot || reset || confirm;
  $('gate-password').autocomplete = signup ? 'new-password' : 'current-password';

  // Only sign-in offers to be remembered. Signing up already leaves you signed
  // in, and the reset screens are one-off errands on somebody else's schedule.
  $('gate-remember-row').hidden = !(gateMode === 'signin');
  // Signing up is agreeing to the privacy notice, by a tick of the person's own (LAW-001).
  $('gate-consent-row').hidden = !signup;

  // Never carry a revealed password across a mode change — the next screen is
  // often shown to explain something, and a password should not be part of it.
  setRevealed($('gate-password'), false);
  setRevealed($('gate-newpassword'), false);

  $('gate-submit').textContent = confirm
    ? t('gate.submit.confirm')
    : reset
    ? t('gate.submit.reset')
    : forgot
      ? t('gate.submit.forgot')
      : signup
        ? t('gate.submit.signup')
        : t('gate.submit.signin');

  // Always offer the other direction. Someone whose session expired lands here
  // too, and on a fresh deployment they would otherwise have no way through.
  // The one exception is a deployment that has closed registration — offering
  // a sign-up that will be refused is worse than not offering it.
  const canSignUp = session.signupOpen !== false || session.needsSetup;
  $('gate-switch').hidden = reset || (!signup && !forgot && !confirm && !canSignUp);
  $('gate-switch').textContent =
    signup || forgot || confirm ? t('gate.switch.toSignin') : t('gate.switch.toSignup');
  $('gate-forgot').hidden = signup || forgot || reset || confirm;

  // Back to the chat without an account (1.36.0): for a guest who came here from it, or a visitor this browser has
  // never signed in as while guest mode is on. Never for a browser that has signed in here before (`guest.returning`).
  const guestBack = guestView.mode() === 'guest' && started;
  const door = guestBack || guestView.mode() === 'visitor' || guestDoorOpen(session);
  $('gate-guest').hidden = reset || !door;
  $('gate-guest').textContent = guestBack ? t('guest.back') : t('guest.door');
}

function setGateMode(mode) {
  gateMode = mode;
  $('gate-error').hidden = true;
  $('gate-pending').hidden = true;
  $('gate-note').hidden = true;
  renderGateMode();
  saveGateDraft();
}

$('gate-form').addEventListener('input', saveGateDraft);
$('gate-form').addEventListener('change', saveGateDraft);

/**
 * Signed in in another tab — the confirmation link in the email, most often — while this one
 * waits on the gate: it goes straight in, with no reload and nothing typed again (owner,
 * 2026-11-10). That tab says so the moment it is in (`start` writes SIGNED_IN_AT, which
 * fires `storage` here); coming back to this tab asks the server once, for a sign-in no
 * tab announced. Only while the gate is up; otherwise nothing is asked.
 */
const SIGNED_IN_AT = 'ephapse:signed-in-at';
let lookingElsewhere = false;

async function enterIfSignedInElsewhere() {
  if ($('gate').hidden || lookingElsewhere) return;
  lookingElsewhere = true;
  try {
    const now = await api.session();
    // A press of Sign in may have got there first. A guest's own session is not a sign-in elsewhere.
    if (!now.authed || isGuestUser(now.user) || $('gate').hidden) return;
    session = now;
    await afterSignIn(null);
  } catch {
    /* offline, or the server restarting: the gate stays as it was */
  } finally {
    lookingElsewhere = false;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') enterIfSignedInElsewhere();
});
window.addEventListener('storage', (event) => {
  if (event.key === SIGNED_IN_AT && event.newValue) enterIfSignedInElsewhere();
});

$('gate-switch').addEventListener('click', async () => {
  const goingToSignIn = gateMode !== 'signin';
  setGateMode(goingToSignIn ? 'signin' : 'signup');

  if (!goingToSignIn) return;

  // Re-check rather than trusting the flag from page load: an account may have
  // been created since — in another tab, or by someone else on this deployment.
  try {
    session = await api.session();
    renderGateMode();
    if (session.needsSetup) {
      note(t('gate.note.firstAccount'));
    }
  } catch {
    // Offline or the server restarted; the form still works, so say nothing.
  }
});

$('gate-forgot').addEventListener('click', () => setGateMode('forgot'));

// Signing up with an address still waiting for its code (1.33.3): the server's message, and
// the two ways back, the address carried over in the one box every mode shares.
function offerWaysBack(message) {
  fail(message);
  $('gate-pending').hidden = false;
  $('gate-pending-signin').focus();
}
// Either way the password typed at sign-up is emptied: it is not the one the account has.
$('gate-pending-signin').addEventListener('click', () => {
  setGateMode('signin');
  /** @type {HTMLInputElement} */ ($('gate-password')).value = '';
  $('gate-password').focus();
});
$('gate-pending-forgot').addEventListener('click', () => {
  setGateMode('forgot');
  /** @type {HTMLInputElement} */ ($('gate-password')).value = '';
  $('gate-submit').focus();
});

/**
 * The code box, with what was sent and where. With `sent` false no new code went out (the
 * resend limit, 1.33.3): the box is for the last one, and the server's words say so, so
 * "we sent a code" is not said beside them.
 *
 * @param {string} [email] @param {boolean} [sent]
 */
function askForConfirmation(email, sent = true) {
  if (email) /** @type {HTMLInputElement} */ ($('gate-email')).value = email;
  /** @type {HTMLInputElement} */ ($('gate-confirmcode')).value = '';
  setGateMode('confirm');
  if (sent) note(t('gate.note.confirmSent', { email: /** @type {HTMLInputElement} */ ($('gate-email')).value.trim() }));
  $('gate-confirmcode').focus();
}

// Another code, said the same whether or not the address waits for one.
$('gate-resend').addEventListener('click', async () => {
  const button = /** @type {HTMLButtonElement} */ ($('gate-resend'));
  button.disabled = true;
  $('gate-error').hidden = true;
  try {
    await api.resendConfirmation(/** @type {HTMLInputElement} */ ($('gate-email')).value.trim());
    note(t('gate.note.confirmResent'));
  } catch (err) {
    fail(err.message || t('gate.error.generic'));
  } finally {
    button.disabled = false;
  }
});

$('gate-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('gate-error').hidden = true;
  $('gate-pending').hidden = true;
  $('gate-note').hidden = true;
  const submit = $('gate-submit');
  submit.disabled = true;

  /** What the server said of the sign-in or sign-up that let this browser in (`carriedOver` from a guest session). */
  let answer = null;
  try {
    if (gateMode === 'confirm') {
      const email = /** @type {HTMLInputElement} */ ($('gate-email')).value.trim();
      answer = await api.confirmEmail({
        email,
        code: /** @type {HTMLInputElement} */ ($('gate-confirmcode')).value.trim(),
      });
      // A confirmed sign-up is remembered, as a ticked sign-in is (owner, 2026-12-01): the address is in the box next time.
      rememberEmail(answer?.user?.email || email);
      session = await api.session();
    } else if (gateMode === 'forgot') {
      await api.forgotPassword($('gate-email').value.trim());
      setGateMode('reset');
      // Deliberately identical whether or not the address exists.
      note(t('gate.note.resetSent'));
      submit.disabled = false;
      return;
    } else if (gateMode === 'reset') {
      await api.resetPassword({
        token: resetToken || undefined,
        code: resetToken ? undefined : $('gate-resetcode').value.trim(),
        email: $('gate-email').value.trim(),
        password: $('gate-newpassword').value,
      });
      resetToken = null;
      setGateMode('signin');
      note(t('gate.note.passwordUpdated'));
      submit.disabled = false;
      return;
    } else if (gateMode === 'signup') {
      if (!(/** @type {HTMLInputElement} */ ($('gate-consent')).checked)) {
        $('gate-error').textContent = t('gate.consentNeeded');
        $('gate-error').hidden = false;
        $('gate-consent').focus();
        /** @type {HTMLButtonElement} */ (submit).disabled = false;
        return;
      }
      const username = /** @type {HTMLInputElement} */ ($('gate-username')).value.trim();
      if (!username) {
        $('gate-error').textContent = t('gate.usernameNeeded');
        $('gate-error').hidden = false;
        $('gate-username').focus();
        /** @type {HTMLButtonElement} */ (submit).disabled = false;
        return;
      }
      // What the tick agreed to, by version, as the server named them to this
      // page (server/legal.js): the privacy notice, the terms, the usage policy.
      const legal = session.legal || {};
      const result = await api.register({
        username,
        email: $('gate-email').value.trim(),
        password: $('gate-password').value,
        consent: legal.notice,
        terms: legal.terms,
        usage: legal.usage,
      });
      if (result.emailBackend === 'console') {
        toast(t('gate.note.noMail'));
      }
      // The account waits for its email to be confirmed: the code box, not the app.
      if (result.confirm) {
        askForConfirmation(result.email);
        return;
      }
      // In at once: a sign-up always remembers, so the address is remembered here as well.
      rememberEmail(result.user?.email || /** @type {HTMLInputElement} */ ($('gate-email')).value.trim());
      answer = result;
    } else {
      const email = $('gate-email').value.trim();
      const remember = $('gate-remember').checked;
      answer = await api.login({
        email,
        password: $('gate-password').value,
        code: $('gate-totp').value.trim() || undefined,
        remember,
      });
      // Only once the sign-in worked: remembering an address that was rejected
      // would just prefill the same mistake tomorrow.
      rememberEmail(remember ? email : '');
    }
    await afterSignIn(answer);
  } catch (err) {
    // An account whose email is not confirmed yet: a fresh code went out, so ask for it.
    // Signing up again with the password chosen answers the same (1.33.3).
    if (err.code === 'email_unconfirmed') {
      needsTotp = false;
      askForConfirmation(err.email, err.sent !== false);
      fail(err.message);
    } else if (err.code === 'email_pending') {
      needsTotp = false;
      renderGateMode();
      offerWaysBack(err.message);
    } else if (err.code === 'totp_required') {
      needsTotp = true;
      renderGateMode();
      $('gate-totp').value = '';
      $('gate-totp').focus();
      fail(err.message);
    } else {
      needsTotp = false;
      renderGateMode();
      fail(err.message || t('gate.error.generic'));
    }
  } finally {
    submit.disabled = false;
  }
});

async function start() {
  // Signed in from here on: a 401 now means the session ended (api.js).
  markSignedIn(true);
  forgetGateDraft();
  // Another tab of this browser still on the gate comes in too (enterIfSignedInElsewhere).
  try {
    localStorage.setItem(SIGNED_IN_AT, String(Date.now()));
  } catch {
    /* a private window: that tab finds out when it is looked at again */
  }
  $('app').hidden = false;
  try {
    state.boot = await api.bootstrap();
  } catch (err) {
    // Refused for being a guest's (guest mode turned off between the page's two questions): the page that says so,
    // never a dead one. Anything else is the start failing, which boot's own catch says.
    if (!isGuestCode(err?.code)) throw err;
    onGuestRefusal(err);
    return;
  }
  started = true;
  // A guest (1.36.0): the bar, and the box or the way to sign up, by what is left of its one message. A guest asks for
  // nothing it is refused below: no themes, usage, schedules, news or guide (server/guests.js GUEST_ROUTES).
  const guest = guestNow();
  guestView.setMode(guest ? 'guest' : null);
  if (guest) guestView.allowance(state.boot.guest?.allowance);

  // The account's choice wins over what was guessed from the browser. One repaint
  // if they differ, none if they agree — which is the common case, because the
  // guess is stored locally the moment it is made.
  adoptLanguage(state.boot.prefs.language);
  state.model = state.boot.prefs.defaultModel;
  refreshModelFacts();

  renderSuggestions();
  renderTopbar();
  paintLegal();
  suggestNotice = state.boot.suggestionNotice || null;
  if (suggestNotice) knownRecommended = suggestNotice.version;
  paintSuggestNotice();
  paintKeyNotice();
  mascot.setPref(state.boot.prefs.mascot);
  void mascot.setCreature(state.boot.prefs.equippedTitle);
  // Signed in, so the scene may come up: nothing is drawn behind the sign-in page.
  if (!guest) {
    themesPanel.boot();
    themesPanel.sync();
  }
  // A limit nearly used is said before the next message, not after it fails.
  usageAlert.refresh({ soon: true });
  if (state.boot.prefs.modelNotice) noteModelRetired(state.boot.prefs.modelNotice.from);
  fillSettings();
  void refreshPlanLine();
  // Where scheduled work actually runs differs between a local run and a
  // deployment, and the shelf says which rather than implying either.
  pages.configure({ localMachine: !!state.boot.runtime?.localMachine });

  // The opening screen is what you land on, so light its sky before anything
  // else decides otherwise. Opening a conversation immediately turns it off.
  setEmpty(true);

  await refreshChats();
  afterGoogleSignIn();
  openConnectorFromLink();
  openAutoFromLink();
  openBotsFromLink();
  openSettingsFromLink();
  // Never fatal: a sidebar section that could not load is a missing list, not
  // a broken app, and throwing here would take the conversations with it.
  await refreshTasks().catch(() => {});

  /**
   * Keep the worker indicator honest without a websocket.
   *
   * Skipped while the tab is hidden. This fired every twenty seconds for the
   * life of every open tab, foreground or not, to decide the colour of one dot —
   * so a browser left with five background tabs made a request every four
   * seconds to tell nobody anything. Refreshed immediately on return, so the
   * dot is correct by the time it can be looked at.
   */
  setInterval(() => {
    if (!document.hidden) refreshWorker();
  }, 20_000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshWorker();
  });

  /**
   * Nudge overdue scheduled tasks along, on a deployment only.
   *
   * Deliberately not awaited — it can take minutes and nothing here depends on
   * it. But it is a real request rather than something kicked off server-side,
   * because a serverless instance is frozen the moment it answers: holding the
   * connection open is what lets the work finish instead of being abandoned
   * halfway through, having already spent the tokens.
   */
  if (state.boot.runtime?.serverless && !guest) {
    /**
     * On a timer, not only once at startup.
     *
     * This used to fire exactly once, when the page loaded, and the only other
     * trigger was the daily cron — which on the free plan is all a deployment
     * gets, one tick a day. So a task set for 07:30 ran at 07:30 only if
     * somebody happened to open the app at 07:30; otherwise it waited for the
     * cron, which is what "it only runs again after 24 hours" was.
     *
     * A minute is the resolution a schedule is written at, so it is the
     * resolution worth checking at. The request is cheap when nothing is due —
     * one indexed lookup that returns nothing — and it is skipped entirely
     * while the tab is hidden, because a background tab is not a cron job and
     * pretending otherwise is how a laptop stays warm all night.
     */
    const sweep = () => {
      if (document.hidden) return;
      api.runDueTasks().catch(() => {
        /* best-effort; the daily cron is still the backstop */
      });
    };
    sweep();
    setInterval(sweep, 60_000);
    // And on return, because a tab left closed all morning has a schedule to
    // catch up on and waiting up to a minute to notice reads as nothing
    // happening.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) sweep();
    });
  }

  // Arriving from the quick launcher: the conversation exists and the question
  // is already in it, so open it and pick up the run. The ids are stripped from
  // the URL on the way past — a reload should not re-run a finished turn.
  const handoff = takeUrlToken('chat');
  const shouldRun = takeUrlToken('run') === '1';
  if (handoff) {
    try {
      const opened = await openChat(handoff);
      if (opened && shouldRun) await stream();
    } catch {
      toast(t('chat.openFailed'), 'error');
    }
  }

  // A shared conversation a bare link named: shown, where its own button can
  // carry it on (SEC-050).
  const shown = takeStored(SHOW_KEY);
  if (shown) {
    location.replace(`/share.html?t=${encodeURIComponent(shown)}`);
    return;
  }

  // A shared conversation they chose to carry on before signing in: copied
  // into this account now, and opened.
  const carried = takeContinue();
  if (carried) {
    try {
      const { chatId } = await api.forkSharedChat(carried);
      await refreshChats().catch(() => {});
      await openChat(chatId);
    } catch (err) {
      toast(err.message || t('chat.openFailed'), 'error');
    }
  }

  // Come in from a guest session (1.36.0): the conversation it was in opens, if it came over, and what came and what
  // did not fit is said, a line each, for long enough to read past the guide.
  const fromGuest = guest ? null : takeCarried();
  if (fromGuest) {
    if (fromGuest.chatId && state.chats.some((c) => c.id === fromGuest.chatId)) await openChat(fromGuest.chatId).catch(() => {});
    for (const line of carriedLines(fromGuest.carried)) toast(line, 'ok', { ms: 9000 });
  }

  /**
   * The guide, or the model announcement — never both.
   *
   * Two stacked modals on a first visit is worse than either alone, and the guide
   * is the one that matters to somebody who has just arrived: the announcement is
   * news about a catalogue they have not seen yet.
   *
   * Both wait until the app is usable behind them. A modal over a half-drawn
   * interface is a worse first impression than one a beat later.
   *
   * Neither for a guest, who came to send one message: the guide's first steps are a key and a model it cannot keep,
   * and the news is the catalogue's. Its Quick start is in the account menu.
   */
  if (guest) return;
  if (!state.boot.prefs.onboarded) {
    onboarding.open();
    // Marked now rather than on finish: reloading the page or closing it halfway
    // is not a reason to be shown it all over again tomorrow.
    markOnboarded();
  } else modelNews.check();
}

/* ── chats ─────────────────────────────────────────────────────── */

/**
 * The conversation list, kept current while work runs in the background.
 *
 * A workflow or a scheduled task writes into a conversation nobody opened, from
 * a request this tab did not make, so nothing here would otherwise hear of it:
 * a run was halfway through its second step while the sidebar still said
 * "no conversations yet". So the list refreshes itself — every few seconds
 * while anything in it is running, every half-minute otherwise, never while
 * the tab is hidden, and at once when it comes back.
 *
 * A refresh that changes nothing does not touch the DOM, and none happens while
 * a conversation is being renamed or its menu is open: rebuilding the list
 * under somebody's cursor would throw away what they were typing.
 */
const CHAT_POLL_RUNNING_MS = 5_000;
const CHAT_POLL_IDLE_MS = 30_000;
let chatPoll = null;
let chatSignature = '';

function scheduleChatRefresh() {
  clearTimeout(chatPoll);
  const running = (state.chats || []).some((chat) => chat.running);
  chatPoll = setTimeout(() => {
    if (document.hidden) return scheduleChatRefresh();
    refreshChats({ background: true }).catch(() => scheduleChatRefresh());
  }, running ? CHAT_POLL_RUNNING_MS : CHAT_POLL_IDLE_MS);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden || !state.boot) return;
  refreshChats({ background: true }).catch(() => {});
  /**
   * The scheduled list too, on the same moment rather than on a timer of its
   * own.
   *
   * A task is not only made from the form: the assistant schedules its own with
   * `schedule_task`, and a phone can make one while this tab sits open. Both
   * are "created elsewhere" as far as this window is concerned, and coming back
   * to the tab is the cheapest honest moment to find out — a second poll beside
   * the conversations would double the request traffic to keep a short list
   * fresh that nobody is watching while the tab is hidden.
   */
  refreshTasks().catch(() => {});
});

/**
 * Both side panels can be dragged, and put back with a double-click.
 *
 * Wired here rather than in `resize.js` so the module stays about one thing:
 * the behaviour of a handle, not which handles this app happens to have.
 */
makeResizable('sidebar', $('sidebar-grip'));
makeResizable('detail', $('detail-grip'));

const busyWithList = () => !!document.querySelector('#chat-list .chat-item--editing') || !$('row-menu').hidden;

/**
 * Scheduled work is not listed in the sidebar.
 *
 * It was, above the conversations, and a handful of tasks pushed the whole
 * conversation history down off the screen — the list you use every minute
 * displaced by one you check once a week. The Automations page (and the pill on the
 * card that set a task up) is where they live. What the places that announce
 * "tasks changed" still move is the count on the rail's Automations item.
 */
async function refreshTasks() {
  // A guest has no automations: nothing to count, and nothing asked (server/guests.js).
  if (guestNow()) return;
  await autoBadge.refresh();
}

/**
 * One conversation, as a row.
 *
 * The same row whether it is loose in the list or nested under a project, so
 * the two can never drift into looking like different kinds of thing — which
 * they are not. `nested` only indents it.
 */
function chatRow(chat, { nested = false } = {}) {
  const row = document.createElement('div');
  row.className = `chat-row${chat.id === state.chatId ? ' is-active' : ''}${nested ? ' chat-row--nested' : ''}`;
  // The row says which conversation it is. Nothing in the app needs it yet;
  // everything that wants to find one particular row does — and "the first
  // `.chat-row`" stopped meaning anything the moment projects came first.
  row.dataset.chat = chat.id;

  const btn = document.createElement('button');
  btn.className = 'chat-item';
  btn.textContent = chat.title || t('chat.untitled');
  btn.title = chat.title || t('chat.untitled');
  btn.addEventListener('click', () => {
    openChat(chat.id).catch((err) => toast(err.message, 'error'));
  });

  if (chat.pinned) {
    const pin = document.createElement('span');
    pin.className = 'chat-row__pin';
    pin.textContent = '📌';
    pin.title = t('chat.pinned');
    row.append(pin);
  }

  // A note to yourself that this one is not finished with. Nothing sets it
  // automatically — opening the conversation is what clears it.
  if (chat.unread) {
    const dot = document.createElement('span');
    dot.className = 'chat-row__unread';
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', t('chat.unreadAria'));
    dot.title = t('chat.unreadAria');
    row.append(dot);
  }

  // Work happening in here is still tracked — `chat.running` keeps the list
  // refreshing quickly so a title appears as soon as it is written — but it
  // is no longer drawn. A pulsing dot beside a row the green bar had already
  // marked as the open one said nothing the composer's own spinner did not.
  if (chat.running) row.classList.add('is-running');

  const menu = document.createElement('button');
  menu.className = 'chat-row__menu';
  menu.type = 'button';
  menu.textContent = '⋮';
  menu.title = t('chat.more');
  menu.setAttribute('aria-label', t('chat.more'));
  menu.setAttribute('aria-haspopup', 'menu');
  menu.addEventListener('click', (event) => {
    event.stopPropagation();
    openRowMenu(chat, menu, btn);
  });

  row.append(btn, menu);
  return row;
}

/** A heading in the sidebar. */
const sidebarLabel = (text) =>
  Object.assign(document.createElement('div'), { className: 'chats__label', textContent: text });

/**
 * Which projects somebody has folded shut.
 *
 * Collapsed rather than open is the thing worth recording, because open is the
 * default: a sidebar that hides conversations until you find the right heading
 * to click is a sidebar that has lost the list it exists to be. Folding one is
 * a deliberate act; the rest stay where you can see them.
 *
 * Remembered across refreshes — the list is redrawn on a poll, and a section
 * that reopened itself every thirty seconds would be unusable. In memory rather
 * than stored: it is where you are, not a setting.
 */
const shutProjects = new Set();

/**
 * How many loose conversations the sidebar shows before offering the rest.
 *
 * Twenty is where a list you glance at becomes a list you scroll. Everything
 * past it is one press away, and in search and the Projects shelf regardless.
 */
/**
 * A project changed somewhere else — pinned from its page or the shelf,
 * renamed, archived — and the sidebar lists pinned projects, so it redraws now
 * rather than whenever the next conversation happens to be opened.
 */
document.addEventListener('projects-changed', () => {
  refreshChats().catch(() => {});
});

const SIDEBAR_CHATS = 20;
let showingAllChats = false;

async function refreshChats({ background = false } = {}) {
  if (background && busyWithList()) return scheduleChatRefresh();
  const { chats, projects = [], groups = [] } = await api.chats();
  state.chats = chats;
  state.projects = projects;
  state.groups = groups;
  scheduleChatRefresh();
  // A run starting or ending here is the moment the Automations badge may have changed.
  autoBadge.nudge(chats);

  const signature = JSON.stringify([
    state.chatId,
    currentLanguage(),
    [...shutProjects].sort(),
    showingAllChats,
    // Pinned too: pinning is what puts a project in the sidebar, and a
    // signature without it treated a pin as "nothing changed" and skipped the
    // redraw until something else happened to force one.
    projects.map((p) => [p.id, p.name, !!p.pinned]),
    chats.map((c) => [c.id, c.title, c.pinned, c.running, c.project_id, c.unread, c.chat_group]),
  ]);
  if (background && signature === chatSignature) return;
  chatSignature = signature;

  const list = $('chat-list');
  list.innerHTML = '';

  /**
   * A project's conversations live under the project, not in the flat list.
   *
   * Mixed together, a project was a folder you could put things in and then
   * never see the inside of: the shelf knew what was filed where and the
   * sidebar — the thing actually used to move between conversations — did not.
   * So the projects come first, each a heading you can fold, and what is left
   * is everything that belongs to no project.
   */
  const byProject = new Map();
  for (const chat of chats) {
    if (!chat.project_id) continue;
    if (!byProject.has(chat.project_id)) byProject.set(chat.project_id, []);
    byProject.get(chat.project_id).push(chat);
  }

  /**
   * Pinned projects only, and only those with something in them.
   *
   * A column of empty headings is the shelf's job, not the sidebar's — and so,
   * it turns out, is a column of full ones. Every project with a conversation
   * in it appeared here, so the sidebar grew a second copy of the Projects
   * page above the list it exists to be, and the conversations underneath
   * pushed the recent ones off the screen.
   *
   * Pinning is the existing way of saying "this is what I am working on" — it
   * already sorts the shelf and marks the card — so it decides this too. A
   * project that is not pinned is one click away on the shelf, exactly where
   * the rest of them are.
   */
  /*
   * Every pinned project, including one with nothing in it yet. Pinning is
   * somebody saying "keep this in front of me"; waiting for its first
   * conversation before honouring that made the pin look like it had not
   * worked. An empty one opens its page when pressed rather than folding
   * nothing.
   */
  const filed = projects.filter((project) => project.pinned);
  if (filed.length) {
    list.append(sidebarLabel(t('nav.projects')));
    for (const project of filed) {
      const open = !shutProjects.has(project.id);
      const head = document.createElement('div');
      head.className = `proj-row${open ? ' is-open' : ''}`;

      const toggle = document.createElement('button');
      toggle.className = 'proj-row__name';
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', String(open));
      toggle.innerHTML =
        '<span class="proj-row__mark" aria-hidden="true">' +
        '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">' +
        '<path d="M2.5 6a1.5 1.5 0 0 1 1.5-1.5h3.2l1.5 1.8H16a1.5 1.5 0 0 1 1.5 1.5v6.7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5Z"/></svg></span>';
      toggle.append(Object.assign(document.createElement('span'), { textContent: project.name }));
      toggle.title = project.name;
      toggle.addEventListener('click', () => {
        if (!byProject.has(project.id)) {
          leavePages();
          openProjectPage(project.id);
          return;
        }
        if (shutProjects.has(project.id)) shutProjects.delete(project.id);
        else shutProjects.add(project.id);
        refreshChats().catch(() => {});
      });

      // The heading opens the project's own page, which is where its
      // instructions, sources and scheduled work are.
      const go = document.createElement('button');
      go.className = 'proj-row__open';
      go.type = 'button';
      go.textContent = '⋮';
      go.title = t('proj.openPage');
      go.setAttribute('aria-label', t('proj.openPage'));
      go.addEventListener('click', (event) => {
        event.stopPropagation();
        leavePages();
        openProjectPage(project.id);
      });

      head.append(toggle, go);
      list.append(head);

      if (open) for (const chat of byProject.get(project.id) || []) list.append(chatRow(chat, { nested: true }));
    }
  }

  /**
   * Everything not already shown under a project heading.
   *
   * This used to be `!chat.project_id`, and the two rules together lost
   * conversations entirely: the section above lists only *pinned* projects, so
   * a conversation filed under an unpinned one was excluded from that list for
   * not being pinned and from this one for having a project — and appeared
   * nowhere in the sidebar at all. The only way back to it was through the
   * Projects shelf, into the project, and down its list of conversations, which
   * is not something anybody would think to do to find a chat from this morning.
   *
   * Filing something is not hiding it. A project that is pinned gets a heading
   * of its own and its conversations sit under it; everything else, filed or
   * not, belongs in the list of conversations, which is what that list is for.
   */
  const undershown = new Set(filed.map((project) => project.id));
  const loose = chats.filter((chat) => !chat.project_id || !undershown.has(chat.project_id));
  if (!loose.length && !filed.length) {
    list.append(sidebarLabel(t('nav.noConversations')));
    return;
  }

  if (loose.length) {
    list.append(sidebarLabel(t('nav.conversationsLabel')));

    /**
     * Groups, where somebody has made one.
     *
     * A group is a name a person invented, so the set of them is whatever is
     * in use. Ungrouped conversations follow, without a heading of their own —
     * "Ungrouped" over the majority of the list is a label that says nothing.
     */
    const grouped = new Map();
    for (const chat of loose) {
      if (!chat.chat_group) continue;
      if (!grouped.has(chat.chat_group)) grouped.set(chat.chat_group, []);
      grouped.get(chat.chat_group).push(chat);
    }
    for (const name of [...grouped.keys()].sort()) {
      list.append(sidebarLabel(name));
      for (const chat of grouped.get(name)) list.append(chatRow(chat, { nested: true }));
    }

    /**
     * The twenty most recent, and a way to the rest.
     *
     * A sidebar is for getting back to what you were just doing, and past about
     * twenty rows it stops doing that — it becomes a list you scroll rather
     * than a place you glance. The order is by when something was last *said*:
     * pinning, archiving and grouping deliberately do not move a conversation
     * (see `updateChat`), because none of those mean the conversation moved on.
     *
     * Nothing is hidden — "show all" is one press, and everything is in the
     * Projects shelf and in search either way.
     */
    const flat = loose.filter((chat) => !chat.chat_group);
    const shown = showingAllChats ? flat : flat.slice(0, SIDEBAR_CHATS);
    for (const chat of shown) list.append(chatRow(chat));

    if (flat.length > SIDEBAR_CHATS) {
      const more = document.createElement('button');
      more.className = 'chats__more';
      more.type = 'button';
      more.textContent = showingAllChats
        ? t('nav.showFewer')
        : t('nav.showAll').replace('{n}', String(flat.length - SIDEBAR_CHATS));
      more.addEventListener('click', () => {
        showingAllChats = !showingAllChats;
        refreshChats().catch(() => {});
      });
      list.append(more);
    }
  }
}

/* ── the row menu ──────────────────────────────────────────────── */

const rowMenu = $('row-menu');
let closeRowMenu = () => {};

/* `svg` is the one defined near the top of this file — these are the same
   16×16 line drawings the policy chips use, at the same weight. */
const ICON = {
  pin: svg('<path d="M12.5 2.5 17.5 7.5l-2.6 1.2-3.4 3.4-.5 3.4-5.5-5.5 3.4-.5 3.4-3.4Z"/><line x1="7" y1="13" x2="3" y2="17"/>'),
  rename: svg('<path d="M13.5 2.9a1.9 1.9 0 0 1 2.7 2.7L7.8 14 4 15l1-3.8Z"/>'),
  trash: svg('<path d="M3.5 5.5h13M8 5.5V3.5h4v2M5.5 5.5 6 16.5h8l.5-11"/>'),
  copy: svg('<rect x="7" y="7" width="9.5" height="9.5" rx="1.8"/><path d="M13 4.5H5.3A1.8 1.8 0 0 0 3.5 6.3V14"/>'),
  unread: svg('<path d="M2.5 10s3-5 7.5-5 7.5 5 7.5 5-3 5-7.5 5S2.5 10 2.5 10Z"/><circle cx="10" cy="10" r="2"/><line x1="3.5" y1="16.5" x2="16.5" y2="3.5"/>'),
  folder: svg('<path d="M2.5 6a1.5 1.5 0 0 1 1.5-1.5h3.2l1.5 1.8H16a1.5 1.5 0 0 1 1.5 1.5v6.7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5Z"/>'),
  unfile: svg('<path d="M2.5 6a1.5 1.5 0 0 1 1.5-1.5h3.2l1.5 1.8H16a1.5 1.5 0 0 1 1.5 1.5v6.7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5Z"/><line x1="4" y1="16" x2="16" y2="4"/>'),
  archive: svg('<rect x="3" y="4" width="14" height="4" rx="1"/><path d="M4.5 8v7A1.5 1.5 0 0 0 6 16.5h8A1.5 1.5 0 0 0 15.5 15V8"/><line x1="8.5" y1="11" x2="11.5" y2="11"/>'),
  window: svg('<rect x="3" y="4.5" width="14" height="11" rx="1.8"/><path d="M3 8h14"/>'),
  clock: svg('<circle cx="10" cy="10" r="7"/><path d="M10 6v4l2.6 1.6"/>'),
};

/**
 * One menu element, refilled per row.
 *
 * Deliberately not `prompt()` and `confirm()`, which is what this used to be:
 * browsers suppress those after a few uses and the click then appears to do
 * nothing at all. Renaming happens inline in the row and deleting asks for a
 * second click on the menu item itself, so nothing here depends on the browser
 * agreeing to show a dialog.
 */
/**
 * Everything you can do to one conversation, in one place.
 *
 * Built from a description rather than by hand for each of the two callers —
 * the ⋮ on a sidebar row, and the chevron beside the title — because they are
 * the same list of things and two hand-written copies is how one of them ends
 * up missing "Remove from project" for a year.
 *
 * Whether a conversation is filed under a project decides three of the entries,
 * and that is the only difference between the two menus.
 */
function chatMenuItems(chat, { titleButton = null, onDone = async () => refreshChats() } = {}) {
  const patch = async (body, said) => {
    closeRowMenu();
    try {
      await api.updateChat(chat.id, body);
      await onDone();
      if (said) toast(said);
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const items = [];

  if (titleButton === null) {
    // From the title chevron: the conversation is already open, so "schedule
    // something like this" is the useful thing to offer and "rename" reaches
    // the title in place.
    items.push({
      label: t('chat.schedule'),
      icon: ICON.clock,
      run: () => {
        closeRowMenu();
        leavePages();
        newTask({
          project: chat.project_id ? state.projects?.find((p) => p.id === chat.project_id) : null,
          after: async () => refreshTasks().catch(() => {}),
        });
      },
    });
  } else {
    /**
     * A second window on the same conversation.
     *
     * Claude's desktop app offers this and it is genuinely useful here for the
     * same reason: two conversations side by side. It is a real second tab, so
     * the run lease keeps them honest — one drives, the other mirrors.
     */
    items.push({
      label: t('chat.openWindow'),
      icon: ICON.window,
      run: () => {
        closeRowMenu();
        window.open(`${location.pathname}?chat=${encodeURIComponent(chat.id)}`, '_blank', 'noopener');
      },
    });
  }

  /**
   * A link to the conversation, for anybody.
   *
   * It used to copy the session id, which nobody but this app could do
   * anything with. Now it shares the conversation as it stands (a snapshot —
   * pressing again moves it on) and copies a link that opens read-only with no
   * account; carrying it on signs the visitor in and copies it into their own
   * account (server/routes/chatShare.js).
   */
  items.push({
    label: t('chat.copyId'),
    icon: ICON.copy,
    run: async () => {
      closeRowMenu();
      if (guestStop()) return;
      let url = '';
      try {
        const { path } = await api.shareChat(chat.id);
        chat.share_token = true;
        url = `${location.origin}${path}`;
        await navigator.clipboard.writeText(url);
        toast(t('chat.linkCopied'));
      } catch (err) {
        // The clipboard refused without a gesture it recognised: the link is
        // still worth showing, and an error is worth saying.
        toast(url || err.message, url ? undefined : 'error');
      }
    },
  });
  if (chat.share_token) {
    items.push({
      label: t('chat.stopShare'),
      icon: ICON.copy,
      run: async () => {
        closeRowMenu();
        if (guestStop()) return;
        try {
          await api.unshareChat(chat.id);
          chat.share_token = null;
          toast(t('chat.shareStopped'));
        } catch (err) {
          toast(err.message, 'error');
        }
      },
    });
  }

  items.push({ separator: true });

  items.push({
    label: chat.pinned ? t('chat.unpin') : t('chat.pin'),
    icon: ICON.pin,
    key: 'P',
    run: () => patch({ pinned: !chat.pinned }),
  });

  if (titleButton !== null) {
    items.push({
      label: t('chat.markUnread'),
      icon: ICON.unread,
      key: 'U',
      run: () => patch({ unread: !chat.unread }),
    });
    items.push({
      label: t('chat.rename'),
      icon: ICON.rename,
      key: 'R',
      run: () => {
        closeRowMenu();
        startRename(chat, titleButton);
      },
    });
  } else {
    items.push({
      label: t('chat.rename'),
      icon: ICON.rename,
      key: 'R',
      run: () => {
        closeRowMenu();
        renameFromTitle(chat);
      },
    });
  }

  items.push({
    label: t('chat.changeProject'),
    icon: ICON.folder,
    submenu: 'project',
    run: () => {},
  });

  // Only offered when there is something to remove it from. An entry that does
  // nothing is worse than an absent one: it is a thing you try and learn from.
  if (chat.project_id) {
    items.push({
      label: t('chat.removeFromProject'),
      icon: ICON.unfile,
      run: () => patch({ projectId: null }, t('chat.removedFromProject')),
    });
  }

  if (titleButton !== null) {
    items.push({ label: t('chat.moveToGroup'), icon: ICON.folder, submenu: 'group', run: () => {} });
  }

  items.push({ separator: true });

  /**
   * Archive before Delete, and they are different things.
   *
   * The distinction matters precisely because they sit together: archiving is
   * what somebody reaches for when they are not sure, and it has to genuinely
   * be reversible or the pair is a trap.
   */
  items.push({
    label: t('chat.archive'),
    icon: ICON.archive,
    key: 'A',
    run: () => patch({ archived: true }, t('chat.archived')),
  });

  items.push({
    label: t('chat.delete'),
    icon: ICON.trash,
    key: 'D',
    danger: true,
    arm: t('action.reallyDelete'),
    run: async () => {
      closeRowMenu();
      // Home before the server has answered, and the row gone with it: it has been
      // confirmed twice by now, and a free-tier database can take seconds to reply.
      if (chat.id === state.chatId) closeSidebar();
      chatGone(chat.id);
      for (const row of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.chat-row'))) {
        if (row.dataset.chat === chat.id) row.remove();
      }
      try {
        await api.deleteChat(chat.id);
        await refreshChats();
        toast(t('chat.deleted'), 'ok');
      } catch (err) {
        toast(err.message, 'error');
        // Not deleted after all: the list says so again.
        refreshChats().catch(() => {});
      }
    },
  });

  return items;
}

/**
 * A conversation is going away: nothing may keep working in it or pointing at it.
 *
 * Every place that deletes one comes through here. Its run is stopped, because
 * the model would otherwise go on spending the person's tokens on a conversation
 * they have just thrown away. If it is the one on screen — or the one still on
 * its way there — the screen goes home, the same home New chat goes to; a shelf
 * open over it stays open, because deleting on a shelf is tidying that shelf.
 */
function chatGone(id) {
  if (backTo === id) backTo = null;
  leftover.delete(id);
  const run = runs.get(id);
  if (run) {
    run.queue.length = 0;
    run.abort.abort();
  }
  if (run || state.chats?.find((c) => c.id === id)?.running) tellServerStop(id);
  if (id === state.chatId) startBlankChat(null, { stayOnPage: true });
}

/**
 * A second panel beside the menu, for the two entries that open one.
 *
 * Its own element rather than replacing the menu's contents, because both are
 * on screen at once in the design this follows — you can see which project you
 * are moving out of while you choose the one to move into.
 */
const subMenu = (() => {
  const node = document.createElement('div');
  node.className = 'menu menu--sub';
  node.hidden = true;
  node.setAttribute('role', 'menu');
  document.body.append(node);
  return node;
})();

function closeSubMenu() {
  subMenu.hidden = true;
  subMenu.innerHTML = '';
}

/** Put the panel beside the item that opened it, and inside the window. */
function placeSubMenu(anchor) {
  subMenu.hidden = false;
  const box = anchor.getBoundingClientRect();
  const size = subMenu.getBoundingClientRect();
  // Beside the menu if it fits, and flipped to its left if it does not — a
  // panel half off the right edge is how this looks broken on a laptop.
  const right = box.right + 4;
  const left = right + size.width > window.innerWidth - 8 ? box.left - size.width - 4 : right;
  const top = Math.min(box.top, window.innerHeight - size.height - 8);
  subMenu.style.left = `${Math.max(8, left)}px`;
  subMenu.style.top = `${Math.max(8, top)}px`;
}

/**
 * Which project this conversation belongs to.
 *
 * Searchable, and the search doubles as the way to make a new one: typing a
 * name nothing matches offers to create it. That is the whole reason the field
 * says "Search or create" — a separate "New project" entry would be a second
 * road to the same place, and the one nobody uses goes stale.
 */
function openProjectPicker(chat, anchor) {
  closeSubMenu();
  if (guestStop()) {
    closeRowMenu();
    return;
  }
  subMenu.innerHTML = '';

  const find = document.createElement('input');
  find.type = 'text';
  find.className = 'menu__find';
  find.placeholder = t('chat.searchOrCreateProject');
  find.setAttribute('aria-label', t('chat.searchOrCreateProject'));
  subMenu.append(find);

  const list = document.createElement('div');
  list.className = 'menu__list';
  subMenu.append(list);

  const move = async (projectId, said) => {
    closeSubMenu();
    closeRowMenu();
    try {
      await api.updateChat(chat.id, { projectId });
      // If that project was folded shut, open it — otherwise the conversation
      // appears to have vanished rather than moved.
      if (projectId) shutProjects.delete(projectId);
      await refreshChats();
      // The open conversation's own header names its project.
      if (chat.id === state.chatId) await openChat(chat.id);
      toast(said);
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const paint = () => {
    const needle = find.value.trim();
    const lower = needle.toLowerCase();
    const shown = (state.projects || []).filter((p) => !lower || p.name.toLowerCase().includes(lower));
    list.innerHTML = '';

    for (const project of shown) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'menu__item';
      row.setAttribute('role', 'menuitemradio');
      row.setAttribute('aria-checked', String(project.id === chat.project_id));
      row.innerHTML =
        `<span>${escapeHtml(project.name)}</span>` +
        (project.id === chat.project_id ? '<span class="menu__tick">✓</span>' : '');
      row.addEventListener('click', (event) => {
        event.stopPropagation();
        if (project.id === chat.project_id) return closeSubMenu();
        move(project.id, t('chat.movedToProject').replace('{name}', project.name));
      });
      list.append(row);
    }

    // Nothing matched what was typed, so offer to make it. Never for an empty
    // box: "create" with no name is a project called nothing.
    const exact = (state.projects || []).some((p) => p.name.toLowerCase() === lower);
    if (needle && !exact) {
      const make = document.createElement('button');
      make.type = 'button';
      make.className = 'menu__item menu__item--make';
      make.innerHTML = `<span>${escapeHtml(t('chat.createProject').replace('{name}', needle))}</span>`;
      make.addEventListener('click', async (event) => {
        event.stopPropagation();
        try {
          const { project } = await api.createProject({ name: needle });
          await move(project.id, t('chat.movedToProject').replace('{name}', project.name));
        } catch (err) {
          toast(err.message, 'error');
        }
      });
      list.append(make);
    }

    if (!shown.length && !needle) {
      list.append(Object.assign(document.createElement('p'), {
        className: 'menu__empty',
        textContent: t('chat.noProjects'),
      }));
    }
  };

  paint();
  find.addEventListener('input', paint);
  find.addEventListener('click', (event) => event.stopPropagation());
  find.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeSubMenu();
    }
  });

  placeSubMenu(anchor);
  find.focus();
}

/**
 * Which group this conversation sits under.
 *
 * A group is a name somebody invented, and the set of them is whatever is in
 * use — so this lists what exists and offers to start a new one. There is no
 * empty group to clean up because there is no such thing: moving the last
 * conversation out of a group is what ends it.
 */
function openGroupPicker(chat, anchor) {
  closeSubMenu();
  subMenu.innerHTML = '';

  const list = document.createElement('div');
  list.className = 'menu__list';
  subMenu.append(list);

  const move = async (name) => {
    closeSubMenu();
    closeRowMenu();
    try {
      await api.updateChat(chat.id, { group: name });
      await refreshChats();
      toast(name ? t('chat.movedToGroup').replace('{name}', name) : t('chat.leftGroup'));
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  for (const name of state.groups || []) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'menu__item';
    row.setAttribute('role', 'menuitemradio');
    row.setAttribute('aria-checked', String(name === chat.chat_group));
    row.innerHTML = `<span>${escapeHtml(name)}</span>${name === chat.chat_group ? '<span class="menu__tick">✓</span>' : ''}`;
    row.addEventListener('click', (event) => {
      event.stopPropagation();
      move(name === chat.chat_group ? null : name);
    });
    list.append(row);
  }

  const make = document.createElement('button');
  make.type = 'button';
  make.className = 'menu__item menu__item--make';
  make.innerHTML = `<span>${escapeHtml(t('chat.newGroup'))}</span>`;
  make.addEventListener('click', (event) => {
    event.stopPropagation();
    // Typed in place rather than in a dialog: this is one short name, and a
    // modal for it would be heavier than the thing it is asking for. The field
    // takes the button's place rather than going inside it: an input in a
    // button is invalid, and Firefox sends its clicks and keys to the button.
    const field = document.createElement('input');
    field.type = 'text';
    field.className = 'menu__find';
    field.placeholder = t('chat.groupName');
    field.setAttribute('aria-label', t('chat.groupName'));
    field.addEventListener('click', (e) => e.stopPropagation());
    field.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && field.value.trim()) move(field.value.trim());
      if (e.key === 'Escape') closeSubMenu();
    });
    make.replaceWith(field);
    field.focus();
  });
  list.append(make);

  placeSubMenu(anchor);
  /** @type {HTMLElement} */ (list.firstElementChild)?.focus();
}

/** Rename from the title chevron, where there is no row input to grow. */
function renameFromTitle(chat) {
  const next = window.prompt(t('chat.rename'), chat.title || '');
  if (next === null) return;
  const title = next.trim();
  if (!title || title === chat.title) return;
  api
    .updateChat(chat.id, { title })
    .then(async () => {
      if (chat.id === state.chatId) $('chat-title').textContent = title;
      await refreshChats();
    })
    .catch((err) => toast(err.message, 'error'));
}

function openRowMenu(chat, anchor, titleButton) {
  closeRowMenu();

  const item = (spec) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `menu__item${spec.danger ? ' menu__item--danger' : ''}`;
    el.setAttribute('role', 'menuitem');
    el.innerHTML =
      `${spec.icon || ''}<span>${escapeHtml(spec.label)}</span>` +
      (spec.submenu ? '<span class="menu__more" aria-hidden="true">›</span>' : '') +
      (spec.key ? `<span class="menu__key">${spec.key}</span>` : '');
    if (spec.submenu) el.setAttribute('aria-haspopup', 'menu');

    let armed = false;
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      // Two clicks rather than a confirm() the browser might swallow. The label
      // changing in place is also a clearer warning than a dialog you dismiss.
      if (spec.arm && !armed) {
        armed = true;
        el.querySelector('span').textContent = spec.arm;
        return;
      }
      if (spec.submenu === 'project') return openProjectPicker(chat, el);
      if (spec.submenu === 'group') return openGroupPicker(chat, el);
      spec.run(el);
    });
    return el;
  };

  rowMenu.innerHTML = '';
  for (const spec of chatMenuItems(chat, { titleButton })) {
    if (spec.separator) {
      rowMenu.append(Object.assign(document.createElement('div'), { className: 'menu__sep' }));
      continue;
    }
    rowMenu.append(item(spec));
  }

  // Place it beside the button, then pull it back inside the viewport rather
  // than letting it hang off the edge on a short window or a phone.
  rowMenu.hidden = false;
  const box = anchor.getBoundingClientRect();
  const size = rowMenu.getBoundingClientRect();
  const left = Math.min(box.left, window.innerWidth - size.width - 8);
  const below = box.bottom + 6;
  const top = below + size.height > window.innerHeight - 8 ? box.top - size.height - 6 : below;
  rowMenu.style.left = `${Math.max(8, left)}px`;
  rowMenu.style.top = `${Math.max(8, top)}px`;
  anchor.setAttribute('aria-expanded', 'true');
  rowMenu.querySelector('.menu__item')?.focus();

  const onKey = (event) => {
    const key = event.key.toLowerCase();
    if (event.key === 'Escape') return closeRowMenu();

    // Up and Down move between the items. This menu had letter shortcuts and
    // nothing else, so the only way through it was the three letters somebody
    // had to already know about.
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = [...rowMenu.querySelectorAll('.menu__item')];
      if (!items.length) return;
      const at = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
      const step = event.key === 'ArrowDown' ? 1 : -1;
      event.preventDefault();
      /** @type {HTMLElement} */ (items[(at + step + items.length) % items.length]).focus();
      return;
    }
    /**
     * The letters, matched against what each item says it answers to.
     *
     * This was a map of fixed positions — `{ p: 0, r: 1, d: 3 }` — which was
     * right for a three-item menu and silently wrong the moment the menu grew:
     * `d` stopped meaning Delete and started meaning whatever had landed in
     * slot three. Reading the key off the item itself cannot drift.
     */
    if (event.metaKey || event.ctrlKey) return;
    const hit = [...rowMenu.querySelectorAll('.menu__item')].find(
      (el) => el.querySelector('.menu__key')?.textContent?.toLowerCase() === key,
    );
    if (!hit) return;
    event.preventDefault();
    /** @type {HTMLElement} */ (hit).click();
  };
  // Capture, so a click on the menu itself does not immediately close it. The
  // panel beside it counts as inside: choosing a project is not leaving.
  const onOutside = (event) => {
    if (!rowMenu.contains(event.target) && !subMenu.contains(event.target)) closeRowMenu();
  };

  closeRowMenu = () => {
    closeSubMenu();
    rowMenu.hidden = true;
    anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('mousedown', onOutside);
    window.removeEventListener('resize', closeRowMenu);
    closeRowMenu = () => {};
    // Back to the ⋯ button rather than to <body>, which on a conversation list
    // means restarting from the top of the sidebar.
    if (anchor.isConnected && (!document.activeElement || document.activeElement === document.body)) {
      anchor.focus();
    }
  };
  document.addEventListener('keydown', onKey);
  document.addEventListener('mousedown', onOutside);
  window.addEventListener('resize', closeRowMenu);
}

/**
 * Make a button ask before it fires, without a browser dialog.
 *
 * `confirm()` looks like the obvious tool and is a trap: browsers suppress it
 * after a few uses in a session, and from then on the destructive button
 * silently does nothing — which is exactly how the conversation menu broke.
 * Changing the label in place is also a clearer warning than a dialog people
 * dismiss by reflex.
 */
function armed(button, warning, run) {
  let ready = false;
  const original = button.textContent;

  const reset = () => {
    ready = false;
    button.textContent = original;
    button.classList.remove('is-armed');
    // Only a live region while it is asking. A button that stays one would
    // announce its own label every time anything rewrote it.
    button.removeAttribute('aria-live');
  };

  button.addEventListener('click', async () => {
    if (!ready) {
      ready = true;
      button.textContent = warning;
      button.classList.add('is-armed');
      /**
       * Say that the button changed its mind.
       *
       * The label going from "Delete" to "Really delete?" is the whole safety
       * mechanism, and it was silent: a screen reader had already announced the
       * button when it was pressed, and changing the text of a control that is
       * not in a live region announces nothing. So the first press appeared to
       * do nothing and the second one deleted.
       *
       * The button becomes its own polite live region while it is armed, which
       * announces the new label without moving focus, and stops being one when
       * it resets so an idle button is not a region for ever.
       */
      button.setAttribute('aria-live', 'polite');
      setTimeout(reset, 5000); // an unanswered warning should not linger
      return;
    }
    reset();
    try {
      await run();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  button.addEventListener('blur', reset);
}

/** Turn the row's title into a text field. Enter commits, Escape abandons. */
function startRename(chat, titleButton) {
  const input = document.createElement('input');
  input.className = 'chat-item chat-item--editing';
  input.value = chat.title || '';
  titleButton.replaceWith(input);
  input.focus();
  input.select();

  let settled = false;
  const finish = async (commit) => {
    if (settled) return;
    settled = true;
    const title = input.value.trim();
    if (!commit || !title || title === chat.title) return refreshChats();
    try {
      await api.updateChat(chat.id, { title });
      if (chat.id === state.chatId) $('chat-title').textContent = title;
    } catch (err) {
      toast(err.message, 'error');
    }
    await refreshChats();
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
}

/**
 * Put the conversation back, whatever was standing in for it.
 *
 * Two things can occupy that space — a shelf and one project's page — and they
 * are separate elements, so hiding only the one you happen to be thinking about
 * leaves the other drawn over the transcript. Every route back goes through
 * here rather than remembering both.
 */
function leavePages() {
  projectPage.hide();
  botPage.hide();
  pages.hide();
  onPage(false);
}

/** A scheduled task, set up from a conversation or a page: an account's (`guestStop`). @param {any} options */
function newTask(options) {
  if (guestStop()) return;
  pages.newTask(options);
}

/** A project's page: an account's (`guestStop`). @param {string} id */
function openProjectPage(id) {
  if (guestStop()) return;
  projectPage.open(id);
}

/** The reverse: a shelf or a project page takes the conversation's place. */
function gotoShelf(which) {
  // A guest has its archived conversations; every other shelf is an account's.
  if (which !== 'archive' && guestStop()) return;
  projectPage.hide();
  botPage.hide();
  pages.show(which);
  onPage(true);
}

/**
 * Whether a shelf or a project page currently has the screen.
 *
 * Only the sidebar reads it, and only to stop marking a conversation as the
 * open one while you are not looking at any conversation at all — see
 * `.app.is-on-page` in the stylesheet. A class rather than a re-render: the
 * row keeps its place and its identity, so going back is one click.
 */
const onPage = (yes) => $('app').classList.toggle('is-on-page', yes);

/**
 * New chat is lit only where it leads — the blank screen of a new conversation,
 * with no shelf over it — as Claude's "New" is; elsewhere it is a row like the
 * others. It was accent-coloured everywhere, which said nothing about where you
 * were (owner, 2026-10-26).
 *
 * Read off the shell's own classes whenever they change, because more than one
 * place sets them (`setEmpty`, `onPage`, the project page) and a mark that one
 * of them forgot to repaint would be the old bug again.
 */
function paintNewChat() {
  const app = $('app');
  const here = app.classList.contains('is-fresh') && !app.classList.contains('is-on-page');
  if (here) $('new-chat').setAttribute('aria-current', 'page');
  else $('new-chat').removeAttribute('aria-current');
}
new window.MutationObserver(paintNewChat).observe($('app'), { attributes: true, attributeFilter: ['class'] });

/**
 * Take the run off screen without touching it.
 *
 * Navigating away used to *abort* the stream. That was the right fix for a real
 * bug — the handlers appended to `#messages` by name, so the old run's prose,
 * its stop notes, its compaction dividers and its tool cards were grafted into
 * whichever conversation was now on screen — and the wrong shape for the app.
 * Aborting closes the socket, the server sees `res.on('close')` and ends the
 * run, so glancing at another conversation killed the work. What the person saw
 * on their return was a transcript frozen mid-thought, no sign of whether
 * anything was still happening, and then the whole finished answer appearing at
 * once minutes later when something happened to reload it.
 *
 * Now a run owns its own `stage` and every handler draws into that. Detaching
 * the stage removes it from the page and changes nothing else: the fetch stays
 * open, the lease stays held, the model keeps working, and `showStage` puts it
 * back — mid-sentence, still streaming — when they return. Two conversations
 * can be working at once because neither can reach the other's nodes.
 */
function hideRun() {
  runs.hide(runHere());
}

/** Put a run's nodes on screen, if its conversation is the one being shown. */
function showStage(run) {
  runs.show(run, $('messages'));
}

/** Tool results live in their own message, so they are indexed by call id. */
function resultsOf(messages) {
  const byId = new Map();
  for (const m of messages) {
    if (m.role === 'tool') for (const r of m.results || []) byId.set(r.toolCallId, r);
  }
  return byId;
}

/**
 * Rebuild the stored transcript into `host`.
 *
 * @param live  the conversation is still answering: a call in its newest turn
 *   without a result is still running, not lost.
 * @param open  its last turn is not over — answering, or waiting on an approval
 *   or a question — so a drawing held back in it for its redraw stays held.
 * @returns the newest assistant turn drawn, with the id of its message — for a
 *   run of this tab that is still in it (`openChat`).
 */
function drawTranscript(host, messages, { live = false, open = live } = {}) {
  host.innerHTML = '';
  // The calls of a still-running turn that have no result yet — see `stream`.
  state.waitingCalls = new Map();
  /** @type {{ turn: any, id: string } | null} */
  let newestTurn = null;
  const resultsByCallId = resultsOf(messages);

  const newest = messages.findLastIndex((m) => m.role === 'assistant');
  /** Where the next message goes: the transcript, or the fold of a quiet scheduled run (spec B.4). */
  let into = /** @type {HTMLElement} */ (host);
  messages.forEach((m, i) => {
    if (m.role === 'user' || m.role === 'assistant') {
      if (!m.quiet) into = host;
      else if (into === host) {
        const fold = quietRunFold();
        host.append(fold.node);
        into = fold.body;
      }
    }
    if (m.role === 'user') into.append(userMessage(m.text, m.attachments || [], m.id, m.createdAt, m.skills || []));
    // A summary is what the model reads in place of the older turns; the
    // person still has those turns, so it is not drawn among them.
    else if (m.role === 'summary') return;
    // Nothing could answer (Task 5c): the key card, whole only as the conversation's last word, else its first line.
    else if (m.role === 'assistant' && m.needKey) into.append(needKeyCard(m.needKey, !live && m === messages.at(-1)));
    // Placed before it is filled, so a step that only read pages can join the
    // web card the step before it ended on — see `webCard` in render.js.
    else if (m.role === 'assistant') {
      const turn = assistantMessage();
      into.append(turn.node);
      // The turn ends where the next thing said is the person's, or nothing.
      const next = messages.slice(i + 1).find((x) => x.role === 'user' || x.role === 'assistant');
      turn.hydrate(m, resultsByCallId, { pending: live && i === newest, endsTurn: !next || next.role === 'user' });
      // Another model answered in place of the one chosen (Task 5c): the same line as when it happened.
      if (m.fallback) turn.node.prepend(fallbackNote(m.fallback));
      for (const [id, handle] of turn.waiting) state.waitingCalls.set(id, handle);
      if (i === newest) newestTurn = { turn, id: m.id };
      // Its provider broke off, and nothing has been said since: not finished, and one press carries on from here (Task 2c).
      if (m.cutOff && !live && m === messages.at(-1)) into.append(stopNote('cut_off', t('stop.cut_off'), continueHere));
    }
  });
  // A drawing held back for a redraw that never came is shown, in every turn that is over.
  settleHeldDrawings(host, { lastOpen: open });
  return newestTurn;
}

/**
 * Watch a scheduled task or a workflow work, the way a chat is watched.
 *
 * Those runs happen on the server with nobody attached, so there is no stream
 * to rejoin — opening the conversation showed whatever had been saved when it
 * was opened and nothing after, which read as "it only shows the result". Each
 * step is saved as it finishes, so while the server says the run is still going
 * this asks again every couple of seconds and redraws when there is more: the
 * request, the tool steps and the reply appear in order as they happen.
 *
 * One timer, tied to the conversation on screen; opening another one, or the
 * run ending, stops it.
 */
let backgroundFollow = null;
const BACKGROUND_FOLLOW_MS = 2500;
/** The conversation whose background run is being followed, while it runs — the jump button's dots. */
let followingChat = null;

function followBackground(id, seen) {
  clearTimeout(backgroundFollow);
  followingChat = id;
  paintJump();
  setStatus(t('status.background'));
  const signature = (messages) => `${messages.length}:${messages.at(-1)?.id || ''}`;
  let last = signature(seen);

  const tick = async () => {
    backgroundFollow = null;
    if (state.chatId !== id) return;
    let data;
    try {
      data = await api.chat(id);
    } catch {
      backgroundFollow = setTimeout(tick, BACKGROUND_FOLLOW_MS * 2);
      return;
    }
    if (state.chatId !== id) return;

    const now = signature(data.messages || []);
    if (now !== last) {
      last = now;
      const host = $('messages');
      const scroller = host.closest('.thread') || document.scrollingElement;
      const atBottom = !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
      host.setAttribute('aria-busy', 'true');
      drawTranscript(host, data.messages || [], { live: true });
      host.setAttribute('aria-busy', 'false');
      setEmpty(!(data.messages || []).length);
      // Stay with the newest step unless they scrolled up to read something.
      if (atBottom && scroller) scroller.scrollTop = scroller.scrollHeight;
    }

    if (data.background) {
      backgroundFollow = setTimeout(tick, BACKGROUND_FOLLOW_MS);
    } else {
      followingChat = null;
      paintJump();
      setStatus(null);
      // The run is over: an answer it broke off in is said not to be finished, and can be carried on from here.
      if ((data.messages || []).at(-1)?.cutOff) drawTranscript($('messages'), data.messages);
      // And a drawing it held back for a redraw that never came is shown.
      settleHeldDrawings($('messages'));
      refreshChats({ background: true }).catch(() => {});
    }
  };
  backgroundFollow = setTimeout(tick, BACKGROUND_FOLLOW_MS);
}

/**
 * The conversation on its way to the screen.
 *
 * Pressing one used to change nothing until its answer came back, so a slow
 * database looked like a dead click, and pressing another meanwhile left both on
 * their way: each drew itself as it arrived, and whichever came back *last* won,
 * however long ago it was pressed (owner, 2026-11-04). So a press now takes the
 * screen at once, says it is loading, and cancels the one before it. Only the
 * newest press may draw anything; `newestOpen` is what says which that is, and
 * aborting is only so the older request stops costing anything.
 */
const newestOpen = newestOnly();
/** @type {AbortController | null} */
let openingAbort = null;
/** What was on screen before the loading began, to return to if this never arrives. */
let backTo = null;
let backToProject = null;

function setChatLoading(loading) {
  state.opening = loading;
  $('chat-loading').hidden = !loading;
  $('messages').setAttribute('aria-busy', String(loading));
  // Nothing goes anywhere until there is a conversation on screen to send it to.
  refreshSendState();
}

/** Stop waiting for whatever is on its way, and let its answer be dropped when it comes. */
function stopOpening() {
  openingAbort?.abort();
  openingAbort = null;
  newestOpen();
  if (state.opening) setChatLoading(false);
}

/**
 * Everything on screen that described the conversation being left.
 *
 * A conversation is its own context on the server — a new one starts with
 * nothing behind it — but the interface was still showing the previous one's
 * numbers: the token count for its last turn, and the plan it was working
 * through. Both only changed once a new turn produced new ones, so a fresh
 * chat looked like a continuation of the old one until you sent something,
 * which is a reasonable thing to conclude from what was on the screen and
 * completely wrong.
 */
function clearConversationView() {
  state.files = [];
  state.transcript = [];
  state.liveTools = [];
  state.sentFiles = [];
  state.sentTexts = [];
  state.sentUploads = [];
  closeToolPane();
  renderContext(null);
  renderFilesChip();
  renderRail();
  // The header describes the conversation, and this is a different one — so the
  // breadcrumb has to let go of the last conversation's project, or a blank
  // chat keeps claiming to be filed under whatever you were just reading.
  renderTopbar();
  // The composer may still be showing the last one's queue.
  renderQueue();
  renderUsage({ input: 0, output: 0, cost: 0, priced: false });
  renderProgress([], { fresh: true });
  resetDetailAutoOpen();
  $('messages').innerHTML = '';
  $('status-host').innerHTML = '';
  hideApproval();
}

/**
 * The screen taken for `id` before its answer is back: its name, its row, and a
 * ring turning. On the way back from a failure, where they came from is already
 * known, and what is on screen is the conversation that failed.
 */
function beginOpening(id, restoring) {
  if (!state.opening && !restoring) {
    backTo = state.chatId;
    backToProject = state.pendingProject;
  }
  // The incognito one being left is deleted on the way out: there is no returning to it.
  if (backTo && backTo === state.incognitoChat && backTo !== id) backTo = null;
  leaveIncognito(id);
  state.chatId = id;
  state.project = null;
  state.pendingProject = null;
  clearConversationView();
  setStatus(null);
  setRunning(!!runHere());
  setEmpty(false);
  $('chat-title').textContent = state.chats?.find((c) => c.id === id)?.title || t('chat.untitled');
  for (const row of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.chat-row'))) {
    row.classList.toggle('is-active', row.dataset.chat === id);
  }
  setChatLoading(true);
}

/** It did not arrive. Back where they were, and said once. */
async function openFailed(id, replacing, restoring) {
  openingAbort = null;
  setChatLoading(false);
  if (!restoring) toast(t('chat.openFailed'), 'error');
  // Deleted on another device, most likely: its row should not still be offered.
  refreshChats().catch(() => {});
  // The same conversation, refreshing: its messages are all still up.
  if (!replacing) {
    const run = runs.get(id);
    if (run) showStage(run);
    return false;
  }
  const back = restoring ? null : backTo;
  if (back && back !== id) {
    await openChat(back, { restoring: true });
    return false;
  }
  startBlankChat(backToProject, { stayOnPage: true });
  return false;
}

/**
 * @param {string} id
 * @param {{ restoring?: boolean, inBot?: boolean }} [options]  `restoring`: going back after
 *   another would not open, so one more failure ends at a blank conversation rather than
 *   going round again. `inBot`: a bot's conversation, opened inside the Bot page, which
 *   stays (owner, 2026-11-10).
 * @returns {Promise<boolean>} whether this conversation is the one that landed:
 *   false when another press overtook it, or it would not open.
 */
async function openChat(id, { restoring = false, inBot = false } = {}) {
  openingAbort?.abort();
  const abort = new AbortController();
  openingAbort = abort;
  const current = newestOpen();
  /*
   * Refreshing the conversation already on screen — a run ending, a move to
   * another project, its own row pressed again — keeps its messages up. A ring
   * over a transcript that is about to come back identical is only a flicker.
   */
  const replacing = !!state.opening || id !== state.chatId;

  clearTimeout(backgroundFollow);
  backgroundFollow = null;
  followingChat = null;
  setComposeMode(null);
  hideRun();
  // A conversation replaces whichever shelf was on screen — one it was pressed
  // from, that is. Going back after a failure was nobody's press, and a shelf open
  // by then was opened after it.
  if (!restoring && !inBot) {
    closeSidebar();
    leavePages();
  }
  if (replacing) {
    // Files were staged for the conversation you were in, not this one. Carrying
    // them across would attach a screenshot to a completely unrelated question.
    // Only then: a refresh is the same conversation, and what is waiting to go
    // into it should still be waiting when the last turn finishes.
    clearStaged();
    clearSkills();
    beginOpening(id, restoring);
  } else leaveIncognito(id);

  let answer;
  try {
    answer = await api.chat(id, { signal: abort.signal });
  } catch {
    if (!current()) return false;
    return openFailed(id, replacing, restoring);
  }
  if (!current()) return false;
  openingAbort = null;
  if (state.opening) setChatLoading(false);

  const { chat, messages, pendingApproval, pendingQuestion, context, project, files, running, background } = answer;
  state.chatId = id;
  // Not `chat.model`. There is one model for the whole app, so a conversation
  // opened today runs on whatever is chosen today — the stored value is history
  // of what it was created with, not a second setting competing with this one.
  state.model = state.boot.prefs.defaultModel;
  state.project = project || null;
  state.files = files || [];
  state.transcript = messages || [];
  state.liveTools = [];
  state.sentFiles = [];
  state.sentTexts = [];
  state.sentUploads = [];
  closeToolPane();
  renderFilesChip();
  renderRail();
  /**
   * Deliberately no `clearQueue()` here.
   *
   * The queue used to be one list on `state`, so arriving in a conversation had
   * to wipe whatever was typed into the last one. It now belongs to the run it
   * was typed into, which is both more correct and the only thing that works
   * with two conversations answering at once: a line queued in one must still
   * be there, and still be deliverable, after a glance at the other.
   * `renderQueue()` below draws whichever list belongs to this conversation.
   */
  // Opening a stored conversation abandons the blank one you were sitting in.
  state.pendingProject = null;
  refreshModelFacts();

  $('chat-title').textContent = chat.title || t('chat.untitled');
  setEmpty(messages.length === 0);
  renderTopbar();

  const host = $('messages');

  /**
   * Do not read the whole conversation out again.
   *
   * `#messages` is `aria-live="polite"`, which is right for the one thing it is
   * there for — a reply arriving a token at a time while the person waits. It
   * is wrong for this, where the entire transcript is torn down and rebuilt:
   * every message counts as an addition, so opening a chat announced all of it,
   * from the top, every time.
   *
   * `aria-busy` is the mechanism for exactly this. Assistive technology holds
   * off while it is true and takes the finished result as one change, rather
   * than narrating the construction.
   */
  host.setAttribute('aria-busy', 'true');
  const newestTurn = drawTranscript(host, messages, { live: !!running || !!background, open: !!running || !!background || !!pendingApproval?.length || !!pendingQuestion });
  // A card suggesting connectors says where they stand now, not when it was drawn.
  refreshConnectorCards();

  /**
   * If this conversation is mid-answer in this tab, its live nodes go back on
   * the end — still streaming, exactly where they were.
   *
   * This is what makes leaving and coming back free. The run never stopped; its
   * stage was simply not in the document. Appended *after* the stored
   * transcript because that is where it belongs: the turn in flight is the last
   * thing in the conversation.
   *
   * The stored messages above may already include turns this run has finished
   * and persisted — `message` events seal a block and the server writes it — so
   * the stage is pruned of anything now duplicated by the database before it
   * goes back up. Whatever is still streaming has no stored copy yet and stays.
   */
  const live = runs.get(id);
  // A fold being drawn belongs to the conversation that started it; arriving
  // somewhere else takes it down rather than leaving Send disabled here.
  for (const other of runs.all()) {
    if (other.compacting && other !== live) {
      other.compacting = false;
      compactBar.finish(false);
    }
  }
  if (live) {
    /*
     * The block it is in may be saved already — a step's words and calls are
     * stored before the calls run — and then it was just drawn above, its calls
     * waiting. That drawn copy becomes the run's: its stage copy goes, its next
     * call is drawn there, and its results land on the rows on screen. They used
     * to land on rows no longer in the page, while the ones on screen spun until
     * the conversation was opened again (code review, 2026-10-25).
     */
    const stored = live.sealed && live.sealedId && newestTurn?.id === live.sealedId;
    for (const node of [...live.stage.children]) {
      if (node !== live.turn?.node || stored) node.remove();
    }
    if (stored) live.turn = newestTurn.turn;
    for (const [callId, handle] of state.waitingCalls) {
      if (!live.toolHandles.has(callId)) continue;
      live.toolHandles.set(callId, handle);
      state.waitingCalls.delete(callId);
    }
    showStage(live);
  }

  // Built. Anything appended from here — a streaming reply — is announced
  // normally, which is what the live region exists for.
  host.setAttribute('aria-busy', 'false');

  // The composer, the stop button and the status line all describe whatever is
  // happening in *this* conversation, which may be nothing or may be a turn
  // that has been running since before you left.
  setRunning(!!live || !!running);
  setStatus(live ? live.status : running ? t('status.reconnecting') : null);
  if (!live && background) followBackground(id, messages);
  renderQueue();
  if (!live && !running) void flushLeftover(id);

  // Whether this conversation is actually waiting on a yes is a question about
  // the risk rules and the account's policy, both of which live on the server —
  // so it answers it. Deciding here meant showing an approval bar for calls that
  // would never have been gated, under "auto" and "read-only" alike.
  if (pendingApproval?.length) showApproval(pendingApproval);
  else hideApproval();
  // A turn paused on a form: the card comes back with the conversation.
  if (pendingQuestion && !live) showQuestion(pendingQuestion);

  // The rail should describe *this* conversation, so rebuild it from the last
  // plan in the transcript rather than leaving the previous chat's steps up.
  const lastPlan = [...messages]
    .reverse()
    .flatMap((m) => m.toolCalls || [])
    .find((c) => c.name === 'update_plan');
  renderProgress(lastPlan?.input?.steps || [], { fresh: true });
  renderContext(context);
  // The token line describes the turn that just ran, and no turn has run in
  // this conversation yet — the previous chat's number is not this one's.
  renderUsage({ input: 0, output: 0, cost: 0, priced: false });
  resetDetailAutoOpen();

  await refreshChats();
  if (!current()) return false;
  scrollToEnd();

  /**
   * Still answering, and this tab was not the one asking.
   *
   * Reload the page mid-turn, or open the conversation on a second device, and
   * the work is genuinely still going: the server keeps the loop alive when the
   * browser leaves, and every step it takes is written down as it happens. What
   * was missing was any way back in. The transcript above is rebuilt from those
   * saved steps, so the progress so far is already on screen; this walks back
   * into the run itself, so the rest of it arrives live rather than in one lump
   * when the turn finally ends.
   *
   * `live` first, because a run this tab already owns needs none of it — its
   * stage went back on the page a few lines above, still streaming.
   *
   * Not awaited: a turn can run for minutes and `openChat` is what the interface
   * waits on before it considers the conversation open.
   */
  if (!live && running?.runId) {
    someoneElseIsRunning(id)
      .then(async (taken) => {
        // They navigated somewhere else while we were asking. Whatever the
        // answer was, it is about a conversation that is no longer on screen.
        if (state.chatId !== id) return;

        // Nobody else is on it: walk back into the run itself.
        if (!taken) return stream(undefined, undefined, { rejoin: running.runId });

        /**
         * A tab of this browser is narrating it, so follow rather than rejoin.
         *
         * Rejoining would claim the lease, supersede that tab mid-sentence, and
         * blank an answer somebody is reading. `following` marks this run as a
         * spectator: it draws, it never sends, and it must not answer the
         * ownership question for anyone else — see `answerOwnership`.
         */
        const run = runs.start(id, {
          abort: new AbortController(),
          runId: running.runId,
          following: true,
        });
        if (!run) return;
        showStage(run);
        setRunning(true);
        try {
          await mirrorRun(run);
        } finally {
          // Or this tab keeps claiming to own a run that finished, and the next
          // conversation opened here follows a ghost instead of rejoining.
          runs.finish(id);
          if (state.chatId === id) setRunning(false);
        }
      })
      .catch(() => {
        /* `stream` reports its own failures; a lost race with another tab is not one */
      });
  }
  return true;
}

/**
 * A blank conversation that does not exist yet.
 *
 * Pressing New chat used to create a row immediately, so opening the app and
 * changing your mind left "New chat" in the sidebar forever — and doing it a
 * few times left a column of identical ones. Nothing is stored until the first
 * message; the send path already created the very first conversation that way,
 * so this is the same road for every one after it.
 */
/**
 * "Setting up a workflow" / "a scheduled task", above the composer.
 *
 * Begun from a shelf's "Describe it to the assistant", a blank chat looked like
 * any other, so there was no telling that what was typed would be saved as a
 * workflow rather than answered. The chip says so, ✕ drops it, and the first
 * message carries it to the server, which tells the model which shelf it is for.
 */
function setComposeMode(mode) {
  state.composeMode = mode === 'workflow' || mode === 'schedule' ? mode : null;
  const chip = $('composer-mode');
  chip.hidden = !state.composeMode;
  if (!state.composeMode) return;
  chip.dataset.mode = state.composeMode;
  $('composer-mode-icon').textContent = state.composeMode === 'workflow' ? '⛓' : '⏰';
  $('composer-mode-text').textContent = t(state.composeMode === 'workflow' ? 'composer.modeWorkflow' : 'composer.modeSchedule');
}

$('composer-mode-clear').addEventListener('click', () => setComposeMode(null));

/**
 * @param {{ keepDraft?: boolean, stayOnPage?: boolean }} [options]  `keepDraft`
 *   keeps the files and skills already picked — a conversation started from a
 *   project's page takes with it what was picked there. `stayOnPage` leaves a
 *   shelf open over it (`chatGone`).
 */
function startBlankChat(project = null, options = {}) {
  const { keepDraft = false, stayOnPage = false } = options;
  // A conversation pressed a moment ago, still on its way, must not land on this.
  stopOpening();
  leaveIncognito();
  // Same reason as `openChat`: the run carries on, but its nodes come off the
  // page so they are not sitting in the blank conversation now on screen.
  hideRun();
  setStatus(null);
  if (!stayOnPage) leavePages();
  if (!keepDraft) {
    clearStaged();
    clearSkills();
  } else {
    // Off the project's page and into the composer: the draft is drawn here now.
    renderStaged();
    renderSkillChips();
  }
  state.chatId = null;
  // After the id has gone: send or stop depends on whose run this is, and asked
  // before, a blank conversation kept the Stop of the one just left.
  setRunning(false);
  setComposeMode(null);
  state.pendingProject = project;
  state.project = project;
  clearConversationView();
  $('chat-title').textContent = project ? t('chat.newIn', { project: project.name }) : t('nav.newChat');
  setEmpty(true);
  // Nothing in the sidebar is selected any more, because what you are looking
  // at is not in it.
  for (const row of document.querySelectorAll('.chat-row.is-active')) row.classList.remove('is-active');
  $('input').focus();
}

$('new-chat').addEventListener('click', () => {
  closeSidebar();
  startBlankChat();
});

/* ── incognito ─────────────────────────────────────────────────────
 *
 * A conversation that is not kept. Chosen on a blank conversation outside a
 * project, before anything is sent; from then on the server keeps it out of
 * every list, search, export and memory, and the browser deletes it the moment
 * its owner leaves it — another conversation, a new one, or the tab closing.
 * The server's sweep removes any that slipped past (a crashed browser) within
 * a day.
 */
state.incognito = false;
state.incognitoChat = null;

function renderIncognito() {
  const inside = !!state.incognitoChat && state.chatId === state.incognitoChat;
  const blank = !state.chatId && !state.pendingProject;
  // On the Bot page the switch stays: it turns incognito on and off with the bot (owner, 2026-11-10).
  const withBots = botsShowing();
  const on = inside || ((blank || withBots) && state.incognito);
  const toggle = /** @type {HTMLButtonElement} */ ($('incognito-toggle'));
  toggle.hidden = !(blank || inside || withBots);
  toggle.setAttribute('aria-pressed', String(on));
  // Fixed once it exists: a conversation cannot be made to have been kept.
  toggle.disabled = inside && !withBots;
  $('incognito-banner').hidden = !on;
  document.body.classList.toggle('is-incognito', on);
}

/** Throw away the incognito conversation being left, unless `nextId` is it. */
function leaveIncognito(nextId = null) {
  const id = state.incognitoChat;
  if (id && id !== nextId) {
    api.discardChat(id);
    state.incognitoChat = null;
  }
  if (nextId !== id) state.incognito = false;
}

$('incognito-toggle').addEventListener('click', () => {
  const withBots = botsShowing();
  if (state.chatId && !withBots) return;
  state.incognito = !state.incognito;
  renderIncognito();
  toast(t(state.incognito ? 'incognito.on' : 'incognito.off'));
  // The bot on screen opens again, incognito or in its own chat.
  if (withBots) botPage.incognitoChanged().catch((err) => toast(err.message, 'error'));
  $('input').focus();
});

// Closing the tab or reloading is leaving too. `pagehide` fires where
// `unload` does not (mobile Safari, the back-forward cache).
window.addEventListener('pagehide', () => {
  if (state.incognitoChat) api.discardChat(state.incognitoChat);
});

/*
 * The project chip is gone.
 *
 * It named the project a second time, in the one row that also has to hold the
 * conversation's title: for a pinned project the sidebar was already saying it,
 * and for an unpinned one the breadcrumb left of the title says it and goes
 * there when pressed. Two buttons carrying the same word, one of them pushing
 * the title into the chips beside it. `#chat-project` is the one that stayed.
 */

/**
 * The documents made in this conversation.
 *
 * The card in the transcript is where a file is born and where you look for it
 * five seconds later. An hour and forty turns later it is somewhere above, and
 * scrolling for it is not a feature — hence a chip that always knows.
 */
function renderFilesChip() {
  const chip = $('files-chip');
  const files = state.files || [];
  chip.hidden = !files.length;
  if (!files.length) return;

  chip.textContent = files.length === 1 ? t('chat.filesOne') : t('chat.files', { n: files.length });
  chip.title = files.map((file) => file.name).join('\n');
}

/** Remember a file the run just produced, replacing an earlier version of it. */
/**
 * Hand the sent bubble over to the server's copy, and let the blobs go.
 *
 * The optimistic bubble is drawn from local `blob:` previews, because the
 * server copy is not fetchable until the message exists — that part is
 * deliberate and stays. What was missing is the other half: once the send
 * succeeds those previews are never needed again, and nothing revoked them.
 * `clearStaged`, `clearQueue` and the queue-drop handler all revoke correctly;
 * the *sent* bubble simply kept its URLs, and `openChat` then dropped the nodes
 * with `innerHTML = ''` without touching them. A pasted screenshot is several
 * megabytes pinned for the lifetime of the tab, per message.
 *
 * The tiles are redrawn from the stored files rather than left blank: they now
 * open the file when pressed, and a picture reads its small stored copy back.
 */
function settleAttachments(node, previews, ids) {
  const strip = node.querySelector('.msg__files');
  if (strip && ids.length) {
    strip.replaceWith(
      sentFiles(
        previews.map((f, i) => ({
          id: ids[i],
          name: f.name,
          mime: f.mime,
          isImage: f.isImage,
          // A PDF's first page is already in hand; a picture reads its stored copy.
          thumb: f.isImage ? null : f.thumb,
          excerpt: f.excerpt,
        })),
      ),
    );
  }
  for (const file of previews) {
    if (!file?.preview) continue;
    URL.revokeObjectURL(file.preview);
    file.preview = null;
  }
}

/**
 * The files a message just took, for "Used in this session" in the side panel —
 * the transcript it is drawn from only holds them after a reload. Only for the
 * conversation on screen: the panel is about that one.
 *
 * @param {string} chatId  where the message went
 * @param {string | undefined} messageId  so the stored copy is not counted twice
 * @param {{ name: string, mime?: string }[]} previews  in the same order as `ids`
 * @param {string[]} ids
 */
function noteUploads(chatId, messageId, previews, ids) {
  if (!ids.length || state.chatId !== chatId) return;
  const files = ids.map((id, i) => ({ id, name: previews[i]?.name || '', mime: previews[i]?.mime || '' }));
  state.sentUploads = [...(state.sentUploads || []), { messageId: messageId || null, files }];
  renderRail();
}

function noteFile(file) {
  if (!file?.id) return;
  state.files = [file, ...(state.files || []).filter((other) => other.id !== file.id)];
  renderFilesChip();
  renderRail();
  offerPreview(file);
}

/* ── a document opens itself ───────────────────────────────────── */

/**
 * The file the assistant just made, on screen without being asked for.
 *
 * The reason to ask for a report is to read it, and the card in the transcript
 * is one more press between the two. So a document the assistant produces opens
 * in the panel on its own.
 *
 * Doing that naively is worse than not doing it. The rules below are what keep
 * it from becoming a thing people switch off:
 *
 *   - **Once per turn.** Closing it means closed, exactly like the plan panel.
 *     A panel that reappears every time the assistant saves is a fight.
 *   - **The last file, not the first.** A turn that writes a .docx and then an
 *     .html preview of it should end on the .html — so the open is deferred a
 *     moment and the newest arrival wins, rather than flickering through each.
 *   - **A rewrite refreshes rather than pops.** `update_file` on the document
 *     already showing is not a new thing to look at; it is the same thing,
 *     changed, and the panel simply re-reads it.
 *   - **Never on a narrow screen**, where the panel covers the whole window —
 *     burying the conversation mid-turn is not a preview, it is an interruption.
 *   - **Never while an approval is waiting.** That prompt is the thing to read.
 */
let previewedThisRun = false;
let previewTimer = null;
let previewWanted = null;

function resetAutoPreview() {
  previewedThisRun = false;
  clearTimeout(previewTimer);
  previewTimer = null;
  previewWanted = null;
}

/** Everything `shouldAutoPreview` needs to know, read fresh. */
const previewConditions = (file) => ({
  prefOn: state.boot?.prefs?.autoPreview !== false,
  alreadyOpened: previewedThisRun,
  width: window.innerWidth,
  showingId: viewer.showing(),
  fileId: file.id,
  approving: $('approval')?.hidden === false,
  elsewhere: !!pages.showing() || !!projectPage.showing(),
});

function offerPreview(file) {
  // A rewrite of what is already open: the panel re-reads it in place. Not an
  // occasion to open anything, and it happens whatever the setting says —
  // showing a stale rendering of a file that just changed is the one thing
  // this panel exists to prevent.
  if (viewer.showing() === file.id) {
    viewer.reopen();
    return;
  }

  if (!shouldAutoPreview(previewConditions(file)).open) return;

  previewWanted = file;
  clearTimeout(previewTimer);
  // Long enough that a second file written in the same breath replaces this
  // one — a turn that writes a .docx and then an .html preview of it should
  // land on the .html rather than flickering through both — and short enough
  // that it still reads as a consequence of the first.
  previewTimer = setTimeout(() => {
    previewTimer = null;
    const wanted = previewWanted;
    previewWanted = null;
    // Asked again at the moment of opening, not only when the file arrived: an
    // approval prompt, or a panel the user opened in between, changes the answer.
    if (!wanted || !shouldAutoPreview(previewConditions(wanted)).open) return;
    previewedThisRun = true;
    viewer.open({ id: wanted.id, name: wanted.name });
  }, 600);
}

$('files-chip').addEventListener('click', () => {
  if (guestStop()) return;
  const files = state.files || [];
  if (!files.length) return;

  openMenu(
    $('files-menu'),
    $('files-chip'),
    files.map((file) => ({
      label: file.name,
      hint: humanSize(file.bytes || 0),
      run: () => viewer.open({ id: file.id, name: file.name }),
    })),
  );
});

/* ── the shelves: Projects, Artifacts, Scheduled ────────────────── */

/**
 * Pages, not dialogs.
 *
 * A shelf is somewhere you go: you look through what is there and pick one.
 * A sheet floating over the transcript is the wrong shape for that — small,
 * temporary, and implying you were in the middle of something. So these take
 * the place of the conversation until you leave them.
 */
const pages = createPages({
  // A run started from a shelf opens its conversation at once; say so in the list.
  onRunStarted: () => refreshChats({ background: true }).catch(() => {}),
  openProject: (id) => openProjectPage(id),
  openViewer: (id) => viewer.open({ id }),
  openChat: (id) => openChat(id),
  onLeave: () => leavePages(),
  /**
   * "Describe it to the assistant" — in a new conversation, not the last one.
   *
   * This was `leavePages()` and a toast, which put the person back in
   * whatever conversation they had open before, so a new scheduled job was
   * described into the middle of an unrelated thread. A blank conversation,
   * with the sentence already begun, is what "new" means.
   */
  onDescribe: (starter, mode) => {
    leavePages();
    closeSidebar();
    startBlankChat();
    // After the blank chat, which clears any mode left from before.
    setComposeMode(mode || null);
    if (starter) setComposerText(starter);
  },
  onNewProject: () => openProjectForm(),
  // The sidebar keeps its own short list of scheduled work; a task written
  // anywhere has to reach it.
  onTasksChanged: () => refreshTasks().catch(() => {}),
  // The Automations page counted what needs the person: the rail says the same.
  onAutoSummary: (summary) => autoBadge.paint(summary),
  // Restored or deleted on the Archive shelf: the sidebar list changes with it.
  onChatsChanged: () => refreshChats().catch(() => {}),
  onChatDeleted: (id) => chatGone(id),
  // The rail holds one thing at a time, the same rule as a file: open it if it
  // was closed, and let whatever else was in it stand down.
  onPaneOpen: () => {
    closeToolPane();
    viewer.close();
    borrowDetail();
    $('app').classList.add('is-taskpane');
  },
  onPaneClose: () => {
    $('app').classList.remove('is-taskpane');
    returnDetail();
  },
  // The same moves as `gotoShelf`, for the rail's way onto the workflow form.
  onShowPage: () => {
    projectPage.hide();
    botPage.hide();
    onPage(true);
  },
});

/**
 * One project, on its own page.
 *
 * Opened from the shelf, from the header chip, and straight after creating one
 * — every route into a project lands in the same place, which is the only way
 * "my project" means one thing.
 */
const projectPage = createProjectPage({
  openChat: (id) => openChat(id),
  onBack: () => gotoShelf('projects'),
  // The same panel a file card in a transcript opens, so a project's output
  // shelf reads its documents exactly the way the conversation that made them
  // does — one viewer, not two that drift.
  openFile: (file) => viewer.open(file),
  // The one form, shared. A second copy on the project page would drift from
  // this one, and the half that drifts is the half nobody is looking at.
  newTask: (options) => newTask(options),
  openTask: (id) => {
    pages.showTask(id).catch((err) => toast(err.message, 'error'));
  },
  // The project page's + is the composer's: one menu, one tray, one set of skills.
  openPlus: (anchor) => openPlusMenu(anchor, plusDeps),
  // Something ready to go besides the words: a file that finished uploading.
  draftReady: () => staged.some((f) => f.id),
  // Whether a source goes straight to storage, and how big it may be (the composer's limits).
  attachmentLimits: () => state.boot?.attachments,
  // The page is on screen: what is already picked is drawn above its box.
  onShow: () => {
    botPage.hide();
    renderStaged();
    renderSkillChips();
  },
  startChat: async (project, text) => {
    // What was picked on the project's page goes with the conversation.
    await newChatInProject(project, { keepDraft: true });
    // Through the same path as everything else that fills the box. This one
    // happened to work — `requestSubmit()` does not care that the button is
    // disabled — but two ways of doing it is how the other one broke.
    setComposerText(text);
    $('composer').requestSubmit();
  },
});

/** The create-a-project form, which the Projects shelf opens. */
function openProjectForm() {
  $('project-form-name').value = '';
  $('project-form-about').value = '';
  $('project-form-error').textContent = '';
  $('project-form').showModal();
  $('project-form-name').focus();
}

$('project-form-cancel').addEventListener('click', () => $('project-form').close());
$('task-form-cancel').addEventListener('click', () => $('task-form').close());

$('project-form-save').addEventListener('click', async () => {
  const name = $('project-form-name').value.trim();
  const error = $('project-form-error');
  if (!name) {
    error.textContent = t('project.namePrompt');
    return;
  }
  try {
    const { project } = await api.createProject({
      name,
      instructions: $('project-form-about').value.trim(),
    });
    $('project-form').close();
    toast(t('proj.created', { name: project.name }));
    // Straight into the new project rather than back to the shelf: you named it
    // because you were about to use it.
    openProjectPage(project.id);
  } catch (err) {
    error.textContent = err.message;
  }
});

$('open-artifacts').addEventListener('click', () => {
  closeSidebar();
  gotoShelf('artifacts');
});

/**
 * Automations: workflows and scheduled tasks, one page with the two as tabs (owner,
 * 2026-11-08), opened at the tab used last. Its badge counts what needs the
 * person, refreshed by the moments listed in automations.js — no timer of its own.
 */
// A guest has no automations to count, and is refused the count (server/guests.js): nothing is asked for one.
const autoBadge = createAutoBadge({ api: { autoSummary: () => (guestNow() ? Promise.resolve(null) : api.autoSummary()) }, button: $('open-automations'), badge: $('auto-badge') });
$('open-automations').addEventListener('click', () => {
  closeSidebar();
  gotoShelf(lastAutoTab());
});

/** An `#automations/…` address (or an old `#bot/workflows…` one) — a reload on the Automations page, or a link to it — lands there. */
function openAutoFromLink() {
  const route = readAutoHash();
  if (!route || !state.boot || guestStop()) return;
  projectPage.hide();
  botPage.hide();
  onPage(true);
  pages.showAutomations(route.tab, route.id).catch((err) => toast(err.message, 'error'));
}
window.addEventListener('hashchange', openAutoFromLink);

/*
 * The Bot page borrows the home chat (owner, 2026-11-10: "the Bot page's chat should be as
 * smooth as the home chat, the same box, the same background"). A bot's own conversation
 * is this transcript and this box, moved into the page's middle column: thinking and text
 * stream as they do here, files go with a message, the modes, the model chip and incognito
 * all hold. A group chat borrows the box alone. Each moved element leaves a mark where it
 * lives, and goes back there when the page closes.
 */
const lentHome = new Map();
/** @param {HTMLElement} slot @param {('thread' | 'dock')[]} ids */
function lendHome(slot, ids) {
  for (const id of /** @type {const} */ (['thread', 'dock'])) {
    const el = $(id);
    if (ids.includes(id)) {
      if (!lentHome.has(id)) {
        const mark = document.createComment(`${id} lives here`);
        el.before(mark);
        lentHome.set(id, mark);
      }
      // Moved only when it is not there already: moving a focused box blurs it.
      if (el.parentElement !== slot) slot.append(el);
      el.hidden = false;
    } else if (lentHome.has(id)) {
      lentHome.get(id).replaceWith(el);
      lentHome.delete(id);
      el.hidden = true;
    }
  }
}
function giveHomeBack() {
  for (const [id, mark] of lentHome) mark.replaceWith($(id));
  lentHome.clear();
  composerHook = null;
  sendBlocker = null;
  placeholderFor = null;
  // A bot's incognito conversation is thrown away with the page, as any incognito one is when left.
  if (state.incognitoChat && state.chatId === state.incognitoChat) leaveIncognito();
  refreshSendState();
  fitPlaceholder();
}
/** A bot's conversation, opened in the borrowed transcript. @param {string} chatId @param {{ incognito?: boolean }} [options] */
async function openBotChat(chatId, { incognito = false } = {}) {
  if (state.incognitoChat && state.incognitoChat !== chatId) {
    api.discardChat(state.incognitoChat);
    state.incognitoChat = null;
  }
  if (incognito) state.incognitoChat = chatId;
  const landed = await openChat(chatId, { inBot: true });
  renderIncognito();
  return landed;
}

/** The steps that change the team: the Bot page reads it again as each one lands (owner, 2026-11-10). */
const TEAM_STEPS = new Set(['create_bot', 'update_bot', 'create_group', 'update_group']);
const teamCalls = new Set();

/**
 * Bot: the person's team of bots, led by Chief, and their group chats (bots.js, owner
 * 2026-11-09). A page of its own in the conversation's place, like a project's.
 */
const botPage = createBotPage({
  toast,
  home: {
    input: /** @type {HTMLTextAreaElement} */ ($('input')),
    lend: lendHome,
    giveBack: giveHomeBack,
    open: openBotChat,
    // A group chat on screen: no conversation of the home chat's is open, and incognito stays as it was set.
    blank: () => {
      const keep = state.incognito;
      startBlankChat(null, { stayOnPage: true });
      state.incognito = keep;
      renderIncognito();
    },
    setHook: (hook) => {
      composerHook = hook;
      refreshSendState();
    },
    refreshSend: () => refreshSendState(),
    setBlocker: (fn) => {
      sendBlocker = fn || null;
    },
    incognito: () => !!state.incognito,
    model: () => state.model || undefined,
    setTitle: (text) => ($('chat-title').textContent = text),
    setPlaceholder: (text) => {
      placeholderFor = text || null;
      fitPlaceholder();
    },
  },
  openSettings: (tab) => openSettings(tab),
  openFeedback: () => feedback.open(),
  openAutomations: (tab) => gotoShelf(tab),
  // A file a bot made in a group opens as one made here does.
  openFile: (id) => viewer.open({ id }),
  onShow: () => {
    projectPage.hide();
    pages.hide();
    $('thread').hidden = true;
    $('dock').hidden = true;
    onPage(true);
  },
});
botsShowing = () => botPage.showing();
onTurnEnded = (chatId) => botPage.turnEnded(chatId);

$('open-bots').addEventListener('click', () => {
  closeSidebar();
  if (guestStop()) return;
  botPage.show().catch((err) => toast(err.message, 'error'));
});

/** A `#bot`, `#bot/b/<bot>` or `#bot/g/<group>` address lands on the Bot page there. */
function openBotsFromLink() {
  const route = readBotsHash();
  if (!route || !state.boot || guestStop()) return;
  botPage.show(route.id ? route : null).catch((err) => toast(err.message, 'error'));
}
window.addEventListener('hashchange', openBotsFromLink);

/** Everything archived, with the way back. Opening one reads it; Restore puts it back. */
$('open-archive').addEventListener('click', () => {
  closeSidebar();
  gotoShelf('archive');
});

/**
 * A conversation started from inside a project belongs to it from the first word.
 *
 * @param {{ keepDraft?: boolean }} [options]  see `startBlankChat`
 */
async function newChatInProject(project, options = {}) {
  // Read the project again rather than trusting what the sheet was showing.
  // A source added a moment ago — or in another tab — would otherwise leave the
  // header claiming the project has nothing on its shelf.
  let summary = project;
  try {
    const fresh = await api.project(project.id);
    summary = {
      id: fresh.project.id,
      name: fresh.project.name,
      grounded: fresh.project.grounded,
      // Carried for the same reason `openChat`'s copy carries it: the header
      // chip hides itself when the sidebar is already naming this project.
      // Without it here, a conversation started from inside a project showed
      // the duplicate that every other path had stopped showing.
      pinned: !!fresh.project.pinned,
      files: fresh.files.length,
    };
  } catch {
    // Offline or deleted underneath us; the sheet's copy still names it.
  }
  startBlankChat(summary, options);
}

/* ── copying and editing what you said ─────────────────────────── */

/**
 * One listener for the whole transcript rather than two per bubble.
 *
 * Messages arrive in their hundreds over a long conversation and are replaced
 * wholesale whenever one is opened; binding handlers to each would leak a
 * little every time and cost more than the feature is worth.
 */
$('messages').addEventListener('click', async (event) => {
  // A long paste opens in its own window, the same one it opened in before it was sent.
  const pasted = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (event.target).closest('[data-pasted]'));
  if (pasted) {
    event.preventDefault();
    showStoredPasted(pasted.dataset.pasted);
    return;
  }

  /**
   * Anything carrying a file id opens it — a chip, a thumbnail, an Open button.
   *
   * Checked before the message actions and before anything else, and skipped
   * for the download link beside it: that is a real navigation the browser
   * handles, and hijacking it would replace a working download with a preview
   * nobody asked for.
   */
  const openable = event.target.closest('[data-file]');
  // `data-no-open`: the share controls sit inside the card and are their own act.
  if (openable && !event.target.closest('a[download], [data-no-open]')) {
    event.preventDefault();
    viewer.open({ id: openable.dataset.file });
    return;
  }

  // A conversation "search past chats" found opens from its row (owner, 2026-10-25).
  const recalled = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (event.target).closest('[data-open-chat]'));
  if (recalled) {
    event.preventDefault();
    openChat(recalled.dataset.openChat).catch((err) => toast(err.message, 'error'));
    return;
  }

  // Connect, on a card of connectors the assistant suggested (owner, 2026-11-01).
  const connect = /** @type {HTMLElement | null} */ (/** @type {Element} */ (event.target).closest('.consug__connect'));
  if (connect) {
    const row = /** @type {HTMLElement} */ (connect.closest('.consug__row'));
    connectFromCard(row.dataset.connectorKind, row.dataset.connectorId, row.dataset.connectorName).catch((err) => toast(err.message, 'error'));
    return;
  }

  /**
   * The pill on a schedule card opens what it describes.
   *
   * A task on its own page — where the time, the instructions and "Run now"
   * are — and a workflow in its form. That is where adjusting either happens,
   * and it was three clicks and a search away from the conversation that set
   * it up. Only the pill: the rest of the card is text somebody may want to
   * select and copy.
   */
  const pill = /** @type {HTMLElement | null} */ (
    /** @type {Element} */ (event.target).closest('.schedcard__pill')
  );
  if (pill) {
    const { scheduleKind: kind, scheduleId: id } = pill.dataset;
    const failed = (err) => toast(err.message, 'error');
    // Beside the conversation, not instead of it: the transcript that set it up
    // is what somebody was reading when they pressed its card. A task and a
    // workflow alike — the rail is where the time, the repeat and the end date
    // are changed.
    pages.showScheduleInPane(kind === 'workflow' ? 'workflow' : 'task', id).catch(failed);
    return;
  }

  const button = event.target.closest('.msg__action');
  if (!button) return;

  // A button clicked with the pointer keeps focus, which used to leave the row
  // lit after the mouse had gone. `detail` is 0 when the click came from the
  // keyboard, and those want their focus kept — that is how they got here.
  if (event.detail > 0) button.blur();

  const done = () => {
    button.classList.add('is-done');
    setTimeout(() => button.classList.remove('is-done'), 1200);
  };

  /**
   * The assistant's answer, as a document rather than as a screenshot of one.
   *
   * Both flavours go on: a word processor takes the HTML — stripped of this
   * app's dark theme, which is the whole bug — and an editor takes the
   * Markdown the answer was written in.
   */
  const assistant = button.closest('.msg--assistant');
  /*
   * Feedback on this answer (owner, 2026-11-02). The turn is named by the
   * message that began it — the person's own, just above — so the server can
   * take that turn as it ran, whether it was drawn live or from a reload.
   */
  if (assistant && button.dataset.act === 'feedback') {
    if (!state.chatId || guestStop()) return;
    const shown = [...$('messages').querySelectorAll('.msg')];
    const prompt = shown.slice(0, shown.indexOf(assistant)).reverse().find((node) => node.classList.contains('msg--user'));
    answerFeedback.open({
      chatId: state.chatId,
      messageId: /** @type {HTMLElement | undefined} */ (prompt)?.dataset.messageId || null,
      incognito: state.incognitoChat === state.chatId || !!(state.chats || []).find((c) => c.id === state.chatId)?.incognito,
      button,
    });
    return;
  }
  if (assistant && button.dataset.act === 'copy') {
    const wrote = await writeRich({
      html: cleanHtml(assistant.querySelector('.prose')),
      // Trimmed: a model that ends its reply with a couple of newlines was
      // pasting them too, and in a box that grows to fit its content that is a
      // screen of empty space under two lines of text.
      text: markdownOf(assistant).trim(),
    });
    if (wrote) done();
    else toast(t('clipboard.failed'), 'error');
    return;
  }

  const message = button.closest('.msg--user');
  const text = message?.querySelector('.bubble__text')?.textContent ?? '';

  if (button.dataset.act === 'copy') {
    try {
      await navigator.clipboard.writeText(text);
      done();
    } catch {
      // Denied permission, or an insecure origin. Selecting it is the fallback
      // every browser still allows.
      toast(t('clipboard.failed'), 'error');
    }
    return;
  }

  if (button.dataset.act === 'edit') beginEdit(message, text);
});

/**
 * Dragging across an answer and pressing Ctrl+C.
 *
 * This is how people actually copy — the button is the deliberate path, this
 * is the reflex — and left alone it is the bug: the browser builds `text/html`
 * from the *computed* style of the selection, so a transcript drawn on a dark
 * page pastes into Google Docs as a black block with light text. Typing into
 * it then produces light text on a light background, which reads as a document
 * that cannot be edited.
 *
 * So the clipboard is written here instead, from the same stripped HTML the
 * copy button uses. The plain flavour is the browser's own `toString()`, which
 * is exactly what was selected.
 */
$('messages').addEventListener('copy', (event) => {
  // Copying out of a message being rewritten is the browser's business.
  if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable]')) return;

  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return;

  const range = selection.getRangeAt(0);
  if (!$('messages').contains(range.commonAncestorContainer)) return;

  // `cloneContents` gives a fragment; `cleanHtml` wants an element to clone.
  const holder = document.createElement('div');
  holder.append(range.cloneContents());
  const html = cleanHtml(holder);
  if (!html) return;

  event.clipboardData?.setData('text/html', forWord(html));
  // Trimmed for the same reason the button's copy is: a drag that overshoots
  // the last line picks up the empty space below it, and that space is what
  // lands in whatever it is pasted into.
  event.clipboardData?.setData('text/plain', selection.toString().trim());
  event.preventDefault();
});

/**
 * Turn a bubble into a box you can rewrite.
 *
 * Saving does not merely change the words: everything after this message is a
 * reply to a question that is being withdrawn, so it goes, and the conversation
 * is asked again from here. That is what makes it changing your mind rather
 * than tampering with the record — and it is why an assistant turn cannot be
 * edited at all.
 */
function beginEdit(message, text) {
  if (runHere()) {
    toast(t('chat.stopBeforeEdit'), 'error');
    return;
  }
  const id = message.dataset.messageId;
  if (!id) {
    toast(t('chat.stillSaving'), 'error');
    return;
  }
  if (message.classList.contains('is-editing')) return;

  const bubble = message.querySelector('.bubble');
  message.classList.add('is-editing');

  const box = document.createElement('textarea');
  box.className = 'bubble__edit';
  box.value = text;
  box.rows = Math.min(12, text.split('\n').length + 1);

  const row = document.createElement('div');
  row.className = 'bubble__editrow';
  row.innerHTML =
    `<button class="btn btn--ghost btn--small" type="button" data-edit="cancel">${escapeHtml(t('action.cancel'))}</button>` +
    `<button class="btn btn--primary btn--small" type="button" data-edit="save">${escapeHtml(t('chat.saveAndAsk'))}</button>`;

  bubble.innerHTML = '';
  bubble.append(box, row);
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);

  // "Save and ask again" only once there is something to save: re-sending the
  // same words re-runs the turn for nothing.
  const saveButton = /** @type {HTMLButtonElement} */ (row.querySelector('[data-edit="save"]'));
  const unchanged = () => !box.value.trim() || box.value.trim() === text.trim();
  saveButton.disabled = unchanged();
  box.addEventListener('input', () => {
    saveButton.disabled = unchanged();
  });

  // Double-clicking the resize corner puts the box back to the size it opened at.
  box.addEventListener('dblclick', (event) => {
    const r = box.getBoundingClientRect();
    if (r.right - event.clientX < 20 && r.bottom - event.clientY < 20) {
      box.style.height = '';
      box.style.width = '';
    }
  });

  const cancel = () => {
    message.classList.remove('is-editing');
    fillBubble(bubble, text);
  };

  const save = async () => {
    const next = box.value.trim();
    if (!next) return toast(t('composer.empty'), 'error');
    if (next === text) return cancel();

    // Pinned here. Every await below is a moment in which another conversation can
    // be pressed, and `state.chatId` then names that one: read afterwards, it
    // started an unasked-for run there and left this edit unanswered.
    const chatId = state.chatId;
    const here = () => state.chatId === chatId;

    row.querySelectorAll('button').forEach((b) => (b.disabled = true));
    try {
      await api.editMessage(chatId, id, next);
    } catch (err) {
      row.querySelectorAll('button').forEach((b) => (b.disabled = false));
      // A guest's edit is a second message: the page's guest handler says it (server/guests.js).
      if (guestNow() && isGuestCode(err.code)) return onGuestRefusal(err);
      return toast(err.message, 'error');
    }

    // The server has already dropped what followed; the page has to agree.
    while (message.nextSibling) message.nextSibling.remove();
    message.classList.remove('is-editing');
    // The same treatment the bubble had before it was opened for editing.
    // Rebuilt with `textContent`, a rewritten message lost every link in it —
    // and the commonest edit is fixing a typo in the sentence *around* a link,
    // so saving a correction was how you broke the address you had just pasted.
    fillBubble(bubble, next);

    // The page's picture of the conversation has to lose those turns too: the
    // side panel is drawn from it, and kept the tools, outputs and sources of
    // replies that no longer exist. Re-read from the server, which is the truth.
    if (here()) state.liveTools = [];
    try {
      const fresh = await api.chat(chatId);
      if (here()) {
        state.transcript = fresh.messages || [];
        state.files = fresh.files || [];
      }
    } catch {
      if (here()) state.transcript = (state.transcript || []).slice(0, Math.max(0, state.transcript.findIndex((m) => m.id === id) + 1));
    }
    // The files this tab sent are in what was just read. If the read failed,
    // some may have gone with the turns the edit took away, and listing a gone
    // turn's files is worse than missing a row until the next reload.
    if (here()) state.sentUploads = [];
    if (here()) renderRail();

    await stream(undefined, undefined, { chatId });
  };

  row.addEventListener('click', (event) => {
    const act = event.target.closest('[data-edit]')?.dataset.edit;
    if (act === 'cancel') cancel();
    if (act === 'save') save();
  });

  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') cancel();
    // Enter sends, as it does in the composer; Shift+Enter is a new line.
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      save();
    }
  });
}

/* ── sending ───────────────────────────────────────────────────── */

$('composer').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = /** @type {HTMLTextAreaElement} */ ($('input'));
  const text = input.value.trim();

  // A visitor's first send makes the guest (1.36.0, guest.js): the check that it is a person, then the door, keeping
  // what the line under the box named; then the app as that guest, and this same message goes on as any first one
  // does. Refused, what was typed stays in the box.
  if (guestView.mode() === 'visitor') {
    if (!text || entering) return;
    entering = true;
    refreshSendState();
    try {
      const entered = await guestView.enter({ siteKey: session?.guest?.siteKey || '', legal: session?.legal || {} });
      if (!entered.ok) {
        afterRefusal(entered.refusal);
        return;
      }
      await start();
    } catch (err) {
      toast(err.message || t('gate.error.generic'), 'error');
      return;
    } finally {
      entering = false;
      refreshSendState();
    }
    if (guestView.mode() === 'guest' && !guestView.walled()) /** @type {HTMLFormElement} */ ($('composer')).requestSubmit();
    return;
  }

  // Only the ones that finished uploading. A file still in flight — or one that
  // failed — must not be silently dropped from a message that claims to have it.
  const ready = staged.filter((f) => f.id);
  if (!text && !ready.length) return;
  // A paused bot on the Bot page: said, and what was typed stays in the box (spec B.5).
  const notNow = sendBlocker?.();
  if (notNow) {
    toast(notNow);
    return;
  }
  // A group chat on the Bot page has the box: what is sent goes to the group (bots.js).
  if (composerHook) {
    if (ready.length) {
      toast(t('bots.groupNoFiles'));
      return;
    }
    input.value = '';
    autosize(input);
    refreshSendState();
    composerHook.send(text).catch((err) => toast(err.message || t('bots.failed'), 'error'));
    return;
  }
  // The conversation on screen is still arriving, and `state.chatId` already names
  // it. Sending now would be a question nobody can see the context of; what was
  // typed stays in the box.
  if (state.opening) {
    toast(t('chat.stillOpening'));
    return;
  }
  // Every key out of today's free requests, on a free model: it would only fail (UX-024).
  const blocked = sendBlockedUntil();
  if (blocked) {
    toast(t('composer.blockedFree', { when: localMoment(blocked) }));
    return;
  }
  state.lastAsked = text.slice(0, 140);
  state.liveTurn = (state.liveTurn || 0) + 1;
  // Not into a transcript that is being rewritten; the bar says how long.
  if (state.compacting) {
    toast(t('compact.wait'));
    return;
  }
  if (staged.some((f) => !f.id && !f.failed)) {
    toast(t('composer.uploading'));
    return;
  }

  // Held for the optimistic bubble, which needs the local previews: the server
  // copy is not fetchable until it has been sent.
  const sending = ready.map((f) => ({ name: f.name, preview: f.preview, size: f.size, mime: f.mime, isImage: f.isImage, thumb: f.thumb, excerpt: f.pastedText == null ? undefined : pastedExcerpt(f.pastedText) }));
  const ids = ready.map((f) => f.id);
  // Picked in the + menu; they go with this message and no further.
  const skills = [...state.pickedSkills];
  // What this session sent, which the transcript only holds after a reload —
  // the citation check must count a file attached a minute ago as given.
  state.sentFiles = [...(state.sentFiles || []), ...sending.map((f) => f.name)];
  state.sentTexts = [...(state.sentTexts || []), text, ...ready.filter((f) => f.pastedText != null).map((f) => f.pastedText)];

  input.value = '';
  autosize(input);
  // Detached rather than cleared, so the object URLs survive for the bubble that
  // is about to use them. A paste whose upload failed did not go with this message
  // and stays where it can still be had back; nothing else holds those words.
  const unsent = staged.filter((f) => f.failed && f.pastedText != null);
  staged.length = 0;
  staged.push(...unsent);
  renderStaged();
  clearSkills();
  refreshSendState();
  renderVisionWarning();

  /**
   * Typed while the assistant is still working: it waits.
   *
   * Not for long, though. It used to wait for the whole run, and a run here is
   * a chain of tool calls that can go on for minutes — so a correction typed at
   * step two arrived after step twenty, when it no longer helped anybody. It now
   * goes at the next completed tool call (`handOverMidRun`), which is the first
   * moment the loop is between steps rather than mid-thought.
   *
   * It still queues rather than sending outright, and that gap is the feature:
   * it is the window in which you can read the line back, expand it, or delete
   * it before it goes. "Send now" skips the wait entirely when the step in
   * progress is a slow one.
   */
  const queueing = runHere();
  if (queueing) {
    queueing.queue.push({ text, files: sending, ids, skills, entries: ready });
    renderQueue();
    scrollToEnd();
    return;
  }

  /** @type {HTMLElement | null} */
  let node = null;
  let reached = false;
  try {
    // Where the conversation actually comes into existence: at the first thing
    // anybody says in it, carrying the project it was started under.
    //
    // The conversation is pinned here, once. Every await below is a moment in
    // which somebody can open another chat, and reading `state.chatId` after
    // one of them started a second, unasked-for run on whatever was on screen.
    let chatId = state.chatId;
    if (!chatId) {
      const project = state.pendingProject?.id || null;
      const { chat, removed } = await api.createChat(state.model, project, !project && state.incognito);
      chatId = chat.id;
      // Past twenty, the oldest went to make room (server/chatLimit.js): said, not done silently.
      if (removed > 0) toast(removed === 1 ? t('chat.limitOne') : t('chat.limitMany', { n: removed }));
      // Remembered so leaving it throws it away — see `leaveIncognito`.
      if (chat.incognito) state.incognitoChat = chat.id;
      // Only claimed for the screen if nobody went elsewhere meanwhile.
      if (!state.chatId) {
        state.chatId = chatId;
        state.pendingProject = null;
      }
      renderIncognito();
    }
    const here = () => state.chatId === chatId;
    node = userMessage(text, sending, null, new Date(), skills);
    if (here()) {
      setEmpty(false);
      $('messages').append(node);
      scrollToEnd();
    }

    // The shelf this was begun from travels with the first message only.
    const intent = state.composeMode;
    setComposeMode(null);
    await stopHasLanded(chatId);
    const { message } = await api.sendMessage(chatId, text, ids, intent, skills);
    reached = true;
    if (message?.id) node.dataset.messageId = message.id;
    noteUploads(chatId, message?.id, sending, ids);
    settleAttachments(node, sending, ids);
    await refreshChats();
    if (here()) $('chat-title').textContent = state.chats.find((c) => c.id === chatId)?.title || t('chat.untitled');

    await stream(undefined, undefined, { chatId });
  } catch (err) {
    if (!reached) {
      node?.remove();
      if (!$('messages').childElementCount) setEmpty(true);
      giveBack(text, ready);
    }
    // A guest's message refused for being a guest's (its one message had, a limit, guest mode turned off, a feature it
    // has not got): said by the page's one guest handler, never as an error (server/guests.js).
    if (guestNow() && isGuestCode(err.code)) onGuestRefusal(err);
    else toast(err.message, 'error');
  }
});

/**
 * A message that never reached the server goes back where it was written.
 *
 * Its bubble is taken down rather than left claiming it was sent, and everything
 * in it returns: the words before whatever has been typed since, and the files
 * and cards to the tray. The tray has to be given them because it was emptied on
 * the way out, and for a long paste it was the only copy of the words there was.
 */
function giveBack(text, entries = []) {
  const missing = entries.filter((entry) => !staged.includes(entry));
  if (missing.length) {
    staged.unshift(...missing);
    renderStaged();
    renderVisionWarning();
  }
  if (text) {
    const box = /** @type {HTMLTextAreaElement} */ (input);
    box.value = box.value ? `${text}\n${box.value}` : text;
    autosize(box);
  }
  refreshSendState();
}

/* ── what is waiting to be sent ─────────────────────────────────── */

/**
 * The queue, drawn above the composer.
 *
 * Shown rather than merely held: a message that has silently gone nowhere is
 * indistinguishable from one that was lost, and the whole point of waiting is
 * that you can see it waiting.
 */
/**
 * Lines typed into a conversation whose run finished while you were in
 * another one, kept until you come back to it.
 *
 * The queue belongs to its run, and the run is dropped when it finishes. A
 * finish on screen delivers the queue; one off screen used to drop it with the
 * run, so the lines were neither shown nor sent.
 */
const leftover = new Map();

/** The queue for the conversation on screen: its run's, or what that run left. */
function queueHere() {
  return runHere()?.queue || leftover.get(state.chatId) || [];
}

/** Deliver what a finished run left for this conversation, if anything. */
async function flushLeftover(chatId) {
  const waiting = leftover.get(chatId);
  if (!waiting?.length) return;
  await flushQueue(waiting, chatId);
  if (!waiting.length) leftover.delete(chatId);
}

function renderQueue() {
  const host = $('queue');
  const queue = queueHere();
  host.hidden = queue.length === 0;

  host.innerHTML = queue
    .map(
      (item, i) => `
      <div class="queue__item${item.open ? ' is-open' : ''}">
        <span class="queue__wait" aria-hidden="true"></span>
        <div class="queue__body">
          <p class="queue__text" id="queue-text-${i}">${escapeHtml(
            item.text || t(item.files.length === 1 ? 'ws.filesOne' : 'ws.files', { n: String(item.files.length) }),
          )}</p>
          <button class="queue__more" data-more="${i}" type="button" hidden
                  aria-expanded="${item.open ? 'true' : 'false'}" aria-controls="queue-text-${i}">${
                    escapeHtml(t(item.open ? 'queue.less' : 'queue.more'))
                  }</button>
        </div>
        <div class="queue__actions">
          ${item.files.length ? `<span class="queue__files">${item.files.length} 📎</span>` : ''}
          <button class="queue__now" data-now="${i}" type="button" data-i18n-title="queue.nowHint" title="${escapeHtml(
            t('queue.nowHint'),
          )}">${escapeHtml(t('queue.now'))}</button>
          <button class="queue__drop" data-drop="${i}" type="button" aria-label="${escapeHtml(
            t('queue.remove'),
          )}" title="${escapeHtml(t('queue.remove'))}">✕</button>
        </div>
      </div>`,
    )
    .join('');

  /**
   * Offer "show more" only when there is more to show.
   *
   * Measured rather than guessed from the character count: whether two lines
   * were enough depends on the width of the window and on the language — the
   * same sentence in Vietnamese runs longer than in English — so the only
   * honest test is whether the clamped box is actually shorter than its content.
   */
  for (const button of host.querySelectorAll('[data-more]')) {
    const item = queueHere()[Number(button.dataset.more)];
    const text = host.querySelector(`#queue-text-${button.dataset.more}`);
    if (!text) continue;
    button.hidden = !item?.open && text.scrollHeight <= text.clientHeight + 1;
    button.addEventListener('click', () => {
      if (item) item.open = !item.open;
      renderQueue();
    });
  }

  for (const button of host.querySelectorAll('[data-drop]')) {
    button.addEventListener('click', () => {
      const [gone] = queueHere().splice(Number(button.dataset.drop), 1);
      for (const file of gone?.files || []) if (file.preview) URL.revokeObjectURL(file.preview);
      renderQueue();
    });
  }
  for (const button of host.querySelectorAll('[data-now]')) {
    button.addEventListener('click', async () => {
      if (state.opening) return toast(t('chat.stillOpening'));
      const here = runHere();
      const chatId = state.chatId;
      const [item] = queueHere().splice(Number(button.dataset.now), 1);
      renderQueue();
      if (!item) return;
      // A line a finished run left behind has no run to join: it starts one.
      if (here) await deliver(item, { interrupting: true, run: here });
      else if (await deliver(item, { chatId })) await stream(undefined, undefined, { chatId });
    });
  }
}

/**
 * Put one queued message into the conversation it was typed into.
 *
 * `run` is the run it is being handed to, when there is one. The bubble goes
 * into that run's stage rather than into `#messages`, because a message handed
 * over mid-run belongs to its own conversation even when the person has since
 * navigated to another — appending it by name would drop somebody's question
 * into a transcript it was never part of.
 */
async function deliver(item, { interrupting = false, run = null, chatId = null } = {}) {
  const target = chatId || run?.chatId || state.chatId;
  const node = userMessage(item.text, item.files, null, new Date(), item.skills);
  if (run) run.stage.append(node);
  else $('messages').append(node);
  if (!run || onScreen(run)) scrollToEnd();
  try {
    await stopHasLanded(target);
    const { message } = await api.sendMessage(target, item.text, item.ids, undefined, item.skills);
    // Stamped after the fact: the id only exists once the server has it, and
    // without it the bubble has nothing to edit.
    if (message?.id) node.dataset.messageId = message.id;
    noteUploads(target, message?.id, item.files || [], item.ids || []);
    settleAttachments(node, item.files || [], item.ids || []);
    if (interrupting && (!run || onScreen(run))) toast(t('status.queued'));
    return true;
  } catch (err) {
    node.remove();
    giveBack(item.text, item.entries);
    if (!run || onScreen(run)) toast(err.message, 'error');
    return false;
  }
}

/**
 * Hand the queue over, now that the turn is done — one message at a time.
 *
 * It used to deliver every waiting message at once and then start a single run
 * to answer all of them. That reads well in a comment and badly in use: two
 * questions typed a minute apart are two questions, and folding them into one
 * turn produces one answer that half-addresses each. Worse, the second question
 * was often written *because* of what the first answer would say, and it was
 * asked before that answer existed.
 *
 * So each queued message gets its own turn, in the order it was typed, and the
 * next one waits for the previous answer to finish. That is what a person doing
 * this by hand would do, and it is what somebody watching the queue drain
 * expects to see.
 *
 * The guard is not decoration. `stream()` calls this from its own `finally`, so
 * without it the loop below would re-enter itself once per queued message; with
 * it the nested call returns immediately and the outer loop stays flat.
 */
let flushing = false;
/**
 * @param queue  the waiting messages — a run's own, so draining one
 *   conversation's queue can never fire it into another.
 * @param chatId the conversation they were typed into.
 */
async function flushQueue(queue, chatId) {
  // Still arriving counts as not here: the bubble would go into a page about to be
  // redrawn, past the Send block. `openChat` flushes what is left once it lands.
  const here = () => state.chatId === chatId && !state.opening;
  if (flushing || !queue.length || runs.has(chatId) || !here()) return;
  flushing = true;
  try {
    // Re-checked every pass rather than snapshotted: an answer can arrive while
    // this is working, the user can delete a queued line, and a stop mid-drain
    // must leave the rest of the queue alone rather than firing it anyway.
    while (queue.length && !runs.has(chatId) && here()) {
      const [item] = queue.splice(0, 1);
      renderQueue();
      // A message that could not be sent has already told the user why. Carry on
      // to the next rather than stranding the whole queue behind it.
      if (!(await deliver(item, { chatId }))) continue;
      await refreshChats();
      await stream(undefined, undefined, { chatId });
    }
  } finally {
    flushing = false;
  }
}

/**
 * Hand the queue over at the next step boundary, rather than at the end of the
 * run.
 *
 * A turn here is not one request — it is a chain of tool calls that can go on
 * for minutes, and waiting for the whole chain meant a correction typed at step
 * two was not read until step twenty, by which point it was usually pointless.
 * The loop already accepts a message mid-run and announces it with `steer`; the
 * only question was when to hand it over.
 *
 * A completed tool call is the right moment. The model is between steps rather
 * than mid-thought, so the message lands where a person would have said it, and
 * the gap between typing and the next step is the window in which the queued
 * line can still be edited away — which is the reason it is still shown at all
 * rather than sent instantly.
 */
let handingOver = false;
async function handOverMidRun(run) {
  if (handingOver || !run.queue.length || !runs.has(run.chatId)) return;
  handingOver = true;
  try {
    /**
     * One message per step boundary, not the whole queue.
     *
     * Emptying it here delivered three separate thoughts into the same step,
     * where the model reads them as one instruction and answers the last. Handing
     * over the oldest and leaving the rest keeps them apart: each gets its own
     * boundary, in the order it was typed, and anything still waiting when the
     * turn ends is drained by `flushQueue` — which now also goes one at a time.
     *
     * It also keeps the editing window open. A line queued behind another is
     * still deletable right up until its own turn, which is the whole reason the
     * queue is shown rather than sent.
     */
    const [item] = run.queue.splice(0, 1);
    renderQueue();
    // No `stream()` here, unlike `flushQueue`: a run is already going, and
    // starting a second one against the same conversation is what the 409 lock
    // exists to refuse.
    await deliver(item, { interrupting: true, run });
  } finally {
    handingOver = false;
  }
}

/**
 * Watch a run that another tab is holding.
 *
 * The 409 is correct — one loop per conversation, or the transcript comes back
 * with its turns shuffled together. What was wrong is what happened next: the
 * tab said "already running somewhere else" and then showed nothing, so the
 * person watching their laptop while their phone answered saw a conversation
 * that appeared to have stopped.
 *
 * This draws the other tab's run as it happens, then reloads from the database
 * when it ends. Nothing is sent, no lease is taken, and nothing is written to
 * the transcript: the reload is what makes it correct, and the narration is what
 * makes the wait bearable.
 *
 * It gives up on its own after a while. A tab left open on a conversation whose
 * owner was closed mid-run would otherwise wait forever for a `done` that is
 * never coming.
 */
const MIRROR_TIMEOUT_MS = 10 * 60_000;

async function mirrorRun(run) {
  const chatId = run.chatId;
  if (!chatId) return;

  setStatus(t('mirror.watching'), run);
  run.turn = assistantMessage();
  run.sealed = false;
  run.stage.append(run.turn.node);
  showStage(run);
  if (onScreen(run)) scrollToEnd();

  // Resolves with a value rather than nothing, purely so the type of `resolve`
  // is inferable — a bare `new Promise((resolve) => …)` needs a JSDoc hint that
  // reads worse than this does.
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stop();
      resolve(true);
    };
    const timer = setTimeout(finish, MIRROR_TIMEOUT_MS);

    const stop = follow(chatId, (event, data) => {
      // Only the events that draw. Approvals, plans and tool cards belong to the
      // tab that can actually answer them, and half-drawing them here would
      // offer buttons that do nothing.
      if (event === 'text') {
        const turn = nextBlock(run);
        turn.finishThinking();
        turn.appendText(data?.delta || '');
        maybeScroll(run);
      } else if (event === 'message') {
        /**
         * The turn was persisted, so the next prose is a new block.
         *
         * Without this `state.sealed` never became true in a following tab and
         * `nextBlock()` never opened a fresh one — so every step of a
         * multi-step turn concatenated into a single markdown blob, which then
         * corrected itself minutes later on the reload below. Cheap to handle,
         * and the difference between watching a run and watching a smear.
         */
        run.turn?.finishThinking();
        run.sealed = true;
      } else if (event === 'retry') {
        // The provider is restarting this reply on another key: what was shown
        // is being replaced, not continued. A follower that kept the abandoned
        // half would show a duplicated paragraph with no way to tell.
        nextBlock(run).resetText();
      } else if (event === 'status' && data?.phase === 'thinking') {
        setStatus(t('mirror.watching'), run);
      } else if (event === 'done' || event === 'error') {
        finish();
      }
    });
  });

  // The database is the truth again, and it has the turn the other tab wrote —
  // properly, with its tool cards and its message ids.
  setStatus(null, run);
  // The mirrored nodes go first: the run is still registered until `stream`
  // finishes it, so `openChat` would otherwise put its last block back on after
  // the stored copy of the same turn, and draw the answer twice.
  run.stage.remove();
  run.turn = null;
  if (state.chatId === chatId) await openChat(chatId);
}

/**
 * A stop note's Continue. `false` when a run is still going here, so nothing
 * started and the button stays; the note removes itself otherwise.
 */
function continueHere() {
  if (runHere()) return false;
  void stream();
  return true;
}

/** Hosts cap how long one request may run; the agent loop is resumable. */
const MAX_RESUMES = 25;
/**
 * A turn that stops for time near the host's limit and says it is carrying on is asked again
 * at once, as often as this — the server counts the same way (agent.js MAX_AUTO_CONTINUES).
 */
const MAX_CARRY_ON = 40;

/**
 * Answer in the conversation on screen.
 *
 * `rejoin` is the one that is not a new turn. A run holds a lease on the server
 * keyed by a run id, and a request carrying that same id is let back into it
 * rather than refused — the mechanism that already let a turn survive a hosted
 * function timing out mid-answer. Reopening a conversation that is still
 * answering is the same situation arriving by a different door: the work never
 * stopped, this tab simply has no idea what it was. So it is handed the id the
 * server is holding and walks back into the run, steps and all, instead of
 * starting a second one or showing a blank page under a spinner.
 *
 * Nothing else differs. A rejoining request carries no decision and no answers —
 * it is not answering a question, it is catching up — and everything below, the
 * resume loop included, behaves exactly as it does for a turn started here.
 */
async function stream(decision, answers, { rejoin = null, chatId: target = null, handoff = false, follow = null } = {}) {
  // Named by the caller where it can have changed since the caller began.
  const chatId = target || state.chatId;
  if (!chatId) return;

  const run = runs.start(chatId, {
    abort: new AbortController(),
    // One id for the whole run, including every reconnect below. See api.js.
    runId: rejoin || crypto.randomUUID(),
  });
  if (!run) return;
  /*
   * Rejoining a turn drawn from the database mid-call: its calls with no result
   * are already rows on screen, and the server will run them again under the
   * same ids. Those rows take the results, rather than a second row each.
   */
  if (rejoin && chatId === state.chatId && state.waitingCalls?.size) {
    for (const [id, handle] of state.waitingCalls) run.toolHandles.set(id, handle);
    run.handedOver = new Set(state.waitingCalls.keys());
    state.waitingCalls.clear();
  }
  /**
   * A stop note from an earlier turn in this same conversation may still be on
   * screen — the user ignored it and sent something else instead of pressing
   * Continue. Its sentence stays; it is still a true record of what happened.
   * Its button does not: pressing it now would start this new run over again
   * from the conversation's *current* end, nowhere near where the button
   * sits. `openChat` already clears the note itself when leaving the
   * conversation entirely (`host.innerHTML = ''`) — this is the case that
   * left: staying put and simply carrying on.
   */
  for (const stale of $('messages').querySelectorAll('.stopnote__go')) stale.remove();
  // A key card it passes by too (Task 5c): its title stays, its Continue, links and boxes go (key-card.js `retire`).
  for (const card of $('messages').querySelectorAll('.keycard')) retireKeyCard(card);
  setRunning(true);
  hideApproval();
  // A new turn earns one automatic preview. Whatever the last one did — opened
  // a document, or was closed and told not to — has no say over this one.
  resetAutoPreview();

  run.turn = assistantMessage();
  run.stage.append(run.turn.node);
  // The stage goes on screen only if this is the conversation being looked at.
  // Starting a run always is; it stops being so the moment they navigate.
  showStage(run);
  setStatus(t('status.thinking'), run);
  scrollToEnd();

  /** How the last attempt ended; 'waiting' leaves its calls open for the answer. */
  let ended = 'cut';
  try {
    let cuts = 0;
    let carried = 0;
    for (let attempt = 0; ; attempt += 1) {
      // A decision and an answer both belong to the batch that was paused, so
      // neither is resent on a reconnect — the server already has them.
      const outcome = await streamOnce(run, attempt === 0 ? decision : undefined, attempt === 0 ? answers : undefined, attempt === 0 && handoff, attempt === 0 ? follow : null);
      ended = outcome;

      // Stopped near the host's time limit and carrying on (owner, 2026-11-12): asked again at
      // once, the same run, nothing to press. The server counts these too, and stops them.
      if (outcome === 'continue') {
        carried += 1;
        if (carried > MAX_CARRY_ON) {
          ended = 'done';
          break;
        }
        setStatus(t('status.carryingOn'), run);
        continue;
      }

      // A clean finish, a question for the user, or a deliberate stop.
      if (outcome !== 'cut') break;

      if (cuts === MAX_RESUMES) {
        if (onScreen(run)) noteInterrupted(run, t('status.paused'));
        break;
      }
      cuts += 1;
      // The host closed the connection mid-run. Every step is already saved,
      // so reconnecting continues from exactly where it stopped.
      setStatus(t('status.reconnecting'), run);
    }
  } catch (err) {
    // 409 means another tab holds this conversation. That is the lock doing its
    // job, not a failure — say which, so nobody goes looking for a bug.
    if (err.code === 'already_running') {
      // Refused because another tab holds the lease — which is the lock doing
      // its job. Rather than sitting silent, watch that tab's run and redraw it
      // here. See mirror.js and `mirrorRun`. It is that tab's run from here: not this
      // one's to stop by changing model.
      run.following = true;
      await mirrorRun(run);
    } else if (guestNow() && err.name !== 'AbortError' && isGuestCode(err.code)) {
      /*
       * A guest's turn refused for being a guest's: a second message (403 guest_signup), a limit, guest mode turned off.
       * Said quietly, by the page's one guest handler, never as an error nor as a turn interrupted. The automatic re-ask
       * after a turn that stopped to carry on can meet this once the lease is released (task-7-report, fix round 1,
       * concern 2): what was written before it stays as it is.
       */
      ended = 'done';
      onGuestRefusal(err);
    } else if (err.name !== 'AbortError' && onScreen(run)) {
      toast(err.message || t('status.streamFailed'), 'error');
      noteInterrupted(run, err.message || t('status.streamFailed'));
    }
  } finally {
    // Stopped, failed or cut off mid-fold: the bar went with it, and Send with
    // it — Send stays disabled while a fold is drawn, in every conversation.
    if (run.compacting) {
      run.compacting = false;
      compactBar.finish(false);
    }
    runs.finish(chatId);
    // What the turn spent is booked by now: see whether a limit is near. A guest's is its one message: whether it is
    // spent, or was given back because nothing answered, is read again (the box, or the way to sign up).
    usageAlert.refresh({ soon: true });
    if (guestNow()) void refreshAllowance();
    setStatus(null, run);
    if (onScreen(run)) setRunning(false);
    /*
     * A turn stopped gets no `done`, so everything `done` would have settled is
     * settled here: the reasoning card stops saying it is thinking, the steps fold,
     * the whale goes back to resting (owner, 2026-11-06).
     */
    run.turn?.finishThinking();
    if (run.abort.signal.aborted) {
      run.turn?.setRoute(run.route);
      run.turn?.finish(new Date());
      if (onScreen(run)) mascot.show('idle');
    }
    // Drop the trailing empty block created by the last `message` event. Reasoning
    // is something it said: a turn stopped mid-thought keeps what it had thought.
    if (run.turn && !run.turn.node.querySelector('.prose, .block, .plan, .think')) run.turn.node.remove();
    run.turn = null;
    /*
     * A call that started and never answered — the turn failed, was stopped,
     * or was cut off past its reconnects — is said to be cut off, the way a
     * reopened conversation draws it. Left alone its row, and its run's card,
     * span on for the rest of the conversation. A turn waiting on the person
     * keeps its calls open for the answer.
     */
    if (ended !== 'waiting') {
      /*
       * A call handed over from the saved transcript that the server did not
       * run again — its result was saved between the snapshot and the rejoin —
       * has its answer in the database. It was said to be cut off (code review,
       * 2026-10-25).
       */
      const handedOver = [...run.toolHandles.keys()].filter((id) => run.handedOver?.has(id));
      if (handedOver.length) {
        const saved = await api.chat(chatId).then(({ messages }) => resultsOf(messages || []), () => new Map());
        for (const id of handedOver) {
          const result = saved.get(id);
          if (!result) continue;
          run.toolHandles.get(id)?.complete(result);
          run.toolHandles.delete(id);
        }
      }
      for (const handle of run.toolHandles.values()) handle?.complete?.({ content: t('chat.cutOff'), isError: true });
      /*
       * The turn is over — done, stopped, failed or cut off past its reconnects — so a drawing
       * held back for a redraw that never came is shown (render.js `settleHeldDrawings`). Over the
       * whole transcript on screen, since a turn that waited on a question spans two runs; off
       * screen, `openChat` draws it from the database and settles it there. Not another tab's
       * run, which may still be going after the watch gave up.
       */
      if (!run.following) settleHeldDrawings(onScreen(run) ? $('messages') : run.stage);
    }
    run.toolHandles.clear();
    // The assistant has stopped touching the screen, so stop shipping frames of
    // it. Leaves a panel the user opened, or is driving, alone.
    if (onScreen(run)) screenPanel.restIfIdle();
    await refreshChats();
    onTurnEnded(run.chatId);

    /**
     * The stage stays where it is.
     *
     * Its nodes are the turn that just finished, and they are correct — the
     * next `openChat` rebuilds the transcript from the database and throws them
     * away. Removing them here instead would blank the answer the person is
     * reading the instant it arrives.
     */

    // Whatever was typed while this was running goes now — including after a
    // stop, which is the other moment somebody means "right, my turn".
    // Kept by conversation first, so a finish off screen — or behind another
    // flush — cannot lose it; `openChat` delivers it on the way back in.
    if (run.queue.length) {
      leftover.set(chatId, run.queue);
      await flushLeftover(chatId);
    } else if (run.handoff) {
      // The model was changed while it was writing: the new one carries on. Whatever
      // the person typed meanwhile went first, above, and the new model answers that.
      await stopHasLanded(chatId);
      void stream(undefined, undefined, { chatId, handoff: true });
    }
  }
}

/**
 * One request against the agent endpoint.
 * @returns 'done' · 'waiting' (approval needed) · 'cut' (connection dropped mid-run)
 *   · 'continue' (stopped for time and carrying on — asked again at once)
 */
async function streamOnce(run, decision, answers, handoff = false, follow = null) {
  let outcome = 'cut';
  // Every handler below is scoped to `run`, not to whatever is on screen: this
  // stream keeps arriving after the person has navigated to another
  // conversation, and drawing it into that one is the bug this shape exists to
  // make impossible. `setStatus`, `noteStop` and `maybeScroll` take the run and
  // do nothing visible when it is not the conversation being looked at.
  const block = () => nextBlock(run);
  /**
   * Cards for calls still being written, by tool name. Replaced by the real
   * card when the call arrives whole, and cleared if the turn ends first — a
   * draft left behind would be a spinner for a call that never ran.
   */
  const drafts = new Map();
  const clearDrafts = () => {
    for (const handle of drafts.values()) handle?.remove();
    drafts.clear();
  };

  try {
    await runAgent({
      chatId: run.chatId,
      model: state.model,
      handoff: handoff || undefined,
      // The provider of a key just kept on the key card: the turn follows it (Task 5c).
      follow: follow || undefined,
      decision,
      // The calls the prompt named. Only sent with a decision, because only a
      // decision is about a specific batch. See `approvalFor`.
      decisionFor: decision ? approvalFor : undefined,
      // What was pressed on a question card, when this call is the one
      // resuming a paused question.
      answers,
      runId: run.runId,
      signal: run.abort.signal,
      handlers: {
        status: ({ phase, name, message, seconds, model, free, stop, folding, chars, written, expected }) => {
          if (onScreen(run)) {
            if (phase === 'thinking' || phase === 'waiting' || phase === 'compacting') mascot.show('thinking');
            else if (phase === 'tool' || phase === 'drafting') mascot.show('typing');
          }
          // The count arrives a moment after the phase does — the server says
          // "compacting" before it knows how much, then says how much. Both
          // land here, and the second draws the same line with the number in.
          if (phase === 'compacting') {
            if (onScreen(run)) {
              // The bar is this run's: another run's `thinking` must not end it,
              // and this run ending any way at all must (see `stream`'s finally).
              run.compacting = true;
              compactBar.start(folding || 0);
              if (expected > 0 && typeof written === 'number') compactBar.progress(written, expected);
            }
          }
          else if (phase === 'thinking') {
            // A fold that failed goes straight on to thinking; the bar goes too.
            if (run.compacting) {
              run.compacting = false;
              compactBar.finish(false);
            }
            setStatus(t('status.thinking'), run);
          }
          // The fold could not be made, and the turn goes on: the bar goes, and why is drawn in the
          // transcript, like any other note that has to outlast a toast.
          else if (phase === 'compact_failed') {
            if (run.compacting) {
              run.compacting = false;
              compactBar.finish(false);
            }
            noteStop({ kind: phase, message, detail: null, resumable: false }, run);
          }
          /**
           * The provider has not answered yet, and that is worth saying.
           *
           * "Thinking…" was shown whether the model was producing reasoning
           * tokens or had not been given a slot, and those need different
           * reactions from the person watching: one is working, the other is a
           * queue they may not want to wait in. A free model on a busy
           * aggregator sits unanswered for a minute often enough that the
           * silence reads as a broken app.
           *
           * The count goes up, which is the part that matters — a number that
           * moves is the difference between waiting and wondering.
           */
          else if (phase === 'waiting') {
            setStatus(
              t(free ? 'status.waitingFree' : 'status.waiting')
                .replace('{model}', model || '')
                .replace('{n}', String(seconds ?? 0)),
              run,
            );
          } else if (phase === 'tool') {
            // The card being drafted says so itself, with its size ticking up;
            // a second line under the transcript saying the same was noise.
            setStatus(null, run);
            if (!drafts.has(name)) {
              const handle = block().draftTool(name);
              if (handle) drafts.set(name, handle);
              maybeScroll(run);
            }
          } else if (phase === 'drafting') {
            drafts.get(name)?.progress(chars || 0);
          } else if (phase === 'progress_check') {
            // The progress gate sent the model back to bring the plan up to date.
            setStatus(t('status.progressCheck'), run);
          } else if (phase === 'plan_check') {
            // Plan mode sent the model back to write the plan it was asked for.
            setStatus(t('status.planCheck'), run);
          } else if (phase === 'continuing') {
            // The output limit cut the reply off; the same message carries on.
            setStatus(t('status.continuing'), run);
          }
          // A turn that stopped badly but still asked for tools — truncated
          // part-way through writing a call, most often. Drawn into the
          // transcript rather than toasted, because the loop carries on and a
          // toast would be gone before the consequences arrived.
          else if (stop) noteStop({ kind: stop, message }, run);
          else if (message && onScreen(run)) toast(message);
        },
        thinking: ({ delta }) => {
          /**
           * The reasoning card is live and says so, with its own spinning mark.
           * A line under it saying "waiting for the model — it has to queue"
           * while the model was plainly thinking contradicted what was on
           * screen: the notice was set before the first token and nothing
           * cleared it when reasoning began to arrive.
           */
          setStatus(null, run);
          block().appendThinking(delta, run.route?.thinking);
          maybeScroll(run);
        },
        text: ({ delta }) => {
          if (onScreen(run)) mascot.show('typing');
          setStatus(null, run);
          const turn = block();
          turn.finishThinking();
          turn.appendText(delta);
          maybeScroll(run);
        },
        // A key gave out mid-answer and another one is picking the reply up
        // from the start. Clear what was written rather than letting the second
        // attempt run on from the tail of the first.
        retry: ({ reason }) => {
          clearDrafts();
          block().resetText();
          if (reason && onScreen(run)) toast(reason);
          setStatus(t('status.restarting'), run);
          maybeScroll(run);
        },
        plan: ({ steps }) => {
          run.turn.setPlan(steps);
          if (onScreen(run)) renderProgress(steps);
        },
        tool_call: (call) => {
          if (onScreen(run)) mascot.show(call.name === 'run_parallel' || call.name === 'deep_research' ? 'conducting' : 'typing');
          // Deliberately not `block()`: the card belongs to the turn that asked
          // for it, even though that turn is already persisted.
          run.turn.finishThinking();
          clearDrafts();
          /*
           * The same call again: the invocation was cut off mid-call and the
           * reconnect is running it once more, under the same id. Its row is
           * already on screen and will take the result — a second row drew
           * "Read sheet.jpg" six times, the old ones counting for ever (owner,
           * 2026-10-25, screenshots 10–11).
           */
          if (run.toolHandles.has(call.id)) {
            maybeScroll(run);
            return;
          }
          run.toolHandles.set(call.id, run.turn.startTool(call));
          if (TEAM_STEPS.has(call.name)) teamCalls.add(call.id);
          if (onScreen(run)) {
            state.liveTools = [...(state.liveTools || []), { id: call.id, name: call.name, input: call.input || {}, content: '', asked: state.lastAsked || '', turn: 100000 + (state.liveTurn || 0) }];
          }
          // The card for this call spins while it runs; nothing more is said
          // underneath it.
          setStatus(null, run);
          // Show the screen the moment the assistant touches the browser or the
          // desktop, rather than making the user go looking for it — but only
          // for the conversation they are actually watching.
          if (onScreen(run) && (call.name.startsWith('browser_') || call.name.startsWith('desktop_'))) {
            setDetail(true);
            screenPanel.wake();
          } else if (onScreen(run) && call.name === 'cloud_browser' && call.input?.action !== 'close') {
            setDetail(true);
            screenPanel.wake('cloud');
          }
          maybeScroll(run);
        },
        // Which provider this step went to and how many details were hidden. The last
        // step's is what the shield says when the reply ends.
        data_route: (route) => {
          run.route = route;
        },
        // Earned in this turn (owner, 2026-11-08): the server has put it on; the page follows and says so.
        earned: (newly) => {
          const title = newly?.worn?.equippedTitle || null;
          const theme = newly?.worn?.sceneTheme || null;
          if (title) {
            state.boot.prefs = { ...state.boot.prefs, equippedTitle: title };
            window.dispatchEvent(new window.CustomEvent('ephapse:title', { detail: title }));
          }
          if (theme) void themesPanel.sync();
          const titleName = title ? t(`ranking.title.${title}`) : '';
          const themeName = theme ? t(`theme.${theme}.name`) : '';
          if (title && theme) toast(t('earned.both', { title: titleName, theme: themeName }));
          else if (title) toast(t('earned.title', { name: titleName }));
          else if (theme) toast(t('earned.theme', { name: themeName }));
        },
        // What a running command prints, as it prints it.
        tool_progress: ({ id, text }) => {
          run.toolHandles.get(id)?.progress?.(text);
        },
        tool_result: (result) => {
          run.toolHandles.get(result.toolCallId)?.complete(result);
          run.toolHandles.delete(result.toolCallId);
          if (teamCalls.delete(result.toolCallId) && !result.isError) botPage.teamChanged();
          if (onScreen(run)) {
            const live = (state.liveTools || []).find((c) => c.id === result.toolCallId);
            if (live) {
              live.content = result.content || '';
              renderRail();
            }
            // The first step starts the machine, so only now is there a stream to show.
            if (live?.name === 'cloud_browser') screenPanel.cloudStepDone(result.shot?.id);
          }
          if (result.file && onScreen(run)) noteFile(result.file);
          maybeScroll(run);
          // A step just finished, which is the earliest point the loop can read
          // something new without landing it mid-thought. Deliberately not
          // awaited: this handler drives the transcript, and it must not stall
          // on a network round trip.
          handOverMidRun(run);
        },
        // The model put its whole answer on the reasoning channel and left the
        // reply empty. The server has already moved it; this moves the live
        // view to match, so nobody has to reload to see what was said.
        reasoning_was_reply: ({ text }) => {
          block().adoptThinkingAsReply(text);
          maybeScroll(run);
        },
        // The quality gate corrected an unsourced address in the answer just
        // streamed (QC-001): the stored copy is the corrected one, so is this.
        answer_revised: ({ text }) => {
          block().replaceText(String(text || ''));
          maybeScroll(run);
        },
        // The account's model was withdrawn; the server moved it to Auto and
        // carries on there. The chip follows whichever conversation is on screen.
        model_switched: ({ from }) => noteModelRetired(from),
        // The chosen model could not run, and another answers this reply (Task 5c): one line above it, with the way to keep it.
        // A second move replaces the first's line: the model it named did not answer (fix round 1, item 3).
        model_fallback: (payload) => {
          const reply = block().node;
          reply.querySelector(':scope > .fallback-note')?.remove();
          reply.prepend(fallbackNote(payload));
          maybeScroll(run);
        },
        // Nothing could answer: the key card, where the reply would have been, and no line saying a reply uses a model.
        // Focus stays where it is.
        need_key: (payload) => {
          run.turn?.node.querySelector(':scope > .fallback-note')?.remove();
          run.stage.append(needKeyCard(payload, true));
          maybeScroll(run);
        },
        message: (/** @type {{ message?: { id?: string } }} */ data) => {
          run.turn.finishThinking();
          run.sealed = true;
          // Which stored message this block is, for `openChat` to find it again.
          run.sealedId = data?.message?.id || null;
        },
        steer: ({ text }) => {
          setStatus(null, run);
          if (onScreen(run)) toast(t('status.pickedUp').replace('{text}', `${text.slice(0, 60)}${text.length > 60 ? '…' : ''}`));
        },
        usage: (totals) => { if (onScreen(run)) renderUsage(totals); },
        context: (info) => { if (onScreen(run)) renderContext(info); },
        compacted: ({ replaced }) => {
          // Said once the bar reaches the end, as a notice rather than a block
          // in the transcript: the summary is the model's working memory, not
          // part of the conversation somebody is reading.
          if (run.compacting) {
            run.compacting = false;
            compactBar.finish(true, replaced);
          }
        },
        /**
         * The turn has stopped to ask you something.
         *
         * Treated as `waiting`, the same outcome as an approval: the run is
         * alive and holding its lease, and nothing more arrives until somebody
         * answers. Drawn only in the conversation being looked at — the card is
         * persisted server-side as an outstanding tool call, so coming back to
         * this conversation puts the question up again.
         */
        question_required: (payload) => {
          if (onScreen(run)) mascot.show('notification');
          outcome = 'waiting';
          if (onScreen(run)) showQuestion(payload);
        },
        approval_required: ({ toolCalls }) => {
          if (onScreen(run)) mascot.show('notification');
          outcome = 'waiting';
          // A run waiting in a conversation you are not looking at must not
          // interrupt you. The pending batch is persisted server-side, so
          // `openChat` puts the prompt back up the moment you return to it.
          if (onScreen(run)) showApproval(toolCalls);
        },
        error: ({ message, code }) => {
          outcome = 'done';
          clearDrafts();
          run.turn?.finish();
          if (!onScreen(run)) return;
          // A turn ended for being a guest's (a model it may not run, guest_free_only): the page's guest handler says it.
          if (guestNow() && isGuestCode(code)) {
            onGuestRefusal({ code, message });
            return;
          }
          // An instant the server wrote, on this device's clock (UX-023).
          const said = localTimes(message);
          toast(said, 'error');
          // Every key resting until a stated time: Continue would fail the same
          // way until then, so it is not offered; the usage line says the rest (UX-024).
          if (code === 'rate_limited') {
            usageAlert.refresh({ soon: true });
            return;
          }
          // The same press would be told the same: what to do is said, and no Continue beside it (Task 2c; server/app.js `failureEvent`).
          if (SAID_AGAIN.has(code)) {
            noteStop({ kind: code, message: said, detail: null, resumable: false }, run);
            return;
          }
          // Nothing is chosen, and nothing may be: the picker, and Continue once one is picked.
          if (code === 'no_model_picked') browser.open(state.model);
          // A quota or a missing model will say the same thing again; anything
          // else — a provider hiccup, every key failing, a stall — is worth
          // one press to carry on from where it stopped.
          if (code !== 'quota_exceeded' && code !== 'no_auto_model') noteInterrupted(run, said);
        },
        done: ({ stop }) => {
          // Not finished: stopped for time and carrying on — the loop in `stream` asks again.
          if (stop?.continuing) {
            outcome = 'continue';
            clearDrafts();
            return;
          }
          outcome = 'done';
          if (onScreen(run)) mascot.finished(!stop?.message);
          clearDrafts();
          // Fold any run of steps still drawn open. (Its mark already follows its
          // steps; a step that never answered is settled when the run ends.)
          // Stamped with now: this is the moment the answer finished.
          run.turn?.setRoute(run.route);
          run.turn?.finish(new Date());
          /**
           * Say when the reply is not actually an answer.
           *
           * `stop.message` is non-null exactly when the turn ended badly — cut
           * off at the output cap, declined by a safety classifier, blocked by
           * a content filter. This event carried that all along and this
           * handler used to drop it, so a truncated reply and a finished one
           * were indistinguishable on screen, and a refusal (which returns no
           * content at all) showed as an empty message with no explanation.
           *
           * Translated from the stable `kind` rather than shown in the server's
           * English, and the server's own sentence is the fallback for a kind
           * this build has no string for yet.
           */
          if (stop?.message) noteStop(stop, run);
        },
      },
    });
  } finally {
    // However this ended: a stop arrives here as a thrown abort, and a draft left behind is a spinner for a call that will never run.
    clearDrafts();
  }
  return run.abort.signal.aborted ? 'done' : outcome;
}

// Refusals a press of Continue would meet again (server/app.js `SAID_AGAIN`, less the rest the usage line says).
const SAID_AGAIN = new Set(['capped', 'declined', 'too_costly', 'shared_key', 'refused_unpaid', 'refused_card', 'refused_github', 'refused_terms']);

/**
 * Draw the reason a reply stopped short, once.
 *
 * Translated from the stable `kind` the server sends rather than from its
 * English sentence — the app is used in Vietnamese, and a warning nobody can
 * read is barely better than no warning. The server's own wording is the
 * fallback for a kind this build has no string for, which is what keeps a newer
 * provider outcome visible instead of silently blank.
 *
 * Guarded against repeats: a truncated turn can report itself on the tool path
 * and again on the way out, and two identical notices side by side read as two
 * separate failures.
 */
function noteStop({ kind, message, detail, resumable }, run) {
  // `t` returns the key itself for a string it does not have — see i18n.js,
  // where that is deliberate so a gap is loud rather than silently English.
  // Here it is the signal to fall back to what the server wrote.
  const key = `stop.${kind}`;
  const translated = t(key);
  // The provider's own explanation is appended rather than folded into the
  // fallback, because the translated sentence wins whenever it exists — and on
  // a refusal, which is where `detail` is populated, it always does. Without
  // this the refusal category never reached anybody.
  const sentence = translated === key ? message : translated;
  const body = sentence && detail ? `${sentence} (${detail})` : sentence;
  if (!body || run.lastStopNote === `${kind}:${body}`) return;
  run.lastStopNote = `${kind}:${body}`;
  run.stage.append(
    stopNote(kind, body, resumable && onScreen(run) ? continueHere : null),
  );
  maybeScroll(run);
}

/**
 * A turn that stopped before it finished, with the one button that carries on.
 *
 * For every abrupt end — an error from the provider, every key refusing, a
 * stall, a connection that would not come back — not only the tidy ones the
 * server marks resumable. The run is saved step by step, so Continue picks up
 * from the last saved step and the server tells the model what happened (see
 * CONTINUE_NOTE). Once per turn, however many ways it reported the failure.
 */
function noteInterrupted(run, reason) {
  if (run.interruptedNoted) return;
  run.interruptedNoted = true;
  run.stage.append(stopNote('interrupted', t('stop.interrupted', { reason: String(reason || '').slice(0, 200) }), continueHere));
  maybeScroll(run);
}

/**
 * The line above a reply another model wrote because the one chosen could not run (Task 5c): why, in the reason's own words,
 * and the model that answered by its label, never the one that failed. "Use X from now on" makes it the account's model, as
 * an explicit choice, and says so the way picking one does; it is not offered for the model already in use.
 *
 * @param {{ reason?: string, to?: { id?: string, label?: string } }} fallback
 */
function fallbackNote({ reason, to } = {}) {
  const id = String(to?.id || '');
  const name = id === 'auto' ? t('models.autoName') : to?.label || id;
  const note = document.createElement('div');
  note.className = 'fallback-note';
  note.setAttribute('role', 'note');
  const line = document.createElement('span');
  line.className = 'fallback-note__line';
  line.textContent = t(`fallback.${CANT_RUN_REASONS.has(String(reason)) ? reason : 'down'}`, { model: name });
  note.append(line);
  if (id && state.model !== id) {
    const use = document.createElement('button');
    use.type = 'button';
    use.className = 'fallback-note__use';
    use.textContent = t('fallback.use', { model: name });
    use.addEventListener('click', () => {
      use.remove();
      // Kept from now on, not handed a reply it is already writing.
      void chooseModel(id, { handoff: false });
    });
    note.append(use);
  }
  return note;
}

/**
 * The key card (Task 5c, key-card.js), its key kept through the same intake as the guide's (`takeKey`), and its Continue the
 * conversation's own, following the provider of the key kept.
 *
 * @param {{ reason?: string, provider?: string | null, guest?: boolean }} needKey  @param {boolean} active  its controls are drawn
 */
function needKeyCard({ reason, provider, guest } = {}, active) {
  return keyCard({
    reason: String(reason || ''),
    provider: provider || null,
    active,
    // A guest's (the live event says so; a kept card is the page's guest). Carried into an account, the same kept card
    // is the account's, with its box to paste a key into (Task 7).
    guest: !!guest || guestNow(),
    onSignUp: () => toGate('signup'),
    addKey: (id, key) => takeKey(id, key),
    onContinue: (follow) => {
      if (runHere()) return false;
      void stream(undefined, undefined, { follow });
      return true;
    },
  });
}

/** The block new prose should go into, starting a fresh one after a save. */
function nextBlock(run) {
  if (run.sealed) {
    run.turn = assistantMessage();
    run.sealed = false;
    run.stage.append(run.turn.node);
  }
  return run.turn;
}

/**
 * Stop, and mean it.
 *
 * Aborting the fetch is the fast half — the page stops rendering immediately.
 * It is not the whole job: closing the socket is only a *hint* to the server,
 * and behind a buffering proxy that hint can arrive after the model has finished
 * answering into a page nobody is watching. So the server is told outright, and
 * it takes the run's lease away.
 *
 * Told first, so the lease has gone by the time the socket closes and the server
 * reads the close as a stop rather than as somebody leaving; the abort is in the
 * same tick, so the button still feels instant. The failure is swallowed, because a
 * stop that reports an error while having visibly stopped is worse than one that
 * quietly did the belt-and-braces half.
 */
function stopRun(run) {
  tellServerStop(run.chatId);
  run.abort.abort();
}

/** Stops on their way to the server, by conversation. */
const stopsOnTheWay = new Map();

function tellServerStop(chatId) {
  const told = api.stopChat(chatId).catch(() => {}).finally(() => {
    if (stopsOnTheWay.get(chatId) === told) stopsOnTheWay.delete(chatId);
  });
  stopsOnTheWay.set(chatId, told);
}

/**
 * Wait for a stop to arrive before what follows it. The server holds the next question
 * back only once it knows about the stop: overtaken by a cold instance, the question
 * would land ahead of the stopped reply, and a stop arriving after a new run had started
 * would end that one. Not for long: a stop that never arrives should not hold up the box.
 */
const stopHasLanded = (chatId) => {
  const told = stopsOnTheWay.get(chatId);
  return told ? Promise.race([told, new Promise((resolve) => setTimeout(resolve, 3000))]) : null;
};

$('stop').addEventListener('click', () => {
  // A group chat on the Bot page answering: Stop stops every member.
  if (composerHook?.busy()) {
    composerHook.stop();
    return;
  }
  // The conversation on screen, not "the run": stop is a button in front of one
  // transcript, and with work possible in several at once it must never reach
  // into a conversation the person is not looking at.
  const run = runHere();
  if (run) stopRun(run);
  /*
   * On screen as running, and this tab has no hold of it yet: reopened mid-turn and
   * still asking whether another tab is narrating it, or a turn the cloud is
   * finishing. The button used to do nothing here. It is the server's lease either way.
   */
  else if (state.chatId && runningHere) {
    tellServerStop(state.chatId);
    setRunning(false);
    setStatus(null);
    mascot.show('idle');
  } else return;
  toast(t('composer.stopped'));
});

/* ── approval ──────────────────────────────────────────────────── */

/**
 * Which calls the prompt on screen is actually asking about.
 *
 * The answer used to be a bare word — `allow` — and the server applied it to
 * whatever was outstanding when the resume arrived. Those are the same set
 * almost always, and not always: with the app open in two tabs, a turn started
 * in the second one leaves a *different* batch outstanding, and a click on the
 * first tab's prompt then approves calls nobody was shown. Sending the ids back
 * is what makes the answer be about the question.
 */
let approvalFor = [];

function showApproval(toolCalls) {
  approvalFor = toolCalls.map((c) => c.id);
  const box = $('approval');
  // Say why this one stopped. Under the guarded policy most things do not, so
  // when something does the reason is the whole point of the interruption.
  $('approval-list').innerHTML = toolCalls
    .map(
      (c) =>
        // `c.name` is escaped like every other field on this line. Built-in tool
        // names are safe, but an MCP tool name is chosen by a third-party server
        // the user connected — and this is the approval prompt, the one screen
        // whose whole job is to state accurately what is about to run.
        `<div>${escapeHtml(c.name)} — ${escapeHtml(summariseToolInput(c.name, c.input))}` +
        (c.needsApproval && c.reason ? `<br /><span class="warn-text">${escapeHtml(c.reason)}</span>` : '') +
        '</div>',
    )
    .join('');
  box.hidden = false;
  scrollToEnd();
  /**
   * Put the keyboard where the decision is.
   *
   * The run has halted and nothing further happens until somebody answers, but
   * focus stayed wherever it was — so a keyboard or screen-reader user had to
   * go looking for a prompt they were never told about. Deny is focused rather
   * than Allow: the safe half of an irreversible choice should be the one a
   * stray Return key lands on.
   */
  $('deny').focus();
}

/**
 * The question card, wired to this app's two facts about it: how to resume the
 * turn once it is answered, and how to keep the transcript scrolled to it.
 */
/**
 * The last answers given, sent again with an approval.
 *
 * A batch can hold a question and a call that needs a yes. The answer resumes
 * the turn, which then stops for the approval — and the approval used to go
 * back without the answer, so the server asked the question again, and so on
 * for ever. The server matches answers by call id, so a stale one from another
 * pause is ignored rather than misapplied.
 */
let lastAnswers;
const questionCard = createQuestionCard({
  onAnswer: (answers) => {
    // A guest's answer would be its second message, which the server refuses (403 guest_signup): the way to sign up
    // instead, and nothing is sent. The card stays, to be answered once signed up.
    if (guestNow()) {
      if (shownQuestion) questionCard.show(shownQuestion);
      guestView.nudge(t('guest.wall.guest'));
      return;
    }
    lastAnswers = answers;
    void stream(undefined, answers);
  },
  scrollToEnd,
});
$('question-signup').addEventListener('click', () => toGate('signup'));
/** The question on the card, kept so a guest's answer can put it back (above). */
let shownQuestion = null;
/** @param {any} payload */
function showQuestion(payload) {
  shownQuestion = payload;
  questionCard.show(payload);
}

function hideApproval() {
  $('approval').hidden = true;
  // The question card lives on the same shelf and stops being true at all the
  // same moments — a new run, a different conversation, a fresh chat. Taken
  // down here rather than at four call sites that would drift apart.
  questionCard.hide();
}

$('allow').addEventListener('click', () => stream('allow', lastAnswers));
$('deny').addEventListener('click', () => stream('deny', lastAnswers));



/* ── topbar, status, worker ────────────────────────────────────── */

function renderTopbar() {
  /**
   * The chevron, and the project it belongs to.
   *
   * Both hidden until there is a stored conversation to act on: a blank one has
   * no id, so pinning or archiving it would be a menu of things that cannot
   * happen.
   */
  const open = state.chats?.find((c) => c.id === state.chatId) || null;
  const chev = $('chat-menu');
  chev.hidden = !open;
  renderIncognito();

  /**
   * The project this conversation is filed under — now the only thing that says
   * so, since the chip that repeated it on the right was removed.
   *
   * `state.project` is asked first, and that is the fix rather than a tidy-up.
   * The sidebar's copy of the conversation is what `open` reads, and that list
   * is refreshed *after* a conversation is opened or created — so for the first
   * second of a brand-new conversation inside a project, and for the whole of
   * one whose project is not pinned, `open.project_id` finds nothing and the
   * breadcrumb stayed blank. `state.project` is what the conversation itself
   * reported when it opened, which is both authoritative and there immediately.
   */
  const crumb = $('chat-project');
  const project =
    state.project ||
    state.pendingProject ||
    (open?.project_id ? state.projects?.find((p) => p.id === open.project_id) : null);
  crumb.hidden = !project;
  if (project) {
    crumb.textContent = project.name;
    crumb.title = project.name;
  }

  // The id's last segment reads better than the whole path in a narrow chip.
  const chip = $('model-chip');
  // Nothing may be chosen for this account and it has not picked: the chip asks, rather than name a model that cannot run.
  chip.textContent = state.boot?.prefs?.pickNeeded ? t('model.choose') : state.model === 'auto' ? 'Auto' : String(state.model || '').split('/').pop();

  /**
   * Say when the model is a free one.
   *
   * A new account lands on the newest free model rather than a paid flagship, so
   * most people start here without having chosen it. Free models are rate-limited
   * and weaker at chaining tool calls, and the failure that follows — a long job
   * that stops halfway — looks exactly like the app being broken unless something
   * says which kind of model is answering.
   */
  chip.classList.toggle('chip--free', attachments.isFree());
  chip.title = attachments.isFree() ? t('model.free.tooltip', { model: state.model }) : state.model;
  renderPolicy();
}

$('chat-menu').addEventListener('click', (event) => {
  event.stopPropagation();
  const chat = state.chats?.find((c) => c.id === state.chatId);
  // `null` for the title button is what tells `chatMenuItems` this is the
  // chevron rather than a sidebar row — see the two branches there.
  if (chat) openRowMenu(chat, $('chat-menu'), null);
});

$('chat-project').addEventListener('click', () => {
  const chat = state.chats?.find((c) => c.id === state.chatId);
  if (!chat?.project_id) return;
  leavePages();
  openProjectPage(chat.project_id);
});

/**
 * Show or hide the opening screen — and with it, the sky behind it.
 *
 * One function because they are one state. Setting `hidden` on the empty block
 * from three different places and the class from three others is how a drifting
 * nebula ends up animating behind a transcript nobody can read.
 */
function setEmpty(visible) {
  $('empty-state').hidden = !visible;
  // On the shell, not the conversation column: the sky it governs is a backdrop
  // behind the whole app, so the transparent rail and progress panel sit under
  // the same colour the transcript does.
  $('app').classList.toggle('is-fresh', visible);
}

/**
 * The approval policy, in the composer.
 *
 * It decides what happens the moment you press send — whether a command runs or
 * stops and asks — so it belongs beside the button, not three clicks away behind
 * a settings tab where nobody looks until something has already happened.
 */
function renderPolicy() {
  const policy = state.boot.prefs.toolPolicy;
  $('policy-label').textContent = POLICY_LABEL(policy);
  $('policy-chip').title = POLICY_HINT(policy) || '';
  // The glyph changes with the mode. A chip that always showed the same bolt
  // was decoration; one that changes is the fastest way to see where you are.
  $('policy-icon').innerHTML = POLICY_ICON[policy] || '';
  // Only the one that runs everything gets to look like it: an amber control is
  // a reminder, and a reminder that is always on stops being one.
  $('policy-chip').classList.toggle('is-loud', policy === 'auto');
  $('policy-chip').classList.toggle('is-quiet', policy === 'readonly' || policy === 'plan');
}

/** Lives in its own container after the transcript, so it is always last. */
/**
 * Say what is happening, under the transcript.
 *
 * Takes the run it is speaking for. There is one status line and there can be
 * several runs, so a run narrates only while its own conversation is the one on
 * screen — otherwise a tool call in a conversation you left would overwrite the
 * line belonging to the one you are reading. The text is remembered on the run
 * either way, so returning to a conversation restores the line it was showing
 * rather than a blank strip under a transcript that is plainly still working.
 *
 * Called with no run for the plain cases — a toast-like notice about the
 * conversation on screen — which always draw.
 */
/**
 * Folding the conversation up, shown as it happens.
 *
 * One bar above the composer for both kinds — pressed by hand, or started by
 * the run when the window was nearly full. A run reports how much of the
 * summary is written against how much is expected (server/compact.js), and the
 * bar and the figure beside the words are that share: an estimate, so it only
 * rises, stops at 99 until the fold lands, and then reads 100. The hand-pressed
 * fold streams its progress the same way. It gives way to a notice, and
 * sending waits for it.
 */
const compactBar = (() => {
  let shown = 0;
  const fill = (ratio) => {
    $('compact-bar-fill').style.width = `${Math.round(ratio * 100)}%`;
    $('compact-bar').setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  };
  const figure = (percent) => {
    shown = percent;
    fill(percent / 100);
    $('compact-bar-pct').textContent = `${percent}%`;
  };
  return {
    start(count) {
      const bar = $('compact-bar');
      if (count) $('compact-bar-say').textContent = t('compact.progressN', { n: String(count) });
      if (state.compacting) return;
      state.compacting = true;
      bar.hidden = false;
      bar.classList.remove('is-done');
      if (!count) $('compact-bar-say').textContent = t('compact.progress');
      figure(0);
      refreshSendState();
    },
    progress(written, expected) {
      if (!state.compacting) return;
      figure(Math.max(shown, Math.min(99, Math.round((100 * written) / expected))));
    },
    finish(ok, replaced = 0) {
      if (!state.compacting) return;
      const bar = $('compact-bar');
      if (ok) {
        fill(1);
        $('compact-bar-pct').textContent = '100%';
        bar.classList.add('is-done');
        $('compact-bar-say').textContent = t('compact.doneBar');
      }
      setTimeout(
        () => {
          bar.hidden = true;
          state.compacting = false;
          refreshSendState();
          if (ok) toast(t('compact.done', { n: String(replaced) }), 'ok');
        },
        ok ? 650 : 0,
      );
    },
  };
})();

function setStatus(text, run = null, options = undefined) {
  if (run) {
    run.status = text;
    run.statusOptions = options;
    if (!onScreen(run)) return;
  }
  const host = $('status-host');
  host.innerHTML = '';
  if (text) host.append(statusLine(text, options));
}

function renderUsage({ input, output, cacheRead, ...spent }) {
  // Nothing to report rather than "0 tokens this turn", which reads as a turn
  // that happened and cost nothing.
  if (!input && !output) {
    $('composer-meta').textContent = '';
    return;
  }
  const tokens = t('usage.tokens').replace('{n}', (input + output).toLocaleString(localeTag()));
  // "~$" only when the figure is our own arithmetic. When the provider invoiced
  // the turn — OpenRouter and OrcaRouter both do — the number is exact and the
  // tilde would be understating what we actually know. Free is said in words.
  const said = turnCost(spent);
  const money = said ? ` · ${said} ${t('usage.thisTurn')}` : ` ${t('usage.thisTurn')}`;
  // A cache hit is the single biggest lever on an agentic conversation's cost,
  // and it was invisible. Shown only when it was substantial enough to matter.
  const cached =
    cacheRead && input && cacheRead / input >= 0.2
      ? ` · ${t('usage.cached').replace('{n}', String(Math.round((cacheRead / input) * 100)))}`
      : '';
  $('composer-meta').textContent = `${tokens}${money}${cached}`;
}

/** The conversation on screen is answering — by this tab, or by the server with this tab reconnecting. */
let runningHere = false;

function setRunning(running) {
  runningHere = !!running;
  // Which of send and stop is showing depends on both the run and what is in
  // the box, so there is one function that decides it — see refreshSendState.
  // The box itself is never disabled: that would be the one thing that makes
  // changing your mind impossible.
  $('input').disabled = false;
  refreshSendState();
  // The step in progress turns only while work is actually happening; a plan
  // left at rest after the turn ends must not look like it is still going.
  $('progress-steps').classList.toggle('is-live', !!running);
  // The button back to the end shows its dots exactly while this is so.
  paintJump();
}

async function refreshWorker() {
  try {
    // A dedicated endpoint rather than the whole bootstrap payload: this runs
    // every twenty seconds, per open tab, to decide the colour of one dot.
    const { worker, recommendedVersion } = await api.workerStatus();
    state.boot.worker = worker;
    // The suggested models changed while this tab is open: said within the poll.
    void checkSuggestNotice(recommendedVersion);
  } catch {
    /* transient — the indicator keeps its last state */
  }
}

/* ── settings ──────────────────────────────────────────────────── */

function openSettings(tab) {
  if (guestStop()) return;
  fillSettings();
  // A search left in the list from last time would hide what was just asked for.
  const search = /** @type {HTMLInputElement} */ ($('settings-search'));
  if (search.value) {
    search.value = '';
    search.dispatchEvent(new Event('input'));
  }
  const showing = /** @type {HTMLElement | null} */ ($('settings').querySelector('.tab.is-active'));
  // Whatever section is asked for — or the one left open, unless it is one this account cannot see.
  selectTab(tab || (showing && !showing.hidden ? showing.dataset.tab : 'providers'));
  $('settings').showModal();
}

/* ── agreeing to the documents as they are now (owner, 2026-10-26) ─────
 *
 * An account whose latest agreement is older than the terms, the usage policy
 * or the privacy notice — or that has none, being older than the terms — is
 * asked once, by a banner under the header; the work behind it goes on. */

function paintLegal() {
  $('legal-banner').hidden = state.boot.consent?.agreed !== false;
}

$('legal-agree').addEventListener('click', async () => {
  const button = /** @type {HTMLButtonElement} */ ($('legal-agree'));
  button.disabled = true;
  try {
    const { consent } = await api.agree(state.boot.consent.current);
    state.boot.consent = consent;
    paintLegal();
    toast(t('legal.thanks'));
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    button.disabled = false;
  }
});

// ── the shared model keys are for guests (owner, 2026-11-30) ────────────
//
// Said once to an account that may not spend the deployment's model keys and holds no
// model key of its own (the boot data's `sharedKeyNotice`, server/app.js). "Add a key"
// opens the guide at its key step, as the account menu's Quick start does, or Settings →
// Providers where the guide is not on the page; closing it is an answer too. Either is
// kept on the account (`prefs.sharedKeyNoticeSeen`), so it is not said again anywhere.

// Shown while the boot data says so and the account still holds no model key of its own.
function paintKeyNotice() {
  const ownKey = Object.values(state.boot?.providers || {}).some((provider) => provider?.own);
  $('key-notice').hidden = !state.boot?.sharedKeyNotice || !!state.boot?.prefs?.sharedKeyNoticeSeen || ownKey;
}

// Answered: hidden at once, and remembered on the account. A failed save shows it again next visit, never more.
function settleKeyNotice() {
  if (state.boot?.prefs) state.boot.prefs.sharedKeyNoticeSeen = true;
  paintKeyNotice();
  api.savePrefs({ sharedKeyNoticeSeen: true }).catch(() => {
    // said once more next time, which is the right way round for a save nobody saw fail
  });
}

// The banner is gone with the button that had focus: focus goes to the conversation below it, not to the top of the page
// (nor to the box people type in, which would open a phone's keyboard). The guide hands focus back there when it closes.
const afterKeyNotice = () => /** @type {HTMLElement | null} */ (document.getElementById('thread'))?.focus({ preventScroll: true });

$('key-notice-add').addEventListener('click', () => {
  settleKeyNotice();
  afterKeyNotice();
  if (document.getElementById('onboarding')) onboarding.open(1);
  else openSettings('providers');
});
$('key-notice-close').addEventListener('click', () => {
  settleKeyNotice();
  afterKeyNotice();
});

/* ── the suggested models changed (owner, 2026-11-10) ───────────────────
 *
 * Said once per change to everyone: at the next visit (the boot data carries it), or
 * within the twenty-second poll for a tab that is open (the poll carries the version
 * of the suggestion, and one this tab has not met asks for the notice). Use it, Later
 * or closing it is the answer; server/suggestionNotice.js remembers it. */

/** @type {{ version: string, free: any, freeSecond: any, freeThird: any, paid: any, suggestion: any } | null} */
let suggestNotice = null;
/** The version of the suggestion this tab last met. */
let knownRecommended = /** @type {string | null} */ (null);

function paintSuggestNotice() {
  const notice = suggestNotice;
  $('suggest-banner').hidden = !notice;
  if (!notice) return;
  const named = (m) => (m.id === 'auto' ? t('models.autoName') : m.label);
  const parts = [
    notice.free && t('suggestNotice.free', { model: named(notice.free) }),
    notice.freeSecond && t('suggestNotice.free', { model: named(notice.freeSecond) }),
    notice.freeThird && t('suggestNotice.free', { model: named(notice.freeThird) }),
    notice.paid && t('suggestNotice.paid', { model: named(notice.paid) }),
  ].filter(Boolean);
  $('suggest-banner-text').textContent = parts.length ? `${t('suggestNotice.title')} — ${parts.join(' · ')}` : t('suggestNotice.title');
  const use = /** @type {HTMLButtonElement} */ ($('suggest-use'));
  // "Use it" only when the account is not on the suggestion for its keys already.
  const offer = !!notice.suggestion && state.model !== notice.suggestion.id;
  use.hidden = !offer;
  if (offer) use.textContent = t('suggestNotice.use', { model: named(notice.suggestion) });
}

/** Heard: hidden at once, remembered on the server. */
async function settleSuggestNotice() {
  const notice = suggestNotice;
  suggestNotice = null;
  paintSuggestNotice();
  if (notice) await api.suggestionSeen(notice.version).catch(() => {});
}

/** The poll met a version of the suggestion this tab had not: ask for this account's notice. */
async function checkSuggestNotice(version) {
  // A guest is not told of the suggestions: the administrators' picks are for accounts.
  if (!version || version === knownRecommended || guestNow()) return;
  knownRecommended = version;
  try {
    const { notice } = await api.suggestionNotice();
    if (notice) {
      suggestNotice = notice;
      paintSuggestNotice();
    }
  } catch {
    /* the next poll asks again only on the next change; the next visit carries it anyway */
  }
}

$('suggest-later').addEventListener('click', () => void settleSuggestNotice());
$('suggest-use').addEventListener('click', async () => {
  const button = /** @type {HTMLButtonElement} */ ($('suggest-use'));
  button.disabled = true;
  try {
    // The notice's suggestion is worked out with no key followed, and so is what its "Use it" applies:
    // the model it names, and only if it is still that one (fix round 3).
    const notice = suggestNotice;
    const shown = notice?.suggestion?.id ?? null;
    const { prefs: saved, suggestion: used } = await api.useSuggestion(null, shown);
    state.boot.prefs = saved;
    state.model = used.id;
    state.boot.suggestion = { ...used, inUse: true };
    renderTopbar();
    refreshModelFacts();
    toast(t('model.switched', { model: String(used.id).split('/').pop() }));
    await settleSuggestNotice();
  } catch (err) {
    // It changed after the notice was drawn: nothing was switched, and the notice offers the one now.
    if (err.status === 409 && err.suggestion && suggestNotice) {
      suggestNotice = { ...suggestNotice, suggestion: { id: err.suggestion.id, label: err.suggestion.label, inUse: !!err.suggestion.inUse } };
      paintSuggestNotice();
      toast(err.message);
      return;
    }
    toast(err.message, 'error');
  } finally {
    button.disabled = false;
  }
});

/* ── the account, at the foot of the sidebar (owner, 2026-10-26) ─────── */

function openShortcuts() {
  renderShortcuts($('shortcuts-list'));
  /** @type {HTMLDialogElement} */ ($('shortcuts')).showModal();
}

async function signOut() {
  await api.logout();
  forgetLocalDrafts();
  // The next person at this browser starts from the plain look.
  themesPanel.reset();
  location.reload();
}

/* Usage, Give feedback and What's new — three rows of the account menu (owner, 2026-10-31). */
const usageAlert = createUsageAlert($('usage-alert'), {
  // A guest has no usage page and is refused it (server/guests.js): nothing is asked, and nothing is shown.
  load: () => (guestNow() ? Promise.reject(new Error('guest')) : api.usageLimits()),
  providers: () => state.boot?.providers || {},
  openUsage: () => openSettings('usage'),
  // The warning above the box is about the model that will answer the next message.
  modelProvider: () => (state.model === 'auto' ? 'openrouter' : String(state.model || '').split('/')[0] || null),
  openKeys: () => openSettings('providers'),
  user: () => (guestNow() ? null : state.boot?.user?.id),
  changed: (until) => {
    state.freeOutUntil = until;
    refreshSendState();
  },
});
// Not over a question or an approval: the line pushed a long question's top out of view (UX-020).
{
  const shelf = [$('question'), $('approval')];
  const busy = () => shelf.some((node) => node && !node.hidden);
  new MutationObserver(() => usageAlert.hold(busy())).observe($('question'), { attributes: true, attributeFilter: ['hidden'] });
  new MutationObserver(() => usageAlert.hold(busy())).observe($('approval'), { attributes: true, attributeFilter: ['hidden'] });
}
/** The whale on the writing box, and the look behind the app (owner, 2026-11-04). */
const mascot = createMascot({ host: /** @type {HTMLElement} */ ($('composer').querySelector('.composer__box')) });
/** A press on a whale saves only the last of a run of presses. */
const mascotSaver = latestOnly((value) => api.savePrefs({ mascot: value }), { failed: (err) => toast(err.message, 'error') });
// The title worn, saved on the Ranking page or earned in a turn: its creature takes the whale's place (owner, 2026-11-08).
window.addEventListener('ephapse:title', (event) => {
  const id = /** @type {CustomEvent} */ (event).detail || null;
  if (state.boot) state.boot.prefs = { ...state.boot.prefs, equippedTitle: id };
  void mascot.setCreature(id);
});

const themesPanel = createThemes({
  page: $('themes-page'),
  admin: $('admin-themes'),
  toast,
  mascot: () => mascot.pref(),
  setMascot: (value) => {
    mascot.setPref(value);
    void mascotSaver.push(value);
  },
  mascotStates: MASCOT_STATES,
  creature: () => mascot.creature(),
});
const rankingPanel = createRanking({ host: $('ranking-page'), toast, savePrefs: (patch) => api.savePrefs(patch) });

createThemePicker({
  input: /** @type {HTMLTextAreaElement} */ ($('input')),
  host: $('theme-picker'),
  themes: themesPanel,
  toast,
  clear: () => setComposerText(''),
});

const usagePanel = createUsagePanel($('usage-panel'), {
  load: () => api.usageReport(),
  sessions: () => api.sessions(),
  signOut: async (id) => {
    const done = await api.signOutDevice(id);
    toast(t('usage.signedOut'));
    return done;
  },
  providers: () => state.boot?.providers || {},
  meta: () => state.boot?.providerMeta || {},
  user: () => state.boot?.user,
  // The page's figures are the newest there are: the warning follows them.
  onReport: (report) => usageAlert.show(report),
  openKeys: () => selectTab('providers'),
});
const feedback = createFeedback({
  // Incognito conversations are not offered: they are kept out of everything.
  chats: () => (state.chats || []).filter((c) => !c.incognito),
  currentChat: () => state.chatId,
  send: (body) => api.feedback(body),
  done: () => toast(t('feedback.thanks')),
  version: appVersion,
  language: () => currentLanguage(),
});
// The thumb beside an answer's copy button (answer-feedback.js).
const answerFeedback = createAnswerFeedback({
  send: (body) => api.answerFeedback(body),
  version: appVersion,
  language: () => currentLanguage(),
  done: (included) => toast(t(included ? 'answerFeedback.thanks' : 'answerFeedback.thanksWords')),
  failed: (message) => toast(message, 'error'),
});
const changelog = createChangelog();

/* Billing preview (2026-11-14): shown only when the server says this account sees it. */
const billingVisible = () => !!state.boot?.user?.billing?.visible;
let planLineId = null;
const paintPlanLine = () => paintPlan($('account-button'), planLineId ? planName(planLineId) : '');
async function refreshPlanLine() {
  // A member asks nothing: the routes would only answer 404.
  planLineId = null;
  if (billingVisible()) {
    try {
      planLineId = (await api.billing()).plan?.plan || 'free';
    } catch {
      /* the line stays empty; the sheet says what went wrong when it is opened */
    }
  }
  paintPlanLine();
}
// A plan paid, a top-up arrived: the line under the name, and the Billing tab if it is the one on screen.
const plansSheet = createPlansSheet({ api, toast, onChanged: () => Promise.all([refreshPlanLine(), billingPanel.changed()]) });
const billingPanel = createBillingPanel($('billing-panel'), { api, toast, plans: plansSheet });

/* Privacy → Your data → Manage: what this account holds, kind by kind (owner, 2026-11-01). */
const cloakPage = createCloakPage({ state });
const yourData = createYourData({
  selectTab: (tab) => selectTab(tab),
  openChat: (id) => {
    /** @type {HTMLDialogElement} */ ($('settings')).close();
    openChat(id).catch((err) => toast(err.message, 'error'));
  },
  openFile: (file) => {
    /** @type {HTMLDialogElement} */ ($('settings')).close();
    viewer.open(file);
  },
  // As the sidebar's own Delete leaves it: the conversation on screen, if it was this one, gone.
  chatDeleted: async (id) => {
    chatGone(id);
    await refreshChats();
  },
});

$('account-button').addEventListener('click', () =>
  openAccountMenu($('account-button'), {
    user: () => state.boot.user,
    openSettings: (tab) => openSettings(tab),
    setLanguage: (id) => changeLanguage(id),
    openGuide: () => onboarding.open(),
    openAbout: () => /** @type {HTMLDialogElement} */ ($('about')).showModal(),
    openShortcuts,
    openFeedback: () => feedback.open(),
    openChangelog: () => changelog.open(),
    billingVisible,
    openPlans: () => plansSheet.open(),
    logout: signOut,
    // A guest's menu: the way to an account in place of Settings and signing out (1.36.0).
    guest: guestNow,
    signUp: () => toGate('signup'),
    signIn: () => toGate('signin'),
  }),
);

/**
 * The shortcuts the account menu names — Settings beside its row, the rest in
 * Learn more → Keyboard shortcuts — from the list they are drawn from. A dialog
 * that is open is a task in hand, so none of them reaches past it — nor past
 * the picture viewer (a modal of its own), nor a key something else already
 * took: driving the cloud browser sends Ctrl+K and Ctrl+/ to the page there.
 * The list of shortcuts is the one that closes itself again.
 */
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.isComposing) return;
  const id = shortcutFor(event);
  // A visitor has nothing yet a shortcut opens; a guest has no Settings, and is told so.
  if (!id || $('app').hidden || guestView.mode() === 'visitor') return;
  const dialog = /** @type {HTMLDialogElement | null} */ (document.querySelector('dialog[open]'));
  if (dialog && !(id === 'shortcuts' && dialog.id === 'shortcuts')) return;
  if ([...document.querySelectorAll('[aria-modal="true"]')].some((m) => m.tagName !== 'DIALOG' && m.getClientRects().length)) return;
  event.preventDefault();
  // A menu left open would sit under the window this opens.
  closePlus();
  if (id === 'shortcuts') {
    if (dialog) dialog.close();
    else openShortcuts();
  } else if (id === 'settings') openSettings();
  else if (id === 'search') $('open-search').click();
  else if (id === 'newChat') $('new-chat').click();
});

// Whatever was connected or added in there shows in the side panel's Context.
$('settings').addEventListener('close', () => {
  // Nothing on a page nobody can see should keep drawing.
  themesPanel.leave();
  rankingPanel.leave();
  billingPanel.leave();
  rail.forgetAccount();
  renderRail();
  // A Connect pressed on a suggestion card leads in here; leaving says whether it took.
  refreshConnectorCards();
});

$('language').addEventListener('change', (event) => changeLanguage(/** @type {HTMLInputElement} */ (event.target).value));

/** Settings → Languages and the account menu's Language both land here. */
async function changeLanguage(language) {
  if (!setLanguage(language)) return;
  // The radios in Settings follow a choice made from the menu.
  for (const radio of /** @type {NodeListOf<HTMLInputElement>} */ ($('language').querySelectorAll('input'))) {
    radio.checked = radio.value === language;
  }
  // Anything drawn from script rather than from markup has to be rebuilt: the
  // chips, the mode menu labels and the conversation list are not `data-i18n`
  // nodes, so `applyI18n` cannot reach them.
  renderTopbar();
  renderPolicy();
  // The four openers are read from the dictionary when they are drawn, so they
  // need drawing again — this is the screen somebody is most likely to be
  // looking at when they change the language, being the one with nothing on it.
  renderSuggestions();
  // `applyI18n` put the full hint back; the new language's may not fit either.
  fitPlaceholder();
  // `applyI18n` also put the jump button's idle label back, which is wrong
  // while an answer is coming; this says the one that applies.
  paintJump();
  // The plan's "Step 2 of 7" and its fold button, and the side panel's
  // sections, are built from script too.
  paintProgress();
  renderRail();
  /**
   * And the sidebar, whose headings are built from script too.
   *
   * "Conversations", "Projects", and the group names above them are appended by
   * `refreshChats` rather than carried on `data-i18n` nodes, so `applyI18n`
   * cannot reach them: switching to Vietnamese left an English "CONVERSATIONS"
   * standing over a Vietnamese sidebar until the list happened to refresh for
   * some other reason. `refreshChats` already counts the language in its redraw
   * signature, so this repaints rather than merely re-fetching.
   */
  refreshChats().catch(() => {
    /* the list keeps whatever it had; the language is still applied */
  });
  onboarding.refresh();
  // A guest's bar, and the box turned into the way to sign up, are drawn from script too (guest.js).
  guestView.repaint();
  // The account's own line carries a translated label for screen readers.
  paintAccount($('account-button'), state.boot.user);
  paintPlanLine();
  try {
    state.boot.prefs = await api.savePrefs({ language });
  } catch (err) {
    if (guestNow() && isGuestCode(err.code)) onGuestRefusal(err);
    else toast(err.message, 'error');
  }
}

/* ── MCP servers ───────────────────────────────────────────────────
 *
 * Tools from outside this app. Two things this panel has to get right:
 *
 *   **Trying before saving.** The server is started and asked what it offers
 *   before the row is written, so "that did not work" arrives while somebody is
 *   still looking at what they typed rather than halfway through a task tomorrow.
 *
 *   **Saying when one has stopped working.** A server that started last week and
 *   does not start today is the common case — a package removed, a token
 *   expired — and its tools simply vanish. The status shown here is read live on
 *   every visit for that reason.
 */

/** Split a command line into a program and its arguments, respecting quotes. */
function splitCommand(line) {
  const parts = String(line || '').match(/"[^"]*"|'[^']*'|\S+/g) || [];
  const clean = parts.map((p) => p.replace(/^["']|["']$/g, ''));
  return { command: clean[0] || '', args: clean.slice(1) };
}

/** `Name: value` per line → an object. Blank lines and stray text are skipped. */
function parseHeaders(text) {
  const out = {};
  for (const line of String(text || '').split('\n')) {
    const cut = line.indexOf(':');
    if (cut < 1) continue;
    const name = line.slice(0, cut).trim();
    const value = line.slice(cut + 1).trim();
    if (name && value) out[name] = value;
  }
  return out;
}

function renderMcp({ servers, status }) {
  const host = $('mcp-list');
  if (!servers.length) {
    // Claude's empty Extensions: nothing yet, and the two ways to add one.
    host.innerHTML = `<div class="settings__empty">
      <svg viewBox="0 0 20 20" width="44" height="44" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 3v3M12.5 3v3"/><path d="M5.5 6h9v3a4.5 4.5 0 0 1-9 0Z"/><path d="M10 13.5V17"/></svg>
      <p>${escapeHtml(t('settings.noExtensions'))}</p>
      <button class="btn btn--small" type="button" data-ext-hand>${escapeHtml(t('settings.addByHand'))}</button>
    </div>`;
    return;
  }

  const live = new Map((status || []).map((s) => [s.id, s]));

  host.innerHTML = servers
    .map((server) => {
      const state = live.get(slugForMcp(server.name));
      const reach = server.enabled === false
        ? `<span class="tag">${escapeHtml(t('mcp.off'))}</span>`
        : state?.error
          ? `<span class="tag tag--warn">${escapeHtml(t('mcp.broken'))}</span>`
          : state
            ? `<span class="tag tag--free">${escapeHtml(t('mcp.tools', { n: state.tools }))}</span>`
            : '';

      const where = server.transport === 'http'
        ? server.url
        : [server.command, ...(server.args || [])].join(' ');

      return `
        <div class="crow crow--wrap cust-item" data-search="${escapeHtml(`${server.name} ${where || ''}`.toLowerCase())}">
          <span class="crow__icon"><span class="crow__mono" aria-hidden="true">${escapeHtml(String(server.name || '?').charAt(0).toUpperCase())}</span></span>
          <div class="crow__text">
            <p class="crow__name">${escapeHtml(server.name)} ${reach}</p>
            <p class="crow__desc crow__where">${escapeHtml(where || '')}</p>
            ${server.runsOn === 'cloud' ? `<p class="crow__desc">${escapeHtml(t('mcp.runsOnCloud'))}</p>` : ''}
            ${state?.error ? `<p class="crow__desc crow__warn">${escapeHtml(state.error)}</p>` : ''}
            ${state?.changed?.length
              ? `<div class="crow__desc crow__warn mcp-changed" role="note"><p>${escapeHtml(t('mcp.changed', { n: String(state.changed.length) }))}</p><ul>${state.changed.map((c) => `<li><strong>${escapeHtml(c.name)}</strong> — ${escapeHtml(c.description || t('mcp.noDescription'))}</li>`).join('')}</ul><button class="btn btn--small" type="button" data-mcp-approve="${escapeHtml(server.id)}">${escapeHtml(t('mcp.approve'))}</button></div>`
              : ''}
          </div>
          <div class="crow__actions">
            <button class="btn btn--small" data-mcp-toggle="${escapeHtml(server.id)}" type="button">
              ${escapeHtml(server.enabled === false ? t('mcp.enable') : t('mcp.disable'))}
            </button>
            <button class="btn btn--small" data-mcp-remove="${escapeHtml(server.id)}" type="button">
              ${escapeHtml(t('mcp.remove'))}
            </button>
          </div>
        </div>`;
    })
    .join('');

  for (const btn of host.querySelectorAll('[data-mcp-toggle]')) {
    btn.addEventListener('click', async () => {
      const server = servers.find((s) => s.id === btn.dataset.mcpToggle);
      try {
        await api.setMcpEnabled(server.id, server.enabled === false);
        await loadMcp();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }
  for (const btn of /** @type {NodeListOf<HTMLButtonElement>} */ (host.querySelectorAll('[data-mcp-approve]'))) {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api.approveMcpTools(btn.dataset.mcpApprove);
        toast(t('mcp.approved'));
        await loadMcp();
      } catch (err) {
        btn.disabled = false;
        toast(err.message, 'error');
      }
    });
  }
  for (const btn of host.querySelectorAll('[data-mcp-remove]')) {
    btn.addEventListener('click', async () => {
      try {
        await api.removeMcpServer(btn.dataset.mcpRemove);
        await loadMcp();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }
}

/** The same slug the server derives tool names from, so statuses line up. */
const slugForMcp = (name) =>
  String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32) || 'server';

/**
 * One suggested server, filled into the form in Extensions → Advanced settings
 * — from a Discover card, or from a Connect button on a card the assistant
 * showed. The command is what somebody should read before it runs, so nothing
 * is added until they press Connect.
 */
function fillMcpPreset(preset) {
  if (!preset) return;
  openExtAdvanced({ form: true });
  $('mcp-name').value = preset.id;
  $('mcp-transport').value = preset.transport;
  $('mcp-transport').dispatchEvent(new Event('change'));
  if (preset.transport === 'http') {
    $('mcp-url').value = preset.url || '';
    $('mcp-headers').value = preset.needs?.header ? `${preset.needs.header}: ` : '';
  } else {
    $('mcp-command').value = [preset.command, ...(preset.args || [])].join(' ');
  }
  // Everything the entry knows that the form cannot show: an argument it
  // still needs, a token, or where it has to be running.
  const notes = [preset.argsHint, preset.needs?.why, preset.note].filter(Boolean);
  $('mcp-status').textContent = notes.length ? notes.join('  ') : t('mcp.presetReady', { name: preset.label });
  $('mcp-name').focus();
}

/**
 * Connect, pressed on a card the assistant showed (Claude's connector search,
 * owner 2026-11-01). A service opens its own form in Customize → Connectors —
 * the token box, or Google's sign-in — and a server fills the form in
 * Developer; the person finishes it there, as Claude's install links leave the
 * confirming to them. One paused in the + menu is switched back on instead.
 */
async function connectFromCard(kind, id, name) {
  const { entries = [] } = await api.connectorDirectory();
  const entry = entries.find((e) => e.kind === kind && e.id === id);
  if (kind === 'service' && entry?.connected && entry.paused) {
    const off = (state.boot.prefs.connectorsOff || []).filter((x) => x !== id);
    state.boot.prefs = await api.savePrefs({ connectorsOff: off });
    toast(t('consug.on', { name: name || id }));
    await refreshConnectorCards();
    return;
  }
  if (kind === 'mcp') {
    // A server added but paused is switched on where the servers are.
    if (entry?.connected) return openSettings('extensions');
    // The directory says `mcp:github`; the catalogue knows it as `github`.
    const preset = id.replace(/^mcp:/, '');
    const { servers = [] } = await api.mcpCatalogue(preset);
    openSettings('extensions');
    fillMcpPreset(servers.find((s) => s.id === preset));
    return;
  }
  openSettings('connectors');
  await customize.showConnector(id);
}

/** Every suggestion card on the page, told where its connectors stand now. */
async function refreshConnectorCards() {
  const rows = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.consug__row'));
  if (!rows.length) return;
  const { entries = [] } = await api.connectorDirectory().catch(() => ({ entries: [] }));
  for (const row of rows) {
    const entry = entries.find((e) => e.kind === row.dataset.connectorKind && e.id === row.dataset.connectorId);
    const button = /** @type {HTMLButtonElement | null} */ (row.querySelector('.consug__connect'));
    if (entry && button) paintConnectorButton(button, { ...entry, name: row.dataset.connectorName });
  }
}

/**
 * Discover — the suggested servers, as Claude's connector cards (owner,
 * 2026-11-01): each one's icon, its name with a mark saying who publishes it,
 * what it does, "by" its maker, and + — or ✓ once it is added.
 *
 * + fills the form in rather than connecting: the command is the thing
 * somebody should see before it runs on their machine, and a one-press
 * "install" would hide exactly the step worth reading.
 */
const BADGE = '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 2.5 12 4h2.5l.7 2.4L17 8l-.8 2.4.8 2.4-1.8 1.6-.7 2.4H12L10 18l-2-1.2H5.5l-.7-2.4L3 12.8l.8-2.4L3 8l1.8-1.6.7-2.4H8Z"/><path d="m7.2 10.2 1.9 1.9 3.8-4"/></svg>';
async function loadMcpCatalogue() {
  const host = $('mcp-catalogue');
  try {
    const { servers, total } = await api.mcpCatalogue();
    $('mcp-catalogue-count').textContent = String(total ?? servers.length);
    host.innerHTML = servers
      .map(
        (s) => `
        <div class="ccard ccard--ext cust-item" data-search="${escapeHtml(`${s.label} ${s.blurb} ${s.by || ''} ${(s.tags || []).join(' ')}`.toLowerCase())}">
          <span class="ccard__icon ccard__icon--logo">${
            s.site
              ? `<img src="/api/favicon/${encodeURIComponent(s.site)}" alt="" width="26" height="26" loading="lazy" decoding="async" data-mono="${escapeHtml(s.label.charAt(0).toUpperCase())}" />`
              : `<span class="crow__mono" aria-hidden="true">${escapeHtml(s.label.charAt(0).toUpperCase())}</span>`
          }</span>
          <div class="ccard__text">
            <p class="ccard__name">${escapeHtml(s.label)}${s.by ? ` <span class="ccard__badge" title="${escapeHtml(t('ext.publishedBy', { by: s.by }))}">${BADGE}</span>` : ''}</p>
            <p class="ccard__desc">${escapeHtml(s.blurb)}</p>
            ${s.by ? `<p class="ccard__by">${escapeHtml(t('ext.by', { by: s.by }))}</p>` : ''}
          </div>
          ${
            s.added
              ? `<span class="ccard__add is-added" title="${escapeHtml(t('ext.added'))}" aria-label="${escapeHtml(t('ext.addedName', { name: s.label }))}" role="img"><svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 10.5 3.5 3.5 7.5-8"/></svg></span>`
              : `<button class="ccard__add" type="button" data-mcp-preset="${escapeHtml(s.id)}" aria-label="${escapeHtml(t('settings.addThing', { name: s.label }))}" title="${escapeHtml(t('settings.addThing', { name: s.label }))}"><svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg></button>`
          }
        </div>`,
      )
      .join('');

    // A site with no icon shows its first letter, as everywhere else.
    for (const img of /** @type {NodeListOf<HTMLImageElement>} */ (host.querySelectorAll('img[data-mono]'))) {
      img.addEventListener('error', () => img.replaceWith(Object.assign(document.createElement('span'), { className: 'crow__mono', textContent: img.dataset.mono })), { once: true });
    }
    for (const btn of /** @type {NodeListOf<HTMLElement>} */ (host.querySelectorAll('[data-mcp-preset]'))) {
      btn.addEventListener('click', () => fillMcpPreset(servers.find((s) => s.id === btn.dataset.mcpPreset)));
    }
  } catch {
    // A suggestions list that will not load is not worth an error: the form under
    // it works perfectly well without it.
    host.innerHTML = '';
  }
}
/**
 * Say where a stdio server runs on this deployment.
 *
 * On Vercel it is the account's own cloud computer, not "this computer" — the
 * old words described the server's machine, and "Máy chủ MCP stdio không chạy
 * được trên bản triển khai này" was what anybody who believed them got. The
 * strings swap their keys, so a language change keeps the right ones.
 */
function describeStdioPlace() {
  const cloud = state.boot?.runtime?.mcpStdio === 'cloud';
  const option = /** @type {HTMLElement | null} */ (document.querySelector('#mcp-transport option[value="stdio"]'));
  const hint = $('mcp-command-hint');
  for (const [node, key] of [[option, cloud ? 'mcp.transport.cloud' : 'mcp.transport.stdio'], [hint, cloud ? 'mcp.command.cloudHint' : 'mcp.command.hint']]) {
    if (!node) continue;
    node.dataset.i18n = key;
    node.textContent = t(key);
  }
}

async function loadMcp() {
  describeStdioPlace();
  try {
    renderMcp(await api.mcpServers());
  } catch (err) {
    $('mcp-list').innerHTML = `<p class="hint">${escapeHtml(err.message)}</p>`;
  }
}

// Discover — Claude's "Browse extensions": the suggested servers as cards (customize.js switches the view).
$('extensions-browse').addEventListener('click', () => {
  if (!$('mcp-catalogue').childElementCount) loadMcpCatalogue();
});

/* ── Extensions → Advanced settings (owner, 2026-11-01, after Claude's) ── */

/** The Developer form, in whichever of its two homes is on screen. */
function placeMcpForm(where) {
  const host = where === 'extadvanced' ? $('ext-form-host') : $('mcp-form-home');
  const form = $('mcp-form');
  if (form.parentElement !== host) host.append(form);
}

/** Advanced settings, with the form to add a server by hand open when asked. */
function openExtAdvanced({ form = false } = {}) {
  selectTab('extadvanced');
  $('ext-form-host').hidden = !form;
  if (form) $('mcp-name').focus();
}

/** Where servers that are programs run here, and the Node and Python there — read, never guessed. */
async function loadExtEnvironment(check = false) {
  try {
    const { place, tools } = await api.mcpEnvironment({ check });
    const key = place === 'local' ? 'Local' : place === 'cloud' ? 'Cloud' : 'Nowhere';
    $('ext-runs').textContent = t(`ext.runs${key}`);
    $('ext-runs-hint').textContent = t(`ext.runs${key}Hint`);
    const missing = place === 'cloud' && !tools ? t('ext.notChecked') : t('ext.notFound');
    $('ext-node').textContent = tools?.node || missing;
    $('ext-python').textContent = tools?.python || missing;
    $('ext-check-row').hidden = place !== 'cloud';
    $('ext-checked').textContent = tools?.checkedAt ? t('ext.checkedAt', { when: new Date(tools.checkedAt).toLocaleString(currentLanguage()) }) : '';
  } catch (err) {
    $('ext-checked').textContent = err.message;
  }
}

$('ext-check').addEventListener('click', async () => {
  const button = /** @type {HTMLButtonElement} */ ($('ext-check'));
  button.disabled = true;
  $('ext-checked').textContent = t('ext.checking');
  await loadExtEnvironment(true);
  button.disabled = false;
});

// The empty list's "Add server by hand": Advanced settings, the form open (owner, 2026-11-01).
$('panel-extensions').addEventListener('click', (event) => {
  if (/** @type {HTMLElement} */ (event.target).closest('[data-ext-hand]')) openExtAdvanced({ form: true });
});

$('ext-add-hand').addEventListener('click', () => {
  $('ext-form-host').hidden = false;
  $('ext-form-host').scrollIntoView({ block: 'nearest' });
  $('mcp-name').focus();
});

/**
 * Install from a config file: shown first, then each server added as though
 * typed in, one at a time, and said which took.
 *
 * Shown first (SEC-064): adding a server starts it, so a config copied from a
 * web page with `sh -c "curl … | sh"` in it ran the moment the file was chosen
 * — on the cloud computer, or for an administrator with local servers on this
 * server itself. Each command and address is read out, and the names (never
 * the values) of what it is given, before anything runs.
 */
let pendingConfig = null;
$('ext-config-file').addEventListener('change', async (event) => {
  const input = /** @type {HTMLInputElement} */ (event.target);
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const status = $('ext-status');
  let servers = [];
  try {
    servers = serversInConfig(JSON.parse(await file.text()));
  } catch {
    status.textContent = t('ext.configUnreadable');
    return;
  }
  if (!servers.length) {
    status.textContent = t('ext.configEmpty');
    return;
  }
  pendingConfig = servers;
  const review = document.createElement('div');
  review.className = 'ext-review';
  const lead = document.createElement('p');
  lead.textContent = t('ext.configReview', { n: String(servers.length) });
  const list = document.createElement('ul');
  for (const server of servers) {
    const row = document.createElement('li');
    const name = document.createElement('strong');
    name.textContent = server.name;
    const what = document.createElement('code');
    what.textContent = server.transport === 'http' ? server.url : [server.command, ...(server.args || [])].join(' ');
    row.append(name, ' ', what);
    const given = Object.keys(server.env || server.headers || {});
    if (given.length) row.append(` — ${t('ext.configGiven', { names: given.join(', ') })}`);
    list.append(row);
  }
  const go = document.createElement('button');
  go.type = 'button';
  go.className = 'btn btn--primary';
  go.dataset.extConfigGo = '';
  go.textContent = t('ext.configInstall');
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn btn--ghost';
  cancel.dataset.extConfigCancel = '';
  cancel.textContent = t('action.cancel');
  review.append(lead, list, go, ' ', cancel);
  status.replaceChildren(review);
  go.focus();
});

$('ext-status').addEventListener('click', async (event) => {
  const target = /** @type {HTMLElement} */ (event.target);
  const status = $('ext-status');
  if (target.closest('[data-ext-config-cancel]')) {
    pendingConfig = null;
    status.textContent = '';
    return;
  }
  if (!target.closest('[data-ext-config-go]') || !pendingConfig) return;
  const servers = pendingConfig;
  pendingConfig = null;
  const added = [];
  const failed = [];
  for (const server of servers) {
    status.textContent = t('ext.installing', { name: server.name });
    try {
      await api.addMcpServer(server);
      added.push(server.name);
    } catch (err) {
      failed.push(`${server.name}: ${err.message}`);
    }
  }
  status.textContent = [added.length ? t('ext.installed', { names: added.join(', ') }) : '', ...failed].filter(Boolean).join(' · ');
  loadMcp();
});

/** Export: the servers as a config file other apps read — never a header or environment value, which hold secrets. */
$('ext-export').addEventListener('click', async () => {
  try {
    const { servers = [] } = await api.mcpServers();
    const mcpServers = Object.fromEntries(servers.map((s) => [s.name, s.transport === 'http' ? { url: s.url } : { command: s.command, args: s.args || [] }]));
    const blob = new Blob([JSON.stringify({ mcpServers }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'ephapse-mcp-servers.json';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    $('ext-status').textContent = t(servers.some((s) => s.hasHeaders || s.hasEnv) ? 'ext.exportedNoSecrets' : 'ext.exported', { n: servers.length });
  } catch (err) {
    toast(err.message, 'error');
  }
});

/** + Add in Extensions: a server by hand, a config file, or Advanced settings. */
$('extensions-add').addEventListener('click', (event) => {
  openPopoverMenu(/** @type {HTMLElement} */ (event.currentTarget), [
    { label: t('ext.addByHand'), run: () => openExtAdvanced({ form: true }) },
    { label: t('ext.installConfig'), run: () => $('ext-config-file').click() },
    { label: t('ext.advanced'), run: () => openExtAdvanced() },
  ]);
});

$('mcp-transport').addEventListener('change', (event) => {
  const http = event.target.value === 'http';
  $('mcp-stdio-field').hidden = http;
  $('mcp-http-field').hidden = !http;
});

$('mcp-add').addEventListener('click', async () => {
  const status = $('mcp-status');
  const name = $('mcp-name').value.trim();
  if (!name) {
    status.textContent = t('mcp.needName');
    return;
  }

  const transport = $('mcp-transport').value === 'http' ? 'http' : 'stdio';
  const body = { name, transport };
  if (transport === 'stdio') {
    const { command, args } = splitCommand($('mcp-command').value);
    if (!command) {
      status.textContent = t('mcp.needCommand');
      return;
    }
    Object.assign(body, { command, args });
  } else {
    body.url = $('mcp-url').value.trim();
    body.headers = parseHeaders($('mcp-headers').value);
  }

  const button = $('mcp-add');
  button.disabled = true;
  // Starting a server can mean npx fetching a package, which is not instant —
  // and on the cloud computer, the first time, a machine starting as well.
  status.textContent = t(transport === 'stdio' && state.boot?.runtime?.mcpStdio === 'cloud' ? 'mcp.tryingCloud' : 'mcp.trying');
  try {
    const { found } = await api.addMcpServer(body);
    status.textContent = t(found?.shared ? 'mcp.addedShared' : 'mcp.added', { n: found?.tools?.length || 0 });
    $('mcp-name').value = '';
    $('mcp-command').value = '';
    $('mcp-url').value = '';
    $('mcp-headers').value = '';
    await loadMcp();
  } catch (err) {
    status.textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

$('open-onboarding').addEventListener('click', () => {
  $('settings').close();
  onboarding.open();
});
$('policy-chip').addEventListener('click', () => {
  if (guestStop()) return;
  const current = state.boot.prefs.toolPolicy;
  openMenu(
    $('policy-menu'),
    $('policy-chip'),
    [
      { static: true, label: t('policy.menuTitle') },
      ...POLICIES.map((policy) => ({
        label: POLICY_LABEL(policy),
        hint: POLICY_HINT(policy),
        icon: POLICY_ICON[policy],
        active: policy === current,
        async run() {
          if (policy === current) return;
          state.boot.prefs = await api.savePrefs({ toolPolicy: policy });
          renderPolicy();
          toast(`${POLICY_LABEL(policy)}.`);
        },
      })),
      { node: effortRow() },
    ],
  );
});

/**
 * One saver for the dial however many times its menu is opened: a new one each time
 * could send two saves at once, and they could cross on the way.
 */
let effortStored = null;
let effortRepaint = () => {};
const effortSaver = latestOnly((value) => api.savePrefs({ effort: value }), {
  landed: (_prefs, value) => {
    effortStored = value;
  },
  saved: (prefs, value) => {
    state.boot.prefs = { ...prefs, effort: value };
    effortRepaint();
    toast(t('effort.set', { level: effortLabel(value) }));
  },
  failed: (err) => {
    state.boot.prefs = { ...state.boot.prefs, effort: effortStored };
    effortRepaint();
    toast(err.message, 'error');
  },
});

/**
 * The effort dial, at the foot of the mode menu.
 *
 * Five steps, drawn as five dots rather than a row of words: it is a scale, and
 * a scale should look like one. Changing it saves immediately and leaves the
 * menu open — you are usually adjusting it against the mode you just picked,
 * and a menu that vanished after each nudge would make that a chore.
 */
function effortRow() {
  const row = document.createElement('div');
  row.className = 'menu__foot menu__foot--effort';

  const top = document.createElement('div');
  top.className = 'menu__foot-top';
  const name = document.createElement('span');
  name.className = 'menu__foot-name';
  name.id = 'effort-name';
  const dots = document.createElement('div');
  dots.className = 'effort-dots';
  // A radio group, so a screen reader announces "3 of 5" and the arrow keys
  // move the choice — one tab stop for the whole dial, not five.
  dots.setAttribute('role', 'radiogroup');
  dots.setAttribute('aria-labelledby', 'effort-name');

  /**
   * What the chosen rung does, in one line. A dial with no words beside it is
   * a guess: nobody could tell "Very high" from "Max" except by the bill.
   */
  const hint = document.createElement('p');
  hint.className = 'menu__foot-hint';
  hint.setAttribute('aria-live', 'polite');

  const paint = () => {
    const current = EFFORT_IDS.includes(state.boot.prefs.effort) ? state.boot.prefs.effort : 'high';
    const index = EFFORT_IDS.indexOf(current);
    name.textContent = t('effort.named', { level: effortLabel(current) });
    for (const [i, dot] of [.../** @type {HTMLCollectionOf<HTMLElement>} */ (dots.children)].entries()) {
      dot.classList.toggle('is-on', i === index);
      dot.classList.toggle('is-under', i < index);
      dot.setAttribute('aria-checked', String(i === index));
      dot.tabIndex = i === index ? 0 : -1;
    }
    // Said plainly when the model cannot use it, rather than implying the
    // dial reaches it. It still sets how deep a web search goes.
    hint.textContent =
      t(`effort.hint.${current}`) + (state.modelReasons === false ? ` ${t('effort.noReasoning')}` : '');
  };

  /*
   * The dial moves on the press, and only the last of a run of presses is saved
   * (owner, 2026-11-06): it used to wait for each answer, so three quick presses
   * walked through all three, one after another, long after the hand had moved on.
   */
  if (!effortSaver.busy()) effortStored = state.boot.prefs.effort;
  effortRepaint = paint;
  const choose = (value, focus = false) => {
    if (state.boot.prefs.effort === value) return;
    state.boot.prefs = { ...state.boot.prefs, effort: value };
    paint();
    if (focus) /** @type {HTMLElement | undefined} */ (dots.children[EFFORT_IDS.indexOf(value)])?.focus();
    void effortSaver.push(value);
  };

  for (const [value, label] of efforts()) {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'effort-dot';
    dot.setAttribute('role', 'radio');
    dot.setAttribute('aria-label', label);
    dot.title = label;
    dot.addEventListener('click', (event) => {
      event.stopPropagation();
      choose(value);
    });
    dots.append(dot);
  }

  dots.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    const jump = { Home: 0, End: EFFORT_IDS.length - 1 }[event.key];
    if (step === undefined && jump === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const at = Math.max(0, EFFORT_IDS.indexOf(state.boot.prefs.effort));
    const next = jump ?? Math.max(0, Math.min(EFFORT_IDS.length - 1, at + step));
    choose(efforts()[next][0], true);
  });

  top.append(name, dots);
  row.append(top, hint);
  paint();
  return row;
}

/** Falls back to High, which is what an account with no answer stored gets. */
const effortLabel = (value) => (efforts().find(([v]) => v === value) || efforts()[2])[1];

/**
 * The chip opens the picker, and only the picker.
 *
 * There were two listeners on this element. This one opened Settings on the
 * Models tab; the one beside `createModelBrowser` opens the model browser for
 * the conversation. Both fired, so pressing the chip stacked the browser on top
 * of a Settings sheet — and Settings → Models shows the **account default**,
 * which is a different value from the conversation's own model.
 *
 * That is the reported bug, in one press: two different model names on screen at
 * once, one of them labelled "Default model". Picking from the browser set the
 * conversation, the sheet behind it went on showing the default, and the two
 * looked like they disagreed because they were answering different questions.
 *
 * Settings → Models is still reachable from the sidebar, where the account-wide
 * settings belong.
 */

/** Every settings tab, typed as what it is: a button, not a bare Element. */
const settingsTabs = () =>
  /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('.tab'));

/**
 * The sections before Settings became Claude's list (2026-10-31), and where
 * each one's contents went — so a link or a habit that names the old one still
 * lands somewhere sensible.
 */
const SETTINGS_MOVED = { languages: 'general', behaviour: 'capabilities', mcp: 'extensions' };

/** A page inside a section — Privacy's Manage lists — keeps its section lit in the list. */
const SECTION_OF = { data: 'privacy', cloak: 'privacy', extadvanced: 'extensions', skillupload: 'skills', connector: 'connectors' };

function selectTab(asked) {
  const name = SETTINGS_MOVED[asked] || asked;
  // A link or a remembered tab that this account does not have lands on the first page instead of an empty one.
  if (name === 'billing' && $('tab-billing').hidden) return selectTab('providers');
  const lit = SECTION_OF[name] || name;
  for (const tab of settingsTabs()) {
    const active = tab.dataset.tab === lit;
    tab.classList.toggle('is-active', active);
    /**
     * The state a screen reader reads, alongside the class the eye reads.
     *
     * These carried `role="tab"` and nothing else — no aria-selected, so ten
     * tabs were announced and none of them said which one you were on. The
     * roving tabindex is the other half: only the selected tab is in the tab
     * order, so Tab moves past the whole list rather than through every stop,
     * which is what the arrow keys below are for.
     */
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    if (active) {
      // Across a phone the list scrolls sideways; down the left of a wide sheet it scrolls down.
      const list = tab.closest('.settings__tabs');
      if (list && getComputedStyle(list).flexDirection === 'row') revealInStrip(tab);
      else if (list && list.scrollHeight > list.clientHeight + 1) {
        const top = tab.offsetTop - list.offsetTop;
        if (top < list.scrollTop || top + tab.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = Math.max(0, top - list.clientHeight / 2);
      }
    }
  }
  for (const panel of document.querySelectorAll('#settings .panel')) {
    panel.classList.toggle('is-active', panel.dataset.panel === name);
  }
  $('settings').querySelector('.settings__body').scrollTop = 0;
  // Read when looked at, not every time Settings opens: each is a request, and
  // the notes and the security record are the lists most likely to have
  // changed since the last look.
  if (name === 'memory') privacy.loadMemory();
  // What is shared now, beside each Manage.
  if (name === 'privacy') yourData.paintCounts();
  // A request, and the same words for everybody until a release changes them.
  if (name === 'cloak') cloakPage.load();
  if (name === 'account') {
    privacy.loadActivity();
    loadSessionTable();
  }
  // The providers are asked what is left only when somebody looks (2026-10-31).
  if (name === 'usage') usagePanel.load();
  if (name === 'billing') billingPanel.load();
  else billingPanel.leave();
  // A scene on a tile costs a moment to paint, so only while that page is open.
  if (name === 'theme') themesPanel.load();
  else themesPanel.leave();
  if (name === 'ranking') rankingPanel.load();
  else rankingPanel.leave();
  // Reaching an MCP server takes a moment, so it is asked when looked at.
  if (name === 'extensions') {
    loadMcp();
    if (!$('mcp-catalogue').childElementCount) loadMcpCatalogue();
  }
  // The hand-made server's form lives in Developer and is borrowed by Advanced settings.
  if (name === 'developer' || name === 'extadvanced') placeMcpForm(name);
  if (name === 'developer') describeStdioPlace();
  if (name === 'extadvanced') {
    describeStdioPlace();
    loadExtEnvironment();
  }
  if (name === 'skills') customize.loadSkills().catch((err) => toast(err.message, 'error'));
  if (name === 'connectors') customize.loadConnectors().catch((err) => toast(err.message, 'error'));
  if (name === 'plugins') customize.paintPlugins();
  if (name === 'system') paintSystem();
  if (name === 'admin') {
    loadAdmin();
    themesPanel.loadAdmin();
  }
  if (name === 'feedback') loadAdminFeedback();
}

/**
 * Up and down move through the list — left and right too, where it runs across
 * a phone — and Home and End jump to its ends, skipping what is hidden.
 *
 * This is the half of the tab pattern that cannot be expressed in markup, and
 * without it `role="tablist"` promises a keyboard behaviour that is not there.
 */
function moveTab(from, step) {
  const tabs = /** @type {HTMLButtonElement[]} */ ([...document.querySelectorAll('#settings .sheet__tabs .tab')]).filter((tab) => !tab.hidden);
  if (!tabs.length) return;
  const at = tabs.indexOf(from);
  const next =
    step === 'home' ? tabs[0]
    : step === 'end' ? tabs[tabs.length - 1]
    : tabs[(at + step + tabs.length) % tabs.length];
  if (!next) return;
  selectTab(next.dataset.tab);
  next.focus();
}

for (const tab of settingsTabs()) {
  tab.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
    const step =
      event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1
      : event.key === 'Home' ? 'home'
      : event.key === 'End' ? 'end'
      : null;
    if (step === null) return;
    event.preventDefault();
    moveTab(tab, step);
  });

  tab.addEventListener('click', () => selectTab(tab.dataset.tab));
}

/**
 * The search at the top of the list, as in Claude: it narrows the list to the
 * sections whose name — or anything written in them — matches, and Enter opens
 * the first. A group with nothing left in it goes too.
 */
$('settings-search').addEventListener('input', () => {
  const query = /** @type {HTMLInputElement} */ ($('settings-search')).value.trim().toLocaleLowerCase();
  let shown = 0;
  for (const tab of settingsTabs()) {
    if (tab.hidden) continue;
    const panel = $(`panel-${tab.dataset.tab}`);
    const match = !query || `${tab.textContent} ${panel?.textContent || ''}`.toLocaleLowerCase().includes(query);
    tab.classList.toggle('is-filtered', !match);
    if (match) shown += 1;
  }
  for (const label of /** @type {NodeListOf<HTMLElement>} */ ($('settings').querySelectorAll('.settings__group'))) {
    const any = [...settingsTabs()].some((tab) => tab.dataset.group === label.dataset.group && !tab.hidden && !tab.classList.contains('is-filtered'));
    label.classList.toggle('is-filtered', !any);
  }
  $('settings-none').hidden = shown > 0;
});
$('settings-search').addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  const first = [...settingsTabs()].find((tab) => !tab.hidden && !tab.classList.contains('is-filtered'));
  if (first) {
    selectTab(first.dataset.tab);
    first.focus();
  }
});

// From a reply's shield to the page that explains it.
document.addEventListener('click', (event) => {
  const asked = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (event.target).closest?.('[data-open-settings]'));
  if (asked) openSettings(asked.dataset.openSettings);
});

// A link inside one section to another ("Skills have moved to Customize").
$('settings').addEventListener('click', (event) => {
  const go = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (event.target).closest('[data-goto]'));
  if (go) selectTab(go.dataset.goto);
});

function fillSettings() {
  const { prefs, providers, providerMeta } = state.boot;

  /**
   * Say whose key is paying.
   *
   * This used to branch on `status.fromEnv`, a field the server has never
   * returned — so the whole "from environment" path was dead and somebody
   * quietly spending the deployment's shared key saw exactly the same green
   * badge as somebody paying their own bill. `shared` is the real field.
   */
  /**
   * The keys, and their spares.
   *
   * A provider holds a list rather than a key: they are tried in order, and the
   * first one that is not refused answers. That is the difference between a key
   * running out at eleven costing a moment and costing the rest of the day —
   * so the list is shown as a list, with the order it will actually be used in.
   *
   * The key itself is never here. The last four characters and the date are
   * enough to tell one from another, which is the only thing this screen has to
   * help you do.
   */
  const keyRow = (provider, entry, spare) => {
    // What the provider said when the key was checked (keyIntake.js): has its account paid for credit?
    const plan =
      entry.paid === true
        ? `<span class="keyrow__plan is-paid">${escapeHtml(t('keys.planPaid'))}</span>`
        : entry.paid === false
          ? `<span class="keyrow__plan">${escapeHtml(t('keys.planFree'))}</span>`
          : '';
    return `
    <div class="keyrow" role="listitem">
      <span class="keyrow__no" aria-hidden="true">${entry.position}</span>
      <span class="keyrow__hint">${escapeHtml(entry.hint || t('keys.saved'))}</span>
      ${plan}
      ${entry.position === 1 && spare ? `<span class="keyrow__badge">${escapeHtml(t('devices.inUse'))}</span>` : ''}
      <span class="keyrow__when">${entry.addedAt ? escapeHtml(addedAgo(entry.addedAt)) : ''}</span>
      <button class="keyrow__drop" data-drop-key="${escapeHtml(provider)}" data-position="${entry.position}"
              type="button" title="${escapeHtml(t('keys.removeAria', { position: entry.position }))}" aria-label="${escapeHtml(t('keys.removeAria', { position: entry.position }))}">${svg('<path d="M5 5l10 10M15 5 5 15"/>', 14)}</button>
    </div>`;
  };

  /**
   * The model suggested for this account's keys (recommend.js, owner 2026-11-02):
   * the administrators' free one, or their paid one when a key has paid for
   * credit. Used already when the account never chose; one press away when it did.
   */
  const suggestion = state.boot.suggestion;
  const suggest = suggestion
    ? `<div class="psuggest" role="status">
        <span class="psuggest__icon" aria-hidden="true">${svg('<path d="M10 2.5l1.9 4.6 4.9.4-3.7 3.2 1.1 4.8L10 13l-4.2 2.5 1.1-4.8L3.2 7.5l4.9-.4Z"/>', 18)}</span>
        <div class="psuggest__text">
          <p class="psuggest__title">${escapeHtml(t('suggest.title', { model: suggestion.id === 'auto' ? t('models.autoName') : suggestion.label }))}</p>
          <p class="psuggest__why">${escapeHtml(t(suggestion.kind === 'paid' ? 'suggest.whyPaid' : 'suggest.whyFree'))}</p>
        </div>
        ${
          suggestion.inUse && state.model === suggestion.id
            ? `<span class="psuggest__used">${svg('<path d="m5 10.5 3 3 7-7"/>', 15)}${escapeHtml(t('suggest.inUse'))}</span>`
            : `<button class="btn btn--small btn--primary" type="button" id="use-suggestion">${escapeHtml(t('suggest.use'))}</button>`
        }
      </div>`
    : '';

  $('provider-list').innerHTML =
    suggest +
    Object.entries(providerMeta)
      .map(([key, meta]) => {
        const status = providers[key] || {};
        const keys = status.keys || [];
        const standing = status.own ? 'on' : status.shared ? 'shared' : 'off';
        const label = status.own ? (keys.length > 1 ? t('keys.count', { n: keys.length }) : t('keys.yours')) : status.shared ? t('keys.shared') : t('keys.notSet');
        // The table's providers by their facts (provider-facts.js), the first-party ones here.
        const site = FACT_OF.get(key)?.site || { google: 'gemini.google.com', anthropic: 'anthropic.com', openai: 'openai.com' }[key] || '';
        // A Google key of their own: with billing on, its project pays for grounding past Google's monthly allowance (Task 2c).
        const own = FACT_OF.get(key)?.note ?? (status.own && key === 'google' ? 'keys.googleBills' : null);
        const note = own ? t(own) : keys.length > 1 ? t('keys.triedInOrder') : keys.length ? t('keys.addFallback') : '';
        // A provider with a key guide has a docs page of the same steps (public/docs/keys/), in the reader's language.
        const howTo = Object.hasOwn(GUIDES, key)
          ? ` · <a href="/docs/keys/${escapeHtml(key)}.html${currentLanguage() === 'en' ? '#en' : ''}" target="_blank" rel="noopener" aria-label="${escapeHtml(t('keys.howAria', { provider: meta.label }))}">${escapeHtml(t('keys.how'))}</a>`
          : '';
        return `
        <section class="pcard pcard--${standing}" id="pcard-${escapeHtml(key)}" aria-labelledby="pcard-${escapeHtml(key)}-name">
          <header class="pcard__head">
            <span class="pcard__logo">${site ? `<img src="/api/favicon/${escapeHtml(site)}" alt="" width="22" height="22" loading="lazy" />` : ''}</span>
            <div class="pcard__title">
              <h4 id="pcard-${escapeHtml(key)}-name">${escapeHtml(meta.label)}</h4>
              <p>${escapeHtml(t(`providers.about.${key}`))}</p>
            </div>
            <span class="pcard__status is-${standing}"><span class="pcard__dot" aria-hidden="true"></span>${escapeHtml(label)}</span>
          </header>
          ${status.shared ? `<p class="pcard__note">${t('keys.sharedFallback', { envVar: `<code>${escapeHtml(status.envVar || '')}</code>` })}</p>` : ''}
          ${keys.length ? `<div class="keylist" role="list" aria-label="${escapeHtml(t('keys.listAria', { provider: meta.label }))}">${keys.map((entry) => keyRow(key, entry, keys.length > 1)).join('')}</div>` : ''}
          <form class="pcard__add" data-save-form="${escapeHtml(key)}">
            <input class="pcard__input" type="password" placeholder="${escapeHtml(hintText(meta.keyHint))}" data-key="${escapeHtml(key)}" autocomplete="off" spellcheck="false" aria-label="${escapeHtml(t('keys.pasteFor', { provider: meta.label }))}" />
            <button class="btn btn--primary pcard__save" data-save-key="${escapeHtml(key)}" type="submit">${escapeHtml(keys.length ? t('keys.add') : t('action.save'))}</button>
          </form>
          <p class="pcard__foot">
            <a href="${escapeHtml(meta.console)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('keys.getOne'))}</a>${howTo}${note ? ` · ${escapeHtml(note)}` : ''}
          </p>
        </section>`;
      })
      .join('');

  for (const img of /** @type {NodeListOf<HTMLImageElement>} */ ($('provider-list').querySelectorAll('.pcard__logo img'))) {
    img.addEventListener('error', () => img.remove(), { once: true });
  }

  $('use-suggestion')?.addEventListener('click', async () => {
    try {
      // The press applies the model this card names: worked out with what it was drawn from (fix round 2),
      // and only if it is still that model (fix round 3).
      const { prefs: saved, suggestion: used } = await api.useSuggestion(suggestion?.follow ?? null, suggestion?.id ?? null);
      state.boot.prefs = saved;
      state.boot.suggestion = { ...used, inUse: true };
      state.model = saved.defaultModel;
      renderTopbar();
      refreshModelFacts();
      toast(t('suggest.switched', { model: used.id === 'auto' ? t('models.autoName') : used.label }));
      fillSettings();
    } catch (err) {
      // The suggestion changed after this card was drawn (a pick, or a key's credit): nothing was switched,
      // and the card is drawn again with the one now, which its next press applies.
      if (err.status === 409 && err.suggestion) {
        state.boot.suggestion = err.suggestion;
        fillSettings();
        toast(err.message);
        return;
      }
      toast(err.message, 'error');
    }
  });

  /**
   * A key pasted, taken where it belongs (server keyIntake.js): checked with
   * its provider, saved under the provider it is really for — or connected as
   * the connector it is — and the model suggested for the account's keys now.
   */
  for (const form of /** @type {NodeListOf<HTMLFormElement>} */ (document.querySelectorAll('[data-save-form]'))) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const provider = form.dataset.saveForm;
      const input = /** @type {HTMLInputElement} */ (form.querySelector('[data-key]'));
      const button = /** @type {HTMLButtonElement} */ (form.querySelector('[data-save-key]'));
      const value = input.value.trim();
      if (!value) {
        input.focus();
        return toast(t('keys.pasteFirst'), 'error');
      }
      button.disabled = true;
      try {
        const result = await takeKey(provider, value);
        input.value = '';
        // The guide's first step says whether a key exists. It may be open behind
        // this sheet, and telling somebody to paste a key they have just pasted
        // would be the guide arguing with them.
        onboarding.refresh();
        const saved = result.saved;
        const nameOf = (id) => state.boot.providerMeta?.[id]?.label || id;
        const note = uncheckedNote(saved, nameOf(saved.id));
        if (saved.kind === 'service') toast(t('keys.wasConnector', { service: CONNECTOR_BY_ID.get(saved.id)?.name || saved.id }), 'ok', { ms: 9000 });
        else if (saved.moved) toast([t('keys.movedTo', { from: nameOf(saved.from), to: nameOf(saved.id) }), note].filter(Boolean).join(' '), 'ok', { ms: 9000 });
        else if (note) toast(`${t('keys.savedFor', { provider: nameOf(saved.id) })} ${note}`, 'info', { ms: 12000 });
        else toast(t('keys.savedFor', { provider: nameOf(saved.id) }));
        fillSettings();
        if (saved.kind === 'provider') {
          const card = document.getElementById(`pcard-${saved.id}`);
          card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          if (saved.moved) card?.classList.add('is-flash');
        }
      } catch (err) {
        button.disabled = false;
        toast(err.message, 'error');
      }
    });
  }

  for (const btn of document.querySelectorAll('[data-drop-key]')) {
    btn.addEventListener('click', async () => {
      const provider = btn.dataset.dropKey;
      try {
        state.boot.providers = await api.removeKey(provider, Number(btn.dataset.position));
        toast(t('keys.removedFrom', { provider: providerMeta[provider].label }));
        fillSettings();
        usageAlert.refresh({ soon: true });
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  // The model is not filled in here either: it lives on the header chip, for
  // the same reason mode and effort live on the composer chip.
  //
  // Mode and effort are not here: they live on the composer chip, which saves
  // them on the spot. Nothing to fill in, and nothing to fall out of step.
  $('max-steps').value = prefs.maxSteps;
  $('auto-compact').value = prefs.autoCompact === false ? 'off' : 'on';
  $('auto-preview').value = prefs.autoPreview === false ? 'off' : 'on';
  /** @type {HTMLSelectElement} */ ($('tool-loading')).value = prefs.toolLoading === 'all' ? 'all' : 'auto';
  /** @type {HTMLInputElement} */ ($('connector-search')).checked = prefs.connectorSearch !== false;
  /** @type {HTMLInputElement} */ ($('quality-gate')).checked = prefs.qualityGate !== false;
  /** @type {HTMLInputElement} */ ($('figure-check')).checked = prefs.figureCheck === true;
  /** @type {HTMLInputElement} */ ($('event-mail')).checked = prefs.eventMail !== false;
  $('system-prompt').value = prefs.systemPrompt || '';
  // Per-browser, not per-account — so it is read back from storage, not prefs.
  paintThemeChoice(storedTheme());
  paintPluginSwitches();

  /**
   * Language is per-account, unlike the theme.
   *
   * The theme belongs to the screen you are looking at; the language belongs to
   * the person. Somebody who reads Vietnamese reads it on their phone too, and
   * having to set it again on every device would be the wrong half of the
   * distinction.
   */
  const languages = $('language');
  if (!languages.children.length) {
    // Each language named in itself, so somebody who cannot read the current
    // interface can still find their own.
    languages.innerHTML = LANGUAGES.map(
      ({ id, label, english }) =>
        `<label class="lang-choice__item" lang="${id}">` +
        `<input type="radio" name="language" value="${id}" />` +
        `<span class="lang-choice__native">${escapeHtml(label)}</span>` +
        `<span class="lang-choice__english" lang="en">${escapeHtml(english)}</span>` +
        `</label>`,
    ).join('');
  }
  for (const radio of /** @type {NodeListOf<HTMLInputElement>} */ (languages.querySelectorAll('input'))) {
    radio.checked = radio.value === currentLanguage();
  }

  const me = state.boot.user;
  // The account at the foot of the sidebar, kept in step with a renamed one.
  paintAccount($('account-button'), me);
  // Who this is, as Claude's Profile opens: the letter, the email, the role.
  $('account-card').innerHTML = `
    <div class="srow">
      <div class="srow__text">
        <span class="srow__label">${escapeHtml(me.email)}</span>
        <p class="srow__desc">${escapeHtml(me.role === 'admin' ? t('role.admin') : t('role.member'))}</p>
      </div>
      <div class="srow__control"><span class="settings__avatar" aria-hidden="true">${escapeHtml((me.username || me.name || me.email || '?').charAt(0).toUpperCase())}</span></div>
    </div>`;
  $('account-name').value = me.name || '';
  /** @type {HTMLInputElement} */ ($('account-username')).value = me.username || '';
  renderTwoFactor();
  privacy.fillMemory();

  // Administration is there for the people who run the deployment, and only them;
  // each part for those given it (server/adminRoles.js, which checks it again).
  const perms = new Set(me.permissions || []);
  const admin = me.role === 'admin' && perms.size > 0;
  for (const node of /** @type {NodeListOf<HTMLElement>} */ ($('settings').querySelectorAll('[data-group="admin"]'))) node.hidden = !admin;
  $('tab-admin').hidden = !admin || !([...perms].some((p) => p !== 'feedback') || me.isOwner);
  $('tab-feedback').hidden = !admin || !perms.has('feedback');
  // Billing is the server's call (preview: administrators); a member never sees the tab and the page never asks.
  $('tab-billing').hidden = !billingVisible();
  for (const node of /** @type {NodeListOf<HTMLElement>} */ ($('panel-admin').querySelectorAll('[data-needs]'))) {
    const needs = /** @type {string} */ (node.dataset.needs).split(' ');
    node.hidden = !needs.some((need) => (need === 'owner' ? me.isOwner : perms.has(need)));
  }
}

/* ── skills, connectors ──────────────────────────────────────── */

/**
 * How long ago a key was added, in the interface's language.
 *
 * It was a schedule's countdown ("in 5 min", "overdue"), left behind when the
 * schedules moved, so a key added a minute ago said "overdue" — in English, on
 * a Vietnamese screen (found recording the guide, 2026-10-20). A server clock a
 * moment ahead of this one is "just now", not the future.
 */
const addedAgo = (iso) => {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const seconds = Math.round((Date.now() - then) / 1000);
  if (seconds < 60) return t('time.justNow');
  if (seconds < 3600) return t('time.minShort', { n: Math.round(seconds / 60) });
  if (seconds < 86400) return t('time.hoursShort', { n: Math.round(seconds / 3600) });
  return new Date(then).toLocaleDateString(currentLanguage(), { day: 'numeric', month: 'short', year: 'numeric' });
};

/* Settings → Customize: Skills, Connectors, Plugins (customize.js). */

/**
 * A preference saved from a switch or a menu (CODE-068): applied here at once,
 * so the next switch pressed builds on it, and sent in order. Each list was
 * rebuilt from the copy the server last answered with, so pausing Gmail and
 * then Slack within one round trip sent [slack] second, and the server ended
 * with Gmail on while the menu showed it off. Only the last answer in flight
 * is taken as the server's word; earlier ones would undo what came after.
 *
 * @param {Record<string, any>} patch
 */
let prefsSaving = Promise.resolve();
let prefsInFlight = 0;
async function savePrefsInOrder(patch) {
  const before = Object.fromEntries(Object.keys(patch).map((key) => [key, state.boot.prefs?.[key]]));
  state.boot.prefs = { ...(state.boot.prefs || {}), ...patch };
  prefsInFlight += 1;
  const run = prefsSaving.then(() => api.savePrefs(patch));
  prefsSaving = run.catch(() => {});
  try {
    const saved = await run;
    if (prefsInFlight === 1) state.boot.prefs = saved;
    return state.boot.prefs;
  } catch (err) {
    // Not saved: what this switch changed goes back, so the next one does not build on it.
    state.boot.prefs = { ...state.boot.prefs, ...before };
    throw err;
  } finally {
    prefsInFlight -= 1;
  }
}

const customize = createCustomize({
  armed,
  prefs: () => state.boot?.prefs || {},
  savePrefs: (patch) => savePrefsInOrder(patch),
  pickSkill: (name) => plusDeps.pickSkill(name),
  closeSettings: () => $('settings').close(),
  // Add an MCP server by hand, from Connectors' + Add: Extensions → Advanced settings, the form open.
  addMcpServer: () => openExtAdvanced({ form: true }),
  // A provider's key pasted in a connector's box was kept among the providers: their rows, and the suggestion, again.
  keySaved: async () => {
    const boot = await api.bootstrap();
    Object.assign(state.boot, { providers: boot.providers, providerMeta: boot.providerMeta, suggestion: boot.suggestion });
    onboarding.refresh();
  },
  onPlugins: () => paintPluginSwitches(),
  selectTab: (tab) => selectTab(tab),
  editSkill: (skill) => skillEditor.open(skill),
  // Somebody else's shared skill, read-only, with Add when it can be added (owner, 2026-11-09).
  viewSkill: (skill, view) => skillEditor.open(skill, { view }),
  /**
   * Skills → Add → Create with Claude (owner, 2026-11-01): a new conversation
   * with the request written and skill-creator picked — sent when they press
   * Send, as Claude's is, so it can be changed first.
   */
  createWithClaude: () => {
    $('settings').close();
    startBlankChat();
    const box = /** @type {HTMLTextAreaElement} */ ($('input'));
    box.value = t('skills.createWithClaudePrompt');
    box.dispatchEvent(new Event('input'));
    plusDeps.pickSkill('skill-creator');
  },
});
const skillEditor = createSkillEditor({
  onSaved: () => customize.loadSkills().catch(() => {}),
  owner: () => state.boot?.user?.id,
  // Where Share to Discover starts for a new skill: the server's SHARE_BY_DEFAULT, as /api/skills last said it.
  shareByDefault: () => customize.shareByDefault(),
});

/**
 * The theme as Claude draws it: three faces — the system's, light, dark — one
 * of them lit. Per browser, so it is read from storage, never from prefs.
 */
function paintThemeChoice(value) {
  for (const btn of /** @type {NodeListOf<HTMLElement>} */ ($('theme').querySelectorAll('[data-theme-choice]'))) {
    const on = btn.dataset.themeChoice === value;
    btn.setAttribute('aria-checked', String(on));
    btn.tabIndex = on ? 0 : -1;
  }
}

/** System's two switches are two of the plugins — the cloud browser and the cloud computer. */
function paintPluginSwitches() {
  const off = new Set(state.boot?.prefs?.pluginsOff || []);
  for (const box of /** @type {NodeListOf<HTMLInputElement>} */ ($('settings').querySelectorAll('[data-plugin-switch]'))) box.checked = !off.has(box.dataset.pluginSwitch);
}

for (const box of /** @type {NodeListOf<HTMLInputElement>} */ ($('settings').querySelectorAll('[data-plugin-switch]'))) {
  box.addEventListener('change', async () => {
    try {
      await customize.setPlugin(box.dataset.pluginSwitch, box.checked);
      flashSaved('memory-status');
    } catch (err) {
      box.checked = !box.checked;
      toast(err.message, 'error');
    }
  });
}

/** Settings → System: the version this deployment runs, read from the changelog. */
function paintSystem() {
  appVersion()
    .then((version) => ($('app-version').textContent = version ? `v${version}` : ''))
    .catch(() => {});
  paintPluginSwitches();
  paintDisk();
  $('system-domain').hidden = state.boot?.user?.role !== 'admin';
}

/**
 * Whether this site's address is safe from spoofing (owner, 2026-11-09), as the server
 * measured it just now: each check with its verdict, and what to do where it falls short.
 * Built from the server's facts with textContent only.
 */
async function paintDomainChecks() {
  const list = $('domain-checks');
  const button = /** @type {HTMLButtonElement} */ ($('domain-check'));
  button.disabled = true;
  list.replaceChildren(Object.assign(document.createElement('li'), { className: 'domain-checks__busy', textContent: t('domain.checking') }));
  try {
    const result = await api.domainCheck();
    const rows = (result.checks || []).map((check) => {
      const facts = check.facts || {};
      const words = {
        ...facts,
        issuers: Array.isArray(facts.issuers) ? facts.issuers.join(', ') : '',
        validatedBy: Array.isArray(facts.validatedBy) ? facts.validatedBy.join(', ') : '',
        days: Math.round((Number(facts.maxAge) || 0) / 86_400),
        zone: facts.unsignedZone || result.host || '',
        dmarc: facts.dmarc || t('domain.none'),
        spf: facts.spf ? t('domain.yes') : t('domain.no'),
      };
      const row = document.createElement('li');
      row.className = `domain-checks__row is-${check.verdict}`;
      const mark = document.createElement('span');
      mark.className = 'domain-checks__mark';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = check.verdict === 'ok' ? '✓' : check.verdict === 'warn' ? '!' : check.verdict === 'fail' ? '✕' : '?';
      const body = document.createElement('div');
      const said = document.createElement('p');
      said.className = 'domain-checks__said';
      said.textContent = `${t(`domain.verdict.${check.verdict}`)}: ${t(`domain.${check.id}.${check.verdict}`, words)}`;
      body.append(said);
      if (check.verdict !== 'ok') {
        const fixKey = check.id === 'dnssec' && facts.platform ? 'domain.dnssec.fixPlatform' : `domain.${check.id}.fix`;
        const fix = document.createElement('p');
        fix.className = 'domain-checks__fix';
        fix.textContent = t(fixKey, words);
        body.append(fix);
      }
      row.append(mark, body);
      return row;
    });
    const when = document.createElement('li');
    when.className = 'domain-checks__when';
    when.textContent = t('domain.checkedAt', { host: result.host || '', when: new Date(result.checkedAt).toLocaleString(localeTag()) });
    list.replaceChildren(...rows, when);
  } catch (err) {
    list.replaceChildren(Object.assign(document.createElement('li'), { className: 'domain-checks__busy', textContent: err.message || t('domain.failed') }));
  } finally {
    button.disabled = false;
  }
}
$('domain-check').addEventListener('click', () => void paintDomainChecks());

/**
 * Under "Computer use": how full the cloud computer's disk is, and what tidying freed
 * today, in the person's own day (owner, 2026-11-08). Nothing before it has run anything.
 */
async function paintDisk() {
  const line = $('system-disk');
  try {
    const { disk } = await api.cloudDisk();
    if (!disk) return void (line.hidden = true);
    const midnight = new Date().setHours(0, 0, 0, 0);
    const freed = (disk.freed || []).filter((f) => f.at >= midnight).reduce((sum, f) => sum + f.bytes, 0);
    const size = freed >= 1024 ** 3 ? `${(freed / 1024 ** 3).toLocaleString(localeTag(), { maximumFractionDigits: 1 })} GB` : humanSize(freed);
    line.textContent = [t('settings.diskUsed', { percent: disk.percent }), freed > 0 ? t('settings.diskFreed', { size }) : ''].filter(Boolean).join(' · ');
    line.hidden = false;
  } catch {
    line.hidden = true;
  }
}
$('system-changelog').addEventListener('click', () => {
  $('settings').close();
  changelog.open();
});
$('system-shortcuts').addEventListener('click', () => {
  $('settings').close();
  openShortcuts();
});

/** "Saved", for a moment, beside whatever was just saved on the spot. */
function flashSaved(id) {
  const status = $(id);
  if (!status) return;
  status.textContent = t('status.saved');
  clearTimeout(Number(status.dataset.timer));
  status.dataset.timer = String(setTimeout(() => (status.textContent = ''), 2000));
}

/**
 * Settings → Account → Active sessions, after Claude's table: every browser
 * signed in to this account, this one marked, any other signed out on its own.
 * The same rows as Usage → By device (routes/account.js).
 */
async function loadSessionTable() {
  const host = $('session-table');
  try {
    const { sessions = [] } = await api.sessions();
    const when = (iso) => new Date(iso).toLocaleString(currentLanguage() === 'vi' ? 'vi-VN' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    host.innerHTML = `<div class="ctable ctable--sessions" role="table" aria-label="${escapeHtml(t('settings.sessions'))}">
      <div class="ctable__head" role="row"><span role="columnheader">${escapeHtml(t('settings.device'))}</span><span role="columnheader">${escapeHtml(t('settings.network'))}</span><span role="columnheader">${escapeHtml(t('settings.signedInAt'))}</span><span></span></div>
      ${sessions
        .map(
          (s) => `<div class="ctable__row" role="row">
            <span role="cell"><strong>${escapeHtml(s.agent || t('usage.unknownBrowser'))}</strong>${s.current ? ` <span class="usage__badge">${escapeHtml(t('settings.current'))}</span>` : ''}</span>
            <span role="cell" class="crow__desc">${escapeHtml(s.network || '—')}</span>
            <span role="cell" class="crow__desc">${escapeHtml(when(s.createdAt))}</span>
            <span role="cell">${s.current ? '' : `<button class="btn btn--small" type="button" data-session-out="${escapeHtml(s.id)}">${escapeHtml(t('usage.signOut'))}</button>`}</span>
          </div>`,
        )
        .join('')}
    </div>`;
    for (const btn of /** @type {NodeListOf<HTMLButtonElement>} */ (host.querySelectorAll('[data-session-out]'))) {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await api.signOutDevice(btn.dataset.sessionOut);
          toast(t('usage.signedOut'));
          loadSessionTable();
        } catch (err) {
          btn.disabled = false;
          toast(err.message, 'error');
        }
      });
    }
  } catch (err) {
    host.innerHTML = `<p class="hint">${escapeHtml(err.message)}</p>`;
  }
}

/**
 * Log out of all devices: every other sign-in revoked, then this one. A copy of
 * any of their cookies signs nobody in afterwards (auth.js endSession).
 */
armed($('logout-all'), t('settings.logoutAllSure'), async () => {
  const { sessions = [] } = await api.sessions();
  for (const s of sessions.filter((x) => !x.current)) await api.signOutDevice(s.id);
  await signOut();
});

/**
 * Back from Google's consent screen: say how it went, and show the card.
 * The query is removed first so a reload does not say it again.
 */
function afterGoogleSignIn() {
  const outcome = takeUrlToken('google');
  if (!outcome) return;
  const products = takeUrlToken('products');
  // Set by the callback itself; a `message` in the URL is ignored, since anyone
  // can write one into a link.
  const cookie = /(?:^|;\s*)g_err=([^;]*)/.exec(document.cookie)?.[1];
  document.cookie = 'g_err=; Max-Age=0; Path=/';
  let message = '';
  try {
    message = cookie ? decodeURIComponent(cookie) : '';
  } catch {
    /* a mangled cookie falls back to the generic sentence */
  }
  if (outcome === 'connected') toast(t('google.connected', { n: String(products ? products.split(',').length : 0) }), 'ok');
  else if (outcome === 'denied') toast(t('google.denied'), 'error');
  else toast(message || t('google.failed'), 'error');
  openSettings('connectors');
  // Back on the page of the product just connected, as Claude returns to it.
  const one = String(products || '').split(',').filter(Boolean);
  if (outcome === 'connected' && one.length === 1) customize.showConnectorPage(`google:${one[0]}`).catch(() => {});
}

/**
 * A Settings page by link, from an email: `#settings/<tab>` (owner, 2026-11-08: the event email's
 * "turn them off here"). Only a tab this page has; the address is left clean.
 */
function openSettingsFromLink() {
  const tab = /^#settings\/([a-z-]{1,30})$/.exec(location.hash)?.[1];
  if (!tab || !document.getElementById(`tab-${tab}`)) return;
  history.replaceState(null, '', location.pathname + location.search);
  openSettings(tab);
}

/**
 * A connector's link — Copy link on its page (owner, 2026-11-01): `#connector=<id>`
 * opens Settings on that connector's page, then leaves the address clean.
 */
function openConnectorFromLink() {
  const id = /^#connector=([\w:-]{1,40})$/.exec(location.hash)?.[1];
  if (!id) return;
  history.replaceState(null, '', location.pathname + location.search);
  openSettings('connectors');
  customize.showConnectorPage(decodeURIComponent(id)).catch((err) => toast(err.message, 'error'));
}

/* ── account ───────────────────────────────────────────────────── */

// Saved when the box is left or Enter is pressed, as Claude's are — and only
// when something changed. A name that will not do is put back as it was.
$('account-name').addEventListener('change', async () => {
  const field = /** @type {HTMLInputElement} */ ($('account-name'));
  try {
    const { user } = await api.updateAccount({ name: field.value.trim() });
    state.boot.user = user;
    paintAccount($('account-button'), user);
    toast(t('account.nameUpdated'));
  } catch (err) {
    field.value = state.boot.user.name || '';
    toast(err.message, 'error');
  }
});

// The name signed in with, beside the email (2026-10-20). The server says why a
// name will not do — the shape, reserved, or somebody else's.
$('account-username').addEventListener('change', async () => {
  const field = /** @type {HTMLInputElement} */ ($('account-username'));
  const username = field.value.trim();
  if (!username) {
    field.value = state.boot.user.username || '';
    toast(t('gate.usernameNeeded'), 'error');
    return;
  }
  try {
    const { user } = await api.updateAccount({ username });
    state.boot.user = user;
    paintAccount($('account-button'), user);
    toast(t('account.usernameUpdated'));
  } catch (err) {
    field.value = state.boot.user.username || '';
    toast(err.message, 'error');
  }
});
for (const id of ['account-name', 'account-username']) {
  $(id).addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
    if (event.key === 'Enter') /** @type {HTMLInputElement} */ (event.target).blur();
  });
}

/* ── two-factor ────────────────────────────────────────────────── */

const { renderTwoFactor } = createTwoFactor({ state, fillSettings: () => fillSettings() });

/* ── memory, privacy, and the account's data ───────────────────────── */

const privacy = createPrivacy({
  state,
  armed,
  savePrefs: (patch) => savePrefsInOrder(patch),
  // An import adds conversations; the sidebar should show them without a reload.
  onImported: () => refreshChats().catch(() => {}),
});

/* ── admin ─────────────────────────────────────────────────────── */

/** What people sent from Give feedback, for an administrator (2026-10-31). */
async function loadAdminFeedback() {
  try {
    const { feedback: items } = await api.adminFeedback();
    const stamp = (d) => new Intl.DateTimeFormat(currentLanguage() === 'vi' ? 'vi-VN' : 'en-US', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(d);
    renderFeedbackList($('admin-feedback'), items, stamp);
    // Deleting is for good, so it asks twice, as removing a person does.
    for (const btn of /** @type {NodeListOf<HTMLElement>} */ ($('admin-feedback').querySelectorAll('[data-feedback-delete]'))) {
      armed(btn, t('action.reallyRemove'), async () => {
        await api.deleteFeedback(btn.dataset.feedbackDelete);
        loadAdminFeedback();
      });
    }
  } catch (err) {
    $('admin-feedback').textContent = err.message;
  }
}

$('admin-feedback').addEventListener('click', async (event) => {
  const button = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (event.target).closest('[data-feedback-read]'));
  if (!button) return;
  try {
    await api.markFeedbackRead(button.dataset.feedbackRead);
    loadAdminFeedback();
  } catch (err) {
    toast(err.message, 'error');
  }
});

// A conversation sent with feedback is read when it is opened, once. `toggle`
// does not bubble, hence the capture.
$('admin-feedback').addEventListener(
  'toggle',
  async (event) => {
    const box = /** @type {HTMLDetailsElement} */ (event.target);
    const id = box.dataset?.feedbackChat || box.dataset?.feedbackAnswer;
    if (!id || !box.open || box.dataset.loaded) return;
    box.dataset.loaded = '1';
    const lines = /** @type {HTMLElement} */ (box.querySelector('.fbadmin__lines'));
    try {
      const { transcript, answer } = await api.feedbackTranscript(id);
      // The answer a report was about, as it ran; or the conversation sent with it.
      lines.innerHTML = box.dataset.feedbackAnswer ? answerLines(answer) : transcriptLines(transcript);
    } catch (err) {
      delete box.dataset.loaded;
      lines.textContent = err.message;
    }
  },
  true,
);

/**
 * The deployment's free allowances and the keys behind them (public/js/free-allowances.js):
 * one row per service, shared by every account, and the owner's controls on the keys.
 */
const freeAllowances = createFreeAllowances($('admin-free-tier'), { api, toast });
const billingAdmin = createBillingAdmin($('admin-billing'), { api, toast, armed });
const loadFreeTier = () => freeAllowances.load();
// Whether people may try Ephapse without an account, and the day so far (guests-admin.js; 1.36.0).
const guestSwitch = createGuestSwitch($('admin-guests'), { api, toast });

/**
 * The models suggested to everyone (server/recommend.js, owner 2026-11-02 and
 * 2026-11-04, 2026-12-03): three free ones, the first tried first — Auto, OpenRouter's free
 * router, counts — and a paid one, chosen from the library, grouped by maker. Each
 * says which router it is on, because both often list the same model.
 */
async function loadRecommended() {
  const host = $('admin-recommended');
  try {
    const { current, options } = await api.adminRecommended();
    // Each provider's pick (owner, 2026-11-30): its own free models for the free pick, its paid ones for the
    // paid pick, in the order the server lists the providers. Each select is named with its provider and
    // which pick it is, on the select itself: the picker over it takes its button's name from there (picker.js).
    const providers = Object.keys(options.byProvider || {});
    // A provider's name: as the boot has it, else its facts' (a provider nobody here holds a key for, CoArena say).
    const nameOf = (provider) => state.boot.providerMeta?.[provider]?.label || FACT_OF.get(provider)?.label || provider;
    // A provider that keeps what it is sent (provider-facts.js `pickNote`, registry.js `keepsWhatItIsSent`: CoArena) says so
    // once, under its name, and its selects are described by it (1.36.1, the owner: "Cho CoArena vào gợi ý"): whoever is
    // suggested its model agrees to that in the privacy notice.
    const keeps = (provider) => !!FACT_OF.get(provider)?.pickNote;
    const pickSelect = (provider, kind) => {
      const id = `rec-p-${provider}-${kind}`;
      const chosen = current.byProvider?.[provider]?.[kind] || '';
      const list = options.byProvider[provider][kind] || [];
      return `<div class="rec__pick"><span class="rec__kind" aria-hidden="true">${escapeHtml(t(kind === 'free' ? 'recommend.pickFree' : 'recommend.pickPaid'))}</span>
        <select id="${id}" class="sselect sselect--wide" aria-label="${escapeHtml(`${nameOf(provider)} · ${t(kind === 'free' ? 'recommend.pickFree' : 'recommend.pickPaid')}`)}"${keeps(provider) ? ` aria-describedby="rec-p-${provider}-help"` : ''}><option value="">${escapeHtml(t('recommend.noPick'))}</option>${list.map((m) => `<option value="${escapeHtml(m.id)}"${m.id === chosen ? ' selected' : ''}>${escapeHtml(m.id === 'auto' ? t('recommend.autoOption') : m.label)}</option>`).join('')}</select>
        <p class="rec__note" id="${id}-status" role="status" aria-live="polite"></p><p class="rec__note rec__note--error" id="${id}-error" role="alert"></p></div>`;
    };
    const pickRow = (provider) => `<div class="rec__row rec__row--pick">
          <div class="rec__label"><span class="rec__provider" id="rec-p-${provider}">${escapeHtml(nameOf(provider))}</span>${keeps(provider) ? `<p id="rec-p-${provider}-help">${escapeHtml(t('recommend.keepsNote', { provider: nameOf(provider) }))}</p>` : ''}</div>
          <div class="rec__field rec__pair">${pickSelect(provider, 'free')}${options.byProvider[provider].paid ? pickSelect(provider, 'paid') : ''}</div>
        </div>`;
    const grouped = (list, chosen) => {
      const groups = new Map();
      for (const m of list) {
        const family = m.family || '';
        if (!groups.has(family)) groups.set(family, []);
        groups.get(family).push(m);
      }
      const router = Object.fromEntries(PROVIDER_FACTS.map((fact) => [fact.id, fact.label]));
      const option = (m) => `<option value="${escapeHtml(m.id)}"${m.id === chosen ? ' selected' : ''}>${escapeHtml(m.id === 'auto' ? t('recommend.autoOption') : router[m.provider] ? `${m.label} · ${router[m.provider]}` : m.label)}</option>`;
      return [...groups]
        .map(([family, models]) => (family ? `<optgroup label="${escapeHtml(family)}">${models.map(option).join('')}</optgroup>` : models.map(option).join('')))
        .join('');
    };
    host.innerHTML = `<div class="rec">
        <div class="rec__row">
          <div class="rec__label"><label for="rec-free">${escapeHtml(t('recommend.free'))}</label><p>${escapeHtml(t('recommend.freeHint'))}</p></div>
          <div class="rec__field"><select id="rec-free" class="sselect sselect--wide">${grouped(options.free, current.free)}</select>
          <p class="rec__note" id="rec-free-status" role="status" aria-live="polite"></p><p class="rec__note rec__note--error" id="rec-free-error" role="alert"></p>
          </div>
        </div>
        <div class="rec__row">
          <div class="rec__label"><label for="rec-free-second">${escapeHtml(t('recommend.freeSecond'))}</label><p>${escapeHtml(t('recommend.freeSecondHint'))}</p></div>
          <div class="rec__field"><select id="rec-free-second" class="sselect sselect--wide"><option value="">${escapeHtml(t('recommend.none'))}</option>${grouped(options.free, current.freeSecond)}</select>
          <p class="rec__note" id="rec-free-second-status" role="status" aria-live="polite"></p><p class="rec__note rec__note--error" id="rec-free-second-error" role="alert"></p>
          </div>
        </div>
        <div class="rec__row">
          <div class="rec__label"><label for="rec-free-third">${escapeHtml(t('recommend.freeThird'))}</label><p>${escapeHtml(t('recommend.freeThirdHint'))}</p></div>
          <div class="rec__field"><select id="rec-free-third" class="sselect sselect--wide"><option value="">${escapeHtml(t('recommend.none'))}</option>${grouped(options.free, current.freeThird)}</select>
          <p class="rec__note" id="rec-free-third-status" role="status" aria-live="polite"></p><p class="rec__note rec__note--error" id="rec-free-third-error" role="alert"></p>
          </div>
        </div>
        <div class="rec__row">
          <div class="rec__label"><label for="rec-paid">${escapeHtml(t('recommend.paid'))}</label><p>${escapeHtml(t('recommend.paidHint'))}</p></div>
          <div class="rec__field"><select id="rec-paid" class="sselect sselect--wide"><option value="">${escapeHtml(t('recommend.none'))}</option>${grouped(options.paid, current.paid)}</select>
          <p class="rec__note" id="rec-paid-status" role="status" aria-live="polite"></p><p class="rec__note rec__note--error" id="rec-paid-error" role="alert"></p>
          </div>
        </div>
        <h4 class="rec__sub">${escapeHtml(t('recommend.byProvider'))}</h4>
        <p class="rec__lede">${escapeHtml(t('recommend.byProviderHint'))}</p>
        ${providers.map(pickRow).join('')}
      </div>`;
    wireRecommended(host, providers);
  } catch (err) {
    host.textContent = err.message;
  }
}

/**
 * Each recommended-model select saves the moment it changes (owner, 2026-11-16: no Save button). The select is
 * disabled while its save is out. What is wanted is kept per select, newest only, and saved one at a time: the server
 * takes all four choices at once, so a second save sent while the first is out could undo it. Each save sends what the
 * server has confirmed for the others, never a choice still on its way. A refusal puts the confirmed choice back and
 * says why under the select, unless a newer choice for it is already waiting.
 */
function wireRecommended(host, providers = []) {
  // A provider offered no paid pick (Google) has no paid select: only the selects drawn.
  const ids = ['rec-free', 'rec-free-second', 'rec-free-third', 'rec-paid', ...providers.flatMap((provider) => [`rec-p-${provider}-free`, `rec-p-${provider}-paid`]).filter((id) => $(id))];
  const select = (id) => /** @type {HTMLSelectElement} */ ($(id));
  /** What the server holds for each, as last confirmed. */
  const known = Object.fromEntries(ids.map((id) => [id, select(id).value]));
  /** @type {Map<string, string>} */
  const pending = new Map();
  const clearTimers = new Map();
  let pumping = false;
  // Disabling the select disables the picker's button, and a disabled button drops the keyboard's place on the page.
  let focused = /** @type {EventTarget | null} */ (null);
  host.addEventListener('focusin', (event) => {
    focused = event.target;
  });

  async function save(id, chosen) {
    const box = select(id);
    const button = box.previousElementSibling;
    const status = $(`${id}-status`);
    const failure = $(`${id}-error`);
    clearTimeout(clearTimers.get(id));
    status.textContent = '';
    failure.textContent = '';
    box.disabled = true;
    const next = { ...known, [id]: chosen };
    let saved = false;
    try {
      // A provider's pick is saved as its pair, with the other half as the server confirmed it.
      const provider = id.startsWith('rec-p-') ? id.slice('rec-p-'.length, id.lastIndexOf('-')) : null;
      if (provider) await api.setProviderPick(provider, { free: next[`rec-p-${provider}-free`] || null, paid: next[`rec-p-${provider}-paid`] || null });
      else await api.setRecommended({ free: next['rec-free'], freeSecond: next['rec-free-second'] || null, freeThird: next['rec-free-third'] || null, paid: next['rec-paid'] || null });
      known[id] = chosen;
      saved = true;
    } catch (err) {
      if (!pending.has(id)) {
        box.value = known[id];
        failure.textContent = err.message;
      }
    } finally {
      box.disabled = false;
    }
    if (saved && !pending.has(id)) {
      status.textContent = t('recommend.saved');
      clearTimers.set(id, setTimeout(() => { status.textContent = ''; }, 4000));
    }
    // What the app suggests follows what was saved; if this read fails the save still stands.
    if (saved) {
      api
        .bootstrap()
        .then((boot) => Object.assign(state.boot, { recommended: boot.recommended, suggestion: boot.suggestion }))
        .catch(() => {});
    }
    // The picker enables its button a moment after the select is enabled.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (button && focused === button && !pending.has(id) && (!document.activeElement || document.activeElement === document.body)) /** @type {HTMLElement} */ (button).focus();
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (pending.size) {
        const [id, chosen] = /** @type {[string, string]} */ (pending.entries().next().value);
        pending.delete(id);
        await save(id, chosen);
      }
    } finally {
      pumping = false;
    }
  }

  for (const id of ids) {
    select(id).addEventListener('change', () => {
      pending.set(id, select(id).value);
      void pump();
    });
  }
}

/** The permissions an owner can give, in the order the server lists them, from what it says this account holds. */
const ADMIN_POWERS = ['users', 'delete_users', 'models', 'feedback', 'activity', 'free_tier', 'themes', 'billing'];

/** The boxes for what an administrator may do, each saying what it means. */
function powerBoxes(idPrefix, chosen) {
  return `<div class="admins__powers">${ADMIN_POWERS.map(
    (power) => `<label class="admins__power"><input type="checkbox" data-power="${power}" id="${escapeHtml(idPrefix)}-${power}"${chosen.includes(power) ? ' checked' : ''} /><span><span class="admins__power-name">${escapeHtml(t(`admins.power.${power}`))}</span><span class="admins__power-hint">${escapeHtml(t(`admins.power.${power}.hint`))}</span></span></label>`,
  ).join('')}</div>`;
}
const chosenPowers = (host) => [.../** @type {NodeListOf<HTMLInputElement>} */ (host.querySelectorAll('[data-power]'))].filter((box) => box.checked).map((box) => box.dataset.power);

/**
 * Who administers this deployment, for its owner (owner, 2026-11-04): each
 * administrator with what they may do, and a way to add one. The person is found by
 * typing: the server answers a search with twenty at most, so the list never holds
 * every account. Nothing is given by default: an owner says what each person may do.
 */
function drawAdmins(admins) {
  const host = $('admin-admins');
  const heldBy = (u) => (Array.isArray(u.permissions) ? u.permissions : []);
  host.innerHTML = `<div class="admins">
      ${admins
        .map((u) =>
          u.is_owner
            ? `<div class="admins__row"><div class="admins__who"><strong>${escapeHtml(u.name || u.email)}</strong><span class="muted">${escapeHtml(u.email)}</span></div><span class="admins__tag">${escapeHtml(t('admins.owner'))}</span></div>`
            : `<details class="admins__row admins__row--open" data-admin="${escapeHtml(u.id)}"><summary class="admins__who"><strong>${escapeHtml(u.name || u.email)}</strong><span class="muted">${escapeHtml(u.email)} · ${escapeHtml(t('admins.holds', { n: String(heldBy(u).length) }))}</span></summary>${powerBoxes(`admin-${u.id}`, heldBy(u))}<div class="admins__actions"><button class="btn btn--ghost btn--small" type="button" data-admin-owner="${escapeHtml(u.id)}">${escapeHtml(t('admins.handOver'))}</button><button class="btn btn--ghost btn--small" type="button" data-admin-remove="${escapeHtml(u.id)}">${escapeHtml(t('admins.remove'))}</button></div></details>`,
        )
        .join('')}
      <div class="admins__add">
        <h4 class="admins__title">${escapeHtml(t('admins.add'))}</h4>
        <label class="admins__label" for="admin-add-search">${escapeHtml(t('admins.search'))}</label>
        <input type="search" id="admin-add-search" class="admins__search" autocomplete="off" />
        <p class="admins__note admins__note--error" id="admin-add-error" role="alert"></p>
        <label class="admins__label" for="admin-add-person">${escapeHtml(t('admins.person'))}</label>
        <select id="admin-add-person" class="sselect sselect--wide"><option value="">${escapeHtml(t('admins.choosePerson'))}</option></select>
        <p class="admins__note" id="admin-add-none" role="status" aria-live="polite"></p>
        <p class="admins__label">${escapeHtml(t('admins.mayDo'))}</p>
        ${powerBoxes('admin-add', [])}
        <p class="admins__note">${escapeHtml(t('admins.ownerOnly'))}</p>
        <div class="admins__actions"><button class="btn btn--primary btn--small" type="button" id="admin-add-go" disabled>${escapeHtml(t('admins.addButton'))}</button></div>
      </div>
    </div>`;

  const add = host.querySelector('.admins__add');
  const go = /** @type {HTMLButtonElement | null} */ (host.querySelector('#admin-add-go'));
  const who = /** @type {HTMLSelectElement | null} */ (host.querySelector('#admin-add-person'));
  const ready = () => {
    if (go && who) go.disabled = !who.value || !chosenPowers(add).length;
  };
  add.addEventListener('change', ready);

  // The search: the newest typing is the only one that is drawn, whatever order the answers come back in.
  const box = /** @type {HTMLInputElement} */ (host.querySelector('#admin-add-search'));
  const failure = host.querySelector('#admin-add-error');
  const none = host.querySelector('#admin-add-none');
  const search = latestOnly((text) => api.users({ q: text }), {
    saved: ({ users }, text) => {
      // Whoever is chosen stays chosen while the list under them changes.
      const keep = who.value;
      const kept = keep ? who.selectedOptions[0]?.textContent : '';
      const person = (u) => `${u.name || u.email}${u.username ? ` (@${u.username})` : ''} · ${u.email}`;
      const rows = users.map((u) => [u.id, person(u)]);
      if (keep && !users.some((u) => u.id === keep)) rows.unshift([keep, kept]);
      who.innerHTML = `<option value="">${escapeHtml(t('admins.choosePerson'))}</option>${rows.map(([id, label]) => `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`).join('')}`;
      who.value = keep;
      none.textContent = users.length ? '' : t(text ? 'admins.noMatch' : 'admins.nobody');
      ready();
    },
    failed: (err) => {
      failure.textContent = err.message;
    },
  });
  let typing = 0;
  box.addEventListener('input', () => {
    clearTimeout(typing);
    failure.textContent = '';
    typing = setTimeout(() => search.push(box.value.trim()), 250);
  });
  void search.push('');
  go?.addEventListener('click', async () => {
    go.disabled = true;
    try {
      await api.setAdmin(who.value, chosenPowers(add));
      toast(t('admins.added'), 'ok');
      loadUsers();
    } catch (err) {
      toast(err.message, 'error');
      ready();
    }
  });
  // A box changed is a choice made: saved at once, as everything in Settings is.
  for (const row of /** @type {NodeListOf<HTMLElement>} */ (host.querySelectorAll('[data-admin]'))) {
    row.querySelector('.admins__powers')?.addEventListener('change', async (event) => {
      const box = /** @type {HTMLInputElement} */ (event.target);
      const chosen = chosenPowers(row);
      if (!chosen.length) {
        box.checked = true;
        toast(t('admins.keepOne'), 'error');
        return;
      }
      try {
        await api.setAdmin(/** @type {string} */ (row.dataset.admin), chosen);
        toast(t('admins.saved'), 'ok');
      } catch (err) {
        box.checked = !box.checked;
        toast(err.message, 'error');
      }
    });
  }
  // Everything only the owner has goes with this, so the page starts again as what is left.
  for (const btn of /** @type {NodeListOf<HTMLElement>} */ (host.querySelectorAll('[data-admin-owner]'))) {
    armed(btn, t('admins.handOverSure'), async () => {
      await api.handOwnership(/** @type {string} */ (btn.dataset.adminOwner));
      location.reload();
    });
  }
  for (const btn of /** @type {NodeListOf<HTMLElement>} */ (host.querySelectorAll('[data-admin-remove]'))) {
    armed(btn, t('action.reallyRemove'), async () => {
      await api.removeAdmin(/** @type {string} */ (btn.dataset.adminRemove));
      loadUsers();
    });
  }
}

/** The ten busiest accounts this month; the rest are in the See all dialog. */
const TOP_USERS = 10;

/** What the Administrators card was last drawn from, so it is redrawn only when it would look different. */
let adminsDrawn = '';

const usersDialog = createUsersDialog({ api, me: () => state.boot.user, armed, onChanged: () => loadUsers() });

/**
 * The accounts, newest answer only: an older one arriving late never paints over a newer. The owner's Administrators
 * card is every administrator, whichever page they would be on, so it asks for them by role.
 */
const usersLoader = latestOnly(
  async () => {
    const me = state.boot.user;
    const [top, admins] = await Promise.all([api.users({ page: 1, size: TOP_USERS }), me.isOwner ? api.users({ role: 'admin' }) : null]);
    return { top, admins };
  },
  {
    saved: ({ top, admins }) => {
      const me = state.boot.user;
      if (admins) {
        // Redrawn only when the administrators differ: it holds a search being typed and boxes being ticked.
        const drawn = JSON.stringify([t('admins.add'), admins.users.map((u) => [u.id, u.name, u.email, u.suspended_at, u.permissions])]);
        if (drawn !== adminsDrawn) {
          adminsDrawn = drawn;
          drawAdmins(admins.users);
        }
      }
      const host = $('user-list');
      // An action in the dialog redraws this list while focus is on the button that opened it.
      const hadFocus = document.activeElement?.id === 'users-see-all';
      host.innerHTML = userRowsHtml(top.users, me) + (top.total > top.users.length ? `<button type="button" class="btn btn--ghost btn--small users__all" id="users-see-all" aria-haspopup="dialog">${escapeHtml(t('admin.seeAll', { n: Number(top.total).toLocaleString(localeTag()) }))}</button>` : '');
      wireUserRows(host, { api, armed, reload: loadUsers });
      $('users-see-all')?.addEventListener('click', () => usersDialog.open());
      if (hadFocus) $('users-see-all')?.focus();
    },
    failed: (err) => toast(err.message, 'error'),
  },
);
const loadUsers = () => usersLoader.push(null);

async function loadAdmin() {
  const me = state.boot.user;
  const perms = new Set(me.permissions || []);
  if (perms.has('activity')) privacy.loadAdminActivity();
  if (perms.has('feedback')) loadAdminFeedback();
  if (perms.has('free_tier')) loadFreeTier();
  if (perms.has('users') || perms.has('free_tier')) void guestSwitch.load();
  if (perms.has('billing')) billingAdmin.load();
  if (perms.has('models')) loadRecommended();
  if (!perms.has('users') && !perms.has('delete_users')) return;
  await loadUsers();
}

$('logout').addEventListener('click', signOut);

/* ── model browser ─────────────────────────────────────────────── */

/**
 * There is one model, and two windows onto it.
 *
 * The header chip and Settings → Models are the same setting seen from two
 * places, so they cannot disagree — which is the whole point. Before this, the
 * chip was a *per-conversation* model and Settings was the *account default*:
 * two different values, two different labels, both on screen at once, and no way
 * to tell from looking that they were answering different questions. It read as a
 * bug every time, because in practice nobody wanted two.
 *
 * So a pick is a pick, wherever it is made: it is saved once, to the account, and
 * both places are repainted from it. Conversations follow it — including ones
 * opened later, which is why `openChat` no longer reads a stored model.
 *
 * The trade is real and worth stating: a conversation can no longer be pinned to
 * its own model. That was the cost of the two values, and it is what buys never
 * having to work out which of two numbers is the live one.
 */
const browser = createModelBrowser({
  // The administrators' suggestions, marked and shown first (owner, 2026-11-02).
  recommended: () => state.boot?.recommended || null,
  onPick: (modelId) => chooseModel(modelId),
  // A guest's list (1.36.0): free models only (CoArena's too since 1.36.1), and Google's free tier, as the server holds it to.
  mayPick: () => (guestNow() ? guestMayPick : null),
});

/**
 * A key pasted, here or in the guide, taken where it belongs: what it changes for the
 * account, the model suggested for its keys included.
 *
 * @param {string} provider  the box it was pasted in @param {string} value
 */
async function takeKey(provider, value) {
  const before = state.model;
  const result = await api.intakeKey(provider, value);
  state.boot.providers = result.providers;
  if (result.providerMeta) state.boot.providerMeta = result.providerMeta;
  state.boot.suggestion = result.suggestion;
  if (result.recommended) state.boot.recommended = result.recommended;
  // Whose newest free model an account that never chose runs, where nothing suggested does: a key can change it, and the
  // guide's step 2 says it (settings.js getPrefs `newestFreeOf`).
  if (state.boot.prefs && 'newestFreeOf' in result) state.boot.prefs.newestFreeOf = result.newestFreeOf || null;
  // An account that never chose a model is on the suggestion from now on: unless it is the pick for
  // the key just kept and not the one the server runs without it (`differs`), which is the account's
  // only once it is taken (the guide's Continue).
  if (result.suggestion?.inUse && !result.suggestion.differs && result.suggestion.id !== before) {
    state.boot.prefs.defaultModel = result.suggestion.id;
    state.boot.prefs.pickNeeded = false;
    state.model = result.suggestion.id;
    renderTopbar();
    refreshModelFacts();
  }
  // A new key can be what lifts a limit: the line above the composer hears now.
  usageAlert.refresh({ soon: true });
  // A model key of the account's own: the notice that it needs one has nothing left to say.
  paintKeyNotice();
  return result;
}

/**
 * The account's model, from whichever place offered it.
 *
 * @param {string} modelId @param {{ handoff?: boolean }} [options]  `handoff: false`: a reply being written is left to finish
 */
async function chooseModel(modelId, { handoff: handOver = true } = {}) {
    // Repaint first: the press should feel immediate, and this is a preference
    // rather than something that can be refused halfway.
    const previous = state.model;
    // Picked now, whatever the chip asked for (N-6); asked again if it could not be kept.
    const asking = !!state.boot.prefs.pickNeeded;
    state.boot.prefs.pickNeeded = false;
    state.model = modelId;
    renderTopbar();
    refreshModelFacts();
    // A group open on the Bot page answers its next batch on it, mid-round too (owner, 2026-11-10).
    if (previous !== modelId) botPage.modelChanged(modelId);
    /*
     * Changed while the last one is writing (owner, 2026-11-06): it stops being paid
     * for now, and the new one carries on from where it stopped once that is safely
     * written. See `stream`. A run this tab only watches is another tab's to hand over.
     */
    const writing = previous !== modelId && handOver ? runHere() : null;
    const handing = !!writing && !writing.following;
    if (handing) {
      writing.handoff = true;
      stopRun(writing);
    }

    try {
      state.boot.prefs = await api.savePrefs({ defaultModel: modelId });
      toast(t(handing ? 'model.handoff' : 'model.switched', { model: modelId.split('/').pop() }));
      usageAlert.refresh({ soon: true });
    } catch (err) {
      // Put it back rather than leaving the chip claiming something that was
      // never stored — that is exactly the disagreement this change removes.
      state.model = previous;
      state.boot.prefs.pickNeeded = asking;
      renderTopbar();
      refreshModelFacts();
      if (guestNow() && isGuestCode(err.code)) onGuestRefusal(err);
      else toast(err.message, 'error');
    }
}

/**
 * The account's model has gone, and the server has moved it to Auto.
 *
 * Arrives from the boot data (`prefs.modelNotice`, left by whatever noticed —
 * opening the app, or a scheduled run or workflow at night) or mid-turn as
 * `model_switched`. Before this the chip went on naming a model that no longer
 * answered while the picker no longer listed it, which read as the app being
 * broken. Said once, long enough to read, and the notice is cleared so the
 * next visit is quiet. See server/modelRetirement.js.
 *
 * @param {string} from  the gone model's name
 */
function noteModelRetired(from) {
  state.model = 'auto';
  if (state.boot?.prefs) {
    state.boot.prefs.defaultModel = 'auto';
    state.boot.prefs.modelNotice = null;
  }
  renderTopbar();
  refreshModelFacts();
  toast(t('model.retired', { model: from || t('model.retiredUnnamed') }), 'info', { ms: 15000 });
  api.savePrefs({ modelNotice: null }).catch(() => {});
}

// The one way in to the picker, now that Settings no longer carries a second
// copy of the same control.
$('model-chip').addEventListener('click', () => browser.open(state.model));

/**
 * Each of these saves the moment it changes, as Claude's settings do — no Save
 * button to forget. The instructions are saved when the box is left. A value
 * the server refuses is put back as it was and the reason shown.
 */
const SAVED_ON_CHANGE = {
  'max-steps': { status: 'capabilities-status', patch: (v) => ({ maxSteps: Number(v) }), back: (p) => p.maxSteps },
  'auto-compact': { status: 'capabilities-status', patch: (v) => ({ autoCompact: v !== 'off' }), back: (p) => (p.autoCompact === false ? 'off' : 'on') },
  'auto-preview': { status: 'capabilities-status', patch: (v) => ({ autoPreview: v !== 'off' }), back: (p) => (p.autoPreview === false ? 'off' : 'on') },
  'tool-loading': { status: 'capabilities-status', patch: (v) => ({ toolLoading: v === 'all' ? 'all' : 'auto' }), back: (p) => (p.toolLoading === 'all' ? 'all' : 'auto') },
  'connector-search': { status: 'capabilities-status', patch: (on) => ({ connectorSearch: !!on }), back: (p) => p.connectorSearch !== false },
  'quality-gate': { status: 'capabilities-status', patch: (on) => ({ qualityGate: !!on }), back: (p) => p.qualityGate !== false },
  'figure-check': { status: 'capabilities-status', patch: (on) => ({ figureCheck: !!on }), back: (p) => p.figureCheck === true },
  'event-mail': { status: 'general-status', patch: (on) => ({ eventMail: !!on }), back: (p) => p.eventMail !== false },
  'system-prompt': { status: 'behaviour-status', patch: (v) => ({ systemPrompt: v }), back: (p) => p.systemPrompt || '' },
};
for (const [id, rule] of Object.entries(SAVED_ON_CHANGE)) {
  $(id).addEventListener('change', async () => {
    const field = /** @type {HTMLInputElement} */ ($(id));
    // A switch's value is whether it is on; everything else's is what it holds.
    const box = field.type === 'checkbox';
    try {
      state.boot.prefs = await api.savePrefs(rule.patch(box ? field.checked : field.value));
      renderTopbar();
      flashSaved(rule.status);
    } catch (err) {
      if (box) field.checked = !!rule.back(state.boot.prefs || {});
      else field.value = rule.back(state.boot.prefs || {});
      toast(err.message, 'error');
    }
  });
}


/**
 * Answer another tab asking whether this one is running a conversation.
 *
 * The asker is a tab that has just opened a conversation the server says is
 * still answering, and is deciding whether to walk back into that run or to
 * watch it from outside. Only a tab that genuinely owns the run replies, and
 * `runs.has` is exactly that fact: a run is in the map from the moment it
 * starts until the moment it finishes. A tab merely *mirroring* the run is not
 * in it, which is right — it is not the one that would be interrupted.
 */
answerOwnership((chatId) => {
  const run = runs.get(chatId);
  return !!run && !run.following;
});

/* ── a new model has arrived ───────────────────────────────────── */

const modelNews = createModelNews({
  state,
  renderTopbar: () => renderTopbar(),
  refreshModelFacts: () => refreshModelFacts(),
});

/* ── small menus ───────────────────────────────────────────────── */

let closeMenu = () => {};

/**
 * A popup anchored to the thing that opened it.
 *
 * The conversation row menu grew its own version of this first; this is the
 * general one, used by the context gauge and the approval policy. Same rules:
 * no browser dialogs, Escape closes, a click outside closes, and it is pulled
 * back inside the viewport rather than hanging off the edge on a phone.
 */
function openMenu(host, anchor, items) {
  closeMenu();
  host.innerHTML = '';

  for (const item of items) {
    if (item.static) {
      const head = document.createElement('div');
      head.className = 'menu__head';
      head.textContent = item.label;
      host.append(head);
      continue;
    }

    // A whole element, handed over as-is: the effort row at the foot of the
    // mode menu adjusts a setting without choosing anything, so it must not be
    // a menu item that closes on click.
    if (item.node) {
      host.append(item.node);
      continue;
    }

    const button = document.createElement('button');
    button.type = 'button';
    button.className = `menu__item${item.active ? ' is-active' : ''}`;
    // Shown but not pressable, with the hint saying why — an action that
    // vanishes when unavailable leaves people hunting for where it went.
    if (item.disabled) button.disabled = true;
    // Choosing between modes is a radio group; the context gauge's menu is a
    // list of actions. Only the first kind gets a checked state to announce.
    const choice = item.active !== undefined;
    button.setAttribute('role', choice ? 'menuitemradio' : 'menuitem');
    if (choice) button.setAttribute('aria-checked', String(!!item.active));
    button.innerHTML =
      // `item.icon` is our own markup, never anything typed by a person.
      (item.icon ? `<span class="menu__icon">${item.icon}</span>` : '') +
      `<span class="menu__body"><span>${escapeHtml(item.label)}</span>` +
      (item.hint ? `<span class="menu__hint">${escapeHtml(item.hint)}</span>` : '') +
      '</span>' +
      (item.active ? '<span class="menu__check" aria-hidden="true">✓</span>' : '');

    button.addEventListener('click', async (event) => {
      event.stopPropagation();
      closeMenu();
      try {
        await item.run();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    host.append(button);
  }

  host.hidden = false;
  const place = () => {
    const box = anchor.getBoundingClientRect();
    const size = host.getBoundingClientRect();
    const left = Math.min(box.left, window.innerWidth - size.width - 8);
    const below = box.bottom + 8;
    const top = below + size.height > window.innerHeight - 8 ? box.top - size.height - 8 : below;
    host.style.left = `${Math.max(8, left)}px`;
    host.style.top = `${Math.max(8, top)}px`;
  };
  place();
  // A section opened inside it (the context gauge's details) changes its
  // height; placed again, it grows away from the button instead of off-screen.
  // `toggle` does not bubble, so it is caught on the way down.
  host.addEventListener('toggle', place, true);

  const onKey = (event) => {
    if (event.key === 'Escape') closeMenu();
  };
  const onOutside = (event) => {
    if (!host.contains(event.target) && event.target !== anchor) closeMenu();
  };

  /**
   * Put focus back on the button that opened this.
   *
   * The menu never focused anything on open and never restored anything on
   * close, so a keyboard user pressing the policy chip got a menu they could
   * only reach by carrying on tabbing forward through the document — and
   * closing it left focus wherever that had ended up. `aria-haspopup="menu"`
   * on the chip promised a state that nothing ever set.
   */
  anchor.setAttribute('aria-expanded', 'true');
  host.querySelector('button:not([disabled])')?.focus();

  closeMenu = () => {
    host.hidden = true;
    host.removeEventListener('toggle', place, true);
    anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('mousedown', onOutside);
    window.removeEventListener('resize', closeMenu);
    closeMenu = () => {};
    if (anchor.isConnected && (!document.activeElement || document.activeElement === document.body)) {
      anchor.focus();
    }
  };
  document.addEventListener('keydown', onKey);
  document.addEventListener('mousedown', onOutside);
  window.addEventListener('resize', closeMenu);
}

/* ── how full the window is ────────────────────────────────────── */

/**
 * The context gauge.
 *
 * Every turn re-sends the whole conversation, so a long one eventually stops
 * fitting — and until now nothing said so until it failed. A ring rather than a
 * number because the shape reads without being read: a quarter full is obviously
 * fine, and the number only starts mattering when it is nearly full, which is
 * exactly when it appears.
 */
const RING = 2 * Math.PI * 13; // r=13 in the SVG

function renderContext(info) {
  // The breakdown's total, where there is one: before the first reply it is the
  // only figure that counts the prompt and the tools (server/contextParts.js).
  if (info?.breakdown?.used != null) info = { ...info, used: info.breakdown.used };
  state.context = info || null;
  const gauge = $('context-gauge');

  if (!info?.context) {
    gauge.hidden = true;
    return;
  }

  /*
   * Said against the model's whole window — the figure its listing advertises.
   * It was said against the window minus the room kept for a reply, and a model
   * listed with a 1M window and a 1M output cap showed "of 500K": half of it
   * held back for one answer. The fold still triggers on that budget (server).
   */
  const ratio = shareOfWindow(info);
  const percent = Math.round(ratio * 100);

  gauge.hidden = false;
  gauge.querySelector('.gauge__fill').style.strokeDasharray = `${RING * ratio} ${RING}`;
  // The ring and its colour carry it; the number lives in the tooltip and the
  // menu. A percentage beside the ring said the same thing twice and widened
  // the composer's left edge the moment a conversation passed half full.
  $('context-percent').textContent = '';
  gauge.classList.remove('has-number');
  gauge.setAttribute('aria-label', t('context.menuUsed', { percent, used: fmtK(info.used), total: fmtK(info.context) }));
  gauge.classList.toggle('is-warm', ratio >= 0.6);
  gauge.classList.toggle('is-hot', ratio >= 0.85);

  const said = t(info.exact ? 'context.gauge' : 'context.gaugeEstimated', { percent, used: fmtK(info.used), total: fmtK(info.context) });
  // The figure is what is sent, so it says when old tool results were left out of it.
  const cleared = clearedLine(Number(info.cleared) || 0);
  gauge.title = cleared ? `${said}\n${cleared}` : said;
}

/** How full the window is, from 0 to 1. */
const shareOfWindow = (info) => Math.min(1, Math.max(0, (Number(info?.used) || 0) / (Number(info?.context) || Infinity)));

/** 1,000,000 → "1M", 262,144 → "262K", 900 → "900". */
const fmtK = (n) => {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0))}M`;
  return n >= 1000 ? `${Math.round(n / 1000)}K` : String(Math.round(n));
};

$('context-gauge').addEventListener('click', () => {
  const info = state.context;
  if (!info) return;
  const percent = Math.round(shareOfWindow(info) * 100);

  openMenu($('context-menu'), $('context-gauge'), [
    // What the window is spent on, part by part — see context-panel.js.
    { node: contextPanel(info) },
    {
      label: state.boot.prefs.autoCompact === false ? t('compact.turnOn') : t('compact.turnOff'),
      hint:
        state.boot.prefs.autoCompact === false
          ? t('compact.onHint')
          : t('compact.offHint'),
      async run() {
        state.boot.prefs = await api.savePrefs({ autoCompact: state.boot.prefs.autoCompact === false });
        toast(
          state.boot.prefs.autoCompact
            ? t('compact.isOn')
            : t('compact.isOff'),
        );
      },
    },
    {
      label: t('compact.now'),
      // Not while a fold is under way, and not until a quarter of the window
      // is in use again: pressed straight after a fold it summarised the three
      // turns since, and each press left another line in the transcript.
      disabled: state.compacting || percent < 25 || !!runHere(),
      hint: state.compacting ? t('compact.busy') : percent < 25 ? t('compact.tooSmall') : t('compact.nowHint'),
      async run() {
        if (!state.chatId) return toast(t('compact.nothing'));
        const chatId = state.chatId;
        compactBar.start(0);
        try {
          const { summary, context } = await api.compactChat(chatId, (event, data) => {
            if (event === 'status') {
              // The count of turns being folded arrives with the first status: the line says it as the automatic run's does.
              if (data.folding) compactBar.start(data.folding);
              if (data.expected > 0 && typeof data.written === 'number') compactBar.progress(data.written, data.expected);
            }
          });
          // The ring is reset now, from the fold, not after the next reply.
          if (state.chatId === chatId) renderContext(context);
          compactBar.finish(true, summary.replaced);
        } catch (err) {
          compactBar.finish(false);
          throw err;
        }
      },
    },
  ]);
});

/* ── photos and files ──────────────────────────────────────────── */

/**
 * Staging, uploading and the vision warning all live in `attachments.js`.
 * Created here rather than at the top of the file because it needs the model
 * browser and the onboarding guide, and those are built further up.
 */
const attachments = createAttachments({
  state,
  refreshSendState: () => refreshSendState(),
  renderTopbar: () => renderTopbar(),
  onboarding,
  openModelBrowser: (model) => browser.open(model),
  // Uploads are an account's (1.36.0): a guest's file says "Sign up free"; its long paste stays text.
  uploadsRefused: () => guestStop(),
  noUploads: () => guestNow(),
});
const { staged, renderStaged, clearStaged, stageAttachment, refreshModelFacts, renderVisionWarning } = attachments;

/* ── the + menu ────────────────────────────────────────────────── */

/** How many skills one message may carry — the server keeps no more (`MAX_PICKED_SKILLS`). */
const MAX_SKILLS = 5;

/**
 * The skills picked in the + menu for the message being written, as chips
 * above both message boxes — the conversation's and a project's — with a ✕ to
 * take one back. They go with the message and its turn works to them.
 */
function renderSkillChips() {
  // Where the message is being written, and nowhere else — as the tray is.
  const here = onProjectPage() ? $('project-page-skills') : $('skill-chips');
  for (const host of [$('skill-chips'), $('project-page-skills')]) {
    if (!host) continue;
    const names = host === here ? state.pickedSkills : [];
    host.hidden = !names.length;
    host.replaceChildren(
      ...names.map((name) => {
        const chip = document.createElement('span');
        chip.className = 'skillchip';
        const label = document.createElement('span');
        label.textContent = t('skill.chip', { name });
        const drop = document.createElement('button');
        drop.type = 'button';
        drop.className = 'skillchip__drop';
        drop.textContent = '✕';
        drop.setAttribute('aria-label', t('skill.remove', { name }));
        drop.addEventListener('click', () => {
          state.pickedSkills = state.pickedSkills.filter((n) => n !== name);
          renderSkillChips();
        });
        chip.append(label, drop);
        return chip;
      }),
    );
  }
}

function clearSkills() {
  state.pickedSkills = [];
  renderSkillChips();
}

/** Whether a project's page is the thing on screen, so a pick lands in its box. */
const onProjectPage = () => $('project-page')?.hidden === false;

/** What the + menu needs from the app — the same for both message boxes. */
const plusDeps = {
  pickFiles: () => $('file-input').click(),
  pickSkill: (name) => {
    if (!state.pickedSkills.includes(name)) {
      if (state.pickedSkills.length >= MAX_SKILLS) return toast(t('skill.tooMany', { n: MAX_SKILLS }), 'error');
      state.pickedSkills = [...state.pickedSkills, name];
      renderSkillChips();
    }
    (onProjectPage() ? $('project-page-ask') : $('input')).focus();
  },
  picked: () => state.pickedSkills,
  attach: (attachment) => stageAttachment(attachment),
  // How many more the message takes, so Google's Picker offers no more than that — and none when it is full.
  room: () => {
    const limit = state.boot?.attachments?.maxPerMessage || 6;
    return { left: limit - staged.length, limit };
  },
  prefs: () => state.boot?.prefs || {},
  savePrefs: (patch) => savePrefsInOrder(patch),
  openSettings: (tab, focusId) => {
    openSettings(tab);
    if (!focusId) return;
    // What is folded away until asked for is opened first.
    // The + menu's "Create a skill" opens the editor, which takes its own focus.
    if (focusId === 'skill-name') return customize.showSkillForm();
    if (focusId === 'extensions-browse' && $('extensions-catalogue').hidden) $('extensions-browse').click();
    requestAnimationFrame(() => {
      const target = $(focusId);
      target?.scrollIntoView({ block: 'nearest' });
      target?.focus?.();
    });
  },
};

$('attach').addEventListener('click', () => {
  if (guestStop()) return;
  openPlusMenu($('attach'), plusDeps);
});

/* ── appearance ────────────────────────────────────────────────── */

/**
 * Dark, light, or whatever the operating system says.
 *
 * Kept in localStorage rather than in preferences on the server, because it is a
 * property of the screen you are looking at: a phone in the sun and a desk at
 * midnight want different answers from the same account.
 *
 * "system" removes the attribute entirely rather than writing a value, which is
 * what lets the `prefers-color-scheme` rules in app.css take over — including
 * when the OS switches at sunset while the page is still open.
 */
const THEME_KEY = 'ai-remote:theme';

function applyTheme(choice) {
  const root = document.documentElement;
  if (choice === 'dark' || choice === 'light') root.dataset.theme = choice;
  else delete root.dataset.theme;

  try {
    if (choice === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    /* private browsing refuses storage; the choice still holds this session */
  }
}

function storedTheme() {
  try {
    return localStorage.getItem(THEME_KEY) || 'system';
  } catch {
    return 'system';
  }
}

// Applied at import time, before the app renders, so a light-theme user never
// sees a dark flash on the way in.
applyTheme(storedTheme());

// Three faces, one lit, as Claude draws the choice; the arrows move between them as in any radio group.
$('theme').addEventListener('click', (event) => {
  const btn = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (event.target).closest('[data-theme-choice]'));
  if (!btn) return;
  applyTheme(btn.dataset.themeChoice);
  paintThemeChoice(btn.dataset.themeChoice);
});
$('theme').addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const faces = /** @type {HTMLElement[]} */ ([...$('theme').querySelectorAll('[data-theme-choice]')]);
  const next = faces[(faces.indexOf(/** @type {HTMLElement} */ (document.activeElement)) + step + faces.length) % faces.length];
  next.click();
  next.focus();
});

/* ── layout plumbing ───────────────────────────────────────────── */

function renderSuggestions() {
  $('suggestions').innerHTML = '';
  for (const text of suggestions()) {
    const btn = document.createElement('button');
    btn.className = 'suggestion';
    btn.type = 'button';
    btn.textContent = text;
    // Through `setComposerText`, so the send button lights up. Doing it by hand
    // here is what made a pressed suggestion look like nothing had happened.
    btn.addEventListener('click', () => setComposerText(text));
    $('suggestions').append(btn);
  }
}

const input = $('input');
function autosize(node) {
  /**
   * An empty box is one line, always.
   *
   * `scrollHeight` on an empty textarea measures the *placeholder*, and the
   * placeholder wraps: with the progress panel open the composer narrows, the
   * hint ran onto a second line, and the box grew to hold it — then shrank
   * again the moment a letter was typed. It looked like the composer jumping.
   */
  if (!node.value) {
    node.style.height = '';
    node.style.overflowY = '';
    return;
  }
  /*
   * The bar is there only when the words really run past the box's height
   * (owner, 2026-11-04, screenshots 7 and 8) — and then it is the app's own clear
   * one, to hold and drag. Decided here rather than left to `overflow: auto`,
   * which would draw one on a box of two lines: `scrollHeight` is a rounded
   * integer, so a line that is really 22.5px tall leaves it half a pixel short.
   * Measured with the bar off, since the bar takes width and more wrapping would
   * change the answer. Where the words had been scrolled to is put back, because
   * going through `auto` height throws it away.
   */
  const top = node.scrollTop;
  node.style.overflowY = 'hidden';
  node.style.height = 'auto';
  node.style.height = `${node.scrollHeight}px`;
  if (node.scrollHeight > node.clientHeight + 1) {
    node.style.overflowY = 'auto';
    node.scrollTop = top;
  }
}

/**
 * The hint in the empty box, shortened when the full one would not fit.
 *
 * Measured with the box's own font rather than guessed from the window width:
 * the composer's width depends on the sidebar, the progress panel and the
 * buttons beside it, and only the result matters.
 */
const placeholderRuler = document.createElement('canvas').getContext('2d');
function fitPlaceholder(running = !!runHere()) {
  const full = placeholderFor || (running ? t('composer.placeholderRunning') : t('composer.placeholder'));
  let chosen = full;
  if (placeholderRuler && input.clientWidth) {
    const style = getComputedStyle(input);
    placeholderRuler.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const room = input.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    if (placeholderRuler.measureText(full).width > room) chosen = t('composer.placeholderShort');
  }
  const box = /** @type {HTMLTextAreaElement} */ (input);
  if (box.placeholder !== chosen) box.placeholder = chosen;
}
/*
 * The box measured again when it changes shape, and not only on a keystroke. Its
 * height is what the words took when last typed, and it hides overflow unless they
 * really spill — so words wrapped past that by a narrower window were clipped with
 * no bar and no wheel to reach them. Width only, because this sets the height.
 */
if (typeof ResizeObserver === 'function') {
  let measuredWidth = 0;
  new ResizeObserver(() => {
    fitPlaceholder();
    if (input.clientWidth === measuredWidth) return;
    autosize(input);
    measuredWidth = input.clientWidth;
  }).observe(input);
}
// `max-height` is in vh, so a shorter window can put them past it with the width unchanged.
window.addEventListener('resize', () => autosize(input));

/**
 * Until when nothing can be sent, or null (UX-024, owner 2026-11-02): every
 * OpenRouter key has used today's free requests and the model in use is a free
 * one (Auto is OpenRouter's free router). A paid model, or another provider,
 * is not held back by it.
 */
function sendBlockedUntil() {
  const until = state.freeOutUntil;
  if (!until || until <= new Date()) return null;
  const model = String(state.model || '');
  return model === 'auto' || model.endsWith(':free') ? until : null;
}

/**
 * Light the send button only when pressing it would do something.
 *
 * A button that is always green stops meaning "ready" and becomes decoration.
 * Grey while there is nothing to send, and green the moment there is, makes the
 * control answer the question you were about to ask it.
 */
/**
 * One button at a time: send, or stop.
 *
 * Both used to sit there together while a turn ran, and the pair asked a
 * question nobody wanted: two similar round buttons side by side, one of which
 * ends the work. The composer already knows which one you mean. With something
 * typed you mean send — queued into the running turn, which is why send stays
 * live mid-run rather than being disabled. With the box empty during a run
 * there is nothing to send, so the only thing that button could be for is stop.
 *
 * The placeholder carries the same fact in words, because a changed glyph is
 * easy to miss: while a turn is running it says what sending will actually do,
 * which is queue rather than send.
 */
function refreshSendState() {
  const ready = input.value.trim().length > 0 || staged.some((f) => f.id);
  const running = !!runHere() || !!composerHook?.busy();
  const blocked = sendBlockedUntil();

  // Empty and working: the button in that corner is stop. Anything else: send.
  const showStop = running && !ready;

  $('send').hidden = showStop;
  $('send').classList.toggle('is-ready', ready && !state.compacting && !blocked && !state.opening);
  $('send').disabled = !ready || !!state.compacting || !!blocked || !!state.opening;
  // A visitor's first send under way (the check, then the door): one at a time.
  if (entering) /** @type {HTMLButtonElement} */ ($('send')).disabled = true;
  // Say what pressing it does now, since mid-run it does not send but queue.
  $('send').title = blocked ? t('composer.blockedFree', { when: localMoment(blocked) }) : running ? t('composer.queue') : t('composer.send');

  $('stop').hidden = !showStop;

  fitPlaceholder(running);
  // The project page's box shares the tray, so a file finishing its upload
  // arms that send button too.
  projectPage.refreshSend();
}

/**
 * Put text in the composer, from anywhere that is not typing.
 *
 * There is one function for this because there were two callers doing it by hand
 * and both had the same bug: setting `.value` from script fires no `input` event,
 * so `refreshSendState` never ran, and the send button stayed grey **and
 * disabled**. Pressing a suggestion appeared to do nothing, then pressing send
 * appeared to do nothing either — which reads as a broken app rather than a
 * missing line of code.
 *
 * Anything that fills the box goes through here.
 */
function setComposerText(text) {
  input.value = String(text ?? '');
  autosize(input);
  refreshSendState();
  input.focus();
  // Put the caret at the end, so typing continues the sentence rather than
  // landing in front of it.
  input.setSelectionRange(input.value.length, input.value.length);
}

input.addEventListener('input', () => {
  autosize(input);
  refreshSendState();
});
// The box starts empty, so the button starts grey. Setting it here rather than
// in the markup keeps one rule for the state instead of two that can disagree.
refreshSendState();

input.addEventListener('keydown', (event) => {
  // Enter sends on desktop; on touch keyboards it should insert a newline.
  const touch = matchMedia('(hover: none)').matches;
  if (event.key === 'Enter' && !event.shiftKey && !touch) {
    event.preventDefault();
    $('composer').requestSubmit();
  }
});

const thread = $('thread');

/** True while the reader is at the end, so new output should follow them down. */
let pinned = true;
/** Where the thread was at the last scroll event — which way it has moved since. */
let lastTop = 0;
thread.addEventListener('scroll', () => {
  const top = thread.scrollTop;
  const gap = thread.scrollHeight - top - thread.clientHeight;
  /*
   * Only the reader moving up lets go of the end. The thread glides by
   * stylesheet, so following the reply down — and the jump button's own glide —
   * passes through a dozen positions far from the end on the way there; read as
   * "they scrolled away", each flashed the button and dropped the following
   * mid-glide (code review, 2026-10-13). Moving down near the end takes it back.
   */
  if (top < lastTop) pinned = gap < 120;
  else if (gap < 120) pinned = true;
  lastTop = top;
  paintJump();
});

/*
 * Show more is somebody starting to read. A short conversation gains a scrollbar
 * when a long message opens, and that change in width is one the observer below
 * answers by following to the end — straight past the message they just opened.
 * Heard on the way down, before the button acts; let go of the end for this
 * layout, then ask where they really are.
 */
thread.addEventListener(
  'click',
  (event) => {
    if (!(/** @type {Element} */ (event.target).closest('.bubble__more'))) return;
    pinned = false;
    requestAnimationFrame(() => {
      pinned = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120;
      paintJump();
    });
  },
  true,
);

/**
 * Back to the newest message: the round button over the composer, the way
 * Claude's works (owner, 2026-10-13).
 *
 * Shown only away from the end — at the end there is nowhere to go, and new
 * output already follows you down (`maybeScroll`); `pinned` decides both, so
 * the button and the following never disagree. While this conversation is
 * still answering it shows three moving dots, so somebody reading further up
 * knows more is arriving below; otherwise the down arrow — and the arrow under
 * the pointer or keyboard focus too (the CSS), because that is when the
 * question is what pressing it will do.
 */
const jump = $('jump');

function paintJump() {
  const working = runningHere || !!runHere() || (!!followingChat && followingChat === state.chatId);
  jump.classList.toggle('is-shown', !pinned);
  jump.classList.toggle('is-working', working);
  const label = t(working ? 'chat.jumpWorking' : 'chat.jumpLatest');
  if (jump.getAttribute('aria-label') !== label) {
    jump.setAttribute('aria-label', label);
    jump.title = label;
  }
}

/*
 * Following again from here, as though they had never scrolled away: the glide
 * down cannot let go of the end (see the scroll listener), anything streaming
 * in meanwhile chases the new end, and scrolling up during it is the reader
 * choosing somewhere else — the same as at any other time.
 */
jump.addEventListener('click', () => {
  pinned = true;
  paintJump();
  // `auto` is the stylesheet's smooth, and instant under reduced motion — the
  // stylesheet turns every smooth scroll off there.
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  thread.scrollTo({ top: thread.scrollHeight, behavior: still ? 'auto' : 'smooth' });
  // The button is about to go. Keyboard focus moves to the conversation it
  // brought them to, rather than falling back to the top of the page.
  if (jump.matches(':focus-visible')) thread.focus({ preventScroll: true });
});

/**
 * Keep the transcript's bottom padding equal to the dock's real height.
 *
 * The composer grows as you type and the approval bar comes and goes, so a
 * fixed number would either hide the newest message behind the box or leave a
 * hole under it. Measuring is the only version that stays right.
 */
{
  const dock = $('dock');
  const main = document.querySelector('.main');

  /**
   * How wide this browser's scrollbar is, so the dock can stop short of it.
   *
   * The dock is painted over the transcript and a classic scrollbar lives
   * inside the transcript's own box, so a dock reaching the right edge covers
   * the thumb — most visibly when the conversation is long, the thumb is short
   * and it is sitting at the bottom, which is precisely when somebody is
   * looking for it. Zero on the overlay scrollbars macOS and phones use, so
   * there is nothing to subtract there and nothing to look wrong.
   */
  const measureScrollbar = () => {
    const width = Math.max(0, Math.round(thread.offsetWidth - thread.clientWidth));
    main.style.setProperty('--sb-w', `${width}px`);
  };

  const observer = new ResizeObserver(() => {
    const follow = pinned;
    main.style.setProperty('--dock-h', `${Math.round(dock.offsetHeight)}px`);
    measureScrollbar();
    // Growing the padding pushes content up; stay at the end if we were there.
    if (follow) thread.scrollTop = thread.scrollHeight;
  });
  observer.observe(dock);
  // And on the thread itself: a conversation that grows past one screen gains a
  // scrollbar, which is a change in width nothing else would notice.
  observer.observe(thread);
  measureScrollbar();
}
function scrollToEnd() {
  pinned = true;
  paintJump();
  requestAnimationFrame(() => thread.scrollTo({ top: thread.scrollHeight }));
}
/**
 * Keep the transcript pinned to the bottom, at most once a frame.
 *
 * Called from six stream handlers, so it ran on every `thinking` and every
 * `text` delta — and reading `scrollHeight` immediately after writing markup
 * forces a synchronous reflow of the whole transcript. Write, read, write, read,
 * per token, on the longest DOM in the app: textbook layout thrash, and it
 * compounded the per-token re-parse in `render.js` rather than merely adding to
 * it.
 *
 * Batched onto the same frame as the repaint, so the measurement happens once,
 * after the DOM has settled, instead of once per token before it has.
 */
let scrollQueued = false;
function maybeScroll(run = null) {
  // A run drawing into a detached stage has nothing to scroll to, and stealing
  // the view for a conversation that is not on screen would be worse than not
  // following at all.
  if (run && !onScreen(run)) return;
  if (!pinned || scrollQueued) return;
  scrollQueued = true;
  const apply = () => {
    scrollQueued = false;
    // Re-checked: the user may have scrolled up in the meantime, and stealing
    // the view back from somebody reading is worse than not following.
    if (pinned) thread.scrollTop = thread.scrollHeight;
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply);
  else setTimeout(apply, 16);
}

/* ── the detail rail ───────────────────────────────────────────── */

const DETAIL_KEY = 'ai-remote:detail';

function setDetail(open) {
  $('app').classList.toggle('is-detail', open);
  $('detail-toggle').setAttribute('aria-expanded', String(open));
  try {
    localStorage.setItem(DETAIL_KEY, open ? '1' : '0');
  } catch {
    /* private browsing refuses storage; the toggle still works this session */
  }
}

$('detail-toggle').addEventListener('click', () => {
  setDetail(!$('app').classList.contains('is-detail'));
});
$('detail-close').addEventListener('click', () => setDetail(false));

try {
  if (localStorage.getItem(DETAIL_KEY) === '1') setDetail(true);
} catch {
  /* no storage, no memory — closed is the right default */
}

/** Auto-open the rail once per run, so closing it stays closed. */
let detailShownForRun = false;
function resetDetailAutoOpen() {
  detailShownForRun = false;
}

/** The plan on screen, normalised — kept so the fold button can redraw it. */
let progressItems = [];
/** The person pressed "N earlier steps": every step shows until they fold it again. */
let progressOpen = false;

/**
 * Show the plan beside the conversation as it is worked through.
 *
 * The same steps still appear inline in the transcript, because that is the
 * record of what happened; this is the live view of where things stand, which
 * is a different question and wants to stay put rather than scroll away.
 *
 * @param {any} steps
 * @param {{ fresh?: boolean }} [options]  `fresh`: another conversation's plan,
 *   which starts folded whatever the last one was doing.
 */
function renderProgress(steps, { fresh = false } = {}) {
  // Normalised here as well as on the server: after a reload the steps come
  // from the call's raw arguments, and a model that marked four steps in
  // progress drew four highlighted rows where the live view had shown one.
  const items = normalisePlan(steps);
  // Opened earlier steps stay open while the same plan ticks over; a new plan starts folded.
  if (fresh || !samePlan(progressItems, items)) progressOpen = false;
  progressItems = items;

  $('progress-empty').hidden = items.length > 0;
  paintProgress();

  // A plan is the assistant saying "this will take a while" — worth showing
  // without being asked, but only the first time, so closing it stays closed.
  if (items.length && !detailShownForRun) {
    detailShownForRun = true;
    setDetail(true);
  }
}

const FOLD_CHEVRON =
  '<svg class="pfold__chev" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>';

/**
 * Draw the plan as Claude's panel does (owner, 2026-11-09): a line down the marks
 * so it is plain where the run is, the step it is on, the two before it and what
 * is still to come; earlier steps behind "N earlier steps". Which steps show is
 * plan-window.js's to decide.
 */
function paintProgress() {
  const items = progressItems;
  const list = $('progress-steps');
  const view = planWindow(items, progressOpen);

  // This rail rewrites itself as the work moves and said nothing to a screen
  // reader. Announced politely so the current step is read when it changes
  // without cutting across whatever is already being spoken.
  list.setAttribute('aria-live', 'polite');

  // The step being worked on carries its detail, so the rail says what "Read
  // chapter 2" actually involves; the rest keep it for the tooltip.
  list.innerHTML = items
    .slice(view.start)
    .map((s) => planItemHtml(s, { withDetail: s.status === 'in_progress' }))
    .join('');

  const fold = $('progress-fold');
  fold.hidden = !view.earlier;
  fold.setAttribute('aria-expanded', String(progressOpen));
  fold.innerHTML = progressOpen
    ? `<span>${escapeHtml(t('progress.hideEarlier'))}</span>${FOLD_CHEVRON}`
    : `<span>${escapeHtml(t(view.earlier === 1 ? 'progress.earlierOne' : 'progress.earlier', { n: view.earlier }))}</span>${FOLD_CHEVRON.replace('class="pfold__chev"', 'class="pfold__chev pfold__chev--up"')}`;

  // "Step 2 of 7": where the run is, as Claude says it. Was "1/7" — the steps
  // done, which read as the step being worked on and was one behind it.
  $('progress-count').textContent = items.length ? t('progress.stepOf', { step: view.current + 1, total: items.length }) : '';
}

$('progress-fold').addEventListener('click', () => {
  const list = $('progress-steps');
  const from = list.offsetHeight;
  progressOpen = !progressOpen;
  paintProgress();
  slideProgress(list, from);
});

/**
 * Let the list grow or shrink to its new height instead of jumping. The rows that
 * come and go are the earlier ones, at the top, so the list is bottom-aligned while
 * it moves: the rows that stay keep their place against the bottom edge and the
 * earlier ones are uncovered above them. Inline height is cleared afterwards so the
 * list is back to plain content height, as it was before the slide.
 *
 * @param {HTMLElement} list
 * @param {number} from  its height before the repaint
 */
function slideProgress(list, from) {
  const to = list.scrollHeight;
  if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  list.classList.add('is-sliding');
  list.style.height = `${from}px`;
  list.style.opacity = '0.4';
  void list.offsetHeight; // commit the start, so the next values are a change and not the first state
  list.style.height = `${to}px`;
  list.style.opacity = '1';
  const done = () => {
    list.classList.remove('is-sliding');
    list.style.height = '';
    list.style.opacity = '';
    list.removeEventListener('transitionend', onEnd);
    clearTimeout(timer);
  };
  const onEnd = (e) => {
    if (e.target === list && e.propertyName === 'height') done();
  };
  list.addEventListener('transitionend', onEnd);
  // A transition cancelled by the panel being hidden never ends; do not leave the height pinned.
  const timer = setTimeout(done, 400);
}

function openSidebar() {
  $('app').classList.add('is-open');
  $('scrim').hidden = false;
}
function closeSidebar() {
  $('app').classList.remove('is-open');
  $('scrim').hidden = true;
}
$('sidebar-open').addEventListener('click', openSidebar);
$('sidebar-close').addEventListener('click', closeSidebar);
$('scrim').addEventListener('click', closeSidebar);

/* ── collapsing the sidebar to a rail ──────────────────────────── */

const RAIL_KEY = 'ai-remote:rail';

function setRail(collapsed) {
  $('app').classList.toggle('is-rail', collapsed);

  // Open, the header's own button does the closing and the logo goes back to
  // being a logo — disabled rather than merely unstyled, so it cannot be
  // clicked or tabbed to while it looks inert.
  //
  // Collapsed, the rail has no header edge to hang a button on, so the mark
  // takes the job back. `aria-label` but deliberately no `title` there: the
  // native tooltip appears below the cursor a moment later, a second and
  // differently-placed explanation of a control that already explains itself by
  // swapping in the panel glyph the instant you point at it.
  const toggle = $('sidebar-toggle');
  toggle.disabled = !collapsed;
  if (collapsed) {
    toggle.setAttribute('aria-label', t('action.expandMenu'));
    toggle.setAttribute('aria-expanded', 'false');
  } else {
    // Not a control in this state; leaving the words on it would have a screen
    // reader announce a collapse button that is not the one you can press.
    toggle.removeAttribute('aria-label');
    toggle.removeAttribute('aria-expanded');
  }

  try {
    localStorage.setItem(RAIL_KEY, collapsed ? '1' : '0');
  } catch {
    // Private browsing refuses storage; the toggle still works for this session.
  }
}

const toggleRail = () => setRail(!$('app').classList.contains('is-rail'));
$('sidebar-toggle').addEventListener('click', toggleRail);
$('sidebar-collapse').addEventListener('click', toggleRail);

// Restore before anything paints, so it does not visibly snap shut on load.
try {
  // Called either way, not only when collapsed. It is what sets the toggle's
  // label and expanded state, so skipping it in the ordinary case left the
  // control unnamed to a screen reader for the whole session.
  setRail(localStorage.getItem(RAIL_KEY) === '1');
} catch {
  setRail(false); // no storage, no memory — expanded is the right default
}

/* ── searching conversations ───────────────────────────────────── */

const searchDialog = $('search');
let searchDebounce = null;

/** The stored body is JSONB, so trim it back to something readable. */
function snippetAround(raw, query) {
  if (!raw) return '';
  const text = String(raw)
    .replace(/\\n/g, ' ')
    .replace(/[{}[\]"]/g, ' ')
    .replace(/\b(id|role|type|text|content|seq)\b\s*:/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return text.slice(0, 140);
  return `${at > 30 ? '…' : ''}${text.slice(Math.max(0, at - 30), at + 110)}…`;
}

let searches = 0;
async function runSearch() {
  const query = $('search-input').value.trim();
  const results = $('search-results');
  $('search-clear').hidden = !query;

  if (query.length < 2) {
    searches += 1;
    results.innerHTML = `<p class="hint">${escapeHtml(t('search.tooShort'))}</p>`;
    return;
  }

  results.innerHTML = `<p class="hint">${escapeHtml(t('search.searching'))}</p>`;
  // Answers can arrive out of order; only the newest query's may draw.
  const mine = ++searches;
  let chats;
  try {
    ({ chats } = await api.searchChats(query));
  } catch (err) {
    if (mine === searches) results.innerHTML = `<p class="hint">${escapeHtml(err.message)}</p>`;
    return;
  }
  if (mine !== searches) return;

  if (!chats.length) {
    results.innerHTML = `<p class="hint">${escapeHtml(t('search.noMatch', { query }))}</p>`;
    return;
  }

  results.innerHTML = chats
    .map((c) => {
      const snippet = snippetAround(c.snippet, query);
      return `<button class="model-card" data-chat="${escapeHtml(c.id)}" type="button">
        <span class="model-card__main">
          <span class="model-card__name">${escapeHtml(c.title || t('chat.untitled'))}</span>
          ${snippet ? `<span class="model-card__meta">${escapeHtml(snippet)}</span>` : ''}
        </span>
      </button>`;
    })
    .join('');

  for (const btn of results.querySelectorAll('[data-chat]')) {
    btn.addEventListener('click', () => {
      searchDialog.close();
      openChat(btn.dataset.chat);
    });
  }
}

$('open-search').addEventListener('click', () => {
  closeSidebar();
  searchDialog.showModal();
  $('search-input').value = '';
  $('search-clear').hidden = true;
  $('search-results').innerHTML = `<p class="hint">${escapeHtml(t('search.lede'))}</p>`;
  // Opening the on-screen keyboard the instant a sheet appears is jarring on a
  // phone, so only autofocus where there is a real keyboard.
  if (!matchMedia('(hover: none)').matches) $('search-input').focus();
});

$('search-input').addEventListener('input', () => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(runSearch, 200);
});

$('search-clear').addEventListener('click', () => {
  $('search-input').value = '';
  $('search-input').focus();
  runSearch();
});

$('open-projects').addEventListener('click', () => {
  closeSidebar();
  gotoShelf('projects');
});

wireCopyButtons(document.body);
wireMedia(document.body);

/**
 * Scrollbars that show themselves only while they are being used.
 *
 * The CSS hides the thumb at rest and shows it on hover; this adds the other
 * half — visible while the region is actually moving, gone a moment after it
 * stops. That is what makes it disappear when you reach the end of the
 * transcript and let go, instead of leaving a grey stripe down a dark page for
 * as long as the pointer happens to be over the text.
 *
 * `passive`, because this only ever adds a class and must never be a reason a
 * scroll janks.
 */
for (const region of document.querySelectorAll('.scroll-quiet')) {
  let idle = null;
  region.addEventListener(
    'scroll',
    () => {
      region.classList.add('is-scrolling');
      clearTimeout(idle);
      idle = setTimeout(() => region.classList.remove('is-scrolling'), 700);
    },
    { passive: true },
  );
}

boot().catch((err) => {
  // Refused for being a guest's (guest mode turned off as the page started): the page that says so, never this one.
  // Anything else stays as below: the app could not start at all, so there is nothing to show in its place, and saying
  // what went wrong is what boot-watch.js waits for (test/ui.test.mjs pins that the watchdog does not talk over it).
  if (isGuestCode(err?.code)) {
    onGuestRefusal(err);
    return;
  }
  /**
   * `textContent`, not `innerHTML`.
   *
   * This replaces the entire document, so anything that reached the message
   * would run with the session's full authority — and the message is not ours:
   * it can carry text from a server response. A failure page is the worst place
   * in the app to be lenient about markup, and it was the last unescaped sink
   * left in it.
   */
  const pre = document.createElement('pre');
  pre.style.padding = '24px';
  pre.style.color = '#ff6b6b';
  pre.textContent = err?.message || String(err);
  document.body.replaceChildren(pre);
});

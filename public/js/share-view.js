/**
 * A conversation shared by link, drawn read-only.
 *
 * The same renderer the app uses — so a shared answer looks exactly like the
 * one its owner saw, charts, cards and file tiles included — with no composer.
 * Files are fetched through the share cookie the data request sets (see
 * server/routes/chatShare.js); a tile opens its file in a new tab.
 *
 * To carry the conversation on: signed out, sign in first (the app picks the
 * link up again afterwards); signed in, it is copied into your account and
 * opened there. The owner of the conversation is simply taken to it.
 */
import { t, applyI18n, currentLanguage } from './i18n.js';
import { userMessage, assistantMessage, settleHeldDrawings, stopNote } from './render.js';
import { showStoredPasted } from './pasted.js';

const $ = (id) => document.getElementById(id);
const token = new URLSearchParams(location.search).get('t') || '';

applyI18n();

/**
 * To the app to sign in, with this conversation to be carried on afterwards.
 *
 * The token is written into this tab first, under the key the app reads
 * (`CONTINUE_KEY` in app.js). That is what tells the app a person pressed this
 * button: a bare `/?continue=` link anybody can write arrives without it, and
 * is shown after sign-in rather than copied (SEC-050).
 */
function signInToCarryOn() {
  try {
    sessionStorage.setItem('ephapse:continue-shared', token);
  } catch {
    /* no storage: after signing in they are shown the conversation and press again */
  }
  location.href = `/?continue=${encodeURIComponent(token)}`;
}

/** Carry on: copy into this account (or open one's own), then go there. */
async function carryOn(button) {
  button.disabled = true;
  try {
    const res = await fetch(`/api/shared-chat/${encodeURIComponent(token)}/fork`, {
      method: 'POST',
      headers: { 'X-Language': currentLanguage() },
    });
    if (res.status === 401) {
      signInToCarryOn();
      return;
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    location.href = `/?chat=${encodeURIComponent(body.chatId)}`;
  } catch (err) {
    button.disabled = false;
    $('share-note').textContent = String(err.message || err);
  }
}

async function show() {
  const res = await fetch(`/api/shared-chat/${encodeURIComponent(token)}`, { headers: { 'X-Language': currentLanguage() } }).catch(() => null);
  const thread = $('share-thread');
  const status = $('share-status');
  if (!res || !res.ok) {
    thread.replaceChildren(Object.assign(document.createElement('p'), { className: 'sharepage__loading', textContent: t('sharechat.gone') }));
    $('share-title').textContent = t('sharechat.goneTitle');
    thread.setAttribute('aria-busy', 'false');
    status.textContent = t('sharechat.gone');
    return;
  }
  const data = await res.json();
  document.title = `${data.title} · Ephapse`;
  $('share-title').textContent = data.title || t('sharechat.untitled');
  const when = data.sharedAt ? new Date(data.sharedAt).toLocaleString(currentLanguage(), { dateStyle: 'medium', timeStyle: 'short' }) : '';
  $('share-meta').textContent = t('sharechat.meta', { when });

  const results = new Map();
  // A step that read the owner's own data comes with its result left out (see
  // publicTranscript); it says so in the visitor's language instead of "no output".
  for (const m of data.messages) {
    if (m.role !== 'tool') continue;
    for (const r of m.results || []) results.set(r.toolCallId, r.hidden ? { ...r, content: t('sharechat.hidden') } : r);
  }
  thread.replaceChildren();
  for (const m of data.messages) {
    if (m.role === 'user') thread.append(userMessage(m.text, m.attachments || [], m.id, m.createdAt));
    // A key card (Task 5c) is the owner's to act on, and nothing to read in a shared copy.
    else if (m.role === 'assistant' && !m.needKey) {
      const turn = assistantMessage();
      thread.append(turn.node);
      turn.hydrate(m, results);
      // Its provider broke off, and nothing has been said since: read as it is, and not as a whole answer.
      if (m.cutOff && m === data.messages.at(-1)) thread.append(stopNote('cut_off', t('sharechat.cutOff')));
    }
  }
  // A shared copy is finished: a drawing held back for a redraw that never came is shown.
  settleHeldDrawings(thread);
  // Reading only: the copy and edit controls belong to the owner's app.
  for (const node of thread.querySelectorAll('.msg__action[data-act="edit"], .filecard__btn[data-no-open]')) node.remove();
  thread.setAttribute('aria-busy', 'false');
  status.textContent = t('sharechat.loaded', { title: data.title || t('sharechat.untitled') });

  const go = $('share-go');
  const viewer = data.viewer || {};
  go.textContent = viewer.isOwner ? t('sharechat.openOwn') : viewer.signedIn ? t('sharechat.carryOn') : t('sharechat.signIn');
  $('share-note').textContent = viewer.isOwner ? t('sharechat.ownerNote') : viewer.signedIn ? t('sharechat.copyNote') : t('sharechat.signInNote');
  go.addEventListener('click', () => {
    if (!viewer.signedIn) {
      signInToCarryOn();
      return;
    }
    carryOn(go);
  });
  $('share-foot').hidden = false;
}

// A file tile or card opens the file itself, in a new tab.
document.addEventListener('click', (event) => {
  const target = /** @type {HTMLElement} */ (event.target);
  // A long paste opens where it can be read, the way it does in the conversation.
  const pasted = /** @type {HTMLElement|null} */ (target.closest?.('[data-pasted]'));
  if (pasted) {
    event.preventDefault();
    showStoredPasted(pasted.dataset.pasted);
    return;
  }
  const file = target.closest?.('[data-file]');
  if (!file || target.closest('a[download], [data-no-open]')) return;
  event.preventDefault();
  window.open(`/api/attachments/${encodeURIComponent(/** @type {HTMLElement} */ (file).dataset.file)}`, '_blank', 'noopener');
});

show();

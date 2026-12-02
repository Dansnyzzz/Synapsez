import { t, currentLanguage } from './i18n.js';
import { escapeHtml } from './markdown.js';
import { GUIDES, NAMES } from './key-guides.js';
import { createKeyRows } from './onboarding-keys.js';

// The chat's key card (Task 5c, owner 2026-11-30): nothing the account can run is left to answer, so the card says why in
// one line that never names the provider that failed, and offers another provider's key: a button to its page, its steps
// in the docs, a box to paste it into (the guide's own boxes, `createKeyRows`), and Continue. Nothing runs on its own: a
// key that checks out makes Continue the button to press. A card that is not the conversation's last word, or that a turn
// nobody can paste into ended on, is its first line alone.

// The reasons a card is drawn for; anything else reads as the provider not answering.
export const CANT_RUN_REASONS = new Set(['no_key', 'no_credit', 'out', 'down', 'gone']);
let drawn = 0;
// Each live card's way to put its controls away (`retire`), by the card.
const RETIRING = new WeakMap();

/**
 * A card a later turn has passed by keeps only its title, the reason, as the record of why (fix round 1, item 2): its
 * Continue would run from the conversation's end, not from where it stands. Its boxes stop listening, and the line, the
 * links, the boxes and Continue go. A card already retired, or one drawn without controls, is left as it is.
 *
 * @param {Element} card
 */
export function retire(card) {
  RETIRING.get(card)?.();
}

/**
 * @param {{ reason: string, provider: string | null, active: boolean, addKey: (provider: string, key: string) => Promise<any>,
 *   onContinue: (follow: string | null) => boolean | void, guest?: boolean, onSignUp?: () => void }} about
 *   `active`: the controls are drawn (the conversation's last word, and a page to paste in); `onContinue` gets the provider of
 *   the key kept here, or null, and returns false when nothing could start. `guest`: a guest's card (1.36.0, the server's
 *   `need_key { guest: true }`, or a guest's page drawing a kept one): a guest has no keys, so it is told to sign up free
 *   or try again later, its one try given back, with no box to paste into; `onSignUp` is its button.
 * @returns {HTMLElement}
 */
export function keyCard({ reason, provider, active, addKey, onContinue, guest = false, onSignUp = () => {} }) {
  drawn += 1;
  const id = `keycard-${drawn}`;
  const card = document.createElement('div');
  card.className = 'keycard';
  card.setAttribute('role', 'group');
  card.setAttribute('aria-labelledby', `${id}-title`);
  card.dataset.reason = reason;
  const title = `<p class="keycard__title" id="${id}-title">${escapeHtml(t(`needKey.title.${CANT_RUN_REASONS.has(reason) ? reason : 'down'}`))}</p>`;
  if (guest) {
    card.innerHTML = active
      ? `${title}
        <p class="keycard__add">${escapeHtml(t('needKey.guest'))}</p>
        <div class="keycard__do"><button type="button" class="btn btn--primary" data-keycard-signup>${escapeHtml(t('guest.signUp'))}</button></div>`
      : title;
    card.querySelector('[data-keycard-signup]')?.addEventListener('click', () => onSignUp());
    RETIRING.set(card, () => {
      RETIRING.delete(card);
      for (const done of card.querySelectorAll('.keycard__add, .keycard__do')) done.remove();
    });
    return card;
  }
  const guide = provider && Object.hasOwn(GUIDES, provider) ? GUIDES[provider] : null;
  if (!guide || !active) {
    card.innerHTML = title;
    return card;
  }
  const name = NAMES[provider];
  // "an OpenRouter key", "a Runcrate key": the article goes with the name.
  const an = /^[AEIOU]/i.test(name);
  // "(free, about a minute)" only where the provider's facts say its key gives free models (key-guides.js `free`).
  const add = guide.free ? (an ? 'needKey.addAn' : 'needKey.add') : an ? 'needKey.addPlainAn' : 'needKey.addPlain';
  card.innerHTML = `${title}
    <p class="keycard__add" id="${id}-add">${escapeHtml(t(add, { provider: name }))}</p>
    <div class="keycard__do">
      <a class="btn btn--primary" href="https://${escapeHtml(guide.url)}" target="_blank" rel="noopener" data-keycard-get>${escapeHtml(t(an ? 'needKey.getAn' : 'needKey.get', { provider: name }))}</a>
      <a class="btn btn--ghost" href="/docs/keys/${escapeHtml(provider)}.html${currentLanguage() === 'en' ? '#en' : ''}" target="_blank" rel="noopener" data-keycard-steps>${escapeHtml(t('needKey.steps'))}</a>
    </div>
    <ul class="onbk__keys keycard__keys" data-key-rows></ul>
    <div class="keycard__go"><button type="button" class="btn btn--ghost" data-keycard-continue>${escapeHtml(t('chat.continue'))}</button></div>
    <p class="sr-only" role="status" aria-live="polite" data-keycard-live></p>`;
  /** The provider of the key kept here, which Continue follows. @type {string | null} */
  let follow = null;
  const live = /** @type {HTMLElement} */ (card.querySelector('[data-keycard-live]'));
  const keys = createKeyRows({
    provider: () => provider,
    addKey,
    prefix: id,
    describedBy: `${id}-add`,
    // Numbered as the guide numbers its boxes, so the kept one and the new blank one have names of their own.
    label: (n) => t('needKey.paste', { n }),
    announce: (text) => {
      live.textContent = '';
      setTimeout(() => {
        live.textContent = text;
      }, 60);
    },
    onSaved: (saved) => {
      if (saved?.kind === 'provider' && saved.id) follow = saved.id;
      // A key that checks out: Continue is the thing to press now, and getting a key no longer is.
      if (follow) {
        card.querySelector('[data-keycard-continue]')?.classList.replace('btn--ghost', 'btn--primary');
        card.querySelector('[data-keycard-get]')?.classList.replace('btn--primary', 'btn--ghost');
      }
      keys.paint();
    },
  });
  keys.attach(card);
  keys.paint();
  RETIRING.set(card, () => {
    RETIRING.delete(card);
    keys.detach();
    for (const done of card.querySelectorAll('.keycard__add, .keycard__do, .keycard__keys, .keycard__go')) done.remove();
  });
  card.querySelector('[data-keycard-continue]')?.addEventListener('click', () => {
    if (onContinue(follow) === false) return;
    // Pressed once: what it offered is done with, and its first line stays as the record of why.
    retire(card);
  });
  return card;
}

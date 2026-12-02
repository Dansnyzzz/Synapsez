import { t, localeTag } from './i18n.js';
import { escapeHtml } from './markdown.js';

// Settings → Administration → Guests (1.36.0, Task 8; server/guests.js, GET/PUT /api/admin/guests): whether people may
// try Ephapse without an account, as the server's settings say or as an administrator chose over them, at once, on
// every instance; and the day so far. For administrators who manage people or the free allowances (`users` or
// `free_tier`); the route checks it again. Each change is in the security record (`guest_mode_changed`).
//
// Three choices, as the route takes them: null follows the server's settings (GUEST_MODE with the check's two keys),
// true and false override them. Without the check's keys nothing can let a guest in, so guests stay off whatever is
// chosen, and the panel says so.

/** @type {Array<[string, boolean | null]>} */
const CHOICES = [
  ['settings', null],
  ['on', true],
  ['off', false],
];

const count = (n) => Number(n || 0).toLocaleString(localeTag());

/**
 * @param {HTMLElement} host
 * @param {{ api: { adminGuests: () => Promise<any>, setGuestMode: (on: boolean | null) => Promise<any> }, toast: (text: string, kind?: string) => void }} deps
 */
export function createGuestSwitch(host, { api, toast }) {
  /** What the server last said, to go back to if a change is refused. */
  let shown = null;
  let saving = false;

  function draw(now) {
    shown = now;
    const picked = now.choice === true ? 'on' : now.choice === false ? 'off' : 'settings';
    const today = now.today || {};
    const limits = now.limits || {};
    const share = `${Math.round(Number(limits.allGuestsShare || 0) * 100)}%`;
    const radios = CHOICES.map(([value]) => {
      const label = value === 'settings' ? t('guestAdmin.settings', { state: t(now.settings ? 'guestAdmin.stateOn' : 'guestAdmin.stateOff') }) : t(`guestAdmin.${value}`);
      return `<label class="guestadmin__choice"><input type="radio" name="guest-mode" value="${value}"${value === picked ? ' checked' : ''} /> <span>${escapeHtml(label)}</span></label>`;
    }).join('');
    host.innerHTML = `
      <fieldset class="guestadmin">
        <legend class="srow__label">${escapeHtml(t('guestAdmin.legend'))}</legend>
        ${radios}
      </fieldset>
      <p class="hint guestadmin__state" role="status">${escapeHtml(t(now.on ? 'guestAdmin.onNow' : 'guestAdmin.offNow'))}</p>
      ${now.turnstile ? '' : `<p class="hint guestadmin__warn">${escapeHtml(t('guestAdmin.noCheck'))}</p>`}
      <p class="hint">${escapeHtml(t('guestAdmin.limits', { perIp: count(limits.perIpDay) }))}</p>
      <p class="hint">${escapeHtml(t('guestAdmin.today', { messages: count(today.messages), limit: count(today.limit), share, capacity: count(today.capacity) }))}</p>
      <p class="hint">${escapeHtml(t('guestAdmin.refused', { check: count(today.refusedTurnstile), cap: count(today.refusedCap) }))}</p>
      ${today.guests == null ? '' : `<p class="hint">${escapeHtml(t('guestAdmin.kept', { n: count(today.guests) }))}</p>`}`;
  }

  host.addEventListener('change', async (event) => {
    const radio = /** @type {HTMLInputElement} */ (event.target);
    if (radio.name !== 'guest-mode' || saving) return;
    const on = CHOICES.find(([value]) => value === radio.value)?.[1];
    if (on === undefined) return;
    saving = true;
    try {
      draw(await api.setGuestMode(on));
      // Drawn afresh: the choice just made keeps the focus, where the person was.
      /** @type {HTMLInputElement | null} */ (host.querySelector(`[name="guest-mode"][value="${radio.value}"]`))?.focus();
    } catch (err) {
      toast(err.message, 'error');
      if (shown) draw(shown);
    } finally {
      saving = false;
    }
  });

  return {
    async load() {
      try {
        draw(await api.adminGuests());
      } catch (err) {
        host.innerHTML = `<p class="hint">${escapeHtml(err.message || t('guestAdmin.failed'))}</p>`;
      }
    },
  };
}

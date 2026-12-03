import { t, applyI18n, currentLanguage } from './i18n.js';
import { escapeHtml } from './markdown.js';
import { createKeyGuide, providerOfModel, NAMES } from './onboarding-keys.js';
import { openClip, FULL_ICON } from './gallery.js';
import { FACT_OF } from './provider-facts.js';
import { modelCard, priceLine } from './models.js';

/**
 * The guide a new account is shown once, opened again from the account menu's "Quick start"
 * (rebuilt 2026-10-20; the key first, 2026-11-30).
 *
 * Built for somebody who is not a developer, and kept a quick start (owner, 2026-11-30:
 * "tiện lợi, dễ dàng, dễ dùng"): each step a short title, a sentence or two and one obvious
 * thing to press, with what is ready already chosen, so the fast way through is one press a
 * step. The detail is in the docs at /docs/, behind each step's "Read more →". In this order:
 *
 *   1. an API key: which provider, with the one the administrators' suggestion runs on marked
 *      "Suggested" and opened first, then every step from its page to the key pasted here
 *      (onboarding-keys.js). Getting the key is what to press, until one checks out: then it
 *      is Continue. Nothing moves on by itself;
 *   2. the model, picked for the keys step 1 left: the server's suggestion for them
 *      (recommend.js suggestionFor), so the administrators' own free and paid choices, a paid
 *      one only through a provider whose key says it has credit; CoArena's too since 1.36.1. It
 *      opens already chosen, marked "Suggested", and is taken only when Continue is pressed;
 *   3. what this is; 4. the cloud computer; 5. the five levels of freedom; 6. Automations and
 *      the Bot page; 7. one real task. A sentence each, its clip and "Read more →".
 *
 * **Every sentence is true of this app** (owner, 2026-10-20: "minh bạch, chính xác, thực tế
 * 100%"). The facts it states are pinned to the code in test/features.
 *
 * Steps 1 and 2 are done here rather than shown. The others have a short clip recorded from
 * the app itself, an illustration and never the only place something is said. Only the
 * current step's clip plays, it can always be paused (WCAG 2.2.2), and with reduced motion
 * it waits to be asked.
 *
 * Three rules:
 *
 *   **No skipping past the key and the model** (owner, 2026-11-30: so nobody presses Skip by
 *   mistake and starts with neither): no Skip on steps 1 and 2, and Escape does not close them.
 *   Back and Continue always work there, and Continue needs no key, so nobody is held. From
 *   step 3 on, Skip and Escape close it, and closed means closed.
 *   **Never over a question**: the model announcement is also a modal.
 *   **Focus goes back where it came from** when it closes.
 */

const TOTAL = 7;

// The order of the steps (owner, 2026-11-30). Each step's words are the strings numbered as
// they were first written, onb.<n>.*, so a string keeps its name when the order changes.
const ORDER = [2, 3, 1, 4, 5, 6, 7];
// The steps nobody skips: the key and the model.
const FIRST = 2;

// Each watched step's clip (npm run onboarding:record), by step, named for what it shows, so
// the docs can use the same files: public/onboarding/{vi,en}/<name>.mp4.
const CLIPS = { 3: 'search', 4: 'computer', 5: 'autonomy', 6: 'automations', 7: 'first-task' };
// Where each introduction's detail lives: its page in public/docs/.
const READ_MORE = { 3: 'index', 4: 'features/computer', 5: 'features/chat', 6: 'features/bots', 7: 'features/chat' };

const PLAY_ICON =
  '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M6 4.5v11l9-5.5z" fill="currentColor"/></svg>';
const PAUSE_ICON =
  '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M5.5 4.5h3v11h-3zM11.5 4.5h3v11h-3z" fill="currentColor"/></svg>';

// A docs page in the interface's language: the English half is the page's #en.
const docsHref = (path) => `/docs/${path}.html${currentLanguage() === 'en' ? '#en' : ''}`;

// A note the docs print as a sentence of its own: the locale has it without its capital and full stop.
const sentence = (key) => {
  const text = t(key);
  return /[.!?]$/.test(text) ? text : `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
};

/**
 * @param {{
 *   providers: () => Record<string, { configured?: boolean, own?: boolean, shared?: boolean, keys?: any[] }>,
 *   policies?: () => { id: string, label: string, hint: string }[],
 *   defaultPolicy?: string,
 *   recommended: () => any,
 *   suggestion: () => any,
 *   newestFree?: () => string | null,
 *   currentModel: () => string,
 *   models: (params: Record<string, any>) => Promise<{ models?: any[], builtin?: any[] }>,
 *   addKey: (provider: string, key: string) => Promise<any>,
 *   useModel: (id: string) => Promise<any> | void,
 *   onTryPrompt: (text: string) => void,
 *   onFinish: () => void,
 *   passed?: () => boolean,
 *   onPassed?: () => void,
 *   guest?: () => boolean,
 *   onSignUp?: () => void,
 * }} deps
 *   `guest`: the account is a guest (1.36.0), whose key step is the way to an account (`onSignUp`) instead of boxes.
 *   `newestFree`: the provider whose newest free model the account runs until it picks one, where nothing suggested runs
 *   on its keys (settings.js getPrefs `newestFreeOf`), or null.
 */
export function createOnboarding({ providers, addKey, useModel, recommended, suggestion, newestFree = () => null, currentModel, models, onTryPrompt, onFinish, policies = () => [], defaultPolicy = 'auto', passed = () => false, onPassed = () => {}, guest = () => false, onSignUp = () => {} }) {
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('onboarding'));
  const stepLabel = document.getElementById('onb-step');
  const steps = document.getElementById('onb-steps');
  const media = document.getElementById('onb-media');
  const video = /** @type {HTMLVideoElement} */ (document.getElementById('onb-video'));
  const play = document.getElementById('onb-play');
  const body = document.getElementById('onb-body');
  const back = document.getElementById('onb-back');
  const next = document.getElementById('onb-next');
  const skip = document.getElementById('onb-skip');
  // Full size, in the lightbox: made here rather than in the page, so a page still cached
  // from before has the button too.
  const full = document.createElement('button');
  full.type = 'button';
  full.className = 'onb__full';
  full.innerHTML = FULL_ICON;
  media.append(full);

  let step = 1;
  /** The person paused the clip: it stays paused from step to step until they play it. */
  let paused = false;
  /** Clips that would not load, so coming back to their step does not show an empty frame. */
  const broken = new Set();
  /**
   * What had focus when it opened: the account button the menu entry was pressed from, or
   * Settings' button, to go back to when it closes.
   * @type {HTMLElement | null}
   */
  let returnTo = null;
  // The providers whose key was kept on step 1 since the guide opened, the last one last.
  let added = [];
  // The model pressed on step 2, or null for the one picked. Taken only on Continue.
  let chosen = null;
  // What step 2 asked the library: a paid model's price, a provider's own free models.
  const looked = new Map();
  // Step 2 passed with Continue, in this opening or an earlier one (the account's prefs.guidePassed): until
  // then the tabs past it are shut, so nobody reaches Skip without the key and the model (fix round 1, C).
  let passedModel = false;
  const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const part = () => ORDER[step - 1];

  const status = () => providers() || {};
  // A key of the account's own, anywhere. Step 1's "done" turns on this; a deployment's shared key is not one.
  const ownKey = () => Object.values(status()).some((p) => p?.own);
  // This account may ride a key the deployment shares, so a free model answers with no key of its own: only a guest, an
  // administrator or a paid plan (settings.js providerStatus, which asks sharedModelKeys.js). For anyone else no provider is shared.
  const sharedKey = () => Object.values(status()).some((p) => p?.shared);

  const keyGuide = createKeyGuide({
    providers,
    recommended,
    addKey,
    onSaved: (saved) => {
      if (saved?.kind === 'provider' && saved.id) added = [...added.filter((id) => id !== saved.id), saved.id];
      // A new key can change what is picked: what was pressed before it no longer stands.
      chosen = null;
      render();
    },
  });

  const p = (key, className = '', vars = undefined) => `<p${className ? ` class="${className}"` : ''}>${escapeHtml(t(key, vars))}</p>`;
  const readMore = (path) => `<p class="onb__more"><a href="${docsHref(path)}" target="_blank" rel="noopener" data-read-more="${path}">${escapeHtml(t('onb.readMore'))}</a></p>`;
  const tag = () => `<span class="onb__tag">${escapeHtml(t('onb.suggested'))}</span>`;
  const nameOf = (model) => (model.id === 'auto' ? t('models.autoName') : model.label || model.id);
  // Step 2's button for a model, drawn afresh: focus to it.
  const focusModel = (id) => [.../** @type {NodeListOf<HTMLElement>} */ (body.querySelectorAll('[data-use-model], .onb__own [data-model]'))].find((b) => (b.dataset.useModel || b.dataset.model) === id)?.focus();

  /**
   * The seven steps by name: a way to jump as well as a sense of how far there is to go. A short
   * name each, which is the button's name, so "click Autonomy" finds it by voice (WCAG 2.5.3); the
   * full title heads the step below, and is the button's description on hover.
   */
  function paintSteps() {
    const kept = steps.scrollLeft;
    steps.innerHTML = ORDER.map((n, i) => {
      const at = i + 1;
      const state = at === step ? ' is-current' : at < step ? ' is-done' : '';
      const locked = at > FIRST && !passedModel;
      return `<li class="onb__dot${state}"><button type="button" data-step="${at}"${at === step ? ' aria-current="step"' : ''}${locked ? ' disabled' : ''} title="${escapeHtml(locked ? t('onb.locked') : t(`onb.${n}.title`))}">
        <span class="onb__dot-n" aria-hidden="true">${at < step ? '✓' : at}</span><span class="onb__dot-label">${escapeHtml(t(`onb.${n}.tab`))}</span></button></li>`;
    }).join('');
    // Repainting the row put it back at the start; the person had it somewhere else.
    steps.scrollLeft = kept;
    showCurrentTab();
  }

  /**
   * Scroll the row so the current tab is whole, with a little of its neighbours showing that
   * there are more. Done by hand: `scrollIntoView` would also move the sheet itself.
   */
  function showCurrentTab() {
    const tab = /** @type {HTMLElement | null} */ (steps.querySelector('.is-current'));
    if (!tab) return;
    const room = 28;
    const left = tab.offsetLeft - room;
    const right = tab.offsetLeft + tab.offsetWidth + room - steps.clientWidth;
    const to = steps.scrollLeft > left ? left : steps.scrollLeft < right ? right : steps.scrollLeft;
    if (Math.abs(to - steps.scrollLeft) > 1) steps.scrollTo({ left: Math.max(0, to), behavior: still() ? 'auto' : 'smooth' });
    fadeEdges();
  }

  /** The soft fade at an edge says there is more that way; it goes when there is not. */
  function fadeEdges() {
    const max = steps.scrollWidth - steps.clientWidth;
    steps.classList.toggle('has-before', steps.scrollLeft > 1);
    steps.classList.toggle('has-after', steps.scrollLeft < max - 1);
  }

  /** This step's clip, in the interface's language; its still frame shows at once. */
  function paintMedia() {
    // Done here rather than watched, so there is nothing to show above them.
    if (!CLIPS[step]) {
      video.pause();
      media.hidden = true;
      paintLayout();
      return;
    }
    const lang = currentLanguage() === 'vi' ? 'vi' : 'en';
    const clip = `/onboarding/${lang}/${CLIPS[step]}`;
    media.hidden = broken.has(clip);
    paintLayout();
    if (video.dataset.clip !== clip) {
      video.dataset.clip = clip;
      video.poster = `${clip}.jpg`;
      // H.264 in an MP4: it plays on iOS Safari too, where WebM does not reliably.
      video.src = `${clip}.mp4`;
    }
    const n = part();
    video.setAttribute('aria-label', t('onb.video.label', { title: t(`onb.${n}.title`) }));
    full.setAttribute('aria-label', t('onb.video.full'));
    full.title = t('onb.video.full');
    if (dialog.open && !paused && !still()) video.play().catch(() => paintPlay());
    else video.pause();
    paintPlay();
  }

  // A step with a clip sets it beside the words where the sheet is wide enough, and only
  // then is the sheet widened for it (app.css).
  function paintLayout() {
    dialog.querySelector('.onb')?.classList.toggle('has-clip', !media.hidden);
    dialog.classList.toggle('has-clip', !media.hidden);
  }

  // The clip at full size, with its controls; this one waits, and carries on after.
  function enlarge() {
    if (media.hidden) return;
    const was = !video.paused;
    video.pause();
    openClip(video, full, () => {
      if (was && dialog.open && !paused) video.play().catch(() => paintPlay());
    });
  }

  function paintPlay() {
    const playing = !video.paused;
    play.innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
    play.setAttribute('aria-label', t(playing ? 'onb.video.pause' : 'onb.video.play'));
    play.title = t(playing ? 'onb.video.pause' : 'onb.video.play');
    // The label already says what a press does; aria-pressed as well would
    // announce "Pause, pressed" for a clip that is playing (UI-007).
  }

  // Ask the library once for something step 2 shows, and draw the step again when it answers.
  function lookUp(key, ask) {
    if (looked.has(key)) return looked.get(key);
    looked.set(key, undefined);
    Promise.resolve()
      .then(ask)
      .then(
        (value) => looked.set(key, value ?? null),
        () => looked.set(key, null),
      )
      .then(() => {
        if (!dialog.open || part() !== 3 || document.activeElement?.closest?.('textarea, input')) return;
        // Drawn again, the button that had focus is a new one: focus goes back to it.
        const had = /** @type {HTMLElement | null} */ (document.activeElement);
        const was = had?.dataset?.useModel || had?.dataset?.model || null;
        render();
        if (was) focusModel(was);
      });
    return undefined;
  }

  // A model as the library lists it, for its price.
  const libraryModel = (id) =>
    lookUp(`model:${id}`, async () => {
      const found = await models({ q: id, limit: 20 });
      return [...(found.models || []), ...(found.builtin || [])].find((m) => m.id === id) || null;
    });

  // Whether this account can run a model: its provider is configured, by a key of its own or the deployment's.
  const runsHere = (id) => !!status()[providerOfModel(id) || '']?.configured;
  // Whether a model's own provider's key, the account's own, said it has credit (recommend.js `paidProviders`).
  const hasCredit = (id) => {
    const held = status()[providerOfModel(id) || ''];
    return !!held?.own && (held.keys || []).some((k) => k.paid === true);
  };

  // The models step 2 offers (review B2–B4, fix round 1):
  // - the one picked for this account's keys (recommend.js suggestionFor), as the main model, or the
  //   paid one, whatever the administrators numbered it;
  // - the fallback the server moves a turn to when the main model runs out (recommend.js
  //   freeFallbackFor): the first of the deployment's three free choices this account can run that is
  //   not the pick;
  // - the deployment's paid choice, only where its own provider's key said it has credit;
  // - and the model in use, when it is none of these.
  // Nothing this account cannot run is listed, and with no pick nothing is: step 2 then asks for a key.
  // CoArena's may be among them since 1.36.1 (the owner, 2026-12-03): what it keeps is said under them (`facts`, its
  // `pickNote`), as the model browser says it on its card.
  function offered() {
    const rec = recommended() || {};
    const pick = suggestion()?.id ? suggestion() : null;
    if (!pick) return { pick: null, list: [] };
    const list = [{ id: pick.id, label: pick.label, role: pick.kind === 'paid' ? 'paid' : 'first' }];
    const add = (model, role) => {
      if (model?.id && runsHere(model.id) && !list.some((o) => o.id === model.id)) list.push({ id: model.id, label: model.label, role });
    };
    const second = [rec.free, rec.freeSecond, rec.freeThird].find((m) => m?.id && m.id !== pick.id && runsHere(m.id));
    add(second, pick.kind === 'paid' ? 'first' : 'second');
    if (pick.kind === 'free' && rec.paid?.id && hasCredit(rec.paid.id)) add(rec.paid, 'paid');
    const inUse = currentModel();
    if (inUse && !list.some((o) => o.id === inUse)) list.push({ id: inUse, label: inUse.split('/').pop(), role: 'inUse' });
    return { pick, list };
  }

  // The model step 2 has chosen (review B1): the one pressed; else the pick, where the account is on
  // it already (it never chose, or chose this one); else the model the account chose itself, which
  // Continue must never overwrite (settings.js: "an explicit choice is never second-guessed").
  function selected() {
    const pick = suggestion()?.id ? suggestion() : null;
    return chosen || (pick?.inUse ? pick.id : currentModel()) || pick?.id || null;
  }

  // The facts of the provider the chosen model runs on, as its docs page states them
  // (provider-facts.js): its limits for free models (not for a paid one), how its keys share
  // them or what it bills, and what happens when a key runs out. Three at most.
  function facts(provider, paid) {
    const fact = FACT_OF.get(provider);
    const limits = paid ? null : provider === 'google' ? 'providers.about.google' : fact?.limitsNote;
    const own = provider === 'google' ? 'keys.googleBills' : fact?.note || fact?.pickNote || null;
    return [limits && t(limits), own && sentence(own), t('onb.3.fallback')].filter(Boolean);
  }

  // A key kept on step 1 that none of the models offered runs on (one the administrators have no pick for,
  // nor a choice it runs): its own free models, for the person to pick, under one line for any provider.
  function ownModels(list, on) {
    const last = added.at(-1);
    if (!last || list.some((m) => providerOfModel(m.id) === last)) return '';
    const found = lookUp(`free:${last}`, async () => (await models({ provider: last, tier: 'free', limit: 3 })).models || []);
    if (!found?.length) return '';
    return `<p class="onb__own-lede">${escapeHtml(t('onb.3.other', { provider: NAMES[last] || last }))}</p>
          <div class="onb__own">${found.map((m) => modelCard(m, { current: on })).join('')}</div>`;
  }

  function modelStep() {
    const { pick, list } = offered();
    const on = selected();
    // Nothing this account can run is picked (review B4; fix round 2, item 2), so nothing is said to be.
    // A key kept that nothing here runs on (one the administrators have no pick for) has its own models
    // listed: the person chooses one, told what runs until then and that another provider's key can be
    // added. What runs is what does (the owner, 2026-12-03, "Tự chọn model free mới nhất"): an account that
    // never chose runs the newest free model of a provider its keys reach, named by the server; otherwise
    // nothing is chosen for it (nothing can be, or it chose its own). With no list either, a key comes first.
    if (!pick) {
      const toKeys = `<button class="btn btn--small" type="button" data-to-keys>${escapeHtml(t('onb.3.toKeys'))}</button>`;
      const own = ownModels(list, on);
      const newest = newestFree();
      const why = newest ? t('onb.3.noPickOwn', { provider: NAMES[newest] || newest }) : t('onb.3.noPickNone');
      if (own) return `${p('onb.3.chooseOwn', '', { next: t('action.next') })}<div class="onb__tip"><p>${escapeHtml(why)}</p>${toKeys}</div>${own}`;
      return `<div class="onb__tip"><p>${escapeHtml(t('onb.3.needKey'))}</p>${toKeys}</div>`;
    }
    const current = currentModel();
    const card = (model) => {
      const isOn = model.id === on;
      const provider = providerOfModel(model.id);
      let price = '';
      if (model.role === 'paid') {
        const known = libraryModel(model.id);
        const line = known ? priceLine(known) : null;
        price = `<span class="onb__model-price">${escapeHtml(`${line ? `${line}. ` : ''}${t('onb.3.spends', { provider: NAMES[provider] || provider || '' })}`)}</span>`;
      }
      return `<li><button type="button" class="onb__model${isOn ? ' is-on' : ''}" data-use-model="${escapeHtml(model.id)}" aria-pressed="${isOn}">
          <span class="onb__model-text">
            <span class="onb__model-role">${escapeHtml(t(`onb.3.role.${model.role}`))}</span>
            <span class="onb__model-name"><strong>${escapeHtml(nameOf(model))}</strong>${model.id === pick?.id ? tag() : ''}</span>
            ${model.role === 'inUse' ? '' : `<span class="onb__model-why">${escapeHtml(t(`onb.3.why.${model.role}`))}</span>`}
            ${price}
          </span>
          ${model.id === current ? `<span class="onb__badge">${escapeHtml(t('onb.3.inUse'))}</span>` : ''}
        </button></li>`;
    };
    const provider = providerOfModel(on);
    const paid = list.find((m) => m.id === on)?.role === 'paid';
    return `${p('onb.3.body', '', { next: t('action.next') })}<ul class="onb__models" aria-label="${escapeHtml(t('onb.3.title'))}">${list.map(card).join('')}</ul>
      ${ownModels(list, on)}
      <ul class="onb__tip onb__facts">${facts(provider, paid)
        .map((text) => `<li>${escapeHtml(text)}</li>`)
        .join('')}</ul>
      ${p('onb.3.note', 'hint')}`;
  }

  function render() {
    stepLabel.textContent = t('onb.step', { n: step, total: TOTAL });
    back.hidden = step === 1;
    paintSteps();
    const n = part();

    if (n === 2 && guest()) {
      // A guest has no keys (1.36.0, server/guests.js): its one message runs on a free model with none, and a key of its
      // own needs an account. The way to one, in place of the boxes.
      body.innerHTML = `
        <h3 class="onb__title">${escapeHtml(t('onb.2.title'))}</h3>
        ${p('onb.2.guest')}
        <p><button class="btn btn--primary" type="button" data-guest-signup>${escapeHtml(t('guest.signUp'))}</button></p>`;
      body.querySelector('[data-guest-signup]')?.addEventListener('click', () => {
        finish();
        onSignUp();
      });
    } else if (n === 2) {
      // What happens with no key, as the boot data says it for this account: the deployment's shared key, or nothing.
      // The shared line only where something is suggested: a shared Anthropic or OpenAI key has no free models.
      const state = ownKey() ? ['is-done', 'onb.2.done'] : sharedKey() && suggestion()?.id ? ['is-todo', 'onb.2.noKeyShared'] : ['is-todo', 'onb.2.noKeyNone'];
      body.innerHTML = `
        <h3 class="onb__title">${escapeHtml(t('onb.2.title'))}</h3>
        ${p('onb.2.body')}
        <div id="onb-key-guide"></div>
        <p class="onb__state ${state[0]}">${escapeHtml(t(state[1], { where: `${t('settings.title')} → ${t('settings.tab.providers')}` }))}</p>`;
      keyGuide.mount(/** @type {HTMLElement} */ (body.querySelector('#onb-key-guide')));
    } else if (n === 3) {
      body.innerHTML = `
        <h3 class="onb__title">${escapeHtml(t('onb.3.title'))}</h3>
        ${modelStep()}`;
      // Pressed, a model is chosen here; it is taken when Continue is pressed (`forward`).
      for (const button of /** @type {NodeListOf<HTMLElement>} */ (body.querySelectorAll('[data-use-model], .onb__own [data-model]'))) {
        if (button.matches('[data-model]')) button.setAttribute('aria-pressed', String(button.dataset.model === selected()));
        button.addEventListener('click', () => {
          chosen = button.dataset.useModel || button.dataset.model || null;
          render();
          // Drawn again, the button pressed is a new one: focus goes to it, where the person was.
          if (chosen) focusModel(chosen);
        });
      }
      body.querySelector('[data-to-keys]')?.addEventListener('click', () => go(1));
    } else if (n === 1) {
      body.innerHTML = `
        <h3 class="onb__title">${escapeHtml(t('onb.1.title'))}</h3>
        ${p('onb.1.body')}
        ${readMore(READ_MORE[step])}`;
    } else if (n === 4) {
      body.innerHTML = `
        <h3 class="onb__title">${escapeHtml(t('onb.4.title'))}</h3>
        ${p('onb.4.body')}
        ${readMore(READ_MORE[step])}`;
    } else if (n === 5) {
      // The default level as the menu beside Send names it, so the two can never disagree.
      const level = policies().find((l) => l.id === defaultPolicy);
      body.innerHTML = `
        <h3 class="onb__title">${escapeHtml(t('onb.5.title'))}</h3>
        ${p('onb.5.body', '', { n: policies().length, level: level?.label || '' })}
        ${readMore(READ_MORE[step])}`;
    } else if (n === 6) {
      body.innerHTML = `
        <h3 class="onb__title">${escapeHtml(t('onb.6.title'))}</h3>
        ${p('onb.6.body')}
        ${readMore(READ_MORE[step])}`;
    } else {
      const tries = [1, 2, 3].map((k) => `onb.7.try${k}`);
      body.innerHTML = `
        <h3 class="onb__title">${escapeHtml(t('onb.7.title'))}</h3>
        ${p('onb.7.body')}
        <div class="onb__tries">
          ${tries.map((key) => `<button class="onb__try" type="button" data-key="${key}">${escapeHtml(t(key))}</button>`).join('')}
        </div>
        ${readMore(READ_MORE[step])}`;
      for (const btn of body.querySelectorAll('.onb__try')) {
        btn.addEventListener('click', () => {
          // Closes the guide and puts the sentence in the box — not sent: the
          // person reads it, changes it if they like, and sends it themselves.
          finish();
          onTryPrompt(t(/** @type {HTMLElement} */ (btn).dataset.key));
        });
      }
    }

    applyI18n(dialog);
    // After the dialog's own strings, or its `data-i18n` puts "Continue" back on the last
    // step's button.
    next.textContent = step === TOTAL ? t('onb.7.finish') : t('action.next');
    // One thing to press a step: on the key step, getting the key until one is kept, then Continue.
    const main = n !== 2 || ownKey();
    next.classList.toggle('btn--primary', main);
    next.classList.toggle('btn--ghost', !main);
    skip.textContent = t('onb.skip');
    skip.hidden = step <= FIRST;
    paintMedia();
  }

  function go(to) {
    step = Math.min(Math.max(1, to), TOTAL);
    keyGuide.leave();
    render();
  }

  // On from step 2: the model chosen there is taken now, and only now.
  async function applyPick() {
    const id = selected();
    if (id && id !== currentModel()) await useModel(id);
  }

  // Continue, by its button or by →. Once at a time: a second press while the pick is being taken
  // would otherwise move on twice and skip step 3.
  let moving = false;
  async function forward() {
    if (moving) return;
    moving = true;
    try {
      if (step === TOTAL) return finish();
      if (part() === 3) {
        await applyPick();
        // Past step 2: the tabs open, now and in later openings, on this account.
        if (!passedModel) {
          passedModel = true;
          onPassed();
        }
      }
      go(step + 1);
    } finally {
      moving = false;
    }
  }

  function finish() {
    keyGuide.leave();
    video.pause();
    if (dialog.open) dialog.close();
    onFinish();
  }

  // A clip that will not load leaves the step as it is: the text says it all.
  video.addEventListener('error', () => {
    if (video.dataset.clip) broken.add(video.dataset.clip);
    media.hidden = true;
    paintLayout();
  });
  video.addEventListener('click', enlarge);
  full.addEventListener('click', enlarge);
  steps.addEventListener('scroll', fadeEdges, { passive: true });
  window.addEventListener('resize', fadeEdges);
  video.addEventListener('play', paintPlay);
  video.addEventListener('pause', paintPlay);
  play.addEventListener('click', () => {
    if (video.paused) {
      paused = false;
      video.play().catch(() => paintPlay());
    } else {
      paused = true;
      video.pause();
    }
  });

  steps.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement} */ (event.target).closest?.('[data-step]');
    if (target && !(/** @type {HTMLButtonElement} */ (target)).disabled) go(Number(/** @type {HTMLElement} */ (target).dataset.step));
  });
  back.addEventListener('click', () => go(step - 1));
  next.addEventListener('click', () => void forward());
  skip.addEventListener('click', () => {
    if (step > FIRST) finish();
  });

  /*
   * ← and → turn the pages, unless somebody is typing: → is Continue, ← is Back. Heard on the
   * document, not the dialog: after a key is saved from step 1 the button that opened the
   * settings is gone, so closing them leaves focus on the page body, and the arrows went
   * nowhere. A key pressed inside another dialog is that dialog's.
   */
  document.addEventListener('keydown', (event) => {
    if (!dialog.open || event.defaultPrevented) return;
    const target = /** @type {HTMLElement} */ (event.target);
    // A key pressed in the lightbox over the guide is the lightbox's (or its player's).
    if (target.closest?.('.gallery')) return;
    const lost = target === document.body || target === document.documentElement;
    if (!lost && !dialog.contains(target)) return;
    // No Skip on the key and the model, so no Escape either, the key box included. Stopped at the key:
    // a second Escape in a row fires a cancel the dialog cannot refuse.
    if (event.key === 'Escape' && step <= FIRST) {
      event.preventDefault();
      return;
    }
    if (target.closest?.('input, textarea, [contenteditable="true"]')) return;
    if (event.key === 'ArrowRight' && step < TOTAL) {
      event.preventDefault();
      void forward();
    } else if (event.key === 'ArrowLeft' && step > 1) {
      event.preventDefault();
      go(step - 1);
    }
  });

  // Escape is an answer from step 3 on, unlike the model announcement: this is help, not a
  // question. On the key and the model it does nothing, as there is no Skip there.
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (step > FIRST) finish();
  });
  dialog.addEventListener('close', () => {
    video.pause();
    // However it closed, the key step lets go of its box and its clip.
    keyGuide.leave();
    // Back to what opened it. Said here rather than left to the browser, which not every one does.
    const to = returnTo;
    returnTo = null;
    if (to?.isConnected && to !== document.body) to.focus({ preventScroll: true });
  });

  return {
    open(atStep = 1) {
      step = Math.min(Math.max(1, atStep), TOTAL);
      added = [];
      chosen = null;
      looked.clear();
      passedModel = !!passed();
      returnTo = /** @type {HTMLElement | null} */ (document.activeElement);
      // Drawn before it opens, so focus lands on the first step's name rather
      // than on the clip's pause button; the clip starts once it is open.
      render();
      dialog.showModal();
      paintMedia();
    },
    /** Repaint while open, so a key saved anywhere updates the step behind the sheet. */
    refresh() {
      // Not while somebody is typing or pasting into the step's own box.
      if (dialog.open && !document.activeElement?.closest?.('textarea, input')) render();
    },
    isOpen: () => dialog.open,
  };
}

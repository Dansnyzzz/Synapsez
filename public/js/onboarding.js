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
 *      one only through a provider whose key says it has credit, and never CoArena. It opens
 *      already chosen, marked "Suggested", and is taken only when Continue is pressed;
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

/** A docs page in the interface's language: the English half is the page's #en. */
const docsHref = (path) => `/docs/${path}.html${currentLanguage() === 'en' ? '#en' : ''}`;

/** A note the docs print as a sentence of its own: the locale has it without its capital and full stop. */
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
 *   currentModel: () => string,
 *   models: (params: Record<string, any>) => Promise<{ models?: any[], builtin?: any[] }>,
 *   addKey: (provider: string, key: string) => Promise<any>,
 *   useModel: (id: string) => Promise<any> | void,
 *   onTryPrompt: (text: string) => void,
 *   onFinish: () => void,
 * }} deps
 */
export function createOnboarding({ providers, addKey, useModel, recommended, suggestion, currentModel, models, onTryPrompt, onFinish, policies = () => [], defaultPolicy = 'guarded' }) {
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
  /** The providers whose key was kept on step 1 since the guide opened, the last one last. */
  let added = [];
  /** The model pressed on step 2, or null for the one picked. Taken only on Continue. */
  let chosen = null;
  /** What step 2 asked the library: a paid model's price, a provider's own free models. */
  const looked = new Map();
  const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const part = () => ORDER[step - 1];

  const status = () => providers() || {};
  /** A key of the account's own, anywhere. Step 1's "done" turns on this; a deployment's shared key is not one. */
  const ownKey = () => Object.values(status()).some((p) => p?.own);
  /** The deployment shares a key, so a free model answers with no key of the account's own (settings.js providerStatus). */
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
      return `<li class="onb__dot${state}"><button type="button" data-step="${at}"${at === step ? ' aria-current="step"' : ''} title="${escapeHtml(t(`onb.${n}.title`))}">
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

  /** Ask the library once for something step 2 shows, and draw the step again when it answers. */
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
        if (dialog.open && part() === 3 && !document.activeElement?.closest?.('textarea, input')) render();
      });
    return undefined;
  }

  /** A model as the library lists it, for its price. */
  const libraryModel = (id) =>
    lookUp(`model:${id}`, async () => {
      const found = await models({ q: id, limit: 20 });
      return [...(found.models || []), ...(found.builtin || [])].find((m) => m.id === id) || null;
    });

  /**
   * The models step 2 offers: the one picked for this account's keys, then the administrators'
   * other suggestions as these keys reach them, and the model in use when it is none of them.
   * Nothing here is ever CoArena's unless the person put it in use themselves (registry.js
   * `mayBeChosenFor`: recommend.js leaves every one of its models out).
   */
  function offered() {
    const rec = recommended() || {};
    const pick = suggestion()?.id ? suggestion() : null;
    const list = [];
    const role = (id, kind) => (kind === 'paid' || id === rec.paid?.id ? 'paid' : id === rec.freeSecond?.id ? 'second' : 'first');
    const add = (model, kind) => {
      if (model?.id && !list.some((o) => o.id === model.id)) list.push({ id: model.id, label: model.label, role: role(model.id, kind) });
    };
    if (pick) add(pick, pick.kind);
    add(rec.free, 'free');
    add(rec.freeSecond, 'free');
    // The paid one only where a key of the account's own has paid for credit (recommend.js `paidProviders`).
    if (pick?.funded) add(rec.paid, 'paid');
    const inUse = currentModel();
    if (inUse && !list.some((o) => o.id === inUse)) list.push({ id: inUse, label: inUse.split('/').pop(), role: 'inUse' });
    return { pick, list };
  }

  /** The model step 2 has chosen: the one pressed, else the one picked, else the one in use. */
  function selected() {
    const { pick } = offered();
    return chosen || pick?.id || currentModel() || null;
  }

  /**
   * The facts of the provider the chosen model runs on, as its docs page states them
   * (provider-facts.js): its limits for free models (not for a paid one), how its keys share
   * them or what it bills, and what happens when a key runs out. Three at most.
   */
  function facts(provider, paid) {
    const fact = FACT_OF.get(provider);
    const limits = paid ? null : provider === 'google' ? 'providers.about.google' : fact?.limitsNote;
    const own = provider === 'google' ? 'keys.googleBills' : fact?.note || fact?.pickNote || null;
    return [limits && t(limits), own && sentence(own), t('onb.3.fallback')].filter(Boolean);
  }

  function modelStep() {
    const { pick, list } = offered();
    if (!pick && !list.length) return `<div class="onb__tip"><p>${escapeHtml(t('onb.3.needKey'))}</p><button class="btn btn--small" type="button" data-to-keys>${escapeHtml(t('onb.3.toKeys'))}</button></div>`;
    const on = selected();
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
    // A key kept on step 1 that none of these runs on (CoArena's, which is never picked for
    // anybody, or one the administrators' choices do not reach): its own free models, to pick.
    const last = added.at(-1);
    let own = '';
    if (last && !list.some((m) => providerOfModel(m.id) === last)) {
      const found = lookUp(`free:${last}`, async () => (await models({ provider: last, tier: 'free', limit: 3 })).models || []);
      if (found?.length) {
        own = `<p class="onb__own-lede">${escapeHtml(last === 'coarena' ? t('onb.3.coarena') : t('onb.3.other', { provider: NAMES[last] || last }))}</p>
          <div class="onb__own">${found.map((m) => modelCard(m, { current: on })).join('')}</div>`;
      }
    }
    const provider = providerOfModel(on);
    const paid = list.find((m) => m.id === on)?.role === 'paid';
    return `<ul class="onb__models" aria-label="${escapeHtml(t('onb.3.title'))}">${list.map(card).join('')}</ul>
      ${own}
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

    if (n === 2) {
      // What happens with no key, as the boot data says it: the deployment's shared key, or nothing.
      const state = ownKey() ? ['is-done', 'onb.2.done'] : sharedKey() ? ['is-todo', 'onb.2.noKeyShared'] : ['is-todo', 'onb.2.noKeyNone'];
      body.innerHTML = `
        <h3 class="onb__title">${escapeHtml(t('onb.2.title'))}</h3>
        ${p('onb.2.body')}
        <div id="onb-key-guide"></div>
        <p class="onb__state ${state[0]}">${escapeHtml(t(state[1], { where: `${t('settings.title')} → ${t('settings.tab.providers')}` }))}</p>`;
      keyGuide.mount(/** @type {HTMLElement} */ (body.querySelector('#onb-key-guide')));
    } else if (n === 3) {
      body.innerHTML = `
        <h3 class="onb__title">${escapeHtml(t('onb.3.title'))}</h3>
        ${p('onb.3.body', '', { next: t('action.next') })}
        ${modelStep()}`;
      // Pressed, a model is chosen here; it is taken when Continue is pressed (`forward`).
      for (const button of /** @type {NodeListOf<HTMLElement>} */ (body.querySelectorAll('[data-use-model], .onb__own [data-model]'))) {
        if (button.matches('[data-model]')) button.setAttribute('aria-pressed', String(button.dataset.model === selected()));
        button.addEventListener('click', () => {
          chosen = button.dataset.useModel || button.dataset.model || null;
          render();
          // Drawn again, the button pressed is a new one: focus goes to it, where the person was.
          const again = [.../** @type {NodeListOf<HTMLElement>} */ (body.querySelectorAll('[data-use-model], .onb__own [data-model]'))].find((b) => (b.dataset.useModel || b.dataset.model) === chosen);
          again?.focus();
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

  /** On from step 2: the model chosen there is taken now, and only now. */
  async function applyPick() {
    const id = selected();
    if (id && id !== currentModel()) await useModel(id);
  }

  /** Continue, by its button or by →. */
  async function forward() {
    if (step === TOTAL) return finish();
    if (part() === 3) await applyPick();
    go(step + 1);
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
    if (target) go(Number(/** @type {HTMLElement} */ (target).dataset.step));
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

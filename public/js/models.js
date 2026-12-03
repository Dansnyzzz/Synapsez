import { api } from './api.js';
import { t, currentLanguage, localeTag } from './i18n.js';
import { escapeHtml } from './markdown.js';
import { toast, revealInStrip } from './render.js';
import { parseQuery, familyLabel } from './search.js';
import { PROVIDER_FACTS, FACT_OF } from './provider-facts.js';

/**
 * The model browser.
 *
 * Search is parsed rather than passed straight through, so a query like
 * "free claude >200k <$1" filters on tier, family, context and price at once
 * and only the leftover words go to the database as text. That is the whole
 * "smart search" trick — no index, no ranking model, just reading intent out
 * of the words people already type.
 */

const fmtContext = (n) => {
  if (!n) return null;
  if (n >= 1e6) return t('models.contextM', { n: (n / 1e6).toFixed(n % 1e6 ? 1 : 0) });
  if (n >= 1e3) return t('models.contextK', { n: Math.round(n / 1e3) });
  return t('models.context', { n });
};

const fmtPrice = (price) => {
  if (!price) return null;
  const round = (n) => (n >= 1 ? n.toFixed(2) : n.toFixed(3).replace(/0+$/, ''));
  return t('models.pricePer1M', { in: round(price.in), out: round(price.out) });
};

/** Released within the last 45 days gets a "new" tag. */
const isRecent = (iso) => !!iso && Date.now() - new Date(iso).getTime() < 45 * 86_400_000;

const relative = (iso) => {
  if (!iso) return '';
  const days = Math.round((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return t('models.today');
  if (days === 1) return t('when.yesterday');
  if (days < 30) return t('time.daysShort', { n: days });
  if (days < 365) return t('models.monthsAgo', { n: Math.round(days / 30) });
  return t('models.yearsAgo', { n: Math.round(days / 365) });
};

/** The library row Auto runs on; see AUTO_ROUTER in server/autoPick.js. */
const AUTO_ROUTER_ID = 'openrouter/openrouter/free';

// The shared library is every provider in the server's provider table, whose facts the
// browser reads from provider-facts.js; test/provider-registry.test.mjs holds this set, the
// labels below and the tabs in index.html to the table. The rest are first-party keys.
export const LIBRARY = new Set(PROVIDER_FACTS.map((fact) => fact.id));

// Anthropic and OpenAI have no tab: their models come through the routers (owner,
// 2026-10-25). See OFFERED_KEY_PROVIDERS in catalog.js.
export const PROVIDER_LABEL = {
  google: 'Google',
  ...Object.fromEntries(PROVIDER_FACTS.map((fact) => [fact.id, fact.label])),
};

// A model's price, with what a longer prompt costs where its list says so ("from 128K tokens: …").
export function priceLine(model) {
  if (model.isFree) return t('models.noCost');
  const tokens = (n) => (n >= 999_500 ? `${Number((n / 1e6).toFixed(1))}M` : `${Math.round(n / 1000)}K`);
  const over = (model.priceOver || []).map((step) => t('models.priceFrom', { n: tokens(step.from), price: fmtPrice(step.price) }));
  return [fmtPrice(model.price), ...over].filter(Boolean).join(' · ') || null;
}

// The line on a model's card that says what its provider keeps, and what else goes there once it is
// the account's default, for one a person has to pick themselves (provider-facts.js `pickNote`);
// empty for every other. The owner, 2026-11-25: "Everything, with a notice", before the pick.
export function pickNoteHtml(model, id = '') {
  const note = FACT_OF.get(String(model?.provider || ''))?.pickNote;
  return note ? `<span class="model-card__note"${id ? ` id="${id}"` : ''}>${escapeHtml(t(note))}</span>` : '';
}

/**
 * One model, as the picker lists it. Apart from the browser so the suites can draw it. One with a note
 * is named by its name and described by the rest, the note last: somebody who hears the option hears
 * what picking it does before they press it.
 *
 * @param {any} model
 * @param {{ current?: string, mark?: string, builtin?: boolean }} how
 */
export function modelCard(model, { current = '', mark = '', builtin = false } = {}) {
  const tags = [];
  if (mark) tags.push(mark);
  if (model.isFree) tags.push(`<span class="tag tag--free">${escapeHtml(t('models.tagFree'))}</span>`);
  if (isRecent(model.releasedAt)) tags.push(`<span class="tag tag--new">${escapeHtml(t('models.tagNew'))}</span>`);
  // The one capability that fails loudly rather than quietly: send a picture
  // to a model without it and the provider rejects the whole request.
  if (model.vision !== false) tags.push(`<span class="tag tag--vision">${escapeHtml(t('models.seesImages'))}</span>`);
  if (model.hears) tags.push(`<span class="tag tag--vision">${escapeHtml(t('models.hearsAudio'))}</span>`);
  if (model.watches) tags.push(`<span class="tag tag--vision">${escapeHtml(t('models.watchesVideo'))}</span>`);
  if (model.stealth) tags.push(`<span class="tag tag--warn">${escapeHtml(t('models.stealth'))}</span>`);
  if (builtin) tags.push(`<span class="tag">${escapeHtml(t('models.tagBuiltIn'))}</span>`);
  // The provider has announced an end date — OpenRouter's "Going away". Said
  // before it happens, so nobody builds a daily job on a model with a week left.
  if (model.expiresAt) {
    const day = new Date(model.expiresAt).toLocaleDateString(currentLanguage() === 'vi' ? 'vi-VN' : 'en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
    tags.push(`<span class="tag tag--ending">${escapeHtml(t('models.goingAway', { day }))}</span>`);
  }

  const meta = [
    fmtContext(model.context),
    priceLine(model),
    model.releasedAt ? t('models.released', { when: relative(model.releasedAt) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const id = `mc-${String(model.id).replace(/[^a-z0-9]+/gi, '-')}`;
  const note = pickNoteHtml(model, `${id}-note`);
  const read = note ? ` aria-labelledby="${id}-name" aria-describedby="${meta ? `${id}-meta ` : ''}${id}-note"` : '';
  return `
      <button class="model-card ${model.id === current ? 'is-current' : ''}"
              data-model="${escapeHtml(model.id)}" type="button"${read}>
        <span class="model-card__main">
          <span class="model-card__name"${note ? ` id="${id}-name"` : ''}>${escapeHtml(model.label)} ${tags.join(' ')}</span>
          <span class="model-card__id">${escapeHtml(model.id)}</span>
          ${meta ? `<span class="model-card__meta"${note ? ` id="${id}-meta"` : ''}>${escapeHtml(meta)}</span>` : ''}
          ${note}
        </span>
      </button>`;
}

/**
 * @param {{ onPick: (id: string) => void, recommended?: () => ({ free?: { id: string, label: string } | null, freeSecond?: { id: string, label: string } | null, freeThird?: { id: string, label: string } | null, paid?: { id: string, label: string } | null } | null), mayPick?: () => (((model: any) => boolean) | null) }} options
 *   `recommended`: the administrators' suggestions (server recommend.js), marked where they appear and shown first.
 *   `mayPick`: when it returns a function (a guest's page: free models only, never CoArena, Google's free tier; guest.js
 *   guestMayPick), the library's models, the built-in ones and the administrators' suggestions are each listed only if
 *   it passes them, and a provider's tab is hidden when it passes none of that provider's models: a provider it refuses
 *   outright (CoArena), or a library provider with no free model (the library's `freeByProvider` count).
 */
export function createModelBrowser({ onPick, recommended = () => null, mayPick = () => null }) {
  const dialog = document.getElementById('models');
  const searchInput = document.getElementById('model-search');
  const clearButton = document.getElementById('model-search-clear');
  const results = document.getElementById('model-results');
  const familyBar = document.getElementById('family-filter');
  const vendorRow = document.getElementById('vendor-row');
  const sortSelect = document.getElementById('model-sort');
  const statusLabel = document.getElementById('library-status');

  const state = {
    // Which API the model runs on, and therefore which of your keys pays for
    // it — the distinction people actually care about when picking.
    provider: 'all',
    tier: 'all',
    family: 'all',
    sort: 'new',
    query: '',
    current: null,
    builtin: [],
  };
  let debounce = null;

  const isLibrary = (provider) => provider === 'all' || LIBRARY.has(provider);

  async function load() {
    const parsed = parseQuery(state.query);

    // Words in the box beat the buttons, so typing "free" just works.
    const tier = parsed.tier || state.tier;
    const family = parsed.family || state.family;
    const { provider } = state;

    results.innerHTML = `<p class="hint">${escapeHtml(t('common.loading'))}</p>`;

    let data;
    try {
      // Ask the server for one aggregator's models directly when a specific one
      // is selected, so a row limit cannot leave the tab empty by filling the
      // page with the other aggregator's newer models.
      const libraryProvider = isLibrary(provider) && provider !== 'all' ? provider : undefined;
      data = await api.models({ q: parsed.text, tier, family, sort: state.sort, provider: libraryProvider });
    } catch (err) {
      results.innerHTML = `<p class="hint">${escapeHtml(t('models.loadFailed', { error: err.message }))}</p>`;
      return;
    }

    state.builtin = data.builtin;
    renderFamilies(data.families, family);
    renderStatus(data.status, provider);
    showTabs(data.status);
    hideUnpickable(data.status);

    // Vendor chips describe families inside the OpenRouter catalogue, so they
    // mean nothing while a first-party provider is selected.
    vendorRow.hidden = !isLibrary(provider);

    // Context and price are client-side because they come from the parsed query
    // rather than the filter controls.
    // The free router is already the Auto card at the top; listing it again as
    // an ordinary row would offer the same thing twice under two names.
    let models = isLibrary(provider) ? data.models.filter((m) => m.id !== AUTO_ROUTER_ID) : [];
    // 'all' shows every aggregator's models together; a specific one shows only
    // its own — the library holds every provider in the table now.
    if (provider !== 'all' && isLibrary(provider)) models = models.filter((m) => m.provider === provider);
    // Only what this account may run (a guest's), here as on the server.
    const allowed = mayPick();
    if (allowed) {
      models = models.filter(allowed);
      state.builtin = (data.builtin || []).filter(allowed);
    }
    if (parsed.minContext) models = models.filter((m) => (m.context || 0) >= parsed.minContext);
    if (parsed.maxPrice != null) {
      models = models.filter((m) => m.isFree || (m.price && m.price.in <= parsed.maxPrice));
    }

    // Selecting an aggregator means the library alone; the built-ins run on your
    // own Google key and are a different thing entirely.
    const builtin = isLibrary(provider)
      ? []
      : matchingBuiltins(allowed ? state.builtin : data.builtin, { ...parsed, tier, family, provider });

    renderResults(builtin, models, tier, provider);
  }

  /** First-party models are not in the shared library, so filter them here. */
  function matchingBuiltins(builtin, { text, tier, family, provider, minContext, maxPrice }) {
    return builtin.filter((m) => {
      if (tier === 'free') return false; // none of the first-party models are free
      if (provider && provider !== 'all' && m.provider !== provider) return false;
      if (family && family !== 'all' && m.provider !== family) return false;
      if (minContext && (m.context || 0) < minContext) return false;
      if (maxPrice != null && !(m.price && m.price.in <= maxPrice)) return false;
      if (text) {
        const haystack = `${m.id} ${m.label}`.toLowerCase();
        if (!text.toLowerCase().split(/\s+/).every((w) => haystack.includes(w))) return false;
      }
      return true;
    });
  }

  function renderFamilies(families, active) {
    const chips = [{ family: 'all', count: null }, ...families];
    familyBar.innerHTML = chips
      .map((f) => {
        const label =
          f.family === 'all'
            ? t('models.allVendors')
            : `${familyLabel(f.family)}${f.count ? ` <span class="muted">${f.count}</span>` : ''}`;
        return `<button class="chip-btn ${f.family === active ? 'is-active' : ''}"
                        data-family="${escapeHtml(f.family)}" type="button">${label}</button>`;
      })
      .join('');

    // Only hint at scrolling when there is something past the edge.
    familyBar.classList.toggle('is-scrollable', familyBar.scrollWidth > familyBar.clientWidth + 2);

    // Whichever vendor is selected should be visible, including when the list
    // is rebuilt after a search and the active chip lands off the right edge.
    revealInStrip(familyBar.querySelector('.chip-btn.is-active'));

    for (const btn of familyBar.querySelectorAll('[data-family]')) {
      btn.addEventListener('click', () => {
        revealInStrip(btn);
        state.family = btn.dataset.family;
        // Clear a vendor word from the box so the chip is not fighting it.
        const parsed = parseQuery(state.query);
        if (parsed.family) {
          state.query = parsed.text;
          searchInput.value = state.query;
        }
        load();
      });
    }
  }

  // No tab for a library provider with no models in it — one whose list needs a key the
  // deployment has not set, or one not read yet. An empty library keeps them all: the status
  // line says it is empty, for every one of them at once.
  function showTabs(status) {
    const counts = status?.byProvider;
    if (!counts || !status.total) return;
    for (const btn of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#provider-filter [data-provider]'))) {
      if (LIBRARY.has(btn.dataset.provider)) btn.hidden = !counts[btn.dataset.provider];
    }
  }

  // No tab for a provider none of whose models this account may pick, whatever its count: one it refuses outright (a
  // guest: CoArena), or a library provider with no free model, which for a guest is one with nothing in it.
  function hideUnpickable(status) {
    const allowed = mayPick();
    if (!allowed) return;
    const free = status?.freeByProvider;
    for (const btn of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#provider-filter [data-provider]'))) {
      const id = String(btn.dataset.provider || '');
      if (id === 'all') continue;
      const refused = !allowed({ id: `${id}/`, provider: id, isFree: true, model: 'free' });
      const noneFree = LIBRARY.has(id) && !!free && !(Number(free[id]) > 0);
      if (refused || noneFree) btn.hidden = true;
    }
  }

  function renderStatus(status, provider) {
    // The counts describe the shared library, so saying them while a first-party
    // provider is selected would be describing the wrong thing.
    if (provider && !isLibrary(provider)) {
      statusLabel.textContent = t('models.billedToKey', { provider: PROVIDER_LABEL[provider] });
      return;
    }
    statusLabel.textContent = status.total
      ? t('models.libraryStatus', {
          total: status.total.toLocaleString(localeTag()),
          free: status.free.toLocaleString(localeTag()),
          when: relative(status.refreshedAt),
        })
      : t('models.empty');
  }

  /** The mark on a suggested model: the free one, or the paid one. */
  const suggestedTag = (id) => {
    const rec = recommended() || {};
    const which = rec.free?.id === id || rec.freeSecond?.id === id || rec.freeThird?.id === id ? 'free' : rec.paid?.id === id ? 'paid' : null;
    return which ? `<span class="tag tag--suggested">${escapeHtml(t(which === 'free' ? 'models.suggestedFree' : 'models.suggestedPaid'))}</span>` : '';
  };

  /**
   * The suggestions, first — for somebody who has no idea which is best, the
   * suggestions the administrators picked are the answer, one press away. Not on a
   * search, which is looking for something else; only where they belong (the
   * free one on the paid tab is noise, and the other way round).
   */
  function suggestedHtml(tier) {
    const rec = recommended() || {};
    // Auto has its own card just below, marked there.
    // Held to `mayPick` like every other row: a free pick counts as free, a paid one as paid, each by its provider.
    const allowed = mayPick();
    const pickable = (m, isFree) => !allowed || allowed({ ...m, provider: m.provider || String(m.id).split('/')[0], isFree });
    const picks = [
      tier !== 'paid' && rec.free?.id !== 'auto' && rec.free && pickable(rec.free, true) ? rec.free : null,
      tier !== 'paid' && rec.freeSecond?.id !== 'auto' && rec.freeSecond && pickable(rec.freeSecond, true) ? rec.freeSecond : null,
      tier !== 'paid' && rec.freeThird?.id !== 'auto' && rec.freeThird && pickable(rec.freeThird, true) ? rec.freeThird : null,
      tier !== 'free' && rec.paid && pickable(rec.paid, false) ? rec.paid : null,
    ].filter(Boolean);
    if (!picks.length || state.query) return '';
    return (
      `<div class="model-group__label">${escapeHtml(t('models.suggested'))}</div>` +
      picks
        .map(
          (m) =>
            `<button class="model-card model-card--suggested ${m.id === state.current ? 'is-current' : ''}" data-model="${escapeHtml(m.id)}" type="button">` +
            `<span class="model-card__main"><span class="model-card__name">${escapeHtml(m.id === 'auto' ? t('models.autoName') : m.label)} ${suggestedTag(m.id)}</span>` +
            `<span class="model-card__id">${escapeHtml(m.id)}</span></span></button>`,
        )
        .join('')
    );
  }

  const card = (model, isBuiltin) => modelCard(model, { current: state.current, mark: suggestedTag(model.id), builtin: isBuiltin });

  /**
   * The "I don't know which model is strong" answer, always at the top.
   *
   * It is a real, selectable id (`auto`) resolved per turn to the best free
   * model the account can run, so it goes through the same click handler as any
   * card. Shown only where OpenRouter's models are — All and OpenRouter — since
   * it runs on an OpenRouter key, and hidden on the Paid tab, where a free-only
   * choice would be noise.
   */
  function autoCardHtml() {
    return (
      `<div class="model-group__label">${escapeHtml(t('models.automatic'))}</div>` +
      `<button class="model-card ${state.current === 'auto' ? 'is-current' : ''}" data-model="auto" type="button">` +
      `<span class="model-card__main">` +
      `<span class="model-card__name">${escapeHtml(t('models.autoName'))} ${suggestedTag('auto')}</span>` +
      `<span class="model-card__meta">${escapeHtml(t('models.autoMeta'))}</span>` +
      `</span></button>`
    );
  }

  function renderResults(builtin, models, tier, provider) {
    const sections = [];
    if (provider === 'all') sections.push(suggestedHtml(tier));
    if (tier !== 'paid' && (provider === 'all' || provider === 'openrouter')) sections.push(autoCardHtml());

    if (!builtin.length && !models.length) {
      // Say *why* it is empty. "Google + Free" matches nothing for a real
      // reason, and a generic "nothing matched" would leave people hunting.
      const why =
        tier === 'free' && provider && !isLibrary(provider)
          ? t('models.noFreeHere', { provider: PROVIDER_LABEL[provider] })
          : t('models.noMatch');
      results.innerHTML = sections.join('') + `<p class="hint">${escapeHtml(why)}</p>`;
      return;
    }

    if (builtin.length) {
      const heading =
        provider && provider !== 'all'
          ? t('models.onYourKey', { provider: PROVIDER_LABEL[provider] })
          : t('models.builtIn');
      sections.push(
        `<div class="model-group__label">${escapeHtml(heading)}</div>` +
          builtin.map((m) => card(m, true)).join(''),
      );
    }

    // Free and paid are split apart rather than interleaved: people are almost
    // always looking for one or the other, not a mix.
    if (tier === 'all') {
      const free = models.filter((m) => m.isFree);
      const paid = models.filter((m) => !m.isFree);
      if (free.length) {
        sections.push(
          `<div class="model-group__label">${escapeHtml(t('models.free'))} · ${free.length}</div>` + free.map((m) => card(m)).join(''),
        );
      }
      if (paid.length) {
        sections.push(
          `<div class="model-group__label">${escapeHtml(t('models.paid'))} · ${paid.length}</div>` + paid.map((m) => card(m)).join(''),
        );
      }
    } else if (models.length) {
      sections.push(
        `<div class="model-group__label">${escapeHtml(tier === 'free' ? t('models.free') : t('models.paid'))} · ${models.length}</div>` +
          models.map((m) => card(m)).join(''),
      );
    }

    results.innerHTML = sections.join('');

    for (const btn of results.querySelectorAll('[data-model]')) {
      btn.addEventListener('click', () => {
        dialog.close();
        onPick(btn.dataset.model);
      });
    }
  }

  // ── wiring ───────────────────────────────────────────────────────
  searchInput.addEventListener('input', () => {
    state.query = searchInput.value;
    clearButton.hidden = !state.query;
    clearTimeout(debounce);
    debounce = setTimeout(load, 180);
  });

  clearButton.addEventListener('click', () => {
    searchInput.value = '';
    state.query = '';
    clearButton.hidden = true;
    searchInput.focus();
    load();
  });

  for (const btn of document.querySelectorAll('#tier-filter [data-tier]')) {
    btn.addEventListener('click', () => {
      revealInStrip(btn);
      state.tier = btn.dataset.tier;
      for (const other of document.querySelectorAll('#tier-filter .seg__btn')) {
        other.classList.toggle('is-active', other === btn);
        // The class says which filter is on to the eye; aria-pressed is the
        // half a screen reader can hear. These are toggles in a group, not
        // tabs — the markup used to claim role="tablist" over children that
        // were never role="tab", which announced a pattern nothing implemented.
        other.setAttribute('aria-pressed', String(other === btn));
      }
      load();
    });
  }

  for (const btn of document.querySelectorAll('#provider-filter [data-provider]')) {
    btn.addEventListener('click', () => {
      // This row scrolls sideways on a phone, so the provider you just picked
      // must not end up off the edge of the strip that shows it is picked.
      revealInStrip(btn);
      state.provider = btn.dataset.provider;
      for (const other of document.querySelectorAll('#provider-filter .seg__btn')) {
        other.classList.toggle('is-active', other === btn);
        // The class says which filter is on to the eye; aria-pressed is the
        // half a screen reader can hear. These are toggles in a group, not
        // tabs — the markup used to claim role="tablist" over children that
        // were never role="tab", which announced a pattern nothing implemented.
        other.setAttribute('aria-pressed', String(other === btn));
      }
      // A vendor chip is meaningless outside the library, and leaving a stale
      // one selected would silently filter the next OpenRouter view.
      if (!isLibrary(state.provider)) state.family = 'all';
      load();
    });
  }

  sortSelect.addEventListener('change', () => {
    state.sort = sortSelect.value;
    load();
  });

  document.getElementById('refresh-library').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    btn.textContent = t('models.refreshing');
    try {
      const status = await api.refreshModels();
      toast(t('models.libraryUpdated', { total: status.total.toLocaleString(localeTag()) }));
      await load();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = t('models.refreshNow');
    }
  });

  return {
    open(currentModelId) {
      state.current = currentModelId;
      dialog.showModal();
      load();
      // Opening the on-screen keyboard the instant a sheet appears is jarring
      // on a phone, so only autofocus where there is a real keyboard.
      if (!matchMedia('(hover: none)').matches) searchInput.focus();
    },
  };
}

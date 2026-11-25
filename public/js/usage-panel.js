import { t, currentLanguage } from './i18n.js';
import { escapeHtml } from './markdown.js';
import { rovingKeys } from './roving.js';
import { weekDays, rowsFor, callsByDay, heatmap, heatmapBy, shareBy, pace, busiest, usualDay, standing, knownLimits, overviewLimits, decisiveLimits, tightest, project } from './usage-math.js';
import { geminiDetail, orcaDetail, runcrateDetail, coarenaDetail } from './usage-detail.js';
import { machineTime, countOf, filesSize } from './free-share.js';
import { PROVIDER_FACTS } from './provider-facts.js';

/**
 * Settings → Usage, after Claude's (owner, 2026-10-31): a page per provider the
 * account has a key for — and an overview of them all — each with what is left,
 * when it resets, where the requests went, the week hour by hour, the pace, and
 * the money.
 *
 * Every figure says whose it is. "OpenRouter reports" is OpenRouter's own answer
 * about the account's own key; everything else is what Ephapse counted from its
 * own records, and the page says that rather than dressing a count up as a
 * limit. Nothing here is invented: a provider that does not say what is left is
 * shown without a bar, and a link to where it does say.
 *
 * @typedef {{ load: () => Promise<any>, sessions: () => Promise<any>, signOut: (id: string) => Promise<any>, providers: () => any, meta: () => any, user: () => any, onReport?: (report: any) => void, openKeys?: () => void }} Deps
 */

/** How often an open page asks again on its own, so what it shows keeps up with the turns. */
const LIVE_EVERY_MS = 60_000;

// The order it had, with every other provider in the table (provider-facts.js) after the routers.
const ORDER = [...new Set(['openrouter', 'google', 'orcarouter', ...PROVIDER_FACTS.map((fact) => fact.id), 'anthropic', 'openai'])];
/** Where each provider's own figures live, for the line under a provider that reports none. The table's are its facts'. @type {Record<string, string>} */
export const CONSOLE = {
  ...Object.fromEntries(PROVIDER_FACTS.map((fact) => [fact.id, fact.usage || fact.console])),
  google: 'https://aistudio.google.com/usage',
  anthropic: 'https://platform.claude.com/usage',
  openai: 'https://platform.openai.com/usage',
};
/** The provider pages with more to say than a bar (usage-detail.js). */
export const DETAILS = { google: geminiDetail, orcarouter: orcaDetail, runcrate: runcrateDetail, coarena: coarenaDetail };
const LIMITS_DOC = 'https://openrouter.ai/docs/api-reference/limits';

const locale = () => (currentLanguage() === 'vi' ? 'vi-VN' : 'en-US');
/** The providers a limit is made of: its own, a total's several, and none for the deployment's shared allowance. */
const providersOf = (limit) => limit.providers || (limit.provider ? [limit.provider] : []);
const firstDay = () => (currentLanguage() === 'vi' ? 1 : 0);
const pct = (n) => `${Math.round(Math.max(0, Math.min(1, n)) * 100)}%`;
const money = (n) => (n == null ? '—' : new Intl.NumberFormat(locale(), { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: n < 1 && n > 0 ? 4 : 2 }).format(n));
const count = (n) => new Intl.NumberFormat(locale()).format(n);
const when = (date, opts) => new Intl.DateTimeFormat(locale(), opts).format(date);
const resetAt = (date) => when(date, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const timeOf = (date) => when(date, new Date(date).toDateString() === new Date().toDateString() ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' });
/** Where more of a limit can be had: on OpenRouter, credit raises the free requests to 1,000 a day and a key's own cap is set on its page; elsewhere, its console. */
const MORE = { openrouter: { free: CONSOLE.openrouter, cap: 'https://openrouter.ai/settings/keys' } };
const moreAt = (provider, kind) => MORE[provider]?.[kind] || CONSOLE[provider] || null;
/** Of one provider's limit; null for a total of several, which has no one place. */
export const moreLink = (limit) => (providersOf(limit).length === 1 ? moreAt(providersOf(limit)[0], limit.kind) : null);

/** The routers by name, for the sentences that say whose limit it is. */
const ROUTER_NAMES = { ...Object.fromEntries(PROVIDER_FACTS.map((fact) => [fact.id, fact.label])), google: 'Google Gemini' };

/**
 * An own key by its place and the last characters of it: "Key 1
 * (…7a41)" — or "Key 1, …7a41" inside a sentence that is already in brackets.
 */
export function keyLabel(index, providers, { inline = false, provider = '' } = {}) {
  const raw = providers?.[provider]?.keys?.[index]?.hint || '';
  // The hint already reads "…7a41".
  const hint = raw ? (raw.startsWith('…') ? raw : `…${raw}`) : '';
  return t('usage.keyN', { n: String(index + 1), hint: hint ? (inline ? `, ${hint}` : ` (${hint})`) : '' });
}

/**
 * A limit by name, as a sentence uses it: "today's free requests on OpenRouter".
 * The key is named only when there are several, where it tells them apart.
 *
 * @param {{ kind: string, index?: number, provider?: string, providers?: any[] }} limit
 * @param {any} providers  the account's provider status, for the keys' hints
 * @param {number} keys  how many own keys that provider has
 */
export function limitName(limit, providers, keys) {
  // Every provider's together: it has no one name to give.
  if (limit.providers) return t(limit.kind === 'free' ? 'usage.name.freeAll' : 'usage.name.capAll');
  const provider = limit.provider || '';
  const key = keys > 1 && limit.index != null ? ` (${keyLabel(limit.index, providers, { inline: true, provider })})` : '';
  return t(`usage.name.${limit.kind}`, { key, provider: ROUTER_NAMES[provider] || provider });
}

/** How much of a limit, in its own unit: requests, dollars or tokens. */
export function limitAmount(limit, value) {
  return limit.unit === 'usd' ? money(value) : count(value);
}

// One provider's part of the page, drawn on its own: a figure that cannot be drawn costs that part
// and no other, and the page says which. A bad date once blanked all of it.
function drawn(provider, draw) {
  try {
    return draw();
  } catch {
    return `<p class="usage__note">${escapeHtml(t('usage.notShown', { provider }))}</p>`;
  }
}

/** Why a key's figures are not here: refused, waiting on its account, or not read. Only a key its provider refused is said to be. */
export function whyUnread(row, said) {
  if (row.reason === 'rejected') return t('usage.keyRejected', said);
  if (row.reason === 'refused' && row.why) return t(`usage.keyCause.${row.why}`, said);
  return row.status ? t('usage.keyUnread', { ...said, status: String(row.status) }) : t('usage.keyQuiet', said);
}

/** The bar the page draws for any limit: a label and its sub-line, the fill, the share used. */
function bar({ label, sub = '', used, limit, note = '' }) {
  const share = limit > 0 ? used / limit : 0;
  const tone = share >= 1 ? ' is-out' : share >= 0.8 ? ' is-close' : '';
  return `<div class="usage__limit">
    <div class="usage__limit-text"><span class="usage__limit-label">${escapeHtml(label)}</span>${sub ? `<span class="usage__limit-sub">${escapeHtml(sub)}</span>` : ''}</div>
    <div class="usage__bar${tone}" role="progressbar" aria-label="${escapeHtml(label)}" aria-valuemin="0" aria-valuemax="${limit}" aria-valuenow="${Math.min(used, limit)}"><span style="width:${pct(share)}"></span></div>
    <span class="usage__pct">${escapeHtml(note || t('usage.used', { pct: pct(share) }))}</span>
  </div>`;
}

const segmented = (name, options, current) =>
  `<div class="usage__seg" role="tablist">${options
    .map(([id, label]) => `<button type="button" role="tab" data-${name}="${id}" aria-selected="${id === current}" tabindex="${id === current ? 0 : -1}">${escapeHtml(label)}</button>`)
    .join('')}</div>`;

/** How the provider detail pages say a number, in this page's own words. */
const helpers = { count, money, pct, when, modelShort: (id) => String(id).replace(/^[^/]+\//, '') };

/** @param {HTMLElement} host @param {Deps} deps */
export function createUsagePanel(host, deps) {
  const view = { scope: 'all', where: 'model', week: 'grid', weekTable: false, report: null, sessions: null, loadedAt: 0, error: '' };
  rovingKeys(host, '[role="tab"]');
  /** The grid as drawn, for the line a pointed-at cell shows: its days, counts and what each was made of. */
  let cells = null;

  /** The providers this page has a tab for: the account's own keys, and any it used through the shared key. */
  function scopes() {
    const status = deps.providers() || {};
    const meta = deps.meta() || {};
    const used = new Set((view.report?.hours || []).map((h) => h.provider));
    const list = ORDER.filter((p) => status[p]?.own || used.has(p));
    return [['all', t('usage.overview')], ...list.map((p) => [p, meta[p]?.label || p])];
  }

  const ownKeys = (provider) => (view.report?.live?.[provider] || []).length;
  const routerName = (provider) => ROUTER_NAMES[provider] || provider;
  const named = (providers) => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(providers.map(routerName));
  /** A free id's name for a person: the part after the provider and the maker. */
  const modelName = (id) => String(id).split('/').pop();

  /**
   * The bar for one limit: its name, when it resets, how much is used — amber from
   * 80%, red at the limit. One with no key is a provider's total, or OrcaRouter's
   * workspace; a figure Ephapse counted says so, because it is not the provider's.
   * A total of several names every one it is made of, and which of them were counted
   * here; nothing is ever said in the name of a provider that is not in it.
   */
  function limitBar(l) {
    const provider = l.provider || '';
    const whose = routerName(provider);
    const label =
      l.kind === 'shared'
        ? t('usage.sharedMonth')
        : l.kind === 'deploy'
          ? t(`usage.deploy.${l.per}`, { provider: whose })
        : l.kind === 'day'
          ? t('usage.dayToday', { provider: whose, key: ownKeys(provider) > 1 ? ` · ${keyLabel(l.index, deps.providers(), { provider })}` : '' })
        : l.providers
          ? t(l.kind === 'free' ? 'usage.freeAll' : 'usage.capAll')
          : l.bucket
            ? t('usage.freeModel', { model: modelName(l.bucket) })
            : l.index == null
              ? t(l.kind === 'free' ? 'usage.freeTotal' : 'usage.capTotal', { provider: whose })
              : t(l.kind === 'free' ? 'usage.freeToday' : 'usage.keyLimit', { key: keyLabel(l.index, deps.providers(), { provider }) });
    const resets = l.to ? t('usage.resets', { when: resetAt(l.to) }) : l.interval ? t(`usage.interval.${l.interval}`) : l.never ? t('usage.noReset') : '';
    // Whose figure it is: each provider a total is made of, a day's dollars and a limit whose reset nobody
    // stated in their provider's name, and what was counted here as that.
    const counted = l.countedOf || (l.counted ? [l.provider] : []);
    const reported = providersOf(l).filter((one) => !counted.includes(one));
    const said = l.kind === 'deploy'
      ? [t('usage.countedShared'), l.spentUntil ? t(l.spentStated ? 'usage.spentUntil' : 'usage.spentHeld', { provider: whose, when: resetAt(new Date(l.spentUntil)) }) : '']
      : l.providers
        ? [reported.length ? t(reported.length > 1 ? 'usage.reportedByAll' : 'usage.reportedBy', { provider: named(reported) }) : '', counted.length ? t('usage.countedOf', { provider: named(counted) }) : '']
        : [l.counted ? t('usage.countedHere') : reported.length && (l.kind === 'day' || !resets) ? t('usage.reportedBy', { provider: whose }) : ''];
    // A date that is this app's own does not open a line that goes on to say whose the figure is (review N-4).
    const ours = l.to && l.ours && said.some((one) => one && one !== t('usage.countedHere'));
    const sub = (ours ? [...said, t('usage.resetsOurs', { when: resetAt(l.to) })] : [resets, ...said]).filter(Boolean).join(' · ');
    return bar({ label, sub, used: l.used, limit: l.limit, note: t('usage.ofLimit', { used: limitAmount(l, l.used), limit: limitAmount(l, l.limit) }) });
  }

  /** What the page says instead of a bar: a key that did not answer, a provider that reports no allowance. */
  function limitNotes(scope) {
    const out = [];
    const quiet = (provider) => (view.report.live?.[provider] || []).filter((live) => !live.ok);
    if (scope === 'all') {
      // Which key is the provider's page's to say; here, only that one needs looking at.
      for (const provider of Object.keys(view.report.live || {})) {
        const count = quiet(provider).length;
        if (count) out.push(`<p class="usage__note">${escapeHtml(t('usage.keysQuiet', { n: String(count), provider: routerName(provider) }))}</p>`);
      }
    } else if (view.report.live?.[scope]) {
      for (const live of quiet(scope)) {
        const key = keyLabel(live.index, deps.providers(), { provider: scope });
        out.push(`<p class="usage__note">${escapeHtml(whyUnread(live, { key, provider: routerName(scope) }))}</p>`);
      }
    }
    // Google says what its ceiling is only when it refuses for it, so until then there is a count and no bar.
    const geminiFree = view.report.free?.google;
    if (geminiFree && !(geminiFree.limit > 0) && (scope === 'all' || scope === 'google')) {
      out.push(`<p class="usage__note">${escapeHtml(t(scope === 'all' ? 'usage.geminiNoLimit' : 'usage.geminiNoLimitHere', { used: count(geminiFree.used || 0) }))}</p>`);
    }
    const orcaFree = view.report.free?.orcarouter;
    if (orcaFree && (scope === 'all' || scope === 'orcarouter')) {
      // No way to tell which ceiling applies yet, so both are said and neither is drawn.
      if (!(orcaFree.limit > 0) && orcaFree.tiers?.length) {
        const low = orcaFree.tiers[0];
        const high = orcaFree.tiers[orcaFree.tiers.length - 1];
        out.push(`<p class="usage__note">${escapeHtml(t('usage.orcaTierUnknown', { used: count(orcaFree.used || 0), low: count(low.rpd), high: count(high.rpd), usd: String(high.minPaidUsd) }))}</p>`);
      }
      if (scope === 'orcarouter') out.push(`<p class="usage__muted">${escapeHtml(t('usage.orcaNote'))} <a href="${CONSOLE.orcarouter}" target="_blank" rel="noopener">${escapeHtml(t('usage.openConsole'))} ↗</a></p>`);
    }
    // Its free allowance is in none of its answers: what was sent is counted here, and that is said (Runcrate).
    for (const [provider, free] of Object.entries(view.report.free || {})) {
      if (provider === 'orcarouter' || provider === 'google' || (scope !== 'all' && scope !== provider)) continue;
      out.push(
        `<p class="usage__note">${escapeHtml(t(`usage.freeCounted.${free.per || 'day'}`, { provider: routerName(provider), used: count(free.used || 0), when: resetAt(new Date(free.to)) }))} <a href="${CONSOLE[provider]}" target="_blank" rel="noopener">${escapeHtml(t('usage.openConsole'))} ↗</a></p>`,
      );
    }
    // On the deployment's key: whose count the bar is, and that what its provider says of it is not shown here.
    if (scope !== 'all' && view.report.deployment?.[scope]?.length) out.push(`<p class="usage__muted">${escapeHtml(t('usage.deployNote', { provider: routerName(scope) }))}</p>`);
    // A provider no key can be asked about. One that can, with no key of this account's, has nothing to say here.
    if (scope !== 'all' && scope !== 'google' && !view.report.live?.[scope]) {
      // No console known, no link: '#' in a new tab opened a second copy of the app (UI-010).
      const link = CONSOLE[scope] ? ` <a href="${CONSOLE[scope]}" target="_blank" rel="noopener">${escapeHtml(t('usage.openConsole'))} ↗</a>` : '';
      out.push(`<p class="usage__note">${escapeHtml(t('usage.noAllowance', { provider: deps.meta()?.[scope]?.label || scope }))}${link}</p>`);
    }
    return out.join('');
  }

  /**
   * The line at the top, after Claude's "On track. You should reach this
   * week's reset with room to spare.": where the tightest limit stands, and —
   * at the pace of its period so far — whether it lasts until it resets.
   */
  function headline(known) {
    const worst = tightest(known);
    if (!worst) {
      // With no limit to go by, what is below may be a provider's own figures, and is not called this app's count.
      const reported = standing(known) === 'unknown' && Object.entries(view.report.live || {}).some(([provider, rows]) => (view.scope === 'all' || view.scope === provider) && rows.some((live) => live.ok));
      return { text: t(reported ? 'usage.standing.figures' : `usage.standing.${standing(known)}`), tone: '' };
    }
    const now = new Date();
    const name = limitName(worst, deps.providers(), ownKeys(worst.provider));
    const share = worst.used / worst.limit;
    const resets = worst.to ? t('usage.head.resets', { when: resetAt(worst.to) }) : '';
    if (share >= 1) return { text: `${t('usage.head.out', { limit: name })}${resets ? ` ${resets}` : ''}`, tone: 'out', limit: worst };
    const ahead = project(worst, now);
    if (share >= 0.8) {
      const pace = ahead?.runsOut ? ` ${t('usage.head.paceOut', { time: timeOf(ahead.runsOut) })}` : '';
      return { text: `${t('usage.head.close', { pct: pct(share), limit: name })}${pace}${resets ? ` ${resets}` : ''}`, tone: 'close', limit: worst };
    }
    // Under 80% nothing is said to worry anybody (owner, 2026-11-04), a pace included.
    if (ahead && !ahead.runsOut) return { text: t('usage.head.onTrack'), tone: '' };
    return { text: t('usage.standing.ok'), tone: '' };
  }

  /**
   * The line under it: which model most of this week's requests went to, and —
   * when it is also most of the week's cost — that a lighter one would make the
   * credit last. The same week for both: the report's rows go back two weeks,
   * not to the start of the month. Said only with enough requests for a share
   * to mean something.
   */
  function insight(rows) {
    const days = weekDays(new Date(), firstDay());
    const share = shareBy(rows, days, 'model');
    const total = share.reduce((n, s) => n + s.calls, 0);
    if (total < 3 || !share.length) return '';
    const top = share[0];
    const name = String(top.name).replace(/^[^/]+\//, '');
    let text = t('usage.insight.model', { model: name, pct: pct(top.share) });
    const week = rows.filter((r) => new Date(r.at) >= days[0]);
    const cost = week.reduce((n, r) => n + (r.cost || 0), 0);
    const mine = week.filter((r) => r.model === top.name).reduce((n, r) => n + (r.cost || 0), 0);
    if (cost >= 0.01 && mine / cost >= 0.6) text += ` ${t('usage.insight.cost', { pct: pct(mine / cost) })}`;
    return text;
  }

  /** What to do about a limit nearly or wholly used: get more of it, or stop riding the shared one. */
  function moreOf(limit) {
    if (!limit) return '';
    if (limit.kind === 'shared') return deps.openKeys ? `<div class="usage__actions"><button type="button" class="btn btn--small" data-open-keys>${escapeHtml(t('usage.addOwnKey'))}</button></div>` : '';
    const places = providersOf(limit).map((provider) => [provider, moreAt(provider, limit.kind)]).filter(([, href]) => href);
    if (!places.length) return '';
    // One place to each provider a total is made of, by name.
    return `<div class="usage__actions">${places.map(([provider, href]) => `<a class="btn btn--small" href="${href}" target="_blank" rel="noopener">${escapeHtml(places.length > 1 ? t('usage.getMoreOn', { provider: routerName(provider) }) : t('usage.getMore'))} ↗</a>`).join('')}</div>`;
  }

  /** The resets the page knows of, soonest first, each once. */
  function resets(known) {
    const seen = new Set();
    const list = known
      .filter((l) => l.to && l.per !== 'minute')
      .map((l) => ({
        at: l.to,
        what:
          l.kind === 'shared'
            ? t('usage.resetShared')
            : l.bucket
              ? t('usage.freeModel', { model: modelName(l.bucket) })
              : l.kind === 'deploy'
                ? t('usage.resetDeploy', { provider: routerName(l.provider) })
              : l.kind === 'day'
                ? t('usage.resetDay', { provider: routerName(l.provider) })
              : l.kind === 'free'
                ? t('usage.resetFree', { provider: routerName(l.provider) })
                : l.index == null
                  ? t('usage.resetBudgetTotal', { provider: routerName(l.provider) })
                  : t('usage.resetBudget', { key: keyLabel(l.index, deps.providers(), { provider: l.provider }) }),
      }))
      .filter((r) => !seen.has(r.what) && seen.add(r.what))
      .sort((a, b) => a.at - b.at);
    if (!list.length) return `<p class="usage__strong">${escapeHtml(t('usage.noResets'))}</p><p class="usage__muted">${escapeHtml(t('usage.noResetsHint'))}</p>`;
    return `<ul class="usage__resets">${list.map((r) => `<li><span>${escapeHtml(r.what)}</span><span class="usage__muted">${escapeHtml(when(r.at, { weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))}</span></li>`).join('')}</ul>`;
  }

  /**
   * One day's requests by provider, or by model on a provider's page: the day pointed
   * at, and otherwise today (owner, 2026-11-06).
   *
   * @param {string} scope @param {any[]} rows @param {Date} day
   */
  function dayShare(scope, rows, day) {
    const share = shareBy(rows, [day], scope === 'all' ? 'provider' : 'model');
    const name = (n) => (scope === 'all' ? deps.meta()?.[n]?.label || n : String(n).replace(/^[^/]+\//, ''));
    const said = when(day, { weekday: 'long', day: 'numeric', month: 'numeric' });
    const lines = share
      .slice(0, 8)
      .map((s) => `<div class="usage__limit"><div class="usage__limit-text"><span class="usage__limit-label" title="${escapeHtml(s.name)}">${escapeHtml(name(s.name))}</span><span class="usage__limit-sub">${escapeHtml(t('usage.requests', { n: count(s.calls) }))}</span></div><div class="usage__bar"><span style="width:${pct(s.share)}"></span></div><span class="usage__pct">${pct(s.share)}</span></div>`)
      .join('');
    return `<p class="usage__dayname">${escapeHtml(said)}</p>${lines || `<p class="usage__muted">${escapeHtml(t('usage.nothingThisDay'))}</p>`}`;
  }

  /** "By model": this week's requests by day, then what one day's were made of. */
  function byModel(scope, rows) {
    const days = weekDays(new Date(), firstDay());
    const perDay = callsByDay(rows, days);
    const most = Math.max(1, ...perDay);
    const today = new Date().toDateString();
    const columns = days
      .map((d, i) => {
        const h = perDay[i] ? Math.max(4, Math.round((perDay[i] / most) * 100)) : 3;
        const label = when(d, { weekday: 'short' });
        const isToday = d.toDateString() === today;
        return `<button type="button" class="usage__day${isToday ? ' is-today is-at' : ''}" data-week-day="${i}" aria-pressed="${isToday}" aria-label="${escapeHtml(`${when(d, { weekday: 'long' })}: ${t('usage.requests', { n: count(perDay[i]) })}`)}"><span class="usage__col" style="height:${h}%"></span><span>${escapeHtml(label)}</span></button>`;
      })
      .join('');
    const pick = days.find((d) => d.toDateString() === today) || days[0];
    return `<p class="usage__muted">${escapeHtml(t('usage.shareThisWeek'))}</p><div class="usage__days" role="group" aria-label="${escapeHtml(t('usage.shareThisWeek'))}">${columns}</div><div class="usage__dayshare" aria-live="polite">${dayShare(scope, rows, pick)}</div>`;
  }

  /** The day pointed at, or today once nothing is. Only the lines change, so the page does not jump. */
  function showDay(index) {
    const box = /** @type {HTMLElement | null} */ (host.querySelector('.usage__dayshare'));
    if (!box || !view.report) return;
    const days = weekDays(new Date(), firstDay());
    const today = days.findIndex((d) => d.toDateString() === new Date().toDateString());
    const at = index == null ? (today < 0 ? 0 : today) : index;
    for (const button of /** @type {NodeListOf<HTMLElement>} */ (host.querySelectorAll('.usage__day'))) {
      const on = Number(button.dataset.weekDay) === at;
      button.classList.toggle('is-at', on);
      button.setAttribute('aria-pressed', String(on));
    }
    box.innerHTML = dayShare(view.scope, rowsFor(view.report.hours, view.scope), days[at]);
  }

  /** "By device": every sign-in of this password still able to sign in, each signed out on its own. */
  function byDevice() {
    if (!view.sessions) return `<p class="usage__muted">${escapeHtml(t('common.loading'))}</p>`;
    const rows = view.sessions
      .map(
        (s) => `<div class="usage__device">
          <div class="usage__limit-text">
            <span class="usage__limit-label">${escapeHtml(s.agent || t('usage.unknownBrowser'))}${s.network ? ` <span class="usage__muted">· ${escapeHtml(s.network)}</span>` : ''}${s.current ? ` <span class="usage__badge">${escapeHtml(t('usage.thisDevice'))}</span>` : ''}</span>
            <span class="usage__limit-sub">${escapeHtml(t('usage.signedIn', { when: when(new Date(s.createdAt), { day: 'numeric', month: 'short' }) }))}</span>
          </div>
          ${s.current ? '' : `<button type="button" class="btn btn--ghost btn--small" data-sign-out="${escapeHtml(s.id)}">${escapeHtml(t('usage.signOut'))}</button>`}
        </div>`,
      )
      .join('');
    return `${rows}<p class="usage__muted usage__device-hint">${escapeHtml(t('usage.signOutHint'))}</p>`;
  }

  /** "This week": the line about it, then the grid of hours — or the same as a table. */
  function thisWeek(rows) {
    const days = weekDays(new Date(), firstDay());
    const grid = heatmap(rows, days);
    const top = busiest(grid);
    const usual = usualDay(rows);
    const weekday = (n) => when(new Date(2026, 0, 4 + n), { weekday: 'long' }); // 4 Jan 2026 is a Sunday
    const said = top
      ? `${t('usage.heaviest', { when: t('usage.when', { day: when(days[top.day], { weekday: 'long' }), part: t(`usage.part.${top.part}`) }) })}${usual != null ? ` ${t('usage.usually', { day: weekday(usual) })}` : ''}`
      : t('usage.nothingThisWeek');
    const max = Math.max(1, ...grid.flat());
    const level = (n) => (n === 0 ? 0 : Math.min(5, Math.ceil((n / max) * 5)));
    const table = view.weekTable;
    // One control with two faces, as Claude draws it — and room between it and what it switches.
    const switcher = `<div class="usage__views" role="group" aria-label="${escapeHtml(t('usage.viewAs'))}"><button type="button" data-week-view="grid" aria-pressed="${!table}" aria-label="${escapeHtml(t('usage.asGrid'))}" title="${escapeHtml(t('usage.asGrid'))}">${ICON.chart}</button><button type="button" data-week-view="table" aria-pressed="${table}" aria-label="${escapeHtml(t('usage.asTable'))}" title="${escapeHtml(t('usage.asTable'))}">${ICON.table}</button></div>`;
    const hourName = (h) => when(new Date(2026, 0, 1, h), { hour: 'numeric' });
    // The scale is one piece: on a phone it moves under the line whole, not a square at a time.
    const legend = `<div class="usage__legend"><p class="usage__muted">${escapeHtml(t('usage.heatHint'))}</p><span class="usage__scale"><span class="usage__muted">0</span>${[0, 1, 2, 3, 4, 5].map((l) => `<span class="usage__cell l${l}"></span>`).join('')}<span class="usage__muted">${count(max)}</span></span></div>`;
    // Claude's table: a row a day, a column an hour, every count — in a box of
    // its own that scrolls both ways, the day and the hour staying in view.
    const body = table
      ? `<div class="usage__tablewrap" role="region" aria-label="${escapeHtml(t('usage.asTable'))}" tabindex="0"><table class="usage__hours"><thead><tr><th scope="col">${escapeHtml(t('usage.day'))}</th>${grid[0]
          .map((_, h) => `<th scope="col">${escapeHtml(hourName(h))}</th>`)
          .join('')}</tr></thead><tbody>${days
          .map((d, i) => `<tr><th scope="row">${escapeHtml(when(d, { weekday: 'long' }))}</th>${grid[i].map((n) => `<td${n ? '' : ' class="is-zero"'}>${count(n)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table></div>${legend}`
      : // Claude's grid: pointing at an hour — or moving to it with the arrows —
        // says when it was, how many requests, and what they were made of.
        `<div class="usage__heatwrap"><div class="usage__heat" role="group" tabindex="0" aria-label="${escapeHtml(`${said} ${t('usage.heatKeys')}`)}">${days
          .map(
            (d, i) =>
              `<span class="usage__heat-day">${escapeHtml(when(d, { weekday: 'short', day: 'numeric' }))}</span>${grid[i]
                .map((n, h) => `<span class="usage__cell l${level(n)}" data-d="${i}" data-h="${h}"></span>`)
                .join('')}`,
          )
          .join('')}<span></span>${[0, 6, 12, 18].map((h) => `<span class="usage__heat-hour" style="grid-column:${h + 2} / span 6">${escapeHtml(hourName(h))}</span>`).join('')}</div>
          <div class="usage__tip" role="status" aria-live="polite" hidden></div></div>${legend}`;
    cells = table ? null : { days, grid, parts: heatmapBy(rows, days, view.scope === 'all' ? 'provider' : 'model'), level, at: cells?.at || null };
    return `<p>${escapeHtml(said)}</p>${switcher}${body}`;
  }

  /** "Pace": this week so far beside last week, as a line — requests, cumulative. */
  function paceChart(rows) {
    const now = new Date();
    const p = pace(rows, now, firstDay());
    const top = Math.max(1, p.lastWeek.at(-1) || 0, p.thisWeek.at(-1) || 0);
    const W = 640;
    const H = 200;
    const x = (i) => 40 + (i / 167) * (W - 60);
    const y = (n) => H - 24 - (n / top) * (H - 44);
    const line = (list) => list.map((n, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(n).toFixed(1)}`).join('');
    // Not `pct`, which stops at 100: two and a half times last week is 150% more.
    const whole = (n) => count(Math.round(Math.abs(n) * 100));
    const said = p.change == null ? t('usage.paceNew') : p.change >= 0 ? t('usage.paceMore', { pct: whole(p.change) }) : t('usage.paceLess', { pct: whole(p.change) });
    const days = weekDays(now, firstDay());
    const ticks = days.map((d, i) => `<text x="${x(i * 24 + 12).toFixed(1)}" y="${H - 4}" text-anchor="middle">${escapeHtml(when(d, { weekday: 'short' }))}</text>`).join('');
    const end = p.thisWeek.length - 1;
    // Near the right edge the label goes to the dot's left, or it runs off the chart.
    const late = x(end) > W - 140;
    const labelX = late ? x(end) - 8 : x(end) + 8;
    return `<p>${escapeHtml(said)}</p><p class="usage__muted">${escapeHtml(t('usage.paceHint'))}</p>
      <svg class="usage__pace" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(said)}">
        <line x1="40" x2="${W - 20}" y1="${y(top)}" y2="${y(top)}" class="usage__grid"/><line x1="40" x2="${W - 20}" y1="${y(top / 2)}" y2="${y(top / 2)}" class="usage__grid"/><line x1="40" x2="${W - 20}" y1="${y(0)}" y2="${y(0)}" class="usage__grid"/>
        <text x="34" y="${y(top) + 4}" text-anchor="end">${count(top)}</text><text x="34" y="${y(0) + 4}" text-anchor="end">0</text>
        <path d="${line(p.lastWeek)}" class="usage__usual"/>
        <path d="${line(p.thisWeek)}L${x(end).toFixed(1)},${y(0)}L${x(0)},${y(0)}Z" class="usage__area"/>
        <path d="${line(p.thisWeek)}" class="usage__now"/>
        <circle cx="${x(end).toFixed(1)}" cy="${y(p.thisWeek.at(-1)).toFixed(1)}" r="4" class="usage__dot"/>
        <text x="${labelX.toFixed(1)}" y="${(y(p.thisWeek.at(-1)) + (late ? 18 : 4)).toFixed(1)}" text-anchor="${late ? 'end' : 'start'}" class="usage__label">${escapeHtml(t('usage.thisWeekN', { n: count(p.thisWeek.at(-1)) }))}</text>
        <text x="${W - 20}" y="${(y(p.lastWeek.at(-1)) - 6).toFixed(1)}" text-anchor="end" class="usage__label usage__label--usual">${escapeHtml(t('usage.lastWeekN', { n: count(p.lastWeek.at(-1) || 0) }))}</text>
        ${ticks}
      </svg>`;
  }

  /** The money: what OpenRouter says each key spent and has left, and what Ephapse estimates for the rest. */
  function credits(scope) {
    const parts = [];
    const lives = (view.report.live?.openrouter || []).filter((live) => live.ok);
    // Only what was said: the keys that state a figure, added up, and "—" when none does.
    const sum = (read) => {
      const known = lives.map(read).filter((n) => n != null);
      return known.length ? known.reduce((a, b) => a + b, 0) : null;
    };
    // The Overview adds a provider's keys up; each one by itself is on the provider's page.
    if (scope === 'all' && lives.length) {
      const capped = lives.filter((live) => live.limit);
      // What is left of them all is a claim about each: said only when every one says its own.
      const told = capped.length > 0 && capped.every((live) => live.limit.remaining != null);
      parts.push(`<div class="usage__credit">
          <p class="usage__strong">OpenRouter</p>
          <div class="usage__spend">
            <div><span class="usage__muted">${escapeHtml(t('usage.spentToday'))}</span><strong>${money(sum((live) => live.spend?.today))}</strong></div>
            <div><span class="usage__muted">${escapeHtml(t('usage.spentWeek'))}</span><strong>${money(sum((live) => live.spend?.week))}</strong></div>
            <div><span class="usage__muted">${escapeHtml(t('usage.spentMonth'))}</span><strong>${money(sum((live) => live.spend?.month))}</strong></div>
          </div>
          ${told ? `<p>${escapeHtml(t('usage.keysLimitLine', { left: money(capped.reduce((n, live) => n + live.limit.remaining, 0)), limit: money(capped.reduce((n, live) => n + live.limit.amount, 0)) }))}</p>` : ''}
        </div>`);
    }
    if (scope === 'openrouter') {
      for (const live of lives) {
        parts.push(`<div class="usage__credit">
          <p class="usage__strong">${escapeHtml(keyLabel(live.index, deps.providers(), { provider: 'openrouter' }))}</p>
          <div class="usage__spend">
            <div><span class="usage__muted">${escapeHtml(t('usage.spentToday'))}</span><strong>${money(live.spend.today)}</strong></div>
            <div><span class="usage__muted">${escapeHtml(t('usage.spentWeek'))}</span><strong>${money(live.spend.week)}</strong></div>
            <div><span class="usage__muted">${escapeHtml(t('usage.spentMonth'))}</span><strong>${money(live.spend.month)}</strong></div>
          </div>
          ${live.limit ? `<p>${escapeHtml(live.limit.remaining == null ? t('usage.keyLimitUnsaid', { limit: money(live.limit.amount) }) : t('usage.keyLimitLine', { left: money(live.limit.remaining), limit: money(live.limit.amount) }))}</p>` : live.noLimit ? `<p class="usage__muted">${escapeHtml(t('usage.noKeyLimit'))}</p>` : ''}
          ${live.neverPaid === true ? `<p class="usage__muted">${escapeHtml(t('usage.neverPaid'))}</p>` : ''}
        </div>`);
      }
    }
    if (scope === 'openrouter' || (scope === 'all' && lives.length)) {
      parts.push(`<div class="usage__actions"><a class="btn btn--ghost btn--small" href="https://openrouter.ai/settings/credits" target="_blank" rel="noopener">${escapeHtml(t('usage.buyCredits'))} ↗</a><span class="usage__muted">${escapeHtml(t('usage.autoTopUp'))}</span></div>`);
    }
    // OrcaRouter says what credit a key can draw on, and nothing else about it.
    const orcas = (view.report.live?.orcarouter || []).filter((live) => live.ok && live.balance != null);
    if (scope === 'orcarouter') {
      for (const live of orcas) {
        parts.push(`<div class="usage__credit"><p class="usage__strong">${escapeHtml(keyLabel(live.index, deps.providers(), { provider: 'orcarouter' }))}</p><p>${escapeHtml(t('usage.orcaBalance', { amount: money(live.balance) }))}</p></div>`);
      }
    } else if (scope === 'all' && orcas.length) {
      // Keys of one workspace all answer with its one wallet, so it is counted once.
      const total = [...new Set(orcas.map((live) => live.balance))].reduce((a, b) => a + b, 0);
      parts.push(`<div class="usage__credit"><p class="usage__strong">OrcaRouter</p><p>${escapeHtml(t('usage.orcaBalance', { amount: money(total) }))}</p></div>`);
    }
    if (scope === 'orcarouter' || (scope === 'all' && orcas.length)) {
      parts.push(`<div class="usage__actions"><a class="btn btn--ghost btn--small" href="${CONSOLE.orcarouter}" target="_blank" rel="noopener">${escapeHtml(t('usage.buyCreditsOrca'))} ↗</a></div>`);
    }
    // Every other provider that says what it holds or has spent: its own figure, in its own name.
    for (const [provider, rows] of Object.entries(view.report.live || {})) {
      if (provider === 'openrouter' || provider === 'orcarouter' || (scope !== 'all' && scope !== provider)) continue;
      parts.push(drawn(routerName(provider), () => accountCredit(provider, rows)));
    }
    // The month as the server counts it (CODE-066): the hour rows reach back fifteen
    // days, so summing them came out too low from the 16th on.
    const month = scope === 'all' ? view.report.month : view.report.monthByProvider?.[scope];
    const estimate = Number(month?.cost) || 0;
    const calls = Number(month?.calls) || 0;
    parts.push(`<p>${escapeHtml(t('usage.estimate', { cost: money(estimate), n: count(calls) }))}</p><p class="usage__muted">${escapeHtml(t('usage.estimateHint'))}</p>`);
    return parts.join('');
  }

  /** What a provider's account holds or has spent today, in its own name, and where it says so itself. */
  function accountCredit(provider, rows) {
    const lines = (rows || []).filter((live) => live.ok).flatMap((live) => {
      const balance = live.workspace?.balance ?? live.balance;
      return [
        ...(balance != null ? [t('usage.balanceReported', { provider: routerName(provider), amount: money(balance) })] : []),
        ...(live.usdPerDay > 0 && live.usedUsd != null ? [t('usage.dayReported', { provider: routerName(provider), used: money(live.usedUsd), limit: money(live.usdPerDay) })] : []),
      ];
    });
    // Keys of one workspace all answer with its one balance, so it is said once.
    const said = lines.length ? `<div class="usage__credit"><p class="usage__strong">${escapeHtml(routerName(provider))}</p>${[...new Set(lines)].map((line) => `<p>${escapeHtml(line)}</p>`).join('')}</div>` : '';
    const link = rows?.length ? `<div class="usage__actions"><a class="btn btn--ghost btn--small" href="${CONSOLE[provider]}" target="_blank" rel="noopener">${escapeHtml(t('usage.openConsole'))} ↗</a></div>` : '';
    return `${said}${link}`;
  }

  /**
   * This month's free share (server/freeShares.js, owner 2026-11-13): what the account has used
   * of it, as a bar for each of searches, files and the cloud computer (owner, 2026-11-17: the
   * same bar, colours and thresholds as every other usage row), and when it starts again. How
   * the share was worked out is not explained here any more. On the overview only; absent when
   * the ceilings are off or the server could not work it out.
   */
  function freeShareCard() {
    const share = view.scope === 'all' ? view.report.freeShare : null;
    // The files line stands apart from the ceilings: files are limited whether or not they are on.
    const storage = view.scope === 'all' ? view.report.storage : null;
    const filesBar = storage && storage.limitBytes != null ? `<div data-storage>${bar({ label: t('usage.share.files', { used: filesSize(storage.usedBytes), limit: filesSize(storage.limitBytes) }), used: storage.usedBytes, limit: storage.limitBytes })}</div>` : '';
    if (!share || !share.enforced) return filesBar ? `<section class="usage__credit" data-free-share><h4>${escapeHtml(t('usage.share.title'))}</h4><div class="usage__limits">${filesBar}</div></section>` : '';
    const date = when(new Date(share.endsAt), { day: 'numeric', month: 'long', timeZone: 'UTC' });
    // A paid plan's bars count its own month and the share together, over the larger of the two (what the meter allows).
    const together = share.withPlan === true;
    const bars = [bar({ label: together ? t('usage.share.searchesPlan', { used: countOf(share.searches.used), of: countOf(share.searches.share) }) : t('usage.share.searches', { used: countOf(share.searches.used), share: countOf(share.searches.share) }), used: share.searches.used, limit: share.searches.share })];
    if (filesBar) bars.push(filesBar);
    if (share.machine.shareMills != null) bars.push(bar({ label: together ? t('usage.share.machinePlan', { used: machineTime(share.machine.usedMills), of: machineTime(share.machine.shareMills) }) : t('usage.share.machine', { used: machineTime(share.machine.usedMills), share: machineTime(share.machine.shareMills) }), used: share.machine.usedMills, limit: share.machine.shareMills }));
    const lines = [`<div class="usage__limits">${bars.join('')}</div>`, `<p class="usage__muted">${escapeHtml(t('usage.share.starts', { date }))}</p>`];
    // A billable account is charged when the free keys are dry, never sent to the free engines for the rest of the month.
    if (share.dry) lines.push(`<p class="usage__note">${escapeHtml(share.billable ? t('usage.share.dryBilled') : t('usage.share.dry', { date }))}</p>`);
    if (share.joinedOn > 1) lines.push(`<p class="usage__muted">${escapeHtml(t('usage.share.late', { day: String(share.joinedOn), days: String(share.daysInMonth), left: String(share.daysInMonth - share.joinedOn + 1) }))}</p>`);
    return `<section class="usage__credit" data-free-share><h4>${escapeHtml(t('usage.share.title'))}</h4>${lines.join('')}</section>`;
  }

  function paint() {
    if (view.error) {
      host.innerHTML = `<p class="usage__note">${escapeHtml(view.error)}</p><button type="button" class="btn btn--ghost btn--small" data-refresh>${escapeHtml(t('usage.retry'))}</button>`;
      return;
    }
    if (!view.report) {
      host.innerHTML = `<p class="usage__muted">${escapeHtml(t('common.loading'))}</p>`;
      return;
    }
    const tabs = scopes();
    if (!tabs.some(([id]) => id === view.scope)) view.scope = 'all';
    const rows = rowsFor(view.report.hours, view.scope);
    // What the bars show, and what the warning goes by: on a provider's page every
    // key has a bar and only the one in use can raise a warning.
    const known = view.scope === 'all' ? overviewLimits(view.report) : knownLimits(view.report, view.scope);
    // When each comes back is still each provider's own: their days do not turn over together.
    const coming = knownLimits(view.report, view.scope);
    const head = headline(decisiveLimits(view.report, view.scope));
    const said = insight(rows);
    const notes = limitNotes(view.scope);
    // A repaint replaces the table; whoever was scrolled along it stays where they were.
    const box = /** @type {HTMLElement | null} */ (host.querySelector('.usage__tablewrap'));
    const scrolled = box ? [box.scrollLeft, box.scrollTop] : null;
    host.innerHTML = `<div class="usage">
      ${tabs.length > 2 ? segmented('scope', tabs, view.scope) : ''}
      <div class="usage__lead">
        <p class="usage__head${head.tone ? ` is-${head.tone}` : ''}">${escapeHtml(head.text)}</p>
        ${said ? `<p class="usage__muted usage__insight">${escapeHtml(said)}</p>` : ''}
        ${head.tone ? moreOf(head.limit) : ''}
      </div>
      ${freeShareCard()}
      <div class="usage__limits">${known.map(limitBar).join('')}${notes}${known.length || notes ? '' : `<p class="usage__muted">${escapeHtml(t('usage.noLimitsKnown'))}</p>`}</div>
      ${DETAILS[view.scope] ? drawn(routerName(view.scope), () => DETAILS[view.scope](view.report, { ...helpers, keyLabel: (index, provider) => keyLabel(index, deps.providers(), { provider }) })) : ''}
      <section><h4>${escapeHtml(t('usage.resetsTitle'))}</h4>${resets(coming)}</section>
      <section><h4>${escapeHtml(t('usage.whereTitle'))}</h4>${segmented('where', [['model', t(view.scope === 'all' ? 'usage.byProvider' : 'usage.byModel')], ['device', t('usage.byDevice')]], view.where)}<div class="usage__where">${view.where === 'device' ? byDevice() : byModel(view.scope, rows)}</div></section>
      <section><h4>${escapeHtml(t('usage.weekTitle'))}</h4>${segmented('week', [['grid', t('usage.thisWeek')], ['pace', t('usage.pace')]], view.week)}<div class="usage__week">${view.week === 'pace' ? paceChart(rows) : thisWeek(rows)}</div></section>
      <section><h4>${escapeHtml(t('usage.creditsTitle'))}</h4>${credits(view.scope)}</section>
      <footer class="usage__foot"><span class="usage__muted">${escapeHtml(t('usage.updated', { when: when(new Date(view.loadedAt), { hour: 'numeric', minute: '2-digit', second: '2-digit' }) }))}</span><button type="button" class="icon-btn" data-refresh aria-label="${escapeHtml(t('usage.refresh'))}" title="${escapeHtml(t('usage.refresh'))}">${ICON.refresh}</button><a href="${LIMITS_DOC}" target="_blank" rel="noopener">${escapeHtml(t('usage.learnLimits'))}</a></footer>
    </div>`;
    const again = /** @type {HTMLElement | null} */ (host.querySelector('.usage__tablewrap'));
    if (again && scrolled) [again.scrollLeft, again.scrollTop] = scrolled;
  }

  /** The line beside a cell: the day and hour, the requests, and what they were made of. */
  function showTip(d, h) {
    const wrap = host.querySelector('.usage__heatwrap');
    const cell = /** @type {HTMLElement | null} */ (host.querySelector(`.usage__cell[data-d="${d}"][data-h="${h}"]`));
    const tip = /** @type {HTMLElement | null} */ (host.querySelector('.usage__tip'));
    if (!cells || !wrap || !cell || !tip) return;
    cells.at = { d, h };
    for (const on of host.querySelectorAll('.usage__cell.is-at')) on.classList.remove('is-at');
    cell.classList.add('is-at');
    const n = cells.grid[d][h];
    const name = (p) => (view.scope === 'all' ? deps.meta()?.[p]?.label || p : String(p).replace(/^[^/]+\//, ''));
    const hour = when(new Date(2026, 0, 1, h), { hour: 'numeric' });
    tip.innerHTML = `<p class="usage__tip-when">${escapeHtml(`${when(cells.days[d], { weekday: 'long' })}, ${hour}`)}</p>
      <p class="usage__tip-total"><span class="usage__cell l${cells.level(n)}"></span><strong>${count(n)}</strong> ${escapeHtml(t('usage.tipRequests'))}</p>
      ${cells.parts[d][h]
        .slice(0, 5)
        .map((p) => `<p class="usage__tip-part"><span>${count(p.calls)}</span> ${escapeHtml(name(p.name))}</p>`)
        .join('')}`;
    tip.hidden = false;
    // Beside the cell, on the side with room; never past the grid's edges.
    const box = wrap.getBoundingClientRect();
    const at = cell.getBoundingClientRect();
    const right = at.right - box.left + 8;
    const left = at.left - box.left - tip.offsetWidth - 8;
    tip.style.left = `${right + tip.offsetWidth <= box.width ? right : Math.max(0, left)}px`;
    tip.style.top = `${Math.max(0, Math.min(at.top - box.top - 6, box.height - tip.offsetHeight))}px`;
  }

  function hideTip() {
    const tip = /** @type {HTMLElement | null} */ (host.querySelector('.usage__tip'));
    if (tip) tip.hidden = true;
    for (const on of host.querySelectorAll('.usage__cell.is-at')) on.classList.remove('is-at');
  }

  host.addEventListener('pointerover', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    const cell = /** @type {HTMLElement | null} */ (target.closest('.usage__cell[data-d]'));
    if (cell) showTip(Number(cell.dataset.d), Number(cell.dataset.h));
    const day = /** @type {HTMLElement | null} */ (target.closest('.usage__day'));
    if (day) showDay(Number(day.dataset.weekDay));
  });
  host.addEventListener('pointerout', (event) => {
    const into = /** @type {HTMLElement | null} */ (event.relatedTarget);
    const target = /** @type {HTMLElement} */ (event.target);
    if (target.closest('.usage__heat') && !into?.closest?.('.usage__heat')) hideTip();
    if (target.closest('.usage__days') && !into?.closest?.('.usage__days')) showDay(null);
  });
  // The arrows walk the grid; the line follows.
  host.addEventListener('keydown', (event) => {
    if (!cells || !/** @type {HTMLElement} */ (event.target).classList?.contains('usage__heat')) return;
    const step = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[event.key];
    if (!step) {
      if (event.key === 'Escape') hideTip();
      return;
    }
    event.preventDefault();
    const from = cells.at || { d: 0, h: 0 };
    showTip(Math.min(cells.days.length - 1, Math.max(0, from.d + step[0])), Math.min(23, Math.max(0, from.h + step[1])));
  });
  host.addEventListener('focusin', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (cells && target.classList?.contains('usage__heat')) showTip(cells.at?.d ?? 0, cells.at?.h ?? 0);
    const day = /** @type {HTMLElement | null} */ (target.closest?.('.usage__day'));
    if (day) showDay(Number(day.dataset.weekDay));
  });
  host.addEventListener('focusout', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (target.classList?.contains('usage__heat')) hideTip();
    if (target.closest?.('.usage__day') && !/** @type {HTMLElement | null} */ (event.relatedTarget)?.closest?.('.usage__day')) showDay(null);
  });

  let loading = null;
  async function load() {
    // Asked twice at once — a tab opened as the minute came round — one request.
    if (loading) return loading;
    view.error = '';
    if (!view.report) paint();
    loading = (async () => {
      try {
        view.report = await deps.load();
        view.loadedAt = Date.now();
        deps.onReport?.(view.report);
      } catch (err) {
        // A page already showing figures keeps them; only a first load shows the failure.
        if (!view.report) view.error = err.message || t('usage.failed');
      }
      paint();
    })().finally(() => {
      loading = null;
    });
    return loading;
  }

  // While the page is on screen, it keeps up on its own: asked again each
  // minute, and as soon as it is looked at after longer than that.
  const visible = () => document.visibilityState === 'visible' && !!host.offsetParent;
  const stale = () => Date.now() - view.loadedAt >= LIVE_EVERY_MS;
  setInterval(() => {
    if (view.report && visible() && stale()) load();
  }, 15_000);
  document.addEventListener('visibilitychange', () => {
    if (view.report && visible() && stale()) load();
  });

  async function loadSessions() {
    try {
      view.sessions = (await deps.sessions()).sessions || [];
    } catch {
      view.sessions = [];
    }
    paint();
  }

  host.addEventListener('click', async (event) => {
    const target = /** @type {HTMLElement} */ (event.target).closest('button');
    if (!target) return;
    if (target.dataset.scope) view.scope = target.dataset.scope;
    else if (target.dataset.where) {
      view.where = target.dataset.where;
      if (view.where === 'device') loadSessions();
    } else if (target.dataset.week) view.week = target.dataset.week;
    else if (target.dataset.weekView) view.weekTable = target.dataset.weekView === 'table';
    else if (target.hasAttribute('data-open-keys')) {
      deps.openKeys?.();
      return;
    } else if (target.hasAttribute('data-refresh')) {
      load();
      if (view.where === 'device') loadSessions();
      return;
    } else if (target.dataset.signOut) {
      target.disabled = true;
      try {
        await deps.signOut(target.dataset.signOut);
        await loadSessions();
      } catch {
        target.disabled = false;
      }
      return;
    } else return;
    paint();
  });

  return { load, paint };
}

const svg = (paths) => `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICON = {
  chart: svg('<path d="M4 16V9M8.7 16V4M13.3 16v-5M18 16H2"/>'),
  table: svg('<rect x="3" y="3.5" width="14" height="13" rx="1.8"/><path d="M3 8h14M3 12.3h14M8 3.5v13"/>'),
  refresh: svg('<path d="M16 10a6 6 0 1 1-1.8-4.3"/><path d="M16 3.5v3.2h-3.2"/>'),
};

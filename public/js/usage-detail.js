import { t } from './i18n.js';
import { escapeHtml } from './markdown.js';

/**
 * The provider pages with more to say than a bar (owner, 2026-11-06): what
 * Google's AI Studio and OrcaRouter's console draw for a person signed in there,
 * and what Runcrate and CoArena answer about a key (1.36.0, Task 2b).
 *
 * Whose number each one is matters here, and is said. OrcaRouter answers for its
 * whole workspace, from its own records. Google has no API for any of this, so
 * Gemini's page is what Ephapse counted, beside the free tier's limits where they
 * are known and a link to where the project's exact ones are.
 *
 * @typedef {{ count: (n: number) => string, money: (n: number | null) => string, pct: (n: number) => string,
 *   when: (date: Date, options: any) => string, modelShort: (id: string) => string,
 *   keyLabel?: (index: number, provider: string) => string }} Helpers
 */

const AI_STUDIO_LIMITS = 'https://aistudio.google.com/rate-limit';
const AI_STUDIO_USAGE = 'https://aistudio.google.com/usage';

/**
 * A free-tier project's limits as AI Studio showed them on 2026-11-06: requests and
 * input tokens a minute, for the models this app calls. The aliases are what it asks
 * for. Only a guide, which is why the exact figures are one link away: a project on a
 * paid tier has others, and no API says which tier a key is on.
 */
const FREE_LIMITS = {
  'gemini-3.8-flash': { rpm: 5, tpm: 250_000 },
  'gemini-flash-latest': { rpm: 5, tpm: 250_000 },
  'gemini-2.5-flash': { rpm: 5, tpm: 250_000 },
  'gemini-embedding-001': { rpm: 100, tpm: 30_000 },
};
// The day those were read, said with them (Task 2c, Step 6). A figure Google stated itself, in a refusal to one of this
// account's keys, takes the place of its typed twin (`detail.stated`, usageReport.js), and says the day Google said it.
const FREE_LIMITS_READ = '2026-11-06';

/** A figure against its limit, where there is one. @param {Helpers} h */
const against = (used, limit, h) => (limit ? `${h.count(used)} / ${h.count(limit)}` : h.count(used));

/** How big a number is, in words a person reads at a glance: 16.1M — and a dash where there is none. */
const short = (n) => n == null ? '—' : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(Number(n) || 0);

/** A share of requests, where a fraction of a percent is the whole story. */
const rate = (n) => n == null ? '—' : `${(Math.max(0, Number(n) || 0) * 100).toFixed(1)}%`;

const statusName = (status) => {
  const key = `usage.status.${status}`;
  const said = t(key);
  return said === key ? t('usage.status.other') : said;
};

/**
 * Twenty-eight days of requests, each day's failures on top of its successes, with
 * how each failure was answered listed underneath: Google's "Total API Errors".
 *
 * @param {{ daily?: { day: string, calls: number }[], errors?: { day: string, status: number, calls: number }[] }} detail
 * @param {Helpers} h
 */
function requestsAndErrors(detail, h) {
  const days = new Map();
  const dayKey = (iso) => String(iso).slice(0, 10);
  const today = new Date();
  for (let back = 27; back >= 0; back -= 1) {
    const at = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - back));
    days.set(dayKey(at.toISOString()), { at, ok: 0, bad: 0 });
  }
  for (const row of detail.daily || []) if (days.has(dayKey(row.day))) days.get(dayKey(row.day)).ok += row.calls;
  const byStatus = new Map();
  for (const row of detail.errors || []) {
    if (days.has(dayKey(row.day))) days.get(dayKey(row.day)).bad += row.calls;
    byStatus.set(row.status, (byStatus.get(row.status) || 0) + row.calls);
  }
  const rows = [...days.values()];
  const ok = rows.reduce((n, d) => n + d.ok, 0);
  const bad = rows.reduce((n, d) => n + d.bad, 0);
  if (!ok && !bad) return `<p class="usage__muted">${escapeHtml(t('usage.detail.nothing'))}</p>`;
  const most = Math.max(1, ...rows.map((d) => d.ok + d.bad));
  const bars = rows
    .map((d) => {
      const name = h.when(d.at, { day: 'numeric', month: 'numeric', timeZone: 'UTC' });
      const line = t('usage.detail.dayLine', { day: name, ok: h.count(d.ok), bad: h.count(d.bad) });
      const part = (n, kind) => (n ? `<span class="${kind}" style="height:${Math.max(2, Math.round((n / most) * 100))}%"></span>` : '');
      return `<div class="usage__mday" title="${escapeHtml(line)}" aria-label="${escapeHtml(line)}" role="img">${part(d.bad, 'is-bad')}${part(d.ok, 'is-ok')}</div>`;
    })
    .join('');
  const first = h.when(rows[0].at, { day: 'numeric', month: 'numeric', timeZone: 'UTC' });
  const last = h.when(rows.at(-1).at, { day: 'numeric', month: 'numeric', timeZone: 'UTC' });
  const statuses = [...byStatus.entries()].sort((a, b) => b[1] - a[1]);
  return `<div class="usage__month">${bars}</div>
    <div class="usage__axis"><span>${escapeHtml(first)}</span><span>${escapeHtml(last)}</span></div>
    <p class="usage__key"><span><i></i>${escapeHtml(t('usage.detail.ok'))}</span><span><i class="is-bad"></i>${escapeHtml(t('usage.detail.failed'))}</span></p>
    <p>${escapeHtml(t('usage.detail.rate', { pct: h.pct(ok / (ok + bad)), n: h.count(ok + bad) }))}</p>
    ${statuses.length ? `<div class="usage__tablebox"><table class="usage__models"><thead><tr><th scope="col">${escapeHtml(t('usage.detail.failed'))}</th><th scope="col">${escapeHtml(t('usage.detail.calls'))}</th></tr></thead><tbody>${statuses.map(([status, calls]) => `<tr><td>${status ? `${status} ` : ''}${escapeHtml(statusName(status))}</td><td>${h.count(calls)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
}

/**
 * Gemini's page: limits by model, then requests and errors.
 *
 * @param {any} report @param {Helpers} h
 */
export function geminiDetail(report, h) {
  const detail = report.detail?.google;
  if (!detail) return '';
  const rows = [...(detail.models || [])].sort((a, b) => b.calls - a.calls);
  const stated = detail.stated && typeof detail.stated === 'object' ? detail.stated : {};
  // Google's own figure of one kind, with the day it said that one (review, item 3); only with a day that is one: a date that is
  // no date would stop the page drawing at all.
  const ownOf = (name, kind) => {
    const value = Number(stated[name]?.[kind]);
    const at = stated[name]?.[`${kind}At`];
    return value > 0 && Number.isFinite(Date.parse(at)) ? { value, at } : null;
  };
  const day = (iso) => h.when(new Date(iso), { day: 'numeric', month: 'short', year: 'numeric' });
  // Google's own figure where it stated one, the typed one otherwise; and which typed ones were shown, to say when they were read.
  let typed = false;
  const limitOf = (name, kind) => {
    const own = ownOf(name, kind);
    if (own) return own.value;
    if (FREE_LIMITS[name]?.[kind]) typed = true;
    return FREE_LIMITS[name]?.[kind];
  };
  const table = rows.length
    ? `<div class="usage__tablebox"><table class="usage__models"><thead><tr>${['model', 'calls'].map((k) => `<th scope="col">${escapeHtml(t(`usage.detail.${k}`))}</th>`).join('')}<th scope="col">RPM</th><th scope="col">TPM</th><th scope="col">${escapeHtml(t('usage.detail.input'))}</th><th scope="col">${escapeHtml(t('usage.detail.output'))}</th></tr></thead><tbody>${rows
        .map((row) => {
          const name = h.modelShort(row.model);
          return `<tr><td>${escapeHtml(name)}</td><td>${h.count(row.calls)}</td><td>${against(row.peakRpm, limitOf(name, 'rpm'), h)}</td><td>${against(row.peakTpm, limitOf(name, 'tpm'), h)}</td><td>${escapeHtml(short(row.input))}</td><td>${escapeHtml(short(row.output))}</td></tr>`;
        })
        .join('')}</tbody></table></div>`
    : `<p class="usage__muted">${escapeHtml(t('usage.detail.nothing'))}</p>`;
  const shownStated = rows
    .map((row) => h.modelShort(row.model))
    .filter((name, i, all) => all.indexOf(name) === i)
    .flatMap((name) => ['rpm', 'tpm'].map((kind) => ({ name, kind, own: ownOf(name, kind) })).filter((one) => one.own));
  const sources = [
    ...(typed ? [t('usage.gemini.limitsRead', { date: day(`${FREE_LIMITS_READ}T12:00:00Z`) })] : []),
    ...shownStated.map(({ name, kind, own }) => t('usage.gemini.limitsStated', { model: name, what: kind.toUpperCase(), date: day(own.at) })),
  ];
  return `<section><h4>${escapeHtml(t('usage.gemini.limitsTitle'))}</h4>
      <p class="usage__muted">${escapeHtml(t('usage.gemini.limitsHint'))}</p>
      ${table}
      ${sources.map((line) => `<p class="usage__muted" data-limits-source>${escapeHtml(line)}</p>`).join('')}
      <div class="usage__actions"><a class="btn btn--ghost btn--small" href="${AI_STUDIO_LIMITS}" target="_blank" rel="noopener">${escapeHtml(t('usage.gemini.openLimits'))} ↗</a><a class="btn btn--ghost btn--small" href="${AI_STUDIO_USAGE}" target="_blank" rel="noopener">${escapeHtml(t('usage.gemini.openUsage'))} ↗</a></div>
    </section>
    <section><h4>${escapeHtml(t('usage.detail.requestsTitle'))}</h4>${requestsAndErrors(detail, h)}<p class="usage__muted">${escapeHtml(t('usage.detail.counted'))}</p></section>`;
}

/**
 * OrcaRouter's page: the workspace as OrcaRouter reports it, then what was counted here.
 *
 * @param {any} report @param {Helpers} h
 */
export function orcaDetail(report, h) {
  const live = (report.live?.orcarouter || []).find((row) => row.ok);
  const metrics = (report.live?.orcarouter || []).find((row) => row.ok && row.metrics)?.metrics;
  const refused = (report.live?.orcarouter || []).some((row) => row.metricsRefused);
  const tile = (label, value) => `<div class="usage__tile"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
  const seconds = (ms) => (ms == null ? '—' : `${(ms / 1000).toFixed(1)}s`);
  const money = live
    ? [
        live.balance != null ? tile(t('usage.orca.wallet'), h.money(live.balance)) : '',
        live.spendable != null ? tile(t('usage.orca.spendable'), h.money(live.spendable)) : '',
        live.spent != null ? tile(t('usage.orca.spent'), h.money(live.spent)) : '',
      ].join('')
    : '';
  const stats = metrics
    ? [
        metrics.spend != null ? tile(t('usage.orca.spend'), h.money(metrics.spend)) : '',
        metrics.tokens != null ? tile(t('usage.orca.tokens'), short(metrics.tokens)) : '',
        metrics.requests != null ? tile(t('usage.orca.requests'), h.count(metrics.requests)) : '',
        metrics.avgLatencyMs != null ? tile(t('usage.orca.latency'), seconds(metrics.avgLatencyMs)) : '',
        metrics.p99Ms != null ? tile(t('usage.orca.p99'), seconds(metrics.p99Ms)) : '',
        metrics.errorRate != null ? tile(t('usage.orca.errors'), rate(metrics.errorRate)) : '',
      ].join('')
    : '';
  const models = metrics?.models?.length
    ? `<div class="usage__tablebox"><table class="usage__models"><thead><tr><th scope="col">${escapeHtml(t('usage.detail.model'))}</th><th scope="col">${escapeHtml(t('usage.detail.calls'))}</th><th scope="col">${escapeHtml(t('usage.orca.tokens'))}</th><th scope="col">${escapeHtml(t('usage.orca.spend'))}</th><th scope="col">${escapeHtml(t('usage.orca.p50'))}</th><th scope="col">${escapeHtml(t('usage.orca.p95'))}</th><th scope="col">${escapeHtml(t('usage.orca.errors'))}</th></tr></thead><tbody>${metrics.models
        .map((row) => `<tr><td>${escapeHtml(h.modelShort(row.model))}</td><td>${row.requests == null ? '—' : h.count(row.requests)}</td><td>${escapeHtml(short(row.tokens))}</td><td>${h.money(row.spend ?? null)}</td><td>${seconds(row.p50)}</td><td>${seconds(row.p95)}</td><td>${rate(row.errorRate)}</td></tr>`)
        .join('')}</tbody></table></div>`
    : '';
  const counted = report.detail?.orcarouter;
  return `<section><h4>${escapeHtml(t('usage.orca.title'))}</h4>
      ${money || stats ? `<div class="usage__tiles">${money}${stats}</div>` : ''}
      ${models}
      ${refused ? `<p class="usage__note">${escapeHtml(t('usage.orca.refused'))}</p>` : ''}
    </section>
    ${counted ? `<section><h4>${escapeHtml(t('usage.detail.requestsTitle'))}</h4>${requestsAndErrors(counted, h)}<p class="usage__muted">${escapeHtml(t('usage.detail.counted'))}</p></section>` : ''}`;
}

const tileOf = (label, value) => `<div class="usage__tile"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
const someTiles = (list) => (list.some(Boolean) ? `<div class="usage__tiles">${list.filter(Boolean).join('')}</div>` : '');
const stated = (value) => value != null;

/** One section a key, its heading the key's place where there are several. @param {any} report @param {Helpers} h */
function perKey(report, provider, title, draw, h) {
  const rows = (report.live?.[provider] || []).filter((row) => row.ok);
  const all = report.live?.[provider] || [];
  return rows
    .map((row) => `<section><h4>${escapeHtml(title)}</h4>${all.length > 1 && h.keyLabel ? `<p class="usage__strong">${escapeHtml(h.keyLabel(row.index, provider))}</p>` : ''}${draw(row)}</section>`)
    .join('');
}

/** Four weeks of this account's requests to a provider, as counted here. @param {any} counted @param {Helpers} h */
const requestsCounted = (counted, h) =>
  counted ? `<section><h4>${escapeHtml(t('usage.detail.requestsTitle'))}</h4>${requestsAndErrors(counted, h)}<p class="usage__muted">${escapeHtml(t('usage.detail.counted'))}</p></section>` : '';

/**
 * Runcrate's page: what its key and its whole workspace have spent and hold, as Runcrate reports
 * them — its free allowance it reports nowhere, and the note above the bars says so.
 *
 * @param {any} report @param {Helpers} h
 */
export function runcrateDetail(report, h) {
  const keys = perKey(
    report,
    'runcrate',
    t('usage.runcrate.title'),
    (live) => {
      const work = live.workspace || {};
      const key = [
        stated(live.used) ? tileOf(t('usage.runcrate.used'), h.money(live.used)) : '',
        stated(live.left) ? tileOf(t('usage.runcrate.left'), h.money(live.left)) : '',
        stated(live.perMinute) ? tileOf(t('usage.runcrate.perMinute'), h.count(live.perMinute)) : '',
      ];
      const whole = [
        stated(work.balance ?? live.balance) ? tileOf(t('usage.runcrate.balance'), h.money(work.balance ?? live.balance)) : '',
        stated(work.spent) ? tileOf(t('usage.runcrate.spent'), h.money(work.spent)) : '',
        stated(work.requests) ? tileOf(t('usage.runcrate.requests'), h.count(work.requests)) : '',
        stated(work.tokens) ? tileOf(t('usage.runcrate.tokens'), short(work.tokens)) : '',
        work.perHour > 0 ? tileOf(t('usage.runcrate.perHour'), h.money(work.perHour)) : '',
        stated(work.runwayHours) ? tileOf(t('usage.runcrate.runway'), t('usage.runcrate.hours', { n: h.count(Math.round(work.runwayHours)) })) : '',
      ];
      return `${someTiles(key)}${whole.some(Boolean) ? `<p class="usage__muted">${escapeHtml(t('usage.runcrate.workspace'))}</p>${someTiles(whole)}` : ''}`;
    },
    h,
  );
  return `${keys}${requestsCounted(report.detail?.runcrate, h)}`;
}

/**
 * CoArena's page: today out of the free day, as CoArena reports it — what was spent and refused,
 * how fast and how many at once, when the day turns in this person's time, when the key runs out,
 * and the models it has off.
 *
 * @param {any} report @param {Helpers} h
 */
export function coarenaDetail(report, h) {
  const keys = perKey(
    report,
    'coarena',
    t('usage.coarena.title'),
    (live) => {
      const at = (ms, options) => h.when(new Date(ms), options);
      const tiles = [
        stated(live.usedUsd) ? tileOf(t('usage.coarena.spent'), live.usdPerDay > 0 ? t('usage.ofLimit', { used: h.money(live.usedUsd), limit: h.money(live.usdPerDay) }) : h.money(live.usedUsd)) : '',
        live.heldUsd > 0 ? tileOf(t('usage.coarena.held'), h.money(live.heldUsd)) : '',
        stated(live.requestsToday) ? tileOf(t('usage.coarena.requests'), live.requestsPerDay > 0 ? t('usage.ofLimit', { used: h.count(live.requestsToday), limit: h.count(live.requestsPerDay) }) : h.count(live.requestsToday)) : '',
        stated(live.perMinute) ? tileOf(t('usage.coarena.perMinute'), h.count(live.perMinute)) : '',
        stated(live.concurrent) ? tileOf(t('usage.coarena.atOnce'), h.count(live.concurrent)) : '',
        live.resetsAt ? tileOf(t('usage.coarena.resets'), at(live.resetsAt, { weekday: 'short', hour: 'numeric', minute: '2-digit' })) : '',
        live.expiresAt ? tileOf(t('usage.coarena.expires'), at(live.expiresAt, { day: 'numeric', month: 'short', year: 'numeric' })) : '',
      ];
      const refused = live.refused || {};
      const kinds = ['rate', 'concurrency', 'quota', 'shared'].filter((kind) => stated(refused[kind]));
      const any = kinds.some((kind) => refused[kind] > 0);
      // "Nothing was refused" is said only when every kind was stated, and as none.
      const said = any
        ? t('usage.coarena.refused', { list: kinds.filter((kind) => refused[kind] > 0).map((kind) => `${t(`usage.coarena.refused.${kind}`)}: ${h.count(refused[kind])}`).join(' · ') })
        : kinds.length === 4
          ? t('usage.coarena.refusedNone')
          : '';
      const off = live.modelsOff;
      const past = live.expiresAt && live.expiresAt <= Date.now();
      return `${someTiles(tiles)}${past ? `<p class="usage__note">${escapeHtml(t('usage.coarena.expired'))}</p>` : ''}${said ? `<p class="usage__muted">${escapeHtml(said)}</p>` : ''}${off ? `<p class="usage__muted">${escapeHtml(off.length ? t('usage.coarena.off', { list: off.join(', ') }) : t('usage.coarena.offNone'))}</p>` : ''}`;
    },
    h,
  );
  return `${keys}${requestsCounted(report.detail?.coarena, h)}`;
}

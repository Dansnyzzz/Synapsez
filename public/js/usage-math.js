/**
 * The arithmetic behind Settings → Usage (owner, 2026-10-31), kept apart from
 * the drawing so the suites can check it without a browser.
 *
 * The server hands over calls per UTC hour per model (server/usageReport.js);
 * everything here turns them into the person's own week, in their own zone:
 * which day is "today", which hour was the busiest, how this week compares with
 * the last. A week starts on Monday in Vietnamese and on Sunday in English, the
 * way each is printed on a calendar there.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Local midnight of the day `date` falls on. */
export function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** The first day of the week `now` is in: Monday (0 = Sunday … 6 = Saturday by `firstDay`). */
export function startOfWeek(now, firstDay = 1) {
  const d = startOfDay(now);
  const back = (d.getDay() - firstDay + 7) % 7;
  d.setDate(d.getDate() - back);
  return d;
}

/** The seven local days of this week, its first day first. */
export function weekDays(now, firstDay = 1) {
  const start = startOfWeek(now, firstDay);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return d;
  });
}

/** Only the rows of one provider — or all of them for the overview. */
export const rowsFor = (rows, provider) => (provider && provider !== 'all' ? rows.filter((r) => r.provider === provider) : rows);

/** Which of the given days (local midnights) an instant falls on, or -1. */
function dayIndex(days, at) {
  const t = new Date(at).getTime();
  for (let i = 0; i < days.length; i += 1) {
    const from = days[i].getTime();
    const next = new Date(days[i]);
    next.setDate(next.getDate() + 1);
    if (t >= from && t < next.getTime()) return i;
  }
  return -1;
}

/** Requests on each of the days. */
export function callsByDay(rows, days) {
  const out = days.map(() => 0);
  for (const row of rows) {
    const i = dayIndex(days, row.at);
    if (i >= 0) out[i] += row.calls;
  }
  return out;
}

/** Requests in each local hour of each day: `grid[day][hour]`. */
export function heatmap(rows, days) {
  const grid = days.map(() => Array.from({ length: 24 }, () => 0));
  for (const row of rows) {
    const i = dayIndex(days, row.at);
    if (i >= 0) grid[i][new Date(row.at).getHours()] += row.calls;
  }
  return grid;
}

/**
 * What each hour's requests were made of: `grid[day][hour]` is the provider —
 * or the model, by `key` — and its requests, largest first. For the line under
 * a cell when it is pointed at, after Claude's ("230 Claude Code").
 *
 * @returns {{ name: string, calls: number }[][][]}
 */
export function heatmapBy(rows, days, key) {
  const grid = days.map(() => Array.from({ length: 24 }, () => new Map()));
  for (const row of rows) {
    const i = dayIndex(days, row.at);
    if (i < 0) continue;
    const cell = grid[i][new Date(row.at).getHours()];
    cell.set(row[key], (cell.get(row[key]) || 0) + row.calls);
  }
  return grid.map((hours) => hours.map((cell) => [...cell.entries()].map(([name, calls]) => ({ name, calls })).sort((a, b) => b.calls - a.calls)));
}

/** Each key's share of the requests on the given days, largest first. */
export function shareBy(rows, days, key) {
  const totals = new Map();
  let all = 0;
  for (const row of rows) {
    if (dayIndex(days, row.at) < 0) continue;
    totals.set(row[key], (totals.get(row[key]) || 0) + row.calls);
    all += row.calls;
  }
  return [...totals.entries()]
    .map(([name, calls]) => ({ name, calls, share: all ? calls / all : 0 }))
    .sort((a, b) => b.calls - a.calls);
}

/**
 * Requests so far this week, hour by hour from its first hour, beside the
 * same hours of last week — the pace line and the line it is measured against.
 * `now` cuts this week where it is; last week runs its whole length.
 *
 * @returns {{ thisWeek: number[], lastWeek: number[], hoursIn: number, change: number | null }}
 */
export function pace(rows, now, firstDay = 1) {
  const start = startOfWeek(now, firstDay).getTime();
  const before = start - 7 * DAY;
  const thisWeek = Array.from({ length: 168 }, () => 0);
  const lastWeek = Array.from({ length: 168 }, () => 0);
  for (const row of rows) {
    const t = new Date(row.at).getTime();
    if (t >= start && t < start + 7 * DAY) thisWeek[Math.floor((t - start) / HOUR)] += row.calls;
    else if (t >= before && t < start) lastWeek[Math.floor((t - before) / HOUR)] += row.calls;
  }
  const cumulative = (list) => list.reduce((acc, n) => [...acc, (acc.at(-1) || 0) + n], []);
  const hoursIn = Math.min(168, Math.max(1, Math.floor((new Date(now).getTime() - start) / HOUR) + 1));
  const a = cumulative(thisWeek).slice(0, hoursIn);
  const b = cumulative(lastWeek);
  const then = b[hoursIn - 1] || 0;
  return { thisWeek: a, lastWeek: b, hoursIn, change: then > 0 ? (a.at(-1) - then) / then : null };
}

/** The busiest hour of the given grid, and the part of the day it is in. */
export function busiest(grid) {
  let best = { day: -1, hour: -1, calls: 0 };
  grid.forEach((hours, day) => hours.forEach((calls, hour) => {
    if (calls > best.calls) best = { day, hour, calls };
  }));
  if (best.day < 0) return null;
  const part = best.hour < 5 ? 'night' : best.hour < 12 ? 'morning' : best.hour < 18 ? 'afternoon' : best.hour < 22 ? 'evening' : 'night';
  return { ...best, part };
}

/** The weekday (0 = Sunday) with the most requests across every row given. */
export function usualDay(rows) {
  const byWeekday = Array.from({ length: 7 }, () => 0);
  for (const row of rows) byWeekday[new Date(row.at).getDay()] += row.calls;
  const most = Math.max(...byWeekday);
  return most > 0 ? byWeekday.indexOf(most) : null;
}

/**
 * The first instant of next month, UTC — when the deployment's monthly ceiling
 * resets. The server sums the month with `date_trunc('month', NOW())` in the
 * database's zone, which is UTC; local midnight would be hours off east of it.
 */
export function nextMonth(now) {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
}

/**
 * The period a limit that resets every day, week or month is in — OpenRouter's
 * `limit_reset`: midnight UTC, weeks from Monday. Null for one that never resets.
 *
 * @returns {{ from: Date, to: Date } | null}
 */
export function periodOf(interval, now) {
  const d = new Date(now);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.getUTCDate();
  if (interval === 'daily') return { from: new Date(Date.UTC(y, m, day)), to: new Date(Date.UTC(y, m, day + 1)) };
  if (interval === 'weekly') {
    const back = (d.getUTCDay() + 6) % 7;
    return { from: new Date(Date.UTC(y, m, day - back)), to: new Date(Date.UTC(y, m, day - back + 7)) };
  }
  if (interval === 'monthly') return { from: new Date(Date.UTC(y, m, 1)), to: new Date(Date.UTC(y, m + 1, 1)) };
  return null;
}

// How much of a limit is used: as stated, or what is left says. Null when neither was — and then there is no bar: a
// figure nobody stated is not a zero.
const usedOf = (used, limit, left) => used ?? (left == null || limit == null ? null : Math.max(0, limit - left));

/**
 * Every limit the report knows for a scope (a provider, or 'all'), as plain
 * figures: what it is, how much of it is used, and the period it counts —
 * `from` and `to` (its reset), either null when the provider does not say.
 *
 *   - `free`: an own OpenRouter key's free-model requests today, as OpenRouter
 *     reports them; or OrcaRouter's, as Ephapse counted them (`counted`), one
 *     for the workspace and not per key — OrcaRouter counts by workspace, and a
 *     free id with a ladder of its own has a `bucket` of its own.
 *     Gemini's the same (`counted`), once a refusal has said what its ceiling is.
 *   - `cap`: an own OpenRouter key's spending limit or budget, in dollars; or what an
 *     OrcaRouter key has spent beside what it may still spend.
 *   - `day`: a free day's dollars, as the provider reports them (CoArena's $1 at list prices).
 *   - `shared`: the deployment's monthly token allowance, which applies while
 *     the account rides one of its shared keys (server/usage.js checkQuota).
 *   - `deploy`: the free requests counted on a deployment key this account rides, everyone's
 *     together, against the ceiling kept here (`counted`). `quiet`: drawn, and never warned about,
 *     because it is not this account's to have used.
 *
 * `unsaid`: the provider does not say when it resets, or whether it does. `never`: it says it does not.
 * `ours`: the date is this app's, from what it knows of the provider, and the provider gave none
 * with the figure; it is never said in the provider's name (review N-4). A date nobody gave and
 * this app does not know is not made up.
 *
 * @returns {{ id: string, kind: 'free' | 'cap' | 'day' | 'shared' | 'deploy', provider?: string, index?: number, bucket?: string, per?: string, counted?: boolean, quiet?: boolean, unsaid?: boolean, never?: boolean, ours?: boolean, spentUntil?: string | null, spentStated?: boolean, used: number, limit: number, unit: 'requests' | 'usd' | 'tokens', interval?: string | null, from: Date | null, to: Date | null }[]}
 */
export function knownLimits(report, scope = 'all', now = new Date()) {
  const out = [];
  if (!report) return out;
  const openrouter = scope === 'all' || scope === 'openrouter';
  for (const live of openrouter ? report.live?.openrouter || [] : []) {
    if (!live.ok) continue;
    const freeUsed = live.freeToday ? usedOf(live.freeToday.used, live.freeToday.limit, live.freeToday.remaining) : null;
    // The next midnight UTC — when OpenRouter counts free requests from zero again (its docs). It gives no date with the figure.
    if (live.freeToday?.limit > 0 && freeUsed != null) {
      out.push({ id: `free:${live.index}`, kind: 'free', provider: 'openrouter', index: live.index, used: freeUsed, limit: live.freeToday.limit, unit: 'requests', ours: true, ...periodOf('daily', now) });
    }
    const budget = live.budget?.limit > 0 ? live.budget : null;
    const amount = live.limit?.amount > 0 ? live.limit : null;
    const capUsed = budget ? usedOf(budget.spent, budget.limit, budget.remaining) : amount ? usedOf(null, amount.amount, amount.remaining) : null;
    if ((budget || amount) && capUsed != null) {
      const interval = budget ? budget.interval : amount.reset;
      const period = periodOf(interval, now);
      out.push({
        id: `cap:${live.index}`,
        kind: 'cap',
        provider: 'openrouter',
        index: live.index,
        used: capUsed,
        limit: budget ? budget.limit : amount.amount,
        unit: 'usd',
        interval: interval || null,
        never: !!(budget ? budget.never : amount.never),
        from: period?.from || null,
        to: budget?.resetsAt ? new Date(budget.resetsAt) : period?.to || null,
      });
    }
  }
  const orcaFree = scope === 'all' || scope === 'orcarouter' ? report.free?.orcarouter : null;
  if (orcaFree?.limit > 0) {
    out.push({ id: 'free:orcarouter', kind: 'free', provider: 'orcarouter', counted: true, used: orcaFree.used || 0, limit: orcaFree.limit, unit: 'requests', ...periodOf('daily', now) });
  }
  for (const model of orcaFree?.models || []) {
    if (model.limit > 0) out.push({ id: `free:${model.id}`, kind: 'free', provider: 'orcarouter', bucket: model.id, counted: true, used: model.used || 0, limit: model.limit, unit: 'requests', ...periodOf('daily', now) });
  }
  for (const live of scope === 'all' || scope === 'orcarouter' ? report.live?.orcarouter || [] : []) {
    if (!live.ok || live.spent == null || live.spendable == null || !(live.spent + live.spendable > 0)) continue;
    out.push({ id: `cap:orcarouter:${live.index}`, kind: 'cap', provider: 'orcarouter', index: live.index, used: live.spent, limit: live.spent + live.spendable, unit: 'usd', interval: null, unsaid: true, from: null, to: null });
  }
  const geminiFree = scope === 'all' || scope === 'google' ? report.free?.google : null;
  if (geminiFree?.limit > 0) {
    out.push({ id: 'free:google', kind: 'free', provider: 'google', counted: true, used: geminiFree.used || 0, limit: geminiFree.limit, unit: 'requests', from: new Date(geminiFree.from), to: new Date(geminiFree.to) });
  }
  // Every other provider in the table, by what its own figures say (server/usageReport.js): a day's
  // dollars out of what a free day allows, or a key's own spending limit. Nothing here names one.
  for (const [provider, rows] of Object.entries(report.live || {})) {
    if (provider === 'openrouter' || provider === 'orcarouter' || (scope !== 'all' && scope !== provider)) continue;
    for (const live of rows || []) {
      if (!live.ok) continue;
      if (live.usdPerDay > 0 && live.usedUsd != null) {
        const to = live.resetsAt ? new Date(live.resetsAt) : null;
        out.push({ id: `day:${provider}:${live.index}`, kind: 'day', provider, index: live.index, used: live.usedUsd, limit: live.usdPerDay, unit: 'usd', unsaid: !to, from: to && new Date(to.getTime() - DAY), to });
      }
      const keyUsed = usedOf(live.left != null ? Math.max(0, live.limit - live.left) : live.used, live.limit, live.left);
      if (live.limit > 0 && keyUsed != null) {
        out.push({ id: `cap:${provider}:${live.index}`, kind: 'cap', provider, index: live.index, used: keyUsed, limit: live.limit, unit: 'usd', interval: null, unsaid: true, from: null, to: null });
      }
    }
  }
  const LENGTH = { minute: 60_000, hour: HOUR, day: DAY, week: 7 * DAY };
  for (const [provider, rows] of Object.entries(report.deployment || {})) {
    if (scope !== 'all' && scope !== provider) continue;
    for (const row of rows || []) {
      // A minute's count is the provider's page's to show: by the Overview's next look it is another minute.
      if (!(row.limit > 0) || row.used == null || (scope === 'all' && row.per === 'minute')) continue;
      const to = new Date(row.resets);
      out.push({ id: `deploy:${row.service}`, kind: 'deploy', provider, per: row.per, counted: true, quiet: true, spentUntil: row.spentUntil || null, spentStated: !!row.spentStated, used: row.used, limit: row.limit, unit: 'requests', from: LENGTH[row.per] ? new Date(to.getTime() - LENGTH[row.per]) : null, to });
    }
  }
  // A date that is none is no reset anybody stated: the bar is drawn without one.
  for (const limit of out) {
    if (limit.to && !Number.isFinite(limit.to.getTime())) Object.assign(limit, { from: null, to: null, unsaid: true });
  }
  const shared = report.sharedKey || {};
  const onShared = scope === 'all' ? Object.values(shared).some(Boolean) : !!shared[scope];
  if (onShared && report.sharedLimit > 0) {
    const d = new Date(now);
    out.push({ id: 'shared', kind: 'shared', used: report.month?.tokens || 0, limit: report.sharedLimit, unit: 'tokens', from: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)), to: nextMonth(now) });
  }
  return out;
}

/**
 * The Overview's limits: all the free requests as one, all the spending limits as
 * one, whichever provider and key each is on (owner, 2026-11-06). Each provider and
 * key has its own on its own page.
 *
 * Each total keeps the providers it is made of (`providers`) and which of them were counted here
 * rather than reported (`countedOf`), so the page names them. A reset is the total's only when
 * every one of them has the same one, and so is "does not reset" (`never`): the page says it in
 * all their names (review N-2).
 *
 * What a key has used past its limit is not counted: 51 of 50 on one key and 2 of
 * 50 on the next is 52 of 100, because what is left of the total is 48. A free id on
 * a ladder of its own stays apart: a few thousand requests on one model would make
 * the total say nothing about all the others.
 */
export function overviewLimits(report, now = new Date()) {
  const groups = new Map();
  for (const limit of knownLimits(report, 'all', now)) {
    // A day's dollars and the shared key's counts are each their own: neither adds up with a request or a spending limit.
    if (limit.kind === 'shared' || limit.kind === 'day' || limit.kind === 'deploy' || limit.bucket) {
      groups.set(limit.id, limit);
      continue;
    }
    const id = `total:${limit.kind}`;
    const used = Math.min(limit.used, limit.limit);
    const total = groups.get(id);
    if (!total) {
      const { index: _index, provider, counted, ...rest } = limit;
      groups.set(id, { ...rest, id, used, never: !!limit.never, ours: !!limit.ours, providers: [provider], countedOf: counted ? [provider] : [] });
      continue;
    }
    if (!total.providers.includes(limit.provider)) total.providers.push(limit.provider);
    if (limit.counted && !total.countedOf.includes(limit.provider)) total.countedOf.push(limit.provider);
    total.never = total.never && !!limit.never;
    total.ours = total.ours || !!limit.ours;
    total.used += used;
    total.limit += limit.limit;
    if (total.to?.getTime() !== limit.to?.getTime()) total.to = null;
    if (!total.to || total.from?.getTime() !== limit.from?.getTime()) total.from = null;
    if (total.interval !== limit.interval) total.interval = null;
  }
  return [...groups.values()];
}

/**
 * The limits a warning goes by, on each page (owner, 2026-11-04): on the Overview,
 * the total; on a provider's page, the key being used now (the server says which:
 * `report.inUse`). A first key out of requests with the system already on the second
 * is no reason to say anything. The line above the composer asks as the provider of
 * the model in use (owner, 2026-11-06): the total can be nowhere near its end with
 * the next message about to be refused.
 *
 * @param {any} report
 * @param {string} [scope]  a provider, or 'all'
 */
export function decisiveLimits(report, scope = 'all', now = new Date()) {
  if (scope === 'all') return overviewLimits(report, now).filter((limit) => !limit.quiet);
  const limits = knownLimits(report, scope, now).filter((limit) => !limit.quiet);
  const inUse = report?.inUse?.[scope];
  return inUse == null ? limits : limits.filter((limit) => limit.index == null || limit.index === inUse);
}

/** The limit with the largest share used, or null. */
export function tightest(limits) {
  let worst = null;
  for (const l of limits) if (l.limit > 0 && (!worst || l.used / l.limit > worst.used / worst.limit)) worst = l;
  return worst;
}

/**
 * Where a limit is heading at the pace of its period so far: if that pace
 * reaches the limit before the period resets, about when. Nothing is said
 * for the first half hour of a period, or with nothing used — too little to
 * call a pace.
 *
 * @returns {{ runsOut: Date } | { runsOut: null } | null}  null when it cannot be told
 */
export function project(limit, now = new Date()) {
  if (!limit?.from || !limit?.to || !(limit.limit > 0)) return null;
  const t = new Date(now).getTime();
  const elapsed = t - limit.from.getTime();
  const left = limit.to.getTime() - t;
  if (elapsed < 30 * 60_000 || left <= 0 || !(limit.used > 0)) return null;
  if (limit.used >= limit.limit) return { runsOut: new Date(t) };
  const rate = limit.used / elapsed;
  const at = t + (limit.limit - limit.used) / rate;
  return { runsOut: at < limit.to.getTime() ? new Date(at) : null };
}

/**
 * Whether to warn above the composer, after Claude's banner: from 80% of the
 * tightest limit, again at 90%, and at the limit. The level is part of what
 * dismissing remembers, so closing it at 80% does not hide it at 90%.
 *
 * @returns {{ limit: any, share: number, level: '80' | '90' | 'out' } | null}
 */
export function alertFor(limits) {
  const worst = tightest(limits);
  if (!worst) return null;
  const share = worst.used / worst.limit;
  if (share < 0.8) return null;
  return { limit: worst, share, level: share >= 1 ? 'out' : share >= 0.9 ? '90' : '80' };
}

/**
 * The line at the top: how the tightest limit stands. `limits` are
 * `{ used, limit }` pairs the page knows of; none known is said as such.
 *
 * @returns {'unknown' | 'ok' | 'close' | 'out'}
 */
export function standing(limits) {
  const known = limits.filter((l) => l && l.limit > 0);
  if (!known.length) return 'unknown';
  const worst = Math.max(...known.map((l) => l.used / l.limit));
  return worst >= 1 ? 'out' : worst >= 0.8 ? 'close' : 'ok';
}

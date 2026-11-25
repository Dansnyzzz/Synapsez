import { t, currentLanguage } from './i18n.js';
import { readCron } from './schedule-grammar.js';

/**
 * The small formatters more than one screen needs.
 *
 * Each of these existed in several files at once — `humanSize` in five,
 * `readAsBase64` and `counted` in two apiece — and the copies had begun to
 * drift, which is the cost that makes duplication worth removing rather than
 * the duplication itself.
 */

/** A moment on the person's own clock and calendar: "7:00 Th 3, 3 thg 11" / "Tue, Nov 3, 7:00 AM". */
export const localMoment = (date) =>
  new Intl.DateTimeFormat(currentLanguage() === 'vi' ? 'vi-VN' : 'en-US', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);

/**
 * Every instant the server wrote into a message (ISO, UTC), on the person's own
 * clock (UX-023). The server's clock face is UTC on Vercel: "rate limited until
 * 12:00:00 AM" sat beside "resets at 7:00" for the same moment.
 *
 * @param {string} text
 */
export const localTimes = (text) =>
  String(text ?? '').replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z\b/g, (iso) => {
    const at = new Date(iso);
    return Number.isNaN(at.getTime()) ? iso : localMoment(at);
  });

/**
 * Who answered a reply, as lines for its model line (1.36.0, Task 2c): the model a router chose or an alias stands for, or that
 * another than the one asked for answered (`switched`); who served it, where a host is named; and the attempts it took. The
 * names are a provider's words: drawn as text, never as markup. A reply kept before 1.36.0 has the router's choice alone.
 *
 * @param {{ provider?: string, answeredBy?: any } | null | undefined} route
 * @returns {{ lines: string[], switched: boolean }}
 */
export function answeredLines(route) {
  const by = typeof route?.answeredBy === 'string' ? { model: route.answeredBy, how: 'router' } : route?.answeredBy;
  if (!by || typeof by !== 'object') return { lines: [], switched: false };
  const lines = [];
  const name = t(`cloak.provider.${route.provider}`);
  if (by.model && by.how === 'router') lines.push(t('route.answeredBy', { model: by.model }));
  else if (by.model && by.how === 'alias') lines.push(t('route.answeredAs', { model: by.model }));
  else if (by.model && by.how === 'build') lines.push(t('route.answered', { model: by.model }));
  else if (by.model && by.how === 'other') lines.push(t('route.answeredOther', { model: by.model, provider: name.startsWith('cloak.') ? route.provider : name }));
  if (by.host) lines.push(t('route.servedBy', { host: by.host }));
  if (by.attempt > 1) lines.push(t('route.attempts', { n: String(by.attempt) }));
  return { lines, switched: by.how === 'other' && !!by.model };
}

// What a turn cost, in words (1.36.0, Task 2c): free where every call of it was stated or priced at nothing, "~" for this
// app's own arithmetic, "≥" where nobody priced part of it, and nothing at all where nobody said.
export function turnCost({ cost = 0, priced = false, estimated = false, free = false, atLeast = false }) {
  if (free) return t('usage.turnFree');
  if (!priced) return '';
  const figure = cost > 0 && cost < 0.00005 ? '<$0.0001' : `$${cost.toFixed(4)}`;
  return `${atLeast ? '≥ ' : estimated ? '~' : ''}${figure}`;
}

/**
 * Bytes as something a person reads.
 *
 * This is `workspace.js`'s version, which was the outlier and the better one.
 * The four identical copies elsewhere returned `Math.max(1, …)` KB for
 * everything below a megabyte, so a 40-byte file read as "1 KB", and they
 * returned "NaN KB" for a null size rather than nothing at all.
 *
 * So unifying them does change what is shown in those four places: small files
 * now say "512 B" instead of "1 KB", and a missing size shows nothing instead
 * of NaN. Both are the answer the old code was trying to give.
 */
export const humanSize = (bytes) =>
  bytes == null
    ? ''
    : bytes >= 1024 * 1024
      ? `${oneDecimal(bytes / 1024 / 1024)} MB`
      : bytes >= 1024
        ? `${Math.round(bytes / 1024)} KB`
        : `${bytes} B`;

/** One decimal in the page's language: "1.2" in English, "1,2" in Vietnamese (UI-009). */
export const oneDecimal = (x) =>
  x.toLocaleString(currentLanguage(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** How long a step took: "30ms", "1.2s" in English; "30 ms", "1,2 giây" in Vietnamese. */
export const tookText = (n) => (n < 1000 ? t('time.millis', { n }) : t('time.secs', { n: oneDecimal(n / 1000) }));

/**
 * How long a run has been at it, the way Claude Code counts: "12s", "1m 12s".
 * The whole run, not the step in its title — Claude's clock runs on from one
 * step's title to the next ("Reading the table 1m 1s", then "Checking the
 * options 1m 12s"), and so does this one, through the thinking between them.
 * Each unit is the translation's own ("1 phút 12 giây"); empty under a second.
 */
export function clockText(elapsed) {
  const s = Math.floor(elapsed / 1000);
  if (s < 1) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return t('time.hourMin', { h, m });
  return m ? t('time.minSec', { m, s: s % 60 }) : t('time.secs', { n: s });
}

/**
 * A count and its noun, as one translated phrase.
 *
 * Not `${n} ${one}${n === 1 ? '' : 's'}`: that bakes an English pluralisation
 * rule into the formatter, and Vietnamese does not inflect the noun at all. The
 * translation owns the whole phrase and this only chooses which of the two to
 * ask for.
 */
export const counted = (n, key) => (n === 1 ? t(`${key}One`) : t(key)).replace('{n}', String(n));

/**
 * A task's recurrence, in words.
 *
 * The `cron` column holds what the scheduler reads — `hourly :30`, `weekdays
 * 09:00`, `mon 16:00` — which is exactly the vocabulary a person should never
 * be shown. Null is not "unknown": it is a task that only ever runs when the
 * button is pressed, and saying so is the whole point of the manual option.
 *
 * Here rather than on the project page it was written for, because the
 * transcript's schedule card needs the same words — and the transcript
 * importing the project page would pull a whole screen in for one function.
 */
export function repeatsAs(task) {
  const cron = String(task?.cron || '').trim();
  if (!cron) return task?.next_run_at || task?.nextRunAt ? t('sched.once') : t('freq.manualOnly');
  const s = readCron(cron);
  const list = (items) => items.join(', ');
  const dayName = (d) => t(`day.${d}`);
  const two = (n) => String(n).padStart(2, '0');
  if (s.kind === 'minutes') return t('freq.everyNMinutes', { n: String(s.every) });
  if (s.kind === 'hours') {
    if (s.every === 1) return t('freq.everyHourAt').replace('{m}', two(s.minute));
    return s.anchor ? t('freq.everyNHours', { n: String(s.every) }) : t('freq.everyNHoursAt', { n: String(s.every), m: two(s.minute) });
  }
  if (s.kind === 'days') return t('freq.everyNDaysAt', { n: String(s.every), time: s.time });
  if (s.kind === 'monthly') {
    const days = s.monthDays.map((d) => (d === 'last' ? t('freq.lastDay') : String(d)));
    return t('freq.everyMonthOn').replace('{day}', list(days)).replace('{time}', list(s.times));
  }
  if (s.kind === 'weekly') {
    const time = list(s.times);
    if (s.days.length === 7) return t('freq.everyDayAt').replace('{time}', time);
    if (s.days.join() === 'mon,tue,wed,thu,fri') return t('freq.everyWeekdayAt').replace('{time}', time);
    if (s.days.length === 1) return t('freq.everyWeekOn').replace('{day}', dayName(s.days[0])).replace('{time}', time);
    return t('freq.onDaysAt', { days: list(s.days.map(dayName)), time });
  }
  return t('freq.manualOnly');
}

/**
 * A stored schedule taken apart into the fields the side panel edits.
 *
 * The inverse of `scheduleFrom` on the server, through the same grammar
 * (schedule-grammar.js), so whatever the panel shows is what it would save.
 * `frequency` is what the menu shows: a weekly schedule on all seven days is
 * "daily", on Monday to Friday "weekdays", an interval of one hour "hourly".
 *
 * @returns {{ frequency: string, every: number, minute: number, time: string, times: string[],
 *   days: string[], monthDays: Array<number|'last'>, start: string|null, anchored: boolean }}
 */
export function cronParts(cron) {
  const s = readCron(cron);
  const base = { frequency: 'manual', every: 1, minute: 0, time: '09:00', times: ['09:00'], days: ['mon'], monthDays: [1], start: null, anchored: false };
  if (s.kind === 'minutes') return { ...base, frequency: 'minutes', every: s.every, anchored: !!s.anchor };
  if (s.kind === 'hours') return { ...base, frequency: s.every === 1 ? 'hourly' : 'hours', every: s.every, minute: s.minute ?? 0, anchored: !!s.anchor };
  if (s.kind === 'days') return { ...base, frequency: 'days', every: s.every, time: s.time, times: [s.time], start: s.start };
  if (s.kind === 'monthly') return { ...base, frequency: 'monthly', monthDays: s.monthDays, time: s.times[0], times: s.times };
  if (s.kind === 'weekly') {
    const frequency = s.days.length === 7 ? 'daily' : s.days.join() === 'mon,tue,wed,thu,fri' ? 'weekdays' : 'weekly';
    return { ...base, frequency, days: s.days, time: s.times[0], times: s.times };
  }
  return base;
}

/** A File as base64, without the `data:…;base64,` preamble the server does not want. */
export function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(t('format.couldNotRead', { name: file.name })));
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.readAsDataURL(file);
  });
}

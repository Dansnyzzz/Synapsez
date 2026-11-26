import { t } from './i18n.js';

// What a provider reports about a key (server/usageReport.js), as labelled lines — for the
// administrators' Free allowances page. By what the figures say, not by whose they are: a provider
// added to the table is drawn from the same fields, and a figure it does not report is no line.
// Kept apart from the drawing so the suites can read it without a page.

const stated = (value) => value != null;

/**
 * @param {any} figures  one key's, as the server reports them; null for one that was not read
 * @param {{ count: (n: number) => string, money: (n: number) => string, when: (date: any, options: any) => string }} h
 * @returns {[string, string][]}
 */
export function figureLines(figures, h) {
  /** @type {[string, string][]} */
  const out = [];
  if (!figures) return out;
  const add = (key, value) => {
    if (stated(value)) out.push([t(`freetier.fig.${key}`), value]);
  };
  // Of a limit that is stated, how much — or that how much is not reported.
  const of = (used, limit) => (used == null ? t('freetier.fig.ofUnsaid', { limit }) : t('freetier.fig.ofLimit', { used, limit }));
  const money = (n) => (stated(n) ? h.money(n) : null);
  const count = (n) => (stated(n) ? h.count(n) : null);

  // A free allowance: requests out of a day's, or a day's dollars.
  if (figures.freeToday?.limit > 0) add('freeToday', of(count(figures.freeToday.used), h.count(figures.freeToday.limit)));
  if (figures.usdPerDay > 0) add('day', of(money(figures.usedUsd), h.money(figures.usdPerDay)));
  if (figures.heldUsd > 0) add('held', h.money(figures.heldUsd));
  add('requestsToday', count(figures.requestsToday));
  add('perMinute', count(figures.perMinute));
  add('atOnce', count(figures.concurrent));
  if (figures.resetsAt) add('resets', h.when(new Date(figures.resetsAt), { weekday: 'short', hour: '2-digit', minute: '2-digit' }));
  if (figures.expiresAt) add('expires', h.when(new Date(figures.expiresAt), { day: 'numeric', month: 'short', year: 'numeric' }));

  // Money: what the key spent, what it may still spend, what its account holds.
  add('spentToday', money(figures.spend?.today));
  add('spentWeek', money(figures.spend?.week));
  add('spentMonth', money(figures.spend?.month));
  add('spent', money(figures.used ?? figures.spent));
  if (figures.limit && typeof figures.limit === 'object') add('keyLeft', of(money(figures.limit.remaining), h.money(figures.limit.amount)));
  else if (figures.limit > 0) add('keyLeft', of(money(figures.left), h.money(figures.limit)));
  add('spendable', money(figures.spendable));
  add('balance', money(figures.workspace?.balance ?? figures.balance));
  add('workspaceSpent', money(figures.workspace?.spent));
  add('workspaceRequests', count(figures.workspace?.requests));
  // An account's credit as its provider states it (OpenRouter's `/credits`, the deployment's key only): bought, used, and what is left.
  if (figures.credits?.unread) add('creditsLeft', figures.credits.status ? t('freetier.fig.notReadStatus', { status: String(figures.credits.status) }) : t('freetier.fig.notRead'));
  else if (figures.credits && typeof figures.credits === 'object') {
    add('creditsLeft', money(figures.credits.left));
    add('creditsBought', money(figures.credits.bought));
    add('creditsUsed', money(figures.credits.used));
  }
  if (figures.modelsOff?.length) add('modelsOff', figures.modelsOff.join(', '));
  return out;
}

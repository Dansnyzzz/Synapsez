import { getStore } from './store/index.js';
import { onForgetBillable } from './billing/billable.js';

// Who may spend the deployment's shared model keys (owner, 2026-11-30: "key dùng chung cho những người chưa
// đăng kí account trải nghiệm thôi"): a guest trying Ephapse out, an administrator (the owner among them), and an
// account whose plan in effect is a paid one (billing/meter.js `billedPlanOf`, which follows the billing mode).
// Everyone else brings a model key of their own, and anyone this cannot tell about is refused.
//
// Model keys only: the providers' keys in settings.js ENV_KEYS. The tools' keys (search, page reading, Firecrawl,
// the cloud computer: keyPool.js, search.js) are not asked about here, and keep serving every account.

// One answer per account per instance, for this long, as billing keeps its own (billing/billable.js): a turn asks
// many times. Forgotten at once on this instance when the account's role or plan changes (`forgetSharedModelRule`);
// another warm instance catches up within the time.
export const SHARED_RULE_MS = 30_000;
const SHARED_RULE_MAX = 500;
/** @type {Map<string, { value: boolean, until: number }>} */
const answers = new Map();

/**
 * @param {{ id?: string, role?: string } | null | undefined} user  the account, as the store has it
 * @param {{ now?: Date }} [options]
 * @returns {Promise<boolean>}
 */
export async function maySpendSharedModelKeys(user, { now = new Date() } = {}) {
  try {
    if (!user?.id) return false;
    if (user.role === 'guest' || user.role === 'admin') return true;
    // Loaded when it is asked: billing brings its own modules, which most callers of settings.js never need.
    const [{ billedPlanOf }, { isPaidPlan }] = await Promise.all([import('./billing/meter.js'), import('./billing/plans.js')]);
    const plan = await billedPlanOf(/** @type {any} */ (user), { now });
    return !!plan && isPaidPlan(plan.id);
  } catch {
    return false;
  }
}

/**
 * The same, for a caller that holds only the account's id: read once, and kept for `SHARED_RULE_MS`.
 *
 * @param {string | null | undefined} userId
 * @returns {Promise<boolean>}
 */
export async function sharedModelKeysFor(userId) {
  if (!userId) return false;
  const id = String(userId);
  const hit = answers.get(id);
  if (hit && hit.until > Date.now()) return hit.value;
  let user;
  try {
    user = await getStore().getUserById(id);
  } catch {
    // Not kept: the next call asks again.
    return false;
  }
  // No such account: no, and not kept, so an account made a moment later under the id is asked about afresh.
  if (!user) return false;
  const value = await maySpendSharedModelKeys(user);
  if (answers.size >= SHARED_RULE_MAX) answers.clear();
  answers.set(id, { value, until: Date.now() + SHARED_RULE_MS });
  return value;
}

/**
 * Forget the answer for one account (its role changed, its plan changed, or a guest became an account), or for all.
 *
 * @param {string | null | undefined} [userId]
 */
export function forgetSharedModelRule(userId) {
  if (userId == null) answers.clear();
  else answers.delete(String(userId));
}

// A plan that starts, ends, is refunded or changes forgets billing's own answer (billing/billable.js): this one goes with it.
onForgetBillable(forgetSharedModelRule);

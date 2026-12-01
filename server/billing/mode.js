/**
 * The billing mode (owner, 2026-11-12). `off` hides billing and answers 404 everywhere; `preview`
 * shows it to administrators only and never refuses a call; `live` shows it to everyone. An unset
 * or unknown value is `preview`, so a typo can never turn billing on for customers. The server
 * decides who sees billing; the browser is only told the answer.
 */
export const MODES = ['off', 'preview', 'live'];
export function billingMode(env = process.env) {
  const v = String(env.BILLING_MODE || '').trim().toLowerCase();
  return MODES.includes(v) ? v : 'preview';
}
/** Whether this account sees billing at all. The server's word; the browser is only told. */
export function billingVisible(user, env = process.env) {
  const mode = billingMode(env);
  // A guest is no account: billing is never shown to one (1.36.0, Task 7).
  if (mode === 'off' || !user || user.role === 'guest') return false;
  return mode === 'live' ? true : user.role === 'admin';
}

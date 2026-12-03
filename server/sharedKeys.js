import { openAiCompatibleIds, providerEntry, mayBeChosenFor } from './providers/registry.js';
import { guestModeFromEnv } from './turnstile.js';
import { GUEST_LIMITS } from './freeTierPeriod.js';

// The deployment's own provider keys, and what having them in the environment means for whoever
// finds this address — said once at boot (index.js). Apart from index.js because that file starts
// a server when it is loaded, and the suite holds this to the provider table.

// Providers with an adapter of their own, beside the table's entries (registry.js `envKey`).
const FIRST_PARTY = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY'];
const TABLE = () => openAiCompatibleIds().map((id) => providerEntry(id));

// Every environment variable that is a model key the deployment shares (settings.js ENV_KEYS, sharedModelKeys.js).
export const sharedKeyNames = () => [...FIRST_PARTY, ...TABLE().map((entry) => entry.envKey)];

/**
 * What to say at boot about the deployment's model keys, as lines; none when there is nothing to say.
 *
 * Since 1.36.0 (Task 5b) only guests, administrators and paid plans spend the shared model keys: a new account brings a
 * key of its own, so signing up spends nothing of them. Who reaches them by finding this address is a guest (Task 7),
 * so the warning follows guest mode as the server's settings have it (turnstile.js `guestModeFromEnv`: Turnstile's two
 * keys set, and GUEST_MODE not `off`). An administrator's switch can still turn guests off later; the boot cannot read it.
 *
 * Guests run free models only whatever FREE_TIER_ONLY says (guests.js `guestMayRun`), CoArena's too since 1.36.1, within their
 * limits (freeTierPeriod.js GUEST_LIMITS): they use up free allowances rather than money, with two exceptions, both
 * said. Google's free tier bills a project that has billing on; and a provider whose entry says so (`billsPastFree`,
 * registry.js) bills an account with credit or a card once its free allowance is used (1.36.0, Task 2b).
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
export function spendWarning(env = process.env) {
  const held = sharedKeyNames().filter((name) => env[name]);
  if (!held.length || !guestModeFromEnv(env)) return [];
  const table = TABLE().filter((entry) => held.includes(entry.envKey));
  const free = table.filter((entry) => mayBeChosenFor(entry.id)).map((entry) => entry.envKey);
  const never = table.filter((entry) => !mayBeChosenFor(entry.id)).map((entry) => entry.envKey);
  return [
    '  ┌─ Guests can use your shared model keys without an account.',
    `  │  In the environment: ${held.join(', ')}.`,
    '  │  Guests run free models only, whatever FREE_TIER_ONLY says: one',
    `  │  message each, ${GUEST_LIMITS.perIpDay} a day from one address, and ${Math.round(GUEST_LIMITS.allGuestsShare * 100)}% of the free`,
    '  │  capacity a day for all of them (FREE_MODEL_DAILY).',
    ...(free.length ? [`  │  ${free.join(', ')}:`, '  │  guests use up their free allowance, which everyone shares.'] : []),
    ...(never.length ? [`  │  ${never.join(', ')}: never used for a guest.`] : []),
    ...table
      .filter((entry) => entry.billsPastFree)
      .flatMap((entry) => [`  │  ${entry.envKey}: past its free allowance its free models bill an`, '  │  account that holds credit or a card, so keep neither on it.']),
    ...(held.includes('GOOGLE_API_KEY') ? ['  │  GOOGLE_API_KEY: its free tier bills a project with billing on.'] : []),
    '  │',
    '  │  Set GUEST_MODE=off, or turn guests off as an administrator, to keep',
    '  └─ these keys to administrators and paid plans.\n',
  ];
}

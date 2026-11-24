import { openAiCompatibleIds, providerEntry } from './providers/registry.js';

// The deployment's own provider keys, and what having them in the environment means for whoever
// finds this address — said once at boot (index.js). Apart from index.js because that file starts
// a server when it is loaded, and the suite holds this to the provider table.

// Providers with an adapter of their own, beside the table's entries (registry.js `envKey`).
const FIRST_PARTY = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY'];
const TABLE = () => openAiCompatibleIds().map((id) => providerEntry(id));

// Every environment variable that is a key everyone without one of their own can spend against.
export const sharedKeyNames = () => [...FIRST_PARTY, ...TABLE().map((entry) => entry.envKey)];

const freeOnly = (env) => !/^(0|false|no|off)$/i.test(String(env.FREE_TIER_ONLY || '').trim());

/**
 * What to say at boot about the deployment's keys, as lines; none when there is nothing to say.
 *
 * Three permissive defaults that are each reasonable and together are not: signing up is open
 * unless ALLOW_SIGNUP says otherwise, a provider key in the environment is a fallback any account
 * without its own key uses, and DEFAULT_MONTHLY_TOKEN_LIMIT is blank in .env.example. Each is
 * documented where it is set; nothing else puts the three together. No default limit is imposed:
 * inventing one would start refusing turns on deployments that work today.
 *
 * What those keys spend depends on FREE_TIER_ONLY, which holds unless it is switched off
 * (freeTier.js): under it the deployment's keys run free models only (providers/index.js), so
 * they use up free allowances rather than money — with two exceptions, both said. Google's free
 * tier bills a project that has billing on; and a provider whose entry says so (`billsPastFree`,
 * registry.js) bills an account with credit or a card once its free allowance is used (1.36.0, Task 2b).
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
export function spendWarning(env = process.env) {
  const held = sharedKeyNames().filter((name) => env[name]);
  const capped = Number(env.DEFAULT_MONTHLY_TOKEN_LIMIT) > 0;
  const signupOpen = !/^(0|false|no)$/i.test(env.ALLOW_SIGNUP ?? 'true');
  if (!held.length || capped || !signupOpen) return [];
  const toDo = [
    '  │',
    '  │  Set ALLOW_SIGNUP=false once your own accounts exist, or',
    '  │  DEFAULT_MONTHLY_TOKEN_LIMIT to a number of tokens per account.',
    '  └─ Neither applies to anyone using their own key.\n',
  ];
  if (!freeOnly(env)) {
    return [
      '  ┌─ Anyone who reaches this address can spend your API credit.',
      `  │  Shared key in the environment: ${held.join(', ')}.`,
      '  │  Signing up is open, and no monthly token limit is set, so a new',
      '  │  account spends against that key with no ceiling.',
      ...toDo,
    ];
  }
  const free = TABLE().map((entry) => entry.envKey).filter((name) => held.includes(name));
  return [
    '  ┌─ Anyone who reaches this address can use your shared keys.',
    `  │  In the environment: ${held.join(', ')}.`,
    '  │  FREE_TIER_ONLY holds, so they run free models only.',
    ...(free.length ? [`  │  ${free.join(', ')}:`, '  │  a new account uses up their free allowance, which everyone shares.'] : []),
    ...TABLE()
      .filter((entry) => entry.billsPastFree && held.includes(entry.envKey))
      .flatMap((entry) => [`  │  ${entry.envKey}: past its free allowance its free models bill an`, '  │  account that holds credit or a card, so keep neither on it.']),
    ...(held.includes('GOOGLE_API_KEY') ? ['  │  GOOGLE_API_KEY: its free tier bills a project with billing on.'] : []),
    ...toDo,
  ];
}

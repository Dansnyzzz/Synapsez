import { NAMES as KEY_NAMES } from '../public/js/key-guides.js';

// What a turn whose model cannot run says in plain words (Task 5c), wherever it must be text: what the log keeps, and the
// failure of an unattended run, which no card can be drawn for. Never the model that failed, nor its provider. The person's
// page draws the same from the structured events (`model_fallback`, `need_key`), in their language (public/js/locales).
// Each sentence is written out whole, so server/i18n/vi.js translates it by its shape (scripts/server-messages.js).

export const CANT_RUN_LINE = {
  no_key: { message: 'The model you chose has no key to run on yet.' },
  no_credit: { message: 'The model you chose needs a key with credit.' },
  out: { message: 'The model you chose is out of requests for now.' },
  down: { message: 'The model you chose is not answering right now.' },
  // Withdrawn by its provider (Task 5b fix round 2, controller ruling): it will not answer again, so not said as `down`.
  gone: { message: 'The model you chose is no longer offered.' },
};

// The line above a reply another model wrote, by its reason, naming the model that answers.
const FALLBACK_SAID = {
  no_key: (name) => ({ message: `The model you chose has no key to run on yet, so this reply uses ${name} (suggested). Your model stays as it is.` }),
  no_credit: (name) => ({ message: `The model you chose needs a key with credit, so this reply uses ${name} (free, suggested). Your model stays as it is.` }),
  out: (name) => ({ message: `The model you chose is out of requests for now, so this reply uses ${name} (suggested). Your model stays as it is.` }),
  down: (name) => ({ message: `The model you chose is not answering right now, so this reply uses ${name} (suggested). Your model stays as it is.` }),
  gone: (name) => ({ message: `The model you chose is no longer offered, so this reply uses ${name} (suggested). The button keeps it from now on.` }),
};

/** @param {{ reason: string, to: { id: string, label: string } }} fallback @returns {{ message: string }} */
export function fallbackSaid({ reason, to }) {
  return (FALLBACK_SAID[reason] || FALLBACK_SAID.down)(to.label || to.id);
}

/** @param {{ reason: string, provider: string | null }} needKey @param {string} link  the provider's key page in the docs */
export function needKeySaid({ reason, provider }, link) {
  const line = (CANT_RUN_LINE[reason] || CANT_RUN_LINE.down).message;
  if (!provider) return { message: line };
  const name = KEY_NAMES[provider] || provider;
  return /^[AEIOU]/i.test(name) ? { message: `${line} To carry on, add an ${name} key: ${link}` } : { message: `${line} To carry on, add a ${name} key: ${link}` };
}

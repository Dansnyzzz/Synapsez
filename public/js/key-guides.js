import { PROVIDER_FACTS } from './provider-facts.js';

// Which providers a key guide is written for, in which order they are offered, and which one the chat's key card offers
// (Task 5c). Plain data and rules with nothing of the page in them, so the server reads the same order the guide shows
// (server/recommend.js `keyToOfferFor`): one rule, not two copies of it.

/**
 * @typedef {{ id: string, url: string, hint: string, clip: string | null, format: 'mp4' | 'webm', width: number, height: number, steps: string[], free: boolean }} ProviderGuide
 */

// Each provider's guide and name. The OpenAI-compatible ones are their facts
// (provider-facts.js), which the server's provider table reads too; Google is its own.
// `clip` is null for a provider whose recording is not made yet: its card shows no clip.
// `format` is the one file it has: the MP4 recorded on 2026-11-30 (scripts/record-keys.mjs), except
// Google's, whose sign-in refuses a window a script drives, so its WebM from 2026-11-23 stays.
// `free`: its facts say a key of it gives free models (`freeModels`); Google's free tier is its own line ("Google's own key,
// with a free tier"). The key card says "(free, about a minute)" only where this is true.
/** @type {Record<string, ProviderGuide>} */
export const GUIDES = {
  ...Object.fromEntries(PROVIDER_FACTS.map((fact) => [fact.id, { id: fact.id, url: fact.guide.page, hint: fact.keyHint, clip: fact.guide.clip, format: 'mp4', width: fact.guide.width, height: fact.guide.height, steps: [...fact.guide.steps], free: fact.freeModels === true }])),
  google: { id: 'google', url: 'aistudio.google.com/apikey', hint: 'AIza… or AQ.…', clip: 'keys/google', format: 'webm', width: 1280, height: 656, steps: ['open', 'signin', 'create', 'copy', 'paste'], free: true },
};
// The three it offered first, then any other in the table's order.
const ORDER = [...new Set(['openrouter', 'orcarouter', 'google', ...PROVIDER_FACTS.map((fact) => fact.id)])];
export const NAMES = { ...Object.fromEntries(PROVIDER_FACTS.map((fact) => [fact.id, fact.label])), google: 'Google Gemini' };

/** Which provider the top free suggestion runs on. Auto is OpenRouter's router. @param {string | null | undefined} id */
export function providerOfModel(id) {
  if (!id) return null;
  if (id === 'auto') return 'openrouter';
  const provider = String(id).split('/')[0];
  return Object.hasOwn(GUIDES, provider) ? provider : null;
}

// Google's free tier: every Gemini model but the Pro ones ("a key without billing has Google's free tier, which leaves
// out the Pro models": providers.about.google, from its docs read 2026-11-23). One rule for the administrators' Google
// pick (server/recommend.js), for what a guest may run (server/guests.js) and for the model picker a guest is shown.
/** @param {string | { id?: string, provider?: string, model?: string } | null | undefined} model  a model, or its id */
export function googleFreeTier(model) {
  const id = typeof model === 'string' ? model : String(model?.id || '');
  const provider = typeof model === 'object' && model?.provider ? model.provider : id.split('/')[0];
  if (provider !== 'google') return false;
  const name = typeof model === 'object' && model?.model ? model.model : id.split('/').slice(1).join('/');
  return !!name && !/(^|-)pro(-|$)/.test(name);
}

/** The providers in the order offered: the suggested one first. @param {any} recommended */
export function providerOrder(recommended) {
  const first = providerOfModel(recommended?.free?.id) || 'openrouter';
  return [first, ...ORDER.filter((id) => id !== first)];
}

/**
 * The provider whose key the chat's key card offers when nothing the account holds can answer: the first in the guide's
 * order whose key it does not hold, not the one that failed, one with a key guide, and never one a person has to pick for
 * themselves, which `mayOffer` says (none since 1.36.1: CoArena's key is offered too). Null when there is none left to offer.
 *
 * @param {{ recommended: any, held: string[], failed: string | null, mayOffer: (id: string) => boolean }} about
 * @returns {string | null}
 */
export function keyToOffer({ recommended, held, failed, mayOffer }) {
  return providerOrder(recommended).find((id) => Object.hasOwn(GUIDES, id) && !held.includes(id) && id !== failed && mayOffer(id)) || null;
}

// Which model answered, and where (1.36.0, Task 2c): one record for every adapter, made here and kept with the reply
// (agent.js `route.answeredBy`). Every word of it is a provider's, so it is cleaned and bounded on the way in, drawn as text
// and never read into a prompt.

const MAX = { model: 160, host: 60 };

// A name a provider sent: one line, without control characters or the marks that turn text around, and no longer than a name is.
function plain(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  return text || null;
}

// A name that stands for whichever model serves at the time: a router's own (openrouter/free, orcarouter/auto), or an alias
// that moves. What answered for it is news, and no switch.
export function standsFor(asked) {
  const id = String(asked ?? '').toLowerCase();
  // OpenRouter's own `…-alpha` and `…-beta` are models it serves under no name, not routers.
  if (/^openrouter\/.+-(?:alpha|beta)(?::free)?$/.test(id) || /^~|(?:^|[-/:])latest$/.test(id)) return 'alias';
  return /^(?:openrouter|orcarouter)\/|(?:^|[/-])router(?::|$)|(?:^|\/)auto(?::|$)/.test(id) ? 'router' : null;
}

// The date or revision of one build of a model, at the end of its name. A short number there is not one: lists carry
// DeepSeek-V4.1-Flash and DeepSeek-V4.1-Flash-1017 as two models.
const BUILD = /-(\d{4}-\d{2}-\d{2}|\d{8}|\d{2}-\d{4}|00\d)$/;

// What may also end a name and change nothing that can be claimed of it (review m6): a short date, the way its weights were
// packed, or a tag after a colon, which on some servers is its size.
const SHORT = /-(\d{4}|\d{2}-\d{2})$/;
const PACKED = /[-_](fp4|fp6|fp8|fp16|fp32|bf16|nf4|int3|int4|int8|awq|gptq|gguf|mlx|[48]bit)$/;
// A router's own variants of one model, and the tag that is only "the newest".
const VARIANT = /:(?:free|nitro|floor|online|thinking|extended|exacto|beta|latest)$/;
const TAG = /:([a-z0-9._-]+)$/;

// A model's name as two providers may each spell it: without the vendor in front, a `:free` or other variant, or `-free`, and
// by its letters and digits alone, so "v4.1" is "v4-1"; and, apart, its build and the rest of what may end it.
function spelled(id) {
  let name = String(id ?? '').toLowerCase().replace(/^~/, '').split('/').pop().replace(VARIANT, '').replace(/-free$/, '');
  const off = (shape) => {
    const found = shape.exec(name)?.[1] ?? '';
    if (found) name = name.slice(0, -found.length - 1).replace(/-free$/, '');
    return found;
  };
  const tag = off(TAG);
  const packed = off(PACKED);
  const build = off(BUILD);
  const short = build ? '' : off(SHORT);
  return { name: (name.match(/[a-z]+|\d+/g) || []).join('-'), build: build.replace(/\D/g, ''), ends: [tag, packed, short] };
}

// Whether the model that answered is the one asked for, however each is spelled: 'same'; 'build', where one names a short date, a
// tag or a packing and the other does not, and nothing more is known; or 'other'. A build only one of them names is that model's;
// two, each named, are two.
function compared(asked, answered) {
  const a = spelled(asked);
  const b = spelled(answered);
  if (a.name === '' || a.name !== b.name || (a.build && b.build && a.build !== b.build)) return 'other';
  if (a.ends.every((end, i) => end === b.ends[i])) return 'same';
  return a.ends.every((end, i) => !end || !b.ends[i] || end === b.ends[i]) ? 'build' : 'other';
}
export const sameModel = (asked, answered) => compared(asked, answered) === 'same';

/**
 * What a reply says of who answered it, or null where there is nothing to say: the model that was asked, with no host named.
 *
 * @param {string} asked  the model sent
 * @param {{ model?: unknown, host?: unknown, attempt?: unknown }} [said]  what the provider said of it
 * @returns {{ model: string | null, host: string | null, how: 'same' | 'router' | 'alias' | 'build' | 'other', attempt?: number } | null}
 *   `how`: the model asked for; the one a router chose, or an alias stands for; a build of it, of which nothing is claimed; or
 *   another than the one asked for.
 */
export function answeredBy(asked, said = {}) {
  const model = plain(said.model, MAX.model);
  const host = plain(said.host, MAX.host);
  const attempt = typeof said.attempt === 'number' && Number.isInteger(said.attempt) && said.attempt > 1 && said.attempt < 100 ? said.attempt : null;
  const match = model ? compared(asked, model) : 'same';
  const how = match === 'same' ? 'same' : standsFor(asked) || match;
  if (how === 'same' && !host && !attempt) return null;
  return { model, host, how, ...(attempt ? { attempt } : {}) };
}

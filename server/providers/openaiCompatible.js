import { randomUUID } from 'node:crypto';
import OpenAI from 'openai';
import { normaliseStop, callsMayRun, brokenStream } from './stop.js';
import { salvageArguments } from '../../public/js/tool-aliases.js';
import { providerEntry } from './registry.js';
import { answeredBy } from './answered.js';

/**
 * What one usage block from a Chat-Completions-shaped API is worth.
 *
 * Three things were being dropped on the floor here, and all three cost money
 * or credibility:
 *
 * **Cached prompt tokens.** OpenAI reports them at
 * `prompt_tokens_details.cached_tokens` and OpenRouter at the same path, and
 * they are *included in* `prompt_tokens` rather than sitting beside it. Reading
 * only the total means `estimateCost` charges the full input rate for tokens
 * that were billed at a tenth of it. The Anthropic adapter was fixed for
 * exactly this; the other two providers were left overstating every cached turn.
 *
 * **Cache writes.** OpenRouter reports `cache_write_tokens` — billed at a
 * premium, not a discount — so netting it off with the reads would be wrong in
 * the other direction. It is carried separately for the same reason.
 *
 * **The real price.** OpenRouter puts the actual billed cost on `usage.cost`,
 * in dollars, on the last streamed chunk, with no request parameter needed.
 * OrcaRouter puts it on `usage.cost_usd`, and only when asked by a request
 * header (`orcaHeaders`, providers/index.js). That is not an estimate derived
 * from a price table that may be stale or absent — it is what the account was
 * charged. Most of the library's models carry `price: null`, so for them this is
 * the difference between a real figure and no figure at all.
 */
function readUsage(raw) {
  if (!raw) return null;
  const promptDetails = raw.prompt_tokens_details || {};
  const cost = statedCost(raw);
  return {
    input: raw.prompt_tokens || 0,
    output: raw.completion_tokens || 0,
    cacheRead: Number(promptDetails.cached_tokens) || 0,
    cacheWrite: Number(promptDetails.cache_write_tokens) || 0,
    // Reasoning tokens are already inside `completion_tokens`; kept only so the
    // interface can say how much of an answer was thinking rather than prose.
    reasoning: Number(raw.completion_tokens_details?.reasoning_tokens) || 0,
    // Only when the provider stated one. A stated 0 is "this turn was free"; none is "nobody told us" (catalog.js `priceTurn`).
    ...(cost != null ? { costUsd: cost } : {}),
  };
}

// The cost a provider states, in dollars, or null when it states none: a number of nothing or more. A null is not a 0.
function statedCost(raw) {
  const number = (value) => {
    const n = typeof value === 'string' && value.trim() ? Number(value) : value;
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
  };
  // `cost_usd` is what its sender bills; where there are both, `cost` may be an upstream's own (review m7).
  const cost = number(raw.cost_usd) ?? number(raw.cost);
  // On a key of the person's own at the host (OpenRouter's BYOK), `cost` is the router's share alone and the host
  // bills the rest: the two together, or, where the rest is not stated, nothing is.
  if (raw.is_byok !== true || cost == null) return cost;
  const upstream = number(raw.cost_details?.upstream_inference_cost);
  return upstream == null ? null : cost + upstream;
}

/**
 * Shared adapter for every OpenAI-Chat-Completions-shaped API: OpenAI itself
 * and OpenRouter, which deliberately mirrors the same wire format.
 */

/**
 * Attachments, in the OpenAI chat shape.
 *
 * Images become `image_url` parts with a data: URI, which OpenAI and OpenRouter
 * both take. PDFs do not exist in this wire format at all, so by the time a
 * document reaches here it has already been turned into text upstream — the
 * attachment layer knows which providers can be handed a file and which cannot.
 *
 * A `document` part arriving here anyway means something bypassed that, and it
 * is still not allowed to vanish quietly: a file that uploads, appears, and is
 * silently not looked at is the worst outcome available.
 */
function attachmentParts(parts) {
  const out = [];
  for (const part of parts) {
    if (part.type === 'text') out.push({ type: 'text', text: part.text });
    else if (part.type === 'image') {
      out.push({ type: 'image_url', image_url: { url: `data:${part.mime};base64,${part.data}` } });
    } else if (part.type === 'audio') {
      // openrouter.ai/docs/guides/overview/multimodal/audio: base64 only, with its format named.
      out.push({ type: 'input_audio', input_audio: { data: part.data, format: part.format } });
    } else if (part.type === 'video') {
      // openrouter.ai/docs/guides/overview/multimodal/videos: a data URL is what a private file can be.
      out.push({ type: 'video_url', video_url: { url: `data:${part.mime};base64,${part.data}` } });
    } else if (part.type === 'document') {
      out.push({
        type: 'text',
        text:
          `[The user attached "${part.name}" (PDF) and it could not be read for this model. Say ` +
          'so plainly and suggest a Claude or Gemini model, which can read the pages themselves.]',
      });
    }
  }
  return out;
}

/**
 * @param replayReasoning  OpenRouter only: hand back each tool-calling turn's
 *   `reasoning_details` exactly as they came. Gemini 3 treats its thought
 *   signature as part of the call and degrades tool use without it; Claude with
 *   thinking needs its signed blocks to continue a tool loop. Every other wire
 *   rejects the unknown field, so it is off unless asked for.
 */
function toMessages(messages, system, { replayReasoning = false } = {}) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });

  for (const m of messages) {
    if (m.role === 'user') {
      const files = attachmentParts(m.parts || []);
      if (files.length) {
        // The multi-part form is only used when there is something to put in it:
        // a plain string is what every model handles best, including the many
        // that reject the array form outright.
        const content = [...files];
        if (m.text) content.push({ type: 'text', text: m.text });
        out.push({ role: 'user', content });
      } else {
        out.push({ role: 'user', content: m.text || '' });
      }
    } else if (m.role === 'assistant') {
      const msg = { role: 'assistant', content: m.text || null };
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
        }));
        const details = m.raw?.openrouter?.reasoningDetails;
        if (replayReasoning && Array.isArray(details) && details.length) msg.reasoning_details = details;
      }
      // A turn with neither text nor tool calls is rejected as empty.
      if (msg.content || msg.tool_calls) out.push(msg);
    } else if (m.role === 'tool') {
      // One `tool` message per result, unlike Anthropic's single grouped turn.
      for (const r of m.results || []) {
        out.push({ role: 'tool', tool_call_id: r.toolCallId, content: String(r.content ?? '') });
      }
    }
  }
  return out;
}

const REASONING = /^(o\d|gpt-5|.*\bthinking\b)/i;

/**
 * How each family takes the reasoning level (owner, 2026-11-11: "low thinks as long as
 * max"). Measured that day with one question asked seven ways: OrcaRouter's DeepSeek V4.1
 * Flash thought 22–37 tokens whatever `reasoning_effort` said, and none with
 * `thinking: { type: "disabled" }`; an OpenRouter switch model thought ~200 tokens at
 * effort low and none with `reasoning: { enabled: false }`. OpenAI, Anthropic, Google and
 * xAI models take a real dial through OpenRouter (a level, or a budget OpenRouter works out).
 */
const DIAL_FAMILIES = /^(openai|anthropic|google|x-ai)\//i;
// The families whose thinking is a switch rather than a dial are each router's own fact:
// `thinkingSwitch` on its entry (registry.js), DeepSeek and GLM on OrcaRouter.

/** The five rungs of the dial, lowest first. Anything else is read as `high`. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** OpenRouter's own scale, lowest first (docs, reasoning tokens, read 2026-11-12). */
const OPENROUTER_SCALE = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * The level to ask a model for, from those it lists: the setting itself when listed,
 * otherwise the nearest — the lower of two equally near for Low and Medium, which are
 * asked for speed, the higher for the rest. Never "none": measured 2026-11-12, a model
 * told not to think at all answered with nonsense where its own default answered right.
 * Null when the model lists nothing but "none".
 */
export function effortFor(level, listed) {
  const options = listed.filter((e) => e !== 'none' && OPENROUTER_SCALE.includes(e));
  if (!options.length) return null;
  if (options.includes(level)) return level;
  const at = OPENROUTER_SCALE.indexOf(level);
  const lowFirst = level === 'low' || level === 'medium';
  return options
    .map((e) => ({ e, d: Math.abs(OPENROUTER_SCALE.indexOf(e) - at), i: OPENROUTER_SCALE.indexOf(e) }))
    .sort((a, b) => a.d - b.d || (lowFirst ? a.i - b.i : b.i - a.i))[0].e;
}

/**
 * The effort dial, in the words each wire understands.
 *
 * **OpenRouter** takes one `reasoning: { effort }` for every model it routes and
 * translates it itself — to `reasoning_effort` for OpenAI, a thinking budget for
 * Claude and Gemini (low a fifth of the output limit, minimal a tenth, max nearly all).
 * Each model now says which levels it takes (schema 48, `efforts`), and is asked only
 * for one of those — measured 2026-11-12, an unlisted level came back as an empty
 * answer. A model with no levels is a switch at most: Low turns it off unless it must
 * think. One the library knows nothing about (the Auto router, a hand-typed id) is sent
 * the setting, as before; `max` is OpenRouter's own word now, and a model that refuses
 * it is stepped down (`stepDown`). A model the library knows does not reason is sent
 * nothing.
 *
 * **OpenAI and OrcaRouter** take `reasoning_effort`, which a non-reasoning model
 * refuses outright — so only where the model is known to reason. The full scale
 * is sent: GPT-5.x understands `xhigh` and `max`, and one that does not gets a
 * step down rather than a failed turn (see `stepDown`).
 */
export function reasoningParams({ router, model, entry, effort }) {
  const level = EFFORTS.includes(effort) ? effort : 'high';
  const id = String(model || '');
  // Which wire this router's dial is (registry.js); none for OpenAI itself.
  const wire = providerEntry(router);
  if (wire?.effortParam === 'reasoning') {
    if (entry?.reasoning === false) return {};
    const listed = entry?.efforts;
    if (listed === 'any') return { reasoning: { effort: level } };
    if (typeof listed === 'string' && listed) {
      const pick = effortFor(level, listed.split(','));
      return pick ? { reasoning: { effort: pick } } : {};
    }
    // A switch, not a dial (measured 2026-11-11): "low" left such a model thinking as long
    // as "max". Low turns it off — unless it must think, when nothing is asked of it — and
    // the level words in the turn's note do the rest.
    if (listed === '') return level === 'low' && !entry?.reasoningMandatory ? { reasoning: { enabled: false } } : {};
    if (level === 'low' && !DIAL_FAMILIES.test(id)) return { reasoning: { enabled: false } };
    return { reasoning: { effort: level } };
  }
  /*
   * OrcaRouter's DeepSeek and GLM (measured 2026-11-12, DeepSeek V4.1 Flash free): the
   * switch turns thinking off (0 reasoning tokens, half the time, answers still right —
   * `reasoning_effort: "none"` did the same, "off" was a 400); the levels barely move it
   * (minimal 110 tokens, low 162, unset 136, high 196). So Low turns it off, Extra high and
   * Max ask "high" for the little more it gives, and the rest leave it as it is.
   */
  // A list that names each model's levels in its own rows (CoArena's `capabilities.efforts`, read
  // live 2026-11-23: DeepSeek takes high and max, Gemini low to max): only one of those is asked,
  // the nearest, never "none" — an unlisted level would be refused and cost a request to step down.
  if (wire?.models?.shape === 'capabilities' && typeof entry?.efforts === 'string' && entry.efforts && entry.efforts !== 'any') {
    const pick = effortFor(level, entry.efforts.split(','));
    return pick ? { reasoning_effort: pick } : {};
  }
  if (wire?.thinkingSwitch?.test(id)) {
    if (level === 'low') return { thinking: { type: 'disabled' } };
    return level === 'xhigh' || level === 'max' ? { reasoning_effort: 'high' } : {};
  }
  // The model's own name, after any maker in front: OrcaRouter says "openai/gpt-5…",
  // and an anchored match on the whole id dropped the dial for every one (GAP-014).
  const own = String(model || '').split('/').pop();
  if (REASONING.test(own) || entry?.reasoning === true || entry?.tags?.includes('reasoning')) {
    return { reasoning_effort: level };
  }
  return {};
}

/**
 * The level a model last took, after refusing a higher one (PERF-025): `max` on
 * a model that takes only `high` cost two refused requests on every step. Kept
 * for the life of the instance, by provider address and model; null means it
 * took no level at all.
 *
 * @type {Map<string, string | null>}
 */
const acceptedEffort = new Map();
// The models that refused a request with cache markers on its blocks and took it without them (review I-2), by provider address and
// model, bounded, with when each was first refused: not marked again for a day after that, however often they are asked since, as
// Gemini's forms are kept (review N-3). One unrelated 400 would otherwise leave a model unmarked for every user of the instance.
const blocksRefused = new Map();
const BLOCKS_FORGOTTEN_MS = 24 * 3_600_000;
const blocksStillRefused = (where, now = Date.now()) => {
  const at = blocksRefused.get(where);
  if (at == null) return false;
  if (now - at <= BLOCKS_FORGOTTEN_MS) return true;
  blocksRefused.delete(where);
  return false;
};
// The level a request carries, or null; and its place on the dial, none below every rung.
const effortOf = (params) => params.reasoning?.effort ?? params.reasoning_effort ?? (params.reasoning?.enabled === false || params.thinking?.type === 'disabled' ? 'low' : null);
const rungOf = (level) => (level == null ? -1 : EFFORTS.indexOf(level));

/**
 * One rung lower, after a provider refused the level asked for.
 *
 * "Not all reasoning models support every value" is the SDK's own warning, and
 * a turn that fails because `max` was one step too far is a worse outcome than
 * the same turn at `high`. `max → xhigh → high`, then the setting is dropped
 * altogether. Returns false when there is nothing left to lower.
 */
export function stepDown(params) {
  const lower = { max: 'xhigh', xhigh: 'high' };
  // A model that cannot think less than it does: the switch is dropped, and the turn goes on.
  if (params.reasoning?.enabled === false) {
    delete params.reasoning;
    return true;
  }
  if (params.thinking) {
    delete params.thinking;
    return true;
  }
  if (params.reasoning?.effort) {
    if (lower[params.reasoning.effort]) params.reasoning = { ...params.reasoning, effort: lower[params.reasoning.effort] };
    else delete params.reasoning;
    return true;
  }
  if (params.reasoning_effort) {
    if (lower[params.reasoning_effort]) params.reasoning_effort = lower[params.reasoning_effort];
    else delete params.reasoning_effort;
    return true;
  }
  return false;
}

/**
 * What a provider says when it refuses the level, or the setting itself:
 * `reasoning_effort`, `reasoning.effort`, xAI's `reasoningEffort`, a thinking
 * budget, or reasoning named as unsupported.
 *
 * Not any 400 that mentions reasoning (TOK-001). That also matched a refused
 * `reasoning_details` replay, or a context error counting reasoning tokens, and
 * each of those spent three more requests stepping down a dial that was never
 * the problem before the real error was shown.
 */
const EFFORT_REFUSAL =
  /reasoning[_ .-]?effort|\beffort\b|thinking[_ .-]?budget|budget_tokens|\bthinking\b[^.]*\b(type|disabled|not supported|unsupported|invalid)\b|\breasoning\b[^.]*\b(required|mandatory|cannot be disabled|enabled)\b|\b(not supported|unsupported|does not support|doesn't support)\b[^.]*\breasoning\b|\breasoning\b[^.]*\b(not supported|unsupported)\b/i;

/** A 400 about the reasoning setting, as opposed to anything else wrong with the request. */
export const refusedEffort = (err) =>
  Number(err?.status) === 400 &&
  // OpenRouter puts the upstream provider's own words in `metadata.raw`; its
  // `message` is then only "Provider returned error".
  EFFORT_REFUSAL.test([err?.message, err?.error?.message, err?.error?.metadata?.raw].filter(Boolean).map(String).join(' '));

/**
 * `reasoning_details` arrive in pieces, each tagged with the block it belongs
 * to. Text is joined; a signature or encrypted blob, which arrives whole, is
 * kept as it came.
 */
function mergeDetails(into, pieces) {
  for (const piece of pieces) {
    if (!piece || typeof piece !== 'object') continue;
    const key = piece.index ?? into.length;
    const found = into.find((d) => (d.index ?? -1) === key);
    if (!found) {
      into.push({ ...piece });
      continue;
    }
    for (const [k, v] of Object.entries(piece)) {
      if ((k === 'text' || k === 'summary') && typeof v === 'string') found[k] = (found[k] || '') + v;
      else if (v != null) found[k] = v;
    }
  }
  return into;
}

/** The readable part of a reasoning detail, for the live trace. */
const detailText = (d) => (d?.type === 'reasoning.text' ? d.text : d?.type === 'reasoning.summary' ? d.summary : '') || '';

/**
 * A tool call written into the reply as text, in the XML shape some models
 * were trained on — `<dots_function_call><invoke name="list_tasks">…` — rather
 * than sent on the API's `tool_calls` field.
 *
 * Seen from free models behind OpenRouter's router. Left alone, the markup is
 * printed in the conversation as the answer and nothing runs, so the turn ends
 * on a line of angle brackets. The opening tag is recognised by shape rather
 * than by one exact name, because each model family spells its wrapper
 * differently.
 */
const TEXT_CALL_OPEN = /<([a-z_]*function_calls?|tool_calls?|invoke)\b/i;

/**
 * Withhold streamed text from the first call-shaped tag onwards.
 *
 * Text before the tag passes through as it arrives. A `<` near the end of a
 * fragment is held back briefly, since the tag's name may arrive in the next
 * fragment. What is withheld is only decided on at the end of the stream —
 * released as ordinary text if it did not parse into a real call.
 */
function textCallFilter() {
  let held = null;
  let tail = '';
  return {
    push(delta) {
      if (held !== null) {
        held += delta;
        return '';
      }
      const s = tail + delta;
      tail = '';
      const m = s.match(TEXT_CALL_OPEN);
      if (m) {
        held = s.slice(m.index);
        return s.slice(0, m.index);
      }
      const lt = s.lastIndexOf('<');
      if (lt >= 0 && s.length - lt < 24 && !s.includes('>', lt)) {
        tail = s.slice(lt);
        return s.slice(0, lt);
      }
      return s;
    },
    rest: () => (held ?? '') + tail,
  };
}

/**
 * The calls in withheld text, keeping only tools this request offered.
 *
 * A parameter's value is JSON when it parses as JSON — a number, a list — and
 * the raw string otherwise, which is how these formats write plain text.
 */
function parseTextCalls(text, tools) {
  const offered = new Set((tools || []).map((t) => t.name));
  const calls = [];
  const invoke = /<invoke\s+name="([^"]+)"\s*>([\s\S]*?)<\/invoke>/g;
  const param = /<parameter\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/parameter>/g;
  for (const [, name, body] of text.matchAll(invoke)) {
    if (!offered.has(name)) continue;
    const input = {};
    for (const [, key, raw] of body.matchAll(param)) {
      const value = raw.trim();
      try {
        input[key] = JSON.parse(value);
      } catch {
        input[key] = value;
      }
    }
    // Unique per step, not only per reply: `call_text_0_x` on every step put the
    // same id in the transcript twice, which strict providers refuse and which
    // let an answer meant for one pause match another.
    calls.push({ id: `call_text_${randomUUID().slice(0, 8)}_${calls.length}_${name}`, name, input });
  }
  return calls;
}

/**
 * Ask OpenRouter to cache the prefix, for the two families that only cache when asked.
 *
 * OpenAI, DeepSeek, Grok and Gemini 2.5+ cache on their own. Claude does not:
 * without a marker every step of a turn re-bought the tool catalogue and the
 * system prompt at full price — the same prefix the direct Anthropic adapter
 * caches at 0.1×. For Claude a root `cache_control` is OpenRouter's automatic
 * mode, which moves the breakpoint forward as the conversation grows; Gemini
 * takes it only on a content block, so it goes on the system prompt.
 * https://openrouter.ai/docs/features/prompt-caching
 */
export function markPromptCache(params, model, { how = 'root', key = null } = {}) {
  const id = String(model || '').replace(/^~/, '');
  if (how === 'blocks') return markBlocks(params, id, key);
  if (id.startsWith('anthropic/')) {
    params.cache_control = { type: 'ephemeral' };
  } else if (id.startsWith('google/gemini')) {
    const sys = params.messages[0];
    if (sys?.role === 'system' && typeof sys.content === 'string') {
      sys.content = [{ type: 'text', text: sys.content, cache_control: { type: 'ephemeral' } }];
    }
  }
  return params;
}

// OrcaRouter's way (Task 2c; its prompt-cache page, read 2026-11-24: both "passed through unchanged"). A Claude model's
// `cache_control` goes on content blocks where the direct adapter puts them (anthropic.js `withCachePoint`): the system prompt,
// which the tools sit in front of, and the last message before the newest, so what one step writes the next one reads. An OpenAI
// model's `prompt_cache_key` is the conversation's (providers/index.js `sessionFor`), and none without one. A message marked is a
// copy in this request: the stored history is never written to.
function markBlocks(params, id, key) {
  if (id.startsWith('openai/')) {
    if (key) params.prompt_cache_key = key;
    return params;
  }
  if (!id.startsWith('anthropic/')) return params;
  const marked = (content) => {
    if (typeof content === 'string') return content ? [{ type: 'text', text: content, cache_control: { type: 'ephemeral' } }] : null;
    if (!Array.isArray(content) || !content.length) return null;
    return [...content.slice(0, -1), { ...content[content.length - 1], cache_control: { type: 'ephemeral' } }];
  };
  const list = params.messages;
  const first = list[0]?.role === 'system' ? 1 : 0;
  if (first) {
    const content = marked(list[0].content);
    if (content) list[0] = { ...list[0], content };
  }
  // Only a person's turn, or an assistant's with words: a tool's result is not a block its page says is passed on, and from the third
  // step of a tool loop that is what lies before the newest (review I-2). An assistant turn that only called tools has no words.
  for (let at = list.length - 2; at >= first; at -= 1) {
    if (list[at].role === 'tool') continue;
    const content = marked(list[at].content);
    if (!content) continue;
    list[at] = { ...list[at], content };
    break;
  }
  return params;
}

/**
 * OpenRouter's data policy for one request.
 *
 * `data_collection: "deny"` leaves out every endpoint that stores prompts or may
 * train on them; `zdr: true` keeps only endpoints with a Zero Data Retention
 * agreement. Both are per request and can only tighten what the OpenRouter
 * account already enforces, never loosen it. Nothing for any other router: an
 * unknown field is at best ignored, and OrcaRouter documents no equivalent.
 */
export function privacyParams({ router, privacy }) {
  if (!providerEntry(router)?.dataPolicy || privacy !== 'strict') return {};
  return { provider: { data_collection: 'deny', zdr: true } };
}

/** OpenRouter's refusal when no endpoint for the model meets that policy. */
export const DATA_POLICY_REFUSED = /matching your data policy|no endpoints? (?:found )?(?:that )?(?:match|meet)\w* (?:your )?(?:data|privacy|zdr)/i;

// A refusal of the request for its length, in the words providers use: said by providers/index.js, and never a cause to resend below.
export const TOO_LONG = /context[ _-]length|maximum context|context window|prompt is too long|too many (?:input )?tokens|string[ _]too[ _]long/i;

// Whether a 400 names no cause its provider reads (registry.js `readsError`) and is not about length: only such a refusal may be the
// cache markers', and is worth asking once more without them (review N-1). A message declined, blocked or held is the message, and
// is never sent again.
function unexplained(err, router) {
  const said = err?.error && typeof err.error === 'object' ? err.error : {};
  if (providerEntry(router)?.readsError(400, { error: said }, err?.headers ?? null)) return false;
  return !TOO_LONG.test([err?.message, said.message].filter(Boolean).join(' '));
}

// The chunks of one reply, with a failure inside it thrown as one (Task 2c). The SDK (7.9.0) throws a chunk that carries
// `error` itself, with no status, since the line had already said 200. What it lets through as any other chunk is an error
// on the choice, and `finish_reason: "error"` with nothing beside it (OpenRouter's errors page, read 2026-11-24).
async function* chunksOf(stream, told) {
  try {
    for await (const chunk of stream) {
      const choice = chunk.choices?.[0];
      if (choice?.error || choice?.finish_reason === 'error') {
        // Words that came on the same chunk were still said.
        if (choice.delta?.content) yield { ...chunk, choices: [{ ...choice, finish_reason: null, delta: { content: choice.delta.content } }] };
        const said = choice.error && typeof choice.error === 'object' ? choice.error : null;
        throw Object.assign(new Error(String(said?.message || 'The reply ended in an error.')), said ? { error: said } : {}, chunk.usage ? { usage: readUsage(chunk.usage) } : {});
      }
      yield chunk;
    }
  } catch (err) {
    const { usage, answeredBy: by } = told();
    throw brokenStream(err, { usage: err?.usage ?? usage, answeredBy: by });
  }
}

export async function* streamOpenAICompatible({
  apiKey,
  baseURL,
  headers,
  markCache = /** @type {false | 'root' | 'blocks'} */ (false),
  /** A provider id from registry.js ('openrouter', 'orcarouter'), or undefined (OpenAI itself). */
  router,
  model,
  entry,
  system,
  messages,
  tools,
  effort = 'high',
  maxTokens = 32000,
  signal,
  /** 'strict' routes OpenRouter only to endpoints that keep and train on nothing. */
  privacy = 'standard',
  // The conversation, as this key may be told it (providers/index.js `sessionFor`), or null.
  session = null,
}) {
  // maxRetries: 0 hands all retrying to streamCompletion, which is the layer
  // that knows about the account's other keys. The SDK's own default of 2 would
  // sit through two backoffs on a key already rate limited before this function
  // even returns — so a spare key waits behind the dead one, and a 429 that
  // should have marked a key resting is silently retried away instead.
  const client = new OpenAI({ apiKey, baseURL, defaultHeaders: headers, maxRetries: 0 });
  // Replayed only where the router's entry says it is taken back (OpenRouter's `reasoning_details`).
  const replays = !!providerEntry(router)?.replaysReasoning;

  const params = {
    model,
    messages: toMessages(messages, system, { replayReasoning: replays }),
    stream: true,
    stream_options: { include_usage: true },
    // `max_completion_tokens` is OpenAI's newer spelling; OpenRouter, Ollama,
    // LM Studio and friends still expect `max_tokens`.
    ...(baseURL ? { max_tokens: maxTokens } : { max_completion_tokens: maxTokens }),
  };
  if (tools?.length) {
    params.tools = tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }
  Object.assign(params, reasoningParams({ router, model, entry, effort }));
  const where = `${baseURL || router || 'openai'}|${model}`;
  // `markCache`: how its router is asked to cache (registry.js), OpenRouter's whole-request marker or OrcaRouter's blocks. Blocks are
  // not marked for a model that refused them before (`blocksRefused`); the request as it was before marking is kept, to send again
  // without them should they be refused now.
  const blocks = markCache === 'blocks' && !blocksStillRefused(where);
  const plain = [...params.messages];
  if (markCache === 'root' || blocks) markPromptCache(params, model, { how: blocks ? 'blocks' : 'root', key: typeof session === 'string' ? session : null });
  const marked = blocks && ('prompt_cache_key' in params || params.messages.some((message, i) => message !== plain[i]));
  let unmarked = false;
  Object.assign(params, privacyParams({ router, privacy }));
  // Where its router takes the conversation (registry.js `session`): a field of the body, or a header of this request alone.
  const offered = typeof session === 'string' && session ? providerEntry(router)?.session : null;
  const told = offered && !offered.notFor?.test(String(model)) ? offered : null;
  if (told?.body) params[told.body] = session.slice(0, 256);
  const sending = { signal, ...(told?.header ? { headers: { [told.header]: session.slice(0, 256) } } : {}) };

  // Start where this model last settled, rather than be refused on the way down again (PERF-025).
  const settled = acceptedEffort.get(where);
  if (settled !== undefined) while (effortOf(params) !== settled && rungOf(effortOf(params)) > rungOf(settled) && stepDown(params));
  const asked = effortOf(params);

  let stream;
  let answerHeaders = null;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const answer = await client.chat.completions.create(params, sending).withResponse();
      stream = answer.data;
      answerHeaders = answer.response?.headers ?? null;
      break;
    } catch (err) {
      // A level this model does not take: try one lower rather than fail.
      if (attempt < 3 && refusedEffort(err) && stepDown(params)) continue;
      // Refused as asked, with cache markers in it: once more without them (review I-2). Remembered below if that answers; if it is
      // refused too, the markers were not the cause, and its refusal is the one said.
      if (marked && !unmarked && Number(err?.status) === 400 && unexplained(err, router)) {
        unmarked = true;
        params.messages = plain;
        delete (/** @type {any} */ (params)).prompt_cache_key;
        continue;
      }
      throw err;
    }
  }
  if (effortOf(params) !== asked) acceptedEffort.set(where, effortOf(params));
  if (unmarked) {
    if (!blocksRefused.has(where)) blocksRefused.set(where, Date.now());
    while (blocksRefused.size > 200) blocksRefused.delete(blocksRefused.keys().next().value);
  }

  /** index -> { id, name, args } — tool call arguments arrive as JSON fragments. */
  const pending = new Map();
  let usage = null;
  // Whether usage closed the stream: it came once, and nothing of the reply after it. An upstream that sends it along the
  // way has it whether or not it finished, so there it says nothing (compact.js asks, of a reply given no reason).
  let usageCloses = false;
  let running = false;
  let stopReason = null;
  // Only when tools were offered: without them, markup in a reply is content.
  const filter = tools?.length ? textCallFilter() : null;
  /** OpenRouter's structured reasoning, kept whole so the next step can replay it. */
  const details = [];
  /** The model that actually answered, as the stream names it, with the host and the routing where it says those (answered.js). */
  const said = { model: null, provider: null, metadata: null };
  const wire = providerEntry(router);
  const who = () => answeredBy(model, wire?.answered ? wire.answered(said, (name) => answerHeaders?.get(name) ?? null) : { model: said.model });

  for await (const chunk of chunksOf(stream, () => ({ usage, answeredBy: who() }))) {
    if (!said.model && typeof chunk.model === 'string' && chunk.model) said.model = chunk.model;
    said.provider ??= /** @type {any} */ (chunk).provider ?? null;
    said.metadata ??= /** @type {any} */ (chunk).openrouter_metadata ?? null;
    if (chunk.usage) {
      usage = readUsage(chunk.usage);
      usageCloses = !running;
    }
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) stopReason = choice.finish_reason;

    const delta = /** @type {any} */ (choice.delta || {});
    if (usage && (delta.content || delta.reasoning || delta.reasoning_content || delta.reasoning_details?.length || delta.tool_calls?.length)) {
      running = true;
      usageCloses = false;
    }
    if (delta.content) {
      const text = filter ? filter.push(delta.content) : delta.content;
      if (text) yield { type: 'text', delta: text };
    }
    /**
     * The reasoning trace, on whichever field this provider uses.
     *
     * OpenRouter sends `reasoning`; DeepSeek, and several servers that copy it,
     * send `reasoning_content`. A trace on the second was dropped on the floor,
     * so the card stayed empty for a model that had thought for a minute.
     * `reasoning_details` carries the same words in structured form, and is only
     * read for text when neither plain field came with it — never twice.
     */
    const plain = delta.reasoning || delta.reasoning_content;
    if (plain) yield { type: 'thinking', delta: plain };
    if (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length) {
      mergeDetails(details, delta.reasoning_details);
      if (!plain) {
        const text = delta.reasoning_details.map(detailText).join('');
        if (text) yield { type: 'thinking', delta: text };
      }
    }

    for (const tc of delta.tool_calls || []) {
      const slot = pending.get(tc.index) || { id: '', name: '', args: '' };
      if (tc.id) slot.id = tc.id;
      if (tc.function?.name) {
        slot.name = tc.function.name;
        yield { type: 'tool_call_start', id: slot.id, name: slot.name };
      }
      if (tc.function?.arguments) {
        slot.args += tc.function.arguments;
        // A 60 KB page arrives over a minute or more; without this the only sign
        // of it was a status line that never moved.
        if (slot.name) yield { type: 'tool_call_progress', id: slot.id, name: slot.name, chars: slot.args.length };
      }
      pending.set(tc.index, slot);
    }
  }

  // The SDK ends its iterator quietly on an abort, which everything above would read
  // as the model having finished: half a reply stored as a whole one, unmarked, and
  // reasoning with no words promoted to an answer.
  if (signal?.aborted && stopReason == null) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });

  // Every provider in the table says why a reply ended, and closes it with its usage. One that did neither stopped in the
  // middle: the connection closed cleanly, which nothing above reads as a failure, and half a reply was stored as a whole one.
  if (router && stopReason == null && !usageCloses) throw brokenStream(null, { usage, answeredBy: who() });
  // Filtered, refused: a call in such a reply may not have arrived whole, so none is read out of it.
  const whole = callsMayRun(normaliseStop(stopReason).kind);

  const toolCalls = [...pending.values()].map((slot, i) => {
    let input = {};
    try {
      input = slot.args ? JSON.parse(slot.args) : {};
    } catch {
      /**
       * The arguments never finished arriving, or arrived malformed.
       *
       * This is what a truncated stream looks like from here — and truncation is
       * a first-class `stopReason` in this codebase precisely because it happens.
       * The marker used to be `__unparsed`, written on this line and **read
       * nowhere in the repository**, so the call went on to execute with every
       * declared parameter `undefined` and the tools' own defaults widening it:
       * `resolveInWorkspace(undefined)` is the workspace root, so a cut-off
       * `index_folder` indexed the entire workspace and shipped it to the
       * embedding endpoint.
       *
       * Renamed so the contract is visible, and `executeTool` now refuses it.
       * The raw text travels along so the refusal can quote what arrived, which
       * is the difference between a model that retries correctly and one that
       * tries the same broken call again.
       */
      input = salvageArguments(slot.name, slot.args) ?? { __malformed: String(slot.args ?? '') };
    }
    // Unique, as for calls parsed from text: `call_<name>` twice in one step gave
    // two parallel calls one id, and the second one's row and result were lost.
    return { id: slot.id || `call_${randomUUID().slice(0, 8)}_${i}_${slot.name}`, name: slot.name, input };
  });

  // Withheld text becomes calls when it parses into ones this request offered
  // and the model made no real ones; otherwise it was prose after all.
  const withheld = filter ? filter.rest() : '';
  if (withheld && (whole || !TEXT_CALL_OPEN.test(withheld))) {
    const textCalls = toolCalls.length || !whole ? [] : parseTextCalls(withheld, tools);
    if (textCalls.length) {
      toolCalls.push(...textCalls);
      stopReason = 'tool_calls';
    } else {
      yield { type: 'text', delta: withheld };
    }
  }

  const answered = who();
  yield {
    type: 'done',
    stopReason,
    // `length` and `content_filter` both end a reply that is not finished, and
    // both used to arrive here looking exactly like `stop`.
    stop: normaliseStop(stopReason),
    toolCalls: whole ? toolCalls : [],
    usage: usage || { input: 0, output: 0 },
    ...(usageCloses ? { usageCloses: true } : {}),
    // Which model answered (owner, 2026-11-12: "show which model Auto answered with"), and where, for every provider (Task 2c).
    ...(answered ? { answeredBy: answered } : {}),
    // Stored with the assistant turn and replayed on the next step — see
    // `replayReasoning`. Only where it can be replayed, and only when there is any.
    // Kept under `openrouter`: the key stored turns already carry, and `toMessages` reads.
    ...(replays && details.length && (whole || !toolCalls.length) ? { raw: { openrouter: { reasoningDetails: details } } } : {}),
  };
}

/** Exposed so the suite can assert what the OpenAI wire format is handed. */
export const __testing = { toMessages, readUsage, textCallFilter, parseTextCalls, mergeDetails, acceptedEffort, blocksRefused };

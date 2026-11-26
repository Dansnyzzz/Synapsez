import { randomUUID } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { normaliseStop, callsMayRun, brokenStream } from './stop.js';
import { answeredBy } from './answered.js';
import { googleError } from './googleErrors.js';

/**
 * The effort dial, in Gemini's units.
 *
 * The dial in the interface reached Anthropic (`output_config.effort`) and the
 * reasoning models behind the OpenAI shape (`reasoning_effort`), and reached
 * Gemini not at all: this adapter sent `{ includeThoughts: true }` and nothing
 * else, so a conversation set to "low" thought exactly as hard — and cost
 * exactly as much — as one set to "max". A setting that silently does nothing
 * on a third of the providers is worse than no setting.
 *
 * `thinkingLevel` is the current control. Each rung of the dial tries the levels it may, in order; a model
 * that refuses one is asked the next (`thinkingAttempts`).
 */
// XHIGH and MAX are real levels too (task-2c-addendum.md, H, measured 2026-11-24 with a free key: past validation, though nobody
// has seen either answer yet), and which a model takes is not in order — the 3.x Flash models take MAX and refuse XHIGH. So `max`
// steps down through XHIGH to HIGH, and `xhigh` never reaches MAX: nobody is given, or billed for, more thinking than they asked.
const THINKING_LEVELS = {
  low: ['LOW'],
  // Not every Gemini 3 model takes MEDIUM; HIGH is the nearest every one does.
  medium: ['MEDIUM', 'HIGH'],
  high: ['HIGH'],
  xhigh: ['XHIGH', 'HIGH'],
  max: ['MAX', 'XHIGH', 'HIGH'],
};

/**
 * The same dial as a token budget, for the models that predate `thinkingLevel`.
 *
 * `-latest` is an alias that moves, and Gemini 2.5 answers `thinkingLevel` with
 * a 400 while Gemini 3 still takes a budget — so which of the two a request may
 * carry is not something this code can know ahead of time. 24,576 is the top of
 * every 2.5 model's range. High is a figure too, not `-1` ("decide for
 * yourself"), which could think less than Medium: each step of the dial is at
 * least the one below it (GAP-014). `-1` is kept for the fallback below.
 */
const THINKING_BUDGET = { low: 1024, medium: 8192, high: 16_384, xhigh: 24_576, max: 24_576 };

/**
 * What to try, in order, until the model takes one: the levels the person's
 * setting may be sent as (`THINKING_LEVELS`); the budget form for an older
 * model; and finally no setting at all, which is still a working turn.
 */
export function thinkingAttempts(effort) {
  const levels = THINKING_LEVELS[effort] || THINKING_LEVELS.high;
  /** @type {Record<string, any>[]} */
  const attempts = levels.map((thinkingLevel) => ({ thinkingLevel }));
  attempts.push({ thinkingBudget: THINKING_BUDGET[effort] ?? -1 });
  if ((THINKING_BUDGET[effort] ?? -1) !== -1) attempts.push({ thinkingBudget: -1 });
  attempts.push({});
  return attempts;
}

// What each model took and refused of those forms, for the life of the instance (addendum H), so a turn starts where the model
// last settled rather than spending a refused request to get there: on the free tier that is one of twenty a day. By model, as
// `acceptedEffort` is in openaiCompatible.js: a form is the model's to take or refuse, whatever key asks. Bounded, the oldest
// forgotten first. Each refusal, and the form taken, keeps the moment it was first seen, and is forgotten a day after that however
// often the model is used since: an alias such as `-latest` moves (review I-1). A request where every form was refused teaches
// nothing: a refusal is kept only once a later form of the same request was taken.
const thinkingSeen = new Map();
const SEEN_MAX = 200;
const SEEN_MS = 24 * 3_600_000;
// A form as one word, and its kind: a level, a budget or nothing; a model that took a later kind has refused the earlier.
const formOf = (attempt) => ('thinkingLevel' in attempt ? `level:${attempt.thinkingLevel}` : 'thinkingBudget' in attempt ? `budget:${attempt.thinkingBudget}` : 'none');
const KIND_RANK = { level: 0, budget: 1, none: 2 };
const rankOf = (form) => KIND_RANK[form.split(':')[0]];

function seenOf(model, now = Date.now()) {
  const seen = thinkingSeen.get(model);
  if (!seen) return null;
  for (const [form, at] of seen.refused) if (now - at > SEEN_MS) seen.refused.delete(form);
  if (seen.took && now - seen.took.at > SEEN_MS) seen.took = null;
  if (!seen.took && !seen.refused.size) {
    thinkingSeen.delete(model);
    return null;
  }
  return seen;
}

// What one request learned: the form the model took, and the ones it refused before it. Neither moment is moved by a later use.
function noteThinking(model, took, refused = [], now = Date.now()) {
  const seen = seenOf(model, now) ?? { took: null, refused: new Map() };
  for (const form of refused) if (!seen.refused.has(form)) seen.refused.set(form, now);
  // The moment is the kind's (a level, a budget, none): a model asked at high and medium in turn takes two budgets, and its floor
  // still goes a day after it was first set (review N-2).
  if (!seen.took || rankOf(seen.took.form) !== rankOf(took)) seen.took = { form: took, at: now };
  else seen.took.form = took;
  thinkingSeen.delete(model);
  thinkingSeen.set(model, seen);
  while (thinkingSeen.size > SEEN_MAX) thinkingSeen.delete(thinkingSeen.keys().next().value);
}

// The forms to try for this model now: none it refused, and no earlier kind than the one it took.
export function thinkingFor(model, effort, now = Date.now()) {
  const all = thinkingAttempts(effort);
  const seen = seenOf(String(model), now);
  if (!seen) return all;
  const floor = seen.took ? rankOf(seen.took.form) : 0;
  const left = all.filter((attempt) => !seen.refused.has(formOf(attempt)) && rankOf(formOf(attempt)) >= floor);
  return left.length ? left : [{}];
}

// Only Google refusing the thinking setting moves to the next form: a 400 whose words are about it (the two refusals in addendum
// H, word for word: "Thinking level XHIGH is not supported for this model…", and "Invalid value at
// 'generation_config.thinking_config.thinking_level' …"). A 503 or a 429 is the answer, and goes straight back.
const ABOUT_THINKING = /\bthinking\b|thinking_?(?:config|level|budget)|thinking(?:Config|Level|Budget)/i;
export function refusedThinking(err) {
  const said = googleError(err);
  const status = Number(err?.status) || Number(said?.code) || 0;
  if (status ? status !== 400 : said?.status !== 'INVALID_ARGUMENT') return false;
  return ABOUT_THINKING.test(String(said?.message ?? err?.message ?? ''));
}

/**
 * What one `usageMetadata` block is worth.
 *
 * `cachedContentTokenCount` is a subset of `promptTokenCount`, exactly as the
 * Anthropic cache figures are a subset of the prompt there — so it rides
 * alongside the total rather than being netted out of it, and `estimateCost`
 * can charge it at the cached rate instead of the full one.
 *
 * `thoughtsTokenCount` is billed as output and is *not* included in
 * `candidatesTokenCount`, so it has to be added rather than assumed.
 */
function readUsage(meta) {
  if (!meta) return null;
  return {
    input: meta.promptTokenCount || 0,
    output: (meta.candidatesTokenCount || 0) + (meta.thoughtsTokenCount || 0),
    cacheRead: meta.cachedContentTokenCount || 0,
    reasoning: meta.thoughtsTokenCount || 0,
  };
}

/** Gemini accepts an OpenAPI subset — unknown JSON Schema keywords are rejected. */
function toGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const allowed = ['type', 'description', 'enum', 'items', 'properties', 'required', 'nullable', 'format'];
  const out = {};
  for (const key of allowed) {
    if (!(key in schema)) continue;
    if (key === 'properties') {
      out.properties = Object.fromEntries(
        Object.entries(schema.properties).map(([k, v]) => [k, toGeminiSchema(v)]),
      );
    } else if (key === 'items') {
      out.items = toGeminiSchema(schema.items);
    } else {
      out[key] = schema[key];
    }
  }
  return out;
}

/**
 * Attachments, in Gemini's shape.
 *
 * `inlineData` covers images and PDFs alike — Gemini reads a PDF directly, so
 * there is nothing special to do for it beyond passing the right mime type.
 */
function attachmentParts(parts) {
  const out = [];
  for (const part of parts) {
    if (part.type === 'text') out.push({ text: part.text });
    else if (part.type === 'image' || part.type === 'audio' || part.type === 'video') out.push({ inlineData: { mimeType: part.mime, data: part.data } });
    else if (part.type === 'document') {
      out.push({ inlineData: { mimeType: 'application/pdf', data: part.data } });
    }
  }
  return out;
}

function toContents(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'user') {
      const parts = [...attachmentParts(m.parts || [])];
      if (m.text) parts.push({ text: m.text });
      out.push({ role: 'user', parts: parts.length ? parts : [{ text: '' }] });
    } else if (m.role === 'assistant') {
      const parts = [];
      if (m.text) parts.push({ text: m.text });
      for (const c of m.toolCalls || []) {
        // The signature goes back exactly as it came. Gemini 3 treats it as
        // part of the call: without it, tool use is explicitly degraded and the
        // API says so on every turn that replays one.
        parts.push({
          functionCall: { name: c.name, args: c.input ?? {} },
          ...(c.signature ? { thoughtSignature: c.signature } : {}),
        });
      }
      if (parts.length) out.push({ role: 'model', parts });
    } else if (m.role === 'tool') {
      out.push({
        role: 'user',
        parts: (m.results || []).map((r) => ({
          functionResponse: {
            name: r.name,
            response: r.isError ? { error: String(r.content ?? '') } : { result: String(r.content ?? '') },
          },
        })),
      });
    }
  }
  return out;
}

export async function* streamGoogle({
  apiKey,
  model,
  entry,
  system,
  messages,
  tools,
  effort = 'high',
  maxTokens = 32000,
  signal,
}) {
  const ai = new GoogleGenAI({ apiKey });

  const config = {
    maxOutputTokens: maxTokens,
    ...(system ? { systemInstruction: system } : {}),
    ...(tools?.length
      ? {
          tools: [
            {
              functionDeclarations: tools.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: toGeminiSchema(t.parameters),
              })),
            },
          ],
        }
      : {}),
    /**
     * Reasoning is shown live in the interface, so ask for the summaries; and
     * ask for the depth the user actually chose.
     *
     * `thinkingLevel` is opt-out per catalogue entry for the same reason
     * `effort` is on the Anthropic side — an older model rejects the field
     * outright, and a rejected request is a worse outcome than an unhonoured
     * dial.
     */
    thinkingConfig: { includeThoughts: true },
    abortSignal: signal,
  };

  const contents = toContents(messages);
  const attempts = entry?.effort === false ? [{}] : thinkingFor(model, effort);
  let stream;
  // The forms this request has had refused so far: kept only if a later one is taken.
  const refusedHere = [];
  for (const [i, attempt] of attempts.entries()) {
    config.thinkingConfig = { includeThoughts: true, ...attempt };
    try {
      stream = await ai.models.generateContentStream({ model, contents, config });
      if (entry?.effort !== false) noteThinking(String(model), formOf(attempt), refusedHere);
      break;
    } catch (err) {
      // Only a refusal of the thinking setting moves to the next form; anything
      // else — a bad key, a quota, a busy model — is the real answer and goes straight back.
      if (!refusedThinking(err)) throw err;
      refusedHere.push(formOf(attempt));
      if (i === attempts.length - 1) throw err;
    }
  }

  const toolCalls = [];
  let usage = null;
  let stopReason = null;
  /** The most recent thought signature seen, for the call it belongs to. */
  let signature = null;
  /** The model behind the name asked for: "-latest" is whichever it is today (answered.js). */
  let version = null;
  const who = () => answeredBy(model, { model: version });

  for await (const chunk of chunksOf(stream, () => ({ usage, answeredBy: who() }))) {
    version ??= chunk.modelVersion ?? null;
    const candidate = chunk.candidates?.[0];
    if (candidate?.finishReason) stopReason = candidate.finishReason;
    // The message itself blocked: no candidate, and so no finish reason. Read as a dropped stream, it was asked for again
    // and blocked again (Task 2c).
    else if (!candidate && !stopReason && chunk.promptFeedback?.blockReason) stopReason = 'PROMPT_BLOCKED';
    if (chunk.usageMetadata) usage = readUsage(chunk.usageMetadata);

    for (const part of candidate?.content?.parts || []) {
      /**
       * The signature Gemini expects to see again.
       *
       * From Gemini 3 on, a part carrying a function call also carries a
       * `thoughtSignature` — an opaque token standing for the reasoning that
       * produced the call. Send the call back on the next turn without it and
       * the API says so: *"Function call is missing a thought_signature in
       * functionCall parts. This is required for tools to work correctly."*
       * The turn still completes, which is what makes it easy to miss, and the
       * model works from a redacted version of its own reasoning.
       *
       * It arrives on the same part as the call, but not always in the same
       * chunk of the stream, so the last one seen is carried forward.
       */
      if (part.thoughtSignature) signature = part.thoughtSignature;

      if (part.text) {
        // Gemini marks summarised reasoning with `thought: true` on the part.
        yield part.thought ? { type: 'thinking', delta: part.text } : { type: 'text', delta: part.text };
      }
      if (part.functionCall) {
        // Unique per step: `gcall_0_<tool>` came back on every step, so a row on
        // screen took a later call's result for its own (code review, 2026-10-25).
        const id = part.functionCall.id || `gcall_${randomUUID().slice(0, 8)}_${toolCalls.length}_${part.functionCall.name}`;
        toolCalls.push({
          id,
          name: part.functionCall.name,
          input: part.functionCall.args ?? {},
          // Stored with the call, so it survives into the database and comes
          // back on the resumed turn as well as on the next step.
          ...(part.thoughtSignature || signature ? { signature: part.thoughtSignature || signature } : {}),
        });
        signature = null;
        yield { type: 'tool_call_start', id, name: part.functionCall.name };
      }
    }
  }

  if (signal?.aborted && stopReason == null) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  // "If empty, the model has not stopped generating the tokens" (its SDK's types). So without a reason the stream was lost —
  // or failed inside: the SDK (2.20.0) drops an `error` sent as one of the stream's own events, and says nothing.
  if (stopReason == null) throw brokenStream(null, { usage, answeredBy: who() });
  const stop = normaliseStop(stopReason);
  // Broken off by Google itself, or a call the model got wrong. Not asked for again here: on the free tier each request is
  // one of twenty a day, and Continue is one press.
  if (stop.kind === 'cut_off' || stop.kind === 'tool_broken') throw brokenStream(null, { ended: stop.kind, usage, answeredBy: who() });

  const answered = who();
  yield {
    type: 'done',
    stopReason,
    // `SAFETY`, `RECITATION` and `MAX_TOKENS` all end a reply early, and all
    // three used to reach the browser looking like a finished answer.
    stop,
    toolCalls: callsMayRun(stop.kind) ? toolCalls : [],
    usage: usage || { input: 0, output: 0 },
    ...(answered ? { answeredBy: answered } : {}),
  };
}

// The reply's chunks, with a failure after it was accepted marked as one (Task 2c): the SDK throws what it can see of it.
// `told`: what the reply had said of itself by then.
async function* chunksOf(stream, told) {
  try {
    yield* stream;
  } catch (err) {
    throw brokenStream(err, told());
  }
}

/** Exposed so the suite can assert what Gemini is actually handed. */
export const __testing = { toContents, readUsage, THINKING_LEVELS, thinkingSeen, SEEN_MAX, noteThinking };

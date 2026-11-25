import Anthropic from '@anthropic-ai/sdk';
import { normaliseStop, refusalDetail, callsMayRun, brokenStream } from './stop.js';
import { answeredBy } from './answered.js';
import { EFFORTS } from './openaiCompatible.js';

// The level each model last took after refusing a higher one, for the life of
// the instance; null when it took none (PERF-025). See the step-down below.
/** @type {Map<string, string | null>} */
const acceptedEffort = new Map();

/**
 * Anthropic adapter.
 *
 * Assistant turns keep their original content blocks in `msg.raw.anthropic` and
 * are replayed verbatim. Thinking blocks carry a signature the API validates, so
 * rebuilding them from plain text would either lose the reasoning or 400.
 */

/**
 * Attachments, in Anthropic's shape.
 *
 * Images and PDFs both go native here — Claude reads a PDF as a document rather
 * than needing it flattened to text first, which is the whole reason to send it
 * as one.
 */
function attachmentBlocks(parts) {
  const blocks = [];
  for (const part of parts) {
    if (part.type === 'text') blocks.push({ type: 'text', text: part.text });
    else if (part.type === 'image') {
      blocks.push({
        type: 'image',
        source: { type: 'base64', media_type: part.mime, data: part.data },
      });
    } else if (part.type === 'document') {
      blocks.push({
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: part.data },
        title: part.name,
      });
    }
  }
  return blocks;
}

/**
 * Mark where the reusable part of the conversation ends.
 *
 * `system` already carries a breakpoint, so the tools and the system prompt are
 * cached — but the transcript was not, and the transcript is the part that grows.
 * A conversation twenty turns in re-sent every one of those turns at full price
 * on every step of every turn, which on an agentic loop is the largest single
 * cost in the app.
 *
 * The breakpoint goes on the **second-to-last** message rather than the last one.
 * That is the whole trick: the last message is what is new this turn, so a cache
 * written through it could never be read. Written one message back, the cache
 * this turn writes is the prefix the next turn reads.
 *
 * Nothing is mutated in place. Assistant turns are replayed from
 * `m.raw.anthropic`, which is the array held in the database — writing a
 * `cache_control` into it would persist a wire detail into stored history and
 * then send it again next turn in the wrong place.
 *
 * Below Anthropic's minimum cacheable prefix the breakpoint is simply ignored,
 * so there is nothing to guard against on a short conversation.
 */
function withCachePoint(out) {
  if (out.length < 2) return out;

  const at = out.length - 2;
  const blocks = out[at]?.content;
  if (!Array.isArray(blocks) || !blocks.length) return out;

  const copy = [...out];
  const last = blocks[blocks.length - 1];
  copy[at] = {
    ...out[at],
    content: [...blocks.slice(0, -1), { ...last, cache_control: { type: 'ephemeral' } }],
  };
  return copy;
}

// Claude's own record of a turn as it may be sent back, or null for one that has to be built from its words. Every `tool_use`
// needs its result, and only the calls the turn kept have one: a reply that ended early keeps none of its calls (stop.js), and
// a record that still held one is refused with a 400 on every turn after it (1.36.0, Task 2c, review I-1). So it is put right
// on the way out, for the conversations already stored that way. A turn may not end in thinking.
function replayable(m) {
  const blocks = m.raw?.anthropic;
  if (!Array.isArray(blocks) || !blocks.length) return null;
  const kept = new Set((m.toolCalls || []).map((call) => call.id));
  const sent = blocks.filter((block) => block?.type !== 'tool_use' || kept.has(block.id));
  if (sent.length === blocks.length) return blocks;
  while (sent.length && /^(?:redacted_)?thinking$/.test(sent[sent.length - 1]?.type)) sent.pop();
  return sent.length ? sent : null;
}

function toMessages(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'user') {
      // Files first, then the words about them: the question reads better after
      // the thing it is about, and it is the order a person would hand them over.
      const content = [...attachmentBlocks(m.parts || []), { type: 'text', text: m.text || '' }];
      out.push({ role: 'user', content: content.filter((b) => b.type !== 'text' || b.text) });
    } else if (m.role === 'assistant') {
      const record = replayable(m);
      if (record) {
        out.push({ role: 'assistant', content: record });
      } else {
        const content = [];
        if (m.text) content.push({ type: 'text', text: m.text });
        for (const call of m.toolCalls || []) {
          content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input ?? {} });
        }
        if (content.length) out.push({ role: 'assistant', content });
      }
    } else if (m.role === 'tool') {
      // Every tool_result for one assistant turn must arrive in a single user
      // message, or Claude learns to stop making parallel tool calls.
      out.push({
        role: 'user',
        content: (m.results || []).map((r) => ({
          type: 'tool_result',
          tool_use_id: r.toolCallId,
          content: String(r.content ?? ''),
          ...(r.isError ? { is_error: true } : {}),
        })),
      });
    }
  }
  return out;
}

export async function* streamAnthropic({
  apiKey,
  baseURL,
  model,
  entry,
  system,
  messages,
  tools,
  effort = 'high',
  maxTokens = 32000,
  signal,
}) {
  // maxRetries: 0 for the same reason as the OpenAI adapter — streamCompletion
  // owns retrying, because it is the layer that can move to another key rather
  // than backing off on this one. The SDK default of 2 would double the wait on
  // a limited key and hide the 429 that should have rested it.
  const client = new Anthropic({ apiKey, maxRetries: 0, ...(baseURL ? { baseURL } : {}) });

  /** @type {any} Grown below: effort, thinking, and a stepped-down effort on retry. */
  const params = {
    model,
    max_tokens: maxTokens,
    messages: withCachePoint(toMessages(messages)),
    ...(system ? { system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] } : {}),
    ...(tools?.length
      ? {
          tools: tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.parameters,
            /**
             * Make the provider enforce the schema we already wrote.
             *
             * "Guarantees schema validation on tool names and inputs", in the
             * SDK's own words. Without it a malformed `input` — a missing
             * required field, a string where a number belongs, a tool name that
             * does not exist — arrives at `executeTool`, which then has to fail
             * it and spend a step telling the model so. This app hands those
             * inputs to a shell and a filesystem on somebody's real machine, so
             * the argument for validating at the edge rather than at the far end
             * is stronger here than in most places.
             */
            strict: true,
          })),
        }
      : {}),
  };
  // Older models reject `effort` and adaptive thinking outright, so both are
  // opt-out per catalogue entry rather than sent unconditionally.
  if (entry?.effort !== false) {
    // A stored value from before the dial was validated is read as the default,
    // not forwarded for the API to refuse on every turn.
    params.output_config = { effort: EFFORTS.includes(effort) ? effort : 'high' };
  }
  // Reasoning is surfaced live in the UI, so opt in to summaries explicitly —
  // the default returns thinking blocks with empty text.
  if (entry?.thinking !== false) {
    params.thinking = { type: 'adaptive', display: 'summarized' };
  }

  /**
   * A level this model does not take is stepped down, not fatal.
   *
   * The SDK lists five levels; not every model accepts all five, and the dial
   * is the account's, not the model's. `max → xhigh → high`, then the setting is
   * dropped — but only while nothing has reached the screen yet, since a stream
   * that already spoke cannot be taken back and replayed.
   */
  let stream;
  let spoke = false;
  const lower = { max: 'xhigh', xhigh: 'high' };
  // Where this model last settled, so the refusals on the way down are paid once per instance (PERF-025).
  const settledAt = acceptedEffort.get(model);
  if (settledAt !== undefined && params.output_config?.effort) {
    while (params.output_config && params.output_config.effort !== settledAt && lower[params.output_config.effort] !== undefined) {
      params.output_config = { ...params.output_config, effort: lower[params.output_config.effort] };
    }
    if (settledAt === null) delete params.output_config;
  }
  const askedLevel = params.output_config?.effort ?? null;
  for (let attempt = 0; ; attempt += 1) {
    stream = client.messages.stream(params, { signal });
    try {
      yield* relay(stream, () => {
        spoke = true;
      });
      break;
    } catch (err) {
      const aboutEffort = Number(err?.status) === 400 && /effort|thinking|output_config/i.test(String(err?.message || ''));
      if (spoke || attempt >= 3 || !aboutEffort || !params.output_config?.effort) throw signal?.aborted ? err : broken(err, stream.currentMessage, spoke);
      const next = lower[params.output_config.effort];
      if (next) params.output_config = { ...params.output_config, effort: next };
      else delete params.output_config;
    }
  }
  if ((params.output_config?.effort ?? null) !== askedLevel) acceptedEffort.set(model, params.output_config?.effort ?? null);

  // The same failure, where the reader was behind when it came: the SDK's iterator just ends, and this is where it is thrown.
  const final = await stream.finalMessage().catch((err) => {
    throw signal?.aborted ? err : broken(err, stream.currentMessage, spoke);
  });
  yield* finish(final, model);
}

/** The live half: every event of one attempt, translated. */
async function* relay(stream, onFirst) {
  const blockTypes = new Map();
  // index -> { id, name, chars }, so a long call's arguments can be seen arriving.
  const calls = new Map();
  let first = true;
  for await (const event of stream) {
    if (first) {
      first = false;
      onFirst();
    }
    if (event.type === 'content_block_start') {
      blockTypes.set(event.index, event.content_block.type);
      if (event.content_block.type === 'tool_use') {
        calls.set(event.index, { id: event.content_block.id, name: event.content_block.name, chars: 0 });
        yield { type: 'tool_call_start', id: event.content_block.id, name: event.content_block.name };
      }
    } else if (event.type === 'content_block_delta') {
      if (event.delta.type === 'text_delta') yield { type: 'text', delta: event.delta.text };
      else if (event.delta.type === 'thinking_delta') yield { type: 'thinking', delta: event.delta.thinking };
      else if (event.delta.type === 'input_json_delta') {
        const call = calls.get(event.index);
        if (call) {
          call.chars += String(event.delta.partial_json || '').length;
          yield { type: 'tool_call_progress', id: call.id, name: call.name, chars: call.chars };
        }
      }
    }
  }
}

// What failed inside a reply: after its first event, or as one, which carries a body and no status (the SDK, 0.123).
function broken(err, message, spoke) {
  const inside = spoke || (err?.status == null && !!err?.error);
  return inside ? brokenStream(withStated(err, message)) : err;
}

// What a reply that broke off had said it cost (Task 2c, review I-5): its first event states what it was sent, and the one that
// closes it what it wrote. Broken off before that, what it wrote is worked out from the words that came. Nothing, before the first.
function withStated(err, message) {
  const written = (message?.content || []).reduce((total, block) => total + String(block.text || block.thinking || (block.type === 'tool_use' ? JSON.stringify(block.input ?? {}) : '')).length, 0);
  if (!written || !message.usage || err?.usage) return err;
  const usage = usageOf(message.usage);
  return Object.assign(err, { usage: message.stop_reason ? usage : { ...usage, output: Math.max(usage.output, Math.ceil(written / 4)) } });
}

/** The closing half: the finished message as a `done` event. */
async function* finish(final, model) {
  const stop = normaliseStop(final.stop_reason, refusalDetail(final.stop_details));
  const whole = callsMayRun(stop.kind);
  const called = final.content.filter((b) => b.type === 'tool_use');
  const toolCalls = whole ? called.map((b) => ({ id: b.id, name: b.name, input: b.input ?? {} })) : [];

  const answered = answeredBy(model, { model: final.model });
  yield {
    type: 'done',
    stopReason: final.stop_reason,
    /**
     * Why it stopped, in words somebody can act on.
     *
     * `stop_details` is populated only when `stop_reason` is `refusal` and is
     * null for every other outcome, so it is read through a guard rather than
     * trusted — see `refusalDetail`. A refusal arrives as HTTP 200 with no
     * content at all, which is precisely why it has to be said out loud: the
     * turn otherwise "succeeds" and leaves an empty message on screen.
     */
    stop,
    ...(answered ? { answeredBy: answered } : {}),
    toolCalls,
    // Its record goes with its calls: one that holds a call nothing will answer cannot be sent back.
    ...(whole || !called.length ? { raw: { anthropic: final.content } } : {}),
    usage: usageOf(final.usage),
  };
}

/**
 * `input` stays the **whole** prompt, cached parts included, because that is
 * what the context gauge and the compaction trigger read: how much of the
 * window this turn actually occupied. Netting the cache off here would make
 * a long conversation look like it had room it does not have.
 *
 * The two cached figures ride alongside as subsets of it, so pricing can
 * take them at their real rates — a cache read costs about a tenth of an
 * input token and a cache write about a quarter more. They used to be summed
 * into `input` and left there, and `estimateCost` then charged the full rate
 * for all of it: on a well-cached agentic conversation the usage page
 * reported several times what the turn had really cost.
 */
function usageOf(usage) {
  return {
    input: (usage?.input_tokens || 0) + (usage?.cache_read_input_tokens || 0) + (usage?.cache_creation_input_tokens || 0),
    output: usage?.output_tokens || 0,
    cacheRead: usage?.cache_read_input_tokens || 0,
    cacheWrite: usage?.cache_creation_input_tokens || 0,
  };
}

/** Exposed so the suite can assert what Claude is actually handed. */
export const __testing = { toMessages, withCachePoint };

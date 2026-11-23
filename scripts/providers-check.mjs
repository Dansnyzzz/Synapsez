#!/usr/bin/env node
// Runcrate, CoArena and Kilo, checked against the real services (1.36.0, Task 2).
//
// Their entries in server/providers/registry.js (and their facts in public/js/provider-facts.js)
// were built from their public docs, read 2026-11-23, and every fact not yet seen live is marked
// "from docs, unconfirmed". This asks each service, with a real key, the five things the docs
// left open, and prints for each fact either CONFIRMED or exactly what to change and where:
//   1. its model list: whether it needs a key, how its rows read, and which models it marks free;
//   2. one streamed answer from a free model, its chunks counted, stopped at 200 tokens;
//   3. one tool call with a trivial tool;
//   4. a refused request (a model that does not exist), and the shape of its error body;
//   5. the key's shape: its length, its first three characters and its dots — never the key.
//
//   node --env-file="D:/AI remote/.env" scripts/providers-check.mjs           all three
//   node --env-file="D:/AI remote/.env" scripts/providers-check.mjs kilo      one
//
// Keys are read from RUNCRATE_API_KEY, COARENA_API_KEY and KILO_API_KEY. Nothing is written to
// disk, and nothing printed holds a key: every line passes through `clean`, which takes out the
// key itself and anything shaped like one. A provider whose key is not set is skipped.

import { providerEntry } from '../server/providers/registry.js';
import { FACT_OF } from '../public/js/provider-facts.js';

const PROVIDERS = ['runcrate', 'coarena', 'kilo'];
const asked = process.argv.slice(2).filter((arg) => PROVIDERS.includes(arg));
const TIMEOUT_MS = 45_000;
const TOOL = { type: 'function', function: { name: 'get_time', description: 'The current time in a time zone.', parameters: { type: 'object', properties: { zone: { type: 'string', description: 'An IANA zone, such as UTC' } }, required: ['zone'] } } };

let keyNow = '';
// Anything printed passes through here: the key, and anything shaped like a key, never leave.
const clean = (text) =>
  String(text ?? '')
    .split(keyNow || '\u0000')
    .join('[key]')
    .replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g, '[jwt]')
    .replace(/\b(?:rc_live|sk-[a-z-]*|sk)_?[A-Za-z0-9_-]{12,}\b/g, '[key-like]');
const say = (line = '') => console.log(clean(line));
const results = [];
const verdict = (id, step, ok, saw) => {
  results.push({ id, step, ok });
  say(`  ${ok ? 'PASS' : 'FAIL'}  ${step} — ${saw}`);
};
const change = (where, what) => say(`        → CHANGE ${where}: ${what}`);
const confirmed = (where, what) => say(`        → CONFIRMED ${where}: ${what}`);

// One request; the parsed body when it is JSON, and the headers worth reading for limits.
async function ask(url, { method = 'GET', key = null, body = null } = {}) {
  const headers = { Accept: 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
  const started = Date.now();
  try {
    const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON: the text is kept */
    }
    return { status: res.status, headers: res.headers, json, text, ms: Date.now() - started };
  } catch (err) {
    return { status: 0, headers: new Headers(), json: null, text: '', error: String(err?.message || err), ms: Date.now() - started };
  }
}

// The headers a limit is read from (registry.js `statedWait`), whatever the provider sends.
const limitHeaders = (headers) => [...headers.entries()].filter(([name]) => /ratelimit|retry-after|x-rate|quota/i.test(name)).map(([name, value]) => `${name}: ${value}`);

// A body's shape: its keys, and the values of the fields a reader branches on — never the whole body.
function shapeOfError(json, text) {
  if (!json) return `not JSON (${clean(text).slice(0, 120)})`;
  const inner = json.error && typeof json.error === 'object' ? json.error : null;
  const parts = [`top-level keys: ${Object.keys(json).join(', ') || '(none)'}`];
  if (inner) parts.push(`error keys: ${Object.keys(inner).join(', ')}`);
  const where = inner || json;
  for (const field of ['code', 'type', 'status']) if (where[field] != null) parts.push(`${field}=${JSON.stringify(where[field])}`);
  if (where.metadata) parts.push(`metadata keys: ${Object.keys(where.metadata).join(', ')}`);
  const message = typeof where.message === 'string' ? where.message : typeof json.error === 'string' ? json.error : json.detail;
  if (message) parts.push(`message: "${clean(message).slice(0, 160)}"`);
  return parts.join('; ');
}

// A streamed request, read as the app reads one: content deltas, tool-call deltas, usage.
async function stream(url, key, body) {
  const started = Date.now();
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify({ ...body, stream: true }), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    return { status: 0, error: String(err?.message || err) };
  }
  const out = { status: res.status, headers: res.headers, chunks: 0, deltas: 0, text: '', tools: new Map(), finish: null, usage: null, done: false, ms: 0, errorBody: null };
  if (!res.ok) {
    const text = await res.text();
    try {
      out.errorBody = JSON.parse(text);
    } catch {
      out.errorBody = { raw: text.slice(0, 200) };
    }
    out.ms = Date.now() - started;
    return out;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') {
        out.done = true;
        continue;
      }
      let chunk;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      out.chunks += 1;
      if (chunk.usage) out.usage = chunk.usage;
      if (chunk.error) out.errorBody = chunk;
      const choice = chunk.choices?.[0];
      if (choice?.finish_reason) out.finish = choice.finish_reason;
      const delta = choice?.delta || {};
      if (typeof delta.content === 'string' && delta.content) {
        out.deltas += 1;
        out.text += delta.content;
      }
      for (const call of delta.tool_calls || []) {
        const held = out.tools.get(call.index ?? 0) || { name: '', args: '' };
        if (call.function?.name) held.name = call.function.name;
        if (call.function?.arguments) held.args += call.function.arguments;
        out.tools.set(call.index ?? 0, held);
      }
    }
  }
  out.ms = Date.now() - started;
  return out;
}

// A row's price, per token as OpenRouter's lists give it, or null when the row says none.
function priceOf(row) {
  const p = row?.pricing;
  if (!p || typeof p !== 'object') return null;
  const n = (value) => (value == null || value === '' ? null : Number(value));
  return { prompt: n(p.prompt), completion: n(p.completion), request: n(p.request) };
}
// What the app's normalise reads a row's price as, per million (models.js), for the entry's isFree.
function asTheAppReads(row) {
  const price = priceOf(row);
  let priceIn = price?.prompt == null || !Number.isFinite(price.prompt) ? null : price.prompt * 1e6;
  let priceOut = price?.completion == null || !Number.isFinite(price.completion) ? null : price.completion * 1e6;
  if (priceIn == null && priceOut == null && price?.request === 0) {
    priceIn = 0;
    priceOut = 0;
  }
  return { id: row.id, priceIn, priceOut };
}
// What the provider's own row says about being free, in any of the ways a list might.
const ownFreeMark = (row) => {
  const price = priceOf(row);
  const marks = [];
  if (price && price.prompt === 0 && price.completion === 0) marks.push('price 0');
  if (price?.request === 0) marks.push('request price 0');
  if (/:free$|-free$|\/free$/i.test(row.id)) marks.push('id says free');
  for (const field of ['free', 'is_free', 'isFree']) if (row[field] === true) marks.push(`${field}: true`);
  for (const field of ['tags', 'labels', 'categories']) if (Array.isArray(row[field]) && row[field].some((tag) => /free/i.test(String(tag)))) marks.push(`${field} has free`);
  if (row.tier && /free/i.test(String(row.tier))) marks.push(`tier ${row.tier}`);
  return marks;
};

async function check(id) {
  const entry = providerEntry(id);
  const fact = FACT_OF.get(id);
  const key = String(process.env[entry.envKey] || '').trim();
  say(`\n== ${entry.label} (${entry.baseURL}) ==`);
  if (!key) {
    say(`  SKIP  ${entry.envKey} is not set — add it to the .env this is run with.`);
    results.push({ id, step: 'key', ok: null });
    return;
  }
  keyNow = key;

  // 5 first: the key's shape needs no request.
  {
    const dots = (key.match(/\./g) || []).length;
    const fits = fact.keyShape ? fact.keyShape.test(key) : null;
    verdict(id, '5. key shape', fits !== false, `length ${key.length}, starts "${key.slice(0, 3)}", ${dots} dot(s), fits the table's shape: ${fits === null ? 'no shape stated' : fits ? 'yes' : 'NO'}`);
    if (id === 'runcrate') {
      if (key.startsWith('rc_live_') && fits) confirmed('provider-facts.js runcrate keyShape', 'keys start rc_live_; strictKeyShape may become true in registry.js once a second key agrees');
      else change('provider-facts.js runcrate keyHint/keyShape', `this key does not start rc_live_ (starts "${key.slice(0, 3)}"): widen the shape, and keep strictKeyShape false`);
    } else if (id === 'kilo') {
      if (fits && dots === 2) confirmed('provider-facts.js kilo keyShape', 'the key is a JWT (three parts); strictKeyShape may become true once a second key agrees');
      else change('provider-facts.js kilo keyHint/keyShape', `not a three-part JWT (${dots} dots): replace the JWT shape with what this key is`);
    } else {
      const prefix = /^([A-Za-z]+[_-])/.exec(key)?.[1];
      if (prefix) change('provider-facts.js coarena keyHint/keyShape', `the key begins "${prefix}" (length ${key.length}): if a second key agrees, set keyHint "${prefix}…" and keyShape /^${prefix.replace(/[-]/g, '\\-')}\\S{8,}$/`);
      else say(`        → NOTE coarena keyShape stays null: the key has no recognisable prefix`);
    }
  }

  // 1. The list: without a key, with a wrong one, with the real one.
  let rows = [];
  {
    const url = `${entry.baseURL}${entry.models.path}`;
    const open = await ask(url);
    const wrong = await ask(url, { key: `${id}-providers-check-not-a-key-0000000000` });
    const real = await ask(url, { key });
    rows = Array.isArray(real.json?.data) ? real.json.data : Array.isArray(real.json) ? real.json : [];
    verdict(id, '1. model list', real.status === 200 && rows.length > 0, `GET ${entry.models.path}: no key → ${open.status}, a wrong key → ${wrong.status}, the key → ${real.status} with ${rows.length} rows (${real.ms} ms)${real.json && !Array.isArray(real.json?.data) ? `; body keys: ${Object.keys(real.json).join(', ')}` : ''}`);
    const needsKey = open.status === 401 || open.status === 403;
    if (open.status === 200 && Array.isArray(open.json?.data)) (entry.models.needsKey ? change : confirmed)(`registry.js ${id} models.needsKey`, entry.models.needsKey ? 'the list answers without a key: set needsKey: false' : 'the list answers without a key');
    else if (needsKey) (entry.models.needsKey ? confirmed : change)(`registry.js ${id} models.needsKey`, entry.models.needsKey ? `the list needs a key (${open.status})` : `the list needs a key (${open.status}): set needsKey: true`);
    else say(`        → NOTE ${id} list without a key answered ${open.status}: look at it before changing needsKey`);
    if (wrong.status === 401 || wrong.status === 403) confirmed(`registry.js ${id} checkKey`, `a wrong key is refused on the list (${wrong.status}), so a pasted key can be checked there${entry.models.needsKey ? '' : ': listCheck may use { proves: true }'}`);
    else change(`registry.js ${id} checkKey`, `a wrong key got ${wrong.status} on the list, so the list proves nothing about a key: keep { proves: false } and find a key-scoped endpoint`);

    if (rows.length) {
      const fields = [...new Set(rows.slice(0, 50).flatMap((row) => Object.keys(row)))];
      say(`        fields in its rows: ${fields.join(', ')}`);
      const openrouterish = fields.some((field) => ['pricing', 'architecture', 'supported_parameters', 'context_length'].includes(field));
      const shape = openrouterish ? 'openrouter' : 'openai';
      (shape === entry.models.shape ? confirmed : change)(`registry.js ${id} models.shape`, shape === entry.models.shape ? `its rows read as ${shape}'s` : `its rows carry ${openrouterish ? "OpenRouter's fields" : "only OpenAI's"}: set shape: '${shape}'`);
      const marked = rows.filter((row) => ownFreeMark(row).length);
      const ours = rows.filter((row) => entry.isFree(asTheAppReads(row)));
      say(`        free as the provider marks them (${marked.length}):`);
      for (const row of marked.slice(0, 40)) say(`          ${row.id}  [${ownFreeMark(row).join(', ')}]  price ${JSON.stringify(priceOf(row))}`);
      say(`        free as the entry's isFree reads them (${ours.length}): ${ours.map((row) => row.id).slice(0, 40).join(', ') || '(none)'}`);
      const missed = marked.filter((row) => !ours.includes(row)).map((row) => row.id);
      const extra = ours.filter((row) => !marked.includes(row)).map((row) => row.id);
      if (!missed.length && !extra.length && ours.length) confirmed(`registry.js ${id} isFree`, 'the entry marks free exactly what the provider marks free');
      else {
        if (missed.length) change(`registry.js ${id} isFree`, `the provider marks these free and the entry does not: ${missed.slice(0, 12).join(', ')}`);
        if (extra.length) change(`registry.js ${id} isFree`, `the entry marks these free and the provider does not say so — check each is never billed: ${extra.slice(0, 12).join(', ')}`);
        if (!ours.length && !marked.length) change(`registry.js ${id} isFree`, 'neither the list nor the entry marks any model free: find how the provider says which are free');
      }
      if (id === 'runcrate') {
        const named = ['deepseek-ai/DeepSeek-V4.1-Flash', 'zai-org/GLM-5.3-Flash', 'zai-org/GLM-5.3', 'openai/gpt-oss-120b', 'Qwen/Qwen3.8-Flash'];
        const listed = named.map((wanted) => ({ wanted, row: rows.find((row) => String(row.id).toLowerCase() === wanted.toLowerCase()) }));
        for (const { wanted, row } of listed) say(`        docs' free model ${wanted}: ${row ? `listed as "${row.id}", price ${JSON.stringify(priceOf(row))}` : 'NOT LISTED'}`);
        const gone = listed.filter((one) => !one.row).map((one) => one.wanted);
        if (gone.length) change('registry.js RUNCRATE_FREE', `not in its list, so take them out: ${gone.join(', ')}`);
        else confirmed('registry.js RUNCRATE_FREE', 'all five named free models are listed');
      }
      const toolsField = rows.filter((row) => Array.isArray(row.supported_parameters));
      if (toolsField.length) say(`        rows that state supported_parameters: ${toolsField.length}; of them, taking tools: ${toolsField.filter((row) => row.supported_parameters.includes('tools')).length}`);
      const nonChat = rows.filter((row) => Array.isArray(row.architecture?.output_modalities) && !row.architecture.output_modalities.every((m) => m === 'text')).map((row) => row.id);
      if (nonChat.length) say(`        rows that output more than text: ${nonChat.slice(0, 10).join(', ')}`);
    }
    const seen = limitHeaders(real.headers);
    if (seen.length) say(`        limit headers on the list: ${seen.join(' | ')}`);
  }

  // The free model the next two steps use: one the entry marks free, else one the provider does.
  const pick =
    (id === 'kilo' && rows.find((row) => row.id === 'kilo-auto/free')) ||
    rows.find((row) => entry.isFree(asTheAppReads(row))) ||
    rows.find((row) => ownFreeMark(row).length) ||
    (id === 'runcrate' ? { id: 'deepseek-ai/DeepSeek-V4.1-Flash' } : null);
  const model = pick?.id || null;
  say(`        the free model asked below: ${model || '(none found)'}`);

  // 2. One streamed answer, stopped at 200 tokens.
  if (model) {
    const out = await stream(`${entry.baseURL}/chat/completions`, key, { model, max_tokens: 200, messages: [{ role: 'user', content: 'Say hello in five words.' }] });
    const ok = out.status === 200 && out.deltas > 0;
    verdict(id, '2. streamed answer', ok, `${out.status}; ${out.chunks} chunks, ${out.deltas} with text, finish ${out.finish ?? 'none'}, [DONE] ${out.done ? 'yes' : 'no'}, usage ${out.usage ? JSON.stringify(out.usage) : 'none'} (${out.ms} ms)${out.text ? `; said "${clean(out.text).slice(0, 80)}"` : ''}${out.errorBody ? `; error: ${shapeOfError(out.errorBody, '')}` : ''}`);
    if (ok) confirmed(`registry.js ${id} baseURL`, `${entry.baseURL}/chat/completions streams`);
    else change(`registry.js ${id}`, 'no streamed text came back: look at the status and error above before relying on this provider');
    if (out.headers) {
      const seen = limitHeaders(out.headers);
      if (seen.length) say(`        limit headers on a chat: ${seen.join(' | ')}`);
    }
  } else verdict(id, '2. streamed answer', false, 'no free model to ask');

  // 3. One tool call.
  if (model) {
    const out = await stream(`${entry.baseURL}/chat/completions`, key, { model, max_tokens: 200, tools: [TOOL], tool_choice: 'auto', messages: [{ role: 'user', content: 'What time is it in UTC? Call the get_time tool to find out.' }] });
    const call = [...(out.tools?.values?.() || [])][0];
    let args = null;
    try {
      args = call ? JSON.parse(call.args || '{}') : null;
    } catch {
      args = null;
    }
    const ok = out.status === 200 && call?.name === 'get_time';
    verdict(id, '3. tool call', ok, `${out.status}; ${call ? `called ${call.name}(${args ? JSON.stringify(args) : `unparsed: ${clean(call.args).slice(0, 60)}`})` : 'no tool call'}, finish ${out.finish ?? 'none'}${out.errorBody ? `; error: ${shapeOfError(out.errorBody, '')}` : ''}`);
    if (ok) confirmed(`registry.js ${id} models.tools`, 'tool calls come back, streamed in pieces as the app reads them');
    else if (out.status === 200) change(`registry.js ${id} models.tools`, `the model answered without calling the tool: try another free model before setting tools: false (a provider without tools has no models offered here)`);
    else change(`registry.js ${id} models.tools`, `refused with tools (${out.status}): if every model refuses them, set tools: false`);
  } else verdict(id, '3. tool call', false, 'no free model to ask');

  // 4. A refused request, for the error body's shape.
  {
    const res = await ask(`${entry.baseURL}/chat/completions`, { method: 'POST', key, body: { model: 'ephapse-providers-check/no-such-model', max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] } });
    const nested = !!(res.json?.error && typeof res.json.error === 'object');
    const refusedIt = res.status >= 400 && res.status < 500;
    verdict(id, '4. refused request', refusedIt, `${res.status}; ${shapeOfError(res.json, res.text)}`);
    if (!refusedIt) say(`        → NOTE ${id}: a model that does not exist was not refused with a 4xx (${res.status}); its error shape is still unknown`);
    else if (nested) confirmed(`registry.js ${id} readsError`, 'its refusals nest under `error`, where the OpenAI SDK hands them over (err.error)');
    else change(`registry.js ${id} readsError`, 'its refusal is not under `error`: the SDK keeps none of it (the message becomes "<status> status code (no body)"), so its words cannot be read; only the status and headers can');
    const seen = limitHeaders(res.headers);
    if (seen.length) say(`        limit headers on a refusal: ${seen.join(' | ')}`);
    say(`        not seen here: ${id === 'runcrate' ? 'free_allowance_used and overloaded' : id === 'coarena' ? 'the daily 429 and the per-minute 429' : 'a 429'} — those come only at a real limit; keep their readers marked unconfirmed until one is seen`);
  }
  keyNow = '';
}

const which = asked.length ? asked : PROVIDERS;
say(`Ephapse providers check — ${new Date().toISOString()} — ${which.join(', ')}`);
for (const id of which) await check(id);

const failed = results.filter((one) => one.ok === false);
const skipped = [...new Set(results.filter((one) => one.ok === null).map((one) => one.id))];
say(`\n${results.filter((one) => one.ok).length} passed, ${failed.length} failed${skipped.length ? `, skipped: ${skipped.join(', ')}` : ''}.`);
for (const one of failed) say(`  FAIL ${one.id}: ${one.step}`);
process.exit(failed.length ? 1 : 0);

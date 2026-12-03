#!/usr/bin/env node
// Runcrate and CoArena, checked against the real services (1.36.0, Task 2).
//
// Their entries in server/providers/registry.js (and their facts in public/js/provider-facts.js)
// hold what their docs say and what their services answered on 2026-11-23. A fact seen live says
// "checked 2026-11-23" there; one still "from docs, unconfirmed" is asked about here. For each
// fact this prints CONFIRMED, or exactly what to change and where (a key refused at its own address
// and by the chat alike prints that it is mistyped or revoked, once step 3 has answered):
//   1. its model list, asked with no key and with a wrong one — never with the real key: which
//      rows the app keeps, which it marks free, and which the provider marks free;
//   2. the key, at the provider's own key address (Runcrate /v1/auth/key, CoArena /api/v1/key):
//      whether it is taken, and the figures it reports — never the key, nor its label;
//   3. one streamed answer from a free model, its chunks counted, stopped at 200 tokens, and the
//      model that says it answered;
//   4. one tool call with a trivial tool;
//   5. a refused request (a model that does not exist), and its error code;
//   6. the key's shape: its length, its first three characters and its dots — never the key.
//
//   node --env-file="D:/AI remote/.env" scripts/providers-check.mjs           both
//   node --env-file="D:/AI remote/.env" scripts/providers-check.mjs coarena   one
//
// Keys are read from RUNCRATE_API_KEY and COARENA_API_KEY. Nothing is written to disk, and
// nothing printed holds a key: every line passes through `clean`, which takes out the key itself
// and anything shaped like one. A provider whose key is not set is skipped. Every Runcrate request
// carries its X-Runcrate-Log: off, as the app's do. CoArena's POST /limits/requests, which asks it
// to raise the account's limits, is never called.

import { providerEntry } from '../server/providers/registry.js';
import { FACT_OF } from '../public/js/provider-facts.js';
import { __testing as library } from '../server/models.js';

const PROVIDERS = ['runcrate', 'coarena'];
const asked = process.argv.slice(2).filter((arg) => PROVIDERS.includes(arg));
const TIMEOUT_MS = 45_000;
const TOOL = { type: 'function', function: { name: 'get_time', description: 'The current time in a time zone.', parameters: { type: 'object', properties: { zone: { type: 'string', description: 'An IANA zone, such as UTC' } }, required: ['zone'] } } };

let keyNow = '';
// Anything printed passes through here: the key, and anything shaped like a key, never leave.
const clean = (text) =>
  String(text ?? '')
    .split(keyNow || '\u0000')
    .join('[key]')
    .replace(/\b(?:rc_live_|coa_)[A-Za-z0-9]{8,}/g, '[key-like]')
    .replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g, '[jwt]')
    .replace(/\b(?:sk-[a-z-]*|sk)_?[A-Za-z0-9_-]{12,}\b/g, '[key-like]');
const say = (line = '') => console.log(clean(line));
const results = [];
const verdict = (id, step, ok, saw) => {
  results.push({ id, step, ok });
  say(`  ${ok ? 'PASS' : 'FAIL'}  ${step} — ${saw}`);
};
const change = (where, what) => say(`        → CHANGE ${where}: ${what}`);
const confirmed = (where, what) => say(`        → CONFIRMED ${where}: ${what}`);

// One request; the parsed body when it is JSON, and its headers.
async function ask(url, { method = 'GET', key = null, body = null, headers = {} } = {}) {
  const sent = { Accept: 'application/json', ...headers, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
  const started = Date.now();
  try {
    const res = await fetch(url, { method, headers: sent, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(TIMEOUT_MS) });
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

// The headers a limit, a substitution or a retry is read from.
const sayingHeaders = (headers) => [...headers.entries()].filter(([name]) => /ratelimit|retry-after|x-rate|quota|x-should-retry|x-coarena-(?:model|substitut)/i.test(name)).map(([name, value]) => `${name}: ${value}`);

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

// A streamed request, read as the app reads one: content deltas, reasoning, tool-call deltas,
// usage, and the model that says it answered.
async function stream(url, key, body, headers = {}) {
  const started = Date.now();
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { ...headers, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify({ ...body, stream: true }), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    return { status: 0, error: String(err?.message || err) };
  }
  const out = { status: res.status, headers: res.headers, chunks: 0, deltas: 0, reasoning: 0, text: '', tools: new Map(), finish: null, usage: null, done: false, ms: 0, answeredBy: null, errorBody: null };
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
      if (!out.answeredBy && typeof chunk.model === 'string') out.answeredBy = chunk.model;
      if (chunk.usage) out.usage = chunk.usage;
      if (chunk.error) out.errorBody = chunk;
      const choice = chunk.choices?.[0];
      if (choice?.finish_reason) out.finish = choice.finish_reason;
      const delta = choice?.delta || {};
      if (typeof delta.content === 'string' && delta.content) {
        out.deltas += 1;
        out.text += delta.content;
      }
      if (delta.reasoning_content || delta.reasoning) out.reasoning += 1;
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

// What the provider's own row says about being free, in any of the ways a list might.
const ownFreeMark = (row) => {
  const marks = [];
  if (row.free_tier === true) marks.push(`free_tier${row.free_allowance?.paused ? ' (paused)' : ''}`);
  const p = row?.pricing || {};
  if (Number(p.prompt) === 0 && Number(p.completion) === 0 && p.prompt != null) marks.push('price 0');
  for (const field of ['free', 'is_free', 'isFree']) if (row[field] === true) marks.push(`${field}: true`);
  if (/:free$|-free$|\/free$/i.test(row.id)) marks.push('id says free');
  return marks;
};

async function check(id) {
  const entry = providerEntry(id);
  const fact = FACT_OF.get(id);
  const key = String(process.env[entry.envKey] || '').trim();
  const headers = entry.headers();
  say(`\n== ${entry.label} (${entry.baseURL}) ==`);
  if (!key) {
    say(`  SKIP  ${entry.envKey} is not set — add it to the .env this is run with.`);
    results.push({ id, step: 'key', ok: null });
    return;
  }
  keyNow = key;

  // 6 first: the key's shape needs no request.
  {
    const dots = (key.match(/\./g) || []).length;
    const fits = fact.keyShape ? fact.keyShape.test(key) : null;
    verdict(id, '6. key shape', fits !== false, `length ${key.length}, starts "${key.slice(0, 3)}", ${dots} dot(s), fits the table's shape: ${fits === null ? 'no shape stated' : fits ? 'yes' : 'NO'}`);
    if (fits) confirmed(`provider-facts.js ${id} keyShape`, `this key fits ${fact.keyShape}; strictKeyShape may become true once a second key agrees`);
    else {
      const prefix = /^([A-Za-z]{1,8}[_-])/.exec(key)?.[1];
      change(`provider-facts.js ${id} keyHint/keyShape`, prefix ? `this key begins "${prefix}" (length ${key.length}), which ${fact.keyShape} does not take: widen the shape` : `this key has no recognisable prefix (length ${key.length})`);
    }
  }

  // 1. The list: with no key and with a wrong one. The real key is never sent to it.
  let rows = [];
  {
    const url = `${entry.baseURL}${entry.models.path}`;
    const open = await ask(url, { headers });
    const wrong = await ask(url, { key: `${id}-providers-check-not-a-key-0000000000`, headers });
    rows = Array.isArray(open.json?.data) ? open.json.data : [];
    verdict(id, '1. model list', open.status === 200 && rows.length > 0, `GET ${entry.models.path}: no key → ${open.status} with ${rows.length} rows, a wrong key → ${wrong.status} (${open.ms} ms)`);
    if (open.status === 200) (entry.models.needsKey ? change : confirmed)(`registry.js ${id} models.needsKey`, entry.models.needsKey ? 'the list answers without a key: set needsKey: false' : 'the list answers without a key');
    else if (open.status === 401 || open.status === 403) change(`registry.js ${id} models.needsKey`, `the list now needs a key (${open.status}): set needsKey: true, and the refresh reads it on the deployment's key`);
    if (rows.length) {
      const fields = [...new Set(rows.slice(0, 50).flatMap((row) => Object.keys(row)))];
      say(`        fields in its rows: ${fields.join(', ')}`);
      const kept = rows.filter((row) => library.keeps(row, id));
      say(`        rows the app keeps (chat, with tools): ${kept.length} of ${rows.length}`);
      const ours = kept.filter((row) => library.normalise(row, id).isFree).map((row) => row.id);
      const marked = rows.filter((row) => ownFreeMark(row).length);
      say(`        free as the provider marks them (${marked.length}):`);
      for (const row of marked.slice(0, 40)) say(`          ${row.id}  [${ownFreeMark(row).join(', ')}]  kept: ${library.keeps(row, id) ? 'yes' : 'no'}`);
      say(`        free as the app reads them (${ours.length}): ${ours.join(', ') || '(none)'}`);
      if (id === 'runcrate') {
        const theirs = marked.filter((row) => row.free_tier === true && !row.free_allowance?.paused && library.keeps(row, id)).map((row) => row.id);
        const missed = theirs.filter((one) => !ours.includes(one));
        const extra = ours.filter((one) => !theirs.includes(one));
        if (!missed.length && !extra.length) confirmed('registry.js runcrate isFree', `free_tier marks exactly what the app marks free (${ours.length})`);
        else change('registry.js runcrate isFree', `free_tier and the app disagree — the provider only: ${missed.join(', ') || '-'}; the app only: ${extra.join(', ') || '-'}`);
        if (rows.some((row) => row.free_allowance?.paused)) say('        → NOTE runcrate: its free tier says it is paused right now');
      } else {
        const named = ['gpt-6-luna', 'gemini-3-8-flash', 'deepseek-v4-1-flash-1017'];
        for (const wanted of named) {
          const row = rows.find((one) => one.id === wanted);
          say(`        named free model ${wanted}: ${row ? `listed, price ${JSON.stringify({ prompt: row.pricing?.prompt, completion: row.pricing?.completion })}, tools ${row.capabilities?.tools}, kept: ${library.keeps(row, id) ? 'yes' : 'no'}` : 'NOT LISTED'}`);
        }
        const gone = named.filter((wanted) => !rows.some((one) => one.id === wanted));
        if (gone.length) change('registry.js COARENA_FREE', `not in its list any more, so take them out: ${gone.join(', ')}`);
        else confirmed('registry.js COARENA_FREE', 'all three named free models are listed');
        // Its unit changed once (per million on 2026-11-23, per token on 2026-12-03): say which it is now, and that the app's reader
        // (models.js `unitOf`) gives the same per-million figure for the first priced row.
        const priced = rows.find((row) => Number(row.pricing?.prompt) > 0 && Number(row.pricing?.completion) > 0);
        if (priced) {
          const perToken = Number(priced.pricing.prompt) < 0.001 && Number(priced.pricing.completion) < 0.001;
          const wanted = Number(priced.pricing.prompt) * (perToken ? 1e6 : 1);
          const read = library.rowFacts(priced, id).priceIn;
          say(`        prices seen: ${perToken ? 'per token' : 'per million'} (${priced.id}: ${priced.pricing.prompt} / ${priced.pricing.completion})`);
          if (read != null && Math.abs(read - wanted) <= wanted * 1e-9) confirmed('server/models.js unitOf', `the app reads ${priced.id} as ${read} per million, as its ${perToken ? 'per-token' : 'per-million'} prices say`);
          else change('server/models.js unitOf', `the app reads ${priced.id} as ${read} per million, but its prices (${priced.pricing.prompt}) say ${wanted}: read its unit again`);
        }
      }
    }
  }

  // 2. The key, at its own address.
  let held = null;
  {
    const url = `${entry.baseURL}${entry.account.path}`;
    const real = await ask(url, { key, headers });
    const wrong = await ask(url, { key: `${id}-providers-check-not-a-key-0000000000`, headers });
    const figures = real.json ? entry.account.read(real.json) : null;
    const shown = figures ? Object.fromEntries(Object.entries(figures).filter(([name]) => name !== 'label')) : null;
    verdict(id, '2. key check', real.status === 200 && (wrong.status === 401 || wrong.status === 403), `GET ${entry.account.path}: the key → ${real.status}, a wrong key → ${wrong.status}${shown ? `; figures ${JSON.stringify(shown)}` : ''}`);
    if (real.status === 200 && (wrong.status === 401 || wrong.status === 403)) confirmed(`registry.js ${id} checkKey`, `${entry.account.path} takes the key and refuses a wrong one`);
    // A 401 may be the key, not the address: it is told apart after step 3, whose chat is refused the same way for a dead key.
    else if (real.status === 401) held = { path: entry.account.path, wrong: wrong.status };
    else change(`registry.js ${id} checkKey`, `${entry.account.path} answered the key ${real.status} and a wrong key ${wrong.status}: find another key-scoped address`);
    if (id === 'coarena' && figures) {
      if (figures.perMinute != null && figures.perMinute - 1 !== 9) change('freeTier.js COARENA_FREE_MINUTE', `this account allows ${figures.perMinute} a minute: the ceiling should be ${figures.perMinute - 1}`);
      if (figures.modelsOff?.length) say(`        models it has turned off now: ${figures.modelsOff.join(', ')}`);
    }
  }

  // The free model the next two steps use: one the app marks free and keeps.
  const pick = rows.find((row) => library.keeps(row, id) && library.normalise(row, id).isFree);
  const model = pick?.id || null;
  say(`        the free model asked below: ${model || '(none found)'}`);

  // 3. One streamed answer, stopped at 200 tokens.
  let chatCode = null;
  if (model) {
    const out = await stream(`${entry.baseURL}/chat/completions`, key, { model, max_tokens: 200, messages: [{ role: 'user', content: 'Say hello in five words.' }] }, headers);
    const ok = out.status === 200 && (out.deltas > 0 || out.reasoning > 0);
    chatCode = out.status === 401 || out.status === 403 ? String(out.errorBody?.error?.code ?? out.errorBody?.code ?? '') : null;
    verdict(id, '3. streamed answer', ok, `${out.status}; ${out.chunks} chunks, ${out.deltas} with text, ${out.reasoning} with reasoning, finish ${out.finish ?? 'none'}, [DONE] ${out.done ? 'yes' : 'no'}, answered by ${out.answeredBy ?? 'not said'}, usage ${out.usage ? JSON.stringify(out.usage) : 'none'} (${out.ms} ms)${out.text ? `; said "${clean(out.text).slice(0, 80)}"` : ''}${out.errorBody ? `; error: ${shapeOfError(out.errorBody, '')}` : ''}`);
    if (ok) confirmed(`registry.js ${id} models`, 'a free model streams');
    else say('        → NOTE no streamed text came back: look at the status and error above before relying on this provider');
    if (out.headers) {
      const seen = sayingHeaders(out.headers);
      if (seen.length) say(`        headers on a chat: ${seen.join(' | ')}`);
    }
  } else verdict(id, '3. streamed answer', false, 'no free model to ask');

  // Step 2's 401, said once step 3 has told a dead key from a wrong address: the chat refused the key too.
  if (held) {
    if (chatCode === 'invalid_api_key' || chatCode === 'missing_api_key') say('        → the key is refused at every address: it is mistyped or revoked — replace it (nothing to change in registry.js)');
    else change(`registry.js ${id} checkKey`, `${held.path} answered the key 401 and a wrong key ${held.wrong}: find another key-scoped address`);
  }

  // 4. One tool call.
  if (model) {
    const out = await stream(`${entry.baseURL}/chat/completions`, key, { model, max_tokens: 200, tools: [TOOL], tool_choice: 'auto', messages: [{ role: 'user', content: 'What time is it in UTC? Call the get_time tool to find out.' }] }, headers);
    const call = [...(out.tools?.values?.() || [])][0];
    let args = null;
    try {
      args = call ? JSON.parse(call.args || '{}') : null;
    } catch {
      args = null;
    }
    const ok = out.status === 200 && call?.name === 'get_time';
    verdict(id, '4. tool call', ok, `${out.status}; ${call ? `called ${call.name}(${args ? JSON.stringify(args) : `unparsed: ${clean(call.args).slice(0, 60)}`})` : 'no tool call'}, finish ${out.finish ?? 'none'}${out.errorBody ? `; error: ${shapeOfError(out.errorBody, '')}` : ''}`);
    if (ok) confirmed(`registry.js ${id} models.tools`, 'tool calls come back, streamed in pieces as the app reads them');
    else if (out.status === 200) say(`        → NOTE the model answered without calling the tool: try another free model before setting tools: false`);
    else change(`registry.js ${id} models.tools`, `refused with tools (${out.status}): if every model refuses them, set tools: false`);
  } else verdict(id, '4. tool call', false, 'no free model to ask');

  // 5. A refused request, for its error code.
  {
    const res = await ask(`${entry.baseURL}/chat/completions`, { method: 'POST', key, headers, body: { model: 'ephapse-providers-check/no-such-model', max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] } });
    const refusedIt = res.status >= 400 && res.status < 500;
    verdict(id, '5. refused request', refusedIt, `${res.status}; ${shapeOfError(res.json, res.text)}`);
    const reading = entry.readsError(res.status, res.json, res.headers);
    say(`        the entry reads it as: ${JSON.stringify(reading)}`);
    if (refusedIt && !(res.json?.error && typeof res.json.error === 'object')) change(`registry.js ${id} readsError`, 'its refusal is not under `error`: the SDK keeps none of it, so its code cannot be read');
    const seen = sayingHeaders(res.headers);
    if (seen.length) say(`        headers on a refusal: ${seen.join(' | ')}`);
    say(`        not seen here: ${id === 'runcrate' ? 'free_allowance_used, free_tier_paused, free_prompt_too_large' : 'insufficient_quota, rate_limit_exceeded, concurrency_limit_exceeded'} — those come only at a real limit; keep their readers marked unconfirmed until one is seen`);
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

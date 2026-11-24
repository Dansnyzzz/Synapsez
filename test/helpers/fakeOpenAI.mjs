// A stand-in OpenAI-compatible server (1.36.0, Task 2), answered at `fetch`.
//
// The provider table's entries are frozen, so nothing points them anywhere else: a suite
// installs these on `globalThis.fetch` (the OpenAI SDK makes its client per call and takes
// the global then), each answering the requests that go to its provider's own base URL, and
// reads back what each was sent. Anything else asked of `fetch` is a 404 and is recorded too.
//
//   const runcrate = fakeOpenAI({ base: 'https://api.runcrate.ai/v1', models: [...], needsKey: true });
//   runcrate.queue({ text: 'Hello' }, { tool: { name: 'get_time', arguments: { zone: 'UTC' } } });
//   const restore = serve([runcrate]);  …  restore();

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const sse = (chunks) =>
  new Response(chunks.map((chunk) => `data: ${typeof chunk === 'string' ? chunk : JSON.stringify(chunk)}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });

const chunk = (delta, finish = null, extra = {}, model = 'fake') => ({ id: 'fake-1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra });

/**
 * One turn of the conversation, as the stand-in answers it.
 * @typedef {{ text?: string, model?: string, tool?: { name: string, arguments: object }, refuse?: { status: number, body: any, headers?: Record<string, string> } }} Turn
 *   `model`: the model that says it answered, as a provider that may substitute one names it.
 */

// A reply streamed in pieces, the way a provider sends one: a few words a chunk.
function streamText(text, model = 'fake') {
  const pieces = String(text).match(/\S+\s*/g) || [''];
  return sse([
    chunk({ role: 'assistant', content: '' }, null, {}, model),
    ...pieces.map((piece) => chunk({ content: piece }, null, {}, model)),
    chunk({}, 'stop', {}, model),
    { ...chunk({}, null, {}, model), choices: [], usage: { prompt_tokens: 12, completion_tokens: pieces.length, total_tokens: 12 + pieces.length } },
    '[DONE]',
  ]);
}

// A tool call streamed as providers send it: its name first, its arguments in fragments.
function streamTool({ name, arguments: args }) {
  const text = JSON.stringify(args);
  const half = Math.ceil(text.length / 2);
  return sse([
    chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: '' } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: text.slice(0, half) } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: text.slice(half) } }] }),
    chunk({}, 'tool_calls'),
    '[DONE]',
  ]);
}

/**
 * @param {{ base: string, models?: any[], needsKey?: boolean, turns?: Turn[] }} options
 *   `needsKey`: its `/models` answers 401 without a bearer key. `turns`: what each chat
 *   request is answered with, in order; the last one repeats.
 */
export function fakeOpenAI({ base, models = [], needsKey = false, turns = [{ text: 'Hello.' }] }) {
  const script = [...turns];
  /** @type {{ method: string, url: string, path: string, headers: Headers, body: any }[]} */
  const seen = [];
  return {
    base,
    seen,
    /** Replace what the next chat requests are answered with. @param {...Turn} next */
    queue(...next) {
      script.splice(0, script.length, ...next);
    },
    /** The chat requests it was sent, in order. */
    chats: () => seen.filter((request) => request.path === '/chat/completions'),
    async handle(url, init = {}) {
      const path = url.slice(base.length).split('?')[0];
      const headers = new Headers(init.headers);
      let body = null;
      try {
        body = init.body ? JSON.parse(String(init.body)) : null;
      } catch {
        body = String(init.body);
      }
      seen.push({ method: String(init.method || 'GET').toUpperCase(), url, path, headers, body });
      const bearer = /^Bearer \S+/.test(headers.get('authorization') || '');
      if (path === '/models') {
        if (needsKey && !bearer) return json(401, { error: { message: 'A key is needed to list models.' } });
        return json(200, { object: 'list', data: models });
      }
      if (path === '/chat/completions') {
        if (!bearer) return json(401, { error: { message: 'No key.' } });
        const turn = script.length > 1 ? script.shift() : script[0];
        if (turn?.refuse) return json(turn.refuse.status, turn.refuse.body, turn.refuse.headers || {});
        if (turn?.tool) return streamTool(turn.tool);
        return streamText(turn?.text ?? 'Hello.', turn?.model);
      }
      return json(404, { error: { message: `Nothing at ${path}.` } });
    },
  };
}

/**
 * Put the stand-ins on `globalThis.fetch`; returns what puts the one before back. A request to
 * none of their bases is kept in `stray` and handed on to that fetch — in a suite that guards
 * the network, the guard, which fails the run (review m1). Never answered quietly.
 *
 * @param {ReturnType<typeof fakeOpenAI>[]} fakes
 */
export function serve(fakes) {
  const real = globalThis.fetch;
  const stray = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const fake = fakes.find((one) => url.startsWith(`${one.base}/`));
    if (fake) return fake.handle(url, init);
    stray.push(url);
    return real(input, init);
  };
  const restore = () => {
    globalThis.fetch = real;
  };
  restore.stray = stray;
  return restore;
}

/**
 * Photos and files sent with a message.
 *
 * The failure this suite exists to prevent is the quiet one: a file that
 * uploads, appears in the bubble, and is never actually looked at. So it checks
 * the whole path — what is accepted, where the bytes live, who may fetch them,
 * and what each provider adapter finally builds out of them.
 *
 *   node test/attachments.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTemp } from './lib/tmp.mjs';
import { tinyPdf } from './lib/pdf.mjs';

process.env.ENCRYPTION_KEY ||= 'attach-test-encryption-key';
process.env.SESSION_SECRET ||= 'attach-test-session-secret';
process.env.DATA_DIR = path.join(os.tmpdir(), `ai-remote-attach-test-${process.pid}`);
// The tray "Show in folder" writes into. Left to itself this is the real one on
// whatever machine runs the suite, and the reveal section below used to write
// into it and then delete it — carrying off whatever the person had opened from
// a conversation and left there. Kept outside DATA_DIR, and deliberately not
// removed at the end: this test launches a real file manager at it, and pulling
// the folder out from under a window that is opening produces an OS error
// dialog on somebody's screen.
process.env.FILES_DIR = path.join(os.tmpdir(), `ai-remote-attach-tray-${process.pid}`);
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
delete process.env.VERCEL;
removeTemp(process.env.DATA_DIR);

const { createApp } = await import('../server/app.js');
const { initStore } = await import('../server/store/index.js');
const store = await initStore();

const PORT = 5204;
const server = createApp().listen(PORT);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${PORT}`;

let failures = 0;
const section = (name) => console.log(`\n[1m${name}[0m`);
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '[32m✓[0m' : '[31m✗ FAIL[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) failures += 1;
};

function jar() {
  let cookie = '';
  return {
    cookie: () => cookie,
    async call(method, url, body) {
      const res = await fetch(`${base}${url}`, {
        method,
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = { raw: text.slice(0, 80) };
      }
      return { status: res.status, json, headers: res.headers, text };
    },
  };
}

const alice = jar();
const bob = jar();
const anon = jar();

await alice.call('POST', '/api/register', {
  email: 'alice@example.com',
  password: 'a-long-enough-password',
  name: 'Alice',
});
await bob.call('POST', '/api/register', {
  email: 'bob@example.com',
  password: 'bobs-long-enough-password',
  name: 'Bob',
});

// A one-pixel PNG, so the bytes are real rather than a string pretending.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');

// ── what is accepted ────────────────────────────────────────────────
section('classification');
{
  const { classify } = await import('../server/attachments.js');

  check('a png is an image', classify('shot.png', 'image/png') === 'image');
  check('a jpeg is an image', classify('photo.jpg', 'image/jpeg') === 'image');
  check('a pdf is a document', classify('bill.pdf', 'application/pdf') === 'document');
  check('markdown is text', classify('notes.md', 'text/markdown') === 'text');
  check('source is text', classify('app.js', 'text/javascript') === 'text');
  check('json is text', classify('data.json', 'application/json') === 'text');

  // Browsers routinely hand over octet-stream for anything unusual, so the
  // extension has to be allowed to answer.
  check('an unlabelled .ts falls back to its name', classify('main.ts', 'application/octet-stream') === 'text');
  check('an unlabelled .pdf does too', classify('bill.pdf', '') === 'document');

  // Whatever a program can make, a person can be handed (owner, 2026-11-05). Kept,
  // downloaded, put on the cloud computer: never drawn, and never run.
  check('an executable is kept as a file', classify('setup.exe', 'application/octet-stream') === 'binary');
  check('a zip is kept as a file', classify('bundle.zip', 'application/zip') === 'binary');
  check('a video is a video', classify('clip.mp4', 'video/mp4') === 'video');
}

section('uploading');
let imageId;
let textId;
{
  const shot = await alice.call('POST', '/api/attachments', {
    name: 'screenshot.png',
    mime: 'image/png',
    data: PNG,
  });
  check('an image uploads', shot.status === 201, JSON.stringify(shot.json).slice(0, 90));
  check('and is classified', shot.json?.attachment?.kind === 'image', shot.json?.attachment?.kind);
  check('with its real size', shot.json?.attachment?.bytes > 0, String(shot.json?.attachment?.bytes));
  check(
    'and the bytes are not echoed back',
    !('data' in (shot.json?.attachment || {})),
    Object.keys(shot.json?.attachment || {}).join(', '),
  );
  imageId = shot.json.attachment.id;

  const notes = await alice.call('POST', '/api/attachments', {
    name: 'notes.md',
    mime: 'text/markdown',
    data: b64('# Shipping\n\nContainer GCXU6471654.'),
  });
  check('a text file uploads', notes.status === 201);
  check('as text', notes.json?.attachment?.kind === 'text', notes.json?.attachment?.kind);
  textId = notes.json.attachment.id;

  const exe = await alice.call('POST', '/api/attachments', {
    name: 'setup.exe',
    mime: 'application/octet-stream',
    data: b64('MZ'),
  });
  check('a kind nothing here can read is still taken', exe.status === 201, `got ${exe.status}`);
  const served = await alice.call('GET', `/api/attachments/${exe.json?.attachment?.id}`);
  check('  and only ever comes back as a download', /attachment/.test(served.headers.get('content-disposition') || '') && served.headers.get('content-type') === 'application/octet-stream', `${served.headers.get('content-disposition')} ${served.headers.get('content-type')}`);

  const huge = await alice.call('POST', '/api/attachments', {
    name: 'big.png',
    mime: 'image/png',
    data: 'A'.repeat(8 * 1024 * 1024),
  });
  check('an oversized file is refused', huge.status === 400, `got ${huge.status}`);
  check('and says the limit', /limit is/.test(huge.json?.error || ''), huge.json?.error);

  const empty = await alice.call('POST', '/api/attachments', { name: 'nothing.txt', mime: 'text/plain', data: '' });
  check('an empty file is refused', empty.status === 400, `got ${empty.status}`);

  check('uploading needs a session', (await anon.call('POST', '/api/attachments', { name: 'x.png', mime: 'image/png', data: PNG })).status === 401);
}

// Half a gigabyte for an account with no plan (owner, 2026-11-13). Alice registered first and is the
// administrator; Bob is a member, and holds 499 MB on paper.
section('a full account is told so, with a code');
{
  const bobRow = await store.getUserByEmail('bob@example.com');
  await store.createAttachment(bobRow.id, { id: 'bob-heavy', name: 'big.bin', mime: 'application/octet-stream', kind: 'binary', bytes: 499_000_000, data: 'AA==' });
  const mb2 = Buffer.alloc(2_000_000).toString('base64');
  const refused = await bob.call('POST', '/api/attachments', { name: 'two.bin', mime: 'application/octet-stream', data: mb2 });
  check('a member 2 MB short of room is refused with a 422 and storage_full', refused.status === 422 && refused.json?.code === 'storage_full', `${refused.status} ${JSON.stringify(refused.json)}`);
  check('  in words that name the place to delete files', /499 MB of 0\.5 GB.*Settings → Privacy → Your data/.test(refused.json?.error || ''), refused.json?.error);
  check('  and in Vietnamese when asked', /Cài đặt → Quyền riêng tư → Dữ liệu của bạn/.test(((await fetch(`${base}/api/attachments`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Language': 'vi', Cookie: bob.cookie() }, body: JSON.stringify({ name: 'two.bin', mime: 'application/octet-stream', data: mb2 }) }).then((r) => r.json())).error) || ''));
  const small = await bob.call('POST', '/api/attachments', { name: 'one.bin', mime: 'application/octet-stream', data: Buffer.alloc(1_000_000).toString('base64') });
  check('  while 1 MB, which just fits, goes through', small.status === 201, `${small.status}`);
  const boss = await alice.call('POST', '/api/attachments', { name: 'two.bin', mime: 'application/octet-stream', data: mb2 });
  check('an administrator is not held to it', boss.status === 201, `${boss.status}`);
  const usage = await bob.call('GET', '/api/usage/report');
  check('Settings → Usage reports what is used against the room', usage.json?.storage?.limitBytes === 500_000_000 && usage.json?.storage?.usedBytes === 500_000_000 + 0, JSON.stringify(usage.json?.storage));
  check('  and an administrator has no limit to report', (await alice.call('GET', '/api/usage/report')).json?.storage?.limitBytes === null);
}

// ── an artifact's own storage, and the picture proxies (CODE-041) ────
section('an artifact\'s storage is its owner\'s, and bounded');
{
  const base = `/api/attachments/${imageId}/storage`;
  const put = await alice.call('PUT', base, { key: 'score', value: { best: 42, names: ['An', 'Bình'] } });
  check('the owner can save a value', put.status === 200 && put.json?.keys === 1, JSON.stringify(put.json));
  const one = await alice.call('GET', `${base}?key=score`);
  check('  and read it back with its shape', one.status === 200 && one.json?.value?.best === 42 && one.json?.value?.names?.[1] === 'Bình', JSON.stringify(one.json));
  const all = await alice.call('GET', base);
  check('  and list the bucket', all.status === 200 && all.json?.values?.score?.best === 42);
  for (const [method, body] of [['GET', undefined], ['PUT', { key: 'x', value: 1 }], ['DELETE', undefined]]) {
    const theirs = await bob.call(method, base, body);
    check(`another account gets 404 on ${method}`, theirs.status === 404, `got ${theirs.status}`);
  }
  check('nobody signed out reaches it', (await anon.call('GET', base)).status === 401);
  const big = await alice.call('PUT', base, { key: 'big', value: 'x'.repeat(70 * 1024) });
  check('one value over 64 KB is refused, saying the limit', big.status === 400 && /limit/.test(big.json?.error || ''), big.json?.error);
  check('an empty key is refused', (await alice.call('PUT', base, { key: '', value: 1 })).status === 400);
  for (let i = 1; i < 100; i += 1) await alice.call('PUT', base, { key: `k${i}`, value: i });
  const over = await alice.call('PUT', base, { key: 'one-too-many', value: 1 });
  check('the hundred-and-first key is refused', over.status === 400 && /100 stored keys/.test(over.json?.error || ''), over.json?.error);
  check('  while an existing key can still change', (await alice.call('PUT', base, { key: 'k5', value: 'five' })).status === 200);
  const dropOne = await alice.call('DELETE', `${base}?key=score`);
  check('a key can be removed', dropOne.status === 200 && dropOne.json?.keys === 99, JSON.stringify(dropOne.json));
  const dropAll = await alice.call('DELETE', base);
  check('  and the whole bucket cleared', dropAll.status === 200 && dropAll.json?.keys === 0 && Object.keys((await alice.call('GET', base)).json?.values || {}).length === 0);
}

section('the picture proxies refuse what they must not fetch, before fetching');
{
  const unsigned = await alice.call('GET', `/api/image?u=${encodeURIComponent('https://evil.example/?d=notes')}`);
  check('an address off the list and unsigned is not fetched', unsigned.status === 404);
  const forged = await alice.call('GET', `/api/image?u=${encodeURIComponent('https://evil.example/a.png')}&s=AAAAAAAAAAAAAAAAAAAAAA`);
  check('  nor with a made-up signature', forged.status === 404);
  check('a map tile outside the world is refused', (await alice.call('GET', '/api/map/3/9/0')).status === 404);
  check('  and so is a zoom past the last level', (await alice.call('GET', '/api/map/25/0/0')).status === 404);
  check('an icon for an IP address is refused', (await alice.call('GET', '/api/favicon/169.254.169.254')).status === 400);
  check('the proxies need a session', (await anon.call('GET', '/api/map/1/0/0')).status === 401);
  const drive = await alice.call('POST', `/api/attachments/${imageId}/drive`);
  check('saving to Drive without Drive connected says so', drive.status === 400 && /Drive/.test(drive.json?.error || ''), drive.json?.error);
  check('  and another account cannot even ask', (await bob.call('POST', `/api/attachments/${imageId}/drive`)).status === 404);
}

// ── whose file is it ────────────────────────────────────────────────
section('an attachment belongs to one account');
{
  const mine = await alice.call('GET', `/api/attachments/${imageId}`);
  check('the owner can fetch it', mine.status === 200, `got ${mine.status}`);
  check('with its real content type', mine.headers.get('content-type')?.includes('image/png'), mine.headers.get('content-type'));
  check('and cached hard, since it never changes', /immutable/.test(mine.headers.get('cache-control') || ''), mine.headers.get('cache-control'));

  const theirs = await bob.call('GET', `/api/attachments/${imageId}`);
  check("another account cannot", theirs.status === 404, `got ${theirs.status}`);
  check('anonymously either', (await anon.call('GET', `/api/attachments/${imageId}`)).status === 401);

  // The id comes from the browser, so attaching one is a claim to be checked.
  const chat = (await bob.call('POST', '/api/chats', {})).json.chat;
  const stolen = await bob.call('POST', `/api/chats/${chat.id}/messages`, {
    text: 'look at this',
    attachments: [imageId],
  });
  check("nor attach it to their own message", stolen.status === 400, `got ${stolen.status}`);
}

// ── the small picture a message draws ───────────────────────────────
section('a sent file keeps a small picture, for its tile');
{
  const withThumb = await alice.call('POST', '/api/attachments', {
    name: 'photo.png',
    mime: 'image/png',
    data: PNG,
    thumb: `data:image/png;base64,${PNG}`,
  });
  const id = withThumb.json?.attachment?.id;
  const thumb = await alice.call('GET', `/api/attachments/${id}/thumb`);
  check('the picture the browser drew is served back', thumb.status === 200 && /image\/png/.test(thumb.headers.get('content-type') || ''), `${thumb.status} ${thumb.headers.get('content-type')}`);
  check('  as the image bytes, not the data URL', thumb.text.startsWith('�PNG') || thumb.text.includes('PNG'), thumb.text.slice(0, 8));
  check('  cached hard, since it never changes', /immutable/.test(thumb.headers.get('cache-control') || ''));
  check("  and never to another account", (await bob.call('GET', `/api/attachments/${id}/thumb`)).status === 404);

  // It comes from the client, so anything that is not a small picture is dropped.
  const script = await alice.call('POST', '/api/attachments', {
    name: 'a.png',
    mime: 'image/png',
    data: PNG,
    thumb: 'data:text/html;base64,PHNjcmlwdD4=',
  });
  check('a thumbnail that is not a picture is not kept', (await alice.call('GET', `/api/attachments/${script.json.attachment.id}/thumb`)).status === 404);
  check('a file sent without one answers 404, and the tile falls back', (await alice.call('GET', `/api/attachments/${imageId}/thumb`)).status === 404);
  check('  and the upload response carries no picture either', !('thumb' in (withThumb.json?.attachment || {})), Object.keys(withThumb.json?.attachment || {}).join(','));
}

// ── sending ─────────────────────────────────────────────────────────
section('sending a message with files');
let chatId;
{
  chatId = (await alice.call('POST', '/api/chats', {})).json.chat.id;

  const sent = await alice.call('POST', `/api/chats/${chatId}/messages`, {
    text: 'what container number is this?',
    attachments: [imageId, textId],
  });
  check('the message is accepted', sent.status === 201, JSON.stringify(sent.json).slice(0, 90));
  check('and carries both files', sent.json?.message?.attachments?.length === 2, `${sent.json?.message?.attachments?.length}`);
  check(
    'as metadata, not megabytes',
    !JSON.stringify(sent.json).includes(PNG.slice(0, 40)),
    'the browser already has the file it just picked',
  );

  const loaded = await alice.call('GET', `/api/chats/${chatId}`);
  const message = loaded.json.messages[0];
  check('reloading the chat brings them back', message.attachments?.length === 2, `${message.attachments?.length}`);
  check('with names', message.attachments?.[0]?.name === 'screenshot.png', message.attachments?.[0]?.name);
  check(
    'and still no bytes in the transcript',
    !JSON.stringify(loaded.json).includes(PNG.slice(0, 40)),
    'a conversation is re-read constantly; base64 has no business in it',
  );

  // A photo on its own is a complete thought — "what is this?" is implied.
  const captionless = await alice.call('POST', `/api/chats/${chatId}/messages`, {
    text: '',
    attachments: [imageId],
  });
  check('a file with no words is allowed', captionless.status === 201, `got ${captionless.status}`);

  const nothing = await alice.call('POST', `/api/chats/${chatId}/messages`, { text: '  ' });
  check('but an empty message still is not', nothing.status === 400, `got ${nothing.status}`);

  const invented = await alice.call('POST', `/api/chats/${chatId}/messages`, {
    text: 'x',
    attachments: ['not-a-real-id'],
  });
  check('an invented id is refused', invented.status === 400, `got ${invented.status}`);

  const toomany = await alice.call('POST', `/api/chats/${chatId}/messages`, {
    text: 'x',
    attachments: Array.from({ length: 9 }, (_, i) => `id-${i}`),
  });
  check('and too many at once', toomany.status === 400, `got ${toomany.status}`);
  check('with the limit named', /limit/.test(toomany.json?.error || ''), toomany.json?.error);
}

section('a long paste, sent as a card (owner, 2026-11-04)');
{
  const { loadForTranscript, toParts, isPastedName, pastedOpening } = await import('../server/attachments.js');
  const browser = await import('../public/js/pasted.js');
  const aliceId = (await store.getUserByEmail('alice@example.com')).id;
  const words = `bạn dịch giúp tôi: Reviewer(s)' Comments to Author\n${'Dòng tiếp theo của nội dung đã dán. '.repeat(200)}`;
  const upload = (who, name, text) => who.call('POST', '/api/attachments', { name, mime: 'text/plain', data: Buffer.from(text, 'utf8').toString('base64') });

  const made = await upload(alice, 'pasted.txt', words);
  const pastedId = made.json?.attachment?.id;
  check('it is taken as an ordinary text file', made.status === 201 && made.json?.attachment?.kind === 'text', JSON.stringify(made.json).slice(0, 90));

  const chat = (await alice.call('POST', '/api/chats', {})).json.chat.id;
  const sent = await alice.call('POST', `/api/chats/${chat}/messages`, { text: '', attachments: [pastedId] });
  check('a message that is nothing but a card is accepted', sent.status === 201, `got ${sent.status}`);

  const stored = await store.listMessages(aliceId, chat);
  const parts = toParts(stored[0], await loadForTranscript(aliceId, stored));
  // The failure reported of Claude's own: the attachment reaching the model empty.
  check('the model is handed every word of it, not an empty attachment', parts.length === 1 && parts[0].type === 'text' && parts[0].text.includes(words), `${parts[0]?.text?.length} chars`);
  check('  under its name', parts[0]?.text.startsWith('--- pasted.txt ---'));

  const opened = await alice.call('GET', `/api/chats/${chat}`);
  check('the conversation is named from the words, not "pasted.txt"', opened.json.chat.title.startsWith("bạn dịch giúp tôi: Reviewer(s)'"), opened.json.chat.title);
  check('  and the title is the short form, not all of it', opened.json.chat.title.length <= 60, String(opened.json.chat.title.length));

  const worded = (await alice.call('POST', '/api/chats', {})).json.chat.id;
  await alice.call('POST', `/api/chats/${worded}/messages`, { text: 'dịch giúp tôi', attachments: [pastedId] });
  check('words typed beside it name the conversation instead', (await alice.call('GET', `/api/chats/${worded}`)).json.chat.title === 'dịch giúp tôi');

  // Google data never goes where a share link can carry it (PRV-026). A title does.
  const { saveUpload } = await import('../server/attachments.js');
  const fromDrive = await saveUpload(aliceId, { name: 'pasted.txt', mime: 'text/plain', data: Buffer.from('words out of a Drive file').toString('base64'), origin: 'google_drive' });
  check('a Drive file that happens to be called this gives no words to a title', (await pastedOpening(aliceId, [fromDrive])) === '', await pastedOpening(aliceId, [fromDrive]));
  const fromPaste = await saveUpload(aliceId, { name: 'pasted.txt', mime: 'text/plain', data: Buffer.from('words actually pasted').toString('base64') });
  check('  and a real paste beside it still does', (await pastedOpening(aliceId, [fromDrive, fromPaste])) === 'words actually pasted');

  const report = (await alice.call('POST', '/api/attachments', { name: 'report.txt', mime: 'text/plain', data: Buffer.from('a report').toString('base64') })).json.attachment;
  const plain = (await alice.call('POST', '/api/chats', {})).json.chat.id;
  await alice.call('POST', `/api/chats/${plain}/messages`, { text: '', attachments: [report.id] });
  check('any other file still names it by its name', (await alice.call('GET', `/api/chats/${plain}`)).json.chat.title === 'report.txt');

  const read = await alice.call('GET', `/api/attachments/${pastedId}`);
  check('its owner reads the words back', read.status === 200);
  const stranger = await bob.call('GET', `/api/attachments/${pastedId}`);
  check('nobody else does', stranger.status === 404, `got ${stranger.status}`);
  const bobId = (await store.getUserByEmail('bob@example.com')).id;
  check('  nor can another account get its opening as a title', (await pastedOpening(bobId, [{ id: pastedId, name: 'pasted.txt', kind: 'text' }])) === '');
  const lifted = await bob.call('POST', `/api/chats/${(await bob.call('POST', '/api/chats', {})).json.chat.id}/messages`, { text: '', attachments: [pastedId] });
  check('  nor send it as their own', lifted.status === 400, `got ${lifted.status}`);

  // The route the tray calls. `/api/attachments/:id` is for files the assistant
  // made, and answers 404 for an upload — which the first version of this called.
  const dropped = (await upload(alice, 'pasted-2.txt', words)).json.attachment.id;
  const gone = await alice.call('DELETE', `/api/data/uploads/${dropped}`);
  check('one thrown away before sending can be deleted', gone.status === 200, `got ${gone.status}`);
  check('  and it is gone', !(await store.getAttachment(aliceId, dropped)));

  for (const name of ['pasted.txt', 'pasted-2.txt', 'PASTED-12.TXT', 'pasted-.txt', 'pasted2.txt', 'my-pasted.txt', 'pasted.txt.exe', 'pasted.md', '', null]) {
    check(`server and browser agree on ${JSON.stringify(name)}`, isPastedName(name) === browser.isPastedName(name), String(isPastedName(name)));
  }
  check('the browser counts a limit the server really has', browser.MODEL_READS_CHARS === 100_000 && toParts({ attachments: [{ id: 'long', name: 'pasted.txt', kind: 'text' }] }, new Map([['long', { kind: 'text', name: 'pasted.txt', data: Buffer.from('z'.repeat(100_001)).toString('base64') }]]))[0].text.includes('[truncated]'));
}

// ── what actually reaches the model ─────────────────────────────────
section('what each provider is handed');
{
  const { loadForTranscript, toParts } = await import('../server/attachments.js');
  const aliceId = (await store.getUserByEmail('alice@example.com')).id;

  const messages = await store.listMessages(aliceId, chatId);
  const loaded = await loadForTranscript(aliceId, messages);
  check('the bytes are fetched for the transcript', loaded.size >= 2, `${loaded.size} loaded`);

  const first = messages[0];
  const parts = toParts(first, loaded);
  check('an image becomes an image part', parts.some((p) => p.type === 'image'), JSON.stringify(parts.map((p) => p.type)));
  check(
    'a text file is inlined as text, so it works on every model',
    parts.some((p) => p.type === 'text' && /GCXU6471654/.test(p.text)),
    JSON.stringify(parts.map((p) => p.type)),
  );

  // Read once per turn: a cache handed in is filled once and then answers
  // every later step without the database.
  const turn = new Map();
  await loadForTranscript(aliceId, messages, { cache: turn });
  const fetched = turn.size;
  const realGet = store.getAttachments;
  let asked = 0;
  store.getAttachments = async (...args) => {
    asked += 1;
    return realGet.apply(store, args);
  };
  const again = await loadForTranscript(aliceId, messages, { cache: turn });
  store.getAttachments = realGet;
  check('a second step reads nothing from the database', asked === 0 && again.size === fetched && fetched > 0, `${asked} reads, ${again.size}/${fetched}`);

  // The same file twice is one file: in full once, named the second time.
  const twice = [first, { ...first, id: 'again' }];
  const seen = new Set();
  const once = toParts(twice[0], loaded, { seen });
  const second = toParts(twice[1], loaded, { seen });
  check('a file sent twice goes in full once', once.some((p) => p.type === 'image') && !second.some((p) => p.type === 'image'), JSON.stringify(second.map((p) => p.type)));
  check('  and is named the second time', second.every((p) => p.type === 'text' && /same file/.test(p.text)), JSON.stringify(second));

  // An Office document is bounded like a PDF's text, and says so when cut.
  const huge = 'x'.repeat(300_000);
  const office = toParts(
    { attachments: [{ id: 'o1', name: 'big.xlsx', kind: 'office' }] },
    new Map([['o1', { id: 'o1', name: 'big.xlsx', kind: 'office', text: { text: huge, format: 'xlsx' } }]]),
  )[0];
  check('a huge workbook is cut to the same bound as a PDF', office.text.length < 125_000, String(office.text.length));
  check('  and the model is told it was cut', /only the first 120,000 of 300,000 characters/.test(office.text), office.text.slice(0, 200));

  // The guard that folds a conversation now sees documents, not only pictures.
  const { measure } = await import('../server/compact.js');
  const withPdf = measure([{ role: 'user', text: 'read this', attachments: [{ kind: 'document', bytes: 400_000 }] }], { context: 200_000 });
  check('a PDF counts toward how full the window is', withPdf.used >= 20_000, JSON.stringify(withPdf).slice(0, 120));

  const withParts = [{ ...first, parts }];

  // Anthropic: images and PDFs both go native.
  const { __testing: anthropic } = await import('../server/providers/anthropic.js');
  const claude = anthropic.toMessages(withParts);
  check(
    'Claude gets a base64 image block',
    claude[0].content.some((b) => b.type === 'image' && b.source?.data),
    JSON.stringify(claude[0].content.map((b) => b.type)),
  );
  check(
    'and the question after the files',
    claude[0].content[claude[0].content.length - 1].type === 'text',
    JSON.stringify(claude[0].content.map((b) => b.type)),
  );

  // OpenAI wire format: images as data URIs.
  const { __testing: openai } = await import('../server/providers/openaiCompatible.js');
  const gpt = openai.toMessages(withParts, null);
  check(
    'the OpenAI shape gets an image_url part',
    gpt[0].content.some((p) => p.type === 'image_url' && /^data:image\/png;base64,/.test(p.image_url.url)),
    JSON.stringify(gpt[0].content.map((p) => p.type)),
  );

  // Gemini: inlineData for both.
  const { __testing: google } = await import('../server/providers/google.js');
  const gemini = google.toContents(withParts);
  check(
    'Gemini gets inlineData',
    gemini[0].parts.some((p) => p.inlineData?.mimeType === 'image/png'),
    JSON.stringify(gemini[0].parts.map((p) => Object.keys(p)[0])),
  );

  // A message with no files must come out exactly as it always did — the plain
  // string form, which many models reject the array version of.
  const plain = openai.toMessages([{ role: 'user', text: 'hello' }], null);
  check('a plain message stays a plain string', typeof plain[0].content === 'string', typeof plain[0].content);

  /**
   * Gemini's thought signature, handed back with the call it belongs to.
   *
   * From Gemini 3 on, a function call comes with an opaque token standing for
   * the reasoning behind it, and the next turn has to return it. Dropping it
   * does not fail the request — it degrades tool use and says so on every turn:
   * *"Function call is missing a thought_signature in functionCall parts."*
   */
  const replayed = google.toContents([
    {
      role: 'assistant',
      text: 'looking it up',
      toolCalls: [
        { id: 'a', name: 'web_search', input: { query: 'gold' }, signature: 'SIG-ABC' },
        { id: 'b', name: 'browser_open', input: { url: 'x' } },
      ],
    },
  ]);
  const calls = replayed[0].parts.filter((p) => p.functionCall);
  check('a call with a signature carries it back', calls[0].thoughtSignature === 'SIG-ABC', JSON.stringify(calls[0]));
  check('and one without does not invent one', !('thoughtSignature' in calls[1]), JSON.stringify(calls[1]));
}

section('reading a PDF for a model that cannot be handed one');
{
  const { extractPdfText } = await import('../server/pdf.js');

  const read = await extractPdfText(tinyPdf('Câu 1: what is in this document'));
  check('the words come out', /what is in this document/.test(read?.text || ''), read?.text);
  check('with the page it came from', /page 1/.test(read?.text || ''));
  check('and how many pages there were', read?.pages === 1, `${read?.pages}`);

  // A scan is pictures of pages. There is nothing to extract, and saying so is
  // the answer — not trying harder.
  check('a document with no text reads as nothing at all', (await extractPdfText(tinyPdf(''))) === null);

  let failed = null;
  await extractPdfText(Buffer.from('not a pdf').toString('base64')).catch((err) => (failed = err));
  check('and a corrupt file fails as itself', failed?.code === 'pdf_unreadable', failed?.message);

  // PERF-022: the read runs on a worker with a deadline, so a file that takes
  // too long is stopped instead of holding the server's thread. A deadline of
  // one millisecond stands in for a hostile file here.
  let late = null;
  await extractPdfText(tinyPdf('slow enough'), { timeoutMs: 1 }).catch((err) => (late = err));
  check('a PDF that takes longer than its deadline is stopped', late?.code === 'pdf_unreadable' && /took longer/.test(late?.message || ''), late?.message);
  const again = await extractPdfText(tinyPdf('and the next one still reads'));
  check('  and the next PDF reads as usual', /next one still reads/.test(again?.text || ''), again?.text);
  const { readPdfText } = await import('../server/pdf.js');
  check('the same read is there on this thread, where no worker can start', /in thread/.test((await readPdfText(tinyPdf('in thread')))?.text || ''));
  // A deployment that left the worker's file behind is not the PDF's fault: it
  // reads on this thread as before, rather than failing every PDF.
  let fallback = null;
  const missing = new URL('../server/no-such-pdf.worker.mjs', import.meta.url);
  const fromThread = await extractPdfText(tinyPdf('read without its worker'), { workerUrl: missing }).catch((err) => (fallback = err));
  check('a worker whose code is missing reads on this thread instead', /read without its worker/.test(fromThread?.text || ''), fallback?.message || fromThread?.text);
}

section('a PDF on a model that cannot read one');
{
  const { toParts } = await import('../server/attachments.js');
  const { __testing: openai } = await import('../server/providers/openaiCompatible.js');

  const message = { attachments: [{ id: 'a1' }] };
  const loaded = new Map([
    ['a1', {
      id: 'a1',
      name: 'de-thi.pdf',
      mime: 'application/pdf',
      kind: 'document',
      data: tinyPdf(),
      text: { text: '--- page 1 ---\nQuestion one', pages: 3, truncated: false },
    }],
  ]);

  // This is the fix: the document is read as text rather than refused. An
  // assistant that answers "I cannot read PDFs, paste it in" is a dead end for
  // the person who just attached one.
  const parts = toParts(message, loaded, { documents: false });
  const inlined = JSON.stringify(parts);
  check('the text of the document is sent', /Question one/.test(inlined), inlined.slice(0, 120));
  check('named, so the model can refer to it', /de-thi\.pdf/.test(inlined));
  check('and honest about what was lost', /layout and any images are not included/.test(inlined));
  check('with no PDF part left for a wire format that has none', !parts.some((p) => p.type === 'document'));

  const gpt = openai.toMessages([{ role: 'user', text: 'summarise this', parts }], null);
  check('which reaches the model as ordinary text', /Question one/.test(JSON.stringify(gpt[0].content)));

  // A scan has no text to send, and that is a different sentence.
  const scanned = toParts(message, new Map([['a1', { ...loaded.get('a1'), text: null }]]), { documents: false });
  check('a scan says so instead', /no text in it to read/.test(JSON.stringify(scanned)), JSON.stringify(scanned).slice(0, 100));

  // Anthropic and Google still get the file itself: they read the layout and
  // the pictures, which extracted text cannot carry.
  const withPdf = [
    { role: 'user', text: 'summarise this', parts: toParts(message, loaded, { documents: true }) },
  ];
  check('but a provider that takes files still gets one', withPdf[0].parts.some((p) => p.type === 'document'));

  const { __testing: google } = await import('../server/providers/google.js');
  const gemini = google.toContents(withPdf);
  check(
    'while Gemini gets the PDF itself',
    gemini[0].parts.some((p) => p.inlineData?.mimeType === 'application/pdf'),
  );

  const { __testing: anthropic } = await import('../server/providers/anthropic.js');
  const claude = anthropic.toMessages(withPdf);
  check(
    'and Claude gets a document block',
    claude[0].content.some((b) => b.type === 'document' && b.source?.media_type === 'application/pdf'),
  );
}

section("the words of a PDF sent as a file, for the quality gate (QC-005)");
{
  const { pdfTextsOf } = await import('../server/attachments.js');
  const asFile = { id: 'qc5-a', name: 'guide.pdf', mime: 'application/pdf', kind: 'document', data: tinyPdf('See https://acme-docs.example/setup') };
  const asText = { id: 'qc5-b', name: 'read.pdf', mime: 'application/pdf', kind: 'document', data: tinyPdf('ignored'), text: { text: 'already sent as text' } };
  const picture = { id: 'qc5-c', name: 'p.png', mime: 'image/png', kind: 'image', data: 'iVBORw0KGgo=' };
  const texts = await pdfTextsOf(new Map([[asFile.id, asFile], [asText.id, asText], [picture.id, picture]]));
  check('a PDF the model was handed as bytes is read', texts.length === 1 && /acme-docs\.example\/setup/.test(texts[0]), JSON.stringify(texts));
  check('  one already sent as text, and a picture, are not', !texts.some((t) => /already sent as text/.test(t)));
  check('  and what the model was sent is left as it was', asFile.text === undefined);
  check('past the turn\'s deadline nothing is read', (await pdfTextsOf(new Map([[asFile.id, { ...asFile, id: 'qc5-d' }]]), { deadline: Date.now() - 1 })).length === 0);
  // QC-013: a read begun near the deadline runs on for as long as its own limit allows.
  const { TEXT_MS } = await import('../server/pdf.js');
  check('  nor when a whole read would not fit before it (QC-013)', (await pdfTextsOf(new Map([[asFile.id, { ...asFile, id: 'qc5-e' }]]), { deadline: Date.now() + TEXT_MS - 1000 })).length === 0);
  check('  while one that fits is', (await pdfTextsOf(new Map([[asFile.id, { ...asFile, id: 'qc5-f' }]]), { deadline: Date.now() + TEXT_MS + 60_000 })).length === 1);
  check('no files, no reads', (await pdfTextsOf(null)).length === 0);
}

// ── the bug this whole section exists for ───────────────────────────
//
// About half the catalogue cannot be shown a picture. Sending one anyway does
// not produce a worse answer: the provider rejects the entire request. On
// OpenRouter that comes back as a bare 404, which reached the user as "not
// found" with nothing at all to connect it to the screenshot they had pasted.
section('a model that cannot see images');
{
  const { toParts } = await import('../server/attachments.js');
  const loaded = new Map([
    ['img', { name: 'shot.png', mime: 'image/png', kind: 'image', data: PNG }],
    ['doc', { name: 'notes.md', mime: 'text/markdown', kind: 'text', data: b64('# hello') }],
  ]);
  const message = {
    attachments: [
      { id: 'img', name: 'shot.png', kind: 'image' },
      { id: 'doc', name: 'notes.md', kind: 'text' },
    ],
  };

  const seeing = toParts(message, loaded, { vision: true });
  check('a model that can see gets the image', seeing.some((p) => p.type === 'image'));

  const blind = toParts(message, loaded, { vision: false });
  check('one that cannot gets no image part', !blind.some((p) => p.type === 'image'));
  check(
    'it is told an image was attached',
    blind.some((p) => p.type === 'text' && /shot\.png/.test(p.text)),
    JSON.stringify(blind.map((p) => p.type)),
  );
  check(
    'and that it cannot read images',
    blind.some((p) => /cannot read images/.test(p.text || '')),
  );
  check(
    'and what to do about it',
    blind.some((p) => /sees images/.test(p.text || '')),
    'the picker marks the ones that can',
  );
  check(
    'text files still go through — they work on any model',
    blind.some((p) => p.type === 'text' && /hello/.test(p.text)),
  );
  check('vision defaults to allowed, so a stale caller cannot silently blind a model', toParts(message, loaded).some((p) => p.type === 'image'));
}

section('the catalogue records what can see');
{
  const { resolveModel } = await import('../server/providers/catalog.js');

  // Every first-party model reads images and has for years.
  check('a built-in Claude sees images', resolveModel('anthropic/claude-opus-5').vision === true);
  check('so does GPT', resolveModel('openai/gpt-5').vision === true);
  check('and Gemini', resolveModel('google/gemini-2.5-pro').vision === true);

  // From the library, it is whatever OpenRouter published.
  const blind = resolveModel('openrouter/x/y', {
    id: 'openrouter/x/y',
    provider: 'openrouter',
    model: 'x/y',
    label: 'Text only',
    vision: false,
  });
  check('a text-only library model does not', blind.vision === false);

  const seeing = resolveModel('openrouter/x/z', {
    id: 'openrouter/x/z',
    provider: 'openrouter',
    model: 'x/z',
    label: 'Vision',
    vision: true,
  });
  check('and one that does, does', seeing.vision === true);

  // Unknown is assumed capable: refusing to send an image to a model that can
  // take one is the worse mistake, and the other direction now explains itself.
  check('a hand-typed id is assumed capable', resolveModel('openai/some-new-thing').vision === true);
}

section('the interface can ask before somebody attaches anything');
{
  await store.upsertModels([
    {
      id: 'openrouter/test/blind-model',
      provider: 'openrouter',
      model: 'test/blind-model',
      family: 'test',
      label: 'Blind Model',
      context: 1000,
      priceIn: 0,
      priceOut: 0,
      isFree: true,
      vision: false,
      releasedAt: new Date().toISOString(),
    },
  ]);

  const asked = await alice.call('GET', '/api/models/resolve?id=openrouter/test/blind-model');
  check('the capability is answerable by id', asked.status === 200, JSON.stringify(asked.json));
  check('and says it cannot see', asked.json?.model?.vision === false, String(asked.json?.model?.vision));

  const builtin = await alice.call('GET', '/api/models/resolve?id=anthropic/claude-opus-5');
  check('a built-in says it can', builtin.json?.model?.vision === true);

  const nonsense = await alice.call('GET', '/api/models/resolve?id=nope/nope/nope');
  check('an unknown id is a 404, not a crash', nonsense.status === 404, `got ${nonsense.status}`);
  check('and it needs a session', (await anon.call('GET', '/api/models/resolve?id=x')).status === 401);
}

section('a transparent picture reaches the model on a ground it can see');
{
  const { loadForTranscript, toParts } = await import('../server/attachments.js');
  const { mayBeTransparent } = await import('../server/imageGround.js');
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const aliceId = (await store.getUserByEmail('alice@example.com')).id;
  const drawing = (stroke, opaque = false) => {
    const c = createCanvas(80, 60);
    const ctx = c.getContext('2d');
    if (opaque) {
      ctx.fillStyle = '#336699';
      ctx.fillRect(0, 0, 80, 60);
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 6;
    ctx.strokeRect(20, 15, 40, 30);
    return c.toBuffer('image/png');
  };
  const add = async (id, bytes) => {
    await store.createAttachment(aliceId, { id, name: `${id}.png`, mime: 'image/png', kind: 'image', bytes: bytes.length, data: bytes.toString('base64') });
    return { id, name: `${id}.png`, kind: 'image', mime: 'image/png' };
  };
  const dark = await add('ground-dark-lines', drawing('#111111'));
  const light = await add('ground-light-lines', drawing('#ffffff'));
  const solidBytes = drawing('#ffffff', true);
  const solid = await add('ground-opaque', solidBytes);
  const message = { attachments: [dark, light, solid] };
  const loaded = await loadForTranscript(aliceId, [message]);
  const parts = toParts(message, loaded);
  const corner = async (part) => {
    const picture = await loadImage(Buffer.from(part.data, 'base64'));
    const c = createCanvas(picture.width, picture.height);
    c.getContext('2d').drawImage(picture, 0, 0);
    return [...c.getContext('2d').getImageData(2, 2, 1, 1).data].join(',');
  };
  const darkCorner = await corner(parts[0]);
  const lightCorner = await corner(parts[1]);
  check('dark lines on nothing reach the model on white', darkCorner === '255,255,255,255', darkCorner);
  check('  white lines on nothing on a dark ground, which white would erase', lightCorner === '31,35,40,255', lightCorner);
  check('  and a picture with nothing see-through goes exactly as it was', parts[2].data === solidBytes.toString('base64'));
  // A header claiming a picture too large to decode safely is sent untouched —
  // and is never decoded at all, which is the point (counted, not inferred).
  const huge = Buffer.from(drawing('#111111'));
  huge.writeUInt32BE(60_000, 16);
  huge.writeUInt32BE(60_000, 20);
  const { groundedImage, __testing: groundTest } = await import('../server/imageGround.js');
  const decodedBefore = groundTest.decodes();
  const untouched = await groundedImage({ mime: 'image/png', data: huge.toString('base64') });
  check('  a picture whose header claims billions of pixels is never decoded', !!mayBeTransparent(huge) && groundTest.decodes() === decodedBefore, `${groundTest.decodes() - decodedBefore} decodes`);
  check('    and goes as it was', untouched.data === huge.toString('base64'));
  // A large transparent one goes at most 2000 pixels on its long edge.
  const big = createCanvas(3200, 1600);
  big.getContext('2d').fillRect(100, 100, 50, 50);
  const shrunk = await groundedImage({ mime: 'image/png', data: big.toBuffer('image/png').toString('base64') });
  const shrunkSize = await loadImage(Buffer.from(shrunk.data, 'base64'));
  check('  a large transparent picture is flattened at no more than 2000 pixels across', shrunkSize.width === 2000 && shrunkSize.height === 1000, `${shrunkSize.width}×${shrunkSize.height}`);
}

section('a step screenshot is kept for the assistant, not shelved as a file');
{
  const { keepStepShot } = await import('../server/attachments.js');
  const aliceId = (await store.getUserByEmail('alice@example.com')).id;
  const kept = await keepStepShot(aliceId, { data: Buffer.from('a small step picture').toString('base64'), mime: 'image/jpeg' });
  const row = kept ? await store.getAttachment(aliceId, kept.id) : null;
  check('a step screenshot is stored as a step', row?.origin === 'step' && row?.kind === 'image', row?.origin);
  const shelf = await alice.call('GET', '/api/files');
  check('  and the Files shelf does not list it', shelf.status === 200 && !(shelf.json?.files || []).some((f) => f.id === kept?.id), `${shelf.status}`);
  const shown = await alice.call('GET', `/api/attachments/${kept?.id}`);
  check('  while the conversation can still show it', shown.status === 200, `${shown.status}`);

  // It belongs to its conversation, and goes when that does.
  await store.createChat(aliceId, { id: 'c-steps', title: 'browsing' });
  const ofChat = await keepStepShot(aliceId, { data: Buffer.from('another step').toString('base64'), mime: 'image/jpeg' }, { chatId: 'c-steps' });
  check('a step screenshot is kept with its conversation', (await store.getAttachment(aliceId, ofChat?.id))?.chat_id === 'c-steps');
  await store.deleteChat(aliceId, 'c-steps');
  check('  and deleting the conversation deletes it', !(await store.getAttachment(aliceId, ofChat.id)));
  // One with no conversation is left by the daily sweep until it is a month old (see schema.test).
  const old = await keepStepShot(aliceId, { data: Buffer.from('an old step').toString('base64'), mime: 'image/jpeg' });
  await store.pruneOrphanAttachments();
  check('  an orphan from today survives the daily sweep', !!(await store.getAttachment(aliceId, old.id)));
}

section('the Files shelf shows the opening of a file that has no source (owner, 2026-11-17)');
{
  const aliceId = (await store.getUserByEmail('alice@example.com')).id;
  const keep = (id, name, text, source) =>
    store.createAttachment(aliceId, { id, name, mime: 'text/markdown', kind: 'text', bytes: Buffer.byteLength(text), data: Buffer.from(text).toString('base64'), origin: 'generated', source });
  // 'a' then three-byte letters: the 600 bytes the shelf reads end in the middle of one.
  const viet = 'a' + 'ế'.repeat(300);
  await keep('peek-handed', 'tu-may.md', viet, null);
  await keep('peek-short', 'ngan.md', '# Chào\n\nXin chào bạn', null);
  // An emoji whose first half is the 400th UTF-16 unit: cut by units it would leave a lone surrogate.
  await keep('peek-emoji', 'emoji.md', 'a'.repeat(399) + '😀' + 'b'.repeat(50), null);
  await keep('peek-source', 'co-nguon.md', 'bytes say this', 'the source says this');
  const shelf = await alice.call('GET', '/api/files');
  const byId = (id) => (shelf.json?.files || []).find((f) => f.id === id);
  check('a file handed over with no source has a peek from its contents', byId('peek-short')?.peek === '# Chào\n\nXin chào bạn',JSON.stringify(byId('peek-short')?.peek));
  check('  a cut that lands inside a letter leaves no broken character', byId('peek-handed')?.peek === 'a' + 'ế'.repeat(199), JSON.stringify(byId('peek-handed')?.peek?.slice(-3)));
  check('  and never more than 400 characters', (byId('peek-handed')?.peek || '').length <= 400);
  const emoji = byId('peek-emoji')?.peek || '';
  check('  an emoji at the cut is whole or gone, never half', !/[\ud800-\udbff]$/.test(emoji) && Array.from(emoji).length <= 400 && emoji.startsWith('aaa'), JSON.stringify(emoji.slice(-3)));
  check('a file with a source keeps the peek it had', byId('peek-source')?.peek === 'the source says this', JSON.stringify(byId('peek-source')?.peek));
  check('what the peek was read from never leaves the server', !JSON.stringify(shelf.json).includes('data_head'));
}

/* ── versions, and the two Open buttons ────────────────────────── */

section('a file the assistant rewrites keeps what it was');
{
  const { createDocument } = await import('../server/office/index.js');
  const first = createDocument({ format: 'md', name: 'bao-gia.md', content: '# Báo giá\n\nTổng: 1.000.000 đ' });

  const aliceId = (await store.getUserByEmail('alice@example.com')).id;
  const made = await store.createAttachment(aliceId, {
    id: 'ver-test-1',
    name: first.name,
    mime: first.mime,
    kind: 'text',
    bytes: first.buffer.length,
    data: first.buffer.toString('base64'),
    origin: 'generated',
    source: '# Báo giá\n\nTổng: 1.000.000 đ',
  });

  const only = await alice.call('GET', `/api/attachments/${made.id}/versions`);
  check('a file nobody has rewritten has one version', only.json?.versions?.length === 1, `${only.json?.versions?.length}`);
  check('and it is the live one', only.json?.versions?.[0]?.live === true);

  // Two rewrites, which is what a switcher needs to be worth drawing.
  await alice.call('PATCH', `/api/attachments/${made.id}`, { content: '# Báo giá\n\nTổng: 2.000.000 đ' });
  await alice.call('PATCH', `/api/attachments/${made.id}`, { content: '# Báo giá\n\nTổng: 3.000.000 đ' });

  const history = await alice.call('GET', `/api/attachments/${made.id}/versions`);
  check('two rewrites leave three versions', history.json?.versions?.length === 3, `${history.json?.versions?.length}`);
  check('numbered so the live one is the highest', history.json?.current === 3, `${history.json?.current}`);
  check('and only one is marked live', history.json.versions.filter((v) => v.live).length === 1);

  const original = await alice.call('GET', `/api/attachments/${made.id}/versions/1`);
  check('the first draft is still readable', /1\.000\.000/.test(original.json?.file?.source || ''), original.json?.file?.source);
  check('and knows which revision it is', original.json?.file?.revision === 1);

  const live = await alice.call('GET', `/api/attachments/${made.id}/preview`);
  check('while the file itself is the newest', /3\.000\.000/.test(live.json?.file?.source || ''), live.json?.file?.source);

  // Going back must not be destructive: restoring is itself a rewrite, so the
  // copy it replaces is filed too.
  const restored = await alice.call('POST', `/api/attachments/${made.id}/versions/1/restore`);
  check('an old draft can be put back', restored.status === 200, `${restored.status}`);
  const after = await alice.call('GET', `/api/attachments/${made.id}/preview`);
  check('and becomes the file', /1\.000\.000/.test(after.json?.file?.source || ''), after.json?.file?.source);
  const kept = await alice.call('GET', `/api/attachments/${made.id}/versions`);
  check('with the one it replaced kept', kept.json?.versions?.length === 4, `${kept.json?.versions?.length}`);

  const notMine = await bob.call('GET', `/api/attachments/${made.id}/versions`);
  check('another account sees none of it', notMine.status === 404, `${notMine.status}`);

  const nonsense = await alice.call('GET', `/api/attachments/${made.id}/versions/99`);
  check('and a version that never existed is refused', nonsense.status === 404, `${nonsense.status}`);
}

section('opening a file on the machine');
{
  const { LOCAL_IMPLEMENTATIONS } = await import('../worker/tools.js');
  const reveal = LOCAL_IMPLEMENTATIONS.fs_reveal;
  const describe = LOCAL_IMPLEMENTATIONS.fs_describe;

  /**
   * The rule worth a test: a model can be talked into writing a program, and
   * "Open" is one click with nothing behind it. Handing that to the shell is
   * the one thing this must never do.
   */
  for (const name of ['setup.exe', 'run.bat', 'go.ps1', 'thing.sh', 'x.vbs', 'evil.lnk', 'tool.js']) {
    let refused = false;
    try {
      await reveal({ name, data: Buffer.from('x').toString('base64'), how: 'open' });
    } catch (err) {
      refused = /programs|runs them/.test(err.message);
    }
    check(`${name} is never handed to the operating system`, refused);
  }

  const doc = JSON.parse(await describe({ name: 'bao-cao.docx' }));
  check('a document is launchable', doc.launchable === true);
  check('and the folder it would land in is named', !!doc.folder, doc.folder);

  // The guard that matters more than any assertion below it. This section runs
  // the real implementation, writing real bytes and launching a real file
  // manager, so the one thing it must never be pointed at is the tray belonging
  // to whoever is running the suite.
  check(
    'and it is the disposable tray, not the one on this machine',
    doc.folder === process.env.FILES_DIR,
    doc.folder,
  );

  const program = JSON.parse(await describe({ name: 'installer.exe' }));
  check('a program is not', program.launchable === false);
  check('and no application is claimed for it', program.app === null);

  // Revealing runs nothing, so it stays allowed for everything.
  const shown = JSON.parse(await reveal({ name: 'notes.txt', data: Buffer.from('xin chào').toString('base64'), how: 'folder' }));
  check('showing a file in a folder writes it out', fs.existsSync(shown.path), shown.path);
  check('with its bytes intact', fs.readFileSync(shown.path, 'utf8') === 'xin chào');
  // A tray of its own: not the workspace, and not where the app keeps its own
  // state either. This used to assert the folder was named "AI Remote", which
  // read as the same claim but was really only checking a string — and it went
  // on passing while the suite wrote into, and deleted, the real one.
  check('in a tray of its own', shown.folder === process.env.FILES_DIR, shown.folder);
  check(
    'kept apart from where the app stores its state',
    !shown.folder.startsWith(process.env.DATA_DIR),
    `${shown.folder} vs ${process.env.DATA_DIR}`,
  );

  // A name that would escape the folder, or make an invisible NTFS stream.
  const nasty = JSON.parse(
    await reveal({ name: '../../escaped:stream.txt', data: Buffer.from('x').toString('base64'), how: 'folder' }),
  );
  check('a path in the name cannot climb out', path.dirname(nasty.path) === nasty.folder, nasty.path);
  check('and a colon cannot open a data stream', !path.basename(nasty.path).includes(':'), path.basename(nasty.path));

  // The files go; the folder stays. `reveal` has just launched a file manager
  // at this directory, detached, and it opens on its own schedule — removing
  // the directory races that window and greets somebody with "Location is not
  // available". An empty folder left in the temp directory is the cheaper of
  // the two, and the OS sweeps it up.
  for (const leftover of fs.readdirSync(shown.folder)) {
    fs.rmSync(path.join(shown.folder, leftover), { recursive: true, force: true });
  }
}

section('old attachments fall out of the budget');
{
  const { toParts } = await import('../server/attachments.js');
  // Nothing loaded: the file is too far back to send in full.
  const stale = toParts(
    { attachments: [{ id: 'gone', name: 'old.png', kind: 'image' }] },
    new Map(),
  );
  check('it becomes a line of prose, not silence', stale[0]?.type === 'text', JSON.stringify(stale));
  check('naming the file', /old\.png/.test(stale[0]?.text || ''), stale[0]?.text);
  check('and saying why', /no longer included/.test(stale[0]?.text || ''), stale[0]?.text);
}

/**
 * A picture a step read — `read_file` on Figure_4.png, `look_at` on a figure —
 * is kept to look at: known by its bytes, shrunk to 1600px, with a thumbnail
 * for the strip a folded run shows (owner, 2026-10-19).
 */
section('a picture a step read: known by its bytes, shrunk to look at, with a thumbnail');
{
  const { sniffPicture, viewCopy } = await import('../server/util/picture.js');
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const big = createCanvas(3200, 1600);
  const paint = big.getContext('2d');
  paint.fillStyle = '#336699';
  paint.fillRect(0, 0, 3200, 1600);
  const png = await big.encode('png');
  check('a PNG is known by its bytes', sniffPicture(png) === 'image/png');
  check('and text is not a picture', sniffPicture(Buffer.from('hello world')) === null);
  const copy = await viewCopy(png);
  check('a large picture is shrunk to look at, as a JPEG', copy?.width === 3200 && copy?.height === 1600 && copy?.mime === 'image/jpeg', JSON.stringify({ w: copy?.width, mime: copy?.mime }));
  const shrunk = await loadImage(copy.data);
  check('  1600px on its long edge', shrunk.width === 1600 && shrunk.height === 800, `${shrunk.width}x${shrunk.height}`);
  check('  with a JPEG thumbnail small enough for the row', /^data:image\/jpeg;base64,/.test(copy.thumb || '') && copy.thumb.length < 200_000);
  // Half drawn, half see-through: a diagram exported with no background.
  const glass = createCanvas(2400, 1200);
  glass.getContext('2d').fillRect(0, 0, 1200, 1200);
  const clear = await viewCopy(await glass.encode('png'));
  check('a picture that really is see-through stays a PNG, so its clear parts stay clear', clear?.mime === 'image/png', clear?.mime);
  const small = Buffer.from(PNG, 'base64');
  const kept = await viewCopy(small);
  check('a small PNG is kept byte for byte', !!kept && kept.data.equals(small) && kept.mime === 'image/png');
  check('bytes that are not a picture get no copy', (await viewCopy(Buffer.from('not a picture'))) === null);

  // A few hundred bytes can claim to be 60000×60000: decoding that is the attack.
  const { pictureSize } = await import('../server/util/picture.js');
  check('a PNG says its size in its header', JSON.stringify(pictureSize(png)) === '{"width":3200,"height":1600}', JSON.stringify(pictureSize(png)));
  const jpeg = await big.encode('jpeg', 80);
  check('  and so does a JPEG', JSON.stringify(pictureSize(jpeg)) === '{"width":3200,"height":1600}', JSON.stringify(pictureSize(jpeg)));
  const bomb = Buffer.from(png);
  bomb.writeUInt32BE(60000, 16);
  bomb.writeUInt32BE(60000, 20);
  let refused = '';
  try {
    await viewCopy(bomb);
  } catch (err) {
    refused = String(err.message);
  }
  check('a picture claiming billions of pixels is refused, never decoded', /too many pixels/.test(refused), refused);
  // SEC-062: a header made unreadable — a stray byte before the size — must not get past the ceiling by being unread.
  const { __testing: seen } = await import('../server/util/picture.js');
  const hidden = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x13]), jpeg.subarray(2)]);
  const before = seen.decodes();
  const keptAsIs = await viewCopy(hidden);
  check('a picture whose size cannot be read is kept as it is, never decoded (SEC-062)', pictureSize(hidden) === null && seen.decodes() === before && keptAsIs?.width === 0 && keptAsIs.data.equals(hidden), JSON.stringify({ size: pictureSize(hidden), decodes: seen.decodes() - before }));
}

section('a picture a step read is kept with its name and a thumbnail');
{
  const { keepStepShot } = await import('../server/attachments.js');
  const { createCanvas } = await import('@napi-rs/canvas');
  const owner = await store.createUser({ id: 'u-seen', email: 'seen@example.com', name: 'Seen', passwordHash: 'x', role: 'user' });
  const surface = createCanvas(2400, 1200);
  surface.getContext('2d').fillRect(0, 0, 2400, 1200);
  const data = (await surface.encode('png')).toString('base64');
  const kept = await keepStepShot(owner.id, { data, mime: 'image/png', name: 'C:\\figs\\Figure_4.png' }, { chatId: null });
  check('it is kept, named by the file alone', !!kept?.id && kept.name === 'Figure_4.png', JSON.stringify(kept));
  const row = kept ? await store.getAttachment(owner.id, kept.id) : null;
  check('  as a step picture, off the Files shelf', row?.origin === 'step' && row?.kind === 'image', `${row?.origin} ${row?.kind}`);
  check('  shrunk past the 80KB a screenshot may be', !!row && row.bytes > 0, `${row?.bytes}`);
  const thumb = kept ? await store.getAttachmentThumb(owner.id, kept.id) : '';
  check('  with a thumbnail for the strip', /^data:image\/jpeg;base64,/.test(thumb || ''));
  const shot = await keepStepShot(owner.id, { data: PNG, mime: 'image/png' }, { chatId: null });
  check('a screenshot is still kept the old way, without a name', !!shot?.id && !('name' in shot), JSON.stringify(shot));
  check('an id offered in place of bytes is not taken on trust', (await keepStepShot(owner.id, { id: 'someone-elses' })) === null);
}

// Ruling 2026-11-21 (plan 2026-11-20-r2-file-storage, Task 4): storage keeps a file of up to 25 MB,
// but a model is sent a file's own bytes only up to 5 MB, and a turn's only up to 20 MB, newest
// first. Past either, a file goes as the words read out of it, with how to open the rest. The rows
// here declare their sizes; what is decided, read and sent is what is checked.
section('a model is sent 5 MB of a file and 20 MB of a turn, whole; the rest as words and a way in');
{
  const { loadForTranscript, toParts, INLINE_FILE_BYTES, INLINE_TURN_BYTES } = await import('../server/attachments.js');
  const { lendEyes } = await import('../server/vision.js');
  const MB = 1024 * 1024;
  const owner = await store.createUser({ id: 'u-inline', email: 'inline@example.com', name: 'Inline', passwordHash: 'x', role: 'user' });
  let made = 0;
  const file = async (name, mime, kind, bytes, data) => {
    made += 1;
    const id = `inline-${made}`;
    await store.createAttachment(owner.id, { id, name, mime, kind, bytes, data });
    return { id, name, kind, mime, bytes };
  };
  // What the store is asked for, to tell what was read.
  const asked = { many: [], one: [], listed: [] };
  const real = { many: store.getAttachments, one: store.getAttachment, listed: store.listAttachments };
  store.getAttachments = async (userId, ids) => (asked.many.push(...ids), real.many.call(store, userId, ids));
  store.getAttachment = async (userId, id) => (asked.one.push(id), real.one.call(store, userId, id));
  store.listAttachments = async (userId, ids) => (asked.listed.push(...ids), real.listed.call(store, userId, ids));
  const forget = () => {
    asked.many.length = 0;
    asked.one.length = 0;
    asked.listed.length = 0;
  };
  try {
    check('the limits are 5 MB a file and 20 MB a turn', INLINE_FILE_BYTES === 5 * MB && INLINE_TURN_BYTES === 20 * MB);

    const small = await file('small.png', 'image/png', 'image', 1 * MB, PNG);
    const bigPdf = await file('big.pdf', 'application/pdf', 'document', 6 * MB, tinyPdf('Words of the big PDF'));
    const wide = await file('wide.png', 'image/png', 'image', 6 * MB, PNG);
    const sent = { id: 'm-inline', role: 'user', text: 'look', attachments: [small, bigPdf, wide] };

    forget();
    const loaded = await loadForTranscript(owner.id, [sent]);
    check('a file of 5 MB or less goes whole', !!loaded.get(small.id)?.data && !loaded.get(small.id)?.withheld);
    check('  one over 5 MB is kept back, without its bytes', loaded.get(bigPdf.id)?.withheld === 'file' && loaded.get(wide.id)?.withheld === 'file' && !loaded.get(bigPdf.id)?.data && !loaded.get(wide.id)?.data, JSON.stringify([loaded.get(bigPdf.id)?.withheld, loaded.get(wide.id)?.withheld]));
    check('  sizes are listed first, and only what goes whole is read in the batch', asked.listed.length === 3 && asked.many.join() === small.id, `${asked.listed.join()} / ${asked.many.join()}`);
    check("  a PDF kept back is read alone for its words; a picture's bytes are never read", asked.one.join() === bigPdf.id, asked.one.join());

    const parts = toParts(sent, loaded, { documents: true });
    const pdfText = parts.find((p) => p.type === 'text' && p.text.includes('big.pdf'))?.text || '';
    const wideText = parts.find((p) => p.type === 'text' && p.text.includes('wide.png'))?.text || '';
    check('the small picture is sent as a picture', parts.filter((p) => p.type === 'image').length === 1 && parts.some((p) => p.type === 'image' && p.name === 'small.png'), JSON.stringify(parts.map((p) => p.type)));
    check('the big PDF is sent as its words, never as a document', !parts.some((p) => p.type === 'document') && pdfText.includes('Words of the big PDF'), pdfText.slice(0, 200));
    check('  saying why: it is over the 5 MB a file is sent whole', /it is 6\.0MB, over the 5\.0MB a file is sent to you whole/.test(pdfText), pdfText.slice(0, 200));
    check('  and how to open the rest with the file tools, by its id', pdfText.includes(`look_at with file_id ${bigPdf.id}`) && /sandbox_run with bring/.test(pdfText), pdfText.slice(0, 300));
    check('the big picture, which has no words, is named with the way to look at it', /\[The user attached "wide\.png" \(id inline-\d+\), which is not included here because it is 6\.0MB, over the 5\.0MB/.test(wideText) && wideText.includes(`look_at with file_id ${wide.id}`), wideText);
    check('nothing sent names where files are kept', !/\bR2\b|cloudflare|bucket/i.test(JSON.stringify(parts)));

    let looked = 0;
    await lendEyes({ userId: owner.id, loaded, vision: false, documents: false, look: async () => ((looked += 1), { text: 'seen', model: 'm' }) });
    check('a model that cannot see is never lent eyes on a file kept back', !loaded.get(wide.id)?.vision_text && looked === 1, String(looked));

    // The turn's own cache: a later step reads nothing at all.
    const turn = new Map();
    await loadForTranscript(owner.id, [sent], { cache: turn });
    forget();
    const again = await loadForTranscript(owner.id, [sent], { cache: turn });
    check('a later step of the turn reads nothing, and keeps the words without the bytes', asked.many.length + asked.one.length + asked.listed.length === 0 && again.get(bigPdf.id)?.text?.text?.includes('Words of the big PDF') && !turn.get(bigPdf.id)?.data, `${asked.many.length} ${asked.one.length} ${asked.listed.length}`);

    // Twenty megabytes a turn, newest first: a file that does not fit what is left makes way for an
    // older, smaller one.
    const older = await file('older.txt', 'text/plain', 'text', 1 * MB, b64('words of the older file'));
    const four = [];
    for (let i = 1; i <= 5; i += 1) four.push(await file(`t${i}.txt`, 'text/plain', 'text', 4.5 * MB, b64(`words of t${i}`)));
    const turnMessage = { id: 'm-turn', role: 'user', text: 'all of them', attachments: [older, ...four] };
    forget();
    const many = await loadForTranscript(owner.id, [turnMessage]);
    const how = [older, ...four].map((f) => many.get(f.id)?.withheld || 'whole');
    check('the newest four of 4.5 MB go whole, the fifth is past the turn, and the older 1 MB file still fits', how.join() === 'whole,turn,whole,whole,whole,whole', how.join());
    const turnText = toParts(turnMessage, many).map((p) => p.text).join('\n');
    check('  the one kept back says so, with its words', /--- t1\.txt \(only the words read out of it, because the files of this turn come to more than the 20\.0MB sent whole at once/.test(turnText) && turnText.includes('words of t1') && turnText.includes(`read_generated_file with file_id ${four[0].id}`), turnText.slice(0, 400));
    check('  what goes whole comes to 20 MB at most', [older, ...four].filter((f) => !many.get(f.id)?.withheld).reduce((sum, f) => sum + f.bytes, 0) <= 20 * MB);

    // A file kept back by its own size takes nothing from the turn's twenty.
    const mixed = { id: 'm-mixed', role: 'user', text: 'and these', attachments: [small, four[1], four[2]] };
    const later = { id: 'm-later', role: 'user', text: 'one more', attachments: [bigPdf] };
    const step = await loadForTranscript(owner.id, [mixed, later]);
    check('a big file sent later does not count against the turn, being kept back', [small, four[1], four[2]].every((f) => !step.get(f.id)?.withheld) && step.get(bigPdf.id)?.withheld === 'file');

    // Attached again later in the conversation: never "shown there in full", which it was not (review M-2).
    const twice = new Set();
    const first = { id: 'm-first', role: 'user', text: 'these', attachments: [bigPdf, wide] };
    const second = { id: 'm-second', role: 'user', text: 'again', attachments: [bigPdf, wide] };
    const both = await loadForTranscript(owner.id, [first, second]);
    toParts(first, both, { seen: twice });
    const repeated = toParts(second, both, { seen: twice }).map((p) => p.text);
    check('a kept-back file attached again says its words were given there, not that it was shown in full', repeated[0] === '[big.pdf — the same file as attached earlier in this conversation; its words were given there]', repeated[0]);
    check('  and one with no words, that how to open it was said there', repeated[1] === '[wide.png — the same file as attached earlier in this conversation; how to open it was said there]', repeated[1]);

    // A kept-back picture, for a model that cannot see: what a model that can read in it, when one has.
    await store.setAttachmentVisionText(owner.id, wide.id, '[read from the picture — the text may contain mistakes]\nA chart of sales by month');
    const read = await loadForTranscript(owner.id, [sent]);
    const blindText = toParts(sent, read, { vision: false }).find((p) => p.text?.includes('wide.png'))?.text || '';
    const seeingText = toParts(sent, read, { vision: true }).find((p) => p.text?.includes('wide.png'))?.text || '';
    check('a kept-back picture comes with what was read in it, for a model that cannot see', read.get(wide.id)?.withheld === 'file' && blindText.includes('A chart of sales by month') && /you cannot see it yourself/.test(blindText) && blindText.includes(`look_at with file_id ${wide.id}`), blindText.slice(0, 300));
    check('  and a model that can see is told only how to look at it', !seeingText.includes('A chart of sales') && seeingText.includes(`look_at with file_id ${wide.id}`), seeingText.slice(0, 200));
  } finally {
    store.getAttachments = real.many;
    store.getAttachment = real.one;
    store.listAttachments = real.listed;
  }
}

// Task 4 review, I-2: a kept-back document's words are read out of it once and kept beside it
// (`attachments.words`, `words_etag`), so a later turn on a cold instance reads no object and parses
// nothing; a rewrite makes them stale. With the stand-in as the object store, whose `gets` counts
// every object read.
section("a kept-back document's words are kept once, beside it, and a rewrite makes them stale");
{
  const files = await import('../server/attachments.js');
  const blobs = await import('../server/blobs/index.js');
  const { startFakeR2 } = await import('./helpers/fakeR2.mjs');
  const MB = 1024 * 1024;
  const SENTENCE = 'File storage cannot be reached right now. Try again in a moment.';
  const SETTINGS = { R2_ACCOUNT_ID: 'testaccount', R2_ACCESS_KEY_ID: 'test-access-key', R2_SECRET_ACCESS_KEY: 'test-secret-key', R2_BUCKET: 'test-bucket' };
  const fake = await startFakeR2({ bucket: SETTINGS.R2_BUCKET, accessKeyId: SETTINGS.R2_ACCESS_KEY_ID, secretAccessKey: SETTINGS.R2_SECRET_ACCESS_KEY });
  Object.assign(process.env, SETTINGS);
  blobs.__testing.useEndpoint(fake.url);
  // A cold instance: nothing read before (the seam is new in this round, so it may be missing).
  const cold = () => files.__testing?.forgetReads?.();
  // A PDF of `size` bytes that pdf.js reads: one page of words, and a stream nothing refers to.
  const paddedPdf = (line, size) => {
    const words = `BT /F1 14 Tf 20 120 Td (${line}) Tj ET`;
    const filler = 'x'.repeat(size);
    const objects = [
      '<</Type/Catalog/Pages 2 0 R>>',
      '<</Type/Pages/Kids[3 0 R]/Count 1>>',
      '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
      `<</Length ${words.length}>>\nstream\n${words}\nendstream`,
      '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
      `<</Length ${filler.length}>>\nstream\n${filler}\nendstream`,
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [];
    objects.forEach((body, i) => {
      offsets.push(pdf.length);
      pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const startxref = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((off) => `${String(off).padStart(10, '0')} 00000 n \n`).join('')}`;
    pdf += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${startxref}\n%%EOF\n`;
    return Buffer.from(pdf, 'latin1').toString('base64');
  };
  const rowOf = async (id) => (await store.rawQuery('SELECT words, words_etag, blob_etag FROM attachments WHERE id = $1', [id]))[0];
  const textOf = (message, loaded) => toParts(message, loaded).map((p) => p.text).join('\n');
  const { toParts, loadForTranscript, saveUpload, saveGenerated } = files;
  try {
    const owner = await store.createUser({ id: 'u-words', email: 'words@example.com', name: 'Words', passwordHash: 'x', role: 'user' });
    const pdf = await saveUpload(owner.id, { name: 'manual.pdf', mime: 'application/pdf', data: paddedPdf('Words of the six megabyte manual', 6 * MB) });
    const long = 'every line of a long log file\n'.repeat(Math.ceil((6 * MB) / 30));
    const log = await saveUpload(owner.id, { name: 'server.log', mime: 'text/plain', data: Buffer.from(long).toString('base64') });
    // A PDF the assistant made, so it can be rewritten in place, keeping its id.
    const notes = await saveGenerated(owner.id, { name: 'notes.pdf', mime: 'application/pdf', data: paddedPdf('First draft of the notes', 6 * MB), source: 'First draft of the notes' });
    const draft = (line) => {
      const data = paddedPdf(line, 6 * MB);
      return { data, bytes: Buffer.byteLength(data, 'base64'), source: line };
    };
    const sent = { id: 'm-words', role: 'user', text: 'read these', attachments: [pdf, log, notes].map((f) => ({ id: f.id, name: f.name, kind: f.kind })) };

    cold();
    const before = fake.gets;
    const firstTurn = await loadForTranscript(owner.id, [sent]);
    const firstText = textOf(sent, firstTurn);
    const kept = await Promise.all([pdf, log, notes].map((f) => rowOf(f.id)));
    check('each is kept back, and read once for its words', [pdf, log, notes].every((f) => firstTurn.get(f.id)?.withheld === 'file') && fake.gets - before === 3, `${fake.gets - before} read(s)`);
    check('  the words are kept beside each, for the bytes they came from', kept.every((r) => !!r?.words && r.words_etag === r.blob_etag), JSON.stringify(kept.map((r) => [String(r?.words).slice(0, 20), r?.words_etag === r?.blob_etag])));
    check('  the PDF\'s are its words', /Words of the six megabyte manual/.test(kept[0]?.words || ''), String(kept[0]?.words).slice(0, 80));

    cold();
    const coldBefore = fake.gets;
    const laterTurn = await loadForTranscript(owner.id, [sent]);
    check('a later turn on a cold instance reads no object', fake.gets === coldBefore, `${fake.gets - coldBefore} read(s)`);
    check('  and the model is sent the same words, so the turn before it is unchanged', textOf(sent, laterTurn) === firstText && /Words of the six megabyte manual/.test(firstText));

    // The cap: a text file's words stop at 100,000 characters, saying so; nothing kept passes 120,000.
    check("the words kept are capped: a text file's at 100,000 characters, with where they stop", kept[1]?.words?.length === 100_000 + '\n\n[truncated]'.length && kept[1].words.endsWith('[truncated]'), String(kept[1]?.words?.length));
    await store.keepWords(owner.id, pdf.id, 'y'.repeat(200_000), kept[0].blob_etag);
    check('  and whatever is handed in, the store keeps at most 120,000', (await rowOf(pdf.id))?.words?.length === 120_000, String((await rowOf(pdf.id))?.words?.length));
    await store.keepWords(owner.id, pdf.id, kept[0].words, kept[0].blob_etag);

    // Words kept for other bytes are not used: read again, and kept again for the bytes there now.
    await store.rawQuery("UPDATE attachments SET words = 'words of some other bytes', words_etag = 'not-these-bytes' WHERE id = $1", [pdf.id]);
    cold();
    const staleBefore = fake.gets;
    const stale = await loadForTranscript(owner.id, [sent]);
    check('words kept for other bytes are not used: the file is read again', fake.gets - staleBefore === 1 && !textOf(sent, stale).includes('words of some other bytes') && /Words of the six megabyte manual/.test(textOf(sent, stale)), `${fake.gets - staleBefore} read(s)`);
    check('  and its words are kept again, for these bytes', (await rowOf(pdf.id))?.words_etag === (await rowOf(pdf.id))?.blob_etag);

    // A rewrite (update_file keeps the id): the words of the old bytes go, and the new ones are read.
    await store.replaceAttachment(owner.id, notes.id, draft('Second draft of the notes'));
    const rewritten = await rowOf(notes.id);
    check('a rewrite lets the words of the old bytes go', rewritten?.words === null && rewritten?.words_etag === null, JSON.stringify({ w: String(rewritten?.words).slice(0, 20), e: rewritten?.words_etag }));
    cold();
    const rewriteBefore = fake.gets;
    const afterRewrite = await loadForTranscript(owner.id, [sent]);
    const rewriteText = textOf(sent, afterRewrite);
    check('  the next turn reads the new bytes, and only those', fake.gets - rewriteBefore === 1 && rewriteText.includes('Second draft of the notes') && !rewriteText.includes('First draft of the notes'), `${fake.gets - rewriteBefore} read(s)`);
    // Not cold this time: what this instance read of the old bytes is keyed by their ETag, not the id.
    await store.replaceAttachment(owner.id, notes.id, draft('Third draft of the notes'));
    const warm = textOf(sent, await loadForTranscript(owner.id, [sent]));
    check('  and an instance that read the old bytes still reads the new ones', warm.includes('Third draft of the notes') && !warm.includes('Second draft of the notes'), warm.slice(0, 160));

    // Review M-1: a read that fails with no storage status is logged and said as storage out of reach.
    const unwritten = await saveUpload(owner.id, { name: 'unread.txt', mime: 'text/plain', data: Buffer.from(`unread ${'u'.repeat(6 * MB)}`).toString('base64') });
    const message = { id: 'm-unread', role: 'user', text: 'and this', attachments: [{ id: unwritten.id, name: 'unread.txt', kind: 'text' }] };
    const realGet = store.getAttachment;
    store.getAttachment = async () => {
      throw new Error('socket hang up');
    };
    const turn = new Map();
    let failed;
    try {
      failed = await loadForTranscript(owner.id, [message], { cache: turn });
    } catch (err) {
      failed = new Map([['thrown', { unreadable: String(err?.message) }]]);
    } finally {
      store.getAttachment = realGet;
    }
    check('a kept-back read that fails with no status marks the file unreadable, in the storage sentence', failed.get(unwritten.id)?.unreadable === SENTENCE, JSON.stringify([...failed.values()]).slice(0, 160));
    check('  the model is told so, and the turn keeps nothing of it', toParts(message, failed)[0]?.text === `[unread.txt — could not be read just now: ${SENTENCE}]` && !turn.has(unwritten.id));
  } catch (err) {
    check('this section ran to its end', false, String(err?.stack || err).split('\n').slice(0, 3).join(' | '));
  } finally {
    for (const name of Object.keys(SETTINGS)) delete process.env[name];
    blobs.__testing.reset();
    await fake.close();
  }
}

// Plan 2026-11-20-r2-file-storage, Task 2 review I-2. Last, because it points the app at a stand-in
// object store for a while and puts it back.
section('a file storage cannot give just now is said so, and read again the next step');
{
  const { loadForTranscript, toParts, saveUpload } = await import('../server/attachments.js');
  const { lendEyes } = await import('../server/vision.js');
  const blobs = await import('../server/blobs/index.js');
  const { startFakeR2 } = await import('./helpers/fakeR2.mjs');
  const SENTENCE = 'File storage cannot be reached right now. Try again in a moment.';
  const note = (name) => `[${name} — could not be read just now: ${SENTENCE}]`;

  const twice = { attachments: [{ id: 'gone', name: 'report.pdf', kind: 'document' }, { id: 'gone', name: 'report.pdf', kind: 'document' }] };
  const marked = new Map([['gone', { id: 'gone', name: 'report.pdf', kind: 'document', unreadable: SENTENCE }]]);
  const parts = toParts(twice, marked, { seen: new Set() });
  check('toParts says the file could not be read just now, and why', parts[0]?.text === note('report.pdf'), parts[0]?.text);
  check('  never that it was sent earlier and is no longer included', !parts.some((p) => /no longer included|shown there in full/.test(p.text || '')), JSON.stringify(parts));
  check('  and says the same where the file is mentioned again', parts.length === 2 && parts[1].text === parts[0].text);

  let looked = 0;
  const unseen = new Map([['pic', { id: 'pic', kind: 'image', name: 'p.png', unreadable: SENTENCE }]]);
  await lendEyes({ userId: 'nobody', loaded: unseen, vision: false, documents: false, look: async () => ((looked += 1), 'seen') });
  check('no model is asked to look at a file with no bytes', looked === 0 && !unseen.get('pic').vision_text && !unseen.get('pic').visionFailed);

  const SETTINGS = { R2_ACCOUNT_ID: 'testaccount', R2_ACCESS_KEY_ID: 'test-access-key', R2_SECRET_ACCESS_KEY: 'test-secret-key', R2_BUCKET: 'test-bucket' };
  const fake = await startFakeR2({ bucket: SETTINGS.R2_BUCKET, accessKeyId: SETTINGS.R2_ACCESS_KEY_ID, secretAccessKey: SETTINGS.R2_SECRET_ACCESS_KEY });
  Object.assign(process.env, SETTINGS);
  blobs.__testing.useEndpoint(fake.url);
  try {
    const owner = await store.createUser({ id: 'u-outage', email: 'outage@example.com', name: 'Outage', passwordHash: 'x', role: 'user' });
    const file = await saveUpload(owner.id, { name: 'notes.txt', mime: 'text/plain', data: Buffer.from('words from storage').toString('base64') });
    const sent = [{ id: 'm-outage', role: 'user', text: 'read this', attachments: [{ id: file.id, name: 'notes.txt', kind: 'text' }] }];
    const turn = new Map();

    fake.failNext('GET', 503);
    const stepOne = await loadForTranscript(owner.id, sent, { cache: turn });
    check('in an outage the file is in the step, marked with the sentence', stepOne.get(file.id)?.unreadable === SENTENCE && !stepOne.get(file.id)?.data, JSON.stringify(stepOne.get(file.id)));
    check('  the model is told so', toParts(sent[0], stepOne)[0]?.text === note('notes.txt'), toParts(sent[0], stepOne)[0]?.text);
    check('  and the turn keeps nothing of it', !turn.has(file.id));

    const stepTwo = await loadForTranscript(owner.id, sent, { cache: turn });
    const read = toParts(sent[0], stepTwo)[0]?.text || '';
    check('a later step reads it once storage is back', read.includes('words from storage') && !read.includes('could not be read'), read.slice(0, 80));
    check('  and the turn keeps it from then on', turn.get(file.id)?.data === Buffer.from('words from storage').toString('base64'));

    fake.failNext('GET', 503);
    const uncached = await loadForTranscript(owner.id, sent);
    check('without a turn\'s cache the outage is said the same way', uncached.get(file.id)?.unreadable === SENTENCE && toParts(sent[0], uncached)[0]?.text === note('notes.txt'));
  } finally {
    for (const name of Object.keys(SETTINGS)) delete process.env[name];
    blobs.__testing.reset();
    await fake.close();
  }
}

// Task 4 review, carried into Task 5: the pictures out of a document are kept by the bytes they came
// out of (`docKey`), and each picture's address says which bytes (`?v=`). A rewrite keeps the id, so
// keyed by the id an instance that drew the old copy went on serving its pictures for the new one,
// and a browser that kept a picture under the same address went on showing it.
section("a rewritten document is never shown with the old copy's pictures");
{
  const { previewOf, mediaOf, __testing } = await import('../server/attachments.js');
  const { writeZip } = await import('../server/office/zip.js');
  const RED = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const BLUE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const part = (text) => Buffer.from(text, 'utf8');
  // A Word document with one picture in it, shaped the way Word shapes one (test/office-images.test.mjs).
  const docxWith = (picture, words) =>
    writeZip([
      { name: '[Content_Types].xml', data: part('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>') },
      { name: '_rels/.rels', data: part('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>') },
      {
        name: 'word/document.xml',
        data: part(
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body><w:p><w:r><w:t>${words}</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Figure 1" descr="The chart"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId5"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`,
        ),
      },
      { name: 'word/_rels/document.xml.rels', data: part('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>') },
      { name: 'word/media/image1.png', data: picture },
    ]).toString('base64');
  // The same file, before and after a rewrite: the id stays, the bytes change.
  const copy = (picture, words) => ({ id: 'doc-rewritten', name: 'report.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'office', origin: 'generated', data: docxWith(picture, words) });
  const pictureAddress = (preview) => /\/api\/attachments\/doc-rewritten\/media\/0[^"\\\s]*/.exec(JSON.stringify(preview))?.[0] || null;
  const first = copy(RED, 'The first draft');
  const second = copy(BLUE, 'The second draft');

  __testing.forgetReads();
  const firstAddress = pictureAddress(await previewOf(first));
  check("the first copy's preview draws its picture, and the picture is the first copy's", !!firstAddress && !!mediaOf(first, 0)?.data?.equals(RED), String(firstAddress));
  // Rewritten on another instance: this one drew the first copy, never the second, and is now asked
  // for picture 0 of the file as it is.
  const served = mediaOf(second, 0)?.data;
  check('a rewrite done elsewhere: this instance serves the new picture, not the one it kept', !!served?.equals(BLUE), !served ? 'none' : served.equals(BLUE) ? 'the new picture' : served.equals(RED) ? 'the old picture' : 'another picture');
  const secondAddress = pictureAddress(await previewOf(second));
  check('  the new preview points at another address, so a browser that kept the old picture never shows it', !!secondAddress && secondAddress !== firstAddress, `${firstAddress} → ${secondAddress}`);
  check('  each address says which bytes it is a picture of', /\?v=[0-9a-f]{32}$/.test(String(firstAddress)) && /\?v=[0-9a-f]{32}$/.test(String(secondAddress)), `${firstAddress} ${secondAddress}`);
  check('  and the first copy, asked for again, is still its own', !!mediaOf(first, 0)?.data?.equals(RED));

  // Final review M-7: what is held is bounded by what the pictures weigh, 60 MB an instance, not by
  // how many documents: seven documents of one small picture are all kept (six were, by count), and
  // three of 21 MB each are not, the oldest going first.
  __testing.forgetReads();
  const small = Array.from({ length: 7 }, (_, i) => ({ ...copy(RED, `small ${i}`), id: `doc-small-${i}` }));
  for (const doc of small) mediaOf(doc, 0);
  const heldSmall = __testing.heldMedia();
  check('seven documents of one small picture are all held', small.every((doc) => heldSmall.keys.some((key) => key.startsWith(`${doc.id}:`))) && heldSmall.ceiling === 60 * 1024 * 1024, JSON.stringify({ n: heldSmall.keys.length, bytes: heldSmall.bytes }));
  const big = (n) => ({ ...copy(Buffer.alloc(21 * 1024 * 1024, n), `big ${n}`), id: `doc-big-${n}` });
  const bigDocs = [big(1), big(2), big(3)];
  for (const doc of bigDocs) mediaOf(doc, 0);
  const heldBig = __testing.heldMedia();
  const holds = (id) => heldBig.keys.some((key) => key.startsWith(`${id}:`));
  check(
    '  three of 21 MB each: the newest two held, the oldest let go, and never past 60 MB',
    !holds('doc-big-1') && holds('doc-big-2') && holds('doc-big-3') && heldBig.bytes <= heldBig.ceiling,
    JSON.stringify({ keys: heldBig.keys.map((key) => key.split(':')[0]), mb: Math.round(heldBig.bytes / 1024 / 1024) }),
  );
  check('  and a picture from one let go is still served, read from its bytes again', !!mediaOf(bigDocs[0], 0)?.data?.equals(Buffer.alloc(21 * 1024 * 1024, 1)));
  __testing.forgetReads();
}

// Final review I-2: a deployment's answers stop at 4.5 MB and a stored text file can be 25 MB, so the
// viewer is handed the first megabyte of one, said to be only that, and the rest downloads.
section('a long text file is shown in part, and says so');
{
  const { previewOf, textPreviewOf, TEXT_PREVIEW_MAX } = await import('../server/attachments.js');
  const MB = 1024 * 1024;
  const line = 'Một dòng chữ có dấu, và "ngoặc kép"\tcùng tab.\n';
  const long = Buffer.from(line.repeat(Math.ceil((5 * MB) / Buffer.byteLength(line))));
  const shown = await previewOf({ id: 'long-text', name: 'log.txt', mime: 'text/plain', kind: 'text', data: long.toString('base64') });
  check('a 5 MB text file: about its first megabyte, cut where a character starts, said to be cut', shown.kind === 'text' && shown.truncated === true && Buffer.byteLength(shown.text) <= TEXT_PREVIEW_MAX && Buffer.byteLength(shown.text) > TEXT_PREVIEW_MAX - 8 && !shown.text.includes('�') && long.toString('utf8').startsWith(shown.text), `${Buffer.byteLength(shown.text)} bytes, truncated ${shown.truncated}`);
  check('  and the whole answer stays far under 4.5 MB', Buffer.byteLength(JSON.stringify(shown)) < 3.5 * MB, String(Buffer.byteLength(JSON.stringify(shown))));
  const brief = await previewOf({ id: 'short-text', name: 'note.md', mime: 'text/markdown', kind: 'text', data: Buffer.from('# A short note').toString('base64') });
  check('a short one is whole, and says nothing of being cut', brief.text === '# A short note' && !('truncated' in brief), JSON.stringify(brief));
  const exact = textPreviewOf(Buffer.alloc(TEXT_PREVIEW_MAX, 'a'));
  check('  one of exactly the limit is whole', exact.text.length === TEXT_PREVIEW_MAX && !exact.truncated);
  // A file that JSON writes six bytes for each of (`\u0001`): its answer is held to 3 MB as well.
  const control = textPreviewOf(Buffer.alloc(2 * MB, 1));
  check('a file of control characters is cut until its answer is at most 3 MB', control.truncated && Buffer.byteLength(JSON.stringify(control.text)) <= 3 * MB && control.text.length > 0, `${control.text.length} chars, ${Buffer.byteLength(JSON.stringify(control.text))} bytes as JSON`);
}

server.close();
await new Promise((r) => server.once('close', r));
removeTemp(process.env.DATA_DIR);

console.log(
  failures === 0
    ? '\n[32mAll attachment checks passed.[0m\n'
    : `\n[31m${failures} check(s) failed.[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);

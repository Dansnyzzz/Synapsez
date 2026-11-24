// The store with file bytes in object storage (plan 2026-11-20-r2-file-storage, Task 2): schema 54,
// the attachment methods writing to and reading from server/blobs/, previews kept there too, and a
// trigger that queues the key of every deleted row, so no deletion path can leave an object behind.
//
// PGlite stands in for the database and test/helpers/fakeR2.mjs for the object store. Each part runs
// with the object-storage backend pointed at the stand-in, and the reads again with the database
// backend, which must give the same bytes back.
//
//   node test/blob-store.test.mjs

import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

process.env.ENCRYPTION_KEY ||= 'blob-store-test-encryption-key-long-enough-to-be-quiet';
process.env.SESSION_SECRET ||= 'blob-store-test-session-secret';
const SETTINGS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'];
for (const name of [...SETTINGS, 'R2_SIGN_LENGTH', 'LOG_FORMAT', 'VERCEL', 'DATABASE_URL', 'POSTGRES_URL', 'FREE_STORAGE_BYTES']) delete process.env[name];

let failures = 0;
const section = (name) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) failures += 1;
};
// One part of the suite: an error thrown inside it is a failure of that part, and the rest still run.
async function part(name, body) {
  section(name);
  try {
    await body();
  } catch (err) {
    check('this part ran to its end', false, String(err?.stack || err).split('\n').slice(0, 3).join(' | '));
  }
}
const caught = async (promise) => {
  try {
    await promise;
    return null;
  } catch (err) {
    return err;
  }
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const { PGlite } = await import('@electric-sql/pglite');
const { initStore } = await import('../server/store/index.js');
const db = await PGlite.create();
// A reply lost after the database did the work (Task 2 review, I-1): the next statement whose text
// matches `loseReplyTo` runs and commits, then throws as a dropped connection would.
let loseReplyTo = null;
const sql = {
  query: async (text, params = []) => {
    const rows = (await db.query(text, params)).rows;
    if (loseReplyTo?.test(text)) {
      loseReplyTo = null;
      throw new Error('Connection terminated unexpectedly');
    }
    return rows;
  },
};
const store = await initStore({ driver: sql });
const pg = await import('../server/store/pg.js');
const blobs = await import('../server/blobs/index.js');
const files = await import('../server/attachments.js');
const projects = await import('../server/projects.js');
const { startFakeR2 } = await import('./helpers/fakeR2.mjs');

const WORDING = 'File storage cannot be reached right now. Try again in a moment.';
const VENDOR = /\bR2\b|cloudflare|bucket/i;
const ENV = { R2_ACCOUNT_ID: 'testaccount', R2_ACCESS_KEY_ID: 'test-access-key', R2_SECRET_ACCESS_KEY: 'test-secret-key', R2_BUCKET: 'test-bucket' };
const fake = await startFakeR2({ bucket: ENV.R2_BUCKET, accessKeyId: ENV.R2_ACCESS_KEY_ID, secretAccessKey: ENV.R2_SECRET_ACCESS_KEY });
const useR2 = () => {
  for (const name of SETTINGS) delete process.env[name];
  Object.assign(process.env, ENV);
  blobs.__testing.useEndpoint(fake.url);
};
const useDb = () => {
  for (const name of SETTINGS) delete process.env[name];
};
// The move (Task 3) has a database and a stand-in of its own, so every count there is what it
// seeded and nothing the parts before it left behind.
const db2 = await PGlite.create();
const sql2 = { query: async (text, params = []) => (await db2.query(text, params)).rows };
const store2 = pg.createPgStore(sql2);
await store2.init();
const fake2 = await startFakeR2({ bucket: ENV.R2_BUCKET, accessKeyId: ENV.R2_ACCESS_KEY_ID, secretAccessKey: ENV.R2_SECRET_ACCESS_KEY });
const useMoveStorage = () => {
  useR2();
  blobs.__testing.useEndpoint(fake2.url);
};

const MB = 1024 * 1024;
const md5 = (bytes) => crypto.createHash('md5').update(bytes).digest('hex');
const b64 = (text) => Buffer.from(text).toString('base64');
// A real one-pixel PNG, so a preview read back can be told for what it is.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const THUMB = `data:image/png;base64,${PNG}`;
const FILE_KEY = /^f\/[^/]+\/[0-9a-f-]{36}$/;
const THUMB_KEY = /^f\/[^/]+\/[0-9a-f-]{36}-thumb$/;

const rowOf = async (id) => (await sql.query('SELECT * FROM attachments WHERE id = $1', [id]))[0];
const versionsOf = (id) => sql.query('SELECT * FROM attachment_versions WHERE attachment_id = $1 ORDER BY revision', [id]);
const trashed = async () => new Set((await sql.query('SELECT key FROM blob_trash')).map((r) => r.key));
const clearTrash = () => sql.query('DELETE FROM blob_trash');
// Every key a file holds: its bytes, its preview, and its kept versions'.
async function keysOf(id) {
  const row = await rowOf(id);
  const versions = await versionsOf(id);
  return [row?.blob_key, row?.thumb_key, ...versions.map((v) => v.blob_key)].filter(Boolean);
}
// The trash holds every one of `keys` after `remove()`; `keys` is read before it.
async function queues(label, keys, remove) {
  await clearTrash();
  await remove();
  const queued = await trashed();
  const missing = keys.filter((key) => !queued.has(key));
  check(label, keys.length > 0 && missing.length === 0, missing.length ? `${missing.length} of ${keys.length} not queued` : `${keys.length} key(s) queued`);
}

let made = 0;
const newId = (prefix) => `${prefix}-${(made += 1)}-${crypto.randomUUID().slice(0, 8)}`;
const user = async (id, role = 'user') => store.createUser({ id, email: `${id}@example.com`, passwordHash: 'x', name: id, role });
const chat = async (userId, extra = {}) => {
  const id = newId('chat');
  await store.createChat(userId, { id, title: 'A chat', model: null, ...extra });
  return id;
};
const upload = (userId, name, text, extra = {}) => files.saveUpload(userId, { name, mime: 'text/plain', data: b64(text), ...extra });
const generated = (userId, name, text, extra = {}) => files.saveGenerated(userId, { name, mime: 'text/markdown', data: b64(text), source: text, ...extra });
const rewrite = (userId, id, text) => store.replaceAttachment(userId, id, { data: b64(text), bytes: Buffer.byteLength(text), source: text });

await user('u-owner', 'admin');
const alice = (await user('u-alice')).id;
const bob = (await user('u-bob')).id;

try {
  await part('schema 54 is in place', async () => {
    check('SCHEMA_VERSION is 54 or later', pg.SCHEMA_VERSION >= 54, String(pg.SCHEMA_VERSION));
    const columns = await sql.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND column_name IN ('blob_key', 'blob_etag', 'pending_until', 'thumb_key')`,
    );
    const has = (table, column) => columns.some((c) => c.table_name === table && c.column_name === column);
    check('attachments has blob_key, blob_etag, pending_until and thumb_key', ['blob_key', 'blob_etag', 'pending_until', 'thumb_key'].every((c) => has('attachments', c)));
    check('attachment_versions has blob_key and blob_etag', has('attachment_versions', 'blob_key') && has('attachment_versions', 'blob_etag'));
    check('project_files has thumb_key', has('project_files', 'thumb_key'));
    const nullable = await sql.query(
      `SELECT table_name FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = 'data'
          AND table_name IN ('attachments', 'attachment_versions') AND is_nullable = 'YES'`,
    );
    check('data may be null in both tables', nullable.length === 2, nullable.map((r) => r.table_name).join(', '));
    const triggers = (await sql.query(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal`)).map((r) => r.tgname);
    const wanted = ['attachments_blob_trash', 'attachment_versions_blob_trash', 'attachments_thumb_trash', 'project_files_thumb_trash'];
    check('the four triggers are there', wanted.every((t) => triggers.includes(t)), triggers.join(', '));
    const indexes = (await sql.query(`SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()`)).map((r) => r.indexname);
    const moving = ['attachments_unmoved_idx', 'attachment_versions_unmoved_idx', 'attachments_thumb_unmoved_idx', 'project_files_thumb_unmoved_idx'];
    check('the move\'s partial indexes are there (review M-5)', moving.every((i) => indexes.includes(i)), moving.filter((i) => !indexes.includes(i)).join(', '));
    check('maxAttachmentBytes is exported', typeof pg.maxAttachmentBytes === 'function');
  });

  await part('a new upload, with each backend', async () => {
    useR2();
    const putsBefore = fake.puts;
    const up = await upload(alice, 'notes.txt', 'Plain words, kept elsewhere.', { thumb: THUMB });
    const row = await rowOf(up.id);
    check('object storage: the row has a key', FILE_KEY.test(row?.blob_key || '') && row.blob_key.startsWith(`f/${up.id}/`) && !row.blob_key.includes(alice), String(row?.blob_key));
    check('  and no bytes of its own', row?.data === null);
    check('  and the ETag the store answered', row?.blob_etag === md5(Buffer.from('Plain words, kept elsewhere.')), String(row?.blob_etag));
    const object = fake.objects.get(row?.blob_key);
    check('  the stand-in has the bytes', object?.body.toString() === 'Plain words, kept elsewhere.');
    check('  stored as its stored type: text is a download', object?.type === 'application/octet-stream' && /^attachment/.test(object?.disposition || ''), `${object?.type} ${object?.disposition}`);
    check('  its preview at its own key, and none in the row', THUMB_KEY.test(row?.thumb_key || '') && row.thumb_key.startsWith(`f/${up.id}/`) && !row.thumb_key.includes(alice) && row?.thumb === null, `${row?.thumb_key} ${String(row?.thumb).slice(0, 30)}`);
    const shot = fake.objects.get(row?.thumb_key);
    check('  the preview stored as a picture, inline', shot?.type === 'image/png' && /^inline/.test(shot?.disposition || '') && shot?.body.toString('base64') === PNG, `${shot?.type} ${shot?.disposition}`);
    check('  two writes, both before the row', fake.puts - putsBefore === 2, `${fake.puts - putsBefore}`);

    const picture = await files.saveUpload(alice, { name: 'pixel.png', mime: 'image/png', data: PNG });
    const pictureObject = fake.objects.get((await rowOf(picture.id))?.blob_key);
    check('a picture is stored as itself, inline', pictureObject?.type === 'image/png' && /^inline/.test(pictureObject?.disposition || ''), `${pictureObject?.type}`);

    useDb();
    const local = await upload(alice, 'notes.txt', 'Plain words, kept elsewhere.', { thumb: THUMB });
    const localRow = await rowOf(local.id);
    check('the database: data is set and there is no key', localRow?.data === b64('Plain words, kept elsewhere.') && localRow?.blob_key === null && localRow?.blob_etag === null);
    check('  and the preview stays in the row', localRow?.thumb === THUMB && localRow?.thumb_key === null);
    useR2();
  });

  await part('every getter gives the same bytes from either backend', async () => {
    const text = 'Báo cáo quý ba: doanh thu tăng 12%.';
    const results = {};
    for (const backend of ['r2', 'db']) {
      if (backend === 'r2') useR2();
      else useDb();
      const where = await chat(alice);
      const up = await upload(alice, 'report.txt', text);
      await store.attachToChat(alice, where, [up.id]);
      const doc = await generated(alice, 'draft.md', text, { chatId: where });
      await store.setAttachmentShare(alice, doc.id, `tok-${backend}-${crypto.randomUUID()}`);
      const token = await store.getAttachmentShare(alice, doc.id);
      await pause(30);
      const [{ t: at }] = await sql.query('SELECT NOW() AS t');
      await pause(30);
      await rewrite(alice, doc.id, `${text} (sửa)`);
      results[backend] = {
        one: (await store.getAttachment(alice, up.id))?.data,
        many: (await store.getAttachments(alice, [up.id, doc.id])).map((r) => r.data).sort(),
        at: (await store.getAttachmentAt(alice, doc.id, at))?.data,
        shared: (await store.getSharedAttachment(token))?.data,
        version: (await store.getAttachmentVersion(alice, doc.id, 1))?.data,
        live: (await store.getAttachment(alice, doc.id))?.data,
        derived: null,
      };
      const changed = await files.saveChangedFile(alice, await store.getAttachment(alice, up.id), Buffer.from('changed words'));
      results[backend].derived = (await store.findDerivedFile(alice, up.id))?.data;
      results[backend].copyFirst = (await store.getAttachmentVersion(alice, changed.id, 1))?.data;
    }
    useR2();
    const [r2, local] = [results.r2, results.db];
    check('getAttachment', r2.one === b64(text) && r2.one === local.one, `${String(r2.one).slice(0, 20)} vs ${String(local.one).slice(0, 20)}`);
    check('getAttachments', JSON.stringify(r2.many) === JSON.stringify(local.many) && r2.many.includes(b64(text)) && r2.many.includes(b64(`${text} (sửa)`)));
    check('getAttachmentAt: the copy as it stood then', r2.at === b64(text) && r2.at === local.at, String(r2.at).slice(0, 20));
    check('getSharedAttachment', r2.shared === b64(`${text} (sửa)`) && r2.shared === local.shared);
    check('getAttachmentVersion', r2.version === b64(text) && r2.version === local.version);
    check('the rewritten file itself', r2.live === b64(`${text} (sửa)`) && r2.live === local.live);
    check('findDerivedFile, which a change to a sent file starts from', r2.derived === b64('changed words') && r2.derived === local.derived, String(r2.derived).slice(0, 20));
    check('  and the copy\'s first version is what was sent', r2.copyFirst === b64(text) && r2.copyFirst === local.copyFirst);
    const leaked = Object.keys((await store.getAttachment(alice, (await upload(alice, 'x.txt', 'x')).id)) || {}).filter((k) => /blob|thumb_key|pending/.test(k));
    check('a getter hands back no storage key', leaked.length === 0, leaked.join(', '));
  });

  await part('a rewrite with object storage', async () => {
    useR2();
    await clearTrash();
    const doc = await generated(alice, 'plan.md', 'first');
    const before = await rowOf(doc.id);
    await rewrite(alice, doc.id, 'second');
    const after = await rowOf(doc.id);
    const [version] = await versionsOf(doc.id);
    check('the version row now holds the old key', version?.blob_key === before.blob_key && version?.blob_etag === before.blob_etag && version?.data === null, `${version?.blob_key} vs ${before.blob_key}`);
    check('the file has a new key', FILE_KEY.test(after?.blob_key || '') && after.blob_key !== before.blob_key && after.blob_etag === md5(Buffer.from('second')));
    check('nothing is queued for deletion', (await trashed()).size === 0, [...(await trashed())].join(', '));
    check('each reads back its own bytes', (await store.getAttachment(alice, doc.id))?.data === b64('second') && (await store.getAttachmentVersion(alice, doc.id, 1))?.data === b64('first'));
    check('  and the old object is still there', fake.objects.has(before.blob_key));
  });

  await part('every path that deletes a file queues its keys', async () => {
    useR2();
    // One generated file (routes/files.js), with LibreOffice's drawing of it.
    {
      const doc = await generated(alice, 'gone.md', 'to delete');
      await rewrite(alice, doc.id, 'to delete, again');
      const drawn = await store.createAttachment(alice, { id: newId('render'), name: 'gone.pdf', mime: 'application/pdf', kind: 'document', bytes: 3, data: b64('pdf'), origin: 'rendered', derivedFrom: doc.id });
      const keys = [...(await keysOf(doc.id)), ...(await keysOf(drawn.id))];
      await queues('deleteGeneratedFile: the file, its version and its drawing', keys, () => store.deleteGeneratedFile(alice, doc.id));
    }
    // purgeChats, the one door every conversation delete goes through.
    {
      const where = await chat(alice);
      const up = await upload(alice, 'sent.txt', 'sent', { thumb: THUMB });
      await store.attachToChat(alice, where, [up.id]);
      const doc = await generated(alice, 'made.md', 'made', { chatId: where });
      await rewrite(alice, doc.id, 'made, twice');
      const keys = [...(await keysOf(up.id)), ...(await keysOf(doc.id))];
      await queues('purgeChats: the files, their previews and versions', keys, () => store.purgeChats(alice, [where]));
    }
    // DELETE /api/chats/:id (routes/chats.js) calls deleteChat.
    {
      const where = await chat(alice);
      const doc = await generated(alice, 'chat.md', 'in a chat', { chatId: where });
      await queues('deleting a chat the way its route does (deleteChat)', await keysOf(doc.id), () => store.deleteChat(alice, where));
    }
    // The daily sweep's pruner: an unsent upload, a file of a conversation gone, an old drawing.
    {
      const unsent = await upload(alice, 'unsent.txt', 'never sent');
      await sql.query(`UPDATE attachments SET created_at = NOW() - INTERVAL '2 days' WHERE id = $1`, [unsent.id]);
      await queues('pruneUnreachableFiles: an unsent upload', await keysOf(unsent.id), () => store.pruneUnreachableFiles());
      const orphan = await generated(alice, 'orphan.md', 'its chat is gone', { chatId: 'no-such-chat' });
      await queues('pruneUnreachableFiles: a file of a conversation that is gone', await keysOf(orphan.id), () => store.pruneUnreachableFiles());
      const drawn = await store.createAttachment(alice, { id: newId('render'), name: 'old.pdf', mime: 'application/pdf', kind: 'document', bytes: 3, data: b64('pdf'), origin: 'rendered', derivedFrom: 'no-such-file' });
      await queues('pruneUnreachableFiles: a drawing of a file that is gone', await keysOf(drawn.id), () => store.pruneUnreachableFiles());
    }
    // The version pruner keeps twenty drafts.
    {
      const doc = await generated(alice, 'long.md', 'draft 0');
      for (let i = 1; i <= 20; i += 1) await rewrite(alice, doc.id, `draft ${i}`);
      const [first] = await versionsOf(doc.id);
      check('  (twenty rewrites keep twenty versions)', (await versionsOf(doc.id)).length === 20 && first?.revision === 1);
      await queues('the version pruner: the oldest draft past twenty', [first.blob_key], () => rewrite(alice, doc.id, 'draft 21'));
      check('  and only that one', (await trashed()).size === 1 && (await versionsOf(doc.id)).length === 20);
    }
    // Your data → delete one sent file (routes/yourData.js), and a big one's row (sandbox.js) the same way.
    {
      const up = await upload(alice, 'mine.txt', 'mine', { thumb: THUMB });
      const drawn = await store.createAttachment(alice, { id: newId('render'), name: 'mine.pdf', mime: 'application/pdf', kind: 'document', bytes: 3, data: b64('pdf'), origin: 'rendered', derivedFrom: up.id });
      await queues('takeUpload: the file, its preview and its drawing', [...(await keysOf(up.id)), ...(await keysOf(drawn.id))], () => store.takeUpload(alice, up.id));
      const again = await upload(alice, 'mine2.txt', 'mine too');
      await queues('deleteUpload', await keysOf(again.id), () => store.deleteUpload(alice, again.id));
    }
    // The older sweep of unsent uploads and stray step pictures.
    {
      const up = await upload(alice, 'stale.txt', 'stale');
      await sql.query(`UPDATE attachments SET created_at = NOW() - INTERVAL '2 days' WHERE id = $1`, [up.id]);
      const shot = await files.saveGenerated(alice, { name: 'step-1.jpg', mime: 'image/jpeg', kind: 'image', data: PNG, origin: 'step' });
      await sql.query(`UPDATE attachments SET created_at = NOW() - INTERVAL '40 days' WHERE id = $1`, [shot.id]);
      await queues('pruneOrphanAttachments: an unsent upload and a stray step picture', [...(await keysOf(up.id)), ...(await keysOf(shot.id))], () => store.pruneOrphanAttachments(24));
    }
    // Incognito conversations a day on, and a retention period.
    {
      const where = await chat(alice, { incognito: true });
      const doc = await generated(alice, 'secret.md', 'incognito', { chatId: where });
      await queues('sweepIncognito', await keysOf(doc.id), () => store.sweepIncognito(0));
      const old = await chat(alice);
      const kept = await generated(alice, 'old.md', 'old', { chatId: old });
      await sql.query(`UPDATE chats SET updated_at = NOW() - INTERVAL '10 days' WHERE id = $1`, [old]);
      await queues('deleteChatsOlderThan (a retention period)', await keysOf(kept.id), () => store.deleteChatsOlderThan(alice, 5));
    }
    // A project, and one source on its shelf.
    {
      const project = (await store.createProject(alice, { id: newId('proj'), name: 'Shelf' })).id;
      const source = await projects.addSource(alice, project, { name: 'a.txt', mime: 'text/plain', data: b64('quotable words'), thumb: THUMB });
      const [shelfRow] = await sql.query('SELECT * FROM project_files WHERE id = $1', [source.id]);
      const keys = [...(await keysOf(shelfRow.attachment_id)), shelfRow.thumb_key].filter(Boolean);
      check('  (a source keeps its original and its preview in storage)', keys.length === 2 && THUMB_KEY.test(shelfRow.thumb_key || ''), JSON.stringify(keys));
      await queues('deleteProjectFile: the original and the shelf preview', keys, () => store.deleteProjectFile(alice, source.id));
      const second = await projects.addSource(alice, project, { name: 'b.txt', mime: 'text/plain', data: b64('more words'), thumb: THUMB });
      const [secondRow] = await sql.query('SELECT * FROM project_files WHERE id = $1', [second.id]);
      await queues('deleteProject: its sources\' originals and, by the cascade, their previews', [...(await keysOf(secondRow.attachment_id)), secondRow.thumb_key], () => store.deleteProject(alice, project));
    }
    // An account, by the cascade from users.
    {
      const gone = (await user('u-leaving')).id;
      const where = await chat(gone);
      const up = await upload(gone, 'a.txt', 'a', { thumb: THUMB });
      await store.attachToChat(gone, where, [up.id]);
      const doc = await generated(gone, 'b.md', 'b', { chatId: where });
      await rewrite(gone, doc.id, 'b2');
      const project = (await store.createProject(gone, { id: newId('proj'), name: 'P' })).id;
      const source = await projects.addSource(gone, project, { name: 'c.txt', mime: 'text/plain', data: b64('c words'), thumb: THUMB });
      const [shelfRow] = await sql.query('SELECT * FROM project_files WHERE id = $1', [source.id]);
      const keys = [...(await keysOf(up.id)), ...(await keysOf(doc.id)), ...(await keysOf(shelfRow.attachment_id)), shelfRow.thumb_key];
      await queues('deleteUser: every file, version and preview of the account', keys, () => store.deleteUser(gone));
    }
    // A preview replaced in place queues the one it replaced.
    {
      const up = await upload(alice, 'shot.txt', 'with a preview', { thumb: THUMB });
      const old = (await rowOf(up.id)).thumb_key;
      await queues('replacing a preview: the old one', [old], () => sql.query(`UPDATE attachments SET thumb_key = $2 WHERE id = $1`, [up.id, `${blobs.newBlobKey(up.id)}-thumb`]));
    }
  });

  await part('emptyBlobTrash removes what nothing holds, and only what storage confirmed', async () => {
    useR2();
    await clearTrash();
    const victims = [];
    for (let i = 0; i < 3; i += 1) {
      const doc = await generated(bob, `t${i}.md`, `trash ${i}`);
      victims.push((await rowOf(doc.id)).blob_key);
      await store.deleteGeneratedFile(bob, doc.id);
    }
    const deletesBefore = fake.deletes;
    const run = await store.emptyBlobTrash({ budgetMs: 20_000, minAgeMs: 0 });
    check('it removes the objects', victims.every((key) => !fake.objects.has(key)) && fake.deletes - deletesBefore === 3, `${fake.deletes - deletesBefore} deletes`);
    check('  clears their rows', (await trashed()).size === 0);
    check('  and says so', run?.removed === 3 && run?.kept === 0, JSON.stringify(run));

    const again = [];
    for (let i = 0; i < 3; i += 1) {
      const doc = await generated(bob, `f${i}.md`, `fail ${i}`);
      again.push((await rowOf(doc.id)).blob_key);
      await store.deleteGeneratedFile(bob, doc.id);
    }
    fake.failNext('DELETE', 503);
    const partly = await store.emptyBlobTrash({ budgetMs: 20_000, minAgeMs: 0 });
    const left = [...(await trashed())];
    check('a delete that fails keeps its key for next time', left.length === 1 && again.includes(left[0]) && fake.objects.has(left[0]), JSON.stringify(left));
    check('  and the rest go', partly?.removed === 2 && partly?.kept === 1, JSON.stringify(partly));
    const next = await store.emptyBlobTrash({ budgetMs: 20_000, minAgeMs: 0 });
    check('  the next run takes it', next?.removed === 1 && (await trashed()).size === 0 && !fake.objects.has(left[0]), JSON.stringify(next));

    // Keys a row still holds, queued by hand: the file's, its preview's, a version's, a shelf preview's.
    const doc = await generated(bob, 'held.md', 'held');
    await rewrite(bob, doc.id, 'held, again');
    const up = await upload(bob, 'held.txt', 'held too', { thumb: THUMB });
    const project = (await store.createProject(bob, { id: newId('proj'), name: 'Held' })).id;
    const source = await projects.addSource(bob, project, { name: 'h.txt', mime: 'text/plain', data: b64('held words'), thumb: THUMB });
    const [shelfRow] = await sql.query('SELECT thumb_key FROM project_files WHERE id = $1', [source.id]);
    const held = [...(await keysOf(doc.id)), (await rowOf(up.id)).thumb_key, shelfRow.thumb_key];
    for (const key of held) await sql.query('INSERT INTO blob_trash (key) VALUES ($1) ON CONFLICT DO NOTHING', [key]);
    const deletesHeld = fake.deletes;
    const spared = await store.emptyBlobTrash({ budgetMs: 20_000, minAgeMs: 0 });
    check('a key a row still holds is dropped from the trash', (await trashed()).size === 0, JSON.stringify(spared));
    check('  without deleting the object', held.every((key) => fake.objects.has(key)) && fake.deletes === deletesHeld, `${fake.deletes - deletesHeld} deletes`);
    check('  and every file still reads', (await store.getAttachment(bob, doc.id))?.data === b64('held, again') && (await store.getAttachmentVersion(bob, doc.id, 1))?.data === b64('held'));

    // The budget: twenty keys, the first batch slowed past it by one delete that is never answered.
    const many = [];
    for (let i = 0; i < 20; i += 1) {
      const key = blobs.newBlobKey(`budget-${i}`);
      await blobs.putBlob(key, Buffer.from(`b${i}`), blobs.storedTypeOf('text/plain'));
      many.push(key);
      await sql.query('INSERT INTO blob_trash (key) VALUES ($1)', [key]);
    }
    blobs.__testing.useDeadline(400);
    fake.hangNext('DELETE');
    const deletesBudget = fake.deletes;
    const startedAt = Date.now();
    const short = await store.emptyBlobTrash({ budgetMs: 100, minAgeMs: 0 });
    const took = Date.now() - startedAt;
    blobs.__testing.useDeadline();
    check('it stops at its budget: one batch of eight, then no more', fake.deletes - deletesBudget === 8 && short?.removed === 7 && short?.kept === 13, `${fake.deletes - deletesBudget} deletes, ${JSON.stringify(short)}, ${took} ms`);
    check('  leaving the rest queued', (await trashed()).size === 13);
    const rest = await store.emptyBlobTrash({ budgetMs: 20_000, minAgeMs: 0 });
    check('  which the next run takes', rest?.removed === 13 && (await trashed()).size === 0 && many.every((key) => !fake.objects.has(key)), JSON.stringify(rest));

    // Task 2 review, M-4: a key that can never be deleted goes to the back of the queue, so it
    // cannot stall the keys behind it. One a run takes up (`limit: 1`) makes the order matter: the
    // stuck key is the oldest, and with nothing moving it every run would take it and only it.
    const stuck = 'never-a-usable-key';
    const behind = blobs.newBlobKey('behind');
    await blobs.putBlob(behind, Buffer.from('behind'), blobs.storedTypeOf('text/plain'));
    await sql.query(`INSERT INTO blob_trash (key, queued_at) VALUES ($1, NOW() - INTERVAL '1 hour'), ($2, NOW() - INTERVAL '1 minute')`, [stuck, behind]);
    const first = await store.emptyBlobTrash({ budgetMs: 20_000, limit: 1, minAgeMs: 0 });
    const [{ moved }] = await sql.query(`SELECT queued_at > NOW() - INTERVAL '10 seconds' AS moved FROM blob_trash WHERE key = $1`, [stuck]);
    check('a key whose delete failed goes to the back of the queue', first?.removed === 0 && first?.kept === 1 && moved === true, `${JSON.stringify(first)} moved ${moved}`);
    const second = await store.emptyBlobTrash({ budgetMs: 20_000, limit: 1, minAgeMs: 0 });
    check('  so the next run reaches the key behind it', second?.removed === 1 && !fake.objects.has(behind) && !(await trashed()).has(behind), JSON.stringify(second));
    const third = await store.emptyBlobTrash({ budgetMs: 20_000, minAgeMs: 0 });
    check('  and the stuck one stays queued, tried again each run', third?.removed === 0 && third?.kept === 1 && (await trashed()).has(stuck), JSON.stringify(third));
    await clearTrash();

    useDb();
    const parked = blobs.newBlobKey('parked');
    await sql.query('INSERT INTO blob_trash (key) VALUES ($1)', [parked]);
    const deletesDb = fake.deletes;
    const idle = await store.emptyBlobTrash({ budgetMs: 20_000, minAgeMs: 0 });
    check('with the database backend it deletes nothing and keeps the queue', idle?.removed === 0 && idle?.kept === 1 && (await trashed()).has(parked) && fake.deletes === deletesDb, JSON.stringify(idle));
    useR2();
    await clearTrash();
  });

  await part('the sweep empties the trash', async () => {
    useR2();
    await clearTrash();
    const doc = await generated(bob, 'swept.md', 'swept');
    const key = (await rowOf(doc.id)).blob_key;
    await store.deleteGeneratedFile(bob, doc.id);
    // Queued over an hour ago, so the sweep's own run, with the hour it waits by default, takes it.
    await sql.query(`UPDATE blob_trash SET queued_at = NOW() - INTERVAL '61 minutes' WHERE key = $1`, [key]);
    const real = store.emptyBlobTrash;
    const asked = [];
    store.emptyBlobTrash = (options) => {
      asked.push(options);
      return real.call(store, options);
    };
    const { sweep } = await import('../server/scheduler.js');
    try {
      await sweep();
    } finally {
      store.emptyBlobTrash = real;
    }
    check('sweep() runs it with a 20 s budget, and the hour a key waits left as it is', asked.length === 1 && asked[0]?.budgetMs === 20_000 && asked[0]?.minAgeMs === undefined, JSON.stringify(asked));
    check('  and the object is gone', !fake.objects.has(key) && !(await trashed()).has(key));
  });

  // Final review M-1: a key waits in the trash at least an hour before it is deleted, so a row still
  // being committed by a write whose reply was lost is never left pointing at nothing.
  await part('the trash keeps a key at least an hour', async () => {
    useR2();
    await clearTrash();
    const doc = await generated(bob, 'fresh.md', 'deleted just now');
    const key = (await rowOf(doc.id)).blob_key;
    await store.deleteGeneratedFile(bob, doc.id);
    const deletesBefore = fake.deletes;
    const fresh = await store.emptyBlobTrash({ budgetMs: 20_000 });
    check('a key queued just now is kept: not deleted, still queued', fake.objects.has(key) && (await trashed()).has(key) && fake.deletes === deletesBefore && fresh?.removed === 0, JSON.stringify(fresh));
    await sql.query(`UPDATE blob_trash SET queued_at = NOW() - INTERVAL '59 minutes' WHERE key = $1`, [key]);
    const nearly = await store.emptyBlobTrash({ budgetMs: 20_000 });
    check('  and so is one queued 59 minutes ago', fake.objects.has(key) && (await trashed()).has(key) && fake.deletes === deletesBefore && nearly?.removed === 0, JSON.stringify(nearly));
    await sql.query(`UPDATE blob_trash SET queued_at = NOW() - INTERVAL '61 minutes' WHERE key = $1`, [key]);
    const aged = await store.emptyBlobTrash({ budgetMs: 20_000 });
    check('  one queued over an hour ago is deleted', !fake.objects.has(key) && !(await trashed()).has(key) && aged?.removed === 1, JSON.stringify(aged));
    const other = await generated(bob, 'other.md', 'also deleted just now');
    const otherKey = (await rowOf(other.id)).blob_key;
    await store.deleteGeneratedFile(bob, other.id);
    const asked = await store.emptyBlobTrash({ budgetMs: 20_000, minAgeMs: 0 });
    check('  and a test may ask for less (minAgeMs)', !fake.objects.has(otherKey) && asked?.removed === 1, JSON.stringify(asked));
    await clearTrash();
  });

  await part('pending uploads', async () => {
    useR2();
    await clearTrash();
    const where = await chat(bob);
    const roomBefore = await store.bytesOfUser(bob);
    const billedBefore = (await store.storageBytesByUser([bob])).get(bob);
    const id = crypto.randomUUID();
    const key = blobs.newBlobKey(id);
    const pending = await store.createPendingUpload(bob, { id, name: 'big.pdf', mime: 'application/pdf', kind: 'document', bytes: 12 * MB, chatId: where, blobKey: key });
    check('createPendingUpload makes a row', !!pending && (await rowOf(id))?.pending_until !== null && (await rowOf(id))?.data === null && (await rowOf(id))?.blob_key === key);
    check('it counts in bytesOfUser, by its declared size', (await store.bytesOfUser(bob)) - roomBefore === 12 * MB, `${(await store.bytesOfUser(bob)) - roomBefore}`);
    // Task 2 review, M-1: billing weighs what is kept, so a file still on its way is not billed.
    const billed = (await store.storageBytesByUser([bob])).get(bob);
    check('  but not in storageBytesByUser, which billing uses', billed === billedBefore && billed === (await store.bytesOfUser(bob)) - 12 * MB, `${billedBefore} → ${billed}`);
    check('countPendingUploads', (await store.countPendingUploads(bob)) === 1);
    const got = await store.getPendingUpload(bob, id);
    check('getPendingUpload gives it, with its key', got?.blobKey === key && got?.bytes === 12 * MB && got?.mime === 'application/pdf', JSON.stringify(got));
    check('  and not to another account', (await store.getPendingUpload(alice, id)) === null);

    const office = crypto.randomUUID();
    await store.createPendingUpload(bob, { id: office, name: 'deck.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', kind: 'office', bytes: 1000, chatId: where, blobKey: blobs.newBlobKey(office) });
    const absent = {
      getAttachment: (await store.getAttachment(bob, id)) === null,
      getAttachments: (await store.getAttachments(bob, [id])).length === 0,
      getAttachmentAt: (await store.getAttachmentAt(bob, id, new Date())) === null,
      listAttachments: (await store.listAttachments(bob, [id])).length === 0,
      getAttachmentThumb: (await store.getAttachmentThumb(bob, id)) === null,
      blobKeyOf: (await store.blobKeyOf(bob, id)) === null,
      listGeneratedFiles: !(await store.listGeneratedFiles(bob, where)).some((r) => r.id === id),
      listAllGeneratedFiles: !(await store.listAllGeneratedFiles(bob)).some((r) => r.id === id),
      listMadeFiles: !(await store.listMadeFiles(bob, where, new Date(0))).some((r) => r.id === id),
      listDataFiles: !(await store.listDataFiles(bob, { origin: 'upload' })).items.some((r) => r.id === id),
      recentOfficeUploads: !(await store.recentOfficeUploads(bob, where)).some((r) => r.id === office),
      driveAttachmentIds: (await store.driveAttachmentIds(bob, [id])).length === 0,
      verifyOwned: (await caught(files.verifyOwned(bob, [id])))?.message === 'One of those files is no longer available.',
    };
    const shown = Object.entries(absent).filter(([, hidden]) => !hidden).map(([name]) => name);
    check('a pending row appears in no getter, list or shelf', shown.length === 0, shown.join(', ') || Object.keys(absent).join(', '));
    await store.attachToChat(bob, await chat(bob), [id]);
    check('  and attachToChat does not bind it', (await rowOf(id))?.chat_id === where);
    const report = await store.storageReport();
    check('  nor is it counted among the files the report lists', report.files.count === Number((await sql.query('SELECT COUNT(*)::int AS n FROM attachments WHERE pending_until IS NULL'))[0].n), JSON.stringify(report.files));

    const other = crypto.randomUUID();
    // A key made for another file is refused (final review M-3: keys name the file, never the
    // account; the row's user_id says whose it is).
    const wrong = await caught(store.createPendingUpload(bob, { id: other, name: 'x.pdf', mime: 'application/pdf', kind: 'document', bytes: 1, chatId: null, blobKey: blobs.newBlobKey(crypto.randomUUID()) }));
    check('a key made for another file is refused', wrong instanceof Error && !(await rowOf(other)), String(wrong?.message));
    const shaped = await caught(store.createPendingUpload(bob, { id: other, name: 'x.pdf', mime: 'application/pdf', kind: 'document', bytes: 1, chatId: null, blobKey: `u/${bob}/${other}/${crypto.randomUUID()}` }));
    check('  and so is the old shape, with an account in it', shaped instanceof Error && !(await rowOf(other)), String(shaped?.message));

    // Finishing one: the browser has put the bytes at the key.
    const body = Buffer.from('%PDF-1.4 a finished upload');
    const { etag } = await blobs.putBlob(key, body, blobs.storedTypeOf('application/pdf'));
    // Task 2 review, M-2: never finished without the ETag its reads will be pinned to.
    const putsBeforeRefusal = fake.puts;
    const noTag = await caught(store.finishPendingUpload(bob, id, { bytes: body.length, thumb: THUMB, kind: 'document' }));
    const emptyTag = await caught(store.finishPendingUpload(bob, id, { bytes: body.length, thumb: THUMB, kind: 'document', etag: '""' }));
    check('finishPendingUpload with no ETag, or an empty one, is refused with a plain sentence', noTag?.constructor === Error && emptyTag?.constructor === Error && noTag.message === 'An upload cannot be finished without the ETag of the file that arrived.' && emptyTag.message === noTag.message, `${noTag?.message} / ${emptyTag?.message}`);
    check('  before any preview is put, and the upload stays in flight', fake.puts === putsBeforeRefusal && (await rowOf(id))?.pending_until !== null && (await store.countPendingUploads(bob)) === 2);
    const finished = await store.finishPendingUpload(bob, id, { bytes: body.length, thumb: THUMB, kind: 'document', etag: `"${etag}"` });
    const done = await rowOf(id);
    check('finishPendingUpload clears pending_until and records the size and ETag', !!finished && done?.pending_until === null && done?.bytes === body.length && done?.blob_etag === etag, JSON.stringify({ p: done?.pending_until, b: done?.bytes, e: done?.blob_etag }));
    check('  keeps its preview in storage', THUMB_KEY.test(done?.thumb_key || '') && done?.thumb === null);
    check('  and the file is now listed and read', (await store.listAttachments(bob, [id])).length === 1 && (await store.getAttachment(bob, id))?.data === body.toString('base64'));
    check('  once only', (await store.finishPendingUpload(bob, id, { bytes: 1, kind: 'document', etag })) === null && (await rowOf(id))?.bytes === body.length);

    // Expired ones go, and only those.
    const late = crypto.randomUUID();
    const lateKey = blobs.newBlobKey(late);
    await store.createPendingUpload(bob, { id: late, name: 'late.pdf', mime: 'application/pdf', kind: 'document', bytes: 10, chatId: null, blobKey: lateKey });
    await sql.query(`UPDATE attachments SET pending_until = NOW() - INTERVAL '1 minute' WHERE id = $1`, [late]);
    check('an expired one is not given back', (await store.getPendingUpload(bob, late)) === null && (await store.finishPendingUpload(bob, late, { bytes: 10, kind: 'document', etag: 'abc' })) === null);
    await clearTrash();
    const dropped = await store.dropPendingUploads(bob);
    check('dropPendingUploads removes only the expired one', dropped === 1 && !(await rowOf(late)) && !!(await rowOf(office)), String(dropped));
    check('  and its key goes to the trash', (await trashed()).has(lateKey) && (await trashed()).size === 1);
    check('  leaving the live one counted', (await store.countPendingUploads(bob)) === 1);

    const swept = crypto.randomUUID();
    const sweptKey = blobs.newBlobKey(swept);
    await store.createPendingUpload(bob, { id: swept, name: 's.pdf', mime: 'application/pdf', kind: 'document', bytes: 10, chatId: null, blobKey: sweptKey });
    await sql.query(`UPDATE attachments SET pending_until = NOW() - INTERVAL '1 minute' WHERE id = $1`, [swept]);
    await queues('pruneUnreachableFiles deletes an expired pending row too', [sweptKey], () => store.pruneUnreachableFiles());
    check('  and leaves the live one', !!(await rowOf(office)));
    await store.dropPendingUploads(bob);
    await sql.query('DELETE FROM attachments WHERE id = $1', [office]);
  });

  await part('storage that fails is said in words, and never crashes a batch', async () => {
    useR2();
    const one = await upload(bob, 'a.txt', 'first of three');
    const two = await upload(bob, 'b.txt', 'second of three');
    const three = await upload(bob, 'c.txt', 'third of three');
    fake.failNext('GET', 503);
    const down = await caught(store.getAttachment(bob, one.id));
    check('getAttachment in an outage: an error with the sentence a person reads', down instanceof blobs.BlobUnavailable && down.message === WORDING && down.status === 503, `${down?.name}: ${down?.message}`);
    check('  which names no service', !VENDOR.test(String(down?.message)));
    check('  and the next read works', (await store.getAttachment(bob, one.id))?.data === b64('first of three'));

    fake.corruptEtag((await rowOf(two.id)).blob_key);
    const changed = await caught(store.getAttachment(bob, two.id));
    check('bytes that are not the ones recorded: unreadable, said plainly', changed instanceof blobs.BlobChanged && changed.status === 409 && !VENDOR.test(changed.message), `${changed?.name}: ${changed?.message}`);
    // Task 2 review, I-2: an unreadable file stays in the batch, marked, so the turn can say so.
    const batch = await store.getAttachments(bob, [one.id, two.id, three.id]);
    const marked = batch.find((r) => r.id === two.id);
    check('a batch with one unreadable file gives the others their bytes', batch.length === 3 && batch.filter((r) => r.id !== two.id).every((r) => r.data && !r.unreadable), batch.map((r) => `${r.id.slice(0, 4)}:${r.data ? 'data' : r.unreadable}`).join(', '));
    check('  and keeps that one, with no bytes and the sentence why', !!marked && !('data' in marked) && marked.unreadable === 'This file changed after it was checked, so it was not read.' && marked.name === 'b.txt', JSON.stringify(marked));
    check('  and no storage key', !!marked && !Object.keys(marked).some((k) => /blob|thumb_key|pending/.test(k)), Object.keys(marked || {}).join(', '));
    fake.failNext('GET', 503);
    const outage = await store.getAttachments(bob, [one.id, three.id]);
    const down2 = outage.filter((r) => r.unreadable);
    check('  a read that fails is kept the same way, with the storage sentence', outage.length === 2 && down2.length === 1 && down2[0].unreadable === WORDING, JSON.stringify(down2));

    // An error that is not storage's own (here: object storage switched off while a file is kept
    // there) is logged by the id's first 8 characters and its name, and said with the storage sentence.
    const lines = [];
    const realWarn = console.warn;
    console.warn = (...args) => lines.push(args.map(String).join(' '));
    let unset;
    try {
      for (const name of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET']) delete process.env[name];
      unset = await store.getAttachments(bob, [three.id]);
    } finally {
      console.warn = realWarn;
      useR2();
    }
    const line = lines.join(' | ');
    check('an error that is not storage\'s own is never swallowed: the file is marked', unset?.length === 1 && unset[0].unreadable === WORDING, JSON.stringify(unset));
    check('  and logged with the id\'s first 8 characters and the error\'s name only', line.includes(three.id.slice(0, 8)) && !line.includes(three.id.slice(0, 9)) && /error=Error/.test(line) && !/database on this deployment/.test(line), line);

    // The stand-in keeps the recorded ETag, so the pin still matches and only the size can refuse it.
    const tooBig = await store.createAttachment(bob, { id: newId('big'), name: 'big.bin', mime: 'application/octet-stream', kind: 'binary', bytes: 10, data: b64('0123456789') });
    fake.objects.get((await rowOf(tooBig.id)).blob_key).body = Buffer.alloc(30 * MB);
    const big = await caught(store.getAttachment(bob, tooBig.id));
    check('an object grown past the limit: unreadable, never read whole', big instanceof blobs.BlobTooLarge, String(big?.name));
  });

  await part('a write that fails leaves nothing behind', async () => {
    useR2();
    await clearTrash();
    const before = new Set(fake.objects.keys());
    const rowsBefore = Number((await sql.query('SELECT COUNT(*)::int AS n FROM attachments'))[0].n);
    fake.failNext('PUT', 503);
    const down = await caught(upload(bob, 'down.txt', 'storage is down'));
    check('an upload while storage is down: refused with the sentence', down instanceof blobs.BlobUnavailable && down.message === WORDING, `${down?.name}: ${down?.message}`);
    check('  no row is written', Number((await sql.query('SELECT COUNT(*)::int AS n FROM attachments'))[0].n) === rowsBefore);
    fake.omitEtagNext();
    const blind = await caught(upload(bob, 'blind.txt', 'stored, but no ETag said'));
    check('an upload whose write answers no ETag: refused, no row', blind instanceof blobs.BlobUnavailable && Number((await sql.query('SELECT COUNT(*)::int AS n FROM attachments'))[0].n) === rowsBefore);
    const landed = [...fake.objects.keys()].filter((key) => !before.has(key));
    check('  and what may have landed is queued for deletion', landed.length === 1 && (await trashed()).has(landed[0]), `${landed.length} new, ${(await trashed()).size} queued`);
    check('no row anywhere has an empty ETag', Number((await sql.query(`SELECT (SELECT COUNT(*) FROM attachments WHERE blob_etag = '') + (SELECT COUNT(*) FROM attachment_versions WHERE blob_etag = '') AS n`))[0].n) === 0);

    const taken = await upload(bob, 'taken.txt', 'an id already in use');
    await clearTrash();
    const objectsBefore = new Set(fake.objects.keys());
    const clash = await caught(store.createAttachment(bob, { id: taken.id, name: 'again.txt', mime: 'text/plain', kind: 'text', bytes: 5, data: b64('again') }));
    check('an insert that fails is rethrown', clash instanceof Error && !(clash instanceof blobs.BlobUnavailable), String(clash?.message).slice(0, 80));
    // Task 2 review, I-1: a write that threw may have committed, so its object is queued, not removed.
    const put = [...fake.objects.keys()].filter((key) => !objectsBefore.has(key));
    check('  the object it put is queued for deletion, not removed then and there', put.length === 1 && (await trashed()).has(put[0]), `${put.length} new, queued: ${(await trashed()).has(put[0])}`);
    const emptied = await store.emptyBlobTrash({ budgetMs: 20_000, minAgeMs: 0 });
    check('  and, held by no row, goes with the next trash run', emptied?.removed === 1 && !fake.objects.has(put[0]) && (await store.getAttachment(bob, taken.id))?.data === b64('an id already in use'), JSON.stringify(emptied));
    await clearTrash();
  });

  // Task 2 review, I-1: the reply to a write can be lost after the database committed it. The call
  // throws, the row holds the new key, and that object must survive every trash run after.
  await part('a write whose reply is lost after it committed keeps its object', async () => {
    useR2();
    await clearTrash();
    const survives = async (label, key, read) => {
      const queued = (await trashed()).has(key);
      const run = await store.emptyBlobTrash({ budgetMs: 20_000, minAgeMs: 0 });
      check(label, queued && fake.objects.has(key) && !(await trashed()).has(key) && run?.removed === 0, `queued ${queued}, there ${fake.objects.has(key)}, ${JSON.stringify(run)}`);
      check('  and it still reads', await read());
    };

    const id = crypto.randomUUID();
    loseReplyTo = /^\s*INSERT INTO attachments /;
    const lost = await caught(store.createAttachment(bob, { id, name: 'lost.txt', mime: 'text/plain', kind: 'text', bytes: 4, data: b64('kept'), thumb: THUMB }));
    const row = await rowOf(id);
    check('createAttachment: the call throws, and the row went in', lost?.message === 'Connection terminated unexpectedly' && FILE_KEY.test(row?.blob_key || '') && THUMB_KEY.test(row?.thumb_key || ''), String(lost?.message));
    await survives('  its object and preview are queued, spared by the trash run, and still there', row.blob_key, async () => (await store.getAttachment(bob, id))?.data === b64('kept'));
    check('  (the preview too)', fake.objects.has(row.thumb_key) && (await store.getAttachmentThumb(bob, id)) === THUMB);

    const doc = await generated(bob, 'edit.md', 'before');
    await clearTrash();
    loseReplyTo = /^\s*WITH filed AS/;
    const edit = await caught(rewrite(bob, doc.id, 'the newest edit'));
    const edited = await rowOf(doc.id);
    check('replaceAttachment: the call throws, and the rewrite went in', edit?.message === 'Connection terminated unexpectedly' && (await versionsOf(doc.id)).length === 1, String(edit?.message));
    await survives('  the newest edit\'s object is queued, spared, and still there', edited.blob_key, async () => (await store.getAttachment(bob, doc.id))?.data === b64('the newest edit'));

    const pending = crypto.randomUUID();
    const pendingKey = blobs.newBlobKey(pending);
    await store.createPendingUpload(bob, { id: pending, name: 'p.pdf', mime: 'application/pdf', kind: 'document', bytes: 4, chatId: null, blobKey: pendingKey });
    const { etag } = await blobs.putBlob(pendingKey, Buffer.from('%PDF'), blobs.storedTypeOf('application/pdf'));
    await clearTrash();
    loseReplyTo = /^\s*UPDATE attachments\s+SET pending_until = NULL/;
    const finish = await caught(store.finishPendingUpload(bob, pending, { bytes: 4, thumb: THUMB, kind: 'document', etag }));
    const finished = await rowOf(pending);
    check('finishPendingUpload: the call throws, and the row is finished', finish?.message === 'Connection terminated unexpectedly' && finished?.pending_until === null && THUMB_KEY.test(finished?.thumb_key || ''), String(finish?.message));
    await survives('  its preview is queued, spared, and still there', finished.thumb_key, async () => (await store.getAttachmentThumb(bob, pending)) === THUMB);

    const project = (await store.createProject(bob, { id: newId('proj'), name: 'Lost' })).id;
    const fileId = crypto.randomUUID();
    await clearTrash();
    loseReplyTo = /^\s*INSERT INTO project_files /;
    const shelf = await caught(store.addProjectFile(bob, project, { id: fileId, name: 'p.txt', mime: 'text/plain', kind: 'text', bytes: 5, text: 'words', thumb: THUMB }));
    const [shelfRow] = await sql.query('SELECT thumb_key FROM project_files WHERE id = $1', [fileId]);
    check('addProjectFile: the call throws, and the source went in', shelf?.message === 'Connection terminated unexpectedly' && THUMB_KEY.test(shelfRow?.thumb_key || ''), String(shelf?.message));
    await survives('  its preview is queued, spared, and still there', shelfRow.thumb_key, async () => fake.objects.get(shelfRow.thumb_key)?.body.toString('base64') === PNG);
    loseReplyTo = null;
  });

  await part('the size limit follows the backend', async () => {
    const sizer = (await user('u-size')).id;
    useR2();
    check('maxAttachmentBytes: 25 MB with object storage', pg.maxAttachmentBytes() === 25 * MB, String(pg.maxAttachmentBytes()));
    check('  and LIMITS says the same to the browser', files.LIMITS.maxBytes === 25 * MB && { ...files.LIMITS }.maxBytes === 25 * MB);
    const full = await caught(files.saveUpload(sizer, { name: 'full.bin', mime: 'application/octet-stream', data: Buffer.alloc(25 * MB).toString('base64') }));
    check('an upload of 25 MB is kept', full === null, String(full?.message));
    const over = await caught(files.saveUpload(sizer, { name: 'over.bin', mime: 'application/octet-stream', data: Buffer.alloc(25 * MB + 1).toString('base64') }));
    check('  and one of 25 MB + 1 byte is refused', over instanceof Error && /The limit is 25\.0MB per file\./.test(over.message), String(over?.message));
    const doc = await generated(sizer, 'grows.md', 'small');
    check('a rewrite past 5 MB is kept too', (await caught(store.replaceAttachment(sizer, doc.id, { data: Buffer.alloc(6 * MB).toString('base64'), bytes: 6 * MB }))) === null);
    useDb();
    check('maxAttachmentBytes: 5 MB in the database', pg.maxAttachmentBytes() === 5 * MB && pg.MAX_ATTACHMENT_BYTES === 5 * MB && files.LIMITS.maxBytes === 5 * MB);
    const five = await caught(files.saveUpload(sizer, { name: 'five.bin', mime: 'application/octet-stream', data: Buffer.alloc(5 * MB).toString('base64') }));
    const six = await caught(files.saveUpload(sizer, { name: 'six.bin', mime: 'application/octet-stream', data: Buffer.alloc(5 * MB + 1).toString('base64') }));
    check('  5 MB is kept and 5 MB + 1 byte refused', five === null && six instanceof Error && /The limit is 5\.0MB per file\./.test(six.message), `${five?.message} / ${six?.message}`);
    const local = await generated(sizer, 'grows.md', 'small');
    check('  and so is a rewrite past it', (await caught(store.replaceAttachment(sizer, local.id, { data: Buffer.alloc(6 * MB).toString('base64'), bytes: 6 * MB }))) instanceof Error);
    useR2();
  });

  await part('previews, with object storage', async () => {
    useR2();
    const up = await upload(alice, 'pic.txt', 'with a picture', { thumb: THUMB });
    useDb();
    const local = await upload(alice, 'pic.txt', 'with a picture', { thumb: THUMB });
    const fromDb = await store.getAttachmentThumb(alice, local.id);
    useR2();
    const fromR2 = await store.getAttachmentThumb(alice, up.id);
    check('getAttachmentThumb gives the same picture from either backend', fromR2 === THUMB && fromDb === THUMB, `${String(fromR2).slice(0, 40)} / ${String(fromDb).slice(0, 40)}`);
    check('  and nothing for another account', (await store.getAttachmentThumb(bob, up.id)) === null);

    const project = (await store.createProject(alice, { id: newId('proj'), name: 'Pictures' })).id;
    const kept = await projects.addSource(alice, project, { name: 'pixel.png', mime: 'image/png', data: PNG, thumb: THUMB });
    const [keptRow] = await sql.query('SELECT thumb, thumb_key FROM project_files WHERE id = $1', [kept.id]);
    check('a new project source keeps its preview in storage, none in the row', THUMB_KEY.test(keptRow?.thumb_key || '') && keptRow?.thumb === null, JSON.stringify(keptRow));
    check('  stored as a picture', fake.objects.get(keptRow?.thumb_key)?.type === 'image/png');
    useDb();
    const inline = await projects.addSource(alice, project, { name: 'notes.txt', mime: 'text/plain', data: b64('words on the shelf'), thumb: THUMB });
    useR2();
    const shelf = await store.listProjectFiles(alice, project);
    const keyed = shelf.find((f) => f.id === kept.id);
    const held = shelf.find((f) => f.id === inline.id);
    check('the shelf gives a stored preview as an address', keyed?.thumbUrl === `/api/projects/${project}/files/${kept.id}/thumb` && !keyed?.thumb, JSON.stringify(keyed));
    check('  and one held in the database inline', held?.thumb === THUMB && !held?.thumbUrl, JSON.stringify({ ...held, thumb: String(held?.thumb).slice(0, 30) }));
    check('  addProjectFile answers in the same shape', kept?.thumbUrl === keyed?.thumbUrl && !kept?.thumb && inline?.thumb === THUMB, JSON.stringify({ thumbUrl: kept?.thumbUrl, thumb: kept?.thumb }));
    check('  and no storage key leaves the store', !shelf.some((f) => 'thumb_key' in f));
  });

  await part('the routes can sign without reading the bytes', async () => {
    useR2();
    const up = await files.saveUpload(alice, { name: 'look.png', mime: 'image/png', data: PNG });
    const gets = fake.gets;
    const known = await store.blobKeyOf(alice, up.id);
    check('blobKeyOf: the key, the type, the name and the origin', known?.blobKey === (await rowOf(up.id)).blob_key && known?.mime === 'image/png' && known?.name === 'look.png' && known?.origin === 'upload', JSON.stringify(known));
    check('  without a read', fake.gets === gets);
    check('  and nothing for another account', (await store.blobKeyOf(bob, up.id)) === null);
    useDb();
    const local = await files.saveUpload(alice, { name: 'here.png', mime: 'image/png', data: PNG });
    check('a file held in the database has no key', (await store.blobKeyOf(alice, local.id))?.blobKey === null);
    useR2();
  });

  await part('the size report says where the bytes are', async () => {
    const report = await store.storageReport();
    const [want] = await sql.query(
      `SELECT
         (SELECT COALESCE(SUM(bytes), 0) FROM attachments WHERE blob_key IS NOT NULL AND pending_until IS NULL)
       + (SELECT COALESCE(SUM(bytes), 0) FROM attachment_versions WHERE blob_key IS NOT NULL) AS stored,
         (SELECT COALESCE(SUM(bytes), 0) FROM attachments WHERE blob_key IS NULL AND data IS NOT NULL AND origin <> 'machine')
       + (SELECT COALESCE(SUM(bytes), 0) FROM attachment_versions WHERE blob_key IS NULL AND data IS NOT NULL) AS held`,
    );
    check('inObjectStoreBytes', report.inObjectStoreBytes === Number(want.stored) && report.inObjectStoreBytes > 0, `${report.inObjectStoreBytes} vs ${want.stored}`);
    check('inDatabaseBytes', report.inDatabaseBytes === Number(want.held) && report.inDatabaseBytes > 0, `${report.inDatabaseBytes} vs ${want.held}`);
    check('  with counts', Number.isInteger(report.inObjectStoreCount) && report.inObjectStoreCount > 0 && Number.isInteger(report.inDatabaseCount) && report.inDatabaseCount > 0, JSON.stringify({ o: report.inObjectStoreCount, d: report.inDatabaseCount }));
  });

  await part('the invariant: a row\'s bytes are in exactly one place', async () => {
    const wrong = await sql.query(
      `SELECT 'attachments' AS t, id FROM attachments WHERE pending_until IS NULL AND origin <> 'machine' AND (blob_key IS NULL) = (data IS NULL)
       UNION ALL
       SELECT 'attachment_versions', id FROM attachment_versions WHERE (blob_key IS NULL) = (data IS NULL)`,
    );
    check('no row has both or neither of blob_key and data, but a pending one', wrong.length === 0, JSON.stringify(wrong.slice(0, 5)));
    const doubled = await sql.query(
      `SELECT id FROM attachments WHERE thumb IS NOT NULL AND thumb_key IS NOT NULL
       UNION ALL SELECT id FROM project_files WHERE thumb IS NOT NULL AND thumb_key IS NOT NULL`,
    );
    check('no preview is in both places', doubled.length === 0, JSON.stringify(doubled.slice(0, 5)));
    const [{ n }] = await sql.query(`SELECT COUNT(*)::int AS n FROM attachments WHERE blob_key IS NOT NULL`);
    check('  (and object storage was used: rows with keys)', n > 10, String(n));
  });

  // ── Task 3: the files already in the database move to object storage ─────────────────────────
  // Seeded with the database backend on a database of their own (db2), then moved to a stand-in of
  // their own (fake2). Five files and three earlier versions of the same size, oldest first, then
  // four previews: two of files, two on a project's shelf.
  let move = null;
  const SIZE = 200_000;
  const seeded = new Map(); // id → { table, user, data }, and a version's { attachment, revision }
  const previews = new Map(); // id → { table, thumb }
  const sizes = {}; // when → { attachments, attachment_versions, project_files }
  const tableSizes = async () =>
    Object.fromEntries(
      (await sql2.query(`SELECT t AS name, pg_total_relation_size(to_regclass(t))::bigint AS bytes FROM unnest($1::text[]) AS t`, [['attachments', 'attachment_versions', 'project_files']])).map((r) => [r.name, Number(r.bytes)]),
    );
  const total = (s) => Object.values(s || {}).reduce((a, b) => a + b, 0);
  const row2 = async (table, id) => (await sql2.query(`SELECT * FROM ${table} WHERE id = $1`, [id]))[0];
  const trash2 = async () => new Set((await sql2.query('SELECT key FROM blob_trash')).map((r) => r.key));
  // The seeded files still in the database, their bytes as seeded.
  const intact = async () => {
    const out = [];
    for (const [id, { table, data }] of seeded) {
      const row = await row2(table, id);
      if (row?.data === data && row?.blob_key === null) out.push(id);
    }
    return out;
  };
  // Another picture, a real PNG to anything that reads its first bytes, so it reads back as itself.
  const OTHER_THUMB = `data:image/png;base64,${Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.from('another picture')]).toString('base64')}`;
  // A one-pixel GIF: a picture, but not one of the three a preview is moved as.
  const GIF_THUMB = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const spyVacuum = () => {
    const seen = [];
    const real = store2.rawQuery;
    store2.rawQuery = (text, params) => {
      if (/^\s*VACUUM/i.test(text)) seen.push(text.trim());
      return real.call(store2, text, params);
    };
    return { seen, restore: () => (store2.rawQuery = real) };
  };
  const quietWarnings = async (body) => {
    const lines = [];
    const realWarn = console.warn;
    console.warn = (...args) => lines.push(args.map(String).join(' '));
    try {
      return { value: await body(), lines };
    } finally {
      console.warn = realWarn;
    }
  };

  // Final review I-4: carrying a shared conversation on asks for the room from the rows alone, then
  // copies its files one at a time, each read and written before the next is read, so no more than
  // one file's bytes are held at once. A copy that fails leaves nothing of the new conversation.
  await part('carrying a shared conversation on: the room from the rows, then one file at a time', async () => {
    useR2();
    const { forkSharedChat } = await import('../server/routes/chatShare.js');
    const sharer = (await user(newId('u-sharer'))).id;
    const reader = (await user(newId('u-reader'))).id;
    const where = await chat(sharer);
    const words = [0, 1, 2].map((i) => `part ${i}, `.repeat(300));
    const sent = [];
    for (let i = 0; i < 3; i += 1) sent.push(await upload(sharer, `part-${i}.txt`, words[i]));
    await store.appendMessage(sharer, where, { id: newId('m'), role: 'user', text: 'three files', attachments: sent.map((f) => ({ id: f.id, name: f.name, kind: f.kind, mime: f.mime, bytes: f.bytes })) });
    await store.appendMessage(sharer, where, { id: newId('m'), role: 'assistant', text: 'read' });
    await pause(20);
    const token = crypto.randomBytes(32).toString('base64url');
    await store.setChatShare(sharer, where, token);
    const chatsOf = async (who) => Number((await sql.query('SELECT COUNT(*)::int AS n FROM chats WHERE user_id = $1', [who]))[0].n);
    const filesOf = async (who) => Number((await sql.query('SELECT COUNT(*)::int AS n FROM attachments WHERE user_id = $1', [who]))[0].n);

    // Too little room: refused before any file is read.
    process.env.FREE_STORAGE_BYTES = '1000';
    let gets = fake.gets;
    let refused;
    try {
      refused = await forkSharedChat(reader, token);
    } finally {
      delete process.env.FREE_STORAGE_BYTES;
    }
    check('with too little room: refused, from the rows alone, no file read', refused?.code === 'storage_full' && fake.gets === gets && (await chatsOf(reader)) === 0, `${JSON.stringify(refused).slice(0, 80)} ${fake.gets - gets} read(s)`);

    // With room: each PUT of a copy comes after exactly one more read, never after all of them.
    gets = fake.gets;
    const readsAtEachWrite = [];
    fake.onPut(() => {
      readsAtEachWrite.push(fake.gets - gets);
    });
    let forked;
    try {
      forked = await forkSharedChat(reader, token);
    } finally {
      fake.onPut();
    }
    const held = readsAtEachWrite.map((reads, i) => reads - i);
    check('with room: three files copied, each written after one more read, so one file is held at a time', forked?.files === 3 && JSON.stringify(readsAtEachWrite) === '[1,2,3]' && held.every((n) => n === 1), `${JSON.stringify(forked)} reads at each write ${JSON.stringify(readsAtEachWrite)}`);
    const copies = (await sql.query('SELECT id, name, blob_key FROM attachments WHERE user_id = $1 ORDER BY name', [reader]));
    const bytesBack = await Promise.all(copies.map(async (row) => Buffer.from((await store.getAttachment(reader, row.id))?.data || '', 'base64').toString('utf8')));
    check('  the copies are the reader\'s own, at keys of their own, with the same words', copies.length === 3 && copies.every((row) => FILE_KEY.test(row.blob_key || '') && row.blob_key.startsWith(`f/${row.id}/`)) && JSON.stringify(bytesBack) === JSON.stringify(words), copies.map((row) => row.blob_key).join(' '));

    // A read that fails after the first copy: nothing of the new conversation is left.
    const otherReader = (await user(newId('u-reader'))).id;
    let writes = 0;
    fake.onPut(() => {
      writes += 1;
      if (writes === 1) fake.failNext('GET', 503);
    });
    let broke;
    try {
      broke = await caught(forkSharedChat(otherReader, token));
    } finally {
      fake.onPut();
    }
    // Whatever outage is still waiting (only if the copy read nothing after its first write) is used up here.
    await caught(blobs.getBlob(copies[0].blob_key, { maxBytes: 1_000_000 }));
    check('a copy whose read fails part-way: the storage error, and no conversation or file left behind', broke instanceof blobs.BlobUnavailable && (await chatsOf(otherReader)) === 0 && (await filesOf(otherReader)) === 0, `${broke?.name} chats ${await chatsOf(otherReader)} files ${await filesOf(otherReader)}`);
  });

  await part('moving: the files seeded in the database', async () => {
    move = await import('../server/blobs/move.js');
    useDb();
    await store2.createUser({ id: 'm-ann', email: 'm-ann@example.com', passwordHash: 'x', name: 'Ann', role: 'user' });
    await store2.createUser({ id: 'm-ben', email: 'm-ben@example.com', passwordHash: 'x', name: 'Ben', role: 'user' });
    const bytes = () => crypto.randomBytes(SIZE).toString('base64');
    for (let i = 0; i < 3; i += 1) {
      const id = `mv-up-${i}`;
      const user = i === 2 ? 'm-ben' : 'm-ann';
      const data = bytes();
      await store2.createAttachment(user, { id, name: `up-${i}.bin`, mime: 'application/octet-stream', kind: 'binary', bytes: SIZE, data, thumb: i < 2 ? THUMB : null });
      seeded.set(id, { table: 'attachments', user, data });
      if (i < 2) previews.set(id, { table: 'attachments', thumb: THUMB });
      await pause(3);
    }
    // Two made files, rewritten three times between them: three versions, each holding what it replaced.
    for (const [id, rewrites] of [['mv-gen-0', 2], ['mv-gen-1', 1]]) {
      let data = bytes();
      await store2.createAttachment('m-ann', { id, name: `${id}.md`, mime: 'text/markdown', kind: 'text', bytes: SIZE, data, origin: 'generated', source: 'words' });
      for (let r = 1; r <= rewrites; r += 1) {
        await pause(3);
        seeded.set(`${id}-v${r}`, { table: 'attachment_versions', user: 'm-ann', data, attachment: id, revision: r });
        data = bytes();
        await store2.replaceAttachment('m-ann', id, { data, bytes: SIZE, source: `words ${r}` });
      }
      seeded.set(id, { table: 'attachments', user: 'm-ann', data });
      await pause(3);
    }
    // A file kept on the cloud computer has no bytes here and is not one to move. Its preview is a
    // picture no preview may be now (cleanThumb): it stays in its row and is never counted as left.
    await store2.createAttachment('m-ann', { id: 'mv-machine', name: 'disk.iso', mime: 'application/octet-stream', kind: 'binary', bytes: 10, data: '', origin: 'machine', source: 'uploads/disk.iso', thumb: GIF_THUMB });
    await store2.createProject('m-ann', { id: 'mv-proj', name: 'Moving' });
    for (const id of ['mv-pf-0', 'mv-pf-1']) {
      await store2.addProjectFile('m-ann', 'mv-proj', { id, name: `${id}.txt`, mime: 'text/plain', kind: 'text', bytes: 5, text: 'words', thumb: THUMB });
      previews.set(id, { table: 'project_files', thumb: THUMB });
    }
    const rows = await Promise.all([...seeded].map(([id, { table }]) => row2(table, id)));
    check('5 files and 3 versions, each with its bytes in the row and no key', seeded.size === 8 && rows.every((r, i) => r?.data === [...seeded.values()][i].data && r?.blob_key === null), `${seeded.size} seeded`);
    check('  and 4 previews held inline', (await Promise.all([...previews].map(([id, { table }]) => row2(table, id)))).every((r) => r?.thumb === THUMB && r?.thumb_key === null));
    sizes.seeded = await tableSizes();

    const putsBefore = fake2.puts;
    const idle = await move.moveToObjectStorage({ store: store2 });
    check('with the database backend it moves nothing and says how many wait', idle.moved === 0 && idle.movedBytes === 0 && idle.skipped === 0 && idle.failed === 0 && idle.left === 12 && fake2.puts === putsBefore, JSON.stringify(idle));
  });

  await part('moving: a copy that fails or does not verify never clears a row', async () => {
    useMoveStorage();
    fake2.failNext('PUT', 503);
    const down = await move.moveToObjectStorage({ store: store2, budgetBytes: 1 });
    check('a write that fails: that file failed, nothing moved', down.failed === 1 && down.moved === 0 && down.left === 12, JSON.stringify(down));
    check('  and no row lost its bytes', (await intact()).length === 8, `${(await intact()).length} of 8 intact`);

    // A write whose answer never came, or a check that threw, may still have landed or land later:
    // queued, never deleted then and there (review M-1).
    await sql2.query('DELETE FROM blob_trash');
    let landed = null;
    fake2.onPut(({ key }) => {
      fake2.onPut();
      landed = key;
      throw new Error('the answer to this write is lost');
    });
    const deletesBefore = fake2.deletes;
    const lost = await move.moveToObjectStorage({ store: store2, budgetBytes: 1 });
    check('a write that threw after storage kept the object: failed, the row keeps its bytes', lost.failed === 1 && lost.moved === 0 && (await intact()).length === 8, JSON.stringify(lost));
    check('  and its key is queued, not deleted then and there', !!landed && fake2.objects.has(landed) && (await trash2()).has(landed) && fake2.deletes === deletesBefore, `${landed} deletes ${fake2.deletes - deletesBefore}`);
    fake2.failNext('HEAD', 503);
    const unchecked = await move.moveToObjectStorage({ store: store2, budgetBytes: 1 });
    const queued = [...(await trash2())].filter((key) => key !== landed);
    check('a check that threw: failed, its copy queued and not deleted', unchecked.failed === 1 && (await intact()).length === 8 && queued.length === 1 && fake2.objects.has(queued[0]) && fake2.deletes === deletesBefore, `${JSON.stringify(unchecked)} ${queued.join(', ')}`);
    const emptied = await store2.emptyBlobTrash({ budgetMs: 20_000, minAgeMs: 0 });
    check('  the next trash run removes both', emptied.removed === 2 && !fake2.objects.has(landed) && !fake2.objects.has(queued[0]) && (await trash2()).size === 0, JSON.stringify(emptied));

    let wrong = null;
    fake2.onPut(({ key }) => {
      fake2.onPut();
      wrong = key;
      fake2.corruptEtag(key);
    });
    const bad = await move.moveToObjectStorage({ store: store2, budgetBytes: 1 });
    check('a copy whose ETag is wrong: failed, and the row keeps its bytes', bad.failed === 1 && bad.moved === 0 && (await intact()).length === 8, JSON.stringify(bad));
    check('  and the copy is not left behind', !!wrong && !fake2.objects.has(wrong), String(wrong));

    await sql2.query('DELETE FROM blob_trash');
    fake2.onPut(({ key }) => {
      fake2.onPut();
      wrong = key;
      fake2.corruptEtag(key);
    });
    fake2.failNext('DELETE', 503);
    const kept = await move.moveToObjectStorage({ store: store2, budgetBytes: 1 });
    check('  one storage will not delete just then is queued for deletion', kept.failed === 1 && (await trash2()).has(wrong) && fake2.objects.has(wrong), `${JSON.stringify(kept)} queued ${(await trash2()).has(wrong)}`);
  });

  await part('moving: a file rewritten while it is copied is skipped, its new bytes intact', async () => {
    useMoveStorage();
    const changed = crypto.randomBytes(SIZE).toString('base64');
    let copied = null;
    fake2.onPut(async ({ key }) => {
      fake2.onPut();
      copied = key;
      await sql2.query('UPDATE attachments SET data = $2 WHERE id = $1', [key.split('/')[1], changed]);
    });
    const run = await move.moveToObjectStorage({ store: store2, budgetBytes: 1 });
    const id = String(copied).split('/')[1];
    const row = await row2('attachments', id);
    check('skipped, and the row holds what was written meanwhile', run.skipped === 1 && run.moved === 0 && row?.data === changed && row?.blob_key === null, `${JSON.stringify(run)} ${id}`);
    check('  and the copy of the bytes it had is removed', !!copied && !fake2.objects.has(copied));
    if (seeded.has(id)) seeded.get(id).data = changed;
  });

  await part('moving: the budgets', async () => {
    useMoveStorage();
    const puts = fake2.puts;
    const byBytes = await move.moveToObjectStorage({ store: store2, budgetBytes: SIZE + 1 });
    check('budgetBytes: it stops after the first file over the line', byBytes.moved === 2 && byBytes.movedBytes === 2 * SIZE && fake2.puts - puts === 2 && byBytes.left === 10, JSON.stringify(byBytes));
    fake2.onPut(() => pause(150));
    const startedAt = Date.now();
    let progress = 0;
    const byClock = await move.moveToObjectStorage({ store: store2, budgetMs: 200, onProgress: () => (progress += 1) });
    const took = Date.now() - startedAt;
    fake2.onPut();
    check('budgetMs: it stops on the clock', byClock.moved >= 1 && byClock.moved <= 3 && byClock.left === 10 - byClock.moved && took < 1500, `${JSON.stringify(byClock)} in ${took} ms`);
    check('  and says how far it got as it goes', progress >= 1, String(progress));
  });

  await part('moving: a second run finishes the rest; previews follow the same rules', async () => {
    useMoveStorage();
    // The first preview's copy does not verify; the second is changed while it is copied.
    let pictures = 0;
    let badPicture = null;
    let changedId = null;
    fake2.onPut(async ({ key }) => {
      if (!key.endsWith('-thumb')) return;
      pictures += 1;
      if (pictures === 1) {
        badPicture = key;
        fake2.corruptEtag(key);
      }
      if (pictures === 2) {
        changedId = key.split('/')[1];
        await sql2.query('UPDATE attachments SET thumb = $2 WHERE id = $1', [changedId, OTHER_THUMB]);
        await sql2.query('UPDATE project_files SET thumb = $2 WHERE id = $1', [changedId, OTHER_THUMB]);
      }
    });
    const filesLeft = (await intact()).length;
    const rest = await move.moveToObjectStorage({ store: store2 });
    fake2.onPut();
    const unmoved = [];
    for (const [id, { table }] of seeded) {
      const row = await row2(table, id);
      if (!FILE_KEY.test(row?.blob_key || '') || row?.data !== null) unmoved.push(id);
    }
    check('every file is moved: a key, and no bytes in the row', unmoved.length === 0, unmoved.join(', '));
    const badId = String(badPicture).split('/')[1];
    const badRow = await row2(previews.get(badId)?.table || 'attachments', badId);
    check('a preview whose copy does not verify keeps its picture', badRow?.thumb === THUMB && badRow?.thumb_key === null && !fake2.objects.has(badPicture), `${badId} ${badRow?.thumb_key}`);
    const changedRow = await row2(previews.get(changedId)?.table || 'attachments', changedId);
    check('  one changed while it was copied is skipped, the change intact', changedRow?.thumb === OTHER_THUMB && changedRow?.thumb_key === null, String(changedId));
    check('  counted so: the files that were left and two previews moved, one failed, one skipped', filesLeft > 0 && rest.moved === filesLeft + 2 && rest.failed === 1 && rest.skipped === 1 && rest.left === 2, `${filesLeft} files left; ${JSON.stringify(rest)}`);
    if (previews.has(changedId)) previews.get(changedId).thumb = OTHER_THUMB;
    sizes.moved = await tableSizes();

    const last = await move.moveToObjectStorage({ store: store2 });
    check('and the next run moves those two', last.moved === 2 && last.left === 0 && last.failed === 0, JSON.stringify(last));
  });

  await part('moving: what the stand-in holds is what the rows held', async () => {
    useMoveStorage();
    const emptied = await store2.emptyBlobTrash({ budgetMs: 20_000, minAgeMs: 0 });
    check('(the copy whose delete failed goes with the next trash run)', emptied.removed >= 1 && (await trash2()).size === 0, JSON.stringify(emptied));
    const keys = [...fake2.objects.keys()];
    check('the stand-in has 8 files and 4 previews', keys.filter((k) => FILE_KEY.test(k)).length === 8 && keys.filter((k) => THUMB_KEY.test(k)).length === 4, `${keys.length} objects`);
    const wrong = [];
    for (const [id, { table, data }] of seeded) {
      const row = await row2(table, id);
      const object = fake2.objects.get(row?.blob_key);
      const body = Buffer.from(data, 'base64');
      if (!object || !object.body.equals(body) || row.blob_etag !== md5(body)) wrong.push(id);
    }
    check('  each file\'s bytes equal the original, its ETag recorded', wrong.length === 0, wrong.join(', '));
    const upload = fake2.objects.get((await row2('attachments', 'mv-up-0'))?.blob_key);
    check('  stored as its stored type: a download', upload?.type === 'application/octet-stream' && /^attachment/.test(upload?.disposition || ''), `${upload?.type} ${upload?.disposition}`);
    const pictures = [];
    for (const [id, { table, thumb }] of previews) {
      const row = await row2(table, id);
      const object = fake2.objects.get(row?.thumb_key);
      const want = Buffer.from(thumb.split(',')[1], 'base64');
      if (row?.thumb !== null || !THUMB_KEY.test(row?.thumb_key || '') || !row.thumb_key.startsWith(`f/${id}/`) || !object?.body.equals(want) || object.type !== 'image/png' || !/^inline/.test(object.disposition || '')) pictures.push(id);
    }
    check('every preview moved to its key, its picture decoded from the data URL, stored inline', pictures.length === 0, pictures.join(', '));
    const machine = await row2('attachments', 'mv-machine');
    check('a file kept on the cloud computer is left as it is', machine?.blob_key === null && machine?.data === '');
    check('a preview in another form stays in its row (review M-2)', machine?.thumb === GIF_THUMB && machine?.thumb_key === null, String(machine?.thumb_key));
    const reads = [];
    for (const [id, { table, user, data, attachment, revision }] of seeded) {
      const got = table === 'attachments' ? await store2.getAttachment(user, id) : await store2.getAttachmentVersion(user, attachment, revision);
      if (got?.data !== data) reads.push(id);
    }
    check('each file reads back through the store as it was', reads.length === 0, reads.join(', '));
    check('  and so does a preview', (await store2.getAttachmentThumb('m-ann', 'mv-up-0')) === previews.get('mv-up-0').thumb && (await store2.getAttachmentThumb('m-ann', 'mv-up-1')) === previews.get('mv-up-1').thumb);
  });

  await part('compaction, once nothing is left to move', async () => {
    useMoveStorage();
    const spy = spyVacuum();
    try {
      const ran = await move.compactFileTables({ store: store2 });
      sizes.compacted = await tableSizes();
      check('it runs VACUUM (FULL, ANALYZE) on the three file tables, once each', ran.ran === true && spy.seen.length === 3 && ['attachments', 'attachment_versions', 'project_files'].every((t) => spy.seen.includes(`VACUUM (FULL, ANALYZE) ${t}`)), `${JSON.stringify(ran)} ${spy.seen.join(' | ')}`);
      const at = await store2.getSetting('storage:compacted_at');
      check('  and records storage:compacted_at', typeof at === 'string' && Number.isFinite(Date.parse(at)), String(at));
      const idle = await quietWarnings(() => move.moveToObjectStorage({ store: store2 }));
      const kept = await row2('attachments', 'mv-machine');
      check('  with a preview in another form still in its row: not left to move, not warned about each run', ran.ran === true && kept?.thumb === GIF_THUMB && idle.value?.left === 0 && idle.value?.failed === 0 && idle.lines.length === 0, `${JSON.stringify(idle.value)} | ${idle.lines.join(' | ')}`);
      const shrunk = Object.keys(sizes.seeded || {}).filter((t) => t !== 'project_files').every((t) => sizes.compacted[t] < sizes.seeded[t] / 4);
      check('  the tables are a fraction of what they were with the bytes in them', shrunk && ran.before > ran.after && total(sizes.compacted) < total(sizes.seeded), JSON.stringify(sizes));
      const reads = [];
      for (const [id, { table, user, data, attachment, revision }] of seeded) {
        const got = table === 'attachments' ? await store2.getAttachment(user, id) : await store2.getAttachmentVersion(user, attachment, revision);
        if (got?.data !== data) reads.push(id);
      }
      check('  and every row reads back the same afterwards', reads.length === 0 && (await store2.listProjectFiles('m-ann', 'mv-proj')).length === 2 && (await store2.getAttachmentThumb('m-ann', 'mv-up-0')) === previews.get('mv-up-0').thumb, reads.join(', '));

      const again = await move.compactFileTables({ store: store2 });
      check('a second call is a no-op', again.ran === false && spy.seen.length === 3 && (await store2.getSetting('storage:compacted_at')) === at, JSON.stringify(again));

      // A file held in the database again: on the database backend, or while storage could not be reached.
      useDb();
      await store2.createAttachment('m-ben', { id: 'mv-late', name: 'late.txt', mime: 'text/plain', kind: 'text', bytes: 4, data: b64('late') });
      useMoveStorage();
      const waits = await move.compactFileTables({ store: store2 });
      check('not while a file waits to move', waits.ran === false && spy.seen.length === 3, JSON.stringify(waits));
      await pause(5);
      const moved = await move.moveToObjectStorage({ store: store2 });
      const rerun = await move.compactFileTables({ store: store2 });
      check('  and once it has moved, it may run again', moved.moved === 1 && moved.left === 0 && rerun.ran === true && spy.seen.length === 6, `${JSON.stringify(moved)} ${JSON.stringify(rerun)}`);
    } finally {
      spy.restore();
    }
  });

  await part('compaction that fails is logged, never thrown, and tried again the next day', async () => {
    // A run that throws after moving a file still records that files left, so compaction comes.
    useDb();
    for (const id of ['mv-throw-a', 'mv-throw-b']) {
      await store2.createAttachment('m-ben', { id, name: `${id}.txt`, mime: 'text/plain', kind: 'text', bytes: id.length, data: b64(id) });
      await pause(3);
    }
    useMoveStorage();
    await store2.setSetting('storage:moved_at', '2000-01-01T00:00:00.000Z');
    const realRaw = store2.rawQuery;
    let writes = 0;
    store2.rawQuery = (text, params) => {
      if (/^UPDATE attachments SET blob_key/.test(text) && (writes += 1) === 2) return Promise.reject(new Error('Connection terminated unexpectedly'));
      return realRaw.call(store2, text, params);
    };
    let thrown;
    try {
      thrown = await caught(move.moveToObjectStorage({ store: store2 }));
    } finally {
      store2.rawQuery = realRaw;
    }
    const movedAt = await store2.getSetting('storage:moved_at');
    const first = await row2('attachments', 'mv-throw-a');
    const second = await row2('attachments', 'mv-throw-b');
    check('a run that throws after moving a file still records that files left', thrown?.message === 'Connection terminated unexpectedly' && Date.parse(movedAt) > Date.parse('2001-01-01') && FILE_KEY.test(first?.blob_key || '') && second?.data === b64('mv-throw-b') && second?.blob_key === null, `${thrown?.message} ${movedAt}`);

    useDb();
    await store2.createAttachment('m-ben', { id: 'mv-later', name: 'later.txt', mime: 'text/plain', kind: 'text', bytes: 5, data: b64('later') });
    useMoveStorage();
    await pause(5);
    check('(it moved)', (await move.moveToObjectStorage({ store: store2 })).left === 0);
    const real = store2.rawQuery;
    let tries = 0;
    store2.rawQuery = (text, params) => {
      if (/^\s*VACUUM/i.test(text)) {
        tries += 1;
        return Promise.reject(new Error('canceling statement due to statement timeout'));
      }
      return real.call(store2, text, params);
    };
    try {
      const failed = await quietWarnings(() => move.compactFileTables({ store: store2 }));
      check('a failure: not run, not thrown, logged', failed.value?.ran === false && tries === 1 && failed.lines.some((l) => /compact/i.test(l) && /statement timeout/.test(l)), `${JSON.stringify(failed.value)} | ${failed.lines.join(' | ')}`);
      const soon = await move.compactFileTables({ store: store2 });
      check('  not tried again the same day', soon.ran === false && tries === 1, JSON.stringify(soon));
      await store2.setSetting('storage:compact_tried_at', new Date(Date.now() - 2 * 86_400_000).toISOString());
      store2.rawQuery = real;
      const nextDay = await move.compactFileTables({ store: store2 });
      check('  and a day on it runs', nextDay.ran === true, JSON.stringify(nextDay));
    } finally {
      store2.rawQuery = real;
    }

    // A connection whose every statement is inside a transaction cannot run VACUUM at all.
    store2.rawQuery = (text, params) => (/^\s*VACUUM/i.test(text) ? db2.transaction(async (tx) => (await tx.query(text, params)).rows) : real.call(store2, text, params));
    try {
      const at = await store2.getSetting('storage:compacted_at');
      const refused = await quietWarnings(() => move.compactFileTables({ store: store2, force: true }));
      check('a database connection that cannot run VACUUM: skipped with a log line, never thrown', refused.value?.ran === false && refused.lines.some((l) => /cannot compact/i.test(l)), `${JSON.stringify(refused.value)} | ${refused.lines.join(' | ')}`);
      check('  and not recorded as done', (await store2.getSetting('storage:compacted_at')) === at);
    } finally {
      store2.rawQuery = real;
    }
    const forced = await move.compactFileTables({ store: store2, force: true });
    check('force runs it whatever the setting says', forced.ran === true, JSON.stringify(forced));
  });

  await part('the size report says how big the database and each table are', async () => {
    const report = await store2.storageReport();
    const [{ n: tableCount }] = await sql2.query(`SELECT COUNT(*)::int AS n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public' AND c.relkind IN ('r', 'p')`);
    check('databaseBytes', Number.isSafeInteger(report.databaseBytes) && report.databaseBytes > 0, String(report.databaseBytes));
    const tables = Array.isArray(report.tables) ? report.tables : [];
    check('tables: every table in the public schema, as { name, bytes }', tables.length === tableCount && tables.every((t) => Object.keys(t).sort().join() === 'bytes,name' && typeof t.name === 'string' && Number.isSafeInteger(t.bytes)), `${tables.length} of ${tableCount}`);
    check('  largest first', tables.every((t, i) => i === 0 || tables[i - 1].bytes >= t.bytes));
    check('  the file tables among them, at their measured size', ['attachments', 'attachment_versions', 'project_files'].every((name) => tables.some((t) => t.name === name)) && tables.find((t) => t.name === 'attachments')?.bytes === (await tableSizes()).attachments);
    check('  beside inDatabaseBytes and inObjectStoreBytes', report.inDatabaseBytes === 0 && report.inObjectStoreBytes >= 8 * SIZE, `${report.inDatabaseBytes} / ${report.inObjectStoreBytes}`);
    const fmt = (s) => Object.entries(s || {}).map(([t, b]) => `${t} ${b}`).join(', ');
    console.log(`    table sizes (bytes, pg_total_relation_size) — seeded: ${fmt(sizes.seeded)}; moved: ${fmt(sizes.moved)}; compacted: ${fmt(sizes.compacted)}`);
  });

  await part('the heartbeat moves what is left, as its last step', async () => {
    useR2();
    const held = async () =>
      Number(
        (
          await sql.query(
            `SELECT (SELECT COUNT(*) FROM attachments WHERE blob_key IS NULL AND data IS NOT NULL AND origin <> 'machine' AND pending_until IS NULL)
                  + (SELECT COUNT(*) FROM attachment_versions WHERE blob_key IS NULL AND data IS NOT NULL)
                  + (SELECT COUNT(*) FROM attachments WHERE thumb IS NOT NULL AND thumb_key IS NULL AND thumb ~ '^data:image/(png|jpeg|webp);base64,.')
                  + (SELECT COUNT(*) FROM project_files WHERE thumb IS NOT NULL AND thumb_key IS NULL AND thumb ~ '^data:image/(png|jpeg|webp);base64,.') AS n`,
          )
        )[0].n,
      );
    const before = await held();
    check('(files the parts above kept in the database)', before > 5, String(before));
    process.env.CRON_SECRET = 'blob-store-cron-secret';
    const { createApp } = await import('../server/app.js');
    const server = createApp().listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
      const res = await fetch(`http://127.0.0.1:${port}/api/cron/run-tasks`, { headers: { Authorization: 'Bearer blob-store-cron-secret' } });
      const body = await res.json().catch(() => ({}));
      check('the heartbeat answers with what it moved', res.status === 200 && body.moved?.moved > 0 && body.moved?.left === 0 && body.moved?.failed === 0, `${res.status} ${JSON.stringify(body.moved)}`);
      check('  and nothing is left in the database', (await held()) === 0, String(await held()));
      check('  and then the file tables are compacted', typeof (await store.getSetting('storage:compacted_at')) === 'string');
    } finally {
      await new Promise((resolve) => server.close(resolve));
      delete process.env.CRON_SECRET;
    }
  });

  await part('the confidentiality and translation rules hold for the new sentences', async () => {
    const source = fs.readFileSync(fileURLToPath(new URL('../server/store/pg.js', import.meta.url)), 'utf8');
    const thrown = [...source.matchAll(/new Error\(\s*'([^']+)'/g)].map((m) => m[1]).filter((text) => /storage|pending|upload/i.test(text));
    const { vi } = await import('../server/i18n/vi.js');
    const untranslated = thrown.filter((text) => !vi[text]);
    check('every new sentence the store throws has its Vietnamese', untranslated.length === 0, untranslated.join(' | '));
    check('  and none names the service', !thrown.some((text) => VENDOR.test(text)), thrown.join(' | '));
  });
} finally {
  blobs.__testing.reset();
  await fake.close();
  await fake2.close();
  await db.close();
  await db2.close();
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);

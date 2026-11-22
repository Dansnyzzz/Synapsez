/**
 * Which database driver, and moving from one database to another (2026-10-19).
 *
 * The free Neon project ran out of compute hours and the app moved to Supabase,
 * which is reached through a node-postgres pool rather than Neon's HTTP driver.
 * What this pins: the driver is chosen by host; TLS is always on and verified
 * when given the CA; a pooled transaction is all-or-nothing on one connection;
 * and `db:copy` carries every table across, JSON intact.
 *
 * There is no Supabase here — the pool is a stand-in and the databases are
 * in-process. What talking to a real pooler adds is checked live, not here.
 *
 *   node test/database.test.mjs
 */
process.env.ENCRYPTION_KEY ||= 'database-test-key';
process.env.SESSION_SECRET ||= 'database-test-secret';

let failures = 0;
const section = (n) => console.log(`\n\x1b[1m${n}\x1b[0m`);
const check = (l, ok, d = '') => {
  console.log(`  ${ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${l}${d ? ` — ${d}` : ''}`);
  if (!ok) failures += 1;
};

const { isNeonUrl, poolOptions, pgDriver, openDatabase } = await import('../server/store/driver.js');

section('the driver is chosen by where the database is');
{
  check('a Neon host is Neon', isNeonUrl('postgresql://u:p@ep-cool-name-123.ap-southeast-1.aws.neon.tech/neondb?sslmode=require'));
  check('a Supabase pooler is not', !isNeonUrl('postgresql://postgres.abc:p@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres'));
  check('nor is a host that merely mentions neon', !isNeonUrl('postgresql://u:p@neon.tech.evil.example/db'));
  const neon = await openDatabase('postgresql://u:p@ep-x.us-east-2.aws.neon.tech/neondb', { env: {} });
  check('  Neon gets its own driver', typeof neon === 'function' && typeof neon.query === 'function');
  const pooled = await openDatabase('postgresql://postgres.abc:p@aws-0-eu-west-1.pooler.supabase.com:6543/postgres', { env: {} });
  check('  anything else a pool, in the store\'s shape', typeof pooled.query === 'function' && typeof pooled.transaction === 'function');
  await pooled.end();
  const forced = await openDatabase('postgresql://u:p@ep-x.us-east-2.aws.neon.tech/neondb', { env: { DATABASE_DRIVER: 'pg' } });
  check('  and DATABASE_DRIVER settles it by hand', typeof forced.transaction === 'function' && typeof forced !== 'function');
  await forced.end();

  const { createPgStore } = await import('../server/store/pg.js');
  let asked = '';
  const fn = Object.assign(() => {}, { query: async (text) => ((asked = text), []) });
  createPgStore(fn).schemaStamp();
  check('the store takes a driver that is a function, as Neon\'s is', /FROM settings/.test(asked), asked);
}

section('TLS is always on, and verified when the CA is given');
{
  const url = 'postgresql://postgres.abc:secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=require';
  const plain = poolOptions(url, {});
  check('encrypted without the CA, but not claimed verified', plain.ssl && plain.ssl.rejectUnauthorized === false, JSON.stringify(plain.ssl));
  check('  sslmode is taken out of the string so it cannot overrule that', !/sslmode/.test(plain.connectionString), plain.connectionString);
  check('  one connection per instance, as Supabase asks of serverless', plain.max === 1);
  const pem = '-----BEGIN CERTIFICATE-----\\nMIIBfake\\n-----END CERTIFICATE-----';
  const verified = poolOptions(url, { DATABASE_CA_CERT: pem });
  check('with the CA, the server is verified', verified.ssl.rejectUnauthorized === true && verified.ssl.ca.includes('\nMIIBfake\n'), JSON.stringify(verified.ssl).slice(0, 80));
  check('a database on this machine is plain', poolOptions('postgresql://u:p@localhost:5432/db', {}).ssl === false);
  check('sslmode=disable is honoured', poolOptions('postgresql://u:p@db.example.com/db?sslmode=disable', {}).ssl === false);
}

section('a pooled query waits to be awaited, and a transaction is one connection');
{
  const log = [];
  const client = {
    async query(text, params) {
      log.push(`client:${text}${params?.length ? ` ${JSON.stringify(params)}` : ''}`);
      if (/boom/.test(text)) throw new Error('boom');
      return { rows: [{ text }] };
    },
    release() {
      log.push('release');
    },
  };
  const pool = {
    async query(text) {
      log.push(`pool:${text}`);
      return { rows: [{ ok: 1 }] };
    },
    async connect() {
      log.push('connect');
      return client;
    },
  };
  const db = pgDriver(pool);
  const a = db.query('SELECT 1');
  check('nothing runs until it is awaited', log.length === 0, log.join(' | '));
  const rows = await a;
  check('  then it runs, answering with the rows', rows[0]?.ok === 1 && log[0] === 'pool:SELECT 1', log.join(' | '));
  log.length = 0;
  await db.transaction([db.query('DELETE FROM t WHERE x = $1', [1]), db.query('INSERT INTO t VALUES ($1)', [2])]);
  check(
    'a transaction runs its queries on one connection, between BEGIN and COMMIT, and lets it go',
    log.join(' | ') === 'connect | client:BEGIN | client:DELETE FROM t WHERE x = $1 [1] | client:INSERT INTO t VALUES ($1) [2] | client:COMMIT | release',
    log.join(' | '),
  );
  log.length = 0;
  let failed = '';
  try {
    await db.transaction([db.query('INSERT 1'), db.query('boom'), db.query('INSERT 3')]);
  } catch (err) {
    failed = err.message;
  }
  check(
    'a failure rolls it all back and still lets the connection go',
    failed === 'boom' && log.join(' | ') === 'connect | client:BEGIN | client:INSERT 1 | client:boom | client:ROLLBACK | release',
    log.join(' | '),
  );
}

section('db:copy carries every table across, in an order the foreign keys allow');
{
  const { foreignKeyOrder, copyDatabase } = await import('../scripts/copy-database.js');
  const { order, cycle } = foreignKeyOrder(['messages', 'chats', 'users', 'a', 'b'], [
    { child: 'messages', parent: 'chats' },
    { child: 'chats', parent: 'users' },
    { child: 'a', parent: 'b' },
    { child: 'b', parent: 'a' },
  ]);
  check('parents before children', order.indexOf('users') < order.indexOf('chats') && order.indexOf('chats') < order.indexOf('messages'), order.join(','));
  check('  and a pair that refer to each other is named, not lost', cycle.join(',') === 'a,b' && order.includes('a'), cycle.join(','));

  const { PGlite } = await import('@electric-sql/pglite');
  const driverOf = (db) => ({ query: async (text, params = []) => (await db.query(text, params)).rows });
  const source = new PGlite();
  const target = new PGlite();
  const { createPgStore } = await import('../server/store/pg.js');
  const old = createPgStore(driverOf(source));
  await old.init();
  const user = await old.createUser({ id: 'u-copy', email: 'copy@example.com', name: 'Copy', passwordHash: 'x', role: 'user' });
  await old.createChat(user.id, { id: 'c-copy', title: 'Kept across', model: 'auto' });
  await old.appendMessage(user.id, 'c-copy', {
    id: 'm-copy',
    role: 'assistant',
    text: 'Đây là câu trả lời.',
    toolCalls: [{ id: 't1', name: 'read_file', input: { path: 'figs/Figure_4.png' } }],
  });
  await old.createAttachment(user.id, { id: 'a-copy', name: 'Figure_4.png', mime: 'image/png', kind: 'image', bytes: 3, data: 'AAAA', origin: 'step', chatId: 'c-copy', thumb: null });

  const said = [];
  const copied = await copyDatabase(driverOf(source), driverOf(target), { say: (line) => said.push(line) });
  const moved = createPgStore(driverOf(target));
  const chat = await moved.getChat(user.id, 'c-copy');
  const messages = await moved.listMessages(user.id, 'c-copy');
  const file = await moved.getAttachment(user.id, 'a-copy');
  check('the account, its conversation and its file are all there', chat?.title === 'Kept across' && !!file && (await moved.getUserByEmail('copy@example.com'))?.id === user.id);
  check('  JSON arrives as JSON — a list of tool calls stays a list', Array.isArray(messages[0]?.toolCalls) && messages[0].toolCalls[0]?.input?.path === 'figs/Figure_4.png', JSON.stringify(messages[0]?.toolCalls));
  check('  and text in any language arrives whole', messages[0]?.text === 'Đây là câu trả lời.');
  check('it says how many rows each table took', copied.users === 1 && copied.messages === 1 && said.some((l) => /users: 1/.test(l)), JSON.stringify(copied));
  const again = await copyDatabase(driverOf(source), driverOf(target), { say: () => {} });
  const count = (await target.query('SELECT count(*)::int AS n FROM messages')).rows[0].n;
  check('running it again changes nothing — what is there is left as it is, and it says so', count === 1 && again.messages === 0, `${count} ${again.messages}`);
  await source.close();
  await target.close();
}

section('db:copy moves the sequences past the rows it copied (schema 53)');
{
  const { copyDatabase } = await import('../scripts/copy-database.js');
  const { PGlite } = await import('@electric-sql/pglite');
  const { createPgStore } = await import('../server/store/pg.js');
  const driverOf = (db) => ({ query: async (text, params = []) => (await db.query(text, params)).rows });
  const source = new PGlite();
  const target = new PGlite();
  const old = createPgStore(driverOf(source));
  await old.init();
  await old.createUser({ id: 'u-seq', email: 'seq@example.com', passwordHash: 'x', role: 'user' });
  for (let i = 0; i < 3; i += 1) await old.creditBalance('u-seq', 1000, { kind: 'topup' });
  const t1 = await old.recordTransfer({ dedupe: 'ref:A', amountVnd: 1, outcome: 'topup', via: 'webhook' });
  await old.recordTransfer({ dedupe: 'ref:B', amountVnd: 1, outcome: 'topup', via: 'webhook' });
  await old.createReceipt({ userId: 'u-seq', transferId: t1.id, amountVnd: 1, lines: [] });
  const last = await old.createReceipt({ userId: 'u-seq', amountVnd: 1, lines: [] });
  await copyDatabase(driverOf(source), driverOf(target), { say: () => {} });
  const moved = createPgStore(driverOf(target));
  let clash = '';
  try {
    await moved.creditBalance('u-seq', 5, { kind: 'adjust' });
    const t = await moved.recordTransfer({ dedupe: 'ref:C', amountVnd: 1, outcome: 'topup', via: 'webhook' });
    clash = String(t.id);
  } catch (err) {
    clash = `clash: ${err.message}`;
  }
  const next = await moved.createReceipt({ userId: 'u-seq', amountVnd: 1, lines: [] });
  const lastNo = Number(last.number.split('-').pop());
  check('a new entry and transfer on the copy do not collide with the copied ones', clash === '3', clash);
  check('  and the next receipt number follows the last copied', Number(next.number.split('-').pop()) === lastNo + 1 && next.number !== last.number, `${last.number} then ${next.number}`);
  const ids = (await target.query('SELECT id FROM balance_entries ORDER BY id')).rows.map((r) => Number(r.id));
  check('  entries are 1,2,3 then the new 4', ids.join() === '1,2,3,4', ids.join());
  await source.close();
  await target.close();
}

/**
 * Somebody signed up on the new database before the old one could be copied —
 * the same email, a new account (owner, 2026-10-20). The old account's rows go
 * to the account already there, and what was made since stays.
 */
section('db:copy merges an old account into the one with the same email');
{
  const { copyDatabase } = await import('../scripts/copy-database.js');
  const { PGlite } = await import('@electric-sql/pglite');
  const { createPgStore } = await import('../server/store/pg.js');
  const driverOf = (db) => ({ query: async (text, params = []) => (await db.query(text, params)).rows });
  const source = new PGlite();
  const target = new PGlite();
  const old = createPgStore(driverOf(source));
  const now = createPgStore(driverOf(target));
  await old.init();
  await now.init();
  await old.createUser({ id: 'u-neon', email: 'owner@example.com', name: 'Owner', passwordHash: 'x', role: 'admin' });
  await old.createChat('u-neon', { id: 'c-from-neon', title: 'Before the move', model: 'auto' });
  await old.appendMessage('u-neon', 'c-from-neon', { id: 'm-neon', role: 'user', text: 'Ghi chú cũ' });
  await old.setUserSetting('u-neon', 'prefs', { language: 'vi', defaultModel: 'old-model' });
  await old.setUserSetting('u-neon', 'memory_note', { text: 'kept from before' });
  // Credentials sealed to the old id (crypto.js v2): bound to it, they must be re-bound to the id they join.
  const { encryptSecret, decryptSecret } = await import('../server/crypto.js');
  await old.saveConnector('u-neon', 'github', encryptSecret('ghp_from_neon', ['connector', 'u-neon', 'github']), 'octo');
  await old.setUserSetting('u-neon', 'providerKeys', { openrouter: [{ cipher: encryptSecret('sk-or-v1-from-neon', ['provider-key', 'u-neon', 'openrouter']), hint: '…eon' }] });
  // And one from before 1.26.0, unbound (v1): it must arrive sealed in v2, or ENCRYPTION_REFUSE_V1 refuses it later.
  const nodeCrypto = await import('node:crypto');
  const v1Key = nodeCrypto.createHash('sha256').update(`ai-remote:keys:${process.env.ENCRYPTION_KEY}`).digest();
  const v1Iv = nodeCrypto.randomBytes(12);
  const v1C = nodeCrypto.createCipheriv('aes-256-gcm', v1Key, v1Iv);
  const v1Body = Buffer.concat([v1C.update('ntn_from_before', 'utf8'), v1C.final()]);
  await old.saveConnector('u-neon', 'notion', `v1.${v1Iv.toString('base64url')}.${v1C.getAuthTag().toString('base64url')}.${v1Body.toString('base64url')}`, 'n');
  await now.createUser({ id: 'u-supabase', email: 'owner@example.com', name: 'Owner', passwordHash: 'y', role: 'admin', username: 'owner.one' });
  await now.createChat('u-supabase', { id: 'c-since', title: 'Made since', model: 'auto' });
  await now.setUserSetting('u-supabase', 'prefs', { language: 'vi', defaultModel: 'new-model' });

  // --check first, as the owner would the morning Neon's quota resets: read both, write nothing.
  const { checkCopy, whyUnreachable } = await import('../scripts/copy-database.js');
  const looked = await checkCopy(driverOf(source), driverOf(target));
  check('--check says what the old database holds and which accounts merge', looked.accounts === 1 && looked.merging === 1 && looked.tables.chats === 1 && looked.tables.messages === 1, JSON.stringify({ ...looked, tables: undefined }));
  check('  naming each email both databases have', JSON.stringify(looked.collisions) === '["owner@example.com"]', JSON.stringify(looked.collisions));
  check('  and writes nothing', (await now.getChat('u-supabase', 'c-from-neon')) == null);
  check("  a Neon project out of compute is said as that, with what to do", /quota resets/.test(whyUnreachable(new Error('HTTP status 402: Your project has exceeded the compute time quota'))) && whyUnreachable(new Error('ECONNREFUSED')) === 'ECONNREFUSED');

  /*
   * SEC-057: sign-up does not prove an email, so whoever registered the
   * owner's address on the new database first would have received every old
   * conversation, note, key and Google grant. No account merges unless the
   * owner names it.
   */
  const refused = await copyDatabase(driverOf(source), driverOf(target), { say: () => {} }).then(() => '', (e) => e.message);
  check('an email on both sides that the owner did not name stops the copy (SEC-057)', /owner@example\.com/.test(refused) && /--merge/.test(refused), refused);
  check('  before a single row is copied', (await now.getChat('u-supabase', 'c-from-neon')) == null && (await now.getUserSetting('u-supabase', 'memory_note')) == null);
  const elsewhere = await copyDatabase(driverOf(source), driverOf(target), { say: () => {}, merge: ['someone.else@example.com'] }).then(() => '', (e) => e.message);
  check('  naming a different email does not let it through', /owner@example\.com/.test(elsewhere));

  const said = [];
  await copyDatabase(driverOf(source), driverOf(target), { say: (line) => said.push(line), merge: [' Owner@Example.com '] });
  const users = (await target.query("SELECT id, username FROM users WHERE email = 'owner@example.com'")).rows;
  check('one account, the one already there', users.length === 1 && users[0].id === 'u-supabase' && users[0].username === 'owner.one', JSON.stringify(users));
  const before = await now.getChat('u-supabase', 'c-from-neon');
  const messages = await now.listMessages('u-supabase', 'c-from-neon');
  check('  the old conversations are in it', before?.title === 'Before the move' && messages[0]?.text === 'Ghi chú cũ', JSON.stringify(before));
  check('  beside what was made since', (await now.getChat('u-supabase', 'c-since'))?.title === 'Made since');
  check('  a setting chosen since wins over the old one', (await now.getUserSetting('u-supabase', 'prefs'))?.defaultModel === 'new-model');
  check('  and one only the old account had comes across', (await now.getUserSetting('u-supabase', 'memory_note'))?.text === 'kept from before');
  check('it says which account it merged', said.some((l) => /owner@example\.com/.test(l) && /merged/i.test(l)), said.join(' | '));
  check('  and counts only what went in — the setting the target kept is not counted', said.some((l) => /user_settings: 2$/.test(l)), said.filter((l) => /user_settings/.test(l)).join(''));
  const token = (await target.query("SELECT token FROM connectors WHERE user_id = 'u-supabase' AND service = 'github'")).rows[0]?.token;
  const keys = (await now.getUserSetting('u-supabase', 'providerKeys'))?.openrouter;
  check("a merged account's stored credentials open under the account they joined", decryptSecret(token, ['connector', 'u-supabase', 'github']) === 'ghp_from_neon' && decryptSecret(keys?.[0]?.cipher, ['provider-key', 'u-supabase', 'openrouter']) === 'sk-or-v1-from-neon', JSON.stringify({ token: !!token, keys: keys?.length }));
  check('  and no longer under the old id', decryptSecret(token, ['connector', 'u-neon', 'github']) === '');
  check('  said, with nothing left that would not open', said.some((l) => /3 stored credential\(s\) sealed again as they were copied/.test(l)) && !said.some((l) => /could not be opened|copied as they were \(/.test(l)), said.filter((l) => /credential/.test(l)).join(' | '));
  const notion = (await target.query("SELECT token FROM connectors WHERE user_id = 'u-supabase' AND service = 'notion'")).rows[0]?.token;
  check('a credential from before 1.26.0 arrives sealed in v2, bound to the account it joined', String(notion).startsWith('v2.') && decryptSecret(notion, ['connector', 'u-supabase', 'notion']) === 'ntn_from_before', String(notion).slice(0, 3));

  // Security review, 2026-11-12: without the key that sealed them, a merge's credentials would
  // be carried across unopenable — and a second run skips rows already there. So it stops first.
  const source2 = new PGlite();
  const target2 = new PGlite();
  const old2 = createPgStore(driverOf(source2));
  const now2 = createPgStore(driverOf(target2));
  await old2.init();
  await now2.init();
  await old2.createUser({ id: 'u-old-2', email: 'two@example.com', name: 'Two', passwordHash: 'x', role: 'user' });
  await old2.createChat('u-old-2', { id: 'c-old-2', title: 'Kept back', model: 'auto' });
  const keyHere = process.env.ENCRYPTION_KEY;
  process.env.ENCRYPTION_KEY = 'the-deployments-own-key-not-in-this-environment';
  await old2.saveConnector('u-old-2', 'github', encryptSecret('ghp_unreachable', ['connector', 'u-old-2', 'github']), 'o');
  process.env.ENCRYPTION_KEY = keyHere;
  await now2.createUser({ id: 'u-new-2', email: 'two@example.com', name: 'Two', passwordHash: 'y', role: 'user' });
  const stopped = await copyDatabase(driverOf(source2), driverOf(target2), { say: () => {}, merge: ['two@example.com'] }).then(() => '', (e) => e.message);
  check('a merge whose credentials cannot be opened here stops before the first row, saying which key it needs', /cannot be opened here/.test(stopped) && /ENCRYPTION_KEY/.test(stopped) && /Nothing was copied/.test(stopped), stopped);
  check('  and indeed nothing was copied', (await now2.getChat('u-new-2', 'c-old-2')) == null);
  await source2.close();
  await target2.close();
  await source.close();
  await target.close();
}

/**
 * A row whose file is kept in object storage carries only its key (schema 54), and db:copy copies
 * the key with the row: the new deployment can read the file only from the same bucket.
 */
section('db:copy carries files kept in object storage only to a deployment that shares the bucket');
{
  const { copyDatabase } = await import('../scripts/copy-database.js');
  const { PGlite } = await import('@electric-sql/pglite');
  const { createPgStore } = await import('../server/store/pg.js');
  const driverOf = (db) => ({ query: async (text, params = []) => (await db.query(text, params)).rows });
  const KEY = 'u/u-files/a-kept/00000000-0000-4000-8000-000000000000';
  const source = new PGlite();
  const old = createPgStore(driverOf(source));
  await old.init();
  await old.createUser({ id: 'u-files', email: 'files@example.com', passwordHash: 'x', role: 'user' });
  await old.createAttachment('u-files', { id: 'a-kept', name: 'kept.txt', mime: 'text/plain', kind: 'text', bytes: 4, data: 'a2VwdA==' });
  // As the move leaves it: a key and the ETag reads are pinned to, and no bytes in the row.
  await source.query(`UPDATE attachments SET blob_key = $1, blob_etag = 'e1', data = NULL WHERE id = 'a-kept'`, [KEY]);
  const copyInto = async (from, options) => {
    const target = new PGlite();
    const said = [];
    const refused = await copyDatabase(driverOf(from), driverOf(target), { say: (line) => said.push(line), ...options }).then(() => '', (e) => e.message);
    const users = (await target.query('SELECT COUNT(*)::int AS n FROM users')).rows[0].n;
    const row = (await target.query('SELECT blob_key, data FROM attachments WHERE id = $1', ['a-kept'])).rows[0];
    await target.close();
    return { refused, users, row, said };
  };
  const other = await copyInto(source, { fromBucket: 'ephapse-files', toBucket: 'another-bucket' });
  check('a target set to another bucket is refused, saying both deployments must share it', /ephapse-files/.test(other.refused) && /another-bucket/.test(other.refused) && /must share/.test(other.refused), other.refused);
  check('  before a single row is copied', other.users === 0, String(other.users));
  const unsaid = await copyInto(source, { toBucket: 'another-bucket' });
  check('  and so is one when the old deployment\'s bucket is not said, asking for it', /--from-bucket/.test(unsaid.refused) && /must share/.test(unsaid.refused) && unsaid.users === 0, unsaid.refused);
  const shared = await copyInto(source, { fromBucket: 'ephapse-files', toBucket: 'ephapse-files' });
  check('the same bucket on both: copied, the key with the row', shared.refused === '' && shared.row?.blob_key === KEY && shared.row?.data === null, shared.refused || JSON.stringify(shared.row));
  const unset = await copyInto(source, { fromBucket: 'ephapse-files', toBucket: '' });
  check('with no bucket set here, it copies and says the new deployment needs the same bucket', unset.refused === '' && unset.row?.blob_key === KEY && unset.said.some((l) => /same bucket/.test(l)), unset.said.join(' | '));

  const plain = new PGlite();
  const local = createPgStore(driverOf(plain));
  await local.init();
  await local.createUser({ id: 'u-files', email: 'files@example.com', passwordHash: 'x', role: 'user' });
  await local.createAttachment('u-files', { id: 'a-kept', name: 'kept.txt', mime: 'text/plain', kind: 'text', bytes: 4, data: 'a2VwdA==' });
  const inRows = await copyInto(plain, { toBucket: 'another-bucket' });
  check('files whose bytes are in their rows go anywhere', inRows.refused === '' && inRows.row?.data === 'a2VwdA==' && !inRows.said.some((l) => /bucket/.test(l)), inRows.refused || inRows.said.join(' | '));
  // Task 3 review, concern 3: with rows that hold storage keys copied, the two deployments share the
  // objects, and each one's clean-up would delete what the other still holds. One line says so.
  const retire = (said) => said.filter((l) => /Retire the old deployment, or unset its R2 settings, before deleting files on either side/.test(l));
  check(
    'rows with storage keys copied: one warning line, to retire the old deployment or unset its R2 settings before deleting files on either side',
    retire(shared.said).length === 1 && retire(unset.said).length === 1 && retire(shared.said)[0].split('\n').length === 1,
    `${retire(shared.said).length} ${retire(unset.said).length} | ${shared.said.join(' | ').slice(-300)}`,
  );
  check('  and none where the copy was refused, or no row held a key', retire(other.said).length === 0 && retire(unsaid.said).length === 0 && retire(inRows.said).length === 0);
  await plain.close();
  await source.close();
}

section('service keys (schema 52)');
{
  const { PGlite } = await import('@electric-sql/pglite');
  const { createPgStore } = await import('../server/store/pg.js');
  const db = new PGlite();
  const store = createPgStore({ query: async (text, params = []) => (await db.query(text, params)).rows });
  await store.init();
  await store.createUser({ id: 'u-keys', email: 'keys@example.com', name: 'Keys', passwordHash: 'x', role: 'admin' });
  const key = (id, over = {}) => ({ id, service: 'tavily', sealed: `v2.sealed-${id}`, fingerprint: `fp-${id}`, hint: '1234', label: null, ceiling: null, addedBy: 'u-keys', ...over });
  const first = await store.addServiceKey(key('k1', { label: 'spare', ceiling: 500 }));
  await store.addServiceKey(key('k2'));
  await store.addServiceKey(key('k3', { service: 'brave' }));
  const listed = await store.listServiceKeys('tavily');
  check('two keys for a service come back in the order they were added', listed.map((k) => k.id).join() === 'k1,k2', listed.map((k) => k.id).join());
  check('  with their label, ceiling and a healthy state', first.label === 'spare' && Number(listed[0].ceiling) === 500 && listed[0].state === 'ok' && listed[0].live === null, JSON.stringify(listed[0]));
  check('  holding the sealed value and the hint, no plaintext', listed[0].sealed === 'v2.sealed-k1' && listed[0].hint === '1234' && !('key' in listed[0]));
  check('another service is listed apart, and all together without a name', (await store.listServiceKeys('brave')).length === 1 && (await store.listServiceKeys()).length === 3);
  const dup = await store.addServiceKey(key('k9', { fingerprint: 'fp-k1' })).catch((err) => err);
  check('the same key added to the service twice is refused', dup?.code === 'duplicate' && /already in this service/.test(dup.message), String(dup?.message));
  check('  but the same fingerprint under another service is not', !!(await store.addServiceKey(key('k8', { service: 'exa', fingerprint: 'fp-k1' }))));
  check('  and the refused one was not stored', (await store.listServiceKeys('tavily')).length === 2);
  const retry = new Date(Date.now() + 60_000);
  await store.setServiceKeyState('k1', { state: 'cooling', retryAt: retry, lastError: '429' });
  let row = (await store.listServiceKeys('tavily'))[0];
  check('a state change round-trips, with when to try again and why', row.state === 'cooling' && row.last_error === '429' && new Date(row.retry_at).getTime() === retry.getTime() && row.state_at, JSON.stringify(row));
  await store.setServiceKeyState('k1', { state: 'ok' });
  row = (await store.listServiceKeys('tavily'))[0];
  check('  and back to ok clears them', row.state === 'ok' && row.retry_at === null && row.last_error === null, JSON.stringify(row));
  await store.setServiceKeyLive('k1', { left: 812, at: 1 });
  row = (await store.listServiceKeys('tavily'))[0];
  check('live usage round-trips as JSON', row.live?.left === 812, JSON.stringify(row.live));
  await store.deleteUser('u-keys');
  row = (await store.listServiceKeys('tavily'))[0];
  check('deleting the person who added a key leaves the key, added_by empty', row?.id === 'k1' && row.added_by === null, JSON.stringify(row));
  check('deleting a key says so, once', (await store.deleteServiceKey('k1')) === true && (await store.deleteServiceKey('k1')) === false);
  await db.close();
}

section('the accounts list is paged in SQL, busiest this month first');
{
  const { PGlite } = await import('@electric-sql/pglite');
  const { createPgStore } = await import('../server/store/pg.js');
  const db = new PGlite();
  const store = createPgStore({ query: async (text, params = []) => (await db.query(text, params)).rows });
  await store.init();
  for (let i = 0; i < 22; i += 1) {
    const id = `p${String(i).padStart(2, '0')}`;
    await store.createUser({ id, email: `${id}@example.com`, name: `Person ${id}`, passwordHash: 'x', role: i === 5 ? 'admin' : 'user' });
    await store.recordUsage(id, { id: `ev-${id}`, model: 'm', inputTokens: (i + 1) * 100, outputTokens: 0 });
  }
  // Three with nothing this month tie, so the name settles it (the email when there is none).
  await store.createUser({ id: 'z1', email: 'zed@example.com', name: 'Zed', passwordHash: 'x', role: 'user' });
  await store.createUser({ id: 'z2', email: 'amy@example.com', name: 'Amy', passwordHash: 'x', role: 'user' });
  await store.createUser({ id: 'z3', email: 'bob@example.com', name: null, passwordHash: 'x', role: 'user' });
  const one = await store.listUsersPage({ page: 1, size: 10 });
  check('page 1 is the ten highest, in order', one.users.map((u) => u.id).join() === 'p21,p20,p19,p18,p17,p16,p15,p14,p13,p12', one.users.map((u) => u.id).join());
  check('  with the total of everyone', one.total === 25, String(one.total));
  check('  and the row shape listUsers has', ['tokens_this_month', 'chat_count', 'has_worker', 'is_owner', 'role', 'admin_permissions'].every((k) => k in one.users[0]) && Number(one.users[0].tokens_this_month) === 2200, JSON.stringify(one.users[0]));
  const three = await store.listUsersPage({ page: 3, size: 10 });
  check('page 3 is the last five: lowest earners, then the zeros by name', three.users.map((u) => u.id).join() === 'p01,p00,z2,z3,z1', three.users.map((u) => u.id).join());
  check('  and the total does not shrink on the last page', three.total === 25);
  const beyond = await store.listUsersPage({ page: 9, size: 10 });
  check('a page past the end is empty, the total still known', beyond.users.length === 0 && beyond.total === 25, String(beyond.total));
  const admins = await store.listAdmins();
  check('administrators are listed whole', admins.length === 1 && admins[0].id === 'p05', admins.map((u) => u.id).join());
  check('listUsers is as it was: everyone', (await store.listUsers()).length === 25);
  // The add-an-administrator search: a few columns, ordinary and not suspended, wildcards taken literally.
  await store.createUser({ id: 'w1', email: '100%_sure@example.com', name: 'Wild 100%', passwordHash: 'x', role: 'user' });
  await store.createUser({ id: 'w2', email: '1000sure@example.com', name: 'Wild 1000', passwordHash: 'x', role: 'user' });
  await store.createUser({ id: 'w3', email: 'gone@example.com', name: 'Wild Gone', passwordHash: 'x', role: 'user' });
  await db.query("UPDATE users SET suspended_at = NOW() WHERE id = 'w3'");
  const byName = await store.findUsers({ q: 'AMY', limit: 20 });
  check('findUsers matches name or email without regard to case', byName.length === 1 && byName[0].id === 'z2', byName.map((u) => u.id).join());
  check('  and returns only what the picker needs', Object.keys(byName[0]).sort().join() === 'email,id,name,role,suspended_at,username', Object.keys(byName[0]).sort().join());
  const literal = await store.findUsers({ q: '100%', limit: 20 });
  check('a percent sign in the search is a percent sign', literal.map((u) => u.id).join() === 'w1', literal.map((u) => u.id).join());
  const under = await store.findUsers({ q: '_sure', limit: 20 });
  check('  and so is an underscore', under.map((u) => u.id).join() === 'w1', under.map((u) => u.id).join());
  check('  and a backslash', (await store.findUsers({ q: '\\', limit: 20 })).length === 0);
  check('administrators and suspended accounts are left out', !(await store.findUsers({ q: 'person p05', limit: 20 })).length && !(await store.findUsers({ q: 'wild gone', limit: 20 })).length);
  const capped = await store.findUsers({ q: 'person', limit: 5 });
  check('the limit holds, in name order', capped.length === 5 && capped.map((u) => u.id).join() === 'p00,p01,p02,p03,p04', capped.map((u) => u.id).join());
  await db.close();
}

console.log(failures === 0 ? '\n\x1b[32mAll database checks passed.\x1b[0m\n' : `\n\x1b[31m${failures} check(s) failed.\x1b[0m\n`);
process.exit(failures === 0 ? 0 : 1);

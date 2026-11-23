// The blob store (plan 2026-11-20-r2-file-storage, Task 1): server/blobs/, which alone knows where a
// file's bytes live, run against the stand-in object store in test/helpers/fakeR2.mjs. Also the live
// check, scripts/r2-check.mjs, run the dry way, against the stand-in.
//
//   node test/blobs.test.mjs

import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SETTINGS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'];
for (const name of [...SETTINGS, 'R2_SIGN_LENGTH', 'LOG_FORMAT', 'VERCEL']) delete process.env[name];

let failures = 0;
const section = (name) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) failures += 1;
};

const blobs = await import('../server/blobs/index.js');
const { startFakeR2 } = await import('./helpers/fakeR2.mjs');
const { AwsClient } = await import('aws4fetch');

const WORDING = 'File storage cannot be reached right now. Try again in a moment.';
const VENDOR = /\bR2\b|cloudflare|bucket/i;
const SECRET = 'test-secret-never-printed-7f3a';
const ENV = { R2_ACCOUNT_ID: 'testaccount', R2_ACCESS_KEY_ID: 'test-access-key', R2_SECRET_ACCESS_KEY: SECRET, R2_BUCKET: 'test-bucket' };
const md5 = (bytes) => crypto.createHash('md5').update(bytes).digest('hex');
const setEnv = (values) => {
  for (const name of SETTINGS) delete process.env[name];
  Object.assign(process.env, values);
};
const caught = async (promise) => {
  try {
    await promise;
    return null;
  } catch (err) {
    return err;
  }
};
// What the log said while `fn` ran: trace.js writes a warning through console.warn.
async function logged(fn) {
  const lines = [];
  const real = console.warn;
  console.warn = (...args) => lines.push(args.map(String).join(' '));
  try {
    await fn();
  } finally {
    console.warn = real;
  }
  return lines;
}

const APP = 'https://app.test';
const SITE = 'https://www.ephapse.net';
const fake = await startFakeR2({
  bucket: ENV.R2_BUCKET,
  accessKeyId: ENV.R2_ACCESS_KEY_ID,
  secretAccessKey: SECRET,
  cors: [{ AllowedOrigins: [APP, SITE], AllowedMethods: ['GET', 'PUT', 'HEAD'], AllowedHeaders: ['content-type', 'content-disposition'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 3600 }],
});
// Every request the stand-in has seen, so a check can show that nothing was sent.
const traffic = () => ({ puts: fake.puts, gets: fake.gets, heads: fake.heads, deletes: fake.deletes });
const quiet = (before) => JSON.stringify(traffic()) === JSON.stringify(before);

try {
  section('which backend, from the four settings');
  {
    blobs.__testing.reset();
    setEnv({});
    check('none set: the database', blobs.blobBackend() === 'db');
    check('  and no object store to allow in the page policy', blobs.objectStoreOrigin() === null);

    setEnv(ENV);
    check('all four set: object storage', blobs.blobBackend() === 'r2');
    check('  at the account\'s own address', blobs.objectStoreOrigin() === 'https://testaccount.r2.cloudflarestorage.com', String(blobs.objectStoreOrigin()));

    setEnv(ENV);
    delete process.env.R2_BUCKET;
    const lines = await logged(() => {
      check('three set: the database', blobs.blobBackend() === 'db');
      blobs.blobBackend();
      blobs.objectStoreOrigin();
    });
    check('  with one warning, however often it is asked', lines.length === 1, `${lines.length}`);
    check('  that names the missing setting', /R2_BUCKET/.test(lines[0] || ''), lines[0]);
    check('  and carries no value', !Object.values(ENV).some((value) => (lines[0] || '').includes(value)), lines[0]);

    setEnv({ ...ENV, R2_SECRET_ACCESS_KEY: '   ' });
    const blank = await logged(() => check('a setting of spaces counts as missing', blobs.blobBackend() === 'db'));
    check('  and the warning names it', /R2_SECRET_ACCESS_KEY/.test(blank[0] || ''), blank[0]);

    setEnv({ ...ENV, R2_ACCOUNT_ID: 'evil.example/x' });
    const odd = await logged(() => check('an account id that is not one label of a host name: the database', blobs.blobBackend() === 'db'));
    check('  said by name, without the value', /R2_ACCOUNT_ID/.test(odd[0] || '') && !(odd[0] || '').includes('evil.example'), odd[0]);
  }

  section('with the database backend, the store keeps the bytes and nothing here is called');
  {
    blobs.__testing.reset();
    setEnv({});
    const put = await caught(blobs.putBlob('f/a/b', Buffer.from('x'), blobs.storedTypeOf('text/plain')));
    check('putBlob refuses', put instanceof Error && !(put instanceof blobs.BlobUnavailable), String(put?.message));
    check('getBlob, headBlob and removeBlobs refuse too', (await caught(blobs.getBlob('f/a/b'))) instanceof Error && (await caught(blobs.headBlob('f/a/b'))) instanceof Error && (await caught(blobs.removeBlobs(['f/a/b']))) instanceof Error);
    const signPut = await caught(blobs.signPut('f/a/b', { type: 'image/png', disposition: 'inline', bytes: 1 }));
    const signGet = await caught(blobs.signGet('f/a/b', { download: true, name: 'a.png' }));
    check('signPut says signed links need object storage', signPut?.message === 'Signed links need object storage.', String(signPut?.message));
    check('signGet says the same', signGet?.message === 'Signed links need object storage.', String(signGet?.message));
  }

  setEnv(ENV);
  blobs.__testing.reset();
  blobs.__testing.useEndpoint(fake.url);

  section('a round trip through the stand-in');
  {
    check('the page policy would allow the stand-in', blobs.objectStoreOrigin() === fake.url, String(blobs.objectStoreOrigin()));
    const bytes = crypto.randomBytes(3000);
    const key = blobs.newBlobKey('att-round-trip');
    const { etag } = await blobs.putBlob(key, bytes, { ...blobs.storedTypeOf('image/png'), name: 'Ảnh chụp.png' });
    check('putBlob answers the MD5 of the bytes as the ETag', etag === md5(bytes), etag);
    const stored = fake.objects.get(key);
    check('  stored with its own type, inline, under its RFC 6266 name', stored?.type === 'image/png' && /^inline; filename="[^"]+"; filename\*=UTF-8''%E1%BA%A2nh%20ch%E1%BB%A5p\.png$/.test(stored?.disposition || ''), `${stored?.type} ${stored?.disposition}`);
    const head = await blobs.headBlob(key);
    check('headBlob: the size, type and ETag', head?.bytes === bytes.length && head?.type === 'image/png' && head?.etag === md5(bytes), JSON.stringify(head));
    const back = await blobs.getBlob(key, { maxBytes: bytes.length });
    check('getBlob: the same bytes', Buffer.isBuffer(back) && back.equals(bytes));
    const gone = await blobs.removeBlobs([key]);
    check('removeBlobs removes it', gone.removed.length === 1 && gone.removed[0] === key && gone.failed.length === 0 && !fake.objects.has(key), JSON.stringify(gone));
    check('  and headBlob then finds nothing', (await blobs.headBlob(key)) === null);
    const again = await blobs.removeBlobs([blobs.newBlobKey('never-written'), key]);
    check('a key that is not there counts as removed', again.removed.length === 2 && again.failed.length === 0, JSON.stringify(again));
    const idle = traffic();
    const nothing = await blobs.removeBlobs([]);
    check('removing nothing asks nothing', JSON.stringify(nothing) === JSON.stringify({ removed: [], failed: [] }) && quiet(idle), JSON.stringify(traffic()));

    const html = blobs.newBlobKey('att-html');
    await blobs.putBlob(html, Buffer.from('<script>alert(1)</script>'), { type: 'text/html', disposition: 'inline', name: 'page.html' });
    const page = fake.objects.get(html);
    check('a type a browser would run is never stored as itself, whatever the caller passed', page?.type === 'application/octet-stream' && /^attachment;/.test(page?.disposition || ''), `${page?.type} ${page?.disposition}`);
    await blobs.removeBlobs([html]);

    const beforeBytes = traffic();
    const notBytes = await caught(blobs.putBlob(blobs.newBlobKey('x'), /** @type {any} */ ('text'), blobs.storedTypeOf('text/plain')));
    check('bytes that are not a Buffer are refused before anything is sent', notBytes instanceof TypeError && quiet(beforeBytes), `${notBytes?.message} ${JSON.stringify(traffic())}`);
    const beforePath = traffic();
    const badKey = await caught(blobs.getBlob('u/../other/x'));
    check('a key with a `..` segment never becomes a path', badKey instanceof Error && !(badKey instanceof blobs.BlobUnavailable) && quiet(beforePath), `${badKey?.message} ${JSON.stringify(traffic())}`);
    // M6: only the app's own key shapes, so no caller can sign or read another account's prefix.
    const beforeShapes = traffic();
    const victim = await caught(blobs.signGet('u/victim'));
    const elsewhere = await caught(blobs.signGet('anything/else'));
    const shortWrite = await caught(blobs.getBlob('f/att-1/not-a-uuid'));
    // The shape keys had before the final review (M-3), with an account in it, is no longer the app's.
    const oldShape = await caught(blobs.getBlob(`u/u-1/att-1/${crypto.randomUUID()}`, { maxBytes: 1 }));
    check('signGet of `u/victim` is refused', victim?.message === 'That is not a usable file storage key.', String(victim?.message));
    check('signGet of `anything/else` is refused', elsewhere?.message === 'That is not a usable file storage key.', String(elsewhere?.message));
    check('a file key whose write id is not a UUID is refused', shortWrite?.message === 'That is not a usable file storage key.', String(shortWrite?.message));
    check('a key with an account in it (`u/<account>/<file>/<uuid>`) is refused', oldShape?.message === 'That is not a usable file storage key.' && quiet(beforeShapes), String(oldShape?.message));
    check('a preview key (`-thumb`) and a live-check key are usable', (await blobs.headBlob(`${blobs.newBlobKey('att-1')}-thumb`)) === null && (await blobs.headBlob(`r2-check/${crypto.randomUUID()}`)) === null);
  }

  section('reads, bounded and pinned to the bytes that were checked');
  {
    const key = blobs.newBlobKey('att-bounded');
    const first = crypto.randomBytes(4000);
    const { etag } = await blobs.putBlob(key, first, blobs.storedTypeOf('application/pdf'));
    check('within maxBytes and pinned to its ETag: the bytes', (await blobs.getBlob(key, { maxBytes: 4000, etag })).equals(first));
    check('  an ETag given in quotes is the same pin', (await blobs.getBlob(key, { maxBytes: 4000, etag: `"${etag}"` })).equals(first));
    const over = await caught(blobs.getBlob(key, { maxBytes: 3999 }));
    check('one byte over maxBytes: BlobTooLarge (413, file_too_large)', over instanceof blobs.BlobTooLarge && over.status === 413 && over.code === 'file_too_large', `${over?.name} ${over?.status} ${over?.code}`);
    check('  said plainly, naming no service', over?.message === 'This file is too large to read.' && !VENDOR.test(String(over?.message)));

    // Big enough that no socket buffer holds it all, so a body that was streamed would show.
    const big = blobs.newBlobKey('att-big');
    const huge = crypto.randomBytes(24 * 1024 * 1024);
    await blobs.putBlob(big, huge, blobs.storedTypeOf('application/pdf'));
    const sentBefore = fake.sentBytes;
    const cutBefore = fake.cutOff;
    const getsBefore = fake.gets;
    const tooBig = await caught(blobs.getBlob(big, { maxBytes: 1024 }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const sent = fake.sentBytes - sentBefore;
    check('24 MiB against a 1 KiB limit: BlobTooLarge', tooBig instanceof blobs.BlobTooLarge, String(tooBig?.name));
    check('  from one GET, cut off before its body ended', fake.gets - getsBefore === 1 && fake.cutOff - cutBefore === 1, `gets +${fake.gets - getsBefore}, cut off +${fake.cutOff - cutBefore}`);
    check('  with most of the body never sent', sent < huge.length / 4, `${sent} of ${huge.length} bytes sent`);
    await blobs.removeBlobs([big]);

    const second = crypto.randomBytes(4000);
    fake.objects.set(key, { body: second, type: 'application/pdf', disposition: 'inline', etag: md5(second) });
    const swapped = await caught(blobs.getBlob(key, { maxBytes: 4000, etag }));
    check('bytes swapped under the key, read with the old ETag: BlobChanged (409, file_changed)', swapped instanceof blobs.BlobChanged && swapped.status === 409 && swapped.code === 'file_changed', `${swapped?.name} ${swapped?.status} ${swapped?.code}`);
    check('  said plainly, naming no service', swapped?.message === 'This file changed after it was checked, so it was not read.' && !VENDOR.test(String(swapped?.message)));
    check('  and with the new ETag: the new bytes', (await blobs.getBlob(key, { maxBytes: 4000, etag: md5(second) })).equals(second));
    check('a limit that is not a whole number is refused', (await caught(blobs.getBlob(key, { maxBytes: 1.5 }))) instanceof TypeError);
    check('an ETag that could carry a header is refused', (await caught(blobs.getBlob(key, { maxBytes: 4000, etag: 'abc\r\nX-Evil: 1' })))?.message === 'That is not a usable ETag for a stored file.');

    // The stand-in's hooks for the mover (Task 3).
    const seen = [];
    fake.onPut(({ key: written, etag: sum }) => seen.push([written, sum]));
    const hooked = blobs.newBlobKey('att-hooked');
    const answer = await blobs.putBlob(hooked, Buffer.from('hook'), blobs.storedTypeOf('text/plain'));
    fake.onPut();
    check('onPut sees the key and ETag before the PUT is answered', seen.length === 1 && seen[0][0] === hooked && seen[0][1] === answer.etag, JSON.stringify(seen));
    fake.corruptEtag(hooked);
    const corrupted = await blobs.headBlob(hooked);
    check('corruptEtag makes the stored ETag disagree with the bytes', corrupted?.etag !== md5(Buffer.from('hook')) && corrupted?.bytes === 4, JSON.stringify(corrupted));
    await blobs.removeBlobs([key, hooked]);
  }

  // Task 1 review, m1 and m3: a read with no limit is a call site that forgot, and the limit holds
  // however the body comes, counted while it is read when its Content-Length says nothing true.
  section('every read has a limit, and it holds however the body comes');
  {
    const key = blobs.newBlobKey('att-limit');
    const body = crypto.randomBytes(200 * 1024);
    const { etag } = await blobs.putBlob(key, body, blobs.storedTypeOf('application/pdf'));
    const idle = traffic();
    const unbounded = await caught(blobs.getBlob(key));
    check(
      'a read with no maxBytes is refused with a plain Error, before anything is sent',
      unbounded?.constructor === Error && unbounded.message === 'A read from file storage needs a size limit.' && quiet(idle),
      `${unbounded?.name}: ${unbounded?.message} ${JSON.stringify(traffic())}`,
    );
    check('  and so is one with maxBytes: null', (await caught(blobs.getBlob(key, { maxBytes: null, etag })))?.message === 'A read from file storage needs a size limit.' && quiet(idle));

    // m2: an ETag that unquotes to nothing would have read the object unpinned.
    const quoted = await caught(blobs.getBlob(key, { maxBytes: body.length, etag: '""' }));
    check('an ETag given as `""`, empty once unquoted, is refused rather than read unpinned', quoted?.message === 'That is not a usable ETag for a stored file.' && quiet(idle), `${quoted?.message} ${JSON.stringify(traffic())}`);
    check('  and so is an empty one', (await caught(blobs.getBlob(key, { maxBytes: body.length, etag: '' })))?.message === 'That is not a usable ETag for a stored file.' && quiet(idle));

    fake.useBodyMode('chunked');
    const streamed = await fetch(await blobs.signGet(key, {}));
    const length = streamed.headers.get('content-length');
    await streamed.body?.cancel();
    check('the stand-in can send a body with no Content-Length', streamed.status === 200 && length === null, `${streamed.status} content-length ${length}`);
    const chunked = await caught(blobs.getBlob(key, { maxBytes: body.length - 1, etag }));
    check('  one byte over the limit, counted while it is read: BlobTooLarge', chunked instanceof blobs.BlobTooLarge, String(chunked?.name));
    check('  and at the limit, the bytes', (await blobs.getBlob(key, { maxBytes: body.length, etag })).equals(body));

    const zeros = blobs.newBlobKey('att-gzip');
    const plain = Buffer.alloc(200 * 1024);
    const zeroTag = (await blobs.putBlob(zeros, plain, blobs.storedTypeOf('application/pdf'))).etag;
    fake.useBodyMode('gzip');
    const packed = await fetch(await blobs.signGet(zeros, {}));
    const said = Number(packed.headers.get('content-length'));
    await packed.body?.cancel();
    check('the stand-in can send a compressed body whose Content-Length is the compressed size', packed.headers.get('content-encoding') === 'gzip' && said > 0 && said < 10_000, `${packed.headers.get('content-encoding')} ${said}`);
    const gzipped = await caught(blobs.getBlob(zeros, { maxBytes: 100 * 1024, etag: zeroTag }));
    check('  which says it is under the limit and comes out over it: BlobTooLarge', gzipped instanceof blobs.BlobTooLarge, String(gzipped?.name));
    check('  and within the limit, the bytes as they were', (await blobs.getBlob(zeros, { maxBytes: plain.length, etag: zeroTag })).equals(plain));
    fake.useBodyMode();
    await blobs.removeBlobs([key, zeros]);
  }

  // Task 1 review, m2: the ETag a write answers is what every later read is pinned to, so a write
  // with none is a write that failed.
  section('a write counts only with the ETag the store answered');
  {
    const key = blobs.newBlobKey('abcdef99-no-etag');
    fake.omitEtagNext();
    let none;
    const lines = await logged(async () => {
      none = await caught(blobs.putBlob(key, Buffer.from('x'), blobs.storedTypeOf('text/plain')));
    });
    const line = lines.join(' | ');
    check('a PUT answered with no ETag: BlobUnavailable, the same sentence', none instanceof blobs.BlobUnavailable && none.message === WORDING, `${none?.name}: ${none?.message}`);
    check('  logged as such, with the file id\'s first 8 characters', /PUT/.test(line) && /ETag/.test(line) && /abcdef99/.test(line), line);
    fake.onPut(({ key: written }) => {
      fake.objects.get(written).etag = '';
    });
    const empty = await caught(blobs.putBlob(key, Buffer.from('x'), blobs.storedTypeOf('text/plain')));
    fake.onPut();
    check('a PUT answered with ETag `""`: BlobUnavailable too', empty instanceof blobs.BlobUnavailable, String(empty?.name));
    await blobs.removeBlobs([key]);
  }

  section('failures, said in words a person can act on');
  {
    const key = blobs.newBlobKey('abcdef1234567890');
    const missing = await caught(blobs.getBlob(key, { maxBytes: 1024 }));
    check('getBlob of a key that is not there: BlobMissing', missing instanceof blobs.BlobMissing && missing.status === 404, String(missing?.message));

    await blobs.putBlob(key, Buffer.from('hello'), blobs.storedTypeOf('text/plain'));
    fake.failNext('GET', 503);
    let outage;
    const lines = await logged(async () => {
      outage = await caught(blobs.getBlob(key, { maxBytes: 1024 }));
    });
    check('an outage (503): BlobUnavailable', outage instanceof blobs.BlobUnavailable && outage.status === 503, String(outage?.message));
    check('  with the sentence a person reads', outage?.message === WORDING, String(outage?.message));
    check('  which names no service', !VENDOR.test(String(outage?.message)));
    const line = lines.join('\n');
    check('  logged with the operation, the status and the file id\'s first 8 characters', /GET/.test(line) && /503/.test(line) && /abcdef12/.test(line) && !/abcdef123/.test(line), line);
    check('  and never the rest of the key', !line.includes(key.split('/')[2]), line);

    fake.failNext('HEAD', 500);
    check('headBlob in an outage: BlobUnavailable', (await caught(blobs.headBlob(key))) instanceof blobs.BlobUnavailable);
    fake.failNext('PUT', 503);
    check('putBlob in an outage: BlobUnavailable', (await caught(blobs.putBlob(key, Buffer.from('x'), blobs.storedTypeOf('text/plain')))) instanceof blobs.BlobUnavailable);

    const other = blobs.newBlobKey('att-other');
    await blobs.putBlob(other, Buffer.from('y'), blobs.storedTypeOf('text/plain'));
    fake.failNext('DELETE', 503);
    const partly = await blobs.removeBlobs([key, other]);
    check('a delete that fails is reported failed and the rest removed', partly.failed.length === 1 && partly.removed.length === 1, JSON.stringify(partly));
    const left = partly.failed[0];
    check('  and the object it could not remove is still there', fake.objects.has(left));
    await blobs.removeBlobs([left]);

    process.env.R2_SECRET_ACCESS_KEY = 'a-wrong-secret';
    let refused;
    const wrong = await logged(async () => {
      refused = await caught(blobs.putBlob(key, Buffer.from('x'), blobs.storedTypeOf('text/plain')));
    });
    process.env.R2_SECRET_ACCESS_KEY = SECRET;
    check('a wrong secret: BlobUnavailable, the same sentence', refused instanceof blobs.BlobUnavailable && refused.message === WORDING, String(refused?.message));
    check('  logged as 403 SignatureDoesNotMatch', /403/.test(wrong.join(' ')) && /SignatureDoesNotMatch/.test(wrong.join(' ')), wrong.join(' | '));
    check('  with neither secret in the log', !wrong.join(' ').includes('a-wrong-secret') && !wrong.join(' ').includes(SECRET));

    process.env.R2_BUCKET = 'another-bucket';
    const noBucket = await caught(blobs.getBlob(key, { maxBytes: 1024 }));
    process.env.R2_BUCKET = ENV.R2_BUCKET;
    check('a bucket that is not there is storage failing, not the file missing', noBucket instanceof blobs.BlobUnavailable, String(noBucket?.name));

    const closed = await startFakeR2();
    const deadAddress = closed.url;
    await closed.close();
    blobs.__testing.useEndpoint(deadAddress);
    const network = await caught(blobs.getBlob(key, { maxBytes: 1024 }));
    blobs.__testing.useEndpoint(fake.url);
    check('nothing listening: BlobUnavailable, the same sentence', network instanceof blobs.BlobUnavailable && network.message === WORDING, String(network?.message));

    blobs.__testing.useDeadline(300);
    fake.hangNext('GET');
    const startedAt = Date.now();
    let hung;
    const hungLog = await logged(async () => {
      hung = await caught(blobs.getBlob(key, { maxBytes: 1024 }));
    });
    const waited = Date.now() - startedAt;
    blobs.__testing.useDeadline();
    check('a GET that is never answered: BlobUnavailable once the deadline passes', hung instanceof blobs.BlobUnavailable && hung.message === WORDING && waited >= 250 && waited < 5000, `${hung?.name} after ${waited} ms`);
    check('  logged as a timeout', /status=timeout/.test(hungLog.join(' ')), hungLog.join(' | '));
    await blobs.removeBlobs([key]);
  }

  section('the stand-in is as strict as its header says');
  {
    const key = blobs.newBlobKey('att-strict');
    await blobs.putBlob(key, Buffer.from('strict'), blobs.storedTypeOf('text/plain'));
    const objectAt = `${fake.url}/${ENV.R2_BUCKET}/${key}`;
    const clientFor = (scope) => new AwsClient({ accessKeyId: ENV.R2_ACCESS_KEY_ID, secretAccessKey: SECRET, service: 's3', region: 'auto', retries: 0, ...scope });
    const codeOf = async (res) => `${res.status} ${/<Code>(\w+)<\/Code>/.exec(await res.text())?.[1] ?? ''}`;

    check('the app\'s own scope (s3, auto) is accepted', (await clientFor({}).fetch(objectAt)).status === 200);
    check('another region, signed correctly for it: 400', (await codeOf(await clientFor({ region: 'us-east-1' }).fetch(objectAt))) === '400 AuthorizationHeaderMalformed');
    check('another service, signed correctly for it: 400', (await codeOf(await clientFor({ service: 'execute-api' }).fetch(objectAt))) === '400 AuthorizationHeaderMalformed');

    const link = new URL(await blobs.signGet(key, {}));
    const yesterday = new URL(link);
    yesterday.searchParams.set('X-Amz-Credential', link.searchParams.get('X-Amz-Credential').replace(/\/(\d{8})\//, '/19990101/'));
    check('a credential dated otherwise than X-Amz-Date: 400, before the signature is looked at', (await codeOf(await fetch(yesterday))) === '400 AuthorizationQueryParametersError');
    const week = new URL(`${objectAt}?X-Amz-Expires=604801`);
    const tooLong = await clientFor({}).sign(week.toString(), { method: 'GET', aws: { signQuery: true, allHeaders: true } });
    check('a link that would last longer than 604800 s: 400', (await codeOf(await fetch(tooLong.url))) === '400 AuthorizationQueryParametersError');
    const sevenDays = await clientFor({}).sign(`${objectAt}?X-Amz-Expires=604800`, { method: 'GET', aws: { signQuery: true, allHeaders: true } });
    check('  and one of exactly 604800 s is accepted', (await fetch(sevenDays.url)).status === 200);

    blobs.__testing.useClock(() => Date.now() - 16 * 60_000);
    let skewed;
    const skewLog = await logged(async () => {
      skewed = await caught(blobs.headBlob(key));
    });
    blobs.__testing.useClock(() => Date.now() - 14 * 60_000);
    const near = await caught(blobs.headBlob(key));
    blobs.__testing.useClock();
    check('a header-signed request 16 min off the stand-in\'s clock: refused', skewed instanceof blobs.BlobUnavailable && /status=403/.test(skewLog.join(' ')), skewLog.join(' | '));
    check('  and one 14 min off is accepted', near === null, String(near?.name));
    const skewCode = await codeOf(await clientFor({}).fetch(objectAt, { aws: { datetime: new Date(Date.now() + 16 * 60_000).toISOString().replace(/[:-]|\.\d{3}/g, '') } }));
    check('  answered 403 RequestTimeTooSkewed', skewCode === '403 RequestTimeTooSkewed', skewCode);
    await blobs.removeBlobs([key]);
  }

  section('signPut: a link the browser sends the file to');
  {
    const key = blobs.newBlobKey('att-signed-put');
    const body = crypto.randomBytes(5000);
    const { url, headers } = await blobs.signPut(key, { ...blobs.storedTypeOf('application/pdf'), bytes: body.length, name: 'Báo cáo.pdf' });
    check('the link lasts 300 seconds', new URL(url).searchParams.get('X-Amz-Expires') === '300' && url.includes('X-Amz-Expires=300'), url.slice(0, 160));
    check('  and is on the store, not the app', new URL(url).origin === fake.url);
    check('the headers to send: the stored type and disposition', headers['content-type'] === 'application/pdf' && /^inline; filename="B_o c_o\.pdf"; filename\*=UTF-8''B%C3%A1o%20c%C3%A1o\.pdf$/.test(headers['content-disposition']), JSON.stringify(headers));
    const signedHeaders = new URL(url).searchParams.get('X-Amz-SignedHeaders');
    check('  both signed, and the declared size with them by default', signedHeaders === 'content-disposition;content-length;content-type;host', String(signedHeaders));
    check('  the size is not among the headers to send: a browser sets it from the body', !('content-length' in headers), JSON.stringify(headers));

    const put = await fetch(url, { method: 'PUT', headers: { ...headers, Origin: APP }, body });
    check('a browser-style PUT with those headers is stored', put.status === 200 && fake.objects.get(key)?.body.equals(body), `${put.status}`);
    check('  and its answer lets the page read the ETag', put.headers.get('access-control-allow-origin') === APP && /ETag/i.test(put.headers.get('access-control-expose-headers') || ''));

    const otherType = await fetch(url, { method: 'PUT', headers: { ...headers, 'content-type': 'text/html' }, body });
    check('the same link with another Content-Type: 403', otherType.status === 403 && /SignatureDoesNotMatch/.test(await otherType.text()), `${otherType.status}`);
    const noName = await fetch(url, { method: 'PUT', headers: { 'content-type': headers['content-type'] }, body });
    check('  and without the signed disposition: 403', noName.status === 403, `${noName.status}`);

    fake.useClock(() => Date.now() + 290_000);
    const late = await fetch(url, { method: 'PUT', headers, body });
    check('at 290 s the link still works for the declared size', late.status === 200, `${late.status}`);
    const reused = await fetch(url, { method: 'PUT', headers, body: Buffer.concat([body, Buffer.alloc(1)]) });
    check('  but a reuse with one byte more is refused: 403', reused.status === 403, `${reused.status}`);
    const shorter = await fetch(url, { method: 'PUT', headers, body: body.subarray(1) });
    check('  and so is one byte less', shorter.status === 403, `${shorter.status}`);
    fake.useClock(() => Date.now() + 301_000);
    const lapsed = await fetch(url, { method: 'PUT', headers: { ...headers, Origin: APP }, body });
    check('at 301 s: 403', lapsed.status === 403 && /ExpiredRequest/.test(await lapsed.text()), `${lapsed.status}`);
    check('  with no CORS headers, as the real store answers', lapsed.headers.get('access-control-allow-origin') === null);
    fake.useClock();

    blobs.__testing.useClock(() => Date.now() - 301_000);
    const old = await blobs.signPut(key, { ...blobs.storedTypeOf('application/pdf'), bytes: body.length, name: 'a.pdf' });
    blobs.__testing.useClock();
    const stale = await fetch(old.url, { method: 'PUT', headers: old.headers, body });
    check('a link signed 301 s ago by the app\'s clock: 403', stale.status === 403, `${stale.status}`);

    const noSize = await caught(blobs.signPut(key, { ...blobs.storedTypeOf('application/pdf'), name: 'a.pdf' }));
    check('a link without a declared size is not made', noSize?.message === 'A signed upload needs its size in bytes.', String(noSize?.message));
    process.env.R2_SIGN_LENGTH = '1';
    const one = await blobs.signPut(key, { ...blobs.storedTypeOf('application/pdf'), bytes: body.length, name: 'a.pdf' });
    process.env.R2_SIGN_LENGTH = '0';
    const unsized = await blobs.signPut(key, { ...blobs.storedTypeOf('application/pdf'), name: 'a.pdf' });
    delete process.env.R2_SIGN_LENGTH;
    check('R2_SIGN_LENGTH=1, the old opt-in, changes nothing: the size is signed', new URL(one.url).searchParams.get('X-Amz-SignedHeaders') === 'content-disposition;content-length;content-type;host');
    check('R2_SIGN_LENGTH=0 leaves the size out', new URL(unsized.url).searchParams.get('X-Amz-SignedHeaders') === 'content-disposition;content-type;host');
    check('  and then a body of any size is stored', (await fetch(unsized.url, { method: 'PUT', headers: unsized.headers, body: Buffer.concat([body, Buffer.alloc(10)]) })).status === 200);

    const html = await blobs.signPut(key, { type: 'text/html', disposition: 'inline', bytes: 10, name: 'page.html' });
    check('a link for text/html is signed for application/octet-stream, as an attachment', html.headers['content-type'] === 'application/octet-stream' && /^attachment; /.test(html.headers['content-disposition']), JSON.stringify(html.headers));
    const asHtml = await fetch(html.url, { method: 'PUT', headers: { ...html.headers, 'content-type': 'text/html' }, body: Buffer.alloc(10) });
    check('  and sending it as text/html anyway is refused: 403', asHtml.status === 403, `${asHtml.status}`);

    const ask = (origin) =>
      fetch(url, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type,content-disposition' } });
    const allowed = await ask(APP);
    check('the stand-in answers a preflight from an allowed origin', allowed.status === 200 && allowed.headers.get('access-control-allow-origin') === APP && /PUT/.test(allowed.headers.get('access-control-allow-methods') || '') && /content-disposition/.test(allowed.headers.get('access-control-allow-headers') || ''));
    check('  and refuses one from another', (await ask('https://elsewhere.test')).status === 403);
    await blobs.removeBlobs([key]);
  }

  section('signGet: a link the browser fetches the file from');
  {
    const key = blobs.newBlobKey('att-signed-get');
    const bytes = crypto.randomBytes(2048);
    await blobs.putBlob(key, bytes, { ...blobs.storedTypeOf('image/png'), name: 'chart.png' });
    // Task 5 review, M-1: signed at the start of its 300 s window, for 600 s, its answer kept for the
    // window. A moment 250 s into a window, on both clocks.
    const WINDOW = 300_000;
    const windowStart = Math.floor(Date.now() / WINDOW) * WINDOW;
    const at = (ms) => () => windowStart + ms;
    const amzAt = (ms) => new Date(ms).toISOString().replace(/[:-]|\.\d{3}/g, '');
    blobs.__testing.useClock(at(250_000));
    fake.useClock(at(250_000));
    const url = await blobs.signGet(key, { download: false, name: 'chart.png' });
    const link = new URL(url);
    check('a download link lasts 600 seconds', link.searchParams.get('X-Amz-Expires') === '600', String(link.searchParams.get('X-Amz-Expires')));
    check('  signed at the start of its 300 s window, not now', link.searchParams.get('X-Amz-Date') === amzAt(windowStart), `${link.searchParams.get('X-Amz-Date')} vs ${amzAt(windowStart)}`);
    const shown = await fetch(url);
    check('fetched at once: the bytes', shown.status === 200 && Buffer.from(await shown.arrayBuffer()).equals(bytes), `${shown.status}`);
    check('  with the stored type, shown inline', shown.headers.get('content-type') === 'image/png' && /^inline/.test(shown.headers.get('content-disposition') || ''), `${shown.headers.get('content-type')} ${shown.headers.get('content-disposition')}`);
    check('  and its answer may be kept for the window', shown.headers.get('cache-control') === 'private, max-age=300', String(shown.headers.get('cache-control')));
    // Final review I-1: as S3 answers, a request with no Origin (a plain <img>) carries neither
    // Access-Control-Allow-Origin nor Vary, so a browser that kept it may hand it to a CORS read of
    // the same link. One with an allowed Origin carries both.
    check(
      '  with no Origin: no Access-Control-Allow-Origin and no Vary, as S3 answers',
      shown.headers.get('access-control-allow-origin') === null && shown.headers.get('vary') === null,
      `${shown.headers.get('access-control-allow-origin')} ${shown.headers.get('vary')}`,
    );
    const asked = await fetch(url, { headers: { Origin: APP } });
    check(
      '  with an allowed Origin: that origin, and Vary: Origin',
      asked.status === 200 && asked.headers.get('access-control-allow-origin') === APP && /\bOrigin\b/.test(asked.headers.get('vary') || ''),
      `${asked.status} ${asked.headers.get('access-control-allow-origin')} ${asked.headers.get('vary')}`,
    );
    await asked.arrayBuffer();
    blobs.__testing.useClock(at(299_000));
    const sameWindow = await blobs.signGet(key, { download: false, name: 'chart.png' });
    blobs.__testing.useClock(at(300_000));
    const nextWindow = await blobs.signGet(key, { download: false, name: 'chart.png' });
    check('asked again in the same window: the same link, so a browser reuses what it fetched', sameWindow === url);
    check('  in the next window: a new one, signed at that window\'s start', nextWindow !== url && new URL(nextWindow).searchParams.get('X-Amz-Date') === amzAt(windowStart + WINDOW));
    fake.useClock(at(599_000));
    check('the stand-in takes a link 599 s after it was signed', (await fetch(url)).status === 200);
    fake.useClock(at(601_000));
    const lapsed = await fetch(url);
    check('  and refuses it at 601 s: 403 ExpiredRequest', lapsed.status === 403 && /ExpiredRequest/.test(await lapsed.text()), `${lapsed.status}`);
    check('  while the next window\'s link, signed 301 s before, still works', (await fetch(nextWindow)).status === 200);
    fake.useClock();
    blobs.__testing.useClock();

    // An upload link is not windowed: signed now, for 300 s.
    blobs.__testing.useClock(at(250_000));
    const upload = new URL((await blobs.signPut(key, { ...blobs.storedTypeOf('image/png'), bytes: bytes.length, name: 'chart.png' })).url);
    blobs.__testing.useClock();
    check('an upload link is still signed now, for 300 s, with no cache asked for', upload.searchParams.get('X-Amz-Date') === amzAt(windowStart + 250_000) && upload.searchParams.get('X-Amz-Expires') === '300' && !upload.searchParams.has('response-cache-control'), upload.search.slice(0, 120));

    // The stand-in judges a link by its own date and lifetime, never by the 15-minute skew that holds
    // a header-signed request (which "the stand-in is as strict as its header says" shows above).
    const longAgo = await new AwsClient({ accessKeyId: ENV.R2_ACCESS_KEY_ID, secretAccessKey: SECRET, service: 's3', region: 'auto', retries: 0 }).sign(
      `${fake.url}/${ENV.R2_BUCKET}/${key}?X-Amz-Expires=3600`,
      { method: 'GET', aws: { signQuery: true, allHeaders: true, datetime: amzAt(Date.now() - 20 * 60_000) } },
    );
    check('a link signed 20 minutes ago for an hour is taken: no skew rule for a signed link', (await fetch(longAgo.url)).status === 200);

    const saved = await fetch(await blobs.signGet(key, { download: true, name: 'Biểu đồ.png' }));
    const disposition = saved.headers.get('content-disposition') || '';
    check('download: true answers as an attachment', saved.status === 200 && disposition.startsWith('attachment'), disposition);
    check('  under its RFC 6266 name', disposition.includes("filename*=UTF-8''Bi%E1%BB%83u%20%C4%91%E1%BB%93.png") && disposition.includes('filename="Bi_u __.png"'), disposition);

    // M1: a space in a signed query value goes out as %20, never `+`, which S3 reads as a plus sign.
    const spaced = await blobs.signGet(key, { download: true, name: 'Annual report 2026 (final).png' });
    const query = spaced.split('?')[1] || '';
    check('a name with spaces is signed into the link as %20, with no `+`', !query.includes('+') && query.includes('%20'), query.slice(0, 140));
    const spacedAnswer = await fetch(spaced);
    const spacedDisposition = spacedAnswer.headers.get('content-disposition') || '';
    check('  and comes back as written', spacedAnswer.status === 200 && spacedDisposition === `attachment; filename="Annual report 2026 (final).png"; filename*=UTF-8''Annual%20report%202026%20%28final%29.png`, `${spacedAnswer.status} ${spacedDisposition}`);
    const plusForm = `${spaced.split('?')[0]}?${query.replace(/%20/g, '+')}`;
    check('  the stand-in reads the `+` form the same way', (await fetch(plusForm)).status === 200);

    const broken = await caught(blobs.signGet(key, { download: true, name: 'half\uD800.png' }));
    check('a name with a lone surrogate still makes a link', broken === null, String(broken?.message));

    const asText = await fetch(await blobs.signGet(key, { type: 'text/html', name: 'x.html' }));
    check('with a type given, the link forces that type\'s stored type and disposition', asText.headers.get('content-type') === 'application/octet-stream' && /^attachment/.test(asText.headers.get('content-disposition') || ''), `${asText.headers.get('content-type')} ${asText.headers.get('content-disposition')}`);
    await blobs.removeBlobs([key]);
  }

  section('the stored type of a file');
  {
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    check('image/png: itself, inline', same(blobs.storedTypeOf('image/png'), { type: 'image/png', disposition: 'inline' }));
    check('application/pdf: itself, inline', same(blobs.storedTypeOf('application/pdf'), { type: 'application/pdf', disposition: 'inline' }));
    check('text/html: application/octet-stream, attachment', same(blobs.storedTypeOf('text/html'), { type: 'application/octet-stream', disposition: 'attachment' }));
    check('application/zip: application/octet-stream, attachment', same(blobs.storedTypeOf('application/zip'), { type: 'application/octet-stream', disposition: 'attachment' }));
    check('a type is read without its parameters and case', same(blobs.storedTypeOf(' Image/PNG; foo=bar'), { type: 'image/png', disposition: 'inline' }));
    check('no type at all: application/octet-stream, attachment', same(blobs.storedTypeOf(undefined), { type: 'application/octet-stream', disposition: 'attachment' }));
    // The download route's own list (server/routes/files.js), so the two cannot drift apart.
    const route = fs.readFileSync(fileURLToPath(new URL('../server/routes/files.js', import.meta.url)), 'utf8');
    const routeList = /const INLINE_SAFE = (\/.+\/[a-z]*);/.exec(route)?.[1];
    check('the inline-safe list is the download route\'s', routeList === String(blobs.INLINE_SAFE), `${routeList} vs ${blobs.INLINE_SAFE}`);
  }

  section('the types the app serves itself');
  {
    const RISKY = ['text/html', 'application/xhtml+xml', 'image/svg+xml', 'text/xml', 'application/xml', 'application/rss+xml', 'application/atom+xml', 'text/javascript', 'application/javascript', 'text/css', 'TEXT/HTML; charset=utf-8'];
    const wrong = RISKY.filter((type) => !blobs.isRiskyType(type));
    check('every type on the risky list is risky', wrong.length === 0, wrong.join(', '));
    check('image/png, application/pdf and text/plain are not', !blobs.isRiskyType('image/png') && !blobs.isRiskyType('application/pdf') && !blobs.isRiskyType('text/plain'));
  }

  section('keys');
  {
    const a = blobs.newBlobKey('att-9');
    const b = blobs.newBlobKey('att-9');
    // Final review M-3: a key names the file and the write, never the account.
    check('f/<file>/<uuid>, with no account in it', /^f\/att-9\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(a), a);
    check('a new one for every write', a !== b);
    check('an id with a slash, or that is `..`, makes no key', (await caught(Promise.resolve().then(() => blobs.newBlobKey('a/7')))) instanceof Error && (await caught(Promise.resolve().then(() => blobs.newBlobKey('..')))) instanceof Error);
  }

  section('the live check, run dry against the stand-in');
  {
    const script = fileURLToPath(new URL('../scripts/r2-check.mjs', import.meta.url));
    // Asynchronous: the stand-in answers from this process, so a blocking spawn would wait on itself.
    const run = (env, endpoint = fake.url) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, [script, '--endpoint', endpoint], { env: { ...process.env, ...env, LOG_FORMAT: 'text' } });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => (stdout += chunk));
        child.stderr.on('data', (chunk) => (stderr += chunk));
        const timer = setTimeout(() => child.kill(), 60_000);
        child.on('close', (status) => {
          clearTimeout(timer);
          resolve({ status, stdout, stderr });
        });
      });
    const before = fake.objects.size;
    const good = await run(ENV);
    console.log(good.stdout.replace(/^/gm, '      │ '));
    const out = `${good.stdout}${good.stderr}`;
    check('every step passes, and it exits 0', good.status === 0 && !/^FAIL/m.test(out), `exit ${good.status}`);
    const absent = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((n) => !new RegExp(`^PASS {2}${n}\\.`, 'm').test(out));
    check('  nine numbered steps', absent.length === 0, absent.length ? `no PASS for ${absent.join(', ')}` : '');
    check('  one of them a read pinned to another ETag, refused with 412', /^PASS {2}4\. a read pinned to another ETag is refused \(412\)$/m.test(out));
    check('  it measures the signed size', /^R2 enforces the signed size: yes$/m.test(out));
    check('  and the response overrides', /^R2 honours response overrides: yes$/m.test(out));
    // Task 5 re-review: the download window's cache is its own line, so a store that drops it is not
    // read as one that ignores the type and the name.
    check('  and, on a line of its own, the download window cache', /^R2 keeps the download window cache: yes$/m.test(out) && !/Only the reuse is lost/.test(out));
    check(
      '  step 8 asks the CORS rule for an upload and for a download, each on its own line',
      /^PASS {2}8\. a CORS preflight from the site, for an upload \(PUT\) \(HTTP 200\)$/m.test(out) && /^PASS {2}8\. a CORS preflight from the site, for a download \(GET\) \(HTTP 200\)$/m.test(out),
      out.split('\n').filter((l) => / 8\./.test(l)).join(' | '),
    );
    check('  prints no secret', !out.includes(SECRET));
    check('  and leaves nothing behind', fake.objects.size === before && ![...fake.objects.keys()].some((k) => k.startsWith('r2-check/')), `${fake.objects.size} vs ${before}`);
    const bad = await run({ ...ENV, R2_SECRET_ACCESS_KEY: 'not-the-secret' });
    const badOut = `${bad.stdout}${bad.stderr}`;
    check('a wrong secret: FAIL lines, and it exits 1', bad.status === 1 && /^FAIL/m.test(badOut), `${bad.status} ${badOut.trim().split('\n').slice(0, 2).join(' | ')}`);
    check('  still printing no secret', !badOut.includes('not-the-secret'));
    check('  and never advising R2_SIGN_LENGTH=0, which would not help', !/Set R2_SIGN_LENGTH=0/.test(badOut) && /fault is elsewhere/.test(badOut));

    const strict = await startFakeR2({ bucket: ENV.R2_BUCKET, accessKeyId: ENV.R2_ACCESS_KEY_ID, secretAccessKey: SECRET, refuseSignedSize: true, cors: [{ AllowedOrigins: [SITE], AllowedMethods: ['PUT'], AllowedHeaders: ['content-type', 'content-disposition'] }] });
    const sizeless = await run(ENV, strict.url);
    await strict.close();
    const sizelessOut = sizeless.stdout;
    check('a store that refuses a signed size: step 6 fails and exits 1', sizeless.status === 1 && /^FAIL {2}6\. a signed upload of exactly its signed size is accepted/m.test(sizelessOut), sizelessOut.split('\n').filter((l) => / 6\./.test(l)).join(' | '));
    check('  and advises R2_SIGN_LENGTH=0, having seen the same upload go through unsized', /Set R2_SIGN_LENGTH=0/.test(sizelessOut), sizelessOut.split('\n').filter((l) => /R2_SIGN_LENGTH/.test(l)).join(' | '));
    // Its CORS rule allows PUT and not GET: the upload line passes and the download line says why not.
    check(
      'a CORS rule without GET: the upload preflight passes, the download one fails, naming GET',
      /^PASS {2}8\. a CORS preflight from the site, for an upload \(PUT\)/m.test(sizelessOut) && /^FAIL {2}8\. a CORS preflight from the site, for a download \(GET\) \(HTTP 403; not allowed: the origin; GET\)$/m.test(sizelessOut),
      sizelessOut.split('\n').filter((l) => / 8\./.test(l)).join(' | '),
    );
    // A store that honours the type and the name but not the cache override: a no on that line only,
    // said as the reuse lost and nothing broken, and not a failure.
    const uncached = await startFakeR2({
      bucket: ENV.R2_BUCKET,
      accessKeyId: ENV.R2_ACCESS_KEY_ID,
      secretAccessKey: SECRET,
      ignoreCacheControl: true,
      cors: [{ AllowedOrigins: [SITE], AllowedMethods: ['GET', 'PUT', 'HEAD'], AllowedHeaders: ['content-type', 'content-disposition'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 3600 }],
    });
    const cacheless = await run(ENV, uncached.url);
    await uncached.close();
    const cachelessOut = cacheless.stdout;
    check(
      'a store that drops the cache override: overrides yes, the window cache no, on separate lines',
      /^R2 honours response overrides: yes$/m.test(cachelessOut) && /^R2 keeps the download window cache: no$/m.test(cachelessOut),
      cachelessOut.split('\n').filter((l) => /^R2 /.test(l)).join(' | '),
    );
    check(
      '  saying only the reuse is lost and nothing breaks, with every step passing and exit 0',
      /Only the reuse is lost/.test(cachelessOut) && /nothing to set/.test(cachelessOut) && !/^FAIL/m.test(cachelessOut) && cacheless.status === 0 && !/R2_SIGN_LENGTH=0/.test(cachelessOut),
      `exit ${cacheless.status} ${cachelessOut.split('\n').filter((l) => /^FAIL|reuse/.test(l)).join(' | ')}`,
    );
    const unset = await run({ R2_ACCOUNT_ID: '', R2_ACCESS_KEY_ID: '', R2_SECRET_ACCESS_KEY: '', R2_BUCKET: '' });
    check('no settings: it names the four and exits 1', unset.status === 1 && SETTINGS.every((name) => unset.stdout.includes(name)), unset.stdout.trim());
  }
} finally {
  blobs.__testing.reset();
  await fake.close();
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);

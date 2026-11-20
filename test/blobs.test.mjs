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
    const put = await caught(blobs.putBlob('u/a/b/c', Buffer.from('x'), blobs.storedTypeOf('text/plain')));
    check('putBlob refuses', put instanceof Error && !(put instanceof blobs.BlobUnavailable), String(put?.message));
    check('getBlob, headBlob and removeBlobs refuse too', (await caught(blobs.getBlob('u/a/b/c'))) instanceof Error && (await caught(blobs.headBlob('u/a/b/c'))) instanceof Error && (await caught(blobs.removeBlobs(['u/a/b/c']))) instanceof Error);
    const signPut = await caught(blobs.signPut('u/a/b/c', { type: 'image/png', disposition: 'inline', bytes: 1 }));
    const signGet = await caught(blobs.signGet('u/a/b/c', { download: true, name: 'a.png' }));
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
    const key = blobs.newBlobKey('u-1', 'att-round-trip');
    const { etag } = await blobs.putBlob(key, bytes, { ...blobs.storedTypeOf('image/png'), name: 'Ảnh chụp.png' });
    check('putBlob answers the MD5 of the bytes as the ETag', etag === md5(bytes), etag);
    const stored = fake.objects.get(key);
    check('  stored with its own type, inline, under its RFC 6266 name', stored?.type === 'image/png' && /^inline; filename="[^"]+"; filename\*=UTF-8''%E1%BA%A2nh%20ch%E1%BB%A5p\.png$/.test(stored?.disposition || ''), `${stored?.type} ${stored?.disposition}`);
    const head = await blobs.headBlob(key);
    check('headBlob: the size, type and ETag', head?.bytes === bytes.length && head?.type === 'image/png' && head?.etag === md5(bytes), JSON.stringify(head));
    const back = await blobs.getBlob(key);
    check('getBlob: the same bytes', Buffer.isBuffer(back) && back.equals(bytes));
    const gone = await blobs.removeBlobs([key]);
    check('removeBlobs removes it', gone.removed.length === 1 && gone.removed[0] === key && gone.failed.length === 0 && !fake.objects.has(key), JSON.stringify(gone));
    check('  and headBlob then finds nothing', (await blobs.headBlob(key)) === null);
    const again = await blobs.removeBlobs([blobs.newBlobKey('u-1', 'never-written'), key]);
    check('a key that is not there counts as removed', again.removed.length === 2 && again.failed.length === 0, JSON.stringify(again));
    check('removing nothing asks nothing', JSON.stringify(await blobs.removeBlobs([])) === JSON.stringify({ removed: [], failed: [] }));

    const html = blobs.newBlobKey('u-1', 'att-html');
    await blobs.putBlob(html, Buffer.from('<script>alert(1)</script>'), { type: 'text/html', disposition: 'inline', name: 'page.html' });
    const page = fake.objects.get(html);
    check('a type a browser would run is never stored as itself, whatever the caller passed', page?.type === 'application/octet-stream' && /^attachment;/.test(page?.disposition || ''), `${page?.type} ${page?.disposition}`);
    await blobs.removeBlobs([html]);

    const notBytes = await caught(blobs.putBlob(blobs.newBlobKey('u-1', 'x'), /** @type {any} */ ('text'), blobs.storedTypeOf('text/plain')));
    check('bytes that are not a Buffer are refused before anything is sent', notBytes instanceof TypeError, String(notBytes?.message));
    const badKey = await caught(blobs.getBlob('u/../other/x'));
    check('a key with a `..` segment never becomes a path', badKey instanceof Error && !(badKey instanceof blobs.BlobUnavailable), String(badKey?.message));
  }

  section('failures, said in words a person can act on');
  {
    const key = blobs.newBlobKey('user-secret-id', 'abcdef1234567890');
    const missing = await caught(blobs.getBlob(key));
    check('getBlob of a key that is not there: BlobMissing', missing instanceof blobs.BlobMissing && missing.status === 404, String(missing?.message));

    await blobs.putBlob(key, Buffer.from('hello'), blobs.storedTypeOf('text/plain'));
    fake.failNext('GET', 503);
    let outage;
    const lines = await logged(async () => {
      outage = await caught(blobs.getBlob(key));
    });
    check('an outage (503): BlobUnavailable', outage instanceof blobs.BlobUnavailable && outage.status === 503, String(outage?.message));
    check('  with the sentence a person reads', outage?.message === WORDING, String(outage?.message));
    check('  which names no service', !VENDOR.test(String(outage?.message)));
    const line = lines.join('\n');
    check('  logged with the operation, the status and the file id\'s first 8 characters', /GET/.test(line) && /503/.test(line) && /abcdef12/.test(line) && !/abcdef123/.test(line), line);
    check('  and never the account', !line.includes('user-secret-id'), line);

    fake.failNext('HEAD', 500);
    check('headBlob in an outage: BlobUnavailable', (await caught(blobs.headBlob(key))) instanceof blobs.BlobUnavailable);
    fake.failNext('PUT', 503);
    check('putBlob in an outage: BlobUnavailable', (await caught(blobs.putBlob(key, Buffer.from('x'), blobs.storedTypeOf('text/plain')))) instanceof blobs.BlobUnavailable);

    const other = blobs.newBlobKey('u-1', 'att-other');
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
    const noBucket = await caught(blobs.getBlob(key));
    process.env.R2_BUCKET = ENV.R2_BUCKET;
    check('a bucket that is not there is storage failing, not the file missing', noBucket instanceof blobs.BlobUnavailable, String(noBucket?.name));

    const closed = await startFakeR2();
    const deadAddress = closed.url;
    await closed.close();
    blobs.__testing.useEndpoint(deadAddress);
    const network = await caught(blobs.getBlob(key));
    blobs.__testing.useEndpoint(fake.url);
    check('nothing listening: BlobUnavailable, the same sentence', network instanceof blobs.BlobUnavailable && network.message === WORDING, String(network?.message));
  }

  section('signPut: a link the browser sends the file to');
  {
    const key = blobs.newBlobKey('u-1', 'att-signed-put');
    const body = crypto.randomBytes(5000);
    const { url, headers } = await blobs.signPut(key, { ...blobs.storedTypeOf('application/pdf'), bytes: body.length, name: 'Báo cáo.pdf' });
    check('the link lasts 300 seconds', new URL(url).searchParams.get('X-Amz-Expires') === '300' && url.includes('X-Amz-Expires=300'), url.slice(0, 160));
    check('  and is on the store, not the app', new URL(url).origin === fake.url);
    check('the headers to send: the stored type and disposition', headers['content-type'] === 'application/pdf' && /^inline; filename="B_o c_o\.pdf"; filename\*=UTF-8''B%C3%A1o%20c%C3%A1o\.pdf$/.test(headers['content-disposition']), JSON.stringify(headers));
    const signedHeaders = new URL(url).searchParams.get('X-Amz-SignedHeaders');
    check('  both signed, and the size not signed by default', signedHeaders === 'content-disposition;content-type;host', String(signedHeaders));

    const put = await fetch(url, { method: 'PUT', headers: { ...headers, Origin: APP }, body });
    check('a browser-style PUT with those headers is stored', put.status === 200 && fake.objects.get(key)?.body.equals(body), `${put.status}`);
    check('  and its answer lets the page read the ETag', put.headers.get('access-control-allow-origin') === APP && /ETag/i.test(put.headers.get('access-control-expose-headers') || ''));

    const otherType = await fetch(url, { method: 'PUT', headers: { ...headers, 'content-type': 'text/html' }, body });
    check('the same link with another Content-Type: 403', otherType.status === 403 && /SignatureDoesNotMatch/.test(await otherType.text()), `${otherType.status}`);
    const noName = await fetch(url, { method: 'PUT', headers: { 'content-type': headers['content-type'] }, body });
    check('  and without the signed disposition: 403', noName.status === 403, `${noName.status}`);

    fake.useClock(() => Date.now() + 290_000);
    const late = await fetch(url, { method: 'PUT', headers, body });
    check('at 290 s the link still works', late.status === 200, `${late.status}`);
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

    process.env.R2_SIGN_LENGTH = '1';
    const sized = await blobs.signPut(key, { ...blobs.storedTypeOf('application/pdf'), bytes: body.length, name: 'a.pdf' });
    const noSize = await caught(blobs.signPut(key, { ...blobs.storedTypeOf('application/pdf'), name: 'a.pdf' }));
    delete process.env.R2_SIGN_LENGTH;
    check('with R2_SIGN_LENGTH=1 the size is signed too', new URL(sized.url).searchParams.get('X-Amz-SignedHeaders') === 'content-disposition;content-length;content-type;host');
    check('  but is not among the headers to send, which a browser sets itself', !('content-length' in sized.headers), JSON.stringify(sized.headers));
    check('  a body of that size is stored', (await fetch(sized.url, { method: 'PUT', headers: sized.headers, body })).status === 200);
    check('  a longer body is refused: 403', (await fetch(sized.url, { method: 'PUT', headers: sized.headers, body: Buffer.concat([body, Buffer.alloc(10)]) })).status === 403);
    check('  and a link without a size is not made', noSize instanceof Error, String(noSize?.message));

    const ask = (origin) =>
      fetch(url, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type,content-disposition' } });
    const allowed = await ask(APP);
    check('the stand-in answers a preflight from an allowed origin', allowed.status === 200 && allowed.headers.get('access-control-allow-origin') === APP && /PUT/.test(allowed.headers.get('access-control-allow-methods') || '') && /content-disposition/.test(allowed.headers.get('access-control-allow-headers') || ''));
    check('  and refuses one from another', (await ask('https://elsewhere.test')).status === 403);
    await blobs.removeBlobs([key]);
  }

  section('signGet: a link the browser fetches the file from');
  {
    const key = blobs.newBlobKey('u-1', 'att-signed-get');
    const bytes = crypto.randomBytes(2048);
    await blobs.putBlob(key, bytes, { ...blobs.storedTypeOf('image/png'), name: 'chart.png' });
    const url = await blobs.signGet(key, { download: false, name: 'chart.png' });
    check('the link lasts 300 seconds', new URL(url).searchParams.get('X-Amz-Expires') === '300');
    const shown = await fetch(url);
    check('fetched at once: the bytes', shown.status === 200 && Buffer.from(await shown.arrayBuffer()).equals(bytes), `${shown.status}`);
    check('  with the stored type, shown inline', shown.headers.get('content-type') === 'image/png' && /^inline/.test(shown.headers.get('content-disposition') || ''), `${shown.headers.get('content-type')} ${shown.headers.get('content-disposition')}`);
    fake.useClock(() => Date.now() + 290_000);
    check('at 290 s: still the bytes', (await fetch(url)).status === 200);
    fake.useClock(() => Date.now() + 301_000);
    check('at 301 s: 403', (await fetch(url)).status === 403);
    fake.useClock();

    const saved = await fetch(await blobs.signGet(key, { download: true, name: 'Biểu đồ.png' }));
    const disposition = saved.headers.get('content-disposition') || '';
    check('download: true answers as an attachment', saved.status === 200 && disposition.startsWith('attachment'), disposition);
    check('  under its RFC 6266 name', disposition.includes("filename*=UTF-8''Bi%E1%BB%83u%20%C4%91%E1%BB%93.png") && disposition.includes('filename="Bi_u __.png"'), disposition);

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
    const a = blobs.newBlobKey('u-7', 'att-9');
    const b = blobs.newBlobKey('u-7', 'att-9');
    check('u/<account>/<file>/<uuid>', /^u\/u-7\/att-9\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(a), a);
    check('a new one for every write', a !== b);
    check('an id with a slash, or that is `..`, makes no key', (await caught(Promise.resolve().then(() => blobs.newBlobKey('u/7', 'a')))) instanceof Error && (await caught(Promise.resolve().then(() => blobs.newBlobKey('u-7', '..')))) instanceof Error);
  }

  section('the live check, run dry against the stand-in');
  {
    const script = fileURLToPath(new URL('../scripts/r2-check.mjs', import.meta.url));
    // Asynchronous: the stand-in answers from this process, so a blocking spawn would wait on itself.
    const run = (env) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, [script, '--endpoint', fake.url], { env: { ...process.env, ...env, LOG_FORMAT: 'text' } });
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
    const absent = [1, 2, 3, 4, 5, 6, 7, 8].filter((n) => !new RegExp(`^PASS {2}${n}\\.`, 'm').test(out));
    check('  eight numbered steps', absent.length === 0, absent.length ? `no PASS for ${absent.join(', ')}` : '');
    check('  it measures the signed size', /^R2 enforces the signed size: yes$/m.test(out));
    check('  and the response overrides', /^R2 honours response overrides: yes$/m.test(out));
    check('  prints no secret', !out.includes(SECRET));
    check('  and leaves nothing behind', fake.objects.size === before && ![...fake.objects.keys()].some((k) => k.startsWith('r2-check/')), `${fake.objects.size} vs ${before}`);
    const bad = await run({ ...ENV, R2_SECRET_ACCESS_KEY: 'not-the-secret' });
    const badOut = `${bad.stdout}${bad.stderr}`;
    check('a wrong secret: FAIL lines, and it exits 1', bad.status === 1 && /^FAIL/m.test(badOut), `${bad.status} ${badOut.trim().split('\n').slice(0, 2).join(' | ')}`);
    check('  still printing no secret', !badOut.includes('not-the-secret'));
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

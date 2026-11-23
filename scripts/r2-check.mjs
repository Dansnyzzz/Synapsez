#!/usr/bin/env node
// The live check for file storage (plan 2026-11-20-r2-file-storage, Task 1), for the owner to run once
// the bucket is set up (docs/r2.md). It runs the app's own calls (server/blobs/) against the real
// bucket, one step at a time, and prints PASS or FAIL for each:
//
//   1. put a 1 KB object
//   2. head it (size and ETag)
//   3. get it, bounded to its size and pinned to its ETag
//   4. a read pinned to another ETag (must be 412) and a read bounded below its size
//   5. a signed upload, with the signed type and with another type
//   6. a signed upload of exactly its signed size (accepted) and one longer (must be refused)
//   7. a signed download that asks for other response headers
//   8. a CORS preflight from https://www.ephapse.net, for an upload (PUT) and for a download (GET)
//   9. delete everything it made
//
// Steps 6 and 7 measure what the design depends on, and print it:
//   "R2 enforces the signed size: yes/no"
//   "R2 honours response overrides: yes/no"        (the type and the name a download is given)
//   "R2 keeps the download window cache: yes/no"   (a no loses only the reuse; nothing breaks)
// Upload links sign the file's size by default. Step 6 always measures that default, whatever
// R2_SIGN_LENGTH says. If R2 refuses an upload of exactly its signed size, it says to set
// R2_SIGN_LENGTH=0; once that is set, step 6 keeps failing, because the size guard is then off.
//
//   node scripts/r2-check.mjs                     the bucket the four R2_* settings name (.env or the environment)
//   node scripts/r2-check.mjs --endpoint <url>    a dry run against the test stand-in (test/helpers/fakeR2.mjs)
//
// With --endpoint the settings come from the environment only, never from .env. A header-signed
// request can be replayed for minutes, so real credentials never sign one for another address.
//
// It exits 1 on any FAIL. It prints no setting's value, and every object it makes is under r2-check/.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SETTINGS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'];
const SITE = 'https://www.ephapse.net';
const DEADLINE_MS = 20_000;

// The same minimal .env loader `server/index.js` uses (copied from scripts/storage.js).
function loadEnvFile() {
  const file = path.resolve(here, '../.env');
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
}

const at = process.argv.indexOf('--endpoint');
const endpoint = at >= 0 ? String(process.argv[at + 1] ?? '') : null;
if (endpoint !== null && !/^https?:\/\/[^/\s?#]+\/?$/.test(endpoint)) {
  console.log('FAIL  --endpoint needs an address such as http://127.0.0.1:9000');
  process.exit(1);
}
if (endpoint === null) loadEnvFile();

const unset = SETTINGS.filter((name) => !String(process.env[name] ?? '').trim());
if (unset.length) {
  console.log(`FAIL  Not set: ${unset.join(', ')}. Set all four (${SETTINGS.join(', ')}), then run this again.`);
  process.exit(1);
}

const blobs = await import('../server/blobs/index.js');
if (endpoint !== null) blobs.__testing.useEndpoint(endpoint);
if (blobs.blobBackend() !== 'r2') {
  console.log('FAIL  R2_ACCOUNT_ID is not an account id: letters, digits and dashes only.');
  process.exit(1);
}

console.log(endpoint !== null ? `Dry run against ${endpoint}\n` : 'Checking the bucket the R2_* settings name\n');

let failed = 0;
const report = (step, label, pass, detail = '') => {
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${step}. ${label}${detail ? ` (${detail})` : ''}`);
  if (!pass) failed += 1;
};
// Runs one step; a throw is that step's FAIL, said with the error's own words, which name no secret.
async function step(n, label, fn) {
  try {
    await fn();
  } catch (err) {
    report(n, label, false, String(err?.message || err).slice(0, 200));
  }
}
const md5 = (bytes) => crypto.createHash('md5').update(bytes).digest('hex');
const timed = (init) => ({ ...init, signal: AbortSignal.timeout(DEADLINE_MS) });

const made = [];
const newKey = () => {
  const key = `r2-check/${crypto.randomUUID()}`;
  made.push(key);
  return key;
};
const bytes = crypto.randomBytes(1024);
const key = newKey();

await step(1, 'put a 1 KB object', async () => {
  const { etag } = await blobs.putBlob(key, bytes, { type: 'image/png', disposition: 'inline', name: 'r2-check.png' });
  report(1, 'put a 1 KB object', etag === md5(bytes), etag === md5(bytes) ? '' : 'the ETag is not the MD5 of the bytes');
});

await step(2, 'head it: size and ETag', async () => {
  const head = await blobs.headBlob(key);
  const pass = head?.bytes === bytes.length && head?.etag === md5(bytes);
  report(2, 'head it: size and ETag', pass, pass ? '' : head ? `size ${head.bytes}, ETag ${head.etag === md5(bytes) ? 'matches' : 'differs'}` : 'not found');
});

await step(3, 'get it, bounded and pinned', async () => {
  const back = await blobs.getBlob(key, { maxBytes: bytes.length, etag: md5(bytes) });
  report(3, 'get it, bounded to its size and pinned to its ETag', back.equals(bytes), back.equals(bytes) ? '' : `${back.length} bytes that differ`);
});

await step(4, 'a read pinned to another ETag is refused (412)', async () => {
  const pinned = await blobs.getBlob(key, { maxBytes: bytes.length, etag: md5(Buffer.from('not these bytes')) }).then(
    () => 'it was read anyway: R2 ignored If-Match',
    (err) => (err instanceof blobs.BlobChanged ? null : String(err?.message || err)),
  );
  report(4, 'a read pinned to another ETag is refused (412)', pinned === null, pinned ?? '');
  const bounded = await blobs.getBlob(key, { maxBytes: bytes.length - 1 }).then(
    () => 'it was read anyway',
    (err) => (err instanceof blobs.BlobTooLarge ? null : String(err?.message || err)),
  );
  report(4, 'a read bounded below its size is refused', bounded === null, bounded ?? '');
});

await step(5, 'a signed upload with the signed type', async () => {
  const link = await blobs.signPut(newKey(), { type: 'application/pdf', disposition: 'inline', bytes: bytes.length, name: 'r2-check.pdf' });
  const right = await fetch(link.url, timed({ method: 'PUT', headers: link.headers, body: bytes }));
  report(5, 'a signed upload with the signed type', right.ok, `HTTP ${right.status}`);
  const wrong = await fetch(link.url, timed({ method: 'PUT', headers: { ...link.headers, 'content-type': 'text/plain' }, body: bytes }));
  report(5, 'a signed upload with another type is refused', wrong.status === 403, `HTTP ${wrong.status}`);
});

await step(6, 'a signed size', async () => {
  // The default, whatever this deployment's R2_SIGN_LENGTH says: the size is signed.
  const before = process.env.R2_SIGN_LENGTH;
  delete process.env.R2_SIGN_LENGTH;
  let exact;
  let longer;
  try {
    exact = await blobs.signPut(newKey(), { type: 'application/pdf', disposition: 'inline', bytes: bytes.length, name: 'r2-check.pdf' });
    longer = await blobs.signPut(newKey(), { type: 'application/pdf', disposition: 'inline', bytes: bytes.length, name: 'r2-check.pdf' });
  } finally {
    if (before !== undefined) process.env.R2_SIGN_LENGTH = before;
  }
  // A link that signs the size has to work for a body of that size, or signing it breaks every upload.
  const fits = await fetch(exact.url, timed({ method: 'PUT', headers: exact.headers, body: bytes }));
  report(6, 'a signed upload of exactly its signed size is accepted', fits.ok, `HTTP ${fits.status}`);
  const over = await fetch(longer.url, timed({ method: 'PUT', headers: longer.headers, body: Buffer.concat([bytes, bytes]) }));
  report(6, 'a signed upload longer than its signed size is refused', over.status === 403, `HTTP ${over.status}`);
  console.log(`R2 enforces the signed size: ${fits.ok ? (over.status === 403 ? 'yes' : 'no') : 'not measured'}`);
  if (fits.ok) {
    console.log(
      over.status === 403
        ? '      Leave R2_SIGN_LENGTH unset: each upload link is held to the size it was made for.'
        : '      R2 does not hold a link to its signed size. Leave R2_SIGN_LENGTH unset; the checks when an upload finishes are the size guard.',
    );
    return;
  }
  // Refused at the right size. Only the size is to blame if the same upload without it goes through.
  process.env.R2_SIGN_LENGTH = '0';
  let unsized;
  try {
    unsized = await blobs.signPut(newKey(), { type: 'application/pdf', disposition: 'inline', bytes: bytes.length, name: 'r2-check.pdf' });
  } finally {
    if (before === undefined) delete process.env.R2_SIGN_LENGTH;
    else process.env.R2_SIGN_LENGTH = before;
  }
  const without = await fetch(unsized.url, timed({ method: 'PUT', headers: unsized.headers, body: bytes }));
  console.log(
    without.ok
      ? '      R2 refuses an upload of exactly its signed size but takes it unsized. Set R2_SIGN_LENGTH=0 so uploads work; the checks when an upload finishes are then the only size guard.'
      : `      Signed uploads are refused with or without the size (HTTP ${without.status}), so the fault is elsewhere: see the steps above. Leave R2_SIGN_LENGTH unset.`,
  );
});

await step(7, 'a signed download with response overrides', async () => {
  const url = await blobs.signGet(key, { download: true, name: 'r2-check override.txt', type: 'text/plain' });
  const res = await fetch(url, timed({}));
  const body = Buffer.from(await res.arrayBuffer());
  report(7, 'a signed download returns the bytes', res.ok && body.equals(bytes), `HTTP ${res.status}`);
  const disposition = res.headers.get('content-disposition') || '';
  // The name has a space, so this also shows the space survived the signed query as %20.
  const honoured = disposition.startsWith('attachment') && disposition.includes('filename="r2-check override.txt"') && res.headers.get('content-type') === 'application/octet-stream';
  // A download link also asks for its answer to be kept for its window (server/blobs/r2.js, Task 5
  // review M-1). Its own line (Task 5 re-review): without it a browser fetches a file afresh each
  // time instead of reusing it for those minutes, and nothing else changes.
  const cached = res.headers.get('cache-control') === 'private, max-age=300';
  // Measured only on an answer that carried the object; a refusal says nothing about either.
  console.log(`R2 honours response overrides: ${res.ok ? (honoured ? 'yes' : 'no') : 'not measured'}`);
  console.log(`R2 keeps the download window cache: ${res.ok ? (cached ? 'yes' : 'no') : 'not measured'}`);
  if (res.ok && !cached) {
    console.log('      Only the reuse is lost: a browser fetches a file afresh each time instead of keeping it for a few minutes. Downloads, the viewer and uploads work as they are; nothing to set.');
  }
});

// Two preflights, each its own line: an upload (PUT, with the two headers it signs), and a download
// (GET). The page reads a stored file back itself with fetch(), to copy a picture, draw on one or
// read a paste (public/js/fresh-file.js), and those reads need the bucket's CORS rule to allow GET
// from the site as well. A download, and a plain <img> or <iframe>, do not.
await step(8, 'a CORS preflight from the site', async () => {
  const objectUrl = `${blobs.objectStoreOrigin()}/${encodeURIComponent(process.env.R2_BUCKET.trim())}/${key}`;
  const preflight = async (method, headers) => {
    const res = await fetch(
      objectUrl,
      timed({ method: 'OPTIONS', headers: { Origin: SITE, 'Access-Control-Request-Method': method, ...(headers.length ? { 'Access-Control-Request-Headers': headers.join(',') } : {}) } }),
    );
    const origin = res.headers.get('access-control-allow-origin');
    const methods = (res.headers.get('access-control-allow-methods') || '').toUpperCase();
    const allowed = (res.headers.get('access-control-allow-headers') || '').toLowerCase();
    const gaps = [
      ...(origin === SITE || origin === '*' ? [] : ['the origin']),
      ...(new RegExp(`\\b${method}\\b`).test(methods) ? [] : [method]),
      ...(headers.every((h) => allowed.includes(h) || allowed.includes('*')) ? [] : [headers.join(', ')]),
    ];
    return { pass: res.ok && !gaps.length, detail: res.ok && !gaps.length ? `HTTP ${res.status}` : `HTTP ${res.status}${gaps.length ? `; not allowed: ${gaps.join('; ')}` : ''}` };
  };
  const upload = await preflight('PUT', ['content-type', 'content-disposition']);
  report(8, 'a CORS preflight from the site, for an upload (PUT)', upload.pass, upload.detail);
  const download = await preflight('GET', []);
  report(8, 'a CORS preflight from the site, for a download (GET)', download.pass, download.detail);
});

await step(9, 'delete what it made', async () => {
  const { failed: left } = await blobs.removeBlobs(made);
  const still = [];
  for (const each of made) if ((await blobs.headBlob(each)) !== null) still.push(each);
  report(9, 'delete what it made', !left.length && !still.length, left.length || still.length ? `${Math.max(left.length, still.length)} left under r2-check/` : '');
});

console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
process.exit(failed ? 1 : 0);

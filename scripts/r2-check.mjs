#!/usr/bin/env node
// The live check for file storage (plan 2026-11-20-r2-file-storage, Task 1), for the owner to run once
// the bucket is set up (docs/r2.md). It runs the app's own calls (server/blobs/) against the real
// bucket, one step at a time, and prints PASS or FAIL for each:
//
//   1. put a 1 KB object            5. a signed upload longer than its signed size
//   2. head it (size and ETag)      6. a signed download that asks for other response headers
//   3. get it                       7. a CORS preflight from https://www.ephapse.net
//   4. a signed upload, with the signed type and with another type
//   8. delete everything it made
//
// Steps 5 and 6 measure two things the design depends on, and print them:
//   "R2 enforces the signed size: yes/no"  (yes: R2_SIGN_LENGTH=1 may be set)
//   "R2 honours response overrides: yes/no"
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

await step(3, 'get it', async () => {
  const back = await blobs.getBlob(key);
  report(3, 'get it', back.equals(bytes), back.equals(bytes) ? '' : `${back.length} bytes that differ`);
});

await step(4, 'a signed upload with the signed type', async () => {
  const link = await blobs.signPut(newKey(), { type: 'application/pdf', disposition: 'inline', bytes: bytes.length, name: 'r2-check.pdf' });
  const right = await fetch(link.url, timed({ method: 'PUT', headers: link.headers, body: bytes }));
  report(4, 'a signed upload with the signed type', right.ok, `HTTP ${right.status}`);
  const wrong = await fetch(link.url, timed({ method: 'PUT', headers: { ...link.headers, 'content-type': 'text/plain' }, body: bytes }));
  report(4, 'a signed upload with another type is refused', wrong.status === 403, `HTTP ${wrong.status}`);
});

await step(5, 'a signed size', async () => {
  const before = process.env.R2_SIGN_LENGTH;
  process.env.R2_SIGN_LENGTH = '1';
  let exact;
  let longer;
  try {
    exact = await blobs.signPut(newKey(), { type: 'application/pdf', disposition: 'inline', bytes: bytes.length, name: 'r2-check.pdf' });
    longer = await blobs.signPut(newKey(), { type: 'application/pdf', disposition: 'inline', bytes: bytes.length, name: 'r2-check.pdf' });
  } finally {
    if (before === undefined) delete process.env.R2_SIGN_LENGTH;
    else process.env.R2_SIGN_LENGTH = before;
  }
  // A link that signs the size has to work for a body of that size, or signing it would break every upload.
  const fits = await fetch(exact.url, timed({ method: 'PUT', headers: exact.headers, body: bytes }));
  report(5, 'a signed upload of exactly its signed size', fits.ok, `HTTP ${fits.status}`);
  const over = await fetch(longer.url, timed({ method: 'PUT', headers: longer.headers, body: Buffer.concat([bytes, bytes]) }));
  report(5, 'a signed upload longer than its signed size was answered', over.status === 403 || over.ok, `HTTP ${over.status}`);
  const enforced = fits.ok && over.status === 403;
  console.log(`R2 enforces the signed size: ${enforced ? 'yes' : 'no'}`);
  console.log(
    enforced
      ? '      R2_SIGN_LENGTH=1 may be set, so an upload link carries the file\'s size.'
      : '      Leave R2_SIGN_LENGTH unset; the checks when an upload finishes are the guard.',
  );
});

await step(6, 'a signed download with response overrides', async () => {
  const url = await blobs.signGet(key, { download: true, name: 'r2-check-override.txt', type: 'text/plain' });
  const res = await fetch(url, timed({}));
  const body = Buffer.from(await res.arrayBuffer());
  report(6, 'a signed download returns the bytes', res.ok && body.equals(bytes), `HTTP ${res.status}`);
  const disposition = res.headers.get('content-disposition') || '';
  const honoured = disposition.startsWith('attachment') && disposition.includes('r2-check-override') && res.headers.get('content-type') === 'application/octet-stream';
  // Measured only on an answer that carried the object; a refusal says nothing about overrides.
  console.log(`R2 honours response overrides: ${res.ok ? (honoured ? 'yes' : 'no') : 'not measured'}`);
});

await step(7, 'a CORS preflight from the site', async () => {
  const objectUrl = `${blobs.objectStoreOrigin()}/${encodeURIComponent(process.env.R2_BUCKET.trim())}/${key}`;
  const res = await fetch(
    objectUrl,
    timed({ method: 'OPTIONS', headers: { Origin: SITE, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type,content-disposition' } }),
  );
  const origin = res.headers.get('access-control-allow-origin');
  const methods = (res.headers.get('access-control-allow-methods') || '').toUpperCase();
  const allowed = (res.headers.get('access-control-allow-headers') || '').toLowerCase();
  const gaps = [
    ...(origin === SITE || origin === '*' ? [] : ['the origin']),
    ...(/\bPUT\b/.test(methods) ? [] : ['PUT']),
    ...(['content-type', 'content-disposition'].every((h) => allowed.includes(h) || allowed.includes('*')) ? [] : ['content-type, content-disposition']),
  ];
  report(7, 'a CORS preflight from the site', res.ok && !gaps.length, res.ok && !gaps.length ? `HTTP ${res.status}` : `HTTP ${res.status}${gaps.length ? `; not allowed: ${gaps.join('; ')}` : ''}`);
});

await step(8, 'delete what it made', async () => {
  const { failed: left } = await blobs.removeBlobs(made);
  const still = [];
  for (const each of made) if ((await blobs.headBlob(each)) !== null) still.push(each);
  report(8, 'delete what it made', !left.length && !still.length, left.length || still.length ? `${Math.max(left.length, still.length)} left under r2-check/` : '');
});

console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
process.exit(failed ? 1 : 0);

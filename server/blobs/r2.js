import { AwsClient } from 'aws4fetch';
import { mapWithLimit } from '../util/parallel.js';
import { log } from '../util/trace.js';

// File bytes in object storage (owner, 2026-11-20; docs/superpowers/specs/2026-11-20-r2-file-storage-design.md):
// Cloudflare R2 through its S3 API, path-style (`/<bucket>/<key>`), region `auto`, signed with SigV4 by
// aws4fetch. This file is the transport and nothing else. server/blobs/index.js has already chosen
// the backend, checked the key and settled the stored type, so what reaches here is sent as it is.
//
// A failure becomes one of four errors, because those are the four things a caller can act on:
//   - BlobMissing:     the object is not there;
//   - BlobTooLarge:    it is bigger than the reader allowed, so it was not read;
//   - BlobChanged:     it is not the bytes the reader pinned with their ETag (412), so it was not read;
//   - BlobUnavailable: storage could not be asked, whether it refused, was down, timed out or was
//                      never reached.
// Each says a plain sentence that names no service (1.33.4). The status and the store's own code go
// to the log instead.

// A deadline for each call (plan, Global Constraints: a 20 s deadline for each object).
const DEADLINE_MS = 20_000;
// How long a signed upload link lasts (plan, Global Constraints).
const LINK_SECONDS = 300;
// A download link (plan, Global Constraints, amended 2026-11-22, Task 5 review M-1): signed at the start
// of the 300 s window it falls in and good for 600 s, so every link has between 300 and 600 s left,
// and the same file asked for twice in one window is the same link. Its answer may be kept for the
// window (READ_CACHE), so a browser that is sent to that link again reuses what it fetched.
const READ_WINDOW_MS = 300_000;
const READ_LINK_SECONDS = 600;
const READ_CACHE = 'private, max-age=300';
// Deletes in flight at once. A delete is free on R2 and a few hundred bytes each way, so eight at a
// time should get through a sweep's 2,000 keys without opening hundreds of sockets. How long that
// takes against R2 has not been measured: what holds the sweep to its 20 s is the caller's budget
// (`budgetMs` in the store's emptyBlobTrash, which hands over a few keys at a time and stops when it
// runs out), not this number.
const REMOVE_AT_ONCE = 8;

// What a person reads. Each is written as a `message:` so scripts/server-messages.js finds it for
// its Vietnamese (server/i18n/vi.js).
const WORDS = {
  missing: { message: 'This file is no longer in file storage.' },
  tooLarge: { message: 'This file is too large to read.' },
  changed: { message: 'This file changed after it was checked, so it was not read.' },
  unreachable: { message: 'File storage cannot be reached right now. Try again in a moment.' },
};

export class BlobMissing extends Error {
  constructor(message = WORDS.missing.message) {
    super(message);
    this.name = 'BlobMissing';
    this.status = 404;
    this.code = 'file_missing';
  }
}

export class BlobTooLarge extends Error {
  constructor(message = WORDS.tooLarge.message) {
    super(message);
    this.name = 'BlobTooLarge';
    this.status = 413;
    this.code = 'file_too_large';
  }
}

export class BlobChanged extends Error {
  constructor(message = WORDS.changed.message) {
    super(message);
    this.name = 'BlobChanged';
    this.status = 409;
    this.code = 'file_changed';
  }
}

export class BlobUnavailable extends Error {
  constructor(message = WORDS.unreachable.message) {
    super(message);
    this.name = 'BlobUnavailable';
    this.status = 503;
    this.code = 'storage_unavailable';
  }
}

// The file id's first 8 characters: the most of a key a log line may carry, and never the account.
function keyHint(key) {
  const parts = String(key).split('/');
  return parts.length === 4 && parts[0] === 'u' ? parts[2].slice(0, 8) : '';
}

// A client per call: it holds the deployment's credentials and nothing of any account's, and
// building one costs nothing next to the request it signs.
const clientOf = (c) =>
  new AwsClient({ accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, service: 's3', region: 'auto', retries: 0 });

// The signing time, from the clock the tests can move, or a time of the caller's (a window's start).
const amzDate = (c, at = c.now()) => new Date(at).toISOString().replace(/[:-]|\.\d{3}/g, '');

// Each segment encoded on its own, so a key's characters stay its own.
const objectUrl = (c, key) => new URL(`${c.endpoint}/${encodeURIComponent(c.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`);

export const unquote = (etag) => String(etag || '').replace(/^W\//, '').replace(/^"|"$/g, '');

// An ETag, unquoted: hex, with `-<parts>` for an object uploaded in parts. Anything else, the empty
// string included, is not one: as a pin it would read unpinned or carry a header to inject, and as a
// write's answer it is nothing a later read could be pinned to.
export const usableEtag = (tag) => /^[0-9A-Za-z-]{1,128}$/.test(String(tag ?? ''));

// The store refuses with a small XML body. Its <Code> is what tells a stale clock (ExpiredRequest)
// from a wrong secret (SignatureDoesNotMatch) from a bucket that is not there (NoSuchBucket).
async function codeOf(res) {
  try {
    return /<Code>([A-Za-z]{1,64})<\/Code>/.exec((await res.text()).slice(0, 4000))?.[1] || '';
  } catch {
    return '';
  }
}

// A refusal, an outage or a lost connection, for the log only. The caller decides whether it throws.
function noteFailure(op, key, status, code = '') {
  log.warn('object storage call failed', { op, status, ...(code ? { code } : {}), keyHint: keyHint(key) });
}

// What was said when no answer came: the deadline, or the network.
const unansweredStatus = (err) => (err?.name === 'TimeoutError' ? 'timeout' : 'network');

async function send(c, op, key, init = {}) {
  try {
    return await clientOf(c).fetch(objectUrl(c, key).toString(), {
      ...init,
      method: op,
      signal: AbortSignal.timeout(c.deadlineMs || DEADLINE_MS),
      aws: { datetime: amzDate(c) },
    });
  } catch (err) {
    noteFailure(op, key, unansweredStatus(err));
    throw new BlobUnavailable();
  }
}

// The object's ETag, which the store records and pins every later read to. An answer without a
// usable one is a write that cannot be checked, so it is a failure like any other (Task 1 review, m2):
// whoever wrote it never records the key, and its own clean-up removes what may have landed.
export async function putBlob(c, key, bytes, headers) {
  const res = await send(c, 'PUT', key, { body: bytes, headers });
  if (!res.ok) {
    noteFailure('PUT', key, res.status, await codeOf(res));
    throw new BlobUnavailable();
  }
  await res.body?.cancel();
  const etag = unquote(res.headers.get('etag'));
  if (!usableEtag(etag)) {
    log.warn('object storage answered a write with no usable ETag', { op: 'PUT', status: res.status, keyHint: keyHint(key) });
    throw new BlobUnavailable();
  }
  return { etag };
}

// The body, or null when it is over `maxBytes`, which every read gives (index.js refuses one that
// does not). Refused on the declared Content-Length before a byte is read; and counted while it is
// read, for an answer that declares none or declares the compressed size of a body that comes out
// larger. Either way the stream is cancelled, so the rest is never fetched.
async function boundedBody(res, maxBytes) {
  const declared = Number(res.headers.get('content-length'));
  if (res.headers.has('content-length') && declared > maxBytes) {
    await res.body?.cancel();
    return null;
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts, total);
}

// `maxBytes` bounds what is read; `etag` pins the read to the bytes that were checked (If-Match).
/** @param {any} c @param {string} key @param {{ maxBytes?: number, etag?: string }} [options] */
export async function getBlob(c, key, { maxBytes, etag } = {}) {
  const res = await send(c, 'GET', key, etag ? { headers: { 'if-match': `"${etag}"` } } : {});
  if (!res.ok) {
    const code = await codeOf(res);
    if (res.status === 412) {
      log.warn('object storage object is not the one pinned', { op: 'GET', status: 412, keyHint: keyHint(key) });
      throw new BlobChanged();
    }
    // A bucket that is not there is storage set up wrong, not one file gone.
    if (res.status === 404 && code !== 'NoSuchBucket') {
      log.warn('object storage has no such object', { op: 'GET', status: 404, keyHint: keyHint(key) });
      throw new BlobMissing();
    }
    noteFailure('GET', key, res.status, code);
    throw new BlobUnavailable();
  }
  let bytes;
  try {
    bytes = await boundedBody(res, maxBytes);
  } catch (err) {
    noteFailure('GET', key, unansweredStatus(err));
    throw new BlobUnavailable();
  }
  if (bytes === null) {
    log.warn('object storage object is over the size read', { op: 'GET', maxBytes, keyHint: keyHint(key) });
    throw new BlobTooLarge();
  }
  return bytes;
}

// Null when there is no such object. HEAD answers with no body, so a 404 for a misnamed bucket
// (NoSuchBucket) looks the same and is null too; getBlob can tell them apart, and does.
export async function headBlob(c, key) {
  const res = await send(c, 'HEAD', key);
  if (res.status === 404) return null;
  if (!res.ok) {
    noteFailure('HEAD', key, res.status);
    throw new BlobUnavailable();
  }
  return {
    bytes: Number(res.headers.get('content-length')),
    type: res.headers.get('content-type') || '',
    etag: unquote(res.headers.get('etag')),
  };
}

// One DELETE per key (free on R2), a few at a time. A key already gone counts as removed. Anything
// else that is not a success is logged and reported failed, never thrown, so whoever queued the key
// still holds it and the rest of the batch goes on.
export async function removeBlobs(c, keys) {
  const outcomes = await mapWithLimit(keys, REMOVE_AT_ONCE, async (key) => {
    let res;
    try {
      res = await send(c, 'DELETE', key);
    } catch {
      return false;
    }
    if (res.ok) {
      await res.body?.cancel();
      return true;
    }
    const code = await codeOf(res);
    if (res.status === 404 && code === 'NoSuchKey') return true;
    noteFailure('DELETE', key, res.status, code);
    return false;
  });
  return {
    removed: keys.filter((_, i) => outcomes[i]),
    failed: keys.filter((_, i) => !outcomes[i]),
  };
}

// A link signed in its query string.
//   - X-Amz-Expires goes on the URL first: aws4fetch writes 86400 (a day) for S3 when the URL has
//     none of its own.
//   - `allHeaders` makes it sign every header given, content-type and content-length among them,
//     which it otherwise leaves out.
//   - URLSearchParams writes a space as `+`, which S3 may read as a plus sign. The signature was
//     made over `%20`, so the query is rewritten to say that. A real plus is written `%2B`, so
//     every `+` left is a space.
//   - `at` and `seconds`: when it is signed and for how long; an upload now, for LINK_SECONDS.
async function signLink(c, key, method, { headers = {}, query = {}, at = c.now(), seconds = LINK_SECONDS } = {}) {
  const url = objectUrl(c, key);
  url.searchParams.set('X-Amz-Expires', String(seconds));
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  const request = await clientOf(c).sign(url.toString(), {
    method,
    headers,
    aws: { signQuery: true, allHeaders: true, datetime: amzDate(c, at) },
  });
  const signed = new URL(request.url);
  signed.search = signed.search.replace(/\+/g, '%20');
  return signed.toString();
}

// Signed now, for 300 s, and never handed out twice: each upload has a key of its own.
export const signPut = (c, key, headers) => signLink(c, key, 'PUT', { headers });

// Signed at its window's start (READ_WINDOW_MS), so one window gives one link for one object.
export const signGet = (c, key, query) =>
  signLink(c, key, 'GET', {
    query: { ...query, 'response-cache-control': READ_CACHE },
    at: Math.floor(c.now() / READ_WINDOW_MS) * READ_WINDOW_MS,
    seconds: READ_LINK_SECONDS,
  });

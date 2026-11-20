import { AwsClient } from 'aws4fetch';
import { mapWithLimit } from '../util/parallel.js';
import { log } from '../util/trace.js';

// File bytes in object storage (owner, 2026-11-20; docs/superpowers/specs/2026-11-20-r2-file-storage-design.md):
// Cloudflare R2 through its S3 API, path-style (`/<bucket>/<key>`), region `auto`, signed with SigV4 by
// aws4fetch. This file is the transport and nothing else. server/blobs/index.js has already chosen
// the backend, checked the key and settled the stored type, so what reaches here is sent as it is.
//
// Every failure becomes one of two errors, because a caller can act on only two things: the object
// is not there (BlobMissing), or storage could not be asked (BlobUnavailable), whether it refused, was
// down, timed out or was never reached. A person reads one sentence for all of the second kind, and
// it names no service (1.33.4); the status and the store's own code go to the log instead.

// A deadline for each call (plan, Global Constraints: a 20 s deadline for each object).
const DEADLINE_MS = 20_000;
// How long a signed link lasts (plan, Global Constraints).
const LINK_SECONDS = 300;
// Deletes in flight at once.
const REMOVE_AT_ONCE = 8;

// What a person reads. Each is written as a `message:` so scripts/server-messages.js finds it for
// its Vietnamese (server/i18n/vi.js).
const WORDS = {
  missing: { message: 'This file is no longer in file storage.' },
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

export class BlobUnavailable extends Error {
  constructor(message = WORDS.unreachable.message) {
    super(message);
    this.name = 'BlobUnavailable';
    this.status = 503;
    this.code = 'storage_unavailable';
  }
}

// The file id's first 8 characters: the most of a key a log line may carry, and never the account.
export function keyHint(key) {
  const parts = String(key).split('/');
  return parts.length === 4 && parts[0] === 'u' ? parts[2].slice(0, 8) : '';
}

// A client per call: it holds the deployment's credentials and nothing of any account's, and
// building one costs nothing next to the request it signs.
const clientOf = (c) =>
  new AwsClient({ accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, service: 's3', region: 'auto', retries: 0 });

// The signing time, from the clock the tests can move.
const amzDate = (c) => new Date(c.now()).toISOString().replace(/[:-]|\.\d{3}/g, '');

// Each segment encoded on its own, so a key's characters stay its own.
const objectUrl = (c, key) => new URL(`${c.endpoint}/${encodeURIComponent(c.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`);

const unquote = (etag) => String(etag || '').replace(/^W\//, '').replace(/^"|"$/g, '');

// The store refuses with a small XML body. Its <Code> is what tells a stale clock (ExpiredRequest)
// from a wrong secret (SignatureDoesNotMatch) from a bucket that is not there (NoSuchBucket).
async function codeOf(res) {
  try {
    return /<Code>([A-Za-z]{1,64})<\/Code>/.exec((await res.text()).slice(0, 4000))?.[1] || '';
  } catch {
    return '';
  }
}

function trouble(op, key, status, code = '') {
  log.warn('object storage call failed', { op, status, ...(code ? { code } : {}), keyHint: keyHint(key) });
  return new BlobUnavailable();
}

// A failure before any answer: the deadline, or the network.
const unanswered = (op, key, err) => trouble(op, key, err?.name === 'TimeoutError' ? 'timeout' : 'network');

async function send(c, op, key, init = {}) {
  try {
    return await clientOf(c).fetch(objectUrl(c, key).toString(), {
      ...init,
      method: op,
      signal: AbortSignal.timeout(DEADLINE_MS),
      aws: { datetime: amzDate(c) },
    });
  } catch (err) {
    throw unanswered(op, key, err);
  }
}

export async function putBlob(c, key, bytes, headers) {
  const res = await send(c, 'PUT', key, { body: bytes, headers });
  if (!res.ok) throw trouble('PUT', key, res.status, await codeOf(res));
  await res.body?.cancel();
  return { etag: unquote(res.headers.get('etag')) };
}

export async function getBlob(c, key) {
  const res = await send(c, 'GET', key);
  if (!res.ok) {
    const code = await codeOf(res);
    // A bucket that is not there is storage set up wrong, not one file gone.
    if (res.status === 404 && code !== 'NoSuchBucket') {
      log.warn('object storage has no such object', { op: 'GET', status: 404, keyHint: keyHint(key) });
      throw new BlobMissing();
    }
    throw trouble('GET', key, res.status, code);
  }
  try {
    return Buffer.from(await res.arrayBuffer());
  } catch (err) {
    throw unanswered('GET', key, err);
  }
}

export async function headBlob(c, key) {
  const res = await send(c, 'HEAD', key);
  if (res.status === 404) return null;
  if (!res.ok) throw trouble('HEAD', key, res.status);
  return {
    bytes: Number(res.headers.get('content-length')),
    type: res.headers.get('content-type') || '',
    etag: unquote(res.headers.get('etag')),
  };
}

// One DELETE per key (free on R2), a few at a time. A key already gone counts as removed; anything
// else that is not a success is reported failed, so whoever queued the key still holds it.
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
    trouble('DELETE', key, res.status, code);
    return false;
  });
  return {
    removed: keys.filter((_, i) => outcomes[i]),
    failed: keys.filter((_, i) => !outcomes[i]),
  };
}

// A link signed in its query string. X-Amz-Expires goes on the URL first: aws4fetch writes 86400
// (a day) for S3 when the URL has none of its own. `allHeaders` makes it sign every header given,
// content-type and content-length among them, which it otherwise leaves out.
async function signLink(c, key, method, { headers = {}, query = {} } = {}) {
  const url = objectUrl(c, key);
  url.searchParams.set('X-Amz-Expires', String(LINK_SECONDS));
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  const request = await clientOf(c).sign(url.toString(), {
    method,
    headers,
    aws: { signQuery: true, allHeaders: true, datetime: amzDate(c) },
  });
  return request.url;
}

export const signPut = (c, key, headers) => signLink(c, key, 'PUT', { headers });

export const signGet = (c, key, query) => signLink(c, key, 'GET', { query });

import crypto from 'node:crypto';
import { log } from '../util/trace.js';
import * as db from './db.js';
import * as r2 from './r2.js';

export { BlobMissing, BlobTooLarge, BlobChanged, BlobUnavailable } from './r2.js';

// Whether a failure is one of storage's own four, each a plain sentence with a status, which a route
// can answer with as it is.
export const isStorageError = (err) => [r2.BlobMissing, r2.BlobTooLarge, r2.BlobChanged, r2.BlobUnavailable].some((kind) => err instanceof kind);

// Where a file's bytes live (owner, 2026-11-20; docs/superpowers/specs/2026-11-20-r2-file-storage-design.md,
// plan docs/superpowers/plans/2026-11-20-r2-file-storage.md). The only module that knows.
//
//   - `r2` when all four settings below are present: Cloudflare R2, through ./r2.js.
//   - `db` otherwise: the bytes stay in the rows' `data` column, as before, and the store never
//     calls in here (./db.js refuses if it does).
//
// The settings are read on every call, not once at import. An instance serves many requests, and
// a deployment's settings are the only state this module needs.

const SETTINGS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'];

// The account id becomes one label of the endpoint's host name. Anything else (a dot, a slash, an
// `@`) would make the endpoint some other address, so such a value is treated as not set.
const ACCOUNT_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

// Test seams (`__testing` below); a deployment never sets them.
let endpointOverride = null;
let clock = () => Date.now();
let deadlineOverride = null;
// The incomplete setting last warned about, so a deployment says so once per instance, not once per file.
let warnedAbout = '';

const setting = (name) => String(process.env[name] ?? '').trim();

function storageSettings() {
  const missing = SETTINGS.filter((name) => !setting(name));
  if (missing.length === SETTINGS.length) return null;
  const invalid = !missing.includes('R2_ACCOUNT_ID') && !ACCOUNT_LABEL.test(setting('R2_ACCOUNT_ID')) ? ['R2_ACCOUNT_ID'] : [];
  if (missing.length || invalid.length) {
    const about = `${missing.join(',')}|${invalid.join(',')}`;
    if (about !== warnedAbout) {
      warnedAbout = about;
      // Names only, never a value.
      log.warn('object storage is not fully set, so files stay in the database', {
        ...(missing.length ? { missing } : {}),
        ...(invalid.length ? { invalid } : {}),
      });
    }
    return null;
  }
  return {
    endpoint: endpointOverride || `https://${setting('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
    bucket: setting('R2_BUCKET'),
    accessKeyId: setting('R2_ACCESS_KEY_ID'),
    secretAccessKey: setting('R2_SECRET_ACCESS_KEY'),
    now: clock,
    deadlineMs: deadlineOverride,
  };
}

export function blobBackend() {
  return storageSettings() ? 'r2' : 'db';
}

// The store's address, for the page policy (img-src, media-src, connect-src, frame-src), or null
// when files stay in the database.
export function objectStoreOrigin() {
  const c = storageSettings();
  return c ? new URL(c.endpoint).origin : null;
}

// ── keys ────────────────────────────────────────────────────────────────────────────────────────

// One path segment of a key. A `.` or `..` segment would be resolved away by the URL and reach
// another object, and a slash would change the key's shape.
function usableSegment(part) {
  const text = String(part ?? '');
  return (
    text !== '' &&
    text !== '.' &&
    text !== '..' &&
    text.length <= 200 &&
    ![...text].some((ch) => ch === '/' || ch === '\\' || ch.trim() === '' || ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
  );
}

// The only shapes a key may have: a file's (newBlobKey, its preview with `-thumb`) and the live
// check's. Anything else is refused before it becomes a path, so no caller can sign or read an
// object outside the app's own prefixes.
const KEY_SHAPES = [/^f\/[^/]+\/[0-9a-f-]{36}(?:-thumb)?$/, /^r2-check\/[0-9a-f-]{36}$/];

const usableKey = (key) =>
  typeof key === 'string' && key.length <= 1024 && KEY_SHAPES.some((shape) => shape.test(key)) && key.split('/').every(usableSegment);

function checkedKey(key) {
  if (!usableKey(key)) throw new Error('That is not a usable file storage key.');
  return key;
}

// `f/<file>/<write>`: a fresh write id every time, so a key is never reused and a rewrite never
// overwrites the bytes a version row still points at (plan, Global Constraints). No account id
// (final review M-3): a signed link handed to a share visitor carries its key, and an account id
// there would tie one owner's shares together. Whose file it is, the row's `user_id` says.
export function newBlobKey(attachmentId) {
  if (!usableSegment(attachmentId)) throw new Error('That is not a usable file storage key.');
  return `f/${attachmentId}/${crypto.randomUUID()}`;
}

// ── types ───────────────────────────────────────────────────────────────────────────────────────

// The download route's list of types safe to show inline (server/routes/files.js, INLINE_SAFE),
// copied rather than imported because the route keeps its copy inside the router. test/blobs.test.mjs
// reads both and fails when they differ.
export const INLINE_SAFE = /^(image\/(png|jpe?g|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)|application\/pdf|audio\/(mpeg|mp4|wav|x-wav|aac|ogg|opus|flac|webm)|video\/(mp4|webm|quicktime|mpeg|ogg))$/i;

// Types a browser would run. The app reads these and serves them under its own policy; they are
// never redirected to the store (plan, Global Constraints).
const RISKY = new Set(['text/html', 'application/xhtml+xml', 'image/svg+xml', 'text/javascript', 'application/javascript', 'text/css']);

// `Text/HTML; charset=utf-8` → `text/html`.
const essence = (mime) => String(mime ?? '').split(';')[0].trim().toLowerCase();

// An object is stored with its own type only when the download route would show that type inline;
// everything else is stored as a download, so a link to it can run nothing.
export function storedTypeOf(mime) {
  const type = essence(mime);
  return INLINE_SAFE.test(type) ? { type, disposition: 'inline' } : { type: 'application/octet-stream', disposition: 'attachment' };
}

export function isRiskyType(mime) {
  const type = essence(mime);
  return RISKY.has(type) || type.endsWith('/xml') || type.endsWith('+xml');
}

// A Content-Disposition value, the name per RFC 6266: an ASCII stand-in in `filename` and the real
// name, RFC 5987-encoded, in `filename*`. The routes that serve a file themselves write theirs with
// this too, so a name says the same whichever way its file comes (Task 5).
export function dispositionOf(kind, name) {
  const disposition = kind === 'inline' ? 'inline' : 'attachment';
  // Through UTF-8 and back, so a lone surrogate becomes U+FFFD instead of making encodeURIComponent throw.
  const text = Buffer.from(String(name ?? ''), 'utf8').toString('utf8');
  if (!text) return disposition;
  const ascii = text.replace(/[\\"]/g, '').replace(/[^ -~]/g, '_') || 'file';
  const encoded = encodeURIComponent(text).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

// The headers an object is written with. The type goes through storedTypeOf again and the stricter
// disposition wins, so no caller can store a type a browser would run, whatever it passed.
/** @param {{ type?: string, disposition?: string, name?: string }} [options] */
function writtenHeaders({ type, disposition, name } = {}) {
  const stored = storedTypeOf(type);
  const kind = stored.disposition === 'attachment' || disposition === 'attachment' ? 'attachment' : 'inline';
  return { 'content-type': stored.type, 'content-disposition': dispositionOf(kind, name) };
}

// ── the calls ───────────────────────────────────────────────────────────────────────────────────

/** @param {string} key @param {Uint8Array} bytes @param {{ type?: string, disposition?: string, name?: string }} [options] */
export async function putBlob(key, bytes, { type, disposition, name } = {}) {
  const c = storageSettings();
  if (!c) return db.putBlob();
  if (!(bytes instanceof Uint8Array)) throw new TypeError('File bytes must be a Buffer.');
  return r2.putBlob(c, checkedKey(key), bytes, writtenHeaders({ type, disposition, name }));
}

// The object's bytes, bounded and pinned (plan, Global Constraints, "Reads are bounded and pinned"):
//   - `maxBytes`, required: over it, BlobTooLarge, decided on the answer's Content-Length before the
//     body is read, and counted while it is read for an answer whose length says nothing true;
//   - `etag`: sent as If-Match, so bytes swapped after they were checked are BlobChanged, never read.
// A read with no limit is a call site that forgot one, so it fails loudly (Task 1 review, m1) rather
// than read whatever the store sends. An ETag given but empty once unquoted (`""`) is refused for the
// same reason (m2): it would have read the object unpinned.
/** @param {string} key @param {{ maxBytes?: number | null, etag?: string | null }} [options] */
export async function getBlob(key, { maxBytes, etag } = {}) {
  const c = storageSettings();
  if (!c) return db.getBlob();
  const at = checkedKey(key);
  if (maxBytes === undefined || maxBytes === null) throw new Error('A read from file storage needs a size limit.');
  if (!(Number.isSafeInteger(maxBytes) && maxBytes >= 0)) throw new TypeError('A size limit must be a whole number of bytes.');
  const pinned = etag !== undefined && etag !== null;
  const tag = pinned ? r2.unquote(etag) : '';
  if (pinned && !r2.usableEtag(tag)) throw new Error('That is not a usable ETag for a stored file.');
  return r2.getBlob(c, at, { maxBytes, etag: tag || undefined });
}

// An ETag as the store records it, unquoted; null when it is not one a later read could be pinned to
// (Task 2 review, M-2: a pending upload is never finished without one).
export function recordableEtag(value) {
  const tag = r2.unquote(value);
  return r2.usableEtag(tag) ? tag : null;
}

// `{ bytes, type, etag }`, or null when there is no such object. Null also covers a misnamed
// bucket: HEAD answers with no body, so its NoSuchBucket cannot be told from a missing object. A
// caller that must tell them apart reads with getBlob, which can.
export async function headBlob(key) {
  const c = storageSettings();
  if (!c) return db.headBlob();
  return r2.headBlob(c, checkedKey(key));
}

// `{ removed, failed }`. A key that is not there counts as removed. A key that is not usable is
// never sent and is reported failed, so whoever queued it still holds it.
export async function removeBlobs(keys) {
  const c = storageSettings();
  if (!c) return db.removeBlobs();
  const unique = [...new Set(Array.isArray(keys) ? keys : [])];
  const usable = unique.filter(usableKey);
  const done = usable.length ? await r2.removeBlobs(c, usable) : { removed: [], failed: [] };
  return { removed: done.removed, failed: [...done.failed, ...unique.filter((key) => !usableKey(key))] };
}

// A link the browser PUTs the file to, and the headers it must send with it. The type and the
// disposition are signed, so another of either is refused with 403.
//
// The declared size is signed too, by default (ruled 2026-11-20 after the Task 1 review). SigV4 binds
// every signed header, so a body of any other size cannot use the link, and each reuse of it within
// its 300 s carries at most the declared size. A browser sets Content-Length itself from the body
// and may not set it by hand, so it is signed but not among the headers handed back; a File of the
// declared size matches. R2_SIGN_LENGTH=0 leaves the size out, only for a store that the live check
// (scripts/r2-check.mjs) shows refusing correctly-sized signed uploads.
/** @param {string} key @param {{ type?: string, disposition?: string, bytes?: number, name?: string }} [options] */
export async function signPut(key, { type, disposition, bytes, name } = {}) {
  const c = storageSettings();
  if (!c) return db.signPut();
  const headers = writtenHeaders({ type, disposition, name });
  let signed = headers;
  if (setting('R2_SIGN_LENGTH') !== '0') {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('A signed upload needs its size in bytes.');
    signed = { ...headers, 'content-length': String(bytes) };
  }
  return { url: await r2.signPut(c, checkedKey(key), signed), headers };
}

// A link the browser fetches the file from. `download` makes it an attachment under `name`. With
// `type`, the link also forces that type's stored type and disposition, so it does not depend on
// the headers the object was written with. Without it, the object's own headers answer.
/** @param {string} key @param {{ download?: boolean, name?: string, type?: string }} [options] */
export async function signGet(key, { download = false, name, type } = {}) {
  const c = storageSettings();
  if (!c) return db.signGet();
  const query = {};
  if (type !== undefined) {
    const stored = storedTypeOf(type);
    query['response-content-type'] = stored.type;
    query['response-content-disposition'] = dispositionOf(stored.disposition, name);
  }
  if (download) query['response-content-disposition'] = dispositionOf('attachment', name);
  return r2.signGet(c, checkedKey(key), query);
}

export const __testing = {
  // Point the r2 backend at the stand-in (test/helpers/fakeR2.mjs) instead of the account's address.
  useEndpoint(url) {
    endpointOverride = url ? String(url).replace(/\/+$/, '') : null;
  },
  // The clock links are signed by, in milliseconds; no argument puts the real one back.
  useClock(fn) {
    clock = typeof fn === 'function' ? fn : () => Date.now();
  },
  // A shorter deadline per call than the real 20 s, so a hung call can be tested; no argument puts it back.
  useDeadline(ms) {
    deadlineOverride = Number.isFinite(ms) && ms > 0 ? ms : null;
  },
  reset() {
    endpointOverride = null;
    clock = () => Date.now();
    deadlineOverride = null;
    warnedAbout = '';
  },
};

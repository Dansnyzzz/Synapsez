// A stand-in for the object store (plan 2026-11-20-r2-file-storage, Task 1): a local HTTP server that
// speaks the few S3 calls Ephapse makes, and refuses what the app's own requests could get wrong.
//
// What it checks, on every request:
//   - SigV4, header-signed and query-signed alike, by signing the request again with aws4fetch's
//     AwsV4Signer and the same credentials. A wrong key, a changed signed header or another
//     Content-Type answers 403 SignatureDoesNotMatch.
//   - The credential's scope: service `s3`, region `auto`, and a date that is X-Amz-Date's date.
//     (R2 itself also accepts `us-east-1` and an empty region as aliases of `auto`; the app always
//     says `auto`, so this holds it to that.) A wrong scope answers 400, as S3 does.
//   - X-Amz-Expires between 1 and 604800 seconds (400), and a query-signed link's lapse: 403
//     ExpiredRequest after X-Amz-Expires seconds, with no CORS headers, as R2 answers.
//   - A header-signed request more than 15 minutes from the stand-in's clock: 403 RequestTimeTooSkewed.
//     A query-signed link is judged by its own X-Amz-Date and X-Amz-Expires only, as S3 judges one,
//     so a link signed at the start of its window (server/blobs/r2.js) is good for its whole life.
//   - A signed X-Amz-Content-Sha256 that is a hash has to be the body's.
// Query values are read with URLSearchParams, so a space may come as `%20` or `+`.
//
// Operations:
//   - PUT stores the object and answers `ETag: "<md5 hex>"`;
//   - GET honours response-content-type, response-content-disposition and response-cache-control,
//     streams its body in 64 KiB pieces, and stops when the reader goes away;
//   - GET and HEAD honour If-Match (412 PreconditionFailed when it differs);
//   - HEAD carries content-length, content-type and etag;
//   - DELETE answers 204, even for a key that is not there;
//   - OPTIONS is a CORS preflight, answered from the rules it was started with, in the shape a bucket's
//     CORS policy takes: { AllowedOrigins, AllowedMethods, AllowedHeaders, ExposeHeaders, MaxAgeSeconds }.
//
// Started with `refuseSignedSize`, it refuses every upload link that signs Content-Length, as a
// store that cannot honour a signed size would. Started with `ignoreCacheControl`, a GET leaves
// response-cache-control out of its answer, as a store that does not honour that one override would.
//
// For tests: the counters `puts`, `gets`, `heads` and `deletes` (every request of that kind that
// arrives, refused or not), `sentBytes` (GET body bytes handed to the socket) and `cutOff` (GETs whose
// reader left before the body ended). Also `failNext(op, status)` for an outage, `hangNext(op)` for a
// request that is never answered, `omitEtagNext()` for a PUT answered with no ETag, `onPut(fn)`,
// `corruptEtag(key)`, and `useBodyMode(mode)` for how a GET's body is sent:
//   - `'chunked'`: with no Content-Length, so a reader has nothing to judge the size by beforehand;
//   - `'gzip'`:    compressed, with Content-Length the compressed size, which a reader that
//                  decompresses may not trust as the size of what it gets;
//   - none:        as it is, with its own Content-Length (the default).
//
// What it does not do: list, multipart, DeleteObjects, or conditional writes.
//
//   const fake = await startFakeR2({ cors: [rule] });
//   fake.url, fake.objects (key → { body, type, disposition, etag }), await fake.close()

import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { AwsV4Signer } from 'aws4fetch';

const md5 = (bytes) => crypto.createHash('md5').update(bytes).digest('hex');
const SKEW_MS = 15 * 60_000;
const LONGEST_LINK_SECONDS = 604_800;
const PIECE = 64 * 1024;

function same(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// `20261120T093124Z` → milliseconds.
const fromAmzDate = (text) => Date.parse(String(text ?? '').replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'));

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Waits until the socket wants more, or the reader has gone.
const drained = (res) =>
  new Promise((resolve) => {
    const done = () => {
      res.off('drain', done);
      res.off('close', done);
      resolve(undefined);
    };
    res.on('drain', done);
    res.on('close', done);
  });

export async function startFakeR2({
  bucket = 'test-bucket',
  accessKeyId = 'test-access-key',
  secretAccessKey = 'test-secret-key',
  cors = [],
  now = () => Date.now(),
  // A store that refuses any upload link signing Content-Length, the case scripts/r2-check.mjs
  // must tell from a wrong secret before it advises R2_SIGN_LENGTH=0.
  refuseSignedSize = false,
  // A store that honours the type and disposition overrides but not response-cache-control, the case
  // scripts/r2-check.mjs reports on a line of its own (Task 5 re-review).
  ignoreCacheControl = false,
} = {}) {
  const objects = new Map();
  const counts = { PUT: 0, GET: 0, HEAD: 0, DELETE: 0, sentBytes: 0, cutOff: 0 };
  const outages = [];
  const hangs = [];
  const rules = Array.isArray(cors) ? cors : [cors];
  let clock = now;
  let putHook = null;
  let etagOmissions = 0;
  let bodyMode = null;

  const listed = (list, value, fold = (v) => v) => (list || []).some((item) => item === '*' || fold(item) === fold(value));
  const ruleFor = (origin, method, asked = []) =>
    origin
      ? rules.find(
          (rule) =>
            listed(rule.AllowedOrigins, origin) &&
            listed(rule.AllowedMethods, method, (m) => String(m).toUpperCase()) &&
            asked.every((header) => listed(rule.AllowedHeaders, header, (h) => String(h).toLowerCase())),
        )
      : undefined;

  // The headers an actual (not preflight) response carries for an origin a rule allows. A request
  // with no Origin (a plain <img>, a download) gets neither Access-Control-Allow-Origin nor Vary, as
  // S3 answers one: a browser that keeps that answer may hand it to a later CORS read of the same
  // link, which then fails (final review I-1; public/js/fresh-file.js is why the page never does).
  function allowOrigin(res, req) {
    const rule = ruleFor(req.headers.origin, req.method);
    if (!rule) return;
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
    if (rule.ExposeHeaders?.length) res.setHeader('Access-Control-Expose-Headers', rule.ExposeHeaders.join(', '));
    res.setHeader('Vary', 'Origin');
  }

  function refuse(res, req, status, code, { withCors = true } = {}) {
    if (withCors) allowOrigin(res, req);
    if (req.method === 'HEAD') {
      res.writeHead(status);
      return res.end();
    }
    res.writeHead(status, { 'Content-Type': 'application/xml' });
    res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);
  }

  function preflight(req, res) {
    const origin = req.headers.origin;
    const method = String(req.headers['access-control-request-method'] || '').toUpperCase();
    const asked = String(req.headers['access-control-request-headers'] || '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    const rule = method ? ruleFor(origin, method, asked) : undefined;
    if (!rule) return refuse(res, req, 403, 'AccessForbidden', { withCors: false });
    res.writeHead(200, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': rule.AllowedMethods.join(', '),
      ...(asked.length ? { 'Access-Control-Allow-Headers': asked.join(', ') } : {}),
      ...(rule.ExposeHeaders?.length ? { 'Access-Control-Expose-Headers': rule.ExposeHeaders.join(', ') } : {}),
      'Access-Control-Max-Age': String(rule.MaxAgeSeconds ?? 0),
      Vary: 'Origin, Access-Control-Request-Headers, Access-Control-Request-Method',
    });
    res.end();
  }

  // The values of the headers a request says it signed, as it sent them; one it did not send is
  // empty, which signs differently, as it would on the real store.
  const signedValues = (req, names) =>
    Object.fromEntries(names.filter((name) => name !== 'host').map((name) => [name, String(req.headers[name] ?? '')]));

  // `<key>/<yyyymmdd>/<region>/<service>/aws4_request` checked against the request's own date.
  // Null when it is in scope, otherwise why not.
  function outOfScope(credential, datetime) {
    const [key, day, region, service, terminal] = String(credential || '').split('/');
    if (!key || terminal !== 'aws4_request') return 'malformed credential';
    if (service !== 's3') return 'service';
    if (region !== 'auto') return 'region';
    if (day !== String(datetime).slice(0, 8)) return 'credential date';
    return null;
  }

  // Null when the request is genuine and current, otherwise [status, S3 error code].
  async function verify(req, url, body) {
    const query = url.searchParams;
    if (query.has('X-Amz-Signature')) {
      const credential = String(query.get('X-Amz-Credential') || '');
      const datetime = String(query.get('X-Amz-Date') || '');
      if (outOfScope(credential, datetime)) return [400, 'AuthorizationQueryParametersError'];
      const seconds = Number(query.get('X-Amz-Expires'));
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > LONGEST_LINK_SECONDS) return [400, 'AuthorizationQueryParametersError'];
      const [key, , region, service] = credential.split('/');
      const names = String(query.get('X-Amz-SignedHeaders') || '').split(';').filter(Boolean);
      const unsigned = new URL(url);
      unsigned.searchParams.delete('X-Amz-Signature');
      const signer = new AwsV4Signer({
        method: req.method,
        url: unsigned.toString(),
        headers: signedValues(req, names),
        accessKeyId: key,
        secretAccessKey,
        service,
        region,
        datetime,
        signQuery: true,
        allHeaders: true,
      });
      const genuine =
        key === accessKeyId &&
        query.get('X-Amz-Algorithm') === 'AWS4-HMAC-SHA256' &&
        signer.signedHeaders === names.join(';') &&
        same(await signer.signature(), query.get('X-Amz-Signature'));
      if (!genuine) return [403, 'SignatureDoesNotMatch'];
      const signedAt = fromAmzDate(datetime);
      if (!Number.isFinite(signedAt) || clock() > signedAt + seconds * 1000) return [403, 'ExpiredRequest'];
      if (refuseSignedSize && req.method === 'PUT' && names.includes('content-length')) return [403, 'SignatureDoesNotMatch'];
      return null;
    }

    const header = /^AWS4-HMAC-SHA256 Credential=([^,\s]+),\s*SignedHeaders=([^,\s]+),\s*Signature=([0-9a-f]+)$/.exec(String(req.headers.authorization || ''));
    if (!header) return [403, 'AccessDenied'];
    const datetime = String(req.headers['x-amz-date'] || '');
    if (outOfScope(header[1], datetime)) return [400, 'AuthorizationHeaderMalformed'];
    const [key, , region, service] = header[1].split('/');
    const names = header[2].split(';');
    const signer = new AwsV4Signer({
      method: req.method,
      url: url.toString(),
      headers: signedValues(req, names),
      accessKeyId: key,
      secretAccessKey,
      service,
      region,
      datetime,
      allHeaders: true,
    });
    const genuine = key === accessKeyId && signer.signedHeaders === header[2] && same(await signer.signature(), header[3]);
    if (!genuine) return [403, 'SignatureDoesNotMatch'];
    const signedAt = fromAmzDate(datetime);
    if (!Number.isFinite(signedAt) || Math.abs(clock() - signedAt) > SKEW_MS) return [403, 'RequestTimeTooSkewed'];
    // A body hash that was signed has to be the body's.
    const claimed = String(req.headers['x-amz-content-sha256'] || '');
    if (/^[0-9a-f]{64}$/.test(claimed) && claimed !== crypto.createHash('sha256').update(body).digest('hex')) return [400, 'XAmzContentSHA256Mismatch'];
    return null;
  }

  // If-Match: `*`, or a list of quoted (or bare) ETags, any of which may match.
  const matches = (header, etag) =>
    String(header)
      .split(',')
      .map((tag) => tag.trim().replace(/^W\//, '').replace(/^"|"$/g, ''))
      .some((tag) => tag === '*' || tag === etag);

  async function stream(res, body) {
    res.on('close', () => {
      if (!res.writableFinished) counts.cutOff += 1;
    });
    for (let at = 0; at < body.length; at += PIECE) {
      if (res.destroyed) return;
      const piece = body.subarray(at, at + PIECE);
      counts.sentBytes += piece.length;
      if (!res.write(piece)) await drained(res);
    }
    if (!res.destroyed) res.end();
  }

  async function handle(req, res) {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === 'OPTIONS') return preflight(req, res);
    const body = await readBody(req);
    const op = req.method;
    if (op in counts) counts[op] += 1;

    const hang = hangs.indexOf(op);
    if (hang >= 0) {
      hangs.splice(hang, 1);
      return; // never answered; the client's deadline, or close(), ends it
    }
    const outage = outages.findIndex((o) => o.op === op);
    if (outage >= 0) {
      const { status } = outages.splice(outage, 1)[0];
      return refuse(res, req, status, status === 503 ? 'ServiceUnavailable' : 'InternalError');
    }
    const wrong = await verify(req, url, body);
    if (wrong) return refuse(res, req, wrong[0], wrong[1], { withCors: wrong[1] !== 'ExpiredRequest' });

    const [, inBucket = '', ...rest] = url.pathname.split('/');
    if (decodeURIComponent(inBucket) !== bucket) return refuse(res, req, 404, 'NoSuchBucket');
    const key = decodeURIComponent(rest.join('/'));
    allowOrigin(res, req);

    if (op === 'PUT') {
      const object = {
        body,
        type: String(req.headers['content-type'] || 'application/octet-stream'),
        disposition: req.headers['content-disposition'] ? String(req.headers['content-disposition']) : null,
        etag: md5(body),
      };
      objects.set(key, object);
      if (putHook) await putHook({ key, ...object });
      if (etagOmissions > 0) {
        etagOmissions -= 1;
        res.writeHead(200);
        return res.end();
      }
      res.writeHead(200, { ETag: `"${objects.get(key)?.etag ?? object.etag}"` });
      return res.end();
    }
    const object = objects.get(key);
    if (op === 'GET' || op === 'HEAD') {
      if (!object) return refuse(res, req, 404, 'NoSuchKey');
      if (req.headers['if-match'] && !matches(req.headers['if-match'], object.etag)) return refuse(res, req, 412, 'PreconditionFailed');
      const disposition = (op === 'GET' && url.searchParams.get('response-content-disposition')) || object.disposition;
      const cacheControl = op === 'GET' && !ignoreCacheControl ? url.searchParams.get('response-cache-control') : null;
      // The body as this GET sends it (useBodyMode): compressed, or with no length said beforehand.
      const packed = op === 'GET' && bodyMode === 'gzip' ? zlib.gzipSync(object.body) : null;
      const sent = packed || object.body;
      res.writeHead(200, {
        'Content-Type': (op === 'GET' && url.searchParams.get('response-content-type')) || object.type,
        ...(op === 'GET' && bodyMode === 'chunked' ? {} : { 'Content-Length': String(sent.length) }),
        ...(packed ? { 'Content-Encoding': 'gzip' } : {}),
        ETag: `"${object.etag}"`,
        ...(disposition ? { 'Content-Disposition': disposition } : {}),
        ...(cacheControl ? { 'Cache-Control': cacheControl } : {}),
      });
      if (op === 'HEAD') return res.end();
      return stream(res, sent);
    }
    if (op === 'DELETE') {
      objects.delete(key);
      res.writeHead(204);
      return res.end();
    }
    return refuse(res, req, 501, 'NotImplemented');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(String(err?.message || err));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());

  return {
    url: `http://127.0.0.1:${address.port}`,
    bucket,
    accessKeyId,
    secretAccessKey,
    objects,
    get puts() {
      return counts.PUT;
    },
    get gets() {
      return counts.GET;
    },
    get heads() {
      return counts.HEAD;
    },
    get deletes() {
      return counts.DELETE;
    },
    get sentBytes() {
      return counts.sentBytes;
    },
    get cutOff() {
      return counts.cutOff;
    },
    // The next request of this kind ('PUT', 'GET', 'HEAD' or 'DELETE') answers this status.
    failNext(op, status = 503) {
      outages.push({ op: String(op).toUpperCase(), status });
    },
    // The next request of this kind is read and never answered.
    hangNext(op) {
      hangs.push(String(op).toUpperCase());
    },
    // The next PUT is stored and answered 200 with no ETag header at all.
    omitEtagNext() {
      etagOmissions += 1;
    },
    // How every GET's body is sent from now on: 'chunked', 'gzip', or no argument for as it is.
    useBodyMode(mode) {
      bodyMode = mode === 'chunked' || mode === 'gzip' ? mode : null;
    },
    // Called with { key, body, type, disposition, etag } after a PUT is stored and before it is
    // answered; awaited. The answer's ETag is the object's after the hook. No argument removes it.
    onPut(fn) {
      putHook = typeof fn === 'function' ? fn : null;
    },
    // The object's ETag no longer matches its bytes, as a store that corrupted it would answer.
    corruptEtag(key) {
      const object = objects.get(key);
      if (!object) throw new Error(`The stand-in has no object at ${key}.`);
      object.etag = md5(Buffer.concat([object.body, Buffer.from('\0corrupted')]));
    },
    // The time links and request dates are judged against, in milliseconds; no argument puts the real clock back.
    useClock(fn) {
      clock = typeof fn === 'function' ? fn : now;
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve(undefined));
        server.closeAllConnections();
      });
    },
  };
}

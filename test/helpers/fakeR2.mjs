// A stand-in for the object store (plan 2026-11-20-r2-file-storage, Task 1): a local HTTP server that
// speaks the few S3 calls Ephapse makes, and is strict where the real one is strict, so a suite run
// against it is refused what production would refuse.
//
//   - SigV4 is checked on every request, header-signed and query-signed alike, by signing the request
//     again with aws4fetch's AwsV4Signer and the same credentials. A wrong key, a changed signed header
//     or another Content-Type answers 403 SignatureDoesNotMatch.
//   - A query-signed link lapses X-Amz-Expires seconds after its X-Amz-Date, on a clock the test can
//     move (`useClock`). Lapsed answers 403 ExpiredRequest with no CORS headers, as R2 does.
//   - PUT stores and answers `ETag: "<md5 hex>"`; GET honours response-content-type and
//     response-content-disposition; HEAD carries content-length, content-type and etag; DELETE answers
//     204, even for a key that is not there.
//   - OPTIONS is a CORS preflight, answered from the rules it was started with, in the shape a bucket's
//     CORS policy takes: { AllowedOrigins, AllowedMethods, AllowedHeaders, ExposeHeaders, MaxAgeSeconds }.
//   - Counters (`puts`, `gets`, `heads`, `deletes`) count every request of that kind that arrives,
//     refused or not; `failNext(op, status)` makes the next one of that kind fail, for an outage.
//
// What it does not do: list, multipart, DeleteObjects, or the 15-minute clock-skew check on
// header-signed requests.
//
//   const fake = await startFakeR2({ cors: [rule] });
//   fake.url, fake.objects (key → { body, type, disposition, etag }), await fake.close()

import http from 'node:http';
import crypto from 'node:crypto';
import { AwsV4Signer } from 'aws4fetch';

const md5 = (bytes) => crypto.createHash('md5').update(bytes).digest('hex');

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

export async function startFakeR2({
  bucket = 'test-bucket',
  accessKeyId = 'test-access-key',
  secretAccessKey = 'test-secret-key',
  cors = [],
  now = () => Date.now(),
} = {}) {
  const objects = new Map();
  const counts = { PUT: 0, GET: 0, HEAD: 0, DELETE: 0 };
  const outages = [];
  const rules = Array.isArray(cors) ? cors : [cors];
  let clock = now;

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

  // The headers an actual (not preflight) response carries for an origin a rule allows.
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

  // Null when the request is genuine and current, otherwise the S3 error code to answer with.
  async function verify(req, url, body) {
    const query = url.searchParams;
    if (query.has('X-Amz-Signature')) {
      const [key, , region, service] = String(query.get('X-Amz-Credential') || '').split('/');
      const names = String(query.get('X-Amz-SignedHeaders') || '').split(';').filter(Boolean);
      const datetime = String(query.get('X-Amz-Date') || '');
      const unsigned = new URL(url);
      unsigned.searchParams.delete('X-Amz-Signature');
      const signer = new AwsV4Signer({
        method: req.method,
        url: unsigned.toString(),
        headers: signedValues(req, names),
        accessKeyId: key || '-',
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
      if (!genuine) return 'SignatureDoesNotMatch';
      const signedAt = fromAmzDate(datetime);
      const seconds = Number(query.get('X-Amz-Expires'));
      if (!Number.isFinite(signedAt) || !Number.isFinite(seconds) || clock() > signedAt + seconds * 1000) return 'ExpiredRequest';
      return null;
    }

    const header = /^AWS4-HMAC-SHA256 Credential=([^,\s]+),\s*SignedHeaders=([^,\s]+),\s*Signature=([0-9a-f]+)$/.exec(String(req.headers.authorization || ''));
    if (!header) return 'AccessDenied';
    const [key, , region, service] = header[1].split('/');
    const names = header[2].split(';');
    const signer = new AwsV4Signer({
      method: req.method,
      url: url.toString(),
      headers: signedValues(req, names),
      accessKeyId: key || '-',
      secretAccessKey,
      service,
      region,
      datetime: String(req.headers['x-amz-date'] || ''),
      allHeaders: true,
    });
    const genuine = key === accessKeyId && signer.signedHeaders === header[2] && same(await signer.signature(), header[3]);
    if (!genuine) return 'SignatureDoesNotMatch';
    // A body hash that was signed has to be the body's.
    const claimed = String(req.headers['x-amz-content-sha256'] || '');
    if (/^[0-9a-f]{64}$/.test(claimed) && claimed !== crypto.createHash('sha256').update(body).digest('hex')) return 'XAmzContentSHA256Mismatch';
    return null;
  }

  async function handle(req, res) {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === 'OPTIONS') return preflight(req, res);
    const body = await readBody(req);
    const op = req.method;
    if (op in counts) counts[op] += 1;

    const outage = outages.findIndex((o) => o.op === op);
    if (outage >= 0) {
      const { status } = outages.splice(outage, 1)[0];
      return refuse(res, req, status, status === 503 ? 'ServiceUnavailable' : 'InternalError');
    }
    const wrong = await verify(req, url, body);
    if (wrong) return refuse(res, req, 403, wrong, { withCors: wrong !== 'ExpiredRequest' });

    const [, inBucket = '', ...rest] = url.pathname.split('/');
    if (decodeURIComponent(inBucket) !== bucket) return refuse(res, req, 404, 'NoSuchBucket');
    const key = decodeURIComponent(rest.join('/'));
    allowOrigin(res, req);

    if (op === 'PUT') {
      const etag = md5(body);
      objects.set(key, {
        body,
        type: String(req.headers['content-type'] || 'application/octet-stream'),
        disposition: req.headers['content-disposition'] ? String(req.headers['content-disposition']) : null,
        etag,
      });
      res.writeHead(200, { ETag: `"${etag}"` });
      return res.end();
    }
    const object = objects.get(key);
    if (op === 'GET' || op === 'HEAD') {
      if (!object) return refuse(res, req, 404, 'NoSuchKey');
      const disposition = (op === 'GET' && url.searchParams.get('response-content-disposition')) || object.disposition;
      res.writeHead(200, {
        'Content-Type': (op === 'GET' && url.searchParams.get('response-content-type')) || object.type,
        'Content-Length': String(object.body.length),
        ETag: `"${object.etag}"`,
        ...(disposition ? { 'Content-Disposition': disposition } : {}),
      });
      return res.end(op === 'GET' ? object.body : undefined);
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
    // The next request of this kind ('PUT', 'GET', 'HEAD' or 'DELETE') answers this status.
    failNext(op, status = 503) {
      outages.push({ op: String(op).toUpperCase(), status });
    },
    // The time links are judged against, in milliseconds; no argument puts the real clock back.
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

import { objectStoreOrigin } from './blobs/index.js';

/**
 * The response headers every page and every API answer carries — one list.
 *
 * Express sets them on everything it serves. On Vercel, though, Express never
 * sees the frontend: `public/` is served straight from the CDN, so the page
 * that matters most — the app itself — went out with no Content-Security-
 * Policy, no frame-ancestors (so it could be framed for clickjacking), no
 * Referrer-Policy and no Permissions-Policy. `vercel.json` now declares the same
 * headers for every non-API path, and `test/deploy.test.mjs` fails if the two
 * lists ever differ, because a policy that is strict on a laptop and absent in
 * production is the kind of gap nobody sees until it is used.
 *
 * The app has no build step and one third-party script — Google's loader for
 * the Drive Picker, the only way Google lets a person choose files for the
 * free `drive.file` scope (owner, 2026-11-18) — so a strict policy costs little
 * here and closes the usual holes: an injected `<script>` has nowhere else to
 * load from, the page cannot be framed, and a URL is never leaked to another
 * origin through the referrer.
 *
 * `'unsafe-inline'` covers the inline `style=` attributes the UI sets for
 * layout measurements; script-src has no such escape hatch, which is the half
 * that matters.
 */
// `store` is the address of the object store a deployment keeps files in, or null where they stay in
// the database (plan 2026-11-20-r2-file-storage, Task 5). A file's bytes come from there through a
// signed link (a picture, a PDF in its frame, a recording) and the browser sends them there, so it
// joins img-src, frame-src and connect-src, and media gets a directive of its own, which otherwise
// falls back to default-src. Nothing else changes with it.
function pagePolicy(store) {
  const and = (sources) => (store ? `${sources} ${store}` : sources);
  return [
    "default-src 'self'",
    // Google's loader for the Drive Picker (gapi); and the check that a guest is a person, Cloudflare Turnstile, whose
    // script must come from its own origin (1.36.0, Task 8). Nothing else from elsewhere.
    "script-src 'self' https://apis.google.com https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    // The cloud browser's live screen streams from the account's own machine, at
    // an address E2B gives it under e2b.app, or Vercel under vercel.run.
    `img-src ${and("'self' data: blob: https://*.e2b.app https://*.vercel.run https://qr.sepay.vn")}`,
    ...(store ? [`media-src 'self' ${store}`] : []),
    "font-src 'self'",
    // A YouTube link in a reply plays in place, from the no-cookie domain only;
    // the Drive Picker opens in a frame of Google's; Turnstile draws its widget in a frame of its own origin.
    `frame-src ${and("'self' https://www.youtube-nocookie.com https://docs.google.com https://challenges.cloudflare.com")}`,
    // The cloud browser's live screen and a person's gestures, over one socket
    // straight to the account's machine — never through this app's server.
    // And a big file's way straight to the account's machine, on a link signed for one path (routes/files.js).
    `connect-src ${and("'self' https://*.e2b.app wss://*.e2b.app wss://*.vercel.run")}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
}

// The policy with files in the database: the text it has always had, which the tests compare with.
export const CONTENT_SECURITY_POLICY = pagePolicy(null);

// The policy this deployment's pages go out under now, with its store's address when it has one.
// Read on every call, as the store's settings are: nothing about it is kept between requests.
export function contentSecurityPolicy(store = objectStoreOrigin()) {
  return pagePolicy(store);
}

/** Every header but HSTS, which only belongs on a response that came over TLS. */
export const SECURITY_HEADERS = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=(), interest-cohort=()',
};

// The same headers, with the policy as it stands now: what Express sends with every answer.
export function securityHeaders() {
  return { ...SECURITY_HEADERS, 'Content-Security-Policy': contentSecurityPolicy() };
}

// What the CDN sends with the page on a deployment (vercel.json, which test/deploy.test.mjs keeps
// equal to this). It cannot read a setting, so it names every address an account's store can have,
// `https://<account id>.r2.cloudflarestorage.com` (server/blobs/index.js): a deployment with files in
// the database is allowed a host it never uses, and one with a store reaches it.
export const STORE_HOSTS = 'https://*.r2.cloudflarestorage.com';
// A ruled deviation: plan 2026-11-20-r2-file-storage, Global Constraints, "Stored type" (2026-11-22, Task 5 review, concern 1).
export const CDN_SECURITY_HEADERS = { ...SECURITY_HEADERS, 'Content-Security-Policy': pagePolicy(STORE_HOSTS) };

/**
 * Two years, every subdomain, and eligible for the browsers' preload list (owner,
 * 2026-11-09: the site's visitors must always reach the real one). Over HTTPS only, a
 * browser that has seen it never again tries the address in the clear, so a spoofed
 * DNS answer or a café's hijacking proxy has no plain-text page to hand back, and a
 * certificate it cannot get for this name stops it. `preload` lets the owner submit a
 * custom domain at hstspreload.org — a step that is slow to undo, so it is theirs; a
 * `.app` address (the old platform address was one) is preloaded by its top-level domain
 * already, whereas `www.ephapse.net` is not, so it only gets there by that submission.
 */
export const HSTS = 'max-age=63072000; includeSubDomains; preload';

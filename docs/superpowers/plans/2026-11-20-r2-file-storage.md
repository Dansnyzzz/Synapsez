# Files move from the database to object storage (R2): implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ephapse keeps every file's bytes in Cloudflare R2 instead of base64 in Postgres. Browsers upload and download through short-lived signed links. Files already in the database move over by themselves. One file can now be 25 MB.

**Architecture:**
- `server/blobs/` is the only code that knows where bytes live. It has two backends:
  - `r2`, used when four settings are present;
  - `db`, today's base64 columns, for local runs, tests, PGlite and self-hosters.
- The store's file methods keep their shape. A trigger queues the key of every deleted row, so no deletion path leaves an object behind.
- The routes hand out signed links. Risky types (HTML, SVG, scripts) are still served by the server under its own policy.

**Tech stack:**
- Node 22 and Express on Vercel, with Postgres or PGlite through `server/store/pg.js`;
- `aws4fetch` 1.0.20 for SigV4 signing (new dependency);
- the repo's hand-rolled test harness;
- Playwright UI suites;
- a local stand-in R2 for tests.

**Spec:** `docs/superpowers/specs/2026-11-20-r2-file-storage-design.md`, approved by the owner on 2026-11-20. Read it once; this plan pins what it left open.

## Global Constraints

**The owner's decisions (2026-11-20), verbatim from the spec:**
- **Direct upload and download** through short-lived signed links the server hands out after checking the account.
- **No deployment-wide ceiling.** R2 bills past its free 10 GB; this is a deliberate exception to `FREE_TIER_ONLY` for storage.
- **Room per account is unchanged:** Free 0.5 GB, Plus 3, Pro 5, Max 10. The over-limit price, 1,000đ/GB-month, is unchanged.
- **Files already in the database move automatically** in the daily run, **plus a command** that moves them all.
- **The largest file kept in a conversation is 25 MB** (`25 * 1024 * 1024` bytes). Bigger files still go only to the cloud computer.

**Which data goes where (owner, 2026-11-20).** "tôi muốn luôn các data files của supabase tự động chuyển qua hết R2 để hợp nhất luôn … cũng như tối ưu lại storage supabase … supabase với R2 thì cái data nào tốt cho cái nào thì cho provider đó giữ (tùy bạn) miễn sao tối ưu the best storage project". The allocation:
- **R2:** file bytes (`attachments.data`, `attachment_versions.data`) and preview pictures (`attachments.thumb`, `project_files.thumb`).
- **Postgres:** everything queried, searched or rewritten every few seconds: rows and metadata, `project_files.text`, `vision_text`, `doc_chunks`, `skills.files`, `screens.frame`, `user_settings`.
- **After the move**, compact the file tables once (`VACUUM (FULL, ANALYZE)` on `attachments`, `attachment_versions`, `project_files`) and report table sizes.

**Settings:** `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`.
- With all four set, the backend is `r2`. Otherwise it is `db`.
- Some but not all set: log one warning that names the missing variables, never a value, then use `db`.
- **Endpoint:** `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, path-style (`/<bucket>/<key>`), service `s3`, region `auto`.
- Tests point the backend at the stand-in through `blobs.__testing.useEndpoint(url)`, never through an env var.

**Keys:** `u/<userId>/<attachmentId>/<writeId>`, where `writeId` is a fresh `crypto.randomUUID()` for every write.
- **Amended 2026-11-23 (final review M-3):** keys become `f/<attachmentId>/<writeId>`, or `…-thumb` for previews, with **no account id**. Signed links given to anonymous share visitors carried the owner's account id, which linked one owner's shares together. The attachment id is already visible in shared-conversation addresses. Ownership is enforced by the row's `user_id`, never by the key. `r2-check/<uuid>` is unchanged. No production data is keyed yet, so this costs nothing now.
- **A refinement of the spec's `u/<userId>/<fileId>` and `…/v<revision>`:** a rewrite puts the new bytes at a new key and hands the old key to the version row, so nothing is copied and nothing is overwritten in place.
- A key is never reused.

**Signed links:**
- They last 300 s (`X-Amz-Expires=300`) and carry `Cache-Control: private, no-store` on the redirect.
  - **Amended 2026-11-22 (Task 5 review, M-1):** a download link is signed at the time rounded down to a 300 s window, with `X-Amz-Expires=600` and `response-cache-control: private, max-age=300`. Within one window the browser reuses one link and its response, and every link is valid for between 300 and 600 s. The redirect itself stays `no-store`.
  - **Audio and video** keep this lifetime. The player re-requests `/api/attachments/:id` once on its first `error`, then restores `currentTime` (Task 5 review, concern 3).
- A signed PUT signs `content-type`, `content-disposition` and **`content-length` by default** (`allHeaders: true`). That is ruled 2026-11-20 after the Task 1 review (I1).
  - SigV4 binds every signed header, so a body of another size cannot use the link. Each reuse of a link within its 300 s is therefore capped at the declared size.
  - `R2_SIGN_LENGTH=0` turns it off, only if the owner's live check shows R2 refuses correctly-sized signed uploads.
- **Reads are bounded and pinned.**
  - `getBlob(key, { maxBytes, etag })` refuses when the response's `content-length` exceeds `maxBytes`, before reading the body (`BlobTooLarge`, status 413, code `file_too_large`).
  - It sends `If-Match: "<etag>"` when given, so bytes swapped after they were checked come back as 412 (`BlobChanged`, status 409, code `file_changed`).
  - The store records each object's ETag (`blob_etag`, Task 2) and passes it with `maxBytes = maxAttachmentBytes()` on every read. Previews are read with `maxBytes: 200_000`.

**Stored type:**
- An object is stored with its own type only when it matches the download route's `INLINE_SAFE` (`server/routes/files.js:134`). Everything else is stored as `application/octet-stream` with `content-disposition: attachment`.
- **Risky types are never redirected to be viewed; the server reads and serves them** (amended 2026-11-22, Task 5 review I-1): `text/html`, `application/xhtml+xml`, `image/svg+xml`, any `*/xml` or `*+xml`, `text/javascript`, `application/javascript`, `text/css`.
  - A **download** (`?download=1`) of a risky type is redirected. Storage keeps it as `application/octet-stream` with `attachment`, and `signGet(…, { download: true, type })` forces both, so nothing renders or runs, and nothing reaches the app's origin. This lets a large XML or SVG be downloaded past Vercel's 4.5 MB response limit.
  - **The CDN copy of the policy** (`vercel.json`) carries `https://*.r2.cloudflarestorage.com` for every deployment. It is a ruled deviation (2026-11-22, Task 5 review, concern 1), because `vercel.json` cannot read a setting. It matches the existing `*.e2b.app` and `*.vercel.run` entries, and the account host is visible in every redirect anyway. Express still sends the exact origin, and with `db` its policy is today's text.
  - **The public share routes** (`/api/share/:token` and the shared-conversation file route) get a per-address limit: 600 file reads a minute (`share-read`), with previews counted apart at 3,000 a minute (`share-thumb`). Amended 2026-11-22 after the Task 5 re-review; the first ruling was 120.
  - **Deploy order (ruled 2026-11-22, Task 6 review I-1):** the four R2 settings go on Vercel **before** 1.35.0 reaches production, so the privacy notice is true from its first moment. 1.35.0 is never pushed to `main` without them.
  - **Bucket location:** Automatic, the owner's choice on 2026-11-22. It replaces the spec's Asia-Pacific hint.
  - **No rollback past 1.35.0 once a file is in R2 (final review I-5).** 1.34.0 cannot read `data`-less rows, and unsetting any of the four settings on 1.35.0 has the same effect. Fix forward. The four settings go on Vercel **Production only**: Preview deployments keep the `db` backend, and so avoid CORS for their `*.vercel.app` origins.
  - **The trash keeps a key at least one hour** before deleting it (final review M-1).
  - **Storage errors anywhere** reach the person as the storage sentence: the error middleware maps `isStorageError` (final review I-6).

**Limits:**
- 25 MB per file;
- at most 6 pending uploads per account at once;
- 60 upload links an hour per account (the `rate_limits` table, as other routes use it);
- a pending upload expires after 15 min (`pending_until`).

**Reads:** a batch read fetches at most 4 objects at once, with a 20 s deadline each.

**Daily run:**
- empty the trash with a 20 s budget, inside `sweep()`;
- move old files with `budgetBytes: 200_000_000` and `budgetMs: min(120_000, remaining())`, as the last step of `runHeartbeat`.

**Schema:** 54 (`SCHEMA_VERSION` in `server/store/pg.js`).

**Wording:**
- A person who hits a storage failure reads "File storage cannot be reached right now. Try again in a moment." (vi: "Không truy cập được kho tệp lúc này. Hãy thử lại sau ít phút.").
- **Nothing a person or a model reads names R2, Cloudflare or the bucket** (1.33.4). `test/confidential.test.mjs` must stay green. The admin storage report, logs and `public/privacy.html` may name it.

**Release:** 1.35.0.
- `package.json`, `CHANGELOG.md` and `public/changelog.json` (vi and en, arrays of the same length).
- Notes say only what shipped. The move to R2 waits on the owner's setup; say so.

**Repo rules:**
- Never read, edit or stage `.env` or `.env.example`. No `git stash`. Stage by explicit path.
- Never stage `.claude/`, `.vscode/` or `Exa Deep Research-3.4.1-v1/`.
- Every `new Error('…')` text and every person-visible server sentence has a `server/i18n/vi.js` entry. Every new browser string goes in both `public/js/locales/en.js` and `vi.js`.
- CODE-039 is at its ceiling of 93 doc blocks: use `//` comments, and never put a `/** */` straight after another.
- LF in git; this machine checks out CRLF. Check every changed file for mixed endings or a lone CR with Node before committing.
- Typecheck stays within baseline (ceiling 269), and lint is clean.
- Never run `npm run gate`, the full `npm test`, `test/system.test.mjs` or the full `npm run test:ui`; the controller runs them. A task may run single `ui-*` files only when its brief says so.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, or your own model's name.

---

### Task 1: The blob store, the stand-in R2, and the live check

**Files:**
- Create:
  - `server/blobs/index.js` (backend choice and the public API);
  - `server/blobs/r2.js`;
  - `server/blobs/db.js`;
  - `test/helpers/fakeR2.mjs`;
  - `test/blobs.test.mjs`;
  - `scripts/r2-check.mjs`.
- Modify:
  - `package.json`: `aws4fetch` 1.0.20 in `dependencies`; `test/blobs.test.mjs` in the `test` chain after `storage-quota`;
  - `package-lock.json`;
  - `server/i18n/vi.js`.

**Interfaces (produced, used by every later task):**
```js
// server/blobs/index.js
export function blobBackend()            // 'r2' | 'db'
export function objectStoreOrigin()      // 'https://<account>.r2.cloudflarestorage.com' | null
export async function putBlob(key, bytes /* Buffer */, { type, disposition }) // -> { etag }  (r2 only)
export async function getBlob(key)       // -> Buffer; throws BlobMissing | BlobUnavailable
export async function headBlob(key)      // -> { bytes, type, etag } | null
export async function removeBlobs(keys)  // -> { removed: string[], failed: string[] }  (missing = removed)
export async function signPut(key, { type, disposition, bytes }) // -> { url, headers }
export async function signGet(key, { download, name })           // -> url
export function newBlobKey(userId, attachmentId) // -> `u/${userId}/${attachmentId}/${crypto.randomUUID()}`
export function storedTypeOf(mime)       // -> { type, disposition: 'inline'|'attachment' } per the stored-type rule
export function isRiskyType(mime)        // -> boolean, per the risky list
export class BlobMissing extends Error {}
export class BlobUnavailable extends Error {}  // message: the wording sentence above
export const __testing = { useEndpoint(url) {}, useClock(fn) {}, reset() {} };
```
- `db.js` has no blob calls of its own. With backend `db`, `putBlob` and the others throw. The store keeps bytes in `data` and never calls them. `signPut` and `signGet` throw a plain `Error('Signed links need object storage.')`.

- [ ] **Step 1: Write the stand-in R2 (`test/helpers/fakeR2.mjs`).**
  - It is an `http.createServer` on port 0. Objects are kept in a `Map` of key to `{ body, type, disposition, etag }`.
  - **It verifies SigV4** for both header-signed and query-signed requests. Recompute the signature with `aws4fetch`'s `AwsV4Signer` and the same credentials and compare, so a wrong key, a changed signed header or a different `Content-Type` answers 403 `SignatureDoesNotMatch`.
  - **It enforces `X-Amz-Expires`** against an injectable clock (403 `ExpiredRequest`, with no CORS headers, as R2 does).
  - **Operations:**
    - PUT stores the object, and returns `ETag: "<md5 hex>"`.
    - GET honours `response-content-type` / `response-content-disposition`.
    - HEAD returns `content-length`, `content-type` and `etag`.
    - DELETE returns 204, even for a missing key.
    - OPTIONS preflight answers per a CORS rule passed in: allowed origins, methods, headers, and `ETag` exposed.
  - **Counters** for tests: `puts`, `gets`, `heads`, `deletes`. Also `failNext(op, status)` to simulate an outage.
- [ ] **Step 2: Write `test/blobs.test.mjs`, failing.**
  - **Backend choice:**
    - none set → `db`;
    - all four → `r2`;
    - three set → `db` and one warning that names the missing variable and contains no value. Capture the log.
  - **A round trip against the stand-in:** `putBlob` then `headBlob` (size, type, ETag equal to the md5 of the bytes) then `getBlob` (bytes equal) then `removeBlobs` (gone), then `removeBlobs` on a missing key, which counts as removed.
  - `getBlob` on a missing key throws `BlobMissing`. A 503 throws `BlobUnavailable` with the wording sentence, and no vendor name appears in the message.
  - **`signPut`:**
    - a browser-style PUT with the returned headers succeeds;
    - the same URL with another `Content-Type` gets 403;
    - after 301 s on the stand-in's clock, 403;
    - the URL contains `X-Amz-Expires=300`.
  - **`signGet`:** a GET within 300 s returns the bytes. `download: true` makes the response's `content-disposition` start with `attachment` and carry the RFC 6266 `filename*`.
  - **`storedTypeOf`:**
    - `image/png` → its own type, inline;
    - `application/pdf` → its own type, inline;
    - `text/html` → `application/octet-stream`, attachment;
    - `application/zip` → `application/octet-stream`, attachment.
  - **`isRiskyType`:** true for every type in the risky list, false for `image/png`, `application/pdf` and `text/plain`.
  - **`newBlobKey`** has the `u/<user>/<attachment>/<uuid>` shape, and two calls differ.
- [ ] **Step 3: Run it.** `node test/blobs.test.mjs` fails (the module is missing).
- [ ] **Step 4: Implement `server/blobs/`.**
  - Use `AwsClient` with `{ service: 's3', region: 'auto', retries: 0 }` and `fetch` with an `AbortSignal.timeout(20_000)`.
  - For signed links, set `X-Amz-Expires` on the URL before signing, then `client.sign(url, { method, headers, aws: { signQuery: true, allHeaders: true } })`, and return `request.url`. For `signPut`, also return the exact headers the browser must send.
  - Map responses:
    - 404 → `BlobMissing`;
    - 403 `ExpiredRequest` or `SignatureDoesNotMatch` → `BlobUnavailable`, logging the status;
    - 5xx, timeouts and network errors → `BlobUnavailable`.

    Log `{ op, status, keyHint }`, where `keyHint` is only the first 8 characters of the attachment id, never the user id.
  - **The wording sentence** gets a `server/i18n/vi.js` entry: "File storage cannot be reached right now. Try again in a moment." → "Không truy cập được kho tệp lúc này. Hãy thử lại sau ít phút."
- [ ] **Step 5: Write `scripts/r2-check.mjs`.** The owner runs it after setup. It reads the four settings through the app's own `.env` loader (copy the minimal loader from `scripts/storage.js`) and does each step against the real bucket, printing PASS or FAIL per step:
  1. put a 1 KB object;
  2. head it (size and ETag);
  3. get it;
  4. a signed PUT with a matching type (PASS) and a mismatching type (must FAIL with 403);
  5. a signed PUT whose body is longer than the signed `content-length`. **It records whether R2 enforced it**, printing "R2 enforces the signed size: yes/no";
  6. a signed GET with `response-content-disposition`, recording whether the header came back: "R2 honours response overrides: yes/no";
  7. a CORS preflight `OPTIONS` with `Origin: https://www.ephapse.net`, `Access-Control-Request-Method: PUT` and `Access-Control-Request-Headers: content-type,content-disposition`;
  8. delete.

  It exits 1 on any FAIL. It prints no secret, and the key prefix is `r2-check/`.
- [x] **Step 6: Content-Length** (ruled 2026-11-20, fix round 1). Sign `content-length` by default; `R2_SIGN_LENGTH=0` turns it off. `r2-check` step 6 measures it whatever the setting says. The pending-upload limits in Task 4 are a second guard.
- [ ] **Step 7: Run the tests.**
  - `node test/blobs.test.mjs` passes.
  - `node test/server-i18n.test.mjs`, `node test/i18n.test.mjs` and `npm run lint` pass.
  - Typecheck stays within baseline.
- [ ] **Step 8: Commit by path:** `feat(storage): a blob store with an object-storage backend and a stand-in for tests`.

### Task 2: Schema 54, the store, and deletion that never leaves an object behind

**Files:**
- Modify:
  - `server/store/schema.sql` (append the 54 block);
  - `server/store/pg.js` (`SCHEMA_VERSION = 54`, the attachment and version methods, `bytesOfUser`, `pruneUnreachableFiles`, `storageReport`, new trash methods);
  - `server/attachments.js`, only where it builds rows: the 25 MB limit when the backend is `r2`;
  - `server/scheduler.js` (`sweep()` calls the trash run).
- Create: `test/blob-store.test.mjs`, added to the `test` chain after `blobs`.

**Interfaces:**
- **Consumes:** Task 1's `blobBackend`, `putBlob`, `getBlob`, `removeBlobs`, `newBlobKey`, `storedTypeOf` and `BlobUnavailable`.
- **Produces:**
  - `store.emptyBlobTrash({ budgetMs })` → `{ removed: number, kept: number }`;
  - `store.createPendingUpload(userId, { id, name, mime, kind, bytes, chatId, blobKey })`;
  - `store.getPendingUpload(userId, id)`;
  - `store.finishPendingUpload(userId, id, { bytes, thumb, kind })`;
  - `store.dropPendingUploads(userId)` (its expired ones);
  - `store.countPendingUploads(userId)`;
  - `store.blobKeyOf(userId, id)` → `{ blobKey, mime, name, origin } | null`, for the routes, which sign without fetching bytes.
  - Every existing getter keeps returning `data` as base64.

- [ ] **Step 1: Append schema 54** (with a dated comment that says why):
```sql
-- 54: file bytes in object storage (owner, 2026-11-20; docs/superpowers/specs/2026-11-20-r2-file-storage-design.md).
ALTER TABLE attachments         ADD COLUMN IF NOT EXISTS blob_key TEXT;
ALTER TABLE attachments         ADD COLUMN IF NOT EXISTS blob_etag TEXT;   -- what every read pins with If-Match
ALTER TABLE attachment_versions ADD COLUMN IF NOT EXISTS blob_etag TEXT;
ALTER TABLE attachments         ALTER COLUMN data DROP NOT NULL;
ALTER TABLE attachments         ADD COLUMN IF NOT EXISTS pending_until TIMESTAMPTZ;
ALTER TABLE attachment_versions ADD COLUMN IF NOT EXISTS blob_key TEXT;
ALTER TABLE attachment_versions ALTER COLUMN data DROP NOT NULL;
CREATE INDEX IF NOT EXISTS attachments_unmoved_idx ON attachments (created_at) WHERE blob_key IS NULL AND data IS NOT NULL;
CREATE INDEX IF NOT EXISTS attachments_pending_idx ON attachments (user_id, pending_until) WHERE pending_until IS NOT NULL;
CREATE TABLE IF NOT EXISTS blob_trash (
  key       TEXT PRIMARY KEY,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE OR REPLACE FUNCTION queue_blob_trash() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.blob_key IS NOT NULL THEN
      INSERT INTO blob_trash (key) VALUES (OLD.blob_key) ON CONFLICT DO NOTHING;
    END IF;
    RETURN OLD;
  END IF;
  -- An UPDATE that drops a key nothing else holds (a rewrite hands the old key to its version row first).
  IF OLD.blob_key IS NOT NULL AND OLD.blob_key IS DISTINCT FROM NEW.blob_key
     AND NOT EXISTS (SELECT 1 FROM attachment_versions WHERE blob_key = OLD.blob_key)
     AND NOT EXISTS (SELECT 1 FROM attachments WHERE blob_key = OLD.blob_key AND id <> OLD.id) THEN
    INSERT INTO blob_trash (key) VALUES (OLD.blob_key) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS attachments_blob_trash ON attachments;
CREATE TRIGGER attachments_blob_trash AFTER DELETE OR UPDATE OF blob_key ON attachments
  FOR EACH ROW EXECUTE FUNCTION queue_blob_trash();
DROP TRIGGER IF EXISTS attachment_versions_blob_trash ON attachment_versions;
CREATE TRIGGER attachment_versions_blob_trash AFTER DELETE OR UPDATE OF blob_key ON attachment_versions
  FOR EACH ROW EXECUTE FUNCTION queue_blob_trash();

-- Preview pictures live in R2 too (owner, 2026-11-20: each kind of data where it fits best).
ALTER TABLE attachments   ADD COLUMN IF NOT EXISTS thumb_key TEXT;
ALTER TABLE project_files ADD COLUMN IF NOT EXISTS thumb_key TEXT;
CREATE OR REPLACE FUNCTION queue_thumb_trash() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.thumb_key IS NOT NULL THEN
      INSERT INTO blob_trash (key) VALUES (OLD.thumb_key) ON CONFLICT DO NOTHING;
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.thumb_key IS NOT NULL AND OLD.thumb_key IS DISTINCT FROM NEW.thumb_key THEN
    INSERT INTO blob_trash (key) VALUES (OLD.thumb_key) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS attachments_thumb_trash ON attachments;
CREATE TRIGGER attachments_thumb_trash AFTER DELETE OR UPDATE OF thumb_key ON attachments
  FOR EACH ROW EXECUTE FUNCTION queue_thumb_trash();
DROP TRIGGER IF EXISTS project_files_thumb_trash ON project_files;
CREATE TRIGGER project_files_thumb_trash AFTER DELETE OR UPDATE OF thumb_key ON project_files
  FOR EACH ROW EXECUTE FUNCTION queue_thumb_trash();
```
  - **Preview keys** are `newBlobKey(userId, id) + '-thumb'`, where `id` is the attachment's or project file's id.
  - **The trash run's "still referenced" check** also looks at `attachments.thumb_key` and `project_files.thumb_key`.
  Check that `server/store/pglite.js` runs it: PGlite includes plpgsql. Then check that the schema-status script and `test/schema.test.mjs` still pass.
- [ ] **Step 2: Write `test/blob-store.test.mjs`, failing.**
  - It runs on PGlite with the `r2` backend pointed at the stand-in, and again with `db` for parity.
  - **A new upload** (`saveUpload`):
    - with `r2`, the row has `blob_key`, `data` is null, and the stand-in has the object with the stored type;
    - with `db`, `data` is set and `blob_key` is null;
    - `getAttachment`, `getAttachments`, `getAttachmentAt`, `getSharedAttachment` and `getAttachmentVersion` return identical `data` from both backends.
  - **The invariant:** a query over both tables finds no row with both or neither of `blob_key` and `data`, except a pending row.
  - **A rewrite** (`replaceAttachment`) with `r2`:
    - the version row now holds the old key;
    - the attachment has a new key;
    - nothing is queued in `blob_trash`;
    - both versions read back their own bytes.
  - **Every delete path queues the key**, with `blob_trash` containing it after each:
    - deleting one generated file (`pg.js` around 2651);
    - `purgeChats`;
    - `pruneUnreachableFiles` on an unsent upload;
    - deleting a version via the version pruner (`pg.js` around 2885);
    - deleting the account (cascade from `users`);
    - deleting a chat through the route's path.
  - **`emptyBlobTrash`:**
    - deletes the objects (stand-in counter) and clears the rows;
    - with `failNext('DELETE', 503)`, keeps the failed key for next time;
    - a key still referenced by a row (insert one by hand into `blob_trash`) is dropped from the trash **without** deleting the object;
    - it stops at its budget.
  - **Pending uploads:**
    - `createPendingUpload` rows don't appear in any getter, list, shelf or `listGeneratedFiles`;
    - they do count in `bytesOfUser`;
    - `dropPendingUploads` removes only expired ones, and their keys go to the trash.
  - **`BlobUnavailable`** from the stand-in on `getAttachment` propagates as an error carrying the wording sentence, not a crash.
  - **Size:** `saveUpload` of 25 MB passes and 25 MB + 1 is refused with `r2`; with `db` the limit stays 5 MB.
  - **Preview pictures, with `r2`:**
    - a new upload's and a new project source's `thumb` is stored at `thumb_key`, and `thumb` is null;
    - `getAttachmentThumb` returns the same picture from either backend;
    - deleting the row, or replacing its preview, queues the old `thumb_key`;
    - the project shelf listing returns `thumbUrl` (`/api/projects/<pid>/files/<fid>/thumb`) for an R2-held preview and an inline `thumb` for a database-held one.
- [ ] **Step 3: Run it.** It fails.
- [ ] **Step 4: Implement the store.**
  - **Writes** (`createAttachment`, `replaceAttachment`, version inserts, `chatShare`'s copy at `routes/chatShare.js:587`, which goes through `createAttachment`):
    - with `r2`, `putBlob(newBlobKey(...), Buffer.from(data, 'base64'), storedTypeOf(mime) + filename)` comes **before** the insert;
    - if the insert throws, the key is **queued in `blob_trash`**, not removed at once. Ruled 2026-11-21 (Task 2 review I-1): a lost reply after a commit must not delete an object its row holds, and `emptyBlobTrash` already spares any key a row holds.
    - A definite failure, where no row was written (`!rows[0]`), may still remove at once. The error is rethrown.
  - **Rulings, 2026-11-21 (Task 2 review):**
    - **Single getters** throw each storage error with its own plain sentence and status: unavailable 503, changed 409, too large 413, missing 404. This is accepted in place of the one storage sentence.
    - **A batch read** (`getAttachments`) keeps an unreadable file in the result with no `data` and `unreadable: <sentence>`. `toParts` writes `[<name> — could not be read just now: <sentence>]`, never "no longer included in full". Errors that are not storage errors are logged, not swallowed.
    - **`storageBytesByUser`** (billing) leaves out pending rows. `bytesOfUser` (room) keeps counting them.
    - **`finishPendingUpload`** refuses to finish without a usable ETag.
    - **`emptyBlobTrash`** moves a key whose delete failed to the back of the queue (`queued_at = NOW()`), so a key that can never be deleted cannot stall the run.
    - **Accepted risk:** a function killed between `putBlob` and the INSERT leaves an object no row or trash entry names. It costs a little storage and loses no data. A bucket reconcile is a follow-up, not this release.
  - **A rewrite:** in one transaction, insert the version row with the old key, then update the attachment to the new key. The new bytes are put before the transaction.
  - **Reads:** select `blob_key` and `blob_etag` alongside `data`. When `blob_key` is set, fill `data` from `(await getBlob(key, { maxBytes: maxAttachmentBytes(), etag: blob_etag })).toString('base64')`. `BlobChanged` and `BlobTooLarge` surface as that file being unreadable (the storage sentence); they never crash a batch. Batch getters go through a 4-wide pool. **Writes record `blob_etag`** from `putBlob`'s `{ etag }`.
  - **Pending rows:** every existing getter, list, sum and shelf query adds `AND pending_until IS NULL`, except `bytesOfUser`, which includes pending rows by their declared `bytes`.
  - **`pruneUnreachableFiles`** also deletes rows whose `pending_until < NOW()`.
  - **`storageReport`** (used by `scripts/storage.js` and admin) adds `inDatabaseBytes` and `inObjectStoreBytes`, plus counts.
  - **`MAX_ATTACHMENT_BYTES`:** keep the 5 MB constant for `db`. Add `maxAttachmentBytes()` returning `25 * 1024 * 1024` when `blobBackend() === 'r2'`. Use it everywhere the limit is checked today (`server/attachments.js:169`, `:207`, `:260`, and `LIMITS`).
  - **Preview pictures,** when `r2`: decode the cleaned data URL (`cleanThumb`), then `putBlob(key, bytes, { type: <png|jpeg|webp>, disposition: 'inline' })`, and store `thumb_key` with `thumb` null.
    - Readers: `getAttachmentThumb` and the project shelf. The shelf returns `thumbUrl` for keyed previews.
    - `listProjectFiles` (`pg.js` around line 3669) must no longer select inline thumbs for keyed rows.
  - **`emptyBlobTrash`:**
    1. select up to 2,000 keys oldest first;
    2. drop from the trash, without deleting, those still referenced by a row;
    3. `removeBlobs` the rest, 8 at a time;
    4. delete only the removed ones from `blob_trash`.

    This deliberately uses per-key DELETE (free on R2) instead of the spec's batched `DeleteObjects`: there is no XML or Content-MD5 to get wrong, and the intent, deleting only what R2 confirmed, is the same.
  - **`sweep()`** (`server/scheduler.js:910`) adds `store.emptyBlobTrash({ budgetMs: 20_000 })` to its `allSettled` list, with a one-line comment saying why.
- [ ] **Step 5: Run the tests.**
  - `node test/blob-store.test.mjs` and `node test/blobs.test.mjs` pass.
  - These also pass: `node test/schema.test.mjs`, `node test/database.test.mjs`, `node test/storage-quota.test.mjs`, `node test/attachments.test.mjs`, `node test/isolation.test.mjs`, `node test/data-rights.test.mjs`, `node test/edit-in-place.test.mjs`, `node test/office.test.mjs`, `node test/features.test.mjs` and `node test/http.test.mjs`.
  - `npm run lint`, and typecheck within baseline.
- [ ] **Step 6: Commit by path:** `feat(storage): file bytes live in object storage; every deleted file leaves it`.

### Task 3: Moving the files already in the database

**Files:**
- Create: `server/blobs/move.js`.
- Modify:
  - `server/app.js` (`runHeartbeat`: the move as its last step);
  - `scripts/storage.js` (`--move`);
  - `scripts/copy-database.js` (the bucket guard);
  - `test/blob-store.test.mjs` (a move section).

**Interfaces:**
- **Consumes:** Task 2's columns and store.
- **Produces:**
  - `moveToObjectStorage({ budgetBytes = Infinity, budgetMs = Infinity, onProgress } = {})` → `{ moved, movedBytes, skipped, failed, left }`, previews included. With backend `db` it returns at once with `{ moved: 0, …, left: <count> }`.
  - `compactFileTables({ force = false } = {})` → `{ ran: boolean, before: number, after: number }`.

- [ ] **Step 1: Write the failing section in `test/blob-store.test.mjs`.** Seed 5 attachments and 3 versions with `data` on the `db` backend, then switch to `r2` and run the move. Check that:
  - all 8 rows now have `blob_key` and null `data`, the stand-in has 8 objects, and their bytes equal the originals;
  - **verification:** for a stand-in whose ETag is wrong for one object (inject it), that row keeps its `data`, `failed` is 1, and its object is queued for deletion;
  - **a rewrite during the move:** change one row's `data` between the put and the update (a hook on the stand-in's PUT), and it is `skipped` with `data` intact;
  - **budgets:** `budgetBytes` stops after the first file over the line, `budgetMs` stops on the clock, and a second run finishes the rest;
  - **never cleared without a copy:** with `failNext('PUT', 503)`, no row loses `data`.
  - **Previews:** 4 seeded `thumb` data URLs (2 attachments, 2 project files) move to `thumb_key` with `thumb` null. The bytes, decoded from the data URL, equal the object, and the same verify and skip rules apply (`md5(thumb)`).
  - **Compaction:**
    - when nothing is left to move, `compactFileTables()` runs `VACUUM (FULL, ANALYZE)` on `attachments`, `attachment_versions` and `project_files` once, and records `storage:compacted_at`;
    - a second call is a no-op;
    - after a new database-held file appears, which only happens on `db` or while R2 is unreachable, it may run again.

    On PGlite, assert that it ran (the setting) and that every row reads back the same afterwards.
  - **Size report:** `storageReport()` returns `databaseBytes` and a `tables` array of `{ name, bytes }`, largest first, alongside `inDatabaseBytes` and `inObjectStoreBytes`.
- [ ] **Step 2: Run it.** It fails.
- [ ] **Step 3: Implement `move.js`.** For each table, `attachments` then `attachment_versions`, oldest first, batches of 20:
  1. `md5 = createHash('md5').update(row.data).digest('hex')` over the base64 text, which is what Postgres `md5(data)` hashes;
  2. `bytes = Buffer.from(row.data, 'base64')`;
  3. `key = newBlobKey(row.user_id, row.attachment_id ?? row.id)`;
  4. `putBlob`;
  5. `headBlob`, comparing size and ETag with the md5 of `bytes`;
  6. `UPDATE … SET blob_key = $key, blob_etag = $etag, data = NULL WHERE id = $id AND blob_key IS NULL AND md5(data) = $md5`.

  When no row is updated, `skipped++` and `removeBlobs([key])`. When verification fails, `failed++` and `removeBlobs([key])`.
  - **Then previews,** for `attachments.thumb` and `project_files.thumb`, by the same steps: decode the data URL (`/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/`), key `newBlobKey(userId, id) + '-thumb'`, then `UPDATE … SET thumb_key = $key, thumb = NULL WHERE id = $id AND thumb_key IS NULL AND md5(thumb) = $md5`.
  - **`compactFileTables()`** (also exported from `move.js`). It runs only when `moveToObjectStorage` reports `left === 0` and `storage:compacted_at` is unset or older than the newest database-held write.
    - It runs `VACUUM (FULL, ANALYZE)` per table, outside any transaction: the pg pool runs one statement per call, which is fine.
    - It logs each table's size before and after.
    - Then it sets `storage:compacted_at`.
    - A failure is logged and retried the next day; it never throws into the heartbeat.
  - **`storageReport`** (`pg.js`) adds `databaseBytes: pg_database_size(current_database())` and `tables`, which lists `pg_total_relation_size` for every table in the public schema, largest first. The admin storage report and `scripts/storage.js` print them.
- [ ] **Step 4: Wire it in.**
  - **`runHeartbeat`** (`server/app.js` around line 619), after the last existing step: `const moved = await moveToObjectStorage({ budgetBytes: 200_000_000, budgetMs: Math.min(120_000, remaining()) }).catch((err) => { log.warn('moving files failed', { error: String(err?.message || err).slice(0, 160) }); return null; })`. Then, when `moved?.left === 0`, `await compactFileTables().catch(() => {})`.
  - **`scripts/storage.js --move`** runs it with no budget and prints `moved N files (X MB), Y left` every batch. Ctrl-C is safe. With backend `db` it says the four settings are missing and exits 1.
  - **`--compact`** runs `compactFileTables()` after the move whatever the setting says, and prints the size report before and after.
  - **`scripts/copy-database.js`:** if the source has rows with `blob_key` and the target's environment has `R2_BUCKET` set to a different bucket than the source's, refuse with a sentence that says both deployments must share the bucket.
- [ ] **Step 5: Run the tests.** `node test/blob-store.test.mjs`, `node test/http.test.mjs` (the heartbeat route), `npm run lint` and typecheck.
- [ ] **Step 6: Commit by path:** `feat(storage): files already in the database move to object storage, checked, a batch a day`.

### Task 4: Uploads through signed links (server and browser)

> **Notes from the Task 1–3 reviews (2026-11-21):**
> - **Moving the clock in tests.** A test that moves the blobs clock past `pending_until` must move the stand-in R2's clock with it. Otherwise its 15-minute skew check refuses header-signed calls (`removeBlobs`, `headBlob`), as real R2 would.
> - **`headBlob` returning `null`** can also mean a misnamed bucket.
> - **Types:** compare `headBlob().type` with `storedTypeOf(mime).type`, never with the declared mime.
> - **`finishPendingUpload`** needs the ETag from the HEAD, and refuses without one.
>
> **Rulings 2026-11-21 (Task 4 review):**
> - **A failed or cancelled upload** releases its pending row at once (`deleteUpload`).
> - **A kept-back document's words are stored once.**
>   - Schema 54 gains `attachments.words` (capped at `OFFICE_MAX_CHARS`) and `words_etag`; it is restamped, not bumped, because 54 is unshipped.
>   - They are written lazily the first time the words are extracted, read before any storage read, and ignored once `blob_etag` differs.
>   - The `documentText` cache is keyed by id plus ETag.
> - **`done`** no longer reads the object; HEAD is the check.
> - **An error with no `status`** in a kept-back read is logged, and the file is marked unreadable.
> - **A kept-back file attached a second time** never says "shown there in full".
> - **One upload backs at most one project source.**
> - **Upload links ignore `chatId`.**
> - **A kept-back picture** carries its stored `vision_text`.
> - **`upload.tooBig.*`** no longer says "a request can carry".

> **Ruling 2026-11-21 (Task 2 review, concern 9): what a model is sent inline stays at today's ceiling.** Storage allows 25 MB per file, but `loadForTranscript` and `toParts` send a file's bytes inline to a model only up to **5 MB per file and 20 MB per turn**. A larger file, or one past the turn's budget, is given as its extracted text when it has some, with a note that the assistant can open it with its file tools. That keeps instance memory and provider request sizes where they are today. Add tests to `test/attachments.test.mjs`.

**Files:**
- Modify:
  - `server/routes/files.js` (the new routes);
  - `server/app.js` (`boot.attachments`, around line 1118);
  - `server/projects.js` and its route (a source added by `attachmentId`);
  - `public/js/attachments.js`, `public/js/api.js` and `public/js/shrink.js` (ceilings follow the boot limits);
  - `public/js/locales/en.js` and `vi.js`;
  - `server/i18n/vi.js`;
  - `test/http.test.mjs`;
  - `test/ui-files.test.mjs`.

**Interfaces:**
- **Consumes:** Task 1's `signPut`, `headBlob`, `removeBlobs`, `storedTypeOf`; Task 2's pending methods, `maxAttachmentBytes()` and `assertRoom`.
- **Produces:**
  - `POST /api/attachments/uploads` with body `{ name, mime, bytes, chatId? }` → `201 { id, url, headers }`;
  - `POST /api/attachments/uploads/:id/done` with body `{ thumb? }` → `201 { attachment }`.
  - The paths follow the house `/api/attachments/…` style (compare `/attachments/direct` and `/attachments/direct/finish`), rather than the spec's `/api/files/uploads`.
  - `boot.attachments` gains `objectStore: boolean` and `maxBytes` (25 MB when `objectStore`).

- [ ] **Step 1: Write the failing route tests in `test/http.test.mjs`,** with the `r2` backend on the stand-in. Check:
  - **Signed in only:** 401 without a session.
  - **Link request:** for a 12 MB PDF, 201 with a URL on the stand-in's host and `X-Amz-Expires=300`. A row is pending, not listed and counted in the room.
  - **Size:** 25 MB + 1 → 422 with the size sentence.
  - **Room:** a full account → 422 `storage_full`.
  - **Pending cap:** a 7th pending → 429 with a plain sentence. After the 15 min `pending_until` passes (fake clock), the next request first drops expired pending rows and succeeds.
  - **Rate:** the 61st link in an hour → 429.
  - **`done`:**
    - with the object PUT through the signed link → 201, the attachment listed, `pending_until` null, the thumb kept;
    - with no object → 422, the row and the trash queue holding its key;
    - with an object whose size differs from the declared size → 422, the object queued for deletion, the row gone;
    - another account's id → 404.
  - **A pending id** sent with a chat message is refused, the same as an unknown id.
  - **With backend `db`:** both routes answer 409 "Signed uploads need object storage.", and `POST /api/attachments` works as today.
  - **Projects:** `POST /api/projects/:id/files` with `{ attachmentId }` of a finished upload adds the source with its extracted text, and an unfinished one is refused.
- [ ] **Step 2: Run it.** It fails.
- [ ] **Step 3: Implement the routes.**
  - **`uploads`:** validate the name (≤ 200 chars) and `mime` (≤ 120). Clamp `bytes` to an integer.
    1. `dropPendingUploads(userId)`;
    2. `countPendingUploads` < 6;
    3. the rate limit 60/h;
    4. `bytes ≤ maxAttachmentBytes()`;
    5. `assertRoom(user, bytes)`;
    6. `createPendingUpload` with `pending_until = now + 15 min`;
    7. `signPut(key, { ...storedTypeOf(mime), bytes, name })`.

    The response carries `Cache-Control: no-store`.
  - **`done`:**
    1. `getPendingUpload`;
    2. `headBlob`. A `null` can also mean a misnamed bucket, which `headBlob` can't tell apart from a missing object. Answer the missing case with the upload sentence and log it; never the storage sentence.
    3. check the size against the declared size and the limit. Compare the type with `storedTypeOf(mime).type`, not the declared mime, because `headBlob().type` returns the stored type;
    4. `getBlob(key, { maxBytes: maxAttachmentBytes(), etag })` once, with the ETag from step 2, and record that ETag as `blob_etag`;
    5. run today's `saveUpload` classification and extraction on those bytes **without** writing them again (factor the classification out of `saveUpload` in `server/attachments.js` into `describeUpload({ name, mime, bytes, buffer })` and use it from both);
    6. `finishPendingUpload`.

    On a mismatch, delete the row; the trigger queues the key.
  - **`server/i18n/vi.js`** gets every new sentence.
- [ ] **Step 4: The browser** (`public/js/attachments.js` `upload()`, around line 411). When `state.boot.attachments.objectStore`:
  1. prepare the file as today (pictures are still shrunk, because models don't need 8 MP; a PDF up to `maxBytes` is sent as the file, not its text);
  2. `api.requestUpload({ name, mime, bytes })`;
  3. `fetch(url, { method: 'PUT', headers, body: file })`;
  4. `api.finishUpload(id, { thumb })`.

  `goesDirect` (to the cloud computer) applies only above `maxBytes`. A failed PUT shows the storage sentence. Without `objectStore`, nothing changes. `DIRECT_ABOVE` and `MAX_UPLOAD_BYTES` follow the boot limits instead of constants. New strings go in both locales.
- [ ] **Step 5: The browser test in `test/ui-files.test.mjs`.** Start the stand-in with the CORS rule allowing the test server's origin, and point the app at it. Pick a 12 MB PDF made in the test, and check:
  - the tile and thumbnail appear;
  - sending the message lists the file;
  - reopening the chat shows it;
  - the download button returns the same bytes (Task 5 adds the redirect, so until then assert only the upload half and leave a `// Task 5` marker that Task 5 replaces).

  Run only `node test/ui-files.test.mjs`.
- [ ] **Step 6: Run the tests.** `node test/http.test.mjs`, `node test/attachments.test.mjs`, `node test/projects.test.mjs`, `node test/i18n.test.mjs`, `node test/server-i18n.test.mjs`, `node test/features.test.mjs`, `node test/ui-files.test.mjs`, lint and typecheck.
- [ ] **Step 7: Commit by path:** `feat(storage): files go straight from the browser to storage through a signed link, up to 25 MB`.

### Task 5: Downloads, previews, shares, and the page policy

**Files:**
- Modify:
  - `server/routes/files.js` (`GET /attachments/:id` at around line 244, and the version download route);
  - `server/routes/share.js` (the token route, around line 145);
  - `server/routes/chatShare.js` (shared-chat file reads);
  - `server/securityHeaders.js`;
  - `test/http.test.mjs`;
  - `test/ui-files.test.mjs`;
  - `test/launcher.test.mjs`, if it pins the policy text.

**Interfaces:**
- **Consumes:** Task 1's `signGet`, `isRiskyType`, `objectStoreOrigin`; Task 2's `blobKeyOf`.

- [ ] **Step 1: Write the failing route tests.**
  - **An R2 file, not risky:**
    - `GET /api/attachments/:id` → 302 to the stand-in with `X-Amz-Expires=300`, `Cache-Control: private, no-store`;
    - following it returns the bytes with the stored type and an inline disposition for a PNG;
    - `?download=1` gives an attachment disposition with `filename*`.
  - **An R2 file of a risky type** (HTML, SVG): 200 from the server itself, with today's headers (`default-src 'none'; frame-ancestors 'self'`, `application/octet-stream` unless inline-safe). The bytes are read through the store.
  - **Shares:**
    - a share-token download of an R2 file → 302, the same rules;
    - a revoked token → 404;
    - a shared chat's file → the same.
  - **Access:** another account's file → 404, and no signed URL is ever produced for it.
  - **A machine file** behaves as today.
  - **A `db` backend file** behaves as today: no redirect.
  - **The page policy:**
    - with `r2`, `img-src`, `media-src`, `connect-src` and `frame-src` each include `objectStoreOrigin()`, and nothing else changed;
    - with `db`, the policy equals today's text exactly.
  - **The artifact run route** (`/attachments/:id/run`) still serves generated HTML from the server: read through the store, never redirected.
  - **Previews:**
    - `GET /api/attachments/:id/thumb` for an R2-held preview → 200 from the server, with the picture's type and `Cache-Control: private, max-age=31536000, immutable`, read from R2. No redirect.
    - The new `GET /api/projects/:projectId/files/:fileId/thumb` behaves the same, for the owner only, and gives 404 for another account's project.
    - A database-held preview behaves as today.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement.**
  - **In the download route**, after the access check and the machine branch:
    - if the row has `blob_key` and the mime is not risky, answer `res.setHeader('Cache-Control', 'private, no-store'); res.redirect(302, await signGet(key, { download: wantsDownload, name }))`;
    - otherwise keep today's path, reading `data` through the store.
  - **Generated files** keep their no-cache semantics, which hold because the redirect is no-store and each rewrite has a new key.
  - **`server/securityHeaders.js`:** build the policy with the origin appended only when `objectStoreOrigin()` is non-null. Keep today's exported constant for `db`, and export a function for the live value.
  - **The preview routes** read through `getAttachmentThumb` and a new `getProjectFileThumb(userId, projectId, fileId)`, which returns `{ type, bytes }`.
  - **The project shelf in the browser** (find where `public/js` draws `project_files` thumbs) uses `thumbUrl` when the listing gives one, and the inline `thumb` otherwise.
- [ ] **Step 4: The browser test** (`test/ui-files.test.mjs`): replace the `// Task 5` marker. Check that:
  - the download returns the same bytes;
  - a PNG in a message renders through the redirect, with no console CSP error;
  - an HTML file opened from the shelf is served by the app, not the stand-in.

  Run only `node test/ui-files.test.mjs`.
- [ ] **Step 5: Run the tests.** `node test/http.test.mjs`, `node test/launcher.test.mjs`, `node test/chat-limit.test.mjs`, `node test/features.test.mjs`, `node test/ui-files.test.mjs`, lint and typecheck.
- [ ] **Step 6: Commit by path:** `feat(storage): files are fetched straight from storage through a signed link; risky types stay with the app`.

### Task 6: Privacy policy, the owner's guide, confidentiality, release 1.35.0

**Files:**
- Modify:
  - `public/privacy.html` (vi and en: processors, and the 3 MB sentence);
  - `server/legal.js` (`notice: 'privacy-<release date>'`);
  - `test/features.test.mjs` (pins);
  - `test/confidential.test.mjs` (only if a new allow-list entry with a reason is needed for the admin report);
  - `CHANGELOG.md`, `public/changelog.json`, `package.json` (1.35.0);
  - `README.md`, the storage line, if there is one.
- Create: `docs/r2.md`.

- [ ] **Step 1: Write the failing pins in `test/features.test.mjs`.**
  - **`privacy.html`, in both languages:**
    - names Cloudflare R2 as the store for files;
    - says files up to 25 MB are kept there and larger ones go straight to the cloud computer;
    - no longer says "3 MB".
  - **`legal.js`:** `notice` is newer than `privacy-2026-11-18`, and the policy page shows the same date.
  - **`docs/r2.md`** has the numbered steps: turn on R2, the bucket with the APAC hint, a token scoped to the bucket, the CORS JSON, the four variables, `node scripts/r2-check.mjs`, and `node scripts/storage.js --move`. The CORS JSON in it parses and lists exactly the spec's origins, methods (`GET`, `PUT`, `HEAD`), headers (`content-type`, `content-disposition`) and `ETag`.
  - **1.35.0** is the first changelog entry, vi and en of the same length, also in `package.json` and `CHANGELOG.md`.
  - **The confidentiality scan** (`node test/confidential.test.mjs`) passes: no new person- or model-facing string names R2, Cloudflare or the bucket.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Write the texts.**
  - **The policy:** plain, in both languages.
  - **`docs/r2.md`:** for the owner, in the style of `docs/google.md`.
    - **Notes from the Task 1–3 reviews:**
      - **A real upload.** After setup, upload one real file in a browser, because a browser over HTTP/2 or HTTP/3 sending the signed size is unproven. If that upload fails, set `R2_SIGN_LENGTH=0`.
      - **When to compact.** Run `node scripts/storage.js --compact` at a quiet time, since `VACUUM FULL` waits behind long transactions and locks each table while it runs. `scripts/storage.js` prints table sizes first.
      - **No admin storage page yet.** The size report is `node scripts/storage.js`; the `/admin` dashboard, next on the roadmap, will show it.
      - **After `db:copy`,** retire the old deployment or unset its R2 settings before deleting files on either side. Both share the bucket, and each one's trash run would delete what the other still holds.
  - **`scripts/copy-database.js`** prints that last warning as one line whenever it copies rows that hold storage keys. Test it in `test/database.test.mjs`.
    - Mark the payment-method step as checked on the live dashboard when this was written, or say plainly that it was not.
    - Explain what `r2-check` prints. "R2 enforces the signed size: yes" means leave `R2_SIGN_LENGTH` unset. Only if a correctly sized signed upload is refused does the guide say to set `R2_SIGN_LENGTH=0`, and that step 6 then keeps reporting the guard as off. The check has 9 steps.
  - **The changelog,** for people:
    - files up to 25 MB can be sent (from 5 MB);
    - files are kept in separate file storage, so the app stays fast;
    - old files move by themselves;
    - nothing to do for them.
    - Say that larger uploads apply once the deployment's storage is set up. No internals, no vendor names in `changelog.json`. `CHANGELOG.md` may name R2 in its owner section.
- [ ] **Step 4: Run the tests.** `node test/features.test.mjs`, `node test/confidential.test.mjs`, `node test/i18n.test.mjs`, `node test/deploy.test.mjs` and lint.
- [ ] **Step 5: Commit by path:** `release: 1.35.0 — files kept in their own storage, up to 25 MB`.

---

## Self-review notes (writer)

- **Spec coverage:**
  - architecture and keys: Tasks 1–2;
  - schema, trigger and trash: Task 2;
  - upload, pending and limits: Task 4;
  - download, risky types, shares and CSP: Task 5;
  - moving old files: Task 3;
  - room and billing unchanged: Task 2 (`bytesOfUser`, `assertRoom`) and Task 4;
  - wording and confidentiality: Tasks 1, 4 and 6;
  - privacy and owner setup: Task 6;
  - the live check: Task 1;
  - `db:copy`: Task 3;
  - testing: every task;
  - out of scope: untouched.
- **Deviations from the spec, each stated where it is made:**
  - a fresh key per write (Global Constraints);
  - per-key DELETE instead of `DeleteObjects` (Task 2);
  - the route paths under `/api/attachments/…` (Task 4);
  - `content-length` signed only after the live check (Task 1).
- **Names used across tasks:** `blobBackend`, `putBlob`, `getBlob`, `headBlob`, `removeBlobs`, `signPut`, `signGet`, `newBlobKey`, `storedTypeOf`, `isRiskyType`, `objectStoreOrigin`, `maxAttachmentBytes`, `emptyBlobTrash`, `moveToObjectStorage`, `createPendingUpload`, `getPendingUpload`, `finishPendingUpload`, `dropPendingUploads`, `countPendingUploads`, `blobKeyOf`, `describeUpload`, `compactFileTables`, `getProjectFileThumb`.

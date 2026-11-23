# Files move from the database to object storage (Cloudflare R2): design

**Status:** design approved in conversation on 2026-11-20. The written spec is waiting for the owner's review.
**Release:** 1.35.0.

## Why

Ephapse keeps every file's bytes as base64 inside Postgres (`attachments.data`, `attachment_versions.data`):
- uploads;
- files the assistant made;
- cloud-browser step pictures;
- every earlier version of a rewritten file.

That has three costs:
- **Storage price.** Database disk costs about 4,265đ per GB-month; R2 costs about 385đ.
- **The free database is small.** Supabase's free plan holds 500 MB, and files are most of what fills it.
- **Upload size.** Every file passes through Vercel, which stops a request body at about 4.5 MB. That is why one file is capped at 5 MB, and anything bigger goes only to the cloud computer.

On 2026-11-17 the owner kept Vercel and Supabase Postgres and chose to move files to R2. Moving the server to Cloudflare Workers was rejected: its native modules and the 128 MB memory limit rule it out.

## The owner's decisions (2026-11-20)

| Question | Decision |
|---|---|
| How the browser sends and fetches files | **Directly with R2**, through short-lived signed links the server hands out after checking the account. |
| When all accounts together pass R2's free 10 GB | **R2 bills past it** ($0.015/GB-month). No deployment-wide ceiling; this is a deliberate exception to `FREE_TIER_ONLY` for storage. |
| Room per account | **Unchanged**: Free 0.5 GB, Plus 3, Pro 5, Max 10. Over-limit pricing (1,000đ/GB-month) is unchanged. |
| Files already in the database | **Moved automatically** by the daily maintenance run, **plus a command** that moves them all at once. |
| Largest file kept in a conversation | **25 MB** (from 5 MB). Bigger files still go only to the cloud computer, as today. |
| Part 1 of the design (architecture and the two paths) | Approved. |
| Which data goes where (added 2026-11-20) | Owner: "tôi muốn luôn các data files của supabase tự động chuyển qua hết R2 để hợp nhất luôn … cũng như tối ưu lại storage supabase … supabase với R2 thì cái data nào tốt cho cái nào thì cho provider đó giữ (tùy bạn) miễn sao tối ưu the best storage project". So every file's data moves to R2 automatically, each kind of data lives where it fits best (the allocation below), and Supabase is compacted after the move. |

## What moves and what stays

The rule (owner, 2026-11-20) is that each kind of data lives where it fits best. **Binary data that people download or look at goes to R2**: it is the bulk of the bytes, R2 storage is about 11× cheaper, and reading it back costs nothing. **What is queried, searched, joined or rewritten every few seconds stays in Postgres.**

- **Moves to R2:**
  - the bytes in `attachments.data` (every origin: upload, generated, rendered, step);
  - the bytes in `attachment_versions.data`;
  - **preview pictures** (`attachments.thumb`, `project_files.thumb`). They are up to about 150 KB each (`MAX_THUMB_CHARS` 200,000), and the project shelf listing sends them inline today, so every shelf load pulls them out of the database and spends Supabase's egress. From R2 they are served by the app itself, with a year-long browser cache (see Download).
- **Stays in Postgres, and why:**
  - every row and its metadata: name, type, size, owner, conversation, origin, source Markdown. These are queried and joined.
  - extracted text, vision text and search chunks (`project_files.text`, `attachments.vision_text`, `doc_chunks`). They are searched and put into prompts.
  - skill files (`skills.files`): at most 10 × 20 KB of text, read whole with the skill they belong to.
  - the live screen frame (`screens.frame`): one row per account, overwritten every few seconds. In R2 every frame would be a paid write and would use up the free million a month.
  - artifact storage values (`user_settings`), which are small key–value pairs.
- **Unchanged:** a file too big to keep (over 25 MB) goes to the account's cloud computer and keeps its row with no bytes (`saveMachineFile`).

## Architecture

### One blob store, two backends

A new module, `server/blobs/`, is the only code that knows where a file's bytes live.

```
put(key, bytes, { type })           -> { etag }
get(key)                            -> Buffer            (throws BlobMissing / BlobUnavailable)
head(key)                           -> { bytes, type, etag } | null
remove(keys[])                      -> void              (missing keys are not an error)
signPut(key, { type, bytes, ttl })  -> { url, headers }  (r2 only)
signGet(key, { type, name, disposition, ttl }) -> url    (r2 only)
```

- **`r2`** is used when `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_BUCKET` are all set.
  - It talks to `https://<account>.r2.cloudflarestorage.com/<bucket>/<key>`, region `auto`, using the `aws4fetch` library (`AwsClient` / `AwsV4Signer`, `signQuery: true`).
  - Cloudflare's R2 docs use that library. It is about 2.5 KB gzipped and uses plain `fetch`, so it adds nothing noticeable to cold starts.
  - Its version and API are pinned when the plan is written.
- **`db`** is used when any of them is missing: local runs, the test suite, PGlite and self-hosters. It is today's behaviour, with the bytes in the `data` column. It has no signed links, so routes serve the bytes themselves, as today.
- A partial setting (some of the four set) logs one warning naming the missing variables, never their values, and uses `db`.

### Store methods keep their shape

`getAttachment`, `getAttachments`, `getAttachmentAt`, `getSharedAttachment`, `getAttachmentVersion` and their callers (12 server modules) keep receiving `data` as base64, wherever it came from.
- For a row whose bytes are in R2, the store fetches the object and encodes it.
- A batch read fetches in parallel, at most 4 at a time, with a 20 s deadline each.

New methods are added for the signed paths. No caller outside the store and the file routes learns about keys.

### Keys

- A current file is at `u/<userId>/<attachmentId>`; an earlier version at `u/<userId>/<attachmentId>/v<revision>`.
- A new revision gets a new key, so a version is never overwritten in place.
- The account prefix lets an account's deletion be verified with one list call.
- **Amended 2026-11-23 (final review M-3):** keys are `f/<attachmentId>/<writeId>`, and `…-thumb` for a preview, with **no account id**. A signed link given to an anonymous share visitor carries its key, and an account id there tied one owner's shares together. Ownership is the row's `user_id`, never the key. Nothing lists objects by account: deleting an account queues every key its rows held, by the triggers. No production data was keyed before the change, so nothing was migrated.
- Ids are random UUIDs, so a key reveals nothing a person typed.

## Data model (schema 54)

```sql
ALTER TABLE attachments          ADD COLUMN IF NOT EXISTS blob_key TEXT;
ALTER TABLE attachments          ALTER COLUMN data DROP NOT NULL;
ALTER TABLE attachment_versions  ADD COLUMN IF NOT EXISTS blob_key TEXT;
ALTER TABLE attachment_versions  ALTER COLUMN data DROP NOT NULL;
ALTER TABLE attachments          ADD COLUMN IF NOT EXISTS pending_until TIMESTAMPTZ;  -- set while a direct upload is in flight

CREATE TABLE IF NOT EXISTS blob_trash (
  key        TEXT PRIMARY KEY,
  queued_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

- **Preview pictures** get their own columns: `thumb_key` on `attachments` and `project_files`. A preview lives in `thumb`, as a data URL, or at `thumb_key`, never both. A second trigger function queues a deleted or replaced `thumb_key` the same way.
- **Invariant:**
  - a row's bytes are in exactly one place: `blob_key` set and `data` null, or `blob_key` null and `data` set;
  - the one exception is a pending upload: `blob_key` set, `pending_until` set, and the object possibly not there yet.
- **Deletion can never leave an object behind.** A trigger on `DELETE` of `attachments` and of `attachment_versions` puts the row's `blob_key`, if any, into `blob_trash`.
  - That covers every path, including `ON DELETE CASCADE` from `users` and `chats`, `purgeChats`, the daily sweep, and deleting one file or one version.
  - A trigger is used because the deletions are spread over many statements and cascades. It fixes the class rather than each call site.
  - PGlite runs plpgsql triggers, so local runs behave the same.
- **The daily maintenance run** empties `blob_trash` in batches: R2 `DeleteObjects`, up to 1,000 keys a call. A key is removed from the table only after R2 confirms it. Deleting objects is free on R2.

## Upload (signed link)

1. **The browser asks** `POST /api/files/uploads` with `{ name, type, bytes, chatId?, projectId? }`. The server:
   - checks the session and the account's room (`assertRoom`, which still counts the `bytes` column);
   - checks the 25 MB limit and the per-message count;
   - applies a rate limit of 60 links an hour per account;
   - creates a row with `blob_key`, `pending_until = now + 15 min` and no `data`;
   - returns a signed PUT link that lasts 5 minutes, with the `Content-Type` signed in, so a different type is refused by R2 with 403.
2. **The browser sends the file** straight to R2 with that link.
3. **The browser confirms** with `POST /api/files/uploads/:id/done`. The server:
   - checks the object with `head`. If it is missing, or its size differs from what was declared, or the size is over 25 MB, the object and the row are deleted and the person is told why;
   - reads the bytes once and does what an upload does today: classify the kind, extract text, make the thumbnail, and read pictures for a model that cannot see;
   - clears `pending_until`. The file then counts against the account's room.
4. **An abandoned upload is swept.** A row whose `pending_until` has passed without step 3 is deleted by the next sweep, and the trigger queues its object for deletion.
   - **If R2 enforces a signed `Content-Length`** (measured in the plan's first task), a link can carry at most the declared size, which is no more than 25 MB.
   - **If it does not,** one link could carry up to R2's single-upload limit until `done` or the sweep removes it. Vercel's free plan runs scheduled jobs only daily, so the guard comes from three limits instead:
     - an account may have **at most 6 pending uploads at once** (one message's worth);
     - an account's expired pending rows are **deleted when it asks for its next link**;
     - the daily sweep removes the rest.

     The plan's first task measures which case holds and records it.
5. **Files the server makes itself** are written by the server with `put`: generated documents, rendered pictures, step shots, rewrites and their versions, Drive imports and email attachments.

The browser keeps today's path for a server running the `db` backend. `boot.attachments` tells it which path to use, and the new limit.

## Download and preview

- **`GET /api/files/:id`** keeps today's access checks: owner, shared chat, or share token.
  - **A file in R2:** the server answers `302` to a signed GET link that lasts 5 minutes. The link forces `response-content-type` to the stored type and `response-content-disposition` (inline for pictures, audio, video and PDF; attachment for everything else), with the file's name encoded per RFC 6266.
  - `Cache-Control: private, no-store` on the redirect, so a stale signed link is never cached.
  - Existing `<img src="/api/files/…">`, players and download buttons keep working, because browsers follow the redirect.
- **Risky types are never served from R2's address.**
  - These are `text/html`, `image/svg+xml`, XML, JavaScript, and anything else the existing route already treats as active content.
  - The server reads them from R2 and serves them itself, under today's `default-src 'none'` policy, because a signed R2 response cannot carry that policy. They are small text.
- **Share links and shared chats** use the same route, so they get the same behaviour.
- **Preview pictures** (`/api/attachments/:id/thumb`, plus a new `/api/projects/:projectId/files/:fileId/thumb`) are **not** redirected. The server reads the small object from R2 and serves it with today's `Cache-Control: private, max-age=31536000, immutable`, so the browser fetches each one once. A signed redirect couldn't be cached that long.
  - The project shelf listing sends that address instead of an inline data URL; one held in the database still goes inline until it is moved.
- **CSP** adds only `https://<account>.r2.cloudflarestorage.com`, and only where it is needed: `img-src`, `media-src`, `connect-src` (for the upload PUT), and `frame-src` for the PDF viewer.

## Moving the files already in the database

- **`moveToObjectStorage({ budgetBytes, budgetMs })`** in `server/blobs/move.js` moves rows where `blob_key IS NULL AND data IS NOT NULL`, oldest first, for each table. For each row it:
  1. `put`s the bytes;
  2. `head`s them, and compares the size and the ETag (R2's ETag for a single PUT is the MD5 of the body) with what it computed;
  3. only then runs `UPDATE … SET blob_key = $k, data = NULL WHERE id = $id AND md5(data) = $md5`. A row changed meanwhile, by a rewrite, is skipped and retried next time.

  A failure leaves the row as it was.
- **The daily run** calls it with a budget of 200 MB and 120 s.
- **`node scripts/storage.js --move`** calls it with no budget, prints progress, and can be stopped and restarted at any point.
- **Reporting.** `scripts/storage.js` and the admin storage report show bytes still in the database versus in R2.

## Supabase after the move

- **Compaction.** Clearing `data` and `thumb` does not make the database smaller by itself. Postgres keeps the freed space inside the table files, and Supabase's free plan measures that size. So the space has to be given back:
  - **When to compact:** once the move finds nothing left to move, the daily run compacts the file tables **once**: `VACUUM (FULL, ANALYZE)` on `attachments`, `attachment_versions` and `project_files`. It records the date in `settings` (`storage:compacted_at`) and doesn't repeat it unless new database-held bytes appear.
  - **The lock:** `VACUUM FULL` rewrites a table and locks it while it does. With the bytes gone the tables are small, so it takes seconds, during the nightly run.
  - **By hand:** `node scripts/storage.js --move --compact` does the same on demand.
- **Size report.** `storageReport` adds the database's size (`pg_database_size`) and each table's (`pg_total_relation_size`), largest first, together with the bytes in R2 and the bytes still in the database. `scripts/storage.js` and the admin storage report show it, so the owner can see what fills Supabase.

## Room, billing and the deployment total

- **Unchanged:**
  - `bytesOfUser` and the room checks;
  - the plans' gigabytes;
  - charging storage by the day.
- **The room check runs twice for a direct upload:** when the link is issued (on the declared size) and again at `done` (on the real size).
- **There is no deployment-wide ceiling,** by the owner's decision. The admin storage report shows the total in R2, so the owner can see when it passes the free 10 GB.

## Errors and wording

- **R2 unreachable or refusing:**
  - an upload or a new file is refused with "File storage cannot be reached right now. Try again in a moment.";
  - a read fails the same way, for that file only;
  - nothing falls back to writing into the database.
- **Never name the service.** Nothing a person or a model reads names R2, Cloudflare or the bucket (1.33.4's rule). `test/confidential.test.mjs` guards it.
  - The admin storage report and the server log may name it.
  - The privacy policy must name it.
- **Translations.** Every new sentence has vi and en text: `server/i18n/vi.js`, and both locales for the browser.

## Privacy policy

- `public/privacy.html` lists **Cloudflare R2** as the processor that stores files, in vi and en.
- The notice version moves to `privacy-<the release date>`, for example `privacy-2026-11-21`. Everyone is asked to agree again once, as when earlier processors were added.
- The "files of 3 MB or more go straight to your machine" sentence is updated to match the 25 MB limit.

## What the owner sets up (`docs/r2.md`, written as part of the release)

1. **Turn on R2** in the Cloudflare dashboard. It asks for a payment method even for the free tier; check this on the live dashboard, then write the exact steps.
2. **Create the bucket** `ephapse-files`, with location hint **Asia-Pacific**, which is closest to the people using Ephapse.
3. **Create an API token** with "Object Read & Write" on that bucket only.
4. **Add a CORS rule.** The guide gives the exact JSON:
   - `AllowedOrigins`: `https://www.ephapse.net` and `https://ephapse.net`;
   - `AllowedMethods`: `GET`, `PUT`, `HEAD`;
   - `AllowedHeaders`: `content-type`, with no wildcard, which Cloudflare's community reports cause trouble;
   - `ExposeHeaders`: `ETag`;
   - `MaxAgeSeconds`: 3600.
5. **Set the four variables** in Vercel (Production and Preview), then redeploy.
6. **Run the live check**, `node scripts/r2-check.mjs`: put, head, get, a signed link, delete, and a CORS preflight from the site's origin.
7. **Move the old files,** or wait for the daily runs: `node scripts/storage.js --move`.

Until step 5, Ephapse keeps using the database exactly as today.

## Testing

- **A stand-in R2** (`test/helpers/fakeR2.mjs`): a local HTTP server that speaks the S3 calls used (PUT, GET, HEAD, DeleteObjects, ListObjectsV2). It checks the SigV4 signature and expiry, signed `Content-Type`, response overrides and CORS preflight. The r2 backend is pointed at it by an endpoint override that only tests use.
- **`test/blobs.test.mjs`:**
  - both backends behave the same through the interface;
  - signed links expire, and refuse another type;
  - a partial setting falls back to `db` with a warning naming no value;
  - missing keys on `remove` are fine.
- **The store:**
  - every getter returns the same `data` from either backend;
  - the invariant holds;
  - the trigger queues keys on every delete path: one file, `purgeChats`, the sweep, account deletion, a version, a cascade;
  - the trash run deletes, and keeps what R2 refused.
- **The mover:**
  - moves and verifies;
  - skips a row rewritten during the move;
  - stops at its budget;
  - can be stopped and resumed;
  - never clears `data` without a verified copy.
- **Routes** (`http.test.mjs`):
  - upload links: room, 25 MB, rate limit and access;
  - `done`: a missing object, a size that doesn't match, over the limit;
  - a download redirect with no-store;
  - risky types served by the server under CSP;
  - share links;
  - the `db` backend unchanged.
- **Browser** (`test/ui-files.test.mjs`, against the stand-in R2): pick a 12 MB PDF, upload it through the signed link, see the tile and thumbnail, ask about it, reopen the chat, download it. Also a picture shown through the redirect, and an HTML file served by the server.
- **The confidentiality scan** stays green, and no new person- or model-facing string names the service.
- **Live (after the owner's setup):** `scripts/r2-check.mjs` against the real bucket, then one real upload, download and move on the deployed site. Until that runs, the release notes say the move is waiting on setup.

## Out of scope

- Raising the room per account. Room stays where it is until real R2 usage is visible.
- Moving cloud-computer files (over 25 MB) into R2.
- A public or custom-domain bucket. Signed links work only on R2's S3 address, which is fine here.
- Sending R2 links to model providers instead of bytes.
- Infrequent Access storage.
- The screen frame, skill files, extracted text and search chunks stay in Postgres, for the reasons given under "What moves and what stays".
- `db:copy` (`scripts/copy-database.js`) copies `blob_key` with the rows, so two deployments copying data must share the bucket. It says so and refuses when the target has R2 set to a different bucket.

## Facts checked (2026-11-20)

- R2 free tier: 10 GB-month of storage, 1 M Class A operations (writes and lists) and 10 M Class B (reads) a month. Then $0.015/GB-month, $4.50 per million Class A and $0.36 per million Class B. No egress fees. Deletes are free.
- Signed links: one operation on one object. They work only on the S3 API address, not on custom domains. `POST` form uploads are not supported. A signed `Content-Type` is enforced (403 `SignatureDoesNotMatch`). An expired link answers 403 `ExpiredRequest` with no CORS headers.
- A browser PUT needs a bucket CORS rule with explicit `AllowedHeaders`.
- `aws4fetch`'s `signQuery` writes `X-Amz-Expires` (default 24 h; set to 300 here). It signs extra headers only with `allHeaders: true`.
- **To confirm in the plan's first task, against the stand-in and then live:**
  - R2 honours `response-content-disposition` / `response-content-type` on a signed GET;
  - R2 enforces a signed `Content-Length`. If it doesn't, the `done` check is the guard, as designed.
  - The current version of `aws4fetch`.

Sources: [R2 pricing](https://developers.cloudflare.com/r2/pricing/), [R2 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/), [R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/), [aws4fetch with R2](https://developers.cloudflare.com/r2/examples/aws/aws4fetch), [aws4fetch source](https://github.com/mhart/aws4fetch).

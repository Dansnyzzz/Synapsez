import { getStore } from '../store/index.js';
import { saveToDrive } from '../tools/google.js';
import { googleGrants } from '../google.js';
import { languageOf, translateMessage } from '../i18n/index.js';
import crypto from 'node:crypto';
import { limit as rateLimit, consume } from '../ratelimit.js';
import { saveUpload, saveMachineFile, machineFileName, replaceWithRoom, describeUpload, cleanThumb, MAX_DIRECT_BYTES } from '../attachments.js';
import { StorageFull, assertRoom } from '../storageQuota.js';
import {
  BlobUnavailable,
  blobBackend,
  dispositionOf,
  headBlob,
  isRiskyType,
  isStorageError,
  newBlobKey,
  recordableEtag,
  signGet,
  signPut,
  storedTypeOf,
} from '../blobs/index.js';
import { maxAttachmentBytes } from '../store/pg.js';
import { log } from '../util/trace.js';
import { faviconFor, cleanHost } from '../favicon.js';
import { proxiedImage, mapTile } from '../imageProxy.js';
import { createDocument, extensionOf, RUNNABLE } from '../office/index.js';
import { clientError } from '../util/clientError.js';
import { machineForUser, chargeCloud, extendStandIn } from '../sandbox.js';
import {
  withStorageShim,
  listArtifactStorage,
  getArtifactValue,
  setArtifactValue,
  deleteArtifactValue,
} from '../artifactStorage.js';

/**
 * Lifted out of server/app.js — see the note on mountWorkspaceRoutes for why.
 *
 * The routes are unchanged: same handlers, same paths, same order. Only their
 * address in the tree moved.
 *
 * @param {import('express').Router} api  the authenticated router
 * @param {{ wrap: Function, body: Function }} ctx
 */
export function mountFileRoutes(api, { wrap, body }) {
  // ── photos and files ────────────────────────────────────────────────
  api.post(
    '/attachments',
    wrap(async (req, res) => {
      try {
        const saved = await saveUpload(req.user.id, {
          name: req.body?.name,
          mime: req.body?.mime,
          data: req.body?.data,
          thumb: req.body?.thumb,
        });
        // The bytes are never echoed back — the browser already has the file it
        // just picked, and a round trip of the same megabytes helps nobody.
        res.status(201).json({ attachment: saved });
      } catch (err) {
        // A full account is told so with its own status and code, so the page can say what to do (owner, 2026-11-13).
        if (err instanceof StorageFull) return res.status(422).json({ error: clientError(err), code: err.code });
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  // ── straight to storage, through a signed link (plan 2026-11-20-r2-file-storage, Task 4) ──
  // A file of up to 25 MB never passes through this host, whose requests stop at 4.5 MB: the browser
  // asks here for a link, sends the file to storage with it, and says here when it is done. Both are
  // behind the session (the router), for the account that asked and no other: the key is made from
  // its id, the row is its own, and `done` reads only a row of its own still in flight.
  const PENDING_AT_ONCE = 6;
  const noStore = (res) => res.setHeader('Cache-Control', 'no-store');
  const needsObjectStore = (res) => res.status(409).json({ error: 'Signed uploads need object storage.' });
  // A row id in the log: its first eight characters, as the store logs one; never a name.
  const idHint = (id) => String(id).slice(0, 8);

  api.post(
    '/attachments/uploads',
    wrap(async (req, res) => {
      noStore(res);
      if (blobBackend() !== 'r2') return needsObjectStore(res);
      const { name, mime = '' } = req.body || {};
      if (typeof name !== 'string' || !name.trim() || name.length > 200) {
        return res.status(400).json({ error: 'A file needs a name of at most 200 characters.' });
      }
      if (typeof mime !== 'string' || mime.length > 120) return res.status(400).json({ error: 'A file type is at most 120 characters.' });
      const bytes = Math.floor(Number(req.body?.bytes));
      if (!Number.isSafeInteger(bytes) || bytes < 0) return res.status(400).json({ error: 'Say how big the file is.' });
      const store = getStore();
      // A `chatId` is not taken (review M-6): a file joins a conversation when a message carrying it
      // is sent, as an upload through this app does. Its uploads whose 15 minutes are up go first,
      // so an abandoned one never holds a place.
      await store.dropPendingUploads(req.user.id);
      if ((await store.countPendingUploads(req.user.id)) >= PENDING_AT_ONCE) {
        return res.status(429).json({ error: `${PENDING_AT_ONCE} files are already on their way. Wait for one of them to finish, then send this one.` });
      }
      const limited = await consume(req, 'upload-link', req.user.id);
      if (limited) {
        res.set('Retry-After', String(limited.retryAfterSec));
        return res.status(limited.status).json(limited.body);
      }
      let file;
      try {
        file = describeUpload({ name, mime, bytes });
      } catch (err) {
        return res.status(422).json({ error: clientError(err) });
      }
      try {
        await assertRoom(req.user, file.bytes);
      } catch (err) {
        if (err instanceof StorageFull) return res.status(422).json({ error: clientError(err), code: err.code });
        throw err;
      }
      const id = crypto.randomUUID();
      const blobKey = newBlobKey(id);
      // In flight for 15 minutes, and counted against the room by the size it declared until then.
      await store.createPendingUpload(req.user.id, { id, name: file.name, mime: file.mime, kind: file.kind, bytes: file.bytes, chatId: null, blobKey });
      let link;
      try {
        link = await signPut(blobKey, { ...storedTypeOf(file.mime), bytes: file.bytes, name: file.name });
      } catch (err) {
        await store.deleteUpload(req.user.id, id).catch(() => {});
        throw err;
      }
      res.status(201).json({ id, url: link.url, headers: link.headers });
    }),
  );

  api.post(
    '/attachments/uploads/:id/done',
    wrap(async (req, res) => {
      noStore(res);
      if (blobBackend() !== 'r2') return needsObjectStore(res);
      const store = getStore();
      const pending = await store.getPendingUpload(req.user.id, String(req.params.id));
      if (!pending) return res.status(404).json({ error: 'Not found' });
      const notAsSaid = async (what) => {
        // The row goes, and its trigger queues the key, so what did arrive is deleted too.
        await store.deleteUpload(req.user.id, pending.id);
        log.warn('upload: what arrived is not what was declared', { id: idHint(pending.id), what });
        return res.status(422).json({ error: `${pending.name} did not arrive as it was described, so it was not kept. Try sending it again.` });
      };
      // Storage could not be asked: the row stays in flight, so the same upload can be confirmed again.
      const storageFailed = (err) => res.status(503).json({ error: clientError(err) });

      let head;
      try {
        head = await headBlob(pending.blobKey);
      } catch (err) {
        return storageFailed(err);
      }
      if (!head) {
        // Nothing at its key. Null is also what a misnamed bucket answers (blobs/index.js), which
        // cannot be told from a missing object here, so this is logged and said as an upload that
        // did not arrive, never as storage being down. The row stays in flight for the rest of its
        // 15 minutes, and its key is queued, so whatever lands there later is deleted once no row
        // holds it.
        log.warn('upload: nothing arrived at its key', { id: idHint(pending.id) });
        await store.queueTrash([pending.blobKey]);
        return res.status(422).json({ error: 'That file did not arrive. Try sending it again.' });
      }
      // Its stored type, not the declared one: storage keeps what storedTypeOf made of it.
      if (head.bytes !== pending.bytes || head.bytes > maxAttachmentBytes()) return notAsSaid('size');
      if (head.type !== storedTypeOf(pending.mime).type) return notAsSaid('type');
      // The HEAD is the check, and its ETag is what the row records (review M-3): every later read is
      // pinned to it with If-Match, so bytes swapped after this are never read as the file.
      const etag = recordableEtag(head.etag);
      if (!etag) {
        log.warn('upload: storage answered with no usable ETag', { id: idHint(pending.id) });
        return storageFailed(new BlobUnavailable());
      }
      let file;
      try {
        file = describeUpload({ name: pending.name, mime: pending.mime, bytes: head.bytes });
      } catch {
        return notAsSaid('described');
      }
      const attachment = await store.finishPendingUpload(req.user.id, pending.id, { bytes: file.bytes, thumb: cleanThumb(req.body?.thumb), kind: file.kind, etag });
      if (!attachment) return res.status(404).json({ error: 'Not found' });
      res.status(201).json({ attachment });
    }),
  );

  /**
   * A file too big for this host's requests goes straight from the browser to the account's
   * own machine (owner, 2026-11-05: "chấp nhận mọi loại files"). The host stops a request at
   * 4.5 MB and the database row at 5, so this is the only way a video or an archive arrives.
   * Measured against a real machine: six megabytes from a page on another site in 3.5 s.
   *
   * The link is signed for that one path, for that account's user on that machine, for a
   * quarter of an hour, and only ever handed to the person who asked. Nothing is recorded
   * until the machine says the file is there, so a file that never arrived is no row at all.
   */
  const UPLOAD_PATH = /^uploads\/[0-9a-f]{8}\/([^/\\]{1,200})$/;
  const directFailed = (res, err) => res.status(err?.status || 503).json({ error: clientError(err) });
  /** A machine pauses in four minutes, and a big file takes longer than that: one megabyte a second is allowed for. */
  const roomFor = async (machine, bytes) => {
    const ms = Math.min(30 * 60_000, Math.max(5 * 60_000, (Number(bytes) || 0) / 1000));
    await extendStandIn(machine, ms);
  };

  api.post(
    '/attachments/direct',
    rateLimit('machine-file', (req) => req.user?.id),
    wrap(async (req, res) => {
      const bytes = Number(req.body?.bytes);
      if (!Number.isFinite(bytes) || bytes <= 0) return res.status(400).json({ error: 'Say how big the file is.' });
      if (bytes > MAX_DIRECT_BYTES) return res.status(400).json({ error: 'That file is over the 2 GB limit for one file.' });
      try {
        await chargeCloud(req.user.id);
        const machine = await machineForUser(req.user.id);
        if (typeof machine.uploadUrl !== 'function') return res.status(503).json({ error: 'This cloud computer cannot take a file sent straight to it.' });
        await roomFor(machine, bytes);
        const path = `uploads/${crypto.randomBytes(4).toString('hex')}/${machineFileName(req.body?.name)}`;
        res.status(201).json({ url: await machine.uploadUrl(path), path });
      } catch (err) {
        directFailed(res, err);
      }
    }),
  );

  api.post(
    '/attachments/direct/finish',
    rateLimit('machine-file', (req) => req.user?.id),
    wrap(async (req, res) => {
      const path = String(req.body?.path || '');
      const named = UPLOAD_PATH.exec(path);
      if (!named) return res.status(400).json({ error: 'That is not where an upload goes.' });
      try {
        const machine = await machineForUser(req.user.id);
        const bytes = await machine.fileSize(path);
        if (!bytes) return res.status(400).json({ error: 'That file did not reach the cloud computer. Try sending it again.' });
        if (bytes > MAX_DIRECT_BYTES) return res.status(400).json({ error: 'That file is over the 2 GB limit for one file.' });
        const attachment = await saveMachineFile(req.user.id, { name: named[1], mime: req.body?.mime, bytes, path });
        res.status(201).json({ attachment });
      } catch (err) {
        directFailed(res, err);
      }
    }),
  );

  /**
   * The bytes: a thumbnail, a PDF in the viewer's frame, or a download.
   *
   * Three things are decided here rather than by the file itself.
   *
   * **What it is served as.** An uploaded .html or .svg served back with its own
   * content type is a script running on this origin, with this session's cookie
   * — a stored cross-site scripting hole with the app's own hands on it. Only
   * the types that are safe to render are echoed; everything else is served as
   * `application/octet-stream` and forced to download, which is what a person
   * wanted from a .docx anyway.
   *
   * **Whether it may be framed.** The app-wide headers forbid framing entirely,
   * which is right for pages and wrong for the PDF viewer — so this response
   * relaxes `frame-ancestors` to same-origin, and nothing else.
   *
   * **`?download=1`** switches the disposition to an attachment and turns off
   * the inline rendering, which is the Save button in the viewer.
   */
  // Every raster format a browser draws: none of them can carry a script. SVG
  // can, and stays a download — the Files shelf draws one from a blob in an <img>.
  // Sound and video the same: a player plays them, and they run nothing.
  const INLINE_SAFE = /^(image\/(png|jpe?g|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)|application\/pdf|audio\/(mpeg|mp4|wav|x-wav|aac|ogg|opus|flac|webm)|video\/(mp4|webm|quicktime|mpeg|ogg))$/i;

  // A file that could not be read from storage is said as storage says it (a sentence and a status),
  // never as the server failing.
  const storageRefused = (res, err) => res.status(err.status).json({ error: clientError(err) });

  /**
   * Put a file in the person's own Google Drive.
   *
   * Only when Drive was granted; the account's own token, never a shared one.
   * Answers with the link so the viewer can open the copy straight away.
   */
  api.post(
    '/attachments/:id/drive',
    wrap(async (req, res) => {
      const file = await getStore().getAttachment(req.user.id, req.params.id);
      if (!file) return res.status(404).json({ error: 'Not found' });
      if (!(await googleGrants(req.user.id)).includes('drive')) {
        return res.status(400).json({
          error: translateMessage('Google Drive is not connected. Connect it in Settings → Connectors.', languageOf(req)),
        });
      }
      try {
        const saved = await saveToDrive(req.user.id, file);
        res.json({ id: saved.id, name: saved.name, link: saved.webViewLink });
      } catch (err) {
        res.status(400).json({ error: translateMessage(clientError(err), languageOf(req)) });
      }
    }),
  );

  /**
   * A site's icon, for the web card and the side panel. Fetched by the server
   * (see favicon.js) so the browser never tells a third party which sites a
   * conversation touched. 404 when the site has none; the row shows a globe.
   */
  api.get(
    '/favicon/:host',
    wrap(async (req, res) => {
      const host = cleanHost(req.params.host);
      if (!host) return res.status(400).json({ error: 'Not a host name.' });
      const icon = await faviconFor(host);
      if (!icon) {
        res.setHeader('Cache-Control', 'private, max-age=21600');
        return res.status(404).json({ error: 'Not found' });
      }
      res.setHeader('Content-Type', icon.type);
      // An SVG icon is still a document; drawn only by <img>, and forbidden to run anything.
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=604800');
      res.send(icon.data);
    }),
  );

  /**
   * A picture from an image search, and a map tile — fetched by the server for
   * the same reason as the icons (see imageProxy.js). Only listed hosts, only
   * raster images.
   */
  const sendPicture = (res, picture) => {
    res.setHeader('Content-Type', picture.type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=604800');
    res.send(picture.data);
  };
  api.get(
    '/image',
    wrap(async (req, res) => {
      const picture = await proxiedImage(req.query.u, req.query.s);
      if (!picture) return res.status(404).json({ error: 'Not found' });
      sendPicture(res, picture);
    }),
  );
  api.get(
    '/map/:z/:x/:y',
    wrap(async (req, res) => {
      const tile = await mapTile(req.params.z, req.params.x, req.params.y);
      if (!tile) return res.status(404).json({ error: 'Not found' });
      sendPicture(res, tile);
    }),
  );

  /**
   * The small picture of a sent file, for the tile a message draws — so a 92px
   * square is not the whole photo, and a PDF's first page is not rendered again
   * on every reload. 404 when there is none; the tile then falls back.
   */
  api.get(
    '/attachments/:id/thumb',
    wrap(async (req, res) => {
      // Read here even when it is kept in object storage (Task 5): a preview is small, and served
      // from this address a browser keeps it for good, where a signed link would change every time.
      let thumb;
      try {
        thumb = await getStore().getAttachmentThumb(req.user.id, req.params.id);
      } catch (err) {
        if (isStorageError(err)) return storageRefused(res, err);
        throw err;
      }
      const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(thumb || '');
      if (!m) return res.status(404).json({ error: 'Not found' });
      res.setHeader('Content-Type', m[1]);
      res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
      res.send(Buffer.from(m[2], 'base64'));
    }),
  );

  api.get(
    '/attachments/:id',
    wrap(async (req, res) => {
      const store = getStore();
      const wantsDownload = req.query.download === '1' || req.query.download === 'true';

      // Kept in object storage (plan 2026-11-20-r2-file-storage, Task 5): the browser fetches it from
      // there, through a link signed for this one file (r2.js says for how long), and its bytes never
      // pass through here. Whose file it is is settled first, by the row being this account's. The
      // link answers with the type and disposition this route would have (`type`), whatever the
      // object was written with. The redirect is never kept in a cache, so a file the assistant
      // rewrites (at a new key, every time) is what the next request is sent to.
      //   - Something a browser would run (isRiskyType) goes there only to be saved: as
      //     application/octet-stream and an attachment, which nothing renders, on storage's address,
      //     never this one's. That is how a large XML or SVG gets past this host's 4.5 MB answers
      //     (Task 5 review, I-1). Viewed, it is read and served here, under this route's own policy.
      //   - A file still in the database, and one on the cloud computer, as below.
      if (blobBackend() === 'r2') {
        const where = await store.blobKeyOf(req.user.id, req.params.id);
        if (!where) return res.status(404).json({ error: 'Not found' });
        if (where.blobKey && where.origin !== 'machine' && (wantsDownload || !isRiskyType(where.mime))) {
          res.setHeader('Cache-Control', 'private, no-store');
          return res.redirect(302, await signGet(where.blobKey, { download: wantsDownload, name: where.name, type: where.mime }));
        }
      }

      let file;
      try {
        file = await store.getAttachment(req.user.id, req.params.id);
      } catch (err) {
        if (isStorageError(err)) return storageRefused(res, err);
        throw err;
      }
      if (!file) return res.status(404).json({ error: 'Not found' });

      /*
       * Too large to keep here, so it stayed on the account's own cloud computer:
       * the machine is woken and the browser sent straight to it, past this server's
       * size limit. Whose machine is settled by whose row this is, above, and the
       * address is signed and good for minutes.
       */
      if (file.origin === 'machine') {
        try {
          const machine = await machineForUser(req.user.id);
          const size = machine.fileSize ? await machine.fileSize(file.source) : null;
          if (size === null || !machine.downloadUrl) {
            return res.status(410).json({ error: translateMessage('That file is no longer on the cloud computer.', languageOf(req)) });
          }
          await roomFor(machine, size);
          res.setHeader('Cache-Control', 'no-store');
          return res.redirect(302, await machine.downloadUrl(file.source));
        } catch (err) {
          return res.status(503).json({ error: translateMessage(clientError(err), languageOf(req)) });
        }
      }

      const inline = !wantsDownload && INLINE_SAFE.test(file.mime);

      res.setHeader('Content-Type', inline ? file.mime : 'application/octet-stream');
      /**
       * An upload never changes, so a browser that has it never needs to ask
       * again. A document the assistant wrote does change — `update_file`
       * rewrites it in place, keeping its id — and `immutable` on that is how
       * somebody downloads yesterday's quotation from today's link and never
       * finds out.
       */
      res.setHeader(
        'Cache-Control',
        file.origin === 'generated'
          ? 'private, no-cache, must-revalidate'
          : 'private, max-age=31536000, immutable',
      );
      // The name as the signed link gives it, `'()*` escaped in `filename*` too (Task 1).
      res.setHeader('Content-Disposition', dispositionOf(inline ? 'inline' : 'attachment', file.name));
      // Replaces the page policy for this response: a binary asset has no
      // scripts, styles or images of its own, and the viewer needs to frame it.
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'");
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.send(Buffer.from(file.data, 'base64'));
    }),
  );

  /**
   * An artifact, running.
   *
   * This is the one route in the application that deliberately serves something
   * executable, so it is worth being precise about what stops it reaching
   * anything: the response carries `Content-Security-Policy: sandbox
   * allow-scripts` and **not** `allow-same-origin`. That single omission is the
   * whole security model. The page runs in an opaque origin — it has no access
   * to this app's cookies, storage, or API, and a `fetch` from it arrives
   * unauthenticated as a cross-origin request from `null`. It can compute and
   * draw; it cannot reach the account that made it.
   *
   * Everything else is belt and braces: no network at all (`connect-src 'none'`),
   * no framing by anyone but this app, and the viewer sandboxes the iframe a
   * second time from its side.
   *
   * Only files the assistant generated are runnable. An uploaded page is
   * somebody else's HTML and is never executed — see the download route.
   */
  /**
   * Storage for a running artifact.
   *
   * Reached by the *page* through `postMessage` to its parent, never directly —
   * the frame has an opaque origin and `connect-src 'none'`, so it could not call
   * this if it tried. The browser makes the call on its behalf, which is what puts
   * the session cookie on it.
   *
   * The artifact id comes from the URL, and the interface supplies it from the
   * frame it created rather than from anything the page said. A page naming its own
   * storage bucket would be a page that can read another artifact's data.
   */
  api.get(
    '/attachments/:id/storage',
    wrap(async (req, res) => {
      // Whether this account has the file is all that is asked, so its bytes are not read (final review M-2).
      const file = await getStore().getAttachmentMeta(req.user.id, req.params.id);
      if (!file) return res.status(404).json({ error: 'Not found' });
      const all = await listArtifactStorage(req.user.id, req.params.id);
      if (req.query.key == null) {
        // The whole bucket, decoded, for `storage.list()`.
        const out = {};
        for (const [key, encoded] of Object.entries(all)) {
          try {
            out[key] = JSON.parse(encoded);
          } catch {
            out[key] = null;
          }
        }
        return res.json({ values: out });
      }
      const raw = await getArtifactValue(req.user.id, req.params.id, String(req.query.key));
      try {
        return res.json({ value: raw == null ? null : JSON.parse(raw) });
      } catch {
        return res.json({ value: null });
      }
    }),
  );

  api.put(
    '/attachments/:id/storage',
    wrap(async (req, res) => {
      const file = await getStore().getAttachmentMeta(req.user.id, req.params.id);
      if (!file) return res.status(404).json({ error: 'Not found' });
      try {
        const count = await setArtifactValue(req.user.id, req.params.id, req.body?.key, req.body?.value);
        return res.json({ ok: true, keys: count });
      } catch (err) {
        return res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  api.delete(
    '/attachments/:id/storage',
    wrap(async (req, res) => {
      const file = await getStore().getAttachmentMeta(req.user.id, req.params.id);
      if (!file) return res.status(404).json({ error: 'Not found' });
      // No key means clear the artifact's whole bucket.
      const count = await deleteArtifactValue(req.user.id, req.params.id, req.query.key ?? null);
      res.json({ ok: true, keys: count });
    }),
  );

  api.get(
    '/attachments/:id/run',
    wrap(async (req, res) => {
      // Read here wherever its bytes are kept, and never sent elsewhere: this policy is what holds
      // the page in (Task 5).
      let file;
      try {
        file = await getStore().getAttachment(req.user.id, req.params.id);
      } catch (err) {
        if (isStorageError(err)) return storageRefused(res, err);
        throw err;
      }
      if (!file) return res.status(404).json({ error: 'Not found' });

      if (file.origin !== 'generated' || !RUNNABLE.has(extensionOf(file.name))) {
        return res.status(400).json({
          error: 'Only a page the assistant wrote can be run. Uploaded files are shown as source.',
        });
      }

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'none'",
          // Inline is the point: an artifact is one self-contained file.
          "script-src 'unsafe-inline' 'unsafe-eval' blob:",
          "style-src 'unsafe-inline'",
          "img-src data: blob:",
          "font-src data:",
          // It computes and draws. It does not call anything.
          "connect-src 'none'",
          "form-action 'none'",
          "frame-ancestors 'self'",
          // No `allow-same-origin`: an opaque origin with no way back here.
          'sandbox allow-scripts allow-modals allow-popups-to-escape-sandbox',
        ].join('; '),
      );
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.send(withStorageShim(Buffer.from(file.data, 'base64').toString('utf8')));
    }),
  );

  /**
   * Rewrite an artifact by hand.
   *
   * The same road `update_file` takes, opened to the person rather than only to
   * the assistant — because "change that one number" should not require asking
   * for it in prose and waiting for a turn.
   */
  api.patch(
    '/attachments/:id',
    wrap(async (req, res) => {
      const store = getStore();
      // What it is and what it is called: the rewrite is built from the source sent, never these bytes.
      const file = await store.getAttachmentMeta(req.user.id, req.params.id);
      if (!file) return res.status(404).json({ error: 'Not found' });
      if (file.origin !== 'generated') {
        return res.status(400).json({ error: 'That file was uploaded, so there is no source to rewrite.' });
      }

      try {
        const built = createDocument({
          format: extensionOf(file.name),
          name: String(req.body?.name || file.name),
          content: String(req.body?.content ?? ''),
        });
        const saved = await replaceWithRoom(req.user.id, req.params.id, {
          data: built.buffer.toString('base64'),
          bytes: built.buffer.length,
          source: built.source,
          name: built.name,
          mime: built.mime,
        });
        res.json({ file: saved });
      } catch (err) {
        if (err instanceof StorageFull) return res.status(422).json({ error: clientError(err), code: err.code });
        if (isStorageError(err)) return storageRefused(res, err);
        res.status(400).json({ error: clientError(err) });
      }
    }),
  );

  api.delete(
    '/attachments/:id',
    wrap(async (req, res) => {
      const removed = await getStore().deleteGeneratedFile(req.user.id, req.params.id);
      if (!removed) return res.status(404).json({ error: 'Not found' });
      res.json({ ok: true });
    }),
  );

  // ── the workspace, from the interface ────────────────────────────────

}

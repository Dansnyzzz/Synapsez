import crypto from 'node:crypto';
import { getStore } from '../store/index.js';
import { log } from '../util/trace.js';
import { BlobUnavailable, blobBackend, headBlob, newBlobKey, putBlob, removeBlobs, storedTypeOf } from './index.js';

// The files already in the database, moved to object storage (owner, 2026-11-20: they "move
// automatically" in the daily run, plus a command that moves them all; plan
// docs/superpowers/plans/2026-11-20-r2-file-storage.md, Task 3). The heartbeat runs a budgeted move
// as its last step (server/app.js); `npm run storage -- --move` runs one with no budget.
//
// What moves, oldest first, twenty rows to a batch:
//   1. file bytes: attachments.data, then attachment_versions.data;
//   2. previews:   attachments.thumb, then project_files.thumb (a data URL; its picture moves).
// A file kept on the cloud computer (`origin = 'machine'`) has no bytes here and stays as it is.
//
// One file at a time, and a row is never cleared without a checked copy:
//   - its text is read and hashed as Postgres hashes it, md5 over the base64 (or the data URL) as
//     the column holds it, which is what `md5(data)` in the guarded UPDATE compares;
//   - its bytes are put at a fresh key (newBlobKey), then asked for again: the size and the ETag
//     (R2's md5 of the body) must both be the bytes' own, in the write's answer and in the HEAD's;
//   - only then is the row changed, and only while it still holds that text and no key. A rewrite,
//     a delete or another run that got there first leaves no row updated (`skipped`); a copy that
//     does not match is `failed`, the row untouched. Either copy surely landed and nothing holds it,
//     so it is removed now when storage will, and queued in the trash when it will not.
// A write or a check that threw (`failed` too) is queued, never removed then and there: a write
// whose answer timed out may still land after a delete sent now, and leave an object nothing names
// (review M-1, as Task 2's placeBytes does). So is a copy whose UPDATE threw: its reply may have
// been lost after it committed, and the trash run spares any key a row holds (the Task 2 rulings).
// A run killed between a put and its UPDATE leaves one object no row names, the accepted risk of
// those rulings: storage, never data.
//
// A preview moves only as one of the three pictures a preview may be (cleanThumb), the same test
// in SQL and here. One in any other form stays in its row and is not counted as left (review M-2),
// so it never holds compaction back or warns every heartbeat.
//
// The rows of a batch are listed without their bytes, and each file is read on its own, so a batch
// of five-megabyte files is never all in memory at once.

const BATCH = 20;
// Storage that fails this many files in a row is down rather than refusing one file: the run stops
// and the next one carries on.
const OUTAGE_AFTER = 3;
// A preview as a row holds it (plan, Task 3), and the same test in SQL, where `.` takes a line break
// too, hence `s` here.
const PICTURE = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/s;
const MOVABLE_PREVIEW = `substr(thumb, 1, 40) ~ '^data:image/(png|jpeg|webp);base64,.'`;
// When files last left the database, which is what makes compacting worth doing again.
const MOVED_AT = 'storage:moved_at';
// When the file tables were last compacted, and when it was last tried (a try that failed waits a day).
const COMPACTED_AT = 'storage:compacted_at';
const TRIED_AT = 'storage:compact_tried_at';
const DAY_MS = 86_400_000;
// The tables the bytes left (plan, Global Constraints: "compact the file tables once").
const FILE_TABLES = ['attachments', 'attachment_versions', 'project_files'];

const md5 = (value) => crypto.createHash('md5').update(value).digest('hex');
// A row id in the log: its first eight characters, as the store logs one.
const idHint = (id) => String(id).slice(0, 8);
const failure = (err) => String(err?.message || err).slice(0, 160);

// Each thing that moves: the rows still to do ($1, the ids this run already tried; $2, how many),
// one row's text, its bytes and how they are stored, its key, and the guarded write.
const KINDS = [
  {
    what: 'file',
    list: `SELECT id, user_id FROM attachments
            WHERE blob_key IS NULL AND data IS NOT NULL AND origin <> 'machine' AND pending_until IS NULL
              AND NOT (id = ANY($1::text[]))
         ORDER BY created_at, id LIMIT $2`,
    read: 'SELECT data AS text, mime, name FROM attachments WHERE id = $1 AND blob_key IS NULL AND data IS NOT NULL',
    bytesOf: (got) => ({ bytes: Buffer.from(got.text, 'base64'), stored: { ...storedTypeOf(got.mime), name: got.name } }),
    keyOf: (row) => newBlobKey(row.user_id, row.id),
    write: (id, key, etag, hash) => [
      'UPDATE attachments SET blob_key = $2, blob_etag = $3, data = NULL WHERE id = $1 AND blob_key IS NULL AND md5(data) = $4 RETURNING id',
      [id, key, etag, hash],
    ],
  },
  {
    what: 'version',
    list: `SELECT id, user_id, attachment_id FROM attachment_versions
            WHERE blob_key IS NULL AND data IS NOT NULL AND NOT (id = ANY($1::text[]))
         ORDER BY created_at, id LIMIT $2`,
    read: 'SELECT data AS text, mime, name FROM attachment_versions WHERE id = $1 AND blob_key IS NULL AND data IS NOT NULL',
    bytesOf: (got) => ({ bytes: Buffer.from(got.text, 'base64'), stored: { ...storedTypeOf(got.mime), name: got.name } }),
    // Under the file it is a version of, at a write id of its own, as a rewrite leaves one.
    keyOf: (row) => newBlobKey(row.user_id, row.attachment_id),
    write: (id, key, etag, hash) => [
      'UPDATE attachment_versions SET blob_key = $2, blob_etag = $3, data = NULL WHERE id = $1 AND blob_key IS NULL AND md5(data) = $4 RETURNING id',
      [id, key, etag, hash],
    ],
  },
  ...['attachments', 'project_files'].map((table) => ({
    what: 'preview',
    list: `SELECT id, user_id FROM ${table}
            WHERE thumb IS NOT NULL AND thumb_key IS NULL AND ${MOVABLE_PREVIEW} AND NOT (id = ANY($1::text[]))
         ORDER BY created_at, id LIMIT $2`,
    read: `SELECT thumb AS text FROM ${table} WHERE id = $1 AND thumb IS NOT NULL AND thumb_key IS NULL`,
    // The picture inside the data URL, stored as itself and inline, as a new preview is (placeThumb).
    bytesOf: (got) => {
      const picture = PICTURE.exec(got.text);
      return picture ? { bytes: Buffer.from(picture[2], 'base64'), stored: { type: picture[1], disposition: 'inline' } } : null;
    },
    keyOf: (row) => `${newBlobKey(row.user_id, row.id)}-thumb`,
    write: (id, key, _etag, hash) => [`UPDATE ${table} SET thumb_key = $2, thumb = NULL WHERE id = $1 AND thumb_key IS NULL AND md5(thumb) = $3 RETURNING id`, [id, key, hash]],
  })),
];

// What is still held in the database and can move, previews included: the `left` of a run.
async function heldCount(store) {
  const rows = await store.rawQuery(
    `SELECT (SELECT COUNT(*) FROM attachments WHERE blob_key IS NULL AND data IS NOT NULL AND origin <> 'machine' AND pending_until IS NULL)
          + (SELECT COUNT(*) FROM attachment_versions WHERE blob_key IS NULL AND data IS NOT NULL)
          + (SELECT COUNT(*) FROM attachments WHERE thumb IS NOT NULL AND thumb_key IS NULL AND ${MOVABLE_PREVIEW})
          + (SELECT COUNT(*) FROM project_files WHERE thumb IS NOT NULL AND thumb_key IS NULL AND ${MOVABLE_PREVIEW}) AS n`,
  );
  return Number(rows[0]?.n) || 0;
}

// A copy that surely landed and that no row holds: removed now when storage will, queued for the
// sweep when it will not.
async function forget(store, key) {
  const { failed } = await removeBlobs([key]).catch(() => ({ failed: [key] }));
  if (failed.length) await store.queueTrash(failed);
}

// One row moved, or why not: `moved`, `skipped` (changed or gone meanwhile) or `failed`; `size` is
// the bytes read for it, and `outage` says storage itself could not be reached.
async function moveOne(store, kind, row) {
  const [got] = await store.rawQuery(kind.read, [row.id]);
  if (!got) return { outcome: 'skipped', size: 0 };
  const text = String(got.text);
  let placed;
  let key;
  try {
    placed = kind.bytesOf(got);
    key = placed ? kind.keyOf(row) : null;
  } catch {
    placed = null;
  }
  if (!placed || !key) {
    log.warn('a stored file could not be moved: it is not in a form that can be', { what: kind.what, idHint: idHint(row.id) });
    return { outcome: 'failed', size: 0 };
  }
  const { bytes, stored } = placed;
  const want = md5(bytes);
  let put;
  let head;
  try {
    put = await putBlob(key, bytes, stored);
    head = await headBlob(key);
  } catch (err) {
    // Queued, not removed: a write whose answer never came may still land after a delete sent now.
    await store.queueTrash([key]);
    return { outcome: 'failed', size: bytes.length, outage: err instanceof BlobUnavailable };
  }
  if (put.etag !== want || !head || head.bytes !== bytes.length || head.etag !== want) {
    log.warn('a file copied to object storage did not match, so it stays in the database', { what: kind.what, idHint: idHint(row.id) });
    await forget(store, key);
    return { outcome: 'failed', size: bytes.length };
  }
  let updated;
  try {
    updated = await store.rawQuery(...kind.write(row.id, key, put.etag, md5(text)));
  } catch (err) {
    await store.queueTrash([key]);
    throw err;
  }
  if (!updated.length) {
    await forget(store, key);
    return { outcome: 'skipped', size: bytes.length };
  }
  return { outcome: 'moved', size: bytes.length };
}

// Moves what it can within its budgets and says how it went:
//   { moved, movedBytes, skipped, failed, left }, `left` counting what is still in the database and
//   can move.
// `budgetBytes` stops the run after the first file that takes it over the line (counting every file
// read, moved or not); `budgetMs` stops it on the clock, between files. `onProgress` hears the same
// figures after every batch. `signal` stops it between files, as Ctrl-C does in scripts/storage.js.
// With files kept in the database (the `db` backend) nothing is asked of storage and it returns at
// once. A database error is thrown, the copy in hand queued first and any files moved before it
// still recorded for compaction.
/** @param {{ budgetBytes?: number, budgetMs?: number, onProgress?: (progress: { moved: number, movedBytes: number, skipped: number, failed: number, left: number }) => void, signal?: AbortSignal, store?: any }} [options] */
export async function moveToObjectStorage({ budgetBytes = Infinity, budgetMs = Infinity, onProgress, signal, store = getStore() } = {}) {
  const result = { moved: 0, movedBytes: 0, skipped: 0, failed: 0, left: 0 };
  if (blobBackend() !== 'r2') return { ...result, left: await heldCount(store) };
  const startedAt = Date.now();
  let spent = 0;
  let outages = 0;
  const over = () => spent >= budgetBytes || Date.now() - startedAt >= budgetMs || outages >= OUTAGE_AFTER || !!signal?.aborted;
  try {
    run: for (const kind of KINDS) {
      // What this run tried and left (failed or skipped), so a row that stays is not listed again.
      const tried = [];
      for (;;) {
        if (over()) break run;
        const rows = await store.rawQuery(kind.list, [tried, BATCH]);
        if (!rows.length) break;
        for (const row of rows) {
          if (over()) break;
          const done = await moveOne(store, kind, row);
          spent += done.size;
          outages = done.outage ? outages + 1 : 0;
          if (done.outcome === 'moved') {
            result.moved += 1;
            result.movedBytes += done.size;
          } else {
            result[done.outcome] += 1;
            tried.push(row.id);
          }
        }
        if (onProgress) onProgress({ ...result, left: await heldCount(store) });
      }
    }
    result.left = await heldCount(store);
  } finally {
    // Said even when the run throws after moving some, so compaction knows files left.
    if (result.moved) await store.setSetting(MOVED_AT, new Date().toISOString()).catch(() => {});
  }
  if (result.moved || result.failed || outages >= OUTAGE_AFTER) {
    log.info('files moved to object storage', { ...result, ms: Date.now() - startedAt, ...(outages >= OUTAGE_AFTER ? { stopped: 'storage unreachable' } : {}) });
  }
  return result;
}

// What the three file tables weigh, each, indexes and moved-out values included.
async function fileTableSizes(store) {
  const rows = await store.rawQuery(
    'SELECT t AS name, pg_total_relation_size(to_regclass(t))::bigint AS bytes FROM unnest($1::text[]) AS t',
    [FILE_TABLES],
  );
  return Object.fromEntries(rows.map((r) => [r.name, Number(r.bytes) || 0]));
}
const sum = (sizes) => Object.values(sizes).reduce((a, b) => a + b, 0);
// A time a setting holds, in milliseconds; NaN when it holds none.
const timeOf = (value) => (typeof value === 'string' ? Date.parse(value) : NaN);

// This run's claim on the day's try, so two heartbeats at once do not both compact. Compare-and-set
// on the value read: only one of them changes it.
async function claimTry(store, previous, at) {
  const value = JSON.stringify(at);
  const rows =
    previous == null
      ? await store.rawQuery('INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING RETURNING key', [TRIED_AT, value])
      : await store.rawQuery('UPDATE settings SET value = $2::jsonb WHERE key = $1 AND value = $3::jsonb RETURNING key', [TRIED_AT, value, JSON.stringify(previous)]);
  return rows.length > 0;
}

// VACUUM refused because the statement is inside a transaction block (or a pipeline): a connection
// that wraps every statement in one can never compact.
const cannotVacuumHere = (err) => err?.code === '25001' || /inside a transaction block|within a pipeline/i.test(String(err?.message || ''));

// Gives the file tables' room back once the bytes have left them (owner, 2026-11-20: "tối ưu lại
// storage supabase"). An UPDATE that clears `data` leaves the old values as dead space that
// Postgres reuses but never returns; `VACUUM (FULL, ANALYZE)` rewrites each table with only what
// is live. It takes the table's lock while it runs, which on tables without their bytes is moments.
//
// Runs only when nothing is left to move and files have left since it last ran (or it never has),
// at most one try a day, and never inside a transaction: VACUUM cannot run in one. The drivers here
// each send it alone: PGlite as one statement, which runs it (test/blob-store.test.mjs); the pool
// as a simple query with no transaction around it (no parameters), as psql sends it, not yet run
// against Supabase; Neon's HTTP driver as one query of its own, not tried against Neon. A
// connection that refuses it is said in the log and skipped.
// Each table's size is logged before and after. A failure is logged and tried again the next day;
// it never throws. `force` (scripts/storage.js --compact) runs it now, whatever is left and
// whenever it last ran.
//   → { ran, before, after, why }: the three tables' total bytes, and why it did not run (null when it did).
/**
 * @param {{ force?: boolean, store?: any }} [options]
 * @returns {Promise<{ ran: boolean, before: number, after: number, why: string | null }>}
 */
export async function compactFileTables({ force = false, store = getStore() } = {}) {
  const none = { ran: false, before: 0, after: 0, why: null };
  try {
    const now = Date.now();
    const at = new Date(now).toISOString();
    if (force) {
      await store.setSetting(TRIED_AT, at);
    } else {
      if ((await heldCount(store)) > 0) return { ...none, why: 'files-left' };
      const [compactedAt, movedAt, triedAt] = await Promise.all([COMPACTED_AT, MOVED_AT, TRIED_AT].map((key) => store.getSetting(key)));
      const compacted = timeOf(compactedAt);
      if (Number.isFinite(compacted) && !(timeOf(movedAt) > compacted)) return { ...none, why: 'done' };
      const tried = timeOf(triedAt);
      if (tried > (Number.isFinite(compacted) ? compacted : -Infinity) && now - tried < DAY_MS) return { ...none, why: 'tried-today' };
      if (!(await claimTry(store, triedAt, at))) return { ...none, why: 'tried-today' };
    }
    const before = await fileTableSizes(store);
    for (const table of FILE_TABLES) {
      try {
        // Its own statement, outside any transaction (see above); the table names are this file's own.
        await store.rawQuery(`VACUUM (FULL, ANALYZE) ${table}`);
      } catch (err) {
        if (!cannotVacuumHere(err)) throw err;
        log.warn('this database connection cannot compact tables (it runs every statement inside a transaction), so the file tables are left as they are', { table });
        return { ...none, before: sum(before), after: sum(before), why: 'cannot-vacuum' };
      }
    }
    const after = await fileTableSizes(store);
    log.info('file tables compacted', {
      tables: FILE_TABLES.map((name) => ({ name, before: before[name], after: after[name] })),
      before: sum(before),
      after: sum(after),
    });
    // The time it started, so files that left while it ran make it due again.
    await store.setSetting(COMPACTED_AT, at);
    return { ran: true, before: sum(before), after: sum(after), why: null };
  } catch (err) {
    log.warn('compacting the file tables failed; it is tried again tomorrow', { error: failure(err) });
    return { ...none, why: 'failed' };
  }
}

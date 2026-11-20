import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { initStore } from '../server/store/index.js';
import { blobBackend } from '../server/blobs/index.js';
import { moveToObjectStorage, compactFileTables } from '../server/blobs/move.js';

/**
 * How much room stored files take, and how much of it nothing can reach.
 *
 *   node scripts/storage.js                  deletes no file (but see below: it migrates)
 *   node scripts/storage.js --apply          delete the unreachable files, after you type "delete"
 *   node scripts/storage.js --apply --yes    the same with no question, for a script that means it
 *   node scripts/storage.js --move           move every file still in the database to object storage (R2)
 *   node scripts/storage.js --compact        the same, then compact the file tables (VACUUM FULL)
 *   DATABASE_URL=postgres://… node scripts/storage.js    a deployment's database
 *
 * "Unreachable" is two things, both explained in `storageReport` (server/store/pg.js):
 * files still labelled with a conversation that was deleted, and uploads older
 * than a day that were never sent and sit on no project's shelf. The daily sweep
 * removes both from now on; this is for what built up before it did, and for
 * seeing the numbers.
 *
 * `--move` is the deployment's heartbeat move (server/blobs/move.js) with no budget, saying how far
 * it got after every batch. It needs the four R2_* settings, here or in .env. Ctrl-C finishes the
 * file in hand and stops (a second Ctrl-C stops at once; on the local database its own handler
 * closes it at once instead); either way no row is cleared before its copy is checked, and at most
 * the copy in hand is left with no row to name it. `--compact` compacts the file tables whatever
 * the last compaction says, and without the R2_* settings it compacts without moving anything.
 *
 * Opening the store applies pending schema changes, as `schema-status.js`
 * explains — pointing this at production brings that database up to date too.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

/** The same minimal .env loader `server/index.js` uses. */
function loadEnvFile() {
  const file = path.resolve(here, '../.env');
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadEnvFile();

const apply = process.argv.includes('--apply');
const moving = process.argv.includes('--move');
const compacting = process.argv.includes('--compact');
const OBJECT_STORAGE = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'];
const store = await initStore();

const size = (bytes) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
    : bytes >= 1024 ** 2
      ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
      : `${Math.round(bytes / 1024)} KB`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const mb = (bytes) => `${(bytes / 1024 ** 2).toFixed(1)} MB`;
// How many of the largest tables are named; the rest are one line.
const SHOWN_TABLES = 8;

function print(report, title) {
  const free = report.detached.bytes + report.unsent.bytes;
  console.log(`\n  ${bold(title)}  ${dim(`(${store.kind})`)}\n`);
  console.log(`  Database in total              ${size(report.databaseBytes)}`);
  console.log(`  Stored files                   ${report.files.count} · ${size(report.files.bytes)}`);
  console.log(`  Earlier drafts of files        ${size(report.versionsBytes)}`);
  console.log(`  Kept in the database           ${report.inDatabaseCount} · ${size(report.inDatabaseBytes)}`);
  console.log(`  Kept in object storage         ${report.inObjectStoreCount} · ${size(report.inObjectStoreBytes)}`);
  const tables = report.tables || [];
  if (tables.length) {
    console.log(dim('\n  Largest tables'));
    for (const t of tables.slice(0, SHOWN_TABLES)) console.log(dim(`    ${t.name.padEnd(28)} ${size(t.bytes)}`));
    const rest = tables.slice(SHOWN_TABLES);
    if (rest.length) console.log(dim(`    ${`${rest.length} more`.padEnd(28)} ${size(rest.reduce((a, t) => a + t.bytes, 0))}`));
  }
  console.log('');
  console.log(`  Of a deleted conversation      ${report.detached.count} · ${size(report.detached.bytes)}`);
  console.log(`  Never sent, on no shelf        ${report.unsent.count} · ${size(report.unsent.bytes)}`);
  console.log(`  ${bold('Can be freed')}                   ${bold(size(free))}`);
  if (report.lostOriginals) {
    console.log(
      dim(
        `\n  ${report.lostOriginals} project source(s) have lost their original file (the old sweep removed it).\n` +
          '  Their text is still on the shelf and still answers questions; they are left alone.\n' +
          '  Upload the file again if you want to open or download it.',
      ),
    );
  }
  console.log('');
}

/** Where this is pointed — a host and database name, never the credentials in the URL. */
function target() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) return 'the local database';
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname}`;
  } catch {
    return 'the database in DATABASE_URL';
  }
}

/**
 * Deleting reaches every account's files at once and cannot be undone, so it
 * is asked for in words first (CODE-044; CLAUDE.md §6). `--yes` is the
 * deliberate way past the question; with no terminal to ask in and no `--yes`,
 * nothing is deleted.
 */
async function confirmed(count) {
  if (process.argv.includes('--yes')) return true;
  if (!process.stdin.isTTY) {
    console.log('  --apply deletes across every account. Run it in a terminal to confirm, or add --yes. Nothing was deleted.\n');
    return false;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`  Delete ${count} file(s) from ${target()}, across every account? Type "delete" to go on: `);
  rl.close();
  if (answer.trim() === 'delete') return true;
  console.log('  Nothing was deleted.\n');
  return false;
}

const before = await store.storageReport();
const waiting = before.detached.count + before.unsent.count;
print(before, apply ? 'Before' : 'Storage — preview, nothing deleted');

if (apply && waiting && (await confirmed(waiting))) {
  const gone = await store.pruneUnreachableFiles();
  console.log(`  Deleted ${gone.detached} file(s) of deleted conversations and ${gone.unsent} never-sent upload(s).`);
  print(await store.storageReport(), 'After');
  console.log(dim('  Postgres reuses the freed space for new rows; the database size shrinks only after a VACUUM FULL.\n'));
} else if (!apply && waiting > 0) {
  console.log(dim('  Run again with --apply to delete them.\n'));
}

/** Every file still in the database to object storage, saying how far it got after each batch. */
async function moveEverything() {
  const stop = new AbortController();
  const interrupted = () => {
    if (stop.signal.aborted) process.exit(130);
    stop.abort();
    console.log('\n  Stopping after the file in hand (Ctrl-C again to stop at once). No row is cleared before its copy is checked.');
  };
  process.on('SIGINT', interrupted);
  console.log(`  Moving every file still in ${target()} to object storage…`);
  try {
    const done = await moveToObjectStorage({
      store,
      signal: stop.signal,
      onProgress: (p) => console.log(`  moved ${p.moved} files (${mb(p.movedBytes)}), ${p.left} left`),
    });
    console.log(`\n  ${bold(`Moved ${done.moved} files (${mb(done.movedBytes)}), ${done.left} left.`)}`);
    if (done.skipped) console.log(dim(`  ${done.skipped} changed while they were copied; the next run moves them.`));
    if (done.failed) console.log(dim(`  ${done.failed} could not be copied, or their copy did not match, so they stay in the database (the log above says which). Run again to retry.`));
    return done.failed ? 1 : 0;
  } catch (err) {
    console.error(`\n  Stopped: ${String(err?.message || err).slice(0, 300)}\n  Every row that was not moved keeps its bytes; run it again once the cause is fixed.\n`);
    return 1;
  } finally {
    process.off('SIGINT', interrupted);
  }
}

let exitCode = 0;
if (moving || compacting) {
  // `--move` with nowhere to move to stops there; `--compact` alone still compacts.
  let goOn = true;
  if (blobBackend() === 'r2') {
    exitCode = await moveEverything();
  } else {
    // Names only, never a value.
    const missing = OBJECT_STORAGE.filter((name) => !String(process.env[name] ?? '').trim());
    const why =
      missing.length === OBJECT_STORAGE.length
        ? 'none of them is set'
        : missing.length
          ? `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing`
          : 'R2_ACCOUNT_ID is not a usable account id';
    console.log(`\n  Files stay in the database here: object storage needs ${OBJECT_STORAGE.slice(0, -1).join(', ')} and ${OBJECT_STORAGE.at(-1)}, and ${why}. Nothing was moved.`);
    if (moving) {
      exitCode = 1;
      goOn = false;
    }
  }
  if (compacting && goOn) {
    print(await store.storageReport(), 'Before compacting');
    const compacted = await compactFileTables({ force: true, store });
    if (compacted.ran) {
      print(await store.storageReport(), 'After compacting');
      console.log(`  The file tables went from ${size(compacted.before)} to ${size(compacted.after)}.\n`);
    } else {
      console.log(`  The file tables were not compacted (${compacted.why}); the log above says why.\n`);
      exitCode = 1;
    }
  }
}

await store.close?.();
process.exit(exitCode);

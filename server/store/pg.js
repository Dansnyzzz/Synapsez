import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { vnDay } from '../billing/period.js';
import {
  BlobChanged,
  BlobMissing,
  BlobTooLarge,
  BlobUnavailable,
  blobBackend,
  getBlob,
  newBlobKey,
  putBlob,
  recordableEtag,
  removeBlobs,
  storedTypeOf,
} from '../blobs/index.js';
import { mapWithLimit } from '../util/parallel.js';
import { log } from '../util/trace.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Split schema.sql into individual statements.
 *
 * Comments are stripped first: a naive split on ';' breaks the moment a comment
 * contains one, which is exactly the kind of failure that only shows up on a
 * fresh database. Quote state is tracked so a ';' or '--' inside a string
 * literal is left alone.
 *
 * It understands single-quoted strings with `''` escapes, `--` line comments,
 * nested `/* … *\/` block comments, and dollar-quoting — both `$$ … $$` and the
 * tagged `$body$ … $body$`, matched exactly as Postgres matches them.
 *
 * Dollar-quoting is the one that matters, and it used to be missing. It is how
 * every conditional backfill is written —
 *
 *     DO $$ BEGIN IF NOT EXISTS (…) THEN UPDATE …; END IF; END $$;
 *
 * — and without it the semicolons inside the block split it into fragments that
 * each fail as a syntax error in SQL that is perfectly good. Every statement in
 * schema.sql today is still a plain CREATE or ALTER, so nothing has depended on
 * it yet; it is handled now so that the next non-trivial migration is a
 * migration rather than an afternoon.
 */
export function splitStatements(sql) {
  const statements = [];
  let current = '';
  let inString = false;

  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i];

    if (inString) {
      current += char;
      // '' is an escaped quote inside a Postgres string literal.
      if (char === "'") inString = sql[i + 1] === "'" ? (current += sql[++i], true) : false;
      continue;
    }

    if (char === "'") {
      inString = true;
      current += char;
      continue;
    }

    /**
     * Dollar-quoting: `$$ … $$` and the tagged `$body$ … $body$`.
     *
     * This is the form every non-trivial migration reaches for, because it is
     * the only way to write a conditional backfill:
     *
     *     DO $$ BEGIN IF NOT EXISTS (…) THEN UPDATE …; END IF; END $$;
     *
     * Without this the semicolons *inside* the block split it into fragments,
     * each of which fails as a syntax error in SQL that is perfectly good. The
     * header comment used to warn about this and leave it unhandled, on the
     * grounds that schema.sql had no such block yet — which made the failure
     * something the next person to write one would discover the hard way.
     *
     * The tag is copied verbatim and matched exactly, which is what Postgres
     * does: `$a$ … $a$` and `$$ … $$` do not terminate each other.
     */
    const dollar = char === '$' ? /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(sql.slice(i)) : null;
    if (dollar) {
      const tag = dollar[0];
      const end = sql.indexOf(tag, i + tag.length);
      // Unterminated: take the rest verbatim rather than silently splitting it.
      const stop = end === -1 ? sql.length : end + tag.length;
      current += sql.slice(i, stop);
      i = stop - 1;
      continue;
    }

    // A line comment runs to the newline.
    if (char === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      current += '\n';
      continue;
    }

    // A block comment. Postgres nests these; so does this.
    if (char === '/' && sql[i + 1] === '*') {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') (depth += 1, i += 2);
        else if (sql[i] === '*' && sql[i + 1] === '/') (depth -= 1, i += 2);
        else i += 1;
      }
      i -= 1;
      current += ' ';
      continue;
    }

    if (char === ';') {
      statements.push(current);
      current = '';
      continue;
    }

    current += char;
  }

  statements.push(current);
  return statements.map((s) => s.trim()).filter(Boolean);
}

/**
 * Neon/Postgres store. Uses the HTTP driver, which is what you want on Vercel:
 * no connection pool to leak across serverless invocations.
 *
 * **A trap worth knowing before you touch a `bigint` column here.** The two
 * drivers this file runs on disagree about `int8`. PGlite parses it to a JS
 * **number** (falling back to BigInt only outside the safe range); Neon inherits
 * `pg-types`, whose int8 parser is `String`. So `input_tokens`, `output_tokens`,
 * `messages.seq`, `doc_chunks.mtime`, `shared_models.context` and every
 * `COUNT(*)::bigint` come back as numbers on a laptop and as strings on Vercel.
 *
 * Every read of those today goes through `Number(...)` — deliberately, and it is
 * why this has never bitten. But nothing *enforces* it: the next person to write
 * `row.input_tokens + row.output_tokens` gets 30 locally and "1020" in
 * production, and every test passes, because the suites run on PGlite.
 *
 * There is no honest test for this from here: asserting the coercion on PGlite
 * proves nothing about the driver that behaves differently. So it is written
 * down instead. The rule is simply: coerce at the boundary, always, and keep
 * comparisons on these columns in SQL rather than in JS.
 *
 * Every user-owned query takes `userId` and filters on it. That parameter is
 * the tenancy boundary — it always comes from the verified session, never from
 * anything the client sent.
 */
/**
 * Bumped whenever schema.sql changes. A database already stamped with this
 * value skips the DDL entirely.
 *
 * The statements are all idempotent, so running them was never *wrong* — but
 * on a serverless deployment every cold start paid for thirty HTTP round-trips
 * to discover there was nothing to do. One cheap SELECT answers the same
 * question.
 *
 * **Adding anything to schema.sql without bumping this does nothing at all on
 * a database that already exists**, and nothing catches it: every test starts
 * from an empty folder, where the DDL runs regardless of the stamp. It is
 * only the machine that has been running the app for a while — which is
 * everybody's, eventually — that gets a missing column and a query that
 * fails. `test/schema.test.mjs` exists to make that impossible to miss again.
 *
 *   7  projects, project_files, chats.project_id
 *   8  doc_chunks — the indexed-document store behind search_docs
 *   9  projects.pinned, projects.archived_at
 *  10  attachment_versions — the history behind the version switcher
 *  11  shared_models.max_output — the real output cap, so a request stops
 *      asking every model for 32000 tokens it may not produce
 *  12  mcp_servers — the Model Context Protocol servers an account plugs in,
 *      which is what makes the tool list open rather than fixed
 *  13  devices.browser_mode — added when the browser was choosable per
 *      computer. The choice was removed again and nothing reads the column
 *      now; it is left in place because dropping a column is a migration
 *      that risks data for no gain
 *  14  workflows and workflow_runs — a job with several steps that keeps its
 *      position, so an invocation cut off at the 300s ceiling is resumed
 *      rather than started again from the top
 *  15  usage_events.cache_read_tokens and .role, so cached prompt tokens are
 *      priced at the rate they were billed at and spend that never went
 *      through the agent loop stops being invisible; and
 *      doc_chunks_search_idx, which is the shape the vector search actually
 *      asks for
 *  16  indexes for the queries that were reading whole tables — the four-second
 *      job poll, the four unindexed foreign keys a user deletion cascades
 *      through, the three sweep pruners, both shelf orderings, the pairing code
 *      lookup; plus scheduled_tasks.run_state/lease_until/started_at so a task
 *      cut off mid-run stops for a person instead of repeating every hour, and
 *      chats.run_lock_seq so a resuming run evicts the previous holder of the
 *      lease rather than joining it
 *  17  the four predicates 16 missed — usage_events.created_at and
 *      attachments.created_at, which the sweep pruners filter on alone while
 *      every index over them leads with user_id; shared_models.provider; and
 *      tool_jobs.device_id — plus the unique pairing code that 16 wrote down
 *      as needed and deferred, partial over unclaimed rows and backfilled
 *      first, so an installer can no longer be told the wrong account
 *  18  chats.next_seq, a per-conversation counter that appendMessage bumps, so
 *      two appends at once cannot both number themselves MAX(seq)+1; backfilled
 *      from the messages already there before its default is set. Deliberately
 *      not a unique (chat_id, seq) — that needs existing collisions renumbered,
 *      and renumbering would move the seq a summary's `covers` points at
 *  19  project_files.kind, .attachment_id and .thumb — a source keeps the file
 *      it came from, so the shelf can show it, open it and give it back,
 *      rather than keeping only the text that was read out of it
 *  20  scheduled_tasks.project_id and .policy, and a nullable next_run_at — a
 *      task can belong to a project, can say what it may do unwatched, and can
 *      be manual-only rather than scheduled so far ahead it never fires
 *  21  chats.archived_at, .unread and .chat_group — a conversation filed under
 *      a project can be put away without being destroyed, flagged as not
 *      finished with, and gathered under a name somebody invented
 *  22  shared_models.expires_at — the date the provider stops serving a model,
 *      so a free model leaves the Free list the day its free period ends
 *      rather than at the next refresh, and the picker can warn before then
 *  23  scheduled_tasks.ends_on and workflows.ends_on — a repeat can stop on a
 *      date ("every morning until the 30th") instead of only never
 *  24  attachments.thumb — the small picture of a sent file, so a message draws
 *      its tiles without downloading the file or rendering a PDF again
 *  25  attachments.share_token — a public link to something the assistant
 *      made, null while private, cleared to take the link back
 *  26  shared_models.reasoning, so the effort dial reaches every model that
 *      reasons; attachments.vision_text, what a vision model read in a picture
 *      or a scan for a model that cannot look itself
 *  27  chats.share_token and .shared_at — a conversation shared by link, as it
 *      was at the moment it was shared
 *  28  chats.incognito — a conversation kept out of history and memory, swept
 *      a day after its last use; audit_events — the account's security record
 *  29  mcp_shared — a stdio MCP server checked once on a scratch machine, so
 *      the next account adds it at once; chats.shared_title — a shared
 *      conversation's title as it stood when shared (PRV-013)
 *  30  attachments.origin 'step' — the cloud browser's step screenshots, moved
 *      off the Files shelf; the ones already stored are reclassified in place
 *  31  chats.context_parts — the last step's breakdown of the context window,
 *      read back by the gauge when a conversation is opened
 *  32  users.username — a name to sign in with beside the email, unique in
 *      lower case, nullable for the accounts made before it
 *  33  sessions — one row per sign-in, so a device can be listed and signed
 *      out on its own; feedback — what somebody sent from Give feedback, with a
 *      conversation's copy only when they chose to include it
 *  34  skills.files — the files a skill carries beside its instructions, from
 *      the Create a skill editor or an uploaded .zip/.skill
 *  35  feedback.message_id / issue / answer — feedback on one answer, from the
 *      button beside its copy button: which turn, what kind of problem, and
 *      that turn as it ran (tool calls, results, model), for the administrators
 *  36  users.is_owner / admin_permissions — one owner, the first administrator,
 *      who says what each other administrator may do (server/adminRoles.js)
 *  37  user_themes, user_titles, theme_badges, ranking_board, ranking_settled,
 *      usage_lifetime — themes, the monthly and yearly boards, titles
 *  38  attachments.derived_from, shared_models.hears / watches
 *  39  chats.run_stop_at — a stopped run has yet to finish writing; theme_badges
 *      .quarter, user_themes.grant_quarter — the boards run by quarter, and a
 *      month's prize becomes its quarter's; event_claims — an event's limited
 *      places; provider_outcomes — what each provider answered, by status
 *  40  workflows.policy / project_id — the Bot page; top_ups — money put in, which
 *      the sponsor titles count; event_mail — who was told about an event;
 *      user_themes.by_hand — a theme an administrator gave
 *  41  skills.shared_at / hidden_at / scan, skill_adds — a skill shared to Discover,
 *      an administrator's hiding of it, and the people who added it by reference
 *  42  bots, bot_groups, bot_group_members, bot_memory; chats.bot_id / bot_group_id;
 *      usage_events.bot_id — the Bot page
 *  43  bots.hue — a creature two bots share, told apart by its colour;
 *      scheduled_tasks.bot_id — a bot's own scheduled tasks; incognito chats with a bot
 *  44  bot_groups.pending / notice / model — a round that runs in segments; bot_memory
 *      pins, folded text, turn, soft delete; bots.instructions_prev / review_every;
 *      chats.memory_snapshot — the Bot page core (server/bots/rounds.js, memory.js)
 *  45  finance_cache — market data shared across accounts (server/finance/cache.js)
 *  46  bots.paused_at / pinned_at, bot_groups.pinned_at, chats.read_seq,
 *      scheduled_tasks.bot_group_id / missed, usage_events.reasoning_tokens / origin
 *      — the Bot page's team features (spec B)
 *  47  scheduled_tasks.trigger, hook_routes, hook_receipts, bot_waits, telegram_inbound,
 *      outbox — work that starts outside the app (spec C)
 *  48  shared_models.efforts / reasoning_mandatory — the effort levels each model takes,
 *      so the reasoning dial asks a model only for what it lists (openaiCompatible.js)
 *  49  row-level security on every table, no policy — Supabase's Data API roles reach no row
 *  50  bot_memory.valid_from / invalid_at / chain_id / closed_by / closed_turn and
 *      chat_id / message_seq / outside_from — a bot's memory keeps the versions a bot
 *      or a review replaced, and where each was saved (server/bots/memory.js)
 *  51  skills.previous — the words before the assistant last changed a skill, to restore
 *  52  service_keys — several keys per deployment service (keyPool.js)
 *  53  billing — balances, orders, transfers, subscriptions, promo codes, receipts, e-invoices (spec B1)
 *  54  attachments / attachment_versions .blob_key / .blob_etag, attachments.pending_until, .thumb_key
 *      on attachments and project_files, blob_trash and its triggers — file bytes and previews in
 *      object storage (server/blobs/), and no deletion that leaves an object behind
 *  55  shared_models.price_over — what a long prompt costs, where a provider's list says so (models.js);
 *      chats.fold_refused — a fold that could not finish, so it is not asked again at once (compact.js)
 *  56  users.email and .password_hash may be NULL for a guest, and only for one; users_role_idx (guests.js)
 */
export const SCHEMA_VERSION = 56;

/** How long a forgotten bot memory entry waits for Undo before it is deleted for good. */
export const FORGOTTEN_KEEP_MS = 10 * 60_000;

/**
 * How long a bot memory version a bot or a review replaced is kept (schema 50), and how
 * long an account note's event stays listed for the person after its date: after that,
 * each is deleted for good in the sweep (owner, 2026-11-12).
 */
export const MEMORY_HISTORY_DAYS = 90;
export const EXPIRED_EVENT_DAYS = 30;

/**
 * How long a run lease may go untouched before another run may take it.
 *
 * Exported because two places have to agree on it and did not: this is what
 * `claimChatRun` treats as dead, while the message-edit route used its own
 * 120s — so between 75s and 120s a conversation could be claimed by a new run
 * and still refuse edits, for no reason anybody could see. One number now.
 */
export const RUN_LEASE_STALE_MS = 75_000;

/**
 * How many earlier drafts of a generated document are kept.
 *
 * Each one is a full copy of the file's bytes, and nothing pruned them, so this
 * was the fastest-growing table in the database. Twenty covers what the history
 * is actually for — going back past a change you regret — without keeping every
 * draft of a document rewritten fifty times.
 */
const KEEP_VERSIONS = 20;

/**
 * The largest a single stored file may be.
 *
 * Defined here because this is the one place every write passes through.
 * `saveGenerated` checked it and the two *rewrite* paths did not — a document
 * the assistant regenerated could grow without any limit at all, and each
 * oversized copy was then filed as a version as well. `attachments.js` imports
 * this rather than keeping a second number.
 */
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

// The largest a single stored file may be where this deployment keeps it (owner, 2026-11-20): 25 MB
// in object storage, MAX_ATTACHMENT_BYTES above while files stay in the database. A function, not a
// number, because the backend is read on every call (server/blobs/index.js), and every check of the
// limit (attachments.js, LIMITS for the browser, replaceAttachment, each read) goes through it.
const OBJECT_STORE_MAX_BYTES = 25 * 1024 * 1024;
export function maxAttachmentBytes() {
  return blobBackend() === 'r2' ? OBJECT_STORE_MAX_BYTES : MAX_ATTACHMENT_BYTES;
}

// File bytes in object storage (schema 54; plan 2026-11-20-r2-file-storage, Global Constraints):
//   - a batch read fetches at most four objects at once;
//   - a preview is read with a 200,000-byte limit, the most a preview may be (cleanThumb);
//   - the trash is emptied up to 2,000 keys a run, eight per call to storage, so the run's budget is
//     checked between calls rather than after the whole lot.
const READS_AT_ONCE = 4;
const PREVIEW_MAX_BYTES = 200_000;
const TRASH_BATCH = 2_000;
const TRASH_REMOVE_PER_CALL = 8;
// How long a key waits in the trash before it may be deleted (final review M-1).
const TRASH_MIN_AGE_MS = 60 * 60_000;
// How long a direct upload may be in flight before its row and object go (plan: 15 minutes).
const PENDING_MINUTES = 15;
// The columns that say where a row's bytes are. The store reads them and never hands them on: a caller
// that wants a key asks blobKeyOf, after the row has said whose file it is.
const STORAGE_COLUMNS = ['blob_key', 'blob_etag', 'thumb_key', 'pending_until', 'words', 'words_etag'];
// The most of a file's words kept beside it (schema 54, `attachments.words`): what a model is sent of
// a document's words (server/attachments.js, OFFICE_MAX_CHARS).
const WORDS_MAX_CHARS = 120_000;
// What storage itself says when a file cannot be read: each a plain sentence for the person.
const STORAGE_ERRORS = [BlobUnavailable, BlobChanged, BlobTooLarge, BlobMissing];
// A preview as a data URL: the three picture types cleanThumb lets through.
const THUMB_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;
// A preview's type from its first bytes, for one read back from storage, which hands back bytes only.
function pictureType(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/**
 * U+0000, which Postgres will not store.
 *
 * A raw NUL byte in a text parameter fails with "invalid byte sequence", and a
 * NUL inside JSON — which `JSON.stringify` writes as the escape `\u0000` — fails
 * jsonb with "unsupported Unicode escape sequence". It arrives from outside: a web
 * page, a PDF, a command's output. It carries no meaning in anything stored here,
 * and a whole workflow step was lost to one, so it is removed on the way in.
 */
// The character itself is the point of this pattern.
// eslint-disable-next-line no-control-regex
const NUL = /\u0000/g;
const withoutNul = (value) => (typeof value === 'string' && value.includes('\u0000') ? value.replace(NUL, '') : value);

/**
 * JSON for a jsonb column. NUL is removed from every string before encoding,
 * not from the encoded text afterwards: text somebody wrote containing a literal
 * backslash-u-0000 is encoded with an escaped backslash and must survive intact.
 */
const toJson = (value) => JSON.stringify(value, (key, item) => withoutNul(item));

// ── billing rows (schema 53) ─────────────────────────────────────────
// BIGINT comes back as a string from some drivers; money is whole đồng well inside 2^53,
// so every amount is read as a Number, and a fraction is refused before it reaches SQL.
const num = (v) => (v == null ? null : Number(v));
const asDate = (v) => (v == null ? null : v instanceof Date ? v : new Date(v));
function wholeVnd(v) {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Money is a whole number of đồng, never negative.');
  return n;
}
/** A date column as YYYY-MM-DD whatever the driver hands back. */
const asDay = (v) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const entryRow = (r) => r && ({
  id: num(r.id), userId: r.user_id, kind: r.kind, category: r.category, day: asDay(r.day), units: num(r.units),
  deltaVnd: num(r.delta_vnd), ref: r.ref, note: r.note, createdAt: asDate(r.created_at), balanceAfterVnd: r.balance_after == null ? null : num(r.balance_after),
});
const orderRow = (r) => r && ({
  id: r.id, userId: r.user_id, kind: r.kind, plan: r.plan, period: r.period, code: r.code, usdCents: num(r.usd_cents),
  rate: num(r.rate), rateSource: r.rate_source, priceVnd: num(r.price_vnd), creditVnd: num(r.credit_vnd), totalVnd: num(r.total_vnd),
  useBalance: r.use_balance, receivedVnd: num(r.received_vnd), status: r.status, expiresAt: asDate(r.expires_at),
  paidAt: asDate(r.paid_at), simulated: r.simulated, basis: r.basis ?? null, appliedAt: asDate(r.applied_at), createdAt: asDate(r.created_at),
}) || null;
const transferRow = (r) => r && ({
  id: num(r.id), dedupe: r.dedupe, sepayId: r.sepay_id, referenceCode: r.reference_code, gateway: r.gateway, accountNumber: r.account_number,
  amountVnd: num(r.amount_vnd), code: r.code, content: r.content, transactionAt: asDate(r.transaction_at), orderId: r.order_id,
  userId: r.user_id, outcome: r.outcome, via: r.via, creditedAt: asDate(r.credited_at), counted: !!r.counted, dueBefore: num(r.due_before), receivedAt: asDate(r.received_at),
}) || null;
const subscriptionRow = (r) => r && ({
  userId: r.user_id, plan: r.plan, period: r.period, status: r.status, periodStart: asDate(r.period_start), periodEnd: asDate(r.period_end),
  paidVnd: num(r.paid_vnd), autoRenew: r.auto_renew, cancelAtEnd: r.cancel_at_end, nextPlan: r.next_plan, nextPeriod: r.next_period,
  remindedAt: asDate(r.reminded_at), renewalOrder: r.renewal_order, anchorAt: asDate(r.anchor_at), lastOrder: r.last_order ?? null, startedAt: asDate(r.started_at), updatedAt: asDate(r.updated_at),
}) || null;
const promoRow = (r) => r && ({
  code: r.code, creditVnd: num(r.credit_vnd), maxUses: num(r.max_uses), used: num(r.used), expiresAt: asDate(r.expires_at),
  active: r.active, createdBy: r.created_by, createdAt: asDate(r.created_at),
}) || null;
const receiptRow = (r) => r && ({
  number: r.number, userId: r.user_id, transferId: num(r.transfer_id), orderId: r.order_id, amountVnd: num(r.amount_vnd),
  lines: typeof r.lines === 'string' ? JSON.parse(r.lines) : r.lines, buyerSealed: r.buyer_sealed, issuedAt: asDate(r.issued_at),
}) || null;
const INVOICE_SOURCE = `SELECT o.id, o.user_id, o.kind, o.plan, o.period, o.total_vnd,
  (SELECT t.amount_vnd FROM sepay_transfers t WHERE t.order_id = o.id AND t.via <> 'simulated' AND t.outcome IN ('applied', 'over', 'topup') ORDER BY t.id LIMIT 1) AS transfer_vnd
  FROM billing_orders o`;
const invoiceSourceRow = (r) => r && ({
  id: r.id, userId: r.user_id, kind: r.kind, plan: r.plan, period: r.period, totalVnd: num(r.total_vnd), amountVnd: r.transfer_vnd == null ? null : num(r.transfer_vnd),
}) || null;
const einvoiceRow = (r) => r && ({
  orderId: r.order_id, referenceCode: r.reference_code, trackingCode: r.tracking_code, status: r.status, error: r.error, updatedAt: asDate(r.updated_at),
  // When its order was paid (only from the queries that join it): the age a stuck invoice is judged by.
  paidAt: r.paid_at === undefined ? null : asDate(r.paid_at),
}) || null;

/**
 * A phrase as an ILIKE pattern, or null for none. Its own `%`, `_` and `\` are
 * searched for, not obeyed — `\` first, or it would escape the escapes (see
 * searchChats, where a lone `%` once matched every message there was).
 */
const likeOf = (query) => {
  const text = String(query ?? '').trim().slice(0, 200);
  return text ? `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%` : null;
};
/** One page of a Your-data list: between 1 and 100 rows, from a row that exists. */
const pageSize = (limit) => Math.min(Math.max(Math.trunc(Number(limit)) || 20, 1), 100);
const pageStart = (offset) => Math.min(Math.max(Math.trunc(Number(offset)) || 0, 0), 1_000_000);

export function createPgStore(connectionString) {
  // Accepts a driver instead of a URL — PGlite, a node-postgres pool, Neon's own
  // (a function with a `query`) — so the tenancy-isolation tests can run the real
  // SQL against an in-process Postgres, and `openDatabase` can pick per host.
  const sql =
    connectionString && typeof connectionString !== 'string' && typeof connectionString.query === 'function'
      ? connectionString
      : neon(connectionString);

  /**
   * Whether this database has pgvector — probed once, then remembered.
   *
   * Neon ships it; the in-process Postgres a laptop runs does not. Rather than
   * branching on which store we think we are, the question is asked of the
   * database itself, so a deployment that later gains the extension picks it up
   * on its next cold start and one that never has it is never asked twice.
   *
   * `null` means "not asked yet" and is distinct from `false`.
   */
  let vectorReady = null;


  let schemaReady = null;
  async function ready() {
    if (!schemaReady) {
      schemaReady = (async () => {
        try {
          const rows = await sql.query('SELECT value FROM settings WHERE key = $1', ['schema_version']);
          // `>=`, not `===`. An instance running older code must not decide that
          // a *newer* database needs its own older schema replayed over the top
          // — see the monotonic stamp below for the other half of this.
          if (Number(rows[0]?.value) >= SCHEMA_VERSION) return;
        } catch {
          // No `settings` table yet: this is a fresh database, so fall through
          // and build it.
        }

        const ddl = fs.readFileSync(path.join(here, 'schema.sql'), 'utf8');
        const statements = splitStatements(ddl);

        /**
         * One request, atomically, where the driver can do it.
         *
         * Replaying 80-odd DDL statements one at a time is 80 round trips, and
         * after a version bump *every* cold-starting instance does it at the
         * same moment. Concurrent `CREATE TABLE IF NOT EXISTS` on the same
         * object is a known Postgres race — `IF NOT EXISTS` is a check, not a
         * lock — and it surfaces as `duplicate key value violates unique
         * constraint "pg_type_typname_nsp_index"`. In a transaction the loser
         * rolls back cleanly instead of half-applying.
         *
         * The driver-object path — PGlite on a laptop, and the tests — has no
         * `transaction`, and used to run the statements bare. A failure half
         * way (a disk filling, the process killed during a version bump) left
         * the first half applied and the rest not: a schema matching no version
         * of the code. The one connection that driver wraps takes an explicit
         * BEGIN/COMMIT, and Postgres DDL is transactional, so it gets the same
         * all-or-nothing the Neon path has. Nothing in schema.sql refuses to run
         * in a transaction — the Neon path already proves that on every deploy.
         */
        if (typeof sql.transaction === 'function') {
          await sql.transaction(statements.map((stmt) => sql.query(stmt)));
        } else {
          await sql.query('BEGIN');
          try {
            for (const stmt of statements) await sql.query(stmt);
            await sql.query('COMMIT');
          } catch (err) {
            await sql.query('ROLLBACK').catch(() => {});
            throw err;
          }
        }

        /**
         * The stamp only ever goes up.
         *
         * Written last, so a failed replay leaves the database unstamped and the
         * next boot starts over — that part was already right. What was missing
         * is the guard against going *backwards*: during a rollback or a staged
         * rollout, an instance on older code read stamp 15, saw `15 !== 14`,
         * replayed its own older schema and stamped the database down to 14.
         * The next new-code cold start then saw `14 !== 15` and replayed
         * everything again — a full DDL replay on nearly every cold start, which
         * is exactly when the concurrency race above is most likely to fire.
         */
        await sql.query(
          // `value` is JSONB, so both sides are extracted with `#>>` and cast.
          // The parameter needs its own `::jsonb` — it arrives as text.
          `INSERT INTO settings (key, value) VALUES ('schema_version', $1::jsonb)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
            WHERE (settings.value #>> '{}')::int < (EXCLUDED.value #>> '{}')::int`,
          [toJson(SCHEMA_VERSION)],
        );
      })();
    }
    /**
     * A failed replay must not poison the instance.
     *
     * `schemaReady` was memoised including its rejection, and `q()` awaits it on
     * every query — so one transient failure meant that warm instance returned
     * the same error for the rest of its life rather than ever retrying.
     */
    return schemaReady.catch((err) => {
      schemaReady = null;
      throw err;
    });
  }

  const q = async (text, params = []) => {
    await ready();
    // Every query passes here, so no text column can be handed a NUL byte.
    return sql.query(text, params.map(withoutNul));
  };

  // ── where a file's bytes are (schema 54; server/blobs/) ─────────────
  // Objects a write may have left with no row to hold them: a put whose answer never came, or a row
  // that did not go in. Queued in the trash, which the sweep empties, so nothing is left behind even
  // when storage cannot be asked just now. Best effort: the error that brought the caller here is
  // the one it hears.
  const queueTrash = async (keys) => {
    const list = keys.filter(Boolean);
    if (list.length) await q('INSERT INTO blob_trash (key) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING', [list]).catch(() => {});
  };
  // Removed now if storage will, queued for the sweep otherwise. Only where no row can hold the keys
  // (a write that answered with no row). A write that threw is not that: the reply may have been lost
  // after the database committed, and the row would then point at an object removed under it. Those
  // keys are queued instead (queueTrash), and the trash run spares any key a row holds (review, I-1).
  const forgetBlobs = async (keys) => {
    const list = keys.filter(Boolean);
    if (!list.length) return;
    const { failed } = await removeBlobs(list).catch(() => ({ failed: list }));
    await queueTrash(failed);
  };
  // A new row's bytes, where this deployment keeps them: put in object storage before the row is
  // written, so a row never points at nothing; or kept in the row, as before. A file kept on the
  // cloud computer (`origin: 'machine'`) has no bytes here at all and stays a row with empty `data`.
  // `etag` is what every later read is pinned to; putBlob refuses an answer without one, so a row
  // never records an empty one.
  async function placeBytes(id, { data, mime, name, origin = null }) {
    const base64 = String(data ?? '');
    if (blobBackend() !== 'r2' || origin === 'machine') return { data: base64, blobKey: null, blobEtag: null };
    const key = newBlobKey(id);
    try {
      const { etag } = await putBlob(key, Buffer.from(base64, 'base64'), { ...storedTypeOf(mime), name });
      return { data: null, blobKey: key, blobEtag: etag || null };
    } catch (err) {
      await queueTrash([key]);
      throw err;
    }
  }
  // A preview, where this deployment keeps them (owner, 2026-11-20): a data URL in the row, or its
  // picture at the file's key with `-thumb`. A preview is a nicety, so one that cannot be kept is
  // dropped, never the reason a file is refused.
  async function placeThumb(id, thumb) {
    if (!thumb) return { thumb: null, thumbKey: null };
    if (blobBackend() !== 'r2') return { thumb, thumbKey: null };
    const picture = THUMB_URL.exec(String(thumb));
    if (!picture) return { thumb: null, thumbKey: null };
    const key = `${newBlobKey(id)}-thumb`;
    try {
      await putBlob(key, Buffer.from(picture[2], 'base64'), { type: picture[1], disposition: 'inline' });
      return { thumb: null, thumbKey: key };
    } catch {
      await queueTrash([key]);
      return { thumb: null, thumbKey: null };
    }
  }
  // A row as a getter hands it back: `data` as base64 wherever the bytes are, and nothing of where.
  // A read that fails throws the store's own error (BlobUnavailable, BlobChanged, BlobTooLarge,
  // BlobMissing), each a plain sentence with a status, so the file is unreadable rather than wrong.
  const withoutStorage = (row) => {
    const out = { ...row };
    for (const column of STORAGE_COLUMNS) delete out[column];
    return out;
  };
  async function withBytes(row) {
    if (!row) return null;
    const out = withoutStorage(row);
    if (row.blob_key) {
      const bytes = await getBlob(row.blob_key, { maxBytes: maxAttachmentBytes(), etag: row.blob_etag ?? undefined });
      out.data = bytes.toString('base64');
    }
    return out;
  }
  // Several, four reads at a time. One that cannot be read stays in the batch with no `data` and
  // `unreadable`, the sentence why (Task 2 review, I-2): the turn says so in its place, rather than
  // leave it out as though it had been sent long ago. Storage's own errors have been logged by
  // server/blobs/; anything else is logged here, by the file id's first 8 characters and the
  // error's name only, and the person reads the storage sentence.
  async function withBytesEach(rows) {
    return mapWithLimit(rows, READS_AT_ONCE, async (row) => {
      try {
        return await withBytes(row);
      } catch (err) {
        const known = STORAGE_ERRORS.some((kind) => err instanceof kind);
        if (!known) log.warn('a stored file could not be read', { idHint: String(row.id).slice(0, 8), error: String(err?.name || 'Error') });
        const out = withoutStorage(row);
        delete out.data;
        out.unreadable = known ? err.message : new BlobUnavailable().message;
        return out;
      }
    });
  }
  // A preview as the routes serve it, a data URL, wherever it is kept; null when there is none.
  async function thumbOf(row) {
    if (!row) return null;
    if (!row.thumb_key) return row.thumb ?? null;
    let bytes;
    try {
      bytes = await getBlob(row.thumb_key, { maxBytes: PREVIEW_MAX_BYTES });
    } catch (err) {
      if (err instanceof BlobMissing) return null;
      throw err;
    }
    const type = pictureType(bytes);
    return type ? `data:${type};base64,${bytes.toString('base64')}` : null;
  }
  // The same preview as the picture itself, `{ type, bytes }`, for a route that serves it; null as
  // thumbOf is, and for a data URL that is not one of the three picture types.
  async function pictureOf(row) {
    const picture = THUMB_URL.exec(String((await thumbOf(row)) ?? ''));
    return picture ? { type: picture[1], bytes: Buffer.from(picture[2], 'base64') } : null;
  }
  // A shelf row as the page gets it: a preview held in storage is an address to fetch it from (the
  // route behind it, in app.js, reads it with getProjectFileThumb), one still in the database comes
  // inline, and never the key.
  const shelfRow = (projectId) => (row) => {
    if (!row) return row;
    const { thumb_key: key, ...rest } = row;
    if (!key) return rest;
    return { ...rest, thumb: null, thumbUrl: `/api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(row.id)}/thumb` };
  };
  // A direct upload while it is in flight, as the upload routes use it.
  const pendingOf = (row) => ({
    id: row.id,
    name: row.name,
    mime: row.mime,
    kind: row.kind,
    bytes: Number(row.bytes),
    chatId: row.chat_id ?? null,
    blobKey: row.blob_key,
    pendingUntil: row.pending_until,
  });

  return {
    kind: 'postgres',
    multiUser: true,

    async init() {
      await ready();
    },

    /**
     * Two narrow read-only questions, for diagnosing a database that disagrees
     * with the code.
     *
     * There is deliberately no general "run this SQL" method on this store —
     * every query is a named function with the account scoping written into it,
     * which is most of what makes the tenancy boundary hold. These two are the
     * exception and are shaped so they cannot become that door: one returns a
     * number, the other a boolean, and neither takes anything that reaches a
     * value clause.
     *
     * They exist because the failure they diagnose is genuinely hard to see from
     * outside. `schema.sql` runs only when the stamp differs, so a column the
     * code writes to can simply be absent — and `summary()` runs three queries
     * in a `Promise.all`, so the same stale database blames a different column
     * on each request. Two facts settle it: what the stamp says, and what the
     * columns actually are.
     */
    async schemaStamp() {
      try {
        const rows = await sql.query('SELECT value FROM settings WHERE key = $1', ['schema_version']);
        const value = Number(rows[0]?.value);
        return Number.isFinite(value) ? value : null;
      } catch {
        // No settings table at all: a database that has never been initialised.
        return null;
      }
    },

    async columnExists(table, column) {
      const rows = await sql.query(
        'SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2',
        [String(table), String(column)],
      );
      return rows.length > 0;
    },

    // ── users ───────────────────────────────────────────────────────
    // Accounts, never guests (1.36.0, Task 7): this count decides whether the deployment still needs its first
    // account, the one made its owner, and a visitor trying it out must not take that place.
    async countUsers() {
      const rows = await q("SELECT COUNT(*)::int AS n FROM users WHERE role <> 'guest'");
      return rows[0]?.n ?? 0;
    },
    // ── guests (1.36.0, Task 7; server/guests.js) ───────────────────
    // A guest: no email, no password, no name, made once Turnstile has passed.
    async createGuest({ id }) {
      await q("INSERT INTO users (id, email, name, password_hash, role) VALUES ($1, NULL, NULL, NULL, 'guest')", [id]);
      return this.getUserById(id);
    },
    async countGuests() {
      const rows = await q("SELECT COUNT(*)::int AS n FROM users WHERE role = 'guest'");
      return Number(rows[0]?.n ?? 0);
    },
    // A guest's conversations moved into the account it signed up for or in to, and the guest row deleted, in one
    // statement: the move and the delete happen together or not at all. Only from a guest, only into an account that
    // is not one, and never to itself, so no call can move one account's conversations into another.
    //
    // Only what fits (owner, 2026-12-01: "Chỉ chuyển phần vừa đủ"): a sign-in never deletes an account's own. The guest's
    // newest conversations are carried while the account has room under `keep` unpinned outside projects, and its pinned
    // ones while it has room under `pins`; a pin with no room is carried unpinned if there is room for that. An incognito
    // one is carried too, as it counts towards neither. Null is no limit (an administrator: chatLimit.js `unlimited`).
    // What is not carried goes with the guest row. What belongs to a conversation and carries its own `user_id` (its
    // files, its research, its worker jobs) moves with it; a run in progress loses its lease, so it stops rather than
    // writing on under the guest's id. The deleted row takes the rest (its settings, sessions, counts, and the
    // conversations not carried) with it, by the database's own cascade, which runs after the move.
    //
    // `held` is how many the guest had; `chats`, how many were carried.
    /** @param {string} guestId @param {string} accountId @param {{ keep?: number | null, pins?: number | null }} [room] */
    async adoptGuest(guestId, accountId, { keep = 20, pins = 10 } = {}) {
      if (!guestId || !accountId || guestId === accountId) return { chats: 0, held: 0, adopted: false };
      const limit = (n) => (n == null ? null : Math.max(0, Math.floor(Number(n) || 0)));
      const rows = await q(
        `WITH guest AS (
           SELECT g.id FROM users g, users a
            WHERE g.id = $1 AND g.role = 'guest' AND a.id = $2 AND a.role <> 'guest'
         ), account AS (
           SELECT (SELECT COUNT(*)::int FROM chats c
                    WHERE c.user_id = $2 AND c.bot_id IS NULL AND c.bot_group_id IS NULL AND NOT c.incognito
                      AND NOT c.pinned AND c.project_id IS NULL) AS loose,
                  (SELECT COUNT(*)::int FROM chats c
                    WHERE c.user_id = $2 AND c.pinned AND c.bot_id IS NULL AND c.bot_group_id IS NULL) AS pinned
         ), own AS (
           SELECT c.id, c.pinned, c.incognito, c.updated_at, c.created_at FROM chats c WHERE c.user_id IN (SELECT id FROM guest)
         ), as_pins AS (
           SELECT p.id FROM (
             SELECT o.id, ROW_NUMBER() OVER (ORDER BY o.updated_at DESC, o.created_at DESC, o.id) AS nth
               FROM own o WHERE o.pinned AND NOT o.incognito
           ) p, account x
            WHERE $4::int IS NULL OR p.nth <= GREATEST(0, $4::int - x.pinned)
         ), as_loose AS (
           SELECT l.id FROM (
             SELECT o.id, ROW_NUMBER() OVER (ORDER BY o.updated_at DESC, o.created_at DESC, o.id) AS nth
               FROM own o WHERE NOT o.incognito AND o.id NOT IN (SELECT id FROM as_pins)
           ) l, account x
            WHERE $3::int IS NULL OR l.nth <= GREATEST(0, $3::int - x.loose)
         ), moving AS (
           SELECT id FROM as_pins UNION SELECT id FROM as_loose UNION SELECT o.id FROM own o WHERE o.incognito
         ), moved AS (
           UPDATE chats c SET user_id = $2, run_lock_at = NULL, run_lock_by = NULL, pinned = (c.id IN (SELECT id FROM as_pins))
            WHERE c.user_id IN (SELECT id FROM guest) AND c.id IN (SELECT id FROM moving)
        RETURNING c.id
         ), files AS (
           UPDATE attachments f SET user_id = $2
            WHERE f.user_id IN (SELECT id FROM guest) AND f.chat_id IN (SELECT id FROM moved)
         ), research AS (
           UPDATE research_runs r SET user_id = $2
            WHERE r.user_id IN (SELECT id FROM guest) AND r.chat_id IN (SELECT id FROM moved)
         ), jobs AS (
           UPDATE tool_jobs t SET user_id = $2
            WHERE t.user_id IN (SELECT id FROM guest) AND t.chat_id IN (SELECT id FROM moved)
         ), gone AS (
           DELETE FROM users u WHERE u.id IN (SELECT id FROM guest) RETURNING u.id
         )
         SELECT (SELECT COUNT(*)::int FROM moved) AS chats, (SELECT COUNT(*)::int FROM own) AS held, (SELECT COUNT(*)::int FROM gone) AS gone`,
        [String(guestId), String(accountId), limit(keep), limit(pins)],
      );
      return { chats: Number(rows[0]?.chats || 0), held: Number(rows[0]?.held || 0), adopted: Number(rows[0]?.gone || 0) > 0 };
    },
    // Guests whose last message is older than `olderThanMs` (7 days: guests.js GUEST_KEEP_MS), deleted with everything
    // that was theirs: the conversations, their messages and files go by the database's cascade. One made that long ago
    // and never used goes too; one with a turn running now stays for the next sweep. Never an account.
    // Read from the messages themselves, not `chats.updated_at`, which a rename moves too (final review I-1 c): the privacy
    // notice says 7 days from the last message. The join is by `messages_chat_seq_idx` (chat_id first). `created_at` is
    // held to the same 7 days, so a guest is never deleted while its 7-day cookie (auth.js) could still carry it over.
    async sweepGuests(olderThanMs, limit = 500) {
      const cutoff = String(Math.max(0, Number(olderThanMs) || 0));
      const rows = await q(
        `DELETE FROM users u
          WHERE u.role = 'guest' AND u.id IN (
            SELECT g.id FROM users g
             WHERE g.role = 'guest' AND g.created_at <= NOW() - ($1 || ' milliseconds')::interval
               AND NOT EXISTS (SELECT 1 FROM chats c JOIN messages m ON m.chat_id = c.id
                                WHERE c.user_id = g.id AND m.created_at > NOW() - ($1 || ' milliseconds')::interval)
               AND NOT EXISTS (SELECT 1 FROM chats c
                                WHERE c.user_id = g.id AND c.run_lock_by IS NOT NULL
                                  AND c.run_lock_at > NOW() - ($3 || ' milliseconds')::interval)
             LIMIT $2)
        RETURNING u.id`,
        [cutoff, Math.max(1, Math.floor(Number(limit) || 500)), String(RUN_LEASE_STALE_MS)],
      );
      return rows.length;
    },
    async createUser(user) {
      await q(
        // The first administrator is the owner, however the account was made.
        `INSERT INTO users (id, email, name, password_hash, role, username, is_owner)
         VALUES ($1, $2, $3, $4, $5::text, $6, $5::text = 'admin' AND NOT EXISTS (SELECT 1 FROM users WHERE is_owner))`,
        [user.id, user.email, user.name ?? null, user.passwordHash, user.role, user.username ?? null],
      );
      return this.getUserById(user.id);
    },
    async getUserByEmail(email) {
      const rows = await q('SELECT * FROM users WHERE email = $1', [String(email).toLowerCase()]);
      return rows[0] ?? null;
    },
    /** By the name somebody signs in with — stored in lower case, so asked for in it. */
    async getUserByUsername(username) {
      const rows = await q('SELECT * FROM users WHERE username = $1', [String(username).toLowerCase()]);
      return rows[0] ?? null;
    },
    async getUserById(id) {
      const rows = await q('SELECT * FROM users WHERE id = $1', [id]);
      return rows[0] ?? null;
    },
    async listUsers() {
      return q(
        `SELECT u.id, u.email, u.username, u.name, u.role, u.created_at, u.last_seen_at,
                u.email_verified_at, u.suspended_at, u.monthly_token_limit, u.is_owner, u.admin_permissions,
                (u.worker_token IS NOT NULL) AS has_worker,
                (SELECT COUNT(*)::int FROM chats c WHERE c.user_id = u.id) AS chat_count,
                COALESCE((SELECT SUM(e.input_tokens + e.output_tokens) FROM usage_events e
                           WHERE e.user_id = u.id
                             AND e.created_at >= date_trunc('month', NOW())), 0)::bigint AS tokens_this_month
           FROM users u WHERE u.role <> 'guest' ORDER BY u.created_at ASC`,
      );
    },
    /**
     * One page of accounts, the busiest this month first, with how many there are
     * in all. Paged here rather than in the route so a deployment with thousands
     * of accounts never loads them all to show ten. Ties settle by name, then id,
     * so a page boundary never shuffles between two requests.
     */
    async listUsersPage({ page = 1, size = 20 } = {}) {
      const rows = await q(
        `SELECT * FROM (
           SELECT u.id, u.email, u.username, u.name, u.role, u.created_at, u.last_seen_at,
                  u.email_verified_at, u.suspended_at, u.monthly_token_limit, u.is_owner, u.admin_permissions,
                  (u.worker_token IS NOT NULL) AS has_worker,
                  (SELECT COUNT(*)::int FROM chats c WHERE c.user_id = u.id) AS chat_count,
                  COALESCE((SELECT SUM(e.input_tokens + e.output_tokens) FROM usage_events e
                             WHERE e.user_id = u.id
                               AND e.created_at >= date_trunc('month', NOW())), 0)::bigint AS tokens_this_month,
                  COUNT(*) OVER ()::int AS total_rows
             FROM users u WHERE u.role <> 'guest'
         ) t
         ORDER BY t.tokens_this_month DESC, lower(COALESCE(NULLIF(t.name, ''), t.email)) ASC, t.id ASC
         LIMIT $1 OFFSET $2`,
        [size, (page - 1) * size],
      );
      if (rows.length > 0) return { users: rows.map(({ total_rows: _t, ...u }) => u), total: rows[0].total_rows };
      // Past the last page there is no row to carry the count.
      const [{ n }] = await q("SELECT COUNT(*)::int AS n FROM users WHERE role <> 'guest'");
      return { users: [], total: n };
    },
    /**
     * Ordinary, active accounts whose email, name or username contains `text`: what the owner searches when choosing
     * who to make an administrator. Only the columns that picker draws, and a limit, so a deployment with thousands of
     * accounts never sends them all. A percent sign, an underscore or a backslash typed is taken literally.
     */
    async findUsers({ q: text = '', limit = 20 } = {}) {
      const like = `%${String(text).toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
      return q(
        `SELECT u.id, u.email, u.username, u.name, u.role, u.suspended_at
           FROM users u
          WHERE u.role NOT IN ('admin', 'guest') AND NOT u.is_owner AND u.suspended_at IS NULL
            AND (lower(u.email) LIKE $1 ESCAPE '\\' OR lower(u.name) LIKE $1 ESCAPE '\\' OR lower(u.username) LIKE $1 ESCAPE '\\')
          ORDER BY lower(COALESCE(NULLIF(u.name, ''), u.email)) ASC, u.id ASC
          LIMIT $2`,
        [like, limit],
      );
    },
    /** Every administrator, owner included: the Administrators list is never paged. */
    async listAdmins() {
      return q(
        `SELECT u.id, u.email, u.username, u.name, u.role, u.created_at, u.last_seen_at,
                u.email_verified_at, u.suspended_at, u.monthly_token_limit, u.is_owner, u.admin_permissions,
                (u.worker_token IS NOT NULL) AS has_worker,
                (SELECT COUNT(*)::int FROM chats c WHERE c.user_id = u.id) AS chat_count,
                COALESCE((SELECT SUM(e.input_tokens + e.output_tokens) FROM usage_events e
                           WHERE e.user_id = u.id
                             AND e.created_at >= date_trunc('month', NOW())), 0)::bigint AS tokens_this_month
           FROM users u WHERE u.role = 'admin' OR u.is_owner ORDER BY u.created_at ASC`,
      );
    },
    async touchUser(id) {
      await q('UPDATE users SET last_seen_at = NOW() WHERE id = $1', [id]);
    },
    async setUserRole(id, role) {
      if (role !== 'admin' && role !== 'user') throw new Error(`Unknown role "${role}".`);
      // Made an administrator with no owner on the deployment, this one is it. No
      // longer one, nothing it was given stays behind to come back with the role.
      await q(
        `UPDATE users SET role = $2::text,
                admin_permissions = CASE WHEN $2::text = 'user' THEN NULL ELSE admin_permissions END,
                is_owner = ($2::text = 'admin' AND (is_owner OR NOT EXISTS (SELECT 1 FROM users u WHERE u.is_owner AND u.id <> $1)))
          WHERE id = $1`,
        [id, role],
      );
    },
    /**
     * Make this account an administrator holding exactly these permissions, or
     * change what one already holds. Never the owner, whose powers are not a list.
     */
    async setAdminPermissions(id, permissions) {
      const rows = await q(
        `UPDATE users SET role = 'admin', admin_permissions = $2 WHERE id = $1 AND NOT is_owner RETURNING id`,
        [id, toJson(permissions)],
      );
      return rows.length > 0;
    },
    /**
     * Change the password, and make that mean what people assume it means.
     *
     * Bumping `session_epoch` invalidates every cookie already issued for this
     * account, because the epoch is signed into the cookie and compared on every
     * request. Without it a stolen session survived the one action taken to stop
     * it — for thirty days.
     */
    async setUserPassword(id, passwordHash) {
      await q(
        'UPDATE users SET password_hash = $2, session_epoch = session_epoch + 1 WHERE id = $1',
        [id, passwordHash],
      );
      // Also a session-independent way to lock out anyone holding an old reset link.
      await q("DELETE FROM auth_tokens WHERE user_id = $1 AND kind = 'reset'", [id]);
    },
    async updateUser(id, patch) {
      const columns = { name: 'name', role: 'role', monthlyTokenLimit: 'monthly_token_limit', username: 'username' };
      const fields = [];
      const values = [];
      for (const [key, column] of Object.entries(columns)) {
        if (!(key in patch)) continue;
        values.push(patch[key]);
        fields.push(`${column} = $${values.length}`);
      }
      if ('suspended' in patch) {
        fields.push(`suspended_at = ${patch.suspended ? 'NOW()' : 'NULL'}`);
      }
      if (!fields.length) return this.getUserById(id);
      values.push(id);
      await q(`UPDATE users SET ${fields.join(', ')} WHERE id = $${values.length}`, values);
      return this.getUserById(id);
    },
    async markEmailVerified(id) {
      await q('UPDATE users SET email_verified_at = NOW() WHERE id = $1', [id]);
    },

    // ── two-factor ──────────────────────────────────────────────────
    /** Stage a secret before it is confirmed; `enabled` stays null until then. */
    async setTotpSecret(id, encryptedSecret) {
      await q(
        'UPDATE users SET totp_secret = $2, totp_enabled_at = NULL, recovery_codes = NULL WHERE id = $1',
        [id, encryptedSecret],
      );
    },
    async enableTotp(id, codeHashes) {
      await q(
        'UPDATE users SET totp_enabled_at = NOW(), recovery_codes = $2 WHERE id = $1',
        [id, toJson(codeHashes)],
      );
    },
    async disableTotp(id) {
      await q(
        `UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL,
                          recovery_codes = NULL, totp_last_step = NULL
          WHERE id = $1`,
        [id],
      );
    },
    /**
     * Spend one 30-second TOTP step, and refuse to spend it twice.
     *
     * The comparison runs in SQL for the same reason the recovery codes do: two
     * simultaneous attempts with the same code must not both succeed. `>` rather
     * than `<>` also rejects an older step, so a replay cannot walk backwards.
     */
    async consumeTotpStep(id, step) {
      const rows = await q(
        `UPDATE users SET totp_last_step = $2
          WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)
      RETURNING id`,
        [id, String(step)],
      );
      return rows.length > 0;
    },
    /**
     * Spend one recovery code. The filter runs in SQL so two simultaneous
     * attempts cannot both succeed with the same code.
     */
    async consumeRecoveryCode(id, codeHash) {
      const rows = await q(
        `UPDATE users
            SET recovery_codes = COALESCE(
                  (SELECT jsonb_agg(c) FROM jsonb_array_elements(recovery_codes) AS c
                    WHERE c <> to_jsonb($2::text)),
                  '[]'::jsonb)
          WHERE id = $1 AND recovery_codes @> to_jsonb(ARRAY[$2::text])
      RETURNING id`,
        [id, codeHash],
      );
      return rows.length > 0;
    },
    /**
     * Hand the deployment over. In two steps, in this order: one index allows one
     * owner at a time, and between them there is none, which nothing can act on.
     */
    async transferOwnership(fromId, toId) {
      await q('UPDATE users SET is_owner = FALSE WHERE id = $1', [fromId]);
      await q(`UPDATE users SET is_owner = TRUE, role = 'admin', admin_permissions = NULL WHERE id = $1`, [toId]);
    },
    async deleteUser(id) {
      // Money records outlive the account (owner, 2026-11-12). One statement, so no credit can land between the
      // balance leaving and the account going, and the books balance whenever it is stopped: the user goes and the
      // cascade removes the balance row, where the database's own trigger (balances_forfeit) writes the forfeit entry
      // from what was actually in it; a receipt loses the buyer's details in the same statement.
      const gone = await q(
        `WITH r AS (UPDATE receipts SET buyer_sealed = NULL WHERE user_id = $1),
              u AS (DELETE FROM users WHERE id = $1 RETURNING is_owner)
         SELECT is_owner FROM u`,
        [id],
      );
      // A deployment always has an owner while it has an administrator: the longest-serving one.
      if (gone[0]?.is_owner) {
        await q(
          `UPDATE users SET is_owner = TRUE, admin_permissions = NULL
            WHERE id = (SELECT id FROM users WHERE role = 'admin' AND suspended_at IS NULL ORDER BY created_at ASC LIMIT 1)`,
        );
      }
    },

    // ── one-time links ──────────────────────────────────────────────
    async createAuthToken({ tokenHash, codeHash, userId, kind, expiresAt }) {
      // Only one live link per purpose: issuing a new one retires the old.
      await q('DELETE FROM auth_tokens WHERE user_id = $1 AND kind = $2', [userId, kind]);
      await q(
        `INSERT INTO auth_tokens (token_hash, code_hash, user_id, kind, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [tokenHash, codeHash ?? null, userId, kind, expiresAt],
      );
    },
    /**
     * Claim by typed code. Scoped to one account, so a six-digit code only has
     * to be unguessable for that account within its short lifetime.
     */
    async consumeAuthCode(userId, codeHash, kind) {
      const rows = await q(
        `UPDATE auth_tokens SET used_at = NOW()
          WHERE user_id = $1 AND code_hash = $2 AND kind = $3
            AND used_at IS NULL AND expires_at > NOW()
      RETURNING user_id`,
        [userId, codeHash, kind],
      );
      return rows[0]?.user_id ?? null;
    },
    /**
     * Claim a link atomically. The UPDATE ... RETURNING only matches an unused,
     * unexpired row, so a replayed link finds nothing rather than racing.
     */
    async consumeAuthToken(tokenHash, kind) {
      const rows = await q(
        `UPDATE auth_tokens SET used_at = NOW()
          WHERE token_hash = $1 AND kind = $2 AND used_at IS NULL AND expires_at > NOW()
      RETURNING user_id`,
        [tokenHash, kind],
      );
      return rows[0]?.user_id ?? null;
    },

    // ── usage ───────────────────────────────────────────────────────
    async recordUsage(userId, event) {
      /*
       * `bot_id`: which bot spent it (schema 42). Read from the conversation when
       * the caller does not say, so every call made in a bot's chat or its turn in
       * a group — compaction, sub-agents and research included — is booked to that
       * bot without each of them having to know it is one.
       */
      await q(
        `INSERT INTO usage_events
           (id, user_id, chat_id, model, input_tokens, output_tokens, cost_usd, cache_read_tokens, role, bot_id, reasoning_tokens, origin)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
                 COALESCE($10::text, (SELECT c.bot_id FROM chats c WHERE c.id = $3 AND c.user_id = $2)), $11, $12)`,
        [
          event.id,
          userId,
          event.chatId ?? null,
          event.model,
          event.inputTokens || 0,
          event.outputTokens || 0,
          event.costUsd || 0,
          event.cacheReadTokens || 0,
          event.role || 'turn',
          event.botId ?? null,
          // What the provider spent thinking, where it says (schema 46), and who started the turn.
          event.reasoningTokens || 0,
          event.origin ?? null,
        ],
      );
    },
    /** Totals since the start of the current calendar month, UTC. */
    async usageThisMonth(userId) {
      const rows = await q(
        `SELECT COALESCE(SUM(input_tokens + output_tokens), 0)::bigint AS tokens,
                COALESCE(SUM(cost_usd), 0) AS cost,
                COALESCE(SUM(cache_read_tokens), 0)::bigint AS cache_read,
                COUNT(*)::int AS calls
           FROM usage_events
          WHERE user_id = $1 AND created_at >= date_trunc('month', NOW())`,
        [userId],
      );
      const r = rows[0] || {};
      return {
        tokens: Number(r.tokens || 0),
        cost: Number(r.cost || 0),
        cacheRead: Number(r.cache_read || 0),
        calls: Number(r.calls || 0),
      };
    },
    /**
     * What each part of the system spent, so the invisible halves stop being
     * invisible. A compaction, a research debate and a page extraction all cost
     * real tokens and none of them appeared anywhere before.
     */
    async usageByRole(userId, days = 30) {
      return q(
        `SELECT role,
                SUM(input_tokens)::bigint  AS input_tokens,
                SUM(output_tokens)::bigint AS output_tokens,
                SUM(cost_usd)              AS cost,
                COUNT(*)::int              AS calls
           FROM usage_events
          WHERE user_id = $1 AND created_at >= NOW() - ($2 || ' days')::interval
          GROUP BY role ORDER BY SUM(input_tokens + output_tokens) DESC`,
        [userId, String(days)],
      );
    },
    /** This month's calls and cost per model — the Usage page's month line for one provider (CODE-066). */
    async usageThisMonthByModel(userId) {
      return q(
        `SELECT model, COUNT(*)::int AS calls, COALESCE(SUM(cost_usd), 0) AS cost
           FROM usage_events
          WHERE user_id = $1 AND created_at >= date_trunc('month', NOW())
          GROUP BY model`,
        [userId],
      );
    },
    /**
     * Calls per hour per model, the last `hours` of them — what Settings →
     * Usage draws its week, heatmap and pace from, in the browser's own zone.
     * Every role counts: a compaction or a research step is a request to the
     * provider like any other.
     */
    async usageByHour(userId, hours = 360) {
      return q(
        `SELECT date_trunc('hour', created_at) AS hour, model,
                COUNT(*)::int                                AS calls,
                SUM(input_tokens + output_tokens)::bigint    AS tokens,
                SUM(cost_usd)                                AS cost
           FROM usage_events
          WHERE user_id = $1 AND created_at >= NOW() - make_interval(hours => $2)
          GROUP BY 1, 2 ORDER BY 1`,
        [userId, Math.min(Math.max(Math.floor(Number(hours) || 360), 1), 24 * 60)],
      );
    },
    /** One failed call to a provider, counted by the hour. See server/providerOutcomes.js. */
    async recordOutcome(userId, { provider, model, status }) {
      await q(
        `INSERT INTO provider_outcomes (user_id, hour, provider, model, status, calls)
         VALUES ($1, date_trunc('hour', NOW()), $2, $3, $4, 1)
         ON CONFLICT (user_id, hour, provider, model, status)
         DO UPDATE SET calls = provider_outcomes.calls + 1`,
        [userId, provider, model, status],
      );
    },
    /** The Usage page draws four weeks. */
    async pruneOutcomes(keepDays = 45) {
      await q(`DELETE FROM provider_outcomes WHERE hour < NOW() - ($1 || ' days')::interval`, [String(keepDays)]);
    },
    /**
     * One provider's last weeks for this account: each model's requests, tokens and
     * busiest minute, each day's requests, each day's failures by status. The figures
     * a provider's own console draws, for the provider that has no API for them.
     */
    async providerDetail(userId, provider, days = 28) {
      const since = new Date(Date.now() - days * 86_400_000).toISOString();
      const params = [userId, `${provider}/%`, since];
      const [models, peaks, daily, errors] = await Promise.all([
        q(
          `SELECT model, COUNT(*)::int AS calls, COALESCE(SUM(input_tokens), 0)::bigint AS input,
                  COALESCE(SUM(output_tokens), 0)::bigint AS output, COALESCE(SUM(cost_usd), 0) AS cost
             FROM usage_events WHERE user_id = $1 AND model LIKE $2 AND created_at >= $3 GROUP BY model`,
          params,
        ),
        q(
          `SELECT model, MAX(calls)::int AS peak_rpm, MAX(tokens)::bigint AS peak_tpm
             FROM (SELECT model, date_trunc('minute', created_at) AS minute, COUNT(*) AS calls, SUM(input_tokens) AS tokens
                     FROM usage_events WHERE user_id = $1 AND model LIKE $2 AND created_at >= $3 GROUP BY 1, 2) busiest
            GROUP BY model`,
          params,
        ),
        q(
          `SELECT date_trunc('day', created_at) AS day, COUNT(*)::int AS calls, COALESCE(SUM(cost_usd), 0) AS cost
             FROM usage_events WHERE user_id = $1 AND model LIKE $2 AND created_at >= $3 GROUP BY 1 ORDER BY 1`,
          params,
        ),
        q(
          `SELECT date_trunc('day', hour) AS day, status, SUM(calls)::int AS calls
             FROM provider_outcomes WHERE user_id = $1 AND provider = $2 AND hour >= $3 GROUP BY 1, 2 ORDER BY 1`,
          [userId, provider, since],
        ),
      ]);
      const peak = new Map(peaks.map((row) => [row.model, row]));
      return {
        models: models.map((row) => ({
          model: row.model,
          calls: Number(row.calls) || 0,
          input: Number(row.input) || 0,
          output: Number(row.output) || 0,
          cost: Number(row.cost) || 0,
          peakRpm: Number(peak.get(row.model)?.peak_rpm) || 0,
          peakTpm: Number(peak.get(row.model)?.peak_tpm) || 0,
        })),
        daily: daily.map((row) => ({ day: new Date(row.day).toISOString(), calls: Number(row.calls) || 0, cost: Number(row.cost) || 0 })),
        errors: errors.map((row) => ({ day: new Date(row.day).toISOString(), status: Number(row.status) || 0, calls: Number(row.calls) || 0 })),
      };
    },
    async usageByModel(userId, days = 30) {
      return q(
        `SELECT model,
                SUM(input_tokens)::bigint       AS input_tokens,
                SUM(output_tokens)::bigint      AS output_tokens,
                SUM(cache_read_tokens)::bigint  AS cache_read_tokens,
                SUM(cost_usd)                   AS cost,
                COUNT(*)::int                   AS calls
           FROM usage_events
          WHERE user_id = $1 AND created_at >= NOW() - ($2 || ' days')::interval
          GROUP BY model ORDER BY SUM(input_tokens + output_tokens) DESC`,
        [userId, String(days)],
      );
    },

    // ── per-user settings ───────────────────────────────────────────
    async getUserSetting(userId, key) {
      const rows = await q('SELECT value FROM user_settings WHERE user_id = $1 AND key = $2', [userId, key]);
      return rows[0]?.value ?? null;
    },
    async setUserSetting(userId, key, value) {
      await q(
        `INSERT INTO user_settings (user_id, key, value) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value`,
        [userId, key, toJson(value)],
      );
      return value;
    },
    /**
     * Merge top-level entries into a setting, without reading it first.
     *
     * `setUserSetting` is an unconditional whole-value overwrite, so anything
     * built as read-modify-write on top of it loses concurrent changes. The
     * agent runs up to four tool calls at once, so two `memory_append` calls in
     * a single step both read the same notes object and the second write erased
     * the first — while *both* reported success, so the model told the user two
     * notes had been saved when one had silently vanished.
     *
     * `||` is jsonb concatenation: a top-level merge, right-hand side wins.
     * Two calls touching different keys now compose instead of racing.
     */
    async mergeUserSetting(userId, key, patch) {
      const rows = await q(
        `INSERT INTO user_settings (user_id, key, value) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, key)
         DO UPDATE SET value = COALESCE(user_settings.value, '{}'::jsonb) || EXCLUDED.value
      RETURNING value`,
        [userId, key, toJson(patch)],
      );
      return rows[0]?.value ?? patch;
    },
    /**
     * Merge into a setting one level down, without reading it first.
     *
     * `mergeUserSetting` composes at the top level, which is enough when two
     * writers touch different keys. Artifact storage is shaped
     * `{ artifactId: { name: value } }`, so a top-level merge would still let
     * two writes to the *same* artifact overwrite one another — the second
     * replaces the whole bucket, including the key the first had just added.
     *
     * `jsonb_set` with the bucket concatenated onto itself narrows the race to
     * the same artifact *and* the same key, where last-write-wins is the only
     * meaningful answer anyway.
     */
    async mergeUserSettingIn(userId, key, entry, patch) {
      const rows = await q(
        `INSERT INTO user_settings (user_id, key, value)
              VALUES ($1, $2, jsonb_build_object($3::text, $4::jsonb))
         ON CONFLICT (user_id, key) DO UPDATE SET value = jsonb_set(
                COALESCE(user_settings.value, '{}'::jsonb),
                ARRAY[$3::text],
                COALESCE(user_settings.value -> $3::text, '{}'::jsonb) || $4::jsonb,
                true)
      RETURNING value`,
        [userId, key, String(entry), toJson(patch ?? {})],
      );
      return rows[0]?.value ?? null;
    },
    /**
     * Remove one top-level entry from a setting, leaving the rest alone.
     *
     * The counterpart to `mergeUserSetting`, and needed for the same reason: a
     * delete written as read-modify-write would undo whatever else had been
     * saved in between.
     */
    async removeUserSettingKey(userId, key, entry) {
      const rows = await q(
        `UPDATE user_settings SET value = value - $3
          WHERE user_id = $1 AND key = $2
      RETURNING value`,
        [userId, key, String(entry)],
      );
      return rows[0]?.value ?? null;
    },
    /**
     * Remove one entry one level down — `value[entry][inner]` — without reading
     * the setting first: the delete-side twin of `mergeUserSettingIn` (CODE-042).
     * A read-all-then-write delete running beside a write to the same setting
     * erased that write.
     */
    async removeUserSettingKeyIn(userId, key, entry, inner) {
      const rows = await q(
        `UPDATE user_settings SET value = value #- ARRAY[$3::text, $4::text]
          WHERE user_id = $1 AND key = $2
      RETURNING value`,
        [userId, key, String(entry), String(inner)],
      );
      return rows[0]?.value ?? null;
    },

    // ── deployment-wide settings ────────────────────────────────────
    async getSetting(key) {
      const rows = await q('SELECT value FROM settings WHERE key = $1', [key]);
      return rows[0]?.value ?? null;
    },
    async setSetting(key, value) {
      await q(
        `INSERT INTO settings (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [key, toJson(value)],
      );
      return value;
    },

    // ── chats ───────────────────────────────────────────────────────
    /**
     * The conversations worth listing — the ones something was said in.
     *
     * A conversation nobody has spoken in is not history, it is a blank page
     * somebody opened and walked away from. They used to accumulate in the
     * sidebar as a column of identical "New chat" rows. The client no longer
     * creates one until the first message, and this covers the ones already
     * stored, plus the case where a send fails after the row exists.
     */
    async listChats(userId) {
      return q(
        /**
         * One pass over the messages index per chat, not two.
         *
         * This ran a correlated COUNT *and* a correlated EXISTS for every row,
         * so the commonest query in the application — the sidebar, on every
         * load — did up to four hundred index scans to return two hundred rows,
         * and half of them only to answer a question the count had already
         * answered.
         *
         * LATERAL runs the count once per chat and the outer WHERE reads its
         * result, which is the same filter for one scan instead of two. Both
         * are supported by messages_chat_seq_idx either way.
         */
        /*
         * `running` — something is working in this conversation right now: a
         * turn holding the chat's run lease, a workflow run, or a scheduled
         * task. The sidebar marks it and keeps refreshing while any is. A
         * conversation that work has just opened is listed before its first
         * message lands, so it appears the moment the run starts.
         */
        `WITH live AS (
                SELECT chat_id FROM workflow_runs WHERE user_id = $1 AND status = 'running' AND chat_id IS NOT NULL
                UNION
                SELECT last_chat FROM scheduled_tasks WHERE user_id = $1 AND run_state = 'running' AND last_chat IS NOT NULL
         )
         SELECT c.id, c.title, c.model, c.pinned, c.created_at, c.updated_at, m.message_count,
                c.project_id, c.unread, c.chat_group,
                (l.chat_id IS NOT NULL
                  OR (c.run_lock_at IS NOT NULL AND c.run_lock_at > NOW() - make_interval(secs => $2))) AS running
           FROM chats c
           JOIN LATERAL (
                SELECT COUNT(*)::int AS message_count FROM messages m WHERE m.chat_id = c.id
           ) m ON TRUE
           LEFT JOIN live l ON l.chat_id = c.id
          -- Archived conversations are not gone, they are put away. They are
          -- listed on the Archive shelf instead (listArchivedChats).
          WHERE c.user_id = $1 AND c.archived_at IS NULL
            -- An incognito conversation is never history, so never listed.
            AND NOT c.incognito
            -- A bot's or a group's conversation lives on the Bot page (schema 42).
            AND c.bot_id IS NULL AND c.bot_group_id IS NULL
            AND (m.message_count > 0 OR l.chat_id IS NOT NULL)
          ORDER BY c.pinned DESC, c.updated_at DESC
          LIMIT 200`,
        [userId, RUN_LEASE_STALE_MS / 1000],
      );
    },
    /**
     * The conversations put away with Archive, newest put away first.
     *
     * Archiving promised "out of the list, not deleted", and nothing anywhere
     * listed them again — the only way back was a URL nobody had. This is the
     * Archive shelf's list, with the project name so a row can say where it
     * belongs once it is restored.
     */
    async listArchivedChats(userId) {
      return q(
        `SELECT c.id, c.title, c.model, c.created_at, c.updated_at, c.archived_at, c.project_id,
                p.name AS project_name,
                (SELECT COUNT(*)::int FROM messages m WHERE m.chat_id = c.id) AS message_count
           FROM chats c
           LEFT JOIN projects p ON p.id = c.project_id AND p.user_id = c.user_id
          WHERE c.user_id = $1 AND c.archived_at IS NOT NULL AND NOT c.incognito
          ORDER BY c.archived_at DESC
          LIMIT 500`,
        [userId],
      );
    },
    /**
     * Whether a workflow run or a scheduled task is working in this conversation
     * now — the same test `listChats` uses for its `running` flag, for one chat.
     * Those runs hold no chat lease, so without this an open conversation cannot
     * tell that something is still writing into it.
     */
    async chatHasBackgroundRun(userId, chatId) {
      const rows = await q(
        `SELECT 1 FROM workflow_runs WHERE user_id = $1 AND chat_id = $2 AND status = 'running'
         UNION ALL
         SELECT 1 FROM scheduled_tasks WHERE user_id = $1 AND last_chat = $2 AND run_state = 'running'
         LIMIT 1`,
        [userId, chatId],
      );
      return rows.length > 0;
    },
    async createChat(userId, chat) {
      await q('INSERT INTO chats (id, user_id, title, model, project_id, incognito) VALUES ($1, $2, $3, $4, $5, $6)', [
        chat.id,
        userId,
        chat.title,
        chat.model,
        // A conversation started inside a project belongs to it for good: the
        // instructions and sources it was answered under are part of what the
        // transcript means.
        chat.projectId ?? null,
        // Never in a project: a project is a place that remembers, and an
        // incognito conversation is a promise that nothing is. The route
        // refuses the pair; this is the second lock.
        !!chat.incognito && !chat.projectId,
      ]);
      return this.getChat(userId, chat.id);
    },
    /**
     * Find conversations by title or by anything said in them.
     *
     * Message bodies are JSONB, so the text is matched against the whole
     * serialised value rather than a column — crude, but it means a search hits
     * what somebody typed, what the assistant replied, and what a tool returned,
     * without a second index to keep in step. Scoped by `user_id` in the same
     * query as everything else: a search must never reach across accounts.
     */
    async searchChats(userId, query, limit = 40) {
      /**
       * The user's own wildcards are searched for, not obeyed.
       *
       * `%` and `_` are LIKE metacharacters, so typing a single `%` matched
       * *every* message this account has ever written — the most expensive
       * query in the file, run from a search box, on one keystroke. `\` has to
       * go first or it would escape the escapes.
       *
       * The `ESCAPE` clause is named explicitly in the SQL below because the default
       * is not guaranteed across configurations.
       */
      const escaped = String(query).trim().replace(/[\\%_]/g, (ch) => `\\${ch}`);
      const like = `%${escaped}%`;
      return q(
        `SELECT c.id, c.title, c.updated_at, c.pinned,
                (SELECT COUNT(*)::int FROM messages m WHERE m.chat_id = c.id) AS message_count,
                (SELECT LEFT(m.content::text, 300)
                   FROM messages m
                  WHERE m.chat_id = c.id AND m.content::text ILIKE $2 ESCAPE '\\'
                  ORDER BY m.seq LIMIT 1) AS snippet
           FROM chats c
          WHERE c.user_id = $1 AND NOT c.incognito AND c.bot_id IS NULL AND c.bot_group_id IS NULL
            AND (c.title ILIKE $2 ESCAPE '\\'
                 OR EXISTS (SELECT 1 FROM messages m
                             WHERE m.chat_id = c.id AND m.content::text ILIKE $2 ESCAPE '\\'))
          ORDER BY c.updated_at DESC
          LIMIT $3`,
        [userId, like, limit],
      );
    },

    /**
     * Earlier conversations, for the assistant to recall from — `search_chats`.
     *
     * Different from `searchChats` above in three ways that each matter. It
     * reads only what was *said* — user and assistant text — not tool results,
     * which are other people's pages and would make a search for "deposit"
     * return every contract the assistant ever opened. It is scoped the way
     * Claude scopes it: inside a project, that project's conversations; outside,
     * only conversations outside every project, so a client's matter never
     * surfaces in somebody else's. And it never reaches an incognito
     * conversation, which is the whole of that feature's promise.
     *
     * Every word has to appear (in the message or the title), which is what a
     * person means by a few words; the caller falls back to any word when that
     * finds nothing. Rows come back per message, newest conversation first; the
     * caller groups and cuts them.
     *
     * @param terms  up to five words, already trimmed
     * @param mode   'all' | 'any'
     */
    async recallChats(userId, { terms = [], projectId = null, excludeChatId = null, mode = 'all', limit = 60 } = {}) {
      const params = [userId, projectId, excludeChatId || ''];
      const escape = (term) => `%${String(term).replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      const tests = terms.slice(0, 5).map((term) => {
        params.push(escape(term));
        const n = params.length;
        return `((m.content->>'text') ILIKE $${n} ESCAPE '\\' OR c.title ILIKE $${n} ESCAPE '\\')`;
      });
      params.push(Math.min(Math.max(Number(limit) || 60, 1), 200));
      const where = tests.length ? `AND (${tests.join(mode === 'any' ? ' OR ' : ' AND ')})` : '';
      /*
       * At most two matching messages per conversation. Without the cap one
       * long conversation that mentions the word sixty times fills the whole
       * page, and every other conversation that mentions it once is never seen.
       */
      return q(
        `SELECT id, title, updated_at, role, seq, text FROM (
           SELECT c.id, c.title, c.updated_at, m.role, m.seq, LEFT(m.content->>'text', 4000) AS text,
                  ROW_NUMBER() OVER (PARTITION BY c.id ORDER BY m.seq) AS nth
             FROM chats c
             JOIN messages m ON m.chat_id = c.id
            WHERE c.user_id = $1
              AND NOT c.incognito AND c.bot_id IS NULL AND c.bot_group_id IS NULL
              AND c.project_id IS NOT DISTINCT FROM $2::text
              AND c.id <> $3
              AND m.role IN ('user', 'assistant')
              AND COALESCE(m.content->>'text', '') <> ''
              ${where}
         ) hits
          WHERE nth <= 2
          ORDER BY updated_at DESC, seq ASC
          LIMIT $${params.length}`,
        params,
      );
    },

    /**
     * The newest conversations in the same scope, with how each one opened —
     * `search_chats` with no query, for "what were we working on last week".
     */
    async recentChats(userId, { projectId = null, excludeChatId = null, limit = 10 } = {}) {
      return q(
        `SELECT c.id, c.title, c.updated_at,
                (SELECT LEFT(m.content->>'text', 400) FROM messages m
                  WHERE m.chat_id = c.id AND m.role = 'user' ORDER BY m.seq LIMIT 1) AS opening
           FROM chats c
          WHERE c.user_id = $1
            AND NOT c.incognito AND c.bot_id IS NULL AND c.bot_group_id IS NULL
            AND c.project_id IS NOT DISTINCT FROM $2::text
            AND c.id <> $3
            AND EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id)
          ORDER BY c.updated_at DESC
          LIMIT $4`,
        [userId, projectId, excludeChatId || '', Math.min(Math.max(Number(limit) || 10, 1), 30)],
      );
    },

    /**
     * Incognito conversations nobody has touched for `olderThanMs`, deleted with
     * their files. The sweep's half of the promise; the browser deletes one the
     * moment its owner leaves it, and this catches the tab that was closed.
     *
     * @returns how many went
     */
    async sweepIncognito(olderThanMs = 24 * 3600_000) {
      const cutoff = String(Math.max(0, Number(olderThanMs) || 0));
      // One statement, so the conversations and their files go together: a
      // chat touched between two separate deletes would keep its rows and lose
      // its files. (`attachments.chat_id` has no foreign key — see deleteChat.)
      const rows = await q(
        `WITH gone AS (
           DELETE FROM chats
            WHERE incognito AND updated_at <= NOW() - ($1 || ' milliseconds')::interval
              AND run_lock_by IS NULL
        RETURNING id, user_id
         ), files AS (
           DELETE FROM attachments a USING gone
            WHERE a.chat_id = gone.id AND a.user_id = gone.user_id
         ), research AS (
           -- Its deep research too (PRV-030): research_runs.chat_id has no foreign key either.
           DELETE FROM research_runs r USING gone
            WHERE r.chat_id = gone.id AND r.user_id = gone.user_id
         ), jobs AS (
           DELETE FROM tool_jobs t USING gone
            WHERE t.chat_id = gone.id AND t.user_id = gone.user_id
         )
         SELECT id FROM gone`,
        [cutoff],
      );
      return rows.length;
    },

    /**
     * Conversations past the account's own retention period, deleted with their
     * files. Measured from the last time anything happened in one, so a long
     * project discussion that is still going is never cut off at its start.
     * Pinned conversations are kept: pinning is the person saying "this one
     * stays", and a retention rule that ignored it would delete exactly the
     * conversations somebody chose to keep. Not one with a turn running.
     *
     * @returns how many went
     */
    async deleteChatsOlderThan(userId, days) {
      const n = Math.floor(Number(days));
      if (!Number.isFinite(n) || n < 1) return 0;
      // One statement, for the same reason as sweepIncognito.
      const rows = await q(
        `WITH gone AS (
           DELETE FROM chats c
            WHERE c.user_id = $1 AND NOT c.pinned AND c.run_lock_by IS NULL
              AND c.updated_at <= NOW() - make_interval(days => $2)
        RETURNING c.id, c.user_id
         ), files AS (
           DELETE FROM attachments a USING gone
            WHERE a.chat_id = gone.id AND a.user_id = gone.user_id
         ), research AS (
           DELETE FROM research_runs r USING gone
            WHERE r.chat_id = gone.id AND r.user_id = gone.user_id
         ), jobs AS (
           DELETE FROM tool_jobs t USING gone
            WHERE t.chat_id = gone.id AND t.user_id = gone.user_id
         )
         SELECT id FROM gone`,
        [userId, n],
      );
      return rows.length;
    },

    /** Accounts that set a retention period, and what they set — see the sweep. */
    async listRetentionAccounts() {
      const rows = await q(
        `SELECT user_id, value->>'retentionDays' AS days FROM user_settings
          WHERE key = 'prefs' AND COALESCE(value->>'retentionDays', '0') ~ '^[0-9]+$'
            AND (value->>'retentionDays')::int > 0`,
      );
      return rows.map((row) => ({ userId: row.user_id, days: Number(row.days) }));
    },

    /**
     * Every set of notes on the account — its own and each project's — in one
     * read, for the Memory settings page and the export.
     *
     * @returns `[{ key, value }]`, `key` being `memory` or `memory:<projectId>`
     */
    async listMemoryBuckets(userId) {
      return q(
        `SELECT key, value FROM user_settings
          WHERE user_id = $1 AND (key = 'memory' OR key LIKE 'memory:%')
          ORDER BY key`,
        [userId],
      );
    },

    /**
     * Where a note being saved now comes from (owner, 2026-11-12): the seq of the
     * conversation's newest assistant message — the one whose call is running, stored
     * before its calls run — and the newest tool message that read something from
     * outside, for its envelope's source. Only those two rows leave the database, not
     * the transcript; scoped through the conversation's owner.
     */
    async memoryProvenance(userId, chatId) {
      const rows = await q(
        `SELECT (SELECT m.seq FROM messages m WHERE m.chat_id = c.id AND m.role = 'assistant' ORDER BY m.seq DESC LIMIT 1) AS seq,
                (SELECT m.content FROM messages m
                  WHERE m.chat_id = c.id AND m.role = 'tool' AND strpos(m.content::text, '<untrusted source=') > 0
                  ORDER BY m.seq DESC LIMIT 1) AS outside
           FROM chats c WHERE c.id = $1 AND c.user_id = $2`,
        [String(chatId ?? ''), userId],
      );
      const row = rows[0];
      if (!row) return null;
      return { seq: row.seq == null ? null : Number(row.seq), outside: row.outside || null };
    },
    /** The titles of some of the account's conversations, by id — for saying where a note was saved. */
    async chatTitles(userId, ids) {
      const list = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))].slice(0, 500);
      if (!list.length) return new Map();
      const rows = await q(
        `SELECT id, title, incognito FROM chats WHERE user_id = $1 AND id IN (SELECT jsonb_array_elements_text($2::jsonb))`,
        [userId, JSON.stringify(list)],
      );
      return new Map(rows.map((r) => [r.id, r.incognito ? null : r.title || '']));
    },

    /**
     * Forget everything: every set of notes on the account, and the tidy-up proposals
     * that quote them (memoryTidy.js). Returns how many sets of notes went.
     */
    async deleteAllMemory(userId) {
      const rows = await q(
        `DELETE FROM user_settings WHERE user_id = $1 AND (key = 'memory' OR key LIKE 'memory:%' OR key = 'memoryTidy') RETURNING key`,
        [userId],
      );
      return rows.filter((r) => r.key !== 'memoryTidy').length;
    },
    /**
     * The accounts due a monthly tidy of their notes (memoryTidy.js): switched on, memory
     * on, and not looked at since `since` — the longest waiting first.
     */
    async memoryTidyDue(since, limit = 2) {
      const rows = await q(
        `SELECT p.user_id FROM user_settings p
           LEFT JOIN user_settings t ON t.user_id = p.user_id AND t.key = 'memoryTidy'
          WHERE p.key = 'prefs' AND p.value->>'memoryTidy' = 'true' AND COALESCE(p.value->>'memory', 'true') <> 'false'
            AND COALESCE(t.value->>'at', '') < $1
          ORDER BY COALESCE(t.value->>'at', ''), p.user_id
          LIMIT $2`,
        [String(since), Math.max(1, Math.min(Number(limit) || 2, 10))],
      );
      return rows.map((r) => r.user_id);
    },

    /**
     * One page of the account's conversations for an export, oldest first and
     * keyed by `(created_at, id)` so a page boundary can never skip or repeat a
     * row. Incognito ones are not part of the record and are left out.
     */
    async exportChats(userId, { after = null, limit = 50 } = {}) {
      const params = [userId, Math.min(Math.max(Number(limit) || 50, 1), 200)];
      let cursor = '';
      if (after?.createdAt && after?.id) {
        params.push(after.createdAt, after.id);
        cursor = 'AND (c.created_at, c.id) > ($3::timestamptz, $4::text)';
      }
      return q(
        `SELECT c.id, c.title, c.model, c.pinned, c.created_at, c.updated_at, c.archived_at, c.project_id, c.chat_group,
                c.created_at::text AS cursor_at
           FROM chats c
          WHERE c.user_id = $1 AND NOT c.incognito ${cursor}
          ORDER BY c.created_at, c.id
          LIMIT $2`,
        params,
      );
    },

    /**
     * A whole conversation brought in from an export, in one statement per
     * table rather than one round trip per message.
     *
     * The original times are kept — an imported conversation from March should
     * sort as March — and `next_seq` is set past the last message so the next
     * thing said in it is numbered after the import rather than on top of it.
     *
     * @param chat      `{ id, title, createdAt, updatedAt }`
     * @param messages  `[{ id, role: 'user'|'assistant', text, createdAt }]`
     */
    async importChat(userId, chat, messages) {
      const list = Array.isArray(messages) ? messages : [];
      await q(
        `INSERT INTO chats (id, user_id, title, created_at, updated_at, next_seq)
         VALUES ($1, $2, $3, COALESCE($4::timestamptz, NOW()), COALESCE($5::timestamptz, $4::timestamptz, NOW()), $6)`,
        [chat.id, userId, chat.title, chat.createdAt || null, chat.updatedAt || null, list.length],
      );
      if (!list.length) return;
      const values = [];
      const params = [chat.id];
      list.forEach((m, i) => {
        params.push(m.id, i, m.role, toJson({ text: m.text }), m.createdAt || null);
        const b = params.length - 4;
        values.push(`($${b}, $1, $${b + 1}, $${b + 2}, $${b + 3}, COALESCE($${b + 4}::timestamptz, NOW()))`);
      });
      await q(`INSERT INTO messages (id, chat_id, seq, role, content, created_at) VALUES ${values.join(', ')}`, params);
    },

    // ── the account's security record ───────────────────────────────
    /**
     * @param event `{ kind, detail?, network?, agent? }` — never message text
     *   and never a secret; see the table's comment in schema.sql.
     */
    async recordAudit(userId, event) {
      await q(
        `INSERT INTO audit_events (id, user_id, kind, detail, network, agent) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          crypto.randomUUID(),
          userId,
          String(event.kind).slice(0, 60),
          toJson(event.detail || {}),
          event.network ? String(event.network).slice(0, 64) : null,
          event.agent ? String(event.agent).slice(0, 120) : null,
        ],
      );
    },
    async listAudit(userId, limit = 50) {
      return q(
        `SELECT id, kind, detail, network, agent, created_at FROM audit_events
          WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [userId, Math.min(Math.max(Number(limit) || 50, 1), 200)],
      );
    },
    /** Across every account, for an administrator — with whose account it was. A guest is no account (Task 7). */
    async listAuditAll(limit = 200) {
      return q(
        `SELECT e.id, e.kind, e.detail, e.network, e.agent, e.created_at, u.email, u.name
           FROM audit_events e JOIN users u ON u.id = e.user_id
          WHERE u.role <> 'guest'
          ORDER BY e.created_at DESC LIMIT $1`,
        [Math.min(Math.max(Number(limit) || 200, 1), 500)],
      );
    },
    /**
     * Everything but agreements. An agreement is the proof the account
     * consented (LAW-001), needed for as long as the account is used — it
     * goes with the account, not with the age of the record (2026-10-26).
     * Past the same age it keeps only what the privacy notice says it keeps —
     * which documents, which versions, when — and loses the network and
     * browser it was given from, as every other event does by going.
     */
    async pruneAudit(days = 180) {
      const keep = Math.max(1, Math.floor(Number(days) || 180));
      await q(
        `UPDATE audit_events SET network = NULL, agent = NULL
          WHERE kind = 'consent_given' AND created_at < NOW() - make_interval(days => $1)
            AND (network IS NOT NULL OR agent IS NOT NULL)`,
        [keep],
      );
      const rows = await q(
        `DELETE FROM audit_events WHERE created_at < NOW() - make_interval(days => $1) AND kind <> 'consent_given' RETURNING id`,
        [keep],
      );
      return rows.length;
    },
    /* ── sessions: where an account is signed in (33) ─────────────────── */
    async createSession(session) {
      await q(
        // A conflict is the same legacy cookie adopted by two requests at once: one row.
        `INSERT INTO sessions (id, user_id, epoch, agent, network, expires_at) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO NOTHING`,
        [
          session.id,
          session.userId,
          Number(session.epoch) || 1,
          session.agent ? String(session.agent).slice(0, 120) : null,
          session.network ? String(session.network).slice(0, 64) : null,
          session.expiresAt,
        ],
      );
    },
    /** One session of one account — never another's, whatever id is asked for. */
    async getSession(userId, id) {
      const rows = await q(`SELECT * FROM sessions WHERE id = $1 AND user_id = $2`, [String(id), userId]);
      return rows[0] || null;
    },
    /** The ones still able to sign a request in: this epoch, not expired, not signed out. */
    async listSessions(userId, epoch) {
      return q(
        `SELECT id, agent, network, created_at, expires_at FROM sessions
          WHERE user_id = $1 AND epoch = $2 AND revoked_at IS NULL AND expires_at > NOW()
          ORDER BY created_at DESC LIMIT 50`,
        [userId, Number(epoch) || 1],
      );
    },
    // A remembered sign-in renewed (auth.js `renewRemembered`): its row runs as long as its cookie. Only the account's
    // own row, and never one signed out. Whether it was extended.
    async extendSession(userId, id, expiresAt) {
      const rows = await q(
        `UPDATE sessions SET expires_at = $3::timestamptz WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`,
        [String(id), userId, new Date(expiresAt).toISOString()],
      );
      return rows.length > 0;
    },
    /** Sign one device out. True if there was such a live session of this account. */
    async revokeSession(userId, id) {
      const rows = await q(
        `UPDATE sessions SET revoked_at = NOW() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`,
        [String(id), userId],
      );
      return rows.length > 0;
    },
    /**
     * A week after a session could last be used, it goes. Except an old
     * cookie's signed-out row: that cookie carries no id of its own, so the
     * revoked row is the only thing refusing it — it stays until the cookie
     * itself has run out (its row expires no sooner, see adoptLegacySession).
     */
    async pruneSessions() {
      const rows = await q(
        `DELETE FROM sessions
          WHERE expires_at < NOW() - INTERVAL '7 days'
             OR (revoked_at < NOW() - INTERVAL '7 days' AND id NOT LIKE 'legacy-%')
         RETURNING id`,
      );
      return rows.length;
    },

    /* ── feedback (33) ────────────────────────────────────────────────── */
    async createFeedback(userId, f) {
      await q(
        `INSERT INTO feedback
           (id, user_id, topic, topic_other, kind, body, affect, frequency, worked_before, chat_id, chat_title, transcript, client,
            message_id, issue, answer)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          f.id,
          userId,
          f.topic,
          f.topicOther || null,
          f.kind,
          f.body,
          f.affect,
          f.frequency || null,
          f.workedBefore || null,
          f.chatId || null,
          f.chatTitle || null,
          f.transcript ? toJson(f.transcript) : null,
          toJson(f.client || {}),
          f.messageId || null,
          f.issue || null,
          f.answer ? toJson(f.answer) : null,
        ],
      );
    },
    /**
     * Everyone's, for an administrator — with whose it was. The newest first.
     *
     * A conversation sent with one is counted here, not carried: two hundred
     * of them at up to 200k characters each is no list. Read one with
     * getFeedbackTranscript. And only while the conversation still exists —
     * the privacy notice says deleting one deletes it, a copy included, so
     * however it went (by hand, retention, its project) it is never shown again.
     */
    async listFeedback(limit = 100) {
      return q(
        `SELECT f.id, f.topic, f.topic_other, f.kind, f.body, f.affect, f.frequency, f.worked_before, f.chat_id,
                CASE WHEN c.id IS NULL THEN NULL ELSE f.chat_title END AS chat_title,
                CASE WHEN c.id IS NULL THEN NULL ELSE jsonb_array_length(f.transcript->'messages') END AS transcript_count,
                f.issue, f.message_id, (c.id IS NOT NULL AND f.answer IS NOT NULL) AS has_answer,
                f.client, f.read_at, f.created_at, u.email, u.name, u.username
           FROM feedback f JOIN users u ON u.id = f.user_id
           LEFT JOIN chats c ON c.id = f.chat_id AND c.user_id = f.user_id
          ORDER BY f.created_at DESC LIMIT $1`,
        [Math.min(Math.max(Number(limit) || 100, 1), 500)],
      );
    },
    /** One feedback's conversation, as sent — and the answer it was about, as it ran — null once that conversation is deleted. */
    async getFeedbackTranscript(id) {
      const rows = await q(
        `SELECT f.chat_title, f.transcript, f.answer FROM feedback f
           JOIN chats c ON c.id = f.chat_id AND c.user_id = f.user_id
          WHERE f.id = $1 AND (f.transcript IS NOT NULL OR f.answer IS NOT NULL)`,
        [String(id)],
      );
      return rows[0] ? { title: rows[0].chat_title, transcript: rows[0].transcript, answer: rows[0].answer || null } : null;
    },
    /**
     * The copies of conversations deleted since they were sent, removed. A
     * conversation deleted by hand takes its copy at once (deleteChat); this is
     * for every other way one goes, run by the scheduler's sweep.
     *
     * @returns how many copies went
     */
    async forgetFeedbackTranscripts() {
      const rows = await q(
        `UPDATE feedback f SET transcript = NULL, chat_title = NULL, answer = NULL
          WHERE (f.transcript IS NOT NULL OR f.chat_title IS NOT NULL OR f.answer IS NOT NULL) AND f.chat_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM chats c WHERE c.id = f.chat_id AND c.user_id = f.user_id)
         RETURNING f.id`,
      );
      return rows.length;
    },
    async markFeedbackRead(id) {
      const rows = await q(`UPDATE feedback SET read_at = COALESCE(read_at, NOW()) WHERE id = $1 RETURNING id`, [String(id)]);
      return rows.length > 0;
    },
    async deleteFeedback(id) {
      const rows = await q(`DELETE FROM feedback WHERE id = $1 RETURNING id`, [String(id)]);
      return rows.length > 0;
    },

    /** What this account last agreed to — the versions, or null if it never did. */
    async latestConsent(userId) {
      const rows = await q(
        `SELECT detail FROM audit_events WHERE user_id = $1 AND kind = 'consent_given' ORDER BY created_at DESC LIMIT 1`,
        [userId],
      );
      const detail = rows[0]?.detail;
      if (detail == null) return null;
      // JSONB comes back parsed from every driver here; a text column, if one
      // ever held it, would not.
      return typeof detail === 'string' ? JSON.parse(detail) : detail;
    },

    async getChat(userId, id) {
      const rows = await q('SELECT * FROM chats WHERE id = $1 AND user_id = $2', [id, userId]);
      return rows[0] ?? null;
    },
    /**
     * Change one conversation.
     *
     * The allow-list is the security boundary, not a formality: the patch comes
     * straight from a request body, and anything not named here — `user_id`
     * first among them — must never reach the UPDATE.
     *
     * `archived` is a boolean on the way in and a timestamp in the table, so it
     * gets its own translation rather than a column the caller can set to any
     * value it likes.
     */
    async updateChat(userId, id, patch) {
      const fields = [];
      const values = [];
      const COLUMNS = { title: 'title', model: 'model', pinned: 'pinned', projectId: 'project_id', unread: 'unread', group: 'chat_group' };
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'archived') {
          values.push(v ? new Date().toISOString() : null);
          fields.push(`archived_at = $${values.length}`);
          continue;
        }
        const column = COLUMNS[k];
        if (!column) continue;
        values.push(v);
        fields.push(`${column} = $${values.length}`);
      }
      if (fields.length) {
        values.push(id, userId);
        /**
         * `updated_at` is deliberately left alone.
         *
         * The sidebar orders by it, so bumping it on every change would send a
         * conversation to the top of the list because somebody archived it or
         * marked it unread — which is the opposite of what those two mean. Only
         * a rename says the conversation itself moved on, and even that is
         * arguable; it is kept for a title because that is the behaviour people
         * already have.
         */
        const touch = 'title' in patch ? ', updated_at = NOW()' : '';
        await q(
          `UPDATE chats SET ${fields.join(', ')}${touch}
            WHERE id = $${values.length - 1} AND user_id = $${values.length}`,
          values,
        );
      }
      return this.getChat(userId, id);
    },

    /** The names a person has invented, for the "Move to group" menu. */
    async listChatGroups(userId) {
      const rows = await q(
        `SELECT DISTINCT chat_group FROM chats
          WHERE user_id = $1 AND chat_group IS NOT NULL AND chat_group <> ''
          ORDER BY chat_group`,
        [userId],
      );
      return rows.map((row) => row.chat_group);
    },
    async touchChat(userId, id) {
      await q('UPDATE chats SET updated_at = NOW() WHERE id = $1 AND user_id = $2', [id, userId]);
    },
    /**
     * The last step's breakdown of the context window (schema 31), overwritten
     * each step. `updated_at` is left alone: measuring is not a change to the
     * conversation, and the sidebar orders by it.
     */
    async setChatContextParts(userId, id, parts) {
      await q('UPDATE chats SET context_parts = $3::jsonb WHERE id = $1 AND user_id = $2', [id, userId, toJson(parts ?? null)]);
    },
    // A fold of this conversation that could not finish, or null (schema 55, compact.js). `updated_at` is left alone, as above.
    async setFoldRefused(userId, id, mark) {
      await q('UPDATE chats SET fold_refused = $3::jsonb WHERE id = $1 AND user_id = $2', [id, userId, toJson(mark ?? null)]);
    },
    /**
     * Delete a memory note, and its name from every conversation's context
     * breakdown (PRV-024): the gauge kept the names of the notes read into a
     * conversation's last step, a deleted one — or one made from Gmail —
     * included, until that conversation took another step.
     */
    async removeMemoryNote(userId, bucket, key, marker = null) {
      // `marker`: an assistant's delete leaves one holding the note's history, read by
      // nothing (server/memory.js, `removedNote`); the person's delete leaves nothing.
      if (marker) await this.mergeUserSetting(userId, bucket, { [key]: marker });
      else await this.removeUserSettingKey(userId, bucket, key);
      await q(
        `UPDATE chats SET context_parts = jsonb_set(context_parts, '{details,memory,rows}',
            COALESCE((SELECT jsonb_agg(r) FROM jsonb_array_elements(context_parts #> '{details,memory,rows}') r WHERE r->>'name' IS DISTINCT FROM $2), '[]'::jsonb))
          WHERE user_id = $1 AND jsonb_typeof(context_parts #> '{details,memory,rows}') = 'array'
            AND context_parts #> '{details,memory,rows}' @> jsonb_build_array(jsonb_build_object('name', $2::text))`,
        [userId, String(key)],
      );
    },

    /**
     * Claim the right to run the agent loop on this conversation.
     *
     * The whole claim is one conditional UPDATE, so it is atomic between two
     * browser tabs and between two serverless instances alike — exactly the two
     * ways a transcript used to get shredded by interleaved turns.
     *
     * The lock is a lease, not a latch: a run cut off mid-flight (which is the
     * normal way a serverless invocation ends) leaves a stale row behind, and
     * refusing forever because of that would be worse than the race. `staleMs`
     * is how long a silent holder keeps it — comfortably longer than the 15s
     * heartbeat that renews it, and short enough that an abandoned tab frees the
     * conversation in about a minute.
     *
     * Re-entrant by design: the same `runId` may reclaim its own lease, which is
     * how a browser resuming a run the host cut short continues rather than
     * being locked out by the mechanism meant to protect it.
     */
    /**
     * `<=`, not `<`, and the difference is a flaky test.
     *
     * `NOW()` is the transaction start time, so two adjacent statements on a fast
     * machine can carry the identical timestamp. With `staleMs = 0` — which means
     * "no grace at all, take the lease" — a strict `<` then read a lease claimed
     * microseconds ago as still live and refused, intermittently, depending only
     * on how quickly the two statements ran. At 75 seconds the boundary is
     * meaningless either way; at zero it is the whole behaviour.
     */
    /**
     * Take the run lease, and say *which* holding of it this is.
     *
     * The re-entrant clause (`run_lock_by = $3`) is what makes resuming work:
     * the browser reconnects with the same `runId` and must be allowed back in.
     * On its own, though, it also let the reconnection quietly *join* the run it
     * meant to replace. Both invocations then held a lease that named them, so
     * `touchChatRun` answered "still yours" to **both**, and the heartbeat that
     * exists to stop an abandoned invocation could never fire. Two loops
     * appended to one transcript: two tool messages for one assistant turn,
     * which every provider rejects on the next request.
     *
     * `run_lock_seq` settles it. Every claim bumps it, so a later claim silently
     * demotes the earlier holder — same run id or not — and the older
     * invocation discovers on its next heartbeat that it is no longer the one,
     * and stops. The reconnection replaces rather than duplicates.
     *
     * @returns the sequence number of this holding, or 0 if the lease was not
     *   granted. Always ≥ 1 on success, so it stays usable as a boolean.
     */
    async claimChatRun(userId, chatId, runId, staleMs = RUN_LEASE_STALE_MS) {
      const rows = await q(
        `UPDATE chats
            SET run_lock_at = NOW(), run_lock_by = $3, run_lock_seq = run_lock_seq + 1, run_stop_at = NULL
          WHERE id = $1 AND user_id = $2
            AND (run_lock_at IS NULL
                 OR run_lock_at <= NOW() - ($4 || ' milliseconds')::interval
                 OR run_lock_by = $3)
      RETURNING run_lock_seq`,
        [chatId, userId, runId, String(staleMs)],
      );
      return rows.length ? Number(rows[0].run_lock_seq) : 0;
    },
    /**
     * Keep a long run's lease alive while it is genuinely still working.
     *
     * @returns whether the lease is still ours. That answer is what makes
     *   stopping reliable. A browser pressing stop aborts its fetch, and the
     *   server usually notices because the socket closes — but "usually" is not
     *   good enough for a loop that spends the user's money: behind a proxy that
     *   buffers, or on a serverless host that holds the connection open, the
     *   close can arrive late or not at all, and the model keeps answering into
     *   a page nobody is reading.
     *
     *   So `stopChatRun` takes the lease away. A run reads who holds it every two
     *   seconds (`watchLease` in liveRuns.js, by `chatRunHolder`) and stops for a
     *   fact rather than by inference; this only keeps the lease from expiring.
     */
    /**
     * @param seq  which holding of the lease is asking. Omit only from a caller
     *   that genuinely has no sequence to offer; matching on the run id alone is
     *   what let a reconnection and the invocation it replaced both be told they
     *   still held the lease. See `claimChatRun`.
     */
    async touchChatRun(userId, chatId, runId, seq = null) {
      const rows = await q(
        `UPDATE chats SET run_lock_at = NOW()
          WHERE id = $1 AND user_id = $2 AND run_lock_by = $3
            AND ($4::bigint IS NULL OR run_lock_seq = $4::bigint)
      RETURNING id`,
        [chatId, userId, runId, seq == null ? null : String(seq)],
      );
      return rows.length > 0;
    },

    /**
     * The owner asks for whatever is running here to stop.
     *
     * Unlike `releaseChatRun` this does not name a holder, and that is the
     * point: the person pressing stop is not the process holding the lease, and
     * on a serverless deployment may not even be talking to the same instance.
     * Clearing the lock is the message.
     *
     * `run_stop_at` says that run has yet to finish writing what it had. Only for
     * a lease somebody is still renewing: one that died has nobody coming to clear
     * the mark, and the next request would wait out the whole of `STOP_SETTLE_MS`.
     */
    async stopChatRun(userId, chatId) {
      const rows = await q(
        `UPDATE chats
            SET run_stop_at = CASE WHEN run_lock_at > NOW() - INTERVAL '40 seconds' THEN NOW() ELSE NULL END,
                run_lock_at = NULL, run_lock_by = NULL
          WHERE id = $1 AND user_id = $2 AND run_lock_by IS NOT NULL
      RETURNING id`,
        [chatId, userId],
      );
      return rows.length > 0;
    },
    /** Who holds a conversation's lease, and whether a stop is being finished with. Read every couple of seconds by a running turn. */
    async chatRunHolder(userId, chatId) {
      const rows = await q('SELECT run_lock_by, run_lock_seq, run_stop_at FROM chats WHERE id = $1 AND user_id = $2', [chatId, userId]);
      return rows[0] ?? null;
    },
    /** The stopped run has written what it had; whatever was waiting may go. */
    async clearRunStop(userId, chatId) {
      await q('UPDATE chats SET run_stop_at = NULL WHERE id = $1 AND user_id = $2 AND run_stop_at IS NOT NULL', [chatId, userId]);
    },
    /**
     * Only the holder may release, so a late finisher cannot free someone else's
     * lock — and with `seq`, not even an earlier holding of the *same* run id.
     *
     * That last part matters on the resume path: the superseded invocation runs
     * this in its `finally`, and without the sequence it would release the lease
     * out from under the reconnection that had just taken it over.
     */
    /**
     * Conversations whose turn was cut off rather than finished or stopped.
     *
     * A run that ends — however it ends — releases its lease, and Stop clears
     * it. Only an invocation that was killed (the 300s function limit, a crash)
     * leaves `run_lock_by` set with nothing renewing `run_lock_at`. Those are
     * the turns the cloud heartbeat finishes with every browser closed. Recent
     * ones only: a turn cut off yesterday is not picked up out of the blue.
     */
    async listCutOffRuns({ staleMs = RUN_LEASE_STALE_MS, withinMs = 6 * 3600_000, limit = 3 } = {}) {
      return q(
        `SELECT id, user_id, run_lock_by, run_lock_at FROM chats
          WHERE run_lock_by IS NOT NULL AND bot_group_id IS NULL
            AND run_lock_at <= NOW() - ($1 || ' milliseconds')::interval
            AND run_lock_at > NOW() - ($2 || ' milliseconds')::interval
          ORDER BY run_lock_at
          LIMIT $3`,
        [String(staleMs), String(withinMs), limit],
      );
    },
    async releaseChatRun(userId, chatId, runId, seq = null) {
      await q(
        `UPDATE chats SET run_lock_at = NULL, run_lock_by = NULL
          WHERE id = $1 AND user_id = $2 AND run_lock_by = $3
            AND ($4::bigint IS NULL OR run_lock_seq = $4::bigint)`,
        [chatId, userId, runId, seq == null ? null : String(seq)],
      );
    },
    async deleteChat(userId, id) {
      await this.purgeChats(userId, [id]);
    },
    /**
     * Conversations deleted, and everything that was theirs with them (owner, 2026-11-11:
     * "what the person deletes, the database deletes — one to one"). Messages cascade from
     * the row. The rest carries a `chat_id` with no foreign key — set after the fact — so
     * nothing would cascade, and each is deleted here: the files (and their versions and
     * renderings, by their own keys), the deep research (PRV-030), the worker's jobs with
     * their arguments and output, and any copy of the transcript sent with feedback (33)
     * — the feedback itself is the sender's own message and stays. Every path that
     * deletes conversations comes through here: one, a bot's or a group's, the oldest
     * past the limit, the expired.
     *
     * @param {string} userId @param {string[]} ids
     * @returns {Promise<number>} how many conversations went
     */
    async purgeChats(userId, ids) {
      const list = [...new Set((ids || []).map(String).filter(Boolean))];
      if (!list.length) return 0;
      await q(
        `DELETE FROM attachments WHERE user_id = $1 AND origin = 'rendered'
            AND derived_from IN (SELECT id FROM attachments WHERE user_id = $1 AND chat_id = ANY($2::text[]))`,
        [userId, list],
      );
      await q('DELETE FROM attachments WHERE user_id = $1 AND chat_id = ANY($2::text[])', [userId, list]);
      await q('DELETE FROM research_runs WHERE user_id = $1 AND chat_id = ANY($2::text[])', [userId, list]);
      await q('DELETE FROM tool_jobs WHERE user_id = $1 AND chat_id = ANY($2::text[])', [userId, list]);
      await q('UPDATE feedback SET transcript = NULL, chat_title = NULL, answer = NULL WHERE user_id = $1 AND chat_id = ANY($2::text[])', [userId, list]);
      const gone = await q('DELETE FROM chats WHERE user_id = $1 AND id = ANY($2::text[]) RETURNING id', [userId, list]);
      return gone.length;
    },
    /**
     * Keep the `keep` newest unpinned conversations in each place — outside projects, and
     * in each project on its own — and delete the rest (owner, 2026-11-11: twenty, for
     * everyone but administrators; the caller decides who). Newest by when each was last
     * used. A pinned one is never deleted and never counted: pinning is the person saying
     * "keep this", and is capped instead (`countPinnedChats`, PIN_LIMIT). One at work
     * stays. A project's conversations are its own work and do not make room for loose
     * ones, nor the reverse. A bot's or a group's conversations are the Bot page's.
     *
     * @returns {Promise<number>} how many went
     */
    async pruneChatsOver(userId, keep = 20, { staleMs = RUN_LEASE_STALE_MS } = {}) {
      const rows = await q(
        `SELECT id, run_lock_by, run_lock_at FROM (
           SELECT id, run_lock_by, run_lock_at,
                  ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY updated_at DESC, created_at DESC, id) AS nth
             FROM chats
            WHERE user_id = $1 AND bot_id IS NULL AND bot_group_id IS NULL AND NOT incognito AND NOT pinned
         ) ranked
         WHERE nth > $2`,
        [userId, Math.max(1, Math.floor(Number(keep) || 0))],
      );
      const busy = (r) => r.run_lock_by && r.run_lock_at && Date.now() - new Date(r.run_lock_at).getTime() < staleMs;
      return this.purgeChats(userId, rows.filter((r) => !busy(r)).map((r) => r.id));
    },
    /**
     * Accounts with a place — outside projects, or one project — holding more than `keep`
     * unpinned conversations, for the sweep that brings each down. Administrators are
     * never listed.
     */
    async accountsOverChats(keep = 20, limit = 200) {
      const rows = await q(
        `SELECT DISTINCT c.user_id FROM chats c JOIN users u ON u.id = c.user_id
          WHERE c.bot_id IS NULL AND c.bot_group_id IS NULL AND NOT c.incognito AND NOT c.pinned AND u.role <> 'admin'
          GROUP BY c.user_id, c.project_id
         HAVING COUNT(*) > $1
          LIMIT $2`,
        [keep, limit],
      );
      return rows.map((r) => r.user_id);
    },
    /** How many conversations this account has pinned — home and projects, not a bot's. */
    async countPinnedChats(userId) {
      const rows = await q(
        'SELECT COUNT(*)::int AS n FROM chats WHERE user_id = $1 AND pinned AND bot_id IS NULL AND bot_group_id IS NULL',
        [userId],
      );
      return Number(rows[0]?.n ?? 0);
    },
    /**
     * Rows a conversation left behind that nothing points at any more — from before every
     * delete went through `purgeChats` (a deleted bot's chats took their messages and left
     * their jobs). Swept, so the database holds what the person holds. Files are
     * `pruneUnreachableFiles`'s.
     */
    async pruneOrphanChatRows() {
      await q('DELETE FROM tool_jobs t WHERE t.chat_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM chats c WHERE c.id = t.chat_id)');
      await q('DELETE FROM research_runs r WHERE r.chat_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM chats c WHERE c.id = r.chat_id)');
    },

    // ── a conversation shared by link ───────────────────────────────
    /**
     * Share a conversation — or share it again, which moves the snapshot on to
     * now — or take the link back (`token` null). Only the owner's. Returns
     * `{ token, sharedAt }`, or undefined when there is no such conversation.
     */
    async setChatShare(userId, chatId, token) {
      const rows = await q(
        // The title is kept as it stands now, like the messages and the files
        // (PRV-013): renaming the conversation afterwards renames it for its
        // owner, not for whoever opens the link. Sharing again moves it on.
        `UPDATE chats
            SET share_token = $3,
                shared_at = CASE WHEN $3::text IS NULL THEN NULL ELSE NOW() END,
                shared_title = CASE WHEN $3::text IS NULL THEN NULL ELSE title END
          WHERE id = $1 AND user_id = $2
      RETURNING share_token, shared_at`,
        [chatId, userId, token],
      );
      return rows.length ? { token: rows[0].share_token, sharedAt: rows[0].shared_at } : undefined;
    },
    /**
     * The conversation a share link points at, for the reads that need no
     * account. Not scoped by account: the token is the permission.
     */
    async getSharedChat(token) {
      if (!token) return null;
      const rows = await q(
        // The title as shared; a link made before `shared_title` existed reads
        // the live one until it is shared again.
        'SELECT id, user_id, COALESCE(shared_title, title) AS title, shared_at, created_at FROM chats WHERE share_token = $1 AND shared_at IS NOT NULL',
        [token],
      );
      return rows[0] ?? null;
    },
    /**
     * What a share link shows: the conversation up to the moment it was
     * shared, and nothing said in it since. By the chat the token resolved to.
     */
    async listSharedMessages(chatId, sharedAt) {
      const rows = await q(
        `SELECT id, role, content, seq, created_at FROM messages
          WHERE chat_id = $1 AND created_at <= $2
          ORDER BY seq ASC`,
        [chatId, sharedAt],
      );
      return rows.map((r) => ({ id: r.id, role: r.role, ...r.content, seq: Number(r.seq), createdAt: r.created_at }));
    },

    // ── messages ────────────────────────────────────────────────────
    // Joined against chats so a guessed chat id from another account reads back
    // as an empty conversation rather than someone else's.
    async listMessages(userId, chatId) {
      const rows = await q(
        `SELECT m.id, m.role, m.content, m.seq, m.created_at
           FROM messages m JOIN chats c ON c.id = m.chat_id
          WHERE m.chat_id = $1 AND c.user_id = $2
          ORDER BY m.seq ASC`,
        [chatId, userId],
      );
      return rows.map((r) => ({
        id: r.id,
        role: r.role,
        ...r.content,
        seq: Number(r.seq),
        createdAt: r.created_at,
      }));
    },
    /**
     * Only what has arrived since `afterSeq`.
     *
     * The agent loop asks, once per step, whether the user has said anything
     * new while it was working. It used to answer that by re-reading the
     * *entire* transcript — every JSONB message body, including the tool
     * results and the base64 that never shrinks — and then discarding all but
     * the new rows. At `maxSteps` of 60 that is the whole conversation pulled
     * over the wire sixty times in a single turn, and compaction does not help
     * because it trims in memory, after the read.
     *
     * `messages_chat_seq_idx (chat_id, seq)` covers this, so it costs an index
     * seek. The loop asks with `role: 'user'`: the rows it stored itself are
     * dropped in the database, so in the common case nothing at all comes back.
     *
     * @param {string} userId @param {string} chatId @param {number} afterSeq
     * @param {{ role?: string }} [options]  only rows with this role
     */
    async messagesSince(userId, chatId, afterSeq, { role } = {}) {
      const params = [chatId, userId, Number(afterSeq) || 0];
      if (role) params.push(String(role));
      const rows = await q(
        `SELECT m.id, m.role, m.content, m.seq, m.created_at
           FROM messages m JOIN chats c ON c.id = m.chat_id
          WHERE m.chat_id = $1 AND c.user_id = $2 AND m.seq > $3${role ? ' AND m.role = $4' : ''}
          ORDER BY m.seq ASC`,
        params,
      );
      return rows.map((r) => ({
        id: r.id,
        role: r.role,
        ...r.content,
        seq: Number(r.seq),
        createdAt: r.created_at,
      }));
    },
    async appendMessage(userId, chatId, message) {
      const { id, role, ...rest } = message;
      /**
       * The number comes from bumping the conversation's counter, not from
       * reading the highest one (ARCH-007).
       *
       * This computed `MAX(seq) + 1` inside the insert. Two appends to one
       * conversation at once both read the same maximum and both wrote it, and
       * nothing refused the second, so two turns shared a position the whole
       * transcript is ordered by. An UPDATE is different in exactly the way that
       * matters: when it has to wait for another writer's row lock, Postgres
       * re-reads the row before applying it, so the second append sees the first
       * one's increment. A subquery is not re-read that way.
       *
       * `GREATEST` with the old reading covers two edges, and both are rollout
       * edges rather than steady state. A conversation created in the moment
       * between adding the column and setting its default has a NULL counter,
       * and `GREATEST` ignores NULL. And an instance still running the old code
       * during a deploy inserts without bumping the counter; taking the larger of
       * the two keeps the new code from handing out a number the old code has
       * already used.
       *
       * The ownership test moved into the UPDATE's WHERE, so an append for a
       * conversation that is not this account's bumps nothing and inserts
       * nothing — the same refusal the EXISTS gave before.
       */
      const rows = await q(
        `WITH bump AS (
           UPDATE chats
              SET next_seq = GREATEST(
                    next_seq,
                    (SELECT COALESCE(MAX(seq) + 1, 0) FROM messages WHERE chat_id = $2)
                  ) + 1
            WHERE id = $2 AND user_id = $5
        RETURNING next_seq - 1 AS seq
         )
         INSERT INTO messages (id, chat_id, seq, role, content)
         SELECT $1, $2, bump.seq, $3, $4 FROM bump
      RETURNING id, seq`,
        [id, chatId, role, toJson(rest), userId],
      );
      if (!rows.length) throw new Error('Chat not found.');
      await this.touchChat(userId, chatId);
      /**
       * The `seq` comes back on the message.
       *
       * The agent loop holds these objects in memory rather than re-reading
       * them, and after a fold it chooses what to send by seq (`covers` in
       * compact.js): a row held without one would be left out of the request.
       */
      return { ...message, seq: Number(rows[0].seq) };
    },

    /**
     * Change what somebody said, and drop everything that followed it.
     *
     * Editing a message is really asking the conversation to take a different
     * turn from that point, so the answers that came after it cannot stay: they
     * are replies to a question that no longer exists, and leaving them would
     * produce a transcript nobody ever had. The conversation is then re-run
     * from the edited message, which is what makes it feel like changing your
     * mind rather than tampering with the record.
     *
     * Only user turns. An assistant message is a record of what a model
     * actually said, and editing that is forging evidence.
     */
    /**
     * Record that these tool calls have begun executing, on the assistant turn
     * that asked for them.
     *
     * A run can be killed between a tool finishing and its result being stored —
     * the function timeout on a deployment, a reconnection taking the lease — and
     * the resume path then finds an assistant turn with calls and no results. It
     * used to run them all again. For a read that is harmless; for `send_email`
     * it is a second email. This marker is what lets the resume tell "never
     * started" from "started, outcome unknown" (AUTO-007).
     *
     * Appended in SQL rather than read-modify-written in JS, because the two
     * writers that race here are exactly the superseded run and the one that
     * replaced it. Duplicates in the array are harmless; the reader takes a Set.
     * Scoped through the owning chat like every other message write.
     */
    async markToolCallsStarted(userId, chatId, messageId, callIds) {
      if (!Array.isArray(callIds) || !callIds.length) return;
      await q(
        `UPDATE messages m
            SET content = jsonb_set(
                  m.content,
                  '{startedCalls}',
                  COALESCE(m.content->'startedCalls', '[]'::jsonb) || $4::jsonb,
                  true)
           FROM chats c
          WHERE m.id = $3 AND m.chat_id = $2 AND c.id = m.chat_id AND c.user_id = $1`,
        [userId, chatId, messageId, toJson(callIds.map(String))],
      );
    },

    /** Calls the independent check stopped, and why (actionMonitor.js). */
    async holdToolCalls(userId, chatId, messageId, held) {
      await q(
        `UPDATE messages m
            SET content = jsonb_set(m.content, '{held}', $4::jsonb, true)
           FROM chats c
          WHERE m.id = $3 AND m.chat_id = $2 AND c.id = m.chat_id AND c.user_id = $1`,
        [userId, chatId, messageId, toJson(held)],
      );
    },

    async editUserMessage(userId, chatId, messageId, text) {
      const rows = await q(
        `SELECT m.seq, m.content, m.role
           FROM messages m JOIN chats c ON c.id = m.chat_id
          WHERE m.id = $1 AND m.chat_id = $2 AND c.user_id = $3`,
        [messageId, chatId, userId],
      );
      const found = rows[0];
      if (!found) return null;
      if (found.role !== 'user') {
        throw Object.assign(new Error('Only your own messages can be edited.'), { status: 400 });
      }

      // The attachments travel with the message: editing the words does not
      // detach the photograph they were about.
      const content = { ...found.content, text };
      /**
       * The ownership test travels with the write, not just ahead of it.
       *
       * The SELECT above already proves this message belongs to this account,
       * so nothing here was reachable across a tenancy boundary. But an UPDATE
       * keyed on `id` alone and a DELETE keyed on `chat_id` alone are only safe
       * because of a check several lines earlier, in a different statement —
       * and the DELETE removes every later message in the conversation, which
       * is the most destructive statement in this file.
       *
       * `messages` has no user_id of its own (see schema.sql), so the join to
       * `chats` is how tenancy is expressed everywhere else in this module.
       * Doing it here too makes each statement independently correct rather
       * than correct-in-context.
       */
      /*
       * Stamped with the time of the edit (PRV-012). What it says was written
       * now, and a conversation shared by link is a snapshot of what had been
       * written by `shared_at` — `listSharedMessages` filters on this column.
       * Kept at its first time, an edit made after sharing reached every
       * visitor and every copy carried on. Order is by `seq`, so nothing moves.
       */
      await q(
        `UPDATE messages SET content = $1, created_at = NOW()
          WHERE id = $2 AND chat_id = $3
            AND EXISTS (SELECT 1 FROM chats c WHERE c.id = $3 AND c.user_id = $4)`,
        [toJson(content), messageId, chatId, userId],
      );
      await q(
        `DELETE FROM messages
          WHERE chat_id = $1 AND seq > $2
            AND EXISTS (SELECT 1 FROM chats c WHERE c.id = $1 AND c.user_id = $3)`,
        [chatId, found.seq, userId],
      );
      await this.touchChat(userId, chatId);

      return { id: messageId, role: 'user', ...content, seq: Number(found.seq) };
    },

    // ── attachments ─────────────────────────────────────────────────
    // Every new file comes through here (uploads, made files, drawings, step pictures, a shared
    // conversation's copies). Its bytes and preview are put first, so the row never points at
    // nothing, and taken back if the row does not go in.
    async createAttachment(userId, file) {
      const origin = file.origin || 'upload';
      const placed = await placeBytes(file.id, { data: file.data, mime: file.mime, name: file.name, origin });
      const preview = await placeThumb(file.id, file.thumb ?? null);
      try {
        const rows = await q(
          `INSERT INTO attachments (id, user_id, name, mime, kind, bytes, data, origin, source, chat_id, thumb, derived_from, blob_key, blob_etag, thumb_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
        RETURNING id, name, mime, kind, bytes, origin, created_at`,
          [
            file.id,
            userId,
            file.name,
            file.mime,
            file.kind,
            file.bytes,
            placed.data,
            origin,
            file.source ?? null,
            file.chatId ?? null,
            preview.thumb,
            file.derivedFrom ?? null,
            placed.blobKey,
            placed.blobEtag,
            preview.thumbKey,
          ],
        );
        return rows[0];
      } catch (err) {
        // Queued, not removed: the row may have gone in before the reply was lost (see forgetBlobs).
        await queueTrash([placed.blobKey, preview.thumbKey]);
        throw err;
      }
    },
    /**
     * What an account's files weigh in the database: every file and every kept earlier copy,
     * by their own bytes (owner, 2026-11-13). A file that stays on the cloud computer
     * (`origin = 'machine'`) is a row with no bytes here, so it is not counted against disk
     * that it does not use.
     */
    // Wherever the bytes are kept (schema 54), and a direct upload still in flight counts by the
    // size it declared, so links cannot be asked for past the account's room.
    async bytesOfUser(userId) {
      const rows = await q(
        `SELECT (SELECT COALESCE(SUM(bytes), 0) FROM attachments WHERE user_id = $1 AND origin <> 'machine')
              + (SELECT COALESCE(SUM(bytes), 0) FROM attachment_versions WHERE user_id = $1) AS n`,
        [userId],
      );
      return Number(rows[0]?.n) || 0;
    },
    /**
     * The files the assistant made or rewrote in one conversation since `since` —
     * what a bot's turn in a group produced, so its post there can carry them.
     * Names and sizes only, never the bytes.
     */
    async listMadeFiles(userId, chatId, since) {
      return q(
        `SELECT a.id, a.name, a.mime, a.bytes
           FROM attachments a
          WHERE a.user_id = $1 AND a.chat_id = $2 AND a.origin = 'generated' AND a.pending_until IS NULL
            AND (a.created_at >= $3::timestamptz
                 OR EXISTS (SELECT 1 FROM attachment_versions v WHERE v.attachment_id = a.id AND v.created_at >= $3::timestamptz))
          ORDER BY a.created_at, a.id
          LIMIT 20`,
        [userId, String(chatId ?? ''), since instanceof Date ? since.toISOString() : String(since)],
      );
    },
    /** The small picture of one attachment, or null — never the file itself. */
    async getAttachmentThumb(userId, id) {
      const rows = await q('SELECT thumb, thumb_key FROM attachments WHERE user_id = $1 AND id = $2 AND pending_until IS NULL', [userId, id]);
      return thumbOf(rows[0]);
    },
    // Which of these files the person picked from their Google Drive — never published (PRV-026).
    async driveAttachmentIds(userId, ids) {
      const rows = await q(`SELECT id FROM attachments WHERE user_id = $1 AND id = ANY($2::text[]) AND origin = 'google_drive' AND pending_until IS NULL`, [userId, ids.map(String)]);
      return rows.map((row) => row.id);
    },
    /** Metadata only — the bytes are the expensive part and rarely the point. */
    async listAttachments(userId, ids) {
      if (!ids?.length) return [];
      // Not a direct upload still in flight: its id is not a file to send yet (schema 54).
      return q(
        `SELECT id, name, mime, kind, bytes, origin FROM attachments
          WHERE user_id = $1 AND id = ANY($2::text[]) AND pending_until IS NULL`,
        [userId, ids],
      );
    },
    async getAttachment(userId, id) {
      const rows = await q(
        `SELECT id, name, mime, kind, bytes, data, blob_key, blob_etag, origin, source, chat_id, derived_from, created_at
           FROM attachments WHERE id = $1 AND user_id = $2 AND pending_until IS NULL`,
        [id, userId],
      );
      return withBytes(rows[0]);
    },
    // A file as getAttachment gives it, without its bytes, for a caller that needs only what it is
    // (final review M-2): nothing is read from storage. Null where getAttachment is null.
    async getAttachmentMeta(userId, id) {
      const rows = await q(
        `SELECT id, name, mime, kind, bytes, origin, source, chat_id, derived_from, created_at
           FROM attachments WHERE id = $1 AND user_id = $2 AND pending_until IS NULL`,
        [id, userId],
      );
      return rows[0] ?? null;
    },
    // Where a file's bytes are, for a route that hands out a signed link rather than the bytes
    // (schema 54): `blobKey` is null for a file still held in the database. Null when this account
    // has no such file, or it is a direct upload still in flight.
    async blobKeyOf(userId, id) {
      const rows = await q('SELECT blob_key, mime, name, origin FROM attachments WHERE id = $1 AND user_id = $2 AND pending_until IS NULL', [id, userId]);
      const row = rows[0];
      return row ? { blobKey: row.blob_key ?? null, mime: row.mime, name: row.name, origin: row.origin } : null;
    },
    // Where a file's bytes were at `at`, chosen as getAttachmentAt chooses them (PRV-011), for the
    // shared-conversation route that hands out a signed link (Task 5): the file's own when it was
    // last written by then, otherwise the newest version written by then, with that version's key,
    // name and type. Null where getAttachmentAt is null. `bytes` is that copy's size, so a fork can
    // ask for its room before it reads any file (final review I-4).
    async blobKeyAt(userId, id, at) {
      if (!at) return null;
      const found = await q(
        `SELECT blob_key, mime, name, bytes, origin, created_at <= $3::timestamptz AS settled
           FROM attachments WHERE id = $1 AND user_id = $2 AND pending_until IS NULL`,
        [id, userId, at],
      );
      const current = found[0];
      if (!current) return null;
      const where = (row) => ({ blobKey: row.blob_key ?? null, mime: row.mime, name: row.name, bytes: Number(row.bytes) || 0, origin: current.origin });
      if (current.settled) return where(current);
      const rows = await q(
        `SELECT blob_key, mime, name, bytes
           FROM attachment_versions
          WHERE user_id = $1 AND attachment_id = $2 AND created_at <= $3::timestamptz - interval '1 millisecond'
          ORDER BY created_at DESC, revision DESC
          LIMIT 1`,
        [userId, id, at],
      );
      return rows[0] ? where(rows[0]) : null;
    },
    /**
     * A file as it stood at `at` — for a conversation shared as a snapshot
     * (PRV-011). The messages of a shared link stop at `shared_at`; its files
     * were read live, so a rewrite made afterwards — the owner's edit, a later
     * turn, `update_file` from another conversation — reached every visitor and
     * every copy carried on.
     *
     * A rewrite (`replaceAttachment`, the only path that changes a file's bytes)
     * files the outgoing copy as a version stamped with when *that* copy was
     * written, and stamps the file itself with the time of the rewrite. So the
     * file as it was at `at` is the file itself if it was last written by then,
     * otherwise the newest version written by then. Null when neither exists —
     * a history pruned past that point is refused, not guessed at.
     */
    async getAttachmentAt(userId, id, at) {
      // No moment, no snapshot: refused rather than read live (CODE-055).
      if (!at) return null;
      // Compared by the database. A moment handed in as a JS Date is cut to the
      // millisecond, which can only exclude the file itself (its time is the
      // database's own). Versions filed before CODE-056 carry times cut the same
      // way, so one may read up to a millisecond early: a version is taken only
      // when it is at least a millisecond older than the moment. That can refuse
      // a copy written in the last millisecond before sharing; it cannot admit
      // one written after.
      const found = await q(
        `SELECT id, name, mime, kind, bytes, data, blob_key, blob_etag, origin, source, chat_id, created_at,
                created_at <= $3::timestamptz AS settled
           FROM attachments WHERE id = $1 AND user_id = $2 AND pending_until IS NULL`,
        [id, userId, at],
      );
      const current = found[0] ?? null;
      if (!current) return null;
      const { settled, ...file } = current;
      if (settled) return withBytes(file);
      // The version's own key and ETag replace the file's, so its bytes are read, not the file's.
      const rows = await q(
        `SELECT name, mime, kind, bytes, data, blob_key, blob_etag, source, created_at
           FROM attachment_versions
          WHERE user_id = $1 AND attachment_id = $2 AND created_at <= $3::timestamptz - interval '1 millisecond'
          ORDER BY created_at DESC, revision DESC
          LIMIT 1`,
        [userId, id, at],
      );
      return rows[0] ? withBytes({ ...file, ...rows[0] }) : null;
    },
    /**
     * Give a file the assistant made a public link, or take it back (`token`
     * null). Only a generated file, only the owner's: an upload is somebody's
     * own document and is never published this way. Returns the token now in
     * force, or undefined when there is no such file.
     */
    async setAttachmentShare(userId, id, token) {
      const rows = await q(
        `UPDATE attachments SET share_token = $3
          WHERE id = $1 AND user_id = $2 AND origin = 'generated' AND pending_until IS NULL
          RETURNING share_token`,
        [id, userId, token],
      );
      return rows.length ? rows[0].share_token : undefined;
    },
    /** The share token a file has now, or null — for the interface to show. */
    async getAttachmentShare(userId, id) {
      const rows = await q('SELECT share_token FROM attachments WHERE id = $1 AND user_id = $2', [id, userId]);
      return rows[0]?.share_token ?? null;
    },
    /**
     * The file a share link points at, for the one route that serves without
     * signing in. Deliberately not scoped by account: the token *is* the
     * permission, 256 random bits that only the owner was ever shown.
     */
    async getSharedAttachment(token) {
      if (!token) return null;
      const rows = await q(
        `SELECT id, name, mime, kind, bytes, data, blob_key, blob_etag, origin, created_at
           FROM attachments WHERE share_token = $1 AND origin = 'generated' AND pending_until IS NULL`,
        [token],
      );
      return withBytes(rows[0]);
    },
    // Where the file a share link points at keeps its bytes, for the same route when it hands out a
    // signed link instead (Task 5): the row getSharedAttachment reads, and null where it is null.
    async sharedBlobKeyOf(token) {
      if (!token) return null;
      const rows = await q(
        `SELECT blob_key, mime, name, origin
           FROM attachments WHERE share_token = $1 AND origin = 'generated' AND pending_until IS NULL`,
        [token],
      );
      const row = rows[0];
      return row ? { blobKey: row.blob_key ?? null, mime: row.mime, name: row.name, origin: row.origin } : null;
    },
    /**
     * Several at once, for the transcript loader.
     *
     * It asked for them one at a time, inside the agent's per-step loop, so a
     * ten-step turn carrying eight files spent eighty *sequential* round trips
     * on rows it could have had in ten. Against Neon over HTTP that is seconds
     * of latency per turn spent entirely on waiting.
     *
     * Scoped by `user_id` like the singular form, so a guessed id from another
     * account simply is not in the result.
     */
    /**
     * The files themselves, bytes included, a couple at a time.
     *
     * This is the right shape — it replaced a genuine N+1 — and it needed a
     * ceiling. Uploads are capped at 5MB with six per message, so one call could
     * legitimately ask for ~40MB of base64 in a single result set: the query in
     * this file most likely to hit the Neon HTTP endpoint's response limit or a
     * serverless function's memory.
     *
     * Two ids per statement keeps any one response to about 13MB while still
     * being a handful of round trips rather than one per file. `ANY($2::text[])`
     * rather than an expanded `IN (...)`, so the query string is the same
     * whatever the batch holds and Postgres can reuse the plan.
     */
    // With the bytes in object storage (schema 54) the rows are small and the bytes come from there,
    // four at a time; a file that cannot be read stays in the batch marked `unreadable`, never the
    // reason it fails.
    async getAttachments(userId, ids) {
      if (!ids?.length) return [];
      const BATCH = 2;
      const out = [];
      for (let i = 0; i < ids.length; i += BATCH) {
        const rows = await q(
          `SELECT id, name, mime, kind, bytes, data, blob_key, blob_etag, origin, source, chat_id, created_at, vision_text
             FROM attachments WHERE user_id = $1 AND id = ANY($2::text[]) AND pending_until IS NULL`,
          [userId, ids.slice(i, i + BATCH)],
        );
        out.push(...rows);
      }
      return withBytesEach(out);
    },
    /**
     * Keep what a vision model read in a file, for the models that cannot see.
     * Scoped by account like every other write to this table.
     */
    async setAttachmentVisionText(userId, id, text) {
      const rows = await q(
        'UPDATE attachments SET vision_text = $3 WHERE id = $1 AND user_id = $2 AND pending_until IS NULL RETURNING id',
        [id, userId, text == null ? null : String(text).slice(0, 40_000)],
      );
      return rows.length > 0;
    },
    // What a turn needs of a file it keeps back (attachments.js, withheldView; Task 4 review, I-2):
    // `stamp`, the ETag of its bytes (null while they are in the database); `words`, the words kept
    // from those bytes, only while they are still those bytes; and `visionText`. Null for a file
    // this account does not have.
    async keptBackOf(userId, id) {
      const rows = await q(
        `SELECT blob_etag, vision_text,
                CASE WHEN words_etag IS NOT NULL AND words_etag = blob_etag THEN words END AS words
           FROM attachments WHERE id = $1 AND user_id = $2 AND pending_until IS NULL`,
        [id, userId],
      );
      const row = rows[0];
      return row ? { stamp: row.blob_etag ?? null, words: row.words ?? null, visionText: row.vision_text ?? null } : null;
    },
    // Keep a file's words beside it, for the bytes whose ETag is `stamp`. Written only while the file
    // still has those bytes, so words read just before a rewrite are never kept for the new ones.
    async keepWords(userId, id, words, stamp) {
      if (!stamp) return false;
      const rows = await q(
        `UPDATE attachments SET words = $3, words_etag = $4
          WHERE id = $1 AND user_id = $2 AND blob_etag = $4 AND pending_until IS NULL RETURNING id`,
        [id, userId, String(words ?? '').slice(0, WORDS_MAX_CHARS), stamp],
      );
      return rows.length > 0;
    },
    /**
     * Everything the assistant made in one conversation, newest first.
     *
     * Without the bytes: this answers "what did we produce here", which is a
     * list of names and sizes, not megabytes of base64.
     */
    async listGeneratedFiles(userId, chatId) {
      return q(
        `SELECT id, name, mime, kind, bytes, origin, created_at FROM attachments
          WHERE user_id = $1 AND chat_id = $2 AND (origin = 'generated' OR (origin = 'google_drive' AND derived_from IS NOT NULL))
            AND pending_until IS NULL
       ORDER BY created_at DESC`,
        [userId, chatId],
      );
    },
    /**
     * Everything the assistant has made on this account.
     *
     * Across conversations rather than within one: the artifacts shelf is a
     * place to find the thing you made on Tuesday, and remembering which
     * conversation that was is the problem it exists to remove.
     */
    async listAllGeneratedFiles(userId, limit = 200) {
      /**
       * The first words of a file that was kept only as bytes, for its card on the shelf.
       *
       * What arrives is the front of the base64, cut wherever 800 characters ended: a base64
       * group is four characters, and a Vietnamese letter is two or three bytes, so both cuts
       * can land inside something. The half group is dropped before decoding and the half
       * character that decoding turns into U+FFFD after it, rather than showing a lozenge.
       */
      const openingOf = (head) => {
        const whole = String(head).slice(0, Math.floor(String(head).length / 4) * 4);
        const text = Buffer.from(whole, 'base64').toString('utf8');
        // By code point, so an emoji at the cut is whole or gone rather than half a surrogate pair.
        return Array.from(text.at(-1) === String.fromCharCode(0xfffd) ? text.slice(0, -1) : text).slice(0, 400).join('');
      };
      const rows = await q(
        // The opening of the source, so the shelf can show a window onto each
        // artifact rather than a row of identical file icons. Clipped in SQL
        // because the alternative is moving every document to the browser to
        // throw away all but the first few lines of each.
        //
        // A file handed over from the cloud computer has no source, only bytes, so
        // for those text rows the opening comes from the start of the bytes instead.
        // (Only while the bytes are in the row: one in object storage shows no opening,
        // rather than every card reading a whole file to show a few lines of it.)
        `SELECT a.id, a.name, a.mime, a.kind, a.bytes, a.origin, a.chat_id, a.created_at,
                c.title AS chat_title, left(a.source, 400) AS peek,
                CASE WHEN a.source IS NULL AND a.kind = 'text' THEN left(a.data, 800) END AS data_head
           FROM attachments a
      LEFT JOIN chats c ON c.id = a.chat_id
          WHERE a.user_id = $1 AND a.origin = 'generated' AND a.pending_until IS NULL
       ORDER BY a.created_at DESC
          LIMIT $2`,
        [userId, Math.min(Math.max(Number(limit) || 200, 1), 500)],
      );
      return rows.map(({ data_head: head, ...row }) => (head ? { ...row, peek: openingOf(head) } : row));
    },
    /** Throw one away. Only ever something the assistant made. */
    async deleteGeneratedFile(userId, id) {
      const rows = await q(
        `DELETE FROM attachments WHERE id = $1 AND user_id = $2 AND origin = 'generated' RETURNING id`,
        [id, userId],
      );
      if (rows[0]) await q(`DELETE FROM attachments WHERE user_id = $1 AND derived_from = $2 AND origin = 'rendered'`, [userId, id]);
      return rows.length > 0;
    },

    /* ── Settings → Privacy → Your data (owner, 2026-11-01) ───────────────
     *
     * What this account holds, kind by kind, a page at a time: the shared ones
     * and the rest asked for separately (`shared`), as the page lists them —
     * what anybody with a link can open on top. A phrase narrows by name, its
     * wildcards searched for rather than obeyed (see searchChats). Always this
     * account's own, and never an incognito conversation or its files: those go
     * when it is left, and are kept out of everything.
     */
    async listDataChats(userId, { query = '', shared = false, offset = 0, limit = 20 } = {}) {
      const like = likeOf(query);
      const where = `c.user_id = $1 AND NOT COALESCE(c.incognito, FALSE)
        AND ${shared ? 'c.share_token IS NOT NULL' : 'c.share_token IS NULL'}
        AND ($2::text IS NULL OR c.title ILIKE $2 ESCAPE '\\')`;
      const [rows, count] = await Promise.all([
        q(
          `SELECT c.id, c.title, c.share_token, c.shared_at, c.updated_at FROM chats c
            WHERE ${where} ORDER BY c.updated_at DESC, c.id LIMIT $3 OFFSET $4`,
          [userId, like, pageSize(limit), pageStart(offset)],
        ),
        q(`SELECT COUNT(*)::int AS n FROM chats c WHERE ${where}`, [userId, like]),
      ]);
      return { items: rows, total: count[0]?.n ?? 0 };
    },
    /**
     * Files: what the assistant made (`generated`) or what was sent (`upload`).
     * A made file is shared by its own link. An upload has none — uploads are
     * never published by themselves — but one sent in a conversation that is
     * shared, before it was, is opened by anybody with that link, so it is
     * listed as shared, with the conversation it goes with. "Updated" is the
     * last rewrite of a made file: its newest version is the copy put aside
     * when it was rewritten.
     */
    async listDataFiles(userId, { origin = 'generated', query = '', shared = false, offset = 0, limit = 20 } = {}) {
      const upload = origin === 'upload';
      const like = likeOf(query);
      const sharedChat = `c.share_token IS NOT NULL AND c.shared_at IS NOT NULL AND a.created_at <= c.shared_at`;
      // A file picked from Drive is never handed out by a link (PRV-026), so it is
      // never listed as shared (PRV-036) — only an upload in a shared conversation is.
      const isShared = upload ? `(a.origin = 'upload' AND ${sharedChat})` : 'a.share_token IS NOT NULL';
      // What the person sent is an upload or a file picked from their Drive (PRV-015): both are
      // theirs to see and delete here; only uploads go out with a shared conversation.
      const origins = upload ? ['upload', 'google_drive'] : ['generated'];
      // A big file sent straight to the machine is the person's too; its row says where it is.
      const where = `a.user_id = $1 AND (a.origin = ANY($2::text[]) ${upload ? "OR (a.origin = 'machine' AND a.source LIKE 'uploads/%')" : ''})
        AND a.pending_until IS NULL
        AND NOT COALESCE(c.incognito, FALSE)
        AND ${shared ? isShared : `NOT COALESCE(${isShared}, FALSE)`}
        AND ($3::text IS NULL OR a.name ILIKE $3 ESCAPE '\\')`;
      const from = `FROM attachments a LEFT JOIN chats c ON c.id = a.chat_id AND c.user_id = a.user_id`;
      const [rows, count] = await Promise.all([
        q(
          `SELECT a.id, a.name, a.mime, a.kind, a.bytes, a.chat_id, a.created_at,
                  ${upload ? 'NULL' : 'a.share_token'} AS share_token, c.title AS chat_title,
                  COALESCE((SELECT MAX(v.created_at) FROM attachment_versions v WHERE v.attachment_id = a.id), a.created_at) AS updated_at
             ${from}
            WHERE ${where}
         ORDER BY updated_at DESC, a.id LIMIT $4 OFFSET $5`,
          [userId, origins, like, pageSize(limit), pageStart(offset)],
        ),
        q(`SELECT COUNT(*)::int AS n ${from} WHERE ${where}`, [userId, origins, like]),
      ]);
      return { items: rows, total: count[0]?.n ?? 0 };
    },
    /**
     * Feedback this account sent. "Shared" is one sent with a copy of a
     * conversation the deployment's administrators can still read — the copy
     * goes when the conversation does (deleteChat), or when it is removed here.
     */
    async listDataFeedback(userId, { query = '', shared = false, offset = 0, limit = 20 } = {}) {
      const like = likeOf(query);
      const withCopy = 'f.transcript IS NOT NULL AND c.id IS NOT NULL';
      const where = `f.user_id = $1 AND ${shared ? withCopy : `NOT (${withCopy})`}
        AND ($2::text IS NULL OR f.body ILIKE $2 ESCAPE '\\' OR f.topic ILIKE $2 ESCAPE '\\')`;
      const from = 'FROM feedback f LEFT JOIN chats c ON c.id = f.chat_id AND c.user_id = f.user_id';
      const [rows, count] = await Promise.all([
        q(
          `SELECT f.id, f.topic, f.topic_other, f.kind, f.issue, left(f.body, 240) AS body, f.created_at,
                  CASE WHEN c.id IS NULL THEN NULL ELSE f.chat_title END AS chat_title
             ${from} WHERE ${where}
         ORDER BY f.created_at DESC, f.id LIMIT $3 OFFSET $4`,
          [userId, like, pageSize(limit), pageStart(offset)],
        ),
        q(`SELECT COUNT(*)::int AS n ${from} WHERE ${where}`, [userId, like]),
      ]);
      return { items: rows, total: count[0]?.n ?? 0 };
    },
    /** Everything kept of the feedback this account sent, any conversation copy included — for the export (PRV-014). */
    async exportFeedback(userId) {
      return q(
        `SELECT topic, topic_other, kind, issue, body, affect, frequency, worked_before, chat_title, transcript, answer, client, created_at
           FROM feedback WHERE user_id = $1 ORDER BY created_at, id`,
        [userId],
      );
    },
    /**
     * How much of each kind can be reached from outside now — the count beside
     * each Manage in Privacy. One statement; the same rules as the lists above.
     */
    async dataSummary(userId) {
      const rows = await q(
        `SELECT
           (SELECT COUNT(*)::int FROM chats c
             WHERE c.user_id = $1 AND NOT COALESCE(c.incognito, FALSE) AND c.share_token IS NOT NULL) AS chats,
           (SELECT COUNT(*)::int FROM attachments a LEFT JOIN chats c ON c.id = a.chat_id AND c.user_id = a.user_id
             WHERE a.user_id = $1 AND a.origin = 'generated' AND a.share_token IS NOT NULL AND a.pending_until IS NULL
               AND NOT COALESCE(c.incognito, FALSE)) AS artifacts,
           (SELECT COUNT(*)::int FROM attachments a JOIN chats c ON c.id = a.chat_id AND c.user_id = a.user_id
             WHERE a.user_id = $1 AND a.origin = 'upload' AND a.pending_until IS NULL AND NOT COALESCE(c.incognito, FALSE)
               AND c.share_token IS NOT NULL AND c.shared_at IS NOT NULL AND a.created_at <= c.shared_at) AS uploads,
           (SELECT COUNT(*)::int FROM feedback f JOIN chats c ON c.id = f.chat_id AND c.user_id = f.user_id
             WHERE f.user_id = $1 AND f.transcript IS NOT NULL) AS feedback`,
        [userId],
      );
      const row = rows[0] || {};
      return { chats: row.chats ?? 0, artifacts: row.artifacts ?? 0, uploads: row.uploads ?? 0, feedback: row.feedback ?? 0 };
    },
    /** Throw away a file this account sent — uploaded, or picked from Drive. A made file goes by deleteGeneratedFile. */
    async deleteUpload(userId, id) {
      return !!(await this.takeUpload(userId, id));
    },
    /** The same, saying what the row pointed at: a big file's bytes are on the machine, not here. */
    async takeUpload(userId, id) {
      const rows = await q(`DELETE FROM attachments WHERE id = $1 AND user_id = $2 AND (origin IN ('upload', 'google_drive') OR (origin = 'machine' AND source LIKE 'uploads/%')) RETURNING id, origin, source`, [id, userId]);
      if (rows[0]) await q(`DELETE FROM attachments WHERE user_id = $1 AND derived_from = $2 AND origin = 'rendered'`, [userId, id]);
      return rows[0] || null;
    },
    /** Feedback this account sent, deleted by its sender. */
    async deleteOwnFeedback(userId, id) {
      const rows = await q(`DELETE FROM feedback WHERE id = $1 AND user_id = $2 RETURNING id`, [String(id), userId]);
      return rows.length > 0;
    },
    /** The copy of a conversation sent with feedback, taken back — the feedback itself stays. */
    async forgetOwnFeedbackTranscript(userId, id) {
      const rows = await q(
        `UPDATE feedback SET transcript = NULL, chat_title = NULL, answer = NULL WHERE id = $1 AND user_id = $2 RETURNING id`,
        [String(id), userId],
      );
      return rows.length > 0;
    },
    /** The copy of somebody's file that holds the changes made to it, if any has been made. */
    async findDerivedFile(userId, id) {
      const rows = await q("SELECT * FROM attachments WHERE user_id = $1 AND derived_from = $2 AND origin <> 'rendered' AND pending_until IS NULL ORDER BY created_at DESC LIMIT 1", [userId, id]);
      return withBytes(rows[0]);
    },
    /** LibreOffice's drawing of exactly these bytes of a file, if one has been made. */
    async findRenderedFile(userId, id, stamp) {
      const rows = await q(`SELECT id, name, bytes FROM attachments WHERE user_id = $1 AND derived_from = $2 AND origin = 'rendered' AND source = $3 AND pending_until IS NULL LIMIT 1`, [userId, id, stamp]);
      return rows[0] || null;
    },
    /** The Office files somebody has sent in this conversation, newest first. */
    async recentOfficeUploads(userId, chatId, limit = 3) {
      return q(
        `SELECT id, name, kind, created_at FROM attachments
          WHERE user_id = $1 AND chat_id = $2 AND origin = 'upload' AND kind = 'office' AND pending_until IS NULL
          ORDER BY created_at DESC LIMIT $3`,
        [userId, chatId, limit],
      );
    },
    /** Replace a generated file's bytes in place, keeping its id and its link. */
    /**
     * Rewrite a file the assistant made, keeping its id — and keeping what it
     * used to be.
     *
     * The outgoing copy is filed as a version before the new one lands, so the
     * two writes are ordered: history first, then the file. If the second fails
     * the worst case is a version identical to the current file, which is
     * harmless; the other order can lose a document.
     */
    async replaceAttachment(userId, id, { data, bytes, source, name, mime }) {
      const current = (await q('SELECT * FROM attachments WHERE id = $1 AND user_id = $2 AND pending_until IS NULL', [id, userId]))[0];
      // A copy of a Drive file keeps that origin (attachments.js `saveChangedFile`) and is changed the same way.
      if (!current || (current.origin !== 'generated' && !(current.origin === 'google_drive' && current.derived_from))) return null;

      // Enforced here because all four rewrite paths reach this and only the
      // upload path checked. See MAX_ATTACHMENT_BYTES (and maxAttachmentBytes, schema 54).
      const limit = maxAttachmentBytes();
      if (Number(bytes) > limit) {
        throw new Error(
          `That document came to ${Math.round(Number(bytes) / 1024 / 1024)}MB, over the ` +
            `${Math.round(limit / 1024 / 1024)}MB limit for a single file.`,
        );
      }

      // Scoped by account as well as attachment. The table carries user_id and
      // every other query here uses it; leaving it off made this the one read
      // whose correctness rested on the check twelve lines above rather than on
      // the statement itself.
      const seen = await q(
        'SELECT COALESCE(MAX(revision), 0)::int AS n FROM attachment_versions WHERE attachment_id = $1 AND user_id = $2',
        [id, userId],
      );
      // Each rewrite files what it replaces as the next revision, so the first
      // one files the original as revision 1. Without that the history would
      // start at the second draft and "go back to the first one" would be
      // impossible.
      // Copied inside the database, not through JS (CODE-056): a time read back
      // into a JS Date is cut to the millisecond, and a version stamped a little
      // earlier than it was written could be taken for the copy a conversation
      // was shared with.
      //
      // Since schema 54, the new bytes go to storage first, at a key of their own, and then one
      // statement files the outgoing copy (with its key, which the version row now holds) and
      // writes the new one: both or neither, so the old key is never left held by nothing and the
      // trigger has nothing to queue. A key is never written over, so nothing is copied in storage.
      const revision = seen[0].n + 1;
      const placed = await placeBytes(id, { data, mime: mime ?? current.mime, name: name ?? current.name, origin: current.origin });
      let rows;
      try {
        rows = await q(
          `WITH filed AS (
             INSERT INTO attachment_versions (id, attachment_id, user_id, revision, name, mime, kind, bytes, data, blob_key, blob_etag, source, created_at)
             SELECT $8, id, user_id, $9, name, mime, kind, bytes, data, blob_key, blob_etag, source, created_at
               FROM attachments
              WHERE id = $1 AND user_id = $2 AND (origin = 'generated' OR (origin = 'google_drive' AND derived_from IS NOT NULL))
           RETURNING attachment_id
           )
           UPDATE attachments
              SET data = $3, blob_key = $10, blob_etag = $11, bytes = $4, source = $5,
                  name = COALESCE($6, name), mime = COALESCE($7, mime), created_at = NOW(),
                  words = NULL, words_etag = NULL
            WHERE id = $1 AND user_id = $2 AND id IN (SELECT attachment_id FROM filed)
        RETURNING id, name, mime, kind, bytes, origin, created_at`,
          [id, userId, placed.data, bytes, source ?? null, name ?? null, mime ?? null, `${id}-v${revision}`, revision, placed.blobKey, placed.blobEtag],
        );
      } catch (err) {
        // Queued, not removed: a rewrite that committed before its reply was lost holds this key,
        // and removing it would lose the newest edit (see forgetBlobs).
        await queueTrash([placed.blobKey]);
        throw err;
      }
      // Gone between the read above and the write: the new bytes have no row to hold them.
      if (!rows[0]) await forgetBlobs([placed.blobKey]);

      /**
       * Keep the last twenty drafts, not all of them.
       *
       * Every rewrite copies the *entire* outgoing file — base64 and all — into
       * a new row, and nothing was ever removing them: `attachment_versions` is
       * the fastest-growing table in the database by bytes and appears in no
       * pruner. A document rewritten fifty times was fifty full copies kept for
       * ever, for a history nobody scrolls past the first few entries of.
       *
       * Twenty is generous for "go back to the one before the change I regret",
       * which is what the feature is for.
       */
      // The drafts pruned here queue their objects by trigger (schema 54).
      await q(
        `DELETE FROM attachment_versions
          WHERE attachment_id = $1 AND user_id = $2 AND revision <= $3`,
        [id, userId, revision - KEEP_VERSIONS],
      );

      return rows[0] ?? null;
    },

    /** Every earlier copy, newest first. Metadata only — the bytes are big. */
    async listAttachmentVersions(userId, attachmentId) {
      return q(
        `SELECT id, revision, name, mime, kind, bytes, created_at
           FROM attachment_versions
          WHERE user_id = $1 AND attachment_id = $2
          ORDER BY revision DESC`,
        [userId, attachmentId],
      );
    },

    /** One earlier copy, with its bytes — for showing it, or putting it back. */
    async getAttachmentVersion(userId, attachmentId, revision) {
      const rows = await q(
        `SELECT * FROM attachment_versions
          WHERE user_id = $1 AND attachment_id = $2 AND revision = $3`,
        [userId, attachmentId, Number(revision)],
      );
      return withBytes(rows[0]);
    },
    /** Bind loose uploads to the conversation they were sent in. */
    async attachToChat(userId, chatId, ids) {
      if (!ids?.length) return;
      // Never a direct upload still in flight: it becomes a file only when it is finished.
      await q('UPDATE attachments SET chat_id = $3 WHERE user_id = $1 AND id = ANY($2::text[]) AND pending_until IS NULL', [
        userId,
        ids,
        chatId,
      ]);
    },
    /**
     * Sweep uploads that were never sent.
     *
     * Somebody attaches three photos, changes their mind and closes the tab. The
     * rows are already written, and nothing else would ever look at them again.
     */
    async pruneOrphanAttachments(olderThanHours = 24) {
      // A project source's original is an upload with no conversation too — it
      // belongs to the shelf, not a message — and this sweep used to take it a
      // day after it was added: the download vanished, and a picture on the
      // shelf lost the only copy of its bytes. Anything a shelf points at stays.
      // `google_drive` is an upload picked from Drive (googleData.js).
      await q(
        `DELETE FROM attachments a
          WHERE a.chat_id IS NULL AND (a.origin IN ('upload', 'google_drive') OR (a.origin = 'machine' AND a.source LIKE 'uploads/%'))
            AND a.created_at < NOW() - ($1 || ' hours')::interval
            AND NOT EXISTS (SELECT 1 FROM project_files p WHERE p.attachment_id = a.id)`,
        [String(olderThanHours)],
      );
      // A step screenshot kept before it was tied to its conversation has nothing
      // that would ever delete it — no conversation to go with, no shelf to be
      // removed from. A month is long enough to look back at a run.
      await q(
        `DELETE FROM attachments
          WHERE chat_id IS NULL AND origin = 'step' AND created_at < NOW() - INTERVAL '30 days'`,
      );
    },

    /**
     * Stored files nothing can reach any more, and how much room they take.
     *
     * Two kinds, both safe to delete by construction:
     *
     *   detached  a file still labelled with a conversation that no longer
     *             exists. `attachments.chat_id` has no foreign key (it is set
     *             after the upload), so a conversation removed any way other
     *             than `deleteChat` left its files behind.
     *   unsent    an upload with no conversation and no project shelf pointing
     *             at it, older than a day — what the daily sweep removes, counted
     *             here so a sweep that has not been running shows up as a number.
     *
     * And one that is reported but never deleted, because deleting would lose
     * the only thing left: a project source whose original is gone (`lost`) —
     * the text is still on the shelf and still answers questions.
     */
    async storageReport() {
      const [row] = await q(
        `SELECT
           (SELECT COUNT(*) FROM attachments a
             WHERE a.chat_id IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM chats c WHERE c.id = a.chat_id))::int AS detached,
           (SELECT COALESCE(SUM(a.bytes), 0) FROM attachments a
             WHERE a.chat_id IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM chats c WHERE c.id = a.chat_id))::bigint AS detached_bytes,
           (SELECT COUNT(*) FROM attachments a
             WHERE a.chat_id IS NULL AND a.origin IN ('upload', 'google_drive')
               AND a.created_at < NOW() - INTERVAL '24 hours'
               AND NOT EXISTS (SELECT 1 FROM project_files p WHERE p.attachment_id = a.id))::int AS unsent,
           (SELECT COALESCE(SUM(a.bytes), 0) FROM attachments a
             WHERE a.chat_id IS NULL AND a.origin IN ('upload', 'google_drive')
               AND a.created_at < NOW() - INTERVAL '24 hours'
               AND NOT EXISTS (SELECT 1 FROM project_files p WHERE p.attachment_id = a.id))::bigint AS unsent_bytes,
           (SELECT COUNT(*) FROM project_files WHERE attachment_id IS NULL)::int AS lost,
           (SELECT COUNT(*) FROM attachments WHERE pending_until IS NULL)::int AS files,
           (SELECT COALESCE(SUM(bytes), 0) FROM attachments WHERE pending_until IS NULL)::bigint AS files_bytes,
           (SELECT COALESCE(SUM(bytes), 0) FROM attachment_versions)::bigint AS versions_bytes,
           (SELECT COUNT(*) FROM attachments WHERE blob_key IS NULL AND data IS NOT NULL AND origin <> 'machine')::int
         + (SELECT COUNT(*) FROM attachment_versions WHERE blob_key IS NULL AND data IS NOT NULL)::int AS held_count,
           (SELECT COALESCE(SUM(bytes), 0) FROM attachments WHERE blob_key IS NULL AND data IS NOT NULL AND origin <> 'machine')::bigint
         + (SELECT COALESCE(SUM(bytes), 0) FROM attachment_versions WHERE blob_key IS NULL AND data IS NOT NULL)::bigint AS held_bytes,
           (SELECT COUNT(*) FROM attachments WHERE blob_key IS NOT NULL AND pending_until IS NULL)::int
         + (SELECT COUNT(*) FROM attachment_versions WHERE blob_key IS NOT NULL)::int AS stored_count,
           (SELECT COALESCE(SUM(bytes), 0) FROM attachments WHERE blob_key IS NOT NULL AND pending_until IS NULL)::bigint
         + (SELECT COALESCE(SUM(bytes), 0) FROM attachment_versions WHERE blob_key IS NOT NULL)::bigint AS stored_bytes,
           (SELECT COUNT(*) FROM attachments WHERE thumb IS NOT NULL)::int
         + (SELECT COUNT(*) FROM project_files WHERE thumb IS NOT NULL)::int AS previews_held,
           (SELECT COUNT(*) FROM attachments WHERE thumb_key IS NOT NULL)::int
         + (SELECT COUNT(*) FROM project_files WHERE thumb_key IS NOT NULL)::int AS previews_stored,
           (SELECT COUNT(*) FROM attachments WHERE pending_until IS NOT NULL)::int AS pending,
           (SELECT COUNT(*) FROM blob_trash)::int AS trash,
           pg_database_size(current_database())::bigint AS database_bytes`,
      );
      // What each table weighs on disk, indexes and moved-out values included, so the report shows
      // where the database's size is and whether compacting the file tables gave it back (Task 3).
      const tables = await q(
        `SELECT c.relname AS name, pg_total_relation_size(c.oid)::bigint AS bytes
           FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
          WHERE s.nspname = 'public' AND c.relkind IN ('r', 'p')
       ORDER BY bytes DESC, name`,
      );
      const n = (v) => Number(v || 0);
      return {
        detached: { count: n(row.detached), bytes: n(row.detached_bytes) },
        unsent: { count: n(row.unsent), bytes: n(row.unsent_bytes) },
        lostOriginals: n(row.lost),
        files: { count: n(row.files), bytes: n(row.files_bytes) },
        versionsBytes: n(row.versions_bytes),
        databaseBytes: n(row.database_bytes),
        tables: tables.map((t) => ({ name: String(t.name), bytes: n(t.bytes) })),
        // Where the bytes are (schema 54), by each file's own size: still in the database (rows and
        // versions, a file kept on the cloud computer not among them), and in object storage.
        inDatabaseBytes: n(row.held_bytes),
        inDatabaseCount: n(row.held_count),
        inObjectStoreBytes: n(row.stored_bytes),
        inObjectStoreCount: n(row.stored_count),
        previews: { inDatabase: n(row.previews_held), inObjectStore: n(row.previews_stored) },
        pendingUploads: n(row.pending),
        trashQueued: n(row.trash),
      };
    },
    /** Where this account's files too large for the conversation are kept on its machine, newest first. */
    async machineFilePaths(userId, limit = 500) {
      const rows = await q(
        `SELECT source FROM attachments WHERE user_id = $1 AND origin = 'machine' AND source IS NOT NULL
       ORDER BY created_at DESC LIMIT $2`,
        [userId, limit],
      );
      return rows.map((row) => row.source);
    },
    /** Files sent straight to a machine, a month on: `expireMachineUploads` takes the row and the bytes together. */
    async expiredMachineUploads(days = 30, limit = 20) {
      return q(
        `SELECT id, user_id, source FROM attachments
          WHERE origin = 'machine' AND source LIKE 'uploads/%' AND created_at < NOW() - ($1 || ' days')::interval
       ORDER BY created_at LIMIT $2`,
        [String(days), limit],
      );
    },

    /** Delete what `storageReport` calls detached and unsent. Returns how many of each went. */
    async pruneUnreachableFiles() {
      // LibreOffice's drawing is a copy of a file, made again in a moment: not kept past a
      // month, or past the file it was drawn from.
      await q(
        `DELETE FROM attachments a
          WHERE a.origin = 'rendered'
            AND (a.created_at < NOW() - INTERVAL '30 days'
                 OR NOT EXISTS (SELECT 1 FROM attachments o WHERE o.id = a.derived_from AND o.user_id = a.user_id))`,
      );
      const detached = await q(
        `DELETE FROM attachments a
          WHERE a.chat_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM chats c WHERE c.id = a.chat_id)
      RETURNING a.id`,
      );
      const unsent = await q(
        `DELETE FROM attachments a
          WHERE a.chat_id IS NULL AND a.origin IN ('upload', 'google_drive')
            AND a.created_at < NOW() - INTERVAL '24 hours'
            AND NOT EXISTS (SELECT 1 FROM project_files p WHERE p.attachment_id = a.id)
      RETURNING a.id`,
      );
      // A direct upload never finished in its 15 minutes (schema 54); the trigger queues its object.
      const expired = await q(`DELETE FROM attachments WHERE pending_until < NOW() RETURNING id`);
      return { detached: detached.length, unsent: unsent.length, expired: expired.length };
    },

    // ── direct uploads in flight, and the objects nothing holds (schema 54) ──
    // A row for a file the browser is about to send straight to storage: its key, the size it
    // declared, and 15 minutes to arrive. It is in no getter, list or shelf until it is finished,
    // and counts against the account's room from now (bytesOfUser).
    async createPendingUpload(userId, { id, name, mime, kind, bytes, chatId = null, blobKey }) {
      // Only a key made for this file (newBlobKey, `f/<id>/<write>`), so no row can point at another
      // file's object. The key names no account (final review M-3): the row's user_id says whose it is.
      const prefix = `f/${id}/`;
      if (typeof blobKey !== 'string' || !blobKey.startsWith(prefix) || !/^[0-9a-f-]{36}$/.test(blobKey.slice(prefix.length))) {
        throw new Error('That upload does not belong to this account.');
      }
      const rows = await q(
        `INSERT INTO attachments (id, user_id, name, mime, kind, bytes, data, origin, chat_id, blob_key, pending_until)
         VALUES ($1, $2, $3, $4, $5, $6, NULL, 'upload', $7, $8, NOW() + ($9 || ' minutes')::interval)
      RETURNING id, name, mime, kind, bytes, chat_id, blob_key, pending_until`,
        [id, userId, name, mime, kind, bytes, chatId, blobKey, String(PENDING_MINUTES)],
      );
      return pendingOf(rows[0]);
    },
    // One of this account's uploads in flight, while its 15 minutes last; null otherwise.
    async getPendingUpload(userId, id) {
      const rows = await q(
        `SELECT id, name, mime, kind, bytes, chat_id, blob_key, pending_until FROM attachments
          WHERE id = $1 AND user_id = $2 AND pending_until >= NOW()`,
        [id, userId],
      );
      return rows[0] ? pendingOf(rows[0]) : null;
    },
    // The upload arrived and was checked: it becomes a file like any other, its preview kept where
    // previews are, and its reads pinned to the ETag the check saw. Null when it is not in flight.
    // Never without that ETag (review, M-2): a file whose reads cannot be pinned is not finished.
    async finishPendingUpload(userId, id, { bytes, thumb = null, kind = null, etag = null }) {
      const tag = recordableEtag(etag);
      if (!tag) throw new Error('An upload cannot be finished without the ETag of the file that arrived.');
      const preview = await placeThumb(id, thumb);
      let rows;
      try {
        rows = await q(
          `UPDATE attachments
              SET pending_until = NULL, bytes = $3, kind = COALESCE($4, kind), thumb = $5, thumb_key = $6,
                  blob_etag = $7, created_at = NOW()
            WHERE id = $1 AND user_id = $2 AND pending_until >= NOW()
        RETURNING id, name, mime, kind, bytes, origin, created_at`,
          [id, userId, bytes, kind, preview.thumb, preview.thumbKey, tag],
        );
      } catch (err) {
        await queueTrash([preview.thumbKey]);
        throw err;
      }
      if (!rows[0]) await forgetBlobs([preview.thumbKey]);
      return rows[0] ?? null;
    },
    // This account's uploads whose 15 minutes are up, asked for before its next link; how many.
    async dropPendingUploads(userId) {
      const rows = await q('DELETE FROM attachments WHERE user_id = $1 AND pending_until < NOW() RETURNING id', [userId]);
      return rows.length;
    },
    // This account's uploads in flight now.
    async countPendingUploads(userId) {
      const rows = await q('SELECT COUNT(*)::int AS n FROM attachments WHERE user_id = $1 AND pending_until >= NOW()', [userId]);
      return Number(rows[0]?.n) || 0;
    },
    // Keys for the trash from below the store: the move of files already in the database
    // (server/blobs/move.js) queues a copy storage would not delete just then, or one whose row
    // may or may not have gone in. Best effort, as for the store's own writes; a key a row holds
    // is spared by emptyBlobTrash.
    queueTrash,
    // Delete the objects the trash holds (a row's trigger queued them), oldest first, within
    // `budgetMs`. A key some row still holds is taken off the queue without being deleted, however
    // it got there. The rest go to storage a few at a time, and only what storage confirmed leaves
    // the queue, so a failure is tried again next run. One DELETE per key, which is free, rather than
    // a batched DeleteObjects: no XML or Content-MD5 to get wrong, and only confirmed keys leave.
    // `removed` is what went; `kept` is what this run took up and left queued. With files kept in the
    // database nothing is asked of storage, and the queue waits for it.
    // A key whose delete failed goes to the back of the queue (review, M-4), so keys that can never
    // be deleted cannot fill every run's batch and stall the rest behind them. `limit` is how many
    // keys one run takes up, at most 2,000.
    // A key is taken up only once it has waited `minAgeMs`, an hour unless a test says less (final
    // review M-1). A key can be queued while a row may still come to hold it: an upload in its 15
    // minutes, or a write whose reply was lost while the database committed it. The run spares a key
    // a row holds when it looks, and an hour is far past the last moment such a row could appear.
    async emptyBlobTrash({ budgetMs = 20_000, limit = TRASH_BATCH, minAgeMs = TRASH_MIN_AGE_MS } = {}) {
      if (blobBackend() !== 'r2') {
        const waiting = await q('SELECT COUNT(*)::int AS n FROM blob_trash');
        return { removed: 0, kept: Number(waiting[0]?.n) || 0 };
      }
      const startedAt = Date.now();
      const take = Math.min(Math.max(Math.trunc(Number(limit)) || TRASH_BATCH, 1), TRASH_BATCH);
      const age = Number.isFinite(Number(minAgeMs)) ? Math.max(0, Math.trunc(Number(minAgeMs))) : TRASH_MIN_AGE_MS;
      const batch = (
        await q(`SELECT key FROM blob_trash WHERE queued_at <= NOW() - ($2::float8 * interval '1 millisecond') ORDER BY queued_at, key LIMIT $1`, [take, age])
      ).map((r) => r.key);
      if (!batch.length) return { removed: 0, kept: 0 };
      const held = await q(
        `DELETE FROM blob_trash t
          WHERE t.key = ANY($1::text[])
            AND (t.key IN (SELECT blob_key FROM attachments WHERE blob_key = ANY($1::text[]))
              OR t.key IN (SELECT blob_key FROM attachment_versions WHERE blob_key = ANY($1::text[]))
              OR t.key IN (SELECT thumb_key FROM attachments WHERE thumb_key = ANY($1::text[]))
              OR t.key IN (SELECT thumb_key FROM project_files WHERE thumb_key = ANY($1::text[])))
      RETURNING t.key`,
        [batch],
      );
      const spared = new Set(held.map((r) => r.key));
      const loose = batch.filter((key) => !spared.has(key));
      let removed = 0;
      const failed = [];
      for (let at = 0; at < loose.length; at += TRASH_REMOVE_PER_CALL) {
        if (Date.now() - startedAt >= budgetMs) break;
        const done = await removeBlobs(loose.slice(at, at + TRASH_REMOVE_PER_CALL));
        if (done.removed.length) await q('DELETE FROM blob_trash WHERE key = ANY($1::text[])', [done.removed]);
        removed += done.removed.length;
        failed.push(...done.failed);
      }
      if (failed.length) await q('UPDATE blob_trash SET queued_at = NOW() WHERE key = ANY($1::text[])', [failed]);
      return { removed, kept: loose.length - removed };
    },

    // ── worker relay ────────────────────────────────────────────────
    async enqueueJob(userId, job) {
      await q(
        `INSERT INTO tool_jobs (id, user_id, chat_id, tool, input, device_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          job.id,
          userId,
          job.chatId ?? null,
          job.tool,
          toJson(job.input ?? {}),
          job.deviceId ?? null,
        ],
      );
      return job;
    },
    /**
     * Hand a worker one job.
     *
     * Scoped by `userId`, which is the tenancy boundary, and then by device: a
     * job addressed to the laptop must not be answered by the desktop just
     * because the desktop polled first. A job with no device named is for
     * whoever is available, which is what a single-machine account always sees.
     */
    async claimJob(userId, deviceId = null) {
      const rows = await q(
        `UPDATE tool_jobs SET status = 'running', claimed_at = NOW()
          WHERE id = (
            SELECT id FROM tool_jobs
             WHERE status = 'pending' AND user_id = $1
               AND (device_id IS NULL OR device_id = $2)
             ORDER BY created_at ASC
             LIMIT 1
             FOR UPDATE SKIP LOCKED
          )
      RETURNING id, chat_id, tool, input`,
        [userId, deviceId],
      );
      const r = rows[0];
      return r ? { id: r.id, chatId: r.chat_id, tool: r.tool, input: r.input } : null;
    },
    /**
     * When this account last had work for a computer.
     *
     * Read once per poll to decide how long to hold the request open. On a
     * machine you own, holding a connection for 25 seconds costs nothing. On a
     * serverless deployment it is 25 seconds of billed execution, repeated
     * around the clock by a worker that is doing nothing — which is how a free
     * tier gets spent on an idle laptop. Recent work means somebody is waiting
     * and latency matters; no recent work means nobody is.
     *
     * Deliberately not filtered by device: what is being asked is whether the
     * *account* is active, and a second computer's job is just as good a sign
     * that the person is at their desk.
     */
    async recentJobAt(userId) {
      const rows = await q(
        `SELECT created_at FROM tool_jobs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [userId],
      );
      return rows[0]?.created_at ? new Date(rows[0].created_at) : null;
    },
    /**
     * When this account last had work, and when somebody last had the app open
     * — the two facts that decide how often an idle worker asks (2026-10-19).
     * One round trip, because it runs on every poll.
     */
    async workerActivity(userId) {
      const rows = await q(
        `SELECT (SELECT created_at FROM tool_jobs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1) AS job_at,
                (SELECT last_seen_at FROM users WHERE id = $1) AS seen_at`,
        [userId],
      );
      const at = (value) => (value ? new Date(value) : null);
      return { jobAt: at(rows[0]?.job_at), seenAt: at(rows[0]?.seen_at) };
    },
    /**
     * Somebody has the app open. Written at most every two minutes however
     * often the page asks, since it is read only against a ten-minute window.
     */
    async markPresent(userId) {
      await q(
        `UPDATE users SET last_seen_at = NOW()
          WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL '2 minutes')`,
        [userId],
      );
    },
    /**
     * @param onlyIfOpen  do not overwrite a job that has already finished.
     *   The server's own timeout path uses this: the worker may have completed
     *   the command and be mid-round-trip with the answer, and stamping "Timed
     *   out." over a real result loses work that actually succeeded — and tells
     *   the model to run it again.
     */
    async completeJob(userId, id, { status, result, onlyIfOpen = false }) {
      await q(
        `UPDATE tool_jobs SET status = $3, result = $4, done_at = NOW()
          WHERE id = $1 AND user_id = $2
            AND ($5::boolean IS NOT TRUE OR status IN ('pending', 'running'))`,
        [id, userId, status, toJson(result ?? null), onlyIfOpen],
      );
    },
    /**
     * Fail everything queued for a machine that has just been unplugged.
     *
     * Without this those rows stay pending for a worker that will never poll
     * again, and the agent waits out the full timeout on every one of them
     * before reporting a failure it could have known about immediately.
     */
    async cancelJobsForDevice(userId, deviceId) {
      await q(
        `UPDATE tool_jobs SET status = 'error', done_at = NOW(),
                              result = '{"error":"That computer was unpaired."}'::jsonb
          WHERE user_id = $1 AND device_id = $2 AND status IN ('pending', 'running')`,
        [userId, deviceId],
      );
    },
    /**
     * Forget finished jobs.
     *
     * Nothing ever deleted these. Every tool call writes a row carrying its
     * arguments and its entire output as JSONB — a `grep` across a repository,
     * a directory listing, sixty kilobytes of build log — and they stayed
     * forever. On a machine used daily that is the fastest-growing table in the
     * database, holding data whose only reader finished with it seconds later.
     *
     * The transcript is the record; this is a queue.
     */
    async pruneFinishedJobs(olderThanHours = 24) {
      await q(
        `DELETE FROM tool_jobs
          WHERE status IN ('done', 'error')
            AND done_at IS NOT NULL
            AND done_at < NOW() - ($1 || ' hours')::interval`,
        [String(olderThanHours)],
      );
    },
    /**
     * Finished workflow runs, past the point anyone looks at them.
     *
     * Each run keeps a summary of what every step said, so a weekly workflow with
     * six steps writes a few kilobytes a week for ever. The comment above `sweep`
     * describes exactly this failure — a table that grows because the tidying was
     * written and never called — so this is wired into it rather than left as a
     * method nobody reaches.
     *
     * Only *finished* runs, and only past the window. A run still going, or one
     * waiting for a person, is the state the feature exists to preserve.
     */
    async pruneWorkflowRuns(keepDays = 60) {
      await q(
        `DELETE FROM workflow_runs
          WHERE status IN ('done', 'failed', 'cancelled')
            AND finished_at IS NOT NULL
            AND finished_at < NOW() - ($1 || ' days')::interval`,
        [String(keepDays)],
      );
    },
    /**
     * Deep-research transcripts, same reasoning.
     *
     * A run stores the whole proposer/critic/arbiter debate and its source
     * ledger. That is there to be audited, which is worth keeping for a while and
     * not for ever; nothing was deleting them at all.
     */
    async pruneResearchRuns(keepDays = 90) {
      // And any run whose conversation is gone (PRV-032): left from before a
      // delete took its research with it, or saved by a run that finished
      // just after its conversation was deleted.
      await q(
        `DELETE FROM research_runs
          WHERE (completed_at IS NOT NULL AND completed_at < NOW() - ($1 || ' days')::interval)
             OR (chat_id IS NOT NULL AND NOT EXISTS (
                   SELECT 1 FROM chats c WHERE c.id = research_runs.chat_id AND c.user_id = research_runs.user_id))`,
        [String(keepDays)],
      );
    },
    /**
     * Usage rows do not need to be kept for ever.
     *
     * One row per model call *per role* — the turn, each sub-agent, compaction,
     * every research persona, every page extraction — so a single twenty-step
     * agentic turn writes twenty-odd. Heavy daily use is on the order of a
     * thousand rows a day per account, and nothing was ever removing them.
     *
     * The size is the smaller half. `checkQuota` runs `usageThisMonth` on
     * **every turn**, which sums a full calendar month of that account's rows
     * before the model is even called — so the cost of starting a turn grew with
     * how much the account had already used it.
     *
     * A generous window: 400 days keeps a full year-on-year comparison, and the
     * monthly quota only ever reads the current month.
     */
    async pruneUsageEvents(keepDays = 400) {
      // One statement, so what leaves the table is counted exactly once: a lifetime
      // total (titles, achievement themes) must outlast the rows it was added from.
      await q(
        `WITH gone AS (
           DELETE FROM usage_events WHERE created_at < NOW() - ($1 || ' days')::interval
           RETURNING user_id, input_tokens, output_tokens, cost_usd
         ), totals AS (
           SELECT user_id, SUM(input_tokens + output_tokens)::bigint AS tokens, SUM(cost_usd) AS cost FROM gone GROUP BY user_id
         )
         INSERT INTO usage_lifetime (user_id, tokens, cost)
         SELECT user_id, tokens, cost FROM totals
         ON CONFLICT (user_id) DO UPDATE SET tokens = usage_lifetime.tokens + EXCLUDED.tokens, cost = usage_lifetime.cost + EXCLUDED.cost`,
        [String(keepDays)],
      );
    },

    // ── themes, ranking, titles (server/themes.js) ──────────────────
    /** Everyone's usage in a period, administrators left out: they are on no board. Nor are guests, who are no account (Task 7). */
    async rankingRows(from, to) {
      const rows = await q(
        `SELECT e.user_id AS id,
                SUM(e.input_tokens + e.output_tokens)::bigint AS tokens,
                COALESCE(SUM(e.cost_usd), 0) AS cost,
                MIN(e.created_at) AS first_at
           FROM usage_events e
           JOIN users u ON u.id = e.user_id
          WHERE e.created_at >= $1 AND e.created_at < $2 AND u.role NOT IN ('admin', 'guest')
          GROUP BY e.user_id`,
        [from.toISOString(), to.toISOString()],
      );
      return rows.map((r) => ({ id: r.id, tokens: Number(r.tokens || 0), cost: Number(r.cost || 0), first_at: r.first_at }));
    },
    /** Everything an account has used, what has been pruned included. */
    async lifetimeUsage(userId) {
      const rows = await q(
        `SELECT COALESCE((SELECT tokens FROM usage_lifetime WHERE user_id = $1), 0)
                 + COALESCE((SELECT SUM(input_tokens + output_tokens) FROM usage_events WHERE user_id = $1), 0) AS tokens,
                COALESCE((SELECT cost FROM usage_lifetime WHERE user_id = $1), 0)
                 + COALESCE((SELECT SUM(cost_usd) FROM usage_events WHERE user_id = $1), 0) AS cost`,
        [userId],
      );
      return { tokens: Number(rows[0]?.tokens || 0), cost: Number(rows[0]?.cost || 0) };
    },
    async listUserThemes(userId) {
      return q('SELECT theme_id, grant_kind, grant_quarter, grant_year, granted_at, by_hand FROM user_themes WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    },
    /** The themes an administrator took back from this account, which usage must not earn again. */
    async listRevokedThemes(userId) {
      return q('SELECT theme_id FROM user_themes WHERE user_id = $1 AND revoked_at IS NOT NULL', [userId]);
    },
    /** Given again, it counts as newly received, and says the latest reason. */
    async grantTheme(userId, themeId, grant) {
      await q(
        `INSERT INTO user_themes (user_id, theme_id, grant_kind, grant_quarter, grant_year, by_hand)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (user_id, theme_id) DO UPDATE
           SET grant_kind = EXCLUDED.grant_kind, grant_quarter = EXCLUDED.grant_quarter, grant_year = EXCLUDED.grant_year, by_hand = EXCLUDED.by_hand, granted_at = NOW(), revoked_at = NULL`,
        [userId, themeId, grant.kind, grant.quarter ?? null, grant.year ?? null, grant.byHand === true],
      );
    },
    /** What an account used between two moments, for an event that asks for it. */
    async usageTokensBetween(userId, from, to) {
      const rows = await q(
        `SELECT COALESCE(SUM(input_tokens + output_tokens), 0)::bigint AS tokens
           FROM usage_events WHERE user_id = $1 AND created_at >= $2 AND created_at < $3`,
        [userId, from.toISOString(), to.toISOString()],
      );
      return Number(rows[0]?.tokens || 0);
    },
    /**
     * Take the next of an event's places, or say there is none.
     *
     * One statement, numbered, so a limit holds however many people arrive in the
     * same moment: two reading the same highest number both ask for the next one,
     * and the primary key gives it to one. The other reads again and asks for the
     * one after. Every failed try means someone else got a place, so trying as many
     * times as there are places means nobody within the limit is turned away by the
     * race. One person's second try finds what they already hold.
     *
     * @returns {Promise<number|null>} their place, or null when none is left
     */
    async claimEventPlace(event, userId, places) {
      for (let attempt = 0; attempt <= places; attempt += 1) {
        const claimed = await q(
          `INSERT INTO event_claims (event, slot, user_id)
           SELECT $1, COALESCE(MAX(slot), 0) + 1, $2 FROM event_claims WHERE event = $1
           HAVING COALESCE(MAX(slot), 0) + 1 <= $3
           ON CONFLICT DO NOTHING
           RETURNING slot`,
          [event, userId, places],
        );
        if (claimed.length) return Number(claimed[0].slot);
        const held = await q('SELECT slot FROM event_claims WHERE event = $1 AND user_id = $2', [event, userId]);
        if (held.length) return Number(held[0].slot);
        const taken = await this.eventPlacesTaken(event);
        if (taken >= places) return null;
      }
      return null;
    },
    /** The place this person holds in an event, or null. */
    async eventPlaceOf(event, userId) {
      const rows = await q('SELECT slot FROM event_claims WHERE event = $1 AND user_id = $2', [event, userId]);
      return rows.length ? Number(rows[0].slot) : null;
    },
    /** Every event place this person holds, for their export. */
    async exportEventPlaces(userId) {
      return q('SELECT event, slot, claimed_at FROM event_claims WHERE user_id = $1 ORDER BY claimed_at', [userId]);
    },
    /** What providers answered this person, for their export: counts, and nothing that was said. */
    async exportOutcomes(userId) {
      return q('SELECT hour, provider, model, status, calls FROM provider_outcomes WHERE user_id = $1 ORDER BY hour', [userId]);
    },
    /**
     * How many of an event's places have gone, by the highest number given. A deleted
     * account's place comes back only if it was the last one given; the limit holds
     * either way, since its theme went with it.
     */
    async eventPlacesTaken(event) {
      const rows = await q('SELECT COALESCE(MAX(slot), 0)::int AS taken FROM event_claims WHERE event = $1', [event]);
      return Number(rows[0]?.taken || 0);
    },
    async revokeTheme(userId, themeId) {
      await q('UPDATE user_themes SET revoked_at = NOW() WHERE user_id = $1 AND theme_id = $2', [userId, themeId]);
    },
    async themeHolderCounts() {
      return q('SELECT theme_id, COUNT(*)::int AS holders FROM user_themes WHERE revoked_at IS NULL GROUP BY theme_id');
    },
    /** How many accounts hold each title, an award counted under its place (`rank-1`…). */
    async titleHolderCounts() {
      return q(
        `SELECT CASE WHEN title_id LIKE 'top:%' OR title_id LIKE 'award:%' THEN 'rank-' || split_part(title_id, ':', 5) ELSE title_id END AS title_id,
                COUNT(DISTINCT user_id)::int AS holders
           FROM user_titles GROUP BY 1`,
      );
    },
    /** Money this account has put into the workspace, in dollars (owner, 2026-11-08). */
    async topUpTotal(userId) {
      const rows = await q('SELECT COALESCE(SUM(amount_usd), 0) AS total FROM top_ups WHERE user_id = $1', [userId]);
      return Number(rows[0]?.total || 0);
    },
    /** How many accounts have put in at least this much. */
    async topUpHolders(atLeast) {
      const rows = await q('SELECT COUNT(*)::int AS n FROM (SELECT user_id FROM top_ups GROUP BY user_id HAVING SUM(amount_usd) >= $1) held', [atLeast]);
      return Number(rows[0]?.n || 0);
    },
    /**
     * Who has not been told about an event by email: every account with a confirmed
     * address that is not suspended, with its preferences (the opt-out and the
     * language). An address nobody confirmed may be anybody's (owner, 2026-11-09).
     */
    async eventMailRecipients(event) {
      return q(
        `SELECT u.id, u.email, s.value AS prefs
           FROM users u
           LEFT JOIN user_settings s ON s.user_id = u.id AND s.key = 'prefs'
          WHERE u.email IS NOT NULL AND u.email <> '' AND u.suspended_at IS NULL AND u.email_verified_at IS NOT NULL
            AND u.role <> 'guest'
            AND NOT EXISTS (SELECT 1 FROM event_mail m WHERE m.event = $1 AND m.user_id = u.id
                              AND (m.ok OR m.sent_at > NOW() - INTERVAL '1 hour'))
          ORDER BY u.created_at`,
        [event],
      );
    },
    /**
     * Claim these people for one send: the ids this caller got, none another sweep holds.
     * A claim left by a send that died is taken back after an hour.
     */
    async claimEventMail(event, userIds) {
      if (!userIds.length) return [];
      const rows = await q(
        `INSERT INTO event_mail (event, user_id, ok) SELECT $1, unnest($2::text[]), FALSE
           ON CONFLICT (event, user_id) DO UPDATE SET sent_at = NOW()
             WHERE event_mail.ok = FALSE AND event_mail.sent_at < NOW() - INTERVAL '1 hour'
         RETURNING user_id`,
        [event, userIds],
      );
      return rows.map((r) => r.user_id);
    },
    /** A send the provider refused: those people are free to be claimed again. */
    async releaseEventMail(event, userIds) {
      if (!userIds.length) return;
      await q('DELETE FROM event_mail WHERE event = $1 AND user_id = ANY($2::text[]) AND ok = FALSE', [event, userIds]);
    },
    async markEventMail(event, userIds) {
      if (!userIds.length) return;
      await q(
        `INSERT INTO event_mail (event, user_id, ok, sent_at) SELECT $1, unnest($2::text[]), TRUE, NOW()
           ON CONFLICT (event, user_id) DO UPDATE SET ok = TRUE, sent_at = NOW()`,
        [event, userIds],
      );
    },
    /** How many event emails went since a moment, against the day's sending limit. */
    async eventMailSentSince(since) {
      const rows = await q('SELECT COUNT(*)::int AS n FROM event_mail WHERE sent_at >= $1', [since]);
      return Number(rows[0]?.n || 0);
    },
    /**
     * How many of each kind of personal detail were hidden from providers in this
     * account's conversations since a moment: counts only, as each reply keeps them
     * (`route.masked`), never a value.
     */
    async maskedCounts(userId, since) {
      const rows = await q(
        `SELECT kind, SUM(n)::int AS n FROM (
           SELECT e.key AS kind, CASE WHEN e.value ~ '^[0-9]+$' THEN e.value::int ELSE 0 END AS n
             FROM messages m
             JOIN chats c ON c.id = m.chat_id
             CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(m.content->'route'->'masked') = 'object' THEN m.content->'route'->'masked' ELSE '{}'::jsonb END) AS e
            WHERE c.user_id = $1 AND m.role = 'assistant' AND m.created_at >= $2) counted
         GROUP BY kind ORDER BY kind`,
        [userId, since],
      );
      return Object.fromEntries(rows.filter((r) => /^[A-Z]{2,12}$/.test(r.kind) && Number(r.n) > 0).map((r) => [r.kind, Number(r.n)]));
    },
    /** One top-up, once: the same id twice is the same payment. */
    async recordTopUp(userId, { id, amountUsd, source, reference = null }) {
      await q('INSERT INTO top_ups (id, user_id, amount_usd, source, reference) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING', [id, userId, amountUsd, source, reference]);
    },
    async listThemeBadges() {
      return q('SELECT theme_id, kind, quarter, year FROM theme_badges');
    },
    async setThemeBadge(themeId, badge, by) {
      await q(
        `INSERT INTO theme_badges (theme_id, kind, quarter, year, updated_by) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (theme_id) DO UPDATE
           SET kind = EXCLUDED.kind, quarter = EXCLUDED.quarter, year = EXCLUDED.year, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [themeId, badge.kind, badge.quarter, badge.year, by],
      );
    },
    async listUserTitles(userId) {
      return q('SELECT title_id, earned_at FROM user_titles WHERE user_id = $1', [userId]);
    },
    async grantTitle(userId, titleId) {
      await q('INSERT INTO user_titles (user_id, title_id) VALUES ($1, $2) ON CONFLICT (user_id, title_id) DO NOTHING', [userId, titleId]);
    },
    async saveBoardRow(scope, period, board, rank, userId, value) {
      await q(
        `INSERT INTO ranking_board (scope, period, board, rank, user_id, value) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (scope, period, board, rank) DO UPDATE SET user_id = EXCLUDED.user_id, value = EXCLUDED.value`,
        [scope, period, board, rank, userId, value],
      );
    },
    async settledBoard(scope, period) {
      return q('SELECT board, rank, user_id, value FROM ranking_board WHERE scope = $1 AND period = $2', [scope, period]);
    },
    async markPeriodSettled(scope, period) {
      await q('INSERT INTO ranking_settled (scope, period) VALUES ($1, $2) ON CONFLICT (scope, period) DO NOTHING', [scope, period]);
    },
    async listSettledPeriods() {
      return q('SELECT scope, period FROM ranking_settled');
    },
    /** The accounts a theme can be given to. Administrators hold them all already; a guest is no account. */
    async listPeopleNames() {
      return q(`SELECT id, username, name FROM users WHERE role NOT IN ('admin', 'guest') ORDER BY COALESCE(username, name, '') LIMIT 5000`);
    },
    async themeHolders(themeId) {
      return q(
        `SELECT u.id, u.username, u.name, t.granted_at
           FROM user_themes t JOIN users u ON u.id = t.user_id
          WHERE t.theme_id = $1 AND t.revoked_at IS NULL
          ORDER BY t.granted_at DESC LIMIT 500`,
        [themeId],
      );
    },
    /** What a board may say about these accounts. Never an email. */
    async boardPeople(ids) {
      if (!ids.length) return [];
      return q(
        `SELECT u.id, u.username, u.name, u.email, s.value AS prefs,
                COALESCE((SELECT SUM(amount_usd) FROM top_ups t WHERE t.user_id = u.id), 0) AS deposited
           FROM users u LEFT JOIN user_settings s ON s.user_id = u.id AND s.key = 'prefs'
          WHERE u.id = ANY($1)`,
        [ids],
      );
    },
    async getJob(userId, id) {
      // `chat_id` too: what a job's result keeps goes when its conversation does.
      const rows = await q('SELECT id, status, result, chat_id FROM tool_jobs WHERE id = $1 AND user_id = $2', [
        id,
        userId,
      ]);
      return rows[0] ?? null;
    },

    // ── worker presence ─────────────────────────────────────────────
    /**
     * A heartbeat may refresh a worker. It may not take one over.
     *
     * This used to set `user_id = EXCLUDED.user_id` on conflict, so whoever
     * beat last owned the row. `app.js` identifies a paired machine by its
     * device row and ignores the id it reports — but it falls back to the
     * client's `workerId` for a legacy worker paired before devices existed, and
     * on that path an account could name somebody else's worker id and take the
     * row. The victim's `activeWorker` then finds nothing, so their local tools
     * stop being offered with no error anywhere.
     *
     * Re-owning was never the intent — it reads as a convenience for a machine
     * that changed hands. A machine that changes hands should be paired again,
     * which is the path that proves who it belongs to.
     */
    async heartbeat(userId, workerId, info) {
      await q(
        `INSERT INTO workers (id, user_id, last_seen, info) VALUES ($1, $2, NOW(), $3)
         ON CONFLICT (id) DO UPDATE SET last_seen = NOW(), info = EXCLUDED.info
         WHERE workers.user_id = $2`,
        [workerId, userId, toJson(info ?? {})],
      );
    },
    /**
     * Still here — the liveness half of a heartbeat, without its report.
     *
     * An idle worker's poll says this instead of a heartbeat every fifteen
     * seconds (2026-10-19). Only a machine that has heartbeated has a row to
     * refresh: what it is, the report, still comes from the heartbeat.
     */
    async touchWorker(userId, workerId) {
      await q('UPDATE workers SET last_seen = NOW() WHERE id = $1 AND user_id = $2', [workerId, userId]);
    },
    async activeWorker(userId, withinMs = 45_000) {
      const rows = await q(
        `SELECT id, info, last_seen FROM workers
          WHERE user_id = $1 AND last_seen > NOW() - ($2 || ' milliseconds')::interval
          ORDER BY last_seen DESC LIMIT 1`,
        [userId, String(withinMs)],
      );
      return rows[0] ?? null;
    },
    /**
     * Every computer of this account's that is currently answering.
     *
     * The name of a paired device comes from `devices`; a worker paired before
     * devices existed has no row there and is listed under its own id, which is
     * what it has always been called.
     */
    async activeWorkers(userId, withinMs = 45_000) {
      return q(
        `SELECT w.id, w.info, w.last_seen, d.name
           FROM workers w
           LEFT JOIN devices d ON d.id = w.id AND d.revoked_at IS NULL
          WHERE w.user_id = $1 AND w.last_seen > NOW() - ($2 || ' milliseconds')::interval
          ORDER BY w.last_seen DESC`,
        [userId, String(withinMs)],
      );
    },

    // ── projects ────────────────────────────────────────────────────

    /**
     * The shelf, with the two counts that make a project card worth reading:
     * how many sources are on it and how many conversations came out of it.
     *
     * Archived projects are a separate shelf, never mixed in — `archived: true`
     * asks for that one instead. Pinned projects float to the top of whichever
     * shelf you are looking at.
     */
    async listProjects(userId, { archived = false } = {}) {
      return q(
        `SELECT p.id, p.name, p.instructions, p.grounded, p.pinned, p.archived_at,
                p.created_at, p.updated_at,
                (SELECT COUNT(*)::int FROM project_files f WHERE f.project_id = p.id) AS file_count,
                (SELECT COUNT(*)::int FROM chats c WHERE c.project_id = p.id) AS chat_count
           FROM projects p
          WHERE p.user_id = $1
            AND p.archived_at IS ${archived ? 'NOT NULL' : 'NULL'}
          ORDER BY p.pinned DESC, p.updated_at DESC
          LIMIT 200`,
        [userId],
      );
    },
    async getProject(userId, id) {
      const rows = await q('SELECT * FROM projects WHERE user_id = $1 AND id = $2', [userId, id]);
      return rows[0] ?? null;
    },
    async createProject(userId, { id, name, instructions = '', grounded = true }) {
      const rows = await q(
        `INSERT INTO projects (id, user_id, name, instructions, grounded)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [id, userId, name, instructions, grounded],
      );
      return rows[0];
    },
    /**
     * Every field is optional; a `null` argument means "leave it". `archived`
     * is a boolean on the way in but a timestamp in the table, so it gets a
     * CASE rather than a COALESCE — un-archiving has to be able to write NULL,
     * which COALESCE would read as "no change".
     */
    async updateProject(userId, id, patch) {
      const rows = await q(
        `UPDATE projects SET
           name         = COALESCE($3, name),
           instructions = COALESCE($4, instructions),
           grounded     = COALESCE($5, grounded),
           pinned       = COALESCE($6, pinned),
           archived_at  = CASE WHEN $7::boolean IS NULL THEN archived_at
                               WHEN $7::boolean THEN COALESCE(archived_at, NOW())
                               ELSE NULL END,
           updated_at   = NOW()
         WHERE user_id = $1 AND id = $2 RETURNING *`,
        [
          userId,
          id,
          patch.name ?? null,
          patch.instructions ?? null,
          patch.grounded ?? null,
          patch.pinned ?? null,
          patch.archived ?? null,
        ],
      );
      return rows[0] ?? null;
    },
    async deleteProject(userId, id) {
      // The sources' originals go with it. `project_files` cascades from the
      // project, but the bytes live in `attachments`, which only points the
      // other way (`attachment_id ... ON DELETE SET NULL`) — so without this
      // every file ever put on a deleted project's shelf stayed in the database
      // with nothing left that could reach it. Conversations are kept, as before:
      // they fall out of the project, not out of existence.
      await q(
        `DELETE FROM attachments
          WHERE user_id = $1
            AND id IN (SELECT attachment_id FROM project_files
                        WHERE user_id = $1 AND project_id = $2 AND attachment_id IS NOT NULL)`,
        [userId, id],
      );
      await q('DELETE FROM projects WHERE user_id = $1 AND id = $2', [userId, id]);
    },

    /** Metadata only. The text is the big column and is rarely what a list wants. */
    async listProjectFiles(userId, projectId) {
      // A preview kept in storage (schema 54) comes as `thumbUrl`, never inline: see shelfRow.
      const rows = await q(
        `SELECT id, name, mime, kind, bytes, pages, chars, attachment_id,
                CASE WHEN thumb_key IS NULL THEN thumb END AS thumb, thumb_key, created_at
           FROM project_files WHERE user_id = $1 AND project_id = $2
          ORDER BY created_at`,
        [userId, projectId],
      );
      return rows.map(shelfRow(projectId));
    },
    // One source's preview picture, `{ type, bytes }`, wherever it is kept: the route behind a shelf
    // row's `thumbUrl` (Task 5). Null when this account has no such source on that project, or it
    // has no preview.
    async getProjectFileThumb(userId, projectId, fileId) {
      const rows = await q('SELECT thumb, thumb_key FROM project_files WHERE user_id = $1 AND project_id = $2 AND id = $3', [
        userId,
        String(projectId),
        String(fileId),
      ]);
      return pictureOf(rows[0]);
    },
    /** With the text, for the turn that is about to be grounded in it. */
    /**
     * Every source's full text, bounded.
     *
     * Called on every turn of a project conversation, and each file's `text` is
     * capped at 400,000 characters — but nothing caps the number of *files*, and
     * `selectSources` ranks and trims only after the whole shelf is in memory.
     * Twenty sources is 8MB read and re-ranked per turn, and it grows with the
     * project rather than with the question.
     *
     * A hundred is far beyond any shelf that could be usefully ranked against
     * one question, and oldest-first so the bound is stable: the same hundred
     * files answer every turn, rather than the set shifting as files are added
     * and an answer quietly changing because a source fell off the end.
     */
    async readProjectFiles(userId, projectId, limit = 100) {
      return q(
        `SELECT id, name, mime, kind, pages, chars, text, attachment_id
           FROM project_files WHERE user_id = $1 AND project_id = $2
          ORDER BY created_at
          LIMIT $3`,
        [userId, projectId, Math.max(1, Math.min(Number(limit) || 100, 500))],
      );
    },
    // Whether a source on one of this account's shelves holds this file as its original (Task 4
    // review M-4): one upload backs at most one source, because deleting a source deletes its original.
    async isShelved(userId, attachmentId) {
      const rows = await q('SELECT 1 FROM project_files WHERE user_id = $1 AND attachment_id = $2 LIMIT 1', [userId, String(attachmentId)]);
      return rows.length > 0;
    },
    async addProjectFile(userId, projectId, file) {
      // The preview first, where previews are kept, and taken back if the row does not go in.
      const preview = await placeThumb(file.id, file.thumb ?? null);
      let rows;
      try {
        rows = await q(
          `INSERT INTO project_files (id, project_id, user_id, name, mime, kind, bytes, pages, text, chars, attachment_id, thumb, thumb_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        RETURNING id, name, mime, kind, bytes, pages, chars, attachment_id, thumb, thumb_key, created_at`,
          [
            file.id,
            projectId,
            userId,
            file.name,
            file.mime,
            file.kind ?? null,
            file.bytes,
            file.pages ?? null,
            file.text,
            file.text.length,
            file.attachmentId ?? null,
            preview.thumb,
            preview.thumbKey,
          ],
        );
      } catch (err) {
        await queueTrash([preview.thumbKey]);
        throw err;
      }
      // `AND user_id` because this one had no ownership test at all — not in the
      // statement and not above it. The INSERT before it carries user_id, so a
      // caller reaching addProjectFile with someone else's projectId would file
      // the row under its own account and then touch a project it does not own.
      await q('UPDATE projects SET updated_at = NOW() WHERE id = $1 AND user_id = $2', [projectId, userId]);
      return shelfRow(projectId)(rows[0]);
    },
    /**
     * Remove a source, and the original it kept.
     *
     * The attachment goes too. It was stored for this source and nothing else
     * points at it, so leaving it behind is a file nobody can reach, counting
     * against the account's storage forever — which on a free tier is the kind
     * of leak that is invisible until the database is full.
     */
    async deleteProjectFile(userId, id) {
      const rows = await q(
        'DELETE FROM project_files WHERE user_id = $1 AND id = $2 RETURNING attachment_id',
        [userId, id],
      );
      const attachmentId = rows[0]?.attachment_id;
      if (attachmentId) await q('DELETE FROM attachments WHERE user_id = $1 AND id = $2', [userId, attachmentId]);
    },

    /**
     * Everything the assistant made inside one project, newest first.
     *
     * A project's shelf held the documents put *in* — the sources — and nothing
     * at all of what came *out*. So the report written last Tuesday lived only
     * in the transcript of the conversation that produced it, and finding it
     * again meant remembering which conversation that was. The artifacts page
     * lists the account's, which is the wrong grain: somebody looking for the
     * output of this project does not want the other five projects' as well.
     *
     * Reached through the conversation, because that is where the link already
     * is: an attachment knows its chat, and a chat knows its project.
     */
    async listProjectOutputs(userId, projectId, limit = 60) {
      return q(
        `SELECT a.id, a.name, a.mime, a.kind, a.bytes, a.chat_id, a.created_at,
                c.title AS chat_title
           FROM attachments a
           JOIN chats c ON c.id = a.chat_id
          WHERE a.user_id = $1 AND a.origin = 'generated' AND a.pending_until IS NULL AND c.project_id = $2
       ORDER BY a.created_at DESC
          LIMIT $3`,
        [userId, projectId, Math.min(Math.max(Number(limit) || 60, 1), 200)],
      );
    },

    /** The conversations belonging to one project, newest first. */
    async listProjectChats(userId, projectId) {
      return q(
        `SELECT c.id, c.title, c.model, c.pinned, c.created_at, c.updated_at,
                (SELECT COUNT(*)::int FROM messages m WHERE m.chat_id = c.id) AS message_count
           FROM chats c
          WHERE c.user_id = $1 AND c.project_id = $2
            AND EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id)
          ORDER BY c.updated_at DESC
          LIMIT 200`,
        [userId, projectId],
      );
    },

    // ── skills ──────────────────────────────────────────────────────
    async listSkills(userId, onlyEnabled = false) {
      return q(
        `SELECT * FROM skills WHERE user_id = $1 ${onlyEnabled ? 'AND enabled' : ''}
          ORDER BY lower(name)`,
        [userId],
      );
    },
    async getSkill(userId, id) {
      const rows = await q('SELECT * FROM skills WHERE user_id = $1 AND id = $2', [userId, id]);
      return rows[0] ?? null;
    },
    async getSkillByName(userId, name) {
      const rows = await q('SELECT * FROM skills WHERE user_id = $1 AND lower(name) = lower($2)', [userId, name]);
      return rows[0] ?? null;
    },
    /**
     * Upsert by name, so teaching the same thing twice refines it rather than
     * duplicating it. `files` (34) is replaced only when given: the assistant's
     * `skill_write` refines the words and leaves the files a person added.
     *
     * `sharing` (41): 'on' puts it on Discover (keeping the moment it first went
     * there), 'off' takes it off, 'keep' leaves it — unless `scanOk` is false, when
     * a skill that turned out shared is taken off rather than shared unscanned. The
     * caller has refused an edit the scan flags on a skill it knew was shared; this
     * covers one shared by another tab in between. `scan` is kept with the skill.
     *
     * `by` (51): an assistant's change keeps the words it replaced in `previous` — one
     * version, the one just before — for the person to restore; the person's own
     * save keeps none (PRV-006), so what they wrote over is gone, as they meant.
     */
    async saveSkill(userId, { id, name, description, instructions, files, sharing = 'keep', scan = null, by = 'person' }) {
      const rows = await q(
        `INSERT INTO skills (id, user_id, name, description, instructions, files, shared_at, scan)
         VALUES ($1, $2, $3, $4, $5, COALESCE($6::jsonb, '[]'::jsonb), CASE WHEN $7::text = 'on' THEN NOW() END, $8::jsonb)
         ON CONFLICT (user_id, lower(name)) DO UPDATE SET
           description = EXCLUDED.description,
           instructions = EXCLUDED.instructions,
           files = COALESCE($6::jsonb, skills.files),
           shared_at = CASE $7::text
             WHEN 'on' THEN COALESCE(skills.shared_at, NOW())
             WHEN 'off' THEN NULL
             ELSE CASE WHEN $9::boolean THEN skills.shared_at END
           END,
           scan = COALESCE($8::jsonb, skills.scan),
           previous = CASE
             WHEN $10::text <> 'assistant' THEN NULL
             WHEN skills.instructions IS DISTINCT FROM EXCLUDED.instructions OR skills.description IS DISTINCT FROM EXCLUDED.description
               THEN jsonb_build_object('description', skills.description, 'instructions', skills.instructions, 'updatedAt', skills.updated_at)
             ELSE skills.previous
           END,
           updated_at = NOW()
      RETURNING *`,
        [id, userId, name, description, instructions, Array.isArray(files) ? toJson(files) : null, sharing, scan ? toJson(scan) : null, scan ? scan.ok !== false : true, by === 'assistant' ? 'assistant' : 'person'],
      );
      return rows[0];
    },

    // ── shared skills (41) ──────────────────────────────────────────
    //
    // A skill's author shares it; anyone may then read it and add it, by
    // reference. Every write is still the author's own (user_id = $1) or the
    // adder's own row in skill_adds; another account reads a shared skill only
    // here, and only while it is shared, not hidden and its author not suspended.

    /**
     * On Discover or off it, the author's choice. Sharing is a compare-and-set
     * on the words that were scanned: an edit landing between the scan and this
     * finds nothing to update, and the caller says so rather than sharing
     * something unscanned.
     */
    async setSkillShared(userId, id, { shared, scan = null, scanned = null }) {
      if (!shared) {
        const rows = await q('UPDATE skills SET shared_at = NULL WHERE user_id = $1 AND id = $2 RETURNING *', [userId, id]);
        return rows[0] ?? null;
      }
      const rows = await q(
        `UPDATE skills SET shared_at = COALESCE(shared_at, NOW()), scan = $3::jsonb
          WHERE user_id = $1 AND id = $2
            AND description = $4 AND instructions = $5 AND files = $6::jsonb
        RETURNING *`,
        [userId, id, toJson(scan), scanned?.description ?? '', scanned?.instructions ?? '', toJson(Array.isArray(scanned?.files) ? scanned.files : [])],
      );
      return rows[0] ?? null;
    },
    /** What the scan said when sharing was refused — kept with the skill, which stays as it was. */
    async noteSkillScan(userId, id, scan) {
      await q('UPDATE skills SET scan = $3::jsonb WHERE user_id = $1 AND id = $2', [userId, id, toJson(scan)]);
    },
    /**
     * Discover: every shared skill, newest made first. Names and descriptions,
     * never the instructions — those are read through `getSharedSkill`. A
     * moderator (`includeHidden`) also sees what was taken off, to put it back.
     */
    async listSharedSkills(viewerId, { includeHidden = false } = {}) {
      return q(
        `SELECT s.id, s.user_id, s.name, s.description, s.created_at, s.updated_at, s.hidden_at,
                u.suspended_at IS NOT NULL AS author_suspended,
                s.user_id = $1 AS mine, (a.user_id IS NOT NULL) AS added
           FROM skills s
           JOIN users u ON u.id = s.user_id
           LEFT JOIN skill_adds a ON a.skill_id = s.id AND a.user_id = $1
          WHERE s.shared_at IS NOT NULL
            AND ($2::boolean OR (s.hidden_at IS NULL AND u.suspended_at IS NULL))
          ORDER BY s.created_at DESC, s.id
          LIMIT 300`,
        [viewerId, includeHidden],
      );
    },
    /** One shared skill, whole, for whoever reads or uses it — or null when it is not shared now. */
    async getSharedSkill(viewerId, id, { includeHidden = false } = {}) {
      const rows = await q(
        `SELECT s.id, s.user_id, s.name, s.description, s.instructions, s.files, s.created_at, s.updated_at, s.hidden_at,
                u.suspended_at IS NOT NULL AS author_suspended,
                s.user_id = $1 AS mine,
                EXISTS (SELECT 1 FROM skill_adds a WHERE a.skill_id = s.id AND a.user_id = $1) AS added
           FROM skills s
           JOIN users u ON u.id = s.user_id
          WHERE s.id = $2 AND s.shared_at IS NOT NULL
            AND ($3::boolean OR (s.hidden_at IS NULL AND u.suspended_at IS NULL))`,
        [viewerId, id, includeHidden],
      );
      return rows[0] ?? null;
    },
    async countAddedSkills(userId) {
      const rows = await q('SELECT COUNT(*)::int AS n FROM skill_adds WHERE user_id = $1', [userId]);
      return rows[0]?.n ?? 0;
    },
    /** Add somebody else's shared skill — a reference to it, with the name it had. Null when it cannot be added. */
    async addSharedSkill(userId, id) {
      const rows = await q(
        `INSERT INTO skill_adds (user_id, skill_id, name)
         SELECT $1, s.id, s.name
           FROM skills s
           JOIN users u ON u.id = s.user_id
          WHERE s.id = $2 AND s.user_id <> $1 AND s.shared_at IS NOT NULL
            AND s.hidden_at IS NULL AND u.suspended_at IS NULL
         ON CONFLICT (user_id, skill_id) DO UPDATE SET name = EXCLUDED.name
         RETURNING *`,
        [userId, id],
      );
      return rows[0] ?? null;
    },
    async removeAddedSkill(userId, id) {
      const rows = await q('DELETE FROM skill_adds WHERE user_id = $1 AND skill_id = $2 RETURNING skill_id', [userId, id]);
      return rows.length > 0;
    },
    /**
     * What this account added, each with whether it can still be used: 'ok', or
     * why not — 'unshared', 'hidden' (an administrator, or its author suspended),
     * 'deleted'. Only an 'ok' one carries the author's current words; the rest
     * keep the name they had when added, so the person can be told what went.
     */
    async listAddedSkills(userId) {
      return q(
        `SELECT a.skill_id, a.name AS added_name, a.added_at, v.status,
                CASE WHEN v.status = 'ok' THEN s.name END AS name,
                CASE WHEN v.status = 'ok' THEN s.description END AS description,
                CASE WHEN v.status = 'ok' THEN s.updated_at END AS updated_at,
                CASE WHEN v.status = 'ok' THEN s.user_id END AS author_id
           FROM skill_adds a
           LEFT JOIN skills s ON s.id = a.skill_id
           LEFT JOIN users u ON u.id = s.user_id
           CROSS JOIN LATERAL (
             SELECT CASE
               WHEN s.id IS NULL THEN 'deleted'
               WHEN s.shared_at IS NULL THEN 'unshared'
               WHEN s.hidden_at IS NOT NULL OR u.suspended_at IS NOT NULL THEN 'hidden'
               ELSE 'ok'
             END AS status
           ) v
          WHERE a.user_id = $1
          ORDER BY a.added_at, a.skill_id`,
        [userId],
      );
    },
    /**
     * An administrator takes a shared skill off Discover, or puts it back. The one
     * call here not scoped to an account: the route allows administrators only.
     */
    async hideSharedSkill(id, hidden) {
      const rows = await q(
        `UPDATE skills SET hidden_at = CASE WHEN $2::boolean THEN COALESCE(hidden_at, NOW()) END
          WHERE id = $1 AND shared_at IS NOT NULL
        RETURNING id, user_id, name, hidden_at`,
        [id, hidden],
      );
      return rows[0] ?? null;
    },
    async setSkillEnabled(userId, id, enabled) {
      const rows = await q(
        'UPDATE skills SET enabled = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2 RETURNING *',
        [userId, id, enabled],
      );
      return rows[0] ?? null;
    },
    async noteSkillUsed(userId, name) {
      await q(
        'UPDATE skills SET used_count = used_count + 1 WHERE user_id = $1 AND lower(name) = lower($2)',
        [userId, name],
      );
    },
    async deleteSkill(userId, id) {
      await q('DELETE FROM skills WHERE user_id = $1 AND id = $2', [userId, id]);
    },

    // ── indexed documents ───────────────────────────────────────────
    //
    // Every one of these filters on user_id. Documents are the most personal
    // thing in the database — somebody's contracts, their notes, their medical
    // letters — so this is the boundary that matters most, not the least.

    /** What is already indexed under a source, so a re-index can skip it. */
    async docStamps(userId, source) {
      return q(
        'SELECT path, MAX(mtime) AS mtime, MAX(model) AS model FROM doc_chunks WHERE user_id = $1 AND source = $2 GROUP BY path',
        [userId, source],
      );
    },

    /**
     * Replace one file's chunks wholesale.
     *
     * Delete-then-insert rather than upsert by ordinal: an edited file usually
     * has a *different number* of chunks, and upserting would leave the tail of
     * the previous version behind as text that is no longer in any document.
     */
    /**
     * Swap one file's chunks for its new ones, all or nothing.
     *
     * This was a `DELETE` followed by one `INSERT` per chunk in a loop — up to
     * 129 sequential statements per file, and, far worse, **no transaction**.
     * A failure anywhere after the delete left the file's previous index
     * destroyed and the replacement half written: the user's document silently
     * stopped being searchable, with nothing surfaced to say so. `search_docs`
     * exists precisely to stop the assistant claiming it does not know
     * something that is on their disk, so a half-built index is the one failure
     * this table must not have.
     *
     * The rewrite does both halves at once. `unnest` turns the whole batch into
     * a single INSERT, and where the driver has `transaction` the delete and
     * the insert commit together or not at all.
     */
    /**
     * Every file in one batch, in two statements rather than two per file.
     *
     * `replaceDocChunks` is properly bulk for one path — one `unnest` insert for
     * however many chunks it has. The caller then ran it in a loop, once per
     * file, on a driver whose defining property is one round trip per statement:
     * indexing a source tree of forty files paid forty sequential round trips
     * with all the data already in hand.
     *
     * The DELETE takes the whole set of paths at once and the INSERT takes every
     * row, so the cost stops scaling with the number of files. Where the driver
     * has `transaction` the pair commits together, which also makes the batch
     * atomic across files rather than merely within each one — a partial index
     * refresh is a worse thing to leave behind than a failed one.
     */
    async replaceDocChunksMany(userId, groups) {
      const entries = [...groups].filter(([, rows]) => Array.isArray(rows));
      if (!entries.length) return;

      const paths = entries.map(([p]) => p);
      const rows = entries.flatMap(([p, list]) => list.map((r) => ({ ...r, path: p })));

      const del = ['DELETE FROM doc_chunks WHERE user_id = $1 AND path = ANY($2::text[])', [userId, paths]];
      if (!rows.length) {
        await q(...del);
        return;
      }

      const ins = [
        `INSERT INTO doc_chunks (id, user_id, source, path, ordinal, heading, text, embedding, dims, model, mtime)
         SELECT * FROM unnest(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::int[], $6::text[],
           $7::text[], $8::text[], $9::int[], $10::text[], $11::bigint[]
         )`,
        [
          rows.map((r) => r.id),
          rows.map(() => userId),
          rows.map((r) => r.source),
          rows.map((r) => r.path),
          rows.map((r) => r.ordinal),
          rows.map((r) => r.heading ?? null),
          rows.map((r) => r.text),
          rows.map((r) => r.embedding),
          rows.map((r) => r.dims),
          rows.map((r) => r.model),
          rows.map((r) => r.mtime ?? null),
        ],
      ];

      if (typeof sql.transaction === 'function') {
        await ready();
        await sql.transaction([sql.query(del[0], del[1]), sql.query(ins[0], ins[1])]);
        return;
      }
      // PGlite: no batch API, so two statements rather than one transaction —
      // the same limitation `replaceDocChunks` documents, and the same one
      // PERF-011 records as a local-development hazard.
      await q(...del);
      await q(...ins);
    },

    async replaceDocChunks(userId, path, rows) {
      const del = ['DELETE FROM doc_chunks WHERE user_id = $1 AND path = $2', [userId, path]];

      if (!rows.length) {
        await q(...del);
        return;
      }

      const columns = [
        rows.map((r) => r.id),
        rows.map(() => userId),
        rows.map((r) => r.source),
        rows.map(() => path),
        rows.map((r) => r.ordinal),
        rows.map((r) => r.heading ?? null),
        rows.map((r) => r.text),
        rows.map((r) => r.embedding),
        rows.map((r) => r.dims),
        rows.map((r) => r.model),
        rows.map((r) => r.mtime ?? null),
      ];
      const ins = [
        `INSERT INTO doc_chunks (id, user_id, source, path, ordinal, heading, text, embedding, dims, model, mtime)
         SELECT * FROM unnest(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::int[], $6::text[],
           $7::text[], $8::text[], $9::int[], $10::text[], $11::bigint[]
         )`,
        columns,
      ];

      if (typeof sql.transaction === 'function') {
        await ready();
        await sql.transaction([sql.query(del[0], del[1]), sql.query(ins[0], ins[1])]);
        return;
      }
      // The driver-object path (the isolation tests, PGlite) has no batch API.
      // Still one statement per side rather than one per chunk.
      await q(...del);
      await q(...ins);
    },

    /**
     * Just enough to rank by: id, vector, and where it came from.
     *
     * The text is deliberately left behind — it is by far the largest column, and
     * pulling every chunk's prose across the wire to score it and throw all but
     * eight away is the difference between a search that feels instant and one
     * that does not.
     */
    /**
     * One page of an account's vectors, walked by id.
     *
     * This used to be `SELECT … WHERE user_id AND model` with no bound at all,
     * and the caller held every row it returned. The arithmetic is unforgiving:
     * a 1536-dimension vector is 6,144 bytes, which is 8,192 characters of
     * base64, so ten thousand chunks is ~82MB pulled over the wire and held in
     * memory *per search*, and fifty thousand is over 400MB — past what a
     * 1024MB serverless function survives, and the file's own comment named
     * fifty thousand as the working ceiling.
     *
     * Paging by id lets the caller keep a bounded top-K and throw the rest away
     * as it goes, so peak memory is the size of K rather than the size of the
     * corpus. It is still a full scan — that is what an exact nearest-neighbour
     * search is — but a full scan that streams is a different proposition from
     * one that accumulates.
     */
    /**
     * @param source  narrow the scan to folders whose name contains this.
     *   Applied here rather than to the results, because filtering afterwards
     *   filters a shortlist that was already chosen from the whole corpus — see
     *   the note in `rag.js`.
     */
    async docVectorPage(userId, model, { after = null, limit = 2000, source = null } = {}) {
      return q(
        `SELECT id, path, source, embedding FROM doc_chunks
          WHERE user_id = $1 AND model = $2 AND ($3::text IS NULL OR id > $3)
            AND ($5::text IS NULL OR source ILIKE '%' || $5 || '%')
          ORDER BY id
          LIMIT $4`,
        [userId, model, after, Math.max(1, Math.min(Number(limit) || 2000, 10_000)), source],
      );
    },

    /**
     * Nearest neighbours computed by the database, where the database can.
     *
     * Only meaningful with pgvector installed and the companion column
     * populated; `vectorSearchReady()` is what decides whether this is called at
     * all. Returns null rather than throwing when the extension is absent, so
     * the caller falls back to the streaming scan above instead of failing.
     */
    async docVectorNearest(userId, model, queryVector, limit = 40) {
      try {
        const literal = `[${Array.from(queryVector).join(',')}]`;
        return await q(
          `SELECT id, path, 1 - (embedding_vec <=> $3::vector) AS score
             FROM doc_chunks
            WHERE user_id = $1 AND model = $2 AND embedding_vec IS NOT NULL
            ORDER BY embedding_vec <=> $3::vector
            LIMIT $4`,
          [userId, model, literal, Math.max(1, Math.min(Number(limit) || 40, 500))],
        );
      } catch {
        // No extension, no column, or a dimension mismatch. All three mean the
        // same thing to the caller: do it the other way.
        return null;
      }
    },

    /**
     * Whether this database can answer a nearest-neighbour query itself.
     *
     * Probed rather than assumed, and cached for the life of the process: Neon
     * ships pgvector and the in-process Postgres a laptop runs does not, and the
     * same code has to be correct on both.
     */
    /**
     * The extension **and** the column it would query.
     *
     * This asked only whether pgvector was installed. `docVectorNearest`
     * queries `doc_chunks.embedding_vec`, and that column exists nowhere in this
     * repository — not in schema.sql, not in any migration, and nothing writes
     * it. So on a database where somebody had run `CREATE EXTENSION vector` by
     * hand, the probe answered yes and every search then paid one
     * guaranteed-to-fail round trip before falling back, with the failure
     * swallowed so it showed up only as latency nobody could explain.
     *
     * Asking for the column as well makes the probe mean what its name says.
     * The streaming fallback is correct and bounded, so answering `false` here
     * costs nothing but the round trip it saves.
     */
    async vectorSearchReady() {
      if (vectorReady !== null) return vectorReady;
      try {
        const ext = await q("SELECT 1 AS ok FROM pg_extension WHERE extname = 'vector'");
        if (!ext.length) {
          vectorReady = false;
          return vectorReady;
        }
        const column = await q(
          `SELECT 1 AS ok FROM information_schema.columns
            WHERE table_name = 'doc_chunks' AND column_name = 'embedding_vec'`,
        );
        vectorReady = column.length > 0;
      } catch {
        vectorReady = false;
      }
      return vectorReady;
    },

    async docChunks(userId, ids) {
      if (!ids.length) return [];
      const params = ids.map((_, i) => `$${i + 2}`).join(', ');
      return q(`SELECT * FROM doc_chunks WHERE user_id = $1 AND id IN (${params})`, [userId, ...ids]);
    },

    async docSources(userId) {
      return q(
        `SELECT source, COUNT(*)::int AS chunks, COUNT(DISTINCT path)::int AS files,
                MAX(model) AS model, MAX(created_at) AS indexed_at
           FROM doc_chunks WHERE user_id = $1 GROUP BY source ORDER BY MAX(created_at) DESC`,
        [userId],
      );
    },

    async deleteDocs(userId, source) {
      const rows = await q(
        'DELETE FROM doc_chunks WHERE user_id = $1 AND ($2::text IS NULL OR source = $2) RETURNING id',
        [userId, source ?? null],
      );
      return rows.length;
    },

    /**
     * One source's files other than `keep`, deleted — the indexer's tidy after a walk
     * that saw the whole folder (rag.js `pruneSource`). An empty `keep` is a folder
     * with nothing left in it.
     *
     * @param {string} userId @param {string} source @param {string[]} keep
     * @returns {Promise<{ files: number, chunks: number }>}
     */
    async pruneDocs(userId, source, keep) {
      const rows = await q(
        'DELETE FROM doc_chunks WHERE user_id = $1 AND source = $2 AND NOT (path = ANY($3::text[])) RETURNING path',
        [userId, String(source), Array.isArray(keep) ? keep.map(String) : []],
      );
      return { files: new Set(rows.map((r) => r.path)).size, chunks: rows.length };
    },

    /**
     * Every indexed file, by source — the account export's list of what is indexed
     * (Decree 13: what is held, shown). Paths and counts only: the vectors are numbers
     * nobody can read, and the text is the person's own files, still on their disk.
     */
    async docInventory(userId) {
      return q(
        `SELECT source, path, COUNT(*)::int AS chunks, MAX(model) AS model, MAX(created_at) AS indexed_at
           FROM doc_chunks WHERE user_id = $1 GROUP BY source, path ORDER BY source, path`,
        [userId],
      );
    },

    // ── scheduled tasks ─────────────────────────────────────────────
    /**
     * The account's scheduled tasks: its own (Automations), or with `botId` one bot's
     * (the Bot page), or with `every` all of them (the data export). A bot's tasks are
     * never in the account's list (owner, 2026-11-10).
     *
     * A group's tasks (`groupId`, schema 46) are its own too, shown in the group's details only.
     *
     * @param {string} userId @param {{ botId?: string | null, groupId?: string | null, every?: boolean }} [scope]
     */
    async listTasks(userId, { botId = null, groupId = null, every = false } = {}) {
      if (every) return q('SELECT * FROM scheduled_tasks WHERE user_id = $1 ORDER BY next_run_at', [userId]);
      if (botId) return q('SELECT * FROM scheduled_tasks WHERE user_id = $1 AND bot_id = $2 ORDER BY next_run_at', [userId, String(botId)]);
      if (groupId) return q('SELECT * FROM scheduled_tasks WHERE user_id = $1 AND bot_group_id = $2 ORDER BY next_run_at', [userId, String(groupId)]);
      return q('SELECT * FROM scheduled_tasks WHERE user_id = $1 AND bot_id IS NULL AND bot_group_id IS NULL ORDER BY next_run_at', [userId]);
    },
    async createTask(userId, task) {
      const rows = await q(
        `INSERT INTO scheduled_tasks (id, user_id, title, prompt, model, cron, next_run_at, tz, project_id, policy, bot_id, bot_group_id, missed, enabled, trigger)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
          WHERE ($11::text IS NULL OR EXISTS (SELECT 1 FROM bots WHERE user_id = $2 AND id = $11))
            AND ($12::text IS NULL OR EXISTS (SELECT 1 FROM bot_groups WHERE user_id = $2 AND id = $12))
         RETURNING *`,
        [
          task.id,
          userId,
          task.title,
          task.prompt,
          task.model ?? null,
          task.cron ?? null,
          // Null for a manual task: the due query compares against it, and
          // NULL matches neither side, so it is simply never due.
          task.nextRunAt ?? null,
          task.tz ?? null,
          task.projectId ?? null,
          task.policy ?? null,
          task.botId || null,
          task.botGroupId || null,
          task.missed === 'skip' ? 'skip' : 'once',
          task.enabled !== false,
          // What starts it: its schedule, or a signed request (spec C.1).
          task.trigger === 'hook' ? 'hook' : 'schedule',
        ],
      );
      return rows[0];
    },

    /** One task, by id, for the page that shows it on its own. */
    async getTask(userId, id) {
      const rows = await q('SELECT * FROM scheduled_tasks WHERE user_id = $1 AND id = $2', [userId, id]);
      return rows[0] ?? null;
    },

    /** The tasks filed under one project, for its own Scheduled list. */
    async listProjectTasks(userId, projectId) {
      return q(
        `SELECT * FROM scheduled_tasks
          WHERE user_id = $1 AND project_id = $2
          ORDER BY created_at DESC`,
        [userId, projectId],
      );
    },
    async setTaskEnabled(userId, id, enabled) {
      const rows = await q(
        'UPDATE scheduled_tasks SET enabled = $3 WHERE user_id = $1 AND id = $2 RETURNING *',
        [userId, id, enabled],
      );
      return rows[0] ?? null;
    },
    /**
     * Change what a task says or when it runs.
     *
     * The allow-list is the boundary: the patch is built from a request body,
     * and `user_id` or `last_chat` must never be reachable from it. Only the
     * fields present are written, so a rename leaves the schedule alone.
     */
    async updateTask(userId, id, patch) {
      const columns = {
        title: 'title',
        prompt: 'prompt',
        cron: 'cron',
        nextRunAt: 'next_run_at',
        tz: 'tz',
        policy: 'policy',
        endsOn: 'ends_on',
        missed: 'missed',
      };
      const sets = [];
      const values = [userId, id];
      for (const [key, column] of Object.entries(columns)) {
        if (!(key in patch)) continue;
        values.push(patch[key] ?? null);
        sets.push(`${column} = $${values.length}`);
      }
      if (!sets.length) return this.getTask(userId, id);
      const rows = await q(
        `UPDATE scheduled_tasks SET ${sets.join(', ')} WHERE user_id = $1 AND id = $2 RETURNING *`,
        values,
      );
      return rows[0] ?? null;
    },
    async deleteTask(userId, id) {
      await q('DELETE FROM scheduled_tasks WHERE user_id = $1 AND id = $2', [userId, id]);
    },
    /**
     * Claim one due task atomically.
     *
     * The update *is* the claim: pushing `next_run_at` forward in the same
     * statement that selects it means two schedulers — or two serverless
     * invocations — cannot both pick up the same task and run it twice.
     */
    /**
     * Claim one due task, and record that it has *started*.
     *
     * The hour pushed onto `next_run_at` was the only thing standing between a
     * killed invocation and an infinite loop: nothing wrote an outcome until the
     * whole agent turn had finished, so a run cut off at the function ceiling
     * left no trace at all and the task came due again an hour later with the
     * same prompt. "Every Friday, email the summary" became an email every hour,
     * for ever, with `last_status` never showing anything wrong.
     *
     * `run_state = 'running'` plus a lease is the marker that was missing. A
     * task found still running with an expired lease is not re-run — see
     * `reapStalledTasks` — because nobody can say whether the email went out,
     * and repeating an unattended side effect is worse than stopping to ask.
     * `workflow_runs` has always worked this way; tasks simply never did.
     */
    async claimDueTask(now = new Date().toISOString(), userId = null, leaseMs = 600_000) {
      const rows = await q(
        `UPDATE scheduled_tasks
            SET next_run_at = next_run_at + INTERVAL '1 hour',
                last_run_at = NOW(),
                run_state   = 'running',
                started_at  = NOW(),
                lease_until = NOW() + ($3 || ' milliseconds')::interval
          WHERE id = (SELECT id FROM scheduled_tasks
                       WHERE enabled AND next_run_at <= $1
                         AND ($2::text IS NULL OR user_id = $2)
                         -- A paused bot's tasks wait (schema 46); resuming moves them on.
                         AND (bot_id IS NULL OR NOT EXISTS (SELECT 1 FROM bots b WHERE b.id = scheduled_tasks.bot_id AND b.paused_at IS NOT NULL))
                         AND (run_state IS DISTINCT FROM 'running'
                              OR lease_until IS NULL
                              OR lease_until <= NOW())
                       ORDER BY next_run_at LIMIT 1
                       FOR UPDATE SKIP LOCKED)
      -- When it was due, before the hour above: how late a run is decides a missed one (schema 46).
      RETURNING *, next_run_at - INTERVAL '1 hour' AS due_at`,
        [now, userId, String(leaseMs)],
      );
      return rows[0] ?? null;
    },
    /**
     * Tasks whose invocation died holding the lease.
     *
     * Marked for a person rather than retried, and disabled so the hourly
     * re-claim stops: the whole point is that an unattended side effect which
     * may or may not have happened is not something to repeat on a guess.
     *
     * @returns the tasks that were stopped, so the caller can say so.
     */
    /**
     * @param userId scope it to one account, or omit for every account.
     *
     * The scoped form exists because this used to run only inside `sweep()`,
     * and on a deployment `sweep()` runs only from the cron — which on Vercel's
     * free tier is once a day. A task killed mid-run at nine in the morning sat
     * marked `running` until the next afternoon, holding its lease, so it was
     * neither retried nor reported. Opening the app already nudges that
     * account's queue along; this lets the reap ride with it, and stays scoped
     * because that route is explicit that a user request must never sweep
     * everybody's queue.
     */
    async reapStalledTasks(userId = null) {
      const rows = await q(
        `UPDATE scheduled_tasks
            SET run_state = 'needs_attention',
                enabled = FALSE,
                last_status = 'stopped mid-run — it may or may not have finished, so it was not repeated'
          WHERE run_state = 'running' AND lease_until IS NOT NULL AND lease_until <= NOW()
            AND ($1::text IS NULL OR user_id = $1)
      RETURNING id, user_id, title`,
        [userId],
      );
      return rows;
    },
    /** Record the outcome and set the real next run, or retire a one-shot. */
    /**
     * The conversation a task run is writing into, recorded as it starts rather
     * than only when it ends — so the sidebar can show that run while it runs,
     * and "open the result" reaches it before it has finished.
     */
    async markTaskChat(id, chatId) {
      await q('UPDATE scheduled_tasks SET last_chat = $2 WHERE id = $1', [id, chatId]);
    },

    /**
     * Take one task's lease for a run somebody asked for by hand.
     *
     * "Run now" used to call the runner with no claim at all, so a double
     * press, a second tab, or a press while the cron held the same task started
     * two runs into one conversation — and a task that sends email sent it
     * twice. Null when a live run already holds the lease.
     *
     * @param nextRunAt  where the schedule goes next, so the passed time left in
     *                   the row cannot fire it again straight after; null keeps it.
     */
    async claimTask(userId, id, { nextRunAt = null, leaseMs = 600_000 } = {}) {
      const rows = await q(
        `UPDATE scheduled_tasks
            SET run_state   = 'running',
                started_at  = NOW(),
                last_run_at = NOW(),
                lease_until = NOW() + ($3 || ' milliseconds')::interval,
                next_run_at = COALESCE($4::timestamptz, next_run_at)
          WHERE id = $1 AND user_id = $2
            AND (run_state IS DISTINCT FROM 'running' OR lease_until IS NULL OR lease_until <= NOW())
      RETURNING *`,
        [id, userId, String(leaseMs), nextRunAt],
      );
      return rows[0] ?? null;
    },

    /**
     * @param retire  when there is no next run, whether that retires the task.
     *   True for a schedule that has run out — a one-off, or one past its end
     *   date. False for a manual task, which never had a next run: it used to
     *   switch itself off after its first "Run now", the only way it can run.
     */
    async finishTask(id, { status, chatId, nextRunAt, retire = true }) {
      // The lease is given up here and nowhere else. A task left marked
      // `running` is precisely the signal `reapStalledTasks` reads, so clearing
      // it is what distinguishes "finished" from "died holding it".
      if (nextRunAt || !retire) {
        await q(
          `UPDATE scheduled_tasks
              SET last_status = $2, last_chat = $3, next_run_at = $4,
                  run_state = NULL, lease_until = NULL
            WHERE id = $1`,
          [id, status, chatId ?? null, nextRunAt],
        );
      } else {
        await q(
          `UPDATE scheduled_tasks
              SET last_status = $2, last_chat = $3, enabled = FALSE,
                  run_state = NULL, lease_until = NULL
            WHERE id = $1`,
          [id, status, chatId ?? null],
        );
      }
    },

    /**
     * The person stops a task that is running (the Bot page's Stop).
     *
     * Scoped to the account and to a task still marked `running`. The schedule is
     * set on from now as `finishTask` would: a claim pushed `next_run_at` an hour
     * on as its lease, and an invocation that died never writes the real one, so
     * a stopped daily task would otherwise run again an hour later. A one-off with
     * no next run retires, as it would have after running.
     *
     * @returns the task as stopped, or null when it was not running
     */
    async stopTaskRun(userId, id, { status, nextRunAt = null, retire = true }) {
      const rows = await q(
        `UPDATE scheduled_tasks
            SET run_state = NULL, lease_until = NULL, last_status = $3,
                next_run_at = COALESCE($4::timestamptz, next_run_at),
                enabled = CASE WHEN $4::timestamptz IS NULL AND $5 THEN FALSE ELSE enabled END
          WHERE user_id = $1 AND id = $2 AND run_state = 'running'
      RETURNING *`,
        [userId, id, status, nextRunAt, Boolean(retire)],
      );
      return rows[0] ?? null;
    },

    // ── workflows ───────────────────────────────────────────────────
    async listWorkflows(userId) {
      return q('SELECT * FROM workflows WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
    },
    /**
     * Every workflow with the state of its most recent run, in one query.
     *
     * The shelf's whole purpose is showing which step stopped, so it needs the
     * last run of each — and fetching them one at a time is the N+1 CLAUDE.md §7
     * names outright. `DISTINCT ON` is the Postgres way to say "the newest row
     * per group" without a correlated subquery per workflow.
     */
    async listWorkflowsWithLastRun(userId) {
      return q(
        `SELECT w.*,
                r.id          AS run_id,
                r.status      AS run_status,
                r.steps       AS run_steps,
                r.chat_id     AS run_chat_id,
                r.cursor      AS run_cursor,
                r.started_at  AS run_started_at,
                r.finished_at AS run_finished_at
           FROM workflows w
           LEFT JOIN (
             SELECT DISTINCT ON (workflow_id) *
               FROM workflow_runs
              WHERE user_id = $1
              ORDER BY workflow_id, started_at DESC
           ) r ON r.workflow_id = w.id
          WHERE w.user_id = $1
          ORDER BY w.created_at DESC`,
        [userId],
      );
    },
    async getWorkflow(userId, id) {
      const rows = await q('SELECT * FROM workflows WHERE user_id = $1 AND id = $2', [userId, id]);
      return rows[0] ?? null;
    },
    async createWorkflow(userId, wf) {
      const rows = await q(
        `INSERT INTO workflows (id, user_id, title, steps, model, cron, tz, next_run_at, policy, project_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [
          wf.id,
          userId,
          wf.title,
          toJson(wf.steps),
          wf.model ?? null,
          wf.cron ?? null,
          wf.tz ?? null,
          wf.nextRunAt ?? null,
          // Schema 40: what a run may do unwatched, and the project it answers
          // from. Null is the account's default and no project, as for a task.
          wf.policy ?? null,
          wf.projectId ?? null,
        ],
      );
      return rows[0];
    },
    /**
     * Only the fields named are touched. A workflow is edited in the middle of
     * its own life — turning one off must not silently rewrite its steps.
     */
    async updateWorkflow(userId, id, patch) {
      const sets = [];
      const args = [userId, id];
      const put = (column, value) => {
        args.push(value);
        sets.push(`${column} = $${args.length}`);
      };

      if (patch.title !== undefined) put('title', patch.title);
      if (patch.steps !== undefined) put('steps', toJson(patch.steps));
      if (patch.model !== undefined) put('model', patch.model);
      if (patch.cron !== undefined) put('cron', patch.cron);
      if (patch.tz !== undefined) put('tz', patch.tz);
      if (patch.nextRunAt !== undefined) put('next_run_at', patch.nextRunAt);
      if (patch.endsOn !== undefined) put('ends_on', patch.endsOn);
      if (patch.enabled !== undefined) put('enabled', patch.enabled);
      if (patch.policy !== undefined) put('policy', patch.policy);
      if (patch.projectId !== undefined) put('project_id', patch.projectId);
      if (!sets.length) {
        // Nothing asked for. Return the row unchanged rather than building an
        // `UPDATE ... SET` with no assignments, which is a syntax error.
        const [current] = await q('SELECT * FROM workflows WHERE user_id = $1 AND id = $2', [userId, id]);
        return current ?? null;
      }

      const rows = await q(
        `UPDATE workflows SET ${sets.join(', ')} WHERE user_id = $1 AND id = $2 RETURNING *`,
        args,
      );
      return rows[0] ?? null;
    },
    async deleteWorkflow(userId, id) {
      await q('DELETE FROM workflows WHERE user_id = $1 AND id = $2', [userId, id]);
    },

    /**
     * Claim one workflow that is due, the way `claimDueTask` does.
     *
     * Pushing `next_run_at` an hour forward in the statement that selects it is
     * the lease: a second invocation arriving in the same second finds nothing
     * due. The caller then sets the real next run from the cron.
     */
    async claimDueWorkflow(now = new Date().toISOString(), userId = null) {
      const rows = await q(
        `UPDATE workflows SET next_run_at = next_run_at + INTERVAL '1 hour'
          WHERE id = (SELECT id FROM workflows
                       WHERE enabled AND next_run_at IS NOT NULL AND next_run_at <= $1
                         AND ($2::text IS NULL OR user_id = $2)
                       ORDER BY next_run_at LIMIT 1
                       FOR UPDATE SKIP LOCKED)
      RETURNING *`,
        [now, userId],
      );
      return rows[0] ?? null;
    },

    // ── workflow runs ───────────────────────────────────────────────
    async createWorkflowRun(userId, run) {
      const rows = await q(
        `INSERT INTO workflow_runs (id, workflow_id, user_id, chat_id, status, steps, cursor, lease_until)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [
          run.id,
          run.workflowId,
          userId,
          run.chatId ?? null,
          run.status ?? 'running',
          toJson(run.steps),
          run.cursor ?? 0,
          run.leaseUntil ?? null,
        ],
      );
      return rows[0];
    },
    async listWorkflowRuns(userId, workflowId, limit = 10) {
      return q(
        `SELECT * FROM workflow_runs WHERE user_id = $1 AND workflow_id = $2
          ORDER BY started_at DESC LIMIT $3`,
        [userId, workflowId, limit],
      );
    },
    async getWorkflowRun(userId, id) {
      const rows = await q('SELECT * FROM workflow_runs WHERE user_id = $1 AND id = $2', [userId, id]);
      return rows[0] ?? null;
    },
    /**
     * Take the lease on one run that is due to be worked on.
     *
     * The same trick as `claimDueTask`: the update *is* the claim. A run whose
     * lease has not expired is invisible here, so a second invocation cannot
     * start executing steps the first one is part-way through.
     *
     * `SKIP LOCKED` handles two processes racing; `lease_until` handles one
     * process dying. Both happen on a serverless host, for different reasons.
     */
    async claimWorkflowRun({ now = new Date().toISOString(), leaseUntil, userId = null, id = null } = {}) {
      const rows = await q(
        `UPDATE workflow_runs SET lease_until = $2
          WHERE id = (SELECT id FROM workflow_runs
                       WHERE status = 'running'
                         AND (lease_until IS NULL OR lease_until <= $1)
                         AND ($3::text IS NULL OR user_id = $3)
                         AND ($4::text IS NULL OR id = $4)
                       ORDER BY started_at LIMIT 1
                       FOR UPDATE SKIP LOCKED)
      RETURNING *`,
        [now, leaseUntil, userId, id],
      );
      return rows[0] ?? null;
    },
    /**
     * Is a run of this workflow already going?
     *
     * Pressing "Run now" twice must not start the job twice. The lease stops two
     * processes working the *same* run; it says nothing about a second run of the
     * same definition, and each one costs a full set of model calls.
     */
    async openWorkflowRun(userId, workflowId) {
      const rows = await q(
        `SELECT * FROM workflow_runs
          WHERE user_id = $1 AND workflow_id = $2 AND status = 'running'
          ORDER BY started_at LIMIT 1`,
        [userId, workflowId],
      );
      return rows[0] ?? null;
    },
    /** Recent runs stopped for a person, newest first — see `recoverParkedRuns`. */
    async listParkedWorkflowRuns({ withinHours = 48, limit = 5 } = {}) {
      return q(
        `SELECT * FROM workflow_runs
          WHERE status = 'needs_attention'
            AND finished_at > NOW() - ($1 || ' hours')::interval
          ORDER BY finished_at DESC
          LIMIT $2`,
        [String(withinHours), limit],
      );
    },
    /** Put a parked run back in the queue, unclaimed and unfinished, with the steps given. */
    async reopenWorkflowRun(id, steps) {
      const rows = await q(
        `UPDATE workflow_runs
            SET status = 'running', steps = $2::jsonb, lease_until = NULL, finished_at = NULL
          WHERE id = $1 AND status = 'needs_attention'
      RETURNING *`,
        [id, toJson(steps)],
      );
      return rows[0] ?? null;
    },
    /**
     * Write back position and per-step state, keeping the lease as given.
     *
     * @param whileRunning  only if the run is still going. The invocation working
     *   a run writes this way, so a stop pressed in the meantime (`stopWorkflowRun`)
     *   stays the last word instead of being overwritten by the step that was
     *   stopped. Null when the run is no longer running.
     */
    async saveWorkflowRun(id, { status, steps, cursor, chatId, leaseUntil, finished, whileRunning = false }) {
      const rows = await q(
        `UPDATE workflow_runs
            SET status      = COALESCE($2, status),
                steps       = COALESCE($3::jsonb, steps),
                cursor      = COALESCE($4, cursor),
                chat_id     = COALESCE($5, chat_id),
                lease_until = $6,
                finished_at = CASE WHEN $7 THEN NOW() ELSE finished_at END
          WHERE id = $1 AND ($8::boolean IS NOT TRUE OR status = 'running') RETURNING *`,
        [
          id,
          status ?? null,
          steps ? toJson(steps) : null,
          cursor ?? null,
          chatId ?? null,
          leaseUntil ?? null,
          Boolean(finished),
          Boolean(whileRunning),
        ],
      );
      return rows[0] ?? null;
    },
    /**
     * The person stops a run that is going (the Bot page's Stop).
     *
     * Scoped to the account, and only a run still `running`: one that finished a
     * moment ago keeps what it finished as. The lease goes with it, so no
     * invocation picks the run up again, and the one working it hears of the stop
     * by reading the status (`watchStopped` in liveRuns.js).
     *
     * @param steps  the step states with the one that was running marked stopped
     */
    async stopWorkflowRun(userId, id, steps) {
      const rows = await q(
        `UPDATE workflow_runs
            SET status = 'cancelled', steps = $3::jsonb, lease_until = NULL, finished_at = NOW()
          WHERE user_id = $1 AND id = $2 AND status = 'running'
      RETURNING *`,
        [userId, id, toJson(steps)],
      );
      return rows[0] ?? null;
    },

    // ── bots (the Bot page, schema 42) ──────────────────────────────
    /*
     * Every statement here names the account, and every id that arrives from
     * a request only narrows a query that is already scoped to it: another
     * account's bot, group or memory entry is not there, rather than refused.
     * Writes that join two rows (a member to a group, an entry to a bot) check
     * in the same statement that both are this account's.
     */
    async listBots(userId) {
      return q('SELECT * FROM bots WHERE user_id = $1 ORDER BY is_main DESC, created_at, id', [userId]);
    },
    async getBot(userId, id) {
      const rows = await q('SELECT * FROM bots WHERE user_id = $1 AND id = $2', [userId, String(id ?? '')]);
      return rows[0] ?? null;
    },
    async getBotByName(userId, name) {
      const rows = await q('SELECT * FROM bots WHERE user_id = $1 AND lower(name) = lower($2)', [userId, String(name ?? '').trim()]);
      return rows[0] ?? null;
    },
    async countBots(userId) {
      const rows = await q('SELECT COUNT(*)::int AS n FROM bots WHERE user_id = $1', [userId]);
      return Number(rows[0]?.n || 0);
    },
    /**
     * A new bot, or null when its name (or, for a main bot, the main place) is
     * already taken in this account — the unique indexes decide, so two tabs
     * creating the same name at once make one.
     */
    async createBot(userId, bot) {
      const rows = await q(
        `INSERT INTO bots (id, user_id, name, role, avatar, model, instructions, is_main, hue)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT DO NOTHING
         RETURNING *`,
        [bot.id, userId, bot.name, bot.role || '', bot.avatar || 'minnow', bot.model || null, bot.instructions || '', !!bot.isMain, Number(bot.hue) || 0],
      );
      return rows[0] ?? null;
    },
    /** The account's main bot, made with `bot` if it has none yet. */
    async ensureMainBot(userId, bot) {
      const have = await q('SELECT * FROM bots WHERE user_id = $1 AND is_main', [userId]);
      if (have[0]) return have[0];
      await this.createBot(userId, { ...bot, isMain: true });
      const rows = await q('SELECT * FROM bots WHERE user_id = $1 AND is_main', [userId]);
      return rows[0] ?? null;
    },
    /**
     * Change one bot. The allow-list is the boundary: whatever else the patch
     * carries — `user_id`, `is_main` — never reaches the UPDATE. A name another
     * bot of the account has throws the unique violation, which the caller says
     * in words.
     */
    async updateBot(userId, id, patch) {
      const allowed = {
        name: 'name',
        role: 'role',
        avatar: 'avatar',
        model: 'model',
        instructions: 'instructions',
        hue: 'hue',
        instructionsPrev: 'instructions_prev',
        instructionsChangedBy: 'instructions_changed_by',
        reviewEvery: 'review_every',
        turnsSinceReview: 'turns_since_review',
        pausedAt: 'paused_at',
        pinnedAt: 'pinned_at',
      };
      const sets = [];
      const params = [userId, String(id ?? '')];
      for (const [key, column] of Object.entries(allowed)) {
        if (patch[key] === undefined) continue;
        params.push(patch[key]);
        sets.push(`${column} = $${params.length}`);
      }
      if (!sets.length) return this.getBot(userId, id);
      const rows = await q(`UPDATE bots SET ${sets.join(', ')}, updated_at = NOW() WHERE user_id = $1 AND id = $2 RETURNING *`, params);
      return rows[0] ?? null;
    },
    /** Never the main bot: Chief can be changed, not deleted. Its chats, memory and memberships go with it. */
    async deleteBot(userId, id) {
      const bot = await this.getBot(userId, id);
      if (!bot || bot.is_main) return false;
      // Its conversations and everything theirs first: the cascade from the bot takes the rows and not their files.
      const chats = await q('SELECT id FROM chats WHERE user_id = $1 AND bot_id = $2', [userId, bot.id]);
      await this.purgeChats(userId, chats.map((c) => c.id));
      const rows = await q('DELETE FROM bots WHERE user_id = $1 AND id = $2 AND NOT is_main RETURNING id', [userId, bot.id]);
      return rows.length > 0;
    },

    async listBotGroups(userId) {
      return q(
        `SELECT g.*, COALESCE(json_agg(m.bot_id ORDER BY m.added_at, m.bot_id) FILTER (WHERE m.bot_id IS NOT NULL), '[]'::json) AS members
           FROM bot_groups g
           LEFT JOIN bot_group_members m ON m.group_id = g.id
          WHERE g.user_id = $1
          GROUP BY g.id
          ORDER BY g.created_at, g.id`,
        [userId],
      );
    },
    async getBotGroup(userId, id) {
      const rows = await q(
        `SELECT g.*, COALESCE(json_agg(m.bot_id ORDER BY m.added_at, m.bot_id) FILTER (WHERE m.bot_id IS NOT NULL), '[]'::json) AS members,
                COALESCE(json_object_agg(m.bot_id, m.seen_seq) FILTER (WHERE m.bot_id IS NOT NULL), '{}'::json) AS seen
           FROM bot_groups g
           LEFT JOIN bot_group_members m ON m.group_id = g.id
          WHERE g.user_id = $1 AND g.id = $2
          GROUP BY g.id`,
        [userId, String(id ?? '')],
      );
      return rows[0] ?? null;
    },
    /**
     * A new group with its members, or null when the name is taken. Only this
     * account's bots join it, whatever ids were asked for; an admin that is not
     * one of them is not set.
     */
    async createBotGroup(userId, { id, name, adminBotId = null, members = [] }) {
      const rows = await q(
        `INSERT INTO bot_groups (id, user_id, name, admin_bot_id)
         SELECT $1, $2, $3, (SELECT b.id FROM bots b WHERE b.user_id = $2 AND b.id = $4)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [id, userId, name, adminBotId],
      );
      if (!rows.length) return null;
      await this.setBotGroupMembers(userId, id, members);
      return this.getBotGroup(userId, id);
    },
    async updateBotGroup(userId, id, patch) {
      const sets = [];
      const params = [userId, String(id ?? '')];
      if (patch.name !== undefined) {
        params.push(patch.name);
        sets.push(`name = $${params.length}`);
      }
      if (patch.adminBotId !== undefined) {
        params.push(patch.adminBotId);
        sets.push(`admin_bot_id = (SELECT b.id FROM bots b WHERE b.user_id = $1 AND b.id = $${params.length})`);
      }
      if (patch.notice !== undefined) {
        params.push(String(patch.notice ?? ''));
        sets.push(`notice = $${params.length}`);
      }
      if (patch.pinnedAt !== undefined) {
        params.push(patch.pinnedAt);
        sets.push(`pinned_at = $${params.length}`);
      }
      if (sets.length) {
        const rows = await q(`UPDATE bot_groups SET ${sets.join(', ')}, updated_at = NOW() WHERE user_id = $1 AND id = $2 RETURNING id`, params);
        if (!rows.length) return null;
      }
      if (Array.isArray(patch.members)) await this.setBotGroupMembers(userId, id, patch.members);
      return this.getBotGroup(userId, id);
    },
    /** The group's members become exactly these of the account's bots; those who stay keep where they had read to. */
    async setBotGroupMembers(userId, groupId, botIds) {
      const ids = JSON.stringify([...new Set((botIds || []).map(String))]);
      await q(
        `DELETE FROM bot_group_members m
          USING bot_groups g
          WHERE m.group_id = g.id AND g.user_id = $1 AND g.id = $2
            AND NOT (m.bot_id IN (SELECT jsonb_array_elements_text($3::jsonb)))`,
        [userId, String(groupId ?? ''), ids],
      );
      await q(
        `INSERT INTO bot_group_members (group_id, bot_id)
         SELECT g.id, b.id
           FROM bot_groups g
           JOIN bots b ON b.user_id = g.user_id
          WHERE g.user_id = $1 AND g.id = $2
            AND b.id IN (SELECT jsonb_array_elements_text($3::jsonb))
         ON CONFLICT DO NOTHING`,
        [userId, String(groupId ?? ''), ids],
      );
    },
    async deleteBotGroup(userId, id) {
      const chats = await q('SELECT id FROM chats WHERE user_id = $1 AND bot_group_id = $2', [userId, String(id ?? '')]);
      await this.purgeChats(userId, chats.map((c) => c.id));
      const rows = await q('DELETE FROM bot_groups WHERE user_id = $1 AND id = $2 RETURNING id', [userId, String(id ?? '')]);
      return rows.length > 0;
    },
    /**
     * The round a group still has to run (server/bots/rounds.js), or null when it has
     * none. Written after every batch, so what a killed invocation leaves is what the
     * next segment starts from.
     */
    async setGroupPending(userId, groupId, pending) {
      await q('UPDATE bot_groups SET pending = $3::jsonb WHERE user_id = $1 AND id = $2', [userId, String(groupId ?? ''), pending == null ? null : toJson(pending)]);
    },
    /** The chip's model as the person last sent it to this group; the round reads it before each batch. */
    async setGroupModel(userId, groupId, model) {
      await q('UPDATE bot_groups SET model = $3 WHERE user_id = $1 AND id = $2', [userId, String(groupId ?? ''), model || null]);
    },
    /**
     * Rounds the heartbeat should carry on: saved for their next segment ('time'), or
     * killed mid-segment ('running' with its lease gone stale), with segments to spare
     * and asked for in the last six hours. A round waiting for the person's Continue is
     * not one of them.
     */
    async listStaleGroupRounds({ staleMs = RUN_LEASE_STALE_MS, limit = 3, maxSegments = 8, withinMs = 6 * 3600_000 } = {}) {
      return q(
        `SELECT g.user_id, g.id AS group_id, c.id AS chat_id
           FROM bot_groups g
           JOIN chats c ON c.user_id = g.user_id AND c.bot_group_id = g.id AND c.bot_id IS NULL AND NOT c.incognito
          WHERE g.pending IS NOT NULL
            AND g.pending->>'reason' IN ('time', 'running', 'chief', 'task')
            AND COALESCE((g.pending->>'segments')::int, 0) < $3
            AND COALESCE((g.pending->>'at')::timestamptz, NOW()) > NOW() - ($4 || ' milliseconds')::interval
            AND (c.run_lock_by IS NULL OR c.run_lock_at <= NOW() - ($1 || ' milliseconds')::interval)
          ORDER BY g.pending->>'at'
          LIMIT $2`,
        [String(staleMs), limit, maxSegments, String(withinMs)],
      );
    },
    /**
     * Empty a bot's own conversation (`botId`), or a group's (`groupId`): its log and
     * every member's conversation for it, where each had read to, and the round it had
     * pending. Rows are deleted, not hidden — the point is the space. Memory, members,
     * instructions and scheduled tasks stay.
     */
    async resetConversation(userId, { botId = null, groupId = null }) {
      const rows = groupId
        ? await q('SELECT id FROM chats WHERE user_id = $1 AND bot_group_id = $2', [userId, String(groupId)])
        : botId
          ? await q('SELECT id FROM chats WHERE user_id = $1 AND bot_id = $2 AND bot_group_id IS NULL', [userId, String(botId)])
          : [];
      for (const row of rows) await this.deleteChat(userId, row.id);
      if (groupId) {
        await q(
          `UPDATE bot_group_members m SET seen_seq = -1
             FROM bot_groups g
            WHERE m.group_id = g.id AND g.user_id = $1 AND g.id = $2`,
          [userId, String(groupId)],
        );
        await q('UPDATE bot_groups SET pending = NULL WHERE user_id = $1 AND id = $2', [userId, String(groupId)]);
      }
      return rows.length;
    },
    /** How far into the group's log a member has read; only ever forward. */
    async markGroupSeen(userId, groupId, botId, seq) {
      await q(
        `UPDATE bot_group_members m SET seen_seq = GREATEST(m.seen_seq, $4::bigint)
           FROM bot_groups g
          WHERE m.group_id = g.id AND g.user_id = $1 AND g.id = $2 AND m.bot_id = $3`,
        [userId, String(groupId), String(botId), String(Math.trunc(Number(seq) || 0))],
      );
    },

    /**
     * A bot's memory (`botId`) or a group's (`groupId`), oldest first: the entries that
     * hold now. What was forgotten, and a version a bot or a review replaced (schema 50),
     * is left out — `listBotMemoryHistory` has those.
     */
    async listBotMemory(userId, { botId = null, groupId = null }) {
      if (botId) return q('SELECT * FROM bot_memory WHERE user_id = $1 AND bot_id = $2 AND deleted_at IS NULL AND invalid_at IS NULL ORDER BY created_at, id', [userId, String(botId)]);
      if (groupId) return q('SELECT * FROM bot_memory WHERE user_id = $1 AND group_id = $2 AND deleted_at IS NULL AND invalid_at IS NULL ORDER BY created_at, id', [userId, String(groupId)]);
      return [];
    },
    /** The closed versions of a scope's entries, newest closed first — what the panel shows as earlier. */
    async listBotMemoryHistory(userId, { botId = null, groupId = null }) {
      if (!botId && !groupId) return [];
      return q(
        `SELECT * FROM bot_memory
          WHERE user_id = $1 AND deleted_at IS NULL AND invalid_at IS NOT NULL
            AND (($2::text IS NOT NULL AND bot_id = $2) OR ($3::text IS NOT NULL AND group_id = $3))
          ORDER BY invalid_at DESC, id
          LIMIT 400`,
        [userId, botId, groupId],
      );
    },
    /**
     * One entry, written only under a bot or group of this account; null when there is
     * none such. `turnId` is the turn that saved it, so a turn that is stopped or fails
     * takes it back (`dropTurnMemory`); `textFolded` is the text for search. `chatId`,
     * `seq` and `outside` say where it was saved (schema 50).
     */
    async addBotMemory(userId, { id, botId = null, groupId = null, text, source = 'bot', turnId = null, pinned = false, pinnedBy = null, textFolded = null, chatId = null, seq = null, outside = null }) {
      const rows = await q(
        `INSERT INTO bot_memory (id, user_id, bot_id, group_id, text, source, turn_id, pinned, pinned_by, text_folded, chain_id, valid_from, chat_id, message_seq, outside_from)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $1, NOW(), $11, $12::bigint, $13
          WHERE ($3::text IS NOT NULL AND $4::text IS NULL AND EXISTS (SELECT 1 FROM bots WHERE user_id = $2 AND id = $3))
             OR ($4::text IS NOT NULL AND $3::text IS NULL AND EXISTS (SELECT 1 FROM bot_groups WHERE user_id = $2 AND id = $4))
         RETURNING *`,
        [id, userId, botId, groupId, text, source, turnId, !!pinned, pinned ? pinnedBy || source : null, textFolded, chatId, seq == null ? null : String(seq), outside],
      );
      return rows[0] ?? null;
    },
    /**
     * A bot's or a review's change to an entry (schema 50): the open row is closed and
     * the new words go in as the next row of its chain, keeping its pin. One statement,
     * so two changes at once cannot both close the same row. Null when there is no such
     * open entry in this scope.
     */
    async replaceBotMemory(userId, oldId, { botId = null, groupId = null } = {}, { id, text, textFolded = null, source = 'bot', turnId = null, chatId = null, seq = null, outside = null }) {
      const rows = await q(
        `WITH old AS (
           UPDATE bot_memory SET invalid_at = NOW(), closed_by = $7, closed_turn = $8
            WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL AND invalid_at IS NULL
              AND ($3::text IS NULL OR bot_id = $3) AND ($4::text IS NULL OR group_id = $4)
            RETURNING *
         )
         INSERT INTO bot_memory (id, user_id, bot_id, group_id, text, source, turn_id, pinned, pinned_by, text_folded, chain_id, valid_from, chat_id, message_seq, outside_from)
         SELECT $5, old.user_id, old.bot_id, old.group_id, $6, $7, $8, old.pinned, old.pinned_by, $9, COALESCE(old.chain_id, old.id), NOW(), $10, $11::bigint, $12
           FROM old
         RETURNING *`,
        [userId, String(oldId ?? ''), botId, groupId, id, text, source, turnId, textFolded, chatId, seq == null ? null : String(seq), outside],
      );
      return rows[0] ?? null;
    },
    /** A bot's or a review's forget (schema 50): the entry is closed, kept as history, not deleted. */
    async closeBotMemory(userId, id, { botId = null, groupId = null } = {}, { by = 'bot', turnId = null } = {}) {
      const rows = await q(
        `UPDATE bot_memory SET invalid_at = NOW(), closed_by = $5, closed_turn = $6
          WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL AND invalid_at IS NULL
            AND ($3::text IS NULL OR bot_id = $3) AND ($4::text IS NULL OR group_id = $4)
          RETURNING *`,
        [userId, String(id ?? ''), botId, groupId, String(by), turnId],
      );
      return rows[0] ?? null;
    },
    /**
     * The person's own change (PRV-006): the words of an open entry replaced where they
     * are, marked as theirs, with every earlier version of it deleted for good.
     */
    async editBotMemoryByPerson(userId, id, { botId = null, groupId = null } = {}, { text, textFolded = null }) {
      const rows = await q(
        `UPDATE bot_memory SET text = $5, text_folded = $6, source = 'user', updated_at = NOW(), valid_from = NOW(),
                chat_id = NULL, message_seq = NULL, outside_from = NULL
          WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL AND invalid_at IS NULL
            AND ($3::text IS NULL OR bot_id = $3) AND ($4::text IS NULL OR group_id = $4)
          RETURNING *`,
        [userId, String(id ?? ''), botId, groupId, text, textFolded],
      );
      const row = rows[0] ?? null;
      if (row) {
        await q('DELETE FROM bot_memory WHERE user_id = $1 AND COALESCE(chain_id, id) = $2 AND invalid_at IS NOT NULL', [userId, row.chain_id || row.id]);
      }
      return row;
    },
    /**
     * Bring an earlier version back (the person's choice): the version is opened again
     * and whatever came after it in its chain is deleted — the person deciding those
     * changes should not have happened, as Undo on a note does. Null when there is no
     * such closed version in this scope.
     */
    async restoreBotMemoryVersion(userId, id, { botId = null, groupId = null } = {}) {
      const found = await q(
        `SELECT * FROM bot_memory
          WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL AND invalid_at IS NOT NULL
            AND ($3::text IS NULL OR bot_id = $3) AND ($4::text IS NULL OR group_id = $4)`,
        [userId, String(id ?? ''), botId, groupId],
      );
      const version = found[0];
      if (!version) return null;
      const chain = version.chain_id || version.id;
      await q(
        `DELETE FROM bot_memory
          WHERE user_id = $1 AND COALESCE(chain_id, id) = $2 AND id <> $3
            AND (invalid_at IS NULL OR invalid_at > $4::timestamptz)`,
        [userId, chain, version.id, new Date(version.invalid_at).toISOString()],
      );
      const rows = await q(
        'UPDATE bot_memory SET invalid_at = NULL, closed_by = NULL, closed_turn = NULL, updated_at = NOW() WHERE user_id = $1 AND id = $2 RETURNING *',
        [userId, version.id],
      );
      return rows[0] ?? null;
    },
    /**
     * Change an entry's words or its pin, in its own scope only; null when there is no such entry.
     *
     * @param {string} userId @param {string} id
     * @param {{ botId?: string | null, groupId?: string | null }} [scope]
     * @param {{ text?: string, textFolded?: string | null, pinned?: boolean, pinnedBy?: string | null }} [patch]
     */
    async updateBotMemory(userId, id, { botId = null, groupId = null } = {}, { text, textFolded, pinned, pinnedBy } = {}) {
      const sets = [];
      /** @type {any[]} */
      const params = [userId, String(id ?? ''), botId, groupId];
      if (text !== undefined) {
        params.push(text);
        sets.push(`text = $${params.length}`);
        params.push(textFolded ?? null);
        sets.push(`text_folded = $${params.length}`);
      }
      if (pinned !== undefined) {
        params.push(!!pinned);
        sets.push(`pinned = $${params.length}`);
        params.push(pinned ? pinnedBy || 'user' : null);
        sets.push(`pinned_by = $${params.length}`);
      }
      if (!sets.length) return null;
      const rows = await q(
        `UPDATE bot_memory SET ${sets.join(', ')}, updated_at = NOW()
          WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL
            AND ($3::text IS NULL OR bot_id = $3) AND ($4::text IS NULL OR group_id = $4)
          RETURNING *`,
        params,
      );
      return rows[0] ?? null;
    },
    /**
     * The person's delete: the entry and every version of it, so that Undo can bring
     * them back; deleted for good ten minutes on (FORGOTTEN_KEEP_MS). The whole chain,
     * open or closed (PRV-006, schema 50): a person's delete keeps no earlier version.
     */
    async softDeleteBotMemory(userId, id, { botId = null, groupId = null } = {}) {
      // What this account forgot before, past its Undo, goes for good now (owner, 2026-11-11: delete 1:1).
      await this.pruneForgottenMemory(FORGOTTEN_KEEP_MS, userId);
      const rows = await q(
        `UPDATE bot_memory SET deleted_at = NOW()
          WHERE user_id = $1 AND deleted_at IS NULL
            AND COALESCE(chain_id, id) = (
              SELECT COALESCE(chain_id, id) FROM bot_memory
               WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL
                 AND ($3::text IS NULL OR bot_id = $3) AND ($4::text IS NULL OR group_id = $4))
          RETURNING id`,
        [userId, String(id ?? ''), botId, groupId],
      );
      return rows.length > 0;
    },
    /**
     * Undo: put entries back where they were. One the person deleted comes back with the
     * versions deleted beside it, open or closed as it was; one a bot or a review forgot
     * (closed, with nothing open after it in its chain) is opened again. Returns how
     * many of `ids` are back.
     */
    async restoreBotMemory(userId, ids) {
      const list = JSON.stringify((Array.isArray(ids) ? ids : []).map(String));
      const deleted = await q(
        'SELECT id FROM bot_memory WHERE user_id = $1 AND deleted_at IS NOT NULL AND id IN (SELECT jsonb_array_elements_text($2::jsonb))',
        [userId, list],
      );
      const undeleted = JSON.stringify(deleted.map((r) => r.id));
      if (deleted.length) {
        await q(
          `UPDATE bot_memory SET deleted_at = NULL
            WHERE user_id = $1 AND deleted_at IS NOT NULL
              AND COALESCE(chain_id, id) IN (
                SELECT COALESCE(chain_id, id) FROM bot_memory WHERE user_id = $1 AND id IN (SELECT jsonb_array_elements_text($2::jsonb)))`,
          [userId, undeleted],
        );
      }
      const reopened = await q(
        `UPDATE bot_memory m SET invalid_at = NULL, closed_by = NULL, closed_turn = NULL
          WHERE m.user_id = $1 AND m.deleted_at IS NULL AND m.invalid_at IS NOT NULL
            AND m.id IN (SELECT jsonb_array_elements_text($2::jsonb))
            AND m.id NOT IN (SELECT jsonb_array_elements_text($3::jsonb))
            AND NOT EXISTS (SELECT 1 FROM bot_memory o
                             WHERE o.user_id = $1 AND COALESCE(o.chain_id, o.id) = COALESCE(m.chain_id, m.id)
                               AND o.deleted_at IS NULL AND o.invalid_at IS NULL)
          RETURNING m.id`,
        [userId, list, undeleted],
      );
      return deleted.length + reopened.length;
    },
    /**
     * Forgotten entries past their Undo, deleted for good — every account's (the sweep), or one
     * account's (each forget). Undo shows for seconds on the page; the row waits a little
     * longer, then goes (owner, 2026-11-11: what the person deletes, the database deletes).
     */
    async pruneForgottenMemory(olderThanMs = FORGOTTEN_KEEP_MS, userId = null) {
      const rows = await q(
        `DELETE FROM bot_memory WHERE deleted_at IS NOT NULL AND deleted_at < NOW() - ($1 || ' milliseconds')::interval AND ($2::text IS NULL OR user_id = $2) RETURNING id`,
        [String(Math.max(0, Number(olderThanMs) || 0)), userId],
      );
      return rows.length;
    },
    /**
     * What one turn saved, taken back: the turn was stopped or failed. What it closed —
     * an entry it replaced or forgot (schema 50) — holds again, or a replace taken back
     * would take the fact it replaced with it.
     */
    async dropTurnMemory(userId, turnId) {
      if (!turnId) return 0;
      const rows = await q('DELETE FROM bot_memory WHERE user_id = $1 AND turn_id = $2 RETURNING id', [userId, String(turnId)]);
      await q(
        'UPDATE bot_memory SET invalid_at = NULL, closed_by = NULL, closed_turn = NULL WHERE user_id = $1 AND closed_turn = $2',
        [userId, String(turnId)],
      );
      return rows.length;
    },
    /**
     * Memory past its keeping, deleted for good in the sweep (owner, 2026-11-12): a bot
     * memory version closed over MEMORY_HISTORY_DAYS ago; an account note's event
     * EXPIRED_EVENT_DAYS past its date — it left the prompt on that date and stayed
     * listed for the person until now; and the marker an assistant's delete left on a
     * note, with the history it held, MEMORY_HISTORY_DAYS on. Every account's, or one's.
     */
    async pruneMemoryHistory(userId = null, now = new Date()) {
      const closed = await q(
        `DELETE FROM bot_memory WHERE invalid_at IS NOT NULL AND invalid_at < NOW() - ($1 || ' days')::interval AND ($2::text IS NULL OR user_id = $2) RETURNING id`,
        [String(MEMORY_HISTORY_DAYS), userId],
      );
      const dayCut = new Date(now.getTime() - EXPIRED_EVENT_DAYS * 86_400_000).toISOString().slice(0, 10);
      const markCut = new Date(now.getTime() - MEMORY_HISTORY_DAYS * 86_400_000).toISOString();
      const gone = `((e.value->>'kind' = 'event' AND e.value->>'expires' < $1) OR (e.value->>'removed' = 'true' AND e.value->>'updatedAt' < $3))`;
      const notes = await q(
        `UPDATE user_settings s
            SET value = (SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb) FROM jsonb_each(s.value) e WHERE NOT ${gone})
          WHERE (s.key = 'memory' OR s.key LIKE 'memory:%') AND jsonb_typeof(s.value) = 'object'
            AND ($2::text IS NULL OR s.user_id = $2)
            AND EXISTS (SELECT 1 FROM jsonb_each(s.value) e WHERE ${gone})
          RETURNING s.user_id`,
        [dayCut, userId, markCut],
      );
      return { closed: closed.length, notes: notes.length };
    },
    /**
     * Entries holding every one of `words` (already folded: lower case, no diacritics),
     * newest first. An entry saved before 44 has no folded text: its lower-cased text
     * is searched instead, which still finds a word typed with its marks.
     */
    async searchBotMemory(userId, { botId = null, groupId = null }, words = [], limit = 20) {
      const list = (Array.isArray(words) ? words : []).map((w) => String(w).trim()).filter(Boolean).slice(0, 8);
      if (!list.length || (!botId && !groupId)) return [];
      const params = [userId, botId, groupId];
      const like = list.map((w) => {
        params.push(`%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        return `COALESCE(text_folded, lower(text)) LIKE $${params.length}`;
      });
      params.push(limit);
      return q(
        `SELECT * FROM bot_memory
          WHERE user_id = $1 AND deleted_at IS NULL
            AND (($2::text IS NOT NULL AND bot_id = $2) OR ($3::text IS NOT NULL AND group_id = $3))
            AND ${like.join(' AND ')}
          ORDER BY created_at DESC, id
          LIMIT $${params.length}`,
        params,
      );
    },
    /** The memory a conversation began with, kept so its prompt stays the same turn after turn. */
    async setMemorySnapshot(userId, chatId, text) {
      await q('UPDATE chats SET memory_snapshot = $3, memory_snapshot_at = NOW() WHERE user_id = $1 AND id = $2', [userId, String(chatId ?? ''), text == null ? null : String(text)]);
    },
    async deleteBotMemory(userId, id, { botId = null, groupId = null } = {}) {
      const rows = await q(
        `DELETE FROM bot_memory
          WHERE user_id = $1 AND id = $2
            AND ($3::text IS NULL OR bot_id = $3) AND ($4::text IS NULL OR group_id = $4)
          RETURNING id`,
        [userId, String(id ?? ''), botId, groupId],
      );
      return rows.length > 0;
    },

    /** A new incognito conversation with one of the account's bots, or null when it has no such bot. */
    async incognitoBotChat(userId, botId, title = 'Bot') {
      const rows = await q(
        `INSERT INTO chats (id, user_id, title, bot_id, incognito)
         SELECT $1, $2, $3, $4, TRUE WHERE EXISTS (SELECT 1 FROM bots WHERE user_id = $2 AND id = $4)
         RETURNING *`,
        [crypto.randomUUID(), userId, String(title).slice(0, 120), String(botId ?? '')],
      );
      return rows[0] ?? null;
    },

    /**
     * The conversation a bot or group keeps, made the first time it is asked
     * for: a bot's own chat (`botId`), a group's log (`groupId`), or a member's
     * context in a group (both). Made only when the bot and the group are this
     * account's; null otherwise. Two tabs asking at once get the same one — the
     * partial unique indexes refuse the second insert.
     */
    async botChat(userId, { botId = null, groupId = null, title = 'Bot' }) {
      const find = () =>
        q(
          `SELECT * FROM chats
            WHERE user_id = $1 AND bot_id IS NOT DISTINCT FROM $2::text AND bot_group_id IS NOT DISTINCT FROM $3::text AND NOT incognito
            ORDER BY created_at LIMIT 1`,
          [userId, botId, groupId],
        );
      const have = await find();
      if (have[0]) return have[0];
      if (!botId && !groupId) return null;
      await q(
        `INSERT INTO chats (id, user_id, title, bot_id, bot_group_id)
         SELECT $1, $2, $3, $4, $5
          WHERE ($4::text IS NULL OR EXISTS (SELECT 1 FROM bots WHERE user_id = $2 AND id = $4))
            AND ($5::text IS NULL OR EXISTS (SELECT 1 FROM bot_groups WHERE user_id = $2 AND id = $5))
         ON CONFLICT DO NOTHING`,
        [crypto.randomUUID(), userId, String(title).slice(0, 120), botId, groupId],
      );
      return (await find())[0] ?? null;
    },
    /**
     * The last thing said in each bot's own chat and each group, for the list on
     * the left: one row a conversation, the newest message with words in it.
     */
    async botPreviews(userId) {
      /*
       * `unread` (schema 46): a line from a bot after the last one the person read. A
       * group's notice and a scheduled run's quiet answer (`no_update`) are neither news
       * nor the preview — the run had nothing to say (spec B.4).
       */
      return q(
        `SELECT c.id AS chat_id, c.bot_id, c.bot_group_id, c.updated_at, c.run_lock_at,
                last.role, last.content->>'text' AS text, last.content->>'bot' AS author,
                EXISTS (SELECT 1 FROM messages n
                         WHERE n.chat_id = c.id AND n.role = 'assistant' AND n.seq > COALESCE(c.read_seq, -1)
                           AND COALESCE(n.content->>'text', '') <> ''
                           AND n.content->>'notice' IS NULL
                           AND COALESCE(n.content->>'quiet', '') <> 'true') AS unread
           FROM chats c
           LEFT JOIN LATERAL (
                SELECT m.role, m.content FROM messages m
                 WHERE m.chat_id = c.id AND m.role IN ('user', 'assistant')
                   AND COALESCE(m.content->>'text', '') <> ''
                   -- A group's notice ("Writer joined the group.") is not its last message (2026-11-10).
                   AND m.content->>'notice' IS NULL
                   AND COALESCE(m.content->>'quiet', '') <> 'true'
                   -- Nor a scheduled task's prompt: the person did not type it.
                   AND COALESCE(m.content->>'origin', '') <> 'task'
                 ORDER BY m.seq DESC LIMIT 1
           ) last ON TRUE
          WHERE c.user_id = $1
            AND ((c.bot_id IS NOT NULL AND c.bot_group_id IS NULL) OR (c.bot_id IS NULL AND c.bot_group_id IS NOT NULL))`,
        [userId],
      );
    },
    /**
     * A scheduled run that had nothing to say (`no_update`, spec B.4): its lines after
     * `afterSeq` — the prompt and the answer — fold away and are neither news nor the preview.
     */
    async markMessagesQuiet(userId, chatId, afterSeq) {
      const rows = await q(
        `UPDATE messages m SET content = m.content || '{"quiet": true}'::jsonb
           FROM chats c
          WHERE c.id = m.chat_id AND c.user_id = $1 AND m.chat_id = $2 AND m.seq > $3 AND m.role IN ('user', 'assistant')
        RETURNING m.id`,
        [userId, String(chatId ?? ''), Number(afterSeq)],
      );
      return rows.length;
    },
    // ── work that starts outside the app (spec C, schema 47) ──────────
    /** A task's webhook route, made only for a task of this account. `secretEnc` is encrypted, never plain. */
    async createHookRoute(userId, { id, taskId, secretEnc }) {
      const rows = await q(
        `INSERT INTO hook_routes (id, user_id, task_id, secret_enc)
         SELECT $1, $2, $3, $4 WHERE EXISTS (SELECT 1 FROM scheduled_tasks WHERE user_id = $2 AND id = $3)
         ON CONFLICT (task_id) DO NOTHING
         RETURNING *`,
        [id, userId, String(taskId ?? ''), secretEnc],
      );
      return rows[0] ?? null;
    },
    /**
     * A route by the id in its URL, with what its task needs to run — the one lookup a
     * request from outside makes before its signature is checked. No account is asked
     * for: the route id is the address, and the signature is the proof.
     */
    async getHookRoute(id) {
      const rows = await q(
        `SELECT r.*, t.enabled AS task_enabled, t.bot_id, t.title, t.trigger, b.paused_at AS bot_paused_at
           FROM hook_routes r
           JOIN scheduled_tasks t ON t.id = r.task_id
           LEFT JOIN bots b ON b.id = t.bot_id
          WHERE r.id = $1`,
        [String(id ?? '')],
      );
      return rows[0] ?? null;
    },
    async getHookRouteForTask(userId, taskId) {
      const rows = await q('SELECT * FROM hook_routes WHERE user_id = $1 AND task_id = $2', [userId, String(taskId ?? '')]);
      return rows[0] ?? null;
    },
    async rotateHookRoute(userId, taskId, secretEnc) {
      const rows = await q('UPDATE hook_routes SET secret_enc = $3, rotated_at = NOW() WHERE user_id = $1 AND task_id = $2 RETURNING *', [userId, String(taskId ?? ''), secretEnc]);
      return rows[0] ?? null;
    },
    async setHookFilters(userId, taskId, filters) {
      const rows = await q('UPDATE hook_routes SET filters = $3::jsonb WHERE user_id = $1 AND task_id = $2 RETURNING *', [userId, String(taskId ?? ''), JSON.stringify(filters || {})]);
      return rows[0] ?? null;
    },
    /** A delivery's receipt, or false when that delivery came before — the retry runs nothing. */
    async addHookReceipt({ key, userId, routeId = null, source, deliveryId, status, reason = null }) {
      const rows = await q(
        `INSERT INTO hook_receipts (key, user_id, route_id, source, delivery_id, status, reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (key) DO NOTHING RETURNING key`,
        [key, userId, routeId, source, String(deliveryId).slice(0, 120), status, reason ? String(reason).slice(0, 300) : null],
      );
      return rows.length > 0;
    },
    async setHookReceipt(key, { status, reason = null }) {
      await q('UPDATE hook_receipts SET status = $2, reason = $3 WHERE key = $1', [key, status, reason ? String(reason).slice(0, 300) : null]);
    },
    async listHookReceipts(userId, routeId, limit = 20) {
      return q('SELECT delivery_id, status, reason, at FROM hook_receipts WHERE user_id = $1 AND route_id = $2 ORDER BY at DESC LIMIT $3', [userId, String(routeId ?? ''), limit]);
    },

    /** The keys the owner added to deployment services (schema 52), oldest first; one service's, or all. Bounded: a service holds at most its `maxKeys` (keyPool.js POOLED: 10 for Exa, Tavily and Firecrawl, 1 for Brave and E2B), the environment's among them. */
    async listServiceKeys(service = null) {
      if (service) return q('SELECT * FROM service_keys WHERE service = $1 ORDER BY added_at, id LIMIT 50', [String(service)]);
      return q('SELECT * FROM service_keys ORDER BY service, added_at, id LIMIT 500');
    },
    /** Stores one; the same key twice in a service is refused with code 'duplicate' (the unique index decides, so two tabs cannot both add it). */
    async addServiceKey({ id, service, sealed, fingerprint, hint, label = null, ceiling = null, addedBy = null }) {
      const rows = await q(
        `INSERT INTO service_keys (id, service, sealed, fingerprint, hint, label, ceiling, added_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (service, fingerprint) DO NOTHING RETURNING *`,
        [id, service, sealed, fingerprint, hint, label, ceiling, addedBy],
      );
      if (!rows[0]) throw Object.assign(new Error('That key is already in this service.'), { code: 'duplicate' });
      return rows[0];
    },
    async deleteServiceKey(id) {
      return (await q('DELETE FROM service_keys WHERE id = $1 RETURNING id', [String(id)])).length > 0;
    },
    /** What a key last did: ok, cooling (until `retryAt`), exhausted or invalid, and the error that said so. */
    async setServiceKeyState(id, { state, retryAt = null, lastError = null }) {
      await q('UPDATE service_keys SET state = $2, state_at = NOW(), retry_at = $3, last_error = $4 WHERE id = $1', [String(id), state, retryAt, lastError ? String(lastError).slice(0, 300) : null]);
    },
    /** The provider's own count of what is left, as last read for the admin page. */
    async setServiceKeyLive(id, live) {
      await q('UPDATE service_keys SET live = $2::jsonb WHERE id = $1', [String(id), live == null ? null : toJson(live)]);
    },

    // ── billing (schema 53, spec B1) ──────────────────────────────────
    // Every change to a balance is ONE statement that moves the money and writes its entry
    // together, so balances.vnd = SUM(balance_entries.delta_vnd) and a charge that does not
    // fit changes nothing. Amounts are whole đồng; a fraction is a bug and is refused here
    // rather than rounded into somebody's balance.

    /** An account's balance, last top-up and subscription in one query. */
    async billingState(userId) {
      const rows = await q(
        `SELECT COALESCE(b.vnd, 0) AS vnd, b.last_topup_at, to_jsonb(s) AS sub
           FROM (SELECT $1::text AS uid) x
           LEFT JOIN balances b ON b.user_id = x.uid
           LEFT JOIN subscriptions s ON s.user_id = x.uid`,
        [String(userId)],
      );
      const r = rows[0];
      return { balanceVnd: Number(r?.vnd) || 0, lastTopupAt: asDate(r?.last_topup_at), subscription: r?.sub ? subscriptionRow(r.sub) : null };
    },
    /** Add đồng (a top-up, a promo, an assignment, a refund). `topup: true` also starts the 12-month expiry clock. Returns the new balance. */
    async creditBalance(userId, vnd, { kind, ref = null, note = null, topup = false }) {
      const rows = await q(
        `WITH b AS (
           INSERT INTO balances (user_id, vnd, last_topup_at) VALUES ($1::text, $2::bigint, CASE WHEN $5::boolean THEN NOW() END)
           ON CONFLICT (user_id) DO UPDATE
             SET vnd = balances.vnd + EXCLUDED.vnd,
                 last_topup_at = CASE WHEN $5::boolean THEN NOW() WHEN balances.vnd = 0 THEN NULL ELSE balances.last_topup_at END,
                 updated_at = NOW()
           RETURNING vnd
         ), e AS (
           INSERT INTO balance_entries (user_id, kind, delta_vnd, ref, note)
           SELECT $1::text, $3::text, $2::bigint, $4::text, $6::text FROM b
         )
         SELECT vnd FROM b`,
        [String(userId), wholeVnd(vnd), kind, ref, !!topup, note],
      );
      return Number(rows[0].vnd);
    },
    /** Take đồng off a balance, or change nothing and return null when it does not fit. */
    async debitBalance(userId, vnd, { kind, ref = null, note = null }) {
      const rows = await q(
        `WITH d AS (
           UPDATE balances SET vnd = vnd - $2::bigint, updated_at = NOW()
            WHERE user_id = $1::text AND vnd >= $2::bigint
           RETURNING vnd
         ), e AS (
           INSERT INTO balance_entries (user_id, kind, delta_vnd, ref, note)
           SELECT $1::text, $3::text, -$2::bigint, $4::text, $5::text FROM d
         )
         SELECT vnd FROM d`,
        [String(userId), wholeVnd(vnd), kind, ref, note],
      );
      return rows[0] ? Number(rows[0].vnd) : null;
    },
    /** A metered use, charged to the balance and added to the day's usage row; null (nothing changed) when it does not fit. */
    async chargeUsage(userId, category, units, vnd, day) {
      const rows = await q(
        `WITH d AS (
           UPDATE balances SET vnd = vnd - $4::bigint, updated_at = NOW()
            WHERE user_id = $1::text AND vnd >= $4::bigint
           RETURNING vnd
         ), e AS (
           INSERT INTO balance_entries (user_id, kind, category, day, units, delta_vnd)
           SELECT $1::text, 'usage', $2::text, $5::date, $3::bigint, -$4::bigint FROM d
           ON CONFLICT (user_id, category, day) WHERE kind = 'usage'
           DO UPDATE SET units = balance_entries.units + EXCLUDED.units, delta_vnd = balance_entries.delta_vnd + EXCLUDED.delta_vnd
         )
         SELECT vnd FROM d`,
        [String(userId), category, wholeVnd(units), wholeVnd(vnd), day],
      );
      return rows[0] ? Number(rows[0].vnd) : null;
    },
    /** Give back what chargeUsage took (a call that failed after it was charged): the same row, the other way. */
    async refundUsage(userId, category, units, vnd, day) {
      const rows = await q(
        `WITH b AS (
           INSERT INTO balances (user_id, vnd) VALUES ($1::text, $4::bigint)
           ON CONFLICT (user_id) DO UPDATE
             SET vnd = balances.vnd + EXCLUDED.vnd,
                 last_topup_at = CASE WHEN balances.vnd = 0 THEN NULL ELSE balances.last_topup_at END,
                 updated_at = NOW()
           RETURNING vnd
         ), e AS (
           INSERT INTO balance_entries (user_id, kind, category, day, units, delta_vnd)
           VALUES ($1::text, 'usage', $2::text, $5::date, -$3::bigint, $4::bigint)
           ON CONFLICT (user_id, category, day) WHERE kind = 'usage'
           DO UPDATE SET units = balance_entries.units + EXCLUDED.units, delta_vnd = balance_entries.delta_vnd + EXCLUDED.delta_vnd
         )
         SELECT vnd FROM b`,
        [String(userId), category, wholeVnd(units), wholeVnd(vnd), day],
      );
      return Number(rows[0].vnd);
    },
    /**
     * The ledger, newest first. `before` is an entry id (the last one of the previous page). Each row carries `balanceAfterVnd`, the
     * running sum over ALL of the account's entries in id order, worked out before the kind and page filters are applied, so a filter
     * or a later page never changes the figures. A usage row is one row per category and day, and its whole delta for the day sits at
     * the place of its first use; so a later entry of the same day carries a figure that already includes that day's use so far, and a
     * usage row's own figure is the balance before the day's first use, less all of that day's use so far.
     */
    async listBalanceEntries(userId, { kind = null, before = null, limit = 50 } = {}) {
      const rows = await q(
        `SELECT * FROM (SELECT e.*, SUM(e.delta_vnd) OVER (ORDER BY e.id) AS balance_after FROM balance_entries e WHERE e.user_id = $1) x
          WHERE ($2::text IS NULL OR kind = $2) AND ($3::bigint IS NULL OR id < $3)
          ORDER BY id DESC LIMIT $4`,
        [String(userId), kind, before, Math.max(1, Math.min(200, Number(limit) || 50))],
      );
      return rows.map(entryRow);
    },
    /**
     * Balances whose last top-up is 12 months old or more, zeroed with an `expire` entry
     * each, in one statement (rows locked first, so a top-up arriving meanwhile waits and
     * is not wiped). Returns what was taken: [{ userId, vnd }].
     *
     * Only a top-up starts the clock (last_topup_at). A credit of any other kind (a promo, a
     * refund, an assignment) that lands on an empty balance clears it, so a balance that
     * began that way does not expire until a real top-up; one that lands on money already
     * held leaves the clock as it was. Otherwise an old top-up's date would expire credit
     * given long after it.
     */
    async expireBalances(now) {
      const rows = await q(
        `WITH due AS (
           SELECT user_id, vnd FROM balances
            WHERE vnd > 0 AND last_topup_at IS NOT NULL AND last_topup_at + INTERVAL '12 months' <= $1::timestamptz
            FOR UPDATE
         ), z AS (
           UPDATE balances b SET vnd = 0, updated_at = NOW() FROM due WHERE b.user_id = due.user_id RETURNING b.user_id
         ), e AS (
           INSERT INTO balance_entries (user_id, kind, delta_vnd, note)
           SELECT due.user_id, 'expire', -due.vnd, '12 months after the last top-up' FROM due JOIN z ON z.user_id = due.user_id
         )
         SELECT due.user_id, due.vnd FROM due JOIN z ON z.user_id = due.user_id`,
        [now],
      );
      return rows.map((r) => ({ userId: r.user_id, vnd: Number(r.vnd) }));
    },

    /** A payment asked for. Price, rate and the code are fixed here. */
    async createOrder(o) {
      const rows = await q(
        `INSERT INTO billing_orders (id, user_id, kind, plan, period, code, usd_cents, rate, rate_source, price_vnd, credit_vnd, total_vnd, use_balance, expires_at, simulated, basis)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING *`,
        [o.id, o.userId, o.kind, o.plan ?? null, o.period ?? null, String(o.code).toUpperCase(), o.usdCents ?? null, o.rate ?? null, o.rateSource ?? null,
          wholeVnd(o.priceVnd), wholeVnd(o.creditVnd ?? 0), wholeVnd(o.totalVnd), o.useBalance !== false, o.expiresAt, !!o.simulated, o.basis ?? null],
      );
      return orderRow(rows[0]);
    },
    async getOrder(id) {
      return orderRow((await q('SELECT * FROM billing_orders WHERE id = $1', [String(id)]))[0]);
    },
    async getOrderByCode(code) {
      return orderRow((await q('SELECT * FROM billing_orders WHERE code = $1', [String(code).toUpperCase()]))[0]);
    },
    async listOrders({ userId = null, status = null, limit = 50 } = {}) {
      const rows = await q(
        `SELECT * FROM billing_orders WHERE ($1::text IS NULL OR user_id = $1) AND ($2::text IS NULL OR status = $2)
          ORDER BY created_at DESC, id DESC LIMIT $3`,
        [userId, status, Math.max(1, Math.min(500, Number(limit) || 50))],
      );
      return rows.map(orderRow);
    },
    /** Money that reached the bank for an order, added up (several part-payments are one order's). */
    async addOrderReceived(id, vnd) {
      return orderRow((await q('UPDATE billing_orders SET received_vnd = received_vnd + $2::bigint WHERE id = $1 RETURNING *', [String(id), wholeVnd(vnd)]))[0]);
    },
    /** A pending order cancelled by its owner; null when it is not theirs or no longer pending. */
    async cancelOrder(id, userId) {
      return orderRow((await q(`UPDATE billing_orders SET status = 'cancelled' WHERE id = $1 AND user_id = $2 AND status = 'pending' RETURNING *`, [String(id), String(userId)]))[0]);
    },
    /** Pending orders past their time are closed. Returns how many. */
    async expireOrders(now) {
      return (await q(`UPDATE billing_orders SET status = 'expired' WHERE status = 'pending' AND expires_at <= $1::timestamptz RETURNING id`, [now])).length;
    },
    /**
     * The balance pays an order, or neither happens: the order turns paid, the balance goes
     * down by total_vnd and a `plan` entry is written, in one statement. The order row is
     * locked, so two callers cannot both pay it. A total of 0 (covered by credit) pays.
     * An order with use_balance = false still takes total_vnd out of the balance, and only
     * once received_vnd covers it: every bank transfer is credited to the balance first, so
     * paying the order takes that money back out. Any other way to mark such an order paid
     * would give the plan and keep the money.
     * `consent` (auto-renew is on, asked by tryApply for a renewal that is its subscription's own) lets a renewal order be paid from the
     * balance whatever its use_balance says; it is the same statement and the same checks, and it never applies to another kind of order.
     * The balance row is made first (harmless, no money moves) so that case has one to join.
     * An order carries the subscription it was quoted on (`basis`: plan|period|end, or none|<end of the lapse, 0 if never>);
     * it is paid only while that is still the plan in force, checked in this statement. What makes it hold when two orders are
     * paid at the same moment is the unique index on (user, basis) for paid orders: the second one's UPDATE raises 23505 and
     * the whole statement, debit included, rolls back (callers treat that as a stale order).
     */
    async payOrderFromBalance(orderId, now, { consent = false } = {}) {
      await q('INSERT INTO balances (user_id) SELECT user_id FROM billing_orders WHERE id = $1 AND user_id IS NOT NULL ON CONFLICT (user_id) DO NOTHING', [String(orderId)]);
      const rows = await q(
        `WITH o AS (
           SELECT id, user_id, total_vnd FROM billing_orders
            WHERE id = $1 AND status = 'pending' AND expires_at > $2::timestamptz
              AND (use_balance OR received_vnd >= total_vnd OR ($3::boolean AND kind = 'renewal'))
              AND (basis IS NULL
                OR (basis LIKE 'none|%' AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = billing_orders.user_id AND s.status <> 'ended' AND s.period_end + INTERVAL '3 days' > $2::timestamptz)
                    AND split_part(basis, '|', 2) = COALESCE((SELECT (EXTRACT(EPOCH FROM s.period_end) * 1000)::bigint FROM subscriptions s WHERE s.user_id = billing_orders.user_id), 0)::text)
                OR EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = billing_orders.user_id AND s.status <> 'ended' AND s.period_end + INTERVAL '3 days' > $2::timestamptz
                             AND s.plan || '|' || s.period || '|' || (EXTRACT(EPOCH FROM s.period_end) * 1000)::bigint = basis))
            FOR UPDATE
         ), d AS (
           UPDATE balances b SET vnd = b.vnd - o.total_vnd, updated_at = NOW()
             FROM o WHERE b.user_id = o.user_id AND b.vnd >= o.total_vnd
           RETURNING b.user_id
         ), p AS (
           UPDATE billing_orders SET status = 'paid', paid_at = $2::timestamptz
            WHERE id IN (SELECT o.id FROM o JOIN d ON d.user_id = o.user_id)
           RETURNING *
         ), e AS (
           INSERT INTO balance_entries (user_id, kind, delta_vnd, ref)
           SELECT p.user_id, 'plan', -p.total_vnd, p.id FROM p
         )
         SELECT * FROM p`,
        [String(orderId), now, !!consent],
      );
      return orderRow(rows[0]);
    },

    /** A bank transfer SePay reported; null when this `dedupe` was already recorded (a retry, or the poll after the webhook). */
    async recordTransfer(t) {
      const rows = await q(
        `INSERT INTO sepay_transfers (dedupe, sepay_id, reference_code, gateway, account_number, amount_vnd, code, content, transaction_at, order_id, user_id, outcome, via)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (dedupe) DO NOTHING RETURNING *`,
        [t.dedupe, t.sepayId ?? null, t.referenceCode ?? null, t.gateway ?? null, t.accountNumber ?? null, wholeVnd(t.amountVnd), t.code ?? null,
          t.content ?? null, t.transactionAt ?? null, t.orderId ?? null, t.userId ?? null, t.outcome, t.via],
      );
      return transferRow(rows[0]);
    },
    async setTransferOutcome(id, { outcome, orderId = null, userId = null }) {
      return transferRow((await q(
        'UPDATE sepay_transfers SET outcome = $2, order_id = COALESCE($3, order_id), user_id = COALESCE($4, user_id) WHERE id = $1 RETURNING *',
        [Number(id), outcome, orderId, userId],
      ))[0]);
    },
    async getTransfer(id) {
      return transferRow((await q('SELECT * FROM sepay_transfers WHERE id = $1', [Number(id)]))[0]);
    },
    async getTransferByDedupe(dedupe) {
      return transferRow((await q('SELECT * FROM sepay_transfers WHERE dedupe = $1', [String(dedupe)]))[0]);
    },
    /**
     * Credit what a transfer brought, once. One statement: the transfer is claimed (`credited_at` set only while it is null), and
     * only then (and with `counted` recording whether it counted toward the order) are the balance, the ledger entry (ref = the transfer's id) and, when `countReceived`, the order's
     * `received_vnd` written. A retry of the same transfer finds it claimed and changes nothing (returns null).
     *   kind         the ledger entry's kind: `topup` (a bank transfer matched to an order) or `assign` (the owner gave it to an account)
     *   clock        whether this credit starts the 12-month expiry clock (real money does; a simulated transfer does not)
     *   onlyOutcome  the claim also needs the transfer to be in this outcome (assign: `unmatched`), so it excludes a dismiss
     *   setOutcome   the outcome the claiming statement gives it, and with it the transfer is attached to `userId` (assign: `assigned`)
     */
    async creditTransfer({ transferId, userId, vnd, orderId = null, countReceived = false, kind = 'topup', clock = true, onlyOutcome = null, setOutcome = null }) {
      const rows = await q(
        `WITH c AS (
           UPDATE sepay_transfers SET credited_at = NOW(), counted = $5::boolean,
                  due_before = (SELECT GREATEST(0, o.total_vnd - CASE WHEN o.use_balance THEN COALESCE((SELECT b0.vnd FROM balances b0 WHERE b0.user_id = $2::text), 0) ELSE o.received_vnd END)
                                  FROM billing_orders o WHERE o.id = $4::text),
                  outcome = COALESCE($8::text, outcome),
                  user_id = CASE WHEN $8::text IS NULL THEN user_id ELSE $2::text END
            WHERE id = $1 AND credited_at IS NULL AND ($7::text IS NULL OR outcome = $7::text) RETURNING id
         ), b AS (
           INSERT INTO balances (user_id, vnd, last_topup_at) SELECT $2::text, $3::bigint, CASE WHEN $9::boolean THEN NOW() END FROM c
           ON CONFLICT (user_id) DO UPDATE SET vnd = balances.vnd + EXCLUDED.vnd,
             last_topup_at = CASE WHEN $9::boolean THEN NOW() WHEN balances.vnd = 0 THEN NULL ELSE balances.last_topup_at END, updated_at = NOW()
           RETURNING vnd
         ), e AS (
           INSERT INTO balance_entries (user_id, kind, delta_vnd, ref) SELECT $2::text, $6::text, $3::bigint, c.id::text FROM c
         ), o AS (
           UPDATE billing_orders SET received_vnd = received_vnd + $3::bigint WHERE id = $4 AND $5::boolean AND EXISTS (SELECT 1 FROM c) RETURNING id
         )
         SELECT vnd FROM b`,
        [Number(transferId), String(userId), wholeVnd(vnd), orderId, !!countReceived, kind, onlyOutcome, setOutcome, !!clock],
      );
      return rows[0] ? Number(rows[0].vnd) : null;
    },
    /**
     * The owner's dismissal of an unmatched transfer: it turns `dismissed` only while it is still `unmatched` and nothing was
     * credited, in one statement, so a dismiss and an assign of one transfer exclude each other (the assign needs the same state).
     * Null when it was not in that state.
     */
    async dismissTransfer(id) {
      return transferRow((await q(`UPDATE sepay_transfers SET outcome = 'dismissed' WHERE id = $1 AND outcome = 'unmatched' AND credited_at IS NULL RETURNING *`, [Number(id)]))[0]);
    },
    /** Transfers still `taking` that were received before `before`: a crash left them, and the day's work finishes them. Oldest first. */
    async listTakingTransfers(before, limit = 50) {
      const rows = await q(`SELECT * FROM sepay_transfers WHERE outcome = 'taking' AND received_at <= $1::timestamptz ORDER BY id LIMIT $2`, [before, Math.max(1, Math.min(200, Number(limit) || 50))]);
      return rows.map(transferRow);
    },
    /** The outcome of a transfer that is still being taken; the first to finish it wins (null when it was already finished). */
    async finishTransfer(id, { outcome, orderId = null, userId = null }) {
      return transferRow((await q(
        `UPDATE sepay_transfers SET outcome = $2, order_id = COALESCE($3, order_id), user_id = COALESCE($4, user_id) WHERE id = $1 AND outcome = 'taking' RETURNING *`,
        [Number(id), outcome, orderId, userId],
      ))[0]);
    },
    /** A transfer stuck in `taking` whose order or account is gone: unmatched if nothing was credited, else late. Decided in the statement, so a credit another run just made is seen. */
    async endLostTransfer(id) {
      return transferRow((await q(
        `UPDATE sepay_transfers SET outcome = CASE WHEN credited_at IS NULL THEN 'unmatched' ELSE 'late' END WHERE id = $1 AND outcome = 'taking' RETURNING *`,
        [Number(id)],
      ))[0]);
    },
    async receiptForTransfer(transferId) {
      return receiptRow((await q('SELECT * FROM receipts WHERE transfer_id = $1', [Number(transferId)]))[0]);
    },
    /** A top-up order closed as paid with what arrived (received_vnd is kept as it is); null unless it was pending, or expired by the sweeper before this transfer was finished. */
    async markTopupPaid(id, now) {
      return orderRow((await q(`UPDATE billing_orders SET status = 'paid', paid_at = $2::timestamptz, applied_at = $2::timestamptz WHERE id = $1 AND kind = 'topup' AND status IN ('pending', 'expired') RETURNING *`, [String(id), now]))[0]);
    },
    async listTransfers({ outcome = null, limit = 50 } = {}) {
      const rows = await q('SELECT * FROM sepay_transfers WHERE ($1::text IS NULL OR outcome = $1) ORDER BY received_at DESC, id DESC LIMIT $2', [outcome, Math.max(1, Math.min(500, Number(limit) || 50))]);
      return rows.map(transferRow);
    },

    async getSubscription(userId) {
      return subscriptionRow((await q('SELECT * FROM subscriptions WHERE user_id = $1', [String(userId)]))[0]);
    },
    /** Insert or replace an account's subscription (camelCase fields as subscriptionRow returns them). */
    async saveSubscription(s) {
      const rows = await q(
        `INSERT INTO subscriptions (user_id, plan, period, status, period_start, period_end, paid_vnd, auto_renew, cancel_at_end, next_plan, next_period, reminded_at, renewal_order, anchor_at, last_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         ON CONFLICT (user_id) DO UPDATE SET plan = EXCLUDED.plan, period = EXCLUDED.period, status = EXCLUDED.status,
           period_start = EXCLUDED.period_start, period_end = EXCLUDED.period_end, paid_vnd = EXCLUDED.paid_vnd,
           auto_renew = EXCLUDED.auto_renew, cancel_at_end = EXCLUDED.cancel_at_end, next_plan = EXCLUDED.next_plan,
           next_period = EXCLUDED.next_period, reminded_at = EXCLUDED.reminded_at, renewal_order = EXCLUDED.renewal_order, anchor_at = EXCLUDED.anchor_at, last_order = EXCLUDED.last_order, updated_at = NOW()
         RETURNING *`,
        [s.userId, s.plan, s.period, s.status, s.periodStart, s.periodEnd, wholeVnd(s.paidVnd ?? 0), s.autoRenew !== false, !!s.cancelAtEnd,
          s.nextPlan ?? null, s.nextPeriod ?? null, s.remindedAt ?? null, s.renewalOrder ?? null, s.anchorAt ?? null, s.lastOrder ?? null],
      );
      return subscriptionRow(rows[0]);
    },
    /**
     * Change only the named fields of a subscription, in one statement. `seenEnd` / `seenStatus` make it a compare-and-set:
     * nothing changes (null comes back) when the row is no longer the one the caller read. Without them it is a plain
     * field-level write that cannot undo anybody else's change to other fields. `appliedOrder` makes the write a claim on that
     * order: it happens only while the order is still paid and not applied (the row is locked), and marks it applied in the same
     * statement. A refund needs the same state, so a start and a refund of one order exclude each other; the loser gets null.
     */
    async patchSubscription(userId, { seenEnd = null, seenStatus = null } = {}, set = {}, { appliedOrder = null } = {}) {
      const COLS = {
        plan: 'plan', period: 'period', status: 'status', periodStart: 'period_start', periodEnd: 'period_end', paidVnd: 'paid_vnd', anchorAt: 'anchor_at',
        autoRenew: 'auto_renew', cancelAtEnd: 'cancel_at_end', nextPlan: 'next_plan', nextPeriod: 'next_period', remindedAt: 'reminded_at',
        renewalOrder: 'renewal_order', lastOrder: 'last_order',
      };
      const keys = Object.keys(set).filter((k) => k in COLS);
      if (!keys.length) return subscriptionRow((await q('SELECT * FROM subscriptions WHERE user_id = $1', [String(userId)]))[0]);
      const values = keys.map((k) => (k === 'paidVnd' ? wholeVnd(set[k]) : set[k] ?? null));
      const rows = await q(
        `WITH a AS (
           SELECT id FROM billing_orders WHERE id = $4::text AND status = 'paid' AND applied_at IS NULL FOR UPDATE
         ), u AS (
           UPDATE subscriptions SET ${keys.map((k, i) => `${COLS[k]} = $${i + 5}`).join(', ')}, updated_at = NOW()
            WHERE user_id = $1 AND ($2::timestamptz IS NULL OR period_end = $2::timestamptz) AND ($3::text IS NULL OR status = $3)
              AND ($4::text IS NULL OR EXISTS (SELECT 1 FROM a)) RETURNING *
         ), o AS (
           UPDATE billing_orders SET applied_at = NOW() WHERE id IN (SELECT id FROM a) AND EXISTS (SELECT 1 FROM u) RETURNING id
         )
         SELECT * FROM u`,
        [String(userId), seenEnd, seenStatus, appliedOrder, ...values],
      );
      return subscriptionRow(rows[0]);
    },
    /** The first subscription of an account; null when one exists already (somebody else made it first). */
    async createSubscription(s, { appliedOrder = null } = {}) {
      const rows = await q(
        `WITH a AS (
           SELECT id FROM billing_orders WHERE id = $12::text AND status = 'paid' AND applied_at IS NULL FOR UPDATE
         ), u AS (
           INSERT INTO subscriptions (user_id, plan, period, status, period_start, period_end, paid_vnd, auto_renew, cancel_at_end, anchor_at, last_order)
           SELECT $1::text, $2::text, $3::text, $4::text, $5::timestamptz, $6::timestamptz, $7::bigint, $8::boolean, $9::boolean, $10::timestamptz, $11::text
            WHERE $12::text IS NULL OR EXISTS (SELECT 1 FROM a)
           ON CONFLICT (user_id) DO NOTHING RETURNING *
         ), o AS (
           UPDATE billing_orders SET applied_at = NOW() WHERE id IN (SELECT id FROM a) AND EXISTS (SELECT 1 FROM u) RETURNING id
         )
         SELECT * FROM u`,
        [s.userId, s.plan, s.period, s.status, s.periodStart, s.periodEnd, wholeVnd(s.paidVnd ?? 0), s.autoRenew !== false, !!s.cancelAtEnd, s.anchorAt ?? null, s.lastOrder ?? null, appliedOrder],
      );
      return subscriptionRow(rows[0]);
    },
    /** The pending or paid renewal orders of an account for the period whose grace ends at `expiresAt`. */
    async renewalOrdersFor(userId, expiresAt) {
      const rows = await q(`SELECT * FROM billing_orders WHERE user_id = $1 AND kind = 'renewal' AND expires_at = $2::timestamptz AND status IN ('pending', 'paid') ORDER BY created_at, id`, [String(userId), expiresAt]);
      return rows.map(orderRow);
    },
    /** Paid plan and renewal orders whose plan has not started yet (the process died, or a renewal paid early waits for its end). */
    async unappliedOrders(userId) {
      const rows = await q(`SELECT * FROM billing_orders WHERE user_id = $1 AND status = 'paid' AND applied_at IS NULL AND kind IN ('plan', 'renewal') ORDER BY paid_at, id`, [String(userId)]);
      return rows.map(orderRow);
    },
    /**
     * A paid order that can no longer be applied gives its money back: in one statement it turns `refunded` and its total goes back
     * to the balance with a `refund` entry. It is not new money, so the 12-month clock is not restarted. Null when the order was
     * applied meanwhile or is not paid. A refund and a start can never both happen because each needs the order paid and unapplied
     * in its own statement, and the start claims (locks and marks) the order in the same statement that writes the subscription.
     */
    async refundOrder(orderId) {
      const rows = await q(
        `WITH o AS (
           UPDATE billing_orders SET status = 'refunded' WHERE id = $1 AND status = 'paid' AND applied_at IS NULL AND user_id IS NOT NULL RETURNING id, user_id, total_vnd
         ), b AS (
           INSERT INTO balances (user_id, vnd) SELECT user_id, total_vnd FROM o
           ON CONFLICT (user_id) DO UPDATE
             SET vnd = balances.vnd + EXCLUDED.vnd,
                 last_topup_at = CASE WHEN balances.vnd = 0 THEN NULL ELSE balances.last_topup_at END,
                 updated_at = NOW()
           RETURNING user_id
         ), e AS (
           INSERT INTO balance_entries (user_id, kind, delta_vnd, ref, note) SELECT o.user_id, 'refund', o.total_vnd, o.id, 'the order could not be applied' FROM o JOIN b ON b.user_id = o.user_id
         )
         SELECT * FROM o`,
        [String(orderId)],
      );
      return rows[0] ? { id: rows[0].id, userId: rows[0].user_id, totalVnd: Number(rows[0].total_vnd) } : null;
    },
    /** Close an account's other pending plan orders: one open plan QR at a time. */
    async cancelPendingPlanOrders(userId, exceptId = null) {
      return (await q(`UPDATE billing_orders SET status = 'cancelled' WHERE user_id = $1 AND kind = 'plan' AND status = 'pending' AND ($2::text IS NULL OR id <> $2) RETURNING id`, [String(userId), exceptId])).length;
    },
    /** Active or grace subscriptions whose period ends within 3 days of `now` (or has ended): the ones the daily work looks at. */
    async listSubscriptionsToWork(now) {
      const rows = await q(`SELECT * FROM subscriptions WHERE status IN ('active', 'grace') AND period_end <= $1::timestamptz + INTERVAL '3 days' ORDER BY period_end`, [now]);
      return rows.map(subscriptionRow);
    },

    /** Accounts that hold a plan (active or grace): the ones a day of storage past the plan is charged to (billing/meter.js). */
    async listSubscribedUserIds() {
      return (await q(`SELECT user_id FROM subscriptions WHERE status IN ('active', 'grace') ORDER BY user_id`)).map((r) => r.user_id);
    },

    /** How many plans are in force, by plan: what the free keys are set aside for before the even split (freeShares.js). */
    async countLivePlans() {
      const rows = await q(`SELECT plan, COUNT(*)::int AS n FROM subscriptions WHERE status IN ('active', 'grace') GROUP BY plan`);
      return Object.fromEntries(rows.map((r) => [r.plan, Number(r.n)]));
    },

    async getBillingProfile(userId) {
      const r = (await q('SELECT sealed, low_balance_vnd, low_alert_sent_at FROM billing_profiles WHERE user_id = $1', [String(userId)]))[0];
      return r ? { sealed: r.sealed ?? null, lowBalanceVnd: r.low_balance_vnd == null ? null : Number(r.low_balance_vnd), lowAlertSentAt: asDate(r.low_alert_sent_at) } : null;
    },
    async setBillingProfile(userId, sealed) {
      await q(
        `INSERT INTO billing_profiles (user_id, sealed) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET sealed = EXCLUDED.sealed, updated_at = NOW()`,
        [String(userId), sealed],
      );
    },
    async setLowBalance(userId, vnd) {
      await q(
        `INSERT INTO billing_profiles (user_id, low_balance_vnd) VALUES ($1, $2::bigint)
         ON CONFLICT (user_id) DO UPDATE SET low_balance_vnd = EXCLUDED.low_balance_vnd, updated_at = NOW()`,
        [String(userId), vnd == null ? null : wholeVnd(vnd)],
      );
    },
    async markLowAlert(userId, at) {
      await q(
        `INSERT INTO billing_profiles (user_id, low_alert_sent_at) VALUES ($1, $2::timestamptz)
         ON CONFLICT (user_id) DO UPDATE SET low_alert_sent_at = EXCLUDED.low_alert_sent_at, updated_at = NOW()`,
        [String(userId), at ?? null],
      );
    },

    /** A promo code (stored upper case). A code that exists already is `{ code: 'duplicate' }`. */
    async createPromo({ code, creditVnd, maxUses, expiresAt = null, createdBy = null }) {
      const rows = await q(
        `INSERT INTO promo_codes (code, credit_vnd, max_uses, expires_at, created_by) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (code) DO NOTHING RETURNING *`,
        [String(code).trim().toUpperCase(), wholeVnd(creditVnd), Math.round(maxUses), expiresAt, createdBy],
      );
      if (!rows[0]) throw Object.assign(new Error('That code already exists.'), { code: 'duplicate' });
      return promoRow(rows[0]);
    },
    async listPromos() {
      return (await q('SELECT * FROM promo_codes ORDER BY created_at DESC, code')).map(promoRow);
    },
    async disablePromo(code) {
      return (await q('UPDATE promo_codes SET active = FALSE WHERE code = $1 RETURNING code', [String(code).trim().toUpperCase()])).length > 0;
    },
    /**
     * One statement: the use is counted only while the code is active, unexpired and below
     * max_uses (the row is locked, so eleven at once on a ten-use code credit ten), the
     * redemption is recorded and the balance credited with a `promo` entry. The redemption's
     * primary key (code, user) is what refuses a second use by one account: it fails the
     * whole statement, so nothing is counted or credited. Returns the đồng credited, or null.
     */
    async redeemPromo(code, userId, now) {
      try {
        const rows = await q(
          `WITH p AS (
             UPDATE promo_codes SET used = used + 1
              WHERE code = $1 AND active AND (expires_at IS NULL OR expires_at > $3::timestamptz) AND used < max_uses
             RETURNING code, credit_vnd
           ), r AS (
             INSERT INTO promo_redemptions (code, user_id) SELECT p.code, $2::text FROM p RETURNING code
           ), b AS (
             INSERT INTO balances (user_id, vnd) SELECT $2::text, p.credit_vnd FROM p JOIN r ON r.code = p.code
             ON CONFLICT (user_id) DO UPDATE
               SET vnd = balances.vnd + EXCLUDED.vnd,
                   last_topup_at = CASE WHEN balances.vnd = 0 THEN NULL ELSE balances.last_topup_at END,
                   updated_at = NOW()
             RETURNING user_id
           ), e AS (
             INSERT INTO balance_entries (user_id, kind, delta_vnd, ref) SELECT b.user_id, 'promo', p.credit_vnd, p.code FROM p, b
           )
           SELECT p.credit_vnd FROM p JOIN r ON r.code = p.code`,
          [String(code).trim().toUpperCase(), String(userId), now],
        );
        return rows[0] ? Number(rows[0].credit_vnd) : null;
      } catch (err) {
        if (err?.code === '23505') return null;
        throw err;
      }
    },

    /** A receipt, numbered SZR-<Vietnamese year>-<6 digits> from a sequence (gaps are possible, repeats are not). */
    async createReceipt({ userId = null, transferId = null, orderId = null, amountVnd, lines, buyerSealed = null }) {
      const rows = await q(
        `INSERT INTO receipts (number, user_id, transfer_id, order_id, amount_vnd, lines, buyer_sealed)
         SELECT 'SZR-' || $1::text || '-' || lpad(n.v::text, GREATEST(6, length(n.v::text)), '0'), $2::text, $3::bigint, $4::text, $5::bigint, $6::jsonb, $7::text
           FROM (SELECT nextval('receipt_seq') AS v) n
         RETURNING number`,
        [vnDay(new Date()).slice(0, 4), userId, transferId, orderId, wholeVnd(amountVnd), toJson(lines ?? []), buyerSealed],
      );
      return { number: rows[0].number };
    },
    async getReceipt(number) {
      return receiptRow((await q('SELECT * FROM receipts WHERE number = $1', [String(number)]))[0]);
    },
    async listReceipts(userId) {
      return (await q('SELECT * FROM receipts WHERE user_id = $1 ORDER BY issued_at DESC, number DESC', [String(userId)])).map(receiptRow);
    },

    async saveEinvoice({ orderId, referenceCode, trackingCode = null, status, error = null }) {
      const rows = await q(
        `INSERT INTO einvoices (order_id, reference_code, tracking_code, status, error) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (order_id) DO UPDATE SET tracking_code = EXCLUDED.tracking_code, status = EXCLUDED.status, error = EXCLUDED.error, updated_at = NOW()
         RETURNING *`,
        [orderId, referenceCode, trackingCode, status, error ? String(error).slice(0, 300) : null],
      );
      return einvoiceRow(rows[0]);
    },
    async getEinvoice(orderId) {
      return einvoiceRow((await q('SELECT * FROM einvoices WHERE order_id = $1', [String(orderId)]))[0]);
    },
    /**
     * E-invoices not yet finished (any status but `issued` or `failed`), the one asked about longest ago first, with the date their
     * order was paid. Capped, because the daily step asks about at most that many in a run.
     */
    async listEinvoicesPending(limit = 50) {
      return (await q(
        `SELECT e.*, o.paid_at FROM einvoices e LEFT JOIN billing_orders o ON o.id = e.order_id
          WHERE e.status NOT IN ('issued', 'failed') ORDER BY e.updated_at, e.order_id LIMIT $1`,
        [Math.max(0, Math.trunc(limit))],
      )).map(einvoiceRow);
    },
    /**
     * Orders that money paid (a real transfer, not play money) since `since` and that have no e-invoice row yet, oldest first.
     * `amountVnd` is what the first such transfer brought; a top-up is invoiced for that, a plan for its price.
     */
    async listOrdersToInvoice({ since, limit = 50 }) {
      return (await q(
        `${INVOICE_SOURCE} WHERE o.status = 'paid' AND NOT o.simulated AND o.paid_at >= $1::timestamptz
            AND NOT EXISTS (SELECT 1 FROM einvoices e WHERE e.order_id = o.id)
            AND EXISTS (SELECT 1 FROM sepay_transfers t WHERE t.order_id = o.id AND t.via <> 'simulated' AND t.outcome IN ('applied', 'over', 'topup'))
          ORDER BY o.paid_at, o.id LIMIT $2`,
        [since, Math.max(0, Math.trunc(limit))],
      )).map(invoiceSourceRow);
    },
    /** One order as the e-invoice is built from it (to retry an invoice that was refused), or null. */
    async invoiceSource(orderId) {
      return invoiceSourceRow((await q(`${INVOICE_SOURCE} WHERE o.id = $1`, [String(orderId)]))[0]);
    },

    /**
     * What each account's files weigh, for many accounts in one query: the same rule as
     * bytesOfUser (a file that stays on the cloud computer, origin 'machine', has no bytes
     * here), plus the kept earlier copies. A Map of user id to bytes; an account with no
     * files is 0.
     */
    // What is billed is what is kept (review, M-1): a direct upload still in flight (schema 54) is
    // left out here, though bytesOfUser counts it against the account's room.
    async storageBytesByUser(userIds) {
      const ids = [...new Set((userIds || []).map(String))];
      const sizes = new Map(ids.map((id) => [id, 0]));
      if (!ids.length) return sizes;
      const rows = await q(
        `SELECT u.id,
                (SELECT COALESCE(SUM(a.bytes), 0) FROM attachments a WHERE a.user_id = u.id AND a.origin <> 'machine' AND a.pending_until IS NULL)
              + (SELECT COALESCE(SUM(v.bytes), 0) FROM attachment_versions v WHERE v.user_id = u.id) AS n
           FROM unnest($1::text[]) AS u(id)`,
        [ids],
      );
      for (const r of rows) sizes.set(r.id, Number(r.n) || 0);
      return sizes;
    },

    /**
     * The owner's money figures since `since` (Task 7 renders them). Simulated money (preview's "simulate a transfer") is in none
     * of them: a ledger entry carries no flag, so an entry is left out when the transfer it refers to was simulated (a top-up or an
     * assignment), or when its order was (a plan, a refund) - an order counts as simulated when it is flagged or any of its transfers was.
     *   entries          { [kind]: { inVnd, outVnd } } - sums of positive and of negative ledger entries per kind
     *   paidOrdersVnd    total_vnd of real orders paid since then
     *   orders           { pending, paid, expired, cancelled, refunded } counts of real orders (all time)
     *   balancesHeldVnd  what the deployment owes in service: each account's real ledger (simulated entries left out), never below 0 and
     *                    never more than the balance the account really holds (spending of simulated money lowers the balance, not that ledger)
     *   accounts         how many accounts hold real money
     *   databaseBytes    pg_database_size, or null where the role may not ask
     */
    async billingAdminFigures(since) {
      const simulatedOrder = `(o.simulated OR EXISTS (SELECT 1 FROM sepay_transfers t WHERE t.order_id = o.id AND t.via = 'simulated'))`;
      const simulatedEntry = `(
        (e.kind IN ('topup', 'assign') AND EXISTS (SELECT 1 FROM sepay_transfers t WHERE t.id::text = e.ref AND t.via = 'simulated'))
        OR (e.kind IN ('plan', 'refund') AND EXISTS (SELECT 1 FROM billing_orders o WHERE o.id = e.ref AND ${simulatedOrder}))
      )`;
      const [kinds, paid, counts, held, size, einvoicesFailed, teamInterest] = await Promise.all([
        q(
          `SELECT e.kind, COALESCE(SUM(e.delta_vnd) FILTER (WHERE e.delta_vnd > 0), 0) AS in_vnd, COALESCE(-SUM(e.delta_vnd) FILTER (WHERE e.delta_vnd < 0), 0) AS out_vnd
             FROM balance_entries e WHERE e.created_at >= $1::timestamptz AND NOT ${simulatedEntry} GROUP BY e.kind`,
          [since],
        ),
        q(`SELECT COALESCE(SUM(o.total_vnd), 0) AS n FROM billing_orders o WHERE o.status = 'paid' AND NOT ${simulatedOrder} AND o.paid_at >= $1::timestamptz`, [since]),
        q(`SELECT o.status, COUNT(*) AS n FROM billing_orders o WHERE NOT ${simulatedOrder} GROUP BY o.status`),
        q(`SELECT COALESCE(SUM(h), 0) AS total, COUNT(*) FILTER (WHERE h > 0) AS accounts
             FROM (SELECT LEAST(GREATEST(0, x.s), COALESCE(b.vnd, 0)) AS h
                     FROM (SELECT e.user_id, SUM(e.delta_vnd) AS s FROM balance_entries e WHERE e.user_id IS NOT NULL AND NOT ${simulatedEntry} GROUP BY e.user_id) x
                     LEFT JOIN balances b ON b.user_id = x.user_id) y`),
        q('SELECT pg_database_size(current_database()) AS n').catch(() => []),
        q("SELECT COUNT(*) AS n FROM einvoices WHERE status = 'failed'"),
        q("SELECT COUNT(*) AS n FROM user_settings WHERE key = 'prefs' AND value ->> 'teamInterest' IS NOT NULL"),
      ]);
      const entries = {};
      for (const r of kinds) entries[r.kind] = { inVnd: Number(r.in_vnd), outVnd: Number(r.out_vnd) };
      for (const kind of ['topup', 'plan', 'usage', 'promo', 'assign', 'expire', 'forfeit', 'adjust', 'refund']) entries[kind] ??= { inVnd: 0, outVnd: 0 };
      const orders = { pending: 0, paid: 0, expired: 0, cancelled: 0, refunded: 0 };
      for (const r of counts) orders[r.status] = Number(r.n);
      return {
        since, entries, orders,
        paidOrdersVnd: Number(paid[0].n),
        balancesHeldVnd: Number(held[0].total),
        accounts: Number(held[0].accounts),
        databaseBytes: size[0] ? Number(size[0].n) : null,
        // E-invoices given up on (unsettled 7 days after the payment): the owner has to see to these with SePay.
        einvoicesFailed: Number(einvoicesFailed[0].n),
        // Accounts that pressed "tell me when Team opens" on the plans sheet.
        teamInterest: Number(teamInterest[0].n),
      };
    },
    /**
     * Keeps, once, that an account wants to hear when the Team plan opens. In one statement so two presses cannot race: a
     * date already there is left as it was. Returns whether this call was the one that stored it.
     */
    async markTeamInterest(userId, at) {
      const rows = await q(
        `INSERT INTO user_settings (user_id, key, value) VALUES ($1, 'prefs', $2)
         ON CONFLICT (user_id, key) DO UPDATE SET value = COALESCE(user_settings.value, '{}'::jsonb) || EXCLUDED.value
           WHERE COALESCE(user_settings.value, '{}'::jsonb) ->> 'teamInterest' IS NULL
         RETURNING 1 AS stored`,
        [userId, toJson({ teamInterest: new Date(at).toISOString() })],
      );
      return rows.length > 0;
    },
    /** Accounts that asked for a low-balance email: the threshold, when the last one went, and the balance now. */
    async listLowBalanceAccounts(limit = 5000) {
      const rows = await q(
        `SELECT p.user_id, p.low_balance_vnd, p.low_alert_sent_at, COALESCE(b.vnd, 0) AS vnd
           FROM billing_profiles p LEFT JOIN balances b ON b.user_id = p.user_id
          WHERE p.low_balance_vnd IS NOT NULL ORDER BY p.user_id LIMIT $1`,
        [Math.max(1, Math.min(10_000, Number(limit) || 5000))],
      );
      return rows.map((r) => ({ userId: r.user_id, lowBalanceVnd: Number(r.low_balance_vnd), lowAlertSentAt: asDate(r.low_alert_sent_at), balanceVnd: Number(r.vnd) }));
    },
    /** Balances that expire (12 months after the last top-up) after `from` and by `to`: the ones to warn. */
    async listBalancesExpiringBetween(from, to, limit = 5000) {
      const rows = await q(
        `SELECT user_id, vnd, last_topup_at, last_topup_at + INTERVAL '12 months' AS expires_at FROM balances
          WHERE vnd > 0 AND last_topup_at IS NOT NULL
            AND last_topup_at + INTERVAL '12 months' > $1::timestamptz AND last_topup_at + INTERVAL '12 months' <= $2::timestamptz
          ORDER BY last_topup_at LIMIT $3`,
        [from, to, Math.max(1, Math.min(10_000, Number(limit) || 5000))],
      );
      return rows.map((r) => ({ userId: r.user_id, vnd: Number(r.vnd), lastTopupAt: asDate(r.last_topup_at), expiresAt: asDate(r.expires_at) }));
    },

    /** A wait a bot parks until its next run (spec C.2): refused (null) past `max` open ones, or for a bot not this account's. */
    async addBotWait(userId, { id, botId, messageId = null, request, note, max = 20 }) {
      const rows = await q(
        `INSERT INTO bot_waits (id, user_id, bot_id, message_id, request, note)
         SELECT $1, $2, $3, $4, $5, $6
          WHERE EXISTS (SELECT 1 FROM bots WHERE user_id = $2 AND id = $3)
            AND (SELECT COUNT(*) FROM bot_waits WHERE user_id = $2 AND bot_id = $3 AND closed_at IS NULL) < $7
         RETURNING *`,
        [id, userId, String(botId ?? ''), messageId, request, note, max],
      );
      return rows[0] ?? null;
    },
    /** A bot's open waits, oldest first; or with `botId` null, every open one of the account. */
    async listBotWaits(userId, botId = null) {
      if (botId) return q('SELECT * FROM bot_waits WHERE user_id = $1 AND bot_id = $2 AND closed_at IS NULL ORDER BY created_at, id', [userId, String(botId)]);
      return q('SELECT * FROM bot_waits WHERE user_id = $1 AND closed_at IS NULL ORDER BY created_at, id', [userId]);
    },
    /** Close one: by the bot it belongs to (`botId`), or by the person (no `botId`). */
    async closeBotWait(userId, id, { botId = null, outcome = null } = {}) {
      const rows = await q(
        `UPDATE bot_waits SET closed_at = NOW(), outcome = $4
          WHERE user_id = $1 AND id = $2 AND closed_at IS NULL AND ($3::text IS NULL OR bot_id = $3)
         RETURNING *`,
        [userId, String(id ?? ''), botId, outcome ? String(outcome).slice(0, 500) : null],
      );
      return rows[0] ?? null;
    },

    async getTelegramInbound(userId) {
      const rows = await q('SELECT * FROM telegram_inbound WHERE user_id = $1', [userId]);
      return rows[0] ?? null;
    },
    async findTelegramInbound(pathHash) {
      const rows = await q('SELECT * FROM telegram_inbound WHERE path_hash = $1', [String(pathHash ?? '')]);
      return rows[0] ?? null;
    },
    /** Write the account's Telegram-to-Chief settings; only the keys given change. */
    async saveTelegramInbound(userId, patch) {
      const now = await this.getTelegramInbound(userId);
      const row = { path_hash: '', token_hash: '', start_code: null, allowed_ids: [], bot_username: null, enabled: false, ...(now || {}), ...patch };
      const rows = await q(
        `INSERT INTO telegram_inbound (user_id, path_hash, token_hash, start_code, allowed_ids, bot_username, enabled, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, NOW())
         ON CONFLICT (user_id) DO UPDATE SET path_hash = EXCLUDED.path_hash, token_hash = EXCLUDED.token_hash, start_code = EXCLUDED.start_code,
           allowed_ids = EXCLUDED.allowed_ids, bot_username = EXCLUDED.bot_username, enabled = EXCLUDED.enabled, updated_at = NOW()
         RETURNING *`,
        [userId, row.path_hash, row.token_hash, row.start_code, JSON.stringify(row.allowed_ids || []), row.bot_username, !!row.enabled],
      );
      return rows[0] ?? null;
    },

    /** Something to send (spec C.3). The id is made of what it is, so the same part of the same answer is queued once. */
    async enqueueOutbox({ id, userId, channel, text }) {
      const rows = await q(
        `INSERT INTO outbox (id, user_id, channel, text) VALUES ($1, $2, $3::jsonb, $4)
         ON CONFLICT (id) DO NOTHING RETURNING *`,
        [id, userId, JSON.stringify(channel), String(text)],
      );
      if (rows[0]) return rows[0];
      return this.getOutbox(id);
    },
    async getOutbox(id) {
      const rows = await q('SELECT * FROM outbox WHERE id = $1', [String(id ?? '')]);
      return rows[0] ?? null;
    },
    /**
     * Take what is due to send. The claim moves `due_at` two minutes on, so a second
     * sender (the heartbeat beside a request) does not take the same row while the first
     * is still sending it.
     */
    async claimOutbox({ userId = null, ids = null, limit = 20 } = {}) {
      return q(
        `UPDATE outbox SET due_at = NOW() + INTERVAL '2 minutes'
          WHERE id IN (SELECT id FROM outbox
                        WHERE status = 'pending' AND due_at <= NOW()
                          AND ($1::text IS NULL OR user_id = $1)
                          AND ($2::text[] IS NULL OR id = ANY($2::text[]))
                        ORDER BY created_at LIMIT $3
                        FOR UPDATE SKIP LOCKED)
        RETURNING *`,
        [userId, ids, limit],
      );
    },
    async markOutboxSent(id, providerId) {
      await q("UPDATE outbox SET status = 'sent', provider_id = $2, sent_at = NOW(), reason = NULL WHERE id = $1", [id, String(providerId ?? '')]);
    },
    async markOutboxDropped(id, reason) {
      await q("UPDATE outbox SET status = 'dropped', reason = $2 WHERE id = $1", [id, String(reason ?? '').slice(0, 300)]);
    },
    async retryOutbox(id, { attempts, dueAt, reason }) {
      await q('UPDATE outbox SET attempts = $2, due_at = $3::timestamptz, reason = $4 WHERE id = $1', [id, attempts, new Date(dueAt).toISOString(), String(reason ?? '').slice(0, 300)]);
    },
    /** The bins of spec C: receipts after 7 days, closed waits after 30, the sent or dropped outbox after 7. */
    async pruneTriggers() {
      await q("DELETE FROM hook_receipts WHERE at < NOW() - INTERVAL '7 days'");
      await q("DELETE FROM bot_waits WHERE closed_at IS NOT NULL AND closed_at < NOW() - INTERVAL '30 days'");
      await q("DELETE FROM outbox WHERE status <> 'pending' AND created_at < NOW() - INTERVAL '7 days'");
    },

    /** The person has read a conversation to its end (the Bot page's unread mark, schema 46). */
    async markChatRead(userId, chatId) {
      const rows = await q(
        `UPDATE chats c SET read_seq = GREATEST(COALESCE(c.read_seq, -1), COALESCE((SELECT MAX(m.seq) FROM messages m WHERE m.chat_id = c.id), -1))
          WHERE c.user_id = $1 AND c.id = $2 RETURNING c.id`,
        [userId, String(chatId ?? '')],
      );
      return rows.length > 0;
    },
    /**
     * What waits for the person on the Bot page (spec B.2), as rows the route words:
     * `waiting` — a bot's own chat whose newest message is a step that stopped for a yes
     * or a question (not while a run holds it); `asks` — a group whose newest question
     * to the person (`ask_person`) has no line from them after it.
     */
    async botAttention(userId, { staleMs = RUN_LEASE_STALE_MS } = {}) {
      const [waiting, asks] = await Promise.all([
        q(
          `SELECT c.id AS chat_id, c.bot_id, last.content->'toolCalls' AS tool_calls, last.content->'held' AS held
             FROM chats c
             JOIN LATERAL (SELECT m.role, m.content FROM messages m WHERE m.chat_id = c.id ORDER BY m.seq DESC LIMIT 1) last ON TRUE
            WHERE c.user_id = $1 AND c.bot_id IS NOT NULL AND c.bot_group_id IS NULL AND NOT c.incognito
              AND last.role = 'assistant' AND jsonb_typeof(last.content->'toolCalls') = 'array'
              AND jsonb_array_length(last.content->'toolCalls') > 0
              AND (c.run_lock_by IS NULL OR c.run_lock_at <= NOW() - ($2 || ' milliseconds')::interval)`,
          [userId, String(staleMs)],
        ),
        q(
          `SELECT c.bot_group_id AS group_id, a.id AS message_id, a.content->>'bot' AS bot, a.content->>'text' AS text
             FROM chats c
             JOIN LATERAL (SELECT m.id, m.seq, m.content FROM messages m
                            WHERE m.chat_id = c.id AND m.role = 'assistant' AND m.content->>'ask' = 'true'
                            ORDER BY m.seq DESC LIMIT 1) a ON TRUE
            WHERE c.user_id = $1 AND c.bot_group_id IS NOT NULL AND c.bot_id IS NULL AND NOT c.incognito
              AND NOT EXISTS (SELECT 1 FROM messages p
                               WHERE p.chat_id = c.id AND p.role = 'user' AND p.seq > a.seq
                                 AND p.content->>'notice' IS NULL AND COALESCE(p.content->>'origin', '') <> 'task')`,
          [userId],
        ),
      ]);
      return { waiting, asks };
    },
    /** The tasks of the account's bots and groups, for the Bot page's list of what failed. */
    async listTeamTasks(userId) {
      return q('SELECT * FROM scheduled_tasks WHERE user_id = $1 AND (bot_id IS NOT NULL OR bot_group_id IS NOT NULL) ORDER BY next_run_at', [userId]);
    },
    /**
     * Every bot and group memory entry the account holds, the versions a bot or a review
     * replaced included, with whose it is and where each was saved — for the account's
     * export (Decree 13/2023: what is kept about a person, they can see). What the person
     * deleted is not kept, so it is not here.
     */
    async exportBotMemory(userId) {
      return q(
        `SELECT m.id, m.text, m.source, m.created_at, m.valid_from, m.invalid_at, m.closed_by, m.pinned,
                COALESCE(m.chain_id, m.id) AS chain_id, m.chat_id, m.message_seq, m.outside_from,
                b.name AS bot_name, g.name AS group_name
           FROM bot_memory m
           LEFT JOIN bots b ON b.id = m.bot_id AND b.user_id = m.user_id
           LEFT JOIN bot_groups g ON g.id = m.group_id AND g.user_id = m.user_id
          WHERE m.user_id = $1 AND m.deleted_at IS NULL
          ORDER BY COALESCE(m.chain_id, m.id), m.created_at, m.id`,
        [userId],
      );
    },
    /** A duplicate's memory: every kept entry of one bot copied to another of the same account. */
    async copyBotMemory(userId, fromBotId, toBotId) {
      const rows = await q(
        `INSERT INTO bot_memory (id, user_id, bot_id, text, source, created_at, pinned, pinned_by, text_folded)
         SELECT gen_random_uuid()::text, m.user_id, $3, m.text, m.source, m.created_at, m.pinned, m.pinned_by, m.text_folded
           FROM bot_memory m
          WHERE m.user_id = $1 AND m.bot_id = $2 AND m.deleted_at IS NULL AND m.invalid_at IS NULL
            AND EXISTS (SELECT 1 FROM bots b WHERE b.user_id = $1 AND b.id = $3)
         RETURNING id`,
        [userId, String(fromBotId ?? ''), String(toBotId ?? '')],
      );
      return rows.length;
    },
    /** All the bots spent between two instants: the span before, for the Usage page's comparison. */
    async botUsageTotal(userId, { from, to }) {
      const rows = await q(
        `SELECT COALESCE(SUM(input_tokens + output_tokens), 0)::bigint AS tokens, COALESCE(SUM(cost_usd), 0) AS cost
           FROM usage_events
          WHERE user_id = $1 AND bot_id IS NOT NULL AND created_at >= $2::timestamptz AND created_at < $3::timestamptz`,
        [userId, new Date(from).toISOString(), new Date(to).toISOString()],
      );
      return { tokens: Number(rows[0]?.tokens || 0), cost: Number(rows[0]?.cost || 0) };
    },
    /**
     * One bot's spending, opened from its row on the Usage page (spec B.8): tokens by kind,
     * by model, by group it worked in, by who started the turn (`origin`), and by what made
     * the call (`role`: a turn, compaction, a memory review, an ask aside…).
     */
    async botUsageDetail(userId, botId, { from, to }) {
      const params = [userId, String(botId ?? ''), new Date(from).toISOString(), new Date(to).toISOString()];
      const where = 'u.user_id = $1 AND u.bot_id = $2 AND u.created_at >= $3::timestamptz AND u.created_at < $4::timestamptz';
      const [kinds, models, groups, origins, roles] = await Promise.all([
        q(
          `SELECT COALESCE(SUM(u.input_tokens - u.cache_read_tokens), 0)::bigint AS input, COALESCE(SUM(u.cache_read_tokens), 0)::bigint AS cached,
                  COALESCE(SUM(u.output_tokens), 0)::bigint AS output, COALESCE(SUM(u.reasoning_tokens), 0)::bigint AS reasoning
             FROM usage_events u WHERE ${where}`,
          params,
        ),
        q(`SELECT u.model, SUM(u.input_tokens + u.output_tokens)::bigint AS tokens, SUM(u.cost_usd) AS cost FROM usage_events u WHERE ${where} GROUP BY 1 ORDER BY 2 DESC LIMIT 12`, params),
        q(
          `SELECT c.bot_group_id AS group_id, SUM(u.input_tokens + u.output_tokens)::bigint AS tokens
             FROM usage_events u JOIN chats c ON c.id = u.chat_id AND c.user_id = u.user_id
            WHERE ${where} AND c.bot_group_id IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 12`,
          params,
        ),
        q(`SELECT COALESCE(u.origin, 'person') AS origin, SUM(u.input_tokens + u.output_tokens)::bigint AS tokens FROM usage_events u WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`, params),
        q(`SELECT u.role, SUM(u.input_tokens + u.output_tokens)::bigint AS tokens, SUM(u.cost_usd) AS cost FROM usage_events u WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`, params),
      ]);
      const num = (v) => Number(v || 0);
      const k = kinds[0] || {};
      return {
        kinds: { input: Math.max(0, num(k.input)), cached: num(k.cached), output: num(k.output), reasoning: num(k.reasoning) },
        models: models.map((r) => ({ model: r.model, tokens: num(r.tokens), cost: num(r.cost) })),
        groups: groups.map((r) => ({ groupId: r.group_id, tokens: num(r.tokens) })),
        origins: origins.map((r) => ({ origin: r.origin, tokens: num(r.tokens) })),
        roles: roles.map((r) => ({ role: r.role, tokens: num(r.tokens), cost: num(r.cost) })),
      };
    },
    /**
     * What the account's bots spent, by bucket, bot and model, between two
     * instants — the Bot settings' Usage page. Buckets are cut in the person's
     * own zone (`tz`, already checked against the zone database by the route).
     */
    async botUsage(userId, { from, to, unit = 'day', tz = 'UTC' }) {
      const step = ['hour', 'day', 'week', 'month'].includes(unit) ? unit : 'day';
      return q(
        `SELECT to_char(date_trunc('${step}', created_at AT TIME ZONE $4), 'YYYY-MM-DD"T"HH24:00') AS bucket,
                bot_id, model,
                SUM(input_tokens)::bigint      AS input_tokens,
                SUM(output_tokens)::bigint     AS output_tokens,
                SUM(cache_read_tokens)::bigint AS cache_read_tokens,
                SUM(cost_usd)                  AS cost,
                COUNT(*)::int                  AS calls
           FROM usage_events
          WHERE user_id = $1 AND bot_id IS NOT NULL AND created_at >= $2::timestamptz AND created_at < $3::timestamptz
          GROUP BY 1, 2, 3
          ORDER BY 1`,
        [userId, new Date(from).toISOString(), new Date(to).toISOString(), tz],
      );
    },

    // ── connectors ──────────────────────────────────────────────────
    async listConnectors(userId) {
      // Never the token itself — the browser has no use for it and every
      // reason not to have it.
      return q('SELECT service, account, created_at FROM connectors WHERE user_id = $1 ORDER BY service', [
        userId,
      ]);
    },
    async getConnector(userId, service) {
      const rows = await q('SELECT * FROM connectors WHERE user_id = $1 AND service = $2', [userId, service]);
      return rows[0] ?? null;
    },
    async saveConnector(userId, service, token, account) {
      await q(
        `INSERT INTO connectors (user_id, service, token, account) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, service) DO UPDATE SET token = EXCLUDED.token, account = EXCLUDED.account`,
        [userId, service, token, account ?? null],
      );
    },
    async deleteConnector(userId, service) {
      await q('DELETE FROM connectors WHERE user_id = $1 AND service = $2', [userId, service]);
    },

    // ── shared model library ────────────────────────────────────────
    /**
     * Upsert a batch from the daily refresh. `added_by` and `created_at` are
     * preserved so "who first added this" and the original discovery date
     * survive every refresh.
     */
    /**
     * The whole catalogue in a handful of statements, not one per model.
     *
     * This was a loop issuing one INSERT per model. The daily OpenRouter
     * refresh carries the entire library — several hundred to well over a
     * thousand rows — and on Neon each one is its own HTTP round trip inside a
     * cron route that shares the 300-second function ceiling. At 40ms a trip
     * that is 40 seconds of pure latency; at 150ms it does not finish at all,
     * and the library silently stops being refreshed.
     *
     * Batched with `unnest` at 200 rows a statement: a thousand round trips
     * becomes five. Chunked rather than sent whole so a very large catalogue
     * cannot approach the parameter or payload limits.
     */
    async upsertModels(models) {
      const BATCH = 200;
      for (let i = 0; i < models.length; i += BATCH) {
        const slice = models.slice(i, i + BATCH);
        await q(
          `INSERT INTO shared_models
             (id, provider, model, family, label, description, context,
              price_in, price_out, is_free, released_at, added_by, vision,
              max_output, expires_at, reasoning, hears, watches, efforts, reasoning_mandatory, price_over, refreshed_at)
           SELECT *, NOW() FROM unnest(
             $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
             $7::bigint[], $8::double precision[], $9::double precision[],
             $10::boolean[], $11::timestamptz[], $12::text[], $13::boolean[], $14::int[],
             $15::timestamptz[], $16::boolean[], $17::boolean[], $18::boolean[],
             $19::text[], $20::boolean[], $21::text[]
           )
           ON CONFLICT (id) DO UPDATE SET
             provider    = EXCLUDED.provider,
             model       = EXCLUDED.model,
             family      = EXCLUDED.family,
             label       = EXCLUDED.label,
             description = EXCLUDED.description,
             context     = EXCLUDED.context,
             price_in    = EXCLUDED.price_in,
             price_out   = EXCLUDED.price_out,
             is_free     = EXCLUDED.is_free,
             released_at = EXCLUDED.released_at,
             vision      = EXCLUDED.vision,
             max_output  = EXCLUDED.max_output,
             expires_at  = EXCLUDED.expires_at,
             reasoning   = EXCLUDED.reasoning,
             hears       = EXCLUDED.hears,
             watches     = EXCLUDED.watches,
             efforts     = EXCLUDED.efforts,
             reasoning_mandatory = EXCLUDED.reasoning_mandatory,
             price_over  = EXCLUDED.price_over,
             refreshed_at = NOW()`,
          [
            slice.map((m) => m.id),
            slice.map((m) => m.provider),
            slice.map((m) => m.model),
            slice.map((m) => m.family),
            slice.map((m) => m.label),
            slice.map((m) => m.description ?? null),
            slice.map((m) => m.context ?? null),
            slice.map((m) => m.priceIn ?? null),
            slice.map((m) => m.priceOut ?? null),
            slice.map((m) => !!m.isFree),
            slice.map((m) => m.releasedAt ?? null),
            slice.map((m) => m.addedBy ?? null),
            slice.map((m) => !!m.vision),
            slice.map((m) => m.maxOutput ?? null),
            slice.map((m) => m.expiresAt ?? null),
            // Null is a real answer — the source did not say — and is kept.
            slice.map((m) => (m.reasoning == null ? null : !!m.reasoning)),
            slice.map((m) => !!m.hears),
            slice.map((m) => !!m.watches),
            // Null is "not said"; '' is "no levels"; 'any' every level (models.js `effortsOf`).
            slice.map((m) => (m.efforts == null ? null : String(m.efforts))),
            slice.map((m) => (m.reasoningMandatory == null ? null : !!m.reasoningMandatory)),
            slice.map((m) => (m.priceOver?.length ? JSON.stringify(m.priceOver) : null)),
          ],
        );
      }
      return models.length;
    },

    /**
     * Search and filter the library. Sorting defaults to newest-first by the
     * vendor's release date, which is what people actually want when scanning
     * for something new to try.
     */
    async listSharedModels({ query, family, tier, sort = 'new', limit = 300, provider, without = [] } = {}) {
      // A model past its end date is gone, whatever the last refresh said —
      // see shared_models.expires_at.
      const where = ['(expires_at IS NULL OR expires_at > NOW())'];
      const values = [];

      // Filtered at the database, not on the client, so the row limit cannot
      // hide a whole provider: with two aggregators the newest models are mostly
      // one of them, and the other never reached a client-side filter.
      if (provider && provider !== 'all') {
        values.push(provider);
        where.push(`provider = $${values.length}`);
      }
      if (without.length) {
        values.push(without);
        where.push(`NOT (provider = ANY($${values.length}::text[]))`);
      }
      if (query) {
        values.push(`%${String(query).toLowerCase()}%`);
        where.push(`(LOWER(id) LIKE $${values.length} OR LOWER(label) LIKE $${values.length}
                     OR LOWER(COALESCE(description, '')) LIKE $${values.length})`);
      }
      if (family && family !== 'all') {
        values.push(family);
        where.push(`family = $${values.length}`);
      }
      if (tier === 'free') where.push('is_free = TRUE');
      else if (tier === 'paid') where.push('is_free = FALSE');

      const order =
        {
          new: 'released_at DESC NULLS LAST, created_at DESC',
          old: 'released_at ASC NULLS LAST, created_at ASC',
          name: 'label ASC',
          cheap: 'is_free DESC, price_in ASC NULLS LAST',
          context: 'context DESC NULLS LAST',
        }[sort] || 'released_at DESC NULLS LAST';

      values.push(Math.min(Number(limit) || 300, 1000));
      return q(
        `SELECT * FROM shared_models
          ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY ${order}
          LIMIT $${values.length}`,
        values,
      );
    },

    // ── MCP servers ─────────────────────────────────────────────────
    //
    // Every one of these is scoped by user_id, and that is the whole security
    // story: a stdio server is a program that runs on the machine, so one account
    // being able to read or write another's row would be one account choosing what
    // another account executes.
    /**
     * What this account has plugged in, as short digests — for noticing, before
     * each step of a turn, that something was connected, switched or granted
     * (`connectionsSignature` in agent.js). Digests only: a server's config can
     * carry hundreds of tool schemas, and neither it nor a token leaves here. A
     * connector's token is digested because re-granting (Gmail added to Google)
     * stores a new one and changes nothing else.
     */
    async connectionDigests(userId) {
      return q(
        `SELECT 'mcp' AS kind, id AS key, name AS label, enabled, md5(config::text) AS digest
           FROM mcp_servers WHERE user_id = $1
         UNION ALL
         SELECT 'connector', service, COALESCE(account, ''), TRUE, md5(token)
           FROM connectors WHERE user_id = $1
         ORDER BY 1, 2`,
        [userId],
      );
    },
    async listMcpServers(userId) {
      return q('SELECT * FROM mcp_servers WHERE user_id = $1 ORDER BY created_at ASC', [userId]);
    },
    async getMcpServer(userId, id) {
      const rows = await q('SELECT * FROM mcp_servers WHERE user_id = $1 AND id = $2', [userId, id]);
      return rows[0] ?? null;
    },
    async saveResearchRun(userId, run) {
      const rows = await q(
        `INSERT INTO research_runs
           (id, user_id, chat_id, question, status, transcript, sources, report, tokens_in, tokens_out, completed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, NOW())
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status, transcript = EXCLUDED.transcript, sources = EXCLUDED.sources,
           report = EXCLUDED.report, tokens_in = EXCLUDED.tokens_in, tokens_out = EXCLUDED.tokens_out,
           completed_at = NOW()
         WHERE research_runs.user_id = $2
         RETURNING *`,
        [
          run.id,
          userId,
          run.chatId ?? null,
          run.question,
          run.status,
          toJson(run.transcript ?? []),
          toJson(run.sources ?? []),
          run.report ?? null,
          run.tokensIn ?? 0,
          run.tokensOut ?? 0,
        ],
      );
      // The `WHERE` above means a run id owned by another account matches
      // nothing and returns nothing, rather than being overwritten. Said out
      // loud, because a bare `rows[0]` going undefined is the kind of silence
      // that gets read as "the write worked" three call sites later.
      if (!rows[0]) throw new Error('That research run belongs to another account.');
      return rows[0];
    },
    async getResearchRun(userId, id) {
      const rows = await q('SELECT * FROM research_runs WHERE user_id = $1 AND id = $2', [userId, id]);
      return rows[0] ?? null;
    },
    // Every deep-research run the account keeps (90 days), for the export (PRV-029) —
    // not one from an incognito conversation, which is never part of the record (PRV-030),
    // nor one whose conversation is gone (PRV-032): only a run with no conversation, or
    // with an ordinary one that is still there.
    async exportResearchRuns(userId) {
      return q(
        `SELECT r.chat_id, r.question, r.status, r.transcript, r.sources, r.report, r.created_at, r.completed_at
           FROM research_runs r LEFT JOIN chats c ON c.id = r.chat_id AND c.user_id = r.user_id
          WHERE r.user_id = $1 AND (r.chat_id IS NULL OR c.incognito = false)
          ORDER BY r.created_at, r.id`,
        [userId],
      );
    },

    /**
     * The `WHERE` on the conflict is the ownership check, and it has to be here.
     *
     * `id` is client-supplied — `routes/mcp.js` takes `req.body?.id` and only
     * falls back to a fresh uuid — and the conflict target is the global primary
     * key. Without the predicate, posting somebody else's server id rewrote
     * their `name`, `config` and `enabled`, from any signed-in account. An MCP
     * config is a program that runs on that account's machine or a URL its agent
     * will trust, so this is not a settings scribble.
     *
     * A conflicting row owned by somebody else now matches nothing, so the
     * statement updates nothing and inserts nothing — and `getMcpServer` scopes
     * by `userId`, so it answers null. Turned into a refusal rather than left as
     * a null: the route would have done `saved.id` on it and returned a 500,
     * which reads as a bug in the app rather than as the boundary holding.
     */
    async saveMcpServer(userId, server) {
      await q(
        `INSERT INTO mcp_servers (id, user_id, name, config, enabled)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name, config = EXCLUDED.config, enabled = EXCLUDED.enabled
         WHERE mcp_servers.user_id = $2`,
        [server.id, userId, server.name, toJson(server.config ?? {}), server.enabled !== false],
      );
      const saved = await this.getMcpServer(userId, server.id);
      if (!saved) throw new Error('That server id belongs to another account.');
      return saved;
    },
    /**
     * Keep a cloud server's new tool list on its row, and change nothing else.
     *
     * The list comes back from a first call that can take minutes while `npx`
     * installs. Saving the whole row as it was read before that would bring back
     * a server removed meanwhile — stored environment and all — switch a disabled
     * one back on, or undo an edit. So: an update, never an insert; only
     * `config.tools`; and only while the rest of the config is still the one the
     * list came from.
     */
    async setMcpServerTools(userId, id, tools, { from }) {
      await q(
        `UPDATE mcp_servers SET config = jsonb_set(config, '{tools}', $3::jsonb)
          WHERE user_id = $1 AND id = $2 AND (config - 'tools') = ($4::jsonb - 'tools')`,
        [userId, id, toJson(tools ?? []), toJson(from ?? {})],
      );
    },
    /** The fingerprints of the tools the person approved on this server (registry.js `screenTools`). */
    async setMcpApproved(userId, id, approved) {
      await q(`UPDATE mcp_servers SET config = jsonb_set(config, '{approved}', $3::jsonb) WHERE user_id = $1 AND id = $2`, [userId, id, toJson(approved ?? {})]);
    },
    async setMcpServerEnabled(userId, id, enabled) {
      await q('UPDATE mcp_servers SET enabled = $3 WHERE user_id = $1 AND id = $2', [userId, id, !!enabled]);
      return this.getMcpServer(userId, id);
    },
    async deleteMcpServer(userId, id) {
      await q('DELETE FROM mcp_servers WHERE user_id = $1 AND id = $2', [userId, id]);
    },

    /**
     * An MCP server as checked once for everybody — `mcp_shared` in schema.sql.
     *
     * Not scoped to an account, and on purpose, like `shared_models`: a row is
     * what a program said about itself when started on a scratch machine that
     * belongs to nobody, keyed by its command and arguments — never by an
     * environment variable, which can hold a token. Each account still runs the
     * program on its own machine; only the description is shared.
     */
    async getSharedMcp(signature) {
      const rows = await q('SELECT * FROM mcp_shared WHERE signature = $1', [signature]);
      return rows[0] ?? null;
    },
    async saveSharedMcp(entry) {
      const rows = await q(
        `INSERT INTO mcp_shared (signature, transport, target, server, tools, uses, checked_at)
         VALUES ($1, $2, $3, $4, $5, 1, NOW())
         ON CONFLICT (signature) DO UPDATE SET server = EXCLUDED.server, tools = EXCLUDED.tools, checked_at = NOW()
         RETURNING *`,
        [entry.signature, entry.transport, String(entry.target || '').slice(0, 1000), toJson(entry.server ?? {}), toJson(entry.tools ?? [])],
      );
      return rows[0];
    },
    async noteSharedMcpUse(signature) {
      await q('UPDATE mcp_shared SET uses = uses + 1 WHERE signature = $1', [signature]);
    },

    async getSharedModel(id) {
      const rows = await q('SELECT * FROM shared_models WHERE id = $1', [id]);
      return rows[0] ?? null;
    },


    /** Drives the "is the library stale?" check and the freshness label. */
    /**
     * Forget the models a source has stopped listing.
     *
     * The library only ever grew. A model that OpenRouter withdrew — a stealth
     * preview ending, a free tier closing, a provider pulling a weight release —
     * kept its row for ever, kept appearing in the picker, and kept being picked;
     * and an account whose default model was one of them could not send anything
     * at all, because every request came back as the provider's own 404. The one
     * this was written for answered with a cheerful note explaining which model
     * it used to be, which the user saw, in red, instead of a reply.
     *
     * Scoped to one provider and driven by ids the caller has just seen, so
     * OrcaRouter being unreachable cannot empty OpenRouter's half of the library.
     * The caller must only call this for a source that actually answered — see
     * `refreshLibrary`, where a rejected source is skipped entirely.
     *
     * A model somebody added by hand goes too. `added_by` records who first
     * asked for it, not a promise to keep it after the provider stopped serving
     * it: a row that cannot answer is not an asset, and leaving it in place
     * leaves a picker entry whose only behaviour is to fail.
     *
     * @returns how many rows went.
     */
    async pruneMissingModels(provider, liveIds) {
      if (!provider || !Array.isArray(liveIds) || !liveIds.length) return 0;
      // A partial answer — a truncated page, a filtered listing — is not a mass
      // withdrawal. Removing more than a quarter of a provider's library at once
      // is refused, since the rows are shared by every account on the deployment.
      const [seen] = await q(
        `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE NOT (id = ANY($2::text[])))::int AS missing
           FROM shared_models WHERE provider = $1`,
        [provider, liveIds],
      );
      if (seen && seen.missing > 20 && seen.missing > seen.total * 0.25) return 0;
      const rows = await q(
        `DELETE FROM shared_models
          WHERE provider = $1 AND NOT (id = ANY($2::text[]))
      RETURNING id`,
        [provider, liveIds],
      );
      return rows.length;
    },

    async modelLibraryStatus() {
      const rows = await q(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE is_free AND (expires_at IS NULL OR expires_at > NOW()))::int AS free,
                COUNT(*) FILTER (WHERE provider = 'orcarouter' AND is_free AND context IS NULL AND model LIKE '%-free')::int AS sparse,
                MAX(refreshed_at) AS refreshed_at
           FROM shared_models`,
      );
      const r = rows[0] || {};
      // How many each provider has: the model browser draws no tab for one with none. And how many of them are free:
      // a guest's browser draws no tab for a provider with none it may pick (1.36.0, public/js/models.js).
      const counts = await q(`SELECT provider, COUNT(*)::int AS n, COUNT(*) FILTER (WHERE is_free)::int AS free FROM shared_models WHERE expires_at IS NULL OR expires_at > NOW() GROUP BY provider`);
      return {
        total: Number(r.total || 0),
        free: Number(r.free || 0),
        // OrcaRouter free models that know nothing but their price: see LIBRARY_SHAPE.
        sparse: Number(r.sparse || 0),
        refreshedAt: r.refreshed_at ?? null,
        byProvider: Object.fromEntries(counts.map((row) => [String(row.provider), Number(row.n || 0)])),
        freeByProvider: Object.fromEntries(counts.map((row) => [String(row.provider), Number(row.free || 0)])),
      };
    },

    /** Families present in the library, for the filter chips. */
    async modelFamilies() {
      return q(
        `SELECT family, COUNT(*)::int AS count, COUNT(*) FILTER (WHERE is_free)::int AS free
           FROM shared_models WHERE expires_at IS NULL OR expires_at > NOW()
          GROUP BY family ORDER BY COUNT(*) DESC`,
      );
    },

    // ── the live screen ─────────────────────────────────────────────
    // Deliberately leaves watched_at alone — a new frame must not clear the
    // record of someone watching, or the stream throttles itself to a stop.
    async putScreen(userId, { frame, meta }) {
      await q(
        `INSERT INTO screens (user_id, frame, meta, updated_at) VALUES ($1, $2, $3, NOW())
         ON CONFLICT (user_id) DO UPDATE SET frame = EXCLUDED.frame, meta = EXCLUDED.meta, updated_at = NOW()`,
        [userId, frame, toJson(meta ?? {})],
      );
    },
    async getScreen(userId) {
      const rows = await q('SELECT frame, meta, updated_at FROM screens WHERE user_id = $1', [userId]);
      return rows[0] ?? null;
    },
    /** Records that a browser is actually looking, so the worker can idle down. */
    async markWatching(userId) {
      await q(
        `INSERT INTO screens (user_id, watched_at, updated_at) VALUES ($1, NOW(), NOW())
         ON CONFLICT (user_id) DO UPDATE SET watched_at = NOW()`,
        [userId],
      );
    },
    async isWatched(userId, withinMs = 12_000) {
      const rows = await q(
        `SELECT watched_at > NOW() - ($2 || ' milliseconds')::interval AS watching
           FROM screens WHERE user_id = $1`,
        [userId, String(withinMs)],
      );
      return rows[0]?.watching === true;
    },
    /**
     * Drop the stored frame.
     *
     * A frame is a photograph of somebody's actual desktop, and the row was only
     * ever overwritten — so the last thing the assistant saw sat in the database
     * indefinitely after the sandbox closed and after they signed out. Signing
     * out, closing the sandbox and deleting the account all clear it now.
     */
    async clearScreen(userId) {
      await q('UPDATE screens SET frame = NULL, meta = $2 WHERE user_id = $1', [userId, '{}']);
    },

    /**
     * A statement as given, for the code that works below the store's methods — the
     * credential reseal and the cutover (secretsReseal.js, secretsCutover.js), and the move of
     * files to object storage with its compaction (blobs/move.js). Never from a route:
     * everything a request does goes through a method that scopes it to its account.
     */
    async rawQuery(text, params = []) {
      return q(text, params);
    },
    // ── throttling ──────────────────────────────────────────────────
    /**
     * Count one attempt against a bucket and say whether it is over the line.
     *
     * A single upsert does the whole job: an expired window is reset in the same
     * statement that increments it, so there is no read-then-write race between
     * two simultaneous guesses at the same password.
     */
    async hitRateLimit(bucket, limit, windowMs) {
      const rows = await q(
        `INSERT INTO rate_limits (bucket, count, expires_at)
         VALUES ($1, 1, NOW() + ($2 || ' milliseconds')::interval)
         ON CONFLICT (bucket) DO UPDATE SET
           count = CASE WHEN rate_limits.expires_at < NOW() THEN 1 ELSE rate_limits.count + 1 END,
           expires_at = CASE WHEN rate_limits.expires_at < NOW()
                             THEN NOW() + ($2 || ' milliseconds')::interval
                             ELSE rate_limits.expires_at END
      RETURNING count, expires_at`,
        [bucket, String(windowMs)],
      );
      const row = rows[0] || {};
      const count = Number(row.count || 0);
      return {
        allowed: count <= limit,
        count,
        retryAfterMs: Math.max(0, new Date(row.expires_at).getTime() - Date.now()),
      };
    },
    /**
     * A running total kept until a moment — a free tier's use this month, an
     * account's searches today (server/freeTier.js, owner 2026-11-02). The
     * throttles' own table: a bucket per service and period, swept with them.
     */
    async readCounter(bucket) {
      const rows = await q('SELECT count FROM rate_limits WHERE bucket = $1 AND expires_at > NOW()', [bucket]);
      return Number(rows[0]?.count || 0);
    },
    /**
     * Several running totals in one query, by bucket — every key of a service at once
     * (keyPool.js), so a search reads its counts in one round trip however many keys
     * there are: the connection is one (driver.js). A bucket with no row, or whose
     * period has ended, is 0, as `readCounter` says it.
     *
     * @param {string[]} buckets
     * @returns {Promise<Map<string, number>>}
     */
    async readCounters(buckets) {
      const names = [...new Set((Array.isArray(buckets) ? buckets : []).map(String))];
      const counts = new Map(names.map((name) => [name, 0]));
      if (!names.length) return counts;
      const rows = await q('SELECT bucket, count FROM rate_limits WHERE bucket = ANY($1::text[]) AND expires_at > NOW()', [names]);
      for (const row of rows) counts.set(String(row.bucket), Number(row.count || 0));
      return counts;
    },
    /**
     * The sum of the live counters whose bucket matches a LIKE pattern, in one query, for a total across keys. Nothing is escaped
     * here: the callers' patterns (cost.js) have no `%` or `_` in their fixed parts today, so a new caller must keep it so or escape.
     */
    async sumCountersLike(pattern) {
      const rows = await q('SELECT COALESCE(SUM(count), 0) AS n FROM rate_limits WHERE bucket LIKE $1 AND expires_at > NOW()', [String(pattern)]);
      return Number(rows[0]?.n || 0);
    },
    /**
     * Add to a running total in one upsert — a period that has ended starts again
     * from this amount. A negative amount takes back what was counted for work
     * that never ran (freeTier.js `refund`); the total never goes below nothing.
     */
    async addToCounter(bucket, amount, expiresAt) {
      const rows = await q(
        `INSERT INTO rate_limits (bucket, count, expires_at) VALUES ($1, GREATEST(0, $2::int), $3::timestamptz)
         ON CONFLICT (bucket) DO UPDATE SET
           count = CASE WHEN rate_limits.expires_at < NOW() THEN GREATEST(0, $2::int) ELSE GREATEST(0, rate_limits.count + $2::int) END,
           expires_at = CASE WHEN rate_limits.expires_at < NOW() THEN $3::timestamptz ELSE rate_limits.expires_at END
      RETURNING count`,
        [bucket, Math.round(Number(amount) || 0), new Date(expiresAt).toISOString()],
      );
      return Number(rows[0]?.count || 0);
    },
    /**
     * How many different accounts have a live, non-empty counter among the buckets that
     * match any of these `LIKE` patterns — `free:user:<id>:<month>` and
     * `free:e2b:<month>:user:<id>`. The id is what is left once the fixed ends are cut off,
     * so the same account in two months counts once (server/freeShares.js: "people").
     *
     * @param {string[]} patterns
     * @returns {Promise<number>}
     */
    async countAccountsByBucket(patterns) {
      const likes = (Array.isArray(patterns) ? patterns : []).map(String).filter(Boolean);
      if (!likes.length) return 0;
      const rows = await q(
        `SELECT COUNT(DISTINCT regexp_replace(bucket, '^free:user:|^free:e2b:[0-9]{4}-[0-9]{2}:user:|:[0-9]{4}-[0-9]{2}$', '', 'g')) AS n
           FROM rate_limits WHERE bucket LIKE ANY($1::text[]) AND count > 0 AND expires_at > NOW()`,
        [likes],
      );
      return Number(rows[0]?.n || 0);
    },
    /**
     * Set a counter to a value only if it has none (a live row): one statement, no read, so it can be
     * repeated safely until it has been written. The day an account first used something this month
     * (server/freeShares.js).
     */
    async setCounterIfAbsent(bucket, value, expiresAt) {
      await q(
        `INSERT INTO rate_limits (bucket, count, expires_at) VALUES ($1, $2::int, $3::timestamptz)
         ON CONFLICT (bucket) DO UPDATE SET
           count = CASE WHEN rate_limits.expires_at < NOW() THEN $2::int ELSE rate_limits.count END,
           expires_at = CASE WHEN rate_limits.expires_at < NOW() THEN $3::timestamptz ELSE rate_limits.expires_at END`,
        [bucket, Math.round(Number(value) || 0), new Date(expiresAt).toISOString()],
      );
    },
    /**
     * Write a month's free-share figure so that it can only rise (server/freeShares.js): in one statement,
     * each of `searches`, `machineMills` and the two `capacity` figures keeps the larger of what is
     * stored and what is offered, and `people`, `committed` and `at` follow whichever has the larger capacity. Two
     * instances working it out at once, from different counts, in either order, leave the same row — the
     * read-then-write it replaces let the later writer lower it. Returns the row as stored.
     *
     * @param {string} key
     * @param {{ month: string, searches: number, machineMills: number, capacity: { searches: number, machineMills: number }, people: any, committed?: { searches: number, machineMills: number }, at: string }} figure
     */
    async raiseSetting(key, figure) {
      const num = (path, from) => `COALESCE((${from}#>>'${path}')::numeric, 0)`;
      const rows = await q(
        `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = jsonb_build_object(
           'month', EXCLUDED.value->'month',
           'searches', GREATEST(${num('{searches}', 'settings.value')}, ${num('{searches}', 'EXCLUDED.value')}),
           'machineMills', GREATEST(${num('{machineMills}', 'settings.value')}, ${num('{machineMills}', 'EXCLUDED.value')}),
           'capacity', jsonb_build_object(
             'searches', GREATEST(${num('{capacity,searches}', 'settings.value')}, ${num('{capacity,searches}', 'EXCLUDED.value')}),
             'machineMills', GREATEST(${num('{capacity,machineMills}', 'settings.value')}, ${num('{capacity,machineMills}', 'EXCLUDED.value')})),
           'people', CASE WHEN settings.value->'people' IS NOT NULL AND ${num('{capacity,searches}', 'settings.value')} >= ${num('{capacity,searches}', 'EXCLUDED.value')} THEN settings.value->'people' ELSE EXCLUDED.value->'people' END,
           'committed', CASE WHEN settings.value->'committed' IS NOT NULL AND ${num('{capacity,searches}', 'settings.value')} >= ${num('{capacity,searches}', 'EXCLUDED.value')} THEN settings.value->'committed' ELSE EXCLUDED.value->'committed' END,
           'at', CASE WHEN settings.value->'at' IS NOT NULL AND ${num('{capacity,searches}', 'settings.value')} >= ${num('{capacity,searches}', 'EXCLUDED.value')} THEN settings.value->'at' ELSE EXCLUDED.value->'at' END)
         RETURNING value`,
        [key, toJson(figure)],
      );
      return rows[0]?.value ?? figure;
    },
    /** Forget a bucket — called on success, so one good login clears the tally. */
    async clearRateLimit(bucket) {
      await q('DELETE FROM rate_limits WHERE bucket = $1', [bucket]);
    },
    /** Housekeeping, so the table cannot grow without bound. */
    async pruneRateLimits() {
      await q('DELETE FROM rate_limits WHERE expires_at < NOW() - INTERVAL \'1 day\'');
    },
    // The guests' counts as soon as their day is over (1.36.0, Task 7): they hold a keyed hash of an address, which is
    // kept no longer than the day it counts for — not the day's grace the other counters have.
    async pruneGuestCounts() {
      await q("DELETE FROM rate_limits WHERE (bucket LIKE 'guestmsg:%' OR bucket LIKE 'guest:ip:%') AND expires_at <= NOW()");
    },

    // ── market data (schema 45) ─────────────────────────────────────
    //
    // Public prices and figures, one row per `source|kind|symbol|params`, shared
    // by every account: nothing in a row is about a person (server/finance/cache.js).

    /**
     * A cached answer, expired or not — the caller decides what stale means.
     *
     * @returns {Promise<{ value: any, fetched_at: string, expires_at: string | null } | null>}
     */
    async financeGet(key) {
      const rows = await q('SELECT value, fetched_at, expires_at FROM finance_cache WHERE key = $1', [String(key)]);
      const row = rows[0];
      if (!row) return null;
      return {
        value: typeof row.value === 'string' ? JSON.parse(row.value) : row.value,
        fetched_at: new Date(row.fetched_at).toISOString(),
        expires_at: row.expires_at ? new Date(row.expires_at).toISOString() : null,
      };
    },
    /** Keep an answer until `expiresAt`, or for good when it is null. */
    async financePut(key, value, expiresAt) {
      await q(
        `INSERT INTO finance_cache (key, value, fetched_at, expires_at) VALUES ($1, $2::jsonb, NOW(), $3::timestamptz)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, fetched_at = NOW(), expires_at = EXCLUDED.expires_at`,
        [String(key), toJson(value), expiresAt ? new Date(expiresAt).toISOString() : null],
      );
    },
    /** What expired over a day ago, and what was kept for good past 400 days. Returns how many went. */
    async financeSweep() {
      const rows = await q(
        `DELETE FROM finance_cache
          WHERE expires_at < NOW() - INTERVAL '1 day'
             OR (expires_at IS NULL AND fetched_at < NOW() - INTERVAL '400 days')
        RETURNING key`,
      );
      return rows.length;
    },

    // ── worker tokens ───────────────────────────────────────────────
    //
    // The `users.worker_token` column is the old one-token-per-account scheme.
    // It is still honoured so a worker paired before the upgrade keeps working,
    // but nothing writes to it any more — new machines get a row in `devices`.
    async setWorkerToken(userId, tokenHash) {
      await q('UPDATE users SET worker_token = $2 WHERE id = $1', [userId, tokenHash]);
    },
    /**
     * Resolve a worker token to its owner, and say which machine it was.
     *
     * Checks `devices` first and falls back to the legacy column, so both
     * generations of token authenticate through one path.
     */
    async getUserByWorkerToken(tokenHash) {
      const rows = await q(
        `SELECT u.id, u.email, d.id AS device_id, d.name AS device_name
           FROM devices d JOIN users u ON u.id = d.user_id
          WHERE d.token_hash = $1 AND d.revoked_at IS NULL`,
        [tokenHash],
      );
      if (rows[0]) return rows[0];

      const legacy = await q('SELECT id, email FROM users WHERE worker_token = $1', [tokenHash]);
      return legacy[0] ? { ...legacy[0], device_id: null, device_name: null } : null;
    },

    // ── devices ─────────────────────────────────────────────────────
    async createDevice(userId, { id, tokenHash, name, info }) {
      const rows = await q(
        `INSERT INTO devices (id, user_id, token_hash, name, info)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, name, created_at`,
        [id, userId, tokenHash, name, toJson(info ?? {})],
      );
      return rows[0];
    },
    /** Never the token hash: the browser has no use for it. */
    async listDevices(userId) {
      return q(
        `SELECT d.id, d.name, d.info, d.workspace, d.created_at, d.last_seen, d.revoked_at,
                (d.last_seen > NOW() - INTERVAL '45 seconds') AS online
           FROM devices d
          WHERE d.user_id = $1 AND d.revoked_at IS NULL
          ORDER BY d.last_seen DESC NULLS LAST, d.created_at DESC`,
        [userId],
      );
    },
    async getDevice(userId, deviceId) {
      const rows = await q(
        'SELECT id, name, info, workspace FROM devices WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL',
        [deviceId, userId],
      );
      return rows[0] ?? null;
    },
    /**
     * Ask a computer to work somewhere else.
     *
     * Stored rather than sent, because the machine may be asleep: it is the
     * desired root, and the worker adopts it the next time it checks in. Null
     * hands it back whatever it was started with.
     */
    async setDeviceWorkspace(userId, deviceId, workspace) {
      const rows = await q(
        `UPDATE devices SET workspace = $3
          WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
      RETURNING id, name, workspace`,
        [deviceId, userId, workspace ?? null],
      );
      return rows[0] ?? null;
    },
    async touchDevice(userId, deviceId, info) {
      if (!deviceId) return;
      await q(
        'UPDATE devices SET last_seen = NOW(), info = $3 WHERE id = $1 AND user_id = $2',
        [deviceId, userId, toJson(info ?? {})],
      );
    },
    /** Revoking is scoped by user, so nobody can unplug somebody else's machine. */
    async revokeDevice(userId, deviceId) {
      const rows = await q(
        `UPDATE devices SET revoked_at = NOW()
          WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
      RETURNING id, name`,
        [deviceId, userId],
      );
      return rows[0] ?? null;
    },

    // ── pairing a computer ──────────────────────────────────────────
    async createPairing({ id, codeHash, deviceName, info, expiresAt }) {
      await q(
        `INSERT INTO pairings (id, code_hash, device_name, info, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, codeHash, deviceName, toJson(info ?? {}), expiresAt],
      );
      return { id };
    },
    /**
     * Attach a waiting computer to an account.
     *
     * One statement, so two people typing the same code at the same moment
     * cannot both claim it — `claimed_at IS NULL` is part of the match.
     */
    async claimPairing(userId, codeHash, secret) {
      const rows = await q(
        `UPDATE pairings SET user_id = $1, claimed_at = NOW(), secret = $3
          WHERE code_hash = $2 AND claimed_at IS NULL AND expires_at > NOW()
      RETURNING id, device_name, info`,
        [userId, codeHash, secret],
      );
      return rows[0] ?? null;
    },
    async getPairing(id) {
      const rows = await q(
        'SELECT id, user_id, device_name, secret, claimed_at, expires_at FROM pairings WHERE id = $1',
        [id],
      );
      return rows[0] ?? null;
    },
    /** The token is collected exactly once; the row goes with it. */
    async consumePairing(id) {
      const rows = await q(
        `DELETE FROM pairings WHERE id = $1 AND claimed_at IS NOT NULL
      RETURNING user_id, secret, device_name`,
        [id],
      );
      return rows[0] ?? null;
    },
    /**
     * An enrolment: the same rendezvous, running the other way.
     *
     * A pairing code is minted by a computer and typed by a person. An enrolment
     * token is minted by a signed-in person and carried to a computer, so the
     * account is known from the start — that is the whole difference, and it is
     * why `user_id` is set here rather than at claim time.
     */
    async createEnrolment({ id, codeHash, userId, expiresAt }) {
      await q(
        `INSERT INTO pairings (id, code_hash, user_id, device_name, info, expires_at)
         VALUES ($1, $2, $3, $4, '{}'::jsonb, $5)`,
        [id, codeHash, userId, '(enrolling)', expiresAt],
      );
      return { id };
    },
    /**
     * Look up an enrolment without spending it.
     *
     * The installer has to say *whose* account is about to be given the run of
     * this computer before anybody agrees to it, and asking that question must
     * not be the thing that consumes the token — otherwise answering "no" would
     * still have used it up.
     */
    async peekEnrolment(codeHash) {
      const rows = await q(
        /**
         * Newest first, and only one.
         *
         * This took `rows[0]` of an unordered result. Postgres is free to
         * return matching rows in any order, so with two live rows sharing a
         * code the installer could name either account — and the account name
         * is what the person is being asked to confirm.
         *
         * Version 17 adds a partial unique index that stops two such rows
         * existing. This ordering is the other half: it is what makes the
         * answer deterministic on a database that has not migrated yet, and on
         * claimed rows, which the index deliberately does not cover.
         */
        `SELECT p.id, p.user_id, u.email
           FROM pairings p JOIN users u ON u.id = p.user_id
          WHERE p.code_hash = $1 AND p.expires_at > NOW()
          ORDER BY p.created_at DESC, p.id DESC
          LIMIT 1`,
        [codeHash],
      );
      return rows[0] ?? null;
    },
    /**
     * Spend it. One statement, so two machines racing on the same token cannot
     * both win — the row is gone with the first.
     */
    async consumeEnrolment(codeHash) {
      const rows = await q(
        /**
         * Exactly the row `peekEnrolment` showed, and only that row.
         *
         * This deleted *every* live row matching the code and returned an
         * arbitrary one. With two such rows that is two failures at once: the
         * other pairing is destroyed, and the account enrolled may not be the
         * account the person just confirmed — peek and consume were each free
         * to pick a different row.
         *
         * The same ORDER BY as peek, so the two agree by construction. Still
         * one statement, so two machines racing on the same code cannot both
         * win: the row is gone with the first.
         */
        `DELETE FROM pairings
          WHERE id = (
                SELECT id FROM pairings
                 WHERE code_hash = $1 AND expires_at > NOW()
                 ORDER BY created_at DESC, id DESC
                 LIMIT 1)
      RETURNING id, user_id`,
        [codeHash],
      );
      return rows[0] ?? null;
    },
    async prunePairings() {
      await q("DELETE FROM pairings WHERE expires_at < NOW() - INTERVAL '1 hour'");
    },
  };
}

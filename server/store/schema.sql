-- AI Remote schema. Safe to run repeatedly.
--
-- Everything a person owns is scoped by user_id, including the worker that runs
-- shell commands on their machine. That scoping is the security boundary: one
-- account must never be able to reach another account's computer.

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user',   -- 'admin' | 'user' | 'guest' (schema 56)
  -- sha256 of the user's worker token; the token itself is shown once and never stored.
  worker_token  TEXT UNIQUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at  TIMESTAMPTZ
);

-- Added after the initial release; ALTER keeps existing deployments working.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at      TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS monthly_token_limit BIGINT;

-- Who may do what in Settings → Administration (server/adminRoles.js). One owner,
-- the first administrator, and what each other administrator was given: NULL for
-- one made before this, who keeps every permission in the page.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_owner BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_permissions JSONB;
UPDATE users SET is_owner = TRUE
 WHERE id = (SELECT id FROM users WHERE role = 'admin' ORDER BY suspended_at IS NOT NULL, created_at ASC LIMIT 1)
   AND NOT EXISTS (SELECT 1 FROM users WHERE is_owner);
CREATE UNIQUE INDEX IF NOT EXISTS users_one_owner ON users (is_owner) WHERE is_owner;

-- Two-factor. The shared secret is encrypted with ENCRYPTION_KEY, never stored
-- in the clear; recovery codes are kept only as digests and burned on use.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret     TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_codes  JSONB;

-- The last 30-second step a TOTP code was accepted for. A code read over
-- somebody's shoulder is valid for ninety seconds without this; with it, a code
-- works exactly once.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step  BIGINT;

-- Bumped whenever the password changes. Sessions are stateless signed cookies,
-- so there is no server-side list to clear — instead the epoch is baked into the
-- cookie and checked on every request, which makes "change your password" do
-- what everyone assumes it does: sign the other sessions out.
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_epoch   INTEGER NOT NULL DEFAULT 1;

-- Single-use, expiring links for email confirmation and password resets.
-- Only the digest is stored, so a database dump cannot be replayed as a login.
CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,                    -- 'verify' | 'reset'
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS auth_tokens_user_idx ON auth_tokens (user_id, kind);

-- The same row also carries a short numeric code, so a confirmation can be
-- typed in instead of requiring a link click — far easier on a phone.
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS code_hash TEXT;

-- One row per model call, for the usage page and the monthly quota check.
CREATE TABLE IF NOT EXISTS usage_events (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id       TEXT,
  model         TEXT NOT NULL,
  input_tokens  BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cost_usd      DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS usage_events_user_time_idx ON usage_events (user_id, created_at DESC);

-- Tokens served from the provider's prompt cache, which are billed at about a
-- tenth of the input rate. They were being folded into input_tokens and then
-- priced at the full rate, so a well-cached agentic conversation reported a
-- cost several times what it actually was. Kept as a column of its own rather
-- than netted off, because the ratio against input_tokens *is* the cache hit
-- rate, and there was previously nowhere to read that at all.
ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS cache_read_tokens BIGINT NOT NULL DEFAULT 0;

-- Which part of the system spent this: the conversation turn itself, a
-- sub-agent fan-out, a compaction, a research role, a page extraction. Without
-- it, spend that never went through the agent loop was invisible on the usage
-- page and, worse, uncounted against a shared key's monthly limit.
ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'turn';

-- Per-user preferences and encrypted provider keys.
CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key     TEXT NOT NULL,
  value   JSONB NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS chats (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL DEFAULT 'New chat',
  model      TEXT,
  pinned     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS chats_user_idx ON chats (user_id, updated_at DESC);

-- Held while an agent loop is running against this conversation. Two tabs — or a
-- reconnect racing the run it is replacing — would otherwise both drive the same
-- transcript and interleave their turns into nonsense. The claim is a conditional
-- UPDATE, so it is atomic across serverless instances as well as tabs.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS run_lock_at TIMESTAMPTZ;
ALTER TABLE chats ADD COLUMN IF NOT EXISTS run_lock_by TEXT;

-- Kept only so existing databases still satisfy the NOT NULL default; nothing
-- reads it any more. There was once a tool-free "chat" mode, for models that
-- could not call tools — but the library refuses to import one of those now, so
-- the setting could only ever remove abilities for no reason.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'agent';

-- A project: standing instructions, a shelf of sources, and the conversations
-- that inherit both.
--
-- The sources are kept as extracted text rather than as bytes. Everything that
-- happens to them afterwards is textual — searching for the passage that
-- answers a question, counting what fits in a window, quoting a line back with
-- its filename — and a PDF re-parsed on every turn to produce the same
-- characters is work nobody asked for. The original bytes are not kept at all:
-- this is a knowledge base, not a file store, and holding a second copy of
-- somebody's documents is a promise about deletion we would rather not make.
CREATE TABLE IF NOT EXISTS projects (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  -- Answer from the sources alone, and say so when they do not cover it.
  grounded     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS projects_user_idx ON projects (user_id, updated_at DESC);

-- Kept at the top of the shelf, whatever the dates say. A project you are in
-- every day and one you finished in March are not the same thing, and sorting
-- by when they last changed puts them in the same list in the same order.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT FALSE;

-- Finished, but not thrown away.
--
-- Deleting a project takes its sources and unhooks its conversations, which is
-- the right thing to offer and the wrong thing to reach for when a piece of
-- work is simply over. Archived projects leave the shelf and keep everything.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS projects_shelf_idx ON projects (user_id, archived_at, pinned, updated_at DESC);

CREATE TABLE IF NOT EXISTS project_files (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  bytes      INTEGER NOT NULL,            -- of the original upload
  pages      INTEGER,                     -- PDFs only
  text       TEXT NOT NULL,
  chars      INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS project_files_project_idx ON project_files (project_id, created_at);

-- Which project a conversation belongs to, if any. Null is the ordinary chat
-- that belongs to nothing, which is most of them.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS chats_project_idx ON chats (project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id         TEXT PRIMARY KEY,
  chat_id    TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  seq        BIGINT NOT NULL,
  role       TEXT NOT NULL,
  content    JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS messages_chat_seq_idx ON messages (chat_id, seq);

-- Photos and files sent with a message.
--
-- In a table of their own rather than inside `messages.content`, and the reason
-- is the shape of the reads: a conversation is loaded whole on every open, and
-- searching scans every message body as text. A few screenshots inlined there
-- would make both of those move megabytes of base64 to answer questions that
-- never needed it. The message keeps a list of ids; the bytes are fetched only
-- by whoever actually wants them — the browser for a thumbnail, the provider
-- layer when it builds a request.
CREATE TABLE IF NOT EXISTS attachments (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id    TEXT,                        -- set when the message is sent
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  kind       TEXT NOT NULL,               -- image | text | document
  bytes      INTEGER NOT NULL,
  data       TEXT NOT NULL,               -- base64
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS attachments_user_idx ON attachments (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS attachments_chat_idx ON attachments (chat_id);

-- Where a file came from: 'upload' is something a person sent, 'generated' is
-- something the assistant made.
--
-- One table for both, rather than a second one that would need its own
-- ownership check, its own download route and its own sweep. A document the
-- assistant wrote is a file in the conversation exactly as a photograph is: you
-- can open it, download it, and ask about it again three turns later.
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'upload';

-- The file somebody sent that this one is the changed copy of (owner, 2026-11-05).
-- What they sent stays as they sent it, in the message that carries it. The changes
-- go on one copy, however many calls they take, and the first of that copy's
-- versions is the original. Named by id alone: deleting the original keeps the work.
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS derived_from TEXT;
CREATE INDEX IF NOT EXISTS attachments_derived_idx ON attachments (derived_from) WHERE derived_from IS NOT NULL;

-- What a generated file was written from — the Markdown, not the .docx.
--
-- Kept because "change the last row of the table" has to start from the words.
-- Re-reading a .docx back into a document model and editing that would work for
-- the third paragraph and lose the intent everywhere else; the source is what
-- was meant, and regenerating from it is exact.
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS source TEXT;
CREATE INDEX IF NOT EXISTS attachments_origin_idx ON attachments (chat_id, origin);

-- Bridge between the agent loop and the worker on a user's own PC.
CREATE TABLE IF NOT EXISTS tool_jobs (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id    TEXT,
  tool       TEXT NOT NULL,
  input      JSONB NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending',   -- pending | running | done | error
  result     JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claimed_at TIMESTAMPTZ,
  done_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS tool_jobs_queue_idx ON tool_jobs (user_id, status, created_at);

-- Which of the account's computers this job is for. Once somebody can pair a
-- laptop *and* a desktop, "run this command on my machine" stops being a
-- complete instruction — and a queue two workers both poll would hand the job
-- to whichever asked first, which is a coin toss, not a choice. Null means any.
ALTER TABLE tool_jobs ADD COLUMN IF NOT EXISTS device_id TEXT;

CREATE TABLE IF NOT EXISTS workers (
  id        TEXT PRIMARY KEY,
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  info      JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS workers_user_idx ON workers (user_id, last_seen DESC);

-- Which computer a worker token belongs to.
--
-- There used to be one token per account, in a column on `users`, and pairing a
-- second machine silently cut off the first — so "sign in anywhere and your
-- computer is there" was only ever true for one computer. A person has a laptop
-- and a desktop; a team member has a work machine and a home one. Each gets its
-- own row, its own token, and can be revoked on its own without disturbing the
-- others.
CREATE TABLE IF NOT EXISTS devices (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- sha256 of the device token; the token is shown once and never stored.
  token_hash TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,             -- "Phu's laptop", from the machine's hostname
  info       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen  TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS devices_user_idx ON devices (user_id, revoked_at);

-- Where this computer resolves relative paths, chosen from the app.
--
-- It used to be an environment variable read once at startup, which meant
-- "work on my other project instead" was: stop the worker, edit a file on that
-- machine, start it again. Fine when the machine is the one you are sitting at,
-- absurd when the whole point is driving it from a phone. Null means whatever
-- the machine itself was started with.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS workspace TEXT;

-- Added when the browser was choosable per computer. That setting was removed
-- again — the answer is always a clean sandbox — so nothing reads this now. It
-- stays because dropping a column is a migration that risks data for no gain,
-- and because a future setting would want exactly this shape.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS browser_mode TEXT;

-- A computer waiting to be adopted.
--
-- The worker asks for a code, prints it, and polls. Somebody signed in types
-- that code into the app, which is what attaches the machine to their account —
-- so an unauthenticated request can never reach anybody's data, it can only ask
-- to be claimed. The minted token is held here encrypted for the few seconds
-- between the claim and the worker's next poll, then the row is deleted.
CREATE TABLE IF NOT EXISTS pairings (
  id          TEXT PRIMARY KEY,
  code_hash   TEXT NOT NULL,
  user_id     TEXT REFERENCES users(id) ON DELETE CASCADE,   -- null until claimed
  device_name TEXT NOT NULL,
  info        JSONB NOT NULL DEFAULT '{}'::jsonb,
  secret      TEXT,                       -- AES-GCM device token, until collected
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL,
  claimed_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS pairings_expiry_idx ON pairings (expires_at);

-- The latest frame from each account's browser sandbox — one row per user,
-- overwritten in place. Only the newest frame matters, so there is no history
-- to grow unbounded.
-- `watched_at` is its own column rather than a field inside `meta`: meta is
-- replaced wholesale by every incoming frame, so a watch marker living there
-- would be wiped by the very frames it is meant to keep flowing.
CREATE TABLE IF NOT EXISTS screens (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  frame      TEXT,                              -- base64 JPEG
  meta       JSONB NOT NULL DEFAULT '{}'::jsonb,
  watched_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE screens ADD COLUMN IF NOT EXISTS watched_at TIMESTAMPTZ;

-- Deployment-wide values that belong to nobody in particular.
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value JSONB NOT NULL
);

-- A procedure somebody taught the assistant: "how we do a quotation", "how to
-- file an invoice". The instructions are injected when the skill is relevant,
-- so a repeated job is described once rather than re-explained every time.
CREATE TABLE IF NOT EXISTS skills (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  description  TEXT NOT NULL,          -- what it is for; how the model decides to use it
  instructions TEXT NOT NULL,          -- the actual steps
  enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  used_count   INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS skills_user_name_idx ON skills (user_id, lower(name));

-- Work to start later, or on a repeating schedule. `next_run_at` is what the
-- scheduler polls; `cron` being null means it runs once and is done.
CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  prompt      TEXT NOT NULL,
  model       TEXT,
  cron        TEXT,                     -- 'HH:MM' daily, or 'DOW HH:MM' weekly
  next_run_at TIMESTAMPTZ NOT NULL,
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  last_run_at TIMESTAMPTZ,
  last_status TEXT,
  last_chat   TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS scheduled_due_idx ON scheduled_tasks (enabled, next_run_at);

-- The IANA zone the schedule was written in. Without it "17:00" meant 17:00
-- wherever the server happened to be — UTC on a deployment — so somebody in
-- Vietnam asking for five in the afternoon got midnight. The clock a person
-- means is their own clock.
ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS tz TEXT;

-- Credentials for third-party services, encrypted with the same key as the
-- provider API keys. One row per service per account.
CREATE TABLE IF NOT EXISTS connectors (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service    TEXT NOT NULL,
  token      TEXT NOT NULL,             -- AES-GCM, never returned to the browser
  account    TEXT,                      -- whose account it is, for display
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, service)
);

-- MCP servers an account has plugged in.
--
-- This is what turns a fixed tool list into an open one: a server here can add a
-- hundred tools without a line being added to this repository.
--
-- `config` holds the transport and how to reach it. Secrets inside it — bearer
-- headers, environment variables holding tokens — are encrypted into
-- `headersCipher` / `envCipher` with the same key as the provider keys, so the raw
-- JSON is safe to read back into the settings page. See server/mcp/registry.js.
--
-- Per account, never global: a stdio server is a program that runs on the machine,
-- and one account must not be able to make another account's turn execute it.
CREATE TABLE IF NOT EXISTS mcp_servers (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,             -- what the user calls it; slugified into tool names
  config     JSONB NOT NULL,            -- { transport, command, args, url, headersCipher, envCipher }
  enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS mcp_servers_user_name_idx ON mcp_servers (user_id, lower(name));

-- The shared model library. Refreshed from OpenRouter once a day, plus whatever
-- anyone adds by pasting a model id. Shared on purpose: one person finding a
-- good free model makes it selectable for everyone, with no link to paste.
CREATE TABLE IF NOT EXISTS shared_models (
  id             TEXT PRIMARY KEY,               -- 'openrouter/vendor/model:free'
  provider       TEXT NOT NULL,                  -- which adapter runs it
  model          TEXT NOT NULL,                  -- the id the provider expects
  family         TEXT NOT NULL,                  -- anthropic | openai | google | meta | …
  label          TEXT NOT NULL,
  description    TEXT,
  context        BIGINT,
  price_in       DOUBLE PRECISION,               -- USD per 1M tokens
  price_out      DOUBLE PRECISION,
  is_free        BOOLEAN NOT NULL DEFAULT FALSE,
  released_at    TIMESTAMPTZ,                    -- vendor release date, for "newest first"
  added_by       TEXT REFERENCES users(id) ON DELETE SET NULL,
  refreshed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS shared_models_sort_idx   ON shared_models (released_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS shared_models_family_idx ON shared_models (family, is_free);

-- Whether the model can be shown a picture.
--
-- Roughly half of them cannot, and sending an image to one that cannot is not a
-- degraded answer — the provider rejects the whole request, which surfaced as a
-- bare "not found" with no hint that the attachment was the problem. Recorded so
-- the picker can say, the composer can warn, and the request can leave the image
-- out and explain itself instead of failing.
ALTER TABLE shared_models ADD COLUMN IF NOT EXISTS vision BOOLEAN NOT NULL DEFAULT FALSE;
-- Whether it reads sound and video (owner, 2026-11-05). What the provider's own list says.
ALTER TABLE shared_models ADD COLUMN IF NOT EXISTS hears BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE shared_models ADD COLUMN IF NOT EXISTS watches BOOLEAN NOT NULL DEFAULT FALSE;

-- The most output tokens this model will actually produce.
--
-- Every request used to ask for 32000 regardless, because that was the one
-- number the adapters knew. Forty-five of the models in the catalogue cap lower
-- than that — `ai21/jamba-large-1.7` at 4096, `amazon/nova-lite-v1` at 5120,
-- the Qwen 3 family at 8192, DeepSeek at 16000 — so the request was asking for
-- something the provider had already said it would not do. Recorded here because
-- OpenRouter publishes it (`top_provider.max_completion_tokens`) and guessing
-- from the context length gets it wrong in both directions: a 1M-context model
-- does not have a 1M output budget, and a 16k one does not have 32k.
--
-- Null means the provider did not say. `resolveModel` derives a conservative
-- figure from the context length in that case rather than reaching for 32000.
ALTER TABLE shared_models ADD COLUMN IF NOT EXISTS max_output INTEGER;

-- When the provider stops serving this model — OpenRouter's "Going away
-- September 25" — as it publishes it (`expiration_date`).
--
-- Read at query time, not only at refresh: a free model that ends at midnight
-- must leave the Free list at midnight, not whenever the next daily refresh
-- happens to land. Until then the picker shows the date, so nobody builds a
-- workflow on a model with a week to live. Null means no end announced.
ALTER TABLE shared_models ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- Counters behind the login and password-reset throttles.
--
-- In a table rather than in memory on purpose: on a serverless deployment each
-- request may land on a fresh instance, so an in-process counter would reset
-- itself between attempts and throttle nothing at all. One upsert per attempt is
-- a small price for a limit that actually holds.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket     TEXT PRIMARY KEY,          -- 'login:1.2.3.4' — action plus identity
  count      INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_expiry_idx ON rate_limits (expires_at);

-- Indexed documents: the assistant's long-term memory of the user's own files.
--
-- The embedding is a base64 float32 array in a TEXT column rather than a
-- `vector` — deliberately. pgvector exists on Neon and does not exist in PGlite,
-- and this project's whole database story is that a laptop and a deployment run
-- identical SQL. Similarity is computed in JavaScript over vectors that were
-- normalised on the way in, which turns cosine into a dot product; for the tens
-- of thousands of chunks one person's documents amount to, that is a few tens of
-- milliseconds and no extension to install. Reach for pgvector when somebody has
-- a million chunks, not before.
CREATE TABLE IF NOT EXISTS doc_chunks (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source     TEXT NOT NULL,            -- the folder that was indexed, as the user named it
  path       TEXT NOT NULL,            -- the file this came out of
  ordinal    INTEGER NOT NULL,         -- which chunk of that file
  heading    TEXT,                     -- nearest heading above it, when there was one
  text       TEXT NOT NULL,
  embedding  TEXT NOT NULL,            -- base64 of a normalised Float32Array
  dims       INTEGER NOT NULL,
  model      TEXT NOT NULL,            -- vectors from different models are not comparable
  mtime      BIGINT,                   -- lets a re-index skip files nobody touched
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS doc_chunks_user_idx ON doc_chunks (user_id, source);

-- The shape the search actually asks for.
--
-- `docVectors` filters on (user_id, model) — vectors from two embedding models
-- are not comparable, so the model is always in the predicate — while the only
-- index was on (user_id, source). Every search therefore scanned the account's
-- whole row set and discarded the rows belonging to another model afterwards.
-- Ordered by id so the paged scan below walks a stable, index-ordered cursor
-- rather than re-sorting a heap on every page.
CREATE INDEX IF NOT EXISTS doc_chunks_search_idx ON doc_chunks (user_id, model, id);
CREATE UNIQUE INDEX IF NOT EXISTS doc_chunks_place_idx ON doc_chunks (user_id, path, ordinal);

-- Earlier versions of a file the assistant wrote.
--
-- `update_file` rewrites in place and keeps the id, which is right: a quotation
-- with one number changed is the same quotation, and a second nearly-identical
-- file is how the wrong one gets sent. But rewriting in place also threw the
-- previous copy away, so "put that number back" meant asking for the whole
-- document again and hoping.
--
-- Every rewrite now files the outgoing copy here first. Only generated files
-- have them — an upload never changes — and only the bytes plus the Markdown
-- they were built from, because that pair is what it takes to both show a
-- version and restore it.
CREATE TABLE IF NOT EXISTS attachment_versions (
  id            TEXT PRIMARY KEY,
  attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision      INTEGER NOT NULL,        -- 1 is the first thing that was written
  name          TEXT NOT NULL,
  mime          TEXT NOT NULL,
  kind          TEXT NOT NULL,           -- same vocabulary as attachments.kind
  bytes         INTEGER NOT NULL,
  data          TEXT NOT NULL,           -- base64
  source        TEXT,                    -- the Markdown it was built from
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS attachment_versions_idx
  ON attachment_versions (attachment_id, revision DESC);

-- One deep-research run: the debate transcript and the source ledger, kept out
-- of the conversation so a long transcript does not ride in every later turn's
-- context, and kept at all so a conclusion's provenance can be audited later.
CREATE TABLE IF NOT EXISTS research_runs (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id      TEXT,
  question     TEXT NOT NULL,
  status       TEXT NOT NULL,           -- complete | budget | failed | aborted
  transcript   JSONB NOT NULL,          -- the rounds, personas, objections
  sources      JSONB NOT NULL,          -- the ledger: id, url, rank, title
  report       TEXT,
  tokens_in    INTEGER NOT NULL DEFAULT 0,
  tokens_out   INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS research_runs_user_idx ON research_runs (user_id, created_at DESC);

-- A job with several steps that depend on each other, run unattended.
--
-- A scheduled_task is one prompt and one agent turn, which already chains work
-- within that turn. What it cannot do is survive being cut off: `maxDuration` on
-- the deployment is 300s, four LLM steps can exceed that, and the invocation
-- dies with the email possibly sent and possibly not. The next firing then does
-- the whole thing again.
--
-- So a workflow keeps its position. `steps` here is the definition; the state of
-- one execution lives in workflow_runs, which is resumable.
CREATE TABLE IF NOT EXISTS workflows (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  steps       JSONB NOT NULL,           -- [{ id, instruction }] in order
  model       TEXT,
  cron        TEXT,                     -- 'HH:MM' daily, or 'DOW HH:MM' weekly
  tz          TEXT,                     -- the IANA zone the schedule was written in
  next_run_at TIMESTAMPTZ,              -- NULL for a workflow only ever run by hand
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS workflows_user_idx ON workflows (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS workflows_due_idx  ON workflows (enabled, next_run_at);

-- One execution of a workflow, in a conversation of its own.
--
-- `cursor` is the next step to run, so an invocation that stops at its time
-- budget is resumed rather than restarted. `lease_until` is what stops two
-- invocations running the same steps at once: a claim pushes it forward, and a
-- process that dies simply lets it expire.
--
-- A step found still 'running' when the lease is reclaimed becomes 'unknown' and
-- the run stops as 'needs_attention'. It is never retried: nobody can say
-- whether the email went out, and repeating a side effect unattended is worse
-- than stopping to ask.
CREATE TABLE IF NOT EXISTS workflow_runs (
  id          TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id     TEXT,
  status      TEXT NOT NULL,            -- running | done | failed | needs_attention | cancelled
  steps       JSONB NOT NULL,           -- [{ id, status, started_at, finished_at, summary, error }]
  cursor      INTEGER NOT NULL DEFAULT 0,
  lease_until TIMESTAMPTZ,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS workflow_runs_wf_idx   ON workflow_runs (workflow_id, started_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_user_idx ON workflow_runs (user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_open_idx ON workflow_runs (status, lease_until);

-- ── Schema 16 ────────────────────────────────────────────────────────────────
--
-- Indexes for queries that were reading whole tables, and a lease for scheduled
-- tasks. Every statement here is additive; nothing is dropped or rewritten.

-- The most frequently executed query in the app. A paired computer polls
-- `recentJobAt` roughly every four seconds, forever — about 21,600 times a day
-- per device — and the only index available was `(user_id, status, created_at)`.
-- With `status` unconstrained, its residual order is wrong for `ORDER BY
-- created_at DESC`, so each poll read every one of that account's job rows and
-- sorted them to return one.
CREATE INDEX IF NOT EXISTS tool_jobs_user_time_idx ON tool_jobs (user_id, created_at DESC);

-- Postgres does not index the referencing side of a foreign key, so each of
-- these fired a sequential scan when an account was deleted — all of them inside
-- the single `DELETE FROM users` statement, holding locks throughout.
-- `scheduled_tasks` is the worse case: it had no index at all, so `listTasks`
-- was a cross-tenant sequential scan on an ordinary page load.
CREATE INDEX IF NOT EXISTS scheduled_tasks_user_idx     ON scheduled_tasks (user_id, next_run_at);
CREATE INDEX IF NOT EXISTS project_files_user_idx       ON project_files (user_id);
CREATE INDEX IF NOT EXISTS attachment_versions_user_idx ON attachment_versions (user_id);
CREATE INDEX IF NOT EXISTS pairings_user_idx            ON pairings (user_id);

-- Three of the six sweep pruners scanned their table whole, and the sweep runs
-- from the cron route *before* the agent turns, inside the same 300s budget it
-- then hands the remainder of to workflows.
CREATE INDEX IF NOT EXISTS tool_jobs_done_idx     ON tool_jobs (done_at) WHERE status IN ('done', 'error');
CREATE INDEX IF NOT EXISTS research_runs_done_idx ON research_runs (completed_at);
CREATE INDEX IF NOT EXISTS workflow_runs_done_idx ON workflow_runs (finished_at);

-- Both shelves order by `pinned DESC, updated_at DESC` and neither index led
-- with `pinned`, so both sorted their result set on every load.
CREATE INDEX IF NOT EXISTS chats_shelf_idx ON chats (user_id, pinned DESC, updated_at DESC);

-- Looked up by hash on every pairing claim and every enrolment, and indexed only
-- by expiry. Not unique: two live rows could share a code and `peekEnrolment`
-- returns `rows[0]` of an unordered result, so the installer could name the
-- wrong account. Uniqueness needs a backfill first and is not attempted here.
CREATE INDEX IF NOT EXISTS pairings_code_idx ON pairings (code_hash);

-- A scheduled task that was cut off mid-run used to re-run in an hour, and again
-- the hour after, forever: the claim pushed `next_run_at` forward but nothing
-- recorded that the run had *started*, so an invocation killed at the function
-- ceiling left no trace. A task found still 'running' when its lease has expired
-- is now marked for a person to look at rather than repeated — the same rule
-- `workflow_runs` already applies, and for the same reason: nobody can say
-- whether the email went out.
ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS run_state   TEXT;
ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;
ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS started_at  TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS scheduled_tasks_lease_idx ON scheduled_tasks (run_state, lease_until);

-- A reconnect used to *join* the run it was resuming rather than replace it,
-- because the lease was re-entrant on the run id alone and the heartbeat then
-- reported success to both invocations at once. The sequence makes a claim
-- monotonic: the newer holder evicts the older, which then fails its heartbeat
-- and stops, instead of two loops appending to one transcript.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS run_lock_seq BIGINT NOT NULL DEFAULT 0;

-- ── 17 ────────────────────────────────────────────────────────────────
-- Four predicates that had no index, and the one uniqueness rule this file
-- already described as needed and left undone.

-- `pruneOrphanAttachments` and the usage pruner both filter on `created_at`
-- alone, and the only indexes covering those columns lead with `user_id`. A
-- leading column cannot be skipped, so both swept the whole table — from the
-- cron route, inside the 300s function ceiling, on tables that only grow.
CREATE INDEX IF NOT EXISTS usage_events_created_idx ON usage_events (created_at);
CREATE INDEX IF NOT EXISTS attachments_created_idx  ON attachments (created_at);

-- The model library can be filtered by provider. That filter was added
-- deliberately — filtering in the browser had been hiding whole providers — and
-- was never given an index to run on.
CREATE INDEX IF NOT EXISTS shared_models_provider_idx ON shared_models (provider);

-- `cancelJobsForDevice` runs when a computer is unpaired, and `claimJob` uses
-- device_id as a residual filter. Nothing indexed it.
CREATE INDEX IF NOT EXISTS tool_jobs_device_idx ON tool_jobs (device_id);

-- The uniqueness `pairings_code_idx` says is needed and does not attempt.
-- Two live rows could share a code, and `peekEnrolment` returned the first row
-- of an unordered result — so the installer could name the wrong account, which
-- is the one thing a confirmation prompt must never get wrong.
--
-- Partial, over unclaimed rows only. A claimed pairing's code is spent, and a
-- full unique index would also collide with expired rows `prunePairings` has
-- not swept yet, rejecting a legitimate new pairing an hour later.
--
-- The backfill has to come first, or this cannot be created on a database that
-- already holds a duplicate. The newest unclaimed row for a code is the one
-- somebody is looking at right now, so the older ones go.
DELETE FROM pairings a
 USING pairings b
 WHERE a.claimed_at IS NULL
   AND b.claimed_at IS NULL
   AND a.code_hash = b.code_hash
   AND (a.created_at < b.created_at OR (a.created_at = b.created_at AND a.id < b.id));

CREATE UNIQUE INDEX IF NOT EXISTS pairings_code_unclaimed_idx
    ON pairings (code_hash) WHERE claimed_at IS NULL;

-- ── 18: a per-conversation sequence counter ─────────────────────────────────
-- `appendMessage` used to number a message `MAX(seq) + 1`, read in the same
-- statement that inserts. Two appends to one conversation at once read the same
-- maximum and both write it — and `messages (chat_id, seq)` is not unique, so
-- nothing refused the second. The transcript is ordered by `seq`, so a
-- collision is two turns with no defined order between them (ARCH-007).
--
-- The fix is a counter the append *updates*, because Postgres re-reads a row it
-- had to wait for a lock on before applying an UPDATE, where it does not re-run
-- a subquery. Concurrent appends therefore take distinct numbers.
--
-- What this deliberately does NOT do is make (chat_id, seq) unique. Doing that
-- means first renumbering any conversation that already holds a collision, and
-- renumbering rewrites history: a summary records `covers`, the seq of the last
-- message it stands for, and shifting the numbers under it would send the model
-- the wrong tail — which is the exact failure ACC-007 fixed. New collisions stop
-- here; old ones, if a database has any, are left as they were written.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS next_seq BIGINT;

-- Backfill only what has not been backfilled, so replaying this file over a
-- migrated database changes nothing.
UPDATE chats c
   SET next_seq = COALESCE((SELECT MAX(m.seq) + 1 FROM messages m WHERE m.chat_id = c.id), 0)
 WHERE c.next_seq IS NULL;

-- The default comes after the backfill, not in the ADD COLUMN. A default there
-- would fill every existing row with 0 at once, the backfill above would find
-- nothing NULL, and every old conversation would start issuing seq 0 again.
ALTER TABLE chats ALTER COLUMN next_seq SET DEFAULT 0;

-- ── 19: a project source keeps its original, and something to show ──────────
-- `project_files` stored the extracted *text* and nothing else, which is all a
-- grounded answer needs and not enough for anything a person does with a shelf.
-- There was no way to show what a source looks like, no way to open one, and no
-- way to get back the file that was uploaded — the bytes were read once and
-- dropped.
--
-- `attachment_id` points at the original, stored in the table that already
-- holds uploaded bytes and already has a route that serves them under a
-- `default-src 'none'` policy. Reusing it rather than adding a second blob
-- column means one place where uploads are stored, swept and served, and no
-- second opinion about which content types are safe to hand back.
--
-- `thumb` is a small picture of the source — an image scaled down, or a PDF's
-- first page — rendered once by the browser that uploaded it. Inline rather
-- than a second attachment row because it is a few kilobytes that the shelf
-- listing always wants; a join per card to fetch one would be the slower half
-- of drawing the page.
--
-- `kind` is what the UI draws. Derivable from `mime`, and stored anyway: the
-- classification lives in one function on the server and a copy of it in the
-- browser would be a second opinion about what a file is.
ALTER TABLE project_files ADD COLUMN IF NOT EXISTS kind          TEXT;
ALTER TABLE project_files ADD COLUMN IF NOT EXISTS attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL;
ALTER TABLE project_files ADD COLUMN IF NOT EXISTS thumb         TEXT;

-- Sources added before this have no original and no picture, and that is what
-- they will stay: the bytes are gone. Giving them a kind at least lets the
-- shelf draw them as something rather than as nothing.
UPDATE project_files
   SET kind = CASE
                WHEN mime LIKE 'image/%'                          THEN 'image'
                WHEN mime = 'application/pdf'                     THEN 'document'
                WHEN mime LIKE '%wordprocessingml%'
                  OR mime LIKE '%spreadsheetml%'
                  OR mime LIKE '%presentationml%'                 THEN 'office'
                ELSE 'text'
              END
 WHERE kind IS NULL;

-- ── 20: a scheduled task belongs somewhere, and need not repeat ─────────────
-- Three gaps, all of which show up the moment tasks are made from a project
-- rather than from the global list.
--
-- `project_id` — a task made inside a project runs inside it: same standing
-- instructions, same shelf of sources. Without this a "summarise this week's
-- filings" task made in a project answered from nothing at all, which is the
-- worst kind of wrong because it looks like it worked. ON DELETE SET NULL, so
-- deleting a project leaves its tasks running as ordinary ones rather than
-- silently taking them with it.
--
-- `policy` — what a run is allowed to do without being asked. A task runs at
-- 3am with nobody watching, so "pause and ask" and "never pause" are genuinely
-- different settings and the choice has to be the person's. Null means the
-- account's own default, which is what every task made before this used.
--
-- `next_run_at` becomes nullable, which is what makes "manual only" a real
-- option rather than a repeat scheduled so far ahead it never fires. The due
-- query is `enabled AND next_run_at <= now()`, and NULL satisfies neither
-- comparison, so a manual task is simply never due — it runs when the Run now
-- button is pressed and at no other time.
ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS policy     TEXT;
ALTER TABLE scheduled_tasks ALTER COLUMN next_run_at DROP NOT NULL;
CREATE INDEX IF NOT EXISTS scheduled_project_idx ON scheduled_tasks (project_id, created_at);

-- ── 21: a conversation can be filed, archived, or marked unread ─────────────
-- The sidebar lists a project's conversations under the project rather than
-- mixed into one flat list, and the menus on those rows offer what you would
-- expect to be able to do with a filed thing. Three of those had nowhere to be
-- recorded.
--
-- `archived_at` — out of the list without being destroyed. The distinction
-- matters precisely because Delete is next to it in the same menu: archiving is
-- what somebody reaches for when they are not sure, and a feature that silently
-- means "delete" is the worst possible answer to that.
--
-- `unread` — "mark as unread" is a note to yourself that a conversation is not
-- finished with. Nothing sets it automatically; it is a flag a person raises
-- and lowers by opening the conversation, which is why it is a boolean rather
-- than a read timestamp compared against the last message.
--
-- `chat_group` — a name, not a table. A group is a label a person invents in
-- the "Move to group" menu, and the set of groups is the distinct set of names
-- in use. The consequence is deliberate: a group whose last conversation leaves
-- it stops existing, which is what somebody means by moving the last one out.
-- A table would buy empty groups and a lifecycle to manage them, for a feature
-- whose entire job is putting a few rows under a heading.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE chats ADD COLUMN IF NOT EXISTS unread      BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE chats ADD COLUMN IF NOT EXISTS chat_group  TEXT;

-- The sidebar reads "not archived, newest first" on every load, and the project
-- sections read the same thing per project.
CREATE INDEX IF NOT EXISTS chats_live_idx ON chats (user_id, archived_at, pinned, updated_at DESC);

-- ── 23: a repeat can stop on a date ──────────────────────────────────────────
-- "Every morning until the end of the course." `ends_on` is a calendar date,
-- 'YYYY-MM-DD', read in the row's own `tz` — a date, not an instant, because
-- "until the 30th" means the whole of the 30th wherever the person is. When the
-- next run would fall after it, the schedule retires the way a one-off does.
-- Text rather than DATE so it round-trips exactly as written, with no driver
-- turning it into midnight UTC on the way out.
ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS ends_on TEXT;
ALTER TABLE workflows       ADD COLUMN IF NOT EXISTS ends_on TEXT;

-- ── 24: a small picture of an attachment ─────────────────────────────────
-- A message shows what was sent as tiles — a picture, a PDF's first page — and
-- drawing a 92px tile from the full file meant downloading megabytes of photo,
-- or rendering a PDF in the browser on every reload of the conversation. The
-- browser already draws this picture when the file is picked, so it is kept
-- with the file: a data URL, bounded, of a known image type (see cleanThumb).
-- Served by its own route, so reading a transcript never carries it.
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS thumb TEXT;

-- ── 25: a share link for something the assistant made ─────────────────────
-- "Publish this page and give me a link" — the link opens without signing in,
-- so it is a secret: 32 random bytes, stored only here. Null means private,
-- which every existing row already is; clearing it is how a link is taken
-- back. Unique where set, and indexed so the public route's lookup by token is
-- one probe rather than a scan of every file.
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS share_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS attachments_share_token_idx ON attachments (share_token) WHERE share_token IS NOT NULL;
-- ── 26: which models reason, and what a picture was seen to contain ───────
-- `reasoning`: whether the aggregator says the model accepts a reasoning
-- setting. Without it the effort dial reached only the few models whose ids
-- happened to look like a reasoning model's. Null means "the source did not
-- say", which is different from "no", so there is deliberately no default.
ALTER TABLE shared_models ADD COLUMN IF NOT EXISTS reasoning BOOLEAN;

-- `vision_text`: what a vision model read in an image or a scanned PDF, kept
-- for the models that cannot look for themselves. Worked out once and reused,
-- rather than paying a second model on every turn the file is in view.
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS vision_text TEXT;
-- ── 27: a conversation shared by link ─────────────────────────────────────
-- `share_token`: the link's secret, null while private. `shared_at`: the point
-- the shared copy stops — a link shows the conversation as it was when it was
-- shared, not whatever is said in it afterwards; sharing again moves it on.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS share_token TEXT;
ALTER TABLE chats ADD COLUMN IF NOT EXISTS shared_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS chats_share_token_idx ON chats (share_token) WHERE share_token IS NOT NULL;
-- ── 28: incognito conversations, and a record of what happened to an account ─
-- `incognito`: a conversation kept out of history. It is never listed, never
-- searched, never exported, reads and writes no memory, and is deleted a day
-- after it was last used — or the moment its owner leaves it. A constant
-- default, so adding it to a populated table is a catalogue change, not a
-- rewrite. The partial index is the sweep's: it only ever asks for these rows.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS incognito BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS chats_incognito_idx ON chats (updated_at) WHERE incognito;

-- `audit_events`: the security record an account owner can read back — signing
-- in, a password or two-factor change, a key added, an export, a share link.
-- What happened, never what was said: no message text, no secret, and the
-- address only as its network (an IPv4 /24, an IPv6 /48), which is enough to
-- tell "my phone" from "somewhere else" without keeping where somebody lives.
-- Goes with the account (ON DELETE CASCADE) and is pruned after 180 days —
-- except agreements (`consent_given`), the proof of consent, kept as long as the
-- account with their network and browser cleared at that age (2026-10-26).
CREATE TABLE IF NOT EXISTS audit_events (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  detail     JSONB NOT NULL DEFAULT '{}'::jsonb,
  network    TEXT,
  agent      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_events_user_idx ON audit_events (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_created_idx ON audit_events (created_at);
-- ── 29: an MCP server checked once for everybody; a shared title kept ─
-- `mcp_shared`: a stdio MCP server — `npx -y gitnexus@latest mcp` — the first
-- time anybody adds it, started on a scratch machine that belongs to nobody
-- and listed: what it is and which tools it offers. The next account to add
-- the same command gets it at once, without the minute of installing, and
-- every turn offers its tools without starting a machine to ask. Keyed by the
-- command and its arguments only — never an environment variable, which can
-- hold somebody's token — and holding only what the program says about
-- itself. Each account still runs it on its own machine. See server/mcp/cloud.js.
CREATE TABLE IF NOT EXISTS mcp_shared (
  signature  TEXT PRIMARY KEY,
  transport  TEXT NOT NULL,
  target     TEXT NOT NULL,
  server     JSONB NOT NULL DEFAULT '{}'::jsonb,
  tools      JSONB NOT NULL DEFAULT '[]'::jsonb,
  uses       INTEGER NOT NULL DEFAULT 0,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- `shared_title`: a shared conversation's title as it stood when it was shared
-- (PRV-013). Its messages and files were already that snapshot; the title was
-- read live, so renaming a conversation after sharing it renamed what
-- visitors and forks saw. Null on a link made before this column: those keep
-- reading the live title until shared again.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS shared_title TEXT;
-- ── 30: a step screenshot is not a file somebody made ─
-- The pictures the cloud browser keeps of each step, for the assistant to look
-- back at, were stored as `generated`, so they filled the Files shelf beside the
-- documents people asked for (owner, 2026-10-06). They have an origin of their
-- own now (`keepStepShot` in server/attachments.js). The ones already stored are
-- moved by the shape that function wrote: an image named `step-<ms>.jpg`, with
-- no conversation and no source. Running it again moves nothing more.
UPDATE attachments SET origin = 'step'
 WHERE origin = 'generated' AND kind = 'image' AND chat_id IS NULL AND source IS NULL
   AND name ~ '^step-[0-9]+\.jpg$';
-- ── 31: what a conversation's window is spent on ─
-- The context gauge opens on a breakdown, as Claude's does: system prompt,
-- tools, MCP tools, skills, memory, project (owner, 2026-10-19). Those parts are
-- known only while a turn is being built, so the last step's figures are kept
-- here, overwritten each step, and read back when the conversation is opened.
-- One row per conversation rather than on every message: a share link copies
-- messages, and the names of somebody's notes and servers are not for it.
-- Nullable: a conversation that has not run since reads as "not measured yet".
-- It holds note names, server names and token estimates — never their content.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS context_parts JSONB;

-- ── 32: a username to sign in with ─
-- Signing in took only an email (owner, 2026-10-20). A username is chosen at
-- sign-up and can be set later in the account settings; one box at sign-in
-- takes either. Stored in lower case — "Dana.Tran" and "dana.tran" are one
-- name — so the plain unique index is the case-insensitive one. Nullable: the
-- accounts made before it keep signing in by email until they pick one.
ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_key ON users (username);

-- ── 33: where the account is signed in, one device at a time; feedback ─
-- `sessions`: one row per sign-in, so somebody can see the browsers their
-- account is signed in on and sign out one without the others (owner,
-- 2026-10-31). The cookie carries the row's id and a revoked row stops it on
-- the next request. Only what the security record already keeps is kept here —
-- the browser by family and the network (an IPv4 /24, an IPv6 /48) — never an
-- address or a place. `epoch` is the account's session_epoch at sign-in: a
-- password change ends every row of an older one. Rows that can no longer be
-- used — expired or signed out — are swept a week later.
CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  epoch       INTEGER NOT NULL DEFAULT 1,
  agent       TEXT,
  network     TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id, created_at DESC);
-- `feedback`: what somebody sent from Give feedback — the area, the kind, their
-- words, how much it affects them — and, only when they switched it on, a copy
-- of one conversation as it was when sent. Read by the deployment's
-- administrators in Settings, never by a model. Goes with the account.
CREATE TABLE IF NOT EXISTS feedback (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic          TEXT NOT NULL,
  topic_other    TEXT,
  kind           TEXT NOT NULL,
  body           TEXT NOT NULL,
  affect         TEXT NOT NULL,
  frequency      TEXT,
  worked_before  TEXT,
  chat_id        TEXT,
  chat_title     TEXT,
  transcript     JSONB,
  client         JSONB NOT NULL DEFAULT '{}'::jsonb,
  read_at        TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS feedback_created_idx ON feedback (created_at DESC);
CREATE INDEX IF NOT EXISTS feedback_user_idx ON feedback (user_id, created_at DESC);

-- 34: `skills.files` — the files a skill carries beside its instructions
-- (owner, 2026-11-01): a template, a reference list, a script kept as text,
-- added in the Create a skill editor or arriving in an uploaded .zip/.skill.
-- Read back with the skill (`readSkill`), never run. Existing skills have none.
ALTER TABLE skills ADD COLUMN IF NOT EXISTS files JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 35: feedback on one answer (owner, 2026-11-02) — the button beside an
-- answer's copy button. `message_id` is the message that began the turn it is
-- about; `issue` the kind of problem chosen, if one was; `answer` that turn as
-- it ran — the replies, their tool calls and results, the model — so an
-- administrator can see exactly what went wrong. Like `transcript`, it is a
-- copy of the conversation: cleared when the conversation is deleted.
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS message_id TEXT;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS issue TEXT;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS answer JSONB;

-- 37: themes, ranking, titles (owner, 2026-11-04; server/themes.js).
-- `user_themes` / `user_titles`: what an account holds and since when; a
-- theme's grant says why ("Top 11/2026"). `theme_badges`: an administrator's
-- choice of badge, over the catalogue's. `ranking_board`: the top three of a
-- closed period as they were given out, kept so usage being pruned or an account
-- being deleted cannot change it; `ranking_settled` marks a period as given out.
-- `usage_lifetime`: usage rolled up as it is pruned from `usage_events`, so a
-- lifetime total keeps counting past the 400 days those are kept.
CREATE TABLE IF NOT EXISTS user_themes (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  theme_id    TEXT NOT NULL,
  grant_kind  TEXT NOT NULL,
  grant_month INTEGER,
  grant_year  INTEGER,
  granted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at  TIMESTAMPTZ,
  PRIMARY KEY (user_id, theme_id)
);
CREATE INDEX IF NOT EXISTS user_themes_theme_idx ON user_themes (theme_id);
CREATE TABLE IF NOT EXISTS user_titles (
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title_id  TEXT NOT NULL,
  earned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, title_id)
);
CREATE TABLE IF NOT EXISTS theme_badges (
  theme_id   TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  month      INTEGER,
  year       INTEGER,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS ranking_board (
  scope   TEXT NOT NULL,
  period  TEXT NOT NULL,
  board   TEXT NOT NULL,
  rank    INTEGER NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  value   DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (scope, period, board, rank)
);
CREATE TABLE IF NOT EXISTS ranking_settled (
  scope      TEXT NOT NULL,
  period     TEXT NOT NULL,
  settled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (scope, period)
);
CREATE TABLE IF NOT EXISTS usage_lifetime (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tokens  BIGINT NOT NULL DEFAULT 0,
  cost    DOUBLE PRECISION NOT NULL DEFAULT 0
);

-- 39 (owner, 2026-11-06).
-- `run_stop_at`: a stop was pressed and the run has yet to finish writing what it
-- had, so the next request waits for it (server/liveRuns.js). Nullable: nothing is
-- being stopped on any existing row.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS run_stop_at TIMESTAMPTZ;
-- The boards run by quarter. A badge or a grant that named a month now names the
-- quarter it was in; both statements find nothing the second time they are run.
ALTER TABLE theme_badges ADD COLUMN IF NOT EXISTS quarter INTEGER;
ALTER TABLE user_themes ADD COLUMN IF NOT EXISTS grant_quarter INTEGER;
UPDATE theme_badges SET quarter = (month + 2) / 3, month = NULL, kind = 'top_quarter' WHERE kind = 'top_month';
UPDATE user_themes SET grant_quarter = (grant_month + 2) / 3, grant_month = NULL, grant_kind = 'top_quarter' WHERE grant_kind = 'top_month';
-- An event's places: one a person, numbered, so a limit holds however many people
-- reach it in the same moment (the primary key refuses the second claim on a place).
CREATE TABLE IF NOT EXISTS event_claims (
  event      TEXT NOT NULL,
  slot       INTEGER NOT NULL,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (event, slot),
  UNIQUE (event, user_id)
);
-- What each provider answered this account, by the hour and by status: the only
-- record of a failed call, since `usage_events` books what was spent. Google's own
-- Usage page draws errors by status, and no API reports them.
CREATE TABLE IF NOT EXISTS provider_outcomes (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hour     TIMESTAMPTZ NOT NULL,
  provider TEXT NOT NULL,
  model    TEXT NOT NULL,
  status   INTEGER NOT NULL,
  calls    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, hour, provider, model, status)
);
CREATE INDEX IF NOT EXISTS provider_outcomes_hour_idx ON provider_outcomes (hour);

-- 40 (owner, 2026-11-08).
-- A workflow takes the same permissions and project a scheduled task does (the Bot
-- page); nothing on an existing row changes: NULL is the account's default.
ALTER TABLE workflows ADD COLUMN IF NOT EXISTS policy TEXT;
ALTER TABLE workflows ADD COLUMN IF NOT EXISTS project_id TEXT;
-- Money put into this workspace (the top-up itself comes later). The sponsor titles
-- and their themes count this, not what was spent at a provider.
CREATE TABLE IF NOT EXISTS top_ups (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount_usd DOUBLE PRECISION NOT NULL CHECK (amount_usd > 0),
  source     TEXT NOT NULL,
  reference  TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS top_ups_user_idx ON top_ups (user_id);
-- A theme an administrator gave by hand, which the sponsor rule never mistakes for one
-- given for spending at a provider. Existing rows were given by usage.
ALTER TABLE user_themes ADD COLUMN IF NOT EXISTS by_hand BOOLEAN NOT NULL DEFAULT FALSE;
-- Who has been told about an event's theme by email: once each, so a send cut short
-- on a serverless timeout goes on from where it stopped the next time.
CREATE TABLE IF NOT EXISTS event_mail (
  event   TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ok      BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (event, user_id)
);

-- 41: skills people share with each other (owner, 2026-11-09; server/skills.js).
-- `shared_at`: when its author put it on Discover, NULL while it is theirs alone —
-- every existing skill stays private. `hidden_at`: an administrator took it off
-- Discover; sharing it again does not bring it back, only an administrator does.
-- `scan`: what the safety scan found when it was last shared or edited while shared.
ALTER TABLE skills ADD COLUMN IF NOT EXISTS shared_at TIMESTAMPTZ;
ALTER TABLE skills ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;
ALTER TABLE skills ADD COLUMN IF NOT EXISTS scan JSONB;
CREATE INDEX IF NOT EXISTS skills_shared_idx ON skills (created_at DESC) WHERE shared_at IS NOT NULL;
-- A shared skill somebody added: a reference, never a copy, so the author's edit
-- reaches them the next time it is used. No foreign key to `skills` on purpose: when
-- the author deletes it the row stays, with the name it had, so the person who added
-- it is told it went rather than finding a gap. Their own account's going takes it.
CREATE TABLE IF NOT EXISTS skill_adds (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL,
  name     TEXT NOT NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, skill_id)
);
CREATE INDEX IF NOT EXISTS skill_adds_skill_idx ON skill_adds (skill_id);

-- 42 (owner, 2026-11-09).
-- Bots: long-lived helpers an account keeps, each with a name, a role, a creature
-- (public/js/mascots/), a model of its own and instructions the person wrote. One is
-- the account's main bot, Chief, made the first time the Bot page opens; the partial
-- unique index is what stops two tabs opening it at once from making two. A name is
-- unique in the account, whatever its case, because "@Name" has to call one bot.
-- `model` NULL is the account's own model.
CREATE TABLE IF NOT EXISTS bots (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  role         TEXT NOT NULL DEFAULT '',
  avatar       TEXT NOT NULL DEFAULT 'minnow',
  model        TEXT,
  instructions TEXT NOT NULL DEFAULT '',
  is_main      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS bots_user_idx ON bots (user_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS bots_user_name_idx ON bots (user_id, lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS bots_one_main_idx ON bots (user_id) WHERE is_main;
-- A group chat: the person and some of their bots. The admin answers a message that
-- calls nobody, and hands work on with @mentions; a deleted admin leaves the group
-- answering by its first member.
CREATE TABLE IF NOT EXISTS bot_groups (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  admin_bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS bot_groups_user_idx ON bot_groups (user_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS bot_groups_user_name_idx ON bot_groups (user_id, lower(name));
-- Who is in a group, and how far into the group's log each member has read: a turn
-- shows a member only what was said since it last looked.
CREATE TABLE IF NOT EXISTS bot_group_members (
  group_id TEXT NOT NULL REFERENCES bot_groups(id) ON DELETE CASCADE,
  bot_id   TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  seen_seq BIGINT NOT NULL DEFAULT -1,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (group_id, bot_id)
);
CREATE INDEX IF NOT EXISTS bot_group_members_bot_idx ON bot_group_members (bot_id);
-- What a bot remembers across its conversations, or what a group remembers for its
-- members there: one short entry a row. Exactly one of the two owners is set. Text the
-- person or the bot wrote, read back into a prompt as data, never as instructions.
CREATE TABLE IF NOT EXISTS bot_memory (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bot_id     TEXT REFERENCES bots(id) ON DELETE CASCADE,
  group_id   TEXT REFERENCES bot_groups(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT 'bot',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((bot_id IS NULL) <> (group_id IS NULL))
);
CREATE INDEX IF NOT EXISTS bot_memory_bot_idx ON bot_memory (bot_id, created_at) WHERE bot_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS bot_memory_group_idx ON bot_memory (group_id, created_at) WHERE group_id IS NOT NULL;
-- A conversation that belongs to a bot or a group, kept out of the conversation list:
-- a bot's own chat (bot_id), a group's log that the person reads (bot_group_id), and
-- each member's own context in a group (both), so a member never reads its private
-- chat there. One of each, which the two partial unique indexes hold.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS bot_id TEXT REFERENCES bots(id) ON DELETE CASCADE;
ALTER TABLE chats ADD COLUMN IF NOT EXISTS bot_group_id TEXT REFERENCES bot_groups(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS chats_bot_room_idx ON chats (bot_id, COALESCE(bot_group_id, '')) WHERE bot_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS chats_group_log_idx ON chats (bot_group_id) WHERE bot_id IS NULL AND bot_group_id IS NOT NULL;
-- Which bot spent a call, for usage by bot. No foreign key: a deleted bot's spend is
-- still what was spent. Set from the conversation when the caller does not say.
ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS bot_id TEXT;
CREATE INDEX IF NOT EXISTS usage_events_bot_idx ON usage_events (user_id, created_at) WHERE bot_id IS NOT NULL;

-- 43 (owner, 2026-11-10): a creature two bots share is told apart by its colour.
-- `hue` turns the creature's colours round the wheel, in degrees; 0 is as drawn.
-- One creature and one hue per bot in an account, kept by server/bots/team.js
-- rather than by an index, so an account that already has a pair is not refused
-- the upgrade (`distinctFaces` gives the second its own colour).
ALTER TABLE bots ADD COLUMN IF NOT EXISTS hue INTEGER NOT NULL DEFAULT 0;
-- A bot's own scheduled tasks (owner, 2026-11-10): made in its chat, run in its chat
-- as that bot, listed only on the Bot page and never on Automations. NULL is the
-- account's own, as every task was before. They go with the bot.
ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS bot_id TEXT REFERENCES bots(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS scheduled_bot_idx ON scheduled_tasks (user_id, bot_id) WHERE bot_id IS NOT NULL;
-- An incognito conversation with a bot (owner, 2026-11-10: incognito in the top bar
-- holds on the Bot page too): one more chat with the bot, kept out of everything and
-- thrown away when left, beside its own chat — so the one-chat-per-bot rule leaves
-- incognito ones out.
DROP INDEX IF EXISTS chats_bot_room_idx;
CREATE UNIQUE INDEX IF NOT EXISTS chats_bot_room_idx ON chats (bot_id, COALESCE(bot_group_id, '')) WHERE bot_id IS NOT NULL AND NOT incognito;

-- 44 (owner, 2026-11-10): a group round runs in segments and finishes what was asked.
-- `pending` is the round still to run — the queue of member turns, the hand-offs and
-- segments spent, why it paused ('running' while a segment holds it, 'time' for the
-- next segment, 'ceiling' / 'segments' for the person's Continue) — written after
-- every batch, so a killed invocation loses at most the batch it was in. `notice` is
-- the group's standing note every member reads; `model` the chip's model last sent.
ALTER TABLE bot_groups ADD COLUMN IF NOT EXISTS pending JSONB;
ALTER TABLE bot_groups ADD COLUMN IF NOT EXISTS notice TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_groups ADD COLUMN IF NOT EXISTS model TEXT;
CREATE INDEX IF NOT EXISTS bot_groups_pending_idx ON bot_groups ((pending->>'reason')) WHERE pending IS NOT NULL;
-- Memory that keeps up: a pin the prompt keeps first (and a bot cannot undo when the
-- person set it), the text without diacritics for search, the turn that saved it (so a
-- stopped turn takes its saves back), and a soft delete that Undo reverses for 30 days.
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS pinned_by TEXT;
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS text_folded TEXT;
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS turn_id TEXT;
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS bot_memory_turn_idx ON bot_memory (turn_id) WHERE turn_id IS NOT NULL;
-- A bot's instructions before the last change (one step of Undo), who changed them,
-- and how often its memory is reviewed (0 = never) with the turns since the last one.
ALTER TABLE bots ADD COLUMN IF NOT EXISTS instructions_prev TEXT;
ALTER TABLE bots ADD COLUMN IF NOT EXISTS instructions_changed_by TEXT;
ALTER TABLE bots ADD COLUMN IF NOT EXISTS review_every INTEGER NOT NULL DEFAULT 20;
ALTER TABLE bots ADD COLUMN IF NOT EXISTS turns_since_review INTEGER NOT NULL DEFAULT 0;
-- The memory a bot's conversation began with, so its prompt stays the same turn after
-- turn and the provider's cached prefix holds; later saves arrive as a short message.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS memory_snapshot TEXT;
ALTER TABLE chats ADD COLUMN IF NOT EXISTS memory_snapshot_at TIMESTAMPTZ;

-- 45 (owner, 2026-11-10): market data shared by every account and instance, so a
-- price asked twice is fetched once. Only the fields the tool returns are kept:
-- public prices and figures, never anything about a person. `expires_at` NULL is a
-- row kept for good (a closed day's raw bar, a past day's rate); the sweep drops
-- those after 400 days, and any row expired more than a day ago (server/finance/cache.js).
-- Stands alone: nothing here depends on another table, or on version 44.
CREATE TABLE IF NOT EXISTS finance_cache (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS finance_cache_expires_idx ON finance_cache (expires_at);

-- 46 (owner, 2026-11-11): the Bot page's team features (spec B). A bot can be paused
-- (its tasks wait, rounds pass it by) and a bot or a group pinned to the top of the
-- list. `read_seq` is the last line the person read in a conversation, so the list can
-- say what is new: the bot chats there were before it count as read up to now, and a
-- conversation made later starts unread (-1). A scheduled task can belong to a group
-- (its run is a round), and says what to do with a run the daily cron missed: 'once'
-- runs it at the next nudge, 'skip' lets it go. Usage keeps the reasoning tokens a
-- provider reports, and who started the turn (the person, a task, a hand-off).
ALTER TABLE bots ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ;
ALTER TABLE bots ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;
ALTER TABLE bot_groups ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;
ALTER TABLE chats ADD COLUMN IF NOT EXISTS read_seq BIGINT;
UPDATE chats c SET read_seq = COALESCE((SELECT MAX(m.seq) FROM messages m WHERE m.chat_id = c.id), -1)
 WHERE c.read_seq IS NULL AND (c.bot_id IS NOT NULL OR c.bot_group_id IS NOT NULL);
ALTER TABLE chats ALTER COLUMN read_seq SET DEFAULT -1;
ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS bot_group_id TEXT REFERENCES bot_groups(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS scheduled_group_idx ON scheduled_tasks (user_id, bot_group_id) WHERE bot_group_id IS NOT NULL;
ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS missed TEXT NOT NULL DEFAULT 'once';
ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS reasoning_tokens BIGINT NOT NULL DEFAULT 0;
ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS origin TEXT;

-- 47 (owner, 2026-11-11): work that starts outside the app (spec C). A scheduled task
-- can be started by a signed request instead of a clock (`trigger` 'hook'); its route
-- keeps the secret encrypted — an HMAC is checked with the secret itself — and filters
-- on the event. Every delivery leaves a receipt keyed by its id, so a retry runs
-- nothing (never the body; kept 7 days). A bot's waits are rows read into its next run,
-- not processes. Telegram to Chief: the account's URL and header secrets as hashes,
-- who may write, and the code that links the owner's Telegram id. The outbox holds what
-- goes out — a stored provider message id means it was sent, so a retry never sends
-- twice.
ALTER TABLE scheduled_tasks ADD COLUMN IF NOT EXISTS trigger TEXT NOT NULL DEFAULT 'schedule';
CREATE TABLE IF NOT EXISTS hook_routes (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id    TEXT NOT NULL UNIQUE REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
  secret_enc TEXT NOT NULL,
  filters    JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  rotated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS hook_routes_user_idx ON hook_routes (user_id);
CREATE TABLE IF NOT EXISTS hook_receipts (
  key         TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  route_id    TEXT REFERENCES hook_routes(id) ON DELETE CASCADE,
  source      TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  status      TEXT NOT NULL,
  reason      TEXT,
  at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS hook_receipts_route_idx ON hook_receipts (route_id, at DESC);
CREATE INDEX IF NOT EXISTS hook_receipts_at_idx ON hook_receipts (at);
CREATE TABLE IF NOT EXISTS bot_waits (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bot_id     TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  message_id TEXT,
  request    TEXT NOT NULL,
  note       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at  TIMESTAMPTZ,
  outcome    TEXT
);
CREATE INDEX IF NOT EXISTS bot_waits_open_idx ON bot_waits (user_id, bot_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS bot_waits_closed_idx ON bot_waits (closed_at) WHERE closed_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS telegram_inbound (
  user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  path_hash    TEXT NOT NULL UNIQUE,
  token_hash   TEXT NOT NULL,
  start_code   TEXT,
  allowed_ids  JSONB NOT NULL DEFAULT '[]'::jsonb,
  bot_username TEXT,
  enabled      BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS outbox (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel     JSONB NOT NULL,
  text        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  provider_id TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  due_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reason      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS outbox_due_idx ON outbox (due_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS outbox_done_idx ON outbox (created_at) WHERE status <> 'pending';

-- ── Schema 48 ────────────────────────────────────────────────────────────────
-- How far each model's thinking can be turned (owner, 2026-11-12): the effort levels
-- it takes, as OpenRouter's catalogue says (`reasoning.supported_efforts`) — 'any' for
-- every level, '' for none (a switch at most), else the list, NULL when the source did
-- not say — and whether it must think. Measured that day: a level a model does not list
-- came back as an empty answer, and "none" on one that needs to think as nonsense.
ALTER TABLE shared_models ADD COLUMN IF NOT EXISTS efforts TEXT;
ALTER TABLE shared_models ADD COLUMN IF NOT EXISTS reasoning_mandatory BOOLEAN;

-- ── Schema 50 ────────────────────────────────────────────────────────────────
-- A bot's memory keeps time (owner, 2026-11-12). When a bot or its memory review
-- replaces or forgets an entry, the old row is closed (`invalid_at`, who closed it and
-- in which turn) rather than overwritten, and the new one joins its `chain_id` — so
-- the panel can show what an entry said before and bring it back, and a stopped turn
-- reopens what it closed. The prompt and the 200-entry count read open rows only.
-- A person's own edit or delete keeps no earlier version (PRV-006): that deletes the
-- chain's closed rows. Closed rows go for good 90 days on (MEMORY_HISTORY_DAYS).
-- Where an entry was saved: the conversation, the assistant message's seq there, and
-- the host or the kind of tool the conversation had last read from outside — never
-- what it said. NULL on rows saved before 50: unknown, not "read nothing".
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS valid_from TIMESTAMPTZ;
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS invalid_at TIMESTAMPTZ;
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS chain_id TEXT;
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS closed_by TEXT;
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS closed_turn TEXT;
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS chat_id TEXT;
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS message_seq BIGINT;
ALTER TABLE bot_memory ADD COLUMN IF NOT EXISTS outside_from TEXT;
CREATE INDEX IF NOT EXISTS bot_memory_chain_idx ON bot_memory (user_id, (COALESCE(chain_id, id)));
CREATE INDEX IF NOT EXISTS bot_memory_closed_idx ON bot_memory (invalid_at) WHERE invalid_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS bot_memory_closed_turn_idx ON bot_memory (closed_turn) WHERE closed_turn IS NOT NULL;

-- ── Schema 51 ────────────────────────────────────────────────────────────────
-- A skill's words before the assistant last changed them (owner, 2026-11-12):
-- `{ description, instructions, updatedAt }`, one version, for the person to restore
-- from Settings → Skills. Written only by `skill_write` / `skill_edit`; the person's own
-- save, a restore and deleting the skill take it with them (PRV-006). Never read by
-- anyone else: the shared-skill queries name their columns.
ALTER TABLE skills ADD COLUMN IF NOT EXISTS previous JSONB;

-- ── Schema 52 ────────────────────────────────────────────────────────────────
-- Several keys per deployment service (owner, 2026-11-12, server/keyPool.js): the
-- environment's key is key 1 and is never stored; the owner adds the rest, up to the
-- service's `maxKeys` with key 1 among them (keyPool.js POOLED: 10 for Exa, Tavily and
-- Firecrawl, 1 for Brave and E2B), in Settings → People → Free allowances (in the
-- Administration group). `sealed` is crypto v2 bound to
-- ['service-key', service, id]; `fingerprint` is sha256(service:key) so the same key
-- twice is refused; `hint` its last four characters — all the page ever shows.
CREATE TABLE IF NOT EXISTS service_keys (
  id          TEXT PRIMARY KEY,
  service     TEXT NOT NULL,
  sealed      TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  hint        TEXT NOT NULL,
  label       TEXT,
  ceiling     DOUBLE PRECISION,
  state       TEXT NOT NULL DEFAULT 'ok',
  state_at    TIMESTAMPTZ,
  retry_at    TIMESTAMPTZ,
  live        JSONB,
  last_error  TEXT,
  added_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  added_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (service, fingerprint)
);
CREATE INDEX IF NOT EXISTS service_keys_service_idx ON service_keys (service, added_at);

-- ── Schema 53: billing (spec B1) ───────────────────────────────────────────
-- Money is whole đồng in BIGINT and never a float (owner, 2026-11-13). Every change to a
-- balance is one statement that also writes its entry (server/store/pg.js), and
-- balances.vnd can never go below 0, so a charge that does not fit changes nothing.
-- Money records outlive the account (owner, 2026-11-12): orders, transfers, receipts and
-- entries keep their rows with user_id NULL when the account is deleted.

-- The billing details a person gives for receipts and e-invoices, sealed (crypto v2,
-- bound to ['billing-profile', userId]); and the balance below which they want an email.
CREATE TABLE IF NOT EXISTS billing_profiles (
  user_id          TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sealed           TEXT,
  low_balance_vnd  BIGINT CHECK (low_balance_vnd IS NULL OR low_balance_vnd >= 0),
  low_alert_sent_at TIMESTAMPTZ,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- What an account holds in prepaid đồng. Goes with the account (a positive balance is
-- written off as a `forfeit` entry first). last_topup_at starts the 12-month expiry.
CREATE TABLE IF NOT EXISTS balances (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  vnd           BIGINT NOT NULL DEFAULT 0 CHECK (vnd >= 0),
  last_topup_at TIMESTAMPTZ,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- The ledger: every change to a balance, so balances.vnd = SUM(delta_vnd) always. Kept
-- after the account is gone (user_id NULL) because it is the record of money. Usage is
-- one row per account, category and Vietnamese day (units and đồng add up on it).
CREATE TABLE IF NOT EXISTS balance_entries (
  id         BIGSERIAL PRIMARY KEY,
  user_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('topup','plan','usage','promo','assign','expire','forfeit','adjust','refund')),
  category   TEXT,
  day        DATE,
  units      BIGINT NOT NULL DEFAULT 0,
  delta_vnd  BIGINT NOT NULL,
  ref        TEXT,
  note       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS balance_entries_usage_day ON balance_entries (user_id, category, day) WHERE kind = 'usage';
CREATE INDEX IF NOT EXISTS balance_entries_user_idx ON balance_entries (user_id, created_at DESC);
-- A payment asked for: the price and the rate it was priced at are locked when it is made,
-- and `code` is what the person writes in the transfer. Kept after the account is gone.
CREATE TABLE IF NOT EXISTS billing_orders (
  id           TEXT PRIMARY KEY,
  user_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('plan','renewal','topup')),
  plan         TEXT,
  period       TEXT CHECK (period IS NULL OR period IN ('month','year')),
  code         TEXT NOT NULL UNIQUE,
  usd_cents    INTEGER,
  rate         NUMERIC(12,4),
  rate_source  TEXT,
  price_vnd    BIGINT NOT NULL CHECK (price_vnd >= 0),
  credit_vnd   BIGINT NOT NULL DEFAULT 0 CHECK (credit_vnd >= 0),
  total_vnd    BIGINT NOT NULL CHECK (total_vnd >= 0),
  use_balance  BOOLEAN NOT NULL DEFAULT TRUE,
  received_vnd BIGINT NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','expired','cancelled','refunded')),
  expires_at   TIMESTAMPTZ NOT NULL,
  paid_at      TIMESTAMPTZ,
  simulated    BOOLEAN NOT NULL DEFAULT FALSE,
  -- The subscription a plan or renewal order was quoted on: `none|<end ms of the lapse>` (`none|0` for a first purchase) or
  -- `<plan>|<period>|<period_end ms>`. It is paid only while that is still true; a top-up has none.
  basis        TEXT,
  -- Set by the statement that starts what the order bought, which claims the order (still paid, not yet applied) in that same statement; a refund
  -- needs the same state, so on one order the start and the refund exclude each other. A paid order without it is applied or refunded, never both.
  applied_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Every plan or renewal order has a basis, so none can be paid around the per-basis unique index below.
  CONSTRAINT billing_orders_basis_required CHECK (kind = 'topup' OR basis IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS billing_orders_user_idx ON billing_orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS billing_orders_pending_idx ON billing_orders (expires_at) WHERE status = 'pending';
-- One payment per basis: two orders quoted on the same plan cannot both be paid, because the second payment's statement fails and rolls back, debit included.
-- A renewal carries the basis of the period it continues, so an upgrade and a renewal of one period are exclusive too.
CREATE UNIQUE INDEX IF NOT EXISTS billing_orders_paid_once_per_basis ON billing_orders (user_id, basis) WHERE status = 'paid' AND basis IS NOT NULL;
CREATE INDEX IF NOT EXISTS billing_orders_unapplied_idx ON billing_orders (user_id) WHERE status = 'paid' AND applied_at IS NULL AND kind IN ('plan','renewal');
-- One live renewal per account and period (a renewal expires when its grace ends): two callers that want it reach the same row.
CREATE UNIQUE INDEX IF NOT EXISTS billing_orders_renewal_once ON billing_orders (user_id, expires_at) WHERE kind = 'renewal' AND status IN ('pending','paid');
-- Every bank transfer SePay told us of, matched or not. `dedupe` is UNIQUE so a webhook
-- retry and the poll can never count one transfer twice. Kept after the account is gone.
CREATE TABLE IF NOT EXISTS sepay_transfers (
  id             BIGSERIAL PRIMARY KEY,
  dedupe         TEXT NOT NULL UNIQUE,
  sepay_id       TEXT,
  reference_code TEXT,
  gateway        TEXT,
  account_number TEXT,
  amount_vnd     BIGINT NOT NULL,
  code           TEXT,
  content        TEXT,
  transaction_at TIMESTAMPTZ,
  order_id       TEXT REFERENCES billing_orders(id) ON DELETE SET NULL,
  user_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
  -- `taking` is a transfer being worked on: only a crash leaves it, and the next retry of the same transfer finishes it.
  outcome        TEXT NOT NULL CHECK (outcome IN ('taking','applied','short','over','late','topup','unmatched','assigned','dismissed','ignored')),
  via            TEXT NOT NULL CHECK (via IN ('webhook','poll','simulated')),
  -- Set by the statement that credits the balance for this transfer and gates it, so a retry can never credit it twice.
  credited_at    TIMESTAMPTZ,
  -- Whether that credit counted toward its order (the order was live then): decided once, by the claiming statement, so a retry never relabels it.
  counted        BOOLEAN NOT NULL DEFAULT FALSE,
  -- What was still due on the order when this transfer was credited (kept so every run labels `over` the same way).
  due_before     BIGINT,
  received_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sepay_transfers_outcome_idx ON sepay_transfers (outcome, received_at DESC);
-- The plan an account is on, one row each; it goes with the account.
CREATE TABLE IF NOT EXISTS subscriptions (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  plan          TEXT NOT NULL,
  period        TEXT NOT NULL CHECK (period IN ('month','year')),
  status        TEXT NOT NULL CHECK (status IN ('active','grace','ended')),
  period_start  TIMESTAMPTZ NOT NULL,
  period_end    TIMESTAMPTZ NOT NULL,
  paid_vnd      BIGINT NOT NULL DEFAULT 0,
  auto_renew    BOOLEAN NOT NULL DEFAULT TRUE,
  cancel_at_end BOOLEAN NOT NULL DEFAULT FALSE,
  next_plan     TEXT,
  next_period   TEXT,
  reminded_at   TIMESTAMPTZ,
  renewal_order TEXT,
  -- The day the billing cycle is counted from (set when a plan starts, kept by renewals), so a short month does not move the billing day.
  anchor_at     TIMESTAMPTZ,
  -- The order that last started or renewed this period: an activation is applied once.
  last_order    TEXT,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Credit codes the owner hands out. `used` only rises inside the redeeming statement.
CREATE TABLE IF NOT EXISTS promo_codes (
  code        TEXT PRIMARY KEY,
  credit_vnd  BIGINT NOT NULL CHECK (credit_vnd > 0),
  max_uses    INTEGER NOT NULL CHECK (max_uses > 0),
  used        INTEGER NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Who used which code. The primary key is what stops a second use by one account; user_id
-- has no foreign key, so a deleted account leaves its use on record.
CREATE TABLE IF NOT EXISTS promo_redemptions (
  code       TEXT NOT NULL REFERENCES promo_codes(code) ON DELETE CASCADE,
  user_id    TEXT NOT NULL,
  redeemed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (code, user_id)
);
CREATE SEQUENCE IF NOT EXISTS receipt_seq;
-- Receipts for money received, numbered SZR-<year>-<seq>. Kept after the account is gone
-- (a record of money) but without the buyer's details: buyer_sealed is cleared on delete.
CREATE TABLE IF NOT EXISTS receipts (
  number       TEXT PRIMARY KEY,
  user_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  transfer_id  BIGINT REFERENCES sepay_transfers(id) ON DELETE SET NULL,
  order_id     TEXT,
  amount_vnd   BIGINT NOT NULL,
  lines        JSONB NOT NULL,
  buyer_sealed TEXT,               -- crypto v2, bound to ['billing-profile', userId] (the profile's context)
  issued_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS receipts_user_idx ON receipts (user_id, issued_at DESC);
-- One receipt per transfer, so a retry that finishes a transfer cannot issue it twice.
CREATE UNIQUE INDEX IF NOT EXISTS receipts_transfer_once ON receipts (transfer_id) WHERE transfer_id IS NOT NULL;
-- The electronic invoice asked of SePay for an order, and where it has got to. No foreign
-- key: it is a tax record and outlives the account.
CREATE TABLE IF NOT EXISTS einvoices (
  order_id       TEXT PRIMARY KEY,
  reference_code TEXT NOT NULL UNIQUE,
  tracking_code  TEXT,
  status         TEXT NOT NULL,
  error          TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A balance that leaves (with its account, by the cascade) is written off as a forfeit entry by the database itself, in the same
-- statement that deletes it. Done here rather than in deleteUser because a credit landing at the same moment as the delete creates
-- a balance row the delete's own snapshot never saw; the cascade still removes it, and without this the books would no longer balance.
CREATE OR REPLACE FUNCTION forfeit_balance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.vnd > 0 THEN
    INSERT INTO balance_entries (user_id, kind, delta_vnd, note) VALUES (NULL, 'forfeit', -OLD.vnd, 'account deleted');
  END IF;
  RETURN OLD;
END
$$;
DROP TRIGGER IF EXISTS balances_forfeit ON balances;
CREATE TRIGGER balances_forfeit AFTER DELETE ON balances FOR EACH ROW EXECUTE FUNCTION forfeit_balance();

-- ── Schema 54: file bytes in object storage ──────────────────────────────────
-- 54: file bytes in object storage (owner, 2026-11-20; docs/superpowers/specs/2026-11-20-r2-file-storage-design.md).
-- Why: base64 in Postgres made files the bulk of the database, and the database the thing that fills first.
-- A row's bytes are in exactly one place: `blob_key` set and `data` null, or `blob_key` null and `data` set
-- (a pending upload, `pending_until` set, is the one exception). Where they go is server/blobs/'s decision.
-- Deleting a row queues its key in `blob_trash`, by trigger, so no path that deletes a file, cascades
-- from an account included, can leave its object behind; the sweep empties the queue (emptyBlobTrash).
ALTER TABLE attachments         ADD COLUMN IF NOT EXISTS blob_key TEXT;
ALTER TABLE attachments         ADD COLUMN IF NOT EXISTS blob_etag TEXT;   -- what every read pins with If-Match
ALTER TABLE attachment_versions ADD COLUMN IF NOT EXISTS blob_etag TEXT;
ALTER TABLE attachments         ALTER COLUMN data DROP NOT NULL;
ALTER TABLE attachments         ADD COLUMN IF NOT EXISTS pending_until TIMESTAMPTZ;
ALTER TABLE attachment_versions ADD COLUMN IF NOT EXISTS blob_key TEXT;
ALTER TABLE attachment_versions ALTER COLUMN data DROP NOT NULL;
CREATE INDEX IF NOT EXISTS attachments_unmoved_idx ON attachments (created_at) WHERE blob_key IS NULL AND data IS NOT NULL;
-- The move's batches of versions still in the database, oldest first (server/blobs/move.js); without it every
-- batch, and every heartbeat's count of what is left, scans the whole table.
CREATE INDEX IF NOT EXISTS attachment_versions_unmoved_idx ON attachment_versions (created_at) WHERE blob_key IS NULL AND data IS NOT NULL;
CREATE INDEX IF NOT EXISTS attachments_pending_idx ON attachments (user_id, pending_until) WHERE pending_until IS NOT NULL;
-- The triggers below ask, on every rewrite, whether anything else holds a key; without these that is a
-- scan of both tables each time.
CREATE INDEX IF NOT EXISTS attachments_blob_key_idx ON attachments (blob_key) WHERE blob_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS attachment_versions_blob_key_idx ON attachment_versions (blob_key) WHERE blob_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS blob_trash (
  key       TEXT PRIMARY KEY,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- On UPDATE: an UPDATE that drops a key nothing else holds (a rewrite hands the old key to its version row first).
-- Said here rather than inside the body, where a `--` would outlive the statement splitter (test/schema.test.mjs).
CREATE OR REPLACE FUNCTION queue_blob_trash() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.blob_key IS NOT NULL THEN
      INSERT INTO blob_trash (key) VALUES (OLD.blob_key) ON CONFLICT DO NOTHING;
    END IF;
    RETURN OLD;
  END IF;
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

-- The words of a file too big to send a model whole (Task 4 review, I-2): read out of it once, the first time
-- a turn keeps it back, and kept here so later turns read no object and parse nothing. `words_etag` is the
-- `blob_etag` of the bytes they came from; once a rewrite gives the file another, the words are not used.
-- Capped at 120,000 characters, what a model is sent of a document's words (server/attachments.js).
ALTER TABLE attachments         ADD COLUMN IF NOT EXISTS words TEXT;
ALTER TABLE attachments         ADD COLUMN IF NOT EXISTS words_etag TEXT;

-- Preview pictures live in R2 too (owner, 2026-11-20: each kind of data where it fits best).
ALTER TABLE attachments   ADD COLUMN IF NOT EXISTS thumb_key TEXT;
ALTER TABLE project_files ADD COLUMN IF NOT EXISTS thumb_key TEXT;
-- The move's batches of previews still in a row, oldest first, and its count of what is left (server/blobs/move.js):
-- without these, each is a scan of the whole table.
CREATE INDEX IF NOT EXISTS attachments_thumb_unmoved_idx ON attachments (created_at) WHERE thumb_key IS NULL AND thumb IS NOT NULL;
-- The same for the previews on a project's shelf.
CREATE INDEX IF NOT EXISTS project_files_thumb_unmoved_idx ON project_files (created_at) WHERE thumb_key IS NULL AND thumb IS NOT NULL;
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

-- ── Schema 55 ────────────────────────────────────────────────────────────────
-- What a long prompt costs, where a provider's list says a model is dearer from some length
-- (CoArena's `pricing.overrides`; 1.36.0, Task 2b): a JSON list of { from, in, out } — the prompt
-- tokens it starts at, USD per million — shortest first. NULL when the price is one at any length.
ALTER TABLE shared_models ADD COLUMN IF NOT EXISTS price_over TEXT;
-- A fold of this conversation that could not finish (compact.js): which models, how many tokens there were by the estimate,
-- why, until when it is not asked again, and whether that was said. NULL once one has been made, and before any was refused.
ALTER TABLE chats ADD COLUMN IF NOT EXISTS fold_refused JSONB;

-- ── Schema 56 ────────────────────────────────────────────────────────────────
-- Guests (1.36.0, Task 7): somebody trying Ephapse without an account is a row with role 'guest' and no
-- email and no password (server/guests.js), made once Turnstile has passed. Only a guest may lack them.
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_credentials_unless_guest') THEN
    ALTER TABLE users ADD CONSTRAINT users_credentials_unless_guest
      CHECK (role = 'guest' OR (email IS NOT NULL AND password_hash IS NOT NULL));
  END IF;
END $$;
-- The guests' sweep reads them by role and age, and the people lists leave them out by role.
CREATE INDEX IF NOT EXISTS users_role_idx ON users (role, created_at);

-- ── Schema 49 ────────────────────────────────────────────────────────────────
-- Row-level security on every table here (harness audit, 2026-11-12). On Supabase the
-- tables in `public` are what its Data API (PostgREST) serves, and anyone holding the
-- project's public anon key may call it: with no row-level security, every table could be
-- read and written that way. Enabled with no policy, nothing reaches a row through those
-- roles. The app is unaffected: it connects as the tables' owner, which row-level security
-- does not bind unless forced, and a table it does not own cannot have it switched on (that
-- one is left alone rather than failing the whole schema). KEEP THIS BLOCK LAST, so a table
-- added above it is covered from its first deploy.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND NOT rowsecurity LOOP
    BEGIN
      EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', current_schema(), t.tablename);
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END LOOP;
END $$;

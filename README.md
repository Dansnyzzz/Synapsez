# Ephapse

A self-hosted, multi-user, multi-provider agentic AI workspace you drive from any device — including
your phone.

Bring your own API keys for **Claude**, **GPT**, **Gemini**, or **OpenRouter** (hundreds of models
under one key), pick a model per conversation, and let the assistant actually do the work: search the
web, read and edit your files, run commands, and remember what matters between sessions.

The interesting part is the split. The web app lives on Vercel so it is reachable from anywhere. The
tools that touch your computer run on your computer, in a worker you start and stop. Nothing on the
internet ever connects inward to your machine.

```
   Phone / laptop            Vercel                     Your PC (optional)
  ┌──────────────┐      ┌──────────────────┐        ┌─────────────────────┐
  │   Browser    │─────▶│  API + agent loop │◀──────│  Worker (polls out) │
  └──────────────┘  SSE └────────┬──────────┘  jobs └──────────┬──────────┘
                                 │                             │
                        Supabase Postgres               files · shell · git
                    chats · settings · job queue        inside one workspace
```

---

## What it can do

| | |
|---|---|
| **Any model** | Claude Opus 5 / Sonnet 5, GPT, Gemini, or anything on OpenRouter. Switch per conversation. |
| **Real tools** | `read_file`, `write_file`, `edit_file`, `delete_file`, `move_file`, `glob`, `grep`, `run_command`, `open_url`, `set_workspace`, `clipboard_read`, `clipboard_write`, `notify`, `system_stats`, `process_list`, `process_kill`, `launch_app`, `index_folder` on your machine; `create_file`, `update_file`, `web_search`, `web_fetch`, `search_docs`, `list_indexed` everywhere. |
| **Facts, not guesses** | `world_facts` (time, weather, exchange rates) always; on request through `load_tools`: `date_calc` (date maths, âm lịch both ways, time zones, holidays with Tết computed), `convert_units` (incl. sào, mẫu), `market_data` (crypto, US and Vietnamese stocks, VN-Index, gold), `place_lookup` (a place by name, what is nearby — restaurants, a dish, ATMs, "near me" — on a map with a list, and routes by car, on foot or by bicycle; OpenStreetMap), `read_feed` (RSS/Atom), `encyclopedia` (Wikipedia, vi/en), `text_tools`, `analyze_data` (CSV/JSON stats and group totals), `make_qr`, `http_request` (any REST API; writes ask first). All keyless. |
| **Browser sandbox** | A real browser the assistant drives — and you watch live in the app, frame by frame. |
| **Desktop control** | Drives real applications through the accessibility layer — Windows, macOS and X11. Off by default; see the warning below. |
| **Your machine** | Clipboard both ways, desktop notifications, processes, CPU/memory/disk health, launching apps — on Windows, macOS and Linux alike. |
| **Your documents** | Point it at a folder and it reads the lot — text, Markdown, code, PDFs, Word, Excel, PowerPoint — then finds the right passage by meaning, not by keyword. Files never leave except as the passages themselves. |
| **Quick launcher** | A hotkey anywhere on the desktop opens one box. Type the thought, press Enter, and the app takes it from there. |
| **Skills** | Teach a procedure once; it is offered back in every future conversation. |
| **Bot** | A team of long-lived bots, each with a name, a role, one of the app's pixel creatures (one another bot wears comes in a colour of its own), instructions you write, a memory it saves to on its own and scheduled tasks of its own. Every bot answers on the model in the top bar, and a bot's chat is the home chat itself — live thinking, files, the modes and incognito (2026-11-10). Chief, the main bot, keeps the cosmic whale, cannot be deleted, and sets the team up when you ask it to — it creates bots and group chats. In a group chat the admin answers first and hands work to others with `@Name`; the member posts its result and the admin answers what came back (at most six hand-offs per message; one Stop stops them all). Bot settings shows usage by time, by bot and by model; what it saves or deletes shows at once, with a line saying so. A bot or group Chief makes is in the list the moment its step lands, the step wearing its face; a group says in its own log what changes in it (made, joined, left, renamed, a new admin), and in its box `@Name` is bold in that bot's colour (2026-11-10). |
| **Automations** | Scheduled tasks and workflows, on one page with two tabs (the rail's clock). |
| **Scheduled tasks** | Daily or weekly work that runs unattended, into a conversation you read later. |
| **Workflows** | Several steps in order, run unattended, where each step sees what the last produced. It keeps its position: a run cut off at step three carries on at step three rather than sending the same email twice — and a step that was interrupted mid-flight is never repeated automatically, because nothing can tell you whether it had already happened. The shelf names the step that stopped and why. |
| **Sub-agents** | Fan a job out to several read-only agents at once and gather the answers. |
| **Deep research** | For a question where being right matters more than being fast: it searches several angles, cross-checks sources, and answers through an internal proposer–critic–arbiter debate. Searches run in parallel; eight pages are opened and read (a page that refuses is replaced by the next, spread across independent sites), and only the passages that bear on the question are kept. Every conclusion carries a confidence — HIGH / MEDIUM / LOW / CONFLICTING, counted from independent sources, not guessed — and is checked against the page it cites: a figure the page never states marks the conclusion down. Any claim with no source is flagged. It keeps time for the debate and always finishes with a report — from the last draft if the clock runs out. The full transcript is kept for audit. Runs on the conversation's own model, so it is affordable on a free one. |
| **Light and dark** | Follows your system by default; `Settings → General → Theme` overrides it per browser. |
| **Your computers** | Pair as many machines as you like with an eight-character code. Sign in anywhere and they are there. |
| **New-model alerts** | The daily scan spots a genuinely new release and tells you once, with the details — take it as your default or turn it down. |
| **Photos and files** | Attach screenshots, PDFs, Word, Excel, PowerPoint, code or logs — from the `+`, by pasting, or by dropping them on the window. Office documents are read out and previewed in the app. |
| **Documents it writes** | Ask for a report, a quotation or a deck and it makes the file: `.docx`, `.xlsx`, `.pptx`, Markdown, CSV, HTML or JSON. Preview it in the conversation, download it, or ask for a change — same file, not a second copy. |
| **Workspace files** | Browse the folder on your machine from the app, open a file, edit it, save it, make one, delete one — through the same worker tools the assistant uses, so the same workspace confinement applies. |
| **Arithmetic it does not guess** | Totals, averages and percentage changes are worked out rather than recalled, and the answer comes back with the expression beside it so the working can be checked. Getting a sum wrong is the oldest failure a language model has, and one wrong total puts every number near it in doubt. |
| **Reading a page for the facts** | Point it at a competitor's pricing page and ask for the plans: it reads the page in a call of its own and returns just the structured answer, instead of pasting twenty thousand characters of navigation and cookie notice into the conversation for every later turn to carry. If the page does not say, it says so rather than guessing. |
| **Charts** | Numbers become a chart drawn to scale — bar, horizontal bar, line, donut or stacked — with axes, a legend and every value labelled. The assistant supplies the data and the drawing is done in code, so a chart looks the same whether a flagship or a free model asked for it, and the palette is one checked for colour-blind separation rather than picked by eye. |
| **Diagrams** | Boxes-and-arrows diagrams (flows, architectures, pipelines) are arranged for you: the assistant gives the boxes and the lines between them and Ephapse lays them out and draws them, so each box has its own place and every line starts and ends on its box. Sequences, timelines, layouts, trees and mind maps are drawn by the assistant from tested recipes. Every hand-drawn picture is checked before you see it; if a line misses or boxes overlap, the assistant draws it once more, and if it does not, the first drawing is shown as it was. The recipes are tested in dark mode and at narrow widths. |
| **Artifacts** | A page the assistant writes `runs` — a calculator, a chart, a mock-up — sandboxed with no network and no access to your session. Edit the code beside it and save; every artifact ever made is on one shelf in the menu bar. |
| **Search that survives** | Exa, then DuckDuckGo, then Tavily, then Brave. The first that answers wins, the reply says which one did, and DuckDuckGo is paced so it does not get the address blocked. |
| **Spare API keys** | Several keys per provider, tried in order until one answers. Once words of an answer are on the screen nothing is started over them: they stay, the answer is said to have been cut off, and Continue carries on from its last character, writing nothing twice. Work with nobody there to press it — a schedule, a workflow, a group's round with no page, Telegram — is carried on once from the same place. A rate limit is waited out rather than mistaken for a dead key, a key already known to be resting is skipped rather than asked again, and when every key is limited you are told the time the first one frees up. |
| **A queue, not an interruption** | Type while it is working and the message waits above the composer, then goes when the turn ends — or when you press stop. Interrupting is still one press away, on the queued line. |
| **File panel** | A document the assistant makes opens *beside* the conversation on its own — Word as pages, spreadsheets as a grid with frozen headers, decks as slides with their notes, figures and all, PDFs in the browser's own reader. Open it in Word or Excel on your machine, show it in a folder, copy it with its formatting intact, or Print → Save as PDF. Every version it ever wrote is one press away. |
| **Housekeeping** | Expired codes, unsent uploads, finished tool jobs and stale throttle counters are swept without being asked. |
| **Connectors** | Google (Gmail, Drive, Calendar, Docs, Sheets, Forms, Tasks, Contacts) by signing in; GitHub, Notion, Slack, Telegram and more via a pasted token. |
| **Interruptible** | Keep typing while it works. A new message is picked up at the next step, so you can change your mind mid-task. |
| **Approval gate** | Ask before anything that changes your machine, auto-run everything, or read-only. Your call — from the control beside the send button. |
| **Auto-compact** | Long conversations fold their older turns into a summary before the window fills. A ring in the header shows how full it is; what it keeps word for word is measured by size, not by a count of turns (see "Long conversations"). |
| **Live plan** | The assistant keeps a visible task list as it works through multi-step jobs. |
| **Reasoning** | Streamed and collapsible, for models that expose it. |
| **Memory** | Notes read back at the start of every conversation, project notes first, within a budget; `memory_search` for the rest. Identifiers are never saved and sensitive topics only if you allow it. Every note editable in Settings → Memory. |
| **Earlier conversations** | `search_chats` looks back through what was said, scoped to the project you are in, as Claude's chat search does; `read_chat` reads more of one it found. Switchable. |
| **Incognito** | A conversation kept out of history, search, export and memory, deleted when you leave it. |
| **Your data** | Export everything as one file; import conversations from Claude, ChatGPT or another Ephapse; delete the account; a security record of sign-ins, key and privacy changes; automatic deletion after 30–365 days if you want it. |
| **Phone-first** | Responsive down to small screens, safe-area aware, installable to the home screen. |
| **Cost** | Token counts every turn, and dollar estimates where pricing is known. |

---

## Quick start — on your own computer

No database to install and no Vercel account needed — Postgres runs in-process, stored under `./data`.

```bash
git clone <your-repo-url> ai-remote
cd ai-remote
npm install
npm start
```

**One command, one terminal, everything at once.** `npm start` brings up every piece you have
configured and labels their output so they can share a terminal:

| Piece | Runs when | What it gives you |
|---|---|---|
| Web app | always | The UI, at `http://localhost:5173` |
| Machine worker | always — `--no-worker` opts out | Paired, it connects. Unpaired, it shows a code and waits. |
| Cloudflare tunnel | `npm run share` | A public HTTPS URL for the local app |

They are independent, so running all three together is the normal case rather than a special one.
`Ctrl+C` stops the lot.

Open the printed address, create an account (the first one becomes the administrator), and add a
provider key in Settings. Then open the LAN address on your phone — same Wi-Fi — and you have the
remote.

> Running locally you need **no worker at all**: the app process is already on your machine, so the
> admin account gets the file and shell tools directly. A worker is only for reaching this computer
> *from somewhere else*.

Set `WORKSPACE` in `.env` to the folder the assistant works in — or leave it and change it later from
**Settings → Computers**, which is the point: the folder is a setting, not something you restart for.
On a local run the **admin** account gets the file and shell tools directly, with no separate worker
to start.

---

## Accounts

**Signing up is an email and a password.** Nothing else — no invite code, no shared secret to
remember. A code appears once at the start: **six digits emailed** to confirm the address before the
account is used (`EMAIL_CONFIRMATION`, on whenever a mail provider is configured). An address never
confirmed is held for a day and then free, and its real owner can claim it at once with *Forgot
password*. Event emails go only to confirmed addresses.

After that it is email and password, forever. A browser that signed in with the right password is
remembered for the account (an HttpOnly signed note, never a session), so strangers guessing from
many addresses cannot lock the owner out: the account-wide ceiling does not apply to it, the
per-address ones still do. A remembered sign-in lasts 30 days from your last visit (renewed at most
once a day, with that note renewed for a year), and one not remembered ends when the browser closes.

**Trying it without an account.** Since 1.36.0, where the deployment sets Cloudflare Turnstile's
two keys, a visitor whose browser holds no device note (nobody signed up or signed in with "Remember
me" there) lands in the chat: one message, answered by a free model, then sign up free, and the
conversation comes along. A browser that holds the note is sent to sign in instead. The rules are
under `GUEST_MODE` in the settings table; the owner's steps are in [docs/guests.md](docs/guests.md).

Registration is open by default. Set `ALLOW_SIGNUP=false` on a public deployment once the people you
want are in, and the door closes behind you — the very first account can always be created, or the
deployment would have no administrator.

The same Postgres runs everywhere: Supabase (or any hosted Postgres) when `DATABASE_URL` is set, and an in-process Postgres
(PGlite) stored under `./data` when it is not. Identical SQL, identical scoping, identical tests —
so a laptop and a deployment behave the same, and there is no second, weaker mode to reason about.

### The multi-user boundary

Letting other people in means one thing has to be airtight: **an account must never be able to reach
another account's computer.** So the worker is paired to an account, not to the deployment:

- Each computer is paired to an account with a one-time code and gets **its own** token. The server
  keeps only a SHA-256 digest, and the token never touches the browser — it goes to the machine.
- That token is what identifies whose machine is calling, and which one. Jobs are queued *and*
  claimed filtered by owner and by device, so a job can only ever be handed to the right machine
  belonging to the person whose conversation created it.
- Pairing runs the safe way round: a computer with no token can only ask to be adopted. It names no
  account and reads nothing. What attaches it is a signed-in person typing its code.
- Every chat, message, note and provider key query is filtered by the user id from the verified
  session — never by anything the client sent.

`npm test` runs that boundary as an executable test, across two accounts, one deliberately trying to
read the other's transcript, rename their chat, steal their worker's shell job, spoof a job result,
unpair their computer, move their working folder, replay a password-reset link, spend someone else's
reset code, spend someone else's recovery code, and slip past a quota. It also asserts which tools the
model is even shown, since a model cannot reach for a tool it cannot see. It runs the real SQL against
an in-process Postgres, so it catches a regression in the scoping rather than in a mock.

**Each person brings their own model key.** If you set `ANTHROPIC_API_KEY` and friends in the
deployment environment, they become a shared fallback for the accounts that may spend it, and only those
(1.36.0, "Who may spend the shared model keys" below): administrators, accounts on a paid plan once billing
is live, and guests trying Ephapse out. Every other account needs a model key of its own. Leave them blank
and each person enters their own in Settings → Providers, where it is encrypted with `ENCRYPTION_KEY` before storage.

If you do want to share a key, set `DEFAULT_MONTHLY_TOKEN_LIMIT` so nobody can run up your bill, and
override it per person in Settings → People. The cap applies **only** to accounts riding the shared
key — someone using their own is never limited, because it is not your money.

### Email

**A new account confirms its email with a code.** Since 2026-11-09, wherever mail can be sent, signing
up sends a 6-digit code to the address and the account is not used until it is entered (`EMAIL_CONFIRMATION`
turns this `on` or `off`; unset, it is on whenever a mail provider is set up). With no provider there is no
code, since nobody could receive one. An address never confirmed is held for a day, then released. Signing in,
or signing up again with the password chosen, sends a fresh code; codes count against the same limit as
"Send a new code" (five an hour per address and account, twenty for the account).

Email is used for three things: those confirmation codes, letting somebody who forgot their password get
back in, and the assistant's `send_email` tool. Pick one backend, or none:

| Backend | Set | Notes |
|---|---|---|
| **Gmail** | `GMAIL_USER`, `GMAIL_APP_PASSWORD` | The deployment's own Gmail mailbox. The password is an **App Password** (Google Account → Security → 2-Step Verification → App passwords), not the account password; spaces in it are ignored. Uses `smtp.gmail.com:465`. |
| **Resend** | `RESEND_API_KEY` | Plain HTTPS. Sends only from a domain you have verified with Resend, so not from a gmail.com address. |
| **SMTP** | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Any other provider. Wins over the Gmail variables when both are set. |
| **Console** | nothing | Mail is printed to the server log. Fine locally for a reset code — and `send_email` refuses, saying the email was **not** sent, rather than pretending. |

**The sender is a full address on a real domain** (`EMAIL_FROM`, else the SMTP login): `addr@example.com` or
`Name <addr@example.com>`. A value that is not one, a local `@localhost` sender included, is skipped with a warning
in the log, and mail goes from the next setting, or Resend's test sender `onboarding@resend.dev` (1.33.3).

**`send_email` writes as the business, from the deployment's mailbox.** Every account shares the one
sending mailbox — a provider will not send as an address it has not verified. The From line carries the
name in `EMAIL_FROM` (for example `Elite Business <you@gmail.com>`), replies come back to that mailbox
(or to `EMAIL_REPLY_TO` when set), and the footer names the person who sent it — **never their own email
address**, which appears nowhere in the message or its headers. Putting the person's name on the From line
was tried and sent mail to spam: a display name that belongs to someone other than the address is what
impersonation looks like to a filter.

**What it looks like.** The body is written in Markdown and laid out by `server/mailTemplate.js` for
what the email *is*. There are sixteen kinds: a letter, thank-you, apology, follow-up or job application
looks like a person's email; a newsletter, report, announcement, alert, invitation, reminder, quotation,
invoice, confirmation, meeting notes or welcome is a card that opens with a galaxy-gradient header (the
logo, the kind's label and the title in white). The logo is the web app's own, scaled to 96px
(`scripts/email-logo.js`) and embedded in the message as an inline attachment, so it shows without an
"images are hidden" prompt. Behind white text (the header, a button) the colour is solid inline and the
gradient is laid on from the `<style>` block only where it is safe, so the text stays readable when a
mail app inverts colours and loses the styles — Gmail's translated view, a forwarded copy, a non-Google
account in the Gmail app. The assistant
names the kind from the request, or it is inferred from the subject, the opening words and the structure.
Details (`Label: value`) become a card, totals are highlighted, `- [ ]` items a checklist, a lone link a
button, a line that is only **bold** a section heading, and a column of figures is right-aligned. The footer
names the sender in the language the message is written in, beside a plain-text part. The password-reset
email is in the account's language (or the browser's, when none was chosen). Mail sent through the `gmail`
tool, from the person's own account, is formatted the same way with no header, brand or footer. It is built from
tables and inline styles, at most 600px wide, with no images, web fonts or scripts, because that is what
renders identically in Gmail, Outlook and phone mail apps and loads nothing a spam filter scores.

**Landing in the inbox rather than spam** is mostly decided by the sending domain, not the code. A
consumer Gmail address sending automated mail to people who have never written to it will sometimes be
filtered, whatever the message says. Recipients can fix it for themselves (mark as not spam, add the
address to contacts). The lasting fix is a domain of your own sent through Resend with SPF, DKIM and
DMARC set up, and `EMAIL_FROM` on that domain. Asked to "email it to me", it sends to the address the
account signed up with; otherwise to exactly the address, or up to ten addresses, the person gave. A
refusal from the mail provider is reported as a refusal.

The reset email carries **both a six-digit code and a link** — type the code back into the tab you
already have open, or click through, whichever suits. On a phone the code is usually faster.

### Two-factor authentication

**No longer offered in Settings (2026-11-01).** The owner judged it more than this app needs, so there
is no way to turn it on from the interface. The server side stays: an account that turned it on
before still signs in with its code (or one of its ten single-use **recovery codes**, stored only as
digests), and for that account alone Settings → Account shows a row to turn it off — which needs the
password *and* a live code. The setup routes (`/api/account/2fa/setup`, `/confirm`) still answer;
nothing in the app calls them.

The implementation is plain TOTP (RFC 6238) using Node's own crypto — no dependency, and the test
suite checks it against the RFC's published vectors, because an authenticator that disagrees with the
standard by one digit is worse than none at all.

Both are single-use, expiring (24 hours to confirm, one hour to reset), and stored only as a SHA-256
digest, so a database dump cannot be replayed as a login. Using one burns the other. A code is scoped
to one account, so it only has to be unguessable for that account within its short life. Changing a
password invalidates any outstanding reset link. "Forgot password" answers identically whether or not
the address exists, so it cannot be used to find out who has an account here.

---

## The model library

**A model can be listed and still refuse to run.** Google's own catalogue still returns
`gemini-2.5-flash`, and calling it answers *"no longer available to new users"* — so a named version
is a catalogue entry with an expiry date nobody is told about. Two things follow from that:

- The built-in Google entries are the **`-latest` aliases**, which Google rotates as models change,
  rather than version numbers that quietly stop working.
- `POST /api/models/audit` calls every built-in with your own key — one token in, one token out —
  and says which run, which are gone, and which were refused for a reason that is about the key
  rather than the model. Listing cannot answer that question; only calling can. (It no longer has a
  button: Settings lost its Models tab to Languages, and the header chip is the one place to choose.)

And when one does fail mid-turn, the provider's nested JSON is unwrapped to the sentence inside it
and the model is named, instead of a wall of escaped braces arriving halfway through an answer.
Send `inclusionai/ling-3.0-flash:free` — or the model's OpenRouter URL — to `POST /api/models` and it
is verified against OpenRouter's live catalogue, then **saved for everyone**. One person finding a good free model makes
it selectable for the whole deployment, with no link to paste again.

Two filters are applied on import, both for the same reason — a model in the picker should actually
work:

- **Text output only.** A handful of models emit images or audio, which this app cannot display.
  Vision models are kept: they read images but reply in text.
- **Tool calling required.** Acting on your behalf is the point of this app, and a model without tool support
  degrades into a chatbot that promises to do things and then does nothing. Adding one by id is
  refused with an explanation rather than silently accepted.

The library also **refreshes itself once a day**, so new free models appear without anyone pressing
anything. On Vercel that is a cron job; the app also catches up on its own if the library is more than
a day stale when someone opens the picker, so it is never empty or badly out of date.

> Vercel's Hobby plan caps how *often* a cron may run, not how many you get: 100 jobs per project,
> each at most once a day. Both this refresh and the scheduled-task cron are daily, so **both of them
> run on the free plan** — you are not choosing between them. Hobby fires within the hour rather than
> on the minute, which nothing here needs.
> Set `CRON_SECRET` so neither endpoint can be hammered by anyone who finds the URL.

### Picking one

The first choice is **which provider**, because that is what decides which of your keys pays:

| | |
|---|---|
| **Anthropic**, **OpenAI**, **Google** | The built-in models, billed to your own key for that provider. |
| **OpenRouter** | The shared library — hundreds of models, including the free ones. Vendor chips (GPT, Qwen, Gemini, Claude, Mistral…) narrow it further. |
| **All** | Everything at once, built-ins first. |

Combinations that cannot match say so rather than showing an empty list: Anthropic has no free tier,
because those models bill to your own key, and the picker tells you to look under OpenRouter instead.

Within a provider the picker splits **free from paid** rather than interleaving them, and sorts newest
first by release date. The search box reads intent out of what you type:

| You type | What it does |
|---|---|
| `free claude` | free tier, Anthropic only |
| `>200k` | context window of at least 200,000 |
| `<$1` | at most $1 per million input tokens |
| `free gemini flash` | free tier, Google, matching "flash" |

Only the leftover words become a text search, so the filters and the words cooperate instead of
fighting each other.

### Auto

**Auto** at the top of the picker is OpenRouter's own free router,
[`openrouter/free`](https://openrouter.ai/openrouter/free). OpenRouter chooses a free model for each
message from the ones that are up right now and that support what the message needs — tool calling,
and reading images when one is attached — so there is nothing to toggle. It needs an OpenRouter key;
with none usable (or every one rate limited) Auto cannot run, and the turn gives way as any model that
cannot run does (see "When the chosen model cannot run"): never to a paid model.

---

## Languages

**Settings → General → Language** switches the whole interface, and the choice follows your account onto every
device. English and Vietnamese are complete — every label, hint, placeholder, tooltip, notification,
and the sentences the server itself writes (errors, status lines while a turn runs, why an action
needs approval, connector help).

Two tests keep it that way. `test/i18n.test.mjs` walks `index.html` and fails on any visible text,
placeholder, title, aria-label or alt that no `data-i18n*` attribute covers, and on a key used by any
module but missing from either dictionary. `test/server-i18n.test.mjs` reads every sentence out of
the server's source (`scripts/server-messages.js`) and fails on one with no entry in
`server/i18n/vi.js`, or a translation that drops a value.

The server translates at the points a sentence leaves it — the `error` of every JSON response, the
events of the agent stream, a few help-text payloads — using the `X-Language` header the browser
sends. Text the server did not write, such as a provider's own error or a file name, is passed through
unchanged.

---

## The browser sandbox

Ask for a YouTube video and you get one: the assistant opens a real browser, and a panel in the app
mirrors it live while it works. What you see is not a rendering of what it *says* it did — it is a
screenshot of the page it is acting on.

It steers by **element reference, not pixels**. Before every action it takes a numbered snapshot of
everything on screen, and clicks "7" rather than a coordinate. Text models read a list far better than
they read positions out of an image, and a page that shifts underneath breaks a coordinate but not a
reference.

```
browser_open   open a page                 browser_scroll  only what is on screen is listed
browser_look   re-read it, numbered        browser_wait    let a video play while you watch
browser_click  click element [7]           browser_close   shut it down
browser_type   type into element [3]
```

**It uses a browser you already have.** `playwright-core` drives installed Chrome or Edge, so there is
no 400MB download. Set `BROWSER_HEADLESS=false` if you want the window on your desktop as well as in
the app.

**Frames come from Chrome's compositor, not a screenshot loop.** The sandbox subscribes to Chrome's
own screencast, so frames arrive when the page actually repaints — measured at 34–48 fps on a
continuously animating page, against about 2 for a screenshot timer, and costing nothing at all while
the page sits still. `SCREEN_EVERY_NTH` (default 1) trades smoothness for bandwidth.

### It works on the computer you are sitting at

With a laptop and a desktop both paired and both online, the assistant used to act on whichever had
checked in most recently — so you would sit at the laptop, say "open that file", and watch nothing
happen because it opened on the machine at home.

The worker answers one question on `127.0.0.1:8765`: *which computer is this?* A browser cannot know
what machine it is running on, but it can ask loopback, and the only thing answering there is a
worker on that very machine. The page passes the answer along with each message.

Three constraints on that endpoint, each closing a hole:

- **Bound to `127.0.0.1`**, not `0.0.0.0` — nothing else on the network can ask, which matters on
  cafe wifi.
- **It cannot be told to do anything.** One route, GET only, returning an identifier. There is no
  verb there to abuse.
- **CORS names exactly one origin**: the deployment that worker answers to, matched in full rather
  than by prefix. With `*`, every site you visit could quietly learn that you run Ephapse and what
  your machine is called.

Order of precedence when choosing a machine:

1. **One you pinned** with *Work on this one* — an explicit choice is not something software may
   quietly override, and "always use the one at home" is a real thing to want. *Follow me instead*
   clears it.
2. **The computer this browser is on.**
3. **Whichever answered most recently** — the old behaviour.

If the worker is not running, the port is taken, or the browser refuses the request, nothing breaks:
no hint is sent and the old behaviour stands. `WORKER_LOCAL_PORT=false` turns the endpoint off.

### Starting at login

`node scripts/autostart.js --install` — done for you by the one-line setup. The worker starts when
you log in, with no window, so the computer is simply there rather than there until the next reboot.

On Windows it is a per-user `Run` entry, **not** a scheduled task and **not** a service. A service
runs in session 0, which has no desktop for the `desktop_*` tools to act on; and
`schtasks /SC ONLOGON` fails with "Access is denied" for an ordinary account, which is fatal for a
setup line a stranger is asked to paste. The `Run` entry needs no elevation and shows up in Task
Manager → Startup, where somebody who has forgotten what it is can switch it off.

`--uninstall` removes it, `--status` says whether it is there. macOS (LaunchAgent) and Linux (systemd
user unit) are implemented but **have not been run** — there is no Mac or Linux box here to try them
on, and a tick for a code path that never executed would be worth less than this sentence.

Only one worker runs per computer. The second one exits with an explanation rather than quietly
fighting the first over the same browser and the same job queue.

### Watching it work

A run of browser or desktop actions is drawn as **one card, not one card per call** — "Used the
browser · 8 steps" — with each step as a sentence rather than a tool name: *Opened vercel.com*,
*Clicked Deploy*, *Waited 3 seconds*. Each carries a thumbnail of what the screen looked like when it
finished, so scrolling back through yesterday's session shows the pictures and not just the prose.

The run stays open while it is working and collapses when it ends. Prose between two runs splits
them, because that is the assistant stopping to say something — a real boundary between two pieces of
work, and folding across it would claim a structure the turn does not have.

Thumbnails are stored as attachments and referenced by id, never inlined into the transcript: a long
browsing session would otherwise put megabytes of base64 into a conversation that gets read back on
every load.

Desktop steps carry a picture as well, and it is the **live camera frame** rather than a capture of
its own — about 61KB against the browser's 4KB. That is a measurement, not an oversight: starting the
desktop capture host for a one-off shot takes **1516ms** on Windows, and paying that on every action
somebody is watching is a worse trade than 57KB.

Commands, Python and file work are drawn the way Claude draws them: one grey line when folded —
*Read 36 files, ran 34 commands (1 failed)* — and, open, a box of rows (*Read* **Figure_4.png**). A
picture the assistant looked at — `read_file` on an image, or `look_at` by file, address or path on
the cloud computer — is kept at 1600px with a thumbnail and **read by a model that can see in the same
step**. The folded line shows the newest three with "+N" for the rest; hovering one shows it larger,
and clicking opens a lightbox that pages through every picture in the run (arrows, Home/End, Esc, a
swipe on a phone). Browser and desktop screens page through the same lightbox. A picture whose header
claims more than 40 million pixels is refused before anything decodes it.

### The sandbox is not your browser

Two different browsers, and confusing them is the single easiest way to be surprised by this app:

| | `browser_*` — the sandbox | `open_url` — your browser |
|---|---|---|
| Whose window | The assistant's own, launched fresh | Your real Chrome, with your logins and tabs |
| Can it read the page | Yes | No |
| Can it click and type | Yes | No |
| Can it close the page | Yes | **No** |
| Mirrored in the panel | Yes | No |

So "close the browser" only ever closes the sandbox. If the assistant handed a page to *your* Chrome
with `open_url`, that tab is yours — it will say so rather than pretending, and can offer to close
the window with the desktop tools instead.

The panel labels every frame **sandbox** or **desktop**, and the ✕ beside that label closes the
sandbox immediately without waiting for a turn.

### Tabs, and not destroying what you were doing

The sandbox has real tabs. `browser_open` with `new_tab: true` leaves the current one alone, and
`browser_tabs` / `browser_switch` / `browser_close_tab` move between them.

This exists because of a specific failure: asking for a news site while music was playing used to
navigate the only tab there was, killing the audio. The assistant is told to open a new tab whenever
the current one holds something worth keeping.

It is also told to **work the site rather than the URL bar** — go to the page, type in its search
box, click the result — instead of assembling query-string URLs to skip the steps you are watching.

### You can take the controls

The ✕ in the panel closes the sandbox. The **🖰** button next to it hands you the mouse: click, scroll
and type straight into the mirrored page. Coordinates are sent as fractions of the frame, so a phone
showing a scaled-down mirror still lands where you tapped.

Off until you press it, because a stray click while reading should not land in a page the assistant
is midway through using. The panel outlines itself in green while you hold the controls.

Local runs only — routing every click through the job queue would take about a second each, which is
a telegram rather than a pointer.

### Sound, and where it comes out

The sandbox runs **headed and unmuted by default**, because headless Chrome is silent: it has no
audio output device, so a video "playing" in it is a series of frames and nothing else.

Two flags make a clicked video actually play:

- `BROWSER_HEADLESS=false` *(the default; a local `npm start` writes it)* — a real window, and
  therefore a real audio device.
- `--autoplay-policy=no-user-gesture-required` — Chrome does not count an automation click as a user
  gesture, so without this a clicked video sits on its first frame.

> **The sound comes out of the speakers of the machine running the worker.** It does not travel to
> the browser tab you are watching from — the mirror is JPEG frames and carries no audio track.
> Sitting at that machine, you hear it. Watching from a phone, you will not. Streaming audio to a
> remote viewer needs a WebRTC pipeline, which is not implemented.

**The window is parked off the edge of the desktop**, at coordinates no monitor covers — measured at
`-1680,0` against a desktop starting at `0,0`. It has to exist for there to be an audio device and a
compositor, but it does not have to be in your way, steal focus, or be closeable by accident. That
last one was a real failure: closing it by hand made every following tool call report "no page is
open". Chrome is launched with backgrounding and timer throttling disabled so an unwatched window
still renders at full rate.

Set `BROWSER_SHOW=true` to put it back on screen, `BROWSER_MUTE=true` for silence, or
`BROWSER_HEADLESS=true` for no window at all — and no sound.

### One browser per conversation

Each conversation gets its own `BrowserContext` — its own cookies, its own
`localStorage`, its own tabs. Two conversations running at once no longer share a
sign-in, and closing the browser in one leaves the other alone.

A context rather than a whole Chrome per conversation: roughly 20–50MB against
~250MB, so five conversations cost about 150MB instead of over a gigabyte. What
is given up is crash isolation, not session isolation. At most six are held at
once, and one nobody has touched for ten minutes closes on its own —
`BROWSER_MAX_SESSIONS` and `BROWSER_IDLE_MS` change both.

Sub-agents run without a conversation of their own, so they share one bucket
rather than each opening a browser.

**The browser is always a clean sandbox**, launched from the Chrome or Edge
already installed — no 400MB download, and nothing of yours in it. Two other
modes exist in the worker and are reachable only by setting `BROWSER_MODE` on
that machine: `profile` keeps a signed-in profile of its own, and `attach`
drives a Chrome you started with `--remote-debugging-port`. Neither is offered in
Settings, and neither is split per conversation — each wraps one real identity,
so there is nothing there to split.

### Watching it work

A run of browser or desktop actions is drawn as **one card, not one card per call** — "Used the
browser · 8 steps" — with each step as a sentence rather than a tool name: *Opened vercel.com*,
*Clicked Deploy*, *Waited 3 seconds*. Each carries a thumbnail of what the screen looked like when it
finished, so scrolling back through yesterday's session shows the pictures and not just the prose.

The run stays open while it is working and collapses when it ends. Prose between two runs splits
them, because that is the assistant stopping to say something — a real boundary between two pieces of
work, and folding across it would claim a structure the turn does not have.

Thumbnails are stored as attachments and referenced by id, never inlined into the transcript: a long
browsing session would otherwise put megabytes of base64 into a conversation that gets read back on
every load.

Desktop steps carry a picture as well, and it is the **live camera frame** rather than a capture of
its own — about 61KB against the browser's 4KB. That is a measurement, not an oversight: starting the
desktop capture host for a one-off shot takes **1516ms** on Windows, and paying that on every action
somebody is watching is a worse trade than 57KB.

Commands, Python and file work are drawn the way Claude draws them: one grey line when folded —
*Read 36 files, ran 34 commands (1 failed)* — and, open, a box of rows (*Read* **Figure_4.png**). A
picture the assistant looked at — `read_file` on an image, or `look_at` by file, address or path on
the cloud computer — is kept at 1600px with a thumbnail and **read by a model that can see in the same
step**. The folded line shows the newest three with "+N" for the rest; hovering one shows it larger,
and clicking opens a lightbox that pages through every picture in the run (arrows, Home/End, Esc, a
swipe on a phone). Browser and desktop screens page through the same lightbox. A picture whose header
claims more than 40 million pixels is refused before anything decodes it.

### The sandbox is not your browser

Two different browsers, and confusing them is the single easiest way to be surprised by this app:

| | `browser_*` — the sandbox | `open_url` — your browser |
|---|---|---|
| Whose window | The assistant's own, launched fresh | Your real Chrome, with your logins and tabs |
| Can it read the page | Yes | No |
| Can it click and type | Yes | No |
| Can it close the page | Yes | **No** |
| Mirrored in the panel | Yes | No |

So "close the browser" only ever closes the sandbox. If the assistant handed a page to *your* Chrome
with `open_url`, that tab is yours — it will say so rather than pretending, and can offer to close
the window with the desktop tools instead.

The panel labels every frame **sandbox** or **desktop**, and the ✕ beside that label closes the
sandbox immediately without waiting for a turn.

### Tabs, and not destroying what you were doing

The sandbox has real tabs. `browser_open` with `new_tab: true` leaves the current one alone, and
`browser_tabs` / `browser_switch` / `browser_close_tab` move between them.

This exists because of a specific failure: asking for a news site while music was playing used to
navigate the only tab there was, killing the audio. The assistant is told to open a new tab whenever
the current one holds something worth keeping.

It is also told to **work the site rather than the URL bar** — go to the page, type in its search
box, click the result — instead of assembling query-string URLs to skip the steps you are watching.

### You can take the controls

The ✕ in the panel closes the sandbox. The **🖰** button next to it hands you the mouse: click, scroll
and type straight into the mirrored page. Coordinates are sent as fractions of the frame, so a phone
showing a scaled-down mirror still lands where you tapped.

Off until you press it, because a stray click while reading should not land in a page the assistant
is midway through using. The panel outlines itself in green while you hold the controls.

Local runs only — routing every click through the job queue would take about a second each, which is
a telegram rather than a pointer.

### Sound, and where it comes out

The sandbox runs **headed and unmuted by default**, because headless Chrome is silent: it has no
audio output device, so a video "playing" in it is a series of frames and nothing else.

Two flags make a clicked video actually play:

- `BROWSER_HEADLESS=false` *(the default; a local `npm start` writes it)* — a real window, and
  therefore a real audio device.
- `--autoplay-policy=no-user-gesture-required` — Chrome does not count an automation click as a user
  gesture, so without this a clicked video sits on its first frame.

> **The sound comes out of the speakers of the machine running the worker.** It does not travel to
> the browser tab you are watching from — the mirror is JPEG frames and carries no audio track.
> Sitting at that machine, you hear it. Watching from a phone, you will not. Streaming audio to a
> remote viewer needs a WebRTC pipeline, which is not implemented.

**The window is parked off the edge of the desktop**, at coordinates no monitor covers — measured at
`-1680,0` against a desktop starting at `0,0`. It has to exist for there to be an audio device and a
compositor, but it does not have to be in your way, steal focus, or be closeable by accident. That
last one was a real failure: closing it by hand made every following tool call report "no page is
open". Chrome is launched with backgrounding and timer throttling disabled so an unwatched window
still renders at full rate.

Set `BROWSER_SHOW=true` to put it back on screen, `BROWSER_MUTE=true` for silence, or
`BROWSER_HEADLESS=true` for no window at all — and no sound.


---

## The cloud computer

Each account has its own E2B machine, paused when idle and resumed as it was, memory and running
processes included. It is made from a template with what a person would otherwise have to install:
LibreOffice, ffmpeg, poppler, tmux, sqlite, ripgrep, jq, Noto and Office-metric fonts; numpy, pandas,
scipy, scikit-learn, matplotlib, plotly, openpyxl, python-docx, python-pptx, reportlab, pdfplumber,
opencv, Playwright with Chromium; and the `claude`, `codex` and `amp` command-line agents. What is
not there, the model can install, and what an account installs is put back on a new machine.

- **Older machines move themselves.** Memory is fixed when a machine is made, so one from an older
  template gets its home copied to a new machine, as the account and all or nothing (`moveMachine`).
- **It tidies up.** Caches and leftovers go every few minutes while the machine is awake, a file handed
  to the chat leaves the machine, and the model is told when the disk passes 80%. The tidy has three
  tiers by how full the disk is (below 70%, 70–85%, above): caches that fill themselves again go an
  entry at a time and never through a link, only real (ELF) core dumps go, what the cloud browser
  downloaded goes after a week untouched — never a file a card points at (`EPH_KEEP`) — and large
  files in `/tmp` are listed with the largest things, never deleted for their size. A file too large
  for the conversation stays on the machine, moved out of `/tmp`, `incoming/` or `downloads/` to
  `~/handed/` first so its card keeps working (`tidyScript`, `keptAside`).
- **What sandbox_run does beyond a command**: `terminal` keeps a REPL or an installer open between calls,
  `expose_port` gives a public address, `checkpoint` saves and restores (three at most), output streams
  to the row while it runs, and an exit code is explained. A file it was asked to deliver and could not
  find keeps the command's output rather than losing it.
- **Fair shares.** Each account's share of the month's credit is worked out on the 1st from the credit
  and the people using it, held for the month and usable on any day, so one person's long job does not
  spend everybody's (`e2bAccountAllowance`, `server/freeTier.js`; `server/freeShares.js`).
  `E2B_ACCOUNT_DAY_FLOOR` and the even daily split were replaced in 1.30.0.

Limits that are the machine's, not a choice: 2 GiB of memory plus a 1 GiB swap file, 10 GiB of disk. What
does not fit is what the model should say so about, or do with a tool outside the machine.

## Desktop control

The browser sandbox is contained. This is not: the `desktop_*` tools drive **real applications on
your machine** — the same mouse and keyboard you are using.

```
desktop_windows  list what is open          desktop_type    type into control [3]
desktop_launch   start a program            desktop_key     ctrl+s, alt+f4, f5
desktop_look     read a window, numbered    desktop_scroll  scroll the window
desktop_focus    bring one to the front     desktop_wait    let something finish
desktop_click    press control [7]          desktop_close   close a window
```

**Off unless you turn it on.** Set `DESKTOP_ACCESS=true` on the machine running the worker. While it
is off the tools are not merely refused — they are never shown to the model at all, and a model
cannot decide to reach for a tool it cannot see.

**It reads the screen through the accessibility layer** the operating system already exposes for
screen readers. That is the same trick as the browser sandbox: the assistant gets a numbered list of
real controls and presses number 7, rather than guessing where a button sits in a screenshot.
Coordinates exist as a fallback for controls that expose nothing.

Each platform gives up a different amount, and the tools say which rather than failing quietly:

| | Setup | Numbered controls |
|---|---|---|
| **Windows** | nothing — UI Automation is built in | yes |
| **macOS** | grant Accessibility rights once, to the terminal running the worker: System Settings → Privacy & Security → Accessibility | yes, through System Events |
| **Linux / X11** | `sudo apt install xdotool wmctrl` | **no** — X11 has no element tree without AT-SPI, so work by coordinate and keyboard shortcut |
| **Linux / Wayland** | `ydotool`, with access to `/dev/uinput` | no — Wayland deliberately stops one program driving another |

The mirror needs a screenshot program too: `screencapture` on macOS (built in, may want Screen
Recording permission), and `grim`, `maim`, `scrot` or ImageMagick on Linux.

**Numbers belong to the window they came from.** Acting on a stale number is not a harmless miss —
index 22 in a different application is a real control that will really be pressed — so the host
refuses a number whose window has changed rather than guessing. This was found the hard way: an early
version silently switched a tab in an unrelated Notepad window.

**Nothing here needs installing.** No native module, no compiler, no extra dependency — UI Automation,
SendInput and System.Drawing all ship with Windows. The host is one long-lived PowerShell process
speaking JSON lines, because spawning `powershell.exe` per action costs ~700ms of assembly loading
every time.

Every action still goes through the approval prompt under the default `ask` policy, and the
`readonly` policy leaves only `desktop_look` and `desktop_windows`.

---

## The live screen

One panel, two possible sources — the browser sandbox or the desktop — and whichever the assistant is
working in claims it, so there are never two capture loops running.

Frames are **pushed over an event stream**, not polled. The old path sent every frame through the
database and had the browser ask for one twice a second, which put a write and a read on the critical
path of something that should be a pipe. Polling remains as a fallback for serverless, where a
held-open connection per viewer is exactly what you cannot have and the frame may have been captured
by a different instance entirely.

**Capture stops when nobody is looking.** Watching is what tells the worker to keep going; close the
panel or hide the tab and the machine stops being read. On the desktop side an unchanged screen is
detected and not re-sent, so an idle machine costs nothing.

The desktop mirror draws the **mouse cursor** back in — `CopyFromScreen` composites the desktop
without it, and a mirror where things get clicked by nothing does not read as someone using a
machine.

| | measured |
|---|---|
| Desktop capture pipeline | 24ms grab + 6ms scale + 5ms encode at 1280×800 |
| Desktop mirror, screen changing | ~7.5 fps sustained, ~85KB per frame |
| Desktop mirror, screen static | no frames at all until something changes |
| Browser sandbox, page animating | 34–48 fps, ~10KB per frame |

`SCREEN_WIDTH` (default 1280) is the biggest lever on both bandwidth and rate; `SCREEN_FPS`
(default 10) caps the desktop mirror; `SCREEN_QUALITY` sets JPEG quality — default 55 for the desktop mirror
and a still screenshot, 58 for the browser's live view.

---

## Projects

**Projects** in the sidebar. A project is a name, standing **instructions**, a shelf of **sources**,
and its own conversations — and inside one, the assistant answers *from the documents* rather than
from what it half-remembers.

| | |
|---|---|
| **Instructions** | Carried into every conversation in the project. Who you are, what the job is, how answers should read. Nothing gets re-explained on Monday. |
| **Sources** | PDFs, Word, Excel, PowerPoint, text and code. Read at the moment you add them and kept as text, so any model can use them — not only the two that take a PDF on the wire. |
| **Conversations** | Started inside the project, and they stay in it. The header names the project so you can see an answer is grounded. |

**Answers only from the sources** is the default, and it is the point. Every claim has to name the
file it came from, quoted where the wording matters. When the sources do not cover the question, *"the
sources here do not cover that"* is the correct answer and the assistant is told so in as many
words — a plausible guess dressed as an answer is the one thing a project exists to prevent. The
other setting, *sources first then general knowledge*, is there for the research kind of project, and
it still asks for filenames.

> **This is a prompt, not a cage.** No arrangement of words makes a language model incapable of
> inventing. What it can do is remove every excuse: put the relevant text in front of the model,
> require a filename beside each claim, and make "not in the sources" an explicitly correct answer
> rather than a failure to avoid. A model given all three invents far less than one given a question
> and an instruction to be careful. Check anything that matters, in the source it names.

**A shelf that fits is sent whole** — the budget is generous for exactly this reason, because
everything is more accurate than an excerpt. Past it, the passages that match your question are
selected and put back in document order with `[…]` marking what was left out, and the assistant is
told not to read across a gap as though it were continuous. The search is plain term matching with an
inverse-document-frequency weight: no embeddings, so no second API key, no vector column, and nothing
to re-index when a file changes.

**A picture cannot be a source.** It is refused when you add it, with the reason — a source is
something that can be quoted, and a file that sits in the list looking like knowledge while never
being consulted is the worst outcome available. The same goes for a scanned PDF with no text layer:
refused at the moment of upload, rather than silently contributing nothing. Send those in a message
instead, where a model that can see will look at them.

**Deleting a project keeps its conversations.** They are a record of work, and they simply stop
belonging to a project. Nothing said is ever deleted by tidying a folder.

### One project, opened

Every way into a project — the shelf, the breadcrumb beside a conversation's title, the moment you
finish naming a new one — lands on the same page. The left column is the work: a composer that says
*"How can I help you today?"*, and under it the conversations this project has already produced,
each showing when it was last spoken in. Nothing is created until you send something; the
conversation comes into existence at its first message, carrying the project with it.

The right column is what the work reads from, and what it has produced.

| | |
|---|---|
| **Instructions** | The standing instructions, edited in place. |
| **Memory** | What the assistant has learned. A note picked up inside a project is filed **under that project** and read back only by its conversations; the account's own notes apply everywhere, including here, and each row says which it is. A project is exactly the scale at which a preference means something — "cite the article number" is true of a law project and false of the deck beside it — and pooled into one account-wide list those contradict each other. Where a name exists in both, the project's wins: the narrower context is the more specific instruction. |
| **Output** | Everything made in this project's conversations, newest first. Pressing one opens it in the same panel a file card in a transcript opens. The shelf used to list what was put *in* and nothing of what came out, so a report written last Tuesday lived only in the transcript that wrote it — and the account-wide Artifacts page is the wrong grain, being every project's output at once. |
| **Context** | The sources. `+` offers **Upload from device** and **Add text content**, and files can be dropped straight onto the dashed area. Half of what belongs on a shelf was never a file — a brief from an email, notes from a call — so pasting one in is a first-class way to add it. |

> Claude's version of that menu also offers GitHub and Google Drive. Neither exists here, and a menu
> entry that opens an apology is worse than no entry, so the list is the two things that work.

### Pinning, archiving, and the ⋮

Hover a project card and a **⋮** appears — invisible until then, because a menu button on every card
is furniture on a shelf whose whole job is to be scanned. The same four actions are on the project
page's own header, so the two never drift apart.

| | |
|---|---|
| **Pin** | First place on the shelf, whatever the ordering — including by name. A pin is a statement about the shelf, not about one way of reading it. |
| **Edit details** | Name and standing instructions, the same two fields creating one asks for. |
| **Archive** | Off this shelf and onto the archived one, with everything still in it. Choose **Archived** from the sort pill to see it; **Restore** brings it back. Archived projects are never mixed into the main list — that is the entire point of archiving one. |
| **Delete** | Permanent, set apart from the rest, and it asks. The sources go; the conversations stay. |

> This slot used to be the model library. The model picker is one press away on the header chip, so
> the sidebar goes to the thing you come back to across days.

---

## Photos and files

Attach with the `+` beside the composer, by pasting a screenshot straight into the box, or by
dropping files anywhere on the window. Previews appear above the composer; each can be removed before
you send, and a file with no caption is a perfectly good message — *"what is this?"* is implied.

A conversation takes any file. What happens to it depends on what the model can do, and the model is
always told, because the worst failure available is a file that uploads, appears in the bubble, and
is never actually looked at. The table below is what a model reads directly; anything else (a zip,
a database, an unusual format) reaches it as a note saying the file is there and how to open it on
the cloud computer, with a zip's contents listed.

**How much an account may keep.** Files are stored in the database (as base64, so a gigabyte of them is
about a third more on disk), or, once the deployment sets it up, in a Cloudflare R2 bucket (1.35.0;
[docs/r2.md](docs/r2.md)). Either way an account that is not an administrator keeps at most **0.5 GB** of them: uploads, files the assistant writes, and every earlier
copy kept for the version switcher all count, by their own size. A new upload, a new file, a new version
and a shared conversation's files copied in are refused with a 422 (`storage_full`) when they would pass
it, and the message names where to delete files: **Settings → Privacy → Your data** (Uploaded files and
Your artifacts). Pictures drawn from a file already kept (an Office file's rendering, a step's thumbnail)
are counted and never refused, a file that stays on the cloud computer does not count, and nothing already
stored is ever deleted: an account over the limit keeps what it has and cannot add until it is under.
**Settings → Usage** shows "Files: X of 0.5 GB"; administrators have no limit. `FREE_STORAGE_BYTES`
changes the figure.

**Sound and video** go directly to a model whose provider lists them as input, which the picker marks
("hears audio", "watches video"), if the format is one the wire carries: wav, mp3, aiff, aac, ogg, opus,
flac, m4a for sound, mp4, mov, mpeg, webm for video. Otherwise the composer says so before the send, and
the file can be opened on the machine with ffmpeg. They never go while personal details are hidden:
nothing can hide what is said in them.

**Big files** go straight from the browser to the account's own machine on a link signed for one path.
With files in the database that is anything over about 3 MB, because the host stops a request at 4.5 MB
and the database row at 5. With R2 (1.35.0) it is anything over 25 MB, since a file up to that goes
straight to the bucket instead. Up to 2 GB; deleted after 30 days
(`expireMachineUploads`) or with its row, and the whole machine goes with the account. Without E2B the
limit is the row's.

| | | |
|---|---|---|
| **Images** | png · jpeg · webp · gif | Native — on models that can see. About half the catalogue cannot; the picker marks the ones that can. |
| **Text and code** | md · csv · json · logs · source | Inlined into the prompt, so it works on every model, vision or not. |
| **PDF** | | Handed over whole to Claude and Gemini, which read the layout, the tables and the pictures. The OpenAI wire format — every model reached through OpenRouter, so most of the library — has no document part at all, so the **text is extracted and inlined** instead. Worse than being shown the page; enormously better than "I cannot read PDFs". |
| **Office** | docx · xlsx · pptx | Read here and inlined as text — headings and formatting from Word, sheets as tables with their dates and numbers intact, slides as bullets with their speaker notes. **No provider anywhere accepts one of these as a file**, so this is not a fallback; it is the only way in. |

A PDF with no text in it — a scan, or photographs of pages — has nothing to extract, and the
assistant is told exactly that rather than being handed an empty document: *"say so, and suggest a
model that can look at the pages themselves."* Extraction is Firefox's PDF engine (`pdfjs-dist`),
loaded only when a document actually needs reading, and the result is cached per attachment because
a conversation is re-read on every step and parsing the same file forty times to send the same
characters is pure cost.

A document **linked on a page** goes through the same two readers: `web_fetch` on a URL ending in a
PDF, `.docx`, `.xlsx`, `.xls`, `.ods` or `.pptx` opens it and returns its text, rather than the bytes
decoded as if they were prose. So a past exam paper or an annual report published as a PDF can be
quoted directly, and the tool says plainly when what came back is a picture rather than pasting it in.

Office documents are read by a reader written for this project — no dependency, and the same code
draws the preview. That last part is deliberate: **what you see and what the assistant answered from
are the same reading**, so the two cannot quietly disagree. A preview generated some other way would
eventually differ, and the difference would surface as the assistant appearing to lie about a
document open on your screen.

Spreadsheets have a second reader behind the first: **every Excel form people send** — `.xlsx`,
`.xlsm`, templates, the old `.xls`, `.xlsb`, OpenDocument `.ods`, an "Excel" export that is really an
HTML table — is read. Anything the reader here cannot open goes to [SheetJS](https://sheetjs.com)
(`server/office/sheets.js`), on a worker thread with a deadline and a heap of its own, and comes back
in the same shape, so the preview and the assistant still see the same thing. A formula whose result
was never saved shows as the formula.

The old binary `.doc` and `.ppt` are refused by name, with the fix attached: open it and *Save As* the
modern one. A password-protected file says that it is password-protected — and the assistant is told
to ask for the password to come off — rather than "unsupported".

Anything else is refused by name at the moment you pick it. Six files per message, 5 MB each, or 25 MB
each once files are kept in R2 (1.35.0).

**Every stored file opens.** Press the chip in a message — or the file card under an assistant turn —
and the viewer shows what it actually is:

| | |
|---|---|
| **Word** | As a page: headings, bold and italic, links, bulleted and numbered lists at their real depth, tables. |
| **Excel** | As a grid, with column letters and row numbers frozen where they belong, numbers aligned as numbers, and a tab per sheet. |
| **PowerPoint** | As slides in the deck's own order, bullets at their indent level, speaker notes underneath. |
| **PDF** | In your browser's own reader — better than anything this could build. A **Text** tab is one press away for the phone that will not render one inline, and for a scan, where "there are no words in this" is the answer. |
| **Text, Markdown, CSV** | Rendered, tabulated, or shown as source. An uploaded `.html` is shown as source and never rendered — see **Security**. |

**Print** is in the corner of the viewer, and it is also how you get a PDF: it prints the document
rather than the application around it, through your browser's own print dialog. There is no PDF
*writer* on the server, and that is a decision rather than an omission — one that got Vietnamese
right would need a Unicode font embedded in the deployment, and a document with □□□ where the
diacritics were is worse than no document at all. Your browser already has the fonts.

> **Not every model can be shown a picture**, and getting this wrong is not a
> worse answer — the provider rejects the whole request. On OpenRouter that comes
> back as a bare `404`, which reached one user as "not found" with nothing to
> connect it to the screenshot they had just pasted. So the capability is
> recorded when the library refreshes: the picker tags models that **see
> images**, the composer says so before you send, and if you send anyway the
> image is left out and the assistant is told why — which it can pass on.

The bytes live in their own table, not in the message. A conversation is re-read on every step of
every turn and searched as text, and a few screenshots inlined there would make both of those move
megabytes to answer questions that never needed them. The message keeps a list of ids; the browser
fetches a thumbnail, the provider layer fetches the data when it builds a request — and only for the
**eight most recent** attachments, because re-sending every screenshot from an hour ago on every turn
would quietly eat the context window. Older ones become a line naming the file, so the model knows it
existed and can ask.

---

## Documents it writes

Ask for a quotation, a report, a plan, a table of figures or a deck, and the assistant makes the
file. It appears as a card in the conversation — open it, download it, or ask for a change.

```
create_file  name: "Bao gia thang 8"  format: "docx"  content: "# Báo giá\n\n…"
update_file  file_id: "…"             content: "the complete new document"
```

| | |
|---|---|
| **Word** | `.docx` — headings, bold, italic, links, nested lists, tables, block quotes, code, page breaks. A4, with a stylesheet written into the file so it reads the same on every machine rather than picking up whatever that installation's Normal template says. |
| **Excel** | `.xlsx` — real numeric cells, so a column can be summed; real dates, so they sort; a frozen, filtered header row; column widths that fit what is in them. A table pasted in as text looks identical and is useless the moment anybody clicks AutoSum. |
| **PowerPoint** | `.pptx` — 16:9, one slide per heading, bullets at their indent level, speaker notes from block quotes. |
| **The plain ones** | `.md`, `.txt`, `.csv` (with a byte-order mark, so Excel reads UTF-8 rather than mojibake), `.html` (self-contained and styled, ready to print), `.json` (reformatted, which also validates it). |

**Everything is written in Markdown**, whatever comes out the other end. That is the one decision the
rest follows from: it is what a language model writes best, you can read the source, and one
converter feeds all four formats. A heading is a heading in Word, a sheet name in Excel and a slide
in PowerPoint. For a spreadsheet you can also hand it JSON —
`{"sheets":[{"name":…,"rows":[[…]]}]}` — or plain CSV, because a model asked for a table may
reasonably write any of the three, and two of them being a mistake nobody explained is not a design.

**A change is a change, not a second file.** `update_file` rewrites the same document, keeping its id
and its place in the conversation, and the viewer shows the new version. The Markdown each file was
built from is stored beside it, which is what makes "change the last row" possible at all: the edit
starts from the words rather than from a parsed approximation of them. You can read that source
yourself — the **Source** tab in the viewer.

> `create_file` puts a file in the conversation. `write_file` puts one on your disk. They are
> different requests, and the assistant is told to say plainly which one it did.

**The model checks what it made.** A Word, Excel or PowerPoint file it writes is drawn and shown back to it on the next request, so a table cut in half or white words on white are seen before it says it is done; `look_at` does the same for any such file, and `read_file` for one on your computer. Drawing needs no Office and no system fonts (`server/office/look.js`), and pages share a picture only while they stay legible. With "mask personal details" on, the pictures do not go out, because pixels cannot be masked. Several things are not drawn faithfully, and each says so to the model: fonts other than the bundled stand-ins, SmartArt with no saved drawing, WordArt, and charts, which are redrawn from their saved numbers.

**No PDF writer**, for the reason in the previous chapter: make it a `.docx` or `.html` and use Print →
Save as PDF from the viewer. Also not attempted, and said plainly rather than half-done: images
inside generated documents, charts, headers and footers, and any layout beyond what Markdown
expresses.

---

### Changing a file you attached

Asked to change a file you sent, the model changes that file rather than making another
(`server/office/edit.js`, `update_file` with `cells` or `edits`). The change is made in the file's own XML:
comments, formats, hidden sheets and everything else stay, only the named cells or words differ, and a
check at the end refuses to deliver the file if anything else moved. A cell inside a merge says which
cell shows it. The original is kept as version 1. If it is unclear whether you wanted the same file or
a new one, the model asks.

## The workspace, from the interface

**Projects**, **Artifacts** and **Scheduled** are pages rather than dialogs: a shelf is somewhere
you go, and a sheet floating over the transcript is the wrong shape for that. One shell draws all
three, because the header is the same on each — a title, a way to search, a way to order, and the
one button that makes a new thing.

The magnifier in that header *becomes* the field rather than sitting beside it: a round icon with
nothing left to do next to a box that reads as a second, different search is one affordance too
many. Clearing it, or pressing Escape, gives the magnifier back and puts the shelf as it was.

**Workspace** in the menu bar opens the folder the assistant works in — on the machine running the
worker, which may be the one you are sitting at or one three countries away. Click into folders,
open a file, change it, press Save. New file makes one, and the ✕ on a row deletes it after a second
press.

The assistant has been able to do all of this since the beginning. What was missing was the person
in front of it being able to, without asking in prose and waiting a turn.

> **It is the same door.** Every one of these routes runs a worker tool — the same ones the
> assistant calls — so the workspace confinement, the symlink resolution and the per-account queue
> scoping are inherited rather than reimplemented. There is no second path to anybody's disk, which
> is the only way to be sure the second one is not weaker. A path that climbs out with `..`, an
> absolute path to somewhere else, another account asking for your machine: all refused, and
> [covered by tests](test/workspace.test.mjs).

What it deliberately does not do: move, rename, or search across files. The assistant does those
A file can be renamed or moved from the same row — one control, because they are one operation:
the path is handed to you as it stands, and changing the last segment renames while changing
anything before it moves. It refuses to overwrite unless told to, works across drives, and allows a
case-only rename, which Windows and macOS otherwise make impossible by reporting the file as
already existing at its own new name.

**Search** across the files is in the header. Plain text, not a pattern — somebody typing `a.b`
means those three characters — grouped by the file each hit is in, with line numbers that open the
file where the match is. A real regular expression is one line away in the chat, where `grep` lives.

Two things are refused rather than half-done. A **binary file** is not opened for editing — showing
mojibake somebody might then save over the original is worse than saying no. And the **workspace
root itself** cannot be deleted, because every other path resolves against it.

`delete_file` is new, and the assistant has it too: deleting used to mean `run_command` with `rm` or
`del`, which is a shell invocation graded by a pattern list and spelled differently on every
platform. As a named tool it is checked like every other file operation, says exactly what it
removed, and is classified as always worth stopping for — the one thing that cannot be undone gets
the one prompt nobody skips.

---

## Artifacts — things that run

`create_file` with `format: "html"` and real markup makes something you can **run** in the
conversation: a calculator, a chart, a small tool, a mock-up of a page. It opens running, with its
code one press away, and **Artifacts** in the menu bar is every one ever made — across every
conversation, because a week later the file is what you remember and the chat it came from is not.

| | |
|---|---|
| **Runs** | `.html` with markup in it. One self-contained page: inline styles and script, nothing fetched. |
| **Reads as source** | `.js`, `.ts`, `.py`, `.sql`, `.css`, `.sh` and the rest — stored exactly as written. |
| **Still a document** | `.html` with *Markdown* in it becomes a styled article instead, so both readings of "make me a web page" work. |
| **Editable** | The Code tab is a text box with a Save button. Saving rebuilds the file — the same operation the assistant performs, reachable without asking for it in prose and waiting a turn. |

> **The security model is one missing word.** An artifact is served under
> `Content-Security-Policy: sandbox allow-scripts` — and deliberately **not** `allow-same-origin`.
> That puts the page in an opaque origin: it cannot read this app's cookies or storage, cannot call
> the API as you, and cannot reach the network at all. It computes and it draws. Everything else —
> `connect-src 'none'`, the `sandbox` attribute on the frame, running only files the assistant
> wrote and never an uploaded page — is belt and braces on top of that one omission.

Not attempted, and said plainly: React and anything else that needs a build step, npm packages, and
network calls from inside an artifact. What runs is what one file of HTML, CSS and JavaScript can do.

---

## The file panel

Press any file — a document the assistant made, a photo you sent, a spreadsheet, a deck, a PDF, a
page that runs — and it opens **beside the conversation**, in the same right-hand rail the plan and
the sandbox use. Not over it. A document is something you read *while* you keep talking about it:
quote a line back, ask for one number changed, look again. A sheet covering the transcript made
every one of those start with closing it.

`⤢` gives it the whole window and `Esc` gives it back. On a narrow screen it takes the screen,
because there is no second column to be beside.

### It opens itself

A document the assistant makes appears there without being asked for. The reason to ask for a
report is to read it, and the card in the transcript is one more press between the two.

Doing that naively is worse than not doing it, so the restraint is the feature:

| | |
|---|---|
| **Once per turn** | Closing it means closed, exactly like the plan panel. One that reappears every time the assistant saves is a fight, not a convenience. |
| **The last file, not the first** | A turn that writes a `.docx` and then an `.html` preview of it lands on the `.html`, rather than flickering through both. |
| **A rewrite refreshes, never pops** | `update_file` on the document already open is the same thing changed, so the panel re-reads it in place — keeping your tab and your place. That happens whatever the setting says: showing a stale rendering of a file that just changed is the one thing this panel exists to prevent. |
| **Never over what you were reading** | If you opened something yourself, it stays. Taking that away to show you something you have not asked about yet is the difference between helpful and rude. |
| **Never on a narrow screen** | Below 900px the panel *is* the window, and burying the conversation mid-turn is an interruption, not a preview. |
| **Never while an approval waits** | That prompt is the thing to read. |

**Settings → New documents** turns it off entirely.

> The rules live in one function with no DOM in it
> ([`autopreview.js`](public/js/autopreview.js)), which returns *why* as well as *whether* — "it did
> not open" is a support question, "it did not open because you closed it earlier this turn" is an
> answer. Each rule has its own case in [the tests](test/autopreview.test.mjs).

| | |
|---|---|
| **Word, Excel, PowerPoint** | Drawn from the *same reading the model was given* — so what you are looking at and what the assistant answered from cannot quietly disagree. A preview generated some other way would eventually differ, and the difference would surface as the assistant "lying" about a document open on the screen. |
| **Figures** | Pictures are read out of the document with their bytes and drawn where they belong, captions and all. Both markups — the modern `w:drawing` and the Word 97 `w:pict` still emitted by anything that has been through an old version — because a reader that knows only one shows a blank where half the world's figures are. A picture used twenty times is stored once. |
| **PDF** | In a frame, because every browser already has a better PDF viewer than this could be. The extracted text is one press away for the phone that will not render one inline, and for a scan that has no text at all — where saying so is the answer. |
| **Images** | As themselves. |
| **Code and Markdown** | Rendered or as source, and editable when the assistant wrote it. |
| **A page** | Running, sandboxed, with its code behind the `</>` toggle. |

### Open in Word, and Show in folder

A file the assistant made lives on the server, not on anybody's disk — so "Open in Word" has to
mean *write it out first, then hand it to the desktop*, and that is what the button does. It lands
in one predictable tray (`%LOCALAPPDATA%\AI Remote\files`, or the platform equivalent) rather than
in your workspace: the workspace is the assistant's, and dropping files into a project directory
because somebody pressed Open would be a surprise.

The button **names the application it will really use**, read from the file association rather than
guessed from the extension — so it says "Open in Excel" only when Excel is what will open. Where
that cannot be resolved cheaply, it says "Open". With no computer connected it says **Download**,
because an Open that fails when pressed is worse than not offering one.

> **A program is never handed to the shell.** `.exe`, `.bat`, `.ps1`, `.vbs`, `.lnk`, `.js`, `.sh`
> and the rest are refused by name, with the reason. A model can be talked into writing any of them
> and Open is one click with no confirmation behind it. **Show in folder** stays available for
> everything, because revealing a file executes nothing.

> **Show in folder was opening the wrong folder.** Explorer does not parse its command line the way
> everything else does — it reads the raw string rather than going through `CommandLineToArgvW` —
> and Node quotes any argument containing a space. `/select,C:\…\AI Remote\files\x.docx` therefore
> arrived as one quoted token, the switch was never recognised, and Explorer opened its default
> location every time. It looked like the feature half working, which is why it went unnoticed;
> the giveaway was fourteen windows all sitting on Documents. Fixed with
> `windowsVerbatimArguments`, and verified by reading back the location of the window it opens.

### Copy, and Print

**Copy carries the formatting.** The clipboard holds several renderings of the
same thing at once and the application you paste into picks — so a report copied
here and pasted into Word arrives with its headings, bold runs and tables
intact, while the same press in a code editor gives plain text. A spreadsheet
becomes a real table; a picture copies as the picture.

> It used to write plain text only, which flattened every document into one grey
> wall. Worse, Office previews carried no text at all, so Copy on a `.docx`
> found nothing and said so — which reads as a broken button rather than a short
> payload.

**Print → Save as PDF** is the road to a PDF, because there is no PDF writer on
the server: one that got Vietnamese right would need a Unicode font embedded,
and a document with boxes where the diacritics were is worse than no document.
The browser already has the fonts and a good exporter behind its print dialog.

The panel moves to the top of the document tree before the dialog opens, so what
prints is the document rather than the application around it — table headers
repeat on every page, rows and figures are never sliced across the fold, and
headings do not sit alone at the bottom of one.

> **The bug that made it useless:** an expanded panel is `position: fixed` with
> `height: 100dvh`. A fixed element is pinned to the viewport, and a viewport is
> one page — so page one printed and everything after it was silently dropped.
> Every `overflow` in the chain clipped whatever was left. All of it is undone
> under `@media print`, and the test measures the panel's height against its
> contents rather than trusting the eye.

### Versions

`update_file` rewrites in place and keeps the id — a quotation with one number changed is the same
quotation, and a second nearly-identical file is how the wrong one gets sent. But rewriting in place
also *threw the previous copy away*, so "put that number back" meant asking for the whole document
again and hoping.

Every rewrite now files the outgoing copy first. The panel grows a **v1 v2 v3** strip once there is
more than one; pressing an older one shows it as it was, and **Restore this version** puts it back.
Restoring is itself a rewrite, so the copy it replaces is kept too — going back is never
destructive, in either direction.

An earlier draft is shown read-only. It is a record, not a draft.

---

## Searching the web

Four engines, tried in order, and the first one that answers wins:

| | | |
|---|---|---|
| **Exa** | `EXA_API_KEY` | Neural search — returns the passage that answers the question rather than a page that mentions the words. First for that reason. |
| **Firecrawl** | `FIRECRAWL_API_KEY` | Web search with the search engines' own ranking, 2 credits for ten results, on Firecrawl's Free (1,000 credits a month) or Hobby (5,000) plan (this deployment's owner is on Hobby), each key kept to 95% of its own plan; past that only the owner's paid key answers, and only for a call billing has charged (an administrator's call that a plan or a balance covered) and under its monthly cap. With the ceilings on (the default), everyone else's calls never reach the paid key, so a member cannot run up the owner's Firecrawl bill. Second, and the engine fused in beside Exa from Extra high up. See "Firecrawl" below. |
| **DuckDuckGo** | no key | Free, so it sits ahead of the paid fallbacks: an outage on the good engine should not start spending credits. |
| **Tavily** | `TAVILY_API_KEY` | Paid safety net. |
| **Brave** | `BRAVE_API_KEY` | Paid safety net. |

An engine with no key is skipped, so the chain is whatever you have configured plus DuckDuckGo,
which needs nothing. `SEARCH_ORDER=tavily,exa` changes the order; that is the whole configuration.

**The answer says who found it**, and what failed on the way: *"3 results from Tavily after Exa,
DuckDuckGo failed"*. A silent failover is indistinguishable from the first engine having worked,
right up until the bill or the outage says otherwise — and when an engine refuses, the reason is
quoted in its own words rather than as a status code, because *"the provided subscription token is
invalid"* names the key to replace and *"HTTP 422"* does not.

**DuckDuckGo is paced.** It has no quota; the limit is enforced by blocking the address for a while,
and an assistant running three searches at once is exactly the traffic that triggers it. Requests
queue behind each other with `DDG_MIN_INTERVAL_MS` (4 seconds by default) between them, and a
rate-limit page — which arrives as a cheerful HTTP 200 — is treated as a failure and handed to the
next engine rather than reported as "no results".

### How far a search goes: the reasoning level

One table (`SEARCH_LEVELS` in `server/search.js`) that every engine reads, so they move together:

| Level | Results | Pages read | Passage per result | Exa type | Tavily depth | Engines |
|---|---|---|---|---|---|---|
| Low | 5 | 0 | 300 chars | `fast` | basic | one |
| Medium | 8 | 0 | 450 | `auto` | basic | one |
| High (default) | 8 | 2 | 600 | `auto` | advanced (3 passages a page) | one |
| Extra high | 10 | 3 | 800 | `deep` (expands the query itself) | advanced | two, merged |
| Max | 12 | 4 | 1000 | `deep-reasoning` | advanced | two, merged |

- **Exa** is asked the way Exa's own tools ask: highlights focused on the query, at the passage length
  above. `deep` and `deep-reasoning` also return Exa's grounded summary, passed on after the sources
  ("check it against the sources above"). A deep search that fails for any reason but the key is asked
  again as `auto`, so a slow deep path never costs the answer.
- **Two engines, merged** (Extra high, Max): two lanes go down the chain side by side — the first two
  engines that answer — and their lists are merged by reciprocal rank fusion. A page both found ranks
  higher and says *found by Exa and DuckDuckGo*; a paid fallback is asked only once the engines ahead
  of it did not answer.
- **`recency`** (day, week, month, year) and **`sites`** (up to five) hold every engine to the same
  span and sites, each in its own words: Exa `startPublishedDate`/`includeDomains`, Tavily
  `time_range`/`include_domains`, Brave `freshness` + `site:`, DuckDuckGo `df` + `site:`, Google in the
  question it is asked.
- `depth: quick` (links only, the fast path, one engine) and `depth: thorough` override the level for
  one call. Exa's deep types cost more per search than `auto`; that is what Extra high and Max are for.

**`web_fetch` through Exa.** A site that refuses this server (403, 429, 5xx) or sends a page that is
only script is read through Exa's `/contents` — what Exa's `web_fetch_exa` calls — when the deployment
has `EXA_API_KEY`. The answer says *read through Exa* and why; a 404 is not retried, a private address
never reaches Exa, and a readable page never goes there.

**Firecrawl** (`server/firecrawl.js`, 2026-11-11), on the deployment's `FIRECRAWL_API_KEY` and its free month:

- `web_fetch`: a page that refuses this server or is only script, read through Firecrawl's browser when
  Exa could not read it either — 1 credit a page, a PDF's first 5 pages at most. Said *read through
  Firecrawl* and why. The pages `web_search` opens by itself never go there; `extract` does.
- `site_pages`: a site's pages listed (`map`, 1 credit) or up to 10 of them read at once (`crawl`, a
  credit a page, stopped where the run runs short of time so nothing more is spent).
- `code_context`: its Developer Index — issues, pull requests, READMEs, documentation — when Exa found
  nothing (2 credits for ten).
- `research_index`: about 43 million paper abstracts (PubMed, bioRxiv, medRxiv, arXiv) — search, a
  paper's passages that answer a question, related, citing and cited papers — and US law. Free: a
  thousand calls a day.

The month's credits are kept to 95% of what the key's plan holds (Free 1,000, Hobby 5,000 — read from the
plan, not guessed) and shared 60% searches, 35% pages read, 5% site maps, crawls and code (on Free:
570 / 332 / 47) — of the summed capacity of all Firecrawl keys. Each share and the whole are counted before
a call, given back when Firecrawl charged nothing. Two keys of the same Firecrawl team share credits, so
the page warns when it sees that. A key out of credits still answers the free paper and law indexes. Firecrawl's own count (`/v2/team/credit-usage`) is asked every ten minutes and believed when it is
lower, since its month need not start on the 1st; Settings → Admin shows it. Not used: Interact sessions
(2–7 credits a browser minute — the cloud computer has a browser), Agent, Monitor (a credit a page a check),
Parse, webhooks.

**Exa's other pieces, where they cost nothing more:** `category` on `web_search` (news, company, people,
research paper, pdf, github, financial report, personal site — Tavily gets its news/finance topic,
the keyword engines `filetype:pdf` or github.com); the account's country as Exa's `userLocation` (and
DuckDuckGo's `kl=vn-vi`) for a Vietnamese account; Exa's cheapest `lite` type on Low. Left out on
purpose: Exa's Agent and Research runs ($0.012–$1 each, a large share of a $10 month — the app's own
`deep_research` does that job on free models), summaries and subpages (charged per page), and the
deprecated `includeText`/`excludeText`.

### The quality gate

A finished answer is checked before it is kept. The check is one that needs no model's opinion: every web
address the answer cites must be somewhere in the conversation — in what you wrote, or in a page, search
result or file a tool brought back. An address the model wrote from memory is the commonest invention a
reader acts on, because they click it.

- **Nothing to check, nothing spent.** An answer whose addresses are all accounted for is kept as it streamed.
- **Only the wrong sentence is redone.** The model is sent the flagged addresses and the sources that were
  read, and answers with find-and-replace edits. An edit is applied only if it touches a sentence holding a
  flagged address, matches the answer exactly once, and brings no new unsourced address; everything else
  stays byte for byte as you saw it. Up to `QUALITY_GATE_ROUNDS` rounds (default 2), and a round that changes
  nothing ends them.
- **Never published as fact.** Whatever is still unsourced loses its link (its words stay), and a line at the
  end says what the check did. The screen is updated to the corrected answer, which is also what is stored.
- Addresses in code, a block or a span, are examples, not citations, and are not checked. Settings → Capabilities →
  **Source check** turns it off (`qualityGate`). See `server/qualityGate.js`.

**The figure check** (Settings → Capabilities → **Figure check**, `figureCheck`, off by default) does the same
for figures after a turn that read the web (search, fetch, research, docs, sports, places):

- Every figure in the answer is looked for in what was read. A figure is two digits or more, a percentage, or a
  date, outside code, addresses and list numbers. `4,5` and `4.5` count as the same figure, as do `1,234,567`
  and `1234567`, and `03/11/2026` and `2026-11-03`. Found, it passes with no call.
- **Not found:** one call (effort `low`) gets the sentences holding those figures and the tool results (at
  most 24,000 characters). The model may correct the figure from a source or mark it. It may bring in no
  figure and no address that was not already there.
- **Still not found:** the figure is marked "(unverified)" / "(chưa kiểm chứng)", and a line at the end says
  what was done.
- **Why off by default:** a figure the model worked out from the sources (a sum, a change) is in none of them
  either, so it is marked too, and so is a date a page writes in words ("15 April 2026"). Names, and figures
  written as words, are not checked.

### Free tiers: one allowance per service, shared by everyone

The deployment pays nothing (`server/freeTier.js`). Every metered service has **one** free allowance —
the deployment's key, or the server's address — and every account's searches draw on it: it is never
per person, nor per person's IP. So it is counted once, in the database every serverless instance
shares (the `rate_limits` table, a bucket per service and period), and a service at its ceiling stands
aside until it resets while DuckDuckGo and Stack Exchange carry on.

| Service | Free allowance (checked 2026-11-02) | Ceiling here | Counted as |
|---|---|---|---|
| Exa | $10 credit a month, no card | $9.50 | the cost Exa reports on each answer |
| Tavily | 1,000 credits a month, no card | 950 | basic 1, advanced 2 |
| Brave | $5 credit a month (~1,000 searches), card on file, no cap | 950 | 1 a request, refused or not |
| Google grounding (deployment's Gemini key) | a daily free quota | 450 a day | 1 a request; an account's own key is not counted |
| Stack Exchange | 300 a day per server address; 10,000 with a free key | 280 / 9,500 a day | 1 a request; its own `quota_remaining` believed |

- **Adaptive inside the month:** with under a quarter of Exa's month left, the deep types give way to
  `auto` (about half the price); with too little for the search, `lite`; with nothing, Exa stands aside.
  Tavily drops to basic with one credit left. A 402 (or Tavily's 432/433) is believed for the period.
- **A fair share, a month's** (owner, 2026-11-13: "limit users by the month, not the day"): on the first call of
  a UTC month each account's share of metered searches is worked out from what the free keys can really do
  (Exa at 15 thousandths of a dollar a search, Tavily and Brave 1, Firecrawl's search share 2 credits), less a
  reserve of 20% kept for people who start later, divided by the people who used them this month or last
  (never fewer than 10 counted), and kept between 30 and 900. It is stored (setting `free_shares:<month>`), raised
  if a key is added, never lowered, shown in Settings → Usage with how it was worked out, and the cloud
  computer's share is worked out the same way (at least 133 thousandths of a dollar, at most `E2B_ACCOUNT_SHARE`).
  A newcomer (no count last month) whose first metered search is on day *d* gets the days that are left, from the reserve; an account counted last month never does, and neither does an account on a paid plan, which is counted from day 1 when it first reaches the share so its larger-of-the-two is never cut short. The figure is recomputed at most every ten minutes or when a key is added or removed, and is written so that it can only rise. Past its share, its
  searches use the free engines. `FREE_TIER_USER_DAILY` was replaced in 1.30.0 and is no longer read.
- **The same search, asked again within ten minutes,** is answered from memory and spends nothing.
- **Administrators see each service's use** this period in Settings → People → *Free allowances* (in the
  Administration group).
- **Several keys per service.** Exa, Tavily and Firecrawl take up to 10 keys each, the `*_API_KEY` variable
  among them as key 1, added by the owner in Settings → People → *Free allowances* (in the Administration
  group). Brave and E2B hold one key, E2B's only from `E2B_API_KEY`. A service's allowance is the sum of its
  keys; one that is spent, refused or rate-limited hands over to the next (a timeout does not — the search
  moves to the next engine). Tavily and Firecrawl show each key's plan and use as the provider reports it,
  asked when that page is (at most every 5 and 2 minutes a key). The owner may choose one **paid
  key** per service: used only once every free key is full, only for calls that are charged (none yet),
  with an optional monthly cap.
- Models are not on this list: each account brings its own key (or OpenRouter's free models on its own
  OpenRouter key), so a model call is never the deployment's bill. If the deployment sets a shared key
  (`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`…), only guests, administrators and paid plans spend it (1.36.0, "Who may
  spend the shared model keys"), and it serves **free models only** (1.27.0) — a paid model
  on it is refused, telling the person to add their own key; Google's key is the exception, its free
  tier bills nothing. `FREE_TIER_ONLY=false` lifts every ceiling, this one too, for a deployment that pays.
- **The assistant's email** (`send_email`) reaches at most 40 people a day per account, and for the whole
  deployment 60 a day on Resend or 300 on Gmail or SMTP — the same mailbox sends every sign-in code, and
  a provider suspends a mailbox past its daily limit. Not lifted by `FREE_TIER_ONLY`.

---

## More than one key per provider

**Settings → Providers.** Save a key and the button becomes **Add**: every key after the first is a
fallback. They are tried in order, and the first that is not refused answers.

Only failures that are *about the key* move to the next one — unauthorised, out of credit, rate
limited. A model that does not exist, a malformed request or a provider that is down fails the same
way on every key, and grinding through five of them turns one clear error into five slow ones.

The rotation stops at the first word: once you have seen half a sentence, starting again on another
key would either repeat it or silently replace it. So a failure before the first word is retried (what
was drawn of it, reasoning included, is cleared first) and a failure after it ends the answer: the words
stay, in the conversation too, marked as not finished; no tool call of it is run; the turn fails with one
plain sentence, and Continue carries on from where it stopped. That holds however it failed — an error
sent inside the stream, a stream that just ends, a connection lost, a Gemini reply that ended for a reason
of Google's own. A message a provider declined, or a reply it filtered, says so instead, is asked of no other key or
provider, and marks no key. The key that worked is remembered, so a dead first key costs one failed request
rather than one per turn — and the failover is announced, because a fallback nobody can see is how somebody
finds out their first key died from the bill.

**A 402 or a 403 is read, not assumed.** On OpenRouter and OrcaRouter most of them say nothing of the key
(`server/providers/registry.js`, each entry's `readsError`): a limit set on the key, or a budget, is
said with the reset the provider gave, if it gave one, and asked about again within the hour whatever that date is — one ask an
hour, kept beside the key, for paid models only (its free ones still answer), and at once when the key's own live answer
shows room; a balance that does not cover a model, a model
not on the key's list and a permission it lacks are said as that, and the key is asked again next time. Only
a 401 (and OrcaRouter's address list) is a refused key. Google sends no `Retry-After`: the wait, the limit and the
model it is counted on are read from the body, only those models rest, and a limit of 0 means the model
is not on the free tier, so it says it needs billing rather than telling you to wait.

**Who answered, and what it cost.** The shield under a reply names the model that answered where a router or an
alias was picked, says plainly when the provider answered with another model than the one picked, and
names the host where the provider does. The line under the box says *free* where the provider stated 0 or
the model is free, and no cost at all where nobody stated one.

**Cheaper paid turns, and each router as its docs say.** A turn tells OpenRouter (`session_id`) and OrcaRouter
(`X-OrcaRouter-Session-Id`) which conversation it is part of, so it stays where its prompt cache is: the chat's id on
your own key, a keyed hash of it on the deployment's, nothing for a private chat. Claude through OrcaRouter gets cache
markers on the system prompt and the last message before the newest, and GPT a `prompt_cache_key`; the stored
conversation is never changed. Gemini is asked for its own XHIGH and MAX levels (`max` steps down through XHIGH to HIGH,
`xhigh` never up to MAX), only a refusal of the thinking setting moves to the next form, and what each model took is
remembered. An OrcaRouter free model with a ladder of its own (hy4-preview) is a pot of its own: the common pot being
spent does not stop it. The administrators see the deployment's OpenRouter balance, warned before it goes below nothing.

### A key pasted anywhere, kept where it belongs

`POST /api/providers/intake` (`server/keyIntake.js`), which every box in Settings → Providers uses:

- **Administrators and the owner.** The first administrator is the deployment's owner. Under Settings →
  People the owner adds others, from a list that can be searched or scrolled, and chooses what each may do:
  manage people, delete people, recommended models, feedback, security activity, free allowances. Only the owner
  makes or removes administrators, acts on another administrator, runs tools or stdio MCP servers on the machine
  under the server, or sees the code that pairs that machine. The owner can hand the deployment to another
  administrator, and has to before deleting their own account (`server/adminRoles.js`).
- **Recognised by its shape.** OpenRouter `sk-or-v1-`, OrcaRouter `sk-orca-`, Anthropic `sk-ant-`, Google
  `AIza…` or `AQ.…`, OpenAI `sk-proj-`; and the connectors' tokens — GitHub `ghp_`/`github_pat_`, Notion
  `ntn_`/`secret_`, Slack `xox…`, Telegram `123456:AA…`, Supadata `sd_`, a Facebook Page `EAA…`. Pasted in
  the wrong provider's box, a key is kept under the right one; a connector's token is connected as that
  connector; and the toast says where it went. The connectors' boxes do the same the other way. A secret
  that fits no shape is refused in OpenRouter's, Google's and Anthropic's boxes, saying what one looks like.
- **The getting-started guide takes keys one at a time.** One box takes one key; it is checked when pasted
  (typed, after a pause or Enter) with "Checking the key…" while it runs. A good key shows ✓ Added, the box
  locks and a new empty box appears; another provider's key is moved by the shape rule above and says so; a
  refused one turns red with its provider's reason and no new box appears. The guide has seven steps, the
  key first (1.36.0) and its tabs scroll sideways when they do not fit. Settings → Providers is unchanged.
- **The guide (the account menu's "Quick start", 1.36.0): the key, then the model picked for it.** Step 1 opens
  on the provider the administrators' suggestion runs on, with a "Suggested" tag beside its name, its numbered
  steps, its recording where one is made, the box that checks a key as it is pasted, and "Other providers →" to `/docs/keys/index.html`.
  Getting the key is the button to press until one checks out; then Continue is. Step 2 follows the key just
  kept in step 1 (`recommend.js` `suggestionFor`, the rule below under "The models suggested to everyone": that
  provider's pick, else the deployment's choices; CoArena's too since 1.36.1, except for an account with Strict
  provider privacy) and opens on that pick only for an account that
  has not chosen a model; one that has opens on its own model, with the pick marked "Suggested" one press away.
  Then the facts of the provider the chosen model runs on, and the one-model line; the pick is taken only on
  Continue. With nothing picked it says so: "Add a key first", or, with a key kept that nothing picked runs on (a
  CoArena key with no CoArena pick, say), that provider's free models to choose from yourself, each with what its
  provider keeps, and what runs until one is picked. For an account that never chose a model, that is the newest free
  model of the first provider its keys reach, any provider, named in the sentence (`getPrefs` `newestFreeOf`, owner
  2026-12-03, "Tự chọn model free mới nhất"); otherwise nothing is chosen for it (nothing can be, as before it agrees to
  privacy-2026-12-03 or under Strict, or it chose its own), and it says that. The tabs past step 2 stay shut until step 2 has been
  passed with Continue once (remembered on the account, `prefs.guidePassed`). Steps 3 to 7 (what Ephapse does,
  the cloud computer, the levels, Automations and Bot, a first task) are a sentence each, a clip and "Read
  more →" to their docs page. No Skip and no Escape on steps 1 and 2; Continue needs no key, and step 1 says
  what happens without one: free models on the deployment's shared key where one is suggested, for an account that may
  spend it (guests, administrators, paid plans); for anyone else, nothing can answer until a key is added.
- **Checked with its provider** before it is kept (`KEY_CHECKS=off` skips it): a refused key is said to be
  refused now, not on the first message; an outage never refuses one.
- **One OpenRouter account, one key.** OpenRouter's `GET /api/v1/key` says whose key it is
  (`organization_id` or `creator_user_id`, kept only as a hash) — a second key of the same account shares
  its limits, the free models' daily allowance included, so it is refused as no fallback. Keys saved
  before the rule are asked once, when the next one arrives.
- **Paid or free.** The same answer says whether the account has ever paid for credit (`is_free_tier`):
  each key shows *Paid credit* or *Free tier*. An Anthropic or OpenAI key is a paying one by nature (no
  free models there); a Gemini key cannot be asked, and counts as free.

The key itself never comes back out. What the screen shows is a position, the last four characters
and a date, which is enough to tell one key from another and not enough to use one.

### The models suggested to everyone

An administrator picks four in Settings → People → *Recommended models* (`server/recommend.js`), each saved the moment it is picked (there is no Save button; a pick made while another is saving waits for it, and a refused one returns to its old value with the reason under it): the best
free one (Auto, OpenRouter's free router, by default, and counted as free), a second free one for an account
that cannot run the first, a third free one for an account that can run neither, and the best paid one; the server refuses a paid model as a free suggestion and the
other way round, and, as the best paid one, a paid model from a provider whose keys never say whether they have credit
(CoArena and Google), saying why: no key of theirs could ever be given it (`paidNeverGiven`, owner 2026-12-03). Beside
these four, each provider has picks of its own (below). An account whose key pays
through the paid model's provider is suggested the paid one; everyone else the free one, and only what
the account's keys can run. An account that never chose a model uses the suggestion at once (`getPrefs`);
one that did sees it above the provider cards with **Use this model**. The model picker marks the four
and shows them first.

Since 1.36.1 the three free ones may be CoArena's (owner, 2026-12-03, "Cho CoArena vào gợi ý"), for guests too: CoArena
keeps what it is sent, and the privacy notice says when it is used. An account with Strict provider privacy is never
suggested, defaulted to or given way to a provider that keeps what it is sent, CoArena today, unless the person picked
its model themselves (`mayChooseFor`, from `providerStatus`'s `chosenUnasked`; registry.js `keepsWhatItIsSent`). Nor is
an account that has not agreed to privacy-2026-12-03, the notice that says CoArena may be chosen for a person: its latest
agreement is older, or none is on record (owner, 2026-12-03, "Chờ đồng ý trang mới"; `legal.js` `KEEPERS_CHOSEN_SINCE`).
Until it agrees it is served as before 1.36.1, and one holding only a CoArena key is asked to pick. The answer is remembered for a minute beside the
privacy choice and forgotten at once, on the instance that saved, when the person agrees; a guest agrees by sending its
one message and is never held back. Vision
never borrows a CoArena model, and the new-models news leaves CoArena out (`mayBeLent`, registry.js `neverLent`).

**And a pick for each provider** (owner, 2026-11-30). In the same place, OpenRouter, OrcaRouter, Google Gemini,
Runcrate and CoArena (1.36.1) each get a free pick and, except Google and CoArena, whose keys never say whether they
have credit, an optional paid pick, each chosen from that provider's own models
(`PUT /api/admin/recommended/providers/:provider`, for administrators with the "models" permission; kept in the same
`recommended_models` setting). The server refuses another provider's model, and a paid model as the free pick and the
other way round. Under CoArena's slot one line says, in the reader's language, that CoArena keeps every prompt and
reply and may license them, and that people who use this suggestion agree to that in the privacy notice.
Someone whose key is that provider's (the key just kept; else, in route order, the first of their own keys that says it
has credit; else the first of their own keys) gets its paid pick where the key says it has credit, else its free pick; a provider with no pick is served by the
deployment's choices above, through the account's own keys first. That one rule gives the guide's step 2, the
suggestion above the provider cards with what its **Use this model** applies, and the model of an account that never
chose one. **Use this model** sends the model it names, and applies it only if it is still the suggestion: when a pick
or a key's credit changed after the card was drawn, nothing is switched, the answer (409) says so and carries the
suggestion now, and the card is drawn again with it. Saving a provider's pick does not announce a change to
everyone: the notice shows the deployment's choices, which it leaves as they were.

### When the chosen model cannot run

A model that cannot run gives way (`server/recommend.js` `fallbackFor`, owner 2026-11-30). Why is read from the code the
provider layer puts on its refusal (`cantRunReason`), never from its words: no key the account may use for it (`no_key`), a
paid model refused for credit (`no_credit`), out of requests (`out`: rate limited, every key resting, a free allowance spent, a
cap or a budget reached) or its provider failing on every key (`down`). Before a word of the reply, the turn answers on the
first of these the account can run: each provider's free pick (own keys first, in route order; the failed provider's own pick
left out unless the reason is credit, or the model has gone (its provider's other models still answer)), then the deployment's
free choices as `pickRoute` routes them, then Auto. It is always a
free model (CoArena's too since 1.36.1, but not for an account with Strict provider privacy), never the model that failed,
and only a provider a conversation holding Google data may go to; it
is held to every check a chosen model is (the shared key's quota, the trifecta gate, the effort). It moves at most twice a
turn, from a free model or a paid one, for that turn only: the account's model is not written. One line above the reply says
why and names the model that answers, never the one that failed (`model_fallback`, kept with the reply), with **Use X from now
on**, which makes it the account's model. An incognito conversation never gives way.

With nothing to move to, the turn ends with the key card (`need_key`, a stop reason of its own, kept with the turn): the reason
as its title, then another provider's key (the first in the guide's order the account does not hold, never the one that failed;
CoArena's too since 1.36.1, but not for an account with Strict provider privacy), with a button to its key page, its steps in the docs, a box to paste it into (the guide's own) and Continue,
which runs the turn again following that key's provider. A run nobody is watching (a schedule, an automation, a group round,
Telegram) fails with the same reason line and a link to the provider's page in the docs. "No API key for {provider}" reaches
nobody.

### Who may spend the shared model keys

The deployment's model keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY` and the routers' `OPENROUTER_API_KEY`,
`ORCAROUTER_API_KEY`, `RUNCRATE_API_KEY`, `COARENA_API_KEY`) are for guests trying Ephapse out, administrators (the owner
among them) and accounts whose plan in effect is a paid one (`billedPlanOf`, so only once billing is live, or for an
administrator in preview). Every other signed-in account brings a model key of its own (owner, 2026-11-30); one that cannot
be told about is refused. One rule says so, `server/sharedModelKeys.js` `maySpendSharedModelKeys`, and every path to a model
key asks it through `server/settings.js`: `getApiKeys`, `getApiKey`, `usesSharedKey` and `providerStatus`, which the
suggestion, the fallback, the guide, Settings → Providers, the model picker, Auto and the Usage page all read. So does
everything that runs a model without anyone watching (summaries, research, automations, schedules, the Bot page, the monthly
tidy of notes, reading a picture), since every model call goes through the provider layer's `getApiKeys`.

- **An ordinary account with no key of its own** reaches the key card with the reason "no key"; nothing is asked of a
  provider on the shared key, and it shows nothing as configured, shared or spare. A background job fails in the card's words,
  with the page that shows how to get a key.
- **An exempt account** rides the shared keys as before, and the shared key's monthly limit (`DEFAULT_MONTHLY_TOKEN_LIMIT`,
  or the one set per person) and per-turn limit still apply to it.
- **The answer is kept for 30 seconds per instance**, like billing's own, and forgotten at once on this instance when the owner
  makes or removes an administrator, or when a plan starts, ends or is refunded (`forgetBillable`). Billing that cannot be read
  just then is a no for that call and is not kept. The boot data reads the same kept answer as `providerStatus`, so the notice
  and the guide never say two things.
- **Where Auto cannot run for the account**, work beside a turn (`web_extract`, `run_parallel`, `deep_research`, a question
  aside on the Bot page, Compact now, the context gauge) runs on the model the turn gives way to (`autoPick.js`
  `resolveRunnable`, the first of `fallbackFor`'s), and a chosen library model that has gone, with no Auto to move the account
  to, gives way for that turn with a line of its own (`gone`): the model is no longer offered, and the button keeps the one
  that answered; its provider's other models stay in the running. The monthly tidy and a bot's memory review run on Auto by
  their nature, and fail quietly without it.
- **Tools are not part of it.** Search (Gemini grounding included), page reading, Firecrawl and the cloud computer stay on
  the deployment's own keys for every account. A test lists every caller of `getApiKeys` and `getApiKey` and every read of a
  model key's variable as a model path, a tool path or the deployment's own business, so a new one has to be put in its place.
- **Said once.** Where the deployment has a model key to share, an account that may not spend it and holds no model key of
  its own is told once, under the header: "From
  now on, your account needs a model key of its own (free, about a minute). The shared key is only for guests trying Ephapse
  out." **Add a key** opens the guide at its key step; closing it is an answer too (`prefs.sharedKeyNoticeSeen`). The guide's
  key step says that without a key nothing can answer, and Continue still works.

---

## The plan, and when there isn't one

For work that has real steps, the assistant puts a checklist at the top of its message and ticks it
off as it goes, so you can leave and come back and see where it got to rather than reading the whole
transcript to find out.

**It is supposed to be absent most of the time.** A checklist above a two-line answer is not a
smaller plan, it is furniture you have to read before getting what you asked for — and it makes a
question feel like a project. The rule the model is given is a countable one rather than a matter of
taste:

| | |
|---|---|
| **Plans** | three or more steps it can name up front, of different kinds — read, then change, then check; several files; several sites |
| **Does not plan** | a question, a lookup, one edit, something already in front of it |

Steps are written as outcomes in your language — "Rebuild the calibrated model", not "call
run_command" — and there are three to eight of them. Exactly one is marked in progress at a time,
and it moves as the work moves. A plan still showing step 1 while the assistant is on step 4 is
worse than no plan, because the panel is the thing you are reading to find out where it is.

Two of those rules are enforced rather than asked for, because a model will get them wrong
occasionally however clearly it is told:

- **A one-step list draws nothing.** The list is resent in full on every update, so a single step
  means the whole job was one step. The assistant is told no plan was shown and to simply answer.
- **Only one step can be in progress.** If it marks three at once, the first wins and the rest go
  back to pending, so the panel can still answer the question it exists to answer.

If the work turns out different from the plan, the list is resent with the steps that actually apply
and the assistant says what changed, rather than quietly abandoning a panel you are still watching.

---

## Long conversations

Every turn re-sends the whole transcript, so a conversation that goes well is a conversation that
eventually stops working: the prompt outgrows the model's window and the provider refuses it.

**The ring in the header says how full it is.** A shape rather than a number, because a quarter full
is obviously fine and the figure only starts mattering later — which is when it appears. Green,
then amber past two-thirds, then red. Click it for the numbers, to fold the conversation up yourself,
or to turn the automatic version off.

**Before it fills, the older turns are summarised.** Not dropped — summarised, into a message written
into the conversation, so what was decided survives even when the words do not. Two things follow
from that:

- **The transcript you read and the one the model sees are different.** The page still shows every
  turn; only what gets sent is trimmed. Scrolling back to something from an hour ago keeps working,
  and a quiet rule marks where the fold happened, with the summary itself behind it.
- **It chains.** Folding again summarises the previous summary along with everything since, so the
  cost stays flat however long the conversation runs.

**What stays word for word is measured in tokens, not turns.** The newest part of the conversation is
kept whole: whole turns are added from the newest backwards while they fit in 10% of the model's window, at
least 4,000 tokens, and everything older is summarised. A count of turns said nothing about their size: eight
turns that held one large reply kept it whole and folded little. The latest question and everything after it
are always kept, and a fold only happens when something older than that tail exists. While it summarises, the
"Compacting the conversation…" line shows a percentage: the share of the summary written so far against how
long it is expected to be (worked out from how much is being folded, and never more than the summary's token
limit). It is held below 100 until the summary is saved, and never goes down.

**A late fold is made in parts.** The summary is written by a model with a window of its own to fit in, and a conversation that
jumps past the line (a large paste, a move to a smaller model) leaves it no room. So a fold whose own prompt
would leave too little room for a whole summary is made at an earlier point, and the next one takes the rest: three at most in
one step, or one press. A summary that is cut off, empty or blocked is never stored in place of what it stood for. It is asked for once
more, for all the output the model has; after that nothing is folded, the conversation says so, and the same
model is not asked again for that conversation until there is a good deal more of it, or some time has passed. It
says on which model, how full it is and what to do: a model with a larger window, or a new conversation, carries
on; a summary that was only interrupted, or ran out of time, is tried again in a while.

**Old tool output goes first.** Before a summary is needed, the server clears old tool output from what it
sends: once what would be sent passes 60% of the window the gauge counts, results older than the three newest are replaced by a short stand-in, in batches (so the provider's prompt cache is not broken every step). Results under 1,000 tokens keep their words (their pictures go). A stand-in says how to get the result back:
"call the tool again" for a read, and, for a click, a command or a send, that the step already ran and is
not to be repeated just to see its output. Nothing is lost from the page you read. It follows the same
switch as the summary: with auto-compact off, nothing is cleared.

The fold never lands between a tool call and its result — every provider rejects a `tool` message
whose call it cannot see, so a boundary in the wrong place turns a working conversation into a `400`.
The boundary walks backwards until it is somewhere legal, and the test suite checks every possible
split.

> How full it is comes from the provider, not a guess: every assistant turn records the prompt size
> it was actually billed for. Only the handful of messages added since the last of those is
> estimated, and the tooltip says so.

---

## Skills — teaching it a procedure

A job you do the same way every time should be explained once, not re-explained every conversation.
**Settings → Skills** takes a name, a description of *when it applies*, and the steps. The assistant
can also write one itself when you teach it something mid-conversation.

Only the **names and descriptions** reach the system prompt. Twenty skills of full instructions would
be thousands of tokens on every turn, nearly all of it irrelevant — so the model sees a menu and
reads the one it needs with `skill_read`. That is why the description matters more than the title:
it is the thing the model uses to decide.

Laid out as Claude's (2026-11-01): **Filter by** the plugin a skill comes with or who made it,
**Sort by** last edited, name or plugin name (remembered in the browser), and **+ Add**:

- **Upload skill** — a `.md` with `name` and `description` in YAML, or a `.zip` / `.skill` holding a
  `SKILL.md` (the one nearest the top, with the text files beside it). Several at once. A security
  scan reads each before anything is kept: a key, token or password, or invisible characters that
  could hide words, refuse the file; words that set aside the assistant's instructions or send
  something to an address are shown as warnings; scripts are kept as text and never run
  (`server/skillUpload.js`, `POST /api/skills/upload`).
- **Create a skill** — the name, the description (up to 1,024 characters, Claude's limit), and the
  instructions in an editor with line numbers; **Add file** puts a text file beside `SKILL.md` (a
  skill carries up to ten, read back with it — schema 34, `skills.files`). It is kept as a **draft**
  as it is typed, in the browser and on the account (`/api/skills/draft`), so a closed tab or a dead
  computer loses nothing; Cancel with anything written asks before discarding.
- **Create with Claude** — a new conversation with the request written and the built-in
  `skill-creator` picked: the assistant asks what the skill should do, drafts it, and saves it with
  `skill_write` once you agree.

**When the assistant changes a skill** (2026-11-12, schema 51): `skill_edit` changes one exact piece
of the instructions, as `memory_edit` does a note, and `skill_write` over an existing skill refuses
to make its instructions more than 30% shorter unless it says `replace: true` — a rewrite from memory
drops the steps it did not remember. Either way the words it replaced are kept, one version, and the
row is tagged *Changed by the assistant*; ⋯ → **Restore the earlier version** puts them back
(`POST /api/skills/:id/restore`). Your own save, a restore, or deleting the skill keeps no earlier
version (PRV-006). Both tools ask first, and neither is offered in an incognito conversation.

### Sharing skills (2026-11-09, schema 41)

**Discover** lists the skills people on this site share — every account's, newest made first, each with
its author's public name (the boards' rule, `server/themes.js` `publicName`; never an email) and a
short description. Ephapse's own skills (Word, Excel, slides, PDF, small tools, `skill-creator` …) are
no longer listed in either view — they are always at work, the + menu still offers them, and **Filter
by → Created by → Ephapse** (or a plugin) brings them back into Yours.

- **Every new skill shares itself** (owner, 2026-11-10) — the editor's, an upload's, or one the assistant
  writes — unless its author turns **Share to Discover** off (the editor says everyone on this site will
  be able to read and use it) or the scan holds it back. `SHARE_BY_DEFAULT` in `server/skills.js`.
- **Scanned.** A shared skill is instructions another person's assistant follows, so the upload scan
  runs when it is shared and on every edit while it is — and here its warnings (words that set the
  assistant's instructions aside, or send something to an address) refuse too. The result is kept
  with the skill (`skills.scan`); an edit it flags is refused whole.
- **Adding is by reference** (`skill_adds`), never a copy: the assistant reads the author's current
  version each time, so an edit reaches everyone at once. It is read to the model marked as another
  person's. One account adds at most 20. The Skills page asks again every 20 seconds while it is open,
  and when it is looked at, so changes arrive without a reload.
- **Taken back, it goes for everyone** — un-shared, deleted, hidden by an administrator or its author
  suspended — and the people who added it see a line saying why, with Remove.
- **Moderation.** An administrator with *Manage people* can take a shared skill off Discover from its
  card, and put it back; it is in their security record (`admin_skill_hidden` / `admin_skill_shown`).
  Sharing and un-sharing are in the author's (`skill_shared` / `skill_unshared`).

---

## Themes, the boards and titles

**Settings → Theme**: twenty animated scenes behind the whole app, painted by code in a worker (the engine in `public/js/scenes/`, each theme's own scene, still and GIF in `server/scenes/`), plus the plain look. A theme's files are served by `server/sceneAssets.js` at their old addresses: everybody's once the theme is out (cached by the CDN for a day), an administrator's or its holder's before that, a 404 to anyone else, so nobody can open next month's event early. A tile is a picture made ahead of time (`npm run scenes:stills`) and plays while the pointer is on it; the theme in use keeps still there, since it is already moving behind everything. A locked theme can be looked at and says what earns it, but does not apply. Scenes are still pictures for anyone asking for less motion, stop when the tab is hidden, and never change your light or dark. `/theme` in the writing box offers the same row without opening Settings.

**Settings → Ranking**: the top ten by tokens and by spending for each UTC quarter and year. When a period closes, the first three get its prize theme and a title. Administrators are not ranked, and hold every theme. A board shows an account name and a title; a switch shows "A member" instead. Usage counts from 2026-11-01; a closed board stays as it was given out. Each title has a creature of its own, shown with what earns it beside the list.

Administrators with the `themes` permission choose each theme's badge and give or take a theme, under Settings → People. Which theme a period's prize is follows the badge: one naming that period wins, otherwise the one marked for any period.

The whale on the writing box follows what the assistant is doing, or holds one state, or is off; the choice is on the Theme page. Wearing a title puts that title's creature there instead, drawn in pixels with the same eight states (`public/js/mascots/`; the minnow, the electric ray and the golden whale so far, the whale standing in for the rest). The whale's art is by calmly-eating-bugs, taken from Nwflower/dsh-claude-style, where it ships by the artist's permission to that plugin; Ephapse holds no licence of its own for it (`public/assets/mascot/NOTICE.txt`).

---

## Scheduled tasks

"Summarise the campaign every Friday at five." (A bot's own scheduled tasks are its own: made in its
chat or its details, run in its chat as it, listed only on the Bot page — `scheduled_tasks.bot_id`.)
Each run happens in **a fresh conversation you can
open afterwards** — the result waits for you with its full working visible, rather than arriving as a
notification with nothing behind it.

The clock is deliberately small: `17:00` for daily, `fri 17:00` for weekly, and a checkbox for
run-once. Cron expressions are powerful and almost nobody writes them correctly, and everything this
is for is "every day at" or "every Monday at".

**It is your clock.** The browser sends its IANA zone with the task and the schedule is stored with
it, so `17:00` means five in the afternoon where you are — not where the server is standing, which
on a deployment is UTC. Daylight saving is handled by walking the calendar rather than adding
86,400,000 milliseconds, so the hour holds across a clock change.

A local run polls for due work every minute. A deployment has no process to hold a timer, so it uses
`/api/cron/run-tasks` with `CRON_SECRET` — the claim is atomic (`FOR UPDATE SKIP LOCKED`), so two
instances cannot run the same task twice.

> [!IMPORTANT]
> Vercel's Hobby plan limits a cron to running **once a day** — the limit is frequency, not the
> number of jobs, so both crons in `vercel.json` do fire. It is enforced at deploy time: an
> expression that would run more often, like `*/15 * * * *`, is refused with *"Hobby accounts are
> limited to daily cron jobs"* and the deployment fails rather than degrades. So on Hobby the queue
> is nudged along whenever somebody opens the app (throttled, fire-and-forget), which closes most of
> the gap. On Pro, change that entry to `*/15 * * * *` — that is what the feature actually wants.
> The reasoning behind every line of `vercel.json` is in [docs/vercel-config.md](docs/vercel-config.md).

### Running on time with the app closed (free)

Hobby's once-a-day cron means a task set for 09:00 runs at 23:00 unless the app happens to be open.
The fix costs nothing and takes two minutes: a free pinger calls the heartbeat every few minutes.

1. Make an account at [cron-job.org](https://cron-job.org) (free, runs as often as every minute).
2. Create a cron job:
   - **URL:** `https://<your-deployment>/api/cron/run-tasks?background=1`
   - **Schedule:** every 5 minutes (every minute is fine too)
   - **Advanced → Headers:** `Authorization: Bearer <your CRON_SECRET>`
3. Save, then press *Test run* — the answer is `202 {"accepted":true}`.

`?background=1` answers at once and keeps working through Vercel's `waitUntil`, so the pinger's
thirty-second timeout never cuts a run off. The claims are atomic, so a ping that overlaps the last
one cannot run a task twice. Any other scheduler that can send a header works the same way.

Write the prompt as if to somebody with no memory of today, because that is exactly what it is.

---

## Sub-agents

`run_parallel` hands several **independent** questions to sub-agents that work at the same time.

Right for fan-out: read these six files, check these four sites, summarise each of these folders.
Wrong for anything sequential — sub-agents cannot see each other, which is what makes them parallel,
so a chain of steps stays in the main loop.

Two limits, both deliberate:

- **They are read-only.** Two agents editing the same file is a race with no referee, and the
  approval prompt has nowhere to appear when five things run at once. They find things out; the main
  loop decides and acts.
- **They do not nest.** A sub-agent has no `run_parallel` of its own, or one careless prompt becomes
  an exponential fan-out of API calls on your key.

---

## Connectors

**Settings → Connectors** takes a token for GitHub, Notion or Slack. Each is verified against the
service before it is stored, so a bad paste fails there rather than mid-task. Tokens are encrypted
with the same key as your provider keys and never returned to the browser.

| Service | Token from | Tools |
|---|---|---|
| **GitHub** | Settings → Developer settings → Fine-grained tokens | `github` — any REST path |
| **Notion** | notion.so/my-integrations → Internal Integration Secret | `notion_search` |
| **Slack** | api.slack.com/apps → Bot User OAuth Token | `slack_post` |

> **Google is a sign-in, not a token.** Gmail, Drive, Calendar, Docs, Sheets, Forms, Tasks and
> Contacts appear once the deployment has an OAuth client (`GOOGLE_CLIENT_ID`,
> `GOOGLE_CLIENT_SECRET`); each account then ticks the products and signs in. Reads run at once,
> every write is shown first. Setup, and the 7-day expiry of an app left in Testing: [docs/google.md](docs/google.md).

Notion only sees pages explicitly shared with the integration, so an empty search often means
unshared rather than absent.

### The Connectors page

Laid out as Claude's: **Yours** is a table (Connector · Type · Status — ✓, Connect, or Turn on for one
paused in the + menu), and **Discover** is cards in two groups, *Google Workspace* (each product its own
connector) and *More connectors* (GitHub, Notion, Slack, YouTube transcripts, Telegram; Facebook Page
only for an account that already has it). The filter narrows by category; **+ Add** browses or adds an
MCP server. Pressing a connector opens its page: the logo, Connect or ✓ Connected with ⋯ → Disconnect,
the token form for a token service, what it does, its tools as chips, **Your tool permissions** (each
action, and whether it runs at once or asks first under the account's approval policy — the rule a turn
obeys, not a separate setting), who makes it, its address, category, how it signs in, docs and privacy
links, related connectors, and **Copy link** (`/#connector=<id>` opens the page again). Google products
connect and disconnect one at a time ([docs/google.md](docs/google.md)). There are no install counts or
"added" dates: this app has none to show. The page reads `GET /api/connectors/catalog`; Google product
logos come through `GET /api/connectors/icon/:product` (a fixed list of Google's own icons). Code:
`public/js/connector-catalog.js`, `public/js/customize.js`, `server/routes/connectors.js`.

### Code and documentation — `code_context`

Claude's Exa connector has two tools, `web_search_exa` and `get_code_context_exa`. Here the first is
`web_search`, which already asks Exa first when the deployment has `EXA_API_KEY`; the second is
`code_context` (deferred behind `load_tools`, part of the research plugin): give it a library and what
the code should do, or an error message. With `EXA_API_KEY` it asks Exa as `get_code_context_exa`
does — highlights focused on the query, from anywhere Exa has indexed code and documentation — beside
Stack Overflow's API (free, no key, about 300 requests a day per IP): the accepted answer, else the
best voted, with its code kept as fenced blocks; failing both, a web search for the documentation.
How many sources follows the reasoning level (three on Low, eight on Max). Everything returned is
marked untrusted. Code: `server/tools/codeContext.js`.

### Extensions — Discover and Advanced settings

**Settings → Extensions** lists your MCP servers (Yours) and the suggested ones as cards (Discover):
each with its icon, who publishes it, what it does, and **+** — which fills the form in, since the
command is what you should read before it runs — or ✓ once it is added. **+ Add** holds *Add a server
by hand*, *Install from a config file* (a Claude Desktop, Cursor or VS Code `mcpServers` JSON — each
server added as though typed in) and **Advanced settings**: where servers that are programs run here
(this computer, your cloud computer, or nowhere), the Node.js and Python found there (read on this
computer at once; on the cloud computer when you press Check, since checking starts it), the
developer warning, the form, and *Export your servers* (a config file without headers or
environment values, which hold secrets).

### Connector search

**Settings → Capabilities → Connector search**, on by default, after Claude's. When what someone asks
needs a service they have not connected, the assistant calls `search_connectors` — the directory is the
services above plus the suggested MCP servers (`server/mcp/catalogue.js`, ids `mcp:<name>`) — then
`suggest_connectors` with the ones worth offering, at most four. They appear in the conversation as a
card, each with its icon (through this app's favicon route) and a **Connect** button that opens the place
it is connected: the service's own form in Customize → Connectors, Google's sign-in, or the MCP form in
Developer filled in. Nothing is connected from the conversation itself; the person finishes it in
Settings, and the card says "Connected" once they have. A connection paused in the + menu shows **Turn
on** instead. Off, both tools are withheld; a scheduled run never gets them. Code:
`server/connectorDirectory.js`, `public/js/cards.js`.

---

## Your own documents

Point it at a folder and it reads everything in there — text, Markdown, code, PDFs, and Word, Excel
and PowerPoint files — then answers
questions about it by meaning rather than by keyword. "What did we agree about the deposit" finds the
paragraph that never uses the word.

```
index_folder  path: "D:\contracts"     → reads it, once
search_docs   query: "notice period"   → the passages, with the file each came from
list_indexed                           → what is indexed, and with which model
forget_docs   source: "D:/contracts"   → forgets the index; the files are untouched
```

**What leaves the machine is the text of the passages, and only from the folder you named.** The
files stay where they are. The split is the same one the rest of the app runs on: your computer reads
and chunks, the server holds the API key and does the embedding.

Re-indexing is cheap — a file whose modification time has not moved is not read again — so pointing
it at the same folder weekly costs almost nothing. A file deleted or renamed since is forgotten, but
only after a walk that saw the whole folder: one the person stopped, one cut at the 3,000-file cap,
or one with a folder it could not read forgets nothing, because a file it did not find there is not
a file that is gone.

What comes in is cleaned and checked (2026-11-12): characters that draw nothing — zero-width and
bidi marks, Unicode tag characters — are taken out before anything is embedded, here and on a
project's shelf, and a passage that speaks to an AI ("ignore your previous instructions", "note to
the AI:") is kept as written and marked *inside* the untrusted envelope each time a search returns
it. Nothing is dropped.

**Settings → Privacy → Your data → Indexed documents** lists every indexed folder with its files and
passages, and forgets one — every passage and embedding of it — at the person's own press; the
account export lists the folders and their files (never the passages or the vectors).

**It needs an OpenAI or Google key.** Those are the two providers here that serve an embedding
endpoint; Anthropic has never had one and OpenRouter routes chat only. Vectors from different models
cannot be compared, so switching provider means re-indexing, and the tool says so rather than
returning quiet nonsense.

`node_modules`, `.git`, `dist` and their friends are skipped, along with anything that is not text.

---

## The quick launcher

```bash
npm run launcher
```

Press **Ctrl+Shift+Space** anywhere on the desktop and a single box appears. Type, press Enter, and
the app opens with the answer already running. Esc closes it.

That is the difference between an app you have to go to and an assistant you can reach — nobody hunts
for a browser tab to ask a passing question, so passing questions never get asked.

No extra dependency and no second copy of Chromium: the window is the browser already on your machine
opened in application mode, and the hotkey is claimed through the OS.

| | |
|---|---|
| **Windows** | Works as it stands. `npm run launcher` claims the key and waits. If something already owns your combination it says so and takes the next free one. |
| **macOS** | No program can claim a global key without Accessibility rights, so bind it where macOS already offers to: Shortcuts → Run Shell Script. `npm run launcher` prints the exact command. |
| **Linux** | Bind it in your desktop's keyboard settings. `npm run launcher:install` does it for you on GNOME. |

Set `LAUNCHER_HOTKEY` in `.env` to choose your own — `ctrl+alt+shift+Space`, `ctrl+shift+J`, whatever
is free. Avoid `alt+space` combinations: input-method editors claim those, and a launcher whose key
silently does nothing is worse than one that asks.

---

## Memory, and what never goes into it

**Notes are read back at the start of every conversation.** The assistant saves a note with
`memory_write` when it learns something worth keeping — how you like answers, a fact about a project,
a decision. From the next conversation on, the notes are in its prompt: a project's notes first (they
win where they disagree), then the account's, newest first, within about 1,500 tokens. Notes past that
budget are named rather than quoted, and `memory_search` finds them by subject — the same shape as
Claude Code's MEMORY.md. They sit in the cached part of the prompt, so after the first step they cost
a tenth of their size on the providers that cache.

Inside a project, notes are filed under the project and read only there. Outside, they belong to the
account and are read everywhere.

**Each note keeps time and says where it came from** (2026-11-12):

- **Kinds.** A note is a *fact* (the default), a *preference*, a *rule* or an *event*. The prompt reads
  them grouped by kind, rules first. A **rule** is a standing instruction, so the assistant never writes,
  changes or removes one without asking you — under every approval setting, Auto included. An **event**
  may carry an end date (`expires`); after it, the note is no longer read into conversations, stays
  listed for you, and is deleted a month later. `memory_write` also takes `valid_from` for a fact that
  became true on an earlier day.
- **History.** When the assistant replaces or removes a note, the version it had goes into the note's
  history — up to five, each with when it held, who wrote it and where. The prompt reads only the
  current version. Settings → Memory shows the history, restores any version, and deletes the history
  on its own. Your own edit or delete keeps **no** earlier version: what you take out is gone.
- **Provenance.** A note the assistant saves records the conversation and the message that saved it,
  and — when that conversation had read something from outside first — the host of the page or the
  kind of tool (never what it said). Settings → Memory says "Saved in … after reading …"; the export
  carries it.
- **A cap.** One place — the account, or one project — keeps at most 40 notes or 24,000 characters.
  Past either, the assistant is told to merge or remove notes first, so memory stays readable instead
  of growing into a list of names the prompt has no room for.

A bot's own memory works the same way where it can (Bot page → a bot → Memory): a bot's or its review's
change closes the old entry and keeps it as an earlier version you can restore; what the bot forgets is
listed apart until you restore or delete it; your own edit or delete keeps nothing; closed versions go
after 90 days. Each entry says the chat it was saved in and what that chat had read from outside. The
every-N-turns memory review writes nothing when the turns it would read had read anything from outside,
and its own changes are marked, with an Undo beside them.

**What is never written into a note:**

| Never, even when asked | Only if Settings → Memory allows sensitive topics |
|---|---|
| Identity, passport, tax, social-security numbers; bank account numbers and IBANs; card numbers (checked by Luhn); criminal records; immigration status | Health, religion, politics, ethnicity, sexuality |

Credentials are stripped too — API keys, `NAME=secret` assignments, passwords in URLs, bearer headers
and private keys — and the assistant is told what was removed so it can say so. The guard matches
Vietnamese with its accents on, so "đồng tình" (agree) is not mistaken for "đồng tính". It is a filter,
not a guarantee: it misses what is said obliquely. The tool descriptions carry the same rule.

**Settings → Memory** has the memory switches and the notes, and **Settings → Privacy** the provider privacy, masking and retention ones:

- **Use memory** — off means nothing is read or saved; the notes stay until deleted.
- **Remember sensitive topics** — off by default.
- **Tidy my notes monthly** — off by default. Once a month the free Auto model reads your notes (never
  one saved from your Google data) and suggests merges, removals and contradictions. It changes
  nothing: each suggestion waits in Settings → Memory for Accept or Reject, and one whose notes have
  changed since is dropped. An accepted one is applied like an assistant change you approved, so what
  it replaced stays in the notes' history. Delete all memory takes the suggestions too; the export
  carries them.
- **Search earlier conversations** — lets the assistant use `search_chats` to look back through what
  was said (user and assistant text only, never tool output). Inside a project it searches that
  project's conversations; outside, conversations outside projects. Each result carries its id and
  the number of each message it quotes, and `read_chat` reads a window of one (12 messages, 30 at
  most) under the same rules: never incognito, a bot's or a group's conversation, nor another
  project's, and one holding Google data only into a conversation that holds such data too.
- **Keep conversations** — forever, or delete conversations not continued for 30/90/180/365 days, with
  their files. Pinned conversations are always kept.
- **Provider privacy** — Strict asks OpenRouter to route only to zero-data-retention endpoints that
  neither store nor train on prompts (`provider: { data_collection: "deny", zdr: true }`). Many free
  models are not served that way and stop working while it is on; the error says so. Since 1.36.1 it also keeps a
  provider that keeps what it is sent (CoArena) from being suggested, made the default or given way to; a CoArena
  model the person picks still runs.
- Every note, grouped by where it applies, with its kind, where it was saved and its earlier versions;
  Edit (words, kind, an event's end date), Restore, delete the history, Delete, a Delete-all, and a box
  to paste in what Claude or ChatGPT says it remembers about you. A note the assistant removed is shown
  as removed, to bring back or delete for good.

### Incognito conversations

The mask beside the model chip, on a blank conversation outside a project, makes the next conversation
incognito. It is never listed, searched, exported or shared; it reads no notes and writes none, cannot
search earlier conversations, and cannot save a skill. The browser deletes it the moment you leave it —
another conversation, a new one, or closing the tab — and the server sweeps any that slipped through a
day after their last use.

### Your data: export, import, leave

Settings → Privacy → **Your data**:

- **Export my data** downloads one JSON file — profile and username, preferences, notes (with their
  kinds, earlier versions and where each was saved), bots' and groups' memory (likewise), skills with
  their files and whether each is shared, the shared skills added (by name), the skill draft, projects with their source text, scheduled tasks, workflows, the
  feedback you sent (with any conversation copy), what artifacts' pages saved, deep-research runs, the
  MCP servers you added (without their headers and environment, where their secrets are), the indexed
  folders and their files (not the passages or the vectors), the bot team as the Bot page exports it
  (`team`: bots, their memory, groups and their tasks — the Bot page's Import reads it back), a skill's
  earlier version while one is kept, and every conversation with its messages. Usage figures, sign-in sessions and the account's activity log are
  shown in Settings and not repeated in it. Streamed, so a large
  account does not hit the host's response limit. API keys, connector tokens and uploaded files' bytes
  are not in it; incognito conversations are not part of the record.
- **Import conversations** reads `conversations.json` from Claude or ChatGPT (only the branch ChatGPT
  kept, not abandoned edits) or an Ephapse export, in the browser, and sends it fifty conversations at a
  time. Only user and assistant text comes in; original dates are kept.
- **Delete account** asks for the password, and the authenticator code when two-factor is on, then
  removes everything at once. The last administrator of a shared deployment must hand over first.

### Security activity

Settings → Account lists sign-ins (and failed attempts on your account), password and two-factor
changes, keys added and removed, exports, imports, shared links and privacy changes — never what was
said. Addresses are kept only to their network (an IPv4 /24, an IPv6 /48) and the browser only by
family. Kept 180 days — except agreements, kept as long as the account: signing up records which
versions of the terms, the usage policy and the privacy notice were ticked, and an account whose
latest agreement is older than the current documents (`server/legal.js`) is asked once, by a banner
under the header. Administrators see the record across accounts in Settings → People.

### Settings

Settings is laid out as Claude's is: the sections down the left with a search above them, in
groups — **Preferences** (Providers, General, Account, Privacy, Usage, Capabilities, Memory), **This
computer** (System, Extensions, Developer), **Customize** (Skills, Connectors, Plugins), and
**Administration** (People, Feedback) for administrators only. Each section is rows: what a setting
is and does on the left, its switch or choice on the right, saved the moment it changes — there is no
Save button. Only what Ephapse really does is there: System's browser and computer switches are the
cloud browser and cloud computer plugins; Extensions are MCP servers, and Developer adds one by hand;
Customize has **Yours** (a list, with a ⋯ menu per row) and **Discover** (the skills people here share,
the services not yet connected, the plugins switched off — no catalogue, no install counts). Old section
names (`languages`, `behaviour`, `mcp`) still open where their settings went (`public/js/app.js`
`SETTINGS_MOVED`, `public/js/customize.js`).

### Questions with previews

When the assistant asks the person to choose (`ask_options`), an option may be
`{ label, description?, preview? }`. A preview — a layout sketch, a snippet, a sample, kept with its
lines — is shown in a pane beside the list while that option is pointed at or moved to with the arrow
keys, as in Claude Code; an option without one says so. A question with no previews is drawn as it
always was. One-of-these questions only (`public/js/question.js`, `server/tools/askOptions.js`). A
plain string is still an option's label.

### The cloud browser panel

- **Expand** goes to the browser's own full screen where it is allowed, the picture filling it; clicks
  are placed by the picture as drawn, so they land where pointed.
- **Control** (the hand) is there only while the browser is running. Resting, the panel says so over the
  last step's picture, and the button waits.
- **A click that cannot happen says why.** Something on top of the element — a cookie or consent box —
  is named in the error the model reads, rather than reported as a slow site.
- **A helper stopped as it starts** (the machine's session about to end, or a second start of the same
  service) is retried once, and a start that did come up elsewhere is used; the error names the exit
  code. Before starting, the machine's session is extended.

### Your data — what is shared, and Manage

**Settings → Privacy → Your data** has, after Export and Import, one row per kind of thing the account
holds — Shared chats, Shared artifacts, Uploaded files, Your feedback — each with how many can be
reached from outside right now, and **Manage**; Memory preferences goes to Memory. Manage opens a page
inside Privacy (← Privacy goes back) with what anybody else can reach on top and the rest below,
searched by name, twenty to a page:

| Kind | On top | Visibility |
|---|---|---|
| Chats | conversations with a share link | Private / Public — the same share routes as the chat's own button |
| Artifacts | files the assistant made, with a link | Private / Public |
| Uploads | files sent in a shared conversation before it was shared — its visitors can open them | said, not switched: stop sharing the conversation |
| Feedback | feedback sent with a copy of a conversation, which administrators can read | ⋯ → remove the copy |
| Indexed documents | — nothing indexed is reachable by anyone else, so the page has one half | ⋯ → forget the folder |

Each row's ⋯ copies its link, opens, downloads or deletes it. Making something public copies its new
link; making it private takes the link back, and sharing again makes a new one. Incognito
conversations and their files are never listed. Routes: `GET /api/data`, `GET /api/data/:kind`,
`DELETE /api/data/uploads/:id`, `DELETE /api/data/feedback/:id[/transcript]`,
`DELETE /api/data/docs/:id` (an indexed folder, by a hash of its name)
(`server/routes/yourData.js`); page: `public/js/your-data.js`.

### Usage, devices, feedback, changelog

The account menu at the foot of the sidebar (the letter and the username) holds Settings, **Usage**,
Language, Get help, **Give feedback**, **View changelog**, Learn more and Sign out.

- **Usage** opens Settings → Usage: a tab per provider the account has a key for. For each of the
  account's own OpenRouter keys it shows what OpenRouter itself reports (`GET /api/v1/key`): free-model
  requests today against the day's limit (50, or 1,000 once the OpenRouter account has bought 10 USD of
  credit), spend today, this week and this month, and the key's own limit or budget with its reset. The
  deployment's shared key is never asked — its figures are the deployment's. OrcaRouter reports a key's
  credit (`GET /v1/dashboard/billing/subscription`) and no remaining allowance, so its free-model bar is
  Ephapse's own count against the ceiling OrcaRouter publishes; which ceiling applies is shown only once
  it is known, because no endpoint reports what a workspace has paid. Google's Gemini API reports nothing,
  so for it, and for every provider, the page shows what Ephapse counted: requests by day and by model, the week hour by hour (a grid, or a table of every hour that
  scrolls in its own box), and the pace against last week (`server/usageReport.js`,
  `public/js/usage-panel.js`). The line at the top projects the tightest limit at the pace of its
  period so far — on track, or about when it runs out before it resets — and names the model most of
  the week's requests went to. Periods are the providers' own: OpenRouter's reset at midnight UTC
  (weeks from Monday), the deployment's monthly allowance on the UTC month the server sums
  (`public/js/usage-math.js`). The page asks again each minute while it is on screen.
- **Near a limit** — from 80% of the tightest one, again at 90% and at the limit — a banner above the
  composer says how much is used, when it resets, where to get more and links to Usage; bars turn
  amber from 80% and red at the limit. Closing it holds until the next step or the next period
  (`public/js/usage-alert.js`). It is checked as the app opens and after every turn with
  `GET /api/usage/report?part=limits` (no hourly rows), and OpenRouter's answer about a key is shared
  for 15 seconds between the banner and the page.
- **By device** (in Usage) lists every browser the account is signed in on — the browser by family and
  the network, as the security record keeps them — and signs out any one of them. Each sign-in is a row
  in `sessions` (schema 33); signing out, from the list or the menu, ends that cookie for good, and a
  password change ends them all. The cookie is checked when a request starts: a stream already open on
  the signed-out device (a turn's live output, the cloud computer's panel) runs until it closes, and
  nothing after it is let in.
- **Give feedback** sends the area, the kind, what happened and how much it matters — and one of the
  person's conversations only when they switch that on — to the deployment's administrators: kept for
  Settings → People, and announced by email when a mail provider is set. It never reaches a model. A
  conversation sent with it is deleted with the conversation, however that goes; an incognito one is
  never sent. Ten an hour per account, and at most three emails an hour per account, twenty in all.
- **Feedback on one answer** — the thumb left of an answer's copy button (Claude's "Give negative
  feedback"): a problem from Claude's list of twelve (optional) and what was unsatisfying (optional).
  It sends the conversation and that turn as it ran — the message that began it, each reply with its
  model, tokens and reasoning, every tool call with its input and every result, failures marked
  (`answerSnapshot`, schema 35) — so an administrator can see exactly what went wrong, in Settings →
  Feedback under *The answer, as it ran*. The dialog says so before Submit. An incognito conversation
  sends only the words. Deleted with the conversation, like any copy. `POST /api/feedback/answer`.
- **View changelog** shows `public/changelog.json`, newest first; its newest version is the one
  `package.json` says the app is (test/features holds the two together). Add an entry, in Vietnamese and
  English, with every release.

---

## There is one mode

Every conversation is an agent conversation. Tools are always on.

There was once a tool-free "chat" mode with a toggle next to the message box. It existed to protect
conversations from models that could not call tools — but the library now refuses to import one of
those at all, so the only thing the toggle could still do was take abilities away for no reason.
What controls how much freedom the assistant has is the **approval policy** (ask / auto-run /
read-only), which is a far more useful dial.

---

## Choosing where to run it

There is a trap worth naming early: **if you want the assistant to control your computer, your
computer has to be switched on anyway.** Once it is on, a cloud host buys you nothing for that job —
so the "unlimited and free" answer is to skip the cloud and put a tunnel in front of your own machine.

| | Free forever | Time limit per run | PC must be on | Good for |
|---|---|---|---|---|
| **PC + Cloudflare Tunnel** | yes, no card | **none** | yes | Controlling your machine from anywhere |
| **Vercel Hobby** | yes, no card | 300s per request, auto-resumed | no | Chat + web search when your PC is off |
| Render free | yes | none, but sleeps after 15 min idle and cold-starts in 30–60s | no | Tolerable if you accept the wake-up delay |
| Oracle Cloud Always Free | yes, card to sign up | none — it is a real VM | no | A permanent always-on server, more setup |
| Fly.io | no longer free for new users | — | — | — |

Free-tier terms change often. Check the provider's current limits before you rely on them.

### The unlimited path: your PC + Cloudflare Tunnel

[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/) opens an **outbound** connection
from your machine to Cloudflare and hands you a public HTTPS URL. No port forwarding, no public IP, no
time or bandwidth cap, no credit card.

```bash
npm run share             # app + tunnel, one terminal
```

It prints a `https://<random>.trycloudflare.com` URL. Open it on your phone from anywhere, sign in,
done. Add a domain to your Cloudflare account if you want a stable address instead of a random one.

Install `cloudflared`: `winget install Cloudflare.cloudflared` (Windows), `brew install cloudflared`
(macOS), or grab a binary from Cloudflare's releases.

> That URL is public, and so is registration. Set `ALLOW_SIGNUP=false` once your own accounts exist,
> unless you mean to let strangers in.

### Why the Vercel limit rarely bites

A Vercel Hobby function is capped at 300 seconds. A chat turn takes seconds, so the cap only matters
on long agentic runs — and the agent loop writes its state after every step. When a connection is cut
the browser reconnects and continues from the last saved step, up to 25 times. A resumed run
re-checks the approval policy rather than assuming permission was already granted.

So the practical difference is not "limited vs unlimited" but *where the tools run*: Vercel can chat
and search the web; only your own machine can touch your files.

---

## Deploy — GitHub → Vercel → Supabase

### 1. Push to GitHub

```bash
git init
git add .
git commit -m "Ephapse"
git branch -M main
git remote add origin https://github.com/<you>/ai-remote.git
git push -u origin main
```

`.gitignore` already excludes `.env` and `data/`. Never commit your keys.

### 2. Import into Vercel

New Project → import the repo → Deploy. Leave the framework preset as **Other** and leave the build
command empty. `vercel.json` routes `/api/*` to the Express function; everything in `public/` is
served straight from Vercel's CDN.

### 3. Add the database (free)

Create a free **Supabase** project, press **Connect → Transaction pooler** (port 6543), and set that
string as `DATABASE_URL` in Vercel. The schema is created automatically on first request. Step by
step, with the optional certificate and how to bring data over from another database:
[docs/database.md](docs/database.md).

> Why not Neon's free plan: it counts compute hours, and a paired computer standing by keeps the
> database from ever going idle — the hours ran out mid-month (HTTP 402). Supabase's free compute has
> no hour quota. Any Postgres works, Neon included; only `DATABASE_URL` matters. Free-tier limits
> change, so check the current terms before you rely on them.

### 4. Set environment variables

**Settings → Environment Variables**, then redeploy:

| Variable | Required | What it is |
|---|---|---|
| `DATABASE_URL` | **yes** | Supabase's Transaction pooler string (port 6543), or any Postgres. See [docs/database.md](docs/database.md). |
| `DATABASE_CA_CERT` | recommended | The database's CA certificate, so the connection is verified as well as encrypted. |
| `SESSION_SECRET` | **yes** | Signs session cookies. Long and random. Changing it signs everyone out. |
| `ENCRYPTION_KEY` | **yes** | Encrypts every stored credential — provider keys, connector and OAuth tokens, the TOTP seed, MCP headers, hook secrets — each bound to its owner, its purpose and, for the ones sent to a server, where it is sent (the v2 envelope, `server/crypto.js`). Use 32 characters or more. Rotating it is under "Rotating the encryption key" below. |
| `ACCESS_TOKEN` | legacy | One value standing in for both of the above, from before they were separate. Still honoured — the two keys are derived apart from it — but it cannot be rotated in halves, so the server warns at boot. Set `SESSION_SECRET` and `ENCRYPTION_KEY` instead. |
| `ENCRYPTION_KEY_PREVIOUS` | optional | Earlier encryption keys, comma-separated, still able to open what they sealed — only during a rotation, until `npm run secrets:reseal` says the cutover is safe. |
| `ENCRYPTION_REFUSE_V1` | optional | `true` refuses credentials still in the v1 envelope (unbound, from before 1.26.0). Set it only once `npm run secrets:reseal` says "Safe to set ENCRYPTION_REFUSE_V1 … yes". |
| `CRON_SECRET` | **yes** | Authenticates the cron endpoints — the scheduler and the model-library refresh — and the deployment asking itself for the next part of a long turn or a group round (1.28.1: a reply that reaches a function's time carries on by itself, even with the browser closed). Any long random string. Without it scheduled tasks never run, and a long reply carries on only while its page is open. |
| `GMAIL_USER` + `GMAIL_APP_PASSWORD`, **or** `RESEND_API_KEY`, **or** `SMTP_*` | optional | Sends password-reset codes and the assistant's emails. Without one, reset links go to the server log and `send_email` says it cannot send. |
| `EVENT_MAIL_BATCH`, `EVENT_MAIL_DAILY` | optional | The email announcing an event's theme (server/eventMail.js) goes in batches, every address in Bcc: how many a message (default 50, at most 90) and how many a day (default 400), under Gmail's own limits. It goes through Gmail when Gmail is set up, Resend or not. |
| `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` | optional | Lets accounts connect Gmail, Drive, Calendar, Docs, Sheets, Forms, Tasks and Contacts. See [docs/google.md](docs/google.md). |
| `GOOGLE_PICKER_API_KEY` + `GOOGLE_PROJECT_NUMBER` | optional | The Google Picker, where a person chooses the Drive files Ephapse may open (Drive is `drive.file` since 1.33.1): a browser API key, public by design and restricted to this site and the Picker API, and the Cloud project number, the Picker's app id. Without them, picking from Drive says it is not set up. See [docs/google.md](docs/google.md). |
| `GEMINI_API_KEY` | optional | Real Google results in web search (Gemini grounding). An account's own Google key works too. |
| `EMAIL_CONFIRMATION` | optional | Whether a new account confirms its email with a 6-digit code before it is used: `on` or `off`. Unset, it is on whenever mail can be sent (Gmail, SMTP or Resend) and off when it cannot, since a code nobody can receive would lock every new account out. Accounts made before 2026-11-09 were marked confirmed and stay so. |
| `EMAIL_FROM` | optional | The From name and address, e.g. `Elite Business <you@gmail.com>`. The name also heads every email. Defaults to the Gmail/SMTP login, then to Resend's test sender `onboarding@resend.dev`. This and the login (`GMAIL_USER`, `SMTP_USER`) are read the same way: a bare address, `Name <address>` or `"Name" <address>`, quotes around the whole allowed; a login written with a name logs in with its bare address, and one that is a user name (such as `apikey`) is only a login. A value that is not one usable address is skipped for the next, with a warning in the log that names the variable (1.33.3). On Vercel, set it for **Production** too. |
| `EMAIL_REPLY_TO` | optional | Where replies to the assistant's emails go, e.g. `support@yourcompany.com`. Unset, they come back to the sending mailbox. |
| `ALLOW_SIGNUP` | optional | Open by default. `false` closes registration; the first account is always allowed. |
| `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` | optional | Cloudflare Turnstile's two keys (its free plan), for trying Ephapse without an account (1.36.0): a guest session is made only for a token its server-side check passes, within 5 seconds, solved for "guest" on this deployment's own host: `PUBLIC_URL`'s when it is set (so a preview address then makes no guests), otherwise the one the request came to (`server/turnstile.js`). The site key is public and goes to the page; the secret never leaves the server and is never logged. Without both, guest mode is off whatever else says. The owner's steps: [docs/guests.md](docs/guests.md). |
| `GUEST_MODE` | optional | `off` turns guests off. Unset, they are on wherever both Turnstile keys are set. An administrator's switch, Settings → People → Guests (in the Administration group, for `users` or `free_tier`; `PUT /api/admin/guests` with `on: true`, `false`, or `null` to follow this setting again; kept in the database) overrides it either way, at once, on every instance, and is in the administrator's security record. Guests chat with free models only (CoArena's too since 1.36.1, on `COARENA_API_KEY`), without web search, page reading, files, the cloud computer, pictures, connectors, MCP, bots, automations, projects, sharing, settings or keys; one message each, then they are asked to sign up free (a second message, a retry or an answer to a question card is refused with 403 `guest_signup`, while the one turn carried on by itself, resumed or reconnected with its own run's id and nothing new is that turn, not a second; a try that got no answer, such as a turn that failed before a word, is given back); no more than 40 a day from one address, and all of them a fifth of the free capacity a day (see `FREE_MODEL_DAILY`); their conversations are deleted 7 days after the last message, or move into the account they sign up for or sign in to (`server/guests.js`). |
| `FREE_MODEL_DAILY` | optional | The deployment's free capacity for model requests in a day, on its shared model keys, which all guests together may use a fifth of, counted in guests' messages. Unset, it follows the shared `OPENROUTER_API_KEY`'s own account: 50 a day while it has never bought credit, so 10 guest messages; 1,000 once it has, so 200. That status is read once a day by itself, by the same reader as the administrators' Free allowances page and "Check again now", which read it too: by the daily cron (`/api/cron/refresh-models`) on a deployment, by a local server's own scheduler, and by a refresh of the model list asked for by hand. It is never read while a person waits for a page, and never for a guest's message; it is kept in the database against the key. Until it has been read, it is 50, and a key that is changed is read the next time; a read that fails leaves the last status known. Set this to state the figure yourself, every provider's free allowance added up. Too high lets guests take more than their share; too low only turns them away sooner. |
| `DESKTOP_ACCESS` | optional, worker | `true` lets the assistant drive real applications on that machine. Off by default; see the platform table under "Desktop control". |
| `DEFAULT_MONTHLY_TOKEN_LIMIT` | optional | Monthly cap for accounts using a shared key. Ignored for accounts with their own. |
| `TAVILY_API_KEY` or `BRAVE_API_KEY` | recommended | Reliable web search. Without one, search scrapes DuckDuckGo, which is best-effort. |
| `STACKEXCHANGE_KEY` | recommended | A free Stack Apps key for `code_context`: 10,000 Stack Exchange requests a day instead of 300 — a quota of the server's address, shared by every account. |
| `KEY_CHECKS` | optional | On by default: a key pasted in Settings → Providers is checked with its provider before it is kept (and OpenRouter says whose account it is, and whether it has paid). `off` skips the check — for test suites that save made-up keys. |
| `FREE_TIER_ONLY` | optional | On by default: every metered search service stops at its free allowance (see "Free tiers"). `false` counts them but stops none, for a deployment that pays. |
| `FREE_TIER_USER_MONTHLY_MIN` / `FREE_TIER_USER_MONTHLY_MAX` | optional | The bounds of an account's worked-out monthly share of metered searches (defaults `30` and `900`). Replaces `FREE_TIER_USER_DAILY` (1.30.0), which is no longer read. |
| `FREE_SHARE_RESERVE` | optional | The part of the free keys' capacity kept back on the 1st for people who start later in the month (default `0.2`). |
| `FREE_STORAGE_BYTES` | optional | What an account that is not an administrator may keep in files, in the database or in R2 (default `500000000`, 0.5 GB); see "Photos and files". |
| `R2_ACCOUNT_ID` + `R2_ACCESS_KEY_ID` + `R2_SECRET_ACCESS_KEY` + `R2_BUCKET` | optional | Keep files and their preview pictures in a Cloudflare R2 bucket instead of the database, up to 25 MB each, sent and fetched by the browser through short-lived signed links (1.35.0). All four or none: with only some set, files stay in the database and the log names what is missing. On www.ephapse.net they go on Vercel (Production only; Preview deployments get none, so they keep files in the database) before 1.35.0 reaches production: the version before ignores them, and 1.35.0's privacy notice is true only with them. Once 1.35.0 runs with them, new files go to the bucket at once and old ones start moving. See [docs/r2.md](docs/r2.md). |
| `R2_SIGN_LENGTH` | optional | `0` leaves the file's size out of upload links. Set it only if `scripts/r2-check.mjs` or a real upload shows R2 refusing a correctly sized signed upload ([docs/r2.md](docs/r2.md), step 6). Unset, each link is held to its size. |
| `BILLING_MODE` | optional | Who sees billing: `preview` (the default when unset or unknown) shows plans, checkout and the Billing tab to administrators only, and nobody is refused; `off` hides it and every billing route answers 404; `live` is for going live (B2) and is not used yet. |
| `SEPAY_BANK_ACCOUNT` | optional | The bank account SePay watches and the QR pays into (the receiving account number). Without it checkout cannot show a QR and no transfer is taken: the webhook answers 503 and the backup poll asks nothing. |
| `SEPAY_BANK_CODE` | optional | The bank's short code for the QR, as SePay's QR image expects it (for example `MBBank`). |
| `SEPAY_ACCOUNT_NAME` | optional | The account holder's name shown beside the QR. |
| `SEPAY_WEBHOOK_SECRET` | optional | The secret of SePay's webhook (HMAC-SHA256, set in SePay's dashboard when the webhook is made): `POST /api/billing/sepay` is checked on its raw bytes with it and answers 404 while it is unset. Without it the webhook answers 404 (the backup poll, with `SEPAY_API_TOKEN`, can still take transfers). |
| `SEPAY_API_TOKEN` | optional | A SePay API key (Cài đặt công ty → API Keys) for the backup poll of `userapi.sepay.vn`, which takes transfers the webhook missed. Without it nothing is polled. |
| `BILLING_SELLER_NAME` | optional | The seller's name printed on receipts (default `Ephapse`). |
| `BILLING_TAX_RATE` | optional | A VAT percentage (for example `10`). Receipts, e-invoices and the checkout's summary carry a tax line ("of which VAT") only when this is a number; unset means none. Prices include the tax. A receipt is never a VAT invoice either way. |
| `SEPAY_EINVOICE_CLIENT_ID` | optional | The client id of SePay's e-invoice API. E-invoices are built but stay **off** until this, the secret and the template are all set - and they need a tax code and a digital signature registered with SePay. With them off nothing reaches SePay. |
| `SEPAY_EINVOICE_CLIENT_SECRET` | optional | The client secret of SePay's e-invoice API (Basic auth to get a 24-hour token). Never logged or returned. |
| `SEPAY_EINVOICE_TEMPLATE` | optional | The invoice template code from your SePay provider account (`1` = VAT invoice, `2` = sales invoice). The series (`C26...`) is read from the provider account each time, never fixed here. |
| `SEPAY_EINVOICE_SANDBOX` | optional | `1` sends e-invoice calls to SePay's sandbox (`einvoice-api-sandbox.sepay.vn`) instead of production. |
| `E2B_CONCURRENT_LIMIT` | optional | How many cloud-computer machines E2B lets this deployment run at once (default 20). The billing administrator's card shows the machines running against it, counted from E2B with `E2B_API_KEY` (asked at most once a minute; the key stays on the server). |
| `DATABASE_INCLUDED_GB` | optional | The database size, in gigabytes, that the hosting plan includes (default 8). The billing administrator's card shows the database against it. |
| `E2B_ACCOUNT_MIN_MILLS` | optional | The least cloud-computer time an account's share can be worked down to, in thousandths of a dollar (default `133`, about an hour). Replaces `E2B_ACCOUNT_DAY_FLOOR` (1.30.0). |
| `QUALITY_GATE_ROUNDS` | optional | How many times a finished answer citing an address no source holds is sent back to correct that sentence, before the link is dropped (1–3, default `2`). Each round is one short call, made only while something is still flagged. See "The quality gate". |
| `PROVIDER_REQUEST_BUDGET_MS` | optional | How long one call to a model may take, every key and retry together (default `240000`, under the 300 s a Vercel function lives). Waits and first-word timeouts are cut to what is left, and a stumble's Retry-After is waited a minute at most, so a provider that will not answer ends the turn with a reason rather than a cut-off stream. This budget starts again with each call, so a turn also has a deadline, 270 s after it began on this function, that bounds what a call waits for — a stumble's retry, a rate-limited key's rest, the wait for a first word — on the turn's steps and when it folds the conversation. It does not cut a reply that is already streaming, and a call still gets 20 s to start (the least worth trying), so a long turn can outlive the function; a turn cut off that way is picked up again (`server/resume.js`) rather than ended early.
| `EXA_FREE_MILLS`, `TAVILY_FREE_CREDITS`, `BRAVE_FREE_REQUESTS`, `GOOGLE_FREE_DAILY`, `STACKEXCHANGE_FREE_DAILY` | optional | Exa's, Tavily's and Brave's are each key's default ceiling — a service's allowance is the sum over its keys, and a ceiling the owner sets on a key, or Tavily's own report of the key's plan, comes first; Google's and Stack Exchange's are the service's ceiling. Set one if its free tier is not the default: Exa in thousandths of a dollar a month (9500), Tavily credits a month (950), Brave requests a month (950), Google grounded searches a day on the deployment's Gemini key (450), Stack Exchange requests a day (280, or 9500 with a key). |
| `FIRECRAWL_API_KEY` | optional | Firecrawl (firecrawl.dev, Free or Hobby plan, the owner's being Hobby; one key is the environment's, the owner may add more and choose one as the paid key in Settings → Free allowances): a search engine, pages that refuse this server, a site's pages, code discussions and the free paper and law indexes. See "Searching the web". |
| `FIRECRAWL_FREE_CREDITS`, `FIRECRAWL_SEARCH_FREE`, `FIRECRAWL_SCRAPE_FREE`, `FIRECRAWL_MORE_FREE`, `FIRECRAWL_INDEX_FREE_DAILY` | optional | `FIRECRAWL_FREE_CREDITS` is each key's fallback month (950), used until Firecrawl reports the key's plan — the live plan wins (95% of it; Hobby's 5,000 → 4,750). `FIRECRAWL_INDEX_FREE_DAILY` is each key's free-index calls a day (950). `FIRECRAWL_SEARCH_FREE`, `FIRECRAWL_SCRAPE_FREE` and `FIRECRAWL_MORE_FREE` fix the searches, pages read, and site maps, crawls and code shares outright; unset, they are 60% / 35% / 5% of the summed capacity of all Firecrawl keys. |
| more keys for `EXA_API_KEY`, `TAVILY_API_KEY`, `FIRECRAWL_API_KEY` | in the app | The variable is key 1; up to 10 per service, key 1 among them, are added by the owner in Settings → People → Free allowances (in the Administration group), with one optional paid key each. |
| `SEC_USER_AGENT` | recommended | Market data: how SEC EDGAR is asked, as SEC requires — `Ephapse <contact email>`, the owner's real contact. Without it SEC is never asked, and US statements, filings and the US screen fall back to Yahoo or say so. See `docs/vercel-config.md`. |
| `COINGECKO_DEMO_KEY` | optional | Market data: CoinGecko's free Demo key (no card) — 100 calls a minute of the deployment's own instead of a share of the server address's. |
| `FRED_API_KEY` | optional | Market data: FRED's free key, for US rates, inflation, unemployment and GDP. Without it US series come from the World Bank (annual). |
| `FIN_SOURCE_<NAME>` | optional | `off` switches one market data source off everywhere at once — `YAHOO`, `VNDIRECT`, `KBS`, `VIETCAP`, `SEC`, `COINGECKO`, `FRANKFURTER`, `ECB`, `ERAPI`, `VIETCOMBANK`, `SJC`, `WORLDBANK`, `FRED`, `NSO`, `FMARKET`. For a source that objects or keeps refusing. `on` asks a source this server would otherwise leave alone: on Vercel, SJC is off (a bot check turns datacenters away) and so is Vietcap outside Asia (it refuses US addresses) — measured in `docs/research/2026-11-10-finance-probe-iad1.md`. |
| `COINGECKO_FREE_MONTHLY`, `COINGECKO_FREE_MINUTE`, `YAHOO_FREE_DAILY`, `VNDIRECT_FREE_DAILY`, `KBS_FREE_DAILY`, `VIETCAP_FREE_DAILY`, `SEC_FREE_DAILY`, `FRED_FREE_MINUTE` | optional | Market data ceilings, pooled for the deployment: CoinGecko 9500 a month and 90 a minute, Yahoo 5000 a day, each Vietnamese broker 3000 a day, SEC 20000 a day, FRED 100 a minute. |
| `FIN_PACE_SCALE` | optional, tests | Scales the pause between two calls to one market data source (1 a second to a broker, 2 to Yahoo, 5 to SEC): `0` for none, as the test suites set it. Leave it unset. |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY`, `OPENROUTER_API_KEY`, `ORCAROUTER_API_KEY`, `RUNCRATE_API_KEY`, `COARENA_API_KEY` | **usually leave blank** | The deployment's own model keys. Since 1.36.0 only guests trying Ephapse out, administrators and accounts on a paid plan spend them; every other account brings a model key of its own ("Who may spend the shared model keys", and "Each person brings their own model key" under Accounts). On them only free models run, Google's key excepted, unless `FREE_TIER_ONLY=false` ("Free tiers"). `GOOGLE_API_KEY` also stands in for `GEMINI_API_KEY` in web search, for every account. Runcrate's and CoArena's, and what each of their accounts must hold first: [docs/provider-keys.md](docs/provider-keys.md). |
| `PUBLIC_URL` | recommended | Your deployment URL. Used to build links in emails (without it they are guessed from the request), and the address Settings → System → Address safety and `npm run domain:check` check. Also the address a bot's webhook shows and Telegram to Chief is pointed at; Telegram needs it to be https. Since 1.36.0 it is also the one host a guest's Turnstile token is accepted from: serve the app on one of `ephapse.net` and `www.ephapse.net` and redirect the other to it, or a guest on the other is refused ([docs/guests.md](docs/guests.md)). |
| `INSIGHTS` | optional | `off` stops the app loading Vercel Web Analytics and Speed Insights. On by default on Vercel only — see below. |
| `SPEED_INSIGHTS_SAMPLE_RATE` | optional | Share of page loads whose speed is sent, `0`–`1` (default `1`). Lower it if Speed Insights nears its free allowance. |

Worker tokens are not environment variables: each person generates their own in the app, under
**Settings → Worker**.

**Rotating the encryption key** (1.26.0). Every stored credential carries the id of the key that
sealed it, so a key can change without anyone losing what they saved:

1. Set the new `ENCRYPTION_KEY` on the deployment and move the old one into `ENCRYPTION_KEY_PREVIOUS`.
   Redeploy. Both now open what they sealed; new writes use the new key.
2. With the deployment's environment (its `DATABASE_URL`, `ENCRYPTION_KEY`, `ENCRYPTION_KEY_PREVIOUS`),
   run `npm run secrets:reseal` — a dry run: what is due, what will not open, and which key sealed how
   many. Then `npm run secrets:reseal -- --apply --key-id <id>`, with the id Settings → Admin →
   Free tier shows; it refuses any other, so a laptop holding a different key cannot write.
3. It counts again after writing and ends with "Safe to set ENCRYPTION_REFUSE_V1=true and drop older
   keys …: yes" or "no" (exit code 1 on "no"; `npm run secrets:reseal -- --check` asks the same
   without writing, for a script to stop on). Only on "yes" remove the old key from
   `ENCRYPTION_KEY_PREVIOUS` — and, the first time, set `ENCRYPTION_REFUSE_V1=true`.

**The deployment does steps 2 and 3 itself** (1.28.2, `server/secretsCutover.js`): its sweep seals
everything again under the key that seals now, counts at most hourly, and refuses v1 once two counts an
hour apart are clean — a flag in the database, no variable to set. Settings → Admin → Free tier shows
where it stands; the owner can let v1 in again there. The command above is for doing it by hand, or
from a laptop, after a rotation.

A value that will not open is never overwritten: it is counted, and either the key that sealed it goes
back into `ENCRYPTION_KEY_PREVIOUS` or the person enters it again. **No going back below 1.26.0**
once it has written anything: 1.25.0 reads every v2 value as "not configured" (keys, two-step codes,
hooks), so a rollback past it means re-entering them.

**Rolling back below 1.36.0:** 1.35.x has no guests. It reads a guest's session cookie as an ordinary
account's, with every tool and the shared model keys. Before any rollback, switch guests off (Settings →
People → Guests) and delete them with `DELETE FROM users WHERE role = 'guest';`: their conversations and
sessions go with them, and their message counts run out by themselves. Never roll back below 1.35.0 (R2).

**Rolling back to 1.36.0** changes nothing in the database. It reads `freeThird` as nothing and refuses a stored
CoArena suggestion, so the next of the administrators' choices that is not CoArena's and that the account can run
serves; from its next library refresh CoArena's prices are read a million times too small again, and Runcrate's free
models are refused again. CHANGELOG.md's 1.36.1 notes say the rest.

**Page views and page speed.** On Vercel the app loads Vercel Web Analytics and Speed Insights
(`@vercel/analytics`, `@vercel/speed-insights`, copied into `public/vendor/vercel` by
`npm run vendor:insights`). Turn both on once in the dashboard (**Analytics** and **Speed Insights**
tabs). Both are free on Hobby within their allowance — 50,000 analytics events a month and 10,000
speed events over a rolling 30 days; past either, collection pauses and nothing is billed. What is
sent is only the page's address cut to its path (this app keeps reset, share and chat tokens after
`?`, and those never leave), no cookies, and nothing at all from a browser set to Do Not Track or
Global Privacy Control. Settings → Privacy tells people so. A self-hosted copy loads
neither.

Get one of the three required ones wrong and the deployment says so plainly — every request answers
`503` naming the variable that is missing, rather than a platform error page with the reason buried
in a log. `npm run test:deploy` checks the same things locally before you push: that `vercel.json`
declares the files read at runtime, that the schema migrates an existing database rather than
assuming a fresh one, and that the serverless-only branches behave.

<details>
<summary><b>Everything else the server reads</b> — none of it needed; each has a default that suits the free tier</summary>

| Variable | What it changes |
|---|---|
| `POSTGRES_URL` | Read when `DATABASE_URL` is not set; some integrations use this name. |
| `DATA_DIR` | Local runs only: where the in-process Postgres keeps its files. Default `data/`. |
| `PORT` | Local runs only: the port the app listens on. Default `5173`. |
| `MAX_TURN_TOKENS` | Tokens one turn may spend before it stops: 2,000,000 by default on a shared key, no limit on an account's own key. `0` turns the limit off. |
| `PRICE_MARKUP` | A share shown on top of provider prices, as a fraction — none by default (`0`): every price is the provider's own; `0.1` would add ten percent. A value outside 0–1 is ignored. Stored costs stay the provider's own. |
| `STREAM_STALL_FIRST_MS` / `STREAM_STALL_MS` | How long a reply may stay silent before it counts as stalled: before its first token (default `150000`) and between tokens (default `90000`). |
| `IMAGE_MODEL` | The model `generate_image` uses. Default `gemini-3.1-flash-image`. |
| `GOOGLE_SEARCH_MODEL` | The Gemini model behind grounded web search. Default `gemini-2.5-flash`. `GOOGLE_API_KEY` is read when `GEMINI_API_KEY` is not set. |
| `GOOGLE_REDIRECT_URI` | Overrides the Google connector's callback, `<your origin>/api/connectors/google/callback` by default. See [docs/google.md](docs/google.md). |
| `ANTHROPIC_BASE_URL` | Sends Anthropic requests to another endpoint, such as a proxy — what `OPENAI_BASE_URL` does for OpenAI. |
| `THESPORTSDB_KEY` | Your own TheSportsDB key for the scores card. Default is their free test key. |
| `RESEARCH_REPUTABLE_DOMAINS` | Comma-separated sites deep research counts as reputable, on top of its built-in list. |
| `SANDBOX_DISABLED` | `1` hides the cloud sandbox. On Vercel it is offered automatically; elsewhere it needs `VERCEL_TOKEN`, `VERCEL_TEAM_ID` and `VERCEL_PROJECT_ID`. |
| `E2B_API_KEY` | Runs each account's cloud computer on E2B first (`server/e2b.js`), with the Vercel Sandbox standing in when E2B cannot: no key, this month's share of the credit spent, all twenty E2B machines running, or E2B not answering. An E2B machine pauses after ten idle minutes, keeping its memory and disk, and is not billed while paused. Every command is sent as root and drops to the account with `setpriv`; none reads a login file, the account's or root's. When the app first meets a machine it closes what E2B leaves open: `/usr/local` becomes root's alone and the account loses its `sudo`, so root is only `as_root`, which asks first. Use a Hobby key with no card on the team, so a spent credit is a refusal and never a bill. |
| `E2B_TEMPLATE` | The E2B template machines are made from. Leave it unset: the default is `ephapse-computer`, built by `npm run e2b:template` (2 vCPU and 2 GiB, or `E2B_TEMPLATE_CPUS` / `E2B_TEMPLATE_MEMORY_MB`). A machine's memory is fixed when it is made, so this decides everything the cloud browser can do. If the template is not found, machines fall back to `base` for ten minutes and say so. Set this only to use a template of your own. |
| `E2B_CREDIT_MILLS` / `E2B_CREDIT_EXPIRES` / `E2B_CREDIT_LASTING_MILLS` | The E2B credit, in thousandths of a dollar: the part that lapses (default `100000`), the day it lapses (default `2027-12-01`), and the part that never does (default `5000`). A month may spend what was left of the lapsing part when it began, divided by the months left before it lapses, so a quiet month passes its share on and none of it lapses unused; then the lasting part. Each is taken at 97%. The use and this month's ceiling are in Settings → People → Free allowances (in the Administration group). |
| `E2B_ACCOUNT_SHARE` | The most of the month's E2B credit one account's machine may use (a fraction, default `0.34`; its share is worked out from the people using it, between `E2B_ACCOUNT_MIN_MILLS` and this). Past it, that account's cloud computer runs on the Vercel stand-in, so one busy account cannot spend the month for everybody. |
| `CLOUD_ACTIONS_PER_DAY` / `CLOUD_ACTIONS_TOTAL_PER_DAY` | Cloud browser and sandbox actions a day, per account (default `60`) and in all (default `400`) — sized to Hobby's CPU allowance. Raise them on a paid plan. |
| `VERCEL_SANDBOX_MONTHLY_CPU_HOURS` | The Vercel stand-in machine (used when E2B cannot start one) is counted here in CPU-hours a UTC month (wall time kept awake x 2 vCPUs, an upper bound of Active CPU) and is not started past this figure, whatever the Vercel plan, so it can never bill (default `4.5`, 90% of Hobby's 5 free hours). Shown on Settings → Free allowances. |
| `CLOUD_BROWSER_BLOCK_TRACKERS` | `0` lets the cloud browser load the well-known analytics, advertising and session-recording hosts it otherwise cannot resolve (on by default; the list is `TRACKERS` in `server/cloudBrowser/service.mjs`). |
| `CLOUD_CHECKS_PER_DAY` / `CLOUD_CHECKS_TOTAL_PER_DAY` | New stdio MCP servers checked on a scratch machine a day, per account (default `5`) and in all (default `30`). A check installs and starts a package on a machine of its own, so it costs far more than one action. A command somebody has already added needs no check. |
| `WORKER_IDLE_SLEEP_MS` | How long a connected computer's poll waits while its account is idle but somebody has the app open: `5000` on Vercel, `0` elsewhere. It saves function calls on the free tier; `0` turns it off. |
| `WORKER_AWAY_SLEEP_MS` | The same while nobody has the app open and nothing has run for ten minutes: `30000` on Vercel, `0` elsewhere. Its poll then keeps the computer marked online and its heartbeat drops to every five minutes; see [docs/database.md](docs/database.md). |
| `DATABASE_DRIVER` | `pg` or `neon`, to override the driver chosen from `DATABASE_URL` (a `*.neon.tech` host takes Neon's, anything else a connection pool). |
| `DATABASE_POOL_MAX` | Database connections per function instance. Default `1`, as Supabase asks of serverless functions. |
| `ALLOW_MCP_STDIO` | `true` lets stdio MCP servers (`npx -y gitnexus@latest mcp`) run as programs beside the server, on a single-owner machine. Off by default, and never on Vercel: on a shared server that is running a command somebody typed, with every account's keys in reach. Without it, stdio servers run on each account's own cloud computer (on E2B, or the Vercel Sandbox, so `SANDBOX_DISABLED` switches them off too): started only when a tool is called, and checked once on a scratch machine the first time anybody adds a command, so the next account to add the same one has it at once. |
| `LOG_LEVEL` / `LOG_FORMAT` | `debug` adds debug lines. `json` or `text` overrides the format, which is JSON on Vercel and readable text elsewhere. Every model call is one `gen_ai.span` line with the OpenTelemetry GenAI attributes (`gen_ai.request.model`, `gen_ai.usage.input_tokens`, `error.type`, `duration_ms`…) beside the request's trace id — never any content — so a collector that reads JSON logs can lift them as spans. |
| `REPO_URL` | The repository the "connect a computer" command clones. Default this project's; set it on a fork. |

> **Deploying 1.33.0 (the rename to Ephapse): rebuild the cloud computer template first.** The machines, the cloud browser and the MCP checks run from a template named `ephapse-computer`, and its internal names changed with the product. Run `npm run e2b:template` before deploying. The machine's version is raised (`BASE_VERSION` 3), so after the rebuild each account's cloud computer moves to a new machine on its next use, with its home folder carried across. Until the rebuild, new machines are made from E2B's basic template and existing ones keep running, but the cloud browser and the MCP checks do not answer on them. Remembered devices and shared-link sessions (their cookies were renamed) reset once.

</details>

### 5. Create the first account

Open the deployment. With no users yet, the gate offers to create the first account — **it becomes the
administrator**. Everyone after that signs up the same way, with an email and a password.
**Settings → People** is the Users page. It shows the top 10 by tokens this month (ties by name), and "See all"
opens a full-screen list, 20 to a page, with ← and → buttons on both sides (the arrow keys too, when the cursor
is not in a text field; Esc closes it). Paging is done in the database
(`GET /api/admin/users?page=&size=`, 1 to 50 a page, default 20), so a deployment with many accounts reads
one page, not all of them. Under the list are Administrators, Recommended models and Free allowances; the
explanatory notes that used to sit above them are gone, and members still see their own monthly share in
Settings → Usage. An admin can set per-person token limits, suspend an
account, or remove one. Set `ALLOW_SIGNUP=false` to close registration once everyone is in.

### 6. Connect a computer (optional but the good part)

Each person does this for their own machines, and only their own conversations can reach them.

On the computer you want the assistant to work on:

Press **Set up a computer** in Settings → Computers. It gives you one line to paste on the machine
you want to use — it already contains this deployment's address and a setup token for your account:

```powershell
$env:AIR_TOKEN='…'; $env:AIR_SERVER='https://your-app.vercel.app'; $env:AIR_REPO='…'; irm https://your-app.vercel.app/setup.ps1 | iex
```

That downloads the code, installs it, pairs the machine, and sets it to start at login. No code to
read off a terminal and type back.

**It stops and asks first, and that is deliberate.** Before anything is installed it prints the
account the machine is about to be given to, and refuses to continue without a typed `YES`:

```
  This will give  you@example.com  full access to this computer:
  its files, a shell, and control of your screen.

  Type YES to continue:
```

The reason is the direction. A pairing code travels *from* the machine *to* its owner, so nobody can
be tricked into typing somebody else's code. A setup token travels the other way, which means it can
be handed to a person along with a plausible story — "paste this to activate your trial" — and the
machine that pastes it belongs to whoever minted the token. Naming the account turns that from a
paste that looks harmless into a decision somebody made. Never paste a setup line another person
sent you.

The token lasts ten minutes and works once.

### Or do it by hand

```bash
git clone <your-repo-url> ai-remote
cd ai-remote
npm install

npm run connect -- https://your-app.vercel.app
```

The address is on the **Computers** tab of your own deployment, under Settings, already written into
a line you can copy — so there is nothing to type from memory.

**Not `npm start` here, and the difference matters.** `npm start` brings up a *second copy of the
app* on this machine and points the worker at that, so the pairing code it prints lands in a database
your deployment cannot see. Typing that code into the deployed app gets "this code is not valid" —
correctly, and confusingly. `npm run connect` starts the worker alone and points it at the address
you name.

The address is remembered in `worker/.env`, so from then on a plain `npm run connect` is enough. Name
a *different* server and the stored token is cleared first: a token only works on the server that
issued it, and carrying one across would give a 401 and a misleading "no longer paired".

It shows a pairing code:

```
  ┌─────────────────────────────────────┐
  │                                     │
  │      Pairing code:   H4PW-GW6T      │
  │                                     │
  └─────────────────────────────────────┘
```

Open the deployment on any device, sign in, and press **Computers** in the header. Type the eight
characters. The machine connects within a couple of seconds, writes its token to `worker/.env`, and
never asks again — the indicator turns green and the file and shell tools appear. `Ctrl+C` and they
disappear; the assistant is told they are unavailable rather than left to fail.

**Nobody needs to know a flag.** A plain `npm start` always brings the worker up: with a token it
connects, without one it offers a code and waits. Nothing to configure, nothing to remember.

**Whoever holds the code decides.** The machine names no account and reads nothing — it can only ask
to be adopted. So it can be paired from a phone, from a different browser, or by a **different
account entirely**: a colleague pairing a shared workstation to theirs is the same three steps.

**Every code is new and single-use.** A fresh one is minted for each attempt, it expires in ten
minutes, and claiming it deletes it. Unpair a machine in the app and it simply asks again — it prints
a new code and waits — rather than telling anybody to go and edit a file on it.

> If the app and the unpaired computer happen to be the same machine — the ordinary case for somebody
> who just ran `npm start` — the pairing sheet shows the code with a copy button, so there is nothing
> to read across from a terminal. That only works because the two are on the same disk: a server
> cannot otherwise tell which unclaimed code belongs to the person looking at it, which is the entire
> point of a code.

**Sign in on any device and your computers are simply there.** The pairing belongs to the account,
not to the browser, so a phone on mobile data reaches the desktop at home exactly as the laptop next
to it does.

**As many computers as you like.** A laptop and a desktop, work and home. Each gets its own token and
can be unpaired on its own. When more than one is online, **Settings → Computers** marks which one
the assistant is working on and lets you switch; tool calls are addressed to that machine rather than
going to whichever polled first.

**Change the working folder from the app.** Each computer has a box in **Settings → Computers** for
the folder it works in. Type a path, press Save, and it moves within about fifteen seconds — no file
to edit on that machine and nothing to restart. You can also just ask: *"work in D:\projects\shop
from now on"* uses the `set_workspace` tool, which always stops for a yes because it moves the
boundary the file tools are confined to. A folder that is not there is refused and reported rather
than silently created, so a typo does not become an empty workspace and a confusing hour.

> The folder and the reach are different settings, and it is worth knowing which
> is which. The **folder** is where relative paths resolve, chosen from the app.
> The **reach** — whether the assistant may leave that folder at all — is
> `FILE_ACCESS` on the machine itself, deliberately not remotely changeable: how
> far a computer can be driven is a decision that should need a hand on that
> computer. With the reach left narrow, moving the folder is how you grant
> access to one project rather than to the disk.

> Direction matters here. The computer asks for a code and waits — it never
> names an account and cannot reach anything. What makes it yours is a signed-in
> person typing that code, which is the only step that touches an account at all.

Want only the worker on a headless box? `npm run connect -- <url>`. Want only the
app, with no worker at all? `npm start -- --no-worker`.

> There used to be a second way in: generate an account-wide token, paste it into a file on the
> machine, restart. It is gone. One token per account meant adding a second computer silently cut off
> the first, it took six steps and a text editor, and every one of those steps was somewhere to give
> up. Tokens issued under the old scheme still authenticate, so nothing that was working stops.

> **Tip for one set of chats everywhere.** Put the same `DATABASE_URL` in your local `.env` as the
> deployment uses, and the local app becomes the *same* app — same accounts, same conversations —
> just served from your machine, with the tools running in-process and no worker needed.

---

### 7. A computer that is always on

Everything above assumes the machine being driven is the one in front of you, which means the
assistant stops existing when you shut the lid. It does not have to be. **The worker is what gets
driven, and it does not care whose computer it is running on** — put it on a Windows VM in a cloud
and you get a full desktop the assistant works in, awake while everything of yours is off.

Nothing here is a different mode of the app. It is the same three steps as any other computer, done
on a machine you rent instead of one you own.

```powershell
# On the VM, over RDP, once:
winget install OpenJS.NodeJS.LTS Git.Git
git clone <your-repo-url> C:\ai-remote ; cd C:\ai-remote ; npm install

# worker\.env
DESKTOP_ACCESS=true      # the whole screen, not just the browser sandbox
FILE_ACCESS=full         # optional: reach outside the workspace folder

npm run connect -- https://your-app.vercel.app   # worker only; the app is already deployed
```

Pair the code from any device, then **Settings → Computers** to make it the machine tool calls go to.
The live screen panel now mirrors that desktop, so you can watch it work from a phone.

> Watching is not the same as touching. *"You can take the controls"* in the panel drives the
> **browser sandbox**, and only when the app and the browser are on the same machine — it is not a
> remote desktop. To do something yourself on the VM, such as signing into a site the assistant is
> stuck on, connect over RDP. Everything the assistant does there is unaffected by you being
> connected at the same time.

Three things decide whether this actually works, and all three are Windows, not this app:

- **The session has to stay interactive.** UI Automation and `SendInput` drive a real desktop; there
  is not one in a locked session or in a service. Closing RDP with the ✕ **locks** the session and
  the desktop tools stop until you connect again. Disconnect with `tscon 1 /dest:console` instead,
  which leaves the session running on the virtual console — or turn on auto-logon and never sign out.
- **Start it at logon, not as a service.** A service runs in session 0, which has no desktop at all.
  A Task Scheduler task with *"At log on"*, *"Run only when user is logged on"*, pointed at
  `npm run connect`, is the arrangement that survives a reboot.
- **Nothing may lock the screen.** Turn off the screen saver, the lock timeout, and sleep. A lock
  screen is a desktop the assistant cannot see past.

**The always-running part is [scheduled tasks](#scheduled-tasks), not the VM.** The VM is only a
machine that stays awake; what makes work happen while you sleep is the scheduler in the app firing a
conversation on its own, whose tool calls land on that always-on desktop. A cloud VM without a
schedule is just a computer you can reach from your phone — which is also useful, and is what most
people want.

> **A Windows VM costs money, per hour, whether or not anything is happening.** A small always-on
> instance is roughly the price of a streaming subscription; the smallest ones will run the worker
> and struggle with a browser. This is the one part of Ephapse with an unavoidable bill attached,
> which is why it is opt-in and last in this document rather than assumed.

---

## How it is put together

```
api/index.js          Vercel entry point — exports the Express app
server/
  app.js              routes: auth, chats, settings, SSE stream, worker relay, admin
  agent.js            the agent loop, tool approval, resume
  auth.js             accounts, sessions, email links, 2FA, worker pairing
  crypto.js           scrypt password hashing, AES-GCM key encryption
  email.js            Resend / SMTP / console delivery and the templates
  screenHub.js        the live screen: SSE fan-out, polling fallback
  usage.js            per-account token accounting and the monthly quota
  settings.js         per-user prefs and encrypted provider keys
  pdf.js              text out of a PDF, for the models that cannot be handed one
  search.js           Exa, DuckDuckGo, Tavily, Brave — tried in order until one answers
  office/             Word, Excel and PowerPoint — read and written, no dependency
    zip.js            the archive an Office document actually is
    xml.js            just enough XML, with no entity resolution at all
    blocks.js         one document model every reader and writer meets in
    markdown.js       Markdown in, blocks out — the authoring language
    docx.js / xlsx.js / pptx.js   one format each, both directions
  providers/          one streaming interface over five APIs
  tools/              tool schemas, cloud implementations, execution router
  store/              Supabase/any Postgres, Neon and PGlite behind one interface
  routes/             six route groups lifted out of app.js — chats, files,
                      workspace, connectors, mcp, workflows
  research/           deep_research: plan, gather, debate, grade, report
  workflows.js        multi-step jobs that survive being interrupted
  mcp/                tool servers the user connects, discovered per account
  skills/             procedures that ship with the app
  roleModel.js        which calls deserve the conversation's model, and which
                      go to a cheaper one
  autoPick.js         the `auto` model id → OpenRouter's free router
  i18n/               the server's own sentences, in the reader's language
  util/trace.js       the request id every log line carries
worker/               the process that runs on someone's machine
  browser.js          the browser sandbox, driven over CDP
  desktop.js          desktop control, and the camera process
  desktop/host.ps1    UI Automation + SendInput, one long-lived process
  desktop/capture.ps1 screen capture, deliberately its own process
  screen.js           which source owns the screen, and whether anyone watches
public/               the frontend — no build step, no framework
scripts/
  launch.js           one command: web app + worker + optional tunnel
  whoami.js           which accounts exist in this database
  reset-password.js   the way back in when email is not configured
  server-messages.js  every sentence the server writes, read from the source
test/                 the tenancy isolation suite, and one per area besides
```

A few decisions worth knowing about:

**Office documents are read and written here, with no library.** A .docx is a ZIP of XML, and Node
already ships the hard part of that — so the whole of `server/office/` is the bookkeeping around
`zlib`: a few fixed-width headers, a small XML reader, and one document model that every format
converts to and from. That is three formats in both directions for no supply chain, no bundle
weight and no upgrade treadmill, against specifications frozen since 2006. The same reader draws
the preview and feeds the model, which is what stops the two from ever disagreeing.

**The local database is claimed by one process, and it has to be.** PGlite has no cross-process
locking: two processes on one folder both write, and the write-ahead log ends up with a checkpoint
neither can read — a database that will not start and that PGlite ships no tool to repair. So the
data folder holds an `owner.pid` with the real operating-system pid, checked before Postgres is
even started. A second opener is turned away with a sentence; a lock left by a process that has
since died is ignored, because otherwise every crash would need a human. Postgres's own
`postmaster.pid` cannot do this job — the pid in it belongs to the WASM sandbox and no operating
system can check it — and a stale one is cleared automatically rather than reported as
`server exited with code 1` above ninety kilobytes of WebAssembly runtime.

**Sessions are signed cookies, not server state.** Every Vercel request may hit a different instance,
so there is nowhere to keep a session map. Changing `SESSION_SECRET` invalidates every session, which
is exactly what you want from a revoke button.

**Passwords use scrypt from Node's standard library.** Memory-hard, no dependency, and the cost factor
is stored in the hash so it can be raised later without invalidating existing accounts.

**Provider keys are encrypted before they touch the database.** They are other people's credentials; a
database dump alone should not hand them over.

**The agent loop is resumable.** Every step is written to the database before the next one starts. If
a serverless invocation is cut short, or the run stops for approval, the client reconnects and picks
up from stored state rather than starting over. This is what keeps a 300-second function cap from
being a 300-second ceiling on the work.

**The worker polls outward.** Your machine is not addressable from the internet, so jobs go into a
Postgres queue and the worker long-polls for them. No inbound ports, no tunnel, no firewall rules.

**A locally-run server skips the queue entirely.** If the app process is already on your machine,
there is nothing to relay: the admin account's tools execute in-process. The queue exists for the
hosted case, where the server is in a datacentre and your computer is not.

**Paths are checked against the workspace, with symlinks resolved.** Tool arguments come from a
language model and are treated as untrusted input. This applies to the file tools; `run_command` is
not confined — see [What the workspace actually confines](#what-the-workspace-actually-confines).

**A message typed mid-turn waits.** It sits above the composer and goes the moment the turn ends, or
the moment you press stop. Most of what gets typed during a long turn is the *next* thing rather than
a correction, and having it land halfway through derails work that was going fine — so interrupting
is still available, on a **Send now** button on the queued line, where it is a decision rather than a
side effect of pressing Enter.

**The loop can take a message mid-run.** Sending one does not wait for it to
finish: the message is saved, and the loop picks it up at its next step — the way you would cut in on
someone already halfway through a task. The transcript is re-ordered before it reaches the model so a
mid-run message never splits a tool call from its result, which every provider rejects.

---

## How your data travels

Settings → Privacy → *How your data travels* says all of this to the person using it, and each reply has
a shield under it that says which of it applied to that reply: the model and provider, what that
provider says it does with the words, and how many of each kind of detail were hidden, never which
(`server/dataRoute.js`; the route is kept with the message).

**Data cloaking** is used for eight different things, and most cannot be done here. What can:

- **Hiding personal details** (`server/deidentify.js`, off by default). Values are swapped for placeholders
  keyed to the account before anything leaves, and put back in the stream and in tool arguments. The
  map lives in memory for one call. What it catches is measured against a labelled corpus with hard cases
  left in, `test/deidentify-corpus.test.mjs`, and the Settings page shows those figures (`MEASURED`); the
  suite fails if they stop being true. It is not a guarantee, and the page says what it misses.
- **Zero retention** on OpenRouter with Strict provider privacy. No other provider has a per-request switch.
- **Stealth models** (`stealth/…`, OpenRouter's `…-alpha`): nothing says what their makers keep, so they are
  marked in the picker and on each reply, and refused under Strict and for data from a Google account.

The provider table, with its sources and the day it was read, is `PROVIDER_POLICIES`.

**Chain-of-thought monitoring.** What a provider returns as reasoning is usually a summary it wrote, and
models leave out what moved them, so each block says whose words it is and it is never presented as an
explanation. Nothing here trains a model, or feeds a check's result back to one.

**The independent check** (`server/actionMonitor.js`, off by default). Before an action that would run
unasked, a smaller model compares it with what the person asked. It runs for anything sensitive, and for
ordinary actions once the turn has read something from outside. Only an exact allow lets it through:
an ask, a failure, a timeout, silence or an allow quoted in reasoning all stop for the person. It goes
through `streamCompletion`, under the same masking and Google rules, on the account's own key, and it can
be talked round the same way the assistant can: one more fence, and it says so.

Not done, and why: reading a provider's raw reasoning or its signed blocks, inventing a summary for a
model that returned none, sealed hardware (this hosting has none), image cloaking (it has been shown
removable and makes a model misread), checking every step (it doubles the cost for narrow evidence).
The research behind this is `docs/research/2026-11-04-data-cloaking-cot-monitorability.md`.

## Security

**Keeping visitors on the real site**: HSTS for two years with preload, a strict CSP, and a live
check of DNSSEC, CAA, the preload list and the sender's SPF/DMARC in Settings → System → *Address
safety* (`npm run domain:check`). What only the owner can do — DNSSEC needs a domain of your own:
[docs/domain-security.md](docs/domain-security.md).

Anyone who can log in as you can run commands on your computer whenever your worker is running. Treat
your password like an SSH key.

- Keep provider keys per-account. A shared fallback key means one person's usage lands on your bill.
- Switch the policy to **Ask first** for any workflow you do not yet trust.
- Point `WORKSPACE` at a specific project folder, not your home directory or a drive root.
- Stop the worker when you are not using it. That is the real off switch.

**A file somebody uploaded is never served back as something that can run.** Only images and PDFs
are echoed with their own content type; everything else — an uploaded `.html`, an `.svg`, a `.js` —
is served as `application/octet-stream` and forced to download, under a `default-src 'none'` policy
of its own. Without that, a file uploaded to this app and opened from it is a script running on this
origin with this session's cookie, which is stored cross-site scripting with the application's own
hands on it. The viewer shows such a file as source, never as a page.

**An artifact runs in an opaque origin, and that is the whole model.** The one route that serves
something executable sends `sandbox allow-scripts` without `allow-same-origin`, so the page has no
access to this app's cookies, storage or API, and `connect-src 'none'` leaves it no network either.
Only files the assistant generated are runnable; an uploaded page is somebody else's HTML and is
served as a download. See **Artifacts**.

**Office documents are parsed without resolving anything.** The XML reader skips `<!DOCTYPE>` whole
and never expands a declared entity, so neither the billion-laughs expansion nor an external-entity
file read is possible — they are not defended against, they are unimplemented. Decompression is
capped per part, so an archive that claims to inflate to gigabytes is refused rather than discovered
as an out-of-memory crash. Every preview is built from escaped text and tags this application chose.

### What is enforced, and where

Each of these is covered by a test, so it is a property of the build rather than an intention.

| | |
|---|---|
| **Sessions end when a password changes** | Cookies are stateless and signed, so there is no list to clear — the account's `session_epoch` is signed into the cookie and checked on every request. Changing your password bumps it, and every other device is out. The browser that made the change is re-issued a cookie, because being logged out for doing the right thing is a strange reward. |
| **Sign-in is throttled** | Ten attempts per address and per account per fifteen minutes, counted in the database so it holds across serverless instances. A correct sign-in clears the tally. |
| **Password hashing is bounded** | scrypt is memory-hard by design — ~32MB a call — so a flood of sign-ins was a way to exhaust a 1GB function with a hundred requests. Four at a time, and the rest queue. |
| **A TOTP code works once** | The 30-second step is recorded when spent, so a code read over your shoulder is not good for another ninety seconds. |
| **`web_fetch` cannot reach inside** | Every hop is resolved and checked against the private ranges — loopback, 10/8, 192.168/16, 172.16/12, and `169.254.169.254`, which is where cloud credentials live. Redirects are followed by hand so a public hostname cannot 302 its way inward. `ALLOW_PRIVATE_FETCH=true` opts out deliberately. |
| **Connector tokens stay on one host** | The `github` tool takes an API *path*, not a URL. It used to accept anything starting with `http`, which meant a page the model read could talk it into posting your token to somebody else's server. |
| **One agent loop per conversation** | Claimed with a conditional `UPDATE`, so two tabs cannot interleave their turns into the same transcript. The claim is a lease and expires, so a run killed mid-flight does not wedge the chat. |
| **Screen frames are not kept** | The stored frame is a photograph of your actual desktop. It is cleared when you sign out and when the sandbox closes, and in-memory frames are swept after a minute with nobody watching. |
| **No third-party requests** | No CDN, no web fonts, no analytics. A Content-Security-Policy with `script-src 'self'` is sent on every response, so an injected script has nowhere to load from. |
| **An upload cannot become a script** | Only images and PDFs are served with their own content type. An uploaded `.html` or `.svg` comes back as `application/octet-stream`, as a download, under its own `default-src 'none'` policy — otherwise a file opened from this app is a script on this origin holding this session's cookie. |
| **An artifact cannot reach your session** | Served under `sandbox` with no `allow-same-origin`, so it runs in an opaque origin: no cookies, no storage, no API, and `connect-src 'none'` for good measure. Only generated files run; uploads never do. |
| **A document cannot read the server** | The XML reader skips `<!DOCTYPE>` and never expands an entity, so external-entity reads and expansion bombs are unimplemented rather than defended against. Every part of an archive has a decompression ceiling. |

### Approval: what stops and what does not

Asking permission for everything and asking for nothing fail the same way — neither leaves you any
attention for the cases that matter. So the question is not "does this change something" but **could
this ruin my afternoon**.

| | |
|---|---|
| **Auto-run** *(default)* | Everything runs without asking, destructive actions included, except the four cases below. |
| **Guarded** | Ordinary work runs. Risky work stops and asks, with a reason. |
| **Ask first** | Every change waits for you. |
| **Plan** | Same tools as read-only, different brief: investigate, then hand back a plan instead of doing the work. |
| **Read-only** | The tools that change anything are never offered to the model at all. |

Auto-run is the default for an account that never chose a mode; an account that chose
another keeps it. Auto-run still asks in four cases, the same checks Guarded uses (`keepsHolds` in
`server/agent.js`): any change to the person's Google account (reads run unasked); a write to memory,
notes, instructions, a skill, a schedule, a workflow or a bot after reading outside content (a bot in a
group, after another bot's words, included); opening an address on a host the person did not name after
reading both private data and outside content; and a personal detail put into an address or about to leave
the app. A change to a rule asks under every mode. Everything else asked about under Guarded, described in the
next paragraphs, runs unasked under Auto-run.

Under **Guarded**, this runs without asking: reading anything, editing inside the workspace, driving
the browser sandbox, clicking and typing on the desktop, and everyday shell commands like
`npm test`, `git status`, `where claude`.

This stops and asks: deleting or force-pushing, piping the internet into a shell, `shutdown`,
writing to an absolute path or one containing `..`, anything under `C:\Windows` or `Program Files`,
`alt+f4` and friends, launching a shell from the desktop tools, closing a window that may hold
unsaved work — and any tool that has not been classified at all, which is treated as risky rather
than waved through.

> **This is a pattern list, not a sandbox.** Something destructive that it does not recognise will
> run without asking. The classification errs upward and is covered by tests, but if you want a hard
> stop on every change, use **Ask first**.

The rules live in one place — `assessRisk()` in `server/tools/definitions.js` — and are asserted by
the test suite, so a change to them is a change you can see in a diff.

### What the workspace actually confines

Be precise about this, because it is easy to assume more protection than exists:

| Tool | Confined to `WORKSPACE`? |
|---|---|
| `read_file`, `write_file`, `edit_file`, `list_dir`, `glob`, `grep`, `open_url` | **Yes** — paths outside it are refused, symlinks resolved |
| `run_command` | **No.** Only its working directory is set. The command itself can read, write or run anything your OS account can, anywhere on the machine |

So the workspace is a guard rail for the file tools, not a sandbox for the assistant. Anyone who can
run `run_command` on your computer effectively has your user account. That is inherent to giving an
assistant a shell — but it means the **approval policy and stopping the worker are the real controls**,
not the workspace path.

**On a local run, both `FILE_ACCESS=full` and `DESKTOP_ACCESS=true` are written to `.env` for you on
first start**, and the app says so on the console when it does. That is deliberate: a local run means
you started the server on your own computer, only the administrator account — yours — reaches those
tools at all, and the point of the app is to drive that machine. The narrow default mostly taught
people to fight the error messages. What keeps it safe is the approval policy, not the reach.

Set either to `false` in `.env` to narrow it again:

- `FILE_ACCESS=` — the file tools go back to refusing anything outside `WORKSPACE`.
- `DESKTOP_ACCESS=false` — the `desktop_*` tools disappear from the model's view entirely.

On a hosted deployment neither is set by default; each person's worker decides for their own machine.

More things worth doing:

- Close registration with `ALLOW_SIGNUP=false` once your own accounts exist. Every account costs
  database rows and, if it pairs a worker, compute on its owner's machine.
- Run `npm test` after touching anything in `server/store/`, `server/auth.js`, or the tool schemas.

### What is not implemented

Being explicit, so you do not assume protection that is not there:

- **No rate limiting** on login, registration, or password-reset requests. Add a limiter before
  putting a public URL in front of this.
- **No audit log** of admin actions.
- **No OAuth sign-in** (Google, GitHub) — email and password, with optional 2FA.
- **2FA cannot be forced** on everyone; each person chooses it for their own account.
- **Desktop control is uneven across platforms.** Windows and macOS give numbered controls; X11 gives
  coordinates and keystrokes only, and Wayland needs `ydotool` and a permission you grant yourself.
  See the table under "Desktop control".
- **The desktop mirror is a series of images, not a video stream.** Around 7.5 fps on a changing
  screen. Fine for watching work happen; it is not screen-sharing quality.
- **UI Automation does not reach everything.** Apps that draw their own interface without exposing
  accessibility information — some games, some Electron and Java apps — show few or no numbered
  controls. Coordinates and keyboard shortcuts are the fallback there.
- **Google needs a one-time OAuth client** from the deployment owner ([docs/google.md](docs/google.md)).
  Unverified, it shows Google's warning screen and is capped at 100 users.
- **No browser extension.** The sandbox is a separate browser the assistant drives; it cannot act
  inside the Chrome window you are personally using, and there is no extension that would let it.
- **Sub-agents cannot write.** They are read-only on purpose — see above.
- **Scheduled runs are unattended, so `ask` and `guarded` policies will stall them** if the work
  needs approval. Nobody is there to answer. Schedule work that reads and reports, or set the policy
  to auto-run and understand what that means.

---

## Billing

Billing (1.30.0) is an **administrators' preview**. It is built to take real money by bank transfer
through [SePay](https://sepay.vn), but billing itself (plans, the balance, charges) is not switched on
for members: to anyone who is not an administrator every billing route answers `404`, and nobody is
charged. The preview exists so the owner can pay for a plan, top up, and read the ledger on their own
account before deciding to go live. Going live is a later release; it is not a setting that is safe to
flip today (see "Not built yet" below).

Three limits came with it, and they **do apply to every account from this release**:

- **0.5 GB of files** for an account with no plan (`FREE_STORAGE_BYTES`, `server/storageQuota.js`
  `assertRoom`); administrators are exempt. Nothing already stored is deleted: past the limit a new
  file, or a new copy of one, is refused until some are deleted.
- **The Vercel stand-in's monthly cap**: the cloud computer used when E2B is unavailable is not
  started past 4.5 CPU-hours a month for the whole deployment (`VERCEL_SANDBOX_MONTHLY_CPU_HOURS`,
  `server/sandbox.js`). Each start counts 20 minutes of 2 vCPUs, so that is about 6 sessions a month
  for everyone together.
- **A monthly free share**: each person's share of metered searches and cloud computer time is worked
  out once a month instead of every day (see "Plans and pay as you go"). In this first month everyone's
  share is prorated from the day they first use it, because nobody has a count from last month yet.
  Past the share, for an account billing does not count, a search uses the free engines only, and cloud computer work moves to the stand-in.

### Modes

`BILLING_MODE` is read by the server on every request; the browser is only told the answer.

| Mode | Who sees billing | Who is counted and charged | Does a call get refused? |
|---|---|---|---|
| `off` | nobody; every billing route and the webhook answer `404` | nobody | no |
| `preview` (the default) | administrators; everyone else gets `404`, not `403`, so the routes do not announce themselves | administrators who hold a plan (active or in grace) or a balance above zero | never. When nothing could be held the call goes ahead as it always did, and a `would refuse` counter goes up |
| `live` | everyone signed in | decided by the next release | yes, but only where this release wired it (`hold.refused`) |

Unset or unrecognised means `preview`, so a typo can never turn billing on for customers; a test pins
it. An administrator with no plan and no balance is metered by nothing: their behaviour is the same
as before billing existed.

### Plans and pay as you go

Prices are set in US dollars and charged in đồng at the day's rate, rounded up to the next 1,000đ. The
rate is read from Frankfurter, then Vietcombank's transfer rate, then open.er-api, once a day by the
cron that also refreshes the model library (it fires around 06:00 Vietnam time), and kept (setting `billing_fx`) until
the next one; with every source down the kept rate is used until it is 48 hours old, and after that a
purchase is refused with a message rather than priced on a stale rate. Only open.er-api's rate shows
its attribution link, because only its terms ask for one. An order locks its rate and price for the
30 minutes its QR is good. The plans sheet shows one rate line, "Tỷ giá cập nhật lúc HH:MM, DD/MM/YYYY" in Vietnam
time, and no other rate line; the "Rates By Exchange Rate API" link shows only on a day that source is the one
in use.

**Checkout is "Thiết lập gói của bạn" (Configure your plan).** Month and year are radio cards, and the billing
information is on the same page, with two optional fields: the business name and another name for the invoice.
A consent box must be ticked before Đăng ký, and it clears whenever the amount changes (another plan or period),
so what was agreed is always the amount shown. The renewal box and the consent promise a renewal only when
auto-renew is on; otherwise they say the date the plan ends. A "Trong đó thuế GTGT r%" line (included in the
price) shows only when `BILLING_TAX_RATE` is set.

**A pending order is not lost by closing its QR.** Upgrade plan, the plans sheet, Settings → Billing and Add
credits reopen the same QR with the clock still running, until the order is paid, cancelled or expires.
Settings → Billing shows "Đơn đang chờ thanh toán" with "Xem mã QR", which goes when the order does; closing
the QR leaves a quiet note. "Huỷ đơn này" sits bottom right, outlined in red, and asks first inside the app.
Money that arrives after an order ended is still added to the balance. A renewal order is reopened through
"Renew now", not through the card.

| Plan | Monthly | Yearly | Included each month |
|---|---|---|---|
| Free | 0 | - | the free share (below), 0.5 GB of files |
| Plus | 5 USD | 50 USD | 150 searches, 4 h, 3 GB, or the free share if larger |
| Pro | 8 USD | 80 USD | 250 searches, 6 h, 5 GB, or the free share if larger |
| Max | 15 USD | 150 USD | 450 searches, 12 h, 10 GB, or the free share if larger |

A year costs ten months (17% less than twelve); the saving is worked out from the prices, not typed in.

(The hours are of cloud computer; the gigabytes are of files.) Each plan is one person. The allowances are **a month's, usable on any day**: there is no daily limit,
counter or display anywhere in billing. Every account has the free share (below), and a plan never has less than
it: a paid plan's month for searches and cloud computer time is the **larger of the free share and the plan's own
amount** (max(S, P), S being the account's free share this month and P the plan's own figures above). Free is S alone,
so topping up does not take it away.

**The order a call is paid from:** the plan's included month, then the free share, then the balance, and refused
only in `live` when none of them can hold it. A plan's own amount is used before the share, so what the share adds
for a plan is S minus P (nothing when P is the larger). The share is used only while the free keys of that service have
room: when they run dry, a paying account's call is charged to its balance and may go to the paid key, and is not refused
just because the free keys ran out, as long as the balance can cover it. A search the share pays for is held to the metered
engines ahead of the first free one in the chain (Exa and Firecrawl's search by default), because Google and DuckDuckGo count
nothing; when one of them stands aside and a free engine answers, the search is held again on the balance. So a billable
account's search is not sent to a free engine in place of a metered one when a paid search key is set. The paid key is always
the last one used. With `FREE_TIER_ONLY` off (the ceilings
lifted) there is no share step, and billing works as before this release.

Past an allowance, or with no plan, a charge comes from the balance, at these prices at the anchor
rate of 25,656 đ/USD, which move with the rate like the plans do:

| Unit | At the anchor rate |
|---|---|
| A search | 400đ |
| Cloud computer | 5,000đ an hour, charged by the started minute (84đ) |
| Storage | 1,000đ per GB-month, charged daily |

A search that reads several pages through Firecrawl is one unit per three pages. DuckDuckGo, Google,
Stack Exchange, Firecrawl's free indexes and the ten-minute search cache are free engines and cost no
units. Top-ups start at 50,000đ (100,000đ with a plan), the balance may not pass 200,000đ (1,000,000đ
with a plan) through the form, and unused balance expires 12 months after the last top-up, with an
email 30 days before. Transfers past the bound are still credited: money that arrived is never
turned back by a limit on a form.

A plan lasts a month or a year in Vietnamese time. An upgrade starts a new period at once with the
unused share of the old one as credit; a downgrade, a move from a year to a month, or a cancel takes
effect at the period's end. After a missed renewal there are 3 days of grace, reminded 3 days before
the end, and unpaid days of grace are not charged.

**The free shares are worked out each month from real capacity**, not set: on the first call of a UTC
month, the free keys' capacity in searches divided by the people who used metered searches this UTC
month or last (at least 10), between 30 and 900 a month; the cloud computer likewise (at least 3
people). 80% of the capacity is shared out and 20% held back for people who start later in the month:
someone first counted after the 1st, with no count last month, gets the share for the days that are
left. A share is held for the month, raised if a key is added and never lowered mid-month. Settings → Usage shows each person their figures
and how they were worked out. What the paid plans in force are owed (150, 250 or 450 searches and 4, 6 or 12 hours each) is
taken out of the free capacity before the even split, so the free keys are never promised twice; it is 0 when
`BILLING_MODE` is `off`. The 34% cap on one account's cloud computer stays on the whole capacity. An account with no plan may keep 0.5 GB of files, administrators
excepted, while files live in the database.

### What it needs

None of these is required: with none set, preview still runs and checkout says what is missing. Every
secret is read only from the environment and never appears in a response, a log line or an error
message. The same rows are in the deploy table under "Deploy"; this is the list by what each is for.

| Variable | For |
|---|---|
| `BILLING_MODE` | `off`, `preview` or `live`; see Modes. |
| `SEPAY_WEBHOOK_SECRET` | The webhook's HMAC secret. While it is unset `POST /api/billing/sepay` answers `404`. |
| `SEPAY_API_TOKEN` | A SePay API key for the backup poll of transfers the webhook missed. Without it nothing is polled. |
| `SEPAY_BANK_ACCOUNT` | The receiving account number SePay watches. A transfer into any other account is ignored. Without it checkout cannot show a QR. |
| `SEPAY_BANK_CODE` | The bank's short code as SePay's QR image expects it. |
| `SEPAY_ACCOUNT_NAME` | The account holder's name shown beside the QR. |
| `SEPAY_EINVOICE_CLIENT_ID`, `SEPAY_EINVOICE_CLIENT_SECRET` | The e-invoice API's credentials. E-invoices are built and stay **off** until these and `SEPAY_EINVOICE_TEMPLATE` are all set; they also need a tax code and a digital signature registered with SePay. `SEPAY_EINVOICE_SANDBOX=1` points them at SePay's sandbox. |
| `BILLING_SELLER_NAME` | The seller's name on receipts (default `Ephapse`). |
| `BILLING_TAX_RATE` | A VAT percentage. Unset means receipts carry no tax line. A receipt is not a VAT invoice either way. |
| `E2B_CONCURRENT_LIMIT` | How many cloud-computer machines E2B lets this deployment run at once (default 20); the administrators' Billing card shows how many are running against it. |
| `DATABASE_INCLUDED_GB` | The database size the hosting plan includes (default 8); the card shows the database against it, amber at 75% and red at 90%. |
| `VERCEL_SANDBOX_MONTHLY_CPU_HOURS` | The Vercel stand-in machine is counted by the app and not started past this many CPU-hours a month (default 4.5 of Hobby's 5), so it cannot turn into a bill. |

### The owner's steps, outside the code

1. In Vercel set `SEPAY_WEBHOOK_SECRET`, `SEPAY_BANK_ACCOUNT`, `SEPAY_BANK_CODE` (for example `MBBank`),
   `SEPAY_ACCOUNT_NAME`, and optionally `SEPAY_API_TOKEN`. `BILLING_MODE` may stay unset, which is
   preview.
2. In SePay set the payment-code prefix to `SZ`, and add a webhook to
   `https://<your deployment>/api/billing/sepay` signed with HMAC and the same secret, sending its
   body as JSON (`application/json`), with "resend automatically when the server returns an error" on.
   The endpoint reads JSON only: a form-encoded body is answered `400` and credits nothing. The webhook
   answers `{"success": true}` only after the database work is done, so a failure is retried instead of
   lost.
3. Give the `billing` permission to any administrator who should see the money.
4. Test with a simulated transfer (Settings → People → *Billing*, the administrators' card in the
   Administration group; offered to the owner only, and only in preview), then one small real transfer:
   a 50,000đ top-up on your own account.

A payment code is `SZ` followed by ten digits, the first never 0 (SePay's code structure counts the
digits as a whole number), shown with the QR; a transfer is matched on SePay's
`code` field, else on the transfer's content, and a transfer that matches nothing waits in the
administrators' Billing card to be assigned or dismissed by hand. Rate limits: 10 orders an hour and 10
promo-code tries an hour per account.

### Not verified live

Everything above is tested against recorded answers, PGlite and the test suites. These have not been
seen to work against the real thing:

- the SePay webhook against the real service: the signature headers, and that the raw body reaches the
  check unchanged on Vercel (it is verified before the JSON parser, on the raw bytes);
- the shape of SePay's transaction list (userapi v2) used by the backup poll;
- a real QR image from `qr.sepay.vn` and a real bank transfer end to end;
- SePay's e-invoice API, which is built and switched off;
- E2B's list of running machines, used for the capacity line on the administrators' card;
- a real Exa key check (the pooled keys' plan and use);
- the share step against real keys: the free share, its fall-back to the balance when the free keys are dry, and the paid keys;
- concurrency on real Postgres: the tests run on PGlite, which executes one statement at a time, so
  two charges at the same instant have been argued from the SQL, not observed;
- the copy fallback in a browser that refuses the clipboard;
- the new Vietnamese text, which needs a native reader.

### Not built yet

Billing refusing anybody (preview never does; the three limits above are not billing's); a Free plan
for everyone and its limits; seats and a Team plan;
the terms (credit expiry, no withdrawals) and the privacy policy's billing and SePay paragraphs; cards
through SePay's gateway, which needs a registered business; moving files out of Postgres into object
storage, which must come before going live; and switching `BILLING_MODE` to `live`.

---

## Cost

You pay your providers directly; Ephapse adds nothing. Verified per-million-token pricing is shown
for Claude models and for anything loaded from the OpenRouter catalogue. Where a price is not
verified the app shows token counts rather than inventing a number — check your provider's pricing
page.

Agentic runs use more tokens than plain chat, because tool results re-enter the context each step.
`Settings → Capabilities` has the maximum tool steps per turn; reasoning effort is on the composer.

---

## Local development notes

```bash
npm start                     # app + worker (if configured), one terminal
npm run share                 # the same, plus a Cloudflare tunnel
npm run connect -- <url>      # this machine, driven by a deployment elsewhere
npm start -- --no-worker      # app only
npm run dev                   # server alone, with --watch
npm run worker                # the machine worker alone
npm run db:init               # create the schema against DATABASE_URL and verify access
npm run accounts              # which accounts exist in this database
npm run reset-password -- you@example.com    # set a password directly, no email needed
npm run make-admin -- you@example.com        # promote an account to administrator
npm run pair                  # the same thing, under its older name
npm run lint                  # eslint
npm run check                 # lint + every fast suite — the one to run before pushing
npm test                      # every fast suite
npm run gate                  # lint, hook tests, eval, type-check, npm test — what "done" means here
npm run test:deploy           # just the Vercel paths
npm run test:ui               # the real app in a real browser: layout, theme, filtering
npm run test:ui-chat          # just the conversation screen's part of that, about a minute
npm run onboarding:record     # re-record the guide's step clips (vi + en; FFMPEG = a full ffmpeg)
npm run test:record-keys      # the key clips' recorder, its fast tier (in npm test): seconds
npm run test:record-keys:full # and its slow tier: the recordings, the deletion matrix, the by-hand run (minutes;
                              # Chrome, FFMPEG, Windows OCR). npm test does not run it: run it before you report, and
                              # whenever record-keys.mjs, clip-pacing.mjs or ocr-frames.ps1 change
```

The guide has seven steps and shows a short clip on those that are watched rather than done (3 to 7; the key and the model are done):
`public/onboarding/{vi,en}/<scene>.mp4` with its still frame (`.jpg`), each scene named for what it shows: `search` (a question
typed and sent, a web search, the answer citing it, a Word report), `computer` (Python draws a chart, the browser adds an item
to a demo shop's cart), `autonomy` (the mode menu's five levels), `automations` (a scheduled task, then the Bot page) and
`first-task` (a suggestion from the guide's last step, sent). The docs' feature pages play the same files. A press on a clip opens it full size in the lightbox. The key step plays the
real provider pages instead, recorded 2026-11-16 with everything personal blurred:
`public/onboarding/keys/{openrouter,google,orcarouter}.webm`, one file for both languages, listed after an `.mp4` of the same
name until they are recorded again. The step clips are recorded from the app itself — a throwaway database, one demo account,
headless Chrome — so re-record them after a change to anything they show
(`npm run onboarding:record -- --scene=automations --lang=vi` for one). The settings in them are operated for real; the
conversations are sample turns drawn by the app's own renderer, with no model called and no time on them. Chrome draws them at
2×, each clip is the 736×460 box of a 1024×640 window that its scene is about (wider when that is bigger), its key moments play
at 1× and its dull parts at 4× with a small "4×" mark in the bottom left (`scripts/clip-pacing.mjs`, shared with the key
clips). Encoding needs a full ffmpeg: the one `FFMPEG` names, else an `ffmpeg` on the PATH (Playwright's own makes VP8 only),
with libx264 and drawtext; the mark's bold font is found in the usual places, or `FFMPEG_FONT` names it. Out come H.264 MP4s
(yuv420p, +faststart, CRF 20) and `public/onboarding/clips.json`: each clip's recorded and paced length, its seconds at 4× and
the day it was recorded (the date is kept there, never on screen). `test/features` reads each clip back and holds it to
H.264, twice the width it is shown at, a bitrate that is not starved, and pacing that really speeds the dull parts up;
`test/clip-pacing` checks the pacing and the capture, and its encode check runs when `FFMPEG` is set (it says it was skipped
if not).

`npm test` runs every fast suite, one file per area. Six of them are worth knowing apart, and each
has a script of its own:

| | |
|---|---|
| `test:isolation` | Real SQL against an in-process Postgres, then deliberate attempts to cross the boundary between two accounts. Also the crypto, the risk classifier, redaction, and the SSRF guards. |
| `test:shared-skills` | Skills shared to Discover, over the real routes: nothing unshared readable by another account, Discover's order and public names, an author's edit reaching whoever added it, un-sharing and deleting taking it from them with a note, the safety scan refusing, moderation and its record. |
| `test:agent` | The loop itself, driven with a stubbed provider — sub-agents, transcript re-ordering, approval gating, and the compaction that keeps a long conversation inside the window. It exists because `run_parallel` shipped calling an async generator with `await`, which silently did nothing at all, and no test would have noticed. |
| `test:http` | The app as something on a port: which routes need a session, which need an admin, that a password change really ends the other sessions, that guessing gets throttled, that a conversation runs in one place. |
| `test:devices` | Pairing, several computers on one account, moving a working folder from the app, and the new-model announcement. Two pairing endpoints are unauthenticated by necessity, so what an unclaimed pairing *cannot* do is pinned down hard. |
| `test:attachments` | Photos and files: what is accepted, where the bytes live, who may fetch them, and what each provider adapter finally builds out of them. |
| `test:deploy` | The app with `VERCEL=1`, plus the static checks that decide whether a build boots at all. Local and hosted are genuinely different programs here — the store, the screen transport, the scheduler and the local-tool path all fork on it — and production is the worst place to discover which half is wrong. |

None of them needs the network, a key or a browser; run them constantly. `npm run test:ui` adds
the checks that do need a real browser.

`npm run test:ui` drives the real app in a real browser. It uses Chrome or Edge if you have one and
falls back to Playwright's own Chromium, so `npx playwright install chromium` makes it work anywhere.
It exists because layout bugs are invisible to unit tests: it measures how many elements can actually
scroll, asserts the dialog is not wider than itself, and checks that the page loads nothing from
anybody else's server.

Locked out because email is not configured? `npm run accounts` shows who exists and
`npm run reset-password` sets one directly. `make-admin` exists for a real chicken-and-egg: admin
powers are granted under Settings → People, which only an admin can open, so if the first account is
lost or was created by accident nothing in the interface can fix it. Physical access to the database
is already total access, so none of these grant anything new — they just save writing the SQL by hand.

`WORKER_MODE=remote` forces local tools through the job queue even when running locally, which is how
you exercise the relay end to end.

`OPENAI_BASE_URL` points the OpenAI provider anywhere OpenAI-compatible — Ollama, LM Studio, vLLM —
so you can run a local model with the same agent loop.

The machine worker reads a few of its own. `npm run connect` writes the first three for you.

| Variable | What it changes |
|---|---|
| `SERVER_URL` | The app it connects to. Default `http://localhost:5173`. |
| `WORKER_TOKEN` / `WORKER_ID` | Its credential and its name for itself, from pairing. |
| `DEVICE_NAME` | What the app calls this computer. Default its hostname. |
| `ALLOW_INSECURE_SERVER` | `true` lets it reach a public address over plain `http`. Without it, `http` works only to this machine and (with a warning) to a private network: anywhere else the token would cross the internet in the clear. |
| `WORKER_CONCURRENCY` | Jobs run at once, `1`–`12`. Default `4`. |
| `WORKER_ALLOW_MULTIPLE` | `true` allows a second worker on the same machine, which otherwise stops: two would fight over one browser and one job queue. |
| `FILES_DIR` | Where files from a conversation land on this machine. |
| `BROWSER_CDP_URL` / `BROWSER_CDP_PORT` | The Chrome DevTools endpoint used to reach your own browser. Default port `9222`. |
| `SCREEN_HD_SCALE` / `SCREEN_HD_QUALITY` / `STEP_SHOT_QUALITY` | Scale and JPEG quality of the live screen in HD (`2`, `72`) and of each step's screenshot (`45`). |

---

## Licence

MIT. Use it however you like.

import { renderMarkdown, escapeHtml } from './markdown.js';
import { t, currentLanguage } from './i18n.js';
import { humanSize, repeatsAs, cronParts, counted, oneDecimal, tookText, clockText, answeredLines } from './format.js';
import { isPastedName, pastedExcerpt, readPasted } from './pasted.js';
import { chartFigure } from './chart.js';
import { richWidget } from './cards.js';
import { api } from './api.js';
import { mediaTools, svgToPng, fileNameFrom, imageUrlToPng } from './media.js';
import { webRowHtml, titleFromContent } from './webrows.js';
import { parseResults, searchFailure } from './rail.js';
import { rememberSearch, rememberPage, auditCitations } from './cite.js';
import { splitChecks } from './check-notes.js';
import { normalisePlan, planItemHtml, planChange } from './plan.js';
import { canonicalInput, TITLED } from './tool-aliases.js';
import { registerPictures, pictureThumb, pictureUrl, openGallery } from './gallery.js';
import { doneMark, ICONS } from './icons.js';
import { withoutStrayTags } from './model-text.js';
import { DRAWING_FIT, drawingHeightCap, isReadableScale, readableWidth } from './drawing-fit.js';

/**
 * The Markdown behind each assistant turn, keyed by the turn's own node.
 *
 * The copy button is served by one delegated listener on the whole transcript,
 * so it has a DOM node and needs the source that produced it. A WeakMap rather
 * than a `data-` attribute: an answer runs to tens of thousands of characters,
 * and a second copy of every one of them in the DOM is memory spent for
 * nothing. It also lets go by itself when a transcript is rebuilt.
 */
const RAW = new WeakMap();

/** The Markdown an assistant turn was rendered from. */
export const markdownOf = (node) => RAW.get(node) ?? '';

/**
 * One repaint per frame, and a real fallback when there are no frames.
 *
 * A backgrounded tab does not run `requestAnimationFrame` at all, so a reply
 * streaming into a tab the user has switched away from would never paint and
 * would arrive all at once on return. `setTimeout` still fires there (throttled,
 * which is fine — nobody is looking), so the streamed text keeps accumulating
 * into the DOM either way.
 */
const raf = (fn) =>
  (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 16))(fn);

const el = (tag, className, html) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html != null) node.innerHTML = html;
  return node;
};

const ms = tookText;

/**
 * A tool's answer as a person reads it.
 *
 * Outside content reaches the model wrapped in `<untrusted source=…>` (see
 * server/tools/untrusted.js). That boundary is for the model; on screen the tags
 * were noise around the page text — the source is already the card's headline.
 *
 * So are the lines the app adds for the model after an answer — what the cloud
 * computer keeps, whether the Python session is the same one, who read a
 * picture and how to look again, the figure or file it put in front of the
 * person, who has its card already (owner, 2026-10-26). Each is matched whole,
 * on a line of its own, as the server writes it (`machineNote`, `pythonReport`,
 * `figuresNote`, `handedNote`, `readNote`, `shotNote`), so a page that merely
 * says something similar is left alone.
 */
const MODEL_NOTES = [
  /\n*^\((?:This account's own cloud computer: it keeps its files and installs between conversations|A stand-in cloud computer for this account: its usual one is unavailable right now|A temporary cloud computer for this account: what was saved or installed on its usual one is not here)[^\n]*(?: — about (?:ten|fifteen) idle minutes\.|running programs included\.)\)$/m,
  /^\[Python: (?:the same live session|a new session) — [^\n]*\]\n?/m,
  /\n*^Showed the user (?:the figure|\d+ figures) in the conversation: [^\n]*\(id [^\n)]*\)\.$/m,
  /\n*^Handed [^\n]* to the user — it is in the conversation to open and download\. Its id is [^\n]*; publish_file with that id makes a link to share\.[^\n]*$/m,
  // Who read a picture: older notes named the model ("[Read by …]", kept in stored transcripts); the new one does not.
  /\n*^\[(?:[Rr]ead by|Read from the picture)[^\n]* — look_at with that file_id and a question looks again\.\]$/m,
  /\n*^\[Screenshot of this step: file [^\n]* — look_at with that file_id reads what is on screen\.\]$/m,
  // What a question's result tells the model to do next (`answerText`).
  /\n*^Carry on with what they chose\. Do not ask this again\.$/m,
  /\n*^Carry on with your own best judgement, and do not ask this again — they have already declined once\.$/m,
  // The check after a file is written (`asked` in server/fileLook.js).
  /\n*^\[[^\n]*Do not mention this check unless it changed something\.\]$/m,
];

export function forDisplay(text) {
  let shown = String(text ?? '')
    .replace(/<untrusted source="[^"]*">\n?/g, '')
    .replace(/\n?<\/untrusted>/g, '');
  for (const note of MODEL_NOTES) shown = shown.replace(note, '');
  return shown.trim();
}

/**
 * What a command printed, without the command again.
 *
 * Both computers start their answer with `$ the command` — for the model, which
 * reads the answer apart from the call. On screen the command is already in the
 * row and in the box above the output, so it read three times over (owner,
 * 2026-10-26, screenshot 4). Only that exact echo is taken off: the command as
 * given, or as the cloud computer cuts a long one (300 characters and "…"),
 * first in the answer or under the line saying which files were written first.
 */
export function workOutput(call, content) {
  const shown = forDisplay(content);
  const input = canonicalInput(call?.name, call?.input) || call?.input || {};
  const given = typeof input.command === 'string' ? input.command : '';
  const command = given.trim();
  if (!command) return shown;
  const wrote = /^Wrote [^\n]*\.\n/.exec(shown)?.[0] || '';
  const rest = shown.slice(wrote.length);
  for (const echo of new Set([`$ ${given}`, `$ ${command}`, `$ ${command.slice(0, 300)}…`])) {
    if (rest === echo) return wrote.trimEnd();
    if (rest.startsWith(`${echo}\n`)) return wrote + rest.slice(echo.length + 1).replace(/^\n+/, '');
  }
  return shown;
}

/**
 * The conversations a `search_chats` answer names, read off its words — for a
 * result saved before the answer carried them (owner, 2026-10-25). Titles and
 * days only: with no id to open, those rows do not open.
 *
 * @returns {{ id: string, title: string, updated: string }[]}
 */
export function chatsFromWords(content) {
  return [...forDisplay(content).matchAll(/^- "(.+)" \((\d{4}-\d{2}-\d{2})\)/gm)].map((m) => ({ id: '', title: m[1], updated: m[2] }));
}

/**
 * The mark at the head of a card: waiting, or done.
 *
 * A fixed-width slot in both states, so the title does not jump sideways when
 * the tick lands. Pending is a hollow ring rather than a spinning one — see the
 * note in `appendThinking`: the turn already has one moving indicator, the
 * status line under the transcript, and four more of them spinning in four
 * different places is noise rather than information.
 */
const MARK_PENDING = '<span class="mark mark--pending" aria-hidden="true"></span>';

/** The tools drawn as the web card rather than as cards of their own. */
const WEB_TOOLS = new Set(['web_search', 'web_fetch', 'extract', 'http_request', 'read_feed']);

/** The nearest ancestor that actually scrolls sideways, if there is one. */
function sidewaysScroller(node) {
  for (let el = node.parentElement; el; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth + 2) continue;
    if (/auto|scroll|hidden/.test(getComputedStyle(el).overflowX)) return el;
  }
  return null;
}

/**
 * Centre the thing you just chose in the strip that holds it.
 *
 * Several strips here scroll sideways because they hold more than fits — nine
 * settings tabs, a dozen vendor chips. Picking one off the edge, or arriving at
 * a tab because a button sent you there, left the selection outside the visible
 * strip: you could see that the panel had changed and not see which tab was lit.
 *
 * Merely *reaching* it is not enough. Scrolling the minimum leaves your choice
 * pinned against the edge it came from, with the neighbours you might pick next
 * still hidden behind it — so the chip you tapped lands in the middle, where
 * both directions are visible. The ends are the exception: clamping to the
 * scrollable range keeps the first and last chips against their own edge rather
 * than pulling empty space into view to satisfy the arithmetic.
 *
 * Only the strip is scrolled, never the page — this is called from inside sheets
 * that must not jump under the pointer.
 */
export function revealInStrip(node) {
  if (!node) return;
  const strip = sidewaysScroller(node);
  if (!strip) return; // Nothing scrolls; it is already as visible as it gets.

  const box = node.getBoundingClientRect();
  const view = strip.getBoundingClientRect();
  const centred = strip.scrollLeft + (box.left - view.left) - (view.width - box.width) / 2;
  const left = Math.max(0, Math.min(strip.scrollWidth - strip.clientWidth, centred));
  if (Math.abs(left - strip.scrollLeft) < 1) return;

  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  try {
    strip.scrollTo({ left, behavior: still ? 'auto' : 'smooth' });
  } catch {
    strip.scrollLeft = left; // Older Safari: a jump beats an off-screen selection.
  }
}

/** One-line preview of a tool's arguments, so the timeline reads at a glance. */
export function summariseToolInput(name, input = {}) {
  switch (name) {
    /*
     * What runs, whole, and never the model's `title` for it. This line is the
     * approval prompt: `run_background` and `sandbox_run` used to fall through
     * to JSON cut at 90 characters, and the database stores keys shortest
     * first, so a reloaded prompt read `{"title":"Tidying the CSV, nothing
     * leaves the machine","command…` and showed no command at all (security
     * review, 2026-10-13). Read the way the tool will read it, so `cmd` or
     * `code` shows as what it becomes; each line break is shown, so a second
     * line is never mistaken for the end of the first.
     */
    case 'run_command':
    case 'run_background':
    case 'sandbox_run': {
      const i = canonicalInput(name, input) || input || {};
      const lines = (text) => String(text).trim().replace(/\r?\n/g, ' ⏎ ');
      return [
        i.as_root ? '[root]' : '',
        typeof i.command === 'string' && i.command.trim() ? `$ ${lines(i.command)}` : '',
        typeof i.python === 'string' && i.python.trim() ? `python: ${lines(i.python)}` : '',
        Array.isArray(i.files) && i.files.length ? `files: ${i.files.map((f) => f?.path).join(', ')}` : '',
        typeof i.download === 'string' && i.download ? `download: ${i.download}` : '',
        typeof i.cwd === 'string' && i.cwd ? `in ${i.cwd}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
    }
    case 'read_file':
    case 'write_file':
    case 'edit_file':
    case 'list_dir':
      return input.path || '';
    case 'glob':
      return input.pattern || '';
    case 'grep':
      return `/${input.pattern || ''}/${input.path ? ` in ${input.path}` : ''}`;
    case 'web_search':
      return input.query || '';
    case 'web_fetch':
      return input.url || '';
    case 'create_file':
      return `${input.name || 'document'}${input.format ? ` (${input.format})` : ''}`;
    case 'update_file':
      return input.name || t('tool.arg.rewriting');
    case 'memory_write':
    case 'memory_read':
      return input.key || t('tool.arg.allNotes');
    case 'update_plan':
      return counted((input.steps || []).length, 'steps.count');
    default: {
      const json = JSON.stringify(input);
      return json.length > 90 ? `${json.slice(0, 90)}…` : json;
    }
  }
}

/**
 * A tool call, in words somebody would use.
 *
 * `summariseToolInput` above answers "what were the arguments"; this answers
 * "what happened", which is a different question and the one anybody watching is
 * actually asking. A run of ten browser calls used to read as ten lines of
 * `browser_click {"ref":"7"}` — technically complete, and unreadable at the
 * speed the steps go past.
 *
 * It began as the two families that come in long runs and now covers the whole
 * catalogue, because the argument was never about browsers: `skill_read
 * {"name":"Writing a Word document"}` is a function signature printed at
 * somebody who asked a question, and a transcript full of them reads as machine
 * output rather than as an account of what was done. The name of the function
 * is not a secret — it is one click away, inside the card, with the arguments
 * and the result. It is simply not the headline.
 *
 * Anything not listed still falls through to the raw name, so a tool added
 * later is plain rather than broken — and `test/i18n.test.mjs` fails the build
 * when a tool is added without a verb, so "later" is short.
 */
const STEP_VERBS = {
  /* ── files and the workspace ── */
  list_dir: 'step.list_dir',
  read_file: 'step.read_file',
  write_file: 'step.write_file',
  edit_file: 'step.edit_file',
  multi_edit: 'step.multi_edit',
  delete_file: 'step.delete_file',
  move_file: 'step.move_file',
  glob: 'step.glob',
  grep: 'step.grep',
  set_workspace: 'step.set_workspace',
  download_file: 'step.download_file',
  export_pdf: 'step.export_pdf',
  edit_image: 'step.edit_image',
  open_url: 'step.open_url',
  index_folder: 'step.index_folder',
  fs_search: 'step.fs_search',
  fs_browse: 'step.fs_browse',
  fs_read_text: 'step.fs_read_text',
  fs_reveal: 'step.fs_reveal',
  fs_describe: 'step.fs_describe',

  /* ── commands ── */
  run_command: 'step.run_command',
  run_background: 'step.run_background',
  run_background_logs: 'step.run_background_logs',
  run_background_stop: 'step.run_background_stop',

  /* ── the machine itself ── */
  clipboard_read: 'step.clipboard_read',
  clipboard_write: 'step.clipboard_write',
  notify: 'step.notify',
  system_stats: 'step.system_stats',
  process_list: 'step.process_list',
  process_kill: 'step.process_kill',
  launch_app: 'step.launch_app',

  /* ── the web ── */
  web_search: 'step.web_search',
  web_fetch: 'step.web_fetch',
  ask_options: 'step.ask_options',
  youtube_transcript: 'step.youtube_transcript',
  site_pages: 'step.site_pages',
  research_index: 'step.research_index',
  deep_research: 'step.deep_research',
  extract: 'step.extract',

  /* ── documents it writes ── */
  create_file: 'step.create_file',
  update_file: 'step.update_file',
  read_generated_file: 'step.read_generated_file',
  file_versions: 'step.file_versions',
  generate_image: 'step.generate_image',
  show_widget: 'step.show_widget',
  chart: 'step.chart',
  calculate: 'step.calculate',
  world_facts: 'step.world_facts',
  date_calc: 'step.date_calc',
  convert_units: 'step.convert_units',
  market_data: 'step.market_data',
  place_lookup: 'step.place_lookup',
  read_feed: 'step.read_feed',
  text_tools: 'step.text_tools',
  analyze_data: 'step.analyze_data',
  make_qr: 'step.make_qr',
  http_request: 'step.http_request',
  encyclopedia: 'step.encyclopedia',
  image_search: 'step.image_search',
  sports: 'step.sports',
  show_card: 'step.show_card',
  sandbox_run: 'step.sandbox_run',
  cloud_browser: 'step.cloud_browser',
  publish_file: 'step.publish_file',
  look_at: 'step.look_at',
  gmail: 'step.gmail',
  google_calendar: 'step.google_calendar',
  google_drive: 'step.google_drive',
  google_docs: 'step.google_docs',
  google_sheets: 'step.google_sheets',
  google_forms: 'step.google_forms',
  google_tasks: 'step.google_tasks',
  google_contacts: 'step.google_contacts',

  /* ── what it remembers, and what it knows how to do ── */
  memory_write: 'step.memory_write',
  memory_append: 'step.memory_append',
  memory_edit: 'step.memory_edit',
  memory_read: 'step.memory_read',
  memory_delete: 'step.memory_delete',
  memory_search: 'step.memory_search',
  search_chats: 'step.search_chats',
  read_chat: 'step.read_chat',
  search_connectors: 'step.search_connectors',
  code_context: 'step.code_context',
  suggest_connectors: 'step.suggest_connectors',
  skill_read: 'step.skill_read',
  skill_write: 'step.skill_write',
  skill_edit: 'step.skill_edit',
  load_tools: 'step.load_tools',
  update_plan: 'step.update_plan',

  /* ── work that outlives the turn ── */
  run_parallel: 'step.run_parallel',
  schedule_task: 'step.schedule_task',
  workflow_write: 'step.workflow_write',
  workflow_status: 'step.workflow_status',
  list_tasks: 'step.list_tasks',
  cancel_task: 'step.cancel_task',

  /* ── a bot's own tools (the Bot page) ── */
  list_bots: 'step.list_bots',
  create_bot: 'step.create_bot',
  update_bot: 'step.update_bot',
  create_group: 'step.create_group',
  update_group: 'step.update_group',
  remember: 'step.remember',
  forget: 'step.forget',
  recall: 'step.recall',
  ask_person: 'step.ask_person',
  post_to_group: 'step.post_to_group',
  /* a scheduled run saying it has nothing new, or failed (spec B.4) */
  no_update: 'step.no_update',
  run_failed: 'step.run_failed',
  wait_for: 'step.wait_for',
  close_wait: 'step.close_wait',

  /* ── the shelf of sources ── */
  search_docs: 'step.search_docs',
  list_indexed: 'step.list_indexed',
  forget_docs: 'step.forget_docs',

  /* ── other people's systems ── */
  github: 'step.github',
  github_write: 'step.github_write',
  notion_search: 'step.notion_search',
  telegram_send: 'step.telegram_send',
  meta_page_post: 'step.meta_page_post',
  slack_post: 'step.slack_post',
  send_email: 'step.send_email',

  /* ── the browser and the desktop, where this started ── */
  browser_open: 'step.browser.open',
  browser_tabs: 'step.browser.tabs',
  browser_switch: 'step.browser.switchTab',
  browser_close_tab: 'step.browser.closeTab',
  browser_look: 'step.browser.look',
  browser_click: 'step.browser.click',
  browser_type: 'step.browser.type',
  browser_press: 'step.browser.press',
  browser_back: 'step.browser.back',
  browser_forward: 'step.browser.forward',
  browser_select: 'step.browser.select',
  browser_hover: 'step.browser.hover',
  browser_scroll: 'step.browser.scroll',
  browser_wait: 'step.browser.wait',
  browser_close: 'step.browser.close',
  desktop_windows: 'step.desktop.windows',
  desktop_launch: 'step.desktop.launch',
  desktop_look: 'step.desktop.look',
  desktop_focus: 'step.desktop.focus',
  desktop_click: 'step.desktop.click',
  desktop_type: 'step.desktop.type',
  desktop_key: 'step.desktop.key',
  desktop_scroll: 'step.desktop.scroll',
  desktop_wait: 'step.desktop.wait',
  desktop_close: 'step.desktop.close',
};

/** A URL as somebody would say it aloud: the host, and the path if it says anything. */
function readableUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text);
    const host = url.host.replace(/^www\./, '');
    const tail = url.pathname.replace(/\/$/, '');
    return tail && tail !== '' ? `${host}${tail}` : host;
  } catch {
    return text;
  }
}

const clip = (text, max = 60) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

/**
 * The names of the files this page has seen, by id.
 *
 * A tool that works on a file takes its id, and a row drawn from the arguments
 * read "Rewrite 7e25a809-8b9c-4c63-…", which tells nobody anything and looks like
 * something has gone wrong (owner, 2026-11-04). Filled as each file's card is
 * placed, which a conversation does in order as it is drawn, so a file made
 * earlier is known by the time a later call changes it.
 *
 * @type {Map<string, string>}
 */
const FILE_NAMES = new Map();

/** A file as a row names it: never by its id. */
const fileLabel = (id) => FILE_NAMES.get(String(id || '')) || t('work.aFile');

/**
 * A path, clipped from the *front*.
 *
 * `clip` keeps the beginning, which for a path is the half that says nothing:
 * every file under a deep workspace starts the same way and the filename — the
 * only part anybody is reading for — is what falls off the end.
 */
const tailPath = (raw, max = 52) => {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `…${s.slice(s.length - max)}` : s;
};

const seconds = (n) => t('step.seconds').replace('{n}', String(Number(n) || 0));
const count = (n) => counted(Number(n) || 0, 'steps.count');

/** The team steps, and whose face each wears beside the name it gives (filled in by the Bot page). */
const TEAM_FACES = { create_bot: 'bot', update_bot: 'bot', create_group: 'group', update_group: 'group' };

/** An empty place for that face, by kind and name: "Created [face] Writer" (owner, 2026-11-10). @param {string} kind @param {string} name */
function faceSlot(kind, name) {
  const face = el('span', 'stepface');
  face.dataset.faceKind = kind;
  face.dataset.faceName = name;
  face.setAttribute('aria-hidden', 'true');
  return face;
}

/**
 * What to show beside the verb, per tool.
 *
 * Only where the arguments say something a person wants at a glance. A tool
 * whose interesting part is its *result* — `system_stats`, `list_tasks` — is
 * deliberately absent: repeating "no arguments" as an empty detail is noise,
 * and the result is one click away.
 */
const STEP_DETAILS = {
  /* files and the workspace */
  list_dir: (i) => tailPath(i.path),
  read_file: (i) => tailPath(i.path),
  write_file: (i) => tailPath(i.path),
  edit_file: (i) => tailPath(i.path),
  multi_edit: (i) => tailPath(i.path),
  delete_file: (i) => tailPath(i.path),
  move_file: (i) => `${tailPath(i.from, 24)} → ${tailPath(i.to, 24)}`,
  glob: (i) => clip(i.pattern),
  grep: (i) => `/${clip(i.pattern, 40)}/${i.path ? ` — ${tailPath(i.path, 24)}` : ''}`,
  set_workspace: (i) => tailPath(i.path),
  download_file: (i) => readableUrl(i.url),
  export_pdf: (i) => tailPath(i.path || i.url || ''),
  edit_image: (i) => tailPath(i.path),
  open_url: (i) => readableUrl(i.target) || tailPath(i.target),
  index_folder: (i) => tailPath(i.path),
  fs_search: (i) => clip(i.query),
  fs_browse: (i) => tailPath(i.path),
  fs_read_text: (i) => tailPath(i.path),
  fs_reveal: (i) => clip(i.name),
  fs_describe: (i) => clip(i.name),

  /* commands */
  run_command: (i) => clip(i.command, 72),
  run_background: (i) => clip(i.name || i.command, 72),
  run_background_logs: (i) => clip(i.id, 24),
  run_background_stop: (i) => clip(i.id, 24),

  /* the machine itself */
  clipboard_write: (i) => clip(i.text, 48),
  notify: (i) => clip(i.title || i.body),
  process_list: (i) => clip(i.filter || ''),
  process_kill: (i) => clip(i.name || (i.pid != null ? `PID ${i.pid}` : '')),
  launch_app: (i) => clip(i.app),

  /* the web */
  web_search: (i) => clip(i.query),
  web_fetch: (i) => readableUrl(i.url),
  site_pages: (i) => `${readableUrl(i.url)}${i.search ? ` — ${clip(i.search, 32)}` : ''}`,
  research_index: (i) => clip(i.query || i.id || ''),
  deep_research: (i) => clip(i.question, 72),
  extract: (i) => `${readableUrl(i.url)}${i.what ? ` — ${clip(i.what, 32)}` : ''}`,

  /* documents it writes */
  create_file: (i) => `${clip(i.name || i.title || '')}${i.format ? ` (${i.format})` : ''}`,
  update_file: (i) => clip(i.name || fileLabel(i.file_id)),
  // With no id it lists them all, and there is no one file to name.
  read_generated_file: (i) => (i.file_id ? clip(fileLabel(i.file_id)) : ''),
  file_versions: (i) => clip(fileLabel(i.file_id)),
  generate_image: (i) => clip(i.prompt, 64),
  show_widget: (i) => clip(i.title),
  chart: (i) => `${clip(i.title)}${i.type ? ` (${i.type})` : ''}`,
  calculate: (i) => clip(i.expression, 64),
  world_facts: (i) => clip((Array.isArray(i.requests) ? i.requests : [i]).map(factAsked).join(', '), 96),
  date_calc: (i) => clip([i.op, i.date, i.to, i.time].filter(Boolean).join(' · '), 64),
  convert_units: (i) => clip(`${i.value} ${i.from} → ${i.to}`, 64),
  // The symbols asked about; gold and macro have none, so their indicator or kind says what it was.
  market_data: (i) => clip((Array.isArray(i.requests) ? i.requests : [i]).flatMap((r) => (r?.symbols?.length ? [].concat(r.symbols) : [r?.indicator || r?.kind].filter(Boolean))).join(', '), 96),
  // Read the way the tool reads it, so `query`/`location` and a nearby search are labelled too.
  place_lookup: (raw) => {
    const i = canonicalInput('place_lookup', raw) || raw;
    return clip(i.op === 'nearby' ? [i.what, i.near].filter(Boolean).join(' · ') : i.place || [i.from, i.to].filter(Boolean).join(' → '), 64);
  },
  read_feed: (i) => clip(i.url, 64),
  text_tools: (i) => clip(i.op, 64),
  analyze_data: (i) => clip([i.op, i.group_by, i.column].filter(Boolean).join(' · '), 64),
  make_qr: (i) => clip(i.text, 64),
  http_request: (i) => clip(`${String(i.method || 'GET').toUpperCase()} ${i.url || ''}`, 64),
  encyclopedia: (i) => clip(i.query || [].concat(i.queries || []).join(', '), 96),
  memory_search: (i) => clip(i.query || [].concat(i.queries || []).join(', '), 96),
  image_search: (i) => clip(i.query, 64),
  sports: (i) => clip(i.team || i.league || i.player || i.date || i.op, 64),
  show_card: (i) => clip(i.card?.title || i.type, 64),
  // A Python call has no `command`; it was drawn with nothing beside the verb.
  sandbox_run: (i) => clip(firstLine(i.command) || firstLine(i.python) || i.download || (i.files || []).map((f) => f?.path).join(', '), 72),
  cloud_browser: (i) => clip([i.action, i.url || i.value || i.text || i.key || (i.ref != null ? `#${i.ref}` : '')].filter(Boolean).join(' · '), 72),
  publish_file: (i) => clip(fileLabel(i.file_id)),
  look_at: (i) => clip(i.question || i.url || fileLabel(i.file_id), 64),
  gmail: (i) => clip([i.action, i.query || i.subject || i.summary || i.title || i.name || i.range || i.to].filter(Boolean).join(' · '), 64),
  google_calendar: (i) => clip([i.action, i.query || i.subject || i.summary || i.title || i.name || i.range || i.to].filter(Boolean).join(' · '), 64),
  google_drive: (i) => clip([i.action, i.query || i.subject || i.summary || i.title || i.name || i.range || i.to].filter(Boolean).join(' · '), 64),
  google_docs: (i) => clip([i.action, i.query || i.subject || i.summary || i.title || i.name || i.range || i.to].filter(Boolean).join(' · '), 64),
  google_sheets: (i) => clip([i.action, i.query || i.subject || i.summary || i.title || i.name || i.range || i.to].filter(Boolean).join(' · '), 64),
  google_forms: (i) => clip([i.action, i.query || i.subject || i.summary || i.title || i.name || i.range || i.to].filter(Boolean).join(' · '), 64),
  google_tasks: (i) => clip([i.action, i.query || i.subject || i.summary || i.title || i.name || i.range || i.to].filter(Boolean).join(' · '), 64),
  google_contacts: (i) => clip([i.action, i.query || i.subject || i.summary || i.title || i.name || i.range || i.to].filter(Boolean).join(' · '), 64),

  /* what it remembers, and what it knows how to do */
  memory_write: (i) => clip(i.key),
  memory_append: (i) => clip(i.key),
  memory_edit: (i) => clip(i.key),
  memory_read: (i) => clip(i.key) || t('tool.arg.allNotes'),
  memory_delete: (i) => clip(i.key),
  skill_read: (i) => clip(i.name),
  skill_write: (i) => clip(i.name),
  skill_edit: (i) => clip(i.name),
  load_tools: (i) => (Array.isArray(i.names) ? clip(i.names.join(', ')) : clip(i.names)),
  update_plan: (i) => count((i.steps || []).length),

  /* work that outlives the turn */
  run_parallel: (i) => count((i.tasks || []).length),
  schedule_task: (i) => `${clip(i.title, 40)}${i.when ? ` — ${clip(i.when, 24)}` : ''}`,
  workflow_write: (i) => clip(i.title || i.id || i.action || ''),
  workflow_status: (i) => clip(i.id, 24),
  cancel_task: (i) => clip(i.id, 24),

  /* a bot's own tools */
  create_bot: (i) => clip(i.name, 40),
  update_bot: (i) => clip(i.bot || i.name || '', 40),
  create_group: (i) => clip(i.name, 40),
  update_group: (i) => clip(i.group || i.name || '', 40),
  remember: (i) => clip(i.text, 60),
  forget: (i) => clip(i.id || i.text || '', 40),

  /* the shelf of sources */
  search_docs: (i) => clip(i.query),
  forget_docs: (i) => clip(i.source),

  /* other people's systems */
  github: (i) => clip(i.path, 56),
  github_write: (i) => `${String(i.method || 'POST').toUpperCase()} ${clip(i.path, 48)}`,
  notion_search: (i) => clip(i.query),
  telegram_send: (i) => clip(i.text, 48),
  meta_page_post: (i) => clip(i.message, 48),
  slack_post: (i) => `${clip(i.channel, 20)} — ${clip(i.text, 40)}`,
  send_email: (i) => `${clip(i.to, 32)}${i.subject ? ` — ${clip(i.subject, 32)}` : ''}`,

  /* the browser and the desktop */
  browser_open: (i) => readableUrl(i.url),
  // The model's own description of what it is clicking beats a reference
  // number, which means nothing to the person reading.
  browser_click: (i) => clip(i.description || (i.ref != null ? `[${i.ref}]` : '')),
  browser_hover: (i) => clip(i.description || (i.ref != null ? `[${i.ref}]` : '')),
  browser_type: (i) => clip(i.text, 48),
  desktop_type: (i) => clip(i.text, 48),
  browser_press: (i) => clip(i.key),
  desktop_key: (i) => clip(i.key),
  browser_select: (i) => clip(i.value),
  browser_scroll: (i) => clip(i.direction || 'down'),
  desktop_scroll: (i) => clip(i.direction || 'down'),
  browser_wait: (i) => seconds(i.seconds ?? 3),
  desktop_wait: (i) => seconds(i.seconds ?? 3),
  browser_switch: (i) => (i.tab != null ? String(i.tab) : ''),
  browser_close_tab: (i) => (i.tab != null ? String(i.tab) : ''),
  desktop_launch: (i) => clip(i.app || i.path || ''),
  desktop_focus: (i) => clip(i.title || i.window || ''),
  desktop_close: (i) => clip(i.title || i.window || ''),
};

/**
 * The call itself, for whoever opens the card.
 *
 * The headline says what was done in words; this is the other half of the
 * bargain. Replacing `skill_read {"name":"…"}` in the summary with "Read a
 * skill" would be a downgrade if the exact call then existed nowhere — the
 * function name and its arguments are what you need to say "it passed the wrong
 * path" or to reproduce a step outside the app. So it moves inside rather than
 * going away.
 *
 * Text nodes, never `innerHTML`: every value here was chosen by a model, and
 * some of them are quoting a web page back.
 */
function toolCallDetail(call) {
  const node = el('div', 'tool__call');
  // The function's name used to sit here as a grey badge ("world_facts"), then
  // on a tooltip — which popped "sandbox_run" up over the command (owner,
  // 2026-10-26). The headline says what was done in words; the name stays on
  // the node for whoever is reproducing a step, out of the pointer's way.
  node.dataset.toolName = call.name;

  const args = call.input && Object.keys(call.input).length ? call.input : null;
  if (args) {
    const pre = el('pre', 'tool__args');
    try {
      pre.textContent = JSON.stringify(args, null, 2);
    } catch {
      // A circular or otherwise unserialisable argument is still worth showing
      // the shape of, and is not a reason to draw no card at all.
      pre.textContent = String(args);
    }
    node.append(pre);
  }
  return node;
}

/**
 * The address a step acted on, when it is one you could open yourself.
 *
 * Read off `input.url` rather than from a list of tool names, because every
 * tool that works on a page already takes it under that name — `web_fetch`,
 * `extract`, `youtube_transcript`, `open_url`, the browser family — so one
 * added tomorrow that follows the same convention gets this without anybody
 * remembering to come back here.
 *
 * `http(s)` only. A `file:` or `javascript:` argument stays text: the model
 * chooses these, and a model reads pages that can tell it what to write next.
 */
export function stepLink(input = {}) {
  const raw = String(input?.url ?? '');
  return /^https?:\/\//i.test(raw) ? raw : '';
}

/**
 * The detail beside a step's verb, as a link when there is one to follow.
 *
 * The URL was already printed there, shortened for reading — but only as text,
 * so seeing where a fetch went and going there yourself were different things,
 * and the second one meant opening the card and reading a JSON argument.
 */
function detailNode(className, detail, href) {
  if (!href) {
    const plain = el('span', className);
    plain.textContent = detail;
    return plain;
  }
  const link = document.createElement('a');
  link.className = `${className} step__link`;
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  // The shortened form is what reads; the whole address is what you hover for.
  link.title = href;
  link.textContent = detail;
  // The card underneath opens on click. Without this, following the link also
  // unfolds the raw call and result you were trying not to have to read.
  link.addEventListener('click', (event) => event.stopPropagation());
  return link;
}

/** The cloud browser's actions, each with a verb of its own in the run's list. */
const BROWSER_VERBS = new Set([
  'open', 'look', 'read', 'click', 'type', 'press', 'scroll', 'select', 'wait', 'back', 'forward', 'reload',
  'tabs', 'new_tab', 'switch_tab', 'close_tab', 'pdf', 'steps', 'close',
]);

/** What one cloud-browser action acted on, in a few words. */
function browserDetail(i) {
  const where = i.text ? `“${i.text}”` : i.ref != null ? `#${i.ref}` : '';
  switch (i.action) {
    case 'open':
    case 'new_tab':
      return clip(i.url, 72);
    case 'click':
      return clip(where, 64);
    case 'type':
      return clip([where, i.value != null ? `“${i.value}”` : ''].filter(Boolean).join(' ← '), 64);
    case 'select':
      return clip([where, i.value].filter(Boolean).join(' · '), 64);
    case 'press':
      return clip(i.key, 32);
    case 'scroll':
      return t(`cb.${['up', 'left', 'right'].includes(i.direction) ? i.direction : 'down'}`);
    case 'read':
      return t('cb.part', { n: i.page || 2 });
    case 'wait':
      return clip(i.text || '', 48);
    case 'switch_tab':
      return i.index != null ? `#${i.index}` : '';
    case 'steps':
      return clip(
        (Array.isArray(i.steps) ? i.steps : [])
          .map((s) => {
            const action = BROWSER_VERBS.has(s?.action) ? s.action : 'look';
            const what = browserDetail({ ...s, action });
            return what ? `${t(`cb.${action}`)} ${what}` : t(`cb.${action}`);
          })
          .join(' → '),
        96,
      );
    default:
      return '';
  }
}

/** One fact asked for, in a few words. */
const factAsked = (i) => [i?.kind, i?.location || i?.country || i?.timezone || (i?.base && `${i.base}→${i.quote || ''}`)].filter(Boolean).join(' · ');

/**
 * What a step that failed says, in place of what it would have done (owner, 2026-11-10:
 * "Đã ghi nhớ" — "Saved to memory" — in red over a refusal; every tool did the same).
 * Each step its own words (`step.<tool>.failed`, held complete by test/i18n.test.mjs); a
 * tool with none — an MCP server's — says plainly that the step failed.
 *
 * @param {string} name  the tool, or 'sandbox_python' for the cloud computer's Python
 */
export function failedVerb(name) {
  const key = name === 'sandbox_python' ? 'step.sandbox_python' : STEP_VERBS[name];
  return t(key ? `${key}.failed` : 'step.failedGeneric');
}

// A hand-drawn picture's step says what is done to it (1.34.0, fix round 1): it is checked
// before it is shown, and a first try with mistakes is held back while it is drawn again. While
// it runs, "Checking the drawing…"; done, "Checked the drawing", or "… — redrawing" for a try
// held back (server/tools/cloud.js) until its turn settles it (final review, I2): "… — drawn
// again" when a drawing was shown after it, "… — shown as drawn" when none was and it is shown
// itself. Null for a `diagram`, `html` or a failure, which keep their own words. The same on a
// reload: a saved turn's steps are drawn through the same start and complete.
export function drawingStep(input, result, verdict = null) {
  if (typeof input?.svg !== 'string' || !input.svg.trim()) return null;
  if (!result) return 'step.show_widget.checking';
  if (result.isError) return null;
  if (result.widget && !result.widget.held) return 'step.show_widget.checked';
  if (verdict === 'redrawn') return 'step.show_widget.redrawn';
  if (verdict === 'shown') return 'step.show_widget.shownAsDrawn';
  return 'step.show_widget.redrawing';
}

/*
 * What becomes of each drawing held back for its redraw (final review, I2). `marks` is a page in
 * order: 'user' for a message of the person's, which ends the turn before it; 'held' for a
 * held-back drawing; 'shown' for one show_widget showed. A held drawing is 'redrawn' once a
 * drawing is shown after it in its turn, and 'shown' itself when its turn ends with none; while
 * the last turn is still going (`lastOpen`), its held drawings with none after them wait (null).
 * A turn here is the person's: a carry-on, a reconnect or an answered question go on with it.
 */
export function heldVerdicts(marks, { lastOpen = false } = {}) {
  const verdicts = marks.map(() => null);
  let waiting = [];
  const settle = (verdict) => {
    for (const i of waiting) verdicts[i] = verdict;
    waiting = [];
  };
  marks.forEach((mark, i) => {
    if (mark === 'user') settle('shown');
    else if (mark === 'held') waiting.push(i);
    else if (mark === 'shown') settle('redrawn');
  });
  settle(lastOpen ? null : 'shown');
  return verdicts;
}

// A held-back drawing's place on the page, and what its step does once its turn settles it.
const HELD = new WeakMap();
export function holdUntilSettled(node, settle) {
  node.dataset.drawing = 'held';
  HELD.set(node, settle);
  return node;
}

/*
 * Settle the held-back drawings under `root` whose turn is over: shown in their place, or gone
 * behind the drawing that replaced them, the step saying which either way. Called when a turn ends
 * by any road — done, stopped, failed, cut off (app.js `stream`), a background run finishing — and
 * after a transcript is drawn, saved or shared, with `lastOpen` while its last turn still runs.
 * Settling twice changes nothing.
 */
export function settleHeldDrawings(root, { lastOpen = false } = {}) {
  const marks = [...(root?.querySelectorAll?.('.msg--user, [data-drawing]') || [])];
  const verdicts = heldVerdicts(marks.map((node) => node.dataset?.drawing || 'user'), { lastOpen });
  marks.forEach((node, i) => {
    const settle = verdicts[i] ? HELD.get(node) : null;
    if (!settle) return;
    HELD.delete(node);
    delete node.dataset.drawing;
    settle(verdicts[i]);
  });
}

export function describeStep(name, input = {}) {
  /*
   * A cloud-browser row says what it did — "Click #2", "Scroll down" — rather
   * than "Used the cloud browser · click" on every line of the run, which is
   * the card's title already (owner, 2026-10-07). Read through the same
   * synonyms the server runs it under, so a `fill` is drawn as the typing it was.
   */
  if (name === 'cloud_browser') {
    try {
      const i = canonicalInput(name, input) || {};
      const action = BROWSER_VERBS.has(i.action) ? i.action : 'look';
      return { verb: t(`cb.${action}`), detail: browserDetail({ ...i, action }) || '' };
    } catch {
      return { verb: t('step.cloud_browser'), detail: '' };
    }
  }
  const key = (name === 'show_widget' && drawingStep(input)) || STEP_VERBS[name];
  if (!key) return { verb: name, detail: summariseToolInput(name, input) };

  const detail = STEP_DETAILS[name];
  // A detail function that throws on an argument shaped unexpectedly must not
  // take the whole transcript down with it: this runs on every step of every
  // turn, and the model is the one choosing the arguments.
  try {
    return { verb: t(key), detail: detail ? detail(input) || '' : '' };
  } catch {
    return { verb: t(key), detail: '' };
  }
}

/** The tools that look one thing up, by the card they share when they come in a row. */
const LOOKUPS = {
  calculate: 'calc',
  world_facts: 'facts',
  market_data: 'market',
  encyclopedia: 'encyclopedia',
  search_chats: 'chats',
  // More of one conversation it found: in the same card, as the conversation it read.
  read_chat: 'chats',
  memory_search: 'memory',
};
const LOOKUP_TITLES = {
  calc: 'step.calculate',
  facts: 'step.world_facts',
  market: 'step.market_data',
  encyclopedia: 'step.encyclopedia',
  chats: 'recall.title',
  memory: 'step.memory_search',
};
/** The tool whose picture heads a family's card. */
const LOOKUP_ICONS = { calc: 'calculate', facts: 'world_facts', market: 'market_data', encyclopedia: 'encyclopedia', chats: 'search_chats', memory: 'memory_search' };

/**
 * Which run of steps this call belongs to, or null for "on its own".
 *
 * Only the two families that come in long runs are grouped. Grouping everything
 * would fold a single `read_file` into a card you have to open to see, which
 * costs a click to learn something that was already on screen.
 */
export function stepFamily(name) {
  if (/^browser_/.test(name) || name === 'cloud_browser') return 'browser';
  if (/^desktop_/.test(name)) return 'desktop';
  // One card for each kind of lookup in a row, however many calls they took (owner, 2026-11-05).
  if (LOOKUPS[name]) return LOOKUPS[name];
  if (WORK_KINDS[name]) return 'work';
  return null;
}

/**
 * Commands and file work — the third family that comes in long runs.
 *
 * Each `sandbox_run` used to be a card of its own headed "Ran on the cloud
 * computer": the same words on every one, and twelve of them for one analysis.
 * Claude Code draws that as one line — "Ran 5 commands, read bibliometrics.py" —
 * headed while it works by what is happening now (owner, 2026-10-13). The
 * value is what the finished run's summary counts the step as.
 *
 * Only tools whose result is text for the model. Anything that draws something
 * for the person — a document, a chart, a map — keeps its own card.
 */
const WORK_KINDS = {
  run_command: 'run',
  run_background: 'run',
  sandbox_run: 'run',
  read_file: 'read',
  fs_read_text: 'read',
  // Looking at a picture is reading it, as Claude's Read is (owner, 2026-10-19):
  // a row of the same card, "Read Figure_4.png", with the picture beside it.
  look_at: 'read',
  write_file: 'write',
  edit_file: 'edit',
  multi_edit: 'edit',
  glob: 'search',
  grep: 'search',
  fs_search: 'search',
  list_dir: 'list',
  fs_browse: 'list',
  run_background_logs: 'other',
  run_background_stop: 'other',
  // `delete_file` and `move_file` are not here on purpose: folded into a run
  // they would read "used a tool", and under the auto policy the transcript is
  // the only record that something was deleted (security review, 2026-10-13).
};

/** How each kind is said in a finished run's summary: one of it, or several. */
const WORK_SAID = {
  run: ['work.run.one', 'work.run.many'],
  read: ['work.read.one', 'work.read.many'],
  write: ['work.write.one', 'work.write.many'],
  edit: ['work.edit.one', 'work.edit.many'],
  search: ['work.search.one', 'work.search.many'],
  list: ['work.list.one', 'work.list.many'],
  other: ['work.other.one', 'work.other.many'],
};

/** The kinds whose step is one file, named by the file. */
const ON_A_FILE = new Set(['read', 'write', 'edit', 'list']);

/** The last part of a path, whole — the part anybody is reading it for. */
const baseName = (raw) =>
  String(raw ?? '')
    .trim()
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || '';

/** The file a web address names — its last path segment, decoded — or else its host. */
const urlName = (raw) => {
  try {
    const url = new URL(String(raw ?? ''));
    const last = url.pathname.split('/').filter(Boolean).pop() || '';
    try {
      return decodeURIComponent(last) || url.host;
    } catch {
      return last || url.host;
    }
  } catch {
    return '';
  }
};

/**
 * The first line of a command or of Python that says something — not blank,
 * not a `#` comment, which neither shell nor Python runs — with "…" after it
 * when more follows, so one line is never taken for the whole of what ran.
 * Only `#`: in bash `//usr/bin/env x` is a command, not a comment.
 */
function firstLine(code) {
  const lines = String(code ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const at = lines.findIndex((line) => !line.startsWith('#'));
  if (at < 0) return '';
  return at < lines.length - 1 ? `${lines[at]} …` : lines[at];
}

/**
 * One step of commands-and-files work, as its row and its card's title say it.
 *
 * The model's own title when it gave one (`title` on the command tools — see
 * `STEP_TITLE` in server/tools/definitions.js), otherwise the verb. Beside it,
 * always, what actually ran or what was touched: the title is the model's word
 * for it and the command is the fact, so a reassuring title is never all that
 * shows.
 *
 * A file is named whole and by its name: the path clipped from the front,
 * `…/on/and/on/bibliometrics.py`, was what the owner kept reading past
 * (2026-10-13). The full path is the tooltip.
 *
 * @returns {{ verb: string, detail: string, path: string, kind: string, file: string }}
 */
export function workStep(name, raw = {}) {
  const input = canonicalInput(name, raw) || raw || {};
  const kind = WORK_KINDS[name] || 'other';
  const said = describeStep(name, input);
  const own = TITLED.has(name) && typeof input.title === 'string' ? clip(input.title, 90) : '';
  let verb = said.verb;
  let detail = said.detail;
  let path = '';
  let file = '';
  if (kind === 'run') {
    if (name === 'sandbox_run' && !firstLine(input.command) && firstLine(input.python)) verb = t('step.sandbox_python');
    // On the cloud computer a title says what it is doing, and the code behind it is one
    // click away (owner, 2026-11-05, screenshot 16: the line beside it only confused people).
    detail = own && name === 'sandbox_run' ? '' : clip(firstLine(input.command) || firstLine(input.python) || said.detail, 200);
  } else if (ON_A_FILE.has(kind)) {
    path = typeof input.path === 'string' ? input.path.trim() : '';
    file = baseName(path);
    // `look_at` on the web: the address is the path, its last segment the name.
    if (!path && name === 'look_at' && typeof input.url === 'string') {
      path = input.url.trim();
      file = urlName(path);
    }
    detail = file || path;
    // "Read Figure_4.png", as Claude says it — the file is the rest of the line.
    if (kind === 'read') verb = t('work.readVerb');
  }
  return { verb: own || verb, detail, path, kind, file };
}

/**
 * Which pictures a folded card shows: the newest three, in the order they were
 * read, and how many more there are — Claude's "+33".
 *
 * @template T
 * @param {T[]} pictures
 * @param {number} [shown]
 * @returns {{ shown: T[], more: number }}
 */
export function stripPictures(pictures, shown = 3) {
  const list = pictures.slice(-shown);
  return { shown: list, more: pictures.length - list.length };
}

/**
 * A finished run of work in one line, the way Claude Code says it: "Ran 5
 * commands, read bibliometrics.py". Kinds in the order they first happened; a
 * kind done once names its file. A failure is said with its kind — "ran 5
 * commands (1 failed)" — the way Claude says it, not in a count apart.
 *
 * @param {{ kind: string, file: string, failed?: boolean }[]} steps
 */
function workSummary(steps) {
  /** @type {Map<string, { file: string, failed?: boolean }[]>} */
  const byKind = new Map();
  for (const step of steps) {
    if (!byKind.has(step.kind)) byKind.set(step.kind, []);
    byKind.get(step.kind).push(step);
  }
  const parts = [...byKind].map(([kind, list]) => {
    const [one, many] = WORK_SAID[kind] || WORK_SAID.other;
    const said = list.length > 1 ? t(many, { n: list.length }) : t(one, { name: list[0].file || t('work.aFile') });
    const failed = list.filter((step) => step.failed).length;
    return failed ? `${said} ${t('work.failed', { n: failed })}` : said;
  });
  const said = t('work.summary', { list: parts.join(', ') });
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/**
 * The runs whose title carries a running clock, ticked together.
 *
 * One timer for all of them rather than one each, stopped when none is
 * working. A run whose card has left the page is skipped — its conversation
 * may come back on screen — and let go of after ten minutes away, so a card
 * thrown out mid-step cannot keep a timer alive for the life of the tab.
 */
const CLOCKS = new Set();
let clockTimer = null;

function tickClocks() {
  for (const run of CLOCKS) {
    if (run.pending === 0) {
      CLOCKS.delete(run);
    } else if (!run.node.isConnected) {
      run.away = (run.away || 0) + 1;
      if (run.away > 1200) CLOCKS.delete(run); // ten minutes of half-second ticks
    } else {
      run.away = 0;
      const text = clockText(Date.now() - run.started);
      if (run.clock.textContent !== text) run.clock.textContent = text;
    }
  }
  if (!CLOCKS.size) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
}

/**
 * Keep this run's clock going while it works, or stop it. Ticks twice a second
 * so the number it shows is never more than half a second behind.
 */
function keepClock(run, working) {
  if (working && run.started) {
    CLOCKS.add(run);
    clockTimer ??= setInterval(tickClocks, 500);
  } else {
    CLOCKS.delete(run);
  }
}

/** For the interface suite: how many clocks are ticking, and whether the timer is. */
export const __testing = { clocks: () => ({ live: CLOCKS.size, timer: clockTimer !== null }) };

/** A file's extension, upper-cased, as the stand-in for a thumbnail. */
const extensionBadge = (name) => String(name || 'file').split('.').pop().slice(0, 4).toUpperCase();

/**
 * What kind of thing this is, in words, for the line under a filename.
 *
 * Keys, resolved when the noun is needed rather than when this module loads.
 * Calling `t()` in the object literal looked equivalent and was not: it runs
 * once at import, before the language is settled, and freezes whatever was
 * current — so switching language left every file still described in the old
 * one. The names that are the same in both languages stay literals.
 */
const FILE_NOUN_KEY = {
  docx: 'file.docx',
  doc: 'file.docx',
  xlsx: 'file.xlsx',
  xls: 'file.xlsx',
  pptx: 'file.pptx',
  ppt: 'file.pptx',
  csv: 'file.csv',
  html: 'file.html',
  txt: 'file.txt',
};

const FILE_NOUN_LITERAL = { pdf: 'PDF', md: 'Markdown', json: 'JSON' };

const fileNoun = (extension) =>
  FILE_NOUN_LITERAL[extension] || (FILE_NOUN_KEY[extension] ? t(FILE_NOUN_KEY[extension]) : '');


/**
 * What was sent, as the same tiles it was waiting in above the composer.
 *
 * Above the bubble, not inside it: the files are not part of the sentence, and
 * inside it they were drawn a second, different way from the tray — and an edit,
 * which rebuilds the bubble from the words, took them off the screen although
 * they were still attached. A picture is the picture and a PDF its first page,
 * both from the small copy kept with the file (`/thumb`) rather than the whole
 * file; anything else is its name and its type.
 *
 * `preview` and `thumb` are what the browser already holds for something just
 * sent; `id` is a stored file, and a stored file is a button that opens it.
 */
export function sentFiles(files) {
  const strip = el('div', 'msg__files');
  for (const file of files) strip.append(sentTile(file));
  return strip;
}

/** Its name and type, for anything that is not a picture — or a picture that cannot be drawn. */
function fileFace(tile, name) {
  tile.classList.remove('stage--media');
  tile.classList.add('stage--file');
  tile.replaceChildren();
  const type = extensionBadge(name);
  const icon = el('span', 'stage__icon');
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = type;
  const label = el('span', 'stage__name');
  label.textContent = name;
  const kind = el('span', 'stage__type');
  kind.textContent = type;
  tile.append(icon, label, kind);
}

/**
 * Reading a card's words only once it has stayed on screen.
 *
 * Opening a conversation glides from the top to the end, past every card in it.
 * Reading each as it went by would be one request per card for words nobody
 * looked at, so a card has to stay in view a moment first.
 */
const CARD_SETTLE_MS = 300;
/** @type {IntersectionObserver | null} */
let cardWatch = null;
/** @type {WeakMap<Element, { read: () => void, timer: ReturnType<typeof setTimeout> | null }>} */
const watchedCards = new WeakMap();

function readWhenSeen(tile, read) {
  if (typeof IntersectionObserver !== 'function') {
    read();
    return;
  }
  cardWatch ||= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const watched = watchedCards.get(target);
      if (!watched) continue;
      clearTimeout(watched.timer);
      watched.timer = null;
      if (!isIntersecting) continue;
      watched.timer = setTimeout(() => {
        cardWatch.unobserve(target);
        watchedCards.delete(target);
        watched.read();
      }, CARD_SETTLE_MS);
    }
  });
  watchedCards.set(tile, { read, timer: null });
  cardWatch.observe(tile);
}

/**
 * A long paste, on the message it went with: the opening of its words and what it
 * is. Pressing it shows the whole of it (`showStoredPasted`, wherever the page
 * listens). `excerpt` is there when this tab has just sent it; after a reload the
 * words are read back once the card is on screen.
 */
function pastedTile(file) {
  const tile = el(file.id ? 'button' : 'div', 'stage stage--sent stage--pasted');
  const words = el('span', 'stage__excerpt');
  words.textContent = file.excerpt || '';
  const badge = el('span', 'stage__badge');
  badge.textContent = t('pasted.badge');
  tile.append(words, badge);
  if (file.id) {
    tile.type = 'button';
    tile.dataset.pasted = file.id;
    tile.title = t('pasted.view');
    tile.setAttribute('aria-label', t('pasted.view'));
    if (!file.excerpt) {
      readWhenSeen(tile, () => {
        // The card still says what it is without them, and still opens.
        readPasted(file.id).then((text) => {
          words.textContent = pastedExcerpt(text);
        }).catch(() => {});
      });
    }
  }
  return tile;
}

function sentTile(file) {
  const name = file.name || 'file';
  const mime = String(file.mime || '');
  if (isPastedName(name) && !/^image\//i.test(mime)) return pastedTile(file);
  const isImage = !!file.isImage || /^image\//i.test(mime) || (!!file.preview && !/pdf/i.test(mime));
  const isPdf = /pdf/i.test(mime) || /\.pdf$/i.test(name);
  const tile = el(file.id ? 'button' : 'div', 'stage stage--sent');
  if (file.id) {
    tile.type = 'button';
    tile.dataset.file = file.id;
    tile.setAttribute('aria-label', t('chat.openNamed', { name }));
  }
  tile.title = name;

  const local = file.preview || file.thumb;
  if (!isImage && !isPdf && !local) {
    fileFace(tile, name);
    return tile;
  }
  tile.classList.add('stage--media');
  const img = el('img', 'stage__img');
  img.alt = name;
  img.loading = 'lazy';
  img.decoding = 'async';
  if (local) img.src = local;
  else if (file.id) {
    img.src = `/api/attachments/${encodeURIComponent(file.id)}/thumb`;
    // Sent before small copies were kept: a picture falls back to itself, a
    // PDF to its name. Either way the tile never shows a broken image.
    img.addEventListener('error', function fallback() {
      if (isImage && !img.dataset.full) {
        img.dataset.full = '1';
        img.src = `/api/attachments/${encodeURIComponent(file.id)}`;
      } else {
        img.removeEventListener('error', fallback);
        fileFace(tile, name);
      }
    });
  } else {
    fileFace(tile, name);
    return tile;
  }
  tile.append(img);
  return tile;
}

/**
 * A document the assistant made.
 *
 * Deliberately not a line of prose saying a file was written. A file people can
 * see the size of, open, and download is the difference between "here is your
 * quotation" and a paragraph claiming there is one — and the two buttons are the
 * two things anybody does next.
 */
/** The frame's drawing, when the whole widget is one `<svg>` — or null. */
function soleDrawing(body) {
  const only = body.children.length === 1 ? body.firstElementChild : null;
  return only && only.tagName.toLowerCase() === 'svg' ? only : null;
}

/**
 * Fit a drawing to its frame: large, clear, centred both ways (owner,
 * 2026-10-25, screenshot 6).
 *
 * A model draws on a canvas it picked — 640×360 — and fills part of it, so a
 * frame fitted to the canvas shows the drawing in a corner over an empty band.
 * What was actually drawn is measured (`getBBox`), the view is set to that with
 * a little margin, and the drawing is scaled to the reply's width — up to twice
 * its own size, so three boxes do not become a poster — and no taller than
 * most of the window. `meet`, the default, keeps the proportions and centres
 * whatever room is left. Measured once: a second fit keeps the first view.
 *
 * A diagram the server laid out passes `readableScale` (from its widget, which
 * the server sets): its height cap never shrinks its titles under 11 px — past
 * that it stands taller, and the conversation scrolls (drawing-fit.js). Nor does its width: too
 * wide for the column at 11 px, it is shown at that size and its frame scrolls sideways — the
 * width it needs is returned (0 when it fits), for widgetFrame to widen the frame.
 */
function fitDrawing(svg, readableScale) {
  const view = svg.ownerDocument.defaultView;
  if (!svg.dataset.fitted) {
    let box = null;
    try {
      box = svg.getBBox();
    } catch {
      /* not rendered: keep the view it came with */
    }
    /*
     * Pixels per unit of the drawing, as it was shown before this — so a
     * drawing in small units (`viewBox="0 0 100 50"`, or a `width="700"` over
     * it) keeps the size it was drawn at rather than shrinking to a hundred
     * pixels (code review, 2026-10-25).
     */
    const shownWidth = svg.getBoundingClientRect().width;
    const viewWidth = svg.viewBox?.baseVal?.width;
    const unit = viewWidth > 0 && shownWidth > 0 ? shownWidth / viewWidth : 1;
    let natural = 0;
    if (box && box.width > 1 && box.height > 1) {
      // A laid-out diagram brings its own canvas and margin: padded again, a wide one stood in
      // bands of 65 units above and below (fix round 4, seen in the browser).
      const pad = isReadableScale(readableScale) ? 0 : Math.max(8 / unit, Math.max(box.width, box.height) * 0.03);
      const parts = [box.x - pad, box.y - pad, box.width + pad * 2, box.height + pad * 2];
      svg.setAttribute('viewBox', parts.map((n) => Math.round(n * 100) / 100).join(' '));
      natural = parts[2] * unit;
    } else if (!svg.getAttribute('viewBox')) {
      // Nothing to measure, and no view: the size it was given becomes one, so it can scale.
      const w = parseFloat(svg.getAttribute('width') || '');
      const h = parseFloat(svg.getAttribute('height') || '');
      if (w > 0 && h > 0) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      natural = w || 0;
    } else {
      natural = (svg.viewBox?.baseVal?.width || 0) * unit;
    }
    svg.removeAttribute('width');
    svg.removeAttribute('height');
    svg.dataset.fitWidth = natural > 0 ? `min(100%, ${Math.round(natural * DRAWING_FIT.widen)}px)` : '100%';
    svg.style.height = 'auto';
    svg.dataset.fitted = '1';
  }
  // Measured at the column's width each time, so a window grown wide enough lets it fit again.
  svg.style.width = svg.dataset.fitWidth || '100%';
  svg.style.maxWidth = '';
  const box = svg.viewBox?.baseVal;
  const wide = readableWidth({ viewWidth: box?.width, shownWidth: svg.getBoundingClientRect().width, readableScale });
  if (wide) {
    svg.style.width = `${wide}px`;
    svg.style.maxWidth = 'none';
  }
  // The page's window, not the frame's: see the note on the frame's style.
  const cap = drawingHeightCap({
    windowHeight: globalThis.innerHeight || view?.innerHeight || 800,
    viewWidth: box?.width,
    viewHeight: box?.height,
    shownWidth: wide || svg.getBoundingClientRect().width,
    readableScale,
  });
  svg.style.maxHeight = `${Math.round(cap)}px`;
  return wide;
}

/** The conversation's ground, which a drawing is shown and exported on. */
const groundColour = () => getComputedStyle(document.documentElement).getPropertyValue('--bg-elev').trim() || '#12161c';

/**
 * A drawing as a PNG: the fitted view, in the ink and type it was drawn in, on
 * the conversation's ground, `width` pixels across — large, so it stays sharp
 * when zoomed.
 *
 * **Never the drawing's own markup as a URL** (security review, 2026-10-25).
 * The markup is the model's; a `blob:` URL of it as `image/svg+xml` belongs to
 * this page's origin, and opened in a tab of its own ("Open image in new tab")
 * the browser runs it as a page here — an `onload` in it reading the session's
 * conversations, from a shared link too. So the SVG is only ever decoded inside
 * an `Image`, which runs and fetches nothing, under a URL that is taken back the
 * moment it is drawn; what anybody can reach is a PNG.
 *
 * The ink is written onto the copy: text drawn in `currentColor` was black in
 * an exported copy, on a dark ground — the copy and download buttons gave a
 * picture with its words missing.
 */
async function drawDiagram(svg, width = 2400) {
  const look = svg.ownerDocument.defaultView?.getComputedStyle(svg);
  const clone = /** @type {SVGSVGElement} */ (svg.cloneNode(true));
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.removeAttribute('style');
  const box = svg.viewBox?.baseVal;
  const rect = svg.getBoundingClientRect();
  const across = box?.width || rect.width || 720;
  const down = box?.height || rect.height || 360;
  // No larger than a phone's browser will draw: Safari refuses a canvas past
  // about 16.7 million pixels, and a tall diagram at 2400 across went over it.
  const fit = Math.min(1, Math.sqrt(16_000_000 / (width * ((width * down) / across))));
  const w = Math.max(1, Math.round(width * fit));
  const h = Math.max(1, Math.round((width * fit * down) / across));
  clone.setAttribute('width', String(w));
  clone.setAttribute('height', String(h));
  if (look) {
    clone.style.color = look.color;
    clone.style.fontFamily = look.fontFamily;
    clone.style.fontSize = look.fontSize;
  }
  const url = URL.createObjectURL(new Blob([new globalThis.XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = groundColour();
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return await new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no image'))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Each drawing's picture for the lightbox, made once. */
const DIAGRAMS = new WeakMap();

/**
 * A drawing's PNG lives at a blob: URL for as long as the drawing does (PERF-024):
 * once the chat that held it is gone and the drawing collected, the URL is let go
 * too, instead of keeping a picture of up to 16 MP alive for the rest of the tab.
 */
const DIAGRAM_URLS = new FinalizationRegistry((url) => URL.revokeObjectURL(url));

/** A drawing as a picture the lightbox can show — a PNG; see `drawDiagram`. */
function diagramPicture(widget, svg) {
  if (!DIAGRAMS.has(svg)) {
    const made = drawDiagram(svg).then((blob) => {
      const src = URL.createObjectURL(blob);
      DIAGRAM_URLS.register(svg, src);
      return {
        id: '',
        src,
        name: fileNameFrom(widget.title, 'png'),
        label: widget.title || t('chat.diagram'),
        ground: groundColour(),
        png: async () => blob,
      };
    });
    // A drawing that failed to draw is tried again on the next click.
    made.catch(() => DIAGRAMS.delete(svg));
    DIAGRAMS.set(svg, made);
  }
  return DIAGRAMS.get(svg);
}

/**
 * A widget, drawn in the transcript.
 *
 * **In an iframe, and that is not optional.** This is markup a model wrote, and
 * putting it in the page directly would give it the same origin as the session —
 * one `<img onerror>` away from reading the conversation or the cookie. Sandboxed
 * with `allow-scripts` withheld, it can draw and nothing else, which is the
 * whole job. The same reasoning as the artifact frame in viewer.js, one step
 * stricter because a widget never needs to run anything. (`allow-same-origin`
 * is granted, for this page's own code to measure and listen — see below; with
 * no scripting inside, it gives the markup nothing.)
 *
 * `srcdoc` rather than a URL, because the markup lives in the tool result rather
 * than in a file with an id to fetch.
 *
 * The height comes from the content: an iframe defaults to 150px and would crop
 * most diagrams, so this page measures the drawing once it has loaded (`fit`,
 * through `contentDocument`) and sizes the frame to it — and if it cannot, the
 * CSS floor keeps the picture visible rather than clipped to nothing.
 */
export function widgetFrame(widget) {
  const host = document.createElement('figure');
  host.className = 'widget';

  const caption = document.createElement('figcaption');
  caption.className = 'widget__caption';
  caption.textContent = widget.title || t('chat.diagram');

  const frame = document.createElement('iframe');
  frame.className = 'widget__frame';
  frame.title = widget.title || t('chat.diagram');
  // A diagram the server laid out stands as tall as its readable size needs, and the
  // conversation scrolls past it (fix round 3); capped, its frame cut it off with no bar to show
  // it. Every other widget keeps the CSS cap.
  const readable = isReadableScale(widget.readableScale);
  if (readable) frame.style.maxHeight = 'none';
  /*
   * Too wide to read in the column, a laid-out diagram is shown at its 11 px size and scrolls
   * sideways (fix round 4: a 2,160-wide drawing showed its titles at 4.6 px). The scroller is
   * this page's, so the bar is a real one and the keyboard reaches it; it takes focus only while
   * there is something to scroll.
   */
  const scroller = readable ? document.createElement('div') : null;
  // Where scrollbars overlay, a clipped box at the edge was the only sign the drawing goes on
  // (fix round 5): the side that still has drawing beyond it fades out, until scrolled to its end.
  const edges = () => {
    if (!scroller) return;
    const rest = scroller.scrollWidth - scroller.clientWidth;
    scroller.classList.toggle('widget__scroll--before', rest > 1 && scroller.scrollLeft > 1);
    scroller.classList.toggle('widget__scroll--after', rest > 1 && scroller.scrollLeft < rest - 1);
  };
  if (scroller) {
    scroller.className = 'widget__scroll';
    scroller.append(frame);
    scroller.addEventListener('scroll', edges, { passive: true });
  }
  /**
   * No `allow-scripts`: a widget is a finished picture. Anything that needs to
   * run is a `create_file` artifact, which has its own frame and its own warning.
   *
   * `allow-same-origin` is here only so this page can measure the drawing and
   * size the frame to it — without it the frame gets an opaque origin and its
   * height is unreadable, which is why every widget used to be exactly 340px
   * whether it held a four-bar chart or a thirty-row table. It grants nothing to
   * the markup: with scripts still forbidden, there is nothing inside to use it.
   */
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('loading', 'lazy');

  /**
   * Fit the frame to the picture.
   *
   * Measured after load rather than guessed: a chart and a table want very
   * different heights, and a fixed one is wrong for both — empty space under the
   * small one, a scrollbar through the middle of the large one. The CSS keeps a
   * max-height, so something genuinely enormous still scrolls instead of pushing
   * the conversation off the screen.
   */
  const fit = () => {
    try {
      const body = frame.contentDocument?.body;
      if (!body) return;
      const drawing = soleDrawing(body);
      // Measured at the column's own width: a frame widened before would hide that it fits now.
      if (scroller) frame.style.width = '';
      const wide = drawing ? fitDrawing(drawing, widget.readableScale) : 0;
      if (scroller) {
        // The body's 12 px padding each side, round the drawing's own width.
        frame.style.width = wide ? `${wide + 24}px` : '';
        // Focusable, and named, only while there is width to scroll through.
        if (wide && scroller.scrollWidth > scroller.clientWidth + 1) {
          scroller.tabIndex = 0;
          scroller.setAttribute('role', 'region');
          scroller.setAttribute('aria-label', t('chat.diagramScroll', { name: widget.title || t('chat.diagram') }));
        } else {
          scroller.removeAttribute('tabindex');
          scroller.removeAttribute('role');
          scroller.removeAttribute('aria-label');
        }
        edges();
      }
      const height = Math.ceil(Math.max(body.scrollHeight, body.getBoundingClientRect().height));
      if (height > 0) frame.style.height = `${height}px`;
    } catch {
      // Cross-origin or detached: leave the CSS height, which still works.
    }
  };
  frame.addEventListener('load', fit);
  /*
   * Clicking the drawing opens it full screen, to zoom into, copy or download
   * (owner, 2026-10-25). The listener is this page's, on a document it may
   * reach because of `allow-same-origin` — the markup inside still runs nothing.
   */
  frame.addEventListener('load', () => {
    const doc = frame.contentDocument;
    const drawing = doc?.body ? soleDrawing(doc.body) : null;
    if (!drawing) return;
    drawing.addEventListener('click', () => {
      diagramPicture(widget, drawing)
        .then((picture) => openGallery([picture], 0, frame))
        .catch(() => toast(t('media.downloadFailed'), 'error'));
    });
  });
  // A drawing as wide as the reply grows taller when the reply widens (a
  // sidebar closed, a window resized), so its frame is measured again — on a
  // change of width only, or setting the height would set this off again.
  if (typeof ResizeObserver === 'function') {
    let width = 0;
    new ResizeObserver(([entry]) => {
      const now = Math.round(entry.contentRect.width);
      if (!now || now === width) return;
      width = now;
      fit();
    }).observe(scroller || frame);
  }

  /**
   * The same colour scheme inside the frame as outside it.
   *
   * A frame whose document uses a different scheme from the page is painted on
   * an **opaque** canvas — white, for a light-scheme document in a dark page.
   * The frame declared none, so every chart and diagram sat on a white slab
   * with light text on it, legible only by selecting it. Declared to match, the
   * canvas stays transparent and the picture sits on the conversation.
   */
  const scheme = usedScheme();
  frame.style.colorScheme = scheme;
  const ink = scheme === 'light' ? '#1d2733' : '#c8d3de';
  const rule = scheme === 'light' ? '#d5dde5' : '#2a3642';
  /*
   * A drawing made for the other canvas gets that canvas (owner, 2026-11-11: dark grey
   * text, drawn for paper, vanished on the dark theme). The server reads which one it was
   * drawn for from its colours (widgetCheck.js); one it could not tell sits on the page.
   */
  const paper = widget.canvas && widget.canvas !== scheme ? (widget.canvas === 'light' ? '#ffffff' : '#0f1720') : '';

  // A document rather than a fragment, so the picture is not styled by this page
  // and cannot reach out of its box.
  /**
   * Nothing in a widget may reach the network.
   *
   * The sandbox stops the markup *running* anything, and that was read as the
   * whole story. It is not: a picture needs no script to phone home. The model
   * writes this markup, and `<img src="https://somewhere/?id=…">` fires the
   * moment the frame renders — confirming delivery and handing a third party an
   * IP address, a user-agent and a timestamp, from an app whose entire promise
   * is that your things stay on your machine. A model can be talked into
   * emitting that by a page it read a moment earlier.
   *
   * A widget is a finished picture drawn from what the model already knows, so
   * it has nothing legitimate to fetch. `default-src 'none'` says exactly that,
   * and inline styles are re-permitted because the block below is one.
   *
   * In the document rather than as the frame's `csp` attribute: that attribute
   * is not in Safari or Firefox, and this has to hold everywhere.
   */
  frame.srcdoc =
    '<!doctype html><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" ' +
    "content=\"default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:\">" +
    '<style>' +
    `:root{color-scheme:${scheme}}` +
    'html,body{margin:0;padding:0;background:transparent;' +
    `font:13px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;color:${ink}}` +
    // No scrollbar inside a picture: the drawing is scaled to fit instead, and
    // anything genuinely taller scrolls without a bar drawn through it.
    'html{scrollbar-width:none}html::-webkit-scrollbar{display:none}' +
    // No height cap in `vh` here: inside a frame that is the frame's own
    // height, so a 340px frame capped the drawing at 218px and was then
    // measured down to it — the small diagram over an empty band (owner,
    // 2026-10-25). `fitDrawing` caps it against the page's window instead.
    // Anything narrower than the frame — a table, a fixed-width card — sits
    // in its middle.
    'body{padding:12px}body>*{margin-left:auto;margin-right:auto;max-width:100%}' +
    (paper ? `body{background:${paper};border-radius:10px}` : '') +
    'svg{max-width:100%;height:auto;display:block;margin:0 auto}body>svg:only-child{cursor:zoom-in}' +
    `table{border-collapse:collapse;font-size:12px}td,th{border:1px solid ${rule};padding:4px 8px}` +
    `a{color:${scheme === 'light' ? '#1b6fc4' : '#7cc7ff'}}` +
    '</style>' +
    `<body>${widget.markup}</body>`;

  host.append(caption, scroller || frame);
  // Copy and download, when there is a drawing to take. A fragment of HTML
  // has no single picture to hand over, so it gets none.
  if (/^\s*<svg[\s>]/i.test(String(widget.markup || ''))) {
    host.append(
      mediaTools({
        name: fileNameFrom(widget.title, 'png'),
        blob: () => {
          // In its ink, on its ground — see `drawDiagram`.
          const svg = frame.contentDocument?.querySelector('svg');
          if (svg) return drawDiagram(svg, Math.max(1200, (svg.viewBox?.baseVal?.width || 0) * 2));
          const parsed = new globalThis.DOMParser().parseFromString(widget.markup, 'image/svg+xml').documentElement;
          return svgToPng(/** @type {SVGSVGElement} */ (/** @type {unknown} */ (parsed)));
        },
      }),
    );
  }
  return host;
}

/** Which scheme the page is actually drawn in right now: 'dark' or 'light'. */
function usedScheme() {
  const chosen = document.documentElement.dataset.theme;
  if (chosen === 'dark' || chosen === 'light') return chosen;
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/**
 * A chart from the `chart` tool is drawn in the page, interactive; anything
 * else, or a chart whose markup does not survive cleaning, is the sandboxed
 * picture.
 *
 * `toolName` catches the charts drawn before they carried their numbers: the
 * markup is still this app's own drawing, so it goes in the page too — as a
 * picture without the hover, rather than in a frame.
 */
export function widgetNode(widget, toolName = null) {
  const rich = richWidget(widget);
  if (rich) return rich;
  const ours = widget?.kind === 'chart' || toolName === 'chart';
  return (ours && chartFigure(widget)) || widgetFrame(widget);
}

/**
 * Whether a result carries something to draw. A map, a gallery or a card has
 * no markup — it is drawn from its data — so `markup` alone is not the test.
 */
const drawable = (widget) =>
  // A drawing held back for its redraw waits for its turn to end (settleHeldDrawings).
  !!(widget && !widget.held && (widget.markup || ['map', 'images', 'card', 'connectors'].includes(widget.kind) || (widget.kind === 'market' && Array.isArray(widget.rows) && widget.rows.length > 0)));

/**
 * When a scheduled run fires next, in the zone it was set in.
 *
 * The zone is the task's, not the browser's: somebody who set a 07:30 summary
 * from Hanoi and opens the conversation from a hotel in Tokyo should still read
 * "07:30", because 07:30 Hanoi is when it will arrive.
 */
function nextRunText(iso, tz) {
  const when = new Date(iso);
  if (!iso || !Number.isFinite(when.getTime())) return '';
  /** @type {Intl.DateTimeFormatOptions} */
  const options = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
  try {
    return when.toLocaleString(currentLanguage(), tz ? { ...options, timeZone: tz } : options);
  } catch {
    // A zone name this browser does not know. Its own clock is the honest fallback.
    return when.toLocaleString(currentLanguage(), options);
  }
}

/**
 * Standing work, set up in this conversation — or found already set up.
 *
 * A schedule used to come back as one sentence in the transcript: correct, gone
 * as soon as it scrolled away, and with no way from there to the thing itself.
 * Adjusting the time meant finding the Scheduled shelf, finding the row, and
 * opening it. This says the same facts at a glance — how often, which zone,
 * when next — and ends in a pill that opens it, which is where changing it
 * happens.
 *
 * `existing` is the duplicate case. The model was asked for something already
 * set up and is about to ask what to do; this card is what it is asking about,
 * so the heading says "already set up" rather than claiming it was just made.
 *
 * The pill carries the kind and id and nothing else: one delegated listener on
 * the transcript opens it, the same way file cards open, so a transcript of a
 * hundred turns does not hold a hundred handlers.
 */
/** Line icons for the card's rows — fixed markup, never built from data. */
const SCHED_ICON = {
  task: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9 2.5h6"/></svg>',
  workflow: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3.5" width="7" height="6" rx="1.5"/><rect x="14" y="14.5" width="7" height="6" rx="1.5"/><path d="M6.5 9.5v3.5a2 2 0 0 0 2 2H14"/></svg>',
  clock: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
  next: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v4h-4"/></svg>',
  end: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>',
  steps: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/></svg>',
};

/**
 * What the work will do, as the card's closing section.
 *
 * A task's instructions read better as points when they already are points —
 * lines of their own, or a handful of sentences — and as a paragraph when
 * they are one long thought. A workflow's steps are points by nature.
 */
function scheduleContent(schedule) {
  let points = [];
  if (Array.isArray(schedule.stepList)) points = schedule.stepList.filter(Boolean);
  else if (schedule.prompt) {
    const text = String(schedule.prompt).trim();
    const lines = text.split(/\n+/).map((s) => s.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean);
    const sentences = text.split(/(?<=[.!?;])\s+/).map((s) => s.trim()).filter(Boolean);
    if (lines.length > 1) points = lines;
    else if (sentences.length > 1 && sentences.length <= 8) points = sentences;
    else points = [text];
  }
  if (!points.length) return null;

  const section = el('div', 'schedcard__content');
  const label = el('div', 'schedcard__label');
  label.textContent = t(schedule.kind === 'workflow' ? 'sched.stepsHeading' : 'sched.contentHeading');
  section.append(label);
  if (points.length === 1 && schedule.kind !== 'workflow') {
    const p = el('p', 'schedcard__para');
    p.textContent = points[0];
    section.append(p);
  } else {
    const list = el(schedule.kind === 'workflow' ? 'ol' : 'ul', 'schedcard__points');
    for (const point of points) {
      const li = el('li');
      li.textContent = point;
      list.append(li);
    }
    section.append(list);
  }
  return section;
}

/**
 * The confirmation, laid out the way people now expect one: a heading, then a
 * card with the name and whether it is on, its time, how often and in which
 * zone, when it runs next, and what it will do — and under the card a round
 * pill that opens it in the panel beside the conversation to adjust.
 */
export function scheduleCard(schedule) {
  const wrap = el('div', `schedcard${schedule.existing ? ' schedcard--existing' : ''}`);
  wrap.dataset.scheduleKind = schedule.kind;
  wrap.dataset.scheduleId = schedule.id;

  const heading = el('div', 'schedcard__heading');
  const mark = el('span', 'schedcard__mark');
  mark.setAttribute('aria-hidden', 'true');
  mark.textContent = schedule.existing ? '!' : '✓';
  const headingText = el('span');
  headingText.textContent = t(
    schedule.existing
      ? 'sched.alreadyThere'
      : schedule.kind === 'workflow'
        ? 'sched.createdWorkflow'
        : 'sched.createdTask',
  );
  heading.append(mark, headingText);

  // How often. A cron of null means two different things depending on the
  // kind: a task with a next run and no cron fires once; with neither, it — or
  // a workflow — waits for somebody to press Run.
  const often = schedule.cron
    ? repeatsAs(schedule)
    : schedule.nextRunAt
      ? t('sched.once')
      : t('freq.manualOnly');
  const parts = cronParts(schedule.cron);

  const card = el('div', 'schedcard__box');

  const top = el('div', 'schedcard__top');
  const icon = el('span', 'schedcard__icon', SCHED_ICON[schedule.kind === 'workflow' ? 'workflow' : 'task']);
  icon.setAttribute('aria-hidden', 'true');
  const who = el('div', 'schedcard__who');
  const name = el('div', 'schedcard__name');
  name.textContent = schedule.title;
  const sub = el('div', 'schedcard__sub');
  sub.textContent = [
    t(schedule.enabled ? 'sched.on' : 'proj.taskPaused'),
    schedule.cron ? t(`sched.repeat.${parts.frequency}`) : often,
  ].join(' · ');
  who.append(name, sub);
  const state = el('span', `schedcard__state${schedule.enabled ? '' : ' is-off'}`);
  state.textContent = t(schedule.enabled ? 'pages.tasks.active' : 'pages.tasks.paused');
  top.append(icon, who, state);
  card.append(top);

  const rows = el('ul', 'schedcard__rows');
  const row = (iconKey, text, strong = false) => {
    if (!text) return;
    const li = el('li');
    li.append(el('span', 'schedcard__ri', SCHED_ICON[iconKey]));
    const span = el(strong ? 'strong' : 'span');
    span.textContent = text;
    li.append(span);
    rows.append(li);
  };
  if (schedule.cron) {
    // The times it runs at, or — for an interval, which has none — the interval.
    row('clock', ['minutes', 'hours', 'hourly'].includes(parts.frequency) ? often : parts.times.join(', '), true);
  }
  row('calendar', [often, schedule.tz ? t('sched.inZone', { tz: schedule.tz }) : t('sched.serverTime')].join(' · '));
  if (schedule.nextRunAt) row('next', t('sched.next', { when: nextRunText(schedule.nextRunAt, schedule.tz) }));
  if (schedule.endsOn) {
    // A calendar date, read as one: formatted in UTC so no zone shifts the day.
    const [y, m, d] = String(schedule.endsOn).split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(currentLanguage(), { timeZone: 'UTC', dateStyle: 'medium' });
    row('end', t('sched.endsOn', { date }));
  }
  if (schedule.kind === 'workflow' && schedule.steps && !schedule.stepList) row('steps', t('sched.stepCount', { n: schedule.steps }));
  if (rows.children.length) card.append(rows);

  const content = scheduleContent(schedule);
  if (content) card.append(content);

  // The one control. Blue for when, plain for what — it reads as a summary and
  // opens the panel where every part of it can be changed.
  const next = schedule.nextRunAt ? nextRunText(schedule.nextRunAt, schedule.tz) : '';
  const pill = el('button', 'schedcard__pill');
  pill.type = 'button';
  pill.dataset.scheduleKind = schedule.kind;
  pill.dataset.scheduleId = schedule.id;
  const when = el('span', 'schedcard__when');
  when.textContent = [often, next ? t('sched.next', { when: next }) : null].filter(Boolean).join(' · ');
  const what = el('span', 'schedcard__what');
  what.textContent = schedule.title;
  pill.append(when, document.createTextNode(' · '), what);
  pill.title = t('sched.open');

  wrap.append(heading, card, pill);
  return wrap;
}

/**
 * One card per schedule in a turn, however many times the model touched it.
 *
 * A turn that creates a workflow and then updates it twice would otherwise show
 * three cards for the one thing, two of them already out of date. The newest
 * replaces the older, the same rule the file cards follow.
 */
function placeScheduleCard(body, schedule) {
  const card = scheduleCard(schedule);
  const existing = [...body.querySelectorAll('.schedcard')].find(
    (node) => node.dataset.scheduleKind === schedule.kind && node.dataset.scheduleId === schedule.id,
  );
  if (existing) existing.replaceWith(card);
  else body.append(card);
}

export function fileCard(file) {
  const card = el('div', 'filecard');
  card.dataset.file = file.id;

  const icon = el('span', 'filecard__icon');
  icon.textContent = extensionBadge(file.name);

  const body = el('div', 'filecard__body');
  const name = el('span', 'filecard__name');
  name.textContent = file.name;
  const meta = el('span', 'filecard__meta');
  meta.textContent = [fileNoun(extensionBadge(file.name).toLowerCase()), humanSize(file.bytes || 0)]
    .filter(Boolean)
    .join(' · ');
  body.append(name, meta);

  const open = el('button', 'btn btn--ghost filecard__btn');
  open.type = 'button';
  open.dataset.file = file.id;
  open.textContent = t('chat.open');

  const download = el('a', 'btn btn--ghost filecard__btn');
  // The version marker only changes when the file is rewritten; without it a
  // browser holding the immutable first version would download that forever.
  download.href = `/api/attachments/${file.id}?download=1${file.version ? `&v=${file.version}` : ''}`;
  download.setAttribute('download', file.name);
  download.textContent = t('chat.download');

  card.append(icon, body, open, download, shareButton(file, card));
  return card;
}

/**
 * Share by link: press once to publish and copy the link, and a row appears
 * with the link and a way to take it back. The link is the same every time it
 * is asked for, so pressing again never breaks one already sent round.
 */
function shareButton(file, card) {
  const button = el('button', 'btn btn--ghost filecard__btn');
  button.type = 'button';
  button.dataset.noOpen = '';
  button.textContent = t('share.button');

  const showRow = (path) => {
    card.querySelector('.filecard__share')?.remove();
    const row = el('div', 'filecard__share');
    row.dataset.noOpen = '';
    const url = `${location.origin}${path}`;
    const field = el('input', 'filecard__link');
    field.type = 'text';
    field.readOnly = true;
    field.value = url;
    field.setAttribute('aria-label', t('share.linkLabel'));
    field.addEventListener('focus', () => field.select());
    const copy = el('button', 'btn btn--ghost filecard__btn');
    copy.type = 'button';
    copy.textContent = t('share.copy');
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(url);
        copy.textContent = t('share.copied');
      } catch {
        field.select();
      }
    });
    const stop = el('button', 'btn btn--ghost filecard__btn');
    stop.type = 'button';
    stop.textContent = t('share.stop');
    stop.addEventListener('click', async () => {
      stop.disabled = true;
      try {
        await api.unshareFile(file.id);
        row.remove();
        button.textContent = t('share.button');
      } catch (err) {
        stop.disabled = false;
        row.append(el('span', 'filecard__share-error', escapeHtml(err.message)));
      }
    });
    row.append(el('span', 'filecard__share-note', escapeHtml(t('share.note'))), field, copy, stop);
    card.append(row);
  };

  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const { path } = await api.shareFile(file.id);
      showRow(path);
      button.textContent = t('share.shared');
      try {
        await navigator.clipboard.writeText(`${location.origin}${path}`);
      } catch {
        /* the link is on screen to copy by hand */
      }
    } catch (err) {
      button.textContent = t('share.failed');
      button.title = err.message;
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

/** The picture behind each shown image a reply made, for the lightbox. */
const MADE = new WeakMap();

/**
 * A file the assistant made, placed in the transcript — replacing the card for
 * the same id, so a document edited three times is one card, not four.
 *
 * A picture is also *shown*: a generated image behind an "Open" button is a
 * picture nobody sees until they go looking. It sits above its card, with the
 * corner buttons to copy or download it.
 */
function placeFile(body, file) {
  if (file.id && file.name) FILE_NAMES.set(file.id, file.name);
  const card = fileCard(file);
  const existing = [...body.querySelectorAll('.filecard')].find((node) => node.dataset.file === file.id);
  if (existing) existing.replaceWith(card);
  else {
    /*
     * Every step is a block of its own, so a file rewritten in the next step drew
     * a second card under the first (owner, 2026-11-04, screenshot 2): two cards
     * for one file, the first already out of date. Within a turn it stands once,
     * at the latest write; an earlier turn keeps its card as the record it is.
     */
    for (let block = body.closest('.msg')?.previousElementSibling; block?.classList.contains('msg--assistant'); block = block.previousElementSibling) {
      block.querySelector(`.filecard[data-file="${window.CSS.escape(String(file.id))}"]`)?.remove();
    }
    body.append(card);
  }

  if (!/^image\//i.test(file.mime || '') || /svg/i.test(file.mime || '')) return;
  const src = `/api/attachments/${file.id}${file.version ? `?v=${file.version}` : ''}`;
  const figure = el('figure', 'media');
  figure.dataset.media = file.id;
  const open = el('button', 'media__open');
  open.type = 'button';
  // Full screen — to zoom, copy or download — rather than the side panel, which
  // is still the card's Open button (owner, 2026-10-25). Pages through every
  // picture this step of the reply made.
  open.dataset.pic = file.id;
  open.title = t('gallery.open', { name: file.name || '' });
  MADE.set(figure, { id: file.id, src, name: file.name || fileNameFrom('image', 'png'), label: file.name || '' });
  registerPictures(body, () => [...body.querySelectorAll(':scope > figure.media')].map((node) => MADE.get(node)).filter(Boolean));
  const img = el('img');
  img.src = src;
  img.alt = file.name || '';
  img.loading = 'lazy';
  open.append(img);
  figure.append(
    open,
    mediaTools({
      name: file.name || fileNameFrom('image', 'png'),
      blob: () => imageUrlToPng(src),
    }),
  );
  const shown = [...body.querySelectorAll('figure.media')].find((node) => node.dataset.media === file.id);
  if (shown) shown.replaceWith(figure);
  else card.before(figure);
}

/**
 * The copy button, in the one shape both sides of the conversation use.
 *
 * Written once rather than twice: what you press to take a message away should
 * not depend on who wrote it, and two copies of the same markup drift.
 */
export function copyButton() {
  return (
    `<button class="msg__action" type="button" data-act="copy" title="${escapeHtml(t('chat.copy'))}" aria-label="${escapeHtml(t('chat.copy'))}">` +
    '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6">' +
    '<rect x="7" y="7" width="9.5" height="9.5" rx="2" /><path d="M13 4.5H5.5A1.5 1.5 0 0 0 4 6v7.5" />' +
    '</svg></button>'
  );
}

/** Report a problem with an answer — a thumb down, opening answer-feedback.js. */
function feedbackButton() {
  return (
    `<button class="msg__action msg__action--feedback" type="button" data-act="feedback" aria-pressed="false" title="${escapeHtml(t('answerFeedback.button'))}" aria-label="${escapeHtml(t('answerFeedback.button'))}">` +
    '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M6.5 11.5V3.5H4.2A1.2 1.2 0 0 0 3 4.7v5.6a1.2 1.2 0 0 0 1.2 1.2Z" />' +
    '<path d="M6.5 11.5 9.4 17a1.8 1.8 0 0 0 2.4-1.9l-.5-2.9h3.6a1.8 1.8 0 0 0 1.8-2.1l-.9-5a1.8 1.8 0 0 0-1.8-1.6H6.5" />' +
    '</svg></button>'
  );
}

/**
 * A web address, as written, with the punctuation that ends a sentence left
 * outside it. `http` and `https` only — a `javascript:` or `data:` URL typed
 * into the composer stays what it is, words, rather than becoming something
 * that can be pressed.
 */
const URL_IN_TEXT = /https?:\/\/[^\s<>()[\]]+[^\s<>()[\].,;:!?'"]/g;

/**
 * What you typed, with its links pressable.
 *
 * A pasted URL sat in the bubble as plain text — you could see it, select it
 * and copy it, but not open it, which is the one thing a link is for. The
 * commonest shape of message in this app is an address plus a sentence about
 * what to do with it, so that was a dead end on most turns.
 *
 * Built as DOM nodes and never as `innerHTML`. This is text a person typed,
 * and the only way to be certain it is never parsed as markup is to hand the
 * browser text nodes. The regex picks out the addresses; every character
 * between them stays exactly as written.
 */
export function withLinks(text) {
  const frag = document.createDocumentFragment();
  const source = String(text);
  let last = 0;
  for (const match of source.matchAll(URL_IN_TEXT)) {
    const at = match.index ?? 0;
    if (at > last) frag.append(document.createTextNode(source.slice(last, at)));
    const link = document.createElement('a');
    link.href = match[0];
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = match[0];
    frag.append(link);
    last = at + match[0].length;
  }
  if (last < source.length) frag.append(document.createTextNode(source.slice(last)));
  return frag;
}

/**
 * When a message was sent, or a reply finished, in the device's own time.
 *
 * No time zone is named, so the browser uses the one the device is set to —
 * a phone in Hanoi shows Hanoi time and the same conversation opened in New
 * York shows New York time, and a device that changes zone follows it. The
 * full date with seconds and the zone's name are on the tooltip.
 */
export function timeStamp(at) {
  const date = at instanceof Date ? at : new Date(at);
  if (!at || Number.isNaN(date.getTime())) return null;
  const node = el('time', 'msg__time');
  node.dateTime = date.toISOString();
  const locale = currentLanguage() === 'vi' ? 'vi-VN' : undefined;
  node.textContent = new Intl.DateTimeFormat(locale, {
    weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date);
  node.title = new Intl.DateTimeFormat(locale, {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'long',
  }).format(date);
  return node;
}

/**
 * A long message: its first eight lines, and a button for the rest (owner,
 * 2026-11-04, after Claude's).
 *
 * Measured rather than counted from the characters: whether something is more
 * than eight lines depends on how wide the bubble is, and that changes with the
 * window and the panels beside it. So one observer watches them all, and answers
 * again whenever a bubble's size changes — which includes the moment one arrives
 * in the page, since a bubble is built before it is placed.
 *
 * All the words stay in the page, only clipped. Copying, editing and a screen
 * reader get the whole message, and so does anything reading `.bubble__text`.
 */
const BUBBLE_LINES = 8;
/** @type {ResizeObserver | null} */
let bubbleWatch = null;

function paintBubbleFold(body) {
  const more = body.nextElementSibling;
  if (!more?.classList.contains('bubble__more')) return;
  const style = getComputedStyle(body);
  const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.55;
  const long = body.scrollHeight > line * BUBBLE_LINES + 1;
  const open = more.getAttribute('aria-expanded') === 'true';
  more.hidden = !long;
  body.classList.toggle('is-faded', long && !open);
}

/** Put the words in a bubble, folded if they are long. The one way words get in there. */
export function fillBubble(bubble, text) {
  bubble.replaceChildren();
  if (!text) return;
  const body = el('div', 'bubble__text is-folded');
  // `textContent` still reads back the message exactly as typed — an anchor
  // contributes its own text — so copying and editing a bubble are unchanged.
  body.append(withLinks(text));

  const more = el('button', 'bubble__more');
  more.type = 'button';
  more.hidden = true;
  more.setAttribute('aria-expanded', 'false');
  more.textContent = t('queue.more');
  more.addEventListener('click', () => {
    const open = more.getAttribute('aria-expanded') !== 'true';
    more.setAttribute('aria-expanded', String(open));
    more.textContent = t(open ? 'queue.less' : 'queue.more');
    body.classList.toggle('is-folded', !open);
    paintBubbleFold(body);
    if (open) return;
    // Folding takes away what was above the button. Without this, the message
    // just read is left somewhere far above the screen.
    const edge = bubble.closest('.thread')?.getBoundingClientRect().top ?? 0;
    if (bubble.getBoundingClientRect().top < edge) bubble.scrollIntoView({ block: 'start' });
  });
  bubble.append(body, more);

  if (typeof ResizeObserver !== 'function') return;
  bubbleWatch ||= new ResizeObserver((entries) => {
    for (const { target } of entries) {
      // A bubble taken off the page answers once more on its way out. Done with it.
      if (target.isConnected) paintBubbleFold(target);
      else bubbleWatch.unobserve(target);
    }
  });
  bubbleWatch.observe(body);
}

/**
 * A scheduled run that checked and had nothing new (`no_update`, spec B.4): its prompt and
 * answer folded under one line, closed, so the conversation reads as the news it holds.
 */
export function quietRunFold() {
  const node = el('details', 'quietrun');
  const head = el('summary', 'quietrun__head');
  head.textContent = t('chat.quietRun');
  const body = el('div', 'quietrun__body');
  node.append(head, body);
  return { node, body };
}

/**
 * @param at  when it was sent; the time is shown beside its copy button.
 * @param skills  the skills picked for it in the + menu, said above the bubble
 *   so a reload shows what the answer was asked to follow.
 */
export function userMessage(text, files = [], id = null, at = null, skills = []) {
  const wrap = el('div', 'msg msg--user');
  if (id) wrap.dataset.messageId = id;
  const bubble = el('div', 'bubble');

  if (Array.isArray(skills) && skills.length) {
    const row = el('div', 'msg__skills');
    for (const name of skills) {
      const chip = el('span', 'skillchip skillchip--sent');
      chip.textContent = t('skill.chip', { name: String(name) });
      row.append(chip);
    }
    wrap.append(row);
  }


  fillBubble(bubble, text);

  // The files above the words, and outside them — see sentFiles.
  if (files.length) wrap.append(sentFiles(files));
  wrap.append(bubble);

  /**
   * Copy and edit, under the bubble and only while you are pointing at it.
   *
   * Always-visible controls on every turn would put two buttons beside every
   * line of a conversation, which is a lot of furniture for something used
   * rarely. They appear on hover, and on keyboard focus as well — otherwise
   * they would be reachable by tabbing to a control nobody can see.
   */
  const actions = el('div', 'msg__actions');
  actions.innerHTML =
    copyButton() +
    `<button class="msg__action" type="button" data-act="edit" title="${escapeHtml(t('chat.edit'))}" aria-label="${escapeHtml(t('chat.edit'))}">` +
    '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M13.5 2.9a1.9 1.9 0 0 1 2.7 2.7L7.8 14 4 15l1-3.8Z" />' +
    '</svg></button>';
  const when = timeStamp(at);
  if (when) actions.prepend(when);
  wrap.append(actions);

  return wrap;
}

/**
 * The newest web entry, the thread it is on and the block it is in, so the
 * next step's block can add to them rather than draw another beside them (see
 * `webCard`). Module-level because each step is a separate `assistantMessage`.
 * @type {{ card: any, run: HTMLElement, wrap: HTMLElement, body: HTMLElement } | null}
 */
let lastWebCard = null;

/**
 * The newest run of steps, and the block that last added to it — so the next
 * step's block carries the same card on, the way `lastWebCard` does for reads.
 *
 * Every model step is a block of its own, so a browsing session of eight
 * actions with a line of reasoning before each drew eight "Used the browser ·
 * 1 step" cards, each still spinning after the answer had arrived (owner,
 * 2026-10-07). The steps are one piece of work: they go in one card, and the
 * reasoning between them goes inside it, as a quiet row between the actions.
 * @type {{ group: any, wrap: HTMLElement, body: HTMLElement } | null}
 */
let lastStepRun = null;

/**
 * The shield under a reply, and what it opens: which provider it went to, what that
 * provider says it does with it, and how many of each kind of detail were hidden.
 * Made of counts and labels (dataRoute.js); nothing of the person's is in it.
 */
function routeButton(route, wrap) {
  const label = t('route.label');
  const who = answeredLines(route);
  const button = el('button', `msg__action route-btn${route.warn || who.switched ? ' is-warn' : ''}`);
  button.type = 'button';
  // Said before it is pressed, and to whoever cannot see a title (review m10).
  button.title = who.switched ? `${label} — ${who.lines[0]}` : label;
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-expanded', 'false');
  button.innerHTML =
    '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M10 2.6 4 4.8v4.7c0 3.7 2.5 6.5 6 7.9 3.5-1.4 6-4.2 6-7.9V4.8Z" /></svg>';
  button.addEventListener('click', () => {
    const open = wrap.querySelector(':scope > .route-note');
    if (open) {
      open.remove();
      button.setAttribute('aria-expanded', 'false');
      return;
    }
    const note = el('div', 'route-note');
    const line = (words, className = '') => {
      const p = el('p', className);
      p.textContent = words;
      note.append(p);
    };
    const provider = t(`cloak.provider.${route.provider}`);
    line(t('route.via', { model: route.model, provider: provider.startsWith('cloak.') ? route.provider : provider }), 'route-note__head');
    // Which model answered where a router or an alias was asked, that it was another than the one asked for, and who served it.
    who.lines.forEach((words, i) => line(words, who.switched && i === 0 ? 'route-note__warn' : ''));
    line(t(`route.tier.${route.tier}`), route.warn ? 'route-note__warn' : '');
    const kinds = Object.entries(route.masked || {});
    if (kinds.length) line(t('route.hidden', { list: kinds.map(([kind, n]) => `${t(`route.kind.${kind}`)} ×${n}`).join(', ') }));
    else line(t(route.masked ? 'route.hiddenNone' : 'route.notHidden'));
    const more = el('button', 'route-note__more');
    more.type = 'button';
    more.dataset.openSettings = 'cloak';
    more.textContent = t('route.more');
    note.append(more);
    button.closest('.msg__actions').after(note);
    button.setAttribute('aria-expanded', 'true');
  });
  return button;
}

/**
 * An assistant turn. Reasoning, tool calls and prose all land in one block so
 * the transcript reads as a single continuous action rather than a pile of
 * disconnected cards.
 */
export function assistantMessage() {
  // No "ASSISTANT" label. In a two-party conversation where one side is in a
  // bubble on the right and the other is not, saying which is which every turn
  // is a caption on an unambiguous picture — it adds a line of chrome to every
  // reply and tells nobody anything they did not already know.
  const wrap = el('div', 'msg msg--assistant');

  const body = el('div', 'msg__body');
  wrap.append(body);

  let thinkingBlock = null;
  let thinkingBody = null;
  /** Where this reply went (dataRoute.js), once the server has said. */
  let turnRoute = null;
  /** Settled since its last delta, so `finishThinking` has nothing to do. */
  let thinkingDone = false;
  /** The row inside a carried run of steps that holds this block's reasoning, while it is there. */
  let thoughtHost = null;
  /** The run that row is in — whose title says "Thinking…" while the reasoning arrives. */
  let parkedIn = null;
  let prose = null;
  let rawText = '';
  /** Whether a repaint is already scheduled for the next frame — see appendText. */
  let paintQueued = false;
  /** The reply as drawn and as copied: without a model's stray control tags (UX-017). */
  const paintProse = () => {
    if (!prose) return;
    // The checks' own lines are a note under the reply, and are not what is copied.
    const { body: shown, notes } = splitChecks(withoutStrayTags(rawText));
    RAW.set(wrap, shown);
    prose.innerHTML =
      renderMarkdown(shown) +
      (notes.length ? `<div class="qc-notes" role="note">${notes.map((note) => `<p class="qc-note">${escapeHtml(note)}</p>`).join('')}</div>` : '');
  };
  /**
   * Redrawing a saved turn rather than watching one. A step drawn now did not
   * start now, so it starts no clock: a run reloaded three minutes in must not
   * read "2s".
   */
  let hydrating = false;

  /**
   * A run of steps in one family, drawn as a single card.
   *
   * Held open while it is being added to, so you watch the work happen, and
   * collapsed the moment the run ends — at which point it is history, and eight
   * expanded browser actions between you and the answer are eight things to
   * scroll past. `closeGroup` (with `leaveRun` for a run carried in from the
   * block before) is what "the run ended" means: prose arriving, a tool that is
   * not a step of this family, or the turn finishing. The card's mark does not
   * wait for that — it follows its own steps (`paintGroupSummary`).
   */
  let group = null;

  /** Whatever run is open — steps or the web card — ends here. */
  function closeGroup() {
    closeSteps();
    closeWeb();
  }

  /**
   * The web, drawn as Claude draws it (owner, 2026-10-25, screenshot 3):
   * searching, reading a page, extracting, calling an API, reading a feed.
   *
   * Each search is a line — a globe, the query, "10 results" — with the sites
   * it found in a box under it that scrolls: each row its icon, its title, its
   * domain, pointing at the exact address used. A page read after a search is
   * the same row as its result, not a second one. Searches one after another
   * hang from one thread down the left (`.webrun`), so a run of six queries
   * reads as one piece of work. The raw JSON that used to fill these cards is
   * not something anybody reads; the tool's answer is still what the model got.
   *
   * One search, one line: a second query gets a line of its own rather than a
   * "· +1" on the first, which hid what was asked and mixed two lists into one.
   * `webs` holds every line of the current run, because two searches sent
   * together finish in either order and each must settle its own. The lists
   * stay open when the run ends, as Claude's do: each is a box a few rows tall,
   * not ten rows pushing the answer off the screen.
   */
  let web = null;
  /** @type {Set<any>} */
  const webs = new Set();

  function closeWeb() {
    for (const w of webs) {
      w.live = false;
      paintWeb(w);
    }
    webs.clear();
    web = null;
  }

  function paintWeb(w) {
    const working = w.live && w.pending > 0;
    const allFailed = !working && w.calls > 0 && w.failures === w.calls;
    // A globe once it is done — no tick — a ring while it works, a cross when it failed.
    const state = working ? 'pending' : allFailed ? 'failed' : 'done';
    if (w.mark.dataset.state !== state) {
      w.mark.innerHTML = working ? MARK_PENDING : allFailed ? '<span class="mark">✗</span>' : `<span class="mark mark--icon">${ICONS.globe}</span>`;
      w.mark.dataset.state = state;
    }
    // Still said, for a screen reader; printed only on a line that read pages,
    // where there is no query to stand in for it.
    w.title.textContent = t(w.searched ? (working ? 'web.searching' : 'web.searched') : working ? 'web.reading' : 'web.read');
    w.node.classList.toggle('web--search', w.searched);
    w.query.textContent = w.queryText;
    // Every row under the line counts: a search that found nothing followed by a
    // page read directly drew "0 results" over that very page (owner, 2026-11-04).
    const found = Math.max(w.hits, w.rows.size);
    // Nothing found because no engine could look is not the same as nothing there.
    const couldNotLook = w.searched && !working && !allFailed && !found && w.searchFailed != null;
    w.count.textContent = !w.searched || working || allFailed ? '' : couldNotLook ? t('web.searchDown') : t(found === 1 ? 'web.result' : 'web.results', { n: found });
    w.count.title = couldNotLook && w.searchFailed !== 'nothing' ? w.searchFailed : '';
    w.node.classList.toggle('web--error', allFailed);
    w.list.innerHTML = [...w.rows.values()].map((row) => webRowHtml(row)).join('');
    w.list.hidden = w.rows.size === 0;
  }

  /** The line this call belongs on: a search that follows a search starts a new one. */
  function webCard(isSearch) {
    if (web && !(isSearch && web.searched)) return web;
    /**
     * Carried over from the step before.
     *
     * Every saved step of a turn is drawn in a block of its own, so four page
     * reads in four steps drew four "Read the web" cards stacked one after
     * another. When this block has shown nothing yet and the one right before
     * it ended on the thread, the read joins its last line and a search hangs
     * a new line from the same thread — the same work, one piece. A reasoning
     * card or a line of reply between them is a real break.
     */
    const last = lastWebCard;
    const carried =
      !!last &&
      body.childElementCount === 0 &&
      last.wrap.nextElementSibling === wrap &&
      last.card.node.isConnected &&
      // Nothing drawn after the thread: in its own block, and in the block that
      // last joined it (which holds nothing of its own).
      last.run.parentElement?.lastElementChild === last.run &&
      (last.body === last.run.parentElement || last.body.childElementCount === 0);
    if (!web && carried && !(isSearch && last.card.searched)) {
      web = last.card;
      web.live = true;
      webs.add(web);
      // The chain continues from this block: the next step joins it here too.
      lastWebCard = { ...last, wrap, body };
      return web;
    }
    leaveRun();
    closeSteps();
    // The thread: the one this block's last line is on, while nothing has been
    // drawn after it — in this block, or in the block before when this one
    // carried it on and has drawn nothing of its own — else the one carried
    // over from the block before, else a new one.
    const mine = web?.node.parentElement;
    const onMine = !!mine?.isConnected && mine.parentElement?.lastElementChild === mine && (mine.parentElement === body || body.childElementCount === 0);
    const run = onMine ? mine : carried ? last.run : body.appendChild(el('div', 'webrun'));
    const node = el('details', 'block web');
    node.open = true;
    const summary = el('summary', 'web__head');
    const mark = el('span', 'web__mark');
    const title = el('span', 'web__title');
    const query = el('span', 'web__query');
    const count = el('span', 'web__count');
    summary.append(mark, title, query, count);
    const list = el('div', 'web__list');
    node.append(summary, list);
    run.append(node);
    web = { node, mark, title, query, count, list, rows: new Map(), queryText: '', hits: 0, pending: 0, calls: 0, failures: 0, searched: false, live: true };
    webs.add(web);
    lastWebCard = { card: web, run, wrap, body };
    return web;
  }

  /**
   * The plan as it stood before this update — the last plan card above it,
   * in this message first and then anywhere in the conversation.
   */
  function previousPlan() {
    const here = body.querySelectorAll('[data-plan-steps]');
    let node = here[here.length - 1];
    if (!node) {
      const all = document.querySelectorAll('#messages [data-plan-steps]');
      node = all[all.length - 1];
    }
    try {
      return node ? JSON.parse(/** @type {HTMLElement} */ (node).dataset.planSteps || '[]') : [];
    } catch {
      return [];
    }
  }

  /**
   * An update to the plan, said as what changed: "Added task Run the full
   * pipeline", "Completed Read chapter 1" — and opened, the steps it touched
   * with their detail. "Updated the plan · 7 steps" was true every time and
   * told nobody anything, least of all that a task had been added half-way.
   */
  function startPlanCard(call) {
    leaveRun();
    closeGroup();
    const steps = normalisePlan(call.input?.steps);
    const change = planChange(previousPlan(), steps);

    const block = el('details', 'block tool plancard');
    block.dataset.planSteps = JSON.stringify(steps);
    const summary = el('summary');
    const paint = (mark, headline = change.headline) => {
      summary.innerHTML = `${mark}<span class="tool__name">${escapeHtml(headline)}</span>`;
      if (change.arg) summary.append(detailNode('tool__arg', change.arg, null));
    };
    paint(MARK_PENDING);
    const inner = el('div', 'block__body');
    const list = el('ul', 'plancard__list');
    list.innerHTML = change.steps.map((s) => planItemHtml(s, { withDetail: true })).join('');
    inner.append(list);
    block.append(summary, inner);
    body.append(block);

    return {
      complete(result) {
        block.classList.toggle('tool--error', !!result.isError);
        paint(doneMark(call.name, !!result.isError), result.isError ? failedVerb('update_plan') : change.headline);
        if (result.isError) {
          const why = el('pre');
          why.textContent = result.content || '';
          inner.append(why);
        }
      },
    };
  }

  function startWeb(call) {
    const w = webCard(call.name === 'web_search');
    w.calls += 1;
    w.pending += 1;
    const input = call.input || {};
    if (call.name === 'web_search') {
      w.searched = true;
      w.queryText = String(input.query || '');
    }
    const url = call.name === 'web_search' ? null : String(input.url || '');
    if (url) {
      const row = w.rows.get(url) || { url, title: null, state: null };
      row.state = 'pending';
      w.rows.set(url, row);
    }
    paintWeb(w);
    return {
      complete(result) {
        w.pending = Math.max(0, w.pending - 1);
        if (result.isError) w.failures += 1;
        if (call.name === 'web_search') {
          // What a citation chip's card shows beyond the name in the reply.
          if (!result.isError) rememberSearch(result.content);
          const hits = parseResults(result.content);
          w.hits = hits.length;
          w.searchFailed = result.isError ? null : searchFailure(result.content);
          for (const hit of hits) {
            const row = w.rows.get(hit.url);
            if (row) row.title ||= hit.title;
            else w.rows.set(hit.url, { url: hit.url, title: hit.title, state: null });
          }
        } else if (url) {
          const row = w.rows.get(url);
          row.state = result.isError ? 'failed' : 'read';
          row.note = result.isError ? String(result.content || '').split('\n')[0].slice(0, 160) : null;
          row.title ||= titleFromContent(call.name, result.content);
          if (!result.isError) rememberPage(url, row.title);
        }
        paintWeb(w);
      },
    };
  }

  /**
   * Fold a finished run. A run of commands is not touched: it was folded while
   * it worked, as Claude Code's are, so it is open now only because somebody
   * opened it — and shutting it on them when the answer arrives is taking back
   * what they were reading.
   */
  function fold(run) {
    // A lookup folds by itself unless somebody has opened or closed it. One search of
    // conversations alone stays open on what it found, as that card always has.
    if (LOOKUP_TITLES[run.family]) {
      if (!run.touched && !(run.family === 'chats' && run.steps.length === 1)) run.node.open = false;
      return;
    }
    // …except one that opened itself to show a command running: that folds back
    // as it was, unless somebody has opened or closed it since.
    if (run.family !== 'work' || (run.autoOpened && !run.touched)) run.node.open = false;
  }

  function closeSteps() {
    if (!group) return;
    // The run is history now: fold it up. Its mark already says how it went.
    paintGroupSummary(group);
    fold(group);
    group = null;
  }

  /**
   * Redraw the one line somebody reads without opening the card — and its
   * mark, from its own steps.
   *
   * The mark used to wait for the run to be "closed", which only the block
   * that drew it could do and only when the whole turn finished, so a card
   * whose every step had long been ticked kept spinning beside the answer
   * (owner, 2026-10-07). It spins exactly while one of its steps is still
   * running; then it is a tick, or a cross when every step failed — a run where
   * one step of eight failed is a tick with "1 failed" beside it, not a red
   * title over a green tick.
   *
   * The title is what is happening now, as Claude Code heads its runs (owner,
   * 2026-10-13): while a step runs, that step — the newest, when several do —
   * in the words its row uses, with a clock. Done, a run of commands says what
   * was done ("Ran 5 commands, read bibliometrics.py", or the one step itself),
   * and a browsing session is the browser again.
   */
  function paintGroupSummary(run = group) {
    if (!run) return;
    const now = run.pending > 0 ? [...run.steps].reverse().find((s) => !s.done) : null;
    // Reasoning parked in the card between two of its steps — see `settleThought`.
    const thinking = !now && !!run.thinking;
    const lookup = !!LOOKUP_TITLES[run.family];
    const only = (run.family === 'work' || lookup) && run.steps.length === 1 ? run.steps[0] : null;
    const shown = now || (thinking ? null : only);
    setTitle(
      run,
      shown
        ? shown.verb
        : thinking
          ? t('status.thinking')
          : run.family === 'work'
            ? workSummary(run.steps)
            : lookup
              ? t(LOOKUP_TITLES[run.family])
              : run.family === 'desktop'
                ? t('steps.desktop')
                : t('steps.browser'),
    );
    run.detail.textContent = shown?.detail || '';
    run.detail.hidden = !shown?.detail;
    if (shown?.path) run.detail.title = shown.path;
    else run.detail.removeAttribute('title');
    keepClock(run, !!now || thinking);
    if (!now && !thinking) run.clock.textContent = '';
    // A run of commands counts in its title, failures too ("ran 5 commands
    // (1 failed)"); a browsing session counts beside it.
    const tally = run.family === 'work' ? [] : lookup ? lookupTally(run) : [counted(run.count, 'steps.count')];
    if (run.failures && run.family !== 'work') tally.push(t('steps.failedCount', { n: run.failures }));
    run.tally.textContent = tally.join(' · ');
    const working = run.pending > 0 || thinking;
    const allFailed = !working && run.count > 0 && run.failures === run.count;
    // Done, the card shows what kind of run it was — a browser, a terminal —
    // rather than a tick (owner, 2026-10-25). Compared by state, not markup:
    // an icon's markup does not survive the parser character for character.
    const state = working ? 'pending' : allFailed ? 'failed' : 'done';
    const mark = run.node.querySelector(':scope > summary > .mark');
    if (mark && mark.dataset.state !== state) {
      mark.outerHTML = working ? MARK_PENDING : doneMark(run.family === 'work' ? 'run_command' : LOOKUP_ICONS[run.family] || run.family, allFailed);
      const fresh = run.node.querySelector(':scope > summary > .mark');
      if (fresh) fresh.dataset.state = state;
    }
    run.node.classList.toggle('steps--error', allFailed);
    run.node.classList.toggle('steps--partial', !allFailed && run.failures > 0);
  }

  /** What is counted beside a lookup card's title: results, sums, or how many it looked up. */
  function lookupTally(run) {
    if (run.pending > 0 && !run.steps.some((s) => s.done)) return [];
    if (run.family === 'chats') return run.steps.some((s) => s.done && !s.failed) ? [t(run.found === 1 ? 'web.result' : 'web.results', { n: run.found || 0 })] : [];
    if (run.family === 'calc') return run.sums > 1 ? [t('calc.count', { n: run.sums })] : [];
    if (run.count > 1) return [t('lookup.count', { n: run.count })];
    return run.lastMs != null ? [ms(run.lastMs)] : [];
  }

  /**
   * The header's words, and the change between them: the old title fades as
   * the new one comes in, the way Claude's run title passes from "Searching
   * wider for label sources" to "Read 36 files, ran 34 commands" (owner,
   * 2026-10-19). The old words live in a data attribute that CSS draws, so the
   * node's text is only ever the title itself. The whole title is its tooltip,
   * for when the line cuts it short.
   */
  function setTitle(run, text) {
    const node = run.title;
    if (node.textContent === text) return;
    const before = node.textContent;
    node.textContent = text;
    node.title = text;
    if (!before || hydrating || run.family !== 'work') return;
    node.dataset.was = before;
    node.classList.remove('is-changing');
    void node.offsetWidth; // start the animation again
    node.classList.add('is-changing');
    clearTimeout(run.fadeTimer);
    run.fadeTimer = setTimeout(() => {
      node.classList.remove('is-changing');
      delete node.dataset.was;
    }, 260);
  }

  /**
   * The strip on a folded card's header: the newest pictures it looked at,
   * with "+N" for the rest — what Claude shows so a closed run still says what
   * it saw. Hidden by CSS while the card is open, where each row has its own.
   */
  function paintThumbs(run) {
    const pictures = runPictures(run);
    const { shown, more } = stripPictures(pictures);
    run.thumbs.replaceChildren();
    run.thumbs.hidden = pictures.length === 0;
    if (more) {
      const plus = el('span', 'steps__more');
      plus.textContent = `+${more}`;
      plus.title = t('gallery.more', { n: more });
      run.thumbs.append(plus);
    }
    for (const picture of shown) run.thumbs.append(summaryThumb(picture, 'pic-thumb pic-thumb--head'));
  }

  /** A sheet of a drawn file, in the shape the gallery and the rows take. */
  const asPicture = (p, label) => ({ id: String(p.id), name: String(p.name || ''), path: String(p.name || ''), label: String(p.label || label || p.name || ''), thumb: true });

  /** Every picture a run has looked at, in the order it looked. */
  const runPictures = (run) => run.steps.flatMap((s) => (s.picture ? [s.picture, ...(s.morePictures || [])] : []));

  /**
   * A thumbnail on a <summary> (UI-006): a press opens it, but it is out of the
   * Tab order and hidden from screen readers — a button inside the control that
   * folds the card is one a reader cannot reach properly. The same picture is a
   * real button inside, once the row or card is open (`pictureBody`, step shots).
   */
  function summaryThumb(picture, className) {
    const thumb = pictureThumb(picture, className);
    thumb.tabIndex = -1;
    thumb.setAttribute('aria-hidden', 'true');
    return thumb;
  }

  /**
   * An opened picture row: the path it read, then the picture — Claude's
   * `file_path:` line and the image under it. Both open the lightbox.
   */
  function pictureBody(picture) {
    const node = el('div', 'step__picture');
    const where = el('p', 'step__where');
    const key = el('code', 'step__key');
    key.textContent = 'file_path:';
    const open = el('button', 'step__path');
    open.type = 'button';
    open.dataset.pic = picture.id;
    open.textContent = picture.path || picture.name;
    where.append(key, ' ', open);
    const shown = el('button', 'step__image');
    shown.type = 'button';
    shown.dataset.pic = picture.id;
    shown.setAttribute('aria-label', t('gallery.open', { name: picture.name || picture.path }));
    const img = el('img');
    img.alt = picture.name || '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = pictureUrl(picture.id);
    shown.append(img);
    node.append(where, shown);
    return node;
  }

  /**
   * The run the block before this one ended on, when this block can carry it
   * on: it is the block right before (or this one already holds it), nothing
   * was drawn after the card, and this block has drawn nothing of its own.
   * A line of reply, another kind of tool or a user message in between is a
   * real break, and starts a card of its own.
   */
  function carriedRun(family = null) {
    const last = lastStepRun;
    if (!last || group) return null;
    const run = last.group;
    if (family && run.family !== family) return null;
    if (!run.node.isConnected) return null;
    if (last.wrap !== wrap) {
      if (last.wrap.nextElementSibling !== wrap) return null;
      if (last.body !== run.node.parentElement && last.body.childElementCount !== 0) return null;
    }
    if (run.node.parentElement?.lastElementChild !== run.node) return null;
    return body.childElementCount === 0 ? run : null;
  }

  /**
   * This block's reasoning back out of the run it was parked in, into the block
   * itself — unless a step of this block already followed it into the run, in
   * which case it led to that step and stays where it stands, above it.
   */
  function unnestThinking() {
    if (!thoughtHost) return;
    settleThought();
    parkedIn = null;
    if (thoughtHost.parentElement && thoughtHost.parentElement.lastElementChild !== thoughtHost) {
      thinkingBlock?.classList.remove('think--inline');
      thoughtHost = null;
      return;
    }
    if (thinkingBlock) {
      thinkingBlock.classList.remove('think--inline');
      body.append(thinkingBlock);
    }
    thoughtHost.remove();
    thoughtHost = null;
  }

  /**
   * The reasoning parked in a run has stopped arriving, so the run's title
   * stops saying it is thinking.
   *
   * Without this a run of commands — folded, as Claude Code's are — read as
   * finished for the whole of the reasoning between two of its commands: the
   * reasoning is a row inside it, out of sight, and its mark was a tick (code
   * review, 2026-10-13). While a thought arrives the title says "Thinking…",
   * the mark waits and the clock runs.
   */
  function settleThought() {
    if (!parkedIn?.thinking) return;
    parkedIn.thinking = false;
    paintGroupSummary(parkedIn);
  }

  /**
   * The run of steps is over: something other than another step is starting.
   * The reasoning that was parked inside it belongs to whatever comes next, and
   * the card folds — wherever it was drawn, as long as it is the one right
   * before this block (never one in another conversation's transcript).
   */
  function leaveRun() {
    unnestThinking();
    const last = lastStepRun;
    if (!last || (last.wrap !== wrap && last.wrap.nextElementSibling !== wrap)) return;
    lastStepRun = null;
    if (last.group === group) return; // ours: closeGroup folds it
    last.group.live = false;
    paintGroupSummary(last.group);
    fold(last.group);
  }

  /**
   * A step of this run put something on the page after its card — a file, a
   * picture. The run cannot grow on above it, or the file would end up under
   * work done after it was made: the next command starts a card below.
   */
  function endRunAt(run) {
    if (group === run) group = null;
    if (lastStepRun?.group === run) lastStepRun = null;
    run.live = false;
    paintGroupSummary(run);
  }

  /**
   * A run of one command is that command: its header already says the step in
   * the step's own words, so opened it shows the command and what it printed
   * rather than the same line a second time (owner, 2026-10-26, screenshot 5) —
   * the way Claude opens a single call. The second step brings the rows back,
   * the first one folded to its line unless it failed, or somebody opened it —
   * or opened the card, which was opening that step, and is reading it now.
   */
  function settleSingle(run) {
    if (run.family !== 'work') return;
    const single = run.steps.length === 1;
    const was = run.node.hasAttribute('data-single');
    run.node.toggleAttribute('data-single', single);
    const first = run.steps[0];
    if (!first?.row) return;
    const reading = run.touched && run.node.open;
    if (single) /** @type {HTMLDetailsElement} */ (first.row.fold).open = true;
    else if (was && first.done && !first.failed && !first.row.touched() && !reading) /** @type {HTMLDetailsElement} */ (first.row.fold).open = false;
  }

  /**
   * What a command ran, for whoever opens its row: `$ the command`, then any
   * Python, as code rather than as a JSON string with its newlines escaped —
   * which is how Claude Code shows it. Any other argument is listed after it,
   * so nothing the call carried is hidden.
   */
  function workCode(call) {
    const input = canonicalInput(call.name, call.input) || call.input || {};
    const parts = [];
    if (typeof input.command === 'string' && input.command.trim()) parts.push(`$ ${input.command.trim()}`);
    if (typeof input.python === 'string' && input.python.trim()) parts.push(input.python.replace(/\s+$/, ''));
    if (!parts.length) {
      const node = toolCallDetail(call);
      node.querySelector('pre')?.classList.add('step__code');
      return node;
    }
    const node = el('div', 'tool__call');
    node.dataset.toolName = call.name;
    const code = el('pre', 'tool__args step__code');
    code.textContent = parts.join('\n\n');
    node.append(code);
    const rest = { ...input };
    delete rest.command;
    delete rest.python;
    delete rest.title;
    if (Object.keys(rest).length) {
      const more = el('pre', 'tool__args');
      try {
        more.textContent = JSON.stringify(rest, null, 2);
      } catch {
        more.textContent = String(rest);
      }
      node.append(more);
    }
    return node;
  }

  /**
   * One step inside a run.
   *
   * A row rather than a card: the verb, what it acted on, how long it took, and
   * — once it finishes — a thumbnail of what the screen looked like. The raw
   * tool output is still there, behind a disclosure, because when something goes
   * wrong that text is the only thing that explains it.
   */
  function startStep(call, family) {
    const run = groupFor(family);
    const work = family === 'work';
    const said = work ? workStep(call.name, call.input) : { ...describeStep(call.name, call.input), path: '', kind: '', file: '' };
    const { verb, detail } = said;
    /** @type {{ verb: string, detail: string, path: string, kind: string, file: string, done: boolean, failed: boolean, picture: null | { id: string, name: string, path: string, label: string, thumb: boolean }, morePictures?: any[], row?: { fold: HTMLElement, touched: () => boolean } }} */
    const entry = { verb, detail, path: said.path, kind: said.kind, file: said.file, done: false, failed: false, picture: null };
    run.steps.push(entry);
    if (!hydrating && !run.started) run.started = Date.now();
    run.count += 1;
    run.pending += 1;
    paintGroupSummary(run);

    const href = stepLink(call.input);

    const item = el('li', work ? 'step step--work' : 'step');
    // What kind of step it is, for the line's colours: a file's name is the
    // bright half of "Read Figure_4.png", a command stays quiet.
    if (said.kind) item.dataset.kind = said.kind;
    const mark = el('span', 'step__mark', '<span class="spinner"></span>');
    const label = el('span', 'step__label');
    const verbNode = el('span', 'step__verb');
    verbNode.textContent = verb;
    // The whole of the model's words for it, when the line cuts them short.
    verbNode.title = verb;
    label.append(verbNode);
    // "Created [face] Writer": the face of whom a team step made or changed (owner, 2026-11-10).
    if (TEAM_FACES[call.name] && detail) label.append(faceSlot(TEAM_FACES[call.name], detail));
    if (detail) {
      const what = detailNode('step__detail', detail, href);
      if (said.path) what.title = said.path;
      label.append(what);
    }
    const time = el('span', 'step__time');

    /*
     * A row of a run of commands opens by itself, like Claude Code's: the
     * command it ran and, once it is done, what it printed. The browser's rows
     * keep their screenshot and the "Output" line under it.
     */
    let rowFold = null;
    let foldBody = null;
    /*
     * While a command runs, its row stands open on the command and a line that
     * says so, counting the seconds — Claude Code's "Running" (owner,
     * 2026-10-19). It closes again when the command succeeds, unless somebody
     * opened or closed it themselves meanwhile; a failure stays open.
     */
    let running = null;
    let ticking = null;
    let touched = false;
    /** @type {HTMLElement|null} */
    let head = null;
    if (work) {
      rowFold = el('details', 'step__fold');
      head = el('summary', 'step__head');
      // No time on the line, as in Claude's rows: it is inside, under the output.
      head.append(mark, label);
      head.addEventListener('click', (event) => {
        // The picture beside the words opens the lightbox, not the row.
        if (/** @type {HTMLElement} */ (event.target).closest?.('[data-pic]')) return;
        touched = true;
      });
      foldBody = el('div', 'step__body');
      foldBody.append(workCode(call));
      rowFold.append(head, foldBody);
      item.append(rowFold);
      const fold = rowFold;
      entry.row = { fold, touched: () => touched };
      if (!hydrating) {
        const began = Date.now();
        running = el('p', 'step__running');
        // Kept out of the transcript's live region (UI-003): it changes every
        // second, and a screen reader would read every one. It is there to be
        // read on demand; the step's own mark says when it ends.
        running.setAttribute('aria-live', 'off');
        const say = () => {
          running.textContent = t('work.running', { s: Math.floor((Date.now() - began) / 1000) });
        };
        say();
        ticking = setInterval(() => {
          if (!running.isConnected) clearInterval(ticking);
          else say();
        }, 1000);
        foldBody.append(running);
        rowFold.open = true;
        // The run's card too, or the open row is inside a closed card.
        if (!run.node.open && !run.touched) {
          run.node.open = true;
          run.autoOpened = true;
        }
      }
    } else {
      item.append(mark, label, time);
    }
    run.list.append(item);
    settleSingle(run);

    /** What the command has printed so far, its last lines. */
    let live = null;
    return {
      progress(text) {
        if (!foldBody || !running?.isConnected) return;
        if (!live) {
          live = el('pre', 'step__output step__live');
          live.setAttribute('aria-live', 'off');
          running.before(live);
        }
        live.textContent = String(text).split('\n').slice(-12).join('\n');
      },
      complete(result) {
        if (ticking) clearInterval(ticking);
        running?.remove();
        live?.remove();
        item.classList.toggle('step--error', !!result.isError);
        if (result.isError) {
          const failed = failedVerb(call.name === 'sandbox_run' && !firstLine(call.input?.command) && firstLine(call.input?.python) ? 'sandbox_python' : call.name);
          verbNode.textContent = failed;
          entry.verb = failed;
        }
        mark.innerHTML = '';
        // A row that went well needs no tick: its words say what was done, as
        // Claude's do — a browsing step as much as a command (owner,
        // 2026-10-25). A failure keeps its cross.
        mark.textContent = result.isError ? '✗' : '';
        if (result.ms != null) time.textContent = ms(result.ms);
        run.pending = Math.max(0, run.pending - 1);
        if (result.isError) run.failures += 1;
        entry.done = true;
        entry.failed = !!result.isError;

        /*
         * The picture this step looked at — read_file on Figure_4.png, look_at —
         * or the screen a browser step left (owner, 2026-10-19). It joins the
         * card's pictures: the strip on the folded header, the lightbox.
         */
        if (result.shot?.id) {
          const name = String(result.shot.name || entry.file || '');
          if (work && !entry.file && name) {
            // `look_at` by file id names its file only once it has read it.
            entry.file = name;
            const what = label.querySelector('.step__detail') || label.appendChild(el('span', 'step__detail'));
            what.textContent = name;
          }
          entry.picture = {
            id: String(result.shot.id),
            name,
            path: entry.path || name,
            label: work ? verb : detail ? `${verb} — ${detail}` : verb,
            // A picture with a name was read and kept with a thumbnail; a
            // screen a step left behind is small already and has none.
            thumb: !!result.shot.name,
          };
        }
        // Every sheet of a file drawn for the model, not only the first.
        if (entry.picture && Array.isArray(result.pictures)) entry.morePictures = result.pictures.slice(1).map((p) => asPicture(p, verb));
        paintGroupSummary(run);
        if (entry.picture) paintThumbs(run);

        if (work) {
          if (entry.morePictures?.length) for (const picture of [...entry.morePictures].reverse()) foldBody.prepend(pictureBody(picture));
          if (entry.picture && head) {
            head.append(summaryThumb(entry.picture, 'pic-thumb pic-thumb--row'));
            // `file_path:` says what the call said, unless it asked something
            // more — a question to `look_at` — which stays in view.
            const asked = Object.keys(canonicalInput(call.name, call.input) || call.input || {});
            if (asked.every((key) => key === 'path' || key === 'url' || key === 'file_id')) foldBody.querySelector(':scope > .tool__call')?.remove();
            foldBody.prepend(pictureBody(entry.picture));
          }
          const printed = el('pre', 'step__output');
          printed.textContent = workOutput(call, result.content) || t('chat.noOutput');
          foldBody.append(printed);
          if (result.ms != null) foldBody.append(el('p', 'step__took', escapeHtml(t('work.took', { time: ms(result.ms) }))));
          // A failure is the one row somebody needs to read; it is open already.
          // A success folds back to its title line — unless it was touched, or
          // it is the card's only step, whose line is the card's own.
          if (result.isError) rowFold.open = true;
          else if (running && !touched && !run.node.hasAttribute('data-single')) rowFold.open = false;
          let placed = false;
          if (result.file?.id) {
            placeFile(body, result.file);
            placed = true;
          }
          if (drawable(result.widget)) {
            body.append(widgetNode(result.widget, result.name));
            placed = true;
          }
          if (result.schedule?.id) {
            placeScheduleCard(body, result.schedule);
            placed = true;
          }
          if (placed) endRunAt(run);
          return;
        }

        /**
         * What the screen looked like when this step finished.
         *
         * The single most useful thing in the whole card, and the reason it is
         * a thumbnail rather than a full frame: eight full-width screenshots
         * turn a run into a scroll, while eight thumbnails read as a strip you
         * can take in at once. Clicking one opens it in the lightbox, where the
         * run's other screens are an arrow away.
         */
        if (entry.picture) item.append(pictureThumb(entry.picture, 'step__shot pic-thumb'));

        // Errors are opened, successes are not. A failed step is the one thing
        // in the run somebody needs to read, and making them find and click it
        // is making them work for information the interface already has.
        const out = el('details', 'step__out');
        out.open = !!result.isError;
        out.append(el('summary', null, escapeHtml(t('step.output'))));
        // The call that produced it, above the result it produced — the same
        // bargain the standalone cards make: plain words outside, the exact
        // call and its arguments for whoever opens it.
        out.append(toolCallDetail(call));
        const pre = el('pre');
        pre.textContent = forDisplay(result.content) || t('chat.noOutput');
        out.append(pre);
        item.append(out);

        if (result.file?.id) placeFile(body, result.file);
        if (drawable(result.widget)) body.append(widgetNode(result.widget, result.name));
        if (result.schedule?.id) placeScheduleCard(body, result.schedule);
      },
    };
  }

  /**
   * Quick lookups, as lines of one card (owner, 2026-11-05, screenshots 13-15): a sum,
   * a fact about the world, a price, a reference, earlier conversations, saved notes.
   * Ten in a row drew ten rows with their arguments between them, broken in two by
   * every line of reasoning. In a row they are one card now, and a line of reasoning
   * between two of them goes inside it rather than ending it. It stands open while
   * they run, so you can watch, and folds when they are done. On its own a lookup is
   * still just its own line.
   *
   * What each found is its own row: a sum's working and answer, a fact as it was said,
   * a conversation you can press.
   */
  function startLookup(call, family) {
    const run = groupFor(family);
    clearTimeout(run.closeTimer);
    const input = canonicalInput(call.name, call.input) || call.input || {};
    const said = describeStep(call.name, input);
    const calc = family === 'calc';
    const chats = family === 'chats';
    const asked = calc ? String(input.expression || '').trim() : said.detail;
    // The card says what kind of thing this is; a search of conversations says it in its own words.
    const entry = { verb: chats ? t(LOOKUP_TITLES.chats) : said.verb, detail: chats ? '' : asked, path: '', kind: '', file: '', done: false, failed: false, picture: null };
    run.steps.push(entry);
    if (!hydrating && !run.started) run.started = Date.now();
    run.count += 1;
    run.pending += 1;
    if (!hydrating && !run.touched) run.node.open = true;
    paintGroupSummary(run);
    const item = el('li', calc ? 'step step--calc' : 'step step--lookup');
    item.append(el('span', 'step__mark', '<span class="spinner"></span>'));
    const pending = el(calc ? 'code' : 'span', calc ? 'calc__expr' : 'lookup__asked');
    pending.textContent = chats ? String(input.query || (Array.isArray(input.queries) ? input.queries.join(', ') : '')) : asked;
    item.append(pending);
    run.list.append(item);
    return {
      complete(result) {
        run.pending = Math.max(0, run.pending - 1);
        entry.done = true;
        entry.failed = !!result.isError;
        run.lastMs = result.ms;
        const said2 = forDisplay(result.content);
        if (result.isError) {
          run.failures += 1;
          item.classList.add('step--error');
          const why = el('span', calc ? 'calc__why' : 'lookup__why');
          why.textContent = said2;
          item.replaceChildren(el('span', 'step__mark', '✗'), pending, why);
        } else if (calc) {
          const lines = said2.split('\n').map((line) => line.trim()).filter(Boolean);
          run.sums = (run.sums || 0) + lines.length;
          item.replaceChildren();
          const rows = lines.map((line) => {
            const at = line.lastIndexOf(' = ');
            const row = el('li', 'step step--calc');
            const left = el('code', 'calc__expr');
            left.textContent = at > 0 ? line.slice(0, at) : line;
            row.append(left);
            if (at > 0) {
              const value = el('code', 'calc__value');
              value.textContent = line.slice(at + 3);
              row.append(el('span', 'calc__eq', '='), value);
            }
            return row;
          });
          item.replaceWith(...rows);
          entry.detail = lines.length === 1 ? lines[0] : '';
        } else if (chats) {
          const found = Array.isArray(result.chats) ? result.chats : chatsFromWords(result.content);
          run.found = (run.found || 0) + found.length;
          item.querySelector('.step__mark')?.remove();
          if (found.length) {
            const list = el('div', 'recall__list');
            list.append(
              ...found.map((chat) => {
                const row = el(chat.id ? 'button' : 'div', 'recall__row');
                if (chat.id) {
                  /** @type {HTMLButtonElement} */ (row).type = 'button';
                  row.dataset.openChat = chat.id;
                }
                row.innerHTML = ICONS.chat;
                const name = el('span', 'recall__name');
                name.textContent = chat.title || t('chat.untitled');
                row.append(name);
                if (chat.updated) row.title = `${chat.title}\n${String(chat.updated).slice(0, 10)}`;
                return row;
              }),
            );
            item.append(list);
          } else {
            // Nothing found: what it said, in a line, rather than an empty box.
            const note = el('p', 'recall__note');
            note.textContent = said2.split('\n')[0];
            item.append(note);
          }
        } else {
          item.querySelector('.step__mark')?.remove();
          const out = el('div', 'lookup__out');
          out.textContent = said2 || t('chat.noOutput');
          item.append(out);
          /*
           * A lookup that brings a card — market_data's prices, with their source and
           * credit — draws it beside the card of lookups, like any other result's.
           * Without this the card was made, kept and never shown, and a source's
           * required credit lived only in the folded text.
           */
          if (drawable(result.widget)) {
            body.append(widgetNode(result.widget, result.name));
            endRunAt(run);
          }
        }
        paintGroupSummary(run);
        settleLookup(run);
      },
    };
  }

  /** Folded a moment after the last of them is done, unless the next one has started by then. */
  function settleLookup(run) {
    clearTimeout(run.closeTimer);
    if (run.pending > 0) return;
    if (hydrating) {
      fold(run);
      return;
    }
    run.closeTimer = setTimeout(() => {
      if (run.pending === 0 && !run.thinking) fold(run);
    }, 700);
  }

  /** The card this call belongs in: the run still going, carried on from the block before, or a new one. */
  function groupFor(family) {
    if (group && group.family === family) return group;
    const carried = carriedRun(family);
    if (carried) {
      group = carried;
      group.live = true;
      if (family !== 'work' && !group.touched) group.node.open = true;
      lastStepRun = { group, wrap, body };
      return group;
    }
    // A step of another family, or one after a reply: the old run is over, and
    // closeGroup ends the web card too — a browser step after a search is a
    // new piece of work.
    leaveRun();
    closeGroup();

    const node = el('details', 'block steps');
    node.dataset.family = family;
    /*
     * A browsing session is held open so you watch it happen (owner,
     * 2026-10-07). A run of commands is folded, as Claude Code's are: its
     * title already says what is happening, and the rows are one click away.
     */
    node.open = family !== 'work';
    // A search of conversations keeps its own look, the box its rows go in.
    if (family === 'chats') {
      node.classList.add('recall');
      node.dataset.toolName = 'search_chats';
    }
    const summary = el('summary');
    summary.innerHTML = MARK_PENDING;
    const title = el('span', 'steps__title');
    const detail = el('span', 'steps__detail');
    detail.hidden = true;
    const clock = el('span', 'steps__clock');
    // Twice a second is no pace to announce at (UI-003); see the row's running line.
    clock.setAttribute('aria-live', 'off');
    const tally = el('span', 'steps__tally');
    if (family === 'chats') {
      title.classList.add('recall__title');
      tally.classList.add('recall__count');
    }
    // The pictures the run looked at, on its folded header — see paintThumbs.
    const thumbs = el('span', 'steps__thumbs');
    thumbs.hidden = true;
    summary.append(title, detail, clock, tally, thumbs);
    node.append(summary);

    const list = el('ol', 'steps__list');
    node.append(list);
    body.append(node);

    group = {
      family,
      node,
      list,
      title,
      detail,
      clock,
      tally,
      thumbs,
      /** @type {{ verb: string, detail: string, path: string, kind: string, file: string, done: boolean, failed: boolean, picture: any, row?: { fold: HTMLElement, touched: () => boolean } }[]} */
      steps: [],
      /** The title's fade from its old words, cleared when it is over. */
      fadeTimer: 0,
      started: 0,
      count: 0,
      pending: 0,
      failures: 0,
      live: true,
      // Opened by a command starting rather than by a person — see `startStep`.
      autoOpened: false,
      touched: false,
    };
    const created = group;
    summary.addEventListener('click', (event) => {
      // A picture on the header opens the lightbox; the card stays as it was.
      if (/** @type {HTMLElement} */ (event.target).closest?.('[data-pic]')) return;
      created.touched = true;
    });
    registerPictures(node, () => runPictures(created));
    lastStepRun = { group, wrap, body };
    return group;
  }

  /**
   * The copy button, added the moment there is prose worth copying.
   *
   * Not drawn up front: a turn that only ran tools has nothing to put on the
   * clipboard, and a button that copies an empty string is worse than no
   * button. Added once — `appendText` runs per delta.
   */
  function ensureActions() {
    if (wrap.querySelector(':scope > .msg__actions')) return;
    const actions = el('div', 'msg__actions');
    // Feedback on this answer, left of its copy button as Claude has it (owner, 2026-11-02).
    actions.innerHTML = feedbackButton() + copyButton();
    wrap.append(actions);
  }

  /** The shield, when a reply ends: a row of its own for a turn that only ran tools. */
  function paintRoute() {
    if (!turnRoute) return;
    let row = wrap.querySelector(':scope > .msg__actions');
    if (!row) {
      row = el('div', 'msg__actions');
      wrap.append(row);
    }
    if (!row.querySelector('.route-btn')) row.append(routeButton(turnRoute, wrap));
  }

  /** Folded, the window shows the newest lines — the ones just finished. */
  const keepTailInView = () => {
    if (!thinkingBody || thinkingBlock?.classList.contains('is-open')) return;
    thinkingBody.scrollTop = thinkingBody.scrollHeight;
  };

  const api = {
    node: wrap,

    /**
     * Calls redrawn from a turn that is still running, with no result yet —
     * by id, for the run that rejoins it to finish (app.js `stream`). Without
     * them a rejoined run drew a second row for the same call and the first
     * waited for ever.
     * @type {Map<string, { complete: (result: any) => void }>}
     */
    waiting: new Map(),

    /**
     * The reasoning, as a card that is readable both folded and open.
     *
     * Folded, it is a window a few lines tall that always shows the newest
     * lines, fading at its edges — you can watch it think without it taking
     * the screen. Open, it is the whole text. Either way the words that just
     * arrived glow and settle, so the eye finds where it is up to.
     *
     * No spinner, the same as every other card: the status line under the
     * transcript already says, in words, what is running. A card still working
     * is the one without a tick.
     */
    appendThinking(delta, kind = turnRoute?.thinking) {
      if (!thinkingBlock) {
        thinkingBlock = el('div', 'think is-live');
        const head = el(
          'button',
          'think__head',
          `${MARK_PENDING} <span class="think__title">${escapeHtml(t('status.thinking'))}</span><span class="think__chev" aria-hidden="true"><svg viewBox="0 0 16 16" width="14" height="14" focusable="false"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`,
        );
        head.type = 'button';
        head.setAttribute('aria-expanded', 'false');
        head.addEventListener('click', () => {
          const open = !thinkingBlock.classList.contains('is-open');
          thinkingBlock.classList.toggle('is-open', open);
          head.setAttribute('aria-expanded', String(open));
          if (!open) keepTailInView();
        });
        thinkingBody = el('div', 'think__body');
        thinkingBody.append(el('div', 'think__text'));
        thinkingBlock.append(head, thinkingBody);
        /*
         * Between two steps of a run, the reasoning is a row inside the run's
         * card rather than a card of its own between two half-cards. If it
         * turns out to lead somewhere else — a reply, another tool — it moves
         * out to stand before that (`unnestThinking`).
         */
        const carried = carriedRun();
        if (carried) {
          thoughtHost = el('li', 'step step--thought');
          thinkingBlock.classList.add('think--inline');
          thoughtHost.append(thinkingBlock);
          carried.list.append(thoughtHost);
          if (carried.live !== false && carried.family !== 'work') carried.node.open = true;
          lastStepRun = { group: carried, wrap, body };
          parkedIn = carried;
        } else {
          body.append(thinkingBlock);
        }
      }
      // A provider's summary is not the model's reasoning, and says so where it is read.
      // The model's own text needs no such line (owner, 2026-11-08: it only repeated itself).
      if (kind === 'summary' && !thinkingBody.querySelector('.think__note')) {
        const note = el('p', 'think__note');
        note.textContent = t('think.summary');
        thinkingBody.append(note);
      }
      thinkingDone = false;
      if (parkedIn && thoughtHost && !parkedIn.thinking) {
        parkedIn.thinking = true;
        paintGroupSummary(parkedIn);
      }
      const text = thinkingBody.firstElementChild;
      const fresh = el('span', 'think__new');
      fresh.textContent = delta;
      text.append(fresh);
      // Settled spans go back to plain text, so a long trace is not ten
      // thousand elements. The last few keep their glow.
      const spans = text.querySelectorAll('.think__new');
      if (spans.length > 48) {
        for (const span of [...spans].slice(0, spans.length - 24)) span.replaceWith(span.textContent);
        text.normalize();
      }
      keepTailInView();
    },

    /** Where this reply went: what the shield under it opens, when it ends. */
    setRoute(route) {
      turnRoute = route || turnRoute;
    },

    finishThinking() {
      // Called on every text delta. Settling the trace — two queries, a
      // normalize over the whole of it, and a forced layout — once is enough.
      if (!thinkingBlock || thinkingDone) return;
      thinkingDone = true;
      settleThought();
      thinkingBlock.classList.remove('is-live');
      // No tick once it is done: "Reasoning" already says it finished, and a
      // green mark beside every one of them was noise (owner, 2026-10-25).
      thinkingBlock.querySelector('.think__head .mark')?.remove();
      thinkingBlock.querySelector('.think__title').textContent = t('chat.reasoning');
      const text = thinkingBody.firstElementChild;
      for (const span of text.querySelectorAll('.think__new')) span.replaceWith(span.textContent);
      text.normalize();
      keepTailInView();
    },

    /**
     * The reasoning turned out to be the whole answer — show it as one.
     *
     * The server decided this (see `reasonedAloud` in `server/agent.js`) and
     * stored the turn with the words as its reply, so a reload already shows it
     * correctly. This is the live view catching up: without it the person who
     * watched the turn arrive still sees an empty bubble until they refresh,
     * and the two views of the same turn disagree.
     */
    adoptThinkingAsReply(text) {
      if (prose || !thinkingBlock) return;
      settleThought();
      parkedIn = null;
      thinkingBlock.remove();
      thinkingBlock = null;
      thinkingBody = null;
      thoughtHost?.remove();
      thoughtHost = null;
      api.appendText(text);
      api.flushText();
    },

    /**
     * Add to the reply, and repaint at most once a frame.
     *
     * This used to re-parse and re-insert the *whole* reply on every delta.
     * `renderMarkdown` is a line-scanning parse with a dozen regex passes over
     * the accumulated text, so running it per token is O(n²) in reply length: a
     * 20,000-character answer arriving four characters at a time is about 5,000
     * parses averaging 10,000 characters, each followed by throwing away and
     * rebuilding the entire prose subtree. It was the most expensive thing in
     * the client, on its hottest path.
     *
     * Two consequences were worse than the jank, because they are things a
     * person notices without knowing why: **you could not select text in a
     * streaming reply** — the selection was destroyed every token — and any
     * `<details>` a reply had opened snapped shut continuously.
     *
     * Coalescing to one paint per animation frame collapses ~16ms of tokens
     * into a single parse, which on a fast stream is a 10–50× cut with no
     * change to what is finally shown. `flushText` exists so the end of a turn
     * is never left waiting on a frame that may not come — a backgrounded tab
     * does not run rAF at all.
     */
    appendText(delta) {
      rawText += delta;
      RAW.set(wrap, rawText);
      if (!prose) {
        // Prose is the natural boundary between two pieces of work: the
        // assistant stopped acting and said something. Folding the steps either
        // side of that into one card would claim a structure the turn does not have.
        leaveRun();
        closeGroup();
        prose = el('div', 'prose');
        body.append(prose);
        ensureActions();
      }
      if (paintQueued) return;
      paintQueued = true;
      raf(() => {
        paintQueued = false;
        // `prose` can have been torn down by `resetText` between scheduling and
        // painting — a provider restarting the reply on another key does exactly
        // that — and painting into the removed node would resurrect the draft
        // this whole mechanism exists to discard.
        paintProse();
      });
    },

    /** Paint whatever is pending right now, without waiting for a frame. */
    flushText() {
      paintQueued = false;
      paintProse();
    },

    /** The answer, whole, in place of what streamed — the quality gate's correction (QC-001); its reasoning stays. */
    replaceText(text) {
      if (!prose) {
        api.appendText(String(text ?? ''));
        api.flushText();
        return;
      }
      rawText = String(text ?? '');
      paintQueued = false;
      paintProse();
    },

    /**
     * Throw away the prose written so far.
     *
     * A provider that restarts a reply on another key is replacing it, not
     * continuing it. Letting the replacement accumulate on top would be the
     * quiet kind of wrong: a reader has no way to tell a repeated paragraph
     * from an intended one, and might carry it off and use it.
     */
    resetText() {
      rawText = '';
      RAW.delete(wrap);
      // A restarted reply restarts its reasoning too. Both callers are `retry`
      // handlers, and keeping the abandoned attempt's thinking showed one trace
      // that contradicts itself partway through — the server now discards it
      // for the same reason (CODE-018).
      if (thinkingBlock) {
        thinkingBlock.remove();
        thinkingBlock = null;
        thinkingBody = null;
      }
      settleThought();
      parkedIn = null;
      thoughtHost?.remove();
      thoughtHost = null;
      // Cancel any frame still owed. Without this the queued paint would run
      // after the node was removed — harmless now that `appendText` re-checks
      // `prose`, but leaving a scheduled write to a discarded draft in flight is
      // not a thing to rely on being harmless.
      paintQueued = false;
      if (prose) {
        prose.remove();
        prose = null;
        wrap.querySelector(':scope > .msg__actions')?.remove();
      }
    },

    setPlan(steps) {
      let plan = body.querySelector('.plan');
      if (!plan) {
        plan = el('div', 'plan');
        // The heading was hard-coded English, which left the one panel the user
        // watches while they wait untranslated on a Vietnamese account.
        const heading = el('h4');
        heading.textContent = t('chat.plan');
        const list = el('ul');
        /**
         * The plan rewrites itself as the work moves, and a screen reader was
         * told none of it — the steps simply changed underneath. `polite`
         * announces the current step when it changes without interrupting
         * whatever is being read; `false` re-reads the whole list rather than
         * just the changed node, which is what makes "step 3 of 6" make sense.
         */
        list.setAttribute('aria-live', 'polite');
        list.setAttribute('aria-atomic', 'false');
        plan.append(heading, list);
        body.append(plan);
      }
      // Through the same rules the server applies, so a reloaded transcript
      // shows the plan that was shown live — see plan.js.
      plan.querySelector('ul').innerHTML = normalisePlan(steps)
        .map((s) => planItemHtml(s))
        .join('');
      // Keep the plan pinned above the prose it describes.
      body.prepend(plan);
    },

    /**
     * A card for a call the model is still writing.
     *
     * Between the moment a model names a tool and the moment its arguments are
     * complete there can be a minute or more — a 130-question quiz is a very long
     * `content` string — and all that showed was a status line that never moved.
     * This draws the card straight away with the same headline it will have, and
     * a size that grows as the arguments arrive. The real card replaces it when
     * the call is whole.
     */
    draftTool(name) {
      // Browser clicks are tiny and grouped into a run of steps; a draft card
      // between them would only flicker.
      const family = stepFamily(name);
      if ((family && family !== 'work') || WEB_TOOLS.has(name)) return null;
      /*
       * A command or a file can take a minute to write — a long script, a whole
       * module — so it gets a draft card like any long call. It stands after
       * the run it is about to join and does not end it: it is gone before the
       * call arrives (`clearDrafts` in app.js), and the call carries the run on.
       */
      if (family !== 'work') leaveRun();
      const { verb } = describeStep(name, {});
      const block = el('div', 'block tool tool--draft');
      block.setAttribute('role', 'status');
      const head = el('div', 'tool__draft');
      const size = el('span', 'tool__time');
      head.innerHTML = `${MARK_PENDING}<span class="tool__name">${escapeHtml(verb)}</span>`;
      head.append(size);
      block.append(head);
      body.append(block);
      return {
        progress(chars) {
          const kb = chars / 1024;
          size.textContent = t('chat.drafting', {
            size: kb >= 1 ? `${kb >= 100 ? Math.round(kb) : oneDecimal(kb)} KB` : `${chars} B`,
          });
        },
        remove() {
          block.remove();
        },
      };
    },

    /** Start a collapsed card for a tool call; returns a handle to complete it. */
    startTool(call) {
      if (WEB_TOOLS.has(call.name)) return startWeb(call);
      if (call.name === 'update_plan') return startPlanCard(call);
      const family = stepFamily(call.name);
      if (LOOKUP_TITLES[family]) return startLookup(call, family);
      if (family) return startStep(call, family);

      // A call that is not part of a run ends whatever run was in progress:
      // `read_file` between two browser actions really is a change of activity.
      leaveRun();
      closeGroup();

      // The headline is what was done; the function name and its arguments are
      // inside, one click away, for whoever wants them.
      const said = describeStep(call.name, call.input);
      let verb = said.verb;
      let detail = said.detail;
      const href = stepLink(call.input);
      /**
       * Drawn in two halves: markup for the parts that are markup, and a real
       * node for the argument, because when the argument is an address it is
       * an anchor with a listener on it and `innerHTML` cannot carry either.
       */
      const faceKind = TEAM_FACES[call.name];
      const paintHead = (mark, trailing = '') => {
        // A team step's face, once the Bot page has filled it in, stays through the repaint.
        const face = summary.querySelector('.stepface[data-filled]');
        summary.innerHTML = `${mark}<span class="tool__name">${escapeHtml(verb)}</span>`;
        if (faceKind && detail) summary.append(face || faceSlot(faceKind, detail));
        if (detail) summary.append(detailNode('tool__arg', detail, href));
        if (trailing) summary.insertAdjacentHTML('beforeend', trailing);
      };

      const block = el('details', 'block tool');
      const summary = el('summary');
      paintHead(MARK_PENDING);
      block.append(summary);

      const inner = el('div', 'block__body');
      inner.append(toolCallDetail(call));
      // Held rather than looked up: the arguments are a `pre` too, and they now
      // come first, so `querySelector('pre')` finds the call and the result
      // overwrites what it was called with.
      const output = el('pre');
      inner.append(output);
      block.append(inner);
      body.append(block);

      return {
        complete(result) {
          block.classList.toggle('tool--error', !!result.isError);
          if (result.isError) verb = failedVerb(call.name);
          // A hand-drawn picture: checked, or checked and held back for its redraw (drawingStep).
          else if (call.name === 'show_widget' && drawingStep(call.input, result)) verb = t(drawingStep(call.input, result));
          // A call on a file made before this page was opened: its result knows the name.
          if (call.input?.file_id && !call.input?.question && result.file?.name) detail = clip(result.file.name);
          const took = result.ms != null ? `<span class="tool__time">${ms(result.ms)}</span>` : '';
          paintHead(doneMark(call.name, !!result.isError), took);
          // A question's answer is read here, and nowhere beside it: the bubble this
          // used to draw said the same thing a second time (owner, 2026-11-04).
          output.textContent = forDisplay(result.content) || t('chat.noOutput');

          /*
           * The file as the model was shown it, before it could call the work done
           * (owner, 2026-11-04): so a person can see that it looked, and what at.
           */
          const looked = (result.pictures || []).filter((p) => p?.id).map((p) => asPicture(p, verb));
          if (looked.length) {
            registerPictures(block, () => looked);
            const strip = el('span', 'steps__thumbs');
            const { shown, more } = stripPictures(looked);
            if (more) {
              const plus = el('span', 'steps__more');
              plus.textContent = `+${more}`;
              plus.title = t('gallery.more', { n: more });
              strip.append(plus);
            }
            for (const picture of shown) strip.append(summaryThumb(picture, 'pic-thumb pic-thumb--head'));
            const note = el('span', 'tool__looked');
            note.textContent = t('work.looked');
            summary.append(note, strip);
            inner.prepend(...looked.map((picture) => pictureBody(picture)));
          }

          /**
           * A document came out of this call.
           *
           * The card goes beside the collapsed tool block rather than inside it:
           * the tool call is machinery nobody opens, and the file is the thing
           * that was asked for. A rewrite replaces the card for that same id, so
           * a document edited three times is one card, not four.
           */
          if (result.file?.id) placeFile(body, result.file);

          /**
           * A picture drawn into the conversation itself.
           *
           * Beside the tool block like a file card, for the same reason: the call
           * is machinery and the picture is the point. Unlike a file it is not
           * something to open — it is already open, which is what makes it the
           * right shape for "here is what I found" rather than "here is a report".
           */
          if (drawable(result.widget)) {
            const drawn = widgetNode(result.widget, result.name);
            // A drawing shown settles one held back before it in the turn (settleHeldDrawings).
            if (call.name === 'show_widget') drawn.dataset.drawing = 'shown';
            body.append(drawn);
          } else if (call.name === 'show_widget' && !result.isError && result.widget?.held && result.widget.markup) {
            // Held back for its redraw: kept here, out of sight, until its turn is over.
            const place = el('div', 'widget-held');
            place.hidden = true;
            body.append(
              holdUntilSettled(place, (verdict) => {
                if (verdict === 'shown') place.replaceWith(widgetNode(result.widget, result.name));
                else place.remove();
                const said = drawingStep(call.input, result, verdict);
                if (said) verb = t(said);
                paintHead(doneMark(call.name, false), took);
              }),
            );
          }

          /**
           * A schedule set up — or found already there — by this call.
           *
           * Beside the tool block for the reason the other two are: the call is
           * machinery, and "it is set for 07:30 every weekday, press here to
           * change it" is what was asked for.
           */
          if (result.schedule?.id) placeScheduleCard(body, result.schedule);
        },
      };
    },

    /** Rebuild from a persisted message when reloading a conversation. */
    /**
     * @param pending  this turn is still running, so a call with no result yet
     *   is waiting for one rather than lost.
     */
    hydrate(message, resultsByCallId, { pending = false, endsTurn = false } = {}) {
      if (message.route) turnRoute = message.route;
      if (message.thinking) {
        api.appendThinking(message.thinking, message.route?.thinking);
        api.finishThinking();
      }
      hydrating = true;
      try {
        hydrateCalls(message, resultsByCallId, pending);
      } finally {
        hydrating = false;
      }
      if (message.text) api.appendText(message.text);
      // Only the reply's last block carries the time it finished, so a long turn
      // is not a column of timestamps.
      api.finish(endsTurn && !pending ? message.createdAt : null);
      return api;
    },

    /**
     * The turn is over.
     *
     * A run of steps that is never closed stays expanded for the rest of the
     * conversation — a turn that finished an hour ago still drawn as though it
     * were working. Its mark settles with its steps; a step that never got a
     * result is settled by the caller (`abandonCalls` in app.js).
     */
    /** @param at  when the reply finished; shown beside its copy button. */
    finish(at = null) {
      // The last tokens of a reply may still be owed a frame. A turn that ends
      // must show all of what it said, not all but the final sentence.
      if (paintQueued) api.flushText();
      if (at) paintRoute();
      const row = wrap.querySelector(':scope > .msg__actions');
      const when = row && !row.querySelector('.msg__time') ? timeStamp(at) : null;
      if (when) row.prepend(when);
      // A turn can stop mid-thought; its run must not say "Thinking…" for ever.
      settleThought();
      closeGroup();
      // A block that holds a carried run without a step of its own — it ended
      // on reasoning, the turn stopped there — folds that run as well.
      if (lastStepRun?.wrap === wrap && lastStepRun.group !== group) {
        paintGroupSummary(lastStepRun.group);
        fold(lastStepRun.group);
      }
      // Sources the conversation cannot account for are marked once the reply
      // is whole; opening a chip checks again with whatever has loaded since.
      if (prose) auditCitations(prose);
    },
  };

  /** A saved turn's calls, each drawn and given the result it got. */
  function hydrateCalls(message, resultsByCallId, pending) {
    for (const call of message.toolCalls || []) {
      const result = resultsByCallId?.get(call.id);
      // Not run (server/stepOrder.js): nothing happened, so there is no row to draw.
      if (result?.skipped) continue;
      if (call.name === 'update_plan') api.setPlan(call.input?.steps);
      const handle = api.startTool(call);
      /*
       * No result, and nothing still running: the server was cut off before
       * the call could answer (a long deep research past the time limit).
       * That was drawn as a green tick over "no result" — a success that
       * never happened. It is said for what it is; a turn still running
       * leaves the card spinning until its result arrives.
       */
      if (result) handle.complete(result);
      else if (!pending) handle.complete({ content: t('chat.cutOff'), isError: true });
      else api.waiting.set(call.id, handle);
    }
  }

  return api;
}

/**
 * Where the earlier part of a conversation was folded up.
 *
 * Shown as a quiet rule rather than hidden, because the transcript the model
 * sees and the one you read have just parted company — and the moment that
 * happened is exactly the thing worth being able to point at when an answer
 * later seems to have forgotten something. The summary itself is behind the
 * disclosure: available, not in the way.
 */
export function summaryDivider(replaced, text) {
  const wrap = el('div', 'compacted');
  const line = el('div', 'compacted__line');
  // Two keys rather than a plural rule: this dictionary has no plural machinery
  // on purpose, and Vietnamese does not inflect the noun anyway.
  line.textContent =
    replaced === 1 ? t('chat.compactedOne') : t('chat.compacted').replace('{n}', String(replaced));
  wrap.append(line);

  if (text) {
    const fold = el('details', 'block compacted__fold');
    fold.append(el('summary', null, escapeHtml(t('chat.summaryFold'))));
    const body = el('div', 'block__body');
    const pre = el('pre');
    pre.textContent = text;
    body.append(pre);
    fold.append(body);
    wrap.append(fold);
  }
  return wrap;
}

/**
 * Why the reply above this line is not a finished answer.
 *
 * Drawn into the transcript rather than toasted, and that is the whole point of
 * it: a toast is gone in three seconds, and the question "was this answer cut
 * off?" is asked while scrolling back through a conversation an hour later. The
 * three outcomes it covers — truncated at the output cap, declined by a safety
 * classifier, blocked by a content filter — used to leave nothing behind at all,
 * so a half-written answer and a complete one looked the same for ever.
 *
 * `role="status"` rather than `alert`: it is worth announcing to a screen reader
 * when it appears, and it is not an interruption.
 */
export function stopNote(kind, text, onContinue = null) {
  const wrap = el('div', `stopnote stopnote--${kind || 'unknown'}`);
  wrap.setAttribute('role', 'status');
  const line = el('div', 'stopnote__line');
  line.textContent = text;
  wrap.append(line);

  /**
   * The way on, where the explanation is.
   *
   * Only for the stops that really can carry on — see `isResumable` on the
   * server. Offering it on a refusal would be a button that reproduces the
   * refusal, which is worse than no button.
   *
   * It removes itself before handing over: a second press would start a second
   * run against the same conversation, which the run lock refuses with a 409
   * and which reads as the button being broken.
   */
  if (onContinue) {
    const go = el('button', 'stopnote__go');
    go.type = 'button';
    go.textContent = t('chat.continue');
    go.addEventListener('click', () => {
      // `false` is "nothing started" — a run was still going — and then the
      // button stays, rather than vanishing having done nothing.
      if (onContinue() !== false) wrap.remove();
    });
    wrap.append(go);
  }

  return wrap;
}

/**
 * What is happening right now, under the transcript.
 *
 * `bar` adds an indeterminate progress track — a stripe that travels, with no
 * percentage on it, for a wait that has nothing to measure. (Folding the
 * earlier turns has its own bar, with a figure, in app.js `compactBar`.)
 */
export function statusLine(text, { bar = false } = {}) {
  const node = el('div', 'status-line');
  node.innerHTML =
    `<span class="spinner"></span><span>${escapeHtml(text)}</span>` +
    (bar ? '<span class="status-line__bar" role="presentation"><i></i></span>' : '');
  return node;
}

/**
 * Keep the two toast regions where they can be seen and heard. A modal <dialog> sits in the
 * browser's top layer, above anything in the page whatever its z-index, and makes everything
 * outside it inert — so a toast left in <body> is painted under Settings and not announced
 * either (review of the paid-key page, 2026-11-13: "Paid key saved." and every failure there
 * were invisible). While a modal is open the regions live inside it, so they are not inert, and
 * are shown as manual popovers, which puts them in the top layer above it: a sheet is a
 * containing block for `position: fixed` (its backdrop-filter) and clips (`overflow: hidden`), so
 * a plain fixed region inside it would sit at the sheet's top and be cut by its edge. They go
 * back to <body> as they were when it closes. Their role and aria-live stay as they are.
 *
 * Older engines are why nothing here may throw: a toast is often the last line of a failure path, and
 * a SyntaxError from it would stop the caller (final review, 2026-11-15). Without the Popover API
 * (Safari before 17) a region stays a plain child of the dialog: drawn at the sheet's top, above its
 * content, and not inert. Whatever an engine refuses while seating, the region goes back to the page.
 */
function seatToasts() {
  const open = openModals();
  const home = open.length ? open[open.length - 1] : document.body;
  for (const id of ['toasts', 'toasts-alert']) {
    const region = regionOf(id);
    try {
      seat(region, home);
    } catch {
      unseat(region);
    }
  }
}

function seat(region, home) {
  const moved = region.parentElement !== home;
  if (!moved && (home === document.body || popoverOpen(region))) return;
  unpop(region);
  if (moved) home.append(region);
  if (home !== document.body && typeof region.showPopover === 'function') {
    region.setAttribute('popover', 'manual');
    region.showPopover();
  }
}

/** Back in the page, out of any top layer: where index.html has it. */
function unseat(region) {
  unpop(region);
  if (region.parentElement !== document.body) document.body.append(region);
}

function unpop(region) {
  if (!region.hasAttribute('popover')) return;
  if (popoverOpen(region)) region.hidePopover?.();
  region.removeAttribute('popover');
}

// `:popover-open` needs Safari 17 / Chrome 114, `:modal` Safari 15.6 / Chrome 105; an engine that does not know a
// pseudo-class throws from matches() and querySelectorAll() instead of answering no.
function popoverOpen(node) {
  try {
    return node.matches(':popover-open');
  } catch {
    return false;
  }
}

// `dialog[open]` also counts a dialog opened with show(), which is rare here and only means a toast drawn inside it.
function openModals() {
  try {
    return [...document.querySelectorAll('dialog:modal')];
  } catch {
    return [...document.querySelectorAll('dialog[open]')];
  }
}

/**
 * A toast region by id, made again when the page does not have it: a dialog that removes itself
 * (bots-porting.js) takes anything seated inside it along, and a toast must never be lost or throw
 * for want of its region. Same id, class, role and aria-live as index.html.
 */
function regionOf(id) {
  const found = document.getElementById(id);
  if (found) return found;
  const alert = id === 'toasts-alert';
  const made = el('div', alert ? 'toasts toasts--alert' : 'toasts');
  made.id = id;
  made.setAttribute('aria-live', alert ? 'assertive' : 'polite');
  if (alert) made.setAttribute('role', 'alert');
  document.body.append(made);
  return made;
}

// A dialog closing does not bubble, but it can be heard on the way down — before the dialog's own
// listener, which may remove it (bots-porting.js). So the regions are taken out of it here, at once,
// not on a timer, or they go with it. One listener for the page.
if (typeof document !== 'undefined') document.addEventListener('close', (event) => {
  const dialog = /** @type {any} */ (event.target);
  if (dialog?.localName !== 'dialog') return;
  for (const id of ['toasts', 'toasts-alert']) {
    const region = document.getElementById(id);
    if (region && dialog.contains(region)) unseat(region);
  }
  seatToasts();
}, true);

/**
 * @param {string} message
 * @param {string} [kind]  'info', 'ok' or 'error'
 * @param {{ ms?: number }} [options]  how long it stays; longer for a notice that has to be read
 */
export function toast(message, kind = 'info', { ms } = {}) {
  // An error goes to the assertive region: it is why the thing the user just
  // asked for did not happen, and a polite announcement queues behind whatever
  // is being read — which for a streaming reply is a long time.
  seatToasts();
  const host = regionOf(kind === 'error' ? 'toasts-alert' : 'toasts');

  // Repeating the same message stacks noise without adding information — the
  // second click of a failing button should not double the wall of red.
  // Checked across both regions, so a message cannot appear once in each.
  for (const region of ['toasts', 'toasts-alert']) {
    const node = document.getElementById(region);
    for (const existing of node ? node.children : []) {
      if (existing.dataset.message === message) return;
    }
  }

  // 'ok' is a success: the same toast with a green edge, as an error has a red one.
  const node = el('div', `toast${kind === 'error' ? ' toast--error' : kind === 'ok' ? ' toast--ok' : ''}`);
  node.dataset.message = message;
  node.textContent = message;
  host.append(node);
  setTimeout(() => node.remove(), ms || (kind === 'error' ? 6500 : 3200));
}

/**
 * Say something to a screen reader only (UI-008): a success the screen already
 * shows another way — a tick on the button, a tile in its new place. Emptied
 * first, so the same words a second time are read a second time.
 */
export function announce(message) {
  const host = document.getElementById('announcer');
  if (!host) return;
  host.textContent = '';
  setTimeout(() => {
    host.textContent = message;
  }, 60);
}

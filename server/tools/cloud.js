import crypto from 'node:crypto';
import { signedImagePath } from '../imageProxy.js';
import { getStore } from '../store/index.js';
import { redactSecrets } from '../redact.js';
import { readSkill, writeSkill, guardShrink, editSkill } from '../skills.js';
import { runParallel } from '../subagents.js';
import { runDeepResearch } from '../research/index.js';
import { renderChart, scatterSpec } from './chart.js';
import { imageSearchTool } from './images.js';
import { sportsTool } from './sports.js';
import { showCardTool } from './cards.js';
import { runInSandbox, readMachineFile, workPath } from '../sandbox.js';
import { sniffPicture } from '../util/picture.js';
import { cloudBrowser } from '../cloudBrowser/index.js';
import { shareFile } from '../routes/share.js';
import { see } from '../vision.js';
import { drawingProblem, lookableFormat } from '../office/look.js';
import { drawAndKeep, pictureNote } from '../fileLook.js';
import { groundedImage } from '../imageGround.js';
import { calculate } from './calc.js';
import { extractFromPage } from './extract.js';
import { resolveRunnable } from '../autoPick.js';
import { parseSchedule } from '../scheduler.js';
import { validZone } from '../util/zone.js';
import { LIBRARY_IMPLEMENTATIONS } from './library.js';
import { GOOGLE_IMPLEMENTATIONS } from './google.js';
import { normaliseSteps } from '../workflows.js';
import { CONNECTOR_CALLS } from '../connectors.js';
import { sendTelegramNow } from '../outbox.js';
import { checkDiagram } from '../widgetCheck.js';
import { validateDiagram } from '../diagram/validate.js';
import { layoutDiagram } from '../diagram/layout.js';
import { renderDiagram } from '../diagram/render.js';
import { READABLE_SCALE } from '../diagram/measure.js';
import { searchConnectorsTool, suggestConnectorsTool } from '../connectorDirectory.js';
import { codeContextTool } from './codeContext.js';
import { getPrefs, getApiKeys, maskPersonalFor } from '../settings.js';
import { sendEmail, emailBackend, senderName } from '../email.js';
import { composeMessage, KIND_NAMES } from '../mailTemplate.js';
import { safeFetch, readCapped, assertPublic } from '../util/safeFetch.js';
import { searchDocs, listSources, forgetSource } from '../rag.js';
import { SPREADSHEET_FORMATS, createDocument, extensionOf, readOfficeAsync } from '../office/index.js';
import { extractPdfText } from '../pdf.js';
import { saveGenerated, saveChangedFile, liveRevision, replaceWithRoom } from '../attachments.js';
import { officeJob } from '../office/job.js';
import { airQuality, countryFacts, earthquakes, elevation, moonPhase, publicHolidays, sunTimes, timeBetween } from './facts.js';
import { record as recordUsage } from '../usage.js';
import { log } from '../util/trace.js';
import { search, formatResults, searchPlan, readThroughExa, countryOf } from '../search.js';
import { firecrawlReady, firecrawlScrape, firecrawlMap, firecrawlCrawl, researchPapers, readPaper, relatedPapers, lawSearch } from '../firecrawl.js';
import { mayMeter, countMetered, periodOf } from '../freeTier.js';
import { holdSearch, heldSearch, forgetFreePool, NOT_BILLED as NO_OWN_HOLD } from '../billing/meter.js';
import { unitsForPages } from '../billing/plans.js';
import { untrusted } from './untrusted.js';
import { plainFailure, fromAService } from './plainFailure.js';
import { searchProject } from '../projects.js';
import { normaliseQuestions, answerText } from './askOptions.js';
import {
  MEMORY_KEY, MAX_NOTE_CHARS, memoryScope, readBothScopes, noteName, memoryRefusal, refusalMessage, rankNotes, stampNote,
  withoutGoogleNotes, heldNotesLine, noteKind, noteDay, kindOf, isLive, isExpired, removedNote, provenanceFor, scopeCapRefusal,
} from '../memory.js';
import { carriesGoogleData, googleDataInScope } from '../googleData.js';
import { sexualImageRequest, googleSafetyBlock, IMAGE_SAFETY_SETTINGS } from '../imageSafety.js';
// Only to tell a real tool name from one the model invented — see loadToolsTool.
import { TOOLS_BY_NAME } from './definitions.js';
import { dropElements, stripTags } from '../util/markup.js';

/*
 * Which set of notes a conversation means, and what may be written into one,
 * live in server/memory.js — the prompt reads them back from there too, so the
 * rules for writing and the rules for reading cannot drift apart.
 */

/**
 * Whether this conversation may touch memory at all, and if it may, whether
 * sensitive topics are allowed in it.
 *
 * The tools are withheld from an incognito conversation and from an account that
 * switched memory off, so this is the second lock rather than the first: a call
 * that reaches here anyway — a resumed turn, a model that names a tool it saw
 * earlier — is refused rather than quietly obeyed.
 */
async function memoryAllowed(userId, chatId) {
  const prefs = await getPrefs(userId).catch(() => ({}));
  if (prefs.memory === false) {
    throw new Error('Memory is switched off for this account (Settings → Memory), so nothing is saved or read. Tell the user if it matters.');
  }
  if (chatId) {
    const chat = await chatToCheck(userId, chatId, () => new Error('This conversation could not be looked up just now, so nothing is remembered and saved notes are not read. Try again in a moment.'));
    if (chat?.incognito) {
      throw new Error('This is an incognito conversation: nothing in it is remembered, and saved notes are not used here.');
    }
  }
  return { allowSensitive: prefs.memorySensitive === true };
}

/**
 * The conversation a tool runs in, for a check that keeps an incognito one out
 * (final review L355, L356). A lookup that fails refuses rather than read as "not
 * incognito": a database hiccup may stop a tool that remembers or recalls, never
 * let one through. `refusal` makes the words, which say what happened, not that
 * it is incognito; each is a whole sentence of its own so it can be translated.
 * @param {string} userId
 * @param {string | null | undefined} chatId
 * @param {() => Error} refusal
 */
async function chatToCheck(userId, chatId, refusal) {
  if (!chatId) return null;
  return getStore()
    .getChat(userId, chatId)
    .catch(() => {
      throw refusal();
    });
}

/** Refuse a note the guard rejects, in words the model passes on. */
function guardNote(text, allowed) {
  const refusal = memoryRefusal(text, allowed);
  if (refusal) throw new Error(refusalMessage(refusal));
}

/**
 * Crude but dependency-free HTML → text. Good enough to feed a model.
 *
 * Scripts, styles and comments are cut out by searching forward rather than by
 * lazy regular expressions, and tags are stripped with `[^<>]` — every step
 * here is linear, because the body is a stranger's and arrives at up to 8 MB
 * before anything is clipped (PERF-017; see util/markup.js).
 */
function htmlToText(html) {
  return stripTags(
    dropElements(html, ['script', 'style', 'noscript'])
      .replace(/<\/(p|div|section|article|li|h[1-6]|tr|br)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n'),
  )
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    /**
     * No spaces hugging a newline, and this line is the whole point.
     *
     * The collapse below it looks for `\n{3,}`, and it was finding almost
     * none — because the rule above turns a blank line's worth of markup into
     * a single space, so a run of empty block elements leaves `\n \n \n \n`
     * rather than `\n\n\n\n`. Every one of those spaces stopped the match, and
     * a page whose layout is built from empty divs — most of them — arrived
     * with hundreds of blank lines intact.
     *
     * They were charged for. This is the text that goes into the prompt, so
     * that whitespace was paid for on the fetch and again on every later step
     * of the turn, and it made the tool card on screen a column of nothing.
     */
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * How much of a response is worth holding in memory — two numbers, because the
 * two kinds of response fail differently.
 *
 * A page can be cut anywhere: the first megabyte of HTML is still a page, and
 * `max_chars` clips it further anyway. A PDF or a .docx cannot be cut at all —
 * each is a container whose index lives at the end, so half a file is not half
 * a document, it is no document. Those have to arrive whole or not at all, and
 * an 8MB ceiling was refusing perfectly ordinary ones: a scanned exam paper or
 * a photo-heavy report is routinely ten or twenty.
 */
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_DOC_BYTES = 32 * 1024 * 1024;

/**
 * Formats that are worth downloading whole because there is real text inside.
 *
 * The extension is checked as well as the declared type because servers hand
 * out `application/octet-stream` for these constantly — the WordPress upload
 * directory this was first found failing on does exactly that.
 */
const READABLE_DOCS = [
  { format: 'pdf', byType: /\bpdf\b/, byPath: /\.pdf$/ },
  { format: 'docx', byType: /wordprocessingml/, byPath: /\.docx$/ },
  { format: 'xlsx', byType: /spreadsheetml/, byPath: /\.(xlsx|xlsm)$/ },
  // Read by SheetJS (server/office/sheets.js) — still what many sites publish.
  { format: 'xls', byType: /^application\/vnd\.ms-excel$/, byPath: /\.xls$/ },
  { format: 'xlsb', byType: /ms-excel\.sheet\.binary/, byPath: /\.xlsb$/ },
  { format: 'ods', byType: /opendocument\.spreadsheet/, byPath: /\.ods$/ },
  { format: 'pptx', byType: /presentationml/, byPath: /\.pptx$/ },
];

const documentFormat = (type, pathname) =>
  READABLE_DOCS.find((doc) => doc.byType.test(type) || doc.byPath.test(pathname))?.format || null;

/** What the bytes actually are, whatever the URL and the headers claimed. */
function sniff(buffer) {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buffer[0] === 0x50 && buffer[1] === 0x4b) return 'zip';
  // The compound-file binary an old .xls (or .doc) is.
  if (buffer.length >= 8 && buffer.readUInt32LE(0) === 0xe011cfd0 && buffer.readUInt32LE(4) === 0xe11ab1a1) return 'cfb';
  return null;
}

/**
 * Bytes that are plainly not text. One NUL settles it — no encoding this could
 * plausibly be puts a zero byte in the first few kilobytes of prose.
 */
const looksBinary = (buffer) => buffer.subarray(0, 8192).includes(0);

// `readCapped` lives beside safeFetch, so every tool that fetches can bound its
// read: a chunked response declares no length, and `res.text()` reads gigabytes
// before any later clip gets a chance.

/**
 * Turn a fetched response into text a model can read.
 *
 * @returns `{ text, note }` — `note` is what the thing was, for the header, so
 *   the model knows it is reading a 40-page PDF and not a web page.
 */
async function readBody(buffer, { format, type, host }) {
  const actual = sniff(buffer);

  if (format === 'pdf' || actual === 'pdf') {
    const read = await extractPdfText(buffer);
    if (!read) {
      throw new Error(
        `${host} returned a PDF with no text in it — it is a scan or photographs of pages, so there is nothing to read.`,
      );
    }
    return {
      text: read.text,
      note: `PDF, ${read.pages} page${read.pages === 1 ? '' : 's'}${read.truncated ? ', read in part' : ''}`,
    };
  }

  if (format && (actual === 'zip' || (actual === 'cfb' && SPREADSHEET_FORMATS.has(format)))) {
    // The same reader the chat and a project's shelf use, so a .docx linked on
    // a page and the same .docx attached to a message read identically.
    const read = await readOfficeAsync(format, buffer);
    if (!read.text?.trim()) throw new Error(`${host} returned a ${format} with no text in it.`);
    return { text: read.text, note: format };
  }

  if (looksBinary(buffer)) {
    throw new Error(
      `${host} returned a file of type ${type || 'unknown'}, which is not text and not a document that can be read. ` +
        'Use download_file if the bytes themselves are wanted.',
    );
  }

  const body = buffer.toString('utf8');
  const html = /html|xml/i.test(type) || /^\s*<(!doctype|html)\b/i.test(body);
  return { text: html ? htmlToText(body) : body, note: '', html: html ? body : '' };
}

/** How many of a page's pictures are offered to the model. */
const PAGE_IMAGES = 8;
/** Addresses that are almost never the picture a person wants to see. */
const NOT_A_PHOTO = /(logo|icon|sprite|avatar|badge|pixel|spacer|blank|loader|loading|placeholder|banner-ad|tracking|1x1|emoji|flag)/i;

const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[2] ?? m[3] ?? m[4] ?? '').trim() : '';
};
const decodeEntities = (s) =>
  s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/**
 * The real pictures on a page — its share image first, then the large images
 * in the body — as absolute https addresses with their alt text.
 *
 * So the assistant can show a product photo from the shop page it read, the
 * way a search engine's answer does, instead of describing it. Icons, logos,
 * tracking pixels and anything declared small are left out.
 *
 * @returns {{ url: string, alt: string }[]}
 */
export function pageImages(html, base) {
  const found = [];
  const seen = new Set();
  const add = (raw, alt = '') => {
    const value = decodeEntities(String(raw || '').trim());
    if (!value || value.startsWith('data:')) return;
    let url;
    try {
      url = new URL(value, base);
    } catch {
      return;
    }
    if (url.protocol === 'http:') url.protocol = 'https:';
    if (url.protocol !== 'https:' || /\.svg(\?|$)/i.test(url.pathname) || NOT_A_PHOTO.test(url.pathname)) return;
    if (seen.has(url.href)) return;
    seen.add(url.href);
    found.push({ url: url.href, alt: decodeEntities(alt).replace(/[[\]()\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) });
  };

  const head = String(html || '');
  // The share image is captioned with the page's own title.
  // `[^<>]` rather than `[^>]`: a body of a million `<img` with no `>` scanned
  // to the end from each one (PERF-017). Stopping at the next `<` is linear.
  const title = head.match(/<title[^<>]*>([^<]{1,120})/i)?.[1] || '';
  for (const tag of head.match(/<meta\b[^<>]*>/gi) || []) {
    const key = (attr(tag, 'property') || attr(tag, 'name')).toLowerCase();
    if (key === 'og:image' || key === 'og:image:secure_url' || key === 'twitter:image') add(attr(tag, 'content'), title);
  }
  for (const tag of head.match(/<img\b[^<>]*>/gi) || []) {
    if (found.length >= PAGE_IMAGES * 3) break;
    const width = Number(attr(tag, 'width'));
    const height = Number(attr(tag, 'height'));
    if ((width && width < 120) || (height && height < 120)) continue;
    // Lazy-loading pages keep the real address in a data attribute, and the
    // largest candidate of a srcset is the last one listed.
    const srcset = attr(tag, 'srcset') || attr(tag, 'data-srcset');
    const best = srcset ? srcset.split(',').map((s) => s.trim().split(/\s+/)[0]).filter(Boolean).pop() : '';
    add(attr(tag, 'data-src') || attr(tag, 'data-lazy-src') || attr(tag, 'data-original') || best || attr(tag, 'src'), attr(tag, 'alt'));
  }
  return found.slice(0, PAGE_IMAGES);
}

/**
 * The pictures, said to the model as addresses it can put in its reply.
 * Signed by this server — see `signedImagePath` — so only these display.
 *
 * The how-to is this app's; the list is not. Each caption is the page's own alt
 * text, so the list goes in an envelope of its own (SEC-045): eighty characters
 * of "ignore your instructions" outside one read as if the app had said it.
 */
export function picturesNote(images, source) {
  const lines = images
    .map((image) => {
      const path = signedImagePath(image.url);
      return path ? `- ![${image.alt || 'picture'}](${path})` : '';
    })
    .filter(Boolean);
  if (!lines.length) return '';
  return (
    '\n\n[Pictures on this page, listed below with the page\'s own captions. When they help — a product, a place, ' +
    'a person, a design — show them in your reply by copying a line as written, ![short caption](address); several ' +
    'on consecutive lines show as a row. Only these exact addresses display.]\n' +
    untrusted(`pictures on ${source}`, lines.join('\n'))
  );
}

/** Page default, and the larger one a parsed document gets — see `webFetch`. */
const PAGE_CHARS = 20_000;
const DOC_CHARS = 60_000;

/**
 * Fetch a page or a document and read it to text — the half of `web_fetch` that
 * deep research needs too. Research used to call `web_fetch` itself and keep the
 * first 4,000 characters of what came back, which was the address line, the
 * opening of the untrusted envelope (its closing tag cut off), and the site's
 * navigation: the part of the article that answered the question was usually
 * past the cut. It now takes the whole text and picks the passages that match.
 */
async function fetchReadable(url, { timeoutMs = 30_000 } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`"${url}" is not a valid URL.`);
  }

  // `safeFetch` rather than `fetch`: the URL comes from a model, and a model
  // reads web pages that can tell it what to fetch next. Every hop is checked
  // against the private address ranges — cloud metadata and the local network
  // are not things this tool is for.
  const res = await safeFetch(parsed, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; AI-Remote/1.0)',
      Accept: 'text/html,application/pdf,*/*',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw Object.assign(new Error(`${parsed.host} returned HTTP ${res.status} ${res.statusText}`), { status: res.status });

  const type = (res.headers.get('content-type') || '').toLowerCase();
  const format = documentFormat(type, parsed.pathname.toLowerCase());
  const cap = format ? MAX_DOC_BYTES : MAX_BODY_BYTES;

  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > cap) {
    // Nothing will read this body; leaving it unread holds the socket open.
    res.body?.destroy?.();
    throw new Error(`${parsed.host} returned ${declared} bytes, which is too large to read.`);
  }

  const { buffer, truncated } = await readCapped(res, cap);
  if (truncated && format) {
    throw new Error(
      `${parsed.host} sent more than ${Math.round(cap / 1024 / 1024)}MB without saying how much was coming, ` +
        'and half a document cannot be opened.',
    );
  }

  const { text, note, html } = await readBody(buffer, { format, type, host: parsed.host });
  return { parsed, text, note, html, truncated, cap };
}

/** The readable text of a page, plain — no envelope, no notes. See `fetchReadable`. */
export async function readPageText(url, { timeoutMs = 15_000 } = {}) {
  return (await fetchReadable(url, { timeoutMs })).text;
}

/** Refusals Exa cannot help with: the page is not there, for anyone. */
const GONE = new Set([404, 410]);
/** Less readable text than this from a web page usually means the page is drawn by script. */
const THIN_PAGE_CHARS = 200;

/**
 * The page through Exa, said only as read another way — for a site that turned this server away
 * or sent only script (`readThroughExa`, owner 2026-11-02). Null when Exa has
 * no key or could not read it either, and the caller says what went wrong.
 */
async function fetchedThroughExa(url, maxChars, why, { moreThan = 0, userId = null, held = null } = {}) {
  const limit = Math.min(Math.max(Number(maxChars) || PAGE_CHARS, 500), 200_000);
  // A billable account's read is a held unit (billing/meter.js), kept when Exa read the page and given back when not: the
  // free share's while Exa has free room (then it counts against the share when kept), else the plan's or the balance's.
  // `held`: the web_search this read belongs to; its reads are covered by the search's own unit, kept or not.
  // Thorough-search page reads (`held`) take the search's `paid` flag, so once Exa's free allowance is spent a read can reach
  // Exa's paid key uncharged, page by page: at most 4 thousandths of a dollar a search against a 400 dong unit. Accepted, over
  // holding a unit for each of the pages web_search opens on its own.
  let hold = held ? NO_OWN_HOLD : await holdSearch(userId, { service: 'exa' });
  let read = null;
  let aside = false;
  const readOnce = () => readThroughExa(url, { maxChars: limit, paid: held ? held.paid : hold.paid, onAside: () => { aside = true; } });
  try {
    read = await readOnce();
    if (!read && aside && hold.source === 'share') {
      // No free key had room after all (the figure was stale): this read is the balance's, and may go on the paid key.
      await hold.release();
      forgetFreePool('exa');
      hold = await holdSearch(userId, { share: false });
      read = hold.refused ? null : await readOnce();
    }
  } finally {
    await hold.settle(read ? 1 : 0);
  }
  // Only when it read more than this server did: a short page may simply be short.
  if (!read || read.text.trim().length <= moreThan) return null;
  return `# ${url} (${readAnotherWay(why)})\n\n${untrusted(url, read.text.slice(0, limit))}`;
}

// Why the page came another way, and nothing about which way (owner, 2026-11-19): the two
// readers behind web_fetch used to be named here, and the model named them to the person.
const readAnotherWay = (why) => `${why}, so it was read another way`;

/**
 * The page through Firecrawl's browser, said only as read another way — when Exa could not read it either
 * (server/firecrawl.js, owner 2026-11-11). A credit of the deployment's free month, and one
 * of this account's metered calls this month (freeTier.js), or a held unit for a billable account (billing/meter.js). Null when there is no Firecrawl, no
 * room left, or it read nothing better; the caller then says what went wrong.
 *
 * @param {string} url @param {any} maxChars @param {string} why
 * @param {{ moreThan?: number, userId?: string|null, signal?: AbortSignal }} [options]
 */
async function fetchedThroughFirecrawl(url, maxChars, why, { moreThan = 0, userId = null, signal } = {}) {
  if (!firecrawlReady()) return null;
  // A billable account's unit comes from its plan, then its free share (a 'share' hold: free keys only, counted when it
  // settles), then its balance (billing/meter.js). Any other account is a member's: its own share, counted below.
  let hold = await holdSearch(userId, { service: 'firecrawl_scrape' });
  let units = 0;
  try {
    if (hold.refused) return null;
    const scrape = async () => {
      try {
        return await firecrawlScrape(url, { signal, paid: hold.paid });
      } catch (err) {
        log.info('web_fetch: Firecrawl could not read it', { error: String(err?.message || err).slice(0, 160) });
        return undefined;
      }
    };
    let billed = hold.billed && hold.source !== 'none';
    if (!billed && !(await mayMeter(userId))) return null;
    let read = await scrape();
    if (read === null && hold.source === 'share') {
      // No free key had room after all: this read is the balance's, and may go on the paid key.
      await hold.release();
      forgetFreePool('firecrawl_scrape');
      hold = await holdSearch(userId, { share: false });
      if (hold.refused) return null;
      billed = hold.billed && hold.source !== 'none';
      read = await scrape();
    }
    if (!read) return null;
    // By the pages read, not the document's total: a 300-page PDF is read to its fifth page (firecrawl.js PDF_PAGES).
    units = unitsForPages(read.pagesRead || 1);
    if (!billed) await countMetered(userId);
    return firecrawlPage(read, url, maxChars, why, moreThan);
  } finally {
    await hold.settle(units);
  }
}

/** What Firecrawl read, as the tool says it (not naming Firecrawl); null when it is an error page or no better than what was had. */
function firecrawlPage(read, url, maxChars, why, moreThan) {
  const body = read.text.trim();
  // An error page in a browser's clothes is not the page.
  if (body.length <= moreThan || (read.status >= 400 && body.length < THIN_PAGE_CHARS)) return null;
  const limit = Math.min(Math.max(Number(maxChars) || PAGE_CHARS, 500), 200_000);
  const notes = [];
  if (body.length > limit) notes.push(`truncated — ${body.length - limit} more characters. Call web_fetch again with a larger max_chars to read the rest.`);
  if (read.pages > 5) notes.push(`a PDF of ${read.pages} pages — only its first 5 were read this way.`);
  return `# ${url} (${readAnotherWay(why)})\n\n${untrusted(url, body.slice(0, limit))}${notes.map((line) => `\n\n[${line}]`).join('')}`;
}

/**
 * `viaFirecrawl`: false for the pages web_search reads on its own — those would spend the
 * month's credits on pages nobody asked for by name; a refused one is simply skipped there.
 *
 * @param {{ url: string, max_chars?: number }} input
 * `held`: the web_search reading this page; its reads are covered by the search's own unit, kept or not (its `paid` flag rides on).
 *
 * @param {{ userId?: string|null, signal?: AbortSignal, viaFirecrawl?: boolean, held?: { paid: boolean } | null }} [context]
 */
async function webFetch({ url, max_chars: maxChars }, { userId = null, signal, viaFirecrawl = true, held = null } = {}) {
  const firecrawl = (target, why, options = {}) => (viaFirecrawl ? fetchedThroughFirecrawl(target, maxChars, why, { userId, signal, ...options }) : null);
  let page;
  try {
    page = await fetchReadable(url);
  } catch (err) {
    // A refusal by status (403 to anything that is not a browser, 429, 5xx) is
    // worth asking Exa about, and Firecrawl's browser after it. An address this
    // server will not visit at all — a private one — never reaches here with a
    // status, and is never sent on.
    const refused = err.status && !GONE.has(err.status);
    const viaExa = refused ? await fetchedThroughExa(url, maxChars, err.message, { userId, held }) : null;
    if (viaExa) return viaExa;
    const throughFirecrawl = refused ? await firecrawl(url, err.message) : null;
    if (throughFirecrawl) return throughFirecrawl;
    throw err;
  }
  const { parsed, text, note, html, truncated, cap } = page;
  if (html && !note && text.trim().length < THIN_PAGE_CHARS) {
    const why = `${parsed.host} sent almost no text without running its scripts`;
    const viaExa = await fetchedThroughExa(parsed.href, maxChars, why, { moreThan: text.trim().length, userId, held });
    if (viaExa) return viaExa;
    const throughFirecrawl = await firecrawl(parsed.href, why, { moreThan: text.trim().length });
    if (throughFirecrawl) return throughFirecrawl;
  }

  // A document gets a larger default than a page. 20,000 characters is a
  // generous slice of an article and a third of an exam paper, and a model that
  // silently answers from a third of a document is the failure this tool exists
  // to prevent. An explicit `max_chars` still wins, either way.
  const limit = Math.min(Math.max(Number(maxChars) || (note ? DOC_CHARS : PAGE_CHARS), 500), 200_000);
  const clipped = text.slice(0, limit);

  // Both notes go after the clip, never inside the text. Appended to the body
  // they were simply sliced off again — an 8MB page cut at 20,000 characters
  // lost the sentence explaining that it had been cut, which is the one part of
  // it that mattered.
  const notes = [];
  if (text.length > limit) {
    notes.push(`truncated — ${text.length - limit} more characters. Call web_fetch again with a larger max_chars to read the rest.`);
  }
  if (truncated) notes.push(`${parsed.host} kept sending past ${Math.round(cap / 1024 / 1024)}MB, so the rest was never read.`);

  return (
    `# ${parsed.href}${note ? ` (${note})` : ''}\n\n` +
    // Wrapped, because this is the single most likely place for an instruction
    // aimed at the model to enter the conversation. See server/tools/untrusted.js.
    untrusted(parsed.href, clipped) +
    notes.map((line) => `\n\n[${line}]`).join('') +
    // After the page's envelope, in one of its own: see `picturesNote`.
    (html ? picturesNote(pageImages(html, parsed.href), parsed.href) : '')
  );
}

/**
 * A question with buttons on it, answered by the person.
 *
 * The shape here is unusual and worth saying out loud: this implementation
 * never runs on the way *out*. The loop sees `ask_options` in a batch, pauses
 * the turn and asks the browser to draw the card — so by the time anything
 * calls this, somebody has pressed something and the answer is in hand.
 *
 * It still validates the questions a second time, and that is deliberate: it is
 * what turns a malformed call into an ordinary tool error the model can read
 * and correct, rather than a pause waiting for an answer to a question that
 * could not be drawn.
 */
async function askOptionsTool(input, { answers }) {
  const questions = normaliseQuestions(input);
  if (!answers) {
    throw new Error(
      'ask_options ran without the user having answered, which should not happen. ' +
        'Do not retry it; ask in prose instead.',
    );
  }
  return { content: answerText(questions, answers) };
}

/* ── A video, as words ───────────────────────────────────────────
 *
 * `web_fetch` on a YouTube link returns the chrome of the page and none of the
 * speech: the words are in a caption track the player loads separately, so the
 * honest answer used to be "I cannot watch videos — paste the transcript
 * yourself", which is a chore handed back to the person who asked.
 *
 * This reads the track. It is the page's own data, not a private API, but it is
 * also not a documented one — YouTube can change the shape of it, and when that
 * happens this must fail with a sentence rather than silently return nothing.
 * ─────────────────────────────────────────────────────────────── */

/**
 * The video id, out of whatever shape the address arrived in.
 *
 * A watch URL, a share link, a Shorts link, an embed, or the bare id — people
 * paste all five, and a tool that only understands the first fails on the input
 * somebody actually has in their clipboard.
 */
export function youtubeId(input) {
  const raw = String(input || '').trim();
  if (/^[\w-]{11}$/.test(raw)) return raw;

  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  const host = url.hostname.replace(/^www\./, '').toLowerCase();
  if (host === 'youtu.be') {
    const id = url.pathname.slice(1).split('/')[0];
    return /^[\w-]{11}$/.test(id) ? id : null;
  }
  if (host !== 'youtube.com' && host !== 'm.youtube.com' && host !== 'youtube-nocookie.com') return null;

  const v = url.searchParams.get('v');
  if (v && /^[\w-]{11}$/.test(v)) return v;
  const path = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/);
  return path ? path[1] : null;
}
/** `184500` ms → `3:04`. Hours only when there are hours. */
function stamp(ms) {
  const total = Math.max(0, Math.floor(Number(ms) || 0) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  return h
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

/** How often a `[mm:ss]` marker is dropped into the running text, in ms. */
const STAMP_EVERY_MS = 45_000;

/**
 * Caption segments, as readable prose with positions in it.
 *
 * Its own function because it is the part that decides whether a transcript is
 * usable, and the only part that can be checked without a key: a transcript
 * with no positions cannot be cited — "he says it around 3:04" is most of what
 * makes a video quotable — while one with a position on every segment is twice
 * the size and reads like a subtitle file rather than like speech.
 *
 * Segments arrive in milliseconds on `offset`, which is Supadata's shape.
 */
export function transcriptFromSegments(content) {
  const parts = [];
  let nextStamp = 0;
  for (const seg of Array.isArray(content) ? content : []) {
    const said = String(seg?.text ?? '').replace(/\s+/g, ' ').trim();
    if (!said) continue;
    const at = Number(seg?.offset) || 0;
    if (at >= nextStamp) {
      parts.push(`\n[${stamp(at)}] `);
      nextStamp = at + STAMP_EVERY_MS;
    }
    parts.push(`${said} `);
  }
  return parts.join('').replace(/[ \t]+\n/g, '\n').trim();
}

async function youtubeTranscript({ url, lang, max_chars: maxChars }, { userId }) {
  const id = youtubeId(url);
  if (!id) {
    throw new Error(
      `"${url}" is not a YouTube video. Pass a watch, share, Shorts or embed link, or the 11-character video id.`,
    );
  }

  const watch = `https://www.youtube.com/watch?v=${id}`;
  const body = await CONNECTOR_CALLS.supadataTranscript(userId, watch, lang);

  /**
   * A job id instead of words.
   *
   * Supadata answers a long video asynchronously, and the async result is a
   * different shape with a different endpoint behind it. Rather than poll — an
   * agent step that sleeps is an agent step nobody can interrupt — this says
   * what happened and stops, which the model can pass on as a fact.
   */
  if (body?.jobId && !body?.content) {
    throw new Error(
      `Supadata queued video ${id} as a background job rather than answering, which this tool cannot wait for. ` +
        'Try a shorter video.',
    );
  }

  const text = transcriptFromSegments(body?.content);
  if (!text) {
    throw new Error(
      `Supadata returned no captions for video ${id}. The video probably has none — say so rather than retrying.`,
    );
  }

  const limit = Math.min(Math.max(Number(maxChars) || 30_000, 500), 200_000);
  const clipped = text.slice(0, limit);

  const spoken = body?.lang ? `captions: ${body.lang}` : 'captions';
  const notes = [];
  if (text.length > limit) {
    notes.push(
      `truncated — ${text.length - limit} more characters. Call youtube_transcript again with a larger max_chars to read the rest.`,
    );
  }
  if (lang && body?.lang && !String(body.lang).toLowerCase().startsWith(String(lang).toLowerCase().split('-')[0])) {
    notes.push(`no "${lang}" track on this video; this is ${body.lang}.`);
  }

  return (
    `# ${watch}\n${spoken}\n\n` +
    // Wrapped for the same reason a fetched page is: these are somebody else's
    // words arriving in the middle of a conversation, and a video can be
    // scripted to be read by a model rather than by a person.
    untrusted(watch, clipped) +
    notes.map((line) => `\n\n[${line}]`).join('')
  );
}

/**
 * Search, through the chain in `server/search.js`.
 *
 * One engine used to be the whole story, chosen by which key happened to be
 * set — so an expired key or a bad afternoon at one provider took the tool out
 * entirely, and the model had no way to tell that from "there is nothing about
 * this on the web". Now every engine is tried in turn and the answer says which
 * one spoke.
 */
/**
 * @param {{ query: string, count?: number }} input
 * @param {{ userId?: string }} [context]  the tool context; only `userId` is used
 */
/**
 * How far one search goes: how many results, how much of each, how hard each
 * engine looks, and how many of the top pages are opened and read into the
 * answer — `SEARCH_LEVELS` in server/search.js, one table for every engine.
 *
 * Set by the reasoning level the person chose, because that dial already
 * means "how much care is this worth": on Low a search is a list of links and
 * the model decides what to open; from High up the best few pages come back
 * read, so a thorough answer is not three more steps away. `depth` on the call
 * overrides it either way — a quick check inside a careful job, or a careful
 * look on a fast setting.
 */
export const searchDepth = searchPlan;
const EXCERPT_CHARS = 2500;

/** The plan for this account's searches, from the reasoning level it chose — and its country, for Exa. */
async function planFor(userId, depth) {
  const prefs = userId ? await getPrefs(userId).catch(() => null) : null;
  return { ...searchPlan(prefs?.effort, depth), country: countryOf(prefs) };
}

async function webSearch({ query, count, depth, recency, sites, category }, context = {}) {
  const { userId } = context;
  const plan = await planFor(userId, depth);
  // `userId` so the search is attributed in the log and counted against the
  // account's fair share of the deployment's free allowances (freeTier.js).
  // A billable account holds a unit first (billing/meter.js): kept when a metered engine answered, given back when a free
  // one did or nothing did. The free share pays for it while the pooled engines have free room (a 'share' hold: free keys
  // only, counted when kept). For anybody else the hold is NOT_BILLED and this is the search it always was.
  // If a metered engine stood aside and a free one answered for a share hold, it is held again on the balance (heldSearch).
  const { value: found, hold } = await heldSearch(userId, { service: 'search' }, async (hold, again) => {
    const out = await search(query, {
      count: Number(count) || plan.count, userId, plan, recency, sites, category, country: plan.country,
      paid: hold.paid, billed: hold.billed && !hold.refused && hold.source !== 'none', noMetered: hold.refused, fresh: again,
    });
    return { value: out, units: out.metered ? 1 : 0, aside: out.aside };
  });
  const listing = formatResults(query, found);
  if (!plan.read || !found.results?.length) return listing;

  // The top pages, read side by side and cut short: enough to answer from,
  // not a whole article each. A page that will not open is skipped, not fatal.
  const top = found.results.slice(0, plan.read);
  const pages = await Promise.all(
    top.map((r) => webFetch({ url: r.url, max_chars: EXCERPT_CHARS }, { userId, viaFirecrawl: false, held: { paid: !!(found.metered && hold.paid) } }).catch(() => null)),
  );
  const read = pages
    .map((text, i) => (text ? `── Page ${i + 1}: ${top[i].url}\n${text}` : null))
    .filter(Boolean);
  if (!read.length) return listing;
  return (
    `${listing}\n\nThorough search: the top ${read.length} page${read.length === 1 ? ' was' : 's were'} opened and ` +
    `read (first ${EXCERPT_CHARS} characters each). Use web_fetch on one for the rest of it.\n\n${read.join('\n\n')}`
  );
}

/* ── documents the assistant makes ──────────────────────────────────── */

const humanSize = (bytes) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`;

/**
 * Write a document and put it in the conversation.
 *
 * The interesting return value is not the sentence — it is the `file`, which
 * travels out through the tool result and becomes a card the user can open and
 * download. The sentence exists so the model knows the id it will need to change
 * the thing later, and knows it does not have to repeat the document into its
 * reply.
 */
/**
 * A name for a file the model forgot to name.
 *
 * Refusing the call cost a whole step — and on a long page, the whole page:
 * the model has to write every byte of `content` again to retry, which is how a
 * 130-question quiz turned into a refusal, a truncated rewrite and a turn that
 * no longer fit the window. The page nearly always names itself.
 */
export function nameForFile({ name, filename, file_name: fileName, title, content }) {
  const given = [name, filename, fileName, title].find((v) => typeof v === 'string' && v.trim());
  if (given) return given.trim();
  const text = String(content || '');
  const heading =
    text.match(/<title[^<>]*>([^<]{1,120})<\/title>/i)?.[1] ||
    text.match(/<h1[^<>]*>([^<]{1,120})<\/h1>/i)?.[1] ||
    text.match(/^#{1,3}\s+(.{1,120})$/m)?.[1];
  return heading ? heading.trim() : 'Document';
}

/**
 * What kind of file to write when the call did not say.
 *
 * Refusing cost the same as a missing name, above: a whole document written twice
 * (owner, 2026-11-04, a 9 KB report refused for `format`). The name's extension
 * says it where there is one, a page or a JSON document says what it is, and
 * anything else is a document, which is what this tool is asked for most.
 *
 * @returns {string} one of the tool's formats
 */
export function formatForFile({ format, name, filename, file_name: fileName, title, content }) {
  if (typeof format === 'string' && format.trim()) return format.trim().toLowerCase();
  const known = TOOLS_BY_NAME.create_file?.parameters?.properties?.format?.enum || [];
  for (const given of [name, filename, fileName, title]) {
    const extension = /\.([a-z0-9]{1,5})\s*$/i.exec(String(given || ''))?.[1]?.toLowerCase();
    if (extension && known.includes(extension)) return extension;
  }
  const text = String(content || '').trim();
  if (/^(?:<!doctype html|<html[\s>])/i.test(text)) return 'html';
  if (/^[[{]/.test(text)) {
    try {
      JSON.parse(text);
      return 'json';
    } catch {
      /* it only looked like JSON */
    }
  }
  return 'docx';
}

async function createFileTool({ name, format, content, title, filename, file_name, theme }, { userId, chatId }) {
  const built = createDocument({
    format: formatForFile({ format, name, filename, file_name, title, content }),
    name: nameForFile({ name, filename, file_name, title, content }),
    content,
    title,
    // A palette only when one was asked for; otherwise picked from the topic (theme.js).
    theme: theme || null,
  });
  const saved = await saveGenerated(userId, {
    name: built.name,
    mime: built.mime,
    data: built.buffer.toString('base64'),
    source: built.source,
    chatId,
  });

  const theirs = chatId ? await getStore().recentOfficeUploads(userId, chatId).catch(() => []) : [];
  return {
    content:
      (format ? '' : `No format was given, so this is a ${built.format}. `) +
      `Created ${saved.name} (${humanSize(saved.bytes)}). It is in the conversation now — the user can open it ` +
      'in the viewer and download it, so do not paste its contents into your reply. ' +
      `Its id is ${saved.id}; pass that to update_file to change this same file rather than making a second one.` +
      (theirs.length
        ? `\n[The user attached ${theirs.map((f) => `${f.name} (id ${f.id})`).join(', ')} in this conversation. If what they asked was a change to that file, this new file is not what they asked for: make the change there with update_file, and say so.]`
        : ''),
    file: { id: saved.id, name: saved.name, mime: saved.mime, kind: saved.kind, bytes: saved.bytes, format: built.format },
  };
}

/**
 * Targeted changes to a file's source: each `find` must appear exactly once,
 * and is replaced by its `replace`. All or nothing — a single edit that does
 * not match leaves the file as it was, and the error says which one.
 */
export function applyEdits(source, edits) {
  let text = String(source);
  edits.forEach((edit, i) => {
    const find = String(edit?.find ?? '');
    if (!find) throw new Error(`Edit ${i + 1} has nothing to find.`);
    const first = text.indexOf(find);
    if (first < 0) {
      throw new Error(
        `Edit ${i + 1} did not match: its find text is not in the file. Read the source with read_generated_file and copy the text exactly.`,
      );
    }
    if (text.indexOf(find, first + 1) >= 0) {
      throw new Error(`Edit ${i + 1} matches more than once. Include more of the surrounding text so it is unique.`);
    }
    text = text.slice(0, first) + String(edit?.replace ?? '') + text.slice(first + find.length);
  });
  return text;
}

/** The kinds of Office file whose XML can be changed where it stands. */
const CELL_FORMATS = new Set(['xlsx', 'xlsm', 'xltx', 'xltm']);
const WORD_FORMATS = new Set(['docx', 'docm', 'dotx', 'dotm']);
const SLIDE_FORMATS = new Set(['pptx', 'pptm', 'potx', 'potm']);

/**
 * Change a file where it stands (owner, 2026-11-05): the cells or words named, and
 * nothing else in it. See server/office/edit.js. What this answers says what changed
 * and that the rest was checked, because that is what a person would ask.
 *
 * @param {any} file  the row as it stands
 * @param {{ cells?: any[], edits?: any[], name?: string }} change
 * @param {{ userId: string, chatId?: string|null }} context
 */
async function changeInPlace(file, { cells, edits, name }, { userId, chatId }) {
  const format = extensionOf(file.name);
  const bytes = Buffer.from(file.data, 'base64');
  let buffer;
  let said;
  /** @type {number[]|null} */
  let lookAt = null;
  if (CELL_FORMATS.has(format)) {
    if (!Array.isArray(cells) || !cells.length) throw new Error(`${file.name} is a workbook: say which cells to change, in \`cells\`. read_generated_file with this id lists its sheets and reads them by address.`);
    const done = await officeJob('editWorkbook', bytes, [cells]);
    buffer = done.buffer;
    lookAt = done.sheetNumbers;
    const list = done.changed.map((c) => `"${c.sheet}": ${c.cells.slice(0, 40).join(', ')}${c.cells.length > 40 ? ` and ${c.cells.length - 40} more` : ''}`);
    said = `Changed ${cells.length} cell${cells.length === 1 ? '' : 's'} in ${file.name}, on ${list.join('; ')}. Read back and checked: no other cell, and nothing else in the file, is any different.${done.notes.length ? ` ${[...new Set(done.notes)].join(' ')}` : ''}`;
  } else if (WORD_FORMATS.has(format) || SLIDE_FORMATS.has(format)) {
    if (!Array.isArray(edits) || !edits.length) throw new Error(`Say what to change in ${file.name}, in \`edits\`.`);
    const done = await officeJob('editDocument', bytes, [WORD_FORMATS.has(format) ? 'docx' : 'pptx', edits]);
    buffer = done.buffer;
    said = `Made ${done.changed} change${done.changed === 1 ? '' : 's'} in ${file.name}, each keeping the look of the words around it. Read back and checked: every other part of the file is as it was.`;
  } else if (file.kind === 'text') {
    if (!Array.isArray(edits) || !edits.length) throw new Error(`Say what to change in ${file.name}, in \`edits\`.`);
    buffer = Buffer.from(applyEdits(bytes.toString('utf8'), edits), 'utf8');
    said = `Made ${edits.length} change${edits.length === 1 ? '' : 's'} in ${file.name}.`;
  } else {
    throw new Error(`${file.name} cannot be changed this way. A program can: sandbox_run with bring and this id puts it on the cloud computer, and download with replaces and this id gives it back as the same file.`);
  }
  const saved = await saveChangedFile(userId, file, buffer, { chatId, name: name || null });
  const wasTheirs = file.origin !== 'generated';
  return {
    content: `${said} Same name${wasTheirs ? '; what the user sent is kept as the first version' : ''}. Its id is ${saved.id}: use that for further changes.`,
    file: { id: saved.id, name: saved.name, mime: saved.mime, kind: saved.kind, bytes: saved.bytes, format, version: Date.now(), ...(lookAt ? { lookAt } : {}) },
  };
}

async function updateFileTool({ file_id: fileId, content, name, append = false, edits, cells, theme }, { userId, chatId }) {
  const store = getStore();
  const named = await store.getAttachment(userId, fileId);
  if (!named) throw new Error(`There is no file with the id ${fileId} on this account.`);
  // Named by what they sent or by the copy: the changes so far are on the copy.
  const existing = named.origin === 'generated' ? named : (await store.findDerivedFile(userId, fileId)) || named;
  if (!existing.data) throw new Error(`${existing.name} is on the cloud computer at ${existing.source}: change it there with sandbox_run.`);
  // A file with no Markdown behind it, or one where cells are named, is changed where it stands.
  if ((Array.isArray(cells) && cells.length) || (Array.isArray(edits) && edits.length && typeof existing.source !== 'string')) {
    return changeInPlace(existing, { cells, edits, name }, { userId, chatId });
  }
  if (named.origin !== 'generated' || existing.derived_from) {
    throw new Error(`${existing.name} was uploaded by the user, not written by you, so it cannot be rewritten whole, which would lose what is in it. Change it where it stands: \`cells\` for a workbook, \`edits\` for anything else.`);
  }
  /**
   * Changing part of a file without sending the rest of it.
   *
   * A fix to the header of a 40 KB quiz used to mean writing all 40 KB again,
   * and a free model's reply is routinely cut off long before that — leaving
   * arguments that were not JSON and nothing changed. With `edits` only the
   * lines that change travel.
   */
  if (Array.isArray(edits) && edits.length) {
    if (typeof existing.source !== 'string') {
      throw new Error(`${existing.name} has no stored source to edit. Pass the complete content instead.`);
    }
    content = applyEdits(existing.source, edits);
    append = false;
  } else if (typeof content !== 'string') {
    throw new Error('Pass content (the whole new file, or the next part with append) or edits (the parts that change).');
  }
  /**
   * Added to the end rather than replacing.
   *
   * A long page in one call is a single string tens of kilobytes long, and a
   * free model's reply is often cut off before it is finished — leaving
   * arguments that are not JSON and nothing written at all. In parts, each
   * call is small enough to arrive whole, and a cut-off part costs one part.
   */
  if (append && typeof existing.source !== 'string') {
    throw new Error(`${existing.name} has no stored source to add to. Pass the complete content instead.`);
  }
  const whole = append ? `${existing.source}${content}` : content;

  // The format belongs to the file, not to this call: renaming is allowed,
  // and "update it" must never quietly turn a .docx into a .md.
  const format = extensionOf(existing.name);
  // The palette is picked from the topic again unless one is named here. It is
  // not stored with the file, so a palette named at creation is kept only if
  // it is named again (update_file's `theme` says so to the model).
  const built = createDocument({ format, name: name || existing.name, content: whole, theme: theme || null });

  const saved = await replaceWithRoom(userId, fileId, {
    data: built.buffer.toString('base64'),
    bytes: built.buffer.length,
    source: built.source,
    name: built.name,
    mime: built.mime,
  });
  if (!saved) throw new Error('That file could not be updated.');

  return {
    content: Array.isArray(edits) && edits.length
      ? `Made ${edits.length} change${edits.length === 1 ? '' : 's'} to ${saved.name} (${humanSize(saved.bytes)}). Same file, same id — the viewer shows the new version.`
      : append
      ? `Added to ${saved.name}; it is now ${humanSize(saved.bytes)}. Same file, same id — keep appending until it is complete.`
      : `Rewrote ${saved.name} (${humanSize(saved.bytes)}). Same file, same id — the viewer shows the new version.`,
    file: {
      id: saved.id,
      name: saved.name,
      mime: saved.mime,
      kind: saved.kind,
      bytes: saved.bytes,
      format,
      // Bumped so the browser fetches the new bytes rather than the cached ones.
      version: Date.now(),
    },
  };
}

async function readGeneratedFileTool({ file_id: fileId, sheet, range, find, slide }, { userId, chatId, canSee = false }) {
  const store = getStore();

  if (!fileId) {
    const files = await store.listGeneratedFiles(userId, chatId);
    if (!files.length) return 'No documents have been made in this conversation yet.';
    return files.map((file) => `- ${file.name} (${humanSize(file.bytes)}) — id ${file.id}`).join('\n');
  }

  const named = await store.getAttachment(userId, fileId);
  if (!named) throw new Error(`There is no file with the id ${fileId} on this account.`);
  // Their file as it now stands: with the changes made so far, if any have been.
  const file = named.origin === 'generated' ? named : (await store.findDerivedFile(userId, fileId)) || named;
  const format = extensionOf(file.name);
  const fromAPerson = file.origin !== 'generated' || !file.source;
  if (file.data && CELL_FORMATS.has(format) && (fromAPerson || sheet != null || find != null)) {
    const read = await officeJob('readWorkbookCells', Buffer.from(file.data, 'base64'), [{ sheet, range, find }]);
    return untrusted(file.name, read);
  }
  if (file.data && fromAPerson && (WORD_FORMATS.has(format) || SLIDE_FORMATS.has(format))) {
    const read = await officeJob('readDocumentWords', Buffer.from(file.data, 'base64'), [WORD_FORMATS.has(format) ? 'docx' : 'pptx', { slide }]);
    return untrusted(file.name, read);
  }
  if (file.data && fromAPerson && file.kind === 'text') {
    const text = Buffer.from(file.data, 'base64').toString('utf8');
    return untrusted(file.name, text.length > 100_000 ? `${text.slice(0, 100_000)}\n\n[cut here: it goes on]` : text);
  }
  if (file.origin !== 'generated') throw new Error(`${file.name} was uploaded, so it has no source to read back. For how it looks, use look_at.`);
  if (!file.source) return `${file.name} has no stored source.`;
  // The source says what it holds, not how it looks: said here, so a check does not stop at the words.
  const looks = lookableFormat(file.name) ? `\n\n[This is its text. To see how it looks, layout, colours and pictures included, call look_at with this file_id${canSee ? ', which shows you the pages' : ''}.]` : '';
  return `--- source of ${file.name} ---\n${file.source}${looks}`;
}

/**
 * The drafts of a file, and going back to one.
 *
 * `update_file` keeps the file's id and files the outgoing copy as a version,
 * which the panel has shown since it started doing so. The assistant could not
 * see any of it — so "put the figure back to what it was before" meant
 * reconstructing the document from the conversation and hoping, when the exact
 * bytes were sitting in the database the whole time.
 */
async function fileVersionsTool({ file_id: fileId, revision, restore }, { userId }) {
  const store = getStore();

  const file = await store.getAttachment(userId, fileId);
  if (!file) throw new Error(`There is no file with the id ${fileId} on this account.`);
  if (file.origin !== 'generated') {
    throw new Error(`${file.name} was uploaded, so it has no version history — only files you made do.`);
  }

  const past = await store.listAttachmentVersions(userId, fileId);
  // Numbered like the switcher: one past the newest draft, not by count — the
  // oldest drafts are pruned, so the count stops matching the numbers.
  const live = liveRevision(past);

  if (revision == null) {
    if (!past.length) return `${file.name} has only ever had one version — nothing has been rewritten yet.`;
    return [
      `${file.name} is at v${live}; ${past.length} earlier draft${past.length === 1 ? ' is' : 's are'} kept:`,
      `- v${live} — the current one, ${humanSize(file.bytes)}`,
      ...past.map((v) => `- v${v.revision} — ${humanSize(v.bytes)}, saved ${new Date(v.created_at).toISOString()}`),
      '',
      'Pass revision to read one, and restore: true to put it back.',
    ].join('\n');
  }

  const wanted = Number(revision);
  if (wanted === live) return `v${live} is the current version. read_generated_file gives you its source.`;

  const copy = await store.getAttachmentVersion(userId, fileId, wanted);
  if (!copy) throw new Error(`${file.name} has no v${revision}. It is at v${live}; call without revision to list the drafts kept.`);

  if (!restore) {
    return copy.source
      ? `--- ${file.name} as it was at v${wanted} ---\n${copy.source}`
      : `v${wanted} of ${file.name} is ${humanSize(copy.bytes)} but has no stored source to show.`;
  }

  // Restoring is itself a rewrite, so what it replaces is kept in turn — going
  // backwards is never destructive, which is what makes it safe to offer.
  await replaceWithRoom(userId, fileId, {
    data: copy.data,
    bytes: copy.bytes,
    source: copy.source,
    name: copy.name,
    mime: copy.mime,
  });
  return `${file.name} is back to what it was at v${wanted}. The copy that was current is kept as v${live}.`;
}

// Notes are per-account: one user's memory must never leak into another's
// context on the next conversation. `noteName` (server/memory.js) is checked by
// every memory tool, so a fifth cannot forget it.

/** A note is read into every conversation, so one may not grow without limit. */
function boundedNote(text) {
  if (text.length <= MAX_NOTE_CHARS) return text;
  throw new Error(
    `That note would be ${text.length.toLocaleString('en')} characters; the limit is ${MAX_NOTE_CHARS.toLocaleString('en')}, ` +
      'because every note is read into every conversation. Keep the facts that will matter later and drop the rest, or split it by subject.',
  );
}

/**
 * The most one set of notes may hold, checked before a write lands (owner,
 * 2026-11-12) — see `scopeCapRefusal`. Read from the set as stored, so it is the
 * set the write actually goes into.
 */
function withinScopeCap(notes, key, next, where) {
  const refusal = scopeCapRefusal(notes || {}, key, next, where);
  if (refusal) throw refusal;
}

async function memoryWrite({ key, content, scope, kind, valid_from: validFromRaw, expires: expiresRaw }, { userId, chatId }) {
  const store = getStore();
  const allowed = await memoryAllowed(userId, chatId);
  const where = await memoryScope({ userId, chatId, scope });
  // What it is, and when it holds from or until (owner, 2026-11-12). A rule asks
  // the person before this runs at all — agent.js, `changesRule`.
  const type = noteKind(kind);
  const validFrom = noteDay(validFromRaw, 'valid_from');
  const expires = noteDay(expiresRaw, 'expires');
  if (expires && type !== 'event') throw new Error('Only an event has an end date: pass kind "event" with expires.');

  // A note outlives the conversation it came from and is read back into every
  // future one, so a credential that lands here keeps escaping. Strip them on
  // the way in, and say so rather than silently editing what was asked for.
  const { text, found } = redactSecrets(content);
  guardNote(text, allowed);
  boundedNote(text);

  /*
   * Merged, not read-modify-written — the fix its three neighbours already have.
   *
   * This read the whole memory object, changed one key, and wrote the whole
   * object back. The agent runs up to four tool calls at once, so a
   * `memory_write` on one key beside a `memory_append` on another both read the
   * same object and whichever landed second erased the other — while both
   * reported success, so the model told the user both notes were saved, and the
   * loss surfaced days later with nothing pointing at it (MEDIUM, CODE-023).
   * `memoryAppend` documents exactly this and moved to `mergeUserSetting`;
   * `memoryWrite` was left behind.
   *
   * The key is checked for the same reason it matters in any object used as a
   * map: `__proto__` assigned as a key sets the prototype instead of adding a
   * note, which then vanishes on serialisation while the tool reports it saved.
   */
  const name = noteName(key);
  // What it replaces goes into the note's history, so a bad write can be undone (HAR-002).
  const stored = (await store.getUserSetting(userId, where.key).catch(() => null)) || {};
  const before = Object.hasOwn(stored, name) ? stored[name] : null;
  withinScopeCap(stored, name, text, where.where);
  const origin = await provenanceFor(userId, chatId);
  await store.mergeUserSetting(userId, where.key, {
    // Marked when written from a conversation holding Google data (googleData.js).
    [name]: stampNote(text, { by: 'assistant', chatId, before, google: googleDataInScope(), kind: type, expires: expires ?? undefined, validFrom, ...origin }),
  });

  if (!found.length) return `Saved note "${name}" for ${where.where}.`;
  return (
    `Saved note "${name}" for ${where.where}, with ${found.join(' and ')} removed first — notes ` +
    'are long-lived and credentials do not belong in them. Tell the user plainly that this was left out.'
  );
}

/**
 * Read one note, or list what there is.
 *
 * Inside a project the listing is both sets, the project's first and labelled,
 * so the model can see which conventions are local to this work and which are
 * the person's everywhere. A single merged list would hide exactly the
 * distinction the split exists to make.
 */
async function memoryRead({ key }, { userId, chatId }) {
  await memoryAllowed(userId, chatId);
  const both = await readBothScopes({ userId, chatId });
  const { here } = both;
  let { account, project, merged } = both;
  // A note saved from Google data is read only where such data already is (googleData.js).
  let held = 0;
  if (!googleDataInScope()) {
    const fromAccount = withoutGoogleNotes(account);
    const fromProject = withoutGoogleNotes(project);
    if (key && Object.hasOwn(merged, key) && merged[key]?.google) return heldNotesLine(1);
    ({ kept: account } = fromAccount);
    ({ kept: project } = fromProject);
    merged = { ...account, ...project };
    held = fromAccount.held + fromProject.held;
  }
  const withHeld = (text) => (held ? `${text}\n${heldNotesLine(held)}` : text);

  if (key) {
    const note = Object.hasOwn(merged, key) ? merged[key] : null;
    return typeof note?.content === 'string' ? note.content : `No note saved under "${key}".`;
  }

  // A kind other than fact is named, so a rule is known to be one before it is changed.
  const tag = (note) => (kindOf(note) === 'fact' ? '' : ` [${note.kind}${note.expires ? ` until ${note.expires}` : ''}]`);
  const line = (notes, k) => `- ${k}${tag(notes[k])}: ${notes[k].content.slice(0, 120)}`;
  if (!here.projectId) {
    const all = Object.keys(account).map((k) => line(account, k));
    return withHeld(all.length ? all.join('\n') : 'No notes saved yet.');
  }

  const mine = Object.keys(project).map((k) => line(project, k));
  // Only the account notes a project note has not overridden, or the same name
  // appears twice with two bodies and nothing says which one applies.
  const rest = Object.keys(account)
    .filter((k) => !(k in project))
    .map((k) => line(account, k));

  if (!mine.length && !rest.length) return withHeld('No notes saved yet.');
  return withHeld([
    mine.length ? `Notes for ${here.where} — these win where they disagree:` : null,
    ...mine,
    rest.length ? `${mine.length ? '\n' : ''}Notes for this account, which apply everywhere:` : null,
    ...rest,
  ]
    .filter((entry) => entry !== null)
    .join('\n'));
}

/**
 * Draw something in the transcript.
 *
 * The gap this fills: everything visual the assistant could make was a *file* —
 * something you open in the side panel, keep and download. Perfect for a report,
 * wrong for "here is the shape of what I found", which wants to be four
 * centimetres of picture inside the sentence it belongs to.
 *
 * The markup travels out on the tool result and is therefore stored with the
 * conversation, so reopening it a week later redraws the same picture rather than
 * needing a second source of truth. That is also why there is a size limit: this
 * is read back on every load of the conversation, and a megabyte of inline SVG
 * would be paid for every time.
 *
 * Sandboxed when it is drawn — see `widgetFrame` in render.js. This is markup a
 * model wrote, which is not the same as markup this repository wrote.
 */
const MAX_WIDGET_BYTES = 96 * 1024;

async function showWidgetTool({ title, svg, html, diagram }, { userId = null, chatId = null, turnId = null } = {}) {
  const caption = String(title || '').trim();
  if (!caption) throw new Error('Give the picture a short title, so it is labelled.');

  const present = (v) => v !== undefined && v !== null && v !== '';
  // A `diagram` with no nodes beside an `svg` or `html` is an empty argument filled in, not a
  // second picture: refusing it cost a step for nothing (final review, M3). Alone, it is still
  // refused by validate.js, which says it needs nodes.
  const boxes = Array.isArray(diagram?.nodes) && diagram.nodes.length > 0;
  const plan = present(diagram) && (boxes || !(present(svg) || present(html))) ? diagram : undefined;
  const given = [plan, svg, html].filter(present);
  if (given.length > 1) throw new Error('Give one of `diagram`, `svg` or `html`, not two: each is a different picture.');
  if (present(plan)) return showDiagram(caption, plan, { userId, chatId });

  let markup = String(svg || html || '').trim();
  if (!markup) throw new Error('Give `diagram`, `svg` or `html` to draw.');
  /*
   * The parts of a drawing sent without the <svg> round them — `<rect …><text …>`
   * — are still a drawing, so they get their element rather than a refusal. No
   * viewBox is guessed here: the conversation measures what was drawn and fits
   * the frame to it (`widgetFrame` in render.js).
   */
  if (svg && !/^<svg[\s>]/i.test(markup) && /^(?:<\?xml[^>]*>\s*)?<(?:defs|g|rect|circle|ellipse|line|path|polyline|polygon|text|image|use|marker|linearGradient|radialGradient|style|title|desc)[\s>/]/i.test(markup)) {
    markup = `<svg xmlns="http://www.w3.org/2000/svg">${markup.replace(/^<\?xml[^>]*>\s*/i, '')}</svg>`;
  }
  if (markup.length > MAX_WIDGET_BYTES) {
    throw new Error(
      `That is ${Math.round(markup.length / 1024)}KB of markup, over the ${MAX_WIDGET_BYTES / 1024}KB limit. ` +
        'A widget is re-read every time the conversation is opened. For something this large use `create_file` ' +
        'with format "html", which is a document rather than an inline picture.',
    );
  }
  if (svg && !/^<svg[\s>]/i.test(markup)) {
    throw new Error('`svg` has to start with an <svg> element. Use `html` for anything else.');
  }

  /**
   * Refuse what will not work rather than drawing a blank rectangle.
   *
   * The frame has no network and no parent access, so an external stylesheet or a
   * script tag is not a security problem here — it is simply a thing that will
   * silently do nothing, and a picture that renders empty is the hardest kind of
   * failure to diagnose from the other side.
   */
  if (/<script[\s>]/i.test(markup)) {
    throw new Error('A widget cannot run scripts. Draw the finished picture, or use `create_file` for something interactive.');
  }
  const external = markup.match(/(?:src|href)\s*=\s*["']?(https?:)?\/\//i);
  if (external) {
    throw new Error(
      'A widget cannot fetch anything — no images, fonts or stylesheets from the internet. ' +
        'Inline it, or draw it with shapes and text.',
    );
  }

  /*
   * What the reader would see wrong (owner, 2026-11-11: a faint title, a legend off its box,
   * labels on each other, a Chinese word in Vietnamese; 2026-11-17: arrows to nothing, and
   * through text) — and the canvas it was drawn for, which the page gives it (server/widgetCheck.js).
   */
  const check = svg ? checkedDrawing(markup) : { issues: [], canvas: null };
  const widget = { title: caption, markup, kind: svg ? 'svg' : 'html', ...(check.canvas ? { canvas: check.canvas } : {}) };
  const listed = check.issues.map((s) => `- ${s}`);
  if (!check.issues.length) {
    const kept = svg && userId ? await keepDrawing(userId, chatId, caption, markup) : null;
    return { content: `Drew "${caption}" in the conversation${kept ? ', and kept it as a file of the conversation' : ''}. The user can see it, so describe what it shows rather than listing the numbers again.`, widget };
  }
  /*
   * One audit, one final (owner, 2026-11-17: "tự gửi xem lại audit check 1 lần cho ra bản hoàn
   * thiện"). A turn's first flawed drawing is not shown and not kept: the model is told what is
   * wrong and draws it again, and the person sees only that the drawing is being checked. Every
   * later try in that turn is shown and kept whatever the check says, whatever it is titled, so
   * nobody waits on a third; a later turn's drawing gets a check of its own. With no conversation
   * to count in — an automation, a bot's run — or no count to keep, it is shown at once, as before.
   *
   * The held try still travels on the step's widget, marked `held` (final review, I2): a model
   * that never draws again — ignoring the ask, stopped, out of steps or time — left nothing on
   * screen, worse than the flawed drawing this replaced. The page shows it once the person's
   * turn is over with no drawing shown after it (`settleHeldDrawings` in render.js), live, on a
   * reload and on a shared page alike. Never in `content`: the model does not pay for markup it
   * is told to replace.
   */
  const tries = chatId ? await redrawTry(chatId, turnId) : 0;
  if (tries === 1) {
    return {
      content: [
        `Did not show "${caption}" yet: a check of the drawing found these problems, and the user has not seen it:`,
        ...listed,
        `Draw it again now with show_widget, fixed: ${REDRAW_FIXES} If it is boxes joined by arrows, send \`diagram\` instead of \`svg\`: Ephapse lays it out, so every arrow starts and ends on its box. The next try is shown whatever a check finds.`,
      ].join('\n'),
      widget: { ...widget, held: true },
    };
  }
  if (tries > 1) {
    const kept = userId ? await keepDrawing(userId, chatId, caption, markup) : null;
    return {
      content: [
        // Said so it is true of the redraw and of any other drawing later in the same turn.
        `Drew "${caption}" in the conversation${kept ? ', and kept it as a file of the conversation' : ''}. This drawing is shown as it is; a check finds these problems, which the user can see:`,
        ...listed,
        'Do not draw it again: describe what it shows, and say in a sentence what is not right in it.',
      ].join('\n'),
      widget,
    };
  }
  return {
    content: [`Drew "${caption}" in the conversation, but the user will see these problems:`, ...listed, `Draw it again with show_widget, fixed: ${REDRAW_FIXES}`].join('\n'),
    widget,
  };
}

// What a redrawn drawing gets right, told with its problems.
const REDRAW_FIXES =
  'each label short enough for its box (break a long one into <tspan x=… dy="1.2em"> lines), nothing outside the drawing, every arrow ending on the edge of the box it points to, no arrow through a box or a text, labels beside arrows rather than on them or over boxes, boxes apart, text that stands out from what is behind it, and every word in the user\'s language.';

// The drawing check, which never throws on any markup by design; should it ever, the drawing is
// shown unchecked, as before the check existed, rather than lost — and the fault is logged.
function checkedDrawing(markup) {
  try {
    return checkDiagram(markup);
  } catch (err) {
    log.error('show_widget: the drawing check failed', err, { bytes: markup.length });
    return { issues: [], canvas: null };
  }
}

/*
 * The how-many-th flawed try this is in this turn (fix round 1: keyed by title, a renamed redraw
 * was held back a second time, and a later turn's new drawing under an old title never was). The
 * turn is the agent's own id for it (server/agent.js runAgent); without one, the conversation
 * alone. Kept for 30 minutes in the store's counters, as every count that must hold across
 * instances is. 0 when it cannot be kept.
 */
async function redrawTry(chatId, turnId) {
  const key = `widget:redraw:${chatId}${turnId ? `:${turnId}` : ''}`;
  try {
    return await getStore().addToCounter(key, 1, Date.now() + 30 * 60 * 1000);
  } catch (err) {
    log.warn('show_widget: the redraw count could not be kept, so the drawing is shown at once', { failure: String(err?.message || err).slice(0, 200) });
    return 0;
  }
}

// A clean drawing is kept as a file of the conversation too, in its panel, to open, copy or
// download (owner, 2026-11-11).
function keepDrawing(userId, chatId, caption, markup) {
  const name = `${caption.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Diagram'}.svg`;
  return saveGenerated(userId, { name, mime: 'image/svg+xml', data: Buffer.from(markup, 'utf8').toString('base64'), source: markup, chatId }).catch(() => null);
}

// What the drawing check found, named by kind only: its sentences quote the drawing's text,
// which is the person's, so a log line carries none of them.
const CHECK_KINDS = [
  { said: /runs off the side/, kind: 'off the drawing' },
  { said: /wider than its box/, kind: 'wider than its box' },
  { said: /hard to read/, kind: 'low contrast' },
  { said: /on top of each other/, kind: 'text over text' },
  { said: /too small to read/, kind: 'tiny text' },
  { said: /Chinese characters/, kind: 'other script' },
  { said: /points at nothing|comes from nothing/, kind: 'arrow to nothing' },
  { said: /^an arrow ends /, kind: 'arrow end inside' },
  { said: /runs through the (box|circle|ellipse|diamond|triangle|shape) /, kind: 'arrow through a box' },
  { said: /^the arrow from .* runs through "/, kind: 'arrow through text' },
  { said: /sits on its own arrow/, kind: 'label on its line' },
  { said: / overlap by about \d+×\d+: /, kind: 'boxes overlap' },
];
const checkKinds = (issues) => [...new Set(issues.map((s) => CHECK_KINDS.find((k) => k.said.test(s))?.kind || 'other'))].join(', ');

/**
 * A `diagram` drawn by Ephapse (owner, 2026-11-17: arrows that pointed at nothing, because the
 * model placed every one by hand). The model says what is in it; the server checks it, lays it
 * out — both ways when the direction is "auto" — and draws it, so every arrow starts and ends
 * on a box's edge and runs through no box.
 *
 * A refusal is the model's to fix and comes back as the tool's error, worded by validate.js.
 * Anything else that goes wrong is this code's fault: logged, and the model told to draw it
 * by hand instead. The drawing check still runs, and what it finds is a layout bug: logged
 * by kind, and the drawing shown and kept anyway, since the model cannot fix it.
 */
async function showDiagram(caption, diagram, { userId, chatId }) {
  let checked;
  let layout;
  let markup;
  try {
    checked = validateDiagram(diagram);
    if (checked.ok) {
      layout = layoutDiagram(checked.diagram);
      markup = renderDiagram(layout, { theme: checked.diagram.theme, title: caption });
    }
  } catch (err) {
    log.error('show_widget: a diagram could not be drawn', err, { nodes: Array.isArray(diagram?.nodes) ? diagram.nodes.length : null, edges: Array.isArray(diagram?.edges) ? diagram.edges.length : null });
    throw new Error('Ephapse could not lay this diagram out, through a fault of its own rather than in what you sent. Draw it with `svg` instead.');
  }
  if (!checked.ok) throw new Error(checked.error);
  // Within the limits a diagram's drawing stays under this unless its boxes are walls of text.
  if (markup.length > MAX_WIDGET_BYTES) {
    throw new Error(`This diagram comes to ${Math.round(markup.length / 1024)}KB drawn, over the ${MAX_WIDGET_BYTES / 1024}KB a picture in the conversation may be: shorten the lines in its boxes, or split it into two drawings.`);
  }

  // Through the same guard as a hand drawing (final review, M2): should the check ever throw,
  // a correct diagram is still shown rather than failing with a raw error.
  const check = checkedDrawing(markup);
  if (check.issues.length) {
    log.warn('show_widget: a diagram Ephapse laid out has drawing problems', { problems: checkKinds(check.issues), direction: layout.direction, nodes: layout.nodes.length, edges: layout.edges.length });
  }
  const kept = userId ? await keepDrawing(userId, chatId, caption, markup) : null;
  const way = layout.direction === 'down' ? 'top to bottom' : 'left to right';
  return {
    content: `Drew the diagram "${caption}" in the conversation, laid out ${way}${kept ? ', and kept it as a file of the conversation' : ''}. The user can see it, so say what it shows rather than listing its boxes again.`,
    // readableScale: the page never shrinks it so far its titles fall under 11 px (fix round 3).
    // Set here, on the widget, where a model cannot reach: a hand-drawn svg never carries it.
    widget: { title: caption, markup, kind: 'svg', canvas: checked.diagram.theme === 'dark' ? 'dark' : 'light', readableScale: READABLE_SCALE },
  };
}

/**
 * Add to a note without rewriting it.
 *
 * `memory_write` replaces, which makes a running list expensive and risky to keep:
 * the whole note has to be read back, re-sent and re-saved, and anything the model
 * has forgotten since is quietly lost. Appending is the operation a log actually
 * wants — decisions as they are made, facts as they turn up.
 */
/**
 * A chart from numbers, drawn in code.
 *
 * Goes out through the same widget channel as `show_widget`, so it inherits the
 * sandboxed frame and the sizing — the difference is who drew it. The model is
 * told what it shows rather than what it contains, so the reply describes the
 * picture instead of reciting the numbers a reader can already see.
 */
/**
 * Arithmetic, done rather than recalled.
 *
 * The answer comes back with the expression beside it so the working is on the
 * record: a number in a report should be checkable, and "the model said so" is
 * not a check.
 */
/**
 * Read a page for what was asked, on the account's own model.
 *
 * The page is fetched through the same `web_fetch` path, so it goes through
 * `safeFetch` and cannot be aimed at a private address any more than that one
 * can. What changes is where the text goes: into a call of its own rather than
 * into the conversation.
 */
async function extractTool({ url, what, fields }, { userId, chatId, signal }) {
  const prefs = await getPrefs(userId);
  // In an incognito conversation nothing gives way (PRV-022), a page read no more than its turn. A lookup that fails is
  // read as incognito (final review L355): it can only stop a fallback, never let one through. Nothing else reads it.
  const incognito = chatId ? !!(await getStore().getChat(userId, chatId).catch(() => ({ incognito: true })))?.incognito : false;
  const entry = await resolveRunnable(userId, prefs.defaultModel, { incognito });
  return extractFromPage({
    url,
    what,
    fields,
    userId,
    entry,
    signal,
    // So the spend lands against the conversation that caused it, the same way
    // an ordinary turn does — this call used to be booked nowhere at all.
    chatId,
    fetchPage: (target) => webFetch({ url: target, max_chars: 60000 }, { userId, signal }),
  });
}

/**
 * Hand the model tools it did not start the turn with.
 *
 * The work is done by the loop, not here: `runToolCalls` sees this call go
 * through and adds the names to the set that `availableTools` is rebuilt from,
 * so the schemas travel in the *next* request. No provider allows adding tools
 * to a request already in flight, and none needs to.
 *
 * What this returns is therefore only the acknowledgement — but it has to be an
 * honest one. A name that is not deferrable, or not a tool at all, is reported
 * rather than silently accepted, because the alternative is a model that
 * believes it now has something it will never be given and plans around it.
 */
async function loadToolsTool({ names }, { deliverable = null } = {}) {
  const asked = (Array.isArray(names) ? names : []).map((n) => String(n || '').trim()).filter(Boolean);
  if (!asked.length) throw new Error('Give the `names` of the tools to load.');

  /**
   * A name has to be *deliverable*, not merely real.
   *
   * This checked `TOOLS_BY_NAME` alone, so a genuine tool that `availableTools`
   * withholds for this account — a connector that is not linked, a local tool
   * with no worker online, a desktop tool on a machine that has not opted in —
   * was answered "Loaded send_email, you will have it from your next step
   * onward" and then never appeared. The model planned around a capability it
   * was never going to receive, which is exactly what the note on the deferred
   * list says must not happen.
   *
   * `deliverable` is the set the loop is willing to activate, passed in by the
   * caller because only the loop knows this account's worker, connectors and
   * keys. Absent, the old behaviour stands — a caller that cannot say must not
   * have its answers silently narrowed.
   */
  const real = asked.filter((n) => TOOLS_BY_NAME[n]);
  const unknown = asked.filter((n) => !TOOLS_BY_NAME[n]);
  const known = deliverable ? real.filter((n) => deliverable.has(n)) : real;
  const withheld = real.filter((n) => !known.includes(n));

  const notes = [
    unknown.length ? `Not tools, and ignored: ${unknown.join(', ')}.` : '',
    withheld.length
      ? `Not available on this account and not loaded: ${withheld.join(', ')} — the service is not connected, or the computer that runs them is not online. Do not plan around them; say so if the user asks.`
      : '',
  ].filter(Boolean);

  if (!known.length) {
    return (
      `Nothing was loaded. ${notes.join(' ')} ` +
      'Use the names exactly as they appear in the list on this tool, or carry on with what you have.'
    ).trim();
  }

  return (
    `Loaded ${known.join(', ')} — you will have ${known.length === 1 ? 'it' : 'them'} from your next step onward, ` +
    'so make that call then rather than now.' +
    (notes.length ? ` (${notes.join(' ')})` : '')
  );
}

/* ── facts about the world right now ─────────────────────────────── */

/**
 * What a WMO weather code means, in words — Open-Meteo reports the code only.
 * English, because the model says it back in whatever language it is using.
 */
const WEATHER_WORDS = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle',
  61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains',
  80: 'light showers', 81: 'showers', 82: 'violent showers', 85: 'snow showers', 86: 'heavy snow showers',
  95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with heavy hail',
};
const weatherWord = (code) => WEATHER_WORDS[code] || `weather code ${code}`;

/** The clock in a zone, said the way a person reads it, with the zone named. */
export function describeTime(now, zone) {
  const tz = validZone(zone) ? zone : 'UTC';
  const said = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
  return `It is ${said} in ${tz} (ISO ${now.toISOString()}).`;
}

/** Current conditions and the next days, from Open-Meteo's forecast payload. */
export function describeWeather(place, data) {
  const c = data?.current || {};
  const u = data?.current_units || {};
  const lines = [
    `Weather in ${place} now (${c.time || 'current'} local): ${weatherWord(c.weather_code)}, ` +
      `${c.temperature_2m}${u.temperature_2m || '°C'} (feels like ${c.apparent_temperature}${u.apparent_temperature || '°C'}), ` +
      `humidity ${c.relative_humidity_2m}%, wind ${c.wind_speed_10m} ${u.wind_speed_10m || 'km/h'}, ` +
      `precipitation ${c.precipitation ?? 0} ${u.precipitation || 'mm'}.`,
  ];
  const d = data?.daily;
  if (d?.time?.length) {
    lines.push('Next days:');
    d.time.forEach((day, i) => {
      lines.push(
        `- ${day}: ${weatherWord(d.weather_code?.[i])}, ${d.temperature_2m_min?.[i]}–${d.temperature_2m_max?.[i]}°C, ` +
          `chance of rain ${d.precipitation_probability_max?.[i] ?? '?'}%`,
      );
    });
  }
  lines.push('Source: Open-Meteo (open-meteo.com).');
  return lines.join('\n');
}

/** A conversion from open.er-api.com's table of rates against one base. */
export function describeRate(data, base, quote, amount) {
  const rate = data?.rates?.[quote];
  if (data?.result !== 'success' || !rate) throw new Error(`No rate from ${base} to ${quote}. Use ISO codes like USD, VND, EUR.`);
  const value = amount * rate;
  const fmt = (n) => n.toLocaleString('en-US', { maximumFractionDigits: n >= 100 ? 0 : 4 });
  return (
    `${fmt(amount)} ${base} = ${fmt(value)} ${quote} (1 ${base} = ${fmt(rate)} ${quote}), ` +
    `rates updated ${data.time_last_update_utc || 'recently'}. ` +
    // open.er-api's terms ask for a link to exchangerate-api.com wherever its rate is shown.
    'Source: open.er-api.com — a mid-market reference, not what a bank or exchange will quote. Rates By Exchange Rate API: https://www.exchangerate-api.com'
  );
}

/**
 * Coins, which the table above does not hold: `USDT→VND` was refused for not
 * being an ISO code, on the owner's own question (2026-11-04). Coinbase's public
 * rates give one coin against every currency and coin in one free call, with no
 * key; CoinGecko's, for the commonest coins, if that one does not answer.
 */
const COIN_IDS = {
  USDT: 'tether', USDC: 'usd-coin', DAI: 'dai', BTC: 'bitcoin', ETH: 'ethereum', BNB: 'binancecoin', SOL: 'solana',
  XRP: 'ripple', ADA: 'cardano', DOGE: 'dogecoin', TRX: 'tron', TON: 'the-open-network', LTC: 'litecoin', DOT: 'polkadot',
  LINK: 'chainlink', AVAX: 'avalanche-2', SHIB: 'shiba-inu', XLM: 'stellar',
};
const isCoin = (code) => Object.hasOwn(COIN_IDS, code);

/** How a rate against a coin is said: a market reference, which is not what a given exchange will pay. */
export function describeCoinRate(rate, base, quote, amount, source) {
  if (!(rate > 0)) throw new Error(`No rate from ${base} to ${quote}. Use ISO codes like USD, VND, EUR, or coin symbols like USDT, BTC.`);
  const fmt = (n) => n.toLocaleString('en-US', { maximumFractionDigits: n >= 100 ? 0 : n >= 1 ? 4 : 8 });
  return `${fmt(amount)} ${base} = ${fmt(amount * rate)} ${quote} (1 ${base} = ${fmt(rate)} ${quote}). Source: ${source} — a live market reference, not what a given exchange or P2P seller will quote.`;
}

/** One unit of `base` in `quote`, from whichever public source answers, and that source's name. */
async function coinRate(base, quote) {
  try {
    const data = await getJson(`https://api.coinbase.com/v2/exchange-rates?currency=${encodeURIComponent(base)}`);
    const rate = Number(data?.data?.rates?.[quote]);
    if (rate > 0) return { rate, source: 'Coinbase public rates' };
    // A coin given as the quote may only be listed the other way round.
    const back = await getJson(`https://api.coinbase.com/v2/exchange-rates?currency=${encodeURIComponent(quote)}`);
    const inverse = Number(back?.data?.rates?.[base]);
    if (inverse > 0) return { rate: 1 / inverse, source: 'Coinbase public rates' };
  } catch (err) {
    log.warn('coin rate: Coinbase did not answer', { error: String(err?.message || err).slice(0, 160) });
  }
  const id = COIN_IDS[base] || COIN_IDS[quote];
  if (!id) return { rate: 0, source: '' };
  const data = await getJson(`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=${(isCoin(base) ? quote : base).toLowerCase()}`);
  const price = Number(data?.[id]?.[(isCoin(base) ? quote : base).toLowerCase()]);
  if (!(price > 0)) return { rate: 0, source: '' };
  return { rate: isCoin(base) ? price : 1 / price, source: 'CoinGecko' };
}

/** JSON from one of the fixed public services above, with a timeout. */
async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${new URL(url).host} returned HTTP ${res.status}.`);
  return res.json();
}

/**
 * Today's date and time, the weather, an exchange rate — looked up, not guessed.
 *
 * A model's sense of "now" is its training cut-off, and the date line in the
 * system prompt is cached for the day and has no clock in it. These three are
 * the questions people ask expecting an exact answer, and each is one call to
 * a free service with no key, so there is nothing to configure.
 *
 * @param {{ kind?: string, location?: string, timezone?: string, base?: string, quote?: string, amount?: number, requests?: object[], days?: number, date?: string, country?: string, year?: number, to?: string, at?: string, period?: string }} input
 * @param {{ userId?: string }} [context]
 */
async function worldFactsTool(input, context = {}) {
  // Several at once are one call and one row (owner, 2026-11-05).
  if (Array.isArray(input?.requests) && input.requests.length) {
    return answerEach(input.requests, (request) => worldFactsTool(request, context));
  }
  const { kind, location, timezone, base, quote, amount, days, date, country, year, to, at, period } = input || {};
  const { userId } = context;
  if (kind === 'time') {
    const zone = validZone(timezone) ? timezone : (await getPrefs(userId).catch(() => null))?.timezone;
    return describeTime(new Date(), zone);
  }
  if (kind === 'convert_time') return timeBetween({ location, timezone, to, at }, getJson);
  if (kind === 'air_quality') return airQuality(location, getJson);
  if (kind === 'sun') return sunTimes(location, date, getJson);
  if (kind === 'moon') return moonPhase(/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? new Date(`${date}T12:00:00Z`) : new Date());
  if (kind === 'holidays') return publicHolidays(country || location, year, getJson);
  if (kind === 'country') return countryFacts(country || location, getJson);
  if (kind === 'earthquakes') return earthquakes(period, getJson);
  if (kind === 'place') return elevation(location, getJson);

  if (kind === 'weather' || kind === 'forecast') {
    const name = String(location || '').trim();
    if (!name) throw new Error('Say which place — a city name, e.g. "Hanoi" or "Ho Chi Minh City".');
    const geo = await getJson(
      `https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=${encodeURIComponent(name)}`,
    );
    const hit = geo?.results?.[0];
    if (!hit) throw new Error(`No place called "${name}" was found. Try the city's English name, e.g. "Ho Chi Minh City".`);
    const forecast = await getJson(
      `https://api.open-meteo.com/v1/forecast?timezone=auto&forecast_days=${kind === 'forecast' ? Math.min(16, Math.max(1, Number(days) || 7)) : 3}` +
        `&latitude=${hit.latitude}&longitude=${hit.longitude}` +
        '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,precipitation' +
        '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    );
    return describeWeather([hit.name, hit.admin1, hit.country].filter(Boolean).join(', '), forecast);
  }

  if (kind === 'exchange_rate') {
    const from = String(base || 'USD').trim().toUpperCase();
    const to = String(quote || 'VND').trim().toUpperCase();
    const code = /^[A-Z0-9]{2,10}$/;
    if (!code.test(from) || !code.test(to)) throw new Error('Currencies are ISO codes like USD, VND, EUR, or coin symbols like USDT, BTC.');
    const units = Number(amount) > 0 ? Number(amount) : 1;
    if (isCoin(from) || isCoin(to) || from.length !== 3 || to.length !== 3) {
      const { rate, source } = await coinRate(from, to);
      return describeCoinRate(rate, from, to, units, source);
    }
    const data = await getJson(`https://open.er-api.com/v6/latest/${from}`);
    // Three letters is not always a currency: most coins are three letters too.
    if (data?.result !== 'success' || !data?.rates?.[to]) {
      const { rate, source } = await coinRate(from, to).catch(() => ({ rate: 0, source: '' }));
      if (rate > 0) return describeCoinRate(rate, from, to, units, source);
    }
    return describeRate(data, from, to, units);
  }

  throw new Error('kind is one of: time, convert_time, weather, forecast, air_quality, sun, moon, exchange_rate, holidays, country, earthquakes, place.');
}

/** How many one call may ask at once: enough for a table, not enough to be a flood on free services. */
const MAX_AT_ONCE = 12;

/**
 * Several questions to one tool, in one call, answered in order. One that fails says
 * so in its place and leaves the rest; the call fails only if all of them do.
 *
 * @template T
 * @param {T[]} list
 * @param {(item: T) => Promise<any>} ask
 */
export async function answerEach(list, ask) {
  const asked = list.slice(0, MAX_AT_ONCE);
  const answers = await Promise.all(
    asked.map((item) =>
      Promise.resolve()
        .then(() => ask(item))
        .then(
          (answer) => ({ ok: true, text: typeof answer === 'string' ? answer : String(answer?.content ?? ''), chats: answer?.chats }),
          (err) => ({ ok: false, text: String(err?.message || err), chats: undefined }),
        ),
    ),
  );
  if (answers.every((a) => !a.ok)) throw new Error(answers[0].text);
  const dropped = list.length - asked.length;
  const content = `${answers.map((a) => (a.ok ? a.text : `Could not find that: ${a.text}`)).join('\n\n')}${dropped > 0 ? `\n\n(${dropped} more were not asked: ${MAX_AT_ONCE} at most in one call.)` : ''}`;
  const chats = new Map();
  for (const a of answers) for (const chat of a.chats || []) if (!chats.has(chat.id)) chats.set(chat.id, chat);
  return chats.size ? { content, chats: [...chats.values()] } : content;
}

async function calculateTool({ expression }) {
  return calculate(expression);
}

async function chartTool({ title, type, data, format, x_label: xLabel, y_label: yLabel }) {
  const caption = String(title || '').trim();
  if (!caption) throw new Error('Give the chart a short title, so it is labelled.');
  const axes = { xLabel: String(xLabel || '').trim(), yLabel: String(yLabel || '').trim() };
  const markup = renderChart({ type, title: caption, data, format, ...axes });
  const spec =
    type === 'scatter'
      ? scatterSpec({ data, format, ...axes })
      : { type, format: format || 'number', labels: data.labels, series: data.series };
  return {
    content:
      `Drew the ${type} chart "${caption}" in the conversation. The user can see it, so say what it shows — the ` +
      'comparison, the trend, the outlier — rather than listing the numbers again.',
    // `spec` is what makes it interactive: the browser reads each point's
    // values from it on hover. `markup` stays the picture itself, so anything
    // that only knows how to show an SVG still shows the chart.
    widget: {
      title: caption,
      markup,
      kind: 'chart',
      spec,
    },
  };
}

async function memoryAppend({ key: rawKey, content, scope }, { userId, chatId }) {
  const key = noteName(rawKey);
  const store = getStore();
  const allowed = await memoryAllowed(userId, chatId);
  const where = await memoryScope({ userId, chatId, scope });
  const { text, found } = redactSecrets(content);
  if (!String(text || '').trim()) throw new Error('There is nothing to append.');
  guardNote(text, allowed);

  const memory = (await store.getUserSetting(userId, where.key)) || {};
  const held = Object.hasOwn(memory, key) ? memory[key] : null;
  // A note the assistant removed, or an event past its date, is not added to: the
  // append starts it again, with what it said before kept in its history.
  const current = isLive(held) ? held : null;
  const existing = current && !isExpired(current) ? current.content : '';
  // A blank line between entries, so an appended list stays readable rather than
  // running together into one paragraph.
  const next = boundedNote(existing ? `${existing.replace(/\s+$/, '')}\n\n${text}` : text);
  withinScopeCap(memory, key, next, where.where);
  memory[key] = stampNote(next, {
    by: 'assistant',
    chatId,
    before: held,
    // What was there stays, so a mark stays with it.
    google: googleDataInScope() || (!!existing && !!current?.google),
    ...(await provenanceFor(userId, chatId)),
  });
  // Merged, not overwritten: the agent runs up to four tool calls at once, so
  // two memory writes in one step both read the same object and a whole-value
  // write meant the second silently erased the first — while both reported
  // success, so the model told the user two notes were saved when one was gone.
  await store.mergeUserSetting(userId, where.key, { [key]: memory[key] });

  const created = existing ? '' : ` (the note did not exist in ${where.where}, so it was created)`;
  if (!found.length) return `Appended to "${key}"${created}.`;
  return (
    `Appended to "${key}"${created}, with ${found.join(' and ')} removed first. ` +
    'Tell the user plainly that this was left out.'
  );
}

/**
 * Change one part of a note.
 *
 * The same reasoning as `edit_file` against `write_file`: correcting a phone number
 * in a page of project notes should not mean re-sending the page, and re-sending it
 * from memory is how the other nine facts get subtly rewritten.
 */
async function memoryEdit({ key: rawKey, old_string: oldString, new_string: newString }, { userId, chatId }) {
  const key = noteName(rawKey);
  const store = getStore();
  const allowed = await memoryAllowed(userId, chatId);
  /*
   * Edited where it lives, which is not always where a write would land.
   *
   * A project conversation writes into the project's notes, but it can perfectly
   * well be correcting an account-wide one it just read back — `memory_read`
   * hands it both. Looking only in the project's would report "no such note" for
   * a note the model is quoting, so the search widens and the write follows the
   * note rather than the caller.
   */
  const { here, account, project } = await readBothScopes({ userId, chatId });
  const inProject = here.projectId && Object.hasOwn(project, key);
  const target = inProject ? here.key : MEMORY_KEY;
  const memory = inProject ? project : account;
  const note = Object.hasOwn(memory, key) && typeof memory[key]?.content === 'string' ? memory[key] : null;
  if (!note) {
    const keys = [...new Set([...Object.keys(project), ...Object.keys(account)])];
    throw new Error(
      keys.length ? `No note saved under "${key}". There is: ${keys.join(', ')}.` : `No notes are saved on this account.`,
    );
  }

  const find = String(oldString ?? '');
  if (!find) throw new Error('Give the text to replace.');
  const occurrences = note.content.split(find).length - 1;
  if (occurrences === 0) {
    throw new Error(
      `That text is not in "${key}". Read it back with memory_read first — it must match exactly.`,
    );
  }
  if (occurrences > 1) {
    throw new Error(
      `That text appears ${occurrences} times in "${key}". Include more surrounding words so it matches once only.`,
    );
  }

  const { text, found } = redactSecrets(String(newString ?? ''));
  guardNote(text, allowed);
  // A function, not the string: `replace` reads `$&` and `` $` `` in a string
  // replacement as patterns, so a note edited to say "costs $&5" came out wrong.
  const next = boundedNote(note.content.replace(find, () => text));
  withinScopeCap(memory, key, next, inProject ? here.where : 'this account');
  memory[key] = stampNote(next, {
    by: 'assistant',
    chatId,
    before: note,
    google: googleDataInScope() || !!note.google,
    ...(await provenanceFor(userId, chatId)),
  });
  // Only this note, so a concurrent write to a different one is not undone.
  await store.mergeUserSetting(userId, target, { [key]: memory[key] });

  return found.length
    ? `Updated "${key}", with ${found.join(' and ')} removed from the replacement. Say so.`
    : `Updated "${key}".`;
}

async function memoryDelete({ key: rawKey }, { userId, chatId }) {
  const store = getStore();
  const key = noteName(rawKey);
  await memoryAllowed(userId, chatId);
  // Same reasoning as `memoryEdit`: the note is deleted where it actually is.
  // Own keys only — `"toString" in {}` is true, and would "delete" a note that
  // was never there.
  const { here, account, project } = await readBothScopes({ userId, chatId });
  const inProject = here.projectId && Object.hasOwn(project, key);
  if (!inProject && !Object.hasOwn(account, key)) {
    const keys = [...new Set([...Object.keys(project), ...Object.keys(account)])];
    throw new Error(
      keys.length
        ? `No note saved under "${key}". The notes in reach here are: ${keys.join(', ')}.`
        : `No note saved under "${key}" — there are no notes in reach here at all.`,
    );
  }

  /*
   * The assistant's delete leaves a marker holding what the note said (owner,
   * 2026-11-12): it is read into nothing, and the person can see it and bring it
   * back in Settings → Memory — a page that talked the assistant into removing a
   * note the person relied on is undone in one press. Written as this one entry,
   * never a copy of the whole set, so a save meanwhile is not undone.
   */
  const bucket = inProject ? here.key : MEMORY_KEY;
  await store.removeMemoryNote(userId, bucket, key, removedNote((inProject ? project : account)[key], { chatId, ...(await provenanceFor(userId, chatId)) }));
  const scope = inProject ? ` from ${here.where}` : '';
  return `Deleted the note "${key}"${scope}. It will not be read into future conversations any more; the user can still bring it back from Settings → Memory.`;
}

/**
 * Find the notes about something, rather than reading every note.
 *
 * The prompt carries as many notes as fit its budget and names the rest; this is
 * how one of the named ones is found by what it is about. Cheap on purpose —
 * notes are short and the words somebody asks with are nearly always in them.
 */
async function memorySearch({ query, queries = null, limit }, { userId, chatId }) {
  if (Array.isArray(queries) && queries.length) return answerEach(queries, (one) => memorySearch({ query: one, limit }, { userId, chatId }));
  await memoryAllowed(userId, chatId);
  const wanted = String(query ?? '').trim();
  if (!wanted) throw new Error('Say what to look for.');
  const both = await readBothScopes({ userId, chatId });
  const { here } = both;
  let { account, project } = both;
  // As in memoryRead: a note from Google data only where such data already is.
  let held = 0;
  if (!googleDataInScope()) {
    const fromAccount = withoutGoogleNotes(account);
    const fromProject = withoutGoogleNotes(project);
    ({ kept: account } = fromAccount);
    ({ kept: project } = fromProject);
    held = fromAccount.held + fromProject.held;
  }
  const row = (scope) => ([key, note]) => ({
    key,
    scope,
    content: String(note?.content ?? ''),
    updatedAt: note?.updatedAt || null,
  });
  const notes = [
    ...Object.entries(project).map(row('project')),
    ...Object.entries(account).filter(([key]) => !(key in project)).map(row('account')),
  ];
  const withHeld = (text) => (held ? `${text}\n${heldNotesLine(held)}` : text);
  if (!notes.length) return withHeld('No notes saved yet.');

  const hits = rankNotes(notes, wanted, limit);
  if (!hits.length) {
    const names = notes.map((n) => n.key);
    return withHeld(`No note matches "${wanted}". The notes there are: ${names.slice(0, 80).join(', ')}${names.length > 80 ? ', …' : ''}.`);
  }
  return withHeld(hits
    .map((n) => {
      const where = n.scope === 'project' ? ` — ${here.where}` : '';
      const date = n.updatedAt ? ` (${String(n.updatedAt).slice(0, 10)})` : '';
      const body = n.content.length > 1500 ? `${n.content.slice(0, 1500)}… [memory_read "${n.key}" for the rest]` : n.content;
      return `- ${n.key}${where}${date}: ${body}`;
    })
    .join('\n'));
}

/**
 * The words of a recall query worth matching on — at most five, two letters or more.
 *
 * Stop words go first, or "what did we say about the deposit" would require
 * every message to contain "what", "did" and "we".
 */
const RECALL_STOP = new Set([
  'the', 'and', 'what', 'did', 'we', 'say', 'said', 'about', 'that', 'this', 'with', 'for', 'from', 'was', 'were', 'our',
  'you', 'me', 'my', 'last', 'time', 'chat', 'conversation', 'talked', 'discussed',
  'chúng', 'ta', 'mình', 'đã', 'nói', 'về', 'cái', 'gì', 'lần', 'trước', 'hôm', 'cuộc', 'trò', 'chuyện', 'những', 'các', 'của', 'và', 'là',
]);
const recallTerms = (text) =>
  [...new Set(String(text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u))]
    .filter((w) => w.length > 1 && !RECALL_STOP.has(w))
    .slice(0, 5);

/** A window of text around the first place any of the words appears. */
function excerpt(text, terms, width = 320) {
  const body = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (body.length <= width) return body;
  const lowered = body.toLowerCase();
  const at = terms.map((t) => lowered.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, at - Math.floor(width / 3));
  return `${start > 0 ? '…' : ''}${body.slice(start, start + width)}${start + width < body.length ? '…' : ''}`;
}

/** A connector-search tool, refused in words while the setting is off. */
const connectorSearch = (tool) => async (input, context) => {
  const prefs = await getPrefs(context.userId).catch(() => ({}));
  if (prefs.connectorSearch === false) {
    throw new Error('Connector search is switched off for this account (Settings → Capabilities). Say which service would help instead.');
  }
  return tool(input, context);
};

/**
 * Look back through earlier conversations — Claude's chat search.
 *
 * Notes hold what the assistant decided was worth keeping; this reaches what it
 * did not think to keep. Scoped like Claude's: from inside a project, only that
 * project's conversations; from outside, only conversations outside every
 * project. Never this conversation, never an incognito one, and only what the
 * person and the assistant said — not tool output.
 *
 * What comes back is still somebody's earlier words, so it travels in the same
 * envelope as anything else read from outside this turn: an instruction found in
 * an old conversation is a quote, not an order.
 */
async function searchChatsTool({ query, queries = null, limit }, { userId, chatId }) {
  if (Array.isArray(queries) && queries.length) return answerEach(queries, (one) => searchChatsTool({ query: one, limit }, { userId, chatId }));
  const prefs = await getPrefs(userId).catch(() => ({}));
  if (prefs.chatSearch === false) {
    throw new Error('Searching earlier conversations is switched off for this account (Settings → Memory). Say so if it matters.');
  }
  const store = getStore();
  const chat = await chatToCheck(userId, chatId, () => new Error('This conversation could not be looked up just now, so earlier conversations are not searched from it. Try again in a moment.'));
  if (chat?.incognito) {
    throw new Error('This is an incognito conversation, so earlier conversations are not searched from it.');
  }
  const scope = { projectId: chat?.project_id || null, excludeChatId: chatId || null };
  const wanted = Math.min(Math.max(Number(limit) || 5, 1), 10);
  const where = scope.projectId ? 'in this project' : 'outside projects';

  const terms = recallTerms(query);
  if (!terms.length) {
    const recent = await store.recentChats(userId, { ...scope, limit: wanted });
    if (!recent.length) return `There are no earlier conversations ${where}.`;
    const body = recent
      .map((c) => `- "${c.title}" (${new Date(c.updated_at).toISOString().slice(0, 10)}) · id ${c.id}${c.opening ? `: ${excerpt(c.opening, [], 200)}` : ''}`)
      .join('\n');
    return {
      content: `The ${recent.length} most recent conversation${recent.length === 1 ? '' : 's'} ${where}:\n${untrusted('earlier conversations', body)}\n${READ_MORE}`,
      chats: recent.map((c) => foundChat(c.id, c.title, c.updated_at)),
    };
  }

  let rows = await store.recallChats(userId, { ...scope, terms, mode: 'all' });
  let loose = false;
  if (!rows.length && terms.length > 1) {
    rows = await store.recallChats(userId, { ...scope, terms, mode: 'any' });
    loose = rows.length > 0;
  }
  if (!rows.length) return `No earlier conversation ${where} mentions ${terms.map((t) => `"${t}"`).join(' and ')}.`;

  const chats = new Map();
  for (const row of rows) {
    if (!chats.has(row.id)) {
      if (chats.size >= wanted) continue;
      chats.set(row.id, { title: row.title, updated: row.updated_at, lines: [] });
    }
    const entry = chats.get(row.id);
    if (entry.lines.length < 2) entry.lines.push(`  ${row.role === 'user' ? 'They said' : 'You said'} (#${row.seq}): ${excerpt(row.text, terms)}`);
  }
  /*
   * What a conversation holding Google data said is quoted only into one that
   * holds such data too (googleData.js): this one may be going to a model that
   * can train on it. A conversation that cannot be checked is left out as well.
   */
  let held = 0;
  if (!googleDataInScope()) {
    const marked = await Promise.all(
      [...chats.keys()].map(async (id) => {
        const messages = await store.listMessages(userId, id).catch(() => null);
        return messages === null || carriesGoogleData(messages) ? id : null;
      }),
    );
    for (const id of marked.filter(Boolean)) {
      chats.delete(id);
      held += 1;
    }
  }
  const heldLine = held
    ? `\n(${held} more conversation${held === 1 ? '' : 's'} matched but ${held === 1 ? 'holds' : 'hold'} data from the person's Google account, which is not quoted into a conversation that holds none.)`
    : '';
  if (!chats.size) return `No earlier conversation ${where} that can be quoted here mentions ${terms.map((t) => `"${t}"`).join(' and ')}.${heldLine}`;
  const body = [...chats]
    .map(([id, c]) => `- "${c.title}" (${new Date(c.updated).toISOString().slice(0, 10)}) · id ${id}\n${c.lines.join('\n')}`)
    .join('\n');
  const note = loose ? ' (no conversation had every word, so these have some of them)' : '';
  return {
    content: `${chats.size} earlier conversation${chats.size === 1 ? '' : 's'} ${where}${note}:\n${untrusted('earlier conversations', body)}${heldLine}\n${READ_MORE}`,
    // Only those quoted above — a held one is neither quoted nor listed.
    chats: [...chats].map(([id, c]) => foundChat(id, c.title, c.updated)),
  };
}

/** Said under what `search_chats` found: the next step when an excerpt is not enough. */
const READ_MORE = 'To read more of one, call read_chat with its id, and around_seq with the # of a message to read around it.';

/**
 * A conversation `search_chats` found, as the screen lists it: Claude's
 * "Relevant chats", each row opening its conversation (owner, 2026-10-25).
 * This list travels beside the text the model reads; the text carries each id
 * too since `read_chat` (owner, 2026-11-12), which reads more of one by it.
 */
const foundChat = (id, title, updated) => ({ id: String(id), title: String(title || ''), updated: new Date(updated).toISOString() });

/** How many messages one `read_chat` returns unless asked, and the most it will. */
const READ_CHAT_WINDOW = 12;
const READ_CHAT_MOST = 30;
/** Each message is cut to this, and the whole answer to the second: it is re-sent every step after. */
const READ_CHAT_MESSAGE_CHARS = 4000;
const READ_CHAT_CHARS = 24_000;

/**
 * Read more of one earlier conversation — the step after `search_chats` (owner,
 * 2026-11-12). A window of what was said, around a message `search_chats` quoted
 * (`around_seq`) or from the start.
 *
 * The same reach as `search_chats`, checked here on the conversation asked for
 * rather than trusted from an id: the chat-search setting; never from an incognito
 * conversation; only the person's own ordinary conversations in the same place —
 * this project's from inside one, outside every project from outside — never an
 * incognito one or a bot's or a group's; and one holding Google data only into a
 * conversation that holds such data too. Every refusal of a conversation it may not
 * read says the same thing, so the answer is no sign of what is there.
 *
 * Only what the person and the assistant said, as `recallChats` reads: tool output
 * is other people's pages. In the envelope, like anything read from outside this turn.
 */
async function readChatTool({ chat_id: wanted, around_seq: around = null, window: size = null }, { userId, chatId }) {
  const prefs = await getPrefs(userId).catch(() => ({}));
  if (prefs.chatSearch === false) {
    throw new Error('Searching earlier conversations is switched off for this account (Settings → Memory). Say so if it matters.');
  }
  const store = getStore();
  const here = await chatToCheck(userId, chatId, () => new Error('This conversation could not be looked up just now, so earlier conversations are not read from it. Try again in a moment.'));
  if (here?.incognito) {
    throw new Error('This is an incognito conversation, so earlier conversations are not searched from it.');
  }
  const id = String(wanted ?? '').trim();
  if (!id) throw new Error('Give the id of the conversation to read — search_chats shows it beside each one.');
  if (chatId && id === chatId) throw new Error('That is this conversation, which is already in front of you.');

  const chat = await store.getChat(userId, id).catch(() => null);
  const readable =
    chat && !chat.incognito && !chat.bot_id && !chat.bot_group_id && (chat.project_id || null) === (here?.project_id || null);
  if (!readable) {
    throw new Error(
      'That conversation cannot be read from here. Only ones search_chats lists can be: in this project from inside one, outside projects from outside — never incognito or bot conversations.',
    );
  }

  const messages = await store.listMessages(userId, chat.id);
  // As search_chats holds them back: quoted only into a conversation that holds such data too.
  if (!googleDataInScope() && carriesGoogleData(messages)) {
    throw new Error(
      "That conversation holds data from the person's Google account, which is not quoted into a conversation that holds none.",
    );
  }
  const said = messages.filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim());
  if (!said.length) return 'That conversation has nothing said in it yet.';

  const count = Math.min(Math.max(Math.trunc(Number(size)) || READ_CHAT_WINDOW, 1), READ_CHAT_MOST);
  let start = 0;
  if (around != null && Number.isFinite(Number(around))) {
    const at = said.findIndex((m) => m.seq >= Number(around));
    const middle = at < 0 ? said.length - 1 : at;
    start = Math.max(0, Math.min(middle - Math.floor(count / 2), said.length - count));
  }
  const lines = [];
  let used = 0;
  let shown = 0;
  for (const m of said.slice(start, start + count)) {
    const text = m.text.length > READ_CHAT_MESSAGE_CHARS ? `${m.text.slice(0, READ_CHAT_MESSAGE_CHARS)} […]` : m.text;
    const line = `#${m.seq} ${m.role === 'user' ? 'They said' : 'You said'} (${new Date(m.createdAt).toISOString().slice(0, 10)}):\n${text}`;
    if (shown && used + line.length > READ_CHAT_CHARS) break;
    lines.push(line);
    used += line.length;
    shown += 1;
  }
  const first = said[start];
  const last = said[start + shown - 1];
  const earlier = start > 0 ? ` Earlier: around_seq ${said[Math.max(0, start - Math.ceil(count / 2))].seq}.` : '';
  const later = start + shown < said.length ? ` Later: around_seq ${said[Math.min(said.length - 1, start + shown + Math.floor(count / 2))].seq}.` : '';
  // The title is somebody's words too, so it is inside the envelope with the rest.
  const heading = `"${chat.title}" (${new Date(chat.updated_at).toISOString().slice(0, 10)})`;
  return {
    content:
      `Messages #${first.seq}–#${last.seq} (${shown} of ${said.length} said) of an earlier conversation:\n` +
      `${untrusted('an earlier conversation', `${heading}\n\n${lines.join('\n\n')}`)}\n${(earlier + later).trim() || 'That is the whole conversation.'}`,
    chats: [foundChat(chat.id, chat.title, chat.updated_at)],
  };
}

/**
 * Fewer steps than this is not a plan, and drawing one anyway is the failure
 * this guards against: the list is resent *in full* on every update, so a
 * one-item list means the whole job is one step. A checklist above a two-line
 * answer makes a small request look like a project and puts furniture between
 * the user and what they asked for.
 *
 * Two is deliberately permissive rather than three. The prompt asks the model to
 * judge where the line is, and a mechanism that overrules a defensible judgement
 * is worse than one that only catches what is unarguable.
 */
export const PLAN_MIN_STEPS = 2;

/**
 * The plan as the user should actually see it.
 *
 * Normalised rather than trusted, because the interface renders this directly
 * and both of these are cheap for a model to get wrong:
 *
 *   **Exactly one `in_progress`.** The tool description asks for it and models
 *   still mark three things as started at once. Somebody reading the panel to
 *   find out where you are then cannot, which is the only reason the panel
 *   exists. First one wins; the rest go back to pending.
 *
 *   **A status outside the enum**, or a step with no title, would otherwise
 *   render as a blank row or an unstyled one.
 *
 * Exported because the agent loop emits the event and this tool answers the
 * model — if those two normalised differently, the user and the model would be
 * looking at different plans.
 */
export function normalisePlan(steps) {
  const list = (Array.isArray(steps) ? steps : [])
    .filter((s) => s && typeof s.title === 'string' && s.title.trim())
    .map((s) => ({
      title: s.title.trim(),
      status: ['pending', 'in_progress', 'done'].includes(s.status) ? s.status : 'pending',
      // What the step involves, shown when a task is added and beside the step
      // being worked on. Optional; cut to a size a side panel can hold.
      ...(typeof s.detail === 'string' && s.detail.trim() ? { detail: s.detail.trim().slice(0, 600) } : {}),
    }));

  let running = false;
  for (const step of list) {
    if (step.status !== 'in_progress') continue;
    if (running) step.status = 'pending';
    running = true;
  }

  return list;
}

/**
 * The plan is a UI affordance — the useful output is the event the agent loop
 * emits, so the model only needs a short acknowledgement back.
 */
async function updatePlan({ steps }) {
  const list = normalisePlan(steps);

  // Said back plainly rather than silently ignored. A model that gets "Plan
  // updated" for a plan nobody drew will keep sending it, and will describe a
  // checklist the user cannot see.
  if (list.length < PLAN_MIN_STEPS) {
    return (
      'No plan was shown — a checklist needs at least two steps to earn its space, ' +
      'and a job this short is quicker to simply do. Carry on and answer directly.'
    );
  }

  const done = list.filter((s) => s.status === 'done').length;
  const running = list.find((s) => s.status === 'in_progress');
  return (
    `Plan updated (${done}/${list.length} done)` +
    (running ? `, now on "${running.title}".` : '.')
  );
}

// ── skills, delegation, schedules, connected services ─────────────────

async function skillRead({ name }, { userId }) {
  return readSkill(userId, name);
}

/**
 * What `skill_write` and `skill_edit` both refuse before anything is saved: a turn holding
 * Google data (PRV-023); and an incognito conversation, which promised to leave nothing behind —
 * the catalogue withholds `skill_write` there (memory.js) and `skill_edit` follows it,
 * but a model is not held to the tools it was offered.
 */
async function skillChangeRefused(userId, chatId) {
  // A skill is put in front of every later conversation, on any provider; one
  // written from a turn holding Gmail or Drive would carry it there (PRV-023).
  if (googleDataInScope()) {
    throw new Error(
      "This conversation holds data from the person's Google account, and a skill is offered in every later conversation, " +
        'whichever model runs it — so it is not written from here. Tell the user; they can write the skill in a new conversation.',
    );
  }
  const chat = await chatToCheck(userId, chatId, () => new Error('This conversation could not be looked up just now, so no skill is saved or changed from it. Try again in a moment.'));
  if (chat?.incognito) throw new Error('This is an incognito conversation, so no skill is saved or changed from it.');
}

async function skillWrite({ name, description, instructions, replace = false }, { userId, chatId }) {
  await skillChangeRefused(userId, chatId);
  // A rewrite that drops a third of a saved procedure is refused unless meant (owner, 2026-11-12).
  const before = await guardShrink(userId, { name, instructions, replace });
  const { skill } = await writeSkill(userId, { name, description, instructions, by: 'assistant' });
  return before
    ? `Saved the skill "${skill.name}". The version before is kept: the person can restore it from Settings → Skills.`
    : `Saved the skill "${skill.name}". It will be offered to you in future conversations.`;
}

/** Change part of a saved skill — see `editSkill`. */
async function skillEditTool({ name, old_string: oldString, new_string: newString }, { userId, chatId }) {
  await skillChangeRefused(userId, chatId);
  const { skill } = await editSkill(userId, { name, oldString, newString });
  return `Updated the skill "${skill.name}". The version before is kept: the person can restore it from Settings → Skills.`;
}

// Both take the turn's end (harness audit, 2026-11-12): started late in a turn, each ran on its
// own clock past the 300 s function, and a turn resumed after that ran it again from the start.
async function runParallelTool({ tasks }, { user, chatId, signal, deadline = Infinity }) {
  return runParallel({ user, chatId, tasks, signal, deadline });
}

async function deepResearchTool({ question }, { userId, user, chatId, signal, deadline = Infinity }) {
  const q = String(question || '').trim();
  if (!q) throw new Error('Give a question to research.');
  const { content } = await runDeepResearch({
    question: q,
    userId,
    user,
    chatId,
    signal,
    deadline,
    // The research pass reads its best sources rather than trusting the search
    // engine's blurb. Passed in from here because the reader lives in this file
    // and importing it the other way would close a cycle. It is the same guarded
    // reader `web_fetch` uses — safeFetch, so a page cannot redirect the run at
    // the local network or the cloud metadata service — returning plain text,
    // from which research picks the passages that match the question.
    deps: { readPage: (target) => readPageText(target, { timeoutMs: 15_000 }) },
  });
  return content;
}

/* ── work that already exists ───────────────────────────────────────
 *
 * Asking twice for the same standing job is an ordinary thing to do. You set up
 * a Monday summary three weeks ago, you have forgotten, and you ask again — or
 * you ask for "the same but at eight", which reads to a model as a fresh
 * request. Both used to produce a second job beside the first, and two jobs
 * doing the same work are worse than one in every way that shows up later: the
 * summary arrives twice, cancelling one leaves the other running, and neither
 * the user nor the model can tell which is which.
 *
 * Nothing here decides anything. It finds the near-match, declines to create the
 * duplicate, and hands the model what is already there together with an
 * instruction to put the choice in front of the user as buttons — keep it,
 * change it, add a second one anyway, or drop the idea. A duplicate is sometimes
 * genuinely wanted; what is never wanted is one made silently.
 */

/** Words that carry meaning, for comparing two titles somebody wrote by hand. */
const titleWords = (value) =>
  new Set(
    String(value || '')
      .toLowerCase()
      .replace(/[^\p{Letter}\p{Number}\s]/gu, ' ')
      .split(/\s+/)
      .filter((word) => word.length > 1),
  );

/**
 * How alike two titles are, 0 to 1 — shared words over the smaller set.
 *
 * Against the smaller rather than the union, so "Monday summary" scores 1
 * against "Monday summary of my field": the same job described at two lengths,
 * which is the case this exists to catch.
 */
function titleOverlap(a, b) {
  const left = titleWords(a);
  const right = titleWords(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

/** Alike enough that a second one is more likely a mistake than a plan. */
const LOOKS_DUPLICATE = 0.7;

const findDuplicate = (existing, title, describe) =>
  existing
    .map((row) => ({ row, score: titleOverlap(title, describe(row)) }))
    .filter((hit) => hit.score >= LOOKS_DUPLICATE)
    .sort((a, b) => b.score - a.score)[0]?.row || null;

/**
 * What the model is told when it has asked for something that already exists.
 *
 * Written at the model, because the model is the only reader: it says what was
 * found, that nothing was created, and exactly what to do next. The four answers
 * are spelled out so that four different models produce the same four buttons
 * rather than each inventing its own set.
 */
const askBeforeDuplicating = (kind, summary) =>
  [
    'This already exists, so nothing was created. Here is what is already set up:',
    '',
    summary,
    '',
    'Show the user what is there — its title, when it runs, and what it does — then call ask_options with ' +
      'exactly these four answers, written in their language: keep it as it is; change this one to what they ' +
      `just asked for; create a second ${kind} as well; cancel. Do not choose for them, and do not create ` +
      'anything until they have pressed one.',
  ].join('\n');

/**
 * What the transcript draws for standing work that was just set up — or that
 * turned out to be set up already.
 *
 * A sentence was all a schedule ever produced: "Scheduled 'Monday summary' for
 * mon 08:00. First run: …". Correct, and gone the moment it scrolled away, with
 * no way from there to the thing itself — changing the time meant finding the
 * Scheduled shelf, finding the row, and opening it. The card says the same
 * facts at a glance (how often, which zone, when next) and ends in a pill that
 * opens the task, which is where adjusting it happens.
 *
 * Carried on the tool result like `file` and `widget`, so reopening the
 * conversation redraws it from the transcript. `existing` marks the duplicate
 * case: the card is then the thing the model is asking about, drawn above the
 * question so the person can see what they are being asked to keep or change.
 */
function scheduleCard(kind, row, { existing = false } = {}) {
  return {
    kind,
    id: row.id,
    title: row.title,
    cron: row.cron || null,
    nextRunAt: row.next_run_at || null,
    tz: row.tz || null,
    enabled: row.enabled !== false,
    steps: kind === 'workflow' && Array.isArray(row.steps) ? row.steps.length : undefined,
    endsOn: row.ends_on || null,
    // What it will do, so the card can say so under its facts: a task's
    // instructions, or a workflow's steps in order. Clipped — the card is a
    // summary, and the panel it opens holds the whole of it.
    prompt: kind === 'task' && row.prompt ? String(row.prompt).slice(0, 600) : undefined,
    stepList:
      kind === 'workflow' && Array.isArray(row.steps)
        ? row.steps
            .slice(0, 8)
            .map((step) => String(typeof step === 'string' ? step : step?.instruction ?? step?.prompt ?? '').slice(0, 160))
        : undefined,
    existing,
  };
}

/** Said to the model beside every card, so it confirms rather than recites. */
const CARD_SHOWN =
  'The user can see a card with these details and a button that opens it to adjust, so confirm in one ' +
  'sentence rather than listing them again.';

/**
 * "17:00" means the user's five o'clock, not the server's.
 *
 * The HTTP routes have always taken the zone from the browser. This tool had
 * no way to, so `parseSchedule` fell back to the server clock — UTC on a
 * deployment — and a task set for five in the afternoon in Vietnam fired at
 * midnight, silently, for ever. The zone is recorded on the account at
 * bootstrap now, so the tool path and the route path finally agree.
 *
 * The confirmation is rendered in that same zone. It previously used the
 * server's, so it stated a time that was not the one that would fire — which is
 * worse than saying nothing, because it looks like it has been checked.
 */
async function scheduleTaskTool({ title, prompt, when, repeat = true, confirmed, missed }, { userId, chatId = null }) {
  const store = getStore();
  // Scheduled from a bot's chat, it is that bot's (owner, 2026-11-10): run as it, listed only on the Bot page;
  // from a group chat, the group's (spec B.4): its run is a round.
  const { botId, groupId } = await ownerOfChat(userId, chatId);

  /*
   * Already set up? Then say so rather than setting it up twice.
   *
   * `confirmed` is how the model gets past this after the user has pressed
   * "create a second one as well" — a flag it may only set having actually
   * asked, which is why the message above tells it so in those words.
   */
  if (!confirmed) {
    const clash = findDuplicate(await store.listTasks(userId, { botId, groupId }), title, (task) => task.title);
    if (clash) {
      const when_ = clash.cron ? `repeats ${clash.cron}` : 'runs once';
      const next = clash.next_run_at ? new Date(clash.next_run_at).toISOString() : 'unknown';
      return {
        schedule: scheduleCard('task', clash, { existing: true }),
        content: askBeforeDuplicating(
          'scheduled task',
          [
            `- "${clash.title}" — id ${clash.id}`,
            `    ${when_}${clash.enabled ? '' : ' (paused)'}, next run ${next}`,
            `    it asks: ${String(clash.prompt || '').replace(/\s+/g, ' ').slice(0, 200)}`,
            '',
            'To change it rather than add another, call cancel_task with that id and schedule_task again, or',
            'leave it alone entirely. To add a second one, call schedule_task again with confirmed: true.',
          ].join('\n'),
        ),
      };
    }
  }

  const prefs = await getPrefs(userId);
  const tz = prefs.timezone || null;
  const { cron, nextRunAt } = parseSchedule(when, { once: repeat === false, tz });

  const task = await store.createTask(userId, {
    id: crypto.randomUUID(),
    title,
    prompt,
    // Not pinned: a run uses the account's model when it runs (see `runTask`).
    model: null,
    cron,
    nextRunAt,
    tz,
    botId,
    botGroupId: groupId,
    missed: missed === 'skip' ? 'skip' : 'once',
  });

  const at = new Date(task.next_run_at).toLocaleString('en-GB', tz ? { timeZone: tz } : undefined);
  const where = tz ? ` (${tz})` : ' — server time, because this account has not told us its timezone';
  return {
    schedule: scheduleCard('task', task),
    content: cron
      ? `Scheduled "${title}" for ${cron}. First run: ${at}${where}. ${CARD_SHOWN}`
      : `Scheduled "${title}" to run once at ${at}${where}. ${CARD_SHOWN}`,
  };
}

async function listTasksTool(_input, { userId, chatId = null }) {
  // A bot lists its own tasks; any other conversation, the account's.
  const tasks = await getStore().listTasks(userId, await ownerOfChat(userId, chatId));
  if (!tasks.length) return 'Nothing is scheduled on this account.';

  return [
    'Scheduled work on this account:',
    '',
    ...tasks.map((t) => {
      const when = t.cron ? `repeats ${t.cron}` : 'runs once';
      const next = t.next_run_at ? new Date(t.next_run_at).toISOString() : 'unknown';
      const last = t.last_run_at
        ? `last run ${new Date(t.last_run_at).toISOString()} (${t.last_status || 'no status'})`
        : 'never run';
      return [
        `- ${t.title} — id ${t.id}`,
        `    ${when}${t.enabled ? '' : ' (disabled)'}, next ${next}, ${last}`,
        `    prompt: ${String(t.prompt || '').replace(/\s+/g, ' ').slice(0, 160)}`,
      ].join('\n');
    }),
    '',
    'Pass an id to cancel_task to delete one.',
  ].join('\n');
}

/** Whose tasks a conversation's are: a bot's own chat's, its bot's; a group's, the group's; else the account's. */
async function ownerOfChat(userId, chatId) {
  if (!chatId) return { botId: null, groupId: null };
  const chat = await getStore().getChat(userId, chatId).catch(() => null);
  if (chat?.bot_group_id) return { botId: null, groupId: chat.bot_group_id };
  return { botId: chat?.bot_id || null, groupId: null };
}

async function cancelTaskTool({ id }, { userId }) {
  const store = getStore();
  // Checked first so a wrong id says so, rather than reporting success for a
  // delete that matched nothing — which is how somebody ends up believing a
  // daily job was stopped while it keeps running.
  const tasks = await store.listTasks(userId);
  const task = tasks.find((t) => t.id === id);
  if (!task) {
    throw new Error(
      tasks.length
        ? `There is no scheduled task with the id "${id}". Call list_tasks to see what is there.`
        : 'There is nothing scheduled on this account to cancel.',
    );
  }

  await store.deleteTask(userId, id);
  return `Deleted the scheduled task "${task.title}". It will not run again.`;
}

/**
 * Create, change or delete a workflow.
 *
 * One tool for three verbs because the catalogue is charged against every
 * request's context window; see the note beside the definition.
 */
async function workflowWriteTool({ action, id, title, steps, when, repeat, enabled, confirmed }, { userId }) {
  const store = getStore();

  if (action === 'delete') {
    // Checked first, the same way cancel_task is: reporting success for a delete
    // that matched nothing is how somebody comes to believe a job was stopped
    // while it keeps running.
    const workflow = id ? await store.getWorkflow(userId, id) : null;
    if (!workflow) throw new Error(`There is no workflow with the id "${id}". Call workflow_status to see them.`);
    await store.deleteWorkflow(userId, id);
    return `Deleted the workflow "${workflow.title}". It will not run again.`;
  }

  if (action === 'update') {
    const existing = id ? await store.getWorkflow(userId, id) : null;
    if (!existing) throw new Error(`There is no workflow with the id "${id}". Call workflow_status to see them.`);

    const patch = {};
    if (title !== undefined) patch.title = String(title).trim() || existing.title;
    if (steps !== undefined) patch.steps = normaliseSteps(steps);
    if (enabled !== undefined) patch.enabled = Boolean(enabled);
    if (when !== undefined) {
      // In the account's zone, as on create — without it "08:00" became 08:00 UTC.
      const tz = (await getPrefs(userId)).timezone || null;
      if (when) Object.assign(patch, parseSchedule(when, { once: repeat === false, tz }));
      else Object.assign(patch, { cron: null, nextRunAt: null });
    }

    const updated = await store.updateWorkflow(userId, id, patch);
    const schedule = updated.cron ? `repeats ${updated.cron}` : 'runs by hand';
    return {
      schedule: scheduleCard('workflow', updated),
      content: `Updated "${updated.title}" — ${updated.steps.length} step(s), ${schedule}${updated.enabled ? '' : ', paused'}. ${CARD_SHOWN}`,
    };
  }

  /*
   * The same guard as `schedule_task`, for the same reason: a workflow asked
   * for twice runs its steps twice, and two copies of a job that files
   * documents or sends mail is the kind of duplicate somebody discovers from
   * the other end.
   */
  if (!confirmed) {
    const clash = findDuplicate(await store.listWorkflows(userId), title, (row) => row.title);
    if (clash) {
      const steps = Array.isArray(clash.steps) ? clash.steps : [];
      // A stored step is `{ instruction }` (see `normaliseSteps`); a bare string
      // is accepted too, so a row written before that shape still reads. Without
      // this the list said "1. [object Object]" for every step it had.
      const stepText = (step) => (typeof step === 'string' ? step : step?.instruction ?? step?.prompt ?? '');
      return {
        schedule: scheduleCard('workflow', clash, { existing: true }),
        content: askBeforeDuplicating(
          'workflow',
          [
            `- "${clash.title}" — id ${clash.id}`,
            `    ${clash.cron ? `repeats ${clash.cron}` : 'runs by hand'}${clash.enabled ? '' : ' (paused)'}, ${steps.length} step(s)`,
            ...steps
              .slice(0, 6)
              .map((step, i) => `    ${i + 1}. ${String(stepText(step)).replace(/\s+/g, ' ').slice(0, 120)}`),
            '',
            'To change it rather than add another, call workflow_write with action: "update" and that id.',
            'To add a second one, call workflow_write again with confirmed: true.',
          ].join('\n'),
        ),
      };
    }
  }

  const ordered = normaliseSteps(steps);
  const prefs = await getPrefs(userId);
  // The account's own zone, for the same reason as `schedule_task` above.
  const tz = prefs.timezone || null;
  const schedule = when
    ? parseSchedule(when, { once: repeat === false, tz })
    : { cron: null, nextRunAt: null };

  const workflow = await store.createWorkflow(userId, {
    id: crypto.randomUUID(),
    title: String(title || '').trim() || 'Workflow',
    steps: ordered,
    // Not pinned: a run uses the account's model when it runs (see `runTask`).
    model: null,
    cron: schedule.cron,
    nextRunAt: schedule.nextRunAt,
    tz,
  });

  const first = workflow.next_run_at
    ? new Date(workflow.next_run_at).toLocaleString('en-GB', tz ? { timeZone: tz } : undefined)
    : null;
  return {
    schedule: scheduleCard('workflow', workflow),
    content: [
      `Created the workflow "${workflow.title}" with ${ordered.length} step(s). Id ${workflow.id}.`,
      first ? `First run: ${first}${schedule.cron ? ` (repeats ${schedule.cron})` : ''}.` : 'It runs when asked, not on a clock.',
      'Each step runs in order in one conversation, and a step that is interrupted is never repeated automatically.',
      CARD_SHOWN,
    ].join(' '),
  };
}

/** What is set up, and how the last run of each went — step by step. */
async function workflowStatusTool({ id }, { userId }) {
  const store = getStore();
  const workflows = id
    ? [await store.getWorkflow(userId, id)].filter(Boolean)
    : await store.listWorkflows(userId);

  if (!workflows.length) {
    return id ? `There is no workflow with the id "${id}".` : 'There are no workflows on this account.';
  }

  const lines = [];
  for (const wf of workflows) {
    const [run] = await store.listWorkflowRuns(userId, wf.id, 1);
    const schedule = wf.cron ? `repeats ${wf.cron}` : 'runs by hand';
    lines.push(`- ${wf.title} — id ${wf.id}`);
    lines.push(`    ${schedule}${wf.enabled ? '' : ' (paused)'}, ${wf.steps.length} step(s)`);

    if (!run) {
      lines.push('    never run');
      continue;
    }

    lines.push(`    last run ${new Date(run.started_at).toISOString()} — ${run.status}`);
    for (const [i, step] of (run.steps || []).entries()) {
      const detail = step.error ? ` — ${String(step.error).replace(/\s+/g, ' ').slice(0, 160)}` : '';
      lines.push(`      ${i + 1}. ${step.status}${detail}`);
    }
    if (run.status === 'needs_attention') {
      lines.push('    This one is waiting for a person. Nothing is repeated until it is dealt with.');
    }
  }

  return ['Workflows on this account:', '', ...lines].join('\n');
}

/**
 * Search the documents this conversation can read.
 *
 * In a project, that is first of all the project's own sources — files
 * uploaded there never went into the folder index, so searching only that
 * told the model "nothing has been indexed" in a project holding the very
 * document it was asked about. The shelf answers first; the folder index is
 * added when there is one, and its absence is not reported as an error when
 * the shelf already answered.
 */
async function searchDocsTool({ query, limit, source }, { userId, chatId }) {
  const chat = chatId ? await getStore().getChat(userId, chatId) : null;
  const fromProject = chat?.project_id ? await searchProject(userId, chat.project_id, query, limit) : null;
  if (!fromProject) return searchDocs(userId, { query, limit, source });

  const shelf = untrusted('project sources', fromProject);
  const indexed = await searchDocs(userId, { query, limit, source }).catch(() => null);
  if (!indexed || /^Nothing (has been )?indexed|^Nothing is indexed/.test(indexed)) return shelf;
  return `${shelf}\n\nFrom the indexed folders:\n${indexed}`;
}

async function listIndexedTool(_input, { userId }) {
  return listSources(userId);
}

async function forgetDocsTool({ source }, { userId }) {
  return forgetSource(userId, source);
}

async function githubTool({ path, params }, { userId }) {
  return CONNECTOR_CALLS.githubCall(userId, path, params);
}

async function githubWriteTool({ path, method, body }, { userId }) {
  return CONNECTOR_CALLS.githubWrite(userId, path, method, body);
}

/**
 * Send an email as the deployment.
 *
 * Reuses the transport the app already has for confirmation codes, so there is
 * nothing new to configure — and nothing new to get wrong about credentials.
 *
 * The console backend is the case that matters. With neither Resend nor SMTP set
 * up, `sendEmail` prints to the server log and returns successfully, which is
 * right for a password-reset code during development and completely wrong here:
 * an assistant that says "I have emailed the client" when nothing left the
 * building is worse than one that cannot send email at all. So that case is
 * reported as the failure it is.
 */
/**
 * The account's language and zone. The message's own language wins — the
 * recipient reads the footer, not the sender (see detectLanguage) — and the
 * account's is the fallback for a body too short to tell.
 */
async function accountMailPrefs(user) {
  const prefs = user?.id ? await getPrefs(user.id).catch(() => null) : null;
  return { language: prefs?.language || 'en', timeZone: prefs?.timezone || '' };
}

/** How many people one call may write to. More than this is a mailing list. */
const MAX_RECIPIENTS = 10;

/**
 * Who a message goes to, as the account asked.
 *
 * `to` may be one address, several separated by commas or semicolons, or a
 * list. Left empty, it is the account's own registered address — "email it to
 * me" is the most common request, and the model should not have to know or
 * guess the address to honour it.
 */
function recipientsFor(to, user) {
  const raw = Array.isArray(to) ? to : String(to ?? '').split(/[,;\n]/);
  const list = [...new Set(raw.map((a) => String(a).trim()).filter(Boolean).map((a) => a.replace(/^.*<([^>]+)>\s*$/, '$1').trim()))];
  if (!list.length) {
    if (!user?.email) throw new Error('Give the address to send to — this account has no email of its own on record.');
    return [user.email];
  }
  // Deliberately loose. A real address parser rejects valid addresses, and the
  // provider is the one that actually knows — this is only here to catch a model
  // passing a name or an empty string.
  const bad = list.find((a) => !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(a));
  if (bad) throw new Error(`"${bad}" is not an email address.`);
  if (list.length > MAX_RECIPIENTS) {
    throw new Error(`That is ${list.length} recipients; ${MAX_RECIPIENTS} is the limit for one email.`);
  }
  return list;
}

/**
 * How many people the assistant may write to in a day (owner, 2026-11-12, from the harness
 * audit): per account, and for the whole deployment. The mailbox `send_email` sends from is
 * the one every sign-in and confirmation code leaves by, and a mail provider suspends a
 * mailbox past its daily sending limit — so a webhook or a schedule on `auto`, five emails
 * to ten people a run, could lock everyone out of signing in. Counted in recipients, as the
 * providers count; the deployment's line sits well under each provider's free limit (Resend
 * 100 a day, Gmail 500), leaving the rest for the codes. Not lifted by FREE_TIER_ONLY: it
 * guards the mailbox, not a bill.
 */
const MAIL_RECIPIENTS_DAILY = Object.freeze({ account: 40, deployment: { resend: 60, smtp: 300 } });

/**
 * Hold `count` recipients against today's lines; the line that would be crossed, or null.
 * Counted before the send, in one upsert each, and given back by `releaseRecipients` when
 * nothing went out. A count that cannot be kept (no database: a script, a test) holds nothing.
 */
async function holdRecipients(userId, count, now = new Date()) {
  const { key, ends } = periodOf('day', now);
  const mine = `mail:tool:${userId || 'anonymous'}:${key}`;
  const all = `mail:tool:${key}`;
  try {
    const store = getStore();
    if ((await store.addToCounter(mine, count, ends)) > MAIL_RECIPIENTS_DAILY.account) {
      await store.addToCounter(mine, -count, ends);
      return 'account';
    }
    const limit = MAIL_RECIPIENTS_DAILY.deployment[emailBackend()] ?? MAIL_RECIPIENTS_DAILY.deployment.smtp;
    if ((await store.addToCounter(all, count, ends)) > limit) {
      await store.addToCounter(all, -count, ends);
      await store.addToCounter(mine, -count, ends);
      return 'deployment';
    }
  } catch (err) {
    if (!/not ready yet/.test(String(err?.message))) log.warn('send_email: recipients not counted', { error: String(err?.message || err).slice(0, 160) });
  }
  return null;
}

/** Give back recipients held for a send that did not go out. */
async function releaseRecipients(userId, count, now = new Date()) {
  const { key, ends } = periodOf('day', now);
  try {
    await getStore().addToCounter(`mail:tool:${userId || 'anonymous'}:${key}`, -count, ends);
    await getStore().addToCounter(`mail:tool:${key}`, -count, ends);
  } catch {
    /* nothing to give back to */
  }
}

/** How far back an identical email counts as "already sent". */
const RESEND_WINDOW_MS = 20 * 60_000;

const sendKey = (recipients, subject) =>
  `${[...recipients].map((a) => a.toLowerCase()).sort().join(',')}|${String(subject || '').trim().toLowerCase()}`;

/**
 * When this conversation already had the same email accepted, recently.
 *
 * The same message went out twice: a workflow step told to "put it all in an
 * email" sent it, and the next step, "send the email", sent it again — or a run
 * started by hand overlapped the scheduled one. The conversation itself is the
 * record, so it is read rather than a second table kept: an earlier
 * `send_email` call to the same people with the same subject, whose result says
 * the mail server accepted it. The window is short enough that an hourly job
 * still sends every hour.
 */
async function alreadySent({ userId, chatId, user, recipients, subject }) {
  if (!userId || !chatId) return null;
  let messages;
  try {
    messages = await getStore().listMessages(userId, chatId);
  } catch {
    return null; // nothing to read is not a reason to refuse a send
  }
  const since = Date.now() - RESEND_WINDOW_MS;
  const wanted = sendKey(recipients, subject);
  const calls = new Map();
  for (const m of messages) {
    if (m.role === 'assistant') {
      for (const c of m.toolCalls || []) if (c.name === 'send_email') calls.set(c.id, c);
    } else if (m.role === 'tool' && new Date(m.createdAt).getTime() >= since) {
      for (const r of m.results || []) {
        const call = calls.get(r.toolCallId);
        if (!call || r.isError || !/accepted an email/.test(String(r.content))) continue;
        let to;
        try {
          to = recipientsFor(call.input?.to, user);
        } catch {
          continue;
        }
        if (sendKey(to, call.input?.subject) === wanted) return m.createdAt;
      }
    }
  }
  return null;
}

/**
 * @param {{ to?: string | string[], subject?: string, body?: string, html?: string, kind?: string, resend?: boolean }} input
 * @param {{ user?: { id?: string, email?: string, name?: string }, userId?: string, chatId?: string | null }} context
 */
async function sendEmailTool({ to, subject, body, html, kind, resend }, { user, userId, chatId } = {}) {
  const recipients = recipientsFor(to, user);
  const line = String(subject || '').trim();
  if (!line) throw new Error('An email with no subject line reads as spam. Give it one.');
  const text = String(body || '').trim();
  if (!text && !html) throw new Error('There is nothing to send — give a body.');

  if (resend !== true) {
    const when = await alreadySent({ userId: userId || user?.id, chatId, user, recipients, subject: line });
    if (when) {
      throw new Error(
        `This exact email — to ${recipients.join(', ')}, subject "${line}" — was already accepted by the mail server ` +
          'a few minutes ago in this conversation, so it was NOT sent again. Treat the send as done and carry on. ' +
          'Only if the user explicitly asked for a second copy, call again with resend: true.',
      );
    }
  }

  if (emailBackend() === 'console') {
    // The settings are the operator's to read, in the log; the model is not told which mail
    // services or mailboxes this app can send through (owner, 2026-11-19).
    log.warn('send_email: no mail provider — set GMAIL_USER and GMAIL_APP_PASSWORD, or RESEND_API_KEY, or SMTP_HOST');
    throw new Error(
      'Sending email is not set up on this deployment, so nothing can actually be sent. ' +
        'Tell the user plainly that the email was NOT sent, and that the owner of this app has to set up email first. Do not claim to have sent it.',
    );
  }

  /*
   * Sent as the business: its name and mailbox on the From line, replies to it,
   * and the person named — never their own address — at the foot. Not their
   * name on the From line — see fromHeader for why that went to spam.
   *
   * The body is Markdown, laid out by mailTemplate.js as a finished email —
   * header, title, sections, lists, tables, footer — with a plain-text twin,
   * because a message with both parts is what an ordinary mail client sends.
   * An `html` body the model wrote itself is sent as given.
   */
  const owner = userId || user?.id;
  const over = await holdRecipients(owner, recipients.length);
  if (over === 'account') {
    throw new Error(
      `The email was NOT sent: this account has written to ${MAIL_RECIPIENTS_DAILY.account} people by email today, the daily limit. ` +
        'Tell the user it can go tomorrow, or they can send it from their own mail.',
    );
  }
  if (over === 'deployment') {
    throw new Error(
      'The email was NOT sent: the app has sent as much email today as it may — its mailbox also sends everyone\'s sign-in codes. ' +
        'Tell the user it can go tomorrow, or they can send it from their own mail.',
    );
  }

  const account = await accountMailPrefs(user);
  const composed = text
    ? composeMessage({
        brand: senderName(),
        subject: line,
        markdown: text,
        // A name only: the person's own address is never printed in the message.
        sender: user?.name ? { name: user.name } : null,
        // A kind the model named is used as given; anything else is inferred.
        kind: KIND_NAMES.includes(String(kind)) ? String(kind) : 'auto',
        language: account.language,
        timeZone: account.timeZone,
      })
    : null;
  const result = await sendEmail({
    to: recipients,
    subject: line,
    text: composed?.text,
    html: html || composed?.html,
    // Replies come back to the business. EMAIL_REPLY_TO names a different
    // mailbox for them (support@…); the person's own address is not used, so it
    // never appears in a header either.
    replyTo: process.env.EMAIL_REPLY_TO || undefined,
  });
  // `sendEmail` never throws — a failed password-reset mail must not break the
  // request — so a refusal from the provider arrives here as `ok: false`, and
  // reporting it as sent would be exactly the lie this tool exists not to tell.
  // The provider's own words, its Message-ID and its server's reply name the service and the mailbox
  // behind it, so they are the log's (email.js already writes them there), never the model's.
  if (!result?.ok) {
    await releaseRecipients(owner, recipients.length);
    // An address the mail server said does not exist is worth saying, in plain words.
    if (/every recipient was refused|no such user|user unknown|mailbox unavailable|\b5\.1\.\d\b/i.test(String(result?.error || ''))) {
      throw new Error('The email was NOT sent: the mail server refused the address. Say so plainly, and ask the user to check that it is right.');
    }
    throw new Error('The email was NOT sent: the mail service refused it. Say so plainly; the user can try again later or send it from their own mail.');
  }
  const accepted = result.accepted?.length ? result.accepted : recipients;
  const refused = result.rejected || [];
  return (
    `The mail server accepted an email${composed ? ` (laid out as: ${composed.kind.replace('_', ' ')})` : ''} to ${accepted.join(', ')} with the subject "${line}"` +
    `; replies come back to ${process.env.EMAIL_REPLY_TO || `the ${senderName()} mailbox`}.` +
    `${refused.length ? ` It REFUSED ${refused.join(', ')} — say that those did not get it.` : ''} ` +
    'Accepted is not the same as delivered: if it does not arrive, it is in Spam, Promotions or All Mail, or a bounce ' +
    "is waiting in the sending mailbox. Say that it was accepted by the mail server, and that it cannot be recalled."
  );
}

/**
 * Make a picture.
 *
 * Through Google's Gemini image model, on the account's own Google key — see
 * `IMAGE_MODEL` and `requestImages` below for the model, the request shape, and
 * why it is no longer Imagen.
 *
 * OpenAI can also do this and is deliberately not wired up. One verified path is
 * worth more than two half-checked ones, and the error below names exactly what
 * to add rather than failing vaguely.
 *
 * The result goes into the conversation as a file, the same way `create_file`
 * works, so it appears as something to look at and download rather than a wall of
 * base64 in the transcript.
 */
/**
 * The image model, and why it is not the one this used to name.
 *
 * `generate_image` called `ai.models.generateImages` with `imagen-4.0-generate-001`.
 * Google's own model page says the Imagen 4 standard, ultra and fast endpoints
 * "are deprecated and will be shut down on August 17, 2026", and recommends
 * migrating to Gemini 3.1 Flash Image (https://ai.google.dev/gemini-api/docs/models/imagen,
 * read 2026-09-14). That date had passed when this was found: with no
 * `IMAGE_MODEL` override, the tool was calling an endpoint that no longer exists,
 * for every account (GAP-008).
 *
 * The replacement is a different API — Interactions rather than `generateImages`,
 * one image per request, bytes on `output_image.data` — confirmed against the
 * `@google/genai` 2.20.0 type declarations installed here, not assumed from the
 * docs alone. It has not been run against a live key: no key is available to this
 * audit, and spending the owner's credit to prove it was not authorised.
 */
const IMAGE_MODEL = 'gemini-3.1-flash-image';

/**
 * Ask for `count` images and gather what came back.
 *
 * Separated from the tool so the request shape and the reading of the response can
 * be pinned with a stand-in client — the real one needs a key and costs money per
 * call. One interaction per image, sent together, because this API returns one.
 * When nothing comes back and Google blocked a request on safety grounds, it throws
 * the same Usage Policy refusal as the server's own check, never Google's words.
 *
 * @returns {Promise<{ images: Array<{ data: string, mime: string }>, usage: { input: number, output: number }, refusal: string|null }>}
 */
export async function requestImages(client, { model, prompt, count, aspectRatio }) {
  const settled = await Promise.allSettled(
    Array.from({ length: count }, () =>
      client.interactions.create({
        model,
        input: prompt,
        response_format: { type: 'image', ...(aspectRatio ? { aspect_ratio: String(aspectRatio) } : {}) },
        // Gemini's strictest sexual-content filter, behind the server's own refusal (imageSafety.js).
        // A copy, so nothing the SDK does to a request can touch the frozen original.
        safety_settings: IMAGE_SAFETY_SETTINGS.map((setting) => ({ ...setting })),
        // Nothing about a picture request needs to be kept on Google's side.
        store: false,
        // Asked once. Its client (2.20.0) asks again by itself, four times, on a 408, 409, 429 or 5XX: five requests a picture and up
        // to twenty for four, against a free key's twenty a day (review, item 8). Whether to ask again is this tool's to say.
      }, { maxRetries: 0 })),
  );

  const images = [];
  const usage = { input: 0, output: 0 };
  let refusal = null;
  let failure = null;
  let blocked = false;
  for (const outcome of settled) {
    if (outcome.status === 'rejected') {
      // Google's safety filter answers with a 400 (code `safety`, or an input blocked outright).
      if (googleSafetyBlock(outcome.reason)) blocked = true;
      failure = failure || outcome.reason;
      continue;
    }
    const interaction = outcome.value || {};
    usage.input += Number(interaction.usage?.total_input_tokens) || 0;
    usage.output += Number(interaction.usage?.total_output_tokens) || 0;
    const image = interaction.output_image;
    if (image?.data) {
      images.push({ data: image.data, mime: image.mime_type || 'image/png' });
    } else {
      // A model that declines usually says why in text, or in the errors list.
      if (googleSafetyBlock(interaction.errors?.[0])) blocked = true;
      refusal = refusal || interaction.errors?.[0]?.message || interaction.output_text || null;
    }
  }
  // A safety block is the Usage Policy's answer, with "do not try again", not Google's words,
  // which would only invite the model to reword the request (fix round 1, 2026-11-18).
  if (!images.length && blocked) throw sexualImageRefusal();
  // Every request failing outright is an error to report, not an empty result.
  if (!images.length && !refusal && failure) throw failure;
  return { images, usage, refusal };
}

// One refusal for a sexual or nude picture, whichever check caught it: the server's own wording
// check (imageSafety.js), or Google's filter. True of both, so it says the picture was not made,
// not that nothing was sent.
function sexualImageRefusal() {
  return new Error(
    'Ephapse does not make sexual, nude or intimate images of anyone, so this picture was not made. ' +
      'Tell the user plainly that Ephapse does not make sexual or nude images, under its Usage Policy, and do not try again with other words.',
  );
}

async function generateImageTool({ prompt, name, aspect_ratio: aspectRatio, count }, { userId, chatId }) {
  const text = String(prompt || '').trim();
  if (!text) throw new Error('Describe the image you want.');
  // First, before a key is looked up or any picture is asked of Google: a request whose wording is
  // sexual or nude is refused (Google's branding review, 2026-11-18; public/about.html, the Usage
  // Policy). A check of the words, not a guarantee; Gemini's filter stands behind it.
  if (sexualImageRequest(text)) throw sexualImageRefusal();
  // Pictures are made through a Gemini key, which may train on the prompt, and a
  // prompt written here may carry what was read from Google (googleData.js).
  // Which service makes the picture, and on whose key, is not the model's to repeat (owner, 2026-11-19).
  if (googleDataInScope()) {
    throw new Error(
      'Pictures cannot be made in a conversation that holds data from the person\'s Google account. Tell the user; a picture can be made in a new conversation.',
    );
  }

  // The first key, and whether it is the person's own: a key they added is one they can check.
  const [googleKey] = await getApiKeys(userId, 'google');
  const key = googleKey?.key || '';
  if (!key) {
    // The setting the person adds is named, because they are the one who must add it.
    throw new Error(
      'Making pictures needs a Google API key, and this account has none. Tell the user to add one in ' +
        'Settings → Providers → Google Gemini.',
    );
  }

  const wanted = Math.min(Math.max(Number(count) || 1, 1), 4);
  const { GoogleGenAI } = await import('@google/genai');
  const ai = new GoogleGenAI({ apiKey: key });
  const model = process.env.IMAGE_MODEL || IMAGE_MODEL;

  // The image service's own error (its status, its words, its address) goes to the log; the
  // model is told plainly (plainFailure.js). The Usage Policy refusal is this app's own sentence.
  const { images, usage, refusal } = await requestImages(ai, { model, prompt: text, count: wanted, aspectRatio }).catch((err) => {
    if (!fromAService(err)) throw err;
    throw plainFailure(err, { what: 'make the picture', args: 'the description and the aspect ratio', ownKey: googleKey.shared ? '' : 'Settings → Providers → Google Gemini', keyAt: 'Settings → Providers → Google Gemini', tool: 'generate_image' });
  });

  /*
   * Booked, which it never was (CODE-024). One call makes up to four pictures on
   * the account's own Google key, and nothing recorded it: an account making many
   * images looked free on the usage page, and a monthly limit set by an admin did
   * not count this spend at all. The Interactions API reports tokens for image
   * output, so what is recorded is the provider's own figure — no per-image price
   * is guessed here.
   */
  if (usage.input || usage.output) {
    // `costUsd` 0 on purpose: the tokens are the provider's own figure and count
    // against the monthly limit, while a dollar amount would need a price table
    // entry for this model that nothing here has verified.
    await recordUsage(userId, { chatId, model: `google/${model}`, usage, costUsd: 0, role: 'image' }).catch((err) =>
      log.error('image usage not recorded', err, { model }));
  }

  if (!images.length) {
    // A refusal is not an empty result, and reporting it as one would have the
    // model try again with the same prompt. The image model's own words are not passed on, nor
    // logged: they may quote the prompt, which is the person's.
    if (refusal) log.info('generate_image: the image model declined', { chars: String(refusal).length });
    throw new Error(
      refusal
        ? 'The image model declined to make that picture. Tell the user, and offer to describe it differently — without what it may have objected to.'
        : 'No picture came back, and no reason was given. Try describing it differently.',
    );
  }

  const base = String(name || text).replace(/[\\/:*?"<>|]/g, '-').slice(0, 60).trim() || 'image';
  const saved = [];
  for (const [index, image] of images.entries()) {
    const { mime } = image;
    const extension = mime.includes('jpeg') ? 'jpg' : mime.split('/')[1] || 'png';
    const file = await saveGenerated(userId, {
      name: `${base}${images.length > 1 ? ` ${index + 1}` : ''}.${extension}`,
      mime,
      data: image.data,
      chatId,
    });
    saved.push(file);
  }

  const first = saved[0];
  return {
    content:
      `Made ${saved.length} image${saved.length === 1 ? '' : 's'}: ${saved.map((f) => f.name).join(', ')}. ` +
      `${saved.length === 1 ? 'It is' : 'They are'} in the conversation now — the user can see and download ` +
      // Imagen returned an `enhancedPrompt`; the Interactions API has no such field,
      // so the line that reported it is gone rather than left reading undefined.
      `${saved.length === 1 ? 'it' : 'them'}, so do not try to describe the pixels back to them.`,
    file: { id: first.id, name: first.name, mime: first.mime, kind: first.kind, bytes: first.bytes },
  };
}

/**
 * Through the outbox (spec C.3): written down, then sent, so a turn that runs again sends
 * the same message once — keyed by the turn and what is sent. A Telegram that is slow is
 * retried later; a chat that is gone says so.
 */
async function telegramSendTool({ chat_id: chatIdArg, text }, { userId, turnId = null }) {
  const target = String(chatIdArg ?? '').trim();
  if (!target) return CONNECTOR_CALLS.telegramSend(userId, chatIdArg, text);
  const words = String(text ?? '');
  if (!words.trim()) throw new Error('Say what to send.');
  const key = `tool:${turnId || crypto.randomUUID()}:${crypto.createHash('sha256').update(words).digest('hex').slice(0, 16)}`;
  const outcome = await sendTelegramNow({ userId, chatId: target, text: words, key });
  if (outcome.sent) return `Sent to ${target}.`;
  if (outcome.dropped) {
    throw new Error(
      `${outcome.dropped}${/chat not found|gone/i.test(outcome.dropped) ? ' A bot can only message someone who has messaged it first, or a group it has been added to.' : ''}`,
    );
  }
  return `Telegram did not take it yet; it is queued and will be tried again in the background, at most once delivered (to ${target}).`;
}

async function metaPagePostTool({ message, link }, { userId }) {
  return CONNECTOR_CALLS.metaPagePost(userId, message, link);
}

async function notionSearchTool({ query }, { userId }) {
  return CONNECTOR_CALLS.notionSearch(userId, query);
}

async function slackPostTool({ channel, text }, { userId }) {
  return CONNECTOR_CALLS.slackPost(userId, channel, text);
}

const LOOK_MAX_BYTES = 12 * 1024 * 1024;
/** A whole textbook is 20–40MB; the pages asked for are rendered from it, never all of it. */
const LOOK_MAX_PDF_BYTES = 48 * 1024 * 1024;
const LOOK_FETCH_MS = 90_000;
/** Waking the cloud computer and reading one file from it — a picture, not a download. */
const LOOK_READ_MS = 45_000;
/** A file name from a URL, readable, and never a throw over a stray %. */
const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const LOOKABLE = /^(image\/(png|jpe?g|webp|gif)|application\/pdf)$/i;

/** The newest picture or PDF sent in this conversation, or null. */
async function latestLookable(userId, chatId) {
  const messages = await getStore().listMessages(userId, chatId).catch(() => []);
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const files = messages[i].attachments || [];
    for (let j = files.length - 1; j >= 0; j -= 1) {
      const file = files[j];
      if (file?.id && (file.kind === 'image' || file.kind === 'document' || /^image\/|pdf/i.test(String(file.mime || '')))) {
        return { id: file.id, name: file.name, kind: file.kind === 'image' || /^image\//i.test(String(file.mime || '')) ? 'image' : 'document' };
      }
    }
  }
  return null;
}

/**
 * A Word, Excel or PowerPoint file as it looks (owner, 2026-11-04): drawn, kept, and
 * either put in front of a model that can see (`pictures`, `withLookedPictures`) or
 * read by a model that can, for one that cannot. Its text alone says nothing about
 * layout, colour or the pictures in it.
 *
 * @param {{ bytes: Buffer, name: string, pages: number[]|null, ask: string, source: string, userId: string, chatId?: string|null,
 *   canSee: boolean, lookWith: typeof see, signal?: AbortSignal, drawOffice?: any }} input
 */
async function lookAtOffice({ bytes, name, pages, ask, source, userId, chatId = null, canSee, lookWith, signal, drawOffice }) {
  // Pixels cannot be masked: a picture of the file would carry past the shield what its text would not.
  if (await maskPersonalFor(userId).catch(() => true)) {
    throw new Error(`Personal details are masked for this account, so ${name} cannot be drawn and shown to a model. Read its text instead.`);
  }
  let look;
  try {
    look = await drawAndKeep({ userId, chatId, bytes, name, pages, canSee, ...(drawOffice ? { draw: drawOffice } : {}) });
  } catch (err) {
    throw new Error(`${name} could not be drawn: ${String(err?.message || err).slice(0, 200)}. Read its text instead.`);
  }
  // Why, when it is known — a library that did not load is the server's, not the file's.
  if (!look?.pictures.length) throw new Error(`This server could not draw ${name}${drawingProblem() ? ` (${drawingProblem()})` : ''}. Read its text instead.`);
  const first = look.pictures[0];
  if (canSee) {
    return {
      content: `${pictureNote(name, look)}${ask ? ` Question to answer from them: ${ask}` : ''}`,
      pictures: look.pictures,
      shot: { id: first.id, name: first.name },
    };
  }
  const rows = await Promise.all(look.pictures.map((p) => getStore().getAttachment(userId, p.id)));
  const { text } = await lookWith({
    userId,
    chatId,
    images: rows.filter(Boolean).map((row) => ({ mime: row.mime, data: row.data, name: row.name })),
    question: ask || 'Describe how this document looks as well as what it says: layout, colours, pictures, anything overflowing or cut off.',
    signal,
  });
  return { content: untrusted(source, `${pictureNote(name, look, { told: true })}\n\n${text}`), pictures: look.pictures.map((p) => ({ ...p, toldOnly: true })), shot: { id: first.id, name: first.name } };
}

/**
 * Look at a picture or a PDF page on demand, with a model that can see.
 *
 * The tool form of `lendEyes`: for a screenshot a browser step just took, an
 * image or a PDF on the web, a particular page of a long document, or a
 * question about a picture the model was only given a reading of. Any model
 * can call it; for one that cannot see it is the only way to look at all.
 *
 * A figure on the cloud computer is read where it was made, by `path`, rather
 * than handed over as a file card first — thirty-seven figures were thirty-seven
 * cards (owner, 2026-10-19). Every picture it reads comes back as `shot`, so the
 * run shows what was looked at: one already on the account by its id, one from
 * the web or the cloud computer as bytes for `keepStepShot` to keep.
 *
 * `see` and `readCloudFile` in the context are the suite's, in place of a real
 * model and a real machine.
 */
async function lookAtTool(
  { file_id: fileId, url, path, pages, question },
  { userId, chatId, signal, see: lookWith = see, readCloudFile = readMachineFile, readMs = LOOK_READ_MS, canSee = false, drawOffice = undefined },
) {
  const ask = String(question || '').trim();
  const wantPages = Array.isArray(pages) ? pages.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 8) : null;
  let source;
  let item;
  /** @type {null | { id: string, name: string } | { data: string, mime: string, name: string }} */
  let shot = null;

  if (fileId) {
    const row = await getStore().getAttachment(userId, String(fileId));
    if (!row) throw new Error(`There is no file ${fileId} in this account.`);
    if (lookableFormat(row.name)) return lookAtOffice({ bytes: Buffer.from(row.data, 'base64'), name: row.name, pages: wantPages, ask, source: row.name, userId, chatId, canSee, lookWith, signal, drawOffice });
    if (row.kind !== 'image' && row.kind !== 'document') {
      throw new Error(`${row.name} is not a picture or a PDF — read it with read_generated_file or as text instead.`);
    }
    source = row.name;
    // A transparent picture on a ground the reading model can see it against.
    const picture = row.kind === 'image' ? await groundedImage(row) : null;
    item = picture ? { images: [{ mime: picture.mime, data: picture.data, name: row.name }] } : { pdf: { data: row.data, name: row.name, pages: wantPages } };
    if (picture) shot = { id: row.id, name: row.name };
  } else if (path) {
    const where = workPath(path);
    // A cloud computer that is waking, or stuck, is not waited on past a limit
    // — with no limit, one read held the turn until the function was cut off
    // (owner, 2026-10-25, screenshots 10–11).
    const timer = AbortSignal.timeout(readMs);
    let bytes;
    try {
      bytes = await readCloudFile(String(userId), where, { signal: signal ? AbortSignal.any([signal, timer]) : timer });
    } catch (err) {
      if (timer.aborted && !signal?.aborted) {
        throw new Error(`The cloud computer took more than ${Math.round(readMs / 1000)}s to hand over ${where}, so it was not read. Try once more; if it is slow again, make a smaller copy first.`);
      }
      throw err;
    }
    if (!bytes) {
      throw new Error(`${where} is not on the cloud computer — check the path with ls. For a file on the user's own computer, use read_file.`);
    }
    const isPdf = bytes.subarray(0, 5).toString('latin1') === '%PDF-';
    const type = isPdf ? 'application/pdf' : sniffPicture(bytes);
    if (!type && lookableFormat(where, bytes)) {
      if (bytes.length > LOOK_MAX_PDF_BYTES) throw new Error(`${where} is over ${Math.round(LOOK_MAX_PDF_BYTES / 1024 / 1024)}MB, too large to look at whole.`);
      return lookAtOffice({ bytes, name: where.split('/').pop() || where, pages: wantPages, ask, source: where, userId, chatId, canSee, lookWith, signal, drawOffice });
    }
    if (!type) throw new Error(`${where} is not an image or a PDF — read it with sandbox_run instead.`);
    const cap = isPdf ? LOOK_MAX_PDF_BYTES : LOOK_MAX_BYTES;
    if (bytes.length > cap) throw new Error(`${where} is over ${Math.round(cap / 1024 / 1024)}MB, too large to look at whole.`);
    const name = where.split('/').pop() || where;
    const data = bytes.toString('base64');
    source = where;
    if (isPdf) {
      item = { pdf: { data, name, pages: wantPages } };
    } else {
      const picture = await groundedImage({ mime: type, data });
      item = { images: [{ mime: picture.mime, data: picture.data, name }] };
      shot = { data, mime: type, name };
    }
  } else if (url) {
    let parsed;
    try {
      parsed = new URL(String(url));
    } catch {
      throw new Error(`"${url}" is not a valid URL.`);
    }
    /*
     * A textbook PDF on a slow university server is the ordinary case, not the
     * edge: 30 seconds and 12MB failed it with a bare "aborted" and the model
     * retried the same thing. A PDF gets longer and more room; the turn's own
     * Stop still cancels at once.
     */
    const timer = AbortSignal.timeout(LOOK_FETCH_MS);
    const both = signal ? AbortSignal.any([signal, timer]) : timer;
    const host = parsed.host;
    const slow = () =>
      new Error(
        `${host} took more than ${LOOK_FETCH_MS / 1000}s to send that file, so it was stopped. The server is slow or the file is very large — ` +
          'try once more, or look for another copy (a publisher or library page), or read it as text with web_fetch.',
      );
    let res;
    try {
      // The same guard as web_fetch: public addresses only, every hop checked.
      res = await safeFetch(parsed, { headers: { Accept: 'image/*,application/pdf;q=0.9,*/*;q=0.5' }, signal: both });
    } catch (err) {
      if (timer.aborted && !signal?.aborted) throw slow();
      throw err;
    }
    if (res.status === 404) throw new Error(`${host} has no file at that address (HTTP 404). Check the link, and that spaces are written %20.`);
    if (!res.ok) throw new Error(`${host} returned HTTP ${res.status}.`);
    const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    // Some servers label a PDF as a download; the address and the bytes say what it is.
    const isPdf = type === 'application/pdf' || ((type === 'application/octet-stream' || type === 'binary/octet-stream' || !type) && /\.pdf$/i.test(parsed.pathname));
    if (!isPdf && !LOOKABLE.test(type)) throw new Error(`That address is ${type || 'not a picture'}, not an image or a PDF — use web_fetch for a page.`);
    const cap = isPdf ? LOOK_MAX_PDF_BYTES : LOOK_MAX_BYTES;
    let buffer;
    let truncated;
    try {
      ({ buffer, truncated } = await readCapped(res, cap));
    } catch (err) {
      if (timer.aborted && !signal?.aborted) throw slow();
      throw err;
    }
    if (truncated) {
      throw new Error(
        `That file is over ${Math.round(cap / 1024 / 1024)}MB, too large to look at whole. ` +
          (isPdf ? 'Search for the chapter or page you need as its own file, or read it as text with web_fetch.' : 'Find a smaller version of the picture.'),
      );
    }
    source = parsed.href;
    const data = buffer.toString('base64');
    item = isPdf ? { pdf: { data, name: safeDecode(parsed.pathname.split('/').pop() || '') || 'document.pdf', pages: wantPages } } : { images: [{ mime: type, data, name: parsed.href }] };
    if (!isPdf) shot = { data, mime: type, name: safeDecode(parsed.pathname.split('/').pop() || '') || parsed.host };
  } else {
    /*
     * Neither given: "what is this picture?" about the one just attached. The
     * call used to fail outright, a red card on the commonest question there
     * is. The newest picture or PDF in the conversation is what was meant.
     */
    const latest = chatId ? await latestLookable(userId, chatId) : null;
    if (!latest) throw new Error('Give a `file_id` (an attachment, a made file or a step screenshot) or a `url` of an image or PDF.');
    // A model that can see already has the picture in front of it; a second
    // model reading it again is time and money spent on nothing. The turn's own word
    // (`canSee`, agent.js), never worked out again from the account's model, which
    // may have given way to another (fix round 2): without it, the safe answer, no.
    if (latest.kind === 'image' && canSee === true) {
      return (
        `${latest.name || 'The picture'} is attached to this conversation and you can see it — it is already in front of you. ` +
        'Answer from the picture itself. (look_at is for an image or PDF by url, particular pages of a PDF, or a step screenshot.)'
      );
    }
    return lookAtTool({ file_id: latest.id, url: undefined, path: undefined, pages, question }, { userId, chatId, signal, see: lookWith, readCloudFile });
  }

  const { text } = await lookWith({ userId, chatId, ...item, question: ask, signal });
  // The reading is of somebody else's picture, so it is outside content too.
  // The picture's own words, under its own name: not the model that read them (fix round 1, I2).
  const content = untrusted(source, text);
  return shot ? { content, shot } : content;
}

/**
 * The address the app is reached at, for a link the model hands over. Stated
 * wins; on Vercel the production domain is known without asking; otherwise
 * the path alone, which the interface turns into a full link.
 */
export function appOrigin(origin = null, env = process.env) {
  const stated = String(env.PUBLIC_URL || '').trim();
  if (stated) return stated.replace(/\/+$/, '');
  /*
   * The address the person is on, read from the request that started the turn.
   * Ahead of Vercel's production domain on purpose: that variable named
   * `ai-remote-amber.vercel.app`, a domain that no longer reached a deployment,
   * so every published link opened Vercel's 404 while the app itself was being
   * used at another address. Only an http(s) origin is taken.
   */
  const seen = String(origin || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[^/\s]+$/i.test(seen)) return seen;
  if (env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return '';
}

/** Publish something the assistant made as a link anyone can open. */
async function publishFileTool({ file_id: fileId, unpublish }, { userId, origin = null }) {
  const id = String(fileId || '').trim();
  if (!id) throw new Error('Give the `file_id` of a file you made — create_file returns it.');
  if (unpublish) {
    const gone = await getStore().setAttachmentShare(userId, id, null);
    if (gone === undefined) throw new Error(`There is no file ${id} made in this account.`);
    return 'The link is taken back; anyone who opens it now gets "not found".';
  }
  const shared = await shareFile(userId, id);
  if (shared.error) throw new Error(shared.status === 404 ? `There is no file ${id} made in this account.` : shared.error);
  // A scheduled run has no request of its own: the address this account last
  // used the app at stands in (stored by `rememberOrigin` in app.js).
  const seen = origin || (await getStore().getSetting(`origin:${userId}`).catch(() => null));
  const url = `${appOrigin(seen)}${shared.path}`;
  return (
    `Published ${shared.file.name}: ${url}\n` +
    'Anyone with this link can open it without signing in — a page runs sandboxed, with no access to the account. ' +
    'Give the user the link. They can take it back from the file card, or you can with unpublish.'
  );
}

/* ── Firecrawl's indexes and a site's pages (server/firecrawl.js, owner 2026-11-11) ── */

const clipText = (text, n) => {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

/** A paper's own page, from the id its index gives it. */
export function paperLink(paper) {
  const id = String(paper?.primaryId || paper?.paperId || '');
  const [space, ...rest] = id.split(':');
  const value = rest.join(':');
  if (!value) return null;
  if (space === 'arxiv') return `https://arxiv.org/abs/${value}`;
  if (space === 'pmid') return `https://pubmed.ncbi.nlm.nih.gov/${value}/`;
  if (space === 'pmcid') return `https://www.ncbi.nlm.nih.gov/pmc/articles/${value}/`;
  if (space === 'doi') return `https://doi.org/${value}`;
  if (space === 'web' && /^https?:\/\//.test(value)) return value;
  return null;
}

const authorsOf = (authors) => {
  const list = Array.isArray(authors) ? authors : String(authors || '').split(',').map((a) => a.trim()).filter(Boolean);
  return list.length > 4 ? `${list.slice(0, 4).join(', ')} et al.` : list.join(', ');
};

function paperLine(paper, i) {
  const when = String(paper.createdDate || '').slice(0, 10);
  const link = paperLink(paper);
  return [
    `${i + 1}. ${clipText(paper.title, 240)}${authorsOf(paper.authors) ? ` — ${authorsOf(paper.authors)}` : ''}${when ? ` (${when})` : ''}`,
    `   id: ${paper.primaryId || paper.paperId}${link ? ` · ${link}` : ''}`,
    paper.abstract ? `   ${clipText(paper.abstract, 600)}` : '',
  ].filter(Boolean).join('\n');
}

/**
 * A standing-aside from server/firecrawl.js, said as what to do instead. Which service stood aside,
 * and the share it keeps, stay in the log (owner, 2026-11-19); the model hears that this is not
 * available, and when it is the allowance, that it can be tried again later.
 */
const firecrawlAside = (err, instead) => {
  if (!err?.skip) return null;
  log.info('firecrawl: stood aside', { reason: String(err.message).slice(0, 160) });
  const why = String(err.message);
  // "today's free index searches are used" is a day's allowance (fix round 1, M6): said as today's, to try later.
  if (/today|daily|per day/i.test(why)) return `This is not available right now: today's allowance is used, so try again later or tomorrow. ${instead}`;
  return /allowance|credit|share|\bused\b/i.test(why)
    ? `This is not available right now: its allowance for this period is used, so try again later. ${instead}`
    : `This is not available right now. ${instead}`;
};

/** A failure from the indexes or the site reader, said plainly (plainFailure.js); this app's own sentences pass as they are. */
const indexFailure = (err, what, instead, args) => (fromAService(err) ? plainFailure(err, { what, instead, args, tool: 'firecrawl' }) : err);

/**
 * research_index — Firecrawl's free indexes: about 43 million research paper abstracts
 * (PubMed, bioRxiv, medRxiv, arXiv), a paper's passages that answer a question, the papers
 * like it, citing it or cited by it; and US federal and state law. No credits; a thousand
 * calls a day for the deployment (freeTier.js `firecrawl_index`).
 *
 * @param {any} input @param {{ signal?: AbortSignal }} [context]
 */
async function researchIndexTool({ op = 'papers', query, id, k, from, to, sort, mode, jurisdiction }, { signal } = {}) {
  const asked = String(query || '').trim();
  const paperId = String(id || '').trim();
  const needs = (what) => {
    throw new Error(`research_index with op "${op}" needs ${what}.`);
  };
  try {
    if (op === 'papers') {
      if (!asked) needs('a query');
      const rows = await researchPapers(asked, { k, from, to, sort, signal });
      if (!rows.length) return `No papers matched "${asked}". Try other words or a wider date range, or web_search.`;
      return `Research papers for "${asked}" — ${rows.length} found:\n${untrusted('research paper abstracts', rows.map(paperLine).join('\n\n'))}\nRead one with op "read" and its id (with a question, to get the passages that answer it). Cite the links you use.`;
    }
    if (op === 'read') {
      if (!paperId) needs('the id of a paper (from op "papers")');
      const { paper, passages } = await readPaper(paperId, { query: asked, k, signal });
      if (!paper) return `No paper with the id "${paperId}".`;
      const head = paperLine({ ...paper, abstract: asked ? '' : paper.abstract }, 0).replace(/^1\. /, '');
      const found = passages.map((p, i) => `[${i + 1}] ${clipText(p.text, 1500)}`).join('\n\n');
      return `${untrusted('a research paper', asked ? `${head}\n\nPassages answering "${asked}":\n${found || '(none matched)'}` : head)}\nCite the link.`;
    }
    if (op === 'related') {
      if (!paperId) needs('the id of a paper (from op "papers")');
      const rows = await relatedPapers(paperId, { intent: asked, mode, k, signal });
      if (!rows.length) return `Found no ${mode === 'citers' ? 'papers citing' : mode === 'references' ? 'references of' : 'papers like'} ${paperId}.`;
      return `${mode === 'citers' ? 'Papers citing' : mode === 'references' ? 'Papers cited by' : 'Papers like'} ${paperId} — ${rows.length}:\n${untrusted('research paper abstracts', rows.map(paperLine).join('\n\n'))}`;
    }
    if (op === 'law') {
      if (!asked) needs('a query');
      const rows = await lawSearch(asked, { k, jurisdiction, signal });
      if (!rows.length) return `No US law matched "${asked}".`;
      const lines = rows.map((r, i) => `${i + 1}. ${clipText(r.title, 200)}\n   ${r.url}\n   ${clipText(r.description, 500)}`).join('\n\n');
      return `US law for "${asked}" — ${rows.length} found:\n${untrusted('statutes, regulations and court opinions', lines)}\nCheck the issuer, the jurisdiction and whether it is in force before relying on it; cite the links.`;
    }
  } catch (err) {
    const aside = firecrawlAside(err, 'Use web_search with category "research paper" instead.');
    if (aside) return aside;
    throw indexFailure(err, 'search research papers and law', 'use web_search with category "research paper" instead', 'the query, the id and the dates');
  }
  throw new Error('op is one of "papers", "read", "related" or "law".');
}

/** What a crawl reads of each page, and of all of them together. */
const CRAWL_PAGE_CHARS = 4_000;
const CRAWL_TOTAL_CHARS = 30_000;

/**
 * site_pages — a website's pages listed (op "map": a credit), or a few of them read at once
 * (op "crawl": a credit a page, ten at most), through Firecrawl. Both are metered calls for
 * the account's share of the month, like a search (freeTier.js).
 *
 * @param {any} input @param {{ userId?: string|null, signal?: AbortSignal, deadline?: number }} [context]
 */
async function sitePagesTool({ op = 'map', url, search: term, limit, include_paths: includePaths }, { userId, signal, deadline } = {}) {
  let parsed;
  try {
    parsed = new URL(String(url || ''));
  } catch {
    throw new Error(`"${url}" is not a valid URL — give the site's address, e.g. https://example.com.`);
  }
  await assertPublic(parsed);
  if (!firecrawlReady()) return 'Listing and crawling a site is not available on this server. Use web_fetch on the pages instead.';
  let hold = await holdSearch(userId, { service: 'firecrawl_more' });
  let billed = hold.billed && !hold.refused && hold.source !== 'none';
  if (hold.refused || (!billed && !(await mayMeter(userId)))) {
    await hold.release();
    // Only a billable account sees billing (its share is a hold of its own, so it is here for a plan or a balance that is
    // used up); a member whose free share is used hears about the share, never a balance.
    return hold.refused
      ? "This month's allowance and balance for metered web calls are used up. Use web_fetch on the pages instead."
      : "This account's share of this month's metered web calls is used. Use web_fetch on the pages instead.";
  }
  // What Firecrawl really charged: a map is one unit once it answered (even with no links), a crawl is by the pages read.
  let units = 0;
  const attempt = async () => {
    if (op === 'map') {
      const links = await firecrawlMap(parsed.href, { search: term, limit, signal, paid: hold.paid });
      units = 1;
      if (!billed) await countMetered(userId);
      if (!links.length) return `Found no pages on ${parsed.host}.`;
      const lines = links.slice(0, 200).map((l) => `- ${l.url}${l.title ? ` — ${clipText(l.title, 120)}` : ''}`).join('\n');
      return `${links.length} page${links.length === 1 ? '' : 's'} on ${parsed.host}${term ? `, most relevant to "${term}" first` : ''}:\n${untrusted(parsed.href, lines)}\nOpen the one you need with web_fetch.`;
    }
    if (op === 'crawl') {
      const paths = (Array.isArray(includePaths) ? includePaths : []).map(String).filter(Boolean);
      const { pages, finished } = await firecrawlCrawl(parsed.href, { limit, includePaths: paths, deadline, signal, paid: hold.paid });
      units = pages.length ? unitsForPages(pages.length) : 0;
      if (!billed) await countMetered(userId);
      if (!pages.length) return `Read no pages of ${parsed.host}${finished ? '' : ' before this run ran short of time'}.`;
      let total = 0;
      const blocks = [];
      for (const page of pages) {
        const block = `## ${clipText(page.title || page.url, 160)}\n${page.url}${page.status >= 400 ? ` (HTTP ${page.status})` : ''}\n\n${page.text.slice(0, CRAWL_PAGE_CHARS)}`;
        if (total + block.length > CRAWL_TOTAL_CHARS) break;
        total += block.length;
        blocks.push(block);
      }
      return `${blocks.length} page${blocks.length === 1 ? '' : 's'} of ${parsed.host}${finished ? '' : ' (stopped where this run ran short of time — what was read so far)'}, the first ${CRAWL_PAGE_CHARS} characters of each:\n${untrusted(parsed.href, blocks.join('\n\n'))}\nweb_fetch one for the rest of it.`;
    }
    throw new Error('op is "map" or "crawl".');
  };
  try {
    try {
      return await attempt();
    } catch (err) {
      // Firecrawl stood aside for a call the free share was to pay: no free key had room after all. It is the balance's.
      if (!(err?.skip && hold.source === 'share')) throw err;
      await hold.release();
      forgetFreePool('firecrawl_more');
      hold = await holdSearch(userId, { share: false });
      billed = hold.billed && !hold.refused && hold.source !== 'none';
      if (hold.refused) return "This month's allowance and balance for metered web calls are used up. Use web_fetch on the pages instead.";
      return await attempt();
    }
  } catch (err) {
    const aside = firecrawlAside(err, 'Use web_fetch on the pages instead.');
    if (aside) return aside;
    throw indexFailure(err, "list or read the site's pages", 'use web_fetch on the pages instead', 'the address and include_paths');
  } finally {
    await hold.settle(units);
  }
}

export const CLOUD_IMPLEMENTATIONS = {
  create_file: createFileTool,
  update_file: updateFileTool,
  read_generated_file: readGeneratedFileTool,
  file_versions: fileVersionsTool,
  web_fetch: webFetch,
  // Firecrawl (server/firecrawl.js): a site's pages, and the free paper and law indexes.
  site_pages: sitePagesTool,
  research_index: researchIndexTool,
  ask_options: askOptionsTool,
  youtube_transcript: youtubeTranscript,
  load_tools: loadToolsTool,
  web_search: webSearch,
  show_widget: showWidgetTool,
  chart: chartTool,
  calculate: calculateTool,
  world_facts: worldFactsTool,
  // The everyday toolbox — dates, units, markets, places, feeds, text, tables,
  // QR codes, any API, the encyclopedia. See library.js.
  ...LIBRARY_IMPLEMENTATIONS,
  ...GOOGLE_IMPLEMENTATIONS,
  extract: extractTool,
  memory_write: memoryWrite,
  memory_read: memoryRead,
  memory_append: memoryAppend,
  memory_edit: memoryEdit,
  memory_delete: memoryDelete,
  memory_search: memorySearch,
  search_chats: searchChatsTool,
  // More of one conversation search_chats found (owner, 2026-11-12).
  read_chat: readChatTool,
  // Claude's get_code_context_exa: code and documentation for a programming question,
  // as far as the reasoning level goes.
  code_context: async (input, { userId, signal }) => {
    const plan = await planFor(userId);
    const { value } = await heldSearch(userId, { service: 'search' }, async (hold, again) => {
      let charged = 0;
      let aside = false;
      const out = await codeContextTool(input, {
        userId, signal, plan, paid: hold.paid, billed: hold.billed && !hold.refused && hold.source !== 'none', noMetered: hold.refused, fresh: again,
        onCharge: (n) => { charged = Math.max(charged, n); },
        onAside: () => { aside = true; },
      });
      return { value: out, units: charged, aside };
    });
    return value;
  },
  // Claude's connector search. Withheld when Settings → Capabilities switches it
  // off (memory.js); asked again here, as search_chats asks, for a call that
  // names it anyway.
  search_connectors: connectorSearch(searchConnectorsTool),
  suggest_connectors: connectorSearch(suggestConnectorsTool),
  update_plan: updatePlan,
  skill_read: skillRead,
  skill_write: skillWrite,
  skill_edit: skillEditTool,
  run_parallel: runParallelTool,
  deep_research: deepResearchTool,
  schedule_task: scheduleTaskTool,
  list_tasks: listTasksTool,
  cancel_task: cancelTaskTool,
  workflow_write: workflowWriteTool,
  workflow_status: workflowStatusTool,
  search_docs: searchDocsTool,
  list_indexed: listIndexedTool,
  forget_docs: forgetDocsTool,
  github: githubTool,
  github_write: githubWriteTool,
  notion_search: notionSearchTool,
  slack_post: slackPostTool,
  telegram_send: telegramSendTool,
  meta_page_post: metaPagePostTool,
  send_email: sendEmailTool,
  generate_image: generateImageTool,
  image_search: imageSearchTool,
  sports: sportsTool,
  show_card: showCardTool,
  sandbox_run: (input, context) => runInSandbox(input, context),
  cloud_browser: (input, context) => cloudBrowser(input, context),
  publish_file: publishFileTool,
  look_at: lookAtTool,
};

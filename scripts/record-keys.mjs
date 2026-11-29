#!/usr/bin/env node
// Record the key guide's clips on the providers' own pages (1.36.0, Task 4): short, sharp,
// paced MP4s of the real OpenRouter, OrcaRouter, Google AI Studio, Runcrate and CoArena key
// pages, the key made and copied, with the API key blurred.
//
//   npm run keys:record                          every provider, in turn
//   npm run keys:record -- --provider=google     one: openrouter, orcarouter, google, runcrate, coarena
//   npm run keys:record -- --by-hand             the owner makes each key while it records (may
//                                                go with --provider=<id>)
//
// FFMPEG must name a full ffmpeg build (libx264, drawtext; scripts/clip-pacing.mjs). It runs on
// Windows, whose own OCR engine reads every kept frame back (scripts/ocr-frames.ps1).
//
// The owner runs it, signed in to their real accounts, so the pages show their keys, and no key
// may reach a kept file. Only the key: the owner ruled on 2026-11-27 ("tôi chỉ cần che api key
// thôi được rồi - các providers đều vậy") that their email, name and picture may show.
//   - Chrome opens headed, with a profile of its own (.recordings/chrome-profile/, ignored by
//     git), drawing at 2×. A provider not signed in is left at its sign-in page and the
//     recorder waits while the owner signs in by hand. It never types a password or a code,
//     never reads the profile, its cookies or its storage, and calls no provider itself: it
//     only drives the pages. A site that will not sign in inside a window run by a script is
//     said to be so, and left out; the window is not disguised.
//   - Each page is covered before a frame of it is taken (clip-pacing.mjs: one coverPage with
//     every selector and rectangle, then a personal startCapture): what shows an API key is
//     blurred by name (BASE_BLUR: the new key wherever it is shown, and the keys list's masked
//     hints where they are written in code or start as a key does, sk-…ab12), a fixed box where
//     a site gives no handle, and no frame reaches the disk until the
//     page has said its cover held while it was drawn. The frames wait in a temporary folder
//     of the recorder's own (keys-frames-<pid>-…, and keys-ocr-<pid>-… while they are read back)
//     that is deleted at the end, on a throw too, and on a stop: Ctrl+C, Ctrl+Break, the console
//     window closed or SIGTERM. A hard kill runs nothing, so each run's start deletes the folders
//     a killed one left, unopened, saying only how many. A recording whose check() fails is not
//     encoded.
//   - By default the recorder walks each provider's steps itself (OpenRouter's required
//     Expiration and Credit limit included) and asks the owner only for what it cannot do or
//     find. With --by-hand it records while the owner makes the key, each press of theirs a
//     moment of the clip, and keeps and deletes as it always does.
//   - Its questions are printed whole, each saying whether it needs a hand in the window or
//     only Enter, and its answers may come through a pipe: the controller can run it while the
//     owner only signs in. Each step and outcome is said as it happens.
//   - The clip and its poster are then read back, every frame, by OCR. An API key's start (sk-,
//     rc_live_, coa_, AIza, AQ.) with four more of its characters, or with a mask after it as a
//     list's hint is written (sk-…ab12, coa_••••ab12); a key's body with no start beside it (20 or
//     more of its characters, letters and digits turning as a random key's do); or a word of the
//     owner's own
//     (.recordings/forbid.txt, one a line, optional, never printed), anywhere in them, and
//     nothing is kept. Since the owner's ruling of 2026-11-27 ("tôi chỉ cần che api key thôi
//     được rồi - các providers đều vậy": only the API key needs hiding, on every provider), an
//     email, a name or a date on screen is no reason to drop a clip. What it read is never
//     printed: only the provider, the frame's time and the kind of match.
//   - The key the run makes is named ephapse-guide, with no date, so none shows on screen (the
//     owner, 2026-11-27), and deleted once its provider is recorded, where the site lets it;
//     else the run says which to delete by hand. One already on the list, from an earlier run,
//     is not made a second time: that provider is left out until the owner deletes it. Its value
//     is never read: no clipboard, no text of the key's field, and the page's own Copy writes
//     nothing to the clipboard (NO_CLIPBOARD). On CoArena, a POST to its
//     /limits/requests (a request for higher limits) is stopped in every tab of the window while
//     it is recorded. A request a service worker makes passes a route unseen, so CoArena's
//     window blocks service workers; every other provider's has them, as an ordinary page does
//     (each provider gets a window of its own).
//
// Out: public/onboarding/keys/<id>.mp4 and .jpg, written only once a clip has passed every
// check (a clip that fails leaves the last good one in place), and public/onboarding/keys/
// clips.json ({ id, recordedAt, seconds, width, height }). The date is there and in the
// MP4's own metadata, never on screen.
/* global window, document, MutationObserver */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CAPTURE_ARGS, CAPTURE_SCALE, coverPage, startCapture, writeConcat, posterFrom, pacedSegments, encodePaced, findFfmpeg, ffmpegCan, mp4Facts } from './clip-pacing.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
export const OUT = path.join(root, 'public', 'onboarding', 'keys');
export const PROFILE = path.join(root, '.recordings', 'chrome-profile');
export const FORBID = path.join(root, '.recordings', 'forbid.txt');
// The window (CSS pixels, 16:10) and the box a clip shows of it, as the step clips have them.
// The window is what fits a 1280×800 screen at 200 % with Chrome's own bars above it
// (measured 2026-11-26 on the owner's machine: 1280×720 did not fit), so every part of the
// page can be reached by hand; the clip is the box at 2×, 1472×920.
export const SIZE = { width: 1024, height: 640 };
export const BOX = { width: 736, height: 460 };
// The fixed waits (ms), as a real site needs them. `settle`: after a page has loaded, for what
// its scripts draw; `absent`: between the two looks that find a key's name gone; `afterClick`: after
// a press on the way to the list, or a delete; `idle`: the longest the list's requests are waited
// for; `refusal`: how long a page has to say it refuses keys. Each may be given shorter, by name,
// for a page that answers at once (the tests' fixture).
export const TIMING = Object.freeze({ settle: 1200, absent: 2000, afterClick: 1500, idle: 15000, refusal: 6000 });

// ── what is blurred ──────────────────────────────────────────────────
//
// What shows an API key, and nothing else (the owner, 2026-11-27: "tôi chỉ cần che api key thôi
// được rồi - các providers đều vậy", only the API key, on every provider): the new key wherever
// it is shown, and the keys list's masked hints (sk-or-v1-abc…123). The owner's email, name and
// picture, the account menu, menus, a key's name and every control of the create form stay
// sharp. A page names no key as one, so a key is found by how it is shown: in a read-only box,
// in a box, tip or label that starts as a key does, in code or a code font, or in an element
// named for one. What this misses, the OCR check after it catches, and the clip is not kept.
export const KEY_TEXT = ['sk-', 'rc_live_', 'coa_', 'AIza', 'AQ.'];
// What a keys list writes for the rest of a key it hides: sk-…ab12, coa_••••ab12, sk-****ab12.
// After a key's start, it is a key's hint, to the marker and to the OCR alike.
export const MASK = '…•*.·';
// An element named for a key, but not a whole section that holds the controls too.
const LEAF = ':not(:has(button, a, input, select, textarea, [role=button]))';
// What a person presses or fills is never blurred by a rule for how a key is shown, whatever its
// class or font: CoArena's blue "Copy" and "Copy for your agent" are named for the key and were
// blurred beside it (the owner's live clip, 2026-11-27), so a viewer could not see what to press.
// The key's own box is the one exception, at the top of the list.
const CONTROL = 'button, a, [role=button], [role=link], [role=tab], [role=menuitem], [role=option], [role=checkbox], [role=switch], [role=combobox], select, input, textarea, label';
const notControl = `:not(${CONTROL})`;
// A key the marker could not blur whole is left sharp on purpose, so the OCR reads it and the clip
// is not kept: no rule blurs it, a code font's included. Half a key blurred would hide what the
// OCR looks for. The mark is named for the run (data-clip-sharp-<random>), so a page's own
// attribute cannot take a key out of the blur.
const SHARP = `data-clip-sharp-${crypto.randomBytes(6).toString('hex')}`;
const LEFT_SHARP = `:not([${SHARP}])`;
export const BASE_BLUR = [
  // The new key, in the box that shows it.
  'input[readonly]', 'textarea[readonly]',
  ...KEY_TEXT.map((start) => `input[value^="${start}"]`),
  // Code and a code font, as a key and a list's masked hint are written.
  ...['code', 'pre', 'samp', '[class*="mono" i]', '[style*="monospace" i]'].map((how) => `${how}${notControl}`),
  // Named for what it holds.
  ...['api-key', 'apikey', 'api_key', 'secret'].map((word) => `[class*="${word}" i]${notControl}${LEAF}`),
  // A key's start in a tip or a label of its own.
  ...KEY_TEXT.flatMap((start) => [`[title^="${start}"]${notControl}`, `[aria-label^="${start}"]${notControl}`]),
  // A key shown where none of the above can know it, marked by what it holds (markKeys). A
  // control whose own words are the key is the key, and blurred as one.
  '[data-clip-key]',
].map((rule) => `${rule}${LEFT_SHARP}`);

// A key shown where no selector can know it: a plain <div> with no class and no code font, a text
// box a script fills (the owner's OrcaRouter run, 2026-11-27: the new key sharp on screen). It is
// marked by what it holds, in the page: any element whose text starts as a key does (KEY_TEXT,
// then a key's character or a mask: sk-…ab12 too), with every piece of the key after it, and any
// text box whose current value does, gets data-clip-key, which BASE_BLUR names, so the cover blurs
// it and check() holds it to that as it does any named element. A key split over elements
// (<span>sk-or-v1-</span><span>…</span>) is blurred whole or not at all: from its start, each next
// piece is marked, through inline elements, until a space, a control, a picture or a break, a cell
// or a block's edge (unless the next block's text touches it on the line), or a piece with words
// in it. Where it stops but what comes next could be the rest of the key (its text starts with a
// key's characters, and it touches the key on the line, or the key so far ends on a dash or an
// underscore, or is only its start), the start is never marked alone: that next piece is marked
// whole, or, where it cannot be (a control in it, a passage), the key is left sharp. A piece no
// element of its own holds (a bare text node beside the start) takes the smallest short element
// without a control that holds the whole key, a label with it; where there is none, the key is
// left sharp (its mark of the run, MARKS.sharp), so the OCR reads it and the clip is not kept.
// Run before the page's own scripts, on every change to the document (its observer's callback
// runs before the next paint), on every animation frame (a value a
// person types makes no change to the document; the frame's callbacks run before it paints), and
// as a script sets a box's value: the value setter of every input and textarea is wrapped, pinned
// before the page's own scripts as NO_CLIPBOARD is, so the mark lands in the same task (a value
// set in a later animation-frame or resize-observer callback would paint once unmarked). The
// mark is a presence and no more: nothing of the text is kept, shown, sent or handed to the
// recorder, and nothing leaves the page.
export const markKeys = ({ starts, mask = '', controls = '', sharp = 'data-clip-sharp' }) => {
  const w = /** @type {any} */ (window);
  if (Object.getOwnPropertyDescriptor(w, '__clipKeyMarks')) return;
  Object.defineProperty(w, '__clipKeyMarks', { value: true });
  const quote = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const masked = mask.replace(/[\]\\^-]/g, '\\$&');
  const key = new RegExp(`^\\s*(?:${starts.map(quote).join('|')})[A-Za-z0-9_${masked}-]`);
  // A key's start with nothing after it in its own element (<span>rc_live_</span>…): a start all
  // the same, its rest in the elements after it.
  const startOnly = new RegExp(`^\\s*(?:${starts.map(quote).join('|')})\\s*$`);
  // Whether the key so far could not end where it is: on a dash or an underscore, or with nothing
  // but its start (a key's body is neither).
  const unfinished = (text) => /[-_]$/.test(text) || startOnly.test(text);
  const mark = (el) => {
    if (!el || el.hasAttribute('data-clip-key')) return;
    // At once into the blur: a filter a page eases in would show the key while it eased.
    el.style.setProperty('transition', 'none', 'important');
    el.setAttribute('data-clip-key', '');
  };
  const own = (el) => {
    let text = '';
    for (const node of el.childNodes) if (node.nodeType === 3) text += node.data;
    return text;
  };
  // Where a key cannot run on: a cell, a row, a block, a break. React writes no space between
  // cells, so a row whose first cell is a hint read as one word with the key's name and the date
  // beside it, and was blurred whole (the review of round 4): each of these counts as a space.
  const BLOCKS = 'td, th, tr, li, p, div, dt, dd, h1, h2, h3, h4, h5, h6, table, thead, tbody, tfoot, ul, ol, dl, section, article, header, footer, nav, aside, main, form, fieldset, blockquote, figure, figcaption, [role=cell], [role=gridcell], [role=row], [role=columnheader], [role=rowheader], [role=listitem]';
  const block = (el) => el.matches(BLOCKS);
  // An element's whole text, a space at each block or break inside it, or null past 200
  // characters: a key's place is short, a passage is not.
  const short = (el) => {
    let text = '';
    const walker = document.createTreeWalker(el, 5);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === 1) {
        if (block(node) || node.localName === 'br') text += ' ';
        continue;
      }
      text += node.data;
      if (text.length > 200) return null;
    }
    return text;
  };
  const holds = (el) => !!controls && (el.matches(controls) || !!el.querySelector(controls));
  // What ends a key where it stands, as a space does: a picture, a break, a box, a control.
  const STOPS = 'br, hr, img, svg, picture, video, canvas, iframe, input, select, textarea';
  const ends = (el) => el.matches(STOPS) || (!!controls && el.matches(controls));
  // A key's characters, from the start of a text: what a key, or a list's mask of it, is made of.
  const run = new RegExp(`^[A-Za-z0-9_${masked}-]+`);
  const keyRun = (text) => {
    const found = run.exec(text)?.[0] || '';
    // A full stop, or a few, after a key is the sentence's: no key piece is dots alone.
    return /^\.+$/.test(found) ? '' : found;
  };
  const texts = (el) => {
    const out = [];
    const walker = document.createTreeWalker(el, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.data) out.push(node);
    return out;
  };
  // Whether the key an element's text starts with ends inside it: at a character no key has, a
  // block, a break or a control, or past any key's length.
  const endsIn = (el) => {
    let started = false;
    let count = 0;
    const walker = document.createTreeWalker(el, 5);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === 1) {
        if (started && (block(node) || ends(node))) return true;
        continue;
      }
      let text = node.data;
      if (!started) {
        text = text.replace(/^\s+/, '');
        if (!text) continue;
        started = true;
      }
      if (keyRun(text).length !== text.length) return true;
      count += text.length;
      if (count > 400) return true;
    }
    return false;
  };
  // Whether two texts touch on the line, the end of one and the start of the next, as drawn: a key
  // split over two blocks is one word only so. Null when either is not drawn.
  const drawn = (node, at) => {
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    const box = range.getBoundingClientRect();
    return box.width || box.height ? box : null;
  };
  const touch = (a, b) => {
    const end = a && a.data.length && drawn(a, a.data.length - 1);
    const begin = b && b.data.length && drawn(b, Math.max(0, b.data.search(/\S/)));
    if (!end || !begin) return null;
    return Math.abs(end.top - begin.top) < Math.max(end.height, begin.height) / 2 && Math.abs(begin.left - end.right) <= 1.5;
  };
  // The first characters of an element's text, a space at each block inside it.
  const head = (el) => {
    let text = '';
    const walker = document.createTreeWalker(el, 5);
    for (let node = walker.nextNode(); node && text.length < 64; node = walker.nextNode()) {
      if (node.nodeType === 1) {
        if (block(node) || node.localName === 'br') text += ' ';
      } else text += node.data;
    }
    return text;
  };
  // What comes after a node, past spaces between: the next sibling with something drawn in it.
  const following = (node) => {
    for (let next = node?.nextSibling; next; next = next.nextSibling) {
      if (next.nodeType === 3 ? next.data.trim() : next.nodeType === 1 && (head(next).trim() || next.localName === 'br')) return next.localName === 'br' ? following(next) : next;
    }
    return null;
  };
  // The rest of a key after the element its start is in: each next piece, out through inline
  // parents. `marks`: the elements that hold a piece of it each; `loose`: the pieces no element of
  // their own holds (a bare text node beside the start); `soFar`: the key's characters found;
  // `last`: its last text; `next`: where the walk stopped, if something is drawn there, to be
  // weighed (settle); `level`: the element whose children it was walking then.
  const onward = (from) => {
    const marks = [];
    const loose = [];
    let soFar = texts(from).map((t) => t.data).join('').trim();
    let last = texts(from).at(-1);
    let at = from;
    const done = (next = null) => ({ marks, loose, soFar, last, next, level: at.parentElement });
    for (let up = 0; at && up < 4; up += 1) {
      for (let node = at.nextSibling; node; node = node.nextSibling) {
        if (node.nodeType === 3) {
          if (!node.data) continue;
          // A space: what follows it is weighed.
          if (/^\s/.test(node.data)) return done(node.data.trim() ? node : following(node));
          const piece = keyRun(node.data);
          if (!piece) return done();
          loose.push(node);
          soFar += piece;
          if (piece.length < node.data.length) return done();
          last = node;
          continue;
        }
        if (node.nodeType !== 1) continue;
        if (node.localName === 'br') return done(following(node));
        const text = ends(node) ? null : short(node);
        if (text === '') continue;
        const piece = text === null ? '' : keyRun(text);
        // A control, a picture or a box; a passage; a space or a character no key has; another cell
        // or block, unless its text touches the key's on the line; a control inside it; words in
        // it: the walk stops, and what it stopped at is weighed.
        if (!piece || (block(node) && touch(last, texts(node)[0]) !== true) || holds(node) || /\s/.test(text.trim())) return done(node);
        marks.push(node);
        soFar += piece;
        if (piece.length < text.length) return done();
        last = texts(node).at(-1) || last;
      }
      const parent = at.parentElement;
      if (!parent || parent === document.body || block(parent) || ends(parent)) return done(parent && parent !== document.body ? following(parent) : null);
      at = parent;
    }
    return done();
  };
  // The key left sharp whole: its start and the elements around it out to `upto`, every piece of
  // it found, and everything inside them, with no mark (a mark of an earlier pass included) and no
  // rule's blur, so the OCR reads every character of it. One piece left blurred (a <code> of it)
  // would break the run of characters the OCR needs after the key's start.
  const sharpen = (from, upto, pieces = []) => {
    const all = [...pieces];
    for (let at = from; at && at !== upto && at !== document.body; at = at.parentElement) all.push(at);
    for (const piece of [from, ...pieces]) all.push(...piece.querySelectorAll('*'));
    for (const el of all) {
      el.removeAttribute('data-clip-key');
      el.setAttribute(sharp, '');
    }
  };
  // A key blurred after all (its page changed): no piece of it left sharp from an earlier pass.
  const unsharpen = (from, pieces) => {
    for (const piece of [from, ...pieces]) for (const el of [piece, ...piece.querySelectorAll(`[${sharp}]`)]) el.removeAttribute(sharp);
    for (let at = from.parentElement; at?.hasAttribute(sharp); at = at.parentElement) at.removeAttribute(sharp);
  };
  // A key's start, and so its whole key: marked with every piece of it; where a piece of it is a
  // bare text node, the smallest short element without a control that holds it all is marked; where
  // there is none, the start and the elements around it out to that piece are left sharp, so the
  // OCR reads the key whole. Never half a key blurred: its start hidden would hide what the OCR
  // looks for, and a sharp rest would pass both checks.
  const settle = (from) => {
    const walk = endsIn(from) ? null : onward(from);
    const marks = walk?.marks || [];
    const loose = walk?.loose || [];
    // Where the walk stopped, what comes next may be the rest of the key: its text starts with a
    // key's characters, and it touches the key on the line, or the key so far could not end there.
    // Then it is the key's too, marked whole, or, where it cannot be, the key is left sharp: never
    // its start marked alone.
    const next = walk?.next;
    if (next) {
      const words = next.nodeType === 3 ? next.data.trimStart() : head(next);
      if (keyRun(words) && (unfinished(walk.soFar) || touch(walk.last, next.nodeType === 3 ? next : texts(next)[0]) === true)) {
        if (next.nodeType === 3) loose.push(next);
        else if (!ends(next) && !holds(next) && short(next) !== null) marks.push(next);
        else return sharpen(from, walk.level, [...marks, next]);
      }
    }
    if (loose.length) {
      const around = loose.at(-1).parentElement;
      const fits = around && around !== document.body && around !== document.documentElement && around.contains(from) && short(around) !== null && !holds(around);
      if (!fits) return sharpen(from, around, marks);
      marks.push(around);
    }
    // Only a key's start, with nothing that could be its rest: nothing to hide.
    if (walk && !marks.length && startOnly.test(walk.soFar)) return;
    unsharpen(from, marks);
    mark(from);
    for (const el of marks) mark(el);
  };
  // Every key's start found, settled again at a change near it: the rest of a key may come after
  // its start, and a piece of it bare. Near is inside the block around it and that block's parent,
  // where its rest would be found (a row and its table, a box and what holds it), so a busy page
  // elsewhere (a clock, a toast) does not weigh every key again, nor force a layout for each.
  const area = (from) => {
    let at = from.parentElement;
    while (at && at !== document.body && !block(at)) at = at.parentElement;
    return at && at !== document.body && at.parentElement ? at.parentElement : document.body;
  };
  const begun = new Set();
  const begin = (el) => {
    begun.add(el);
    settle(el);
  };
  const look = (el) => {
    if (!(el instanceof w.Element)) return;
    if (key.test(own(el)) || startOnly.test(own(el))) begin(el);
    // A key split from its very start (<span>rc_live_</span><span>…</span>): the element whose text,
    // a space at each block, starts as a key does, begun where its first text is.
    for (let at = el, up = 0; at && up < 4 && at !== document.body && at !== document.documentElement; at = at.parentElement, up += 1) {
      const text = short(at);
      if (text === null) return;
      if (!key.test(text)) continue;
      const first = texts(at)[0]?.parentElement;
      if (first && !begun.has(first)) begin(first);
      return;
    }
  };
  const sweep = (root) => {
    if (root.nodeType === 3) return look(root.parentElement);
    if (root.nodeType !== 1 && root.nodeType !== 9) return;
    if (root.nodeType === 1) look(root);
    const walker = document.createTreeWalker(root, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) look(node.parentElement);
  };
  const boxes = () => {
    for (const box of document.querySelectorAll('input, textarea')) if (!box.hasAttribute('data-clip-key') && key.test(box.value || '')) mark(box);
  };
  const start = () => {
    sweep(document);
    boxes();
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'characterData') look(record.target.parentElement);
        else if (record.type === 'childList') for (const node of record.addedNodes) sweep(node);
      }
      for (const from of begun) {
        if (!from.isConnected) begun.delete(from);
        else {
          const near = area(from);
          if (records.some((record) => near.contains(record.target))) settle(from);
        }
      }
      boxes();
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['value'] });
    const each = () => {
      boxes();
      w.requestAnimationFrame(each);
    };
    w.requestAnimationFrame(each);
  };
  // A value set by script, marked as it is set. A page's own wrapper of it (React's) calls
  // through this one, which it finds on the prototype.
  for (const kind of [w.HTMLInputElement, w.HTMLTextAreaElement]) {
    const real = kind && Object.getOwnPropertyDescriptor(kind.prototype, 'value');
    if (!real?.set || !real.configurable) continue;
    Object.defineProperty(kind.prototype, 'value', {
      configurable: false,
      enumerable: real.enumerable,
      get() {
        return real.get.call(this);
      },
      set(value) {
        real.set.call(this, value);
        if (!this.hasAttribute('data-clip-key') && key.test(real.get.call(this) || '')) mark(this);
      },
    });
  }
  if (document.documentElement) start();
  else {
    new MutationObserver((_, watch) => {
      if (!document.documentElement) return;
      watch.disconnect();
      start();
    }).observe(document, { childList: true });
  }
};
// What the marker is handed, in the recorder's window and in the tests alike.
export const MARKS = Object.freeze({ starts: KEY_TEXT, mask: MASK, controls: CONTROL, sharp: SHARP });

// ── finding what to press ────────────────────────────────────────────
//
// Each step names what it presses by its role and its words, in English and in Vietnamese
// (Google's and OrcaRouter's pages follow the account's language). A step goes on by itself
// only when exactly one thing on screen matches; otherwise, or when nothing does, the owner is
// asked to do it in the window, and the recording carries on with them.
// A create control's words wherever they sit in a short name: "+ New key", "Create API key", an
// icon's own name before them ("plus New key"), a shortcut after ("New key N"). A sentence that
// only mentions them ("Learn how to create a new key…") is longer than any button's name.
const CREATE_KEY = /^(?=.{0,32}$)(?:.*[^\p{L}])?(create|new|add|generate)( a)?( new)?( (api|secret))? key(?!\p{L})|^(?=.{0,32}$)(?:.*[^\p{L}])?tạo (khóa|khoá|key)(?!\p{L})/iu;
const CONFIRM = /^\s*(create|generate|save|tạo|lưu)( (api |secret )?key| khóa| khoá)?\s*$/i;
const COPY = /^\s*(copy|sao chép)( (api |secret )?key| khóa| khoá| to clipboard)?\s*$/i;
const NAME = /name|tên|label|nhãn/i;
const KEYS = /^\s*(keys|khóa|khoá)\s*$/i;
const API_KEYS = /^\s*(api keys?|khóa api|khoá api)\s*$/i;
const ACCEPT = /^\s*(i )?(accept|agree)\b|^\s*(đồng ý|chấp nhận)/i;
// OpenRouter's create form (the owner's screenshot, 2026-11-27): "Name *", "Expiration *", "Key
// limit", "Credit limit *", "Reset". The labels as a person reads them, a "*" or not.
const EXPIRATION = /^\s*(expiration|expires|expiry|hết hạn|thời hạn)\s*\*?\s*$/i;
const CREDIT_LIMIT = /^\s*(credit limit|spending limit|giới hạn tín dụng|hạn mức)\s*\*?\s*$/i;
const NO_EXPIRY = /no expiration|never|không (bao giờ )?hết hạn/i;
const DELETE = /^\s*(delete|remove|revoke|xóa|xoá|thu hồi)\b/i;
const MORE = /more|actions|options|menu|⋯|…|\.\.\.|thêm|tùy chọn|tuỳ chọn/i;
const YES = /^\s*(delete|remove|revoke|confirm|yes|xóa|xoá|thu hồi|xác nhận|đồng ý)\b/i;
const role = (kind) => (name) => (scope) => scope.getByRole(kind, name ? { name } : {});
const button = role('button');
const link = role('link');
const tab = role('tab');
// A control a person presses: a button, or a link drawn as one.
const control = (name) => (scope) => scope.getByRole('button', { name }).or(scope.getByRole('link', { name }));
const textbox = role('textbox');
const dialogs = (page) => page.locator('dialog[open], [role=dialog], [role=alertdialog]').filter({ visible: true }).last();
const inDialog = (find) => (page) => find(dialogs(page));
const ROWS = 'tr, [role=row], li, [role=listitem]';
// A form's control, found by its visible label: tied to it (for, aria-labelledby), named by it,
// or written just before it with no tie at all.
const labelled = (label) => [
  inDialog((scope) => scope.getByLabel(label)),
  inDialog((scope) => scope.getByRole('combobox', { name: label })),
  inDialog((scope) => scope.getByRole('spinbutton', { name: label })),
  inDialog((scope) => scope.getByText(label).locator('xpath=following::*[self::select or self::input or self::textarea or self::button or @role="combobox"][1]')),
];

// CoArena's POST /api/v1/limits/requests asks it for higher limits (the plan, Task 2b): stopped
// before it leaves, from any tab of the window (guardContext). Nothing else is touched.
export function stopLimitRequests(say) {
  return async (route) => {
    if (route.request().method() === 'POST') {
      say('  CoArena: a request for higher limits was stopped before it left this window.');
      return route.abort('blockedbyclient');
    }
    return route.fallback();
  };
}

// The five, each with its keys page (as provider-facts.js and the guide's GUIDES name them), how
// to tell it is signed in, what more to blur, and the steps. The steps follow the guide's own
// words (onb.keys.step.*) and the providers' docs; the buttons' words and the pages' markup
// are unconfirmed until the owner's run, which is why a step not found is asked of the owner.
export const keySteps = ({ before = [], options = null } = {}) => [
  ...before,
  { do: 'press', name: 'Create key', find: [control(CREATE_KEY)], opens: 'dialog' },
  // Typed only into a box that says it is for the name, by its label, placeholder or own name:
  // "the one box of whatever dialog opened" could be a confirmation, or a search.
  { do: 'type', name: "the key's name", find: [inDialog(textbox(NAME)), inDialog((scope) => scope.getByPlaceholder(NAME)), inDialog((scope) => scope.locator(':is(input:not([type]), input[type="text" i], textarea):is([name*="name" i], [id*="name" i])'))] },
  ...(options ? [options] : []),
  { do: 'press', name: 'Create', find: [inDialog(button(CONFIRM))], creates: true, opens: button(COPY) },
  { do: 'press', name: 'Copy', find: [inDialog(button(COPY)), button(COPY)], poster: true, after: 1400 },
];
export const PROVIDERS = {
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    keysPage: 'https://openrouter.ai/settings/keys',
    // Where that takes a signed-in owner (their screenshot, 2026-11-27: "Keys | Settings |
    // OpenRouter", a "+ New key" button and a left menu with "Keys"). The guide's form is kept:
    // it finds the workspace, whatever its name.
    alsoAt: ['https://openrouter.ai/workspaces/default/keys'],
    ready: [control(CREATE_KEY)],
    readyName: 'New key',
    blur: BASE_BLUR,
    rects: [],
    steps: keySteps({
      // Required (onb.keys.step.create.openrouter), and set by the recorder: no expiration, or the
      // longest; the least credit limit the form takes; Reset as it is. The key is deleted at the
      // end of the run anyway. A field it cannot find is asked of the owner.
      options: {
        do: 'set',
        name: 'Expiration and Credit limit',
        fields: [
          { label: EXPIRATION, choose: NO_EXPIRY },
          { label: CREDIT_LIMIT, fill: 'least' },
        ],
        fallback: { do: 'hand', say: () => 'In the window, set Expiration to "No expiration" and Credit limit to a limit (or "No limit"), then come back here and press Enter' },
      },
    }),
  },
  orcarouter: {
    id: 'orcarouter',
    label: 'OrcaRouter',
    keysPage: 'https://www.orcarouter.ai/console',
    ready: [link(API_KEYS), tab(API_KEYS), button(API_KEYS)],
    readyName: 'API Keys',
    blur: BASE_BLUR,
    rects: [],
    list: [[link(API_KEYS), tab(API_KEYS), button(API_KEYS)]],
    steps: keySteps({ before: [{ do: 'press', name: 'API Keys', find: [link(API_KEYS), tab(API_KEYS), button(API_KEYS)] }] }),
    hint: 'If OrcaRouter opened an upgrade window instead of a new key, its free plan is at its key limit: delete a key you no longer use there, then run this again for OrcaRouter alone.',
  },
  google: {
    id: 'google',
    label: 'Google AI Studio',
    keysPage: 'https://aistudio.google.com/apikey',
    // What its page said in the recorder's window, signed in (the owner's screenshot,
    // 2026-11-27): a toast "Failed to list API keys: permission denied. Please try again.", a
    // spinner for the list, the create button still there. The Vietnamese forms are unconfirmed.
    refusal: /failed to list api keys|permission denied|không thể (liệt kê|tải) (các )?khóa api|quyền truy cập bị từ chối|bị từ chối quyền/i,
    ready: [control(CREATE_KEY)],
    readyName: 'Create API key',
    blur: BASE_BLUR,
    rects: [],
    steps: keySteps(),
  },
  runcrate: {
    id: 'runcrate',
    label: 'Runcrate',
    keysPage: 'https://runcrate.ai/dashboard',
    ready: [link(KEYS), button(KEYS)],
    readyName: 'Keys',
    blur: BASE_BLUR,
    rects: [],
    list: [[link(KEYS), button(KEYS)], [tab(API_KEYS), link(API_KEYS), button(API_KEYS)]],
    // Dashboard → Keys → API Keys → Create API Key (onb.keys.step.create.runcrate).
    steps: keySteps({
      before: [
        { do: 'press', name: 'Keys', find: [link(KEYS), button(KEYS)] },
        { do: 'press', name: 'API Keys', find: [tab(API_KEYS), link(API_KEYS), button(API_KEYS)], optional: true },
      ],
    }),
  },
  coarena: {
    id: 'coarena',
    label: 'CoArena',
    keysPage: 'https://coarena.ai/account/api',
    // Its create button only: an "Accept" could be a cookie banner's, on a page signed out.
    ready: [control(CREATE_KEY)],
    readyName: 'Create key',
    blur: BASE_BLUR,
    rects: [],
    // Nothing that asks for more is pressed by the recorder, and the request is stopped (above).
    never: /limit|hạn mức|upgrade|nâng cấp/i,
    guard: { url: /\/limits\/requests(?:[/?#]|$)/, handler: stopLimitRequests },
    steps: keySteps({
      // Terms are the owner's to accept, never the recorder's (onb.keys.step.create.coarena).
      before: [{ do: 'hand', when: [button(ACCEPT)], say: () => 'CoArena asks to accept its API terms. Read them in the window and, if you agree, accept them yourself; then come back here and press Enter' }],
    }),
  },
};
export const PROVIDER_IDS = Object.keys(PROVIDERS);

// Service workers, blocked where a guard needs it (a request a service worker makes passes a
// route unseen) and nowhere else: Google AI Studio, in a window that blocked them, said "Failed to
// list API keys: permission denied" (2026-11-27), and an ordinary page has them.
export const serviceWorkersFor = (provider) => (provider.guard ? 'block' : 'allow');

// A provider's guard on every tab of the context, not only the one recording, for as long as
// it is recorded; resolves to what takes it off again.
export async function guardContext(context, provider, say) {
  if (!provider.guard) return async () => {};
  const handler = provider.guard.handler(say);
  await context.route(provider.guard.url, handler);
  return () => context.unroute(provider.guard.url, handler).catch(() => {});
}

// Which providers to record, from the command line: all five, or `--provider=<id>`. Anything
// else is refused plainly, before anything opens. `npm run keys:record --provider=google`,
// without npm's --, hands the script nothing and sets npm_config_provider instead: taken as
// meant, unless the line says otherwise.
export function providersFrom(argv, env = process.env) {
  const named = [];
  for (const arg of argv) {
    if (arg === '--by-hand') continue;
    if (arg.startsWith('--provider=')) named.push(arg.slice('--provider='.length).trim().toLowerCase());
    else if (arg.startsWith('-')) throw new Error(`Unknown option ${arg}. Use --provider=<id>, one of: ${PROVIDER_IDS.join(', ')}.`);
    else throw new Error(`Unknown argument ${arg}. To record one provider: npm run keys:record -- --provider=${arg.toLowerCase()} (npm needs the -- before it). The providers are: ${PROVIDER_IDS.join(', ')}.`);
  }
  const viaNpm = env?.npm_config_provider;
  if (viaNpm != null && viaNpm !== '') {
    // A flag with no value reaches npm as "true".
    const id = viaNpm === 'true' ? '' : String(viaNpm).trim().toLowerCase();
    if (named.length && !named.includes(id)) throw new Error(`Two providers asked for: --provider=${named[0]} and --provider=${id || '(nothing)'} (the second before npm's --, so npm kept it as npm_config_provider). Ask for one: npm run keys:record -- --provider=<id>.`);
    if (!named.length) named.push(id);
  }
  for (const id of named) {
    if (!Object.hasOwn(PROVIDERS, id)) throw new Error(`No provider called ${id || '(nothing)'}. The providers are: ${PROVIDER_IDS.join(', ')}.`);
  }
  return named.length ? [...new Set(named)] : PROVIDER_IDS;
}

// The run's options: which providers, and whether by hand. `--by-hand` (the owner, 2026-11-27:
// "why not record while I do it?"): the owner makes each key in the window while it records,
// and the recorder covers, records, checks, keeps and deletes as it always does. npm keeps the
// flag, when it comes before its --, as npm_config_by_hand. The automatic run is the default.
export function runOptions(argv, env = process.env) {
  return { ids: providersFrom(argv, env), byHand: argv.includes('--by-hand') || env?.npm_config_by_hand === 'true' };
}

// The day, on this machine's clock: in clips.json and in the MP4's metadata, never on screen.
export const today = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
// The key the run makes: no date in its name, so the name box and the list show none (the
// owner, 2026-11-27).
export const KEY_NAME = 'ephapse-guide';
export const keyName = () => KEY_NAME;

// ── what may not be read in a kept frame ─────────────────────────────
//
// Matched against what OCR read, which mistakes a few characters (measured 2026-11-26 with
// Windows OCR on Chrome's text at the clips' sizes: `_` read as a space, `v1` as `vl`, `AIza`
// as `Alza`, a capital `Sk-` at the start of a line). The key starts are the plan's: sk- (and
// so sk-or-, sk-orca-, sk-ant-), rc_live_, coa_, AIza; and AQ., Google's newer keys
// (onb.keys.step.copy.google). Each with four or more of a key's characters after it, or with a
// mask, as a keys list writes the rest of a key it hides (MASK: sk-…ab12, coa_••••ab12), which
// the owner's ruling hides as the key is hidden.
const DASH = '\\s?[-\u2010-\u2015\u2212]\\s?';
const HIDDEN = `\\s?[${MASK}]`;
const KEY_STARTS = [
  new RegExp(`(?<![A-Za-z0-9])sk${DASH}(?:[A-Za-z0-9_-]{4,}|${HIDDEN})`, 'i'),
  new RegExp(`(?<![A-Za-z0-9])rc[\\s_]?live[\\s_]?(?:[A-Za-z0-9]{4,}|${HIDDEN})`, 'i'),
  new RegExp(`(?<![A-Za-z0-9])coa(?:_|\\s)(?:[A-Za-z0-9]{4,}|${HIDDEN})`),
  new RegExp(`(?<![A-Za-z0-9])A[Il1|]za(?:[A-Za-z0-9_-]{4,}|${HIDDEN})`),
  new RegExp(`(?<![A-Za-z0-9])AQ\\s?[.,]\\s?(?:[A-Za-z0-9_-]{4,}|${HIDDEN})`),
];
// A key's body shown sharp with no start beside it: its start blurred, or set apart by a layout the
// marker did not read as one key. A second backstop that does not depend on the page's layout (the
// review of round 5): 20 or more of a key's characters on a line, that turn between a letter and a
// digit four times or more inside their pieces, as a random key does. Windows OCR reads such a body
// in pieces (measured 2026-11-29 on Chrome's Arial at the clips' scale: 64 hex characters came back
// as three words, an underscore as a space, a 13 px body as 17 characters), so the words of a line
// that each look like a piece of one (a key's characters only, two such turns or more, or a dash
// alone) are read together, and a single dash or underscore with spaces either side is a key's.
// Not a UUID (a request's, a workspace's: 8-4-4-4-12, its dashes read or not). Measured on the step
// clips' 2948 frames and posters: none matched; nor did model ids (claude-3-5-sonnet-20241022,
// deepseek-r1-distill-llama-70b), Google's project ids (gen-lang-client-0465123456), a key's name
// with a date, a word with a year or dates. What OCR does not read, it cannot catch: a body in a
// proportional font drawn right against a blurred start came back unread.
const PIECE = /^[A-Za-z0-9_-]+$/;
const turns = (run) => run.split(/[-_]/).reduce((n, piece) => n + (piece.match(/[A-Za-z](?=\d)|\d(?=[A-Za-z])/g) || []).length, 0);
export function keyBody(text) {
  for (const line of String(text).split(/\r?\n/)) {
    let run = [];
    const found = () => {
      const joined = run.join('');
      const shape = run.flatMap((word) => word.split(/[-_]/)).filter(Boolean).map((piece) => piece.length).join(',');
      run = [];
      return joined.length >= 20 && turns(joined) >= 4 && shape !== '8,4,4,4,12';
    };
    for (const raw of line.replace(/[\u2010-\u2015\u2212]/g, '-').split(/\s+/)) {
      // A word's own punctuation round it is not the key's: "(…)", "…,", "….".
      const word = raw.replace(/^[(["'«]+|[)\]"'».,;:!?]+$/g, '');
      if (word && PIECE.test(word) && (/^[-_]+$/.test(word) || turns(word) >= 2)) run.push(word);
      else if (run.length && found()) return true;
    }
    if (run.length && found()) return true;
  }
  return false;
}
// Words compared without accents, case or extra spaces: OCR in English reads "Nguyễn" as "Nguyen".
const plain = (text) => String(text).normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordIn = (phrase) => new RegExp(`(?<![\\p{L}\\p{N}])${plain(phrase).split(' ').map(escape).join('\\s*')}(?![\\p{L}\\p{N}])`, 'u');
// The kinds of thing found in what OCR read, never the words themselves: an API key's start, a
// key's body with no start beside it, and a word of the owner's own. Nothing else fails a clip
// (the owner, 2026-11-27).
export function findPersonal(text, { forbid = [] } = {}) {
  const found = new Set();
  const flat = plain(text);
  if (KEY_STARTS.some((re) => re.test(text))) found.add('a key prefix');
  if (keyBody(text)) found.add('a key body');
  if (forbid.some((word) => wordIn(word).test(flat))) found.add('a forbidden word');
  return [...found];
}

// The owner's own words, one a line (a line starting with # is a note). Read only here, and
// never printed.
export function readForbid(file = FORBID) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && plain(line).length >= 2);
}

// ── OCR, from Windows ────────────────────────────────────────────────
const OCR_SCRIPT = path.join(here, 'ocr-frames.ps1');
const powershell = (args) =>
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', OCR_SCRIPT, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28, timeout: 20 * 60_000 });

// Whether this machine can read a picture's words: Windows, with an OCR language installed.
export function ocrEngine() {
  if (process.platform !== 'win32') return { ok: false, why: 'the OCR check uses the engine Windows has, and this is not Windows' };
  const run = powershell(['-Probe']);
  if (run.status !== 0) return { ok: false, why: String(run.stderr || run.error?.message || `exit ${run.status}`).trim().split(/\r?\n/)[0] };
  return { ok: true, languages: run.stdout.trim().split(/\s+/).filter(Boolean) };
}

// The words in each picture of a folder, by file name: in memory only, never printed.
export function readPictures(folder) {
  const run = powershell(['-Folder', folder]);
  if (run.status !== 0) throw new Error(`The OCR check could not read the frames (Windows OCR: ${String(run.stderr || run.error?.message || `exit ${run.status}`).trim().slice(-300)}).`);
  const words = new Map();
  for (const line of run.stdout.split(/\r?\n/)) {
    const tab = line.indexOf('\t');
    if (tab > 0) words.set(line.slice(0, tab), Buffer.from(line.slice(tab + 1), 'base64').toString('utf8'));
  }
  return words;
}

// Every frame of a clip and its poster, read back. The frames are decoded into a temporary
// folder (deleted at the end, on a throw too) and frames alike to the byte are read once.
// Returns where something was found and of which kind, never what. A picture the OCR gave no
// words for, not even none, was not read: the clip fails rather than pass it as clean. `read`
// is the OCR (readPictures), given for the tests.
export function readBack(mp4, jpg, { ffmpeg, forbid = [], read = readPictures }) {
  const dir = ownFolder('ocr');
  try {
    const decode = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', mp4, '-fps_mode', 'passthrough', path.join(dir, 'f%06d.png')], { encoding: 'utf8' });
    if (decode.status !== 0) throw new Error(`ffmpeg could not decode the clip to read it back: ${String(decode.stderr).slice(-300)}`);
    fs.copyFileSync(jpg, path.join(dir, 'poster.jpg'));
    const facts = mp4Facts(mp4);
    const fps = facts.duration ? facts.frames / facts.duration : 30;
    const names = fs.readdirSync(dir).sort();
    const sameAs = new Map();
    const seen = new Map();
    for (const file of names) {
      const hash = crypto.createHash('sha1').update(fs.readFileSync(path.join(dir, file))).digest('hex');
      if (seen.has(hash)) {
        sameAs.set(file, seen.get(hash));
        fs.rmSync(path.join(dir, file));
      } else seen.set(hash, file);
    }
    const words = read(dir);
    const unread = [...seen.values()].filter((file) => !words.has(file));
    if (unread.length) throw new Error(`The OCR check did not read ${unread.length} of ${seen.size} pictures: the clip is not kept unread.`);
    const findings = [];
    for (const file of names) {
      const kinds = findPersonal(words.get(sameAs.get(file) || file), { forbid });
      const frame = /^f(\d+)\.png$/.exec(file);
      for (const kind of kinds) findings.push({ at: frame ? Number(((Number(frame[1]) - 1) / fps).toFixed(2)) : null, kind });
    }
    return { pictures: names.length, read: seen.size, findings };
  } finally {
    dropFolder(dir);
  }
}

// What the OCR check found, said without what it read: "a key prefix at 2.4 s (and 11 frames
// more) and in the poster".
export function sayFindings(findings) {
  const byKind = new Map();
  for (const f of findings) byKind.set(f.kind, [...(byKind.get(f.kind) || []), f.at]);
  return [...byKind]
    .map(([kind, ats]) => {
      const frames = ats.filter((t) => t != null);
      const where = [frames.length ? `at ${frames[0].toFixed(1)} s${frames.length > 1 ? ` (and ${frames.length - 1} frame${frames.length > 2 ? 's' : ''} more)` : ''}` : '', ats.includes(null) ? 'in the poster' : ''].filter(Boolean).join(' and ');
      return `${kind} ${where}`;
    })
    .join(', ');
}

// Why a clip that the OCR check failed is not kept, said by kind and time. A key read there was
// shown sharp somewhere the blur does not reach, and that is said too: the place needs a selector
// of its own in BASE_BLUR.
export function whyNotKept(findings) {
  const key = findings.some((f) => f.kind === 'a key prefix' || f.kind === 'a key body') ? ' An API key shows sharp there, somewhere the blur does not reach: that place needs a selector of its own.' : '';
  return `the clip is not kept: the check of every frame found ${sayFindings(findings)}.${key}`;
}

// A picture with a made-up key on it, drawn by Chrome as a page draws one: the OCR check must
// find it, or it would pass every clip unread.
export async function ocrWorks(context) {
  const page = await context.newPage();
  const dir = ownFolder('ocr');
  try {
    await page.setContent('<!doctype html><body style="margin:40px;background:#fff;color:#222;font:14px Arial,sans-serif"><p>Key: sk-or-v1-0123abcd4567</p></body>');
    await page.screenshot({ path: path.join(dir, 'probe.png') });
    return findPersonal(readPictures(dir).get('probe.png') || '').includes('a key prefix');
  } finally {
    dropFolder(dir);
    await page.close().catch(() => {});
  }
}

// ── in the page: a pointer, and what the owner presses ───────────────
//
// The screencast draws no pointer of the system's, so the page carries one that follows the
// mouse (the recorder's moves and the owner's alike) and pulses at a press. It is a popover,
// so it shows above a dialog the site opens; the cover's boxes are raised above it again, as
// they are above anything that opens. A press tells the recorder where it was (the box of
// what was pressed, nothing of its words), so the camera can follow the owner's hand.
const HAND = () => {
  const w = /** @type {any} */ (window);
  if (w.top !== w || Object.getOwnPropertyDescriptor(w, '__keysHand')) return;
  Object.defineProperty(w, '__keysHand', { value: true });
  const tell = (box) => {
    try {
      w.__keysPress?.(box)?.catch?.(() => {});
    } catch {
      /* the recorder is gone */
    }
  };
  const NS = 'http://www.w3.org/2000/svg';
  const pin = (el, look) => {
    el.style.setProperty('all', 'initial', 'important');
    for (const [name, value] of Object.entries(look)) el.style.setProperty(name, value, 'important');
  };
  let pointer = null;
  let at = null;
  // Smoothed between moves, but put in its first place at once: eased from nowhere, it would
  // fly in from the window's corner across the page.
  let smooth = false;
  const look = () => ({ position: 'fixed', display: 'block', left: '0px', top: '0px', width: '26px', height: '26px', margin: '0px', padding: '0px', border: '0px', background: 'none', overflow: 'visible', 'pointer-events': 'none', opacity: at ? '1' : '0', transform: at ? `translate(${at[0] - 2}px, ${at[1] - 2}px)` : 'none', transition: smooth ? 'transform 50ms linear' : 'none', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,.55))' });
  const place = () => {
    if (pointer || !document.documentElement) return;
    pointer = document.createElement('div');
    pointer.id = 'keys-pointer';
    pointer.setAttribute('popover', 'manual');
    const svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ width: '22', height: '26', viewBox: '0 0 22 26', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    const arrow = document.createElementNS(NS, 'path');
    for (const [k, v] of Object.entries({ d: 'M2 2l17 12.5-7.6 1.3 4.4 8.2-3.4 1.7-4.4-8.3L2 22z', fill: '#fff', stroke: '#111', 'stroke-width': '1.6', 'stroke-linejoin': 'round' })) arrow.setAttribute(k, v);
    svg.append(arrow);
    pointer.append(svg);
    pin(pointer, look());
    document.documentElement.append(pointer);
    pointer.showPopover();
  };
  const ours = (el) => el === pointer || el?.classList?.contains?.('clip-cover-box') || el?.classList?.contains?.('clip-cover-tick');
  let raising = false;
  const raise = () => {
    if (raising || !pointer?.isConnected) return;
    raising = true;
    queueMicrotask(() => {
      raising = false;
      try {
        if (pointer.matches(':popover-open')) pointer.hidePopover();
        pointer.showPopover();
      } catch {
        /* a page that will not let it show: it is only the pointer */
      }
    });
  };
  w.addEventListener('toggle', (event) => {
    if (event.newState === 'open' && !ours(event.target)) raise();
  }, true);
  w.addEventListener('pointermove', (event) => {
    place();
    smooth = !!at;
    at = [event.clientX, event.clientY];
    if (pointer) pin(pointer, look());
  }, true);
  w.addEventListener('pointerdown', (event) => {
    const target = event.target instanceof w.Element ? event.target.closest('button, a, input, select, textarea, label, [role=button], [role=menuitem], [role=tab], [role=option], [role=checkbox], [role=switch]') || event.target : null;
    const r = target?.getBoundingClientRect?.();
    if (r) tell({ x: r.x, y: r.y, width: r.width, height: r.height });
    if (!pointer) return;
    const ring = document.createElement('div');
    pin(ring, { position: 'absolute', display: 'block', left: '-13px', top: '-13px', width: '30px', height: '30px', 'border-radius': '50%', background: 'rgba(124,92,255,.45)', 'pointer-events': 'none' });
    pointer.append(ring);
    ring.animate([{ transform: 'scale(.4)', opacity: 1 }, { transform: 'scale(1.6)', opacity: 0 }], { duration: 500, easing: 'ease-out' }).finished.then(() => ring.remove(), () => ring.remove());
  }, true);
  const start = () => {
    place();
    new MutationObserver((records) => {
      if (records.some((r) => r.target instanceof w.Element && r.target.localName === 'dialog' && r.target.hasAttribute('open'))) raise();
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['open'] });
  };
  if (document.documentElement) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
};

// The new key stays off the system's clipboard, where clipboard history or sync would keep a
// live key: on the recording's page the page's own copy calls (the Clipboard API, and the old
// execCommand('copy') and ('cut')) answer as if they had worked and write nothing, so its
// "Copied" still shows. Pinned on the prototypes before the page's own scripts run, so a page
// cannot have taken the real ones first.
const NO_CLIPBOARD = () => {
  const w = /** @type {any} */ (window);
  const pin = (target, key, value) => {
    try {
      Object.defineProperty(target, key, { value, configurable: false, writable: false });
    } catch {
      /* pinned already, in this document */
    }
  };
  const done = () => Promise.resolve();
  if (w.Clipboard?.prototype) {
    pin(w.Clipboard.prototype, 'writeText', done);
    pin(w.Clipboard.prototype, 'write', done);
  }
  const exec = w.Document.prototype.execCommand;
  pin(w.Document.prototype, 'execCommand', function execCommand(command, ...rest) {
    return /^(copy|cut)$/i.test(String(command)) ? true : exec.call(this, command, ...rest);
  });
};

// ── the camera and the moments ───────────────────────────────────────
//
// As the step clips have it (record-onboarding.mjs): key moments play at 1× with their beats,
// the rest at 4×; the camera's boxes are CSS pixels of the window, each the box at 2× in the
// clip, or a wider one (or the whole window) when what it is about is bigger.
function recorder(size, box) {
  const mid = { width: Math.round((box.width + size.width) / 32) * 16, height: Math.round(((box.width + size.width) / 32) * 10) };
  const tiers = [box, mid, size].filter((t, i, all) => t.width <= size.width && t.height <= size.height && all.findIndex((o) => o.width === t.width) === i);
  const rec = {
    t0: 0,
    end: 0,
    started: false,
    events: [],
    shots: [],
    box: { x: 0, y: 0, ...size },
    poster: null,
    now: () => Date.now() - rec.t0,
    mark(kind, extra = {}) {
      if (rec.started) rec.events.push({ t: rec.now(), kind, ...extra });
    },
    begin() {
      rec.t0 = Date.now();
      rec.started = true;
      rec.events.push({ t: 0, kind: 'key', before: 0, after: 900 });
      rec.shots.push({ t: 0, rect: { x: 0, y: 0, ...size } });
    },
    // A box around `target` (a box in CSS pixels), kept in the window; `fit` takes the smallest
    // tier that holds it whole.
    zoom(target, { fit = false, margin = 16 } = {}) {
      if (!target) return;
      const pick = fit ? tiers.find((t) => t.width >= target.width + 2 * margin && t.height >= target.height + 2 * margin) || size : box;
      const clamp = (n, hi) => Math.max(0, Math.min(hi, Math.round(n)));
      const rect = { x: clamp(target.x + target.width / 2 - pick.width / 2, size.width - pick.width), y: clamp(target.y + target.height / 2 - pick.height / 2, size.height - pick.height), ...pick };
      rec.shots.push({ t: rec.started ? rec.now() : 0, rect });
      rec.box = rect;
    },
    still() {
      rec.poster = { t: Date.now(), box: rec.box };
    },
    finish() {
      rec.events.push({ t: rec.now(), kind: 'idle' });
      rec.end = Date.now();
      rec.poster ||= { t: Date.now(), box: rec.box };
    },
  };
  return rec;
}

// ── the steps ────────────────────────────────────────────────────────

// What the owner chose to leave out, by typing "skip".
class Skip extends Error {}
const skipped = (answer) => /^\s*skip\s*$/i.test(answer || '');

// The one thing on screen a step means, or null when there is none, or more than one
// (`any`: the first of several, for telling whether a page is there at all).
async function resolve(page, step, { ms = 8000, any = false } = {}) {
  const until = Date.now() + ms;
  for (;;) {
    for (const find of step.find) {
      let target = find(page).filter({ visible: true });
      if (step.never) target = target.filter({ hasNotText: step.never });
      const count = await target.count().catch(() => 0);
      if (count === 1 || (any && count > 1)) return any ? target.first() : target;
    }
    if (Date.now() >= until) return null;
    await page.waitForTimeout(250);
  }
}
const middle = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

// The pointer travels to a point, as a hand does: dull, so it goes by at 4×.
async function glide(walk, to) {
  const from = walk.mouse || { x: walk.size.width * 0.62, y: walk.size.height * 0.55 };
  walk.rec.mark('move');
  const steps = 22;
  for (let i = 1; i <= steps; i += 1) {
    const k = i / steps;
    const eased = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    await walk.page.mouse.move(from.x + (to.x - from.x) * eased, from.y + (to.y - from.y) * eased);
    await walk.page.waitForTimeout(30);
  }
  walk.mouse = to;
}

// Asked of the owner while the recording runs: what they press in the window meanwhile is a
// key moment, and the camera follows it.
async function byHand(walk, question) {
  walk.rec.mark('idle');
  walk.listening = true;
  const answer = await walk.ask(`${question} (or type skip and press Enter to leave ${walk.provider.label} out).`, { hand: true });
  walk.listening = false;
  if (skipped(answer)) throw new Skip(`${walk.provider.label}: left out, as you asked.${walk.provider.hint ? ` ${walk.provider.hint}` : ''}`);
  walk.rec.mark('key', { before: 200, after: 500 });
  const open = await dialogs(walk.page).boundingBox().catch(() => null);
  if (open) walk.rec.zoom(open, { fit: true });
}

// Whether a control can be pressed, within three seconds (a form enables its button as it is
// filled in).
async function enabledSoon(target) {
  for (const until = Date.now() + 3000; ; ) {
    if (await target.isEnabled().catch(() => false)) return true;
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
}

// What a press opens: a dialog, or the thing it makes appear. The camera goes to it.
async function landed(walk, step) {
  if (!step.opens) return walk.page.waitForTimeout(600);
  const shown = step.opens === 'dialog' ? dialogs(walk.page) : step.opens(walk.page).filter({ visible: true }).first();
  const ok = await shown.waitFor({ state: 'visible', timeout: 10000 }).then(() => true, () => false);
  if (!ok) return walk.page.waitForTimeout(600);
  await walk.page.waitForTimeout(300);
  const around = (await dialogs(walk.page).boundingBox().catch(() => null)) || (await shown.boundingBox().catch(() => null));
  if (around) walk.rec.zoom(around, { fit: true });
  walk.rec.mark('key', { before: 200, after: 900 });
  return walk.page.waitForTimeout(900);
}

// By hand: the owner makes the key in the window while the recording runs, and says when it is
// done. Each of their presses is a key moment, heard from the page's own pointerdown as a time
// and a box (numbers only, never words: see HAND), and the camera follows it; the time between
// presses plays at 4×, as the pacing rules have it. The recorder types nothing and moves
// nothing. Enter ends it, on the dialog with the new key, blurred: the poster.
async function ownersHand(walk) {
  const { provider, name } = walk;
  // Asked for, so named for a stop from here on; deleted at the end, as a made key is.
  made(walk);
  walk.listening = true;
  const answer = await walk.ask(`Recording ${provider.label}. Make a key named ${name} in the window: press New key, fill the form, Create, then Copy. Press Enter here when the key is shown and copied, or type skip and press Enter if the site will not let you make one.`, { hand: true });
  walk.listening = false;
  if (skipped(answer)) throw new Skip(`${provider.label}: left out, as you asked.`);
  const open = await dialogs(walk.page).boundingBox().catch(() => null);
  if (open) walk.rec.zoom(open, { fit: true });
  walk.rec.mark('key', { before: 600, after: 300 });
  walk.rec.still();
  await walk.page.waitForTimeout(400);
  walk.say(`  ${provider.label}: the key made by hand.`);
}

// One of a form's fields, set as a person would: a choice (a select, or a menu that opens) takes
// the option `choose` names, else the last, the longest; a number box takes the least it allows
// (its min, or 1). False when the field cannot be found, or its menu shows nothing to choose.
// Nothing of the page's words is read: an option is matched in the page, and taken by its place.
export async function setField(walk, field) {
  const { page } = walk;
  const target = await resolve(page, { find: labelled(field.label) }, { ms: Math.min(4000, walk.findMs ?? 4000) });
  if (!target) return false;
  const box = await target.boundingBox();
  if (box) await glide(walk, middle(box));
  walk.rec.mark('key', { before: 250, after: 450 });
  const kind = await target.evaluate((el) => (el.localName === 'select' ? 'select' : ['input', 'textarea'].includes(el.localName) ? 'box' : 'menu'));
  if (field.fill) {
    if (kind !== 'box') return false;
    const min = Number(await target.getAttribute('min'));
    await target.click();
    await target.fill(min > 0 ? String(min) : '1');
    return true;
  }
  if (kind === 'select') {
    const options = target.locator('option');
    const count = await options.count();
    if (!count) return false;
    let index = count - 1;
    for (let i = 0; i < count; i += 1) {
      if ((await options.nth(i).filter({ hasText: field.choose }).count()) > 0) {
        index = i;
        break;
      }
    }
    await target.selectOption({ index });
    return true;
  }
  if (kind !== 'menu') return false;
  await target.click();
  const options = page.getByRole('option').filter({ visible: true });
  if (!(await options.first().waitFor({ timeout: 3000 }).then(() => true, () => false))) return false;
  const wanted = options.filter({ hasText: field.choose });
  await ((await wanted.count()) > 0 ? wanted.first() : options.last()).click();
  return true;
}

// The key is made from the Create press on: named for a stop at once, before the wait for what
// the press opens, so a run stopped during it still says which key to delete.
function made(walk) {
  walk.made = true;
  keyMade(walk.provider, walk.name);
}

const STEPS = {
  async press(walk, step) {
    const target = await resolve(walk.page, { ...step, never: walk.provider.never }, { ms: step.optional ? Math.min(3000, walk.findMs) : walk.findMs });
    if (!target) {
      if (step.optional) return;
      if (step.creates) made(walk);
      await byHand(walk, `Could not find "${step.name}" on ${walk.provider.label}'s page by itself. Do it in the window: press "${step.name}", then come back here and press Enter`);
      walk.say(`  ${walk.provider.label}: "${step.name}" done by hand.`);
    } else if (!(await enabledSoon(target))) {
      // A form that still wants something: the owner sees it, and sets it.
      if (step.creates) made(walk);
      await byHand(walk, `"${step.name}" on ${walk.provider.label}'s page cannot be pressed yet: the form wants something more. Set it in the window and press "${step.name}" yourself, then come back here and press Enter`);
      walk.say(`  ${walk.provider.label}: "${step.name}" done by hand.`);
    } else {
      const box = await target.boundingBox();
      if (!box) throw new Error(`${walk.provider.label}: "${step.name}" has no place on screen.`);
      walk.rec.zoom(box);
      await glide(walk, middle(box));
      walk.rec.mark('key', { before: 350, after: step.after ?? 600 });
      // Counted as made from the press on: if it throws after, the key may be there all the same.
      if (step.creates) made(walk);
      await target.click();
      walk.say(`  ${walk.provider.label}: pressed "${step.name}".`);
    }
    await landed(walk, step);
    if (step.poster) {
      await walk.page.waitForTimeout(500);
      walk.rec.still();
      await walk.page.waitForTimeout(step.after ?? 600);
    }
  },
  async type(walk, step) {
    const target = await resolve(walk.page, step, { ms: walk.findMs });
    if (!target) {
      return byHand(walk, `Could not find the box for the key's name on ${walk.provider.label}'s page. In the window, type ${walk.name} into it (or leave it, if there is none), then come back here and press Enter`);
    }
    const box = await target.boundingBox();
    if (box) await glide(walk, { x: box.x + Math.min(box.width / 2, 40), y: box.y + box.height / 2 });
    await target.click();
    // A name the site filled in is replaced.
    await target.fill('');
    walk.rec.mark('type');
    await walk.page.keyboard.type(walk.name, { delay: 45 });
    await walk.page.waitForTimeout(300);
    walk.say(`  ${walk.provider.label}: typed the key's name.`);
  },
  async set(walk, step) {
    let all = true;
    for (const field of step.fields) if (!(await setField(walk, field))) all = false;
    if (all) walk.say(`  ${walk.provider.label}: set ${step.name}.`);
    else if (step.fallback) {
      await STEPS.hand(walk, step.fallback);
      walk.say(`  ${walk.provider.label}: ${step.name} set by hand.`);
    }
  },
  async hand(walk, step) {
    if (step.when && !(await resolve(walk.page, { find: step.when }, { ms: 3000 }))) return;
    await byHand(walk, step.say(walk));
  },
};

// ── the key, deleted ─────────────────────────────────────────────────
//
// After the recording, with nothing captured: the keys page again, the one row whose name is
// exactly the key's, its own delete button (or the one Delete in its own menu), and the one
// confirming button. Anything not exactly so, and the key is left for the owner: a wrong row
// would be one of their real keys. Its name is all it is found by; its value is never read.
//
// "Deleted", and "missing" (none of the name was there to delete), only on proof that the list is
// there to read and the key is not on it: every step to the list found, the list's own create
// control showing (a sign-in page, an error or a page still loading has none), the page's
// requests done, a row of the list itself showing a key's hint and no refusal on the page
// (listShows, before the name is looked for and again after), and the name absent twice, two
// seconds apart. Google AI Studio's refusing page has its create button and no list at all
// (2026-11-27): a name not on it proves nothing. Anything less is "unsure", and the owner is told
// to delete it by hand: a live key said deleted, or said never made, would stay on their account.
export async function deleteKey(walk) {
  const { page, name } = walk;
  const timing = { ...TIMING, ...walk.timing };
  const accept = (dialog) => dialog.accept().catch(() => {});
  const showing = () => showList(walk);
  const named = page.getByText(name, { exact: true }).filter({ visible: true });
  const absent = async () => {
    if ((await named.count()) > 0) return false;
    await page.waitForTimeout(timing.absent);
    return (await named.count()) === 0;
  };
  page.on('dialog', accept);
  try {
    for (let round = 0; round < 3; round += 1) {
      if (!(await showing())) return 'unsure';
      const shown = await listShows(walk);
      if (await absent()) return shown && (await listShows(walk, 0)) ? (round > 0 ? 'deleted' : 'missing') : 'unsure';
      const holds = page.locator(ROWS).filter({ has: page.getByText(name, { exact: true }) });
      const rows = holds.filter({ hasNot: page.locator(ROWS).filter({ has: page.getByText(name, { exact: true }) }) }).filter({ visible: true });
      if ((await rows.count()) !== 1) return 'unsure';
      const row = rows.first();
      const direct = row.getByRole('button', { name: DELETE }).filter({ visible: true });
      if ((await direct.count()) === 1) await direct.click();
      else {
        const menu = row.locator('button[aria-haspopup], [role=button][aria-haspopup]').or(row.getByRole('button', { name: MORE })).filter({ visible: true });
        if ((await menu.count()) !== 1) return 'unsure';
        await menu.click();
        const item = page.getByRole('menuitem', { name: DELETE }).filter({ visible: true });
        await item.first().waitFor({ timeout: 3000 }).catch(() => {});
        if ((await item.count()) !== 1) return 'unsure';
        await item.click();
      }
      const ask = dialogs(page);
      if (await ask.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) {
        // One that asks for something to be typed is the owner's to answer.
        if ((await ask.getByRole('textbox').filter({ visible: true }).count()) > 0) return 'unsure';
        const yes = ask.getByRole('button', { name: YES }).filter({ visible: true });
        if ((await yes.count()) !== 1) return 'unsure';
        await yes.click();
      }
      await page.waitForTimeout(timing.afterClick);
    }
    return 'unsure';
  } catch {
    return 'unsure';
  } finally {
    page.off('dialog', accept);
  }
}

// The keys list, reached and shown on proof: every step to it found, its create control showing
// (a sign-in page, an error or a page still loading has none) and the page's requests done.
async function showList(walk) {
  const { page, provider } = walk;
  const timing = { ...TIMING, ...walk.timing };
  await open(page, provider.keysPage, timing);
  for (const finds of provider.list || []) {
    const nav = await resolve(page, { find: finds }, { ms: walk.findMs ?? 8000 });
    if (!nav) return false;
    await nav.click();
    await page.waitForTimeout(timing.afterClick);
  }
  if (!(await resolve(page, { find: provider.listed || [control(CREATE_KEY)] }, { ms: walk.readyMs ?? 15000, any: true }))) return false;
  await page.waitForLoadState('networkidle', { timeout: timing.idle }).catch(() => {});
  return true;
}

// Proof that what shows is the keys list itself, not a page that only looks like one: a row of it
// showing a key's masked hint (an element the blur list names, the marker's mark included), and no
// refusal in the page's own words. Looked for for up to `ms` (the time a keys page has to show);
// a list with no hint the blur list knows, or none left, is no proof, and the key is "unsure".
async function listShows(walk, ms = walk.readyMs ?? 15000) {
  const { page, provider } = walk;
  const rows = page.locator(ROWS).filter({ visible: true }).filter({ has: page.locator(BASE_BLUR.join(', ')) });
  const refused = provider.refusal ? page.getByText(provider.refusal).filter({ visible: true }) : null;
  for (const until = Date.now() + ms; ; ) {
    if (refused && (await refused.count()) > 0) return false;
    if ((await rows.count()) > 0) return true;
    if (Date.now() >= until) return false;
    await page.waitForTimeout(250);
  }
}

// Whether a key of the run's name is on the list already: "there", "absent", or "unknown" when
// the list could not be shown.
async function onList(walk) {
  if (!(await showList(walk))) return 'unknown';
  return (await walk.page.getByText(walk.name, { exact: true }).filter({ visible: true }).count()) > 0 ? 'there' : 'absent';
}

// The key the run made: deleted, or named for the owner to delete by hand, and said so. A list
// shown on proof (deleteKey) with no key of the name on it ("missing": the owner typed skip before
// the site made one) has nothing to delete, and is not told as if it had; the one caveat left is
// said. A page that shows no list, or refuses one, is "unsure": the by-hand line stays, here and
// in the run's closing summary.
async function settleKey(walk, result) {
  const { provider, name, say } = walk;
  const gone = await deleteKey(walk).catch(() => 'unsure');
  result.key = gone === 'deleted' || gone === 'missing' ? gone : 'by hand';
  if (gone === 'deleted') {
    live.keys.delete(provider.id);
    say(`  ${provider.label}: the key named ${name} was deleted.`);
  } else if (gone === 'missing') {
    live.keys.delete(provider.id);
    say(`  ${provider.label}: no key named ${name} is on its list, so there is nothing to delete. If one was made under another name, delete it by hand.`);
  } else say(`  Delete the key named ${name} on ${provider.label} by hand.`);
}

async function open(page, url, timing = TIMING) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForLoadState('load', { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(timing.settle);
}

// Signed in when the keys page shows what it shows only to someone signed in; else the owner
// signs in by hand in the window, and says when.
async function signedIn(walk) {
  const { page, provider } = walk;
  await open(page, provider.keysPage, walk.timing);
  if (await resolve(page, { find: provider.ready }, { ms: walk.readyMs, any: true })) return true;
  let answer = await walk.ask(`Sign in to ${provider.label} in this window, then press Enter here (or type skip and press Enter to leave ${provider.label} out; if the site will not let you sign in here, sign in first with npm run keys:signin, then run this again).`);
  if (skipped(answer)) return false;
  await open(page, provider.keysPage, walk.timing);
  if (await resolve(page, { find: provider.ready }, { ms: walk.readyMs, any: true })) return true;
  answer = await walk.ask(`${provider.label}'s keys page does not show "${provider.readyName}" yet. If you are signed in and its keys page is open in the window, press Enter to record it as it is (or type skip and press Enter to leave ${provider.label} out).`, { hand: false });
  return !skipped(answer);
}

// A kept clip into `out`: its MP4, its poster and its clips.json entry, together or not at all.
// Each file is copied in beside its place first; then the entry is written, and only then do the
// files take their places, the last good ones set aside until the new are in. A throw anywhere
// puts back what was there, so public/ never holds a clip clips.json does not name.
export function keepClip(out, id, files, entry) {
  fs.mkdirSync(out, { recursive: true });
  const log = path.join(out, 'clips.json');
  const logBefore = fs.existsSync(log) ? fs.readFileSync(log) : null;
  const moves = [['mp4', files.mp4], ['jpg', files.jpg]].map(([ext, from]) => ({ from, to: path.join(out, `${id}.${ext}`), part: path.join(out, `${id}.${ext}.part`), prev: path.join(out, `${id}.${ext}.prev`), placed: false, aside: false }));
  try {
    for (const m of moves) fs.copyFileSync(m.from, m.part);
    logClip(log, entry);
    for (const m of moves) {
      if (fs.existsSync(m.to)) {
        fs.renameSync(m.to, m.prev);
        m.aside = true;
      }
      fs.renameSync(m.part, m.to);
      m.placed = true;
    }
    for (const m of moves) if (m.aside) fs.rmSync(m.prev, { force: true });
  } catch (err) {
    for (const m of moves) {
      fs.rmSync(m.part, { force: true });
      if (m.placed) fs.rmSync(m.to, { force: true });
      if (m.aside) fs.renameSync(m.prev, m.to);
    }
    if (logBefore) fs.writeFileSync(log, logBefore);
    else fs.rmSync(log, { force: true });
    throw err;
  }
}

// clips.json: what each kept clip came to, and the day it was recorded.
export function logClip(file, entry) {
  const log = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { clips: {} };
  log.clips = Object.fromEntries(Object.entries({ ...log.clips, [entry.id]: entry }).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(file, `${JSON.stringify(log, null, 2)}\n`);
}

// What check() said broke, in its own plain words (nothing of the page's content).
function whatBroke(report) {
  const out = [...new Set((report.broken || []).flatMap((b) => b.reasons || []))];
  if (report.faults?.length) out.push(...report.faults.map((f) => `now: ${f}`));
  if (report.waiting) out.push('a navigation never answered for its cover');
  const lost = Object.entries(report.lost || {}).filter(([why, n]) => n && why !== 'unvouched' && why !== 'broken');
  if (lost.length) out.push(`frames dropped for want of an answer or a tick (${lost.map(([why, n]) => `${n} ${why}`).join(', ')})`);
  return out.join('; ') || 'the cover did not hold';
}

// Every capture folder and temporary folder in use, and every key made and not yet deleted: what a
// run stopped now deletes, and names (stopsOn).
const live = { dirs: new Set(), keys: new Map() };
// The keys a run stopped now would name for the owner to delete by hand.
export const pendingKeys = () => [...live.keys.values()];
export function keyMade(provider, name) {
  live.keys.set(provider.id, `Delete the key named ${name} on ${provider.label} by hand.`);
}

// ── a run stopped ────────────────────────────────────────────────────
//
// The recorder's temporary folders carry its process's number (keys-frames-<pid>-…, a capture's
// frames; keys-ocr-<pid>-…, a clip's frames decoded to be read back), so a later run can tell one
// a killed run left from one in use; each is listed in live.dirs from the moment it is made.
const OWN_FOLDER = /^keys-(frames|ocr)-(\d+)-/;
export function ownFolder(kind) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `keys-${kind}-${process.pid}-`));
  live.dirs.add(dir);
  return dir;
}
// Deleted, and off the list; one a scanner still holds a moment is tried again, and one that
// will not go stays listed for a stop, and for the next run's sweep.
function dropFolder(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    live.dirs.delete(dir);
  } catch {
    /* swept at the next start */
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};

// Stopped from outside, any way Windows and a shell have: Ctrl+C (SIGINT), Ctrl+Break (SIGBREAK),
// the console window closed (SIGHUP; Windows gives the process about ten seconds), SIGTERM. Each
// the same: every folder of frames deleted first, then the keys made so far named, then out, with
// the signal's code. Written straight to the terminal, which on Windows a process.exit could
// otherwise cut off; a closed window takes the words, never the deletion. A hard kill runs
// nothing: the next start deletes what it left (sweepLeftovers).
export const STOPS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];
export function stopsOn({ write = (text) => fs.writeSync(1, text), exit = (code) => process.exit(code) } = {}) {
  const stop = (signal) => {
    for (const dir of [...live.dirs]) dropFolder(dir);
    try {
      write(`\nStopped. No frame was kept.\n${[...live.keys.values()].map((line) => `${line}\n`).join('')}`);
    } catch {
      /* the console is gone with its window */
    }
    exit(128 + (os.constants.signals[signal] ?? 2));
  };
  for (const signal of STOPS) process.on(signal, () => stop(signal));
  return stop;
}

// The folders a killed run left: its process gone, or the folder two hours old (a process's
// number is given out again in time). Deleted unopened, never this run's own; how many is all
// that is said.
export function sweepLeftovers({ dir = os.tmpdir(), now = Date.now(), maxAge = 2 * 3600_000 } = {}) {
  let removed = 0;
  for (const name of fs.readdirSync(dir)) {
    const own = OWN_FOLDER.exec(name);
    if (!own || Number(own[2]) === process.pid) continue;
    const full = path.join(dir, name);
    let age;
    try {
      age = now - fs.statSync(full).mtimeMs;
    } catch {
      continue;
    }
    if (alive(Number(own[2])) && age <= maxAge) continue;
    try {
      fs.rmSync(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      removed += 1;
    } catch {
      /* held: the next start tries again */
    }
  }
  return removed;
}
const firstLine = (err) => String(err?.message || err).split('\n')[0].trim();

// Record one provider, in a tab of its own in `context`, and keep its clip only if every check
// passed. `ask` puts a question to the owner and resolves to their answer; `say` prints a line.
// `size` and `box` are the window and the clip's box (CSS pixels); `readyMs` is how long a
// keys page has to show it is signed in, `findMs` how long a step looks for what it presses;
// `timing`, any of the fixed waits shortened (TIMING); `byHand`: the owner makes the key while
// it records (ownersHand); `inspect`, for the tests, is handed the frames as written, before
// they are encoded and deleted.
export async function recordProvider(context, provider, { out = OUT, ffmpeg = findFfmpeg(), date = today(), ask, say = console.log, forbid = [], size = SIZE, box = BOX, readyMs = 15000, findMs = 8000, timing = {}, byHand = false, inspect = null } = {}) {
  const name = keyName();
  const result = { id: provider.id, kept: false, why: null, findings: [], key: 'none', seconds: 0 };
  const page = await context.newPage();
  await page.addInitScript(NO_CLIPBOARD);
  // Before the cover and the page's own scripts, in every document: a key marked where it shows.
  await page.addInitScript(markKeys, MARKS);
  const walk = { page, provider, name, ask, say, size, rec: recorder(size, box), readyMs, findMs, timing: { ...TIMING, ...timing }, mouse: null, made: false, listening: false };
  let capture = null;
  let framesDir = null;
  let unguard = null;
  try {
    unguard = await guardContext(context, provider, say);
    if (!(await signedIn(walk))) {
      result.why = `left out. If it would not let you sign in inside this window, that is the site refusing a browser run by a script (the window is not disguised): sign in with npm run keys:signin, in an ordinary Chrome window, then run this again.`;
      return result;
    }
    // A key of this name already there (an earlier run's) is not made a second time, which
    // would leave two rows of one name that neither the run nor its deletion could tell apart.
    const before = await onList(walk);
    if (before === 'there') {
      result.why = `left out: a key named ${name} is already on ${provider.label}, from an earlier run. Delete it there first, then run this again.`;
      return result;
    }
    say(`  ${provider.label}: signed in.`);
    if (before === 'unknown') say(`  ${provider.label}: its list of keys could not be read before the run, so a key named ${name} there could not be looked for; going on.`);
    await open(page, provider.keysPage, walk.timing);
    // A page that refuses keys, in its own words (matched in the page; nothing is read out),
    // is left out before a key is made or a frame taken. Nothing here works around it.
    if (provider.refusal && (await resolve(page, { find: [(scope) => scope.getByText(provider.refusal)] }, { ms: walk.timing.refusal, any: true }))) {
      result.why = `left out: ${provider.label}'s page says it cannot list API keys ("permission denied"), so no key can be made here. Open the same page in the ordinary Chrome of npm run keys:signin: if it works there, ${provider.label} is refusing a window a script runs (this one is not disguised).`;
      return result;
    }
    // From the page, so taken as numbers only: a page could send anything.
    await page.exposeFunction('__keysPress', (where) => {
      const box = where && { x: Number(where.x), y: Number(where.y), width: Number(where.width), height: Number(where.height) };
      if (!walk.listening || !box || !Object.values(box).every(Number.isFinite)) return;
      walk.rec.zoom(box);
      walk.rec.mark('key', { before: 300, after: 600 });
    });
    await page.addInitScript(HAND);
    await page.evaluate(HAND);
    await page.evaluate(() => window.scrollTo(0, 0));
    const drawn = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight, scale: window.devicePixelRatio }));
    if (drawn.width !== size.width || drawn.height !== size.height || drawn.scale !== CAPTURE_SCALE) {
      throw new Error(`the window draws ${drawn.width}×${drawn.height} at ${drawn.scale}×, not ${size.width}×${size.height} at ${CAPTURE_SCALE}×, so its frames would not be the size they are read at. If the page is zoomed, press Ctrl+0 in the window and run it again.`);
    }
    // One cover, with everything the recording needs, before the capture starts.
    const cover = await coverPage(page, { blur: provider.blur, rects: provider.rects || [] });
    framesDir = ownFolder('frames');
    capture = await startCapture(page, { width: size.width * CAPTURE_SCALE, height: size.height * CAPTURE_SCALE, quality: 92, personal: true, cover, dir: framesDir });
    say(`  ${provider.label}: recording.`);
    walk.rec.begin();
    await page.waitForTimeout(900);
    try {
      if (byHand) await ownersHand(walk);
      else for (const step of provider.steps) await STEPS[step.do](walk, step);
    } catch (err) {
      if (!(err instanceof Skip)) throw err;
      result.why = err.message.replace(`${provider.label}: `, '');
    }
    walk.rec.finish();
    let frames = [];
    let stopped = null;
    try {
      frames = await capture.stop();
    } catch (err) {
      stopped = err.message;
    }
    const report = await capture.check();
    say(`  ${provider.label}: recorded ${((walk.rec.end - walk.rec.t0) / 1000).toFixed(1)} s; ${!stopped && report.ok ? 'the cover held' : 'the cover did not hold'}.`);
    if (inspect) await inspect({ frames, report, page, rec: walk.rec });
    if (walk.made) await settleKey(walk, result);
    if (result.why) return result;
    if (stopped || !report.ok) {
      result.why = `the recording is not kept: ${stopped || whatBroke(report)}.`;
      return result;
    }
    await page.close().catch(() => {});
    say(`  ${provider.label}: making the clip, and reading every frame of it back.`);
    // Made in the capture's own folder, which is deleted with the frames; copied out only once
    // it passed. A clip that fails leaves nothing, and the last good clip where it was.
    const rec = walk.rec;
    const list = writeConcat(frames, rec.t0, rec.end, path.join(capture.dir, 'frames.ffconcat'));
    const segments = pacedSegments(rec.events);
    const scaled = (b) => ({ x: b.x * CAPTURE_SCALE, y: b.y * CAPTURE_SCALE, width: b.width * CAPTURE_SCALE, height: b.height * CAPTURE_SCALE });
    const outSize = { width: box.width * CAPTURE_SCALE, height: box.height * CAPTURE_SCALE };
    const paced = path.join(capture.dir, 'paced.mp4');
    const clip = path.join(capture.dir, `${provider.id}.mp4`);
    const still = path.join(capture.dir, `${provider.id}.jpg`);
    posterFrom(frames, rec.poster.t, scaled(rec.poster.box), still, { ffmpeg, size: outSize, personal: true });
    await encodePaced(list, segments, paced, { crf: 20, badge: true, crop: rec.shots.map(({ t, rect }) => ({ t, ...scaled(rect) })), size: outSize, ffmpeg, personal: true });
    // The day in the file's own metadata, never on screen.
    const stamp = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', paced, '-map', '0', '-c', 'copy', '-metadata', `creation_time=${date}T00:00:00Z`, '-movflags', '+faststart', clip], { encoding: 'utf8' });
    if (stamp.status !== 0) throw new Error(`ffmpeg could not date the clip: ${String(stamp.stderr).slice(-300)}`);
    const checked = readBack(clip, still, { ffmpeg, forbid });
    if (checked.findings.length) {
      result.findings = checked.findings;
      result.why = whyNotKept(checked.findings);
      return result;
    }
    const facts = mp4Facts(clip);
    result.seconds = Number(facts.duration.toFixed(2));
    keepClip(out, provider.id, { mp4: clip, jpg: still }, { id: provider.id, recordedAt: date, seconds: result.seconds, width: facts.width, height: facts.height });
    result.kept = true;
    return result;
  } catch (err) {
    // Only the first line: a browser error's call log can quote the page's own markup.
    result.why = `the recording is not kept: ${firstLine(err)}`;
    if (walk.made && result.key === 'none') {
      if (capture) await capture.discard().catch(() => {});
      await settleKey(walk, result);
    }
    return result;
  } finally {
    await page.close().catch(() => {});
    await unguard?.();
    if (capture) await capture.discard().catch(() => {});
    if (framesDir) dropFolder(framesDir);
  }
}

// ── the run ──────────────────────────────────────────────────────────

// Chrome's SingletonLock (outside Windows) points at "<host>-<pid>", the host's name dashes and
// all: the two, or null for anything else.
export function lockHolder(link) {
  const text = String(link);
  const at = text.lastIndexOf('-');
  const pid = Number(text.slice(at + 1));
  return at > 0 && Number.isInteger(pid) && pid > 0 ? { host: text.slice(0, at), pid } : null;
}

// Whether a Chrome has the profile open now, from Chrome's own lock and nothing else of the
// profile's: on Windows its `lockfile` cannot be opened for writing while a Chrome holds it
// (measured 2026-11-27: EBUSY; the file is gone once Chrome closes, and a second Chrome on the
// profile exits at once with code 21); elsewhere `SingletonLock` names the host and process.
export function profileInUse(dir = PROFILE) {
  if (process.platform === 'win32') {
    const lock = path.join(dir, 'lockfile');
    if (!fs.existsSync(lock)) return false;
    try {
      fs.closeSync(fs.openSync(lock, 'r+'));
      return false;
    } catch (err) {
      return ['EBUSY', 'EPERM', 'EACCES'].includes(err.code);
    }
  }
  let link;
  try {
    link = fs.readlinkSync(path.join(dir, 'SingletonLock'));
  } catch {
    return false;
  }
  // A lock it cannot read, or another machine's (a synced folder), is taken as held.
  const holder = lockHolder(link);
  if (!holder || holder.host !== os.hostname()) return true;
  try {
    process.kill(holder.pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}
// Whether the profile is free within `ms`: the window before has only just closed when the next
// provider's opens, and a Chrome lets go of its lock at once (measured 2026-11-27, 5 of 5), so a
// moment is plenty; a window still open elsewhere is said so by launchRecording.
export async function waitForProfile(profile = PROFILE, { ms = 10000, every = 250 } = {}) {
  for (const until = Date.now() + ms; ; ) {
    if (!profileInUse(profile)) return true;
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, every));
  }
}
export const IN_USE = "The recording's Chrome profile (.recordings/chrome-profile/) is open in another Chrome window: an npm run keys:signin window, or an earlier recording's. Close that window, then run this again.";

// The recording's own Chrome, headed, on its profile, at 2×, service workers as `serviceWorkers`
// says (serviceWorkersFor): said plainly, before anything opens, when another Chrome has the
// profile.
export async function launchRecording({ profile = PROFILE, serviceWorkers = 'allow' } = {}) {
  if (profileInUse(profile)) throw new Error(IN_USE);
  fs.mkdirSync(profile, { recursive: true });
  const { chromium } = await import('playwright-core');
  let failed = '';
  for (const channel of ['chrome', 'msedge', undefined]) {
    try {
      return await chromium.launchPersistentContext(profile, { channel, headless: false, serviceWorkers, args: [...CAPTURE_ARGS, '--window-position=0,0'], viewport: SIZE, deviceScaleFactor: CAPTURE_SCALE, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
    } catch (err) {
      failed = firstLine(err);
    }
  }
  throw new Error(profileInUse(profile) ? IN_USE : `Chrome would not open with the recording's profile: ${failed}.`);
}

// Questions to the owner: at this terminal, or from another process through a pipe (the
// controller runs the recording, the owner only signs in). Each question is printed whole on
// lines of its own and says what it needs: NEEDS_HAND (do something in the window first, then
// Enter) or GO_ON (Enter is enough). Piped, a line that comes before a GO_ON question waits for
// it; a NEEDS_HAND question lets go of every line that came before it was printed, and says how
// many, so an early Enter cannot pass a step the owner has not done. The answer taken is printed
// after the question, so a log of the output reads as a transcript; at a keyboard an Enter typed
// before a question is let go. A closed input answers "skip", a question waiting too, and says
// so. One listener for the close, however many questions (one each printed
// MaxListenersExceededWarning).
export const NEEDS_HAND = '[needs a hand in the window]';
export const GO_ON = '[press Enter to go on]';
export function terminal({ input = process.stdin, output = process.stdout } = {}) {
  const rl = readline.createInterface({ input, terminal: false });
  const piped = !input.isTTY;
  const ahead = [];
  let closed = false;
  let waiting = null;
  rl.on('line', (line) => {
    if (waiting) {
      const answer = waiting;
      waiting = null;
      answer(line);
    } else if (piped) ahead.push(line);
  });
  rl.on('close', () => {
    closed = true;
    waiting?.(null);
    waiting = null;
  });
  return {
    ask: (question, { hand = true } = {}) => {
      // A hand first, then Enter: a line sent before the question was asked is not its answer.
      const early = hand ? ahead.splice(0).length : 0;
      const dropped = early ? `(${early} line${early > 1 ? 's' : ''} sent before this question ${early > 1 ? 'were' : 'was'} let go: it needs your hand in the window first.)\n` : '';
      output.write(`\n${dropped}${hand ? NEEDS_HAND : GO_ON} ${question}\n> `);
      const taken = (line) => {
        if (line === null) {
          output.write('skip (the input is closed)\n');
          return 'skip';
        }
        if (piped) output.write(`${line}\n`);
        return line;
      };
      if (ahead.length) return Promise.resolve(taken(ahead.shift()));
      if (closed) return Promise.resolve(taken(null));
      return new Promise((resolve) => {
        waiting = (line) => resolve(taken(line));
      });
    },
    close: () => rl.close(),
    listeners: () => rl.listenerCount('close'),
  };
}

// Every provider in turn, each in a window of its own (`launch`), recorded by `record`. A window
// that will not open leaves its provider out, said so, and the run goes on: the closing summary,
// and the by-hand delete lines in it, are always said. A throw from `record` itself (the OCR check
// that could not read its test picture) ends the run there, its summary said all the same.
export async function recordAll(ids, { launch, record, say = console.log, warn = console.error }) {
  const results = [];
  let stopped = false;
  for (const id of ids) {
    const provider = PROVIDERS[id];
    say(`\n── ${provider.label} ──`);
    let context = null;
    try {
      context = await launch(provider);
    } catch (err) {
      const result = { id, kept: false, why: `left out: its window would not open. ${firstLine(err)}`, findings: [], key: 'none', seconds: 0 };
      results.push(result);
      say(`  ${provider.label}: ${result.why}`);
      continue;
    }
    try {
      const result = await record(context, provider);
      results.push(result);
      say(result.kept ? `  ${provider.label}: kept, ${result.seconds.toFixed(1)} s (public/onboarding/keys/${id}.mp4).` : `  ${provider.label}: ${result.why}`);
    } catch (err) {
      warn(firstLine(err));
      stopped = true;
      break;
    } finally {
      await context.close().catch(() => {});
    }
  }
  return { results, stopped };
}

// The run's closing lines: what was kept, what was not, and each key to delete by hand.
export function summary(results) {
  const kept = results.filter((r) => r.kept);
  const left = results.filter((r) => !r.kept);
  const lines = [`\nKept: ${kept.map((r) => `${PROVIDERS[r.id].label} (${r.seconds.toFixed(1)} s)`).join(', ') || 'none'}.`];
  if (left.length) lines.push(`Not kept: ${left.map((r) => PROVIDERS[r.id].label).join(', ')}.`);
  for (const r of results.filter((x) => x.key === 'by hand')) lines.push(`Delete the key named ${keyName()} on ${PROVIDERS[r.id].label} by hand.`);
  if (kept.length) lines.push('Look at each kept clip before it is committed.');
  return lines;
}

async function main() {
  let ids;
  let byHand;
  try {
    ({ ids, byHand } = runOptions(process.argv.slice(2)));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  // What a killed run left behind: deleted unopened, and only how many said. Then a stop, any way,
  // deletes this run's frames as it goes.
  const swept = sweepLeftovers();
  if (swept) console.log(`Deleted ${swept} folder${swept > 1 ? 's' : ''} of frames that an earlier run, stopped, left behind.`);
  stopsOn();
  const ffmpeg = findFfmpeg();
  const can = ffmpegCan(ffmpeg);
  if (!can.h264 || !can.filters || !can.drawtext) {
    console.error(`This ffmpeg (${ffmpeg}) cannot make the clips (${JSON.stringify(can)}). Set FFMPEG to a full ffmpeg build, one with libx264 and drawtext.`);
    process.exit(1);
  }
  const ocr = ocrEngine();
  if (!ocr.ok) {
    console.error(`No clip can be checked, so none is recorded: ${ocr.why}.`);
    process.exit(1);
  }
  const forbid = readForbid();
  const date = today();
  const labels = ids.map((id) => PROVIDERS[id].label);
  console.log(`Recording the key clips for ${labels.join(', ')}${byHand ? ', by hand' : ''}.`);
  console.log(`Sign in first with npm run keys:signin, if you have not: it opens an ordinary Chrome on the recording's profile, where Google lets you sign in; the recording's own window is one a script runs, and Google refuses it.`);
  console.log('Only what shows an API key is blurred (your ruling of 2026-11-27): the new key, and the keys list\'s masked hints where they are written in code or start as a key does (sk-…ab12). Your email, name and picture stay as they are.');
  console.log(byHand
    ? `Chrome opens in a window of its own (its profile: .recordings/chrome-profile/), on each provider's keys page in turn, and records while you make the key there yourself, named ${keyName()}: each press of yours is a moment of the clip. Press Enter here when the key is shown and copied. Copy is shown, but nothing reaches your clipboard.`
    : `Chrome opens in a window of its own (its profile: .recordings/chrome-profile/). If a provider is not signed in, you are asked to sign in there by hand: nothing is typed for you but each new key's name, ${keyName()}. Keep your hands off the mouse while it presses things; it asks here when it needs you. A Copy press is shown, but nothing reaches your clipboard: the window answers the page's copy without writing it.`);
  console.log(`Every kept frame is read back by Windows OCR (${ocr.languages.join(', ')}) for an API key's start (sk-, rc_live_, coa_, AIza, AQ.) with four more of its characters, or with a mask after it (sk-…ab12), and for a key's body shown without its start (20 or more of its characters, letters and digits mixed)${forbid.length ? `, and for ${forbid.length} word${forbid.length > 1 ? 's' : ''} of your own from .recordings/forbid.txt` : ''}: one there, and the clip is not kept.`);

  const prompt = terminal();
  let ocrChecked = false;
  // A window for each provider, its service workers as that provider needs (serviceWorkersFor),
  // once the window before has let go of the profile.
  const launch = async (provider) => {
    await waitForProfile(PROFILE);
    return launchRecording({ serviceWorkers: serviceWorkersFor(provider) });
  };
  const record = async (context, provider) => {
    if (!ocrChecked) {
      if (!(await ocrWorks(context))) throw new Error('The OCR check could not read a test picture of a made-up key, so it would pass a clip unread: nothing more is recorded.');
      ocrChecked = true;
    }
    return recordProvider(context, provider, { ffmpeg, date, forbid, byHand, ask: prompt.ask });
  };
  let run;
  try {
    run = await recordAll(ids, { launch, record });
  } finally {
    prompt.close();
  }
  for (const line of summary(run.results)) console.log(line);
  process.exitCode = run.stopped || run.results.some((r) => !r.kept) ? 1 : 0;
}

// Run as a script, not imported (the test imports it). Windows paths compared without case:
// a shell may name the drive d: or D:.
const self = fileURLToPath(import.meta.url);
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
if (process.argv[1] && same(path.resolve(process.argv[1]), self)) await main();

// Pacing, capture and encoding for the app's clips (1.36.0): the guide's step clips
// (scripts/record-onboarding.mjs) and the provider key clips (Task 4) both use it, so
// nothing here knows about either one's scenes.
//
// Fast through the dull parts, normal speed for what matters (owner, 2026-11-23: "tôi muốn
// clip tua nhanh (những khúc quan trọng)"). A recording logs what happens as `{ t, kind }`
// (ms from the start of the recording): `key` for a moment that matters (the button
// pressed, the menu that opens, the file that appears), and `idle`, `move`, `type`, `load`
// for the rest (waiting, typing, the pointer travelling, a page loading). A key moment plays
// at 1× with a beat before and after it, everything between at 4×, a long wait is cut
// short, and the speed changes in small steps rather than jumping. A stretch that would be
// on screen at 4× for less than 0.8 s plays at 1× instead: a "4×" mark flashing for half a
// second reads as a glitch. A small "4×" mark shows in the bottom left corner while a clip
// is sped up; there is no caption.
//
// Encoded as H.264 in an MP4 (yuv420p, +faststart) at a quality, not a byte cap: MP4 plays
// on iOS Safari, where WebM does not reliably.
//
// Recording a page that shows personal data (Task 4: provider pages with an email, a name,
// a key). No unblurred frame may ever be written to disk, so:
//   1. Cover the page first, in the page, once, with everything the recording needs: `const
//      cover = await coverPage(page, { blur: [selectors], rects: [{ x, y, width, height }]
//      })` blurs the named elements (in dialogs too) and lays a blurred box over each
//      rectangle (for what a site gives no handle to); a second call on the page throws. The
//      cover goes into the page now and into every document the page loads after it
//      (sign-in, then the keys page), before that document's first paint. A dialog or popover
//      the site opens later is put under the boxes as it opens, and the boxes' look is pinned
//      on them, so the site's own styles (a popover fade-in) do not reach them.
//   2. Only then `startCapture(page, { ..., personal: true, cover })`. It refuses to start
//      without a cover, and then writes no frame until a check the page made after it says
//      the cover held while that frame's picture was made. Each frame says which picture it
//      is: the cover draws a small number in the window's top-left corner (a strip of eight
//      grey squares, 32×4 pixels of the window at 2×, painted out of every clip and poster
//      made from such frames: see "the tick, painted out") and the recorder changes it every
//      100 ms. Before each change the page checks the cover, read
//      from what the browser draws (computed style): the sheet adopted and intact, each named
//      element blurred, each box open, on top, where it was put and looking exactly as it was
//      put. So a frame is written only once the number it shows was closed as held; a frame
//      showing a number in which the cover broke, no number, or the number of a page that went
//      away before answering, is dropped. It does not matter how late the browser draws or
//      stamps a frame (see "the cover's tick" below).
//   3. `await capture.stop()` (it throws if a navigation's new page never answered), then,
//      with the page still open, `const report = await capture.check()`: `report.ok` is
//      false, and the recording is to be made again, if the cover is not whole now, broke at
//      any moment (`report.broken` says when and how), a navigation is still waiting
//      (`report.waiting`), or frames were dropped for want of an answer or a number
//      (`report.lost`). `report.written` is the share of frames written.
//   4. In a `finally`, on success and on a throw: close the context, then
//      `capture.discard()` (which also stops a screencast a throw left running). A personal
//      capture is never kept, even with `{ keep: true }` (CLIP_DEBUG).
// Out of the cover's reach: a rectangle is fixed to the window, not to the page (keep the page
// from scrolling under it, or name the element instead); the blur by name does not reach
// inside a shadow root, and a dialog or popover opened inside one is not seen opening, so
// it can go above the boxes unnoticed: cover such a part with a rectangle and keep it from
// opening anything while recording. An iframe from another site is drawn on its own, apart
// from the top page's number: a name blurred inside it is checked there and a break in it
// fails the recording, but frames already written are not taken back, so cover such a part
// with a rectangle (the boxes are the top page's, and are tied to its number).
/* global window, document, MutationObserver, CSSStyleSheet */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// ── capture at 2× ────────────────────────────────────────────────────
//
// Measured 2026-11-26 (Chrome 158, Playwright 1.62), against a 2× screenshot of the same
// moment: `recordVideo` at twice the viewport with an emulated `deviceScaleFactor: 2` gets
// 1× frames padded with grey (SSIM 0.38); the screencast with the emulated scale alone is
// 1280×800 for a 1280×800 viewport. Launched with `--force-device-scale-factor=2` as well,
// the screencast's JPEG frames are the full 2560×1600 (SSIM 0.996, PSNR 48 dB at quality
// 95), while `recordVideo` at that size still loses the text to its 1 Mbps VP8 (SSIM 0.973,
// PSNR 31 dB). So the frames are taken from the screencast and kept as they come.
export const CAPTURE_SCALE = 2;
export const CAPTURE_ARGS = [`--force-device-scale-factor=${CAPTURE_SCALE}`];

// ── the cover's tick ─────────────────────────────────────────────────
//
// What a frame shows is not what the page holds at the moment the frame is stamped: the page's
// state reaches the screen through a commit, raster and a draw, the browser stamps the frame
// when it gets it, and the compositor keeps drawing the last picture it has, with fresh stamps,
// until the next one is ready. Measured 2026-11-26 (Chrome 158): on a page slow to raster (400
// shadowed, blurred words laid out again), frames stamped up to 182 ms after the page's second
// requestAnimationFrame following a change still showed the page from before it, in 22 of 24
// trials past one frame interval (idle, at most 12 ms). No wait the page can time is long
// enough, so frames are not judged by their stamps. Each says, in its own pixels, which state
// of the page it was drawn from: the cover draws a 16-bit number in the window's top-left
// corner, as eight grey squares of 8×8 device pixels (four greys, two bits each: a 12-bit
// count and a 4-bit check), above everything, and the recorder gives the page a new count
// every 100 ms. A commit carries the number and the rest of the page together, so a frame
// showing count n was drawn from the page as it was while n was shown, however late it was
// drawn or stamped. The number is read back from the JPEG itself: the first row of 8×8 luma
// blocks, Huffman-decoded only as far as the squares (no picture is decoded), and each square
// must be flat and one of the four greys, with the check right, or the frame has no number.
export const TICK_CELLS = 8;
const TICK_GREYS = [0, 85, 170, 255];
const tickCheck = (n) => ((n ^ (n >> 4) ^ (n >> 8)) & 15) ^ 10;
// The count shown for an epoch: 1-4095 in turn (0 is a page not yet given one).
export const tickOf = (epoch) => (epoch > 0 ? ((epoch - 1) % 4095) + 1 : 0);
// The grey of each square for a count.
export function tickGreys(count) {
  const value = ((count & 0xfff) << 4) | tickCheck(count & 0xfff);
  return Array.from({ length: TICK_CELLS }, (_, i) => TICK_GREYS[(value >> (14 - 2 * i)) & 3]);
}

// The count a frame shows, or null when it shows none: not a baseline JPEG, a square not flat
// or not one of the greys, or the check wrong.
export function readTick(fileOrBuffer) {
  const buf = Buffer.isBuffer(fileOrBuffer) ? fileOrBuffer : fs.readFileSync(fileOrBuffer);
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const quant = [];
  const tables = {};
  let comps = null;
  let scan = null;
  let interval = 0;
  let at = 2;
  while (!scan) {
    if (at + 4 > buf.length || buf[at] !== 0xff) return null;
    const marker = buf[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const end = at + 2 + buf.readUInt16BE(at + 2);
    const body = at + 4;
    if (end > buf.length) return null;
    if (marker === 0xdb) {
      for (let p = body; p < end; p += 1 + 64 * (buf[p] >> 4 ? 2 : 1)) quant[buf[p] & 15] = buf[p] >> 4 ? buf.readUInt16BE(p + 1) : buf[p + 1];
    } else if (marker === 0xc0 || marker === 0xc1) {
      comps = Array.from({ length: buf[body + 5] }, (_, i) => ({ id: buf[body + 6 + i * 3], h: buf[body + 7 + i * 3] >> 4, v: buf[body + 7 + i * 3] & 15, tq: buf[body + 8 + i * 3] }));
    } else if (marker >= 0xc2 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return null; // progressive, lossless or arithmetic: not what Chrome sends
    } else if (marker === 0xc4) {
      for (let p = body; p < end; ) {
        const counts = buf.subarray(p + 1, p + 17);
        const total = counts.reduce((sum, n) => sum + n, 0);
        // The canonical codes, as the JPEG standard builds them (F.2.2.3).
        const max = new Int32Array(17).fill(-1);
        const first = new Int32Array(17);
        const start = new Int32Array(17);
        for (let len = 1, code = 0, k = 0; len <= 16; len += 1, code <<= 1) {
          start[len] = k;
          first[len] = code;
          code += counts[len - 1];
          k += counts[len - 1];
          if (counts[len - 1]) max[len] = code - 1;
        }
        tables[buf[p]] = { max, first, start, values: buf.subarray(p + 17, p + 17 + total) };
        p += 17 + total;
      }
    } else if (marker === 0xdd) {
      interval = buf.readUInt16BE(body);
    } else if (marker === 0xda) {
      scan = Array.from({ length: buf[body] }, (_, i) => ({ id: buf[body + 1 + i * 2], dc: tables[buf[body + 2 + i * 2] >> 4], ac: tables[0x10 | (buf[body + 2 + i * 2] & 15)] }));
    }
    at = end;
  }
  // The scan's components, in the scan's order, each with its sampling from the frame header;
  // the first is luma. One scan with all of them: what a baseline JPEG from Chrome is.
  if (!comps || scan.length !== comps.length) return null;
  const parts = scan.map((s) => ({ ...comps.find((c) => c.id === s.id), dc: s.dc, ac: s.ac }));
  if (parts.some((c) => c.h == null || !c.dc || !c.ac) || parts[0].id !== comps[0].id || quant[parts[0].tq] == null) return null;
  const across = Math.max(...parts.map((c) => c.h)) * 8;
  const mcus = Math.ceil((TICK_CELLS * 8) / across);
  if (interval && interval < mcus) return null;
  let pos = at;
  let byte = 0;
  let left = 0;
  const bit = () => {
    if (!left) {
      if (pos >= buf.length) throw new Error('short');
      byte = buf[pos++];
      if (byte === 0xff) {
        if (buf[pos] !== 0) throw new Error('marker');
        pos += 1;
      }
      left = 8;
    }
    left -= 1;
    return (byte >> left) & 1;
  };
  const bits = (n) => {
    let v = 0;
    for (let i = 0; i < n; i += 1) v = (v << 1) | bit();
    return n && v < 1 << (n - 1) ? v - (1 << n) + 1 : v;
  };
  const symbol = (t) => {
    for (let len = 1, code = bit(); len <= 16; len += 1, code = (code << 1) | bit()) {
      if (t.max[len] >= 0 && code <= t.max[len]) return t.values[t.start[len] + code - t.first[len]];
    }
    throw new Error('code');
  };
  const dc = parts.map(() => 0);
  const cells = [];
  try {
    for (let mcu = 0; mcu < mcus; mcu += 1) {
      parts.forEach((c, ci) => {
        for (let by = 0; by < c.v; by += 1) {
          for (let bx = 0; bx < c.h; bx += 1) {
            dc[ci] += bits(symbol(c.dc));
            let flat = true;
            for (let k = 1; k < 64; k += 1) {
              const rs = symbol(c.ac);
              if (!(rs & 15)) {
                if (rs >> 4 !== 15) break;
                k += 15;
                continue;
              }
              k += rs >> 4;
              bits(rs & 15);
              flat = false;
            }
            // A luma block of the top row: its mean grey from its DC (8 × (mean - 128)).
            if (ci === 0 && by === 0) cells.push({ x: (mcu * c.h + bx) * 8, grey: (dc[0] * quant[c.tq]) / 8 + 128, flat });
          }
        }
      });
    }
  } catch {
    return null;
  }
  let value = 0;
  for (let i = 0; i < TICK_CELLS; i += 1) {
    const cell = cells.find((c) => c.x === i * 8);
    if (!cell?.flat) return null;
    const level = Math.round(cell.grey / 85);
    if (level < 0 || level > 3 || Math.abs(cell.grey - TICK_GREYS[level]) > 24) return null;
    value = (value << 2) | level;
  }
  return (value & 15) === tickCheck(value >> 4) ? value >> 4 : null;
}

// ── the tick, painted out ────────────────────────────────────────────
//
// No clip or poster may show the tick, whatever box the camera takes (the whole window
// included), so before anything is cut from frames that carry it, their corner is painted
// over with the pixels just below it: the row of JPEG blocks the tick sits in (16 pixels
// tall, as its greys reach into the colour of the whole row), as far across as the tick
// goes, covered with the 16 rows under it. It is one rule for encodePaced and posterFrom:
// frames carry the tick when the caller says they are personal, or when the first of them
// reads as carrying one (readTick), so a caller that forgot to say is safe too; a frame of a
// clip that is not personal carries none, and is left as it was.
export const TICK_STRIP = { width: TICK_CELLS * 8, height: 16 };
const UNTICK = `split=2[tick_page][tick_below];[tick_below]crop=${TICK_STRIP.width}:${TICK_STRIP.height}:0:${TICK_STRIP.height}[tick_patch];[tick_page][tick_patch]overlay=0:0`;
const carriesTick = (file) => {
  try {
    return !!file && readTick(file) != null;
  } catch {
    return false;
  }
};
// The first frame an ffconcat list (writeConcat) names.
const firstListed = (list) => {
  const line = /^file '((?:[^']|'\\'')*)'$/m.exec(fs.readFileSync(list, 'utf8'));
  return line ? line[1].replace(/'\\''/g, "'") : null;
};

// The cover, as a script run in a document, before the page's own scripts: a style sheet that
// blurs the named elements wherever they are (a dialog included), the rectangles as blurred
// boxes in the top layer, and the tick above them. Run as an init script it starts before the
// document has even its <html> (measured: no documentElement yet), so the style is an
// adopted sheet, which a document takes at once, and the boxes go into <html> the moment the
// parser makes it, before anything is painted. A dialog or a popover shown later goes into the
// top layer above the boxes, so the boxes are shown again as it opens (in a microtask, before
// the browser paints), told by events heard on the window, capturing, before any listener of
// the page's own (this script runs first), so a page cannot keep them from it.
//
// Each box's look is pinned on the element itself: `all: initial !important` and then each
// property it needs, so no rule of the page reaches any property of it (an inline !important
// wins over every rule; a property nobody thought of, like a mask, is reset too). It also
// watches itself: on each animation frame, every change to the document, every popover and
// dialog, and every 50 ms, it reads what the browser has worked out (computed style) to tell
// whether the cover holds: each box's whole computed style and place against those it had when
// it was put, each named element's filter, the sheet, the top layer. Anything wrong breaks
// the epoch (the count shown) it happens in, and is put right at once, so the next epoch,
// whose number the browser draws with the repair, starts whole.
//
// `vouch({ epoch, greys, known })` closes the epoch shown with one more check, keeps its
// verdict, shows the next one, and answers with every verdict the recorder has not had
// (`known` is the last it has): an answer lost on its way is given again with the next one.
// A page going away closes its epoch too and sends the verdicts through the binding.
const COVER = ({ blur, rects, radius, zero }) => {
  const w = /** @type {any} */ (window);
  if (Object.getOwnPropertyDescriptor(w, '__clipCover')) return;
  // Taken before the page's own scripts run, so a page that replaces them changes nothing here.
  const now = Date.now.bind(Date);
  const computed = w.getComputedStyle.bind(w);
  const frame = w.requestAnimationFrame.bind(w);
  const later = w.setInterval.bind(w);
  // Each break is told to the recorder as it is found, through a binding coverPage set up, so
  // it is known even if the document is gone before it is next asked.
  const binding = typeof w.__clipCoverReport === 'function' ? w.__clipCoverReport : null;
  const send = (message) => {
    try {
      binding?.(message)?.catch?.(() => {});
    } catch {
      /* the binding is the recorder's; a page that broke it is still caught when next asked */
    }
  };
  const top = w.top === w;
  const doc = `${now().toString(36)}.${Math.random().toString(36).slice(2, 7)}`;
  const want = `blur(${radius}px)`;
  // Named elements, and a dialog or popover inside one, which leaves its filter behind.
  const named = blur.length ? `${blur.join(',')},:is(${blur.join(',')}) :is(dialog,[popover])` : '';
  const sheet = new CSSStyleSheet();
  if (named) sheet.replaceSync(`${named}{filter:${want}!important}`);
  const text = () => [...sheet.cssRules].map((r) => r.cssText).join('\n');
  const rules = text();
  const adopt = () => {
    if (!named) return;
    if (text() !== rules) sheet.replaceSync(rules);
    if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  };
  adopt();
  /** @type {HTMLElement[]} */
  const boxes = [];
  /** @type {HTMLElement | null} */
  let tick = null;
  let greys = zero;
  let under = new Set();
  let ready = false;
  // The watcher on the document; what the cover itself changes is taken off it, or a fault
  // that cannot be put right would set it going again and again.
  /** @type {MutationObserver | null} */
  let watcher = null;
  const ours = (el) => el === tick || boxes.includes(/** @type {any} */ (el));
  const topLayer = () => [...document.querySelectorAll('dialog:modal, :popover-open, :fullscreen')].filter((el) => !ours(el));
  const pin = (div, look) => {
    div.style.cssText = '';
    div.style.setProperty('all', 'initial', 'important');
    for (const [name, value] of Object.entries(look)) div.style.setProperty(name, value, 'important');
  };
  // `all` leaves out direction and unicode-bidi, and a page's color-scheme reaches the system
  // colours of `initial`: pinned too, so the page's settings change nothing in a box.
  const fixed = { position: 'fixed', display: 'block', 'pointer-events': 'none', direction: 'ltr', 'unicode-bidi': 'normal', 'color-scheme': 'light' };
  const boxLook = (box) => ({ ...fixed, left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px`, 'background-color': 'rgb(128 128 128 / .35)', 'backdrop-filter': want });
  // The tick: one square of 8×8 device pixels and seven more as its shadows, flat greys.
  const tickLook = () => {
    const side = 8 / (w.devicePixelRatio || 1);
    const grey = (g) => `rgb(${g},${g},${g})`;
    return { ...fixed, left: '0px', top: '0px', width: `${side}px`, height: `${side}px`, 'background-color': grey(greys[0]), 'box-shadow': greys.slice(1).map((g, i) => `${(i + 1) * side}px 0 0 0 ${grey(g)}`).join(',') };
  };
  // The class is only a name to find them by: their look is all inline.
  const make = (look, name) => {
    const div = document.createElement('div');
    div.className = name;
    div.setAttribute('popover', 'manual');
    pin(div, look);
    return div;
  };
  // A box's whole computed style, but for what follows the window's size (the insets of its
  // far sides) and the page's own custom properties, which are inherited and harmless.
  const shape = (el) => {
    const cs = computed(el);
    let out = '';
    for (let i = 0; i < cs.length; i += 1) {
      const name = cs[i];
      if (name.startsWith('--') || name === 'right' || name === 'bottom' || name.startsWith('inset-')) continue;
      out += `${name}:${cs.getPropertyValue(name)};`;
    }
    return out;
  };
  const shapes = [];
  const raise = () => {
    for (const div of [...boxes, tick]) {
      if (!div) continue;
      if (div.matches(':popover-open')) div.hidePopover();
      if (div.isConnected) div.showPopover();
    }
    under = new Set(topLayer());
  };
  const filterAnimation = (a) => a.transitionProperty === 'filter' || (a.effect?.getKeyframes?.() || []).some((k) => 'filter' in k);
  // What is wrong with the cover now, if anything, read from what the browser draws.
  const faults = () => {
    const out = [];
    if (named) {
      if (!document.adoptedStyleSheets.includes(sheet)) out.push('the blur sheet was dropped');
      else if (text() !== rules) out.push('the blur sheet was changed');
      if (document.documentElement && [...document.querySelectorAll(named)].some((el) => !ours(el) && computed(el).filter !== want)) out.push('an element named to blur is not blurred');
    }
    if (!top) return out;
    rects.forEach((box, i) => {
      const div = boxes[i];
      if (!div?.isConnected) return out.push('a box was removed');
      if (!div.matches(':popover-open')) return out.push('a box was closed');
      if (shape(div) !== shapes[i] || !div.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) out.push('a box is hidden or changed by the page');
      if (div.getAnimations().length) out.push('a box is animated by the page');
      const r = div.getBoundingClientRect();
      if (Math.abs(r.left - box.x) > 0.5 || Math.abs(r.top - box.y) > 0.5 || Math.abs(r.width - box.width) > 0.5 || Math.abs(r.height - box.height) > 0.5) out.push('a box was moved or resized');
    });
    if (!tick?.isConnected || !tick.matches(':popover-open')) out.push('the tick was removed or closed');
    if (!topLayer().every((el) => under.has(el))) out.push('something went above the boxes');
    return [...new Set(out)];
  };
  // Put back what can be put back: the sheet, each named element's blur, each box and the
  // tick, and them on top.
  const restore = () => {
    adopt();
    if (named && document.documentElement) {
      for (const el of document.querySelectorAll(named)) {
        if (ours(el) || computed(el).filter === want) continue;
        for (const a of el.getAnimations()) if (filterAnimation(a)) a.cancel();
        /** @type {HTMLElement} */ (el).style.setProperty('filter', want, 'important');
      }
    }
    if (!top || !document.documentElement) return;
    rects.forEach((box, i) => {
      boxes[i] ||= make(boxLook(box), 'clip-cover-box');
      if (!boxes[i].isConnected) document.documentElement.append(boxes[i]);
      for (const a of boxes[i].getAnimations()) a.cancel();
      pin(boxes[i], boxLook(box));
    });
    tick ||= make(tickLook(), 'clip-cover-tick');
    if (!tick.isConnected) document.documentElement.append(tick);
    for (const a of tick.getAnimations()) a.cancel();
    pin(tick, tickLook());
    raise();
    watcher?.takeRecords();
  };
  // The epoch shown (0: none given yet), what broke in it, and the verdicts not yet had.
  let epoch = 0;
  let opened = now();
  let broke = null;
  let clean = now();
  const verdicts = [];
  const look = () => {
    if (!ready) return;
    const found = faults();
    if (!found.length) {
      clean = now();
      return;
    }
    const at = now();
    const fresh = !broke || found.some((reason) => !broke.reasons.has(reason));
    broke ||= { at, reasons: new Set() };
    for (const reason of found) broke.reasons.add(reason);
    if (fresh) send({ doc, top, epoch, at, since: clean, reasons: found });
    restore();
  };
  // Close the epoch shown with one more check, and show `next` (with its greys).
  const turn = (next, shades) => {
    look();
    if (epoch) verdicts.push(broke ? { epoch, held: false, from: opened, to: now(), at: broke.at, reasons: [...broke.reasons] } : { epoch, held: true, from: opened, to: now() });
    if (verdicts.length > 64) verdicts.splice(0, verdicts.length - 64);
    broke = null;
    epoch = next;
    greys = shades;
    opened = now();
    if (tick) pin(tick, tickLook());
    watcher?.takeRecords();
  };
  const vouch = ({ epoch: next, greys: shades, known }) => {
    if (!ready) return { ready: false, doc };
    turn(next, shades);
    for (let i = verdicts.length - 1; i >= 0; i -= 1) if (verdicts[i].epoch <= known) verdicts.splice(i, 1);
    return { ready: true, doc, verdicts: verdicts.map((v) => ({ ...v })) };
  };
  Object.defineProperty(w, '__clipCover', { value: Object.freeze({ vouch, faults: () => (ready ? faults() : ['the cover is not in the page yet']) }), writable: false, configurable: false });
  let queued = false;
  const soon = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      look();
    });
  };
  const opening = (event) => {
    if (!ready || /** @type {any} */ (event).newState !== 'open' || ours(event.target)) return;
    queueMicrotask(() => {
      raise();
      look();
    });
  };
  w.addEventListener('beforetoggle', opening, true);
  w.addEventListener('toggle', opening, true);
  w.addEventListener(
    'fullscreenchange',
    () => {
      if (!ready) return;
      raise();
      look();
    },
    true,
  );
  // The page is about to go. Measured (Chrome 158): from the moment a navigation is under way
  // the old page runs nothing the recorder sends (it is held, and run in the new page once it
  // has come), and a binding called from pagehide never arrives; one called from beforeunload
  // does. So the epoch shown is closed here, its verdicts go by the binding, and the tick goes
  // to 0: what the page draws from now until the next page answers can be confirmed by no
  // check after it, so it is never written (the navigation's own frames). pagehide does the
  // same, for a navigation that had no beforeunload.
  const going = () => {
    if (!ready || !top) return;
    turn(0, zero);
    send({ doc, top, verdicts: verdicts.map((v) => ({ ...v })) });
  };
  w.addEventListener('beforeunload', going, true);
  w.addEventListener('pagehide', going, true);
  const place = () => {
    const root = document.documentElement;
    if (top) {
      for (const box of rects) {
        const div = make(boxLook(box), 'clip-cover-box');
        root.append(div);
        boxes.push(div);
      }
      tick = make(tickLook(), 'clip-cover-tick');
      root.append(tick);
      for (const div of [...boxes, tick]) div.showPopover();
      for (const div of boxes) shapes.push(shape(div));
      under = new Set(topLayer());
    }
    ready = true;
    watcher = new MutationObserver((records) => {
      if (records.some((r) => r.type === 'attributes' && /** @type {Element} */ (r.target).localName === 'dialog' && /** @type {Element} */ (r.target).hasAttribute('open'))) raise();
      soon();
    });
    watcher.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    const each = () => {
      look();
      frame(each);
    };
    frame(each);
    later(look, 50);
    send({ doc, top, hello: true });
  };
  if (document.documentElement) place();
  else {
    new MutationObserver((_, watch) => {
      if (!document.documentElement) return;
      watch.disconnect();
      place();
    }).observe(document, { childList: true });
  }
};

// Blur what a page shows of a person, in the page, before any frame of it is kept: the
// elements `blur` names (CSS selectors) and fixed rectangles `rects` (CSS pixels of the
// window) for what has no handle. In this document now, and in every document the page
// loads after it; resolves once the browser has drawn it, to the cover startCapture asks for.
// One cover per page, with every selector and rectangle the recording needs: a second call is
// refused, since each new document runs the first cover's script first and would ignore it.
const covered = new WeakSet();
export async function coverPage(page, { blur = [], rects = [], radius = 18 } = {}) {
  if (!blur.length && !rects.length) throw new Error('Nothing to cover: name the elements to blur, or the rectangles.');
  if (covered.has(page)) throw new Error('This page is already covered: one cover per page, so pass every selector and rectangle the recording needs to one coverPage call.');
  covered.add(page);
  const args = { blur, rects, radius, zero: tickGreys(0) };
  const reports = [];
  const listeners = new Set();
  await page.exposeFunction('__clipCoverReport', (report) => {
    reports.push(report);
    for (const fn of listeners) fn(report);
  });
  await page.addInitScript(COVER, args);
  await page.evaluate(COVER, args);
  await page.evaluate(() => new Promise((done) => window.requestAnimationFrame(() => window.requestAnimationFrame(done))));
  return { at: Date.now(), blur, rects, reports, listeners, counter: { given: 0 } };
}

// Start keeping every frame the page draws, as JPEG files with the time each was drawn.
// The browser must be launched with CAPTURE_ARGS and the context given
// `deviceScaleFactor: CAPTURE_SCALE`. `stop()` resolves to the frames once all are written.
// A frame of another size is dropped, and counted by its size: a clipped `page.screenshot`
// sends a few of its own through the screencast, and a window drawn at another scale (Windows
// display scaling, a browser launched without CAPTURE_ARGS) sends nothing else.
//
// `personal: true` needs the `cover` coverPage returned (see the top of this file), and then
// no frame reaches the disk until the page has closed the epoch its tick shows as held:
// frames wait in memory, the page is given a new epoch every 100 ms (and at once when a new
// document's cover starts), and a frame is written when its epoch's verdict says the cover
// held, or dropped when it says the cover broke, when a break in it was told through the
// binding, when it shows no tick or a page's first tick (0), or when its page went away
// before answering for it (a later epoch has been answered and it has not). The verdicts are
// kept, so a frame that arrives after its epoch was answered is judged by that answer. At most
// `holdFrames` wait (a frame is about half a megabyte): past that the oldest is dropped, and
// counted. `askMs` is how often the page is given a new epoch.
export async function startCapture(page, { width, height, quality = 92, personal = false, cover = null, dir = null, holdFrames = 240, askMs = 100 }) {
  if (personal && !(cover?.at > 0)) {
    throw new Error('This page shows personal data: cover it first (coverPage), then start the capture, so that no unblurred frame is ever written.');
  }
  const folder = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'clip-frames-'));
  const frames = [];
  const writes = [];
  const dropped = {};
  const lost = { unvouched: 0, broken: 0, overflow: 0, unconfirmed: 0, unmarked: 0 };
  // Each frame not written, by its stamp and why (a number and a word: no picture is kept).
  const losses = [];
  const lose = (frame, why) => {
    lost[why] += 1;
    losses.push({ t: frame.t, why });
  };
  let early = 0;
  let seen = 0;
  const started = Date.now();
  let running = true;
  let finished = false;
  const write = (frame) => {
    const file = path.join(folder, `${String(frames.length).padStart(6, '0')}.jpg`);
    frames.push({ file, t: frame.t });
    writes.push(fs.promises.writeFile(file, frame.data));
  };
  // The epochs: the last given (counted on the cover, so a second capture of the page goes on
  // from the first one's count), which epoch each count was last given to, the verdicts, the
  // highest epoch answered for, and those a break was told in before their answer.
  const counter = cover?.counter || { given: 0 };
  const first = counter.given;
  const byCount = new Map();
  const verdicts = new Map();
  let answered = first;
  const bad = new Set();
  const broken = [];
  const pending = [];
  const settle = () => {
    if (finished) return;
    for (let i = 0; i < pending.length; ) {
      const frame = pending[i];
      const verdict = verdicts.get(frame.epoch);
      if (bad.has(frame.epoch) || verdict?.held === false) lose(frame, 'broken');
      else if (verdict) write(frame);
      else if (frame.epoch <= answered) lose(frame, 'unvouched');
      else {
        i += 1;
        continue;
      }
      pending.splice(i, 1);
    }
  };
  const record = (list) => {
    for (const v of list || []) {
      if (!(v?.epoch > 0) || verdicts.has(v.epoch)) continue;
      verdicts.set(v.epoch, v);
      answered = Math.max(answered, v.epoch);
      if (!v.held) broken.push({ from: v.from, to: v.to, at: v.at, reasons: v.reasons });
    }
  };
  // A personal page's navigations, for the report: from the moment one starts until the
  // current document answers an ask made after it landed.
  const gaps = [];
  let gap = null;
  const main = () => page.mainFrame();
  const land = () => {
    if (gap && !gap.landed) gap.landed = counter.given;
  };
  const listeners = personal
    ? {
        request: (req) => {
          if (req.isNavigationRequest() && req.frame() === main() && !gap) gaps.push((gap = { from: Date.now(), to: null, landed: 0 }));
        },
        requestfailed: (req) => {
          if (req.isNavigationRequest() && req.frame() === main()) land();
        },
        framenavigated: (frame) => {
          if (frame !== main()) return;
          if (!gap) gaps.push((gap = { from: Date.now(), to: null, landed: 0 }));
          land();
        },
      }
    : {};
  for (const [name, fn] of Object.entries(listeners)) page.on(name, fn);
  // The page's answer, or none after a second (a page whose script never lets go never
  // answers): the ask is then free to go again, and an answer that comes later is still read.
  const answer = (fn, arg) => Promise.race([page.evaluate(fn, arg).catch(() => null), new Promise((done) => setTimeout(() => done(null), 1000))]);
  let asking = null;
  let again = false;
  const ask = () => {
    if (asking) {
      again = true;
      return asking;
    }
    const epoch = (counter.given += 1);
    byCount.set(tickOf(epoch), epoch);
    const reply = page
      .evaluate((a) => /** @type {any} */ (window).__clipCover?.vouch(a) ?? { ready: false }, { epoch, greys: tickGreys(tickOf(epoch)), known: answered })
      .then(
        (a) => {
          if (!a?.ready) return;
          record(a.verdicts);
          if (gap?.landed && epoch > gap.landed) {
            gap.to = Date.now();
            gap = null;
          }
          settle();
        },
        () => {},
      );
    asking = Promise.race([reply, new Promise((done) => setTimeout(done, 1000))]).finally(() => {
      asking = null;
      if (again && running) {
        again = false;
        ask();
      }
    });
    return asking;
  };
  // What the page tells as it happens: a new document's cover (asked at once), a page going
  // away (its last verdicts), a break (its epoch's frames are dropped now; one in an iframe
  // or before an epoch was given drops every epoch not yet answered, and those whose time it
  // falls in).
  const told = (report) => {
    if (finished || !report) return;
    if (report.hello && report.top && running) ask();
    record(report.verdicts);
    if (report.reasons) {
      if (report.top && report.epoch > 0) bad.add(report.epoch);
      else {
        for (let e = Math.max(answered, first) + 1; e <= counter.given; e += 1) bad.add(e);
        for (const [e, v] of verdicts) if (v.to >= report.since) bad.add(e);
      }
    }
    settle();
  };
  // A throw before the capture is handed back (the screencast refusing to start, a page closed
  // under it) leaves nothing behind: no one could discard it.
  let timer = null;
  try {
    if (personal) {
      cover.listeners?.add(told);
      // The first epoch, drawn before the first frame is taken, so the recording starts with it.
      await ask();
      await answer(() => new Promise((done) => window.requestAnimationFrame(() => window.requestAnimationFrame(done))));
    }
    timer = personal && Number.isFinite(askMs) ? setInterval(ask, askMs) : null;
    await page.screencast.start({
      size: { width, height },
      quality,
      onFrame: ({ data, timestamp }) => {
        if (cover && timestamp < cover.at) {
          early += 1;
          return;
        }
        const drawn = jpegSize(data);
        if (drawn && (drawn.width !== width || drawn.height !== height)) {
          const size = `${drawn.width}×${drawn.height}`;
          dropped[size] = (dropped[size] || 0) + 1;
          return;
        }
        if (!personal) return write({ t: timestamp, data });
        if (finished) return;
        seen += 1;
        const count = readTick(data);
        if (count === 0) lose({ t: timestamp }, 'unvouched');
        else if (count === null || !byCount.has(count)) lose({ t: timestamp }, 'unmarked');
        else {
          pending.push({ t: timestamp, data, epoch: byCount.get(count) });
          if (pending.length > holdFrames) lose(pending.shift(), 'overflow');
          settle();
        }
      },
    });
  } catch (err) {
    running = false;
    finished = true;
    clearInterval(timer);
    cover?.listeners?.delete(told);
    for (const [name, fn] of Object.entries(listeners)) page.off(name, fn);
    fs.rmSync(folder, { recursive: true, force: true });
    throw err;
  }
  const halt = async () => {
    if (!running) return;
    running = false;
    clearInterval(timer);
    cover?.listeners?.delete(told);
    for (const [name, fn] of Object.entries(listeners)) page.off(name, fn);
    await page.screencast.stop();
  };
  return {
    dir: folder,
    personal,
    dropped,
    async stop() {
      await halt();
      if (personal) {
        // The last frames show the epoch still open: one more answer closes it. A navigation
        // just begun is given two seconds to land and answer; then nothing unanswered is kept.
        await asking;
        await ask();
        for (const until = Date.now() + 2000; (gap || pending.length) && Date.now() < until; ) {
          await new Promise((r) => setTimeout(r, 100));
          await ask();
        }
        finished = true;
        for (const frame of pending.splice(0)) lose(frame, 'unconfirmed');
      }
      await Promise.all(writes);
      frames.sort((a, b) => a.t - b.t);
      if (personal && gap) {
        throw new Error('A navigation was never answered for its cover: the new page did not vouch for it (it may be stuck, or out of reach of the cover), so every frame since the navigation began was dropped. The recording is to be made again.');
      }
      const odd = Object.entries(dropped);
      if (!frames.length && odd.length) {
        throw new Error(`Every frame was dropped: ${odd.map(([size, n]) => `${n} at ${size}`).join(', ')}, none at ${width}×${height}. The window is drawn at another scale: Windows display scaling, or a browser launched without CAPTURE_ARGS.`);
      }
      if (personal && !frames.length && lost.unmarked) {
        throw new Error(`No frame showed the cover's tick (${lost.unmarked} read without one): it is read from the top-left 64×8 pixels of each frame, so capture at the window's own device pixels (CAPTURE_ARGS, deviceScaleFactor CAPTURE_SCALE, width and height that times the viewport), and keep nothing of the page over that corner.`);
      }
      return frames;
    },
    // What was written and what was not, and, for a personal page, whether the cover held:
    // run it after stop(), before the page is closed. `ok` is false if the cover is not whole
    // in the current document now, if it broke at any moment of the recording (`broken`
    // says when and how; no frame of it was written), if a navigation is still waiting for
    // its new page to answer (`waiting`), or if frames were dropped for want of an answer or
    // of a tick. `written` is the share of the frames drawn that were written; `losses` gives
    // each frame not written by its stamp and why, and `gaps` each navigation's window.
    async check() {
      const now = cover ? ((await answer(() => /** @type {any} */ (window).__clipCover?.faults() ?? ['no cover in this document'])) ?? ['the page did not answer']) : [];
      // The breaks the page told as it found them, with those its answers gave: one told by
      // a document that was gone before it could answer is here too.
      const heard = (cover?.reports || []).filter((r) => r.reasons && r.at >= started && !broken.some((b) => r.at >= b.from && r.at <= b.to));
      const all = [...broken.map((b) => ({ ...b })), ...heard.map((r) => ({ from: r.since ?? r.at, to: r.at, at: r.at, reasons: [...r.reasons] }))].sort((a, b) => a.at - b.at);
      const ok = !personal || (now.length === 0 && all.length === 0 && !gap && lost.overflow === 0 && lost.unconfirmed === 0 && lost.unmarked === 0);
      const written = personal ? (seen ? frames.length / seen : 0) : 1;
      return { frames: frames.length, written: Number(written.toFixed(4)), early, dropped: { ...dropped }, lost: { ...lost }, losses: losses.map((l) => ({ ...l })), epochs: counter.given - first, navigations: gaps.length, gaps: gaps.map((g) => ({ from: g.from, to: g.to })), waiting: !!gap, covered: now.length === 0, faults: now, broken: all, ok };
    },
    // Stop the screencast if a throw left it running, and delete the frames. `keep` (for
    // CLIP_DEBUG) is refused for a personal capture.
    async discard({ keep = false } = {}) {
      await halt().catch(() => {});
      finished = true;
      await Promise.allSettled(writes);
      if (keep && !personal) return false;
      fs.rmSync(folder, { recursive: true, force: true });
      return true;
    },
  };
}

// The frames between `from` and `to` (the frames' own clock, ms) as an ffconcat list,
// timed as they were drawn, so the encoder reads them as one recording that starts at 0.
// The frame showing at `from` opens it, so the first moment is never blank.
export function writeConcat(frames, from, to, file) {
  const kept = frames.filter((f) => f.t >= from && f.t <= to);
  const before = frames.filter((f) => f.t < from).at(-1);
  if (before) kept.unshift({ ...before, t: from });
  if (!kept.length) throw new Error('No frames were drawn while the scene ran.');
  const quote = (p) => `'${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
  const lines = ['ffconcat version 1.0'];
  kept.forEach((f, i) => {
    const next = kept[i + 1]?.t ?? to;
    lines.push(`file ${quote(f.file)}`, `duration ${(Math.max(next - f.t, 1) / 1000).toFixed(6)}`);
  });
  // The concat reader ignores the last duration unless the last file is listed again.
  lines.push(`file ${quote(kept.at(-1).file)}`);
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

// The poster: the frame showing at `t` (the frames' clock), cut to `rect` (the frames'
// pixels), so it is the clip's own picture; scaled to `size` when the clip's box was bigger
// than the clip (encodePaced's `size`), so the still frame is the clip's size too. A frame
// of a personal recording (`personal`, or one that carries the tick) has the tick painted out.
export function posterFrom(frames, t, rect, outJpg, { ffmpeg = findFfmpeg(), quality = 2, size = null, personal = false } = {}) {
  const frame = frames.filter((f) => f.t <= t).at(-1) || frames[0];
  if (!frame) throw new Error('No frame to take the poster from.');
  const scale = size && (size.width !== rect.width || size.height !== rect.height) ? `,scale=${size.width}:${size.height}:flags=lanczos` : '';
  const untick = personal || carriesTick(frame.file) ? `${UNTICK},` : '';
  const graph = `[0:v]${untick}crop=${rect.width}:${rect.height}:${rect.x}:${rect.y}${scale}[poster]`;
  const run = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', frame.file, '-filter_complex', graph, '-map', '[poster]', '-q:v', String(quality), path.resolve(outJpg)], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`ffmpeg could not make the poster: ${String(run.stderr).slice(-400)}`);
  return outJpg;
}

// ── pacing ───────────────────────────────────────────────────────────
//
// `events` in any order; the first and last mark where the recording starts and ends.
// A `key` event may carry `ms`, for a moment that lasts, and its own `before` and `after`
// beats (ms) in place of keyHoldMs: a result that appears after a wait needs little before
// it and a beat after it to be read; a press needs the pointer's arrival before it.
// Returns segments end to end, `{ from, to, speed, kind }` in recording ms; `kind` says
// what each is ('key', 'ramp', 'fast' or 'cut'), so the mark can say the speed the clip
// runs at rather than one a ramp passes through. A dull run that is short plays at 1× and
// is marked 'key' too.
//
// Beyond the four the brief names: `rampMs` (recording time each join takes, in
// `rampSteps` equal steps; 320 ms is about 140 ms on screen) and `minFastMs` (the least
// time a sped-up stretch is on screen; a dull run shorter than that once paced plays at 1×).
export function pacedSegments(events, { keyHoldMs = 600, fast = 4, maxPauseMs = 1500, cutPauseToMs = 300, rampMs = 320, rampSteps = 4, minFastMs = 800 } = {}) {
  const list = [...events].sort((a, b) => a.t - b.t);
  if (list.length < 2) return [];
  const start = list[0].t;
  const end = list.at(-1).t;
  if (!(end > start)) return [];

  // The key moments, each with its beat, merged where they touch.
  const keys = [];
  for (const e of list) {
    if (e.kind !== 'key') continue;
    const from = Math.max(start, e.t - (e.before ?? keyHoldMs));
    const to = Math.min(end, e.t + (e.ms || 0) + (e.after ?? keyHoldMs));
    const last = keys.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else keys.push({ from, to });
  }

  // Long waits: an `idle` stretch, up to the next event, longer than maxPauseMs.
  const pauses = [];
  list.forEach((e, i) => {
    if (e.kind !== 'idle' || i === list.length - 1) return;
    const span = { from: e.t, to: list[i + 1].t };
    const last = pauses.at(-1);
    if (last && last.to === span.from) last.to = span.to;
    else pauses.push(span);
  });

  // Everything between the beats, split around the long waits.
  const pieces = [];
  let cursor = start;
  const between = (from, to) => {
    let at = from;
    for (const p of pauses) {
      const a = Math.max(p.from, from);
      const b = Math.min(p.to, to);
      if (b - a <= maxPauseMs) continue;
      if (a > at) pieces.push({ kind: 'fast', from: at, to: a });
      pieces.push({ kind: 'pause', from: a, to: b });
      at = b;
    }
    if (to > at) pieces.push({ kind: 'fast', from: at, to });
  };
  for (const k of keys) {
    if (k.from > cursor) between(cursor, k.from);
    pieces.push({ kind: 'key', from: k.from, to: k.to });
    cursor = k.to;
  }
  if (end > cursor) between(cursor, end);

  // How long a dull run (fast pieces and cut waits between two beats) is on screen once
  // paced; one that would show for less than minFastMs plays as it was, at 1×.
  const steps = (n) => Array.from({ length: n }, (_, i) => 1 + ((fast - 1) * (i + 1)) / (n + 1));
  const rampsOf = (p, i) => {
    const rampIn = pieces[i - 1]?.kind === 'key';
    const rampOut = pieces[i + 1]?.kind === 'key';
    const room = (p.to - p.from) / ((rampIn ? 1 : 0) + (rampOut ? 1 : 0) || 1);
    return { rampIn, rampOut, ramp: Math.min(rampMs, room) };
  };
  const onScreen = (p, i) => {
    if (p.kind === 'pause') return cutPauseToMs;
    const { rampIn, rampOut, ramp } = rampsOf(p, i);
    const ramps = (rampIn ? 1 : 0) + (rampOut ? 1 : 0);
    const rampTime = steps(rampSteps).reduce((sum, speed) => sum + ramp / rampSteps / speed, 0) * ramps;
    return rampTime + (p.to - p.from - ramp * ramps) / fast;
  };
  for (let i = 0; i < pieces.length; ) {
    if (pieces[i].kind === 'key') {
      i += 1;
      continue;
    }
    let j = i;
    let shown = 0;
    let hasFast = false;
    while (j < pieces.length && pieces[j].kind !== 'key') {
      shown += onScreen(pieces[j], j);
      hasFast ||= pieces[j].kind === 'fast';
      j += 1;
    }
    if (hasFast && shown < minFastMs) for (let k = i; k < j; k += 1) if (pieces[k].kind === 'fast') pieces[k].kind = 'key';
    i = j;
  }

  const out = [];
  const push = (from, to, speed, kind) => {
    if (to <= from) return;
    const last = out.at(-1);
    if (last && last.speed === speed && last.kind === kind && last.to === from) last.to = to;
    else out.push({ from, to, speed, kind });
  };
  pieces.forEach((p, i) => {
    if (p.kind === 'key') return push(p.from, p.to, 1, 'key');
    if (p.kind === 'pause') return push(p.from, p.to, (p.to - p.from) / cutPauseToMs, 'cut');
    // A ramp only where it meets 1×: a still pause shows no change of speed.
    const { rampIn, rampOut, ramp } = rampsOf(p, i);
    const step = ramp / rampSteps;
    let at = p.from;
    if (rampIn) {
      for (const speed of steps(rampSteps)) push(at, (at += step), speed, 'ramp');
    }
    const until = rampOut ? p.to - ramp : p.to;
    push(at, until, fast, 'fast');
    at = Math.max(at, until);
    if (rampOut) {
      for (const speed of steps(rampSteps).reverse()) push(at, (at = Math.min(p.to, at + step)), speed, 'ramp');
    }
  });
  // Floating steps can leave the last edge a hair short of the end.
  if (out.length) out.at(-1).to = end;
  return out;
}

// How long the paced clip lasts, in ms.
export const outputMs = (segments) => segments.reduce((sum, s) => sum + (s.to - s.from) / s.speed, 0);

// Where a moment of the recording (ms) lands in the paced clip (ms).
export function toOutputMs(segments, t) {
  let sum = 0;
  for (const s of segments) {
    if (t <= s.from) break;
    sum += (Math.min(t, s.to) - s.from) / s.speed;
  }
  return sum;
}

// The sped-up stretches, in the clip's seconds: each run of segments faster than 1× that
// holds some of the fast speed (ramps and cut waits inside it included). A run of cut waits
// alone is a cut, not a stretch.
export function fastStretches(segments) {
  const runs = [];
  let at = 0;
  let open = null;
  for (const s of segments) {
    const lasts = (s.to - s.from) / s.speed;
    if (s.speed > 1) {
      if (!open) runs.push((open = { from: at, to: at, fast: false }));
      open.to = at + lasts;
      open.fast ||= s.kind ? s.kind !== 'cut' : true;
    } else open = null;
    at += lasts;
  }
  return runs.filter((r) => r.fast).map((r) => [r.from / 1000, r.to / 1000]);
}

// How long the clip plays at its full fast speed, in seconds (ramps not counted).
export const fastSeconds = (segments) => segments.filter((s) => s.kind === 'fast').reduce((sum, s) => sum + (s.to - s.from) / s.speed, 0) / 1000;

// When the "4×" mark shows, in the clip's seconds, and what it says: over each sped-up
// stretch, unless one is only a blink (none is, once paced: see minFastMs). It says the speed
// of the fast stretches (`kind: 'fast'`), not one a ramp passes through or a cut wait's; for
// segments made elsewhere, the fastest that is not a cut.
export function badgeTimes(segments, { minMs = 800 } = {}) {
  const fast = segments.filter((s) => s.kind === 'fast').map((s) => s.speed);
  const other = segments.filter((s) => s.kind !== 'cut' && s.speed >= 2).map((s) => s.speed);
  const speed = Math.max(...(fast.length ? fast : other.length ? other : segments.map((s) => s.speed)));
  return {
    text: `${Number(speed.toFixed(1))}×`,
    spans: fastStretches(segments).filter(([a, b]) => (b - a) * 1000 >= minMs - 1e-6),
  };
}

// ── ffmpeg ───────────────────────────────────────────────────────────

const runs = (file) => {
  try {
    return spawnSync(file, ['-hide_banner', '-version'], { encoding: 'utf8', timeout: 15000 }).status === 0;
  } catch {
    return false;
  }
};

// FFMPEG if set; else an ffmpeg on the PATH; else the one Playwright installs. Playwright's
// can only make VP8 (its encoders are png and libvpx, and it has no setpts), so a clip needs
// one of the first two: encodePaced says so, plainly, when it is given Playwright's.
export function findFfmpeg() {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  if (runs('ffmpeg')) return 'ffmpeg';
  const home =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'ms-playwright')
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
        : path.join(os.homedir(), '.cache', 'ms-playwright'));
  for (const dir of fs.existsSync(home) ? fs.readdirSync(home) : []) {
    if (!dir.startsWith('ffmpeg')) continue;
    for (const name of ['ffmpeg-win64.exe', 'ffmpeg-linux', 'ffmpeg-mac']) {
      const candidate = path.join(home, dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  throw new Error('No ffmpeg found. Set FFMPEG to a full ffmpeg build (one with libx264).');
}

const known = new Map();
// What this ffmpeg can do that the clips need.
export function ffmpegCan(file) {
  if (known.has(file)) return known.get(file);
  const list = (what) => {
    try {
      return spawnSync(file, ['-hide_banner', what], { encoding: 'utf8', timeout: 15000 }).stdout || '';
    } catch {
      return '';
    }
  };
  const encoders = list('-encoders');
  const filters = list('-filters');
  const has = (name) => new RegExp(`^\\s*\\S+\\s+${name}\\s`, 'm').test(filters);
  const can = {
    h264: /^\s*V\S*\s+libx264\s/m.test(encoders),
    filters: ['trim', 'setpts', 'settb', 'fps', 'crop', 'scale', 'split', 'concat', 'format'].every(has),
    drawtext: has('drawtext'),
    lavfi: /lavfi/.test(list('-devices')) || has('color'),
  };
  known.set(file, can);
  return can;
}

// A bold font for the mark, named by path to ffmpeg's drawtext. FFMPEG_FONT wins.
function findFont() {
  const candidates = [
    process.env.FFMPEG_FONT,
    process.platform === 'win32' && path.join(process.env.WINDIR || 'C:/Windows', 'Fonts', 'segoeuib.ttf'),
    process.platform === 'win32' && path.join(process.env.WINDIR || 'C:/Windows', 'Fonts', 'arialbd.ttf'),
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
    '/Library/Fonts/Arial Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  ];
  const found = candidates.find((f) => f && fs.existsSync(f));
  if (!found) throw new Error('No bold font found for the 4× mark. Set FFMPEG_FONT to a .ttf file, or encode with badge: false.');
  return found;
}

const num = (n) => Number(n.toFixed(6)).toString();
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

// The camera: `crop` is one box `{ x, y, width, height }` in the recording's pixels, or a
// list of them with the time each is reached, `{ t, x, y, width, height }` (recording ms).
// Boxes of one size in a row are one shot the camera eases across; a box of another size,
// or one marked `cut: true`, starts a new shot, cut to. Every shot is scaled to `size` (by default the first box's).
function cameraFilters(crop, segments, size, input) {
  if (!crop) return { chains: [], out: input, size };
  const all = (Array.isArray(crop) ? crop : [{ t: segments[0].from, ...crop }]).map((s) => ({ ...s, at: toOutputMs(segments, s.t ?? segments[0].from) / 1000 }));
  all[0].at = 0;
  // Two boxes within a frame of each other: the later one is the one meant, and the earlier
  // would leave a shot with no frame in it.
  const shots = all.filter((s, i) => !(all[i + 1] && all[i + 1].at - s.at < 1 / 30));
  shots[0].at = 0;
  const groups = [];
  for (const s of shots) {
    const last = groups.at(-1);
    if (last && last.width === s.width && last.height === s.height && !s.cut) last.stops.push(s);
    else groups.push({ width: s.width, height: s.height, stops: [s] });
  }
  const outSize = size || { width: even(groups[0].width), height: even(groups[0].height) };
  const PAN = 0.45;
  // The eased path between stops, as an ffmpeg expression of the shot's own time `t`.
  const eased = (stops, key, from) => {
    let expr = num(stops[0][key]);
    for (let i = 1; i < stops.length; i += 1) {
      const d = stops[i][key] - stops[i - 1][key];
      if (!d) continue;
      // Arrives at the stop's moment, setting off PAN seconds before (or at the shot's start).
      const begin = Math.max(stops[i - 1].at, stops[i].at - PAN) - from;
      const span = Math.max(stops[i].at - from - begin, 1 / 30);
      expr += `+(${num(d)})*(st(0,clip((t-${num(begin)})/${num(span)},0,1))*ld(0)*(3-2*ld(0)))`;
    }
    return expr;
  };
  const chains = [];
  const labels = groups.map((_, i) => `cam${i}`);
  const fitted = `scale=${outSize.width}:${outSize.height}:flags=lanczos,setsar=1`;
  if (groups.length === 1) {
    const g = groups[0];
    chains.push(`[${input}]crop=${even(g.width)}:${even(g.height)}:x='${eased(g.stops, 'x', 0)}':y='${eased(g.stops, 'y', 0)}',${fitted}[camout]`);
    return { chains, out: 'camout', size: outSize };
  }
  chains.push(`[${input}]split=${groups.length}${labels.map((l) => `[${l}in]`).join('')}`);
  groups.forEach((g, i) => {
    const from = g.stops[0].at;
    const to = groups[i + 1]?.stops[0].at;
    const trim = `trim=start=${num(from)}${to != null ? `:end=${num(to)}` : ''}`;
    chains.push(`[${labels[i]}in]${trim},setpts=PTS-STARTPTS,crop=${even(g.width)}:${even(g.height)}:x='${eased(g.stops, 'x', from)}':y='${eased(g.stops, 'y', from)}',${fitted}[${labels[i]}]`);
  });
  chains.push(`${labels.map((l) => `[${l}]`).join('')}concat=n=${groups.length}:v=1:a=0[camout]`);
  return { chains, out: 'camout', size: outSize };
}

// Encode `rawPath` (a video file, or an ffconcat list from writeConcat) paced by
// `segments`, into an H.264 MP4. Beyond the three the brief names: `fps` (30), `size` (the
// output's), `ffmpeg` (which binary), `preset`, and `personal`: the frames are a personal
// recording's, whose tick is painted out (as it is, too, when the first frame listed carries
// one).
export async function encodePaced(rawPath, segments, outMp4, { crf = 20, badge = true, crop = null, fps = 30, size = null, ffmpeg = null, preset = 'slow', personal = false } = {}) {
  const bin = ffmpeg || findFfmpeg();
  const can = ffmpegCan(bin);
  const missing = [!can.h264 && 'an H.264 encoder (libx264)', !can.filters && 'the trim/setpts/fps/crop/scale filters', badge && !can.drawtext && 'drawtext, for the 4× mark'].filter(Boolean);
  if (missing.length) {
    throw new Error(`This ffmpeg (${bin}) cannot make the clips: it lacks ${missing.join('; ')}. Playwright's own ffmpeg only makes VP8. Set FFMPEG to a full ffmpeg build.`);
  }
  if (!segments.length) throw new Error('Nothing to encode: no segments.');
  const first = segments[0].from / 1000;
  const last = segments.at(-1).to / 1000;
  // The paced time of each frame: the sum, over the segments, of how far into each the
  // frame is, divided by that segment's speed. One expression, no nesting.
  const warp = segments.map((s) => `clip(T-${num(s.from / 1000)},0,${num((s.to - s.from) / 1000)})/${num(s.speed)}`).join('+');
  const concat = /\.ffconcat$/i.test(rawPath);
  const untick = personal || (concat && carriesTick(firstListed(rawPath))) ? `${UNTICK},` : '';
  const chains = [`[0:v]${untick}trim=start=${num(first)}:end=${num(last)},settb=1/90000,setpts='(${warp})/TB',fps=${fps}[paced]`];
  const camera = cameraFilters(crop, segments, size, 'paced');
  chains.push(...camera.chains);
  let tail = camera.out;
  const finalSize = camera.size;
  const steps = [];
  if (!camera.chains.length && size) steps.push(`scale=${size.width}:${size.height}:flags=lanczos,setsar=1`);
  let cwd;
  if (badge) {
    const { text, spans } = badgeTimes(segments);
    if (spans.length) {
      const font = findFont();
      // Run from the font's folder and name it alone: a Windows drive's colon would
      // otherwise need escaping twice over inside the filter.
      cwd = path.dirname(font);
      const h = finalSize?.height || 0;
      const fontsize = h ? Math.round(h * 0.034) : 'h*0.034';
      const pad = h ? Math.round(h * 0.012) : 8;
      const margin = h ? Math.round(h * 0.03) : 16;
      const when = spans.map(([a, b]) => `between(t,${num(a)},${num(b)})`).join('+');
      // Bottom left, where a clip is mostly empty (the top right is where a message's
      // bubble and a card's count sit), on a translucent backing.
      steps.push(`drawtext=fontfile='${path.basename(font)}':text='${badge === true ? text : String(badge).replace(/[\\':%]/g, '')}':expansion=none:fontcolor=white:fontsize=${fontsize}:box=1:boxcolor=black@0.45:boxborderw=${pad}:x=${margin + pad}:y=h-th-${margin + pad}:enable='${when}'`);
    }
  }
  steps.push('scale=out_color_matrix=bt709:out_range=tv', 'format=yuv420p');
  chains.push(`[${tail}]${steps.join(',')}[v]`);
  tail = 'v';
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    ...(concat ? ['-f', 'concat', '-safe', '0'] : []), '-i', path.resolve(rawPath),
    '-filter_complex', chains.join(';'),
    '-map', `[${tail}]`, '-an',
    '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-g', String(fps * 2),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-movflags', '+faststart',
    path.resolve(outMp4),
  ];
  const run = spawnSync(bin, args, { encoding: 'utf8', cwd, maxBuffer: 1 << 26 });
  if (run.status !== 0) throw new Error(`ffmpeg failed: ${String(run.stderr || run.error?.message).slice(-900)}`);
  return mp4Facts(outMp4);
}

// ── reading an MP4 back ──────────────────────────────────────────────
//
// What the pins need to know about a clip, from the file itself, so they never wait on an
// ffprobe that may not be installed: the box order (faststart is the index before the
// pictures), the codec, the size, how long it lasts, and the picture format from the H.264
// sequence header (chroma and bit depth: yuv420p is 4:2:0 at 8 bits).
export function mp4Facts(fileOrBuffer) {
  const buf = Buffer.isBuffer(fileOrBuffer) ? fileOrBuffer : fs.readFileSync(fileOrBuffer);
  const boxes = (from, to) => {
    const list = [];
    for (let at = from; at + 8 <= to; ) {
      let size = buf.readUInt32BE(at);
      const type = buf.toString('latin1', at + 4, at + 8);
      let head = 8;
      if (size === 1) {
        size = Number(buf.readBigUInt64BE(at + 8));
        head = 16;
      } else if (size === 0) size = to - at;
      if (size < head || at + size > to) break;
      list.push({ type, start: at + head, end: at + size });
      at += size;
    }
    return list;
  };
  const child = (box, type) => box && boxes(box.start, box.end).find((b) => b.type === type);
  const top = boxes(0, buf.length);
  const facts = { bytes: buf.length, boxes: top.map((b) => b.type), brand: null, faststart: false, codec: null, width: 0, height: 0, duration: 0, frames: 0, fps: 0, bitrate: 0, profile: null, chroma: null, bitDepth: null };
  const ftyp = top.find((b) => b.type === 'ftyp');
  if (ftyp) facts.brand = buf.toString('latin1', ftyp.start, ftyp.start + 4);
  const moovAt = facts.boxes.indexOf('moov');
  const mdatAt = facts.boxes.indexOf('mdat');
  facts.faststart = moovAt >= 0 && mdatAt >= 0 && moovAt < mdatAt;
  const moov = top[moovAt];
  if (!moov) return facts;
  const mvhd = child(moov, 'mvhd');
  if (mvhd) {
    const v1 = buf[mvhd.start] === 1;
    const scale = buf.readUInt32BE(mvhd.start + (v1 ? 20 : 12));
    const length = v1 ? Number(buf.readBigUInt64BE(mvhd.start + 24)) : buf.readUInt32BE(mvhd.start + 16);
    facts.duration = scale ? length / scale : 0;
  }
  for (const trak of boxes(moov.start, moov.end).filter((b) => b.type === 'trak')) {
    const mdia = child(trak, 'mdia');
    const hdlr = child(mdia, 'hdlr');
    if (!hdlr || buf.toString('latin1', hdlr.start + 8, hdlr.start + 12) !== 'vide') continue;
    const tkhd = child(trak, 'tkhd');
    if (tkhd) {
      facts.width = buf.readUInt32BE(tkhd.end - 8) / 65536;
      facts.height = buf.readUInt32BE(tkhd.end - 4) / 65536;
    }
    const stbl = child(child(mdia, 'minf'), 'stbl');
    const stsz = child(stbl, 'stsz');
    if (stsz) facts.frames = buf.readUInt32BE(stsz.start + 8);
    const stsd = child(stbl, 'stsd');
    if (stsd) {
      // The first sample entry: its type is the codec; for avc1, avcC follows 78 bytes in.
      const entry = boxes(stsd.start + 8, stsd.end)[0];
      facts.codec = entry?.type || null;
      const avcC = entry && boxes(entry.start + 78, entry.end).find((b) => b.type === 'avcC');
      if (avcC) Object.assign(facts, readSps(buf, avcC));
    }
  }
  if (facts.duration) {
    facts.fps = facts.frames / facts.duration;
    facts.bitrate = Math.round((buf.length * 8) / facts.duration);
  }
  return facts;
}

// The H.264 sequence header's profile, chroma format and bit depth, from an avcC box.
function readSps(buf, avcC) {
  const count = buf[avcC.start + 5] & 0x1f;
  if (!count) return {};
  const length = buf.readUInt16BE(avcC.start + 6);
  const nal = buf.subarray(avcC.start + 8 + 1, avcC.start + 8 + length);
  // Emulation prevention: 00 00 03 is 00 00 in the bits.
  const bytes = [];
  for (let i = 0; i < nal.length; i += 1) {
    if (i >= 2 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0) continue;
    bytes.push(nal[i]);
  }
  let bit = 0;
  const u = (n) => {
    let v = 0;
    for (let i = 0; i < n; i += 1, bit += 1) v = (v << 1) | ((bytes[bit >> 3] >> (7 - (bit & 7))) & 1);
    return v;
  };
  const ue = () => {
    let zeros = 0;
    while (u(1) === 0 && zeros < 32) zeros += 1;
    return (1 << zeros) - 1 + u(zeros);
  };
  const profile = u(8);
  u(16);
  ue();
  let chroma = 1;
  let depth = 8;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
    chroma = ue();
    if (chroma === 3) u(1);
    depth = ue() + 8;
  }
  return { profile, chroma: ['4:0:0', '4:2:0', '4:2:2', '4:4:4'][chroma] || String(chroma), bitDepth: depth };
}

// A JPEG's size, from its frame header: the posters are pinned to be 2× like their clips.
export function jpegSize(fileOrBuffer) {
  const buf = Buffer.isBuffer(fileOrBuffer) ? fileOrBuffer : fs.readFileSync(fileOrBuffer);
  for (let at = 2; at + 9 < buf.length; ) {
    if (buf[at] !== 0xff) return null;
    const marker = buf[at + 1];
    const length = buf.readUInt16BE(at + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: buf.readUInt16BE(at + 7), height: buf.readUInt16BE(at + 5) };
    at += 2 + length;
  }
  return null;
}

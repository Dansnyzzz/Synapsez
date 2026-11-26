// The clips' pacing, capture and encoding (scripts/clip-pacing.mjs, 1.36.0 Tasks 3 and 4):
// key moments at normal speed with a beat either side, the dull parts between at 4×, long
// pauses cut short, smooth ramps at the joins, no sped-up stretch too short to read; frames
// of a personal page never kept from before it was covered; and what comes out is H.264 in
// an MP4 a phone can play.
//
//   node test/clip-pacing.test.mjs
//
// The encode needs an ffmpeg that can make H.264 (Playwright's own cannot: it has VP8 and
// PNG only). It is found as the recorder finds it, FFMPEG first; with none, that part says
// it was skipped and why, and the other checks still run.
/* global createImageBitmap, OffscreenCanvas */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const { pacedSegments, encodePaced, findFfmpeg, ffmpegCan, outputMs, toOutputMs, mp4Facts, badgeTimes, fastStretches, fastSeconds, startCapture, coverPage, CAPTURE_ARGS, writeConcat, posterFrom, jpegSize, readTick, tickGreys, tickOf, TICK_CELLS } = await import('../scripts/clip-pacing.mjs');

let failures = 0;
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) failures += 1;
};
const section = (name) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const at = (segments, t) => segments.find((s) => s.from <= t && t < s.to);
const show = (segments) => segments.map((s) => `${Math.round(s.from)}-${Math.round(s.to)}@${+s.speed.toFixed(2)}`).join(' ');
const shown = (stretches) => stretches.map(([a, b]) => (b - a).toFixed(2)).join(' ');

// A baseline JPEG, one grey channel, 8 pixels tall: one flat 8×8 block per grey given (DC only,
// quantised by 1, so its mean is exact), the blocks `rough` names with one more coefficient (not
// flat), as SOF2 (progressive) when asked. Enough to give readTick a frame without a browser.
const jpegOf = (greys, { rough = [], progressive = false } = {}) => {
  const out = [0xff, 0xd8];
  const segment = (marker, body) => out.push(0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body);
  const width = greys.length * 8;
  segment(0xdb, [0x00, ...Array(64).fill(1)]);
  segment(progressive ? 0xc2 : 0xc0, [8, 0, 8, width >> 8, width & 255, 1, 1, 0x11, 0]);
  // The standard table for DC sizes (JPEG Annex K.3); for AC only "end of block" ('0') and
  // "one coefficient of size 1" ('10').
  segment(0xc4, [0x00, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, ...Array.from({ length: 12 }, (_, i) => i)]);
  segment(0xc4, [0x10, 1, 1, ...Array(14).fill(0), 0x00, 0x01]);
  segment(0xda, [1, 1, 0x00, 0, 63, 0]);
  const dcCodes = [[0b00, 2], [0b010, 3], [0b011, 3], [0b100, 3], [0b101, 3], [0b110, 3], [0b1110, 4], [0b11110, 5], [0b111110, 6], [0b1111110, 7], [0b11111110, 8], [0b111111110, 9]];
  const bits = [];
  const put = (value, n) => {
    for (let i = n - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
  };
  let previous = 0;
  greys.forEach((grey, i) => {
    const dc = Math.round(8 * (grey - 128));
    const diff = dc - previous;
    previous = dc;
    const size = diff === 0 ? 0 : Math.floor(Math.log2(Math.abs(diff))) + 1;
    put(...dcCodes[size]);
    if (size) put(diff > 0 ? diff : diff + (1 << size) - 1, size);
    if (rough.includes(i)) {
      put(0b10, 2);
      put(1, 1);
    }
    put(0, 1);
  });
  while (bits.length % 8) bits.push(1);
  for (let i = 0; i < bits.length; i += 8) {
    const byte = parseInt(bits.slice(i, i + 8).join(''), 2);
    out.push(byte);
    if (byte === 0xff) out.push(0);
  }
  out.push(0xff, 0xd9);
  return Buffer.from(out);
};

section('pacing: what matters at 1×, the dull parts at 4×');
{
  // A scene's log: a beat of the whole window, typing (dull), the press on Send, a search
  // running (dull), its results (read), a wait, a stream of words (dull), the answer.
  const events = [
    { t: 0, kind: 'key', after: 700 },
    { t: 700, kind: 'type' },
    { t: 4000, kind: 'key', before: 350, after: 500 },
    { t: 4600, kind: 'load' },
    { t: 8600, kind: 'key', before: 200, after: 900 },
    { t: 9500, kind: 'idle' },
    { t: 11500, kind: 'type' },
    { t: 15000, kind: 'key' },
    { t: 16500, kind: 'idle' },
  ];
  const segments = pacedSegments(events);
  check('the segments run end to end, from the first event to the last, with no gap or overlap', segments[0].from === 0 && segments.at(-1).to === 16500 && segments.every((s, i) => i === 0 || s.from === segments[i - 1].to) && segments.every((s) => s.to > s.from), show(segments));
  check('a key moment plays at 1× with its own beats: the press 350 ms before and 500 after', [3650, 4000, 4499].every((t) => at(segments, t)?.speed === 1) && at(segments, 3640)?.speed > 1 && at(segments, 4510)?.speed > 1, show(segments));
  check('  a result after a wait has little before it and a beat after it to be read', [8400, 8600, 9499].every((t) => at(segments, t)?.speed === 1) && at(segments, 8390)?.speed > 1, show(segments));
  check('  with no beats of its own, 600 ms either side', [14400, 15000, 15599].every((t) => at(segments, t)?.speed === 1) && at(segments, 14390)?.speed > 1, show(segments));
  check('the dull parts play at 4×: typing, a search running, words streaming', [2000, 6000, 12500].every((t) => at(segments, t)?.speed === 4), show(segments));
  const pause = at(segments, 10000);
  check('a two-second pause is cut to 300 ms', pause && pause.from === 9500 && pause.to === 11500 && Math.abs((pause.to - pause.from) / pause.speed - 300) < 1e-6, JSON.stringify(pause));
  const up = segments.filter((s) => s.from >= 4500 && s.from < 5300).map((s) => s.speed);
  const down = segments.filter((s) => s.to > 7600 && s.to <= 8400).map((s) => s.speed);
  const smooth = (list) => list.length >= 3 && list.every((v, i) => i === 0 || Math.abs(v - list[i - 1]) <= 0.75);
  check('the join after a key moment ramps up through the speeds between, never a jump', up[0] > 1 && up[0] < 2 && up.includes(4) && smooth([1, ...up]) && up.every((v, i) => i === 0 || v >= up[i - 1]), up.join(' → '));
  check('  and the one before the next ramps back down', down.at(-1) > 1 && down.at(-1) < 2 && smooth([...down, 1]) && down.every((v, i) => i === 0 || v <= down[i - 1]), down.join(' → '));
  const rampOnScreen = segments.filter((s) => s.kind === 'ramp' && s.from >= 4500 && s.to <= 4900).reduce((sum, s) => sum + (s.to - s.from) / s.speed, 0);
  check('  a ramp is short on screen (about 140 ms), not a slow drift', rampOnScreen > 100 && rampOnScreen < 220, `${Math.round(rampOnScreen)} ms`);
  check('the segments say what each is: a key moment, a ramp, the fast stretch, a cut wait', segments.every((s) => ({ key: s.speed === 1, ramp: s.speed > 1 && s.speed < 4, fast: s.speed === 4, cut: s.speed > 4 })[s.kind]) && ['key', 'ramp', 'fast', 'cut'].every((k) => segments.some((s) => s.kind === k)), show(segments));
  const stretches = fastStretches(segments);
  check('every sped-up stretch is on screen for 0.8 s or more', stretches.length === 3 && stretches.every(([a, b]) => b - a >= 0.8), shown(stretches));
  const total = segments.reduce((sum, s) => sum + (s.to - s.from) / s.speed, 0);
  check('outputMs adds up what each segment lasts once paced: well under half the recording here', Math.abs(outputMs(segments) - total) < 1e-6 && total < 16500 * 0.5, `${Math.round(total)} ms from 16500`);
  check('fastSeconds is the time at the full 4×, ramps not counted', Math.abs(fastSeconds(segments) - segments.filter((s) => s.speed === 4).reduce((sum, s) => sum + (s.to - s.from) / 4000, 0)) < 1e-9 && fastSeconds(segments) > 2, fastSeconds(segments).toFixed(2));
  check('toOutputMs maps a moment of the recording to its moment in the clip', toOutputMs(segments, 0) === 0 && Math.abs(toOutputMs(segments, 16500) - total) < 1e-6 && Math.abs(toOutputMs(segments, 11500) - toOutputMs(segments, 9500) - 300) < 1e-6);

  // Short dull runs: at 4× they would be on screen a blink, so they play as they were.
  const brief = pacedSegments([{ t: 0, kind: 'key' }, { t: 2200, kind: 'key' }, { t: 4400, kind: 'key' }, { t: 6400, kind: 'key' }, { t: 7000, kind: 'idle' }]);
  check('a dull run that would show for under 0.8 s at 4× plays at 1×: no "4×" flashing for half a second', brief.every((s) => s.speed === 1) && fastStretches(brief).length === 0, show(brief));
  const pauseOnly = pacedSegments([{ t: 0, kind: 'key' }, { t: 600, kind: 'idle' }, { t: 3000, kind: 'key' }, { t: 3600, kind: 'idle' }]);
  check('  a long wait between two beats is still cut, and a cut alone is not a sped-up stretch', pauseOnly.some((s) => s.kind === 'cut') && fastStretches(pauseOnly).length === 0 && badgeTimes(pauseOnly).spans.length === 0, show(pauseOnly));
  const short = pacedSegments([{ t: 0, kind: 'key' }, { t: 600, kind: 'idle' }, { t: 2000, kind: 'move' }, { t: 6000, kind: 'key' }, { t: 6600, kind: 'idle' }]);
  check('a pause of 1.4 s is not cut: it is sped through like the rest', at(short, 1300)?.speed === 4, show(short));
  const long = pacedSegments([{ t: 0, kind: 'load' }, { t: 2000, kind: 'key', ms: 2500 }, { t: 9000, kind: 'idle' }]);
  check('a key moment that lasts (ms) is 1× from its start to its end, with the beat either side', [1400, 2000, 4000, 4500, 5099].every((t) => at(long, t)?.speed === 1), show(long));
  const touching = pacedSegments([{ t: 0, kind: 'load' }, { t: 1000, kind: 'key' }, { t: 1500, kind: 'key' }, { t: 2100, kind: 'idle' }]);
  check('two key moments whose beats overlap are one stretch at 1×', touching.length === 1 && touching[0].speed === 1 && touching[0].from === 0 && touching[0].to === 2100, show(touching));
  check('no events, or one, is nothing to pace', pacedSegments([]).length === 0 && pacedSegments([{ t: 5, kind: 'key' }]).length === 0 && pacedSegments([{ t: 5, kind: 'key' }, { t: 5, kind: 'idle' }]).length === 0);
  const custom = pacedSegments(events, { keyHoldMs: 300, fast: 3, maxPauseMs: 1000, cutPauseToMs: 200 });
  check('the defaults can be changed: a shorter beat, 3×, a pause cut to 200 ms', at(custom, 14650)?.speed > 1 && at(custom, 6000)?.speed === 3 && Math.abs(2000 / at(custom, 10000).speed - 200) < 1e-6, show(custom));
  check('the log may come in any order', show(pacedSegments([...events].reverse())) === show(segments));
  const badge = badgeTimes(segments);
  check('the 4× mark is shown over each sped-up stretch and never during a key moment', badge.text === '4×' && badge.spans.length === 3 && badge.spans.every(([a, b]) => b > a && [4000, 8600, 15000].every((key) => { const k = toOutputMs(segments, key) / 1000; return k < a || k > b; })), JSON.stringify(badge));
  const brisk = pacedSegments([{ t: 0, kind: 'key' }, { t: 5000, kind: 'key' }, { t: 5600, kind: 'idle' }], { rampMs: 1200 });
  check('  it says the speed of the fast stretches, not of a ramp', badgeTimes(brisk).text === '4×', `${badgeTimes(brisk).text} · ${show(brisk)}`);
}

section('reading files back: JPEG sizes, the frame list, the poster');
{
  // A JPEG's start, as far as its frame header: enough for jpegSize.
  const jpegHead = (width, height) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, ...Array(12).fill(0)]);
  check('jpegSize reads a JPEG\'s width and height from its frame header', JSON.stringify(jpegSize(jpegHead(2048, 1280))) === '{"width":2048,"height":1280}' && jpegSize(Buffer.from('not a picture')) === null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-concat-'));
  try {
    const frames = [100, 140, 300, 900].map((t, i) => ({ file: path.join(dir, `f${i}.jpg`), t }));
    const list = fs.readFileSync(writeConcat(frames, 200, 1000, path.join(dir, 'list.ffconcat')), 'utf8').trim().split('\n');
    check('writeConcat opens on the frame showing at the start, times each to the next, and lists the last again', list[0] === 'ffconcat version 1.0' && /f1\.jpg'$/.test(list[1]) && list[2] === 'duration 0.100000' && /f2\.jpg'$/.test(list[3]) && list[4] === 'duration 0.600000' && list[6] === 'duration 0.100000' && /f3\.jpg'$/.test(list.at(-1)) && !list.some((line) => /f0\.jpg/.test(line)), list.join(' | '));
    let empty = '';
    try {
      writeConcat([], 0, 10, path.join(dir, 'none.ffconcat'));
    } catch (err) {
      empty = err.message;
    }
    check('  and says so when no frame was drawn', /No frames were drawn/.test(empty), empty);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

section('the tick: which picture of the page a frame shows, read from the frame itself');
{
  check('each count has its own greys, four levels, and 0 is a count too', [0, 1, 2748, 4095].every((n) => tickGreys(n).length === TICK_CELLS && tickGreys(n).every((g) => [0, 85, 170, 255].includes(g))) && new Set([0, 1, 2, 3, 4095].map((n) => tickGreys(n).join())).size === 5);
  check('epochs take the counts 1 to 4095 in turn', tickOf(0) === 0 && tickOf(1) === 1 && tickOf(4095) === 4095 && tickOf(4096) === 1);
  const reads = [0, 1, 7, 2748, 4095].map((n) => readTick(jpegOf([...tickGreys(n), 255, 30])));
  check("readTick reads the count back from a baseline JPEG's first row of blocks", reads.join() === '0,1,7,2748,4095', reads.join());
  check('  a frame with no tick in its corner has none (a white or a black page)', readTick(jpegOf(Array(9).fill(255))) === null && readTick(jpegOf(Array(9).fill(0))) === null);
  const greys = tickGreys(2748);
  check('  a square that is not flat is no tick (the corner of a picture, a tick half drawn)', readTick(jpegOf([...greys, 255], { rough: [3] })) === null && readTick(jpegOf([...greys, 255], { rough: [8] })) === 2748);
  const wrong = [...greys];
  wrong[7] = wrong[7] === 0 ? 85 : 0;
  check('  nor is one whose check is wrong, or one whose greys are off the four levels', readTick(jpegOf([...wrong, 255])) === null && readTick(jpegOf([...greys.slice(0, 7), greys[7] === 255 ? 210 : greys[7] + 40, 255])) === null);
  const whole = jpegOf([...greys, 255]);
  check('  nor a progressive JPEG, one cut short inside its picture, or something that is not a JPEG', readTick(jpegOf([...greys, 255], { progressive: true })) === null && readTick(whole.subarray(0, whole.length - 8)) === null && readTick(Buffer.from('not a picture')) === null);
}

section('capture: a personal page is covered first, and its frames are never kept');
{
  // A page that is only a screencast, sending the frames it is given.
  const fakePage = (sent) => {
    let onFrame = null;
    const page = {
      stopped: 0,
      screencast: {
        start: async (options) => {
          onFrame = options.onFrame;
        },
        stop: async () => {
          page.stopped += 1;
        },
      },
      // The page's cover: it vouches for every moment, and finds nothing wrong now.
      evaluate: async (fn) => (/vouch/.test(String(fn)) ? { ready: true, held: true, from: 0, to: Number.MAX_SAFE_INTEGER } : []),
      on: () => {},
      off: () => {},
      mainFrame: () => ({}),
      send: () => sent.forEach((frame) => onFrame(frame)),
    };
    return page;
  };
  const frame = (t, width = 64, height = 40) => ({ timestamp: t, data: Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, ...Array(12).fill(0)]) });

  let refused = '';
  try {
    await startCapture(fakePage([]), { width: 64, height: 40, personal: true });
  } catch (err) {
    refused = err.message;
  }
  check('a personal capture will not start until the page is covered', /cover it first \(coverPage\)/.test(refused), refused);

  const cover = { at: 1000, blur: ['.email'], rects: [] };
  const page = fakePage([frame(990), frame(1010), frame(1020, 32, 20), frame(1050)]);
  const capture = await startCapture(page, { width: 64, height: 40, personal: true, cover });
  page.send();
  const kept = await capture.stop();
  const report = await capture.check();
  check('  a frame drawn before the cover is dropped, never written', kept.length === 2 && kept.every((f) => f.t >= 1000) && report.early === 1 && fs.readdirSync(capture.dir).length === 2, JSON.stringify(report));
  check('  a frame of another size is dropped and counted by its size', report.dropped['32×20'] === 1, JSON.stringify(report.dropped));
  check('  discard deletes them, and keep is refused for a personal capture', (await capture.discard({ keep: true })) === true && !fs.existsSync(capture.dir));

  const plain = fakePage([frame(10), frame(20)]);
  const kept2 = await startCapture(plain, { width: 64, height: 40 });
  plain.send();
  await kept2.stop();
  check('a capture that is not personal can be kept (CLIP_DEBUG)', (await kept2.discard({ keep: true })) === false && fs.existsSync(kept2.dir) && fs.readdirSync(kept2.dir).length === 2);
  fs.rmSync(kept2.dir, { recursive: true, force: true });

  const thrown = fakePage([frame(10)]);
  const left = await startCapture(thrown, { width: 64, height: 40 });
  thrown.send();
  await left.discard();
  check('discard after a throw stops the screencast too, and deletes the frames', thrown.stopped === 1 && !fs.existsSync(left.dir));

  const scaled = fakePage([frame(10, 80, 50), frame(20, 80, 50)]);
  const wrong = await startCapture(scaled, { width: 64, height: 40 });
  scaled.send();
  let said = '';
  try {
    await wrong.stop();
  } catch (err) {
    said = err.message;
  }
  await wrong.discard();
  check('every frame at another size is said plainly, with the sizes, not "no frames"', /2 at 80×50, none at 64×40/.test(said) && /display scaling/.test(said), said);
}

section('a personal page in Chrome: nothing is written until the page vouches that its cover held');
{
  // Pages showing a person's details: an email (blurred by name), a key under a box, and on
  // the second page a dialog that opens by itself with keys in it, as a provider's "your new
  // key" dialog does. Every written frame is read back: where an email or a key is, the
  // picture must be soft (no sharp step between neighbouring pixels), while ordinary words
  // beside them stay sharp, which shows the measure can tell. A square moves all the while,
  // so frames keep coming.
  let chromium = null;
  try {
    ({ chromium } = await import('playwright-core'));
  } catch {
    /* no Playwright */
  }
  let browser = null;
  for (const options of [{ channel: 'chrome' }, { channel: 'msedge' }, {}]) {
    try {
      browser = await chromium?.launch({ ...options, headless: true, args: CAPTURE_ARGS });
      if (browser) break;
    } catch {
      /* the next one */
    }
  }
  if (!browser) {
    console.log('  skipped: no Chrome, Edge or bundled Chromium to drive — this part needs a browser.');
  } else {
    const http = await import('node:http');
    const BOX = { x: 30, y: 30, width: 260, height: 50 };
    const body = (extra, head = '') => `<!doctype html><html><head><title>t</title>${head}</head><body style="margin:0;background:#fff;font:bold 22px Arial,sans-serif">
      <p class="email" style="position:absolute;left:20px;top:300px;margin:0">lan@example.com</p>
      <p id="plain" style="position:absolute;left:360px;top:300px;margin:0">public words</p>
      <p id="k0" style="position:absolute;left:40px;top:40px;margin:0">rc_live_K3Y0</p>
      <div style="position:absolute;left:400px;top:360px;width:20px;height:20px;background:#08f;animation:m .8s linear infinite alternate"></div>
      <style>@keyframes m{to{transform:translateX(120px)}}</style>${extra}</body></html>`;
    const pages = {
      '/a': body(''),
      '/b': body(`<dialog id="d" style="position:fixed;inset:auto;left:20px;top:20px;margin:0;width:560px;height:200px;border:0;padding:0;background:#fff">
        <p id="k1" style="position:absolute;left:20px;top:20px;margin:0">rc_live_K3Y1</p>
        <p class="secret" style="position:absolute;left:20px;top:130px;margin:0">sk-SECRET-2</p></dialog>
        <script>setTimeout(() => { window.__openedAt = Date.now(); document.getElementById('d').showModal(); }, 400)</script>`),
    };
    // The second page comes slowly, as a real one does after a sign-in.
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      setTimeout(() => res.end(pages[req.url] || pages['/a']), req.url === '/b' ? 300 : 0);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    // The sharpest step between two neighbouring pixels in each place, over every written frame.
    const reader = await browser.newPage();
    const sharpest = async (frames, regions) => {
      const each = await reader.evaluate(
        async ({ images, regions: places }) => {
          const out = [];
          for (const b64 of images) {
            const bitmap = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${b64}`)).blob());
            const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
            const g = canvas.getContext('2d');
            g.drawImage(bitmap, 0, 0);
            const one = {};
            for (const [name, r] of Object.entries(places)) {
              const [x, y, w, h] = [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 2));
              const { data } = g.getImageData(x, y, w, h);
              const lum = (k) => data[k] * 0.3 + data[k + 1] * 0.59 + data[k + 2] * 0.11;
              let max = 0;
              for (let row = 0; row < h; row += 1) for (let col = 1; col < w; col += 1) max = Math.max(max, Math.abs(lum((row * w + col) * 4) - lum((row * w + col - 1) * 4)));
              one[name] = Math.round(max);
            }
            out.push(one);
          }
          return out;
        },
        { images: frames.map((f) => fs.readFileSync(f.file).toString('base64')), regions },
      );
      return Object.fromEntries(Object.keys(regions).map((name) => [name, Math.max(0, ...each.map((s) => s[name]))]));
    };
    const where = (page, selectors) =>
      page.evaluate(
        (names) =>
          Object.fromEntries(
            names.map((s) => {
              const r = document.querySelector(s).getBoundingClientRect();
              return [s, { x: r.x, y: r.y, width: r.width, height: r.height }];
            }),
          ),
        selectors,
      );
    // One recording: a page opened at `start`, covered, captured while `act` runs.
    const record = async (start, act, coverWith = { blur: ['.email', '.secret'], rects: [BOX] }) => {
      const context = await browser.newContext({ viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 });
      const page = await context.newPage();
      await page.goto(`${base}${start}`);
      const cover = await coverPage(page, coverWith);
      const capture = await startCapture(page, { width: 1280, height: 800, personal: true, cover });
      let thrown = null;
      let frames = [];
      let report = null;
      let marks = {};
      try {
        await page.waitForTimeout(300);
        marks = (await act(page)) || {};
        frames = await Promise.race([capture.stop(), new Promise((_, fail) => setTimeout(() => fail(new Error('stop() hung')), 8000))]);
      } catch (err) {
        thrown = err;
      }
      report = await Promise.race([capture.check(), new Promise((r) => setTimeout(() => r(null), 3000))]);
      return { page, context, capture, cover, frames, report, thrown, marks };
    };
    const done = async (run) => {
      await run.context.close();
      await run.capture.discard();
    };
    try {
      {
        // One cover per page: a second call would be silently ignored by every new document
        // (the first one's script is there first), so it is refused.
        const context = await browser.newContext({ viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 });
        const page = await context.newPage();
        await page.goto(`${base}/a`);
        await coverPage(page, { blur: ['.email'] });
        let said = '';
        try {
          await coverPage(page, { rects: [BOX] });
        } catch (err) {
          said = err.message;
        }
        check('a second coverPage on the same page is refused, plainly: one cover, with everything the recording needs', /already covered/.test(said) && /one coverPage call/.test(said), said);
        await context.close();
      }
      {
        // A clean recording across a navigation, with a dialog opening on the new page.
        const run = await record('/a', async (page) => {
          await page.goto(`${base}/b`);
          await page.waitForSelector('#d[open]');
          await page.waitForTimeout(600);
          return { opened: await page.evaluate(() => window.__openedAt) };
        });
        const seen = await sharpest(run.frames, await where(run.page, ['.email', '#plain', '#k1', '.secret']));
        const afterDialog = run.frames.filter((f) => f.t > run.marks.opened).length;
        check('a clean recording: frames written on the page navigated to, with its dialog open', run.frames.length > 3 && afterDialog > 0, `${run.frames.length} written, ${afterDialog} with the dialog open`);
        check('  the measure sees sharp words where nothing is covered', seen['#plain'] >= 120, `sharpest step ${seen['#plain']}`);
        check('  in every written frame the email is blurred, the dialog\'s key under its box, the key named inside the dialog blurred', seen['.email'] < 60 && seen['#k1'] < 60 && seen['.secret'] < 60, JSON.stringify(seen));
        check('  check() says it held, with nothing dropped for want of an answer', run.report?.ok === true && run.report.covered && run.report.broken.length === 0 && run.report.lost.overflow === 0 && run.report.lost.unconfirmed === 0 && run.report.navigations >= 1, JSON.stringify(run.report));
        await done(run);
      }
      {
        // A site that fades its popovers in: its rules reach the boxes too (they are popovers),
        // which would open at opacity 0 and take 0.6 s to show. The boxes keep their own style.
        pages['/anim'] = body(
          `<div id="tip" popover="manual" style="left:340px;top:120px;inset:auto;position:fixed;margin:0">a tip</div>
          <script>setTimeout(() => document.getElementById('tip').showPopover(), 200)</script>`,
          '<style>[popover]{opacity:0;transition:opacity .6s,display .6s allow-discrete,overlay .6s allow-discrete}:popover-open{opacity:1}@starting-style{:popover-open{opacity:0}}</style>',
        );
        const run = await record('/anim', async (page) => {
          await page.waitForTimeout(800);
          return { boxes: await page.evaluate(() => [...document.querySelectorAll('.clip-cover-box')].map((b) => getComputedStyle(b).opacity)) };
        });
        const seen = await sharpest(run.frames, await where(run.page, ['#k0', '#plain']));
        check('a page that fades its popovers in: the boxes are whole at once, and every frame is written with the key under its box', run.frames.length > 10 && seen['#k0'] < 60 && run.marks.boxes?.every((o) => o === '1'), JSON.stringify({ frames: run.frames.length, ...seen, boxes: run.marks.boxes }));
        check('  check() says the cover held throughout', run.report?.ok === true && run.report.broken.length === 0, JSON.stringify(run.report));
        await done(run);
      }
      {
        // A popover the page hides from the events goes above the boxes, and the page navigates
        // away 60 ms later: the break must still be told, not lost with the document.
        const run = await record('/b', async (page) => {
          await page.waitForSelector('#d[open]');
          await page.waitForTimeout(200);
          await page.evaluate(() => {
            window.addEventListener('beforetoggle', (event) => event.stopImmediatePropagation(), true);
            const tip = document.createElement('div');
            tip.setAttribute('popover', 'manual');
            tip.id = 'hidden-tip';
            tip.textContent = 'rc_live_HIDDEN';
            tip.style.cssText = 'position:fixed;inset:auto;left:40px;top:40px;margin:0;font:bold 22px Arial;background:#fff';
            // Inside the open modal dialog: outside it, the page is inert and could not show it.
            document.getElementById('d').append(tip);
            tip.showPopover();
            setTimeout(() => {
              location.href = '/a';
            }, 60);
          });
          await page.waitForURL('**/a');
          await page.waitForTimeout(500);
        });
        const seen = await sharpest(run.frames, { tip: { x: 40, y: 40, width: 170, height: 26 }, ...(await where(run.page, ['#plain'])) });
        check('a popover hidden from the events, then a navigation: no written frame shows what it covered', run.frames.length > 0 && seen.tip < 60, JSON.stringify({ frames: run.frames.length, ...seen }));
        check('  check() still says something went above the boxes, though the page that saw it is gone', run.report?.ok === false && run.report.broken.some((b) => b.reasons.includes('something went above the boxes')), JSON.stringify(run.report));
        await done(run);
      }
      {
        // A navigation whose new page never answers (its script never lets go): the gap must
        // not close by itself, nothing from it is written, and stop() says so.
        pages['/stuck'] = body('<script>for (;;) {}</script>');
        const run = await record('/a', async (page) => {
          await page.goto(`${base}/stuck`, { waitUntil: 'commit' });
          await page.waitForTimeout(800);
        });
        check('a navigation whose new page never answers: stop() throws, plainly', /never answered for its cover/.test(run.thrown?.message || ''), run.thrown?.message || 'no throw');
        check('  and check() says a navigation is still waiting', run.report?.ok === false && run.report.waiting === true, JSON.stringify(run.report));
        await done(run);
      }
      {
        // The page drops the adopted sheet mid-recording.
        const run = await record('/a', async (page) => {
          await page.evaluate(() => {
            document.adoptedStyleSheets = [];
          });
          await page.waitForTimeout(500);
        });
        const seen = await sharpest(run.frames, await where(run.page, ['.email', '#plain']));
        check('the page drops the blur sheet: no written frame shows the email sharp', run.frames.length > 0 && seen['.email'] < 60 && seen['#plain'] >= 120, JSON.stringify({ frames: run.frames.length, ...seen }));
        check('  check() says the sheet was dropped, the cover was put back, and the frames since were not written', run.report?.ok === false && run.report.covered === true && run.report.broken.some((b) => b.reasons.includes('the blur sheet was dropped')) && run.report.lost.broken > 0, JSON.stringify(run.report));
        await done(run);
      }
      {
        // The page hides a box mid-recording.
        const run = await record('/a', async (page) => {
          await page.evaluate(() => document.querySelector('.clip-cover-box').style.setProperty('opacity', '0', 'important'));
          await page.waitForTimeout(500);
        });
        const seen = await sharpest(run.frames, await where(run.page, ['#k0', '#plain']));
        check('the page hides a box: no written frame shows what is under it sharp', run.frames.length > 0 && seen['#k0'] < 60, JSON.stringify({ frames: run.frames.length, ...seen }));
        check('  check() says a box was hidden, and nothing from then on was written', run.report?.ok === false && run.report.broken.some((b) => b.reasons.includes('a box is hidden or changed by the page')) && run.report.lost.broken > 0, JSON.stringify(run.report));
        await done(run);
      }
    } finally {
      server.close();
      await browser.close();
    }
  }
}

section('encoding: H.264, yuv420p, +faststart, the paced length');
{
  const ffmpeg = (() => {
    try {
      return findFfmpeg();
    } catch (err) {
      return { missing: err.message };
    }
  })();
  const can = typeof ffmpeg === 'string' ? ffmpegCan(ffmpeg) : null;
  if (!can?.h264 || !can?.lavfi || !can?.drawtext) {
    console.log(`  skipped: ${typeof ffmpeg === 'string' ? `${ffmpeg} cannot make H.264 with a mark on it (${JSON.stringify(can)})` : ffmpeg.missing} — set FFMPEG to a full ffmpeg build to run this part.`);
  } else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-pacing-'));
    try {
      // A generated recording: six seconds of one flat colour, so a mark on it shows.
      const raw = path.join(dir, 'raw.mkv');
      const made = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x2050a0:s=640x400:r=30:d=6', '-c:v', 'libx264', '-qp', '0', '-preset', 'ultrafast', raw], { encoding: 'utf8' });
      check('a test recording is generated', made.status === 0, made.stderr?.slice(-300));
      const segments = [{ from: 0, to: 1000, speed: 1 }, { from: 1000, to: 5000, speed: 4 }, { from: 5000, to: 6000, speed: 1 }];
      const out = path.join(dir, 'paced.mp4');
      await encodePaced(raw, segments, out, { crf: 20, badge: true });
      const facts = mp4Facts(out);
      check('it comes out as H.264 in an MP4', facts.brand && facts.codec === 'avc1', JSON.stringify(facts));
      check('  yuv420p: 4:2:0 chroma, 8 bits', facts.chroma === '4:2:0' && facts.bitDepth === 8, `${facts.chroma}, ${facts.bitDepth} bit`);
      check('  +faststart: the index comes before the pictures', facts.faststart === true, facts.boxes.join(' '));
      check('  three seconds long: one at 1×, four at 4×, one at 1×', Math.abs(facts.duration - 3) <= 0.07, `${facts.duration.toFixed(3)} s`);
      check('  the size it was given', facts.width === 640 && facts.height === 400, `${facts.width}×${facts.height}`);
      // The average colour inside the mark's box, bottom left (its size and place follow the
      // clip's height: a margin of 3 %, the box about 9 % tall).
      const corner = (seconds, file = out) => {
        const grab = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(seconds), '-i', file, '-frames:v', '1', '-vf', 'crop=ih*0.04:ih*0.04:ih*0.045:ih-ih*0.08,scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 20 });
        return [...grab.stdout];
      };
      const flat = corner(0.5);
      const fast = corner(1.5);
      const after = corner(2.5);
      const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      check('the 4× mark shows in the bottom left while it is sped up, and not at 1×', far(flat, after) < 12 && far(flat, fast) > 25, `1×: ${flat} · 4×: ${fast} · 1× again: ${after}`);
      const topRight = (seconds) => {
        const grab = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(seconds), '-i', out, '-frames:v', '1', '-vf', 'crop=ih*0.04:ih*0.04:iw-ih*0.075:ih*0.04,scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 20 });
        return [...grab.stdout];
      };
      check('  and no longer in the top right, where a message\'s bubble sits', far(topRight(0.5), topRight(1.5)) < 12, `${topRight(0.5)} · ${topRight(1.5)}`);

      const cropped = path.join(dir, 'cropped.mp4');
      await encodePaced(raw, segments, cropped, { badge: false, crop: [{ t: 0, x: 0, y: 0, width: 640, height: 400 }, { t: 1200, x: 160, y: 100, width: 320, height: 200 }, { t: 3000, x: 320, y: 200, width: 320, height: 200 }], size: { width: 320, height: 200 } });
      const croppedFacts = mp4Facts(cropped);
      check('a camera: the whole frame, then a box it moves across, all at the size asked for', croppedFacts.codec === 'avc1' && croppedFacts.width === 320 && croppedFacts.height === 200 && Math.abs(croppedFacts.duration - 3) <= 0.07, `${croppedFacts.width}×${croppedFacts.height}, ${croppedFacts.duration.toFixed(3)} s`);

      // Without +faststart the index is written after the pictures, and mp4Facts says so.
      const slow = path.join(dir, 'slow.mp4');
      spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', raw, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', slow]);
      const slowFacts = mp4Facts(slow);
      check('an MP4 written without +faststart is read as such', slowFacts.codec === 'avc1' && slowFacts.faststart === false && slowFacts.boxes.indexOf('mdat') < slowFacts.boxes.indexOf('moov'), slowFacts.boxes.join(' '));
      const rgb = path.join(dir, 'rgb.mp4');
      spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', raw, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv444p', rgb]);
      check('  and one in 4:4:4 is not taken for yuv420p', mp4Facts(rgb).chroma === '4:4:4', mp4Facts(rgb).chroma);

      // The poster: the frame showing at a moment, cut to a box, at that box's size.
      const still = path.join(dir, 'frame.jpg');
      spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x400', '-frames:v', '1', still]);
      const poster = path.join(dir, 'poster.jpg');
      posterFrom([{ file: still, t: 0 }], 50, { x: 100, y: 60, width: 320, height: 200 }, poster, { ffmpeg });
      check('posterFrom cuts the frame to the box, at the box\'s size', JSON.stringify(jpegSize(fs.readFileSync(poster))) === '{"width":320,"height":200}');
      const sized = path.join(dir, 'poster-sized.jpg');
      posterFrom([{ file: still, t: 0 }], 50, { x: 0, y: 0, width: 640, height: 400 }, sized, { ffmpeg, size: { width: 320, height: 200 } });
      check('  and a box bigger than the clip is scaled to the clip\'s size', JSON.stringify(jpegSize(fs.readFileSync(sized))) === '{"width":320,"height":200}');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  let refused = '';
  try {
    await encodePaced('nothing.webm', [{ from: 0, to: 1000, speed: 1 }], path.join(os.tmpdir(), 'never.mp4'), { ffmpeg: process.execPath });
  } catch (err) {
    refused = err.message;
  }
  check('an ffmpeg that cannot make H.264 is refused in a plain sentence that says what to set', /cannot make the clips/.test(refused) && /FFMPEG/.test(refused), refused);
}

console.log(failures === 0 ? '\n\x1b[32mThe clips are paced and encoded as they should be.\x1b[0m\n' : `\n\x1b[31m${failures} check(s) failed.\x1b[0m\n`);
process.exit(failures === 0 ? 0 : 1);

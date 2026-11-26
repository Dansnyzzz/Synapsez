// The clips' pacing and encoding (scripts/clip-pacing.mjs, 1.36.0 Task 3): key moments at
// normal speed with a beat either side, everything between at 4×, long pauses cut short,
// smooth ramps at the joins; and what comes out is H.264 in an MP4 a phone can play.
//
//   node test/clip-pacing.test.mjs
//
// The encode needs an ffmpeg that can make H.264 (Playwright's own cannot: it has VP8 and
// PNG only). It is found as the recorder finds it, FFMPEG first; with none, that part says
// it was skipped and why, and the pacing checks still run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const { pacedSegments, encodePaced, findFfmpeg, ffmpegCan, outputMs, toOutputMs, mp4Facts, badgeTimes } = await import('../scripts/clip-pacing.mjs');

let failures = 0;
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) failures += 1;
};
const section = (name) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const at = (segments, t) => segments.find((s) => s.from <= t && t < s.to);
const show = (segments) => segments.map((s) => `${Math.round(s.from)}-${Math.round(s.to)}@${+s.speed.toFixed(2)}`).join(' ');

section('pacing: what matters at 1×, the rest at 4×');
{
  // A scene's log: the page loads, the pointer travels, three presses, typing between,
  // and a two-second wait after the second press.
  const events = [
    { t: 0, kind: 'load' },
    { t: 1000, kind: 'move' },
    { t: 3000, kind: 'key' },
    { t: 4000, kind: 'type' },
    { t: 8000, kind: 'key' },
    { t: 9000, kind: 'idle' },
    { t: 11000, kind: 'move' },
    { t: 13000, kind: 'key' },
    { t: 14000, kind: 'idle' },
  ];
  const segments = pacedSegments(events);
  check('the segments run end to end, from the first event to the last, with no gap or overlap', segments[0].from === 0 && segments.at(-1).to === 14000 && segments.every((s, i) => i === 0 || s.from === segments[i - 1].to) && segments.every((s) => s.to > s.from), show(segments));
  for (const key of [3000, 8000, 13000]) {
    check(`  the press at ${key} ms plays at 1×, and so do the 600 ms either side`, [key - 600, key - 1, key, key + 599].every((t) => at(segments, t)?.speed === 1), show(segments));
  }
  check('  just outside a key moment\'s beat it is already speeding up', at(segments, 3600 + 1)?.speed > 1 && at(segments, 2400 - 1)?.speed > 1, show(segments));
  check('everything between plays at 4×', [500, 1500, 5000, 6000, 6500, 11500].every((t) => at(segments, t)?.speed === 4), show(segments));
  const pause = at(segments, 10000);
  check('a two-second pause is cut to 300 ms', pause && pause.from === 9000 && pause.to === 11000 && Math.abs((pause.to - pause.from) / pause.speed - 300) < 1e-6, JSON.stringify(pause));
  // A join between 1× and 4× goes through speeds in between, each step a small one.
  const join = segments.filter((s) => s.from >= 3600 && s.from < 4600).map((s) => s.speed);
  const down = segments.filter((s) => s.to > 6400 && s.to <= 7400).map((s) => s.speed);
  const smooth = (list) => list.length >= 3 && list.every((v, i) => i === 0 || Math.abs(v - list[i - 1]) <= 0.75);
  check('the join after a key moment ramps up through the speeds between, never a jump', join[0] > 1 && join[0] < 2 && join.some((v) => v === 4) && smooth([1, ...join]) && join.every((v, i) => i === 0 || v >= join[i - 1]), join.join(' → '));
  check('  and the one before the next ramps back down', down.at(-1) > 1 && down.at(-1) < 2 && smooth([...down, 1]) && down.every((v, i) => i === 0 || v <= down[i - 1]), down.join(' → '));
  check('a short run between two beats is not worth speeding up: it plays at 1×', at(segments, 8800)?.speed === 1 && at(segments, 13800)?.speed === 1, show(segments));
  const total = segments.reduce((sum, s) => sum + (s.to - s.from) / s.speed, 0);
  check('outputMs adds up what each segment lasts once paced', Math.abs(outputMs(segments) - total) < 1e-6 && total < 14000 / 2, `${Math.round(total)} ms from 14000`);
  check('toOutputMs maps a moment of the recording to its moment in the clip', toOutputMs(segments, 0) === 0 && Math.abs(toOutputMs(segments, 14000) - total) < 1e-6 && Math.abs(toOutputMs(segments, 11000) - toOutputMs(segments, 9000) - 300) < 1e-6);

  const short = pacedSegments([{ t: 0, kind: 'load' }, { t: 2000, kind: 'key' }, { t: 4000, kind: 'idle' }, { t: 5400, kind: 'move' }, { t: 8000, kind: 'key' }, { t: 9000, kind: 'idle' }]);
  check('a pause of 1.4 s is not cut: it is sped through like the rest', at(short, 4700)?.speed === 4, show(short));
  const long = pacedSegments([{ t: 0, kind: 'load' }, { t: 2000, kind: 'key', ms: 2500 }, { t: 7000, kind: 'idle' }]);
  check('a key moment that lasts (ms) is 1× from its start to its end, with the beat either side', [1400, 2000, 4000, 4500, 5099].every((t) => at(long, t)?.speed === 1), show(long));
  const custom = pacedSegments(events, { keyHoldMs: 300, fast: 3, maxPauseMs: 1000, cutPauseToMs: 200 });
  check('the defaults can be changed: a shorter beat, 3×, a pause cut to 200 ms', at(custom, 2650)?.speed > 1 && at(custom, 5000)?.speed === 3 && Math.abs((10000 - 9000 + 1000) / at(custom, 10000).speed - 200) < 1e-6, show(custom));
  const unsorted = pacedSegments([...events].reverse());
  check('the log may come in any order', show(unsorted) === show(segments));
  const badge = badgeTimes(segments);
  check('the segments say what each is: a key moment, a ramp, the fast stretch, a cut wait', segments.every((s) => ({ key: s.speed === 1, ramp: s.speed > 1 && s.speed < 4, fast: s.speed === 4, cut: s.speed > 4 })[s.kind]) && ['key', 'ramp', 'fast', 'cut'].every((k) => segments.some((s) => s.kind === k)), show(segments));
  // A run of short fast stretches spends more time in its ramps than at 4×: the mark still says 4×.
  const brisk = pacedSegments([{ t: 0, kind: 'key' }, { t: 2200, kind: 'key' }, { t: 4400, kind: 'key' }, { t: 5000, kind: 'idle' }]);
  check('  the mark says the speed of the fast stretches, not of a ramp', badgeTimes(brisk).text === '4×', `${badgeTimes(brisk).text} · ${show(brisk)}`);
  check('the 4× mark is shown only while sped up, never during a key moment', badge.text === '4×' && badge.spans.length > 0 && badge.spans.every(([a, b]) => b > a && [3000, 8000, 13000].every((key) => { const k = toOutputMs(segments, key) / 1000; return k < a || k > b; })), JSON.stringify(badge));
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
      // The average colour inside the mark's box, top right (its size and place follow the
      // clip's height: a margin of 3 %, the box about 9 % tall).
      const corner = (seconds) => {
        const grab = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(seconds), '-i', out, '-frames:v', '1', '-vf', 'crop=ih*0.04:ih*0.04:iw-ih*0.075:ih*0.04,scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 20 });
        return [...grab.stdout];
      };
      const flat = corner(0.5);
      const fast = corner(1.5);
      const after = corner(2.5);
      const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      check('the 4× mark shows while it is sped up, and not at 1×', far(flat, after) < 12 && far(flat, fast) > 25, `1×: ${flat} · 4×: ${fast} · 1× again: ${after}`);

      const cropped = path.join(dir, 'cropped.mp4');
      await encodePaced(raw, segments, cropped, { badge: false, crop: [{ t: 0, x: 0, y: 0, width: 640, height: 400 }, { t: 1200, x: 160, y: 100, width: 320, height: 200 }, { t: 3000, x: 320, y: 200, width: 320, height: 200 }], size: { width: 320, height: 200 } });
      const croppedFacts = mp4Facts(cropped);
      check('a camera: the whole frame, then a box it moves across, all at the size asked for', croppedFacts.codec === 'avc1' && croppedFacts.width === 320 && croppedFacts.height === 200 && Math.abs(croppedFacts.duration - 3) <= 0.07, `${croppedFacts.width}×${croppedFacts.height}, ${croppedFacts.duration.toFixed(3)} s`);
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

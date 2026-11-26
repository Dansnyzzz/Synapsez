// Pacing, capture and encoding for the app's clips (1.36.0): the guide's step clips
// (scripts/record-onboarding.mjs) and the provider key clips (Task 4) both use it, so
// nothing here knows about either one's scenes.
//
// Fast through the dull parts, normal speed for what matters (owner, 2026-11-23: "tôi muốn
// clip tua nhanh (những khúc quan trọng)"). A recording logs what happens as `{ t, kind }`
// (ms from the start of the recording): `key` for a moment that matters (the button
// pressed, the menu that opens, the file that appears), and `idle`, `move`, `type`, `load`
// for the rest. A key moment plays at 1× with a beat before and after it, everything
// between at 4×, a long wait is cut short, and the speed changes in small steps rather
// than jumping. A small "4×" mark shows in a corner while a clip is sped up; there is no
// caption.
//
// Encoded as H.264 in an MP4 (yuv420p, +faststart) at a quality, not a byte cap: MP4 plays
// on iOS Safari, where WebM does not reliably.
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

// Start keeping every frame the page draws, as JPEG files with the time each was drawn.
// The browser must be launched with CAPTURE_ARGS and the context given
// `deviceScaleFactor: CAPTURE_SCALE`. `stop()` resolves to the frames once all are written.
// A frame of another size is dropped: a clipped `page.screenshot` sends a few of its own
// through the screencast, and one would stop the encode.
export async function startCapture(page, { width, height, quality = 92, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-frames-')) }) {
  const frames = [];
  const writes = [];
  await page.screencast.start({
    size: { width, height },
    quality,
    onFrame: ({ data, timestamp }) => {
      const drawn = jpegSize(data);
      if (drawn && (drawn.width !== width || drawn.height !== height)) return;
      const file = path.join(dir, `${String(frames.length).padStart(6, '0')}.jpg`);
      frames.push({ file, t: timestamp });
      writes.push(fs.promises.writeFile(file, data));
    },
  });
  return {
    dir,
    async stop() {
      await page.screencast.stop();
      await Promise.all(writes);
      return frames;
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
// pixels), so it is the clip's own picture at its own size.
export function posterFrom(frames, t, rect, outJpg, { ffmpeg = findFfmpeg(), quality = 2 } = {}) {
  const frame = frames.filter((f) => f.t <= t).at(-1) || frames[0];
  if (!frame) throw new Error('No frame to take the poster from.');
  const run = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', frame.file, '-vf', `crop=${rect.width}:${rect.height}:${rect.x}:${rect.y}`, '-q:v', String(quality), path.resolve(outJpg)], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`ffmpeg could not make the poster: ${String(run.stderr).slice(-400)}`);
  return outJpg;
}

// ── pacing ───────────────────────────────────────────────────────────
//
// `events` in any order; the first and last mark where the recording starts and ends.
// A `key` event may carry `ms`, for a moment that lasts (the levels of a menu read out).
// Returns segments end to end, `{ from, to, speed, kind }` in recording ms; `kind` says
// what each is ('key', 'ramp', 'fast' or 'cut'), so the mark can say the speed the clip
// runs at rather than one a ramp passes through.
//
// Beyond the four the brief names: `rampMs` (recording time each join takes, in
// `rampSteps` equal steps) and `minFastMs` (a run between two beats shorter than this
// plays at 1×: sped up, it would be a twitch).
export function pacedSegments(events, { keyHoldMs = 600, fast = 4, maxPauseMs = 1500, cutPauseToMs = 300, rampMs = 480, rampSteps = 4, minFastMs = 600 } = {}) {
  const list = [...events].sort((a, b) => a.t - b.t);
  if (list.length < 2) return [];
  const start = list[0].t;
  const end = list.at(-1).t;
  if (!(end > start)) return [];

  // The key moments, each with its beat, merged where they touch.
  const keys = [];
  for (const e of list) {
    if (e.kind !== 'key') continue;
    const from = Math.max(start, e.t - keyHoldMs);
    const to = Math.min(end, e.t + (e.ms || 0) + keyHoldMs);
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

  // Too short to be worth speeding up: played as it was.
  for (const p of pieces) if (p.kind === 'fast' && p.to - p.from < minFastMs) p.kind = 'key';

  const out = [];
  const push = (from, to, speed, kind) => {
    if (to <= from) return;
    const last = out.at(-1);
    if (last && last.speed === speed && last.kind === kind && last.to === from) last.to = to;
    else out.push({ from, to, speed, kind });
  };
  const steps = (n) => Array.from({ length: n }, (_, i) => 1 + ((fast - 1) * (i + 1)) / (n + 1));
  pieces.forEach((p, i) => {
    if (p.kind === 'key') return push(p.from, p.to, 1, 'key');
    if (p.kind === 'pause') return push(p.from, p.to, (p.to - p.from) / cutPauseToMs, 'cut');
    // A ramp only where it meets 1×: a still pause shows no change of speed.
    const rampIn = pieces[i - 1]?.kind === 'key';
    const rampOut = pieces[i + 1]?.kind === 'key';
    const room = (p.to - p.from) / ((rampIn ? 1 : 0) + (rampOut ? 1 : 0) || 1);
    const ramp = Math.min(rampMs, room);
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

// When the "4×" mark shows, in the clip's seconds, and what it says: wherever the clip
// runs at twice its speed or more, unless only for a blink (a cut wait between two key
// moments). It says the speed of the fast stretches (`kind: 'fast'`), not one a ramp
// passes through or a cut wait's; for segments made elsewhere, the fastest that is not a cut.
export function badgeTimes(segments, { minMs = 400 } = {}) {
  const spans = [];
  let at = 0;
  for (const s of segments) {
    const lasts = (s.to - s.from) / s.speed;
    if (s.speed >= 2) {
      const last = spans.at(-1);
      if (last && Math.abs(last[1] - at) < 1e-6) last[1] = at + lasts;
      else spans.push([at, at + lasts]);
    }
    at += lasts;
  }
  const fast = segments.filter((s) => s.kind === 'fast').map((s) => s.speed);
  const other = segments.filter((s) => s.kind !== 'cut' && s.speed >= 2).map((s) => s.speed);
  const speed = Math.max(...(fast.length ? fast : other.length ? other : segments.map((s) => s.speed)));
  return {
    text: `${Number(speed.toFixed(1))}×`,
    spans: spans.filter(([a, b]) => b - a >= minMs).map(([a, b]) => [a / 1000, b / 1000]),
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
// Boxes of one size in a row are one shot the camera eases across; a box of another size
// starts a new shot, cut to. Every shot is scaled to `size` (by default the first box's).
function cameraFilters(crop, segments, size, input) {
  if (!crop) return { chains: [], out: input, size };
  const shots = (Array.isArray(crop) ? crop : [{ t: segments[0].from, ...crop }]).map((s) => ({ ...s, at: toOutputMs(segments, s.t ?? segments[0].from) / 1000 }));
  shots[0].at = 0;
  const groups = [];
  for (const s of shots) {
    const last = groups.at(-1);
    if (last && last.width === s.width && last.height === s.height) last.stops.push(s);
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
// output's), `ffmpeg` (which binary), `preset`.
export async function encodePaced(rawPath, segments, outMp4, { crf = 20, badge = true, crop = null, fps = 30, size = null, ffmpeg = null, preset = 'slow' } = {}) {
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
  const chains = [`[0:v]trim=start=${num(first)}:end=${num(last)},settb=1/90000,setpts='(${warp})/TB',fps=${fps}[paced]`];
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
      steps.push(`drawtext=fontfile='${path.basename(font)}':text='${badge === true ? text : String(badge).replace(/[\\':%]/g, '')}':expansion=none:fontcolor=white:fontsize=${fontsize}:box=1:boxcolor=black@0.6:boxborderw=${pad}:x=w-tw-${margin + pad}:y=${margin + pad}:enable='${when}'`);
    }
  }
  steps.push('scale=out_color_matrix=bt709:out_range=tv', 'format=yuv420p');
  chains.push(`[${tail}]${steps.join(',')}[v]`);
  tail = 'v';
  const concat = /\.ffconcat$/i.test(rawPath) ? ['-f', 'concat', '-safe', '0'] : [];
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    ...concat, '-i', path.resolve(rawPath),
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

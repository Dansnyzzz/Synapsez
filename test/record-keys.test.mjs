// The key clips' recorder (scripts/record-keys.mjs, 1.36.0 Task 4), run against a page of its own:
// a keys page with a made-up email, name, picture and key on it, served by the browser's own
// routing (no port, no network, no sign-in), and driven through the recorder's real steps.
//
//   npm run test:record-keys        the fast tier, in npm test's chain: seconds. The options, the
//                                   OCR matcher, the terminal, keepClip, the blur list and the
//                                   marker on a page of their own, the form's fields, the create
//                                   button's shapes, the profile's lock, the run's clean-up.
//   npm run test:record-keys:full   all of that, then the slow tier: the deletion matrix, the runs
//                                   that end before a frame, the recordings and the by-hand run.
//                                   Minutes. Run it before reporting, and whenever
//                                   scripts/record-keys.mjs, scripts/clip-pacing.mjs or
//                                   scripts/ocr-frames.ps1 change: npm test does not.
//
// The recordings need Chrome, a full ffmpeg (FFMPEG, as the recorder finds it) and the OCR
// engine Windows has; with one missing, that part says it was skipped and why, and the rest
// still runs. The check() failure needs Chrome only. The fixture answers at once, so the
// recorder's fixed waits are shortened for it (TIMING): what is tested is the order of things,
// not how long a real site takes.
/* global OffscreenCanvas, createImageBitmap */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const R = await import('../scripts/record-keys.mjs');
const { CAPTURE_ARGS, mp4Facts, jpegSize, readTick, findFfmpeg, ffmpegCan, pacedSegments, fastSeconds } = await import('../scripts/clip-pacing.mjs');
const { PROVIDER_FACTS } = await import('../public/js/provider-facts.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) failures += 1;
};
const section = (name) => console.log(`\n\x1b[1m${name}\x1b[0m`);
// The slow tier (npm run test:record-keys:full), or the fast one alone (npm test).
const FULL = process.argv.includes('--full');
const tierStarted = Date.now();
const temps = () => new Set(fs.readdirSync(os.tmpdir()).filter((n) => /^(clip|keys)-(frames|ocr)-/.test(n)));
const tempsBefore = temps();
// The folders of frames made since `before`, once any just deleted is gone: on Windows a folder
// deleted while another process (a virus scanner) still holds a file in it stays listed a moment.
const framesLeft = async (before) => {
  for (const until = Date.now() + 3000; ; await new Promise((r) => setTimeout(r, 200))) {
    const left = [...temps()].filter((n) => !before.has(n));
    if (!left.length || Date.now() >= until) return left;
  }
};

section('which providers: the five, and nothing else');
{
  check('the five of the plan, Kilo left out', JSON.stringify(R.PROVIDER_IDS) === JSON.stringify(['openrouter', 'orcarouter', 'google', 'runcrate', 'coarena']), R.PROVIDER_IDS.join(' '));
  check('no option: all five; --provider=<id> one of them, in any case', JSON.stringify(R.providersFrom([])) === JSON.stringify(R.PROVIDER_IDS) && JSON.stringify(R.providersFrom(['--provider=google'])) === '["google"]' && JSON.stringify(R.providersFrom(['--provider=CoArena'])) === '["coarena"]');
  const refused = (argv) => {
    try {
      R.providersFrom(argv);
      return '';
    } catch (err) {
      return err.message;
    }
  };
  check('anything else is refused plainly, naming the five', /^No provider called kilo\. The providers are: openrouter, orcarouter, google, runcrate, coarena\.$/.test(refused(['--provider=kilo'])) && /No provider called/.test(refused(['--provider='])) && /Unknown option --fast/.test(refused(['--fast'])), refused(['--provider=kilo']));
  const run = spawnSync(process.execPath, [path.join(root, 'scripts', 'record-keys.mjs'), '--provider=kilo'], { cwd: root, encoding: 'utf8', timeout: 60000 });
  check('  and from the command line it says so and stops, before anything opens', run.status === 1 && /No provider called kilo/.test(run.stderr) && !run.stdout.trim(), `exit ${run.status}: ${run.stderr.trim()}`);
  // `npm run keys:record google` hands the script a bare word; `npm run keys:record
  // --provider=google`, without npm's --, hands it nothing and sets npm_config_provider. Neither
  // may record all five in silence.
  check('a bare word is refused, with the command that does what it meant', /^Unknown argument google\. To record one provider: npm run keys:record -- --provider=google/.test(refused(['google'])), refused(['google']));
  const viaNpm = (value, argv = []) => {
    try {
      return JSON.stringify(R.providersFrom(argv, { npm_config_provider: value }));
    } catch (err) {
      return err.message;
    }
  };
  check('--provider without npm\'s --: taken as meant when valid, refused plainly when not, and when the line says otherwise', viaNpm('google') === '["google"]' && /^No provider called kilo\./.test(viaNpm('kilo')) && /^No provider called \(nothing\)/.test(viaNpm('true')) && /npm_config_provider|--provider=openrouter and --provider=google/.test(viaNpm('google', ['--provider=openrouter'])) && JSON.stringify(R.providersFrom([], {})) === JSON.stringify(R.PROVIDER_IDS), `${viaNpm('google')} · ${viaNpm('kilo')} · ${viaNpm('google', ['--provider=openrouter'])}`);
  // --by-hand (the owner, 2026-11-27: "why not record while I do it?"), with --provider or alone;
  // before npm's -- it reaches the script as npm_config_by_hand.
  const opts = (argv, env = {}) => {
    try {
      return JSON.stringify(R.runOptions(argv, env));
    } catch (err) {
      return err.message;
    }
  };
  check('--by-hand records by hand, with --provider or for all five; npm\'s own form too; the automatic run stays the default', opts(['--by-hand', '--provider=google']) === '{"ids":["google"],"byHand":true}' && opts(['--by-hand']) === `{"ids":${JSON.stringify(R.PROVIDER_IDS)},"byHand":true}` && opts([], { npm_config_by_hand: 'true' }) === `{"ids":${JSON.stringify(R.PROVIDER_IDS)},"byHand":true}` && opts(['--provider=coarena']) === '{"ids":["coarena"],"byHand":false}' && JSON.stringify(R.providersFrom(['--by-hand'], {})) === JSON.stringify(R.PROVIDER_IDS), `${opts(['--by-hand', '--provider=google'])} · ${opts([], { npm_config_by_hand: 'true' })}`);
  const bare = spawnSync(process.execPath, [path.join(root, 'scripts', 'record-keys.mjs'), 'google'], { cwd: root, encoding: 'utf8', timeout: 60000 });
  const swallowed = spawnSync(process.execPath, [path.join(root, 'scripts', 'record-keys.mjs')], { cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, npm_config_provider: 'kilo' } });
  check('  from the command line too: both stop before anything opens', bare.status === 1 && /Unknown argument google/.test(bare.stderr) && swallowed.status === 1 && /No provider called kilo/.test(swallowed.stderr) && !bare.stdout.trim() && !swallowed.stdout.trim(), `${bare.status}: ${bare.stderr.trim()} · ${swallowed.status}: ${swallowed.stderr.trim()}`);

  // The keys page of each, as the guide names it (provider-facts.js, and GUIDES for Google).
  const guide = Object.fromEntries(PROVIDER_FACTS.map((f) => [f.id, f.guide.page]));
  guide.google = /google: \{ id: 'google', url: '([^']+)'/.exec(fs.readFileSync(path.join(root, 'public/js/onboarding-keys.js'), 'utf8'))?.[1];
  const pages = R.PROVIDER_IDS.map((id) => [id, R.PROVIDERS[id].keysPage.replace(/^https:\/\//, ''), guide[id]]);
  check("each records the keys page the guide sends a person to", pages.every(([, page, want]) => page === want), JSON.stringify(pages));
  // OpenRouter's /settings/keys takes a signed-in owner to their workspace's keys page (the owner's
  // screenshot, 2026-11-27: "Keys | Settings | OpenRouter" at /workspaces/default/keys); both
  // forms are its keys page.
  check("  OpenRouter's keys page in both its forms: the guide's, and where it takes a signed-in owner", R.PROVIDERS.openrouter.keysPage === 'https://openrouter.ai/settings/keys' && JSON.stringify(R.PROVIDERS.openrouter.alsoAt) === '["https://openrouter.ai/workspaces/default/keys"]', JSON.stringify(R.PROVIDERS.openrouter.alsoAt));
  check('each blurs the shared list and nothing more, and has no box: only what shows an API key (owner, 2026-11-27)', R.PROVIDER_IDS.every((id) => JSON.stringify(R.PROVIDERS[id].blur) === JSON.stringify(R.BASE_BLUR) && (R.PROVIDERS[id].rects || []).length === 0), R.PROVIDER_IDS.filter((id) => JSON.stringify(R.PROVIDERS[id].blur) !== JSON.stringify(R.BASE_BLUR) || (R.PROVIDERS[id].rects || []).length).join(' '));
  check('  its boxes inside the window, and every step named and of a known kind', R.PROVIDER_IDS.every((id) => (R.PROVIDERS[id].rects || []).every((r) => r.x >= 0 && r.y >= 0 && r.x + r.width <= R.SIZE.width && r.y + r.height <= R.SIZE.height) && R.PROVIDERS[id].steps.every((s) => ['press', 'type', 'hand', 'set'].includes(s.do) && (s.do === 'hand' ? typeof s.say === 'function' : s.do === 'set' ? s.fields.length > 0 && s.fallback?.do === 'hand' : s.name && s.find.length))));
  check('  each makes one key, and shows the press that copies it, its poster there', R.PROVIDER_IDS.every((id) => R.PROVIDERS[id].steps.filter((s) => s.creates).length === 1 && R.PROVIDERS[id].steps.at(-1).name === 'Copy' && R.PROVIDERS[id].steps.at(-1).poster));
  check('the window is the step clips\' 1024×640 and the box 736×460 (a 1472×920 clip)', R.SIZE.width === 1024 && R.SIZE.height === 640 && R.BOX.width === 736 && R.BOX.height === 460);

  // CoArena: nothing that asks for more is pressed, and the request for higher limits is stopped.
  const co = R.PROVIDERS.coarena;
  const said = [];
  const route = (method) => {
    const done = { aborted: null, fell: false };
    return { done, request: () => ({ method: () => method }), abort: async (why) => (done.aborted = why), fallback: async () => (done.fell = true) };
  };
  const post = route('POST');
  const get = route('GET');
  await co.guard.handler((line) => said.push(line))(post);
  await co.guard.handler((line) => said.push(line))(get);
  check('CoArena: a POST to /limits/requests is stopped before it leaves; anything else goes on', co.guard.url.test('https://coarena.ai/api/v1/limits/requests') && co.guard.url.test('https://coarena.ai/api/v1/limits/requests?x=1') && !co.guard.url.test('https://coarena.ai/api/v1/limits') && post.done.aborted && !post.done.fell && get.done.fell && !get.done.aborted && said.length === 1, JSON.stringify({ post: post.done, get: get.done, said }));
  check('  and no step presses a button that names limits or an upgrade', co.never.test('Request higher limits') && co.never.test('Upgrade') && co.never.test('Yêu cầu tăng hạn mức') && !co.never.test('Create key'));

  // It only drives pages: no clipboard, no key field's text, no cookies or storage, no calls.
  // Read as LF: a Windows checkout with core.autocrlf (.gitattributes leaves .mjs to it) writes
  // CRLF, and the marker would not be found by its closing line.
  const whole = fs.readFileSync(path.join(root, 'scripts/record-keys.mjs'), 'utf8').replace(/\r\n/g, '\n');
  // The in-page marker (markKeys) reads the page's own text and box values to mark a key where it
  // shows: in the page, never out of it. The rest of the recorder reads none of that.
  const markerAt = whole.indexOf('export const markKeys = ');
  const marker = markerAt >= 0 ? whole.slice(markerAt, whole.indexOf('\n};\n', markerAt) + 4) : '';
  const source = marker ? whole.replace(marker, '') : whole;
  check('the in-page marker hands nothing out: no binding, no console, no message, no request, and a mark that holds no text (the mark of a key, or a start left sharp so the OCR reads it)', marker.length > 200 && !/__\w+\(|console\.|postMessage|fetch\(|sendBeacon|XMLHttpRequest/.test(marker) && [...marker.matchAll(/setAttribute\(([^)]*)\)/g)].every((m) => ["'data-clip-key', ''", "sharp, ''"].includes(m[1])), marker ? [...marker.matchAll(/setAttribute\(([^)]*)\)/g)].map((m) => m[1]).join(' | ') : 'no markKeys');
  const reads = source.match(/navigator\.clipboard|clipboard-read|\.(textContent|innerText|innerHTML|outerHTML|inputValue|allTextContents|allInnerTexts|textContents)\b|\.cookies\(|storageState|localStorage|sessionStorage|indexedDB|\bfetch\(|https?\.request|\.value\b/g) || [];
  check('the recorder reads no clipboard, no text of a field, no cookie or storage, and calls nothing', reads.length === 0, reads.join(' '));
  check('  the key is named ephapse-guide, with no date (owner, 2026-11-27); the day is the one on this machine, for clips.json', R.KEY_NAME === 'ephapse-guide' && R.keyName() === 'ephapse-guide' && R.today(new Date(2026, 0, 5)) === '2026-01-05', `${R.KEY_NAME} ${R.keyName?.()}`);
  // Outside Windows, Chrome's SingletonLock points at "<host>-<pid>", and a host's name may hold
  // dashes of its own.
  const holder = (link) => JSON.stringify(typeof R.lockHolder === 'function' ? R.lockHolder(link) : 'no lockHolder');
  check("the profile's lock outside Windows: its host and process read from the link, a dashed host too", holder('studio-mac-12345') === '{"host":"studio-mac","pid":12345}' && holder('box-7') === '{"host":"box","pid":7}' && holder('nonsense') === 'null', `${holder('studio-mac-12345')} ${holder('nonsense')}`);
  check('  .recordings/ is kept out of git', /^\.recordings\/$/m.test(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')));

  // Two tiers: the full run took about fifteen minutes, and the gate runs all of npm test as one
  // step of twenty. The fast tier is in the chain; the slow one is a script of its own, named
  // where the other test scripts are.
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  check('two tiers: the fast one in npm test, the slow one on its own as npm run test:record-keys:full, and the README says when to run it', pkg.scripts['test:record-keys'] === 'node test/record-keys.test.mjs' && pkg.scripts['test:record-keys:full'] === 'node test/record-keys.test.mjs --full' && / node test\/record-keys\.test\.mjs && /.test(pkg.scripts.test) && !/record-keys\.test\.mjs --full/.test(pkg.scripts.test) && /npm run test:record-keys:full[\s\S]{0,400}record-keys\.mjs, clip-pacing\.mjs or ocr-frames\.ps1/.test(readme), JSON.stringify({ fast: pkg.scripts['test:record-keys'], full: pkg.scripts['test:record-keys:full'] }));
  check("  the recorder's fixed waits are its own, each one shortened for a fixture by name", JSON.stringify(R.TIMING) === '{"settle":1200,"absent":2000,"afterClick":1500,"idle":15000,"refusal":6000}' && Object.isFrozen(R.TIMING), JSON.stringify(R.TIMING));
}

{
  // The owner's terminal: question after question, with no listener left behind by each (a
  // long run printed MaxListenersExceededWarning); a closed input answers "skip".
  const { PassThrough } = await import('node:stream');
  const warned = [];
  const listen = (w) => warned.push(w.name);
  process.on('warning', listen);
  const input = new PassThrough();
  const term = typeof R.terminal === 'function' ? R.terminal({ input, output: new PassThrough() }) : null;
  const answers = [];
  for (let i = 0; i < 15 && term; i += 1) {
    const answer = term.ask(`question ${i}`);
    input.write(`answer ${i}\n`);
    answers.push(await answer);
  }
  const pending = term?.ask('the last');
  term?.close();
  const last = await pending;
  await new Promise((r) => setImmediate(r));
  process.off('warning', listen);
  check('fifteen questions in a row leave no listener behind, and a closed input answers skip', !!term && answers.length === 15 && answers[14] === 'answer 14' && last === 'skip' && !warned.includes('MaxListenersExceededWarning') && term.listeners() <= 2, JSON.stringify({ answers: answers.length, last, warned, listeners: term?.listeners?.() }));

  // Piped from another process (the controller runs the recording; the owner only signs in):
  // each question is printed whole and says what it needs. One that needs a hand in the window
  // lets go of every line sent before it was printed, and says so: an early Enter must not pass a
  // step the owner has not done. One that needs only Enter takes a line sent ahead. A closed input
  // says so and skips. At a keyboard, an Enter typed before a question is let go.
  const printed = (stream) => {
    let text = '';
    stream.on('data', (d) => (text += d));
    return () => text;
  };
  const pipeIn = new PassThrough();
  const pipeOut = new PassThrough();
  const shown = printed(pipeOut);
  const piped = R.terminal({ input: pipeIn, output: pipeOut });
  pipeIn.write('early\n');
  await new Promise((r) => setImmediate(r));
  const asking = piped.ask('Sign in to OpenRouter in this window, then press Enter here.', { hand: true });
  pipeIn.write('first\n');
  const one = await asking;
  pipeIn.write('ahead\n');
  await new Promise((r) => setImmediate(r));
  const two = await piped.ask("OpenRouter's keys page does not show it yet.", { hand: false });
  pipeIn.end();
  const three = await piped.ask('A third question.', { hand: true });
  const log = shown();
  check('piped: a question that needs a hand lets go of a line sent before it was printed, saying so, and takes the next; each printed whole', one === 'first' && log.includes('\n(1 line sent before this question was let go: it needs your hand in the window first.)\n[needs a hand in the window] Sign in to OpenRouter in this window, then press Enter here.\n> first\n'), JSON.stringify(log));
  check('  and one that needs only Enter takes a line sent ahead', two === 'ahead' && log.includes("[press Enter to go on] OpenRouter's keys page does not show it yet.\n> ahead\n"), JSON.stringify(log));
  check('  and a closed input skips, saying so', three === 'skip' && log.includes('[needs a hand in the window] A third question.\n> skip (the input is closed)\n'), JSON.stringify(log.slice(-90)));
  const keys = new PassThrough();
  keys.isTTY = true;
  const typed = R.terminal({ input: keys, output: new PassThrough() });
  keys.write('stray\n');
  await new Promise((r) => setImmediate(r));
  const asked = typed.ask('After a stray Enter?', { hand: false });
  keys.write('meant\n');
  check('  at a keyboard, an Enter typed before a question is let go', (await asked) === 'meant');
  typed.close();
}

{
  // A window that will not open for one provider (its profile still held, Chrome failing) leaves
  // that provider out, and the run goes on to the next and to its closing summary, the by-hand
  // delete lines included; every window that opened is closed.
  const said = [];
  const launched = [];
  const closed = [];
  const run = typeof R.recordAll === 'function'
    ? await R.recordAll(['openrouter', 'orcarouter', 'google'], {
      launch: async (p) => {
        launched.push(p.id);
        if (p.id === 'orcarouter') throw new Error(R.IN_USE);
        return { close: async () => closed.push(p.id) };
      },
      record: async (context, p) => ({ id: p.id, kept: p.id === 'google', why: p.id === 'google' ? null : 'the recording is not kept: a test.', findings: [], key: p.id === 'openrouter' ? 'by hand' : 'deleted', seconds: 9.5 }),
      say: (line) => said.push(line),
      warn: (line) => said.push(line),
    })
    : null;
  const orca = run?.results.find((r) => r.id === 'orcarouter');
  check('a window that will not open leaves its provider out, saying why, and the run goes on: the next recorded, every window that opened closed', JSON.stringify(launched) === '["openrouter","orcarouter","google"]' && run?.results.length === 3 && run.stopped === false && orca?.kept === false && orca.key === 'none' && /^left out: its window would not open\. The recording's Chrome profile/.test(orca.why) && JSON.stringify(closed) === '["openrouter","google"]' && said.some((l) => /OrcaRouter: left out: its window would not open/.test(l)), JSON.stringify({ launched, closed, orca, said }));
  const lines = run && typeof R.summary === 'function' ? R.summary(run.results) : [];
  check('  and the closing summary is said, with its by-hand delete line', lines.join('|') === '\nKept: Google AI Studio (9.5 s).|Not kept: OpenRouter, OrcaRouter.|Delete the key named ephapse-guide on OpenRouter by hand.|Look at each kept clip before it is committed.', JSON.stringify(lines));
  const whole = fs.readFileSync(path.join(root, 'scripts/record-keys.mjs'), 'utf8');
  check('  the recorder runs every provider so, waiting a moment for the profile first', /await recordAll\(ids, \{ launch, record \}\)/.test(whole) && /await waitForProfile\(PROFILE\)/.test(whole) && /for \(const line of summary\(run\.results\)\)/.test(whole));
}

{
  // A run stopped from outside, each way Windows and a shell have (Ctrl+C, Ctrl+Break, the console
  // window closed, SIGTERM), deletes every folder of frames first, names the keys made so far, and
  // exits with the signal's code. On Windows a signal sent from another process is a hard kill, so
  // the child raises each in itself, as the console does; elsewhere it is sent. A hard kill runs
  // nothing: the next start deletes what it left, unopened, and says only how many.
  const { spawn } = await import('node:child_process');
  const { pathToFileURL } = await import('node:url');
  const script = path.join(root, 'scripts', 'record-keys.mjs');
  const child = [
    'const R = await import(process.argv[2]);',
    'R.stopsOn();',
    "const dirs = [R.ownFolder('frames'), R.ownFolder('ocr')];",
    'R.keyMade(R.PROVIDERS.openrouter, R.KEY_NAME);',
    "process.stdout.write(JSON.stringify(dirs) + '\\n');",
    "process.stdin.on('data', (d) => { const signal = String(d).trim(); process.emit(signal, signal); });",
    'setInterval(() => {}, 1000);',
  ].join('\n');
  // In a temporary folder of its own, for the children and the start alike (TEMP, TMP, TMPDIR):
  // the sweep never sees this machine's own, and what it deletes can be counted exactly.
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keys-sweep-'));
  const inSandbox = { ...process.env, TEMP: sandbox, TMP: sandbox, TMPDIR: sandbox };
  const stopped = (signal, how) => new Promise((done) => {
    const kid = spawn(process.execPath, ['--input-type=module', '-e', child, 'stop-test', pathToFileURL(script).href], { stdio: ['pipe', 'pipe', 'pipe'], env: inSandbox });
    let out = '';
    let err = '';
    let dirs = null;
    kid.stdout.on('data', (d) => {
      out += d;
      if (dirs || !out.includes('\n')) return;
      dirs = JSON.parse(out.split('\n')[0]);
      if (how === 'kill') kid.kill('SIGKILL');
      else if (how === 'send') kid.kill(signal);
      else kid.stdin.write(`${signal}\n`);
    });
    kid.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => kid.kill('SIGKILL'), 20000);
    kid.on('exit', (code) => {
      clearTimeout(timer);
      done({ code, pid: kid.pid, out, err: err.trim().split('\n')[0], dirs: dirs || [], left: (dirs || []).filter((d) => fs.existsSync(d)) });
    });
  });
  const stops = typeof R.STOPS === 'object' ? R.STOPS : [];
  const each = {};
  for (const signal of stops) {
    const how = process.platform === 'win32' || !os.constants.signals[signal] ? 'raise' : 'send';
    const got = await stopped(signal, how);
    each[signal] = { code: got.code, made: got.dirs.filter((d) => path.dirname(d) === sandbox).length, left: got.left.length, said: /Stopped\. No frame was kept\.\nDelete the key named ephapse-guide on OpenRouter by hand\./.test(got.out), err: got.err };
  }
  const code = (signal) => 128 + (os.constants.signals[signal] ?? 2);
  check('a run stopped by Ctrl+C, Ctrl+Break, its window closed or SIGTERM deletes its folders of frames, names its keys, and exits with the signal\'s code', JSON.stringify(stops) === '["SIGINT","SIGTERM","SIGHUP","SIGBREAK"]' && stops.every((signal) => each[signal].code === code(signal) && each[signal].made === 2 && each[signal].left === 0 && each[signal].said), JSON.stringify(each));
  // A hard kill: its two folders stay; the next start deletes them, and an old one whose number is
  // taken again: exactly those three. One in use stays, and so do folders not the recorder's own:
  // one named as clip-pacing names its frames, and one of another kind under keys-.
  const killed = await stopped('SIGKILL', 'kill');
  const inUse = fs.mkdtempSync(path.join(sandbox, `keys-frames-${process.pid}-`));
  const old = fs.mkdtempSync(path.join(sandbox, `keys-ocr-${process.pid}-`));
  const notOurs = [fs.mkdtempSync(path.join(sandbox, `clip-frames-${killed.pid}-`)), fs.mkdtempSync(path.join(sandbox, `keys-notes-${killed.pid}-`)), fs.mkdtempSync(path.join(sandbox, 'clip-frames-'))];
  const hoursAgo = (Date.now() - 3 * 3600_000) / 1000;
  for (const dir of [old, ...notOurs]) fs.utimesSync(dir, hoursAgo, hoursAgo);
  const before = fs.readdirSync(sandbox).length;
  const start = spawnSync(process.execPath, [script, '--provider=google'], { cwd: root, encoding: 'utf8', timeout: 60000, env: { ...inSandbox, FFMPEG: path.join(sandbox, 'no-such-ffmpeg.exe') } });
  const removed = Number(/^Deleted (\d+) folders? of frames that an earlier run, stopped, left behind\.$/m.exec(start.stdout)?.[1] || 0);
  const left = fs.readdirSync(sandbox).sort();
  const want = [inUse, ...notOurs].map((d) => path.basename(d)).sort();
  check('a hard kill leaves its folders; the next start deletes exactly them and an old one, unopened, keeps one in use and every folder not its own, and says only how many', killed.left.length === 2 && killed.dirs.every((d) => path.dirname(d) === sandbox) && before === 7 && removed === 3 && JSON.stringify(left) === JSON.stringify(want) && start.status === 1 && !/keys-(frames|ocr)-/.test(start.stdout + start.stderr), JSON.stringify({ killedLeft: killed.left.length, before, removed, left, status: start.status, out: start.stdout.trim().split('\n')[0] }));
  fs.rmSync(sandbox, { recursive: true, force: true });
  const source = fs.readFileSync(script, 'utf8');
  check('  the recorder names its own folders, each listed for the clean-up as it is made: the frames and the decoded frames', /startCapture\(page, \{[^}]*dir: framesDir/.test(source) && (source.match(/ownFolder\('ocr'\)/g) || []).length === 2 && !/mkdtempSync\(path\.join\(os\.tmpdir\(\), 'clip-/.test(source) && /^\s*stopsOn\(\);/m.test(source) && /sweepLeftovers\(\)/.test(source));
}

section('what may not be read in a kept frame: an API key, and words of the owner\'s own');
{
  const kinds = (text, extra = {}) => R.findPersonal(text, extra).sort().join(' | ');
  // What Windows OCR made of Chrome's text, measured 2026-11-26 (see the recorder).
  const keys = ['sk-or-vl -3f9a0c2d7e', 'rc live K3YOabcdEFGH', 'AlzaSyD3xampleKey00', 'Sk-orca-AbCd1234', 'coa_Zx81 QwErTy', 'AQ.Ab8RN6exampleKey', 'sk-ant-api03-xyzw', 'sk-or-v1-9b2c,.e41d', 'rc_live_K3Y0'];
  check('a key start with four of its characters after it, as OCR reads it', keys.every((k) => kinds(k) === 'a key prefix'), keys.filter((k) => kinds(k) !== 'a key prefix').join(' · '));
  // A list's masked hint (the owner's ruling: the list's hints are hidden), as a page writes it and
  // as OCR reads it: a key's start, then its mask. sk-…ab12 has no four of a key's characters.
  const hints = ['sk-…ab12', 'rc_live_…ab12', 'coa_••••ab12', 'sk-****ab12', 'AIza…Xy12', 'AQ.…ab12', 'rc live …ab12', 'coa ....ab12', 'sk - ·· ab12', 'Sk-•••• 1a2b'];
  check("  and a list's masked hint: a key's start, then a mask (…, •, *, ., ·)", hints.every((k) => kinds(k) === 'a key prefix'), hints.filter((k) => kinds(k) !== 'a key prefix').join(' · '));
  const words = ['Create key', 'API keys', 'CoArena', 'risk-free', 'desk-top', 'sk-or', 'Ask-me', 'coa', 'AIza', 'Copy', 'by @lan', '2026', 'Nov 2', 'guide', 'Ask-…', 'risk-*', 'Task-.', 'coa…', 'Loading…', '• Keys', '*'];
  check('  and none in a page\'s own words', words.every((w) => kinds(w) === ''), words.filter((w) => kinds(w)).map((w) => `${w}: ${kinds(w)}`).join(' · '));
  // A key's body shown sharp with no start beside it (its start blurred, or set apart by a layout
  // the marker did not read as one key): a second backstop that does not depend on the page's
  // layout. Made-up bodies of the providers' shapes, and as OCR reads them (a space either side of a
  // dash); then what a keys page shows besides keys, which must not drop a clip.
  // The last three as Windows OCR read them off Chrome's Arial (2026-11-29): 64 hex characters in
  // three words, a 0 as an O; Google's body with its underscore as a space.
  const bodies = ['3f9a0c2d7e1b4a5968c7d0e2f13a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d', 'SyD3xampleK3y00-AbCdEfGh1234567890x', 'Ab8RN6exampleKey0123456789abcdef', 'Zx81QwErTy5612AbCdEf', 'a1b2c3d4e5f6a7b8c9d0 - e1f2a3b4c5d6', 'Key: [blurred] 9f8e7d6c5b4a3f2e1d0c9b8a', '3f9aOc2d7e1 b4a5968c7dOe2f13a4 a2b3c4d', 'SyBk3jFOw 9xQe2LmP7vR1tZ4nC8uH6gD5a', 'Key:\n9f8e7d6c5b4a3f2e1dOc9b8a7f6e5d4c.'];
  check("a key's body shown sharp with no start beside it: twenty or more of a key's characters, letters and digits turning as a random key's do", bodies.every((b) => kinds(b) === 'a key body'), bodies.filter((b) => kinds(b) !== 'a key body').map((b) => `${b.length} characters: ${kinds(b) || 'nothing'}`).join(' · '));
  const ids = ['Request 3f2a9c1e 8b7d 4e6f 9a0b 1c2d3e4f5a6b', 'Request 3f2a9c1e-8b7d-4e6f 9a0b-1c2d3e4f5a6b', 'deepseek-rl -distill-llama-70b', 'meta-llama/llama-3.3-70b-instruct:free', 'claude-3-5-sonnet-20241022', 'deepseek-r1-distill-llama-70b', 'gpt-4o-mini-2024-07-18', '3f2a9c1e-8b7d-4e6f-9a0b-1c2d3e4f5a6b', 'gen-lang-client-0465123456', 'ephapse-guide-2026-11-27', 'internationalization2026', '2026-11-27T04:03:03Z', 'Created 2 days ago · Last used 2026-11-27 · $0.0000', 'Keys for your projects', 'cus_N2fGh3JkLmNoPq'];
  check("  and not what a keys page shows besides: model ids, a UUID (a request's, a workspace's; its dashes read as spaces too), Google's project ids, a key's name with a date, a word with a year, dates, words", ids.every((t) => kinds(t) === ''), ids.filter((t) => kinds(t)).map((t) => `${t.length} characters: ${kinds(t)}`).join(' · '));
  check('  and one found says the blur does not reach it, as a key prefix does', /^the clip is not kept: the check of every frame found a key body at 2\.0 s\. An API key shows sharp there/.test(R.whyNotKept([{ at: 2, kind: 'a key body' }])), R.whyNotKept([{ at: 2, kind: 'a key body' }]));
  // The owner, 2026-11-27: only the API key is hidden; an email, a name, the key's name or a
  // date on screen no longer fails a clip.
  const shown = ['Ian.nguyen@example.com', 'owner+test@mailexample.org', 'lan @ example.com', 'ephapse-guide', 'ephapse-guide-2026-11-27', '2026-11-27', 'Nov 27, 2026', '27 thg 11, 2026', 'Signed in as Nguyen Thi Lan'];
  check('an email, a name, the key\'s name or a date does not fail a clip', shown.every((m) => kinds(m) === ''), shown.filter((m) => kinds(m)).map((m) => `${m}: ${kinds(m)}`).join(' · '));
  check("the owner's own words, without accents, case or spacing, and only whole", kinds('Signed in as NGUYEN  THI LAN', { forbid: ['Nguyễn Thị Lan'] }) === 'a forbidden word' && kinds('Pricing plans', { forbid: ['Lan'] }) === '' && kinds('Lan', { forbid: ['lan'] }) === 'a forbidden word');
  // A key that fails a clip shows sharp where the blur does not reach: the owner is told so.
  const why = (findings) => R.whyNotKept(findings);
  const keyed = why([{ at: 3.2, kind: 'a key prefix' }]);
  const worded = why([{ at: 1, kind: 'a forbidden word' }]);
  check('a clip failed by an API key says it shows where the blur does not reach; one failed by a word of yours says only that', /^the clip is not kept: the check of every frame found a key prefix at 3\.2 s\. An API key shows sharp there/.test(keyed) && worded === 'the clip is not kept: the check of every frame found a forbidden word at 1.0 s.', `${keyed} · ${worded}`);
  const said = R.sayFindings([{ at: 2.43, kind: 'a key prefix' }, { at: 2.5, kind: 'a key prefix' }, { at: 3, kind: 'a key prefix' }, { at: null, kind: 'a forbidden word' }, { at: 1, kind: 'a forbidden word' }]);
  check('what was found is said by kind and time, nothing of what was read', said === 'a key prefix at 2.4 s (and 2 frames more), a forbidden word at 1.0 s and in the poster', said);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keys-test-'));
  try {
    const file = path.join(dir, 'forbid.txt');
    fs.writeFileSync(file, '# my name\nNguyễn Thị Lan\r\n\n  lan.example  \nx\n');
    check('.recordings/forbid.txt: a word or phrase a line, notes and blank lines left out; none is fine', JSON.stringify(R.readForbid(file)) === '["Nguyễn Thị Lan","lan.example"]' && JSON.stringify(R.readForbid(path.join(dir, 'none.txt'))) === '[]', JSON.stringify(R.readForbid(file)));
    let thrown = '';
    try {
      R.readBack(path.join(dir, 'missing.mp4'), path.join(dir, 'missing.jpg'), { ffmpeg: process.execPath });
    } catch (err) {
      thrown = err.message;
    }
    check('a clip that cannot be read back throws, and leaves no folder of its frames', /could not decode/.test(thrown) && [...temps()].every((n) => tempsBefore.has(n)), thrown.split(String.fromCharCode(10))[0]);
    // A picture the OCR left out has not been read: it fails the clip, never reads as clean.
    const ff = (() => {
      try {
        const file = findFfmpeg();
        return ffmpegCan(file).h264 ? file : null;
      } catch {
        return null;
      }
    })();
    if (!ff) console.log('  skipped: a clip read back with a picture missing needs a full ffmpeg (FFMPEG).');
    else {
      const mp4 = path.join(dir, 'c.mp4');
      const jpg = path.join(dir, 'c.jpg');
      spawnSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=64x64:r=30:d=0.2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mp4]);
      spawnSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=64x64', '-frames:v', '1', jpg]);
      const reader = (leaveOut) => (folder) => new Map(fs.readdirSync(folder).filter((n) => n !== leaveOut).map((n) => [n, '']));
      const outcome = (read) => {
        try {
          return R.readBack(mp4, jpg, { ffmpeg: ff, read });
        } catch (err) {
          return err.message;
        }
      };
      const missing = outcome(reader('poster.jpg'));
      const whole = outcome(reader(null));
      check('a picture the OCR left out fails the clip, instead of reading as clean', /^The OCR check did not read 1 of \d+ pictures/.test(String(missing)), JSON.stringify(missing));
      check('  and with every picture read and nothing found, it passes', whole?.findings?.length === 0 && whole.read >= 2, JSON.stringify(whole));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

{
  // A kept clip goes into public/ with its clips.json entry, or not at all: a throw midway (the
  // entry not written) leaves what was there, and nothing half-done beside it.
  const kc = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keys-keep-'));
  try {
    const out = path.join(kc, 'out');
    fs.mkdirSync(out);
    const put = (file, body) => fs.writeFileSync(path.join(out, file), body);
    put('fixture.mp4', 'the last good clip');
    put('fixture.jpg', 'its poster');
    put('clips.json', '{ "clips": { "fixture": not json');
    const fresh = { mp4: path.join(kc, 'new.mp4'), jpg: path.join(kc, 'new.jpg') };
    fs.writeFileSync(fresh.mp4, 'a new clip');
    fs.writeFileSync(fresh.jpg, 'a new poster');
    const entry = { id: 'fixture', recordedAt: '2026-11-27', seconds: 9.3, width: 1472, height: 920 };
    const look = () => fs.readdirSync(out).sort().map((n) => `${n}:${fs.readFileSync(path.join(out, n), 'utf8')}`).join(' | ');
    const before = look();
    let thrown = '';
    if (typeof R.keepClip === 'function') {
      try {
        R.keepClip(out, 'fixture', fresh, entry);
      } catch (err) {
        thrown = err.message.split('\n')[0];
      }
    }
    check('a clip whose clips.json entry cannot be written is not placed: what was there stays, nothing half-done', !!thrown && look() === before, `${thrown || 'no throw'} · ${look()}`);
    put('clips.json', '{"clips":{}}\n');
    if (typeof R.keepClip === 'function') R.keepClip(out, 'fixture', fresh, entry);
    const log = JSON.parse(fs.readFileSync(path.join(out, 'clips.json'), 'utf8'));
    check('  and one that can is placed with its entry, nothing left beside it', fs.readdirSync(out).sort().join(' ') === 'clips.json fixture.jpg fixture.mp4' && fs.readFileSync(path.join(out, 'fixture.mp4'), 'utf8') === 'a new clip' && log.clips.fixture?.seconds === 9.3, look());
  } finally {
    fs.rmSync(kc, { recursive: true, force: true });
  }
}

section('in Chrome: what the selectors blur, and a recording of a keys page of its own');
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
if (!browser) console.log('  skipped: no Chrome, Edge or bundled Chromium to drive — this part needs a browser.');
else {
  console.log(`  (${browser.version()})`);
  const reader = await browser.newPage();
  try {
    {
      // Every provider's list is valid CSS (one bad selector would drop the whole sheet), also
      // as the cover joins it. It blurs what shows an API key (a new key, a list's masked hint),
      // and nothing else: the owner's email, name and picture, the account menu, menus, a key's
      // name and every control of the create form stay sharp (owner, 2026-11-27).
      await reader.setContent(`<!doctype html><body>
        <header><img id="logo" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="logo"><button id="acct" aria-label="Account menu" aria-haspopup="menu"><img id="face" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""></button><span id="uname" class="UserName">Lan</span></header>
        <h1 id="h1">API keys</h1><button id="create">+ New key</button><a id="nav" href="#">Keys</a>
        <table><tr><td id="kname">my key</td><td id="khint"><code id="hintcode">sk-or-v1-abc…123</code></td></tr></table>
        <div id="mono" class="font-mono">sk-or-v1-abc…123</div><p id="mail" class="user-email">x@y.z</p><p id="words">Keys for your projects</p>
        <div role="menu" id="menu"><div role="menuitem" id="mi">Settings</div></div>
        <dialog open><h2 id="dt">Your new key</h2><label id="dl" for="i">Name</label><input id="i">
          <label id="expl" for="exp">Expiration</label><select id="exp"><option>No expiration</option></select><input id="limit" type="number" min="1">
          <input id="shown" readonly value="key"><input id="valued" value="sk-or-v1-0123"><code id="dk">sk-or-v1-0123</code>
          <div id="line"><span id="ds" class="api-key-value">sk-x</span><button id="copy">Copy</button></div><div id="pick" role="combobox">project-1234</div>
          <button id="cp" class="copy-api-key-button">Copy</button><button id="agent" class="font-mono api-key-agent">Copy for your agent</button>
          <a id="klink" class="api-key-link" href="#k">Show key</a><div id="rb" role="button" class="secret-reveal">Reveal</div><select id="ksel" class="api-key-scope"><option>All</option></select></dialog></body>`);
      const lists = Object.fromEntries(R.PROVIDER_IDS.map((id) => [id, R.PROVIDERS[id].blur]));
      const bad = await reader.evaluate((all) => Object.entries(all).filter(([, list]) => {
        try {
          document.querySelectorAll(list.join(','));
          document.querySelectorAll(`:is(${list.join(',')}) :is(dialog,[popover])`);
          return false;
        } catch {
          return true;
        }
      }).map(([id]) => id), lists);
      check("every provider's list is valid CSS, alone and as the cover joins it", bad.length === 0, bad.join(' '));
      const named = await reader.evaluate((list) => Object.fromEntries([...document.querySelectorAll('[id]')].map((el) => [el.id, el.matches(list.join(','))])), R.BASE_BLUR);
      const blurred = ['hintcode', 'mono', 'shown', 'valued', 'dk', 'ds'];
      const kept = ['logo', 'face', 'acct', 'uname', 'h1', 'create', 'nav', 'kname', 'khint', 'mail', 'words', 'menu', 'mi', 'dt', 'dl', 'i', 'expl', 'exp', 'limit', 'copy', 'line', 'pick', 'cp', 'agent', 'klink', 'rb', 'ksel'];
      check('blurred: what shows an API key (a masked hint in code or a code font, a read-only key box, a box or element holding a key)', blurred.every((id) => named[id]), blurred.filter((id) => !named[id]).join(' '));
      check('  sharp: the email, the name, the pictures, the account menu, a key\'s name, menus, and every control of the form', kept.every((id) => !named[id]), kept.filter((id) => named[id]).join(' '));
      // CoArena's live clip (owner, 2026-11-27): its blue "Copy" and "Copy for your agent" were
      // blurred beside the key box. A control is never blurred by a rule for how a key is shown,
      // whatever its class or font: a button, a link, a role=button, a select.
      check('  a control named for a key or drawn in a code font stays sharp: Copy, Copy for your agent, a link, a role=button, a select', ['cp', 'agent', 'klink', 'rb', 'ksel'].every((id) => !named[id]) && named.shown && named.ds, ['cp', 'agent', 'klink', 'rb', 'ksel'].filter((id) => named[id]).join(' '));

      {
        // OpenRouter's required fields, found by their visible labels and set by the recorder:
        // "No expiration" if offered, else the longest; the least credit limit the box takes.
        const fieldsOf = R.PROVIDERS.openrouter.steps.find((step) => step.do === 'set')?.fields || [];
        const set = async (html, field) => {
          await reader.setContent(`<!doctype html><body><dialog open style="width:400px">${html}</dialog></body>`);
          const walk = { page: reader, rec: { mark() {}, zoom() {} }, size: { width: 800, height: 600 }, mouse: null, findMs: 1500 };
          return typeof R.setField === 'function' ? R.setField(walk, field) : false;
        };
        const [expiry, credit] = [fieldsOf[0], fieldsOf[1]];
        const menu = await set(`<label id="el">Expiration *</label><button role="combobox" aria-labelledby="el" id="cb">Choose…</button>
          <div role="listbox" id="lb" hidden><div role="option">1 day</div><div role="option">30 days</div><div role="option">90 days</div></div>
          <script>cb.onclick = () => (lb.hidden = false); for (const o of lb.children) o.onclick = () => { cb.dataset.chosen = o.textContent; lb.hidden = true; };</script>`, expiry);
        const menuChose = await reader.evaluate(() => document.getElementById('cb').dataset.chosen);
        const select = await set('<label for="x">Expiration</label><select id="x"><option value="">Choose…</option><option value="7">7 days</option><option value="0">Never</option><option value="30">30 days</option></select>', expiry);
        const selectChose = await reader.evaluate(() => document.getElementById('x').value);
        const least = await set('<label for="l">Credit limit *</label><input id="l" type="number" min="5">', credit);
        const leastSet = await reader.evaluate(() => document.getElementById('l').value);
        const beside = await set('<span>Credit limit *</span> <input id="b" type="number">', credit);
        const besideSet = await reader.evaluate(() => document.getElementById('b').value);
        check("OpenRouter's required fields are found by their labels and set: the longest expiry when there is no \"no expiration\", \"Never\" when there is, the least limit the box takes", fieldsOf.length === 2 && menu && menuChose === '90 days' && select && selectChose === '0' && least && leastSet === '5' && beside && besideSet === '1', JSON.stringify({ menu, menuChose, select, selectChose, least, leastSet, beside, besideSet }));
      }

      // A page signed in whose create button reads otherwise than expected is found by its role
      // and its words before the owner is asked (the owner's screenshot, 2026-11-27: OpenRouter's
      // keys page has a "+ New key" button and a left menu with "Keys"). Its shapes: words with
      // a "+", an icon whose own name comes first, a shortcut after, a link rather than a button.
      const shapes = {
        plus: '<button>+ New key</button>',
        icon: '<button><svg aria-label="plus" role="img" width="10" height="10"></svg> New key</button>',
        shortcut: '<button>New key <kbd>N</kbd></button>',
        link: '<a href="#new">+ New key</a>',
        google: '<button>Create API key</button>',
        vietnamese: '<button>Tạo khóa API</button>',
      };
      const createFinds = R.PROVIDERS.openrouter.steps[0].find;
      const found = {};
      for (const [shape, markup] of Object.entries(shapes)) {
        await reader.setContent(`<!doctype html><body><nav><a href="#keys">Keys</a><a href="#credits">Credits</a></nav><h1>API Keys</h1><p><a href="#docs">Learn how to create a new key in our docs</a></p>${markup}</body>`);
        const ready = (await Promise.all(R.PROVIDERS.openrouter.ready.map((find) => find(reader).filter({ visible: true }).count()))).reduce((a, b) => a + b, 0);
        const press = (await Promise.all(createFinds.map((find) => find(reader).filter({ visible: true }).count())));
        found[shape] = { ready, press };
      }
      check('a create button in any of its shapes is found by itself: signed in, and pressed, on a page with a "Keys" menu and a sentence about keys', Object.values(found).every((v) => v.ready >= 1 && v.press.some((n) => n === 1)), JSON.stringify(found));

      {
        // A key shown where no selector can know it (the owner's OrcaRouter run, 2026-11-27: the
        // new key sharp on screen) is marked by what it holds, in the page: an element whose own
        // text starts as a key does, a text box whose value does, before the frame that would
        // show it is painted; and the mark is only a mark.
        const marking = await browser.newPage();
        if (typeof R.markKeys === 'function') await marking.addInitScript(R.markKeys, R.MARKS || { starts: R.KEY_TEXT });
        await marking.goto(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><body>
          <div id="plain">sk-or-v1-0123abcd4567</div><p id="hint">rc_live_…ab12</p><p id="dots">sk-…ab12</p><p id="bullets">coa_••••ab12</p><p id="stars">sk-****ab12</p><p id="sentence">Key: sk-or-v1-0123abcd</p>
          <button id="copy">Copy</button><button id="keybtn">sk-orca-0123abcd</button><input id="box"><span id="later"></span><input id="box2"><input id="box3"><textarea id="area"></textarea>
          <script>setTimeout(() => { document.getElementById('box').value = 'AIzaSyD0123456789'; document.getElementById('later').textContent = 'coa_Zx81QwErTy'; }, 200)</script></body>`)}`);
        await marking.waitForTimeout(700);
        const marks = await marking.evaluate(() => Object.fromEntries([...document.querySelectorAll('[id]')].map((el) => [el.id, el.getAttribute('data-clip-key')])));
        // Set by script, then looked at in the frame's own rAF, after the marker's and before paint.
        const sameFrame = await marking.evaluate(() => new Promise((done) => {
          document.getElementById('box2').value = 'sk-ant-0123abcd';
          const div = document.createElement('div');
          div.id = 'added';
          div.textContent = 'rc_live_K3Y0abcdEFGH';
          document.body.append(div);
          requestAnimationFrame(() => done([document.getElementById('box2').hasAttribute('data-clip-key'), div.hasAttribute('data-clip-key')]));
        }));
        // Set in a later callback of the same frame (another animation-frame callback, a resize
        // observer's), after the marker's own: marked as it is set, in the same task, so no frame
        // paints it unmarked.
        const asSet = await marking.evaluate(() => new Promise((done) => {
          const out = {};
          requestAnimationFrame(() => requestAnimationFrame(() => {
            document.getElementById('box3').value = 'sk-or-v1-0123abcd4567';
            out.frame = document.getElementById('box3').hasAttribute('data-clip-key');
            const watch = new ResizeObserver(() => {
              watch.disconnect();
              document.getElementById('area').value = 'AIzaSyD0123456789';
              out.resize = document.getElementById('area').hasAttribute('data-clip-key');
              done(out);
            });
            watch.observe(document.body);
          }));
        }));
        // A key split over elements (<span>sk-or-v1-</span><span>…</span>) is blurred whole or not at
        // all, never half: its start hidden alone would hide what the OCR looks for, and a sharp body
        // would pass both checks. From its start, each next piece is marked; a piece no element of
        // its own holds (a bare text node beside the start) takes the smallest short element without
        // a control that holds the whole key, a label with it; where there is none, nothing of the key
        // is blurred, so the OCR reads it and the clip is not kept. A control, a row's other words and
        // a passage around the key stay sharp.
        const prose = 'and this is a passage about keys, long enough that it is not one: '.repeat(4);
        await marking.goto(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><body>
          <div id="split"><span id="s1">sk-or-v1-</span><span id="s2">0123abcd4567</span></div>
          <div id="splitc"><span id="c1">sk-or-v1-</span><span id="c2">0123abcd</span><button id="c3">Copy</button></div>
          <button id="splitb"><span>sk-orca-</span><span>0123abcd</span></button>
          <div id="long"><span>sk-or-v1-</span><span id="l2">abcd</span> ${prose}</div>
          <table><tr id="row"><td id="cell">sk-or-v1-abc…123</td><td><button id="del">Delete</button></td></tr></table>
          <div id="rowlike"><code id="rh">sk-…ab12</code><span id="when" style="margin-left:12px">Created 2 days ago</span></div>
          <div id="late"><span id="late1"></span><span id="late2"></span></div>
          <div id="lab">Key: <span id="lp">sk-or-v1-</span><span id="lb">9f8e7d6c5b4a</span></div>
          <div id="bare">Key: <span id="bp">sk-or-v1-</span>8e7d6c5b4a9f</div>
          <div id="barec">Key: <span id="bcp">sk-or-v1-</span>7d6c5b4a9f8e<button id="bcb">Copy</button></div>
          <div id="barecode"><code id="bcode">sk-or-v1-</code>6c5b4a9f8e7d<button>Copy</button></div>
          <p id="barel">${prose}<span>sk-or-v1-</span>5b4a9f8e7d6c ${prose}</p>
          <div id="lab2">Key: <span id="l2p"></span><span id="l2b"></span></div>
          <div id="stacked"><div>sk-or-v1-</div><div>0123abcd4567</div></div>
          <div id="gapped" style="display:flex;gap:2px"><div>sk-or-v1-</div><div>1123abcd4567</div></div>
          <div id="spaced"><span>sk-or-v1-</span> <span>2123abcd4567</span></div>
          <div id="withcopy"><span>sk-or-v1-</span><span>3123abcd4567<button>Copy</button></span></div>
          <div id="worded"><span>sk-or-v1-</span><span>4123abcd4567 copied</span></div>
          <div id="codemid">Key: <span>rc_live_</span><code>7123</code>abcd4567<button>Copy</button></div>
          <div id="laterfail">Key: <span>sk-or-v1-</span><span id="lfb">5123abcd4567</span></div>
          <script>setTimeout(() => { document.getElementById('late2').textContent = '9f8e7d6c5b4a'; document.getElementById('late1').textContent = 'rc_live_'; }, 100);
            setTimeout(() => { document.getElementById('l2p').textContent = 'sk-or-v1-'; }, 120);
            setTimeout(() => { document.getElementById('l2b').textContent = '4a9f8e7d6c5b'; }, 240);
            setTimeout(() => { const b = document.getElementById('lfb'); b.after('efgh', Object.assign(document.createElement('button'), { textContent: 'Copy' })); }, 300);</script></body>`)}`);
        await marking.waitForTimeout(700);
        // Each case: the pieces of its key, by their words, and whether each is under a blur (its own
        // element's, or one around it): "whole", "none", or "half" with which.
        const cases = { split: ['sk-or-v1-', '0123abcd4567'], splitc: ['sk-or-v1-', '0123abcd'], splitb: ['sk-orca-', '0123abcd'], long: ['sk-or-v1-', 'abcd'], row: ['sk-or-v1-abc…123'], rowlike: ['sk-…ab12'], late: ['rc_live_', '9f8e7d6c5b4a'], lab: ['sk-or-v1-', '9f8e7d6c5b4a'], bare: ['sk-or-v1-', '8e7d6c5b4a9f'], barec: ['sk-or-v1-', '7d6c5b4a9f8e'], barecode: ['sk-or-v1-', '6c5b4a9f8e7d'], barel: ['sk-or-v1-', '5b4a9f8e7d6c'], lab2: ['sk-or-v1-', '4a9f8e7d6c5b'], stacked: ['sk-or-v1-', '0123abcd4567'], gapped: ['sk-or-v1-', '1123abcd4567'], spaced: ['sk-or-v1-', '2123abcd4567'], withcopy: ['sk-or-v1-', '3123abcd4567'], worded: ['sk-or-v1-', '4123abcd4567'], codemid: ['rc_live_', '7123', 'abcd4567'], laterfail: ['sk-or-v1-', '5123abcd4567', 'efgh'] };
        const sharp = { splitc: 'Copy', long: 'and this is a passage', row: 'Delete', rowlike: 'Created 2 days ago', lab: 'Key:', barec: 'Copy', barel: 'and this is a passage', lab2: 'Key:' };
        const split = await marking.evaluate(({ list, cases: all, sharp: kept }) => {
          const under = (root, words) => {
            const walker = document.createTreeWalker(root, 4);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.data.includes(words)) return !!n.parentElement.closest(list.join(','));
            return 'missing';
          };
          const out = {};
          for (const [id, pieces] of Object.entries(all)) {
            const each = pieces.map((p) => under(document.getElementById(id), p));
            out[id] = each.every((u) => u === true) ? 'whole' : each.every((u) => u === false) ? 'none' : `half ${JSON.stringify(each)}`;
          }
          for (const [id, words] of Object.entries(kept)) out[`${id} keeps "${words}" sharp`] = under(document.getElementById(id), words) === false;
          return out;
        }, { list: R.BASE_BLUR, cases, sharp });
        const splitWant = { split: 'whole', splitc: 'whole', splitb: 'whole', long: 'whole', row: 'whole', rowlike: 'whole', late: 'whole', lab: 'whole', bare: 'whole', barec: 'none', barecode: 'none', barel: 'none', lab2: 'whole', stacked: 'whole', gapped: 'whole', spaced: 'whole', withcopy: 'none', worded: 'whole', codemid: 'none', laterfail: 'none' };
        // Where the walk stops but what comes next could be the rest of the key (its text starts with
        // a key's characters, and it touches the key on the line, or the key so far ends on a dash
        // or an underscore, or is only its start), the start is never marked alone: the next piece
        // is marked whole, or, where it cannot be (a control in it), nothing of the key is blurred.
        // Stacked blocks, a gap of 2 px, a space, a Copy inside the body's element, words after it.
        // A key left sharp is left sharp whole: every piece found of it, a code font's blur and a mark
        // of an earlier pass included (a <code> piece blurred alone would break the four characters
        // the OCR needs after rc_live_).
        check('a key split over elements is blurred whole, never half: from its start, piece by piece, behind a label ("Key: …"), in a passage, arriving late, in stacked blocks or with a gap, a space or words after its body; a bare piece beside it takes the short element around it, or, with a control or a passage there, nothing of the key is blurred', Object.entries(splitWant).every(([id, v]) => split[id] === v), JSON.stringify(Object.fromEntries(Object.keys(splitWant).map((id) => [id, split[id]]))));
        check("  and what sits beside the key stays sharp: its Copy, a row's Delete and other words, a label, the passage around it", Object.keys(sharp).every((id) => split[`${id} keeps "${sharp[id]}" sharp`] === true), JSON.stringify(Object.fromEntries(Object.entries(split).filter(([k]) => k.includes('keeps')))));
        {
          // A busy page with several keys: a clock ticking elsewhere weighs none of them again, so
          // forces no layout for them (each weighing of a hint measures the cell after it); a change
          // in their own table does.
          const busy = await browser.newPage();
          await busy.addInitScript(R.markKeys, R.MARKS);
          const rows = Array.from({ length: 6 }, (_, i) => `<tr><td>sk-…ab1${i}</td><td id="n${i}">ephapse-guide</td><td>2026-11-27</td></tr>`).join('');
          await busy.goto(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><body><table><tbody>${rows}</tbody></table><div id="clock">12:00</div><script>window.measured = 0; const real = Range.prototype.getBoundingClientRect; Range.prototype.getBoundingClientRect = function measure() { window.measured += 1; return real.call(this); };</script></body>`)}`);
          await busy.waitForTimeout(300);
          const counts = await busy.evaluate(async () => {
            const pause = () => new Promise((r) => setTimeout(r, 10));
            const from = window.measured;
            for (let i = 0; i < 20; i += 1) {
              document.getElementById('clock').textContent = `12:${String(i).padStart(2, '0')}`;
              await pause();
            }
            const elsewhere = window.measured - from;
            const before = window.measured;
            document.getElementById('n3').textContent = 'ephapse-guide-2';
            await pause();
            return { elsewhere, near: window.measured - before };
          });
          await busy.close();
          check('a busy page elsewhere weighs no key again: twenty ticks of a clock beside six keys force no layout; a change in their own table weighs them again', counts.elsewhere === 0 && counts.near >= 1, JSON.stringify(counts));
        }
        // Rows as React writes them, with no whitespace between cells: a hint, the key's name and a
        // date. Only the hint is blurred; the name and the date stay sharp (the owner's ruling), in a
        // table and in a row of divs alike.
        await marking.goto(`data:text/html;charset=utf-8,${encodeURIComponent('<!doctype html><body><table><tbody><tr id="tr1"><td id="t1hint"><code>sk-…ab12</code></td><td id="t1name">ephapse-guide</td><td id="t1date">2026-11-27</td></tr><tr id="tr2"><td id="t2hint">rc_live_…ab12</td><td id="t2name">ephapse-guide</td><td id="t2date">2026-11-27</td></tr></tbody></table><div role="table"><div role="row" id="dr" style="display:flex;gap:16px"><div role="cell" id="dhint">coa_••••ab12</div><div role="cell" id="dname">ephapse-guide</div><div role="cell" id="ddate">2026-11-27</div></div></div></body>')}`);
        await marking.waitForTimeout(300);
        // Whether each cell's words are under a blur: its own, or an element's around it.
        const cells = await marking.evaluate((list) => Object.fromEntries(['t1hint', 't1name', 't1date', 't2hint', 't2name', 't2date', 'dhint', 'dname', 'ddate'].map((id) => {
          const words = document.createTreeWalker(document.getElementById(id), 4).nextNode();
          return [id, !!words.parentElement.closest(list.join(','))];
        })), R.BASE_BLUR);
        const cellsWant = { t1hint: true, t1name: false, t1date: false, t2hint: true, t2name: false, t2date: false, dhint: true, dname: false, ddate: false };
        check("a row as React writes it, no space between its cells: only the hint is blurred; the key's name and the date beside it stay sharp, in a table and in a row of divs", Object.entries(cellsWant).every(([id, v]) => cells[id] === v), JSON.stringify(cells));
        await marking.close();
        const want = { plain: '', hint: '', dots: '', bullets: '', stars: '', sentence: null, copy: null, keybtn: '', box: '', later: '' };
        check("a key in a plain element or a box filled by script is marked by what it holds, and so is a list's masked hint (sk-…ab12, coa_••••ab12); a sentence and a Copy button are not; the mark holds no text", Object.entries(want).every(([id, v]) => marks[id] === v), JSON.stringify(marks));
        check('  and one set by script is marked before the frame that would show it is painted', JSON.stringify(sameFrame) === '[true,true]', JSON.stringify(sameFrame));
        check('  and one set in a later animation-frame or resize-observer callback is marked as it is set: an input and a textarea', asSet.frame === true && asSet.resize === true, JSON.stringify(asSet));
        check('  the mark is in the shared blur list, so the cover blurs it and check() holds it', R.BASE_BLUR.includes(`[data-clip-key]:not([${R.MARKS.sharp}])`) && R.BASE_BLUR.every((sel) => sel.endsWith(`:not([${R.MARKS.sharp}])`)), JSON.stringify(R.BASE_BLUR.filter((sel) => !sel.endsWith(`:not([${R.MARKS.sharp}])`))));
        // The mark that leaves a key sharp is named for the run, so a site's own data-clip-sharp (or
        // any attribute a page could carry) cannot take a key out of the blur.
        const other = spawnSync(process.execPath, ['--input-type=module', '-e', 'const R = await import(process.argv[2]); console.log(R.MARKS.sharp)', 'name-test', pathToFileURL(path.join(root, 'scripts', 'record-keys.mjs')).href], { encoding: 'utf8' }).stdout.trim();
        const owned = await reader.evaluate((list) => {
          document.body.innerHTML = '<code id="own" data-clip-sharp>sk-or-v1-0123abcd4567</code><div id="ownk" data-clip-key data-clip-sharp="">x</div>';
          return ['own', 'ownk'].map((id) => document.getElementById(id).matches(list.join(',')));
        }, R.BASE_BLUR);
        check("  the mark that leaves a key sharp is named for the run, and a page's own data-clip-sharp takes nothing out of the blur", /^data-clip-sharp-[0-9a-f]{12}$/.test(R.MARKS.sharp || '') && /^data-clip-sharp-[0-9a-f]{12}$/.test(other) && other !== R.MARKS.sharp && JSON.stringify(owned) === '[true,true]', JSON.stringify({ name: R.MARKS.sharp, another: other, owned }));
      }

      // On a real account a loose match does harm: a cookie banner's "Accept" is not a page
      // signed in, and a box in a dialog is typed into only when it says it is for the name.
      await reader.setContent('<!doctype html><body><div role="dialog" aria-label="Cookies"><p>We use cookies.</p><button>Accept</button></div></body>');
      const banner = (await Promise.all(R.PROVIDERS.coarena.ready.map((find) => find(reader).count()))).reduce((a, b) => a + b, 0);
      check("CoArena: a cookie banner's Accept does not read as signed in", banner === 0, `${banner} match`);
      const typing = R.keySteps().find((step) => step.do === 'type');
      const hits = async (html) => {
        await reader.setContent(`<!doctype html><body>${html}</body>`);
        return Promise.all(typing.find.map((find) => find(reader).filter({ visible: true }).count()));
      };
      const boxes = {
        confirmation: await hits('<dialog open><p>Type DELETE to confirm</p><input aria-label="Confirmation"></dialog>'),
        unlabelled: await hits('<dialog open><input></dialog>'),
        labelled: await hits('<dialog open><label for="n">Key name</label><input id="n"></dialog>'),
        placeholder: await hits('<dialog open><input placeholder="Name your key"></dialog>'),
        named: await hits('<dialog open><input name="keyName"></dialog>'),
        vietnamese: await hits('<dialog open><label for="t">Tên khóa</label><input id="t"></dialog>'),
      };
      const none = (list) => list.every((n) => n === 0);
      const one = (list) => list.some((n) => n === 1);
      check("the key's name goes only into a box that says it is for a name: not an unlabelled one, nor one for something else", none(boxes.confirmation) && none(boxes.unlabelled) && one(boxes.labelled) && one(boxes.placeholder) && one(boxes.named) && one(boxes.vietnamese), JSON.stringify(boxes));
    }

    // ── the keys page of its own ─────────────────────────────────────
    const FIX = 'https://keys.fixture.invalid';
    const WIN = { width: 736, height: 460 };
    // Over the key that has no handle (a box, as for a site's own frame): x 450-730, y 62-96.
    const RECT = { x: 450, y: 62, width: 280, height: 34 };
    const FACE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36"><circle cx="18" cy="18" r="17" fill="#e8b48a"/><circle cx="12" cy="15" r="3"/><circle cx="24" cy="15" r="3"/><path d="M10 25q8 7 16 0" stroke="#000" stroke-width="2" fill="none"/></svg>')}`;
    const date = R.today();
    const name = R.keyName(date);
    // The recorder's fixed waits for this fixture, which answers at once (100–300 ms).
    const FAST = { settle: 150, absent: 200, afterClick: 300, idle: 300, refusal: 300 };
    // Laid out so the pointer's travels (to the create button, through the form on the left, to
    // Create, and Copy in Create's place) never cross what is measured, and the 4× mark (bottom
    // left) never covers it. The form is OpenRouter's (the owner's screenshot, 2026-11-27).
    const html = (s) => {
      // After a delete, a page that fails to show its list (an error, a sign-in) when asked to.
      if (s.listFailsAfterDelete && s.deletes > 0) return '<!doctype html><title>Error</title><body><h1>Something went wrong</h1></body>';
      if (!s.signedIn) return '<!doctype html><title>Sign in</title><body><h1>Sign in</h1><button>Sign in</button></body>';
      // As Google AI Studio answered in the recorder's window (the owner's screenshot,
      // 2026-11-27): signed in, its create button there, a toast, and a spinner for the list.
      if (s.refuse || (s.refuseAfterDelete && s.deletes > 0)) return '<!doctype html><title>API keys</title><body><h1>API keys</h1><button>Create API key</button><div role="progressbar" aria-label="Loading"></div><div role="status" style="position:fixed;bottom:20px;left:20px">Failed to list API keys: permission denied. Please try again.</div></body>';
      return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixture keys</title></head>
<body style="margin:0;background:#fff;color:#111;font:16px Arial,sans-serif">
<header style="position:fixed;left:0;top:0;width:736px;height:56px;background:#1d2433"></header>
<img class="face" alt="" src="${FACE}" style="position:fixed;left:684px;top:10px;width:36px;height:36px">
<span class="who" style="position:fixed;left:540px;top:18px;color:#fff;font:bold 18px Arial">Lan Nguyen</span>
<p class="user-email" style="position:absolute;left:20px;top:66px;margin:0;font:bold 18px Arial">lan.nguyen@example.com</p>
<div id="under" style="position:absolute;left:470px;top:70px;font:bold 18px Arial">rc_live_UNDERBOX9</div>
<h1 style="position:absolute;left:20px;top:100px;margin:0;font-size:22px">API keys</h1>
<p id="plain" style="position:absolute;left:300px;top:104px;margin:0;font:bold 18px Arial">Keys for your projects</p>
<button id="create" style="position:absolute;left:20px;top:146px;font:16px Arial;padding:6px 12px">+ New key</button>
<table id="rows" style="position:absolute;left:420px;top:140px;border-collapse:collapse;font:bold 15px Arial"></table>
${s.toast ? '<div role="status" style="position:fixed;bottom:20px;left:20px">Failed to list API keys: permission denied. Please try again.</div>' : ''}
${s.leak ? `<div id="leak" style="position:absolute;left:420px;top:290px;width:300px;font:bold 17px Arial;line-height:22px">Your key is sk-or-v1-LEAKED0000 · leak.person@example.com · Lan Nguyen</div>` : ''}
<dialog id="d" style="position:fixed;inset:auto;left:20px;top:120px;margin:0;width:380px;height:280px;padding:0;border:1px solid #888;background:#fff;font:15px Arial">
  <div id="form"><h2 style="position:absolute;left:14px;top:10px;margin:0;font-size:20px">Create API key</h2>
    <label for="kn" style="position:absolute;left:14px;top:48px">Name *</label><input id="kn" value="Default key" style="position:absolute;left:120px;top:44px;width:200px;font:15px Arial">
    <label for="exp" style="position:absolute;left:14px;top:84px">Expiration *</label><select id="exp" style="position:absolute;left:120px;top:80px;font:15px Arial"><option value="">Choose…</option><option value="1d">1 day</option><option value="30d">30 days</option><option value="never">No expiration</option></select>
    <p style="position:absolute;left:14px;top:118px;margin:0;font-weight:bold">Key limit</p>
    <label for="limit" style="position:absolute;left:14px;top:150px">Credit limit *</label><input id="limit" type="number" min="1" style="position:absolute;left:120px;top:146px;width:80px;font:15px Arial">
    <label for="reset" style="position:absolute;left:14px;top:186px">Reset</label><select id="reset" style="position:absolute;left:120px;top:182px;font:15px Arial"><option value="never">Never</option><option value="daily">Daily</option><option value="monthly">Monthly</option></select>
    <button id="ok" style="position:absolute;left:14px;top:230px;width:70px;font:15px Arial">Create</button></div>
  <div id="made" hidden><h2 style="position:absolute;left:14px;top:10px;margin:0;font-size:20px">Your new key</h2><code id="key" style="position:absolute;left:14px;top:50px;font:bold 13px monospace"></code><div id="plainkey" style="position:absolute;left:14px;top:80px;font:bold 13px Arial"></div><input id="filled" style="position:absolute;left:14px;top:110px;width:330px;font:13px Arial"><button id="copy" class="copy-api-key-button" style="position:absolute;left:14px;top:230px;width:70px;font:15px Arial">Copy</button><button id="agent" class="font-mono api-key-agent" style="position:absolute;left:110px;top:230px;font:bold 15px Arial;padding:2px 8px">Copy for your agent</button></div>
</dialog>
<dialog id="c"><p>Delete this key?</p><button id="yes">Delete</button> <button id="no">Cancel</button></dialog>
<script>
const $ = (id) => document.getElementById(id);
$('create').onclick = () => $('d').showModal();
// Expiration and Credit limit required, as OpenRouter's are: Create waits for both.
const ready = () => { $('ok').disabled = ${!!s.requireForm} && !($('exp').value && Number($('limit').value) >= 1); };
$('exp').onchange = ready;
$('limit').oninput = ready;
ready();
$('ok').onclick = async () => {
  const res = await fetch('/api/keys', { method: 'POST', body: JSON.stringify({ name: $('kn').value, expiration: $('exp').value, limit: $('limit').value, reset: $('reset').value }) });
  const { key } = await res.json();
  $('key').textContent = key;
  // Shown again where no selector names it: a plain div, and a box a script fills.
  $('plainkey').textContent = key;
  $('filled').value = key;
  $('form').hidden = true;
  $('made').hidden = false;
  window.__keyShownAt = Date.now();
};
$('copy').onclick = async () => {
  ${s.breakOnCopy ? 'document.adoptedStyleSheets = [];' : ''}
  const wrote = await (navigator.clipboard ? navigator.clipboard.writeText($('key').textContent).then(() => 'ok', () => 'refused') : 'none');
  const area = document.createElement('textarea');
  area.value = $('key').textContent;
  document.body.append(area);
  area.select();
  const exec = document.execCommand('copy');
  area.remove();
  window.__copied = wrote + ' ' + exec;
};
let doomed = null;
(async () => {
  for (const k of await (await fetch('/api/list')).json()) {
    const tr = document.createElement('tr');
    const named = document.createElement('td');
    named.style.padding = '2px 8px';
    named.textContent = k.name;
    // Each key's masked hint, in code, as a keys list writes it.
    const hint = document.createElement('td');
    hint.style.padding = '2px 8px';
    const code = document.createElement('code');
    code.textContent = 'rc_live_…' + k.tail;
    hint.append(code);
    tr.append(named, hint);
    const cell = document.createElement('td');
    if (!${s.noDelete}) {
      const b = document.createElement('button');
      b.textContent = 'Delete';
      b.onclick = () => { doomed = k.name; $('c').showModal(); };
      cell.append(b);
    }
    tr.append(cell);
    $('rows').append(tr);
  }
})();
$('yes').onclick = async () => { await fetch('/api/keys/' + encodeURIComponent(doomed), { method: 'DELETE' }); location.reload(); };
$('no').onclick = () => $('c').close();
</script></body></html>`;
    };
    // A context of its own for each run, its every request answered here or refused.
    const site = async (over) => {
      const state = { signedIn: true, deletes: 0, seen: [], keys: [{ name: 'my-old-key', key: 'rc_live_0ld0ld0ld0ld0ld0ld0ld0ld0ld0ld0l' }], made: [], blocked: [], ...over };
      const context = await browser.newContext({ viewport: WIN, deviceScaleFactor: 2 });
      await context.route('**/*', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        state.seen.push(`${req.method()} ${url.pathname}`);
        if (url.origin !== FIX) {
          state.blocked.push(url.origin);
          return route.abort();
        }
        if (url.pathname === '/keys') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html(state) });
        if (url.pathname === '/api/list') {
          // The list may come late once a key was deleted, as a slow dashboard's does.
          if (state.deletes > 0 && state.listDelayAfterDelete) await new Promise((r) => setTimeout(r, state.listDelayAfterDelete));
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify(state.keys.map((k) => ({ name: k.name, tail: k.key.slice(-4) }))) });
        }
        if (url.pathname === '/api/keys' && req.method() === 'POST') {
          // A site takes a moment to make a key: a wait the clip goes through at 4x.
          if (state.createDelay) await new Promise((r) => setTimeout(r, state.createDelay));
          const key = `rc_live_${crypto.randomBytes(16).toString('hex')}`;
          const form = JSON.parse(req.postData() || '{}');
          state.form = form;
          state.keys.push({ name: form.name || '', key });
          // What a Ctrl+C now would name for the owner to delete: the key, already.
          state.pendingAtCreate = R.pendingKeys ? R.pendingKeys() : null;
          state.made.push(key);
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ key }) });
        }
        if (url.pathname.startsWith('/api/keys/') && req.method() === 'DELETE') {
          const gone = decodeURIComponent(url.pathname.slice('/api/keys/'.length));
          state.deletes += 1;
          // A delete the site answers but does not do.
          if (!state.deleteIgnored) state.keys = state.keys.filter((k) => k.name !== gone);
          return route.fulfill({ status: 204, body: '' });
        }
        return route.fulfill({ status: 404, body: 'not here' });
      });
      return { state, context };
    };
    const provider = (over = {}) => ({ id: 'fixture', label: 'Fixture', keysPage: `${FIX}/keys`, ready: R.PROVIDERS.openrouter.ready, readyName: 'New key', blur: R.BASE_BLUR, rects: [RECT], steps: R.keySteps(), ...over });
    // What the owner would be asked and told, kept to look through.
    const talk = () => {
      const t = { asked: [], said: [] };
      t.say = (line) => t.said.push(line);
      return t;
    };
    const secretsIn = (t, state) => [...t.asked, ...t.said].filter((line) => [...state.made, 'lan.nguyen', 'Lan Nguyen', 'UNDERBOX', 'LEAKED', 'leak.person'].some((s) => line.includes(s)));
    // The sharpest step between two neighbouring pixels in each place (device pixels), over
    // pictures: 60 or more is sharp text, a blurred element stays well under.
    const sharpest = async (files, places) => {
      const out = Object.fromEntries(Object.keys(places).map((k) => [k, 0]));
      for (let i = 0; i < files.length; i += 16) {
        const each = await reader.evaluate(
          async ({ images, places: where }) => {
            const res = [];
            for (const b64 of images) {
              const bitmap = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${b64}`)).blob());
              const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
              const g = canvas.getContext('2d');
              g.drawImage(bitmap, 0, 0);
              const one = {};
              for (const [k, r] of Object.entries(where)) {
                const { data } = g.getImageData(r.x, r.y, r.width, r.height);
                const lum = (n) => data[n] * 0.3 + data[n + 1] * 0.59 + data[n + 2] * 0.11;
                let max = 0;
                for (let row = 0; row < r.height; row += 1) for (let col = 1; col < r.width; col += 1) max = Math.max(max, Math.abs(lum((row * r.width + col) * 4) - lum((row * r.width + col - 1) * 4)));
                one[k] = Math.round(max);
              }
              res.push(one);
            }
            return res;
          },
          { images: files.slice(i, i + 16).map((f) => fs.readFileSync(f).toString('base64')), places },
        );
        for (const one of each) for (const [k, v] of Object.entries(one)) out[k] = Math.max(out[k], v);
      }
      return out;
    };
    const device = (r) => ({ x: Math.round(r.x * 2), y: Math.round(r.y * 2), width: Math.round(r.width * 2), height: Math.round(r.height * 2) });
    const worst = (named) => Object.entries(named).filter(([k]) => k !== '#plain').reduce((m, [, v]) => Math.max(m, v), 0);

    if (FULL) {
      // The key is said deleted only on proof: its list reached and showing (its create
      // control there, the page's requests done) and its name not on it, twice. Anything
      // else is "unsure", and the owner is told to delete it by hand.
      const old = { name: 'my-old-key', key: 'rc_live_0ld0ld0ld0ld0ld0ld0ld0ld0ld0ld0l' };
      const ours = { name, key: 'rc_live_0urs0urs0urs0urs0urs0urs0urs0u' };
      const cases = [
        ['a key on a list that shows: deleted, and the other key left alone', {}, {}, 'deleted', (st) => !st.keys.some((k) => k.name === name) && st.keys.some((k) => k.name === 'my-old-key')],
        ['the list fails to show after the delete: not said deleted, though it was', { listFailsAfterDelete: true }, {}, 'unsure', (st) => st.deletes === 1],
        ['the list comes late, after the wait for the page\'s requests, and the delete did not take: not said deleted', { deleteIgnored: true, listDelayAfterDelete: 1500 }, {}, 'unsure', (st) => st.keys.some((k) => k.name === name)],
        ['a step on the way to the list is not found: nothing is concluded, nothing pressed', {}, { list: [[(scope) => scope.getByRole('link', { name: /^no such tab$/ })]] }, 'unsure', (st) => st.deletes === 0],
        ['signed out (a session that ended): nothing is concluded, nothing pressed', { signedIn: false }, {}, 'unsure', (st) => st.deletes === 0],
        ['a key that was never on the list, which shows another: nothing to delete, said only then', { keys: [old] }, {}, 'missing', (st) => st.deletes === 0],
        // Google AI Studio's refusing page (the owner's screenshot, 2026-11-27): its create button,
        // a spinner, a toast, and no list. A key made there and not shown is not proof of none.
        ['a page that refuses to list keys, with a key made: unsure, never "nothing to delete"', { refuse: true }, { refusal: R.PROVIDERS.google.refusal }, 'unsure', (st) => st.deletes === 0],
        ['  and one with its create button and a spinner, no list and no words for why: unsure', { refuse: true }, {}, 'unsure', (st) => st.deletes === 0],
        ['  and a list that shows, under a toast refusing it: unsure', { keys: [old], toast: true }, { refusal: R.PROVIDERS.google.refusal }, 'unsure', (st) => st.deletes === 0],
        ['a delete the site does not do, then a page that refuses to list keys: not said deleted', { deleteIgnored: true, refuseAfterDelete: true }, { refusal: R.PROVIDERS.google.refusal }, 'unsure', (st) => st.deletes === 1 && st.keys.some((k) => k.name === name)],
      ];
      for (const [label, over, more, want, after] of cases) {
        const { state, context } = await site({ keys: [old, ours], ...over });
        const page = await context.newPage();
        const started = Date.now();
        const got = await R.deleteKey({ page, provider: provider(more), name, readyMs: 2500, findMs: 2500, timing: FAST });
        check(`deleting: ${label}`, got === want && after(state), `${got} in ${((Date.now() - started) / 1000).toFixed(1)} s; ${JSON.stringify({ deletes: state.deletes, keys: state.keys.map((k) => k.name) })}`);
        await context.close();
      }
    }

    {
      // Signing in happens in an ordinary Chrome (npm run keys:signin): Google refuses a window a
      // script runs (owner, 2026-11-27). It is started as a plain process on the recorder's
      // profile, with nothing that drives it; and a profile that another Chrome has open is said
      // so plainly, by keys:signin and by the recorder, before either opens it. Only throwaway
      // profiles here: never the owner's.
      const S = await import('../scripts/keys-signin.mjs').catch(() => null);
      const urls = R.PROVIDER_IDS.map((id) => R.PROVIDERS[id].keysPage);
      const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keys-profile-'));
      try {
        const args = S?.signinArgs?.(profile) || [];
        check('keys:signin starts Chrome on the profile with the five keys pages, and nothing that drives it', args[0] === `--user-data-dir=${profile}` && urls.every((u) => args.includes(u)) && !args.some((a) => /remote-debugging|automation|headless|devtools|disable-blink-features|test-type|remote-allow|user-agent/i.test(a)), args.join(' '));
        check('  as a process of its own: it is handed no pipe, so nothing is read from it or sent to it', S?.SPAWN_OPTIONS?.stdio === 'ignore' && !('env' in (S?.SPAWN_OPTIONS || {})), JSON.stringify(S?.SPAWN_OPTIONS));
        const lock = () => (typeof R.profileInUse === 'function' ? R.profileInUse(profile) : null);
        const free = lock();
        let holder = null;
        for (const options of [{ channel: 'chrome' }, { channel: 'msedge' }, {}]) {
          holder = await chromium.launchPersistentContext(profile, { ...options, headless: true }).catch(() => null);
          if (holder) break;
        }
        const said = [];
        let spawned = 0;
        let signin = null;
        let recorder = '';
        let held = null;
        let gaveUp = null;
        let freed = null;
        try {
          held = lock();
          signin = await S?.signIn?.({ profile, chrome: 'not-started', say: (line) => said.push(line), spawnChrome: () => {
            spawned += 1;
            throw new Error('started');
          } });
          try {
            await R.launchRecording?.({ profile });
          } catch (err) {
            recorder = err.message;
          }
          gaveUp = await R.waitForProfile?.(profile, { ms: 600 });
          freed = R.waitForProfile?.(profile, { ms: 15000 });
        } finally {
          await holder?.close();
        }
        freed = await freed;
        check("the profile's lock: free, held while a Chrome has the profile open, free again after", free === false && held === true && lock() === false, JSON.stringify({ free, held, after: lock() }));
        check('keys:signin says plainly that the profile is open in another Chrome, and starts nothing', signin?.ok === false && spawned === 0 && said.some((l) => /open in another Chrome window/.test(l)), JSON.stringify({ signin, spawned, said }));
        check('  and so does the recorder, before it opens anything', /open in another Chrome window/.test(recorder), recorder);
        check("  the run waits a moment for the profile: it gives up while another Chrome holds it, and goes on once it is let go", gaveUp === false && freed === true, JSON.stringify({ gaveUp, freed }));
        // On a free profile: started once, waited for, and the next step said; one that closes at
        // once (another Chrome had it after all, code 21) is said too.
        const run = async (code, ms) => {
          const lines = [];
          const calls = [];
          const done = await S?.signIn?.({ profile, chrome: 'chrome.exe', say: (line) => lines.push(line), quickMs: 50, spawnChrome: (file, list, options) => {
            calls.push({ file, list, options });
            const handlers = {};
            const child = { on: (event, fn) => ((handlers[event] = fn), child) };
            setTimeout(() => handlers.exit?.(code), ms);
            return child;
          } });
          return { done, lines, calls };
        };
        const closed = await run(0, 200);
        const quick = await run(21, 5);
        check('keys:signin waits for the window to close, then says keys:record can run', closed.done?.ok === true && closed.calls.length === 1 && closed.calls[0].file === 'chrome.exe' && JSON.stringify(closed.calls[0].list) === JSON.stringify(args) && closed.calls[0].options === S.SPAWN_OPTIONS && closed.lines.some((l) => /npm run keys:record/.test(l)), JSON.stringify(closed.lines));
        check('  and says so when Chrome closes at once instead', quick.done?.ok === false && quick.lines.some((l) => /closed at once/.test(l)), JSON.stringify(quick.lines));
      } finally {
        fs.rmSync(profile, { recursive: true, force: true });
      }
      {
        // CoArena's request for higher limits is stopped in every tab of the window, not only
        // the one recording; and the recording's context blocks service workers, whose requests
        // would pass the route unseen.
        const { state, context } = await site({});
        const said = [];
        const release = await R.guardContext?.(context, R.PROVIDERS.coarena, (line) => said.push(line));
        const other = await context.newPage();
        await other.goto(`${FIX}/keys`);
        const send = (method) => other.evaluate((m) => fetch('/api/v1/limits/requests', { method: m }).then(() => 'sent', () => 'stopped'), method);
        const post = await send('POST');
        const get = await send('GET');
        await release?.();
        const after = await send('POST');
        await context.close();
        // Of the two POSTs, only the one after the guard came off reaches the site.
        check('CoArena: a POST for higher limits from another tab of the window is stopped, and never reaches the site', typeof release === 'function' && post === 'stopped' && state.seen.filter((r) => r === 'POST /api/v1/limits/requests').length === 1 && said.length === 1, JSON.stringify({ post, seen: state.seen.filter((r) => r.includes('limits')), said }));
        check('  anything else goes on, and the guard comes off when the provider is done', get === 'sent' && after === 'sent', `${get} ${after}`);
        const source = fs.readFileSync(path.join(root, 'scripts/record-keys.mjs'), 'utf8');
        // Service workers are blocked only where a guard needs it (CoArena): Google AI Studio's
        // run should have them as an ordinary page does (it said "Failed to list API keys:
        // permission denied" in the recorder's window, 2026-11-27; the block was one of two
        // possible causes). Each provider's window is launched with its own setting.
        const swFor = (id) => (typeof R.serviceWorkersFor === 'function' ? R.serviceWorkersFor(R.PROVIDERS[id]) : 'no serviceWorkersFor');
        check("  the guard is the context's, and service workers are blocked where a guard needs it, CoArena alone", /await guardContext\(context, provider, say\)/.test(source) && !/page\.route\(provider\.guard/.test(source) && R.PROVIDER_IDS.every((id) => swFor(id) === (id === 'coarena' ? 'block' : 'allow')) && /launchPersistentContext\(profile, \{[^}]*serviceWorkers,/.test(source) && /launchRecording\(\{ serviceWorkers: serviceWorkersFor\(provider\) \}\)/.test(source), JSON.stringify(Object.fromEntries(R.PROVIDER_IDS.map((id) => [id, swFor(id)]))));
      }

      if (FULL) {
        // A key named ephapse-guide already on the list (an earlier run's) is not made a second
        // time: the provider is left out, saying so, before a key is made or a frame is taken.
        const { state, context } = await site({ keys: [{ name: 'my-old-key', key: 'rc_live_0ld0ld0ld0ld0ld0ld0ld0ld0ld0ld0l' }, { name: 'ephapse-guide', key: 'rc_live_1eft0ver1eft0ver1eft0ver1eft' }] });
        const lines = [];
        let inspected = false;
        const before = temps();
        const out = path.join(os.tmpdir(), 'record-keys-never');
        const got = await R.recordProvider(context, provider(), { out, ffmpeg: process.execPath, date, say: (l) => lines.push(l), size: WIN, box: WIN, readyMs: 2500, findMs: 2500, timing: FAST, ask: async () => '', inspect: async () => (inspected = true) });
        await context.close();
        check('a key named ephapse-guide already there: no second is made, the provider is left out, and the owner is told to delete the old one first', got.kept === false && /^left out: a key named ephapse-guide is already on Fixture, from an earlier run\. Delete it there first, then run this again\.$/.test(got.why || '') && state.made.length === 0 && got.key === 'none' && !inspected && !fs.existsSync(out) && [...temps()].every((n) => before.has(n)), JSON.stringify({ why: got.why, made: state.made.length, key: got.key, inspected }));
      }

      if (FULL) {
        // The pipe closing at the first prompt (the controller's process gone): that provider is
        // left out cleanly, no key made and nothing kept.
        const { PassThrough } = await import('node:stream');
        const { state, context } = await site({ signedIn: false });
        const input = new PassThrough();
        const output = new PassThrough();
        let text = '';
        output.on('data', (d) => {
          text += d;
          if (text.endsWith('> ')) input.end();
        });
        const term = R.terminal({ input, output });
        const out = path.join(os.tmpdir(), 'record-keys-never');
        const before = temps();
        const got = await R.recordProvider(context, provider(), { out, ffmpeg: process.execPath, date, say: () => {}, size: WIN, box: WIN, readyMs: 2500, findMs: 2500, timing: FAST, ask: term.ask });
        await context.close();
        check('the input closing at a prompt: that provider is left out cleanly, no key made, nothing kept', got.kept === false && /^left out/.test(got.why || '') && state.made.length === 0 && !fs.existsSync(out) && [...temps()].every((n) => before.has(n)) && text.includes('> skip (the input is closed)'), JSON.stringify({ why: got.why, made: state.made.length, tail: text.slice(-60) }));
      }

      if (FULL) {
        // A site that will not let the owner make a key (Google AI Studio in the recorder's
        // window, 2026-11-27): by hand, the owner types skip. The run ends cleanly: nothing
        // kept, no frame left, and no line telling them to delete a key the list shows is not
        // there; the one honest caveat said instead.
        const { context } = await site({});
        const said = [];
        const asked = [];
        const before = temps();
        const out = path.join(os.tmpdir(), 'record-keys-never');
        const got = await R.recordProvider(context, provider({ steps: R.PROVIDERS.openrouter.steps }), { out, ffmpeg: process.execPath, date, say: (l) => said.push(l), size: WIN, box: WIN, readyMs: 2500, findMs: 2500, timing: FAST, byHand: true, ask: async (q) => (asked.push(q), 'skip') });
        await context.close();
        const left = await framesLeft(before);
        check("a site that will not make a key, by hand: the owner types skip, the provider is left out cleanly, and no key is said to need deleting", got.kept === false && got.why === 'left out, as you asked.' && got.key === 'missing' && said.includes('  Fixture: no key named ephapse-guide is on its list, so there is nothing to delete. If one was made under another name, delete it by hand.') && !said.some((l) => /Delete the key named/.test(l)) && !fs.existsSync(out) && left.length === 0 && !R.pendingKeys().length && asked[0] === 'Recording Fixture. Make a key named ephapse-guide in the window: press New key, fill the form, Create, then Copy. Press Enter here when the key is shown and copied, or type skip and press Enter if the site will not let you make one.', JSON.stringify({ why: got.why, key: got.key, said: said.filter((l) => /key/.test(l)), askedRight: asked[0] === 'Recording Fixture. Make a key named ephapse-guide in the window: press New key, fill the form, Create, then Copy. Press Enter here when the key is shown and copied, or type skip and press Enter if the site will not let you make one.', outWritten: fs.existsSync(out), framesLeft: left, pending: R.pendingKeys() }));
      }

      {
        // A page that refuses keys, as Google AI Studio's did in the recorder's window: read as
        // a refusal, before a key is made or a frame taken, and the provider left out with a
        // plain line pointing to the same page in keys:signin's ordinary window.
        const pattern = R.PROVIDERS.google.refusal;
        const says = (text) => !!pattern && pattern.test(text);
        check("Google's refusal is known by its words: \"Failed to list API keys\", \"permission denied\", and Vietnamese forms (unconfirmed); not a page's ordinary words", says('Failed to list API keys: permission denied. Please try again.') && says('Permission denied') && says('Không thể liệt kê khóa API') && !says('API keys') && !says('Create API key') && !says('Failed to copy'), String(pattern));
        for (const byHand of FULL ? [false, true] : []) {
          const { state, context } = await site({ refuse: true });
          const said = [];
          const asked = [];
          const before = temps();
          const out = path.join(os.tmpdir(), 'record-keys-never');
          const got = await R.recordProvider(context, provider({ label: 'Google AI Studio', refusal: pattern }), { out, ffmpeg: process.execPath, date, say: (l) => said.push(l), size: WIN, box: WIN, readyMs: 2500, findMs: 2500, timing: FAST, byHand, ask: async (q) => (asked.push(q), '') });
          await context.close();
          const left = await framesLeft(before);
          check(`  a page that refuses keys${byHand ? ', by hand' : ''}: left out with a plain line, no key made, nothing asked, kept or left behind`, got.kept === false && /^left out: Google AI Studio's page says it cannot list API keys \("permission denied"\)/.test(got.why || '') && /npm run keys:signin/.test(got.why || '') && state.made.length === 0 && got.key === 'none' && asked.length === 0 && !fs.existsSync(out) && left.length === 0, JSON.stringify({ why: got.why, made: state.made.length, key: got.key, asked, left }));
        }
      }

      if (FULL) {
        // The recorder's own sign-in prompt and its "left out" both point to keys:signin.
        const { context } = await site({ signedIn: false });
        const asked = [];
        const left = await R.recordProvider(context, provider(), { out: path.join(os.tmpdir(), 'record-keys-never'), ffmpeg: process.execPath, date, say: () => {}, size: WIN, box: WIN, readyMs: 2500, findMs: 2500, timing: FAST, ask: async (q) => (asked.push(q), 'skip') });
        await context.close();
        check('a provider left out at sign-in says to sign in with npm run keys:signin, and so does the prompt', left.kept === false && /npm run keys:signin/.test(left.why || '') && /npm run keys:signin/.test(asked[0] || ''), `${asked[0]} · ${left.why}`);
      }
    }

    const ffmpeg = (() => {
      try {
        return findFfmpeg();
      } catch {
        return null;
      }
    })();
    const can = ffmpeg ? ffmpegCan(ffmpeg) : null;
    const ocr = FULL ? R.ocrEngine() : { ok: false, why: 'not looked for in the fast tier' };
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keys-test-'));
    try {
      if (!FULL) console.log('  the deletion matrix, the runs that end before a frame, the recordings and the by-hand run are the slow tier: npm run test:record-keys:full (run it whenever record-keys.mjs, clip-pacing.mjs or ocr-frames.ps1 change).');
      else if (!can?.h264 || !can?.drawtext) console.log(`  skipped the recordings: ${ffmpeg ? `${ffmpeg} cannot make H.264 with the 4× mark` : 'no ffmpeg'} — set FFMPEG to a full ffmpeg build to run them.`);
      else if (!ocr.ok) console.log(`  skipped the recordings: no OCR to check them with (${ocr.why}).`);
      else {
        {
          const { context } = await site({});
          check(`the OCR check reads a made-up key off a page Chrome drew (Windows OCR: ${ocr.languages.join(', ')})`, await R.ocrWorks(context));
          // A key's start blurred and its body sharp beside it, as the probe found; and a keys page's
          // ordinary words, model ids and dates, which must not drop a clip.
          const drawnDir = fs.mkdtempSync(path.join(scratch, 'body-'));
          const page = await context.newPage();
          const look = 'margin:40px;background:#fff;color:#222;font:15px Arial,sans-serif';
          await page.setContent(`<!doctype html><body style="${look}"><div style="filter:blur(6px)">sk-or-v1-</div><div>3f9a0c2d7e1b4a5968c7d0e2f13a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d</div></body>`);
          await page.screenshot({ path: path.join(drawnDir, 'body.png') });
          await page.setContent(`<!doctype html><body style="${look}"><p>Key: <span style="filter:blur(6px)">sk-or-v1-</span> 9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c</p></body>`);
          await page.screenshot({ path: path.join(drawnDir, 'spaced.png') });
          await page.setContent(`<!doctype html><body style="${look}"><p>ephapse-guide · Created 2 days ago · Last used 2026-11-27</p><p>Model: claude-3-5-sonnet-20241022 · deepseek-r1-distill-llama-70b</p><p>Project gen-lang-client-0465123456 · Request 3f2a9c1e-8b7d-4e6f-9a0b-1c2d3e4f5a6b</p></body>`);
          await page.screenshot({ path: path.join(drawnDir, 'ordinary.png') });
          await page.close();
          const read = R.readPictures(drawnDir);
          const found = { body: R.findPersonal(read.get('body.png') || ''), spaced: R.findPersonal(read.get('spaced.png') || ''), ordinary: R.findPersonal(read.get('ordinary.png') || '') };
          check("  and a key's body sharp beside its blurred start, read off the page, drops the clip (a 64-character body on a line of its own, a 32-character one after a space); a page of a key's name, model ids, a project id, a request id and dates does not", found.body.includes('a key body') && found.spaced.includes('a key body') && found.ordinary.length === 0, JSON.stringify(found));
          await context.close();
        }

        // ── a clean recording: signed in by hand, every step by itself ──
        const out = path.join(scratch, 'out');
        const { state, context } = await site({ signedIn: false, createDelay: 3500, requireForm: true });
        // What the clipboard holds before: the Copy press must not change it.
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: FIX });
        const pad = await context.newPage();
        await pad.goto(`${FIX}/keys`);
        await pad.evaluate(() => navigator.clipboard.writeText('sentinel-before'));
        await pad.close();
        const t = talk();
        const seen = {};
        // Through a real terminal over a pipe, as the controller runs it: each prompt read from
        // what is printed, and answered with a line once its hand is done.
        const { PassThrough } = await import('node:stream');
        const answers = new PassThrough();
        const printedOut = new PassThrough();
        let printedText = '';
        printedOut.on('data', (d) => {
          printedText += d;
          if (printedText.endsWith('> ') && printedText.includes('[needs a hand in the window] Sign in to Fixture')) {
            state.signedIn = true;
            answers.write('\n');
          }
        });
        const pipedTerm = R.terminal({ input: answers, output: printedOut });
        const result = await R.recordProvider(context, provider({ steps: R.PROVIDERS.openrouter.steps }), {
          out,
          ffmpeg,
          date,
          say: (line) => {
            t.say(line);
            printedOut.write(`${line}\n`);
          },
          size: WIN,
          box: WIN,
          readyMs: 2500,
          findMs: 4000,
          timing: FAST,
          ask: (question, how) => {
            t.asked.push(question);
            return pipedTerm.ask(question, how);
          },
          inspect: async ({ frames, report, page, rec }) => {
            seen.dir = path.dirname(frames[0]?.file || '');
            seen.ok = report.ok;
            seen.count = frames.length;
            seen.ticks = frames.map((f) => readTick(f.file));
            seen.raw = (rec.end - rec.t0) / 1000;
            seen.fast = fastSeconds(pacedSegments(rec.events));
            const shownAt = await page.evaluate(() => window.__keyShownAt);
            // Every element the provider's list names, where it is at the end (in the dialog,
            // the new key), and the key under the box: soft in every frame written.
            const places = await page.evaluate((list) => [...document.querySelectorAll(list.join(','))].filter((el) => el.checkVisibility() && el.getBoundingClientRect().width > 2).map((el) => {
              const r = el.getBoundingClientRect();
              return { what: el.id || el.className || el.localName, dialog: !!el.closest('dialog'), r: { x: r.x, y: r.y, width: Math.min(r.width, innerWidth - r.x), height: Math.min(r.height, innerHeight - r.y) } };
            }), provider().blur);
            const box = await page.evaluate(() => ['under', 'plain'].map((id) => document.getElementById(id).getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })));
            const own = await page.evaluate(() => ['.user-email', '.who'].map((sel) => document.querySelector(sel).getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })));
            seen.own = { email: device(own[0]), name: device(own[1]) };
            seen.rawOwn = await sharpest(frames.map((f) => f.file), seen.own);
            seen.places = places.map((p) => p.what);
            const page0 = Object.fromEntries(places.filter((p) => !p.dialog).map((p, i) => [`${p.what}#${i}`, device(p.r)]));
            page0['#under'] = device(box[0]);
            page0['#plain'] = device(box[1]);
            const inDialog = Object.fromEntries(places.filter((p) => p.dialog).map((p, i) => [`${p.what}#${i}`, device(p.r)]));
            seen.regions = { page: page0, dialog: inDialog };
            seen.rawPage = await sharpest(frames.map((f) => f.file), page0);
            seen.rawDialog = await sharpest(frames.filter((f) => f.t > shownAt + 150).map((f) => f.file), inDialog);
            seen.afterKey = frames.filter((f) => f.t > shownAt + 150).length;
            seen.copied = await page.evaluate(() => window.__copied);
            const agent = await page.evaluate(() => { const r = document.getElementById('agent').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
            seen.agent = await sharpest(frames.filter((f) => f.t > shownAt + 150).map((f) => f.file), { agent: device(agent) });
            const shownBy = await page.evaluate(() => ['plainkey', 'filled'].map((id) => document.getElementById(id).getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })));
            seen.byContent = await sharpest(frames.filter((f) => f.t > shownAt).map((f) => f.file), { plain: device(shownBy[0]), box: device(shownBy[1]) });
          },
        });
        pipedTerm.close();
        check('a log of what is printed is enough to follow the run: the sign-in asked for a hand, and each step and outcome said', printedText.includes('[needs a hand in the window] Sign in to Fixture in this window') && /Fixture: signed in\./.test(printedText) && /Fixture: recording\./.test(printedText) && /Fixture: pressed "Create key"\./.test(printedText) && /Fixture: set Expiration and Credit limit\./.test(printedText) && /Fixture: recorded \d+\.\d s; the cover held\./.test(printedText) && /Fixture: the key named ephapse-guide was deleted\./.test(printedText), printedText.split('\n').filter((l) => /Fixture:|\[/.test(l)).join(' | '));
        const after = await context.newPage();
        await after.goto(`${FIX}/keys`);
        const clipboard = await after.evaluate(() => navigator.clipboard.readText()).catch((err) => `unread: ${err.message}`);
        await context.close();
        const files = fs.existsSync(out) ? fs.readdirSync(out).sort() : [];
        check('the Copy press is answered as done, both ways a site copies, and the clipboard keeps what it held', seen.copied === 'ok true' && clipboard === 'sentinel-before', `the page saw "${seen.copied}"; the clipboard ${clipboard === 'sentinel-before' ? 'kept what it held' : state.made.includes(clipboard) ? 'held the new key' : 'held something else'}`);
        console.log(`  clean run: ${seen.count} frames written, ${seen.raw?.toFixed(1)} s recorded → ${result.seconds} s, ${seen.fast?.toFixed(1)} s at 4×; ${result.why || 'kept'}`);
        check("OpenRouter's form is filled by the recorder, no prompt: no expiration, the least credit limit, Reset as it was, the key's name", state.form?.name === 'ephapse-guide' && state.form?.expiration === 'never' && state.form?.limit === '1' && state.form?.reset === 'never', JSON.stringify(state.form));
        check('signed out: it asks the owner to sign in, in those words, and waits; nothing else is asked', t.asked.length === 1 && t.asked[0] === 'Sign in to Fixture in this window, then press Enter here (or type skip and press Enter to leave Fixture out; if the site will not let you sign in here, sign in first with npm run keys:signin, then run this again).', JSON.stringify(t.asked));
        check('a clean recording is kept: the clip and its poster, and clips.json', result.kept === true && JSON.stringify(files) === '["clips.json","fixture.jpg","fixture.mp4"]', `${result.why || ''} ${files.join(' ')}`);
        check('every frame written carries the tick, and check() said the cover held', seen.ok === true && seen.count > 20 && seen.ticks.every((n) => n > 0), `${seen.count} frames`);
        check(`the blur covers every element the list names, in every frame written (${seen.places?.length} of them: ${[...new Set(seen.places || [])].join(', ')})`, Object.keys(seen.regions?.page || {}).some((k) => k.startsWith('code#')) && worst(seen.rawPage || {}) < 60 && seen.rawPage['#plain'] >= 120, JSON.stringify(seen.rawPage));
        check("  and the owner's email and name stay sharp in them (only the API key is hidden)", seen.rawOwn?.email >= 100 && seen.rawOwn?.name >= 100, JSON.stringify(seen.rawOwn));
        check('  and the Copy buttons beside the key, named for it, stay sharp: "Copy for your agent" in every frame after the key shows', seen.agent?.agent >= 100, JSON.stringify(seen.agent));
        check('  and the key where no selector names it, in a plain div and in a box a script filled, is blurred in every frame written', worst(seen.byContent || { x: 999 }) < 60, JSON.stringify(seen.byContent));
        check("  and the new key in the dialog, in every frame after it shows", seen.afterKey > 5 && Object.keys(seen.regions.dialog).length >= 1 && worst(seen.rawDialog) < 60, `${seen.afterKey} frames: ${JSON.stringify(seen.rawDialog)}`);
        check('the frames were in a folder of their own, deleted once the clip was made', !!seen.dir && !fs.existsSync(seen.dir), seen.dir);
        if (result.kept) {
          const mp4 = path.join(out, 'fixture.mp4');
          const jpg = path.join(out, 'fixture.jpg');
          const facts = mp4Facts(mp4);
          const log = JSON.parse(fs.readFileSync(path.join(out, 'clips.json'), 'utf8'));
          check('it is a paced MP4: H.264, yuv420p, +faststart, 1472×920, shorter than it was recorded', facts.codec === 'avc1' && facts.chroma === '4:2:0' && facts.bitDepth === 8 && facts.faststart && facts.width === 1472 && facts.height === 920 && facts.duration < seen.raw - 0.3 && seen.fast > 0, `${facts.codec} ${facts.chroma} ${facts.width}×${facts.height}, ${facts.duration.toFixed(2)} s of ${seen.raw.toFixed(2)}, ${seen.fast.toFixed(2)} s at 4×, ${Math.round(facts.bitrate / 1000)} kb/s`);
          check('  its poster the clip\'s size', JSON.stringify(jpegSize(fs.readFileSync(jpg))) === '{"width":1472,"height":920}');
          check('clips.json: { id, recordedAt, seconds, width, height }, of this file', JSON.stringify(Object.keys(log.clips.fixture)) === '["id","recordedAt","seconds","width","height"]' && log.clips.fixture.id === 'fixture' && log.clips.fixture.recordedAt === date && Math.abs(log.clips.fixture.seconds - facts.duration) < 0.02 && log.clips.fixture.width === 1472 && log.clips.fixture.height === 920, JSON.stringify(log));
          // The MP4's own creation time (mvhd, version 0: seconds since 1904).
          const buf = fs.readFileSync(mp4);
          const at = buf.indexOf('mvhd');
          const made = buf[at + 4] === 0 ? buf.readUInt32BE(at + 8) : Number(buf.readBigUInt64BE(at + 8));
          check('  the day is in the MP4\'s own metadata', made - 2082844800 === Date.parse(`${date}T00:00:00Z`) / 1000, `${new Date((made - 2082844800) * 1000).toISOString()}`);
          // Read back from what was kept: every frame of the clip, and the poster.
          const dec = path.join(scratch, 'decoded');
          fs.mkdirSync(dec);
          spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', mp4, '-fps_mode', 'passthrough', '-q:v', '2', path.join(dec, 'o%05d.jpg')]);
          const decoded = fs.readdirSync(dec).sort().map((f) => path.join(dec, f));
          const kept = await sharpest(decoded, seen.regions.page);
          const keptPoster = await sharpest([jpg], { ...seen.regions.page, ...seen.regions.dialog });
          const keptOwn = await sharpest(decoded, seen.own);
          check("  and the owner's email and name are sharp in the clip", keptOwn.email >= 90 && keptOwn.name >= 90, JSON.stringify(keptOwn));
          check(`in every frame of the clip (${decoded.length}) and the poster, the named elements are soft and the page's words sharp`, decoded.length > 30 && worst(kept) < 60 && kept['#plain'] >= 100 && worst(keptPoster) < 60, `${JSON.stringify(kept)} · poster ${JSON.stringify(keptPoster)}`);
          // The tick's corner, against the bar's own colour beside it (x 100-300, the same rows).
          // One filter thread, so a read of the same file is the same every time (clip-pacing.test).
          const greys = (file, x) => [...spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-filter_threads', '1', '-i', file, '-frames:v', '1', '-vf', `crop=64:16:${x}:0`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 20 }).stdout];
          const off = (file) => {
            const bar = greys(file, 200);
            const level = bar.reduce((a, b) => a + b, 0) / bar.length;
            return Math.max(...greys(file, 0).map((v) => Math.abs(v - level)));
          };
          const corners = [off(mp4), off(jpg), off(decoded.at(-1))];
          check("the whole-window shot takes in the tick's corner, and neither the clip nor the poster shows it", corners.every((n) => n <= 12), `clip ${corners[0]}, poster ${corners[1]}, last frame ${corners[2]}`);
        }
        check('the key it made was deleted, by its name, and the other key left alone', state.made.length === 1 && !state.keys.some((k) => k.name === name) && state.keys.some((k) => k.name === 'my-old-key') && result.key === 'deleted' && t.said.some((l) => l.includes(`the key named ${name} was deleted`)), JSON.stringify({ keys: state.keys.map((k) => k.name), key: result.key, said: t.said }));
        check('the key is named for Ctrl+C from the Create press on, before its wait; and not once it is deleted', !!state.pendingAtCreate?.includes(`Delete the key named ${name} on Fixture by hand.`) && !R.pendingKeys?.().length, JSON.stringify({ atCreate: state.pendingAtCreate, after: R.pendingKeys?.() }));
        check('no request left for anywhere but the page, and nothing personal was printed', state.blocked.length === 0 && secretsIn(t, state).length === 0, JSON.stringify({ blocked: state.blocked, printed: secretsIn(t, state).length }));

        // ── a page that shows a key, an email and a name unblurred ──
        // Its first step is not found by itself: the owner presses it in the window. The key sits
        // mid-sentence, which no selector and no content mark catches (a mark needs the text to
        // start as a key does): only the OCR backstop is left to stop the clip.
        const out2 = path.join(scratch, 'out2');
        const leak = await site({ leak: true });
        const t2 = talk();
        const steps = [{ do: 'press', name: 'Make a key', find: [(scope) => scope.getByRole('button', { name: /^make a key$/i })], opens: 'dialog' }, ...R.keySteps().slice(1)];
        const result2 = await R.recordProvider(leak.context, provider({ steps }), {
          out: out2,
          ffmpeg,
          date,
          say: t2.say,
          size: WIN,
          box: WIN,
          readyMs: 2500,
          findMs: 2500,
          timing: FAST,
          forbid: ['Nguyễn Lan', 'Lan Nguyen'],
          ask: async (question) => {
            t2.asked.push(question);
            if (/^Could not find "Make a key"/.test(question)) await leak.context.pages().at(-1).click('#create');
            return '';
          },
        });
        await leak.context.close();
        const kinds = new Set(result2.findings.map((f) => f.kind));
        console.log(`  leaking run: ${result2.why}`);
        check('a step not found by itself is asked of the owner, in those words, and the recording carries on with them', t2.asked.length === 1 && t2.asked[0] === 'Could not find "Make a key" on Fixture\'s page by itself. Do it in the window: press "Make a key", then come back here and press Enter (or type skip and press Enter to leave Fixture out).' && leak.state.made.length === 1, JSON.stringify(t2.asked));
        check('a sharp key and a word of yours in the clip: it fails, saying the kinds and when; the email beside them does not count', result2.kept === false && ['a key prefix', 'a forbidden word'].every((k) => kinds.has(k)) && kinds.size === 2 && /^the clip is not kept: the check of every frame found .*a key prefix at \d+\.\d s/.test(result2.why), result2.why);
        check('  nothing is kept: no clip, no poster, no clips.json', !fs.existsSync(out2) || fs.readdirSync(out2).length === 0, fs.existsSync(out2) ? fs.readdirSync(out2).join(' ') : 'no folder');
        check('  what it found holds a time and a kind only, and nothing it read was printed', result2.findings.every((f) => JSON.stringify(Object.keys(f)) === '["at","kind"]') && secretsIn(t2, leak.state).length === 0, JSON.stringify(secretsIn(t2, leak.state)));
        check('  and its key was deleted all the same', !leak.state.keys.some((k) => k.name === name) && result2.key === 'deleted');
      }

      // ── by hand: the owner makes the key in the window while it records ──
      // The test stands in for the owner: real presses with the mouse (the page hears each as a
      // pointerdown), the name typed, the form filled. The recorder itself types nothing and
      // moves nothing; it covers, records, checks, keeps, and deletes the key strictly.
      if (FULL && can?.h264 && can?.drawtext && ocr.ok) {
        const out4 = path.join(scratch, 'out4');
        const hand = await site({ requireForm: true, createDelay: 1500 });
        const asked4 = [];
        const said4 = [];
        let owner = false;
        let byRecorder = 0;
        hand.context.on('page', (p) => {
          for (const [device, names] of [[p.keyboard, ['type', 'press', 'insertText', 'down', 'up']], [p.mouse, ['move', 'click', 'down', 'up', 'dblclick']]]) {
            for (const nameOf of names) {
              const real = device[nameOf].bind(device);
              device[nameOf] = (...args) => {
                if (!owner) byRecorder += 1;
                return real(...args);
              };
            }
          }
        });
        const seen4 = {};
        const started = Date.now();
        const result4 = await R.recordProvider(hand.context, provider({ steps: R.PROVIDERS.openrouter.steps }), {
          out: out4,
          ffmpeg,
          date,
          say: (line) => said4.push(line),
          size: WIN,
          box: WIN,
          readyMs: 2500,
          findMs: 4000,
          timing: FAST,
          byHand: true,
          ask: async (question) => {
            asked4.push(question);
            if (!/^Recording Fixture\./.test(question)) return '';
            const page = hand.context.pages().at(-1);
            owner = true;
            try {
              const press = async (selector) => {
                const b = await page.locator(selector).boundingBox();
                await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
                await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
                await page.waitForTimeout(450);
              };
              await press('#create');
              await press('#kn');
              await page.keyboard.press('Control+A');
              await page.keyboard.type('ephapse-guide', { delay: 40 });
              await press('#exp');
              await page.selectOption('#exp', 'never');
              await press('#limit');
              await page.keyboard.type('1', { delay: 40 });
              await press('#ok');
              await page.locator('#copy').waitFor({ state: 'visible', timeout: 8000 });
              await page.waitForTimeout(500);
              await press('#copy');
              await page.waitForTimeout(700);
            } finally {
              owner = false;
            }
            return '';
          },
          inspect: async ({ rec }) => {
            seen4.moments = rec.events.filter((e) => e.kind === 'key' && e.t > 0).length;
            seen4.raw = (rec.end - rec.t0) / 1000;
          },
        });
        const took = (Date.now() - started) / 1000;
        await hand.context.close();
        const files4 = fs.existsSync(out4) ? fs.readdirSync(out4).sort() : [];
        console.log(`  by hand: ${seen4.raw?.toFixed(1)} s recorded → ${result4.seconds} s; ${seen4.moments} key moments; the whole provider took ${took.toFixed(1)} s; ${result4.why || 'kept'}`);
        check('by hand: one plain line asks the owner to make the key, and nothing else is asked', asked4.length === 1 && asked4[0] === 'Recording Fixture. Make a key named ephapse-guide in the window: press New key, fill the form, Create, then Copy. Press Enter here when the key is shown and copied, or type skip and press Enter if the site will not let you make one.', JSON.stringify(asked4));
        check("  each of the owner's presses is a moment of the clip, and the recorder types and moves nothing", seen4.moments >= 6 && byRecorder === 0, JSON.stringify({ moments: seen4.moments, byRecorder }));
        check('  the clip is kept, as an automatic one is', result4.kept === true && JSON.stringify(files4) === '["clips.json","fixture.jpg","fixture.mp4"]' && hand.state.form?.name === 'ephapse-guide', `${result4.why || ''} ${files4.join(' ')}`);
        check('  and the key is deleted, by the strict rule', result4.key === 'deleted' && !hand.state.keys.some((k) => k.name === 'ephapse-guide') && hand.state.keys.some((k) => k.name === 'my-old-key') && said4.some((l) => /the key named ephapse-guide was deleted/.test(l)), JSON.stringify({ key: result4.key, keys: hand.state.keys.map((k) => k.name) }));
      }

      if (FULL) {
        // ── the cover broken: check() fails, nothing is encoded or kept ──
        // A last good clip sits in the folder already; the page drops the blur sheet at the Copy
        // press, after the key is made, and gives no way to delete a key.
        const out3 = path.join(scratch, 'out3');
        fs.mkdirSync(out3);
        for (const [file, body] of [['fixture.mp4', 'the last good clip'], ['fixture.jpg', 'its poster'], ['clips.json', '{"clips":{}}\n']]) fs.writeFileSync(path.join(out3, file), body);
        const before = fs.readdirSync(out3).map((f) => `${f}:${fs.readFileSync(path.join(out3, f), 'utf8')}`).join('|');
        const broken = await site({ breakOnCopy: true, noDelete: true });
        const t3 = talk();
        const seen3 = {};
        const result3 = await R.recordProvider(broken.context, provider(), {
          out: out3,
          ffmpeg: ffmpeg || process.execPath,
          date,
          say: t3.say,
          size: WIN,
          box: WIN,
          readyMs: 2500,
          findMs: 4000,
          timing: FAST,
          ask: async (question) => {
            t3.asked.push(question);
            return 'skip';
          },
          inspect: async ({ frames }) => {
            seen3.dir = path.dirname(frames[0]?.file || '');
          },
        });
        await broken.context.close();
        const after = fs.readdirSync(out3).map((f) => `${f}:${fs.readFileSync(path.join(out3, f), 'utf8')}`).join('|');
        console.log(`  broken run: ${result3.why}`);
        check("the page drops the blur sheet: check() fails, and the recording is not kept, saying what broke", result3.kept === false && /^the recording is not kept: .*the blur sheet was dropped/.test(result3.why || ''), result3.why);
        check('  nothing was encoded, and the last good clip, its poster and clips.json are as they were', after === before, after);
        check('  its frames were deleted', !!seen3.dir && !fs.existsSync(seen3.dir), seen3.dir);
        check('  a key the page gives no way to delete is named for the owner to delete by hand', result3.key === 'by hand' && t3.said.includes(`  Delete the key named ${name} on Fixture by hand.`) && broken.state.keys.some((k) => k.name === name), JSON.stringify(t3.said));
        check('  and nothing personal was printed', secretsIn(t3, broken.state).length === 0 && t3.asked.length === 0);
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  } finally {
    await browser.close();
  }
}

const left = [...temps()].filter((n) => !tempsBefore.has(n));
check('no folder of frames, and none of OCR, was left behind', left.length === 0, left.join(' '));

console.log(`\n  the ${FULL ? 'full run (both tiers)' : 'fast tier'} took ${((Date.now() - tierStarted) / 1000).toFixed(1)} s`);
console.log(failures === 0 ? '\n\x1b[32mThe key clips are recorded, checked and kept as they should be.\x1b[0m\n' : `\n\x1b[31m${failures} check(s) failed.\x1b[0m\n`);
process.exit(failures === 0 ? 0 : 1);

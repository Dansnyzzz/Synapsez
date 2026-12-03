/**
 * Translation coverage, and the two ways it rots silently.
 *
 * **A key on one side and not the other.** The failure mode is not a crash — it
 * is a screen that is 90% Vietnamese with three English labels in it, shipped for
 * a year because nobody with Vietnamese as their language was the one reading the
 * diff. So the two dictionaries have to hold exactly the same key set, and this
 * fails the build when they do not.
 *
 * **A `data-i18n` attribute pointing at nothing.** The markup asks for a string
 * that was never written, `t()` returns the key, and the interface shows
 * `nav.projects` to a customer. Every attribute in the page is checked against
 * both dictionaries here.
 *
 *   node test/i18n.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

let failures = 0;
const section = (name) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const check = (label, pass, detail = '') => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗ FAIL\x1b[0m'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) failures += 1;
};

const { vi } = await import('../public/js/locales/vi.js');
const { en } = await import('../public/js/locales/en.js');

section('the two dictionaries describe the same interface');
{
  const viKeys = Object.keys(vi).sort();
  const enKeys = Object.keys(en).sort();

  const missingInVi = enKeys.filter((k) => !(k in vi));
  const missingInEn = viKeys.filter((k) => !(k in en));

  check('every English key has a Vietnamese string', missingInVi.length === 0, missingInVi.join(', '));
  check('and every Vietnamese key has an English one', missingInEn.length === 0, missingInEn.join(', '));
  check('both hold the same number of strings', viKeys.length === enKeys.length, `${viKeys.length} vs ${enKeys.length}`);
  // Owner, 2026-11-10: a step that failed said what it would have done ("Đã ghi nhớ" in red).
  // Every step label the transcript can show has words for when it failed, in both languages.
  const renderSource = fs.readFileSync(new URL('../public/js/render.js', import.meta.url), 'utf8');
  const block = renderSource.slice(renderSource.indexOf('const STEP_VERBS = {'), renderSource.indexOf('};', renderSource.indexOf('const STEP_VERBS = {')));
  const stepKeys = [...new Set([...block.matchAll(/'(step\.[a-z_]+)'/g)].map((m) => m[1]).concat('step.sandbox_python'))];
  const noFailure = stepKeys.filter((key) => !en[`${key}.failed`] || !vi[`${key}.failed`]);
  check(`every step label (${stepKeys.length}) has words for a step that failed`, stepKeys.length > 100 && noFailure.length === 0, noFailure.join(', '));
  check('  and a plain one for a tool with none', !!en['step.failedGeneric'] && !!vi['step.failedGeneric']);

  // An empty string is worse than a missing one: it renders as nothing at all,
  // so a button loses its label rather than showing an obviously wrong one.
  const blank = [...viKeys, ...enKeys].filter((k) => !String(vi[k] ?? '').trim() || !String(en[k] ?? '').trim());
  check('no string is empty', blank.length === 0, [...new Set(blank)].join(', '));

  // `{name}` placeholders have to match, or one language silently drops the value.
  const holes = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const mismatched = viKeys.filter((k) => k in en && holes(vi[k]) !== holes(en[k]));
  check(
    'placeholders match on both sides',
    mismatched.length === 0,
    mismatched.map((k) => `${k}: "${holes(vi[k])}" vs "${holes(en[k])}"`).join(' | '),
  );
}

section('every string the markup asks for exists');
{
  const html = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'index.html'), 'utf8');
  const asked = [
    ...html.matchAll(/data-i18n(?:-html|-placeholder|-title|-aria-label|-alt)?="([^"]+)"/g),
  ].map((m) => m[1]);

  check('the page asks for some strings at all', asked.length > 0, `${asked.length} attributes`);

  const unknown = [...new Set(asked)].filter((key) => !(key in vi) || !(key in en));
  check('and every one of them is defined', unknown.length === 0, unknown.join(', '));

  // The failure the key-set checks cannot see: a label that never got a key.
  const { untranslatedMarkup } = await import('./lib/untranslated.mjs');
  const bare = untranslatedMarkup(html);
  check('no visible text in the page is left without a translation', bare.length === 0, bare.slice(0, 20).join(' | '));
}

section('the product is called Ephapse everywhere a person reads its name');
{
  /*
   * The app was renamed from "AI Remote". A rename that misses one screen, one
   * email or one error message leaves two products in front of the same person.
   *
   * Only these may still say it, because an existing install depends on the
   * old spelling: the scheduled-task name the worker autostart registered (an
   * uninstall has to find it), and the folder downloaded files already live in.
   * And schema.sql, whose first-line comment is part of the fingerprint that
   * decides whether every database migrates: renaming a comment is not worth a
   * schema version, and nobody reads it but a developer.
   */
  const ALLOWED = new Set([
    'scripts/autostart.js',
    'worker/tools.js',
    'server/store/schema.sql',
    'test/attachments.test.mjs',
    'test/i18n.test.mjs',
  ]);
  const root = path.join(import.meta.dirname, '..');
  const walk = (dir) =>
    fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return entry.name === 'vendor' ? [] : walk(rel);
      return /\.(js|mjs|html|css|sql|ps1|sh|json)$/.test(entry.name) ? [rel] : [];
    });
  const offenders = ['public', 'server', 'worker', 'scripts', 'api', 'test']
    .flatMap(walk)
    .filter((rel) => !ALLOWED.has(rel))
    .filter((rel) => fs.readFileSync(path.join(root, rel), 'utf8').includes('AI Remote'));
  check('no user-facing file still says "AI Remote"', offenders.length === 0, offenders.join(', '));
  const { en: english } = await import('../public/js/locales/en.js');
  check('the app name is Ephapse', english['app.name'] === 'Ephapse' && vi['app.name'] === 'Ephapse');
}

section('the strings the script builds are defined too');
{
  // `t('key')` calls in the modules. A literal argument can be checked; anything
  // computed cannot, and is skipped rather than guessed at.
  // Every module that imports `t`, not just the two big ones. `render.js` was
  // missing here, so a key used only by the transcript renderer could go
  // undefined and this suite would still pass.
  // Every module, not a hand-kept list: a key used only by the model browser
  // or the viewer could go undefined while a list of three still passed.
  const roots = fs
    .readdirSync(path.join(import.meta.dirname, '..', 'public', 'js'))
    .filter((name) => name.endsWith('.js'));
  const asked = new Set();
  for (const name of roots) {
    const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'js', name), 'utf8');
    for (const m of source.matchAll(/\bt\(\s*'([^']+)'/g)) asked.add(m[1]);
  }

  check('the script asks for strings', asked.size > 0, `${asked.size} keys`);
  const unknown = [...asked].filter((key) => !(key in vi) || !(key in en));
  check('and every one of them is defined', unknown.length === 0, unknown.join(', '));
}

/**
 * Every browser and desktop action has a sentence.
 *
 * These are drawn as a run of steps in the transcript, and a tool with no entry
 * falls back to its raw name — so one added later reads as `browser_hover` in
 * the middle of a list of plain sentences. Nothing else would catch that: the
 * fallback is deliberate, so it does not throw, and it looks fine to whoever
 * added the tool because they know what it means.
 */
section('every step reads as a sentence');
{
  const render = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'js', 'render.js'), 'utf8');
  const definitions = fs.readFileSync(
    path.join(import.meta.dirname, '..', 'server', 'tools', 'definitions.js'),
    'utf8',
  );

  const described = new Set([...render.matchAll(/^ {2}(\w+): '(step\.[\w.]+)',$/gm)].map((m) => m[1]));
  const tools = [...definitions.matchAll(/^ {4}name: '(\w+)',$/gm)].map((m) => m[1]);

  check('the tools were found at all', tools.length > 50, `${tools.length} tools`);

  /**
   * Every tool, not only the browser and desktop families this began with.
   *
   * A tool with no verb falls back to its own function name, so the transcript
   * shows `skill_read {"name":"…"}` where the rest of the turn is in words. It
   * does not throw, it looks fine to whoever added the tool because they know
   * what it means, and nobody notices until a screenshot of it arrives.
   */
  const undescribed = tools.filter((name) => !described.has(name));
  check('every one of them has a verb', undescribed.length === 0, undescribed.join(', '));

  // And the verbs themselves are real strings in both languages. Covered by the
  // sweep above too, but named here so a failure says which half is missing.
  const keys = [...render.matchAll(/'(step\.[\w.]+)'/g)].map((m) => m[1]);
  const untranslated = [...new Set(keys)].filter((k) => !(k in vi) || !(k in en));
  check('and a translation on both sides', untranslated.length === 0, untranslated.join(', '));

  for (const key of ['steps.browser', 'steps.desktop', 'steps.count', 'step.output', 'step.seconds']) {
    check(`the run itself is labelled: ${key}`, !!vi[key] && !!en[key]);
  }
  // The count and the wait both interpolate a number; a dropped placeholder
  // renders as "{n} steps" to a reader.
  check('the step count names its number', /\{n\}/.test(vi['steps.count']) && /\{n\}/.test(en['steps.count']));
  check('and so does the wait', /\{n\}/.test(vi['step.seconds']) && /\{n\}/.test(en['step.seconds']));
}

section('the onboarding steps are all present');
{
  // Seven steps (the key first since 2026-11-30), and each one has a title and a short name
  // for its tab. A step that renders an empty panel is the kind of thing only a real reader notices.
  for (let step = 1; step <= 7; step += 1) {
    check(`step ${step} has a title and a tab name in both languages`, !!vi[`onb.${step}.title`] && !!en[`onb.${step}.title`] && !!vi[`onb.${step}.tab`] && !!en[`onb.${step}.tab`]);
  }
  check('the step counter names both numbers', [vi, en].every((dict) => /\{n\}/.test(dict['onb.step']) && /\{total\}/.test(dict['onb.step'])), vi['onb.step']);
  check('the levels step names the count and the default, the no-key line where a key goes, the model step Continue', [vi, en].every((dict) => /\{n\}/.test(dict['onb.5.body']) && /\{level\}/.test(dict['onb.5.body']) && /\{where\}/.test(dict['onb.2.noKeyNone']) && /\{next\}/.test(dict['onb.3.body']) && /\{provider\}/.test(dict['onb.3.spends'])));
}

/**
 * Every reason a reply can stop short has a sentence in both languages.
 *
 * `noteStop` in app.js looks up `stop.<kind>` with the kind computed at
 * runtime, so the "strings the script builds" section above cannot see it — a
 * computed key is skipped rather than guessed at. Without this check a new
 * stop kind reaches the transcript as the literal text `stop.max_steps`.
 *
 * Only the kinds that mean the reply is *not* finished: `end_turn`,
 * `tool_use` and `stop_sequence` are never drawn.
 */
section('every way a reply can stop short has a sentence');
{
  const { STOP_KINDS, isComplete } = await import('../server/providers/stop.js');
  const shown = STOP_KINDS.filter((kind) => !isComplete(kind));

  check('there are kinds to check', shown.length > 0, shown.join(', '));
  const missing = shown.filter((kind) => !(`stop.${kind}` in vi) || !(`stop.${kind}` in en));
  check('and each one has a string in both languages', missing.length === 0, missing.join(', '));

  // The two budget exits are the ones a person can act on, so they must exist
  // as kinds at all — a typo here would silently fall back to `stop.unknown`.
  check('running out of steps is one of them', shown.includes('max_steps'));
  check('running out of tokens is another', shown.includes('token_limit'));
}

// A model that cannot run (Task 5c): the notice above the reply that answers in its place, and the key card. Their keys are
// built from the reason (`fallback.${reason}`, `needKey.title.${reason}`), which the section above cannot read, so they are
// named here: every reason, in both languages, in the owner's words. None names the model that failed or its provider; the
// card's other lines name only the provider whose key it offers, the person's own.
section('a model that cannot run: the notice and the key card, in both languages, naming no provider that failed');
{
  // `gone` (Task 5b fix round 2, controller ruling): a model withdrawn, which will not answer again, has a line of its own.
  const REASONS = ['no_key', 'no_credit', 'out', 'down', 'gone'];
  const NOTICE = {
    vi: {
      no_key: 'Model bạn chọn chưa có key để chạy, nên câu này dùng {model} (gợi ý). Model của bạn vẫn giữ nguyên.',
      no_credit: 'Model bạn chọn cần key đã nạp tiền, nên câu này dùng {model} (miễn phí, gợi ý). Model của bạn vẫn giữ nguyên.',
      out: 'Model bạn chọn đang hết lượt, nên câu này dùng {model} (gợi ý). Model của bạn vẫn giữ nguyên.',
      down: 'Model bạn chọn đang không trả lời, nên câu này dùng {model} (gợi ý). Model của bạn vẫn giữ nguyên.',
      gone: 'Model bạn chọn không còn được cung cấp, nên câu này dùng {model} (gợi ý). Bấm nút để dùng model này từ giờ.',
    },
    en: {
      no_key: 'The model you chose has no key to run on yet, so this reply uses {model} (suggested). Your model stays as it is.',
      no_credit: 'The model you chose needs a key with credit, so this reply uses {model} (free, suggested). Your model stays as it is.',
      out: 'The model you chose is out of requests for now, so this reply uses {model} (suggested). Your model stays as it is.',
      down: 'The model you chose is not answering right now, so this reply uses {model} (suggested). Your model stays as it is.',
      gone: 'The model you chose is no longer offered, so this reply uses {model} (suggested). The button keeps it from now on.',
    },
  };
  const TITLE = {
    vi: { no_key: 'Model bạn chọn chưa có key để chạy.', no_credit: 'Model bạn chọn cần key đã nạp tiền.', out: 'Model bạn chọn đang hết lượt.', down: 'Model bạn chọn đang không trả lời.', gone: 'Model bạn chọn không còn được cung cấp.' },
    en: { no_key: 'The model you chose has no key to run on yet.', no_credit: 'The model you chose needs a key with credit.', out: 'The model you chose is out of requests for now.', down: 'The model you chose is not answering right now.', gone: 'The model you chose is no longer offered.' },
  };
  const DICT = { vi, en };
  const off = ['vi', 'en'].flatMap((lang) => REASONS.filter((r) => DICT[lang][`fallback.${r}`] !== NOTICE[lang][r] || DICT[lang][`needKey.title.${r}`] !== TITLE[lang][r]).map((r) => `${lang}:${r}`));
  check('every reason has its notice and its card title, word for word, in both languages', off.length === 0, off.join(', '));
  const lines = {
    vi: { 'fallback.use': 'Dùng {model} từ giờ', 'needKey.add': 'Để trả lời tiếp, thêm key {provider} (miễn phí, khoảng 1 phút).', 'needKey.get': 'Lấy key {provider} ↗', 'needKey.steps': 'Xem từng bước', 'needKey.paste': 'Dán key {n} vào đây', 'chat.continue': 'Tiếp tục' },
    en: { 'fallback.use': 'Use {model} from now on', 'needKey.add': 'To carry on, add a {provider} key (free, about a minute).', 'needKey.addAn': 'To carry on, add an {provider} key (free, about a minute).', 'needKey.get': 'Get a {provider} key ↗', 'needKey.getAn': 'Get an {provider} key ↗', 'needKey.steps': 'Step by step', 'needKey.paste': 'Paste key {n} here', 'chat.continue': 'Continue' },
  };
  const wrong = ['vi', 'en'].flatMap((lang) => Object.entries(lines[lang]).filter(([key, text]) => DICT[lang][key] !== text).map(([key]) => `${lang}:${key}`));
  check('  the button, the line, the links, the box and Continue, in the owner\'s words ("a"/"an" before the name in English)', wrong.length === 0, wrong.join(', '));
  check('  without "(free, about a minute)" where a key gives no free models', !/miễn phí|free/i.test(vi['needKey.addPlain'] + en['needKey.addPlain'] + en['needKey.addPlainAn']) && /\{provider\}/.test(vi['needKey.addPlain']) && /\{provider\}/.test(en['needKey.addPlain']));
  const PROVIDERS = /openrouter|orcarouter|anthropic|claude|openai|gpt|google|gemini|runcrate|coarena/i;
  const named = ['vi', 'en'].flatMap((lang) => Object.entries(DICT[lang]).filter(([key, text]) => /^(fallback|needKey)\./.test(key) && PROVIDERS.test(text)).map(([key]) => `${lang}:${key}`));
  check('  none names a provider: the model answering is {model}, the key offered {provider}', named.length === 0, named.join(', '));
  const every = ['vi', 'en'].map((lang) => Object.keys(DICT[lang]).filter((key) => /^(fallback|needKey)\./.test(key)).sort().join());
  // Twenty since 1.36.0 Task 8: a guest's card, which has no box, says to sign up or try again later (needKey.guest).
  check('  and both languages hold the same of them', every[0] === every[1] && every[0].split(',').length === 20, every[1]);
  check(
    '  a guest\'s card: sign up free, or try again later, in both languages',
    en['needKey.guest'] === 'Sign up free to add a key of your own, or try again later.' && vi['needKey.guest'] === 'Hãy đăng ký miễn phí để thêm key của riêng bạn, hoặc thử lại sau.',
  );
  // The browser draws a reason only from the ones it knows (key-card.js); `gone` is one of them, not drawn as `down`.
  const drawn = (/CANT_RUN_REASONS = new Set\(\[([^\]]*)\]\)/.exec(fs.readFileSync(new URL('../public/js/key-card.js', import.meta.url), 'utf8'))?.[1] || '').match(/[a-z_]+/g) || [];
  check('  and the page draws every one of them, `gone` included, not as another', REASONS.every((r) => drawn.includes(r)), drawn.join());
}

// 1.36.1 (the owner, 2026-12-03, "Cho CoArena vào gợi ý"): two strings point a reader at what a CoArena suggestion means.
// The admin page's line under CoArena's slot says people who use the suggestion agree to what CoArena keeps in the privacy
// notice, which is true only while the notice says CoArena may be suggested and what it keeps; Settings' Strict hint says
// what Strict keeps from being chosen, as the notice's section 6 does. Each language's string is held to its own half.
section('what a person is told about a CoArena suggestion, and about Strict, the privacy notice says too (1.36.1)');
{
  const DICT = { vi, en };
  const notice = fs.readFileSync(new URL('../public/privacy.html', import.meta.url), 'utf8');
  const split = notice.indexOf('<h1 id="en"');
  const words = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
  const HALF = { vi: words(notice.slice(0, split)), en: words(notice.slice(split)) };
  const NOTICE = {
    suggested: { vi: 'và cả khi một mô hình của nó được chọn cho bạn: mô hình quản trị viên gợi ý', en: 'and also when one of its models is chosen for you: the model the administrators suggest' },
    keeps: { vi: 'CoArena giữ mọi câu lệnh và câu trả lời nó nhận, có thể dùng chúng, kể cả trong bộ dữ liệu họ cấp phép cho người khác', en: 'CoArena keeps every prompt and reply it receives, may use them, including in datasets it licenses to others' },
    strict: { vi: 'Khi bật mức này, nhà cung cấp giữ lại những gì được gửi tới, tức CoArena, không bao giờ được chọn cho bạn', en: 'with it on, a provider that keeps what it is sent, CoArena, is never chosen for you' },
  };
  const POLICY = { vi: /thông báo quyền riêng tư/, en: /privacy notice/ };
  const HINT = {
    vi: 'Nghiêm ngặt cũng không để Ephapse tự chọn mô hình CoArena cho bạn, dù là gợi ý, mô hình mặc định hay mô hình thay thế, vì CoArena giữ lại những gì được gửi tới; mô hình CoArena bạn tự chọn vẫn chạy.',
    en: 'Strict also keeps Ephapse from choosing a CoArena model for you, as a suggestion, a default or a fallback, because CoArena keeps what it is sent; a CoArena model you pick yourself still runs.',
  };
  for (const lang of ['vi', 'en']) {
    const missing = ['suggested', 'keeps'].filter((k) => !HALF[lang].includes(NOTICE[k][lang]));
    check(`${lang}: the admin's CoArena line says people agree in the privacy notice, and that half of the notice says CoArena may be suggested and what it keeps`, POLICY[lang].test(DICT[lang]['recommend.keepsNote'] || '') && /\{provider\}/.test(DICT[lang]['recommend.keepsNote'] || '') && missing.length === 0, missing.join(', '));
    check(`  ${lang}: Settings' Strict hint says CoArena is not chosen for you under Strict, as that half of the notice's section 6 does`, String(DICT[lang]['memory.providerPrivacyHint'] || '').includes(HINT[lang]) && HALF[lang].includes(NOTICE.strict[lang]));
  }
}

console.log(
  failures === 0
    ? '\n\x1b[32mAll i18n checks passed.\x1b[0m\n'
    : `\n\x1b[31m${failures} check(s) failed.\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);

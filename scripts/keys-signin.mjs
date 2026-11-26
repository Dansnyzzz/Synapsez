#!/usr/bin/env node
// Sign in to the providers for the key clips' recorder (1.36.0, Task 4), in an ordinary Chrome.
//
//   npm run keys:signin
//
// Google refuses to sign in inside a window a script runs ("Couldn't sign you in: this browser
// or app may not be secure"; the owner, 2026-11-27), and OpenRouter's "Sign in with Google"
// goes there. So this starts the installed Google Chrome, the browser the recorder uses, as
// an ordinary browser on the recorder's own profile (.recordings/chrome-profile/): a process
// of its own, with no automation flag, no debugging port and no DevTools connection, handed
// no pipe, so nothing in it is read or driven from here. The five providers' keys pages open
// in tabs; each sends a person who is not signed in to its sign-in. It waits until the window
// is closed, then says keys:record can run.
//
// The recorder's own window is not disguised: this ordinary window is the whole fix. A profile
// that another Chrome has open (an earlier keys:signin, a recording) is said so plainly, and
// nothing is started.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PROFILE, PROVIDERS, PROVIDER_IDS, profileInUse, IN_USE } from './record-keys.mjs';

// Where Google Chrome is installed, as Playwright's "chrome" channel finds it; null if nowhere.
export function findChrome(env = process.env) {
  const candidates =
    process.platform === 'win32'
      ? [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean).map((dir) => path.join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];
  return candidates.find((file) => fs.existsSync(file)) || null;
}

// What Chrome is started with: the profile, the five keys pages, and nothing else but what a
// first start asks (no welcome page, no default-browser question).
export function signinArgs(profile = PROFILE, urls = PROVIDER_IDS.map((id) => PROVIDERS[id].keysPage)) {
  return [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--new-window', ...urls];
}
// No pipe to it, no environment of ours added: a process of its own.
export const SPAWN_OPTIONS = Object.freeze({ stdio: 'ignore' });

// Start Chrome, wait for its window to be closed, and say what comes next. `quickMs`: a
// Chrome gone sooner than this did not stay open for anyone to sign in (another one had the
// profile after all, and took the tabs).
export async function signIn({ profile = PROFILE, chrome = findChrome(), say = console.log, spawnChrome = spawn, quickMs = 3000 } = {}) {
  if (profileInUse(profile)) {
    say(IN_USE);
    return { ok: false, inUse: true };
  }
  if (!chrome) {
    say('Google Chrome is not installed where it is looked for, and the recorder records in Google Chrome: install it, then run this again.');
    return { ok: false };
  }
  fs.mkdirSync(profile, { recursive: true });
  say('Chrome opens with the five providers\' keys pages. Sign in to each in that window, as you would anywhere; then close the window.');
  const started = Date.now();
  const code = await new Promise((resolve) => {
    let child;
    try {
      child = spawnChrome(chrome, signinArgs(profile), SPAWN_OPTIONS);
    } catch (err) {
      say(`Chrome would not start: ${String(err?.message || err).split('\n')[0]}.`);
      resolve(null);
      return;
    }
    child.on('error', (err) => {
      say(`Chrome would not start: ${String(err?.message || err).split('\n')[0]}.`);
      resolve(null);
    });
    child.on('exit', (exit) => resolve(exit));
  });
  if (code === null) return { ok: false };
  if (Date.now() - started < quickMs) {
    say(`Chrome closed at once (exit ${code}): the profile is likely open in another Chrome window, which took the tabs. Close every window of it, then run this again.`);
    return { ok: false, code };
  }
  say('Signed in where you chose to. You can run npm run keys:record now (for one provider: npm run keys:record -- --provider=<id>).');
  return { ok: true, code };
}

const self = fileURLToPath(import.meta.url);
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
if (process.argv[1] && same(path.resolve(process.argv[1]), self)) {
  if (process.argv.length > 2) {
    console.error('keys:signin takes no arguments: it opens all five providers\' keys pages.');
    process.exit(1);
  }
  process.exitCode = (await signIn()).ok ? 0 : 1;
}

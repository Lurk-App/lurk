// Starts the Lurk that electron-builder has just packed and waits for its first page. On GitHub's machines only: a
// packed Lurk uses the data of whoever is signed in. The tour cannot do it: it needs Node's inspector, which is
// switched off in the packed app (electronFuses in electron-builder.yml).

import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { packed, report } from './package-check.mjs';

const port = 47_921;

/** What the window is called once Lurk's first page has drawn itself. Before that it is "Lurk", as in index.html.
 * @param {string} root */
const firstTitles = (root) =>
  readdirSync(join(root, 'locales')).map((language) => {
    /** @type {{ pages: { subscriptions: string } }} */
    const { pages } = JSON.parse(readFileSync(join(root, 'locales', language, 'shell.json'), 'utf8'));
    return pages.subscriptions;
  });

/** Whether a list of processes holds a Lurk that was started without Chromium's sandbox. Its helper processes do
 * not count. @param {string} processes */
export const withoutSandbox = (processes) =>
  processes.split('\n').some((line) => /(^|\/)lurk .*--no-sandbox/.test(line) && !line.includes(' --type='));

/** The AppImage's start script may leave the sandbox out only where the system does not allow it (SECURITY.md). */
function sandboxProblems() {
  if (process.platform !== 'linux') return [];
  // The same question as in the start script.
  const allowed = spawnSync('unshare', ['-Ur', 'true']).status === 0;
  const without = withoutSandbox(spawnSync('ps', ['-eww', '-o', 'args'], { encoding: 'utf8' }).stdout);
  console.log(
    `Chromium's sandbox: the system ${allowed ? 'allows' : 'forbids'} it, Lurk runs ${without ? 'without' : 'with'} it`,
  );
  return allowed && without ? ["Lurk runs without Chromium's sandbox, although the system allows it"] : [];
}

/** The AppImage's start program may not be the process that Lurk runs in. @param {number} leader */
function endGroup(leader) {
  try {
    process.kill(-leader, 'SIGKILL');
  } catch {
    // Nothing of it is left.
  }
}

/** What is wrong when a packed Lurk starts. @param {string} root the project @param {string} program
 * @param {string[]} [options] @param {number} [seconds] */
export async function problemsAtStart(root, program, options = [], seconds = 60) {
  const titles = firstTitles(root);
  const lurk = spawn(program, [...options, `--remote-debugging-port=${port}`], {
    stdio: ['ignore', 'ignore', 'pipe'],
    // A group of its own, so that everything it starts can be ended with it; Windows knows no such groups.
    detached: process.platform !== 'win32',
  });
  let said = '';
  let ended = '';
  lurk.stderr.setEncoding('utf8').on('data', (/** @type {string} */ text) => (said += text));
  lurk.on('error', ({ message }) => (ended = message));
  lurk.on('exit', (code, signal) => (ended = signal ?? `exit code ${code}`));
  try {
    for (const end = Date.now() + seconds * 1000; Date.now() < end && !ended; await wait(250)) {
      const answer = await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => null);
      const pages = /** @type {{ url: string, title: string }[]} */ ((await answer?.json()) ?? []);
      if (pages.some(({ url, title }) => url.startsWith('lurk://app/') && titles.includes(title))) {
        return sandboxProblems();
      }
    }
    // GitHub's log is public, and a Lurk that runs could write a channel's name. One that never ran cannot.
    return [ended ? `Lurk does not start (${ended}): ${said.slice(-2000)}` : `Lurk shows no page within ${seconds} s`];
  } finally {
    if (process.platform === 'win32') lurk.kill();
    else if (lurk.pid) endGroup(lurk.pid);
    // What is still ending can hold the other end a while longer.
    lurk.stderr.destroy();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await report(() => {
    if (!process.env['CI']) return ["Only on GitHub: this would use the data of this computer's own Lurk"];
    const app = packed(process.cwd());
    return problemsAtStart(process.cwd(), process.platform === 'win32' ? join(app, 'Lurk.exe') : app);
  });
}

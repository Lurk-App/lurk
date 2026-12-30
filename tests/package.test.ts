// The checks of a packed Lurk (scripts/package-check.mjs, package-start.mjs), with packages made up for them.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { problemsIn } from '../scripts/package-check.mjs';
import { problemsAtStart, withoutSandbox } from '../scripts/package-start.mjs';

const temporary = mkdtempSync(join(tmpdir(), 'lurk-package-test-'));
afterAll(() => rmSync(temporary, { recursive: true, force: true }));

type System = 'darwin' | 'win32' | 'linux';
type Files = Record<string, string | Buffer>;
const systems: System[] = ['darwin', 'win32', 'linux'];
const sum = (content: string) => createHash('sha256').update(content).digest('hex');

/** An app.asar with these files at its top; only the header counts. */
function asar(...names: string[]): Buffer {
  const header = Buffer.from(JSON.stringify({ files: Object.fromEntries(names.map((name) => [name, { size: 0 }])) }));
  const sizes = Buffer.alloc(16);
  [4, header.length + 8, header.length + 4, header.length].forEach((size, at) => sizes.writeUInt32LE(size, at * 4));
  return Buffer.concat([sizes, header]);
}

const notices = `Some words about Electron
Framework.framework, which has its notices elsewhere, as has dxcompiler.dll on Windows.

File: d3dcompiler_47.dll
File: Contents/Frameworks/Mantle.framework
File: usr/lib/libone.so.1
File: usr/lib/libtwo.so.4
`;
const project: Files = {
  'package.json': '{ "version": "1.2.3" }',
  LICENSE: 'The licence of Lurk.',
  'THIRD_PARTY_NOTICES.txt': notices,
  'licenses/parts.json': JSON.stringify({
    installers: [
      { parts: [{ files: ['the start program'] }, {}] },
      {
        parts: [
          { files: ['usr/lib/libone.so.1'], sha256: sum('one') },
          { files: ['usr/lib/libtwo.so.4'], sha256: sum('two') },
        ],
      },
    ],
  }),
  'locales/de/shell.json': '{ "pages": { "subscriptions": "Abos" } }',
  'locales/en/shell.json': '{ "pages": { "subscriptions": "Subscriptions" } }',
};

const own = { 'LICENSE.txt': 'The licence of Lurk.', 'THIRD_PARTY_NOTICES.txt': notices };
const electron = { 'LICENSE.electron.txt': 'Electron', 'LICENSES.chromium.html': '<html>' };
/** The files in a folder. */
const within = (folder: string, files: Files): Files =>
  Object.fromEntries(Object.entries(files).map(([name, content]) => [`${folder}/${name}`, content]));

/** A packed Lurk with nothing wrong, as each system has it. */
const sound: Record<System, () => Files> = {
  darwin: () => ({
    ...within('Contents/Resources', { ...own, ...electron, 'app.asar': asar('out', 'package.json') }),
    ...within('Contents/Frameworks', {
      'Electron Framework.framework/A': '',
      'Mantle.framework/A': '',
      'Lurk Helper.app/A': '',
      'Lurk Helper (GPU).app/A': '',
    }),
  }),
  win32: () => ({
    ...within('resources', { ...own, 'app.asar': asar('out', 'package.json') }),
    ...electron,
    'Lurk.exe': 'MZ',
    'd3dcompiler_47.dll': 'MZ',
    'dxcompiler.dll': 'MZ',
  }),
  linux: () => ({
    ...within('resources', { ...own, 'app.asar': asar('out', 'package.json') }),
    ...electron,
    AppRun: '',
    'lurk.desktop': '[Desktop Entry]\nName=Lurk\nExec=AppRun %U\n',
    'usr/lib/libone.so.1': 'one',
    'usr/lib/libtwo.so.4': 'two',
  }),
};

function write(files: Files): string {
  const root = mkdtempSync(join(temporary, 'files-'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  return root;
}

const root = write(project);
/** The problems of a packed Lurk after a change to a sound one. */
function problems(system: System, change: (files: Files) => unknown = () => {}): string[] {
  const files = sound[system]();
  change(files);
  return problemsIn(root, system, write(files));
}

describe('a packed Lurk', () => {
  it.each(systems)('has everything on %s', (system) => {
    expect(problems(system)).toEqual([]);
  });

  it.each([
    ['darwin', 'Contents/Resources/LICENSE.txt'],
    ['darwin', 'Contents/Resources/THIRD_PARTY_NOTICES.txt'],
    ['darwin', 'Contents/Resources/LICENSE.electron.txt'],
    ['darwin', 'Contents/Resources/LICENSES.chromium.html'],
    ['win32', 'resources/LICENSE.txt'],
    ['win32', 'resources/THIRD_PARTY_NOTICES.txt'],
    ['win32', './LICENSE.electron.txt'],
    ['win32', './LICENSES.chromium.html'],
    ['linux', 'resources/LICENSE.txt'],
    ['linux', './LICENSES.chromium.html'],
  ] as const)('on %s needs %s, with something in it', (system, place) => {
    const name = place.replace(/^\.\//, '');
    expect(problems(system, (files) => delete files[name])).toEqual([`${place} is missing`]);
    expect(problems(system, (files) => (files[name] = ''))).toEqual([`${place} is empty`]);
  });

  it("carries the project's own licence and notices, not others or older ones", () => {
    expect(problems('linux', (files) => (files['resources/LICENSE.txt'] = 'Another'))).toEqual([
      'resources/LICENSE.txt is not the LICENSE of the project',
    ]);
    expect(problems('win32', (files) => (files['resources/THIRD_PARTY_NOTICES.txt'] = 'Older'))).toEqual([
      'resources/THIRD_PARTY_NOTICES.txt is not the THIRD_PARTY_NOTICES.txt of the project',
    ]);
  });

  it('holds nothing in app.asar but what was built', () => {
    const file = 'resources/app.asar';
    expect(problems('win32', (files) => (files[file] = asar('out', 'node_modules', 'package.json')))).toEqual([
      expect.stringMatching(/^app\.asar must hold out and package\.json only .*: node_modules$/),
    ]);
    expect(problems('win32', (files) => delete files[file])).toEqual([expect.stringContaining('it is missing')]);
  });

  it('has no elevate.exe', () => {
    expect(problems('win32', (files) => (files['resources/elevate.exe'] = 'MZ'))).toEqual([
      expect.stringContaining('resources/elevate.exe is there without a notice'),
    ]);
  });

  it('has a notice for every framework and library', () => {
    expect(problems('darwin', (files) => (files['Contents/Frameworks/New.framework/A'] = ''))).toEqual([
      expect.stringMatching(/^Contents\/Frameworks\/New\.framework is there, .* does not name it: .*parts\.json/),
    ]);
    // Neither is libone.so.1, although the one name lies in the other.
    for (const name of ['libone.so.1.0.0', 'libone.so.10', 'libone.so']) {
      expect(problems('linux', (files) => (files[`usr/lib/${name}`] = 'one'))).toEqual([
        expect.stringContaining(`usr/lib/${name} (SHA-256 ${sum('one')}) is there, `),
      ]);
    }
    // On Windows these are the DLLs beside Lurk.exe. The notices name dxcompiler.dll, not compiler.dll.
    for (const name of ['unknown.dll', 'NEW.DLL', 'compiler.dll']) {
      expect(problems('win32', (files) => (files[name] = 'MZ'))).toEqual([
        expect.stringMatching(new RegExp(`^${name} \\(SHA-256 ${sum('MZ')}\\) is there, .* does not name it`)),
      ]);
    }
  });

  it('has every framework and library that the notices name', () => {
    expect(problems('linux', (files) => delete files['usr/lib/libtwo.so.4'])).toEqual([
      `THIRD_PARTY_NOTICES.txt names usr/lib/libtwo.so.4 (SHA-256 ${sum('two')}), which is not there`,
    ]);
    expect(problems('darwin', (files) => delete files['Contents/Frameworks/Mantle.framework/A'])).toEqual([
      'THIRD_PARTY_NOTICES.txt names Contents/Frameworks/Mantle.framework, which is not there',
    ]);
    expect(problems('win32', (files) => delete files['d3dcompiler_47.dll'])).toEqual([
      'THIRD_PARTY_NOTICES.txt names d3dcompiler_47.dll, which is not there',
    ]);
  });

  it('has the very libraries that are described, not others of the same name', () => {
    const said = 'is not the file that licenses/parts.json describes';
    expect(problems('linux', (files) => (files['usr/lib/libone.so.1'] = 'newer'))).toEqual([
      expect.stringContaining(`usr/lib/libone.so.1 (SHA-256 ${sum('newer')}) ${said}`),
    ]);
    const folder = (files: Files) => {
      delete files['usr/lib/libone.so.1'];
      files['usr/lib/libone.so.1/A'] = 'one';
    };
    expect(problems('linux', folder)).toEqual([expect.stringContaining(`usr/lib/libone.so.1 ${said}`)]);
  });

  it('has no library whose SHA-256 is not in the list', () => {
    const unknown = write({ ...project, 'licenses/parts.json': '{ "installers": [] }' });
    expect(problemsIn(unknown, 'linux', write(sound.linux()))).toEqual(
      ['one', 'two'].map((name) =>
        expect.stringMatching(
          new RegExp(
            `^usr/lib/lib${name}\\.so\\.\\d \\(SHA-256 ${sum(name)}\\) has no SHA-256 in licenses/parts\\.json`,
          ),
        ),
      ),
    );
    // The frameworks of the Mac app are folders.
    expect(problemsIn(unknown, 'darwin', write(sound.darwin()))).toEqual([]);
  });

  it('may have a library under two names, a link and the file it leads to, which are the same', () => {
    const names = ['libone.so.1', 'libone.so.1.0.0'].map((name) => `usr/lib/${name}`);
    const text = names.map((name) => `File: ${name}\n`).join('');
    const both = write({
      ...project,
      'THIRD_PARTY_NOTICES.txt': text,
      'licenses/parts.json': JSON.stringify({ installers: [{ parts: [{ files: names, sha256: sum('one') }] }] }),
    });
    const packed = (second: string) => {
      const files: Files = { ...sound.linux(), 'resources/THIRD_PARTY_NOTICES.txt': text, [names[1]!]: second };
      delete files['usr/lib/libtwo.so.4'];
      return write(files);
    };
    expect(problemsIn(both, 'linux', packed('one'))).toEqual([]);
    expect(problemsIn(both, 'linux', packed('other'))).toEqual([
      expect.stringContaining(`${names[1]} (SHA-256 ${sum('other')}) is not the file`),
    ]);
  });

  it("has a menu entry on Linux that leaves Chromium's sandbox on", () => {
    const start = 'Exec=AppRun --no-sandbox %U';
    expect(problems('linux', (files) => (files['lurk.desktop'] = `[Desktop Entry]\n${start}\n`))).toEqual([
      expect.stringMatching(new RegExp(`without Chromium's sandbox .*: ${start}$`)),
    ]);
    const missing = ['there is no menu entry (*.desktop) that starts Lurk'];
    expect(problems('linux', (files) => delete files['lurk.desktop'])).toEqual(missing);
    expect(problems('linux', (files) => (files['lurk.desktop'] = '[Desktop Entry]\n'))).toEqual(missing);
  });
});

describe('the command', () => {
  /** Runs the check as on another system. */
  const run = (cwd: string, system: System, env = {}) => {
    const pretend = `data:text/javascript,Object.defineProperty(process,'platform',{value:'${system}'})`;
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ['--import', pretend, resolve('scripts/package-check.mjs')],
      { cwd, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '', ...env } },
    );
    return { status, stdout, stderr };
  };
  const release = {
    darwin: 'release/mac-arm64/Lurk.app',
    win32: 'release/win-unpacked',
    linux: 'release/Lurk-1.2.3-linux-x86_64.AppImage',
  };
  /** A project with a packed Lurk. The AppImage is a script that unpacks itself, as a real one does. */
  const pack = (system: System, files: Files) => {
    const cwd = write(project);
    const app = join(cwd, system === 'linux' ? 'prepared' : release[system]);
    cpSync(write(files), app, { recursive: true });
    if (system === 'linux') {
      const image = join(cwd, release.linux);
      const unpacks = `mkdir squashfs-root && cp -R "${app}/." squashfs-root`;
      mkdirSync(dirname(image));
      writeFileSync(
        image,
        `#!/bin/sh\ncase "$1" in\n--appimage-extract) ${unpacks} ;;\n*) echo Version 7 >&2 ;;\nesac\n`,
      );
      chmodSync(image, 0o755);
    }
    return cwd;
  };
  // Windows starts no script by its first line.
  const here = systems.filter((system) => system !== 'linux' || process.platform !== 'win32');

  it.each(here)('finds what was packed for %s', (system) => {
    expect(run(write(project), system)).toMatchObject({
      status: 1,
      stderr: expect.stringContaining(`${release[system]} is missing (npm run package)`),
    });
    expect(run(pack(system, sound[system]()), system)).toMatchObject({ status: 0, stderr: '' });
    const bad = pack(system, { ...sound[system](), 'resources/elevate.exe': 'MZ' });
    expect(run(bad, system)).toMatchObject({ status: 1, stderr: expect.stringMatching(/^- resources\/elevate\.exe/) });
    // On GitHub it stands on the pull request.
    expect(run(bad, system, { GITHUB_ACTIONS: 'true' }).stderr).toMatch(/^::error::resources\/elevate\.exe/);
  });

  it.runIf(here.includes('linux'))('says what the AppImage holds, and leaves nothing behind', () => {
    const TMPDIR = mkdtempSync(join(temporary, 'tmp-'));
    const { stdout } = run(pack('linux', sound.linux()), 'linux', { TMPDIR });
    expect(stdout).toContain('Version 7');
    expect(stdout).toMatch(
      /^usr\/lib\/libone\.so\.1: 7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed$/m,
    );
    expect(readdirSync(TMPDIR)).toEqual([]);
  });

  it.runIf(here.includes('linux'))('says in one run everything that is wrong with the libraries', () => {
    const files = sound.linux();
    delete files['usr/lib/libtwo.so.4'];
    const others = { 'libone.so.1': 'newer', 'libnew.so.2': 'new', 'libold.so.3': 'old' };
    const { status, stderr } = run(pack('linux', { ...files, ...within('usr/lib', others) }), 'linux');
    expect(status).toBe(1);
    expect(stderr.trim().split('\n')).toHaveLength(4);
    for (const [name, content] of Object.entries(others)) {
      expect(stderr).toContain(`- usr/lib/${name} (SHA-256 ${sum(content)}) is `);
    }
    expect(stderr).toContain(`usr/lib/libtwo.so.4 (SHA-256 ${sum('two')}), which is not there`);
  });

  it.runIf(here.includes('linux'))('is red for an AppImage that needs libfuse2', () => {
    const cwd = pack('linux', sound.linux());
    appendFileSync(join(cwd, release.linux), '# dlopen(): error loading libfuse.so.2\n');
    expect(run(cwd, 'linux')).toMatchObject({ status: 1, stderr: expect.stringContaining('needs libfuse2') });
  });

  it.runIf(here.includes('linux'))('is red for an AppImage that does not unpack itself', () => {
    const cwd = pack('linux', sound.linux());
    writeFileSync(join(cwd, release.linux), '#!/bin/sh\necho this system is too old >&2\nexit 3\n');
    expect(run(cwd, 'linux')).toMatchObject({
      status: 1,
      stderr: expect.stringContaining('does not unpack itself (exit code 3): this system is too old'),
    });
  });
});

describe('the start of a packed Lurk', () => {
  /** Stands in for Lurk: answers with this page at the address where Chromium lists its pages. */
  const standIn = (page: object) => {
    const code = `import { createServer } from 'node:http';
      const port = process.argv.at(-1).split('=')[1];
      createServer((_, answer) => answer.end('${JSON.stringify([page])}')).listen(port, '127.0.0.1');`;
    return [join(write({ 'lurk.mjs': code }), 'lurk.mjs')];
  };
  const url = 'lurk://app/index.html';

  it('is done when the window is called like the first page', async () => {
    expect(await problemsAtStart(root, process.execPath, standIn({ url, title: 'Abos' }))).toEqual([]);
  });

  it('is not done while the page has not drawn itself, or with another page', async () => {
    for (const page of [
      { url, title: 'Lurk' },
      { url: 'chrome-error://chromewebdata/', title: 'Abos' },
    ]) {
      expect(await problemsAtStart(root, process.execPath, standIn(page), 1.5)).toEqual([
        'Lurk shows no page within 1.5 s',
      ]);
    }
  });

  it('says what a program says that ends or cannot be started', async () => {
    const script = join(write({ 'lurk.mjs': "console.error('no FUSE here'); process.exit(127);" }), 'lurk.mjs');
    expect(await problemsAtStart(root, process.execPath, [script])).toEqual([
      expect.stringMatching(/^Lurk does not start \(exit code 127\): no FUSE here/),
    ]);
    expect(await problemsAtStart(root, join(root, 'no-such-program'))).toEqual([expect.stringContaining('ENOENT')]);
  });

  it.skipIf(process.platform === 'win32')('leaves nothing running, not even what a start program started', async () => {
    const [script = ''] = standIn({ url, title: 'Abos' });
    const code = `import { spawn } from 'node:child_process';
      spawn(process.execPath, [${JSON.stringify(script)}, process.argv.at(-1)], { stdio: 'inherit' });`;
    const starter = join(write({ 'starter.mjs': code }), 'starter.mjs');
    expect(await problemsAtStart(root, process.execPath, [starter])).toEqual([]);
    await expect.poll(() => fetch('http://127.0.0.1:47921/json/list').catch(() => 'ended')).toBe('ended');
  });

  it('knows a Lurk without the sandbox from its helper processes', () => {
    expect(withoutSandbox('/tmp/.mount_Lurk/lurk --no-sandbox --remote-debugging-port=1\n')).toBe(true);
    expect(withoutSandbox('/tmp/.mount_Lurk/lurk --remote-debugging-port=1\n')).toBe(false);
    expect(withoutSandbox('/tmp/.mount_Lurk/lurk --type=utility --no-sandbox\n')).toBe(false);
    expect(withoutSandbox('/usr/bin/other --no-sandbox\n')).toBe(false);
  });

  it('never happens outside CI, where it would use the data of the computer it runs on', () => {
    const { status, stderr } = spawnSync(process.execPath, [resolve('scripts/package-start.mjs')], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, CI: '' },
    });
    expect({ status, stderr }).toEqual({ status: 1, stderr: expect.stringContaining('Only on GitHub') });
  });
});

describe('the files of the packaging', () => {
  // The SHA-256 of the newer tools' libraries come from the first run of package:check on Linux, which is an error
  // while one is missing. Here "none yet" passes until then: the commit that adds them takes it out.
  it('know every library of the AppImage by its name, and all of them by their SHA-256 or none yet', () => {
    const list = JSON.parse(readFileSync('licenses/parts.json', 'utf8')) as {
      installers: { parts: { files?: string[]; sha256?: string }[] }[];
    };
    const libraries = list.installers
      .flatMap(({ parts }) => parts)
      .filter(({ files }) => files?.[0]?.startsWith('usr/lib/'));
    expect(libraries).toHaveLength(6);
    for (const file of libraries.flatMap(({ files }) => files)) expect(file).toMatch(/^usr\/lib\/lib[^/]+\.so\.\d/);
    const sums = libraries.flatMap(({ sha256 }) => sha256 ?? []);
    expect([0, libraries.length]).toContain(sums.length);
    for (const sha256 of sums) expect(sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('ask nobody to accept a licence: electron-builder does so for such a file in build/', () => {
    expect(readdirSync('build').filter((name) => /^(licen[sc]e|eula)[._]/i.test(name))).toEqual([]);
  });

  it('name the licence, the source and the start without the sandbox in the release notes, in both languages', () => {
    const text = readFileSync('.github/release-notes.md', 'utf8');
    for (const words of ['GPL-3.0-or-later', 'https://github.com/Lurk-App/lurk/tree/v{{version}}', 'SECURITY.md']) {
      expect(text.split(words)).toHaveLength(3);
    }
  });
});

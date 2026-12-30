// What must be in the Lurk that electron-builder has just packed for this system, and what must not:
// `npm run package:check`, after `npm run package`. Whether it runs is another question (package-start.mjs).

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Where an unpacked Lurk has its own resources, the licences that Electron brings, and the frameworks or libraries
 * that Electron and electron-builder add. On Windows these lie beside Lurk.exe, among other files.
 * @typedef {'darwin' | 'win32' | 'linux'} System
 * @type {Record<System, { resources: string, licences: string, added: string, isAdded: RegExp }>}
 */
const layouts = {
  darwin: {
    resources: 'Contents/Resources',
    licences: 'Contents/Resources',
    added: 'Contents/Frameworks/',
    isAdded: /^(?!Lurk Helper.*\.app$)/,
  },
  win32: { resources: 'resources', licences: '.', added: '', isAdded: /\.dll$/i },
  linux: { resources: 'resources', licences: '.', added: 'usr/lib/', isAdded: /^/ },
};

const noticesFile = 'THIRD_PARTY_NOTICES.txt';
const listFile = 'licenses/parts.json';

/** What electron-builder has packed for this system. @param {string} root the project */
export function packed(root) {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const place = {
    darwin: 'release/mac-arm64/Lurk.app',
    win32: 'release/win-unpacked',
    linux: `release/Lurk-${version}-linux-x86_64.AppImage`,
  }[/** @type {System} */ (process.platform)];
  if (!existsSync(join(root, place))) throw new Error(`${place} is missing (npm run package)`);
  return resolve(root, place);
}

/** Does a check and writes what it finds, or what stops it, where a person sees it.
 * @param {() => string[] | Promise<string[]>} check */
export async function report(check) {
  /** @type {string[]} */
  let problems;
  try {
    problems = await check();
  } catch (error) {
    problems = [error instanceof Error ? error.message : String(error)];
  }
  // GitHub shows such a line on the pull request; a line break in it is %0A.
  const github = Boolean(process.env['GITHUB_ACTIONS']);
  for (const problem of problems) {
    console.error(github ? `::error::${problem.replaceAll('%', '%25').replaceAll('\n', '%0A')}` : `- ${problem}`);
  }
  if (problems.length) process.exitCode = 1;
}

/** What lies at the top of an app.asar: its header is JSON behind four numbers, the last of them its length.
 * @param {string} file */
function topOfAsar(file) {
  const bytes = readFileSync(file);
  /** @type {{ files: Record<string, unknown> }} */
  const header = JSON.parse(bytes.toString('utf8', 16, 16 + bytes.readUInt32LE(12)));
  return Object.keys(header.files);
}

/** Whether the text names exactly this file: "libX.so.1.2" is not "libX.so.1", nor is "dxcompiler.dll" "compiler.dll".
 * @param {string} text @param {string} name */
function isNamed(text, name) {
  const around = text.split(name);
  return around.slice(1).some((after, index) => !/^[\w.]/.test(after) && !/[\w.-]$/.test(around[index] ?? ''));
}

/** Neither a folder nor a link that leads nowhere can be read. @param {string} file */
const sha256Of = (file) =>
  existsSync(file) && statSync(file).isFile()
    ? createHash('sha256').update(readFileSync(file)).digest('hex')
    : undefined;

/** Everything that is wrong with an unpacked Lurk.
 * @param {string} root the project @param {System} system @param {string} app the unpacked Lurk */
export function problemsIn(root, system, app) {
  /** @type {string[]} */
  const problems = [];
  const { resources, licences, added, isAdded } = layouts[system];

  /** @param {string} place @param {string} [original] */
  const needs = (place, original) => {
    const file = join(app, place);
    if (!existsSync(file)) problems.push(`${place} is missing`);
    else if (!statSync(file).size) problems.push(`${place} is empty`);
    else if (original && !readFileSync(file).equals(readFileSync(join(root, original)))) {
      problems.push(`${place} is not the ${original} of the project`);
    }
  };
  needs(`${resources}/LICENSE.txt`, 'LICENSE');
  needs(`${resources}/${noticesFile}`, noticesFile);
  needs(`${licences}/LICENSE.electron.txt`);
  needs(`${licences}/LICENSES.chromium.html`);

  const asar = join(app, resources, 'app.asar');
  const strangers = existsSync(asar)
    ? topOfAsar(asar).filter((name) => name !== 'out' && name !== 'package.json')
    : ['nothing: it is missing'];
  if (strangers.length) {
    problems.push(
      `app.asar must hold out and package.json only ("files" in electron-builder.yml): ${strangers.join(', ')}`,
    );
  }
  if (existsSync(join(app, 'resources/elevate.exe'))) {
    problems.push('resources/elevate.exe is there without a notice (packElevateHelper in electron-builder.yml)');
  }

  // The text is broken into lines, and a name can hold a space: "Electron Framework.framework".
  const notices = readFileSync(join(root, noticesFile), 'utf8').replace(/\s+/g, ' ');
  /** @type {{ installers: { parts: { files?: string[], sha256?: string }[] }[] }} */
  const { installers } = JSON.parse(readFileSync(join(root, listFile), 'utf8'));
  const parts = installers.flatMap((installer) => installer.parts);
  /** @param {string} file */
  const described = (file) => parts.find(({ files }) => files?.includes(file))?.sha256;
  // With the SHA-256 in every problem, one run says all that the list needs.
  /** @param {string} file @param {string | undefined} sha256 */
  const withSum = (file, sha256) => (sha256 ? `${file} (SHA-256 ${sha256})` : file);

  const folder = join(app, added);
  const there = (existsSync(folder) ? readdirSync(folder) : []).filter((name) => isAdded.test(name));
  for (const name of there) {
    const file = `${added}${name}`;
    const sha256 = sha256Of(join(app, file));
    const found = withSum(file, sha256);
    if (!isNamed(notices, name)) {
      problems.push(
        `${found} is there, and ${noticesFile} does not name it: ` +
          `describe it in ${listFile} (CONTRIBUTING.md, "Parts from others")`,
      );
    } else if (described(file)) {
      // The same name can stand for another version, which may have another licence.
      if (sha256 === described(file)) continue;
      problems.push(
        `${found} is not the file that ${listFile} describes: ` +
          'find out which version it is, and its licence (CONTRIBUTING.md, "Parts from others")',
      );
    } else if (system === 'linux') {
      // On the other systems they come with Electron, whose version is in package-lock.json. The Mac's are folders.
      problems.push(
        `${found} has no SHA-256 in ${listFile}: ` +
          'find out which version it is, and write both down (CONTRIBUTING.md, "Parts from others")',
      );
    }
  }
  for (const [, name = ''] of notices.matchAll(new RegExp(`File: ${added}(\\S+)`, 'g'))) {
    const file = `${added}${name}`;
    if (!isAdded.test(name) || there.includes(name)) continue;
    problems.push(`${noticesFile} names ${withSum(file, described(file))}, which is not there`);
  }

  if (system === 'linux') {
    const entry = readdirSync(app).find((name) => name.endsWith('.desktop'));
    const start = entry && /^Exec=.*$/m.exec(readFileSync(join(app, entry), 'utf8'))?.[0];
    if (!start) problems.push('there is no menu entry (*.desktop) that starts Lurk');
    else if (start.includes('--no-sandbox')) {
      problems.push(
        `the menu entry starts Lurk without Chromium's sandbox (toolsets in electron-builder.yml): ${start}`,
      );
    }
  }
  return problems;
}

/** Lets an AppImage unpack itself, which needs nothing of the system. @param {string} image @param {string} into */
function unpack(image, into) {
  const { status, error, stderr } = spawnSync(image, ['--appimage-extract'], {
    cwd: into,
    encoding: 'utf8',
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const app = readdirSync(into).find((name) => existsSync(join(into, name, 'AppRun')));
  if (!app)
    throw new Error(`the AppImage does not unpack itself (${error?.message ?? `exit code ${status}`}): ${stderr}`);
  return join(into, app);
}

/** What is wrong with the start program. It is the first part of an AppImage, smaller than what is searched here; what
 * follows it is compressed. @param {string} image */
const startProblems = (image) =>
  readFileSync(image)
    .subarray(0, 2 ** 21)
    .includes('libfuse.so.2')
    ? ['the AppImage needs libfuse2, which newer systems do not bring (toolsets in electron-builder.yml)']
    : [];

/** What a person needs to describe a set of tools nobody has looked into. @param {string} image @param {string} app */
function describe(image, app) {
  const { stdout, stderr } = spawnSync(image, ['--appimage-version'], { encoding: 'utf8' });
  console.log(`The start program says of itself: ${`${stdout}${stderr}`.trim()}`);
  const folder = join(app, 'usr/lib');
  for (const name of existsSync(folder) ? readdirSync(folder) : []) {
    console.log(`usr/lib/${name}: ${sha256Of(join(folder, name)) ?? 'no file'}`);
  }
}

/** @param {string} root */
function check(root) {
  const app = packed(root);
  const system = /** @type {System} */ (process.platform);
  if (system !== 'linux') return problemsIn(root, system, app);
  const temporary = mkdtempSync(join(tmpdir(), 'lurk-package-'));
  try {
    const unpacked = unpack(app, temporary);
    describe(app, unpacked);
    return [...startProblems(app), ...problemsIn(root, system, unpacked)];
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await report(() => check(process.cwd()));
}

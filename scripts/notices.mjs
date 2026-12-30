// The notices of everything from others in Lurk's installers.
// `npm run notices` writes THIRD_PARTY_NOTICES.txt; `npm run notices:check` fails when it no longer fits
// package-lock.json, the packages in node_modules or licenses/parts.json, the list kept by hand of what no
// package says by itself. The build stops for code without a notice (noticeGuard). What to do then:
// CONTRIBUTING.md, "Parts from others".

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Something from others. It has texts (files in licenses/), or `missing` says openly which one is not here yet.
 * `inferredVersion`: one that nobody states; `about` says what it follows from.
 * `sign`: a piece of its code, for a part of a bundle that neither the source map nor an import shows. `sha256`: of
 * its file, for scripts/package-check.mjs; a second one in `files` is a link to the first, with the same content.
 * @typedef {{
 *   name: string, version?: string, inferredVersion?: string, license: string, source?: string, files?: string[],
 *   sha256?: string, about?: string, texts?: string[], missing?: string, sign?: string,
 * }} Part
 *
 * A package with work of others in its built files: what is in it, and the comments in it that name a source or a
 * licence without a copyright line. `file`: its one built file, whose source map shows what is inside; `files`: of a
 * package without such a map, those that Lurk loads.
 * @typedef {{
 *   file?: string, files?: string[], contains: Part[],
 *   notes: { file: string, comment: string, about: string, texts?: string[], missing?: string }[],
 * }} Bundle
 *
 * What only one system's installer adds; `toolset`: electron-builder's set of tools it was read from.
 * @typedef {{ system: string, toolset?: Record<string, string>, about: string, parts: Part[] }} Installer
 *
 * licenses/parts.json. `read`: packages in which a person found no work of others. `tools`: development packages
 * that put something of their own into Lurk; `from` is the package that uses them. `excerpts`: the part of a
 * package's list of other licences that concerns Lurk. Lines of dashes divide such a file; `words` are in that part.
 * @typedef {{
 *   read: string[], tools: { name: string, from: string, about: string }[], bundles: Record<string, Bundle>,
 *   excerpts: Record<string, { file: string, words: string }>,
 *   electron: { version: string, chromium: string, about: string }, installers: Installer[],
 *   texts: Record<string, { from: string, sha256: string }>,
 * }} List
 *
 * @typedef {{
 *   version: string, license?: string,
 *   dependencies?: Record<string, string>, optionalDependencies?: Record<string, string>,
 * }} LockedPackage
 * @typedef {{ packages: Record<string, LockedPackage> }} Lock
 *
 * @typedef {{ heading: string, lines: string[], texts: string[] }} Entry
 */

const noticesFile = 'THIRD_PARTY_NOTICES.txt';
const listFile = 'licenses/parts.json';

/** The licences of the packages looked at so far. Another one is a question for a person, not for this script. */
const knownLicences = ['Apache-2.0', 'ISC', 'MIT'];

const apacheTerms = 'TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION';

/** A block comment, line comments below each other, or one behind code: after a space, unlike the // of an address. */
const commentPattern = /\/\*[\s\S]*?\*\/|(?:^[ \t]*\/\/.*(?:\n|$))+|(?<=[ \t])\/\/(?:(?!\/\*).)*/gm;
/** A notice of its own. In the second one the capitals tell "Copyright Ann" from "the copyright holders". */
const noticePatterns = [
  /copyright\s+(?:\(c\)|©|\d{4})|permission is hereby granted/i,
  /\b(?:Copyright|COPYRIGHT)\s+\S|\bcopyright\s+\p{Lu}/u,
];
/** A comment that names where code comes from. */
const originPattern =
  /\b(?:adapted|borrowed|copied|derived|inspired|ported|taken) (?:from|by)\b|\b(?:from|source|for reference):?\s+https?:|stackoverflow\.com/i;
/** A comment that names a licence. */
const licencePattern = /@licen[sc]e\b|\blicen[sc]ed (by|under)\b|\b(?:MIT|BSD|ISC|Apache|[AL]?GPL|MPL|CC0)\b|\(c\)|©/;
/** How a package's own files point to its licence file, which is printed whole. */
const ownTermsPattern =
  /licensed under the \S+ license(?: found in the|\.\s+See the)\s+LICENSE file in the root directory/;
/** The licence files that are printed whole, and what else can hold notices. */
const licenceFilePattern = /^(licen[sc]e|copying|notice)([.-][^/]*)?$/i;
const noticesNamePattern = /(licen[sc]e|copying|copyright|notice|third.?part(y|ies))[^/]*$/i;
const codeFilePattern = /\.([cm]?[jt]sx?|map)$/;
/** The package that code loads (types only do not count). */
const importPattern =
  /(?:^[ \t]*(?:import|export)\b(?!\s+type\b)(?:[^'";]*?\bfrom)?|\b(?:require|import)\()\s*['"](@[^/'"]+\/[^/'"]+|[^./'"@][^/'"]*)/gm;

/** Windows checks files out with other line ends. @param {string} path */
const readText = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
/** @param {string} path */
const readJson = (path) => JSON.parse(readText(path));
/** @param {string} root @returns {{ lock: Lock, list: List }} */
const readLists = (root) => ({ lock: readJson(join(root, 'package-lock.json')), list: readJson(join(root, listFile)) });

/** The package a file lies in; inside another package's node_modules, the inner one. @param {string} path */
const packageOf = (path) => /.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path)?.[1];

/** Everything in a package's folder, without the packages that it carries. @param {string} folder */
const filesIn = (folder) =>
  (existsSync(folder) ? readdirSync(folder, { recursive: true, encoding: 'utf8' }) : [])
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => !/(^|\/)node_modules(\/|$)/.test(file))
    .sort();

/** The place of a package in package-lock.json, as the package at `from` finds it.
 * @param {Lock} lock @param {string} from @param {string} name @returns {string | null} */
function locate(lock, from, name) {
  for (let base = from; ; base = base.slice(0, Math.max(0, base.lastIndexOf('node_modules/') - 1))) {
    const place = `${base ? `${base}/` : ''}node_modules/${name}`;
    if (lock.packages[place]) return place;
    if (!base) return null;
  }
}

/** The packages that ship: Lurk's dependencies with all of theirs, and the tools in the list.
 * @param {Lock} lock @param {List} list @param {string[]} problems */
function shippedPlaces(lock, list, problems) {
  /** @type {Set<string>} */
  const places = new Set();
  /** @param {string} place */
  const neededBy = (place) => {
    const { dependencies, optionalDependencies } = lock.packages[place] ?? {};
    return Object.keys({ ...dependencies, ...optionalDependencies });
  };
  /** @param {string} from @param {string} name @param {boolean} withNeeded */
  const add = (from, name, withNeeded) => {
    const place = locate(lock, from, name);
    if (!place) problems.push(`${name}: not in package-lock.json`);
    if (!place || places.has(place)) return;
    places.add(place);
    if (withNeeded) for (const needed of neededBy(place)) add(place, needed, true);
  };
  for (const name of neededBy('')) add('', name, true);
  // A tool's own code is a few lines; what the tool needs to run stays on the computer that builds.
  for (const tool of list.tools) add(tool.from, tool.name, false);
  return [...places];
}

/** A text as it is, but for empty lines before and after it. @param {string} text */
const withoutBlankLines = (text) => text.replace(/^\s*\n|\s+$/g, '');

/** What a comment says, without its marks. @param {string} comment */
const bareComment = (comment) =>
  comment
    .replace(/^\s*\/\*+|\*+\/\s*$/g, '')
    .replace(/^[ \t]*(?:\*|\/\/) ?/gm, '')
    .trim();

/** What a comment says beyond the package's own notice.
 * @param {string} text @param {string} name @param {string} licence the package's licence file */
function beyondOwnNotice(text, name, licence) {
  if (!ownTermsPattern.test(text)) return text;
  /** @param {string} line */
  const isOwn = (line) =>
    // react-dom and scheduler call themselves React, too.
    line === '@license React' ||
    line.startsWith(`@license ${name} `) ||
    (/^copyright/i.test(line) && licence.includes(line));
  return text
    .replace(ownTermsPattern, '')
    .split('\n')
    .filter((line) => !isOwn(line))
    .join('\n');
}

/** Our own sentences, in lines like those of the licence texts. @param {string} text */
const wrap = (text) => text.replace(/(.{1,78})(?:\s+|$)/g, '$1\n').trimEnd();

/** The whole file, and everything that a person has to look at first. @param {string} root */
export function notices(root) {
  /** @type {string[]} */
  const problems = [];
  const { lock, list } = readLists(root);
  /** @type {Set<string>} */
  const usedTexts = new Set();

  /** @param {string} file */
  const licenceText = (file) => {
    const path = join(root, 'licenses', file);
    usedTexts.add(file);
    if (!list.texts[file] || !existsSync(path)) {
      problems.push(`licenses/${file}: ${list.texts[file] ? 'missing' : `no source in ${listFile}`}`);
      return '';
    }
    const text = readText(path);
    if (createHash('sha256').update(text).digest('hex') !== list.texts[file].sha256) {
      problems.push(`licenses/${file}: no longer the text whose SHA-256 is in ${listFile}`);
    }
    return withoutBlankLines(text);
  };

  /** @param {Part} part @returns {Entry} */
  const listed = ({ name, version, inferredVersion, license, source, files, about, texts = [], missing }) => {
    if (!texts.length && !missing) problems.push(`${name}: neither a text nor what is missing in ${listFile}`);
    if (inferredVersion && !about) problems.push(`${name}: ${listFile} does not say what its version is inferred from`);
    return {
      heading: [name, version].filter(Boolean).join(' '),
      lines: [
        ...(inferredVersion ? [`Version: ${inferredVersion}, inferred`] : []),
        `Licence: ${license}`,
        ...(source ? [`Source: ${source}`] : []),
        ...(files ?? []).map((file) => `File: ${file}`),
        ...(about ? ['', wrap(about)] : []),
        ...(missing ? ['', wrap(`Missing here: ${missing}`)] : []),
      ],
      texts: texts.map(licenceText),
    };
  };

  /** A package from node_modules, with its own licence files. @param {string} place @returns {Entry} */
  const installed = (place) => {
    const name = /** @type {string} */ (packageOf(place));
    const { version, license = 'none' } = /** @type {LockedPackage} */ (lock.packages[place]);
    const folder = join(root, place);
    const about = list.tools.find((tool) => tool.name === name)?.about;
    const lines = [`Licence: ${license}`, ...(about ? ['', wrap(about)] : [])];
    if (!knownLicences.includes(license)) problems.push(`${name}: a person has to look at its licence, ${license}`);
    if (!existsSync(join(folder, 'package.json'))) {
      problems.push(`${name}: not installed (npm ci)`);
      return { heading: `${name} ${version}`, lines, texts: [] };
    }
    const found = readJson(join(folder, 'package.json')).version;
    if (found !== version) problems.push(`${name}: installed is ${found}, package-lock.json has ${version} (npm ci)`);
    const named = filesIn(folder).filter((file) => noticesNamePattern.test(file) && !codeFilePattern.test(file));
    const files = named.filter((file) => licenceFilePattern.test(file));
    if (!files.some((file) => !/^notice/i.test(file))) problems.push(`${name}: no licence file in the package`);
    const excerpt = list.excerpts[name];
    for (const file of named) {
      if (files.includes(file) || file === excerpt?.file) continue;
      problems.push(`${name}: a person has to look at its file ${file} (${listFile}, "excerpts")`);
    }
    const many = excerpt && existsSync(join(folder, excerpt.file)) ? readText(join(folder, excerpt.file)) : '';
    const excerpts = many.split(/^-{3,}$/m).filter((part) => excerpt && part.includes(excerpt.words));
    if (excerpt && excerpts.length !== 1) {
      problems.push(
        `${name}: ${excerpts.length} parts of ${excerpt.file} hold the words in ${listFile}: ${excerpt.words}`,
      );
    }
    return {
      heading: `${name} ${version}`,
      lines,
      texts: [...files.map((file) => readText(join(folder, file))), ...excerpts].map(withoutBlankLines),
    };
  };

  /** What a built file was made from, by its source map.
   * @param {string} name @param {string} folder @param {string} built @returns {{ file: string, code: string }[]} */
  const sourcesOf = (name, folder, built) => {
    const mapFile = join(folder, `${built}.map`);
    if (!existsSync(mapFile)) {
      problems.push(`${name}: no source map ${built}.map, so nobody can see what is inside`);
      return [];
    }
    /** @type {{ sources: string[], sourcesContent?: (string | null)[] }} */
    const map = readJson(mapFile);
    if (!map.sources.length || map.sources.some((_, index) => typeof map.sourcesContent?.[index] !== 'string')) {
      problems.push(`${name}: the source map ${built}.map does not hold every source`);
    }
    return map.sources.map((file, index) => ({ file, code: map.sourcesContent?.[index] ?? '' }));
  };

  /** What a package's built files hold of others: all of them, unless the bundle names those that Lurk loads.
   * @param {string} name @param {string} place @param {Bundle} bundle @returns {Entry[]} */
  const inside = (name, place, bundle) => {
    const folder = join(root, place);
    const all = filesIn(folder);
    const files = bundle.file ? [bundle.file] : (bundle.files ?? all.filter((file) => /\.[cm]?js$/.test(file)));
    const there = files.filter((file) => all.includes(file));
    if (!there.length || there.length < files.length)
      problems.push(`${name}: a built file is missing (${files.join()})`);
    const builtFiles = there.map((file) => ({ file, code: readText(join(folder, file)) }));
    const sources = bundle.file ? sourcesOf(name, folder, bundle.file) : builtFiles;
    if (!sources.length) return [];

    // The map can miss a package that is inside (hls.js 1.7.4: @svta/cml-utils), so what the sources load counts too.
    // What a built file loads is not inside it.
    const packages = new Set(
      (bundle.file ? sources : []).flatMap(({ file, code }) => [
        ...(packageOf(file) ? [/** @type {string} */ (packageOf(file))] : []),
        ...[...code.matchAll(importPattern)].map((match) => /** @type {string} */ (match[1])),
      ]),
    );
    /** @type {Record<string, string>} */
    const versions = (packages.size && readJson(join(folder, 'package.json')).devDependencies) || {};
    for (const inner of packages) {
      const version = versions[inner] ?? '(version unknown)';
      const part = bundle.contains.find((entry) => entry.name === inner);
      if (part?.version !== version) {
        problems.push(`${name} holds ${inner} ${version}, ${listFile} has ${part?.version ?? 'no entry for it'}`);
      }
    }
    const built = builtFiles.map(({ code }) => code).join('\n');
    for (const part of bundle.contains) {
      if (part.sign ? !built.includes(part.sign) : !packages.has(part.name)) {
        problems.push(`${name} no longer holds ${part.name}, which is in ${listFile}`);
      }
    }

    const licence = all
      .filter((file) => licenceFilePattern.test(file))
      .map((file) => readText(join(folder, file)))
      .join('\n');
    const comments = sources
      .flatMap(({ file, code }) =>
        (code.match(commentPattern) ?? []).map((text) => ({ file, text: bareComment(text) })),
      )
      .filter(({ text }) => {
        const said = beyondOwnNotice(text, name, licence);
        return [...noticePatterns, originPattern, licencePattern].some((pattern) => pattern.test(said));
      });
    const copied = comments.filter(({ text }) => noticePatterns.some((pattern) => pattern.test(text)));
    const origins = comments.filter((comment) => !copied.includes(comment));
    for (const { file, text } of origins) {
      if (!bundle.notes.some((note) => note.file === file && note.comment === text)) {
        problems.push(`${name}, ${file} names a source that ${listFile} does not have: ${text}`);
      }
    }
    for (const note of bundle.notes) {
      if (!origins.some(({ file, text }) => note.file === file && note.comment === text)) {
        problems.push(`${name}, ${note.file} no longer says what ${listFile} has: ${note.comment}`);
      }
    }

    return [
      ...bundle.contains.map(listed),
      ...copied.map(({ file, text }) => ({
        heading: `${file}, the notice in it`,
        lines: [`A file of ${name} with a notice of its own.`],
        texts: [text],
      })),
      ...bundle.notes.map(({ file, comment, about, texts = [], missing }) => ({
        heading: `${file}, a source it names`,
        lines: [
          `A file of ${name} with this comment:`,
          '',
          comment.replace(/^/gm, '    '),
          '',
          wrap(about),
          ...(missing ? ['', wrap(`Missing here: ${missing}`)] : []),
        ],
        texts: texts.map(licenceText),
      })),
    ];
  };

  /** @param {string} a @param {string} b */
  const byName = (a, b) => ((packageOf(a) ?? '') < (packageOf(b) ?? '') ? -1 : 1);
  const places = shippedPlaces(lock, list, problems).sort(byName);
  const tools = list.tools.map(({ name }) => name);
  const names = places.map((place) => /** @type {string} */ (packageOf(place)));
  for (const name of names) {
    if (!list.read.includes(name) && !list.bundles[name] && !tools.includes(name)) {
      problems.push(`${name}: new, a person has to look for code of others in it (${listFile}, "read" or "bundles")`);
    }
  }
  for (const name of [...list.read, ...Object.keys(list.bundles), ...Object.keys(list.excerpts)]) {
    if (!names.includes(name)) problems.push(`${name}: in ${listFile}, but no longer in Lurk`);
  }
  // One look by a person does not count for every later version.
  for (const [index, name] of names.entries()) {
    if (!list.read.includes(name)) continue;
    for (const { heading } of inside(name, /** @type {string} */ (places[index]), { contains: [], notes: [] })) {
      problems.push(`${name}, ${heading} is not in ${listFile} ("bundles")`);
    }
  }

  const { version, chromium, about } = list.electron;
  const electron = lock.packages['node_modules/electron']?.version;
  if (electron !== version) {
    problems.push(`electron: package-lock.json has ${electron}, ${listFile} names the Chromium of ${version}`);
  }

  const builder = readText(join(root, 'electron-builder.yml'));
  for (const [tool, described] of list.installers.flatMap(({ toolset }) => Object.entries(toolset ?? {}))) {
    const line = new RegExp(`^toolsets:\\n(?:[ #].*\\n|\\n)*? +${tool}: *['"]?([\\w.]+)`, 'm');
    const set = line.exec(builder)?.[1] ?? 'no set';
    if (set !== described) {
      problems.push(`electron-builder.yml: ${set} of tools for ${tool}, ${listFile} describes ${described}`);
    }
  }

  /** @type {{ title: string, about: string, entries: Entry[] }[]} */
  const sections = [
    {
      title: "Lurk's own files, on every system",
      about: 'The packages Lurk is built from, with those they need, and the tools that add something of their own.',
      entries: places.map(installed),
    },
    ...Object.entries(list.bundles).map(([name, bundle]) => ({
      title: `Inside ${name}`,
      about: `Code of others that is part of ${name}, and that its own licence file does not name in full.`,
      entries: inside(name, places.find((place) => packageOf(place) === name) ?? `node_modules/${name}`, bundle),
    })),
    {
      title: 'Electron, on every system',
      about,
      entries: [
        {
          heading: `Electron ${version}`,
          lines: [
            'Licence: MIT (LICENSE.electron.txt)',
            `Source: https://github.com/electron/electron/tree/v${version}`,
            '',
            wrap(
              `Electron holds Chromium ${chromium}, Node.js and many libraries. ` +
                'Their notices are in LICENSES.chromium.html.',
            ),
          ],
          texts: [],
        },
        {
          heading: 'FFmpeg',
          lines: [
            'Licence: LGPL-2.1-or-later (text in LICENSES.chromium.html)',
            'Source: https://chromium.googlesource.com/chromium/third_party/ffmpeg',
            'File: libffmpeg.dylib on macOS, ffmpeg.dll on Windows, libffmpeg.so on Linux',
            '',
            wrap(
              "Electron builds this library from Chromium's copy. " +
                `The revision is in the file DEPS of Chromium ${chromium}:`,
            ),
            `https://chromium.googlesource.com/chromium/src/+/refs/tags/${chromium}/DEPS`,
            wrap("Electron's own changes to it are in the folder patches of Electron's source."),
          ],
          texts: [],
        },
      ],
    },
    ...list.installers.map(({ system, about, parts }) => ({
      title: `Only in ${system}`,
      about,
      entries: parts.map(listed),
    })),
  ];

  // hls.js holds only the short notice of the Apache licence, which asks for the whole text.
  const entries = sections.flatMap((section) => section.entries);
  const whole = entries.find(({ texts }) => texts.some((text) => text.includes(apacheTerms)));
  for (const { heading, lines, texts } of entries) {
    if (!texts.some((text) => text.includes('Licensed under the Apache License'))) continue;
    if (texts.some((text) => text.includes(apacheTerms))) continue;
    if (whole) lines.push('', wrap(`The whole Apache License 2.0 is under "${whole.heading}".`));
    else problems.push(`${heading}: the whole text of the Apache License 2.0 is nowhere`);
  }

  for (const file of readdirSync(join(root, 'licenses'))) {
    if (join('licenses', file) !== join(listFile) && !usedTexts.has(file)) problems.push(`licenses/${file}: not used`);
  }
  return { text: compose(sections), problems };
}

/** @param {{ title: string, about: string, entries: Entry[] }[]} sections */
function compose(sections) {
  const rule = '-'.repeat(80);
  /** Where each text stands: the same text is there once. @type {Map<string, string>} */
  const printed = new Map();
  /** @param {Entry} entry */
  const body = ({ heading, lines, texts }) => [
    `${rule}\n${heading}\n${rule}`,
    lines.join('\n'),
    ...texts.map((text, index) => {
      const above = printed.get(text);
      if (above) return wrap(`The text is the same as under ${above}.`);
      // Where an entry has several texts, its name alone does not say which one is meant.
      printed.set(text, `"${heading}"${texts.length > 1 ? ` (text ${index + 1} of ${texts.length})` : ''}`);
      return text;
    }),
  ];
  const parts = [
    'THIRD-PARTY NOTICES',
    wrap(
      'Lurk is free software under the GNU General Public License, version 3 or later; the text of that licence lies ' +
        "beside this file. Lurk's installers also hold the work of others. This file names it, with the notices word " +
        'for word. Where a text or a certainty is still missing, it says so.',
    ),
    wrap("The filter syntax of Lurk's ad blocker is modelled on uBlock Origin's (https://github.com/gorhill/uBlock)."),
    wrap('Written by scripts/notices.mjs from licenses/parts.json and the packages. Not legal advice.'),
    sections
      .map(({ title, entries }) => [title, ...entries.map((entry) => `  ${entry.heading}`)].join('\n'))
      .join('\n\n'),
    ...sections.flatMap(({ title, about, entries }) => [
      `${'='.repeat(80)}\n${title}\n${'='.repeat(80)}`,
      wrap(about),
      ...entries.flatMap(body),
    ]),
  ];
  return `${parts.join('\n\n')}\n`;
}

/** Stops the build when code or a file of a package without a notice gets into the app: a development package
 * imported by mistake, another copy of a package, or code that a build tool adds. What a style sheet takes is not seen
 * here: another sheet by `@import`, or a small picture or font by `url()`, which Vite writes into the sheet as data
 * (tests/notices.test.ts).
 * @param {string} root @returns {import('vite').Plugin} */
export function noticeGuard(root) {
  const { lock, list } = readLists(root);
  const places = shippedPlaces(lock, list, []);
  /** @param {string} id */
  const problemWith = (id) => {
    const path = id.replaceAll('\\', '/');
    // From the first node_modules to the last: a package can carry others in a folder of its own.
    const place = /(?:^|\/)(node_modules\/(?:.*\/node_modules\/)?(?:@[^/]+\/)?[^/]+)/.exec(path)?.[1];
    if (!place) return null;
    /** @param {string} file */
    const isFile = (file) => path.split('?')[0]?.endsWith(`${place}/${file}`);
    // The window "Lizenzen …" shows this text. Nothing else of Electron's package belongs into the pages.
    if (place === 'node_modules/electron' && isFile('LICENSE')) return null;
    if (!places.includes(place)) return `${place} has no notice`;
    const { file, files = file ? [file] : [] } = list.bundles[/** @type {string} */ (packageOf(place))] ?? {};
    return files.length && !files.some(isFile) ? `${listFile} describes ${place}/${files.join(', ')}` : null;
  };
  /** @param {string} id */
  const problemWithModule = (id) => {
    // Code that a tool makes up has no file: "\0rolldown/runtime.js".
    if (id.startsWith('\0')) {
      const made = list.tools.some(({ name }) => id.startsWith(`\0${name}/`));
      return made ? null : 'the tool that adds this code has no notice';
    }
    if (/^(?:[A-Za-z]:)?[\\/]/.test(id)) return problemWith(id);
    // What is left is loaded at run time.
    return isBuiltin(id) || /^electron(\/|$)/.test(id) ? null : problemWith(`node_modules/${id}`);
  };
  return {
    name: 'lurk:notices',
    generateBundle(_options, bundle) {
      const files = Object.values(bundle);
      const modules = files.flatMap((file) => (file.type === 'chunk' ? Object.keys(file.modules) : []));
      const assets = files.flatMap((file) => (file.type === 'asset' ? file.originalFileNames : []));
      const problems = [
        ...[...new Set([...this.getModuleIds(), ...modules])].map((id) => ({ id, problem: problemWithModule(id) })),
        ...assets.map((id) => ({ id, problem: problemWith(id) })),
      ].filter(({ problem }) => problem);
      if (problems.length) {
        this.error(
          `Without a notice in the app (CONTRIBUTING.md, "Parts from others"):\n${problems
            .map(({ id, problem }) => `- ${id}: ${problem}`)
            .join('\n')}`,
        );
      }
    },
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // npm runs its scripts in the project's folder.
  const file = join(process.cwd(), noticesFile);
  const { text, problems } = notices(process.cwd());
  if (!problems.length && !process.argv.includes('--check')) writeFileSync(file, text);
  else if (!problems.length && (!existsSync(file) || readText(file) !== text)) {
    problems.push(`${noticesFile} is not up to date: npm run notices, then read what has changed`);
  }
  for (const problem of problems) console.error(`- ${problem}`);
  if (problems.length) {
    console.error('\nWhat to do: CONTRIBUTING.md, "Parts from others".');
    process.exitCode = 1;
  }
}

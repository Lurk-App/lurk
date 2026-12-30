// The guard over THIRD_PARTY_NOTICES.txt (scripts/notices.mjs), with packages made up for it.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import config from '../electron.vite.config';
import { noticeGuard, notices } from '../scripts/notices.mjs';

const temporary = mkdtempSync(join(tmpdir(), 'lurk-notices-'));
afterAll(() => rmSync(temporary, { recursive: true, force: true }));

const apache = 'TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION';
const innerText = `   Inner, copyright 2020 Ina\n${apache}\n`;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** What React's files say of themselves. */
const ownHeader = (name: string) => `/**
 * @license ${name}
 *
 * Copyright (c) Vera and others.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
`;

/** A player that holds three other packages, a view that needs a small one, a frame with a few lines from others, and
 * the tools of the build. */
function madeUp() {
  return {
    lock: {
      packages: {
        '': { dependencies: { player: '1.0.0', view: '1.0.0', frame: '1.0.0' }, devDependencies: { devtool: '1.0.0' } },
        'node_modules/player': { version: '1.0.0', license: 'Apache-2.0' },
        'node_modules/frame': { version: '1.0.0', license: 'MIT', dependencies: { view: '1.0.0' } },
        'node_modules/view': { version: '1.0.0', license: 'MIT', dependencies: { small: '^2.0.0' } },
        'node_modules/view/node_modules/small': { version: '2.0.0', license: 'ISC' },
        'node_modules/small': { version: '1.0.0', license: 'ISC' },
        'node_modules/devtool': { version: '1.0.0', license: 'MIT' },
        'node_modules/roller': { version: '1.0.0', license: 'MIT', dependencies: { devtool: '1.0.0' } },
        'node_modules/electron': { version: '1.0.0', license: 'MIT' },
      } as Record<string, { version?: string; license?: string; dependencies?: Record<string, string> }>,
    },
    map: {
      sources: ['../node_modules/inner/index.js', '../src/player.ts', '../src/copied.ts', '../src/hash.ts'] as string[],
      sourcesContent: [
        'export const inner = 1;',
        "import type { Shape } from 'only-a-type';\nimport {\n  a,\n} from '@scope/hidden/deep';\nimport './own';",
        '/**\n * Copyright (c) 2015 Copy Forum.\n *   All rights reserved.\n */\nexport const copied = 1;',
        '// From https://example.org/hash\nexport const hash = 1;',
      ] as (string | null)[] | undefined,
    },
    list: {
      read: ['view', 'small'],
      tools: [{ name: 'roller', from: '', about: 'Builds the pages.' }],
      excerpts: { roller: { file: 'THIRD-PARTY-LICENSE', words: 'Hedda' } } as Record<string, object>,
      bundles: {
        player: {
          file: 'dist/player.mjs',
          contains: [
            { name: 'inner', version: '1.0.0', license: 'Apache-2.0', texts: ['inner.txt'] },
            { name: '@scope/hidden', version: '3.0.0', license: 'not confirmed', missing: 'its licence.' },
            { name: 'helper', license: 'MIT', texts: ['helper.txt'], sign: 'function helped' },
          ] as Record<string, unknown>[],
          notes: [{ file: '../src/hash.ts', comment: 'From https://example.org/hash', about: 'A hash.' }],
        },
        frame: {
          files: ['index.js', 'cjs/frame.js'],
          contains: [{ name: 'Sniffer', version: '3.0', license: 'MIT', missing: 'its text.', sign: 'sniff("event")' }],
          notes: [{ file: 'cjs/frame.js', comment: 'Sniffer 3.0 | MIT', about: 'The lines of Sniffer.' }],
        },
      },
      electron: { version: '1.0.0', chromium: '100.0', about: 'Runs it.' },
      installers: [
        {
          system: 'the image',
          toolset: { image: '0.0.0' },
          about: 'Adds a library.',
          parts: [
            {
              name: 'libmade',
              inferredVersion: '1.2',
              license: 'MIT',
              files: ['usr/lib/libmade.so'],
              about: 'By its date it is 1.2.',
              texts: ['helper.txt'],
            },
          ] as Record<string, unknown>[],
        },
      ],
      texts: {
        'inner.txt': { from: 'https://example.org/inner', sha256: sha256(innerText) },
        'helper.txt': { from: 'https://example.org/helper', sha256: sha256('Helper, copyright 2021 Hal\n') },
      },
    },
    files: {
      'electron-builder.yml':
        'asar: true\n\n# Why.\ntoolsets:\n  # image: 9.9.9\n  image: 0.0.0\n\nnsis:\n  image: 1.1.1\n',
      'licenses/inner.txt': innerText,
      'licenses/helper.txt': 'Helper, copyright 2021 Hal\n',
      'node_modules/player/package.json': JSON.stringify({
        version: '1.0.0',
        devDependencies: { inner: '1.0.0', '@scope/hidden': '3.0.0', 'only-a-type': '1.0.0' },
      }),
      'node_modules/player/LICENSE': 'Player\nLicensed under the Apache License, Version 2.0\n',
      'node_modules/player/NOTICE': 'Player says thank you\n',
      'node_modules/player/dist/player.mjs': 'function helped() {}\n',
      'node_modules/frame/package.json': '{ "version": "1.0.0" }',
      'node_modules/frame/LICENSE': 'Copyright (c) Vera and others.\n',
      'node_modules/frame/index.js': "require('view');\n",
      'node_modules/frame/cjs/frame.js': `${ownHeader('frame 1')}\n/*\n Sniffer 3.0 | MIT\n*/\nsniff("event");\n`,
      // Lurk does not load this one.
      'node_modules/frame/cjs/server.js': '/* Copyright (c) 2011 Mur */\n',
      'node_modules/view/package.json': '{ "version": "1.0.0" }',
      'node_modules/view/LICENSE.md': 'View\nCopyright (c) Vera and others.\n',
      'node_modules/view/index.js': `${ownHeader('React')}\nexport const view = 1;\n`,
      // An icon.
      'node_modules/view/icons/copyright.mjs': 'export const c = 1;\n',
      'node_modules/view/node_modules/small/index.js': 'module.exports = 1;\n',
      'node_modules/view/node_modules/small/package.json': '{ "version": "2.0.0" }',
      'node_modules/view/node_modules/small/license': 'Small, copyright Sam\n',
      'node_modules/roller/package.json': '{ "version": "1.0.0" }',
      'node_modules/roller/LICENSE': 'Roller, copyright Rolf\n',
      'node_modules/roller/THIRD-PARTY-LICENSE': 'Una\n\n---\n\nMIT License\n\nCopyright Hedda\n\n---\n\nUlf\n',
    } as Record<string, string | undefined>,
  };
}
type Project = ReturnType<typeof madeUp>;

/** Writes the project with one change into a folder of its own. */
function write(change: (project: Project) => void = () => {}, lineEnd = '\n') {
  const { lock, map, list, files } = (() => {
    const project = madeUp();
    change(project);
    return project;
  })();
  const root = mkdtempSync(join(temporary, 'project-'));
  const all: Record<string, string | undefined> = {
    'package-lock.json': JSON.stringify(lock),
    'licenses/parts.json': JSON.stringify(list),
    'node_modules/player/dist/player.mjs.map': JSON.stringify(map),
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    // A file set to undefined is one that is not there.
    if (text === undefined) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text.replaceAll('\n', lineEnd));
  }
  return root;
}

describe('the notices', () => {
  const root = write();
  const { text, problems } = notices(root);

  it('hold every part with its text word for word, each text once', () => {
    expect(problems).toEqual([]);
    for (const part of ['player 1.0.0', 'view 1.0.0', 'small 2.0.0', 'roller 1.0.0', '@scope/hidden 3.0.0']) {
      expect(text).toContain(`\n${part}\n`);
    }
    expect(text).toContain(`\n\n${innerText}`);
    expect(text).toContain('Player says thank you');
    expect(text).toContain('Missing here: its licence.');
    expect(text).toContain('File: usr/lib/libmade.so');
    expect(text.split('Helper, copyright 2021 Hal')).toHaveLength(2);
    expect(text).toContain('The text is the same as under "helper".');
  });

  it('say which text they mean where the entry above has several', () => {
    const changed = write(({ list }) => (list.bundles.player.contains[0]!['texts'] = ['inner.txt', 'helper.txt']));
    const { text, problems } = notices(changed);
    expect(problems).toEqual([]);
    expect(text).toContain('The text is the same as under "inner 1.0.0" (text 2 of 2).');
    expect(text.split('Helper, copyright 2021 Hal')).toHaveLength(2);
  });

  it('break no long line of a text, and keep two texts apart when the first has no last line end', () => {
    const long = `Inner  \n\n   1. ${'The origin  must not be misrepresented; '.repeat(40)}\n\n\n   2. ${apache}.`;
    const changed = write(({ files, list }) => {
      files['licenses/inner.txt'] = long;
      list.texts['inner.txt'].sha256 = sha256(long);
      list.bundles.player.contains[0]!['texts'] = ['inner.txt', 'helper.txt'];
    });
    const { text, problems } = notices(changed);
    expect(problems).toEqual([]);
    expect(text).toContain(`\n\n${long}\n\nHelper, copyright 2021 Hal\n\n`);
  });

  it('tell a version that is only inferred from one that somebody states', () => {
    expect(text).toMatch(/\nlibmade\n-+\n\nVersion: 1\.2, inferred\nLicence: MIT\n[^]*\nBy its date it is 1\.2\.\n/);
  });

  it('hold the notice of a copied file without the marks of the comment', () => {
    expect(text).toContain('\n\nCopyright (c) 2015 Copy Forum.\n  All rights reserved.\n');
  });

  it('point from the short notice of the Apache licence to its whole text', () => {
    expect(text).toContain('The whole Apache License 2.0 is under "inner 1.0.0".');
  });

  it('name what a built file says of others, but not what Lurk does not load', () => {
    expect(text).toContain('\nInside frame\n  Sniffer 3.0\n');
    expect(text).toContain('\n\n    Sniffer 3.0 | MIT\n\n');
    expect(text).not.toContain('Mur');
  });

  it("take the one part of a tool's list of licences that concerns Lurk", () => {
    expect(text).toContain('\n\nRoller, copyright Rolf\n\nMIT License\n\nCopyright Hedda\n\n');
    expect(text).not.toMatch(/Una|Ulf/);
  });

  it('ask nobody about an address, or about a comment that only speaks of copyright', () => {
    const lines =
      "const page = 'https://example.org/MIT';\n// Copyright, trademark: signs. The copyright notice is below.\n";
    const changed = write(({ files }) => (files['node_modules/view/index.js'] += lines));
    expect(notices(changed)).toEqual({ text, problems: [] });
  });

  it('name neither development packages nor what a tool needs to run', () => {
    expect(text).not.toContain('devtool');
  });

  it('are the same with the line ends of Windows', () => {
    expect(notices(write(undefined, '\r\n'))).toEqual({ text, problems: [] });
  });

  it('do not change with a development package', () => {
    const changed = write(({ lock, files }) => {
      lock.packages['node_modules/devtool'] = { version: '9.0.0', license: 'none of ours' };
      lock.packages['node_modules/another'] = { version: '1.0.0' };
      files['node_modules/devtool/package.json'] = '{ "version": "9.0.0" }';
    });
    expect(notices(changed)).toEqual({ text, problems: [] });
  });
});

describe('a person has to look at', () => {
  it.each<[string, (project: Project) => void, string]>([
    [
      'a version that is not installed',
      ({ lock }) => (lock.packages['node_modules/view']!.version = '1.1.0'),
      'view: installed is 1.0.0, package-lock.json has 1.1.0',
    ],
    [
      'a package that is not installed',
      ({ files }) => delete files['node_modules/view/package.json'],
      'view: not inst',
    ],
    [
      'a new dependency',
      ({ lock, files }) => {
        lock.packages['node_modules/view/node_modules/small']!.dependencies = { fresh: '1.0.0' };
        lock.packages['node_modules/fresh'] = { version: '1.0.0', license: 'MIT' };
        files['node_modules/fresh/package.json'] = '{ "version": "1.0.0" }';
        files['node_modules/fresh/LICENSE'] = 'Fresh';
      },
      'fresh: new',
    ],
    [
      'a dependency that the lock file does not have',
      ({ lock }) => (lock.packages['node_modules/view']!.dependencies = { small: '1', lost: '1' }),
      'lost: not in package-lock.json',
    ],
    ['a package that is gone', ({ list }) => list.read.push('gone'), 'gone: in licenses/parts.json, but no longer'],
    [
      'an unknown licence',
      ({ lock }) => (lock.packages['node_modules/view']!.license = 'SSPL-1.0'),
      'view: a person has to look at its licence, SSPL-1.0',
    ],
    [
      'a package without a licence',
      ({ lock }) => delete lock.packages['node_modules/view']!.license,
      'view: a person has to look at its licence, none',
    ],
    [
      'a missing licence file',
      ({ files }) => {
        delete files['node_modules/player/LICENSE'];
      },
      'player: no licence file in the package',
    ],
    [
      'another version inside a package',
      ({ files }) => {
        files['node_modules/player/package.json'] = JSON.stringify({
          version: '1.0.0',
          devDependencies: { inner: '1.0.1', '@scope/hidden': '3.0.0' },
        });
      },
      'player holds inner 1.0.1, licenses/parts.json has 1.0.0',
    ],
    [
      'another package inside, by the source map',
      ({ map }) => {
        map.sources.push('../node_modules/@new/one/index.js');
        map.sourcesContent?.push('');
      },
      'player holds @new/one (version unknown), licenses/parts.json has no entry for it',
    ],
    [
      'another package inside that only an import shows',
      ({ list }) => list.bundles.player.contains.splice(1, 1),
      'player holds @scope/hidden 3.0.0, licenses/parts.json has no entry for it',
    ],
    [
      'a package that is no longer inside',
      ({ map }) => {
        map.sources[0] = '../src/inner.ts';
      },
      'player no longer holds inner',
    ],
    [
      'a helper that is no longer inside',
      ({ files }) => (files['node_modules/player/dist/player.mjs'] = 'function other() {}'),
      'player no longer holds helper',
    ],
    [
      'a missing source map',
      ({ list }) => (list.bundles.player.file = 'dist/other.mjs'),
      'player: no source map dist/other.mjs.map',
    ],
    ['a source map without its sources', ({ map }) => delete map.sourcesContent, 'player: the source map'],
    ['a source map with a gap', ({ map }) => (map.sourcesContent![0] = null), 'player: the source map'],
    [
      'a source that a comment names',
      ({ map }) => (map.sourcesContent![0] = '/* Adapted from another player */'),
      '../node_modules/inner/index.js names a source that licenses/parts.json does not have: Adapted from another player',
    ],
    [
      'a comment that is gone',
      ({ map }) => (map.sourcesContent![3] = ''),
      'player, ../src/hash.ts no longer says what licenses/parts.json has',
    ],
    // All of these in packages in which a person has found nothing of others.
    [
      'a built file that names a source',
      ({ files }) => (files['node_modules/view/index.js'] += '// Adapted from https://example.org/thing\n'),
      'view, index.js names a source that licenses/parts.json does not have: Adapted from https://example.org/thing',
    ],
    [
      'a built file that names a licence',
      ({ files }) => (files['node_modules/view/index.js'] += '/*\n Thing 2.0 (Custom Build) | MIT\n*/\n'),
      'view, index.js names a source that licenses/parts.json does not have: Thing 2.0 (Custom Build) | MIT',
    ],
    [
      'a built file with a notice of somebody else',
      ({ files }) => (files['node_modules/view/index.js'] += '/*! Copyright (c) 2030 Somebody Else */\n'),
      'view, index.js, the notice in it is not in licenses/parts.json ("bundles")',
    ],
    ...[
      '// Copyright Somebody Else, Inc. and others.',
      '/*! Copyright the authors of Thing */',
      '/* PROVIDED BY THE COPYRIGHT HOLDERS */',
      '// thing, copyright Somebody Else',
      '// Permission is hereby granted, free of charge, to any person',
      'thing(); // Copyright (c) 2030 Somebody Else',
      // The slashes in the string must not hide the start of the comment.
      "thing(' // '); /*! Thing\n Copyright (c) 2030 Somebody Else */",
    ].map((code): [string, (project: Project) => void, string] => [
      `a built file with this comment: ${code}`,
      ({ files }) => (files['node_modules/view/index.js'] += `${code}\n`),
      'view, index.js, the notice in it is not in licenses/parts.json ("bundles")',
    ]),
    [
      'a built file with the notice of another package',
      ({ files }) => (files['node_modules/view/node_modules/small/index.js'] += ownHeader('React')),
      'small, index.js, the notice in it is not in licenses/parts.json ("bundles")',
    ],
    [
      "a built file whose own notice says more than the package's licence file",
      ({ files }) => (files['node_modules/view/index.js'] += ownHeader('React').replace(' */', ' * Thing | MIT\n */')),
      'view, index.js, the notice in it is not in licenses/parts.json ("bundles")',
    ],
    [
      'a package without a built file',
      ({ files }) => {
        delete files['node_modules/view/index.js'];
        delete files['node_modules/view/icons/copyright.mjs'];
      },
      'view: a built file is missing',
    ],
    [
      'a built file that Lurk loaded and that is gone',
      ({ files }) => delete files['node_modules/frame/index.js'],
      'frame: a built file is missing (index.js,cjs/frame.js)',
    ],
    [
      'lines of others that are gone from a built file',
      ({ files }) => (files['node_modules/frame/cjs/frame.js'] = '/* Sniffer 3.0 | MIT */'),
      'frame no longer holds Sniffer',
    ],
    ...['ThirdPartyNotices.txt', 'THIRD-PARTY-LICENSE', 'dist/LICENSE', 'licenses/thing.txt'].map(
      (file): [string, (project: Project) => void, string] => [
        `a file called ${file}`,
        ({ files }) => (files[`node_modules/view/${file}`] = 'Somebody Else\n'),
        `view: a person has to look at its file ${file.replace('/thing.txt', '')} (licenses/parts.json, "excerpts")`,
      ],
    ),
    [
      'a list of licences that no longer holds the part',
      ({ files }) => (files['node_modules/roller/THIRD-PARTY-LICENSE'] = 'Una\n---\nUlf\n'),
      'roller: 0 parts of THIRD-PARTY-LICENSE hold the words in licenses/parts.json: Hedda',
    ],
    [
      'a list of licences that is gone',
      ({ files }) => delete files['node_modules/roller/THIRD-PARTY-LICENSE'],
      'roller: 0 parts of THIRD-PARTY-LICENSE',
    ],
    [
      'a list of licences of a package that is gone',
      ({ list }) => (list.excerpts['gone'] = { file: 'LIST', words: 'Una' }),
      'gone: in licenses/parts.json, but no longer in Lurk',
    ],
    ['a part without a text', ({ list }) => delete list.bundles.player.contains[1]!.missing, '@scope/hidden: neither'],
    [
      'an inferred version without what it follows from',
      ({ list }) => delete list.installers[0]!.parts[0]!['about'],
      'libmade: licenses/parts.json does not say what its version is inferred from',
    ],
    ['a changed text', ({ files }) => (files['licenses/inner.txt'] += '.'), 'licenses/inner.txt: no longer the text'],
    ['a missing text', ({ files }) => delete files['licenses/inner.txt'], 'licenses/inner.txt: missing'],
    [
      'a text without a source',
      ({ list }) => delete (list.texts as Partial<typeof list.texts>)['helper.txt'],
      'no source',
    ],
    ['a text nobody needs', ({ files }) => (files['licenses/stray.txt'] = 'Stray'), 'licenses/stray.txt: not used'],
    [
      'the short notice of the Apache licence without the whole text',
      ({ files, list }) => {
        files['licenses/inner.txt'] = 'Inner\n';
        list.texts['inner.txt'].sha256 = sha256('Inner\n');
      },
      'player 1.0.0: the whole text of the Apache License 2.0 is nowhere',
    ],
    [
      'another Electron',
      ({ lock }) => (lock.packages['node_modules/electron']!.version = '2.0.0'),
      'electron: package-lock.json has 2.0.0, licenses/parts.json names the Chromium of 1.0.0',
    ],
    [
      'another set of tools for an installer',
      ({ files }) => (files['electron-builder.yml'] = 'toolsets:\n  image: "1.0.3"\n'),
      'electron-builder.yml: 1.0.3 of tools for image, licenses/parts.json describes 0.0.0',
    ],
    [
      'a set of tools that is not written down',
      ({ files }) => (files['electron-builder.yml'] = 'nsis:\n  image: 0.0.0\n'),
      'electron-builder.yml: no set of tools for image',
    ],
  ])('%s', (_name, change, message) => {
    expect(notices(write(change)).problems).toContainEqual(expect.stringContaining(message));
  });
});

describe('the command', () => {
  const run = (root: string, ...options: string[]) => {
    const { status, stderr } = spawnSync(process.execPath, [resolve('scripts/notices.mjs'), ...options], {
      cwd: root,
      encoding: 'utf8',
    });
    return { status, stderr };
  };

  it('writes the file, and is red as soon as it no longer fits', () => {
    const root = write();
    const file = join(root, 'THIRD_PARTY_NOTICES.txt');
    expect(run(root, '--check')).toMatchObject({ status: 1, stderr: expect.stringContaining('is not up to date') });
    expect(run(root)).toEqual({ status: 0, stderr: '' });
    expect(readFileSync(file, 'utf8')).toBe(notices(root).text);
    expect(run(root, '--check')).toEqual({ status: 0, stderr: '' });

    // An update: the lock file and the installed package fit each other, the notices do not.
    const lock = readFileSync(join(root, 'package-lock.json'), 'utf8');
    writeFileSync(join(root, 'package-lock.json'), lock.replace('"2.0.0","license":"ISC"', '"2.0.1","license":"ISC"'));
    writeFileSync(join(root, 'node_modules/view/node_modules/small/package.json'), '{ "version": "2.0.1" }');
    expect(run(root, '--check')).toMatchObject({ status: 1, stderr: expect.stringContaining('is not up to date') });
  });

  it('writes nothing while a person has to look at something', () => {
    const root = write(({ files }) => delete files['licenses/inner.txt']);
    expect(run(root)).toMatchObject({ status: 1, stderr: expect.stringContaining('licenses/inner.txt: missing') });
    expect(readdirSync(root)).not.toContain('THIRD_PARTY_NOTICES.txt');
  });
});

describe('the build', () => {
  const root = write();
  /** What the guard says about modules in the graph, code in the output and files copied into it. */
  const build = (graph: string[], modules: string[] = [], originalFileNames: string[] = []) => {
    const guard = noticeGuard(root) as unknown as {
      generateBundle: (this: object, options: object, bundle: object) => void;
    };
    const context = {
      getModuleIds: () => graph,
      error: (message: string) => {
        throw new Error(message);
      },
    };
    const chunk = { type: 'chunk', modules: Object.fromEntries(modules.map((id) => [id, {}])) };
    guard.generateBundle.call(context, {}, { 'a.js': chunk, 'b.woff2': { type: 'asset', originalFileNames } });
  };

  it('passes with what has a notice, and with what the system brings', () => {
    build(
      [
        '/lurk/src/index.tsx',
        '/lurk/node_modules/player/dist/player.mjs',
        'C:\\lurk\\node_modules\\view\\index.js?v=1',
        '/lurk/node_modules/view/node_modules/small/index.js',
        '/lurk/node_modules/frame/cjs/frame.js',
        '/lurk/node_modules/electron/LICENSE?raw',
        '\0roller/runtime.js',
        'node:fs',
        'path',
        'electron',
        'electron/main',
        'view/part',
      ],
      ['/lurk/src/index.tsx', '\0roller/runtime.js'],
      ['theme/font.woff2'],
    );
  });

  it.each<[string, Parameters<typeof build>, string]>([
    ['a development package', [['/lurk/node_modules/devtool/index.js']], 'node_modules/devtool has no notice'],
    [
      'one with the paths of Windows',
      [['C:\\lurk\\node_modules\\devtool\\a.js']],
      'node_modules/devtool has no notice',
    ],
    ['one that only the output shows', [[], ['/lurk/node_modules/devtool/a.js']], 'node_modules/devtool has no notice'],
    ['another copy of a package', [['/lurk/node_modules/small/index.js']], 'node_modules/small has no notice'],
    [
      'more of Electron than the text of its licence',
      [['/lurk/node_modules/electron/index.js']],
      'node_modules/electron has no notice',
    ],
    [
      "the licence of a package inside Electron's",
      [['/lurk/node_modules/electron/node_modules/devtool/LICENSE?raw']],
      'node_modules/electron/node_modules/devtool has no notice',
    ],
    [
      'one that lies inside a package with a notice',
      [['/lurk/node_modules/view/node_modules/devtool/index.js']],
      'node_modules/view/node_modules/devtool has no notice',
    ],
    ['a font from a package', [[], [], ['../node_modules/devtool/a.woff2']], 'node_modules/devtool has no notice'],
    ['a package loaded at run time', [['devtool']], 'node_modules/devtool has no notice'],
    ['code from another tool', [['\0other/helper.js']], 'the tool that adds this code has no notice'],
    [
      'another file of a package that holds others',
      [['/lurk/node_modules/player/dist/light.mjs']],
      'licenses/parts.json describes node_modules/player/dist/player.mjs',
    ],
    [
      'another file of a package whose files are named',
      [['/lurk/node_modules/frame/cjs/server.js']],
      'licenses/parts.json describes node_modules/frame/index.js, cjs/frame.js',
    ],
  ])('stops for %s', (_name, output, message) => {
    expect(() => build(...output)).toThrow(message);
  });

  it('has the guard in all three parts of Lurk', () => {
    const { main, preload, renderer } = config as Record<string, { plugins: { name?: string }[] }>;
    for (const part of [main, preload, renderer]) {
      expect(part?.plugins.flat()).toContainEqual(expect.objectContaining({ name: 'lurk:notices' }));
    }
  });

  it('gets nothing from a package by @import or url() in a style sheet, which the guard cannot see', () => {
    const sheets = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.css'))
      .map((file) => readFileSync(join('src', file), 'utf8'));
    const taken = sheets.flatMap((sheet) => sheet.match(/@import[^;]*|url\([^)]*/g) ?? []);
    expect(taken.length).toBeGreaterThan(0);
    for (const line of taken) expect(line).toMatch(/^(?:@import\s+|url\()(?:url\()?\s*['"]?\.\.?\//);
    for (const sheet of sheets) expect(sheet).not.toContain('node_modules');
  });
});

describe('THIRD_PARTY_NOTICES.txt', () => {
  const { installers } = JSON.parse(readFileSync('licenses/parts.json', 'utf8')) as {
    installers: {
      parts: { name: string; license: string; version?: string; inferredVersion?: string; missing?: string }[];
    }[];
  };
  const listed = installers.flatMap((installer) => installer.parts);

  it('has a version for every part under the LGPL, or says that it is missing', () => {
    const lesser = listed.filter(({ license }) => license.includes('LGPL'));
    expect(lesser.map(({ name }) => name)).toContain('libfuse');
    const silent = lesser.filter(
      ({ version, inferredVersion, missing }) => !version && !inferredVersion && !missing?.includes('the version of'),
    );
    expect(silent).toEqual([]);
  });

  it('says in one line, in the words that a release looks for, that a version is missing', () => {
    const parts = listed.filter(({ missing }) => missing?.includes('version'));
    const said = readFileSync('THIRD_PARTY_NOTICES.txt', 'utf8')
      .split(/\r?\n\r?\n/)
      .filter((lines) => lines.startsWith('Missing here:') && lines.includes('the version of'));
    expect(said).toHaveLength(parts.length);
  });

  it('holds every text of licenses/ word for word, and once', () => {
    const file = readFileSync('THIRD_PARTY_NOTICES.txt', 'utf8').replaceAll('\r\n', '\n');
    const names = readdirSync('licenses').filter((name) => name !== 'parts.json');
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const text = readFileSync(join('licenses', name), 'utf8').replaceAll('\r\n', '\n');
      // Without the empty lines before and after it.
      expect(file.split(`\n\n${text.replace(/^\s*\n/, '').trimEnd()}\n`), name).toHaveLength(2);
    }
  });

  it('names the code that no licence file in node_modules shows', () => {
    const file = readFileSync('THIRD_PARTY_NOTICES.txt', 'utf8');
    for (const words of [
      'DASH Industry Forum',
      'vtt.js Contributors',
      'Cole Bemis',
      '@svta/cml-utils',
      'Mantle',
      'mimalloc',
      'Modernizr',
      'Evan Wallace',
      'kenglish_hi',
      'NsisMultiUser',
      'Igor Pavlov',
      'uBlock Origin',
    ]) {
      expect(file).toContain(words);
    }
  });
});

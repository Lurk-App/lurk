// The data files and the stores on them, with real files in a folder of their own. Every test is a
// start of Lurk, and looks at the bytes on the disk: whatever goes wrong, what the user had must still
// be there.

import type * as Fs from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyTotals, maxUserFiltersLength, readTotals, readUserFilters } from '../src/shared/blocker';
import {
  copyName,
  dataFileNames,
  isCopyName,
  parseFolderTarget,
  wouldLose,
  type DataFileId,
} from '../src/shared/dataFiles';
import { readLibrary, watchTimeLimit, type LibraryState } from '../src/shared/library';
import { defaultSettings, normalizeSettings, readSettings } from '../src/shared/settings';
import { allowSaves, canRefuse, refuseSaves } from './refusals';

const electron = vi.hoisted(() => ({
  folder: '',
  showItemInFolder: vi.fn<(file: string) => void>(),
  openPath: vi.fn<(file: string) => Promise<string>>(async () => ''),
}));
vi.mock('electron', () => ({
  app: { getPath: () => electron.folder, isPackaged: true },
  shell: { showItemInFolder: electron.showItemInFolder, openPath: electron.openPath },
}));
// The real functions; a test lets one of them fail as the system would.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof Fs>();
  return {
    ...fs,
    readdirSync: vi.fn(fs.readdirSync),
    readFileSync: vi.fn(fs.readFileSync),
    renameSync: vi.fn(fs.renameSync),
    unlinkSync: vi.fn(fs.unlinkSync),
    writeFileSync: vi.fn(fs.writeFileSync),
  };
});
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>();
  return { ...fs, rename: vi.fn(fs.rename), writeFile: vi.fn(fs.writeFile) };
});
const lurk = { ...(await import('node:fs')), ...(await import('node:fs/promises')) };
const fs = await vi.importActual<typeof Fs>('node:fs');

/** What the system says when an operation fails. */
const failure = (code: string) => Object.assign(new Error(`${code}: tour`), { code });
/** Permissions hold neither for an administrator nor (as used here) on Windows. */
const hasPermissions = process.platform !== 'win32' && process.getuid?.() !== 0;
/** On Windows only an administrator may make them. */
const hasLinks = process.platform !== 'win32';

const inFolder = (name: string) => path.join(electron.folder, name);
const files = () => fs.readdirSync(electron.folder).sort();
const bytes = (name: string) => fs.readFileSync(inFolder(name));
const text = (name: string) => fs.readFileSync(inFolder(name), 'utf8');
const put = (name: string, content: string | Buffer) => fs.writeFileSync(inFolder(name), content);
/** How Lurk called a write: with `flush`, it returns only once the file is on the disk. */
const flushed = expect.objectContaining({ flush: true });
/** The files a start kept: "library-unlesbar-…", "library-sicherung-…". */
const kept = (word: 'unlesbar' | 'sicherung') => files().filter((name) => name.includes(`-${word}-`));

type Stores = Record<'libraryStore' | 'settingsStore' | 'blocker', { flush(): Promise<void> }>;
const started: Stores[] = [];

/** Lurk starts: nothing is in memory, the data folder is as it was left. */
async function start() {
  vi.resetModules();
  const { DataFile } = await import('../src/main/dataFile');
  const { dataNotices } = await import('../src/main/dataNotices');
  const { libraryStore } = await import('../src/main/libraryStore');
  const { settingsStore } = await import('../src/main/settingsStore');
  const { blocker } = await import('../src/main/blocker');
  const { showInFolder } = await import('../src/main/showInFolder');
  started.push({ libraryStore, settingsStore, blocker });
  return { DataFile, dataNotices, libraryStore, settingsStore, blocker, showInFolder };
}

const channel = (id: string, login: string) => ({ id, login, displayName: login, profileImageURL: null });
const subscription = (id: string, login: string) => ({ ...channel(id, login), addedAt: '2026-11-24T10:00:00.000Z' });
const view = (id: string) => ({
  target: { kind: 'vod', id },
  channelLogin: 'gronkh',
  channelName: 'Gronkh',
  title: 'Ein Titel',
  gameName: 'Minecraft',
  thumbnailURL: null,
  duration: 3600,
  id: `view-${id}`,
  watchedAt: '2026-11-24T10:00:00.000Z',
});
const fileText = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
/** A library as Lurk writes it. */
const library = {
  subscriptions: [subscription('1', 'anna'), subscription('2', 'bert')],
  history: [view('10'), view('11')],
  progress: { '10': 120.5 },
  watchTime: { '1': 300, '2': 45 },
};
const logins = (state: LibraryState) => state.subscriptions.map((entry) => entry.login);
const stored = () => JSON.parse(text('library.json')) as LibraryState;

beforeEach(() => {
  electron.folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lurk-data-'));
  electron.showItemInFolder.mockClear();
  electron.openPath.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  for (const mocked of [
    lurk.readdirSync,
    lurk.readFileSync,
    lurk.renameSync,
    lurk.unlinkSync,
    lurk.writeFileSync,
    lurk.rename,
    lurk.writeFile,
  ])
    vi.mocked(mocked as typeof lurk.rename).mockReset();
  allowSaves(electron.folder);
  // An empty folder takes everything: no save that failed is tried again in the next test's folder.
  for (const name of files()) fs.rmSync(inFolder(name), { recursive: true, force: true });
  await Promise.all(started.splice(0).flatMap((stores) => Object.values(stores).map((store) => store.flush())));
  vi.mocked(console.warn).mockRestore();
  vi.mocked(console.error).mockRestore();
  fs.rmSync(electron.folder, { recursive: true, force: true });
});

describe('a start with files that are in order', () => {
  it('begins empty without any file, says nothing and writes nothing', async () => {
    const { libraryStore, settingsStore, blocker, dataNotices } = await start();
    expect(libraryStore.get()).toEqual({ subscriptions: [], history: [], progress: {}, watchTime: {} });
    expect(settingsStore.get()).toEqual(defaultSettings);
    expect(blocker.state().totals).toEqual(emptyTotals);
    await Promise.all([libraryStore.flush(), settingsStore.flush(), blocker.flush()]);
    libraryStore.flushSync();
    settingsStore.flushSync();
    blocker.flushSync();
    expect(dataNotices.take()).toEqual([]);
    expect(libraryStore.blocked).toBe(false);
    expect(files()).toEqual([]);
  });

  it('reads them, and writes them in the same form as before', async () => {
    put('library.json', fileText(library));
    put('settings.json', fileText(defaultSettings));
    put('eigene-filter.txt', '||example.com^\n');
    put('werbeblocker.json', fileText({ adBreaks: 3, adSeconds: 90.5, adSegments: 40, blockedRequests: 7 }));
    const { libraryStore, settingsStore, blocker, dataNotices } = await start();
    expect(libraryStore.get()).toEqual(library);
    expect(blocker.state().user.text).toBe('||example.com^\n');

    libraryStore.unsubscribe('2');
    settingsStore.update({ player: { volume: 0.5 } });
    blocker.record({ kind: 'switch', channel: 'Gronkh' });
    await Promise.all([libraryStore.flush(), settingsStore.flush(), blocker.flush()]);
    expect(text('library.json')).toBe(fileText({ ...library, subscriptions: [subscription('1', 'anna')] }));
    expect(text('settings.json')).toBe(
      fileText({ ...defaultSettings, player: { ...defaultSettings.player, volume: 0.5 } }),
    );
    expect(text('werbeblocker.json')).toBe(
      fileText({ adBreaks: 4, adSeconds: 90.5, adSegments: 40, blockedRequests: 7 }),
    );
    expect(text('eigene-filter.txt')).toBe('||example.com^\n');
    // Each was on the disk before it took the place of the old one.
    expect(vi.mocked(lurk.writeFile).mock.calls).toEqual(
      Array(3).fill([expect.anything(), expect.anything(), flushed]),
    );
    // No copy, no temporary file, nothing to tell.
    expect(files()).toEqual(['eigene-filter.txt', 'library.json', 'settings.json', 'werbeblocker.json']);
    expect(dataNotices.take()).toEqual([]);
  });

  it('takes a file with a byte order mark as it is', async () => {
    put('library.json', `\uFEFF${fileText(library)}`);
    put('eigene-filter.txt', '\uFEFF||example.com^');
    const { libraryStore, blocker, dataNotices } = await start();
    expect(libraryStore.get()).toEqual(library);
    expect(blocker.state().user.text).toBe('||example.com^');
    libraryStore.unsubscribe('2');
    await libraryStore.flush();
    expect(files()).toEqual(['eigene-filter.txt', 'library.json']);
    expect(dataNotices.take()).toEqual([]);
  });

  it('writes the library 1.5 s after a change and watch time after 30 s more, settings at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { libraryStore, settingsStore } = await start();
    libraryStore.subscribe([channel('1', 'anna')]);
    vi.advanceTimersByTime(1499);
    expect(lurk.writeFile).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await vi.waitFor(() => expect(stored().subscriptions).toHaveLength(1));

    libraryStore.addWatchTime('1', 5);
    vi.advanceTimersByTime(29_999);
    libraryStore.addWatchTime('1', 5);
    vi.advanceTimersByTime(1500);
    expect(stored().watchTime).toEqual({});
    vi.advanceTimersByTime(1);
    await vi.waitFor(() => expect(stored().watchTime).toEqual({ '1': 10 }));

    settingsStore.update({ privacy: { saveHistory: false } });
    await vi.waitFor(() => expect(text('settings.json')).toContain('"saveHistory": false'));
  });

  it('keeps counting watch time with the history switched off, as the macOS app does', async () => {
    const { libraryStore, settingsStore } = await start();
    settingsStore.update({ privacy: { saveHistory: false } });
    libraryStore.record({ ...view('10'), target: { kind: 'vod', id: '10' } });
    libraryStore.addWatchTime('1', 5);
    await libraryStore.flush();
    expect(stored()).toEqual({ subscriptions: [], history: [], progress: {}, watchTime: { '1': 5 } });
  });
});

describe('"Alle Abos entfernen"', () => {
  it('empties the subscriptions alone, says so once, and is saved', async () => {
    put('library.json', fileText(library));
    const { libraryStore } = await start();
    const { history, progress, watchTime } = libraryStore.get();
    const heard = vi.fn<(state: LibraryState) => void>();
    libraryStore.onChange(heard);
    libraryStore.removeAllSubscriptions();
    expect(heard.mock.calls).toEqual([[{ subscriptions: [], history, progress, watchTime }]]);
    await libraryStore.flush();
    expect(stored()).toEqual({ ...library, subscriptions: [] });
    // Nothing is left to remove.
    libraryStore.removeAllSubscriptions();
    expect(heard).toHaveBeenCalledOnce();
  });
});

describe('a file nobody can make sense of', () => {
  const whole = fileText(library);
  const broken: [string, DataFileId, string | Buffer][] = [
    ['no JSON', 'library', '{"subscriptions": [}'],
    ['an empty file', 'library', ''],
    ['half a file', 'library', whole.slice(0, whole.length / 2)],
    ['zeros after a power cut', 'library', Buffer.alloc(4096)],
    ['another encoding', 'library', Buffer.from(whole, 'utf16le')],
    ['a list at the top', 'library', fileText(library.subscriptions)],
    ['a text at the top', 'library', '"library"'],
    ['null', 'library', 'null'],
    ['subscriptions that are no list', 'library', fileText({ ...library, subscriptions: { '1': 'anna' } })],
    ['a history that is no list', 'library', fileText({ ...library, history: 'none' })],
    ['positions that are a list', 'library', fileText({ ...library, progress: [120] })],
    ['watch time that is a number', 'library', fileText({ ...library, watchTime: 5 })],
    ['broken settings', 'settings', '{"privacy": {"saveHistory": false}'],
    ['settings that are a list', 'settings', '[]'],
    ['broken totals', 'blockerTotals', '{"adBreaks": 3,'],
    ['totals that are a number', 'blockerTotals', '3'],
    ['own filters that are no text', 'userFilters', Buffer.from([0x7c, 0x7c, 0x00, 0x01, 0x02])],
    ['own filters nobody keeps by hand', 'userFilters', 'a'.repeat(maxUserFiltersLength + 1)],
  ];

  it.each(broken)('%s: set aside byte for byte, and a fresh file is written', async (_name, id, content) => {
    const name = dataFileNames[id];
    put(name, content);
    const before = Math.floor(Date.now() / 1000);
    const { libraryStore, settingsStore, blocker, dataNotices } = await start();
    const state = libraryStore.get();
    const settings = settingsStore.get();
    blocker.load();

    const { name: stem, ext } = path.parse(name);
    const [aside] = kept('unlesbar');
    expect(files()).toEqual([aside]);
    const seconds = new RegExp(`^${stem}-unlesbar-(\\d+)\\${ext}$`).exec(aside!)?.[1];
    expect(Number(seconds)).toBeGreaterThanOrEqual(before);
    expect(Number(seconds)).toBeLessThanOrEqual(Date.now() / 1000);
    expect(bytes(aside!).equals(Buffer.from(content))).toBe(true);

    expect(dataNotices.take()).toEqual([{ file: id, kind: 'setAside' }]);
    expect(dataNotices.firstPath()).toBe(inFolder(aside!));
    expect(state).toEqual({ subscriptions: [], history: [], progress: {}, watchTime: {} });
    expect(settings).toEqual(defaultSettings);
    expect(blocker.state()).toMatchObject({ totals: emptyTotals, user: { text: '' } });
    expect(libraryStore.blocked).toBe(false);

    libraryStore.subscribe([channel('7', 'carla')]);
    settingsStore.update({ player: { muted: true } });
    blocker.record({ kind: 'switch', channel: 'Gronkh' });
    await blocker.saveFilters('||neu.example^');
    await Promise.all([libraryStore.flush(), settingsStore.flush(), blocker.flush()]);
    expect(bytes(aside!).equals(Buffer.from(content))).toBe(true);
    expect(files()).toEqual([...Object.values(dataFileNames), aside!].sort());

    // The next start: everything new is there, nothing more to tell.
    const next = await start();
    expect(logins(next.libraryStore.get())).toEqual(['carla']);
    expect(next.settingsStore.get().player.muted).toBe(true);
    expect(next.blocker.state()).toMatchObject({ totals: { adBreaks: 1 }, user: { text: '||neu.example^' } });
    expect(next.dataNotices.take()).toEqual([]);
    expect(kept('unlesbar')).toEqual([aside]);
    expect(kept('sicherung')).toEqual([]);
  });

  it('never takes the place of one set aside in the same second', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_766_000_000_500);
    put('library-unlesbar-1766000000.json', 'first');
    put('library-unlesbar-1766000000-2.json', 'second');
    put('library.json', 'third');
    const { libraryStore } = await start();
    libraryStore.get();
    now.mockRestore();
    expect(files()).toEqual([
      'library-unlesbar-1766000000-2.json',
      'library-unlesbar-1766000000-3.json',
      'library-unlesbar-1766000000.json',
    ]);
    expect(text('library-unlesbar-1766000000.json')).toBe('first');
    expect(text('library-unlesbar-1766000000-2.json')).toBe('second');
    expect(text('library-unlesbar-1766000000-3.json')).toBe('third');
  });

  it('is copied where the system refuses to move it', async () => {
    put('library.json', 'broken');
    vi.mocked(lurk.renameSync)
      .mockImplementationOnce(() => {
        throw failure('EPERM');
      })
      .mockImplementationOnce(() => {
        throw failure('EBUSY');
      })
      .mockImplementationOnce(() => {
        throw failure('EPERM');
      });
    const { libraryStore, dataNotices } = await start();
    libraryStore.subscribe([channel('1', 'anna')]);
    expect(text(kept('unlesbar')[0]!)).toBe('broken');
    expect(text('library.json')).toBe('broken');
    expect(dataNotices.take()).toEqual([{ file: 'library', kind: 'setAside' }]);
    await libraryStore.flush();
    expect(logins(stored())).toEqual(['anna']);
    expect(text(kept('unlesbar')[0]!)).toBe('broken');
  });

  it('blocks the file when neither works: the original is the only one there is', async () => {
    put('library.json', 'broken');
    vi.mocked(lurk.renameSync).mockImplementationOnce(() => {
      throw failure('EROFS');
    });
    vi.mocked(lurk.writeFileSync).mockImplementationOnce((file) => {
      fs.writeFileSync(file as string, 'bro');
      throw failure('ENOSPC');
    });
    const { libraryStore, dataNotices } = await start();
    libraryStore.subscribe([channel('1', 'anna')]);
    await libraryStore.flush();
    libraryStore.flushSync();
    expect(files()).toEqual(['library.json']);
    expect(text('library.json')).toBe('broken');
    expect(dataNotices.take()).toEqual([{ file: 'library', kind: 'blocked' }]);
    expect(libraryStore.blocked).toBe(true);
  });

  it.runIf(hasPermissions)('blocks it too in a folder Lurk may not write to', async () => {
    put('library.json', 'broken');
    fs.chmodSync(electron.folder, 0o555);
    const { libraryStore } = await start();
    libraryStore.subscribe([channel('1', 'anna')]);
    await libraryStore.flush();
    expect(libraryStore.blocked).toBe(true);
    expect(files()).toEqual(['library.json']);
    expect(text('library.json')).toBe('broken');
  });
});

describe('a file that cannot be read', () => {
  it('is never touched: a folder in its place, on every system', async () => {
    for (const name of Object.values(dataFileNames)) {
      fs.mkdirSync(inFolder(name));
      put(path.join(name, 'inside'), 'the user’s');
    }
    const { libraryStore, settingsStore, blocker, dataNotices } = await start();
    libraryStore.subscribe([channel('1', 'anna')]);
    expect(logins(libraryStore.get())).toEqual(['anna']);
    expect(settingsStore.update({ player: { muted: true } }).player.muted).toBe(true);
    blocker.record({ kind: 'switch', channel: 'Gronkh' });
    await expect(blocker.saveFilters('||neu.example^')).rejects.toThrow();
    // Filters that were not saved are not used either.
    expect(blocker.state().user.text).toBe('');

    await Promise.all([libraryStore.flush(), settingsStore.flush(), blocker.flush()]);
    void libraryStore.clearHistory();
    libraryStore.flushSync();
    settingsStore.flushSync();
    blocker.flushSync();
    await libraryStore.saveNow();
    expect(files()).toEqual(Object.values(dataFileNames).sort());
    for (const name of Object.values(dataFileNames)) expect(text(path.join(name, 'inside'))).toBe('the user’s');
    expect(lurk.writeFile).not.toHaveBeenCalled();
    expect(lurk.writeFileSync).not.toHaveBeenCalled();
    expect(lurk.rename).not.toHaveBeenCalled();
    expect(lurk.renameSync).not.toHaveBeenCalled();
    expect(libraryStore.blocked).toBe(true);
    expect(dataNotices.take()).toEqual([
      { file: 'library', kind: 'blocked' },
      { file: 'settings', kind: 'blocked' },
      { file: 'userFilters', kind: 'blocked' },
      { file: 'blockerTotals', kind: 'blocked' },
    ]);
    expect(dataNotices.firstPath()).toBe(inFolder('library.json'));
  });

  it.runIf(hasPermissions)('is never touched: no permission to read it', async () => {
    put('library.json', fileText(library));
    fs.chmodSync(inFolder('library.json'), 0o000);
    const { libraryStore, dataNotices } = await start();
    // Also when this is the first thing anybody asks.
    expect(libraryStore.blocked).toBe(true);
    libraryStore.subscribe([channel('7', 'carla')]);
    await libraryStore.flush();
    libraryStore.unsubscribe('7');
    libraryStore.flushSync();
    expect(dataNotices.take()).toEqual([{ file: 'library', kind: 'blocked' }]);
    expect(files()).toEqual(['library.json']);
    fs.chmodSync(inFolder('library.json'), 0o644);
    expect(text('library.json')).toBe(fileText(library));
    // Readable again at the next start: everything is there.
    expect((await start()).libraryStore.get()).toEqual(library);
  });

  it.runIf(hasLinks)('is never touched: a link whose target is not there now', async () => {
    // The drive it lies on is not mounted.
    const drive = fs.mkdtempSync(path.join(os.tmpdir(), 'lurk-drive-'));
    const target = path.join(drive, 'library.json');
    fs.symlinkSync(target, inFolder('library.json'));
    const { libraryStore, dataNotices } = await start();
    libraryStore.subscribe([channel('7', 'carla')]);
    await libraryStore.flush();
    libraryStore.unsubscribe('7');
    libraryStore.flushSync();
    await libraryStore.saveNow();
    expect(libraryStore.blocked).toBe(true);
    expect(dataNotices.take()).toEqual([{ file: 'library', kind: 'blocked' }]);
    expect(files()).toEqual(['library.json']);
    expect(fs.readlinkSync(inFolder('library.json'))).toBe(target);
    expect(fs.existsSync(target)).toBe(false);
    // Mounted again at the next start: everything is there.
    fs.writeFileSync(target, fileText(library));
    const next = await start();
    expect(next.libraryStore.get()).toEqual(library);
    expect(next.dataNotices.take()).toEqual([]);
    fs.rmSync(drive, { recursive: true });
  });

  it('is read all the same when a virus scanner lets go of it in time', async () => {
    put('library.json', fileText(library));
    const locked = () => {
      throw failure('EBUSY');
    };
    const { libraryStore, dataNotices } = await start();
    vi.mocked(lurk.readFileSync).mockImplementationOnce(locked).mockImplementationOnce(locked);
    expect(libraryStore.get()).toEqual(library);
    expect(dataNotices.take()).toEqual([]);

    const late = await start();
    vi.mocked(lurk.readFileSync)
      .mockImplementationOnce(locked)
      .mockImplementationOnce(locked)
      .mockImplementationOnce(locked);
    expect(late.libraryStore.get().subscriptions).toEqual([]);
    late.libraryStore.subscribe([channel('7', 'carla')]);
    await late.libraryStore.flush();
    expect(late.dataNotices.take()).toEqual([{ file: 'library', kind: 'blocked' }]);
    expect(text('library.json')).toBe(fileText(library));
  });
});

describe('a file with single broken or unknown entries', () => {
  const damaged = fileText({
    ...library,
    subscriptions: [...library.subscriptions, { id: 'kick:77', login: 'dora', provider: 'kick' }],
    history: [view('10'), { id: 'x' }, view('11')],
  });

  it('keeps the good ones, and copies the original before the first write only', async () => {
    put('library.json', damaged);
    const { libraryStore, dataNotices } = await start();
    expect(libraryStore.get()).toEqual(library);
    await libraryStore.flush();
    await libraryStore.saveNow();
    libraryStore.flushSync();
    expect(files()).toEqual(['library.json']);

    libraryStore.unsubscribe('2');
    await libraryStore.flush();
    const [copy] = kept('sicherung');
    expect(copy).toMatch(/^library-sicherung-\d+\.json$/);
    expect(text(copy!)).toBe(damaged);
    expect(logins(stored())).toEqual(['anna']);

    libraryStore.unsubscribe('1');
    await libraryStore.flush();
    expect(files()).toEqual([copy, 'library.json'].sort());
    expect(dataNotices.take()).toEqual([]);

    const next = await start();
    next.libraryStore.subscribe([channel('1', 'anna')]);
    await next.libraryStore.flush();
    expect(files()).toEqual([copy, 'library.json'].sort());
  });

  it('copies nothing in starts that write nothing', async () => {
    put('library.json', damaged);
    for (let count = 0; count < 3; count++) {
      const { libraryStore } = await start();
      libraryStore.get();
      await libraryStore.flush();
    }
    expect(files()).toEqual(['library.json']);
    expect(text('library.json')).toBe(damaged);
  });

  it('copies it before a write nobody asked for: the live status brings a new name', async () => {
    put('library.json', damaged);
    const { libraryStore } = await start();
    const writes: string[][] = [];
    vi.mocked(lurk.rename).mockImplementationOnce(async (from, to) => {
      writes.push(files());
      fs.renameSync(from, to);
    });
    libraryStore.updateChannels([
      { ref: { ...channel('1', 'anna'), displayName: 'ANNA!' }, followers: null, stream: null, lastLiveAt: null },
    ]);
    await libraryStore.flush();
    const [copy] = kept('sicherung');
    // The copy was there before the file was replaced.
    expect(writes).toEqual([[copy, 'library.json', 'library.json.tmp'].sort()]);
    expect(text(copy!)).toBe(damaged);
    expect(stored().subscriptions[0]?.displayName).toBe('ANNA!');
  });

  it('copies it before the last write of a Windows session as well', async () => {
    put('library.json', damaged);
    const { libraryStore } = await start();
    libraryStore.unsubscribe('2');
    libraryStore.flushSync();
    expect(text(kept('sicherung')[0]!)).toBe(damaged);
    expect(logins(stored())).toEqual(['anna']);
    // The copy and the new file: each on the disk before the next step.
    expect(vi.mocked(lurk.writeFileSync).mock.calls).toEqual([
      [inFolder(kept('sicherung')[0]!), expect.anything(), flushed],
      [inFolder('library.json.last.tmp'), expect.anything(), flushed],
    ]);
  });

  it('writes nothing without the copy, and tries again', async () => {
    put('library.json', damaged);
    const { libraryStore } = await start();
    libraryStore.unsubscribe('2');
    const full = (file: unknown) => {
      fs.writeFileSync(file as string, 'half');
      throw failure('ENOSPC');
    };
    vi.mocked(lurk.writeFileSync).mockImplementationOnce(full).mockImplementationOnce(full);
    await libraryStore.flush();
    expect(files()).toEqual(['library.json']);
    expect(text('library.json')).toBe(damaged);
    expect(lurk.writeFile).not.toHaveBeenCalled();

    // Room again: the change is still known.
    await libraryStore.flush();
    expect(text(kept('sicherung')[0]!)).toBe(damaged);
    expect(logins(stored())).toEqual(['anna']);
  });

  it('writes nothing while the original cannot be read for the copy', async () => {
    put('library.json', damaged);
    const { libraryStore } = await start();
    libraryStore.unsubscribe('2');
    // Another program took hold of the file after the start, and does not let go.
    vi.mocked(lurk.readFileSync).mockImplementation(() => {
      throw failure('EBUSY');
    });
    await libraryStore.flush();
    libraryStore.flushSync();
    await libraryStore.flush();
    expect(files()).toEqual(['library.json']);
    expect(text('library.json')).toBe(damaged);
    expect(lurk.writeFile).not.toHaveBeenCalled();
    expect(lurk.writeFileSync).not.toHaveBeenCalled();

    // Free again: the change is still known, and the copy comes first.
    vi.mocked(lurk.readFileSync).mockReset();
    await libraryStore.flush();
    expect(files()).toEqual([...kept('sicherung'), 'library.json'].sort());
    expect(text(kept('sicherung')[0]!)).toBe(damaged);
    expect(logins(stored())).toEqual(['anna']);
  });

  it('holds for settings.json and for own filters in another encoding', async () => {
    const settings = fileText({
      ...defaultSettings,
      player: { ...defaultSettings.player, quality: 'ultra' },
      taste: 1,
    });
    const filters = Buffer.from('! für später\n||example.com^', 'latin1');
    put('settings.json', settings);
    put('eigene-filter.txt', filters);
    const { settingsStore, blocker } = await start();
    expect(settingsStore.get()).toEqual(defaultSettings);
    expect(blocker.state().user.report.ruleCount).toBe(1);
    settingsStore.update({ player: { muted: true } });
    await settingsStore.flush();
    await blocker.saveFilters('||neu.example^');
    expect(kept('sicherung')).toHaveLength(2);
    expect(bytes(kept('sicherung')[0]!).equals(filters)).toBe(true);
    expect(text(kept('sicherung')[1]!)).toBe(settings);
    expect(text('eigene-filter.txt')).toBe('||neu.example^');
  });
});

describe('a write that fails', () => {
  it('leaves the old file, no half one, and is tried again at the end', async () => {
    put('library.json', fileText(library));
    const { libraryStore } = await start();
    for (const fail of [
      // A full disk, after half of the file.
      () =>
        vi.mocked(lurk.writeFile).mockImplementationOnce(async (file) => {
          fs.writeFileSync(file as string, '{"subscr');
          throw failure('ENOSPC');
        }),
      // The file in use by another program, for longer than Lurk waits.
      () =>
        vi
          .mocked(lurk.rename)
          .mockRejectedValueOnce(failure('EPERM'))
          .mockRejectedValueOnce(failure('EBUSY'))
          .mockRejectedValueOnce(failure('EPERM')),
      () => vi.mocked(lurk.rename).mockRejectedValueOnce(failure('EIO')),
    ]) {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      fail();
      libraryStore.unsubscribe('2');
      vi.advanceTimersByTime(1500);
      vi.useRealTimers();
      await vi.waitFor(() => expect(console.error).toHaveBeenCalled());
      vi.mocked(console.error).mockClear();
      expect(files()).toEqual(['library.json']);
      expect(text('library.json')).toBe(fileText(library));

      await libraryStore.flush();
      expect(logins(stored())).toEqual(['anna']);
      put('library.json', fileText(library));
      libraryStore.subscribe([channel('2', 'bert')]);
      await libraryStore.flush();
      put('library.json', fileText(library));
    }
    expect(files()).toEqual(['library.json']);
  });

  it('is made after all when the file is free again in time', async () => {
    put('library.json', fileText(library));
    const { libraryStore } = await start();
    vi.mocked(lurk.rename).mockRejectedValueOnce(failure('EPERM')).mockRejectedValueOnce(failure('EBUSY'));
    libraryStore.unsubscribe('2');
    await libraryStore.flush();
    expect(logins(stored())).toEqual(['anna']);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('is none where the file system only cannot say that the file is on the disk', async () => {
    put('library.json', fileText({ ...library, version: 2 }));
    const { libraryStore } = await start();
    const unknown = Object.assign(failure('EINVAL'), { syscall: 'fsync' });
    vi.mocked(lurk.writeFileSync).mockImplementationOnce((file, content) => {
      fs.writeFileSync(file, content, { flag: 'wx' });
      throw unknown;
    });
    vi.mocked(lurk.writeFile).mockImplementationOnce(async (file, content) => {
      fs.writeFileSync(file as string, content as string);
      throw unknown;
    });
    libraryStore.unsubscribe('2');
    await libraryStore.flush();
    expect(logins(stored())).toEqual(['anna']);
    expect(kept('sicherung')).toHaveLength(1);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('is one where a full disk shows only with the question whether the file is on the disk', async () => {
    put('library.json', fileText({ ...library, version: 2 }));
    const { libraryStore } = await start();
    const half = (file: unknown) => {
      fs.writeFileSync(file as string, '{"subscr');
      throw Object.assign(failure('ENOSPC'), { syscall: 'fsync' });
    };
    const unchanged = () => {
      expect(files()).toEqual(['library.json']);
      expect(text('library.json')).toBe(fileText({ ...library, version: 2 }));
      expect(console.error).toHaveBeenCalled();
      vi.mocked(console.error).mockClear();
    };
    // The copy of the original.
    vi.mocked(lurk.writeFileSync).mockImplementation(half);
    libraryStore.unsubscribe('2');
    await libraryStore.flush();
    unchanged();
    expect(lurk.writeFile).not.toHaveBeenCalled();

    // The file itself, with room for the copy: the asynchronous write, then the one of the last moments.
    vi.mocked(lurk.writeFileSync).mockReset();
    vi.mocked(lurk.writeFile).mockImplementation(async (file) => half(file));
    await libraryStore.flush();
    const copy = kept('sicherung');
    expect(copy).toHaveLength(1);
    fs.rmSync(inFolder(copy[0]!));
    unchanged();
    vi.mocked(lurk.writeFileSync).mockImplementation(half);
    libraryStore.flushSync();
    unchanged();
    await libraryStore.flush();
    unchanged();

    // Room again.
    vi.mocked(lurk.writeFileSync).mockReset();
    vi.mocked(lurk.writeFile).mockReset();
    await libraryStore.flush();
    expect(files()).toEqual(['library.json']);
    expect(logins(stored())).toEqual(['anna']);
  });

  it.runIf(hasPermissions)('never rejects at the end, in a folder Lurk may not write to', async () => {
    put('library.json', fileText(library));
    const { libraryStore, settingsStore, blocker } = await start();
    libraryStore.unsubscribe('2');
    settingsStore.update({ player: { muted: true } });
    blocker.record({ kind: 'switch', channel: 'Gronkh' });
    fs.chmodSync(electron.folder, 0o555);
    await Promise.all([libraryStore.flush(), settingsStore.flush(), blocker.flush(), libraryStore.saveNow()]);
    libraryStore.flushSync();
    settingsStore.flushSync();
    blocker.flushSync();
    await expect(blocker.saveFilters('||neu.example^')).rejects.toThrow();
    await Promise.all([libraryStore.flush(), settingsStore.flush(), blocker.flush()]);
    expect(files()).toEqual(['library.json']);
    expect(text('library.json')).toBe(fileText(library));
  });

  it('is told to the page for the own filters, and is not repeated behind its back', async () => {
    put('eigene-filter.txt', '||alt.example^');
    const { blocker } = await start();
    blocker.load();
    vi.mocked(lurk.rename).mockRejectedValueOnce(failure('EIO'));
    await expect(blocker.saveFilters('||neu.example^')).rejects.toThrow('EIO');
    expect(blocker.state().user.text).toBe('||alt.example^');
    await blocker.flush();
    blocker.flushSync();
    expect(text('eigene-filter.txt')).toBe('||alt.example^');
    // The next try works: one failure does not stop the ones behind it.
    await expect(blocker.saveFilters('||neu.example^')).resolves.toMatchObject({ ruleCount: 1 });
    expect(files()).toEqual(['eigene-filter.txt']);
    expect(text('eigene-filter.txt')).toBe('||neu.example^');
  });

  it('keeps no own filters a start would take for a broken file', async () => {
    const { blocker } = await start();
    await blocker.saveFilters('! a\r\n||neu\0.example^');
    expect(text('eigene-filter.txt')).toBe('! a\n||neu.example^');
    const next = await start();
    expect(next.blocker.state().user.text).toBe('! a\n||neu.example^');
    expect(next.dataNotices.take()).toEqual([]);
  });
});

describe('a save that fails is tried again, and then the window says so', () => {
  /** Lurk's own clock stands still until the test moves it; the files and the 50 ms of a lock run on. */
  const holdClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  /** Waits for what Lurk writes meanwhile. */
  async function until(check: () => void): Promise<void> {
    const end = performance.now() + 5000;
    for (;;) {
      try {
        return check();
      } catch (error) {
        if (performance.now() > end) throw error;
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
  }
  /** Moves the clock; `failures` saves then fail, one after the other. */
  async function pass(ms: number, failures = 0): Promise<void> {
    vi.mocked(console.error).mockClear();
    vi.advanceTimersByTime(ms);
    await until(() => expect(console.error).toHaveBeenCalledTimes(failures));
  }
  const retryMs = 8000;
  const volume = () => normalizeSettings(JSON.parse(text('settings.json'))).player.volume;
  /** Each store with a file of its own there, a change of it, and how long the store waits with it. */
  const saves = [
    ['library', 1500, ({ libraryStore }: Started) => libraryStore.unsubscribe('2')],
    ['settings', 0, ({ settingsStore }: Started) => void settingsStore.update({ player: { volume: 0.2 } })],
    ['blockerTotals', 2000, ({ blocker }: Started) => blocker.record({ kind: 'switch', channel: 'Gronkh' })],
  ] as const satisfies [DataFileId, number, (app: Started) => void][];
  type Started = Awaited<ReturnType<typeof start>>;
  /** The stores whose last save failed. */
  const failing = ({ libraryStore, settingsStore, blocker }: Started) =>
    Object.entries({ libraryStore, settingsStore, blocker }).flatMap(([name, store]) => (store.failing ? [name] : []));
  /** The files that hold something else than before. */
  const changed = (before: Buffer[]) => files().filter((name, index) => !bytes(name).equals(before[index]!));

  async function startWithFiles() {
    put('library.json', fileText(library));
    put('settings.json', fileText(defaultSettings));
    put('werbeblocker.json', fileText(emptyTotals));
    put('eigene-filter.txt', '||alt.example^');
    const app = await start();
    app.settingsStore.get();
    app.libraryStore.get();
    app.blocker.load();
    const announced = vi.fn();
    app.dataNotices.onReport(announced);
    holdClock();
    return { ...app, announced };
  }

  it.runIf(canRefuse).each(saves)('%s: the second try saves it, and nobody hears of it', async (file, wait, change) => {
    const app = await startWithFiles();
    const before = files().map(bytes);
    refuseSaves(electron.folder);
    change(app);
    await pass(wait, 1);
    expect(files().map(bytes)).toEqual(before);

    allowSaves(electron.folder);
    await pass(retryMs - 1);
    expect(files().map(bytes)).toEqual(before);
    vi.advanceTimersByTime(1);
    // Nothing is left to try once it is saved.
    await until(() => expect(vi.getTimerCount()).toBe(0));
    await until(() => expect(failing(app)).toEqual([]));
    expect(files()).toEqual(['eigene-filter.txt', 'library.json', 'settings.json', 'werbeblocker.json']);
    expect(changed(before)).toEqual([dataFileNames[file]]);
    expect(app.announced).not.toHaveBeenCalled();
    expect(app.dataNotices.take()).toEqual([]);
  });

  it.runIf(canRefuse).each(saves)('%s: when that fails too, the window hears it once', async (file, wait, change) => {
    const app = await startWithFiles();
    const { dataNotices, announced } = app;
    const before = files().map(bytes);
    refuseSaves(electron.folder);
    change(app);
    await pass(wait, 1);
    expect(announced).not.toHaveBeenCalled();
    await pass(retryMs, 1);
    expect(announced).toHaveBeenCalledOnce();
    expect(dataNotices.take()).toEqual([{ file, kind: 'unsaved' }]);
    await app.showInFolder({ kind: 'notice' });
    expect(electron.showItemInFolder.mock.calls).toEqual([[inFolder(dataFileNames[file])]]);

    // No third try by itself. The next changes fail without a word, and what was saved before is untouched.
    await pass(60_000);
    expect(vi.getTimerCount()).toBe(0);
    await app.libraryStore.flush();
    await app.settingsStore.flush();
    await app.blocker.flush();
    expect(files().map(bytes)).toEqual(before);
    expect(announced).toHaveBeenCalledOnce();
    expect(dataNotices.take()).toEqual([]);
  });

  it.runIf(canRefuse)('says it once a session, also when it worked in between', async () => {
    const { libraryStore, dataNotices, announced } = await startWithFiles();
    expect(libraryStore.failing).toBe(false);
    refuseSaves(electron.folder);
    libraryStore.unsubscribe('2');
    await pass(1500, 1);
    expect(libraryStore.failing).toBe(true);
    await pass(retryMs, 1);
    expect(dataNotices.take()).toHaveLength(1);

    // The disk is back: the next change saves all there is.
    allowSaves(electron.folder);
    libraryStore.subscribe([channel('7', 'carla')]);
    await pass(1500);
    await until(() => expect(logins(stored())).toEqual(['anna', 'carla']));
    await until(() => expect(libraryStore.failing).toBe(false));

    refuseSaves(electron.folder);
    libraryStore.unsubscribe('7');
    await pass(1500, 1);
    await pass(retryMs, 1);
    expect(libraryStore.failing).toBe(true);
    expect(announced).toHaveBeenCalledOnce();
    expect(dataNotices.take()).toEqual([]);
    expect(logins(stored())).toEqual(['anna', 'carla']);
  });

  it.runIf(canRefuse)(
    'keeps the changes made meanwhile: they neither put the second try off nor count as it',
    async () => {
      const { settingsStore, announced } = await startWithFiles();
      refuseSaves(electron.folder);
      settingsStore.update({ player: { volume: 0.1 } });
      await pass(0, 1);
      for (const volume of [0.2, 0.3]) {
        vi.advanceTimersByTime(2000);
        settingsStore.update({ player: { volume } });
        await pass(0, 1);
      }
      expect(announced).not.toHaveBeenCalled();
      allowSaves(electron.folder);
      await pass(3999);
      expect(volume()).toBe(defaultSettings.player.volume);
      await pass(1);
      await until(() => expect(volume()).toBe(0.3));

      // One of them that can be saved ends it: nothing is written a second time.
      refuseSaves(electron.folder);
      settingsStore.update({ player: { volume: 0.4 } });
      await pass(0, 1);
      allowSaves(electron.folder);
      settingsStore.update({ player: { volume: 0.5 } });
      await until(() => expect(volume()).toBe(0.5));
      await until(() => expect(vi.getTimerCount()).toBe(0));
      vi.mocked(lurk.writeFile).mockClear();
      await pass(retryMs);
      expect(lurk.writeFile).not.toHaveBeenCalled();
      expect(announced).not.toHaveBeenCalled();
    },
  );

  it('a change still being written when the second try is due does not count as it, one behind it does', async () => {
    const { settingsStore, dataNotices, announced } = await startWithFiles();
    const full = failure('ENOSPC');
    /** A first save fails; the next change is being written when the 8 s are up. Ends that write. */
    const failAndHold = async (volume: number) => {
      vi.mocked(lurk.writeFile).mockClear().mockRejectedValueOnce(full);
      settingsStore.update({ player: { volume: 0.9 } });
      await pass(0, 1);
      let end = () => {};
      vi.mocked(lurk.writeFile).mockImplementationOnce(() => new Promise((_, reject) => (end = () => reject(full))));
      await pass(retryMs - 1);
      settingsStore.update({ player: { volume } });
      await until(() => expect(lurk.writeFile).toHaveBeenCalledTimes(2));
      vi.advanceTimersByTime(1);
      return () => end();
    };
    (await failAndHold(0.2))();
    await until(() => expect(volume()).toBe(0.2));
    await until(() => expect(settingsStore.failing).toBe(false));
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(announced).not.toHaveBeenCalled();
    expect(dataNotices.take()).toEqual([]);

    // A newer change takes the second try's place, and fails like it.
    const end = await failAndHold(0.3);
    settingsStore.update({ player: { volume: 0.4 } });
    vi.mocked(lurk.writeFile).mockRejectedValueOnce(full);
    end();
    await until(() => expect(console.error).toHaveBeenCalledTimes(2));
    expect(announced).toHaveBeenCalledOnce();
    expect(dataNotices.take()).toEqual([{ file: 'settings', kind: 'unsaved' }]);
    expect(volume()).toBe(0.2);
  });

  it.runIf(canRefuse)('names every file that cannot be saved, when a second one follows the first', async () => {
    const app = await startWithFiles();
    const { libraryStore, settingsStore, dataNotices, announced, showInFolder } = app;
    refuseSaves(electron.folder);
    // At the same moment; the library waits 1.5 s with its save.
    libraryStore.unsubscribe('2');
    settingsStore.update({ player: { volume: 0.2 } });
    await pass(0, 1);
    await pass(1500, 1);
    await pass(retryMs - 1500, 1);
    expect(announced).toHaveBeenCalledTimes(1);
    expect(dataNotices.take()).toEqual([{ file: 'settings', kind: 'unsaved' }]);
    await pass(1500, 1);
    // The new notice takes the first one's place in the window: it must not hide it.
    expect(announced).toHaveBeenCalledTimes(2);
    expect(dataNotices.take()).toEqual([
      { file: 'library', kind: 'unsaved' },
      { file: 'settings', kind: 'unsaved' },
    ]);
    await showInFolder({ kind: 'notice' });
    expect(electron.showItemInFolder).toHaveBeenLastCalledWith(inFolder('library.json'));

    // Both are saved again; a third one that fails then is alone.
    allowSaves(electron.folder);
    await Promise.all([libraryStore.flush(), settingsStore.flush()]);
    refuseSaves(electron.folder);
    app.blocker.record({ kind: 'switch', channel: 'Gronkh' });
    await pass(2000, 1);
    await pass(retryMs, 1);
    expect(dataNotices.take()).toEqual([{ file: 'blockerTotals', kind: 'unsaved' }]);
  });

  it.runIf(canRefuse)('names one that fails for good again too, when another follows', async () => {
    const { libraryStore, settingsStore, dataNotices, announced } = await startWithFiles();
    const failSettings = async (volume: number) => {
      refuseSaves(electron.folder);
      settingsStore.update({ player: { volume } });
      await pass(0, 1);
      await pass(retryMs, 1);
    };
    await failSettings(0.1);
    expect(dataNotices.take()).toEqual([{ file: 'settings', kind: 'unsaved' }]);
    allowSaves(electron.folder);
    await settingsStore.flush();
    expect(settingsStore.failing).toBe(false);
    // Once a session: nothing is said of it now.
    await failSettings(0.2);
    expect(announced).toHaveBeenCalledOnce();
    libraryStore.unsubscribe('2');
    await pass(1500, 1);
    await pass(retryMs, 1);
    expect(dataNotices.take()).toEqual([
      { file: 'library', kind: 'unsaved' },
      { file: 'settings', kind: 'unsaved' },
    ]);
  });

  it.runIf(canRefuse).each([
    [[], 'settings.json'],
    [[{ file: 'userFilters', kind: 'blocked' }], 'eigene-filter.txt'],
  ] as const)(
    'comes before a file the start set aside, and after one it could not read (%j)',
    async (blocked, shown) => {
      put('library.json', 'broken');
      put('settings.json', fileText(defaultSettings));
      if (blocked.length > 0) fs.mkdirSync(inFolder('eigene-filter.txt'));
      const { libraryStore, settingsStore, blocker, dataNotices, showInFolder } = await start();
      settingsStore.get();
      libraryStore.get();
      blocker.load();
      holdClock();
      refuseSaves(electron.folder);
      settingsStore.update({ player: { volume: 0.1 } });
      await pass(0, 1);
      await pass(retryMs, 1);
      // No window has asked for those of the start yet.
      expect(dataNotices.take()).toEqual([
        ...blocked,
        { file: 'settings', kind: 'unsaved' },
        { file: 'library', kind: 'setAside' },
      ]);
      await showInFolder({ kind: 'notice' });
      expect(electron.showItemInFolder.mock.calls).toEqual([[inFolder(shown)]]);
    },
  );

  it.runIf(canRefuse)('waits for a window, and is dropped when the save works before one asks', async () => {
    const { settingsStore, dataNotices, announced } = await startWithFiles();
    const fail = async (volume: number) => {
      refuseSaves(electron.folder);
      settingsStore.update({ player: { volume } });
      await pass(0, 1);
      await pass(retryMs, 1);
    };
    await fail(0.1);
    allowSaves(electron.folder);
    await settingsStore.flush();
    expect(volume()).toBe(0.1);
    expect(dataNotices.take()).toEqual([]);
    // Nobody has heard of it yet, so the next time is the first.
    await fail(0.2);
    expect(announced).toHaveBeenCalledTimes(2);
    expect(dataNotices.take()).toEqual([{ file: 'settings', kind: 'unsaved' }]);
  });

  it('holds for a disk that is full for a moment, and for one that stays full', async () => {
    const { settingsStore, dataNotices } = await startWithFiles();
    const full = () =>
      vi.mocked(lurk.writeFile).mockImplementationOnce(async (file) => {
        fs.writeFileSync(file as string, '{"pri');
        throw failure('ENOSPC');
      });
    full();
    settingsStore.update({ player: { volume: 0.1 } });
    await pass(0, 1);
    await pass(retryMs);
    await until(() => expect(volume()).toBe(0.1));
    expect(dataNotices.take()).toEqual([]);
    full();
    full();
    settingsStore.update({ player: { volume: 0.2 } });
    await pass(0, 1);
    await pass(retryMs, 1);
    expect(dataNotices.take()).toEqual([{ file: 'settings', kind: 'unsaved' }]);
    expect(volume()).toBe(0.1);
    expect(files()).not.toContain('settings.json.tmp');
  });

  it.runIf(hasPermissions)('holds where the copy that has to be made first is refused', async () => {
    const whole = fileText({ ...library, version: 2 });
    put('library.json', whole);
    const { libraryStore, dataNotices } = await start();
    libraryStore.get();
    holdClock();
    refuseSaves(electron.folder);
    libraryStore.unsubscribe('2');
    await pass(1500, 1);
    await pass(retryMs, 1);
    expect(dataNotices.take()).toEqual([{ file: 'library', kind: 'unsaved' }]);
    expect(files()).toEqual(['library.json']);
    allowSaves(electron.folder);
    await libraryStore.flush();
    expect(text(kept('sicherung')[0]!)).toBe(whole);
    expect(logins(stored())).toEqual(['anna']);
  });

  it('leaves a file alone that Lurk does not write: no try, and only the notice of the start', async () => {
    for (const name of ['library.json', 'settings.json', 'werbeblocker.json']) fs.mkdirSync(inFolder(name));
    const app = await start();
    app.settingsStore.get();
    app.libraryStore.get();
    app.blocker.load();
    holdClock();
    expect(app.dataNotices.take().map(({ kind }) => kind)).toEqual(['blocked', 'blocked', 'blocked']);
    for (const [, wait, change] of saves) {
      change(app);
      await pass(wait);
    }
    await pass(retryMs);
    expect(app.dataNotices.take()).toEqual([]);
    expect(failing(app)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(files().map((name) => fs.readdirSync(inFolder(name)))).toEqual([[], [], []]);
  });

  it.runIf(canRefuse)('shows the file itself, not the one the start set aside', async () => {
    put('library.json', 'broken');
    const { libraryStore, dataNotices, showInFolder } = await start();
    libraryStore.subscribe([channel('1', 'anna')]);
    await libraryStore.flush();
    expect(dataNotices.take()).toEqual([{ file: 'library', kind: 'setAside' }]);
    holdClock();
    refuseSaves(electron.folder);
    libraryStore.unsubscribe('1');
    await pass(1500, 1);
    await pass(retryMs, 1);
    expect(dataNotices.take()).toEqual([{ file: 'library', kind: 'unsaved' }]);
    await showInFolder({ kind: 'notice' });
    expect(electron.showItemInFolder.mock.calls).toEqual([[inFolder('library.json')]]);
  });

  it.runIf(canRefuse)('does not outlive the end: quitting saves at once, or leaves the old file', async () => {
    const { settingsStore, libraryStore, announced } = await startWithFiles();
    refuseSaves(electron.folder);
    settingsStore.update({ player: { volume: 0.1 } });
    await pass(0, 1);
    // Lurk quits in the middle of the wait, and it still does not work.
    await settingsStore.flush();
    expect(volume()).toBe(defaultSettings.player.volume);
    allowSaves(electron.folder);
    await settingsStore.flush();
    expect(volume()).toBe(0.1);
    expect(vi.getTimerCount()).toBe(0);

    // The same at the end of a Windows session.
    refuseSaves(electron.folder);
    libraryStore.unsubscribe('2');
    await pass(1500, 1);
    allowSaves(electron.folder);
    libraryStore.flushSync();
    expect(logins(stored())).toEqual(['anna']);
    expect(libraryStore.failing).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(announced).not.toHaveBeenCalled();
  });

  it.runIf(canRefuse)(
    'is not for the own filters: their tab hears it at once, and nothing stays to be saved',
    async () => {
      const { blocker, dataNotices } = await startWithFiles();
      refuseSaves(electron.folder);
      await expect(blocker.saveFilters('||neu.example^')).rejects.toThrow();
      allowSaves(electron.folder);
      await pass(retryMs);
      await blocker.flush();
      expect(vi.getTimerCount()).toBe(0);
      expect(dataNotices.take()).toEqual([]);
      expect(text('eigene-filter.txt')).toBe('||alt.example^');
      expect(blocker.state().user.text).toBe('||alt.example^');
    },
  );
});

describe('writes that meet', () => {
  it('come one after the other: the newest is in the file, and quitting waits for it', async () => {
    const { settingsStore, blocker } = await start();
    const steps: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.mocked(lurk.writeFile).mockImplementation(async (file, content) => {
      steps.push('begin');
      await held;
      fs.writeFileSync(file as string, content as string);
      steps.push('end');
    });
    settingsStore.update({ player: { volume: 0.05 } });
    await vi.waitFor(() => expect(steps).toEqual(['begin']));
    // Ten more while the first is being written: one at a time, and only the newest of them.
    for (let step = 1; step <= 10; step++) settingsStore.update({ player: { volume: step / 10 } });
    release();
    await settingsStore.flush();
    expect(normalizeSettings(JSON.parse(text('settings.json'))).player.volume).toBe(1);
    expect(steps).toEqual(['begin', 'end', 'begin', 'end']);

    const saved = Promise.all(['||a.example^', '||b.example^', '||c.example^'].map((own) => blocker.saveFilters(own)));
    await blocker.flush();
    expect(text('eigene-filter.txt')).toBe('||c.example^');
    await saved;
  });

  it('at the end of a Windows session: what is pending is written before it returns', async () => {
    put('library.json', fileText(library));
    const { libraryStore, settingsStore, blocker } = await start();
    libraryStore.unsubscribe('2');
    libraryStore.addWatchTime('1', 5);
    settingsStore.update({ player: { muted: true } });
    blocker.record({ kind: 'switch', channel: 'Gronkh' });
    libraryStore.flushSync();
    settingsStore.flushSync();
    blocker.flushSync();
    expect(logins(stored())).toEqual(['anna']);
    expect(stored().watchTime).toEqual({ '1': 305, '2': 45 });
    expect(text('settings.json')).toContain('"muted": true');
    expect(text('werbeblocker.json')).toContain('"adBreaks": 1');

    // Every window hears the end of the session: the second time there is nothing left to write.
    vi.mocked(lurk.writeFileSync).mockClear();
    libraryStore.flushSync();
    settingsStore.flushSync();
    blocker.flushSync();
    expect(lurk.writeFileSync).not.toHaveBeenCalled();
    await Promise.all([libraryStore.flush(), settingsStore.flush(), blocker.flush()]);
    expect(lurk.writeFile).not.toHaveBeenCalled();
    expect(files()).toEqual(['library.json', 'settings.json', 'werbeblocker.json']);
  });

  it('at the end of a Windows session: watch time alone, and what an earlier write could not save', async () => {
    put('library.json', fileText(library));
    const { libraryStore, settingsStore, blocker } = await start();
    libraryStore.addWatchTime('1', 5);
    libraryStore.flushSync();
    expect(stored().watchTime).toEqual({ '1': 305, '2': 45 });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.mocked(lurk.writeFile).mockRejectedValue(failure('ENOSPC'));
    libraryStore.unsubscribe('2');
    settingsStore.update({ player: { muted: true } });
    blocker.record({ kind: 'switch', channel: 'Gronkh' });
    vi.advanceTimersByTime(2000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(console.error).toHaveBeenCalledTimes(3));
    expect(files()).toEqual(['library.json']);
    libraryStore.flushSync();
    settingsStore.flushSync();
    blocker.flushSync();
    expect(logins(stored())).toEqual(['anna']);
    expect(text('settings.json')).toContain('"muted": true');
    expect(text('werbeblocker.json')).toContain('"adBreaks": 1');
  });

  it('at the end of a Windows session: a write still on its way does not put the older state back', async () => {
    const { settingsStore } = await start();
    let proceed = () => {};
    const held = new Promise<void>((resolve) => (proceed = resolve));
    vi.mocked(lurk.writeFile).mockImplementationOnce(async (file, content) => {
      await held;
      fs.writeFileSync(file as string, content as string);
    });
    settingsStore.update({ player: { volume: 0.1 } });
    await vi.waitFor(() => expect(lurk.writeFile).toHaveBeenCalled());
    settingsStore.update({ player: { volume: 0.2 } });
    settingsStore.flushSync();
    expect(text('settings.json')).toContain('"volume": 0.2');
    proceed();
    await settingsStore.flush();
    expect(text('settings.json')).toContain('"volume": 0.2');
    expect(files()).toEqual(['settings.json']);
    // Where the session goes on after all, so does the saving.
    settingsStore.update({ player: { volume: 0.3 } });
    await settingsStore.flush();
    expect(text('settings.json')).toContain('"volume": 0.3');
  });

  it('at the end of a Windows session: nor does a rename the system was already asked for', async () => {
    const { settingsStore } = await start();
    let proceed = () => {};
    const held = new Promise<void>((resolve) => (proceed = resolve));
    vi.mocked(lurk.rename).mockImplementationOnce(async (from, to) => {
      await held;
      fs.renameSync(from, to);
    });
    settingsStore.update({ player: { volume: 0.1 } });
    await vi.waitFor(() => expect(lurk.rename).toHaveBeenCalled());
    settingsStore.update({ player: { volume: 0.2 } });
    settingsStore.flushSync();
    expect(text('settings.json')).toContain('"volume": 0.2');
    proceed();
    await settingsStore.flush();
    expect(text('settings.json')).toContain('"volume": 0.2');
    expect(files()).toEqual(['settings.json']);
    // The newest state is in the file: nothing failed.
    expect(console.error).not.toHaveBeenCalled();
  });

  it('at the end of a Windows session: a file in use is tried three times, then once more behind it', async () => {
    put('library.json', fileText(library));
    const { libraryStore } = await start();
    const locked = (code: string) => () => {
      throw failure(code);
    };
    libraryStore.addWatchTime('1', 5);
    vi.mocked(lurk.renameSync).mockImplementationOnce(locked('EACCES')).mockImplementationOnce(locked('EBUSY'));
    libraryStore.flushSync();
    expect(stored().watchTime).toEqual({ '1': 305, '2': 45 });
    expect(console.error).not.toHaveBeenCalled();

    libraryStore.unsubscribe('2');
    vi.mocked(lurk.renameSync)
      .mockImplementationOnce(locked('EPERM'))
      .mockImplementationOnce(locked('EACCES'))
      .mockImplementationOnce(locked('EPERM'));
    libraryStore.flushSync();
    // The old file, and nothing half beside it.
    expect(files()).toEqual(['library.json']);
    expect(logins(stored())).toEqual(['anna', 'bert']);
    expect(console.error).toHaveBeenCalledTimes(1);
    // Nobody asks again (no flush): the change is saved as soon as the file is free.
    await vi.waitFor(() => expect(logins(stored())).toEqual(['anna']));
    expect(files()).toEqual(['library.json']);
  });

  it('at the end of a Windows session: a full disk does not stop the write on its way', async () => {
    const { settingsStore } = await start();
    let proceed = () => {};
    const held = new Promise<void>((resolve) => (proceed = resolve));
    const full = (file: unknown) => {
      fs.writeFileSync(file as string, '{"pri');
      throw failure('ENOSPC');
    };
    vi.mocked(lurk.writeFile)
      .mockImplementationOnce(async (file, content) => {
        await held;
        fs.writeFileSync(file as string, content as string);
      })
      .mockImplementation(async (file) => full(file));
    settingsStore.update({ player: { volume: 0.1 } });
    await vi.waitFor(() => expect(lurk.writeFile).toHaveBeenCalled());
    // The disk had room for the first change only.
    settingsStore.update({ player: { volume: 0.2 } });
    vi.mocked(lurk.writeFileSync).mockImplementationOnce(full);
    settingsStore.flushSync();
    expect(files()).toEqual([]);
    proceed();
    await settingsStore.flush();
    expect(text('settings.json')).toContain('"volume": 0.1');
    expect(files()).toEqual(['settings.json']);

    // Room again: the last change is still known.
    vi.mocked(lurk.writeFile).mockReset();
    await settingsStore.flush();
    expect(text('settings.json')).toContain('"volume": 0.2');
  });

  it('what a crash left of a write is not read, and goes once the file itself is whole', async () => {
    const whole = fileText(library);
    put('library.json', whole);
    put('library.json.tmp', '{"subscriptions": [');
    put('library.json.last.tmp', '{"hist');
    const { libraryStore } = await start();
    expect(libraryStore.get()).toEqual(library);
    expect(files()).toEqual(['library.json']);

    // Beside a broken file they stay until a write needs the name: one may be all there is of the library.
    put('library.json', whole.slice(0, 40));
    put('library.json.tmp', whole);
    expect((await start()).libraryStore.get().subscriptions).toEqual([]);
    expect(files()).toEqual([...kept('unlesbar'), 'library.json.tmp'].sort());
    expect(text('library.json.tmp')).toBe(whole);
    for (const name of files()) fs.rmSync(inFolder(name));

    // Without the file itself as well.
    put('library.json.tmp', '{"subscriptions": [');
    const next = await start();
    expect(next.libraryStore.get().subscriptions).toEqual([]);
    expect(files()).toEqual(['library.json.tmp']);
    next.libraryStore.subscribe([channel('1', 'anna')]);
    await next.libraryStore.flush();
    expect(files()).toEqual(['library.json']);
    expect(logins(stored())).toEqual(['anna']);
  });
});

describe('the names Lurk gives its copies', () => {
  it('are recognised, whichever file they are of', () => {
    expect(copyName('library', 'unlesbar', 1_766_000_000)).toBe('library-unlesbar-1766000000.json');
    expect(copyName('userFilters', 'sicherung', 1_766_000_000, 2)).toBe('eigene-filter-sicherung-1766000000-2.txt');
    for (const id of Object.keys(dataFileNames) as DataFileId[])
      for (const reason of ['unlesbar', 'sicherung'] as const)
        for (const number of [1, 2, 9, 10, 23]) {
          const name = copyName(id, reason, 1_766_000_000, number);
          for (const other of Object.keys(dataFileNames) as DataFileId[])
            expect(isCopyName(other, name), `${name} of ${other}`).toBe(other === id);
        }
  });

  it.each([
    'library.json',
    'library.json.tmp',
    'library.json.last.tmp',
    'library-unlesbar-1766000000.json.tmp',
    'library-unlesbar-1766000000.jso',
    'library-unlesbar-1766000000.json\n',
    'library-unlesbar-1766000000',
    'library-unlesbar-.json',
    'library-unlesbar.json',
    'library-.json',
    // What somebody writes by hand, or a file manager's own copy.
    'library-sicherung-2026.json',
    'library-sicherung-20261224.json',
    'library-sicherung-20261224101500.json',
    'library-sicherung-0766000000.json',
    'library-sicherung-1766000000 2.json',
    'library-sicherung-1766000000 Kopie.json',
    'library-sicherung-1766000000 - Kopie.json',
    'library-sicherung-1766000000 (copy).json',
    // Lurk counts from 2.
    'library-sicherung-1766000000-.json',
    'library-sicherung-1766000000-1.json',
    'library-sicherung-1766000000-02.json',
    'library-sicherung-1766000000-2-3.json',
    'library-kopie-1766000000.json',
    'Library-unlesbar-1766000000.json',
    'library-Unlesbar-1766000000.json',
    'library-unlesbar-1766000000.JSON',
    'meine-library-unlesbar-1766000000.json',
    'library-library-unlesbar-1766000000.json',
    'library-unlesbar-١٧٦٦٠٠٠٠٠٠.json',
    'settings-unlesbar-1766000000.json',
    'window-unlesbar-1766000000.json',
    '',
  ])('and no other: %j', (name) => {
    expect(isCopyName('library', name)).toBe(false);
  });
});

describe('"Verlauf löschen"', () => {
  const [old, second, saved] = [
    'library-unlesbar-1766000000.json',
    'library-unlesbar-1766000000-2.json',
    'library-sicherung-1766000500.json',
  ];
  const cleared = { ...library, history: [] };
  /** Readable, with an entry Lurk does not know: the first write copies it. */
  const damaged = fileText({ ...library, history: [...library.history, { id: 'x' }] });
  /** Holds the next write until `release` is called. */
  const holdWrite = () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.mocked(lurk.writeFile).mockImplementationOnce(async (file, content) => {
      await held;
      fs.writeFileSync(file as string, content as string);
    });
    return release;
  };

  it('deletes the copies of library.json too, once it is written, and nothing else', async () => {
    const others = [
      'eigene-filter-sicherung-1766000000.txt',
      'library-sicherung-20261224.json',
      'library-unlesbar-1766000000 Kopie.json',
      'settings-unlesbar-1766000000.json',
      'werbeblocker-unlesbar-1766000000.json',
      'window.json',
    ];
    for (const name of [old, second, saved, ...others]) put(name, name);
    put('library.json', fileText(library));
    const { libraryStore } = await start();
    const { names, count } = libraryStore.copies();
    expect(names).toEqual([saved, second, old]);
    expect(count).toBe(3);
    // Asking changes nothing.
    expect(files()).toEqual([...others, old, second, saved, 'library.json'].sort());

    const beforeRename: string[][] = [];
    vi.mocked(lurk.rename).mockImplementationOnce(async (from, to) => {
      beforeRename.push(files());
      fs.renameSync(from, to);
    });
    expect(await libraryStore.clearHistory(names)).toEqual({ written: true, left: [] });
    expect(beforeRename[0]).toEqual(expect.arrayContaining([old, second, saved]));
    expect(files()).toEqual([...others, 'library.json'].sort());
    for (const name of others) expect(text(name)).toBe(name);
    expect(stored()).toEqual(cleared);
    expect(libraryStore.get()).toEqual(cleared);
    expect(libraryStore.copies()).toEqual({ names: [], count: 0, listed: true });
  });

  it('without copies: written at once, and only once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    put('library.json', fileText(library));
    const { libraryStore } = await start();
    expect(libraryStore.copies()).toEqual({ names: [], count: 0, listed: true });
    expect(await libraryStore.clearHistory()).toEqual({ written: true, left: [] });
    expect(stored()).toEqual(cleared);
    vi.advanceTimersByTime(5000);
    await libraryStore.flush();
    expect(lurk.writeFile).toHaveBeenCalledOnce();
    expect(files()).toEqual(['library.json']);
  });

  it('takes no folder for a copy, also when one takes a copy’s place meanwhile', async () => {
    put('library.json', fileText(library));
    fs.mkdirSync(inFolder(old));
    put(path.join(old, 'inside'), 'the user’s');
    put(second, 'a copy');
    const { libraryStore } = await start();
    const { names } = libraryStore.copies();
    expect(names).toEqual([second]);
    // Replaced while the question was open.
    fs.rmSync(inFolder(second));
    fs.mkdirSync(inFolder(second));
    expect(await libraryStore.clearHistory(names)).toEqual({ written: true, left: [] });
    expect(fs.statSync(inFolder(second)).isDirectory()).toBe(true);
    expect(text(path.join(old, 'inside'))).toBe('the user’s');
  });

  it.runIf(hasLinks)('leaves a link alone and names it: broken, library.json was one', async () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'lurk-elsewhere-'));
    const target = path.join(elsewhere, 'mine.json');
    fs.writeFileSync(target, fileText(library).slice(0, -5));
    fs.symlinkSync(target, inFolder('library.json'));
    put(old, 'a copy');
    fs.symlinkSync(target, inFolder('settings-unlesbar-1766000000.json'));
    const { libraryStore } = await start();
    // The link was put aside, not what it leads to.
    libraryStore.get();
    const aside = kept('unlesbar').find((name) => name.startsWith('library-') && name !== old)!;
    expect(fs.readlinkSync(inFolder(aside))).toBe(target);
    // Nothing Lurk would delete, so the question does not count it.
    const { names, count } = libraryStore.copies();
    expect([names, count]).toEqual([[old], 1]);
    expect(await libraryStore.clearHistory(names)).toEqual({ written: true, left: [aside] });
    expect(files()).toEqual(['library.json', aside, 'settings-unlesbar-1766000000.json'].sort());
    expect(fs.readFileSync(target, 'utf8')).toBe(fileText(library).slice(0, -5));
    fs.rmSync(elsewhere, { recursive: true });
  });

  it('while library.json is blocked: nothing is written, no copy is touched', async () => {
    fs.mkdirSync(inFolder('library.json'));
    put(old, 'a copy');
    const { libraryStore } = await start();
    const { names, count } = libraryStore.copies();
    expect([names, count]).toEqual([[old], 1]);
    expect(await libraryStore.clearHistory(names)).toEqual({ written: false, left: [] });
    await libraryStore.flush();
    expect(files()).toEqual(['library.json', old].sort());
    expect(text(old)).toBe('a copy');
  });

  it('touches no copy when library.json cannot be written; the next try deletes them', async () => {
    put('library.json', fileText(library));
    put(old, 'a copy');
    const { libraryStore } = await start();
    const { names } = libraryStore.copies();
    vi.mocked(lurk.writeFile).mockRejectedValueOnce(failure('ENOSPC'));
    expect(await libraryStore.clearHistory(names)).toEqual({ written: false, left: [] });
    expect(files()).toEqual(['library.json', old].sort());
    expect(text('library.json')).toBe(fileText(library));
    expect(lurk.unlinkSync).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledOnce();

    // Lurk quits: the history goes, as with any change that could not be saved. The copies stay.
    await libraryStore.flush();
    expect(stored()).toEqual(cleared);
    expect(text(old)).toBe('a copy');
    expect(await libraryStore.clearHistory(libraryStore.copies().names)).toEqual({ written: true, left: [] });
    expect(files()).toEqual(['library.json']);
  });

  it('names a copy that cannot be deleted, and deletes the others', async () => {
    put('library.json', fileText(library));
    for (const name of [old, second, saved]) put(name, 'a copy');
    const { libraryStore } = await start();
    vi.mocked(lurk.unlinkSync).mockImplementation((file) => {
      if (path.basename(file as string) === second) throw failure('EPERM');
      fs.unlinkSync(file);
    });
    expect(await libraryStore.clearHistory(libraryStore.copies().names)).toEqual({ written: true, left: [second] });
    expect(files()).toEqual(['library.json', second].sort());
    expect(stored()).toEqual(cleared);
    expect(libraryStore.copies()).toEqual({ names: [second], count: 1, listed: true });
    // Another program lets go of it: the next try works, and a short hold is waited for.
    vi.mocked(lurk.unlinkSync).mockReset();
    vi.mocked(lurk.unlinkSync).mockImplementationOnce(() => {
      throw failure('EBUSY');
    });
    expect(await libraryStore.clearHistory(libraryStore.copies().names)).toEqual({ written: true, left: [] });
    expect(files()).toEqual(['library.json']);
  });

  it('is content with a copy that disappears meanwhile', async () => {
    put('library.json', fileText(library));
    for (const name of [old, saved]) put(name, 'a copy');
    const { libraryStore } = await start();
    const { names } = libraryStore.copies();
    fs.rmSync(inFolder(old));
    vi.mocked(lurk.unlinkSync).mockImplementationOnce((file) => {
      fs.unlinkSync(file);
      throw failure('ENOENT');
    });
    expect(await libraryStore.clearHistory(names)).toEqual({ written: true, left: [] });
    expect(files()).toEqual(['library.json']);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('counts and deletes the copy its own write has to make first', async () => {
    put('library.json', damaged);
    put(old, 'a copy');
    const { libraryStore } = await start();
    const { names, count } = libraryStore.copies();
    expect([names, count]).toEqual([[old], 2]);
    const written: string[] = [];
    vi.mocked(lurk.rename).mockImplementationOnce(async (from, to) => {
      written.push(text(kept('sicherung')[0]!));
      fs.renameSync(from, to);
    });
    expect(await libraryStore.clearHistory(names)).toEqual({ written: true, left: [] });
    // It was there as long as the write could fail.
    expect(written).toEqual([damaged]);
    expect(files()).toEqual(['library.json']);
    expect(stored()).toEqual(cleared);
  });

  it('keeps that copy when the write then fails', async () => {
    put('library.json', damaged);
    const { libraryStore } = await start();
    vi.mocked(lurk.rename).mockRejectedValueOnce(failure('EIO'));
    expect(await libraryStore.clearHistory(libraryStore.copies().names)).toEqual({ written: false, left: [] });
    expect(text('library.json')).toBe(damaged);
    expect(text(kept('sicherung')[0]!)).toBe(damaged);
    expect(libraryStore.copies()).toEqual({ names: kept('sicherung'), count: 1, listed: true });
  });

  it('counts it as one when another write makes it while the question is open', async () => {
    put('library.json', damaged);
    const { libraryStore } = await start();
    const { names, count } = libraryStore.copies();
    expect([names, count]).toEqual([[], 1]);
    libraryStore.unsubscribe('2');
    await libraryStore.flush();
    expect(kept('sicherung')).toHaveLength(1);
    expect(libraryStore.copies().count).toBe(1);
    expect(await libraryStore.clearHistory(names)).toEqual({ written: true, left: [] });
    expect(files()).toEqual(['library.json']);
    expect(stored()).toEqual({ ...cleared, subscriptions: [subscription('1', 'anna')] });
  });

  it('comes after a write on its way, which holds the history still', async () => {
    put('library.json', damaged);
    const { libraryStore } = await start();
    const release = holdWrite();
    libraryStore.unsubscribe('2');
    const flushing = libraryStore.flush();
    await vi.waitFor(() => expect(lurk.writeFile).toHaveBeenCalledOnce());
    const { names } = libraryStore.copies();
    expect(names).toEqual(kept('sicherung'));
    const clearing = libraryStore.clearHistory(names);
    release();
    expect(await clearing).toEqual({ written: true, left: [] });
    await flushing;
    expect(stored()).toEqual({ ...cleared, subscriptions: [subscription('1', 'anna')] });
    expect(files()).toEqual(['library.json']);
  });

  it('takes along what waited to be saved, and a change behind it does not make it a failure', async () => {
    put('library.json', fileText(library));
    put(old, 'a copy');
    const { libraryStore } = await start();
    const release = holdWrite();
    libraryStore.unsubscribe('2');
    const flushing = libraryStore.flush();
    await vi.waitFor(() => expect(lurk.writeFile).toHaveBeenCalledOnce());
    // Waits its 1.5 s when the history is deleted.
    libraryStore.saveProgress('11', 600, 3600);
    const clearing = libraryStore.clearHistory(libraryStore.copies().names);
    libraryStore.subscribe([channel('7', 'carla')]);
    const later = libraryStore.flush();
    release();
    expect(await clearing).toEqual({ written: true, left: [] });
    expect(files()).toEqual(['library.json']);
    await Promise.all([flushing, later]);
    expect(stored()).toMatchObject({ history: [], progress: { '10': 120.5, '11': 600 } });
    expect(logins(stored())).toEqual(['anna', 'carla']);
  });

  it('is not undone by an older save that had failed', async () => {
    put('library.json', fileText(library));
    const { libraryStore } = await start();
    vi.mocked(lurk.writeFile).mockRejectedValueOnce(failure('ENOSPC')).mockRejectedValueOnce(failure('ENOSPC'));
    libraryStore.unsubscribe('2');
    await libraryStore.flush();
    expect(text('library.json')).toBe(fileText(library));
    expect(await libraryStore.clearHistory()).toEqual({ written: true, left: [] });
    await libraryStore.flush();
    libraryStore.flushSync();
    expect(stored()).toEqual({ ...cleared, subscriptions: [subscription('1', 'anna')] });
  });

  it('also deletes what a crash left of an older write, and says when it cannot', async () => {
    const whole = fileText(library);
    // Beside a broken library.json both stay at the start: one may be all there is.
    put('library.json', whole.slice(0, 40));
    put('library.json.tmp', whole);
    put('library.json.last.tmp', whole);
    const { libraryStore } = await start();
    const { names, count } = libraryStore.copies();
    expect([names, count]).toEqual([kept('unlesbar'), 1]);
    vi.mocked(lurk.unlinkSync).mockImplementationOnce(() => {
      throw failure('EIO');
    });
    expect(await libraryStore.clearHistory(names)).toEqual({ written: true, left: ['library.json.last.tmp'] });
    expect(files()).toEqual(['library.json', 'library.json.last.tmp']);
    expect(await libraryStore.clearHistory()).toEqual({ written: true, left: [] });
    expect(files()).toEqual(['library.json']);
    expect(stored().history).toEqual([]);
  });

  it('is finished before Lurk quits, and at the end of a Windows session at least the history is gone', async () => {
    put('library.json', fileText(library));
    put(old, 'a copy');
    const { libraryStore } = await start();
    void libraryStore.clearHistory([old]);
    await libraryStore.flush();
    expect(files()).toEqual(['library.json']);
    expect(stored()).toEqual(cleared);

    put('library.json', fileText(library));
    put(old, 'a copy');
    const next = (await start()).libraryStore;
    next.get();
    const release = holdWrite();
    const clearing = next.clearHistory([old]);
    await vi.waitFor(() => expect(lurk.writeFile).toHaveBeenCalledTimes(2));
    next.flushSync();
    expect(stored()).toEqual(cleared);
    // Where the session goes on after all, the write on its way does not count as failed.
    release();
    expect(await clearing).toEqual({ written: true, left: [] });
    expect(files()).toEqual(['library.json']);
    expect(stored()).toEqual(cleared);
  });

  it('tells the windows once the history is empty, and again once the copies are gone', async () => {
    put('library.json', fileText(library));
    put(old, 'a copy');
    const { libraryStore } = await start();
    libraryStore.get();
    const heard: [number, number][] = [];
    libraryStore.onChange((state) => heard.push([state.history.length, libraryStore.copies().count]));
    await libraryStore.clearHistory([old]);
    expect(heard).toEqual([
      [0, 1],
      [0, 0],
    ]);
  });

  it('is the only one: every other deletion leaves the copies alone', async () => {
    put('library.json', fileText(library));
    put(old, 'a copy');
    const { libraryStore } = await start();
    for (const { id } of library.history) libraryStore.remove(id);
    libraryStore.clearProgress();
    libraryStore.resetWatchTime();
    libraryStore.removeAllSubscriptions();
    await libraryStore.flush();
    expect(stored()).toEqual({ subscriptions: [], history: [], progress: {}, watchTime: {} });
    expect(files()).toEqual(['library.json', old].sort());
  });

  it('works, and says that nobody knows of the copies, when the data folder cannot be listed', async () => {
    put('library.json', fileText(library));
    put(old, 'a copy');
    const { libraryStore } = await start();
    libraryStore.get();
    vi.mocked(lurk.readdirSync).mockImplementationOnce(() => {
      throw failure('EACCES');
    });
    const { names, ...rest } = libraryStore.copies();
    expect([names, rest]).toEqual([[], { count: 0, listed: false }]);
    expect(await libraryStore.clearHistory(names)).toEqual({ written: true, left: [] });
    // Not announced, so not deleted.
    expect(text(old)).toBe('a copy');
    expect(console.error).toHaveBeenCalledOnce();
  });
});

describe('"Im Finder zeigen"', () => {
  it('writes what is pending and shows library.json, also before anything was ever saved', async () => {
    const { libraryStore, showInFolder } = await start();
    await showInFolder({ kind: 'library' });
    expect(electron.showItemInFolder).toHaveBeenLastCalledWith(inFolder('library.json'));
    expect(stored()).toEqual({ subscriptions: [], history: [], progress: {}, watchTime: {} });
    libraryStore.subscribe([channel('1', 'anna')]);
    await showInFolder({ kind: 'library' });
    expect(logins(stored())).toEqual(['anna']);
    expect(electron.openPath).not.toHaveBeenCalled();
  });

  it('shows a blocked library.json without writing, and the folder when there is no file', async () => {
    fs.mkdirSync(inFolder('library.json'));
    const blocked = await start();
    await blocked.showInFolder({ kind: 'library' });
    expect(electron.showItemInFolder).toHaveBeenLastCalledWith(inFolder('library.json'));
    expect(files()).toEqual(['library.json']);

    fs.rmdirSync(inFolder('library.json'));
    electron.showItemInFolder.mockClear();
    const { showInFolder } = await start();
    vi.mocked(lurk.writeFile).mockRejectedValueOnce(failure('ENOSPC')).mockRejectedValueOnce(failure('ENOSPC'));
    await showInFolder({ kind: 'library' });
    expect(electron.showItemInFolder).not.toHaveBeenCalled();
    expect(electron.openPath).toHaveBeenLastCalledWith(electron.folder);
  });

  it('shows the file of the first notice, as long as Lurk runs', async () => {
    put('settings.json', 'broken');
    put('library.json', 'broken');
    fs.mkdirSync(inFolder('eigene-filter.txt'));
    const { libraryStore, settingsStore, blocker, dataNotices, showInFolder } = await start();
    settingsStore.get();
    libraryStore.get();
    blocker.load();
    // Blocked first: there this session's changes are lost too. Then the file that matters most.
    expect(dataNotices.take()).toEqual([
      { file: 'userFilters', kind: 'blocked' },
      { file: 'library', kind: 'setAside' },
      { file: 'settings', kind: 'setAside' },
    ]);
    expect(dataNotices.take()).toEqual([]);
    await showInFolder({ kind: 'notice' });
    expect(electron.showItemInFolder).toHaveBeenLastCalledWith(inFolder('eigene-filter.txt'));

    fs.rmdirSync(inFolder('eigene-filter.txt'));
    await showInFolder({ kind: 'notice' });
    expect(electron.openPath).toHaveBeenLastCalledWith(electron.folder);
  });

  it('shows the folder once "Verlauf löschen" has deleted the file of the notice', async () => {
    put('library.json', 'broken');
    const { libraryStore, showInFolder } = await start();
    await libraryStore.clearHistory(libraryStore.copies().names);
    expect(files()).toEqual(['library.json']);
    await showInFolder({ kind: 'notice' });
    expect(electron.showItemInFolder).not.toHaveBeenCalled();
    expect(electron.openPath.mock.calls).toEqual([[electron.folder]]);
  });

  it('takes no path from a page', () => {
    expect(parseFolderTarget({ kind: 'library' })).toEqual({ kind: 'library' });
    expect(parseFolderTarget({ kind: 'notice', path: '/etc/passwd' })).toEqual({ kind: 'notice' });
    for (const value of [undefined, null, 'library', ['library'], {}, { kind: '/etc' }, { kind: ['library'] }])
      expect(parseFolderTarget(value), JSON.stringify(value)).toBeNull();
  });
});

describe('what a write would lose', () => {
  it('counts only what the file held', () => {
    expect(wouldLose({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(wouldLose({ a: 1, b: 2 }, { a: 1 })).toBe(true);
    expect(wouldLose({ a: 'Gronkh' }, { a: 'gronkh' })).toBe(false);
    expect(wouldLose({ a: 'x' }, { a: 'y' })).toBe(true);
    expect(wouldLose({ a: 1 }, { a: '1' })).toBe(true);
    expect(wouldLose({ a: false }, {})).toBe(true);
    // Nothing in it, nothing lost.
    expect(wouldLose({ a: null, b: '', c: [], d: {}, e: [null, {}] }, {})).toBe(false);
    expect(wouldLose({ a: { b: [0] } }, {})).toBe(true);
    // Names every object has, and one only JSON can make.
    expect(wouldLose(JSON.parse('{"toString": 1}'), {})).toBe(true);
    expect(wouldLose(JSON.parse('{"__proto__": {"a": 1}}'), {})).toBe(true);
  });

  it('compares the entries of a list by id, in any order', () => {
    const list = [
      { id: '1', name: 'a' },
      { id: '2', name: 'b' },
    ];
    expect(wouldLose(list, [...list].reverse())).toBe(false);
    expect(wouldLose([...list, list[0]], list)).toBe(false);
    expect(wouldLose([...list, { id: '1', name: 'c' }], list)).toBe(true);
    expect(wouldLose([...list, 'x'], list)).toBe(true);
    expect(wouldLose(['x', 'y'], ['y', 'x'])).toBe(false);
  });

  it('is nothing for the files Lurk writes, defaults and missing fields', () => {
    const loses = (value: unknown) => readLibrary(JSON.stringify(value))?.loses;
    expect(loses(library)).toBe(false);
    expect(loses({})).toBe(false);
    expect(loses({ subscriptions: null })).toBe(false);
    // Sorted by name, the login in small letters, the name and the time filled in.
    expect(loses({ subscriptions: [{ id: '2', login: 'Bert' }, subscription('1', 'anna')] })).toBe(false);
    expect(readSettings('{}')).toEqual({ value: defaultSettings, loses: false });
    expect(readSettings(JSON.stringify(defaultSettings))?.loses).toBe(false);
    expect(readSettings('{"player": {"volume": 0.3}}')?.loses).toBe(false);
    expect(readSettings('{"appearance": {"accent": "#a0b1c2"}}')?.loses).toBe(false);
    expect(readTotals('{"adBreaks": 3}')).toEqual({ value: { ...emptyTotals, adBreaks: 3 }, loses: false });
    expect(readUserFilters('')).toEqual({ value: '', loses: false });
  });

  it('is nothing for watch time Lurk itself collected over its limit', () => {
    const watchTime = Object.fromEntries(
      Array.from({ length: watchTimeLimit + 1 }, (_, index) => [`${index}`, index + 1]),
    );
    const content = readLibrary(JSON.stringify({ watchTime }));
    expect(content?.loses).toBe(false);
    expect(Object.keys(content!.value.watchTime)).toHaveLength(watchTimeLimit);
    expect(readLibrary(JSON.stringify({ watchTime: { ...watchTime, 'kick:7': 5 } }))?.loses).toBe(true);
  });

  it('is something for every entry that falls out, and for parts Lurk does not know', () => {
    const loses = (value: unknown) => readLibrary(JSON.stringify(value))?.loses;
    expect(loses({ ...library, version: 2 })).toBe(true);
    expect(loses({ ...library, searchHistory: ['zelda'] })).toBe(true);
    expect(loses({ ...library, subscriptions: [...library.subscriptions, { id: 'yt:UC1', login: 'dora' }] })).toBe(
      true,
    );
    expect(loses({ ...library, history: [...library.history, 'junk'] })).toBe(true);
    expect(loses({ ...library, progress: { '10': 120.5, abc: 5 } })).toBe(true);
    expect(loses({ ...library, watchTime: { 'kick:7': 5 } })).toBe(true);
    // The macOS app's library (its history names the target in another way).
    expect(
      loses({ version: 1, subscriptions: [{ ...subscription('1', 'anna'), provider: 'twitch' }], searchHistory: [] }),
    ).toBe(true);
    expect(loses({ history: [{ ...view('10'), target: { live: { login: 'anna' } } }] })).toBe(true);
    expect(readSettings('{"player": {"volume": "loud"}}')?.loses).toBe(true);
    expect(readSettings('{"privacy": 5}')?.loses).toBe(true);
    expect(readSettings('{"taste": {"on": true}}')?.loses).toBe(true);
  });
});

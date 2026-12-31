// What the main process asks before it deletes something, and what it tells afterwards: the handlers as
// ipc.ts registers them, with real files in a folder of their own and the system's dialogs answered here.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MessageBoxOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import de from '../locales/de/menu.json' with { type: 'json' };
import en from '../locales/en/menu.json' with { type: 'json' };
import { Channel } from '../src/shared/ipc';
import { allowSaves, canRefuse, refuseSaves } from './refusals';

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const electron = vi.hoisted(() => ({
  folder: '',
  language: 'de-DE',
  handlers: new Map<string, Handler>(),
  /** What Lurk asked and told, and the answers to come: 0 is the button that does it. */
  shown: [] as MessageBoxOptions[],
  answer: (): number | Promise<number> => 0,
  /** The file dialogs opened; each is cancelled once `answer` says so. */
  fileDialogs: 0,
  /** How often Chromium's cache was emptied. */
  cacheCleared: 0,
}));
vi.mock('electron', () => ({
  app: {
    getPath: () => electron.folder,
    getPreferredSystemLanguages: () => [electron.language],
    isPackaged: true,
  },
  BrowserWindow: { fromWebContents: (sender: { window: unknown }) => sender.window },
  dialog: {
    showOpenDialog: async () => {
      electron.fileDialogs++;
      await electron.answer();
      return { canceled: true, filePaths: [] };
    },
    showSaveDialog: async () => {
      electron.fileDialogs++;
      await electron.answer();
      return { canceled: true };
    },
    showMessageBox: async (...args: unknown[]) => {
      electron.shown.push(args.at(-1) as MessageBoxOptions);
      return { response: await electron.answer(), checkboxChecked: false };
    },
  },
  session: { defaultSession: { clearCache: async () => void electron.cacheCleared++ } },
  ipcMain: { handle: (channel: string, handler: Handler) => electron.handlers.set(channel, handler) },
}));
vi.mock('../src/main/security', () => ({ isTrustedSender: () => true, openExternal: () => undefined }));

const inFolder = (name: string) => path.join(electron.folder, name);
const files = () => readdirSync(electron.folder).sort();
const [first, second] = ['library-unlesbar-1766000000.json', 'library-sicherung-1766000500.json'];
const view = {
  target: { kind: 'vod', id: '10' },
  channelLogin: 'gronkh',
  channelName: 'Gronkh',
  title: 'Ein Titel',
  gameName: null,
  thumbnailURL: null,
  duration: 3600,
  id: 'view-10',
  watchedAt: '2026-11-24T10:00:00.000Z',
};
const library = { subscriptions: [], history: [view], progress: { '10': 120 }, watchTime: {} };
const historyOnDisk = () => (JSON.parse(readFileSync(inFolder('library.json'), 'utf8')) as typeof library).history;

/** Lurk starts; calls go to its handlers as from a page in `window`. */
async function start() {
  vi.resetModules();
  electron.handlers.clear();
  const { registerIpc } = await import('../src/main/ipc');
  registerIpc();
  const { libraryStore } = await import('../src/main/libraryStore');
  const { settingsStore } = await import('../src/main/settingsStore');
  const { blocker } = await import('../src/main/blocker');
  const call = (channel: Channel, window: unknown = null) => electron.handlers.get(channel)!({ sender: { window } });
  return { libraryStore, settingsStore, blocker, call };
}

beforeEach(() => {
  electron.folder = mkdtempSync(path.join(os.tmpdir(), 'lurk-questions-'));
  electron.shown = [];
  electron.answer = () => 0;
  electron.fileDialogs = 0;
  electron.cacheCleared = 0;
  writeFileSync(inFolder('library.json'), JSON.stringify(library));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  allowSaves(electron.folder);
  rmSync(electron.folder, { recursive: true, force: true });
});

describe.each([
  ['de-DE', de],
  ['en-US', en],
] as const)('"Verlauf löschen" in %s', (language, text) => {
  const unsaved = text.unsaved.replace('{{file}}', 'library.json');
  beforeEach(() => {
    electron.language = language;
  });

  it('asks as ever without copies', async () => {
    const { call } = await start();
    expect(await call(Channel.dataState)).toMatchObject({ libraryCopies: false });
    expect(await call(Channel.libraryClearHistory)).toBe(true);
    expect(electron.shown).toEqual([
      {
        type: 'warning',
        message: text.clearHistoryTitle,
        detail: text.clearHistoryDetail,
        buttons: [text.clearHistoryConfirm, text.cancel],
        defaultId: 1,
        cancelId: 1,
      },
    ]);
    expect(historyOnDisk()).toEqual([]);
    expect(electron.cacheCleared).toBe(1);
  });

  it('says how many copies go too: none when it is cancelled, all when it is confirmed', async () => {
    const { call } = await start();
    writeFileSync(inFolder(first), 'a copy');
    electron.answer = () => 1;
    expect(await call(Channel.libraryClearHistory)).toBe(false);
    writeFileSync(inFolder(second), 'a copy');
    expect(await call(Channel.libraryClearHistory)).toBe(false);
    expect(electron.shown.map(({ message, detail }) => [message, detail])).toEqual([
      [text.clearHistoryTitle, `${text.clearHistoryCopies_one} ${text.clearHistoryDetail}`],
      [text.clearHistoryTitle, `${text.clearHistoryCopies_other.replace('{{count}}', '2')} ${text.clearHistoryDetail}`],
    ]);
    expect(files()).toEqual(['library.json', first, second].sort());
    expect(historyOnDisk()).toHaveLength(1);
    expect(electron.cacheCleared).toBe(0);
    expect(await call(Channel.dataState)).toMatchObject({ libraryCopies: true });

    electron.answer = () => 0;
    expect(await call(Channel.libraryClearHistory)).toBe(true);
    expect(files()).toEqual(['library.json']);
    expect(historyOnDisk()).toEqual([]);
    expect(await call(Channel.dataState)).toMatchObject({ libraryCopies: false });
    // Three questions, and no message that claims anything.
    expect(electron.shown).toHaveLength(3);
  });

  it('says what is left when library.json cannot be written, and empties the cache all the same', async () => {
    // A folder where the write needs its temporary file: no system writes over it.
    mkdirSync(inFolder('library.json.tmp'));
    writeFileSync(path.join(inFolder('library.json.tmp'), 'inside'), '');
    const { call, libraryStore } = await start();
    expect(await call(Channel.libraryClearHistory)).toBe(false);
    writeFileSync(inFolder(first), 'a copy');
    expect(await call(Channel.libraryClearHistory)).toBe(false);
    expect(electron.shown.filter(({ buttons }) => buttons?.length === 1)).toEqual([
      {
        type: 'warning',
        message: text.clearHistoryUnsavedTitle,
        detail: unsaved,
        buttons: ['OK'],
      },
      {
        type: 'warning',
        message: text.clearHistoryUnsavedTitle,
        detail: `${unsaved} ${text.clearHistoryCopiesStay}`,
        buttons: ['OK'],
      },
    ]);
    expect(historyOnDisk()).toHaveLength(1);
    expect(existsSync(inFolder(first))).toBe(true);
    expect(electron.cacheCleared).toBe(2);
    // As the message says: tried again when Lurk quits.
    rmSync(inFolder('library.json.tmp'), { recursive: true });
    await libraryStore.flush();
    expect(historyOnDisk()).toEqual([]);
  });

  it('names the copy that could not be deleted', async () => {
    writeFileSync(inFolder(first), 'a copy');
    const { call, libraryStore } = await start();
    vi.spyOn(libraryStore, 'clearHistory').mockResolvedValueOnce({ written: true, left: [first] });
    expect(await call(Channel.libraryClearHistory)).toBe(false);
    expect(electron.shown.at(-1)).toEqual({
      type: 'warning',
      message: text.clearHistoryCopiesLeftTitle,
      detail: text.clearHistoryCopiesLeft.replace('{{files}}', first),
      buttons: ['OK'],
    });
  });

  // On Windows only an administrator may make a link.
  it.runIf(process.platform !== 'win32')('names a link under the name of a copy, which it leaves alone', async () => {
    writeFileSync(inFolder('elsewhere.json'), 'the old history');
    symlinkSync(inFolder('elsewhere.json'), inFolder(first));
    const { call } = await start();
    expect(await call(Channel.dataState)).toMatchObject({ libraryCopies: false });
    expect(await call(Channel.libraryClearHistory)).toBe(false);
    expect(historyOnDisk()).toEqual([]);
    expect(electron.shown.map(({ message, detail }) => [message, detail])).toEqual([
      [text.clearHistoryTitle, text.clearHistoryDetail],
      [text.clearHistoryCopiesLeftTitle, text.clearHistoryCopiesLeft.replace('{{files}}', first)],
    ]);
    expect(readFileSync(inFolder(first), 'utf8')).toBe('the old history');
  });

  it('claims nothing when the data folder cannot be listed: old copies may still lie there', async () => {
    const { call, libraryStore } = await start();
    const unlisted = { names: [], count: 0, listed: false };
    vi.spyOn(libraryStore, 'copies').mockReturnValue(unlisted);
    expect(await call(Channel.libraryClearHistory)).toBe(false);
    expect(historyOnDisk()).toEqual([]);
    // Nothing is known before the question, so it says nothing of copies.
    expect(electron.shown.map(({ message, detail }) => [message, detail])).toEqual([
      [text.clearHistoryTitle, text.clearHistoryDetail],
      [text.clearHistoryCopiesUnknownTitle, text.clearHistoryCopiesUnknown],
    ]);
    expect(electron.shown.at(-1)).toMatchObject({ type: 'warning', buttons: ['OK'] });

    // Nor could it be written: that is the message, and a copy may lie there all the same.
    vi.spyOn(libraryStore, 'clearHistory').mockResolvedValueOnce({ written: false, left: [] });
    expect(await call(Channel.libraryClearHistory)).toBe(false);
    expect(electron.shown.at(-1)).toMatchObject({
      message: text.clearHistoryUnsavedTitle,
      detail: `${unsaved} ${text.clearHistoryCopiesStay}`,
    });
  });

  it('is refused while library.json cannot be read', async () => {
    rmSync(inFolder('library.json'));
    mkdirSync(inFolder('library.json'));
    writeFileSync(inFolder(first), 'a copy');
    const { call } = await start();
    expect(await call(Channel.libraryClearHistory)).toBe(false);
    expect(electron.shown.map(({ message }) => message)).toEqual([text.libraryBlockedTitle]);
    expect(electron.cacheCleared).toBe(0);
    expect(files()).toEqual(['library.json', first].sort());
  });
});

// An import tells a result of its own: tests/subscriptionFiles.test.ts and tests/followsImport.test.ts.
describe.runIf(canRefuse).each([
  ['de-DE', de],
  ['en-US', en],
] as const)('a deletion or a reset that cannot be saved, in %s', (language, text) => {
  const subscription = { id: '1', login: 'anna', displayName: 'Anna', profileImageURL: null, addedAt: view.watchedAt };
  const full = { ...library, subscriptions: [subscription], watchTime: { '1': 300 } };
  const onDisk = (name: string) => JSON.parse(readFileSync(inFolder(name), 'utf8')) as typeof full;
  const told = () => electron.shown.filter(({ buttons }) => buttons?.length === 1);
  const message = (title: string, detail: string) => ({ type: 'warning', message: title, detail, buttons: ['OK'] });
  const unsaved = (file: string) => message(text.unsavedTitle, text.unsaved.replace('{{file}}', file));
  const refused = message(text.libraryUnsavedTitle, text.libraryUnsavedDetail);

  beforeEach(() => {
    electron.language = language;
    writeFileSync(inFolder('library.json'), JSON.stringify(full));
    writeFileSync(inFolder('settings.json'), JSON.stringify({ appearance: { mode: 'light' } }));
    writeFileSync(inFolder('werbeblocker.json'), JSON.stringify({ adBreaks: 3 }));
  });

  it.each([
    [Channel.unsubscribeAll, 'library.json', (file: typeof full) => file.subscriptions, []],
    [Channel.libraryClearProgress, 'library.json', (file: typeof full) => file.progress, {}],
    [Channel.libraryResetWatchTime, 'library.json', (file: typeof full) => file.watchTime, {}],
    [
      Channel.settingsReset,
      'settings.json',
      (file: object) => (file as { appearance: object }).appearance,
      { mode: 'dark' },
    ],
    [Channel.blockerReset, 'werbeblocker.json', (file: object) => (file as { adBreaks: number }).adBreaks, 0],
  ] as const)(
    '%s: says so at once instead of claiming it, and it is saved later',
    async (channel, file, part, after) => {
      const { call, libraryStore, settingsStore, blocker } = await start();
      libraryStore.get();
      const before = readFileSync(inFolder(file));
      refuseSaves(electron.folder);
      expect(await call(channel)).not.toBe(true);
      expect(told()).toEqual([unsaved(file)]);
      expect(readFileSync(inFolder(file)).equals(before)).toBe(true);

      // As the message says: with the next change or, as here, when Lurk quits.
      allowSaves(electron.folder);
      await Promise.all([libraryStore.flush(), settingsStore.flush(), blocker.flush()]);
      if (typeof after === 'object') expect(part(onDisk(file) as never)).toMatchObject(after);
      else expect(part(onDisk(file) as never)).toBe(after);
      expect(told()).toHaveLength(1);
    },
  );

  it('while the last save failed, an import, a deletion or a reset in the library changes nothing', async () => {
    const { call, libraryStore } = await start();
    refuseSaves(electron.folder);
    libraryStore.saveProgress('11', 600, 3600);
    await libraryStore.flush();
    expect(libraryStore.failing).toBe(true);
    const state = libraryStore.get();
    const actions = [
      Channel.subscriptionsImport,
      Channel.subscriptionsImportTwitch,
      Channel.unsubscribeAll,
      Channel.libraryClearProgress,
      Channel.libraryResetWatchTime,
    ];
    for (const channel of actions) expect(await call(channel), channel).not.toBe(true);
    expect(electron.shown).toEqual(actions.map(() => refused));
    expect(electron.fileDialogs).toBe(0);
    expect(libraryStore.get()).toBe(state);

    // The disk is back: the first of them notices, without another change or a new start.
    allowSaves(electron.folder);
    electron.shown = [];
    expect(await call(Channel.unsubscribeAll)).toBe(true);
    expect(told()).toEqual([]);
    expect(onDisk('library.json')).toMatchObject({ subscriptions: [], progress: { '10': 120, '11': 600 } });
  });

  it('while the last save failed, "Verlauf löschen" still empties the cache, and says what is left', async () => {
    const { call, libraryStore } = await start();
    refuseSaves(electron.folder);
    libraryStore.saveProgress('11', 600, 3600);
    await libraryStore.flush();
    expect(await call(Channel.libraryClearHistory)).toBe(false);
    expect(told()).toEqual([message(text.clearHistoryUnsavedTitle, text.unsaved.replace('{{file}}', 'library.json'))]);
    expect(electron.cacheCleared).toBe(1);
    expect(libraryStore.get().history).toEqual([]);
    expect(historyOnDisk()).toHaveLength(1);
    allowSaves(electron.folder);
    await libraryStore.flush();
    expect(historyOnDisk()).toEqual([]);
  });

  it('says nothing of it for a file Lurk does not write in this session: the start has said that', async () => {
    rmSync(inFolder('settings.json'));
    mkdirSync(inFolder('settings.json'));
    const { call } = await start();
    expect(await call(Channel.settingsReset)).toBe(true);
    expect(told()).toEqual([]);
  });
});

describe('a second click while the question or the file dialog is still open', () => {
  const window = () => ({ isDestroyed: () => false });
  const asked = () => electron.shown.length + electron.fileDialogs;
  beforeEach(() => {
    const subscription = {
      id: '1',
      login: 'anna',
      displayName: 'Anna',
      profileImageURL: null,
      addedAt: view.watchedAt,
    };
    writeFileSync(inFolder('library.json'), JSON.stringify({ ...library, subscriptions: [subscription] }));
  });

  it.each([
    Channel.settingsReset,
    Channel.unsubscribeAll,
    Channel.blockerReset,
    Channel.libraryClearHistory,
    Channel.libraryResetWatchTime,
    Channel.subscriptionsImport,
    Channel.subscriptionsExport,
  ])('%s: opens no second one in that window, and works again afterwards', async (channel) => {
    const { call } = await start();
    const [main, settings] = [window(), window()];
    let answer: (response: number) => void = () => {};
    electron.answer = () => new Promise((resolve) => (answer = resolve));
    const first = call(channel, main);
    await vi.waitFor(() => expect(asked()).toBe(1));
    expect(await call(channel, main)).toBe(false);
    expect(asked()).toBe(1);
    // Another window's click is another question.
    const answerFirst = answer;
    const other = call(channel, settings);
    await vi.waitFor(() => expect(asked()).toBe(2));
    answer(1);
    answerFirst(1);
    await Promise.all([first, other]);

    // Cancelled: the next click asks again. So it does after a dialog that failed.
    electron.answer = () => Promise.reject(new Error('Object has been destroyed'));
    await expect(call(channel, main)).rejects.toThrow('destroyed');
    electron.answer = () => 1;
    await call(channel, main);
    expect(asked()).toBe(4);
  });

  // Nothing is open yet then: Lurk first tries to save once more.
  it
    .runIf(canRefuse)
    .each([
      Channel.unsubscribeAll,
      Channel.subscriptionsImport,
      Channel.subscriptionsImportTwitch,
      Channel.libraryClearProgress,
      Channel.libraryResetWatchTime,
    ])('%s: before the message that nothing can be saved, it brings no second one', async (channel) => {
    electron.language = 'en-US';
    const { call, libraryStore } = await start();
    refuseSaves(electron.folder);
    libraryStore.saveProgress('11', 600, 3600);
    await libraryStore.flush();
    const [main, settings] = [window(), window()];
    const twice = () => Promise.all([call(channel, main), call(channel, main)]);
    await twice();
    expect(electron.shown.map(({ message }) => message)).toEqual([en.libraryUnsavedTitle]);
    // Once it is closed, a click gets its answer again, and so does another window's.
    await Promise.all([twice(), call(channel, settings)]);
    expect(electron.shown).toHaveLength(3);
  });

  it('holds back only the same action', async () => {
    const { call } = await start();
    const main = window();
    electron.answer = () => new Promise(() => {});
    void call(Channel.libraryClearHistory, main);
    void call(Channel.blockerReset, main);
    await vi.waitFor(() => expect(asked()).toBe(2));
  });
});

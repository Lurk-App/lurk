// What an import makes of its file: the broken library.json Lurk itself set aside is no text list. And
// the import of a text list waits for Twitch, and the window it was started from can be closed
// meanwhile: what it tells must not hang on that window.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow, MessageBoxOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import menu from '../locales/en/menu.json' with { type: 'json' };
import type { ChannelRef } from '../src/shared/models';
import { allowSaves, canRefuse, refuseSaves } from './refusals';

const electron = vi.hoisted(() => ({ folder: '', file: '', messages: [] as unknown[][] }));
const windows = vi.hoisted(() => ({ main: null as BrowserWindow | null }));
const twitch = vi.hoisted(() => ({ channelsByLogin: vi.fn<(logins: string[]) => Promise<unknown[]>>() }));
vi.mock('electron', () => ({
  app: { getPath: () => electron.folder, getPreferredSystemLanguages: () => ['en-US'], isPackaged: true },
  dialog: {
    showOpenDialog: async () => ({ canceled: false, filePaths: [electron.file] }),
    showMessageBox: async (...args: unknown[]) => {
      // As Electron does with a window that is gone.
      if ((args[0] as Partial<BrowserWindow>).isDestroyed?.()) throw new TypeError('Object has been destroyed');
      electron.messages.push(args);
      return { response: 0, checkboxChecked: false };
    },
  },
}));
vi.mock('../src/main/twitch', () => twitch);
vi.mock('../src/main/windows', () => ({ getMainWindow: () => windows.main }));
vi.mock('../src/main/liveMonitor', () => ({ liveMonitor: { refresh: vi.fn() } }));

const anna: ChannelRef = { id: '1', login: 'anna', displayName: 'Anna', profileImageURL: null };

const details = () => electron.messages.map((args) => (args.at(-1) as MessageBoxOptions).detail);

beforeEach(() => {
  vi.resetModules();
  windows.main = null;
  electron.messages = [];
  electron.folder = mkdtempSync(path.join(os.tmpdir(), 'lurk-import-'));
  twitch.channelsByLogin.mockReset();
});
afterEach(() => {
  allowSaves(electron.folder);
  rmSync(electron.folder, { recursive: true, force: true });
});

describe('the import of the library.json that was set aside', () => {
  it('fails and says so: no word of it is taken for a channel', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const library = JSON.stringify({
      subscriptions: [{ ...anna, addedAt: '2026-11-24T10:00:00.000Z' }],
      history: [{ channelLogin: 'papaplatte', title: 'Heute spielen wir Shooter mit Freunden' }],
    });
    writeFileSync(path.join(electron.folder, 'library.json'), library.slice(0, -5));
    const { importSubscriptions } = await import('../src/main/subscriptionFiles');
    const { libraryStore } = await import('../src/main/libraryStore');
    expect(libraryStore.get().subscriptions).toEqual([]);
    const [aside] = readdirSync(electron.folder);
    expect(aside).toMatch(/^library-unlesbar-\d+\.json$/);
    // Twitch would know a channel of every name.
    twitch.channelsByLogin.mockImplementation(async (logins) =>
      logins.map((login, index) => ({ ...anna, id: String(index + 1), login })),
    );
    electron.file = path.join(electron.folder, aside!);
    await importSubscriptions(null);
    expect(twitch.channelsByLogin).not.toHaveBeenCalled();
    expect(libraryStore.get().subscriptions).toEqual([]);
    expect(details()).toEqual([menu.importFailed]);
    // It stays as it is, to be mended by hand.
    expect(readFileSync(electron.file, 'utf8')).toBe(library.slice(0, -5));
    warn.mockRestore();
  });
});

describe.runIf(canRefuse)('an import that cannot be saved', () => {
  it('claims nothing, keeps the channels for the session, and saves them when Lurk quits', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const library = path.join(electron.folder, 'library.json');
    const before = JSON.stringify({ subscriptions: [{ ...anna, addedAt: '2026-11-24T10:00:00.000Z' }] });
    writeFileSync(library, before);
    electron.file = path.join(electron.folder, 'list.json');
    writeFileSync(electron.file, JSON.stringify({ subscriptions: [anna, { ...anna, id: '2', login: 'bert' }] }));
    twitch.channelsByLogin.mockResolvedValue([]);
    const { importSubscriptions } = await import('../src/main/subscriptionFiles');
    const { libraryStore } = await import('../src/main/libraryStore');
    libraryStore.get();
    refuseSaves(electron.folder);
    await importSubscriptions(null);
    expect(details()).toEqual([menu.unsaved.replace('{{file}}', 'library.json')]);
    expect(electron.messages[0]!.at(-1)).toMatchObject({ type: 'warning', message: menu.unsavedTitle });
    expect(libraryStore.get().subscriptions.map(({ login }) => login)).toEqual(['anna', 'bert']);
    expect(readFileSync(library, 'utf8')).toBe(before);

    // Nothing new in the file: nothing had to be saved, and nothing is said of it.
    await importSubscriptions(null);
    expect(details().at(-1)).toBe(menu.importNone);

    allowSaves(electron.folder);
    await libraryStore.flush();
    expect((JSON.parse(readFileSync(library, 'utf8')) as { subscriptions: ChannelRef[] }).subscriptions).toHaveLength(
      2,
    );
    vi.mocked(console.error).mockRestore();
  });
});

describe('an import from a window that is closed meanwhile', () => {
  let destroyed: boolean;
  const owner = { isDestroyed: () => destroyed } as BrowserWindow;

  beforeEach(() => {
    destroyed = false;
    electron.file = path.join(electron.folder, 'list.txt');
    writeFileSync(electron.file, 'anna\n');
  });

  async function importList() {
    const { importSubscriptions } = await import('../src/main/subscriptionFiles');
    const { libraryStore } = await import('../src/main/libraryStore');
    await importSubscriptions(owner);
    const logins = libraryStore.get().subscriptions.map((entry) => entry.login);
    await libraryStore.flush();
    return logins;
  }

  it('tells the result over the window while that is open, not over the main window', async () => {
    windows.main = { isDestroyed: () => false } as BrowserWindow;
    twitch.channelsByLogin.mockResolvedValueOnce([anna]);
    expect(await importList()).toEqual(['anna']);
    expect(electron.messages).toHaveLength(1);
    expect(electron.messages[0]![0]).toBe(owner);
    expect(details()).toEqual([menu.importDoneOne]);
  });

  it('tells it over the main window when its own was closed and that one is still there', async () => {
    const main = { isDestroyed: () => false } as BrowserWindow;
    windows.main = main;
    twitch.channelsByLogin.mockImplementationOnce(async () => {
      destroyed = true;
      return [anna];
    });
    expect(await importList()).toEqual(['anna']);
    expect(electron.messages).toHaveLength(1);
    expect(electron.messages[0]![0]).toBe(main);
    expect(details()).toEqual([menu.importDoneOne]);
  });

  it('tells it without any window when both were closed, success and failure alike', async () => {
    windows.main = { isDestroyed: () => destroyed } as BrowserWindow;
    twitch.channelsByLogin.mockImplementationOnce(async () => {
      destroyed = true;
      return [anna];
    });
    expect(await importList()).toEqual(['anna']);
    twitch.channelsByLogin.mockRejectedValueOnce(new Error('timeout'));
    await importList();
    expect(electron.messages.map((args) => args.length)).toEqual([1, 1]);
    expect(details()).toEqual([menu.importDoneOne, menu.importFailed]);
  });
});

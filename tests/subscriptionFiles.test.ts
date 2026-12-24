// The import of a text list waits for Twitch, and the window it was started from can be closed
// meanwhile: what it tells must not hang on that window.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow, MessageBoxOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import menu from '../locales/en/menu.json' with { type: 'json' };
import type { ChannelRef } from '../src/shared/models';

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

describe('an import from a window that is closed meanwhile', () => {
  let destroyed: boolean;
  const owner = { isDestroyed: () => destroyed } as BrowserWindow;
  const details = () => electron.messages.map((args) => (args.at(-1) as MessageBoxOptions).detail);

  beforeEach(() => {
    vi.resetModules();
    destroyed = false;
    windows.main = null;
    electron.messages = [];
    electron.folder = mkdtempSync(path.join(os.tmpdir(), 'lurk-import-'));
    electron.file = path.join(electron.folder, 'list.txt');
    writeFileSync(electron.file, 'anna\n');
  });
  afterEach(() => rmSync(electron.folder, { recursive: true, force: true }));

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

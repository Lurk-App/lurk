// The last step of "Von Twitch übernehmen": "Übernehmen" shows "done" only for channels that are in
// library.json. The handlers as ipc.ts registers them, a Twitch of its own, and real files.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MessageBoxOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import menu from '../locales/en/menu.json' with { type: 'json' };
import { followsScope, type FollowsPhase } from '../src/shared/follows';
import { Channel } from '../src/shared/ipc';
import type { LibraryState } from '../src/shared/library';
import { lurkTwitchClientId } from '../src/shared/twitchClient';
import { allowSaves, canRefuse, refuseSaves } from './refusals';

type Handler = (event: unknown) => unknown;
const electron = vi.hoisted(() => ({
  folder: '',
  handlers: new Map<string, Handler>(),
  shown: [] as MessageBoxOptions[],
}));
vi.mock('electron', () => ({
  app: { getPath: () => electron.folder, getPreferredSystemLanguages: () => ['en-US'], isPackaged: true },
  BrowserWindow: { fromWebContents: (sender: { window: unknown }) => sender.window },
  dialog: {
    showMessageBox: async (...args: unknown[]) => {
      electron.shown.push(args.at(-1) as MessageBoxOptions);
      return { response: 0, checkboxChecked: false };
    },
  },
  ipcMain: { handle: (channel: string, handler: Handler) => electron.handlers.set(channel, handler) },
}));
vi.mock('../src/main/security', () => ({ isTrustedSender: () => true }));
vi.mock('../src/main/windows', () => ({ getMainWindow: () => null, isFollowsPage: () => true }));
vi.mock('../src/main/liveMonitor', () => ({ liveMonitor: { refresh: vi.fn() } }));
vi.mock('../src/main/network', () => ({ openSession: async () => twitch }));

/** Twitch's answers after the user has confirmed in the browser: two channels. */
const answers: Record<string, unknown> = {
  '/oauth2/device': { device_code: 'SecretDeviceCode1234567890', user_code: 'ABCDEFGH', expires_in: 1800, interval: 5 },
  '/oauth2/token': { access_token: 'accesstoken1234567890', refresh_token: 'refreshtoken1234567890' },
  '/oauth2/validate': { client_id: lurkTwitchClientId, user_id: '42', login: 'viewer', scopes: [followsScope] },
  '/oauth2/revoke': {},
  '/helix/channels/followed': {
    data: ['anna', 'bert'].map((login, index) => ({
      broadcaster_id: String(index + 1),
      broadcaster_login: login,
      broadcaster_name: login,
    })),
    pagination: {},
  },
};
const twitch = {
  fetch: async (url: string) => Response.json(answers[new URL(url).pathname]),
  clearData: async () => undefined,
  clearAuthCache: async () => undefined,
  clearHostResolverCache: async () => undefined,
  closeAllConnections: async () => undefined,
};

const library = () => path.join(electron.folder, 'library.json');
const onDisk = () =>
  (JSON.parse(readFileSync(library(), 'utf8')) as LibraryState).subscriptions.map(({ login }) => login);

/** The import window, and Lurk up to the question "Import the follows of @viewer?". */
async function startToTheQuestion() {
  const { registerIpc } = await import('../src/main/ipc');
  registerIpc();
  const { followsImport } = await import('../src/main/followsImport');
  const { libraryStore } = await import('../src/main/libraryStore');
  libraryStore.get();
  const window = { isDestroyed: () => false, close: vi.fn() };
  const call = (channel: Channel) => electron.handlers.get(channel)!({ sender: { window } });
  const phases: FollowsPhase[] = [];
  followsImport.onChange((phase) => phases.push(phase));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  followsImport.start();
  await vi.waitFor(() => expect(followsImport.get().kind).toBe('code'));
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(() => expect(followsImport.get()).toEqual({ kind: 'confirm', login: 'viewer', count: 2 }));
  vi.useRealTimers();
  phases.length = 0;
  return { call, phases, libraryStore, followsImport, window };
}

beforeEach(() => {
  vi.resetModules();
  electron.handlers.clear();
  electron.shown = [];
  electron.folder = mkdtempSync(path.join(os.tmpdir(), 'lurk-follows-'));
  writeFileSync(library(), JSON.stringify({ subscriptions: [] }));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  allowSaves(electron.folder);
  rmSync(electron.folder, { recursive: true, force: true });
});

describe('"Übernehmen"', () => {
  it('shows "done" once the channels are in library.json, and only once', async () => {
    const { call, phases, window } = await startToTheQuestion();
    await Promise.all([call(Channel.followsConfirm), call(Channel.followsConfirm)]);
    expect(onDisk()).toEqual(['anna', 'bert']);
    expect(phases).toEqual([{ kind: 'done', added: 2, total: 2 }]);
    expect(electron.shown).toEqual([]);
    expect(window.close).not.toHaveBeenCalled();
  });

  it.runIf(canRefuse)('says that they are not saved yet, and closes instead of showing "done"', async () => {
    const { call, phases, libraryStore, window } = await startToTheQuestion();
    refuseSaves(electron.folder);
    await call(Channel.followsConfirm);
    expect(electron.shown).toEqual([
      {
        type: 'warning',
        message: menu.unsavedTitle,
        detail: menu.unsaved.replace('{{file}}', 'library.json'),
        buttons: ['OK'],
      },
    ]);
    expect(phases).toEqual([]);
    expect(window.close).toHaveBeenCalledOnce();
    expect(onDisk()).toEqual([]);
    expect(libraryStore.get().subscriptions).toHaveLength(2);
    allowSaves(electron.folder);
    await libraryStore.flush();
    expect(onDisk()).toEqual(['anna', 'bert']);
  });

  it('shows no "done" in a window that was closed while the channels were being saved', async () => {
    const { phases, followsImport } = await startToTheQuestion();
    const confirming = followsImport.confirm(async () => {
      await followsImport.forget();
      return true;
    });
    await confirming;
    expect(phases).toEqual([]);
  });
});

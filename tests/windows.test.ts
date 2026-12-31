// The windows' messages to their pages, with windows that are only their events and answers.

import type { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { Channel } from '../src/shared/ipc';
import { defaultSettings } from '../src/shared/settings';
import {
  broadcastSettings,
  createMainWindow,
  getMainWindow,
  openFollowsWindow,
  openSettingsWindow,
  sendCommand,
  sendWatchTime,
} from '../src/main/windows';

const electron = vi.hoisted(() => ({ windows: [] as unknown[] }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class BrowserWindow extends EventEmitter {
    private readonly send = vi.fn();
    private destroyed = false;
    /** It closes: its page is gone, and 'closed' is still to come. */
    pageGone = false;
    constructor() {
      super();
      electron.windows.push(this);
    }
    /** As Electron's: a destroyed window answers nothing but this. */
    get webContents() {
      if (this.destroyed) throw new TypeError('Object has been destroyed');
      return this.pageGone ? undefined : { send: this.send, isDestroyed: () => false, on: () => undefined };
    }
    isDestroyed = () => this.destroyed;
    destroy = () => void (this.destroyed = true);
    loadURL = async () => undefined;
    setBackgroundColor = () => undefined;
    static getAllWindows = () => electron.windows;
  }
  const workArea = { x: 0, y: 25, width: 1920, height: 1055 };
  return {
    app: {},
    BrowserWindow,
    nativeTheme: { shouldUseDarkColors: true },
    screen: { getPrimaryDisplay: () => ({ workArea }) },
  };
});
const followsImport = vi.hoisted(() => ({ start: vi.fn(), windowClosed: vi.fn() }));
vi.mock('../src/main/followsImport', () => ({ followsImport }));
vi.mock('../src/main/i18n', () => ({ menuText: (key: string) => key }));
vi.mock('../src/main/security', () => ({ appOrigin: 'lurk://app', devServerUrl: undefined }));
vi.mock('../src/main/settingsStore', () => ({ settingsStore: { get: () => defaultSettings } }));
vi.mock('../src/main/windowFrame', () => ({
  windowFrames: { get: () => null, watch: () => undefined },
  workAreas: () => [],
}));

type FakeWindow = EventEmitter & {
  webContents: { send: ReturnType<typeof vi.fn> };
  destroy(): void;
  pageGone: boolean;
};

it('tells the settings window the watch time as it is counted, until that window is gone', () => {
  sendWatchTime({ '1': 5 });
  openSettingsWindow('replay');
  const settings = electron.windows[0] as FakeWindow;
  const { send } = settings.webContents;
  sendWatchTime({ '1': 10 });
  expect(send.mock.calls).toEqual([[Channel.libraryWatchTimeChanged, { '1': 10 }]]);
  // Destroyed, and its 'closed' not heard yet.
  settings.destroy();
  expect(() => sendWatchTime({ '1': 15 })).not.toThrow();
  settings.emit('closed');
  sendWatchTime({ '1': 20 });
  expect(send).toHaveBeenCalledTimes(1);
});

it('takes a window that has lost its page for gone, although its "closed" is still to come', () => {
  const main = createMainWindow() as unknown as FakeWindow;
  expect(getMainWindow()).toBe(main);
  main.pageGone = true;
  expect(getMainWindow()).toBe(null);
  expect(() => sendCommand('escape')).not.toThrow();
  expect(broadcastSettings).not.toThrow();
  // Lurk started once more in between: the old window's end does not take the new one away.
  const next = createMainWindow();
  main.emit('closed');
  expect(getMainWindow()).toBe(next);
});

it('opens a new import window for one that closes, whose end does not end the new sign-in', () => {
  openFollowsWindow();
  const first = electron.windows.at(-1) as FakeWindow;
  first.pageGone = true;
  openFollowsWindow();
  const second = electron.windows.at(-1) as FakeWindow;
  expect(second).not.toBe(first);
  first.emit('closed');
  expect(followsImport.windowClosed).not.toHaveBeenCalled();
  second.emit('closed');
  expect(followsImport.windowClosed).toHaveBeenCalledTimes(1);
});

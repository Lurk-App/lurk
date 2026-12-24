// The windows' messages to their pages, with windows that are only their events and answers.

import type { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { Channel } from '../src/shared/ipc';
import { defaultSettings } from '../src/shared/settings';
import { openSettingsWindow, sendWatchTime } from '../src/main/windows';

const electron = vi.hoisted(() => ({ windows: [] as unknown[] }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class BrowserWindow extends EventEmitter {
    private readonly send = vi.fn();
    private destroyed = false;
    constructor() {
      super();
      electron.windows.push(this);
    }
    /** As Electron's: a destroyed window answers nothing but this. */
    get webContents() {
      if (this.destroyed) throw new TypeError('Object has been destroyed');
      return { send: this.send };
    }
    isDestroyed = () => this.destroyed;
    destroy = () => void (this.destroyed = true);
    loadURL = async () => undefined;
  }
  const workArea = { x: 0, y: 25, width: 1920, height: 1055 };
  return {
    app: {},
    BrowserWindow,
    nativeTheme: { shouldUseDarkColors: true },
    screen: { getPrimaryDisplay: () => ({ workArea }) },
  };
});
vi.mock('../src/main/followsImport', () => ({ followsImport: {} }));
vi.mock('../src/main/i18n', () => ({ menuText: (key: string) => key }));
vi.mock('../src/main/security', () => ({ appOrigin: 'lurk://app', devServerUrl: undefined }));
vi.mock('../src/main/settingsStore', () => ({ settingsStore: { get: () => defaultSettings } }));
vi.mock('../src/main/windowFrame', () => ({
  windowFrames: { get: () => null, watch: () => undefined },
  workAreas: () => [],
}));

type FakeWindow = EventEmitter & { webContents: { send: ReturnType<typeof vi.fn> }; destroy(): void };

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

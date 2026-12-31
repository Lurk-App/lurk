// "Lizenzen …" in the main process: its two windows, the addresses they show, the ways out of them and a missing
// file. Electron is a stub: its windows are only their options, events and messages. No system opens anything.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MessageBoxOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import de from '../locales/de/menu.json' with { type: 'json' };
import type { FakeWindow } from './fakeWindows';
import { Channel } from '../src/shared/ipc';
import { defaultSettings } from '../src/shared/settings';

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const electron = vi.hoisted(() => ({
  folder: '',
  isPackaged: false,
  windows: [] as FakeWindow[],
  handlers: new Map<string, Handler>(),
  /** What Lurk hears of Electron's app: 'web-contents-created'. */
  appEvents: new Map<string, (...args: unknown[]) => void>(),
  opened: [] as string[],
  shown: [] as { over: unknown; options: MessageBoxOptions }[],
  answer: async (): Promise<void> => undefined,
  /** Asked for the place a window was left at, and told to remember it. */
  frames: { get: vi.fn(() => null), watch: vi.fn() },
}));
vi.mock('electron', async () => ({
  app: {
    getAppPath: () => electron.folder,
    getPath: () => electron.folder,
    getPreferredSystemLanguages: () => ['de-DE'],
    on: (name: string, listener: () => void) => electron.appEvents.set(name, listener),
    get isPackaged() {
      return electron.isPackaged;
    },
  },
  BrowserWindow: (await import('./fakeWindows')).fakeWindows(electron.windows),
  dialog: {
    showMessageBox: async (over: unknown, options: MessageBoxOptions) => {
      electron.shown.push({ over, options });
      await electron.answer();
      return { response: 0 };
    },
  },
  ipcMain: { handle: (channel: string, handler: Handler) => electron.handlers.set(channel, handler) },
  nativeTheme: { shouldUseDarkColors: true },
  net: { fetch: async (url: string) => new Response(fileURLToPath(url)) },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 25, width: 1920, height: 1055 } }) },
  shell: { openExternal: async (url: string) => void electron.opened.push(url) },
}));
vi.mock('../src/main/windowFrame', () => ({ windowFrames: electron.frames, workAreas: () => [] }));

const chromiumPage = 'lurk://chromium/licences.html';
const system = { platform: process.platform, execPath: process.execPath, resourcesPath: process.resourcesPath };
const pretend = (values: Partial<typeof system>) => {
  for (const [name, value] of Object.entries(values))
    Object.defineProperty(process, name, { value, configurable: true, writable: true });
};
const inElectron = () => path.join(electron.folder, 'node_modules/electron/dist');

/** Lurk's main process anew, with no window yet. */
async function start() {
  vi.resetModules();
  const windows = await import('../src/main/windows');
  const { registerIpc } = await import('../src/main/ipc');
  registerIpc();
  return windows;
}

/** What the page of a window asks the main process. */
const ask = (window: FakeWindow, channel: Channel, ...args: unknown[]) =>
  electron.handlers.get(channel)!(
    { sender: window.webContents, senderFrame: { url: window.url, parent: null } },
    ...args,
  );

beforeEach(() => {
  electron.folder = mkdtempSync(path.join(os.tmpdir(), 'lurk-licences-'));
  mkdirSync(inElectron(), { recursive: true });
  writeFileSync(path.join(inElectron(), 'LICENSES.chromium.html'), '<title>Credits</title>');
  electron.isPackaged = false;
  electron.windows.length = 0;
  electron.opened = [];
  electron.shown = [];
  electron.answer = async () => undefined;
});
afterEach(() => {
  pretend(system);
  vi.clearAllMocks();
  rmSync(electron.folder, { recursive: true, force: true });
});

describe('the window "Lizenzen …"', () => {
  it.each([
    ['darwin', { minimizable: true }],
    ['win32', { minimizable: false, autoHideMenuBar: true }],
    ['linux', { minimizable: false, autoHideMenuBar: true }],
  ] as const)('has a fixed frame on %s, and its place is not remembered', async (platform, own) => {
    pretend({ platform });
    (await start()).openLicencesWindow();
    const [{ options, url }] = electron.windows as [FakeWindow];
    expect(url).toBe('lurk://app/licences.html');
    const { webPreferences, backgroundColor, ...frame } = options;
    expect(frame).toEqual({
      show: false,
      title: de.licencesWindowTitle,
      width: 600,
      height: 560,
      useContentSize: true,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      ...own,
    });
    for (const remembered of Object.values(electron.frames)) expect(remembered).not.toHaveBeenCalled();
    expect(backgroundColor).toBe('#121016');
    expect(webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false });
    expect(webPreferences?.preload).toMatch(/preload/);
  });

  it('is one window: a second call brings it back, and once closed there is a new one', async () => {
    const { openLicencesWindow } = await start();
    openLicencesWindow();
    const [window] = electron.windows as [FakeWindow];
    openLicencesWindow();
    expect(window.calls).toEqual(['focus']);
    window.minimized = true;
    openLicencesWindow();
    expect(window.calls).toEqual(['focus', 'restore', 'focus']);
    window.close();
    openLicencesWindow();
    expect(electron.windows).toHaveLength(2);
  });

  it('leaves the menu’s commands to the main window, and without one they go nowhere', async () => {
    const { createMainWindow, openLicencesWindow, sendCommand } = await start();
    openLicencesWindow();
    sendCommand('refresh');
    createMainWindow();
    sendCommand('go-back');
    const [licences, main] = electron.windows as [FakeWindow, FakeWindow];
    expect(licences.sent).toEqual([]);
    expect(main.sent).toEqual([[Channel.command, 'go-back']]);
  });

  it('opens the source at its one address, whatever the page says', async () => {
    (await start()).openLicencesWindow();
    const [window] = electron.windows as [FakeWindow];
    await ask(window, Channel.licencesOpenSource, 'https://example.com/');
    expect(electron.opened).toEqual(['https://github.com/Lurk-App/lurk']);
    // The way for links stays Twitch's alone.
    await ask(window, Channel.openExternal, 'https://github.com/Lurk-App/lurk');
    expect(electron.opened).toHaveLength(1);
  });
});

describe('Chromium’s licences', () => {
  /** The window "Lizenzen …", and Chromium's beside it once its button was pressed. */
  async function open() {
    const windows = await start();
    windows.openLicencesWindow();
    const [licences] = electron.windows as [FakeWindow];
    await ask(licences, Channel.licencesOpenChromium);
    return { ...windows, licences, chromium: electron.windows[1]! };
  }

  it('open in a window without the bridge and without scripts', async () => {
    const { chromium } = await open();
    expect(chromium.url).toBe(chromiumPage);
    // Every one of them: a preload would be the bridge.
    expect(chromium.options.webPreferences).toEqual({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      javascript: false,
    });
    expect(chromium.options.title).toBe(de.chromiumLicencesWindowTitle);
    // The page is called "Credits".
    const event = { preventDefault: vi.fn() };
    chromium.emit('page-title-updated', event, 'Credits');
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it('are one window of their own: neither closes the other', async () => {
    const { licences, chromium, openLicencesWindow } = await open();
    chromium.minimized = true;
    await ask(licences, Channel.licencesOpenChromium);
    expect(chromium.calls).toEqual(['restore', 'focus']);
    licences.close();
    expect(chromium.isDestroyed()).toBe(false);
    openLicencesWindow();
    chromium.close();
    const again = electron.windows[2]!;
    expect(again.isDestroyed()).toBe(false);
    await ask(again, Channel.licencesOpenChromium);
    expect(electron.windows).toHaveLength(4);
  });

  it('hear nothing of what the pages hear, and get no answer', async () => {
    const { licences, chromium, broadcastBlocker, broadcastLibrary, broadcastLive } = await open();
    const { broadcastSettings } = await import('../src/main/windows');
    broadcastBlocker({} as never);
    broadcastLibrary({} as never);
    broadcastLive({} as never);
    broadcastSettings();
    expect(licences.sent.map(([channel]) => channel)).toEqual([
      Channel.blockerChanged,
      Channel.libraryChanged,
      Channel.liveChanged,
      Channel.settingsChanged,
    ]);
    expect(licences.sent[3]![1]).toEqual(defaultSettings);
    expect(chromium.sent).toEqual([]);
    for (const channel of electron.handlers.keys()) {
      expect(() => ask(chromium, channel as Channel), channel).toThrow(`Refused ${channel} from ${chromiumPage}`);
    }
  });

  it('say that the file is missing, over the window, once at a time, instead of opening an empty one', async () => {
    rmSync(path.join(inElectron(), 'LICENSES.chromium.html'));
    let answer = () => undefined as void;
    electron.answer = () => new Promise((resolve) => (answer = resolve));
    (await start()).openLicencesWindow();
    const [licences] = electron.windows as [FakeWindow];
    const first = ask(licences, Channel.licencesOpenChromium);
    expect(await ask(licences, Channel.licencesOpenChromium)).toBe(false);
    await vi.waitFor(() => expect(electron.shown).toHaveLength(1));
    answer();
    await first;
    expect(electron.shown).toEqual([
      {
        over: licences,
        options: {
          type: 'warning',
          message: de.chromiumLicencesMissingTitle,
          detail: de.chromiumLicencesMissing,
          buttons: ['OK'],
        },
      },
    ]);
    expect(electron.windows).toHaveLength(1);
  });

  it.each([
    ['darwin', '/Applications/Lurk.app/Contents/Resources'],
    ['win32', '/Programs/Lurk'],
    ['linux', '/tmp/.mount_Lurk'],
  ] as const)('lie where electron-builder puts them on %s', async (platform, folder) => {
    electron.isPackaged = true;
    const program = platform === 'darwin' ? '/Applications/Lurk.app/Contents/MacOS/Lurk' : `${folder}/lurk`;
    pretend({ platform, execPath: program, resourcesPath: platform === 'darwin' ? folder : `${folder}/resources` });
    const { chromiumLicencesFile } = await import('../src/main/licences');
    expect(chromiumLicencesFile()).toBe(path.join(folder, 'LICENSES.chromium.html'));
  });

  it('lie in Electron’s package while Lurk is not packaged', async () => {
    const { chromiumLicencesFile } = await import('../src/main/licences');
    expect(chromiumLicencesFile()).toBe(path.join(inElectron(), 'LICENSES.chromium.html'));
  });
});

describe('lurk://', () => {
  /** What the protocol answers: the file it took and the policy with it, or the status. */
  async function served(url: string) {
    let answer: ((request: { url: string }) => Promise<Response>) | null = null;
    const session = { protocol: { handle: (_scheme: string, handler: typeof answer) => (answer = handler) } };
    const { handleAppScheme } = await import('../src/main/protocol');
    handleAppScheme(session as never, path.resolve('/lurk/renderer'), path.resolve('/electron/LICENSES.chromium.html'));
    const response = await answer!({ url });
    if (!response.ok) return response.status;
    return { file: await response.text(), policy: response.headers.get('Content-Security-Policy') };
  }

  it('has Chromium’s page at one address, with a policy that lets it load nothing', async () => {
    expect(await served(chromiumPage)).toEqual({
      file: path.resolve('/electron/LICENSES.chromium.html'),
      policy: "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    for (const path of ['', '?a', '#a', '/', 'x', '/../../app/index.html'])
      expect(await served(path ? chromiumPage + path : 'lurk://chromium/'), path).toBe(404);
  });

  it('serves the window’s own page like every other, and not Chromium’s among them', async () => {
    const own = await served('lurk://app/licences.html');
    expect(own).toMatchObject({ file: path.resolve('/lurk/renderer/licences.html') });
    expect((own as { policy: string }).policy).toContain("script-src 'self'");
    const { isAppUrl } = await import('../src/main/security');
    expect(isAppUrl('lurk://app/licences.html')).toBe(true);
    expect(isAppUrl(chromiumPage)).toBe(false);
  });

  it('is left by a link of Chromium’s page only through the browser, and only over https', async () => {
    const { secureWebContents } = await import('../src/main/security');
    secureWebContents();
    const listeners = new Map<string, (event: { preventDefault(): void }, url: string) => void>();
    let openWindow = (_details: { url: string }): unknown => undefined;
    electron.appEvents.get('web-contents-created')!(null, {
      on: (name: string, listener: () => void) => listeners.set(name, listener),
      setWindowOpenHandler: (handler: typeof openWindow) => (openWindow = handler),
    });
    const preventDefault = vi.fn();
    for (const url of ['https://example.com/a', 'http://example.com/b']) {
      listeners.get('will-navigate')!({ preventDefault }, url);
      expect(openWindow({ url })).toEqual({ action: 'deny' });
    }
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(electron.opened).toEqual(['https://example.com/a', 'https://example.com/a']);
  });
});

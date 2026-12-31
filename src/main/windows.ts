// The app's windows: one main window, one settings window, the import window of "Von Twitch übernehmen"
// and "Lizenzen …". They load the interface from lurk://app; only Chromium's licences are a page from
// others, in a window of their own. All take their background from the current appearance, so they never
// flash white.

import {
  app,
  BrowserWindow,
  nativeTheme,
  screen,
  type BrowserWindowConstructorOptions,
  type WebContents,
} from 'electron';
import path from 'node:path';
import { Channel, type AppCommand, type Platform, type SettingsTab } from '@shared/ipc';
import type { LibraryState } from '@shared/library';
import type { BlockerState } from '@shared/blocker';
import type { FollowsPhase } from '@shared/follows';
import type { LiveState } from '@shared/subscriptions';
import { resolveColors, schemeFor } from '@shared/theme';
import { placeWindow, type WindowFrames, type WindowShape } from '@shared/windowFrame';
import { followsImport } from './followsImport';
import { menuText } from './i18n';
import { appOrigin, chromiumLicencesUrl, devServerUrl } from './security';
import { settingsStore } from './settingsStore';
import { windowFrames, workAreas } from './windowFrame';

let mainWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let followsWindow: BrowserWindow | null = null;
let licencesWindow: BrowserWindow | null = null;
let chromiumWindow: BrowserWindow | null = null;

/**
 * The window while it can still be used. One that closes loses its page first and says 'closed' a moment later (CI on
 * Windows, 2026-12-31: Lurk was started once more in between): it then counts as gone, and the next one is new.
 */
function usable(window: BrowserWindow | null): BrowserWindow | null {
  if (!window || window.isDestroyed()) return null;
  const contents = window.webContents as WebContents | undefined;
  return contents && !contents.isDestroyed() ? window : null;
}

function pageUrl(page: 'index' | 'settings' | 'follows' | 'licences', query = ''): string {
  const base = devServerUrl ? devServerUrl.replace(/\/$/, '') : appOrigin;
  return `${base}/${page}.html${query}`;
}

function canvasColor(): string {
  const { appearance } = settingsStore.get();
  return resolveColors(appearance, schemeFor(appearance.mode, nativeTheme.shouldUseDarkColors)).canvas;
}

/** What every page gets, Chromium's licences too. */
const safePreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  spellcheck: false,
};

function baseOptions(): BrowserWindowConstructorOptions {
  return {
    show: false,
    backgroundColor: canvasColor(),
    webPreferences: {
      ...safePreferences,
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      // Streams start on a click in the app; the player decides about sound itself.
      autoplayPolicy: 'no-user-gesture-required',
    },
  };
}

const shown = new WeakMap<BrowserWindow, Promise<void>>();

/** A window is created hidden and shown with its first picture, so it never shows empty. */
function showWhenReady(window: BrowserWindow, maximized = false): void {
  shown.set(
    window,
    new Promise((resolve) =>
      window.once('ready-to-show', () => {
        if (maximized) window.maximize();
        window.show();
        resolve();
      }),
    ),
  );
}

/**
 * Once the window has been shown. Asked of Lurk itself: on macOS, Electron's 'show' event waits until
 * the window can be seen, and does not come while the display sleeps (measured).
 */
export async function whenVisible(window: BrowserWindow | null): Promise<void> {
  if (window) await shown.get(window);
}

/** Like the macOS app: 1360 × 860 at most at first, never larger than the screen's work area. */
const mainWindowShape = { initial: { width: 1360, height: 860 }, smallest: { width: 980, height: 620 } };
const settingsWindowShape: WindowShape = { initial: { width: 600, height: 560 } };

/** Where the window was left, if it can still be reached there (shared/windowFrame.ts). */
function placeOf(name: keyof WindowFrames, shape: WindowShape) {
  const { maximize, ...bounds } = placeWindow(
    shape,
    windowFrames.get(name),
    workAreas(),
    screen.getPrimaryDisplay().workArea,
    process.platform as Platform,
  );
  return { maximize, bounds };
}

export function createMainWindow(): BrowserWindow {
  const { bounds, maximize } = placeOf('main', mainWindowShape);
  const window = new BrowserWindow({
    ...baseOptions(),
    ...bounds,
    minWidth: mainWindowShape.smallest.width,
    minHeight: mainWindowShape.smallest.height,
    // Sizes are the content's, as in the macOS app, not including the title bar.
    useContentSize: true,
    title: 'Lurk',
    // macOS: the title bar row belongs to the app (traffic lights inset, sidebar toggle and back
    // beside them). Windows and Linux keep the system title bar; the menu bar shows with Alt.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 18 } }
      : { autoHideMenuBar: true }),
  });
  // First the frame it opens with, then it is maximised.
  windowFrames.watch(window, 'main');
  showWhenReady(window, maximize);
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });
  // The page switches to the cinema layout in fullscreen (also when the menu or the system starts it).
  window.on('enter-full-screen', () => usable(window)?.webContents.send(Channel.fullScreenChanged, true));
  window.on('leave-full-screen', () => usable(window)?.webContents.send(Channel.fullScreenChanged, false));
  // The player's keys from the video's own controls: Chromium keeps them from the page (measured on
  // macOS, Electron 45). So every Escape while this window is in fullscreen (it leaves fullscreen) and
  // every plain Tab in this window – without Shift, Ctrl, Cmd or Alt – are passed on as they are
  // pressed, wherever the focus is. The player acts on them only while the focus is in the video's
  // own controls, where it cannot hear them itself; Tab keeps its bar open there, so the next Tab
  // out of them reaches it. Shift+Tab is not passed on: it leads away from the bar, which comes
  // after the video. The page's other command listeners ignore both.
  window.webContents.on('before-input-event', (_event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'Escape' && window.isFullScreen()) {
      window.webContents.send(Channel.command, 'escape' satisfies AppCommand);
    }
    if (input.key === 'Tab' && !input.shift && !input.control && !input.meta && !input.alt) {
      window.webContents.send(Channel.command, 'tab' satisfies AppCommand);
    }
  });
  void window.loadURL(pageUrl('index'));
  mainWindow = window;
  return window;
}

export function getMainWindow(): BrowserWindow | null {
  return usable(mainWindow);
}

/** Whichever window is in front: only the main window has lists and a search. */
export function sendCommand(command: AppCommand): void {
  usable(mainWindow)?.webContents.send(Channel.command, command);
}

/**
 * One settings window: a second open brings it to the front. Without a tab it opens on the tab used
 * last, as on macOS; only "Lurk anpassen …" names one.
 */
export function openSettingsWindow(tab?: SettingsTab): void {
  const open = usable(settingsWindow);
  if (open) {
    if (open.isMinimized()) open.restore();
    open.focus();
    // "Lurk anpassen …" switches an open window to its tab, as on macOS.
    if (tab) open.webContents.send(Channel.settingsShowTab, tab);
    return;
  }
  const window = new BrowserWindow({
    ...baseOptions(),
    // Its size is fixed; its place comes back, as on macOS.
    ...placeOf('settings', settingsWindowShape).bounds,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    minimizable: process.platform === 'darwin',
    fullscreenable: false,
    title: menuText('settingsWindowTitle'),
    ...(process.platform === 'darwin' ? {} : { autoHideMenuBar: true }),
  });
  windowFrames.watch(window, 'settings');
  showWhenReady(window);
  window.on('closed', () => {
    if (settingsWindow === window) settingsWindow = null;
  });
  void window.loadURL(pageUrl('settings', tab ? `?tab=${encodeURIComponent(tab)}` : ''));
  settingsWindow = window;
}

/**
 * "Von Twitch übernehmen …": one import window; a second call brings it to the front. Opening it
 * starts a new code; closing it in any phase ends the sign-in (followsImport.ts).
 */
export function openFollowsWindow(): void {
  const open = usable(followsWindow);
  if (open) {
    if (open.isMinimized()) open.restore();
    open.focus();
    return;
  }
  const window = new BrowserWindow({
    ...baseOptions(),
    // No reference size: the Mac's 520 × 720 held its embedded login.
    width: 480,
    height: 460,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    minimizable: process.platform === 'darwin',
    fullscreenable: false,
    title: menuText('followsWindowTitle'),
    ...(process.platform === 'darwin' ? {} : { autoHideMenuBar: true }),
  });
  showWhenReady(window);
  // A crashed page must not leave the polling running unseen.
  window.webContents.on('render-process-gone', () => {
    if (!window.isDestroyed()) window.destroy();
  });
  window.on('closed', () => {
    // One opened since has started a sign-in of its own.
    if (followsWindow !== window) return;
    followsWindow = null;
    followsImport.windowClosed();
  });
  void window.loadURL(pageUrl('follows'));
  followsWindow = window;
  followsImport.start();
}

export function closeFollowsWindow(): void {
  usable(followsWindow)?.close();
}

/** Whether a sender is the import window's own page (its calls are refused from anywhere else). */
export function isFollowsPage(contents: WebContents): boolean {
  return usable(followsWindow)?.webContents === contents;
}

/**
 * After the browser step the user is still in the browser: the question "Follows von @…
 * übernehmen?" (or what went wrong) comes to the front instead of waiting unseen behind it.
 */
export function bringFollowsWindowForward(): void {
  const window = usable(followsWindow);
  if (!window) return;
  if (window.isMinimized()) window.restore();
  if (process.platform === 'darwin') app.focus({ steal: true });
  window.show();
  window.focus();
  // The system may refuse the focus from the background (Windows; macOS can decline it, and its
  // activation takes a moment): then the taskbar button flashes or the Dock icon bounces once.
  setTimeout(() => {
    if (window.isDestroyed() || window.isFocused()) return;
    window.flashFrame(true);
    window.once('focus', () => window.flashFrame(false));
  }, flashAfterMs);
}

/** How long the focus may take before the window asks for attention instead (ms). */
const flashAfterMs = 400;

/** The import's phase reaches only its own window. */
export function sendFollowsPhase(phase: FollowsPhase): void {
  usable(followsWindow)?.webContents.send(Channel.followsPhaseChanged, phase);
}

/** "Lizenzen …": one window; its three texts are built into the page. */
export function openLicencesWindow(): void {
  const open = usable(licencesWindow);
  if (open) {
    if (open.isMinimized()) open.restore();
    open.focus();
    return;
  }
  const window = new BrowserWindow({
    ...baseOptions(),
    // As wide as 80 columns of the texts, with a scroll bar beside them.
    width: 600,
    height: 560,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    minimizable: process.platform === 'darwin',
    fullscreenable: false,
    title: menuText('licencesWindowTitle'),
    ...(process.platform === 'darwin' ? {} : { autoHideMenuBar: true }),
  });
  showWhenReady(window);
  window.on('closed', () => {
    if (licencesWindow === window) licencesWindow = null;
  });
  void window.loadURL(pageUrl('licences'));
  licencesWindow = window;
}

/**
 * Chromium's own page of its licences: a page from others, so without the bridge, and without scripts (it has
 * none). That it loads nothing is its policy's work (security.ts).
 */
export function openChromiumLicencesWindow(): void {
  const open = usable(chromiumWindow);
  if (open) {
    if (open.isMinimized()) open.restore();
    open.focus();
    return;
  }
  const window = new BrowserWindow({
    ...baseOptions(),
    webPreferences: { ...safePreferences, javascript: false },
    title: menuText('chromiumLicencesWindowTitle'),
    ...(process.platform === 'darwin' ? {} : { autoHideMenuBar: true }),
  });
  // The page calls itself "Credits".
  window.on('page-title-updated', (event) => event.preventDefault());
  showWhenReady(window);
  window.on('closed', () => {
    if (chromiumWindow === window) chromiumWindow = null;
  });
  void window.loadURL(chromiumLicencesUrl);
  chromiumWindow = window;
}

/** Window backgrounds follow the canvas (after a setting change or a system light/dark switch). */
export function refreshBackgrounds(): void {
  const background = canvasColor();
  for (const window of BrowserWindow.getAllWindows()) window.setBackgroundColor(background);
}

/** To every page of Lurk's own: what was watched is no business of Chromium's page. */
function broadcast(channel: Channel, value: unknown): void {
  for (const window of BrowserWindow.getAllWindows())
    if (window !== chromiumWindow) usable(window)?.webContents.send(channel, value);
}

/** The subscriptions' live status changed: the sidebar, the Abos page and the menus hear it. */
export function broadcastLive(state: LiveState): void {
  broadcast(Channel.liveChanged, state);
}

/** The ad blocker's log or totals changed: the settings tab and the player's shield hear it. */
export function broadcastBlocker(state: BlockerState): void {
  broadcast(Channel.blockerChanged, state);
}

/** History and positions changed: every window of Lurk's own hears it (history page, the settings' delete buttons). */
export function broadcastLibrary(state: LibraryState): void {
  broadcast(Channel.libraryChanged, state);
}

/**
 * There is something new to say about the data files: the main window asks for it (dataNotices.ts). While
 * there is none, or its page is still loading, the notice waits for the page's first question.
 */
export function announceDataNotice(): void {
  usable(mainWindow)?.webContents.send(Channel.dataNoticesChanged);
}

/** Watch time as it is counted: only the settings window shows it (the ranking). */
export function sendWatchTime(watchTime: Record<string, number>): void {
  usable(settingsWindow)?.webContents.send(Channel.libraryWatchTimeChanged, watchTime);
}

/** After a settings change: the native frame follows, and every window of Lurk's own gets the new settings. */
export function broadcastSettings(): void {
  const settings = settingsStore.get();
  if (nativeTheme.themeSource !== settings.appearance.mode) nativeTheme.themeSource = settings.appearance.mode;
  refreshBackgrounds();
  broadcast(Channel.settingsChanged, settings);
}

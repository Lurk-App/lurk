// Main process: starts the app, serves the interface from lurk://app and holds everything that
// talks to the outside world. Requests to Twitch, Kick and YouTube run here – there is no CORS
// here, and the network filter sees every request in one place.

import { app, nativeTheme, session } from 'electron';
import path from 'node:path';
import { describeApp } from './about';
import { registerIpc } from './ipc';
import { chromiumLicencesFile } from './licences';
import { installMenu } from './menu';
import { followHistorySetting, guardNetwork, settleCache } from './network';
import { handleAppScheme, registerAppScheme } from './protocol';
import { secureWebContents } from './security';
import { libraryStore } from './libraryStore';
import { dataNotices } from './dataNotices';
import { blocker } from './blocker';
import type { FollowsPhase } from '@shared/follows';
import { followsImport } from './followsImport';
import { liveMonitor } from './liveMonitor';
import { settingsStore } from './settingsStore';
import { windowFrames } from './windowFrame';
import {
  announceDataNotice,
  broadcastBlocker,
  broadcastLibrary,
  broadcastLive,
  broadcastSettings,
  bringFollowsWindowForward,
  createMainWindow,
  getMainWindow,
  refreshBackgrounds,
  sendFollowsPhase,
  sendWatchTime,
} from './windows';

app.setName('Lurk');
// Windows shows notifications only for an app with its own id (the installer's appId).
if (process.platform === 'win32') app.setAppUserModelId('app.lurk.desktop');

// Until 1.0 the new app keeps its data apart. On a Mac, "Lurk" is the folder of the native app,
// which 1.0 takes over (see the plan). LURK_DATA_DIR lets the tour run with a fresh folder.
const dataDir = (!app.isPackaged && process.env['LURK_DATA_DIR']) || path.join(app.getPath('appData'), 'Lurk Preview');
app.setPath('userData', dataDir);

registerAppScheme();
app.enableSandbox();
guardNetwork();
secureWebContents();

/** Set once Lurk is on its way out: no new window then. */
let quitting = false;

/**
 * The main window can be closed while the settings or the import window stays open: then a new one.
 * Before Electron is ready no window can be made, and the start opens it anyway: 'second-instance' can
 * come that early, although Electron's documentation says it cannot (measured on macOS, Electron 45).
 */
function reopenMainWindow(): void {
  if (app.isReady() && !getMainWindow() && !quitting) createMainWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Lurk was started once more.
  app.on('second-instance', () => {
    const window = getMainWindow();
    if (!window) reopenMainWindow();
    else {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });

  void app.whenReady().then(() => {
    // Every data file is read before anything asks the network and before the window is there: what
    // could not be used (dataNotices.ts) is known when the window asks.
    settingsStore.get();
    libraryStore.get();
    blocker.load();
    nativeTheme.themeSource = settingsStore.get().appearance.mode;
    settingsStore.onChange(broadcastSettings);
    libraryStore.onChange(broadcastLibrary);
    libraryStore.onWatchTime(sendWatchTime);
    liveMonitor.onChange(broadcastLive);
    // The answer to what the user just did in the browser comes to the front: the question, a
    // refusal there, or a failure while reading. Not an expired code or a failure before it.
    let previousPhase: FollowsPhase['kind'] | null = null;
    followsImport.onChange((phase) => {
      sendFollowsPhase(phase);
      const answer =
        phase.kind === 'confirm' ||
        (phase.kind === 'failed' && (phase.reason === 'denied' || previousPhase === 'reading'));
      if (answer) bringFollowsWindowForward();
      previousPhase = phase.kind;
    });
    blocker.onChange(broadcastBlocker);
    dataNotices.onReport(announceDataNotice);
    // "Wie das System": a system switch changes the window backgrounds too.
    nativeTheme.on('updated', refreshBackgrounds);

    handleAppScheme(session.defaultSession, path.join(import.meta.dirname, '../renderer'), chromiumLicencesFile());
    followHistorySetting();
    // The first request of a start.
    liveMonitor.start();
    registerIpc();
    describeApp();
    installMenu();
    // The checkmark of "Chat anzeigen" follows the setting, whoever changed it.
    settingsStore.onChange(installMenu);
    createMainWindow();

    // macOS: a click on the Dock icon, or Lurk started once more.
    app.on('activate', reopenMainWindow);
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// The library, the ad blocker's totals and the windows' places are written a moment after a change; what
// is pending is written before Lurk quits. An open "Von Twitch übernehmen" ends its sign-in at Twitch
// (at most 3 s), and with the history off Chromium's cache is emptied (at most 3 s, meanwhile). Quit is held
// for all of it, then the app exits (a second app.quit() would not end it on every system).
app.on('will-quit', (event) => {
  if (quitting) return;
  quitting = true;
  liveMonitor.stop();
  event.preventDefault();
  void Promise.allSettled([
    libraryStore.flush(),
    settingsStore.flush(),
    blocker.flush(),
    windowFrames.flush(),
    followsImport.forget(),
    settleCache(),
  ]).finally(() => app.exit(0));
});

// When Windows shuts down, restarts or logs off, Electron emits no 'will-quit', but 'session-end' at
// every window (on no other system), and nothing waits for a promise then. Every window listens, as
// the main window may be closed; after the first one nothing is pending any more. The cache has to wait for
// the next start (followHistorySetting).
app.on('browser-window-created', (_event, window) => {
  window.on('session-end', () => {
    libraryStore.flushSync();
    settingsStore.flushSync();
    blocker.flushSync();
    windowFrames.flushSync();
  });
});

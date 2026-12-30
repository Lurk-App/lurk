// The one place for Lurk's sessions. Whatever asks the network – a page, the main process, the
// sign-in of "Von Twitch übernehmen" – asks through a session, and every session gets the same rules
// the moment it is created, before its first request can leave.
//
// All webRequest listeners live here: Electron keeps one per event and session, and a second one
// replaces the first without a word.

import { app, session, type Session } from 'electron';
import type { Platform } from '@shared/ipc';
import { disabledFeatures, hasHeader, withoutHeader } from '@shared/network';
import { lurkName, nameTable, userAgentFor, withUserAgent } from '@shared/userAgent';
import { atMost } from './atMost';
import { blocker } from './blocker';
import { devPolicyFor, restrictPermissions } from './security';
import { settingsStore } from './settingsStore';

const web = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] };
/** What openSession called its sessions; every other one is the default session. */
const sessionNames = new WeakMap<Session, string>();

/** Emptying the cache may hold up quitting this long at most. */
const cacheTimeoutMs = 3_000;
/** "Wiedergabeverlauf speichern", as the cache goes by it; null before the start. */
let savesHistory: boolean | null = null;
/** Settled once nothing is being emptied any more. */
let emptying: Promise<unknown> = Promise.resolve();

/** Must run before the app is ready: from then on no session exists without the rules. */
export function guardNetwork(): void {
  // Chromium reports requests to an address the service names (Network Error Logging), past the network
  // filter. Refusing the permission for it (restrictPermissions) would do alone, and so would this.
  const { commandLine } = app;
  commandLine.appendSwitch(
    'disable-features',
    disabledFeatures(commandLine.getSwitchValue('disable-features'), ['Reporting', 'NetworkErrorLogging']),
  );
  app.on('session-created', guard);
  // A page's scripts would read the session's name. hls.js goes by Chromium's version there; what the page
  // sends gets its name in the listener all the same.
  app.on('web-contents-created', (_event, contents) => contents.setUserAgent(app.userAgentFallback));
}

/**
 * The only way to a session beside the default one: in memory, without a cache. A promise, because a
 * proxy has to be set before the session's first request once Lurk has that setting.
 */
export async function openSession(name: 'follows'): Promise<Session> {
  const target = session.fromPartition(name, { cache: false });
  sessionNames.set(target, name);
  return target;
}

/**
 * Empties Chromium's cache. It holds pictures, clips and pieces of streams, with addresses that can name
 * the channel. Only the default session has one.
 */
export function clearCache(): Promise<void> {
  const done = session.defaultSession.clearCache();
  // One that began later can be done first: it finds nothing left to delete.
  emptying = Promise.allSettled([emptying, done]);
  return done;
}

/**
 * With "Wiedergabeverlauf speichern" off, nothing of what was watched stays in the cache either. The start
 * empties it of what quitting did not: after a crash, at the end of a Windows session, or when it took too
 * long. Nothing waits for that, and usually there is nothing to delete.
 */
export function followHistorySetting(): void {
  savesHistory = settingsStore.get().privacy.saveHistory;
  if (!savesHistory) void clearCache();
  settingsStore.onChange(({ privacy }) => {
    if (privacy.saveHistory === savesHistory) return;
    savesHistory = privacy.saveHistory;
    // Turned on again as well: from now on nothing would delete what was watched while it was off.
    void clearCache();
  });
}

/**
 * Lurk quits: with the history off the cache is emptied, and an emptying on its way ("Verlauf löschen") may
 * finish, both for a few seconds at most. Before the start it touches neither the settings nor the session:
 * a second Lurk quits like this, and they are the first one's.
 */
export async function settleCache(): Promise<void> {
  if (savesHistory === false) void clearCache();
  await atMost(emptying, cacheTimeoutMs);
}

function guard(target: Session): void {
  const own = lurkName(app.getVersion(), process.platform as Platform);
  const userAgents = nameTable(own);
  restrictPermissions(target);
  // Lurk's fields do not use the spell checker. For the system's language Chromium fetches its dictionary from Google
  // all the same, also switched off: on Linux, and on Windows for a language Windows has none for. That request
  // passes no listener. It leaves only after this event, and without a language there is none.
  target.setSpellCheckerLanguages([]);
  // A Mac checks with the system's languages, and has only this switch.
  target.setSpellCheckerEnabled(false);

  target.webRequest.onBeforeRequest(web, (details, callback) => {
    callback(blocker.blocks(details) ? { cancel: true } : {});
  });
  // For what passes no listener: a proxy is asked for each connection in plain text, and its script (PAC)
  // is fetched before the first one.
  target.setUserAgent(own);
  // No cookies: none is sent and none is kept, whoever asks.
  target.webRequest.onBeforeSendHeaders(web, ({ url, initiatorOrigin, requestHeaders }, callback) => {
    const userAgent = userAgentFor(
      {
        session: sessionNames.get(target) ?? 'default',
        host: new URL(url).hostname,
        // Unlike the asking frame, still known when the page has closed meanwhile.
        origin: initiatorOrigin ?? null,
      },
      userAgents,
    );
    callback({ requestHeaders: withUserAgent(withoutHeader(requestHeaders, 'cookie'), userAgent) });
  });
  target.webRequest.onHeadersReceived(web, (details, callback) => {
    const received = details.responseHeaders ?? {};
    const policy = devPolicyFor(details.url);
    // Headers that are handed back lose their letters beyond ASCII: what needs no change passes as it came.
    if (!policy && !hasHeader(received, 'set-cookie')) return callback({});
    const responseHeaders = withoutHeader(received, 'set-cookie');
    if (policy) responseHeaders['Content-Security-Policy'] = [policy];
    callback({ responseHeaders });
  });
  // Always the whole jar: Electron removes a single cookie by its address, and not every cookie's path
  // can be part of one. Only the cookies: clearing everything would take the interface's own storage
  // along (the sidebar's width). Nothing waits for it, as none is sent any more.
  const clearCookies = () => void target.clearStorageData({ storages: ['cookies'] });
  // A script in a frame can still set one; it is never sent, and goes at once.
  target.cookies.on('changed', (_event, _cookie, _cause, removed) => {
    if (!removed) clearCookies();
  });
  // What an earlier version kept.
  clearCookies();
}

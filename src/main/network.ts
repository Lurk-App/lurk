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
import { blocker } from './blocker';
import { devPolicyFor, restrictPermissions } from './security';

const web = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] };
/** What openSession called its sessions; every other one is the default session. */
const sessionNames = new WeakMap<Session, string>();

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
  return session.defaultSession.clearCache();
}

function guard(target: Session): void {
  const own = lurkName(app.getVersion(), process.platform as Platform);
  const userAgents = nameTable(own);
  restrictPermissions(target);
  // Lurk's fields do not use it, and on Windows and Linux Chromium may download its dictionaries.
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

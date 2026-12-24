// The one place for Lurk's sessions. Whatever asks the network – a page, the main process, the
// sign-in of "Von Twitch übernehmen" – asks through a session, and every session gets the same rules
// the moment it is created, before its first request can leave.
//
// All webRequest listeners live here: Electron keeps one per event and session, and a second one
// replaces the first without a word.

import { app, session, type Session } from 'electron';
import { disabledFeatures } from '@shared/network';
import { blocker } from './blocker';
import { devPolicyFor, restrictPermissions } from './security';

const web = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] };

/** Must run before the app is ready: from then on no session exists without the rules. */
export function guardNetwork(): void {
  // Chromium reports failed requests to an address the service names (Network Error Logging), past the
  // network filter. The refused permissions stop that too, each alone.
  const { commandLine } = app;
  commandLine.appendSwitch(
    'disable-features',
    disabledFeatures(commandLine.getSwitchValue('disable-features'), ['Reporting', 'NetworkErrorLogging']),
  );
  app.on('session-created', guard);
}

/**
 * The only way to a session beside the default one: in memory, without a cache. A promise, because a
 * proxy has to be set before the session's first request once Lurk has that setting.
 */
export async function openSession(name: 'follows'): Promise<Session> {
  return session.fromPartition(name, { cache: false });
}

function guard(target: Session): void {
  restrictPermissions(target);
  // Lurk's fields do not use it, and on Windows and Linux Chromium may download its dictionaries.
  target.setSpellCheckerEnabled(false);

  target.webRequest.onBeforeRequest(web, (details, callback) => {
    callback(blocker.blocks(details) ? { cancel: true } : {});
  });
  target.webRequest.onHeadersReceived(web, (details, callback) => {
    const policy = devPolicyFor(details.url);
    callback(policy ? { responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [policy] } } : {});
  });
}

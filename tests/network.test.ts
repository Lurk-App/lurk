import { describe, expect, it, vi } from 'vitest';
import { disabledFeatures, hasHeader, withoutHeader } from '@shared/network';
import { guardNetwork } from '../src/main/network';

const events = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>());
vi.mock('electron', () => ({
  app: {
    commandLine: { appendSwitch: () => undefined, getSwitchValue: () => '' },
    getVersion: () => '0.1.0',
    isPackaged: true,
    on: (event: string, listener: () => void) => events.set(event, listener),
  },
  session: {},
}));

describe('the features switched off at start', () => {
  const reports = ['Reporting', 'NetworkErrorLogging'];

  it('are named when nothing else is switched off', () => {
    expect(disabledFeatures('', reports)).toBe('Reporting,NetworkErrorLogging');
  });

  it('keep what was switched off before, each once', () => {
    expect(disabledFeatures('Translate,Reporting', reports)).toBe('Translate,Reporting,NetworkErrorLogging');
  });
});

describe('cookies', () => {
  it('are found by their header, however it is spelled', () => {
    expect(hasHeader({ ETag: ['x'], 'Set-Cookie': ['a=1'] }, 'set-cookie')).toBe(true);
    expect(hasHeader({ 'SET-COOKIE': ['a=1'] }, 'set-cookie')).toBe(true);
    expect(hasHeader({ 'X-Set-Cookie': ['a=1'] }, 'set-cookie')).toBe(false);
  });

  it('leave with their header, however it is spelled, and nothing else does', () => {
    const headers = { Cookie: 'a=1', cookie: 'b=2', COOKIE: 'c=3', 'X-Cookie': 'kept', Accept: '*/*' };
    expect(withoutHeader(headers, 'cookie')).toEqual({ 'X-Cookie': 'kept', Accept: '*/*' });
    expect(withoutHeader({ 'Set-Cookie': ['a=1', 'b=2'], 'set-cookie': ['c=3'], ETag: ['x'] }, 'set-cookie')).toEqual({
      ETag: ['x'],
    });
    expect(withoutHeader({ Accept: '*/*' }, 'cookie')).toEqual({ Accept: '*/*' });
  });
});

describe('the spell checker of a new session', () => {
  /** As Electron makes one: with the system's language, for which Chromium is about to look for a dictionary. */
  function newSession(mac: boolean) {
    const checker = { enabled: true, languages: ['en-US'] };
    const nothing = () => undefined;
    const target = {
      setSpellCheckerEnabled: (enabled: boolean) => void (checker.enabled = enabled),
      // Does nothing on a Mac, where the system checks.
      setSpellCheckerLanguages: (languages: string[]) => void (mac || (checker.languages = languages)),
      setPermissionRequestHandler: nothing,
      setPermissionCheckHandler: nothing,
      setDevicePermissionHandler: nothing,
      setUserAgent: nothing,
      webRequest: { onBeforeRequest: nothing, onBeforeSendHeaders: nothing, onHeadersReceived: nothing },
      cookies: { on: nothing },
      clearStorageData: async () => undefined,
    };
    return { checker, target };
  }
  guardNetwork();

  it('has no language left when the event is over: Chromium fetches a dictionary for each, also switched off', () => {
    const { checker, target } = newSession(false);
    events.get('session-created')!(target);
    expect(checker).toEqual({ enabled: false, languages: [] });
  });

  it("is switched off on a Mac, too, where the languages are the system's", () => {
    const { checker, target } = newSession(true);
    events.get('session-created')!(target);
    expect(checker.enabled).toBe(false);
  });
});

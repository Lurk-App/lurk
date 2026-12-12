import { describe, expect, it } from 'vitest';
import deCommon from '@locales/de/common.json';
import dePlayer from '@locales/de/player.json';
import enCommon from '@locales/en/common.json';
import enPlayer from '@locales/en/player.json';
import { failureText, LoadError, masterFailure, readFailure, type LoadFailure } from '@shared/loadFailure';

describe('what a master playlist answer means (the macOS app’s TwitchAPI.master)', () => {
  it('plays a 2xx answer', () => {
    expect(masterFailure(200, true)).toBeNull();
    expect(masterFailure(204, false)).toBeNull();
  });

  it('takes a live 404 as offline, a video’s 404 as not found', () => {
    expect(masterFailure(404, true)).toEqual({ kind: 'offline' });
    expect(masterFailure(404, false)).toEqual({ kind: 'notFound' });
  });

  it('takes a 403 as restricted, live or not', () => {
    expect(masterFailure(403, true)).toEqual({ kind: 'restricted' });
    expect(masterFailure(403, false)).toEqual({ kind: 'restricted' });
  });

  it('names every other status as an HTTP failure', () => {
    expect(masterFailure(500, true)).toEqual({ kind: 'http', code: 500 });
    expect(masterFailure(410, false)).toEqual({ kind: 'http', code: 410 });
    expect(masterFailure(302, true)).toEqual({ kind: 'http', code: 302 });
  });
});

describe('a failure as data across the bridge', () => {
  const failures: LoadFailure[] = [
    { kind: 'http', code: 502 },
    { kind: 'graphQL', message: 'service timeout' },
    { kind: 'invalidResponse' },
    { kind: 'notFound' },
    { kind: 'offline' },
    { kind: 'restricted' },
    { kind: 'unanswered' },
  ];

  it('reads back what was thrown, in this process and through Electron’s rejection', () => {
    for (const failure of failures) {
      const error = new LoadError(failure);
      expect(readFailure(error)).toEqual(failure);
      // What ipcRenderer.invoke rejects with: only the message survives, behind Electron's prefix.
      const remote = new Error(`Error invoking remote method 'twitch:channel': ${String(error)}`);
      expect(readFailure(remote)).toEqual(failure);
    }
  });

  it('carries no English text: the message is the marked data', () => {
    expect(new LoadError({ kind: 'http', code: 500 }).message).toBe('lurk-failure:{"kind":"http","code":500}');
  });

  it('finds no failure in errors that carry none (the page takes them as unanswered)', () => {
    expect(readFailure(new Error('net::ERR_INTERNET_DISCONNECTED'))).toBeNull();
    expect(readFailure(new TypeError('fetch failed'))).toBeNull();
    expect(readFailure(new Error("Error invoking remote method 'twitch:playback': TimeoutError"))).toBeNull();
    expect(readFailure(undefined)).toBeNull();
    expect(readFailure(null)).toBeNull();
    expect(readFailure(42)).toBeNull();
  });

  it('checks what arrives, field by field', () => {
    const remote = (json: string) =>
      new Error(`Error invoking remote method 'twitch:channel': Error: lurk-failure:${json}`);
    expect(readFailure(remote('{"kind":"http"'))).toBeNull();
    expect(readFailure(remote('{"kind":"teapot"}'))).toBeNull();
    expect(readFailure(remote('{"kind":"http","code":"500"}'))).toBeNull();
    expect(readFailure(remote('{"kind":"http","code":42}'))).toBeNull();
    expect(readFailure(remote('{"kind":"http","code":500.5}'))).toBeNull();
    expect(readFailure(remote('{"kind":"graphQL","message":"  "}'))).toBeNull();
    expect(readFailure(remote('{"kind":"graphQL"}'))).toBeNull();
    expect(readFailure(remote('null'))).toBeNull();
    // Only the known fields are kept.
    expect(readFailure(remote('{"kind":"restricted","extra":"<b>"}'))).toEqual({ kind: 'restricted' });
  });

  it('keeps Twitch’s message on one line and at most 200 characters', () => {
    const long = `first\n\tsecond ${'x'.repeat(400)}`;
    const failure = readFailure(new LoadError({ kind: 'graphQL', message: long }));
    expect(failure?.kind).toBe('graphQL');
    const message = failure?.kind === 'graphQL' ? failure.message : '';
    expect(message.startsWith('first second x')).toBe(true);
    expect(message).toHaveLength(200);
  });
});

describe('what the error screen says (the macOS app’s TwitchError texts)', () => {
  it('shows the offline panel for offline, and a text for every other cause', () => {
    expect(failureText({ kind: 'offline' })).toBeNull();
    expect(failureText({ kind: 'restricted' })).toEqual({ key: 'restricted' });
    expect(failureText({ kind: 'http', code: 500 })).toEqual({ key: 'httpError', values: { code: 500 } });
    expect(failureText({ kind: 'graphQL', message: 'service error' })).toEqual({
      key: 'twitchSays',
      values: { message: 'service error' },
    });
    expect(failureText({ kind: 'invalidResponse' })).toEqual({ key: 'invalidResponse' });
    expect(failureText({ kind: 'notFound' })).toEqual({ key: 'notFound' });
  });

  it('words no answer as the lists do', () => {
    expect(failureText({ kind: 'unanswered' })).toEqual({ key: 'common:connectionFailed' });
  });

  it('names keys of the player texts (or, prefixed, the common ones), with their values as placeholders, in both languages', () => {
    const failures: LoadFailure[] = [
      { kind: 'restricted' },
      { kind: 'http', code: 500 },
      { kind: 'graphQL', message: 'service error' },
      { kind: 'invalidResponse' },
      { kind: 'notFound' },
      { kind: 'unanswered' },
    ];
    const languages = [
      { player: dePlayer, common: deCommon },
      { player: enPlayer, common: enCommon },
    ] as { player: Record<string, unknown>; common: Record<string, unknown> }[];
    for (const texts of languages) {
      for (const failure of failures) {
        const line = failureText(failure)!;
        const [namespace, key] = line.key.startsWith('common:')
          ? [texts.common, line.key.slice('common:'.length)]
          : [texts.player, line.key];
        const text = namespace[key];
        expect(typeof text, line.key).toBe('string');
        for (const name of Object.keys(line.values ?? {})) expect(text as string).toContain(`{{${name}}}`);
      }
    }
  });

  it('words them as the macOS app does', () => {
    expect(dePlayer.restricted).toBe('Dieser Inhalt ist nur für Abonnenten oder in deiner Region nicht verfügbar.');
    expect(dePlayer.httpError).toBe('Twitch antwortete mit HTTP {{code}}.');
    expect(dePlayer.twitchSays).toBe('Twitch meldet: {{message}}');
    expect(dePlayer.invalidResponse).toBe('Unerwartete Antwort von Twitch.');
    expect(dePlayer.blockerFailed).toBe('Werbeblocker konnte diesen Stream nicht filtern – er läuft ungefiltert.');
  });
});

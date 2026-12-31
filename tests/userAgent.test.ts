import { describe, expect, it } from 'vitest';
import { lurkName, nameTable, userAgentFor, withUserAgent, type Asking, type NameRow } from '@shared/userAgent';

describe("the name Lurk's requests carry", () => {
  const page = 'lurk://app';
  const askings: [string, Asking][] = [
    ["Twitch's interface", { session: 'default', host: 'gql.twitch.tv', origin: null }],
    ['a playlist', { session: 'default', host: 'usher.ttvnw.net', origin: null }],
    ['a piece of a stream', { session: 'default', host: 'video-edge.fra02.hls.ttvnw.net', origin: page }],
    ['the chat', { session: 'default', host: 'irc-ws.chat.twitch.tv', origin: page }],
    ['a picture', { session: 'default', host: 'static-cdn.jtvnw.net', origin: page }],
    ['an emote list', { session: 'default', host: '7tv.io', origin: null }],
    ['the sign-in', { session: 'follows', host: 'id.twitch.tv', origin: null }],
    [
      'a host Lurk does not know',
      { session: 'default', host: 'twitch.tv.example', origin: 'https://twitch.tv.example' },
    ],
  ];

  it.each(askings)('is its own to everyone: %s', (_what, asking) => {
    expect(userAgentFor(asking, nameTable(lurkName('0.9.0', 'darwin')))).toBe('Lurk/0.9.0 (macOS)');
    expect(userAgentFor(asking, nameTable(lurkName('1.2.3', 'win32')))).toBe('Lurk/1.2.3 (Windows)');
    expect(userAgentFor(asking, nameTable(lurkName('1.2.3-beta.1', 'linux')))).toBe('Lurk/1.2.3-beta.1 (Linux)');
  });

  it('can differ by session, host and the page that asks, and the first row that fits counts', () => {
    const table: NameRow[] = [
      { asking: { origin: 'https://embedded.example' }, userAgent: 'embedded page' },
      { asking: { host: 'embedded.example', origin: page }, userAgent: 'its opening' },
      { asking: { session: 'other', host: 'shared.example' }, userAgent: 'other session' },
      { asking: {}, userAgent: 'everyone' },
    ];
    const name = (session: string, host: string, origin: string | null) =>
      userAgentFor({ session, host, origin }, table);
    expect(name('default', 'shared.example', 'https://embedded.example')).toBe('embedded page');
    expect(name('default', 'embedded.example', page)).toBe('its opening');
    expect(name('other', 'shared.example', null)).toBe('other session');
    expect(name('default', 'shared.example', null)).toBe('everyone');
    expect(name('default', 'embedded.example', null)).toBe('everyone');
    expect(name('default', 'www.embedded.example', page)).toBe('everyone');
  });

  it('takes the place of the one Chromium gives, with its hints, and touches nothing else', () => {
    const headers = {
      'user-agent': 'Mozilla/5.0 Chrome/156 Electron/45',
      'sec-ch-ua': '"Chromium";v="156"',
      'Sec-CH-UA-Mobile': '?0',
      'sec-ch-ua-platform': '"macOS"',
      'Client-ID': 'x',
      'X-User-Agent': 'kept',
    };
    const named = { 'Client-ID': 'x', 'X-User-Agent': 'kept', 'User-Agent': 'Lurk/0.9.0 (macOS)' };
    expect(withUserAgent(headers, 'Lurk/0.9.0 (macOS)')).toEqual(named);
    expect(withUserAgent({ 'User-Agent': 'Mozilla/5.0' }, 'Lurk')).toEqual({ 'User-Agent': 'Lurk' });
  });
});

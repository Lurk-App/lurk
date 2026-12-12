// The raid watcher's connection, with the macOS app's timings (RaidEvents.swift), on fake timers:
// Vitest's fake timers move Date.now as well, the watcher's clock.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  hermesUrl,
  raidBackoffMs,
  raidTiming,
  RaidWatcher,
  type RaidEvent,
  type RaidSocketEvents,
  type RaidWatcherOptions,
} from '@shared/raids';

interface FakeSocket {
  url: string;
  sent: string[];
  closed: boolean;
  /** Pushes the server's frames and the socket's end – always after open() has returned. */
  on: RaidSocketEvents;
}

function setup(options: Partial<RaidWatcherOptions> = {}) {
  const sockets: FakeSocket[] = [];
  const events: RaidEvent[] = [];
  const onSubscribed = vi.fn();
  let ids = 0;
  const watcher = new RaidWatcher({
    channelId: '42',
    clientId: 'client',
    newId: () => `id-${++ids}`,
    onEvent: (event) => events.push(event),
    onSubscribed,
    open: (url, on) => {
      const socket: FakeSocket = { url, sent: [], closed: false, on };
      sockets.push(socket);
      return {
        send: (text) => socket.sent.push(text),
        close: () => {
          socket.closed = true;
        },
      };
    },
    ...options,
  });
  const last = () => sockets.at(-1)!;
  return { watcher, sockets, events, onSubscribed, last };
}

const welcome = (keepaliveSec?: number) =>
  JSON.stringify({ type: 'welcome', welcome: keepaliveSec === undefined ? {} : { keepaliveSec } });
const answer = (result: string) => JSON.stringify({ type: 'subscribeResponse', subscribeResponse: { result } });
const keepalive = JSON.stringify({ type: 'keepalive' });
const serverReconnect = JSON.stringify({ type: 'reconnect' });
const raidUpdate = JSON.stringify({
  type: 'notification',
  notification: {
    pubsub: JSON.stringify({
      type: 'raid_update_v2',
      raid: { id: 'r1', target_id: '7', target_login: 'ziel', target_display_name: 'Ziel', viewer_count: 120 },
    }),
  },
});

/** The topics of the subscribe frames sent on a socket. */
const subscribes = (socket: FakeSocket) =>
  socket.sent
    .map((text) => JSON.parse(text) as { type: string; subscribe?: { pubsub?: { topic?: string } } })
    .filter((message) => message.type === 'subscribe')
    .map((message) => message.subscribe?.pubsub?.topic);

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the raid watcher connects and subscribes', () => {
  it("subscribes to the channel's raids once Twitch says welcome", async () => {
    const { watcher, sockets, last } = setup();
    watcher.start();
    expect(sockets).toHaveLength(1);
    expect(last().url).toBe(hermesUrl('client'));
    expect(last().sent).toEqual([]);
    last().on.message(welcome(10));
    expect(subscribes(last())).toEqual(['raid.42']);
    const message = JSON.parse(last().sent[0]!) as Record<string, unknown>;
    expect(message).toMatchObject({ type: 'subscribe', id: 'id-1', subscribe: { id: 'id-2', type: 'pubsub' } });
    expect(message['timestamp']).toBe(new Date(Date.now()).toISOString());
    watcher.stop();
  });

  it('hands raid events to its owner and reports a confirmed subscription', async () => {
    const { watcher, events, onSubscribed, last } = setup();
    watcher.start();
    last().on.message(welcome());
    last().on.message(answer('ok'));
    expect(onSubscribed).toHaveBeenCalledTimes(1);
    last().on.message(raidUpdate);
    expect(events).toEqual([
      {
        kind: 'update',
        id: 'r1',
        viewers: 120,
        target: { id: '7', login: 'ziel', displayName: 'Ziel', profileImageURL: null },
      },
    ]);
    // Confirmed: no second subscribe.
    await advance(raidTiming.resubscribeMs * 2);
    expect(subscribes(last())).toHaveLength(1);
    watcher.stop();
  });
});

describe('the watchdog', () => {
  it('drops a connection without any frame for more than three keepalives (15 s by default)', async () => {
    const { watcher, sockets } = setup();
    watcher.start();
    sockets[0]!.on.message(welcome());
    // Looked at every 10 s: at 40 s it is quiet for 40 s (not more than 45), at 50 s it is dead.
    await advance(49_999);
    expect(sockets[0]!.closed).toBe(false);
    await advance(1);
    expect(sockets[0]!.closed).toBe(true);
    // Then the usual pause before connecting again: 2 s.
    await advance(1_999);
    expect(sockets).toHaveLength(1);
    await advance(1);
    expect(sockets).toHaveLength(2);
    watcher.stop();
  });

  it("takes the welcome's keepalive: 10 s means dead after more than 30 s", async () => {
    const { watcher, sockets } = setup();
    watcher.start();
    sockets[0]!.on.message(welcome(10));
    await advance(30_000);
    expect(sockets[0]!.closed).toBe(false);
    await advance(10_000);
    expect(sockets[0]!.closed).toBe(true);
    await advance(2_000);
    expect(sockets).toHaveLength(2);
    // The keepalive stays for the next connection, until a welcome says otherwise.
    await advance(40_000);
    expect(sockets[1]!.closed).toBe(true);
    watcher.stop();
  });

  it('keeps a connection that sends anything at least every 15 s, frames it cannot read too', async () => {
    const { watcher, sockets } = setup();
    watcher.start();
    sockets[0]!.on.message(welcome());
    for (let round = 0; round < 20; round++) {
      await advance(15_000);
      sockets[0]!.on.message(round % 2 === 0 ? keepalive : 'not json');
    }
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closed).toBe(false);
    watcher.stop();
  });

  it('gives a new connection its own grace period, welcome or not', async () => {
    const { watcher, sockets } = setup();
    watcher.start();
    sockets[0]!.on.message(welcome());
    // Dead at the look at 50 s; the next connection opens 2 s later and Twitch never answers it.
    await advance(50_000);
    expect(sockets[0]!.closed).toBe(true);
    await advance(2_000);
    expect(sockets).toHaveLength(2);
    // Quiet since it opened at 52 s (as the macOS app's connect), not since the old welcome at 0 s:
    // the looks at 60 s and 90 s keep it (8 s and 38 s), the one at 100 s drops it (48 s > 45 s).
    await advance(8_000);
    expect(sockets[1]!.closed).toBe(false);
    await advance(30_000);
    expect(sockets[1]!.closed).toBe(false);
    await advance(9_999);
    expect(sockets[1]!.closed).toBe(false);
    await advance(1);
    expect(sockets[1]!.closed).toBe(true);
    watcher.stop();
  });

  it('counts the time asleep: after a jump of the clock it reconnects at the next look', async () => {
    const { watcher, sockets } = setup();
    watcher.start();
    sockets[0]!.on.message(welcome());
    await advance(5_000);
    // The machine sleeps for two minutes: the wall clock jumps, no timer ran meanwhile.
    vi.setSystemTime(Date.now() + 120_000);
    await advance(5_000);
    expect(sockets[0]!.closed).toBe(true);
    await advance(2_000);
    expect(sockets).toHaveLength(2);
    watcher.stop();
  });
});

describe('a refused subscription', () => {
  it('is asked again 5 s later, three subscribe frames per connection at most, and the connection stays', async () => {
    const { watcher, sockets } = setup();
    watcher.start();
    const socket = sockets[0]!;
    socket.on.message(welcome());
    socket.on.message(answer('error'));
    await advance(4_999);
    expect(subscribes(socket)).toHaveLength(1);
    await advance(1);
    expect(subscribes(socket)).toHaveLength(2);
    socket.on.message(answer('error'));
    await advance(5_000);
    expect(subscribes(socket)).toHaveLength(3);
    socket.on.message(answer('error'));
    // As the macOS app: no fourth, and the connection stays open without a subscription; its
    // keepalives keep the watchdog quiet.
    for (let round = 0; round < 8; round++) {
      await advance(15_000);
      socket.on.message(keepalive);
    }
    expect(subscribes(socket)).toHaveLength(3);
    expect(socket.closed).toBe(false);
    expect(sockets).toHaveLength(1);
    watcher.stop();
  });

  it('is asked three times again on a new connection', async () => {
    const { watcher, sockets } = setup();
    watcher.start();
    sockets[0]!.on.message(welcome());
    for (let ask = 0; ask < 3; ask++) {
      sockets[0]!.on.message(answer('error'));
      await advance(5_000);
    }
    expect(subscribes(sockets[0]!)).toHaveLength(3);
    sockets[0]!.on.message(serverReconnect);
    sockets[1]!.on.message(welcome());
    for (let ask = 0; ask < 3; ask++) {
      sockets[1]!.on.message(answer('error'));
      await advance(5_000);
    }
    expect(subscribes(sockets[1]!)).toHaveLength(3);
    watcher.stop();
  });

  it('asked again for an old connection, sends nothing on the new one', async () => {
    const { watcher, sockets } = setup();
    watcher.start();
    sockets[0]!.on.message(welcome());
    sockets[0]!.on.message(answer('error'));
    await advance(1_000);
    sockets[0]!.on.message(serverReconnect);
    sockets[1]!.on.message(welcome());
    await advance(10_000);
    expect(subscribes(sockets[0]!)).toHaveLength(1);
    expect(subscribes(sockets[1]!)).toHaveLength(1);
    watcher.stop();
  });
});

describe('connecting again', () => {
  it('waits 2, 4, 8, 16, 32, then 60 s while connections fail; a welcome starts over at 2 s', async () => {
    expect([1, 2, 3, 4, 5, 6, 7, 10].map(raidBackoffMs)).toEqual([
      2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000,
    ]);
    const { watcher, sockets, last } = setup();
    watcher.start();
    for (const pause of [2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]) {
      const count = sockets.length;
      last().on.close();
      await advance(pause - 1);
      expect(sockets).toHaveLength(count);
      await advance(1);
      expect(sockets).toHaveLength(count + 1);
    }
    last().on.message(welcome());
    last().on.close();
    const count = sockets.length;
    await advance(2_000);
    expect(sockets).toHaveLength(count + 1);
    watcher.stop();
  });

  it("follows Twitch's reconnect at once, and it is no failure", async () => {
    const { watcher, sockets, last } = setup();
    watcher.start();
    // One failure: the next pause would be 4 s.
    sockets[0]!.on.close();
    await advance(2_000);
    expect(sockets).toHaveLength(2);
    sockets[1]!.on.message(serverReconnect);
    expect(sockets[1]!.closed).toBe(true);
    expect(sockets).toHaveLength(3);
    // Still one failure before: the next is the second, 4 s.
    last().on.close();
    await advance(3_999);
    expect(sockets).toHaveLength(3);
    await advance(1);
    expect(sockets).toHaveLength(4);
    watcher.stop();
  });

  it('ignores a late close or frame of a connection it let go of', async () => {
    const { watcher, sockets, events } = setup();
    watcher.start();
    const old = sockets[0]!;
    old.on.message(welcome());
    await advance(50_000);
    expect(old.closed).toBe(true);
    // Chromium may report the end of a half-open socket much later; during the pause and after it.
    old.on.close();
    old.on.message(raidUpdate);
    await advance(2_000);
    expect(sockets).toHaveLength(2);
    old.on.close();
    old.on.message(welcome());
    old.on.message(raidUpdate);
    sockets[1]!.on.message(welcome());
    await advance(40_000);
    expect(sockets).toHaveLength(2);
    expect(events).toEqual([]);
    expect(subscribes(old)).toHaveLength(1);
    watcher.stop();
  });
});

describe('the ad blocker', () => {
  it('is asked before every connect', async () => {
    const blockedBy = vi.fn(() => Promise.resolve(null));
    const { watcher, sockets, last } = setup({ blockedBy });
    watcher.start();
    expect(blockedBy).toHaveBeenCalledWith(hermesUrl('client'));
    expect(sockets).toHaveLength(0);
    await advance(0);
    expect(sockets).toHaveLength(1);
    last().on.close();
    await advance(2_000);
    expect(blockedBy).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(2);
    last().on.message(serverReconnect);
    await advance(0);
    expect(blockedBy).toHaveBeenCalledTimes(3);
    expect(sockets).toHaveLength(3);
    watcher.stop();
  });

  it('ends the watcher silently when a rule matches, also one that arrives later', async () => {
    const rules: (string | null)[] = [null, '||hermes.twitch.tv^'];
    const blockedBy = vi.fn(() => Promise.resolve(rules.shift() ?? null));
    const { watcher, sockets, last } = setup({ blockedBy });
    watcher.start();
    await advance(0);
    expect(sockets).toHaveLength(1);
    last().on.close();
    await advance(2_000);
    expect(blockedBy).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    await advance(5 * 60_000);
    expect(blockedBy).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(1);
  });

  it('connects as before when the question fails', async () => {
    const { watcher, sockets } = setup({ blockedBy: () => Promise.reject(new Error('no answer')) });
    watcher.start();
    await advance(0);
    expect(sockets).toHaveLength(1);
    watcher.stop();
  });
});

// Decision D2: the player starts the watcher once the stream plays and keeps it until it leaves the
// channel; nothing the stream does – a dead connection, a refusal, Twitch moving it, an answer that
// the stream ended – may end it. Only stop() does.
describe('the scope: only stop() ends the watcher', () => {
  it('keeps connecting through a dead connection, refusals, a move and failures', async () => {
    const { watcher, sockets, last } = setup();
    watcher.start();
    last().on.message(welcome());
    // Dead at the look at 50 s, connected again 2 s later.
    await advance(52_000);
    expect(sockets).toHaveLength(2);
    last().on.message(welcome());
    for (let ask = 0; ask < 3; ask++) {
      last().on.message(answer('error'));
      await advance(5_000);
    }
    // Twitch moves it, then two connections fail.
    last().on.message(serverReconnect);
    last().on.close();
    await advance(2_000);
    last().on.close();
    await advance(4_000);
    expect(sockets).toHaveLength(5);
    expect(last().closed).toBe(false);
    last().on.message(welcome());
    expect(subscribes(last())).toEqual(['raid.42']);
    // Only the watchdog's timer runs.
    expect(vi.getTimerCount()).toBe(1);
    watcher.stop();
  });

  it('ends for good on stop(): the connection closes, no timer is left, nothing opens later', async () => {
    const { watcher, sockets, last } = setup();
    watcher.start();
    last().on.message(welcome());
    last().on.message(answer('error'));
    watcher.stop();
    expect(last().closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await advance(5 * 60_000);
    expect(sockets).toHaveLength(1);
    expect(subscribes(last())).toHaveLength(1);
  });

  it('opens nothing when stopped during the pause or while the ad blocker answers', async () => {
    const paused = setup();
    paused.watcher.start();
    paused.last().on.close();
    await advance(1_000);
    paused.watcher.stop();
    expect(vi.getTimerCount()).toBe(0);
    await advance(60_000);
    expect(paused.sockets).toHaveLength(1);

    let answerNow: (rule: string | null) => void = () => undefined;
    const asking = setup({ blockedBy: () => new Promise((resolve) => (answerNow = resolve)) });
    asking.watcher.start();
    asking.watcher.stop();
    answerNow(null);
    await advance(60_000);
    expect(asking.sockets).toHaveLength(0);
  });
});

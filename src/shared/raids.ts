// Raids, as twitch.tv learns of them: Twitch's event channel (Hermes), topic `raid.<channel id>`.
// Port of RaidEvents from the native macOS app (lurk-macos, Sources/Lurk/RaidEvents.swift).

import type { ChannelRef } from './models';

export type RaidEvent =
  | { kind: 'update'; id: string; target: ChannelRef; viewers: number }
  | { kind: 'go'; id: string; target: ChannelRef }
  | { kind: 'cancel'; id: string };

export const hermesUrl = (clientId: string) => `wss://hermes.twitch.tv/v1?clientId=${encodeURIComponent(clientId)}`;

export function subscribeMessage(channelId: string, id: () => string, now: Date = new Date()): string {
  return JSON.stringify({
    type: 'subscribe',
    id: id(),
    timestamp: now.toISOString(),
    subscribe: { id: id(), type: 'pubsub', pubsub: { topic: `raid.${channelId}` } },
  });
}

/** Reads `raid_update_v2`, `raid_go_v2` and `raid_cancel_v2`. */
export function parseRaid(payload: string): RaidEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return null;
  }
  const body = (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>;
  const type = typeof body['type'] === 'string' ? body['type'] : null;
  const raid = (typeof body['raid'] === 'object' && body['raid'] !== null ? body['raid'] : {}) as Record<
    string,
    unknown
  >;
  const id = typeof raid['id'] === 'string' ? raid['id'] : null;
  if (!type || !id) return null;
  if (type.startsWith('raid_cancel')) return { kind: 'cancel', id };
  const targetId = raid['target_id'];
  const login = raid['target_login'];
  if (typeof targetId !== 'string' || typeof login !== 'string') return null;
  const target: ChannelRef = {
    id: targetId,
    login,
    displayName: typeof raid['target_display_name'] === 'string' ? raid['target_display_name'] : login,
    profileImageURL: typeof raid['target_profile_image'] === 'string' ? raid['target_profile_image'] : null,
  };
  if (type.startsWith('raid_go')) return { kind: 'go', id, target };
  if (type.startsWith('raid_update')) {
    return { kind: 'update', id, target, viewers: typeof raid['viewer_count'] === 'number' ? raid['viewer_count'] : 0 };
  }
  return null;
}

/** Hermes envelopes: what a received frame means for the client. */
export type HermesFrame =
  | { kind: 'welcome'; keepaliveSeconds: number | null }
  | { kind: 'subscribed'; ok: boolean }
  | { kind: 'event'; event: RaidEvent }
  | { kind: 'reconnect' }
  | { kind: 'other' };

export function parseHermes(frame: string): HermesFrame {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(frame) as Record<string, unknown>;
  } catch {
    return { kind: 'other' };
  }
  const part = (key: string) =>
    typeof json[key] === 'object' && json[key] !== null ? (json[key] as Record<string, unknown>) : {};
  switch (json['type']) {
    case 'welcome': {
      const seconds = part('welcome')['keepaliveSec'];
      return { kind: 'welcome', keepaliveSeconds: typeof seconds === 'number' && seconds > 0 ? seconds : null };
    }
    case 'subscribeResponse':
      return { kind: 'subscribed', ok: part('subscribeResponse')['result'] === 'ok' };
    case 'notification': {
      const payload = part('notification')['pubsub'];
      const event = typeof payload === 'string' ? parseRaid(payload) : null;
      return event ? { kind: 'event', event } : { kind: 'other' };
    }
    case 'reconnect':
      return { kind: 'reconnect' };
    default:
      return { kind: 'other' };
  }
}

/**
 * The macOS app's timings (RaidEvents.swift). After sleep or a network change the connection often
 * dies without a word, so the watcher looks every 10 s: without any frame for more than three of
 * Twitch's keepalives (15 s unless the welcome says otherwise) the connection counts as dead.
 */
export const raidTiming = {
  defaultKeepaliveSeconds: 15,
  watchdogMs: 10_000,
  missedKeepalives: 3,
  /** A refused subscription is asked again after this … */
  resubscribeMs: 5_000,
  /** … up to this many subscribe frames per connection (the first and two more). */
  maxSubscribes: 3,
} as const;

/** The wait before the next connect after `failures` failures in a row: 2, 4, 8, 16, 32, then 60 s. */
export function raidBackoffMs(failures: number): number {
  return Math.min(60, 2 ** Math.min(failures, 6)) * 1000;
}

/** A WebSocket as the watcher needs it; shared code names no DOM type. */
export interface RaidSocket {
  send(text: string): void;
  close(): void;
}

/** What a socket reports: text frames (binary ones are left out, as on macOS) and its end. */
export interface RaidSocketEvents {
  message(text: string): void;
  close(): void;
}

export interface RaidWatcherOptions {
  channelId: string;
  clientId: string;
  onEvent(event: RaidEvent): void;
  /** Twitch confirmed the subscription. */
  onSubscribed?(): void;
  /** Opens a socket; its events must arrive after this returns, as a real WebSocket's do. */
  open(url: string, on: RaidSocketEvents): RaidSocket;
  newId(): string;
  /**
   * Asked before every connect: the rule that blocks the address, or null. A rule stops the watcher
   * for good, silently; a failed question connects as before.
   */
  blockedBy?(url: string): Promise<string | null>;
  /** Wall-clock time (ms), as the macOS app's Date(): it moves on during sleep. */
  now?(): number;
}

/**
 * Listens to the raids of one channel. Port of RaidEvents from the native macOS app: connects,
 * subscribes after Twitch's welcome, asks a refused subscription again, connects again with a
 * growing pause (2 s up to a minute) after a failure or a dead connection, and at once when Twitch
 * asks for it (`reconnect`). Only stop() ends it. Every handler checks that its socket is still the
 * current one, so a late frame or close of an old socket does nothing.
 *
 * Desktop only: the ad blocker is asked before every connect (the macOS app's filter never sees
 * WebSockets); a rule that matches ends the watcher without a word.
 */
export class RaidWatcher {
  private readonly url: string;
  private readonly now: () => number;
  private stopped = true;
  private socket: RaidSocket | null = null;
  private failures = 0;
  private subscribeAttempts = 0;
  private lastMessage = 0;
  private keepaliveSeconds: number = raidTiming.defaultKeepaliveSeconds;
  private connects = 0;
  private watchdog: ReturnType<typeof setInterval> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private readonly resubscribes = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly options: RaidWatcherOptions) {
    this.url = hermesUrl(options.clientId);
    this.now = options.now ?? Date.now;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
    this.watchdog = setInterval(() => {
      if (this.stopped || !this.socket) return;
      const deadAfterMs = this.keepaliveSeconds * raidTiming.missedKeepalives * 1000;
      if (this.now() - this.lastMessage > deadAfterMs) this.reconnect();
    }, raidTiming.watchdogMs);
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.watchdog);
    this.watchdog = undefined;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.detach();
  }

  private connect(): void {
    if (this.stopped) return;
    const ask = this.options.blockedBy;
    if (!ask) {
      this.open();
      return;
    }
    // Only the latest question counts, and only while the watcher runs.
    const connect = ++this.connects;
    const current = () => !this.stopped && connect === this.connects;
    void ask(this.url).then(
      (rule) => {
        if (!current()) return;
        if (rule === null) this.open();
        else this.stop();
      },
      () => {
        if (current()) this.open();
      },
    );
  }

  private open(): void {
    this.lastMessage = this.now();
    this.subscribeAttempts = 0;
    let socket: RaidSocket | null = null;
    try {
      socket = this.options.open(this.url, {
        message: (text) => {
          if (socket !== null && this.socket === socket) this.handle(socket, text);
        },
        close: () => {
          if (socket !== null && this.socket === socket) this.reconnect();
        },
      });
    } catch {
      // Not even opened (a malformed address, say): a failure like any other.
      this.scheduleConnect();
      return;
    }
    this.socket = socket;
  }

  private handle(socket: RaidSocket, text: string): void {
    // Every frame is a sign of life, keepalives included, read or not.
    this.lastMessage = this.now();
    const frame = parseHermes(text);
    switch (frame.kind) {
      case 'welcome':
        this.failures = 0;
        if (frame.keepaliveSeconds !== null) this.keepaliveSeconds = frame.keepaliveSeconds;
        this.subscribe(socket);
        break;
      case 'subscribed':
        if (frame.ok) {
          this.options.onSubscribed?.();
        } else if (this.subscribeAttempts < raidTiming.maxSubscribes) {
          // Refused: wait a moment and ask again on the same connection.
          const timer = setTimeout(() => {
            this.resubscribes.delete(timer);
            if (this.socket === socket) this.subscribe(socket);
          }, raidTiming.resubscribeMs);
          this.resubscribes.add(timer);
        }
        break;
      case 'event':
        this.options.onEvent(frame.event);
        break;
      case 'reconnect':
        // Twitch moves the connection: at once, and it is no failure.
        this.detach();
        this.connect();
        break;
      case 'other':
        break;
    }
  }

  private subscribe(socket: RaidSocket): void {
    this.subscribeAttempts += 1;
    socket.send(subscribeMessage(this.options.channelId, () => this.options.newId(), new Date(this.now())));
  }

  /** Lets go of the current socket: from here on its frames and its close do nothing. */
  private detach(): void {
    const socket = this.socket;
    this.socket = null;
    for (const timer of this.resubscribes) clearTimeout(timer);
    this.resubscribes.clear();
    socket?.close();
  }

  /** A failed or dead connection: let go of it and connect again after a growing pause. */
  private reconnect(): void {
    if (this.stopped) return;
    this.detach();
    this.scheduleConnect();
  }

  private scheduleConnect(): void {
    this.failures += 1;
    clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.connect();
    }, raidBackoffMs(this.failures));
  }
}

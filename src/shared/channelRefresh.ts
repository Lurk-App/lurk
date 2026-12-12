// A live channel's details asked again while its stream plays: title, category, viewers, uptime.
// Port of the refresh in startBackgroundWork of the native macOS app's PlayerModel (lurk-macos,
// Sources/Lurk/PlayerModel.swift). Not tied to a provider: the caller passes the question (Twitch
// now, Kick later).

/** Between two questions, as in the macOS app. */
export const channelRefreshSeconds = 60;

export interface ChannelRefreshOptions<T> {
  /** Asks the provider for the channel; null when it does not know it (nothing changes then). */
  load: () => Promise<T | null>;
  /** A fresh answer, also one without a stream (the channel went offline). */
  apply: (value: T) => void;
  /** Ends the refresh (the player left or started anew); a pending wait ends at once. */
  signal: AbortSignal;
  seconds?: number;
  sleep?: (seconds: number, signal: AbortSignal) => Promise<void>;
}

/** Waits `seconds`, or less once `signal` ends the refresh. */
function defaultSleep(seconds: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, seconds * 1000);
    signal.addEventListener('abort', done);
  });
}

/**
 * As the macOS app: it waits first, so the first question comes a minute after the start; the next
 * a minute after each answer, never two at a time. A failed question changes nothing and is not
 * reported; the next one follows a minute later.
 */
export async function refreshEvery<T>(options: ChannelRefreshOptions<T>): Promise<void> {
  const { load, apply, signal } = options;
  const seconds = options.seconds ?? channelRefreshSeconds;
  const sleep = options.sleep ?? defaultSleep;
  while (!signal.aborted) {
    await sleep(seconds, signal);
    if (signal.aborted) return;
    let value: T | null;
    try {
      value = await load();
    } catch {
      continue;
    }
    if (value !== null && !signal.aborted) apply(value);
  }
}

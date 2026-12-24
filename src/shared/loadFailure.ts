// Why a stream or a video could not be loaded, as data (part 9a). Port of the macOS app's
// TwitchError (lurk-macos, Sources/Lurk/TwitchAPI.swift): the main process and the player's engine
// report what Twitch answered, and the page translates it – no English text crosses the bridge.
//
// Electron keeps only an error's message when it rejects a call across the bridge (prefixed with
// "Error invoking remote method …"), so a failure travels as a marked JSON text inside that message
// and is read back, checked, on the page.

export type LoadFailure =
  /** Twitch answered with this HTTP status (for a stream's playlist: other than 403 and 404). */
  | { kind: 'http'; code: number }
  /** Twitch's GraphQL interface answered with this message. */
  | { kind: 'graphQL'; message: string }
  /** An answer Lurk cannot read: no data, unreadable JSON, a playlist without variants or too large. */
  | { kind: 'invalidResponse' }
  /** No such channel or video, or Twitch gives no session for it. */
  | { kind: 'notFound' }
  /** A live channel's playlist is gone (usher's 404): the stream ended meanwhile. */
  | { kind: 'offline' }
  /** For subscribers only, or not available in this region (usher's 403). */
  | { kind: 'restricted' }
  /**
   * No answer of Twitch's: no connection, a timeout – an error that carries no failure. The page
   * makes this one itself (readFailure finds none); only the search sends it, for one half of its
   * answer (SearchResults).
   */
  | { kind: 'unanswered' };

/** Twitch's GraphQL message is shown as it is, but never longer than this. */
const maxMessageLength = 200;
const marker = 'lurk-failure:';

/**
 * What the status of a master playlist request means (the macOS app's TwitchAPI.master): a 404 is a
 * live channel gone offline, or a video not found; a 403 is restricted content; any other status
 * outside 2xx an HTTP failure. Null for success.
 */
export function masterFailure(status: number, live: boolean): LoadFailure | null {
  if (status >= 200 && status < 300) return null;
  if (status === 404) return live ? { kind: 'offline' } : { kind: 'notFound' };
  if (status === 403) return { kind: 'restricted' };
  return { kind: 'http', code: status };
}

/** A failure as an error, for the main process and the engine to throw. */
export class LoadError extends Error {
  constructor(readonly failure: LoadFailure) {
    super(`${marker}${JSON.stringify(failure)}`);
    this.name = 'LoadError';
  }
}

/** A failure as it may arrive: checked field by field, anything else is no failure. */
function checked(value: unknown): LoadFailure | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  switch (raw['kind']) {
    case 'http': {
      const code = raw['code'];
      return typeof code === 'number' && Number.isInteger(code) && code >= 100 && code <= 599
        ? { kind: 'http', code }
        : null;
    }
    case 'graphQL': {
      const message = typeof raw['message'] === 'string' ? raw['message'].replace(/\s+/g, ' ').trim() : '';
      return message ? { kind: 'graphQL', message: message.slice(0, maxMessageLength) } : null;
    }
    case 'invalidResponse':
      return { kind: 'invalidResponse' };
    case 'notFound':
      return { kind: 'notFound' };
    case 'offline':
      return { kind: 'offline' };
    case 'restricted':
      return { kind: 'restricted' };
    case 'unanswered':
      return { kind: 'unanswered' };
    default:
      return null;
  }
}

/**
 * The failure an error carries – thrown here, or rejected through the bridge with Electron's prefix
 * – or null for any other error (no connection, a timeout: the page takes it as `unanswered`).
 */
export function readFailure(error: unknown): LoadFailure | null {
  if (error instanceof LoadError) return checked(error.failure);
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const at = text.indexOf(marker);
  if (at < 0) return null;
  try {
    return checked(JSON.parse(text.slice(at + marker.length)));
  } catch {
    return null;
  }
}

/** A text of the `player` namespace (or, prefixed, of `common`) and its values. */
export interface FailureText {
  key: 'restricted' | 'httpError' | 'twitchSays' | 'invalidResponse' | 'notFound' | 'common:connectionFailed';
  values?: Record<string, string | number>;
}

/**
 * What the player's error screen says under its title (the macOS app's errorDescription); null for
 * `offline`, which shows the offline panel instead. No answer at all is worded as every list words it
 * (the macOS app shows the system's message there).
 */
export function failureText(failure: LoadFailure): FailureText | null {
  switch (failure.kind) {
    case 'offline':
      return null;
    case 'restricted':
      return { key: 'restricted' };
    case 'http':
      return { key: 'httpError', values: { code: failure.code } };
    case 'graphQL':
      return { key: 'twitchSays', values: { message: failure.message } };
    case 'invalidResponse':
      return { key: 'invalidResponse' };
    case 'notFound':
      return { key: 'notFound' };
    case 'unanswered':
      return { key: 'common:connectionFailed' };
  }
}

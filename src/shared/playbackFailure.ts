// What the player does when a live stream fails. Port of the failure ladder of the macOS app's
// PlayerModel.itemStatusChanged (lurk-macos, Sources/Lurk/PlayerModel.swift), for hls.js:
// AVPlayer reports a failed item only after its own retries, so Lurk first lets hls.js retry and
// then restarts or recovers it a bounded number of times; only what is left reaches the ladder.
//
// The ladder, in the macOS app's order:
// 1. an ad at the stream's live edge: hide it, as if playback had reached the break;
// 2. the second source plays: back to the first, without the second source from then on;
// 3. the filter prunes what plays: play it unfiltered (any failure while filtering counts, as on
//    macOS: the filter is the one thing Lurk adds to Twitch's playlists);
// 4. the ad-break switch shows another channel: back to the stream;
// 5. the error screen.
// Two deviations keep it from looping (DESIGN.md): the second source is dropped before hiding, and
// rebuilds after failures are capped. hls.js imports nothing here: its error names are strings.

/** What a fatal hls.js error says about the stream, for the choice between a restart and the ladder. */
export type FailureKind =
  /** No answer, a timeout or a server error: worth loading again. */
  | 'network'
  /** Twitch answers 4xx: the session or the playlist is gone; loading again does not help. */
  | 'gone'
  /** The picture's pipeline: worth recovering the media element. */
  | 'media'
  /** An empty or unreadable playlist while the filter prunes it. */
  | 'filter'
  /** Anything recovery cannot fix (codecs, the demuxer, an internal exception). */
  | 'other';

/**
 * The kind of a fatal hls.js error (its `type`, `details` and the HTTP code of the failed request,
 * 0 for a request without an answer). `filtering`: the playlist filter prunes what plays.
 */
export function classifyFatal(error: {
  type: string;
  details: string;
  code?: number | undefined;
  filtering: boolean;
}): FailureKind {
  const { type, details, code } = error;
  if (type === 'networkError') {
    if (details === 'levelEmptyError' || details === 'levelParsingError') return error.filtering ? 'filter' : 'network';
    if (code !== undefined && code >= 400 && code <= 499) return 'gone';
    return 'network';
  }
  if (type === 'mediaError') {
    // Recovering the media element cannot change what the system can decode.
    if (details === 'manifestIncompatibleCodecsError' || details === 'bufferIncompatibleCodecsError') return 'other';
    return 'media';
  }
  // muxError, keySystemError, otherError (an internal exception).
  return 'other';
}

/** How often something may be done within a time window: `limit` times per `windowMs`. */
export class RecoveryBudget {
  private taken: number[] = [];

  constructor(
    readonly limit: number,
    readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Whether one more is allowed now (nothing is taken). */
  get available(): boolean {
    this.forget();
    return this.taken.length < this.limit;
  }

  /** How many were taken within the window – after a take, its place (1 for the first). */
  get used(): number {
    this.forget();
    return this.taken.length;
  }

  /** Takes one; false when `limit` were already taken within the last `windowMs`. */
  take(): boolean {
    if (!this.available) return false;
    this.taken.push(this.now());
    return true;
  }

  private forget(): void {
    const now = this.now();
    this.taken = this.taken.filter((at) => now - at < this.windowMs);
  }
}

/** Fatal network errors restarted per hls.js instance: 2 in 30 s, after 1 s and then 3 s. */
export const networkRestarts = { limit: 2, windowMs: 30_000 } as const;
export const networkRestartDelaysMs = [1000, 3000] as const;
/** Fatal media errors recovered per hls.js instance: 2 in 10 s (the second also swaps the audio codec). */
export const mediaRecoveries = { limit: 2, windowMs: 10_000 } as const;
/** Rebuilds after failures (the ladder's and a failed hide's resume), per player: 4 in 60 s. */
export const failureRebuilds = { limit: 4, windowMs: 60_000 } as const;
/**
 * An empty filtered playlist (only ads so far) is asked again every 1.5 s for up to 12 s before it
 * is handed on, as the macOS app's PlaylistGateway waits for content (8 × 1.5 s).
 */
export const emptyPlaylistRetryMs = 1500;
export const emptyPlaylistWaitMs = 12_000;
/**
 * A live playlist without a new segment for this long counts as a failure. AVPlayer fails such a
 * stream by itself, after about 1.5 × the target duration (the macOS app's HLSPruner notes it):
 * about 9 s, as Twitch's live playlists declare 6 s (measured 2026-12-12). hls.js waits for ever
 * (`liveMaxUnchangedPlaylistRefresh` is Infinity). Lurk waits longer than AVPlayer (D8, DESIGN.md):
 * hls.js plays on from its buffer meanwhile, and a short hiccup at Twitch should not count as a
 * failure – while the filter prunes, every failure blames the filter.
 */
export const playlistStallMs = 30_000;
/**
 * A player that has got nothing to play for this long has failed: no playlist since it was attached, or
 * no segment since it asked for one that has not come. hls.js gives up on neither: it leaves a failing
 * live segment out and asks for the next, breaks off an answer that does not end and asks anew at the
 * live edge, and where it does report a fatal error, the next comes too late for the restarts to run out
 * (networkRestarts). Longer than playlistStallMs, because hls.js gets over one bad address by itself,
 * only slowly: it takes the next segment or another quality 32 s after a segment's first 5xx, the live
 * edge 34 s after it asked for a segment whose answer does not end (later behind the live edge, see
 * pictureStandsMs), and another quality 33 s after it first asked for a playlist that gets no answer
 * (measured 2026-12-24). An error screen over a stream about to go on would be worse than the spinner.
 *
 * A video's segments are five times as long as a live stream's: ten seconds in 1080p are 10 MB, two
 * minutes on a line of 80 kB/s, and they come. The main process gives up those that do not (segmentWaitMs),
 * so the time a video's segment loads counts only once it has failed, and then no more of it than that
 * wait: it may have come well for minutes before the line had a gap, and the next request gets it. If none
 * gets an answer, the video has failed with the second one given up, after 60 to 80 s; if each brings a part
 * and then stops, after up to about two minutes, or later in a quality chosen by hand that is too much for the
 * line: twice the time the part takes and up to a minute each (up to about seven minutes for 1080p at 60 kB/s).
 */
export const nothingArrivesMs = 45_000;
/** How long the main process waits while a video's segment brings next to nothing (fetchSegment). */
export const segmentWaitMs = 30_000;
/** What is still to be played (seconds) below which the picture counts as standing still. */
export const playedOutSeconds = 1;
/**
 * Missing segments are a failure only once the picture has stood for this long as well. After a pause it
 * runs far behind the live edge, with up to 100 s loaded. hls.js then gives up an answer that does not
 * end only when all of that has played – it jumps to the live edge once the picture stands and its place
 * has left the playlist –, however long it has waited by then, and plays on up to 6 s later (measured
 * 2026-12-24).
 */
export const pictureStandsMs = 20_000;

/** Why the stall watchdog gives an attached stream up; the causes reported with onFatal. */
export type StallCause = 'playlistStalled' | 'segmentsStalled';

/**
 * What the stall watchdog knows of one attached stream (its clock is the caller's). Segments are
 * judged from the first one asked for that has not come, never by how long none has come: with a full
 * buffer, in a break the filter removes, at the end of a stream or in a window whose media the system
 * holds back none is asked for, and nothing is wrong. Why one does not come makes no difference: a
 * request hls.js breaks off itself, to ask for another, brings no more than one that fails.
 */
export class StallWatch {
  /** The number after the playlist's last segment; null before its first answer. */
  private end: number | null = null;
  private ended = false;
  private inBreak = false;
  /** When the playlist last brought something new, or the stream was attached. */
  private grewAt: number;
  /** Since when segments are awaited (the first asked for since the last one came); null while none is. */
  private askedAt: number | null = null;
  /** How long the segment on its way in a video had been loading at the last look. */
  private loadedFor = 0;
  /** Since when the picture has had nothing left to play; null while it has. */
  private stoodAt: number | null = null;

  /** `live`: its playlist grows, until it ends; a video's is read once. */
  constructor(
    private readonly live: boolean,
    now: number,
  ) {
    this.grewAt = now;
  }

  /**
   * The playlist was read: the number after its last segment (media sequence plus count), its end tag,
   * and whether the filter removes a break at its live edge.
   */
  playlistRead(end: number, ended: boolean, now: number, inBreak = false): void {
    // Only now is there a next segment to ask for; hls.js may have given up the last one before the break.
    if (this.inBreak && !inBreak && this.askedAt !== null) this.askedAt = now;
    this.inBreak = inBreak;
    if (end !== this.end) {
      this.end = end;
      this.grewAt = now;
    }
    this.ended = ended;
  }

  segmentAsked(now: number): void {
    this.askedAt ??= now;
  }

  segmentArrived(): void {
    this.askedAt = null;
  }

  /**
   * The picture is not to move now (paused, hidden), could not be watched, or goes on elsewhere (a
   * seek) or in another quality: every clock starts again.
   */
  startAgain(now: number): void {
    this.grewAt = now;
    if (this.askedAt !== null) this.askedAt = now;
    this.stoodAt = null;
  }

  /**
   * Whether the stream has failed, asked every few seconds; `ahead`: how many seconds are still to be
   * played. `loadingMs`: how much of the time the segment now on its way has been loading.
   */
  stalled(now: number, ahead: number, loadingMs = 0): StallCause | null {
    if (ahead >= playedOutSeconds) this.stoodAt = null;
    else this.stoodAt ??= now;
    if (this.end === null) return now - this.grewAt >= nothingArrivesMs ? 'playlistStalled' : null;
    // A stream that is over gets no new segment, and nothing is wrong. The last ones can still fail.
    if (this.live && !this.ended && now - this.grewAt >= playlistStallMs) return 'playlistStalled';
    const slowMs = this.live ? 0 : loadingMs;
    // With more than 25 s still to be played the 20 s end last in any case, so nothing is late yet. When a
    // choice by hand finds that much loaded, hls.js even drops the segment on its way and asks for none until
    // less is.
    if (this.askedAt !== null && ahead * 1000 >= nothingArrivesMs - pictureStandsMs) this.askedAt = now;
    // The segment that was on its way at the last look has failed, or hls.js gave it up for another.
    if (this.askedAt !== null && slowMs < this.loadedFor) {
      this.askedAt += Math.max(0, Math.min(this.loadedFor, now - this.askedAt) - segmentWaitMs);
    }
    this.loadedFor = slowMs;
    const missing = this.askedAt !== null && now - this.askedAt - slowMs >= nothingArrivesMs;
    const stands = this.stoodAt !== null && now - this.stoodAt >= pictureStandsMs;
    return missing && stands ? 'segmentsStalled' : null;
  }
}

/**
 * Whether a playlist read in the background has stopped growing: its reads span more than
 * playlistStallMs without a new segment. Judged by the reads alone, so a reader the system throttles
 * (it reads seldom, but sees the growth when it does) never counts as stalled, and an ended playlist
 * never does either.
 */
export class ReadGrowth {
  private end: number | null = null;
  private grewAt = 0;
  private readAt = 0;
  private ended = false;

  /** A successful read at `at` (ms): the number after its last segment (media sequence plus count), its end tag. */
  note(end: number, ended: boolean, at: number): void {
    if (end !== this.end) {
      this.end = end;
      this.grewAt = at;
    }
    this.readAt = at;
    this.ended = ended;
  }

  get stalled(): boolean {
    return this.end !== null && !this.ended && this.readAt - this.grewAt > playlistStallMs;
  }
}

/**
 * hls.js's `shouldRetry` for playlists and segments: what hls.js decides (`retry`), and also a
 * request without any answer (code 0: main's 10 s abort, a dropped connection, a refused segment
 * request), which hls.js retries only while the browser reports being offline.
 */
export function retryUnanswered(
  config: { maxNumRetry: number } | null | undefined,
  count: number,
  _isTimeout: boolean,
  response: { code?: number } | undefined,
  retry: boolean,
): boolean {
  return retry || (config != null && response?.code === 0 && count < config.maxNumRetry);
}

export type FallbackStep =
  /** A failure while the break is already hidden: it stays hidden, its end read in the background. */
  | 'hideAfterFailure'
  /** The stream is over: the page asks Twitch what the channel shows now. */
  | 'over'
  /** Rung 1: the break at the live edge is hidden. */
  | 'hide'
  /** Rung 2: back to the first source, without the second from then on. */
  | 'primary'
  /** Rung 3: what plays, again, without the filter. */
  | 'unfiltered'
  /** Rung 4: the ad-break switch returns to the stream. */
  | 'leaveDetour'
  /** Rung 5: the error screen. */
  | 'fatal';

/** The ladder's step for a failure that restarts and recovery did not fix (the macOS app's order). */
export function fallbackStep(input: {
  /** The live player (not a video, not a tile's preview: those have no ladder). */
  livePlayer: boolean;
  /** A break is hidden now. */
  hiding: boolean;
  /** The ad blocker is on (it stays on when the filter fails). */
  blockerOn: boolean;
  /** The playlist filter prunes what plays (the blocker on, and the filter has not failed). */
  filtering: boolean;
  /** The second source plays. */
  onBackup: boolean;
  /** The ad-break switch shows another channel. */
  showing: boolean;
  /** The stream's first source has an ad at its live edge. */
  primaryEdgeHasAd: boolean;
  /** The playlist of what plays has its end tag. */
  ended: boolean;
  /** The stream's first source goes on: its playlist can be read and has no end tag. */
  primaryGoesOn: boolean;
  /** Another rebuild after a failure is allowed (failureRebuilds). */
  rebuildsLeft: boolean;
}): FallbackStep {
  if (!input.livePlayer) return 'fatal';
  if (input.hiding) return 'hideAfterFailure';
  // Its last segments go soon after it ends: nothing failed, and nobody is to blame. The end of the second
  // source's session alone is not the stream's.
  if (input.ended && !input.showing && !input.primaryGoesOn) return 'over';
  if (!input.rebuildsLeft) return 'fatal';
  if (input.blockerOn && !input.showing && input.primaryEdgeHasAd) return 'hide';
  // While another channel shows, the second source is not what failed.
  if (input.onBackup && !input.showing) return 'primary';
  // Nor is the filter, when that channel is over.
  if (input.filtering && !input.ended) return 'unfiltered';
  if (input.showing) return 'leaveDetour';
  return 'fatal';
}

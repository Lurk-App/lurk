// The playback engine: <video> with hls.js, as measured in stage 0 (Lurk-Prototyp).
//
// - Playlists go through the main process (Twitch refuses the app's origin), segments load directly.
// - The master playlist is fetched once per session and handed to hls.js: fetching it again would
//   open a new Twitch session, with its own pre-roll.
// - Every live media playlist passes the playlist filter (HlsPruner), which removes ad segments –
//   also in the middle of a stream; hls.js keeps playing through a pause in the playlist. Videos
//   (VODs) pass unchanged: Twitch stitches no ads into them, and the filter keeps a live window.
// - A video's segments come through the main process as well: Twitch's video CDN answers
//   cross-origin requests only for twitch.tv (live segment hosts allow any origin).
// - A live session first waits out a pre-roll (waitForPreroll) before the picture starts.
// - The playlist filter takes the m3u-prune rules of the built-in list and the own filters; with the
//   ad blocker off ("Werbeblocker"), nothing is filtered and no pre-roll is waited out.
// - While the blocker is on, a live stream also has a second source (Twitch's "popout" session of the
//   same channel, read in the background) and an eye on ad breaks (shared/adBreaks.ts): when
//   playback reaches one, the stream continues from the second source if that is clear, else it is
//   hidden until the live edge has real content again (macOS: PlayerModel.evaluateAdBlocking).
// - The ad-break switch (with or without the blocker, part 7c): three subscribed channels are read
//   in the background; at a break the one watched longest that is ad-free shows until the stream
//   is ad-free again (macOS: AdBreakSwitcher). Order at a break: second source, switch, hiding.
// - A tile's live preview (`preview`) skips that wait – it only shows once frames arrive – and
//   keeps to one small variant with a short buffer, like the macOS app's LivePreviewer.
// - Failures (part 9a, shared/playbackFailure.ts): hls.js retries a playlist or segment that got no
//   answer as well; a fatal error is restarted or recovered a bounded number of times, and what is
//   left runs the macOS app's ladder – hide a break at the edge, back from the second source,
//   unfiltered, back from the switched-to channel, the error screen. A live playlist without a new
//   segment for 30 s counts as a failure too (AVPlayer fails one after about 9 s; Lurk waits longer,
//   see playlistStallMs), and so does a stream or a video that gets nothing to play for 45 s
//   (nothingArrivesMs): hls.js would go on asking for ever. A session that cannot start throws what
//   Twitch answered as data (shared/loadFailure.ts); the page translates it.
// - A hidden break stays paused, however the stream is started meanwhile (a key, the
//   picture-in-picture window, the system's media keys): on macOS nothing can resume it.
// - A muted live stream nobody can see is paused by Chromium; it stays so, no ad break is looked for
//   meanwhile, and the stream goes on at the live edge once the window is back (shared/unseenStream.ts).
// - What the viewer has paused stays paused, also when it is attached anew: no ad break is avoided or hidden
//   until the viewer plays it on (shared/viewerPause.ts; not so on macOS).
// - "Nur Audio" (part 9a): hls.js leaves a master's audio-only variants out of its levels, so the
//   stream's audio-only playlist is given to hls.js itself (shared/quality.ts, entryUrl), and the
//   bar's menu comes from the master's variants (qualityMenu). Only the stream's first source plays
//   it; the second source and the ad-break switch's channels play the picture, as on macOS.

import Hls, {
  ErrorController,
  type ErrorData,
  type FragmentLoaderContext,
  type HlsConfig,
  type LoaderCallbacks,
  type LoaderConfiguration,
  type LoaderContext,
  type LoaderStats,
  type LoadPolicy,
  type PlaylistLoaderContext,
} from 'hls.js';
import { builtInFilterList, FilterEngine } from '@shared/filterEngine';
import { HlsPruner, type PruneReport } from '@shared/hlsPruner';
import {
  adStep,
  BreakStart,
  endsBeforeReached,
  freshForMs,
  newerDetourTitle,
  otherSourceIsClear,
  switchStep,
  type WatchedPlaylist,
} from '@shared/adBreaks';
import {
  edgeHasAd,
  estimatedAdEnd,
  isAudioOnly,
  isMasterPlaylist,
  parseMaster,
  parseMedia,
  pickVariant,
  previewVariant,
  type MediaPlaylist,
  type StreamVariant,
} from '@shared/m3u8';
import {
  classifyFatal,
  emptyPlaylistRetryMs,
  emptyPlaylistWaitMs,
  failureRebuilds,
  fallbackStep,
  mediaRecoveries,
  networkRestartDelaysMs,
  networkRestarts,
  ReadGrowth,
  RecoveryBudget,
  retryUnanswered,
  StallWatch,
} from '@shared/playbackFailure';
import { LoadError, masterFailure } from '@shared/loadFailure';
import {
  audioOnlyLevel,
  entryUrl,
  levelIndexFor,
  menuEntryFor,
  pickQuality,
  qualityMenu,
  secondSourceHeight,
  warmVariant,
  type QualityLevel,
  type QualityPreference,
} from '@shared/quality';
import type { AdSwitchCandidate } from '@shared/library';
import type { ChannelRef, PlaybackSource, PlayTarget } from '@shared/models';
import { waitForPreroll } from '@shared/preroll';
import { catchUpPosition } from '@shared/unseenStream';
import { ViewerPause, type VideoMoment } from '@shared/viewerPause';

export type { QualityLevel };

export interface EngineCallbacks {
  /** A pre-roll is being waited out; the expected end (ms) when Twitch announces it. */
  onPreroll(expectedEnd: number | null): void;
  onPlaying(): void;
  /** The picture is there and stands, as the viewer has paused: no `onPlaying` follows until the viewer plays on. */
  onStill?(): void;
  /**
   * The bar's quality menu (shared/quality.ts, qualityMenu: the stream's variants, "Nur Audio" last),
   * at every attach. Not while the ad-break switch shows another channel: the bar keeps the stream's
   * own quality then, as on macOS (and onLevel, onChosenLevel likewise).
   */
  onLevels(levels: QualityLevel[]): void;
  /** The menu entry on screen changed (also in automatic mode); not while "Nur Audio" plays. */
  onLevel(index: number): void;
  /**
   * The stream failed for good (the ladder's last rung, or a video or preview that restarts did not
   * fix): everything has stopped. The cause, as a code: hls.js's error name, 'playlistStalled' (no
   * new segment for 30 s, or no playlist for 45 s), 'segmentsStalled' (none of the segments asked for
   * has come for 45 s), 'playlistUnreadable' (a break hidden after a failure whose stream could no
   * longer be read) or 'filterError' (the filter threw) – for diagnosis; the page names no cause for
   * any of them, only the title and "Erneut versuchen" (D9: a playback failure). `place`: where the
   * viewer is in a video (s), also when that place never came; null for a live stream.
   */
  onFatal(cause: string, place: number | null): void;
  /**
   * The live stream has ended, and what is left of it can no longer be loaded or is an ad break: everything
   * has stopped. `paused`: the viewer had paused it.
   */
  onOver?(paused: boolean): void;
  /**
   * The filter failed: what plays restarts unfiltered, and stays so for this player (the macOS app's
   * blockerFailed). The page hands it to the next player of the same target ("Erneut versuchen").
   */
  onFilterFailed?(): void;
  /** The pre-roll ended after this many seconds of ads. */
  onPrerollDone?(seconds: number): void;
  /**
   * Ad segments left a playlist (each segment reported once); `onScreen` is the channel the
   * ad-break switch shows, whose playlist it was, or null for the stream's own.
   */
  onPrune?(report: PruneReport, onScreen: ChannelRef | null): void;
  /** A mid-roll is hidden from now on; its expected end (ms) when Twitch announces it. */
  onAdHide?(expectedEnd: number | null): void;
  /** The expected end of the hidden break changed. */
  onAdUpdate?(expectedEnd: number | null): void;
  /** The hidden break ended after this many seconds; the stream goes on. */
  onAdResume?(seconds: number): void;
  /** Hiding stopped without the break ending (the blocker was switched). */
  onAdCancel?(): void;
  /** The stream continues from the other Twitch session. */
  onSourceSwitch?(): void;
  /**
   * At every attach (the start, a reload, a switch): the menu entry of the chosen quality, -1 for
   * automatic, audioOnlyLevel for "Nur Audio".
   */
  onChosenLevel?(index: number): void;
  /** The stream is attached anew (a switch or a reload); `onPlaying` follows, or `onStill`. */
  onReattach?(): void;
  /** The ad-break switch shows another subscribed channel (with its title); the break's expected end. */
  onDetour?(channel: AdSwitchCandidate, expectedEnd: number | null): void;
  /** While it shows: the break's expected end, or the channel's title (asked again every minute), changed. */
  onDetourUpdate?(expectedEnd: number | null, title: string): void;
  /** Back at the channel the viewer chose. */
  onDetourEnd?(): void;
  /** A break without a clear subscribed channel (`active` false once it is over). */
  onNoAlternative?(active: boolean, expectedEnd: number | null): void;
}

/** How often the second source's playlist is read (the macOS app's PlaylistWatcher, 3 s). */
const watchIntervalMs = 3000;
/** How often an ad break is looked for. */
const adTickMs = 500;
/** How often the ad-break switch asks for its candidates (the reference's 60 s). */
const candidateRefreshMs = 60_000;
/** How often the stall watchdog looks. */
const stallTickMs = 2000;
/** hls.js's states from asking for a segment until the picture's buffer has it (its State is not exported). */
const segmentOnItsWay: readonly string[] = ['FRAG_LOADING', 'PARSING', 'PARSED'];
/** hls.js's errorAction flag for an error it already answered with recoverMediaError (a const enum). */
const resetMediaSourceFlag = 16;

/**
 * hls.js takes the video of a broadcast that still runs for a live stream. Of that it leaves a segment out once it
 * has asked for it often enough, then each of the next at its first failure: 40 s of errors at Twitch took the viewer
 * hours ahead. While hls.js deals with a segment that failed, such a video therefore counts as one that has ended:
 * the failure becomes fatal in the end, and Lurk starts hls.js again in place. Only one that Twitch no longer has
 * (4xx) is still left out after its last attempt, as nothing would bring it – but not the next one, too: then it is
 * not about one segment. hls.js makes this controller first, so it hears of a failure before the one that decides.
 */
class VideoErrorController extends ErrorController {
  constructor(hls: Hls) {
    super(hls);
    let leftOut = NaN;
    hls.on(Hls.Events.ERROR, (_event, { type, details, frag, response, errorAction }) => {
      const playlist = hls.latestLevelDetails;
      if (details !== Hls.ErrorDetails.FRAG_LOAD_ERROR || !frag || !playlist?.live) return;
      const isGone = classifyFatal({ type, details, code: response?.code, filtering: false }) === 'gone';
      const { retryCount = 0, retryConfig } = errorAction ?? {};
      const isLastAttempt = retryCount >= (retryConfig?.maxNumRetry ?? 0);
      // hls.js asks for it again in another quality, and when the viewer goes back.
      const isKnown = frag.sn === leftOut;
      const leaveOut = isGone && (isKnown || (isLastAttempt && frag.sn !== leftOut + 1));
      playlist.live = leaveOut;
      queueMicrotask(() => {
        playlist.live = true;
        if (!leaveOut || isKnown || !frag.gap) return;
        leftOut = Number(frag.sn);
        // The next one has all its attempts, or half a minute without segments would end the video.
        for (const level of hls.levels) level.fragmentError = 0;
      });
    });
  }
}

/** One of hls.js's default load policies, with requests without an answer retried too. */
function retryingUnanswered(policy: LoadPolicy): LoadPolicy {
  const settings = policy.default;
  return {
    default: {
      ...settings,
      errorRetry: settings.errorRetry ? { ...settings.errorRetry, shouldRetry: retryUnanswered } : null,
    },
  };
}

async function playlistText(url: string): Promise<{ status: number; text: string }> {
  return window.lurk.twitch.playlist(url);
}

function freshStats(): LoaderStats {
  return {
    aborted: false,
    loaded: 0,
    retry: 0,
    total: 0,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: 0, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
  };
}

/** A media playlist as it goes to hls.js, and whether the filter left nothing of it (only ads so far). */
interface Transformed {
  text: string;
  isEmpty: boolean;
}

/** What the playlist loader asks of the engine. */
interface PlaylistSource {
  /** The cached master of what plays (fetching it again would open a new Twitch session). */
  master(): { url: string; text: string } | null;
  /** A media playlist as Twitch sent it, made into what hls.js gets (the filter); it may throw. */
  transform(url: string, text: string): Transformed;
  /** An empty filtered playlist: whether to ask again in a moment rather than hand it on. */
  waitWhileEmpty(): boolean;
  /** The filter threw: the playlist went to hls.js as Twitch sent it. */
  onFilterError(): void;
}

/**
 * hls.js playlist loader that fetches through the main process, hands back the cached master and
 * passes every media playlist through the engine's transform (also the audio-only playlist, which
 * hls.js asks for as its manifest when "Nur Audio" attaches it). It always ends in onSuccess or
 * onError (a load that never answers would block that playlist's next reloads in hls.js), and
 * hands on the HTTP code with both: hls.js retries by it.
 */
function playlistLoader(source: PlaylistSource) {
  return class PlaylistLoader {
    context: LoaderContext | null = null;
    stats: LoaderStats = freshStats();
    private aborted = false;
    private timer: number | undefined;

    constructor(_config: HlsConfig) {}

    destroy() {
      this.aborted = true;
      window.clearTimeout(this.timer);
    }

    abort() {
      this.aborted = true;
      this.stats.aborted = true;
      window.clearTimeout(this.timer);
    }

    load(context: LoaderContext, _config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>) {
      this.context = context;
      const stats = this.stats;
      stats.loading.start = performance.now();
      const isManifest = (context as PlaylistLoaderContext).type === 'manifest';
      const cached = isManifest ? source.master() : null;
      const attempt = () => {
        const answer =
          cached && cached.url === context.url
            ? Promise.resolve({ status: 200, text: cached.text })
            : playlistText(context.url);
        answer.then(
          ({ status, text }) => {
            if (this.aborted) return;
            if (status < 200 || status >= 300) {
              stats.loading.first = stats.loading.end = performance.now();
              callbacks.onError({ code: status, text: `HTTP ${status}` }, context, null, stats);
              return;
            }
            let data = text;
            // Every media playlist goes through the filter – also one given to hls.js as its source
            // ("Nur Audio" attaches the audio-only playlist itself), which hls.js asks for as a
            // manifest; only a master goes on as it is.
            if (!(isManifest && isMasterPlaylist(text))) {
              let result: Transformed;
              try {
                result = source.transform(context.url, text);
              } catch {
                // Rather Twitch's playlist than none; the engine plays on unfiltered.
                source.onFilterError();
                result = { text, isEmpty: false };
              }
              // Only ads so far (a fresh filter at a break): asked again in a moment, as the macOS
              // app's PlaylistGateway waits for content before it hands the playlist on.
              if (result.isEmpty && source.waitWhileEmpty()) {
                this.timer = window.setTimeout(attempt, emptyPlaylistRetryMs);
                return;
              }
              data = result.text;
            }
            stats.loading.first = stats.loading.end = performance.now();
            stats.loaded = stats.total = data.length;
            callbacks.onSuccess({ url: context.url, data, code: status }, stats, context, null);
          },
          (error: unknown) => {
            if (this.aborted) return;
            stats.loading.first = stats.loading.end = performance.now();
            // No answer (main's 10 s abort, no connection): code 0, which the load policy retries.
            callbacks.onError({ code: 0, text: String(error) }, context, null, stats);
          },
        );
      };
      attempt();
    }

    getCacheAge() {
      return null;
    }

    getResponseHeader() {
      return null;
    }
  };
}

/**
 * How long the segment on its way has been loading, or took until it was complete; 0 while none is. One
 * that hls.js broke off is not on its way, although hls.js may still name it and ask for no other: until
 * a first segment has come it takes no notice of the end (see segmentLoader, abort).
 */
function loadingMs(hls: Hls): number {
  const { frag, state } = hls.inFlightFragments.main;
  if (!frag || frag.stats.aborted || !segmentOnItsWay.includes(state)) return 0;
  const { start, end } = frag.stats.loading;
  return (end || performance.now()) - start;
}

/** hls.js fragment loader for videos: each segment through the main process. */
export function segmentLoader() {
  return class SegmentLoader {
    context: FragmentLoaderContext | null = null;
    stats: LoaderStats = freshStats();
    /** The request on its way; null while there is none. */
    private request: string | null = null;
    /** Tells hls.js that the segment was broken off; null for an init segment, and once hls.js is done. */
    private tellAborted: (() => void) | null = null;

    constructor(_config: HlsConfig) {}

    destroy() {
      this.tellAborted = null;
      this.cancel();
    }

    /**
     * hls.js also breaks off a segment that it wants: when the init segment of a quality it has left fails
     * or comes too late, it ends whatever is loading now, and asks again only once it hears of the end.
     */
    abort() {
      this.cancel();
      this.stats.aborted = true;
      this.tellAborted?.();
    }

    /** The download ends as well: on a slow line it would hold up what hls.js asks for instead. */
    private cancel() {
      if (this.request !== null) window.lurk.twitch.cancelSegment(this.request);
      this.request = null;
    }

    load(
      context: FragmentLoaderContext,
      _config: LoaderConfiguration,
      callbacks: LoaderCallbacks<FragmentLoaderContext>,
    ) {
      this.context = context;
      const stats = this.stats;
      const request = crypto.randomUUID();
      this.request = request;
      // Not for an init segment: hls.js breaks it off for the next one, would take that end for a failure and
      // break off the segment and the init segment it had just asked for, and so on without end.
      if (context.frag.sn !== 'initSegment') this.tellAborted = () => callbacks.onAbort?.(stats, context, null);
      // The segment comes in one piece, so nobody knows when its first byte did. hls.js takes the time
      // before that for waiting and measures the line by the rest: with the first byte at the end every
      // line seemed endlessly fast to it. From the start on, the line seems at most a little slower.
      stats.loading.first = stats.loading.start = performance.now();
      // Half-way through a segment hls.js asks whether the rest comes in time. Without a word of what
      // has come it takes the whole segment for the rest, and gives up one that is nearly there.
      const onProgress = (loaded: number) => {
        if (this.request === request) stats.loaded = loaded;
      };
      window.lurk.twitch.segment(context.url, request, onProgress).then(
        ({ status, data }) => {
          if (this.request !== request) return;
          this.request = null;
          stats.loading.end = performance.now();
          if (!data) {
            callbacks.onError({ code: status, text: `HTTP ${status}` }, context, null, stats);
            return;
          }
          const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
          stats.loaded = stats.total = buffer.byteLength;
          callbacks.onSuccess({ url: context.url, data: buffer, code: status }, stats, context, null);
        },
        (error: unknown) => {
          if (this.request !== request) return;
          this.request = null;
          callbacks.onError({ code: 0, text: String(error) }, context, null, stats);
        },
      );
    }

    getCacheAge() {
      return null;
    }

    getResponseHeader() {
      return null;
    }
  };
}

/** A media playlist read in the background (the other source). */
class PlaylistWatcher implements WatchedPlaylist {
  playlist: MediaPlaylist | null = null;
  readAt = 0;
  /** Since when every read failed (when the first of them was asked; ms since epoch); null after a success. */
  private failingSince: number | null = null;
  /** Whether its reads still see new segments. */
  private growth = new ReadGrowth();
  private timer: number | undefined;
  private stopped = false;

  /** `onRead` is told after each read that got an answer. */
  constructor(
    readonly url: string,
    private onRead?: () => void,
  ) {}

  start(): this {
    void this.read();
    return this;
  }

  /**
   * Its reads have failed for longer than a watched playlist is trusted. Counted from the failed
   * reads themselves, not from the last success: a window the system throttles reads seldom, but
   * still reads.
   */
  isUnreadable(now: number): boolean {
    return this.failingSince !== null && now - this.failingSince > freshForMs;
  }

  /**
   * Its stream goes on: no end tag, and neither unreadable nor standing still for longer than such a
   * playlist is trusted. One that has only just begun to be read counts as going on.
   */
  goesOn(now: number): boolean {
    return !this.playlist?.ended && !this.isUnreadable(now) && !this.isStalled();
  }

  /** Its reads have seen no new segment for 30 s (the stall watchdog's rule, by the reads alone). */
  isStalled(): boolean {
    return this.growth.stalled;
  }

  stop(): void {
    this.stopped = true;
    window.clearTimeout(this.timer);
  }

  private async read(): Promise<void> {
    if (this.stopped) return;
    const asked = Date.now();
    try {
      const answer = await playlistText(this.url);
      if (answer.status < 300 && !this.stopped) {
        const playlist = parseMedia(answer.text, this.url);
        this.playlist = playlist;
        this.readAt = Date.now();
        this.failingSince = null;
        this.growth.note(playlist.mediaSequence + playlist.segments.length, playlist.ended, this.readAt);
      } else {
        this.failingSince ??= asked;
      }
    } catch {
      // Unread: it turns stale and is not trusted.
      this.failingSince ??= asked;
    }
    if (this.stopped) return;
    this.timer = window.setTimeout(() => void this.read(), watchIntervalMs);
    if (this.failingSince === null) this.onRead?.();
  }
}

interface Session {
  url: string;
  text: string;
  variants: StreamVariant[];
}

/**
 * A subscribed channel the switch may show, read in the background in its own session, in the
 * variant it plays when it shows.
 */
interface Candidate extends AdSwitchCandidate {
  session: Session;
  variant: StreamVariant;
  watcher: PlaylistWatcher;
}

export class PlayerEngine {
  private hls: Hls | null = null;
  private destroyed = false;
  private master: { url: string; text: string } | null = null;
  private pruners = new Map<string, HlsPruner>();
  /** The filters while the ad blocker is on; null while it is off. */
  private filters: FilterEngine | null = null;
  /** Seconds a video starts at: its remembered position, then the viewer's place (notePlace); -1 for a live stream. */
  private startPosition = -1;
  private isVideo = false;
  private target: PlayTarget | null = null;
  /** The two Twitch sessions of a live channel and the one that plays. */
  private sessions: Record<PlaybackSource, Session | null> = { primary: null, backup: null };
  private source: PlaybackSource = 'primary';
  private openingBackup = false;
  /** The other source's playlist, read in the background. */
  private watcher: PlaylistWatcher | null = null;
  /** The raw playlist of what plays (before the filter). */
  private raw: MediaPlaylist | null = null;
  /** When its newest ad break began. */
  private breakStart = new BreakStart();
  /**
   * A hidden break. `afterFailure`: hls.js has stopped (a failure at or during the break), so the
   * stream's playlist is read by `failureWatcher` and the stream plays anew when the break is over.
   * `untold`: the viewer has paused, so the page hears of the break only once the viewer plays on.
   */
  private hiding: { since: number; until: number | null; afterFailure?: true; untold?: true } | null = null;
  /** Whether the viewer has paused what plays, or the window, because nobody can see it. */
  private viewerPause = new ViewerPause();
  /** When the viewer last played on what the viewer had paused (ms since epoch). */
  private playedOnAt = 0;
  /** What is attached now has shown a picture. */
  private hasPicture = false;
  private adTimer: number | undefined;
  /**
   * The filter failed for this player: nothing is pruned any more, while the rest of the blocker
   * (hiding, the second source, the pre-roll wait) goes on – the macOS app's blockerFailed. Never
   * reset; the page hands it to the next player of the same target.
   */
  private unfiltered = false;
  /** The second source failed: it is not opened again until the quality or the shield changes. */
  private backupDropped = false;
  /** The stream failed for good: everything has stopped (the error screen shows). */
  private failed = false;
  /**
   * The cause reported with onFatal: the last fatal hls.js error, 'playlistStalled', 'segmentsStalled',
   * 'playlistUnreadable' or 'filterError'.
   */
  private failure = '';
  /** While a break is hidden after a failure: the stream's first source, read in the background. */
  private failureWatcher: PlaylistWatcher | null = null;
  /** Channels of the switch that failed while shown: left out for the rest of the break. */
  private failedCandidates = new Set<string>();
  /** Rebuilds after failures, for the whole player. */
  private rebuilds = new RecoveryBudget(failureRebuilds.limit, failureRebuilds.windowMs);
  /** A restart of hls.js after a network failure, waiting. */
  private recoveryTimer: number | undefined;
  /** Since when every filtered playlist came back empty (only ads so far); null once one had content. */
  private emptySince: number | null = null;
  /** What the stall watchdog knows of the stream attached now. */
  private stallWatch: StallWatch | null = null;
  private stallTimer: number | undefined;
  private lastStallCheck = 0;
  /**
   * The height the viewer chose (or, from the start, the preferred quality's); null for automatic
   * and "Nur Audio". Kept across reloads and switches.
   */
  private chosenHeight: number | null = null;
  /**
   * The chosen variant's bandwidth, so an attach plays that very variant (720p30 is not 720p60); a
   * session whose bandwidths differ (the second source) takes the widest level of the chosen height.
   */
  private chosenBitrate: number | null = null;
  /**
   * "Nur Audio" is the choice (the preferred quality from the start, or the bar's) and the stream has
   * an audio-only variant: its first source plays its audio-only playlist (entryUrl). The second
   * source and the ad-break switch's channels play the picture, as on macOS – the second source as
   * for "Automatisch". Kept across reloads and switches.
   */
  private audio = false;
  /**
   * "Nur Audio" was chosen in the bar while the second source played the picture: the stream goes
   * back to its first source as soon as that source's live edge is clear (returnForAudio). Ends once
   * the first source plays again, or when the ad-break switch shows another channel meanwhile – it
   * returns to the first source then (show).
   */
  private audioReturn = false;
  /**
   * "Bevorzugte Qualität" as it was when the session started (as on macOS, a change applies from
   * the next stream); it picks the level of the first attach only.
   */
  private quality: QualityPreference = 'auto';
  private qualityApplied = false;
  /** The playing channel's id (the switch never shows it as a candidate). */
  private channelId: string | null = null;
  private adSwitch = false;
  /** The subscribed channels the switch may show, read in the background, in their order. */
  private candidates = new Map<string, Candidate>();
  private candidateTimer: number | undefined;
  private askedCandidates = false;
  /** The channel the switch shows now, with its newest title, its session and the variant it plays. */
  private showing: {
    ref: ChannelRef;
    title: string;
    until: number | null;
    session: Session;
    variant: StreamVariant;
  } | null = null;
  /**
   * The bar's quality menu: the variants of the stream's first session, "Nur Audio" last (as the macOS
   * app lists its master's); the bar keeps it while another channel shows.
   */
  private levels: QualityLevel[] = [];
  /** While another channel shows: the playing source, read on. */
  private primaryWatcher: PlaylistWatcher | null = null;
  private noAlternative: { until: number | null } | null = null;
  /**
   * "Zurück" while the break still runs: no switching until it is over. (The reference would switch
   * again half a second later; the button promises to stay "auch wenn die Werbung noch läuft".)
   */
  private declined = false;

  constructor(
    readonly video: HTMLVideoElement,
    private readonly callbacks: EngineCallbacks,
    private readonly options: { preview?: boolean } = {},
  ) {}

  /**
   * Opens a new session for the target, waits out a pre-roll (live), then plays. `unfiltered`: the
   * filter failed in an earlier player of this target, and nothing is pruned (onFilterFailed). `paused`:
   * the viewer had paused the earlier player (onOver), so only the first picture shows. What
   * Twitch answered instead of a playlist is thrown as a LoadError (the macOS app's TwitchAPI.master):
   * a live channel's 404 is `offline`, a 403 `restricted`, a master without variants `invalidResponse`.
   */
  async start(
    target: PlayTarget,
    options: { startPosition?: number | null; channelId?: string | null; unfiltered?: boolean; paused?: boolean } = {},
  ): Promise<void> {
    this.isVideo = target.kind === 'vod';
    this.target = target;
    this.channelId = options.channelId ?? null;
    this.unfiltered = options.unfiltered === true;
    const paused = options.paused === true;
    this.viewerPause = new ViewerPause(paused);
    // A video starts at its remembered position, else at its beginning – also one still being
    // recorded, which hls.js would otherwise treat as live and start at its end.
    if (this.isVideo) this.startPosition = options.startPosition ?? 0;
    // The own filters as they are now (a running stream keeps them, as on macOS); the ad-break
    // switch as it is now, changed later through setAdSwitch; the preferred quality and low latency
    // as they are now (a preview keeps to its small variant and to low latency).
    const [settings, blocker] = await Promise.all([window.lurk.settings.get(), window.lurk.blocker.state()]);
    this.filters = settings.blocker.enabled ? new FilterEngine([builtInFilterList, blocker.user.text]) : null;
    this.adSwitch = settings.player.adSwitch;
    const preview = this.options.preview === true;
    this.quality = preview ? 'auto' : settings.player.quality;
    this.qualityApplied = false;
    const masterUrl = await window.lurk.twitch.playback(target, 'primary', preview || settings.player.lowLatency);
    if (this.destroyed) return;
    const answer = await playlistText(masterUrl);
    if (this.destroyed) return;
    const failure = masterFailure(answer.status, target.kind === 'live');
    if (failure) throw new LoadError(failure);
    const variants = parseMaster(answer.text, masterUrl);
    if (variants.length === 0) throw new LoadError({ kind: 'invalidResponse' });
    this.master = { url: masterUrl, text: answer.text };
    this.sessions.primary = { url: masterUrl, text: answer.text, variants };
    if (!preview) {
      this.levels = qualityMenu(variants);
      // "Nur Audio" from the start plays the audio-only playlist; a stream without one plays
      // automatically, as on macOS.
      this.audio = this.quality === 'audio' && variants.some(isAudioOnly);
    }
    // The pre-roll is waited out on a video variant, also for "Nur Audio" (as on macOS).
    if (target.kind === 'live' && !this.options.preview && this.filters) {
      const variant = pickVariant(variants, 1080);
      if (variant) {
        const result = await waitForPreroll(variant.url, {
          fetchText: playlistText,
          stop: () => this.destroyed,
          // A viewer who has paused hears nothing of it, and no clip plays.
          onAd: (end) => paused || this.callbacks.onPreroll(end),
        });
        if (result.waitedSeconds !== null && !this.destroyed && !paused) {
          this.callbacks.onPrerollDone?.(result.waitedSeconds);
        }
      }
    }
    if (this.destroyed) return;
    // The first picture takes the same path as every rebuild (nothing is reattached yet).
    this.playSession('primary', { first: true });
    this.watchAds();
    if (!this.options.preview) this.stallTimer = window.setInterval(() => this.checkStall(), stallTickMs);
  }

  /** Whether the blocker's part looks after breaks: a live stream in the player, the blocker on. */
  private get watchesAds(): boolean {
    return this.isLivePlayer && this.filters !== null;
  }

  private get isLivePlayer(): boolean {
    return !this.isVideo && !this.options.preview && this.target?.kind === 'live';
  }

  /** The playlist filter prunes what plays: the blocker is on and the filter has not failed. */
  private get filtering(): boolean {
    return this.filters !== null && !this.unfiltered && !this.isVideo;
  }

  /** Left, or failed for good: nothing is to start any more. */
  private get stopped(): boolean {
    return this.destroyed || this.failed;
  }

  /** Whether breaks are looked at at all: the blocker's part or the switch. */
  private get watchesBreaks(): boolean {
    return this.isLivePlayer && (this.filters !== null || this.adSwitch);
  }

  private watchAds(): void {
    window.clearInterval(this.adTimer);
    window.clearInterval(this.candidateTimer);
    if (this.stopped) return;
    this.adTimer = this.watchesBreaks ? window.setInterval(() => this.evaluateAds(), adTickMs) : undefined;
    this.candidateTimer =
      this.isLivePlayer && this.adSwitch
        ? window.setInterval(() => void this.refreshCandidates(), candidateRefreshMs)
        : undefined;
  }

  /** The switch on or off ("…" menu, settings): at once, as the reference's setAdSwitch. */
  setAdSwitch(enabled: boolean): void {
    if (this.adSwitch === enabled) return;
    this.adSwitch = enabled;
    if (!enabled) {
      this.returnToPrimary();
      for (const candidate of this.candidates.values()) candidate.watcher.stop();
      this.candidates.clear();
      this.askedCandidates = false;
      this.setNoAlternative(null);
    }
    this.watchAds();
  }

  /**
   * Asks for the candidates and reads the new ones in the background (their own sessions), in the
   * preferred quality as it is now – 720p for "Automatisch" and "Nur Audio" –, not in the one chosen
   * in the bar (as the macOS app's WarmChannel.open). A known one keeps its session and variant.
   */
  private async refreshCandidates(): Promise<void> {
    if (!this.adSwitch || !this.channelId || this.stopped) return;
    let ranked: AdSwitchCandidate[];
    let preference: QualityPreference;
    try {
      const [answer, settings] = await Promise.all([
        window.lurk.subscriptions.adSwitchCandidates(this.channelId),
        window.lurk.settings.get(),
      ]);
      ranked = answer;
      preference = settings.player.quality;
    } catch {
      return;
    }
    // Destroyed, failed or switched off while asking: nothing is read, kept or reported.
    if (this.stopped || !this.adSwitch) return;
    const next = new Map<string, Candidate>();
    for (const { ref, title } of ranked) {
      if (this.stopped || !this.adSwitch) break;
      const known = this.candidates.get(ref.id);
      if (known) {
        // Its session stays; its title is the newest the live status knows.
        next.set(ref.id, { ...known, title });
        continue;
      }
      try {
        const url = await window.lurk.twitch.playback({ kind: 'live', login: ref.login });
        const answer = await playlistText(url);
        if (this.stopped || !this.adSwitch) break;
        if (answer.status >= 300) continue;
        const session = { url, text: answer.text, variants: parseMaster(answer.text, url) };
        // The preference alone, never this.chosenHeight: the bar's choice is the stream's own.
        const variant = warmVariant(preference, session.variants);
        if (variant)
          next.set(ref.id, { ref, title, session, variant, watcher: new PlaylistWatcher(variant.url).start() });
      } catch {
        // Not readable now: asked again in a minute.
      }
    }
    if (this.stopped || !this.adSwitch) {
      // Destroyed, failed or switched off meanwhile: the readers this round started stop with the
      // rest (the known ones were stopped then), and nothing is reported.
      for (const entry of next.values()) entry.watcher.stop();
      return;
    }
    for (const [id, old] of this.candidates) {
      if (next.has(id)) continue;
      // The one showing stays until the switch returns.
      if (this.showing?.ref.id === id) next.set(id, old);
      else old.watcher.stop();
    }
    this.candidates = next;
    // The cinema badge follows the title of the channel in the picture.
    const title = newerDetourTitle(this.showing, ranked);
    if (this.showing && title !== null) {
      this.showing.title = title;
      this.callbacks.onDetourUpdate?.(this.showing.until, title);
    }
  }

  /** The switch: another subscribed channel shows (a hidden break ends here, counted). */
  private show(id: string, until: number | null): void {
    const candidate = this.candidates.get(id);
    if (!candidate) return;
    if (this.hiding) this.resume(false);
    if (!this.showing) {
      // "Nur Audio" was chosen while the second source played, which waited for the first source's
      // break to end (returnForAudio): the switch returns to the first source, with sound alone, as
      // when it is chosen while the switch shows (returnToFirstSourceLater) – not to the second
      // source's picture and then once more to the first.
      if (this.audioReturn && this.sessions.primary) {
        this.audioReturn = false;
        this.source = 'primary';
      }
      // The source the stream returns to (the one that plays, but for that) is read on, to know
      // when to return; the other waits.
      const playing = this.sessions[this.source];
      const variant = playing ? this.watchedVariant(playing) : null;
      this.primaryWatcher = variant ? new PlaylistWatcher(variant.url).start() : null;
      this.watcher?.stop();
      this.watcher = null;
    }
    this.setNoAlternative(null);
    // It plays the variant it was read in (attach picks it, as the macOS app plays warm.variant.url).
    this.showing = {
      ref: candidate.ref,
      title: candidate.title,
      until,
      session: candidate.session,
      variant: candidate.variant,
    };
    this.playSession('detour');
    this.callbacks.onDetour?.({ ref: candidate.ref, title: candidate.title }, until);
  }

  /** Back to the channel the viewer chose ("Zurück", the break is over, or the channel failed). */
  returnToPrimary(): void {
    if (!this.showing) return;
    this.showing = null;
    this.primaryWatcher?.stop();
    this.primaryWatcher = null;
    this.playSession(this.source);
    this.callbacks.onDetourEnd?.();
  }

  /** "Zurück": back at once, and no switching for the rest of this break. */
  goBack(): void {
    if (!this.showing) return;
    this.declined = true;
    this.viewerPause.videoPlays(this.moment);
    this.returnToPrimary();
  }

  /** "Bei B bleiben": the switch ends here; the caller opens B's player. */
  adoptDetour(): ChannelRef | null {
    const ref = this.showing?.ref ?? null;
    this.showing = null;
    this.primaryWatcher?.stop();
    this.primaryWatcher = null;
    return ref;
  }

  private setNoAlternative(until: { until: number | null } | null): void {
    const before = this.noAlternative;
    if (before === null && until === null) return;
    if (before && until && before.until === until.until) return;
    this.noAlternative = until;
    this.callbacks.onNoAlternative?.(until !== null, until?.until ?? null);
  }

  /**
   * The stream's own playlist as Twitch sends it, to judge its breaks by: while another channel
   * shows, the playing source read on; while a break is hidden after a failure (hls.js stopped), the
   * first source read on; otherwise what plays.
   */
  private streamPlaylist(): MediaPlaylist | null {
    if (this.showing) return this.primaryWatcher?.playlist ?? null;
    if (this.hiding?.afterFailure) return this.failureWatcher?.playlist ?? null;
    return this.raw;
  }

  /** The switch's part of a break; true when it took over (nothing else is to happen now). */
  private evaluateSwitch(now: number, playbackDate: number | null): boolean {
    if (!this.adSwitch) return false;
    if (!this.askedCandidates && !this.video.paused) {
      this.askedCandidates = true;
      void this.refreshCandidates();
    }
    const primary = this.streamPlaylist();
    if (primary && !edgeHasAd(primary)) {
      // The break is over: "Zurück" and the channels that failed in it no longer count.
      this.declined = false;
      this.failedCandidates.clear();
    }
    const step = switchStep({
      primary,
      showing: this.showing?.ref.id ?? null,
      candidates: [...this.candidates.values()]
        // A channel that failed while it showed is left out for the rest of the break.
        .filter((candidate) => !this.failedCandidates.has(candidate.ref.id))
        .map((candidate) => ({ id: candidate.ref.id, watched: candidate.watcher })),
      noAlternative: this.noAlternative !== null,
      otherSourceClear: this.filters !== null && otherSourceIsClear(this.watcher, now),
      hiding: this.hiding !== null,
      adStart: this.breakStart.date,
      playbackDate: this.showing ? null : playbackDate,
      now,
    });
    // While the viewer has paused, only the line that names the break's end changes, also when a channel is free now.
    if (this.viewerPaused && step.action !== 'update' && step.action !== 'idle') {
      const line = this.noAlternative;
      if (line && 'until' in step) this.setNoAlternative({ until: step.until ?? line.until });
      return false;
    }
    switch (step.action) {
      case 'show':
        // Declined for this break: the blocker's part (or the ad itself) takes it.
        if (this.declined && !this.showing) return false;
        this.show(step.candidate, step.until);
        return true;
      case 'return':
        this.returnToPrimary();
        return true;
      case 'update':
        if (this.showing) {
          const until = step.until ?? this.showing.until;
          if (until !== this.showing.until) {
            this.showing.until = until;
            this.callbacks.onDetourUpdate?.(until, this.showing.title);
          }
        }
        return this.showing !== null;
      case 'noAlternative':
        this.setNoAlternative({ until: step.until ?? this.noAlternative?.until ?? null });
        return false;
      case 'idle':
        this.setNoAlternative(null);
        return false;
      case 'none':
        return this.showing !== null;
    }
  }

  /**
   * `reached`: a break at the live edge counts as reached, wherever the picture stands. While the viewer has paused,
   * nothing is done about breaks – but a stream that failed in one waits for its end (`afterFailure`).
   */
  private evaluateAds(reached = false): void {
    if (this.stopped || !this.hls || !this.watchesBreaks || this.viewerPause.isHeld(this.moment)) return;
    const now = Date.now();
    // A break hidden after a failure ends in the error screen, rather than staying hidden for ever
    // (unlike macOS; see DESIGN.md), once its stream can no longer be read – or its playlist, read
    // on, gets no new segment for 30 s (the stall watchdog's rule, which is off once hls.js has stopped).
    if (this.hiding?.afterFailure) {
      const reader = this.failureWatcher;
      const stalled = reader?.isStalled() === true;
      if (!reader || stalled || reader.isUnreadable(now)) {
        // Its own cause, not the earlier hls.js error that left the break hidden after a failure.
        this.failure = stalled ? 'playlistStalled' : 'playlistUnreadable';
        this.fail();
        return;
      }
    }
    const place = this.hls.playingDate?.getTime() ?? null;
    const playbackDate = reached || (place !== null && this.isTooLate(place, now)) ? null : place;
    if (this.evaluateSwitch(now, playbackDate) || !this.watchesAds) return;
    const paused = this.viewerPaused;
    if (paused && !this.hiding) return;
    // "Nur Audio" chosen while the second source plays: back to the first once its break is over.
    if (this.audioReturn && this.returnForAudio(now)) return;
    // The second source opens once the stream plays (as on macOS, in its resolution) – not again
    // once it failed.
    if (!this.sessions.backup && !this.openingBackup && !this.backupDropped && !this.video.paused) {
      void this.openBackup();
    }
    const step = adStep({
      hiding: this.hiding !== null,
      playing: this.streamPlaylist(),
      other: paused ? null : this.watcher,
      adStart: this.breakStart.date,
      playbackDate,
      now,
    });
    switch (step.action) {
      case 'hide':
      case 'update': {
        // A missing estimate keeps the end already known (the macOS app's `?? hiddenAdUntil`).
        const until = step.until ?? this.hiding?.until ?? null;
        // The stream ended in the break: nothing comes after it, unless the other source still goes on.
        // Not before the announced end: until then Twitch may well call the channel live, and the page
        // asks only once.
        if (this.streamPlaylist()?.ended && !this.watcher?.goesOn(now) && (until === null || now >= until)) {
          this.fail(true);
        } else if (!this.hiding) {
          this.hiding = { since: now, until };
          this.video.pause();
          this.callbacks.onAdHide?.(until);
        } else if (until !== this.hiding.until) {
          this.hiding.until = until;
          if (!this.hiding.untold) this.callbacks.onAdUpdate?.(until);
        }
        break;
      }
      case 'resume':
        this.resume(true);
        break;
      case 'resumeAndSwitch':
        this.resume(false);
        this.switchSource();
        break;
      case 'switch':
        this.switchSource();
        break;
      case 'none':
        break;
    }
  }

  /**
   * Nothing is filtered, and a break that ran when the viewer played on may be over before the picture, at `place`,
   * reaches it: its ads would play. It is avoided or hidden at once, although what is loaded before it is lost.
   */
  private isTooLate(place: number, now: number): boolean {
    const start = this.breakStart.date;
    if (this.filtering || !this.raw || start === null || start > this.playedOnAt) return false;
    return endsBeforeReached(this.raw, start, place, now);
  }

  /**
   * After each playlist read, whichever: a hidden window without sound, as in a hidden break or in a muted
   * picture-in-picture, has its timers run once a minute by Chromium, while the playlists go on. No break is to
   * wait for the timer.
   */
  private lookAfterRead = (): void => {
    if (this.hiding || document.hidden) this.evaluateAds();
  };

  /**
   * The break is over: on at the live edge (`play: false` when the caller switches the source). A
   * break hidden after a failure plays the stream anew – hls.js has stopped –, as the macOS app's
   * resumeAfterAd builds a new item; that counts as a rebuild after a failure.
   */
  private resume(play: boolean): void {
    if (!this.hiding) return;
    const { since, afterFailure, untold } = this.hiding;
    this.hiding = null;
    this.failureWatcher?.stop();
    this.failureWatcher = null;
    if (!untold) this.callbacks.onAdResume?.((Date.now() - since) / 1000);
    if (!play || !this.hls) return;
    if (afterFailure) {
      if (this.rebuilds.take()) this.playSession(this.source);
      else this.fail();
      return;
    }
    const edge = this.hls.liveSyncPosition;
    if (edge !== null && Number.isFinite(edge)) this.video.currentTime = edge;
    this.play();
  }

  /** The viewer has paused the stream or video: nothing but the viewer plays it on (shared/viewerPause.ts). */
  private get viewerPaused(): boolean {
    return this.viewerPause.isPaused(this.moment);
  }

  /** Plays what is attached, unless the viewer has paused: then its first picture shows, and stands (onStill). */
  private play(): void {
    if (this.viewerPaused) return;
    void this.video.play().catch(() => {
      // Autoplay is allowed in Lurk's windows; if the system still refuses, the controls remain.
    });
  }

  /** Opens the second Twitch session of the channel and reads it in the resolution that plays. */
  private async openBackup(): Promise<void> {
    const target = this.target;
    if (!target || target.kind !== 'live') return;
    this.openingBackup = true;
    try {
      const url = await window.lurk.twitch.playback(target, 'backup');
      if (this.stopped) return;
      const answer = await playlistText(url);
      if (this.stopped || this.backupDropped || answer.status >= 300 || !this.watchesAds) return;
      this.sessions.backup = { url, text: answer.text, variants: parseMaster(answer.text, url) };
      this.watchOther();
    } catch {
      // No second source this time: breaks are hidden instead.
    } finally {
      this.openingBackup = false;
    }
  }

  /**
   * Reads the source that does not play; with `changedOnly`, only when it is to be read in another
   * variant now (a reader that stays keeps what it has read).
   */
  private watchOther(changedOnly = false): void {
    const other = this.sessions[this.source === 'primary' ? 'backup' : 'primary'];
    const variant = other && this.watchesAds ? this.watchedVariant(other) : null;
    if (changedOnly && variant?.url === this.watcher?.url) return;
    this.watcher?.stop();
    this.watcher = variant ? new PlaylistWatcher(variant.url, this.lookAfterRead).start() : null;
  }

  /**
   * The variant a session of the playing channel is read in (the macOS app's startBackup): the
   * chosen quality's height, for "Automatisch" the tallest of the stream's master.
   */
  private watchedVariant(session: Session): StreamVariant | null {
    const master = this.sessions.primary ?? session;
    return warmVariant(this.quality, session.variants, secondSourceHeight(this.chosenHeight, master.variants));
  }

  /** The same stream from the other Twitch session (a few seconds apart), in the same quality. */
  private switchSource(): void {
    const to: PlaybackSource = this.source === 'primary' ? 'backup' : 'primary';
    if (!this.sessions[to]) return;
    this.playSession(to);
    this.callbacks.onSourceSwitch?.();
  }

  /**
   * "Nur Audio" chosen while the second source plays: the first source plays again, from its
   * audio-only playlist, once its live edge has real content (the rule for switching sources) – no
   * break is avoided, so nothing is counted or announced, as with the macOS app's applyQuality.
   * While a break is hidden or another channel shows, they decide. True when it went back.
   */
  private returnForAudio(now: number): boolean {
    if (this.source !== 'backup' || this.hiding || this.showing) return false;
    if (!otherSourceIsClear(this.watcher, now)) return false;
    this.playSession('primary');
    return true;
  }

  /**
   * While another channel shows: the stream returns to its first source (the macOS app's onBackup =
   * false), so that is the source read on to know when to return.
   */
  private returnToFirstSourceLater(): void {
    const primary = this.sessions.primary;
    if (this.source === 'primary' || !primary) return;
    this.source = 'primary';
    this.primaryWatcher?.stop();
    const variant = this.watchedVariant(primary);
    this.primaryWatcher = variant ? new PlaylistWatcher(variant.url).start() : null;
  }

  /**
   * Plays a session from its cached master: the stream's first or second source, or (`detour`) the
   * channel the switch shows, in its variant. The first picture (`first`: start, no reattach to
   * report) and every rebuild come through here – a switch, a return, the shield, the ladder –, so
   * the master always belongs to what plays: fetching it again would open a new Twitch session, with
   * its own pre-roll. While "Nur Audio" is the choice, the first source plays its audio-only playlist
   * (every way back to it keeps that); the second source and the switch's channels play the picture,
   * as on macOS.
   */
  private playSession(which: PlaybackSource | 'detour', options: { first?: boolean } = {}): void {
    const session = which === 'detour' ? this.showing?.session : this.sessions[which];
    if (!session || this.stopped) return;
    if (which !== 'detour') this.source = which;
    if (which === 'primary') this.audioReturn = false;
    this.master = { url: session.url, text: session.text };
    const url = which === 'primary' ? entryUrl(session, this.audio) : session.url;
    this.rebuild(url, { reattach: options.first !== true, audio: url !== session.url });
    // The other source is read on, except while another channel shows (it waits then).
    if (which !== 'detour') this.watchOther();
  }

  /**
   * A new hls.js on the same element: the playlist reads start afresh. `audio`: the url is the
   * audio-only playlist. The element stays, and with it a picture-in-picture window: Chromium keeps
   * it across the media reset of the detach and plays the new attach in it (measured on macOS), so
   * no rebuild needs to enter it again – which would need the viewer's click.
   */
  private rebuild(url: string, options: { reattach: boolean; audio: boolean }): void {
    window.clearTimeout(this.recoveryTimer);
    this.notePlace();
    this.viewerPause.startAnew(this.moment);
    this.hls?.destroy();
    this.hls = null;
    this.raw = null;
    this.breakStart = new BreakStart();
    this.emptySince = null;
    this.pruners.clear();
    if (options.reattach) this.callbacks.onReattach?.();
    this.attach(url, options.audio);
  }

  /**
   * The shield's switch: what is on screen plays again, with or without the filter – no new
   * session, no pre-roll wait (as the macOS app's setAdBlock): the stream from its first source, or
   * the channel the ad-break switch shows, which stays until the switch returns. A filter that
   * failed stays off (the macOS app never resets blockerFailed).
   */
  async reload(): Promise<void> {
    const primary = this.sessions.primary;
    if (!primary || this.stopped) return;
    const [settings, blocker] = await Promise.all([window.lurk.settings.get(), window.lurk.blocker.state()]);
    if (this.stopped) return;
    this.filters =
      settings.blocker.enabled && !this.isVideo ? new FilterEngine([builtInFilterList, blocker.user.text]) : null;
    if (this.hiding) {
      this.hiding = null;
      this.failureWatcher?.stop();
      this.failureWatcher = null;
      this.callbacks.onAdCancel?.();
    }
    if (!this.filters) {
      this.watcher?.stop();
      this.watcher = null;
      this.sessions.backup = null;
    } else {
      // The second source may open again, as the macOS app's setAdBlock(true) starts it.
      this.backupDropped = false;
    }
    if (this.showing) {
      this.returnToFirstSourceLater();
      this.playSession('detour');
    } else {
      this.playSession('primary');
    }
    this.watchAds();
  }

  private transform = (url: string, text: string): Transformed => {
    if (this.isVideo) {
      // All the stall watchdog asks of a video's playlist is that it came.
      this.stallWatch?.playlistRead(0, true, Date.now());
      // hls.js takes the video of a broadcast that still runs for a live stream: when its first segment
      // fails, it drops startPosition and goes to the end, unless the playlist names a start itself.
      const start = `#EXT-X-START:TIME-OFFSET=${this.startPosition}`;
      return { text: text.replace('#EXTM3U', `#EXTM3U\n${start}`), isEmpty: false };
    }
    if (this.isLivePlayer) {
      // What plays, as Twitch sent it: the breaks and the stall watchdog judge from this.
      this.raw = parseMedia(text, url);
      this.breakStart.read(this.raw);
      const { mediaSequence, segments, ended } = this.raw;
      const inBreak = this.filtering && edgeHasAd(this.raw);
      this.stallWatch?.playlistRead(mediaSequence + segments.length, ended, Date.now(), inBreak);
    }
    const filters = this.filters;
    if (!filters || !this.filtering) return { text, isEmpty: false };
    const key = url.split('?')[0]!;
    let pruner = this.pruners.get(key);
    if (!pruner) {
      pruner = new HlsPruner();
      this.pruners.set(key, pruner);
    }
    const result = pruner.prune(text, url, filters.pruneRulesFor(url));
    if (result.report.removedSegments > 0) this.callbacks.onPrune?.(result.report, this.showing?.ref ?? null);
    if (!result.isEmpty) this.emptySince = null;
    return { text: result.text, isEmpty: result.isEmpty };
  };

  /** An empty filtered playlist is asked again for 12 s from the first one (per attach), then handed on. */
  private waitWhileEmpty = (): boolean => {
    const now = Date.now();
    this.emptySince ??= now;
    return !this.stopped && now - this.emptySince < emptyPlaylistWaitMs;
  };

  /**
   * The stall watchdog: failures hls.js never reports, or never for good (shared/playbackFailure.ts,
   * StallWatch) – a live playlist without a new segment for 30 s (AVPlayer's rule with a longer wait,
   * see playlistStallMs; hls.js would wait for ever), no playlist at all for 45 s, or segments that
   * were asked for and have not come for 45 s, once the picture has stood for 20 s (a video's segment
   * may take longer than that on a slow line, see nothingArrivesMs). Its clocks run only while the
   * picture should move: not while paused (by the viewer, a hidden break or a window nobody can see) –
   * before hls.js has a playlist, though, the video is paused only because nothing has started it yet, and
   * the first picture of a new attach is to come for a viewer who has paused as well –, and they start
   * again after a late look (a window the system throttles, the computer asleep), when hls.js's own
   * requests were held back as well.
   */
  private checkStall(): void {
    const now = Date.now();
    const late = now - this.lastStallCheck > 3 * stallTickMs;
    this.lastStallCheck = now;
    // hls.js answers some media errors with a new media source, and Lurk hears of it when the time is 0 already.
    this.notePlace();
    const hls = this.hls;
    if (this.stopped || !hls || !this.stallWatch) return;
    const isDue = !this.video.paused || hls.levels.length === 0 || (this.viewerPaused && !this.hasPicture);
    // While a break is hidden, the stream has to go on behind it, or the break's end is never seen: hls.js asks for
    // ever, as its fatal errors come too far apart to use up the restarts.
    if (late || this.hiding?.afterFailure || (!this.hiding && !isDue)) {
      this.stallWatch.startAgain(now);
      return;
    }
    const cause = this.stallWatch.stalled(now, hls.mainForwardBufferInfo?.len ?? 0, loadingMs(hls));
    if (!cause) return;
    this.failure = cause;
    this.fallBack();
  }

  private attach(url: string, audio: boolean) {
    const preview = this.options.preview === true;
    // The ad-break switch's channel: it plays its variant at every attach while it shows (also when
    // attached anew), and the bar keeps the stream's own quality.
    const detourVariant = preview ? null : (this.showing?.variant ?? null);
    // Restarts and recoveries are counted for each hls.js.
    const restarts = new RecoveryBudget(networkRestarts.limit, networkRestarts.windowMs);
    const recoveries = new RecoveryBudget(mediaRecoveries.limit, mediaRecoveries.windowMs);
    const hls: Hls = new Hls({
      enableWorker: true,
      lowLatencyMode: false,
      backBufferLength: preview ? 0 : 30,
      startPosition: this.startPosition,
      // About two seconds ahead, as the macOS preview buffers.
      ...(preview ? { maxBufferLength: 4, maxMaxBufferLength: 6 } : {}),
      // "Automatic" never loads more than the player can show.
      capLevelToPlayerSize: !preview,
      // A playlist or segment that got no answer is asked again, as one that got a server error.
      playlistLoadPolicy: retryingUnanswered(Hls.DefaultConfig.playlistLoadPolicy),
      fragLoadPolicy: retryingUnanswered(Hls.DefaultConfig.fragLoadPolicy),
      pLoader: playlistLoader({
        master: () => this.master,
        transform: this.transform,
        waitWhileEmpty: this.waitWhileEmpty,
        // The filter threw (the playlist went out as Twitch sent it): a failure while filtering. Not
        // filtering, the playlist was not touched, and hls.js judges it itself.
        onFilterError: () =>
          queueMicrotask(() => {
            if (hls !== this.hls || this.stopped || this.hiding?.afterFailure || !this.filtering) return;
            this.failure = 'filterError';
            this.fallBack();
          }),
      }) as unknown as HlsConfig['pLoader'],
      ...(this.isVideo
        ? { fLoader: segmentLoader() as unknown as HlsConfig['fLoader'], errorController: VideoErrorController }
        : {}),
    });
    this.hls = hls;
    const stallWatch = new StallWatch(!this.isVideo, Date.now());
    this.stallWatch = stallWatch;
    hls.on(Hls.Events.FRAG_LOADING, () => stallWatch.segmentAsked(Date.now()));
    // Not FRAG_BUFFERED: hls.js has asked for the next segment before that gets here, and it reports a
    // segment without any media as buffered, too.
    hls.on(Hls.Events.BUFFER_APPENDED, () => stallWatch.segmentArrived());
    // Once hls.js is done with this playlist.
    hls.on(Hls.Events.LEVEL_UPDATED, () => queueMicrotask(this.lookAfterRead));
    hls.on(Hls.Events.MEDIA_ATTACHING, () => {
      this.hasPicture = false;
      // The first time MANIFEST_PARSED plays it. Then it is a new media source after a failure, whether Lurk or
      // hls.js itself asked for it, and that has paused the video. By itself hls.js plays on only what no 'pause'
      // event had stopped: not what Chromium had paused unseen, nor a video that was over.
      if (hls.levels.length === 0) return;
      if (!this.hiding) this.play();
      // The last word on a video's place, once hls.js has had its own: at a video's end it would begin at 0.
      if (this.isVideo) hls.once(Hls.Events.MEDIA_ATTACHED, () => this.loadAnew(hls));
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      // The variants of what plays, from its master; a level of hls.js is matched to them by bandwidth.
      const variants = this.master ? parseMaster(this.master.text, this.master.url) : [];
      if (preview) {
        const small = previewVariant(variants);
        const index = hls.levels.findIndex((level) => level.bitrate === small?.bandwidth);
        if (index >= 0) hls.currentLevel = index;
      }
      if (detourVariant) {
        // Its level, matched by bandwidth; automatic if the master no longer lists it.
        const index = hls.levels.findIndex((level) => level.bitrate === detourVariant.bandwidth);
        if (index >= 0) hls.currentLevel = index;
        this.play();
        return;
      }
      if (audio) {
        // "Nur Audio": the audio-only playlist is hls.js's one level; the bar keeps the stream's menu.
        this.qualityApplied = true;
        this.callbacks.onLevels(this.levels);
        this.callbacks.onChosenLevel?.(audioOnlyLevel);
        this.play();
        return;
      }
      let chosen = -1;
      // The session's first picture: the preferred quality's variant, matched by bandwidth, kept as the
      // chosen height from then on. "Nur Audio" came here only for a stream without an audio-only
      // variant (pickQuality finds none), which plays automatically, as on macOS.
      const preferred = !preview && !this.qualityApplied ? pickQuality(this.quality, variants) : null;
      this.qualityApplied = true;
      if (preferred && !isAudioOnly(preferred)) {
        chosen = hls.levels.findIndex((level) => level.bitrate === preferred.bandwidth);
        if (chosen >= 0) {
          hls.currentLevel = chosen;
          this.chosenHeight = hls.levels[chosen]!.height || null;
          this.chosenBitrate = preferred.bandwidth;
        }
      }
      // After a reload, a switch or back from "Nur Audio" the chosen quality stays: its variant, matched
      // by bandwidth, else the widest level of its height.
      if (!preview && chosen < 0 && this.chosenHeight !== null) {
        chosen = levelIndexFor(hls.levels, { bitrate: this.chosenBitrate ?? -1, height: this.chosenHeight });
        if (chosen >= 0) hls.currentLevel = chosen;
      }
      if (!preview) {
        this.callbacks.onLevels(this.levels);
        // The bar names the chosen variant; "Nur Audio" also while the second source plays the
        // picture (as the macOS app's label follows the choice).
        const entry = chosen >= 0 ? menuEntryFor(this.levels, hls.levels[chosen]!) : null;
        this.callbacks.onChosenLevel?.(this.audio ? audioOnlyLevel : (entry?.index ?? -1));
      }
      this.play();
    });
    hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
      if (detourVariant || audio) return;
      const level = hls.levels[data.level];
      const entry = level ? menuEntryFor(this.levels, level) : null;
      if (entry) this.callbacks.onLevel(entry.index);
    });
    this.video.addEventListener('loadeddata', this.onPicture);
    this.video.addEventListener('playing', this.onPlaying);
    this.video.addEventListener('play', this.keepHidden);
    this.video.addEventListener('play', this.onPlay);
    this.video.addEventListener('pause', this.onPause);
    this.video.addEventListener('seeking', this.onSeeking);
    document.addEventListener('visibilitychange', this.onVisibility);
    // hls.js has retried what its load policies allow and stopped loading. A network failure is
    // started again, a media failure recovered – a bounded number of times –, the rest runs the ladder.
    hls.on(Hls.Events.ERROR, (_event, data: ErrorData) => {
      if (!data.fatal || hls !== this.hls || this.stopped || this.hiding?.afterFailure) return;
      this.failure = data.details;
      const kind = classifyFatal({
        type: data.type,
        details: data.details,
        code: data.response?.code,
        filtering: this.filtering,
      });
      if (kind === 'network' && restarts.take()) {
        window.clearTimeout(this.recoveryTimer);
        this.recoveryTimer = window.setTimeout(
          () => {
            if (hls === this.hls && !this.stopped && !this.hiding?.afterFailure) this.loadAnew(hls);
          },
          networkRestartDelaysMs[restarts.used - 1]!,
        );
        return;
      }
      if (kind === 'media' && recoveries.take()) {
        // hls.js has already reset the media source for an error it flags so.
        if (((data.errorAction?.flags ?? 0) & resetMediaSourceFlag) === 0) {
          // The second time with the other audio codec, as hls.js advises.
          if (recoveries.used > 1) hls.swapAudioCodec();
          this.notePlace();
          hls.recoverMediaError();
        }
        return;
      }
      this.fallBack();
    });
    hls.loadSource(url);
    hls.attachMedia(this.video);
  }

  /**
   * Keeps where the viewer is in a video, for whenever hls.js starts. The time is 0 until the first picture, and
   * again while the media source is new; the place noted last holds then. In the last second it is a second before
   * the end: told to start at the playlist's end or after it, hls.js begins at 0. `ended` does not tell of that, as
   * a video is some ms longer than its playlist says.
   */
  private notePlace(): void {
    if (!this.isVideo) return;
    const { currentTime, duration } = this.video;
    this.startPosition = currentTime > duration - 1 ? duration - 1 : currentTime || this.startPosition;
  }

  /**
   * hls.js ends what it is loading and asks again. In a video it has to be told where the viewer is: by itself it
   * would begin at 0 before the first picture, and after a seek back whose place has not come yet where the picture
   * had played before.
   */
  private loadAnew(hls: Hls): void {
    hls.startLoad(this.startPosition);
  }

  /**
   * A failure that restarts and recovery did not fix: the macOS app's ladder (shared/playbackFailure),
   * with two deviations that keep it from looping – the second source is dropped before hiding, and
   * a channel of the switch that failed is left out for the rest of the break.
   */
  private fallBack(): void {
    if (this.stopped) return;
    window.clearTimeout(this.recoveryTimer);
    // After the stall watchdog or a filter error hls.js still loads: what it loads no longer counts.
    this.hls?.stopLoad();
    const showing = this.showing;
    // The first source's playlist: what plays, or its reader while the second source plays.
    const reader = this.source === 'backup' ? this.watcher : null;
    const primary = this.source === 'primary' ? this.raw : (reader?.playlist ?? null);
    const step = fallbackStep({
      livePlayer: this.isLivePlayer,
      hiding: this.hiding !== null,
      blockerOn: this.filters !== null,
      filtering: this.filtering,
      onBackup: this.source === 'backup',
      showing: showing !== null,
      primaryEdgeHasAd: primary !== null && edgeHasAd(primary),
      ended: this.raw?.ended === true,
      primaryGoesOn: reader ? reader.goesOn(Date.now()) : primary?.ended === false,
      rebuildsLeft: this.rebuilds.available,
    });
    switch (step) {
      case 'hideAfterFailure':
        // The break was hidden already (and counted): it stays so, read from the first source.
        if (this.source === 'backup') this.dropBackup();
        if (this.hiding) this.hiding.afterFailure = true;
        this.watchAfterFailure();
        break;
      case 'hide': {
        // As if playback had reached the break (the macOS app: the playlist stands still for an ad).
        if (this.source === 'backup') this.dropBackup();
        const until = primary ? estimatedAdEnd(primary) : null;
        this.viewerPause.startAnew(this.moment);
        this.hiding = { since: Date.now(), until, afterFailure: true };
        this.watchAfterFailure();
        if (this.viewerPaused) {
          this.hiding.untold = true;
          // Attached anew in the break, the filter has left nothing of it: no first picture comes before its end.
          if (!this.hasPicture) this.callbacks.onStill?.();
        } else {
          this.video.pause();
          this.callbacks.onAdHide?.(until);
        }
        break;
      }
      case 'primary':
        // Silent, as on macOS.
        this.rebuilds.take();
        this.dropBackup();
        this.playSession('primary');
        break;
      case 'unfiltered':
        this.rebuilds.take();
        this.unfiltered = true;
        this.callbacks.onFilterFailed?.();
        // What plays, again: the switched-to channel, else the first source (rung 2 came first).
        this.playSession(showing ? 'detour' : 'primary');
        break;
      case 'leaveDetour':
        this.rebuilds.take();
        if (showing) this.failedCandidates.add(showing.ref.id);
        this.returnToPrimary();
        break;
      case 'over':
        this.fail(true);
        break;
      case 'fatal':
        this.fail();
        break;
    }
  }

  /** The second source failed: closed, and not opened again until the quality or the shield changes. */
  private dropBackup(): void {
    this.backupDropped = true;
    this.sessions.backup = null;
    this.watcher?.stop();
    this.watcher = null;
    if (this.source === 'backup') {
      this.source = 'primary';
      const primary = this.sessions.primary;
      if (primary) this.master = { url: primary.url, text: primary.text };
    }
  }

  /** While a break is hidden after a failure: the first source, read in the variant it plays in. */
  private watchAfterFailure(): void {
    this.failureWatcher?.stop();
    const primary = this.sessions.primary;
    const variant = primary ? this.watchedVariant(primary) : null;
    this.failureWatcher = variant ? new PlaylistWatcher(variant.url, this.lookAfterRead).start() : null;
  }

  /** The ladder's last rung, or the stream is over: everything stops, and the page says so. */
  private fail(over = false): void {
    if (this.stopped) return;
    this.failed = true;
    window.clearInterval(this.adTimer);
    window.clearInterval(this.candidateTimer);
    window.clearInterval(this.stallTimer);
    window.clearTimeout(this.recoveryTimer);
    for (const reader of [this.watcher, this.primaryWatcher, this.failureWatcher]) reader?.stop();
    this.watcher = null;
    this.primaryWatcher = null;
    this.failureWatcher = null;
    for (const candidate of this.candidates.values()) candidate.watcher.stop();
    this.candidates.clear();
    // Nothing plays behind the error screen, and no late 'playing' takes it away.
    this.stopListening();
    this.notePlace();
    this.hls?.destroy();
    this.hls = null;
    this.video.pause();
    this.setNoAlternative(null);
    if (this.hiding) {
      this.hiding = null;
      this.callbacks.onAdCancel?.();
    }
    if (this.showing) {
      this.showing = null;
      this.callbacks.onDetourEnd?.();
    }
    if (over) this.callbacks.onOver?.(this.viewerPaused);
    else this.callbacks.onFatal(this.failure, this.isVideo ? this.startPosition : null);
  }

  private stopListening(): void {
    this.video.removeEventListener('loadeddata', this.onPicture);
    this.video.removeEventListener('playing', this.onPlaying);
    this.video.removeEventListener('play', this.keepHidden);
    this.video.removeEventListener('play', this.onPlay);
    this.video.removeEventListener('pause', this.onPause);
    this.video.removeEventListener('seeking', this.onSeeking);
    document.removeEventListener('visibilitychange', this.onVisibility);
  }

  private onPlaying = () => this.callbacks.onPlaying();
  private onPicture = () => {
    this.hasPicture = true;
    this.tellStill();
  };

  private tellStill(): void {
    if (this.hasPicture && this.viewerPaused) this.callbacks.onStill?.();
  }

  private get moment(): VideoMoment {
    return {
      unseen: document.hidden,
      pausable: this.video.muted && document.pictureInPictureElement !== this.video,
      adBreak: this.hiding !== null,
      paused: this.video.paused,
      ended: this.video.ended,
      now: Date.now(),
    };
  }

  private onVisibility = () => this.viewerPause.visibilityChanged(this.moment);
  private onPause = () => {
    this.viewerPause.videoPaused(this.moment);
    this.tellStill();
  };
  private onPlay = () => {
    const ended = this.viewerPause.videoPlays(this.moment);
    // A video keeps its place.
    if (ended === 'window' && this.isLivePlayer) this.catchUp();
    else if (ended === 'viewer' || this.hiding?.untold) this.goOn();
  };

  /**
   * The viewer plays on what the viewer had paused. What is loaded before a break that runs plays first, and the break
   * is avoided or hidden once the picture reaches it (but see isTooLate).
   */
  private goOn(): void {
    this.playedOnAt = Date.now();
    this.evaluateAds();
    const { unseen, pausable } = this.moment;
    if (!this.hiding?.untold || (unseen && pausable)) return;
    // The stream had failed in the break, which still runs.
    this.hiding = { since: Date.now(), until: this.hiding.until, afterFailure: true };
    this.callbacks.onAdHide?.(this.hiding.until);
  }

  /**
   * On at the live edge, after the time nobody could see the stream. An ad break there comes first: it is
   * hidden or avoided at once, as the way there leads into it.
   */
  private catchUp(): void {
    this.evaluateAds(true);
    if (this.hiding) return;
    const position = catchUpPosition(this.video.currentTime, this.hls?.liveSyncPosition ?? null);
    if (position !== null) this.video.currentTime = position;
  }

  /**
   * The viewer goes elsewhere in a video, perhaps past the very place whose segments do not come: the
   * stall watchdog gives the new place its whole time. Not in a live stream, where hls.js itself seeks
   * to the live edge again and again meanwhile.
   */
  private onSeeking = () => {
    if (!this.isVideo) return;
    // By its segments' own times a video begins some ms after 0. In that of a broadcast that still runs hls.js
    // loads the end for a place before the beginning, and the picture stood for good.
    const beginning = this.hls?.latestLevelDetails?.fragmentStart ?? 0;
    if (this.video.currentTime < beginning) this.video.currentTime = beginning + 0.01;
    this.startPosition = this.video.currentTime;
    this.stallWatch?.startAgain(Date.now());
  };

  /**
   * A hidden break stays paused, whatever starts the stream meanwhile – a key on its controls, the
   * picture-in-picture window's button, the system's media keys or controls: the macOS app removes
   * the stream while hiding, so nothing can resume it there. Every way on (the break's end, the
   * second source, the switch, the shield) ends hiding before it plays.
   */
  private keepHidden = () => {
    if (this.hiding && !this.video.paused) this.video.pause();
  };

  /**
   * The bar's choice: an entry of the reported menu, -1 for automatic, audioOnlyLevel for "Nur Audio".
   * While the ad-break switch shows another channel, it keeps its variant, and the choice applies when
   * the stream returns (unlike macOS, whose choice restarts the switch mid-break; see DESIGN.md) –
   * "Nur Audio" on the stream's first source. "Nur Audio" chosen while the second source plays (the
   * picture, also under "Nur Audio") goes back to the first source, as the macOS app's applyQuality
   * does: at once when its live edge is clear, else once its break is over (unlike macOS, which goes
   * back at once and shows that break for a moment; see DESIGN.md). A break hidden after a failure
   * takes the choice when it plays anew.
   */
  setLevel(index: number) {
    const hls = this.hls;
    if (!hls) return;
    const entry = this.levels.find((level) => level.index === index) ?? null;
    if (index !== -1 && !entry) return;
    const audio = index === audioOnlyLevel;
    const audioBefore = this.audio;
    this.audio = audio;
    this.chosenHeight = entry && !audio ? entry.height : null;
    this.chosenBitrate = entry && !audio ? entry.bitrate : null;
    this.audioReturn = false;
    // A second source that failed may open again, as the macOS app's applyQuality opens it anew – once
    // the stream plays, when another channel shows or a break is hidden now.
    this.backupDropped = false;
    if (this.showing) {
      if (audio) this.returnToFirstSourceLater();
      return;
    }
    if (this.hiding?.afterFailure) return;
    if (audio && this.source === 'backup') {
      this.audioReturn = true;
      if (this.returnForAudio(Date.now())) return;
    }
    if (audio && audioBefore) return;
    if (this.source === 'primary' && audio !== audioBefore) {
      // From the picture to the audio-only playlist or back: the first source plays anew, from the
      // other playlist (as the macOS app's applyQuality plays the chosen variant); a video keeps its
      // place, as there.
      this.playSession('primary');
      return;
    }
    const level = entry && !audio ? levelIndexFor(hls.levels, entry) : -1;
    // What the viewer chose has its whole time, however long the segment on its way had been loading.
    this.stallWatch?.startAgain(Date.now());
    // nextLevel switches at the next fragment without flushing what is buffered.
    hls.nextLevel = level;
    const { frag, state } = hls.inFlightFragments.main;
    if (level === -1) hls.currentLevel = -1;
    // Back in a lower quality whose playlist it has, and with no more loaded than the segment that plays,
    // hls.js would first load the one on its way to its end: minutes in 1080p, if the line was too slow for
    // it. A live stream's playlist is read again for every choice, which ends the segment.
    else if (this.isVideo && state === 'FRAG_LOADING' && frag && frag.level > level) this.loadAnew(hls);
    // The other source follows the chosen height, as the macOS app's applyQuality opens it anew.
    this.watchOther(true);
  }

  get autoLevelEnabled(): boolean {
    return this.hls?.autoLevelEnabled ?? true;
  }

  destroy() {
    this.destroyed = true;
    window.clearInterval(this.adTimer);
    window.clearInterval(this.candidateTimer);
    window.clearInterval(this.stallTimer);
    window.clearTimeout(this.recoveryTimer);
    this.watcher?.stop();
    this.watcher = null;
    this.primaryWatcher?.stop();
    this.primaryWatcher = null;
    this.failureWatcher?.stop();
    this.failureWatcher = null;
    for (const candidate of this.candidates.values()) candidate.watcher.stop();
    this.candidates.clear();
    this.stopListening();
    this.hls?.destroy();
    this.hls = null;
    this.video.removeAttribute('src');
    this.video.load();
  }
}

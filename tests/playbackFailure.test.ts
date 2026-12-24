import { describe, expect, it } from 'vitest';
import {
  classifyFatal,
  emptyPlaylistRetryMs,
  emptyPlaylistWaitMs,
  failureRebuilds,
  fallbackStep,
  mediaRecoveries,
  networkRestartDelaysMs,
  networkRestarts,
  nothingArrivesMs,
  playlistStallMs,
  ReadGrowth,
  RecoveryBudget,
  retryUnanswered,
  StallWatch,
} from '@shared/playbackFailure';

describe('fatal hls.js errors', () => {
  const network = (details: string, code?: number, filtering = true) =>
    classifyFatal({ type: 'networkError', details, code, filtering });

  it('takes 4xx answers as gone: loading again does not help', () => {
    expect(network('levelLoadError', 404)).toBe('gone');
    expect(network('levelLoadError', 403)).toBe('gone');
    expect(network('fragLoadError', 410)).toBe('gone');
  });

  it('restarts what got no answer, a timeout or a server error', () => {
    expect(network('levelLoadError', 0)).toBe('network');
    expect(network('levelLoadError', 503)).toBe('network');
    expect(network('levelLoadTimeOut')).toBe('network');
    expect(network('fragLoadError', 0)).toBe('network');
    expect(network('manifestLoadError', 500)).toBe('network');
  });

  it('blames the filter for an empty or unreadable playlist only while it prunes', () => {
    expect(network('levelEmptyError', 200)).toBe('filter');
    expect(network('levelParsingError', 200)).toBe('filter');
    expect(network('levelEmptyError', 200, false)).toBe('network');
    expect(network('levelParsingError', 200, false)).toBe('network');
  });

  it('recovers the media element, except for codecs it cannot decode', () => {
    const media = (details: string) => classifyFatal({ type: 'mediaError', details, filtering: true });
    expect(media('bufferAppendError')).toBe('media');
    expect(media('bufferAddCodecError')).toBe('media');
    expect(media('fragParsingError')).toBe('media');
    // Fatal once hls.js has nudged a stall with data buffered three times.
    expect(media('bufferStalledError')).toBe('media');
    expect(media('bufferIncompatibleCodecsError')).toBe('other');
    expect(media('manifestIncompatibleCodecsError')).toBe('other');
  });

  it('takes the demuxer, keys and internal exceptions as beyond recovery', () => {
    for (const type of ['muxError', 'keySystemError', 'otherError']) {
      expect(classifyFatal({ type, details: 'internalException', filtering: false })).toBe('other');
    }
  });
});

describe('recovery budgets', () => {
  it('allows the limit within the window, then refuses until the window has passed', () => {
    let now = 1_000_000;
    const budget = new RecoveryBudget(networkRestarts.limit, networkRestarts.windowMs, () => now);
    expect(budget.take()).toBe(true);
    expect(budget.used).toBe(1);
    now += 10_000;
    expect(budget.take()).toBe(true);
    expect(budget.used).toBe(2);
    expect(budget.available).toBe(false);
    expect(budget.take()).toBe(false);
    // 30 s after the first, one is free again; the second still counts.
    now += 20_000;
    expect(budget.used).toBe(1);
    expect(budget.take()).toBe(true);
    expect(budget.take()).toBe(false);
  });

  it('looks without taking', () => {
    const budget = new RecoveryBudget(1, 1000, () => 0);
    expect(budget.available).toBe(true);
    expect(budget.available).toBe(true);
    expect(budget.take()).toBe(true);
    expect(budget.available).toBe(false);
  });

  it('keeps the numbers of decision D8', () => {
    expect(networkRestarts).toEqual({ limit: 2, windowMs: 30_000 });
    expect(networkRestartDelaysMs).toEqual([1000, 3000]);
    expect(mediaRecoveries).toEqual({ limit: 2, windowMs: 10_000 });
    expect(failureRebuilds).toEqual({ limit: 4, windowMs: 60_000 });
    // The macOS app's PlaylistGateway: 8 more reads, 1.5 s apart.
    expect(emptyPlaylistWaitMs / emptyPlaylistRetryMs).toBe(8);
    expect(playlistStallMs).toBe(30_000);
    // Longer than hls.js takes to get over one bad address by itself (32 and 33 s, measured).
    expect(nothingArrivesMs).toBe(45_000);
  });
});

describe('a playlist read in the background that stops growing', () => {
  it('stalls once its reads span more than 30 s without a new segment', () => {
    const growth = new ReadGrowth();
    expect(growth.stalled).toBe(false);
    growth.note(100, false, 0);
    growth.note(100, false, 15_000);
    growth.note(100, false, 30_000);
    expect(growth.stalled).toBe(false);
    growth.note(100, false, 30_001);
    expect(growth.stalled).toBe(true);
    // A new segment, and it moves again.
    growth.note(101, false, 33_000);
    expect(growth.stalled).toBe(false);
  });

  it('never stalls while it grows, however seldom it is read (a throttled window)', () => {
    const growth = new ReadGrowth();
    growth.note(100, false, 0);
    growth.note(130, false, 60_000);
    growth.note(160, false, 120_000);
    expect(growth.stalled).toBe(false);
  });

  it('never stalls once the playlist has ended', () => {
    const growth = new ReadGrowth();
    growth.note(100, true, 0);
    growth.note(100, true, 60_000);
    expect(growth.stalled).toBe(false);
  });
});

describe('the stall watchdog', () => {
  /** A live playlist, read every 2 s from `from` to `to`, with a new segment each time. */
  function grow(watch: StallWatch, from: number, to: number): StallWatch {
    for (let at = from; at <= to; at += 2000) watch.playlistRead(1000 + at / 2000, false, at);
    return watch;
  }
  const live = (until: number) => grow(new StallWatch(true, 0), 0, until);

  it('fails a live playlist without a new segment for 30 s, whatever is still to be played', () => {
    const watch = live(60_000);
    watch.playlistRead(1030, false, 80_000);
    expect(watch.stalled(89_999, 10)).toBeNull();
    expect(watch.stalled(90_000, 10)).toBe('playlistStalled');
  });

  it('fails a stream or a video whose playlist never comes, after 45 s', () => {
    for (const isLive of [true, false]) {
      const watch = new StallWatch(isLive, 0);
      expect(watch.stalled(44_999, 0)).toBeNull();
      expect(watch.stalled(45_000, 0)).toBe('playlistStalled');
    }
  });

  it('waits for nothing more of a video’s playlist, nor of a stream that is over', () => {
    const video = new StallWatch(false, 0);
    video.playlistRead(0, true, 1000);
    expect(video.stalled(3_600_000, 0)).toBeNull();
    const ended = live(60_000);
    // Its last segments may be gone by now: an ended stream is no failure.
    ended.segmentFailed(60_000);
    ended.playlistRead(1030, true, 62_000);
    expect(ended.stalled(3_600_000, 0)).toBeNull();
  });

  it('fails a stream or a video whose segments have failed for 45 s, once what was loaded has played', () => {
    const video = new StallWatch(false, 0);
    video.playlistRead(0, true, 0);
    for (const watch of [live(100_000), video]) {
      watch.segmentFailed(100_000);
      // Counted from the first failure, not from the last.
      watch.segmentFailed(130_000);
      if (watch !== video) grow(watch, 102_000, 144_000);
      expect(watch.stalled(144_999, 0)).toBeNull();
      expect(watch.stalled(145_000, 0)).toBe('segmentsStalled');
      // While the picture still runs, no error covers it.
      expect(watch.stalled(145_000, 20)).toBeNull();
    }
  });

  it('forgets the failures once a segment arrives, as when hls.js leaves one bad segment out', () => {
    const watch = live(100_000);
    watch.segmentFailed(100_000);
    watch.segmentArrived();
    grow(watch, 102_000, 180_000);
    expect(watch.stalled(180_000, 0)).toBeNull();
    watch.segmentFailed(180_000);
    grow(watch, 182_000, 200_000);
    expect(watch.stalled(200_000, 0)).toBeNull();
  });

  // A full buffer (after a pause), a break the filter removes, a window never shown: none is asked for.
  it('takes a stream that gets no segment for well while none has failed', () => {
    const watch = live(600_000);
    expect(watch.stalled(600_000, 0)).toBeNull();
    watch.startAgain(601_000);
    grow(watch, 602_000, 700_000);
    expect(watch.stalled(700_000, 0)).toBeNull();
  });

  it('starts every clock again after a pause, a hidden break or a time it could not watch', () => {
    const waiting = new StallWatch(true, 0);
    waiting.startAgain(40_000);
    expect(waiting.stalled(84_999, 0)).toBeNull();
    expect(waiting.stalled(85_000, 0)).toBe('playlistStalled');

    const frozen = live(60_000);
    frozen.startAgain(80_000);
    expect(frozen.stalled(109_999, 0)).toBeNull();
    expect(frozen.stalled(110_000, 0)).toBe('playlistStalled');

    const failing = live(100_000);
    failing.segmentFailed(100_000);
    grow(failing, 102_000, 140_000);
    failing.startAgain(140_000);
    grow(failing, 142_000, 184_000);
    expect(failing.stalled(184_999, 0)).toBeNull();
    expect(failing.stalled(185_000, 0)).toBe('segmentsStalled');
  });
});

describe('retrying requests without an answer', () => {
  const config = { maxNumRetry: 2 };

  it('retries code 0 as long as retries are left, for playlists and segments alike', () => {
    expect(retryUnanswered(config, 0, false, { code: 0 }, false)).toBe(true);
    expect(retryUnanswered(config, 1, false, { code: 0 }, false)).toBe(true);
    expect(retryUnanswered(config, 2, false, { code: 0 }, false)).toBe(false);
    expect(retryUnanswered({ maxNumRetry: 6 }, 5, false, { code: 0 }, false)).toBe(true);
  });

  it("keeps hls.js's own answer for everything else", () => {
    expect(retryUnanswered(config, 0, false, { code: 503 }, true)).toBe(true);
    expect(retryUnanswered(config, 0, false, { code: 404 }, false)).toBe(false);
    expect(retryUnanswered(config, 0, false, undefined, false)).toBe(false);
    expect(retryUnanswered(null, 0, false, { code: 0 }, false)).toBe(false);
  });
});

describe('the failure ladder (the macOS app order)', () => {
  const base = {
    livePlayer: true,
    hiding: false,
    blockerOn: true,
    filtering: true,
    onBackup: false,
    showing: false,
    primaryEdgeHasAd: false,
    rebuildsLeft: true,
  };

  it('hides an ad at the live edge while the blocker is on, also from the second source', () => {
    expect(fallbackStep({ ...base, primaryEdgeHasAd: true })).toBe('hide');
    expect(fallbackStep({ ...base, primaryEdgeHasAd: true, onBackup: true })).toBe('hide');
    expect(fallbackStep({ ...base, primaryEdgeHasAd: true, filtering: false })).toBe('hide');
  });

  it('hides nothing while the blocker is off', () => {
    expect(fallbackStep({ ...base, blockerOn: false, filtering: false, primaryEdgeHasAd: true })).toBe('fatal');
  });

  it('goes back to the first source when the second fails', () => {
    expect(fallbackStep({ ...base, onBackup: true })).toBe('primary');
    expect(fallbackStep({ ...base, onBackup: true, filtering: false })).toBe('primary');
  });

  it('plays unfiltered after the first failure while filtering, then shows the error', () => {
    expect(fallbackStep(base)).toBe('unfiltered');
    expect(fallbackStep({ ...base, filtering: false })).toBe('fatal');
  });

  it('leaves the switched-to channel after the filter, as the macOS app does', () => {
    expect(fallbackStep({ ...base, showing: true })).toBe('unfiltered');
    expect(fallbackStep({ ...base, showing: true, filtering: false })).toBe('leaveDetour');
    // The switch without the blocker: straight back to the stream.
    expect(fallbackStep({ ...base, showing: true, blockerOn: false, filtering: false })).toBe('leaveDetour');
  });

  it('never hides for the stream while another channel shows, nor blames the second source then', () => {
    expect(fallbackStep({ ...base, showing: true, primaryEdgeHasAd: true, filtering: false })).toBe('leaveDetour');
    expect(fallbackStep({ ...base, showing: true, onBackup: true, filtering: false })).toBe('leaveDetour');
  });

  it('keeps a hidden break hidden, whatever else holds', () => {
    expect(fallbackStep({ ...base, hiding: true })).toBe('hideAfterFailure');
    expect(fallbackStep({ ...base, hiding: true, rebuildsLeft: false })).toBe('hideAfterFailure');
    expect(fallbackStep({ ...base, hiding: true, onBackup: true })).toBe('hideAfterFailure');
  });

  it('shows the error once the rebuilds are used up', () => {
    expect(fallbackStep({ ...base, rebuildsLeft: false })).toBe('fatal');
    expect(fallbackStep({ ...base, rebuildsLeft: false, primaryEdgeHasAd: true })).toBe('fatal');
    expect(fallbackStep({ ...base, rebuildsLeft: false, showing: true })).toBe('fatal');
  });

  it('has no ladder for a video or a preview', () => {
    expect(fallbackStep({ ...base, livePlayer: false })).toBe('fatal');
    expect(fallbackStep({ ...base, livePlayer: false, hiding: true, primaryEdgeHasAd: true })).toBe('fatal');
  });
});

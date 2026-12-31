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
  pictureStandsMs,
  playlistStallMs,
  ReadGrowth,
  RecoveryBudget,
  retryUnanswered,
  segmentWaitMs,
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
    // Longer than hls.js takes to go on once a long buffer has played (6 s, measured).
    expect(pictureStandsMs).toBe(20_000);
    // Two of a video's segments have to be given up, not one.
    expect(segmentWaitMs).toBe(30_000);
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
  /** The watchdog looks at `at`, and the picture has nothing left to play from then on. */
  function stands(watch: StallWatch, at: number): void {
    expect(watch.stalled(at, 0)).toBeNull();
  }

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
    stands(video, 1000);
    expect(video.stalled(3_600_000, 0)).toBeNull();
    const ended = live(60_000);
    stands(ended, 61_000);
    ended.playlistRead(1030, true, 62_000);
    expect(ended.stalled(3_600_000, 0)).toBeNull();
  });

  it('fails a stream or a video whose segments have not come for 45 s, once what was loaded has played', () => {
    const video = new StallWatch(false, 0);
    video.playlistRead(0, true, 0);
    const growing = live(100_000);
    // Its last segments: nothing else would end the wait for them.
    const over = live(60_000);
    over.playlistRead(1030, true, 62_000);
    for (const watch of [growing, over, video]) {
      watch.segmentAsked(100_000);
      stands(watch, 101_000);
      // Counted from the first one asked for, not from the last.
      watch.segmentAsked(130_000);
      if (watch === growing) grow(watch, 102_000, 144_000);
      expect(watch.stalled(144_999, 0)).toBeNull();
      expect(watch.stalled(145_000, 0)).toBe('segmentsStalled');
      // While the picture still runs, no error covers it.
      expect(watch.stalled(145_000, 20)).toBeNull();
    }
  });

  // Ten seconds in 1080p take minutes on a slow line; the main process gives up what does not come.
  it('counts the time a video’s segment loads only once it has failed', () => {
    const video = new StallWatch(false, 0);
    video.playlistRead(0, true, 0);
    video.segmentAsked(100_000);
    stands(video, 101_000);
    expect(video.stalled(400_000, 0, 300_000)).toBeNull();
    // A gap in the line, and it has failed: of the 300 s only the 30 count that the main process waits.
    expect(video.stalled(402_000, 0)).toBeNull();
    // The next one has the whole time as well, and has failed at 431 s.
    expect(video.stalled(430_000, 0, 28_000)).toBeNull();
    expect(video.stalled(432_000, 0)).toBe('segmentsStalled');
    // A live stream's are short: whatever loads for so long comes too late.
    const stream = live(100_000);
    stream.segmentAsked(100_000);
    stands(stream, 101_000);
    grow(stream, 102_000, 144_000);
    expect(stream.stalled(145_000, 0, 45_000)).toBe('segmentsStalled');
  });

  it('counts nothing of a video’s segment from before a pause, once it has failed', () => {
    const video = new StallWatch(false, 0);
    video.playlistRead(0, true, 0);
    video.segmentAsked(100_000);
    stands(video, 101_000);
    video.startAgain(300_000);
    stands(video, 301_000);
    expect(video.stalled(302_000, 0, 202_000)).toBeNull();
    expect(video.stalled(304_000, 0)).toBeNull();
    expect(video.stalled(344_999, 0)).toBeNull();
    expect(video.stalled(345_000, 0)).toBe('segmentsStalled');
  });

  // A choice by hand drops the segment on its way, and with a long buffer hls.js asks for the next much later.
  it('counts nothing from before the last 25 s of what is loaded, and is no later for it', () => {
    const [slow, broken] = [new StallWatch(false, 0), new StallWatch(false, 0)];
    for (const watch of [slow, broken]) {
      watch.playlistRead(0, true, 0);
      watch.segmentAsked(100_000);
      // 120 s are loaded.
      for (let at = 102_000; at < 220_000; at += 2000) {
        const loadingMs = watch === slow ? Math.max(0, at - 160_000) : 0;
        expect(watch.stalled(at, 220 - at / 1000, loadingMs)).toBeNull();
      }
      stands(watch, 220_000);
    }
    expect(slow.stalled(300_000, 0, 140_000)).toBeNull();
    expect(broken.stalled(239_999, 0)).toBeNull();
    expect(broken.stalled(240_000, 0)).toBe('segmentsStalled');
  });

  // What is loaded may go at once: the picture goes elsewhere, or hls.js throws it away for another quality.
  it('counts from when less than 25 s were left, however suddenly they went', () => {
    for (const [ahead, failsAt] of [
      [25, 205_000],
      [24, 182_000],
    ] as const) {
      const watch = new StallWatch(false, 0);
      watch.playlistRead(0, true, 0);
      watch.segmentAsked(100_000);
      for (let at = 102_000; at <= 160_000; at += 2000) expect(watch.stalled(at, ahead)).toBeNull();
      stands(watch, 162_000);
      expect(watch.stalled(failsAt - 1, 0)).toBeNull();
      expect(watch.stalled(failsAt, 0)).toBe('segmentsStalled');
    }
  });

  // Behind the live edge hls.js gives up a request that hangs only once the picture stands.
  it('waits 20 s more once a long buffer has played, however long a segment has been awaited', () => {
    const watch = live(100_000);
    watch.segmentAsked(100_000);
    grow(watch, 102_000, 220_000);
    expect(watch.stalled(170_000, 2)).toBeNull();
    stands(watch, 172_000);
    expect(watch.stalled(191_999, 0)).toBeNull();
    expect(watch.stalled(192_000, 0)).toBe('segmentsStalled');
    // It ran again for a moment.
    expect(watch.stalled(194_000, 2)).toBeNull();
    stands(watch, 196_000);
    expect(watch.stalled(215_999, 0)).toBeNull();
    expect(watch.stalled(216_000, 0)).toBe('segmentsStalled');
  });

  it('counts anew once a segment arrives, as when hls.js leaves one bad segment out', () => {
    const watch = live(100_000);
    watch.segmentAsked(100_000);
    stands(watch, 101_000);
    watch.segmentArrived();
    grow(watch, 102_000, 180_000);
    expect(watch.stalled(180_000, 0)).toBeNull();
    watch.segmentAsked(180_000);
    grow(watch, 182_000, 200_000);
    expect(watch.stalled(200_000, 0)).toBeNull();
  });

  // A full buffer (after a pause), a break the filter removes, a window never shown: none is asked for.
  it('takes a stream that gets no segment for well while none is asked for', () => {
    const watch = live(160_000);
    expect(watch.stalled(100_000, 60)).toBeNull();
    stands(watch, 160_000);
    grow(watch, 162_000, 600_000);
    expect(watch.stalled(600_000, 0)).toBeNull();
    watch.startAgain(601_000);
    stands(watch, 602_000);
    grow(watch, 602_000, 700_000);
    expect(watch.stalled(700_000, 0)).toBeNull();
    watch.playlistRead(1351, false, 702_000, true);
    grow(watch, 704_000, 800_000);
    expect(watch.stalled(800_000, 0)).toBeNull();
  });

  // hls.js may have given up the last segment before the break; only now is there a next one.
  it('gives the segments the whole time again after a break that the filter removes', () => {
    const watch = live(100_000);
    watch.segmentAsked(100_000);
    stands(watch, 101_000);
    for (let at = 102_000; at <= 140_000; at += 2000) watch.playlistRead(1000 + at / 2000, false, at, at < 140_000);
    grow(watch, 142_000, 184_000);
    expect(watch.stalled(184_999, 0)).toBeNull();
    expect(watch.stalled(185_000, 0)).toBe('segmentsStalled');
  });

  it('counts on during a break that the filter removes: the stream is hidden then', () => {
    const watch = live(100_000);
    watch.segmentAsked(100_000);
    stands(watch, 101_000);
    for (let at = 102_000; at <= 144_000; at += 2000) watch.playlistRead(1000 + at / 2000, false, at, true);
    expect(watch.stalled(145_000, 0)).toBe('segmentsStalled');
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

    const missing = live(100_000);
    missing.segmentAsked(100_000);
    stands(missing, 101_000);
    grow(missing, 102_000, 140_000);
    missing.startAgain(140_000);
    stands(missing, 142_000);
    grow(missing, 142_000, 184_000);
    expect(missing.stalled(184_999, 0)).toBeNull();
    expect(missing.stalled(185_000, 0)).toBe('segmentsStalled');
    // Nor has the picture stood all the while.
    missing.startAgain(186_000);
    grow(missing, 186_000, 260_000);
    stands(missing, 240_000);
    expect(missing.stalled(259_999, 0)).toBeNull();
    expect(missing.stalled(260_000, 0)).toBe('segmentsStalled');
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
    ended: false,
    primaryGoesOn: false,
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

  it('ends without blaming anyone once the stream is over', () => {
    expect(fallbackStep({ ...base, ended: true })).toBe('over');
    expect(fallbackStep({ ...base, ended: true, onBackup: true })).toBe('over');
    // The second source's session alone has ended.
    expect(fallbackStep({ ...base, ended: true, onBackup: true, primaryGoesOn: true })).toBe('primary');
    expect(fallbackStep({ ...base, ended: true, primaryEdgeHasAd: true, rebuildsLeft: false })).toBe('over');
    // A hidden break first runs out; the end of another channel is not the stream's, nor the filter's fault.
    expect(fallbackStep({ ...base, ended: true, hiding: true })).toBe('hideAfterFailure');
    expect(fallbackStep({ ...base, ended: true, showing: true })).toBe('leaveDetour');
    expect(fallbackStep({ ...base, ended: true, showing: true, filtering: false })).toBe('leaveDetour');
  });

  it('has no ladder for a video or a preview', () => {
    expect(fallbackStep({ ...base, livePlayer: false })).toBe('fatal');
    // A video's playlist always has its end tag.
    expect(fallbackStep({ ...base, livePlayer: false, ended: true })).toBe('fatal');
    expect(fallbackStep({ ...base, livePlayer: false, hiding: true, primaryEdgeHasAd: true })).toBe('fatal');
  });
});

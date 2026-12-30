// Whether the viewer has paused what plays, from what the video and the window tell. The engine with it, over ad
// breaks and failures: tests/engineStall.test.ts.

import { beforeEach, describe, expect, it } from 'vitest';
import { ViewerPause, type VideoMoment } from '../src/shared/viewerPause';

let pause: ViewerPause;
let moment: VideoMoment;

const isPaused = () => pause.isPaused(moment);
const wait = (ms: number) => void (moment.now += ms);
/** The video is paused, whoever does it, and says so. */
const pauses = () => {
  moment.paused = true;
  pause.videoPaused(moment);
};
/** The video is played, whoever does it, and says so. */
const plays = () => {
  moment.paused = false;
  return pause.videoPlays(moment);
};
/** The browser pauses it without a word, and Lurk loads something new. */
const loadsAnew = () => {
  pause.startAnew(moment);
  moment.paused = true;
};
/** The window goes out of sight, or comes back. */
const setUnseen = (unseen: boolean) => {
  moment.unseen = unseen;
  pause.visibilityChanged(moment);
};

beforeEach(() => {
  pause = new ViewerPause();
  moment = { unseen: false, live: true, pausable: true, adBreak: false, paused: false, ended: false, now: 1_000_000 };
});

describe('the viewer', () => {
  it('has paused it from the pause until it plays again', () => {
    expect(isPaused()).toBe(false);
    pauses();
    expect(isPaused()).toBe(true);
    wait(3_600_000);
    expect(isPaused()).toBe(true);
    expect(plays()).toBe(true);
    expect(isPaused()).toBe(false);
  });

  it('has not paused it by opening it: it is still to play', () => {
    moment.paused = true;
    expect(isPaused()).toBe(false);
    expect(plays()).toBe(false);
  });

  it('had paused the stream whose place this one takes', () => {
    pause = new ViewerPause(true);
    moment.paused = true;
    expect(isPaused()).toBe(true);
    expect(plays()).toBe(true);
    expect(isPaused()).toBe(false);
  });

  it('has still paused it when the source is a new one, however often', () => {
    pauses();
    for (let i = 0; i < 3; i++) {
      loadsAnew();
      expect(isPaused()).toBe(true);
    }
    expect(plays()).toBe(true);
    loadsAnew();
    expect(isPaused()).toBe(false);
  });
});

describe('a pause that is not the viewer’s', () => {
  it('is the end of a video, also of one the viewer goes back in', () => {
    moment = { ...moment, live: false, ended: true };
    pauses();
    expect(isPaused()).toBe(false);
    loadsAnew();
    moment.ended = false;
    expect(isPaused()).toBe(false);
  });

  it('is a hidden ad break’s, whoever pauses during it', () => {
    moment.adBreak = true;
    pauses();
    pauses();
    expect(isPaused()).toBe(false);
    moment.adBreak = false;
    expect(isPaused()).toBe(false);
    expect(plays()).toBe(false);
  });

  it('is over when the video already plays again as the event comes', () => {
    moment.paused = false;
    pause.videoPaused(moment);
    expect(isPaused()).toBe(false);
  });

  it('comes from a media source that is new', () => {
    loadsAnew();
    expect(isPaused()).toBe(false);
  });
});

// Chromium pauses what has no sound, a live stream and a video alike, and plays it on at the return.
describe.each([true, false])('a window nobody can see (a live stream: %s)', (live) => {
  beforeEach(() => void (moment.live = live));

  it('has paused it, not the viewer', () => {
    setUnseen(true);
    pauses();
    expect(isPaused()).toBe(false);
    wait(600_000);
    expect(isPaused()).toBe(false);
    setUnseen(false);
    wait(1);
    expect(isPaused()).toBe(false);
    expect(plays()).toBe(false);
    expect(isPaused()).toBe(false);
  });

  it('leaves the pause of the viewer who had paused it before', () => {
    pauses();
    setUnseen(true);
    expect(isPaused()).toBe(true);
    wait(600_000);
    setUnseen(false);
    expect(isPaused()).toBe(true);
    expect(plays()).toBe(true);
  });

  it('shows who has paused it half a second after the return: Chromium has not played it on', () => {
    setUnseen(true);
    pauses();
    wait(600_000);
    setUnseen(false);
    wait(501);
    expect(isPaused()).toBe(true);
    expect(plays()).toBe(true);
  });

  it('has not paused what has sound, or its own window: that was the viewer', () => {
    moment.pausable = false;
    setUnseen(true);
    pauses();
    expect(isPaused()).toBe(true);
    setUnseen(false);
    expect(isPaused()).toBe(true);
  });

  it('counts no more once Lurk has loaded anew: Chromium does not play that on', () => {
    setUnseen(true);
    pauses();
    loadsAnew();
    setUnseen(false);
    wait(10_000);
    expect(isPaused()).toBe(false);
  });

  it('lets nobody play it on meanwhile: Chromium pauses it again at once', () => {
    pauses();
    setUnseen(true);
    expect(plays()).toBe(false);
    pauses();
    expect(isPaused()).toBe(false);
    setUnseen(false);
    wait(1);
    expect(plays()).toBe(false);
  });
});

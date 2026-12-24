// Watch time: what counts of what the picture does, and that it is taken from the video's own events –
// in a page whose timers come once a minute, as Chromium runs those of a hidden window without sound.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countWatchTime } from '../src/renderer/src/player/countWatchTime';

/** The stream's video as far as the counting sees it: its place, its state and its events. */
class FakeVideo extends EventTarget {
  currentTime = 0;
  paused = false;
  seeking = false;

  /** The picture moves on for so many seconds of the day; its place is reported four times a second. */
  play(seconds: number, speed = 1): void {
    for (let i = 0; i < seconds * 4; i++) {
      this.currentTime += speed / 4;
      this.dispatchEvent(new Event('timeupdate'));
      vi.advanceTimersByTime(250);
    }
  }

  /** Time goes by, and the picture stands still. */
  stand(seconds: number): void {
    vi.advanceTimersByTime(seconds * 1000);
  }

  /**
   * The new place counts at once, then comes 'seeking', and the place again once it is reached. `onItsWay`:
   * a report from before the jump still arrives, which then reads the new place.
   */
  jump(to: number, onItsWay = false): void {
    this.currentTime = to;
    this.seeking = true;
    if (onItsWay) this.dispatchEvent(new Event('timeupdate'));
    this.dispatchEvent(new Event('seeking'));
    this.stand(0.5);
    this.seeking = false;
    this.dispatchEvent(new Event('timeupdate'));
  }

  pause(): void {
    this.paused = true;
    this.dispatchEvent(new Event('timeupdate'));
  }

  resume(): void {
    this.paused = false;
  }
}

let video: FakeVideo;
let channel: string | null;
let counted: Record<string, number>;
let portions: number[];
let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', {
    setInterval: (run: () => void, ms: number) => setInterval(run, Math.max(ms, 60_000)),
    clearInterval,
  });
  video = new FakeVideo();
  channel = '1';
  counted = {};
  portions = [];
  stop = countWatchTime(
    video as unknown as HTMLVideoElement,
    () => channel,
    (id, seconds) => {
      counted[id] = (counted[id] ?? 0) + seconds;
      portions.push(seconds);
    },
  );
  // The first look only says where the picture is.
  video.play(0.25);
});

afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('watch time', () => {
  it('counts every 5 s the picture plays, while the timers stand still', () => {
    video.play(4.75);
    expect(counted).toEqual({});
    video.play(0.25);
    expect(counted).toEqual({ '1': 5 });
    video.play(215);
    expect(counted).toEqual({ '1': 220 });
    // The main process takes 10 s at most.
    expect(new Set(portions)).toEqual(new Set([5]));
  });

  it('does not count a pause or a stall, and goes on with the portion after it', () => {
    video.play(3);
    video.pause();
    video.stand(3600);
    video.resume();
    video.play(1);
    // Nothing to play: Chromium reports nothing, as the place stays the same.
    video.stand(30);
    expect(counted).toEqual({});
    video.play(1);
    expect(counted).toEqual({ '1': 5 });
  });

  it('does not count a place chosen during a pause', () => {
    video.pause();
    for (let place = 1; place <= 60; place++) {
      video.currentTime = place;
      video.dispatchEvent(new Event('timeupdate'));
    }
    video.resume();
    expect(counted).toEqual({});
    video.play(5);
    expect(counted).toEqual({ '1': 5 });
  });

  it('does not count a jump, forward or back, however short', () => {
    video.play(100);
    expect(counted).toEqual({ '1': 100 });
    video.jump(5000);
    video.jump(20);
    // A step of 1.5 s could have been played.
    for (let i = 0; i < 20; i++) video.jump(video.currentTime + 1.5, i % 2 === 0);
    expect(counted).toEqual({ '1': 100 });
    video.play(5);
    expect(counted).toEqual({ '1': 105 });
  });

  it('goes by what the picture shows at another speed, as the macOS app does', () => {
    video.play(10, 2);
    expect(counted).toEqual({ '1': 20 });
    video.play(10, 0.5);
    expect(counted).toEqual({ '1': 25 });
  });

  it('loses nothing where a report does not fall on the end of a portion', () => {
    // 0.3 s from one report to the next: a portion is full at 5.1 s.
    video.play(101, 1.2);
    expect(counted).toEqual({ '1': 120 });
  });

  it('goes on at once when the stream is attached anew and begins at 0, which is no seek', () => {
    video.play(100);
    video.currentTime = 0;
    video.dispatchEvent(new Event('timeupdate'));
    video.play(5);
    expect(counted).toEqual({ '1': 105 });
  });

  it('gives each channel its own time, and what was left of a portion to none', () => {
    video.play(9);
    // The ad-break switch shows another channel, in the same video.
    channel = '2';
    video.jump(700);
    video.play(4);
    channel = '1';
    video.jump(90);
    video.play(4);
    expect(counted).toEqual({ '1': 5 });
    video.play(1);
    expect(counted).toEqual({ '1': 10 });
  });

  it('counts nothing while no channel does: a hidden break, the spinner', () => {
    channel = null;
    video.play(60);
    expect(counted).toEqual({});
  });

  it("counts nothing of a leap over the computer's sleep, and goes on after it", () => {
    video.play(3);
    video.currentTime += 40;
    video.dispatchEvent(new Event('timeupdate'));
    expect(counted).toEqual({});
    video.play(2);
    expect(counted).toEqual({ '1': 5 });
  });

  it('ends with the player', () => {
    stop();
    video.play(60);
    expect(counted).toEqual({});
  });
});

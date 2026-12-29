// Who paused a stream nobody can see, and whether it has to catch up at the return. The engine with it, in
// a window as Chromium treats it: tests/engineStall.test.ts.

import { beforeEach, describe, expect, it } from 'vitest';
import { catchUpPosition, UnseenStream, type PlayerMoment } from '../src/shared/unseenStream';

let stream: UnseenStream;
let moment: PlayerMoment;

/** The window goes out of sight, or comes back. */
const setUnseen = (unseen: boolean) => {
  moment.unseen = unseen;
  stream.visibilityChanged(moment);
};
const wait = (ms: number) => void (moment.now += ms);
const pause = () => stream.videoPaused(moment);
const play = () => stream.videoPlays(moment);
const held = () => stream.isHeld(moment);

beforeEach(() => {
  stream = new UnseenStream();
  moment = { unseen: false, live: true, pausable: true, adBreak: false, now: 1_000_000 };
});

describe('a stream nobody can see', () => {
  it('is held by the window that paused it, and catches up when Chromium plays on at the return', () => {
    setUnseen(true);
    expect(held()).toBe(false);
    pause();
    expect(held()).toBe(true);
    wait(480_000);
    expect(held()).toBe(true);
    setUnseen(false);
    wait(1);
    expect(held()).toBe(true);
    expect(play()).toBe(true);
    expect(held()).toBe(false);
  });

  it('catches up at every return, and only then', () => {
    for (let i = 0; i < 3; i++) {
      setUnseen(true);
      pause();
      wait(10_000);
      setUnseen(false);
      expect(play()).toBe(true);
      // The viewer's own pause and start.
      wait(100);
      pause();
      expect(held()).toBe(false);
      expect(play()).toBe(false);
      wait(10_000);
    }
  });

  it('does not depend on whether the page hears of the window or of the video first', () => {
    setUnseen(true);
    setUnseen(false);
    wait(60_000);
    moment.unseen = true;
    pause();
    setUnseen(true);
    expect(held()).toBe(true);
    wait(60_000);
    moment.unseen = false;
    expect(play()).toBe(true);
    setUnseen(false);
    expect(held()).toBe(false);
  });

  it('stays paused by the viewer who paused it before', () => {
    pause();
    setUnseen(true);
    expect(held()).toBe(false);
    setUnseen(false);
    expect(play()).toBe(false);
  });

  it('stays paused by the viewer who paused it meanwhile: Chromium does not play on', () => {
    setUnseen(true);
    pause();
    wait(60_000);
    setUnseen(false);
    wait(501);
    expect(held()).toBe(false);
    expect(play()).toBe(false);
    // Nor at the next return.
    setUnseen(true);
    pause();
    setUnseen(false);
    wait(501);
    setUnseen(true);
    expect(held()).toBe(false);
    setUnseen(false);
    expect(play()).toBe(false);
  });

  it('is held again when something starts it meanwhile and Chromium pauses it at once', () => {
    setUnseen(true);
    pause();
    expect(play()).toBe(false);
    expect(held()).toBe(false);
    pause();
    expect(held()).toBe(true);
    setUnseen(false);
    expect(play()).toBe(true);
  });

  it('is still held when the window is gone again before Chromium could play on', () => {
    setUnseen(true);
    pause();
    wait(60_000);
    setUnseen(false);
    setUnseen(true);
    expect(held()).toBe(true);
    // Chromium's start and its next pause arrive late.
    expect(play()).toBe(false);
    pause();
    wait(60_000);
    setUnseen(false);
    expect(play()).toBe(true);
  });

  it('is not held while it plays: with sound, in picture-in-picture', () => {
    setUnseen(true);
    wait(60_000);
    expect(held()).toBe(false);
    setUnseen(false);
    expect(play()).toBe(false);
  });

  it('is paused by the viewer where Chromium pauses nothing: with sound, in picture-in-picture', () => {
    moment.pausable = false;
    setUnseen(true);
    pause();
    expect(held()).toBe(false);
    setUnseen(false);
    expect(play()).toBe(false);
  });

  it('is never a video, which keeps its place', () => {
    moment.live = false;
    setUnseen(true);
    pause();
    expect(held()).toBe(false);
    setUnseen(false);
    expect(play()).toBe(false);
  });

  it('is not held during a hidden ad break, which ends by itself', () => {
    setUnseen(true);
    moment.adBreak = true;
    pause();
    expect(held()).toBe(false);
    setUnseen(false);
    expect(play()).toBe(false);
  });

  it('is not held by the window any more when a failure hides an ad break meanwhile', () => {
    setUnseen(true);
    pause();
    moment.adBreak = true;
    expect(held()).toBe(false);
    setUnseen(false);
    expect(play()).toBe(false);
  });
});

describe('where it catches up', () => {
  it('goes on at the live edge', () => {
    expect(catchUpPosition(130, 610)).toBe(610);
  });

  it('stays where it is near the edge, ahead of it, or while hls.js knows none', () => {
    for (const edge of [131.5, 130, 100, null, NaN, Infinity]) expect(catchUpPosition(130, edge)).toBe(null);
  });
});

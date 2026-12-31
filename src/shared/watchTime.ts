// How long a channel is watched: the ad-break switch prefers the subscription watched longest, and the
// search ranks by it. Counted from the picture's own clock, as the macOS app's time observer does, so
// nothing else matters: not the volume, nor whether anybody can see the window, nor the time of day.

/** Handed over in portions of 5 s of playback (the macOS app's time observer). */
const portion = 5;
/**
 * More than this between two looks (s) was not watched. Chromium reports the picture's place about four
 * times a second while it plays, also in a hidden window (measured on macOS): a leap without a seek is
 * a page that hung, or a clock that ran on while the computer slept.
 */
const longestStep = 2;

export class WatchTime {
  private channel: string | null = null;
  private position = 0;
  private played = 0;

  /** `add`: seconds a channel was watched. */
  constructor(private readonly add: (channelId: string, seconds: number) => void) {}

  /**
   * The picture is at `position` (s). `channel`: whose it is, or null while none counts; `playing`:
   * it got there by itself, not in a pause or by a jump.
   */
  look(channel: string | null, position: number, playing: boolean): void {
    const step = position - this.position;
    this.position = position;
    if (channel !== this.channel) {
      // What the last channel had of a portion is nobody else's.
      this.channel = channel;
      this.played = 0;
      return;
    }
    if (channel === null || !playing || step <= 0 || step > longestStep) return;
    this.played += step;
    if (this.played < portion) return;
    this.played -= portion;
    this.add(channel, portion);
  }
}

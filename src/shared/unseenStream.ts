// A muted live stream nobody can see. While a window is hidden, minimised or covered, Chromium pauses a
// video without sound, pauses it again at once whoever plays it meanwhile, and plays it on by itself once
// the window can be seen again – from the old place, as far behind as the window was away (measured on
// macOS). Lurk leaves the pause and catches up with the live edge afterwards. A deliberate deviation from
// the macOS app, where nothing pauses the stream: here that would take about a third of a processor core and
// keep the display awake (DESIGN.md).
//
// This file is the whole decision. To play on instead, the window would switch Chromium's throttling off
// (backgroundThrottling): a page then never counts as hidden, and nothing here happens any more.

/**
 * Chromium plays on within 1 ms of the window's return (measured on macOS). Whoever starts the stream later
 * than this is the viewer, and a pause of the viewer's keeps its place.
 */
const playsOnWithinMs = 500;
/** As close to the live edge as this (s), a jump would only be a jerk in the picture. */
const closeEnough = 2;

/** What the player knows when something happens. */
export interface PlayerMoment {
  /** Nobody can see the window (`document.hidden`). */
  unseen: boolean;
  /** The player shows a live stream; a video keeps its place. */
  live: boolean;
  /** Without sound and not in picture-in-picture: any other stream Chromium lets play on unseen. */
  pausable: boolean;
  /** An ad break is hidden: Lurk itself keeps the stream paused, and goes on at the live edge after it. */
  adBreak: boolean;
  /** ms since epoch. */
  now: number;
}

export class UnseenStream {
  /** Paused while nobody could see it, and Chromium may have done it. Who did shows once the window is back. */
  private paused = false;
  /** When the window came back; null while nobody can see it. */
  private backAt: number | null = null;

  /** The window can be seen again, or no longer. */
  visibilityChanged(moment: PlayerMoment): void {
    this.paused = this.isHeld(moment);
    this.backAt = moment.unseen ? null : moment.now;
  }

  /** The stream's video was paused. Where Chromium pauses nothing, that was the viewer. */
  videoPaused({ unseen, live, pausable }: PlayerMoment): void {
    this.paused = unseen && live && pausable;
    if (unseen) this.backAt = null;
  }

  /**
   * The stream's video was started. True when that was Chromium, back at the window: the stream is at least
   * as far behind as it was unseen, and has to catch up – with all of it, also with what the viewer was
   * behind before.
   */
  videoPlays(moment: PlayerMoment): boolean {
    const catchUp = !moment.unseen && this.isHeld(moment);
    this.paused = false;
    return catchUp;
  }

  /**
   * The window keeps the stream paused: its ad breaks concern nobody now. Ends with the return, also when
   * Chromium does not play on, as after a pause of the viewer's (with a media key, say).
   */
  isHeld({ adBreak, now }: PlayerMoment): boolean {
    return this.paused && !adBreak && (this.backAt === null || now - this.backAt <= playsOnWithinMs);
  }
}

/** Where a stream that has to catch up goes on: at the live edge `edge`, or null to stay where it is. */
export function catchUpPosition(position: number, edge: number | null): number | null {
  return edge !== null && Number.isFinite(edge) && edge - position > closeEnough ? edge : null;
}

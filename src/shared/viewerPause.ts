// Whether the viewer has paused the stream or video. After every new attach and every hidden ad break Lurk plays
// on, unless the viewer has paused it: then it stays paused, and no ad break is avoided or hidden until the viewer
// plays it on. A deliberate deviation from the macOS app, which plays on after every switch (DESIGN.md).
//
// The video says that it was paused, never by whom: the viewer has its controls, the keyboard, the media keys and
// the picture-in-picture window. So everything else that pauses it is told apart here. By the HTML standard the
// 'pause' event comes as a task of its own, after the pause; it also comes when a video ends. A new media source
// pauses the video without one, and takes back those still to come.

import { UnseenStream, type PlayerMoment } from './unseenStream';

/** What the player knows when something happens, with the video's own state. */
export interface VideoMoment extends PlayerMoment {
  paused: boolean;
  ended: boolean;
}

export class ViewerPause {
  /** What Chromium pauses while nobody can see it, and plays on at the return. */
  private readonly unseen = new UnseenStream();

  /** `paused`: the viewer had paused the stream whose place this one takes. */
  constructor(private paused = false) {}

  /** The window can be seen again, or no longer. */
  visibilityChanged(moment: VideoMoment): void {
    this.unseen.visibilityChanged(moment);
  }

  /** The video's 'pause' event. Lurk itself pauses only to hide an ad break, and plays on after it. */
  videoPaused(moment: VideoMoment): void {
    if (!moment.paused || moment.ended || moment.adBreak) return;
    this.paused = true;
    this.unseen.videoPaused(moment);
  }

  /**
   * The video's 'play' event, or the viewer has asked for the stream in another way. Says whose pause that ends: the
   * viewer's – not where Chromium pauses the video again at once, as nobody can see it –, or that of the window, which
   * is back.
   */
  videoPlays(moment: VideoMoment): 'viewer' | 'window' | null {
    const wasPaused = this.isPaused(moment);
    this.paused = false;
    if (this.unseen.videoPlays(moment)) return 'window';
    return wasPaused && !(moment.unseen && moment.pausable) ? 'viewer' : null;
  }

  /** A new media source, or an ad break that Lurk hides: Chromium will not play on what it had paused before. */
  startAnew(moment: VideoMoment): void {
    this.paused = this.isPaused(moment);
  }

  /** The viewer has paused it: nothing but the viewer is to play it. */
  isPaused(moment: VideoMoment): boolean {
    return this.paused && !this.isHeld(moment);
  }

  /** The window keeps it paused, as nobody can see it. */
  isHeld(moment: VideoMoment): boolean {
    return this.unseen.isHeld(moment);
  }
}

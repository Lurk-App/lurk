// Where keyboard focus stays in the player's picture while it changes under it (part 9a, D17). A
// stream focused when a hidden break begins keeps the focus otherwise – Chromium does no focus fixup
// for `inert` – and so does a video that fails; an ad clip that ends takes the focus with it.

/** What holds the picture's focus: the stream, the ad clip on screen, or the stage around them. */
export type PictureHolder = 'stream' | 'clip' | 'stage';

/**
 * Where focus is now: on one of the picture's holders, gone with one (an ad clip removed while
 * focused leaves it on the page's body), or elsewhere (the bar, a banner, the rest of the window).
 */
export type PictureFocus = PictureHolder | 'gone' | 'elsewhere';

/**
 * The holder of the picture's focus: the clip while one plays during skipped ads, else the stage;
 * outside a break the stream while it plays – also while it is attached anew (a switch, the shield,
 * a quality), as Chromium keeps the focus on it then (measured on macOS, Electron 45) –, else the
 * stage.
 */
export function pictureHolder(state: {
  /** The page plays (not loading, a pre-roll, offline or failed). */
  playing: boolean;
  /** Ads are skipped: the pre-roll wait or a hidden mid-roll; the stream is `inert` then. */
  skipping: boolean;
  /** An ad clip plays on the stage. */
  clipShown: boolean;
  /** The stream is on screen (not attached anew). */
  streamShown: boolean;
  /** The stream has the focus now. */
  streamFocused: boolean;
}): PictureHolder {
  if (state.skipping) return state.clipShown ? 'clip' : 'stage';
  if (state.playing && (state.streamShown || state.streamFocused)) return 'stream';
  return 'stage';
}

/** Focus follows the picture only from inside it: never from the bar, a banner or the rest of the window. */
export function movesPictureFocus(focus: PictureFocus, holder: PictureHolder): boolean {
  return focus !== 'elsewhere' && focus !== holder;
}

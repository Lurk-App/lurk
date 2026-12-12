// When the player's bar stays open for the keyboard (part 9a, D17): keyboard focus and Tab in the
// stage pin it, so Tab reaches it also from the video's own controls, whose keys never reach the
// page; mouse input in the stage lets it hide again on its timer. The page reads the DOM – what has
// the focus, what it matches, where an event's target lies – and this decides.

/** What becomes of the bar's pin: set, cleared (the bar hides on its timer), or left as it is. */
export type PinChange = 'pin' | 'unpin' | 'keep';

/**
 * Whether focus that moved now is the keyboard's: what matches :focus-visible – or a video when one
 * of its own controls took the focus while a key is handled (the video does not match
 * :focus-visible then, measured on macOS). Not after an earlier key: a mouse click in those controls
 * reaches the page only as the focus it moves (measured on macOS).
 */
export function isKeyboardFocus(focus: {
  /** The focused element matches :focus-visible. */
  focusVisible: boolean;
  /** The focus is in a video's own controls. */
  ownControls: boolean;
  /** A key that reached the page is being handled (until the end of its turn). */
  keyTurn: boolean;
}): boolean {
  return focus.focusVisible || (focus.keyTurn && focus.ownControls);
}

/**
 * What the stage heard, as far as the bar's pin goes. `inStage` and `toStage` mean the stage's own
 * DOM: the shield's popover lies outside it (a portal), though React passes its events through the
 * stage. `blockerOpen`: the shield's popover is open, which keeps the bar open by itself.
 */
export type StageInput =
  /** A key pressed in the stage that the page hears. */
  | { kind: 'key'; key: string }
  /** A pointer press in the stage or in the popover. */
  | { kind: 'pointerDown'; inStage: boolean; blockerOpen: boolean }
  /** Focus that moved to an element of the stage or the popover; `keyboard`: isKeyboardFocus. */
  | { kind: 'focus'; keyboard: boolean; inStage: boolean; blockerOpen: boolean }
  /** Focus that left an element of the stage or the popover; `toStage`: for another in the stage. */
  | { kind: 'blur'; toStage: boolean; blockerOpen: boolean }
  /** The shield's popover opened or closed; `keyboardFocusInStage`: keyboard focus in the stage. */
  | { kind: 'blocker'; open: boolean; keyboardFocusInStage: boolean };

/**
 * The bar's pin after what the stage heard: Tab pins, and so does keyboard focus anywhere – the
 * video's own controls stay while they have it, and so does the bar. Mouse input in the stage
 * unpins: a press, or focus that is not the keyboard's (also a click into the video's own controls,
 * of which the page sees only the focus) – not while the shield's popover is open, nor inside it.
 * Focus leaving the stage unpins, unless the popover is open. The popover pins while open; closed
 * with Escape, it leaves keyboard focus on the shield, which keeps the pin.
 */
export function barPin(input: StageInput): PinChange {
  switch (input.kind) {
    case 'key':
      return input.key === 'Tab' ? 'pin' : 'keep';
    case 'pointerDown':
      return input.inStage && !input.blockerOpen ? 'unpin' : 'keep';
    case 'focus':
      if (input.keyboard) return 'pin';
      return input.inStage && !input.blockerOpen ? 'unpin' : 'keep';
    case 'blur':
      return input.toStage || input.blockerOpen ? 'keep' : 'unpin';
    case 'blocker':
      if (input.open) return 'pin';
      return input.keyboardFocusInStage ? 'keep' : 'unpin';
  }
}

// What a short notice holds and how long it stays (Toast.tsx shows it): the same for the player's own
// notices and the window's (shell/windowToasts.ts).

export interface ToastMessage {
  text: string;
  error?: boolean;
  action?: { label: string; onClick(): void };
}

/** A notice that is shown, told apart from the next one with the same text. */
export type ShownToast = ToastMessage & { id: number };

const shownMs = 6000;
const errorShownMs = 7000;

/** How long a notice stays: the times of the macOS app's player. */
export function toastDuration(message: ToastMessage): number {
  return message.error ? errorShownMs : shownMs;
}

// A short notice (the macOS app's Toast and ToastView): "Werbepause umgangen …", later "Clip
// gespeichert". A capsule on the floating surface with a symbol, the text and maybe one action;
// it fades in from below and goes after 6 s (7 for an error). A new one replaces the shown one.
// The caller places it: the player on its stage, the window at its bottom (shell/windowToasts.ts).
// Screen readers hear it through a live region that is always there.

import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { Icon } from './index';
import { toastDuration, type ShownToast, type ToastMessage } from './toastMessage';

/** The notice shown now and a way to show the next. */
export function useToast(): {
  toast: ShownToast | null;
  show(message: ToastMessage): void;
  clear(): void;
} {
  const [toast, setToast] = useState<ShownToast | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const next = useRef(1);
  const show = useCallback((message: ToastMessage) => {
    window.clearTimeout(timer.current);
    setToast({ ...message, id: next.current++ });
    timer.current = window.setTimeout(() => setToast(null), toastDuration(message));
  }, []);
  const clear = useCallback(() => {
    window.clearTimeout(timer.current);
    setToast(null);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { toast, show, clear };
}

export function Toast({ toast, className = '' }: { toast: ShownToast | null; className?: string }) {
  // The last notice stays in the element while it fades out.
  const [last, setLast] = useState(toast);
  if (toast && toast !== last) setLast(toast);
  const shown = toast ?? last;
  return (
    <div className={`toast-area ${className}`}>
      {/* The live region stays in the page and gets the text when a notice shows, so every screen
          reader announces it; the visible capsule fades and is not read twice. */}
      <span className="visually-hidden" role="status">
        {toast?.text ?? ''}
      </span>
      <div
        className={`toast fade-toggle${toast ? ' is-visible' : ''}`}
        // Read through the live region; only an action keeps the capsule in reach.
        aria-hidden={shown?.action ? undefined : true}
      >
        {shown ? (
          <>
            <Icon
              icon={shown.error ? TriangleAlert : CircleCheck}
              size={16}
              className={shown.error ? 'toast-icon is-error' : 'toast-icon'}
            />
            <span className="toast-text">{shown.text}</span>
            {shown.action ? (
              <button type="button" className="link" onClick={shown.action.onClick}>
                {shown.action.label}
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

// The window's notices: any part of the main window hands one in, Window.tsx shows the most important
// at the bottom of the window (the macOS app's RootView). Each source has a place of its own, with its
// own time, as on macOS: a notice under a more important one shows when that one goes, if its time still
// runs. The player's own notices stay on its stage (useToast).

import { useSyncExternalStore } from 'react';
import { toastDuration, type ShownToast, type ToastMessage } from '../components/toastMessage';

/**
 * Who may hand one in, the most important first: the first three as on macOS (hiding a channel has
 * "Rückgängig"), then the data files. Only 'data' does so far; hiding, clip downloads and the
 * multiview bring their notices with them.
 */
export const toastOrder = ['hiding', 'downloads', 'multiview', 'data'] as const;
export type ToastSource = (typeof toastOrder)[number];

interface Place {
  toast: ShownToast;
  timer?: ReturnType<typeof setTimeout>;
}

const places = new Map<ToastSource, Place>();
const listeners = new Set<() => void>();
let mayShow = false;
let nextId = 1;

function changed(): void {
  for (const listener of listeners) listener();
}

/** Removes the notice, unless a newer one has taken its place. */
function remove(source: ToastSource, id: number): void {
  const place = places.get(source);
  if (place?.toast.id !== id) return;
  clearTimeout(place.timer);
  places.delete(source);
  changed();
}

function startTimer(source: ToastSource, place: Place): void {
  place.timer = setTimeout(() => remove(source, place.toast.id), toastDuration(place.toast));
}

/** Shows a notice in its source's place; a new one takes the place of the last, with the whole time. */
export function showWindowToast(source: ToastSource, message: ToastMessage): void {
  clearTimeout(places.get(source)?.timer);
  const id = nextId++;
  const { action } = message;
  const place: Place = {
    toast: {
      ...message,
      id,
      // As on macOS: what the action does answers the notice, so it goes.
      ...(action && {
        action: {
          label: action.label,
          onClick: () => {
            action.onClick();
            remove(source, id);
          },
        },
      }),
    },
  };
  places.set(source, place);
  if (mayShow) startTimer(source, place);
  changed();
}

/**
 * Nothing shows before this, and no notice's time runs: the page is ready before its window is on the
 * screen, and what nobody could see would be gone unread. Called once the window is visible.
 */
export function allowWindowToasts(): void {
  if (mayShow) return;
  mayShow = true;
  for (const [source, place] of places) startTimer(source, place);
  changed();
}

/** The notice the window shows now. */
export function currentWindowToast(): ShownToast | null {
  if (!mayShow) return null;
  const source = toastOrder.find((candidate) => places.has(candidate));
  return source ? (places.get(source)?.toast ?? null) : null;
}

export function watchWindowToast(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWindowToast(): ShownToast | null {
  return useSyncExternalStore(watchWindowToast, currentWindowToast);
}

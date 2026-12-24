// The main process's own words to the user: a system message over the window they come from, with one
// button, or with a question before something is deleted.

import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron';
import { menuText } from './i18n';
import { getMainWindow } from './windows';

/**
 * A message can come late (an import waits for Twitch): without its window, closed meanwhile, it stands
 * over the main window, and only without that one alone.
 */
function show(owner: BrowserWindow | null, options: MessageBoxOptions) {
  const window = [owner, getMainWindow()].find((one) => one && !one.isDestroyed());
  return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
}

/**
 * An action that asks a question or opens a file dialog, once at a time in each window: until it is over
 * – answered, done and told, or failed –, a second click on it does nothing (false).
 */
export function onceAtATime<T>(action: (owner: BrowserWindow | null, ...args: unknown[]) => Promise<T>) {
  const running = new WeakSet<BrowserWindow>();
  return async (owner: BrowserWindow | null, ...args: unknown[]): Promise<T | false> => {
    if (!owner) return action(owner, ...args);
    if (running.has(owner)) return false;
    running.add(owner);
    try {
      return await action(owner, ...args);
    } finally {
      running.delete(owner);
    }
  };
}

export async function tell(
  owner: BrowserWindow | null,
  text: { type: 'info' | 'warning'; message: string; detail: string },
): Promise<void> {
  await show(owner, { ...text, buttons: ['OK'] });
}

/** Asks before something is deleted or reset; "Abbrechen" is the default. True: do it. */
export async function confirmed(
  owner: BrowserWindow | null,
  { confirm, ...text }: { message: string; detail: string; confirm: string },
): Promise<boolean> {
  const { response } = await show(owner, {
    ...text,
    type: 'warning',
    buttons: [confirm, menuText('cancel')],
    defaultId: 1,
    cancelId: 1,
  });
  return response === 0;
}

// The main process's own words to the user: a system message over the window they come from, with one
// button, or with a question before something is deleted.

import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron';
import { dataFileNames, type DataFileId } from '@shared/dataFiles';
import { menuFormat, menuText } from './i18n';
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
 * An action that asks a question, tells something or opens a file dialog, once at a time in each window:
 * until it is over – answered, done and told, or failed –, a second click on it does nothing (false). Also
 * before anything is open: a save that is tried first takes a moment.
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

/** A store of a data file, as far as somebody waits to hear whether a change of it is saved. */
interface Saving {
  flush(): Promise<void>;
  readonly failing: boolean;
}

/**
 * After an import, a deletion or a reset: writes it at once. True: it is in the file, and success may be
 * told. When that failed, a system message says that it is not saved yet. A file Lurk leaves alone in this
 * session is no failure: the window has said so at the start.
 */
export async function saved(owner: BrowserWindow | null, store: Saving, file: DataFileId): Promise<boolean> {
  await store.flush();
  if (!store.failing) return true;
  await tell(owner, {
    type: 'warning',
    message: menuText('unsavedTitle'),
    detail: menuFormat('unsaved', { file: dataFileNames[file] }),
  });
  return false;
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

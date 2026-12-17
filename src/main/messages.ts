// The main process's own words to the user: a system message over the window they come from, with one
// button, or with a question before something is deleted.

import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron';
import { menuText } from './i18n';

/** A message can come late (an import waits for Twitch): without its window, closed meanwhile, it stands alone. */
function show(owner: BrowserWindow | null, options: MessageBoxOptions) {
  return owner && !owner.isDestroyed() ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options);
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

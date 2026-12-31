// The two ways out of the window "Lizenzen …": to Lurk's source, and to Chromium's own page of its licences.
// The page asks for one or the other and names no address; both are fixed here and in security.ts.

import { app, type BrowserWindow } from 'electron';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { menuText } from './i18n';
import { tell } from './messages';
import { openChromiumLicencesWindow } from './windows';

export const sourceUrl = 'https://github.com/Lurk-App/lurk';

/** Where that page lies: 5.6 MB from Electron, too large to build into the interface. */
export function chromiumLicencesFile(): string {
  // electron-builder moves it into a Mac app's resources, and leaves it beside the program elsewhere.
  const packaged = process.platform === 'darwin' ? process.resourcesPath : path.dirname(process.execPath);
  const folder = app.isPackaged ? packaged : path.join(app.getAppPath(), 'node_modules/electron/dist');
  return path.join(folder, 'LICENSES.chromium.html');
}

/** Opens it, or says that it is missing instead of opening an empty window. */
export async function openChromiumLicences(owner: BrowserWindow | null): Promise<void> {
  const readable = await access(chromiumLicencesFile()).then(
    () => true,
    () => false,
  );
  if (readable) return openChromiumLicencesWindow();
  await tell(owner, {
    type: 'warning',
    message: menuText('chromiumLicencesMissingTitle'),
    detail: menuText('chromiumLicencesMissing'),
  });
}

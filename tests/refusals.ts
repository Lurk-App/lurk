// Lets the system itself refuse what Lurk saves, for the tests about it: without the right to write, the
// folder takes no new file. Windows knows no such right for a folder (chmod does nothing to it); there the
// files are read-only, and none can be put in their place.

import { chmodSync, readdirSync } from 'node:fs';
import path from 'node:path';

const windows = process.platform === 'win32';

/** Permissions do not hold for an administrator (a test run as root, as in some containers). */
export const canRefuse = windows || process.getuid?.() !== 0;

/** On Windows only for files that are there. */
export function refuseSaves(folder: string): void {
  if (windows) for (const name of readdirSync(folder)) chmodSync(path.join(folder, name), 0o444);
  else chmodSync(folder, 0o555);
}

export function allowSaves(folder: string): void {
  if (windows) for (const name of readdirSync(folder)) chmodSync(path.join(folder, name), 0o666);
  else chmodSync(folder, 0o755);
}

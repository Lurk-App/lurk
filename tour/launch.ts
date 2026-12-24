// Starting Lurk with a data folder, quitting it, and starting it again with the same folder, for the
// steps about what Lurk finds on the disk at its start.

import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';

export type Lurk = { app: ElectronApplication; page: Page };

/**
 * Starts the built app with its data in `dataDir`, and with `flags` for Electron itself; returns once the
 * main window has its page.
 */
export async function startLurk(dataDir: string, ...flags: string[]): Promise<Lurk> {
  const app = await electron.launch({ args: [...flags, '.'], env: { ...process.env, LURK_DATA_DIR: dataDir } });
  const page = await app.firstWindow();
  await expect(page.getByRole('navigation')).toBeVisible();
  return { app, page };
}

/**
 * Quits Lurk as its menu does and starts it again with the same data folder. The first process has
 * ended by then: what was pending is on the disk, and the folder is free (one Lurk per folder).
 */
export async function restartLurk(app: ElectronApplication, dataDir: string, ...flags: string[]): Promise<Lurk> {
  await app.close();
  return startLurk(dataDir, ...flags);
}

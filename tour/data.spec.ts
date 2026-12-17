// Tour, part "data folder": what Lurk finds there at its start. A broken library.json is set aside and
// the window says so; Lurk works on, and the next start finds what was saved. Needs no network.
// Screenshots in tour/out/<platform>/.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import deCommon from '../locales/de/common.json' with { type: 'json' };
import deShell from '../locales/de/shell.json' with { type: 'json' };
import enCommon from '../locales/en/common.json' with { type: 'json' };
import enShell from '../locales/en/shell.json' with { type: 'json' };
import { restartLurk, startLurk } from './launch';

const screenshots = path.join('tour', 'out', process.platform);
// One data folder for all steps, started more than once: a failing step skips the rest.
test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let page: Page;
let dataDir: string;

/** Half a file, as a crash or a full disk leaves it, with characters of more than one byte. */
const broken = Buffer.from('{\n  "subscriptions": [\n    { "id": "1", "login": "anna", "displayName": "Änna 🎮"');
const inFolder = (name: string) => path.join(dataDir, name);
const setAsideFiles = () => readdirSync(dataDir).filter((name) => /^library-unlesbar-\d+\.json$/.test(name));

test.beforeAll(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'lurk-tour-'));
  mkdirSync(screenshots, { recursive: true });
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('a broken library.json is set aside, and the window says so and shows it', async () => {
  writeFileSync(inFolder('library.json'), broken);
  ({ app, page } = await startLurk(dataDir));
  // Never a real Finder, Explorer or file manager: the tour notes what Lurk would show.
  await app.evaluate(({ shell }) => {
    const state: { file: string[]; folder: string[] } = { file: [], folder: [] };
    (globalThis as unknown as { tourShown: typeof state }).tourShown = state;
    shell.showItemInFolder = (file) => void state.file.push(file);
    shell.openPath = (folder) => {
      state.folder.push(folder);
      return Promise.resolve('');
    };
  });
  const german = (await page.evaluate(() => document.documentElement.lang)) === 'de';
  const shell = german ? deShell : enShell;
  const common = german ? deCommon : enCommon;
  const text = [
    shell.dataFile.setAside.replace('{{data, list}}', `${shell.dataFile.data.library} (library.json)`),
    shell.dataFile.kept_one,
  ].join(' ');

  const host = page.locator('.window-toast');
  // Read out by screen readers through the live region; the capsule shows the same text.
  await expect(host.getByRole('status')).toHaveText(text);
  await expect(host.locator('.toast.is-visible .toast-text')).toHaveText(text);
  await expect(host.locator('.toast-icon.is-error')).toBeVisible();
  await page.screenshot({ path: path.join(screenshots, '30-datei-beiseite.png') });
  const system = process.platform as 'darwin' | 'win32' | 'linux';
  await host.getByRole('button', { name: common.showInFolder[system], exact: true }).click();

  const [aside, ...others] = setAsideFiles();
  expect(others).toEqual([]);
  expect(readFileSync(inFolder(aside!)).equals(broken), 'the same bytes as before').toBe(true);
  expect(await app.evaluate(() => (globalThis as unknown as { tourShown: unknown }).tourShown)).toEqual({
    file: [inFolder(aside!)],
    folder: [],
  });
  // What the link does answers the notice.
  await expect(host.locator('.toast')).toBeHidden();
  await expect(host.getByRole('status')).toHaveText('');
});

test('Lurk works on without it, and the next start finds what was saved and says nothing', async () => {
  const [aside] = setAsideFiles();
  expect(existsSync(inFolder('library.json'))).toBe(false);
  // An id Twitch does not have: the live status renames nobody.
  await page.evaluate(() =>
    window.lurk.subscriptions.subscribe({
      id: '99999999999999',
      login: 'lurktour',
      displayName: 'Lurktour',
      profileImageURL: null,
    }),
  );
  // At once, within the moment Lurk waits before it writes: quitting saves it.
  ({ app, page } = await restartLurk(app, dataDir));
  const logins = await page.evaluate(async () =>
    (await window.lurk.library.get()).subscriptions.map((entry) => entry.login),
  );
  expect(logins).toEqual(['lurktour']);
  expect(setAsideFiles()).toEqual([aside]);
  expect(readFileSync(inFolder(aside!)).equals(broken)).toBe(true);
  // The window is on the screen, and nothing is said.
  await page.evaluate(() => window.lurk.whenVisible());
  await expect(page.locator('.window-toast').getByRole('status')).toHaveText('');
  await expect(page.locator('.window-toast .toast')).toBeHidden();
});

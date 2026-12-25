// Tour, part "data folder": what Lurk finds there at its start. A broken library.json is set aside and
// the window says so; Lurk works on, and the next start finds what was saved, and opens its windows where
// they were left. "Verlauf löschen" names the files set aside and deletes them with the history. A
// library.json nobody can read stays untouched, and nothing claims to be done to it. Needs no network.
// Screenshots in tour/out/<platform>/.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import deBrowse from '../locales/de/browse.json' with { type: 'json' };
import deCommon from '../locales/de/common.json' with { type: 'json' };
import deMenu from '../locales/de/menu.json' with { type: 'json' };
import deSettings from '../locales/de/settings.json' with { type: 'json' };
import deShell from '../locales/de/shell.json' with { type: 'json' };
import enBrowse from '../locales/en/browse.json' with { type: 'json' };
import enCommon from '../locales/en/common.json' with { type: 'json' };
import enMenu from '../locales/en/menu.json' with { type: 'json' };
import enSettings from '../locales/en/settings.json' with { type: 'json' };
import enShell from '../locales/en/shell.json' with { type: 'json' };
import { restartLurk, startLurk } from './launch';
import { publicText } from './live';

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

/** Never a real dialog: the tour notes what Lurk asks and tells, and answers with `response`. */
type Dialogs = { told: { message: string; detail?: string; buttons?: string[] }[]; opened: number; response: number };
type WithDialogs = { tourDialogs: Dialogs };

async function answerDialogs(response: number): Promise<void> {
  await app.evaluate(({ dialog }, answer) => {
    const state: Dialogs = { told: [], opened: 0, response: answer };
    (globalThis as unknown as WithDialogs).tourDialogs = state;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const { message, detail, buttons } = args.at(-1) as Electron.MessageBoxOptions;
      state.told.push({ message, detail, buttons });
      return { response: state.response, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    dialog.showOpenDialog = (async () => {
      state.opened++;
      return { canceled: true, filePaths: [] };
    }) as typeof dialog.showOpenDialog;
  }, response);
}
const dialogs = () => app.evaluate(() => (globalThis as unknown as WithDialogs).tourDialogs);

/** Never a real Finder, Explorer or file manager: the tour notes what Lurk would show. */
type Shown = { file: string[]; folder: string[] };
type WithShown = { tourShown: Shown };

async function noteFolders(): Promise<void> {
  await app.evaluate(({ shell }) => {
    const state: Shown = { file: [], folder: [] };
    (globalThis as unknown as WithShown).tourShown = state;
    shell.showItemInFolder = (file) => void state.file.push(file);
    shell.openPath = (folder) => {
      state.folder.push(folder);
      return Promise.resolve('');
    };
  });
}
const foldersShown = () => app.evaluate(() => (globalThis as unknown as WithShown).tourShown);

/** A subscription Twitch does not know: the live status renames nobody. */
const subscribeLurktour = () =>
  page.evaluate(() =>
    window.lurk.subscriptions.subscribe({
      id: '99999999999999',
      login: 'lurktour',
      displayName: 'Lurktour',
      profileImageURL: null,
    }),
  );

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
  await noteFolders();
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
  expect(await foldersShown()).toEqual({ file: [inFolder(aside!)], folder: [] });
  // What the link does answers the notice.
  await expect(host.locator('.toast')).toBeHidden();
  await expect(host.getByRole('status')).toHaveText('');
});

test('Lurk works on without it, and the next start finds what was saved and says nothing', async () => {
  const [aside] = setAsideFiles();
  expect(existsSync(inFolder('library.json'))).toBe(false);
  await subscribeLurktour();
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

test('"Verlauf löschen" names the files set aside, and deletes them only when that is confirmed', async () => {
  const german = (await page.evaluate(() => document.documentElement.lang)) === 'de';
  const [browse, menu, shell] = german ? [deBrowse, deMenu, deShell] : [enBrowse, enMenu, enShell];
  const { privacy } = german ? deSettings : enSettings;
  const question = (copies: string) => ({
    message: menu.clearHistoryTitle,
    detail: `${copies} ${menu.clearHistoryDetail}`,
    buttons: [menu.clearHistoryConfirm, menu.cancel],
  });
  const openPrivacy = async () => {
    const [settings] = await Promise.all([
      app.waitForEvent('window'),
      page.evaluate(() => window.lurk.openSettings('privacy')),
    ]);
    return { settings, clear: settings.getByRole('button', { name: privacy.clearHistory, exact: true }) };
  };

  // The history began anew and is empty; the old one can still stand in the file of the first step.
  await answerDialogs(1);
  const before = await openPrivacy();
  await expect(before.clear).toBeEnabled();
  await before.settings.screenshot({ path: path.join(screenshots, 'settings-privacy-copy.png') });
  await before.clear.click();
  await expect.poll(async () => (await dialogs()).told).toEqual([question(menu.clearHistoryCopies_one)]);
  expect(setAsideFiles()).toHaveLength(1);

  // Broken once more: two files. Beside them, names somebody else gave and a copy of another file.
  await app.close();
  writeFileSync(inFolder('library.json'), broken);
  const others = ['library-sicherung-20261224.json', 'settings-unlesbar-1766000000.json'];
  for (const name of others) writeFileSync(inFolder(name), name);
  ({ app, page } = await startLurk(dataDir));
  await noteFolders();
  await answerDialogs(1);
  const copies = setAsideFiles();
  expect(copies).toHaveLength(2);
  await subscribeLurktour();
  await page.evaluate(() => {
    const { library } = window.lurk;
    library.saveProgress('99999999999999', 600, 3600);
    library.record({
      target: { kind: 'vod', id: '99999999999999' },
      channelLogin: 'lurktour',
      channelName: 'Lurktour',
      title: 'Lurktour',
      gameName: null,
      thumbnailURL: null,
      duration: 3600,
    });
  });
  const { settings, clear } = await openPrivacy();
  await page.getByRole('navigation').getByRole('button', { name: shell.nav.history, exact: true }).click();
  await expect(page.locator('.history-row')).toHaveCount(1);
  const clearOnPage = page.getByRole('button', { name: browse.history.clear, exact: true });
  await clearOnPage.click();
  const both = question(menu.clearHistoryCopies_other.replace('{{count}}', '2'));
  await expect.poll(async () => (await dialogs()).told).toEqual([both]);
  // Cancelled: everything is as it was.
  await expect(page.locator('.history-row')).toHaveCount(1);
  expect(setAsideFiles()).toEqual(copies);
  for (const name of copies) expect(readFileSync(inFolder(name)).equals(broken)).toBe(true);

  await answerDialogs(0);
  await clearOnPage.click();
  await expect(page.locator('.history-row')).toHaveCount(0);
  await expect.poll(setAsideFiles).toEqual([]);
  // Nothing is left to delete, in either window, and no message came after the question.
  await expect(clearOnPage).toBeDisabled();
  await expect(clear).toBeDisabled();
  expect((await dialogs()).told).toEqual([both]);
  await settings.close();
  const { subscriptions, history, progress } = JSON.parse(readFileSync(inFolder('library.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  expect(subscriptions).toMatchObject([{ login: 'lurktour' }]);
  expect(history).toEqual([]);
  expect(progress).toEqual({ '99999999999999': 600 });
  for (const name of others) {
    expect(readFileSync(inFolder(name), 'utf8')).toBe(name);
    rmSync(inFolder(name));
  }
  // The start's notice can still offer to show the file: there is only the folder now.
  await page.evaluate(() => window.lurk.data.showInFolder({ kind: 'notice' }));
  await expect.poll(foldersShown).toEqual({ file: [], folder: [dataDir] });
});

type Frame = { x: number; y: number; width: number; height: number };

/** Where a page's window is: its corner and its content's size, as window.json keeps them. */
async function frameOf(target: Page): Promise<Frame> {
  const frame = await app.browserWindow(target);
  return frame.evaluate((own) => {
    const [x = 0, y = 0] = own.getPosition();
    const [width = 0, height = 0] = own.getContentSize();
    return { x, y, width, height };
  });
}

type KeptFrame = Frame & { maximized: boolean };
const keptFrames = () =>
  existsSync(inFolder('window.json'))
    ? (JSON.parse(readFileSync(inFolder('window.json'), 'utf8')) as Record<'main' | 'settings', KeptFrame | null>)
    : null;

/** Sizes and places go through the screen's scale (125 % on Windows) and back: 2 px either way. */
function expectNear(actual: Partial<Frame>, expected: Partial<Frame>): void {
  for (const key of Object.keys(expected) as (keyof Frame)[])
    expect(
      Math.abs(actual[key]! - expected[key]!),
      publicText(`${key}: ${actual[key]}, not ${expected[key]}`),
    ).toBeLessThan(3);
}

/** Linux in CI has no window manager (xvfb), and Wayland lets no program place a window: the size only. */
const placed = process.platform !== 'linux';

test('a window made smaller and moved comes back at the next start', async () => {
  const before = await frameOf(page);
  const own = await app.browserWindow(page);
  // Small enough for every screen the tour runs on (1024 × 768 on some), and not where it opens.
  await own.evaluate((win, move) => {
    win.setContentSize(990, 630);
    if (move) win.setPosition(win.getPosition()[0]! + 7, win.getPosition()[1]! + 5);
  }, placed);
  await expect(async () => expectNear(await frameOf(page), { width: 990, height: 630 })).toPass({ timeout: 5_000 });
  // Written a moment after the window came to rest, not only when Lurk quits.
  await expect(async () => expect(keptFrames()?.main).toEqual({ ...(await frameOf(page)), maximized: false })).toPass({
    timeout: 10_000,
  });
  const moved = await frameOf(page);
  if (placed) expect([moved.x, moved.y]).not.toEqual([before.x, before.y]);

  ({ app, page } = await restartLurk(app, dataDir));
  await page.evaluate(() => window.lurk.whenVisible());
  const { x, y, width, height } = moved;
  expectNear(await frameOf(page), placed ? { x, y, width, height } : { width, height });
});

test('the settings window comes back to its place, in its own size', async () => {
  test.skip(!placed, 'no place to come back to on Linux without a window manager');
  const open = async () => {
    const [settings] = await Promise.all([
      app.waitForEvent('window'),
      page.evaluate(() => window.lurk.openSettings('privacy')),
    ]);
    await settings.waitForLoadState();
    await settings.evaluate(() => window.lurk.whenVisible());
    return settings;
  };
  let settings = await open();
  const first = await frameOf(settings);
  const own = await app.browserWindow(settings);
  await own.evaluate((win) => win.setPosition(win.getPosition()[0]! - 60, win.getPosition()[1]! + 30));
  const moved = await frameOf(settings);
  expect([moved.x, moved.y]).not.toEqual([first.x, first.y]);
  // Closed and opened again in the same session, then in the next one. At once, and as its red button
  // closes it: Playwright's close() ends the page, and the window goes without Electron's 'close'.
  await Promise.all([settings.waitForEvent('close'), own.evaluate((win) => win.close())]);
  settings = await open();
  expectNear(await frameOf(settings), moved);
  ({ app, page } = await restartLurk(app, dataDir));
  settings = await open();
  expectNear(await frameOf(settings), moved);
  await settings.close();
});

test('a maximised window opens maximised, and goes back to the size it had', async () => {
  // On macOS a zoomed window is a frame like any other; under xvfb nothing maximises a window.
  test.skip(process.platform !== 'win32', 'Windows only');
  const before = await frameOf(page);
  await (await app.browserWindow(page)).evaluate((win) => win.maximize());
  await expect.poll(() => keptFrames()?.main?.maximized).toBe(true);
  ({ app, page } = await restartLurk(app, dataDir));
  await page.evaluate(() => window.lurk.whenVisible());
  const own = await app.browserWindow(page);
  expect(await own.evaluate((win) => win.isMaximized())).toBe(true);
  await own.evaluate((win) => win.unmaximize());
  await expect.poll(() => own.evaluate((win) => win.isMaximized())).toBe(false);
  expectNear(await frameOf(page), before);
});

test('a library.json that cannot be read: no import, deletion or reset claims to be done', async () => {
  await app.close();
  // A folder in its place: no system reads it, and none needs other rights for the tour.
  rmSync(inFolder('library.json'), { force: true });
  mkdirSync(inFolder('library.json'));
  ({ app, page } = await startLurk(dataDir));
  const german = (await page.evaluate(() => document.documentElement.lang)) === 'de';
  const [browse, menu, text] = german ? [deBrowse, deMenu, deSettings.data] : [enBrowse, enMenu, enSettings.data];
  // Would agree to everything.
  await answerDialogs(0);

  // Subscribing works for the session (a system message would be no answer to a heart).
  await subscribeLurktour();
  const [settings] = await Promise.all([
    app.waitForEvent('window'),
    page.evaluate(() => window.lurk.openSettings('data')),
  ]);
  const button = (name: string) => settings.getByRole('button', { name, exact: true });
  await expect(settings.getByRole('status')).toHaveText(text.blocked);
  await expect(
    settings.getByRole('heading', {
      level: 2,
      name: text.subscriptionsSection.replace('{{number}}', '1'),
      exact: true,
    }),
  ).toBeVisible();
  await expect(button(browse.subs.import)).toBeDisabled();
  await expect(button(text.removeAll)).toBeDisabled();
  // What this session subscribed to can still be saved to a file of its own.
  await expect(button(browse.subs.exportJson)).toBeEnabled();
  await settings.screenshot({ path: path.join(screenshots, 'settings-data-blocked.png') });
  await settings.close();

  // Everywhere else – the Abos page, Verlauf, the other tabs – the main process is the guard.
  await page.evaluate(async () => {
    const { library, subscriptions } = window.lurk;
    await subscriptions.importFile();
    await subscriptions.importFromTwitch();
    await subscriptions.removeAll();
    await library.clearHistory();
    await library.clearProgress();
    await library.resetWatchTime();
  });
  expect(await dialogs()).toMatchObject({
    told: Array.from({ length: 6 }, () => ({
      message: menu.libraryBlockedTitle,
      detail: menu.libraryBlockedDetail,
      buttons: ['OK'],
    })),
    opened: 0,
  });
  expect(app.windows()).toHaveLength(1);
  expect(await page.evaluate(async () => (await window.lurk.library.get()).subscriptions.length)).toBe(1);
  await app.close();
  expect(statSync(inFolder('library.json')).isDirectory()).toBe(true);
  expect(readdirSync(inFolder('library.json'))).toEqual([]);
});

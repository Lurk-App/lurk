// Tour, part "subscriptions": the empty Abos page, subscribing on a channel page and with the heart
// in the search, the sidebar's live section and badge, a subscription among the search's suggestions
// and what the search says when Twitch refuses its channels (the tour gives Twitch's answers to those
// searches), export and import (the system's file dialogs answered by the tour), unsubscribing, the
// notification switch and the settings tab "Daten".
// Needs network. Screenshots in tour/out/<platform>/.

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
import type { LiveState } from '../src/shared/subscriptions';
import { askAgain, channelShown, shown } from './live';

const screenshots = path.join('tour', 'out', process.platform);
let app: ElectronApplication;
let page: Page;
let dataDir: string;
let browse: typeof enBrowse;
let common: typeof enCommon;
let menu: typeof enMenu;
let shell: typeof enShell;
let settingsText: typeof enSettings;
let live: { login: string; displayName: string };

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'lurk-tour-'));
  app = await electron.launch({ args: ['.'], env: { ...process.env, LURK_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await expect(page.getByRole('navigation')).toBeVisible();
  const language = await page.evaluate(() => document.documentElement.lang);
  browse = language === 'de' ? deBrowse : enBrowse;
  common = language === 'de' ? deCommon : enCommon;
  menu = language === 'de' ? deMenu : enMenu;
  shell = language === 'de' ? deShell : enShell;
  settingsText = language === 'de' ? deSettings : enSettings;
  await page.evaluate(() => window.lurk.settings.update({ player: { muted: true } }));
  // Twitch now and then fails the list ("service error", Lurk's 10 s timeout; CI 2026-11-24): the
  // hook asks again. It only chooses the channel.
  const top = await askAgain(async () => {
    const [first] = await page.evaluate(() => window.lurk.twitch.top(1));
    if (!first) throw new Error('Twitch listed no live stream');
    return first;
  });
  live = { login: top.login, displayName: top.displayName };
  mkdirSync(screenshots, { recursive: true });
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const front = () => page.locator('.page-layer:not(.is-covered)');
const nav = () => page.getByRole('navigation');

/** Opens a channel through its twitch.tv link; "Erneut versuchen" when Twitch fails the channel. */
async function openChannel() {
  const search = page.getByRole('combobox', { name: shell.search.label, exact: true });
  await search.fill(`twitch.tv/${live.login}`);
  await search.press('Enter');
  await channelShown(page);
}

/**
 * The live status's next answer (or failure) after `after`, the time of the last one seen. Lurk asks
 * Twitch right after subscribing and on the Abos page's refresh button.
 */
async function liveAnswer(after: string | null): Promise<LiveState> {
  let answer: LiveState | undefined;
  await expect
    .poll(
      async () => {
        answer = await page.evaluate(() => window.lurk.subscriptions.live());
        return !answer.refreshing && answer.lastRefresh !== after;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  return answer!;
}

/**
 * What Twitch answers the search with: 'held' – nothing until answer() is called, then one live channel
 * called `name` and no category; 'refused' – its refusal of the channels since December 2026; 'none' –
 * no channel, both with two made-up categories; 'all refused' – the categories too; 'unreachable' – no
 * answer to either.
 */
type TourSearch = {
  channels: 'held' | 'refused' | 'none' | 'all refused' | 'unreachable';
  asked: string[];
  held: number;
  answer(): void;
};

/** The file's one handler for https: only the search is the tour's; everything else goes on to Twitch. */
async function answerSearch(channels: TourSearch['channels'], name: string) {
  await app.evaluate(
    ({ net, session }, { channels, name }) => {
      const state: TourSearch = { channels, asked: [], held: 0, answer: () => {} };
      (globalThis as unknown as { tourSearch: TourSearch }).tourSearch = state;
      const gate = new Promise<void>((resolve) => (state.answer = resolve));
      const ref = { id: '999999999999', login: name, displayName: name, profileImageURL: null };
      const stream = { id: '1', title: 'Tour', viewersCount: 1_000_000, game: null };
      const live = { ...ref, followers: { totalCount: 1_000_000 }, stream };
      const category = (id: string) => ({
        node: { id, name: `Tour ${id}`, displayName: `Tour ${id}`, boxArtURL: null, viewersCount: 5 },
      });
      session.defaultSession.protocol.handle('https', async (request) => {
        const text = request.url.startsWith('https://gql.twitch.tv/') ? await request.clone().text() : '';
        const forChannels = text.includes('searchFor(');
        if (!forChannels && !text.includes('searchCategories('))
          return net.fetch(request, { bypassCustomProtocolHandlers: true });
        if (forChannels) state.asked.push((JSON.parse(text) as { variables: { q: string } }).variables.q);
        const held = state.channels === 'held';
        if (held) {
          state.held += 1;
          await gate;
        }
        if (state.channels === 'unreachable') return Response.error();
        if (state.channels === 'all refused' || (forChannels && state.channels === 'refused'))
          return Response.json({
            errors: [{ message: 'failed integrity check', extensions: { code: 'IntegrityCheckFailed' } }],
            data: { [forChannels ? 'searchFor' : 'searchCategories']: null },
          });
        if (!forChannels)
          return Response.json({
            data: { searchCategories: { edges: held ? [] : [category('9000001'), category('9000002')] } },
          });
        return Response.json({ data: { searchFor: { channels: { items: held ? [live] : [] } } } });
      });
    },
    { channels, name },
  );
}

test('without subscriptions, the Abos page offers two ways on', async () => {
  await nav().getByRole('button', { name: shell.nav.subscriptions }).click();
  await expect(front().getByRole('heading', { level: 2, name: browse.subs.emptyTitle })).toBeVisible();
  // With Lurk's Twitch client: the follows from Twitch (the file import is in "Import/Export").
  await expect(front().getByRole('button', { name: browse.subs.fromTwitch })).toBeVisible();
  await front().getByRole('button', { name: browse.subs.discover }).click();
  await expect(front().getByRole('heading', { level: 1, name: shell.pages.browse })).toBeVisible();
});

test('subscribing on a channel page puts it in the sidebar while live', async () => {
  // Two channel opens, each asked again up to three times, and up to three asks for the live status.
  test.setTimeout(420_000);
  // Twitch now and then answers the channel with "service error" (CI, 2026-11-24).
  await openChannel();
  await expect(front().locator('.art-head')).toBeVisible();
  const before = (await page.evaluate(() => window.lurk.subscriptions.live())).lastRefresh;
  // Exact: the live title or a video's title may hold the word too ("subscribers", "abonnieren"), and
  // "Subscribe" is part of "Subscribed".
  await front().getByRole('button', { name: browse.subscribe.action, exact: true }).click();
  await expect(front().getByRole('button', { name: browse.subscribe.done, exact: true })).toBeVisible();
  // Subscribing asks Twitch for the live status once; after a failed answer Lurk asks again only two
  // minutes later. Abos then says so, and its header button asks again, as a person would – up to
  // three times. The tour then returns to the channel.
  let answer = await liveAnswer(before);
  if (answer.failed) {
    for (let attempt = 0; attempt < 3 && answer.failed; attempt++) {
      await nav()
        .getByRole('button', { name: new RegExp(shell.nav.subscriptions) })
        .click();
      await expect(front().getByRole('status').filter({ hasText: browse.subs.failed })).toBeVisible();
      await front()
        .getByRole('button', { name: browse.subs.refresh.split(' (')[0] })
        .click();
      answer = await liveAnswer(answer.lastRefresh);
    }
    await openChannel();
    await expect(front().getByRole('button', { name: browse.subscribe.done, exact: true })).toBeVisible();
  }
  await expect(page.locator('.nav-badge')).toHaveText('1', { timeout: 20_000 });
  await expect(page.getByRole('heading', { level: 2, name: shell.liveSection })).toBeVisible();
  await expect(page.locator('.live-row')).toHaveCount(1);
  await page.screenshot({ path: path.join(screenshots, '18-abonniert.png') });
});

test('a live row in the sidebar opens the player, and so does "Ansehen" in its menu', async () => {
  const row = page.locator('.live-row').first();
  await row.click();
  await expect(page.locator('.page-layer:not(.is-covered) .player-page')).toBeVisible({ timeout: 15_000 });
  // The row marks the channel that plays.
  await expect(row).toHaveAttribute('aria-current', 'true');
  await page.getByRole('button', { name: shell.back, exact: true }).click();
  await expect(page.locator('.page-layer:not(.is-covered) .player-page')).toHaveCount(0);
  // The system menu: the tour picks "Ansehen" (Playwright cannot click it). Only the row's menu is
  // answered; the app menu, rebuilt on a settings change meanwhile, passes through.
  await app.evaluate(({ Menu }, label) => {
    const original = Menu.buildFromTemplate;
    Menu.buildFromTemplate = ((template: Electron.MenuItemConstructorOptions[]) => {
      if (!template.some((entry) => entry.label === label)) return original(template);
      Menu.buildFromTemplate = original;
      return {
        popup: (options: Electron.PopupOptions = {}) => {
          (template.find((entry) => entry.label === label)?.click as (() => void) | undefined)?.();
          options.callback?.();
        },
      } as unknown as Electron.Menu;
    }) as typeof Menu.buildFromTemplate;
  }, browse.menu.watch);
  await row.click({ button: 'right' });
  await expect(page.locator('.page-layer:not(.is-covered) .player-page')).toBeVisible({ timeout: 15_000 });
  await expect(row).toHaveAttribute('aria-current', 'true');
  await page.getByRole('button', { name: shell.back, exact: true }).click();
});

test('the search lists a subscription at once, and its highlight stays on it when Twitch answers', async () => {
  // Most of its name: the subscription starts with it, and a made-up channel is called exactly so.
  const term = live.login.slice(0, -1);
  await answerSearch('held', term);
  const search = page.getByRole('combobox', { name: shell.search.label, exact: true });
  const options = page.getByRole('listbox', { name: shell.search.suggestions }).getByRole('option');
  const subscription = options.filter({ has: page.getByRole('img', { name: shell.search.subscribed, exact: true }) });
  await search.fill(term);
  // Twitch is being asked and has not answered (Lurk waits 10 s for it): the subscription is there,
  // with its live status.
  await expect(subscription).toHaveCount(1);
  await expect(options).toHaveCount(2);
  await expect(options.first().getByRole('img', { name: shell.search.subscribed, exact: true })).toBeVisible();
  await expect(subscription.locator('.suggestion-subtitle')).toContainText(shell.search.live);
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { tourSearch: TourSearch }).tourSearch.held))
    .toBe(2);
  await expect(page.getByRole('status', { name: shell.search.searching })).toBeVisible();
  await search.press('ArrowDown');
  await expect(subscription).toHaveAttribute('aria-selected', 'true');
  // The pointer rests on its row; another channel takes that row with Twitch's answer.
  await subscription.hover();
  await app.evaluate(() => (globalThis as unknown as { tourSearch: TourSearch }).tourSearch.answer());
  await expect(options).toHaveCount(3);
  await expect(options.first().locator('.suggestion-name')).toHaveText(term);
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(subscription).toHaveAttribute('aria-selected', 'true');
  await expect(search).toHaveAttribute('aria-activedescendant', (await subscription.getAttribute('id'))!);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(screenshots, '18-suche-abo.png') });
  await app.evaluate(({ session }) => session.defaultSession.protocol.unhandle('https'));
  // Return opens what was marked.
  await search.press('Enter');
  await expect(page.locator('.page-layer:not(.is-covered) .player-page')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.live-row').first()).toHaveAttribute('aria-current', 'true');
  await page.getByRole('button', { name: shell.back, exact: true }).click();
});

test('when Twitch refuses the channel search, the suggestions and "Alle Ergebnisse" say so and keep the rest', async () => {
  // The whole name: the step before kept an answer for its beginning.
  const term = live.login;
  await answerSearch('refused', term);
  const asked = () => app.evaluate(() => (globalThis as unknown as { tourSearch: TourSearch }).tourSearch.asked);
  const answerWith = (channels: TourSearch['channels']) =>
    app.evaluate((_, channels) => {
      (globalThis as unknown as { tourSearch: TourSearch }).tourSearch.channels = channels;
    }, channels);
  const search = page.getByRole('combobox', { name: shell.search.label, exact: true });
  const options = page.getByRole('listbox', { name: shell.search.suggestions }).getByRole('option');
  const note = page.locator('.suggestion-panel').getByRole('status');
  await search.fill(term);
  // The subscription, the two categories and "Alle Ergebnisse" stay; the refusal stands below them.
  await expect(note).toHaveText(shell.search.channelsFailed);
  await expect(options).toHaveCount(4);
  await expect(options.first().getByRole('img', { name: shell.search.subscribed, exact: true })).toBeVisible();
  // It is no option: the arrow keys go from the last suggestion to the first.
  await search.press('ArrowUp');
  await expect(options.last()).toHaveAttribute('aria-selected', 'true');
  await expect(options.last()).toContainText(shell.search.allSubtitle);
  await search.press('ArrowDown');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(screenshots, '18-suche-abgelehnt.png') });

  // A key stroke that leads back to the term does not ask again, and a refusal does not lead to the
  // next request: longer than the pause after which Lurk asks, nothing new.
  // Meanwhile the line stays, at every frame until the next term's categories are there.
  const waiting = page.evaluate(async () => {
    const panel = document.querySelector('.suggestion-panel')!;
    const rows = () => panel.querySelectorAll('[role="option"]').length;
    const seen = { frames: 0, without: 0 };
    while (rows() !== 1) await new Promise(requestAnimationFrame);
    for (; rows() === 1; await new Promise(requestAnimationFrame)) {
      seen.frames += 1;
      if (!panel.querySelector('[role="status"]')) seen.without += 1;
    }
    return seen;
  });
  await search.press('End');
  await search.press('x');
  await expect(options).toHaveCount(3);
  const { frames, without } = await waiting;
  expect(frames).toBeGreaterThan(0);
  expect(without).toBe(0);
  await expect(note).toHaveText(shell.search.channelsFailed);
  await search.press('Backspace');
  await expect(options).toHaveCount(4);
  await page.waitForTimeout(1_000);
  expect(await asked()).toEqual([term, `${term}x`]);
  // A while later – the page's clock set on by a minute – going back to the field asks once more.
  await page.evaluate(() => {
    const now = Date.now;
    Object.assign(window, { tourNow: now });
    Date.now = () => now() + 60_000;
  });
  // Meanwhile the panel closes as it stands, the line with the rows: one height until it has faded out.
  const closing = page.evaluate(async () => {
    const panel = document.querySelector<HTMLElement>('.suggestion-panel')!;
    const heights = new Set<number>();
    while (getComputedStyle(panel).visibility === 'visible') {
      heights.add(panel.offsetHeight);
      await new Promise(requestAnimationFrame);
    }
    return heights.size;
  });
  await search.blur();
  expect(await closing).toBe(1);
  await expect(note).toHaveCount(0);
  await search.focus();
  await expect.poll(asked).toEqual([term, `${term}x`, term]);
  await expect(note).toHaveText(shell.search.channelsFailed);
  await page.waitForTimeout(1_000);
  expect(await asked()).toHaveLength(3);
  await page.evaluate(() => {
    Date.now = (window as unknown as { tourNow: typeof Date.now }).tourNow;
  });

  // The page: the categories, and in the channels' place the failure instead of "Keine Kanäle … gefunden".
  const openResults = async (term: string) => {
    await search.press('Enter');
    await expect(
      front().getByRole('heading', { level: 1, name: browse.search.title.replace('{{term}}', term), exact: true }),
    ).toBeVisible();
  };
  await openResults(term);
  const count = (text: string, value: number) => text.replace('{{count, number}}', String(value));
  const categories = count(browse.search.categories_other, 2);
  const retry = front().getByRole('button', { name: common.retry, exact: true });
  await expect(front().getByText(browse.search.channelsFailed, { exact: true })).toBeVisible();
  await expect(front().locator('.search-empty')).toHaveCount(0);
  await expect(front().locator('.category-tile')).toHaveCount(2);
  // No number for the channels, neither in the header nor beside the section's title.
  await expect(front().locator('.page-subtitle')).toHaveText(categories);
  await expect(
    front().getByRole('heading', { level: 2, name: browse.search.channelsSection, exact: true }),
  ).toBeVisible();
  // The suggestions have faded out.
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(screenshots, '18-ergebnisse-abgelehnt.png') });
  // "Erneut versuchen" really asks Twitch, and says the same as long as Twitch refuses.
  const before = (await asked()).length;
  await retry.click();
  await expect.poll(async () => (await asked()).length).toBe(before + 1);
  await expect(front().getByText(browse.search.channelsFailed, { exact: true })).toBeVisible();
  // A genuine answer without channels is told as such.
  await answerWith('none');
  await retry.click();
  await expect(front().locator('.search-empty')).toHaveText(browse.search.noChannels.replace('{{term}}', term));
  await expect(retry).toHaveCount(0);
  await expect(front().locator('.page-subtitle')).toHaveText(
    `${count(browse.search.channels_other, 0)} · ${categories}`,
  );
  await search.fill('zzzlurk');
  await expect(options).toHaveCount(3);
  await expect(note).toHaveCount(0);

  // Neither half answered, one failure for the page and no numbers. When Twitch refuses both, the link
  // still opens the channel; without a connection it would not, and both places say that instead.
  for (const [answer, inSuggestions, onPage] of [
    ['all refused', shell.search.channelsFailed, browse.search.channelsFailed],
    ['unreachable', common.connectionFailed, common.connectionFailed],
  ] as const) {
    await answerWith(answer);
    const term = `zzzlurk ${answer}`;
    await search.fill(term);
    await expect(note).toHaveText(inSuggestions);
    await openResults(term);
    await expect(front().getByText(onPage, { exact: true })).toBeVisible();
    await expect(retry).toHaveCount(1);
    await expect(front().locator('.page-subtitle')).toHaveCount(0);
  }
  // Nor does the header count before Twitch has answered.
  await answerWith('held');
  await search.fill('zzzlurk held');
  await openResults('zzzlurk held');
  await expect(front().getByRole('status', { name: common.loading, exact: true })).toBeVisible();
  await expect(front().locator('.page-subtitle')).toHaveCount(0);
  await app.evaluate(() => (globalThis as unknown as { tourSearch: TourSearch }).tourSearch.answer());
  await expect(front().locator('.page-subtitle')).toHaveText(
    `${count(browse.search.channels_one, 1)} · ${count(browse.search.categories_other, 0)}`,
  );
  await search.fill('');
  await app.evaluate(({ session }) => session.defaultSession.protocol.unhandle('https'));
});

test('the heart in the search subscribes an offline channel too', async () => {
  // Up to three terms, each search asked again up to three times.
  test.setTimeout(360_000);
  const search = page.getByRole('combobox', { name: shell.search.label, exact: true });
  const row = front()
    .locator('.channel-row')
    .filter({ hasNot: page.locator('.live-badge') })
    .first();
  // Twitch's search now and then answers without channels, or fails both halves (CI, 2026-11-24):
  // "Erneut versuchen" asks again on Lurk's failure view, and the step takes the first term Twitch
  // lists an offline channel for.
  for (const term of ['zzzlurktour', 'lurktour', 'lurk']) {
    await search.fill(term);
    await search.press('Enter');
    await expect(
      front().getByRole('heading', { level: 1, name: browse.search.title.replace('{{term}}', term), exact: true }),
    ).toBeVisible();
    await shown(
      page,
      front().getByRole('heading', { level: 2, name: new RegExp(browse.search.channelsSection) }),
      15_000,
    );
    if (await row.isVisible()) break;
  }
  await expect(row).toBeVisible({ timeout: 15_000 });
  // Exact: a channel's name may hold the word too.
  await row.getByRole('button', { name: browse.subscribe.action, exact: true }).click();
  await expect(row.getByRole('button', { name: browse.subscribe.done, exact: true })).toBeVisible();
});

test('the Abos page shows the live one as a tile and the other as a row', async () => {
  await nav()
    .getByRole('button', { name: new RegExp(shell.nav.subscriptions) })
    .click();
  await expect(front().locator('.stream-tile')).toHaveCount(1, { timeout: 20_000 });
  await expect(front().getByRole('heading', { level: 2, name: new RegExp(browse.subs.offline) })).toBeVisible();
  await expect(front().locator('.channel-row')).toHaveCount(1);
  await expect(front().locator('.page-subtitle')).toContainText('1');
  await page.screenshot({ path: path.join(screenshots, '19-abos.png') });
});

test('export and import go through the system dialogs', async () => {
  const file = path.join(dataDir, 'export.json');
  // The tour answers the system's dialogs itself (Playwright cannot click them).
  await app.evaluate(({ dialog }, target) => {
    const shown: string[] = [];
    (globalThis as Record<string, unknown>)['tourMessages'] = shown;
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: target })) as typeof dialog.showSaveDialog;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [target] })) as typeof dialog.showOpenDialog;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { detail?: string };
      shown.push(options.detail ?? '');
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, file);
  await page.evaluate(() => window.lurk.subscriptions.exportFile('json'));
  const exported = JSON.parse(readFileSync(file, 'utf8')) as { subscriptions: { login: string }[] };
  expect(exported.subscriptions.map((entry) => entry.login)).toContain(live.login);
  expect(exported.subscriptions).toHaveLength(2);
  // Unsubscribe both, then import the file again.
  const ids = await page.evaluate(async () => (await window.lurk.library.get()).subscriptions.map((entry) => entry.id));
  for (const id of ids) await page.evaluate((value) => window.lurk.subscriptions.unsubscribe(value), id);
  await expect(front().getByRole('heading', { level: 2, name: browse.subs.emptyTitle })).toBeVisible();
  await page.evaluate(() => window.lurk.subscriptions.importFile());
  await expect(front().locator('.stream-tile, .channel-row')).toHaveCount(2, { timeout: 20_000 });
  const messages = await app.evaluate(() => (globalThis as Record<string, unknown>)['tourMessages'] as string[]);
  expect(messages.at(-1)).toMatch(/2/);
});

test('"Abonniert" ends the subscription', async () => {
  // The channel may be asked again up to three times (openChannel).
  test.setTimeout(180_000);
  await openChannel();
  // Exact: the live title or a video's title may hold the word too, and "Subscribe" is part of
  // "Subscribed".
  await front().getByRole('button', { name: browse.subscribe.done, exact: true }).click();
  await expect(front().getByRole('button', { name: browse.subscribe.action, exact: true })).toBeVisible();
  await expect(page.locator('.nav-badge')).toHaveCount(0);
});

test('the notification switch sits in "Wiedergabe"', async () => {
  const [settings] = await Promise.all([
    app.waitForEvent('window'),
    page.evaluate(() => window.lurk.openSettings('playback')),
  ]);
  const toggle = settings.getByRole('switch', { name: settingsText.playback.liveNotifications });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect
    .poll(() => page.evaluate(async () => (await window.lurk.settings.get()).player.liveNotifications))
    .toBe(true);
  await settings.close();
});

test('the tab "Daten" imports and exports, shows the folder and removes every subscription', async () => {
  await nav()
    .getByRole('button', { name: new RegExp(shell.nav.subscriptions) })
    .click();
  const [settings] = await Promise.all([
    app.waitForEvent('window'),
    page.evaluate(() => window.lurk.openSettings('data')),
  ]);
  const text = settingsText.data;
  // Exact: "Daten" is the beginning of "Datenschutz".
  await expect(settings.getByRole('tab', { name: settingsText.tabs.data, exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const heading = (count: number) =>
    settings.getByRole('heading', {
      level: 2,
      name: text.subscriptionsSection.replace('{{number}}', String(count)),
      exact: true,
    });
  const button = (name: string) => settings.getByRole('button', { name, exact: true });
  const files = ['json', 'txt'].map((type) => path.join(dataDir, `daten.${type}`)) as [string, string];
  // What Lurk asks and tells, with the tour's answer (1: "Abbrechen"), and what it would show: never a
  // real dialog or Finder window. The import reads the file of the step before.
  await app.evaluate(
    ({ dialog, shell }, [json, txt, earlier]) => {
      const state = { messages: [] as Electron.MessageBoxOptions[], shown: [] as string[], answer: 1 };
      (globalThis as unknown as { tourData: typeof state }).tourData = state;
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [earlier],
      })) as typeof dialog.showOpenDialog;
      dialog.showSaveDialog = (async (...args: unknown[]) => {
        const { defaultPath } = args.at(-1) as Electron.SaveDialogOptions;
        return { canceled: false, filePath: defaultPath?.endsWith('.json') ? json : txt };
      }) as typeof dialog.showSaveDialog;
      dialog.showMessageBox = (async (...args: unknown[]) => {
        state.messages.push(args.at(-1) as Electron.MessageBoxOptions);
        return { response: state.answer, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
      shell.showItemInFolder = (file) => void state.shown.push(file);
    },
    [...files, path.join(dataDir, 'export.json')] as const,
  );
  type Tour = { messages: Electron.MessageBoxOptions[]; shown: string[]; answer: number };
  const tour = () => app.evaluate(() => (globalThis as unknown as { tourData: Tour }).tourData);
  const messages = async () => (await tour()).messages.map(({ detail }) => detail);

  // The offline channel of the step before is left; the file brings the live one back.
  await expect(heading(1)).toBeVisible();
  await button(browse.subs.import).click();
  await expect(heading(2)).toBeVisible();
  await expect.poll(messages).toEqual([menu.importDoneOne]);
  for (const [name, file] of [
    [browse.subs.exportJson, files[0]],
    [browse.subs.exportText, files[1]],
  ] as const) {
    await button(name).click();
    const told = menu.exportDone.replace('{{count}}', '2').replace('{{file}}', path.basename(file));
    await expect.poll(async () => (await messages()).at(-1)).toBe(told);
    expect(existsSync(file)).toBe(true);
  }
  expect(readFileSync(files[1], 'utf8')).toContain(live.login);

  // The folder, whole and to copy; the button shows the file itself.
  const folder = settings.locator('.form-line', { hasText: text.folder }).locator('.form-value');
  await expect(folder).toHaveText(dataDir);
  await expect(folder).toHaveCSS('user-select', 'text');
  await settings.waitForTimeout(300);
  await settings.screenshot({ path: path.join(screenshots, 'settings-data.png') });
  const system = process.platform as 'darwin' | 'win32' | 'linux';
  await button(common.showInFolder[system]).click();
  await expect.poll(async () => (await tour()).shown).toEqual([path.join(dataDir, 'library.json')]);

  // "Abbrechen", the default, keeps them all; then "Alle entfernen".
  await button(text.removeAll).click();
  await expect.poll(async () => (await tour()).messages.length).toBe(4);
  expect((await tour()).messages.at(-1)).toMatchObject({
    type: 'warning',
    message: menu.removeAllTitle.replace('{{count}}', '2'),
    detail: menu.removeAllDetail,
    buttons: [menu.removeAllConfirm, menu.cancel],
    defaultId: 1,
    cancelId: 1,
  });
  await expect(heading(2)).toBeVisible();
  await app.evaluate(() => void ((globalThis as unknown as { tourData: Tour }).tourData.answer = 0));
  await button(text.removeAll).click();
  await expect(heading(0)).toBeVisible();
  for (const name of [browse.subs.exportJson, browse.subs.exportText, text.removeAll])
    await expect(button(name)).toBeDisabled();
  await expect(button(browse.subs.import)).toBeEnabled();
  // The main window knows at once, the file a moment later.
  await expect(front().getByRole('heading', { level: 2, name: browse.subs.emptyTitle })).toBeVisible();
  await expect(page.locator('.nav-badge, .live-row')).toHaveCount(0);
  const stored = () =>
    (JSON.parse(readFileSync(path.join(dataDir, 'library.json'), 'utf8')) as { subscriptions: unknown[] })
      .subscriptions;
  await expect.poll(stored, { timeout: 10_000 }).toEqual([]);
  await settings.close();
});

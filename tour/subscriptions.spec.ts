// Tour, part "subscriptions": the empty Abos page, subscribing on a channel page and with the heart
// in the search, the sidebar's live section and badge, a subscription among the search's suggestions,
// what the search says when Twitch does not answer for a channel, and that it finds one by its exact
// name alone (the tour gives Twitch's answers to those searches), export and import (the system's file
// dialogs answered by the tour), unsubscribing, the notification switch and the settings tab "Daten".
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
import { askAgain, channelShown, offlineChannel, shown } from './live';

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
  // hook asks again. It only chooses the channel: one whose name with a letter more is still a name a
  // channel can have (at most 25 characters), for the step that types it so.
  const top = await askAgain(async () => {
    const streams = await page.evaluate(() => window.lurk.twitch.top(5));
    const first = streams.find((stream) => stream.login.length < 25);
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
 * The Twitch that answers the search in the steps about it. It has one channel, `known`, made up and live,
 * and like the real one it finds it by exactly this name; categories it finds two, made up as well.
 * 'held' – nothing until release() is called, then the channel and no category; 'channel fails' – an error
 * in the channel's place, as Twitch's now and then ("service error"); 'all fails' – in the categories'
 * too; 'unreachable' – no answer to either.
 */
type TourSearch = {
  twitch: 'answers' | 'held' | 'channel fails' | 'all fails' | 'unreachable';
  known: string;
  /** The names Lurk asked for, in order. */
  asked: string[];
  /** Everything Lurk asked Twitch's interface, whoever answered. */
  queries: string[];
  held: number;
  release(): void;
};

/** The file's one handler for https: only the search is the tour's; everything else goes on to Twitch. */
async function answerSearch(twitch: TourSearch['twitch'], known = '') {
  await app.evaluate(
    ({ net, session }, { twitch, known }) => {
      const state: TourSearch = { twitch, known, asked: [], queries: [], held: 0, release: () => {} };
      (globalThis as unknown as { tourSearch: TourSearch }).tourSearch = state;
      const gate = new Promise<void>((resolve) => (state.release = resolve));
      const category = (id: string) => ({
        node: { id, name: `Tour ${id}`, displayName: `Tour ${id}`, boxArtURL: null, viewersCount: 5 },
      });
      session.defaultSession.protocol.handle('https', async (request) => {
        const text = request.url.startsWith('https://gql.twitch.tv/') ? await request.clone().text() : '';
        if (text) state.queries.push(text);
        // A channel's page and the player ask for a channel by its name too, for more than the search – its
        // last broadcast –, and so do its videos and clips. Those are Twitch's to answer.
        const forChannel =
          text.includes('user(login:') && text.includes('followers') && !text.includes('lastBroadcast');
        if (!forChannel && !text.includes('searchCategories('))
          return net.fetch(request, { bypassCustomProtocolHandlers: true });
        const login = forChannel ? (JSON.parse(text) as { variables: { login: string } }).variables.login : null;
        if (login !== null) state.asked.push(login);
        const held = state.twitch === 'held';
        if (held) {
          state.held += 1;
          await gate;
        }
        if (state.twitch === 'unreachable') return Response.error();
        if (state.twitch === 'all fails' || (forChannel && state.twitch === 'channel fails'))
          return Response.json({
            errors: [{ message: 'service error' }],
            data: { [forChannel ? 'user' : 'searchCategories']: null },
          });
        if (!forChannel)
          return Response.json({
            data: { searchCategories: { edges: held ? [] : [category('9000001'), category('9000002')] } },
          });
        // More viewers and followers than any channel has: it stands above every subscription.
        const user = {
          id: '999999999999',
          login,
          displayName: login,
          profileImageURL: null,
          followers: { totalCount: 1e12 },
          stream: { id: '1', title: 'Tour', viewersCount: 1e12, game: null },
        };
        return Response.json({ data: { user: login === state.known ? user : null } });
      });
    },
    { twitch, known },
  );
}

/** Changes what the tour's Twitch answers from now on, and the channel it has. */
const answerWith = (twitch: TourSearch['twitch'], known = '') =>
  app.evaluate(
    (_, next) => void Object.assign((globalThis as unknown as { tourSearch: TourSearch }).tourSearch, next),
    { twitch, known },
  );

const release = () => app.evaluate(() => (globalThis as unknown as { tourSearch: TourSearch }).tourSearch.release());

/** The names the tour's Twitch was asked for since answerSearch(). */
const asked = () => app.evaluate(() => (globalThis as unknown as { tourSearch: TourSearch }).tourSearch.asked);

/**
 * Twitch answers the search again. Nothing the step made Lurk ask was Twitch's search for similar names
 * ("searchFor"): Twitch refuses it, and Lurk does not send it.
 */
async function endSearch() {
  const queries = await app.evaluate(({ session }) => {
    session.defaultSession.protocol.unhandle('https');
    return (globalThis as unknown as { tourSearch: TourSearch }).tourSearch.queries;
  });
  expect(queries.filter((query) => query.includes('user(login:')).length).toBeGreaterThan(0);
  expect(queries.filter((query) => query.includes('searchFor'))).toEqual([]);
}

const searchField = () => page.getByRole('combobox', { name: shell.search.label, exact: true });
const suggestions = () => page.getByRole('listbox', { name: shell.search.suggestions }).getByRole('option');
/** The heart of a subscribed channel among the suggestions. */
const heart = () => page.getByRole('img', { name: shell.search.subscribed, exact: true });
/** The line below the suggestions that says what came of the search. */
const line = () => page.locator('.suggestion-panel').getByRole('status');
/** "Alle Ergebnisse": its channels, the sentence that none is called so, and its context line. */
const rows = () => front().locator('.channel-row');
const noneCalled = () => front().locator('.search-empty');
const counts = () => front().locator('.page-subtitle');
const count = (text: string, value: number) => text.replace('{{count, number}}', String(value));

/** Return in the search field opens "Alle Ergebnisse" for the term that stands there. */
async function openResults(term: string) {
  await searchField().press('Enter');
  await expect(
    front().getByRole('heading', { level: 1, name: browse.search.title.replace('{{term}}', term), exact: true }),
  ).toBeVisible();
}

/**
 * Types one more letter, after which no channel that is known holds the term, and waits for the answer.
 * Meanwhile the line below the suggestions stays: looked for at every change of the list while "Alle
 * Ergebnisse" stands there alone.
 */
async function lineStaysFor(letter: string) {
  const waiting = await page.evaluateHandle(() => {
    const panel = document.querySelector('.suggestion-panel')!;
    const seen = { alone: 0, without: 0 };
    new MutationObserver(() => {
      if (panel.querySelectorAll('[role="option"]').length !== 1) return;
      seen.alone += 1;
      if (!panel.querySelector('[role="status"]')) seen.without += 1;
    }).observe(panel, { childList: true, subtree: true });
    return seen;
  });
  await searchField().press('End');
  await searchField().press(letter);
  await expect.poll(async () => (await waiting.jsonValue()).alone).toBeGreaterThan(0);
  // The two categories and "Alle Ergebnisse".
  await expect(suggestions()).toHaveCount(3);
  expect((await waiting.jsonValue()).without).toBe(0);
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
  // Most of its name: the subscription begins with it, and the tour's Twitch has another channel that is
  // called exactly so.
  const term = live.login.slice(0, -1);
  await answerSearch('held', term);
  const search = searchField();
  const options = suggestions();
  const subscription = options.filter({ has: heart() });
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
  // The pointer rests on its row; the other channel takes that row with Twitch's answer.
  await subscription.hover();
  await release();
  await expect(options).toHaveCount(3);
  await expect(options.first().locator('.suggestion-name')).toHaveText(term);
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(subscription).toHaveAttribute('aria-selected', 'true');
  await expect(search).toHaveAttribute('aria-activedescendant', (await subscription.getAttribute('id'))!);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(screenshots, '18-suche-abo.png') });
  await endSearch();
  // Return opens what was marked.
  await search.press('Enter');
  await expect(page.locator('.page-layer:not(.is-covered) .player-page')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.live-row').first()).toHaveAttribute('aria-current', 'true');
  await page.getByRole('button', { name: shell.back, exact: true }).click();
});

test('when Twitch does not answer for a channel, the suggestions and "Alle Ergebnisse" say so and keep the rest', async () => {
  // The whole name: the step before kept an answer for its beginning.
  const term = live.login;
  await answerSearch('channel fails');
  const search = searchField();
  const options = suggestions();
  await search.fill(term);
  // The subscription, the two categories and "Alle Ergebnisse" stay; the failure stands below them.
  await expect(line()).toHaveText(shell.search.channelsFailed);
  await expect(line().locator('svg')).toHaveCount(1);
  await expect(options).toHaveCount(4);
  await expect(options.first().getByRole('img', { name: shell.search.subscribed, exact: true })).toBeVisible();
  // It is no option: the arrow keys go from the last suggestion to the first.
  await search.press('ArrowUp');
  await expect(options.last()).toHaveAttribute('aria-selected', 'true');
  await expect(options.last()).toContainText(shell.search.allSubtitle);
  await search.press('ArrowDown');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(screenshots, '18-suche-ohne-antwort.png') });

  // A key stroke that leads back to the term does not ask again, and a failure does not lead to the
  // next request: longer than the pause after which Lurk asks, nothing new.
  await lineStaysFor('x');
  await expect(line()).toHaveText(shell.search.channelsFailed);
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
  await expect(line()).toHaveCount(0);
  await search.focus();
  await expect.poll(asked).toEqual([term, `${term}x`, term]);
  await expect(line()).toHaveText(shell.search.channelsFailed);
  await page.waitForTimeout(1_000);
  expect(await asked()).toHaveLength(3);
  await page.evaluate(() => {
    Date.now = (window as unknown as { tourNow: typeof Date.now }).tourNow;
  });

  // The page: the categories, and in the channels' place the failure with the subscription below it, the
  // one channel that is counted – not the sentence that no channel is called so.
  const categories = count(browse.search.categories_other, 2);
  const failure = front().getByText(browse.search.channelsFailed, { exact: true });
  const retry = front().getByRole('button', { name: common.retry, exact: true });
  await openResults(term);
  await expect(failure).toBeVisible();
  await expect(noneCalled()).toHaveCount(0);
  await expect(front().locator('.category-tile')).toHaveCount(2);
  await expect(rows()).toHaveCount(1);
  await expect(rows().getByRole('button', { name: browse.subscribe.done, exact: true })).toBeVisible();
  await expect(counts()).toHaveText(`${count(browse.search.channels_one, 1)} · ${categories}`);
  // The suggestions have faded out.
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(screenshots, '18-ergebnisse-ohne-antwort.png') });
  // With no subscription that holds the term, no number for the channels, neither in the header nor
  // beside the section's title.
  await search.fill(`${term}x`);
  await openResults(`${term}x`);
  await expect(failure).toBeVisible();
  await expect(noneCalled()).toHaveCount(0);
  await expect(rows()).toHaveCount(0);
  await expect(counts()).toHaveText(categories);
  await expect(
    front().getByRole('heading', { level: 2, name: browse.search.channelsSection, exact: true }),
  ).toBeVisible();
  // "Erneut versuchen" really asks Twitch, and says the same as long as Twitch fails.
  const before = (await asked()).length;
  await retry.click();
  await expect.poll(async () => (await asked()).length).toBe(before + 1);
  await expect(failure).toBeVisible();
  // An answer that there is no such channel is told as such.
  await answerWith('answers');
  await retry.click();
  await expect(noneCalled()).toHaveText(browse.search.noChannels.replace('{{term}}', `${term}x`));
  await expect(retry).toHaveCount(0);
  await expect(counts()).toHaveText(`${count(browse.search.channels_other, 0)} · ${categories}`);
  // The suggestions no longer speak of the failure either.
  await search.fill('zzzlurk');
  await expect(options).toHaveCount(3);
  await expect(line()).toHaveText(shell.search.noChannels);

  // Neither half answered: one failure for the page and no numbers. Without a connection both places say
  // that, instead of Twitch's silence about the channel.
  for (const [answer, term, inSuggestions, onPage] of [
    ['all fails', 'zzzlurk1', shell.search.channelsFailed, browse.search.channelsFailed],
    ['unreachable', 'zzzlurk2', common.connectionFailed, common.connectionFailed],
  ] as const) {
    await answerWith(answer);
    await search.fill(term);
    await expect(line()).toHaveText(inSuggestions);
    await openResults(term);
    await expect(front().getByText(onPage, { exact: true })).toBeVisible();
    await expect(retry).toHaveCount(1);
    await expect(counts()).toHaveCount(0);
  }
  // Nor does the header count before Twitch has answered.
  await answerWith('held', 'zzzlurk3');
  await search.fill('zzzlurk3');
  await openResults('zzzlurk3');
  await expect(front().getByRole('status', { name: common.loading, exact: true })).toBeVisible();
  await expect(counts()).toHaveCount(0);
  await release();
  await expect(counts()).toHaveText(
    `${count(browse.search.channels_one, 1)} · ${count(browse.search.categories_other, 0)}`,
  );
  await search.fill('');
  await endSearch();
});

test('the search finds a channel by its exact name, not by a part of it, and a subscription by both', async () => {
  const name = 'lurktourkanal';
  const categories = count(browse.search.categories_other, 2);
  await answerSearch('answers', name);
  const search = searchField();
  const options = suggestions();
  // A part of the name: no channel, and a line that says so. It is no failure and does not look like one,
  // and it stays while the next letter is asked for.
  await search.fill('lurktour');
  await expect(line()).toHaveText(shell.search.noChannels);
  await expect(line().locator('svg')).toHaveCount(0);
  await expect(options).toHaveCount(3);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(screenshots, '18-suche-teilname.png') });
  await lineStaysFor('k');
  await expect(line()).toHaveText(shell.search.noChannels);
  await openResults('lurktourk');
  await expect(noneCalled()).toHaveText(browse.search.noChannels.replace('{{term}}', 'lurktourk'));
  await expect(rows()).toHaveCount(0);
  await expect(counts()).toHaveText(`${count(browse.search.channels_other, 0)} · ${categories}`);
  await expect(front().getByRole('button', { name: common.retry, exact: true })).toHaveCount(0);

  // The whole name, also in capitals and with the "@" of a mention: Twitch is asked for the name itself.
  // The capitals come first, because Lurk keeps an answer for its term in any case.
  for (const typed of [name.toUpperCase(), '@LurkTourKanal']) {
    const before = (await asked()).length;
    await search.fill(typed);
    await expect.poll(async () => (await asked()).slice(before)).toEqual([name]);
    await expect(options).toHaveCount(4);
    await expect(options.first().locator('.suggestion-name')).toHaveText(name);
    await expect(line()).toHaveCount(0);
    await openResults(typed);
    await expect(rows().locator('.tile-title')).toHaveText([name]);
    await expect(noneCalled()).toHaveCount(0);
    await expect(counts()).toHaveText(`${count(browse.search.channels_one, 1)} · ${categories}`);
  }

  // A text that can be no channel's name is asked for the categories alone.
  const before = await asked();
  await search.fill('lurktour kanal');
  await expect(options).toHaveCount(3);
  await expect(line()).toHaveText(shell.search.noChannels);
  expect(await asked()).toEqual(before);

  // The subscription is found by a part of its name, here without its first letter. Twitch has no channel
  // called so, and both places say it without hiding the subscription.
  const part = live.login.slice(1);
  await search.fill(part);
  await expect(options).toHaveCount(4);
  await expect(options.first().getByRole('img', { name: shell.search.subscribed, exact: true })).toBeVisible();
  await expect(line()).toHaveText(shell.search.noChannels);
  await openResults(part);
  await expect(noneCalled()).toHaveText(browse.search.noChannels.replace('{{term}}', part));
  await expect(rows()).toHaveCount(1);
  await expect(rows().getByRole('button', { name: browse.subscribe.done, exact: true })).toBeVisible();
  await expect(counts()).toHaveText(`${count(browse.search.channels_one, 1)} · ${categories}`);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(screenshots, '18-ergebnisse-teilname.png') });
  await search.fill('');
  await endSearch();
});

test('the heart in the search subscribes an offline channel too', async () => {
  // Up to seven channels asked for, then the page's search asked again up to three times.
  test.setTimeout(240_000);
  const { login, displayName } = await offlineChannel(page);
  await searchField().fill(login);
  await openResults(login);
  const row = rows()
    .filter({ hasNot: page.locator('.live-badge') })
    .first();
  // Twitch now and then fails the search (CI, 2026-11-24): "Erneut versuchen" asks again.
  await shown(page, row, 15_000);
  await expect(row.locator('.tile-title')).toHaveText(displayName);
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

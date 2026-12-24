// Tour, part "channel and history": a live channel's page with its videos, a video that resumes
// where it was left, its watch time, the history with its filter, and "Datenschutz". Needs network (as
// the GitHub runners have). Screenshots in tour/out/<platform>/.

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import deBrowse from '../locales/de/browse.json' with { type: 'json' };
import deCommon from '../locales/de/common.json' with { type: 'json' };
import dePlayer from '../locales/de/player.json' with { type: 'json' };
import deSettings from '../locales/de/settings.json' with { type: 'json' };
import deShell from '../locales/de/shell.json' with { type: 'json' };
import enBrowse from '../locales/en/browse.json' with { type: 'json' };
import enCommon from '../locales/en/common.json' with { type: 'json' };
import enPlayer from '../locales/en/player.json' with { type: 'json' };
import enSettings from '../locales/en/settings.json' with { type: 'json' };
import enShell from '../locales/en/shell.json' with { type: 'json' };
import type { LiveStream } from '../src/shared/models';
import {
  askAgain,
  channelShown,
  filterFailedOnly,
  passToTwitch,
  playing,
  playsAgain,
  publicText,
  type TourTwitch,
  type TwitchNotes,
} from './live';

const screenshots = path.join('tour', 'out', process.platform);
let app: ElectronApplication;
let page: Page;
let dataDir: string;
let twitch: TwitchNotes;
let browse: typeof enBrowse;
let common: typeof enCommon;
let player: typeof enPlayer;
let shell: typeof enShell;
let settingsText: typeof enSettings;
let login: string;
let displayName: string;

// Twitch's video lists and thumbnails are sometimes slow (measured: with and without the network
// filter alike): one more try of the whole file before it counts as failed.
test.describe.configure({ mode: 'serial', timeout: 180_000, retries: 1 });

test.beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'lurk-tour-'));
  app = await electron.launch({ args: ['.'], env: { ...process.env, LURK_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await expect(page.getByRole('navigation')).toBeVisible();
  const language = await page.evaluate(() => document.documentElement.lang);
  browse = language === 'de' ? deBrowse : enBrowse;
  common = language === 'de' ? deCommon : enCommon;
  player = language === 'de' ? dePlayer : enPlayer;
  shell = language === 'de' ? deShell : enShell;
  settingsText = language === 'de' ? deSettings : enSettings;
  await page.evaluate(() => window.lurk.settings.update({ player: { muted: true } }));
  // A big live channel with past broadcasts (asked first: the steps are about the page, not about
  // whether a channel happens to keep its broadcasts). The newest one, which the steps play, must be
  // one anyone can watch: Twitch lists subscriber-only broadcasts too but answers their playlist with
  // 403, and the broadcast still being recorded may be shorter than the 300 s the steps seek to.
  // Lurk's own playback path decides it, so a broken one still fails here.
  test.setTimeout(300_000);
  const playable = async (stream: LiveStream): Promise<boolean> => {
    // Twitch now and then answers a channel's videos with "service error": the next one, then.
    const archive = await page
      .evaluate((name) => window.lurk.twitch.videos(name, 'ARCHIVE'), stream.login)
      .catch(() => []);
    const newest = archive[0];
    if (archive.length < 3 || !newest || newest.lengthSeconds < 600) return false;
    const status = await page
      .evaluate(async (id) => {
        const url = await window.lurk.twitch.playback({ kind: 'vod', id });
        return (await window.lurk.twitch.playlist(url)).status;
      }, newest.id)
      .catch(() => 0);
    return status === 200;
  };
  let chosen: LiveStream | undefined;
  // None of them now: Twitch is asked again a little later, as a person would refresh.
  for (let round = 0; round < 2 && !chosen; round++) {
    if (round > 0) await page.waitForTimeout(10_000);
    const top = await askAgain(() => page.evaluate(() => window.lurk.twitch.top(8)));
    for (const stream of top) {
      if (await playable(stream)) {
        chosen = stream;
        break;
      }
    }
  }
  expect(chosen, 'a live channel whose newest past broadcast plays').toBeDefined();
  login = chosen!.login;
  displayName = chosen!.displayName;
  twitch = await passToTwitch(app);
  mkdirSync(screenshots, { recursive: true });
});

test.afterEach(() => filterFailedOnly(page, 0));

test.afterAll(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const front = () => page.locator('.page-layer:not(.is-covered)');
const video = () => page.locator('.player-page video.stage-video:not(.stage-clip)');

/**
 * The archive's tiles. Twitch's video list answers "service error" now and then (on the GitHub
 * runners often, 2026-11-24); the failure view's "Erneut versuchen" asks again, as a person would.
 */
async function archiveTiles(): Promise<void> {
  const tile = front().locator('.video-tile').first();
  const retry = front().getByRole('button', { name: common.retry, exact: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(tile.or(retry).first()).toBeVisible({ timeout: 35_000 });
    if (await tile.isVisible()) return;
    await retry.click();
    // The failure stays on screen until an answer arrives (as on macOS).
    const shown = await tile.waitFor({ timeout: 15_000 }).then(
      () => true,
      () => false,
    );
    if (shown) return;
  }
  await expect(tile).toBeVisible();
}

/** Opens a channel through its twitch.tv link; "Erneut versuchen" when Twitch fails the channel. */
async function openChannel(name = login) {
  const search = page.getByRole('combobox', { name: shell.search.label, exact: true });
  await search.fill(`twitch.tv/${name}`);
  await search.press('Enter');
  await channelShown(page);
}

test('a live channel shows its card and its past broadcasts', async () => {
  // The channel and then its videos may each be asked again ("service error", CI 2026-11-24).
  test.setTimeout(300_000);
  await openChannel();
  await expect(front().getByRole('heading', { level: 1 })).toHaveText(displayName);
  await expect(front().locator('.avatar-live')).toBeVisible();
  // Exact names here and below: a live or video title may contain the words too.
  await expect(front().getByRole('button', { name: browse.channel.watchNow, exact: true })).toBeVisible();
  await expect(front().getByRole('radio', { name: browse.channel.kind.ARCHIVE })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await archiveTiles();
  // The pictures load lazily; the screenshot waits for the first ones.
  await expect
    .poll(
      () =>
        front()
          .locator('.video-tile img')
          .evaluateAll((images) => images.filter((image) => (image as HTMLImageElement).naturalWidth > 0).length),
      // Twitch's thumbnail server is sometimes slow; the step is about the page, not its speed.
      { timeout: 25_000 },
    )
    .toBeGreaterThan(1);
  await page.screenshot({ path: path.join(screenshots, '16-kanal.png') });
});

test('the kinds switch the videos', async () => {
  await front().getByRole('radio', { name: browse.channel.kind.HIGHLIGHT }).click();
  await expect(front().getByRole('radio', { name: browse.channel.kind.HIGHLIGHT })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  // Tiles, "no highlights", or the failure view when Twitch answers "service error" (it does now
  // and then): the step is about switching, not about Twitch's lists or their speed.
  const answer = front().locator('.video-tile, .empty-state');
  await expect(answer.first()).toBeVisible({ timeout: 35_000 });
  const archive = front().getByRole('radio', { name: browse.channel.kind.ARCHIVE });
  // What the highlights brought is gone the moment the other kind is chosen: under it, it would be the
  // wrong list, if only for a moment (CI on Windows, 2026-12-24).
  await answer.evaluateAll((elements) => elements.forEach((element) => element.setAttribute('data-tour-old', '')));
  await archive.evaluate((radio) => {
    const seen = window as unknown as { tourOldList: boolean | null };
    seen.tourOldList = null;
    new MutationObserver((_changes, observer) => {
      if (radio.getAttribute('aria-checked') !== 'true') return;
      seen.tourOldList = document.querySelector('[data-tour-old]') !== null;
      observer.disconnect();
    }).observe(radio, { attributes: true });
  });
  await archive.click();
  await expect(archive).toHaveAttribute('aria-checked', 'true');
  expect(
    await page.evaluate(() => (window as unknown as { tourOldList: boolean | null }).tourOldList),
    'the highlights still stand there with the other kind chosen',
  ).toBe(false);
  await archiveTiles();
});

test('a video resumes where it was left, and its tile shows how far', async () => {
  await archiveTiles();
  const tile = front().locator('.video-tile').first();
  await tile.click();
  await expect(page.locator('.player-page')).toBeVisible();
  await playing(page, twitch, null, 1);
  // Never a chat beside a video (as the macOS app).
  await expect(page.locator('.chat-panel')).toHaveCount(0);
  await video().evaluate((element: HTMLVideoElement) => {
    element.currentTime = 300;
  });
  await expect
    .poll(() => video().evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 30_000 })
    .toBeGreaterThan(300);
  // Leaving keeps the position.
  await page.getByRole('button', { name: shell.back, exact: true }).click();
  await expect(front().locator('.video-tile').first().locator('.progress-strip')).toBeVisible({ timeout: 10_000 });
  await front().locator('.video-tile').first().click();
  await playing(page, twitch, null, 290);
  await page.getByRole('button', { name: shell.back, exact: true }).click();
});

// The library remembers only what has played, and the place of the jump never came.
test('a video that fails after a jump goes on there with "Erneut versuchen"', async () => {
  await front().locator('.video-tile').first().click();
  await playing(page, twitch, null, 290);
  await app.evaluate(() => {
    const notes = globalThis as unknown as { tourTwitch: TourTwitch; tourSegmentsBack: () => void };
    const { fetch } = notes.tourTwitch;
    notes.tourSegmentsBack = () => void (notes.tourTwitch.fetch = fetch);
    notes.tourTwitch.fetch = (request) =>
      /\.(ts|mp4)$/.test(new URL(request.url).pathname)
        ? Promise.resolve(new Response('', { status: 404 }))
        : fetch(request);
  });
  await video().evaluate((element: HTMLVideoElement) => {
    element.currentTime = 100;
  });
  await expect(page.getByText(player.failedTitle)).toBeVisible({ timeout: 90_000 });
  await app.evaluate(() => (globalThis as unknown as { tourSegmentsBack: () => void }).tourSegmentsBack());
  await playsAgain(page, twitch, null);
  const place = await video().evaluate((element: HTMLVideoElement) => element.currentTime);
  expect(place, 'the video after "Erneut versuchen"').toBeGreaterThanOrEqual(100);
  expect(place, 'the video after "Erneut versuchen"').toBeLessThan(200);
  await page.getByRole('button', { name: shell.back, exact: true }).click();
});

test('watch time counts what the picture plays and no jump, also while the timers stand still', async () => {
  // As in a hidden window without sound, whose timers Chromium runs once a minute; under Playwright a
  // page always counts as visible. The quick ones of hls.js stay, so that the video has what it plays.
  await page.evaluate(() => {
    const own = window.setInterval;
    (window as unknown as { tourOwnInterval: typeof own }).tourOwnInterval = own;
    window.setInterval = ((run: () => void, ms = 0) => own(run, ms < 500 ? ms : 60_000)) as typeof own;
  });
  const counted = () =>
    page.evaluate(async () => {
      const { watchTime } = await window.lurk.library.get();
      return Object.values(watchTime).reduce((sum, seconds) => sum + seconds, 0);
    });
  const place = () => video().evaluate((element: HTMLVideoElement) => element.currentTime);
  const jump = (to: number) =>
    video().evaluate((element: HTMLVideoElement, to) => {
      element.currentTime = to;
    }, to);
  const before = await counted();
  await front().locator('.video-tile').first().click();
  // It begins a little after the 100 s of the step before; every jump leads to a part not played yet, so
  // that the video's own record of what it played (`played`) holds all of it once.
  await playing(page, twitch, null, 90);
  for (const to of [480, 390, 300]) {
    await expect.poll(place, { timeout: 30_000, message: 'the picture moves' }).toBeGreaterThan((await place()) + 8);
    await jump(to);
  }
  await expect.poll(place, { timeout: 30_000 }).toBeGreaterThan(308);
  const played = await video().evaluate((element: HTMLVideoElement) => {
    element.pause();
    let seconds = 0;
    for (let i = 0; i < element.played.length; i++) seconds += element.played.end(i) - element.played.start(i);
    return seconds;
  });
  expect(played, 'four stretches of 8 s').toBeGreaterThan(32);
  const seconds = (await counted()) - before;
  // In portions of 5 s; the moment before the first look and at each jump may be missing.
  const counting = publicText(`counted of ${played.toFixed(1)} s played`);
  expect(seconds, counting).toBeLessThanOrEqual(played);
  expect(seconds, counting).toBeGreaterThan(played - 8);
  await page.evaluate(() => {
    window.setInterval = (window as unknown as { tourOwnInterval: typeof window.setInterval }).tourOwnInterval;
  });
  await page.getByRole('button', { name: shell.back, exact: true }).click();
});

test('the live card plays the stream', async () => {
  // The page from the first step still shows the Live banner, but the channel may have ended its
  // stream since (as one did mid-tour, CI 2026-11-24); Lurk then rightly shows it offline. The tour
  // then plays another live channel from its own page, as a person would.
  let live = login;
  const now = await askAgain(() => page.evaluate((name) => window.lurk.twitch.channel(name), login)).catch(() => null);
  if (now && now.stream === null) {
    test.setTimeout(300_000);
    const top = await askAgain(() => page.evaluate(() => window.lurk.twitch.top(8)));
    const other = top.find((stream) => stream.login !== login);
    expect(other, 'another live channel').toBeDefined();
    live = other!.login;
    await openChannel(live);
  }
  await front().getByRole('button', { name: browse.channel.watchNow, exact: true }).click();
  await expect(page.locator('.player-page')).toBeVisible();
  await playing(page, twitch, live, 0);
  await page.getByRole('button', { name: shell.back, exact: true }).click();
});

test('the history lists both, filters and removes', async () => {
  await page.getByRole('navigation').getByRole('button', { name: shell.nav.history, exact: true }).click();
  await expect(front().getByRole('heading', { level: 1, name: shell.pages.history })).toBeVisible();
  await expect(front().getByRole('heading', { level: 2, name: new RegExp(browse.history.today) })).toBeVisible();
  const rows = front().locator('.history-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.locator('.progress-strip')).toHaveCount(1);
  await page.screenshot({ path: path.join(screenshots, '17-verlauf.png') });
  const filter = front().getByRole('searchbox', { name: browse.history.filter });
  await filter.fill('zzzlurktour');
  await expect(front().getByText(browse.history.noMatch.replace('{{filter}}', 'zzzlurktour'))).toBeVisible();
  await filter.fill('');
  await rows.first().hover();
  await rows.first().locator('.history-remove').click();
  await expect(rows).toHaveCount(1);
});

test('"Datenschutz" turns the history off', async () => {
  const [settings] = await Promise.all([
    app.waitForEvent('window'),
    page.evaluate(() => window.lurk.openSettings('privacy')),
  ]);
  const tab = settings.getByRole('tab', { name: settingsText.tabs.privacy });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await settings.getByRole('switch', { name: settingsText.privacy.saveHistory }).click();
  await expect(front().locator('.page-subtitle')).toHaveText(browse.history.off);
  await settings.screenshot({ path: path.join(screenshots, 'settings-privacy.png') });
  await settings.close();
});

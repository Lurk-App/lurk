// Tour, part "raids": Twitch's event channel (Hermes) is played by the tour itself, through
// Playwright's routeWebSocket on the page's own WebSocket – no switch in the app (decision D16).
// Lurk subscribes once the stream plays, asks a refused subscription again, shows a prepared raid
// and drops it on a cancel, follows Twitch's reconnect, replaces a silent connection, goes along
// when the raid starts, and stops without a word when an own filter matches the connection. The
// streams are real (needs network); no real Hermes connection is made. Screenshot in
// tour/out/<platform>/.

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
  type WebSocketRoute,
} from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import deChat from '../locales/de/chat.json' with { type: 'json' };
import enChat from '../locales/en/chat.json' with { type: 'json' };
import type { ChannelRef } from '../src/shared/models';
import {
  filterFailedOnly,
  passToTwitch,
  playFromSearch,
  playing,
  searchableLiveStreams,
  type TwitchNotes,
} from './live';

const screenshots = path.join('tour', 'out', process.platform);
let app: ElectronApplication;
let page: Page;
let dataDir: string;
let twitch: TwitchNotes;
let chat: typeof enChat;
/** The channel the tour watches, and the one it raids. */
let source: ChannelRef;
let target: ChannelRef;

/** One connection of Lurk's to the tour's Hermes: what Lurk sent, and whether Lurk closed it. */
type Connection = { route: WebSocketRoute; sent: string[]; closed: boolean };
const connections: Connection[] = [];

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'lurk-tour-'));
  app = await electron.launch({ args: ['.'], env: { ...process.env, LURK_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await expect(page.getByRole('navigation')).toBeVisible();
  chat = (await page.evaluate(() => document.documentElement.lang)) === 'de' ? deChat : enChat;
  // Muted; "Raids folgen" stays on (the default): the tour goes along with its raid.
  await page.evaluate(() => window.lurk.settings.update({ player: { muted: true } }));
  const [top, next] = await searchableLiveStreams(page, 2);
  source = top!.broadcaster;
  target = next!.broadcaster;
  twitch = await passToTwitch(app);
  // Every Hermes connection the page opens from here on reaches the tour, never Twitch.
  await app.context().routeWebSocket(/^wss:\/\/hermes\.twitch\.tv\//, (route) => {
    const connection: Connection = { route, sent: [], closed: false };
    route.onMessage((message) => connection.sent.push(String(message)));
    route.onClose(() => {
      connection.closed = true;
    });
    connections.push(connection);
  });
  mkdirSync(screenshots, { recursive: true });
});

test.afterEach(() => filterFailedOnly(page, 0));

test.afterAll(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const send = (connection: Connection, frame: unknown) => connection.route.send(JSON.stringify(frame));
const welcome = (keepaliveSec: number) => ({ type: 'welcome', welcome: { keepaliveSec } });
const answer = (result: 'ok' | 'error') => ({ type: 'subscribeResponse', subscribeResponse: { result } });
const raid = (type: string, id: string) => ({
  type: 'notification',
  notification: {
    pubsub: JSON.stringify({
      type,
      raid: {
        id,
        target_id: target.id,
        target_login: target.login,
        target_display_name: target.displayName,
        target_profile_image: target.profileImageURL,
        viewer_count: 1234,
      },
    }),
  },
});
/** The topics Lurk subscribed to on a connection. */
const subscribes = (connection: Connection) =>
  connection.sent
    .map((text) => JSON.parse(text) as { type?: string; subscribe?: { pubsub?: { topic?: string } } })
    .filter((message) => message.type === 'subscribe')
    .map((message) => message.subscribe?.pubsub?.topic);
/** The n-th connection (from 1), once Lurk has opened it. */
async function connection(n: number, timeout = 10_000): Promise<Connection> {
  await expect.poll(() => connections.length, { timeout }).toBeGreaterThanOrEqual(n);
  return connections[n - 1]!;
}

test('once the stream plays, Lurk subscribes to its raids after the welcome', async () => {
  await playFromSearch(page, twitch, source.login);
  const first = await connection(1);
  // Nothing before Twitch's welcome.
  expect(first.sent).toEqual([]);
  send(first, welcome(15));
  await expect.poll(() => subscribes(first)).toEqual([`raid.${source.id}`]);
});

test('a refused subscription is asked again 5 s later, three times at most, and the connection stays', async () => {
  const first = await connection(1);
  send(first, answer('error'));
  await page.waitForTimeout(4_000);
  expect(subscribes(first)).toHaveLength(1);
  await expect.poll(() => subscribes(first).length, { timeout: 5_000 }).toBe(2);
  send(first, answer('error'));
  await expect.poll(() => subscribes(first).length, { timeout: 10_000 }).toBe(3);
  send(first, answer('error'));
  // As the macOS app: no fourth, and no new connection.
  await page.waitForTimeout(7_000);
  expect(subscribes(first)).toHaveLength(3);
  expect(first.closed).toBe(false);
  expect(connections).toHaveLength(1);
});

test("Twitch's reconnect: a new connection at once; there a raid shows its banner until it is cancelled", async () => {
  const first = await connection(1);
  send(first, { type: 'reconnect' });
  const second = await connection(2, 5_000);
  expect(first.closed).toBe(true);
  send(second, welcome(15));
  await expect.poll(() => subscribes(second)).toEqual([`raid.${source.id}`]);
  send(second, answer('ok'));
  send(second, raid('raid_update_v2', 'lurk-tour-1'));
  const title = page.locator('.banner-title', {
    hasText: chat.raidTitle.replace('{{source}}', source.displayName).replace('{{target}}', target.displayName),
  });
  await expect(title).toBeVisible();
  await expect(page.getByRole('button', { name: chat.stay, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: chat.goNow, exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(screenshots, 'player-raid.png') });
  send(second, raid('raid_cancel_v2', 'lurk-tour-1'));
  await expect(title).toHaveCount(0);
});

test('a connection silent for three keepalives is replaced', async () => {
  const second = await connection(2);
  send(second, { type: 'reconnect' });
  const third = await connection(3, 5_000);
  // Twitch's keepalive of 1 s: dead after more than 3 s, seen at the next look (every 10 s), then
  // connected again after 2 s.
  send(third, welcome(1));
  await expect.poll(() => subscribes(third)).toHaveLength(1);
  const fourth = await connection(4, 20_000);
  expect(third.closed).toBe(true);
  // Back to Twitch's usual 15 s.
  send(fourth, welcome(15));
  await expect.poll(() => subscribes(fourth)).toEqual([`raid.${source.id}`]);
});

test('when the raid starts, the player goes along and watches the new channel', async () => {
  const fourth = await connection(4);
  send(fourth, raid('raid_go_v2', 'lurk-tour-2'));
  const panel = page.getByRole('complementary', { name: chat.title });
  await expect(panel.locator('.chat-channel')).toHaveText(`#${target.login.toLowerCase()}`, { timeout: 20_000 });
  await expect.poll(() => fourth.closed).toBe(true);
  await playing(page, twitch, target.login, 2);
  // The new channel's raids, once its stream plays.
  const fifth = await connection(5, 30_000);
  send(fifth, welcome(15));
  await expect.poll(() => subscribes(fifth)).toEqual([`raid.${target.id}`]);
});

test('an own filter that matches the connection stops it silently, counted and logged once', async () => {
  const rule = '||hermes.twitch.tv^';
  const state = () => page.evaluate(() => window.lurk.blocker.state());
  const counted = (await state()).totals.blockedRequests;
  await page.evaluate((text) => window.lurk.blocker.saveFilters(text), rule);
  try {
    // The running connection stays (a filter does not cut it); the next connect asks the blocker.
    const fifth = await connection(5);
    send(fifth, { type: 'reconnect' });
    await expect.poll(() => fifth.closed).toBe(true);
    // No new connection: longer than a look of the watchdog plus the first pause.
    await page.waitForTimeout(13_000);
    expect(connections).toHaveLength(5);
    const after = await state();
    expect(after.totals.blockedRequests).toBe(counted + 1);
    const rows = after.entries.filter(
      (entry) => entry.detail.kind === 'request' && entry.detail.address === 'hermes.twitch.tv/v1',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.rule).toBe(rule);
    // Nothing on screen says so; the stream plays on.
    const video = page.locator('video.stage-video:not(.stage-clip)');
    const before = await video.evaluate((element: HTMLVideoElement) => element.currentTime);
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 10_000 })
      .toBeGreaterThan(before + 1);
  } finally {
    await page.evaluate(() => window.lurk.blocker.saveFilters(''));
  }
});

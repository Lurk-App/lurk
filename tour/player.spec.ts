// Tour, part "player": plays the most watched live Twitch stream, opened through the search like a
// user would, then the next one with the Video settings changed, an offline channel that the search
// finds by its "@name", and picture-in-picture last; watches Lurk's real raid connection (Twitch's
// Hermes) on the way – tour/raids.spec.ts plays Hermes itself. Needs network (as the GitHub runners
// have). Screenshots in tour/out/<platform>/.

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
  type WebSocket,
} from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import deBrowse from '../locales/de/browse.json' with { type: 'json' };
import deChat from '../locales/de/chat.json' with { type: 'json' };
import dePlayer from '../locales/de/player.json' with { type: 'json' };
import deSettings from '../locales/de/settings.json' with { type: 'json' };
import deShell from '../locales/de/shell.json' with { type: 'json' };
import enBrowse from '../locales/en/browse.json' with { type: 'json' };
import enChat from '../locales/en/chat.json' with { type: 'json' };
import enPlayer from '../locales/en/player.json' with { type: 'json' };
import enSettings from '../locales/en/settings.json' with { type: 'json' };
import enShell from '../locales/en/shell.json' with { type: 'json' };
import {
  askAgain,
  channelShown,
  chooseQuality,
  enterPictureInPicture,
  filterFailedOnly,
  front,
  leavePictureInPicture,
  noteTwitch,
  offlineChannel,
  pictureInPicture,
  playFromSearch,
  publicText,
  searchableLiveStreams,
  shown,
  type TourTwitch,
  type TwitchNotes,
} from './live';

const screenshots = path.join('tour', 'out', process.platform);
let app: ElectronApplication;
let page: Page;
let dataDir: string;
let twitch: TwitchNotes;
let player: typeof enPlayer;
let shell: typeof enShell;
let browse: typeof enBrowse;
let chat: typeof enChat;
let settingsText: typeof enSettings;
let login: string;
let loginId: string;
let second: string;
/** Lurk's raid connections to Twitch's Hermes, as Chromium reports them, with their frames. */
type Hermes = { socket: WebSocket; sent: string[]; received: string[] };
const hermes: Hermes[] = [];
const openHermes = () => hermes.filter((connection) => !connection.socket.isClosed());

/**
 * The minute's question about the playing channel, rewritten while set: 'ended' says the stream
 * ended, 'marker' gives the stream a marked title, a category of its own and 123456 viewers.
 */
type Refresh = { login: string; mode: 'ended' | 'marker'; title: string; category: string; rewritten: number };
/**
 * Usher's playlist requests in order: the channel, Twitch's player_type, fast_bread, the video
 * variants of Twitch's answer (audio only has no height), and the address of its audio-only variant
 * (without its query) with how often it was read since.
 */
type Usher = {
  login: string;
  type: string;
  fastBread: string | null;
  variants: { height: number; bandwidth: number }[];
  audio: string | null;
  audioReads: number;
};
/** Every request that left Lurk since the file's start, and the hosts of those that carried a cookie. */
type Sent = { requests: number; withCookie: string[] };
/** The state of the file's one https handler (D19), switched through app.evaluate. */
type TourHttps = { ushers: Usher[]; refresh: Refresh | null };

// One app for all steps: a failing step skips the rest instead of starting a fresh app.
test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'lurk-tour-'));
  app = await electron.launch({ args: ['.'], env: { ...process.env, LURK_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  page.on('websocket', (socket) => {
    if (!socket.url().startsWith('wss://hermes.twitch.tv/')) return;
    const connection: Hermes = { socket, sent: [], received: [] };
    socket.on('framesent', ({ payload }) => connection.sent.push(String(payload)));
    socket.on('framereceived', ({ payload }) => connection.received.push(String(payload)));
    hermes.push(connection);
  });
  await expect(page.getByRole('navigation')).toBeVisible();
  const language = await page.evaluate(() => document.documentElement.lang);
  player = language === 'de' ? dePlayer : enPlayer;
  shell = language === 'de' ? deShell : enShell;
  browse = language === 'de' ? deBrowse : enBrowse;
  chat = language === 'de' ? deChat : enChat;
  settingsText = language === 'de' ? deSettings : enSettings;
  // Mute the tour; the player remembers volume and mute in the tour's own data folder.
  await page.evaluate(() => window.lurk.settings.update({ player: { muted: true } }));
  // The most watched English stream: its chat shows emotes within seconds (the most watched stream
  // overall may chat in a language that uses few).
  const [top, next] = await searchableLiveStreams(page, 2);
  login = top!.broadcaster.login;
  loginId = top!.broadcaster.id;
  second = next!.broadcaster.login;
  // The file's one https handler (D19), everything passed through to Twitch: it notes usher's playlist
  // requests and the reads of their audio-only playlists, and rewrites Twitch's answers to the
  // minute's question about the playing channel while a step switches that on.
  twitch = await noteTwitch(app);
  await app.evaluate(({ session }) => {
    const sent: Sent = { requests: 0, withCookie: [] };
    (globalThis as unknown as { tourSent: Sent }).tourSent = sent;
    // Only watches; the events that can change a request belong to Lurk (src/main/network.ts).
    session.defaultSession.webRequest.onSendHeaders(({ url, requestHeaders }) => {
      sent.requests += 1;
      const cookie = Object.keys(requestHeaders).some((name) => name.toLowerCase() === 'cookie');
      if (cookie) sent.withCookie.push(new URL(url).host);
    });
    const { tourTwitch } = globalThis as unknown as { tourTwitch: TourTwitch };
    const state: TourHttps = { ushers: [], refresh: null };
    (globalThis as unknown as { tourHttps: TourHttps }).tourHttps = state;
    session.defaultSession.protocol.handle('https', async (request) => {
      const url = new URL(request.url);
      tourTwitch.asked(request.url);
      const usher: Usher | null =
        url.host === 'usher.ttvnw.net'
          ? {
              login: /\/hls\/([^/]+)\.m3u8$/.exec(url.pathname)?.[1] ?? '',
              type: /"player_type":"(\w+)"/.exec(url.searchParams.get('token') ?? '')?.[1] ?? '',
              fastBread: url.searchParams.get('fast_bread'),
              variants: [],
              audio: null,
              audioReads: 0,
            }
          : null;
      if (usher) state.ushers.push(usher);
      const address = `${url.origin}${url.pathname}`;
      for (const noted of state.ushers) if (noted.audio === address) noted.audioReads += 1;
      const response = await tourTwitch.fetch(request);
      if (usher && response.ok) {
        const lines = (await response.clone().text()).split('\n').map((line) => line.trim());
        usher.variants = lines
          .filter((line) => line.startsWith('#EXT-X-STREAM-INF:'))
          .map((line) => ({
            height: Number(/RESOLUTION=\d+x(\d+)/.exec(line)?.[1] ?? 0),
            bandwidth: Number(/[:,]BANDWIDTH=(\d+)/.exec(line)?.[1] ?? 0),
          }))
          .filter((variant) => variant.height > 0);
        // Twitch's audio-only variant: the address on the line after its stream info.
        const audio = lines.findIndex((line) => line.startsWith('#EXT-X-STREAM-INF:') && line.includes('"audio_only"'));
        const audioUrl = audio >= 0 ? lines[audio + 1] : undefined;
        if (audioUrl) {
          const parsed = new URL(audioUrl, request.url);
          usher.audio = `${parsed.origin}${parsed.pathname}`;
        }
      }
      const refresh = state.refresh;
      if (!refresh || url.host !== 'gql.twitch.tv' || !response.ok) return response;
      type Stream = { title?: string; viewersCount?: number; previewImageURL?: string; game?: unknown };
      type User = { login?: string; stream?: Stream | null };
      const body = (await response
        .clone()
        .json()
        .catch(() => null)) as { data?: { user?: User & { lastBroadcast?: unknown } } } | null;
      const user = body?.data?.user;
      // Only the player's question about a channel asks for the stream's preview and the last broadcast,
      // not the search's for the same channel.
      if (user?.login !== refresh.login || !user.stream?.previewImageURL || !('lastBroadcast' in user)) return response;
      if (refresh.mode === 'ended') user.stream = null;
      else {
        user.stream.title = refresh.title;
        // Six digits, as many as the info strip keeps room for: the channel Twitch has on may have fewer.
        user.stream.viewersCount = 123_456;
        user.stream.game = { id: '0', name: refresh.category, displayName: refresh.category };
      }
      refresh.rewritten += 1;
      return new Response(JSON.stringify(body), {
        status: response.status,
        headers: { 'Content-Type': 'application/json' },
      });
    });
  });
  mkdirSync(screenshots, { recursive: true });
});

test.afterEach(() => filterFailedOnly(page, 0));

test.afterAll(async () => {
  if (app) {
    // A picture-in-picture window a failed step left open.
    if (page) await leavePictureInPicture(page);
    // On macOS, Electron does not close a window until its fullscreen animation has ended. If macOS
    // never answers, close() waits forever, and the window stays on screen over the next tour's
    // (seen on GitHub's Intel Mac, CI 2026-12-08). So leave fullscreen first, as Electron's own
    // tests do, and end the app if it has not closed after 15 seconds.
    await app
      .evaluate(({ BrowserWindow }) =>
        Promise.all(
          BrowserWindow.getAllWindows()
            .filter((window) => window.isFullScreen())
            .map(
              (window) =>
                new Promise<void>((resolve) => {
                  const timer = setTimeout(resolve, 10_000);
                  window.once('leave-full-screen', () => {
                    clearTimeout(timer);
                    resolve();
                  });
                  window.setFullScreen(false);
                }),
            ),
        ),
      )
      .catch(() => undefined);
    const closed = await Promise.race([
      app.close().then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 15_000)),
    ]);
    if (!closed) app.process().kill('SIGKILL');
  }
  rmSync(dataDir, { recursive: true, force: true });
});

// The stream's video, never a clip that may play over it during ads.
const video = () => page.locator('video.stage-video:not(.stage-clip)');
/** Usher's playlist requests since beforeAll, as the https handler noted them. */
const ushers = () =>
  app.evaluate(() => (globalThis as unknown as { tourHttps: TourHttps }).tourHttps.ushers) as Promise<Usher[]>;

test('a live channel from the search opens the player and plays', async () => {
  await playFromSearch(page, twitch, login);
  await expect(page.getByRole('region', { name: player.player })).toBeVisible();
  // The picture runs: the playhead moves.
  await expect
    .poll(() => video().evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 60_000 })
    .toBeGreaterThan(2);
  await expect(page.locator('.info-strip')).toContainText(shell.search.viewers.split(' ')[1]!);
  // The player names the window: the channel, as Twitch writes it.
  const name = (await page.locator('.info-strip .link').first().textContent())!.trim();
  await expect.poll(() => page.title()).toBe(name);
  // Low latency is on by default, as on macOS: the player's own session ("embed" while the blocker
  // is on) asks usher for fast_bread=true.
  const own = (await ushers()).filter((usher) => usher.login === login && usher.type === 'embed');
  expect(own.length, "usher requests of the channel's own session").toBeGreaterThan(0);
  expect([...new Set(own.map((usher) => usher.fastBread))]).toEqual(['true']);
  // Raids, as the macOS app's self-test "Raid-Ereignisse": once the stream plays, Lurk subscribes to
  // the channel's raids, and Twitch confirms it.
  await expect
    .poll(
      () =>
        openHermes().some(
          ({ sent, received }) =>
            sent.some((frame) => frame.includes(`"topic":"raid.${loginId}"`)) &&
            received.some((frame) => frame.includes('"subscribeResponse"') && frame.includes('"result":"ok"')),
        ),
      { timeout: 20_000 },
    )
    .toBe(true);
});

test('the chat connects, shows messages and emotes as images', async () => {
  const panel = page.getByRole('complementary', { name: chat.title });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('img', { name: chat.connected })).toBeVisible({ timeout: 20_000 });
  // A busy chat shows messages at once and emotes soon; each is an image with its name. A chat without any for
  // a minute (a tournament's, CI 2026-11-24), or in which nobody writes for half a minute (CI 2026-12-31), says
  // nothing about Lurk: the tour then watches the second channel's, which has to show both.
  test.setTimeout(240_000);
  const row = panel.locator('.chat-row').first();
  const emote = panel.locator('img.chat-emote:not(.is-hidden), canvas.chat-emote').first();
  const shown = await row
    .waitFor({ timeout: 30_000 })
    .then(() => emote.waitFor({ timeout: 60_000 }))
    .then(() => true)
    .catch(() => false);
  if (!shown) {
    await playFromSearch(page, twitch, second);
    await expect(panel.getByRole('img', { name: chat.connected })).toBeVisible({ timeout: 20_000 });
  }
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(emote).toBeVisible({ timeout: 60_000 });
  await expect(panel.getByText(chat.readOnly)).toBeVisible();
});

test('the chat toggle hides and shows the panel', async () => {
  const stage = page.getByRole('region', { name: player.player });
  // The label says what a click does ("Chat ausblenden" / "Chat einblenden").
  const hide = page.getByRole('button', { name: chat.hide.split(' (')[0] });
  const show = page.getByRole('button', { name: chat.show.split(' (')[0] });
  await stage.hover();
  await expect(hide).toHaveClass(/is-on/);
  await hide.click();
  await expect(page.getByRole('complementary', { name: chat.title })).toHaveCount(0);
  await stage.hover();
  await show.click();
  await expect(page.getByRole('complementary', { name: chat.title })).toBeVisible();
});

test('the Wiedergabe tab: the Video section, and third-party emotes', async () => {
  const [settings] = await Promise.all([
    app.waitForEvent('window'),
    page.evaluate(() => window.lurk.openSettings('playback')),
  ]);
  await expect(settings.getByRole('tab', { name: settingsText.tabs.playback })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  // "Video" comes first, as on macOS (where only "Anbieter" stands before it).
  const text = settingsText.playback;
  await expect(settings.getByRole('tabpanel').getByRole('heading', { level: 2 }).first()).toHaveText(text.videoSection);
  // "Bevorzugte Qualität": the label, then a button with the choice that opens a system menu.
  const picker = settings.getByRole('button', { name: `${text.qualityLabel}: ${text.quality.auto}`, exact: true });
  await expect(picker).toHaveText(text.quality.auto);
  await expect(picker).toHaveAttribute('aria-haspopup', 'menu');
  await expect(settings.locator('label', { hasText: text.qualityLabel })).toHaveAttribute(
    'for',
    (await picker.getAttribute('id'))!,
  );
  // The system menu: the tour picks "480p" (Playwright cannot click it) and keeps what it listed.
  // Only the picker's menu is answered; the app menu, rebuilt on a settings change meanwhile, passes.
  await app.evaluate(({ Menu }, label) => {
    const original = Menu.buildFromTemplate;
    Menu.buildFromTemplate = ((template: Electron.MenuItemConstructorOptions[]) => {
      if (!template.some((entry) => entry.label === label)) return original(template);
      Menu.buildFromTemplate = original;
      (globalThis as unknown as { tourMenu: unknown }).tourMenu = template.map((entry) => ({
        label: entry.label,
        checked: entry.checked === true,
      }));
      return {
        popup: (options: Electron.PopupOptions = {}) => {
          (template.find((entry) => entry.label === label)?.click as (() => void) | undefined)?.();
          options.callback?.();
        },
      } as unknown as Electron.Menu;
    }) as typeof Menu.buildFromTemplate;
  }, '480p');
  await picker.click();
  await expect.poll(() => page.evaluate(async () => (await window.lurk.settings.get()).player.quality)).toBe('480');
  // Every choice of the macOS app, in its order, the chosen one checked.
  expect(await app.evaluate(() => (globalThis as unknown as { tourMenu: unknown }).tourMenu)).toEqual(
    [text.quality.auto, text.quality.source, '1080p', '720p', '480p', '360p', '160p', text.quality.audio].map(
      (label, index) => ({ label, checked: index === 0 }),
    ),
  );
  await expect(settings.getByRole('button', { name: `${text.qualityLabel}: 480p`, exact: true })).toHaveText('480p');
  // "Niedrige Latenz bei Live-Streams": on, as on macOS, with the first sentence of its caption.
  const latency = settings.getByRole('switch', { name: text.lowLatency });
  await expect(latency).toBeChecked();
  await expect(latency).toHaveAccessibleDescription(text.lowLatencyNote);
  await latency.click();
  await expect.poll(() => page.evaluate(async () => (await window.lurk.settings.get()).player.lowLatency)).toBe(false);
  const emotes = settings.getByRole('switch', { name: settingsText.playback.thirdPartyEmotes });
  await expect(emotes).toBeChecked();
  await emotes.click();
  await expect
    .poll(() => page.evaluate(async () => (await window.lurk.settings.get()).player.thirdPartyEmotes))
    .toBe(false);
  await emotes.click();
  await settings.waitForTimeout(300);
  await settings.screenshot({ path: path.join(screenshots, 'settings-playback.png') });
  await settings.close();
});

test('a stream started now plays the preferred quality, its own session without low latency', async () => {
  // The other of the two channels: a new session reads the settings (a running one keeps its own).
  const playing = ((await page.locator('.chat-channel').textContent()) ?? '').trim().replace(/^#/, '');
  const next = playing === second ? login : second;
  const before = (await ushers()).length;
  await playFromSearch(page, twitch, next);
  // As on macOS, only the player's own session follows the switch ("embed" while the blocker is on);
  // its second source ("popout") still asks for low latency.
  await expect
    .poll(
      async () => {
        const asked = (await ushers()).slice(before).filter((usher) => usher.login === next);
        return [...new Set(asked.map((usher) => `${usher.type} fast_bread=${usher.fastBread}`))].sort();
      },
      { timeout: 20_000 },
    )
    .toEqual(['embed fast_bread=false', 'popout fast_bread=true']);
  // 480p from the first picture, as macOS picks it from the session's variants: the highest
  // bandwidth up to 480p, else the smallest. The bar names that level, no "Automatisch", and the
  // picture has its height.
  const stage = page.getByRole('region', { name: player.player });
  await stage.hover();
  const quality = page.getByTitle(player.quality);
  // The bar shows once the stream's levels are known, so Twitch's answer has been read by then (the
  // handler notes it before passing it on).
  await expect(quality).toHaveText(/^\d{3,4}p/);
  await expect(quality).not.toContainText(player.auto);
  const variants = (await ushers())
    .slice(before)
    .find((usher) => usher.login === next && usher.type === 'embed')!.variants;
  const widest = (list: typeof variants) =>
    list.reduce<(typeof variants)[number] | null>(
      (best, entry) => (!best || entry.bandwidth > best.bandwidth ? entry : best),
      null,
    );
  const smallest = variants.reduce<(typeof variants)[number] | null>(
    (best, entry) => (!best || entry.bandwidth < best.bandwidth ? entry : best),
    null,
  );
  const expected = (widest(variants.filter((entry) => entry.height <= 480)) ?? smallest)?.height;
  expect(expected, "the variants of the channel's session").toBeGreaterThan(0);
  expect(Number(/(\d{3,4})p/.exec((await quality.textContent()) ?? '')?.[1])).toBe(expected);
  await expect
    .poll(() => video().evaluate((element: HTMLVideoElement) => element.videoHeight), { timeout: 20_000 })
    .toBe(expected);
  // Back to the defaults for the steps after this one: the settings, and "Automatisch" from the bar's
  // own menu for the stream that plays (it keeps the quality it started with).
  await page.evaluate(() => window.lurk.settings.update({ player: { quality: 'auto', lowLatency: true } }));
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
  }, player.auto);
  await stage.hover();
  await quality.click();
  await expect(quality).toContainText(player.auto);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
});

/** The stream's picture, time and decoded media, as the video element reports them. */
const media = () =>
  video().evaluate((element: HTMLVideoElement) => ({
    width: element.videoWidth,
    height: element.videoHeight,
    time: element.currentTime,
    frames: element.getVideoPlaybackQuality().totalVideoFrames,
    audioBytes:
      (element as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount ?? -1,
  }));

/**
 * The newest session of `who` that the player itself opened ("embed" while the blocker is on) since
 * the usher request at `from`, as the https handler noted it.
 */
const ownSession = async (who: string, from = 0) =>
  (await ushers())
    .slice(from)
    .filter((usher) => usher.login === who && usher.type === 'embed')
    .at(-1);

/**
 * "Nur Audio" plays: the bar says so, the session's audio-only playlist (usher's audio_only variant)
 * is read again and again, the time moves and sound is decoded – and no picture, not a single frame
 * since it was attached.
 */
async function expectAudioOnly(who: string, from = 0): Promise<void> {
  const quality = page.getByTitle(player.quality);
  await page.getByRole('region', { name: player.player }).hover();
  await expect(quality).toHaveText(player.audioOnly);
  const session = await ownSession(who, from);
  expect(session?.audio, "the audio-only variant of the channel's session").toBeTruthy();
  const reads = session!.audioReads;
  await expect
    .poll(async () => (await ownSession(who, from))?.audioReads ?? 0, {
      timeout: 20_000,
      message: 'reads of the audio-only playlist',
    })
    .toBeGreaterThan(reads + 1);
  const start = await media();
  await expect.poll(async () => (await media()).time, { timeout: 20_000 }).toBeGreaterThan(start.time + 2);
  const now = await media();
  expect(now.audioBytes, 'decoded sound').toBeGreaterThan(Math.max(start.audioBytes, 0));
  expect({ width: now.width, height: now.height, frames: now.frames }).toEqual({ width: 0, height: 0, frames: 0 });
}

test('"Nur Audio" from the bar plays the audio-only playlist without a picture, also after the shield', async () => {
  const who = ((await page.locator('.chat-channel').textContent()) ?? '').trim().replace(/^#/, '');
  // As the macOS app's picker: "Automatisch", the video variants as the master lists them (by
  // bandwidth), "Nur Audio" last.
  const listed = await chooseQuality(app, page, player.audioOnly);
  expect(listed[0]).toBe(player.auto);
  expect(listed.at(-1)).toBe(player.audioOnly);
  const levels = listed.slice(1, -1);
  expect(levels.length, "the stream's video levels").toBeGreaterThan(0);
  for (const level of levels) expect(level).toMatch(/^\d{3,4}p/);
  const heights = levels.map((level) => Number(/^(\d{3,4})p/.exec(level)?.[1]));
  expect(heights, 'the video levels, tallest first').toEqual([...heights].sort((a, b) => b - a));
  await expectAudioOnly(who);
  // The stage stays dark under the bar and the controls, as AVKit shows sound alone on macOS.
  await page.getByRole('region', { name: player.player }).hover();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(screenshots, 'player-audio-only.png') });
  // The shield's switch plays the stream again from its session, off and on: sound alone still.
  const source = () => video().evaluate((element: HTMLVideoElement) => element.currentSrc);
  await page.getByRole('region', { name: player.player }).hover();
  await page.getByRole('button', { name: player.blocker.name, exact: true }).click();
  const popover = page.getByRole('dialog', { name: player.blocker.name });
  const shield = popover.getByRole('switch', { name: player.blocker.name });
  for (const detail of [player.blocker.offDetail, player.blocker.onDetail]) {
    const before = await source();
    await shield.click();
    await expect(popover).toContainText(detail);
    await expect.poll(source, { timeout: 30_000 }).not.toBe(before);
  }
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();
  await expectAudioOnly(who);
  // "Automatisch" from the bar: the picture again, from the master.
  await chooseQuality(app, page, player.auto);
  await expect(page.getByTitle(player.quality)).toContainText(player.auto);
  await expect.poll(async () => (await media()).height, { timeout: 30_000 }).toBeGreaterThan(0);
});

test('with "Nur Audio" preferred, a stream starts with sound alone; a level brings the picture back', async () => {
  await page.evaluate(() => window.lurk.settings.update({ player: { quality: 'audio' } }));
  // The other of the two channels: a new session reads the settings (a running one keeps its own).
  const playing = ((await page.locator('.chat-channel').textContent()) ?? '').trim().replace(/^#/, '');
  const next = playing === second ? login : second;
  const before = (await ushers()).length;
  await playFromSearch(page, twitch, next);
  await expectAudioOnly(next, before);
  // A level from the bar brings the picture back in that very variant: the smallest, the last video
  // level ("Nur Audio" again changes nothing and answers with the menu).
  const smallest = (await chooseQuality(app, page, player.audioOnly)).slice(1, -1).at(-1) ?? '';
  const height = Number(/^(\d{3,4})p/.exec(smallest)?.[1]);
  expect(height, 'the height in the smallest level').toBeGreaterThan(0);
  await chooseQuality(app, page, smallest);
  await expect(page.getByTitle(player.quality)).toHaveText(smallest);
  await expect.poll(async () => (await media()).height, { timeout: 30_000 }).toBe(height);
  // Back to the defaults for the steps after this one: the setting, and "Automatisch" from the bar
  // for the stream that plays (it keeps the quality it started with).
  await page.evaluate(() => window.lurk.settings.update({ player: { quality: 'auto' } }));
  await chooseQuality(app, page, player.auto);
  await expect(page.getByTitle(player.quality)).toContainText(player.auto);
  await expect.poll(async () => (await media()).height, { timeout: 30_000 }).toBeGreaterThan(0);
});

test('the bar shows quality and hides after a while', async () => {
  const stage = page.getByRole('region', { name: player.player });
  await stage.hover();
  // The button's name is what it shows ("Automatisch · 1080p60"); its tooltip says what it does.
  const quality = page.getByTitle(player.quality);
  await expect(quality).toBeVisible();
  await expect(quality).toContainText(player.auto);
  await expect(quality).toHaveAttribute('aria-haspopup', 'menu');
  // Twitch's own variant names: "1080p60", "720p60", "480p" (30 fps carries no number) …
  await expect(quality).toContainText(/\d{3,4}p|audio|Audio/);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(screenshots, 'player-dark.png') });
  // Keyboard focus keeps it open (the next step). The chat toggle clicked earlier may still have the
  // focus once the settings window hands it back (seen locally, 2026-11-24).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(5, 5);
  await expect(page.locator('.control-bar')).not.toHaveClass(/is-visible/, { timeout: 5_000 });
  // Hidden, the bar is out of the Tab order.
  await expect(quality).toBeHidden();
});

/** Whether `locator`'s element has the page's focus (a video also while one of its own controls has it). */
const hasFocus = (locator: ReturnType<Page['locator']>) =>
  locator.evaluate((element) => document.activeElement === element);
/** Whether the page's focus is in the player's stage – the picture, its own controls or the bar. */
const focusInStage = () =>
  page.evaluate(() => document.querySelector('.stage')?.contains(document.activeElement) === true);
/**
 * Tab as real input from the main process, as a person presses it: the main process passes it on
 * from the video's own controls, which keep their keys from the page. Playwright's keys do not pass it.
 */
const realTab = async () => {
  const mainWindow = await app.browserWindow(page);
  await mainWindow.evaluate((browserWindow) => {
    browserWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    browserWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
  });
};

test("by keyboard: the picture has a name and a ring, Tab reaches the bar through the video's own controls", async () => {
  const bar = page.locator('.control-bar');
  const quality = page.getByTitle(player.quality);
  const name = ((await page.locator('.info-strip .link').first().textContent()) ?? '').trim();
  // The picture's name for screen readers (the macOS app's AVPlayerView gets one from the system).
  await expect(video()).toHaveAccessibleName(player.streamLabel.replace('{{name}}', name));
  await expect(bar).not.toHaveClass(/is-visible/);
  // A key first, so the focus counts as the keyboard's, as Tab into the stage would bring it.
  await page.keyboard.press('Shift');
  await video().focus();
  // The focus ring inside the picture's edge: the stage clips anything outside it.
  expect(
    await video().evaluate((element) => {
      const style = getComputedStyle(element);
      return { visible: element.matches(':focus-visible'), style: style.outlineStyle, offset: style.outlineOffset };
    }),
  ).toEqual({ visible: true, style: 'solid', offset: '-2px' });
  // Focus on the stage shows the bar; keyboard focus in the picture keeps it open past its 2.5 s, as
  // the video's own controls stay while they have it.
  await expect(bar).toHaveClass(/is-visible/);
  await page.waitForTimeout(3_000);
  await expect(bar).toHaveClass(/is-visible/);
  await page.screenshot({ path: path.join(screenshots, 'player-keyboard.png') });
  // Tab goes through the video's own controls – their keys never reach the page, so nothing but the
  // focus keeps the bar open meanwhile – and then to the bar's first control.
  await page.keyboard.press('Tab');
  expect(await hasFocus(video()), 'Tab from the video into its own controls').toBe(true);
  await page.waitForTimeout(3_000);
  await expect(bar).toHaveClass(/is-visible/);
  let presses = 1;
  while (presses < 15 && !(await hasFocus(quality))) {
    await page.keyboard.press('Tab');
    presses += 1;
    // Straight on to the bar: Tab that passed a hidden bar, left the stage and came round the
    // window into it again would reach the bar all the same.
    expect(await focusInStage(), publicText(`the focus in the stage after Tab ${presses}`)).toBe(true);
  }
  test
    .info()
    .annotations.push({ type: "Tab presses from the video to the bar's first control", description: `${presses}` });
  await expect(quality).toBeFocused();
  expect(presses, 'Tab presses through the video and its own controls').toBeGreaterThan(1);
  // Keyboard focus in the bar keeps it open.
  await page.waitForTimeout(3_000);
  await expect(bar).toHaveClass(/is-visible/);
  await expect(quality).toBeFocused();
  // Focus leaving the stage lets it hide again.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(bar).not.toHaveClass(/is-visible/, { timeout: 5_000 });
  // So does a mouse click in the picture after keyboard focus on the bar: the mouse's 2.5 s again.
  await page.getByRole('region', { name: player.player }).hover();
  await page.keyboard.press('Shift');
  await quality.focus();
  expect(await quality.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
  await page.waitForTimeout(3_000);
  await expect(bar).toHaveClass(/is-visible/);
  const box = (await video().boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 3);
  expect(await hasFocus(video()), 'the click focuses the video').toBe(true);
  await expect(bar).not.toHaveClass(/is-visible/, { timeout: 4_000 });
  // A mouse click into the video's own controls – its play button, bottom left (Chromium draws them
  // alike on every system): the stream pauses, the focus is in them, and the page sees nothing but
  // that focus. The bar hides as for the mouse; then Tab there, as real input, keeps it open, and Tab
  // reaches it from those controls.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(600);
  await page.mouse.click(box.x + 24, box.y + box.height - 49);
  const inOwnControls = () =>
    video().evaluate((element: HTMLVideoElement) => document.activeElement === element && !element.matches(':focus'));
  expect(await inOwnControls(), "the click's focus in the video's own controls").toBe(true);
  expect(await video().evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
  await page.mouse.move(5, 5);
  await expect(bar).not.toHaveClass(/is-visible/, { timeout: 5_000 });
  // Paused, Chromium keeps its controls and their focus.
  expect(await inOwnControls(), "the focus still in the video's own controls").toBe(true);
  let tabs = 0;
  while (tabs < 15 && !(await hasFocus(quality))) {
    await realTab();
    tabs += 1;
    // Every Tab stays in the stage: one that left it and came round the window into it again – as a
    // key the page hears, which keeps the bar open by itself – would pass without the main
    // process's Tab.
    expect(await focusInStage(), publicText(`the focus in the stage after real Tab ${tabs}`)).toBe(true);
  }
  test
    .info()
    .annotations.push({ type: "real Tab presses from the video's play button to the bar", description: `${tabs}` });
  await expect(quality).toBeFocused();
  await expect(bar).toHaveClass(/is-visible/);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(bar).not.toHaveClass(/is-visible/, { timeout: 5_000 });
  // The same click again: it plays. Playing, Chromium hides its controls 3 s after the mouse stops and
  // takes their focus to the page's body; Tab then goes on from the video, and the bar shows for it.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(600);
  await page.mouse.click(box.x + 24, box.y + box.height - 49);
  expect(await inOwnControls(), "the click's focus in the video's own controls").toBe(true);
  expect(await video().evaluate((element: HTMLVideoElement) => element.paused)).toBe(false);
  await page.mouse.move(5, 5);
  await expect(bar).not.toHaveClass(/is-visible/, { timeout: 5_000 });
  await expect
    .poll(() => page.evaluate(() => document.activeElement === document.body), {
      message: "Chromium's hidden controls give the focus to the page's body",
      timeout: 10_000,
    })
    .toBe(true);
  await realTab();
  await expect(quality).toBeFocused();
  await expect(bar).toHaveClass(/is-visible/);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(bar).not.toHaveClass(/is-visible/, { timeout: 5_000 });
});

test('keyboard focus on the stream stays on it while it is attached anew', async () => {
  // "Nur Audio" from the bar's menu – a system menu the tour answers – plays the stream anew from
  // its audio-only playlist. The click comes from a script, so the focus stays on the video meanwhile.
  await app.evaluate(
    ({ Menu }, { label, auto }) => {
      const original = Menu.buildFromTemplate;
      Menu.buildFromTemplate = ((template: Electron.MenuItemConstructorOptions[]) => {
        if (template[0]?.label !== auto) return original(template);
        Menu.buildFromTemplate = original;
        return {
          popup: (options: Electron.PopupOptions = {}) => {
            (template.find((entry) => entry.label === label)?.click as (() => void) | undefined)?.();
            options.callback?.();
          },
        } as unknown as Electron.Menu;
      }) as typeof Menu.buildFromTemplate;
    },
    { label: player.audioOnly, auto: player.auto },
  );
  const source = () => video().evaluate((element: HTMLVideoElement) => element.currentSrc);
  const before = await source();
  await page.keyboard.press('Shift');
  type Reattach = { moves: string[]; hidden: boolean; stop: () => void };
  await page.evaluate((title) => {
    document.querySelector<HTMLButtonElement>(`.control-bar [title="${title}"]`)!.click();
    const stream = document.querySelector<HTMLVideoElement>('video.stage-video:not(.stage-clip)')!;
    stream.focus();
    // From now on: every focus move in the stage, and whether the stream was hidden meanwhile.
    const stage = document.querySelector('.stage')!;
    const noted: Reattach = { moves: [], hidden: false, stop: () => undefined };
    const note = (event: Event) => noted.moves.push(`${event.type} ${(event.target as Element).className}`);
    const observer = new MutationObserver(() => {
      if (!stream.classList.contains('is-visible')) noted.hidden = true;
    });
    observer.observe(stream, { attributes: true, attributeFilter: ['class'] });
    stage.addEventListener('focusin', note);
    stage.addEventListener('focusout', note);
    noted.stop = () => {
      observer.disconnect();
      stage.removeEventListener('focusin', note);
      stage.removeEventListener('focusout', note);
    };
    (window as unknown as { tourReattach: Reattach }).tourReattach = noted;
  }, player.quality);
  await expect.poll(source, { timeout: 30_000 }).not.toBe(before);
  // Hidden while it is attached anew, then shown and playing: the focus on it throughout, without a
  // move (Chromium keeps it; Lurk moves it to the stage only where the stream cannot have it).
  await expect(video()).toHaveClass(/is-visible/, { timeout: 30_000 });
  const start = await video().evaluate((element: HTMLVideoElement) => element.currentTime);
  await expect
    .poll(() => video().evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 20_000 })
    .toBeGreaterThan(start + 1);
  expect(
    await page.evaluate(() => {
      const noted = (window as unknown as { tourReattach: Reattach }).tourReattach;
      noted.stop();
      return { moves: noted.moves, hidden: noted.hidden };
    }),
    'the stream hidden while it was attached anew, and no focus move in the stage meanwhile',
  ).toEqual({ moves: [], hidden: true });
  expect(await hasFocus(video()), 'the stream has the focus after it was attached anew').toBe(true);
  expect(await video().evaluate((element) => element.matches(':focus-visible'))).toBe(true);
  // Back to "Automatisch" for the steps after this one.
  await chooseQuality(app, page, player.auto);
  await expect(page.getByTitle(player.quality)).toContainText(player.auto);
  await expect.poll(async () => (await media()).height, { timeout: 30_000 }).toBeGreaterThan(0);
});

test('fullscreen shows the cinema layout, Escape leaves it', async () => {
  const stage = page.getByRole('region', { name: player.player });
  const name = ((await page.locator('.info-strip .link').first().textContent()) ?? '').trim();
  await stage.hover();
  await page.locator('.control-bar .bar-icon').last().click();
  await expect(page.locator('.window')).toHaveClass(/is-cinema/, { timeout: 10_000 });
  await expect(page.locator('.info-strip')).toHaveCount(0);
  await expect(page.getByRole('navigation')).toHaveCount(0);
  // The channel badge top left while the bar shows: the channel with its live ring; the chat stays.
  await stage.hover();
  await expect(page.locator('.channel-badge-name')).toHaveText(name);
  await expect(page.locator('.channel-badge .avatar')).toHaveClass(/avatar-live/);
  await expect(page.getByRole('complementary', { name: chat.title })).toBeVisible();
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape');
  await expect(page.locator('.window')).not.toHaveClass(/is-cinema/, { timeout: 10_000 });
  await expect(page.locator('.info-strip')).toBeVisible();
  // By keyboard: the bar's button with Return, and Escape from the video's own controls, whose keys
  // Chromium keeps from the page – the main process passes Escape on. Sent as real input from the
  // main process: Playwright's keys do not pass it.
  await stage.hover();
  await page.keyboard.press('Shift');
  await page.locator('.control-bar .bar-icon').last().focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.window')).toHaveClass(/is-cinema/, { timeout: 10_000 });
  await page.waitForTimeout(800);
  await page.keyboard.press('Shift');
  await video().focus();
  await page.keyboard.press('Tab');
  expect(
    await video().evaluate((element) => document.activeElement === element && !element.matches(':focus')),
    "focus in the video's own controls",
  ).toBe(true);
  const mainWindow = await app.browserWindow(page);
  await mainWindow.evaluate((browserWindow) => {
    browserWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    browserWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  });
  await expect(page.locator('.window')).not.toHaveClass(/is-cinema/, { timeout: 10_000 });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
});

// The minute's question about the playing channel (as the macOS app: a minute after the start, then a
// minute after each answer). The file's one https handler (D19) rewrites Twitch's answers to it while
// the first of the two steps switches that on, until the second switches it off. Each step waits for
// the next answer, under 80 s, within the file's 120 s per test; when Twitch fails that question, Lurk
// rightly changes nothing and the step fails (run the tour again).

/** Sets the handler's refresh switch; answers how many answers it has rewritten since. */
const refreshSwitch = (changes: Partial<Refresh>) =>
  app.evaluate((_electron, changes) => {
    const state = (globalThis as unknown as { tourHttps: TourHttps }).tourHttps.refresh!;
    Object.assign(state, changes);
    return state.rewritten;
  }, changes);

test('a minute on, an answer that the stream ended leaves the chat and the bar', async () => {
  const strip = page.locator('.info-strip');
  const name = ((await strip.locator('.link').first().textContent()) ?? '').trim();
  const who = ((await page.locator('.chat-channel').textContent()) ?? '').trim().replace(/^#/, '');
  await expect(strip.locator('.avatar')).toHaveClass(/avatar-live/);
  await app.evaluate((_electron, login) => {
    (globalThis as unknown as { tourHttps: TourHttps }).tourHttps.refresh = {
      login,
      mode: 'ended',
      title: '',
      category: '',
      rewritten: 0,
    };
  }, who);
  // The info strip follows the answer: no ring, no viewers, the channel's name as the title.
  await expect(strip.locator('.avatar')).not.toHaveClass(/avatar-live/, { timeout: 80_000 });
  await expect(strip.locator('.info-details')).toHaveCount(0);
  await expect(page.locator('.info-title')).toHaveText(name);
  // As the macOS app, the picture plays on until it ends: no new session (it would ask about the
  // channel at once, and show it offline), no failure; the chat and the bar's chat button stay.
  await page.waitForTimeout(3_000);
  expect(await refreshSwitch({})).toBe(1);
  const before = await video().evaluate((element: HTMLVideoElement) => element.currentTime);
  await expect
    .poll(() => video().evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 10_000 })
    .toBeGreaterThan(before + 1);
  await expect(page.getByRole('heading', { name: player.offline.replace('{{name}}', name), exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole('button', { name: player.retry, exact: true })).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: chat.title })).toBeVisible();
  await page.mouse.move(5, 5);
  await page.getByRole('region', { name: player.player }).hover();
  await expect(page.getByRole('button', { name: chat.hide.split(' (')[0] })).toBeVisible();
  // Raids stay watched (decision D2): a raid ends the stream, and its start must still arrive.
  await expect.poll(() => openHermes().length).toBe(1);
});

/** As long as real ones get: whether the strip has room for everything must not hang on what is on at Twitch. */
const longCategory = 'A made-up category with a long name';

/**
 * The strip under the picture for GitHub's public log: its own size, and nothing it says. No width of the line or of a
 * text in it, not even the number's: where that is cut for the channel's name, it would tell how wide the name is.
 */
const stripSizes = () =>
  page.evaluate(() => {
    const [strip, number] = ['strip', 'number'].map((name) => document.querySelector(`.info-${name}`));
    if (!strip) return `no strip in a window of ${window.innerWidth} px`;
    const drawn = number?.checkVisibility({ visibilityProperty: true }) ? 'drawn' : 'not drawn';
    const viewers = number
      ? `the number ${number.scrollWidth > number.clientWidth ? 'cut' : 'whole'}, ${drawn}`
      : 'no number';
    return `window ${window.innerWidth} px, strip ${strip.clientWidth} px, ${viewers}`;
  });

test('the next minute brings the stream back with its new title, without a new session', async () => {
  const strip = page.locator('.info-strip');
  const marker = `Lurk tour ${Date.now()}`;
  await refreshSwitch({ mode: 'marker', title: marker, category: longCategory, rewritten: 0 });
  try {
    await expect(page.locator('.info-title')).toHaveText(marker, { timeout: 80_000 });
    // The ring and the viewers are back with the stream.
    await expect(strip.locator('.avatar')).toHaveClass(/avatar-live/);
    await expect(strip.locator('.info-details'))
      .toBeVisible()
      .catch(async (cause: unknown) => {
        throw new Error(publicText(await stripSizes()), { cause });
      });
    // The same session plays on: no second question about the channel, the picture runs, no failure.
    await page.waitForTimeout(3_000);
    expect(await refreshSwitch({})).toBe(1);
    const before = await video().evaluate((element: HTMLVideoElement) => element.currentTime);
    await expect
      .poll(() => video().evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 10_000 })
      .toBeGreaterThan(before + 1);
    await expect(page.getByRole('button', { name: player.retry, exact: true })).toHaveCount(0);
    await expect(page.getByRole('complementary', { name: chat.title })).toBeVisible();
  } finally {
    await app.evaluate(() => {
      (globalThis as unknown as { tourHttps: TourHttps }).tourHttps.refresh = null;
    });
  }
});

test('in the smallest window the strip still says who is on and how many watch, beside a long category', async () => {
  // The step before has just put it there; it stays until the next minute's answer.
  await expect(page.locator('.info-line .link').nth(1)).toHaveText(longCategory);
  await expect(page.locator('.info-details')).toHaveText(/^123[.,]456 /);
  const own = await app.browserWindow(page);
  const usual = await own.evaluate((win) => win.getContentSize());
  await own.evaluate((win) => win.setContentSize(980, 620));
  try {
    // A scaled display may round by a pixel.
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(981);
    const { missing, uptimeFirst, channelFirst, clickable } = await page.locator('.info-line').evaluate((line) => {
      const has = (element: Element) => element.getBoundingClientRect().width;
      // A copy in the text's own styles is measured: with tabular-nums their computed "font" is empty, and a canvas
      // silently keeps its own.
      const needs = (text: string, place: Element) => {
        const copy = document.createElement('span');
        copy.textContent = text;
        Object.assign(copy.style, { position: 'absolute', visibility: 'hidden', width: 'max-content' });
        place.append(copy);
        const width = has(copy);
        copy.remove();
        return width;
      };
      const [channel, category] = line.querySelectorAll('.link');
      const details = line.querySelector('.info-details')!;
      const [number, rest] = details.children;
      const whole = (link: Element) => has(link) >= needs(link.textContent!, link) - 1;
      // The least a name keeps (player.css): three digits, to a pixel.
      const least = needs('000', category!);
      return {
        // The number is whole when it has room together with the "…" that stands for the rest.
        missing: needs(`${number!.textContent}…`, number!) - has(details),
        // This category is never whole here, so what follows the number has no room, not even for a space and a letter.
        uptimeFirst: has(rest!) < needs(`${rest!.textContent!.slice(0, 2)}…`, rest!),
        channelFirst: whole(channel!) || has(category!) <= least + 1,
        clickable: [channel!, category!].every((link) => whole(link) || has(link) >= least - 1),
      };
    });
    // To a pixel: in some fonts the "…" is a little wider than the 1em it has.
    expect(missing, publicText(`the number and its "…" have room (${await stripSizes()})`)).toBeLessThanOrEqual(1);
    // Yes or no only: how wide the real name is could tell whose it is.
    expect(uptimeFirst, 'the uptime gives way before the names do').toBe(true);
    expect(channelFirst, 'the category gives way before the name of the channel does').toBe(true);
    expect(clickable, 'both names are still wide enough to be clicked').toBe(true);
  } finally {
    await own.evaluate((win, size) => win.setContentSize(size[0]!, size[1]!), usual);
  }
});

test('the info strip leads to the channel page, Back returns to the player', async () => {
  // The channel page asks Twitch for the channel again; "Erneut versuchen" asks once more when
  // Twitch answers "service error" (as the player's did, CI 2026-11-24), up to three times.
  test.setTimeout(180_000);
  const name = (await page.locator('.info-strip .link').first().textContent())!.trim();
  await page.locator('.info-strip .link').first().click();
  // The channel page (part 5b): avatar beside the header.
  await channelShown(page);
  // The player has gone and its title with it; the window is called like the channel's page.
  await expect.poll(() => page.title()).toBe(name);
  // Exact: the live title ("WE'RE BACK") or a video's title may contain the word too.
  await page.getByRole('button', { name: shell.back, exact: true }).click();
  await expect(page.getByRole('region', { name: player.player })).toBeVisible();
  await expect.poll(() => page.title()).toBe(name);
});

test('the stage stays dark in light mode', async () => {
  await page.evaluate(() => window.lurk.settings.update({ appearance: { mode: 'light' } }));
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe('rgb(246, 245, 249)');
  expect(await page.locator('.stage').evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
    'rgb(0, 0, 0)',
  );
  await page.getByRole('region', { name: player.player }).hover();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(screenshots, 'player-light.png') });
  await page.evaluate(() => window.lurk.settings.update({ appearance: { mode: 'dark' } }));
});

test('beside an offline channel the chat shows too, also in fullscreen', async () => {
  // A search Twitch fails is asked again (shown). Within the file's 120 s per test (D19): when Twitch
  // fails again and again, the step fails and the tour is run again.
  const { login: offline, displayName: name } = await offlineChannel(page);
  // Typed as a mention: no channel's name has the "@", so the window's title at the end can only be the
  // term's.
  const term = `@${offline}`;
  const search = page.getByRole('combobox', { name: shell.search.label, exact: true });
  const row = front(page)
    .locator('.channel-row')
    .filter({ hasNot: page.locator('.live-badge') })
    .first();
  const results = front(page).getByRole('heading', {
    level: 1,
    name: browse.search.title.replace('{{term}}', term),
    exact: true,
  });
  await search.fill(term);
  await search.press('Enter');
  await expect(results).toBeVisible();
  await shown(page, row, 10_000);
  await expect(row.locator('.tile-title')).toHaveText(name);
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
  const hermesBefore = hermes.length;
  await row.click({ button: 'right' });
  // The offline view; "Erneut versuchen" when Twitch fails the channel's question (a person asks again).
  await shown(page, page.getByRole('heading', { name: player.offline.replace('{{name}}', name), exact: true }), 10_000);
  await expect.poll(() => page.title()).toBe(name);
  // As the macOS app: the chat stands beside every live channel, offline too; no bar without a stream.
  const panel = page.getByRole('complementary', { name: chat.title });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('img', { name: chat.connected })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.control-bar')).toHaveCount(0);
  // It is that channel's chat.
  const chatLogin = ((await panel.locator('.chat-channel').textContent()) ?? '').trim().replace(/^#/, '');
  expect(chatLogin).toBe(offline);
  const details = await askAgain(() => page.evaluate((who) => window.lurk.twitch.channel(who), chatLogin));
  expect(details?.ref.displayName).toBe(name);
  await page.screenshot({ path: path.join(screenshots, 'player-offline-chat.png') });
  // Fullscreen through the bar button's IPC: beside an offline channel there is no bar, and
  // Playwright's keys do not reach the system menu's "Vollbild". The chat stays, and the badge names
  // the channel with the live ring, as on macOS.
  await page.evaluate(() => window.lurk.setFullScreen(true));
  await expect(page.locator('.window')).toHaveClass(/is-cinema/, { timeout: 10_000 });
  await page.getByRole('region', { name: player.player }).hover();
  await expect(page.locator('.channel-badge-name')).toHaveText(name);
  await expect(page.locator('.channel-badge .avatar')).toHaveClass(/avatar-live/);
  await expect(panel).toBeVisible();
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape');
  await expect(page.locator('.window')).not.toHaveClass(/is-cinema/, { timeout: 10_000 });
  // Raids are watched once a stream plays (D2, as the macOS app): beside an offline channel, no
  // connection opened, and the last player's is closed.
  expect(hermes).toHaveLength(hermesBefore);
  await expect.poll(() => openHermes().length).toBe(0);
  await page.getByRole('button', { name: shell.back, exact: true }).click();
  // The search again, and the window is called like its term.
  await expect(results).toBeVisible();
  await expect.poll(() => page.title()).toBe(term);
});

test('no request of all this carried a cookie, and none was kept', async () => {
  const { sent, kept } = await app.evaluate(async ({ session }) => ({
    sent: (globalThis as unknown as { tourSent: Sent }).tourSent,
    kept: (await session.defaultSession.cookies.get({})).map(({ domain }) => domain),
  }));
  // A stream, its chat and its pictures are hundreds of requests.
  expect(sent.requests).toBeGreaterThan(50);
  expect({ withCookie: sent.withCookie, kept }).toEqual({ withCookie: [], kept: [] });
});

test('picture-in-picture from the video: the shield keeps it, another channel and "Zurück" end it', async () => {
  // Last in the file: where Chromium refuses picture-in-picture (Linux under xvfb and Windows run
  // this on CI only), this step fails with Chromium's words and no other step is skipped for it.
  // Through the video's own controls (Chromium's button, as AVKit's on macOS); Lurk's bar has none.
  const stage = page.getByRole('region', { name: player.player });
  const source = () => video().evaluate((element: HTMLVideoElement) => element.currentSrc);
  const time = () => video().evaluate((element: HTMLVideoElement) => element.currentTime);
  try {
    await playFromSearch(page, twitch, login);
    await enterPictureInPicture(page);
    // The shield's switch attaches the stream anew to the same video, off and on: the window stays,
    // without leaving it for a moment, and the stream plays on in it. Timed from the new attach's
    // picture: it starts at 0 and jumps to the live edge before a frame plays.
    await stage.hover();
    await page.getByRole('button', { name: player.blocker.name, exact: true }).click();
    const popover = page.getByRole('dialog', { name: player.blocker.name });
    const shield = popover.getByRole('switch', { name: player.blocker.name });
    for (const detail of [player.blocker.offDetail, player.blocker.onDetail]) {
      const before = await source();
      await shield.click();
      await expect(popover).toContainText(detail);
      await expect.poll(source, { timeout: 30_000 }).not.toBe(before);
      await expect(video()).toHaveClass(/is-visible/, { timeout: 30_000 });
      await expect.poll(time, { timeout: 10_000 }).toBeGreaterThan(0);
      const start = await time();
      await expect.poll(time, { timeout: 20_000 }).toBeGreaterThan(start + 1);
      expect(await pictureInPicture(page), publicText(`picture-in-picture after "${detail}"`)).toEqual({
        stream: true,
        open: true,
        left: 0,
      });
    }
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    // Another channel takes the player's place: the window closes with the stream it showed.
    await playFromSearch(page, twitch, second);
    await expect.poll(() => pictureInPicture(page)).toEqual({ stream: false, open: false, left: 1 });
    // "Zurück" leaves the player: the window closes too.
    await enterPictureInPicture(page);
    await page.getByRole('button', { name: shell.back, exact: true }).click();
    await expect(stage).toHaveCount(0);
    await expect.poll(() => pictureInPicture(page)).toEqual({ stream: false, open: false, left: 1 });
  } finally {
    await leavePictureInPicture(page);
  }
});

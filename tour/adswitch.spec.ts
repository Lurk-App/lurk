// Tour, part "adswitch": the ad-break switch with real streams. Two live channels are subscribed
// (one with watch time); the tour puts an ad break into the playing channel by rewriting Twitch's
// playlists (installed through Playwright, everything else passed through – no hook in the app,
// as in tour/adbreaks.spec.ts). It checks the switch with its banner and the return (in
// picture-in-picture), the quality B plays in, that a stream the viewer has paused stays on screen, the
// shield's switch while B shows, "Nur Audio" chosen while B shows, "Zurück", "Bei B bleiben", the "…"
// menu's switch, the chat's note while B shows, and the ranking in "Replay & Werbung". Needs network.

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import deChat from '../locales/de/chat.json' with { type: 'json' };
import dePlayer from '../locales/de/player.json' with { type: 'json' };
import deSettings from '../locales/de/settings.json' with { type: 'json' };
import enChat from '../locales/en/chat.json' with { type: 'json' };
import enPlayer from '../locales/en/player.json' with { type: 'json' };
import enSettings from '../locales/en/settings.json' with { type: 'json' };
import type { BrowseStream } from '../src/shared/browse';
import type { ChannelRef } from '../src/shared/models';
import {
  askAgain,
  backToLive,
  behindLive,
  chooseQuality,
  enterPictureInPicture,
  filterFailedOnly,
  leavePictureInPicture,
  liveStreams,
  noteTwitch,
  pictureInPicture,
  playFromSearch,
  playing,
  publicText,
  searchableLiveStreams,
  type TourTwitch,
  type TwitchNotes,
} from './live';

const screenshots = path.join('tour', 'out', process.platform);
let app: ElectronApplication;
let page: Page;
let dataDir: string;
let twitch: TwitchNotes;
let player: typeof enPlayer;
let chat: typeof enChat;
let settingsText: typeof enSettings;
/** The channel that plays first, and the two subscribed ones (the second with watch time). */
let primary: { login: string; displayName: string };
let favourite: { id: string; login: string; displayName: string };
let other: { id: string; login: string; displayName: string };
/** The rest of the top list, for a favourite whose stream ends. */
let spares: BrowseStream[] = [];
/** The channel the player shows since "Bei B bleiben". */
let stayedWith: { id: string; login: string; displayName: string };

interface TourAds {
  /** The channel whose sessions get the ad; empty while none is planned. */
  login: string;
  start: number;
  end: number;
  /** Media playlist (without query) → the channel of its session. */
  channelOf: Record<string, string>;
  /** Channels whose sessions were opened, in order. */
  opened: string[];
  /** Channel → when Twitch last answered its session or one of its playlists (ms since epoch). */
  answeredAt: Record<string, number>;
  /** Channel → when Lurk last asked for one of its playlists, whatever Twitch answered (ms since epoch). */
  askedAt: Record<string, number>;
  /** Channel → whether its latest playlist carried Twitch's own ad (before the tour's). */
  twitchAd: Record<string, boolean>;
  /** Channel → whether its latest playlist was marked as ended. */
  ended: Record<string, boolean>;
  /** Channel → when one of its playlists last carried Twitch's own ad (ms since epoch). */
  twitchAdAt: Record<string, number>;
  /** Channel → the video variants of its newest session (audio only has no height). */
  variants: Record<string, { height: number; bandwidth: number }[]>;
  /**
   * Each session's audio-only playlist (usher's audio_only variant, without query) → its channel and
   * player_type ("embed" the first session, "popout" the second source).
   */
  audioOf: Record<string, { channel: string; type: string }>;
  /** Channel → player_type → how often Lurk asked for that session's audio-only playlist. */
  audioReads: Record<string, Record<string, number>>;
}

test.describe.configure({ mode: 'serial', timeout: 240_000 });

const ads = () => app.evaluate(() => (globalThis as unknown as { tourAds: TourAds }).tourAds) as Promise<TourAds>;

/**
 * Marked from this far back, so every session's live edge has the ad at once: Twitch's sessions lag
 * by different amounts, and one still showing what came before the start would be ad-free – Lurk
 * would rightly go on from it (CI, 2026-11-24).
 */
const adLeadMs = 20_000;

/**
 * A planned break starts adLeadMs back, so the next one is planned only once that point lies past the
 * previous break's end. Lurk then sees one break end and the next begin, as with Twitch's own
 * breaks, and does not take both as one (its "Zurück", its count), while every session's edge still
 * has the ad at once.
 */
async function afterPreviousBreak(): Promise<void> {
  const wait = (await ads()).end + 2_000 + adLeadMs - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
}

/** An ad in every session of `login`, at the live edge for `seconds` from now. */
async function planAd(login: string, seconds: number): Promise<void> {
  await app.evaluate(
    (_electron, { who, length, lead }) => {
      const state = (globalThis as unknown as { tourAds: TourAds }).tourAds;
      state.login = who;
      // afterPreviousBreak() keeps the breaks apart; this floor only guards against forgetting it.
      state.start = Math.max(Date.now() - lead, state.end + 2_000);
      state.end = Date.now() + length * 1000;
    },
    { who: login, length: seconds, lead: adLeadMs },
  );
}

async function adOver(): Promise<void> {
  await expect.poll(async () => (await ads()).end < Date.now(), { timeout: 90_000 }).toBe(true);
}

/** A channel's details, asked again when Twitch fails them ("service error", seen on Windows). */
const channelDetails = (login: string) =>
  askAgain(() => page.evaluate((who) => window.lurk.twitch.channel(who), login));

/**
 * Until Lurk's live status has every channel of `ids` live. A failed answer keeps the last statuses
 * until the next refresh two minutes later; the tour asks again, as "Aktualisieren" does.
 */
async function liveInLurk(ids: string[]): Promise<void> {
  await expect
    .poll(
      async () => {
        const live = await page.evaluate(() => window.lurk.subscriptions.live());
        if (live.failed && !live.refreshing) await page.evaluate(() => window.lurk.subscriptions.refresh());
        return ids.every((id) => live.statuses[id]?.stream);
      },
      { timeout: 60_000 },
    )
    .toBe(true);
}

/** Lurk passes over a candidate read longer ago than this (shared/adBreaks.ts, freshForMs). */
const freshForMs = 10_000;

type Seen = 'clear' | 'ended' | 'unread' | 'waiting';

/**
 * What the tour saw of `login`'s sessions lately: read without Twitch's ad, ended (Lurk asks, Twitch
 * no longer answers), no longer asked for by Lurk, or none of these yet.
 */
function sessionSeen(login: string): Promise<Seen> {
  return app.evaluate(
    (_electron, { who, fresh }): Seen => {
      const state = (globalThis as unknown as { tourAds: TourAds }).tourAds;
      const now = Date.now();
      if (state.ended[who]) return 'ended';
      if (now - (state.answeredAt[who] ?? 0) > fresh) {
        return now - (state.askedAt[who] ?? 0) > fresh ? 'unread' : 'ended';
      }
      return state.twitchAd[who] === false ? 'clear' : 'waiting';
    },
    { who: login, fresh: freshForMs },
  );
}

/**
 * Before a break: until favourite's background session was read lately without Twitch's own ad.
 * While it has one (a fresh session's pre-roll, a commercial), Lurk rightly shows `other`. When
 * favourite's stream ended (seen locally), another live channel takes its place.
 */
async function favouriteClear(): Promise<void> {
  test.setTimeout(test.info().timeout + 120_000);
  await afterPreviousBreak();
  let seen = 'waiting' as Seen;
  await expect
    .poll(
      async () => {
        seen = await sessionSeen(favourite.login);
        // Lurk stops reading a subscribed channel only once its live status has it offline; one it
        // drops while live is Lurk's fault, and the step fails here instead of replacing it.
        if (seen === 'unread') {
          const live = await page.evaluate(() => window.lurk.subscriptions.live());
          if (!live.statuses[favourite.id]?.stream) seen = 'ended';
        }
        return seen === 'clear' || seen === 'ended';
      },
      { timeout: 120_000, message: 'the favourite read by Lurk without ads, or ended' },
    )
    .toBe(true);
  if (seen === 'clear') return;
  await replaceFavourite();
  await expect
    .poll(() => sessionSeen(favourite.login), {
      timeout: 120_000,
      message: 'the favourite read without ads',
    })
    .toBe('clear');
}

/**
 * Favourite's stream ended: the next live channel of the top list is subscribed, with clearly more
 * watch time than any so far, and is favourite from here on once Lurk reads it in the background.
 */
async function replaceFavourite(): Promise<void> {
  test.setTimeout(test.info().timeout + 300_000);
  let next: ChannelRef | null = null;
  while (!next && spares.length > 0) {
    const details = await channelDetails(spares.shift()!.broadcaster.login);
    if (details?.stream) next = details.ref;
  }
  expect(next, 'a live channel in place of the favourite, whose stream ended').toBeTruthy();
  const replacement = next!;
  await page.evaluate((ref) => window.lurk.subscriptions.subscribe(ref), replacement);
  // Ten minutes above the subscription watched longest (also an earlier replacement), at most 10 s
  // at a time, as the player counts.
  const library = await page.evaluate(() => window.lurk.library.get());
  const most = Math.max(0, ...library.subscriptions.map((entry) => library.watchTime[entry.id] ?? 0));
  const ticks = Math.ceil((most + 600) / 10);
  for (let i = 0; i < ticks; i++) await page.evaluate((id) => window.lurk.library.addWatchTime(id, 10), replacement.id);
  favourite = replacement;
  await liveInLurk([favourite.id]);
  // The switch asks for its candidates every minute and opens a session for a new one.
  await expect.poll(async () => (await ads()).opened, { timeout: 90_000 }).toContain(favourite.login);
}

test.beforeAll(async () => {
  // The setup asks Twitch again when it fails (askAgain, "Aktualisieren"): more time than a step.
  test.setTimeout(test.info().timeout + 120_000);
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'lurk-tour-'));
  app = await electron.launch({ args: ['.'], env: { ...process.env, LURK_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await expect(page.getByRole('navigation')).toBeVisible();
  const language = await page.evaluate(() => document.documentElement.lang);
  player = language === 'de' ? dePlayer : enPlayer;
  chat = language === 'de' ? deChat : enChat;
  settingsText = language === 'de' ? deSettings : enSettings;
  // A raid would replace the player mid-tour; raids are not what this tour checks.
  await page.evaluate(() => window.lurk.settings.update({ player: { muted: true, followRaids: false } }));

  twitch = await noteTwitch(app);
  await app.evaluate(({ session }) => {
    const { tourTwitch } = globalThis as unknown as { tourTwitch: TourTwitch };
    const state: TourAds = {
      login: '',
      start: 0,
      end: 0,
      channelOf: {},
      opened: [],
      answeredAt: {},
      askedAt: {},
      twitchAd: {},
      ended: {},
      twitchAdAt: {},
      variants: {},
      audioOf: {},
      audioReads: {},
    };
    (globalThis as unknown as { tourAds: TourAds }).tourAds = state;
    const plain = (url: string) => url.split('?')[0]!;
    session.defaultSession.protocol.handle('https', async (request) => {
      const url = new URL(request.url);
      tourTwitch.asked(request.url);
      // Lurk asks for the channel's session, whether or not Twitch answers.
      const owner = state.channelOf[plain(request.url)];
      if (owner) state.askedAt[owner] = Date.now();
      const audioOwner = state.audioOf[plain(request.url)];
      if (audioOwner) {
        const reads = (state.audioReads[audioOwner.channel] ??= {});
        reads[audioOwner.type] = (reads[audioOwner.type] ?? 0) + 1;
      }
      const response = await tourTwitch.fetch(request);
      if (!url.pathname.endsWith('.m3u8') || !response.ok) return response;
      const text = await response.text();
      const headers = { 'Content-Type': 'application/vnd.apple.mpegurl' };
      const channel = /\/api\/channel\/hls\/([^/.]+)\.m3u8$/.exec(url.pathname)?.[1];
      if (url.host === 'usher.ttvnw.net' && channel) {
        state.opened.push(channel);
        state.answeredAt[channel] = Date.now();
        const rows = text.split('\n');
        for (const line of rows) if (line.startsWith('https://')) state.channelOf[plain(line)] = channel;
        // Twitch's audio-only variant: the address on the line after its stream info, with the
        // session's player_type from its token.
        const type = /"player_type":"(\w+)"/.exec(url.searchParams.get('token') ?? '')?.[1] ?? 'unknown';
        const audio = rows.findIndex((line) => line.startsWith('#EXT-X-STREAM-INF:') && line.includes('"audio_only"'));
        if (audio >= 0 && rows[audio + 1]?.startsWith('https://')) {
          state.audioOf[plain(rows[audio + 1]!)] = { channel, type };
        }
        state.variants[channel] = text
          .split('\n')
          .filter((line) => line.startsWith('#EXT-X-STREAM-INF:'))
          .map((line) => ({
            height: Number(/RESOLUTION=\d+x(\d+)/.exec(line)?.[1] ?? 0),
            bandwidth: Number(/[:,]BANDWIDTH=(\d+)/.exec(line)?.[1] ?? 0),
          }))
          .filter((variant) => variant.height > 0);
        return new Response(text, { status: 200, headers });
      }
      // What Twitch sent for the channel's session (a failed answer is not counted as one).
      if (owner) {
        state.answeredAt[owner] = Date.now();
        state.twitchAd[owner] =
          text.includes('CLASS="twitch-stitched-ad"') ||
          text.split('\n').some((line) => line.startsWith('#EXTINF:') && /,\S/.test(line) && !/,live\s*$/.test(line));
        state.ended[owner] = text.includes('#EXT-X-ENDLIST');
        if (state.twitchAd[owner]) state.twitchAdAt[owner] = Date.now();
      }
      const planned = state.end > Date.now() && owner === state.login;
      if (!planned) return new Response(text, { status: 200, headers });
      // A break is planned in live time. A channel with a broadcast delay dates its segments that
      // much earlier (xQc: 46 s behind, 2026-12-12; the others 3-4 s): its segments count by when
      // they reach the live edge, or its break would never come while planned. Up to 10 s behind
      // counts as none, so a channel without a delay is marked as before.
      const dates = text.split('\n').filter((line) => line.startsWith('#EXT-X-PROGRAM-DATE-TIME:'));
      const edge = dates.length > 0 ? Date.parse(dates.at(-1)!.slice(25)) : Number.NaN;
      const delay = Number.isNaN(edge) ? 0 : Math.max(0, Date.now() - edge - 10_000);
      let date = 0;
      const out: string[] = [];
      for (const line of text.split('\n')) {
        if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) date = Date.parse(line.slice(25)) + delay;
        if (line.startsWith('#EXTINF:') && date >= state.start && date < state.end) {
          out.push(line.replace(/,.*$/, ',Amazon|tour'));
          continue;
        }
        out.push(line);
        if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
          const at = new Date(state.start - delay).toISOString();
          const seconds = (state.end - state.start) / 1000;
          // Its own id per break, as Twitch's markers have; the start gap is what keeps breaks apart.
          out.push(
            `#EXT-X-DATERANGE:ID="tour-ad-${state.start}",CLASS="twitch-stitched-ad",START-DATE="${at}",DURATION=${seconds}`,
          );
        }
      }
      return new Response(out.join('\n'), { status: 200, headers });
    });
  });

  // Three big live channels: the first plays (found through the search), the other two are
  // subscribed.
  const [first] = await searchableLiveStreams(page);
  primary = { login: first!.broadcaster.login, displayName: first!.broadcaster.displayName };
  // live.ts keeps its list to itself, so it is asked once more.
  const top = await liveStreams(page);
  const others = top.filter((stream) => stream.broadcaster.login !== primary.login);
  expect(others.length).toBeGreaterThanOrEqual(2);
  spares = [...others];
  const refs: ChannelRef[] = [];
  while (refs.length < 2 && spares.length > 0) {
    const details = await channelDetails(spares.shift()!.broadcaster.login);
    expect(details).toBeTruthy();
    // Twitch's list lags behind: a channel offline by now is no candidate for the switch.
    if (!details!.stream) continue;
    refs.push(details!.ref);
    await page.evaluate((ref) => window.lurk.subscriptions.subscribe(ref), details!.ref);
  }
  expect(refs.length, 'live channels to subscribe').toBe(2);
  other = refs[0]!;
  favourite = refs[1]!;
  // The second has watch time, so the switch prefers it.
  for (let i = 0; i < 3; i++) await page.evaluate((id) => window.lurk.library.addWatchTime(id, 10), favourite.id);
  await liveInLurk([favourite.id, other.id]);
  // The tour answers the system's confirmations itself.
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  mkdirSync(screenshots, { recursive: true });
});

test.afterEach(() => filterFailedOnly(page, 0));

test.afterAll(async () => {
  // A picture-in-picture window a failed step left open.
  if (page) await leavePictureInPicture(page);
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const video = () => page.locator('video.stage-video:not(.stage-clip)');
const currentTime = () => video().evaluate((element: HTMLVideoElement) => element.currentTime);
const videoHeight = () => video().evaluate((element: HTMLVideoElement) => element.videoHeight);
/** The stream's video: what it plays, its picture's height, its time, its frames since attached. */
const media = () =>
  video().evaluate((element: HTMLVideoElement) => ({
    source: element.currentSrc,
    height: element.videoHeight,
    time: element.currentTime,
    frames: element.getVideoPlaybackQuality().totalVideoFrames,
  }));

/**
 * The picture's height of the variant `login`'s background session plays under "Automatisch", as the
 * macOS app's WarmChannel.open picks it: the highest bandwidth up to 720p, else the smallest.
 */
async function candidatePictureHeight(login: string): Promise<number> {
  const variants = (await ads()).variants[login] ?? [];
  const widest = (list: typeof variants) =>
    list.reduce<(typeof variants)[number] | null>(
      (best, entry) => (!best || entry.bandwidth > best.bandwidth ? entry : best),
      null,
    );
  const smallest = variants.reduce<(typeof variants)[number] | null>(
    (best, entry) => (!best || entry.bandwidth < best.bandwidth ? entry : best),
    null,
  );
  const pick = widest(variants.filter((entry) => entry.height <= 720)) ?? smallest;
  expect(pick, "the variants of the channel's background session").toBeTruthy();
  return pick!.height;
}
const banners = () => page.locator('.banners');
const detourTitle = (from: string, to: string) =>
  player.detourTitle.replace('{{primary}}', from).replace('{{channel}}', to);
/** The start of every switch banner, whichever channel shows. */
const detourPrefix = () => player.detourTitle.split('{{')[0]!;
const chatNote = () => page.getByRole('complementary', { name: chat.title }).locator('.chat-note');

/**
 * From now on, in the page itself: the first moment the switch's banner `title` or the chat's `note`
 * is gone – even for an instant, as when the stream comes back and the switch takes the break again
 * half a second later, which checks that retry would miss. Read with detourLeft(); stopped with
 * stopWatchingDetour().
 */
async function watchDetour(title: string, note: string): Promise<void> {
  await page.evaluate(
    ({ title: banner, note: line }) => {
      const tour = window as unknown as { tourDetourLeft: string | null; tourDetourWatch?: MutationObserver };
      tour.tourDetourWatch?.disconnect();
      tour.tourDetourLeft = null;
      const texts = (selector: string) =>
        [...document.querySelectorAll(selector)].map((element) => (element.textContent ?? '').trim());
      const check = () => {
        if (tour.tourDetourLeft !== null) return;
        const titles = texts('.banners .banner-title');
        const notes = texts('.chat-note');
        if (!titles.includes(banner)) tour.tourDetourLeft = `banner: ${titles.join(' | ') || 'none'}`;
        else if (!notes.includes(line)) tour.tourDetourLeft = `chat note: ${notes.join(' | ') || 'none'}`;
      };
      check();
      tour.tourDetourWatch = new MutationObserver(check);
      tour.tourDetourWatch.observe(document.body, { childList: true, subtree: true, characterData: true });
    },
    { title, note },
  );
}

/** What was on screen instead, the first time the banner or the note was gone since watchDetour(); null if never. */
const detourLeft = () => page.evaluate(() => (window as unknown as { tourDetourLeft: string | null }).tourDetourLeft);

const stopWatchingDetour = () =>
  page.evaluate(() => (window as unknown as { tourDetourWatch?: MutationObserver }).tourDetourWatch?.disconnect());

test('the subscribed channels are read in the background while a stream plays', async () => {
  await playFromSearch(page, twitch, primary.login);
  await expect.poll(currentTime, { timeout: 60_000 }).toBeGreaterThan(2);
  await expect
    .poll(async () => (await ads()).opened, { timeout: 30_000 })
    .toEqual(expect.arrayContaining([favourite.login, other.login]));
});

test('at a break the channel watched longest shows, and the player comes back by itself', async () => {
  // A's smallest quality from the bar (the system menu; the tour picks its last video level – the
  // entries named by a height, never "Automatisch" or "Nur Audio", which comes last). As on macOS,
  // B still plays the variant it was read in, by the preference (720p for "Automatisch"), and A
  // comes back in its own.
  await app.evaluate(({ Menu }, auto) => {
    const original = Menu.buildFromTemplate;
    Menu.buildFromTemplate = ((template: Electron.MenuItemConstructorOptions[]) => {
      if (template[0]?.label !== auto) return original(template);
      Menu.buildFromTemplate = original;
      const levels = template.filter((item) => item.type !== 'separator' && /\d{3,4}p/.test(String(item.label ?? '')));
      return {
        popup: (options: Electron.PopupOptions = {}) => {
          (levels.at(-1)?.click as (() => void) | undefined)?.();
          options.callback?.();
        },
      } as unknown as Electron.Menu;
    }) as typeof Menu.buildFromTemplate;
  }, player.auto);
  const quality = page.getByTitle(player.quality);
  await page.getByRole('region', { name: player.player }).hover();
  await quality.click();
  await expect(quality).not.toContainText(player.auto, { timeout: 10_000 });
  const chosen = ((await quality.textContent()) ?? '').trim();
  const chosenHeight = Number(/(\d{3,4})p/.exec(chosen)?.[1]);
  expect(chosenHeight, 'the height in the chosen level').toBeGreaterThan(0);
  await expect.poll(videoHeight, { timeout: 30_000 }).toBe(chosenHeight);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await favouriteClear();
  // In picture-in-picture: B and then A are attached anew to the same video, and the window stays.
  await enterPictureInPicture(page);
  await planAd(primary.login, 40);
  await expect(banners()).toContainText(detourTitle(primary.displayName, favourite.displayName), { timeout: 45_000 });
  // B in the variant its session was read in, not in A's choice; the bar keeps naming A's.
  const height = await candidatePictureHeight(favourite.login);
  await expect.poll(videoHeight, { timeout: 30_000, message: publicText(`the favourite at ${height}p`) }).toBe(height);
  expect(await pictureInPicture(page), 'picture-in-picture while the favourite shows').toEqual({
    stream: true,
    open: true,
    left: 0,
  });
  await expect(quality).toHaveText(chosen);
  await expect(banners().getByRole('button', { name: player.detourReturn, exact: true })).toBeVisible();
  // The chat stays A's and says so under its header (as on macOS). The shield comes in the next step.
  await expect(chatNote()).toHaveText(
    chat.detourNote.replace('{{primary}}', primary.displayName).replace('{{channel}}', favourite.displayName),
  );
  await expect(page.getByRole('complementary', { name: chat.title })).toContainText(`#${primary.login}`);
  await page.screenshot({ path: path.join(screenshots, 'player-werbepausen-wechsel.png') });
  // Twitch's channel on screen is B's; the info strip stays A's.
  await expect(page.locator('.info-strip')).toContainText(primary.displayName);
  // Back to A, not on to another channel; the note goes with the switch.
  await expect(banners()).not.toContainText(detourPrefix(), { timeout: 120_000 });
  await expect(chatNote()).toHaveCount(0);
  const back = await currentTime();
  await expect.poll(currentTime, { timeout: 30_000 }).toBeGreaterThan(back + 1);
  // A in the quality chosen for it.
  await expect.poll(videoHeight, { timeout: 30_000 }).toBe(chosenHeight);
  await expect(quality).toHaveText(chosen);
  expect(await pictureInPicture(page), 'picture-in-picture back on the stream').toEqual({
    stream: true,
    open: true,
    left: 0,
  });
  await leavePictureInPicture(page);
  await adOver();
});

test('a stream the viewer has paused stays so through a break with another channel free', async () => {
  const isPaused = () => video().evaluate((element: HTMLVideoElement) => element.paused);
  const adSegments = async () => (await page.evaluate(() => window.lurk.blocker.state())).totals.adSegments;
  await favouriteClear();
  const before = await adSegments();
  const behind = await behindLive(page);
  await video().evaluate((element: HTMLVideoElement) => element.pause());
  const stood = await media();
  await planAd(primary.login, 20);
  // While the break runs, and once every session has the stream again.
  for (const wait of [12_000, 20_000]) {
    await page.waitForTimeout(wait);
    expect(await isPaused(), 'the stream stays paused').toBe(true);
    expect((await media()).time, 'its picture stands').toBeCloseTo(stood.time, 0);
    await expect(banners()).not.toContainText(detourPrefix());
    await expect(banners()).not.toContainText(player.midrollTitle);
  }
  await video().evaluate((element: HTMLVideoElement) => element.play());
  await expect.poll(currentTime, { timeout: 20_000 }).toBeGreaterThan(stood.time + 5);
  expect(await isPaused()).toBe(false);
  await expect(banners()).not.toContainText(detourPrefix());
  expect((await media()).source, 'the stream as it was attached').toBe(stood.source);
  expect(await adSegments(), 'the filter had the break to take out').toBeGreaterThan(before);
  await backToLive(page, behind);
});

test('the shield while B shows plays B again and keeps it, with the chat note', async () => {
  await favouriteClear();
  await planAd(primary.login, 60);
  // B: favourite, or `other` when Twitch's own ad reached favourite meanwhile (see "Bei B bleiben").
  await expect(banners()).toContainText(detourPrefix(), { timeout: 45_000 });
  const banner = ((await banners().locator('.banner-title').first().textContent()) ?? '').trim();
  const b = [favourite, other].find((channel) => banner === detourTitle(primary.displayName, channel.displayName));
  expect(b, 'the banner names the favourite or the other channel').toBeTruthy();
  const note = ((await chatNote().textContent()) ?? '').trim();
  expect(note, 'the chat note while B shows').not.toBe('');
  // B plays in the variant its session was read in; A comes back in the level chosen for it in the
  // bar (the step above), so the picture's height tells them apart.
  const height = await candidatePictureHeight(b!.login);
  const chosen = Number(/(\d{3,4})p/.exec((await page.getByTitle(player.quality).textContent()) ?? '')?.[1]);
  if (chosen === height) {
    test.info().annotations.push({
      type: 'heights',
      description: `A and B both at ${height}p: the height cannot tell them apart`,
    });
  }
  const videoSource = () => video().evaluate((element: HTMLVideoElement) => element.currentSrc);
  await page.getByRole('region', { name: player.player }).hover();
  await page.getByRole('button', { name: player.blocker.name, exact: true }).click();
  const popover = page.getByRole('dialog', { name: player.blocker.name });
  // Off, then on again: each time B plays anew from its session, with or without the filter (as the
  // macOS app's setAdBlock shows the detour again); the switch, its banner and the note stay – never
  // gone, not even for the moment it would take the switch to show B again after A came back – and
  // the picture is B's, not A's under B's banner.
  await watchDetour(banner, note);
  for (const detail of [player.blocker.offDetail, player.blocker.onDetail]) {
    const before = await videoSource();
    await popover.getByRole('switch', { name: player.blocker.name }).click();
    await expect(popover).toContainText(detail);
    await expect.poll(videoSource, { timeout: 30_000 }).not.toBe(before);
    const started = await currentTime();
    await expect.poll(currentTime, { timeout: 30_000 }).toBeGreaterThan(started + 1);
    await expect
      .poll(videoHeight, { timeout: 30_000, message: publicText(`B at ${height}p after the shield`) })
      .toBe(height);
    await expect(banners().locator('.banner-title').first()).toHaveText(banner);
    await expect(chatNote()).toHaveText(note);
    await expect(page.locator('.info-strip')).toContainText(primary.displayName);
    expect(await detourLeft(), "B's banner and the chat note throughout").toBeNull();
  }
  await stopWatchingDetour();
  await page.keyboard.press('Escape');
  // Back to A once the break is over; the note goes with the switch.
  await expect(banners()).not.toContainText(detourPrefix(), { timeout: 120_000 });
  await expect(chatNote()).toHaveCount(0);
  const back = await currentTime();
  await expect.poll(currentTime, { timeout: 30_000 }).toBeGreaterThan(back + 1);
  await adOver();
});

test('"Nur Audio" chosen while B shows: B plays on with its picture, and A returns with sound alone', async () => {
  await favouriteClear();
  await planAd(primary.login, 40);
  await expect(banners()).toContainText(detourPrefix(), { timeout: 45_000 });
  const banner = ((await banners().locator('.banner-title').first().textContent()) ?? '').trim();
  const quality = page.getByTitle(player.quality);
  await page.getByRole('region', { name: player.player }).hover();
  // A's level chosen in the bar earlier in this tour, chosen again at the end for the later steps.
  const shown = ((await quality.textContent()) ?? '').trim();
  const chosen = shown.startsWith(player.auto) ? player.auto : shown;
  const before = await media();
  // A's audio-only playlists by session: its first ("embed") and its second source ("popout").
  const audioReads = async (type: 'embed' | 'popout') => (await ads()).audioReads[primary.login]?.[type] ?? 0;
  const reads = await audioReads('embed');
  const secondReads = await audioReads('popout');
  await chooseQuality(app, page, player.audioOnly);
  // The bar says so at once; B stays on screen, as it was attached, with its picture moving (a
  // choice during the switch applies when the stream returns, unlike macOS – DESIGN.md).
  await page.getByRole('region', { name: player.player }).hover();
  await expect(quality).toHaveText(player.audioOnly);
  await expect(banners().locator('.banner-title').first()).toHaveText(banner);
  await expect.poll(async () => (await media()).frames, { timeout: 10_000 }).toBeGreaterThan(before.frames);
  const during = await media();
  expect(during.source, 'B, not attached anew').toBe(before.source);
  expect(during.height, "B's picture").toBeGreaterThan(0);
  expect(during.time).toBeGreaterThan(before.time);
  expect(await audioReads('embed'), "A's audio-only playlist while B shows").toBe(reads);
  // Back to A once its break is over: its first session's audio-only playlist, read again and again,
  // the time moving, and no picture – not a single frame since it was attached.
  await expect(banners()).not.toContainText(detourPrefix(), { timeout: 120_000 });
  await expect
    .poll(() => audioReads('embed'), {
      timeout: 20_000,
      message: "reads of A's first session's audio-only playlist",
    })
    .toBeGreaterThan(reads + 1);
  const start = await media();
  await expect.poll(async () => (await media()).time, { timeout: 20_000 }).toBeGreaterThan(start.time + 2);
  const now = await media();
  expect(now.source, 'A attached anew').not.toBe(before.source);
  expect({ height: now.height, frames: now.frames }).toEqual({ height: 0, frames: 0 });
  // Its second source's audio-only playlist is never read: the second source plays the picture.
  expect(await audioReads('popout'), "A's second source's audio-only playlist").toBe(secondReads);
  await page.getByRole('region', { name: player.player }).hover();
  await expect(quality).toHaveText(player.audioOnly);
  // The picture again, in the level chosen before.
  await chooseQuality(app, page, chosen);
  await expect(quality).toContainText(chosen);
  await expect.poll(videoHeight, { timeout: 30_000 }).toBeGreaterThan(0);
  await adOver();
});

test('"Zurück" returns at once and stays for the rest of the break', async () => {
  await favouriteClear();
  await planAd(primary.login, 40);
  const banner = banners().getByRole('button', { name: player.detourReturn, exact: true });
  await expect(banner).toBeVisible({ timeout: 45_000 });
  await banner.click();
  // No channel shows, neither favourite nor another one.
  await expect(banners()).not.toContainText(detourPrefix());
  // The blocker hides the rest of the break instead of switching again.
  await page.waitForTimeout(3000);
  await expect(banners()).not.toContainText(detourPrefix());
  await adOver();
  await expect(banners()).not.toContainText(player.midrollTitle, { timeout: 60_000 });
});

test('"Bei B bleiben" opens B in the player', async () => {
  await favouriteClear();
  const plannedAt = Date.now();
  await planAd(primary.login, 40);
  // B is the channel Lurk shows: favourite, or `other` when Twitch's own ad reached favourite after
  // the check (CI, 2026-11-26) – then the tour must have seen that ad, or favourite end.
  const stayFor = (channel: { displayName: string }) => player.detourStay.replace('{{channel}}', channel.displayName);
  const stay = banners()
    .getByRole('button', { name: stayFor(favourite), exact: true })
    .or(banners().getByRole('button', { name: stayFor(other), exact: true }));
  await expect(stay).toBeVisible({ timeout: 45_000 });
  const b = ((await stay.textContent()) ?? '').trim() === stayFor(favourite) ? favourite : other;
  if (b === other) {
    const state = await ads();
    const reason =
      (state.twitchAdAt[favourite.login] ?? 0) >= plannedAt - 10_000 ||
      state.ended[favourite.login] === true ||
      (await sessionSeen(favourite.login)) !== 'clear';
    expect(reason, 'Lurk showed the other channel although the favourite was clear').toBe(true);
  }
  stayedWith = b;
  // The button just read: if Lurk moves on meanwhile, the click must not land on another one.
  await banners()
    .getByRole('button', { name: stayFor(b), exact: true })
    .click();
  // B's player is a new page with its own channel query and session: when Twitch fails one of them,
  // Lurk shows "Erneut versuchen", and playing() presses it (as for the first player, CI 2026-11-24).
  const retry = page
    .getByRole('region', { name: player.player })
    .getByRole('button', { name: player.retry, exact: true });
  await expect(page.locator('.info-strip').filter({ hasText: b.displayName }).or(retry).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(banners()).not.toContainText(detourPrefix());
  await playing(page, twitch, b.login, 2);
  await expect(page.locator('.info-strip')).toContainText(b.displayName);
  await adOver();
});

test('the "…" menu turns the switch off: the break is hidden instead', async () => {
  // The system menu: the tour picks "Bei Werbepausen Kanal wechseln" (Playwright cannot click it).
  await app.evaluate(({ Menu }, label) => {
    const original = Menu.buildFromTemplate;
    Menu.buildFromTemplate = ((template: Electron.MenuItemConstructorOptions[]) => {
      Menu.buildFromTemplate = original;
      return {
        popup: (options: Electron.PopupOptions = {}) => {
          const item = template.find((entry) => entry.label === label);
          (item?.click as (() => void) | undefined)?.();
          options.callback?.();
        },
      } as unknown as Electron.Menu;
    }) as typeof Menu.buildFromTemplate;
  }, player.adSwitchMenu);
  await page.getByRole('region', { name: player.player }).hover();
  await page.getByRole('button', { name: player.more }).click();
  await expect.poll(() => page.evaluate(async () => (await window.lurk.settings.get()).player.adSwitch)).toBe(false);
  // The break goes into the channel that plays since "Bei B bleiben".
  await planAd(stayedWith.login, 30);
  await expect(banners()).toContainText(player.midrollTitle, { timeout: 45_000 });
  await expect(banners()).not.toContainText(detourPrefix());
  await adOver();
  await page.evaluate(() => window.lurk.settings.update({ player: { adSwitch: true } }));
});

test('"Replay & Werbung" ranks the subscriptions by watch time and resets it', async () => {
  const [settings] = await Promise.all([
    app.waitForEvent('window'),
    page.evaluate(() => window.lurk.openSettings('replay')),
  ]);
  await expect(settings.getByRole('switch', { name: settingsText.replay.adSwitch })).toBeChecked();
  const ranking = settings.getByRole('region', { name: settingsText.replay.rankingSection });
  // The settings window hears watch time as it is counted. Its rows follow the watch time Lurk keeps,
  // most first, name by name (usually favourite first; `other`, when the tour stayed with it longer).
  await expect
    .poll(
      async () => {
        const library = await page.evaluate(() => window.lurk.library.get());
        const seconds = (name: string) => {
          const entry = library.subscriptions.find((subscription) => subscription.displayName === name);
          return entry ? (library.watchTime[entry.id] ?? 0) : -1;
        };
        const values = (await ranking.locator('.ranking-name').allTextContents()).map((name) => seconds(name.trim()));
        return (
          values.length === Math.min(8, library.subscriptions.length) &&
          values[0]! > 0 &&
          values.every((value, index) => value >= 0 && (index === 0 || values[index - 1]! >= value))
        );
      },
      { timeout: 45_000 },
    )
    .toBe(true);
  await expect(ranking.locator('.ranking-row').first()).toContainText('1.');
  await settings.screenshot({ path: path.join(screenshots, 'settings-replay.png') });
  await settings.getByRole('button', { name: settingsText.replay.reset }).click();
  await expect(ranking).toContainText(settingsText.replay.rankingEmpty);
  await settings.close();
});

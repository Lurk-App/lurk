// Tour, part "adbreaks": ad breaks while a real stream plays. Twitch cannot be asked for an ad, so
// the tour puts one in: it answers the app's https requests itself (installed through Playwright,
// everything passed through to Twitch) and marks the newest segments of a session's playlists as
// an ad for a while – the way Twitch's stitched ads look. No hook in the app. It checks the second
// source with its toast (while the first session plays), a break while the stream stands still – in a
// window nobody can see (imitated), or as the viewer has paused it –, hiding a mid-roll with a clip
// (kept when the preferred quality changes; the stream's picture-in-picture window kept and paused
// meanwhile), the dimmed preview without clips, and that the shield's switch keeps the bar, the
// popover and the quality. Then it spoils the playlists' answers the same way (none, the same answer
// over and over, nothing but ads, 404s, an end), or the segments' alone, and checks how Lurk gets over
// a failure, also while a break is hidden, and answers new sessions with Twitch's refusals (403, 500,
// 404) or none at all to check what the player says. On the way, "Nur Audio" chosen while the second
// source plays. Needs network.

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import deCommon from '../locales/de/common.json' with { type: 'json' };
import dePlayer from '../locales/de/player.json' with { type: 'json' };
import deShell from '../locales/de/shell.json' with { type: 'json' };
import enCommon from '../locales/en/common.json' with { type: 'json' };
import enPlayer from '../locales/en/player.json' with { type: 'json' };
import enShell from '../locales/en/shell.json' with { type: 'json' };
import {
  chooseQuality,
  enterPictureInPicture,
  filterFailedOnly,
  leavePictureInPicture,
  noteTwitch,
  openFromSearch,
  pictureInPicture,
  pictureRuns,
  playFromSearch,
  playsAgain,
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
let shell: typeof enShell;
let common: typeof enCommon;
let login: string;
/** How often the tour has made Lurk's filter fail. */
let madeFail = 0;

interface TourAds {
  /** Which sessions get the ad: every one, or only one ("embed" the first, "popout" the second source). */
  sessions: 'all' | 'embed' | 'popout';
  /** The ad's window (ms since epoch); 0 while none is planned. */
  start: number;
  end: number;
  /** player_type of each usher request, in order. */
  ushers: string[];
  /** When the player's newest session was answered (its "embed" usher request; ms since epoch). */
  startedAt: number;
  /** Media playlist (without query) → player_type of its session. */
  sessionOf: Record<string, string>;
  /** player_type → whether its latest playlist carried Twitch's own ad (before the tour's). */
  twitchAd: Record<string, boolean>;
  /** player_type → when Lurk last read one of its playlists (ms since epoch). */
  readAt: Record<string, number>;
  /** The audio-only playlist (without query) of each session, from usher's audio_only variant → player_type. */
  audioOf: Record<string, string>;
  /** player_type → how often Lurk read its session's audio-only playlist. */
  audioReads: Record<string, number>;
  fault: TourFault;
  /**
   * The status Twitch's playlist service (usher) answers new sessions with instead of their master
   * playlist, opening none; 0 passes them through.
   */
  usher: number;
  /** The channels whose new sessions were refused that way, in order. */
  refused: string[];
  /**
   * What Twitch's GraphQL interface answers instead of passing through (the channel query too):
   * status 0 is no answer at all; null passes.
   */
  gql: { status: number; body: string } | null;
}

/** A failure put into the media playlists of the channel's sessions – Lurk's background reads too. */
interface TourFault {
  /**
   * 'unanswered': each session's next request gets no answer; 'frozen': each playlist repeats its
   * first answer since then, until switched off; 'adsOnly': every segment of every answer carries an
   * ad title, so a filter that starts afresh leaves nothing of the playlist; 'gone': each playlist's
   * first two requests get a 404, and every segment a 404 – hls.js tries every other variant after a
   * 404, and once every variant has failed it asks some of them again, then gives up; 'lost': every
   * request gets no answer; 'segments': no segment gets an answer, while the playlists go on; 'ended':
   * the sessions opened before are over, and their last segments are gone (404). (A 404 for each
   * playlist once is no failure for hls.js: the variant it asks again gets an answer. Nor are two while
   * a segment comes through: a buffered fragment clears its variant's error, and unfiltered, hls.js
   * loads the break's segments while it is hidden.)
   */
  kind: 'none' | 'unanswered' | 'frozen' | 'adsOnly' | 'gone' | 'lost' | 'segments' | 'ended';
  sessions: 'all' | 'embed' | 'popout';
  /** 'unanswered': the sessions whose next request still goes unanswered. */
  pending: string[];
  /** 'frozen' and 'ended': playlist (without query) → the answer it repeats. */
  frozen: Record<string, string>;
  /** 'ended': the playlists (without query) of the sessions opened before. */
  over: string[];
  /** 'gone': playlist (without query) → how many 404s it got. */
  gone: Record<string, number>;
  /** 'gone' and 'segments': how many segment requests were spoiled. */
  segments: number;
  /** Every request of a playlist it applies to: its session, when it was asked, and whether it was spoiled. */
  asked: { url: string; type: string; at: number; spoiled: boolean }[];
}

test.describe.configure({ mode: 'serial', timeout: 180_000 });

const ads = () => app.evaluate(() => (globalThis as unknown as { tourAds: TourAds }).tourAds) as Promise<TourAds>;

/**
 * Marked from this far back, so every session's live edge has the ad at once: Twitch's sessions lag
 * by different amounts, and one still showing what came before the start would be ad-free – Lurk
 * would rightly go on from it (CI, 2026-11-24). Lurk's last read of the source that does not play may
 * still be up to 3 s older than the plan, and ad-free: planAdOnBoth() rules that out.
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

/** Sets a failure from now on (or none); returns when, in the main process's clock. */
async function setFault(kind: TourFault['kind'], sessions: TourFault['sessions'] = 'all'): Promise<number> {
  return app.evaluate(
    (_electron, { kind: next, which }) => {
      const state = (globalThis as unknown as { tourAds: TourAds }).tourAds;
      state.fault = {
        kind: next,
        sessions: which,
        pending: ['embed', 'popout'],
        frozen: {},
        over: Object.keys(state.sessionOf),
        gone: {},
        segments: 0,
        asked: [],
      };
      return Date.now();
    },
    { kind, which: sessions },
  );
}

/** Twitch's refusal of the next sessions (a status), or 0 for none. */
async function setUsher(status: number): Promise<void> {
  await app.evaluate((_electron, next) => {
    (globalThis as unknown as { tourAds: TourAds }).tourAds.usher = next;
  }, status);
}

/** Twitch's GraphQL answer from now on, or null to pass through. */
async function setGql(answer: TourAds['gql']): Promise<void> {
  await app.evaluate((_electron, next) => {
    (globalThis as unknown as { tourAds: TourAds }).tourAds.gql = next;
  }, answer);
}

/** An ad at the live edge, for `seconds` from now; returns when, in the main process's clock. */
async function planAd(sessions: TourAds['sessions'], seconds: number): Promise<number> {
  return app.evaluate(
    (_electron, { sessions: which, length, lead }) => {
      const state = (globalThis as unknown as { tourAds: TourAds }).tourAds;
      state.sessions = which;
      // afterPreviousBreak() keeps the breaks apart; this floor only guards against forgetting it.
      const now = Date.now();
      state.start = Math.max(now - lead, state.end + 2_000);
      state.end = now + length * 1000;
      return now;
    },
    { sessions, length: seconds, lead: adLeadMs },
  );
}

test.beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'lurk-tour-'));
  app = await electron.launch({ args: ['.'], env: { ...process.env, LURK_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await expect(page.getByRole('navigation')).toBeVisible();
  const language = await page.evaluate(() => document.documentElement.lang);
  player = language === 'de' ? dePlayer : enPlayer;
  shell = language === 'de' ? deShell : enShell;
  common = language === 'de' ? deCommon : enCommon;
  // A raid would replace the player mid-tour; raids are not what this tour checks.
  await page.evaluate(() => window.lurk.settings.update({ player: { muted: true, followRaids: false } }));
  const [top] = await searchableLiveStreams(page);
  login = top!.broadcaster.login;

  // Twitch's answers, passed through – with an ad marked into a session's playlists while planned.
  twitch = await noteTwitch(app);
  await app.evaluate(({ session }) => {
    const { tourTwitch } = globalThis as unknown as { tourTwitch: TourTwitch };
    const state: TourAds = {
      sessions: 'all',
      start: 0,
      end: 0,
      ushers: [],
      startedAt: 0,
      sessionOf: {},
      twitchAd: {},
      readAt: {},
      audioOf: {},
      audioReads: {},
      fault: { kind: 'none', sessions: 'all', pending: [], frozen: {}, over: [], gone: {}, segments: 0, asked: [] },
      usher: 0,
      refused: [],
      gql: null,
    };
    (globalThis as unknown as { tourAds: TourAds }).tourAds = state;
    const plain = (url: string) => url.split('?')[0]!;
    // How many 404s 'gone' gives each playlist. The background read that follows hls.js's failure
    // gets at most as many (one every 3 s); Lurk gives up reading only after 10 s without an answer.
    const goneTimes = 2;
    // Segment (without query) → its session, from the playlists answered ('gone' and 'segments' spoil them).
    const segmentOf = new Map<string, string>();
    session.defaultSession.protocol.handle('https', async (request) => {
      const url = new URL(request.url);
      const asked = Date.now();
      tourTwitch.asked(request.url);
      // A media playlist of the channel's sessions, and whether the failure set applies to it.
      const type = state.sessionOf[plain(request.url)];
      const fault = state.fault;
      const faulty =
        type !== undefined && fault.kind !== 'none' && (fault.sessions === 'all' || fault.sessions === type);
      if (url.pathname.startsWith('/tour-gone-')) {
        return new Response('', { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
      }
      const segment = segmentOf.get(plain(request.url));
      const spoils = fault.kind === 'gone' || fault.kind === 'segments';
      if (segment !== undefined && spoils && (fault.sessions === 'all' || fault.sessions === segment)) {
        fault.segments++;
        if (fault.kind === 'segments') return Response.error();
        // With the header Twitch's segment hosts send, so the player sees the 404 rather than a refused
        // cross-origin request.
        return new Response('', { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
      }
      if (faulty && fault.kind === 'unanswered' && fault.pending.includes(type)) {
        fault.pending = fault.pending.filter((pending) => pending !== type);
        fault.asked.push({ url: plain(request.url), type, at: asked, spoiled: true });
        return Response.error();
      }
      if (faulty && fault.kind === 'lost') {
        fault.asked.push({ url: plain(request.url), type, at: asked, spoiled: true });
        return Response.error();
      }
      if (faulty && fault.kind === 'gone' && (fault.gone[plain(request.url)] ?? 0) < goneTimes) {
        fault.gone[plain(request.url)] = (fault.gone[plain(request.url)] ?? 0) + 1;
        fault.asked.push({ url: plain(request.url), type, at: asked, spoiled: true });
        return new Response('', { status: 404 });
      }
      if (url.host === 'usher.ttvnw.net' && state.usher !== 0) {
        state.refused.push(/\/api\/channel\/hls\/([^/.]+)\.m3u8$/.exec(url.pathname)?.[1] ?? url.pathname);
        return new Response('', { status: state.usher });
      }
      if (url.host === 'gql.twitch.tv' && state.gql) {
        if (state.gql.status === 0) return Response.error();
        return new Response(state.gql.body, {
          status: state.gql.status,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const response = await tourTwitch.fetch(request);
      const isPlaylist = url.pathname.endsWith('.m3u8');
      if (!isPlaylist || !response.ok) return response;
      const text = await response.text();
      const headers = { 'Content-Type': 'application/vnd.apple.mpegurl' };
      if (url.host === 'usher.ttvnw.net') {
        const token = url.searchParams.get('token') ?? '';
        const type = /"player_type":"(\w+)"/.exec(token)?.[1] ?? (state.ushers.length ? 'popout' : 'embed');
        state.ushers.push(type);
        if (type === 'embed') state.startedAt = Date.now();
        for (const line of text.split('\n')) if (line.startsWith('https://')) state.sessionOf[plain(line)] = type;
        // Twitch's audio-only variant: the address on the line after its stream info.
        const rows = text.split('\n').map((line) => line.trim());
        const audio = rows.findIndex((line) => line.startsWith('#EXT-X-STREAM-INF:') && line.includes('"audio_only"'));
        if (audio >= 0 && rows[audio + 1]?.startsWith('https://')) state.audioOf[plain(rows[audio + 1]!)] = type;
        return new Response(text, { status: 200, headers });
      }
      if (type) {
        state.twitchAd[type] =
          text.includes('CLASS="twitch-stitched-ad"') ||
          text.split('\n').some((line) => line.startsWith('#EXTINF:') && /,\S/.test(line) && !/,live\s*$/.test(line));
        state.readAt[type] = Date.now();
        if (state.audioOf[plain(request.url)]) state.audioReads[type] = (state.audioReads[type] ?? 0) + 1;
        if (segmentOf.size > 5_000) segmentOf.clear();
        for (const line of text.split('\n')) if (line.startsWith('https://')) segmentOf.set(plain(line), type);
      }
      if (faulty && fault.kind === 'frozen') {
        fault.frozen[plain(request.url)] ??= text;
        fault.asked.push({ url: plain(request.url), type, at: asked, spoiled: true });
        return new Response(fault.frozen[plain(request.url)], { status: 200, headers });
      }
      if (faulty && fault.kind === 'ended' && fault.over.includes(plain(request.url))) {
        if (!fault.frozen[plain(request.url)]) {
          // Segments nobody has loaded yet: with all of them loaded, the stream would play to its end.
          const last = text.split('\n').findLast((line) => line.startsWith('https://')) ?? request.url;
          const lost = [1, 2, 3].map((n) => `#EXTINF:2.000,live\n${new URL(`/tour-gone-${n}.ts`, last).href}`);
          fault.frozen[plain(request.url)] = [text.trimEnd(), ...lost, '#EXT-X-ENDLIST', ''].join('\n');
        }
        fault.asked.push({ url: plain(request.url), type, at: asked, spoiled: true });
        return new Response(fault.frozen[plain(request.url)], { status: 200, headers });
      }
      if (faulty && fault.kind === 'adsOnly') {
        fault.asked.push({ url: plain(request.url), type, at: asked, spoiled: true });
        const marked = text
          .split('\n')
          .map((line) => (line.startsWith('#EXTINF:') ? line.replace(/,.*$/, ',Amazon|tour') : line));
        return new Response(marked.join('\n'), { status: 200, headers });
      }
      if (faulty) fault.asked.push({ url: plain(request.url), type, at: asked, spoiled: false });
      const now = Date.now();
      const planned = state.end > now && (state.sessions === 'all' || type === state.sessions);
      if (!planned) return new Response(text, { status: 200, headers });
      // Segments from the ad's start on carry an ad title, with Twitch's ad marker on top. The break is
      // planned in live time; a channel with a broadcast delay dates its segments that much earlier
      // (xQc: 46 s behind, 2026-12-12), so its segments count by when they reach the live edge, or its
      // break would never come while planned – as in adswitch.spec.ts. Up to 10 s behind counts as
      // none, so a channel without a delay is marked as before.
      const lines = text.split('\n');
      const dates = lines.filter((line) => line.startsWith('#EXT-X-PROGRAM-DATE-TIME:'));
      const edge = dates.length > 0 ? Date.parse(dates.at(-1)!.slice(25)) : Number.NaN;
      const delay = Number.isNaN(edge) ? 0 : Math.max(0, now - edge - 10_000);
      let date = 0;
      const out: string[] = [];
      for (const line of lines) {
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
  mkdirSync(screenshots, { recursive: true });
});

test.afterEach(() => filterFailedOnly(page, madeFail));

test.afterAll(async () => {
  // A picture-in-picture window a failed step left open.
  if (page) await leavePictureInPicture(page);
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

// The stream's video, never the clip that may play over it.
const video = () => page.locator('video.stage-video:not(.stage-clip)');
const currentTime = () => video().evaluate((element: HTMLVideoElement) => element.currentTime);
const banners = () => page.locator('.banners');
/** Where the page's focus is: the stream, the ad clip, the stage, or something else. */
const focused = () =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return 'nothing';
    if (active.matches('video.stage-clip')) return 'clip';
    if (active.matches('video.stage-video')) return 'stream';
    if (active.matches('.stage')) return 'stage';
    return active.tagName.toLowerCase();
  });
/** The stream gets the keyboard's focus (a key first, so the focus counts as the keyboard's). */
async function focusStream(): Promise<void> {
  await page.keyboard.press('Shift');
  await video().focus();
  expect(await focused()).toBe('stream');
}

/**
 * Until Twitch shows no ad of its own in either session and Lurk hides nothing, so the next break is
 * the tour's. On PGL's tournament stream (CI and locally, 2026-11-24) Twitch's ads came every few
 * minutes: one in the second source keeps it from taking over, one already hidden absorbs the tour's
 * break into itself (and Lurk rightly counts it once).
 */
async function twitchAdsOver(): Promise<void> {
  await afterPreviousBreak();
  await expect
    .poll(
      async () => {
        const { twitchAd, readAt } = await ads();
        const now = Date.now();
        // Only the sessions Lurk still reads: one it dropped would keep its last answer forever
        // (Windows CI, 2026-12-08). Otherwise the failure says what it waited for.
        const read = ['embed', 'popout'].filter((type) => now - (readAt[type] ?? 0) < 10_000);
        const busy = read.filter((type) => twitchAd[type] !== false);
        const hiding = ((await banners().textContent()) ?? '').includes(player.midrollTitle);
        if (read.length > 0 && busy.length === 0 && !hiding) return 'clear';
        return `read: ${read.join('+') || 'none'}; Twitch's own ad in: ${busy.join('+') || 'none'}; hiding: ${hiding}`;
      },
      { timeout: 180_000, message: "Twitch's own ads to end" },
    )
    .toBe('clear');
}

test('a stream plays, and its second source is opened in the background', async () => {
  await playFromSearch(page, twitch, login);
  await expect.poll(currentTime, { timeout: 60_000 }).toBeGreaterThan(2);
  // The first session asks as "embed", the second source as "popout" – once more for each new start
  // when the player asked Twitch again (CI, 2026-11-24).
  await expect
    .poll(
      async () => {
        const ushers = (await ads()).ushers;
        return (
          ushers.length > 0 &&
          ushers.length % 2 === 0 &&
          ushers.every((type, i) => type === (i % 2 ? 'popout' : 'embed'))
        );
      },
      { timeout: 20_000 },
    )
    .toBe(true);
});

test('a stream that stood still unseen goes on at the live edge, and a break meanwhile does not count', async () => {
  test.setTimeout(300_000);
  // Under Playwright a page always counts as visible, so the tour does what Chromium does to a muted stream
  // when its window goes out of sight and comes back: that part is imitated, the way back to live is not.
  const setUnseen = (unseen: boolean) =>
    video().evaluate((element: HTMLVideoElement, unseen) => {
      if (unseen) Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      else delete (document as { hidden?: boolean }).hidden;
      document.dispatchEvent(new Event('visibilitychange'));
      if (unseen) element.pause();
      else void element.play();
    }, unseen);
  /** How far the picture is from the end of the stream, as hls.js knows it. */
  const behind = () => video().evaluate((element: HTMLVideoElement) => element.seekable.end(0) - element.currentTime);
  await twitchAdsOver();
  const before = { behind: await behind(), breaks: (await blockerTotals()).adBreaks };
  await setUnseen(true);
  const stood = await currentTime();
  await planAd('all', 10);
  // Until the break has left the playlists and enough of the stream has followed it.
  await page.waitForTimeout(60_000);
  expect(await currentTime(), 'the stream stands still').toBeCloseTo(stood, 0);
  expect(await behind(), 'the stream has gone on without the picture').toBeGreaterThan(before.behind + 10);
  expect((await blockerTotals()).adBreaks, 'breaks counted meanwhile').toBe(before.breaks);
  await setUnseen(false);
  await expect.poll(behind, { timeout: 10_000 }).toBeLessThan(before.behind + 5);
  const back = await currentTime();
  await expect.poll(currentTime, { timeout: 20_000 }).toBeGreaterThan(back + 3);
  expect(await behind(), 'it stays there').toBeLessThan(before.behind + 5);
});

test('a stream the viewer has paused stays so through a break, without a notice', async () => {
  test.setTimeout(300_000);
  const isPaused = () => video().evaluate((element: HTMLVideoElement) => element.paused);
  await twitchAdsOver();
  const before = { source: await videoSource(), ...(await blockerTotals()) };
  await video().evaluate((element: HTMLVideoElement) => element.pause());
  const stood = await currentTime();
  await planAd('all', 20);
  // While the break runs, and once every session has the stream again.
  for (const wait of [12_000, 20_000]) {
    await page.waitForTimeout(wait);
    expect(await isPaused(), 'the stream stays paused').toBe(true);
    expect(await currentTime(), 'its picture stands').toBeCloseTo(stood, 0);
    await expect(banners()).not.toContainText(player.midrollTitle);
  }
  await video().evaluate((element: HTMLVideoElement) => element.play());
  await expect.poll(currentTime, { timeout: 20_000 }).toBeGreaterThan(stood + 5);
  expect(await isPaused()).toBe(false);
  await expect(banners()).not.toContainText(player.midrollTitle);
  // Neither hidden nor avoided, though the filter had the break to take out.
  const after = await blockerTotals();
  expect(after.adBreaks, 'breaks counted').toBe(before.adBreaks);
  expect(after.adSegments, 'ad segments taken out').toBeGreaterThan(before.adSegments);
  expect(await videoSource(), 'the stream as it was attached').toBe(before.source);
});

test('with ads only in the first session, the stream goes on from the second source', async () => {
  test.setTimeout(300_000);
  // Twitch's own ad in either session would decide the break instead of the tour (see twitchAdsOver).
  await twitchAdsOver();
  const source = () => video().evaluate((element: HTMLVideoElement) => element.currentSrc);
  const before = await source();
  // The ad goes into the session that plays: each switch of the player's newest session moves it
  // to the other one. The log's newest entry marks what came before.
  const { startedAt } = await ads();
  const earlier = await page.evaluate(() => window.lurk.blocker.state());
  const switches = earlier.entries.filter(
    (entry) => entry.detail.kind === 'switch' && Date.parse(entry.at) >= startedAt,
  ).length;
  const mark = earlier.entries[0]?.id ?? 0;
  await planAd(switches % 2 ? 'popout' : 'embed', 30);
  await expect(page.getByRole('status').filter({ hasText: player.sourceSwitched })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(screenshots, 'player-zweite-quelle.png') });
  expect(await source()).not.toBe(before);
  await expect(banners()).not.toContainText(player.midrollTitle);
  const switched = await currentTime();
  await expect.poll(currentTime, { timeout: 20_000 }).toBeGreaterThan(switched + 1);
  const state = await page.evaluate(() => window.lurk.blocker.state());
  // A switch for this ad, not an older one.
  expect(state.entries.some((entry) => entry.detail.kind === 'switch' && entry.id > mark)).toBe(true);
  // Wait for the planned ad and the toast to pass before the next step.
  await expect.poll(async () => (await ads()).end < Date.now(), { timeout: 60_000 }).toBe(true);
  await expect(page.locator('.toast.is-visible')).toHaveCount(0, { timeout: 10_000 });
});

test('a mid-roll is hidden once it is reached, a clip plays, then the stream goes on', async () => {
  test.setTimeout(480_000);
  await twitchAdsOver();
  const totals = (await page.evaluate(() => window.lurk.blocker.state())).totals;
  const before = totals.adBreaks;
  const clip = page.locator('.stage-clip.is-visible');
  // A popular clip of the channel takes the stage (the dimmed preview until it plays). When Twitch
  // gives no clip, the dimmed preview stays for that break (as on macOS, CI 2026-11-24); a second
  // break asks again.
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt > 1) await twitchAdsOver();
    // Keyboard focus on the stream when the break begins goes to the clip once it plays (part 9a).
    await focusStream();
    await planAd('all', 45);
    await expect(banners()).toContainText(player.midrollTitle, { timeout: 30_000 });
    const shown = await clip
      .waitFor({ timeout: 25_000 })
      .then(() => true)
      .catch(() => false);
    if (shown) break;
    await expect(banners()).not.toContainText(player.midrollTitle, { timeout: 90_000 });
  }
  await expect(clip).toBeVisible();
  await expect(banners()).toContainText(player.clipDetail.split('{{')[0]!.trim());
  await expect.poll(focused, { message: 'the focus once the clip plays' }).toBe('clip');
  expect(await clip.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
  await page.screenshot({ path: path.join(screenshots, 'player-werbung-clip.png') });
  // The hidden stream cannot be started meanwhile (part 9a): it is out of the Tab order (inert), and
  // a start from elsewhere – a key on it, the picture-in-picture window, the system's media keys – is
  // paused again at once.
  await expect(video()).toHaveAttribute('inert');
  const hidden = () =>
    banners()
      .textContent()
      .then((text) => (text ?? '').includes(player.midrollTitle));
  await page.locator('video.stage-clip').focus();
  await page.keyboard.press('Shift+Tab');
  const reached = await video().evaluate((element) => document.activeElement === element);
  expect(await hidden(), 'the break still hidden after Shift+Tab').toBe(true);
  expect(reached, 'Shift+Tab from the clip on the hidden stream').toBe(false);
  // Lurk moves the focus off the stream when the break begins (above): Chromium would leave it there
  // (no focus fixup for `inert`), and its keys would still reach it. Should anything focus it again –
  // focus() does focus an inert video in Electron –, Space on it – Chromium's own controls start a
  // focused video with it, on every system –, then play() as the picture-in-picture window and the
  // media keys call it: each start reaches the guard ('play' fires) and is paused again.
  await video().evaluate((element: HTMLVideoElement) => {
    const starts = { count: 0 };
    element.addEventListener('play', () => starts.count++);
    (window as unknown as { tourStarts: typeof starts }).tourStarts = starts;
    element.focus();
  });
  const starts = () => page.evaluate(() => (window as unknown as { tourStarts: { count: number } }).tourStarts.count);
  const paused = () => video().evaluate((element: HTMLVideoElement) => element.paused);
  await page.keyboard.press('Space');
  await page.waitForTimeout(500);
  const afterSpace = { starts: await starts(), paused: await paused(), hidden: await hidden() };
  test.info().annotations.push({ type: 'Space on the hidden stream', description: JSON.stringify(afterSpace) });
  expect(afterSpace.hidden, 'the break still hidden after Space').toBe(true);
  expect(afterSpace.starts, 'Space started the hidden stream (and reached the guard)').toBeGreaterThan(0);
  expect(afterSpace.paused, 'the hidden stream after Space').toBe(true);
  await video().evaluate((element: HTMLVideoElement) => element.play().catch(() => undefined));
  await page.waitForTimeout(500);
  const afterPlay = { starts: await starts(), paused: await paused(), hidden: await hidden() };
  expect(afterPlay.hidden, 'the break still hidden after play()').toBe(true);
  expect(afterPlay.starts, 'play() started the hidden stream').toBeGreaterThan(afterSpace.starts);
  expect(afterPlay.paused, 'the hidden stream after play()').toBe(true);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // Picture-in-picture is the stream's alone: the clip has none of its own. In it, the window keeps
  // the hidden stream's paused picture (unlike macOS, whose one player shows the clip there), and a
  // start from the window's button – play(), as above – is paused again at once.
  await expect(page.locator('video.stage-clip')).toHaveJSProperty('disablePictureInPicture', true);
  await enterPictureInPicture(page);
  await video().evaluate((element: HTMLVideoElement) => element.play().catch(() => undefined));
  await page.waitForTimeout(500);
  const inWindow = { starts: await starts(), paused: await paused(), hidden: await hidden() };
  expect(inWindow.hidden, 'the break still hidden after play() in picture-in-picture').toBe(true);
  expect(inWindow.starts, 'play() in picture-in-picture started the hidden stream').toBeGreaterThan(afterPlay.starts);
  expect(inWindow.paused, 'the hidden stream in picture-in-picture after play()').toBe(true);
  expect(await pictureInPicture(page)).toEqual({ stream: true, open: true, left: 0 });
  // A change of the preferred quality applies from the next clip, as on macOS: the clip on screen
  // stays – unless it ends or fails, or the break ends, meanwhile.
  await page.locator('video.stage-clip').evaluate((element: HTMLVideoElement) => {
    const watch = { element, over: false };
    const over = () => {
      watch.over = true;
    };
    element.addEventListener('ended', over);
    element.addEventListener('error', over);
    (window as unknown as { tourClip: typeof watch }).tourClip = watch;
  });
  await page.evaluate(() => window.lurk.settings.update({ player: { quality: '160' } }));
  await page.waitForTimeout(4_000);
  const outcome = await page.evaluate((title) => {
    const { element, over } = (window as unknown as { tourClip: { element: HTMLVideoElement; over: boolean } })
      .tourClip;
    if (document.querySelector('video.stage-clip') === element) return 'kept';
    if (over) return 'ended or failed meanwhile';
    if (!(document.querySelector('.banners')?.textContent ?? '').includes(title)) return 'break over meanwhile';
    return 'replaced';
  }, player.midrollTitle);
  test.info().annotations.push({ type: 'clip after the quality change', description: outcome });
  expect(outcome, 'the clip on screen after a change of the preferred quality').not.toBe('replaced');
  await page.evaluate(() => window.lurk.settings.update({ player: { quality: 'auto' } }));
  // After the break the stream goes on at the live edge, the clip and the banner go.
  await expect(banners()).not.toContainText(player.midrollTitle, { timeout: 90_000 });
  await expect(page.locator('.stage-clip')).toHaveCount(0);
  // Timed from the stream's picture: when the break ends with the second source taking over, that
  // source is attached anew, starts at 0 and jumps to its live edge before a frame plays.
  await expect(video()).toHaveClass(/is-visible/, { timeout: 30_000 });
  await expect.poll(currentTime, { timeout: 10_000 }).toBeGreaterThan(0);
  const resumed = await currentTime();
  await expect.poll(currentTime, { timeout: 20_000 }).toBeGreaterThan(resumed + 1);
  // The stream plays on in its picture-in-picture window, which it never left.
  expect(await pictureInPicture(page), 'picture-in-picture after the break').toEqual({
    stream: true,
    open: true,
    left: 0,
  });
  await leavePictureInPicture(page);
  await expect(page.locator('.toast.is-visible')).toHaveCount(0, { timeout: 10_000 });
  const state = await page.evaluate(() => window.lurk.blocker.state());
  // At least this break; when the second source turns clear first, the switch counts as one more
  // (as on macOS).
  expect(state.totals.adBreaks).toBeGreaterThanOrEqual(before + 1);
  expect(state.entries.some((entry) => entry.detail.kind === 'skip')).toBe(true);
  // The filter removed the break's segments from what plays (what the steps on failures compare with).
  expect(state.totals.adSegments).toBeGreaterThan(totals.adSegments);
});

test('without clips, the dimmed preview shows during the break', async () => {
  test.setTimeout(300_000);
  await twitchAdsOver();
  await page.evaluate(() => window.lurk.settings.update({ blocker: { adFillClips: false } }));
  // Keyboard focus on the stream when the break begins goes to the stage (part 9a): Chromium would
  // leave it on the inert stream, whose keys would still reach it.
  await focusStream();
  await planAd('all', 30);
  await expect(banners()).toContainText(player.midrollTitle, { timeout: 40_000 });
  await expect(page.locator('.ad-backdrop')).toBeVisible();
  await expect(banners()).toContainText(player.midrollDetail);
  await expect(page.locator('.stage-clip')).toHaveCount(0);
  expect(await focused(), 'the focus during the break').toBe('stage');
  // The ring inside the stage's edge, drawn over the preview that fills it.
  expect(
    await page.locator('.stage').evaluate((element) => {
      const ring = getComputedStyle(element, '::after');
      return { visible: element.matches(':focus-visible'), style: ring.outlineStyle, offset: ring.outlineOffset };
    }),
  ).toEqual({ visible: true, style: 'solid', offset: '-2px' });
  await page.screenshot({ path: path.join(screenshots, 'player-werbung-fokus.png') });
  await expect(banners()).not.toContainText(player.midrollTitle, { timeout: 60_000 });
  // Back to the stream once it shows again.
  await expect.poll(focused, { message: 'the focus after the break' }).toBe('stream');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.evaluate(() => window.lurk.settings.update({ blocker: { adFillClips: true } }));
});

test('the shield keeps the bar, its popover and the chosen quality when switched', async () => {
  const stage = page.getByRole('region', { name: player.player });
  await stage.hover();
  // Choose a fixed quality through the system menu (the tour picks the second entry).
  await app.evaluate(({ Menu }) => {
    const original = Menu.buildFromTemplate;
    Menu.buildFromTemplate = ((template: Electron.MenuItemConstructorOptions[]) => {
      Menu.buildFromTemplate = original;
      const items = template.filter((item) => item.type !== 'separator');
      return {
        popup: (options: Electron.PopupOptions = {}) => {
          (items[1]?.click as (() => void) | undefined)?.();
          options.callback?.();
        },
      } as unknown as Electron.Menu;
    }) as typeof Menu.buildFromTemplate;
  });
  const quality = page.getByTitle(player.quality);
  await quality.click();
  await expect(quality).not.toContainText(player.auto, { timeout: 10_000 });
  const chosen = (await quality.textContent())!.trim();
  const shield = page.getByRole('button', { name: player.blocker.name, exact: true });
  await shield.click();
  const popover = page.getByRole('dialog', { name: player.blocker.name });
  const source = () => video().evaluate((element: HTMLVideoElement) => element.currentSrc);
  const before = await source();
  await popover.getByRole('switch', { name: player.blocker.name }).click();
  await expect.poll(source, { timeout: 30_000 }).not.toBe(before);
  await expect(popover).toBeVisible();
  await expect(popover).toContainText(player.blocker.offDetail);
  await expect(quality).toHaveText(chosen);
  await popover.getByRole('switch', { name: player.blocker.name }).click();
  await expect(popover).toContainText(player.blocker.onDetail);
  await expect(quality).toHaveText(chosen);
  await page.keyboard.press('Escape');
});

// Failures (part 9a). The stream's video element gets a new source with every new start of the stream.
const videoSource = () => video().evaluate((element: HTMLVideoElement) => element.currentSrc);
const blockerTotals = async () => (await page.evaluate(() => window.lurk.blocker.state())).totals;

/** The blocker log's newest entry, to tell what comes after it. */
const logMark = async () => (await page.evaluate(() => window.lurk.blocker.state())).entries[0]?.id ?? 0;

/** When the stream went on from the other source since `mark` (the log's 'switch' entries, newest first). */
const switchTimes = async (mark: number) =>
  (await page.evaluate(() => window.lurk.blocker.state())).entries
    .filter((entry) => entry.detail.kind === 'switch' && entry.id > mark)
    .map((entry) => entry.at);

const switchedSince = async (mark: number) => (await switchTimes(mark)).length > 0;

/**
 * Until the second source is read and has no ad of Twitch's, so the stream goes on from it at the
 * break. Lurk reads it within 30 s; Twitch's own ads on it are waited out as in twitchAdsOver – a
 * second session opened anew can start with a pre-roll of several ads (two, over 30 s, read by Lurk
 * every second meanwhile; 2026-12-12). Only when Lurk's read shows Twitch's own ad there does the
 * step get up to 180 s more for it, so a step's own setTimeout is its budget otherwise.
 */
async function secondSourceReady(): Promise<void> {
  const secondSource = async () => {
    const { readAt, twitchAd } = await ads();
    if (Date.now() - (readAt['popout'] ?? 0) >= 5_000) return 'not read';
    return twitchAd['popout'] === false ? 'ready' : "Twitch's own ad";
  };
  let seen = await secondSource();
  await expect
    .poll(async () => (seen = await secondSource()), { timeout: 30_000, message: 'the second source to be read' })
    .not.toBe('not read');
  if (seen === 'ready') return;
  test.setTimeout(test.info().timeout + 180_000);
  await expect
    .poll(secondSource, { timeout: 180_000, message: "the second source to be read, without Twitch's own ad" })
    .toBe('ready');
}

/** The shield's switch off and on again: the first session plays anew, the second source opens anew. */
async function shieldOffAndOn(): Promise<void> {
  await page.getByRole('region', { name: player.player }).hover();
  await page.getByRole('button', { name: player.blocker.name, exact: true }).click();
  const popover = page.getByRole('dialog', { name: player.blocker.name });
  for (const detail of [player.blocker.offDetail, player.blocker.onDetail]) {
    const before = await videoSource();
    await popover.getByRole('switch', { name: player.blocker.name }).click();
    await expect(popover).toContainText(detail);
    await expect.poll(videoSource, { timeout: 30_000 }).not.toBe(before);
  }
  await page.keyboard.press('Escape');
  const started = await currentTime();
  await expect.poll(currentTime, { timeout: 60_000 }).toBeGreaterThan(started + 1);
}

test('a playlist request without an answer is asked again, and the stream plays on', async () => {
  test.setTimeout(300_000);
  await twitchAdsOver();
  const before = await videoSource();
  await setFault('unanswered');
  // hls.js asks the playlist that plays again after 1 s (before part 9a it gave it up at once); the
  // background read of the other session asks again only after 3 s.
  await expect
    .poll(
      async () => {
        const { asked } = (await ads()).fault;
        return asked.some(
          (first, index) =>
            first.spoiled &&
            asked
              .slice(index + 1)
              .some((next) => next.url === first.url && !next.spoiled && next.at - first.at < 2_500),
        );
      },
      { timeout: 30_000, message: 'the unanswered playlist to be asked again within 2.5 s' },
    )
    .toBe(true);
  await setFault('none');
  // No new start, no error: the stream simply goes on.
  expect(await videoSource()).toBe(before);
  const now = await currentTime();
  await expect.poll(currentTime, { timeout: 20_000 }).toBeGreaterThan(now + 1);
  await expect(page.getByText(player.failedTitle)).toHaveCount(0);
});

test('when the second source fails, the stream goes back to the first, and the second stays closed', async () => {
  test.setTimeout(420_000);
  // The first session plays (the shield's switch starts it anew), and the second source opens anew.
  await shieldOffAndOn();
  await twitchAdsOver();
  await secondSourceReady();
  const first = await videoSource();
  await planAd('embed', 30);
  await expect(page.getByRole('status').filter({ hasText: player.sourceSwitched })).toBeVisible({ timeout: 30_000 });
  await expect.poll(videoSource).not.toBe(first);
  const second = await videoSource();
  // Once the break is over, the first source's edge is ad-free, so the ladder hides nothing.
  await expect.poll(async () => (await ads()).end < Date.now(), { timeout: 60_000 }).toBe(true);
  const sessions = (await ads()).ushers.filter((type) => type === 'popout').length;
  // The second source's playlist stops growing: after 30 s a failure, and the stream plays from the
  // first source again – silently, as on macOS.
  await setFault('frozen', 'popout');
  await expect.poll(videoSource, { timeout: 90_000 }).not.toBe(second);
  const back = await app.evaluate(() => Date.now());
  await setFault('none');
  const restarted = await currentTime();
  await expect.poll(currentTime, { timeout: 60_000 }).toBeGreaterThan(restarted + 1);
  await expect(page.getByText(player.failedTitle)).toHaveCount(0);
  // Unlike macOS, the second source stays closed (DESIGN.md): no new session, and the old one is no
  // longer read (its reader would ask every 3 s).
  await page.waitForTimeout(30_000);
  const { ushers, readAt } = await ads();
  expect(ushers.filter((type) => type === 'popout').length).toBe(sessions);
  expect(readAt['popout'] ?? 0).toBeLessThan(back + 5_000);
  await expect(page.getByText(player.failedTitle)).toHaveCount(0);
});

/** The stream's picture height, time and frames since it was attached, as its video element reports them. */
const media = () =>
  video().evaluate((element: HTMLVideoElement) => ({
    height: element.videoHeight,
    time: element.currentTime,
    frames: element.getVideoPlaybackQuality().totalVideoFrames,
  }));

test('"Nur Audio" chosen while the second source plays: the sound alone from the first source once its break is over', async () => {
  test.setTimeout(420_000);
  // The first session plays (the shield's switch starts it anew), and the second source opens anew.
  await shieldOffAndOn();
  const quality = page.getByTitle(player.quality);
  await page.getByRole('region', { name: player.player }).hover();
  // The quality chosen earlier in this tour, chosen again at the end for the steps after this one.
  const shown = ((await quality.textContent()) ?? '').trim();
  const chosen = shown.startsWith(player.auto) ? player.auto : shown;
  // First while the first source is still in the break the second source avoids, then after it.
  for (const inBreak of [true, false]) {
    await twitchAdsOver();
    await secondSourceReady();
    const first = await videoSource();
    const mark = await logMark();
    await planAd('embed', inBreak ? 45 : 30);
    await expect(page.getByRole('status').filter({ hasText: player.sourceSwitched })).toBeVisible({ timeout: 30_000 });
    await expect.poll(videoSource).not.toBe(first);
    const second = await videoSource();
    // The switch is logged (the log is written through the main process, the toast may come first).
    await expect.poll(() => switchedSince(mark)).toBe(true);
    const switched = await logMark();
    if (!inBreak) {
      // The break is over and the first source's edge has content again: the stream stays on the
      // second source, as on macOS (nothing calls it back) ...
      await expect.poll(async () => (await ads()).end < Date.now(), { timeout: 60_000 }).toBe(true);
      await page.waitForTimeout(10_000);
      expect(await videoSource()).toBe(second);
    }
    const reads = (await ads()).audioReads['embed'] ?? 0;
    await chooseQuality(app, page, player.audioOnly);
    await page.getByRole('region', { name: player.player }).hover();
    await expect(quality).toHaveText(player.audioOnly);
    if (inBreak) {
      // ... and while the first source's break lasts, the second source plays on, with its picture.
      await page.waitForTimeout(3_000);
      expect((await ads()).end - Date.now(), 'the first source still in its break').toBeGreaterThan(5_000);
      expect(await videoSource()).toBe(second);
      expect((await media()).height).toBeGreaterThan(0);
      await expect.poll(async () => (await ads()).end < Date.now(), { timeout: 60_000 }).toBe(true);
    }
    // The first source plays again – at once when chosen after the break, within seconds of its end
    // when chosen in it: its audio-only playlist, read again and again, the time moving, no picture.
    await expect.poll(videoSource, { timeout: inBreak ? 30_000 : 5_000 }).not.toBe(second);
    await expect
      .poll(async () => (await ads()).audioReads['embed'] ?? 0, {
        timeout: 20_000,
        message: "reads of the first session's audio-only playlist",
      })
      .toBeGreaterThan(reads + 1);
    const start = await media();
    await expect.poll(async () => (await media()).time, { timeout: 20_000 }).toBeGreaterThan(start.time + 2);
    const now = await media();
    expect({ height: now.height, frames: now.frames }).toEqual({ height: 0, frames: 0 });
    // Going back avoids no break: no switch logged (which comes with the toast), as with the macOS
    // app's applyQuality; the bar still says "Nur Audio".
    expect(await switchedSince(switched), 'a switch logged for going back').toBe(false);
    await page.getByRole('region', { name: player.player }).hover();
    await expect(quality).toHaveText(player.audioOnly);
    // The picture again, in the quality chosen before.
    await chooseQuality(app, page, chosen);
    await expect(quality).toContainText(chosen);
    await expect.poll(async () => (await media()).height, { timeout: 30_000 }).toBeGreaterThan(0);
  }
});

test('a filter that starts afresh at a break asks again every 1.5 s until there is content', async () => {
  test.setTimeout(300_000);
  await twitchAdsOver();
  const totals = await blockerTotals();
  await page.getByRole('region', { name: player.player }).hover();
  await page.getByRole('button', { name: player.blocker.name, exact: true }).click();
  const popover = page.getByRole('dialog', { name: player.blocker.name });
  const toggle = popover.getByRole('switch', { name: player.blocker.name });
  const filtered = await videoSource();
  await toggle.click();
  await expect(popover).toContainText(player.blocker.offDetail);
  await expect.poll(videoSource, { timeout: 30_000 }).not.toBe(filtered);
  // From now on every segment of both sessions is an ad: switched on again, the filter starts afresh
  // and leaves nothing of the playlist (the second source has nothing to switch to either).
  await setFault('adsOnly');
  const unfiltered = await videoSource();
  const on = await app.evaluate(() => Date.now());
  await toggle.click();
  await expect(popover).toContainText(player.blocker.onDetail);
  await expect.poll(videoSource, { timeout: 30_000 }).not.toBe(unfiltered);
  const waiting = await videoSource();
  await page.keyboard.press('Escape');
  // Content again in the first session, well before the 12 s are up; the second still has only ads,
  // so the stream goes on from the first.
  await page.waitForTimeout(8_000);
  const { asked } = (await ads()).fault;
  await setFault('adsOnly', 'popout');
  // The playlist that plays was asked again and again, 1.5 s after each answer, before hls.js got it
  // (hls.js itself would switch to another variant after an empty one: a run of one).
  const requests = asked.filter((entry) => entry.type === 'embed' && entry.at >= on);
  let run = 1;
  let longest = 1;
  for (let i = 1; i < requests.length; i++) {
    const gap = requests[i]!.at - requests[i - 1]!.at;
    run = requests[i]!.url === requests[i - 1]!.url && gap >= 1_400 && gap <= 4_000 ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  // Each playlist by a letter of its own (their names are long tokens).
  const names = [...new Set(requests.map((entry) => entry.url))];
  test.info().annotations.push({
    type: 'requests of the first session while only ads came',
    description: requests
      .map((entry) => `${entry.at - on} ms ${String.fromCharCode(65 + names.indexOf(entry.url))}`)
      .join(', '),
  });
  expect(longest, 'the same playlist asked again about every 1.5 s').toBeGreaterThanOrEqual(4);
  // The stream goes on with content, without a new start (nothing failed), and the filter prunes.
  await expect.poll(currentTime, { timeout: 90_000 }).toBeGreaterThan(0);
  const started = await currentTime();
  await expect.poll(currentTime, { timeout: 30_000 }).toBeGreaterThan(started + 1);
  await setFault('none');
  expect(await videoSource()).toBe(waiting);
  await expect(page.getByText(player.failedTitle)).toHaveCount(0);
  expect((await blockerTotals()).adSegments).toBeGreaterThan(totals.adSegments);
});

test('a failure while the filter prunes plays the stream on unfiltered', async () => {
  test.setTimeout(300_000);
  await twitchAdsOver();
  // The first session plays (the shield's switch starts it anew), and the filter prunes.
  await shieldOffAndOn();
  const before = await videoSource();
  // Its playlist stops growing: after 30 s Lurk counts that as a failure (AVPlayer's rule), and while
  // the filter prunes, as on macOS, as the filter's – the stream starts again, unfiltered.
  await setFault('frozen', 'embed');
  // As on macOS, a warning says so (7 s, with the warning symbol).
  await expect(page.getByRole('status').filter({ hasText: player.blockerFailed })).toBeVisible({ timeout: 90_000 });
  madeFail += 1;
  await expect(page.locator('.toast.is-visible .toast-icon.is-error')).toBeVisible();
  await page.screenshot({ path: path.join(screenshots, 'player-ungefiltert.png') });
  await expect.poll(videoSource, { timeout: 30_000 }).not.toBe(before);
  await setFault('none');
  const restarted = await currentTime();
  await expect.poll(currentTime, { timeout: 60_000 }).toBeGreaterThan(restarted + 1);
  await expect(page.getByText(player.failedTitle)).toHaveCount(0);
  await expect(page.locator('.toast.is-visible')).toHaveCount(0, { timeout: 10_000 });
});

test('unfiltered stays so after the shield: a break is hidden, none of its segments removed', async () => {
  test.setTimeout(300_000);
  // The macOS app's blockerFailed: the shield's switch does not reset it.
  await shieldOffAndOn();
  await twitchAdsOver();
  const totals = await blockerTotals();
  await planAd('all', 30);
  await expect(banners()).toContainText(player.midrollTitle, { timeout: 40_000 });
  await expect(banners()).not.toContainText(player.midrollTitle, { timeout: 90_000 });
  const after = await blockerTotals();
  expect(after.adBreaks).toBeGreaterThan(totals.adBreaks);
  expect(after.adSegments).toBe(totals.adSegments);
});

/** The error screen's line under its title. */
const errorText = () => page.getByRole('region', { name: player.player }).locator('.empty-state-text');

/**
 * "Erneut versuchen" with Twitch's refusal set, until the error screen names `text`. Twitch's own
 * refusal of the channel query ("service error") or no answer is asked again, as a person would – up
 * to three times.
 */
async function errorNames(text: string): Promise<void> {
  const twitchSays = player.twitchSays.split('{{')[0]!;
  const twitchsOwn = (said: string) => said === '' || said.startsWith(twitchSays) || said === common.connectionFailed;
  for (let attempt = 1; ; attempt++) {
    await page.getByRole('button', { name: player.retry }).click();
    const named = await expect(errorText())
      .toHaveText(text, { timeout: 30_000 })
      .then(() => true)
      .catch(() => false);
    if (named) return;
    const said =
      (await errorText()
        .textContent({ timeout: 1_000 })
        .catch(() => null)) ?? '';
    if (attempt >= 3 || !twitchsOwn(said)) {
      await expect(errorText(), 'the error screen').toHaveText(text);
    }
  }
}

test('a live playlist that stops growing ends in the error screen after 30 s; a session Twitch refuses names its answer; "Erneut versuchen" plays again', async () => {
  test.setTimeout(300_000);
  await twitchAdsOver();
  const frozenAt = await setFault('frozen');
  const failed = page.getByText(player.failedTitle);
  // Lurk counts from the playlist's last new segment, which may have come up to one segment (2 s)
  // before the freeze: not before 30 s of standstill, with a margin for that.
  await page.waitForTimeout(25_000);
  await expect(failed).toHaveCount(0);
  // Unfiltered and on the first source, nothing else is left: the error screen. (From the second
  // source, the first plays once more and stands still too.)
  await expect(failed).toBeVisible({ timeout: 90_000 });
  const shownAt = await app.evaluate(() => Date.now());
  expect(shownAt - frozenAt).toBeGreaterThanOrEqual(26_000);
  // A playback failure names no cause: the title and "Erneut versuchen" alone (part 9a).
  await expect(errorText()).toHaveCount(0);
  await page.screenshot({ path: path.join(screenshots, 'player-fehler.png') });
  await setFault('none');
  // A new session that Twitch refuses: the error screen names its answer, in the macOS app's words –
  // the playlist service's in the page itself, the GraphQL interface's through the main process.
  await setUsher(403);
  await errorNames(player.restricted);
  await setUsher(500);
  await errorNames(player.httpError.replace('{{code}}', '500'));
  await expect(failed).toBeVisible();
  await page.screenshot({ path: path.join(screenshots, 'player-fehler-http.png') });
  await setUsher(0);
  await setGql({ status: 502, body: '' });
  await errorNames(player.httpError.replace('{{code}}', '502'));
  await setGql({ status: 200, body: JSON.stringify({ errors: [{ message: 'tour refusal' }] }) });
  await errorNames(player.twitchSays.replace('{{message}}', 'tour refusal'));
  // No answer at all (no connection): said as every list says it.
  await setGql({ status: 0, body: '' });
  await errorNames(common.connectionFailed);
  await setGql(null);
  await playsAgain(page, twitch, login);
});

test('a stream whose segments get no answer ends in the error screen, without a cause; "Erneut versuchen" plays again', async () => {
  test.setTimeout(300_000);
  await twitchAdsOver();
  const lostAt = await setFault('segments');
  const failed = page.getByText(player.failedTitle);
  // hls.js gets over one bad segment by itself, but only after 32 s: no error that early.
  await page.waitForTimeout(40_000);
  await expect(failed).toHaveCount(0);
  // After 45 s nothing else is left, unfiltered and on the first source. (From the second source, the
  // first is tried for as long.)
  await expect(failed).toBeVisible({ timeout: 120_000 });
  const shownAt = await app.evaluate(() => Date.now());
  expect(shownAt - lostAt).toBeGreaterThanOrEqual(45_000);
  const { asked, segments } = (await ads()).fault;
  test.info().annotations.push({
    type: 'without segments',
    description:
      `the error after ${((shownAt - lostAt) / 1000).toFixed(1)} s; ${segments} segment requests without an ` +
      `answer, ${asked.length} playlist requests answered`,
  });
  expect(segments).toBeGreaterThan(0);
  // A playback failure names no cause: the title and "Erneut versuchen" alone (D9).
  await expect(errorText()).toHaveCount(0);
  await setFault('none');
  await playsAgain(page, twitch, login);
});

test('after "Erneut versuchen" the channel stays unfiltered', async () => {
  test.setTimeout(300_000);
  await twitchAdsOver();
  const totals = await blockerTotals();
  await planAd('all', 30);
  await expect(banners()).toContainText(player.midrollTitle, { timeout: 40_000 });
  await expect(banners()).not.toContainText(player.midrollTitle, { timeout: 90_000 });
  expect((await blockerTotals()).adSegments).toBe(totals.adSegments);
});

/**
 * The first source plays: the shield's switch starts it anew – once more when Twitch's own ad sent the
 * stream on to the second source meanwhile.
 */
async function firstSourcePlays(): Promise<void> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const mark = await logMark();
    await shieldOffAndOn();
    if (!(await switchedSince(mark))) return;
  }
  expect(false, 'the first source to play without a switch to the second').toBe(true);
}

/**
 * As planAd('all'), for a break to be hidden on the first source, which plays: the second source gets
 * the ad first, and the first only once Lurk has read it on the second. Planned for both at once,
 * Lurk's last read of the second source (one every 3 s) can be from just before the plan, without an
 * ad; the first source's next answer then brings an ad that is already reached (it starts adLeadMs
 * back), and Lurk – rightly, by what it knows – goes on from the second source and hides the break
 * there. Most likely that failed the next step on Windows CI (2026-12-12): its log shows no times,
 * but the same order forced on macOS fails at the same check. With Twitch's own breaks the ad comes
 * to the live edge some 17 s before playback reaches it, and the second source is read several times
 * in between.
 *
 * Returns the order in words, for the messages of the checks that no switch came.
 */
async function planAdOnBoth(seconds: number): Promise<string> {
  const planned = await planAd('popout', seconds);
  // Two reads: the first is noted when it is answered, before Lurk has it; the second is asked only
  // once Lurk has taken the first in.
  const reads = new Set<number>();
  await expect
    .poll(
      async () => {
        const readAt = (await ads()).readAt['popout'] ?? 0;
        if (readAt > planned) reads.add(readAt);
        return reads.size;
      },
      { timeout: 30_000, message: 'the second source to be read twice with the ad' },
    )
    .toBeGreaterThanOrEqual(2);
  const both = await app.evaluate(() => {
    (globalThis as unknown as { tourAds: TourAds }).tourAds.sessions = 'all';
    return Date.now();
  });
  const after = (at: number) => `${((at - planned) / 1000).toFixed(1)} s`;
  const order =
    `the ad planned on the second source at ${new Date(planned).toISOString()}, ` +
    `read there ${[...reads].map(after).join(' and ')} later, on the first source from ${after(both)} on`;
  test.info().annotations.push({ type: 'the order of the break', description: order });
  return order;
}

/**
 * Once the break is hidden (the first source playing): its playlists and segments get 404s ('gone').
 * hls.js reloads its playlist while the break is hidden, so it gives up – fatal – and the ladder keeps
 * the break hidden after the failure, reading the first source in the background. Returns once a
 * playlist request after the 404s was answered (the 404s for segments go on until the fault changes);
 * the steps tell from what follows whether hls.js really stopped.
 */
async function goneWhileHidden(): Promise<void> {
  await expect(banners()).toContainText(player.midrollTitle, { timeout: 40_000 });
  await setFault('gone', 'embed');
  let refused = 0;
  await expect
    .poll(
      async () => {
        const { asked } = (await ads()).fault;
        refused = asked.filter((entry) => entry.spoiled).length;
        const last = asked.findLastIndex((entry) => entry.spoiled);
        return last >= 0 && asked.slice(last + 1).some((entry) => !entry.spoiled);
      },
      { timeout: 40_000, message: 'a 404 for the hidden stream’s playlists, then an answered request' },
    )
    .toBe(true);
  test.info().annotations.push({
    type: 'refused with 404',
    description: `${refused} playlist requests, ${(await ads()).fault.segments} segment requests`,
  });
}

test('a failure while a break is hidden keeps it hidden; after the break the stream plays anew', async () => {
  test.setTimeout(300_000);
  await twitchAdsOver();
  await firstSourcePlays();
  const before = await videoSource();
  const mark = await logMark();
  const order = await planAdOnBoth(60);
  await goneWhileHidden();
  // Hidden on the first source: on the second, the 404s would have reached Lurk's background reads
  // alone, and nothing would have failed.
  expect(await switchTimes(mark), publicText(`no switch before the failure (${order})`)).toEqual([]);
  await setFault('none');
  // The break stays hidden after the failure, without the error screen.
  await expect(banners()).toContainText(player.midrollTitle);
  await expect(page.getByText(player.failedTitle)).toHaveCount(0);
  // The break ends in the first source while the second still has it. A break hidden without a
  // failure would go on in the same stream (a seek to the live edge); after the failure hls.js has
  // stopped, so the stream starts anew – as the macOS app's resumeAfterAd builds a new item.
  await app.evaluate(() => {
    (globalThis as unknown as { tourAds: TourAds }).tourAds.sessions = 'popout';
  });
  await expect(banners()).not.toContainText(player.midrollTitle, { timeout: 60_000 });
  await expect.poll(videoSource, { timeout: 30_000 }).not.toBe(before);
  const resumed = await currentTime();
  await expect.poll(currentTime, { timeout: 30_000 }).toBeGreaterThan(resumed + 1);
  expect(
    await switchTimes(mark),
    publicText(`the stream went on from the first source, without a switch (${order})`),
  ).toEqual([]);
  await expect(page.getByText(player.failedTitle)).toHaveCount(0);
  await expect.poll(async () => (await ads()).end < Date.now(), { timeout: 60_000 }).toBe(true);
});

test('a break hidden after a failure whose stream can no longer be read ends in the error screen, without a cause', async () => {
  test.setTimeout(300_000);
  await twitchAdsOver();
  await firstSourcePlays();
  const mark = await logMark();
  const order = await planAdOnBoth(60);
  await goneWhileHidden();
  // Hidden on the first source, as in the step before.
  expect(await switchTimes(mark), publicText(`no switch before the failure (${order})`)).toEqual([]);
  // From now on the first source's playlists get no answer: read on in the background, it can no
  // longer be read. After 10 s the break ends in the error screen (unlike macOS, which stays
  // hidden): a playback failure, so the title and "Erneut versuchen" alone (D9). Without the
  // failure before, hls.js would still be loading the hidden stream: its requests would go
  // unanswered too, it would ask them again, be started again twice in 30 s, and only its next
  // failure would keep the break hidden after a failure – which this rule would then end in the
  // error screen as well, only later, so the 10 s could not be checked here.
  const lostAt = await setFault('lost', 'embed');
  const failed = page.getByText(player.failedTitle);
  await expect(failed).toBeVisible({ timeout: 30_000 });
  const shownAt = await app.evaluate(() => Date.now());
  expect(shownAt - lostAt, 'not before the reads failed for 10 s').toBeGreaterThanOrEqual(9_500);
  await expect(errorText()).toHaveCount(0);
  await expect(banners()).not.toContainText(player.midrollTitle);
  await setFault('none');
  // A new session after the planned break, as a person would try again.
  await expect.poll(async () => (await ads()).end < Date.now(), { timeout: 60_000 }).toBe(true);
  await playsAgain(page, twitch, login);
});

test('a stream that is over while its channel is live plays from a new session, by itself only once', async () => {
  test.setTimeout(480_000);
  await twitchAdsOver();
  const sessions = async () => (await ads()).ushers.filter((type) => type === 'embed').length;
  const failed = page.getByText(player.failedTitle);
  const before = await sessions();
  // Both sessions end, and what is left of them can no longer be loaded. Twitch still has the channel live,
  // as when a new broadcast has begun: Lurk asks, and opens a new session, which goes on.
  await setFault('ended');
  await expect.poll(sessions, { timeout: 150_000 }).toBe(before + 1);
  await expect(failed).toHaveCount(0);
  await expect(page.locator('.offline-title')).toHaveCount(0);
  // Not playing(): that wants the filter, which a step above made fail for this channel.
  await pictureRuns(page, twitch, login, { past: 2, limit: 90_000 });
  // The same broadcast is over once more: now the viewer decides.
  await setFault('ended');
  await expect(failed).toBeVisible({ timeout: 150_000 });
  expect(await sessions(), 'no third session by itself').toBe(before + 1);
  await setFault('none');
  await playsAgain(page, twitch, login);
});

test('a stream that ended since its channel was asked shows the offline panel', async () => {
  test.setTimeout(120_000);
  // A new player of the channel (the one on screen leaves with the section), whose session Twitch's
  // playlist service no longer has (404): the channel query still says live, as when a stream ends
  // in between. As on macOS, the offline panel shows, not an error.
  await page.getByRole('navigation').getByRole('button', { name: shell.nav.subscriptions, exact: true }).click();
  await expect(page.getByRole('region', { name: player.player })).toHaveCount(0);
  await setUsher(404);
  const refused = (await ads()).refused.length;
  await openFromSearch(page, login);
  const [before, after] = player.offline.split('{{name}}') as [string, string];
  await expect(page.locator('.offline-title')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.offline-title')).toContainText(after.trim() || before.trim());
  await expect(page.getByText(player.failedTitle)).toHaveCount(0);
  // From the 404, not from a channel that really went offline: its session was asked for, and refused.
  expect((await ads()).refused.slice(refused).includes(login), "the channel's session refused with 404").toBe(true);
  await page.screenshot({ path: path.join(screenshots, 'player-offline-404.png') });
  await setUsher(0);
});

// Live channels for the tour, chosen before the steps, the ways a person asks Twitch again, the wait for
// the stream's picture, the player bar's quality menu, and the stream's picture-in-picture. Twitch's
// answers differ by region and moment (its lists lag behind a channel that has just ended, and a channel,
// a list or a video now and then answers "service error" or times out, and an ad of its own may stand at
// the start of a stream); the steps are about Lurk, not about Twitch. Each helper still fails when Lurk
// itself shows nothing, the wrong thing, or no way to ask again.

import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import deBrowse from '../locales/de/browse.json' with { type: 'json' };
import deCommon from '../locales/de/common.json' with { type: 'json' };
import dePlayer from '../locales/de/player.json' with { type: 'json' };
import deShell from '../locales/de/shell.json' with { type: 'json' };
import enBrowse from '../locales/en/browse.json' with { type: 'json' };
import enCommon from '../locales/en/common.json' with { type: 'json' };
import enPlayer from '../locales/en/player.json' with { type: 'json' };
import enShell from '../locales/en/shell.json' with { type: 'json' };
import type { BrowseStream } from '../src/shared/browse';
import { parseMedia, type MediaSegment } from '../src/shared/m3u8';
import type { ChannelRef } from '../src/shared/models';
import { publicTextType } from './publicLog';

const german = async (page: Page) => (await page.evaluate(() => document.documentElement.lang)) === 'de';

/**
 * Vouches for a check's message that is built from values: GitHub's public log prints a message only if it
 * stands in quotes in the tour's code or came through here (publicLog.ts). For numbers, times and words of
 * Lurk's or the tour's own – never for a name, a title, an address or anything else from Twitch. The one
 * exception is hostsOf (publicLog.ts), only in steps that lead every host to this computer and know no
 * real channel.
 */
export function publicText(text: string): string {
  test.info().annotations.push({ type: publicTextType, description: text });
  return text;
}

/** The page in front; covered pages stay mounted, hidden and inert. */
export const front = (page: Page): Locator => page.locator('.page-layer:not(.is-covered)');

/**
 * A setup call through Lurk's bridge, asked again when Twitch fails it ("service error", Lurk's 10 s
 * timeout; CI 2026-11-24): up to three tries, `pause` apart. The last error is thrown.
 */
export async function askAgain<T>(call: () => Promise<T>, tries = 3, pause = 5_000): Promise<T> {
  let last: unknown;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      return await call();
    } catch (error) {
      last = error;
      if (attempt < tries) await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
  throw last;
}

/** The most watched English live streams (Entdecken's list), asked again when Twitch fails it. */
export function liveStreams(page: Page): Promise<BrowseStream[]> {
  return askAgain(() => page.evaluate(() => window.lurk.browse.streams('all', 'EN', 'VIEWER_COUNT', null)));
}

/**
 * The most watched English streams whose channels the search finds by their exact name, live, most
 * watched first. A name that Twitch did not answer for, or answered without a channel, is asked for
 * once more; a channel the search finds offline is Twitch's answer and is passed over.
 */
export async function searchableLiveStreams(page: Page, count = 1): Promise<BrowseStream[]> {
  const top = (await liveStreams(page)).slice(0, 12);
  const chosen = new Set<BrowseStream>();
  const unanswered: BrowseStream[] = [];
  const ask = async (stream: BrowseStream) => {
    const login = stream.broadcaster.login;
    const results = await page.evaluate((term) => window.lurk.twitch.search(term), login).catch(() => null);
    if (results?.channels.some((channel) => channel.ref.login === login && channel.stream)) chosen.add(stream);
    return results !== null && results.channels.length > 0;
  };
  for (const stream of top) {
    if (chosen.size === count) break;
    if (!(await ask(stream))) unanswered.push(stream);
  }
  if (chosen.size < count && unanswered.length > 0) {
    await page.waitForTimeout(10_000);
    for (const stream of unanswered.slice(0, 4)) {
      if (chosen.size === count) break;
      await ask(stream);
    }
  }
  expect(chosen.size, 'live streams whose channels the search finds, live').toBe(count);
  return top.filter((stream) => chosen.has(stream));
}

/**
 * A well-known channel that is offline now, as the search finds it by its exact name: the first of the
 * list. One that is live, or that Twitch does not answer for, is passed over.
 */
export async function offlineChannel(page: Page): Promise<ChannelRef> {
  const names = ['twitchdev', 'twitchgaming', 'xbox', 'playstation', 'twitch', 'minecraft', 'riotgames'];
  for (const login of names) {
    const results = await page.evaluate((term) => window.lurk.twitch.search(term), login).catch(() => null);
    const found = results?.channels.find((channel) => channel.ref.login === login);
    if (found && !found.stream) return found.ref;
  }
  throw new Error('The search found none of the well-known channels offline');
}

/**
 * Waits until `content` shows on the front page. When Twitch fails the page's request, Lurk shows its
 * failure view with "Erneut versuchen"; the tour presses it, as a person would – up to three times.
 * The failure may stay until Twitch answers again, or give way to a spinner meanwhile.
 */
export async function shown(page: Page, content: Locator, timeout = 20_000): Promise<void> {
  const common = (await german(page)) ? deCommon : enCommon;
  const retry = front(page).getByRole('button', { name: common.retry, exact: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(content.or(retry).first()).toBeVisible({ timeout });
    if (await content.first().isVisible()) return;
    await retry.click();
    const answered = await content
      .first()
      .waitFor({ timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    if (answered) return;
  }
  await expect(content.first()).toBeVisible({ timeout });
}

/** Waits for the channel page in front: its header, asked again when Twitch fails the channel. */
export async function channelShown(page: Page): Promise<void> {
  await shown(page, front(page).locator('.art-head'));
}

/** Plays a live channel from the sidebar search (openFromSearch), until the picture runs. */
export async function playFromSearch(page: Page, twitch: TwitchNotes, login: string): Promise<void> {
  await openFromSearch(page, login);
  await playing(page, twitch, login, 2);
}

/**
 * Clicks what is found by a channel's name. Playwright's own error names the target only by that name, which
 * the public log leaves out; as the cause it still says here, and in the run's artifact, what was wrong.
 */
async function clickUnnamed(target: Locator, what: string): Promise<void> {
  await target.click({ timeout: 30_000 }).catch((cause: unknown) => {
    throw new Error(publicText(`${what} could not be clicked within 30 s`), { cause });
  });
}

/**
 * Opens a live channel's player from the sidebar search, by its exact name. Twitch now and then fails
 * the search (CI, 2026-11-24), and Lurk then asks for the same term again only after a while; the tour
 * types the channel's twitch.tv link instead, which asks at once and again (channelShown), and plays it
 * from the channel page, as a person would.
 */
export async function openFromSearch(page: Page, login: string): Promise<void> {
  const de = await german(page);
  const shell = de ? deShell : enShell;
  const browse = de ? deBrowse : enBrowse;
  const search = page.getByRole('combobox', { name: shell.search.label, exact: true });
  await search.fill(login);
  // The channel's own suggestion, not the first live one: subscriptions whose name holds the login are
  // listed too. Its name is the login apart from case; a display name in another script finds no row
  // here and goes the link's way.
  const escaped = login.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const live = page
    .getByRole('option')
    .filter({ has: page.locator('.suggestion-name', { hasText: new RegExp(`^\\s*${escaped}\\s*$`, 'i') }) })
    .filter({ has: page.locator('.suggestion-subtitle.is-live') })
    .first();
  const listed = await live
    .waitFor({ timeout: 20_000 })
    .then(() => true)
    .catch(() => false);
  if (listed) {
    await clickUnnamed(live, "the channel's own suggestion");
  } else {
    // By now Lurk has an answer: a channel – offline, or in another script –, or the line that says why not.
    const said = page.locator('.suggestion-panel').locator('.avatar, .suggestion-note[role="status"]');
    await expect(said.first(), 'what the search says about the channel').toBeAttached();
    await search.fill(`twitch.tv/${login}`);
    const link = page.getByRole('option', { name: shell.search.linkChannel.replace('{{login}}', login) });
    await clickUnnamed(link, "the suggestion for the channel's link");
    await channelShown(page);
    await front(page).getByRole('button', { name: browse.channel.watchNow, exact: true }).click();
  }
}

/** One of Twitch's sessions, as a tour's https handler saw Lurk use it. Times are ms since epoch. */
interface SeenSession {
  /** The channel's login; null for a video. */
  channel: string | null;
  /** Twitch's player_type: "popout" is the second source, any other the player's own session. */
  type: string;
  /** When Lurk asked for it, and Twitch's status; 0 without an answer. */
  at: number;
  status: number;
  /** Twitch's last answer for one of its playlists, before the tour marks an ad of its own in it. */
  playlist: { at: number; status: number; text: string } | null;
  segmentsAsked: number;
  segmentsAnswered: number;
}

/**
 * The notes in Lurk's main process (globalThis.tourTwitch). A tour's https handler tells them every
 * address Lurk asks for, also one the tour answers itself, and passes requests on to Twitch through
 * them. They only note; what it means is judged in one place, below.
 */
export interface TourTwitch {
  sessions: SeenSession[];
  asked(url: string): void;
  fetch(request: Request): Promise<Response>;
}

/** The same notes, read by the tour: the sessions of a channel, or of the videos (null), oldest first. */
export type TwitchNotes = { sessions(channel: string | null): Promise<SeenSession[]> };

/** Sets up the notes, for a tour whose own https handler tells them what it sees. */
export async function noteTwitch(app: ElectronApplication): Promise<TwitchNotes> {
  await app.evaluate(({ net }) => {
    const sessions: SeenSession[] = [];
    // Address → its session. Only a session's own address needs its query to be told from others.
    const opened = new Map<string, SeenSession>();
    const playlists = new Map<string, SeenSession>();
    const segments = new Map<string, SeenSession>();
    const plain = (url: string) => url.split('?')[0]!;
    const listed = (text: string, base: string) =>
      text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('#'))
        .map((line) => plain(new URL(line, base).href));
    const tourTwitch: TourTwitch = {
      sessions,
      asked(url) {
        const { host, pathname, searchParams } = new URL(url);
        if (host === 'usher.ttvnw.net' && !opened.has(url)) {
          const session: SeenSession = {
            channel: /^\/api\/channel\/hls\/([^/]+)\.m3u8$/.exec(pathname)?.[1] ?? null,
            type: /"player_type":"(\w+)"/.exec(searchParams.get('token') ?? '')?.[1] ?? 'unknown',
            at: Date.now(),
            status: 0,
            playlist: null,
            segmentsAsked: 0,
            segmentsAnswered: 0,
          };
          sessions.push(session);
          opened.set(url, session);
        }
        const asking = segments.get(plain(url));
        if (asking) asking.segmentsAsked += 1;
      },
      async fetch(request) {
        const session = opened.get(request.url);
        const read = playlists.get(plain(request.url));
        let status = 0;
        let text = '';
        try {
          const response = await net.fetch(request, { bypassCustomProtocolHandlers: true });
          status = response.status;
          if ((session || read) && response.ok) text = await response.clone().text();
          const segment = segments.get(plain(request.url));
          if (segment && response.ok) segment.segmentsAnswered += 1;
          return response;
        } finally {
          if (session) {
            session.status = status;
            for (const address of listed(text, request.url)) playlists.set(address, session);
          }
          if (read) {
            read.playlist = { at: Date.now(), status, text };
            for (const address of listed(text, request.url)) segments.set(address, read);
            // Oldest first: a live stream's are long gone by then, and a video lists fewer.
            for (const address of segments.keys()) {
              if (segments.size <= 20_000) break;
              segments.delete(address);
            }
          }
        }
      },
    };
    (globalThis as unknown as { tourTwitch: TourTwitch }).tourTwitch = tourTwitch;
  });
  return {
    sessions: (channel) =>
      app.evaluate(
        (_electron, who) =>
          (globalThis as unknown as { tourTwitch: TourTwitch }).tourTwitch.sessions.filter(
            (session) => session.channel === who,
          ),
        channel?.toLowerCase() ?? null,
      ),
  };
}

/** The notes for a tour without an https handler of its own, with one that passes everything on. */
export async function passToTwitch(app: ElectronApplication): Promise<TwitchNotes> {
  const notes = await noteTwitch(app);
  await app.evaluate(({ session }) => {
    const { tourTwitch } = globalThis as unknown as { tourTwitch: TourTwitch };
    session.defaultSession.protocol.handle('https', (request) => {
      tourTwitch.asked(request.url);
      return tourTwitch.fetch(request);
    });
  });
  return notes;
}

/** The player's session now – its newest own one –, and its second source if it has one. */
function sessionsNow(sessions: SeenSession[]): SeenSession[] {
  const own = sessions.findLastIndex((session) => session.type !== 'popout');
  return own < 0 ? [] : [sessions[own]!, ...sessions.slice(own + 1).slice(-1)];
}

/** By its title alone, as Twitch names its ads: a declared break may last longer than the ads in it. */
const titledAd = (segment: MediaSegment) => segment.title !== '' && !segment.title.toLowerCase().startsWith('live');

/** The playlist's segments; their addresses are never used, so any base does. */
const segmentsOf = (playlist: { text: string }) => parseMedia(playlist.text, 'https://usher.ttvnw.net/').segments;

/**
 * Whether Lurk rightly hides a break of Twitch's own: an ad is the newest segment of the player's session,
 * read within the last 10 s (Lurk reads every 1.5 to 3 s) – and of its second source, if Lurk reads that
 * one too: it would go on from there otherwise.
 */
async function twitchAdAtEdge(twitch: TwitchNotes, channel: string | null): Promise<boolean> {
  const now = Date.now();
  const edges = sessionsNow(await twitch.sessions(channel)).map((session) => {
    if (!session.playlist || now - session.playlist.at > 10_000) return 'unread';
    const newest = segmentsOf(session.playlist).at(-1);
    return newest && titledAd(newest) ? 'ad' : 'none';
  });
  return edges[0] === 'ad' && !edges.includes('none');
}

/** What was seen of a session, in numbers: no name and no address, the CI's log is public. */
function sessionFacts(session: SeenSession): string {
  const ago = (at: number) => `${((Date.now() - at) / 1000).toFixed(1)} s ago`;
  const answer = (status: number) => (status === 0 ? 'no answer' : `status ${status}`);
  const { playlist } = session;
  const segments = playlist ? segmentsOf(playlist) : [];
  const byTitle = segments.filter(titledAd).length;
  const onlyInRange = segments.filter((segment) => segment.isAd).length - byTitle;
  return [
    `${session.type === 'popout' ? 'the second source' : 'the session'} opened ${ago(session.at)}, ${answer(session.status)}`,
    playlist
      ? `last playlist ${ago(playlist.at)}, ${answer(playlist.status)}, ${segments.length} segments, ` +
        `${byTitle} ads by title, ${onlyInRange} only by the declared break`
      : 'no playlist',
    `segments asked ${session.segmentsAsked}, answered ${session.segmentsAnswered}`,
  ].join('; ');
}

type Texts = { player: typeof enPlayer; common: typeof enCommon };

const texts = async (page: Page): Promise<Texts> =>
  (await german(page)) ? { player: dePlayer, common: deCommon } : { player: enPlayer, common: enCommon };

/** Whether the error screen's line is what Twitch answered, or that it did not; a failure of Lurk's has none. */
const namesTwitch = (line: string, { player, common }: Texts) =>
  line === common.connectionFailed ||
  [player.twitchSays, player.httpError].some((text) => line.startsWith(text.split('{{')[0]!));

/** The error screen's line for the log. Twitch's own message in it could name someone; the usual two do not. */
function failureWords(line: string, { player, common }: Texts): string {
  if (line === '') return 'without a cause';
  const own = [
    player.restricted,
    player.notFound,
    player.invalidResponse,
    common.connectionFailed,
    player.httpError.replace('{{code}}', /\d{3}/.exec(line)?.[0] ?? ''),
    ...['service error', 'service timeout'].map((message) => player.twitchSays.replace('{{message}}', message)),
  ];
  return own.includes(line) ? `"${line}"` : "with another message of Twitch's";
}

type PageNotes = { tourFilterFailures?: number };

/**
 * Counts in the page from now on how often Lurk says that its filter failed for what plays. The notice
 * goes after 7 s and the stream plays on unfiltered, so nothing a step looks at later would show it.
 */
const noteFilterFailures = (page: Page): Promise<void> =>
  page.evaluate(
    (notices) => {
      const notes = window as unknown as PageNotes;
      if (notes.tourFilterFailures !== undefined) return;
      notes.tourFilterFailures = 0;
      let shows = false;
      new MutationObserver(() => {
        const showed = shows;
        shows = notices.includes(document.querySelector('.stage-toast [role="status"]')?.textContent ?? '');
        if (shows && !showed) notes.tourFilterFailures! += 1;
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    },
    [dePlayer.blockerFailed, enPlayer.blockerFailed],
  );

/**
 * After every step of a tour that plays streams: since the first of them Lurk has said that its filter
 * failed only as often as the tour made it fail. Once more is a false alarm of Lurk's or a stream that
 * Twitch broke off; either way the steps after it would no longer test the filter, and nothing would tell.
 */
export async function filterFailedOnly(page: Page, times: number): Promise<void> {
  const failures = await page.evaluate(() => (window as unknown as PageNotes).tourFilterFailures ?? 0);
  expect(failures, 'how often Lurk said that its filter failed for the stream').toBe(times);
}

/** One look at the player. Only `failure` may hold words that are not Lurk's (see failureWords). */
interface Look {
  /** The page's clock (ms) and the stream's time (s). */
  clock: number;
  time: number;
  /** What the stage shows, in the tour's words and Lurk's. */
  parts: string;
  /** Lurk's banner says that it hides a break. */
  hiding: boolean;
  /** The line under the error screen's title, '' without one; null without an error screen. */
  failure: string | null;
  /** How often Lurk has said that its filter failed (noteFilterFailures). */
  filterFailures: number;
  video: string;
}

const look = (page: Page, player: typeof enPlayer): Promise<Look> =>
  page.evaluate(
    ({ hidingTitles, filterFailed }) => {
      const stage = document.querySelector('.player-page .stage');
      const video = document.querySelector<HTMLVideoElement>('video.stage-video:not(.stage-clip)');
      const parts = Object.entries({
        'the stream': 'video.stage-video.is-visible:not(.stage-clip)',
        'the spinner': '.stage-center .spinner',
        'the dimmed preview': '.ad-backdrop',
        'a clip': 'video.stage-clip',
        'the offline panel': '.offline-title',
        'the error screen': '.empty-state',
        'the control bar': '.control-bar',
      }).flatMap(([name, selector]) => (stage?.querySelector(selector) ? [name] : []));
      const titles = [...(stage?.querySelectorAll('.banner-title') ?? [])].map((title) => title.textContent ?? '');
      // The other banners name channels.
      for (const title of titles) parts.push(hidingTitles.includes(title) ? `"${title}"` : 'another banner');
      const notice = stage?.querySelector('.stage-toast [role="status"]')?.textContent ?? '';
      if (notice !== '') parts.push(notice === filterFailed ? `"${notice}"` : 'another notice');
      const failed = stage?.querySelector('.empty-state');
      const buffered = video?.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0;
      return {
        clock: performance.now(),
        time: video?.currentTime ?? 0,
        parts: stage ? parts.join(' + ') || 'nothing' : 'no player',
        hiding: titles.some((title) => hidingTitles.includes(title)),
        failure: failed ? (failed.querySelector('.empty-state-text')?.textContent ?? '') : null,
        filterFailures: (window as unknown as PageNotes).tourFilterFailures ?? 0,
        video: video
          ? `at ${video.currentTime.toFixed(1)} s, ${video.paused ? 'paused' : 'not paused'}, ` +
            `buffered to ${buffered.toFixed(1)} s, readyState ${video.readyState}, ` +
            `networkState ${video.networkState}, error ${video.error?.code ?? 'none'}`
          : 'none',
      };
    },
    { hidingTitles: [player.prerollTitle, player.midrollTitle], filterFailed: player.blockerFailed },
  );

/** The answer, or null after 5 s: a page that hangs must not keep a step from failing with its facts. */
const orNull = <T>(answer: Promise<T>): Promise<T | null> =>
  Promise.race([answer, new Promise<null>((resolve) => setTimeout(() => resolve(null), 5_000))]);

/** How long the clock may stand still in one wait: Twitch's longest break (180 s), and Lurk's reads around it. */
const adAllowance = 200_000;

/**
 * Waits until the stream's picture runs: its time is past `past` seconds within `limit`, and then grows by
 * 1 s more within 20 s by playing – hls.js already moves it to the live edge when the first segment has
 * come, whether or not it plays. While Lurk rightly hides an ad of Twitch's own (its banner says so, and
 * the notes have the ad) the clock stands still; as soon as one of the two is gone it goes on. At an
 * error screen that names Twitch's own answer ("service error" and "service timeout", CI 2026-11-24)
 * "Erneut versuchen" is pressed as a person would, up to three times and at least 10 s apart. At any other
 * the wait fails at once: a press would hide a failure of Lurk's. With `filterHolds` it also fails at once
 * when Lurk says that its filter failed: the picture that comes then is unfiltered.
 */
export async function pictureRuns(
  page: Page,
  twitch: TwitchNotes,
  channel: string | null,
  wait: { past: number; limit: number; pressedAt?: number; filterHolds?: boolean },
): Promise<void> {
  const words = await texts(page);
  const retry = page
    .getByRole('region', { name: words.player.player })
    .getByRole('button', { name: words.player.retry, exact: true });
  const started = Date.now();
  let lookedAt = started;
  let left = wait.limit;
  let stood = 0;
  let presses = wait.pressedAt === undefined ? 0 : 1;
  let pressedAt = wait.pressedAt ?? 0;
  let last: Look | null = null;
  let reached = false;
  let played = 0;
  let parts = '';
  const course: string[] = [];
  for (;;) {
    const seen = await orNull(look(page, words.player));
    const standing = seen?.hiding === true && stood < adAllowance && (await orNull(twitchAdAtEdge(twitch, channel)));
    const now = Date.now();
    const passed = now - lookedAt;
    lookedAt = now;
    if (standing) stood += passed;
    else left -= passed;
    // The step's own limit does not count this wait, which has its own: cut off, it could not say why.
    test.setTimeout(test.info().timeout + passed);
    const shown = seen?.parts ?? 'no answer from the page';
    if (shown !== parts) course.push(`from ${((now - started) / 1000).toFixed(1)} s ${shown}`);
    parts = shown;
    if (seen) {
      const moved = last && last.time > wait.past ? seen.time - last.time : 0;
      if (last && moved > 0 && moved < (seen.clock - last.clock) / 1000 + 0.5) played += moved;
      last = seen;
      if (wait.filterHolds && seen.filterFailures > 0) break;
      if (seen.time > wait.past && played >= 1) return;
      if (seen.time > wait.past && !reached) {
        reached = true;
        left = 20_000;
      }
    }
    if (left <= 0) break;
    if (seen && seen.failure !== null) {
      if (!namesTwitch(seen.failure, words)) break;
      if (presses < 3 && now - pressedAt >= 10_000) {
        await retry.click();
        presses += 1;
        pressedAt = Date.now();
        // The picture before the error proves nothing about the next one.
        played = 0;
        last = null;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const sessions = await orNull(twitch.sessions(channel));
  const lines = [
    `the picture past ${wait.past} s, and playing on`,
    `The stage: ${course.slice(-12).join('; ')}`,
    `The error screen: ${last && last.failure !== null ? failureWords(last.failure, words) : 'none'}; ` +
      `presses of "${words.player.retry}": ${presses}`,
    `Lurk said that its filter failed: ${last?.filterFailures ?? 0} times`,
    `The stream's video: ${last?.video ?? 'not seen'}`,
    `Twitch: ${sessions ? sessionsNow(sessions).map(sessionFacts).join('. ') || 'no session' : 'no answer from the main process'}`,
    `Waited ${((lookedAt - started) / 1000).toFixed(1)} s, ${(stood / 1000).toFixed(1)} s of them for Twitch's own ad`,
  ];
  const facts = publicText(lines.join('\n'));
  if (wait.filterHolds) expect(last?.filterFailures ?? 0, facts).toBe(0);
  expect(last?.time ?? 0, facts).toBeGreaterThan(wait.past);
  expect(played, facts).toBeGreaterThanOrEqual(1);
}

/**
 * Waits until the player's picture is past `seconds` and runs, with the filter if there is one. `channel` is
 * whose stream plays, null for a video.
 */
export async function playing(page: Page, twitch: TwitchNotes, channel: string | null, seconds: number): Promise<void> {
  await noteFilterFailures(page);
  await pictureRuns(page, twitch, channel, { past: seconds, limit: 60_000, filterHolds: true });
}

/** "Erneut versuchen" at the error screen a step brought about: the error goes, and the stream plays. */
export async function playsAgain(page: Page, twitch: TwitchNotes, channel: string | null): Promise<void> {
  const words = await texts(page);
  await page.getByRole('button', { name: words.player.retry }).click();
  const pressedAt = Date.now();
  await expect(page.getByText(words.player.failedTitle)).toHaveCount(0);
  await pictureRuns(page, twitch, channel, { past: 2, limit: 90_000, pressedAt });
}

/**
 * Picks `label` from the player bar's quality menu, a system menu (Playwright cannot click it), and
 * answers with the labels the menu listed. Only that menu is answered; the app menu, rebuilt on a
 * settings change meanwhile, passes.
 */
export async function chooseQuality(app: ElectronApplication, page: Page, label: string): Promise<string[]> {
  const player = (await german(page)) ? dePlayer : enPlayer;
  await app.evaluate(
    ({ Menu }, { label, auto }) => {
      const original = Menu.buildFromTemplate;
      Menu.buildFromTemplate = ((template: Electron.MenuItemConstructorOptions[]) => {
        if (template[0]?.label !== auto) return original(template);
        Menu.buildFromTemplate = original;
        (globalThis as unknown as { tourMenu: string[] }).tourMenu = template.map((entry) => String(entry.label));
        return {
          popup: (options: Electron.PopupOptions = {}) => {
            (template.find((entry) => entry.label === label)?.click as (() => void) | undefined)?.();
            options.callback?.();
          },
        } as unknown as Electron.Menu;
      }) as typeof Menu.buildFromTemplate;
    },
    { label, auto: player.auto },
  );
  await page.getByRole('region', { name: player.player }).hover();
  await page.getByTitle(player.quality).click();
  const listed = await app.evaluate(() => (globalThis as unknown as { tourMenu: string[] }).tourMenu);
  // The bar's button keeps the focus after the click, and focus keeps the bar open.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  return listed;
}

/** How far the stream's picture is from the end of the stream (s), as hls.js knows it. */
export const behindLive = (page: Page): Promise<number> =>
  page
    .locator('video.stage-video:not(.stage-clip)')
    .evaluate((element: HTMLVideoElement) => element.seekable.end(0) - element.currentTime);

/**
 * After a pause of the viewer's the stream goes on where it stood, behind live by as long as the pause was, and a
 * break is acted on only when the picture reaches it. So a step that paused puts the picture back to where it was,
 * `before` seconds behind: the next step's break is then as near as ever.
 */
export async function backToLive(page: Page, before: number): Promise<void> {
  expect(await behindLive(page), 'behind live by the pause').toBeGreaterThan(before + 20);
  await page.locator('video.stage-video:not(.stage-clip)').evaluate((element: HTMLVideoElement, before) => {
    element.currentTime = element.seekable.end(0) - before;
  }, before);
  const time = () =>
    page.locator('video.stage-video:not(.stage-clip)').evaluate((e: HTMLVideoElement) => e.currentTime);
  const from = await time();
  await expect.poll(time, { timeout: 20_000, message: 'the stream plays on near live' }).toBeGreaterThan(from + 2);
  expect(await behindLive(page), 'near live again').toBeLessThan(before + 10);
}

/**
 * The stream's picture-in-picture, as the page sees it: whether the stream's video holds the window,
 * whether any element does, and how often the video it was last entered on has left it since.
 */
export type PictureInPicture = { stream: boolean; open: boolean; left: number };

export function pictureInPicture(page: Page): Promise<PictureInPicture> {
  return page.evaluate(() => {
    const stream = document.querySelector('video.stage-video:not(.stage-clip)');
    const noted = (window as unknown as { tourPip?: { left: number } }).tourPip;
    return {
      stream: stream !== null && document.pictureInPictureElement === stream,
      open: document.pictureInPictureElement !== null,
      left: noted?.left ?? 0,
    };
  });
}

/**
 * Puts the stream's video into picture-in-picture, as the button of its own controls does, and counts
 * from now on how often it leaves it; the stream must have its picture (Chromium refuses before its
 * metadata). Chromium asks for a user gesture, which Playwright's evaluate carries. A refusal –
 * picture-in-picture not supported or not enabled on this system – fails with Chromium's own words;
 * it is never skipped.
 */
export async function enterPictureInPicture(page: Page): Promise<void> {
  const answer = await page.evaluate(async () => {
    const enabled = document.pictureInPictureEnabled;
    const stream = document.querySelector<HTMLVideoElement>('video.stage-video:not(.stage-clip)');
    if (!stream) return { entered: false, enabled, refusal: 'no stream video', width: 0, height: 0 };
    const noted = { left: 0 };
    (window as unknown as { tourPip: typeof noted }).tourPip = noted;
    stream.addEventListener('leavepictureinpicture', () => noted.left++);
    try {
      const pip = await stream.requestPictureInPicture();
      return { entered: true, enabled, refusal: null, width: pip.width, height: pip.height };
    } catch (error) {
      return { entered: false, enabled, refusal: String(error), width: 0, height: 0 };
    }
  });
  expect(
    { entered: answer.entered, enabled: answer.enabled, refusal: answer.refusal },
    "Chromium's answer to the stream's picture-in-picture",
  ).toEqual({ entered: true, enabled: true, refusal: null });
  expect(answer.width * answer.height, 'the picture-in-picture window has a size').toBeGreaterThan(0);
  expect(await pictureInPicture(page)).toEqual({ stream: true, open: true, left: 0 });
}

/** Closes a picture-in-picture window if one is open (a step's or a file's cleanup). */
export async function leavePictureInPicture(page: Page): Promise<void> {
  await page
    .evaluate(() => (document.pictureInPictureElement ? document.exitPictureInPicture() : undefined))
    .catch(() => undefined);
}

// Tour, part "privacy": what leaves Lurk, whoever asks – its pages, the main process, the sign-in of
// "Von Twitch übernehmen" – and in whichever session. A server on this computer (server.ts) answers
// for every host, so it needs no network, and nothing reaches a service.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import deFollows from '../locales/de/follows.json' with { type: 'json' };
import deShell from '../locales/de/shell.json' with { type: 'json' };
import enFollows from '../locales/en/follows.json' with { type: 'json' };
import enShell from '../locales/en/shell.json' with { type: 'json' };
import lurk from '../package.json' with { type: 'json' };
import { startLurk } from './launch';
import { publicText } from './live';
import { hostsOf } from './publicLog';
import { json, startProxy, startServer, type Answer, type Asked, type TourProxy, type TourServer } from './server';

let server: TourServer;
let proxy: TourProxy;
let app: ElectronApplication;
let page: Page;
let dataDir: string;

const channel = { id: '99999999999999', login: 'lurktour', displayName: 'Lurktour', profileImageURL: null };
const system = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform as string];
/** The name Lurk gives itself. */
const own = `Lurk/${lurk.version} (${system})`;
const inFolder = (name: string) => path.join(dataDir, name);
const subscribed = () =>
  writeFileSync(
    inFolder('library.json'),
    JSON.stringify({ subscriptions: [{ ...channel, addedAt: '2026-01-01T00:00:00Z' }] }),
  );

/** Asks for a report about every answer, also the good ones (Network Error Logging). */
const reportAll = {
  'Report-To': JSON.stringify({
    group: 'tour',
    max_age: 3600,
    endpoints: [{ url: 'https://reports.lurk.invalid/tour' }],
  }),
  NEL: JSON.stringify({ report_to: 'tour', max_age: 3600, success_fraction: 1, failure_fraction: 1 }),
};

/** Where the frame's script keeps its cookies. An address cannot name each of these paths as it is. */
const scriptPaths = ['/', '/frame?q=1', '/a/../b', '/a b'];

/** YouTube's player, for the tour: a frame whose script keeps cookies itself and then asks again. */
const frame = `<!doctype html><script>
  for (const path of ${JSON.stringify(scriptPaths)})
    for (const domain of ['', 'Domain=youtube-nocookie.com; '])
      document.cookie = 'script=1; ' + domain + 'Path=' + path + '; Max-Age=31536000; Secure; SameSite=None';
  fetch('/after-script');
</script>`;

/** An answer without a cookie, and with a letter beyond ASCII in a header the page may read. */
const plain = { 'Set-Cookie': [], 'X-Name': 'café', 'Access-Control-Expose-Headers': 'X-Name' };

/** Whoever fetches this may keep it. */
const lasting = { 'Cache-Control': 'max-age=3600' };

/** Twitch's answers wait for this. */
let twitchAnswers: Promise<void>;

async function answer({ host, path }: Asked): Promise<Answer> {
  if (host === 'gql.twitch.tv') {
    await twitchAnswers;
    return json({ data: { users: [{ ...channel, stream: null, lastBroadcast: null }] } });
  }
  if (path === '/redirect') return { status: 302, headers: { Location: 'https://redirected.lurk.invalid/target' } };
  if (path === '/frame') return { headers: { 'Content-Type': 'text/html' }, body: frame };
  if (host.endsWith('reporting.lurk.invalid')) return { headers: reportAll };
  if (host === 'plain.lurk.invalid') return { headers: plain };
  if (path.includes(channel.login)) return { headers: lasting };
  return json({});
}

async function start(...flags: string[]): Promise<void> {
  ({ app, page } = await startLurk(dataDir, ...server.flags(dataDir, '*'), ...flags));
}

/**
 * All the server was asked for, in this order. If it was something else, GitHub's log names the hosts nobody
 * expected: every host leads here and the channel is made up, so none of them can be a real channel's.
 */
function expectAsked(part: 'host' | 'path', expected: string[]): void {
  const others = server.asked.filter((asked) => !expected.includes(asked[part]));
  expect(
    server.asked.map((asked) => asked[part]),
    publicText(`asked for besides: ${hostsOf(others)}`),
  ).toEqual(expected);
}

/** The main process asks, also in the sign-in's session and in ones that come later. */
const askFromMain = () =>
  app.evaluate(async ({ net, session }) => {
    const partitions = {
      follows: session.fromPartition('follows', { cache: false }),
      later: session.fromPartition('tour-later'),
      kept: session.fromPartition('persist:tour-kept'),
    };
    await net.fetch('https://main.lurk.invalid/fetch');
    await net.fetch('https://main.lurk.invalid/redirect');
    for (const [name, target] of Object.entries(partitions))
      await target.fetch(`https://main.lurk.invalid/${name}`, { credentials: 'include' });
  });

/** Lurk's page asks in every way there is, and so do a worker and an embedded page. */
const askFromPage = () =>
  page.evaluate(async () => {
    const from = 'https://page.lurk.invalid';
    const until = (target: EventTarget, ...events: string[]) =>
      new Promise((resolve) => events.forEach((event) => target.addEventListener(event, resolve)));
    await fetch(`${from}/fetch`, { credentials: 'include' }).catch(() => undefined);
    const image = new Image();
    image.src = `${from}/image?${Math.random()}`;
    await until(image, 'load', 'error');
    const video = document.createElement('video');
    video.src = `${from}/video?${Math.random()}`;
    await until(video, 'error');
    await until(new WebSocket('wss://page.lurk.invalid/socket'), 'close');
    const script = `fetch('${from}/worker', { credentials: 'include' }).catch(() => undefined).then(() => {
      new WebSocket('wss://page.lurk.invalid/worker-socket').onclose = () => postMessage('done');
    });`;
    await until(new Worker(URL.createObjectURL(new Blob([script]))), 'message');
    const embedded = document.createElement('iframe');
    embedded.src = 'https://www.youtube-nocookie.com/frame';
    document.body.append(embedded);
    await until(embedded, 'load');
  });

/** Whether all of that arrived, this many times. */
async function allArrived(times: number): Promise<void> {
  const count = (address: string) => server.asked.filter(({ host, path }) => `${host}${path}` === address).length;
  for (const address of [
    ...['fetch', 'redirect', 'follows', 'later', 'kept'].map((name) => `main.lurk.invalid/${name}`),
    'redirected.lurk.invalid/target',
    ...['fetch', 'image', 'video', 'socket', 'worker', 'worker-socket'].map((name) => `page.lurk.invalid/${name}`),
    ...['frame', 'after-script'].map((name) => `www.youtube-nocookie.com/${name}`),
  ])
    await expect.poll(() => count(address), address).toBeGreaterThanOrEqual(times);
}

/** The data folder's files in which `text` stands. Asked once Lurk has quit: until then some is only in memory. */
const filesNaming = (text: string, folder = dataDir) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file).includes(text));

/** What the player and the lists fetch while a stream plays: a piece of it, a picture, a clip. */
const watchedAddresses = (part: string) => ({
  piece: `https://video.ttvnw.net/${channel.login}/${part}.ts`,
  picture: `https://static-cdn.jtvnw.net/live_user_${channel.login}-${part}.jpg`,
  clip: `https://clips.lurk.invalid/${channel.login}-${part}.mp4`,
});

const watch = (part: string) =>
  page.evaluate(async (addresses) => {
    await (await fetch(addresses.piece)).arrayBuffer();
    const until = (target: EventTarget, ...events: string[]) =>
      new Promise((resolve) => events.forEach((event) => target.addEventListener(event, resolve)));
    const picture = new Image();
    picture.src = addresses.picture;
    await until(picture, 'load', 'error');
    const clip = document.createElement('video');
    clip.src = addresses.clip;
    await until(clip, 'error');
  }, watchedAddresses(part));

/** All of it is on the disk. */
function expectKept(part: string): void {
  for (const address of Object.values(watchedAddresses(part))) expect(filesNaming(address), address).not.toEqual([]);
}

/** While Lurk runs: whether the cache on the disk names the channel. Asked again when a file goes meanwhile. */
const expectCached = (cached: boolean) =>
  expect(() => expect(filesNaming(channel.login, inFolder('Cache')).length > 0).toBe(cached)).toPass({
    timeout: 5_000,
  });

const saveHistory = (on: boolean) =>
  page.evaluate((on) => window.lurk.settings.update({ privacy: { saveHistory: on } }), on);

/** How many cookies each of the data folder's jars holds (every kept session has its own file). */
function cookiesOnDisk(): number[] {
  return readdirSync(dataDir, { recursive: true, encoding: 'utf8' })
    .filter((name) => path.basename(name) === 'Cookies')
    .map((name) => {
      const jar = new DatabaseSync(inFolder(name), { readOnly: true });
      const row = jar.prepare('SELECT count(*) AS count FROM cookies').get();
      jar.close();
      return Number(row?.['count']);
    });
}

test.beforeAll(async () => {
  server = await startServer(answer);
  proxy = await startProxy(server);
});

test.afterAll(() => Promise.all([server.close(), proxy.close()]));

test.beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'lurk-tour-'));
  server.asked.length = 0;
  twitchAnswers = Promise.resolve();
});

test.afterEach(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('an own filter stops the first request of a start, and the sign-in of "Von Twitch übernehmen"', async () => {
  subscribed();
  writeFileSync(inFolder('eigene-filter.txt'), '||gql.twitch.tv^\n||id.twitch.tv^\n');
  await start();
  const blocked = () =>
    page.evaluate(async () =>
      (await window.lurk.blocker.state()).entries.map(({ detail }) =>
        detail.kind === 'request' ? detail.address : '',
      ),
    );
  await expect.poll(blocked).toContain('gql.twitch.tv/gql');

  const german = (await page.evaluate(() => document.documentElement.lang)) === 'de';
  const [importWindow] = await Promise.all([
    app.waitForEvent('window'),
    page.evaluate(() => window.lurk.subscriptions.importFromTwitch()),
  ]);
  await expect(importWindow.getByText((german ? deFollows : enFollows).failed.failed)).toBeVisible();
  await expect.poll(blocked).toContain('id.twitch.tv/oauth2/device');
  // What is not blocked arrives; of the rest the server heard nothing.
  await app.evaluate(({ net }) => net.fetch('https://free.lurk.invalid/').then(({ status }) => status));
  expectAsked('host', ['free.lurk.invalid']);
});

test('a start asks for the subscriptions once, and "Abos" asks again when the answer is old', async () => {
  subscribed();
  // Twitch answers once the page shows and knows of the question, as in real use.
  let release = () => {};
  twitchAnswers = new Promise((resolve) => (release = resolve));
  await start();
  await expect(page.locator('.header-icon-button:disabled')).toBeVisible();
  const questions = () => server.asked.filter(({ body }) => body.includes('users(ids:')).length;
  await expect.poll(questions).toBe(1);
  release();
  await page.waitForTimeout(2000);
  expect(questions()).toBe(1);

  const { nav } = (await page.evaluate(() => document.documentElement.lang)) === 'de' ? deShell : enShell;
  const leaveAndReturn = async () => {
    for (const name of [nav.history, nav.subscriptions])
      await page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
  };
  await leaveAndReturn();
  await page.waitForTimeout(1000);
  expect(questions()).toBe(1);
  // A minute and a bit later, for the page.
  await page.evaluate(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + 61_000;
  });
  await leaveAndReturn();
  await expect.poll(questions).toBe(2);
});

test('every session has the network filter, no permissions and no spell checker, a later one too', async () => {
  await start();
  const sessions = await app.evaluate(async ({ net, session }) => {
    const follows = session.fromPartition('follows', { cache: false });
    const later = session.fromPartition('tour-later');
    const kept = session.fromPartition('persist:tour-kept');
    const look = async (target: Electron.Session, fetch: (url: string) => Promise<Response>) => ({
      spellChecker: target.isSpellCheckerEnabled(),
      // Chromium fetches a dictionary for each, also switched off. On a Mac they are the system's, and nothing is.
      languages: process.platform === 'darwin' ? [] : target.getSpellCheckerLanguages(),
      free: await fetch('https://free.lurk.invalid/').then(({ status }) => status, String),
      listed: await fetch('https://ad.doubleclick.net/').then(({ status }) => status, String),
    });
    return {
      default: await look(session.defaultSession, (url) => net.fetch(url)),
      follows: await look(follows, (url) => follows.fetch(url)),
      later: await look(later, (url) => later.fetch(url)),
      kept: await look(kept, (url) => kept.fetch(url)),
    };
  });
  const rules = { spellChecker: false, languages: [], free: 200, listed: 'Error: net::ERR_BLOCKED_BY_CLIENT' };
  expect(sessions).toEqual({ default: rules, follows: rules, later: rules, kept: rules });
  expect(server.asked.map(({ host }) => host)).not.toContain('ad.doubleclick.net');

  // Electron grants everything where nothing refuses it. Looking one up and asking for one are
  // refused in two places.
  const permissions = async () => {
    const names = ['camera', 'microphone', 'geolocation', 'notifications'] as const;
    const states = await Promise.all(names.map((name) => navigator.permissions.query({ name })));
    return [...states.map(({ state }) => state), await Notification.requestPermission()];
  };
  const [laterPage] = await Promise.all([
    app.waitForEvent('window'),
    app.evaluate(({ BrowserWindow }) =>
      new BrowserWindow({ show: false, webPreferences: { partition: 'tour-later' } }).loadURL(
        'https://free.lurk.invalid/',
      ),
    ),
  ]);
  const refused = Array(5).fill('denied');
  expect(await page.evaluate(permissions), "Lurk's own page").toEqual(refused);
  expect(await laterPage.evaluate(permissions), 'a page in a later session').toEqual(refused);
});

test('Chromium reports no request to an address a service names', async () => {
  await start('--short-reporting-delay');
  await app.evaluate(async ({ net, session }) => {
    await net.fetch('https://default.reporting.lurk.invalid/');
    // The refused permissions stop the reports as well: without them, only the switch does.
    const bare = session.fromPartition('tour-bare');
    bare.setPermissionRequestHandler(null);
    bare.setPermissionCheckHandler(null);
    await bare.fetch('https://bare.reporting.lurk.invalid/');
  });
  // Without the switch the report came within a second.
  await page.waitForTimeout(4000);
  expectAsked('host', ['default.reporting.lurk.invalid', 'bare.reporting.lurk.invalid']);
});

test('every request carries the name of Lurk and none of a browser, whoever asks and in whichever session', async () => {
  subscribed();
  await start();
  await askFromMain();
  await askFromPage();
  await allArrived(1);
  const names = server.asked.map(({ host, path, headers }) => {
    const hints = Object.keys(headers).filter((name) => name.startsWith('sec-ch-ua'));
    return [`${host}${path}`, headers['user-agent'], ...hints];
  });
  expect(names).toContainEqual(['gql.twitch.tv/gql', own]);
  expect(names).toEqual(names.map(([address]) => [address, own]));
});

test('a proxy in between reads the name of Lurk too, whoever asks and in whichever session', async () => {
  ({ app, page } = await startLurk(dataDir, ...server.flags(dataDir), proxy.flag));
  await askFromMain();
  await askFromPage();
  await allArrived(1);
  const names = proxy.asked.map(({ host, headers }) => [host, headers['user-agent']]);
  expect(new Set(names.map(([host]) => host))).toEqual(new Set(server.asked.map(({ host }) => host)));
  // No session uses another one's connections: one each for the default session, the sign-in's and two later ones.
  expect(names.filter(([host]) => host === 'main.lurk.invalid').length).toBeGreaterThanOrEqual(4);
  expect(names).toEqual(names.map(([host]) => [host, own]));
});

test('pages and their workers still read the name of Chromium: the player goes by its version', async () => {
  await start();
  const names = await page.evaluate(async () => {
    const worker = new Worker(URL.createObjectURL(new Blob(['postMessage(navigator.userAgent)'])));
    const inWorker = await new Promise((resolve) => (worker.onmessage = ({ data }) => resolve(data)));
    return [navigator.userAgent, inWorker];
  });
  const chromium = expect.stringContaining(`Chrome/${await app.evaluate(() => process.versions.chrome)} `);
  expect(names).toEqual([chromium, chromium]);
});

test('no cookie is sent back or kept, whoever asks and in whichever session', async () => {
  await start();
  await app.evaluate(({ session }) => {
    const follows = session.fromPartition('follows', { cache: false });
    const later = session.fromPartition('tour-later');
    const kept = session.fromPartition('persist:tour-kept');
    const entered: string[] = [];
    (globalThis as Record<string, unknown>)['tourEntered'] = entered;
    for (const { cookies: jar } of [session.defaultSession, follows, later, kept])
      jar.on('changed', (_event, { name, path }, _cause, removed) => void (removed || entered.push(name + path)));
  });
  // Everything twice: what the first answer sets, the second request could bring back.
  for (let time = 0; time < 2; time++) {
    await askFromMain();
    await askFromPage();
  }
  await allArrived(2);
  expect(server.cookiesSent()).toEqual([]);

  // No answer got a cookie into a jar; what the frame's script kept itself is gone again.
  const entered = await app.evaluate(() => (globalThis as Record<string, unknown>)['tourEntered'] as string[]);
  expect(new Set(entered)).toEqual(new Set(scriptPaths.map((path) => `script${path}`)));
  const jars = () =>
    app.evaluate(async ({ session }) => {
      const names = async (target: Electron.Session) => (await target.cookies.get({})).map(({ name }) => name);
      return {
        default: await names(session.defaultSession),
        follows: await names(session.fromPartition('follows', { cache: false })),
        later: await names(session.fromPartition('tour-later')),
        kept: await names(session.fromPartition('persist:tour-kept')),
      };
    });
  await expect.poll(jars).toEqual({ default: [], follows: [], later: [], kept: [] });
  await app.close();
  expect(cookiesOnDisk()).toEqual([0, 0]);
});

test('an answer without a cookie reaches the page as it was sent', async () => {
  await start();
  const name = await page.evaluate(async () => (await fetch('https://plain.lurk.invalid/')).headers.get('X-Name'));
  expect(name).toBe('café');
});

test('cookies of an earlier version are never sent and go at the next start, and nothing else does', async () => {
  subscribed();
  await start();
  await page.evaluate(() => window.localStorage.setItem('lurk.sidebarWidth', '300'));
  await app.evaluate(async ({ net, session }) => {
    const { cookies: jar } = session.defaultSession;
    // As a version kept them that did not remove them.
    jar.removeAllListeners('changed');
    const expirationDate = Date.now() / 1000 + 31_536_000;
    for (const url of ['https://gql.twitch.tv', 'https://static-cdn.jtvnw.net'])
      await jar.set({ url, name: 'earlier', value: '1', secure: true, sameSite: 'no_restriction', expirationDate });
    await jar.flushStore();
    await net.fetch('https://gql.twitch.tv/held');
  });
  await page.evaluate(async () => {
    const image = new Image();
    image.src = 'https://static-cdn.jtvnw.net/held';
    await new Promise((resolve) => (image.onload = image.onerror = resolve));
  });
  const asked = server.asked.map(({ host, path }) => `${host}${path}`);
  for (const held of ['gql.twitch.tv/held', 'static-cdn.jtvnw.net/held']) expect(asked).toContain(held);
  expect(server.cookiesSent()).toEqual([]);
  await app.close();
  expect(cookiesOnDisk()[0]).toBeGreaterThan(0);

  server.asked.length = 0;
  await start();
  await expect.poll(() => server.asked.map(({ host }) => host)).toContain('gql.twitch.tv');
  expect(server.cookiesSent()).toEqual([]);
  await expect
    .poll(() => app.evaluate(async ({ session }) => (await session.defaultSession.cookies.get({})).length))
    .toBe(0);
  expect(await page.evaluate(() => window.localStorage.getItem('lurk.sidebarWidth'))).toBe('300');
  await app.close();
  expect(cookiesOnDisk()).toEqual([0]);
});

test('playlists and pieces of a video are fetched anew each time, and leave nothing on the disk', async () => {
  await start();
  await page.evaluate(async () => {
    for (let time = 0; time < 2; time++) {
      await window.lurk.twitch.playlist('https://usher.ttvnw.net/lurktour.m3u8');
      await window.lurk.twitch.segment('https://video.ttvnw.net/lurktour/1.ts', String(time), () => undefined);
    }
  });
  expectAsked('path', ['/lurktour.m3u8', '/lurktour/1.ts', '/lurktour.m3u8', '/lurktour/1.ts']);
  await app.close();
  expect(filesNaming(channel.login)).toEqual([]);
});

test('"Wiedergabeverlauf löschen …" leaves nothing of the channel in the data folder, and only that goes', async () => {
  await start();
  await page.evaluate(() => {
    window.localStorage.setItem('lurk.sidebarWidth', '300');
    window.lurk.library.record({
      target: { kind: 'live', login: 'lurktour' },
      channelLogin: 'lurktour',
      channelName: 'Lurktour',
      title: 'Lurktour',
      gameName: null,
      thumbnailURL: null,
      duration: null,
    });
  });
  await watch('live');
  await app.close();
  const names = (files: string[]) => new Set(files.map((file) => path.relative(dataDir, file).split(path.sep)[0]));
  expect(names(filesNaming(channel.login))).toEqual(new Set(['Cache', 'library.json']));
  expectKept('live');

  // Also what an earlier session left.
  await start();
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  expect(await page.evaluate(() => window.lurk.library.clearHistory())).toBe(true);
  await app.close();
  expect(filesNaming(channel.login)).toEqual([]);
  // The interface's own storage is no trace of a stream.
  await start();
  expect(await page.evaluate(() => window.localStorage.getItem('lurk.sidebarWidth'))).toBe('300');
});

test('with "Wiedergabeverlauf speichern" on the cache stays, and with it off nothing of a stream does', async () => {
  await start();
  await watch('on');
  await app.close();
  expectKept('on');

  // Turned off: what is there goes at once, and what is watched from then on when Lurk quits.
  await start();
  await expectCached(true);
  await saveHistory(false);
  await expectCached(false);
  await watch('off');
  await expectCached(true);
  await app.close();
  expect(filesNaming(channel.login)).toEqual([]);

  // Turned on again: what was watched while it was off goes at once, as quitting deletes nothing any more.
  await start();
  await watch('still-off');
  await expectCached(true);
  await saveHistory(true);
  await expectCached(false);
  await app.close();
  expect(filesNaming(channel.login)).toEqual([]);
});

test('Lurk quits although the cache cannot be emptied in time, and the next start does it', async () => {
  writeFileSync(inFolder('settings.json'), JSON.stringify({ privacy: { saveHistory: false } }));
  await start();
  await watch('late');
  await app.evaluate(({ session }) => {
    session.defaultSession.clearCache = () => new Promise(() => undefined);
  });
  await app.close();
  expectKept('late');

  await start();
  await expectCached(false);
  await app.close();
  expect(filesNaming(channel.login)).toEqual([]);
});

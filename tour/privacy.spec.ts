// Tour, part "privacy": what leaves Lurk, whoever asks – its pages, the main process, the sign-in of
// "Von Twitch übernehmen" – and in whichever session. A server on this computer (server.ts) answers
// for every host, so it needs no network, and nothing reaches a service.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import deFollows from '../locales/de/follows.json' with { type: 'json' };
import deShell from '../locales/de/shell.json' with { type: 'json' };
import enFollows from '../locales/en/follows.json' with { type: 'json' };
import enShell from '../locales/en/shell.json' with { type: 'json' };
import { startLurk } from './launch';
import { json, startServer, type Answer, type Asked, type TourServer } from './server';

let server: TourServer;
let app: ElectronApplication;
let page: Page;
let dataDir: string;

const channel = { id: '99999999999999', login: 'lurktour', displayName: 'Lurktour', profileImageURL: null };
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

/** Twitch's answers wait for this. */
let twitchAnswers: Promise<void>;

async function answer({ host }: Asked): Promise<Answer> {
  if (host === 'gql.twitch.tv') {
    await twitchAnswers;
    return json({ data: { users: [{ ...channel, stream: null, lastBroadcast: null }] } });
  }
  if (host.endsWith('reporting.lurk.invalid')) return { headers: reportAll };
  return json({});
}

async function start(...flags: string[]): Promise<void> {
  ({ app, page } = await startLurk(dataDir, ...server.flags(dataDir, '*'), ...flags));
}

test.beforeAll(async () => {
  server = await startServer(answer);
});

test.afterAll(() => server.close());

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
  expect(server.asked.map(({ host }) => host)).toEqual(['free.lurk.invalid']);
});

test('a start asks for the subscriptions once, and "Abos" asks again when the answer is old', async () => {
  subscribed();
  // Twitch answers once the page shows and knows of the question, as in real use.
  let release = () => {};
  twitchAnswers = new Promise((resolve) => (release = resolve));
  await start();
  await expect(page.locator('.header-icon-button:disabled')).toBeVisible();
  const questions = () => server.asked.filter(({ body }) => body.includes('users(ids:')).length;
  expect(questions()).toBe(1);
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

test('every session has the network filter and no spell checker, a later one too', async () => {
  await start();
  const sessions = await app.evaluate(async ({ net, session }) => {
    const follows = session.fromPartition('follows', { cache: false });
    const later = session.fromPartition('tour-later');
    const kept = session.fromPartition('persist:tour-kept');
    const look = async (target: Electron.Session, fetch: (url: string) => Promise<Response>) => ({
      spellChecker: target.isSpellCheckerEnabled(),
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
  const rules = { spellChecker: false, free: 200, listed: 'Error: net::ERR_BLOCKED_BY_CLIENT' };
  expect(sessions).toEqual({ default: rules, follows: rules, later: rules, kept: rules });
  expect(server.asked.map(({ host }) => host)).not.toContain('ad.doubleclick.net');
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
  expect(server.asked.map(({ host }) => host)).toEqual([
    'default.reporting.lurk.invalid',
    'bare.reporting.lurk.invalid',
  ]);
});

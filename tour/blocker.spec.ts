// Tour, part "blocker": the settings tab "Werbeblocker" (sections, own filters with their problems,
// a request the network filter blocks, statistics and log, reset through the system dialog the
// tour answers), the shield in the player with its popover (open, Esc, the switch restarts the
// stream, the link opens the tab), and a chat an own filter blocks. Needs network. Screenshots in
// tour/out/<platform>/.

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import deChat from '../locales/de/chat.json' with { type: 'json' };
import dePlayer from '../locales/de/player.json' with { type: 'json' };
import deSettings from '../locales/de/settings.json' with { type: 'json' };
import enChat from '../locales/en/chat.json' with { type: 'json' };
import enPlayer from '../locales/en/player.json' with { type: 'json' };
import enSettings from '../locales/en/settings.json' with { type: 'json' };
import { filterFailedOnly, passToTwitch, playFromSearch, searchableLiveStreams } from './live';

const screenshots = path.join('tour', 'out', process.platform);
const blockedHost = 'lurk-tour-blocked.example';
let app: ElectronApplication;
let page: Page;
let settingsWindow: Page;
let dataDir: string;
let player: typeof enPlayer;
let chat: typeof enChat;
let settingsText: typeof enSettings;
let login: string;

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'lurk-tour-'));
  app = await electron.launch({ args: ['.'], env: { ...process.env, LURK_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await expect(page.getByRole('navigation')).toBeVisible();
  const language = await page.evaluate(() => document.documentElement.lang);
  player = language === 'de' ? dePlayer : enPlayer;
  chat = language === 'de' ? deChat : enChat;
  settingsText = language === 'de' ? deSettings : enSettings;
  // Not following raids: a raid would replace the player, and with it the shield and its popover,
  // in the middle of a step (the tour does not test raids). It covers only the raid: if the broadcast
  // then ends, the step still fails, as for any channel that goes offline mid-tour.
  await page.evaluate(() => window.lurk.settings.update({ player: { muted: true, followRaids: false } }));
  const [top] = await searchableLiveStreams(page);
  login = top!.broadcaster.login;
  // The tour answers the system's confirmation itself (Playwright cannot click it).
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  mkdirSync(screenshots, { recursive: true });
});

test.afterEach(() => filterFailedOnly(page, 0));

test.afterAll(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const blockerText = () => settingsText.blocker;
const section = (title: string) => settingsWindow.getByRole('region', { name: title });

test('the tab "Werbeblocker" shows the switch, the statistics, the lists, the own filters and the log', async () => {
  [settingsWindow] = await Promise.all([
    app.waitForEvent('window'),
    page.evaluate(() => window.lurk.openSettings('blocker')),
  ]);
  const text = blockerText();
  await expect(settingsWindow.getByRole('tab', { name: settingsText.tabs.blocker })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(settingsWindow.getByRole('heading', { level: 1, name: text.introTitle })).toBeVisible();
  for (const title of [text.section, text.statsSection, text.listsSection, text.ownSection, text.logSection]) {
    await expect(settingsWindow.getByRole('heading', { level: 2, name: title })).toBeVisible();
  }
  await expect(settingsWindow.getByRole('switch', { name: text.enabled })).toBeChecked();
  await expect(section(text.listsSection)).toContainText(text.rules_other.replace('{{number}}', '10'));
  await section(text.listsSection).getByText(text.showRules).click();
  await expect(section(text.listsSection).locator('.filter-list')).toContainText('||spade.twitch.tv^');
  await expect(section(text.logSection)).toContainText(text.logEmpty);
  await expect(settingsWindow.getByRole('button', { name: text.reset })).toBeDisabled();
  expect(await settingsWindow.title()).toBe(settingsText.tabs.blocker);
});

test('own filters: saved, counted, and their problems named by line', async () => {
  const text = blockerText();
  const editor = settingsWindow.getByRole('textbox', { name: text.ownLabel });
  await expect(settingsWindow.getByRole('button', { name: text.apply })).toBeDisabled();
  await editor.fill(`! Tour\n||${blockedHost}^\n||x.example^$redirect=noop.js\nexample.org##.banner`);
  await settingsWindow.getByRole('button', { name: text.apply }).click();
  await expect(settingsWindow.getByText(text.saved)).toBeVisible();
  await expect(settingsWindow.getByRole('button', { name: text.apply })).toBeDisabled();
  const own = section(text.ownSection);
  await expect(own.locator('.form-line')).toContainText(text.activeRules);
  await expect(own.locator('.form-line .form-value')).toHaveText('1');
  await expect(own).toContainText(text.skipped_one);
  await expect(own).toContainText(
    text.issueLine
      .replace('{{line}}', '3')
      .replace('{{reason}}', text.issue.option.replace('{{name}}', 'redirect=noop.js')),
  );
  expect(readFileSync(path.join(dataDir, 'eigene-filter.txt'), 'utf8')).toContain(`||${blockedHost}^`);
  await settingsWindow.screenshot({ path: path.join(screenshots, 'settings-blocker.png') });
});

test('a request to a filtered server is blocked, counted and logged; reset clears it', async () => {
  const text = blockerText();
  const result = await page.evaluate(async (host) => {
    try {
      await fetch(`https://${host}/tour?id=1`);
      return 'fetched';
    } catch {
      return 'blocked';
    }
  }, blockedHost);
  expect(result).toBe('blocked');
  const stats = section(text.statsSection);
  await expect(stats.locator('.form-line').filter({ hasText: text.blockedRequests }).locator('.form-value')).toHaveText(
    '1',
  );
  const log = section(text.logSection);
  await expect(log.locator('.log-row')).toHaveCount(1);
  await expect(log.locator('.log-row')).toContainText(`${blockedHost}/tour`);
  await expect(log.locator('.log-rule')).toHaveText(`||${blockedHost}^`);
  await expect(log).not.toContainText('id=1');
  await settingsWindow.getByRole('button', { name: text.reset }).click();
  await expect(log).toContainText(text.logEmpty);
  await expect(stats.locator('.form-line').filter({ hasText: text.blockedRequests }).locator('.form-value')).toHaveText(
    '0',
  );
});

test('the shield opens its popover; Esc closes it; the link opens the tab', async () => {
  // Twitch may fail the search, and the player may meet "service error" (CI, 2026-11-24): the twitch.tv
  // link and "Erneut versuchen" ask again, which takes longer.
  test.setTimeout(180_000);
  // Twitch's answers go through the tour only while the stream starts: the other steps are about the
  // requests Lurk's own filter sees.
  const twitch = await passToTwitch(app);
  await playFromSearch(page, twitch, login);
  await app.evaluate(({ session }) => session.defaultSession.protocol.unhandle('https'));
  await page.getByRole('region', { name: player.player }).hover();
  const shield = page.getByRole('button', { name: player.blocker.name, exact: true });
  await expect(shield).toBeVisible();
  await expect(shield).toHaveAttribute('title', player.blocker.on);
  await shield.click();
  const popover = page.getByRole('dialog', { name: player.blocker.name });
  await expect(popover).toBeVisible();
  await expect(shield).toHaveAttribute('aria-expanded', 'true');
  await expect(popover.getByRole('switch', { name: player.blocker.name })).toBeChecked();
  await expect(popover.getByRole('columnheader', { name: player.blocker.thisStream })).toBeVisible();
  await expect(popover.getByRole('rowheader', { name: player.blocker.requests })).toBeVisible();
  // The bar stays while the popover is open.
  await page.waitForTimeout(3_000);
  await expect(page.locator('.control-bar')).toHaveClass(/is-visible/);
  await page.screenshot({ path: path.join(screenshots, 'player-blocker.png') });
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();
  await expect(shield).toBeFocused();
  // Keyboard focus back on the shield keeps the bar open (part 9a).
  expect(await shield.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
  await page.waitForTimeout(3_000);
  await expect(page.locator('.control-bar')).toHaveClass(/is-visible/);
  await shield.click();
  await popover.getByRole('button', { name: player.blocker.settings }).click();
  await expect(settingsWindow.getByRole('tab', { name: settingsText.tabs.blocker })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('a chat an own filter blocks says so with the rule, shows no status and stops', async () => {
  const text = blockerText();
  const chatRule = '||irc-ws.chat.twitch.tv^';
  const stage = page.getByRole('region', { name: player.player });
  const panel = page.getByRole('complementary', { name: chat.title });
  const lines = panel.getByRole('log', { name: chat.messages });
  const dot = panel.getByRole('img', { name: chat.connected });
  const spinner = panel.getByRole('status', { name: chat.connecting });
  const blockedLine = chat.blocked.replace('{{rule}}', chatRule);
  const blockedRequests = async () => (await page.evaluate(() => window.lurk.blocker.state())).totals.blockedRequests;
  const chatLogRows = section(text.logSection).locator('.log-row').filter({ hasText: 'irc-ws.chat.twitch.tv' });
  // Off and on with the bar's chat button: a new chat, which asks the blocker again.
  const reopenChat = async () => {
    await stage.hover();
    await page.getByRole('button', { name: chat.hide.split(' (')[0] }).click();
    await expect(panel).toHaveCount(0);
    await stage.hover();
    await page.getByRole('button', { name: chat.show.split(' (')[0] }).click();
    await expect(panel).toBeVisible();
  };
  // The own filters as a person writes them: the tour's own rule stays, the chat's is added.
  const editor = settingsWindow.getByRole('textbox', { name: text.ownLabel });
  const saveFilters = async (filters: string) => {
    await editor.fill(filters);
    await settingsWindow.getByRole('button', { name: text.apply }).click();
    await expect.poll(async () => (await page.evaluate(() => window.lurk.blocker.state())).user.text).toBe(filters);
  };

  await page.bringToFront();
  // The popover of the step before may still be open.
  if (
    (await page.getByRole('button', { name: player.blocker.name, exact: true }).getAttribute('aria-expanded')) ===
    'true'
  ) {
    await page.keyboard.press('Escape');
  }
  await expect(dot).toBeVisible({ timeout: 20_000 });
  const previous = await editor.inputValue();
  expect(previous).toContain(`||${blockedHost}^`);
  await saveFilters(`${previous}\n${chatRule}`);
  // A filter added while the chat runs does not cut it (as on macOS); the next connect is checked.
  const counted = await blockedRequests();
  await reopenChat();
  await expect(lines).toHaveText(blockedLine);
  await expect(dot).toHaveCount(0);
  await expect(spinner).toHaveCount(0);
  await page.screenshot({ path: path.join(screenshots, 'player-chat-gesperrt.png') });
  // No retries: longer than the first two of a dropped connection (2 s and 4 s) – one attempt, one
  // count, one log row.
  await page.waitForTimeout(10_000);
  expect(await blockedRequests()).toBe(counted + 1);
  await expect(chatLogRows).toHaveCount(1);
  await expect(chatLogRows.locator('.log-rule')).toHaveText(chatRule);
  await expect(lines).toHaveText(blockedLine);
  await expect(dot).toHaveCount(0);
  await expect(spinner).toHaveCount(0);
  // Opened anew, it asks again.
  await reopenChat();
  await expect(lines).toHaveText(blockedLine);
  await expect.poll(blockedRequests).toBe(counted + 2);
  await expect(chatLogRows).toHaveCount(2);
  // Removing the filter does not restart a blocked chat (as on macOS); opening it anew does.
  await saveFilters(previous);
  await page.waitForTimeout(5_000);
  await expect(lines).toHaveText(blockedLine);
  await expect(dot).toHaveCount(0);
  await reopenChat();
  await expect(dot).toBeVisible({ timeout: 20_000 });
  await expect(lines).not.toContainText(blockedLine);
  expect(await blockedRequests()).toBe(counted + 2);
});

test('the switch in the popover turns the blocker off and restarts the stream', async () => {
  await page.bringToFront();
  // Near the stage's left edge: the popover may still be open over its middle (small windows).
  await page.getByRole('region', { name: player.player }).hover({ position: { x: 24, y: 24 } });
  const shield = page.getByRole('button', { name: player.blocker.name, exact: true });
  if ((await shield.getAttribute('aria-expanded')) !== 'true') await shield.click();
  const popover = page.getByRole('dialog', { name: player.blocker.name });
  // A new session gets a new media source: the restart is seen, not assumed.
  const source = () =>
    page.locator('video.stage-video:not(.stage-clip)').evaluate((element: HTMLVideoElement) => element.currentSrc);
  const before = await source();
  await popover.getByRole('switch', { name: player.blocker.name }).click();
  await expect.poll(() => page.evaluate(async () => (await window.lurk.settings.get()).blocker.enabled)).toBe(false);
  // The stream starts again – without the blocker, as twitch.tv plays it – in place: the popover
  // stays open and shows the new state.
  await expect.poll(source, { timeout: 30_000 }).not.toBe(before);
  await expect(popover).toBeVisible();
  await expect(popover.getByRole('switch', { name: player.blocker.name })).not.toBeChecked();
  await expect(popover).toContainText(player.blocker.offDetail);
  await page.keyboard.press('Escape');
  await expect
    .poll(
      () =>
        page.locator('video.stage-video:not(.stage-clip)').evaluate((element: HTMLVideoElement) => element.currentTime),
      { timeout: 90_000 },
    )
    .toBeGreaterThan(1);
  await page.getByRole('region', { name: player.player }).hover();
  await expect(page.getByRole('button', { name: player.blocker.name, exact: true })).toHaveAttribute(
    'title',
    player.blocker.off,
  );
  // Off, the network filter lets everything through (the request fails only for want of a server).
  const counted = (await page.evaluate(() => window.lurk.blocker.state())).totals.blockedRequests;
  await page.evaluate(async (host) => {
    await fetch(`https://${host}/tour`).catch(() => undefined);
  }, blockedHost);
  expect((await page.evaluate(() => window.lurk.blocker.state())).totals.blockedRequests).toBe(counted);
  await expect(settingsWindow.getByRole('switch', { name: blockerText().enabled })).not.toBeChecked();
  await page.evaluate(() => window.lurk.settings.update({ blocker: { enabled: true } }));
});

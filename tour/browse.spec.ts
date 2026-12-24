// Tour, part "lists": Entdecken with its filters and the live preview, Kategorien with its genres, a
// category's page with its tag, the search's "Alle Ergebnisse". Needs network (as the GitHub runners
// have). Screenshots in tour/out/<platform>/. The sort and language pickers open system menus, which
// Playwright cannot click; the tour changes those settings directly and checks what the page makes of
// them, and answers the language's menu itself once, in the settings and on the page.

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import deBrowse from '../locales/de/browse.json' with { type: 'json' };
import deCommon from '../locales/de/common.json' with { type: 'json' };
import deSettings from '../locales/de/settings.json' with { type: 'json' };
import deShell from '../locales/de/shell.json' with { type: 'json' };
import enBrowse from '../locales/en/browse.json' with { type: 'json' };
import enCommon from '../locales/en/common.json' with { type: 'json' };
import enSettings from '../locales/en/settings.json' with { type: 'json' };
import enShell from '../locales/en/shell.json' with { type: 'json' };
import { streamLanguages } from '../src/shared/browse';
import { shown } from './live';

const screenshots = path.join('tour', 'out', process.platform);
let app: ElectronApplication;
let page: Page;
let dataDir: string;
let browse: typeof enBrowse;
let common: typeof enCommon;
let shell: typeof enShell;
let settingsText: typeof enSettings;

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'lurk-tour-'));
  app = await electron.launch({ args: ['.'], env: { ...process.env, LURK_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await expect(page.getByRole('navigation')).toBeVisible();
  const language = await page.evaluate(() => document.documentElement.lang);
  browse = language === 'de' ? deBrowse : enBrowse;
  common = language === 'de' ? deCommon : enCommon;
  shell = language === 'de' ? deShell : enShell;
  settingsText = language === 'de' ? deSettings : enSettings;
  await page.evaluate(() => window.lurk.settings.update({ player: { muted: true } }));
  mkdirSync(screenshots, { recursive: true });
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const front = () => page.locator('.page-layer:not(.is-covered)');
const tiles = () => front().locator('.stream-tile');
const subtitle = () => front().locator('.page-subtitle');
const tagField = () => front().getByRole('combobox', { name: browse.tag.label, exact: true });
/** The × of the capsule a chosen tag shows as (exact: the tiles are buttons named by their titles). */
const removeTag = (tag: string) =>
  front().getByRole('button', { name: browse.tag.removeNamed.replace('{{tag}}', tag), exact: true });
/** The same field and capsule on Kategorien, which says so in all its names: only genres work there. */
const genreField = () => front().getByRole('combobox', { name: browse.categories.genreLabel, exact: true });
const removeGenre = (genre: string) =>
  front().getByRole('button', { name: browse.categories.genreRemoveNamed.replace('{{tag}}', genre), exact: true });

/** Whether `locator` shows within `timeout`, for the steps that then ask Twitch again. */
const within = (locator: Locator, timeout: number): Promise<boolean> =>
  locator.waitFor({ timeout }).then(
    () => true,
    () => false,
  );

/**
 * Waits for the search page's answer about the channel: its row, or that none is called so. When Twitch
 * fails it, with or without the categories, Lurk shows its failure view; the tour presses "Erneut
 * versuchen" up to twice, as a person would. False when no answer came: the step then tries another term.
 */
async function searchAnswered(): Promise<boolean> {
  const answer = front().locator('.channel-row, .search-empty').first();
  const retry = front().getByRole('button', { name: common.retry, exact: true });
  for (let retries = 0; ; retries++) {
    if (!(await within(answer.or(retry).first(), 15_000))) return false;
    if (await answer.isVisible()) return true;
    if (retries === 2) return false;
    await retry.click();
    // The failure gives way to a spinner until Twitch answers again.
    if (await within(answer, 15_000)) return true;
  }
}

/** Types "Deutsch" into the page's tag field and takes a tag from Twitch's suggestions; its name. */
async function chooseTag(): Promise<string> {
  const options = front().getByRole('option');
  // A tag in plain letters: Twitch suggests tags in decorative letters too ("DᴇᴜᴛꜱᴄʜEɴɢʟɪꜱᴄʜ"), and
  // finds no stream for them (CI, 2026-11-24). "Deutsch" itself when listed: Twitch does not list it
  // first, and a compound tag may have nobody live.
  const plain = options.filter({ hasText: /^\s*[A-Za-zÄÖÜäöüß0-9]+\s*$/ });
  const exact = options.filter({ hasText: /^\s*deutsch\s*$/i });
  // Twitch now and then fails the suggestions or lets them time out (CI, 2026-11-24), and Lurk asks
  // again only when the text changes: the tour types it again, as a person would.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await tagField().fill('');
    await tagField().fill('Deutsch');
    if (await within(plain.first(), 8_000)) break;
  }
  await expect(plain.first()).toBeVisible();
  const option = (await exact.count()) > 0 ? exact.first() : plain.first();
  const tag = (await option.textContent())!.trim();
  await option.click();
  return tag;
}

test('Entdecken shows live streams as tiles', async () => {
  // Twitch now and then fails a list or lets it time out (browse.streams, CI 2026-11-24); shown()
  // asks again from Lurk's failure view, up to three times.
  test.setTimeout(180_000);
  await page.getByRole('navigation').getByRole('button', { name: shell.nav.browse, exact: true }).click();
  await expect(front().getByRole('heading', { level: 1, name: shell.pages.browse })).toBeVisible();
  await shown(page, tiles().first());
  expect(await tiles().count()).toBeGreaterThan(5);
  await expect(subtitle()).toHaveText(
    [browse.contentStreams.all, browse.sort.VIEWER_COUNT, browse.language.all].join(' · '),
  );
  // Every tile: the LIVE badge, viewers, a title line, the channel.
  const first = tiles().first();
  await expect(first.locator('.live-badge')).toBeVisible();
  await expect(first.locator('.pill').first()).toBeVisible();
  await page.screenshot({ path: path.join(screenshots, '10-entdecken.png') });
});

test('the content type, sort and language change the context line and the list', async () => {
  // IRL asks Twitch for its categories, then for their streams: two of Lurk's 10 s timeouts in a
  // row before an answer or the failure view, each asked again by shown().
  test.setTimeout(240_000);
  await front().getByRole('radio', { name: browse.content.irl }).click();
  await expect(subtitle()).toContainText(browse.contentStreams.irl);
  await shown(page, tiles().first(), 35_000);
  await page.evaluate(() => window.lurk.settings.update({ browse: { browseSort: 'RECENT', language: 'DE' } }));
  await expect(subtitle()).toHaveText([browse.contentStreams.irl, browse.sort.RECENT, browse.language.DE].join(' · '));
  // The sort button names the choice (exact: the tiles are buttons named by their stream titles).
  await expect(
    front().getByRole('button', { name: `${browse.sort.label}: ${browse.sort.RECENT}`, exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: path.join(screenshots, '11-entdecken-filter.png') });
  await page.evaluate(() =>
    window.lurk.settings.update({ browse: { browseContent: 'all', browseSort: 'VIEWER_COUNT', language: '' } }),
  );
  await expect(subtitle()).toHaveText(
    [browse.contentStreams.all, browse.sort.VIEWER_COUNT, browse.language.all].join(' · '),
  );
});

test('"Sprache der Streams" in the settings and the language on the page are one choice', async () => {
  const [settings] = await Promise.all([
    app.waitForEvent('window'),
    page.evaluate(() => window.lurk.openSettings('playback')),
  ]);
  const { all, DE: german } = browse.language;
  const inSettings = (name: string) =>
    settings.getByRole('button', { name: `${settingsText.playback.languageLabel}: ${name}`, exact: true });
  const onPage = (name: string) =>
    front().getByRole('button', { name: `${browse.language.label}: ${name}`, exact: true });
  // Only the picker's menu is answered; the app menu, rebuilt on a settings change meanwhile, passes.
  const answerMenu = (label: string) =>
    app.evaluate(({ Menu }, chosen) => {
      const original = Menu.buildFromTemplate;
      Menu.buildFromTemplate = ((template: Electron.MenuItemConstructorOptions[]) => {
        if (!template.some((entry) => entry.label === chosen)) return original(template);
        Menu.buildFromTemplate = original;
        (globalThis as unknown as { tourMenu: unknown }).tourMenu = template.map((entry) => entry.label);
        return {
          popup: (options: Electron.PopupOptions = {}) => {
            (template.find((entry) => entry.label === chosen)?.click as (() => void) | undefined)?.();
            options.callback?.();
          },
        } as unknown as Electron.Menu;
      }) as typeof Menu.buildFromTemplate;
    }, label);

  await expect(inSettings(all)).toHaveText(all);
  await answerMenu(german);
  await inSettings(all).click();
  // The open page behind the settings window takes it, and the other way round.
  await expect(onPage(german)).toBeVisible();
  await expect(subtitle()).toContainText(german);
  await expect(inSettings(german)).toHaveText(german);
  const choices = streamLanguages.map((language) => browse.language[language || 'all']);
  const listed = () => app.evaluate(() => (globalThis as unknown as { tourMenu: unknown }).tourMenu);
  expect(await listed()).toEqual(choices);
  await answerMenu(all);
  await onPage(german).click();
  await expect(inSettings(all)).toHaveText(all);
  await expect(subtitle()).toContainText(all);
  expect(await listed()).toEqual(choices);
  await settings.close();
});

test('a tag from the suggestions filters and shows as a capsule', async () => {
  // Up to three rounds of suggestions, then the tag's list asked again by shown().
  test.setTimeout(240_000);
  const tag = await chooseTag();
  await expect(subtitle()).toContainText(`#${tag}`);
  await expect(removeTag(tag)).toBeVisible();
  // Chosen and removed with the mouse, neither the capsule's × nor the field takes the focus.
  await expect(removeTag(tag)).not.toBeFocused();
  await shown(page, tiles().first());
  await removeTag(tag).click();
  await expect(subtitle()).not.toContainText('#');
  await expect(tagField()).not.toBeFocused();
});

test('resting on a tile plays a muted live preview', async () => {
  // Entdecken's list again (the tag is gone), asked again by shown(), then up to four rests.
  test.setTimeout(240_000);
  await shown(page, tiles().first());
  // The preview opens its own Twitch session, which Twitch now and then fails ("service error", a
  // timeout; CI 2026-11-24); the tile then keeps its still image and does not ask again. The tour
  // leaves the tile and rests on it once more (a new session), then on the next two, as a person
  // would.
  let tile = tiles().first();
  for (const index of [0, 0, 1, 2]) {
    tile = tiles().nth(index);
    await tile.hover();
    if (await within(tile.locator('.live-preview.is-showing'), 12_000)) break;
    // Leaving stops the attempt.
    await page.mouse.move(5, 400);
    await expect(page.locator('.live-preview')).toHaveCount(0);
  }
  await expect(tile.locator('.live-preview.is-showing')).toBeVisible();
  const muted = await tile.locator('video').evaluate((video: HTMLVideoElement) => video.muted);
  expect(muted).toBe(true);
  await page.screenshot({ path: path.join(screenshots, '12-live-vorschau.png') });
  await page.mouse.move(5, 400);
  await expect(page.locator('.live-preview')).toHaveCount(0);
});

test('a tile opens the player; back shows Entdecken as it was', async () => {
  const count = await tiles().count();
  await tiles().nth(1).click();
  await expect(page.locator('.player-page')).toBeVisible();
  // The player names the window (the channel, or the login until Twitch answers), and takes the name
  // with it when it goes.
  await expect.poll(() => page.title()).not.toBe(shell.pages.browse);
  await page.getByRole('button', { name: shell.back }).click();
  await expect(page.locator('.player-page')).toHaveCount(0);
  await expect.poll(() => page.title()).toBe(shell.pages.browse);
  // Kept, not loaded again: the same tiles at once.
  expect(await tiles().count()).toBe(count);
});

test('Kategorien opens a category with its streams', async () => {
  // Two lists, each asked again by shown() when Twitch fails it (CI, 2026-11-24).
  test.setTimeout(300_000);
  await page.getByRole('navigation').getByRole('button', { name: shell.nav.categories, exact: true }).click();
  const categories = front().locator('.category-tile');
  await shown(page, categories.first());
  await page.screenshot({ path: path.join(screenshots, '13-kategorien.png') });
  const name = (await categories.first().locator('.tile-title').textContent())!.trim();
  await categories.first().click();
  await expect(front().getByRole('heading', { level: 1, name })).toBeVisible();
  await expect.poll(() => page.title()).toBe(name);
  await shown(page, tiles().first());
  await expect(subtitle()).toContainText(browse.sort.VIEWER_COUNT);
  await page.screenshot({ path: path.join(screenshots, '14-kategorie.png') });

  // The smallest window with the widest sidebar: the controls go below the title, which keeps its room.
  const window = await app.browserWindow(page);
  const usual = await window.evaluate((own) => own.getContentSize());
  await window.evaluate((own) => own.setContentSize(980, 620));
  const divider = page.getByRole('separator', { name: shell.resizeSidebar, exact: true });
  const [width, widest] = await divider.evaluate((own) => [own.ariaValueNow!, own.ariaValueMax!]);
  await divider.focus();
  while ((await divider.getAttribute('aria-valuenow')) !== widest) await divider.press('ArrowRight');
  const title = front().getByRole('heading', { level: 1, name });
  await expect.poll(() => title.evaluate((own) => own.clientWidth)).toBeGreaterThanOrEqual(180);
  const [text, controls] = [await title.boundingBox(), await front().locator('.page-header-controls').boundingBox()];
  expect(controls!.y).toBeGreaterThanOrEqual(text!.y + text!.height);
  await page.screenshot({ path: path.join(screenshots, '14-kategorie-schmal.png') });
  while ((await divider.getAttribute('aria-valuenow')) !== width) await divider.press('ArrowLeft');
  await window.evaluate((own, size) => own.setContentSize(size[0]!, size[1]!), usual);
});

test('a tag filters the category page and stays with it', async () => {
  // Three lists, each asked again by shown(), and up to three rounds of suggestions.
  test.setTimeout(420_000);
  const { categorySort, language } = { categorySort: 'RECENT', language: 'DE' } as const;
  const tag = await chooseTag();
  await expect(removeTag(tag)).toBeVisible();
  // The line keeps the whole category's viewers in front; the tag comes last.
  await expect(subtitle()).toHaveText(
    new RegExp(`\\d.* · ${browse.sort.VIEWER_COUNT} · ${browse.language.all} · #${tag}$`),
  );
  await shown(page, tiles().first());
  await page.screenshot({ path: path.join(screenshots, '14-kategorie-tag.png') });
  // Another sort and language ask again with the tag.
  await page.evaluate((patch) => window.lurk.settings.update({ browse: patch }), { categorySort, language });
  await expect(subtitle()).toHaveText(
    new RegExp(`${browse.sort[categorySort]} · ${browse.language[language]} · #${tag}$`),
  );
  await shown(page, front().locator('.stream-tile, .empty-state'));
  // Covered by another page and back: as it was.
  const search = page.getByRole('combobox', { name: shell.search.label, exact: true });
  await search.fill('twitch.tv/twitch');
  await search.press('Enter');
  await expect(tagField()).toHaveCount(0);
  await page.getByRole('button', { name: shell.back, exact: true }).click();
  await expect(removeTag(tag)).toBeVisible();
  await page.evaluate(() => window.lurk.settings.update({ browse: { categorySort: 'VIEWER_COUNT', language: '' } }));
  await removeTag(tag).click();
  await expect(subtitle()).not.toContainText('#');
  await shown(page, tiles().first());
  // Any text is a tag; nobody uses this one, and the page says so.
  await tagField().fill('zzzlurktour');
  await tagField().press('Enter');
  await expect(subtitle()).toContainText('#zzzlurktour');
  await shown(page, front().getByRole('heading', { level: 2, name: browse.streams.emptyTitle, exact: true }));
  await expect(front().getByText(browse.streams.emptyText, { exact: true })).toBeVisible();
  await removeTag('zzzlurktour').click();
  await shown(page, tiles().first());
});

test('Kategorien finds a genre, and refuses an unknown one', async () => {
  // Up to four lists, each asked again by shown(), and up to three rounds of typing.
  test.setTimeout(420_000);
  await page.getByRole('navigation').getByRole('button', { name: shell.nav.categories, exact: true }).click();
  const categories = front().locator('.category-tile');
  await shown(page, categories.first());
  await expect(genreField()).toHaveAttribute('placeholder', browse.categories.genrePlaceholder);
  // The field holds its placeholders whole, in both languages and in this system's font.
  const examples = [deBrowse, enBrowse].flatMap((texts) => [texts.tag.placeholder, texts.categories.genrePlaceholder]);
  const cut = await genreField().evaluate((field: HTMLInputElement, texts) => {
    const style = getComputedStyle(field);
    const room = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const line = document.createElement('span');
    line.style.cssText = `position: absolute; white-space: pre; font: ${style.font}`;
    document.body.append(line);
    const tooWide = texts.flatMap((text) => {
      line.textContent = text;
      const { width } = line.getBoundingClientRect();
      return width > room ? [`"${text}" needs ${width} px of ${room}`] : [];
    });
    line.remove();
    return tooWide;
  }, examples);
  expect(cut).toEqual([]);
  // The field's own example, called so in German and English. In German "Egoshooter" holds it too and
  // comes first by name, but the exact one is the first suggestion, marked for Return. The genres come
  // a moment after the list; a text typed before gets its suggestions when it is typed again.
  const genre = 'Shooter';
  const options = front().getByRole('option');
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await genreField().fill('');
    await genreField().fill(genre.toLowerCase());
    if (await within(options.first(), 8_000)) break;
  }
  await expect(options.first()).toHaveText(genre);
  await expect(
    front().getByRole('listbox', { name: browse.categories.genreSuggestions, exact: true }).getByRole('option').first(),
  ).toHaveText(genre);
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(screenshots, '13-kategorien-genre-suche.png') });
  // With the keyboard, the focus goes along: to the capsule's ×, which Return, still held, does not press.
  await page.keyboard.down('Enter');
  await expect(removeGenre(genre)).toBeFocused();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(subtitle()).toHaveText([browse.categories.allTopics, browse.sort.VIEWER_COUNT, `#${genre}`].join(' · '));
  await expect(removeGenre(genre)).toBeFocused();
  await expect(removeGenre(genre)).toHaveAttribute('title', browse.categories.genreRemove);
  await shown(page, categories.first());
  // More than the most watched hundred hold: Twitch's own list of the genre, most watched first.
  expect(await categories.count()).toBeGreaterThan(20);
  await page.screenshot({ path: path.join(screenshots, '13-kategorien-genre.png') });
  // The genre stays with another content type; music has no shooters, and the page says so.
  await front().getByRole('radio', { name: browse.content.music }).click();
  await expect(subtitle()).toHaveText([browse.content.music, browse.sort.VIEWER_COUNT, `#${genre}`].join(' · '));
  await shown(page, front().getByText(browse.categories.emptyText, { exact: true }));
  await front().getByRole('radio', { name: browse.content.all, exact: true }).click();
  await removeGenre(genre).press('Enter');
  await expect(subtitle()).not.toContainText('#');
  await expect(genreField()).toBeFocused();
  await shown(page, categories.first());

  // An unknown genre: the system's beep – counted here, not heard – and the text stays in the field.
  await app.evaluate(({ shell: system }) => {
    const counted = globalThis as unknown as { tourBeeps: number };
    counted.tourBeeps = 0;
    system.beep = () => void (counted.tourBeeps += 1);
  });
  const beeps = () => app.evaluate(() => (globalThis as unknown as { tourBeeps: number }).tourBeeps);
  await genreField().fill('zzzlurktour');
  await genreField().press('Enter');
  await expect.poll(beeps).toBe(1);
  await expect(genreField()).toHaveValue('zzzlurktour');
  await expect(genreField()).toBeFocused();
  await expect(subtitle()).not.toContainText('#');
  await genreField().fill('');
});

test('the search lists the channel of that name and the categories on its own page', async () => {
  // Up to three terms, each asked again twice, with a pause between them.
  test.setTimeout(300_000);
  const search = page.getByRole('combobox', { name: shell.search.label, exact: true });
  const channels = front().locator('.channel-row');
  const categories = front().locator('.category-tile');
  let found = '';
  // Twitch now and then answers without categories, or fails one half of the search or both (CI,
  // 2026-11-24); the step takes the first term it lists both for. All three are categories, and
  // channels called exactly so.
  for (const [index, term] of ['minecraft', 'fortnite', 'valorant'].entries()) {
    // A person waits a moment before trying another term.
    if (index > 0) await page.waitForTimeout(5_000);
    await search.fill(term);
    const all = page.getByRole('option', { name: new RegExp(shell.search.allSubtitle) });
    await expect(all).toBeVisible({ timeout: 15_000 });
    await all.click();
    await expect(
      front().getByRole('heading', { level: 1, name: browse.search.title.replace('{{term}}', term) }),
    ).toBeVisible();
    if (!(await searchAnswered())) continue;
    found = term;
    if ((await channels.count()) > 0 && (await categories.count()) > 0) break;
  }
  // The one channel of that name, and none that is only called alike: nothing is subscribed here.
  await expect(channels).toHaveCount(1);
  await expect(channels.locator('.tile-title')).toHaveText(new RegExp(`^${found}$`, 'i'));
  await expect(
    front().getByRole('heading', { level: 2, name: new RegExp(browse.search.channelsSection) }),
  ).toBeVisible();
  // Counts in the interface language, singular or plural.
  await expect(subtitle()).toHaveText(/^\d[\d.,]* \S+ · \d[\d.,]* \S+$/);
  await expect(categories.first()).toBeVisible();
  await page.screenshot({ path: path.join(screenshots, '15-suche.png') });
});

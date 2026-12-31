// Tour, part "licences": "Lizenzen …" from the menu, its three texts, the keyboard, the ways to the source and to
// Chromium's own page, and what Lurk says when that page is missing – in German and in English. Needs no network.
// Screenshots in light, dark and forced colours in tour/out/<platform>/.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import deLicences from '../locales/de/licences.json' with { type: 'json' };
import deMenu from '../locales/de/menu.json' with { type: 'json' };
import enLicences from '../locales/en/licences.json' with { type: 'json' };
import enMenu from '../locales/en/menu.json' with { type: 'json' };
import { startLurk } from './launch';

const screenshots = path.join('tour', 'out', process.platform);
/** Each part's file, and words that only it holds. */
const parts = [
  { part: 'lurk', file: 'LICENSE', words: 'GNU GENERAL PUBLIC LICENSE' },
  { part: 'components', file: 'THIRD_PARTY_NOTICES.txt', words: 'DASH Industry Forum' },
  { part: 'electron', file: 'node_modules/electron/LICENSE', words: 'Electron contributors' },
] as const;

for (const { language, text, menu } of [
  { language: 'de', text: deLicences, menu: deMenu },
  { language: 'en', text: enLicences, menu: enMenu },
]) {
  test.describe(`in "${language}"`, () => {
    // One app for all steps: a failing step skips the rest instead of starting a fresh app.
    test.describe.configure({ mode: 'serial' });

    let app: ElectronApplication;
    let page: Page;
    let licences: Page;
    let chromium: Page;
    let dataDir: string;

    /** Asked in the main process, which knows a new window at once; app.windows() hears of it later. */
    const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    const nativeTitle = async (of: Page) => (await app.browserWindow(of)).evaluate((window) => window.getTitle());
    /** The addresses Lurk gave the system browser. */
    const opened = () => app.evaluate(() => (globalThis as unknown as { tourOpened: string[] }).tourOpened);
    const choice = (part: (typeof parts)[number]['part']) =>
      licences.getByRole('radio', { name: text[part].name, exact: true });
    const licenceText = () => licences.getByRole('region');
    const chromiumButton = () => licences.getByRole('button', { name: text.electron.chromium });
    const picture = (of: Page, name: string) =>
      of.screenshot({ path: path.join(screenshots, `licences-${language}-${name}.png`) });

    /** Clicks "Lizenzen …" in the menu bar; says in which menu it stands, and below which entry. */
    const clickInMenu = () =>
      app.evaluate(({ Menu }, label) => {
        for (const { label: name, submenu } of Menu.getApplicationMenu()?.items ?? []) {
          const place = submenu?.items.findIndex((item) => item.label === label) ?? -1;
          if (place < 0) continue;
          submenu!.items[place]!.click();
          return [name, submenu!.items[place - 1]?.label];
        }
        return null;
      }, menu.licences);

    test.beforeAll(async () => {
      dataDir = mkdtempSync(path.join(os.tmpdir(), 'lurk-tour-'));
      ({ app, page } = await startLurk(
        dataDir,
        `--tour-language=${language}`,
        '-r',
        path.resolve('tour', 'language.mjs'),
      ));
      // Never the real system browser: the tour notes the address.
      await app.evaluate(({ shell }) => {
        const addresses: string[] = [];
        (globalThis as unknown as { tourOpened: string[] }).tourOpened = addresses;
        shell.openExternal = async (url) => void addresses.push(url);
      });
      mkdirSync(screenshots, { recursive: true });
    });

    test.afterAll(async () => {
      await app?.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    test('opens from the menu, right below "Über Lurk", and only once', async () => {
      const [window, place] = await Promise.all([app.waitForEvent('window'), clickInMenu()]);
      licences = window;
      expect(place).toEqual([process.platform === 'darwin' ? 'Lurk' : menu.help, menu.about]);
      await expect(licences.getByRole('heading', { level: 1 })).toHaveText(text.title);
      // The page names its window, and the window hears of it a moment later.
      await expect.poll(() => nativeTitle(licences)).toBe(text.title);
      expect(await licences.evaluate(() => document.documentElement.lang)).toBe(language);
      // The page gives nothing the focus by itself.
      expect(await licences.evaluate(() => document.activeElement === document.body)).toBe(true);
      await clickInMenu();
      expect(await windowCount()).toBe(2);
    });

    test('is named and built for screen readers', async () => {
      // The region's name holds a colon: unquoted, YAML would end there.
      await expect(licences.locator('body')).toMatchAriaSnapshot(`
        - banner:
          - heading "${text.title}" [level=1]
          - paragraph: ${JSON.stringify(text.intro)}
        - main:
          - radiogroup "${text.choice}":
            - radio "${text.lurk.name}" [checked]
            - radio "${text.components.name}"
            - radio "${text.electron.name}"
          - paragraph: ${text.lurk.note}
          - button "${text.lurk.source}"
          - 'region "${text.textLabel.replace('{{name}}', text.lurk.name)}"'
      `);
    });

    test('shows the three texts word for word, without a way to scroll sideways', async () => {
      for (const { part, file, words } of parts) {
        await choice(part).click();
        await expect(choice(part)).toBeChecked();
        const shown = licences.getByRole('region', { name: text.textLabel.replace('{{name}}', text[part].name) });
        await expect(shown).toContainText(words);
        await expect(shown).toHaveAttribute('lang', 'en');
        expect(await shown.evaluate((element) => element.textContent)).toBe(readFileSync(file, 'utf8'));
        await expect(licences.getByText(text[part].note, { exact: true })).toBeVisible();
        expect(await shown.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      }
      // 80 columns stand in one line, in this system's monospaced font and beside its scroll bar.
      const room = await licenceText().evaluate((element) => {
        const { font, paddingLeft, paddingRight } = getComputedStyle(element);
        const context = document.createElement('canvas').getContext('2d')!;
        context.font = font;
        const inner = element.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
        return inner - context.measureText('0'.repeat(80)).width;
      });
      expect(room).toBeGreaterThanOrEqual(0);
    });

    test('works with the keyboard alone', async () => {
      const { keyboard } = licences;
      // Focus alone chooses nothing, and the step before ended with another part.
      await choice('lurk').click();
      await keyboard.press('Tab');
      await expect(licences.getByRole('button', { name: text.lurk.source })).toBeFocused();
      await keyboard.press('Tab');
      await expect(licenceText()).toBeFocused();
      // The ring lies inside: the window's edge would cut off one around it.
      await expect(licenceText()).toHaveCSS('outline-offset', '-2px');
      await expect(licenceText()).toHaveCSS('outline-style', 'solid');
      const fromTop = () => licenceText().evaluate((element) => element.scrollTop);
      const toEnd = () =>
        licenceText().evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
      await keyboard.press('PageDown');
      await expect.poll(fromTop).toBeGreaterThan(0);
      await keyboard.press('End');
      await expect.poll(toEnd).toBeLessThanOrEqual(1);
      await keyboard.press('Shift+Tab');
      await keyboard.press('Shift+Tab');
      await expect(choice('lurk')).toBeFocused();
      // The arrow keys choose at once, the choice keeps the focus, and the next text starts at its top.
      await keyboard.press('ArrowRight');
      await expect(choice('components')).toBeFocused();
      await expect(choice('components')).toBeChecked();
      expect(await fromTop()).toBe(0);
      // This part leads nowhere: the text comes right after the choice.
      await keyboard.press('Tab');
      await expect(licenceText()).toBeFocused();
      // Escape leaves the window open, as in the settings.
      await keyboard.press('Escape');
      expect(await windowCount()).toBe(2);
    });

    test('opens the source in the system browser', async () => {
      await choice('lurk').click();
      await licences.getByRole('button', { name: text.lurk.source }).click();
      await expect.poll(opened).toEqual(['https://github.com/Lurk-App/lurk']);
    });

    test('says so when Chromium’s page is missing, and opens no empty window', async () => {
      await choice('electron').click();
      // Never the real message, which waits for a click. Electron's own folder is somewhere else for a moment.
      await app.evaluate(({ app: lurk, dialog }) => {
        const kept = { getAppPath: lurk.getAppPath, showMessageBox: dialog.showMessageBox };
        const seen: string[][] = [];
        Object.assign(globalThis, { tourKept: kept, tourMessages: seen });
        lurk.getAppPath = () => '/no/such/folder';
        dialog.showMessageBox = (async (...args: unknown[]) => {
          const { message, detail } = args.at(-1) as Electron.MessageBoxOptions;
          seen.push([message, detail ?? '']);
          return { response: 0, checkboxChecked: false };
        }) as typeof dialog.showMessageBox;
      });
      await chromiumButton().click();
      await expect
        .poll(() => app.evaluate(() => (globalThis as unknown as { tourMessages: string[][] }).tourMessages))
        .toEqual([[menu.chromiumLicencesMissingTitle, menu.chromiumLicencesMissing]]);
      expect(await windowCount()).toBe(2);
      await app.evaluate(({ app: lurk, dialog }) => {
        const { tourKept: kept } = globalThis as unknown as {
          tourKept: { getAppPath: typeof lurk.getAppPath; showMessageBox: typeof dialog.showMessageBox };
        };
        lurk.getAppPath = kept.getAppPath;
        dialog.showMessageBox = kept.showMessageBox;
      });
    });

    test('opens Chromium’s page in a window of its own, without the bridge', async () => {
      [chromium] = await Promise.all([app.waitForEvent('window'), chromiumButton().click()]);
      await expect(chromium).toHaveURL('lurk://chromium/licences.html');
      await expect(chromium.locator('.open-sourced')).toContainText(
        'Chromium software is made available as source code',
      );
      // The page has 5.6 MB: its beginning is there before the rest.
      await expect.poll(() => chromium.locator('.product').count()).toBeGreaterThan(400);
      await expect.poll(() => nativeTitle(chromium)).toBe(menu.chromiumLicencesWindowTitle);
      expect(await chromium.evaluate(() => 'lurk' in window)).toBe(false);
      await chromiumButton().click();
      // The second click has opened no second window.
      expect(await windowCount()).toBe(3);
    });

    test('is readable in light, dark and forced colours', async () => {
      // Playwright tells every page "light"; this one is to hear what Lurk's setting tells it.
      await chromium.emulateMedia({ colorScheme: null });
      for (const { mode, canvas, letters } of [
        { mode: 'light', canvas: 'rgb(246, 245, 249)', letters: 'rgb(0, 0, 0)' },
        { mode: 'dark', canvas: 'rgb(18, 16, 22)', letters: 'rgb(255, 255, 255)' },
      ] as const) {
        await page.evaluate((next) => window.lurk.settings.update({ appearance: { mode: next } }), mode);
        await expect(licences.locator('body')).toHaveCSS('background-color', canvas);
        await expect(licenceText()).toHaveCSS('color', letters);
        // Chromium's page takes the system's own colours for the same mode.
        await expect(chromium.locator('body')).toHaveCSS('color', letters);
        for (const { part } of parts) {
          await choice(part).click();
          // Hover fades, so the picture shows the settled state.
          await licences.waitForTimeout(400);
          await picture(licences, `${mode}-${part}`);
        }
        await picture(chromium, `${mode}-chromium`);
      }

      // Forced colours take every background and shadow away; the choice still has to show, in the system's own pair
      // for a selection. That the two parts differ would not do: without the rule one is opaque, the other is not.
      await licences.emulateMedia({ forcedColors: 'active' });
      const selection = await licences.evaluate(() => {
        const probe = document.createElement('i');
        probe.style.cssText = 'forced-color-adjust: none; background: Highlight; color: HighlightText';
        document.body.append(probe);
        const { backgroundColor, color } = getComputedStyle(probe);
        probe.remove();
        return { backgroundColor, color };
      });
      await expect(choice('electron')).toHaveCSS('background-color', selection.backgroundColor);
      await expect(choice('electron')).toHaveCSS('color', selection.color);
      await picture(licences, 'forced-colours');
      await licences.emulateMedia({ forcedColors: null });
    });

    // After the pictures: Lurk stops the navigation, and Playwright waits for its end before it looks there again.
    test('sends a link on Chromium’s page to the system browser, and the page stays', async () => {
      await chromium.locator('.open-sourced a').click({ noWaitAfter: true });
      await expect.poll(opened).toContain('https://source.chromium.org/chromium');
      expect(chromium.url()).toBe('lurk://chromium/licences.html');
      expect(await windowCount()).toBe(3);
    });

    test('closes without taking Chromium’s window along', async () => {
      await licences.close();
      await expect.poll(windowCount).toBe(2);
      expect(chromium.isClosed()).toBe(false);
      await chromium.close();
      await expect.poll(windowCount).toBe(1);
    });
  });
}

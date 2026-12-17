// "Über Lurk": what the system's panel is told, and how the menu of each system opens it. The panel
// itself belongs to the system; nothing here shows it.

import { readFileSync } from 'node:fs';
import type { MenuItemConstructorOptions } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import de from '../locales/de/menu.json' with { type: 'json' };
import en from '../locales/en/menu.json' with { type: 'json' };

const electron = vi.hoisted(() => ({
  languages: ['de-DE'],
  setAboutPanelOptions: vi.fn(),
  showAboutPanel: vi.fn(),
  template: [] as unknown[],
}));
vi.mock('electron', () => ({
  app: {
    getName: () => 'Lurk',
    getVersion: () => '0.1.0',
    getPreferredSystemLanguages: () => electron.languages,
    setAboutPanelOptions: electron.setAboutPanelOptions,
    showAboutPanel: electron.showAboutPanel,
  },
  Menu: { buildFromTemplate: (template: unknown[]) => (electron.template = template), setApplicationMenu: vi.fn() },
}));
vi.mock('../src/main/windows', () => ({ openSettingsWindow: vi.fn(), sendCommand: vi.fn() }));
vi.mock('../src/main/settingsStore', () => ({ settingsStore: { get: () => ({ player: { showChat: true } }) } }));

const platform = process.platform;
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform });
  vi.clearAllMocks();
});

describe('"Über Lurk"', () => {
  it.each([
    ['de-DE', de],
    ['en-US', en],
  ])('says that Lurk is unofficial, in the one line every system shows (%s)', async (language, texts) => {
    electron.languages = [language];
    vi.resetModules();
    const { describeApp } = await import('../src/main/about');
    describeApp();
    expect(electron.setAboutPanelOptions.mock.calls).toEqual([
      [
        {
          applicationName: 'Lurk',
          applicationVersion: '0.1.0',
          version: '',
          copyright: `${texts.aboutNotice}\nCopyright © Lurk contributors`,
        },
      ],
    ]);
  });

  it('is the published notice: unofficial, and tied to none of the three services', () => {
    const published = readFileSync(new URL('../.github/release-notes.md', import.meta.url), 'utf8');
    for (const [{ aboutNotice }, word] of [
      [de, 'inoffizielles'],
      [en, 'unofficial'],
    ] as const) {
      expect(published).toContain(aboutNotice);
      for (const part of [word, 'Twitch', 'Kick', 'YouTube']) expect(aboutNotice).toContain(part);
    }
  });

  /** The one "Über Lurk" of a system's menu bar. */
  async function aboutItem(name: NodeJS.Platform) {
    Object.defineProperty(process, 'platform', { value: name });
    vi.resetModules();
    electron.languages = ['de-DE'];
    (await import('../src/main/menu')).installMenu();
    const items = (electron.template as MenuItemConstructorOptions[]).flatMap((menu) =>
      (menu.submenu as MenuItemConstructorOptions[])
        .filter((item) => item.label === de.about)
        .map((item) => ({ menu: menu.label, item })),
    );
    expect(items).toHaveLength(1);
    return items[0]!;
  }

  it('is the system’s own entry in the Lurk menu on macOS', async () => {
    const { menu, item } = await aboutItem('darwin');
    expect(menu).toBe('Lurk');
    expect(item).toEqual({ role: 'about', label: de.about });
  });

  it.each(['win32', 'linux'] as const)('opens from "Hilfe" on %s', async (name) => {
    const { menu, item } = await aboutItem(name);
    expect(menu).toBe(de.help);
    // A role would leave the click unused.
    expect(item.role).toBeUndefined();
    item.click!({} as never, undefined, {} as never);
    expect(electron.showAboutPanel).toHaveBeenCalledOnce();
  });
});

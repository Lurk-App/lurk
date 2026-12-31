// The window's notices: which one shows, for how long, and what its action does; and what Lurk says
// about a data file it could not use or cannot save, and when the page asks for that.

import { createInstance } from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dataFileNames, type DataFileId, type DataNotice } from '../src/shared/dataFiles';
import { languages, type Language } from '../src/shared/language';
import { resources } from '../src/renderer/src/i18n';
import { dataNoticeText, watchDataNotices } from '../src/renderer/src/shell/dataNotices';
import type * as WindowToasts from '../src/renderer/src/shell/windowToasts';

let toasts: typeof WindowToasts;
const shown = () => toasts.currentWindowToast()?.text ?? null;

beforeEach(async () => {
  vi.useFakeTimers();
  // A window of its own: the notices are the module's.
  vi.resetModules();
  toasts = await import('../src/renderer/src/shell/windowToasts');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the window’s notices', () => {
  it('show for 6 s, an error for 7 s', () => {
    toasts.allowWindowToasts();
    toasts.showWindowToast('downloads', { text: 'saved' });
    vi.advanceTimersByTime(5999);
    expect(shown()).toBe('saved');
    vi.advanceTimersByTime(1);
    expect(shown()).toBeNull();
    toasts.showWindowToast('downloads', { text: 'failed', error: true });
    vi.advanceTimersByTime(6999);
    expect(shown()).toBe('failed');
    vi.advanceTimersByTime(1);
    expect(shown()).toBeNull();
  });

  it('wait until the window is visible; only then does their time run', () => {
    toasts.showWindowToast('data', { text: 'set aside', error: true });
    toasts.showWindowToast('downloads', { text: 'saved' });
    vi.advanceTimersByTime(60_000);
    expect(shown()).toBeNull();
    toasts.allowWindowToasts();
    expect(shown()).toBe('saved');
    vi.advanceTimersByTime(6000);
    expect(shown()).toBe('set aside');
    vi.advanceTimersByTime(999);
    expect(shown()).toBe('set aside');
    // Asked for again, it does not begin anew.
    toasts.allowWindowToasts();
    vi.advanceTimersByTime(1);
    expect(shown()).toBeNull();
  });

  it('come in the order of their sources, whichever came last', () => {
    toasts.allowWindowToasts();
    for (const source of [...toasts.toastOrder].reverse()) {
      toasts.showWindowToast(source, { text: source });
      expect(shown()).toBe(source);
    }
    expect(toasts.toastOrder).toEqual(['hiding', 'downloads', 'multiview', 'data']);
    toasts.showWindowToast('data', { text: 'later' });
    expect(shown()).toBe('hiding');
  });

  it('under a more important one, show again only while their own time runs', () => {
    toasts.allowWindowToasts();
    toasts.showWindowToast('data', { text: 'long', error: true });
    toasts.showWindowToast('multiview', { text: 'short' });
    vi.advanceTimersByTime(1000);
    toasts.showWindowToast('hiding', { text: 'hidden' });
    vi.advanceTimersByTime(5500);
    // "short" ended under "hidden"; "long" has half a second left when "hidden" has.
    expect(shown()).toBe('hidden');
    vi.advanceTimersByTime(500);
    expect(shown()).toBeNull();
    toasts.showWindowToast('data', { text: 'long', error: true });
    toasts.showWindowToast('multiview', { text: 'short' });
    vi.advanceTimersByTime(6000);
    expect(shown()).toBe('long');
  });

  it('a new one from the same source takes the place of the last and has the whole time', () => {
    toasts.allowWindowToasts();
    toasts.showWindowToast('downloads', { text: 'loading' });
    toasts.showWindowToast('data', { text: 'other', error: true });
    vi.advanceTimersByTime(5000);
    toasts.showWindowToast('downloads', { text: 'saved' });
    vi.advanceTimersByTime(5999);
    expect(shown()).toBe('saved');
    vi.advanceTimersByTime(1);
    // The other source's time ran on meanwhile.
    expect(shown()).toBeNull();
  });

  it('the action runs, and its notice goes', () => {
    toasts.allowWindowToasts();
    const onClick = vi.fn();
    toasts.showWindowToast('data', { text: 'first', action: { label: 'Show', onClick } });
    const first = toasts.currentWindowToast();
    expect(first?.action?.label).toBe('Show');
    first?.action?.onClick();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(shown()).toBeNull();
    // Pressed while it fades out, after the next one came: the next one stays, with its whole time.
    toasts.showWindowToast('data', { text: 'second' });
    first?.action?.onClick();
    vi.advanceTimersByTime(5999);
    expect(shown()).toBe('second');
  });

  it('tell the window about every change, and hand out the same notice until then', () => {
    const changed = vi.fn();
    const stop = toasts.watchWindowToast(changed);
    toasts.allowWindowToasts();
    changed.mockClear();
    toasts.showWindowToast('data', { text: 'one' });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(toasts.currentWindowToast()).toBe(toasts.currentWindowToast());
    vi.advanceTimersByTime(6000);
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    toasts.showWindowToast('data', { text: 'two' });
    expect(changed).toHaveBeenCalledTimes(2);
  });
});

describe('the page asks for the notices about the data files', () => {
  /** What the main process has to hand over, and the page as far as it matters here. */
  function page(hidden: boolean) {
    let waiting: DataNotice[] = [];
    const heard = new Set<() => void>();
    const seen = new Set<() => void>();
    const document = {
      hidden,
      addEventListener: (_name: 'visibilitychange', listener: () => void) => seen.add(listener),
      removeEventListener: (_name: 'visibilitychange', listener: () => void) => seen.delete(listener),
    };
    const notices = async () => {
      const taken = waiting;
      waiting = [];
      return taken;
    };
    const onNotice = (listener: () => void) => {
      heard.add(listener);
      return () => heard.delete(listener);
    };
    vi.stubGlobal('document', document);
    vi.stubGlobal('window', { lurk: { data: { notices, onNotice } } });
    const run = async (listeners: Set<() => void>) => {
      for (const listener of listeners) listener();
      await Promise.resolve();
      await Promise.resolve();
    };
    return {
      /** The main process has a new one, and says so. */
      report: (notice: DataNotice) => {
        waiting.push(notice);
        return run(heard);
      },
      turn: (toHidden: boolean) => {
        document.hidden = toHidden;
        return run(seen);
      },
      listeners: () => heard.size + seen.size,
    };
  }
  afterEach(() => vi.unstubAllGlobals());
  const unsaved = (file: DataFileId): DataNotice => ({ file, kind: 'unsaved' });

  it('at once, whether it can be seen or not: those of the start wait in the page', async () => {
    const main = page(true);
    await main.report({ file: 'library', kind: 'setAside' });
    const show = vi.fn();
    watchDataNotices(show);
    await vi.waitFor(() => expect(show.mock.calls).toEqual([[[{ file: 'library', kind: 'setAside' }]]]));
  });

  it('again when there is a new one, or once the page can be seen: nobody would read it before', async () => {
    const main = page(false);
    const told: DataNotice[] = [];
    const stop = watchDataNotices((notices) => told.push(...notices));
    await main.report(unsaved('settings'));
    expect(told).toEqual([unsaved('settings')]);
    await main.turn(true);
    await main.report(unsaved('library'));
    expect(told).toHaveLength(1);
    await main.turn(false);
    expect(told).toEqual([unsaved('settings'), unsaved('library')]);
    stop();
    expect(main.listeners()).toBe(0);
  });
});

describe('the notice about the data files', () => {
  const textIn = async (language: Language) => {
    const i18n = createInstance();
    await i18n.init({ resources, lng: language, interpolation: { escapeValue: false } });
    const t = i18n.getFixedT(language, 'shell');
    return (...notices: DataNotice[]) => dataNoticeText(notices, t);
  };
  const setAside = (file: DataFileId): DataNotice => ({ file, kind: 'setAside' });
  const blocked = (file: DataFileId): DataNotice => ({ file, kind: 'blocked' });
  const unsaved = (file: DataFileId): DataNotice => ({ file, kind: 'unsaved' });

  it('says nothing when every file was in order', async () => {
    expect((await textIn('de'))()).toBeNull();
  });

  it('names the data, the file and what happens now', async () => {
    const de = await textIn('de');
    expect(de(setAside('library'))).toBe(
      'Lurk konnte Abos, Verlauf, Videopositionen und Sehzeit (library.json) nicht lesen und beginnt ohne sie. ' +
        'Die alte Datei ist unter neuem Namen aufbewahrt.',
    );
    expect(de(blocked('library'))).toBe(
      'Lurk kann Abos, Verlauf, Videopositionen und Sehzeit (library.json) nicht lesen, beginnt ohne sie und ' +
        'speichert dort bis zum nächsten Start nichts.',
    );
    const en = await textIn('en');
    expect(en(setAside('userFilters'))).toBe(
      'Lurk could not read your own filters (eigene-filter.txt) and starts without them. ' +
        'The old file was kept under a new name.',
    );
  });

  const reset = 'Die Einstellungen stehen wieder auf Standard – bitte prüfe „Datenschutz“.';

  it('sends the user to "Datenschutz" when the settings are back to their defaults', async () => {
    const de = await textIn('de');
    expect(de(setAside('settings'))).toBe(
      `${reset} Lurk konnte die Einstellungen (settings.json) nicht lesen und beginnt ohne sie. ` +
        'Die alte Datei ist unter neuem Namen aufbewahrt.',
    );
    expect(de(blocked('settings'))).toBe(
      `${reset} Lurk kann die Einstellungen (settings.json) nicht lesen, beginnt ohne sie und speichert dort ` +
        'bis zum nächsten Start nichts.',
    );
    expect(de(setAside('library'))).not.toContain('Datenschutz');
    expect((await textIn('en'))(setAside('settings'))).toContain(
      'The settings are back to their defaults – please check “Privacy”.',
    );
  });

  it('says that first, whatever else happened: the toast may cut the end of a long text', async () => {
    const kinds = [null, 'blocked', 'setAside'] as const;
    for (const language of languages) {
      const text = await textIn(language);
      const first = text(setAside('settings'))!.split('. ')[0]!;
      for (const own of [blocked('settings'), setAside('settings')])
        for (const library of kinds)
          for (const filters of kinds) {
            const others = [
              ...(library ? [{ file: 'library', kind: library } as const] : []),
              ...(filters ? [{ file: 'userFilters', kind: filters } as const] : []),
            ];
            // As the main process hands them over: the blocked ones first.
            const all = [...others, own].sort((a, b) => a.kind.localeCompare(b.kind));
            expect(text(...all)!.startsWith(`${first}. `), JSON.stringify(all)).toBe(true);
          }
    }
  });

  it('is one text for several files, the blocked ones before those set aside', async () => {
    const de = await textIn('de');
    expect(de(blocked('userFilters'), setAside('library'), setAside('settings'))).toBe(
      `${reset} Lurk kann deine eigenen Filter nicht lesen, beginnt ohne sie und speichert dort bis zum ` +
        'nächsten Start nichts. Lurk konnte Abos, Verlauf, Videopositionen und Sehzeit nicht lesen und beginnt ' +
        'ohne sie. Die alten Dateien sind unter neuen Namen aufbewahrt.',
    );
    expect(de(blocked('settings'), setAside('library'))).toBe(
      `${reset} Lurk kann die Einstellungen nicht lesen, beginnt ohne sie und speichert dort bis zum nächsten ` +
        'Start nichts. Lurk konnte Abos, Verlauf, Videopositionen und Sehzeit nicht lesen und beginnt ohne sie. ' +
        'Die alte Datei ist unter neuem Namen aufbewahrt.',
    );
    expect(de(setAside('library'), setAside('userFilters'))).toBe(
      'Lurk konnte Abos, Verlauf, Videopositionen und Sehzeit und deine eigenen Filter nicht lesen und beginnt ' +
        'ohne sie. Die alten Dateien sind unter neuen Namen aufbewahrt.',
    );
  });

  it('says of the right file that it was kept', async () => {
    // Only the settings were set aside: not of the library, which stays where it is.
    expect((await textIn('de'))(blocked('library'), setAside('settings'))).toBe(
      `${reset} Die alte Datei ist unter neuem Namen aufbewahrt. Lurk kann Abos, Verlauf, Videopositionen und ` +
        'Sehzeit nicht lesen, beginnt ohne sie und speichert dort bis zum nächsten Start nichts.',
    );
  });

  it('says which changes cannot be saved, and what becomes of them', async () => {
    const de = await textIn('de');
    expect(de(unsaved('library'))).toBe(
      'Lurk kann Abos, Verlauf, Videopositionen und Sehzeit (library.json) gerade nicht speichern. Gelingt es ' +
        'auch beim Beenden nicht, sind die letzten Änderungen weg.',
    );
    // The settings are in use: they are not back to their defaults.
    expect(de(unsaved('library'), unsaved('settings'))).toBe(
      'Lurk kann Abos, Verlauf, Videopositionen und Sehzeit und die Einstellungen gerade nicht speichern. ' +
        'Gelingt es auch beim Beenden nicht, sind die letzten Änderungen weg.',
    );
    expect((await textIn('en'))(unsaved('settings'))).toBe(
      'Lurk cannot save the settings (settings.json) right now. If that also fails when it quits, the latest ' +
        'changes are gone.',
    );
    // Together with those of the start, when the window asks for all of them at once.
    expect(de(blocked('userFilters'), unsaved('settings'), setAside('library'))).toBe(
      'Lurk kann deine eigenen Filter nicht lesen, beginnt ohne sie und speichert dort bis zum nächsten Start ' +
        'nichts. Lurk kann die Einstellungen gerade nicht speichern. Gelingt es auch beim Beenden nicht, sind die ' +
        'letzten Änderungen weg. Lurk konnte Abos, Verlauf, Videopositionen und Sehzeit nicht lesen und beginnt ' +
        'ohne sie. Die alte Datei ist unter neuem Namen aufbewahrt.',
    );
  });

  it('has a name for every file in every language', async () => {
    for (const language of languages) {
      const text = await textIn(language);
      for (const file of Object.keys(dataFileNames) as DataFileId[])
        for (const notice of [setAside(file), blocked(file), unsaved(file)]) {
          expect(text(notice), `${language} ${file}`).toContain(`(${dataFileNames[file]})`);
          expect(text(notice), `${language} ${file}`).not.toMatch(/dataFile|{{/);
        }
    }
  });
});

// What the window says when a data file could not be used at the start, or cannot be saved
// (src/main/dataFile.ts): which data is concerned and what happens now. The macOS app does both without a
// word.

import type { TFunction } from 'i18next';
import { dataFileNames, type DataNotice } from '@shared/dataFiles';

/**
 * Asks the main process for the notices, now and whenever there is a new one. It hands each over only once,
 * and the window shows them for 7 s: so one that comes while nobody can see the page is asked for when it
 * can be seen again.
 */
export function watchDataNotices(show: (notices: DataNotice[]) => void): () => void {
  const ask = () => void window.lurk.data.notices().then(show);
  const askWhenSeen = () => {
    if (!document.hidden) ask();
  };
  const stop = window.lurk.data.onNotice(askWhenSeen);
  document.addEventListener('visibilitychange', askWhenSeen);
  // Those of the start wait in the page until its window is on the screen (windowToasts.ts).
  ask();
  return () => {
    stop();
    document.removeEventListener('visibilitychange', askWhenSeen);
  };
}

/**
 * One text for all of them (`t` of the namespace 'shell'), or null when there is nothing to say. The
 * toast cuts what is longer than two lines, so what the user has to do something about comes first.
 */
export function dataNoticeText(notices: readonly DataNotice[], t: TFunction<'shell'>): string | null {
  if (notices.length === 0) return null;
  const single = notices.length === 1;
  // A single file is named too. With several, the data alone keeps the text short; "Im Finder zeigen"
  // shows where they are.
  const say = (kind: DataNotice['kind'], files: readonly DataNotice[]) =>
    files.length === 0
      ? []
      : [
          t(`dataFile.${kind}`, {
            data: files.map(({ file }) => t(`dataFile.data.${file}`) + (single ? ` (${dataFileNames[file]})` : '')),
          }),
        ];
  const blocked = notices.filter(({ kind }) => kind === 'blocked');
  const unsaved = notices.filter(({ kind }) => kind === 'unsaved');
  const setAside = notices.filter(({ kind }) => kind === 'setAside');
  // The settings' own sentence: the history is recorded again, whatever was chosen before.
  const reset = notices.some(({ file, kind }) => file === 'settings' && kind !== 'unsaved')
    ? [t('dataFile.settingsReset', { tab: t('settings:tabs.privacy') })]
    : [];
  // Among several files, that sentence also says that the settings were not used.
  const others = single ? setAside : setAside.filter(({ file }) => file !== 'settings');
  const kept = setAside.length > 0 ? [t('dataFile.kept', { count: setAside.length })] : [];
  // "The old file" is the one the sentence before it is about.
  return (
    others.length > 0
      ? [...reset, ...say('blocked', blocked), ...say('unsaved', unsaved), ...say('setAside', others), ...kept]
      : [...reset, ...kept, ...say('blocked', blocked), ...say('unsaved', unsaved)]
  ).join(' ');
}

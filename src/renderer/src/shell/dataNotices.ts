// What the window says when a data file could not be used at the start (src/main/dataFile.ts): which
// data is concerned and what happens now. The macOS app sets its library aside without a word.

import type { TFunction } from 'i18next';
import { dataFileNames, type DataNotice } from '@shared/dataFiles';

let asked: Promise<DataNotice[]> | null = null;

/** The main process hands the notices over once; the page keeps the answer. */
export function dataNotices(): Promise<DataNotice[]> {
  asked ??= window.lurk.data.notices();
  return asked;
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
  const setAside = notices.filter(({ kind }) => kind === 'setAside');
  // The settings' own sentence: the history is recorded again, whatever was chosen before.
  const reset = notices.some(({ file }) => file === 'settings')
    ? [t('dataFile.settingsReset', { tab: t('settings:tabs.privacy') })]
    : [];
  // Among several files, that sentence also says that the settings were not used.
  const others = single ? setAside : setAside.filter(({ file }) => file !== 'settings');
  const kept = setAside.length > 0 ? [t('dataFile.kept', { count: setAside.length })] : [];
  // "The old file" is the one the sentence before it is about.
  return (
    others.length > 0
      ? [...reset, ...say('blocked', blocked), ...say('setAside', others), ...kept]
      : [...reset, ...kept, ...say('blocked', blocked)]
  ).join(' ');
}

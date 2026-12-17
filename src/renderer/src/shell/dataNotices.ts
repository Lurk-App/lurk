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

/** One text for all of them (`t` of the namespace 'shell'), or null when there is nothing to say. */
export function dataNoticeText(notices: readonly DataNotice[], t: TFunction<'shell'>): string | null {
  if (notices.length === 0) return null;
  // A single file is named too. With several, the data alone keeps the text within the toast's two
  // lines; "Im Finder zeigen" shows where they are.
  const data = (notice: DataNotice) =>
    t(`dataFile.data.${notice.file}`) + (notices.length === 1 ? ` (${dataFileNames[notice.file]})` : '');
  const sentences = (['blocked', 'setAside'] as const).flatMap((kind) => {
    const files = notices.filter((notice) => notice.kind === kind);
    if (files.length === 0) return [];
    return [
      t(`dataFile.${kind}`, { data: files.map(data) }),
      // The settings' own sentence: the history is recorded again, whatever was chosen before.
      ...(files.some((notice) => notice.file === 'settings')
        ? [t('dataFile.settingsReset', { tab: t('settings:tabs.privacy') })]
        : []),
      ...(kind === 'setAside' ? [t('dataFile.kept', { count: files.length })] : []),
    ];
  });
  return sentences.join(' ');
}

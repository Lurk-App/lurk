// What the window has to say about the data files (dataFile.ts): what happened when Lurk read them at its
// start, and that one cannot be saved. Kept until a window asks, and handed over once: whatever comes later
// is announced, so that the window asks again. Where the file lies stays known for "Im Finder zeigen" as
// long as Lurk runs.

import { dataFileNames, type DataFileId, type DataNotice } from '@shared/dataFiles';

interface Report {
  notice: DataNotice;
  /** The file to show: the one set aside, or the one that could not be read or written. */
  path: string;
  handedOver: boolean;
  /** 'unsaved' only: a save has succeeded since. */
  over: boolean;
}

const order = Object.keys(dataFileNames) as DataFileId[];
/** First the files where what the user does in this session is lost too: for certain, or perhaps. */
const kinds: DataNotice['kind'][] = ['blocked', 'unsaved', 'setAside'];
const rank = ({ notice }: Report) => kinds.indexOf(notice.kind) * order.length + order.indexOf(notice.file);

const isUnsaved = (report: Report) => report.notice.kind === 'unsaved';

class DataNotices {
  private reports: Report[] = [];
  private listeners = new Set<() => void>();
  private shownPath: string | null = null;

  /** Of a file that cannot be saved, the window hears once a session, however often that comes back. */
  report(notice: DataNotice, path: string): void {
    const known = this.reports.find((one) => one.notice.kind === notice.kind && one.notice.file === notice.file);
    if (known) {
      known.over = false;
      return;
    }
    this.reports = [...this.reports, { notice, path, handedOver: false, over: false }].sort(
      (a, b) => rank(a) - rank(b),
    );
    for (const listener of this.listeners) listener();
  }

  /** The file could be saved again. What no window has heard of yet, none has to. */
  saved(file: DataFileId): void {
    this.reports = this.reports.filter((one) => !isUnsaved(one) || one.notice.file !== file || one.handedOver);
    for (const one of this.reports) if (isUnsaved(one) && one.notice.file === file) one.over = true;
  }

  /** There is something new to hand over. */
  onReport(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * The notices no window has asked for yet, the most important first. With a file that cannot be saved
   * come the others that still cannot: the window's new notice takes the place of the last one.
   */
  take(): DataNotice[] {
    const fresh = this.reports.filter((report) => !report.handedOver);
    const again = fresh.some(isUnsaved) ? (report: Report) => isUnsaved(report) && !report.over : () => false;
    const taken = this.reports.filter((report) => !report.handedOver || again(report));
    for (const report of taken) report.handedOver = true;
    this.shownPath = taken[0]?.path ?? this.shownPath;
    return taken.map(({ notice }) => notice);
  }

  /** The file of the first notice handed over last, or null when there was none. */
  firstPath(): string | null {
    return this.shownPath;
  }
}

export const dataNotices = new DataNotices();

// What happened to the data files when Lurk read them at its start (dataFile.ts): kept until a window
// asks, and handed over once. Where the file lies stays known for "Im Finder zeigen" as long as Lurk
// runs.

import { dataFileNames, type DataFileId, type DataNotice } from '@shared/dataFiles';

interface Report {
  notice: DataNotice;
  /** The file to show: the one set aside, or the one that could not be read. */
  path: string;
  handedOver: boolean;
}

const order = Object.keys(dataFileNames) as DataFileId[];
/** Blocked files first: there, what the user does in this session is lost too. */
const rank = ({ notice }: Report) => (notice.kind === 'blocked' ? 0 : order.length) + order.indexOf(notice.file);

class DataNotices {
  private reports: Report[] = [];

  report(notice: DataNotice, path: string): void {
    this.reports = [...this.reports, { notice, path, handedOver: false }].sort((a, b) => rank(a) - rank(b));
  }

  /** The notices no window has asked for yet, the most important first. */
  take(): DataNotice[] {
    const fresh = this.reports.filter((report) => !report.handedOver);
    for (const report of fresh) report.handedOver = true;
    return fresh.map(({ notice }) => notice);
  }

  /** The file of the first notice, or null when there was none. */
  firstPath(): string | null {
    return this.reports[0]?.path ?? null;
  }
}

export const dataNotices = new DataNotices();

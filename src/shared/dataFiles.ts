// The files Lurk keeps in its data folder: their names, what the main process tells the windows
// about them, and the one rule for "would Lurk's next write lose something the file held"
// (src/main/dataFile.ts reads and writes them).

/** The data files, the one whose loss hurts most first (notices come in this order). */
export const dataFileNames = {
  library: 'library.json',
  settings: 'settings.json',
  userFilters: 'eigene-filter.txt',
  blockerTotals: 'werbeblocker.json',
} as const;

export type DataFileId = keyof typeof dataFileNames;

/** Why Lurk put a copy aside: nobody can make sense of the file, or its first write would lose something. */
export type CopyReason = 'unlesbar' | 'sicherung';

const stemAndExtension = (id: DataFileId): [stem: string, extension: string] => {
  const name = dataFileNames[id];
  const dot = name.lastIndexOf('.');
  return [name.slice(0, dot), name.slice(dot)];
};

/** "library-unlesbar-1765933200.json" (the macOS app's pattern); `number`: from the second in one second on, "…-2". */
export function copyName(id: DataFileId, reason: CopyReason, unixSeconds: number, number = 1): string {
  const [stem, extension] = stemAndExtension(id);
  return `${stem}-${reason}-${unixSeconds}${number > 1 ? `-${number}` : ''}${extension}`;
}

/**
 * Whether a file's name is one copyName() gives for this data file. What it accepts may be deleted
 * ("Verlauf löschen"), so it is strict: ten digits are the seconds of the years 2001 to 2286, and a date
 * somebody wrote there by hand ("library-sicherung-20261224.json") has another length.
 */
export function isCopyName(id: DataFileId, name: string): boolean {
  const [stem, extension] = stemAndExtension(id);
  if (!name.startsWith(`${stem}-`) || !name.endsWith(extension)) return false;
  const middle = name.slice(stem.length + 1, -extension.length);
  return /^(unlesbar|sicherung)-[1-9]\d{9}(-([2-9]|[1-9]\d+))?$/.test(middle);
}

/** What happened to a data file: when Lurk read it at its start, or later, when it could not be written. */
export interface DataNotice {
  file: DataFileId;
  /**
   * 'setAside': nobody can make sense of its content. It lies beside the others under a new name, byte
   * for byte, and Lurk began without it.
   * 'blocked': it is there, but could not be read (or not be set aside). Lurk began without it and
   * saves nothing to it in this session.
   * 'unsaved': it could not be written, and not a few seconds later either. What the user changes is only
   * in memory until a save succeeds, at the latest when Lurk quits. Never for the own filters: their tab
   * says at once that they were not saved, and keeps them in the field.
   */
  kind: 'setAside' | 'blocked' | 'unsaved';
}

export interface DataState {
  /** library.json is blocked (see DataNotice): subscriptions, history and positions are not saved. */
  libraryBlocked: boolean;
  /** "Verlauf löschen" would delete copies of library.json: an old history can still stand in them. */
  libraryCopies: boolean;
  /** Where Lurk keeps its files, to show. */
  folder: string;
}

/** What "Im Finder zeigen" shows. A page names it; the path is the main process's business. */
export type FolderTarget =
  | { kind: 'library' }
  /** The file of the notice the window shows; of several, the one that matters most. */
  | { kind: 'notice' };

/** A target a page sent, or null when it is none. */
export function parseFolderTarget(value: unknown): FolderTarget | null {
  const kind = isPlainObject(value) ? value['kind'] : null;
  return kind === 'library' || kind === 'notice' ? { kind } : null;
}

/**
 * A data file's text as its store understands it. `loses`: the store left out part of it, so the
 * original has to be copied before the first write. Null: not such a file at all; it is set aside.
 */
export type FileContent<T> = { value: T; loses: boolean } | null;

/** An object as JSON writes it with braces: no list, not null. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether writing `kept` in the place of `held` loses something. Only what `held` holds counts:
 * values `kept` has on top (a default, a missing field filled in) are no loss, nor is another order
 * of a list, upper or lower case, or the disappearance of null, "" and empty lists or objects. Entries
 * of a list with an `id` are compared with the entry of the same id.
 */
export function wouldLose(held: unknown, kept: unknown): boolean {
  if (held === null || held === undefined || held === '') return false;
  if (typeof held === 'string') return typeof kept !== 'string' || held.toLowerCase() !== kept.toLowerCase();
  if (typeof held !== 'object') return held !== kept;
  if (Array.isArray(held)) return listLoses(held, Array.isArray(kept) ? kept : []);
  const others = isPlainObject(kept) ? kept : {};
  return Object.entries(held).some(([key, value]) =>
    wouldLose(value, Object.hasOwn(others, key) ? others[key] : undefined),
  );
}

const idOf = (entry: unknown): unknown => (isPlainObject(entry) ? entry['id'] : undefined);

function listLoses(held: unknown[], kept: unknown[]): boolean {
  const byId = new Map<unknown, unknown[]>();
  for (const entry of kept) {
    const same = byId.get(idOf(entry));
    if (same) same.push(entry);
    else byId.set(idOf(entry), [entry]);
  }
  return held.some(
    (entry) =>
      // An entry that holds nothing (null, "", {}) is none.
      wouldLose(entry, undefined) && !(byId.get(idOf(entry)) ?? []).some((other) => !wouldLose(entry, other)),
  );
}

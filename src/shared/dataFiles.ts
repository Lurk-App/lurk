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

/** What happened to a data file when Lurk read it at its start. */
export interface DataNotice {
  file: DataFileId;
  /**
   * 'setAside': nobody can make sense of its content. It lies beside the others under a new name, byte
   * for byte, and Lurk began without it.
   * 'blocked': it is there, but could not be read (or not be set aside). Lurk began without it and
   * saves nothing to it in this session.
   */
  kind: 'setAside' | 'blocked';
}

export interface DataState {
  /** library.json is blocked (see DataNotice): subscriptions, history and positions are not saved. */
  libraryBlocked: boolean;
  /** Where Lurk keeps its files, to show. */
  folder: string;
}

/** What "Im Finder zeigen" shows. A page names it; the path is the main process's business. */
export type FolderTarget =
  | { kind: 'library' }
  /** The file of the first data notice. */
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

// One of Lurk's data files (shared/dataFiles.ts): how it is read at the start and written afterwards.
// Nothing the user collected may be lost because a file cannot be used once:
// - Broken content (no JSON, half a file, an empty one): the file is set aside under a new name, as
//   the macOS app does with its library, and Lurk begins without it.
// - Readable, but Lurk would leave something out: the first write copies the original first.
// - The file is there and cannot be read, or is a link whose target is not there now: nothing is written
//   to it in this session. (The macOS app begins empty there and writes over it.)
// - A save fails (a full disk, a locked file, no right to write): the old file stays, the text is tried
//   again a few seconds later, with the next change and when Lurk quits. The second failure is told.
// The copies stay until the user deletes the history, which can still stand in those of library.json.

import { app } from 'electron';
import { isUtf8 } from 'node:buffer';
import { existsSync, readdirSync, readFileSync, renameSync, type Dirent } from 'node:fs';
import path from 'node:path';
import {
  copyName,
  dataFileNames,
  isCopyName,
  type CopyReason,
  type DataFileId,
  type FileContent,
} from '@shared/dataFiles';
import { dataNotices } from './dataNotices';
import {
  deleteFile,
  errorCode,
  isLink,
  leftoversOf,
  removeLeftovers,
  removeQuietly,
  whileLockedSync,
  writeFileAtomic,
  writeFileAtomicSync,
  writeFlushedSync,
} from './files';

/** The copies of a file, as DataFile.copies() finds them. */
export interface Copies {
  names: string[];
  /** How many there are once the next write has made its own. */
  count: number;
  /** False: the data folder could not be listed, so there can be copies nobody knows of. */
  listed: boolean;
}

/** What became of a file's copies. */
export interface CopiesDeleted {
  /** False: the file itself could not be written, so no copy was touched. */
  written: boolean;
  /**
   * The names of files that could not be deleted, and of links under a copy's name, which are left
   * alone: older content can still stand in them.
   */
  left: string[];
}

/**
 * A failed save is tried again this much later, once: what holds a file for a moment (a virus scanner, a
 * backup) is gone by then, and a notice from the start has left the window (7 s), so none cuts it short.
 */
const secondTryMs = 8000;

export class DataFile {
  private isBlocked = false;
  /** The original holds something the next write would drop: copy it first. */
  private copyFirst = false;
  /** The name of the copy that write made. */
  private ownCopy: string | null = null;
  /** One write at a time. */
  private queue: Promise<void> = Promise.resolve();
  /** The newest text of save() that is not in the file yet, also after a failed write. */
  private unsaved: string | null = null;
  /** Counts save() and saveSync(): a waiting save with a newer one behind it is skipped. */
  private turn = 0;
  /** A save up to this turn is older than what saveSync() wrote. */
  private overtaken = 0;
  /**
   * Whether the saves work. After the first that fails, the second try is awaited ('waiting') and made
   * ('retrying'); when that fails too, the user is told, and it is 'lasting'. Any success ends it.
   */
  private trouble: 'none' | 'waiting' | 'retrying' | 'lasting' = 'none';
  private retryTimer: NodeJS.Timeout | undefined;
  /** The turn of the second try, once it is made. */
  private secondTry = 0;

  constructor(private readonly id: DataFileId) {}

  /** In the data folder (asked each time: index.ts sets the folder after the stores were loaded). */
  get path(): string {
    return path.join(app.getPath('userData'), this.name);
  }

  /** The file is there but could not be read: nothing is written to it in this session. */
  get blocked(): boolean {
    return this.isBlocked;
  }

  /**
   * The last save failed: what the user changed since is only in memory. Never while the file is blocked,
   * as nothing is saved then.
   */
  get failing(): boolean {
    return this.trouble !== 'none';
  }

  /** What the file holds, or null: no file yet, set aside, or blocked. Once, at the start. */
  read<T>(parse: (text: string) => FileContent<T>): T | null {
    let bytes: Buffer;
    try {
      bytes = whileLockedSync(() => readFileSync(this.path));
    } catch (error) {
      // No file yet: Lurk's first start, or nothing was ever saved. A link without its target (a drive
      // that is not mounted) is there: a write would put a new file in the link's place.
      if (errorCode(error) !== 'ENOENT' || isLink(this.path)) this.block(error);
      return null;
    }
    let content: FileContent<T> = null;
    try {
      // Windows' editor may put a byte order mark in front of a file edited by hand.
      content = parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    } catch {
      // No JSON: broken, like content of the wrong kind.
    }
    if (!content) {
      this.setAside(bytes);
      return null;
    }
    // The file is whole: what a crash left of a later write is of no use (and may hold the history).
    removeLeftovers(this.path);
    // Bytes that are no UTF-8 were replaced while reading.
    this.copyFirst = content.loses || !isUtf8(bytes);
    if (this.copyFirst) console.warn(`Parts of ${this.name} are unknown or broken. The first write keeps a copy of it`);
    return content.value;
  }

  /** Writes the text; rejects when that failed, and always while the file is blocked. */
  write(text: string): Promise<void> {
    return this.enqueue(async () => {
      if (this.isBlocked) throw new Error(`${this.name} is blocked`);
      this.copyOriginal();
      await writeFileAtomic(this.path, text);
    });
  }

  /**
   * Writes a store's state. A failure is logged; the newest text is tried again once after a few seconds,
   * and by flush(). When the second try fails too, the window says so (dataNotices.ts).
   */
  save(text: string): void {
    if (this.isBlocked) return;
    this.unsaved = text;
    const turn = ++this.turn;
    void this.enqueue(async () => {
      if (turn === this.turn) await this.put(text, turn);
    });
  }

  /**
   * The copies of this file that Lurk put aside, now or in an earlier session, and the one the next write
   * makes first (copyFirst). Only names Lurk gives, and only regular files directly in the data folder: no
   * folder, no link.
   */
  copies(): Copies {
    let names: string[] = [];
    let listed = true;
    try {
      names = this.underCopyNames((entry) => entry.isFile());
    } catch (error) {
      console.error('Could not list the data folder', error);
      listed = false;
    }
    const due = this.copyFirst && existsSync(this.path);
    return { names, count: names.length + (due ? 1 : 0), listed };
  }

  /**
   * Saves the text like save(), and then, only once it is in the file, deletes the copies with these names,
   * the one the write itself had to make, and what a crash left of an older write. All of it is one
   * entry of the queue: nothing writes the file meanwhile, and quitting waits for it. Never rejects.
   */
  saveAndDeleteCopies(text: string, names: readonly string[]): Promise<CopiesDeleted> {
    if (this.isBlocked) return Promise.resolve({ written: false, left: [] });
    this.unsaved = text;
    const turn = ++this.turn;
    return this.enqueue(async () => {
      // Also with a newer save() behind it: this one's answer is waited for.
      if (!(await this.put(text, turn))) return { written: false, left: [] };
      const copies = new Set(this.ownCopy ? [...names, this.ownCopy] : names);
      const files = [...leftoversOf(this.path), ...[...copies].map((name) => path.join(path.dirname(this.path), name))];
      const left = files.filter((file) => !deleteFile(file)).map((file) => path.basename(file));
      return { written: true, left: [...left, ...this.linkedCopies()] };
    });
  }

  /** Waits for the writes on their way; what a failed save() left is tried once more. Never rejects. */
  async flush(): Promise<void> {
    await this.queue;
    if (this.unsaved === null) return;
    this.save(this.unsaved);
    await this.queue;
  }

  /**
   * Writes the text, or what save() has not finished, before it returns: at the end of a Windows
   * session nothing waits for a promise. When that fails, the text is tried again behind a write still
   * on its way, for as long as Lurk runs. Never throws.
   */
  saveSync(text: string | null = this.unsaved): void {
    if (this.isBlocked || text === null) return;
    try {
      this.copyOriginal();
      writeFileAtomicSync(this.path, text);
      this.overtaken = ++this.turn;
      this.unsaved = null;
      this.recovered();
    } catch (error) {
      console.error(`Could not save ${this.name}`, error);
      this.save(text);
    }
  }

  private get name(): string {
    return dataFileNames[this.id];
  }

  /** What lies in the data folder under a name Lurk gives a copy of this file. */
  private underCopyNames(wanted: (entry: Dirent) => boolean): string[] {
    return readdirSync(path.dirname(this.path), { withFileTypes: true })
      .filter((entry) => wanted(entry) && isCopyName(this.id, entry.name))
      .map((entry) => entry.name)
      .sort();
  }

  /** Links there: a broken file that was one is set aside as one, and what it leads to is the user's. */
  private linkedCopies(): string[] {
    try {
      return this.underCopyNames((entry) => entry.isSymbolicLink());
    } catch {
      // The folder cannot be listed: copies() has said so.
      return [];
    }
  }

  /** After the writes before it, whether they succeeded or not. */
  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const done = this.queue.then(run);
    this.queue = done.then(
      () => undefined,
      () => undefined,
    );
    return done;
  }

  /** The write of save(). False, and logged, when neither this text nor a newer one is in the file. */
  private async put(text: string, turn: number): Promise<boolean> {
    try {
      this.copyOriginal();
      await writeFileAtomic(this.path, text, () => turn > this.overtaken);
      if (turn === this.turn) this.unsaved = null;
      this.recovered();
      return true;
    } catch (error) {
      // What saveSync() overtook has nothing left to save.
      if (turn <= this.overtaken) return true;
      console.error(`Could not save ${this.name}`, error);
      this.failed(turn);
      return false;
    }
  }

  /**
   * Changes that fail while the second try is awaited neither put it off nor count as one, nor does one
   * still being written when it is made.
   */
  private failed(turn: number): void {
    if (this.trouble === 'none') {
      this.trouble = 'waiting';
      this.retryTimer = setTimeout(() => {
        this.trouble = 'retrying';
        this.secondTry = this.turn + 1;
        // By now perhaps newer than the text that failed.
        if (this.unsaved !== null) this.save(this.unsaved);
      }, secondTryMs);
    } else if (this.trouble === 'retrying' && turn >= this.secondTry) {
      this.trouble = 'lasting';
      dataNotices.report({ file: this.id, kind: 'unsaved' }, this.path);
    }
  }

  private recovered(): void {
    if (this.trouble === 'none') return;
    clearTimeout(this.retryTimer);
    this.trouble = 'none';
    dataNotices.saved(this.id);
  }

  private block(reason: unknown): void {
    this.isBlocked = true;
    const code = errorCode(reason);
    console.warn(`${this.name} cannot be used (${String(code)}). Lurk leaves it as it is and saves nothing to it`);
    dataNotices.report({ file: this.id, kind: 'blocked' }, this.path);
  }

  /** Moves the broken file out of the way, byte for byte; where that is refused, a copy of it does. */
  private setAside(bytes: Buffer): void {
    const aside = this.freeName('unlesbar');
    try {
      whileLockedSync(() => renameSync(this.path, aside));
    } catch {
      try {
        writeNew(aside, bytes);
      } catch (error) {
        // Neither: the original is the only one there is.
        this.block(error);
        return;
      }
    }
    console.warn(`${this.name} is broken. It was kept as ${path.basename(aside)}`);
    dataNotices.report({ file: this.id, kind: 'setAside' }, aside);
  }

  /** Before the first write over a file Lurk does not fully keep; without the copy, no write. */
  private copyOriginal(): void {
    if (!this.copyFirst) return;
    let bytes: Buffer | null = null;
    try {
      bytes = whileLockedSync(() => readFileSync(this.path));
    } catch (error) {
      // Somebody removed the file meanwhile: nothing left to write over.
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    if (bytes) {
      const copy = this.freeName('sicherung');
      writeNew(copy, bytes);
      this.ownCopy = path.basename(copy);
    }
    this.copyFirst = false;
  }

  /** A path beside the file for a copy of it, by a name no other file has. */
  private freeName(reason: CopyReason): string {
    const seconds = Math.floor(Date.now() / 1000);
    for (let number = 1; ; number++) {
      const free = path.join(path.dirname(this.path), copyName(this.id, reason, seconds, number));
      if (!existsSync(free)) return free;
    }
  }
}

/** A whole new file that is on the disk when this returns; never in the place of another. */
function writeNew(file: string, bytes: Buffer): void {
  try {
    writeFlushedSync(file, bytes, 'wx');
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') removeQuietly(file);
    throw error;
  }
}

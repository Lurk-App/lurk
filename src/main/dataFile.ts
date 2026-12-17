// One of Lurk's data files (shared/dataFiles.ts): how it is read at the start and written afterwards.
// Nothing the user collected may be lost because a file cannot be used once:
// - Broken content (no JSON, half a file, an empty one): the file is set aside under a new name, as
//   the macOS app does with its library, and Lurk begins without it.
// - Readable, but Lurk would leave something out: the first write copies the original first.
// - The file is there and cannot be read: nothing is written to it in this session. (The macOS app
//   begins empty there and writes over it.)

import { app } from 'electron';
import { isUtf8 } from 'node:buffer';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { dataFileNames, type DataFileId, type FileContent } from '@shared/dataFiles';
import { dataNotices } from './dataNotices';
import {
  errorCode,
  removeLeftovers,
  removeQuietly,
  whileLockedSync,
  writeFileAtomic,
  writeFileAtomicSync,
  writeFlushedSync,
} from './files';

export class DataFile {
  private isBlocked = false;
  /** The original holds something the next write would drop: copy it first. */
  private copyFirst = false;
  /** One write at a time. */
  private queue: Promise<void> = Promise.resolve();
  /** The newest text of save() that is not in the file yet, also after a failed write. */
  private unsaved: string | null = null;
  /** Counts save() and saveSync(): a waiting save with a newer one behind it is skipped. */
  private turn = 0;
  /** A save up to this turn is older than what saveSync() wrote. */
  private overtaken = 0;

  constructor(private readonly id: DataFileId) {}

  /** In the data folder (asked each time: index.ts sets the folder after the stores were loaded). */
  get path(): string {
    return path.join(app.getPath('userData'), this.name);
  }

  /** The file is there but could not be read: nothing is written to it in this session. */
  get blocked(): boolean {
    return this.isBlocked;
  }

  /** What the file holds, or null: no file yet, set aside, or blocked. Once, at the start. */
  read<T>(parse: (text: string) => FileContent<T>): T | null {
    let bytes: Buffer;
    try {
      bytes = whileLockedSync(() => readFileSync(this.path));
    } catch (error) {
      // No file yet: Lurk's first start, or nothing was ever saved.
      if (errorCode(error) !== 'ENOENT') this.block(error);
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

  /** Writes a store's state. A failure is logged; the text is tried again by flush(). */
  save(text: string): void {
    if (this.isBlocked) return;
    this.unsaved = text;
    const turn = ++this.turn;
    this.enqueue(async () => {
      if (turn !== this.turn) return;
      this.copyOriginal();
      await writeFileAtomic(this.path, text, () => turn > this.overtaken);
      if (turn === this.turn) this.unsaved = null;
    }).catch((error: unknown) => {
      // What saveSync() overtook has nothing left to save.
      if (turn > this.overtaken) console.error(`Could not save ${this.name}`, error);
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
    } catch (error) {
      console.error(`Could not save ${this.name}`, error);
      this.save(text);
    }
  }

  private get name(): string {
    return dataFileNames[this.id];
  }

  /** After the writes before it, whether they succeeded or not. */
  private enqueue(run: () => Promise<void>): Promise<void> {
    const done = this.queue.then(run);
    this.queue = done.catch(() => undefined);
    return done;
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
    if (bytes) writeNew(this.freeName('sicherung'), bytes);
    this.copyFirst = false;
  }

  /** "library-unlesbar-1765933200.json" beside the file (the macOS app's pattern), "…-2" if taken. */
  private freeName(word: 'unlesbar' | 'sicherung'): string {
    const { dir, name, ext } = path.parse(this.path);
    const stem = path.join(dir, `${name}-${word}-${Math.floor(Date.now() / 1000)}`);
    let free = `${stem}${ext}`;
    for (let number = 2; existsSync(free); number++) free = `${stem}-${number}${ext}`;
    return free;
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

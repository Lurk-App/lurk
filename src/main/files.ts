import { lstatSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

/**
 * Maps a request path to a file inside `root`, or null if it would leave it ("../", encoded
 * separators, absolute paths). "/" means index.html.
 */
export function resolveInside(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  // No asset has a NUL or a backslash; on Windows a backslash would be a separator.
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const base = path.resolve(root);
  const file = path.resolve(base, '.' + path.posix.sep + (decoded === '/' ? 'index.html' : decoded));
  return file.startsWith(base + path.sep) ? file : null;
}

// Another program may hold a file for a moment, above all a virus scanner on Windows. What fails for
// that reason is tried three times, 50 ms apart.
const lockedCodes: ReadonlySet<unknown> = new Set(['EBUSY', 'EPERM', 'EACCES']);
const attempts = 3;
const retryDelayMs = 50;

/** The system's code of a failed file operation ("ENOENT"), or undefined. */
export function errorCode(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

async function whileLocked(run: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt === attempts || !lockedCodes.has(errorCode(error))) throw error;
      await pause(retryDelayMs);
    }
  }
}

/** The same for an operation that must not return before it is done (at start, at the very end). */
export function whileLockedSync<T>(run: () => T): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return run();
    } catch (error) {
      if (attempt === attempts || !lockedCodes.has(errorCode(error))) throw error;
      const end = performance.now() + retryDelayMs;
      while (performance.now() < end) {
        // Nothing else may run meanwhile.
      }
    }
  }
}

/**
 * Writing with `flush` ends with the question whether the file is on the disk. A file system that does
 * not know this question (some network and user-space ones) has written all of it by then.
 */
const unknownFlush: ReadonlySet<unknown> = new Set(['EINVAL', 'ENOSYS', 'ENOTSUP']);
function unlessWritten(error: unknown): void {
  const { syscall } = error as { syscall?: unknown };
  if (syscall !== 'fsync' || !unknownFlush.has(errorCode(error))) throw error;
}

/** Writes a file and returns when it is on the disk. `wx`: only where there is none yet. */
export function writeFlushedSync(file: string, content: string | Buffer, flag: 'w' | 'wx' = 'w'): void {
  try {
    writeFileSync(file, content, { encoding: 'utf8', flush: true, flag });
  } catch (error) {
    unlessWritten(error);
  }
}

/** The asynchronous write's temporary file, and the one of the last moments of a session. */
const temporaryOf = (file: string) => `${file}.tmp`;
const lastTemporaryOf = (file: string) => `${file}.last.tmp`;

/**
 * Writes a temporary file, waits until it is on the disk and renames it, so a crash never leaves half
 * a file; when any of it fails, the old file stays as it was. `stillWanted` is asked before the
 * rename: false leaves the old file too.
 */
export async function writeFileAtomic(
  file: string,
  text: string,
  stillWanted: () => boolean = () => true,
): Promise<void> {
  const temporary = temporaryOf(file);
  try {
    await writeFile(temporary, text, { encoding: 'utf8', flush: true }).catch(unlessWritten);
    await whileLocked(() => (stillWanted() ? rename(temporary, file) : rm(temporary, { force: true })));
  } catch (error) {
    // Half a file is of no use, and on a full disk its space is.
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * The same before it returns, for the last moments of a session. It has a temporary file of its own:
 * an asynchronous write may still be filling the other one.
 */
export function writeFileAtomicSync(file: string, text: string): void {
  const temporary = lastTemporaryOf(file);
  try {
    writeFlushedSync(temporary, text);
    // The system may already have been asked to rename the other one, and would do it after this one.
    removeQuietly(temporaryOf(file));
    whileLockedSync(() => renameSync(temporary, file));
  } catch (error) {
    removeQuietly(temporary);
    throw error;
  }
}

/** What a crash in the middle of a write can leave beside the file. */
export const leftoversOf = (file: string): string[] => [temporaryOf(file), lastTemporaryOf(file)];

/** Removes them. Only while nothing writes the file. */
export function removeLeftovers(file: string): void {
  for (const leftover of leftoversOf(file)) removeQuietly(leftover);
}

/**
 * Deletes a file the user wants gone; false when it is still there. That somebody else took it away is as
 * good, and a folder or a link in its place is not that file: it stays.
 */
export function deleteFile(file: string): boolean {
  try {
    whileLockedSync(() => {
      if (lstatSync(file).isFile()) unlinkSync(file);
    });
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return true;
    console.error(`Could not delete ${path.basename(file)}`, error);
    return false;
  }
}

/** Whether a link is there, also one whose target is not. */
export function isLink(file: string): boolean {
  return lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

/** Removes a file Lurk began and does not need; that it stays is no failure of its own. */
export function removeQuietly(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // It stays, and is written over the next time.
  }
}
